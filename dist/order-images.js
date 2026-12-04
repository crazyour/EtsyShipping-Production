export const MAX_ORDER_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_STORED_ORDER_IMAGE_BYTES = Math.floor(2.5 * 1024 * 1024);
export const ORDER_IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);

export function validateOrderImage(file) {
  if (!file || !Number.isFinite(file.size) || file.size <= 0)
    throw new Error("请选择有效的商品图片。");
  if (!ORDER_IMAGE_TYPES.has(file.type))
    throw new Error("商品图片仅支持 PNG 或 JPG 格式。");
  if (file.size > MAX_ORDER_IMAGE_BYTES)
    throw new Error("单张商品图片不能超过 5 MB。");
  return file;
}

const canvasBlob = (canvas, type, quality) => new Promise((resolve, reject) =>
  canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("图片优化失败，请换一张图片后重试。")), type, quality));

async function decodeImage(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch { /* Fall back to an HTML image for browser-specific decoders. */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("图片无法读取，请确认文件没有损坏。"));
      element.src = url;
    });
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, close: () => {} };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function prepareOrderImage(file) {
  validateOrderImage(file);
  if (file.size <= MAX_STORED_ORDER_IMAGE_BYTES) return file;
  let decoded;
  try {
    decoded = await decodeImage(file);
    if (!decoded.width || !decoded.height) throw new Error("图片尺寸无效，请换一张图片后重试。");
    let scale = Math.min(0.92, Math.sqrt(MAX_STORED_ORDER_IMAGE_BYTES / file.size) * 0.92);
    let quality = file.type === "image/jpeg" ? 0.9 : undefined;
    for (let attempt = 0; attempt < 8; attempt++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(decoded.width * scale));
      canvas.height = Math.max(1, Math.round(decoded.height * scale));
      const context = canvas.getContext("2d", { alpha: file.type === "image/png" });
      if (!context) throw new Error("浏览器无法优化图片，请换用较小图片。");
      context.drawImage(decoded.source, 0, 0, canvas.width, canvas.height);
      const blob = await canvasBlob(canvas, file.type, quality);
      if (blob.size <= MAX_STORED_ORDER_IMAGE_BYTES)
        return new File([blob], file.name, { type: file.type, lastModified: file.lastModified });
      const ratio = Math.sqrt(MAX_STORED_ORDER_IMAGE_BYTES / blob.size) * 0.9;
      scale *= Math.max(0.55, Math.min(0.85, ratio));
      if (quality !== undefined) quality = Math.max(0.68, quality - 0.06);
    }
    throw new Error("图片优化后仍然过大，请降低图片分辨率后重试。");
  } catch (error) {
    if (/图片/.test(error.message)) throw error;
    throw new Error("图片优化失败，请换一张图片后重试。");
  } finally {
    decoded?.close();
  }
}
