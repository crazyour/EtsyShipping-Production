import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sharedFixture, exampleOrder } from "./shared-fixture.mjs";
import { emptyWorkspace, memoryStore } from "../dist/workspace-sharing.js";
import { seedWorkspace } from "../dist/workspace-store.js";
import { CloudWorkspaceStore } from "../dist/cloud-workspace.js";
import { createWorkspaceService, workspacePrefix } from "../lib/shared-workspace.mjs";
import handler from "../api/workspace.js";

const operation = (action, args, revision = 0) => ({ action, args, revision, operationId: randomUUID() });
const pdf = (id = "PDF-test") => ({ id, name: "example.pdf", base64: Buffer.from("%PDF-1.4\nSynthetic fixture").toString("base64") });
const png = (id = "INVIMG-test") => ({ id, name: "inventory.png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zt9sAAAAASUVORK5CYII=" });

test("two server instances share records; concurrent writes use revision CAS and never overwrite", async () => {
  const f = sharedFixture(), other = createWorkspaceService(f.run);
  assert.equal((await other.read()).data.orders.length, 0);
  const results = await Promise.allSettled([
    f.service.mutate(operation("saveOrder", [{ ...exampleOrder, externalId: "A" }]), "admin"),
    other.mutate(operation("saveOrder", [{ ...exampleOrder, externalId: "B" }]), "admin"),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.status, 409);
  const { data } = await other.read();
  assert.equal(data.orders.length, 1); assert.equal(data.revision, 1);
  assert.deepEqual(await other.read(1), { unchanged: true });
});
test("an operation retry is idempotent, and a conflicting reuse of its ID is rejected", async () => {
  const { service } = sharedFixture(), op = operation("saveOrder", [exampleOrder]);
  const saved = await service.mutate(op, "admin"), retry = await service.mutate(op, "admin");
  assert.equal(saved.result, retry.result); assert.equal(retry.data.orders.length, 1); assert.equal(retry.data.revision, 1);
  await assert.rejects(service.mutate({ ...op, args: [{ ...exampleOrder, recipient: "Other" }] }, "admin"), { status: 409 });
  await service.mutate(operation("deleteOrder", [saved.result], 1), "admin");
  assert.equal((await service.mutate(op, "admin")).data.orders.length, 0, "an old retry must not resurrect a deleted order");
});
test("legacy PDF business numbers are normalized across cloud reads, retries and saves", async () => {
  const { service, values } = sharedFixture();
  const op = operation("saveOrder", [{ ...exampleOrder, externalId: "0012345678" }]);
  const saved = await service.mutate(op, "admin");
  assert.equal(saved.data.orders[0].number, "ETSY-0012345678");
  const key = `${workspacePrefix()}:data`, legacy = JSON.parse(values.get(key));
  legacy.orders[0].number = "ZY-DE571906";
  values.set(key, JSON.stringify(legacy));
  const read = await service.read();
  assert.equal(read.data.orders[0].number, "ETSY-0012345678");
  assert.equal(read.data.orders[0].id, saved.result);
  assert.equal(read.data.revision, saved.data.revision, "reads do not create revisions");
  assert.equal((await service.mutate(op, "admin")).data.orders[0].number, "ETSY-0012345678");
  const client = new CloudWorkspaceStore(async () => ({ data: structuredClone(legacy) }), "admin");
  await client.refresh();
  assert.equal(client.data.orders[0].number, "ETSY-0012345678", "older server responses also normalize in the client");
  await service.mutate(operation("review", [saved.result], read.data.revision), "admin");
  const persisted = JSON.parse(values.get(key));
  assert.equal(persisted.orders[0].number, "ETSY-0012345678");
  assert.equal(persisted.orders[0].status, "待选物流");
  assert.equal(persisted.orders[0].id, saved.result);
});
test("files are immutable, missing attachments prevent saves, and shared files are deleted only with the last order", async () => {
  const f = sharedFixture(), { service } = f;
  await assert.rejects(service.mutate(operation("saveOrder", [{ ...exampleOrder, source: { fileId: "PDF-test" } }]), "admin"), { status: 409 });
  assert.equal((await service.read()).data.revision, 0);
  await service.putFile(pdf());
  assert.equal(f.expires.size, 1);
  await service.putFile(pdf());
  await assert.rejects(service.putFile({ ...pdf(), base64: Buffer.from("%PDF-different").toString("base64") }), { status: 409 });
  const a = await service.mutate(operation("saveOrder", [{ ...exampleOrder, externalId: "A", source: { fileId: "PDF-test" } }]), "admin");
  const b = await service.mutate(operation("saveOrder", [{ ...exampleOrder, externalId: "B", source: { fileId: "PDF-test" } }], 1), "admin");
  assert.equal(f.expires.size, 0, "saved files must not expire");
  await service.mutate(operation("deleteOrder", [a.result], 2), "admin");
  assert.equal((await service.getFile("PDF-test")).base64, pdf().base64);
  await service.mutate(operation("deleteOrder", [b.result], 3), "admin");
  await assert.rejects(service.getFile("PDF-test"), { status: 404 });
});
test("purging saved order PDFs removes their cloud files but keeps extracted text", async () => {
  const { service } = sharedFixture();
  await service.putFile(pdf());
  let saved = await service.mutate(operation("saveOrder", [{ ...exampleOrder, externalId: "PDF-CLEANUP",
    source: { fileId: "PDF-test", name: "example.pdf", text: "Size: 25 cm", sha256: "hash" },
    attachments: [{ id: "PDF-test", name: "example.pdf", kind: "订单 PDF" }] }]), "admin");
  saved = await service.mutate(operation("purgeOrderPdfs", [], 1), "admin");
  assert.deepEqual(saved.result, { orders: 1, unusedFileIds: ["PDF-test"] });
  assert.equal(saved.data.orders[0].source.fileId, undefined);
  assert.equal(saved.data.orders[0].source.text, "Size: 25 cm");
  assert.deepEqual(saved.data.orders[0].attachments, []);
  await assert.rejects(service.getFile("PDF-test"), { status: 404 });
});
test("optional inventory images remain attached and are removed with inventory records", async () => {
  const fixture = sharedFixture(), { service } = fixture;
  await service.putFile(png());
  const inventory = (await service.read()).data.inventory.find((row) => row.sku === "BM-01");
  await service.mutate(operation("saveCatalog", ["inventory", { sku: inventory.sku, quantity: inventory.quantity, imageFileId: "INVIMG-test" }, inventory.id]), "admin");
  assert.equal(fixture.expires.has(`${workspacePrefix()}:file:INVIMG-test`), false);
  assert.equal((await service.getFile("INVIMG-test")).name, "inventory.png");
  await service.mutate(operation("deleteInventory", [inventory.id], 1), "admin");
  await assert.rejects(service.getFile("INVIMG-test"), { status: 404 });
  assert.equal((await service.read()).data.inventory.some((row) => row.id === inventory.id), false);
});
test("shared workspaces persist manual stock switches for non-inventory proxy orders", async () => {
  const { service } = sharedFixture();
  let saved = await service.mutate(operation("saveOrder", [{ ...exampleOrder, externalId: "NON-STOCK" }]), "admin");
  const id = saved.result;
  saved = await service.mutate(operation("saveCatalog", ["customsCategories", { name: "测试品类", englishName: "Test goods", hsCode: "9999990000", material: "Metal", usage: "Decoration", value: 10, currency: "USD" }], 1), "admin");
  const customsCategoryId = saved.data.customsCategories[0].id;
  saved = await service.mutate(operation("review", [id, "NON-STOCK-SKU"], 2), "admin");
  saved = await service.mutate(operation("createShipment", [id, { preset: "P-01", warehouse: "东京仓", weight: 180, customsCategoryId }], 3), "admin");
  assert.equal(saved.result.proxyPrintType, "非库存货");
  assert.equal(saved.data.orders.find((row) => row.id === id).proxyPrintStatus, "缺货");
  saved = await service.mutate(operation("toggleProxyPrintStock", [id], 4), "admin");
  assert.equal(saved.result, "有货");
  assert.equal(saved.data.orders.find((row) => row.id === id).proxyPrintStatus, "有货");
});
test("legacy migration merges independent browsers, skips examples, remaps IDs and never resurrects deletions", async () => {
  const { service } = sharedFixture(), legacyA = memoryStore(seedWorkspace(), "admin"), legacyB = memoryStore(seedWorkspace(), "admin");
  const id = legacyA.saveOrder({ ...exampleOrder, externalId: "A" });
  legacyA.saveCatalog("customsCategories", { name: "测试品类", englishName: "Test goods", hsCode: "9999990000", material: "Metal", usage: "Decoration", value: 10, currency: "USD" });
  legacyA.review(id, "BM-01"); legacyA.createShipment(id, { preset: "P-01", warehouse: "东京仓", weight: 180, customsCategoryId: legacyA.data.customsCategories[0].id });
  legacyB.saveOrder({ ...exampleOrder, externalId: "B" });
  legacyB.data.orders.find((o) => o.externalId === "B").id = id;
  let saved = await service.mutate(operation("migrate", [legacyA.data]), "admin");
  assert.equal(saved.data.orders.length, 1); assert.equal(saved.data.tasks.length, 1);
  saved = await service.mutate(operation("migrate", [legacyB.data], 1), "admin");
  assert.equal(saved.data.orders.length, 2); assert.equal(new Set(saved.data.orders.map((o) => o.id)).size, 2);
  await service.mutate(operation("deleteOrder", [id], 2), "admin");
  saved = await service.mutate(operation("migrate", [legacyA.data], 3), "admin");
  assert.equal(saved.result.imported, 0); assert.equal(saved.data.orders.length, 1);
  assert.equal(saved.data.shipments.length, 0); assert.equal(saved.data.tasks.length, 0);
  const lateBrowser = memoryStore(emptyWorkspace(), "admin");
  lateBrowser.saveOrder({ ...exampleOrder, externalId: "A" });
  saved = await service.mutate(operation("migrate", [lateBrowser.data], 4), "admin");
  assert.equal(saved.result.imported, 0, "another old browser with a different local ID cannot restore a deleted platform order");
  saved = await service.mutate(operation("saveOrder", [{ ...exampleOrder, externalId: "A" }], 5), "admin");
  assert.equal(saved.data.orders.length, 2, "intentional fresh imports are still allowed");
});
test("invalid operations and malformed files fail without replacing stored data", async () => {
  const { service } = sharedFixture();
  for (const action of ["commit", "constructor", "__proto__", "validate"]) await assert.rejects(service.mutate(operation(action, []), "admin"), { status: 400 });
  for (const file of [{ ...pdf(), id: "../data" }, { ...pdf(), base64: "invalid" }, { ...pdf(), base64: Buffer.from("<svg/>").toString("base64") }])
    await assert.rejects(service.putFile(file), { status: 400 });
  await assert.rejects(service.mutate(operation("saveOrder", [{ ...exampleOrder, quantity: -1 }]), "admin"), { status: 400 });
  assert.equal((await service.read()).data.revision, 0);
});
test("cloud client retries a lost response exactly once and recovers an uncertain save on refresh", async () => {
  const { service } = sharedFixture();
  let lost = 0;
  const client = new CloudWorkspaceStore(async (url, options) => {
    if (!options) return service.read(new URL(url, "http://test").searchParams.get("since"));
    const result = await service.mutate(JSON.parse(options.body), "admin");
    if (lost-- > 0) throw new Error("response lost");
    return result;
  }, "admin");
  await client.refresh(); lost = 2;
  await assert.rejects(client.saveOrder(exampleOrder), /尚未确认/);
  assert.equal(client.data.orders.length, 0, "do not present unconfirmed data as saved");
  await assert.rejects(client.saveOrder(exampleOrder), /上一次操作/);
  assert.equal(await client.refresh(), true);
  assert.equal(client.data.orders.length, 1); assert.equal(client.data.revision, 1);
});
test("read, write and file endpoints require the server session and same-origin marker", async () => {
  for (const url of ["/api/workspace", "/api/workspace?file=PDF-test"]) {
    for (const method of ["GET", "POST"]) {
      for (const headers of [{}, { "x-admin-action": "1", authorization: "Bearer forged", "x-role": "管理员" }]) {
        let status, body;
        await handler({ url, method, headers }, { writeHead(value) { status = value; }, end(value) { body = JSON.parse(value); } });
        assert.equal(status, 403); assert.ok(body.error);
      }
    }
  }
});

test("云端独立大图与原图同时保留，缺失上传不覆盖订单，可跨设备读取", async () => {
  const { service, values, expires } = sharedFixture();
  await service.putFile(png("IMG-old"));
  const saved = await service.mutate(operation("saveOrder", [{ ...exampleOrder, externalId: "BIG-IMAGE", items: [
    { title: "Product", quantity: 1, imageFileId: "IMG-old" },
  ] }]), "admin");
  await assert.rejects(service.mutate(operation("saveOrderImage", [saved.result, 0, { fileId: "IMG-missing" }], 1), "admin"), /附件不存在/);
  await service.putFile(png("IMG-clear"));
  const op = operation("saveOrderImage", [saved.result, 0, { fileId: "IMG-clear", name: "clear.png" }], 1);
  await service.mutate(op, "admin");
  await service.mutate(op, "admin");
  const item = (await service.read()).data.orders[0].items[0];
  assert.equal(item.imageFileId, "IMG-clear");
  assert.equal(item.originalImageFileId, "IMG-old");
  assert.equal(expires.has(workspacePrefix() + ":file:IMG-clear"), false);
  assert.ok((await service.getFile("IMG-old")).base64);
  assert.ok(values.has(workspacePrefix() + ":file:IMG-clear"));
});
