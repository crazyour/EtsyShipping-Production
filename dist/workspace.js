import { freightAmount, orderProfit, profitInputs, yuan } from "./order-profit.js";
import { currentFreightPeriod, storeFreightReport, storeFreightCsvRows } from "./store-freight.js";
import { sumAmounts, lastMileNumber, numberSyncStage, liveProvider, liveNames, liveName, liveBillName, presetProviderName } from "./live-providers.js";
import {
  WorkspaceStore,
  orderFileIds,
  orderPdfFileIds,
  catalogs,
  ORDER_STATES,
  ORDER_CURRENCIES,
  STOCK_STATES,
  PROXY_PRINT_TYPES,
  TASK_STATES,
  csvEncode,
  csvParse,
  now,
  uid,
  normalizePlatformOrderNumber,
  proxyPrintTypeOf,
} from "./workspace-store.js";
import { LabelCache } from "./label-cache.js";
import { CloudWorkspaceStore } from "./cloud-workspace.js";
import { PdfImportUI, orderItems } from "./pdf-import.js";
import { matchesWorkspaceSearch, matchesShipmentSearch, orderAddress } from "./workspace-search.js";
import { prepareOrderImage, validateOrderImage } from "./order-images.js";

export const pages = {
  dashboard: "经营看板",
  upload: "上传 PDF",
  orders: "全部订单",
  shipping: "待选择物流",
  proxyPrint: "代打单",
  inventory: "库存",
  warehouse: "仓库任务",
  returns: "订单利润",
  tracking: "物流状态",
  master: "业务设置",
  logistics: "物流账号",
  labels: "面单设置",
  settings: "连接与安全",
};
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const customsDeclarationDetails = (declaration = {}, vatTaxId = "") => [
  ["VAT / 税号", vatTaxId],
  ["报关品类", declaration.name],
  ["英文申报名", declaration.englishName],
  ["海关编码", declaration.hsCode],
  ["材质", declaration.material],
  ["用途", declaration.usage],
  ["申报金额", declaration.value === undefined || declaration.value === "" ? "" : `${declaration.value} ${declaration.currency || ""}`.trim()],
  ["制造商识别码", declaration.manufacturerId],
  ["欧盟 M-PID", declaration.euMPid],
  ["欧盟 NS-PID", declaration.euNsPid],
  ["欧盟 S-PID", declaration.euSPid],
].filter(([, value]) => String(value ?? "").trim());
const customsDeclarationGrid = (declaration, vatTaxId = "") => {
  const details = customsDeclarationDetails(declaration, vatTaxId);
  return details.length
    ? `<dl class="detail-grid customs-declaration-grid">${details.map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>`
    : '<p class="muted">尚未选择报关品类。</p>';
};
const date = (v) =>
  v
    ? new Date(v).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "—";
const tag = (v) =>
  `<span class="tag ${/异常|取消|失败|停用/.test(v) ? "bad" : /完成|签收|发货|启用|回填$/.test(v) && !v.startsWith("待") ? "good" : "warn"}">${esc(v || "未设置")}</span>`;
const stockTag = (value) =>
  `<span class="tag ${value === "有货" ? "good" : "bad"}">${esc(value || "有货")}</span>`;
const proxyPrintTypeTag = (value) =>
  `<span class="tag proxy-type-tag">${esc(value || "非库存货")}</span>`;
const variationFieldLabels = [
  "Primary Color", "Primary Colour", "Secondary Color", "Secondary Colour",
  "Color", "Colour", "Couleur", "颜色选择", "颜色",
  "Size", "Dimensions", "Dimension", "Diameter", "Width", "Height", "Length",
  "Taille", "尺寸", "大小", "直径", "宽度", "高度", "长度",
  "Material", "Style", "Finish", "材质", "样式", "表面处理",
];
const regexEscape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const itemVariationValue = (variation, labels) => {
  const source = String(variation || "").trim();
  if (!source) return "未提供";
  const requested = [...labels].sort((a, b) => b.length - a.length).map(regexEscape).join("|");
  const known = [...new Set([...variationFieldLabels, ...labels])]
    .sort((a, b) => b.length - a.length).map(regexEscape).join("|");
  const pattern = new RegExp(
    `(?:^|[\\s;,，；|/])(?:${requested})(?:\\s*[:：-]\\s*|\\s+)(.+?)(?=(?:\\r?\\n|[;；|])|(?:\\s+|\\s*[/·•]\\s*)(?:${known})(?=\\s*[:：-]|\\s)|$)`,
    "i",
  );
  const value = source.match(pattern)?.[1]?.trim();
  return value || "未提供";
};
const btn = (label, action, id = "", primary = false) =>
  `<button type="button" class="action-button${primary ? " primary" : ""}" data-action="${action}" data-id="${esc(id)}">${esc(label)}</button>`;
const regions = typeof Intl.DisplayNames === "function"
  ? new Intl.DisplayNames(["zh-CN"], { type: "region", fallback: "none" }) : null;
function destination(order) {
  const code = String(order.country || "").trim().toUpperCase();
  const name = (/^[A-Z]{2}$/.test(code) && regions?.of(code)) || order.countryName;
  return name && code && name !== code ? `${name}（${code}）` : name || code || "未填写国家";
}
export function taskDispatchOutcome(task) {
  return task.status === "已交运" ? "发货成功" : task.status !== "已取消" && task.dispatchFailure ? "发货失败" : "";
}
export function shippingAddress(order) {
  const recipient = [order.recipient, order.company, order.phone].filter(Boolean).join(" · ");
  const street = [order.address, order.address2, order.district, order.city, order.state, order.postal].filter(Boolean).join(", ");
  return `<section class="shipping-destination" aria-label="收货地址">
    <div><small>目的国家 / 地区</small><strong>${esc(destination(order))}</strong></div>
    <div><b>${esc(recipient || "未填写收件人")}</b><div>收货地址　${esc(street || "未填写地址")}</div></div>
    <div id="destinationWarning" role="alert" hidden></div>
  </section>`;
}
export function destinationWarning(order, preset) {
  if (!preset || !order.country) return "";
  const countries = String(preset.countries || "").toUpperCase().split(/[,，\s]+/).filter(Boolean);
  // Only suggest a check for named routes. Do not infer coverage from the carrier's hub.
  if (!countries.length && liveProvider(presetProviderName(preset)) === "takesend") {
    if (/^(USEX6|USEX18|US_E_V|US_PCN18|USAIRDHL6|USAIRDHL5)$/.test(preset.channel)) countries.push("US");
    if (preset.channel === "UK_V") countries.push("GB");
  }
  return countries.length && !countries.includes(order.country.toUpperCase())
    ? `收件地为${destination(order)}，与所选方案的目的地（${countries.join("、")}）不符，请核对物流产品。` : "";
}
function billLabel(s) {
  const sync = s.carrierSync;
  if (sync?.bill) return `${sync.bill.currency} ${freightAmount(sync.bill)}`;
  if (s.live?.provider === "jiehang") return "暂不支持查费";
  if (sync?.issues?.includes("费用查询失败")) return "费用查询失败";
  return sync?.checkedAt ? "待核单" : "未同步";
}
function syncButton(s, action = "sync-shipment") {
  return s.live && s.status !== "已取消"
    ? btn(s.live.provider === "jiehang" ? "同步物流" : "同步物流与费用", action, s.id, true) : "";
}
function carrierTimeline(scans) {
  return scans?.length ? `<ol class="timeline">${scans.map((scan) => `<li><strong>${esc(scan.text)}</strong><span>${esc([scan.time, scan.location].filter(Boolean).join(" · "))}</span></li>`).join("")}</ol>` : "";
}
function carrierDetails(s) {
  const { bill, checkedAt, carrier, issues, scans, chargeGrams } = s.carrierSync || {};
  const details = bill?.items?.map((item) => `${item.name} ${item.amount}`).join(" · ");
  return `<section class="carrier-reconciliation"><h3>物流商回传</h3>
    <dl class="detail-grid">
      <dt>国外尾程单号</dt><dd><strong class="last-mile">${esc(lastMileNumber(s) || "暂未返回")}</strong></dd>
      <dt>尾程服务商</dt><dd>${esc(carrier || "暂未返回")}</dd>
      <dt>预计运费</dt><dd>${s.fee ? "CNY " + esc(s.fee) : "未填写"}</dd>
      <dt>运费</dt><dd><strong>${esc(billLabel(s))}</strong>${bill ? `<small>获取于 ${date(bill.checkedAt)}</small>` : ""}</dd>
      ${details ? `<dt>费用明细</dt><dd>${esc(details)}</dd>` : ""}
      ${bill ? `<dt>费用合计</dt><dd>${esc(bill.currency)} ${esc(bill.total)}</dd>` : ""}
      <dt>结算重</dt><dd>${bill?.settlementKg ? `${esc(bill.settlementKg)} kg` : chargeGrams ? `${esc(chargeGrams)} g` : "未返回"}</dd>
      <dt>实重</dt><dd>承运商未返回</dd><dt>材积重</dt><dd>承运商未返回</dd>
      ${s.live.fourpxTracking ? `<dt>4PX 跟踪号</dt><dd>${esc(s.live.fourpxTracking)}</dd>` : ""}
    </dl>
    <small>${checkedAt ? "上次查询 " + date(checkedAt) : "尚未同步轨迹与费用"}${issues?.length ? " · " + esc(issues.join("，")) : ""}</small>
    ${carrierTimeline(scans) || '<p class="muted">暂无承运商轨迹</p>'}
  </section>`;
}
export function freightSummary(shipments) {
  const totals = new Map();
  let active = 0, billed = 0, retained = 0;
  for (const s of shipments) {
    if (!s.live || s.status === "已取消") continue;
    active++;
    const bill = s.carrierSync?.bill;
    if (!bill || !/^-?\d{1,11}(?:\.\d{1,6})?$/.test(freightAmount(bill))) continue;
    billed++;
    if (bill.checkedAt !== s.carrierSync.checkedAt) retained++;
    if (!totals.has(bill.currency)) totals.set(bill.currency, []);
    totals.get(bill.currency).push(String(freightAmount(bill)));
  }
  if (!active) return "";
  const amounts = [...totals].map(([code, values]) => `<strong>${esc(code)} ${sumAmounts(values)}</strong>`).join("　");
  return `<div class="freight-totals">当前筛选 · 正式单 ${active} 笔　已获取账单 ${billed} 笔${retained ? `（含 ${retained} 笔上次账单）` : ""}${amounts ? "　运费合计 " + amounts : ""}</div>`;
}
export function freightRows(shipments, orders) {
  const byId = new Map(orders.map((o) => [o.id, o]));
  return shipments.filter((s) => s.live && s.status !== "已取消").map((s) => {
    const order = byId.get(s.orderId);
    const sync = s.carrierSync || {}, bill = sync.bill;
    return { 店铺: order?.store, 平台订单号: order?.externalId, 业务单号: order?.number, 国家: order?.country,
      物流商: s.provider, 渠道: s.channel, 公司或委托单号: s.live.corpBillid, 物流单号: s.tracking,
      "4PX跟踪号": s.live.fourpxTracking, 尾程服务商: sync.carrier, 尾程或转单号: lastMileNumber(s),
      预计运费CNY: s.fee || "", 账单币种: bill?.currency, 运费: freightAmount(bill), 其他费用: bill?.extra,
      费用合计: bill?.total, 结算重kg: bill?.settlementKg || (sync.chargeGrams ? String(sync.chargeGrams / 1000) : ""),
      费用明细: bill?.items?.map((i) => i.name + " " + i.amount).join(" / "),
      账单获取时间: bill?.checkedAt, 查费状态: bill ? (bill.checkedAt === sync.checkedAt ? "已返回" : "沿用上次账单") : billLabel(s),
      最近轨迹: sync.scans?.[0]?.text, 轨迹时间: sync.scans?.[0]?.time, 上次查询: sync.checkedAt };
  });
}
function liveSummary(shipment, presets = [], orderCard = false) {
  if (!shipment?.live) return "";
  const name = shipment.presetName || presets.find((p) => p.id === shipment.presetId && p.channel === shipment.channel)?.name;
  const route = [...new Set([shipment.provider || liveName(shipment), name, shipment.channel].filter(Boolean))].join(" · ");
  const lastMile = lastMileNumber(shipment);
  const tail = lastMile
    ? `<strong class="last-mile">${esc(lastMile)}</strong> ${esc(shipment.carrierSync.carrier)}${orderCard ? btn("复制尾程单号", "copy-last-mile", shipment.id) : ""}`
    : '<span class="muted">等待物流商返回</span>';
  return `<div class="carrier-summary"><div>${esc(route)}</div>
    <div class="carrier-identifiers"><span>${liveBillName(shipment)}：<strong>${esc(shipment.live.corpBillid)}</strong></span>
    <span>物流单号：${shipment.tracking ? `<strong>${esc(shipment.tracking)}</strong>` : "承运商暂未返回"}</span></div>
    ${orderCard || lastMile ? `<div class="carrier-tail">国外尾程单号：${tail}${orderCard ? '<small class="number-check" role="status" hidden>正在同步单号…</small>' : ""}</div>` : ""}
    ${shipment.carrierSync?.bill ? `<div>运费：${esc(billLabel(shipment))}</div>` : ""}
    </div>`;
}
export function selectedLabelSize(shipment, choices) {
  return choices?.get(shipment.id) || (shipment.live?.provider === "takesend" ? "100-100"
    : shipment.labelSettings?.paper === "100×100mm" ? "100-100" : "100-150");
}
export function takesendShortOnlyPaperError(raw) {
  const response = String(raw || "");
  return /只支持[\s\S]*?(?:LABEL\(\s*100\s*[*×x]\s*100\s*\)|100-100)/i.test(response) &&
    !/(?:LABEL\(\s*100\s*[*×x]\s*150\s*\)|100-150)/i.test(response);
}
function officialPrintButton(shipment, choices, primary = false, actualPapers = []) {
  const picker = shipment.live?.provider === "takesend"
    ? `<label class="label-size-picker">面单模板<select data-label-size="${esc(shipment.id)}" aria-label="面单模板 ${esc(shipment.live.corpBillid)}">
      ${options([["100-100", "10×10 cm（短版）"], ["100-150", "10×15 cm（长版，需渠道支持）"], ...actualPapers.map((row) => [`code:${row.code}`, `泰嘉：${row.name || "未命名"}（${row.code}）`])], selectedLabelSize(shipment, choices))}</select></label>${btn("查看可用模板", "load-takesend-papers", shipment.id)}` : "";
  return picker + btn(`打印${liveName(shipment)}面单`, "print-official", shipment.id, primary);
}
const deleteOrderButton = (order) => `<button type="button" class="action-button danger" data-action="delete-order" data-id="${esc(order.id)}" aria-label="删除订单 ${esc(order.externalId || order.number)}">删除订单</button>`;
const deleteInventoryButton = (row) => `<button type="button" class="action-button danger" data-action="delete-inventory" data-id="${esc(row.id)}" aria-label="删除库存 ${esc(row.sku)}">删除</button>`;
const deleteCraftCategoryButton = (row) => `<button type="button" class="action-button danger" data-action="delete-craft-category" data-id="${esc(row.id)}" aria-label="删除工艺项目分类 ${esc(row.name)}">删除</button>`;
export const pickingOrderHeader = (order) => {
  const orderNumber = String(order?.externalId || order?.number || "未填写");
  return `<header class="picking-order-header"><div><span>订单号</span><strong>${esc(orderNumber)}</strong></div>${order?.number && order.number !== orderNumber ? `<small>业务单号：${esc(order.number)}</small>` : ""}</header>`;
};
export const pickingProducts = (order) =>
  `<section class="picking-products" aria-label="拣货商品与信息">${orderItems(order)
    .filter((item) => item.imageFileId)
    .slice(0, 2)
    .map((item) => `<article class="picking-product"><img class="picking-image" data-image-file="${esc(item.imageFileId)}" alt="${esc(item.title)}的商品图"><div class="picking-details"><h3>${esc(item.title || "未命名商品")}</h3><dl><div><dt>数量</dt><dd>${esc(item.quantity || 0)}</dd></div><div><dt>SKU</dt><dd>${esc(item.sku || item.platformSku || "未填写")}</dd></div><div><dt>规格 / 尺寸</dt><dd class="item-specification">${esc(item.variation?.trim() ? item.variation : "未提供")}</dd></div><div><dt>定制内容</dt><dd class="item-customization">${esc(item.customization?.trim() ? item.customization : "未填写")}</dd></div></dl></div></article>`)
    .join("")}</section>`;
const empty = (
  message = "没有符合条件的记录",
  detail = "调整筛选条件，或使用上方按钮创建记录。",
) =>
  `<div class="empty-state"><strong>${esc(message)}</strong><p>${esc(detail)}</p></div>`;
const table = (heads, rows) =>
  rows.length
    ? `<div class="table-scroll" tabindex="0" aria-label="数据表格，可横向滚动"><table><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`
    : empty();
const field = (key, label, type = "text", opts = {}) => ({
  key,
  label,
  type,
  ...opts,
});
const options = (list, value) =>
  list
    .map((x) => {
      const [v, t] = Array.isArray(x) ? x : [x, x];
      return `<option value="${esc(v)}" ${String(value) === String(v) ? "selected" : ""}>${esc(t)}</option>`;
    })
    .join("");
function fields(definitions, values = {}) {
  return `<div class="form-grid">${definitions.map((f) => `<div class="form-field ${f.type === "textarea" ? "span-2" : ""}"><label for="field-${f.key}">${esc(f.label)}${f.required ? ' <span aria-hidden="true">*</span>' : ""}</label>${f.type === "select" ? `<select id="field-${f.key}" name="${f.key}" ${f.required ? "required" : ""}>${options(f.options, values[f.key])}</select>` : f.type === "textarea" ? `<textarea id="field-${f.key}" name="${f.key}" rows="3" ${f.required ? "required" : ""} maxlength="${f.maxLength ?? 4000}">${esc(values[f.key])}</textarea>` : `<input id="field-${f.key}" name="${f.key}" type="${f.type}" value="${esc(values[f.key])}" ${f.required ? "required" : ""} ${f.min !== undefined ? `min="${f.min}"` : ""} ${f.type === "number" ? 'step="any"' : ""} maxlength="500">`}</div>`).join("")}</div>`;
}
const logisticsDefaults = [
  { id: "yuntu", name: "云途物流", loginUrl: "https://passport.yunexpress.cn/", docsUrl: "https://yunexpress-fileupload.oss-cn-shenzhen.aliyuncs.com/%E4%BA%91%E9%80%94%E7%89%A9%E6%B5%81API%E6%8E%A5%E5%8F%A3%E5%BC%80%E5%8F%91%E8%A7%84%E8%8C%83OMS20230706.pdf", guide: "客户编号与 ApiSecret 由业务部门开通。传统 OMS API 地址为 http://oms.api.yunexpress.com；该接口使用明文 HTTP，真实调用前须通过安全代理或专线保护凭证。", fields: [["customerNumber", "客户编号", true, false], ["apiSecret", "ApiSecret", true, true], ["apiBaseUrl", "传统 OMS API 地址", false, false]] },
  { id: "yanwen", name: "燕文物流", loginUrl: "https://dispatch.yanwentech.com/", docsUrl: "https://opendocs.yw56.com.cn/webfile/6993833547773513728/", guide: "客户中心 → 账号管理 → 制单账号管理，查看客户号和 apiToken。", fields: [["customerId", "客户号（user_id）", true, false], ["apiToken", "apiToken", true, true], ["apiBaseUrl", "正式 API 地址", false, false]] },
  { id: "fourpx", name: "递四方 4PX", loginUrl: "https://open.asia.4px.com/login", docsUrl: "https://open.4px.com/v2/doc/detail?ids=53,57,96", guide: "在递四方开放平台的「我的 APP」获取 AppKey 和 AppSecret。第三方应用还需 Access Token。保存后可查询产品，正式下单会创建直发委托单。", fields: [["appKey", "AppKey", true, false], ["appSecret", "AppSecret", true, true], ["accessToken", "Access Token（商户直连可留空）", false, true], ["apiBaseUrl", "正式 API 地址", false, false]] },
  { id: "cainiao", name: "菜鸟国际快递", loginUrl: "https://gpn.cainiao.com/home", docsUrl: "https://gpn.cainiao.com/helpdetail?slug=kxgdowiavqfh1qst", guide: "确认企业账号后新建自研应用，取得 AppKey、签名 appSecret、资源 Code；账号 ID 在个人中心查看。", fields: [["appKey", "AppKey", true, false], ["appSecret", "签名 appSecret", true, true], ["resourceCode", "资源 Code", true, false], ["accountId", "菜鸟账号 ID", true, false], ["apiBaseUrl", "正式 API 地址", false, false]] },
  { id: "sfInternational", name: "顺丰国际", loginUrl: "https://open.sf-express.com/", docsUrl: "https://open.sf-express.com/Api/ApiDetails?level3=852", guide: "丰桥开放平台创建应用后取得顾客编码和生产校验码，关联 COM_RECE_IUOP_* 国际件 API；国际件客户编码在 IUOP 商家后台申请。", fields: [["partnerId", "顾客编码（partnerID）", true, false], ["checkWord", "生产校验码（checkWord）", true, true], ["customerCode", "国际件客户编码（customerCode）", true, false], ["monthlyCard", "运费月结卡号（走月结时填）", false, true], ["apiBaseUrl", "正式 API 地址", false, false]] },
  { id: "takesend", name: "泰嘉物流", loginUrl: "https://k5.takesend.com/", docsUrl: "https://www.takesend.com/API/", guide: "按泰嘉 2026-07-08 文档调用 WebCOrder 的 XML 下单与面单接口。用户点击正式下单会发送真实订单；请先与泰嘉确认此文档适用于当前电商小包账号，并核对渠道及打印纸张。", fields: [["clientId", "客户编码（clientid）", true, false], ["authToken", "API 验证码（authtoken/token）", true, true], ["apiBaseUrl", "正式 API 地址（WebCOrder）", false, false]] },
  { id: "zheyu", name: "上海哲誉", loginUrl: "", docsUrl: "", guide: "尚未收到上海哲誉的专属 API 凭证和官方文档；已确认现有客户编码和验证码属于泰嘉，不得用于哲誉。", fields: [["customerCode", "客户编码", true, false], ["verificationCode", "API 验证码", true, true], ["apiBaseUrl", "HTTPS 正式 API 地址", true, false]] },
  { id: "jiehang", name: "杰航国际", loginUrl: "https://xt.jiehang.net/new_index.jsp", docsUrl: "https://api.kingtrans.net/", guide: "登录杰航 K5，在管理中心的 API 申请页获取 Clientid 和 Token。保存后可查询渠道并添加快件方案。正式下单会创建真实快件订单。", fields: [["clientId", "ClientId", true, false], ["token", "Token", true, true], ["apiBaseUrl", "正式 API 地址", false, false]] },
].map((provider) => ({ ...provider, configured: false, updatedAt: "", fields: provider.fields.map(([key, label, required, secret]) => ({ key, label, required, secret, configured: false, hint: "" })) }));

function logisticsFields(provider) {
  return `<div class="form-grid">${provider.fields.map((field) => {
    const configured = field.configured ? "已保存；留空则保持不变" : "";
    return `<div class="form-field"><label for="logistics-${esc(field.key)}">${esc(field.label)}${field.required ? ' <span aria-hidden="true">*</span>' : ""}</label><input id="logistics-${esc(field.key)}" name="${esc(field.key)}" type="${field.secret ? "password" : "text"}" autocomplete="off" placeholder="${esc(configured)}" ${field.required && !field.configured ? "required" : ""} maxlength="1000"><small class="field-help">${field.secret ? "密钥保存后不再回显。" : field.hint ? `当前：${esc(field.hint)}` : ""}</small></div>`;
  }).join("")}</div>`;
}
function download(name, content, type = "text/plain;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export class WorkspaceUI {
  constructor({ root, actor, toast, request, meta, mode = "demo", apiAdmin = false, apiAdminNotice = "" }) {
    this.apiAdmin = apiAdmin;
    this.apiAdminNotice = apiAdminNotice;
    this.pdf = new PdfImportUI(this);
    this.imageUrls = [];
    this.root = root;
    this.actor = actor;
    this.toast = toast;
    this.request = request;
    this.meta = meta;
    this.mode = mode;
    this.store = apiAdmin ? new CloudWorkspaceStore(request, actor) : new WorkspaceStore(localStorage, actor);
    this.ready = !apiAdmin;
    this.active = true;
    this.page = "dashboard";
    this.tab = "stores";
    this.selection = "";
    this.query = "";
    this.filter = "";
    this.storeFilter = "";
    this.freightStoreName = "";
    this.freightPeriodMode = "month";
    this.freightPeriodMonth = currentFreightPeriod("month");
    this.freightPeriodWeek = currentFreightPeriod("week");
    this.countryFilter = "";
    this.craftFilter = "";
    this.proxyStockFilter = "";
    this.compactProxy = false;
    this.pageNumber = 1;
    this.selected = new Set();
    this.logisticsProviders = logisticsDefaults;
    this.logisticsLoading = false;
    this.logisticsLoaded = false;
    this.logisticsError = "";
    this.clickHandler = (e) => {
      const image = this.viewableImage(e.target);
      if (image) {
        this.openImageViewer(image).catch((err) => this.toast(err.message));
        return;
      }
      const control = e.target.closest("[data-action]");
      if (control)
        this.action(control.dataset.action, control.dataset.id, control).catch(
          (err) => this.toast(err.message),
        );
    };
    this.root.addEventListener("click", this.clickHandler);
    this.root.addEventListener("dblclick", (e) => {
      if (e.target.closest("button, input, select, a")) return;
      const row = e.target.closest("[data-order]");
      if (row && (this.page !== "proxyPrint" ||
          this.data.orders.find((order) => order.id === row.dataset.order)?.proxyPrintStatus !== "缺货"))
        this.orderDetail(row.dataset.order);
    });
    this.root.addEventListener("change", (e) => this.change(e));
    this.root.addEventListener("input", (e) => {
      if (e.target.id === "workspaceSearch") {
        const start = e.target.selectionStart;
        this.query = e.target.value;
        this.pageNumber = 1;
        this.render();
        const input = this.root.querySelector("#workspaceSearch");
        input.focus();
        input.setSelectionRange(start, start);
      }
      if (e.target.id === "freightStoreName") {
        const start = e.target.selectionStart;
        this.freightStoreName = e.target.value;
        this.render();
        const input = this.root.querySelector("#freightStoreName");
        input?.focus({ preventScroll: true });
        input?.setSelectionRange(start, start);
      }
    });
    this.dialog = document.querySelector("#workDialog");
    this.dialog.addEventListener("change", (e) => {
      if (e.target.matches("[data-label-size]")) this.change(e);
    });
    this.dialog.addEventListener("click", (e) => {
      const image = this.viewableImage(e.target);
      if (image) this.openImageViewer(image).catch((err) => this.toast(err.message));
      else if (e.target.closest("[data-close]")) this.dialog.close();
      else {
        const control = e.target.closest('[data-action="print-official"], [data-action="load-takesend-papers"]');
        if (control) this.action(control.dataset.action, control.dataset.id, control)
          .catch((err) => this.toast(err.message));
      }
    });
    this.imageKeyHandler = (e) => {
      if (!["Enter", " "].includes(e.key)) return;
      const image = this.viewableImage(e.target);
      if (!image) return;
      e.preventDefault();
      this.openImageViewer(image).catch((err) => this.toast(err.message));
    };
    this.root.addEventListener("keydown", this.imageKeyHandler);
    this.dialog.addEventListener("keydown", this.imageKeyHandler);
    this.dialog.addEventListener("close", () => {
      if (this.dialog.open) return;
      this.releaseImages(this.dialog);
      this.dialog.replaceChildren();
      this.modalCleanup?.();
      this.modalCleanup = null;
      this.lastFocus?.focus?.();
    });
    this.imageDialog = document.querySelector("#imageViewerDialog");
    this.imageDialog.addEventListener("click", (e) => {
      if (e.target === this.imageDialog || e.target.closest("[data-image-close]"))
        this.imageDialog.close();
    });
    this.imageDialog.addEventListener("close", () => {
      this.imageViewerCleanup?.();
      this.imageViewerCleanup = null;
      this.imageDialog.replaceChildren();
      this.imageViewerReturnFocus?.focus?.();
      this.imageViewerReturnFocus = null;
    });
    this.dropHandler = (e) => {
      if (this.page !== "upload" || !e.dataTransfer?.files.length) return;
      e.preventDefault();
      this.pdf.addFiles([...e.dataTransfer.files]).catch((err) =>
        { this.pdf.error = err.message; this.render(); },
      );
    };
    this.root.addEventListener("dragover", (e) => {
      if (this.page === "upload") e.preventDefault();
    });
    this.root.addEventListener("drop", this.dropHandler);
  }
  async connect() {
    this.stopSync();
    const generation = this.generation;
    this.active = true;
    this.ready = false;
    this.loadError = "";
    this.syncError = "";
    this.numberChecks = new Map();
    this.checkingShipmentId = "";
    this.migrationNotice = "";
    this.migrationError = false;
    this.store = this.apiAdmin ? new CloudWorkspaceStore(this.request, this.actor) : new WorkspaceStore(localStorage, this.actor);
    this.render();
    try {
      if (this.store.cloud) {
        await this.store.refresh();
        if (generation !== this.generation) return;
        await this.migrateBrowser();
      }
      await this.purgeStoredOrderPdfs();
      if (generation !== this.generation) return;
      this.ready = true;
      this.render();
      this.autoRefreshProxyInventory();
      this.autoSyncNumbers();
      if (this.store.cloud) this.syncTimer = setInterval(() => {
        if (!document.hidden && !this.dialog.open && !this.store.busy) this.refreshShared().then(() => this.autoSyncNumbers()).catch(() => {});
      }, 30000);
    } catch (e) {
      if (generation !== this.generation) return;
      this.loadError = e.message;
      this.render();
    }
  }
  stopSync() {
    clearInterval(this.syncTimer);
    clearTimeout(this.cardSyncTimer);
    this.generation = (this.generation || 0) + 1;
    this.active = false;
    this.labelCache?.clear();
    this.labelWorker?.destroy();
    this.labelWorker = null;
  }
  async migrateBrowser() {
    try {
      this.migrationNotice = await this.store.migrateBrowser(localStorage, (id) => this.localFileDb("get", id));
      this.migrationError = false;
    } catch (e) {
      this.migrationNotice = `旧浏览器订单暂未迁入：${e.message} 本地原数据仍然保留，可稍后重试。`;
      this.migrationError = true;
    }
  }
  async purgeStoredOrderPdfs() {
    const existing = [...new Set(this.data.orders.flatMap(orderPdfFileIds))];
    if (!existing.length) return;
    const result = await this.store.purgeOrderPdfs();
    if (!this.store.cloud)
      await Promise.allSettled(result.unusedFileIds.map((fileId) => this.localFileDb("delete", fileId)));
    const message = `已清理 ${result.orders} 笔订单保存的原 PDF。`;
    this.migrationNotice = this.migrationNotice ? `${this.migrationNotice} ${message}` : message;
  }
  markNumberCheck(shipmentId, busy) {
    const id = CSS.escape(shipmentId);
    const row = this.root.querySelector(`[data-return-shipment="${id}"], [data-card-shipment="${id}"]`);
    if (!row) return;
    row.querySelector(".number-check").hidden = !busy;
    for (const button of row.querySelectorAll('[data-return-shipment] button, [data-action="copy-last-mile"]')) button.disabled = busy;
  }
  async autoSyncNumbers() {
    const generation = this.generation;
    const canSync = () => this.active && this.ready && this.store.cloud && generation === this.generation &&
      ["orders", "returns", "tracking"].includes(this.page) && !document.hidden && !this.dialog.open && !this.store.busy;
    if (!canSync() || this.syncingNumbers === generation) return;
    this.syncingNumbers = generation;
    try {
      const tasks = new Map(this.data.returns.map((r) => [r.shipmentId, r]));
      const onCards = this.page === "orders";
      const pending = this.data.shipments.filter((s) => {
        const stage = numberSyncStage(s, tasks.get(s.id));
        return onCards ? stage && this.root.querySelector(`[data-card-shipment="${CSS.escape(s.id)}"]`) : stage === "returns";
      }).sort((a, b) => Boolean(lastMileNumber(a)) - Boolean(lastMileNumber(b)));
      for (const s of pending) {
        if (!canSync() || onCards !== (this.page === "orders")) break;
        if (onCards && !this.root.querySelector(`[data-card-shipment="${CSS.escape(s.id)}"]`)) continue;
        const key = numberSyncStage(s, tasks.get(s.id)) + ":" + s.id;
        if (this.numberChecks.get(key) > Date.now()) continue;
        this.numberChecks.set(key, Date.now() + 300000);
        this.checkingShipmentId = s.id;
        this.markNumberCheck(s.id, true);
        try {
          await this.request("/api/live-shipment", {
            method: "POST", body: JSON.stringify({ action: "syncReturnNumbers", shipmentId: s.id }),
          });
          // Another tab may already have saved the numbers, even when this request was throttled.
          if (canSync()) await this.refreshShared();
          else if (generation === this.generation) this.numberChecks.delete(key);
        } catch {
          if (canSync()) this.toast(`${s.live.corpBillid} 自动同步失败，稍后重试或手动同步`);
        } finally {
          if (generation === this.generation) {
            this.checkingShipmentId = "";
            this.markNumberCheck(s.id, false);
          }
        }
      }
    } finally {
      if (this.syncingNumbers === generation) this.syncingNumbers = null;
    }
  }
  async refreshShared() {
    if (!this.active) return;
    if (!this.ready) return this.connect();
    if (this.dialog.open) throw new Error("请先关闭当前表单，再刷新并核对最新订单。");
    const generation = this.generation;
    const previousOrders = this.data.orders;
    try {
      const changed = await this.store.refresh();
      if (generation !== this.generation) return;
      if (changed) {
        const remaining = new Set(this.data.orders.map((o) => o.id));
        const files = new Set(this.data.orders.flatMap(orderFileIds));
        for (const order of previousOrders) if (!remaining.has(order.id))
          this.pdf.forgetOrder(order, orderFileIds(order).filter((id) => !files.has(id)));
      }
      const hadError = this.syncError;
      this.syncError = "";
      if (changed || hadError) {
        this.renderKeepingSearch();
        this.autoRefreshProxyInventory();
      }
    } catch (e) {
      if (generation !== this.generation) return;
      this.syncError = e.message;
      this.render();
      throw e;
    }
  }
  destroy() {
    this.stopSync();
    this.root.removeEventListener("click", this.clickHandler);
    this.root.removeEventListener("keydown", this.imageKeyHandler);
    this.dialog.removeEventListener("keydown", this.imageKeyHandler);
    if (this.imageDialog.open) this.imageDialog.close();
    this.imageUrls.forEach(URL.revokeObjectURL);
    this.pdf.reset();
  }
  get data() {
    return this.store.data;
  }
  heading(title, actions = "") {
    return `<header class="page-heading"><h1>${esc(title)}</h1><div class="page-actions">${actions}</div></header>`;
  }
  panel(title, body, actions = "") {
    return `<section class="section"><div class="section-head"><h2>${esc(title)}</h2><div class="page-actions">${actions}</div></div>${body}</section>`;
  }
  toolbar(extra = "", placeholder = "输入编号、名称或关键词") {
    return `<div class="toolbar"><label class="search-box" for="workspaceSearch"><span>搜索</span><input id="workspaceSearch" value="${esc(this.query)}" placeholder="${esc(placeholder)}"></label>${extra}</div>`;
  }
  matches(row) {
    if (matchesWorkspaceSearch(row, this.query)) return true;
    if (!row.proxyPrintShipmentId) return false;
    const shipment = this.data.shipments.find((s) => s.id === row.proxyPrintShipmentId &&
      s.orderId === row.id && s.status !== "已取消");
    return Boolean(shipment && matchesWorkspaceSearch({
      tracking: shipment.tracking, corpBillid: shipment.live?.corpBillid, lastMile: shipment.carrierSync?.lastMile,
      fourpxTracking: shipment.live?.fourpxTracking,
      channel: shipment.channel, presetName: shipment.presetName,
    }, this.query));
  }
  renderKeepingSearch() {
    const search = document.activeElement?.id === "workspaceSearch" ? document.activeElement : null;
    this.render();
    if (search) {
      const next = this.root.querySelector("#workspaceSearch");
      next?.focus({ preventScroll: true });
      next?.setSelectionRange(search.selectionStart, search.selectionEnd);
    }
  }
  navigate(page) {
    this.returnHistory = false;
    if (page === "returns") this.loadReferenceRates();
    this.page = page;
    this.warehouseOutcome = "";
    this.query = "";
    this.filter = "";
    this.storeFilter = "";
    this.countryFilter = "";
    this.craftFilter = "";
    this.proxyStockFilter = "";
    this.selection = "";
    this.pageNumber = 1;
    this.selected.clear();
    this.render();
    this.autoRefreshProxyInventory();
    this.autoSyncNumbers();
    if (page === "logistics" && this.apiAdmin && !this.logisticsLoaded && !this.logisticsLoading)
      this.loadLogisticsProviders();
  }
  async autoRefreshProxyInventory() {
    if (!this.active || !this.ready || this.page !== "proxyPrint" || this.recheckingProxy ||
        this.store.busy || this.dialog.open) return;
    const hasLegacyInventoryOrder = this.data.orders.some((order) =>
      !order.archived && order.proxyPrintStatus === "缺货" && !order.proxyStockManual &&
      order.proxyStockMode === "manual" && proxyPrintTypeOf(this.data, order) === "库存货");
    if (!hasLegacyInventoryOrder) return;
    const generation = this.generation;
    this.recheckingProxy = true;
    try {
      const result = await this.store.refreshProxyPrint();
      if (generation !== this.generation) return;
      this.render();
      if (result.moved) this.toast(`${result.moved} 笔订单已按库存转为有货`);
    } catch (error) {
      if (generation === this.generation) this.toast(`库存自动核对失败：${error.message}`);
    } finally {
      this.recheckingProxy = false;
    }
  }
  render() {
    if (!this.active) return;
    if (!this.ready) {
      this.root.innerHTML = `<div class="empty-state"><h2>${this.loadError ? "共享订单加载失败" : "正在加载共享订单"}</h2><p>${esc(this.loadError || "正在连接云端，并检查本浏览器是否有旧订单需要迁入…")}</p>${this.loadError ? btn("重新连接", "retry-cloud") : ""}</div>`;
      document.querySelector("#recordStatus").textContent = this.loadError ? "尚未连接共享工作区" : "正在同步…";
      return;
    }
    const renderers = {
      dashboard: () => this.dashboard(),
      upload: () => this.upload(),
      orders: () => this.orders(),
      shipping: () => this.shipping(),
      proxyPrint: () => this.proxyPrint(),
      inventory: () => this.inventoryPage(),
      warehouse: () => this.warehouse(),
      returns: () => this.returnHistory ? this.returns() : this.profits(),
      tracking: () => this.tracking(),
      master: () => this.catalogPage(),
      logistics: () => this.logisticsPage(),
      labels: () => this.labelSettingsPage(),
      settings: () => this.settings(),
    };
    this.releaseImages(this.root);
    this.root.innerHTML = `${this.syncError ? `<p class="notice" role="alert">云端同步中断：${esc(this.syncError)} 当前显示的是上次读取的数据。</p>` : ""}${this.migrationNotice ? `<div class="notice" role="status">${esc(this.migrationNotice)} ${this.migrationError ? btn("重试迁入旧订单", "retry-migration") : ""}</div>` : ""}` + (renderers[this.page] || renderers.dashboard)();
    clearTimeout(this.cardSyncTimer);
    if (this.page === "orders" && this.store.cloud)
      this.cardSyncTimer = setTimeout(() => this.autoSyncNumbers(), 300);
    if (this.checkingShipmentId) this.markNumberCheck(this.checkingShipmentId, true);
    this.hydrateImages(this.root);
    document.querySelectorAll("[data-page]").forEach((b) => {
      b.classList.toggle("active", b.dataset.page === this.page);
      if (b.dataset.page === this.page) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
    document.querySelectorAll("[data-warehouse-outcome]").forEach((button) => {
      const active = this.page === "warehouse" && this.warehouseOutcome === button.dataset.warehouseOutcome;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    document.querySelectorAll("[data-tracking-exception]").forEach((button) => {
      const active = this.page === "tracking" && this.filter === "运输异常";
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    document.querySelector("#workspaceTitle").textContent =
      pages[this.page] || "工作台";
    document.querySelector("#recordStatus").textContent =
      `${this.store.cloud ? "云端共享 · " : "本机演练 · "}${this.data.orders.filter((o) => !o.archived).length} 笔订单 · 最近保存 ${date(this.data.audit[0]?.at)}`;
  }
  dialogForm(title, body, onSubmit, submit = "保存", wide = false) {
    const openedRevision = this.store.data.revision;
    this.lastFocus = document.activeElement;
    this.dialog.oncancel = null;
    if (this.dialog.open) {
      this.dialog.close();
      this.releaseImages(this.dialog);
      this.dialog.replaceChildren();
    }
    // close events are queued; open the next dialog after the old one has cleared.
    queueMicrotask(() => {
      this.dialog.classList.toggle("wide", wide);
      this.dialog.innerHTML = `<form id="workForm"><div class="dialog-heading"><h2>${esc(title)}</h2><button type="button" data-close aria-label="关闭对话框">关闭</button></div><div class="dialog-body">${body}<p class="form-error" id="workError" role="alert" tabindex="-1" hidden></p></div><footer class="dialog-footer"><button type="button" class="action-button" data-close>关闭</button>${onSubmit ? `<button class="action-button primary" type="submit">${esc(submit)}</button>` : ""}</footer></form>`;
      this.enhanceImages(this.dialog);
      this.dialog.showModal();
      const form = this.dialog.querySelector("form");
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!onSubmit) return;
        const button = form.querySelector("[type=submit]");
        const buttonLabel = button.textContent;
        button.disabled = true;
        button.textContent = "正在保存…";
        form.setAttribute("aria-busy", "true");
        try {
          if (this.store.cloud && openedRevision !== this.store.data.revision) throw new Error("共享数据已更新，请关闭表单并重新打开，核对后再保存。");
          const values = Object.fromEntries(new FormData(form));
          await onSubmit(values, form);
          if (form.dataset.keepOpen !== "true" && this.dialog.querySelector("form") === form) {
            this.dialog.close();
            this.render();
          }
        } catch (err) {
          const duplicate = /^\u7cfb\u7edf\u4e2d\u5df2\u5b58\u5728\u76f8\u540c\u8ba2\u5355\u53f7 (.+)\uff0c\u672c\u6b21\u8ba2\u5355\u672a\u8bb0\u5f55\u3002$/.exec(err.message);
          if (duplicate) {
            this.confirmDuplicateOrders([duplicate[1]], err.continueDuplicate || (async () => {}), err.overwriteDuplicate);
            return;
          }
          const out = form.querySelector("#workError");
          out.textContent = typeof err.carrierResponse === "string" && err.carrierResponse
            ? err.carrierResponse : err.message;
          out.hidden = false;
          out.focus();
        } finally {
          button.disabled = false;
          button.textContent = buttonLabel;
          form.removeAttribute("aria-busy");
        }
      });
    });
  }
  confirm(title, message, fn, submit = "确认") {
    this.dialogForm(
      title,
      `<p class="confirm-copy">${esc(message)}</p>`,
      () => fn(),
      submit,
    );
  }
  confirmDuplicateOrders(orderNumbers = [], onContinue = async () => {}, onOverwrite = null) {
    const numbers = [...new Set(orderNumbers.map((number) => String(number || "").trim()).filter(Boolean))];
    const overwriteTargets = numbers.map((number) => {
      const normalized = normalizePlatformOrderNumber(number);
      const matches = this.data.orders.filter((order) => normalizePlatformOrderNumber(order.externalId) === normalized);
      return matches.length === 1 ? matches[0] : null;
    });
    const canOverwrite = typeof onOverwrite === "function" && overwriteTargets.length > 0 &&
      overwriteTargets.every((order) => order && ["待复核", "待选物流"].includes(order.status));
    const overwriteNote = canOverwrite
      ? "选择“覆盖已有订单”后会先打开核对表单；最终保存时保留原订单内部编号，并替换订单资料与附件。"
      : "仅当每个订单号唯一对应一笔“待复核”或“待选物流”订单时可以覆盖；已进入仓库、已发货或存在多笔同号订单时不可覆盖。";
    this.dialogForm(
      "发现重复订单",
      `<div class="validation-summary" role="alert"><strong>系统中已存在相同订单号。</strong>${numbers.length ? `<ul>${numbers.map((number) => `<li>${esc(number)}</li>`).join("")}</ul>` : ""}<p>选择“仍然新建”会保留两笔相同订单号的订单；选择“取消”则不记录本次上传。</p><p>${esc(overwriteNote)}</p></div>`,
      onContinue,
      "仍然新建",
    );
    queueMicrotask(() => {
      this.dialog.querySelector(".dialog-heading [data-close]")?.remove();
      const cancel = this.dialog.querySelector(".dialog-footer [data-close]");
      cancel.textContent = "取消";
      const footer = this.dialog.querySelector(".dialog-footer");
      const create = footer.querySelector('[type="submit"]');
      const overwrite = document.createElement("button");
      overwrite.type = "button";
      overwrite.className = "action-button danger";
      overwrite.textContent = "覆盖已有订单";
      overwrite.disabled = !canOverwrite;
      if (!canOverwrite) overwrite.title = "当前重复订单不可安全覆盖";
      overwrite.addEventListener("click", async () => {
        const currentForm = this.dialog.querySelector("form");
        for (const button of footer.querySelectorAll("button")) button.disabled = true;
        try {
          await onOverwrite();
          if (this.dialog.querySelector("form") === currentForm) {
            this.dialog.close();
            this.render();
          }
        } catch (error) {
          const out = this.dialog.querySelector("#workError");
          out.textContent = error.message;
          out.hidden = false;
          out.focus();
          for (const button of footer.querySelectorAll("button")) button.disabled = false;
          overwrite.disabled = !canOverwrite;
        }
      });
      create.insertAdjacentElement("afterend", overwrite);
      cancel.focus();
    });
  }
  dashboard() {
    const orders = this.data.orders.filter((o) => !o.archived);
    const metrics = [
      ["待复核", orders.filter((o) => o.status === "待复核").length, "orders"],
      [
        "待选择物流",
        orders.filter((o) => o.status === "待选物流").length,
        "shipping",
      ],
      [
        "仓库待处理",
        this.data.tasks.filter((t) => !["已交运", "已取消"].includes(t.status))
          .length,
        "warehouse",
      ],
      [
        "物流异常",
        this.data.shipments.filter((s) => s.status === "运输异常").length,
        "tracking-exception",
      ],
    ];
    const totals = {};
    orders
      .filter((o) => o.status !== "已取消")
      .forEach(
        (o) =>
          (totals[o.currency] = (totals[o.currency] || 0) + Number(o.amount)),
      );
    return (
      this.heading(
        "经营看板",
        btn("客户看板", "customer-report") +
          btn("新建订单", "new-order", "", true),
      ) +
      `<div class="metric-grid">${metrics.map(([name, count, page]) => `<button class="metric-card" data-action="goto" data-id="${page}"><span>${name}</span><strong>${count}</strong><small>查看待办</small></button>`).join("")}</div>` +
      `<div class="dashboard-grid">${this.panel(
        "订单与履约概览",
        `<div class="summary-grid"><div><span>订单总数</span><strong>${orders.length}</strong></div><div><span>已完成发货</span><strong>${orders.filter((o) => o.status === "已发货").length}</strong></div><div><span>订单金额（按币种）</span><strong class="amounts">${
          Object.entries(totals)
            .map(([c, v]) => `${c} ${v.toFixed(2)}`)
            .join("<br>") || "—"
        }</strong></div><div><span>演练运费 / CNY</span><strong>${this.data.shipments
          .filter((s) => s.status !== "已取消")
          .reduce((sum, s) => sum + Number(s.fee || 0), 0)
          .toFixed(2)}</strong></div></div>`,
      )}${this.panel(
        "操作流程",
        `<ol class="workflow-list">${[
          ["上传订单 PDF", "自动提取，逐笔核对后保存", "upload"],
          ["复核订单", "核对地址、商品、数量及金额", "orders"],
          ["选择物流 / 仓库履约", "制单、拣货、称重、打印与交运", "shipping"],
          ["订单利润", "核对人民币收款、运费与产品成本", "returns"],
        ]
          .map(
            ([title, desc, page]) =>
              `<li><button data-action="goto" data-id="${page}"><strong>${title}</strong><span>${desc}</span></button></li>`,
          )
          .join("")}</ol>`,
      )}</div>` +
      this.panel(
        "最近订单",
        this.orderTable(orders.slice(0, 6), false),
        btn("全部订单", "goto", "orders"),
      ) +
      this.panel(
        "最近操作记录",
        this.auditTable(this.data.audit.slice(0, 5)),
      )
    );
  }
  orderTable(rows, selectable = true) {
    return table(
      [
        selectable
          ? '<input type="checkbox" id="selectAll" aria-label="选择本页订单">'
          : "序号",
        "业务单号 / 平台订单号",
        "店铺 / 收件人",
        "国家",
        "商品 / SKU",
        "数量",
        "订单状态",
        "库存状态",
        "当前处理人",
        "操作",
      ],
      rows.map(
        (o, i) =>
          `<tr data-order="${esc(o.id)}"><td>${selectable ? `<input type="checkbox" class="order-check" value="${esc(o.id)}" aria-label="选择 ${esc(o.number)}" ${this.selected.has(o.id) ? "checked" : ""}>` : i + 1}</td><td><button class="cell-link" data-action="order" data-id="${esc(o.id)}">${esc(o.number)}</button><small>${esc(o.externalId || "未填写平台单号")}</small></td><td>${esc(o.store)}<small>${esc(o.recipient)}</small></td><td>${esc(o.country)}</td><td>${esc(o.product)}<small>${esc(o.sku || "未填写 SKU")}</small></td><td>${o.quantity}</td><td>${tag(o.status)}</td><td>${stockTag(o.stockStatus)}</td><td>${esc(o.handler || "未分配")}</td><td><button class="row-button" data-action="${o.status === "待复核" ? "confirm-review" : "order"}" data-id="${esc(o.id)}">${o.status === "待复核" ? "确认复核" : "查看详情"}</button></td></tr>`,
      ),
    );
  }
  orderCards(rows) {
    if (!rows.length) return empty("暂无符合条件的订单", "上传 PDF 并核对保存后，订单会显示在这里。");
    return `<div class="order-cards">${rows.map((o) => {
      const items = orderItems(o);
      const shipment = this.data?.shipments.find((s) => s.orderId === o.id && s.live && s.status !== "已取消");
      const readyStockPdf = o.sourceType === "pdf" && o.status === "待选物流" && o.stockStatus === "有货";
      return `<article class="order-card" data-order="${esc(o.id)}"><header><label><input type="checkbox" class="order-check" value="${esc(o.id)}" aria-label="选择 ${esc(o.externalId || o.number)}" ${this.selected.has(o.id) ? "checked" : ""}><strong>${esc(o.externalId || o.number)}</strong></label><div class="order-card-tags"><span class="tag">${esc(o.craftCategory)}</span>${tag(o.status)}${readyStockPdf ? stockTag(o.stockStatus) : `<span class="tag ${o.processed ? "good" : "warn"}">${o.processed ? "已处理" : "未处理"}</span>`}</div></header>
        <div class="order-card-body"><div class="order-card-images" aria-label="${esc(o.externalId || o.number)} 的全部商品图片">${items.map((item, index) => `<figure>${item.imageFileId ? `<img class="product-thumb" data-image-file="${esc(item.imageFileId)}" alt="${esc(item.title || `商品 ${index + 1}`)}">` : '<div class="product-placeholder">暂无图片</div>'}<figcaption>${esc(item.title || `商品 ${index + 1}`)} × ${esc(item.quantity)}</figcaption>${btn("上传清晰大图", "upload-clear-image", `${o.id}|${index}`)}</figure>`).join("")}</div><div class="order-card-buyer"><strong>${esc(o.recipient)}</strong><span>${esc(o.store)}</span><small>${esc(o.country)} · ${esc(o.state || o.city)}</small></div><strong class="order-card-amount">${esc(o.currency)} ${o.amount}</strong></div>
        <div class="order-card-details">${items.map((item, index) => `<dl aria-label="第 ${index + 1} 件商品信息"><div><dt>颜色</dt><dd>${esc(itemVariationValue(item.variation, ["Primary Color", "Primary Colour", "Secondary Color", "Secondary Colour", "Color", "Colour", "Couleur", "颜色选择", "颜色"]))}</dd></div><div><dt>尺寸</dt><dd>${esc(itemVariationValue(item.variation, ["Size", "Dimensions", "Dimension", "Diameter", "Width", "Height", "Length", "Taille", "尺寸", "大小", "直径", "宽度", "高度", "长度"]))}</dd></div><div><dt>数量</dt><dd>× ${esc(item.quantity)}</dd></div><div class="order-card-customization"><dt>定制内容</dt><dd>${esc(item.customization?.trim() ? item.customization : "未填写")}</dd></div></dl>`).join("")}</div>
        ${shipment ? `<div class="order-card-shipping" data-card-shipment="${esc(shipment.id)}">${liveSummary(shipment, this.data.presets, true)}</div>` : ""}
        <footer><small>${items.length} 种 / ${o.quantity} 件${o.deadline ? ` · ${esc(o.deadline)} 前发货` : ""}</small><div class="order-card-actions">${readyStockPdf ? btn("去选择物流", "goto-shipping-order", o.id, true) : `<button type="button" class="action-button processing-toggle ${o.processed ? "is-processed" : ""}" data-action="toggle-processed" data-id="${esc(o.id)}" aria-pressed="${Boolean(o.processed)}" aria-label="切换订单 ${esc(o.externalId || o.number)} 的处理状态">${o.processed ? "已处理" : "未处理"}</button>${o.status === "待复核" ? btn("确认复核", "confirm-review", o.id, true) : btn("查看详情", "order", o.id)}`}${deleteOrderButton(o)}</div></footer></article>`;
    }).join("")}</div>`;
  }
  craftCategoryNames(name) {
    if (!name) return [];
    const category = this.data.craftCategories.find((row) => row.name === name);
    if (!category || category.parentId) return [name];
    return [name, ...this.data.craftCategories.filter((row) => row.parentId === category.id).map((row) => row.name)];
  }
  craftCategoryOptions() {
    const enabled = this.data.craftCategories.filter((category) => category.enabled);
    const topLevel = enabled.filter((category) => !category.parentId);
    return topLevel.flatMap((category) => [
      [category.name, category.name],
      ...enabled.filter((child) => child.parentId === category.id).map((child) => [child.name, `　└ ${child.name}`]),
    ]);
  }
  craftFilterPanel(activeOrders) {
    const referenced = (category) => activeOrders.some((order) => order.craftCategory === category.name);
    const topLevel = this.data.craftCategories.filter((category) => !category.parentId).filter((category) => {
      const children = this.data.craftCategories.filter((child) => child.parentId === category.id);
      return category.enabled || referenced(category) || children.some((child) => child.enabled || referenced(child));
    });
    return `<aside class="stock-filter-panel craft-filter-panel" aria-label="按工艺项目分类筛选"><h2>工艺项目分类</h2><button type="button" data-action="craft-filter" data-id="" class="${!this.craftFilter ? "active" : ""}" aria-pressed="${!this.craftFilter}"><span>全部订单</span><b>${activeOrders.length}</b></button>${topLevel.map((category) => {
      const categoryNames = this.craftCategoryNames(category.name);
      const categoryOrders = activeOrders.filter((order) => categoryNames.includes(order.craftCategory));
      const children = this.data.craftCategories.filter((child) => child.parentId === category.id && (child.enabled || referenced(child)));
      const active = this.craftFilter === category.name;
      const childActive = children.some((child) => this.craftFilter === child.name);
      return `<div class="craft-filter-group${childActive ? " has-active-child" : ""}"><button type="button" data-action="craft-filter" data-id="${esc(category.name)}" class="${active ? "active" : ""}" aria-pressed="${active}"><span>${esc(category.name)}</span><b>${categoryOrders.length}</b></button>${children.length ? `<div class="craft-subcategory-list" aria-label="${esc(category.name)}的下级分类">${children.map((child) => {
        const exactOrders = activeOrders.filter((order) => order.craftCategory === child.name);
        const isActive = this.craftFilter === child.name;
        return `<button type="button" data-action="craft-filter" data-id="${esc(child.name)}" class="craft-subcategory${isActive ? " active" : ""}" aria-pressed="${isActive}"><span>${esc(child.name)}</span><b>${exactOrders.length}</b></button>`;
      }).join("")}</div>` : ""}</div>`;
    }).join("")}</aside>`;
  }
  orders() {
    const activeOrders = this.data.orders.filter((order) => !order.archived);
    const craftCategoryNames = new Set(this.craftCategoryNames(this.craftFilter));
    const rows = this.data.orders.filter(
      (o) =>
        !o.archived &&
        this.matches(o) &&
        (!this.craftFilter || craftCategoryNames.has(o.craftCategory)) &&
        (!this.filter || o.status === this.filter) &&
        (!this.storeFilter || o.store === this.storeFilter) &&
        (!this.countryFilter ||
          o.country.toLowerCase().includes(this.countryFilter.toLowerCase())),
    );
    const count = Math.max(1, Math.ceil(rows.length / 15));
    this.pageNumber = Math.min(this.pageNumber, count);
    return (
      this.heading("全部订单", btn("导出订单", "export-orders")) +
      `<div class="orders-layout">${this.craftFilterPanel(activeOrders)}${this.panel(
        "订单列表",
        this.toolbar(
          `<label>订单状态<select id="statusFilter">${options(["", ...ORDER_STATES], this.filter)}</select></label><label>店铺<select id="storeFilter">${options([["", "全部店铺"], ...new Set([...this.data.stores.map((s) => s.name), ...this.data.orders.map((o) => o.store)])], this.storeFilter)}</select></label><label>国家<input id="countryFilter" value="${esc(this.countryFilter)}" placeholder="US / GB" maxlength="2"></label>`,
        ) +
          `<div class="selection-bar"><label><input type="checkbox" id="selectAll" aria-label="选择本页订单"> 全选本页</label><span id="selectionCount">已选 ${this.selected.size} 项</span>${btn("批量复核", "bulk-review")}${btn("导出选中", "export-selected")}<span class="muted">共 ${rows.length} 条记录</span></div>` +
          this.orderCards(
            rows.slice((this.pageNumber - 1) * 15, this.pageNumber * 15),
          ) +
          `<div class="pagination">${btn("上一页", "prev-page")}<span>第 ${this.pageNumber} / ${count} 页</span>${btn("下一页", "next-page", String(count))}</div>`,
      )}</div>`
    );
  }
  proxyPrintOrders(rows) {
    if (!rows.length) return `<div class="proxy-print-empty">暂无${esc(this.query ? "符合搜索条件的" : "")}订单</div>`;
    const showActions = rows.some((order) => order.proxyPrintStatus === "有货");
    const itemChecks = (item) => ({
      color: itemVariationValue(item.variation, ["Primary Color", "Primary Colour", "Secondary Color", "Secondary Colour", "Color", "Colour", "Couleur", "颜色选择", "颜色"]),
      size: itemVariationValue(item.variation, ["Size", "Dimensions", "Dimension", "Diameter", "Width", "Height", "Length", "Taille", "尺寸", "大小", "直径", "宽度", "高度", "长度"]),
      customization: String(item.customization || "").trim() || "未填写",
    });
    const entries = rows.map((order) => {
      const available = order.proxyPrintStatus === "有货";
      const type = order.proxyPrintType || "非库存货";
      const task = this.data.tasks.find((row) => row.orderId === order.id && row.status !== "已取消");
      const shipment = this.data.shipments.find((row) => row.orderId === order.id && row.status !== "已取消");
      const carrier = available ? liveSummary(shipment, this.data.presets) : "";
      const dispatch = shipment && order.status === "仓库处理中" ? btn("发货", "ship-order", shipment.id) : "";
      const officialActions = available && shipment?.live
        ? btn("刷新物流单号", "refresh-proxy-tracking", shipment.id) + dispatch +
          (shipment.live.provider === "takesend" ? "" : officialPrintButton(shipment, this.labelSizes, true, this.takesendPaperOptions?.get(shipment.id))) : "";
      const toggle = !available || type === "非库存货" || order.proxyStockManual
        ? `<button type="button" class="action-button proxy-stock-toggle${available ? "" : " primary"}" data-action="toggle-proxy-stock" data-id="${esc(order.id)}" aria-label="将订单 ${esc(order.externalId || order.number)} ${available ? "改为缺货" : "确认有货"}">${available ? "改为缺货" : "确认有货"}</button>`
        : "";
      const status = proxyPrintTypeTag(type) + stockTag(order.proxyPrintStatus) + (available ? tag(order.status) : "");
      const details = available ? btn("查看详情", "order", order.id) : "";
      const warehouseActions = available
        ? (shipment?.live ? "" : btn("打印演练标签", "print-proxy-label", order.id, true) + dispatch) +
          btn("打印拣货单", "print-proxy-picking", order.id) + (task ? btn("打开仓库任务", "open-proxy-task", task.id) : "")
        : "";
      if (this.compactProxy) {
        const items = orderItems(order).map((item, index) => {
          const image = item.imageFileId ? `<img class="product-thumb" data-image-file="${esc(item.imageFileId)}" alt="${esc(item.title)}">` : "";
          const { color, size, customization } = itemChecks(item);
          return `<div class="compact-item">${image}<div class="compact-item-details"><strong>${esc(item.title || item.sku || item.platformSku || `商品 ${index + 1}`)} × ${esc(item.quantity)}</strong>${item.sku || item.platformSku ? `<small>SKU：${esc(item.sku || item.platformSku)}</small>` : ""}<dl><div><dt>尺寸</dt><dd>${esc(size)}</dd></div><div><dt>颜色</dt><dd>${esc(color)}</dd></div><div class="compact-item-customization"><dt>定制内容</dt><dd>${esc(customization)}</dd></div></dl></div></div>`;
        }).join("");
        return `<tr data-order="${esc(order.id)}">
          <td>${available ? `<button type="button" class="cell-link" data-action="order" data-id="${esc(order.id)}">${esc(order.externalId || order.number)}</button>` : `<strong>${esc(order.externalId || order.number)}</strong>`}
            <small>${esc(order.store)}</small>${esc(order.recipient)}<br><b>${esc(destination(order))}</b></td>
          <td>${items}<small>${esc(order.currency)} ${esc(order.amount)}</small></td>
          <td>${date(shipment?.createdAt || order.proxyPrintQueuedAt)}<small>${order.deadline ? esc(order.deadline) + " 前发货" : ""}</small></td>
          <td>${carrier || (available ? esc(shipment?.provider || "演练物流单") : "待到货")}</td>
          <td><div class="compact-status">${status}${toggle}</div></td>
          ${showActions ? `<td><div class="compact-actions">${officialActions}${details}${warehouseActions}</div></td>` : ""}</tr>`;
      }
      const carrierRow = carrier
        ? `<div class="proxy-carrier-row">${carrier}<div class="proxy-print-order-actions">${officialActions}</div></div>` : "";
      const products = orderItems(order).map((item, index) => {
        const { color, size, customization } = itemChecks(item);
        return `<article class="proxy-print-product">${item.imageFileId ? `<img class="product-thumb" data-image-file="${esc(item.imageFileId)}" alt="${esc(item.title || `商品 ${index + 1}`)}">` : '<div class="product-placeholder">暂无图片</div>'}<div><strong>${esc(item.title || `商品 ${index + 1}`)}</strong><small>SKU：${esc(item.sku || item.platformSku || "未填写")}</small><dl><div><dt>尺寸</dt><dd>${esc(size)}</dd></div><div><dt>数量</dt><dd>× ${esc(item.quantity)}</dd></div><div><dt>颜色</dt><dd>${esc(color)}</dd></div><div class="proxy-print-customization"><dt>定制内容</dt><dd>${esc(customization)}</dd></div></dl></div></article>`;
      }).join("");
      const printActions = warehouseActions
        ? `<div class="proxy-print-fulfillment"><div><strong>打印与仓库对接</strong><small>${task ? `${esc(task.id)} · ${esc(task.warehouse)} · ${esc(task.status)}` : "仓库任务尚未生成"}</small></div><div class="proxy-print-order-actions">${warehouseActions}</div></div>`
        : "";
      return `<article class="proxy-print-order" data-order="${esc(order.id)}"><header><div><strong>${esc(order.externalId || order.number)}</strong><span>${esc(order.recipient)} · ${esc(order.store)}</span><small>${esc(order.craftCategory)} · ${esc(destination(order))}${order.deadline ? ` · ${esc(order.deadline)} 前发货` : ""}</small>${order.proxyPrintStatus === "缺货" && order.proxyPrintShortages?.length ? `<small class="proxy-stock-reason">${esc(order.proxyPrintShortages.join("；"))}</small>` : ""}</div><div class="proxy-print-order-actions">${status}${toggle}${details}</div></header>${carrierRow}<div class="proxy-print-products">${products}</div>${printActions}</article>`;
    });
    if (this.compactProxy) return `<div class="proxy-compact${showActions ? "" : " missing-stock"}">${table(
      ["订单 / 收件人", "商品 / 金额", "申请时间", "物流渠道 / 单号", "状态", ...(showActions ? ["操作"] : [])], entries,
    )}</div>`;
    return `<div class="proxy-print-orders">${entries.join("")}</div>`;
  }
  proxyPrint() {
    const allRows = this.data.orders.filter((order) => !order.archived && STOCK_STATES.includes(order.proxyPrintStatus) && this.matches(order));
    const [selectedType = "", selectedStatus = ""] = this.proxyStockFilter.split("|");
    const rows = allRows.filter((order) =>
      (!selectedType || order.proxyPrintType === selectedType) &&
      (!selectedStatus || order.proxyPrintStatus === selectedStatus));
    const filterButton = (label, value, count, kind = "", ariaLabel = label) => {
      const active = this.proxyStockFilter === value;
      return `<button type="button" data-action="proxy-stock-filter" data-id="${esc(value)}" class="${active ? "active " : ""}${kind}" aria-label="${esc(ariaLabel)}，${count} 笔订单" aria-pressed="${active}"><span>${esc(label)}</span><b>${count}</b></button>`;
    };
    const filters = `<aside class="stock-filter-panel proxy-filter-panel" aria-label="按货品分类和库存状态筛选"><h2>货品分类</h2>${filterButton("全部订单", "", allRows.length)}${PROXY_PRINT_TYPES.map((type) => {
      const typeRows = allRows.filter((order) => order.proxyPrintType === type);
      const hasActiveStatus = this.proxyStockFilter.startsWith(`${type}|`);
      return `<div class="proxy-filter-group${hasActiveStatus ? " has-active-child" : ""}">${filterButton(type, type, typeRows.length, "proxy-type-filter")}<div class="proxy-substatus-list" aria-label="${esc(type)}的库存状态">${STOCK_STATES.map((state) => filterButton(state, `${type}|${state}`, typeRows.filter((order) => order.proxyPrintStatus === state).length, state === "有货" ? "stock-available" : "stock-missing", `${type}，${state}`)).join("")}</div></div>`;
    }).join("")}</aside>`;
    const description = selectedStatus === "缺货"
      ? "待到货 · 跟单核对后点击确认有货"
      : selectedType === "库存货" ? "按整单 SKU 和数量核对库存" : "按库存 SKU 匹配结果显示库存货与非库存货";
    return this.heading("代打单", btn(this.compactProxy ? "图文卡片" : "紧凑列表", "toggle-proxy-layout") + btn("刷新代打单", "refresh-proxy-print", "", true)) +
      `<div class="notice proxy-stock-rule">缺货列表用于跟单和催货，仅显示订单资料与「确认有货」；到货后可人工确认，再进行打印、仓库和发货操作。库存充足的订单自动进入「库存货 · 有货」。泰嘉面单请到「仓库任务」中打印。</div><div class="orders-layout proxy-print-layout">${filters}${this.panel(
        "代打单列表",
        this.toolbar(`<span class="muted" role="status" aria-live="polite">${esc(description)} · 共 ${rows.length} 笔</span>`) + this.proxyPrintOrders(rows),
      )}</div>`;
  }
  orderFields() {
    return [
      field("externalId", "Etsy / 平台订单号"),
      field("store", "店铺", "select", {
        required: true,
        options: this.data.stores.filter((s) => s.enabled).map((s) => s.name),
      }),
      field("craftCategory", "工艺项目分类", "select", {
        required: true,
        options: [["", "请选择工艺项目分类"], ...this.craftCategoryOptions()],
      }),
      field("stockStatus", "库存状态", "select", {
        required: true,
        options: [["", "请选择有货或缺货"], ...STOCK_STATES],
      }),
      field("recipient", "收件人", "text", { required: true }),
      field("country", "国家代码", "text", { required: true }),
      field("state", "州 / 省"),
      field("city", "城市", "text", { required: true }),
      field("district", "区 / 县"),
      field("postal", "邮编", "text", { required: true }),
      field("address", "详细地址", "textarea", { required: true }),
      field("address2", "地址补充"),
      field("buyerName", "买家姓名"),
      field("phone", "联系电话"),
      field("email", "电子邮箱", "email"),
      field("company", "公司"),
      field("taxId", "VAT / 税号"),
      field("product", "商品名称", "text", { required: true }),
      field("quantity", "数量", "number", { min: 1, required: true }),
      field("sku", "SKU（可选）"),
      field("variation", "规格（尺寸、颜色等）", "textarea", { maxLength: 8000 }),
      field("customization", "定制内容（刻字、姓名等，可选）", "textarea", { maxLength: 8000 }),
      field("amount", "订单金额（Subtotal，不含平台代扣税）", "number", { min: 0, required: true }),
      field("currency", "币种", "select", {
        options: [["", "请选择币种"], ...new Set(["USD", "GBP", "IDR", "PHP", "EUR", "CNY", "JPY", "CAD", "AUD", ...ORDER_CURRENCIES])], required: true,
      }),
      field("weight", "预估重量(g)", "number", { min: 0 }),
      field("deadline", "最晚发货日", "date"),
      field("giftMessage", "Gift message（礼品留言，可选）", "textarea", { maxLength: 8000 }),
      field("notes", "备注", "textarea"),
    ];
  }
  itemEditor(item, index, source = {}) {
    const input = (key, label, type = "text", required = false) => `<div class="form-field"><label for="item-${key}-${index}">${label}</label><input id="item-${key}-${index}" data-item-field="${key}" type="${type}" value="${esc(item[key] ?? "")}" ${required ? "required" : ""} ${type === "number" ? `min="${key === "quantity" ? "1" : "0"}" step="${key === "quantity" ? "1" : "any"}"` : 'maxlength="2000"'}></div>`;
    const textarea = (key, label) => `<div class="form-field"><label for="item-${key}-${index}">${label}</label><textarea id="item-${key}-${index}" data-item-field="${key}" rows="3" maxlength="8000">${esc(item[key] ?? "")}</textarea></div>`;
    const imageChoices = source.imageChoices || [];
    const sourcePicker = imageChoices.length ? `<label class="item-image-choice" for="item-image-choice-${index}"><span>PDF 提取图片</span><select id="item-image-choice-${index}" data-item-image-choice>${options([["", "不使用 PDF 图片"], ...imageChoices.map((i) => [i.fileId, `第 ${i.page} 页 · ${i.id}`])], item.imageFileId)}</select></label>` : "";
    return `<fieldset class="order-item-editor"><legend>商品 ${index + 1}</legend>
      <div class="form-grid">${input("title", "商品名称", "text", true)}${input("platformSku", "平台 SKU（原文，可选）")}${input("quantity", "数量", "number", true)}${input("unitPrice", "销售单价", "number")}${textarea("variation", "规格（尺寸、颜色等）")}${textarea("customization", "定制内容（刻字、姓名等，可选）")}${input("sku", "SKU（可选）")}
      <div class="form-field span-2 item-image-field"><span class="item-image-label">商品图片（可选）</span><div class="item-image-controls">${sourcePicker}<label class="file-button">上传图片<input type="file" data-item-image-upload accept="image/png,image/jpeg,.png,.jpg,.jpeg"></label><button type="button" class="action-button" data-remove-item-image ${item.imageFileId ? "" : "hidden"}>移除图片</button></div><input type="hidden" data-item-field="imageFileId" value="${esc(item.imageFileId || "")}"><small class="item-image-help">支持 PNG、JPG，单张不超过 5 MB；较大图片保存前会自动优化。</small></div>
      <div class="item-editor-preview"><div class="item-image-preview" aria-live="polite">${item.imageFileId ? `<img class="product-thumb" data-image-file="${esc(item.imageFileId)}" alt="商品图片">` : '<span class="product-placeholder">暂无图片</span>'}</div><span class="item-image-name" role="status">${item.imageFileId ? "已选择商品图片" : "尚未上传"}</span><button type="button" class="action-button danger" data-remove-item>移除此商品</button></div></div>
      <input type="hidden" data-item-field="sourcePage" value="${esc(item.sourcePage || "")}"></fieldset>`;
  }
  orderForm(id, initial = {}, afterSave = null, options = {}) {
    const row = this.data.orders.find((o) => o.id === id);
    const overwriteExisting = options.overwrite === true;
    const blankOrder = Object.fromEntries(this.orderFields().map((definition) => [definition.key, ""]));
    const baseValues = row
      ? overwriteExisting ? { ...blankOrder, quantity: 1, amount: 0, currency: "USD", country: "US", ...initial } : row
      : { quantity: 1, amount: 0, currency: "USD", country: "US", ...initial };
    const values = { ...baseValues, items: (baseValues.items?.length ? baseValues.items : orderItems(baseValues)).map((item) => ({ ...item })) };
    const multi = Array.isArray(values.items);
    const pdfOrder = values.sourceType === "pdf";
    const definitions = this.orderFields().filter((f) =>
      (!multi || !["product", "quantity", "sku", "variation", "customization"].includes(f.key)) &&
      (!pdfOrder || f.key !== "stockStatus"));
    const storeField = definitions.find((f) => f.key === "store");
    if (values.sourceType === "pdf") Object.assign(storeField, { type: "text" });
    const issues = values.source?.issues || [];
    const source = values.source || {};
    const moneyFields = [field("itemTotal", "商品原价合计", "number", { min: 0 }), field("discount", "折扣金额（正数）", "number", { min: 0 }), field("shippingTotal", "运费（Shipping total）", "number", { min: 0 }), field("subtotal", "Subtotal（不含平台代扣税）", "number", { min: 0 }), field("tax", "平台代扣税（Tax）", "number", { min: 0 }), field("deliveryFee", "配送附加费", "number", { min: 0 }), field("orderTotal", "买家支付总额（Order total）", "number", { min: 0 }), field("orderedAt", "下单日期", "date")];
    const pendingUploads = new Map(), previewUrls = new Map();
    this.dialogForm(overwriteExisting ? "覆盖已有订单" : row ? "编辑订单" : pdfOrder ? "核对 PDF 订单" : "手工新建订单",
      `${overwriteExisting ? '<div class="validation-summary" role="alert"><strong>即将覆盖已有订单。</strong><p>请核对本次上传内容。保存后保留原订单内部编号，并按库存重新分配到待选择物流或待复核。</p></div>' : ""}<p class="notice">核对后保存到${this.store.cloud ? "云端共享工作区，同一管理员账号的其他设备可查看" : "当前浏览器"}。${pdfOrder ? "保存时按整单 SKU 和数量核对库存：库存充足直接进入「待选择物流」，否则进入「待复核」；此时不会扣库存。" : "保存后进入待复核；SKU 可留空。"}</p>
      ${issues.length ? `<div class="validation-summary" role="status"><strong>请对照原 PDF 检查</strong><ul>${issues.map((i) => `<li>${esc(i.message)}</li>`).join("")}</ul></div>` : ""}
      ${fields(definitions, values)}
      ${multi ? `<h3>商品明细</h3><div id="itemEditors">${values.items.map((item, index) => this.itemEditor(item, index, source)).join("")}</div><button type="button" class="action-button" id="addOrderItem">添加商品</button>
        ${pdfOrder ? `<details class="order-extra"><summary>金额明细与下单日期</summary>${fields(moneyFields, values)}</details>` : ""}` : ""}
      ${source.text ? `<details class="order-extra"><summary>查看 PDF 原文 · ${esc(source.name)}</summary><pre class="source-text">${esc(source.text)}</pre></details>` : ""}
      ${pdfOrder ? '<label class="check-label"><input type="checkbox" name="sourceConfirmed" required>我已对照原 PDF 核对收件地址、每件商品、数量、图片和金额，并处理上述提示</label>' : ""}`,
      async (v, form) => {
        let items;
        if (multi) items = [...form.querySelectorAll(".order-item-editor")].map((editor) => Object.fromEntries(
          [...editor.querySelectorAll("[data-item-field]")].map((input) => [input.dataset.itemField, input.value])));
        const selectedUploads = [...new Set((items || []).map((item) => item.imageFileId).filter((fileId) => pendingUploads.has(fileId)))];
        await Promise.all(selectedUploads.map((fileId) => {
          const file = pendingUploads.get(fileId);
          return this.fileDb("put", { id: fileId, blob: file, name: file.name });
        }));
        const savedSource = source.text ? { ...source, confirmedAt: now(), confirmedBy: this.actor } : null;
        if (savedSource) delete savedSource.fileId;
        const corrected = { ...values, ...v, ...(items ? { items } : {}),
          attachments: values.attachments || [], ...(savedSource ? { source: savedSource } : {}) };
        if (items) {
          const baseAttachments = (values.attachments || []).filter((attachment) =>
            attachment.kind !== "商品图片" && attachment.kind !== "订单 PDF" && attachment.id !== source.fileId);
          corrected.attachments = [...baseAttachments, ...items.filter((item) => item.imageFileId).map((item) => ({ id: item.imageFileId, name: item.platformSku || item.title || "商品图片", kind: "商品图片" }))];
        }
        for (const f of moneyFields) if (f.type === "number" && f.key in corrected)
          corrected[f.key] = corrected[f.key] === "" || corrected[f.key] == null ? null : Number(corrected[f.key]);
        delete corrected.sourceConfirmed;
        const save = async (allowDuplicateOrderNumber = false, targetId = id, overwrite = overwriteExisting) => {
          const saved = await this.store.saveOrder({ ...corrected, ...(allowDuplicateOrderNumber ? { allowDuplicateOrderNumber: true } : {}), ...(overwrite ? { overwriteExisting: true } : {}) }, targetId);
          const next = this.data.orders.find((order) => order.id === saved);
          this.toast(next?.status === "待选物流" ? "订单已保存，库存充足，可直接选择物流" :
            overwrite ? "已有订单已覆盖，等待重新复核" : "订单已保存，等待复核");
          this.selection = saved;
          afterSave?.(saved);
        };
        try { await save(); }
        catch (error) {
          if (/^系统中已存在相同订单号 /.test(error.message)) {
            error.continueDuplicate = () => save(true);
            const normalized = normalizePlatformOrderNumber(corrected.externalId);
            const matches = this.data.orders.filter((order) => normalizePlatformOrderNumber(order.externalId) === normalized);
            if (matches.length === 1 && ["待复核", "待选物流"].includes(matches[0].status))
              error.overwriteDuplicate = () => save(false, matches[0].id, true);
          }
          throw error;
        }
      }, overwriteExisting ? "确认覆盖订单" : "确认保存订单", true);
    queueMicrotask(() => {
      const form = this.dialog.querySelector("form");
      let nextIndex = values.items?.length || 0;
      const clearPendingImage = (fileId) => {
        if (!pendingUploads.has(fileId)) return;
        pendingUploads.delete(fileId);
        if (previewUrls.has(fileId)) URL.revokeObjectURL(previewUrls.get(fileId));
        previewUrls.delete(fileId);
      };
      const setItemImage = (editor, fileId = "", file = null) => {
        const value = editor.querySelector('[data-item-field="imageFileId"]');
        const previous = value.value;
        if (previous !== fileId) clearPendingImage(previous);
        value.value = fileId;
        const preview = editor.querySelector(".item-image-preview");
        this.releaseImages(preview);
        preview.replaceChildren();
        if (file) {
          pendingUploads.set(fileId, file);
          const url = URL.createObjectURL(file);
          previewUrls.set(fileId, url);
          preview.innerHTML = `<img class="product-thumb" src="${esc(url)}" alt="待上传商品图片">`;
        } else if (fileId) {
          preview.innerHTML = `<img class="product-thumb" data-image-file="${esc(fileId)}" alt="商品图片">`;
          this.hydrateImages(preview);
        } else preview.innerHTML = '<span class="product-placeholder">暂无图片</span>';
        editor.querySelector(".item-image-name").textContent = file ? file.name : fileId ? "已选择商品图片" : "尚未上传";
        editor.querySelector("[data-remove-item-image]").hidden = !fileId;
        const choice = editor.querySelector("[data-item-image-choice]");
        if (choice) choice.value = file && ![...choice.options].some((option) => option.value === fileId) ? "" : fileId;
      };
      form.querySelector("#addOrderItem")?.addEventListener("click", () => {
        form.querySelector("#itemEditors").insertAdjacentHTML("beforeend", this.itemEditor({ quantity: 1 }, nextIndex++, source));
      });
      form.querySelector("#itemEditors")?.addEventListener("click", (event) => {
        const editor = event.target.closest(".order-item-editor");
        if (event.target.closest("[data-remove-item-image]")) { setItemImage(editor); return; }
        if (!event.target.closest("[data-remove-item]")) return;
        if (form.querySelectorAll(".order-item-editor").length <= 1) { this.toast("至少保留一件商品。"); return; }
        clearPendingImage(editor.querySelector('[data-item-field="imageFileId"]').value);
        this.releaseImages(editor);
        editor.remove();
      });
      form.querySelector("#itemEditors")?.addEventListener("change", async (event) => {
        const editor = event.target.closest(".order-item-editor");
        if (event.target.matches("[data-item-image-choice]")) {
          setItemImage(editor, event.target.value);
          return;
        }
        if (!event.target.matches("[data-item-image-upload]")) return;
        const file = event.target.files[0];
        if (!file) return;
        const submit = form.querySelector('[type="submit"]');
        const imageName = editor.querySelector(".item-image-name");
        const previousName = imageName.textContent;
        event.target.disabled = true;
        submit.disabled = true;
        imageName.textContent = "正在优化图片…";
        try {
          validateOrderImage(file);
          const prepared = await prepareOrderImage(file);
          if (!form.isConnected) return;
          setItemImage(editor, `IMG-${crypto.randomUUID()}`, prepared);
          if (prepared !== file) this.toast("图片较大，已自动优化后等待保存");
        } catch (error) {
          imageName.textContent = previousName;
          this.toast(error.message);
        } finally {
          event.target.disabled = false;
          submit.disabled = false;
        }
        event.target.value = "";
      });
      this.dialog.addEventListener("close", () => {
        for (const url of previewUrls.values()) URL.revokeObjectURL(url);
        previewUrls.clear();
      }, { once: true });
      this.hydrateImages(this.dialog);
    });
  }
  orderDetail(id) {
    const o = this.data.orders.find((o) => o.id === id);
    if (!o) return;
    const items = orderItems(o);
    const address = [["收件人", o.recipient], ["电话", o.phone], ["国家 / 地区", o.countryName || o.country], ["州 / 省", o.state], ["城市", o.city], ["区 / 县", o.district], ["地址 1", o.address], ["地址 2", o.address2], ["邮编", o.postal], ["公司", o.company], ["VAT / 税号", o.taxId]];
    const steps = ["待复核", "待选物流", "仓库处理中", "已发货"];
    const step = steps.indexOf(o.status);
    const shipment = this.data.shipments.find((s) => s.orderId === id && s.status !== "已取消");
    const rows = items.map((item, index) => {
      const sku = this.data.skus.find((s) => s.enabled && s.code === item.sku);
      return `<tr><td>${item.imageFileId ? `<img class="product-thumb" data-image-file="${esc(item.imageFileId)}" alt="${esc(item.title)}">` : '<span class="product-placeholder">暂无图片</span>'}</td>
        <td><strong>${esc(item.title)}</strong><small>平台 SKU：${esc(item.platformSku || item.sku || "未提供")}</small><small>规格：<span class="item-specification">${esc(item.variation?.trim() ? item.variation : "未提供")}</span></small><small>定制内容：<span class="item-customization">${esc(item.customization?.trim() ? item.customization : "未填写")}</span></small></td>
        <td>${item.quantity}</td><td>${item.unitPrice == null ? "—" : `${esc(o.currency)} ${item.unitPrice}`}</td>
        <td>${sku ? `${esc(sku.name)}<small>${esc(sku.englishName || "英文名未填写")}</small><small>${esc(sku.currency)} ${esc(sku.value)} / ${esc(sku.weight)} g</small><small>HS：${esc(sku.hsCode || "待补充")}</small>` : '<span class="muted">未关联申报资料</span>'}</td>
        <td>${o.status === "待复核" ? `<label class="sr-only" for="review-sku-${index}">第 ${index+1} 件商品的 SKU（可选）</label><input id="review-sku-${index}" name="sku${index}" type="text" value="${esc(item.sku || "")}" maxlength="2000" placeholder="手动填写，可留空" autocomplete="off" autocapitalize="off" spellcheck="false">` : esc(item.sku || "—")}</td></tr>`;
    });
    this.dialogForm("订单详情 · " + (o.externalId || o.number),
      `<div class="detail-actions">${["待复核", "待选物流"].includes(o.status) ? btn("编辑资料", "edit-order", id) : ""}${btn("打印订单", "print-order", id)}${btn("归档错误订单", "archive-order", id)}${deleteOrderButton(o)}</div>
      <div class="order-detail-summary"><div><small>店铺</small><strong>${esc(o.store)}</strong></div><div><small>工艺项目分类</small><strong>${esc(o.craftCategory)}</strong></div><div><small>库存状态</small><strong>${stockTag(o.stockStatus)}</strong></div><div><small>买家</small><strong>${esc(o.buyerName || o.recipient)}</strong><span>${esc(o.email || "")}</span></div><div><small>订单金额（Subtotal）</small><strong>${esc(o.currency)} ${esc(o.amount)}</strong><span>${o.tax != null ? `平台代扣税 ${esc(o.currency)} ${esc(o.tax)}` : ""}${o.orderTotal != null ? ` · 买家支付 ${esc(o.currency)} ${esc(o.orderTotal)}` : ""}</span></div><div><small>计划发货日期</small><strong>${esc(o.deadline || "未提供")}</strong></div></div>
      <ol class="order-progress">${steps.map((name, i) => `<li class="${i <= step ? "done" : ""}" ${i === step ? 'aria-current="step"' : ""}>${name}</li>`).join("")}</ol>
      <section class="order-detail-section"><h3>收货地址</h3><dl class="address-grid">${address.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v || "—")}</dd></div>`).join("")}</dl></section>
      <section class="order-detail-section"><h3>订单商品与报关信息 · ${items.length} 种 / ${o.quantity} 件</h3>${table(["图片", "商品 / 平台 SKU", "数量", "销售单价", "申报资料", "SKU（可选）"], rows)}</section>
      ${o.status === "待复核" ? '<label class="check-label"><input name="reviewed" type="checkbox" required>我已核对收件资料、所有商品及数量</label>' : ""}
      <section class="order-detail-section"><h3>物流信息</h3>${shipment?.live ? liveSummary(shipment, this.data.presets) : ""}<p>${shipment ? esc(shipment.warehouse) + (shipment.live ? " · 正式物流单" : ` · ${esc(shipment.provider)} · ${esc(shipment.tracking)}（演练物流单）`) : "尚未选择物流与发货仓库"}</p>${shipment?.live && o.status === "仓库处理中" ? btn(`撤销${liveName(shipment)}并退回待选择物流`, "cancel-live-shipment", shipment.id) : ""}</section>
      <section class="order-detail-section"><h3>礼品留言</h3><p class="gift-message">${esc(o.giftMessage?.trim() ? o.giftMessage : "未填写")}</p></section>
      <section class="order-detail-section"><h3>备注与原始资料</h3><p>${esc(o.notes || "无备注")}</p>${o.isGift ? "<p>礼品订单</p>" : ""}<div class="attachment-list">${o.attachments?.length ? o.attachments.map((a) => btn(a.name, "view-file", a.id)).join("") : '<p class="muted">没有附加原始资料。</p>'}</div>${o.source?.text ? `<details class="order-extra"><summary>查看提取原文</summary><pre class="source-text">${esc(o.source.text)}</pre></details>` : ""}</section>
      <details class="order-extra"><summary>处理记录</summary>${this.auditTable(this.data.audit.filter((a) => a.target === id).slice(0, 10))}</details>`,
      o.status === "待复核" ? async (v) => { await this.store.review(id, items.map((_item, index) => v[`sku${index}`])); this.toast("复核完成，可选择物流"); } : null,
      "确认复核", true);
    this.bindDialogActions();
    queueMicrotask(() => this.hydrateImages(this.dialog));
  }
  bindDialogActions() {
    queueMicrotask(() => {
      this.dialog
        .querySelector(".dialog-body")
        ?.addEventListener("click", (e) => {
          const b = e.target.closest("[data-action]");
          // Official printing is handled by the persistent dialog listener.
          if (!b || b.dataset.action === "print-official") return;
          const { action, id } = b.dataset;
          this.dialog.close();
          setTimeout(
            () =>
              this.action(action, id, b).catch((err) =>
                this.toast(err.message),
              ),
            0,
          );
        });
    });
  }
  upload() { return this.pdf.render(); }
  deleteOrderDialog(id) {
    const order = this.data.orders.find((o) => o.id === id);
    if (!order) throw new Error("订单不存在或已经删除。");
    const related = [["shipments", "物流记录"], ["tasks", "仓库任务"], ["returns", "人工回填记录"]]
      .map(([key, label]) => `${this.data[key].filter((row) => row.orderId === id).length} 条${label}`).join("、");
    this.dialogForm("删除订单",
      `<p class="confirm-copy">确定删除订单 <strong>${esc(order.externalId || order.number)}</strong>？</p>
      <p>${esc(order.store)} · ${esc(order.recipient)}</p>
      <p class="confirm-copy">将从${this.store.cloud ? "云端共享工作区（所有设备）" : "当前浏览器"}永久删除此订单及关联的 ${related}，并清理未被其他订单使用的商品图片。此操作无法撤销。</p>`,
      async () => {
        // Persist records first: if storage fails, neither the order nor its files are removed.
        const { unusedFileIds } = await this.store.deleteOrder(id);
        this.selected.delete(id);
        if (this.selection === id) this.selection = "";
        this.pdf.forgetOrder(order, unusedFileIds);
        const results = await Promise.allSettled(unusedFileIds.map((fileId) => this.fileDb("delete", fileId)));
        this.toast(results.some((result) => result.status === "rejected")
          ? "订单已删除，部分附件清理失败，仍保留在当前浏览器中。" : "订单已删除");
      }, "确认删除");
    queueMicrotask(() => {
      const confirm = this.dialog.querySelector('[type="submit"]');
      confirm.classList.remove("primary");
      confirm.classList.add("danger");
      const cancel = this.dialog.querySelector(".dialog-footer [data-close]");
      cancel.textContent = "取消";
      cancel.focus();
    });
  }
  releaseImages(root) {
    for (const image of root.querySelectorAll("img")) {
      if (!image.src.startsWith("blob:")) continue;
      URL.revokeObjectURL(image.src);
      this.imageUrls = this.imageUrls.filter((url) => url !== image.src);
    }
  }
  viewableImage(target) {
    const image = target?.closest?.("img.image-viewer-trigger");
    return image && !image.closest("#imageViewerDialog, #printArea") ? image : null;
  }
  enhanceImages(root) {
    for (const image of root.querySelectorAll("img:not(#imageViewerDialog img):not(#printArea img)")) {
      image.classList.add("image-viewer-trigger");
      if (image.closest("button, a")) continue;
      image.tabIndex = 0;
      image.setAttribute("role", "button");
      image.setAttribute("aria-label", `查看${image.alt || "图片"}原图`);
    }
  }
  async hydrateImages(root) {
    this.enhanceImages(root);
    for (const image of root.querySelectorAll("img[data-image-file]")) {
      if (!image.isConnected || image.src.startsWith("blob:")) continue;
      try {
        const file = await this.fileDb("get", image.dataset.imageFile);
        if (!file || !image.isConnected || image.src.startsWith("blob:")) continue;
        const url = URL.createObjectURL(file.blob);
        this.imageUrls.push(url);
        image.src = url;
      } catch { image.alt = "图片暂不可用"; }
    }
  }
  async openImageViewer(imageOrFileId, label = "图片") {
    let src;
    let cleanup = null;
    let alt = label;
    if (typeof imageOrFileId === "string") {
      const file = await this.fileDb("get", imageOrFileId);
      if (!file) throw new Error("未找到原图；备份文件不包含图片原件。");
      if (!String(file.blob?.type || "").startsWith("image/"))
        throw new Error("该文件不是可预览的图片。");
      src = URL.createObjectURL(file.blob);
      cleanup = () => URL.revokeObjectURL(src);
      alt = file.name || label;
    } else {
      const image = imageOrFileId;
      alt = image.alt || label;
      if (image.dataset.imageFile)
        return this.openImageViewer(image.dataset.imageFile, alt);
      src = image.currentSrc || image.src;
      if (!src) throw new Error("图片仍在加载，请稍后再试。");
    }
    if (this.imageDialog.open) this.imageDialog.close();
    this.imageViewerReturnFocus = document.activeElement;
    this.imageViewerCleanup = cleanup;
    this.imageDialog.innerHTML = `<div class="image-viewer-shell"><header><h2>${esc(alt)}</h2><button type="button" class="image-viewer-close" data-image-close aria-label="关闭原图">关闭</button></header><div class="image-viewer-stage"><img src="${esc(src)}" alt="${esc(alt)}"></div><p>原始图片 · 按 Esc 或点击遮罩关闭</p></div>`;
    this.imageDialog.showModal();
    this.imageDialog.querySelector("[data-image-close]").focus();
  }
  async attachmentDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("etsyshipping-files", 1);
      req.onupgradeneeded = () =>
        req.result.createObjectStore("files", { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () =>
        reject(new Error("浏览器无法保存文件。请检查存储权限。"));
    });
  }
  async fileDb(method, value) {
    return this.store.cloud ? this.store.file(method, value) : this.localFileDb(method, value);
  }
  async localFileDb(method, value) {
    const db = await this.attachmentDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(
          "files",
          method === "get" ? "readonly" : "readwrite",
        );
        const req = tx.objectStore("files")[method](value);
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(new Error("文件存储失败。"));
        tx.onabort = () => reject(new Error("文件存储操作已取消。"));
      });
    } finally {
      db.close();
    }
  }
  async viewFile(id) {
    const file = await this.fileDb("get", id);
    if (!file)
      throw new Error("未找到原文件；JSON 备份不包含 PDF 和图片原件。");
    const url = URL.createObjectURL(file.blob);
    this.dialogForm(
      file.name,
      file.blob.type === "application/pdf"
        ? `<p>原始 PDF 保存在${this.store.cloud ? "云端共享工作区" : "当前浏览器"}。</p><a class="action-button primary" href="${url}" download="${esc(file.name)}">下载原 PDF</a>`
        : `<img class="image-preview" src="${url}" alt="${esc(file.name)}">`,
      null,
      "",
      true,
    );
    this.modalCleanup = () => URL.revokeObjectURL(url);
  }
  shipping() {
    const rows = this.data.orders.filter(
      (o) => o.status === "待选物流" && !o.archived && this.matches(o),
    );
    const o = rows.find((o) => o.id === this.selection) || rows[0];
    const submitted = this.data.shipments
      .filter((shipment) => Object.hasOwn(liveNames, shipment.live?.provider) && shipment.status !== "已取消")
      .map((shipment) => ({ shipment, order: this.data.orders.find((order) => order.id === shipment.orderId) }))
      .filter(({ order }) => order && !order.archived && this.matches(order))
      .sort((a, b) => String(b.shipment.createdAt || "").localeCompare(String(a.shipment.createdAt || "")))
      .slice(0, 20);
    return (
      this.heading("待选择物流") +
      `<div class="split-view">${this.panel(
        "待处理订单",
        this.toolbar() +
          table(
            ["业务单号", "收件人", "国家", "操作"],
            rows.map(
              (r) =>
                `<tr class="${o?.id === r.id ? "selected-row" : ""}"><td>${esc(r.number)}<small>${esc(r.product)}</small></td><td>${esc(r.recipient)}</td><td>${esc(r.country)}</td><td><div class="row-actions">${btn("选择", "select", r.id)}${deleteOrderButton(r)}</div></td></tr>`,
            ),
          ),
      )}${this.panel("订单摘要与发货准备", o ? `<div class="panel-padding"><h3>${esc(o.number)}</h3>${tag(o.status)}<dl class="definition-list"><dt>收件人</dt><dd>${esc(o.recipient)}</dd><dt>目的地</dt><dd>${esc([destination(o), o.city].filter(Boolean).join(" / "))}</dd></dl>${this.shippingProducts(o)}<div class="notice">${o.sourceType === "pdf" && o.stockStatus === "有货" ? "此订单 SKU 库存充足，可直接准备发货；正式制单时扣减库存。" : "申请正式物流单号后，可在代打单中跟踪到货、打印和发货。"}</div><div class="page-actions">${btn("检查与编辑资料", "edit-order", o.id)}${deleteOrderButton(o)}${btn("准备发货", "shipping-draft", o.id, true)}</div></div>` : empty("没有待选择物流的订单", "请上传订单，库存充足的 PDF 订单会直接进入此环节。"))}</div>` +
      this.panel(submitted.length && submitted.every(({ shipment }) => shipment.live.provider === "takesend")
        ? "已提交泰嘉的订单" : "最近已提交的正式订单", submitted.length
        ? table(["业务单号", "物流商 / 渠道", "物流商单号", "物流单号", "订单状态", "操作"], submitted.map(({ order, shipment }) =>
          "<tr><td>" + esc(order.number) + "</td><td>" + liveName(shipment) + "<small>" + esc(shipment.channel) + "</small></td><td>" + esc(shipment.live.corpBillid) +
          "</td><td>" + esc(shipment.tracking || "承运商暂未返回") +
          "</td><td>" + tag(order.status) + "</td><td><div class=\"row-actions\">" +
          btn("查看订单", "order", order.id) + officialPrintButton(shipment, this.labelSizes, false, this.takesendPaperOptions?.get(shipment.id)) +
          (order.status === "仓库处理中" ? btn(`撤销${liveName(shipment)}并退回`, "cancel-live-shipment", shipment.id) : "") +
          "</div></td></tr>"))
        : empty("暂无已提交的正式订单", "成功提交后可在这里查看订单与面单。")) +
      this.panel(
        "常用物流方案",
        table(
          ["方案名称", "物流商", "渠道", "支持国家", "重量上限"],
          this.data.presets
            .filter((p) => p.enabled)
            .map(
              (p) =>
                `<tr><td>${esc(p.name)}</td><td>${esc(presetProviderName(p))}</td><td>${esc(p.channel)}</td><td>${esc(p.countries)}</td><td>${esc(p.weightLimit)} g</td></tr>`,
            ),
        ),
        btn("管理物流方案", "catalog", "presets"),
      )
    );
  }
  shippingProducts(order) {
    return `<div class="shipping-products" aria-label="商品与尺寸">${orderItems(order)
      .map((item) => {
        const title = item.title || order.product || "商品";
        const photo = item.imageFileId
          ? `<button type="button" class="shipping-product-image" data-action="view-image" data-id="${esc(item.imageFileId)}" aria-label="查看 ${esc(title)} 商品原图"><img data-image-file="${esc(item.imageFileId)}" alt="${esc(title)}"></button>`
          : `<div class="shipping-product-image shipping-product-placeholder">暂无图片</div>`;
        return `<article class="shipping-product">${photo}<div class="shipping-product-details"><h4>${esc(title)} × ${esc(item.quantity)}</h4><dl><dt>规格</dt><dd class="item-specification">${esc(item.variation?.trim() ? item.variation : "未提供")}</dd></dl><dl><dt>定制内容</dt><dd class="item-customization">${esc(item.customization?.trim() ? item.customization : "未填写")}</dd></dl></div></article>`;
      })
      .join("")}</div>`;
  }
  shippingDraft(id) {
    const o = this.data.orders.find((o) => o.id === id);
    const enabledPresets = this.data.presets.filter((preset) => preset.enabled);
    const providers = [...new Set(enabledPresets.map(presetProviderName))].sort((a, b) => a.localeCompare(b, "zh-CN"));
    const customsCategories = this.data.customsCategories.filter((category) => category.enabled);
    const customsOptions = [["", "请选择报关品类"], ...customsCategories.map((category) => [category.id, `${category.name} · ${category.hsCode}`])];
    const initialCustoms = customsCategories.length === 1 ? customsCategories[0].id : "";
    this.dialogForm(
      "发货草稿 · " + o.number,
      `<p class="notice" id="shipmentModeNotice">请选择物流公司。</p>
      <section class="shipping-review-section" aria-labelledby="shippingProductReview"><h3 id="shippingProductReview">商品、规格与定制内容（打单前核对）</h3>${this.shippingProducts(o)}</section>
      ${!customsCategories.length ? '<p class="notice" id="customsMissingNotice" role="alert">还没有可用的报关品类。请先到“业务设置 → 报关品类”维护海关编码和欧盟代码。</p>' : ""}
      ${shippingAddress(o)}
      ${fields([
        field("provider", "物流公司", "select", { options: [["", "请选择物流公司"], ...providers], required: true }),
        field("preset", "物流产品 / 方案", "select", { options: [["", "请先选择物流公司"]], required: true }),
        field("warehouse", "发货仓库", "select", { options: this.data.warehouses.filter((w) => w.enabled).map((w) => w.name), required: true }),
        field("weight", "包裹重量(g)", "number", { min: 1, required: true }),
        field("fee", "预计运费(CNY)", "number", { min: 0 }),
        field("customsCategoryId", "报关品类", "select", { options: customsOptions, required: true }),
        field("vatTaxId", "VAT / 税号"),
      ], { weight: 100, fee: 0, customsCategoryId: initialCustoms, vatTaxId: o.taxId || "" })}
      <fieldset class="carrier-options" id="fourpxOptions" hidden disabled><legend>递四方直发 · 单件包裹，不投保</legend>${fields([
        field("dutyType", "税费承担方式", "select", { required: true, options: [["", "请选择"], ["U", "收件人支付（DDU）"], ["P", "寄件人支付（DDP）"], ["F", "平台代收代缴（DDP Platform）"]] }),
        field("deliveryType", "到仓方式", "select", { required: true, options: [["", "请选择"], ["2", "快递到仓"], ["3", "自送到仓"], ["5", "自送门店"]] }),
        field("fourpxWarehouse", "递四方收货仓库 / 门店代码"),
        field("brand", "商品品牌（无品牌留空）"),
        field("battery", "是否含电池", "select", { required: true, options: [["", "请选择"], ["N", "不含电池"], ["Y", "含电池"]] }),
        field("batteryType", "电池类型代码（含电池必填）"),
        ...[["domesticReturn", "境内异常件"], ["overseasReturn", "境外异常件"]].map(([key, label]) =>
          field(key, label, "select", { required: true, options: [["U", "等待指令"], ["Y", "退件（可能产生费用）"], ["N", "销毁"]] })),
      ])}</fieldset>
      <fieldset class="carrier-options" id="jiehangOptions" hidden disabled><legend>杰航快件 · 一票一件</legend>${fields([
        field("itemWeight", "未设置 SKU 重量时的单件重量 (g)", "number", { min: 0.001 }),
      ])}</fieldset>
      <section class="customs-profile-preview" id="customsCategoryPreview" aria-live="polite"></section>
      <label class="check-label"><input type="checkbox" required><span id="shipmentReviewText">已核对目的国、商品 SKU、数量、定制内容、报关品类及库存扣减规则</span></label>`,
      async (v, form) => {
        const selected = enabledPresets.find((preset) => preset.id === v.preset);
        if (!selected || presetProviderName(selected) !== v.provider) throw new Error("请先选择物流公司，再选择该公司的物流产品。");
        const { provider, ...shipmentValues } = v;
        let result;
        const carrier = liveProvider(provider);
        if (carrier) {
          if (!this.store.cloud) throw new Error(liveNames[carrier] + "正式下单需要登录站点管理员工作区。");
          result = await this.request("/api/live-shipment", {
            method: "POST", body: JSON.stringify({ orderId: id, provider: carrier, revision: this.data.revision, values: shipmentValues }),
          });
          this.page = "proxyPrint";
          this.query = o.number;
          this.proxyStockFilter = result.proxyPrintType && result.stockStatus
            ? `${result.proxyPrintType}|${result.stockStatus}` : "";
          this.pageNumber = 1;
          try {
            await this.store.refresh();
            this.toast(`${liveNames[carrier]}单号 ${result.corpBillid} 已加入代打单`);
            // Tracking is issued separately. Never hold the successful order form open or retry creation.
            if (!result.tracking) this.lookupPendingTracking(result.shipmentId);
          }
          catch { this.toast(`${liveNames[carrier]}已返回单号 ${result.corpBillid}；代打单暂未刷新，请稍后刷新页面。`); }
          return;
        }
        result = await this.store.createShipment(id, shipmentValues);
        this.toast(result.stockStatus === "有货"
          ? `已加入代打单（有货），并扣减 ${result.deductions.reduce((sum, item) => sum + item.quantity, 0)} 件库存`
          : "已加入代打单（缺货），库存未扣减");
      },
      "创建物流单",
      true,
    );
    queueMicrotask(() => {
      const form = this.dialog.querySelector("#workForm");
      const provider = form?.querySelector("#field-provider");
      const preset = form?.querySelector("#field-preset");
      const select = form?.querySelector("#field-customsCategoryId");
      const preview = form?.querySelector("#customsCategoryPreview");
      if (!provider || !preset || !select || !preview) return;
      const checkDestination = () => {
        const warning = form.querySelector("#destinationWarning");
        warning.textContent = destinationWarning(o, enabledPresets.find((item) => item.id === preset.value));
        warning.hidden = !warning.textContent;
      };
      const renderPresets = () => {
        const matching = enabledPresets.filter((item) => presetProviderName(item) === provider.value);
        const notice = form.querySelector("#shipmentModeNotice");
        const submit = form.querySelector('[type="submit"]');
        const carrier = liveProvider(provider.value);
        const takesend = carrier === "takesend";
        for (const key of ["fourpx", "jiehang"]) {
          const group = form.querySelector("#" + key + "Options");
          group.hidden = group.disabled = carrier !== key;
        }
        form.querySelector('[type="checkbox"]').checked = false;
        if (notice) {
          notice.hidden = takesend;
          notice.textContent = !provider.value ? "请选择物流公司。" : carrier
            ? `将向${liveNames[carrier]}提交真实订单。请核对收发件资料、商品申报和渠道权限，结果未知时请先查物流商后台。`
            : "这家物流商尚未接入正式打单，目前仅创建演练物流单。";
        }
        if (submit) submit.textContent = carrier ? `向${liveNames[carrier]}申请物流单号` : "创建演练物流单";
        const reviewText = form.querySelector("#shipmentReviewText");
        if (reviewText) reviewText.textContent = carrier
          ? `已核对发货资料，确认向${liveNames[carrier]}提交真实物流单，重复提交可能产生费用`
          : "已核对目的国、商品 SKU、数量、定制内容、报关品类及库存扣减规则";
        for (const key of ["warehouse", "weight", "customsCategoryId"]) {
          const input = form.querySelector(`#field-${key}`);
          if (input) {
            input.required = !takesend;
            const marker = input.closest(".form-field")?.querySelector("label span");
            if (marker) marker.hidden = takesend;
          }
        }
        for (const key of ["weight", "fee"]) {
          const input = form.querySelector(`#field-${key}`);
          if (input) {
            if (takesend) input.removeAttribute("min");
            else input.min = key === "weight" ? "1" : "0";
          }
        }
        const customsMissingNotice = form.querySelector("#customsMissingNotice");
        if (customsMissingNotice) customsMissingNotice.hidden = takesend;
        renderCustoms();
        preset.disabled = !provider.value;
        preset.innerHTML = options([
          ["", provider.value ? "请选择物流产品 / 方案" : "请先选择物流公司"],
          ...matching.map((item) => [item.id, `${item.name} · ${item.productCode || item.channel}`]),
        ], "");
        checkDestination();
      };
      const renderCustoms = () => {
        const selected = customsCategories.find((category) => category.id === select.value);
        preview.innerHTML = selected
          ? `<h3>本单报关信息</h3>${customsDeclarationGrid(selected)}`
          : '<p class="muted">选择报关品类后，这里会显示海关编码、材质、用途和欧盟代码。</p>';
        if (selected && ["fourpx", "jiehang"].includes(liveProvider(provider.value))) {
          preview.innerHTML += "<h3>实际申报明细（优先使用已启用的 SKU 资料）</h3>" +
            table(["英文申报名", "海关编码", "数量", "申报单价"], orderItems(o).map((item) => {
              const sku = this.data.skus.find((row) => row.enabled && item.sku && row.code === item.sku) || {};
              return `<tr><td>${esc(sku.englishName || selected.englishName)}</td><td>${esc(sku.hsCode || selected.hsCode)}</td><td>${esc(item.quantity)}</td><td>${esc(Number(sku.value || selected.value).toFixed(2))} ${esc(sku.currency || selected.currency)}</td></tr>`;
            }));
        }
      };
      select.addEventListener("change", renderCustoms);
      provider.addEventListener("change", renderPresets);
      preset.addEventListener("change", () => {
        form.querySelector('[type="checkbox"]').checked = false;
        checkDestination();
      });
      const battery = form.querySelector("#field-battery");
      const batteryType = form.querySelector("#field-batteryType");
      battery.addEventListener("change", () => { batteryType.required = battery.value === "Y"; });
      renderPresets();
      this.hydrateImages(form);
    });
  }
  warehouse() {
    const outcomeButtons = ["全部任务", "发货成功", "发货失败"].map((label, index) => {
      const value = index ? label : "";
      const count = this.data.tasks.filter((task) => !value || taskDispatchOutcome(task) === value).length;
      return `<button type="button" data-action="warehouse-outcome" data-id="${value}" aria-pressed="${(this.warehouseOutcome || "") === value}" class="${(this.warehouseOutcome || "") === value ? "active" : ""}">${label} <b>${count}</b></button>`;
    }).join("");
    const rows = this.data.tasks.filter(
      (t) =>
        this.matches({
          ...t,
          ...this.data.orders.find((o) => o.id === t.orderId),
        }) &&
        (!this.filter || t.status === this.filter) &&
        (!this.warehouseOutcome || taskDispatchOutcome(t) === this.warehouseOutcome),
    );
    const t = rows.find((t) => t.id === this.selection) || rows[0];
    const o = t && this.data.orders.find((o) => o.id === t.orderId);
    const taskShipment = t && this.data.shipments.find((row) => row.id === t.shipmentId);
    const actions = {
      待领取: "领取任务",
      拣货中: "完成拣货",
      待称重: "录入实际重量",
      待打印: "预览并打印",
      待交运: "确认交运",
    };
    return (
      this.heading(
        "仓库任务",
        btn("打印机设置", "printer") + btn("扫描 / 输入任务号", "scan"),
      ) +
      `<div class="status-chips warehouse-outcomes" aria-label="发货结果">${outcomeButtons}</div>` +
      `<div class="status-chips">${TASK_STATES.map((s) => `<button data-action="filter" data-id="${s}" class="${this.filter === s ? "active" : ""}">${s} <b>${this.data.tasks.filter((t) => t.status === s).length}</b></button>`).join("")}${btn("全部", "filter")}</div>` +
      this.panel(
        "仓库任务",
        this.toolbar() +
          table(
            [
              "任务号 / 订单",
              "商品 / SKU",
              "数量",
              "仓库",
              "状态",
              "领取人",
              "操作",
            ],
            rows.map((r) => {
              const order =
                this.data.orders.find((o) => o.id === r.orderId) || {};
              return `<tr class="${r.id === t?.id ? "selected-row" : ""}"><td>${esc(r.id)}<small>${esc(order.number)}</small></td><td>${esc(order.product)}<small>${esc(order.sku)}</small></td><td>${esc(order.quantity)}</td><td>${esc(r.warehouse)}</td><td>${tag(r.status)}${taskDispatchOutcome(r) ? `<small>${tag(taskDispatchOutcome(r))}</small>` : ""}${r.dispatchFailure && r.status !== "已交运" ? `<small>${esc(r.dispatchFailure.reason)}</small>` : ""}</td><td>${esc(r.owner || "未领取")}</td><td>${btn("任务详情", "select", r.id)}</td></tr>`;
            }),
          ),
      ) +
      (t
        ? this.panel(
            "当前任务详情",
            `<div class="task-detail"><div>${orderItems(o || {}).map((item) => `<h3>${esc(item.title)} × ${esc(item.quantity)}</h3><p>规格：<span class="item-specification">${esc(item.variation?.trim() ? item.variation : "未提供")}</span></p><p>定制内容：<span class="item-customization">${esc(item.customization?.trim() ? item.customization : "未填写")}</span></p><div class="row-actions">${item.imageFileId ? btn("查看大图", "view-image", item.imageFileId) : ""}</div>`).join("")}<p class="muted">${esc(t.id)} · ${esc(t.warehouse)} · ${esc(t.owner || "未领取")}</p><p>实际重量：<strong>${t.weight || "待称重"} g</strong></p>${t.dispatchFailure && t.status !== "已交运" ? `<p class="notice" role="status">发货失败 · ${esc(t.dispatchFailure.reason)}</p>` : ""}<div class="row-actions">${actions[t.status] ? btn(actions[t.status], "task-next", t.id, true) : tag(t.status)}${!["已取消", "已交运"].includes(t.status) ? btn(t.dispatchFailure ? "重试发货" : "发货", "ship-order", t.shipmentId) + btn("记录发货失败", "dispatch-failure", t.id) : ""}</div></div><div class="print-options"><article><strong>物流商官方原面单</strong><p>${taskShipment?.live ? `从${liveName(taskShipment)}正式接口获取原面单。` : "演练物流单无官方面单文件。"}</p>${taskShipment?.live ? officialPrintButton(taskShipment, this.labelSizes, false, this.takesendPaperOptions?.get(taskShipment.id)) : '<button class="action-button" disabled>未连接物流商</button>'}</article><article><strong>演练包裹 / 转运标签</strong><p>标明 DEMO，仅用于流程演练。</p>${taskShipment?.live ? "" : btn("预览演练标签", "print-label", t.id)}</article><article><strong>仓库拣货单</strong><p>核对 SKU、规格和数量，不自动推进状态。</p>${btn("预览拣货单", "print-picking", t.id)}</article></div></div>`,
          )
        : "")
    );
  }
  async taskNext(id) {
    const t = this.data.tasks.find((t) => t.id === id);
    if (t.status === "待称重")
      this.dialogForm(
        "录入实际重量",
        fields(
          [field("weight", "重量(g)", "number", { min: 1, required: true })],
          t,
        ),
        async (v) => {
          await this.store.advanceTask(id, v);
          this.toast("称重完成");
        },
        "保存重量",
      );
    else if (t.status === "待打印")
      this.printDocument(t.orderId, "仓库拣货单", id);
    else if (t.status === "待交运")
      this.confirm(
        "确认交运",
        `${this.data.shipments.find((row) => row.id === t.shipmentId)?.live ? "确认物流商官方面单已打印并贴在实物包裹上" : "确认该演练包裹已完成核对、称重和打印"}？确认后生成 Etsy 人工回填任务。`,
        async () => {
          await this.store.advanceTask(id, { confirmed: true });
          this.toast("已交运，人工回填任务已生成");
        },
      );
    else {
      await this.store.advanceTask(id);
      this.render();
      this.toast("任务状态已更新");
    }
  }
  printDocument(orderId, kind = "订单资料", taskId, template = {}) {
    const o = this.data.orders.find((o) => o.id === orderId);
    if (!o) return;
    const shipment = this.data.shipments.find(
      (s) => s.orderId === orderId && s.status !== "已取消",
    );
    const items = orderItems(o);
    const picking = kind === "仓库拣货单";
    const orderHeader = pickingOrderHeader(o);
    const products = picking
      ? pickingProducts(o)
      : table(["SKU", "商品名称", "规格", "定制内容", "数量"], items.map((i) => `<tr><td>${esc(i.sku || i.platformSku)}</td><td>${esc(i.title)}</td><td class="item-specification">${esc(i.variation?.trim() ? i.variation : "—")}</td><td class="item-customization">${esc(i.customization?.trim() ? i.customization : "—")}</td><td>${i.quantity}</td></tr>`));
    const declaration = shipment?.customsDeclaration;
    const customsBlock = declaration
      ? `<section class="print-customs"><h3>报关与税务信息</h3>${customsDeclarationGrid(declaration, shipment.vatTaxId || o.taxId)}</section>`
      : "";
    const content = picking ? orderHeader + products : `<div class="print-brand">上海哲誉实业有限公司 <small>EtsyShipping</small></div><h2>${esc(kind)}</h2><div class="demo-watermark">DEMO · 演练单据 · 不可用于真实寄递</div><p><strong>业务单号：</strong>${esc(o.number)}　<strong>平台单号：</strong>${esc(o.externalId)}</p><dl class="detail-grid"><dt>店铺</dt><dd>${esc(o.store)}</dd><dt>收件人</dt><dd>${esc(o.recipient)}</dd><dt>地址</dt><dd>${esc([o.address, o.address2, o.district, o.city, o.state, o.postal, o.country].filter(Boolean).join(" / "))}</dd><dt>物流号</dt><dd>${esc(shipment?.tracking || "未制单")}</dd></dl>${customsBlock}${products}<p><strong>礼品留言</strong></p><p class="gift-message">${esc(o.giftMessage?.trim() ? o.giftMessage : "未填写")}</p><p>备注：${esc(o.notes || "—")}</p><p>打印日期：${date(now())}　操作人：${esc(this.actor)}</p><p class="print-footer">拣货核对 □　数量核对 □　包裹复核 □</p>`;
    const html = `<div id="printSheet" class="print-sheet${picking ? " picking-sheet" : ""}">${content}</div><div class="print-controls">${btn("打开系统打印", "system-print")}${taskId ? '<label class="check-label"><input type="checkbox" name="printed" required>已在系统打印对话框完成打印</label>' : ""}${picking ? "" : '<p class="muted">浏览器无法知道打印是否成功；取消系统打印后请勿确认完成。</p>'}</div>`;
    const printMeta = picking ? "" : `<p class="muted">模板：${esc(template.name || kind)} · 版本：${esc(template.version || "1.0")} · 纸张偏好：${esc(template.paper || this.data.settings.paper)}（请在系统打印窗口选择相同纸张）</p>`;
    const printable = html.replace(
      '<p class="print-footer">',
      `<p>${esc(template.footer || "")}</p><p class="print-footer">`,
    );
    this.dialogForm(
      kind + "预览",
      printMeta + printable,
      taskId
        ? async () => {
            await this.store.advanceTask(taskId, { printed: true });
            this.toast("已确认打印，等待交运");
          }
        : null,
      "确认已打印",
      true,
    );
    queueMicrotask(() => {
      const sheet = this.dialog.querySelector("#printSheet");
      const button = this.dialog.querySelector('[data-action="system-print"]');
      const area = document.querySelector("#printArea");
      const previewImages = this.hydrateImages(sheet);
      let printCopy;
      const clearPrint = () => { if (printCopy && area.firstElementChild === printCopy) area.replaceChildren(); };
      area.replaceChildren();
      this.modalCleanup = clearPrint;
      button.addEventListener("click", async () => {
        if (picking && !sheet.querySelector("img")) { this.toast("此订单没有商品图片，请先补充图片。"); return; }
        button.disabled = true;
        button.textContent = "正在准备打印…";
        try {
          await previewImages;
          await this.hydrateImages(sheet);
          await Promise.all([...sheet.querySelectorAll("img")].map((image) => image.decode()));
          if (!sheet.isConnected || !this.dialog.open) return;
          const copy = sheet.cloneNode(true);
          copy.removeAttribute("id");
          printCopy = copy;
          area.replaceChildren(copy);
          await Promise.all([...copy.querySelectorAll("img")].map((image) => image.decode()));
          if (!sheet.isConnected || !this.dialog.open) { clearPrint(); return; }
          window.print();
        } catch {
          clearPrint();
          if (sheet.isConnected) this.toast("商品图片暂未加载成功，请检查网络后重新点击打印。");
        } finally {
          button.disabled = false;
          button.textContent = "打开系统打印";
        }
      });
    });
  }
  async printPickingDirect(orderId) {
    const order = this.data.orders.find((row) => row.id === orderId && !row.archived);
    if (!order) throw new Error("订单不存在或已经删除。");
    const area = document.querySelector("#printArea");
    this.releaseImages(area);
    area.innerHTML = `<div class="print-sheet picking-sheet">${pickingOrderHeader(order)}${pickingProducts(order)}</div>`;
    try {
      const images = [...area.querySelectorAll("img")];
      if (!images.length) throw new Error("此订单没有商品图片，请先补充图片。");
      await this.hydrateImages(area);
      await Promise.all(images.map((image) => image.decode()));
      window.print();
    } catch (error) {
      throw new Error(error.message === "此订单没有商品图片，请先补充图片。"
        ? error.message
        : "商品图片暂未加载成功，请检查网络后重新打印。");
    } finally {
      this.releaseImages(area);
      area.replaceChildren();
    }
  }
  trackingRows() {
    const orders = new Map(this.data.orders.map((o) => [o.id, o]));
    return this.data.shipments.filter((s) => {
      const order = orders.get(s.orderId) || {};
      return (!this.filter || s.status === this.filter) &&
        (matchesShipmentSearch(order, s, this.query) || this.matches({ ...order, ...s }));
    });
  }
  tracking() {
    const rows = this.trackingRows();
    const orders = new Map(this.data.orders.map((o) => [o.id, o]));
    return (
      this.heading(this.filter === "运输异常" ? "异常件" : "物流状态与异常", btn("导出运费核算表", "export-freight")) +
      this.panel(
        this.filter === "运输异常" ? "异常件列表" : "物流订单",
        this.toolbar(
          `<label>物流状态<select id="statusFilter">${options(["", "待交运", "运输中", "运输异常", "已签收", "已取消"], this.filter)}</select></label>`,
          "搜索订单号、收货地址、顾客姓名或物流单号",
        ) +
          freightSummary(rows) +
          table(
            ["业务单号 / 顾客", "物流商", "收货渠道", "物流单号 / 尾程", "运费", "其他费用", "费用合计", "实重", "材积重", "结算重", "仓库 / 状态", "最新物流信息", "操作"],
            rows.map((s) => {
              const o = orders.get(s.orderId);
              const sync = s.carrierSync, latest = sync?.scans?.[0];
              const lastMile = lastMileNumber(s);
              const billName = s.live?.provider === "takesend" ? "泰嘉发货单号" : liveBillName(s);
              const latestText = latest?.text || (s.live ? (sync?.checkedAt ? "暂无承运商轨迹" : "尚未同步轨迹") : s.events?.[0]?.text || s.exception || "暂无轨迹");
              return `<tr><td>${esc(o?.number)}<small>${esc(o?.buyerName || o?.recipient)}</small><small>${esc(o?.store)} · ${esc(o?.country)}</small></td>
                <td>${esc(s.provider)}</td><td>${esc(s.presetName || s.channel)}${s.presetName && s.channel !== s.presetName ? `<small>${esc(s.channel)}</small>` : ""}</td>
                <td class="shipping-numbers">${s.live ? `<small>${billName}</small>${esc(s.live.corpBillid)}
                  ${s.tracking && s.tracking !== s.live.corpBillid && s.tracking !== lastMile ? `<small>运单号　${esc(s.tracking)}</small>` : ""}
                  <small>国外尾程 ${esc(sync?.carrier)}</small>${lastMile ? `<strong class="last-mile">${esc(lastMile)}</strong>` : "暂未返回"}` : esc(s.tracking)}</td>
                <td>${s.live ? `<strong>${esc(billLabel(s))}</strong>` : "演练单"}<small>预计 ${s.fee ? "CNY " + esc(s.fee) : "未填写"}</small>
                  ${sync?.bill && sync.bill.checkedAt !== sync.checkedAt ? "<small>沿用上次账单</small>" : ""}</td>
                <td>${sync?.bill?.extra !== undefined ? `${esc(sync.bill.currency)} ${esc(sync.bill.extra)}` : "—"}</td>
                <td>${sync?.bill ? `<strong>${esc(sync.bill.currency)} ${esc(sync.bill.total)}</strong>` : "—"}</td>
                <td class="muted">未返回</td><td class="muted">未返回</td>
                <td>${sync?.bill?.settlementKg ? `${esc(sync.bill.settlementKg)} kg` : sync?.chargeGrams ? `${esc(sync.chargeGrams)} g` : "—"}</td>
                <td>${esc(s.warehouse)}<small>${tag(s.status)}</small></td>
                <td class="latest-scan">${esc(latestText)}<small>${esc([latest?.time, latest?.location].filter(Boolean).join(" · "))}</small>
                  ${sync?.issues?.length ? `<small>${esc(sync.issues.join("，"))}</small>` : ""}
                  ${s.live && (latest || sync?.bill) ? `<details><summary>轨迹与运费明细</summary>${carrierDetails(s)}</details>` : ""}</td>
                <td><div class="row-actions">${syncButton(s)}${btn("查看详情", "shipment", s.id)}</div></td></tr>`;
            }),
          ),
      )
    );
  }
  shipment(id) {
    const s = this.data.shipments.find((s) => s.id === id);
    if (!s) return;
    const canCancel = this.data.orders.some((order) => order.id === s.orderId && order.status === "仓库处理中");
    const actions = s.status === "已取消" ? "" : btn("人工同步 / 处理异常", "tracking-event", id) +
      (s.live ? syncButton(s, "sync-shipment-details") + btn(`从${liveName(s)}刷新追踪号`, "refresh-live-tracking", id) +
        officialPrintButton(s, this.labelSizes, false, this.takesendPaperOptions?.get(s.id)) +
        (canCancel ? btn(`撤销${liveName(s)}并退回待选择物流`, "cancel-live-shipment", id) : "")
        : btn("取消演练物流单", "cancel-shipment", id));
    this.dialogForm(
      "物流详情 · " + (s.tracking || s.live?.corpBillid || "待生成"),
      `<dl class="detail-grid"><dt>物流商</dt><dd>${esc(s.provider)}</dd><dt>物流渠道</dt><dd>${esc(s.channel)}</dd><dt>状态</dt><dd>${tag(s.status)}</dd><dt>重量</dt><dd>${s.weight} g</dd>${s.live ? `<dt>${liveBillName(s)}</dt><dd>${esc(s.live.corpBillid)}</dd><dt>追踪号</dt><dd>${esc(s.tracking || "暂未生成")}</dd>` : ""}</dl>${s.live?.customerNumber ? `<p class="muted">${liveName(s)}客户订单号：${esc(s.live.customerNumber)}</p>` : ""}${s.customsDeclaration ? `<h3>报关与税务信息</h3>${customsDeclarationGrid(s.customsDeclaration, s.vatTaxId)}` : ""}<div class="detail-actions">${actions}</div>${s.live ? carrierDetails(s) : ""}<p class="notice">${s.live ? "本单已正式提交。请使用国外尾程单号回填 Etsy。物流商确认撤单后，订单才会退回待选择物流。" : "本单未发送给物流商；轨迹由人工录入，自动同步需连接真实物流服务。"}</p><h3>工作区记录</h3><ol class="timeline">${s.events.map((e) => `<li><strong>${esc(e.text)}</strong><span>${date(e.at)} · ${esc(e.location || "未填写位置")}</span></li>`).join("") || "<li>暂无物流事件</li>"}</ol>`,
      null,
      "",
      true,
    );
    this.bindDialogActions();
  }
  async loadReferenceRates(force = false) {
    if (this.rateLoading || (!force && this.referenceRates?.expires > Date.now())) return;
    this.rateLoading = true;
    this.rateError = "";
    try {
      const result = await this.request("/api/exchange-rates");
      if (!result?.date || !result.rates) throw new Error("无法读取汇率");
      this.referenceRates = { ...result, expires: Date.now() + 3600000 };
    } catch {
      this.rateError = "参考汇率暂不可用，可在订单中手动填写";
    } finally {
      this.rateLoading = false;
      if (this.active && this.page === "returns" && !this.returnHistory) this.renderKeepingSearch();
    }
  }
  storeFreightSettlement() {
    const mode = this.freightPeriodMode || "month";
    const period = mode === "week" ? this.freightPeriodWeek || currentFreightPeriod("week")
      : this.freightPeriodMonth || currentFreightPeriod("month");
    const report = storeFreightReport(this.data.orders, this.data.shipments, this.freightStoreName || "", mode, period);
    const totals = report.amounts.map((amount) =>
      `<strong>${esc(amount.currency)} ${esc(amount.total)}</strong>`).join("　");
    const rows = report.rows.map((row) => `<tr data-freight-shipment="${esc(row.shipment.id)}">
      <td>${esc(row.createdAt)}<small>${esc(row.order.store)}</small><button type="button" class="cell-link" data-action="order" data-id="${esc(row.order.id)}">${esc(row.order.externalId || row.order.number)}</button></td>
      <td>${esc(row.shipment.provider || liveName(row.shipment))} · ${esc(row.shipment.channel || "")}
        <small>${esc(row.shipment.live.corpBillid || "未返回公司单号")}</small></td>
      <td>${row.billed ? `${esc(row.currency)} ${esc(row.freight || "—")}` : "—"}</td>
      <td>${row.billed ? esc(row.extra || "—") : "—"}</td>
      <td>${row.billed ? `<strong>${esc(row.currency)} ${esc(row.total)}</strong>` : "—"}</td>
      <td>${esc(row.status)}${row.bill?.checkedAt ? `<small>账单获取 ${date(row.bill.checkedAt)}</small>` : ""}
        ${!row.billed && row.shipment.live.provider !== "jiehang" ? btn("同步运费", "sync-shipment", row.shipment.id) : ""}</td></tr>`);
    return this.panel("店铺代垫运费对账",
      `<div class="freight-settlement-controls">
        <label>店铺名称<input id="freightStoreName" type="text" value="${esc(this.freightStoreName || "")}" placeholder="输入完整店铺名" autocomplete="off" maxlength="120"></label>
        <label>统计周期<select id="freightPeriodMode">${options([["week", "按周"], ["month", "按月"]], mode)}</select></label>
        <label>${mode === "week" ? "选择周" : "选择月份"}<input id="freightPeriodValue" type="${mode}" value="${esc(period)}"></label>
      </div>
      <div class="freight-settlement-summary"><span>按物流单申请日期（日本时间）：${esc(report.label)} · ${report.rows.length} 笔 · 已出账 ${report.billed} 笔 · 待补 ${report.pending} 笔</span>
        <span>已确认应收 ${totals || "—"}</span></div>
      <div class="freight-settlement-table">${report.store
        ? report.rows.length ? table(["申请日期 / 订单", "物流商 / 公司单号", "运费", "其他费用", "应收（账单合计）", "账单状态"], rows)
          : empty("本期没有匹配的物流单", "请核对完整店铺名和统计周期。")
        : empty("输入店铺名开始对账", "按完整店铺名精确匹配，避免合并其他店铺费用。")}</div>
      <p class="profit-note">应收按物流商返回的费用合计计算，包含运费和其他费用，不加价；未出账的物流单暂不计入应收。不同账单币种分别合计，不自动换汇。可导出明细给业务员核对。</p>`,
      report.store && report.rows.length ? btn("导出本期对账 CSV", "export-store-freight") : "");
  }
  profits() {
    const reference = this.referenceRates;
    const byOrder = new Map();
    for (const s of this.data.shipments) {
      if (s.status === "已取消") continue;
      if (!byOrder.has(s.orderId)) byOrder.set(s.orderId, []);
      byOrder.get(s.orderId).push(s);
    }
    let count = 0, total = 0n;
    const rows = [];
    for (const o of this.data.orders) {
      if (o.archived || o.status === "已取消") continue;
      const shipments = byOrder.get(o.id) || [];
      if (!matchesShipmentSearch(o, null, this.query) && !shipments.some((s) => matchesShipmentSearch(o, s, this.query))) continue;
      const p = orderProfit(o, shipments, reference?.rates);
      if (p.profit != null) { count++; total += p.profit; }
      const rate = p.rates[o.currency];
      const rateHint = o.currency === "CNY" ? "" : rate
        ? `${o.profitInputs?.rates?.[o.currency] ? "已锁定结汇汇率" : "参考汇率×95%"} ${esc(Number(rate))}` : "待填汇率";
      const sync = p.parcels.filter((s) => !s.carrierSync?.bill && s.live.provider !== "jiehang");
      const source = p.complete ? (p.parcels.some((s) => s.carrierSync.bill.checkedAt !== s.carrierSync.checkedAt) ? "沿用上次账单" : "物流商账单")
        : p.shipping != null ? "手动录入" : p.parcels.length ? "待出账" : "暂无账单";
      const earnings = p.profit == null ? `<span class="muted">待补${p.missing.join("、")}</span>`
        : `<strong class="profit-value ${p.profit < 0n ? "loss" : ""}">${yuan(p.profit)}</strong>`;
      rows.push(`<tr data-profit-order="${esc(o.id)}">
        <td><button type="button" class="cell-link" data-action="order" data-id="${esc(o.id)}">${esc(o.externalId || o.number)}</button>
          <small>${esc(o.store)} · ${esc(o.buyerName || o.recipient)}</small></td>
        <td>${esc(o.currency)} ${esc(p.received)}<small>${o.profitInputs?.received != null ? "实际收款" : "税前订单金额"}</small></td>
        <td>${yuan(p.platformFee)}<small>平台手续费 ${esc(p.platformFeeRate)}%</small></td>
        <td>${yuan(p.adFee)}<small>广告费预估 ${esc(p.adFeeRate)}%</small></td>
        <td><strong>${yuan(p.netIncome)}</strong><small>${rateHint}${p.income == null ? "" : ` · 扣费前 ${yuan(p.income)}`}</small></td>
        <td>${yuan(p.shipping)}<small>${source}</small>${sync.map((s) => `<button type="button" class="cell-link" data-action="sync-shipment" data-id="${esc(s.id)}">同步运费${sync.length > 1 ? " " + esc(s.live.corpBillid) : ""}</button>`).join("")}</td>
        <td>${p.cost == null ? '<span class="muted">未填写</span>' : yuan(p.cost)}</td>
        <td>${earnings}</td>
        <td><div class="row-actions">${btn(p.cost == null ? "填写成本" : "编辑核算", "edit-profit", o.id, p.cost == null)}</div></td></tr>`);
    }
    const fx = [reference && `欧洲央行参考汇率 × 95% 预估结汇 · ${esc(reference.date)}`, this.rateError || (!reference && "正在读取参考汇率…")].filter(Boolean).join(" · ");
    return this.heading("订单利润", btn("人工回填记录", "return-history")) +
      this.storeFreightSettlement() +
      this.panel("逐单核算", this.toolbar(`<div class="profit-rate">${fx} ${btn("更新汇率", "refresh-rates")}</div>`,
        "搜索订单号、店铺、顾客姓名、地址或物流单号") +
        `<div class="profit-summary"><span>当前筛选 ${rows.length} 笔　已核算 ${count} 笔　待补全 ${rows.length - count} 笔</span>
          <span>已核算利润合计　<strong class="profit-value ${total < 0n ? "loss" : ""}">${count ? yuan(total) : "—"}</strong></span></div>
          <div class="profit-table">${rows.length ? table(["订单 / 店铺", "订单金额原币", "平台手续费", "广告费预估", "预估到账人民币", "物流运费", "产品成本", "利润", "操作"], rows)
            : empty("没有符合条件的订单", this.query ? "请检查搜索内容或清空搜索。" : "导入订单后即可逐笔核算利润。")}</div>
          <p class="profit-note">预估到账人民币 = 税前订单金额 × 75% ×（当前参考汇率 × 95%）；其中平台手续费按 16%、广告费暂按 9% 估算，合计扣费 25%。利润再减物流运费和产品成本。若手填金额已扣费用，可将对应比例改为 0。</p>`);
  }
  editProfit(id) {
    const order = this.data.orders.find((o) => o.id === id);
    if (!order) throw new Error("订单不存在。");
    const current = orderProfit(order, this.data.shipments, this.referenceRates?.rates);
    const codes = Object.keys(current.rates);
    const saved = order.profitInputs || {};
    const editedRates = new Set();
    const inputs = (values) => profitInputs({
      cost: values.cost, received: values.received, freight: current.complete ? undefined : values.freight,
      platformFeeRate: values.platformFeeRate, adFeeRate: values.adFeeRate,
      rates: Object.fromEntries(codes.filter((code) => editedRates.has(code) || saved.rates?.[code] != null)
        .map((code) => [code, values["rate" + code]])),
    });
    this.dialogForm("订单核算 · " + (order.externalId || order.number),
      `<p>${esc(order.store)} · ${esc(order.buyerName || order.recipient)}　${esc(order.product)} × ${esc(order.quantity)}</p>
      ${fields([
        field("cost", "整单产品成本（人民币）", "number", { min: 0 }),
        field("received", `实际成交额（${order.currency}，未扣费用，选填）`, "number", { min: 0 }),
        field("platformFeeRate", "平台手续费（%，默认 16）", "number", { min: 0, max: 100, step: 0.01 }),
        field("adFeeRate", "广告费预估（%，默认 9；合计扣费 25）", "number", { min: 0, max: 100, step: 0.01 }),
        ...codes.map((code) => field("rate" + code, `1 ${code} 折合人民币`, "number", { min: 0 })),
        ...(!current.complete ? [field("freight", "整单物流运费（人民币，选填）", "number", { min: 0 })] : []),
      ], { ...saved, platformFeeRate: current.platformFeeRate, adFeeRate: current.adFeeRate, ...Object.fromEntries(codes.map((code) => ["rate" + code, current.rates[code]])) })}
      <p class="muted">成交额留空时按税前金额 ${esc(order.currency)} ${esc(order.amount)} 计算。默认先扣 25% 再按参考汇率的 95% 换算；手动修改汇率后会锁定，清空已锁定汇率可恢复自动估算。手填汇率不再乘 95%。若填写的金额已扣费用，请将对应比例设为 0。${current.complete ? "运费取自物流商账单。" : "账单齐全后自动采用物流商运费。"}成本未填时暂不计算利润。</p>
      <div class="profit-preview" role="status" id="profitPreview"></div>`,
      async (values) => {
        await this.store.saveOrderProfit(id, inputs(values));
        this.toast("订单核算已保存");
      }, "保存核算");
    queueMicrotask(() => {
      const form = this.dialog.querySelector("#workForm");
      const preview = form.querySelector("#profitPreview");
      const update = () => {
        try {
          const draft = inputs(Object.fromEntries(new FormData(form)));
          const p = orderProfit({ ...order, profitInputs: draft }, current.parcels, this.referenceRates?.rates);
          preview.textContent = `扣费前 ${yuan(p.income)}　平台费 ${yuan(p.platformFee)}　广告费 ${yuan(p.adFee)}　预估到账 ${yuan(p.netIncome)}　运费 ${yuan(p.shipping)}　成本 ${yuan(p.cost)}　利润 ${p.profit == null ? "待补" + p.missing.join("、") : yuan(p.profit)}`;
        } catch (error) { preview.textContent = error.message; }
      };
      form.addEventListener("input", (event) => {
        const code = event.target.name?.slice(4);
        if (event.target.name?.startsWith("rate") && codes.includes(code)) editedRates.add(code);
        update();
      });
      form.elements.cost.focus();
      update();
    });
  }
  returns() {
    const orders = new Map(this.data.orders.map((o) => [o.id, o]));
    const shipments = new Map(this.data.shipments.map((s) => [s.id, s]));
    const rows = this.data.returns.flatMap((r) => {
      const o = orders.get(r.orderId), s = shipments.get(r.shipmentId);
      if (!o || !s || s.orderId !== o.id || s.status === "已取消" || !matchesShipmentSearch(o, s, this.query)) return [];
      const number = lastMileNumber(s);
      const buyer = o.buyerName || o.recipient;
      const recipient = o.recipient && o.recipient !== buyer ? `<small>收件人　${esc(o.recipient)}</small>` : "";
      const tracking = number ? `<strong class="last-mile">${esc(number)}</strong>` :
        `<span class="muted">${s.live ? "等待尾程单号" : "演练单，不可复制"}</span>`;
      const copy = number ? btn("复制资料", "copy-return", r.id, true) : s.live ? syncButton(s) : "";
      const confirm = r.status === "待回填" ? (number || !s.live ? btn(s.live ? "确认已人工填写" : "确认演练", "confirm-return", r.id) : "") : esc(r.actor);
      return [`<tr data-return-shipment="${esc(s.id)}"><td>${esc(o.number)}<small>${esc(o.externalId)}</small><small>${esc(o.store)}</small></td>
        <td>${esc(buyer)}${recipient}<small>${esc(orderAddress(o))}</small></td>
        <td>${esc(s.carrierSync?.carrier || s.provider)}${s.live ? `<small>发货运单号　${esc(s.tracking || "待返回")}</small>` : ""}</td>
        <td class="return-tracking">${tracking}<small class="number-check" role="status" hidden>正在同步单号…</small><div class="row-actions">${copy}</div></td>
        <td>${tag(r.status)}</td><td><div class="row-actions">${confirm}</div></td></tr>`];
    });
    return this.heading("人工回填记录", btn("返回订单利润", "return-history")) +
      `<div class="notice">${this.store.cloud ? "本页在前台时，每 5 分钟自动同步待回填包裹的发货运单号和尾程单号。" : ""}「复制资料」只复制尾程单号，请到店铺手动填写。</div>` +
      this.panel("人工回填任务",
        this.toolbar(`<span class="muted" role="status">共 ${rows.length} 笔</span>`, "搜索订单号、收货地址、顾客姓名或物流单号") +
        (rows.length ? table(["订单号 / 店铺", "顾客 / 收货地址", "承运商 / 运单号", "正确追踪号（国外尾程）", "回填状态", "操作"], rows)
          : empty(this.query ? "没有匹配的回填任务" : "暂无回填任务", this.query ? "请检查订单号、地址或姓名，或清空搜索。" : "确认发货后，订单会出现在这里。")));
  }
  catalogPage() {
    const key = this.tab;
    return (
      this.heading("业务设置") +
      this.catalogTabs(
        ["craftCategories", "stores", "warehouses", "presets", "skus", "customsCategories", "templates", "prices"],
        key,
      ) +
      this.catalog(key)
    );
  }
  inventoryPage() {
    const rows = this.data.inventory.filter((row) => this.matches(row));
    const records = rows.length
      ? `<div class="inventory-record-list">${rows.map((row) => `
          <article class="inventory-record">
            <div class="inventory-record-image">${row.imageFileId
              ? `<img data-image-file="${esc(row.imageFileId)}" alt="SKU ${esc(row.sku)} 的商品图片">`
              : "<span>无图片</span>"}</div>
            <dl class="inventory-record-data">
              <div><dt>SKU</dt><dd>${esc(row.sku)}</dd></div>
              <div><dt>库存数量</dt><dd>${esc(row.quantity)}</dd></div>
            </dl>
            <div class="inventory-record-actions">
              ${btn("补充数量", "add-inventory", row.id, true)}
              ${btn("修改", "edit-catalog", `inventory:${row.id}`)}
              ${deleteInventoryButton(row)}
            </div>
          </article>`).join("")}</div>`
      : this.query
        ? empty("没有匹配的库存 SKU", "请检查 SKU 拼写，或清空搜索查看全部库存记录。")
        : empty("还没有库存记录", "点击“上传库存”，逐条填写 SKU、库存数量和可选图片。");
    return this.heading("库存", btn("上传库存", "new-catalog", "inventory", true)) +
      this.panel("库存记录", this.toolbar(`<span class="muted" role="status">已显示 ${rows.length} / ${this.data.inventory.length} 条库存</span>`) + records);
  }
  catalogTabs(keys, selected) {
    return `<nav class="subtabs" aria-label="资料分类">${keys.map((key) => `<button data-action="catalog" data-id="${key}" class="${selected === key ? "active" : ""}" aria-current="${selected === key ? "page" : "false"}">${esc(catalogs[key].title)}</button>`).join("")}</nav>`;
  }
  catalog(key) {
    const cfg = catalogs[key];
    const fs = (key === "presets" ? cfg.fields.filter((field) => field.key !== "providerName") : cfg.fields).slice(0, 5);
    const rows = key === "craftCategories"
      ? this.data[key].filter((row) => !row.parentId).flatMap((parent) => [parent, ...this.data[key].filter((row) => row.parentId === parent.id)]).filter((row) => this.matches(row))
      : this.data[key].filter((row) => this.matches(row));
    const catalogCell = (row, definition) => {
      if (key === "craftCategories" && definition.key === "name")
        return `<span class="${row.parentId ? "catalog-child-name" : "catalog-parent-name"}">${esc(row.name)}</span>`;
      if (key === "craftCategories" && definition.key === "parentId")
        return esc(this.data.craftCategories.find((parent) => parent.id === row.parentId)?.name || "一级分类");
      if (key === "inventory" && definition.key === "sku")
        return `<div class="inventory-sku-cell">${row.imageFileId ? `<img class="inventory-thumb" data-image-file="${esc(row.imageFileId)}" alt="${esc(row.sku)} 库存图片">` : '<span class="inventory-thumb inventory-thumb-empty">无图</span>'}<strong>${esc(row.sku)}</strong></div>`;
      if (key === "presets" && definition.key === "provider")
        return esc(presetProviderName(row));
      return esc(row[definition.key] ?? "—");
    };
    const inventory = key === "inventory";
    return this.panel(
      cfg.title,
      this.toolbar() +
        table(
          [...fs.map((f) => esc(f.label)), ...(inventory ? [] : ["状态"]), "操作"],
          rows.map(
            (r) =>
              `<tr>${fs.map((f) => `<td>${catalogCell(r, f)}</td>`).join("")}${inventory ? "" : `<td>${tag(r.enabled ? "启用" : "停用")}</td>`}<td><div class="row-actions">${key === "craftCategories" && !r.parentId && r.enabled ? btn("新建下级分类", "new-subcategory", r.id) : ""}${btn(inventory ? "更新库存" : "编辑", "edit-catalog", key + ":" + r.id)}${inventory ? deleteInventoryButton(r) : btn(r.enabled ? "停用" : "启用", "toggle-catalog", key + ":" + r.id)}${key === "craftCategories" && r.id !== "CRAFT-UNCATEGORIZED" ? deleteCraftCategoryButton(r) : ""}${key === "templates" ? btn("预览", "template-preview", r.id) : ""}</div></td></tr>`,
          ),
        ),
      btn("导出 CSV", "export-catalog", key) +
        (key === "prices" ? btn("导入价格", "import-prices") : "") +
        btn("新建" + cfg.singular, "new-catalog", key, true),
    );
  }
  catalogForm(key, id, initial = {}) {
    if (key === "inventory") return this.inventoryForm(id);
    const cfg = catalogs[key];
    const row = this.data[key].find((r) => r.id === id);
    const values = { ...initial, ...(row || {}) };
    const definitions = key === "craftCategories" ? cfg.fields.map((definition) => {
      if (definition.key !== "parentId") return definition;
      const hasChildren = id && this.data.craftCategories.some((category) => category.parentId === id);
      const parents = this.data.craftCategories.filter((category) => !category.parentId && category.id !== id && (category.enabled || category.id === values.parentId));
      return { ...definition, options: [["", "无（一级分类）"], ...(hasChildren ? [] : parents.map((category) => [category.id, category.name]))] };
    }) : key === "presets" ? cfg.fields.map((definition) => definition.key === "labelTemplate"
      ? { ...definition, type: "select", options: [["", "不使用自定义模板"], ...this.data.templates.filter((template) => template.enabled).map((template) => [template.id, template.name])] }
      : definition) : cfg.fields;
    this.dialogForm(
      row ? "编辑" + cfg.singular : initial.parentId ? "新建下级分类" : "新建" + cfg.singular,
      fields(definitions, values),
      async (v) => {
        await this.store.saveCatalog(key, v, id);
        this.toast("资料已保存");
      },
      "保存",
      true,
    );
    if (key === "presets") queueMicrotask(() => {
      const form = this.dialog.querySelector("#workForm");
      const provider = form?.querySelector("#field-provider");
      const providerName = form?.querySelector("#field-providerName");
      if (!provider || !providerName) return;
      const toggleProviderName = () => {
        const other = provider.value === "其他";
        providerName.closest(".form-field").hidden = !other;
        providerName.disabled = !other;
        providerName.required = other;
        if (!other) providerName.value = "";
      };
      provider.addEventListener("change", toggleProviderName);
      toggleProviderName();
    });
  }
  inventoryForm(id) {
    const row = this.data.inventory.find((item) => item.id === id);
    let pendingFile = null, pendingId = "", previewUrl = "";
    const imageFileId = row?.imageFileId || "";
    this.dialogForm(
      row ? "修改库存" : "上传库存",
      fields(catalogs.inventory.fields, row || {}) +
        `<section class="inventory-image-field"><label for="inventoryImageUpload">商品图片（可选）</label><input type="hidden" id="inventoryImageFileId" name="imageFileId" value="${esc(imageFileId)}"><div class="inventory-image-editor"><div class="inventory-image-preview">${imageFileId ? `<img data-image-file="${esc(imageFileId)}" alt="${esc(row.sku)} 库存图片">` : '<span>暂无图片</span>'}</div><div><input id="inventoryImageUpload" type="file" accept="image/png,image/jpeg"><p class="muted" id="inventoryImageStatus" role="status">支持 PNG 或 JPEG，单张不超过 5 MB；较大图片保存前会自动优化。</p><button type="button" class="action-button" id="removeInventoryImage" ${imageFileId ? "" : "hidden"}>移除图片</button></div></div></section>`,
      async (values) => {
        const previous = row?.imageFileId || "";
        let uploaded = false;
        try {
          if (pendingFile && values.imageFileId === pendingId) {
            await this.fileDb("put", { id: pendingId, name: pendingFile.name, blob: pendingFile });
            uploaded = true;
          }
          await this.store.saveCatalog("inventory", values, id);
          if (previous && previous !== values.imageFileId) await this.fileDb("delete", previous);
          this.toast("库存已更新，可到代打单刷新缺货订单");
        } catch (error) {
          if (uploaded) await this.fileDb("delete", pendingId).catch(() => {});
          throw error;
        }
      },
      "保存",
      true,
    );
    queueMicrotask(() => {
      const form = this.dialog.querySelector("#workForm");
      if (!form) return;
      const hidden = form.querySelector("#inventoryImageFileId");
      const input = form.querySelector("#inventoryImageUpload");
      const preview = form.querySelector(".inventory-image-preview");
      const remove = form.querySelector("#removeInventoryImage");
      const submit = form.querySelector('[type="submit"]');
      const status = form.querySelector("#inventoryImageStatus");
      const imageHelp = status.textContent;
      const showImage = (src, alt) => {
        this.releaseImages(preview);
        preview.innerHTML = src ? `<img src="${esc(src)}" alt="${esc(alt)}">` : "<span>暂无图片</span>";
        this.enhanceImages(preview);
        remove.hidden = !src;
      };
      input.addEventListener("change", async () => {
        const file = input.files[0];
        if (!file) return;
        input.disabled = true;
        submit.disabled = true;
        status.textContent = "正在优化图片…";
        try {
          validateOrderImage(file);
          const prepared = await prepareOrderImage(file);
          if (!form.isConnected) return;
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          previewUrl = URL.createObjectURL(prepared);
          pendingFile = prepared;
          pendingId = `INVIMG-${crypto.randomUUID()}`;
          hidden.value = pendingId;
          showImage(previewUrl, prepared.name);
          status.textContent = prepared !== file ? "图片已自动优化，等待保存。" : imageHelp;
          if (prepared !== file) this.toast("图片较大，已自动优化后等待保存");
        } catch (error) {
          status.textContent = imageHelp;
          this.toast(error.message);
        } finally {
          input.disabled = false;
          submit.disabled = false;
        }
        input.value = "";
      });
      remove.addEventListener("click", () => {
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = "";
        pendingFile = null;
        pendingId = "";
        hidden.value = "";
        showImage("", "");
      });
      this.dialog.addEventListener("close", () => {
        if (previewUrl) URL.revokeObjectURL(previewUrl);
      }, { once: true });
      this.hydrateImages(preview);
    });
  }
  auditTable(rows) {
    return table(
      ["时间", "操作人", "动作", "对象", "说明"],
      rows.map(
        (a) =>
          `<tr><td>${date(a.at)}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td><td>${esc(a.target)}</td><td>${esc(a.detail || "—")}</td></tr>`,
      ),
    );
  }
  async loadLogisticsProviders(force = false) {
    if (!this.apiAdmin || (this.logisticsLoading && !force)) return;
    this.logisticsLoading = true;
    this.logisticsError = "";
    if (this.page === "logistics") this.render();
    try {
      const result = await this.request("/api/logistics");
      if (!Array.isArray(result.providers)) throw new Error("物流账号状态格式无效。");
      this.logisticsProviders = result.providers;
      this.logisticsLoaded = true;
    } catch (error) {
      this.logisticsError = error.message;
    } finally {
      this.logisticsLoading = false;
      if (this.page === "logistics") this.render();
    }
  }
  logisticsPage() {
    const providers = this.logisticsProviders.length ? this.logisticsProviders : logisticsDefaults;
    const cards = providers.map((provider) => {
      const required = provider.fields.filter((field) => field.required).map((field) => field.label).join("、");
      const links = [
        provider.loginUrl ? `<a class="action-button" href="${esc(provider.loginUrl)}" target="_blank" rel="noopener noreferrer">打开官网后台</a>` : "",
        provider.docsUrl ? `<a class="action-button" href="${esc(provider.docsUrl)}" target="_blank" rel="noopener noreferrer">查看官方文档</a>` : "",
      ].join("");
      const discover = this.apiAdmin && provider.configured && ["jiehang", "fourpx"].includes(provider.id)
        ? btn("查询并添加渠道", "logistics-channels", provider.id) : "";
      return `<article class="logistics-card"><div class="logistics-card-head"><div><h2>${esc(provider.name)}</h2><p>${esc(provider.guide)}</p></div>${tag(provider.configured ? "已配置" : "待配置")}</div><dl class="logistics-summary"><dt>接入范围</dt><dd>${["fourpx", "takesend"].includes(provider.id) ? "正式制单、轨迹和费用查询" : provider.id === "jiehang" ? "正式制单和轨迹查询，快件费用待确认" : "仅演练制单"}</dd><dt>必需凭证</dt><dd>${esc(required || "请联系物流商确认")}</dd><dt>最近更新</dt><dd>${provider.updatedAt ? date(provider.updatedAt) : "尚未保存"}</dd></dl><div class="logistics-card-actions">${links}${discover}${this.apiAdmin ? btn(provider.configured ? "更新 API 凭证" : "配置 API 凭证", "logistics-edit", provider.id, !provider.configured) : ""}</div></article>`;
    }).join("");
    const notice = !this.apiAdmin
      ? '<p class="notice" role="status">当前是本机演练模式。物流 API 凭证只能由部署后的站点管理员保存，且不会进入浏览器备份。</p>'
      : this.logisticsError
        ? `<p class="notice logistics-error" role="alert">无法读取物流账号状态：${esc(this.logisticsError)} ${btn("重试", "logistics-refresh")}</p>`
        : '<p class="notice" role="status">“已配置”表示已保存凭证，具体渠道和查询权限仍需实测。密钥由服务端加密保存，页面不回显明文。</p>';
    return this.heading("物流账号", this.apiAdmin ? btn("刷新状态", "logistics-refresh") : "") +
      notice + (this.logisticsLoading ? '<div class="empty-state compact"><h2>正在读取物流账号状态…</h2></div>' : `<section class="logistics-grid" aria-label="物流 API 账号">${cards}</section>`);
  }
  async logisticsChannels(id) {
    const provider = this.logisticsProviders.find((row) => row.id === id);
    const { channels } = await this.request("/api/live-shipment", {
      method: "POST", body: JSON.stringify({ action: "channels", provider: id }),
    });
    const existing = new Set(this.data.presets.filter((p) => liveProvider(presetProviderName(p)) === id)
      .map((p) => id === "fourpx" ? p.productCode || p.channel : p.channel));
    const available = channels.filter((row) => !existing.has(row.code));
    if (!available.length) {
      this.toast(channels.length ? "返回的渠道均已添加，请到业务设置查看或启用。" : "账号未返回可用渠道。");
      return;
    }
    this.dialogForm(provider.name + " · 添加物流渠道",
      '<p class="notice">仅保存物流方案。实际下单前，请核对渠道权限和面单设置。</p>' +
      fields([field("channel", "渠道代码与名称", "select", { required: true,
        options: [["", "请选择渠道"], ...available.map((row) => [row.code, row.code + " · " + row.name])] })]),
      async ({ channel }) => {
        const selected = available.find((row) => row.code === channel);
        if (!selected) throw new Error("请选择已查询到的渠道。");
        await this.store.saveCatalog("presets", { name: [provider.name, selected.name, channel].filter(Boolean).join(" · "),
          provider: "其他", providerName: provider.name, channel, productCode: channel, labelSource: "物流商官方面单",
          labelFormat: "PDF", paper: "100×150mm", labelOrientation: "纵向", labelScaleMode: "原始尺寸", labelCopies: 1 });
        this.toast(provider.name + "渠道已添加，可在发货草稿中选择。");
      }, "添加渠道");
  }
  logisticsForm(id) {
    if (!this.apiAdmin) throw new Error("仅部署后的站点管理员可以配置物流 API 凭证。");
    const provider = this.logisticsProviders.find((item) => item.id === id);
    if (!provider) throw new Error("物流商不存在。");
    this.dialogForm(
      `${provider.configured ? "更新" : "配置"}${provider.name} API`,
      `<p class="notice">${esc(provider.guide)} 已保存字段留空时保持原值；密钥保存后不会再次显示。</p>${logisticsFields(provider)}`,
      async (values) => {
        const clean = Object.fromEntries(Object.entries(values).filter(([, value]) => String(value).trim()));
        const saved = await this.request("/api/logistics", { method: "POST", body: JSON.stringify({ provider: id, values: clean }) });
        this.logisticsProviders = this.logisticsProviders.map((item) => item.id === id ? saved : item);
        this.logisticsLoaded = true;
        this.toast(`${provider.name} API 凭证已安全保存`);
      },
      "加密保存",
      true,
    );
  }
  labelSettingsPage() {
    const cards = this.data.presets.map((preset) => {
      const paperClass = preset.paper === "A4" ? "paper-a4" : preset.paper === "100×100mm" ? "paper-square" : "paper-thermal";
      const directionClass = preset.labelOrientation === "横向" ? "is-landscape" : "";
      const templateName = this.data.templates.find((template) => template.id === preset.labelTemplate)?.name || preset.labelTemplate || "未使用";
      const state = !preset.productCode && preset.provider === "SF IECS" ? "代码待确认" : preset.enabled ? "已设置" : "渠道停用";
      return `<article class="label-config-card"><header><div><h2>${esc(preset.name)}</h2><p>${esc(presetProviderName(preset))} · ${esc(preset.productCode || preset.channel)}</p></div>${tag(state)}</header><div class="label-config-body"><div class="label-paper-preview ${paperClass} ${directionClass}" aria-label="${esc(preset.paper)}${esc(preset.labelOrientation)}面单示意"><strong>${esc(preset.labelFormat)}</strong><span></span><span></span><b>${esc(preset.productCode || "待确认")}</b></div><dl><dt>面单来源</dt><dd>${esc(preset.labelSource)}</dd><dt>纸张 / 方向</dt><dd>${esc(preset.paper)} · ${esc(preset.labelOrientation)}</dd><dt>缩放 / 份数</dt><dd>${esc(preset.labelScaleMode)} · ${esc(preset.labelCopies)} 份</dd><dt>自定义模板</dt><dd>${esc(templateName)}</dd></dl></div><footer>${btn("设置面单格式", "label-settings-edit", preset.id, true)}</footer></article>`;
    }).join("");
    return this.heading("面单设置", btn("管理打印模板", "goto-catalog", "templates")) +
      '<p class="notice" role="status">每个物流渠道单独设置面单来源、文件格式、纸张、方向、缩放和打印份数。真实官方面单仍以物流商 API 返回内容为准，不对 PDF/PNG 重新排版。</p>' +
      (cards ? `<section class="label-settings-grid" aria-label="物流渠道面单设置">${cards}</section>` : empty("还没有物流渠道", "请先到业务设置新建物流方案。"));
  }
  settings() {
    return (
      this.heading("连接与安全") +
      this.panel(
        "当前连接",
        `<div class="panel-padding"><dl class="detail-grid"><dt>运行方式</dt><dd>Vercel / 浏览器工作台</dd><dt>当前账号</dt><dd>${esc(this.actor)}</dd><dt>当前模式</dt><dd>PDF 半自动导入，${this.store.cloud ? "管理员账号共享订单" : "本机演练"}</dd><dt>原生产服务器</dt><dd>${esc(this.meta?.upstream || "未配置")}</dd><dt>数据保存</dt><dd>${this.store.cloud ? "订单、设置和商品图片保存到服务端；原 PDF 提取后删除" : "订单与设置：localStorage；商品图片：IndexedDB；原 PDF 不保存"}</dd><dt>账号密码</dt><dd>由 Vercel 服务端验证，不保存到本机工作区</dd></dl><p class="notice">${this.store.cloud ? "同一管理员账号在不同设备共享订单，页面每 30 秒检查更新，也可点击顶部刷新。编辑期间暂停自动刷新；旧浏览器订单会在登录时迁入，原本地数据保留。" : "当前为本机演练，资料仅保存在此浏览器；请定期导出备份。"}</p><div class="page-actions">${btn("导出备份", "backup")}${btn("打印设置", "printer")}</div></div>`,
      )
    );
  }
  async change(e) {
    const input = e.target;
    try {
      if (input.matches("[data-label-size]")) {
        this.labelSizes ||= new Map();
        this.labelSizes.set(input.dataset.labelSize, input.value);
        for (const select of document.querySelectorAll("[data-label-size]"))
          if (select.dataset.labelSize === input.dataset.labelSize) select.value = input.value;
        return;
      }
      if (input.id === "pdfFiles") {
        await this.pdf.addFiles([...input.files]);
        return;
      }
      if (input.id === "pdfCraftCategory") {
        this.pdf.craftCategory = input.value;
        this.pdf.error = "";
        this.render();
        return;
      }
      if (input.id === "statusFilter") {
        this.filter = input.value;
        this.pageNumber = 1;
        this.render();
      }
      if (input.id === "storeFilter") {
        this.storeFilter = input.value;
        this.pageNumber = 1;
        this.render();
      }
      if (input.id === "freightPeriodMode") {
        this.freightPeriodMode = input.value === "week" ? "week" : "month";
        this.render();
        return;
      }
      if (input.id === "freightPeriodValue") {
        if (this.freightPeriodMode === "week") this.freightPeriodWeek = input.value;
        else this.freightPeriodMonth = input.value;
        this.render();
        return;
      }
      if (input.id === "countryFilter") {
        this.countryFilter = input.value;
        this.pageNumber = 1;
        this.render();
      }
      if (input.classList.contains("order-check")) {
        input.checked
          ? this.selected.add(input.value)
          : this.selected.delete(input.value);
        this.root.querySelector("#selectionCount").textContent =
          `已选 ${this.selected.size} 项`;
      }
      if (input.id === "selectAll") {
        this.root.querySelectorAll(".order-check").forEach((c) => {
          c.checked = input.checked;
          c.checked
            ? this.selected.add(c.value)
            : this.selected.delete(c.value);
        });
        this.root.querySelector("#selectionCount").textContent =
          `已选 ${this.selected.size} 项`;
      }
    } catch (err) {
      this.toast(err.message);
      if (input.id === "pdfFiles") { this.pdf.error = err.message; this.render(); }
    }
  }
  async importPricesCsv() {
    const key = "prices";
    this.dialogForm(
      "CSV 导入价格",
      `<p>请使用导出 / 模板中的英文字段名。文件上限 1 MB，最多 500 行。所有数据验证通过后一次保存。</p><input id="csvFile" name="csvFile" type="file" accept=".csv,text/csv" required><p class="muted">必须包含 name, firstWeight, firstPrice, stepWeight, stepPrice, effective。</p>`,
      async (_v, form) => {
        const f = form.querySelector("#csvFile").files[0];
        if (f.size > 1024 * 1024) throw new Error("CSV 文件不能超过 1 MB。");
        const rows = csvParse(await f.text());
        if (!rows.length || rows.length > 500)
          throw new Error("请导入 1–500 行记录。");
        await this.store.importPrices(rows);
        this.toast(`已导入 ${rows.length} 条记录`);
      },
      "验证并导入",
    );
  }
  async syncTracking(id) {
    const result = await this.request("/api/live-shipment", {
      method: "POST", body: JSON.stringify({ action: "refreshTracking", shipmentId: id }),
    });
    if (this.active) {
      await this.store.refresh();
      if (this.active && !this.dialog.open) this.render();
    }
    return result.tracking;
  }
  async lookupPendingTracking(id) {
    const shipment = this.data.shipments.find((s) => s.id === id);
    if (!shipment?.live || shipment.tracking || shipment.status === "已取消") return;
    try { await this.syncTracking(id); }
    catch { /* A pending number can be queried again from the order without resubmitting. */ }
  }
  async fetchOfficialLabel(id) {
    const s = this.data.shipments.find((row) => row.id === id && row.live && row.status !== "已取消");
    if (!s || !this.active) throw new Error("物流单已取消或登录已失效，请刷新核对。");
    this.labelCache ||= new LabelCache();
    const paper = s.live.provider === "takesend" ? selectedLabelSize(s, this.labelSizes) : undefined;
    const fingerprint = (row) => JSON.stringify(["label-size-v2", paper, row.id, row.live, row.tracking, row.channel, row.labelSettings, row.carrierSync?.lastMile]);
    const key = fingerprint(s);
    const file = await this.labelCache.get(key, () => this.downloadOfficialLabel(id, paper));
    const current = this.data.shipments.find((row) => row.id === id && row.status !== "已取消");
    if (!this.active || !current || fingerprint(current) !== key ||
        (paper && selectedLabelSize(current, this.labelSizes) !== paper))
      throw new Error("订单已更新，请重新点击打印。");
    return file;
  }
  async downloadOfficialLabel(id, paper) {
    const response = await fetch(`/api/live-shipment?label=${encodeURIComponent(id)}${paper ? "&paper=" + encodeURIComponent(paper) : ""}`, {
      headers: { "x-admin-action": "1" }, credentials: "same-origin",
    });
    if (!response.ok) {
      let result;
      try { result = await response.json(); } catch { result = {}; }
      const error = new Error(result.error || "官方面单暂不可用。");
      error.carrierResponse = result.carrierResponse;
      throw error;
    }
    return response.blob();
  }
  async printOfficialLabel(id, progress = () => {}) {
    if (this.officialPrintBusy) throw new Error("正在准备另一张面单，请稍候。");
    this.officialPrintBusy = true;
    try { await this.prepareOfficialPrint(id, progress); }
    finally { this.officialPrintBusy = false; }
  }
  async prepareOfficialPrint(id, progress) {
    progress("正在获取面单…");
    // Start loading the PDF engine while the carrier is preparing the file.
    const pdfModule = import("/vendor/pdfjs/pdf.min.mjs").catch(() => null);
    const blob = await this.fetchOfficialLabel(id);
    progress("正在处理面单…");
    const area = document.querySelector("#printArea");
    if (!area) throw new Error("打印区域不可用，请刷新页面重试。");
    area.replaceChildren();
    area.classList.add("official-label-print");
    let imageUrl;
    try {
      if (blob.type === "application/pdf") {
        const pdfjs = await pdfModule;
        if (!pdfjs) throw new Error("打印组件加载失败，请刷新重试。");
        pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";
        this.labelWorker ||= new pdfjs.PDFWorker();
        const loading = pdfjs.getDocument({
          worker: this.labelWorker,
          data: new Uint8Array(await blob.arrayBuffer()),
          cMapUrl: "/vendor/pdfjs/cmaps/", cMapPacked: true,
          standardFontDataUrl: "/vendor/pdfjs/standard_fonts/",
          wasmUrl: "/vendor/pdfjs/wasm/", useSystemFonts: true,
          isEvalSupported: false,
        });
        try {
          const pdf = await loading.promise;
          if (pdf.numPages < 1 || pdf.numPages > 20) throw new Error("官方面单页数异常，请联系维护人员核对。");
          for (let number = 1; number <= pdf.numPages; number++) {
            const page = await pdf.getPage(number);
            const natural = page.getViewport({ scale: 1 });
            const scale = Math.min(300 / 72, 2500 / Math.max(natural.width, natural.height));
            const viewport = page.getViewport({ scale });
            const canvas = document.createElement("canvas");
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            progress(`正在处理第 ${number} / ${pdf.numPages} 页…`);
            await page.render({ canvas, viewport, intent: "print" }).promise;
            const paper = this.officialPaperClass(natural.width, natural.height);
            const sheet = document.createElement("section");
            sheet.className = `official-label-page ${paper}`;
            sheet.append(canvas);
            area.append(sheet);
            if (number === 1) area.classList.add(paper);
          }
        } finally {
          await loading.destroy();
        }
      } else if (blob.type === "image/png") {
        imageUrl = URL.createObjectURL(blob);
        const image = document.createElement("img");
        image.src = imageUrl;
        await image.decode();
        const paper = this.officialPaperClass(image.naturalWidth, image.naturalHeight, true);
        const sheet = document.createElement("section");
        sheet.className = `official-label-page ${paper}`;
        sheet.append(image);
        area.append(sheet);
        area.classList.add(paper);
      } else throw new Error("官方面单文件格式不支持打印。");
      if (this.active === false) throw new Error("登录已失效，请重新登录后打印。");
      progress("正在打开打印…");
      this.toast?.("打印设置请取消「页眉和页脚」，边距选择「无」。");
      window.print();
    } finally {
      area.replaceChildren();
      area.classList.remove("official-label-print", "official-paper-square", "official-paper-tall", "official-paper-wide", "official-paper-a4", "official-paper-a4-landscape");
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    }
  }
  officialPaperClass(width, height, pixels = false) {
    if (pixels) {
      if (height > width * 1.2) return "official-paper-tall";
      if (width > height * 1.2) return "official-paper-wide";
      return "official-paper-square";
    }
    const widthMm = width * 25.4 / 72, heightMm = height * 25.4 / 72;
    if (widthMm <= 115 && heightMm <= 115) return "official-paper-square";
    if (widthMm <= 115 && heightMm <= 165) return "official-paper-tall";
    if (widthMm <= 165 && heightMm <= 115) return "official-paper-wide";
    return widthMm > heightMm ? "official-paper-a4-landscape" : "official-paper-a4";
  }
  async action(action, id, el) {
    if (action === "retry-cloud") return this.connect();
    if (!this.ready) throw new Error("共享订单尚未加载，请稍后重试。");
    if (action === "retry-migration") { await this.migrateBrowser(); this.render(); return; }
    if (action.startsWith("pdf-")) return this.pdf.action(action.slice(4), id);
    switch (action) {
      case "goto":
        document.querySelector(id === "tracking-exception" ? "[data-tracking-exception]" : `[data-page="${id}"]`)?.click();
        break;
      case "logistics-refresh":
        await this.loadLogisticsProviders(true);
        break;
      case "logistics-channels":
        if (el) el.disabled = true;
        try { await this.logisticsChannels(id); }
        finally { if (el) el.disabled = false; }
        break;
      case "logistics-edit":
        this.logisticsForm(id);
        break;
      case "label-settings-edit":
        this.catalogForm("presets", id);
        break;
      case "goto-catalog":
        this.page = "master";
        this.tab = id;
        this.render();
        break;
      case "new-order":
        this.orderForm();
        break;
      case "edit-order":
        this.orderForm(id);
        break;
      case "order":
        this.orderDetail(id);
        break;
      case "goto-shipping-order":
        this.navigate("shipping");
        this.selection = id;
        this.render();
        break;
      case "confirm-review": {
        const order = this.data.orders.find((row) => row.id === id && !row.archived);
        if (!order || order.status !== "待复核") throw new Error("仅待复核订单可以确认。");
        await this.store.review(id, orderItems(order).map((item) => item.sku || ""));
        this.toast("复核完成，订单已移到待选择物流");
        this.selected.delete(id);
        this.render();
        break;
      }
      case "delete-order":
        this.deleteOrderDialog(id);
        break;
      case "toggle-processed": {
        const processed = await this.store.toggleOrderProcessed(id);
        this.toast(processed ? "订单已标记为已处理" : "订单已标记为未处理");
        this.render();
        break;
      }
      case "select":
        this.selection = id;
        this.render();
        break;
      case "filter":
        this.filter = id;
        this.render();
        break;
      case "craft-filter":
        this.craftFilter = id;
        this.pageNumber = 1;
        this.selected.clear();
        this.render();
        break;
      case "toggle-proxy-layout":
        this.compactProxy = !this.compactProxy;
        this.render();
        break;
      case "proxy-stock-filter":
        this.proxyStockFilter = id;
        this.render();
        break;
      case "toggle-proxy-stock": {
        const status = await this.store.toggleProxyPrintStock(id);
        const order = this.data.orders.find((row) => row.id === id);
        if (order) this.proxyStockFilter = `${order.proxyPrintType}|${status}`;
        this.toast(status === "有货" ? "已人工确认有货，可继续打印和发货" : "已改为缺货，等待跟单确认");
        this.render();
        break;
      }
      case "print-proxy-label":
        this.printDocument(id, "演练包裹标签");
        break;
      case "print-proxy-picking":
        if (el) {
          el.disabled = true;
          el.textContent = "正在准备打印…";
        }
        try {
          await this.printPickingDirect(id);
        } finally {
          if (el?.isConnected) {
            el.disabled = false;
            el.textContent = "打印拣货单";
          }
        }
        break;
      case "open-proxy-task":
        this.page = "warehouse";
        this.warehouseOutcome = "";
        this.query = "";
        this.filter = "";
        this.selection = id;
        this.render();
        break;
      case "refresh-proxy-print":
        this.confirm(
          "刷新代打单",
          "系统会重新核对尚未人工确认的缺货订单；库存充足时转为有货并预留对应库存。人工确认的状态保持不变，已有货订单不会重复扣减。",
          async () => {
            const result = await this.store.refreshProxyPrint();
            this.toast(result.moved
              ? `刷新完成：${result.moved} 笔转为有货，共扣减 ${result.deducted} 件库存`
              : `刷新完成：已核对 ${result.checked} 笔缺货订单，暂无订单转为有货`);
          },
          "确认刷新",
        );
        break;
      case "prev-page":
        this.pageNumber = Math.max(1, this.pageNumber - 1);
        this.render();
        break;
      case "next-page":
        this.pageNumber = Math.min(Number(id), this.pageNumber + 1);
        this.render();
        break;
      case "export-orders":
        download(
          "订单.csv",
          csvEncode(
            this.data.orders.filter((o) => !o.archived),
            this.orderFields().map((f) => f.key),
          ),
          "text/csv;charset=utf-8",
        );
        break;
      case "export-selected":
        if (!this.selected.size) throw new Error("请先选择订单。");
        download(
          "选中订单.csv",
          csvEncode(
            this.data.orders.filter((o) => this.selected.has(o.id)),
            this.orderFields().map((f) => f.key),
          ),
          "text/csv;charset=utf-8",
        );
        break;
      case "bulk-review": {
        const rows = this.data.orders.filter((o) => this.selected.has(o.id));
        if (!rows.length) throw new Error("请先选择订单。");
        if (rows.some((o) => o.status !== "待复核"))
          throw new Error("批量复核要求所有选中订单处于待复核状态。");
        this.confirm(
          "批量复核",
          `确认已逐笔核对所选 ${rows.length} 笔订单的收件资料、商品及数量？`,
          async () => {
            await this.store.reviewOrders(rows.map((o) => o.id));
            this.selected.clear();
            this.toast("批量复核完成");
          },
        );
        break;
      }
      case "archive-order":
        this.dialogForm(
          "归档错误订单",
          fields([field("reason", "归档原因", "textarea", { required: true })]),
          async (v) => {
            await this.store.archiveOrder(id, v.reason);
            this.toast("订单已归档，历史记录保留");
          },
          "确认归档",
        );
        break;
      case "shipping-draft":
        this.shippingDraft(id);
        break;
      case "task-next":
        await this.taskNext(id);
        break;
      case "scan":
        this.dialogForm(
          "扫描 / 输入任务号",
          fields([
            field("code", "任务号或业务单号", "text", { required: true }),
          ]),
          async (v) => {
            const code = v.code.trim();
            const exact = this.data.tasks.find((t) => t.id === code);
            const matches = exact ? [exact] : this.data.tasks.filter(
              (t) => this.data.orders.find((o) => o.id === t.orderId)?.number === code,
            );
            if (!matches.length) throw new Error("未找到任务，请核对编号。");
            if (matches.length > 1) throw new Error("该订单号对应多个仓库任务，请使用任务号查找。");
            const [t] = matches;
            this.query = "";
            this.filter = "";
            this.selection = t.id;
            this.toast("已定位任务");
          },
          "查找任务",
        );
        break;
      case "print-order":
        this.printDocument(id);
        break;
      case "warehouse-outcome":
        this.warehouseOutcome = id;
        this.filter = "";
        this.selection = "";
        this.render();
        break;
      case "dispatch-failure":
        this.dialogForm("记录发货失败",
          fields([field("reason", "失败原因", "textarea", { required: true, maxLength: 1000 })]),
          async (values) => { await this.store.recordDispatchFailure(id, values.reason); this.toast("已记录，可在发货失败中查看并重试"); });
        break;
      case "upload-clear-image": {
        const separator = id.lastIndexOf("|");
        const orderId = id.slice(0, separator), index = Number(id.slice(separator + 1));
        const order = this.data.orders.find((row) => row.id === orderId);
        const item = order && orderItems(order)[index];
        if (!item) throw new Error("商品已变化，请刷新后重试。");
        this.dialogForm("上传清晰大图",
          `<p><strong>${esc(order.externalId || order.number)}</strong> · ${esc(item.title)}</p>
          <label class="form-field">选择商品大图<input type="file" name="clearImage" accept="image/png,image/jpeg,.png,.jpg,.jpeg" required></label>
          <p class="muted">支持 PNG / JPG，单张不超过 5 MB。2.5 MB 以内保留原文件，更大的图片会自动优化。上传后用于商品查看与拣货打印，原图片保留。</p>`,
          async (_values, form) => {
            const source = form.querySelector('[name="clearImage"]').files[0];
            const file = await prepareOrderImage(source);
            const fileId = `IMG-${crypto.randomUUID()}`;
            await this.fileDb("put", { id: fileId, blob: file, name: file.name });
            const result = await this.store.saveOrderImage(orderId, index, { fileId, name: source.name });
            if (!this.store.cloud) await Promise.allSettled(result.unusedFileIds.map((id) => this.fileDb("delete", id)));
            this.toast(file === source ? "清晰大图已保存" : "图片已优化并保存");
          }, "上传并保存");
        break;
      }
      case "ship-order": {
        const shipment = this.data.shipments.find((row) => row.id === id && row.status !== "已取消");
        const order = shipment && this.data.orders.find((row) => row.id === shipment.orderId);
        if (!shipment || !order) throw new Error("订单或物流单已变化，请刷新核对。");
        this.dialogForm("确认发货 · " + (order.externalId || order.number),
          `<p>请核对本次交运的订单与包裹。</p><dl class="detail-grid">
            <dt>订单号</dt><dd>${esc(order.externalId || order.number)}</dd>
            <dt>收件人 / 国家</dt><dd>${esc(order.recipient)} · ${esc(destination(order))}</dd>
            <dt>物流方式</dt><dd>${esc(shipment.provider)} · ${esc(shipment.channel)}</dd>
            <dt>物流单号</dt><dd>${esc(shipment.tracking || "尚未返回，可发货后刷新")}</dd>
          </dl><p>确认后将订单标记为已发货，仓库任务标记为已交运，并加入 Etsy 待回填。</p>
          <label class="check-label"><input type="checkbox" name="confirmed" required>已核对订单，包裹已交给物流商</label>`,
          async () => {
            await this.store.shipOrder(id, { confirmed: true });
            this.toast("已确认发货，Etsy 待人工回填");
          }, "确认发货");
        break;
      }
      case "load-takesend-papers": {
        if (el) el.disabled = true;
        try {
          let papers;
          try { ({ papers } = await this.request(`/api/live-shipment?paperOptions=${encodeURIComponent(id)}`)); }
          catch (error) {
            this.toast(`泰嘉模板列表暂不可用：${error.message}。仍可选择尺寸直接打印。`);
            break;
          }
          this.takesendPaperOptions ||= new Map();
          this.takesendPaperOptions.set(id, papers);
          for (const select of document.querySelectorAll("[data-label-size]")) {
            if (select.dataset.labelSize !== id) continue;
            const current = this.labelSizes?.get(id) || select.value;
            while (select.options.length > 2) select.remove(2);
            for (const paper of papers) select.add(new Option(`泰嘉：${paper.name || "未命名"}（${paper.code}）`, `code:${paper.code}`));
            select.value = current;
          }
          this.toast(`已加载 ${papers.length} 种泰嘉模板，请从「面单模板」中选择。`);
        } finally { if (el?.isConnected) el.disabled = false; }
        break;
      }
      case "download-official":
      case "print-official": {
        const downloading = action === "download-official";
        const originalText = el?.textContent;
        const sizePickers = [...document.querySelectorAll("[data-label-size]")]
          .filter((select) => select.dataset.labelSize === id);
        const inlinePicker = sizePickers.find((select) => select.parentElement?.parentElement === el?.parentElement);
        if (inlinePicker) {
          this.labelSizes ||= new Map();
          this.labelSizes.set(id, inlinePicker.value);
        }
        sizePickers.forEach((select) => { select.disabled = true; });
        if (el) {
          el.disabled = true;
          el.textContent = downloading ? "正在下载…" : "正在准备打印…";
        }
        try {
          if (downloading) {
            const file = await this.fetchOfficialLabel(id);
            const shipment = this.data.shipments.find((s) => s.id === id);
            download(`${shipment.live.corpBillid}.${file.type === "image/png" ? "png" : "pdf"}`, file, file.type);
          } else {
            await this.printOfficialLabel(id, (message) => {
              if (el?.isConnected) el.textContent = message;
            });
          }
          if (!this.dialog.open) this.lookupPendingTracking(id);
        } catch (error) {
          if (typeof error.carrierResponse === "string") {
            const shipment = this.data.shipments.find((row) => row.id === id);
            const shortOnly = shipment?.live?.provider === "takesend" &&
              selectedLabelSize(shipment, this.labelSizes) === "100-150" &&
              takesendShortOnlyPaperError(error.carrierResponse);
            if (shortOnly) {
              this.labelSizes ||= new Map();
              this.labelSizes.set(id, "100-100");
              sizePickers.forEach((select) => { select.value = "100-100"; });
            }
            this.dialogForm("物流商面单接口返回",
              `${shortOnly ? '<p class="notice" role="status">泰嘉明确回复：这条物流渠道只支持 10×10 cm 官方面单，不能打印 10×15 cm 长版。已切换到 10×10 cm；关闭后重新点击打印即可。若要真正的 10×15 cm 官方面单，需联系泰嘉为该渠道开通相应标签格式。</p>' : ""}<pre class="carrier-raw-response">${esc(error.carrierResponse)}</pre>`,
              null, "", true);
            break;
          }
          throw error;
        } finally {
          sizePickers.forEach((select) => { select.disabled = false; });
          if (el?.isConnected) {
            el.disabled = false;
            el.textContent = originalText;
          }
        }
        break;
      }
      case "print-picking":
      case "print-label": {
        const t = this.data.tasks.find((t) => t.id === id);
        this.printDocument(
          t.orderId,
          action === "print-picking" ? "仓库拣货单" : "演练包裹标签",
        );
        break;
      }
      case "template-preview": {
        const t = this.data.templates.find((t) => t.id === id);
        const o = this.data.orders[0];
        if (!o) throw new Error("请先创建一笔订单用于预览。");
        this.printDocument(o.id, t.kind, undefined, t);
        break;
      }
      case "printer":
        this.dialogForm(
          "打印机与纸张设置",
          `<p>具体打印机由系统打印对话框选择。下列名称用于记录工作区默认偏好。</p>${fields([field("printer", "默认打印机备注"), field("paper", "纸张", "select", { options: ["A4", "100×150mm", "100×100mm"] })], this.data.settings)}`,
          async (v) => {
            await this.store.saveSettings(v);
            this.toast("打印偏好已保存");
          },
        );
        break;
      case "export-freight": {
        const rows = freightRows(this.trackingRows(), this.data.orders);
        if (!rows.length) throw new Error("当前筛选下没有可核算的正式物流单。");
        download("运费核算.csv", csvEncode(rows, Object.keys(rows[0])), "text/csv;charset=utf-8");
        break;
      }
      case "export-store-freight": {
        const mode = this.freightPeriodMode || "month";
        const period = mode === "week" ? this.freightPeriodWeek : this.freightPeriodMonth;
        const report = storeFreightReport(this.data.orders, this.data.shipments, this.freightStoreName, mode, period);
        if (!report.store || !report.rows.length) throw new Error("请输入完整店铺名并选择有物流单的周期。");
        const rows = storeFreightCsvRows(report);
        const name = report.store.replace(/[\\/:*?"<>|\r\n]/g, "_").slice(0, 60);
        download(`店铺运费对账-${name}-${period}.csv`, csvEncode(rows, Object.keys(rows[0])), "text/csv;charset=utf-8");
        break;
      }
      case "sync-shipment-details":
      case "sync-shipment": {
        const fromDetails = action === "sync-shipment-details";
        const label = el?.textContent;
        if (el) { el.disabled = true; el.textContent = "查询中…"; }
        try {
          const result = await this.request("/api/live-shipment", {
            method: "POST", body: JSON.stringify({ action: "syncShipment", shipmentId: id }),
          });
          await this.store.refresh();
          if (!this.active || this.dialog.open) return;
          this.render();
          if (fromDetails && this.page === "tracking") this.shipment(id);
          this.toast(result.issues?.length ? result.issues.join("，") : "物流商数据已同步");
        } finally {
          if (el) { el.disabled = false; el.textContent = label; }
        }
        break;
      }
      case "shipment":
        this.shipment(id);
        break;
      case "tracking-event":
        this.dialogForm(
          "人工轨迹 / 异常处理",
          `<p class="notice">记录人工事件，不冒充物流商自动同步。</p>${fields([field("status", "物流状态", "select", { options: ["运输中", "运输异常", "已签收"] }), field("location", "当前位置"), field("text", "事件内容 / 处理结果", "textarea", { required: true })])}`,
          async (v) => {
            await this.store.tracking(id, v);
            this.toast("物流事件已记录");
          },
          "记录事件",
        );
        break;
      case "refresh-proxy-tracking":
      case "refresh-live-tracking": {
        const fromDetails = action === "refresh-live-tracking";
        if (el) el.disabled = true;
        try {
          const tracking = await this.syncTracking(id);
          this.toast(`追踪号已更新：${tracking}`);
          if (fromDetails && !this.dialog.open && this.page === "tracking") this.shipment(id);
        } finally {
          if (el) el.disabled = false;
        }
        break;
      }
      case "cancel-live-shipment": {
        try {
          const result = await this.request("/api/live-shipment", {
            method: "POST", body: JSON.stringify({ action: "cancelLive", shipmentId: id }),
          });
          await this.store.refresh();
          this.navigate("shipping");
          this.selection = result.orderId;
          this.render();
          this.toast("物流商已确认撤单，已退回订单摘要与发货准备。");
        } catch (error) {
          if (typeof error.carrierResponse === "string") {
            this.dialogForm("物流商撤单接口返回",
              `<p class="notice">${esc(error.message)}</p><pre class="carrier-raw-response">${esc(error.carrierResponse)}</pre>`,
              null, "", true);
            break;
          }
          throw error;
        }
        break;
      }
      case "cancel-shipment":
        this.dialogForm(
          "取消演练物流单",
          `<p>仅取消当前演练记录；取消后订单返回待选择物流。</p>${fields([field("reason", "取消原因", "textarea", { required: true })])}`,
          async (v) => {
            await this.store.cancelShipment(id, v.reason);
            this.toast("演练物流单已取消");
          },
          "确认取消",
        );
        break;
      case "return-history":
        this.returnHistory = !this.returnHistory;
        this.query = "";
        this.render();
        break;
      case "refresh-rates":
        if (el) el.disabled = true;
        try { await this.loadReferenceRates(true); }
        finally { if (el) el.disabled = false; }
        break;
      case "edit-profit":
        this.editProfit(id);
        break;
      case "copy-last-mile":
      case "copy-return":
      case "confirm-return": {
        const fromCard = action === "copy-last-mile";
        const r = !fromCard && this.data.returns.find((r) => r.id === id);
        const s = this.data.shipments.find((s) => s.status !== "已取消" &&
          (fromCard ? s.id === id : r && s.id === r.shipmentId && s.orderId === r.orderId));
        const number = lastMileNumber(s);
        if (!s || (!number && (s.live || action !== "confirm-return")))
          throw new Error("尚未取得该包裹的国外尾程单号，请稍后同步。");
        if (action !== "confirm-return") {
          try {
            await navigator.clipboard.writeText(number);
            this.toast("已复制尾程单号");
          } catch {
            this.dialogForm("请手动复制尾程单号", `<textarea readonly rows="2">${esc(number)}</textarea>`, null);
            queueMicrotask(() => this.dialog.querySelector("textarea")?.select());
          }
        } else {
          this.confirm("确认人工回填", s.live ? `已在 Etsy 店铺填写尾程单号 ${number}？确认后将标记为已回填。` : "确认已完成演练？不会写入 Etsy。", async () => {
            await this.store.confirmReturn(id);
            this.toast("已记录人工回填");
          });
        }
        break;
      }
      case "catalog":
        this.tab = id;
        this.query = "";
        this.page = "master";
        this.render();
        break;
      case "new-catalog":
        this.catalogForm(id);
        break;
      case "new-subcategory":
        this.catalogForm("craftCategories", "", { parentId: id });
        break;
      case "edit-catalog": {
        const [key, rowId] = id.split(":");
        this.catalogForm(key, rowId);
        break;
      }
      case "add-inventory": {
        const row = this.data.inventory.find((item) => item.id === id);
        if (!row) throw new Error("库存记录不存在或已经删除。");
        this.dialogForm(
          `补充库存 · ${row.sku}`,
          `<p class="notice">当前库存：<strong>${esc(row.quantity)}</strong>。填写本次新增数量，保存后系统会自动累加。</p>${fields([field("quantity", "本次新增数量", "number", { min: 1, required: true })], { quantity: 1 })}`,
          async (values) => {
            const added = Number(values.quantity);
            if (!Number.isInteger(added) || added < 1) throw new Error("本次新增数量必须是大于零的整数。");
            await this.store.saveCatalog("inventory", { ...row, quantity: Number(row.quantity) + added }, row.id);
            this.toast(`SKU ${row.sku} 已增加 ${added} 件库存`);
          },
          "确认补充",
        );
        break;
      }
      case "delete-inventory": {
        const row = this.data.inventory.find((item) => item.id === id);
        if (!row) throw new Error("库存记录不存在或已经删除。");
        this.confirm(
          "删除库存记录",
          `确定删除 SKU ${row.sku} 的库存记录吗？关联的商品图片也会一并删除，此操作无法撤销。`,
          async () => {
            const result = await this.store.deleteInventory(id);
            if (result.imageFileId) await this.fileDb("delete", result.imageFileId);
            this.toast(`库存 ${result.sku} 已删除`);
          },
          "确认删除",
        );
        queueMicrotask(() => {
          const confirm = this.dialog.querySelector('[type="submit"]');
          confirm?.classList.remove("primary");
          confirm?.classList.add("danger");
          const cancel = this.dialog.querySelector(".dialog-footer [data-close]");
          if (cancel) { cancel.textContent = "取消"; cancel.focus(); }
        });
        break;
      }
      case "delete-craft-category": {
        const category = this.data.craftCategories.find((item) => item.id === id);
        if (!category) throw new Error("工艺项目分类不存在或已经删除。");
        if (category.id === "CRAFT-UNCATEGORIZED") throw new Error("系统“未分类”不能删除。");
        const children = this.data.craftCategories.filter((item) => item.parentId === category.id);
        const names = new Set([category.name, ...children.map((item) => item.name)]);
        const affected = this.data.orders.filter((order) => names.has(order.craftCategory)).length;
        const detail = `${children.length ? `将同时删除 ${children.length} 个下级分类。` : ""}${affected ? `${affected} 笔相关订单将自动移到“未分类”。` : ""}此操作无法撤销。`;
        this.confirm(
          "删除工艺项目分类",
          `确定删除“${category.name}”吗？${detail}`,
          async () => {
            const result = await this.store.deleteCraftCategory(id);
            if (result.removedNames.includes(this.craftFilter)) this.craftFilter = "";
            if (result.removedNames.includes(this.pdf.craftCategory)) this.pdf.craftCategory = "";
            this.toast(result.reassigned
              ? `已删除 ${result.removed} 个分类，${result.reassigned} 笔订单已移到未分类`
              : `已删除 ${result.removed} 个分类`);
          },
          "确认删除",
        );
        queueMicrotask(() => {
          const confirm = this.dialog.querySelector('[type="submit"]');
          confirm?.classList.remove("primary");
          confirm?.classList.add("danger");
          const cancel = this.dialog.querySelector(".dialog-footer [data-close]");
          if (cancel) { cancel.textContent = "取消"; cancel.focus(); }
        });
        break;
      }
      case "toggle-catalog": {
        const [key, rowId] = id.split(":");
        this.confirm(
          "切换启用状态",
          "停用后，新建业务的选项将不再包含该资料，历史记录保留。",
          async () => {
            await this.store.toggleCatalog(key, rowId);
            this.toast("资料状态已更新");
          },
        );
        break;
      }
      case "export-catalog":
        download(
          id + ".csv",
          csvEncode(
            this.data[id],
            catalogs[id].fields.map((f) => f.key),
          ),
          "text/csv;charset=utf-8",
        );
        break;
      case "backup":
        download(
          "EtsyShipping-备份-" + now().slice(0, 10) + ".json",
          JSON.stringify(this.data, null, 2),
          "application/json",
        );
        break;
      case "import-prices":
        await this.importPricesCsv();
        break;
      case "view-file":
        await this.viewFile(id);
        break;
      case "view-image":
        await this.openImageViewer(id);
        break;
      case "customer-report": {
        const totals = new Map();
        this.data.orders
          .filter((o) => !o.archived)
          .forEach((o) => {
            const key = o.recipient + " / " + o.country;
            totals.set(key, (totals.get(key) || 0) + 1);
          });
        this.dialogForm(
          "客户看板",
          table(
            ["客户 / 国家", "订单数"],
            [...totals].map(
              ([name, count]) =>
                `<tr><td>${esc(name)}</td><td>${count}</td></tr>`,
            ),
          ),
          null,
          "",
          true,
        );
        break;
      }
      default:
        throw new Error("操作不可用，请刷新后重试。");
    }
  }
}
