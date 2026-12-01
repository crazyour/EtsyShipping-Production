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
import base64, json, sys
sys.path.insert(0, 'test')
from pdf_fixture import pdf_bytes
from lib.pdf_orders import read_pdf
from lib.image_enhance import enhance_image
images = read_pdf(pdf_bytes(image_size=(75,50)))['images']
for image in images:
    image['enhancement'] = enhance_image(base64.b64decode(image['dataUrl'].split(',')[1]))
print(json.dumps(images))
`], { encoding: "utf8" }));
for (const [index, image] of images.entries()) await shared.service.putFile({
  id: `PICK-IMAGE-${index}`, name: `product-${index}.png`, base64: image.dataUrl.split(",")[1],
});
async function mutate(action, args) {
  const { data } = await shared.service.read();
  return shared.service.mutate({ action, args, revision: data.revision, operationId: randomUUID() }, "admin");
}
const order = await mutate("saveOrder", [{ ...exampleOrder, externalId: "0012345678", giftMessage: "A gift for you!", items: [
  { title: "Red product", sku: "RED-01", quantity: 4, variation: "Red / Large / 20 x 8 cm", customization: "Engrave: Alice", imageFileId: "PICK-IMAGE-0" },
  { title: "Blue product", sku: "BLUE-02", quantity: 3, variation: "Blue / Small / 15 x 6 cm", customization: "Name: Bob", imageFileId: "PICK-IMAGE-1" },
  { title: "Product without photo", sku: "", quantity: 1 },
  { title: "Third photo", sku: "", quantity: 1, imageFileId: "PICK-IMAGE-0" },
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
let enhancementCalls = 0, failEnhancements = false, releaseEnhancements;
const enhancementGate = new Promise((resolve) => { releaseEnhancements = resolve; });
await context.route("**/api/image_enhance", async (route) => {
  enhancementCalls++;
  const request = route.request();
  assert.equal(request.headers()["x-admin-action"], "1");
  assert.equal(request.headers()["content-type"], "image/png");
  const original = images.find((image) => Buffer.from(image.dataUrl.split(",")[1], "base64").equals(request.postDataBuffer()));
  assert.ok(original, "only the saved original image is sent for enhancement");
  await enhancementGate;
  await route.fulfill({ status: failEnhancements ? 503 : 200, contentType: "application/json",
    body: JSON.stringify(failEnhancements ? { error: "Image service unavailable" } : original.enhancement) });
});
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
  assert.equal(await page.locator("#printSheet img").count(), 2, "only the first two product images appear");
  assert.equal(await page.locator("#printSheet .picking-product").count(), 2);
  assert.match(await page.locator("#printSheet .picking-product").nth(0).innerText(), /Red product[\s\S]*数量[\s\S]*4[\s\S]*RED-01[\s\S]*20 x 8 cm[\s\S]*Engrave: Alice/);
  assert.match(await page.locator("#printSheet .picking-product").nth(1).innerText(), /Blue product[\s\S]*数量[\s\S]*3[\s\S]*BLUE-02[\s\S]*15 x 6 cm[\s\S]*Name: Bob/);
  const print = page.locator('[data-action="system-print"]');
  await print.click();
  assert.equal(await print.isDisabled(), true);
  assert.equal(await page.evaluate(() => window.printCalls), 0, "printing waits for pending images");
  const enhancementRequest = page.waitForRequest("**/api/image_enhance");
  holdImages = false; releaseImages();
  await enhancementRequest;
  assert.equal(await page.evaluate(() => window.printCalls), 0, "printing waits for enhancement too");
  releaseEnhancements();
  await page.waitForFunction(() => window.printCalls === 1);
  assert.deepEqual(await page.evaluate(() => window.printedImages), [
    { id: "PICK-IMAGE-0", loaded: true }, { id: "PICK-IMAGE-1", loaded: true },
  ]);
  for (const image of await page.locator("#printSheet img").all()) {
    assert.equal(await image.evaluate((el) => el.naturalWidth), 600);
    assert.equal(await image.getAttribute("data-enhanced"), "1");
    assert.equal(await image.evaluate((el) => getComputedStyle(el).objectFit), "contain");
    const previewBox = await image.boundingBox();
    assert.ok(previewBox.width >= 190 && previewBox.width <= 200.5, "preview images use the compact 200px size");
  }
  const previewImages = await page.locator("#printSheet .picking-image").evaluateAll((elements) => elements.map((element) => {
    const box = element.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, center: box.left + box.width / 2 };
  }));
  assert.ok(previewImages[1].top > previewImages[0].bottom, "preview images are stacked vertically");
  assert.ok(Math.abs(previewImages[0].center - previewImages[1].center) < 1, "preview images share one centered column");
  await page.locator("#printSheet").screenshot({ path: "test-output/picking-desktop.png" });
  await page.emulateMedia({ media: "print" });
  const printedBoxes = await page.locator("#printArea .picking-image").evaluateAll((elements) => elements.map((element) => {
    const box = element.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, center: box.left + box.width / 2 };
  }));
  assert.ok(printedBoxes[1].top > printedBoxes[0].bottom, "printed images are stacked vertically");
  assert.ok(Math.abs(printedBoxes[0].center - printedBoxes[1].center) < 1, "printed images share one centered column");
  await page.emulateMedia({ media: "screen" });
  await page.pdf({ path: "test-output/picking-print.pdf", format: "A4", printBackground: true, preferCSSPageSize: true });
  const pdfPages = JSON.parse(execFileSync(process.env.PYTHON_BIN || "python3", ["-c", `
import json
from pypdf import PdfReader
print(json.dumps([{'text': p.extract_text(), 'images': len(p.images)} for p in PdfReader('test-output/picking-print.pdf').pages]))
`], { encoding: "utf8" }));
  assert.equal(pdfPages.length, 1, "both images fit on one print page");
  assert.match(pdfPages[0].text, /Red product/);
  assert.match(pdfPages[0].text, /20 x 8 cm/);
  assert.match(pdfPages[0].text, /Blue product/);
  assert.match(pdfPages[0].text, /15 x 6 cm/);
  assert.equal(pdfPages[0].images, 2, "both images are embedded in the printed PDF");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.locator("#printSheet .picking-image").first().scrollIntoViewIfNeeded();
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
  assert.equal(enhancementCalls, 2, "reopening the same images reuses cached enhancements");
  await close();
  holdImages = true; imageGate = new Promise((resolve) => { releaseImages = resolve; });
  await open(); await print.click(); await close();
  holdImages = false; releaseImages();
  await page.waitForLoadState("networkidle");
  assert.equal(await page.evaluate(() => window.printCalls), 2, "closing a loading preview cannot open printing later");
  failEnhancements = true;
  await page.reload();
  await page.locator("#pdfFiles").waitFor();
  await page.locator('#sidebar [data-page="warehouse"]').click();
  await open(); await print.click();
  await page.waitForFunction(() => window.printCalls === 1);
  for (const image of await page.locator("#printSheet img").all())
    assert.equal(await image.evaluate((el) => el.naturalWidth), 75, "enhancement failure prints the original image");
  await close();
  failEnhancements = false;
  await open(); await print.click();
  await page.waitForFunction(() => window.printCalls === 2);
  for (const image of await page.locator("#printSheet img").all())
    assert.equal(await image.evaluate((el) => el.naturalWidth), 600, "a failed enhancement can be retried on reopening");
  for (const [index, image] of images.entries())
    assert.equal((await shared.service.getFile(`PICK-IMAGE-${index}`)).base64, image.dataUrl.split(",")[1], "stored originals stay unchanged");
  await close();
  assert.equal((await shared.service.read()).data.tasks.find((t) => t.id === task.id).status, "待领取", "previewing and printing do not advance warehouse tasks");
  assert.deepEqual(errors, []);
  console.log("Picking browser flow passed: two enhanced images without text, printing waits for enhancement, cached CPU results, original fallback/retry, unchanged stored originals, one-page PDF, mobile and close cleanup.");
} catch (error) {
  await page.screenshot({ path: "test-output/picking-failure.png", fullPage: true });
  throw error;
} finally { releaseImages(); releaseEnhancements(); await browser.close(); }
