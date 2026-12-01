import test from "node:test";
import assert from "node:assert/strict";
import { matchesWorkspaceSearch } from "../dist/workspace-search.js";

const order = {
  number: "ETSY-4253742981",
  externalId: "4253742981",
  recipient: "Erica",
  product: "Bells For Door",
};

test("business numbers match with or without their platform prefix", () => {
  assert.equal(matchesWorkspaceSearch(order, "4253742981"), true);
  assert.equal(matchesWorkspaceSearch(order, "ETSY-4253742981"), true);
  assert.equal(matchesWorkspaceSearch(order, "etsy-4253742981"), true);
});

test("prefixless search remains available when only the business number is stored", () => {
  assert.equal(
    matchesWorkspaceSearch({ number: "ETSY-4253742981" }, "4253742981"),
    true,
  );
  assert.equal(matchesWorkspaceSearch(order, "4253742982"), false);
});
