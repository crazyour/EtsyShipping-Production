import { requireAdmin, requireSameOrigin } from "../lib/admin-config.mjs";
import { createWorkspaceService } from "../lib/shared-workspace.mjs";

async function bodyOf(request) {
  const limit = 4 * 1024 * 1024 + 8192;
  let raw;
  if (request.body !== undefined) raw = typeof request.body === "string" ? request.body : JSON.stringify(request.body);
  else {
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > limit) throw Object.assign(new Error("请求超过大小限制。"), { status: 413 });
      chunks.push(chunk);
    }
    raw = Buffer.concat(chunks).toString("utf8");
  }
  if (Buffer.byteLength(raw) > limit) throw Object.assign(new Error("请求超过大小限制。"), { status: 413 });
  try { return JSON.parse(raw); } catch { throw Object.assign(new Error("请求 JSON 无效。"), { status: 400 }); }
}
export default async function handler(request, response) {
  let status = 200, result;
  try {
    requireSameOrigin(request);
    const actor = await requireAdmin(request);
    const service = createWorkspaceService();
    const url = new URL(request.url, "http://localhost");
    if (request.method === "GET") result = url.searchParams.has("file")
      ? await service.getFile(url.searchParams.get("file")) : await service.read(url.searchParams.get("since") ?? undefined);
    else if (request.method === "POST") {
      const body = await bodyOf(request);
      result = url.searchParams.has("file") ? await service.putFile(body) : await service.mutate(body, actor);
    } else throw Object.assign(new Error("不支持此请求方式。"), { status: 405 });
  } catch (e) {
    status = e.status || 500;
    result = { error: e.status ? e.message : "共享工作区暂不可用，请稍后刷新重试。" };
  }
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(result));
}
