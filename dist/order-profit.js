export function freightAmount(bill) {
  return bill?.freight ?? bill?.items?.find((item) => item.name === "运费")?.amount ?? bill?.total;
}

const present = (v) => v != null && v !== "";
const currency = (code) => code === "RMB" ? "CNY" : code;
const amountPattern = /^-?\d{1,12}(?:\.\d{1,8})?$/;

// Multiply decimal strings exactly, rounding once to the nearest fen, including refunds.
function fen(amount, rate) {
  if (!amountPattern.test(amount) || !amountPattern.test(rate) || Number(rate) <= 0) return null;
  const units = (v) => {
    const [whole, fraction = ""] = String(v).split(".");
    return BigInt(whole + fraction.padEnd(8, "0"));
  };
  const product = units(amount) * units(rate);
  const rounded = ((product < 0n ? -product : product) + 50000000000000n) / 100000000000000n;
  return product < 0n ? -rounded : rounded;
}

export function yuan(value) {
  if (value == null) return "—";
  const digits = (value < 0n ? -value : value).toString().padStart(3, "0");
  return (value < 0n ? "−" : "") + "¥" + digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + digits.slice(-2);
}

export function profitInputs(values) {
  const result = { rates: {} };
  for (const key of ["cost", "received", "freight"]) {
    const value = String(values[key] ?? "").trim();
    if (!value) continue;
    if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(value)) throw new Error("金额须为非负数，最多保留两位小数。");
    result[key] = value;
  }
  for (const [code, rate] of Object.entries(values.rates || {})) {
    if (!present(rate)) continue;
    if (!/^[A-Z]{3}$/.test(code) || code === "CNY" || !/^\d{1,6}(?:\.\d{1,8})?$/.test(rate) || Number(rate) <= 0)
      throw new Error("请输入大于零的人民币汇率，最多保留八位小数。");
    result.rates[code] = String(rate);
  }
  return result;
}

export function orderProfit(order, shipments, reference = {}) {
  const saved = order.profitInputs || {};
  const parcels = shipments.filter((s) => s.orderId === order.id && s.status !== "已取消" && s.live);
  const bills = parcels.map((s) => s.carrierSync?.bill);
  const complete = bills.length > 0 && bills.every((bill) => bill?.currency && present(freightAmount(bill)));
  const codes = new Set([order.currency, ...bills.map((bill) => currency(bill?.currency))]);
  const rates = {};
  for (const code of codes) {
    if (code && code !== "CNY") rates[code] = saved.rates?.[code] || reference[code] || "";
  }
  const rate = (code) => code === "CNY" ? "1" : rates[code];
  const received = saved.received ?? order.amount;
  const income = fen(received, rate(order.currency));
  const cost = fen(saved.cost, "1");
  let shipping = fen(saved.freight, "1");
  if (complete) {
    shipping = 0n;
    for (const bill of bills) {
      const charge = fen(freightAmount(bill), rate(currency(bill.currency)));
      if (charge == null) { shipping = null; break; }
      shipping += charge;
    }
  }
  const missing = [];
  if (income == null || (complete && shipping == null)) missing.push("汇率");
  if (!complete && shipping == null) missing.push("运费");
  if (cost == null) missing.push("成本");
  const profit = missing.length ? null : income - shipping - cost;
  return { received, rates, income, cost, shipping, profit, missing, complete, parcels };
}
