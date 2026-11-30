import { routeWorkspace } from "./shared-fixture.mjs";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(12000);
const shared = await routeWorkspace(context);
const base = process.env.TEST_URL || "http://127.0.0.1:4190";
await mkdir("test-output", { recursive: true });
// Real PDF parser + synthetic model fixture. No customer files or paid API requests.
execFileSync(process.env.PYTHON_BIN || "python3", ["-c", `
import json, sys
from pathlib import Path
sys.path.insert(0, 'test')
from pdf_fixture import pdf_bytes, order
from lib.pdf_orders import process_pdf
raw=pdf_bytes()
Path('test-output/fixture.pdf').write_bytes(raw)
r=process_pdf(raw, lambda document, model, feedback=None: ([order()], {'model':model,'inputTokens':100,'outputTokens':100}))
Path('test-output/pdf-result.json').write_text(json.dumps(r))
`]);
const fixture = JSON.parse(await readFile("test-output/pdf-result.json", "utf8"));
fixture.orders[0].items[1].sku = null; // Missing SKU stays optional.
fixture.orders[0].isGift = false; // A message must not depend on this flag.
const giftMessage = 'Happy birthday, <Taylor>!\n愿你每天快乐。\nLove, "Sam"';
let extractionCalls = 0, providerError = false, loggedIn = true, configured = true;
await page.route("**/api/bridge?*", async (route) => {
  const name = new URL(route.request().url()).searchParams.get("route");
  let data = {}, status = 200;
  if (name === "meta") data = { demoEnabled: false, siteAdminConfigured: true, upstream: "https://test.invalid" };
  else if (name === "runtime") data = { ok: true };
  else if (name === "admin-session") data = { admin: loggedIn, userName: "admin" };
  else if (name === "pdf-status") data = { configured };
  else if (name === "admin-logout") { loggedIn = false; data = { ok: true }; }
  else { status = 404; data = { error: "Unavailable in test" }; }
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
});
await page.route("**/api/pdf_extract", async (route) => {
  extractionCalls++;
  assert.equal(route.request().headers()["content-type"], "application/pdf");
  assert.ok(route.request().postDataBuffer().subarray(0, 5).equals(Buffer.from("%PDF-")));
  await route.fulfill({ status: providerError ? 429 : 200, contentType: "application/json", body: JSON.stringify(providerError ? { error: "GPT API 额度不足，请检查余额。" } : fixture) });
});
const navigate = async (name) => {
  if (await page.locator("#menuButton").isVisible() && await page.locator("#menuButton").getAttribute("aria-expanded") !== "true") await page.locator("#menuButton").click();
  await page.locator(`#sidebar [data-page="${name}"]`).click();
};
const close = async () => { await page.locator("#workDialog [data-close]").first().click(); await page.waitForFunction(() => !document.querySelector("#workDialog").open); };
const upload = () => page.locator("#pdfFiles").setInputFiles("test-output/fixture.pdf");
const submit = async () => { await page.locator('#workForm [type="submit"]').click(); await page.waitForFunction(() => !document.querySelector("#workDialog").open); };
try {
  await page.goto(base);
  await page.locator("#pdfFiles").waitFor();
  assert.equal(await page.locator('[data-page="etsyCloud"]').count(), 0);
  await page.screenshot({ path: "test-output/pdf-upload-desktop.png", fullPage: true });
  configured = false; await upload();
  await page.getByRole("alert").filter({ hasText: "OPENAI_API_KEY" }).waitFor();
  assert.equal(extractionCalls, 0);
  configured = true; providerError = true; await upload();
  await page.locator('[data-action="pdf-retry"]').waitFor();
  assert.match(await page.locator(".pdf-job").innerText(), /额度不足/);
  providerError = false; await page.locator('[data-action="pdf-retry"]').click();
  await page.locator('[data-action="pdf-review"]').waitFor();
  assert.equal(extractionCalls, 2);
  assert.match(await page.locator(".pdf-order-card").innerText(), /2 种商品 · 7 件/);
  await page.screenshot({ path: "test-output/pdf-extracted-desktop.png", fullPage: true });
  await page.locator('[data-action="pdf-review"]').click();
  await page.locator(".order-item-editor").first().waitFor();
  assert.equal(await page.locator(".order-item-editor").count(), 2);
  assert.equal(await page.locator('[data-item-field="sku"]').nth(0).inputValue(), "LD-443-6-bells");
  assert.equal(await page.locator('[data-item-field="sku"]').nth(1).inputValue(), "");
  assert.equal(await page.locator("#field-store").inputValue(), "Test Shop");
  assert.equal(await page.locator("#field-state").inputValue(), "Colorado");
  await page.locator("#field-address2").fill("Unit 20");
  const giftField = page.getByLabel("Gift message（礼品留言，可选）", { exact: true });
  assert.equal(await giftField.inputValue(), "", "PDF without gift text still shows the field");
  assert.equal(await giftField.getAttribute("required"), null);
  await giftField.fill(giftMessage);
  await page.locator('[name="sourceConfirmed"]').check();
  await submit();
  const order = (await shared.service.read()).data.orders.find((o) => o.externalId === "9990001234");
  assert.equal(order.quantity, 7); assert.equal(order.items.length, 2); assert.equal(order.synthetic, false);
  assert.equal(order.address2, "Unit 20");
  assert.equal(order.number, "ETSY-9990001234");
  assert.equal(order.giftMessage, giftMessage); assert.equal(order.isGift, false);
  await upload();
  await page.getByText("此 PDF 已保存在当前工作区，未再次调用模型。").waitFor();
  assert.equal(extractionCalls, 2);
  await navigate("orders");
  await page.locator("#workspaceSearch").fill("9990001234");
  const card = page.locator(".order-card");
  await card.locator("img").waitFor();
  await page.waitForFunction(() => document.querySelector(".order-card img")?.naturalWidth > 0);
  assert.match(await card.innerText(), /LD-443-6-bells/);
  await page.screenshot({ path: "test-output/pdf-orders-desktop.png", fullPage: true });
  await card.locator('[data-action="order"]').click();
  await page.locator(".address-grid").waitFor();
  assert.match(await page.locator(".address-grid").innerText(), /Unit 20/);
  assert.equal(await page.locator("#workDialog .gift-message").textContent(), giftMessage);
  assert.equal(await page.locator("#workDialog .gift-message taylor").count(), 0, "gift text is escaped");
  assert.equal(await page.locator("#workDialog .gift-message").evaluate((el) => getComputedStyle(el).whiteSpace), "pre-wrap");
  assert.equal(await page.locator("#workDialog .product-thumb").count(), 2);
  await page.waitForFunction(() => [...document.querySelectorAll("#workDialog .product-thumb")].every((img) => img.naturalWidth > 0));
  await page.screenshot({ path: "test-output/pdf-detail-desktop.png" });
  assert.equal(await page.locator("#review-sku-0").inputValue(), "LD-443-6-bells");
  assert.equal(await page.locator("#review-sku-1").inputValue(), "");
  assert.equal(await page.locator("#review-sku-0").getAttribute("required"), null);
  assert.equal(await page.locator("#review-sku-1").getAttribute("required"), null);
  const manualSku = '001-manual-"A"';
  await page.getByRole("textbox", { name: "第 1 件商品的 SKU（可选）", exact: true }).fill(manualSku);
  await page.setViewportSize({ width: 375, height: 812 });
  assert.equal(await page.getByRole("textbox", { name: "第 1 件商品的 SKU（可选）", exact: true }).inputValue(), manualSku);
  assert.equal(await page.evaluate(() => document.querySelector("#workDialog").scrollWidth <= document.querySelector("#workDialog").clientWidth), true, "mobile SKU editor overflow");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('[name="reviewed"]').check();
  await submit();
  await page.reload();
  await page.locator("#pdfFiles").waitFor();
  await navigate("orders");
  await page.locator("#workspaceSearch").fill("9990001234");
  await page.locator('[data-action="order"]').click();
  await page.locator(".address-grid").waitFor();
  assert.match(await page.locator("#workDialog").innerText(), /待选物流/);
  const persisted = (await shared.service.read()).data.orders.find((o) => o.id === order.id);
  assert.equal(persisted.items.length, 2);
  assert.equal(persisted.giftMessage, giftMessage);
  assert.deepEqual(persisted.items.map((i) => i.sku), [manualSku, ""]);
  assert.equal(persisted.items[0].platformSku, "LD-443-6-bells");
  assert.equal(persisted.weight, 0);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: "test-output/pdf-detail-mobile.png" });
  assert.equal(await page.evaluate(() => document.querySelector("#workDialog").scrollWidth <= document.querySelector("#workDialog").clientWidth), true, "mobile dialog overflow");
  await close();
  await page.screenshot({ path: "test-output/pdf-orders-mobile.png", fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "mobile cards overflow");
  await page.locator('[data-action="order"]').click();
  await page.locator('#workDialog [data-action="print-order"]').click();
  await page.locator("#printSheet").waitFor();
  assert.match(await page.locator("#printSheet").innerText(), /业务单号：ETSY-9990001234/);
  assert.equal(await page.locator("#printSheet .gift-message").textContent(), giftMessage);
  await close();
  await page.setViewportSize({ width: 1440, height: 1000 });
  const downloaded = page.waitForEvent("download");
  await page.locator('[data-action="export-orders"]').click();
  const exported = await downloaded;
  const csv = await readFile(await exported.path(), "utf8");
  const { csvParse } = await import("../dist/workspace-store.js");
  assert.equal(csvParse(csv).find((o) => o.externalId === "9990001234").giftMessage, giftMessage);
  await page.locator('[data-action="order"]').click();
  await page.locator('#workDialog [data-action="edit-order"]').click();
  await page.locator("#field-giftMessage").waitFor();
  assert.equal(await page.locator("#field-giftMessage").inputValue(), giftMessage);
  assert.equal(await page.locator('[data-item-field="sku"]').first().inputValue(), manualSku);
  await page.locator("#field-giftMessage").fill("");
  for (const input of await page.locator('[data-item-field="sku"]').all()) await input.fill("");
  await page.locator('[name="sourceConfirmed"]').check();
  await submit();
  assert.equal((await shared.service.read()).data.orders.find((o) => o.id === order.id).giftMessage, "");
  await page.locator('[data-action="order"]').click();
  await page.locator("#workDialog .gift-message").waitFor();
  assert.equal(await page.locator("#workDialog .gift-message").textContent(), "未填写");
  assert.equal(await page.locator("#review-sku-0").inputValue(), "");
  assert.equal(await page.locator("#review-sku-1").inputValue(), "");
  await close();
  await page.locator(".order-card .order-check").check();
  await page.locator('[data-action="bulk-review"]').click();
  await page.locator('#workForm [type="submit"]').waitFor();
  await submit();
  const noSku = (await shared.service.read()).data.orders.find((o) => o.id === order.id);
  assert.equal(noSku.status, "待选物流");
  assert.deepEqual(noSku.items.map((item) => item.sku), ["", ""]);
  await navigate("upload");
  await page.locator('[data-action="pdf-manual"]').click();
  await page.locator("#field-giftMessage").waitFor();
  assert.equal(await page.locator("#field-giftMessage").inputValue(), "");
  await close();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: "test-output/pdf-upload-mobile.png", fullPage: true });
  await page.locator("#menuButton").click();
  await page.locator("#logoutButton").click();
  await page.locator("#loginView").waitFor();
  assert.equal(await page.locator(".pdf-job").count(), 0);
  assert.deepEqual(errors, []);
  console.log("PDF browser flow passed: key missing, API error/retry, binary upload, two-item preview/edit/save, duplicate detection, images, automatic/optional/manual SKU, blank-SKU bulk review, reload, optional gift message/edit/print/export/clear, mobile, logout.");
} catch (error) {
  await page.screenshot({ path: "test-output/pdf-failure.png", fullPage: true });
  console.error(await page.locator("body").innerText());
  throw error;
} finally { await browser.close(); }
