import test from "node:test";
import assert from "node:assert/strict";
import { WorkspaceStore } from "../dist/workspace-store.js";
import { draftFromExtraction, orderItems } from "../dist/pdf-import.js";
const memory = () => ({ value: null, getItem() { return this.value; }, setItem(_key, value) { this.value = value; } });
const extracted = () => ({ externalId: "PDF-TEST", store: "Test Shop", recipient: "Example Buyer", country: "US", city: "Denver",
  postal: "80237-1132", state: "Colorado", address: "100 Example Street", amount: 91.93, currency: "USD", isGift: true,
  items: [{ title: "Door bells", sku: "LD-443-6-bells", variation: "Gold", quantity: 4, unitPrice: 14.99, sourcePage: 1, imageId: "pic1" },
          { title: "Temple bells", sku: "LD-389- ring bells", variation: null, quantity: 3, unitPrice: 14.99, sourcePage: 1, imageId: "pic2" }] });
const source = { fileId: "PDF-001", name: "example.pdf", sha256: "sample-hash", text: "original text", orderCount: 1 };
test("PDF import preserves all items, original SKUs, images and source across save/edit/reload", () => {
  const storage = memory(), store = new WorkspaceStore(storage);
  const draft = draftFromExtraction(extracted(), source, { pic1: "IMG-1", pic2: "IMG-2" });
  const id = store.saveOrder(draft);
  let saved = store.data.orders.find((o) => o.id === id);
  assert.equal(saved.synthetic, false);
  assert.equal(saved.quantity, 7);
  assert.equal(saved.items.length, 2);
  assert.equal(saved.items[1].platformSku, "LD-389- ring bells");
  assert.equal(saved.items[1].imageFileId, "IMG-2");
  assert.equal(saved.source.text, "original text");
  assert.throws(() => store.saveOrder({ ...draft }), /同一店铺/);
  store.saveOrder({ ...saved, city: "New City" }, id);
  saved = new WorkspaceStore(storage).data.orders.find((o) => o.id === id);
  assert.equal(saved.items.length, 2);
  assert.equal(saved.city, "New City");
});
test("each line needs a SKU; review calculates weight from each item's own quantity", () => {
  const store = new WorkspaceStore(memory());
  const id = store.saveOrder(draftFromExtraction(extracted(), source, {}));
  assert.throws(() => store.review(id, "BM-01"), /逐项/);
  assert.throws(() => store.review(id, ["BM-01", "MISSING"]), /SKU/);
  assert.equal(store.data.orders.find((o) => o.id === id).status, "待复核");
  store.review(id, ["BM-01", "NP-01"]);
  const saved = store.data.orders.find((o) => o.id === id);
  assert.equal(saved.weight, store.data.skus.find((s) => s.code === "BM-01").weight * 4 + 240 * 3);
  assert.deepEqual(saved.items.map((i) => i.sku), ["BM-01", "NP-01"]);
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
  draft.items[0].sku = "BM-01"; draft.items[1].sku = "NP-01";
  const id = store.saveOrder(draft);
  assert.throws(() => store.reviewOrders([id, "nonexistent"]));
  assert.equal(store.data.orders.find((o) => o.id === id).status, "待复核");
  store.reviewOrders([id]);
  assert.equal(store.data.orders.find((o) => o.id === id).status, "待选物流");
  assert.equal(orderItems(store.data.orders.find((o) => o.id === id)).length, 2);
});
