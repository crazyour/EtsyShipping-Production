import test from "node:test";
import assert from "node:assert/strict";
import { MAX_ORDER_IMAGE_BYTES, validateOrderImage } from "../dist/order-images.js";
import { WorkspaceStore, orderFileIds } from "../dist/workspace-store.js";
import { PdfImportUI } from "../dist/pdf-import.js";

const memory = () => ({ value: null, getItem() { return this.value; }, setItem(_key, value) { this.value = value; } });

test("manual order images accept PNG and JPEG up to 3 MB", () => {
  assert.doesNotThrow(() => validateOrderImage({ type: "image/png", size: 1 }));
  assert.doesNotThrow(() => validateOrderImage({ type: "image/jpeg", size: MAX_ORDER_IMAGE_BYTES }));
});

test("manual order images reject empty, oversized and unsupported files", () => {
  assert.throws(() => validateOrderImage({ type: "image/png", size: 0 }), /有效/);
  assert.throws(() => validateOrderImage({ type: "image/png", size: MAX_ORDER_IMAGE_BYTES + 1 }), /3 MB/);
  assert.throws(() => validateOrderImage({ type: "image/webp", size: 100 }), /PNG 或 JPG/);
});

test("enhanced image migration keeps originals while every order reference uses the high-resolution file", () => {
  const store = new WorkspaceStore(memory());
  const id = store.saveOrder({ externalId: "IMAGE-MIGRATION", store: "Test Shop", recipient: "Example Buyer",
    country: "US", city: "Seattle", postal: "98101", address: "100 Example Street", product: "Bookmark",
    quantity: 1, amount: 12, currency: "USD", stockStatus: "有货", sourceType: "pdf",
    source: { imageChoices: [{ id: "p1-img1", fileId: "IMG-OLD" }] },
    attachments: [{ id: "IMG-OLD", name: "Bookmark", kind: "商品图片" }],
    items: [{ title: "Bookmark", quantity: 1, imageFileId: "IMG-OLD" }] });
  assert.equal(store.enhanceImages([{ originalId: "IMG-OLD", currentId: "IMG-OLD", enhancedId: "IMG-HD",
    method: "gpt-image-test-medium" }]), 1);
  let order = store.data.orders.find((item) => item.id === id);
  assert.equal(order.items[0].imageFileId, "IMG-HD");
  assert.equal(order.items[0].originalImageFileId, "IMG-OLD");
  assert.equal(order.items[0].imageEnhancement, "gpt-image-test-medium");
  assert.equal(order.source.imageChoices[0].fileId, "IMG-HD");
  assert.equal(order.source.imageChoices[0].originalFileId, "IMG-OLD");
  assert.equal(order.attachments[0].id, "IMG-HD");
  assert.deepEqual(new Set(orderFileIds(order)), new Set(["IMG-HD", "IMG-OLD"]));
  assert.equal(store.enhanceImages([{ originalId: "IMG-OLD", currentId: "IMG-HD", enhancedId: "IMG-OLD",
    method: "gpt-image-failed" }]), 1);
  order = store.data.orders.find((item) => item.id === id);
  assert.equal(order.items[0].imageFileId, "IMG-OLD");
  assert.equal(order.items[0].imageEnhancement, "gpt-image-failed");
  assert.equal(order.attachments[0].id, "IMG-OLD");
});

test("PDF extraction preview switches to the enhanced image and retains the original data", async () => {
  const originalDataUrl = "data:image/png;base64,AA==";
  const importer = new PdfImportUI({ imageEnhancer: { async get(id, blob) {
    assert.equal(id, "JOB-1:p1-img1");
    assert.equal(blob.type, "image/png");
    return { enhanced: true, blob: new Blob([Uint8Array.of(1, 2, 3)], { type: "image/png" }) };
  } } });
  const result = { orders: [{ items: [{ imageId: "p1-img1" }] }], images: [
    { id: "p1-img1", dataUrl: originalDataUrl },
    { id: "unrelated-logo", dataUrl: originalDataUrl },
  ], warnings: [] };
  await importer.enhanceResultImages(result, "JOB-1");
  assert.equal(result.images[0].originalDataUrl, originalDataUrl);
  assert.equal(result.images[0].dataUrl, "data:image/png;base64,AQID");
  assert.equal(result.images[0].enhanced, true);
  assert.equal(result.images[1].originalDataUrl, undefined, "unrelated PDF artwork does not incur an image API call");
});
