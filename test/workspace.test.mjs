import test from "node:test";
import assert from "node:assert/strict";
import {
  WorkspaceStore,
  STORAGE_KEY,
  seedWorkspace,
  YANWEN_PRESETS,
  FOURPX_PRESETS,
  TAKESEND_PRESETS,
  csvEncode,
  csvParse,
  SF_INTERNATIONAL_PRESETS,
} from "../dist/workspace-store.js";
const memory = () => ({
  value: null,
  getItem() {
    return this.value;
  },
  setItem(k, v) {
    assert.equal(k, STORAGE_KEY);
    this.value = v;
  },
});
const shipmentValues = (store, extra = {}) => {
  let category = store.data.customsCategories.find((row) => row.name === "测试报关品类");
  if (!category) {
    store.saveCatalog("customsCategories", {
      name: "测试报关品类", englishName: "Test goods", hsCode: "9999990000",
      material: "Metal", usage: "Decoration", value: 10, currency: "USD",
      manufacturerId: "MFR-TEST", euMPid: "M-TEST", euNsPid: "NS-TEST", euSPid: "S-TEST",
    });
    category = store.data.customsCategories.find((row) => row.name === "测试报关品类");
  }
  return { preset: "P-01", warehouse: "东京仓", weight: 180, customsCategoryId: category.id, ...extra };
};
const order = {
  store: "Hana Metal",
  externalId: "TEST-001",
  recipient: "Test Buyer",
  country: "US",
  city: "Seattle",
  postal: "98101",
  address: "Test address",
  product: "Brass bookmark",
  quantity: 2,
  amount: 24,
  currency: "USD",
  weight: 180,
  stockStatus: "有货",
};

test("order → review → shipment → warehouse → Etsy return persists across reloads", () => {
  const storage = memory(),
    s = new WorkspaceStore(storage);
  const id = s.saveOrder(order);
  s.review(id, "BM-01");
  s.createShipment(id, shipmentValues(s, { fee: 24, vatTaxId: "VAT-TEST-001" }));
  const task = s.data.tasks.find((t) => t.orderId === id),
    shipment = s.data.shipments.find((x) => x.orderId === id);
  assert.match(shipment.tracking, /^DEMO-/);
  assert.equal(shipment.vatTaxId, "VAT-TEST-001");
  assert.deepEqual(shipment.labelSettings, {
    source: "物流商官方面单", format: "PDF", paper: "100×150mm",
    orientation: "纵向", scaleMode: "原始尺寸", copies: 1, template: "",
  });
  assert.deepEqual(
    { name: shipment.customsDeclaration.name, hsCode: shipment.customsDeclaration.hsCode, euMPid: shipment.customsDeclaration.euMPid },
    { name: "测试报关品类", hsCode: "9999990000", euMPid: "M-TEST" },
  );
  assert.equal(s.data.orders.find((o) => o.id === id).taxId, "VAT-TEST-001");
  assert.equal(s.data.orders.find((o) => o.id === id).status, "仓库处理中");
  s.advanceTask(task.id);
  s.advanceTask(task.id);
  assert.throws(() => s.advanceTask(task.id, { weight: 0 }), /重量/);
  s.advanceTask(task.id, { weight: 200 });
  assert.throws(() => s.advanceTask(task.id), /打印/);
  s.advanceTask(task.id, { printed: true });
  assert.throws(() => s.advanceTask(task.id), /确认/);
  s.advanceTask(task.id, { confirmed: true });
  const r = s.data.returns.find((r) => r.orderId === id);
  s.confirmReturn(r.id);
  const reloaded = new WorkspaceStore(storage);
  assert.equal(reloaded.data.orders.find((o) => o.id === id).status, "已发货");
  assert.equal(
    reloaded.data.returns.find((x) => x.id === r.id).status,
    "已回填",
  );
  assert.equal(
    reloaded.data.shipments.find((x) => x.id === shipment.id).weight,
    200,
  );
  assert.throws(
    () => s.cancelShipment(shipment.id, "不能取消已交运包裹"),
    /已交运/,
  );
  assert.equal(
    reloaded.data.audit.some((a) => a.action === "确认 Etsy 人工回填"),
    true,
  );
});
test("shipment requires an enabled customs category", () => {
  const store = new WorkspaceStore(memory());
  const id = store.saveOrder({ ...order, externalId: "CUSTOMS-REQUIRED" });
  store.review(id, "BM-01");
  assert.throws(
    () => store.createShipment(id, { preset: "P-01", warehouse: "东京仓", weight: 180 }),
    /报关品类/,
  );
});
test("invalid state transitions do not write or partially mutate records", () => {
  const storage = memory(),
    s = new WorkspaceStore(storage);
  shipmentValues(s);
  const id = s.saveOrder(order);
  const before = storage.value;
  assert.throws(
    () =>
      s.createShipment(id, shipmentValues(s)),
    /复核/,
  );
  assert.equal(storage.value, before);
  assert.throws(() => s.review(id, { code: "MISSING" }), /SKU/);
  assert.equal(storage.value, before);
  s.review(id, "BM-01");
  assert.throws(
    () =>
      s.createShipment(id, shipmentValues(s, { weight: 3000 })),
    /上限/,
  );
  s.createShipment(id, shipmentValues(s));
  const ship = s.data.shipments.find((x) => x.orderId === id);
  assert.throws(
    () => s.tracking(ship.id, { text: "提前签收", status: "已签收" }),
    /交运/,
  );
  assert.throws(() => s.saveOrder(order, id), /不能编辑/);
  assert.throws(() => s.archiveOrder(id, "错误订单"), /物流记录/);
  s.cancelShipment(ship.id, "重新选择渠道");
  assert.equal(s.data.orders.find((o) => o.id === id).status, "待选物流");
  assert.equal(
    s.data.tasks.find((t) => t.shipmentId === ship.id).status,
    "已取消",
  );
});
test("preparing shipment queues proxy printing and atomically deducts SKU inventory", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  assert.equal(store.data.orders.some((row) => row.proxyPrintStatus), false);
  const inventory = store.data.inventory.find((row) => row.sku === "BM-01");
  store.saveCatalog("inventory", { sku: inventory.sku, quantity: 5, imageFileId: inventory.imageFileId }, inventory.id);
  const id = store.saveOrder({ ...order, externalId: "INVENTORY-OK" });
  store.review(id, "BM-01");
  const result = store.createShipment(id, shipmentValues(store));
  assert.equal(result.stockStatus, "有货");
  assert.equal(result.proxyPrintType, "库存货");
  assert.deepEqual(result.deductions, [{ sku: "BM-01", quantity: 2 }]);
  assert.equal(store.data.inventory.find((row) => row.sku === "BM-01").quantity, 3);
  assert.equal(store.data.orders.find((row) => row.id === id).proxyPrintStatus, "有货");
  assert.throws(() => store.createShipment(id, shipmentValues(store)), /复核/);
  const shipment = store.data.shipments.find((row) => row.orderId === id);
  store.cancelShipment(shipment.id, "重新选择物流");
  assert.equal(store.data.inventory.find((row) => row.sku === "BM-01").quantity, 5);
  assert.equal(store.data.orders.find((row) => row.id === id).proxyPrintStatus, undefined);

  store.saveCatalog("inventory", { sku: "BM-01", quantity: 1, imageFileId: inventory.imageFileId }, inventory.id);
  const shortageId = store.saveOrder({ ...order, externalId: "INVENTORY-SHORT" });
  store.review(shortageId, "BM-01");
  const shortage = store.createShipment(shortageId, shipmentValues(store));
  assert.equal(shortage.stockStatus, "缺货");
  assert.match(shortage.shortages.join(" "), /需要 2，当前 1/);
  assert.equal(store.data.inventory.find((row) => row.sku === "BM-01").quantity, 1);
  assert.equal(store.data.orders.find((row) => row.id === shortageId).proxyPrintStatus, "缺货");
  assert.equal(store.data.orders.find((row) => row.id === shortageId).proxyPrintType, "库存货");
  const bmInventory = store.data.inventory.find((row) => row.sku === "BM-01");
  store.saveCatalog("inventory", { sku: "BM-01", quantity: 5, imageFileId: bmInventory.imageFileId }, bmInventory.id);
  const refreshed = store.refreshProxyPrint();
  assert.deepEqual(refreshed, { checked: 1, moved: 1, deducted: 2 });
  assert.equal(store.data.inventory.find((row) => row.sku === "BM-01").quantity, 3);
  assert.equal(store.data.orders.find((row) => row.id === shortageId).proxyPrintStatus, "有货");
  assert.deepEqual(store.refreshProxyPrint(), { checked: 0, moved: 0, deducted: 0 });
  assert.equal(store.data.inventory.find((row) => row.sku === "BM-01").quantity, 3, "refresh does not deduct available orders twice");
  assert.throws(() => store.deleteInventory(bmInventory.id), /有货订单占用/);
});
test("proxy printing separates non-inventory goods and lets staff switch their stock status", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const id = store.saveOrder({ ...order, externalId: "MADE-TO-ORDER" });
  store.review(id, "MADE-TO-ORDER-SKU");
  const queued = store.createShipment(id, shipmentValues(store));
  const proxyOrder = store.data.orders.find((row) => row.id === id);
  assert.equal(queued.proxyPrintType, "非库存货");
  assert.equal(proxyOrder.proxyPrintType, "非库存货");
  assert.equal(proxyOrder.proxyPrintStatus, "缺货");
  assert.match(proxyOrder.proxyPrintShortages.join(" "), /未建立库存/);
  assert.equal(store.toggleProxyPrintStock(id), "有货");
  assert.equal(store.data.orders.find((row) => row.id === id).stockStatus, "有货");
  assert.equal(store.toggleProxyPrintStock(id), "缺货");

  store.saveCatalog("inventory", { sku: "MADE-TO-ORDER-SKU", quantity: 2 });
  assert.deepEqual(store.refreshProxyPrint(), { checked: 0, moved: 0, deducted: 0 });
  assert.equal(store.data.orders.find((row) => row.id === id).proxyPrintStatus, "缺货");
  assert.equal(store.toggleProxyPrintStock(id), "有货");
  assert.equal(store.data.inventory.find((row) => row.sku === "MADE-TO-ORDER-SKU").quantity, 2);
  assert.equal(new WorkspaceStore(storage).data.orders.find((row) => row.id === id).proxyPrintStatus, "有货");
});
test("库存货缺货可人工确认到货，刷新不覆盖人工状态", () => {
  const store = new WorkspaceStore(memory());
  const inventory = store.data.inventory.find((row) => row.sku === "BM-01");
  store.saveCatalog("inventory", { sku: inventory.sku, quantity: 1, imageFileId: inventory.imageFileId }, inventory.id);
  const id = store.saveOrder({ ...order, externalId: "MANUAL-ARRIVAL" });
  store.review(id, "BM-01");
  const queued = store.createShipment(id, shipmentValues(store));
  assert.equal(queued.proxyPrintType, "库存货");
  assert.equal(queued.stockStatus, "缺货");
  assert.equal(store.toggleProxyPrintStock(id), "有货");
  assert.equal(store.data.inventory.find((row) => row.sku === "BM-01").quantity, 1);
  assert.equal(store.data.orders.find((row) => row.id === id).inventoryReservation, undefined);
  assert.equal(store.toggleProxyPrintStock(id), "缺货");
  store.saveCatalog("inventory", { sku: inventory.sku, quantity: 2, imageFileId: inventory.imageFileId }, inventory.id);
  assert.deepEqual(store.refreshProxyPrint(), { checked: 0, moved: 0, deducted: 0 });
  assert.equal(store.data.orders.find((row) => row.id === id).proxyPrintStatus, "缺货");
  assert.equal(store.toggleProxyPrintStock(id), "有货");
});
test("saved orders discard original PDFs while retaining extracted text and product images", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const id = store.saveOrder({ ...order, externalId: "PDF-CLEANUP", sourceType: "pdf",
    source: { fileId: "PDF-OLD", name: "old.pdf", text: "Size: 25 cm", sha256: "hash" },
    attachments: [{ id: "PDF-OLD", name: "old.pdf", kind: "订单 PDF" },
      { id: "IMG-KEEP", name: "product.png", kind: "商品图片" }],
    items: [{ title: "Bookmark", quantity: 2, unitPrice: 12, sku: "", imageFileId: "IMG-KEEP" }] });
  const result = store.purgeOrderPdfs();
  assert.deepEqual(result, { orders: 1, unusedFileIds: ["PDF-OLD"] });
  const saved = store.data.orders.find((row) => row.id === id);
  assert.equal(saved.source.fileId, undefined);
  assert.equal(saved.source.text, "Size: 25 cm");
  assert.deepEqual(saved.attachments, [{ id: "IMG-KEEP", name: "product.png", kind: "商品图片" }]);
  assert.equal(saved.items[0].imageFileId, "IMG-KEEP");
  assert.equal(new WorkspaceStore(storage).data.orders.find((row) => row.id === id).source.fileId, undefined);
});
test("inventory records can be deleted unless reserved by an in-stock order", () => {
  const store = new WorkspaceStore(memory());
  store.saveCatalog("inventory", { sku: "DELETE-ME", quantity: 7, imageFileId: "INVIMG-delete" });
  const row = store.data.inventory.find((item) => item.sku === "DELETE-ME");
  assert.deepEqual(store.deleteInventory(row.id), { sku: "DELETE-ME", imageFileId: "INVIMG-delete" });
  assert.equal(store.data.inventory.some((item) => item.id === row.id), false);
  assert.throws(() => store.deleteInventory(row.id), /不存在/);
});
test("inventory SKU values cannot be created twice", () => {
  const store = new WorkspaceStore(memory());
  const before = structuredClone(store.data.inventory);
  assert.throws(
    () => store.saveCatalog("inventory", { sku: "BM-01", quantity: 3 }),
    /SKU不能重复/,
  );
  assert.deepEqual(store.data.inventory, before);
});
test("duplicate orders, negative values and invalid countries are rejected", () => {
  const s = new WorkspaceStore(memory());
  s.saveOrder(order);
  assert.throws(() => s.saveOrder({ ...order, externalId: "NO-STOCK", stockStatus: "" }), /库存状态/);
  assert.throws(() => s.saveOrder({ ...order, externalId: "BAD-STOCK", stockStatus: "未知" }), /库存状态/);
  assert.throws(() => s.saveOrder(order), /已存在/);
  for (const change of [
    { quantity: 1.5 },
    { quantity: 0 },
    { amount: -1 },
    { country: "USA" },
    { weight: -2 },
    { currency: "BAD" },
  ])
    assert.throws(() =>
      s.saveOrder({ ...order, externalId: "OTHER", ...change }),
    );
});
test("historical orders without inventory status default to in stock", () => {
  const storage = memory(), legacy = seedWorkspace();
  delete legacy.craftCategories;
  for (const row of legacy.orders) { delete row.stockStatus; delete row.craftCategory; }
  storage.value = JSON.stringify(legacy);
  const store = new WorkspaceStore(storage);
  assert.equal(store.data.orders.every((row) => row.stockStatus === "有货"), true);
  assert.equal(store.data.orders.every((row) => row.craftCategory === "未分类"), true);
  assert.deepEqual(store.data.craftCategories.map((category) => category.name), ["未分类"]);
  assert.equal(store.data.craftCategories[0].parentId, "");
  store.saveSettings(store.data.settings);
  assert.equal(JSON.parse(storage.value).orders.every((row) => row.stockStatus === "有货"), true);
});
test("顺丰国际最新渠道自动补入，旧小包移除且待确认渠道保持禁用", () => {
  const storage = memory(), legacy = seedWorkspace();
  legacy.presets = legacy.presets.filter((row) => row.provider !== "SF IECS");
  legacy.presets.push({ id: "P-SF-INT0054", name: "国际小包", provider: "SF IECS", channel: "INT0054", productCode: "INT0054", enabled: true });
  legacy.settings.catalogMigrations = [];
  storage.value = JSON.stringify(legacy);
  const store = new WorkspaceStore(storage);
  assert.deepEqual(
    store.data.presets.filter((row) => row.provider === "SF IECS").map((row) => [row.name, row.productCode]),
    SF_INTERNATIONAL_PRESETS.map((row) => [row.name, row.productCode]),
  );
  assert.equal(store.data.presets.some((row) => row.productCode === "INT0054"), false);
  assert.equal(store.data.presets.filter((row) => row.provider === "SF IECS" && !row.productCode).every((row) => row.enabled === false), true);
  const reloaded = new WorkspaceStore({ ...memory(), value: JSON.stringify(store.data) });
  assert.equal(reloaded.data.presets.filter((row) => row.provider === "SF IECS").length, 6);
});
test("燕文七个渠道补入现有工作区，保留已手动录入的同代码方案", () => {
  const storage = memory(), legacy = seedWorkspace();
  legacy.presets = legacy.presets.filter((row) => row.provider !== "Yanwen");
  legacy.presets.push({ id: "YW-CUSTOM", name: "自定义燕文普货", provider: "Yanwen", channel: "481", productCode: "", enabled: false });
  legacy.settings.catalogMigrations = [];
  storage.value = JSON.stringify(legacy);
  const store = new WorkspaceStore(storage);
  const yanwen = store.data.presets.filter((row) => row.provider === "Yanwen");
  assert.equal(yanwen.length, YANWEN_PRESETS.length);
  assert.equal(yanwen.find((row) => row.channel === "481").id, "YW-CUSTOM");
  assert.deepEqual(yanwen.filter((row) => row.id !== "YW-CUSTOM").map((row) => [row.name, row.channel, row.productCode]),
    YANWEN_PRESETS.filter((row) => row.channel !== "481").map((row) => [row.name, row.channel, row.productCode]));
  const reloaded = new WorkspaceStore({ ...memory(), value: JSON.stringify(store.data) });
  assert.equal(reloaded.data.presets.filter((row) => row.provider === "Yanwen").length, YANWEN_PRESETS.length);
});
test("递四方四个渠道补入现有工作区，保留已手动录入的同代码方案", () => {
  const storage = memory(), legacy = seedWorkspace();
  legacy.presets = legacy.presets.filter((row) => row.providerName !== "递四方 4PX");
  legacy.presets.push({ id: "4PX-CUSTOM", name: "自定义联邮通普货", provider: "其他", providerName: "递四方", channel: "QC", productCode: "", enabled: false });
  legacy.settings.catalogMigrations = [];
  storage.value = JSON.stringify(legacy);
  const store = new WorkspaceStore(storage);
  const fourpx = store.data.presets.filter((row) => /递四方|4px/i.test(row.providerName || ""));
  assert.equal(fourpx.length, FOURPX_PRESETS.length);
  assert.equal(fourpx.find((row) => row.channel === "QC").id, "4PX-CUSTOM");
  assert.deepEqual(fourpx.filter((row) => row.id !== "4PX-CUSTOM").map((row) => [row.name, row.channel, row.productCode]),
    FOURPX_PRESETS.filter((row) => row.channel !== "QC").map((row) => [row.name, row.channel, row.productCode]));
  const reloaded = new WorkspaceStore({ ...memory(), value: JSON.stringify(store.data) });
  assert.equal(reloaded.data.presets.filter((row) => /递四方|4px/i.test(row.providerName || "")).length, FOURPX_PRESETS.length);
});
test("泰嘉九个已核对代码补入现有工作区，保留已有同代码方案", () => {
  const storage = memory(), legacy = seedWorkspace();
  legacy.presets = legacy.presets.filter((row) => row.providerName !== "泰嘉物流");
  legacy.presets.push({ id: "TS-CUSTOM", name: "自定义美国泡货", provider: "其他", providerName: "泰嘉物流", channel: "US_E_V", productCode: "", enabled: false });
  legacy.settings.catalogMigrations = [];
  storage.value = JSON.stringify(legacy);
  const store = new WorkspaceStore(storage);
  const takesend = store.data.presets.filter((row) => row.providerName === "泰嘉物流");
  assert.equal(takesend.length, TAKESEND_PRESETS.length);
  assert.equal(takesend.find((row) => row.channel === "US_E_V").id, "TS-CUSTOM");
  assert.deepEqual(takesend.filter((row) => row.id !== "TS-CUSTOM").map((row) => [row.name, row.channel, row.productCode]),
    TAKESEND_PRESETS.filter((row) => row.channel !== "US_E_V").map((row) => [row.name, row.channel, row.productCode]));
  const reloaded = new WorkspaceStore({ ...memory(), value: JSON.stringify(store.data) });
  assert.equal(reloaded.data.presets.filter((row) => row.providerName === "泰嘉物流").length, TAKESEND_PRESETS.length);
});
test("每个物流渠道可保存独立面单格式并拒绝无效设置", () => {
  const store = new WorkspaceStore(memory());
  const preset = store.data.presets.find((row) => row.id === "P-SF-INT0263");
  assert.deepEqual(
    [preset.labelSource, preset.labelFormat, preset.paper, preset.labelOrientation, preset.labelScaleMode, preset.labelCopies],
    ["物流商官方面单", "PDF", "100×150mm", "纵向", "原始尺寸", 1],
  );
  store.saveCatalog("presets", {
    ...preset,
    labelSource: "自定义打印模板",
    labelFormat: "PNG",
    paper: "100×100mm",
    labelOrientation: "横向",
    labelScaleMode: "适应纸张",
    labelCopies: "2",
    labelTemplate: "TPL-02",
  }, preset.id);
  const saved = store.data.presets.find((row) => row.id === preset.id);
  assert.equal(saved.labelCopies, 2);
  assert.equal(saved.labelTemplate, "TPL-02");
  assert.throws(() => store.saveCatalog("presets", { ...saved, labelCopies: "10" }, saved.id), /1–9/);
  assert.throws(() => store.saveCatalog("presets", { ...saved, labelSource: "自定义打印模板", labelTemplate: "" }, saved.id), /选择模板/);
});
test("其他物流商名称随物流方案保存并带入演练物流单", () => {
  const store = new WorkspaceStore(memory());
  const source = store.data.presets.find((row) => row.id === "P-01");
  assert.throws(() => store.saveCatalog("presets", {
    ...source, id: undefined, name: "泰嘉测试方案", provider: "其他", providerName: " ", channel: "TEST", productCode: "TG-01",
  }), /填写物流商名称/);
  store.saveCatalog("presets", {
    ...source, id: undefined, name: "泰嘉测试方案", provider: "其他", providerName: " 泰嘉物流 ", channel: "TEST", productCode: "TG-01",
  });
  const preset = store.data.presets.find((row) => row.name === "泰嘉测试方案");
  assert.equal(preset.providerName, "泰嘉物流");
  const reloaded = new WorkspaceStore({ ...memory(), value: JSON.stringify(store.data) });
  assert.equal(reloaded.data.presets.find((row) => row.id === preset.id).productCode, "TG-01");
  const orderId = reloaded.saveOrder({ ...order, externalId: "CUSTOM-PROVIDER" });
  reloaded.review(orderId, "BM-01");
  reloaded.createShipment(orderId, shipmentValues(reloaded, { preset: preset.id }));
  assert.equal(reloaded.data.shipments.find((row) => row.orderId === orderId).provider, "泰嘉物流");
});
test("admins create craft categories and orders keep a valid category", () => {
  const store = new WorkspaceStore(memory());
  store.saveCatalog("craftCategories", { name: "激光雕刻", notes: "木材与金属激光加工" });
  const parent = store.data.craftCategories.find((row) => row.name === "激光雕刻");
  assert.equal(parent.enabled, true);
  assert.equal(parent.parentId, "");
  store.saveCatalog("craftCategories", { name: "精细雕刻", parentId: parent.id, notes: "下级分类" });
  const child = store.data.craftCategories.find((row) => row.name === "精细雕刻");
  assert.equal(child.parentId, parent.id);
  const id = store.saveOrder({ ...order, externalId: "CRAFT-001", craftCategory: "精细雕刻", stockStatus: "缺货" });
  assert.equal(store.data.orders.find((row) => row.id === id).craftCategory, "精细雕刻");
  assert.throws(() => store.saveCatalog("craftCategories", { name: "改名", parentId: parent.id }, child.id), /已被业务引用/);
  assert.throws(() => store.saveCatalog("craftCategories", { name: "三级分类", parentId: child.id }), /最多支持两级/);
  assert.throws(() => store.toggleCatalog("craftCategories", parent.id), /下级分类/);
  store.toggleCatalog("craftCategories", child.id);
  store.toggleCatalog("craftCategories", parent.id);
  assert.equal(store.data.craftCategories.find((row) => row.id === parent.id).enabled, false);
  assert.throws(() => store.deleteCraftCategory("CRAFT-UNCATEGORIZED"), /不能删除/);
  const deleted = store.deleteCraftCategory(parent.id);
  assert.deepEqual(deleted, { name: "激光雕刻", removedNames: ["激光雕刻", "精细雕刻"], removed: 2, reassigned: 1 });
  assert.equal(store.data.craftCategories.some((row) => [parent.id, child.id].includes(row.id)), false);
  assert.equal(store.data.orders.find((row) => row.id === id).craftCategory, "未分类");
  assert.throws(() => store.deleteCraftCategory(parent.id), /不存在/);
  assert.throws(() => store.saveOrder({ ...order, externalId: "BAD-CRAFT", craftCategory: "不存在" }), /工艺项目分类/);
});
test("manual processed marker toggles independently and persists after reload", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const id = store.saveOrder(order);
  assert.equal(store.data.orders.find((row) => row.id === id).processed, undefined);
  assert.equal(store.toggleOrderProcessed(id), true);
  assert.equal(new WorkspaceStore(storage).data.orders.find((row) => row.id === id).processed, true);
  assert.equal(store.toggleOrderProcessed(id), false);
  assert.equal(new WorkspaceStore(storage).data.orders.find((row) => row.id === id).processed, false);
  assert.equal(store.data.audit[0].action, "切换订单处理标记");
});
test("storage quota failure rolls back in-memory data and cross-tab conflicts are detected", () => {
  const storage = memory();
  const a = new WorkspaceStore(storage),
    b = new WorkspaceStore(storage);
  a.saveOrder(order);
  assert.throws(() => b.saveOrder({ ...order, externalId: "NEW" }), /标签页/);
  const before = JSON.stringify(a.data);
  storage.setItem = () => {
    throw new Error("quota");
  };
  assert.throws(() => a.saveOrder({ ...order, externalId: "NEW" }), /未保存/);
  assert.equal(JSON.stringify(a.data), before);
});
test("catalog edits protect referenced identifiers and reject removed administration catalogs", () => {
  const s = new WorkspaceStore(memory());
  assert.throws(() => s.toggleCatalog("users", "USER-01"), /类型/);
  assert.throws(() => s.saveCatalog("accounts", { name: "old" }), /类型/);
  assert.throws(
    () =>
      s.saveCatalog("skus", { ...s.data.skus[0], code: "RENAMED" }, "SKU-01"),
    /引用/,
  );
  s.toggleCatalog("skus", "SKU-01");
  s.review("ORD-001", "BM-01");
  assert.equal(s.data.skus.find((sku) => sku.id === "SKU-01").enabled, false);
  assert.equal(s.data.orders.find((o) => o.id === "ORD-001").sku, "BM-01");
  s.saveCatalog("stores", { name: "New Store", code: "NEW" });
  assert.equal(s.data.stores.at(-1).enabled, true);
});
test("warehouse task ownership is enforced", () => {
  const storage = memory();
  const a = new WorkspaceStore(storage, "first");
  a.advanceTask("WH-003");
  const b = new WorkspaceStore(storage, "second");
  assert.throws(() => b.advanceTask("WH-003"), /自己领取/);
});
test("CSV round-trips quoted commas and line breaks and neutralizes spreadsheet formulas", () => {
  const rows = [{ name: 'a,"b"\n中文', value: "=1+1" }];
  const parsed = csvParse(csvEncode(rows, ["name", "value"]));
  assert.equal(parsed[0].name, rows[0].name);
  assert.equal(parsed[0].value, "'=1+1");
  assert.throws(() => csvParse('a,b\n"broken'), /引号/);
  assert.throws(() => csvParse("a,a\n1,2"), /重复/);
});
test("removed administration preserves legacy data without exposing retired mutation methods", () => {
  const storage = memory();
  const original = new WorkspaceStore(storage).data;
  original.users = [{ id: "OLD-USER", name: "legacy" }];
  original.accounts = [{ id: "OLD-ACCOUNT", name: "legacy" }];
  original.diagnostics = [{ ok: true }];
  storage.value = JSON.stringify(original);
  const s = new WorkspaceStore(storage);
  assert.deepEqual(s.data, original);
  assert.equal(s.restore, undefined);
  assert.equal(s.resetSynthetic, undefined);
  assert.throws(() => s.saveCatalog("users", { name: "changed" }), /类型/);
  assert.throws(() => s.toggleCatalog("accounts", "OLD-ACCOUNT"), /类型/);
  s.saveCatalog("stores", { name: "New Store", code: "NEW" });
  const loaded = new WorkspaceStore(storage);
  assert.deepEqual(loaded.data.orders, original.orders);
  assert.deepEqual(loaded.data.users, original.users);
  assert.deepEqual(loaded.data.accounts, original.accounts);
  const broken = structuredClone(loaded.data);
  broken.tasks[0].orderId = "missing";
  assert.throws(() => s.validate(broken), /引用/);
});

test("正式单按 SKU 库存自动进入有货，并在撤单时返还库存", () => {
  const store = new WorkspaceStore(memory());
  const inventory = store.data.inventory.find((row) => row.sku === "BM-01");
  store.saveCatalog("inventory", { sku: "BM-01", quantity: 3, imageFileId: inventory.imageFileId }, inventory.id);
  const id = store.saveOrder({ ...order, externalId: "LIVE-STOCK" });
  store.review(id, "BM-01");
  const values = shipmentValues(store, { preset: "P-TS-UK_V" });
  const live = { provider: "takesend", corpBillid: "CORP-STOCK", tracking: "" };
  const result = store.recordLiveShipment(id, values, live);
  assert.equal(result.stockStatus, "有货");
  assert.equal(result.proxyPrintType, "库存货");
  assert.deepEqual(result.deductions, [{ sku: "BM-01", quantity: 2 }]);
  assert.equal(store.data.inventory.find((row) => row.sku === "BM-01").quantity, 1);
  assert.equal(store.data.orders.find((row) => row.id === id).proxyPrintStatus, "有货");
  assert.equal(store.data.orders.find((row) => row.id === id).proxyStockMode, undefined);
  assert.deepEqual(store.refreshProxyPrint(), { checked: 0, moved: 0, deducted: 0 });
  store.cancelLiveShipment(result.shipmentId, live.corpBillid, "退回");
  assert.equal(store.data.inventory.find((row) => row.sku === "BM-01").quantity, 3);
});

test("多商品正式单须全部数量充足，刷新后才整单预留库存", () => {
  const store = new WorkspaceStore(memory());
  const bm = store.data.inventory.find((row) => row.sku === "BM-01");
  store.saveCatalog("inventory", { sku: "BM-01", quantity: 4, imageFileId: bm.imageFileId }, bm.id);
  store.saveCatalog("inventory", { sku: "WITCH-02", quantity: 2 });
  const id = store.saveOrder({ ...order, externalId: "LIVE-MULTI", items: [
    { title: "商品一", sku: "BM-01", quantity: 4, unitPrice: 10 },
    { title: "商品二", sku: "WITCH-02", quantity: 3, unitPrice: 10 },
  ] });
  store.review(id, ["BM-01", "WITCH-02"]);
  const result = store.recordLiveShipment(id, shipmentValues(store, { preset: "P-TS-UK_V" }),
    { provider: "takesend", corpBillid: "CORP-MULTI", tracking: "" });
  assert.equal(result.proxyPrintType, "库存货");
  assert.equal(result.stockStatus, "缺货");
  assert.deepEqual(result.deductions, []);
  assert.equal(store.data.inventory.find((row) => row.sku === "BM-01").quantity, 4);
  assert.equal(store.data.inventory.find((row) => row.sku === "WITCH-02").quantity, 2);
  const second = store.data.inventory.find((row) => row.sku === "WITCH-02");
  store.saveCatalog("inventory", { sku: "WITCH-02", quantity: 3 }, second.id);
  assert.deepEqual(store.refreshProxyPrint(), { checked: 1, moved: 1, deducted: 7 });
  assert.equal(store.data.inventory.find((row) => row.sku === "BM-01").quantity, 0);
  assert.equal(store.data.inventory.find((row) => row.sku === "WITCH-02").quantity, 0);
});

test("旧版正式单补齐库存后刷新进入库存货有货", () => {
  const store = new WorkspaceStore(memory());
  const inventory = store.data.inventory.find((item) => item.sku === "BM-01");
  store.saveCatalog("inventory", { sku: "BM-01", quantity: 0, imageFileId: inventory.imageFileId }, inventory.id);
  const id = store.saveOrder({ ...order, externalId: "LIVE-RECOVER" });
  store.review(id, "BM-01");
  const result = store.recordLiveShipment(id, shipmentValues(store, { preset: "P-TS-UK_V" }),
    { provider: "takesend", corpBillid: "CORP-RECOVER", tracking: "" });
  assert.equal(result.stockStatus, "缺货");
  store.data.orders.find((item) => item.id === id).proxyStockMode = "manual";
  store.saveCatalog("inventory", { sku: "BM-01", quantity: 2, imageFileId: inventory.imageFileId }, inventory.id);
  assert.deepEqual(store.refreshProxyPrint(), { checked: 1, moved: 1, deducted: 2 });
  const row = store.data.orders.find((item) => item.id === id);
  assert.equal(row.proxyPrintType, "库存货");
  assert.equal(row.proxyPrintStatus, "有货");
  assert.equal(row.proxyStockMode, undefined);
  assert.equal(store.data.inventory.find((item) => item.sku === "BM-01").quantity, 0);
  assert.deepEqual(store.refreshProxyPrint(), { checked: 0, moved: 0, deducted: 0 });
});

test("无库存 SKU 的正式单保持人工选择，纠正旧版自动有货", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const id = store.saveOrder({ ...order, externalId: "CUSTOM" });
  store.review(id, "NO-STOCK-SKU");
  const values = shipmentValues(store, { preset: "P-TS-UK_V" });
  const live = { provider: "takesend", corpBillid: "CORP1", tracking: "" };
  const before = structuredClone(store.data.inventory);
  const result = store.recordLiveShipment(id, values, live);
  assert.equal(result.stockStatus, "缺货");
  assert.equal(result.proxyPrintType, "非库存货");
  assert.deepEqual(result.deductions, []);
  assert.deepEqual(store.refreshProxyPrint(), { checked: 0, moved: 0, deducted: 0 });
  assert.deepEqual(store.data.inventory, before);
  assert.equal(store.toggleProxyPrintStock(id), "有货");
  assert.equal(new WorkspaceStore(storage).data.orders.find((o) => o.id === id).proxyPrintStatus, "有货");
  assert.equal(store.toggleProxyPrintStock(id), "缺货");
  store.refreshProxyPrint();
  assert.equal(new WorkspaceStore(storage).data.orders.find((o) => o.id === id).proxyPrintStatus, "缺货");
  const legacy = JSON.parse(storage.value);
  const row = legacy.orders.find((o) => o.id === id);
  delete row.proxyStockMode;
  row.proxyStockManual = false;
  row.stockStatus = row.proxyPrintStatus = "有货";
  legacy.audit = legacy.audit.filter((entry) => !["切换非库存货状态", "人工确认代打单库存"].includes(entry.action));
  const old = memory(); old.value = JSON.stringify(legacy);
  const recovered = new WorkspaceStore(old);
  assert.equal(recovered.data.orders.find((o) => o.id === id).proxyPrintStatus, "缺货");
  assert.equal(recovered.toggleProxyPrintStock(id), "有货");
  assert.equal(new WorkspaceStore(old).data.orders.find((o) => o.id === id).proxyPrintStatus, "有货");
  row.proxyStockManual = true;
  old.value = JSON.stringify(legacy);
  assert.equal(new WorkspaceStore(old).data.orders.find((o) => o.id === id).proxyPrintStatus, "有货");
  store.cancelLiveShipment(result.shipmentId, live.corpBillid, "退回");
  assert.equal(store.recordLiveShipment(id, values, { ...live, corpBillid: "CORP2" }).stockStatus, "缺货");
});

test("列表确认发货同步订单、任务和待回填，重复操作不重复记录或扣库存", () => {
  const store = new WorkspaceStore(memory());
  const id = store.saveOrder({ ...order, externalId: "DISPATCH-1" });
  store.review(id, "BM-01");
  const { shipmentId } = store.createShipment(id, shipmentValues(store));
  const stock = structuredClone(store.data.inventory);
  assert.throws(() => store.shipOrder(shipmentId), /确认包裹/);
  assert.equal(store.data.orders.find((o) => o.id === id).status, "仓库处理中");
  store.shipOrder(shipmentId, { confirmed: true });
  assert.equal(store.data.orders.find((o) => o.id === id).status, "已发货");
  assert.equal(store.data.tasks.find((t) => t.shipmentId === shipmentId).status, "已交运");
  const s = store.data.shipments.find((s) => s.id === shipmentId);
  assert.equal(s.status, "运输中");
  const count = s.events.length;
  assert.equal(store.shipOrder(shipmentId, { confirmed: true }).alreadyShipped, true);
  assert.equal(store.data.shipments.find((s) => s.id === shipmentId).events.length, count);
  assert.equal(store.data.returns.filter((r) => r.shipmentId === shipmentId).length, 1);
  assert.deepEqual(store.data.inventory, stock);
  assert.throws(() => store.cancelShipment(shipmentId, "撤单"), /交运/);
  assert.throws(() => store.shipOrder("missing", { confirmed: true }), /不可发货/);
});

test("仓库失败原因可重试发货，成功后清除失败标记且不重复扣库存", () => {
  const store = new WorkspaceStore(memory());
  const id = store.saveOrder({ ...order, externalId: "RETRY-DISPATCH" });
  store.review(id, "BM-01");
  const { shipmentId } = store.createShipment(id, shipmentValues(store));
  const taskId = store.data.tasks.find((t) => t.shipmentId === shipmentId).id;
  const inventory = structuredClone(store.data.inventory);
  assert.throws(() => store.recordDispatchFailure(taskId, ""), /失败原因/);
  store.recordDispatchFailure(taskId, "物流商未揽收");
  const task = store.data.tasks.find((t) => t.id === taskId);
  assert.equal(task.dispatchFailure.reason, "物流商未揽收");
  assert.equal(task.status, "待领取");
  assert.equal(store.data.orders.find((o) => o.id === id).status, "仓库处理中");
  store.shipOrder(shipmentId, { confirmed: true });
  assert.equal(store.data.tasks.find((t) => t.id === taskId).dispatchFailure, undefined);
  assert.equal(store.data.tasks.find((t) => t.id === taskId).status, "已交运");
  assert.deepEqual(store.data.inventory, inventory);
  assert.throws(() => store.recordDispatchFailure(taskId, "失败"), /不可标记/);
});

test("独立大图入口逐商品保存，保留原图和订单状态，支持仓库中订单", () => {
  const store = new WorkspaceStore(memory());
  const id = store.saveOrder({ ...order, externalId: "CLEAR-IMAGE", items: [
    { title: "One", sku: "BM-01", quantity: 1, unitPrice: 12, imageFileId: "IMG-original" },
    { title: "Two", sku: "BM-01", quantity: 1, unitPrice: 12, imageFileId: "IMG-other" },
  ] });
  store.review(id, ["BM-01", "BM-01"]);
  store.createShipment(id, shipmentValues(store));
  const inventory = structuredClone(store.data.inventory);
  const tasks = structuredClone(store.data.tasks);
  store.saveOrderImage(id, 0, { fileId: "IMG-clear", name: "clear.jpg" });
  const saved = store.data.orders.find((o) => o.id === id);
  assert.equal(saved.items[0].imageFileId, "IMG-clear");
  assert.equal(saved.items[0].originalImageFileId, "IMG-original");
  assert.equal(saved.items[1].imageFileId, "IMG-other");
  assert.equal(saved.status, "仓库处理中");
  const next = store.saveOrderImage(id, 0, { fileId: "IMG-next", name: "next.png" });
  assert.deepEqual(next.unusedFileIds, ["IMG-clear"]);
  assert.equal(store.data.orders.find((o) => o.id === id).items[0].originalImageFileId, "IMG-original");
  assert.deepEqual(store.data.inventory, inventory);
  assert.deepEqual(store.data.tasks, tasks);
  assert.throws(() => store.saveOrderImage(id, 2, { fileId: "IMG-x" }), /商品已变化/);
});
