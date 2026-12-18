import test from "node:test";
import assert from "node:assert/strict";
import { currentFreightPeriod, freightPeriodRange, storeFreightReport, storeFreightCsvRows } from "../dist/store-freight.js";
import { WorkspaceUI } from "../dist/workspace.js";

test("weekly and monthly freight periods include ISO year boundaries", () => {
  assert.equal(currentFreightPeriod("week", new Date(2027, 0, 1)), "2026-W53");
  assert.equal(currentFreightPeriod("month", new Date("2026-12-31T23:30:00Z")), "2027-01");
  assert.deepEqual(freightPeriodRange("week", "2026-W53"), {
    start: "2026-12-28", end: "2027-01-04", label: "2026-12-28 至 2027-01-03",
  });
  assert.deepEqual(freightPeriodRange("month", "2026-12"), {
    start: "2026-12-01", end: "2027-01-01", label: "2026 年 12 月",
  });
  assert.equal(freightPeriodRange("week", "2026-W54"), null);
  const midnight = storeFreightReport(
    [{ id: "O", store: "Shop" }],
    [{ id: "S", orderId: "O", createdAt: "2026-12-31T23:30:00Z", live: { provider: "takesend" } }],
    "Shop", "month", "2027-01",
  );
  assert.equal(midnight.rows[0].createdAt, "2027-01-01");
});

test("store freight report uses exact shop, shipment date and actual carrier bill total", () => {
  const orders = [
    { id: "A", store: "FragileBloom", number: "ETSY-A", externalId: "1001" },
    { id: "B", store: "FragileBloom Extra", number: "ETSY-B", externalId: "1002" },
  ];
  const live = { provider: "takesend", corpBillid: "TS-1" };
  const billed = (id, createdAt, currency, freight, extra, total) => ({
    id, orderId: "A", createdAt, live, provider: "泰嘉物流", channel: "US_E_V", status: "待交运",
    carrierSync: { checkedAt: "2026-12-20", bill: { checkedAt: "2026-12-20", currency, freight, extra, total } },
  });
  const shipments = [
    billed("S1", "2026-12-15T12:00:00Z", "CNY", "10.20", "1.30", "11.50"),
    billed("S2", "2026-12-20T12:00:00Z", "CNY", "0.10", "0.20", "0.30"),
    billed("S3", "2026-12-17T12:00:00Z", "USD", "2.00", "", "2.00"),
    { id: "S4", orderId: "A", createdAt: "2026-12-18T12:00:00Z", live, status: "待交运" },
    billed("NEXT", "2026-12-21T12:00:00Z", "CNY", "8", "0", "8"),
    { ...billed("CANCEL", "2026-12-16T12:00:00Z", "CNY", "50", "0", "50"), status: "已取消" },
    { ...billed("OTHER", "2026-12-16T12:00:00Z", "CNY", "100", "0", "100"), orderId: "B" },
    { ...billed("DEMO", "2026-12-16T12:00:00Z", "CNY", "100", "0", "100"), live: undefined },
  ];
  const report = storeFreightReport(orders, shipments, " fragilebloom ", "week", "2026-W51");
  assert.deepEqual(report.rows.map((row) => row.shipment.id), ["S1", "S3", "S4", "S2"]);
  assert.equal(report.billed, 3);
  assert.equal(report.pending, 1);
  assert.deepEqual(report.amounts, [
    { currency: "CNY", count: 2, freight: "10.30", extra: "1.50", total: "11.80" },
    { currency: "USD", count: 1, freight: "2.00", extra: "", total: "2.00" },
  ]);
  assert.equal(storeFreightReport(orders, shipments, "Fragile", "week", "2026-W51").rows.length, 0);
  assert.equal(storeFreightReport(orders, shipments, "FragileBloom", "month", "2026-12").rows.length, 5);
  const csv = storeFreightCsvRows(report);
  assert.equal(csv.length, 6);
  assert.equal(csv[0].应收金额, "11.50");
  assert.equal(csv[2].出账状态, "待出账");
  assert.equal(csv.at(-2).应收金额, "11.80");
  assert.ok(csv.every((row) => !String(row.店铺).includes("Extra")));
  const ui = Object.assign(Object.create(WorkspaceUI.prototype), {
    store: { data: { orders, shipments } }, freightStoreName: "FragileBloom", freightPeriodMode: "week", freightPeriodWeek: "2026-W51",
  });
  const html = ui.storeFreightSettlement();
  assert.match(html, /输入完整店铺名[\s\S]*2026-W51[\s\S]*已出账 3 笔 · 待补 1 笔/);
  assert.match(html, /CNY 11\.80[\s\S]*USD 2\.00/);
  assert.doesNotMatch(html, /FragileBloom Extra|1002|CNY 100\.00/);
});
