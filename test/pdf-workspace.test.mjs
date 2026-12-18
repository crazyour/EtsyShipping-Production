import test from "node:test";
import assert from "node:assert/strict";
import { WorkspaceStore, csvEncode, csvParse } from "../dist/workspace-store.js";
import { draftFromExtraction, orderItems, PdfImportUI } from "../dist/pdf-import.js";
const memory = () => ({ value: null, getItem() { return this.value; }, setItem(_key, value) { this.value = value; } });
const extracted = () => ({ externalId: "PDF-TEST", store: "Test Shop", recipient: "Example Buyer", country: "US", city: "Denver",
  postal: "80237-1132", state: "Colorado", address: "100 Example Street", subtotal: 83.94, tax: 7.68,
  orderTotal: 91.62, amount: 83.94, currency: "USD", isGift: true,
  items: [{ title: "Door bells", sku: "LD-443-6-bells", variation: "Gold", quantity: 4, unitPrice: 14.99, sourcePage: 1, imageId: "pic1" },
          { title: "Temple bells", sku: "LD-389- ring bells", variation: null, quantity: 3, unitPrice: 14.99, sourcePage: 1, imageId: "pic2" }] });
const source = { fileId: "PDF-001", name: "example.pdf", sha256: "sample-hash", text: "original text", orderCount: 1 };
const shipmentValues = (store, weight) => {
  let category = store.data.customsCategories[0];
  if (!category) {
    store.saveCatalog("customsCategories", { name: "测试品类", englishName: "Test goods", hsCode: "9999990000", material: "Metal", usage: "Decoration", value: 10, currency: "USD" });
    category = store.data.customsCategories[0];
  }
  return { preset: "P-01", warehouse: "东京仓", weight, customsCategoryId: category.id };
};
test("PDF upload requires an existing category and keeps it with the upload job", async () => {
  const host = {
    apiAdmin: true,
    data: { craftCategories: [{ name: "木雕", enabled: true }, { name: "停用分类", enabled: false }] },
    async request() { return { configured: true }; },
  };
  const pdf = new PdfImportUI(host);
  const file = { name: "order.pdf", type: "application/pdf", size: 100 };
  await assert.rejects(pdf.addFiles([file]), /请先选择一个已有的工艺品类别/);
  pdf.craftCategory = "停用分类";
  await assert.rejects(pdf.addFiles([file]), /请先选择一个已有的工艺品类别/);
  let jobs;
  pdf.craftCategory = "木雕";
  pdf.run = async (rows) => { jobs = rows; };
  await pdf.addFiles([file]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].craftCategory, "木雕");
});
test("completed PDF upload records can be dismissed after all orders are saved", async () => {
  const pdf = new PdfImportUI({ page: "upload", render() {} });
  const job = {
    id: "JOB-1",
    file: { name: "orders.pdf" },
    status: "ready",
    saved: new Map([[0, "ORDER-1"], [1, "ORDER-2"]]),
    result: { orders: [{ items: [] }, { items: [] }], images: [], warnings: [], issues: [], attempts: [], pageCount: 1 },
  };
  pdf.jobs = [job];
  assert.match(pdf.jobCard(job), /移除已保存记录/);
  await pdf.action("dismiss", job.id);
  assert.equal(pdf.jobs.length, 0);
});
test("PDF import preserves all items and automatically associates each extracted product image", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const draft = draftFromExtraction(extracted(), source, { pic1: "IMG-1", pic2: "IMG-2" });
  assert.equal(draft.stockStatus, "缺货", "PDF review defaults inventory status to out of stock");
  const id = store.saveOrder(draft);
  let saved = store.data.orders.find((o) => o.id === id);
  assert.equal(saved.number, "ETSY-PDF-TEST");
  assert.equal(saved.synthetic, false);
  assert.equal(saved.quantity, 7);
  assert.equal(saved.items.length, 2);
  assert.equal(saved.items[1].platformSku, "LD-389- ring bells");
  assert.equal(saved.items[0].imageFileId, "IMG-1");
  assert.equal(saved.items[1].imageFileId, "IMG-2");
  assert.deepEqual(saved.attachments, []);
  assert.equal(saved.source.fileId, undefined);
  assert.equal(saved.source.text, "original text");
  assert.throws(() => store.saveOrder({ ...draft }), /相同订单号/);
  const duplicateId = store.saveOrder({ ...draft, allowDuplicateOrderNumber: true });
  assert.notEqual(duplicateId, id);
  assert.equal(store.data.orders.find((o) => o.id === duplicateId).allowDuplicateOrderNumber, undefined);
  store.saveOrder({ ...saved, city: "New City" }, id);
  saved = new WorkspaceStore(storage).data.orders.find((o) => o.id === id);
  assert.equal(saved.items.length, 2);
  assert.equal(saved.city, "New City");
});
test("PDF sales amount uses Subtotal while preserving platform tax and buyer-paid Order total", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const etsy = { ...extracted(), subtotal: 35.73, tax: 7.15, orderTotal: 42.88, amount: 42.88 };
  const draft = draftFromExtraction(etsy, source, {});
  assert.equal(draft.amount, 35.73);
  assert.equal(draft.tax, 7.15);
  assert.equal(draft.orderTotal, 42.88);
  assert.equal(draft.amountBasis, "subtotal");
  const id = store.saveOrder(draft);
  const saved = store.data.orders.find((order) => order.id === id);
  assert.equal(saved.amount, 35.73);
  assert.equal(saved.orderTotal, 42.88);

  const legacy = { ...draft, externalId: "PDF-LEGACY", amount: 42.88 };
  delete legacy.orderTotal;
  delete legacy.amountBasis;
  const legacyId = store.saveOrder(legacy);
  const migrated = store.data.orders.find((order) => order.id === legacyId);
  assert.equal(migrated.amount, 35.73, "existing PDF orders migrate from total to Subtotal");
  assert.equal(migrated.orderTotal, 42.88, "the former total remains available for reference");
  assert.equal(migrated.amountBasis, "subtotal");
});
test("PDF review marks the order in stock only when every SKU has sufficient inventory", () => {
  const inventory = [
    { sku: "LD-443-6-bells", quantity: 4 },
    { sku: "LD-389- ring bells", quantity: 3 },
  ];
  const available = draftFromExtraction(extracted(), source, {}, [], inventory);
  assert.equal(available.stockStatus, "有货");
  assert.deepEqual(inventory.map((row) => row.quantity), [4, 3], "opening PDF review does not deduct inventory");
  assert.equal(draftFromExtraction(extracted(), source, {}, [], inventory.map((row) => ({ ...row, quantity: row.quantity - 1 }))).stockStatus, "缺货");
  assert.equal(draftFromExtraction({ ...extracted(), items: [...extracted().items, { ...extracted().items[0], quantity: 1 }] }, source, {}, [], inventory).stockStatus, "缺货", "repeated SKUs use the combined quantity");
  assert.equal(draftFromExtraction({ ...extracted(), items: [{ ...extracted().items[0], sku: "" }] }, source, {}, [], inventory).stockStatus, "缺货");
});
test("已核对的 PDF 现货订单保存后直达待选择物流，制单时才扣库存", () => {
  const store = new WorkspaceStore(memory());
  store.saveCatalog("inventory", { sku: "LD-443-6-bells", quantity: 4 });
  store.saveCatalog("inventory", { sku: "LD-389- ring bells", quantity: 3 });
  const draft = draftFromExtraction(extracted(), { ...source, confirmedAt: "2026-12-17T00:00:00.000Z" }, {}, [], store.data.inventory);
  draft.stockStatus = "缺货"; // Saved inventory, not a stale form value, decides the route.
  const id = store.saveOrder(draft);
  const saved = store.data.orders.find((row) => row.id === id);
  assert.equal(saved.status, "待选物流");
  assert.equal(saved.stockStatus, "有货");
  assert.throws(() => store.review(id), /仅待复核/);
  assert.deepEqual(store.data.inventory.filter((row) => row.sku.startsWith("LD-")).map((row) => row.quantity), [4, 3]);
  const shipment = store.createShipment(id, shipmentValues(store, 100));
  assert.equal(shipment.stockStatus, "有货");
  assert.equal(shipment.proxyPrintType, "库存货");
  assert.equal(shipment.deductions.reduce((sum, row) => sum + row.quantity, 0), 7);
});
test("已保存的 PDF 现货旧单无需二次复核", () => {
  const store = new WorkspaceStore(memory());
  store.saveCatalog("inventory", { sku: "LD-443-6-bells", quantity: 4 });
  store.saveCatalog("inventory", { sku: "LD-389- ring bells", quantity: 3 });
  const id = store.saveOrder(draftFromExtraction(extracted(), source, {}, [], store.data.inventory));
  assert.equal(store.data.orders.find((row) => row.id === id).status, "待选物流");
});
test("PDF 保存时重核整单数量，缺货仍待复核；旧已核对现货单自动转入待选物流", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  store.saveCatalog("inventory", { sku: "LD-443-6-bells", quantity: 4 });
  store.saveCatalog("inventory", { sku: "LD-389- ring bells", quantity: 2 });
  const confirmed = { ...source, confirmedAt: "2026-12-17T00:00:00.000Z" };
  const staleDraft = draftFromExtraction(extracted(), confirmed, {}, [], [
    { sku: "LD-443-6-bells", quantity: 4 }, { sku: "LD-389- ring bells", quantity: 3 },
  ]);
  assert.equal(staleDraft.stockStatus, "有货");
  const id = store.saveOrder(staleDraft);
  assert.equal(store.data.orders.find((row) => row.id === id).status, "待复核");
  assert.equal(store.data.orders.find((row) => row.id === id).stockStatus, "缺货");
  const second = store.data.inventory.find((row) => row.sku === "LD-389- ring bells");
  store.saveCatalog("inventory", { sku: second.sku, quantity: 3 }, second.id);
  const loaded = new WorkspaceStore(storage);
  assert.equal(loaded.data.orders.find((row) => row.id === id).status, "待选物流");
  assert.equal(loaded.data.orders.find((row) => row.id === id).stockStatus, "有货");
  assert.equal(loaded.data.inventory.find((row) => row.sku === second.sku).quantity, 3);
});
test("overwriting a duplicate PDF order keeps its internal ID and replaces its data", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const first = draftFromExtraction(extracted(), source, { pic1: "IMG-OLD" });
  const id = store.saveOrder(first);
  const orderCount = store.data.orders.length;
  const originalCreatedAt = store.data.orders.find((order) => order.id === id).createdAt;
  const replacement = draftFromExtraction(
    { ...extracted(), recipient: "Updated Buyer", city: "Boston", items: [{ ...extracted().items[0], title: "Updated bells", quantity: 2 }] },
    { ...source, fileId: "PDF-NEW", sha256: "new-hash" },
    { pic1: "IMG-NEW" },
  );
  const savedId = store.saveOrder({ ...replacement, overwriteExisting: true }, id);
  const saved = store.data.orders.find((order) => order.id === id);
  assert.equal(savedId, id);
  assert.equal(store.data.orders.length, orderCount);
  assert.equal(saved.recipient, "Updated Buyer");
  assert.equal(saved.city, "Boston");
  assert.equal(saved.items[0].title, "Updated bells");
  assert.equal(saved.source.fileId, undefined);
  assert.equal(saved.createdAt, originalCreatedAt);
  assert.equal(store.data.audit[0].action, "覆盖订单");
  assert.equal(saved.overwriteExisting, undefined);
});
test("PDF business numbers retain leading zeros, follow corrections and update legacy orders without changing references", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const draft = draftFromExtraction({ ...extracted(), externalId: " 0012345678 " }, source, {});
  const id = store.saveOrder(draft);
  let saved = store.data.orders.find((o) => o.id === id);
  assert.equal(saved.number, "ETSY-0012345678");
  assert.equal(saved.externalId, "0012345678", "the original platform order number stays unchanged");
  store.saveOrder({ ...saved, externalId: "0012345679" }, id);
  saved = store.data.orders.find((o) => o.id === id);
  assert.equal(saved.number, "ETSY-0012345679");
  const orderCount = store.data.orders.length;
  assert.throws(
    () => store.saveOrder({ ...draft, store: "Another Shop", externalId: "ETSY-0012345679" }),
    /相同订单号/,
    "PDF uploads reject an existing order number across the whole workspace",
  );
  assert.equal(store.data.orders.length, orderCount);
  const other = store.saveOrder({ ...draft, store: "Another Shop", externalId: "ETSY-0012345679", allowDuplicateOrderNumber: true });
  assert.notEqual(other, id, "an explicitly confirmed duplicate gets its own internal ID");
  assert.equal(store.data.orders.find((o) => o.id === other).allowDuplicateOrderNumber, undefined);
  store.review(id, ["BM-01", "NP-01"]);
  store.createShipment(id, shipmentValues(store, 500));
  const legacy = JSON.parse(storage.value);
  legacy.orders.find((o) => o.id === id).number = "ZY-DE571906";
  const expected = structuredClone(legacy);
  expected.orders.find((o) => o.id === id).number = "ETSY-0012345679";
  storage.value = JSON.stringify(legacy);
  const reloaded = new WorkspaceStore(storage);
  assert.deepEqual(reloaded.data, expected, "loading changes only the PDF business number");
  reloaded.saveSettings(reloaded.data.settings);
  assert.equal(JSON.parse(storage.value).orders.find((o) => o.id === id).number, "ETSY-0012345679");
  for (const key of ["tasks", "shipments", "returns"]) assert.deepEqual(reloaded.data[key], legacy[key]);
  const missing = reloaded.saveOrder({ ...draft, externalId: "" });
  const fallback = reloaded.data.orders.find((o) => o.id === missing);
  assert.match(fallback.number, /^ZY-/);
  reloaded.saveOrder({ ...fallback, externalId: "0012345680" }, missing);
  assert.equal(reloaded.data.orders.find((o) => o.id === missing).number, "ETSY-0012345680");
  const prefixed = reloaded.saveOrder({ ...draft, externalId: "ETSY-0012345681" });
  assert.equal(new WorkspaceStore(storage).data.orders.find((o) => o.id === prefixed).number, "ETSY-0012345681");
});
test("gift messages preserve original text independently of gift status, survive edits and export, and can be cleared", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const giftMessage = 'Happy birthday, <Taylor>!\n愿你每天快乐。\nLove, "Sam"';
  const draft = draftFromExtraction({ ...extracted(), isGift: false, giftMessage, notes: "Internal packing note" }, source, {});
  const id = store.saveOrder(draft);
  let saved = new WorkspaceStore(storage).data.orders.find((o) => o.id === id);
  assert.equal(saved.giftMessage, giftMessage); assert.equal(saved.isGift, false);
  assert.equal(saved.notes, "Internal packing note");
  const { giftMessage: omitted, ...otherFields } = saved;
  store.saveOrder({ ...otherFields, city: "New City" }, id);
  saved = new WorkspaceStore(storage).data.orders.find((o) => o.id === id);
  assert.equal(saved.giftMessage, giftMessage, "an older client omitting the optional field must not erase it");
  assert.equal(csvParse(csvEncode([saved], ["externalId", "giftMessage"]))[0].giftMessage, giftMessage);
  for (const invalid of [{ text: "wrong type" }, "x".repeat(8001)]) {
    assert.throws(() => store.saveOrder({ ...saved, giftMessage: invalid }, id), /礼品留言/);
    assert.equal(store.data.orders.find((o) => o.id === id).giftMessage, giftMessage);
  }
  store.saveOrder({ ...saved, giftMessage: "" }, id);
  assert.equal(new WorkspaceStore(storage).data.orders.find((o) => o.id === id).giftMessage, "");
  store.saveOrder({ ...saved, giftMessage: null }, id);
  assert.equal(store.data.orders.find((o) => o.id === id).giftMessage, "");
});
test("item specifications and customization remain separate through import, edits, reload and review", () => {
  const storage = memory(), store = new WorkspaceStore(storage), original = extracted();
  const variation = 'Size: 20 × 8 cm\nColor: Gold', customization = '刻字：<Taylor> & "Sam"\n2026-12-01';
  original.items[0] = { ...original.items[0], variation, customization };
  original.items[1].customization = null;
  const draft = draftFromExtraction({ ...original, giftMessage: "Happy birthday!", notes: "Packing note" }, source, {});
  assert.equal(draft.items[0].variation, variation);
  assert.equal(draft.items[0].customization, customization);
  assert.equal(draft.items[1].customization, "");
  const id = store.saveOrder(draft);
  let saved = new WorkspaceStore(storage).data.orders.find((o) => o.id === id);
  store.saveOrder({ ...saved, city: "New City" }, id);
  store.review(id);
  saved = new WorkspaceStore(storage).data.orders.find((o) => o.id === id);
  assert.equal(orderItems(saved)[0].customization, customization);
  assert.equal(orderItems(saved)[0].variation, variation);
  assert.equal(saved.giftMessage, "Happy birthday!");
  assert.equal(saved.notes, "Packing note");
  for (const invalid of [{ text: "invalid" }, "x".repeat(8001)]) {
    assert.throws(() => store.saveOrder({ ...saved, items: [{ ...saved.items[0], customization: invalid }] }, id), /定制内容/);
    assert.equal(store.data.orders.find((o) => o.id === id).items[0].customization, customization);
  }
  store.saveOrder({ ...saved, items: saved.items.map((item) => ({ ...item, customization: "" })) }, id);
  saved = new WorkspaceStore(storage).data.orders.find((o) => o.id === id);
  assert.equal(saved.items[0].customization, "");
  assert.equal(saved.items[0].variation, variation);
  const { items, ...legacy } = draft;
  const legacyId = store.saveOrder({ ...legacy, externalId: "LEGACY", variation: "10 cm / Engrave Sam" });
  const old = new WorkspaceStore(storage).data.orders.find((o) => o.id === legacyId);
  assert.equal(orderItems(old)[0].variation, "10 cm / Engrave Sam", "legacy mixed text is never guessed or discarded");
  assert.equal(orderItems(old)[0].customization, "");
  store.saveOrder({ ...old, variation: "10 cm", customization }, legacyId);
  const split = new WorkspaceStore(storage).data.orders.find((o) => o.id === legacyId);
  assert.equal(orderItems(split)[0].variation, "10 cm");
  assert.equal(orderItems(split)[0].customization, customization);
  const { customization: omitted, ...withoutCustomization } = split;
  store.saveOrder({ ...withoutCustomization, city: "Updated City" }, legacyId);
  assert.equal(orderItems(store.data.orders.find((o) => o.id === legacyId))[0].customization, customization);
  store.saveOrder({ ...split, customization: null }, legacyId);
  assert.equal(orderItems(store.data.orders.find((o) => o.id === legacyId))[0].customization, "");
});
test("matched SKU weights use each item's quantity; malformed review input remains atomic", () => {
  const store = new WorkspaceStore(memory());
  const id = store.saveOrder(draftFromExtraction(extracted(), source, {}));
  assert.throws(() => store.review(id, "BM-01"), /数量不一致/);
  assert.throws(() => store.review(id, ["BM-01", { code: "MISSING" }]), /SKU/);
  assert.equal(store.data.orders.find((o) => o.id === id).status, "待复核");
  store.review(id, ["BM-01", "NP-01"]);
  const saved = store.data.orders.find((o) => o.id === id);
  assert.equal(saved.weight, store.data.skus.find((s) => s.code === "BM-01").weight * 4 + 240 * 3);
  assert.deepEqual(saved.items.map((i) => i.sku), ["BM-01", "NP-01"]);
});
test("PDF SKU auto-fill keeps original identifiers and only binds a unique enabled catalog entry", () => {
  const original = extracted();
  const catalog = [{ code: "INTERNAL-1", platformSku: original.items[0].sku, enabled: true }];
  let draft = draftFromExtraction(original, source, {}, catalog);
  assert.deepEqual(draft.items.map((i) => i.sku), ["INTERNAL-1", original.items[1].sku]);
  assert.equal(draft.items[0].platformSku, original.items[0].sku);
  catalog.push({ code: "INTERNAL-2", platformSku: original.items[0].sku, enabled: true });
  draft = draftFromExtraction(original, source, {}, catalog);
  assert.equal(draft.items[0].sku, original.items[0].sku, "ambiguous matches retain the PDF SKU without choosing a template");
  original.items[0].sku = "001-AB"; original.items[1].sku = null;
  draft = draftFromExtraction(original, source, {}, [{ code: "DISABLED", platformSku: "001-AB", enabled: false },
    { code: "NO-SOURCE", platformSku: "", enabled: true }]);
  assert.deepEqual(draft.items.map((i) => i.sku), ["001-AB", ""]);
});
test("blank and uncatalogued SKUs can be saved and reviewed without invented catalog data or partial weights", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const beforeCatalog = structuredClone(store.data.skus);
  const draft = draftFromExtraction(extracted(), source, {});
  const first = store.saveOrder({ ...draft, externalId: "NO-SKU", items: draft.items.map((i) => ({ ...i, sku: "" })) });
  store.review(first);
  let saved = store.data.orders.find((o) => o.id === first);
  assert.equal(saved.status, "待选物流"); assert.equal(saved.sku, ""); assert.equal(saved.weight, 0);
  const second = store.saveOrder({ ...draft, externalId: "PARTIAL-SKU" });
  store.review(second, ["BM-01", "NEW-PDF-SKU"]);
  saved = store.data.orders.find((o) => o.id === second);
  assert.equal(saved.weight, 0, "weight cannot omit the unmatched item");
  assert.deepEqual(saved.items.map((i) => i.sku), ["BM-01", "NEW-PDF-SKU"]);
  const third = store.saveOrder({ ...draft, externalId: "BULK-NO-SKU", weight: 950, items: draft.items.map((i) => ({ ...i, sku: "" })) });
  const fourth = store.saveOrder({ ...draft, externalId: "BULK-PDF-SKU" });
  store.reviewOrders([third, fourth]);
  const reloaded = new WorkspaceStore(storage);
  assert.equal(reloaded.data.orders.find((o) => o.id === third).weight, 950);
  for (const id of [first, second, third, fourth]) assert.equal(reloaded.data.orders.find((o) => o.id === id).status, "待选物流");
  assert.deepEqual(reloaded.data.skus, beforeCatalog);
  assert.throws(() => store.createShipment(first, shipmentValues(store, 0)), /重量/);
  assert.doesNotThrow(() => store.createShipment(first, shipmentValues(store, 950)));
});
test("invalid item edits and missing order total cannot silently save zero or partial records", () => {
  const store = new WorkspaceStore(memory()), draft = draftFromExtraction(extracted(), source, {});
  for (const change of [{ amount: null }, { amount: "" }, { currency: null }, { currency: "BAD" }, { items: [] }, { items: [{ title: "", quantity: 2 }] }, { items: [{ title: "Bad", quantity: 0 }] }])
    assert.throws(() => store.saveOrder({ ...draft, ...change }));
  assert.equal(store.data.orders.length, 4);
  const id = store.saveOrder({ ...draft, currency: "CAD" });
  assert.equal(store.data.orders.find((o) => o.id === id).currency, "CAD");
});
test("bulk review is atomic and does not discard multi-item bindings", () => {
  const store = new WorkspaceStore(memory()), draft = draftFromExtraction(extracted(), source, {});
  draft.items[0].sku = "MISSING-1"; draft.items[1].sku = "MISSING-2";
  const id = store.saveOrder(draft);
  assert.throws(() => store.reviewOrders([id, "nonexistent"]));
  assert.equal(store.data.orders.find((o) => o.id === id).status, "待复核");
  store.reviewOrders([id]);
  assert.equal(store.data.orders.find((o) => o.id === id).status, "待选物流");
  assert.equal(orderItems(store.data.orders.find((o) => o.id === id)).length, 2);
});
