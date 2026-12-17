const text = (value) => String(value ?? "").trim().toLowerCase();

const withoutPlatformPrefix = (value) =>
  String(value ?? "")
    .trim()
    .replace(/^[a-z][a-z0-9]*[-_:：/]+\s*/i, "");

export function matchesWorkspaceSearch(row, query) {
  const term = text(query);
  if (!term) return true;

  const values = [
    ...Object.values(row),
    ...(row.items || []).flatMap((item) => Object.values(item)),
    withoutPlatformPrefix(row.number),
    withoutPlatformPrefix(row.businessNumber),
  ];
  return values.some((value) => text(value).includes(term));
}

export function orderAddress(order) {
  return [order.address, order.address2, order.district, order.city, order.state, order.postal,
    order.countryName || order.country].filter(Boolean).join(", ");
}

// Accept a multi-line address pasted from a shop, including optional commas and # prefixes.
export function matchesShipmentSearch(order, shipment, query) {
  const normalize = (value) => text(value).normalize("NFKC").replace(/[#，,\s]+/g, "");
  const term = normalize(query);
  if (!term) return true;
  return [order.number, order.externalId, order.buyerName, order.recipient, orderAddress(order),
    order.country, order.store, shipment?.live?.corpBillid, shipment?.tracking,
    shipment?.carrierSync?.lastMile, shipment?.live?.fourpxTracking, shipment?.provider,
    shipment?.carrierSync?.carrier, shipment?.channel].some((field) => normalize(field).includes(term));
}
