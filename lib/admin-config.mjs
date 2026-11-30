import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const COOKIE = "etsy_site_admin";
const SESSION_TTL = 7 * 24 * 60 * 60;
const error = (status, message) => Object.assign(new Error(message), { status });
const hash = (value) => createHash("sha256").update(value).digest("hex");
export function matchesSecret(a, b) {
  return timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
}
function encryptionKey() {
  const value = process.env.SITE_SESSION_SECRET || process.env.ETSY_CONFIG_ENCRYPTION_KEY || "";
  const key = Buffer.from(value, "base64");
  if (key.length !== 32 || key.toString("base64") !== value)
    throw error(503, "尚未配置管理员会话密钥 SITE_SESSION_SECRET。");
  return key;
}
function redisConfig() {
  let url;
  try { url = new URL(process.env.UPSTASH_REDIS_REST_URL); } catch {
    throw error(503, "尚未配置管理员会话存储。");
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith(".upstash.io") ||
      url.username || url.password || url.search || url.hash || url.pathname !== "/" || url.port ||
      !process.env.UPSTASH_REDIS_REST_TOKEN)
    throw error(503, "服务端持久存储配置无效。");
  return { url: url.origin, token: process.env.UPSTASH_REDIS_REST_TOKEN };
}
export function adminSetup() {
  const password = process.env.SITE_ADMIN_PASSWORD || "";
  if (!password)
    return { ready: false, reason: "尚未配置站点管理员密码。" };
  try { encryptionKey(); redisConfig(); }
  catch (e) { return { ready: false, reason: e.message }; }
  return { ready: true };
}
export async function redis(command) {
  const { url, token } = redisConfig();
  try {
    const response = await fetch(url, { method: "POST", redirect: "error",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(command), signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (result.error || !Object.hasOwn(result, "result")) throw new Error();
    return result.result;
  } catch { throw error(503, "安全存储暂不可用，操作未确认，请稍后刷新重试。"); }
}
export function requireSameOrigin(request) {
  if (request.headers["x-admin-action"] !== "1") throw error(403, "缺少安全请求标记。");
  if (request.headers["sec-fetch-site"] === "cross-site") throw error(403, "不允许跨站管理请求。");
  const origin = request.headers.origin;
  if (origin) {
    let parsed;
    try { parsed = new URL(origin); } catch { throw error(403, "请求来源无效。"); }
    const expected = process.env.SITE_PUBLIC_ORIGIN || `${process.env.VERCEL ? "https" : "http"}://${request.headers.host}`;
    if (parsed.origin !== expected) throw error(403, "不允许跨站管理请求。");
  }
}
export function cookieToken(request) {
  const parts = String(request.headers.cookie || "").split(";").map((v) => v.trim());
  const matches = parts.filter((v) => v.startsWith(`${COOKIE}=`));
  const token = matches.length === 1 ? matches[0].slice(COOKIE.length + 1) : "";
  return /^[a-f0-9]{64}$/.test(token) ? token : "";
}
function version() {
  return createHmac("sha256", encryptionKey()).update(
    `${process.env.SITE_ADMIN_USERNAME || "admin"}\0${process.env.SITE_ADMIN_PASSWORD}`,
  ).digest("hex");
}
export function cookie(value, maxAge = SESSION_TTL) {
  return `${COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${process.env.VERCEL ? "; Secure" : ""}`;
}
export async function limitAdminLogin() {
  // Global cap protects all serverless instances without trusting caller-supplied IP headers.
  const script = "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n";
  const count = await redis(["EVAL", script, 1, "etsyshipping:admin:login-attempts", 900]);
  if (!Number.isInteger(count) || count > 30) throw error(429, "管理员登录尝试过多，请 15 分钟后重试。");
}
export async function issueAdminSession(request) {
  requireSameOrigin(request);
  const setup = adminSetup();
  if (!setup.ready) throw error(503, setup.reason);
  await revokeAdminSession(request);
  const token = randomBytes(32).toString("hex");
  const session = { actor: process.env.SITE_ADMIN_USERNAME || "admin", version: version(), expires: Date.now() + SESSION_TTL * 1000 };
  await redis(["SET", `etsyshipping:admin:session:${hash(token)}`, JSON.stringify(session), "EX", SESSION_TTL]);
  return cookie(token);
}
export async function revokeAdminSession(request) {
  const token = cookieToken(request);
  if (token) await redis(["DEL", `etsyshipping:admin:session:${hash(token)}`]);
}
export async function requireAdmin(request) {
  if (!adminSetup().ready || !cookieToken(request)) throw error(403, "仅站点管理员可以使用此功能，请重新登录。");
  const raw = await redis(["GET", `etsyshipping:admin:session:${hash(cookieToken(request))}`]);
  let session;
  try { session = JSON.parse(raw); } catch { /* Invalid sessions fail closed. */ }
  if (!session || session.expires <= Date.now() || session.version !== version() ||
      session.actor !== (process.env.SITE_ADMIN_USERNAME || "admin"))
    throw error(403, "管理员会话已失效，请重新登录。");
  return session.actor;
}
