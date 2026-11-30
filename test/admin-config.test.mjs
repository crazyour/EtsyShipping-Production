import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import handler from "../api/bridge.js";
import { adminSetup } from "../lib/admin-config.mjs";

function fixture() {
  const names = ["VERCEL", "SITE_ADMIN_USERNAME", "SITE_ADMIN_PASSWORD", "SITE_SESSION_SECRET", "ETSY_CONFIG_ENCRYPTION_KEY", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "SITE_PUBLIC_ORIGIN", "OPENAI_API_KEY"];
  const previous = Object.fromEntries(names.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { VERCEL: "1", SITE_ADMIN_USERNAME: "admin", SITE_ADMIN_PASSWORD: "test-password",
    SITE_SESSION_SECRET: Buffer.alloc(32, 7).toString("base64"), UPSTASH_REDIS_REST_URL: "https://test.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "test-redis-secret", SITE_PUBLIC_ORIGIN: "https://test.example", OPENAI_API_KEY: "test-openai-secret" });
  const originalFetch = globalThis.fetch, kv = new Map();
  let attempts = 0, unavailable = false;
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith("https://shipping.sunfacework.com")) return Response.json({ accessToken: "ordinary-user" });
    assert.equal(url, "https://test.upstash.io");
    if (unavailable) throw new Error("private error");
    const [cmd, ...args] = JSON.parse(options.body);
    let result;
    if (cmd === "SET") { kv.set(args[0], args[1]); result = "OK"; }
    else if (cmd === "GET") result = kv.get(args[0]) || null;
    else if (cmd === "DEL") result = Number(kv.delete(args[0]));
    else if (cmd === "EVAL" && args[0].includes("INCR")) result = ++attempts;
    else throw new Error("Unexpected storage command");
    return Response.json({ result });
  };
  async function call(route, { method = "GET", body, session = "", headers = {} } = {}) {
    const request = Object.assign(Readable.from([]), { url: `/api/bridge?route=${route}`, method, body,
      headers: { host: "test.example", origin: "https://test.example", "x-admin-action": "1", cookie: session, ...headers } });
    const result = {};
    await handler(request, { writeHead(status, headers) { Object.assign(result, { status, headers }); }, end(value) { result.data = JSON.parse(value); } });
    return result;
  }
  return { call, kv, login: () => call("login", { method: "POST", body: { userName: "admin", password: process.env.SITE_ADMIN_PASSWORD } }),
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
    assert.match(login.headers["Set-Cookie"], /HttpOnly; SameSite=Strict; Max-Age=900; Secure/);
    const status = await f.call("pdf-status", { session });
    assert.equal(status.status, 200);
    assert.equal(status.data.configured, true);
    assert.doesNotMatch(JSON.stringify(status), /test-openai-secret|test-redis-secret/);
    assert.equal((await f.call("pdf-status", { session: session + "x" })).status, 403);
    await f.call("admin-logout", { method: "POST", session });
    assert.equal((await f.call("pdf-status", { session })).status, 403);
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
