import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { sharedFixture, routeWorkspace, exampleOrder } from "./shared-fixture.mjs";
import { emptyWorkspace, memoryStore } from "../dist/workspace-sharing.js";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const shared = sharedFixture(), errors = [];
const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
const pages = [];
await mkdir("test-output", { recursive: true });
for (const context of contexts) {
  await routeWorkspace(context, shared);
  await context.route("**/api/bridge?*", (route) => {
    const name = new URL(route.request().url()).searchParams.get("route");
    const data = name === "meta" ? { siteAdminConfigured: true, demoEnabled: false } :
      name === "admin-session" ? { admin: true, userName: "admin" } : { ok: true };
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(data) });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.install();
  pages.push(page);
}
const [a, b] = pages;
const base = process.env.TEST_URL || "http://127.0.0.1:4190";
const orders = async (page) => { await page.locator('#sidebar [data-page="orders"]').click(); await page.locator("#workspaceSearch").waitFor(); };
const close = async (page) => { await page.locator("#workDialog [data-close]").first().click(); await page.locator("#workDialog[open]").waitFor({ state: "hidden" }); };
const edit = async (page, id) => {
  await page.locator(`.order-card [data-action="order"][data-id="${id}"]`).click();
  await page.locator('#workDialog [data-action="edit-order"]').click();
  // bindDialogActions intentionally defers opening the replacement dialog.
  await page.clock.runFor(10);
  await page.locator("#field-recipient").waitFor();
};
const submit = async (page) => {
  const confirmed = page.locator('[name="sourceConfirmed"]');
  if (await confirmed.count()) await confirmed.check();
  await page.locator('#workForm [type="submit"]').click();
};
const seed = (page, data, files = []) => page.evaluate(async ({ data, files }) => {
  localStorage.setItem("etsyshipping.workspace.v1", JSON.stringify(data));
  if (!files.length) return;
  await new Promise((resolve, reject) => {
    const req = indexedDB.open("etsyshipping-files", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files", { keyPath: "id" });
    req.onsuccess = () => {
      const db = req.result, tx = db.transaction("files", "readwrite");
      for (const file of files) tx.objectStore("files").put({ id: file.id, name: file.name,
        blob: new Blob([Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))], { type: file.type }) });
      tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = reject;
    };
    req.onerror = reject;
  });
}, { data, files });
try {
  await Promise.all(pages.map(async (page) => { await page.goto(base); await page.locator("#pdfFiles").waitFor(); }));
  const legacyA = memoryStore(emptyWorkspace(), "admin"), legacyB = memoryStore(emptyWorkspace(), "admin");
  const id = legacyA.saveOrder({ ...exampleOrder, externalId: "SHARED-A", source: { fileId: "LOCAL-PDF", imageChoices: [{ id: "I1", page: 1, fileId: "LOCAL-IMAGE" }] },
    attachments: [{ id: "LOCAL-PDF", name: "original.pdf" }], items: [{ title: "Shared bookmark", quantity: 1, unitPrice: 12, imageFileId: "LOCAL-IMAGE", sku: "BM-01" }] });
  legacyB.saveOrder({ ...exampleOrder, externalId: "SHARED-B" });
  legacyB.saveOrder({ ...exampleOrder, externalId: "SHARED-A" });
  const originalA = JSON.stringify(legacyA.data);
  await seed(a, legacyA.data, [
    { id: "LOCAL-PDF", name: "original.pdf", type: "application/pdf", base64: Buffer.from("%PDF-1.4 synthetic shared fixture").toString("base64") },
    { id: "LOCAL-IMAGE", name: "product.png", type: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" },
  ]);
  await seed(b, legacyB.data);
  await a.reload(); await a.locator("#pdfFiles").waitFor();
  await b.reload(); await b.locator("#pdfFiles").waitFor();
  assert.equal((await shared.service.read()).data.orders.length, 2, "migration merges browsers and skips duplicate platform orders");
  assert.equal(await a.evaluate(() => localStorage.getItem("etsyshipping.workspace.v1")), originalA, "migration preserves the original local backup");
  await orders(a); await a.locator("#refreshButton").click();
  await a.locator('.order-card').nth(1).waitFor();
  await orders(b);
  assert.equal(await b.locator('.page-heading [data-action="export-orders"]').count(), 1);
  assert.equal(await b.locator('.page-heading [data-action="new-order"], .page-heading [data-action="goto"]').count(), 0);
  await b.waitForFunction(() => document.querySelector(".order-card img")?.naturalWidth > 0);
  await b.locator(`.order-card [data-action="order"][data-id="${id}"]`).click();
  await b.locator('[data-action="view-file"]').click(); await b.clock.runFor(10);
  const download = b.getByRole("link", { name: "下载原 PDF" }); await download.waitFor();
  assert.match(await download.getAttribute("href"), /^blob:/);
  await close(b);
  await edit(a, id); await edit(b, id);
  await a.locator("#field-recipient").fill("Device A updated buyer"); await submit(a);
  await a.locator("#workDialog[open]").waitFor({ state: "hidden" });
  await b.locator("#field-recipient").fill("Stale device B buyer"); await submit(b);
  await b.locator("#workError:not([hidden])").waitFor();
  assert.match(await b.locator("#workError").innerText(), /其他设备已更新/);
  assert.equal((await shared.service.read()).data.orders.find((o) => o.id === id).recipient, "Device A updated buyer");
  await close(b);
  await b.clock.runFor(30010);
  await b.getByText("Device A updated buyer", { exact: true }).waitFor();
  // Failed writes keep the form open and never claim a successful save.
  await edit(b, id); shared.outage();
  await b.locator("#field-recipient").fill("Offline unsaved buyer"); await submit(b);
  await b.locator("#workError:not([hidden])").waitFor();
  assert.match(await b.locator("#workError").innerText(), /尚未确认/);
  shared.outage(false); await close(b); await b.locator("#refreshButton").click();
  await b.getByText("Offline unsaved buyer", { exact: true }).waitFor();
  assert.equal((await shared.service.read()).data.orders.length, 2, "recovery cannot duplicate orders");
  await a.locator("#refreshButton").click();
  await a.getByText("Offline unsaved buyer", { exact: true }).waitFor();
  await a.locator(`.order-card [data-action="delete-order"][data-id="${id}"]`).click();
  assert.match(await a.locator("#workDialog").innerText(), /所有设备/);
  await a.getByRole("button", { name: "确认删除", exact: true }).click();
  await a.locator("#workDialog[open]").waitFor({ state: "hidden" });
  await b.clock.runFor(30010);
  await b.locator(`.order-card[data-order="${id}"]`).waitFor({ state: "detached" });
  await a.reload(); await a.locator("#pdfFiles").waitFor(); await orders(a);
  await b.reload(); await b.locator("#pdfFiles").waitFor(); await orders(b);
  assert.equal(await a.locator(".order-card").count(), 1);
  assert.equal(await b.locator(".order-card").count(), 1);
  assert.equal([...shared.values.keys()].filter((k) => k.includes(":file:")).length, 0);
  shared.outage(); await b.reload();
  await b.getByText("共享订单加载失败", { exact: true }).waitFor();
  assert.equal(await b.locator(".order-card").count(), 0, "failed cloud loading cannot fall back to old local records");
  shared.outage(false); await b.getByRole("button", { name: "重新连接", exact: true }).click();
  await b.locator("#pdfFiles").waitFor(); await orders(b);
  await b.screenshot({ path: "test-output/shared-orders.png", fullPage: true });
  assert.equal(await b.locator(".order-card").count(), 1);
  assert.deepEqual(errors, []);
  console.log("Shared browser flow passed: independent storage, migration merge/dedup, shared PDF/images, concurrent edits, automatic refresh, offline recovery, cross-device deletion, no resurrection, fail-closed load.");
} finally { await browser.close(); }
