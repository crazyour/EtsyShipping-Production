import { profitInputs } from "./order-profit.js";
import { liveProvider, liveNames, liveName, presetProviderName, lastMileNumber } from "./live-providers.js";
export const STORAGE_KEY = "etsyshipping.workspace.v1";
export function orderFileIds(order) {
  return [...new Set([
    order.source?.fileId,
    ...(order.attachments || []).map((file) => file.id),
    ...(order.items || []).map((item) => item.imageFileId),
    ...(order.items || []).map((item) => item.originalImageFileId),
    ...(order.source?.imageChoices || []).map((image) => image.fileId),
    ...(order.source?.imageChoices || []).map((image) => image.originalFileId),
  ].filter(Boolean))];
}
export function orderPdfFileIds(order) {
  const sourceId = order?.sourceType === "pdf" ? order.source?.fileId : "";
  return [...new Set([
    sourceId,
    ...(order?.attachments || [])
      .filter((file) => file.kind === "订单 PDF" || (sourceId && file.id === sourceId))
      .map((file) => file.id),
  ].filter(Boolean))];
}
export function stripOrderPdfReferences(order) {
  const ids = new Set(orderPdfFileIds(order));
  if (!ids.size) return [];
  if (order.source?.fileId && ids.has(order.source.fileId)) {
    order.source = { ...order.source };
    delete order.source.fileId;
  }
  order.attachments = (order.attachments || []).filter(
    (file) => file.kind !== "订单 PDF" && !ids.has(file.id),
  );
  return [...ids];
}
export function workspaceFileIds(data) {
  return [...new Set([
    ...(data.orders || []).flatMap(orderFileIds),
    ...(data.inventory || []).map((row) => row.imageFileId),
  ].filter(Boolean))];
}
export const ORDER_CURRENCIES = typeof Intl.supportedValuesOf === "function"
  ? Intl.supportedValuesOf("currency")
  : ["USD", "EUR", "GBP", "CNY", "JPY", "CAD", "AUD", "NZD", "CHF", "HKD", "SGD"];
export const ORDER_STATES = [
  "待复核",
  "待选物流",
  "仓库处理中",
  "已发货",
  "已取消",
];
export const STOCK_STATES = ["有货", "缺货"];
export const PROXY_PRINT_TYPES = ["库存货", "非库存货"];
export const LABEL_SOURCES = ["物流商官方面单", "自定义打印模板"];
export const LABEL_FORMATS = ["PDF", "PNG"];
export const LABEL_PAPERS = ["100×150mm", "100×100mm", "A4"];
export const LABEL_ORIENTATIONS = ["纵向", "横向"];
export const LABEL_SCALE_MODES = ["原始尺寸", "适应纸张", "填满裁切"];
export const SF_INTERNATIONAL_PRESETS = [
  ["INT0263", "国际电商专递-CD"],
  ["INT0255", "国际电商专递-标准"],
  ["INT0753", "国际电商专递-丰选"],
  ["INT0257", "国际电商专递-快速"],
].map(([productCode, name]) => ({
  id: `P-SF-${productCode}`,
  name,
  provider: "SF IECS",
  channel: productCode,
  productCode,
  countries: "",
  weightLimit: "",
  paper: "100×150mm",
  notes: "需在顺丰顾客编码下开通该国际件产品权限后使用。",
  enabled: true,
})).concat([
  {
    id: "P-SF-PENDING-EU-BULKY",
    name: "欧洲-泡货专线",
    provider: "SF IECS",
    channel: "PENDING-EU-BULKY",
    productCode: "",
    countries: "",
    weightLimit: "",
    paper: "100×150mm",
    notes: "尚未提供顺丰产品代码；确认 expressTypeId/产品代码并开通账户权限前不可下单。",
    enabled: false,
  },
  {
    id: "P-SF-PENDING-SENSITIVE",
    name: "敏货电商专递",
    provider: "SF IECS",
    channel: "PENDING-SENSITIVE",
    productCode: "",
    countries: "",
    weightLimit: "",
    paper: "100×150mm",
    notes: "尚未提供顺丰产品代码；确认 expressTypeId/产品代码并开通账户权限前不可下单。",
    enabled: false,
  },
]);
export const YANWEN_PRESETS = [
  ["481", "燕文专线追踪-普货"],
  ["484", "燕文专线追踪-特货"],
  ["155", "中邮上海线下E邮宝"],
  ["437", "燕文航空挂号-普货"],
  ["1557", "燕文大货专线追踪-普货"],
  ["456", "燕文航空挂号-特货"],
  ["842", "燕文澳洲快线-普货"],
].map(([productCode, name]) => ({
  id: `P-YW-${productCode}`,
  name,
  provider: "Yanwen",
  channel: productCode,
  productCode,
  countries: "",
  weightLimit: "",
  paper: "100×150mm",
  notes: "燕文渠道代码；正式下单前需确认账号渠道权限并接通燕文 API。",
  enabled: true,
}));
export const FOURPX_PRESETS = [
  ["QC", "联邮通标准挂号-普货"],
  ["S1469", "联邮通大货专线挂号-普货"],
  ["OH", "联邮通标准挂号-带电"],
  ["S5118", "美国岛屿专线-普货"],
].map(([productCode, name]) => ({
  id: `P-4PX-${productCode}`,
  name,
  provider: "其他",
  providerName: "递四方 4PX",
  channel: productCode,
  productCode,
  countries: "",
  weightLimit: "",
  paper: "100×150mm",
  notes: "递四方直发产品，正式下单前请确认账号的产品权限。",
  enabled: true,
}));
export const TAKESEND_PRESETS = [
  ["USEX6", "美国空派快递6000"],
  ["USEX18", "美国空派快递18000"],
  ["US_E_V", "美国普货泡货18000"],
  ["US_PCN18", "美国大包普货18000快线"],
  ["EU_V", "欧洲普货泡货18000"],
  ["USAIRDHL6", "美国空派DHL包税6000普货"],
  ["USAIRDHL5", "美国空派DHL包税5000普货"],
  ["UK_V", "英国普货泡货18000"],
  ["SGEMS", "新加坡EMS"],
].map(([productCode, name]) => ({
  id: `P-TS-${productCode}`,
  name,
  provider: "其他",
  providerName: "泰嘉物流",
  channel: productCode,
  productCode,
  countries: "",
  weightLimit: "",
  paper: "100×150mm",
  notes: "产品代码已按泰嘉后台核对；正式电商小包 API 下单仍需接口测试。",
  enabled: true,
}));
export const TASK_STATES = [
  "待领取",
  "拣货中",
  "待称重",
  "待打印",
  "待交运",
  "已交运",
];
export const now = () => new Date().toISOString();
export const uid = (prefix) =>
  `${prefix}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
export const normalizePlatformOrderNumber = (value) =>
  String(value || "").trim().replace(/^ETSY-/i, "").toUpperCase();
function inventoryMatches(data, order) {
  const items = order?.items?.length ? order.items : [order];
  return items.map((item) => {
    const sku = String(item?.sku || "").trim();
    return Boolean(sku && data.inventory.some((row) => row.sku === sku));
  });
}
export function proxyPrintTypeOf(data, order) {
  return inventoryMatches(data, order).every(Boolean) ? "库存货" : "非库存货";
}
function orderInventoryCheck(data, order) {
  const items = order.items?.length ? order.items : [{ sku: order.sku, quantity: order.quantity }];
  const requirements = new Map();
  let allSkusPresent = true;
  let invalidQuantity = false;
  for (const item of items) {
    const sku = String(item.sku || "").trim();
    const quantity = Number(item.quantity);
    if (!sku) { allSkusPresent = false; continue; }
    if (!Number.isInteger(quantity) || quantity <= 0) { invalidQuantity = true; continue; }
    requirements.set(sku, (requirements.get(sku) || 0) + quantity);
  }
  const shortages = [];
  if (!allSkusPresent) shortages.push("有商品未填写 SKU");
  if (invalidQuantity) shortages.push("有商品数量无效");
  for (const [sku, quantity] of requirements) {
    const inventory = data.inventory.find((row) => row.sku === sku);
    if (!inventory) shortages.push(`${sku} 未建立库存`);
    else if (Number(inventory.quantity) < quantity)
      shortages.push(`${sku} 需要 ${quantity}，当前 ${inventory.quantity}`);
  }
  if (!requirements.size) shortages.push("订单没有可核对的 SKU");
  return { requirements, shortages };
}
function syncPdfOrderNumbers(data) {
  for (const order of data.orders) {
    if (order.sourceType === "pdf" && typeof order.externalId === "string" && order.externalId.trim())
      order.number = `ETSY-${order.externalId.trim().replace(/^ETSY-/i, "")}`;
  }
}
function syncOrderDefaults(data) {
  if (!data || typeof data !== "object") return;
  if (!Array.isArray(data.inventory)) data.inventory = [];
  if (!Array.isArray(data.customsCategories)) data.customsCategories = [];
  if (!Array.isArray(data.craftCategories))
    data.craftCategories = [{ id: "CRAFT-UNCATEGORIZED", name: "未分类", parentId: "", notes: "旧订单及尚未归类的订单", enabled: true }];
  if (!data.settings || typeof data.settings !== "object") data.settings = {};
  if (!Array.isArray(data.settings.catalogMigrations)) data.settings.catalogMigrations = [];
  const sfMigration = "sf-international-products-2026-12-14-v2";
  if (!data.settings.catalogMigrations.includes(sfMigration)) {
    if (!Array.isArray(data.presets)) data.presets = [];
    data.presets = data.presets.filter((row) => !(row.provider === "SF IECS" && row.productCode === "INT0054"));
    for (const preset of SF_INTERNATIONAL_PRESETS)
      if (!data.presets.some((row) => row.id === preset.id || (preset.productCode && row.productCode === preset.productCode)))
        data.presets.push(structuredClone(preset));
    data.settings.catalogMigrations.push(sfMigration);
  }
  const yanwenMigration = "yanwen-products-2026-12-15-v1";
  if (!data.settings.catalogMigrations.includes(yanwenMigration)) {
    if (!Array.isArray(data.presets)) data.presets = [];
    for (const preset of YANWEN_PRESETS)
      if (!data.presets.some((row) => row.id === preset.id ||
          (row.provider === "Yanwen" && (row.productCode === preset.productCode || row.channel === preset.channel))))
        data.presets.push(structuredClone(preset));
    data.settings.catalogMigrations.push(yanwenMigration);
  }
  const fourpxMigration = "fourpx-products-2026-12-15-v1";
  if (!data.settings.catalogMigrations.includes(fourpxMigration)) {
    if (!Array.isArray(data.presets)) data.presets = [];
    for (const preset of FOURPX_PRESETS)
      if (!data.presets.some((row) => row.id === preset.id ||
          (/递四方|4px/i.test(row.provider === "其他" ? row.providerName || "" : row.provider || "") &&
           (row.productCode === preset.productCode || row.channel === preset.channel))))
        data.presets.push(structuredClone(preset));
    data.settings.catalogMigrations.push(fourpxMigration);
  }
  const takesendMigration = "takesend-products-2026-12-15-v1";
  if (!data.settings.catalogMigrations.includes(takesendMigration)) {
    if (!Array.isArray(data.presets)) data.presets = [];
    for (const preset of TAKESEND_PRESETS)
      if (!data.presets.some((row) => row.id === preset.id ||
          (/泰嘉|takesend/i.test(row.provider === "其他" ? row.providerName || "" : row.provider || "") &&
           (row.productCode === preset.productCode || row.channel === preset.channel))))
        data.presets.push(structuredClone(preset));
    data.settings.catalogMigrations.push(takesendMigration);
  }
  for (const preset of data.presets || []) {
    if (!LABEL_SOURCES.includes(preset.labelSource)) preset.labelSource = "物流商官方面单";
    if (!LABEL_FORMATS.includes(preset.labelFormat)) preset.labelFormat = "PDF";
    if (!LABEL_PAPERS.includes(preset.paper)) preset.paper = "100×150mm";
    if (!LABEL_ORIENTATIONS.includes(preset.labelOrientation)) preset.labelOrientation = "纵向";
    if (!LABEL_SCALE_MODES.includes(preset.labelScaleMode)) preset.labelScaleMode = "原始尺寸";
    if (!Number.isInteger(Number(preset.labelCopies)) || Number(preset.labelCopies) < 1 || Number(preset.labelCopies) > 9)
      preset.labelCopies = 1;
    else preset.labelCopies = Number(preset.labelCopies);
    if (typeof preset.labelTemplate !== "string") preset.labelTemplate = "";
  }
  for (const category of data.craftCategories)
    if (!Object.hasOwn(category, "parentId")) category.parentId = "";
  for (const order of data.orders || []) {
    const subtotal = order.subtotal === null || order.subtotal === "" ? NaN : Number(order.subtotal);
    if (order.sourceType === "pdf" && Number.isFinite(subtotal) && order.amountBasis !== "subtotal") {
      const previousAmount = Number(order.amount);
      if ((order.orderTotal === undefined || order.orderTotal === null || order.orderTotal === "") &&
          Number.isFinite(previousAmount) && Math.abs(previousAmount - subtotal) > 0.02)
        order.orderTotal = previousAmount;
      order.amount = subtotal;
      order.amountBasis = "subtotal";
    }
    if (!Object.hasOwn(order, "stockStatus")) order.stockStatus = "有货";
    if (order.sourceType === "pdf" && order.status === "待复核" && order.source?.confirmedAt &&
        !orderInventoryCheck(data, order).shortages.length) {
      order.stockStatus = "有货";
      order.status = "待选物流";
    }
    if (!String(order.craftCategory || "").trim()) order.craftCategory = "未分类";
    if (order.proxyPrintStatus !== undefined && !Object.hasOwn(order, "proxyPrintType"))
      order.proxyPrintType = proxyPrintTypeOf(data, order);
    // Correct only legacy automatic non-inventory availability. Preserve staff decisions and reservations.
    if (order.proxyPrintType === "非库存货" && order.status === "仓库处理中" &&
        !order.archived && !order.inventoryReservation && order.proxyStockMode !== "manual" &&
        data.shipments?.some((shipment) => shipment.id === order.proxyPrintShipmentId &&
          shipment.orderId === order.id && shipment.live && shipment.status !== "已取消")) {
      const manuallySet = order.proxyStockManual || data.audit?.some((entry) => entry.target === order.id &&
        ["切换非库存货状态", "人工确认代打单库存"].includes(entry.action) &&
        (!order.proxyPrintQueuedAt || entry.at >= order.proxyPrintQueuedAt));
      if (!manuallySet) order.stockStatus = order.proxyPrintStatus = "缺货";
      order.proxyStockMode = "manual";
      order.proxyStockManual = Boolean(manuallySet);
      delete order.proxyPrintShortages;
    }
  }
}
const field = (key, label, type = "text", options = {}) => ({
  key,
  label,
  type,
  ...options,
});
export const catalogs = {
  craftCategories: {
    title: "工艺项目分类",
    singular: "工艺项目分类",
    fields: [
      field("name", "分类名称", "text", { required: true }),
      field("parentId", "上级分类", "select", { options: [["", "无（一级分类）"]] }),
      field("notes", "分类说明", "textarea"),
    ],
  },
  stores: {
    title: "店铺资料",
    singular: "店铺",
    fields: [
      field("code", "店铺短码", "text", { required: true }),
      field("name", "店铺名称", "text", { required: true }),
      field("owner", "负责人"),
      field("warehouse", "默认仓库"),
      field("notes", "备注", "textarea"),
    ],
  },
  warehouses: {
    title: "仓库与发件资料",
    singular: "仓库",
    fields: [
      field("code", "仓库代码", "text", { required: true }),
      field("name", "仓库名称", "text", { required: true }),
      field("sender", "发件人", "text", { required: true }),
      field("company", "发件公司"),
      field("state", "州 / 省"),
      field("email", "发件邮箱", "email"),
      field("phone", "联系电话"),
      field("country", "国家代码"),
      field("city", "城市"),
      field("postal", "邮编"),
      field("address", "发件地址", "textarea"),
      field("owner", "处理人员"),
    ],
  },
  presets: {
    title: "物流方案与渠道",
    singular: "物流方案",
    fields: [
      field("name", "方案名称", "text", { required: true }),
      field("provider", "物流商", "select", {
        options: ["YunExpress", "SF IECS", "Yanwen", "其他"],
      }),
      field("providerName", "其他物流商名称"),
      field("account", "物流账号名称"),
      field("channel", "渠道代码", "text", { required: true }),
      field("productCode", "产品代码"),
      field("labelSource", "面单来源", "select", { options: LABEL_SOURCES, required: true }),
      field("labelFormat", "面单文件格式", "select", { options: LABEL_FORMATS, required: true }),
      field("countries", "支持国家（逗号分隔）"),
      field("paper", "面单纸张", "select", { options: LABEL_PAPERS, required: true }),
      field("labelOrientation", "打印方向", "select", { options: LABEL_ORIENTATIONS, required: true }),
      field("labelScaleMode", "缩放方式", "select", { options: LABEL_SCALE_MODES, required: true }),
      field("labelCopies", "默认份数", "number", { min: 1, required: true }),
      field("labelTemplate", "自定义模板"),
      field("weightLimit", "重量上限(g)", "number", { min: 1 }),
      field("notes", "使用说明", "textarea"),
    ],
  },
  skus: {
    title: "SKU 与申报模板",
    singular: "SKU",
    fields: [
      field("code", "内部 SKU", "text", { required: true }),
      field("name", "商品名称", "text", { required: true }),
      field("platformSku", "平台 SKU"),
      field("variation", "规格 / 颜色"),
      field("englishName", "英文申报名"),
      field("hsCode", "HS Code"),
      field("weight", "单件重量(g)", "number", { min: 1, required: true }),
      field("value", "申报价值", "number", { min: 0, required: true }),
      field("currency", "币种", "select", {
        options: ["USD", "CNY", "EUR", "JPY", "GBP"],
      }),
      field("origin", "原产国"),
      field("material", "材质"),
      field("usage", "用途"),
      field("warehouse", "默认仓库"),
      field("notes", "电池 / 液体 / 磁性等说明", "textarea"),
    ],
  },
  inventory: {
    title: "库存",
    singular: "库存记录",
    fields: [
      field("sku", "SKU", "text", { required: true }),
      field("quantity", "库存数量", "number", { min: 0, required: true }),
    ],
  },
  customsCategories: {
    title: "报关品类",
    singular: "报关品类",
    fields: [
      field("name", "中文名称", "text", { required: true }),
      field("englishName", "英文名称", "text", { required: true }),
      field("hsCode", "海关编码", "text", { required: true }),
      field("material", "材质", "text", { required: true }),
      field("usage", "用途", "text", { required: true }),
      field("value", "默认申报金额", "number", { min: 0, required: true }),
      field("currency", "申报币种", "select", { options: ["USD", "CNY", "EUR", "GBP", "JPY"], required: true }),
      field("manufacturerId", "制造商识别码"),
      field("euMPid", "欧盟 M-PID"),
      field("euNsPid", "欧盟 NS-PID"),
      field("euSPid", "欧盟 S-PID"),
      field("notes", "备注", "textarea"),
    ],
  },
  templates: {
    title: "面单与打印模板",
    singular: "打印模板",
    fields: [
      field("name", "模板名称", "text", { required: true }),
      field("kind", "单据类型", "select", {
        options: ["仓库拣货单", "演练包裹标签", "转运单"],
      }),
      field("paper", "纸张", "select", {
        options: ["A4", "100×150mm", "100×100mm"],
      }),
      field("version", "模板版本"),
      field("footer", "页脚说明", "textarea"),
    ],
  },
  prices: {
    title: "价格版本",
    singular: "价格版本",
    fields: [
      field("name", "版本名称", "text", { required: true }),
      field("provider", "物流商"),
      field("country", "国家代码"),
      field("firstWeight", "首重(g)", "number", { min: 1, required: true }),
      field("firstPrice", "首重价格", "number", { min: 0, required: true }),
      field("stepWeight", "续重(g)", "number", { min: 1, required: true }),
      field("stepPrice", "续重价格", "number", { min: 0, required: true }),
      field("currency", "币种", "select", { options: ["CNY", "USD", "JPY"] }),
      field("effective", "生效日期", "date", { required: true }),
    ],
  },
};

export function seedWorkspace() {
  const timestamp = now();
  const day = timestamp.slice(0, 10);
  const orders = [
    {
      id: "ORD-001",
      number: "ZY-261123-0142",
      externalId: "ETSY-38102942",
      store: "Hana Metal",
      recipient: "Emma R.",
      country: "US",
      city: "Seattle",
      postal: "98101",
      address: "100 Example Street",
      phone: "",
      email: "",
      product: "Brass bookmark",
      sku: "BM-01",
      variation: "黄铜",
      customization: "定制刻字",
      quantity: 2,
      amount: 48,
      currency: "USD",
      weight: 180,
      stockStatus: "有货",
      status: "待复核",
    },
    {
      id: "ORD-002",
      number: "ZY-261123-0139",
      externalId: "ETSY-38102939",
      store: "Hana Metal",
      recipient: "Luca B.",
      country: "IT",
      city: "Milano",
      postal: "20121",
      address: "20 Example Street",
      product: "Custom name plate",
      sku: "NP-01",
      variation: "银色 / 10cm",
      quantity: 1,
      amount: 32,
      currency: "EUR",
      weight: 240,
      stockStatus: "有货",
      status: "待选物流",
    },
    {
      id: "ORD-003",
      number: "ZY-261123-0087",
      externalId: "ETSY-38102887",
      store: "Moon Needle",
      recipient: "Olivia T.",
      country: "GB",
      city: "London",
      postal: "SW1A 1AA",
      address: "30 Example Road",
      product: "Embroidery kit",
      sku: "EK-01",
      variation: "花卉 / 标准套装",
      quantity: 1,
      amount: 29,
      currency: "GBP",
      weight: 320,
      stockStatus: "有货",
      status: "仓库处理中",
    },
    {
      id: "ORD-004",
      number: "ZY-261122-0134",
      externalId: "ETSY-38102734",
      store: "Hana Metal",
      recipient: "Noah S.",
      country: "CA",
      city: "Toronto",
      postal: "M5V 1A1",
      address: "40 Example Avenue",
      product: "Metal luggage tag",
      sku: "LT-01",
      variation: "黑色",
      quantity: 3,
      amount: 54,
      currency: "USD",
      weight: 280,
      stockStatus: "有货",
      status: "已发货",
    },
  ].map((o) => ({
    ...o,
    synthetic: true,
    createdAt: timestamp,
    updatedAt: timestamp,
    deadline: day,
    handler: "admin",
    notes: "演练样例，请勿用于真实发货",
    attachments: [],
  }));
  return {
    version: 1,
    revision: 0,
    orders,
    shipments: [
      {
        id: "SHP-003",
        orderId: "ORD-003",
        provider: "YunExpress",
        channel: "演练标准专线",
        warehouse: "东京仓",
        tracking: "DEMO-YT000003",
        status: "待交运",
        weight: 320,
        fee: 36,
        createdAt: timestamp,
        events: [],
      },
      {
        id: "SHP-004",
        orderId: "ORD-004",
        provider: "SF IECS",
        channel: "演练国际标快",
        warehouse: "上海仓",
        tracking: "DEMO-SF000004",
        status: "运输异常",
        exception: "地址待确认",
        weight: 280,
        fee: 42,
        createdAt: timestamp,
        events: [
          {
            at: timestamp,
            text: "演练事件：收件地址待确认",
            location: "Toronto",
          },
        ],
      },
    ],
    tasks: [
      {
        id: "WH-003",
        orderId: "ORD-003",
        shipmentId: "SHP-003",
        warehouse: "东京仓",
        status: "待领取",
        owner: "",
        weight: 0,
        createdAt: timestamp,
      },
      {
        id: "WH-004",
        orderId: "ORD-004",
        shipmentId: "SHP-004",
        warehouse: "上海仓",
        status: "已交运",
        owner: "admin",
        weight: 280,
        createdAt: timestamp,
      },
    ],
    returns: [
      {
        id: "RET-004",
        orderId: "ORD-004",
        shipmentId: "SHP-004",
        status: "待回填",
      },
    ],
    craftCategories: [
      {
        id: "CRAFT-UNCATEGORIZED",
        name: "未分类",
        parentId: "",
        notes: "旧订单及尚未归类的订单",
        enabled: true,
      },
    ],
    stores: [
      {
        id: "ST-01",
        code: "HM",
        name: "Hana Metal",
        owner: "admin",
        warehouse: "东京仓",
        enabled: true,
      },
      {
        id: "ST-02",
        code: "MN",
        name: "Moon Needle",
        owner: "admin",
        warehouse: "上海仓",
        enabled: true,
      },
    ],
    warehouses: [
      {
        id: "W-01",
        code: "TYO",
        name: "东京仓",
        sender: "演练发件人",
        country: "JP",
        city: "Tokyo",
        address: "演练地址",
        enabled: true,
      },
      {
        id: "W-02",
        code: "SHA",
        name: "上海仓",
        sender: "演练发件人",
        country: "CN",
        city: "Shanghai",
        address: "演练地址",
        enabled: true,
      },
    ],
    presets: [
      {
        id: "P-01",
        name: "云途标准专线",
        provider: "YunExpress",
        channel: "演练标准专线",
        countries: "US,GB,CA,IT",
        weightLimit: 2000,
        paper: "100×150mm",
        enabled: true,
      },
      ...structuredClone(SF_INTERNATIONAL_PRESETS),
      ...structuredClone(YANWEN_PRESETS),
      ...structuredClone(FOURPX_PRESETS),
      ...structuredClone(TAKESEND_PRESETS),
    ],
    skus: [
      {
        id: "SKU-01",
        code: "BM-01",
        name: "Brass bookmark",
        englishName: "Brass bookmark",
        weight: 90,
        value: 12,
        currency: "USD",
        hsCode: "830629",
        origin: "CN",
        enabled: true,
      },
      {
        id: "SKU-02",
        code: "NP-01",
        name: "Custom name plate",
        englishName: "Name plate",
        weight: 240,
        value: 16,
        currency: "USD",
        origin: "CN",
        enabled: true,
      },
      {
        id: "SKU-03",
        code: "EK-01",
        name: "Embroidery kit",
        weight: 320,
        value: 18,
        currency: "USD",
        origin: "CN",
        enabled: true,
      },
      {
        id: "SKU-04",
        code: "LT-01",
        name: "Metal luggage tag",
        weight: 90,
        value: 9,
        currency: "USD",
        origin: "CN",
        enabled: true,
      },
    ],
    inventory: [
      { id: "INV-01", sku: "BM-01", quantity: 100, imageFileId: "", updatedAt: timestamp },
      { id: "INV-02", sku: "NP-01", quantity: 100, imageFileId: "", updatedAt: timestamp },
      { id: "INV-03", sku: "EK-01", quantity: 100, imageFileId: "", updatedAt: timestamp },
      { id: "INV-04", sku: "LT-01", quantity: 100, imageFileId: "", updatedAt: timestamp },
    ],
    customsCategories: [],
    templates: [
      {
        id: "TPL-01",
        name: "标准仓库拣货单",
        kind: "仓库拣货单",
        paper: "A4",
        version: "1.0",
        footer: "请核对商品规格与数量",
        enabled: true,
      },
      {
        id: "TPL-02",
        name: "演练包裹标签",
        kind: "演练包裹标签",
        paper: "100×150mm",
        version: "1.0",
        enabled: true,
      },
    ],
    prices: [
      {
        id: "PRICE-01",
        name: "演练报价 2026",
        provider: "YunExpress",
        country: "US",
        firstWeight: 100,
        firstPrice: 18,
        stepWeight: 100,
        stepPrice: 6,
        currency: "CNY",
        effective: day,
        enabled: true,
      },
    ],
    audit: [
      {
        id: uid("LOG"),
        at: timestamp,
        actor: "系统",
        action: "初始化演练工作区",
        target: "浏览器本地",
        detail: "样例与真实生产数据隔离",
      },
    ],
    settings: { printer: "系统默认打印机", paper: "A4", autoPrint: false },
  };
}

export class WorkspaceStore {
  constructor(storage, actor = "admin") {
    this.storage = storage;
    this.actor = actor;
    const raw = storage.getItem(STORAGE_KEY);
    this.data = raw ? JSON.parse(raw) : seedWorkspace();
    syncOrderDefaults(this.data);
    this.validate(this.data);
    syncPdfOrderNumbers(this.data);
  }
  validate(data) {
    syncOrderDefaults(data);
    if (
      !data ||
      data.version !== 1 ||
      ![
        "orders",
        "shipments",
        "tasks",
        "returns",
        "audit",
        ...Object.keys(catalogs),
      ].every((k) => Array.isArray(data[k]))
    )
      throw new Error(
        "本地工作区数据格式不兼容。请保留浏览器数据并联系维护人员，原数据未被覆盖。",
      );
    for (const key of [
      "orders",
      "shipments",
      "tasks",
      "returns",
      ...Object.keys(catalogs),
    ]) {
      const ids = data[key].map((r) => r?.id);
      if (
        ids.some((id) => typeof id !== "string" || !/^[\w-]+$/.test(id)) ||
        new Set(ids).size !== ids.length
      )
        throw new Error("工作区包含无效或重复记录 ID。");
    }
    const craftById = new Map(data.craftCategories.map((category) => [category.id, category]));
    if (
      data.craftCategories.some((category) => {
        const parentId = category.parentId ?? "";
        const parent = parentId ? craftById.get(parentId) : null;
        return (
          typeof category.name !== "string" ||
          !category.name.trim() ||
          typeof parentId !== "string" ||
          parentId === category.id ||
          (parentId && (!parent || parent.parentId))
        );
      }) ||
      new Set(data.craftCategories.map((category) => category.name)).size !== data.craftCategories.length
    )
      throw new Error("工艺项目分类层级数据无效。");
    if (
      data.orders.some(
        (o) =>
          !Number.isInteger(o.quantity) ||
          o.quantity < 1 ||
          !Number.isFinite(o.amount) ||
          (o.processed !== undefined && typeof o.processed !== "boolean") ||
          typeof o.craftCategory !== "string" ||
          !o.craftCategory.trim() ||
          !data.craftCategories.some((category) => category.name === o.craftCategory) ||
          !ORDER_STATES.includes(o.status) ||
          !STOCK_STATES.includes(o.stockStatus ?? "有货") ||
          (o.proxyPrintStatus !== undefined &&
            (!STOCK_STATES.includes(o.proxyPrintStatus) || !PROXY_PRINT_TYPES.includes(o.proxyPrintType))),
      )
    )
      throw new Error("工作区订单数据无效。");
    if (
      data.inventory.some((row) =>
        typeof row.sku !== "string" ||
        !row.sku.trim() ||
        !Number.isInteger(Number(row.quantity)) ||
        Number(row.quantity) < 0 ||
        (row.imageFileId !== undefined && typeof row.imageFileId !== "string"),
      ) ||
      new Set(data.inventory.map((row) => row.sku)).size !== data.inventory.length
    )
      throw new Error("库存 SKU 或数量数据无效。");
    if (
      data.customsCategories.some((row) =>
        [row.name, row.englishName, row.hsCode, row.material, row.usage, row.currency]
          .some((value) => typeof value !== "string" || !value.trim()) ||
        !Number.isFinite(Number(row.value)) || Number(row.value) < 0 ||
        !["USD", "CNY", "EUR", "GBP", "JPY"].includes(row.currency),
      ) ||
      new Set(data.customsCategories.map((row) => row.name)).size !== data.customsCategories.length
    )
      throw new Error("报关品类名称、海关编码或申报资料无效。");
    for (const order of data.orders) {
      if (order.items !== undefined && (!Array.isArray(order.items) || !order.items.length ||
          order.items.some((i) => !i || typeof i.title !== "string" || !i.title.trim() || !Number.isInteger(i.quantity) || i.quantity < 1) ||
          order.items.reduce((sum, i) => sum + i.quantity, 0) !== order.quantity))
        throw new Error("工作区商品明细或数量合计无效。");
    }
    if (
      data.shipments.some(
        (s) =>
          !Array.isArray(s.events) ||
          !Number.isFinite(s.weight) ||
          !Number.isFinite(s.fee) ||
          (s.customsDeclaration !== undefined &&
            (!s.customsDeclaration ||
              [s.customsDeclaration.name, s.customsDeclaration.englishName, s.customsDeclaration.hsCode,
                s.customsDeclaration.material, s.customsDeclaration.usage, s.customsDeclaration.currency]
                .some((value) => typeof value !== "string" || !value.trim()) ||
              !Number.isFinite(Number(s.customsDeclaration.value)) ||
              Number(s.customsDeclaration.value) < 0)),
      ) ||
      data.tasks.some(
        (t) =>
          !Number.isFinite(t.weight) ||
          ![...TASK_STATES, "已取消"].includes(t.status),
      )
    )
      throw new Error("工作区物流或仓库数据无效。");
    const orderIds = new Set(data.orders.map((o) => o.id));
    const shipIds = new Set(data.shipments.map((s) => s.id));
    if (
      [...data.shipments, ...data.tasks, ...data.returns].some(
        (r) => !orderIds.has(r.orderId),
      ) ||
      [...data.tasks, ...data.returns].some((r) => !shipIds.has(r.shipmentId))
    )
      throw new Error("工作区业务引用不完整。");
    if (
      !data.settings ||
      typeof data.settings !== "object" ||
      !Number.isInteger(data.revision) ||
      data.revision < 0
    )
      throw new Error("工作区设置或版本无效。");
  }
  commit(action, target, fn, detail = "") {
    const latest = this.storage.getItem(STORAGE_KEY);
    if (latest && JSON.parse(latest).revision !== this.data.revision)
      throw new Error("其他标签页已更新数据，请刷新后再操作。");
    const draft = structuredClone(this.data);
    const result = fn(draft);
    syncOrderDefaults(draft);
    syncPdfOrderNumbers(draft);
    draft.audit.unshift({
      id: uid("LOG"),
      at: now(),
      actor: this.actor,
      action,
      target,
      detail,
    });
    draft.audit = draft.audit.slice(0, 1000);
    draft.revision++;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(draft));
    } catch {
      throw new Error("浏览器存储空间不足或不可用，修改未保存。请先导出备份。");
    }
    this.data = draft;
    return result;
  }
  saveOrder(values, id) {
    values = { ...values };
    delete values.profitInputs;
    values.craftCategory = String(values.craftCategory || "未分类").trim();
    const allowDuplicateOrderNumber = !id && values.allowDuplicateOrderNumber === true;
    const overwriteExisting = Boolean(id && values.overwriteExisting === true);
    delete values.allowDuplicateOrderNumber;
    delete values.overwriteExisting;
    if (Array.isArray(values.items)) {
      if (!values.items.length || values.items.length > 100) throw new Error("每笔订单需要 1–100 条商品明细。");
      values.items = values.items.map((item) => {
        const quantity = Number(item.quantity);
        const unitPrice = item.unitPrice === "" || item.unitPrice == null ? null : Number(item.unitPrice);
        if (!String(item.title || "").trim() || !Number.isInteger(quantity) || quantity < 1 || quantity > 100000)
          throw new Error("每条商品明细都需要名称和有效的正整数数量。");
        if (unitPrice !== null && (!Number.isFinite(unitPrice) || unitPrice < 0)) throw new Error("商品单价不能为负数。");
        const customization = item.customization ?? "";
        if (typeof customization !== "string" || customization.length > 8000)
          throw new Error("定制内容必须是文字，且不能超过 8000 个字符。");
        const previous = id && item.imageFileId && this.data.orders.find((o) => o.id === id)?.items?.find((row) => row.imageFileId === item.imageFileId);
        return { ...(previous?.originalImageFileId ? { originalImageFileId: previous.originalImageFileId } : {}),
          ...item, title: String(item.title).trim(), quantity, unitPrice, customization };
      });
      values.product = values.items.map((i) => i.title).join(" / ");
      values.sku = values.items.map((i) => i.sku || "").filter(Boolean).join(" / ");
      values.quantity = values.items.reduce((sum, i) => sum + i.quantity, 0);
    }
    if (values.amount == null || values.amount === "") throw new Error("请填写订单金额（Subtotal）。");
    for (const key of ["store", "externalId"]) values[key] = String(values[key] || "").trim();
    const required = [
      "store",
      "recipient",
      "country",
      "city",
      "postal",
      "address",
      "product",
    ];
    if (required.some((k) => !String(values[k] || "").trim()))
      throw new Error("请填写店铺、完整收件资料和商品名称。");
    if (
      !Number.isInteger(Number(values.quantity)) ||
      Number(values.quantity) < 1
    )
      throw new Error("商品数量必须为正整数。");
    if (!Number.isFinite(Number(values.amount)) || Number(values.amount) < 0)
      throw new Error("订单金额不能小于零。");
    if (!/^[A-Za-z]{2}$/.test(values.country))
      throw new Error("国家使用两位代码，例如 US、GB。");
    if (!ORDER_CURRENCIES.includes(values.currency))
      throw new Error("请选择支持的币种。");
    if (!STOCK_STATES.includes(values.stockStatus))
      throw new Error("请选择库存状态：有货或缺货。");
    if (!this.data.craftCategories.some((category) => category.name === values.craftCategory))
      throw new Error("请选择有效的工艺项目分类。");
    if (
      !Number.isFinite(Number(values.weight || 0)) ||
      Number(values.weight || 0) < 0
    )
      throw new Error("预估重量不能小于零。");
    const nextId = id || uid("ORD");
    this.commit(overwriteExisting ? "覆盖订单" : id ? "编辑订单" : "创建订单", nextId, (d) => {
      const old = d.orders.find((o) => o.id === id);
      if (id && !old) throw new Error("订单不存在。");
      if (old && !["待复核", "待选物流"].includes(old.status))
        throw new Error("该订单已进入仓库或已结束，不能编辑。");
      if (
        !id &&
        values.sourceType === "pdf" &&
        !allowDuplicateOrderNumber &&
        normalizePlatformOrderNumber(values.externalId) &&
        d.orders.some((o) =>
          normalizePlatformOrderNumber(o.externalId) === normalizePlatformOrderNumber(values.externalId),
        )
      )
        throw new Error(`系统中已存在相同订单号 ${values.externalId}，本次订单未记录。`);
      if (
        values.externalId &&
        !allowDuplicateOrderNumber &&
        (!old || old.externalId !== values.externalId || old.store !== values.store) &&
        d.orders.some(
          (o) =>
            o.id !== id &&
            o.externalId === values.externalId &&
            o.store === values.store,
        )
      )
        throw new Error("同一店铺已存在该平台订单号。");
      const giftMessage = values.giftMessage === undefined ? old?.giftMessage ?? "" : values.giftMessage ?? "";
      if (typeof giftMessage !== "string" || giftMessage.length > 8000)
        throw new Error("礼品留言必须是文字，且不能超过 8000 个字符。");
      const customization = values.customization === undefined ? old?.customization ?? "" : values.customization ?? "";
      if (typeof customization !== "string" || customization.length > 8000)
        throw new Error("定制内容必须是文字，且不能超过 8000 个字符。");
      const order = {
        ...old,
        ...values,
        giftMessage,
        customization,
        id: nextId,
        quantity: Number(values.quantity),
        amount: Number(values.amount),
        weight: Number(values.weight) || 0,
        country: values.country.toUpperCase(),
        status: "待复核",
        number: old?.number || uid("ZY"),
        synthetic: values.sourceType === "pdf" ? false : old?.synthetic ?? true,
        handler: this.actor,
        createdAt: old?.createdAt || now(),
        updatedAt: now(),
        attachments: values.attachments || old?.attachments || [],
      };
      if (order.sourceType === "pdf" && order.source?.confirmedAt) {
        order.stockStatus = orderInventoryCheck(d, order).shortages.length ? "缺货" : "有货";
        if (order.stockStatus === "有货") order.status = "待选物流";
      }
      if (old && old.currency !== order.currency && order.profitInputs) {
        delete order.profitInputs.received;
        order.profitInputs.rates = {};
      }
      if (old) d.orders[d.orders.indexOf(old)] = order;
      else d.orders.unshift(order);
    });
    return nextId;
  }
  applyReview(d, id, skuCodes) {
    const o = d.orders.find((o) => o.id === id);
    if (!o || o.status !== "待复核") throw new Error("仅待复核订单可以确认。");
    const items = o.items?.length ? o.items : [{ quantity: o.quantity, sku: o.sku }];
    const codes = skuCodes == null ? items.map((item) => item.sku || "") : Array.isArray(skuCodes) ? skuCodes : [skuCodes];
    if (codes.length !== items.length) throw new Error("商品明细数量不一致，请重新打开订单核对。");
    let weight = 0;
    let completeWeight = true;
    const mapped = items.map((item, index) => {
      const code = codes[index] ?? "";
      if (typeof code !== "string" || code.length > 2000) throw new Error(`第 ${index + 1} 条商品的 SKU 格式无效。`);
      const sku = d.skus.find((s) => s.enabled && s.code === code);
      if (sku && Number.isFinite(Number(sku.weight)) && Number(sku.weight) > 0) weight += Number(sku.weight) * item.quantity;
      else completeWeight = false;
      return { ...item, sku: code };
    });
    if (o.items?.length) o.items = mapped;
    Object.assign(o, { sku: mapped.map((i) => i.sku).filter(Boolean).join(" / "), weight: o.weight || (completeWeight ? weight : 0),
      status: "待选物流", updatedAt: now() });
  }
  review(id, skuCodes) {
    this.commit("确认复核", id, (d) => this.applyReview(d, id, skuCodes));
  }
  reviewOrders(ids) {
    this.commit("批量复核", `${ids.length} 笔订单`, (d) => {
      for (const id of ids) {
        const o = d.orders.find((o) => o.id === id);
        this.applyReview(d, id, o?.items?.length ? o.items.map((i) => i.sku) : o?.sku);
      }
    });
  }
  saveOrderProfit(id, values) {
    return this.commit("保存订单成本与汇率", id, (data) => {
      const order = data.orders.find((o) => o.id === id && !o.archived && o.status !== "已取消");
      if (!order) throw new Error("订单不存在、已归档或已取消。");
      order.profitInputs = profitInputs(values);
      order.updatedAt = now();
    });
  }
  toggleOrderProcessed(id) {
    return this.commit("切换订单处理标记", id, (d) => {
      const order = d.orders.find((row) => row.id === id);
      if (!order) throw new Error("订单不存在。");
      order.processed = !Boolean(order.processed);
      order.updatedAt = now();
      return order.processed;
    });
  }
  reserveOrderInventory(data, order) {
    const { requirements, shortages } = orderInventoryCheck(data, order);
    const deductions = [];
    if (!shortages.length) {
      for (const [sku, quantity] of requirements) {
        const inventory = data.inventory.find((row) => row.sku === sku);
        inventory.quantity = Number(inventory.quantity) - quantity;
        inventory.updatedAt = now();
        deductions.push({ sku, quantity });
      }
    }
    return {
      stockStatus: shortages.length ? "缺货" : "有货",
      proxyPrintType: proxyPrintTypeOf(data, order),
      deductions,
      shortages,
    };
  }
  createShipment(orderId, values) {
    return this._createShipment(orderId, values, false);
  }
  _createShipment(orderId, values, live) {
    return this.commit("创建演练物流单", orderId, (d) => {
      const o = d.orders.find((o) => o.id === orderId);
      const p = d.presets.find((p) => p.id === values.preset && p.enabled);
      const customsCategory = d.customsCategories.find(
        (category) => category.id === values.customsCategoryId && category.enabled,
      );
      if (!o || o.status !== "待选物流") throw new Error("请先完成订单复核。");
      if (!p) throw new Error("请选择已启用的物流方案。");
      if (!live && !d.warehouses.some((w) => w.name === values.warehouse && w.enabled))
        throw new Error("请选择已启用的发货仓库。");
      if (!live && !customsCategory)
        throw new Error("请选择已启用的报关品类；请先到业务设置维护海关编码和欧盟代码。");
      const weight = Number(values.weight);
      if (!live && (!Number.isFinite(weight) || weight <= 0))
        throw new Error("包裹重量必须大于零。");
      if (!live && (
        !Number.isFinite(Number(values.fee || 0)) ||
        Number(values.fee || 0) < 0
      ))
        throw new Error("运费不能小于零。");
      if (!live && p.weightLimit && weight > Number(p.weightLimit))
        throw new Error("包裹重量超过当前渠道上限。");
      const vatTaxId = String(values.vatTaxId || "").trim();
      if (!live && vatTaxId.length > 500) throw new Error("VAT / 税号不能超过 500 个字符。");
      if (
        !live &&
        p.countries &&
        !p.countries
          .toUpperCase()
          .split(/[,，\s]+/)
          .includes(o.country)
      )
        throw new Error("该物流方案不支持订单目的国。");
      const shipmentId = uid("SHP");
      const { stockStatus, proxyPrintType, deductions, shortages } = this.reserveOrderInventory(d, o);
      const shipment = {
        id: shipmentId,
        orderId,
        provider: p.provider === "其他" ? p.providerName : p.provider,
        channel: p.channel,
        presetName: p.name,
        presetId: p.id,
        labelSettings: {
          source: p.labelSource,
          format: p.labelFormat,
          paper: p.paper,
          orientation: p.labelOrientation,
          scaleMode: p.labelScaleMode,
          copies: p.labelCopies,
          template: p.labelTemplate || "",
        },
        warehouse: String(values.warehouse || ""),
        weight: Number.isFinite(weight) ? weight : 0,
        fee: Number(values.fee) || 0,
        vatTaxId,
        customsCategoryId: customsCategory?.id || "",
        ...(customsCategory ? { customsDeclaration: {
          name: customsCategory.name,
          englishName: customsCategory.englishName,
          hsCode: customsCategory.hsCode,
          material: customsCategory.material,
          usage: customsCategory.usage,
          value: Number(customsCategory.value),
          currency: customsCategory.currency,
          manufacturerId: customsCategory.manufacturerId || "",
          euMPid: customsCategory.euMPid || "",
          euNsPid: customsCategory.euNsPid || "",
          euSPid: customsCategory.euSPid || "",
        } } : {}),
        tracking: uid("DEMO"),
        status: "待交运",
        createdAt: now(),
        events: [
          {
            at: now(),
            text: "创建演练物流单，未请求物流商",
            location: values.warehouse,
          },
        ],
      };
      d.shipments.unshift(shipment);
      d.tasks.unshift({
        id: uid("WH"),
        orderId,
        shipmentId: shipment.id,
        warehouse: String(values.warehouse || ""),
        status: "待领取",
        owner: "",
        weight: 0,
        createdAt: now(),
      });
      o.status = "仓库处理中";
      o.taxId = vatTaxId;
      o.stockStatus = stockStatus;
      o.proxyPrintStatus = stockStatus;
      o.proxyPrintType = proxyPrintType;
      o.proxyStockManual = false;
      if (live && proxyPrintType === "非库存货") o.proxyStockMode = "manual";
      else delete o.proxyStockMode;
      o.proxyPrintQueuedAt = now();
      o.proxyPrintShipmentId = shipmentId;
      if (deductions.length) o.inventoryReservation = { shipmentId, items: deductions };
      else delete o.inventoryReservation;
      if (shortages.length && !(live && proxyPrintType === "非库存货")) o.proxyPrintShortages = shortages;
      else delete o.proxyPrintShortages;
      o.updatedAt = now();
      return { shipmentId, stockStatus, proxyPrintType, deductions, shortages };
    });
  }
  recordLiveShipment(orderId, values, live) {
    const preset = this.data.presets.find((p) => p.id === values.preset && p.enabled);
    if (!live?.provider || liveProvider(presetProviderName(preset)) !== live.provider)
      throw new Error("正式物流商与所选方案不一致，请核对下单结果。");
    const name = liveNames[live.provider];
    if (!/^[\w-]{1,100}$/.test(String(live.corpBillid || "")) ||
        typeof live.tracking !== "string" || live.tracking.length > 100)
      throw new Error(name + "返回的正式订单号无效。");
    const result = this._createShipment(orderId, values, true);
    const shipment = this.data.shipments.find((row) => row.id === result.shipmentId);
    shipment.tracking = live.tracking;
    shipment.live = { provider: live.provider, corpBillid: live.corpBillid, customerNumber: live.customerNumber,
      ...(live.fourpxTracking ? { fourpxTracking: live.fourpxTracking } : {}) };
    if (live.lastMile || live.carrier)
      shipment.carrierSync = { lastMile: live.lastMile, carrier: live.carrier };
    shipment.events = [{ at: now(), text: `已向${name}正式提交订单`, location: values.warehouse }];
    this.data.audit[0].action = `创建${name}正式物流单`;
    this.storage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    return { ...result, corpBillid: live.corpBillid, tracking: live.tracking };
  }
  updateLiveTracking(shipmentId, tracking, route) {
    if (typeof tracking !== "string" || !tracking.trim() || tracking.length > 100)
      throw new Error("物流商追踪号无效。");
    return this.commit("同步物流商追踪号", shipmentId, (data) => {
      const shipment = data.shipments.find((row) => row.id === shipmentId && Object.hasOwn(liveNames, row.live?.provider));
      if (!shipment || shipment.status === "已取消") throw new Error("未找到有效的正式物流单。");
      if (shipment.tracking !== tracking && shipment.carrierSync) {
        delete shipment.carrierSync.lastMile;
        delete shipment.carrierSync.carrier;
        delete shipment.carrierSync.scans;
      }
      if (route?.fourpxTracking) shipment.live.fourpxTracking = route.fourpxTracking;
      if (route?.lastMile)
        shipment.carrierSync = { ...shipment.carrierSync, lastMile: route.lastMile, carrier: route.carrier };
      if (shipment.tracking === tracking) return tracking;
      shipment.tracking = tracking;
      shipment.events.unshift({ at: now(), text: `${liveName(shipment)}追踪号已更新：${tracking}`, location: shipment.warehouse });
      return tracking;
    });
  }
  recordCarrierSync(shipmentId, update) {
    return this.commit(update.checkedAt ? "同步物流与费用" : "自动同步物流单号与尾程", shipmentId, (data) => {
      const s = data.shipments.find((row) => row.id === shipmentId && row.live && row.status !== "已取消");
      if (!s) throw new Error("未找到有效的正式物流单。");
      const { tracking, fourpxTracking, ...fields } = update;
      const previous = s.carrierSync || {};
      if (tracking && tracking !== s.tracking) {
        s.tracking = tracking;
        s.events.unshift({ at: now(), text: `${liveName(s)}追踪号已更新：${tracking}`, location: s.warehouse });
        delete previous.lastMile;
        delete previous.carrier;
        delete previous.scans;
      }
      if (fourpxTracking) s.live.fourpxTracking = fourpxTracking;
      if (fields.lastMile && fields.lastMile !== previous.lastMile && !fields.carrier) delete previous.carrier;
      // Scans are a replaceable provider snapshot, separate from the internal warehouse log.
      // Missing fields (e.g. an unpaid bill or a temporary outage) cannot erase earlier data.
      s.carrierSync = { ...previous, ...fields };
      return { tracking: s.tracking, issues: fields.issues, checkedAt: fields.checkedAt };
    });
  }
  refreshProxyPrint() {
    return this.commit("刷新代打单", "缺货订单", (d) => {
      const orders = d.orders
        .filter((order) => !order.archived && order.proxyPrintStatus === "缺货" && !order.proxyStockManual &&
          (proxyPrintTypeOf(d, order) === "库存货" || order.proxyStockMode !== "manual"))
        .sort((a, b) => String(a.proxyPrintQueuedAt || "").localeCompare(String(b.proxyPrintQueuedAt || "")));
      let moved = 0, deducted = 0;
      for (const order of orders) {
        const result = this.reserveOrderInventory(d, order);
        order.proxyPrintType = result.proxyPrintType;
        order.proxyPrintShortages = result.shortages;
        if (result.proxyPrintType === "库存货") delete order.proxyStockMode;
        if (result.stockStatus !== "有货") continue;
        const shipmentId = order.proxyPrintShipmentId || d.shipments.find((shipment) => shipment.orderId === order.id && shipment.status !== "已取消")?.id;
        if (!shipmentId) {
          for (const item of result.deductions) {
            const inventory = d.inventory.find((row) => row.sku === item.sku);
            inventory.quantity += item.quantity;
          }
          order.proxyPrintShortages = ["未找到有效物流单"];
          continue;
        }
        order.stockStatus = "有货";
        order.proxyPrintStatus = "有货";
        delete order.proxyStockMode;
        order.proxyPrintShipmentId = shipmentId;
        order.inventoryReservation = { shipmentId, items: result.deductions };
        delete order.proxyPrintShortages;
        order.updatedAt = now();
        moved++;
        deducted += result.deductions.reduce((sum, item) => sum + item.quantity, 0);
      }
      return { checked: orders.length, moved, deducted };
    });
  }
  toggleProxyPrintStock(id) {
    return this.commit("人工确认代打单库存", id, (d) => {
      const order = d.orders.find((row) => row.id === id && !row.archived);
      if (!order || !STOCK_STATES.includes(order.proxyPrintStatus))
        throw new Error("代打单不存在或已经取消。");
      if (order.inventoryReservation)
        throw new Error("该订单已经占用库存，不能手动切换。");
      if (order.proxyPrintStatus === "有货" && !order.proxyStockManual && order.proxyPrintType === "库存货")
        throw new Error("系统已确认库存货有货，不能手动改为缺货。");
      order.proxyPrintStatus = order.proxyPrintStatus === "有货" ? "缺货" : "有货";
      order.proxyStockManual = true;
      order.stockStatus = order.proxyPrintStatus;
      order.updatedAt = now();
      return order.proxyPrintStatus;
    });
  }
  cancelShipment(id, reason) {
    if (!reason?.trim()) throw new Error("请填写取消原因。");
    this.commit(
      "取消演练物流单",
      id,
      (d) => {
        const s = d.shipments.find((s) => s.id === id);
        if (!s || s.status === "已取消")
          throw new Error("该物流单不存在或已经取消。");
        if (s.live) throw new Error("正式物流单不能在工作区直接取消；请先通过物流商正式取消接口处理。");
        if (d.tasks.some((t) => t.shipmentId === id && t.status === "已交运"))
          throw new Error("已交运包裹不可直接取消，请通过异常处理记录结果。");
        s.status = "已取消";
        s.events.unshift({
          at: now(),
          text: `取消演练物流单：${reason}`,
          location: s.warehouse,
        });
        d.tasks
          .filter((t) => t.shipmentId === id)
          .forEach((t) => (t.status = "已取消"));
        const o = d.orders.find((o) => o.id === s.orderId);
        this.restoreInventoryReservation(d, o, id);
        o.status = "待选物流";
        o.updatedAt = now();
      },
      reason,
    );
  }
  cancelLiveShipment(id, corpBillid, reason) {
    return this.commit("撤销正式物流单", id, (d) => {
      const s = d.shipments.find((row) => row.id === id && Object.hasOwn(liveNames, row.live?.provider));
      if (!s || s.status === "已取消" || s.live.corpBillid !== corpBillid)
        throw new Error("正式物流单已变化，请刷新后核对。");
      if (d.tasks.some((task) => task.shipmentId === id && task.status === "已交运"))
        throw new Error("仓库任务已交运，不能直接退回待选择物流。");
      const order = d.orders.find((row) => row.id === s.orderId && !row.archived);
      if (!order || order.status !== "仓库处理中")
        throw new Error("订单状态已变化，请刷新后核对。");
      s.status = "已取消";
      s.events.unshift({ at: now(), text: `${liveName(s)}已撤销单号 ${corpBillid}：${reason}`, location: s.warehouse });
      d.tasks.filter((task) => task.shipmentId === id).forEach((task) => { task.status = "已取消"; });
      this.restoreInventoryReservation(d, order, id);
      order.status = "待选物流";
      order.updatedAt = now();
      return { orderId: order.id, corpBillid };
    }, reason);
  }
  saveOrderImage(orderId, index, values) {
    if (!Number.isInteger(index) || index < 0 || !/^IMG-[\w-]{1,100}$/.test(values?.fileId || ""))
      throw new Error("商品图片信息无效。");
    return this.commit("上传清晰大图", orderId, (data) => {
      const order = data.orders.find((row) => row.id === orderId && !row.archived);
      if (!order) throw new Error("订单不存在或已归档。");
      const items = order.items?.length ? order.items : [{ title: order.product, sku: order.sku || "",
        quantity: order.quantity, variation: order.variation || "", customization: order.customization || "", unitPrice: null }];
      if (!items[index]) throw new Error("商品已变化，请重新打开上传入口。");
      const item = items[index];
      if (!item.originalImageFileId && item.imageFileId) item.originalImageFileId = item.imageFileId;
      const previous = item.imageFileId;
      item.imageFileId = values.fileId;
      item.imageName = String(values.name || "商品大图").slice(0, 300);
      order.items = items;
      order.updatedAt = now();
      const retained = new Set(workspaceFileIds(data));
      return { unusedFileIds: previous && !retained.has(previous) ? [previous] : [] };
    });
  }
  recordDispatchFailure(taskId, reason) {
    if (typeof reason !== "string" || !reason.trim() || reason.length > 1000)
      throw new Error("请填写发货失败原因，最多 1000 字。");
    return this.commit("记录发货失败", taskId, (data) => {
      const task = data.tasks.find((row) => row.id === taskId && !["已取消", "已交运"].includes(row.status));
      const shipment = task && data.shipments.find((row) => row.id === task.shipmentId && row.status !== "已取消");
      if (!task || !shipment) throw new Error("该仓库任务不可标记发货失败。");
      task.dispatchFailure = { reason: reason.trim(), at: now(), actor: this.actor };
      task.updatedAt = now();
      shipment.events.unshift({ at: now(), text: "发货失败：" + reason.trim(), location: task.warehouse });
    });
  }
  shipOrder(shipmentId, values = {}) {
    if (values.confirmed !== true) throw new Error("请确认包裹已交给物流商。");
    return this.commit("确认发货", shipmentId, (data) => {
      const s = data.shipments.find((row) => row.id === shipmentId && row.status !== "已取消");
      const order = s && data.orders.find((row) => row.id === s.orderId && !row.archived);
      if (!s || !order) throw new Error("订单或物流单不可发货，请刷新后核对。");
      if (order.status === "已发货") return { orderId: order.id, alreadyShipped: true };
      if (order.status !== "仓库处理中") throw new Error("当前订单状态不能发货。");
      const tasks = data.tasks.filter((row) => row.shipmentId === s.id && row.status !== "已取消");
      if (!tasks.length) throw new Error("未找到有效仓库任务，请刷新后核对。");
      const at = now();
      for (const task of tasks) {
        Object.assign(task, { status: "已交运", owner: task.owner || this.actor, shippedAt: at, updatedAt: at });
        delete task.dispatchFailure;
      }
      if (!["运输中", "运输异常", "已签收"].includes(s.status)) s.status = "运输中";
      s.shippedAt = at;
      s.events.unshift({ at, text: s.live ? `${liveName(s)}包裹已确认发货` : "演练包裹已确认发货", location: s.warehouse });
      order.status = "已发货";
      order.shippedAt = at;
      order.updatedAt = at;
      if (!data.returns.some((row) => row.shipmentId === s.id))
        data.returns.unshift({ id: uid("RET"), orderId: order.id, shipmentId: s.id, status: "待回填" });
      return { orderId: order.id, alreadyShipped: false };
    });
  }
  advanceTask(id, values = {}) {
    this.commit("推进仓库任务", id, (d) => {
      const t = d.tasks.find((t) => t.id === id);
      if (!t) throw new Error("任务不存在。");
      const index = TASK_STATES.indexOf(t.status);
      if (index < 0 || index === TASK_STATES.length - 1)
        throw new Error("该任务已结束。");
      if (t.status === "待领取") t.owner = this.actor;
      else if (t.owner !== this.actor)
        throw new Error("只能处理自己领取的任务。");
      if (t.status === "待称重") {
        const w = Number(values.weight);
        if (!Number.isFinite(w) || w <= 0)
          throw new Error("请输入有效的实际重量。");
        t.weight = w;
      }
      if (t.status === "待打印" && !values.printed)
        throw new Error("请先预览并确认已经完成打印。");
      if (t.status === "待交运" && !values.confirmed)
        throw new Error("请确认包裹已交运。");
      t.status = TASK_STATES[index + 1];
      t.updatedAt = now();
      const s = d.shipments.find((s) => s.id === t.shipmentId);
      if (t.weight) s.weight = t.weight;
      if (t.status === "已交运") {
        delete t.dispatchFailure;
        s.status = "运输中";
        s.events.unshift({
          at: now(),
          text: s.live ? `${liveName(s)}正式包裹已交运` : "演练包裹已交运",
          location: t.warehouse,
        });
        const o = d.orders.find((o) => o.id === t.orderId);
        o.status = "已发货";
        o.updatedAt = now();
        if (!d.returns.some((r) => r.shipmentId === s.id))
          d.returns.unshift({
            id: uid("RET"),
            orderId: o.id,
            shipmentId: s.id,
            status: "待回填",
          });
      }
    });
  }
  tracking(id, values) {
    if (!values.text?.trim()) throw new Error("请填写物流事件或处理结果。");
    this.commit("记录物流事件", id, (d) => {
      const s = d.shipments.find((s) => s.id === id);
      if (!s || s.status === "已取消") throw new Error("该物流单不可更新。");
      if (
        ["运输中", "运输异常", "已签收"].includes(values.status) &&
        !d.tasks.some((t) => t.shipmentId === id && t.status === "已交运")
      )
        throw new Error("请先完成仓库交运，再记录运输状态。");
      s.events.unshift({
        at: now(),
        text: values.text,
        location: values.location || "",
        source: "人工记录",
      });
      if (["运输中", "运输异常", "已签收"].includes(values.status)) {
        s.status = values.status;
        s.exception = values.status === "运输异常" ? values.text : "";
      }
    });
  }
  confirmReturn(id) {
    this.commit("确认 Etsy 人工回填", id, (d) => {
      const r = d.returns.find((r) => r.id === id);
      if (!r || r.status === "已回填")
        throw new Error("回填任务不存在或已经完成。");
      const shipment = d.shipments.find((s) => s.id === r.shipmentId && s.orderId === r.orderId && s.status !== "已取消");
      if (!shipment || (shipment.live && !lastMileNumber(shipment)))
        throw new Error("尚未取得该包裹的尾程单号，无法确认回填。");
      r.status = "已回填";
      r.at = now();
      r.actor = this.actor;
    });
  }
  saveCatalog(key, values, id) {
    const config = catalogs[key];
    if (!config) throw new Error("未知资料类型。");
    if (key === "craftCategories")
      values = { ...values, parentId: String(values.parentId || "") };
    if (key === "inventory")
      values = {
        ...values,
        sku: String(values.sku || "").trim(),
        quantity: Number(values.quantity),
        imageFileId: String(values.imageFileId || ""),
      };
    if (key === "customsCategories")
      values = {
        ...values,
        value: Number(values.value),
        name: String(values.name || "").trim(),
        englishName: String(values.englishName || "").trim(),
        hsCode: String(values.hsCode || "").trim(),
      };
    if (key === "presets") {
      values = {
        ...values,
        providerName: values.provider === "其他" ? String(values.providerName || "").trim() : "",
        labelCopies: Number(values.labelCopies),
      };
      if (values.provider === "其他" && !values.providerName)
        throw new Error("请选择“其他”时填写物流商名称。");
      if (values.providerName.length > 100)
        throw new Error("物流商名称不能超过 100 个字符。");
      if (!LABEL_SOURCES.includes(values.labelSource) || !LABEL_FORMATS.includes(values.labelFormat) ||
          !LABEL_PAPERS.includes(values.paper) || !LABEL_ORIENTATIONS.includes(values.labelOrientation) ||
          !LABEL_SCALE_MODES.includes(values.labelScaleMode) || !Number.isInteger(values.labelCopies) ||
          values.labelCopies < 1 || values.labelCopies > 9)
        throw new Error("请选择有效的面单来源、格式、纸张、方向、缩放方式和 1–9 份打印数量。");
      if (values.labelSource === "自定义打印模板" && !String(values.labelTemplate || "").trim())
        throw new Error("选择自定义打印模板时，请同时选择模板。");
    }
    for (const f of config.fields) {
      if (f.required && !String(values[f.key] ?? "").trim())
        throw new Error(`请填写${f.label}。`);
      if (
        f.type === "number" &&
        values[f.key] !== "" &&
        values[f.key] !== undefined &&
        (!Number.isFinite(Number(values[f.key])) ||
          Number(values[f.key]) < (f.min ?? 0))
      )
        throw new Error(`${f.label}数值无效。`);
    }
    if (key === "inventory" && !Number.isInteger(values.quantity))
      throw new Error("库存数量必须是大于或等于零的整数。");
    this.commit(
      id ? "编辑" + config.singular : "创建" + config.singular,
      id || values.name || values.code,
      (d) => {
        const row = d[key].find((r) => r.id === id);
        const unique = key === "inventory" ? "sku" : values.code ? "code" : "name";
        if (d[key].some((r) => r.id !== id && r[unique] === values[unique]))
          throw new Error(
            `${config.singular}的${unique === "code" ? "代码" : unique === "sku" ? "SKU" : "名称"}不能重复。`,
          );
        if (key === "craftCategories") {
          const parent = values.parentId
            ? d.craftCategories.find((category) => category.id === values.parentId)
            : null;
          if (row?.id === "CRAFT-UNCATEGORIZED" && (values.name !== "未分类" || values.parentId))
            throw new Error("系统“未分类”用于承接已删除分类的订单，不能改名或调整层级。");
          if (values.parentId && (!parent || parent.id === id))
            throw new Error("请选择有效的上级分类。");
          if (parent?.parentId)
            throw new Error("工艺项目分类最多支持两级，不能在下级分类中继续创建分类。");
          if (parent && !parent.enabled)
            throw new Error("上级分类已停用，请先启用后再创建下级分类。");
          if (values.parentId && id && d.craftCategories.some((category) => category.parentId === id))
            throw new Error("已有下级分类的分类不能改为下级分类。");
        }
        if (
          row &&
          ((key === "stores" &&
            row.name !== values.name &&
            d.orders.some((o) => o.store === row.name)) ||
            (key === "warehouses" &&
              row.name !== values.name &&
              d.tasks.some((t) => t.warehouse === row.name)) ||
            (key === "skus" &&
              row.code !== values.code &&
              d.orders.some((o) => o.sku === row.code)) ||
            (key === "craftCategories" &&
              row.name !== values.name &&
              d.orders.some((o) => o.craftCategory === row.name)) ||
            (key === "inventory" &&
              row.sku !== values.sku &&
              d.orders.some((o) => o.inventoryReservation?.items?.some((item) => item.sku === row.sku))))
        )
          throw new Error(
            "该标识已被业务引用，请保留原名称或代码；可停用后创建新资料。",
          );
        const next = {
          ...row,
          ...values,
          id: id || uid(key.toUpperCase()),
          enabled: row?.enabled ?? true,
          updatedAt: now(),
        };
        if (row) d[key][d[key].indexOf(row)] = next;
        else d[key].push(next);
      },
    );
  }
  toggleCatalog(key, id) {
    if (!Object.hasOwn(catalogs, key)) throw new Error("资料类型不存在。");
    this.commit("切换资料启用状态", id, (d) => {
      const row = d[key]?.find((r) => r.id === id);
      if (!row) throw new Error("资料不存在。");
      if (key === "craftCategories") {
        if (row.id === "CRAFT-UNCATEGORIZED" && row.enabled)
          throw new Error("系统“未分类”需要保持启用。");
        if (row.enabled && d.craftCategories.filter((category) => category.enabled).length <= 1)
          throw new Error("至少保留一个启用的工艺项目分类。");
        if (row.enabled && d.craftCategories.some((category) => category.parentId === row.id && category.enabled))
          throw new Error("请先停用该分类下仍在启用的下级分类。");
        const parent = row.parentId && d.craftCategories.find((category) => category.id === row.parentId);
        if (!row.enabled && parent && !parent.enabled)
          throw new Error("请先启用上级分类，再启用该下级分类。");
      }
      row.enabled = !row.enabled;
    });
  }
  deleteCraftCategory(id) {
    return this.commit("删除工艺项目分类", id, (d) => {
      const row = d.craftCategories.find((category) => category.id === id);
      if (!row) throw new Error("工艺项目分类不存在或已经删除。");
      if (row.id === "CRAFT-UNCATEGORIZED")
        throw new Error("系统“未分类”用于承接已删除分类的订单，不能删除。");
      let fallback = d.craftCategories.find((category) => category.id === "CRAFT-UNCATEGORIZED");
      if (!fallback) {
        fallback = { id: "CRAFT-UNCATEGORIZED", name: "未分类", parentId: "", notes: "旧订单及尚未归类的订单", enabled: true };
        d.craftCategories.unshift(fallback);
      }
      const children = d.craftCategories.filter((category) => category.parentId === row.id);
      if (children.some((category) => category.id === fallback.id))
        throw new Error("该分类包含系统“未分类”，请先恢复分类层级。");
      const removed = [row, ...children];
      const removedIds = new Set(removed.map((category) => category.id));
      const removedNames = new Set(removed.map((category) => category.name));
      let reassigned = 0;
      for (const order of d.orders) {
        if (!removedNames.has(order.craftCategory)) continue;
        order.craftCategory = fallback.name;
        order.updatedAt = now();
        reassigned++;
      }
      d.craftCategories = d.craftCategories.filter((category) => !removedIds.has(category.id));
      return { name: row.name, removedNames: [...removedNames], removed: removed.length, reassigned };
    });
  }
  saveSettings(values) {
    this.commit("保存打印偏好", "打印设置", (d) => {
      d.settings.printer = String(values.printer || "").slice(0, 200);
      if (!["A4", "100×150mm", "100×100mm"].includes(values.paper)) throw new Error("纸张设置无效。");
      d.settings.paper = values.paper;
    });
  }
  importPrices(rows) {
    if (!Array.isArray(rows) || !rows.length || rows.length > 500) throw new Error("请导入 1–500 行记录。");
    const memory = { value: JSON.stringify(this.data), getItem() { return this.value; }, setItem(_key, value) { this.value = value; } };
    const sandbox = new WorkspaceStore(memory, this.actor);
    for (const row of rows) sandbox.saveCatalog("prices", row);
    this.commit("批量 CSV 导入", `${rows.length} 条价格`, (d) => { d.prices = sandbox.data.prices; });
  }
  purgeOrderPdfs() {
    return this.commit("清理订单 PDF", "全部订单", (d) => {
      const removed = new Set();
      let orders = 0;
      for (const order of d.orders) {
        const ids = stripOrderPdfReferences(order);
        if (!ids.length) continue;
        orders++;
        ids.forEach((id) => removed.add(id));
      }
      const retained = new Set(workspaceFileIds(d));
      return { orders, unusedFileIds: [...removed].filter((id) => !retained.has(id)) };
    });
  }
  restoreInventoryReservation(d, order, shipmentId) {
    const reservation = order?.inventoryReservation;
    if (!order || (shipmentId && order.proxyPrintShipmentId && order.proxyPrintShipmentId !== shipmentId)) return;
    if (reservation && (!shipmentId || reservation.shipmentId === shipmentId)) {
      for (const item of reservation.items || []) {
        const inventory = d.inventory.find((row) => row.sku === item.sku);
        if (inventory) inventory.quantity = Number(inventory.quantity) + Number(item.quantity);
      }
    }
    delete order.inventoryReservation;
    delete order.proxyPrintStatus;
    delete order.proxyPrintQueuedAt;
    delete order.proxyPrintShipmentId;
    delete order.proxyPrintShortages;
    delete order.proxyPrintType;
    delete order.proxyStockManual;
    delete order.proxyStockMode;
  }
  deleteInventory(id) {
    return this.commit("删除库存记录", id, (d) => {
      const row = d.inventory.find((item) => item.id === id);
      if (!row) throw new Error("库存记录不存在或已经删除。");
      if (d.orders.some((order) =>
        order.inventoryReservation?.items?.some((item) => item.sku === row.sku)))
        throw new Error("该 SKU 已被有货订单占用，不能删除。请先取消相关物流单，或保留该库存记录。");
      d.inventory = d.inventory.filter((item) => item.id !== id);
      return { sku: row.sku, imageFileId: row.imageFileId || "" };
    });
  }
  deleteOrder(id) {
    return this.commit("删除订单", id, (d) => {
      const order = d.orders.find((o) => o.id === id);
      if (!order) throw new Error("订单不存在或已经删除。");
      this.restoreInventoryReservation(d, order);
      const shipmentIds = new Set(d.shipments.filter((s) => s.orderId === id).map((s) => s.id));
      d.orders = d.orders.filter((o) => o.id !== id);
      d.shipments = d.shipments.filter((s) => s.orderId !== id);
      for (const key of ["tasks", "returns"])
        d[key] = d[key].filter((row) => row.orderId !== id && !shipmentIds.has(row.shipmentId));
      const retainedFiles = new Set(workspaceFileIds(d));
      return { order, unusedFileIds: orderFileIds(order).filter((fileId) => !retainedFiles.has(fileId)) };
    });
  }
  archiveOrder(id, reason) {
    if (!reason?.trim()) throw new Error("请填写归档原因。");
    this.commit(
      "归档订单",
      id,
      (d) => {
        const o = d.orders.find((o) => o.id === id);
        if (!o) throw new Error("订单不存在。");
        if (d.shipments.some((s) => s.orderId === id && s.status !== "已取消"))
          throw new Error("该订单存在物流记录，请保留订单用于追溯。");
        o.archived = true;
      },
      reason,
    );
  }
}

export function csvEncode(rows, keys) {
  return (
    "\uFEFF" +
    [keys, ...rows.map((r) => keys.map((k) => r[k] ?? ""))]
      .map((row) =>
        row
          .map((v) => {
            let s = String(v);
            if (/^[=+@\-\t\r]/.test(s)) s = "'" + s;
            return '"' + s.replaceAll('"', '""') + '"';
          })
          .join(","),
      )
      .join("\r\n")
  );
}
export function csvParse(text) {
  text = text.replace(/^\uFEFF/, "");
  let rows = [],
    row = [],
    value = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        value += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === "," && !quoted) {
      row.push(value);
      value = "";
    } else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(value);
      if (row.some(Boolean)) rows.push(row);
      row = [];
      value = "";
    } else value += c;
  }
  if (quoted) throw new Error("CSV 引号未闭合。");
  row.push(value);
  if (row.some(Boolean)) rows.push(row);
  const headers = rows.shift() || [];
  if (!headers.length || new Set(headers).size !== headers.length)
    throw new Error("CSV 表头缺失或重复。");
  return rows.map((r) =>
    Object.fromEntries(headers.map((k, i) => [k, r[i] || ""])),
  );
}
