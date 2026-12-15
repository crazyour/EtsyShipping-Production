import test from "node:test";
import assert from "node:assert/strict";
import { createLogisticsConfigService, LOGISTICS_PROVIDERS } from "../lib/logistics-config.mjs";

function fixture() {
  const names = ["LOGISTICS_CONFIG_ENCRYPTION_KEY", "SITE_SESSION_SECRET", "ETSY_CONFIG_ENCRYPTION_KEY", "WORKSPACE_NAMESPACE", "VERCEL_ENV", "VERCEL"];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 23).toString("base64");
  process.env.WORKSPACE_NAMESPACE = "logistics-test";
  process.env.VERCEL_ENV = "test";
  const values = new Map();
  const run = async ([command, key, value]) => {
    if (command === "GET") return values.get(key) ?? null;
    if (command === "SET") { values.set(key, value); return "OK"; }
    throw new Error("unexpected command");
  };
  return {
    service: createLogisticsConfigService(run), values,
    restore() {
      for (const name of names) {
        if (previous[name] === undefined) delete process.env[name];
        else process.env[name] = previous[name];
      }
    },
  };
}

test("物流凭证加密保存，状态接口不返回明文密钥", async () => {
  const f = fixture();
  try {
    const before = await f.service.list();
    assert.equal(before.providers.length, Object.keys(LOGISTICS_PROVIDERS).length);
    assert.equal(before.providers.find((item) => item.id === "yanwen").configured, false);
    const saved = await f.service.save("yanwen", { customerId: "CUSTOMER-01", apiToken: "private-token" }, "admin");
    assert.equal(saved.configured, true);
    assert.equal(saved.fields.find((field) => field.key === "apiToken").configured, true);
    assert.equal(saved.fields.find((field) => field.key === "apiToken").hint, "");
    const raw = [...f.values.values()][0];
    assert.doesNotMatch(raw, /CUSTOMER-01|private-token/);
    const listed = await f.service.list();
    assert.doesNotMatch(JSON.stringify(listed), /private-token/);
    assert.match(listed.providers.find((item) => item.id === "yanwen").fields.find((field) => field.key === "customerId").hint, /^CUST/);
  } finally { f.restore(); }
});

test("更新时空字段保留原凭证，并拒绝未知字段和不安全地址", async () => {
  const f = fixture();
  try {
    await f.service.save("jiehang", { clientId: "CLIENT", token: "first-token" }, "admin");
    assert.equal((await f.service.save("jiehang", { token: "" }, "admin")).configured, true);
    await assert.rejects(() => f.service.save("jiehang", { password: "browser-password" }, "admin"), /未知字段/);
    await assert.rejects(() => f.service.save("takesend", { clientId: "C1", authToken: "K1", apiBaseUrl: "http:\/\/example.com" }, "admin"), /必须使用 HTTPS/);
    const takesend = await f.service.save("takesend", { clientId: "C1", authToken: "K1", apiBaseUrl: "http://k5.takesend.com:8180" }, "admin");
    assert.equal(takesend.configured, true);
    assert.equal((await f.service.save("takesend", { apiBaseUrl: "http://k5.takesend.com:8180/WebCOrder" }, "admin")).configured, true);
    await assert.rejects(() => f.service.save("takesend", { apiBaseUrl: "http://k5.takesend.com.evil.example:8180" }, "admin"), /必须使用 HTTPS/);
    await assert.rejects(() => f.service.save("unknown", {}, "admin"), /不支持的物流商/);
  } finally { f.restore(); }
});

test("云途传统 OMS 允许官方 HTTP 根地址但拒绝其他明文地址", async () => {
  const f = fixture();
  try {
    const saved = await f.service.save("yuntu", {
      customerNumber: "CUSTOMER", apiSecret: "SECRET", apiBaseUrl: "http://oms.api.yunexpress.com",
    }, "admin");
    assert.equal(saved.configured, true);
    assert.equal(saved.fields.find((field) => field.key === "apiBaseUrl").configured, true);
    await assert.rejects(() => f.service.save("yuntu", { apiBaseUrl: "http://example.com" }, "admin"), /必须使用 HTTPS/);
    await assert.rejects(() => f.service.save("yuntu", { apiBaseUrl: "http://oms.api.yunexpress.com.evil.example" }, "admin"), /必须使用 HTTPS/);
  } finally { f.restore(); }
});

test("泰嘉使用 PDF 指定的 clientid 和 authtoken，不冒充上海哲誉凭证", async () => {
  const f = fixture();
  try {
    const takesend = await f.service.save("takesend", { clientId: "KH-CODE", authToken: "TOKEN" }, "admin");
    assert.equal(takesend.configured, true);
    assert.deepEqual(
      takesend.fields.filter((field) => field.required).map((field) => field.key),
      ["clientId", "authToken"],
    );
    const listed = await f.service.list();
    assert.equal(listed.providers.find((item) => item.id === "zheyu").configured, false);
  } finally { f.restore(); }
});

test("顺丰国际要求三项专属凭证并自动使用官方生产地址", async () => {
  const f = fixture();
  try {
    await assert.rejects(
      () => f.service.save("sfInternational", { partnerId: "PARTNER", checkWord: "SECRET" }, "admin"),
      /国际件客户编码/,
    );
    const saved = await f.service.save("sfInternational", {
      partnerId: "PARTNER", checkWord: "SECRET", customerCode: "IUOP-CUSTOMER",
    }, "admin");
    assert.equal(saved.configured, true);
    assert.equal(saved.fields.find((field) => field.key === "apiBaseUrl").configured, true);
    assert.equal(saved.fields.find((field) => field.key === "checkWord").hint, "");
  } finally { f.restore(); }
});

test("加密密钥变更时关闭读取而不是返回损坏数据", async () => {
  const f = fixture();
  try {
    await f.service.save("yanwen", { customerId: "CUSTOMER", apiToken: "TOKEN" }, "admin");
    process.env.LOGISTICS_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 24).toString("base64");
    await assert.rejects(() => f.service.list(), /无法解密/);
  } finally { f.restore(); }
});
