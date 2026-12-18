import { requireAdmin, requireSameOrigin } from "../lib/admin-config.mjs";
import { createLiveShippingService } from "../lib/live-shipping.mjs";

const fail = (status, message) => Object.assign(new Error(message), { status });

export default async function handler(request, response) {
  try {
    requireSameOrigin(request);
    const actor = await requireAdmin(request);
    const service = createLiveShippingService();
    const url = new URL(request.url, "http://localhost");
    if (request.method === "GET" && url.searchParams.has("paperOptions")) {
      const result = await service.paperOptions(url.searchParams.get("paperOptions"));
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" });
      response.end(JSON.stringify(result));
      return;
    }
    if (request.method === "GET" && url.searchParams.has("label")) {
      const { bytes, type } = await service.label(url.searchParams.get("label"), url.searchParams.get("paper") ?? undefined);
      response.writeHead(200, { "Content-Type": type, "Content-Disposition": "inline", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
      response.end(bytes);
      return;
    }
    if (request.method !== "POST") throw fail(405, "不支持此请求方式。");
    let raw = request.body;
    if (raw === undefined) {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 16_384) throw fail(413, "正式打单请求过大。");
        chunks.push(chunk);
      }
      raw = Buffer.concat(chunks).toString("utf8");
    }
    let body;
    try { body = typeof raw === "string" ? JSON.parse(raw) : raw; }
    catch { throw fail(400, "正式打单请求 JSON 无效。"); }
    if (!body || Buffer.byteLength(JSON.stringify(body)) > 16_384) throw fail(413, "正式打单请求过大。");
    let result;
    switch (body.action) {
      case "channels": result = await service.channels(body.provider); break;
      case "syncShipment": result = await service.syncShipment(body.shipmentId, actor); break;
      case "syncReturnNumbers": result = await service.syncShipment(body.shipmentId, actor, true); break;
      case "refreshTracking": result = await service.refreshTracking(body.shipmentId, actor); break;
      case "cancelLive": result = await service.cancel(body.shipmentId, actor); break;
      case undefined: result = await service.create(body, actor); break;
      default: throw fail(400, "未知的物流操作。");
    }
    response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" });
    response.end(JSON.stringify(result));
  } catch (error) {
    response.writeHead(error.status || 500, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" });
    response.end(JSON.stringify({ error: error.status ? error.message : "正式打单暂不可用，请刷新并核对物流商后台。",
      ...(typeof error.carrierResponse === "string" ? { carrierResponse: error.carrierResponse } : {}) }));
  }
}
