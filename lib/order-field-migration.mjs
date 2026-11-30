// One-time maintenance for legacy order fields. Never infer unlabeled names or sizes.
const CUSTOM_LABELS = 'personalization|personalisation|customization|customisation|custom text|engraving text|engraving|engrave|name|定制内容|个性化要求|个性化|定制|刻字内容|刻字|姓名';
const SPEC_LABELS = 'size|dimensions|length|width|height|diameter|color|colour|material|style|finish|pattern|规格|尺寸|长度|宽度|高度|直径|颜色|材质|款式';
const customSignal = /personaliz|personalis|customiz|customis|engravi|engrave|定制|个性化|刻字|姓名|\bname\s*[:：]/i;
const specSignal = /(?:size|dimensions|color|colour|material|length|width)\s*[:：]|尺寸|规格|\d[\d.]*\s*(?:cm|mm|inch|inches|厘米|毫米)/i;
const customLabel = new RegExp(`^(?:${CUSTOM_LABELS})$`, 'i');

export function splitLegacyVariation(value) {
  if (typeof value !== 'string') throw new Error('Invalid legacy specification type');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(${CUSTOM_LABELS}|${SPEC_LABELS})\\s*[:：]`, 'giu');
  const markers = [...value.matchAll(pattern)];
  if (!markers.some(match => customLabel.test(match[1]))) {
    return { variation: value, customization: '', unresolved: customSignal.test(value), split: false };
  }
  const specifications = [], customization = [];
  if (markers[0].index > 0) specifications.push(value.slice(0, markers[0].index));
  markers.forEach((match, index) => {
    const text = value.slice(match.index, markers[index + 1]?.index ?? value.length);
    (customLabel.test(match[1]) ? customization : specifications).push(text);
  });
  // Only remove separators between labeled attributes; keep the content and units.
  const join = parts => parts.map(text => text.trim().replace(/\s+[/|;]\s*$/, '').trim()).filter(Boolean).join('\n');
  return { variation: join(specifications), customization: join(customization), unresolved: false, split: true };
}

export function planOrderFieldMigration(original) {
  const data = structuredClone(original);
  const report = { orders: data.orders.length, items: 0, changedOrders: 0, changedItems: 0,
    splitItems: 0, unresolvedItems: 0, emptySpecificationsWithSourceHints: 0 };
  for (const order of data.orders) {
    const beforeOrder = JSON.stringify(order);
    const items = order.items?.length ? order.items : [order];
    for (const item of items) {
      report.items++;
      const before = JSON.stringify(item);
      if (item.variation != null && typeof item.variation !== 'string') throw new Error('Invalid specification field');
      if (item.customization != null && typeof item.customization !== 'string') throw new Error('Invalid customization field');
      item.variation ??= '';
      item.customization ??= '';
      if (!item.customization.trim()) {
        const split = splitLegacyVariation(item.variation);
        if (split.unresolved) report.unresolvedItems++;
        else if (split.split) {
          item.variation = split.variation;
          item.customization = split.customization;
          report.splitItems++;
        }
      } else if (customSignal.test(item.variation)) {
        // Existing customer edits take priority; a conflict requires a separate review.
        report.unresolvedItems++;
      }
      if (!item.variation.trim() && !item.customization.trim() && specSignal.test(order.source?.text || '')) {
        report.emptySpecificationsWithSourceHints++;
      }
      if (JSON.stringify(item) !== before) report.changedItems++;
    }
    order.customization ??= '';
    if (JSON.stringify(order) !== beforeOrder) report.changedOrders++;
  }
  return { data, report };
}

export const ORDER_FIELD_MIGRATION_SCRIPT = `-- order-fields-migration-v1
local current=redis.call('GET',KEYS[1])
local revision=redis.call('GET',KEYS[2]) or '0'
if current~=ARGV[1] or revision~=ARGV[2] then return 'conflict' end
if redis.call('EXISTS',KEYS[3])~=0 then return 'backup-exists' end
redis.call('SET',KEYS[3],current)
redis.call('SET',KEYS[1],ARGV[3])
redis.call('SET',KEYS[2],ARGV[4])
return 'saved'`;
