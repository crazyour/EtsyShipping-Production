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
  await page.locator('#sidebar [data-page="shipping"]').click();
  assert.match(await page.locator("#pageContent").innerText(), /STOCK-DIRECT-1/);
  assert.deepEqual(errors, []);
  console.log("Stocked PDF order saved directly to shipping without reserving stock");
} finally {
  await browser.close();
}
