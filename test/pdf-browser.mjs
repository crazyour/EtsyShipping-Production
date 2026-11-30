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
  assert.equal(await page.locator("#field-store").inputValue(), "Test Shop");
  assert.equal(await page.locator("#field-state").inputValue(), "Colorado");
  await page.locator("#field-address2").fill("Unit 20");
  await page.locator('[name="sourceConfirmed"]').check();
  await submit();
  const order = await page.evaluate(() => JSON.parse(localStorage.getItem("etsyshipping.workspace.v1")).orders.find((o) => o.externalId === "9990001234"));
  assert.equal(order.quantity, 7); assert.equal(order.items.length, 2); assert.equal(order.synthetic, false);
  assert.equal(order.address2, "Unit 20");
  await upload();
  await page.getByText("此 PDF 已保存在当前工作区，未再次调用模型。").waitFor();
  assert.equal(extractionCalls, 2);
  await navigate("orders");
  await page.locator("#workspaceSearch").fill("9990001234");
  const card = page.locator(".order-card");
  await card.locator("img").waitFor();
  await page.waitForFunction(() => document.querySelector(".order-card img")?.naturalWidth > 0);
  assert.match(await card.innerText(), /LD-389- ring bells/);
  await page.screenshot({ path: "test-output/pdf-orders-desktop.png", fullPage: true });
  await card.locator('[data-action="order"]').click();
  await page.locator(".address-grid").waitFor();
  assert.match(await page.locator(".address-grid").innerText(), /Unit 20/);
  assert.equal(await page.locator("#workDialog .product-thumb").count(), 2);
  await page.waitForFunction(() => [...document.querySelectorAll("#workDialog .product-thumb")].every((img) => img.naturalWidth > 0));
  await page.screenshot({ path: "test-output/pdf-detail-desktop.png" });
  await page.locator("#review-sku-0").selectOption("BM-01");
  await page.locator("#review-sku-1").selectOption("NP-01");
  await page.locator('[name="reviewed"]').check();
  await submit();
  await page.reload();
  await page.locator("#pdfFiles").waitFor();
  await navigate("orders");
  await page.locator("#workspaceSearch").fill("9990001234");
  await page.locator('[data-action="order"]').click();
  await page.locator(".address-grid").waitFor();
  assert.match(await page.locator("#workDialog").innerText(), /待选物流/);
  const persisted = await page.evaluate((id) => JSON.parse(localStorage.getItem("etsyshipping.workspace.v1")).orders.find((o) => o.id === id), order.id);
  assert.equal(persisted.items.length, 2);
  assert.deepEqual(persisted.items.map((i) => i.sku), ["BM-01", "NP-01"]);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: "test-output/pdf-detail-mobile.png" });
  assert.equal(await page.evaluate(() => document.querySelector("#workDialog").scrollWidth <= document.querySelector("#workDialog").clientWidth), true, "mobile dialog overflow");
  await close();
  await page.screenshot({ path: "test-output/pdf-orders-mobile.png", fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "mobile cards overflow");
  await navigate("upload");
  await page.screenshot({ path: "test-output/pdf-upload-mobile.png", fullPage: true });
  await page.locator("#menuButton").click();
  await page.locator("#logoutButton").click();
  await page.locator("#loginView").waitFor();
  assert.equal(await page.locator(".pdf-job").count(), 0);
  assert.deepEqual(errors, []);
  console.log("PDF browser flow passed: key missing, API error/retry, binary upload, two-item preview/edit/save, duplicate detection, images, per-item review, reload, mobile, logout.");
} catch (error) {
  await page.screenshot({ path: "test-output/pdf-failure.png", fullPage: true });
  console.error(await page.locator("body").innerText());
  throw error;
} finally { await browser.close(); }
