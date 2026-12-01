import test from "node:test";
import assert from "node:assert/strict";
import { MAX_ORDER_IMAGE_BYTES, validateOrderImage } from "../dist/order-images.js";

test("manual order images accept PNG and JPEG up to 3 MB", () => {
  assert.doesNotThrow(() => validateOrderImage({ type: "image/png", size: 1 }));
  assert.doesNotThrow(() => validateOrderImage({ type: "image/jpeg", size: MAX_ORDER_IMAGE_BYTES }));
});

test("manual order images reject empty, oversized and unsupported files", () => {
  assert.throws(() => validateOrderImage({ type: "image/png", size: 0 }), /有效/);
  assert.throws(() => validateOrderImage({ type: "image/png", size: MAX_ORDER_IMAGE_BYTES + 1 }), /3 MB/);
  assert.throws(() => validateOrderImage({ type: "image/webp", size: 100 }), /PNG 或 JPG/);
});
