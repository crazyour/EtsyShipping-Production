// All adapters return only fields associated with the requested consignment.
// Carrier scans never advance warehouse tasks, mark an Etsy order shipped or change reserves.
import { fail, str } from "./carrier-common.mjs";
import { sumAmounts } from "../dist/live-providers.js";

function amount(value) {
  const raw = str(value);
  if (!/^-?\d{1,10}(?:\.\d{1,6})?$/.test(raw)) throw fail(422, "承运商金额格式无效。");
  return raw;
}
function currency(code) {
  code = str(code).toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw fail(422, "承运商未返回有效币种。");
  return code === "RMB" ? "CNY" : code;
}

export function takesendBill(row) {
  const freight = amount(row.freightAmt), extra = amount(row.otherAmt);
  const total = sumAmounts([freight, extra]);
  const weight = str(row.weight);
  if (weight && !/^\d{1,8}(?:\.\d{1,6})?$/.test(weight)) throw fail(422, "泰嘉结算重格式无效。");
  return { currency: currency(row.ccyCode), total, freight, extra,
    ...(weight ? { settlementKg: weight } : {}),
    items: [{ name: "运费", amount: freight }, { name: "其他费用", amount: extra }] };
}
export function fourpxBill(row) {
  const code = currency(row.currency);
  const items = (row.subs || []).slice(0, 30).map((item) => {
    if (currency(item.currency) !== code) throw fail(422, "费用明细币种不一致。");
    return { name: str(item.fee_name).slice(0, 80), amount: amount(item.fee_amount) };
  });
  // total_fee already includes the sub-items.
  return { currency: code, total: amount(row.total_fee), items };
}

export async function collectCarrierUpdates(shipment, adapter, numbersOnly = false) {
  const issues = [];
  const checkedAt = new Date().toISOString();
  async function query(label, request) {
    try { return await request(); }
    catch { issues.push(label + "查询失败"); return null; }
  }
  const route = await query("单号", () => adapter.routing(shipment));
  const tracking = str(route?.tracking || shipment.tracking);
  if (tracking.length > 100) throw fail(422, "承运商追踪号无效。");
  const current = { ...shipment, tracking, live: { ...shipment.live } };
  if (route?.fourpxTracking) current.live.fourpxTracking = route.fourpxTracking;
  const [trace, bill] = await Promise.all([
    tracking && !(numbersOnly && route?.lastMile) ? query("轨迹", () => adapter.trace(current)) : null,
    !numbersOnly && adapter.bill ? query("费用", () => adapter.bill(current)) : null,
  ]);
  if (!route && !trace && !bill && issues.length) throw fail(422, issues.join("，") + "，已保留原记录。");
  const update = numbersOnly ? {} : { checkedAt, issues };
  if (tracking) update.tracking = tracking;
  if (!tracking && route) issues.push("运单号尚未生成");
  const traceNumber = str(trace?.lastMile);
  const lastMile = str(route?.lastMile || (traceNumber !== current.live.fourpxTracking ? traceNumber : ""));
  const carrier = str(route?.carrier || trace?.carrier);
  if (lastMile && lastMile.length <= 100) update.lastMile = lastMile;
  if (carrier) update.carrier = carrier.slice(0, 100);
  if (route?.fourpxTracking) update.fourpxTracking = route.fourpxTracking;
  if (numbersOnly) return update;
  if (route?.chargeGrams > 0 && Number.isFinite(route.chargeGrams)) update.chargeGrams = route.chargeGrams;
  if (bill) update.bill = { ...bill, checkedAt };
  else if (adapter.bill && !issues.includes("费用查询失败")) issues.push("待核单");
  const scans = (trace?.scans || []).filter((scan) => scan.text && scan.time)
    .sort((a, b) => str(b.time).localeCompare(str(a.time), "en", { numeric: true })).slice(0, 15)
    .map((scan) => ({ time: str(scan.time).slice(0, 50), location: str(scan.location).slice(0, 100), text: str(scan.text).slice(0, 320) }));
  if (scans.length) update.scans = scans;
  else if (trace) issues.push("暂无轨迹");
  return update;
}
