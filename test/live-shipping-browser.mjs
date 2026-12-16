// Run against the local UI only. All API requests use in-memory fixtures.
import assert from "node:assert/strict";
import { sharedFixture, routeWorkspace, exampleOrder } from "./shared-fixture.mjs";
import { emptyWorkspace } from "../dist/workspace-sharing.js";
import { workspacePrefix } from "../lib/shared-workspace.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  const data = emptyWorkspace();
  data.orders.push({ ...exampleOrder, id: "ORD-BROWSER", number: "TEST-01", status: "待选物流",
    craftCategory: "未分类", sku: "BM-01", phone: "15551234567", state: "WA" });
  data.customsCategories.push({ id: "C-01", name: "书签", englishName: "Brass bookmark", hsCode: "830629",
    material: "Brass", usage: "Decoration", value: 12, currency: "USD", enabled: true });
  const shared = sharedFixture();
  shared.values.set(workspacePrefix() + ":data", JSON.stringify(data));
  await routeWorkspace(context, shared);
  await context.route("**/api/bridge?*", (route) => route.fulfill({ json: { siteAdminConfigured: true, admin: true, userName: "admin" } }));
  await context.route("**/api/logistics", (route) => route.fulfill({ json: { providers: [
    { id: "jiehang", name: "杰航国际", configured: true, fields: [] },
    { id: "fourpx", name: "递四方 4PX", configured: true, fields: [] },
  ] } }));
  const submitted = [], errors = [];
  let labels = 0;
  await context.route("**/api/live-shipment?label=*", (route) => {
    labels++;
    return route.fulfill({ contentType: "image/png", body: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64") });
  });
  await context.route("**/api/live-shipment", async (route) => {
    const body = route.request().postDataJSON();
    if (body.action === "channels") return route.fulfill({ json: { channels: [{ name: "小包", code: "JH001" }] } });
    submitted.push(body);
    const { data } = await shared.service.read();
    if (body.action === "refreshTracking") {
      await shared.service.mutate({ action: "updateLiveTracking", operationId: crypto.randomUUID(),
        revision: data.revision, args: [body.shipmentId, "TRACK-UPDATED"] }, "admin", true);
      return route.fulfill({ json: { tracking: "TRACK-UPDATED" } });
    }
    const cancel = body.action === "cancelLive";
    const { result } = await shared.service.mutate({
      action: cancel ? "cancelLiveShipment" : "recordLiveShipment", operationId: crypto.randomUUID(), revision: data.revision,
      args: cancel ? [body.shipmentId, "BILL1", "用户撤销"] : [body.orderId, body.values,
        { provider: body.provider, corpBillid: "BILL1", tracking: "TRACK", customerNumber: "REF" }],
    }, "admin", true);
    await route.fulfill({ json: result });
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.printCount = 0;
    window.print = () => { window.printCount++; };
  });
  page.setDefaultTimeout(5500);
  page.on("pageerror", (e) => errors.push(e.message));
  const go = (name) => page.locator(`#sidebar [data-page="${name}"]`).click();
  const submit = () => page.locator('#workForm [type="submit"]').click();
  await page.goto(process.env.TEST_URL || "http://127.0.0.1:4190");
  await page.locator("#pdfFiles").waitFor();
  await go("logistics");
  await page.locator('[data-action="logistics-channels"][data-id="jiehang"]').click();
  await page.selectOption("#field-channel", "JH001");
  await submit();
  await page.locator("#workDialog[open]").waitFor({ state: "hidden" });
  for (const [id, provider, name] of [["jiehang", "杰航国际", "杰航"], ["fourpx", "递四方 4PX", "递四方"]]) {
    await go("shipping");
    await page.locator('[data-action="shipping-draft"]').click();
    await page.selectOption("#field-provider", provider);
    await page.selectOption("#field-preset", { index: 1 });
    assert.equal(await page.isVisible("#fourpxOptions"), id === "fourpx");
    assert.equal(await page.isVisible("#jiehangOptions"), id === "jiehang");
    if (id === "fourpx") {
      await page.selectOption("#field-dutyType", "F");
      await page.selectOption("#field-deliveryType", "2");
      await page.selectOption("#field-battery", "N");
    }
    await page.check('#workForm [type="checkbox"]');
    await page.getByRole("button", { name: "向" + name + "申请物流单号" }).click();
    await page.getByRole("button", { name: "打印" + name + "面单" }).first().waitFor();
    assert.equal(submitted.at(-1).provider, id);
    assert.equal("dutyType" in submitted.at(-1).values, id === "fourpx");
    await go("tracking");
    await page.locator('[data-action="shipment"]').first().click();
    await page.getByRole("button", { name: "从" + name + "刷新追踪号" }).click();
    await page.locator("#workDialog").getByText("TRACK-UPDATED", { exact: true }).waitFor();
    await page.locator("#workDialog").getByRole("button", { name: "打印" + name + "面单" }).click();
    await page.waitForFunction((n) => window.printCount === n, id === "jiehang" ? 1 : 2);
    await page.locator("#workDialog [data-close]").first().click();
    await go("shipping");
    await page.getByRole("button", { name: "撤销" + name + "并退回" }).click();
    await page.locator('[data-action="shipping-draft"]').waitFor();
  }
  assert.deepEqual(errors, []);
  assert.equal(submitted.length, 6);
  assert.equal(labels, 2);
  console.log("渠道添加、两家正式发货草稿、代打单、追踪号刷新、单次打印与撤销回退通过（模拟接口）");
} finally { await browser.close(); }
