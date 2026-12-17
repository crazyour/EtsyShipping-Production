import { seedWorkspace, WorkspaceStore, catalogs, uid } from "./workspace-store.js";

export const sharedMethods = ["saveOrder", "saveOrderProfit", "review", "reviewOrders", "createShipment", "cancelShipment",
  "advanceTask", "shipOrder", "recordDispatchFailure", "saveOrderImage", "tracking", "confirmReturn", "saveCatalog", "toggleCatalog", "deleteCraftCategory", "toggleOrderProcessed", "deleteInventory", "deleteOrder", "archiveOrder", "saveSettings", "importPrices", "refreshProxyPrint", "toggleProxyPrintStock", "purgeOrderPdfs"];

export function emptyWorkspace() {
  const data = seedWorkspace();
  for (const key of ["orders", "shipments", "tasks", "returns", "audit"]) data[key] = [];
  data.revision = 0;
  data.importedLegacy = [];
  data.deletedLegacyOrders = [];
  return data;
}
export function memoryStore(data, actor) {
  const memory = { value: JSON.stringify(data), getItem() { return this.value; }, setItem(_key, value) { this.value = value; } };
  return new WorkspaceStore(memory, actor);
}
export function legacyKey(order) {
  // Stable across retries and browser backups; keep this ledger after deleting an order.
  return JSON.stringify([order.id, order.createdAt || "", order.store, order.externalId || ""]);
}
export function platformOrderKey(order) {
  return order.externalId ? JSON.stringify([order.store, order.externalId]) : "";
}
export function legacyOrders(data) {
  return data.orders.filter((o) => !(o.synthetic && /^ORD-00[1-4]$/.test(o.id) && o.notes === "演练样例，请勿用于真实发货"));
}
export function mergeLegacy(store, legacy) {
  store.validate(legacy);
  return store.commit("迁入浏览器订单", "共享工作区", (data) => {
    const ledger = new Set(data.importedLegacy || []);
    const orderIds = new Map(), shipmentIds = new Map();
    let imported = 0, skipped = 0;
    for (const order of legacyOrders(legacy)) {
      const key = legacyKey(order);
      if (ledger.has(key)) { skipped++; continue; }
      ledger.add(key);
      if ((data.deletedLegacyOrders || []).includes(platformOrderKey(order)) ||
          (order.externalId && data.orders.some((o) => o.store === order.store && o.externalId === order.externalId))) { skipped++; continue; }
      const id = data.orders.some((o) => o.id === order.id) ? uid("ORD") : order.id;
      orderIds.set(order.id, id);
      data.orders.push({ ...structuredClone(order), id });
      imported++;
    }
    for (const key of Object.keys(catalogs)) {
      for (const row of legacy[key]) {
        const unique = row.code ? "code" : "name";
        if (!data[key].some((r) => r[unique] === row[unique])) data[key].push({ ...structuredClone(row),
          id: data[key].some((r) => r.id === row.id) ? uid(key.toUpperCase()) : row.id });
      }
    }
    for (const key of ["shipments", "tasks", "returns"]) {
      for (const row of legacy[key].filter((r) => orderIds.has(r.orderId))) {
        const id = data[key].some((r) => r.id === row.id) ? uid(key.toUpperCase()) : row.id;
        if (key === "shipments") shipmentIds.set(row.id, id);
        data[key].push({ ...structuredClone(row), id, orderId: orderIds.get(row.orderId),
          ...(row.shipmentId ? { shipmentId: shipmentIds.get(row.shipmentId) } : {}) });
      }
    }
    data.importedLegacy = [...ledger];
    return { imported, skipped };
  });
}
