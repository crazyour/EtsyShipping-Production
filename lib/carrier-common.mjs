import { createHash } from "node:crypto";
import { liveNames } from "../dist/live-providers.js";

export const fail = (status, message) => Object.assign(new Error(message), { status });
export const str = (value) => String(value ?? "").trim();
export function required(value, label) {
  if (!str(value)) throw fail(400, `正式下单前请填写${label}。`);
  return str(value);
}

export function prepareParcel(data, orderId, values, provider) {
  const order = data.orders.find((row) => row.id === orderId && !row.archived);
  if (order?.status !== "待选物流") throw fail(409, "请先复核订单，已提交的订单不能重复下单。");
  const preset = data.presets.find((p) => p.id === values.preset && p.enabled);
  const warehouse = data.warehouses.find((w) => w.name === values.warehouse && w.enabled);
  const category = data.customsCategories.find((c) => c.id === values.customsCategoryId && c.enabled);
  if (!warehouse || !category) throw fail(400, "请选择已启用的发货仓库和报关品类。");
  if (warehouse.sender === "演练发件人" || warehouse.address === "演练地址")
    throw fail(400, "请先在业务设置中将仓库的演练资料替换为真实发件资料。");
  const weight = Number(values.weight);
  if (!Number.isFinite(weight) || weight <= 0 || (preset.weightLimit && weight > Number(preset.weightLimit)))
    throw fail(400, "请核对包裹重量和渠道重量上限。");
  if (!Number.isFinite(Number(values.fee || 0)) || Number(values.fee) < 0) throw fail(400, "预计运费无效。");
  const country = required(order.country, "目的国").toUpperCase();
  const origin = required(warehouse.country, "发件国家").toUpperCase();
  if (![country, origin].every((code) => /^[A-Z]{2}$/.test(code))) throw fail(400, "请使用两位国家代码。");
  if (preset.countries && !preset.countries.toUpperCase().split(/[,，\s]+/).includes(country))
    throw fail(400, "该物流方案不支持订单目的国。");
  required(order.recipient, "收件人");
  required(order.phone, "收件人电话");
  required(order.city, "收件城市");
  required(order.address, "收件地址");
  if (provider === "jiehang") required(order.postal, "收件人邮编");
  const items = order.items?.length ? order.items : [order];
  const declarations = items.map((item) => {
    const sku = data.skus.find((row) => item.sku && row.code === item.sku && row.enabled) || {};
    const qty = Number(item.quantity);
    const price = Number(Number(sku.value || category.value).toFixed(2));
    const currency = str(sku.currency || category.currency).toUpperCase();
    if (!Number.isSafeInteger(qty) || qty < 1 || !Number.isFinite(price) || price <= 0 || !/^[A-Z]{3}$/.test(currency))
      throw fail(400, "请核对商品数量、申报单价及币种。");
    return { qty, price, currency, sku: item.sku, grams: Number(sku.weight || values.itemWeight) || undefined,
      cn: required(category.name, "中文申报名"), en: required(sku.englishName || category.englishName, "英文申报名"),
      material: sku.material || category.material, usage: sku.usage || category.usage,
      hs: sku.hsCode || category.hsCode, origin: sku.origin?.toUpperCase() || undefined };
  });
  const currency = declarations[0].currency;
  if (declarations.some((item) => item.currency !== currency)) throw fail(400, "同一包裹的申报币种必须一致。");
  const total = declarations.reduce((sum, item) => sum + Math.round(item.price * 100) * item.qty, 0) / 100;
  // Stable for retries, distinct across duplicate Etsy numbers and after cancellation.
  const attempt = data.shipments.filter((s) => s.orderId === orderId && s.live?.provider === provider && s.status === "已取消").length + 1;
  const suffix = "-" + createHash("sha256").update(orderId).digest("hex").slice(0, 10) + (attempt > 1 ? "-R" + attempt : "");
  const customerNumber = (str(order.number).replace(/[^a-zA-Z0-9_-]/g, "") || "ORDER").slice(0, 30 - suffix.length) + suffix;
  const tax = str(values.vatTaxId ?? order.taxId);
  return { order, warehouse, category, preset, weight, country, origin, declarations, currency, total, customerNumber, tax };
}

async function readBytes(response, max, name) {
  const chunks = [];
  let size = 0;
  if (Number(response.headers.get("content-length")) > max) throw fail(502, name + "响应过大。");
  for await (const bytes of response.body || []) {
    size += bytes.length;
    if (size > max) throw fail(502, name + "响应过大。");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

export async function postJson(provider, url, body, credentials, fetcher) {
  const name = liveNames[provider];
  let response, raw;
  try {
    response = await fetcher(url, { method: "POST", headers: { "Content-Type": "application/json;charset=UTF-8" },
      body, redirect: "error", signal: AbortSignal.timeout(15000) });
    raw = (await readBytes(response, 2 * 1024 * 1024, name)).toString("utf8");
  } catch { throw fail(502, name + "请求结果未知，请先核对物流商后台，勿重复提交。"); }
  let result;
  try { result = JSON.parse(raw); } catch { /* HTML or empty responses are never acknowledgements. */ }
  if (!result || typeof result !== "object" || !response.ok)
    throw fail(502, `${name}未返回有效结果（HTTP ${response.status}），请先核对物流商后台。`);
  // Surface only documented error fields, never the signed request or the Verify block.
  function rejected(reason) {
    let message = str(reason || result.errors?.[0]?.error_msg || result.returnDatas?.[0]?.message || result.message || result.msg || "未确认成功");
    for (const value of Object.values(credentials)) if (value) message = message.replaceAll(value, "***");
    return fail(422, name + "接口返回：" + message.slice(0, 500));
  }
  return { result, rejected };
}

export async function downloadLabel(provider, url, fetcher) {
  const name = liveNames[provider];
  let bytes;
  try {
    const file = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(18000) });
    if (!file.ok) throw new Error();
    bytes = await readBytes(file, 5 * 1024 * 1024, name + "面单");
  } catch (error) {
    if (error.status === 502) throw fail(502, name + "面单超过 5 MB。");
    throw fail(502, name + "面单下载失败，请稍后重试。");
  }
  const pdf = bytes.subarray(0, 5).toString() === "%PDF-";
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (!pdf && !png) throw fail(502, name + "面单不是受支持的 PDF / PNG 文件。");
  return { bytes, type: pdf ? "application/pdf" : "image/png" };
}

export function officialLabel(provider, address, fetcher) {
  const hosts = provider === "fourpx" ? ["fpx-xms-oss.oss-cn-shenzhen.aliyuncs.com", "open.4px.com"] : ["xt.jiehang.net"];
  let url;
  try { url = new URL(address, "https://" + hosts[0]); } catch { /* reject below */ }
  if (provider === "jiehang" && url) url.pathname = url.pathname.replace(/^\/+/, "/");
  if (!address || !url || !["http:", "https:"].includes(url.protocol) || !hosts.includes(url.hostname) ||
      (provider === "jiehang" && !/^\/(?:upload\/)?printPdf\//i.test(url.pathname)) ||
      url.port || url.username || url.password || url.hash || !/\.pdf$/i.test(url.pathname))
    throw fail(502, liveNames[provider] + "未返回可信的面单 PDF 地址，请核对物流商后台。");
  url.protocol = "https:";
  return downloadLabel(provider, url, fetcher);
}
