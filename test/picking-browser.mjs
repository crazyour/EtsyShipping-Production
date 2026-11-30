import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { sharedFixture, routeWorkspace, exampleOrder } from "./shared-fixture.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage(), errors = [], shared = sharedFixture();
page.setDefaultTimeout(12000);
page.on("pageerror", (e) => errors.push(e.message));
await mkdir("test-output", { recursive: true });
// Real parser, synthetic red/blue images; no customer data or model requests.
const images = JSON.parse(execFileSync(process.env.PYTHON_BIN || "python3", ["-c", `
import json, sys
sys.path.insert(0, 'test')
from pdf_fixture import pdf_bytes
from lib.pdf_orders import read_pdf
print(json.dumps(read_pdf(pdf_bytes())['images']))
`], { encoding: "utf8" }));
for (const [index, image] of images.entries()) await shared.service.putFile({
  id: `PICK-IMAGE-${index}`, name: `product-${index}.jpg`, base64: image.dataUrl.split(",")[1],
});
async function mutate(action, args) {
  const { data } = await shared.service.read();
  return shared.service.mutate({ action, args, revision: data.revision, operationId: randomUUID() }, "admin");
}
const order = await mutate("saveOrder", [{ ...exampleOrder, externalId: "0012345678", giftMessage: "A gift for you!", items: [
  { title: "Red product", sku: "RED-01", quantity: 4, variation: "Red / Large", imageFileId: "PICK-IMAGE-0" },
  { title: "Blue product", sku: "BLUE-02", quantity: 3, variation: "Blue / Small", imageFileId: "PICK-IMAGE-1" },
  { title: "Product without photo", sku: "", quantity: 1 },
] }]);
await mutate("review", [order.result]);
await mutate("createShipment", [order.result, { preset: "P-01", warehouse: "东京仓", weight: 500 }]);
const task = (await shared.service.read()).data.tasks.find((t) => t.orderId === order.result);
let holdImages = true, failImages = false, releaseImages;
let imageGate = new Promise((resolve) => { releaseImages = resolve; });
const getFile = shared.service.getFile;
shared.service.getFile = async (id) => {
  if (holdImages) await imageGate;
  if (failImages) throw Object.assign(new Error("图片暂不可用"), { status: 503 });
  return getFile(id);
};
await routeWorkspace(context, shared);
await context.route("**/api/bridge?*", (route) => {
  const name = new URL(route.request().url()).searchParams.get("route");
  return route.fulfill({ contentType: "application/json", body: JSON.stringify(name === "meta"
    ? { siteAdminConfigured: true, demoEnabled: false }
    : name === "admin-session" ? { admin: true, userName: "admin" } : { ok: true }) });
});
await page.addInitScript(() => {
  window.printCalls = 0;
  window.print = () => {
    window.printCalls++;
    window.printedImages = [...document.querySelectorAll("#printArea img")].map((image) => ({
      id: image.dataset.imageFile, loaded: image.complete && image.naturalWidth > 0,
    }));
  };
});
const open = async () => {
  await page.locator('[data-action="print-picking"]').click();
  await page.locator("#printSheet").waitFor();
};
const close = async () => {
  await page.locator("#workDialog [data-close]").first().click();
  await page.locator("#workDialog[open]").waitFor({ state: "hidden" });
  await page.waitForFunction(() => !document.querySelector("#printArea").childElementCount);
};
try {
  await page.goto(process.env.TEST_URL || "http://127.0.0.1:4190");
  await page.locator("#pdfFiles").waitFor();
  await page.locator('#sidebar [data-page="warehouse"]').click();
  await open();
  assert.equal(await page.locator("#printSheet .picking-product").count(), 3);
  assert.match(await page.locator("#printSheet .picking-product").nth(0).innerText(), /RED-01[\s\S]*4 件/);
  assert.match(await page.locator("#printSheet .picking-product").nth(1).innerText(), /BLUE-02[\s\S]*3 件/);
  assert.equal(await page.locator("#printSheet .picking-image-empty").textContent(), "暂无商品图片");
  const print = page.locator('[data-action="system-print"]');
  await print.click();
  assert.equal(await print.isDisabled(), true);
  assert.equal(await page.evaluate(() => window.printCalls), 0, "printing waits for pending images");
  holdImages = false; releaseImages();
  await page.waitForFunction(() => window.printCalls === 1);
  assert.deepEqual(await page.evaluate(() => window.printedImages), [
    { id: "PICK-IMAGE-0", loaded: true }, { id: "PICK-IMAGE-1", loaded: true },
  ]);
  for (const image of await page.locator("#printSheet img").all()) {
    assert.equal(await image.evaluate((el) => getComputedStyle(el).objectFit), "contain");
    assert.ok((await image.boundingBox()).width >= 280);
  }
  await page.locator("#printSheet").screenshot({ path: "test-output/picking-desktop.png" });
  await page.pdf({ path: "test-output/picking-print.pdf", format: "A4", printBackground: true, preferCSSPageSize: true });
  const pdfPages = JSON.parse(execFileSync(process.env.PYTHON_BIN || "python3", ["-c", `
import json
from pypdf import PdfReader
print(json.dumps([p.extract_text() for p in PdfReader('test-output/picking-print.pdf').pages]))
`], { encoding: "utf8" }));
  assert.ok(pdfPages.length >= 2, "large item images paginate");
  assert.ok(pdfPages.every((text) => text.trim()), "no empty print pages");
  for (const name of ["Red product", "Blue product", "Product without photo"]) assert.ok(pdfPages.some((text) => text.includes(name)));
  await page.setViewportSize({ width: 375, height: 812 });
  await page.locator("#printSheet .picking-product").first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-output/picking-mobile.png" });
  assert.equal(await page.locator("#workDialog").evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await close();
  assert.equal(await page.locator("#printArea > *").count(), 0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  failImages = true;
  await open(); await print.click();
  await page.getByText("商品图片暂未加载成功，请检查网络后重新点击打印。", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.printCalls), 1, "failed image downloads cannot print blank image boxes");
  failImages = false; await print.click();
  await page.waitForFunction(() => window.printCalls === 2);
  await close();
  holdImages = true; imageGate = new Promise((resolve) => { releaseImages = resolve; });
  await open(); await print.click(); await close();
  holdImages = false; releaseImages();
  await page.waitForLoadState("networkidle");
  assert.equal(await page.evaluate(() => window.printCalls), 2, "closing a loading preview cannot open printing later");
  assert.equal((await shared.service.read()).data.tasks.find((t) => t.id === task.id).status, "待领取", "previewing and printing do not advance warehouse tasks");
  assert.deepEqual(errors, []);
  console.log("Picking browser flow passed: matching large images, no-image placeholder, delayed/failed image loading, print copy and PDF pagination, mobile, retry and close cleanup.");
} catch (error) {
  await page.screenshot({ path: "test-output/picking-failure.png", fullPage: true });
  throw error;
} finally { releaseImages(); await browser.close(); }
