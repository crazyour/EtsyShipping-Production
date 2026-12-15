import { redis } from "./admin-config.mjs";
import { randomUUID } from "node:crypto";
import { createWorkspaceService } from "./shared-workspace.mjs";
import { createLogisticsConfigService } from "./logistics-config.mjs";
import { callTakesend, parseTakesendCreated, parseTakesendDeleted, parseTakesendLabel, parseTakesendPapers, parseTakesendTracking,
  prepareTakesendOrder, takesendDeleteRequest, takesendEndpoint, takesendLabelRequest, takesendPaperRequest, takesendTrackingRequest } from "./takesend-webcorder.mjs";

const fail = (status, message) => Object.assign(new Error(message), { status });
const validId = (value) => typeof value === "string" && /^[\w-]{1,100}$/.test(value);

export function createLiveShippingService(run = redis, fetcher = fetch) {
  const workspace = createWorkspaceService(run);
  const config = createLogisticsConfigService(run);
  async function finalize(orderId, ledger, actor) {
    const operationId = `LIVE-${randomUUID()}`;
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data } = await workspace.read();
      const existing = data.shipments.find((row) => row.orderId === orderId && row.live?.corpBillid === ledger.live.corpBillid);
      if (existing) return { shipmentId: existing.id, corpBillid: ledger.live.corpBillid, tracking: existing.tracking, alreadyCreated: true };
      try {
        const saved = await workspace.mutate({
          action: "recordLiveShipment", revision: data.revision,
          operationId, args: [orderId, ledger.values, ledger.live],
        }, actor, true);
        return saved.result;
      } catch (error) {
        if (error.status !== 409) throw error;
      }
    }
    throw fail(409, "泰嘉已下单，但共享工作区回写冲突。请刷新后再打开此订单核对，勿重复下单。");
  }
  async function create(body, actor) {
    if (!validId(body?.orderId) || !body?.values || typeof body.values !== "object" || Array.isArray(body.values))
      throw fail(400, "正式打单请求无效。");
    const orderId = body.orderId;
    const { data } = await workspace.read();
    const credentials = await config.credentials("takesend");
    if (!credentials.apiBaseUrl) throw fail(400, "请先填写泰嘉正式 API 根地址。");
    takesendEndpoint(credentials.apiBaseUrl, "addDJCCorder");
    const { customerNumber, body: requestBody } = prepareTakesendOrder(data, orderId, body.values, credentials);
    let live;
    let carrierResponse;
    carrierResponse = await callTakesend(credentials.apiBaseUrl, "addDJCCorder", requestBody, fetcher);
    try { live = parseTakesendCreated(carrierResponse, customerNumber); }
    catch (error) { error.carrierResponse = carrierResponse; throw error; }
    try {
      const result = await finalize(orderId, { values: body.values, live }, actor);
      return { ...result, carrierResponse };
    } catch (error) {
      error.carrierResponse = carrierResponse;
      throw error;
    }
  }
  async function label(shipmentId) {
    if (!validId(shipmentId)) throw fail(400, "物流单编号无效。");
    const { data } = await workspace.read();
    const shipment = data.shipments.find((row) => row.id === shipmentId && row.live?.provider === "takesend");
    if (!shipment) throw fail(404, "未找到泰嘉正式物流单。");
    const credentials = await config.credentials("takesend");
    const configuredPaper = { "100×100mm": "100-100", "100×150mm": "100-150", A4: "A4-1" }[shipment.labelSettings?.paper] || "100-100";
    let paper = shipment.channel === "EU_V" ? "100-100" : configuredPaper;
    if (shipment.channel) {
      try {
        const paperResponse = await callTakesend(credentials.apiBaseUrl, "getPageLabelByChannelCode",
          takesendPaperRequest(credentials, shipment.channel), fetcher);
        const supported = parseTakesendPapers(paperResponse);
        paper = [paper, "100-100", "100-150", "A4-1", "A4-6-1", "A4-6-3"]
          .find((code) => supported.includes(code)) || supported[0];
      } catch { /* The print response remains authoritative if the paper lookup is unavailable. */ }
    }
    let raw = await callTakesend(credentials.apiBaseUrl, "getOrderPrintLabel",
      takesendLabelRequest(credentials, shipment.live.corpBillid, credentials.apiBaseUrl, paper), fetcher);
    if (paper !== "100-100" && /只支持【[^】]*LABEL\(100\*100\)/i.test(raw))
      raw = await callTakesend(credentials.apiBaseUrl, "getOrderPrintLabel",
        takesendLabelRequest(credentials, shipment.live.corpBillid, credentials.apiBaseUrl, "100-100"), fetcher);
    let result;
    try { result = parseTakesendLabel(raw); }
    catch (error) { error.carrierResponse = raw; throw error; }
    if (result.missing.split(",").map((value) => value.trim()).includes(shipment.live.corpBillid))
      throw Object.assign(fail(422, "泰嘉未找到这笔订单的公司单号。"), { carrierResponse: raw });
    let url;
    try { url = new URL(result.url, credentials.apiBaseUrl); }
    catch { throw Object.assign(fail(502, "泰嘉面单地址无效。"), { carrierResponse: raw }); }
    if (!(["http:", "https:"].includes(url.protocol) && url.hostname === "k5.takesend.com" &&
      ["", "80", "443", "8180", "8888"].includes(url.port) && /^\/+printPdf\//.test(url.pathname) &&
      !url.username && !url.password))
      throw Object.assign(fail(502, "泰嘉面单地址不在已核准域名内，请联系维护人员核对。"), { carrierResponse: raw });
    url.pathname = url.pathname.replace(/^\/+printPdf\//, "/printPdf/");
    let file;
    try { file = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(20_000) }); }
    catch { throw fail(502, "泰嘉面单下载失败，请稍后重试。"); }
    if (!file.ok) throw fail(502, "泰嘉面单下载失败，请稍后重试。");
    if (Number(file.headers.get("content-length") || 0) > 5 * 1024 * 1024)
      throw fail(502, "泰嘉面单超过 5 MB。");
    const chunks = [];
    let size = 0;
    for await (const chunk of file.body) {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) throw fail(502, "泰嘉面单超过 5 MB。");
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const pdf = bytes.subarray(0, 5).toString() === "%PDF-";
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if ((!pdf && !png) || bytes.length > 5 * 1024 * 1024) throw fail(502, "泰嘉面单不是受支持的 PDF / PNG 文件，或超过 5 MB。");
    return { bytes, type: pdf ? "application/pdf" : "image/png" };
  }
  async function refreshTracking(shipmentId, actor) {
    if (!validId(shipmentId)) throw fail(400, "物流单编号无效。");
    const { data } = await workspace.read();
    const shipment = data.shipments.find((row) => row.id === shipmentId && row.live?.provider === "takesend");
    if (!shipment) throw fail(404, "未找到泰嘉正式物流单。");
    const credentials = await config.credentials("takesend");
    const raw = await callTakesend(credentials.apiBaseUrl, "getBillidByCorpBillid",
      takesendTrackingRequest(credentials, shipment.live.corpBillid), fetcher);
    let tracking;
    try { tracking = parseTakesendTracking(raw, shipment.live.corpBillid); }
    catch (error) { error.carrierResponse = raw; throw error; }
    if (!tracking) throw fail(422, "泰嘉暂未生成追踪号，请稍后重试。");
    for (let attempt = 0; attempt < 5; attempt++) {
      const latest = (await workspace.read()).data;
      const existing = latest.shipments.find((item) => item.id === shipmentId);
      if (existing?.tracking === tracking) return { tracking };
      try {
        await workspace.mutate({ action: "updateLiveTracking", revision: latest.revision,
          operationId: randomUUID(), args: [shipmentId, tracking] }, actor, true);
        return { tracking };
      } catch (error) { if (error.status !== 409) throw error; }
    }
    throw fail(409, "追踪号已取得，但工作区更新冲突，请刷新后再试。");
  }
  async function cancel(shipmentId, actor) {
    if (!validId(shipmentId)) throw fail(400, "物流单编号无效。");
    const { data } = await workspace.read();
    const shipment = data.shipments.find((row) => row.id === shipmentId && row.live?.provider === "takesend" && row.status !== "已取消");
    if (!shipment) throw fail(404, "未找到待撤销的泰嘉正式物流单。");
    if (data.tasks.some((task) => task.shipmentId === shipmentId && task.status === "已交运"))
      throw fail(409, "仓库任务已交运，不能直接退回待选择物流。");
    const order = data.orders.find((row) => row.id === shipment.orderId && !row.archived);
    if (!order || order.status !== "仓库处理中") throw fail(409, "订单状态已变化，请刷新后核对。");
    const corpBillid = shipment.live.corpBillid;
    const credentials = await config.credentials("takesend");
    takesendEndpoint(credentials.apiBaseUrl, "delectCorpBillid");
    const carrierResponse = await callTakesend(credentials.apiBaseUrl, "delectCorpBillid",
      takesendDeleteRequest(credentials, corpBillid), fetcher);
    try { parseTakesendDeleted(carrierResponse, corpBillid); }
    catch (error) { error.carrierResponse = carrierResponse; throw error; }
    const operationId = `CANCEL-${randomUUID()}`;
    for (let attempt = 0; attempt < 5; attempt++) {
      const latest = (await workspace.read()).data;
      const current = latest.shipments.find((row) => row.id === shipmentId);
      if (current?.status === "已取消") return { orderId: shipment.orderId, corpBillid, carrierResponse };
      try {
        const saved = await workspace.mutate({ action: "cancelLiveShipment", revision: latest.revision,
          operationId, args: [shipmentId, corpBillid, "用户撤销"] }, actor, true);
        return { ...saved.result, carrierResponse };
      } catch (error) {
        if (error.status !== 409) {
          error.message = `泰嘉已确认删除订单，但系统未完成退回：${error.message}`;
          error.carrierResponse = carrierResponse;
          throw error;
        }
      }
    }
    throw Object.assign(fail(409, "泰嘉已删除订单，但工作区更新冲突；请刷新后核对。"), { carrierResponse });
  }
  return { create, label, refreshTracking, cancel };
}
