import { requireAdmin, requireSameOrigin } from "../lib/admin-config.mjs";
import { createLogisticsConfigService } from "../lib/logistics-config.mjs";

const fail = (status, message) => Object.assign(new Error(message), { status });

async function bodyOf(request) {
  let raw;
  if (request.body !== undefined) raw = typeof request.body === "string" ? request.body : JSON.stringify(request.body);
  else {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 16_384) throw fail(413, "物流凭证请求超过大小限制。");
      chunks.push(chunk);
    }
    raw = Buffer.concat(chunks).toString("utf8");
  }
  if (Buffer.byteLength(raw) > 16_384) throw fail(413, "物流凭证请求超过大小限制。");
  try { return JSON.parse(raw); } catch { throw fail(400, "物流凭证请求 JSON 无效。"); }
}

export default async function handler(request, response) {
  let status = 200, result;
  try {
    requireSameOrigin(request);
    const actor = await requireAdmin(request);
    const service = createLogisticsConfigService();
    if (request.method === "GET") result = await service.list();
    else if (request.method === "POST") {
      const body = await bodyOf(request);
      result = await service.save(body?.provider, body?.values, actor);
    } else throw fail(405, "不支持此请求方式。");
  } catch (error) {
    status = error.status || 500;
    result = { error: error.status ? error.message : "物流凭证服务暂不可用，请稍后重试。" };
  }
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(result));
}
