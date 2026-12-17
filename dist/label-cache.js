// Session-only cache. A changed shipment fingerprint always needs a fresh label.
export class LabelCache {
  constructor({ ttl = 60_000, limit = 4, clock = Date.now } = {}) {
    Object.assign(this, { ttl, limit, clock });
    this.entries = new Map();
  }
  async get(key, fetchFile) {
    const existing = this.entries.get(key);
    if (existing && existing.expires > this.clock()) return existing.promise;
    this.entries.delete(key);
    const entry = { expires: this.clock() + this.ttl };
    entry.promise = Promise.resolve().then(fetchFile).then((file) => {
      entry.expires = this.clock() + this.ttl;
      return file;
    }).catch((error) => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
      throw error;
    });
    this.entries.set(key, entry);
    while (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value);
    return entry.promise;
  }
  clear() { this.entries.clear(); }
}
