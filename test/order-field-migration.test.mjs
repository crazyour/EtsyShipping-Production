import test from 'node:test';
import assert from 'node:assert/strict';
import { splitLegacyVariation, planOrderFieldMigration } from '../lib/order-field-migration.mjs';
import { seedWorkspace } from '../dist/workspace-store.js';

test('legacy labels separate product attributes from personalization without guessing free text', () => {
  assert.deepEqual(splitLegacyVariation('Size: 20 x 8 cm / Personalization: Engrave <Sam>\nLine 2'), {
    variation: 'Size: 20 x 8 cm', customization: 'Personalization: Engrave <Sam>\nLine 2', unresolved: false, split: true,
  });
  assert.deepEqual(splitLegacyVariation('Personalization: Alice; Color: Gold\nSize: 10 cm'), {
    variation: 'Color: Gold\nSize: 10 cm', customization: 'Personalization: Alice;', unresolved: false, split: true,
  });
  const chinese = splitLegacyVariation('尺寸：20厘米 / 刻字：小明\n生日快乐');
  assert.equal(chinese.variation, '尺寸：20厘米'); assert.equal(chinese.customization, '刻字：小明\n生日快乐');
  assert.equal(splitLegacyVariation('Gold / 10 cm').variation, 'Gold / 10 cm');
  assert.equal(splitLegacyVariation('Gold / 10 cm').unresolved, false);
  assert.equal(splitLegacyVariation('10 cm / Engraving requested').unresolved, true);
});

test('migration preserves every unrelated field, handles missing values, and is idempotent', () => {
  const original = seedWorkspace();
  original.orders[0].variation = 'Size: 20 cm / Personalization: <Sam>\n2026';
  delete original.orders[0].customization;
  original.orders[1].items = [{ title: 'First', quantity: original.orders[1].quantity,
    variation: 'Size: 8 inch', imageFileId: 'PHOTO-1', sku: 'SKU-1' }];
  original.orders[2].variation = null;
  original.orders[3].customization = 'Already reviewed';
  const before = structuredClone(original);
  const { data, report } = planOrderFieldMigration(original);
  assert.deepEqual(original, before, 'preview must not mutate the original snapshot');
  assert.equal(report.splitItems, 1); assert.equal(report.unresolvedItems, 0);
  assert.equal(data.orders[0].customization, 'Personalization: <Sam>\n2026');
  assert.equal(data.orders[1].items[0].customization, '');
  assert.equal(data.orders[2].variation, '');
  assert.equal(data.orders[3].customization, 'Already reviewed');
  const restored = structuredClone(data);
  for (const [index, order] of restored.orders.entries()) {
    for (const key of ['variation', 'customization']) {
      if (Object.hasOwn(before.orders[index], key)) order[key] = before.orders[index][key];
      else delete order[key];
    }
    if (order.items) order.items = before.orders[index].items;
  }
  assert.deepEqual(restored, before, 'status, amounts, dates, files and all other data stay identical');
  assert.equal(planOrderFieldMigration(data).report.changedOrders, 0);
});

test('ambiguous customization or missing attributes with PDF hints require review', () => {
  const data = seedWorkspace();
  data.orders[0].variation = 'Size: 10 cm / Personalization: Old';
  data.orders[0].customization = 'Already confirmed new text';
  data.orders[1].variation = '';
  data.orders[1].source = { text: 'Size: 25 cm' };
  const { data: next, report } = planOrderFieldMigration(data);
  assert.equal(report.unresolvedItems, 1);
  assert.equal(report.emptySpecificationsWithSourceHints, 1);
  assert.equal(next.orders[0].variation, data.orders[0].variation);
  assert.equal(next.orders[0].customization, data.orders[0].customization);
  assert.equal(next.orders[1].variation, '');
});
