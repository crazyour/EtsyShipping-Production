import test from "node:test";
import assert from "node:assert/strict";
import { itemVariationValue } from "../dist/workspace.js";

test("order cards read inline size and color fields from extracted variation text", () => {
  const variation = "Material Steel Primary Color Rust Size 25 x 18 cm Finish Matte";
  assert.equal(itemVariationValue(variation, ["Color", "Primary Color"]), "Rust");
  assert.equal(itemVariationValue(variation, ["Size", "Dimensions"]), "25 x 18 cm");
});

test("order card variation parsing keeps punctuation inside a value", () => {
  assert.equal(itemVariationValue("Size: 10, 20 cm; Color: Black, White", ["Size"]), "10, 20 cm");
  assert.equal(itemVariationValue("Size: 10, 20 cm; Color: Black, White", ["Color"]), "Black, White");
});

test("order cards read a size value placed on the line after the Size keyword", () => {
  assert.equal(itemVariationValue("Material Steel\nSize\n25 cm\nColor\nRust", ["Size"]), "25 cm");
  assert.equal(itemVariationValue("Material Steel\nSize\n25 cm\nColor\nRust", ["Color"]), "Rust");
});
