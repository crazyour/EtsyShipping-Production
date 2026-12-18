// Run with PLAYWRIGHT_MODULE pointing to an installed playwright module.
import assert from "node:assert/strict";
import { seedWorkspace } from "../dist/workspace-store.js";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH
    ? { executablePath: process.env.CHROMIUM_PATH }
    : {}),
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const base = process.env.TEST_URL || "http://127.0.0.1:4190";
const navigate = async (name) => {
  await page.locator(`#sidebar [data-page="${name}"]`).click();
};
const action = async (name, id) => {
  await page
    .locator(`[data-action="${name}"]${id ? `[data-id="${id}"]` : ""}`)
    .first()
    .click();
};
const submit = async () => {
  await page.locator('#workForm [type="submit"]').click();
  await page.waitForFunction(
    () => !document.querySelector("#workDialog").open,
    null,
    { timeout: 12000 },
  );
};
const fill = async (values) => {
  for (const [key, value] of Object.entries(values))
    await page.locator(`#field-${key}`).fill(String(value));
};
try {
  await page.goto(base);
  await page.waitForFunction(() =>
    document.querySelector("#serverBadge").textContent.includes("正常"),
  );
  await page.locator("#userName").fill("admin");
  await page.locator("#password").fill("admin");
  await page.locator("#loginButton").click();
  await page.locator("#pageContent h1").waitFor();
  const desktopNav = await page.locator("#sidebar").boundingBox();
  const desktopMain = await page.locator(".app-main").boundingBox();
  assert.ok(desktopNav.width >= 1400 && desktopMain.y >= desktopNav.y + desktopNav.height,
    "desktop navigation sits horizontally above the workspace");
  await mkdir("test-output", { recursive: true });
  await page.screenshot({
    path: "test-output/dashboard-desktop.png",
    fullPage: true,
  });
  for (const name of [
    "upload",
    "orders",
    "shipping",
    "proxyPrint",
    "inventory",
    "warehouse",
    "returns",
    "tracking",
    "master",
    "logistics",
    "labels",
    "settings",
    "dashboard",
  ]) {
    await navigate(name);
    assert.ok(await page.locator("#pageContent h1").textContent());
  }
  assert.equal(await page.locator('[data-page="admin"]').count(), 0);
  await page.locator('[data-tracking-exception]').click();
  assert.equal(await page.locator('#pageContent h1').innerText(), '异常件');
  assert.equal(await page.locator('#statusFilter').inputValue(), '运输异常');
  assert.equal(await page.locator('[data-tracking-exception]').getAttribute('aria-current'), 'page');
  assert.match(await page.locator('#pageContent tbody').innerText(), /地址待确认/);
  await navigate('tracking');
  assert.equal(await page.locator('#statusFilter').inputValue(), '');
  assert.equal(await page.locator('[data-tracking-exception]').getAttribute('aria-current'), null);
  await navigate("logistics");
  assert.match(await page.locator("#pageContent").innerText(), /云途物流[\s\S]*燕文物流[\s\S]*递四方 4PX[\s\S]*菜鸟国际快递[\s\S]*顺丰国际/);
  assert.equal(await page.locator(".logistics-card").count(), 8);
  assert.match(await page.locator("#pageContent").innerText(), /本机演练模式/);
  assert.equal(await page.locator('[data-action="logistics-edit"]').count(), 0);
  await navigate("labels");
  assert.equal(await page.locator(".label-config-card").count(), seedWorkspace().presets.length);
  assert.match(await page.locator("#pageContent").innerText(), /国际电商专递-CD[\s\S]*欧洲-泡货专线[\s\S]*敏货电商专递/);
  await action("label-settings-edit", "P-SF-INT0263");
  assert.equal(await page.locator("#field-labelFormat").inputValue(), "PDF");
  await page.locator("#field-paper").selectOption("100×100mm");
  await page.locator("#field-labelOrientation").selectOption("横向");
  await page.locator("#field-labelScaleMode").selectOption("适应纸张");
  await page.locator("#field-labelCopies").fill("2");
  await submit();
  assert.match(await page.locator("#pageContent").innerText(), /100×100mm · 横向[\s\S]*适应纸张 · 2 份/);
  await navigate("master");
  await action("catalog", "craftCategories");
  await action("new-catalog", "craftCategories");
  await fill({ name: "浏览器雕刻工艺", notes: "浏览器回归测试分类" });
  await submit();
  assert.match(await page.locator("#pageContent").innerText(), /浏览器雕刻工艺/);
  await page.locator("tr", { hasText: "浏览器雕刻工艺" }).locator('[data-action="new-subcategory"]').click();
  await fill({ name: "浏览器精细雕刻", notes: "管理员创建的下级分类" });
  await submit();
  assert.match(await page.locator("#pageContent").innerText(), /浏览器精细雕刻/);
  assert.ok(await page.locator('[data-action="delete-craft-category"]').count() >= 2);
  await action("catalog", "customsCategories");
  await action("new-catalog", "customsCategories");
  await fill({
    name: "金属装饰品", englishName: "Metal decoration", hsCode: "9999990000",
    material: "Iron", usage: "Wall Decor", value: 12,
    manufacturerId: "MFR-BROWSER", euMPid: "gb-bxg", euNsPid: "bxg-ty", euSPid: "STD-TEST",
  });
  await page.locator("#field-currency").selectOption("USD");
  await submit();
  assert.match(await page.locator("#pageContent").innerText(), /金属装饰品/);
  await navigate("upload");
  await action("pdf-manual");
  await fill({
    externalId: "BROWSER-TEST",
    recipient: "Browser Buyer",
    country: "US",
    city: "Seattle",
    postal: "98101",
    address: "Example Test Road",
    amount: 24,
    weight: 180,
  });
  await page.locator("#field-craftCategory").selectOption("浏览器精细雕刻");
  await page.locator("#field-stockStatus").selectOption("有货");
  const firstItem = page.locator(".order-item-editor").first();
  await firstItem.locator('[data-item-field="title"]').fill("Browser test bookmark");
  await firstItem.locator('[data-item-field="quantity"]').fill("2");
  await firstItem.locator('[data-item-field="sku"]').fill("BM-01");
  await firstItem.locator('[data-item-field="variation"]').fill("Size: 10 cm; Color: Gold");
  await firstItem.locator('[data-item-field="customization"]').fill("Engrave: Browser Buyer");
  await firstItem.locator("[data-item-image-upload]").setInputFiles({
    name: "bookmark.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zt9sAAAAASUVORK5CYII=", "base64"),
  });
  assert.equal(await firstItem.locator(".item-image-preview img").count(), 1);
  await page.locator("#addOrderItem").click();
  assert.equal(await page.locator(".order-item-editor").count(), 2);
  const secondItem = page.locator(".order-item-editor").nth(1);
  await secondItem.locator('[data-item-field="title"]').fill("Second product");
  await secondItem.locator('[data-item-field="quantity"]').fill("1");
  await secondItem.locator('[data-item-field="sku"]').fill("BM-01");
  await secondItem.locator('[data-item-field="variation"]').fill("Size: 12 cm; Color: Silver");
  await secondItem.locator("[data-item-image-upload]").setInputFiles({
    name: "second.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zt9sAAAAASUVORK5CYII=", "base64"),
  });
  await submit();
  const savedManualOrder = await page.evaluate(
    () =>
      JSON.parse(localStorage.getItem("etsyshipping.workspace.v1")).orders.find(
        (o) => o.externalId === "BROWSER-TEST",
      ),
  );
  const orderId = savedManualOrder.id;
  assert.equal(savedManualOrder.items.length, 2);
  assert.equal(savedManualOrder.craftCategory, "浏览器精细雕刻");
  assert.equal(savedManualOrder.stockStatus, "有货");
  assert.match(savedManualOrder.items[0].imageFileId, /^IMG-/);
  await navigate("proxyPrint");
  assert.doesNotMatch(await page.locator("#pageContent").innerText(), /BROWSER-TEST/);
  await navigate("orders");
  assert.equal(await page.locator('[data-action="new-craft-category"]').count(), 0);
  assert.equal(await page.locator('[data-action="craft-filter"][data-id="浏览器精细雕刻"]').count(), 1);
  assert.equal(await page.locator(`.order-card[data-order="${orderId}"] .product-thumb`).first().evaluate((image) => getComputedStyle(image).width), "112px");
  assert.equal(await page.locator(`.order-card[data-order="${orderId}"] .order-card-images figure`).count(), 2);
  assert.equal(await page.locator(`.order-card[data-order="${orderId}"] .order-card-images img`).count(), 2);
  await action("upload-clear-image", `${orderId}|0`);
  await page.locator('[name="clearImage"]').setInputFiles({ name: "clear-product.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zt9sAAAAASUVORK5CYII=", "base64") });
  await submit();
  const uploaded = await page.evaluate((id) => JSON.parse(localStorage.getItem("etsyshipping.workspace.v1")).orders.find((o) => o.id === id), orderId);
  assert.notEqual(uploaded.items[0].imageFileId, savedManualOrder.items[0].imageFileId);
  assert.equal(uploaded.items[0].originalImageFileId, savedManualOrder.items[0].imageFileId);
  assert.equal(uploaded.items[1].imageFileId, savedManualOrder.items[1].imageFileId);
  await page.screenshot({ path: "test-output/clear-image-entry.png", fullPage: true });
  await action("craft-filter", "浏览器雕刻工艺");
  assert.match(await page.locator("#pageContent").innerText(), /BROWSER-TEST/);
  assert.equal(await page.locator(`.order-card[data-order="${orderId}"] [data-action="confirm-review"]`).textContent(), "确认复核");
  await action("confirm-review", orderId);
  assert.equal(await page.evaluate((id) => JSON.parse(localStorage.getItem("etsyshipping.workspace.v1")).orders.find((order) => order.id === id).status, orderId), "待选物流");
  await navigate("shipping");
  await action("select", orderId);
  const inventoryBefore = await page.evaluate(() => JSON.parse(localStorage.getItem("etsyshipping.workspace.v1")).inventory.find((row) => row.sku === "BM-01").quantity);
  await action("shipping-draft", orderId);
  assert.equal(await page.locator("#field-preset").isDisabled(), true);
  await page.locator("#field-provider").selectOption("YunExpress");
  assert.equal(await page.locator("#field-preset").isDisabled(), false);
  assert.match((await page.locator("#field-preset option").allTextContents()).join(" "), /云途标准专线/);
  assert.doesNotMatch((await page.locator("#field-preset option").allTextContents()).join(" "), /国际电商专递/);
  await page.locator("#field-preset").selectOption("P-01");
  assert.equal(await page.locator("#field-weight").inputValue(), "100");
  assert.match(await page.locator("#workDialog").innerText(), /Engrave: Browser Buyer/);
  await page.locator("#field-customsCategoryId").selectOption({ label: "金属装饰品 · 9999990000" });
  await page.locator("#field-vatTaxId").fill("VAT-BROWSER-001");
  assert.match(await page.locator("#customsCategoryPreview").innerText(), /9999990000[\s\S]*gb-bxg/);
  await page.locator("#workForm input[type=checkbox]").check();
  await submit();
  const prepared = await page.evaluate((id) => {
    const data = JSON.parse(localStorage.getItem("etsyshipping.workspace.v1"));
    const shipment = data.shipments.find((row) => row.orderId === id);
    return { order: data.orders.find((row) => row.id === id), shipment, quantity: data.inventory.find((row) => row.sku === "BM-01").quantity };
  }, orderId);
  assert.equal(prepared.order.proxyPrintStatus, "有货");
  assert.equal(prepared.order.taxId, "VAT-BROWSER-001");
  assert.equal(prepared.shipment.customsDeclaration.hsCode, "9999990000");
  assert.equal(prepared.quantity, inventoryBefore - 3);
  await navigate("proxyPrint");
  assert.match(await page.locator(".proxy-print-orders").innerText(), /BROWSER-TEST/);
  assert.match(await page.locator(".proxy-filter-panel").innerText(), /库存货[\s\S]*非库存货/);
  await action("proxy-stock-filter", "库存货|缺货");
  assert.doesNotMatch(await page.locator("#pageContent").innerText(), /BROWSER-TEST/);
  await action("proxy-stock-filter", "库存货|有货");
  assert.match(await page.locator(".proxy-print-orders").innerText(), /BROWSER-TEST/);
  const proxyOrder = page.locator(`.proxy-print-order[data-order="${orderId}"]`);
  assert.equal(await proxyOrder.locator(".proxy-print-product").count(), 2);
  assert.match(await proxyOrder.innerText(), /尺寸[\s\S]*10 cm[\s\S]*数量[\s\S]*× 2[\s\S]*颜色[\s\S]*Gold[\s\S]*定制内容[\s\S]*Engrave: Browser Buyer/);
  assert.equal(await proxyOrder.locator('[data-action="print-proxy-label"]').count(), 1);
  assert.equal(await proxyOrder.locator('[data-action="print-proxy-picking"]').count(), 1);
  await page.evaluate(() => {
    window.__directPickingPrints = 0;
    window.print = () => { window.__directPickingPrints += 1; };
  });
  await proxyOrder.locator('[data-action="print-proxy-picking"]').click();
  await page.waitForFunction(() => window.__directPickingPrints === 1);
  assert.equal(await page.locator("#workDialog").evaluate((dialog) => dialog.open), false);
  assert.equal(await page.locator("#printArea").locator(".print-sheet").count(), 0);
  await action("refresh-proxy-print");
  assert.match(await page.locator("#workDialog").innerText(), /不会重复扣减/);
  await submit();
  await page.screenshot({ path: "test-output/proxy-print-desktop.png", fullPage: true });
  const taskId = await page.evaluate(
    (id) =>
      JSON.parse(localStorage.getItem("etsyshipping.workspace.v1")).tasks.find(
        (t) => t.orderId === id,
      ).id,
    orderId,
  );
  await action("open-proxy-task", taskId);
  assert.equal(await page.locator("#pageContent h1").textContent(), "仓库任务");
  assert.match(await page.locator('#sidebar [data-page="warehouse"]').innerText(), /仓库任务/);
  assert.match(await page.locator("tr.selected-row").innerText(), new RegExp(taskId));
  assert.match(await page.locator(".task-detail").innerText(), new RegExp(taskId));
  await action("dispatch-failure", taskId);
  await fill({ reason: "测试未能交接包裹" });
  await submit();
  await page.locator('#sidebar [data-warehouse-outcome="发货失败"]').click();
  assert.match(await page.locator(".task-detail").innerText(), /测试未能交接包裹/);
  assert.equal(await page.locator(".task-detail").getByRole("button", { name: "重试发货", exact: true }).count(), 1);
  await page.screenshot({ path: "test-output/warehouse-dispatch-failed.png", fullPage: true });
  await action("task-next", taskId);
  await action("task-next", taskId);
  await action("task-next", taskId);
  await fill({ weight: 200 });
  await submit();
  await action("task-next", taskId);
  await page.locator("#printSheet").waitFor();
  await page.screenshot({ path: "test-output/print-preview.png" });
  await page.locator('[name="printed"]').check();
  await submit();
  await action("task-next", taskId);
  await submit();
  await page.locator('#sidebar [data-warehouse-outcome="发货成功"]').click();
  assert.match(await page.locator("tbody").innerText(), new RegExp(taskId));
  assert.doesNotMatch(await page.locator(".task-detail").innerText(), /测试未能交接包裹/);
  await page.screenshot({ path: "test-output/warehouse-dispatch-success.png", fullPage: true });
  console.log("Warehouse flow passed");
  await navigate("returns");
  await action("return-history");
  const returnId = await page.evaluate(
    (id) =>
      JSON.parse(
        localStorage.getItem("etsyshipping.workspace.v1"),
      ).returns.find((r) => r.orderId === id).id,
    orderId,
  );
  await action("confirm-return", returnId);
  await submit();
  await navigate("tracking");
  const shipId = await page.evaluate(
    (id) =>
      JSON.parse(
        localStorage.getItem("etsyshipping.workspace.v1"),
      ).shipments.find((s) => s.orderId === id).id,
    orderId,
  );
  await action("shipment", shipId);
  await action("tracking-event", shipId);
  await fill({ location: "Seattle", text: "浏览器测试：演练签收" });
  await page.locator("#field-status").selectOption("已签收");
  await submit();
  await navigate("master");
  for (const key of [
    "craftCategories",
    "stores",
    "warehouses",
    "presets",
    "skus",
    "templates",
    "prices",
  ]) {
    await action("catalog", key);
    await action("new-catalog", key);
    await page.locator("#workForm").waitFor();
    await page.locator("#workDialog [data-close]").first().click();
    await page.waitForFunction(
      () => !document.querySelector("#workDialog").open,
    );
  }
  await navigate("inventory");
  await action("new-catalog", "inventory");
  await fill({ sku: "BROWSER-INV", quantity: 7 });
  await page.locator("#inventoryImageUpload").setInputFiles({
    name: "inventory.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zt9sAAAAASUVORK5CYII=", "base64"),
  });
  assert.equal(await page.locator(".inventory-image-preview img").count(), 1);
  await submit();
  assert.match(await page.locator("#pageContent").innerText(), /BROWSER-INV/);
  assert.equal(await page.locator('[data-action="import-inventory"]').count(), 0);
  assert.equal(await page.locator('[data-action="export-catalog"][data-id="inventory"]').count(), 0);
  assert.equal(await page.locator("#workspaceSearch").count(), 1);
  await page.locator("#workspaceSearch").fill("BROWSER-INV");
  assert.equal(await page.locator(".inventory-record").count(), 1);
  assert.match(await page.locator(".inventory-record-list").innerText(), /SKU[\s\S]*BROWSER-INV[\s\S]*库存数量[\s\S]*7/);
  const browserInventory = await page.evaluate(() => JSON.parse(localStorage.getItem("etsyshipping.workspace.v1")).inventory);
  const browserInventoryId = browserInventory.find((row) => row.sku === "BROWSER-INV").id;
  assert.equal(browserInventory.find((row) => row.sku === "BROWSER-INV").quantity, 7);
  await action("add-inventory", browserInventoryId);
  await fill({ quantity: 3 });
  await submit();
  assert.match(await page.locator(".inventory-record-list").innerText(), /库存数量[\s\S]*10/);
  await page.locator("#workspaceSearch").fill("不存在的-SKU");
  assert.match(await page.locator("#pageContent").innerText(), /没有匹配的库存 SKU/);
  await page.locator("#workspaceSearch").fill("BROWSER-INV");
  await action("new-catalog", "inventory");
  await fill({ sku: "BROWSER-INV", quantity: 1 });
  await page.locator('#workForm [type="submit"]').click();
  await page.getByText("库存记录的SKU不能重复。", { exact: true }).waitFor();
  await page.locator("#workDialog [data-close]").first().click();
  await page.locator("#workDialog[open]").waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("button", { name: "上传库存", exact: true }).count(), 1);
  assert.ok(await page.getByRole("button", { name: "修改", exact: true }).count() >= 1);
  await page.screenshot({ path: "test-output/inventory-desktop.png", fullPage: true });
  await action("delete-inventory", browserInventoryId);
  assert.match(await page.locator("#workDialog").innerText(), /BROWSER-INV/);
  await submit();
  const inventoryAfterDelete = await page.evaluate(() => JSON.parse(localStorage.getItem("etsyshipping.workspace.v1")).inventory);
  assert.equal(inventoryAfterDelete.some((row) => row.sku === "BROWSER-INV"), false);
  assert.doesNotMatch(await page.locator("#pageContent").innerText(), /BROWSER-INV/);
  await navigate("master");
  await action("catalog", "stores");
  await action("new-catalog", "stores");
  await fill({ code: "QA", name: "Browser Test Store", owner: "admin" });
  await submit();
  assert.match(
    await page.locator("#pageContent").innerText(),
    /Browser Test Store/,
  );
  await navigate("upload");
  assert.equal(await page.locator("#pdfFiles").count(), 1);
  assert.equal(await page.locator("#pdfCraftCategory").count(), 1);
  assert.ok(await page.locator("#pdfCraftCategory option", { hasText: "浏览器精细雕刻" }).count() >= 1);
  assert.equal(await page.locator('[data-action="parse-text"], [data-action="import-orders"], [data-page="etsyCloud"]').count(), 0);
  await navigate("orders");
  await page.locator("#workspaceSearch").fill("BROWSER-TEST");
  assert.match(await page.locator("#pageContent").innerText(), /Browser Buyer/);
  await page.screenshot({
    path: "test-output/orders-desktop.png",
    fullPage: true,
  });
  await page.reload();
  await page.locator("#userName").fill("admin");
  await page.locator("#password").fill("admin");
  await page.locator("#loginButton").click();
  await page.locator("#pageContent h1").waitFor();
  const persisted = await page.evaluate(
    (id) =>
      JSON.parse(localStorage.getItem("etsyshipping.workspace.v1")).orders.find(
        (o) => o.id === id,
      ),
    orderId,
  );
  assert.equal(persisted.status, "已发货");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({
    path: "test-output/dashboard-mobile.png",
    fullPage: true,
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
    "mobile page overflow",
  );
  await page.locator("#menuButton").click();
  const mobileNav = await page.locator("#sidebar").boundingBox();
  assert.ok(mobileNav.x >= -1 && mobileNav.x <= 1 && mobileNav.width >= 375 && mobileNav.y >= 70,
    "mobile navigation opens below the header across the screen");
  await page.screenshot({ path: "test-output/navigation-mobile-open.png" });
  await navigate("orders");
  await page.screenshot({
    path: "test-output/orders-mobile.png",
    fullPage: true,
  });
  assert.equal(await page.locator(".order-card .product-thumb").first().evaluate((image) => getComputedStyle(image).width), "96px");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
    "mobile orders overflow",
  );
  await page.locator("#menuButton").click();
  await navigate("proxyPrint");
  await page.screenshot({ path: "test-output/proxy-print-mobile.png", fullPage: true });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
    "mobile proxy print overflow",
  );
  await page.locator("#menuButton").click();
  await navigate("upload");
  await action("pdf-manual");
  await page.screenshot({ path: "test-output/order-form-mobile.png" });
  await page.locator("#workDialog [data-close]").first().click();
  assert.deepEqual(errors, []);
  console.log(
    "Browser flow passed: navigation, order/review/shipping/warehouse/return/tracking, catalog forms, PDF entry, removed legacy entries, reload persistence, desktop and mobile layouts.",
  );
} catch (e) {
  await page.screenshot({ path: "test-output/failure.png", fullPage: true });
  console.error(await page.locator("body").innerText());
  throw e;
} finally {
  await browser.close();
}
