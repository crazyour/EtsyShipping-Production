import assert from "node:assert/strict";
import { emptyWorkspace } from "../dist/workspace-sharing.js";
import { workspacePrefix } from "../lib/shared-workspace.mjs";
import { routeWorkspace } from "./shared-fixture.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const context = await browser.newContext();
const page = await context.newPage();
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const shared = await routeWorkspace(context);
const data = emptyWorkspace();
data.inventory.push({ id: "INV-READY", sku: "READY-1", quantity: 2, createdAt: new Date().toISOString() });
data.customsCategories.push({ id: "CAT-READY", name: "装饰品", englishName: "Decoration", hsCode: "830629",
  material: "Metal", usage: "Decoration", value: 12, currency: "USD", enabled: true });
shared.values.set(`${workspacePrefix()}:data`, JSON.stringify(data));
const extracted = { orders: [{ externalId: "STOCK-DIRECT-1", store: "Test Shop", recipient: "Ready Buyer",
  country: "US", city: "Seattle", postal: "98101", address: "100 Example Street",
  subtotal: 24, amount: 24, currency: "USD", items: [{ title: "Ready product", sku: "READY-1",
    quantity: 2, unitPrice: 12, imageId: "" }] }], images: [], warnings: [], issues: [],
  attempts: [{ model: "fixture" }], pageCount: 1, sourceText: "Ready product x 2" };
await page.route("**/api/bridge?*", async (route) => {
  const name = new URL(route.request().url()).searchParams.get("route");
  const response = name === "meta" ? { demoEnabled: false, siteAdminConfigured: true } :
    name === "runtime" ? { ok: true } : name === "admin-session" ? { admin: true, userName: "admin" } :
    name === "pdf-status" ? { configured: true } : { ok: true };
  await route.fulfill({ contentType: "application/json", body: JSON.stringify(response) });
});
await page.route("**/api/pdf_extract", (route) => route.fulfill({ contentType: "application/json",
  body: JSON.stringify(extracted) }));
await page.route("**/api/live-shipment", async (route) => {
  const body = route.request().postDataJSON();
  if (body.action === "refreshTracking")
    return route.fulfill({ status: 422, json: { error: "暂未生成追踪号" } });
  const { data: latest } = await shared.service.read();
  const { result } = await shared.service.mutate({ action: "recordLiveShipment", revision: latest.revision,
    operationId: crypto.randomUUID(), args: [body.orderId, body.values,
      { provider: "takesend", corpBillid: "TS-STOCK", tracking: "", customerNumber: "ETSY-STOCK-DIRECT-1" }] }, "admin", true);
  await route.fulfill({ json: result });
});
try {
  await page.goto(process.env.TEST_URL || "http://127.0.0.1:4190");
  await page.locator("#pdfFiles").waitFor();
  await page.locator("#pdfCraftCategory").selectOption("未分类");
  await page.locator("#pdfFiles").setInputFiles({ name: "stock.pdf", mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\nfixture\n") });
  await page.locator('[data-action="pdf-review"]').click();
  assert.equal(await page.locator("#field-stockStatus").count(), 0);
  await page.locator('[name="sourceConfirmed"]').check();
  await page.locator('#workForm [type="submit"]').click();
  await page.locator("#workDialog[open]").waitFor({ state: "hidden" });
  const saved = (await shared.service.read()).data;
  const order = saved.orders.find((row) => row.externalId === "STOCK-DIRECT-1");
  assert.equal(order.status, "待选物流");
  assert.equal(order.stockStatus, "有货");
  assert.equal(saved.inventory.find((row) => row.sku === "READY-1").quantity, 2);
  await page.locator('#sidebar [data-page="orders"]').click();
  const card = page.locator(`.order-card[data-order="${order.id}"]`);
  assert.match(await card.innerText(), /待选物流/);
  assert.equal(await card.locator('[data-action="toggle-processed"], [data-action="confirm-review"]').count(), 0);
  await card.locator('[data-action="goto-shipping-order"]').click();
  assert.match(await page.locator("#pageContent").innerText(), /STOCK-DIRECT-1/);
  assert.equal(await page.locator('#sidebar [data-page="shipping"]').getAttribute("aria-current"), "page");
  await page.locator(`[data-action="select"][data-id="${order.id}"]`).click();
  await page.locator(`[data-action="shipping-draft"][data-id="${order.id}"]`).click();
  await page.locator("#field-provider").selectOption("泰嘉物流");
  await page.locator("#field-preset").selectOption("P-TS-US_E_V");
  await page.locator("#field-customsCategoryId").selectOption("CAT-READY");
  await page.locator('#workForm [type="checkbox"]').check();
  await page.getByRole("button", { name: "向泰嘉申请物流单号" }).click();
  await page.locator('[data-action="proxy-stock-filter"][data-id="库存货|有货"]').waitFor();
  assert.equal(await page.locator('[data-action="proxy-stock-filter"][data-id="库存货|有货"]').getAttribute("aria-pressed"), "true");
  assert.match(await page.locator(".proxy-print-orders").innerText(), /STOCK-DIRECT-1/);
  assert.equal(await page.locator('.proxy-print-order [data-action="toggle-proxy-stock"]').count(), 0);
  assert.equal((await shared.service.read()).data.inventory.find((row) => row.sku === "READY-1").quantity, 0);
  assert.deepEqual(errors, []);
  console.log("Stocked PDF order moved directly to shipping and appeared in inventory available after label creation");
} finally {
  await browser.close();
}
