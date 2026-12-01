export const MAX_ORDER_IMAGE_BYTES = 3 * 1024 * 1024;
export const ORDER_IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);

export function validateOrderImage(file) {
  if (!file || !Number.isFinite(file.size) || file.size <= 0)
    throw new Error("请选择有效的商品图片。");
  if (!ORDER_IMAGE_TYPES.has(file.type))
    throw new Error("商品图片仅支持 PNG 或 JPG 格式。");
  if (file.size > MAX_ORDER_IMAGE_BYTES)
    throw new Error("单张商品图片不能超过 3 MB。");
  return file;
}
