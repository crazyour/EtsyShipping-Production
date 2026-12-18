import { sumAmounts } from "./live-providers.js";
import { freightAmount } from "./order-profit.js";

const amountPattern = /^-?\d{1,12}(?:\.\d{1,6})?$/;
const day = (date) => date.toISOString().slice(0, 10);
const addDays = (date, count) => new Date(date.getTime() + count * 86_400_000);
const storeKey = (name) => String(name || "").trim().toLocaleLowerCase();
const tokyoDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
});
function tokyoDay(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = Object.fromEntries(tokyoDate.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function currentFreightPeriod(mode, today = new Date()) {
  const date = new Date(`${tokyoDay(today)}T00:00:00Z`);
  if (mode === "month") return day(date).slice(0, 7);
  const thursday = addDays(date, 4 - (date.getUTCDay() || 7));
  const year = thursday.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const firstThursday = addDays(jan4, 4 - (jan4.getUTCDay() || 7));
  const week = 1 + Math.round((thursday - firstThursday) / 604_800_000);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export function freightPeriodRange(mode, value) {
  if (mode === "month" && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value)) {
    const [year, month] = value.split("-").map(Number);
    const start = new Date(Date.UTC(year, month - 1, 1));
    const end = new Date(Date.UTC(year, month, 1));
    return { start: day(start), end: day(end), label: `${year} 年 ${month} 月` };
  }
  if (mode === "week" && /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(value)) {
    const year = Number(value.slice(0, 4)), week = Number(value.slice(6));
    const jan4 = new Date(Date.UTC(year, 0, 4));
    const monday = addDays(jan4, 1 - (jan4.getUTCDay() || 7) + (week - 1) * 7);
    if (currentFreightPeriod("week", new Date(monday.getUTCFullYear(), monday.getUTCMonth(), monday.getUTCDate())) !== value)
      return null;
    return { start: day(monday), end: day(addDays(monday, 7)), label: `${day(monday)} 至 ${day(addDays(monday, 6))}` };
  }
  return null;
}

export function storeFreightReport(orders, shipments, store, mode, value) {
  const range = freightPeriodRange(mode, value);
  if (!range) throw new Error("请选择有效的统计周或月份。");
  const exactStore = storeKey(store);
  const byOrder = new Map(orders.map((order) => [order.id, order]));
  const rows = [];
  const totals = new Map();
  for (const shipment of shipments) {
    const order = byOrder.get(shipment.orderId);
    if (!exactStore || !order || storeKey(order.store) !== exactStore ||
        !shipment.live || shipment.status === "已取消") continue;
    const createdAt = tokyoDay(shipment.createdAt || shipment.events?.[0]?.at);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(createdAt) || createdAt < range.start || createdAt >= range.end) continue;
    const bill = shipment.carrierSync?.bill;
    const currency = bill?.currency === "RMB" ? "CNY" : bill?.currency;
    const freight = bill ? String(freightAmount(bill) ?? "") : "";
    const extra = bill?.extra == null ? "" : String(bill.extra);
    const total = bill ? String(bill.total ?? freight) : "";
    const billed = Boolean(currency && amountPattern.test(total));
    const status = billed
      ? (bill.checkedAt && bill.checkedAt !== shipment.carrierSync?.checkedAt ? "沿用上次账单" : "已出账")
      : shipment.live.provider === "jiehang" ? "暂不支持查费" : "待出账";
    const row = { shipment, order, createdAt, bill, currency: billed ? currency : "", freight: billed ? freight : "",
      extra: billed ? extra : "", total: billed ? total : "", status, billed };
    rows.push(row);
    if (billed) {
      if (!totals.has(currency)) totals.set(currency, { freight: [], extra: [], total: [], count: 0 });
      const group = totals.get(currency);
      if (amountPattern.test(freight)) group.freight.push(freight);
      if (amountPattern.test(extra)) group.extra.push(extra);
      group.total.push(total);
      group.count++;
    }
  }
  rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || String(a.shipment.id).localeCompare(String(b.shipment.id)));
  const amounts = [...totals].map(([currency, values]) => ({ currency, count: values.count,
    freight: values.freight.length ? sumAmounts(values.freight) : "",
    extra: values.extra.length ? sumAmounts(values.extra) : "",
    total: sumAmounts(values.total) }));
  return { ...range, store: String(store || "").trim(), mode, value, rows, amounts,
    billed: rows.filter((row) => row.billed).length, pending: rows.filter((row) => !row.billed).length };
}

export function storeFreightCsvRows(report) {
  const rows = report.rows.map((row) => ({
    物流单申请日期: row.createdAt, 店铺: row.order.store, 平台订单号: row.order.externalId || "",
    业务单号: row.order.number || "", 物流商: row.shipment.provider || "", 渠道: row.shipment.channel || "",
    物流商单号: row.shipment.live.corpBillid || "", 账单币种: row.currency, 运费: row.freight,
    其他费用: row.extra, 应收金额: row.total, 出账状态: row.status, 账单获取时间: row.bill?.checkedAt || "",
  }));
  for (const amount of report.amounts) rows.push({ 店铺: `${report.store} 合计`, 账单币种: amount.currency,
    运费: amount.freight, 其他费用: amount.extra, 应收金额: amount.total, 出账状态: `已出账 ${amount.count} 笔` });
  return rows;
}
