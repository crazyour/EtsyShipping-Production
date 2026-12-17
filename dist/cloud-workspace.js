import { STORAGE_KEY, orderPdfFileIds, stripOrderPdfReferences, workspaceFileIds } from "./workspace-store.js";
import { emptyWorkspace, memoryStore, sharedMethods, legacyOrders, legacyKey } from "./workspace-sharing.js";

export class CloudWorkspaceStore {
  constructor(request, actor) {
    this.request = request;
    this.actor = actor;
    this.cloud = true;
    this.data = emptyWorkspace();
    this.busy = false;
    this.pending = null;
    for (const method of [...sharedMethods, "migrate"]) this[method] = (...args) => this.mutate(method, args);
  }
  async refresh() {
    if (this.busy) return false;
    this.busy = true;
    try {
      const recovered = Boolean(this.pending);
      if (this.pending) await this.sendPending();
      const result = await this.request(`/api/workspace?since=${this.loaded ? this.data.revision : -1}`);
      if (result.unchanged) return recovered;
      this.data = memoryStore(result.data).data;
      this.loaded = true;
      return true;
    } finally { this.busy = false; }
  }
  async sendPending() {
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await this.request("/api/workspace", { method: "POST", body: JSON.stringify(this.pending) });
        break;
      } catch (e) {
        if (e.status && e.status < 500) { this.pending = null; throw e; }
        if (attempt === 1) throw new Error("保存结果尚未确认，请联网后点击刷新核对。请勿重复新建订单。");
      }
    }
    this.data = memoryStore(response.data).data;
    this.loaded = true;
    this.pending = null;
    return response.result;
  }
  async mutate(action, args) {
    if (!this.loaded) throw new Error("共享订单尚未加载，请先刷新。");
    if (this.busy || this.pending) throw new Error("上一次操作尚未确认，请先刷新核对。");
    this.busy = true;
    this.pending = { action, args, revision: this.data.revision, operationId: crypto.randomUUID() };
    try { return await this.sendPending(); }
    finally { this.busy = false; }
  }
  async file(method, value) {
    // Attachment deletion is atomic with order deletion on the server.
    if (method === "delete") return;
    if (method === "put") {
      if (value.blob.size > 3 * 1024 * 1024) throw new Error("单个附件不能超过 3 MB。");
      const bytes = new Uint8Array(await value.blob.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
      await this.request("/api/workspace?file=1", { method: "POST", body: JSON.stringify({ id: value.id, name: value.name, base64: btoa(binary) }) });
      return value.id;
    }
    const file = await this.request(`/api/workspace?file=${encodeURIComponent(value)}`);
    return { id: file.id, name: file.name, blob: new Blob([Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))], { type: file.type }) };
  }
  async migrateBrowser(storage, readLocalFile) {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return "";
    const legacy = JSON.parse(raw);
    memoryStore(legacy);
    const ledger = new Set(this.data.importedLegacy || []);
    const pending = legacyOrders(legacy).filter((o) => !ledger.has(legacyKey(o)));
    if (!pending.length) return "";
    const ids = new Set(pending.map((o) => o.id));
    legacy.orders = pending;
    for (const order of legacy.orders) {
      if (!orderPdfFileIds(order).length) continue;
      stripOrderPdfReferences(order);
    }
    for (const key of ["shipments", "tasks", "returns"]) legacy[key] = legacy[key].filter((r) => ids.has(r.orderId));
    const files = new Map();
    let missing = 0;
    for (const id of workspaceFileIds(legacy)) {
      const file = await readLocalFile(id);
      if (!file) { files.set(id, ""); missing++; continue; }
      const digest = await crypto.subtle.digest("SHA-256", await file.blob.arrayBuffer());
      const newId = "FILE-" + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      await this.file("put", { ...file, id: newId });
      files.set(id, newId);
    }
    for (const order of pending) {
      if (order.source?.fileId) order.source.fileId = files.get(order.source.fileId) || "";
      if (order.source?.imageChoices) order.source.imageChoices = order.source.imageChoices.flatMap((i) => files.get(i.fileId) ? [{ ...i, fileId: files.get(i.fileId) }] : []);
      if (order.attachments) order.attachments = order.attachments.flatMap((a) => files.get(a.id) ? [{ ...a, id: files.get(a.id) }] : []);
      for (const item of order.items || []) {
        if (item.imageFileId) item.imageFileId = files.get(item.imageFileId) || "";
        if (item.originalImageFileId) item.originalImageFileId = files.get(item.originalImageFileId) || "";
      }
    }
    for (const row of legacy.inventory || [])
      if (row.imageFileId) row.imageFileId = files.get(row.imageFileId) || "";
    let result;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { result = await this.migrate(legacy); break; }
      catch (e) { if (e.status !== 409 || attempt === 2) throw e; await this.refresh(); }
    }
    return `已迁入 ${result.imported} 笔浏览器订单，跳过 ${result.skipped} 笔已处理订单。原本地数据已保留。${missing ? `有 ${missing} 个附件在原浏览器中已缺失，请保留相应原 PDF；可删除对应订单后重新导入以补齐。` : ""}`;
  }
}
