// Shared by the draft and the trusted workspace mutation. Only known names can trigger a live order.
export const liveNames = Object.freeze({ takesend: "泰嘉", fourpx: "递四方", jiehang: "杰航" });
export function liveProvider(name) {
  const value = String(name || "").trim();
  if (value === "泰嘉物流") return "takesend";
  if (/^(?:递四方(?:物流|速递|国际物流)?(?:\s*4px)?|4px(?:\s*递四方)?|fourpx)$/i.test(value)) return "fourpx";
  if (/^(?:杰航(?:国际)?(?:物流|货运|速递|快递)?|jiehang)$/i.test(value)) return "jiehang";
  return "";
}
export const presetProviderName = (preset) =>
  preset?.provider === "其他" ? preset.providerName || "其他" : preset?.provider;
export const liveName = (shipment) => liveNames[shipment?.live?.provider] || "物流商";
export const liveBillName = (shipment) => liveName(shipment) + (shipment?.live?.provider === "fourpx" ? "委托单号" : "公司单号");

// Exact addition of amounts in one currency. Preserve up to six decimal places.
function moneyUnits(value) {
  const [whole, fraction = ""] = value.replace(/^-/, "").split(".");
  return BigInt(whole + fraction.padEnd(6, "0")) * (value.startsWith("-") ? -1n : 1n);
}
export function sumAmounts(values) {
  const units = values.reduce((sum, value) => sum + moneyUnits(value), 0n);
  const digits = (units < 0n ? -units : units).toString().padStart(7, "0");
  return (units < 0n ? "-" : "") + digits.slice(0, -6) + "." +
    digits.slice(-6).replace(/0{1,4}$/, "");
}
