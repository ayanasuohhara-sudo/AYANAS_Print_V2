'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helper');
const E = require('../../customize/store-tasks/store_tasks_engine');
const P = require('../../customize/store-tasks/test-env/permissions');
const v = E.text;
const bulk = (c) => c.path === '/k/v1/bulkRequest.json';

function estimateOrder(x, data = {}) {
  return x.addOrder(Object.assign({
    manage_no: 'PERF-1', process_status: '問合中', work_status: '問合せ・見積り',
    detail_table: [{ id: '1', value: {
      item_code: { value: 'X1' }, item_name: { value: '修理' }, qty: { value: '1' },
      unit_price: { value: '' }, amount: { value: '' }, price_unconfirmed: { value: ['価格未定'] }
    } }]
  }, data));
}

test('連絡と履歴を一括保存し、表示済みの受注IDを使って並行取得する', async () => {
  const x = setup();
  const o = await x.ready();
  const t = x.task();
  x.mock.calls.length = 0;
  const saved = await x.service.recordContact(E.idOf(t), E.revOf(t), 'phone', 'op-1', { orderId: E.idOf(o) });
  assert.equal(v(saved, 'st_status'), '対応完了');
  assert.equal(x.mock.calls.filter((c) => c.method !== 'GET').length, 1);
  assert.equal(x.mock.calls.length, 4);
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '連絡').length, 1);
});

test('一括保存に失敗した場合はタスクも履歴も変更せず、再試行できる', async () => {
  const x = setup();
  await x.ready();
  const before = x.history().length;
  x.mock.fault(bulk);
  await assert.rejects(x.contact(x.task(), 'phone'), /保存できませんでした/);
  assert.equal(v(x.task(), 'st_status'), '未対応');
  assert.equal(v(x.task(), 'st_pending_operation'), '');
  assert.equal(x.history().length, before);
  await x.contact(x.task(), 'phone');
  assert.equal(v(x.task(), 'st_attempt_count'), '1');
});

test('一括保存後に応答が失われても、保存済みの連絡を重複させない', async () => {
  const x = setup();
  await x.ready();
  const t = x.task();
  const revision = E.revOf(t);
  x.mock.fault(bulk, { when: 'after' });
  const saved = await x.service.recordContact(E.idOf(t), revision, 'absent', 'op-lost');
  assert.equal(v(saved, 'st_attempt_count'), '1');
  await assert.rejects(x.service.recordContact(E.idOf(t), revision, 'absent', 'op-lost'), /別の操作/);
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '連絡').length, 1);
});

test('同時に連絡を登録しても一括保存は一件だけ成功する', async () => {
  const x = setup();
  await x.ready();
  const t = x.task();
  const other = x.make();
  const r = await Promise.allSettled([
    x.service.recordContact(E.idOf(t), E.revOf(t), 'phone'),
    other.recordContact(E.idOf(t), E.revOf(t), 'line')
  ]);
  assert.equal(r.filter((a) => a.status === 'fulfilled').length, 1);
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '連絡').length, 1);
});

test('以前の分割保存で残ったデータは、一括保存を有効にした後も復旧できる', async () => {
  const x = setup();
  await x.ready();
  x.config.FEATURES.atomicWrites = false;
  x.mock.fault((c) => c.method === 'POST' && Number(c.body.app) === 102);
  await assert.rejects(x.contact(x.task(), 'phone'));
  assert.ok(v(x.task(), 'st_pending_operation'));
  x.config.FEATURES.atomicWrites = true;
  await x.service.recover(E.idOf(x.task()));
  assert.equal(v(x.task(), 'st_status'), '対応完了');
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '連絡').length, 1);
});

test('価格、見積り確定、関連タスクを一括保存し、見積り連絡と次のタスクも同時に保存する', async () => {
  const x = setup();
  await x.init();
  const o = estimateOrder(x);
  await x.service.sync();
  let e = x.mock.rows('estimates')[0];
  const saved = await x.service.updatePrices(v(e, 'st_estimate_key'), E.revOf(e), E.revOf(x.mock.find('order', E.idOf(o))),
    { 1: '2000' }, { order: x.mock.find('order', E.idOf(o)) });
  e = x.mock.rows('estimates')[0];
  assert.equal(v(e, 'st_status'), '確定');
  assert.equal(v(e, 'st_pending_operation'), '');
  assert.ok(saved.viewChange);
  const contact = x.tasks().find((t) => v(t, 'st_task_type') === E.TYPE.estimateContact);
  assert.ok(contact);
  const r = await x.service.recordContact(E.idOf(contact), E.revOf(contact), 'phone', 'est-contact', {
    orderId: E.idOf(o), estimateKey: v(e, 'st_estimate_key')
  });
  assert.equal(r.viewTasks.length, 2);
  assert.equal(x.tasks().filter((t) => v(t, 'st_task_type') === E.TYPE.estimateAnswer && E.isActive(t)).length, 1);
});

test('価格の最終一括保存に失敗した場合は保存未完了として残し、復旧する', async () => {
  const x = setup();
  await x.init();
  const o = estimateOrder(x);
  await x.service.sync();
  const e = x.mock.rows('estimates')[0];
  x.mock.fault((c) => bulk(c) && c.body.requests.some((r) =>
    [r.payload.record, ...(r.payload.records || [])].some((record) => record
      && record.st_action && record.st_action.value === '価格更新完了')));
  await assert.rejects(x.service.updatePrices(v(e, 'st_estimate_key'), E.revOf(e),
    E.revOf(x.mock.find('order', E.idOf(o))), { 1: '2000' }), /再試行/);
  assert.ok(v(x.mock.rows('estimates')[0], 'st_pending_operation'));
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '価格更新完了').length, 0);
  await x.service.recoverEstimate(v(e, 'st_estimate_key'));
  assert.equal(v(x.mock.rows('estimates')[0], 'st_status'), '確定');
  assert.equal(v(x.mock.rows('estimates')[0], 'st_pending_operation'), '');
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '価格更新完了').length, 1);
});

test('500件を超える受注とタスクを表示し、初回表示のデータを同期に再利用する', async () => {
  const x = setup();
  await x.init();
  for (let i = 0; i < 501; i += 1) {
    x.mock.seed('tasks', {
      st_task_key: 'bulk-' + i, st_store_code: 'A550', st_order_id: String(i + 1),
      st_task_type: E.TYPE.ready, st_status: E.STATUS.done, st_close_reason: '納品済',
      st_generation: '1', st_pending_operation: '', st_personal_customer_id: 'P001'
    });
    x.addOrder({ manage_no: 'MANY-' + i, delivery_status: '納品済' });
  }
  const view = await x.service.load();
  assert.equal(view.orders.length, 501);
  assert.equal(view.tasks.length, 501);
  x.mock.calls.length = 0;
  const r = await x.service.sync({ input: view.syncInput });
  assert.deepEqual(r.errors, []);
  assert.equal(x.mock.calls.filter((c) => c.method === 'GET').length, 0);
});

test('初回表示後に機能が停止している設定では同期しない', async () => {
  const x = setup();
  await x.ready();
  await x.setSettings({ enabled: false });
  const view = await x.service.load();
  await assert.rejects(x.service.sync({ input: view.syncInput }), /停止/);
});

test('検証環境の権限設定は、管理者を含めて専用3アプリの削除を禁止する', () => {
  const creator = {
    entity: { type: 'CREATOR', code: null }, includeSubs: false, appEditable: true,
    recordViewable: true, recordAddable: true, recordEditable: true, recordDeletable: true,
    recordImportable: true, recordExportable: true
  };
  for (const key of ['tasks', 'history', 'estimates']) {
    const rights = P.desired(key, [creator]);
    assert.ok(rights.every((r) => r.recordDeletable === false));
    assert.equal(rights[0].appEditable, true);
  }
  const history = P.desired('history', [creator]);
  assert.equal(history[1].recordEditable, false);
  assert.equal(P.desired('16', [creator])[0].recordDeletable, true);
});
