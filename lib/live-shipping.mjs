import { collectCarrierUpdates } from "./carrier-sync.mjs";
import { fourpx } from "./fourpx.mjs";
import { jiehang } from "./jiehang.mjs";
import { downloadLabel, prepareParcel } from "./carrier-common.mjs";
import { liveProvider, liveNames, numberSyncStage, presetProviderName } from "../dist/live-providers.js";
import { redis } from "./admin-config.mjs";
import { createHash, randomUUID } from "node:crypto";
import { createWorkspaceService, workspacePrefix } from "./shared-workspace.mjs";
import { createLogisticsConfigService } from "./logistics-config.mjs";
import { takesendSync, callTakesend, parseTakesendCreated, parseTakesendDeleted, parseTakesendLabel, parseTakesendPaperOptions, parseTakesendTracking,
  prepareTakesendOrder, takesendDeleteRequest, takesendEndpoint, takesendLabelRequest, takesendPaperRequest, takesendTrackingRequest } from "./takesend-webcorder.mjs";

const fail = (status, message) => Object.assign(new Error(message), { status });
const validId = (value) => typeof value === "string" && /^[\w-]{1,100}$/.test(value);

// Shared by warm requests, separated by account and transport (including test fixtures).
const paperCaches = new WeakMap();
async function supportedTakesendPapers(credentials, channel, fetcher) {
  let cache = paperCaches.get(fetcher);
  if (!cache) paperCaches.set(fetcher, cache = new Map());
  const key = createHash("sha256").update(JSON.stringify([credentials.apiBaseUrl, credentials.clientId,
    credentials.authToken, channel])).digest("hex");
  const prior = cache.get(key);
  if (prior && prior.expires > Date.now()) return prior.promise;
  const entry = { expires: Date.now() + 300_000 };
  entry.promise = callTakesend(credentials.apiBaseUrl, "getPageLabelByChannelCode",
    takesendPaperRequest(credentials, channel), fetcher, 2500).then(parseTakesendPaperOptions).catch((error) => {
      if (cache.get(key) === entry) cache.delete(key);
      throw error;
    });
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > 64) cache.delete(cache.keys().next().value);
  return entry.promise;
}

function matchingTakesendPaper(papers, size) {
  const short = size === "100-100";
  const named = short
    ? /E邮宝\s*[（(]?\s*短|(?:EUB|ePacket).*?(?:short|短)/i
    : /E邮宝\s*[（(]?\s*长|(?:EUB|ePacket).*?(?:long|长)/i;
  const dimensions = short ? /(?:^|\D)(?:100\s*[x*×-]\s*100|10\s*[x*×-]\s*10\s*cm)(?:\D|$)/i
    : /(?:^|\D)(?:100\s*[x*×-]\s*150|10\s*[x*×-]\s*15\s*cm)(?:\D|$)/i;
  return papers.find((row) => named.test(row.name)) ||
    papers.find((row) => row.code === size) ||
    papers.find((row) => dimensions.test(`${row.name} ${row.code}`));
}

export const RELEASE_SUBMISSION = `if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0`;

export function createLiveShippingService(run = redis, fetcher = fetch) {
  const workspace = createWorkspaceService(run);
  const config = createLogisticsConfigService(run);
  const adapters = { fourpx, jiehang };
  async function channels(provider) {
    if (!Object.hasOwn(adapters, provider)) throw fail(400, "此物流商不支持渠道查询。");
    const rows = await adapters[provider](await config.credentials(provider), fetcher).channels();
    return { channels: rows.filter((row) => row.code && row.code.length <= 100) };
  }
  async function lookup(shipmentId) {
    if (!validId(shipmentId)) throw fail(400, "物流单编号无效。");
    const { data } = await workspace.read();
    const shipment = data.shipments.find((row) => row.id === shipmentId && row.status !== "已取消");
    const provider = shipment?.live?.provider;
    if (!Object.hasOwn(liveNames, provider)) throw fail(404, "未找到有效的正式物流单。");
    const credentials = await config.credentials(provider);
    const adapter = adapters[provider]?.(credentials, fetcher);
    return { data, shipment, credentials, adapter, name: liveNames[provider] };
  }
  async function paperOptions(shipmentId) {
    const { shipment, adapter, credentials } = await lookup(shipmentId);
    if (adapter || shipment.live.provider !== "takesend" || !shipment.channel)
      throw fail(400, "此物流单不支持查询泰嘉面单模板。");
    return { papers: await supportedTakesendPapers(credentials, shipment.channel, fetcher) };
  }
  async function finalize(orderId, ledger, actor) {
    const operationId = `LIVE-${randomUUID()}`;
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data } = await workspace.read();
      const existing = data.shipments.find((row) => row.orderId === orderId && row.live?.provider === ledger.live.provider && row.live.corpBillid === ledger.live.corpBillid && row.status !== "已取消");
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
    throw fail(409, "物流商已下单，但共享工作区回写冲突。请刷新后再打开此订单核对，勿重复下单。");
  }
  async function create(body, actor) {
    if (!validId(body?.orderId) || !body?.values || typeof body.values !== "object" || Array.isArray(body.values))
      throw fail(400, "正式打单请求无效。");
    const orderId = body.orderId;
    const key = workspacePrefix() + ":submitting:" + orderId;
    const owner = randomUUID();
    if (await run(["SET", key, owner, "NX", "EX", 90]) !== "OK")
      throw fail(409, "此订单正在提交，请稍后刷新核对。");
    try {
      const { data } = await workspace.read();
      const preset = data.presets.find((row) => row.id === body.values.preset && row.enabled);
      const provider = liveProvider(presetProviderName(preset));
      if (!provider || (body.provider ?? "takesend") !== provider ||
          (body.revision !== undefined && body.revision !== data.revision))
        throw fail(409, "物流方案或订单已变更，请刷新后重新核对。");
      const credentials = await config.credentials(provider);
      let live, carrierResponse;
      if (provider === "takesend") {
        if (!credentials.apiBaseUrl) throw fail(400, "请先填写泰嘉正式 API 根地址。");
        takesendEndpoint(credentials.apiBaseUrl, "addDJCCorder");
        const prepared = prepareTakesendOrder(data, orderId, body.values, credentials);
        carrierResponse = await callTakesend(credentials.apiBaseUrl, "addDJCCorder", prepared.body, fetcher);
        try { live = { provider, ...parseTakesendCreated(carrierResponse, prepared.customerNumber) }; }
        catch (error) { error.carrierResponse = carrierResponse; throw error; }
      } else {
        const parcel = prepareParcel(data, orderId, body.values, provider);
        live = await adapters[provider](credentials, fetcher).create(parcel, body.values);
      }
      try {
        const result = await finalize(orderId, { values: body.values, live }, actor);
        return { ...result, carrierResponse };
      } catch (error) {
        if (carrierResponse) error.carrierResponse = carrierResponse;
        throw Object.assign(error, { status: error.status || 502,
          message: `${liveNames[provider]}已返回单号 ${live.corpBillid}，本地保存未确认。请核对后台，勿重复下单。` });
      }
    } finally {
      await run(["EVAL", RELEASE_SUBMISSION, 1, key, owner]).catch(() => {}); // expires if Redis is unavailable
    }
  }
  async function label(shipmentId, requestedPaper) {
    const requestedCode = requestedPaper?.startsWith("code:") ? requestedPaper.slice(5) : "";
    if (requestedPaper !== undefined && !["100-100", "100-150"].includes(requestedPaper) &&
        !/^[\p{L}\p{N} _().*×/-]{1,60}$/u.test(requestedCode))
      throw fail(400, "请选择 10×10 或 10×15 面单尺寸。");
    const { shipment, adapter, credentials } = await lookup(shipmentId);
    if (adapter) return adapter.label(shipment);
    const size = requestedPaper || (shipment.labelSettings?.paper === "100×100mm" ? "100-100" : "100-150");
    let paper = size;
    if (shipment.channel) {
      const supported = await supportedTakesendPapers(credentials, shipment.channel, fetcher);
      const match = requestedCode ? supported.find((row) => row.code === requestedCode) : matchingTakesendPaper(supported, size);
      if (!match) {
        const available = supported.map((row) => `${row.name || "未命名"}（${row.code}）`).join("、");
        throw fail(422, `该渠道未提供所选${requestedCode ? "模板" : size === "100-100" ? "10×10 面单" : "10×15 面单"}。泰嘉返回的可用模板：${available}。`);
      }
      paper = match.code;
    } else if (requestedCode) throw fail(422, "此物流单未记录渠道，无法选择泰嘉模板。");
    const raw = await callTakesend(credentials.apiBaseUrl, "getOrderPrintLabel",
      takesendLabelRequest(credentials, shipment.live.corpBillid, credentials.apiBaseUrl, paper), fetcher);
    let result;
    try { result = parseTakesendLabel(raw); }
    catch (error) { error.carrierResponse = raw; throw error; }
    if (result.missing.split(",").map((value) => value.trim()).includes(shipment.live.corpBillid))
      throw Object.assign(fail(422, "泰嘉未找到这笔订单的公司单号。"), { carrierResponse: raw });
    let url;
    try { url = new URL(result.url, credentials.apiBaseUrl); }
    catch { throw Object.assign(fail(502, "泰嘉面单地址无效。"), { carrierResponse: raw }); }
    if (!(["http:", "https:"].includes(url.protocol) && url.hostname === "k5.takesend.com" &&
      ["", "80", "443", "8180", "8888"].includes(url.port) && /^\/+(?:upload\/)?printPdf\//.test(url.pathname) &&
      !url.username && !url.password))
      throw Object.assign(fail(502, "泰嘉面单地址不在已核准域名内，请联系维护人员核对。"), { carrierResponse: raw });
    url.pathname = url.pathname.replace(/^\/+/, "/");
    return downloadLabel("takesend", url, fetcher);
  }
  async function refreshTracking(shipmentId, actor) {
    const { shipment, adapter, credentials, name } = await lookup(shipmentId);
    const route = adapter ? await adapter.routing(shipment) : null;
    let tracking;
    if (route) tracking = route.tracking;
    else {
      const raw = await callTakesend(credentials.apiBaseUrl, "getBillidByCorpBillid",
        takesendTrackingRequest(credentials, shipment.live.corpBillid), fetcher);
      try { tracking = parseTakesendTracking(raw, shipment.live.corpBillid); }
      catch (error) { error.carrierResponse = raw; throw error; }
    }
    if (!tracking) throw fail(422, name + "暂未生成追踪号，请稍后重试。");
    for (let attempt = 0; attempt < 5; attempt++) {
      const latest = (await workspace.read()).data;
      const existing = latest.shipments.find((item) => item.id === shipmentId);
      if (!existing || existing.status === "已取消" || existing.live?.corpBillid !== shipment.live.corpBillid)
        throw fail(409, "物流单已取消或变更，请刷新后核对。");
      if (existing.tracking === tracking &&
          (!route?.lastMile || existing.carrierSync?.lastMile === route.lastMile) &&
          (!route?.fourpxTracking || existing.live.fourpxTracking === route.fourpxTracking)) return { tracking };
      if (existing.tracking !== shipment.tracking) throw fail(409, "追踪号已变化，请刷新后核对。");
      try {
        await workspace.mutate({ action: "updateLiveTracking", revision: latest.revision,
          operationId: randomUUID(), args: [shipmentId, tracking, route] }, actor, true);
        return { tracking };
      } catch (error) { if (error.status !== 409) throw error; }
    }
    throw fail(409, "追踪号已取得，但工作区更新冲突，请刷新后再试。");
  }
  async function syncShipment(shipmentId, actor, numbersOnly = false) {
    const { data, shipment, adapter, credentials } = await lookup(shipmentId);
    const stageFor = (workspaceData, row) => numberSyncStage(row, workspaceData.returns.find((r) => r.shipmentId === shipmentId));
    const stage = numbersOnly && stageFor(data, shipment);
    if (numbersOnly) {
      // Multiple operators may have the same queue open. Throttle per parcel across devices.
      const key = workspacePrefix() + ":auto-tracking:" + stage + ":" + shipmentId;
      if (!stage || await run(["SET", key, "1", "NX", "EX", 300]) !== "OK") return { skipped: true };
    }
    const update = await collectCarrierUpdates(shipment, adapter || takesendSync(credentials, fetcher), numbersOnly);
    if (numbersOnly && (!update.tracking || update.tracking === shipment.tracking) &&
        (!update.lastMile || update.lastMile === shipment.carrierSync?.lastMile) &&
        (!update.carrier || update.carrier === shipment.carrierSync?.carrier) &&
        (!update.fourpxTracking || update.fourpxTracking === shipment.live.fourpxTracking)) return { unchanged: true };
    const operationId = randomUUID();
    for (let attempt = 0; attempt < 5; attempt++) {
      const latest = (await workspace.read()).data;
      const current = latest.shipments.find((s) => s.id === shipmentId && s.status !== "已取消");
      if (numbersOnly && stageFor(latest, current) !== stage) return { skipped: true };
      if (!current || current.live?.corpBillid !== shipment.live.corpBillid ||
          current.carrierSync?.lastMile !== shipment.carrierSync?.lastMile ||
          current.tracking !== shipment.tracking || current.carrierSync?.checkedAt !== shipment.carrierSync?.checkedAt)
        throw fail(409, "物流单已变化，请刷新后再同步。");
      try {
        const saved = await workspace.mutate({ action: "recordCarrierSync", revision: latest.revision,
          operationId, args: [shipmentId, update] }, actor, true);
        return saved.result;
      } catch (error) { if (error.status !== 409) throw error; }
    }
    throw fail(409, "同步时工作区已变化，请刷新后重试。");
  }
  async function cancel(shipmentId, actor) {
    const { data, shipment, adapter, credentials, name } = await lookup(shipmentId);
    if (data.tasks.some((task) => task.shipmentId === shipmentId && task.status === "已交运"))
      throw fail(409, "仓库任务已交运，不能直接退回待选择物流。");
    const order = data.orders.find((row) => row.id === shipment.orderId && !row.archived);
    if (!order || order.status !== "仓库处理中") throw fail(409, "订单状态已变化，请刷新后核对。");
    const corpBillid = shipment.live.corpBillid;
    let carrierResponse;
    if (adapter) await adapter.cancel(shipment);
    else {
      carrierResponse = await callTakesend(credentials.apiBaseUrl, "delectCorpBillid",
        takesendDeleteRequest(credentials, corpBillid), fetcher);
      try { parseTakesendDeleted(carrierResponse, corpBillid); }
      catch (error) { error.carrierResponse = carrierResponse; throw error; }
    }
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
          error.message = `${name}已确认撤单，但系统未完成退回：${error.message}`;
          error.carrierResponse = carrierResponse;
          throw error;
        }
      }
    }
    throw Object.assign(fail(409, name + "已撤单，但工作区更新冲突，请刷新后核对。"), { carrierResponse });
  }
  return { create, label, paperOptions, refreshTracking, syncShipment, cancel, channels };
}
