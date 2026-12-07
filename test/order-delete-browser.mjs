import { routeWorkspace } from "./shared-fixture.mjs";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await mkdir("test-output", { recursive: true });
await page.route("**/api/bridge?*", (route) => {
  const name = new URL(route.request().url()).searchParams.get("route");
  const data = name === "meta" ? { demoEnabled: false, siteAdminConfigured: true } :
    name === "admin-session" ? { admin: true, userName: "admin" } : { ok: true };
  return route.fulfill({ contentType: "application/json", body: JSON.stringify(data) });
});
const navigate = async () => {
  if (await page.locator("#menuButton").isVisible() && await page.locator("#menuButton").getAttribute("aria-expanded") !== "true")
    await page.locator("#menuButton").click();
  await page.locator('#sidebar [data-page="orders"]').click();
  await page.locator("#workspaceSearch").fill("DELETE-");
};
const shared = await routeWorkspace(page);
const state = async () => (await shared.service.read()).data;
const fileIds = async () => [...shared.values.keys()].filter((key) => key.includes(":file:")).map((key) => key.split(":file:")[1]);
try {
  await page.goto(process.env.TEST_URL || "http://127.0.0.1:4190");
  await page.locator("#pdfFiles").waitFor();
  const ids = await page.evaluate(async () => {
    const { WorkspaceStore } = await import("/workspace-store.js");
    const store = new WorkspaceStore(localStorage, "admin");
    const draft = { store: "Delete Test Shop", recipient: "Example Buyer", country: "US", city: "Seattle", postal: "98101",
      address: "100 Example Street", quantity: 1, amount: 12, currency: "USD", stockStatus: "有货", sourceType: "pdf",
      items: [{ title: "Bookmark", quantity: 1, unitPrice: 12, sku: "BM-01", variation: "Size: 20 x 8 cm\nColor: Gold", customization: "Engrave: Alice", imageFileId: "SHARED-IMAGE" }],
      source: { fileId: "SHARED-PDF", sha256: "delete-test", imageChoices: [{ fileId: "SHARED-IMAGE" }] } };
    const first = store.saveOrder({ ...draft, externalId: "DELETE-FIRST", attachments: [{ id: "FIRST-ONLY", name: "note.pdf" }] });
    const second = store.saveOrder({ ...draft, externalId: "DELETE-SECOND" });
    const shipping = store.saveOrder({ ...draft, externalId: "DELETE-SHIPPING",
      items: [{ ...draft.items[0], imageFileId: "" }], source: {} });
    store.saveCatalog("customsCategories", { name: "测试品类", englishName: "Test goods", hsCode: "9999990000", material: "Metal", usage: "Decoration", value: 10, currency: "USD" });
    const customsCategoryId = store.data.customsCategories[0].id;
    store.review(shipping, ["BM-01"]);
    store.review(second, ["BM-01"]);
    store.createShipment(second, { preset: "P-01", warehouse: "东京仓", weight: 180, customsCategoryId });
    const task = store.data.tasks.find((t) => t.orderId === second);
    store.advanceTask(task.id); store.advanceTask(task.id); store.advanceTask(task.id, { weight: 180 });
    store.advanceTask(task.id, { printed: true }); store.advanceTask(task.id, { confirmed: true });
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("etsyshipping-files", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("files", { keyPath: "id" });
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction("files", "readwrite"), files = tx.objectStore("files");
        for (const id of ["SHARED-PDF", "SHARED-IMAGE", "FIRST-ONLY"])
          files.put({ id, name: id, blob: id === "SHARED-IMAGE"
            ? new Blob([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="), (c) => c.charCodeAt(0))], { type: "image/png" })
            : new Blob(["%PDF-1.4 test fixture " + id], { type: "application/pdf" }) });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = reject;
      };
    });
    return { first, second, shipping };
  });
  await page.reload(); await page.locator("#pdfFiles").waitFor();
  await page.locator('#sidebar [data-page="shipping"]').click();
  await page.locator('table [data-action="select"][data-id="' + ids.shipping + '"]').click();
  assert.equal(await page.locator('[data-action="delete-order"][data-id="' + ids.shipping + '"]').count(), 2);
  await page.locator('table [data-action="delete-order"][data-id="' + ids.shipping + '"]').click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector("#workDialog").open);
  assert.equal((await state()).orders.some((o) => o.id === ids.shipping), false);
  await navigate();
  await page.waitForFunction(() => [...document.querySelectorAll(".order-card img")].every((image) => image.naturalWidth > 0));
  await page.locator('.stock-filter-panel [data-action="craft-filter"][data-id="未分类"]').click();
  assert.equal(await page.locator(".order-card").count(), 2);
  await page.locator('.stock-filter-panel [data-action="craft-filter"][data-id=""]').click();
  assert.equal(await page.locator(".order-card-items").count(), 0, "order cards omit the product description row");
  assert.match(await page.locator(`.order-card[data-order="${ids.first}"]`).innerText(), /颜色\s+Gold[\s\S]*尺寸\s+20 x 8 cm[\s\S]*数量\s+× 1[\s\S]*定制内容\s+Engrave: Alice/);
  await page.locator(".order-card img").first().click();
  await page.locator("#imageViewerDialog[open]").waitFor();
  assert.equal(await page.locator("#imageViewerDialog img").evaluate((image) => image.naturalWidth > 0), true);
  await page.locator("#imageViewerDialog [data-image-close]").click();
  await page.locator("#imageViewerDialog[open]").waitFor({ state: "hidden" });
  const processButton = page.locator(`.order-card[data-order="${ids.first}"] [data-action="toggle-processed"]`);
  assert.equal(await processButton.innerText(), "未处理");
  await processButton.click();
  await page.waitForFunction((id) => document.querySelector(`.order-card[data-order="${id}"] [data-action="toggle-processed"]`)?.textContent === "已处理", ids.first);
  assert.equal(await page.locator(`.order-card[data-order="${ids.first}"] [data-action="toggle-processed"]`).innerText(), "已处理");
  assert.equal((await state()).orders.find((order) => order.id === ids.first).processed, true);
  assert.equal(await page.locator('.order-card [data-action="delete-order"]').count(), 2);
  await page.locator(`.order-card[data-order="${ids.first}"] .order-check`).check();
  await page.locator(`[data-action="delete-order"][data-id="${ids.first}"]`).click();
  await page.locator("#workDialog[open]").waitFor();
  assert.match(await page.locator("#workDialog").innerText(), /DELETE-FIRST/);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "取消");
  await page.screenshot({ path: "test-output/order-delete-desktop.png" });
  await page.getByRole("button", { name: "取消", exact: true }).click();
  assert.ok((await state()).orders.some((o) => o.id === ids.first));
  assert.equal((await fileIds()).length, 3);
  await page.locator(`[data-action="delete-order"][data-id="${ids.first}"]`).click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector("#workDialog").open);
  assert.equal((await state()).orders.some((o) => o.id === ids.first), false);
  assert.equal((await fileIds()).length, 2);
  assert.match(await page.locator("#selectionCount").innerText(), /已选 0 项/);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: "test-output/order-delete-card-mobile.png", fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator(`[data-action="order"][data-id="${ids.second}"]`).click();
  await page.locator("#workDialog .product-thumb").first().click();
  await page.locator("#imageViewerDialog[open]").waitFor();
  assert.equal(await page.locator("#workDialog[open]").count(), 1, "image viewer keeps the order detail open");
  await page.keyboard.press("Escape");
  await page.locator("#imageViewerDialog[open]").waitFor({ state: "hidden" });
  await page.locator('#workDialog [data-action="delete-order"]').click();
  await page.getByRole("button", { name: "确认删除", exact: true }).waitFor();
  assert.match(await page.locator("#workDialog").innerText(), /1 条物流记录、1 条仓库任务、1 条人工回填记录/);
  await page.screenshot({ path: "test-output/order-delete-mobile.png" });
  assert.equal(await page.evaluate(() => document.querySelector("#workDialog").scrollWidth <= document.querySelector("#workDialog").clientWidth), true);
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector("#workDialog").open);
  for (const key of ["orders", "shipments", "tasks", "returns"])
    assert.equal((await state())[key].some((row) => row.id === ids.second || row.orderId === ids.second), false);
  assert.deepEqual(await fileIds(), []);
  await page.reload(); await page.locator("#pdfFiles").waitFor(); await navigate();
  assert.equal(await page.locator(".order-card").count(), 0);
  assert.match(await page.locator("#pageContent").innerText(), /暂无符合条件的订单/);
  assert.deepEqual(errors, []);
  console.log("Order deletion browser flow passed: cancel, confirm, selection, shared files, detail action, related records, reload and mobile layouts.");
} catch (error) {
  await page.screenshot({ path: "test-output/order-delete-failure.png", fullPage: true });
  throw error;
} finally { await browser.close(); }
