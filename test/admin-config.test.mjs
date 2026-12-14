import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import handler from "../api/bridge.js";
import workspaceHandler from "../api/workspace.js";
import logisticsHandler from "../api/logistics.js";
import { sharedFixture, exampleOrder } from "./shared-fixture.mjs";
import { adminSetup } from "../lib/admin-config.mjs";

function fixture() {
  const names = ["VERCEL", "SITE_ADMIN_USERNAME", "SITE_ADMIN_PASSWORD", "SITE_SESSION_SECRET", "ETSY_CONFIG_ENCRYPTION_KEY", "LOGISTICS_CONFIG_ENCRYPTION_KEY", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "SITE_PUBLIC_ORIGIN", "OPENAI_API_KEY"];
  const previous = Object.fromEntries(names.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { VERCEL: "1", SITE_ADMIN_USERNAME: "admin", SITE_ADMIN_PASSWORD: "test-password",
    SITE_SESSION_SECRET: Buffer.alloc(32, 7).toString("base64"), LOGISTICS_CONFIG_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString("base64"), UPSTASH_REDIS_REST_URL: "https://test.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "test-redis-secret", SITE_PUBLIC_ORIGIN: "https://test.example", OPENAI_API_KEY: "test-openai-secret" });
  const originalFetch = globalThis.fetch, kv = new Map(), expires = new Map();
  const shared = sharedFixture();
  let attempts = 0, unavailable = false;
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith("https://shipping.sunfacework.com")) return Response.json({ accessToken: "ordinary-user" });
    assert.equal(url, "https://test.upstash.io");
    if (unavailable) throw new Error("private error");
    const [cmd, ...args] = JSON.parse(options.body);
    let result;
    if ((cmd === "GET" && args[0].includes(":workspace:v1")) || (cmd === "EVAL" && !args[0].includes("INCR"))) result = await shared.run([cmd, ...args]);
    else if (cmd === "SET") {
      kv.set(args[0], args[1]);
      if (args[2] === "EX") expires.set(args[0], Date.now() + args[3] * 1000);
      else assert.equal(args.length, 2);
      result = "OK";
    }
    else if (cmd === "GET") {
      if (expires.get(args[0]) <= Date.now()) { kv.delete(args[0]); expires.delete(args[0]); }
      result = kv.get(args[0]) || null;
    }
    else if (cmd === "DEL") { result = Number(kv.delete(args[0])); expires.delete(args[0]); }
    else if (cmd === "EVAL" && args[0].includes("INCR")) result = ++attempts;
    else throw new Error("Unexpected storage command");
    return Response.json({ result });
  };
  async function call(route, { method = "GET", body, session = "", headers = {} } = {}) {
    const request = Object.assign(Readable.from([]), { url: route.startsWith("/api/") ? route : `/api/bridge?route=${route}`, method, body,
      headers: { host: "test.example", origin: "https://test.example", "x-admin-action": "1", cookie: session, ...headers } });
    const result = {};
    const routeHandler = route.startsWith("/api/workspace") ? workspaceHandler : route.startsWith("/api/logistics") ? logisticsHandler : handler;
    await routeHandler(request, { writeHead(status, headers) { Object.assign(result, { status, headers }); }, end(value) { result.data = JSON.parse(value); } });
    return result;
  }
  return { call, kv, expires, login: () => call("login", { method: "POST", body: { userName: "admin", password: process.env.SITE_ADMIN_PASSWORD } }),
    outage() { unavailable = true; }, restore() { globalThis.fetch = originalFetch; for (const k of names) {
      if (previous[k] === undefined) delete process.env[k]; else process.env[k] = previous[k];
    } } };
}
const sessionOf = (r) => r.headers["Set-Cookie"].split(";")[0];

test("PDF service status requires a server-issued session and never exposes API keys", async () => {
  const f = fixture();
  try {
    assert.equal((await f.call("pdf-status", { headers: { authorization: "Bearer user", "x-role": "管理员" } })).status, 403);
    const login = await f.login(), session = sessionOf(login);
    assert.equal(login.data.apiAdmin, true);
    assert.match(login.headers["Set-Cookie"], /HttpOnly; SameSite=Strict; Max-Age=604800; Secure/);
    const status = await f.call("pdf-status", { session });
    assert.equal(status.status, 200);
    assert.equal(status.data.configured, true);
    assert.doesNotMatch(JSON.stringify(status), /test-openai-secret|test-redis-secret/);
    assert.equal((await f.call("pdf-status", { session: session + "x" })).status, 403);
    await f.call("admin-logout", { method: "POST", session });
    assert.equal((await f.call("pdf-status", { session })).status, 403);
  } finally { f.restore(); }
});
test("admin login survives idle time and page restoration for seven days, then expires", async (t) => {
  const f = fixture(), started = Date.now(), week = 7 * 24 * 60 * 60 * 1000;
  let now = started;
  t.mock.method(Date, "now", () => now);
  try {
    const session = sessionOf(await f.login());
    const [key, stored] = [...f.kv.entries()][0];
    assert.equal(JSON.parse(stored).expires, started + week);
    assert.equal(f.expires.get(key), started + week);
    for (const idle of [2 * 60 * 60 * 1000, 6 * 24 * 60 * 60 * 1000, week - 1]) {
      now = started + idle;
      const restored = await f.call("admin-session", { session });
      assert.equal(restored.data.admin, true);
      assert.equal(restored.data.userName, "admin");
      assert.equal((await f.call("pdf-status", { session })).status, 200);
      assert.equal((await f.call("/api/workspace", { session })).status, 200);
    }
    now = started + week;
    assert.equal((await f.call("admin-session", { session })).data.admin, false);
    assert.equal((await f.call("pdf-status", { session })).status, 403);
    assert.equal((await f.call("/api/workspace", { session })).status, 403);
    assert.equal(f.kv.has(key), false);
  } finally { f.restore(); }
});
test("removed Etsy endpoints return 404 even to administrators", async () => {
  const f = fixture();
  try {
    const session = sessionOf(await f.login());
    for (const route of ["admin-etsy-config", "etsy-authorize", "etsy-callback", "etsy-sync-start", "etsy-sync-step", "etsy-sync-retry", "etsy-sync-status", "etsy-cloud-orders", "admin-server-config"])
      for (const method of ["GET", "POST"]) assert.equal((await f.call(route, { method, session, body: {} })).status, 404);
  } finally { f.restore(); }
});
test("cross-site requests, expired sessions, changed passwords and storage failures fail closed", async () => {
  const f = fixture();
  try {
    const session = sessionOf(await f.login());
    assert.equal((await f.call("admin-logout", { method: "POST", session, headers: { origin: "https://evil.example" } })).status, 403);
    process.env.SITE_ADMIN_PASSWORD = "changed";
    assert.equal((await f.call("pdf-status", { session })).status, 403);
    process.env.SITE_ADMIN_PASSWORD = "test-password";
    for (const [key, value] of f.kv) f.kv.set(key, JSON.stringify({ ...JSON.parse(value), expires: 1 }));
    assert.equal((await f.call("pdf-status", { session })).status, 403);
    const next = sessionOf(await f.login()); f.outage();
    const result = await f.call("pdf-status", { session: next });
    assert.equal(result.status, 503); assert.doesNotMatch(JSON.stringify(result), /private error/);
  } finally { f.restore(); }
});
test("login rate limits persist; optional legacy session secret remains compatible", async () => {
  const f = fixture();
  try {
    process.env.ETSY_CONFIG_ENCRYPTION_KEY = process.env.SITE_SESSION_SECRET;
    delete process.env.SITE_SESSION_SECRET;
    assert.equal(adminSetup().ready, true);
    for (let i = 0; i < 30; i++) assert.equal((await f.call("login", { method: "POST", body: { userName: "admin", password: "wrong" } })).status, 401);
    assert.equal((await f.login()).status, 429);
    delete process.env.ETSY_CONFIG_ENCRYPTION_KEY;
    assert.equal(adminSetup().ready, false);
  } finally { f.restore(); }
});


test("shared workspace uses the existing admin session for records and files across devices", async () => {
  const f = fixture();
  try {
    const first = sessionOf(await f.login()), second = sessionOf(await f.login());
    const upload = await f.call("/api/workspace?file=1", { method: "POST", session: first,
      body: { id: "PDF-auth", name: "test.pdf", base64: Buffer.from("%PDF-test").toString("base64") } });
    assert.equal(upload.status, 200);
    const body = { action: "saveOrder", args: [{ ...exampleOrder, source: { fileId: "PDF-auth" } }], revision: 0, operationId: "auth-operation" };
    assert.equal((await f.call("/api/workspace", { method: "POST", session: first, body })).status, 200);
    const read = await f.call("/api/workspace", { session: second });
    assert.equal(read.status, 200); assert.equal(read.data.data.orders.length, 1);
    assert.equal((await f.call("/api/workspace?file=PDF-auth", { session: second })).data.base64, Buffer.from("%PDF-test").toString("base64"));
    assert.equal((await f.call("/api/workspace", { method: "POST", session: second, body, headers: { origin: "https://evil.example" } })).status, 403);
    await f.call("admin-logout", { method: "POST", session: first });
    assert.equal((await f.call("/api/workspace", { session: first })).status, 403);
    assert.equal((await f.call("/api/workspace", { session: second })).status, 200);
    f.outage();
    const result = await f.call("/api/workspace", { session: second });
    assert.equal(result.status, 503); assert.doesNotMatch(JSON.stringify(result), /private error|test-redis-secret/);
  } finally { f.restore(); }
});

test("物流凭证接口仅允许站点管理员，并且不回传明文密钥", async () => {
  const f = fixture();
  try {
    assert.equal((await f.call("/api/logistics")).status, 403);
    const session = sessionOf(await f.login());
    const saved = await f.call("/api/logistics", { method: "POST", session, body: {
      provider: "yanwen", values: { customerId: "CUSTOMER-01", apiToken: "private-token" },
    } });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.configured, true);
    assert.doesNotMatch(JSON.stringify(saved.data), /private-token/);
    const status = await f.call("/api/logistics", { session });
    assert.equal(status.status, 200);
    assert.equal(status.data.providers.find((provider) => provider.id === "yanwen").configured, true);
    assert.doesNotMatch(JSON.stringify(status.data), /private-token/);
    const stored = [...f.kv.entries()].find(([key]) => key.includes(":logistics:v1:yanwen"))?.[1] || "";
    assert.ok(stored);
    assert.doesNotMatch(stored, /CUSTOMER-01|private-token/);
    assert.equal((await f.call("/api/logistics", { method: "POST", session, body: { provider: "yanwen", values: {} }, headers: { origin: "https://evil.example" } })).status, 403);
  } finally { f.restore(); }
});
