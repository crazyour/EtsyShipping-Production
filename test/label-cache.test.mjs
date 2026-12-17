import test from 'node:test';
import assert from 'node:assert/strict';
import { LabelCache } from '../dist/label-cache.js';

test('面单合并并发获取，短时复用文件，过期和换号后重新获取', async () => {
  let now = 0, calls = 0;
  const cache = new LabelCache({ clock: () => now, ttl: 60, limit: 2 });
  const get = () => { calls++; return new Blob(['label']); };
  const [a, b] = await Promise.all([cache.get('order-track1', get), cache.get('order-track1', get)]);
  assert.equal(a, b);
  assert.equal(calls, 1);
  assert.equal(await cache.get('order-track1', get), a);
  await cache.get('order-track2', get);
  assert.equal(calls, 2);
  now = 61;
  await cache.get('order-track1', get);
  assert.equal(calls, 3);
  cache.clear();
  await cache.get('order-track1', get);
  assert.equal(calls, 4);
});
test('面单失败可以立即重试，缓存只保留限定数量', async () => {
  const cache = new LabelCache({ limit: 2 });
  await assert.rejects(cache.get('a', () => { throw new Error('carrier'); }), /carrier/);
  assert.equal(await cache.get('a', () => 'ok'), 'ok');
  await cache.get('b', () => 'b');
  await cache.get('c', () => 'c');
  assert.equal(cache.entries.size, 2);
  assert.equal(await cache.get('a', () => 'new'), 'new');
});

test('打印文件复用校验当前单号，取消和退出后不能再取缓存', async () => {
  const { WorkspaceUI } = await import('../dist/workspace.js');
  const shipment = { id: 'SHP', live: { corpBillid: 'BILL' }, tracking: 'TRACK1' };
  let calls = 0;
  const ui = { active: true, data: { shipments: [shipment] },
    async downloadOfficialLabel() { calls++; return new Blob(['label']); } };
  const fetchFile = () => WorkspaceUI.prototype.fetchOfficialLabel.call(ui, 'SHP');
  await fetchFile(); await fetchFile();
  assert.equal(calls, 1);
  shipment.tracking = 'TRACK2';
  await fetchFile();
  assert.equal(calls, 2);
  shipment.status = '已取消';
  await assert.rejects(fetchFile(), /取消/);
  delete shipment.status;
  ui.active = false;
  await assert.rejects(fetchFile(), /登录/);
  assert.equal(calls, 2);
});
