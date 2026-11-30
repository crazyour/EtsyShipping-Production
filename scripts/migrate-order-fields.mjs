import { randomUUID } from 'node:crypto';
import { redis } from '../lib/admin-config.mjs';
import { workspacePrefix } from '../lib/shared-workspace.mjs';
import { WorkspaceStore } from '../dist/workspace-store.js';
import { planOrderFieldMigration, ORDER_FIELD_MIGRATION_SCRIPT } from '../lib/order-field-migration.mjs';

const mode = process.argv[2];
if (!['--preview', '--apply'].includes(mode)) throw Error('Use --preview or --apply');
if (process.env.VERCEL_ENV !== 'production') throw Error('Explicit production environment required');
const prefix = workspacePrefix();
const raw = await redis(['GET', `${prefix}:data`]);
if (!raw) throw Error('Existing workspace required');
const original = JSON.parse(raw);
WorkspaceStore.prototype.validate(original);
const { data, report } = planOrderFieldMigration(original);
// Diagnostics contain only aggregate counts, never order contents, sources or credentials.
console.log('ORDER_FIELD_MIGRATION ' + JSON.stringify({ mode, revision: original.revision, ...report }));
if (mode === '--apply' && (report.unresolvedItems || report.emptySpecificationsWithSourceHints)) {
  throw Error('Ambiguous records require review; no data was changed');
}
if (mode === '--apply' && report.changedOrders) {
  const migrationId = `order-fields-v1-${randomUUID()}`;
  const backupKey = `${prefix}:backup:${migrationId}`;
  const at = new Date().toISOString();
  data.revision++;
  data.audit.unshift({ id: `LOG-${randomUUID()}`, at, actor: 'admin', action: '拆分历史规格与定制内容',
    target: '共享工作区', detail: `${report.changedOrders} 笔订单 / ${report.changedItems} 件商品；备份 ${migrationId}` });
  data.fieldMigrations = [...(data.fieldMigrations || []), { id: migrationId, at, backupKey, previousRevision: original.revision, report }];
  WorkspaceStore.prototype.validate(data);
  const next = JSON.stringify(data);
  if (Buffer.byteLength(next) > 2 * 1024 * 1024) throw Error('Workspace capacity exceeded; no data was changed');
  const result = await redis(['EVAL', ORDER_FIELD_MIGRATION_SCRIPT, 3, `${prefix}:data`, `${prefix}:revision`, backupKey,
    raw, String(original.revision), next, String(data.revision)]);
  if (result !== 'saved') throw Error('Workspace changed concurrently or backup already exists; retry preview');
  const [saved, backup] = await Promise.all([redis(['GET', `${prefix}:data`]), redis(['GET', backupKey])]);
  const current = JSON.parse(saved);
  if (backup !== raw || current.fieldMigrations?.at(-1)?.id !== migrationId) throw Error('Migration verification failed');
  const fields = order => [order.variation, order.customization, order.items?.map(item=>[item.title, item.variation, item.customization])];
  for (const order of data.orders) {
    const actual = current.orders.find(row=>row.id===order.id);
    if (!actual || JSON.stringify(fields(actual)) !== JSON.stringify(fields(order))) throw Error('Saved fields changed; review required');
  }
  const remaining = planOrderFieldMigration(current).report;
  if (remaining.changedOrders || remaining.unresolvedItems) throw Error('Migration requires further review');
  console.log('ORDER_FIELD_MIGRATION_SAVED ' + JSON.stringify({ migrationId, revision: data.revision, verified: true, remainingChanges: remaining.changedOrders, ...report }));
}
