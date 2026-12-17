import { createHash } from "node:crypto";
import { redis } from "./admin-config.mjs";
import { workspaceFileIds } from "../dist/workspace-store.js";
import { emptyWorkspace, memoryStore, sharedMethods, mergeLegacy, platformOrderKey } from "../dist/workspace-sharing.js";

const fail = (status, message) => Object.assign(new Error(message), { status });
const hash = (value) => createHash("sha256").update(value).digest("hex");
const validId = (value) => typeof value === "string" && /^[\w-]{1,100}$/.test(value);
const MAX_DOCUMENT = 2 * 1024 * 1024;

// All keys share a Redis hash tag. Production, preview and local workspaces stay separate.
export function workspacePrefix() {
  const namespace = process.env.WORKSPACE_NAMESPACE || "etsyshipping";
  const environment = process.env.VERCEL_ENV || (process.env.VERCEL ? "production" : "development");
  if (!/^[\w-]{1,80}$/.test(namespace) || !/^[\w-]{1,30}$/.test(environment)) throw fail(503, "共享工作区命名空间无效。");
  return `{${namespace}:${environment}}:workspace:v1`;
}

export const READ_SCRIPT = `-- workspace-read-v1
local version=redis.call('GET',KEYS[2]) or '0'
if version==ARGV[1] then return '' end
return redis.call('GET',KEYS[1]) or false`;

export const SAVE_SCRIPT = `-- workspace-save-v1
local prior=redis.call('GET',KEYS[3])
if prior then
  local op=cjson.decode(prior)
  if op.fingerprint~=ARGV[3] then return {'operation-conflict'} end
  return {'saved',redis.call('GET',KEYS[1]),op.result}
end
local revision=redis.call('GET',KEYS[2]) or '0'
if revision~=ARGV[1] then return {'conflict'} end
local kept=tonumber(ARGV[5])
for i=4,3+kept do
  if redis.call('EXISTS',KEYS[i])==0 then return {'missing-file'} end
end
redis.call('SET',KEYS[1],ARGV[2])
redis.call('SET',KEYS[2],tostring(tonumber(ARGV[1])+1))
for i=4,3+kept do redis.call('PERSIST',KEYS[i]) end
for i=4+kept,#KEYS do redis.call('DEL',KEYS[i]) end
redis.call('SET',KEYS[3],cjson.encode({fingerprint=ARGV[3],result=ARGV[4]}),'EX',86400)
return {'saved',ARGV[2],ARGV[4]}`;

export const FILE_SCRIPT = `-- workspace-file-v1
local old=redis.call('GET',KEYS[1])
if old then
  if cjson.decode(old).sha256~=ARGV[2] then return 'conflict' end
  if redis.call('TTL',KEYS[1])>0 then redis.call('EXPIRE',KEYS[1],86400) end
else redis.call('SET',KEYS[1],ARGV[1],'EX',86400) end
return 'saved'`;

export function createWorkspaceService(run = redis) {
  const prefix = workspacePrefix(), documentKey = `${prefix}:data`, revisionKey = `${prefix}:revision`;
  const fileKey = (id) => { if (!validId(id)) throw fail(400, "文件编号无效。"); return `${prefix}:file:${id}`; };
  async function read(since) {
    const raw = await run(["EVAL", READ_SCRIPT, 2, documentKey, revisionKey, String(since ?? -1)]);
    if (raw === "") return { unchanged: true };
    return { data: memoryStore(raw ? JSON.parse(raw) : emptyWorkspace()).data };
  }
  async function mutate(body, actor, trusted = false) {
    if (!body || !Number.isSafeInteger(body.revision) || body.revision < 0 || !validId(body.operationId) ||
        !Array.isArray(body.args) || body.args.length > 3 || ![...sharedMethods, "migrate", ...(trusted ? ["recordLiveShipment", "updateLiveTracking", "recordCarrierSync", "cancelLiveShipment"] : [])].includes(body.action)) throw fail(400, "共享工作区请求无效。");
    const fingerprint = hash(JSON.stringify([body.action, body.args, body.revision]));
    const operationKey = `${prefix}:operation:${body.operationId}`;
    const prior = await run(["GET", operationKey]);
    if (prior) {
      const op = JSON.parse(prior);
      if (op.fingerprint !== fingerprint) throw fail(409, "请求编号重复，请刷新后重试。");
      return { ...(await read()), result: JSON.parse(op.result) };
    }
    const { data } = await read();
    if (data.revision !== body.revision) throw fail(409, "其他设备已更新数据，请关闭当前表单并刷新，重新核对后再保存。");
    const store = memoryStore(data, actor);
    let result;
    try {
      result = body.action === "migrate" ? mergeLegacy(store, body.args[0]) : store[body.action](...body.args);
      if (body.action === "deleteOrder" && platformOrderKey(result.order)) {
        store.data.deletedLegacyOrders = [...new Set([...(store.data.deletedLegacyOrders || []), platformOrderKey(result.order)])];
      }
      // Retry receipts need cleanup IDs, not a retained copy of the deleted customer record.
      if (body.action === "deleteOrder") result = { unusedFileIds: result.unusedFileIds };
      store.validate(store.data);
    } catch (e) { throw fail(400, e.message); }
    const next = JSON.stringify(store.data);
    if (Buffer.byteLength(next) > MAX_DOCUMENT) throw fail(413, "共享工作区已达到当前容量上限，请联系维护人员扩容；本次修改未保存。");
    const retained = new Set(workspaceFileIds(store.data));
    const removed = workspaceFileIds(data).filter((id) => !retained.has(id));
    const keys = [documentKey, revisionKey, operationKey, ...[...retained, ...removed].map(fileKey)];
    const reply = await run(["EVAL", SAVE_SCRIPT, keys.length, ...keys, String(data.revision), next, fingerprint, JSON.stringify(result ?? null), retained.size]);
    if (reply[0] === "conflict") throw fail(409, "其他设备已更新数据，请关闭当前表单并刷新，重新核对后再保存。");
    if (reply[0] === "missing-file") throw fail(409, "订单附件不存在或已被删除，请重新上传 PDF 后保存。");
    if (reply[0] !== "saved") throw fail(409, "请求编号重复，请刷新后重试。");
    return { data: memoryStore(JSON.parse(reply[1])).data, result: JSON.parse(reply[2]) };
  }
  async function putFile(file) {
    const key = fileKey(file?.id);
    if (typeof file.base64 !== "string" || !file.base64.length || file.base64.length > 4 * 1024 * 1024 ||
        typeof file.name !== "string" || file.name.length > 300) throw fail(400, "文件数据或名称无效（单文件上限 3 MB）。");
    const bytes = Buffer.from(file.base64, "base64");
    if (bytes.toString("base64") !== file.base64) throw fail(400, "文件编码无效。");
    const type = bytes.subarray(0, 5).toString() === "%PDF-" ? "application/pdf" :
      bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? "image/jpeg" :
      bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "image/png" : "";
    if (!type) throw fail(400, "仅支持 PDF、JPEG 或 PNG 原文件。");
    const value = { id: file.id, name: file.name, type, base64: file.base64, sha256: hash(bytes) };
    if (await run(["EVAL", FILE_SCRIPT, 1, key, JSON.stringify(value), value.sha256]) !== "saved") throw fail(409, "文件编号已存在且内容不同，请重新上传。");
    return { ok: true };
  }
  async function getFile(id) {
    const raw = await run(["GET", fileKey(id)]);
    if (!raw) throw fail(404, "未找到原文件，请重新上传；JSON 备份不包含附件原件。");
    return JSON.parse(raw);
  }
  return { read, mutate, putFile, getFile };
}
