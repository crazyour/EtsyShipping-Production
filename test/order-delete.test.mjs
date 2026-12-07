import test from "node:test";
import assert from "node:assert/strict";
import { WorkspaceStore, orderFileIds } from "../dist/workspace-store.js";
import { PdfImportUI } from "../dist/pdf-import.js";

const memory = () => ({ value: null, getItem() { return this.value; }, setItem(_key, value) { this.value = value; } });
const draft = (externalId) => ({ externalId, store: "Test Shop", recipient: "Example Buyer", country: "US",
  city: "Seattle", postal: "98101", address: "100 Example Street", product: "Bookmark", quantity: 1,
  amount: 12, currency: "USD", weight: 180, stockStatus: "有货" });
const prepareCustoms = (store) => {
  store.saveCatalog("customsCategories", { name: "测试品类", englishName: "Test goods", hsCode: "9999990000", material: "Metal", usage: "Decoration", value: 10, currency: "USD" });
  return store.data.customsCategories[0].id;
};

test("deleting a shipped order removes its related records, preserves other data and survives reload", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const before = structuredClone(store.data);
  const id = store.saveOrder(draft("DELETE-TEST"));
  store.review(id, "BM-01");
  store.createShipment(id, { preset: "P-01", warehouse: "东京仓", weight: 180, customsCategoryId: prepareCustoms(store) });
  const task = store.data.tasks.find((row) => row.orderId === id);
  store.advanceTask(task.id); store.advanceTask(task.id);
  store.advanceTask(task.id, { weight: 180 });
  store.advanceTask(task.id, { printed: true });
  store.advanceTask(task.id, { confirmed: true });
  assert.equal(store.data.returns.filter((row) => row.orderId === id).length, 1);
  store.deleteOrder(id);
  const reloaded = new WorkspaceStore(storage);
  for (const key of ["orders", "shipments", "tasks", "returns", "skus", "warehouses"])
    assert.deepEqual(reloaded.data[key], before[key]);
  assert.deepEqual(reloaded.data.inventory.map(({ sku, quantity }) => ({ sku, quantity })), before.inventory.map(({ sku, quantity }) => ({ sku, quantity })));
  assert.equal(reloaded.data.audit[0].action, "删除订单");
  assert.equal(reloaded.data.audit[0].target, id);
  assert.doesNotThrow(() => reloaded.saveOrder(draft("DELETE-TEST")));
});

test("file cleanup keeps PDFs and images referenced by any remaining order", () => {
  const store = new WorkspaceStore(memory());
  const source = { fileId: "SHARED-PDF", imageChoices: [{ fileId: "SHARED-IMAGE" }, { fileId: "OTHER-PREVIEW" }] };
  const first = store.saveOrder({ ...draft("FIRST"), source,
    attachments: [{ id: "FIRST-ONLY" }, { id: "SHARED-PDF" }] });
  const second = store.saveOrder({ ...draft("SECOND"), source,
    items: [{ title: "Bookmark", quantity: 1, unitPrice: 12, imageFileId: "SHARED-IMAGE" }] });
  assert.deepEqual(store.deleteOrder(first).unusedFileIds, ["FIRST-ONLY"]);
  assert.deepEqual(new Set(store.deleteOrder(second).unusedFileIds), new Set(["SHARED-PDF", "SHARED-IMAGE", "OTHER-PREVIEW"]));
  assert.deepEqual(orderFileIds({}), []);
});

test("failed deletion does not partially mutate records or return files for cleanup", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const id = store.saveOrder(draft("ATOMIC"));
  const before = JSON.stringify(store.data), storedBefore = storage.value;
  assert.throws(() => store.deleteOrder("MISSING"), /不存在/);
  assert.equal(storage.value, storedBefore);
  const write = storage.setItem;
  storage.setItem = () => { throw new Error("quota"); };
  assert.throws(() => store.deleteOrder(id), /修改未保存/);
  assert.equal(JSON.stringify(store.data), before);
  storage.setItem = write;
  new WorkspaceStore(storage).saveOrder(draft("ANOTHER-TAB"));
  assert.throws(() => store.deleteOrder(id), /其他标签页/);
  assert.equal(JSON.stringify(store.data), before);
});

test("deletion clears the import cache so a PDF order can be reviewed and saved again", () => {
  const ui = new PdfImportUI({});
  const job = { status: "ready", saved: new Map([[0, "DELETED"], [1, "KEPT"]]), fileId: "PDF",
    imageFiles: { first: "REMOVED-IMAGE", second: "SHARED-IMAGE" } };
  ui.jobs = [job, { status: "duplicate", sha256: "HASH" }];
  ui.forgetOrder({ id: "DELETED", source: { sha256: "HASH" } }, ["PDF", "REMOVED-IMAGE"]);
  assert.equal(ui.jobs.length, 1);
  assert.deepEqual([...job.saved], [[1, "KEPT"]]);
  assert.equal(job.fileId, undefined);
  assert.deepEqual(job.imageFiles, { second: "SHARED-IMAGE" });
});

test("logging out during extracted-image upload cannot reopen a private PDF review dialog", async () => {
  let finishUpload, opened = false;
  const ui = new PdfImportUI({ fileDb: () => new Promise((resolve) => { finishUpload = resolve; }),
    orderForm() { opened = true; } });
  ui.jobs = [{ id: "pending", result: { orders: [{}], images: [{ id: "image-1",
    dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zt9sAAAAASUVORK5CYII=" }] },
    saved: new Map(), file: { name: "test.pdf" } }];
  const review = ui.review("pending:0");
  ui.reset(); finishUpload(); await review;
  assert.equal(opened, false); assert.equal(ui.jobs.length, 0); assert.equal(ui.reviewing, false);
});

test("duplicate PDF order numbers are acknowledged before any attachments or orders are recorded", async () => {
  let fileWrites = 0, opened = false, acknowledged, continueDuplicate;
  const ui = new PdfImportUI({
    data: { orders: [{ externalId: "0012345678" }], skus: [] },
    page: "upload",
    render() {},
    async fileDb() { fileWrites++; },
    orderForm(_id, draft) { opened = draft; },
    confirmDuplicateOrders(numbers, onContinue) { acknowledged = numbers; continueDuplicate = onContinue; },
  });
  const job = { id: "duplicate", result: { orders: [{ externalId: "ETSY-0012345678", items: [] }], images: [], issues: [], warnings: [], attempts: [], sha256: "HASH", pageCount: 1, sourceText: "" }, saved: new Map(), file: { name: "duplicate.pdf" } };
  ui.jobs = [job];
  await ui.review("duplicate:0");
  assert.deepEqual(acknowledged, ["ETSY-0012345678"]);
  assert.deepEqual([...job.duplicates], [0]);
  assert.equal(fileWrites, 0);
  assert.equal(opened, false);
  await continueDuplicate();
  assert.equal(fileWrites, 0, "original PDFs are never uploaded to workspace storage");
  assert.equal(opened.allowDuplicateOrderNumber, true);
});

test("a duplicate PDF order can open the editable existing order in overwrite mode", async () => {
  let overwriteDuplicate, opened, fileWrites = 0;
  const existing = { id: "ORD-EXISTING", externalId: "0012345678", status: "待复核" };
  const ui = new PdfImportUI({
    data: { orders: [existing], skus: [] }, page: "upload", render() {},
    async fileDb() { fileWrites++; },
    orderForm(id, draft, _afterSave, options) { opened = { id, draft, options }; },
    confirmDuplicateOrders(_numbers, _onContinue, onOverwrite) { overwriteDuplicate = onOverwrite; },
  });
  const job = { id: "overwrite", result: { orders: [{ externalId: "ETSY-0012345678", store: "Test", items: [] }], images: [], issues: [], warnings: [], attempts: [], sha256: "HASH", pageCount: 1, sourceText: "" }, saved: new Map(), file: { name: "overwrite.pdf" } };
  ui.jobs = [job];
  await ui.review("overwrite:0");
  assert.equal(opened, undefined);
  await overwriteDuplicate();
  assert.equal(fileWrites, 0, "overwriting also keeps the original PDF out of storage");
  assert.equal(opened.id, existing.id);
  assert.equal(opened.options.overwrite, true);
  assert.equal(opened.draft.allowDuplicateOrderNumber, undefined);
});
