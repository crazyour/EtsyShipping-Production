import { requireSameOrigin } from "../lib/admin-config.mjs";

const source = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
let cache, inFlight;

// The published values are currency units per EUR. No order data leaves the workspace.
export function parseEcbRates(xml) {
  const date = xml.match(/<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/)?.[1];
  const perEuro = { EUR: 1 };
  for (const [, code, value] of xml.matchAll(/<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"](\d+(?:\.\d+)?)['"]/g)) {
    if (Number(value) > 0 && Number.isFinite(Number(value))) perEuro[code] = Number(value);
  }
  if (!date || !perEuro.CNY || !perEuro.USD) throw new Error("汇率数据不完整");
  const rates = Object.fromEntries(Object.entries(perEuro).map(([code, units]) =>
    [code, (perEuro.CNY / units).toFixed(8)]));
  return { date, rates };
}

async function loadRates() {
  const response = await fetch(source, { signal: AbortSignal.timeout(6000), redirect: "error" });
  if (!response.ok) throw new Error("无法读取汇率");
  const data = parseEcbRates(await response.text());
  cache = { data, expires: Date.now() + 3600000 };
  return data;
}

export default async function handler(request, response) {
  let status = 200, result;
  try {
    requireSameOrigin(request);
    if (request.method !== "GET") throw Object.assign(new Error("仅支持查询汇率。"), { status: 405 });
    if (cache?.expires > Date.now()) result = cache.data;
    else {
      inFlight ||= loadRates().finally(() => { inFlight = null; });
      result = await inFlight;
    }
  } catch (error) {
    status = error.status || 503;
    result = { error: error.status ? error.message : "参考汇率暂不可用，请手动填写汇率或稍后重试。" };
  }
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(result));
}
