import { redis } from "./admin-config.mjs";
import { randomUUID } from "node:crypto";
import { createWorkspaceService, workspacePrefix } from "./shared-workspace.mjs";
import { createLogisticsConfigService } from "./logistics-config.mjs";
import { memoryStore } from "../dist/workspace-sharing.js";
import { callTakesend, parseTakesendCreated, prepareTakesendOrder, takesendEndpoint } from "./takesend-k5.mjs";

const fail = (status, message) => Object.assign(new Error(message), { status });
const validId = (value) => typeof value === "string" && /^[\w-]{1,100}$/.test(value);

export function createLiveShippingService(run = redis, fetcher = fetch) {
  const workspace = createWorkspaceService(run);
  const config = createLogisticsConfigService(run);
  async function finalize(orderId, ledger, actor) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data } = await workspace.read();
      const existing = data.shipments.find((row) => row.orderId === orderId && row.live?.corpBillid === ledger.live.corpBillid);
      if (existing) return { shipmentId: existing.id, corpBillid: ledger.live.corpBillid, tracking: existing.tracking, alreadyCreated: true };
      try {
        const saved = await workspace.mutate({
          action: "recordLiveShipment", revision: data.revision,
          operationId: `LIVE-${orderId}`, args: [orderId, ledger.values, ledger.live],
        }, actor, true);
        return saved.result;
      } catch (error) {
        if (error.status !== 409) throw error;
      }
    }
    throw fail(409, "泰嘉已下单，但共享工作区回写冲突。请刷新后再打开此订单核对，勿重复下单。");
  }
  async function create(body, actor) {
    if (process.env.TAKESEND_LIVE_ENABLED !== "1")
      throw fail(503, "泰嘉确认当前接口并非电商小包接口，正式下单已暂停。请先取得泰嘉指定的电商小包 API 文档。");
    if (!validId(body?.orderId) || !body?.values || typeof body.values !== "object" || Array.isArray(body.values))
      throw fail(400, "正式打单请求无效。");
    const orderId = body.orderId;
    const key = `${workspacePrefix()}:live:takesend:${orderId}`;
    const prior = await run(["GET", key]);
    if (prior) {
      const ledger = JSON.parse(prior);
      if (ledger.state === "done") return ledger.result;
      if (ledger.state === "received") {
        const result = await finalize(orderId, ledger, actor);
        await run(["SET", key, JSON.stringify({ ...ledger, state: "done", result })]);
        return result;
      }
      throw fail(409, "这笔订单的泰嘉请求正在处理或结果未知。请先在泰嘉后台按业务单号核对，勿重复提交。");
    }
    const { data } = await workspace.read();
    const credentials = await config.credentials("takesend");
    if (!credentials.apiBaseUrl) throw fail(400, "请先填写泰嘉正式 API 根地址。");
    takesendEndpoint(credentials.apiBaseUrl, "createOrder");
    const { order, body: requestBody } = prepareTakesendOrder(data, orderId, body.values, credentials);
    const inventory = memoryStore(data).reserveOrderInventory(data, order);
    if (inventory.stockStatus !== "有货") throw fail(400, `库存未齐，不能正式下单：${inventory.shortages.join("；")}`);
    const ledger = { state: "sending", values: body.values, customerNumber: order.number, at: new Date().toISOString() };
    if (await run(["SET", key, JSON.stringify(ledger), "NX"]) !== "OK")
      throw fail(409, "这笔订单已经开始正式打单，请刷新核对，勿重复提交。");
    let live;
    try {
      const response = await callTakesend(credentials.apiBaseUrl, "createOrder", requestBody, fetcher);
      live = parseTakesendCreated(response, order.number);
    } catch (error) {
      if (error.status === 422) await run(["DEL", key]);
      else await run(["SET", key, JSON.stringify({ ...ledger, state: "unknown" })]);
      throw error;
    }
    const received = { ...ledger, state: "received", live };
    await run(["SET", key, JSON.stringify(received)]);
    const result = await finalize(orderId, received, actor);
    await run(["SET", key, JSON.stringify({ ...received, state: "done", result })]);
    return result;
  }
  async function label(shipmentId) {
    if (!validId(shipmentId)) throw fail(400, "物流单编号无效。");
    const { data } = await workspace.read();
    const shipment = data.shipments.find((row) => row.id === shipmentId && row.live?.provider === "takesend");
    if (!shipment) throw fail(404, "未找到泰嘉正式物流单。");
    const credentials = await config.credentials("takesend");
    const result = await callTakesend(credentials.apiBaseUrl, "printOrderLabel", {
      Verify: { Clientid: credentials.clientId, Token: credentials.authToken },
      CorpBillidDatas: [{ CorpBillid: shipment.live.corpBillid }],
      OrderType: "1", PrintPaper: "label", PrintContent: "1",
    }, fetcher);
    if (result.statusCode !== "success" || !result.url || result.notExistsCorpbillid)
      throw fail(422, `泰嘉暂未返回官方面单：${String(result.message || "请稍后重试").slice(0, 150)}`);
    let url;
    try { url = new URL(result.url, credentials.apiBaseUrl); } catch { throw fail(502, "泰嘉面单地址无效。"); }
    if (!(["http:", "https:"].includes(url.protocol) && url.hostname === "k5.takesend.com" &&
      ["", "80", "443", "8180"].includes(url.port) && !url.username && !url.password))
      throw fail(502, "泰嘉面单地址不在已核准域名内，请联系维护人员核对。");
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
    const result = await callTakesend(credentials.apiBaseUrl, "searchOrderTracknumber", {
      Verify: { Clientid: credentials.clientId, Token: credentials.authToken }, OrderType: "1",
      CorpBillidDatas: [{ CorpBillid: shipment.live.corpBillid }],
    }, fetcher);
    const row = Array.isArray(result.returnDatas)
      ? result.returnDatas.find((item) => item.corpBillid === shipment.live.corpBillid) : null;
    if (result.statusCode !== "success" || row?.statusCode !== "success")
      throw fail(422, "泰嘉暂未返回这笔订单的追踪资料，请稍后重试。");
    const tracking = String(row.trackNumber || "").trim();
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
  return { create, label, refreshTracking };
}
