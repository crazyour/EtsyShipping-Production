import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { redis } from "./admin-config.mjs";

const fail = (status, message) => Object.assign(new Error(message), { status });

export const LOGISTICS_PROVIDERS = {
  yuntu: {
    name: "云途物流",
    loginUrl: "https://passport.yunexpress.cn/",
    docsUrl: "https://yunexpress-fileupload.oss-cn-shenzhen.aliyuncs.com/%E4%BA%91%E9%80%94%E7%89%A9%E6%B5%81API%E6%8E%A5%E5%8F%A3%E5%BC%80%E5%8F%91%E8%A7%84%E8%8C%83OMS20230706.pdf",
    guide: "客户编号与 ApiSecret 由云途业务部门开通。传统 OMS API 地址为 http://oms.api.yunexpress.com；该接口使用明文 HTTP，真实调用前须通过安全代理或专线保护凭证。",
    defaults: { apiBaseUrl: "http://oms.api.yunexpress.com" },
    fields: {
      customerNumber: { label: "客户编号", required: true, secret: false },
      apiSecret: { label: "ApiSecret", required: true, secret: true },
      apiBaseUrl: { label: "传统 OMS API 地址", required: false, secret: false },
    },
  },
  yanwen: {
    name: "燕文物流",
    loginUrl: "https://dispatch.yanwentech.com/",
    docsUrl: "https://opendocs.yw56.com.cn/webfile/6993833547773513728/",
    guide: "客户中心 → 账号管理 → 制单账号管理，查看客户号和 apiToken。",
    defaults: { apiBaseUrl: "https://open.yw56.com.cn/api/order" },
    fields: {
      customerId: { label: "客户号（user_id）", required: true, secret: false },
      apiToken: { label: "apiToken", required: true, secret: true },
      apiBaseUrl: { label: "正式 API 地址", required: false, secret: false },
    },
  },
  fourpx: {
    name: "递四方 4PX",
    loginUrl: "https://open.asia.4px.com/login",
    docsUrl: "https://open.4px.com/v2/doc/detail?ids=53,57,96",
    guide: "在递四方开放平台的「我的 APP」获取 AppKey 和 AppSecret。第三方应用还需 Access Token。保存后可查询产品，正式下单会创建直发委托单。",
    defaults: { apiBaseUrl: "https://open.4px.com/router/api/service" },
    fields: {
      appKey: { label: "AppKey", required: true, secret: false },
      appSecret: { label: "AppSecret", required: true, secret: true },
      accessToken: { label: "Access Token（商户直连可留空）", required: false, secret: true },
      apiBaseUrl: { label: "正式 API 地址", required: false, secret: false },
    },
  },
  cainiao: {
    name: "菜鸟国际快递",
    loginUrl: "https://gpn.cainiao.com/home",
    docsUrl: "https://gpn.cainiao.com/helpdetail?slug=kxgdowiavqfh1qst",
    guide: "确认企业账号后新建自研应用，取得 AppKey、签名 appSecret、资源 Code；账号 ID 在个人中心的基本信息中查看。",
    defaults: { apiBaseUrl: "https://link.cainiao.com/gateway/link.do" },
    fields: {
      appKey: { label: "AppKey", required: true, secret: false },
      appSecret: { label: "签名 appSecret", required: true, secret: true },
      resourceCode: { label: "资源 Code", required: true, secret: false },
      accountId: { label: "菜鸟账号 ID", required: true, secret: false },
      apiBaseUrl: { label: "正式 API 地址", required: false, secret: false },
    },
  },
  sfInternational: {
    name: "顺丰国际",
    loginUrl: "https://open.sf-express.com/",
    docsUrl: "https://open.sf-express.com/Api/ApiDetails?level3=852",
    guide: "丰桥开放平台创建应用后取得顾客编码和生产校验码，关联 COM_RECE_IUOP_* 国际件 API；国际件客户编码在 IUOP 商家后台申请。",
    defaults: { apiBaseUrl: "https://sfapi.sf-express.com/std/service" },
    fields: {
      partnerId: { label: "顾客编码（partnerID）", required: true, secret: false },
      checkWord: { label: "生产校验码（checkWord）", required: true, secret: true },
      customerCode: { label: "国际件客户编码（customerCode）", required: true, secret: false },
      monthlyCard: { label: "运费月结卡号（走月结时填）", required: false, secret: true },
      apiBaseUrl: { label: "正式 API 地址", required: false, secret: false },
    },
  },
  takesend: {
    name: "泰嘉物流",
    loginUrl: "https://k5.takesend.com/",
    docsUrl: "https://www.takesend.com/API/",
    guide: "按泰嘉 2026-07-08 文档调用 WebCOrder 的 XML 下单与面单接口。用户点击正式下单会发送真实订单；请先与泰嘉确认此文档适用于当前电商小包账号，并核对渠道及打印纸张。",
    fields: {
      clientId: { label: "客户编码（clientid）", required: true, secret: false },
      authToken: { label: "API 验证码（authtoken/token）", required: true, secret: true },
      apiBaseUrl: { label: "正式 API 地址（WebCOrder）", required: false, secret: false },
    },
  },
  zheyu: {
    name: "上海哲誉",
    loginUrl: "",
    docsUrl: "",
    guide: "尚未收到上海哲誉的专属 API 凭证和官方文档；已确认现有客户编码和验证码属于泰嘉，不得用于哲誉。",
    fields: {
      customerCode: { label: "客户编码", required: true, secret: false },
      verificationCode: { label: "API 验证码", required: true, secret: true },
      apiBaseUrl: { label: "HTTPS 正式 API 地址", required: true, secret: false },
    },
  },
  jiehang: {
    name: "杰航国际",
    loginUrl: "https://xt.jiehang.net/new_index.jsp",
    docsUrl: "https://api.kingtrans.net/",
    guide: "登录杰航 K5，在管理中心的 API 申请页获取 Clientid 和 Token。保存后可查询渠道并添加快件方案。正式下单会创建真实快件订单。",
    defaults: { apiBaseUrl: "https://xt.jiehang.net/PostInterfaceService" },
    fields: {
      clientId: { label: "ClientId", required: true, secret: false },
      token: { label: "Token", required: true, secret: true },
      apiBaseUrl: { label: "正式 API 地址", required: false, secret: false },
    },
  },
};

function baseKey() {
  const value = process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY ||
    process.env.SITE_SESSION_SECRET || process.env.ETSY_CONFIG_ENCRYPTION_KEY || "";
  const raw = Buffer.from(value, "base64");
  if (raw.length !== 32 || raw.toString("base64") !== value)
    throw fail(503, "尚未配置物流凭证加密密钥。请设置 LOGISTICS_CONFIG_ENCRYPTION_KEY 或有效的 SITE_SESSION_SECRET。");
  return createHash("sha256").update("etsyshipping-logistics-v1\0").update(raw).digest();
}

function scope() {
  const namespace = process.env.WORKSPACE_NAMESPACE || "etsyshipping";
  const environment = process.env.VERCEL_ENV || (process.env.VERCEL ? "production" : "development");
  if (!/^[\w-]{1,80}$/.test(namespace) || !/^[\w-]{1,30}$/.test(environment))
    throw fail(503, "物流配置命名空间无效。");
  return `{${namespace}:${environment}}:logistics:v1`;
}

function encrypt(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", baseKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return JSON.stringify({ v: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: encrypted.toString("base64") });
}

function decrypt(value) {
  if (!value) return null;
  try {
    const envelope = JSON.parse(value);
    if (envelope.v !== 1) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", baseKey(), Buffer.from(envelope.iv, "base64"));
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]).toString("utf8"));
  } catch {
    throw fail(503, "物流凭证无法解密，请检查加密密钥是否发生变更。");
  }
}

function providerOf(id) {
  const provider = LOGISTICS_PROVIDERS[id];
  if (!provider) throw fail(400, "不支持的物流商。");
  return provider;
}

function cleanValues(provider, values, existing = {}) {
  if (!values || typeof values !== "object" || Array.isArray(values)) throw fail(400, "物流凭证格式无效。");
  const allowed = new Set(Object.keys(provider.fields));
  if (Object.keys(values).some((key) => !allowed.has(key))) throw fail(400, "物流凭证包含未知字段。");
  const merged = { ...(provider.defaults || {}), ...existing };
  for (const [key, value] of Object.entries(values)) {
    if (typeof value !== "string") throw fail(400, "物流凭证字段格式无效。");
    const normalized = value.trim();
    if (!normalized) continue;
    if (normalized.length > 1000) throw fail(400, "物流凭证字段过长。");
    if (key === "apiBaseUrl") {
      let url;
      try { url = new URL(normalized); } catch { throw fail(400, "API 地址无效。"); }
      const yuntuOms = provider === LOGISTICS_PROVIDERS.yuntu &&
        url.origin === "http://oms.api.yunexpress.com" && url.pathname === "/" && !url.search;
      const takesendDocumented = provider === LOGISTICS_PROVIDERS.takesend &&
        url.origin === "http://k5.takesend.com:8180" && ["/", "/WebCOrder"].includes(url.pathname) && !url.search;
      if ((url.protocol !== "https:" && !yuntuOms && !takesendDocumented) || url.username || url.password || url.hash)
        throw fail(400, "API 地址必须使用 HTTPS；仅云途传统 OMS 与泰嘉文档指定的 HTTP 根地址例外，且不能包含账号、密码或锚点。");
    }
    merged[key] = normalized;
  }
  for (const [key, field] of Object.entries(provider.fields))
    if (field.required && !merged[key]) throw fail(400, `请填写${field.label}。`);
  // Recheck old encrypted settings too. Never forward credentials to a user-supplied host.
  if (provider === LOGISTICS_PROVIDERS.fourpx || provider === LOGISTICS_PROVIDERS.jiehang) {
    const endpoint = new URL(provider.defaults.apiBaseUrl);
    if (![endpoint.href, endpoint.origin, endpoint.origin + "/"].includes(merged.apiBaseUrl))
      throw fail(400, provider.name + "正式 API 地址必须为 " + endpoint.href);
    merged.apiBaseUrl = endpoint.href;
  }
  return merged;
}

function statusOf(id, record) {
  const provider = LOGISTICS_PROVIDERS[id];
  const values = record?.values || provider.defaults || {};
  return {
    id,
    name: provider.name,
    loginUrl: provider.loginUrl,
    docsUrl: provider.docsUrl,
    guide: provider.guide,
    configured: Object.entries(provider.fields).every(([key, field]) => !field.required || Boolean(values[key])),
    updatedAt: record?.updatedAt || "",
    fields: Object.entries(provider.fields).map(([key, field]) => ({
      key, label: field.label, required: field.required, secret: field.secret,
      configured: Boolean(values[key]),
      hint: values[key] && !field.secret ? `${values[key].slice(0, 4)}${values[key].length > 4 ? "…" : ""}` : "",
    })),
  };
}

export function createLogisticsConfigService(run = redis) {
  const keyFor = (id) => `${scope()}:${id}`;
  async function readOne(id) {
    providerOf(id);
    return decrypt(await run(["GET", keyFor(id)]));
  }
  async function list() {
    const result = [];
    for (const id of Object.keys(LOGISTICS_PROVIDERS)) result.push(statusOf(id, await readOne(id)));
    return { providers: result };
  }
  async function save(id, values, actor) {
    const provider = providerOf(id);
    const previous = await readOne(id);
    const record = {
      values: cleanValues(provider, values, previous?.values),
      updatedAt: new Date().toISOString(),
      updatedBy: String(actor || "admin").slice(0, 100),
    };
    await run(["SET", keyFor(id), encrypt(record)]);
    return statusOf(id, record);
  }
  // Server-side integrations only. API routes never serialize this value to the browser.
  async function credentials(id) {
    const provider = providerOf(id);
    const record = await readOne(id);
    if (!record) throw fail(400, `请先配置${provider.name} API 凭证。`);
    return cleanValues(provider, {}, record.values);
  }
  return { list, save, credentials };
}
