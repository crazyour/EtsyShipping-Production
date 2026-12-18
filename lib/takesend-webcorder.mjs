// 泰嘉《API 接口文档说明》(2026-07-08): WebCOrder POST, action + xml.
import { postJson } from "./carrier-common.mjs";
import { takesendBill } from "./carrier-sync.mjs";
import { createHash } from "node:crypto";
const fail = (status, message) => Object.assign(new Error(message), { status });
const str = (value) => String(value ?? "").trim();
const escapeXml = (value) => str(value).replace(/&/g, "&amp;").replace(/</g, "&lt;")
  .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const node = (name, value) => `<${name}>${escapeXml(value)}</${name}>`;
const optional = (name, value) => str(value) ? node(name, value) : "";
const document = (root, inner) => `<?xml version="1.0" encoding="utf-8"?><${root}>${inner}</${root}>`;
const required = (value, label) => {
  const result = str(value);
  if (!result) throw fail(400, `真实打单前请填写${label}。`);
  return result;
};

export function takesendCustomerNumber(value) {
  const original = required(value, "业务单号");
  // Etsy displays the order as ETSY-#123; the # is not accepted by Takesend.
  const etsy = original.match(/^ETSY-#(\d+)$/i);
  if (etsy && etsy[1].length <= 45) return `ETSY-${etsy[1]}`;
  if (/^[A-Za-z0-9_ -]{1,50}$/.test(original)) return original;
  const suffix = createHash("sha256").update(original).digest("hex").slice(0, 8).toUpperCase();
  const prefix = original.replace(/[^A-Za-z0-9_ -]/g, "_").replace(/_+/g, "_")
    .trim().slice(0, 41).replace(/[-_ ]+$/g, "") || "ORDER";
  return `${prefix}-${suffix}`;
}

export function takesendOrderReference(data, order) {
  const base = takesendCustomerNumber(order.number);
  const cancelled = data.shipments.filter((shipment) =>
    shipment.orderId === order.id && shipment.live?.provider === "takesend" && shipment.status === "已取消").length;
  const sameReference = data.orders.some((other) =>
    other.id !== order.id && str(other.number) && takesendCustomerNumber(other.number) === base);
  if (!cancelled && !sameReference) return base;
  const orderSuffix = createHash("sha256").update(order.id).digest("hex").slice(0, 6).toUpperCase();
  const suffix = `-${orderSuffix}${cancelled ? `-R${cancelled + 1}` : ""}`;
  return `${base.slice(0, 50 - suffix.length).replace(/[-_ ]+$/g, "")}${suffix}`;
}

export function takesendEndpoint(base, action) {
  const url = new URL(base);
  if (url.origin !== "http://k5.takesend.com:8180" || !["/", "/WebCOrder"].includes(url.pathname) ||
      url.search || url.hash || url.username || url.password)
    throw fail(400, "泰嘉正式 API 地址必须是文档指定的 http://k5.takesend.com:8180/WebCOrder。");
  if (action === "track") return `${url.origin}/APITrackService?action=track`;
  if (action === "searchOrderAmt") return `${url.origin}/PostInterfaceService?method=searchOrderAmt`;
  if (!["getTransBillidByCorpBillid", "addDJCCorder", "getOrderPrintLabel", "getPageLabelByChannelCode", "getBillidByCorpBillid", "delectCorpBillid"].includes(action))
    throw fail(400, "泰嘉 API 方法无效。");
  return `${url.origin}/WebCOrder?action=${action}`;
}

export function prepareTakesendOrder(data, orderId, values, credentials) {
  const order = data.orders.find((row) => row.id === orderId && !row.archived);
  const preset = data.presets.find((row) => row.id === values.preset && row.enabled);
  const warehouse = data.warehouses.find((row) => row.name === values.warehouse && row.enabled) || {};
  const category = data.customsCategories.find((row) => row.id === values.customsCategoryId && row.enabled) || {};
  if (!order || order.status !== "待选物流") throw fail(400, "请先完成订单复核，且同一订单只能正式下单一次。");
  if (!preset || (preset.provider === "其他" ? preset.providerName : preset.provider) !== "泰嘉物流")
    throw fail(400, "请选择泰嘉物流的已启用产品。");
  const customerNumber = takesendOrderReference(data, order);
  const items = order.items?.length ? order.items : [{ sku: order.sku, quantity: order.quantity, title: order.product }];
  const declarations = items.map((item) => {
    const sku = data.skus.find((row) => row.code === item.sku && row.enabled) || {};
    const price = Number(sku.value || category.value), count = Number(item.quantity), singleWeight = Number(sku.weight);
    const unitPrice = Number.isFinite(price) && price > 0 ? price.toFixed(2) : "";
    const totalPrice = unitPrice && Number.isFinite(count) ? (price * count).toFixed(2) : "";
    return `<DeclareInvoice>${[
      node("itemcont", category.name),
      // The example spells this itemcustoms, although the parameter table says itemcustom.
      optional("itemcustoms", sku.englishName || category.englishName || item.title),
      node("itemvalue", totalPrice), node("itemnum", item.quantity),
      optional("itemunit", sku.currency || category.currency), node("itemsbprice", unitPrice),
      optional("itemweight", Number.isFinite(singleWeight) && singleWeight > 0 && Number.isFinite(count)
        ? (singleWeight * count / 1000).toFixed(3) : ""),
      optional("itemsku", item.sku || sku.code), optional("itemapplication", sku.usage || category.usage),
      optional("texture", sku.material || category.material), optional("itemprodno", sku.hsCode || category.hsCode),
    ].join("")}</DeclareInvoice>`;
  }).join("");
  const weight = Number(values.weight);
  const fields = [
    node("refernumb", customerNumber), node("channelid", preset.channel),
    node("recname", order.recipient), node("recaddr1", order.address),
    optional("recaddr2", order.address2), optional("rectel", order.phone), optional("recmobile", order.phone),
    optional("reccorp", order.company), optional("recprovince", order.state || order.district),
    optional("reccity", order.city), optional("recpost", order.postal),
    optional("recemail", order.email), optional("buyeremail", order.email), optional("country", order.country),
    optional("sendercorp", warehouse.company), optional("sendername", warehouse.sender),
    optional("senderaddr", warehouse.address), optional("senderpost", warehouse.postal),
    optional("sendercity", warehouse.city), optional("senderprovince", warehouse.state),
    optional("sendercountry", warehouse.country), optional("senderemail", warehouse.email),
    optional("sendertel", warehouse.phone),
    optional("weight", str(values.weight) && Number.isFinite(weight) ? (weight / 1000).toFixed(3) : ""),
    optional("goodsnum", items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)),
    optional("taxnumber", values.vatTaxId || order.taxId),
    `<DeclareInvoiceArray>${declarations}</DeclareInvoiceArray>`,
  ].join("");
  // The PDF gives one request example for both addDJCCorder and addYBCorder.
  // CreateOrderService appears only as a response root in that document.
  const body = document("CreateAndPreAlertOrderService", [
    node("authtoken", required(credentials.authToken, "泰嘉 API 验证码")),
    node("clientid", required(credentials.clientId, "泰嘉客户编码")),
    `<CreateAndPreAlertOrderRequestArray><CreateAndPreAlertOrderRequest>${fields}</CreateAndPreAlertOrderRequest></CreateAndPreAlertOrderRequestArray>`,
  ].join(""));
  return { order, preset, warehouse, category, customerNumber, body };
}

export function takesendLabelRequest(credentials, corpBillid, base, paper = "100-100") {
  return document("GeOrdertPrintServiceRequest", [
    node("authtoken", credentials.authToken), node("clientid", credentials.clientId),
    node("corpbillid", corpBillid), node("url", `${new URL(base).origin}/`),
    node("paper", paper), node("content", "1"),
  ].join(""));
}

export function takesendPaperRequest(credentials, channel) {
  return JSON.stringify({ token: credentials.authToken, clientid: credentials.clientId, channelCode: channel });
}

export function parseTakesendPaperOptions(raw) {
  let result;
  try { result = JSON.parse(raw); } catch { throw fail(422, "泰嘉未返回可识别的渠道纸张列表。"); }
  const papers = Array.isArray(result?.pagerList) ? result.pagerList
    .map((row) => ({ code: str(row?.pagerCode), name: str(row?.pagerName) }))
    .filter((row) => /^[\p{L}\p{N} _().*×/-]{1,60}$/u.test(row.code)) : [];
  if (result?.StatusCode === false || !papers.length)
    throw fail(422, "泰嘉未返回可用的渠道纸张编码。");
  return papers;
}
export function parseTakesendPapers(raw) {
  return [...new Set(parseTakesendPaperOptions(raw).map((row) => row.code))];
}

export function takesendTrackingRequest(credentials, corpBillid) {
  return document("GetBillidServiceRequest", [
    node("authtoken", credentials.authToken), node("clientid", credentials.clientId),
    `<GetBillidArray>${node("corpbillid", corpBillid)}</GetBillidArray>`,
  ].join(""));
}

export function takesendDeleteRequest(credentials, corpBillid) {
  return document("DelectOrderBillid", [
    node("authtoken", credentials.authToken), node("clientid", credentials.clientId),
    `<CorpBillidArray>${node("corpbillid", corpBillid)}</CorpBillidArray>`,
  ].join(""));
}

export async function callTakesend(base, action, body, fetcher = fetch, timeout = 20_000) {
  const unknown = action === "addDJCCorder"
    ? "泰嘉请求结果未知，请在泰嘉后台核对业务单号，勿重复提交。"
    : action === "delectCorpBillid"
      ? "泰嘉撤单结果未知；系统状态未改变，请先在泰嘉后台核对公司单号。"
      : "泰嘉接口暂不可用，请稍后重试。";
  let response;
  try {
    response = await fetcher(takesendEndpoint(base, action), {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: new URLSearchParams({ xml: body }).toString(), redirect: "error", signal: AbortSignal.timeout(timeout),
    });
  } catch { throw fail(502, unknown); }
  let raw;
  try {
    if (Number(response.headers.get("content-length") || 0) > 1_000_000) throw new Error();
    raw = await response.text();
    if (raw.length > 1_000_000) throw new Error();
  } catch { throw fail(502, unknown); }
  if (!response.ok)
    throw Object.assign(fail(502, `泰嘉接口 HTTP ${response.status}`), { carrierResponse: raw });
  return raw;
}

function decodeXml(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity) => {
    const known = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    if (entity[0] !== "#") return known[entity.toLowerCase()] ?? match;
    const code = entity[1]?.toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}
function tagValue(source, name) {
  const match = source.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i"));
  return match ? decodeXml(match[1].replace(/^<!\[CDATA\[|\]\]>$/g, "").trim()) : "";
}
function section(source, name) {
  return source.match(new RegExp(`<${name}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${name}>`, "i"))?.[0] || "";
}
const succeeded = (value) => /^(?:true|success|执行成功[！!]?)$/i.test(str(value));

export function parseTakesendCreated(raw, customerNumber) {
  const response = section(raw, "CreateOrderServiceResponse") || raw;
  const item = section(response, "OrderItem") || response;
  const corpBillid = tagValue(item, "corpbillid");
  if (/重复的客户订单号|客户订单号.{0,20}重复/.test(tagValue(response, "Error")))
    throw fail(409, `泰嘉提示客户订单号 ${customerNumber} 已存在。请先在泰嘉后台按该号核对是否已经下单；系统不会自动换号重试，以免重复发货。`);
  if (!succeeded(tagValue(response, "Ack")) || !corpBillid)
    throw fail(502, "泰嘉未确认创建订单，请查看接口原始返回。");
  return { corpBillid: corpBillid.slice(0, 100), tracking: tagValue(item, "billid").slice(0, 100), customerNumber };
}

export function parseTakesendLabel(raw) {
  const block = section(raw, "printlabel") || raw;
  if (!succeeded(tagValue(block, "Ack")) || !tagValue(block, "printurl"))
    throw fail(422, "泰嘉未返回官方面单地址，请查看接口原始返回。");
  return { url: tagValue(block, "printurl"), missing: tagValue(block, "notcorpbillid") };
}

function matchingBillRow(raw, corpBillid) {
  if (!succeeded(tagValue(raw, "Ack"))) throw fail(422, "泰嘉未返回追踪号，请查看接口原始返回。");
  const rows = [...raw.matchAll(/<ReBillidArr(?:\s[^>]*)?>[\s\S]*?<\/ReBillidArr>/gi)];
  const row = rows.map((item) => item[0]).find((item) => tagValue(item, "corpbillid") === corpBillid);
  return row || "";
}
export function parseTakesendTracking(raw, corpBillid) {
  return tagValue(matchingBillRow(raw, corpBillid), "billid");
}

export function parseTakesendDeleted(raw, corpBillid) {
  const block = section(raw, "DelectOrderBillid") || raw;
  const deleted = tagValue(section(block, "DelectTrue"), "corpBillid")
    .split(",").map((value) => value.trim()).filter(Boolean);
  if (!succeeded(tagValue(block, "Ack")) || !deleted.includes(corpBillid))
    throw fail(422, "泰嘉未确认删除这笔订单，请查看接口原始返回。");
  return { corpBillid };
}

// Tskesend-API (2026-07-08) §§2.8, 2.9.1 and 2.9.2. Use the configured production origin only.
export function takesendSync(credentials, fetcher) {
  const base = credentials.apiBaseUrl;
  return {
    async routing(shipment) {
      const id = shipment.live.corpBillid;
      const raw = await callTakesend(base, "getTransBillidByCorpBillid", takesendTrackingRequest(credentials, id), fetcher);
      const row = matchingBillRow(raw, id);
      if (!row) throw fail(422, "泰嘉未返回对应订单。");
      return { tracking: tagValue(row, "billid"), lastMile: tagValue(row, "transbillid") };
    },
    async trace({ tracking }) {
      const xml = document("GeTrackServiceRequest", node("authtoken", credentials.authToken) +
        node("clientid", credentials.clientId) + node("billid", tracking) + node("language", "zh"));
      const raw = await callTakesend(base, "track", xml, fetcher);
      const track = section(raw, "Track");
      if (!succeeded(tagValue(raw, "Ack")) || tagValue(track, "billid") !== tracking)
        throw fail(422, "泰嘉轨迹单号不匹配。");
      const scans = [...raw.matchAll(/<Trackitem(?:\s[^>]*)?>[\s\S]*?<\/Trackitem>/gi)].map(([item]) =>
        ({ time: tagValue(item, "sdate"), location: tagValue(item, "place"), text: tagValue(item, "intro") }));
      return { lastMile: tagValue(track, "transbillid"), scans };
    },
    async bill(shipment) {
      const billid = shipment.tracking || shipment.live.corpBillid;
      const body = JSON.stringify({ clientid: credentials.clientId, token: credentials.authToken, billid });
      const { result } = await postJson("takesend", takesendEndpoint(base, "searchOrderAmt"), body, credentials, fetcher);
      const rows = Array.isArray(result.datas) ? result.datas.filter((row) => row.billid === billid) : [];
      if (result.statusCode !== "success" || rows.length !== 1) throw fail(422, "泰嘉费用单号不匹配。");
      const [row] = rows;
      if (row.statusCode !== "success") {
        if (/未核单/.test(row.message)) return null;
        throw fail(422, "泰嘉费用查询失败。");
      }
      return takesendBill(row);
    },
  };
}
