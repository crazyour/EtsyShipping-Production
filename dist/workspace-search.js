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
