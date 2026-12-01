import { normalizePlatformOrderNumber } from "./workspace-store.js";

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const button = (label, action, id, primary = false) => `<button type="button" class="action-button${primary ? " primary" : ""}" data-action="pdf-${action}" data-id="${esc(id)}">${esc(label)}</button>`;
const blobFromDataUrl = (dataUrl) => {
  const match = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || "");
  if (!match) return null;
  return new Blob([Uint8Array.from(atob(match[2]), (character) => character.charCodeAt(0))], { type: match[1] });
};
const dataUrlFromBlob = async (blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 32768)
    binary += String.fromCharCode(...bytes.subarray(index, index + 32768));
  return `data:${blob.type};base64,${btoa(binary)}`;
};

export function orderItems(order) {
  return order.items?.length ? order.items : [{ title: order.product, sku: order.sku || "", platformSku: order.sku || "",
    variation: order.variation || "", customization: order.customization || "", quantity: order.quantity, unitPrice: null }];
}

export function draftFromExtraction(order, source, imageFiles, skuCatalog = [], originalImageFiles = {}, enhancementMethods = {}) {
  const items = order.items.map((item) => ({ title: item.title || "", platformSku: item.sku || "", sku: item.sku || "",
    quantity: item.quantity, unitPrice: item.unitPrice, variation: item.variation || "", customization: item.customization || "",
    imageFileId: imageFiles[item.imageId] || "", originalImageFileId: originalImageFiles[item.imageId] || "",
    imageEnhancement: enhancementMethods[item.imageId] || "", sourcePage: item.sourcePage }));
  for (const item of items) {
    if (!item.platformSku.trim()) continue;
    const matches = skuCatalog.filter((s) => s.enabled && (s.platformSku === item.platformSku || s.code === item.platformSku));
    if (matches.length === 1) item.sku = matches[0].code;
  }
  return { ...order, stockStatus: order.stockStatus || "", items, product: items.map((i) => i.title).join(" / "), sku: items.map((i) => i.sku).filter(Boolean).join(" / "), variation: "",
    quantity: items.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0), weight: 0,
    notes: order.notes || "", sourceType: "pdf", synthetic: false, source,
    attachments: [{ id: source.fileId, name: source.name, kind: "订单 PDF" },
      ...items.filter((i) => i.imageFileId).map((i) => ({ id: i.imageFileId, name: i.platformSku || i.title, kind: "商品图片" }))] };
}

export class PdfImportUI {
  constructor(ui) { this.ui = ui; this.jobs = []; this.busy = false; this.preparing = false; this.reviewing = false; this.generation = 0; this.controller = null; this.error = ""; }
  reset() { this.controller?.abort(); this.generation++; this.jobs = []; this.busy = false; this.preparing = false; this.reviewing = false; this.error = ""; }
  render() {
    return this.ui.heading("上传 PDF", button("手工录入", "manual", "")) +
      (this.error ? `<p class="form-error" role="alert">${esc(this.error)}</p>` : "") +
      `<section class="section pdf-upload-section"><div class="pdf-dropzone" aria-busy="${this.busy}">
        <div class="pdf-file-mark" aria-hidden="true">PDF</div>
        <label class="file-button ${this.busy ? "is-disabled" : ""}">选择 PDF 文件<input id="pdfFiles" type="file" accept=".pdf,application/pdf" multiple ${this.busy ? "disabled" : ""}></label>
      </div></section>` +
      (this.jobs.length ? `<section class="section"><div class="section-head"><h2>本次提取</h2><span role="status">${this.busy ? "正在依次处理文件…" : "请选择订单核对"}</span></div>
        <div class="pdf-jobs">${this.jobs.map((job) => this.jobCard(job)).join("")}</div></section>` : "");
  }
  jobCard(job) {
    const status = { queued: "等待处理", extracting: "正在提取…", ready: "待核对", error: "提取未完成", duplicate: "已导入" }[job.status];
    return `<article class="pdf-job"><header><strong>${esc(job.file.name)}</strong><span class="tag ${job.status === "error" ? "bad" : "warn"}">${status}</span></header>
      ${job.error ? `<p class="form-error" role="alert">${esc(job.error)}</p>${button("重试", "retry", job.id)}` : ""}
      ${job.status === "duplicate" ? '<p class="muted">此 PDF 已保存在当前工作区，未再次调用模型。</p>' : ""}
      ${job.result ? `<p class="muted">${job.result.pageCount} 页 · ${job.result.orders.length} 笔订单${job.result.attempts.length > 1 ? " · 已完成一次备用模型复核" : ""}</p>
        ${job.result.warnings.map((w) => `<p class="notice">${esc(w)}</p>`).join("")}
        ${job.result.orders.map((order, index) => {
          const issues = job.result.issues.filter((i) => i.orderIndex === index);
          const image = job.result.images.find((i) => i.id === order.items[0]?.imageId);
          const saved = job.saved?.has(index);
          const duplicate = !saved && !job.duplicateOverrides?.has(index) && !job.overwriteDuplicates?.has(index) && (job.duplicates?.has(index) || this.isDuplicateOrder(order));
          return `<div class="pdf-order-card">${image ? `<img src="${esc(image.dataUrl)}" alt="商品预览">` : '<div class="product-placeholder" aria-label="没有商品图片">暂无图片</div>'}
            <div class="pdf-order-main"><strong>${esc(order.externalId || "订单号待补充")}</strong><span>${esc(order.store || "店铺待补充")} · ${esc(order.recipient || "收件人待补充")}</span>
            <small>${esc(order.country || "国家待补充")} · ${order.items.length} 种商品 · ${order.items.reduce((sum, i) => sum+(i.quantity || 0), 0)} 件</small>
            <span>${esc(order.currency || "")} ${esc(order.amount ?? "金额待补充")}</span>
            ${issues.length ? `<span class="validation-label">${issues.length} 项待核对</span>` : '<small>未发现明显冲突，仍需核对原文</small>'}</div>
            ${saved ? '<span class="tag good">已保存</span>' : duplicate ? '<span class="tag bad">未记录 · 重复订单</span>' : button("核对并保存", "review", `${job.id}:${index}`, true)}</div>`;
        }).join("")}${!job.result.orders.length ? '<p class="notice">未找到可保存的订单，请使用手工录入。</p>' : ""}` : ""}</article>`;
  }
  isDuplicateOrder(order) {
    return Boolean(this.duplicateOrders(order).length);
  }
  duplicateOrders(order) {
    const number = normalizePlatformOrderNumber(order?.externalId);
    return number ? (this.ui.data?.orders || []).filter(
      (saved) => normalizePlatformOrderNumber(saved.externalId) === number,
    ) : [];
  }
  overwriteTarget(order) {
    const matches = this.duplicateOrders(order);
    if (matches.length !== 1 || !["待复核", "待选物流"].includes(matches[0].status)) return null;
    return matches[0];
  }
  refresh() { if (this.ui.page === "upload") this.ui.render(); }
  async enhanceResultImages(result, jobId) {
    let failed = false;
    const productImageIds = new Set((result.orders || []).flatMap((order) =>
      (order.items || []).map((item) => item.imageId).filter(Boolean)));
    for (const image of result.images || []) {
      if (!productImageIds.has(image.id)) continue;
      const original = blobFromDataUrl(image.dataUrl);
      if (!original) continue;
      const enhanced = await this.ui.imageEnhancer.get(`${jobId}:${image.id}`, original);
      if (enhanced.enhanced) {
        image.originalDataUrl = image.dataUrl;
        image.dataUrl = await dataUrlFromBlob(enhanced.blob);
        image.enhanced = true;
        image.enhancementMethod = enhanced.method || "unknown";
      } else if (enhanced.failed) {
        image.enhancementMethod = "gpt-image-failed";
        failed = true;
      }
    }
    if (failed) result.warnings = [...new Set([...(result.warnings || []), "部分 PDF 商品图 AI 修复失败，已保留原图，不会自动重复调用。"])];
  }
  async addFiles(files) {
    if (this.busy || this.preparing) throw new Error("正在处理文件，请等待本批完成。");
    if (!this.ui.apiAdmin) throw new Error("请使用站点管理员账号登录后上传 PDF。演练入口不调用付费 API。");
    if (!files.length || files.length > 10) throw new Error("每批请选择 1–10 份 PDF。");
    for (const file of files) {
      if (!/\.pdf$/i.test(file.name) || !["", "application/pdf"].includes(file.type)) throw new Error("只支持 PDF 文件。");
      if (!file.size || file.size > 3 * 1024 * 1024) throw new Error(`${file.name} 不能为空或超过 3 MB。`);
    }
    this.error = "";
    const generation = this.generation;
    this.preparing = true;
    let status;
    try { status = await this.ui.request("/api/bridge?route=pdf-status"); }
    finally { if (generation === this.generation) this.preparing = false; }
    if (generation !== this.generation) return;
    if (!status.configured) throw new Error("GPT 尚未配置，请管理员设置 OPENAI_API_KEY 后重新部署。");
    const jobs = files.map((file) => ({ id: crypto.randomUUID(), file, status: "queued", saved: new Map() }));
    this.jobs.push(...jobs);
    await this.run(jobs);
  }
  async run(jobs) {
    if (this.busy) return;
    this.busy = true;
    const generation = this.generation;
    const duplicateOrderNumbers = new Set(), duplicateJobs = new Set();
    try {
      for (const job of jobs) {
        if (generation !== this.generation) break;
        job.error = "";
        job.status = "extracting";
        this.refresh();
        try {
          const bytes = await job.file.arrayBuffer();
          const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
          if (generation !== this.generation) break;
          job.sha256 = hash;
          // Only mark the entire PDF complete when all its extracted orders were saved.
          const previous = this.ui.data.orders.filter((o) => o.source?.sha256 === hash);
          if (previous.length && previous.length >= previous[0].source.orderCount && !job.confirmedDuplicates && !job.confirmedOverwrites) {
            job.status = "duplicate";
            duplicateJobs.add(job);
            for (const order of previous) if (order.externalId) duplicateOrderNumbers.add(order.externalId);
            continue;
          }
          this.controller = new AbortController();
          const result = await this.ui.request("/api/pdf_extract", { method: "POST", body: job.file,
            headers: { "Content-Type": "application/pdf" }, signal: this.controller.signal });
          if (generation !== this.generation) break;
          await this.enhanceResultImages(result, job.id);
          if (generation !== this.generation) break;
          job.result = result;
          job.duplicates = new Set();
          job.duplicateOverrides = new Set();
          job.overwriteDuplicates = new Set();
          result.orders.forEach((order, index) => {
            if (!this.isDuplicateOrder(order)) return;
            if (job.confirmedDuplicates) job.duplicateOverrides.add(index);
            else if (job.confirmedOverwrites) job.overwriteDuplicates.add(index);
            else {
              job.duplicates.add(index);
              duplicateJobs.add(job);
              if (order.externalId) duplicateOrderNumbers.add(order.externalId);
            }
          });
          job.status = "ready";
        } catch (error) {
          if (generation !== this.generation) break;
          job.status = "error";
          job.error = error.message;
        } finally { this.refresh(); }
      }
    } finally {
      if (generation === this.generation) {
        this.busy = false;
        this.controller = null;
        this.refresh();
        const chooseDuplicates = async (choice) => {
          const retry = [];
          for (const job of duplicateJobs) {
            job.confirmedDuplicates = choice === "create";
            job.confirmedOverwrites = choice === "overwrite";
            job.duplicateOverrides ||= new Set();
            job.overwriteDuplicates ||= new Set();
            for (const index of job.duplicates || []) {
              if (choice === "create") { job.duplicateOverrides.add(index); job.overwriteDuplicates.delete(index); }
              else { job.overwriteDuplicates.add(index); job.duplicateOverrides.delete(index); }
            }
            if (job.status === "duplicate" && !job.result) retry.push(job);
          }
          this.refresh();
          if (retry.length) await this.run(retry);
        };
        if (duplicateOrderNumbers.size) this.ui.confirmDuplicateOrders(
          [...duplicateOrderNumbers],
          () => chooseDuplicates("create"),
          () => chooseDuplicates("overwrite"),
        );
      }
    }
  }
  async review(id) {
    if (this.reviewing) return;
    this.reviewing = true;
    const generation = this.generation;
    try {
      const [jobId, indexText] = id.split(":"), index = Number(indexText);
      const job = this.jobs.find((j) => j.id === jobId);
      if (!job?.result?.orders[index] || job.saved.has(index)) return;
      const order = job.result.orders[index];
      if (this.isDuplicateOrder(order) && !job.duplicateOverrides?.has(index) && !job.overwriteDuplicates?.has(index)) {
        (job.duplicates ||= new Set()).add(index);
        this.refresh();
        this.ui.confirmDuplicateOrders(
          [order.externalId],
          async () => {
            (job.duplicateOverrides ||= new Set()).add(index);
            this.refresh();
            await this.review(id);
          },
          async () => {
            (job.overwriteDuplicates ||= new Set()).add(index);
            this.refresh();
            await this.review(id);
          },
        );
        return;
      }
      const overwriteTarget = job.overwriteDuplicates?.has(index) ? this.overwriteTarget(order) : null;
      if (job.overwriteDuplicates?.has(index) && !overwriteTarget)
        throw new Error("已有订单已进入仓库、已完成或存在多笔同号记录，不能覆盖。");
      if (!job.fileId) {
        job.fileId = "PDF-" + crypto.randomUUID();
        try { await this.ui.fileDb("put", { id: job.fileId, blob: job.file, name: job.file.name }); }
        catch (error) { job.fileId = null; throw error; }
        if (generation !== this.generation) return;
      }
      job.imageFiles ||= {};
      job.originalImageFiles ||= {};
      for (const image of job.result.images) {
        if (job.imageFiles[image.id]) continue;
        const displayBlob = blobFromDataUrl(image.dataUrl);
        if (!displayBlob) continue;
        if (image.originalDataUrl) {
          const originalBlob = blobFromDataUrl(image.originalDataUrl);
          const originalId = "ORIG-" + crypto.randomUUID();
          await this.ui.fileDb("put", { id: originalId, blob: originalBlob, name: `${image.id}-original.${originalBlob.type === "image/png" ? "png" : "jpg"}` });
          job.originalImageFiles[image.id] = originalId;
        }
        const fileId = "IMG-" + crypto.randomUUID();
        await this.ui.fileDb("put", { id: fileId, blob: displayBlob, name: `${image.id}.${displayBlob.type === "image/png" ? "png" : "jpg"}` });
        if (generation !== this.generation) return;
        job.imageFiles[image.id] = fileId;
      }
      const source = { name: job.file.name, fileId: job.fileId, sha256: job.result.sha256,
        pageCount: job.result.pageCount, orderCount: job.result.orders.length, extractedAt: new Date().toISOString(),
        attempts: job.result.attempts, text: job.result.sourceText,
        issues: job.result.issues.filter((i) => i.orderIndex === index), warnings: job.result.warnings,
        imageChoices: job.result.images.map((i) => ({ id: i.id, page: i.page, fileId: job.imageFiles[i.id],
          originalFileId: job.originalImageFiles[i.id] || "", imageEnhancement: i.enhancementMethod || "" })).filter((i) => i.fileId) };
      const enhancementMethods = Object.fromEntries(job.result.images.map((image) => [image.id, image.enhancementMethod || ""]));
      const draft = draftFromExtraction(job.result.orders[index], source, job.imageFiles, this.ui.data.skus, job.originalImageFiles, enhancementMethods);
      if (job.duplicateOverrides?.has(index)) draft.allowDuplicateOrderNumber = true;
      if (generation !== this.generation) return;
      this.ui.orderForm(overwriteTarget?.id || null, draft, (savedId) => { job.saved.set(index, savedId); }, overwriteTarget ? { overwrite: true } : {});
    } finally { if (generation === this.generation) this.reviewing = false; }
  }
  forgetOrder(order, unusedFileIds) {
    const removed = new Set(unusedFileIds);
    this.jobs = this.jobs.filter((job) => !(job.status === "duplicate" && job.sha256 === order.source?.sha256));
    for (const job of this.jobs) {
      for (const [index, savedId] of job.saved) if (savedId === order.id) job.saved.delete(index);
      for (const index of job.duplicates || [])
        if (normalizePlatformOrderNumber(job.result?.orders[index]?.externalId) === normalizePlatformOrderNumber(order.externalId))
          job.duplicates.delete(index);
      if (removed.has(job.fileId)) delete job.fileId;
      for (const [imageId, fileId] of Object.entries(job.imageFiles || {}))
        if (removed.has(fileId)) delete job.imageFiles[imageId];
      for (const [imageId, fileId] of Object.entries(job.originalImageFiles || {}))
        if (removed.has(fileId)) delete job.originalImageFiles[imageId];
    }
  }
  async action(action, id) {
    if (action === "manual") this.ui.orderForm();
    if (action === "review") await this.review(id);
    if (action === "retry") {
      const job = this.jobs.find((j) => j.id === id);
      if (job && !this.busy) await this.run([job]);
    }
  }
}
