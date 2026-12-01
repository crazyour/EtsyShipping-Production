// Keep originals in file storage; cache at most 16 enhanced previews per login.
export class ImageEnhancer {
  constructor(request) {
    this.request = request;
    this.cache = new Map();
    this.controllers = new Set();
    this.generation = 0;
  }
  get(id, blob) {
    if (this.cache.has(id)) return this.cache.get(id);
    const pending = this.process(blob, this.generation).catch(() => {
      if (this.cache.get(id) === pending) this.cache.delete(id);
      return { blob, enhanced: false, failed: true };
    });
    this.cache.set(id, pending);
    while (this.cache.size > 16) this.cache.delete(this.cache.keys().next().value);
    return pending;
  }
  async process(blob, generation) {
    const bitmap = await createImageBitmap(blob);
    const { width, height } = bitmap;
    bitmap.close();
    if (generation !== this.generation) return { blob, enhanced: false };
    if (Math.min(width, height) < 16 || Math.max(width, height) >= 300)
      return { blob, enhanced: false };
    const controller = new AbortController();
    this.controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const result = await this.request("/api/image_enhance", { method: "POST", body: blob,
        headers: { "Content-Type": blob.type }, signal: controller.signal });
      if (!result.enhanced) return { blob, enhanced: false };
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(result.dataUrl)) throw new Error("Invalid enhanced image");
      const binary = Uint8Array.from(atob(result.dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
      const enhanced = new Blob([binary], { type: "image/png" });
      const check = await createImageBitmap(enhanced);
      const valid = [4, 8].some((scale) => check.width === width * scale && check.height === height * scale);
      check.close();
      if (!valid) throw new Error("Invalid enhanced image dimensions");
      return { blob: enhanced, enhanced: true };
    } finally {
      clearTimeout(timeout);
      this.controllers.delete(controller);
    }
  }
  clear() {
    this.generation++;
    this.controllers.forEach((controller) => controller.abort());
    this.controllers.clear();
    this.cache.clear();
  }
}
