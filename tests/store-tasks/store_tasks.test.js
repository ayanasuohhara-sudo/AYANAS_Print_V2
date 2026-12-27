'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const base = path.join(__dirname, '../../customize/store-tasks');
const E = require(path.join(base, 'store_tasks_engine'));
const API = require(path.join(base, 'store_tasks_api'));
const defaultConfig = require(path.join(base, 'store_tasks_config'));
const schema = require(path.join(base, 'schema.json'));
const { createMock, order } = require('./mock_kintone');

function setup() {
  const mock = createMock({ schema });
  const config = JSON.parse(JSON.stringify(defaultConfig));
  config.ENABLED = true;
  Object.assign(config.APPS, mock.apps);
  const state = { now: new Date('2026-12-27T01:00:00Z'), user: { code: 'admin', name: '管理者' }, host: 'localhost' };
  mock.seed('customer', { personal_customer_id: 'P001', customer_name: 'テスト顧客A', phone: '000-0000-0001', mobile_phone: '', line_permission: '未設定' });
  mock.seed('customer', { personal_customer_id: 'P002', customer_name: 'テスト顧客B', phone: '', mobile_phone: '', line_permission: '不同意' });
  mock.seed('settings', {
    st_setting_key: 'A550',
    st_settings_json: JSON.stringify(Object.assign({}, E.DEFAULT_SETTINGS, { admins: ['admin'], staff: ['staff1', 'staff2'] })),
    st_initialized: '未実施'
  });
  const make = () => API.createService({
    config, engine: E, request: mock.request, now: () => new Date(state.now),
    getUser: () => state.user, host: state.host, retryDelay: 0
  });
  const service = make();
  const addOrder = (data) => mock.seed('order', order(data));
  const tasks = () => mock.rows('tasks');
  const history = () => mock.rows('history');
  const task = (orderId) => tasks().filter((t) => E.text(t, 'st_order_id') === String(orderId || 1) && E.text(t, 'st_task_type') === E.TYPE.ready).slice(-1)[0];
  const init = async () => {
    const p = await service.previewInitial();
    return service.executeInitial(p.orderIds);
  };
  const ready = async (data) => {
    await init();
    const o = addOrder(data);
    await service.sync();
    return o;
  };
  const contact = (t, result, svc) => {
    const current = mock.find('tasks', E.idOf(t));
    return (svc || service).recordContact(E.idOf(current), E.revOf(current), result);
  };
  const setSettings = async (patch) => {
    const s = await service.loadSettings();
    return service.saveSettings(Object.assign({}, s.settings, patch), E.revOf(s.rec));
  };
  return { mock, config, state, service, make, addOrder, tasks, history, task, init, ready, contact, setSettings };
}

const v = E.text;

test('初期移行は事前確認では書き込まず、既存品を要確認として一度だけ登録する', async () => {
  const x = setup();
  x.addOrder();
  x.addOrder({ delivery_status: '納品済' });
  x.addOrder({ aggregation_status: '取消' });
  x.addOrder({ customer_code: 'A336' });
  const skipped = await x.service.sync();
  assert.equal(skipped.skipped, true);
  const p = await x.service.previewInitial();
  assert.equal(p.ready, 1);
  assert.equal(p.create, 1);
  assert.equal(x.mock.calls.filter((c) => c.method !== 'GET').length, 0);
  await x.service.executeInitial(p.orderIds);
  assert.equal(x.tasks().length, 1);
  assert.equal(v(x.task(), 'st_origin'), '初期移行・要確認');
  assert.equal(E.isTodayTask(x.task(), '2026-12-27'), false);
  await assert.rejects(x.service.executeInitial(p.orderIds), /完了/);
  await x.service.sync();
  assert.equal(x.tasks().length, 1);
});

test('初期移行の事前確認後に対象が変わった場合は実行しない', async () => {
  const x = setup();
  x.addOrder();
  const p = await x.service.previewInitial();
  x.addOrder({ manage_no: 'A550-TEST-002' });
  await assert.rejects(x.service.executeInitial(p.orderIds), /対象が変わり/);
  assert.equal(x.tasks().length, 0);
});

test('初期移行の確認と取り消し', async () => {
  const x = setup();
  x.addOrder();
  x.addOrder({ manage_no: 'A550-TEST-002' });
  await x.init();
  let t = x.task(1);
  await assert.rejects(x.contact(t, 'phone'), /初期移行/);
  t = await x.service.decideInitial(E.idOf(t), E.revOf(t), 'contacted');
  assert.equal(v(t, 'st_status'), '対応完了');
  assert.equal(v(t, 'st_attempt_count'), '0');
  let t2 = x.task(2);
  t2 = await x.service.decideInitial(E.idOf(t2), E.revOf(t2), 'needed');
  assert.equal(E.isTodayTask(t2, '2026-12-27'), true);
  t = await x.service.correct(E.idOf(t), E.revOf(t), v(t, 'st_last_operation'));
  assert.equal(v(t, 'st_origin'), '初期移行・要確認');
  assert.equal(v(t, 'st_status'), '未対応');
});

test('T09 T10 店舗で引き渡し可能なA550商品だけを自動生成する', async () => {
  const x = setup();
  await x.init();
  x.addOrder({ location_status: '工場' });
  x.addOrder({ customer_code: 'A336' });
  x.addOrder({ delivery_status: '納品待ち' });
  x.addOrder({ process_status: '問合中', work_status: '問合せ・見積り' });
  x.addOrder({ aggregation_status: '取消' });
  await x.service.sync();
  assert.deepEqual(x.tasks().map((t) => v(t, 'st_order_id')), ['3']);
  x.mock.change('order', 1, { location_status: '店舗' });
  await x.service.sync();
  assert.equal(x.tasks().length, 2);
  const t = x.task(1);
  assert.equal(v(t, 'st_origin'), '通常');
  assert.equal(v(t, 'st_due_date'), '2026-12-28');
  assert.equal(E.isTodayTask(t, '2026-12-27'), true);
});

test('4種類の連絡結果とお客様からの連絡を自動記録する', async () => {
  const x = setup();
  await x.init();
  for (let i = 0; i < 5; i++) x.addOrder({ manage_no: 'A550-TEST-' + i });
  await x.service.sync();
  x.state.user = { code: 'staff1', name: 'スタッフ1' };
  const keys = ['phone', 'absent', 'voicemail', 'line', 'inbound'];
  for (let i = 0; i < keys.length; i++) {
    const t = await x.contact(x.task(i + 1), keys[i]);
    const success = E.RESULTS[keys[i]].success;
    assert.equal(v(t, 'st_status'), success ? '対応完了' : '再対応予定');
    assert.equal(v(t, 'st_attempt_count'), '1');
    assert.equal(x.service.userCode(t, 'st_assignee'), 'staff1');
    const h = x.history().find((h) => v(h, 'st_history_key') === v(t, 'st_last_operation'));
    assert.equal(v(h, 'st_result'), E.RESULTS[keys[i]].label);
    assert.equal(v(h, 'st_performed_at'), '2026-12-27T01:00:00.000Z');
    assert.equal(JSON.parse(v(h, 'st_snapshot')).orderId, String(i + 1));
  }
  assert.equal(x.mock.calls.some((c) => c.method !== 'GET' && [16, 19, 96, 103].includes(Number(c.body.app))), false);
});

test('T04 T05 不在・留守電の再連絡と期限超過の繰り越し', async () => {
  const x = setup();
  await x.ready();
  let t = await x.contact(x.task(), 'absent');
  assert.equal(v(t, 'st_due_date'), '2026-12-28');
  assert.equal(E.isTodayTask(t, '2026-12-27'), false);
  x.state.now = new Date('2026-12-28T01:00:00Z');
  t = await x.contact(t, 'voicemail');
  assert.equal(v(t, 'st_due_date'), '2026-12-31');
  assert.equal(v(t, 'st_attempt_count'), '2');
  x.state.now = new Date('2027-01-02T01:00:00Z');
  await x.service.sync();
  t = x.task();
  assert.equal(E.isOverdue(t, E.today(x.state.now)), true);
  assert.equal(E.isTodayTask(t, E.today(x.state.now)), true);
  assert.equal(v(t, 'st_initial_due'), '2026-12-28');
  assert.equal(v(t, 'st_due_date'), '2026-12-31');
});

test('T11 顧客単位のまとめ連絡は除外した商品と未完了商品を変更しない', async () => {
  const x = setup();
  await x.init();
  x.addOrder();
  x.addOrder({ manage_no: 'A550-TEST-002' });
  x.addOrder({ manage_no: 'A550-TEST-003' });
  x.addOrder({ manage_no: 'A550-TEST-004', location_status: '工場' });
  x.addOrder({ manage_no: 'A550-TEST-005', personal_customer_id: 'P002' });
  await x.service.sync();
  const data = await x.service.load();
  assert.equal(E.groupTasks(data.tasks, '2026-12-27').length, 2);
  const items = [x.task(1), x.task(2)].map((t) => ({ id: E.idOf(t), revision: E.revOf(t) }));
  const res = await x.service.recordBulk(items, 'line');
  assert.equal(res.results.every((r) => r.ok), true);
  assert.deepEqual([1, 2, 3, 5].map((i) => v(x.task(i), 'st_status')), ['対応完了', '対応完了', '未対応', '未対応']);
  assert.equal(x.history().filter((h) => v(h, 'st_operation_id') === res.operationId).length, 2);
  x.mock.change('order', 4, { location_status: '店舗' });
  await x.service.sync();
  assert.equal(v(x.task(4), 'st_status'), '未対応');
});

test('T19 異なる顧客をまたぐまとめ連絡を拒否する', async () => {
  const x = setup();
  await x.init();
  x.addOrder();
  x.addOrder({ personal_customer_id: 'P002' });
  x.addOrder({ personal_customer_id: '' });
  await x.service.sync();
  const item = (i) => ({ id: E.idOf(x.task(i)), revision: E.revOf(x.task(i)) });
  await assert.rejects(x.service.recordBulk([item(1), item(2)], 'phone'), /同じ顧客/);
  await assert.rejects(x.service.recordBulk([item(3)], 'phone'), /同じ顧客/);
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '連絡').length, 0);
});

test('まとめ連絡の一部失敗を商品ごとに返す', async () => {
  const x = setup();
  await x.init();
  x.addOrder(); x.addOrder();
  await x.service.sync();
  const items = [1, 2].map((i) => ({ id: E.idOf(x.task(i)), revision: E.revOf(x.task(i)) }));
  x.mock.change('order', 2, { delivery_status: '納品済' });
  const res = await x.service.recordBulk(items, 'phone');
  assert.deepEqual(res.results.map((r) => r.ok), [true, false]);
  assert.equal(v(x.task(2), 'st_attempt_count'), '0');
});

test('T12 引き渡し条件の喪失・再開と連絡後の訂正連絡', async () => {
  const x = setup();
  await x.ready();
  x.mock.change('order', 1, { process_status: '検品仕上中' });
  await x.service.sync();
  assert.equal(v(x.task(), 'st_status'), '保留');
  await assert.rejects(x.contact(x.task(), 'phone'));
  x.mock.change('order', 1, { process_status: '完了' });
  await x.service.sync();
  assert.equal(v(x.task(), 'st_status'), '未対応');
  await x.contact(x.task(), 'phone');
  x.mock.change('order', 1, { location_status: '工場' });
  await x.service.sync();
  await x.service.sync();
  const corrections = x.tasks().filter((t) => v(t, 'st_task_type') === E.TYPE.correction);
  assert.equal(corrections.length, 1);
  x.mock.change('order', 1, { location_status: '店舗' });
  await x.service.sync();
  assert.equal(v(x.task(), 'st_generation'), '2');
  assert.equal(v(x.task(), 'st_status'), '未対応');
  assert.equal(v(corrections[0], 'st_status'), '取消');
});

test('T13 納品済・受注取消で終了し履歴を保持する', async () => {
  const x = setup();
  await x.init();
  x.addOrder(); x.addOrder();
  await x.service.sync();
  await x.contact(x.task(1), 'absent');
  x.mock.change('order', 1, { delivery_status: '納品済' });
  x.mock.change('order', 2, { aggregation_status: '取消' });
  await x.service.sync();
  assert.equal(v(x.task(1), 'st_status'), '対応完了');
  assert.equal(v(x.task(1), 'st_close_reason'), '納品済');
  assert.equal(v(x.task(2), 'st_status'), '取消');
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '連絡').length, 1);
  await assert.rejects(x.service.correct(E.idOf(x.task(1)), E.revOf(x.task(1)), v(x.task(1), 'st_last_operation')));
});

test('受注削除・店舗変更・顧客変更を検出する', async () => {
  const x = setup();
  await x.init();
  x.addOrder(); x.addOrder(); x.addOrder();
  await x.service.sync();
  x.mock.rows('order').splice(0, 1);
  x.mock.change('order', 2, { customer_code: 'A336' });
  x.mock.change('order', 3, { personal_customer_id: 'P002' });
  await x.service.sync();
  assert.equal(v(x.task(1), 'st_hold_type'), '異常');
  assert.equal(v(x.task(2), 'st_hold_type'), '異常');
  assert.equal(v(x.task(3), 'st_personal_customer_id'), 'P002');
  assert.equal(v(x.task(3), 'st_generation'), '2');
});

test('取り消しと連続訂正は元の履歴を残し連絡回数を正しく戻す', async () => {
  const x = setup();
  await x.ready();
  let t = await x.contact(x.task(), 'phone');
  const first = v(t, 'st_last_operation');
  t = await x.service.correct(E.idOf(t), E.revOf(t), first, 'absent');
  assert.equal(v(t, 'st_status'), '再対応予定');
  assert.equal(v(t, 'st_attempt_count'), '1');
  t = await x.service.correct(E.idOf(t), E.revOf(t), v(t, 'st_last_operation'), 'voicemail');
  assert.equal(v(t, 'st_attempt_count'), '1');
  assert.equal(v(t, 'st_due_date'), '2026-12-28');
  await x.service.addNote(E.idOf(t), '任意の備考');
  t = x.task();
  t = await x.service.correct(E.idOf(t), E.revOf(t), v(t, 'st_last_operation'));
  assert.equal(v(t, 'st_status'), '未対応');
  assert.equal(v(t, 'st_attempt_count'), '0');
  assert.equal(x.history().some((h) => v(h, 'st_history_key') === first), true);
  assert.equal(x.history().filter((h) => ['訂正', '取り消し'].includes(v(h, 'st_action'))).length, 3);
});

test('T16 同時同期・連打・古いリビジョンによる重複を防ぐ', async () => {
  const x = setup();
  await x.init();
  x.addOrder();
  const other = x.make();
  await Promise.all([x.service.sync(), other.sync()]);
  assert.equal(x.tasks().length, 1);
  const t = x.task();
  const id = E.idOf(t), rev = E.revOf(t);
  const results = await Promise.allSettled([
    x.service.recordContact(id, rev, 'phone'),
    other.recordContact(id, rev, 'line')
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '連絡').length, 1);
  await assert.rejects(x.service.recordContact(id, rev, 'phone'), /別の操作/);
});

test('T17 履歴保存の失敗時は完了にせず、再試行で一度だけ保存する', async () => {
  const x = setup();
  await x.ready();
  x.mock.fault((c) => c.method === 'POST' && Number(c.body.app) === 102);
  await assert.rejects(x.contact(x.task(), 'phone'), /保存できませんでした/);
  assert.equal(v(x.task(), 'st_status'), '未対応');
  assert.ok(v(x.task(), 'st_pending_operation'));
  await assert.rejects(x.contact(x.task(), 'phone'), /保存未完了/);
  await x.service.recover(E.idOf(x.task()));
  assert.equal(v(x.task(), 'st_status'), '対応完了');
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '連絡').length, 1);
});

test('T17 履歴保存後の応答喪失と最終更新の失敗から復旧する', async () => {
  const x = setup();
  await x.ready();
  x.mock.fault((c) => c.method === 'POST' && Number(c.body.app) === 102, { when: 'after' });
  x.mock.fault((c) => c.method === 'PUT' && Number(c.body.app) === 101 && c.body.record.st_pending_operation && c.body.record.st_pending_operation.value === '');
  await assert.rejects(x.contact(x.task(), 'absent'), /保存できませんでした/);
  assert.equal(v(x.task(), 'st_attempt_count'), '0');
  await x.service.recover(E.idOf(x.task()));
  assert.equal(v(x.task(), 'st_attempt_count'), '1');
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '連絡').length, 1);
});

test('T17 タスク作成途中の失敗を復旧し重複させない', async () => {
  const x = setup();
  await x.init();
  x.addOrder();
  x.mock.fault((c) => c.method === 'POST' && Number(c.body.app) === 102);
  const r = await x.service.sync();
  assert.equal(r.errors.length, 1);
  await x.service.sync();
  assert.equal(x.tasks().length, 1);
  await x.service.recover(E.idOf(x.task()));
  await x.service.sync();
  assert.equal(x.tasks().length, 1);
  assert.equal(x.history().length, 1);
});

test('T18 営業日・休業日・期限設定を変更でき、既存の期限は維持する', async () => {
  const x = setup();
  await x.ready();
  await x.setSettings({
    dateMode: 'business', closedWeekdays: [0], holidays: ['2026-12-28'],
    readyDueDays: 2, firstRetryDays: 1, repeatRetryDays: 2
  });
  assert.equal(v(x.task(), 'st_due_date'), '2026-12-28');
  x.addOrder();
  await x.service.sync();
  assert.equal(v(x.task(2), 'st_due_date'), '2026-12-30');
  const t = await x.contact(x.task(2), 'absent');
  assert.equal(v(t, 'st_due_date'), '2026-12-29');
  assert.equal(E.today(new Date('2026-12-26T15:00:00Z')), '2026-12-27');
  assert.throws(() => E.validateSettings({ admins: ['a'], dateMode: 'business', closedWeekdays: [0, 1, 2, 3, 4, 5, 6] }));
  assert.throws(() => E.validateSettings({ admins: ['a'], holidays: ['2026-02-30'] }));
  assert.equal(x.history().some((h) => v(h, 'st_action') === '設定変更'), true);
});

test('日付変更と保留は受注の納期を変更しない', async () => {
  const x = setup();
  await x.ready();
  let t = x.task();
  t = await x.service.reschedule(E.idOf(t), E.revOf(t), '2026-12-30', false);
  assert.equal(E.isTodayTask(t, '2026-12-27'), false);
  t = await x.service.reschedule(E.idOf(t), E.revOf(t), '2026-12-29', true);
  assert.equal(v(t, 'st_status'), '保留');
  assert.equal(v(x.mock.find('order', 1), 'deadline'), '2026-12-28');
  x.state.now = new Date('2026-12-29T01:00:00Z');
  await x.service.sync();
  assert.equal(v(x.task(), 'st_status'), '未対応');
});

test('価格・連絡先・状態不一致の警告', async () => {
  const x = setup();
  const o = x.addOrder({ personal_customer_id: 'P002' });
  const row = o.detail_table.value[0].value;
  row.unit_price.value = '';
  row.price_unconfirmed.value = ['価格未定'];
  const w = E.warnings(o, x.mock.find('customer', 2));
  assert.ok(w.includes('価格未定'));
  assert.ok(w.includes('単価空欄'));
  assert.ok(w.some((s) => s.includes('電話番号なし')));
  x.mock.change('order', 1, { location_status: '工場' });
  assert.ok(E.warnings(o, null).some((s) => s.includes('状態不一致')));
  const zero = x.addOrder();
  zero.detail_table.value[0].value.unit_price.value = '0';
  zero.detail_table.value[0].value.amount.value = '0';
  assert.equal(E.warnings(zero, x.mock.find('customer', 1)).includes('単価空欄'), false);
});

test('T19 権限のない操作を拒否する', async () => {
  const x = setup();
  await x.ready();
  const t = await x.contact(x.task(), 'phone');
  x.state.user = { code: 'staff1' };
  await assert.rejects(x.service.correct(E.idOf(t), E.revOf(t), v(t, 'st_last_operation')), /管理者/);
  await assert.rejects(x.service.previewInitial(), /管理者/);
  await assert.rejects(x.setSettings({ readyDueDays: 3 }), /管理者/);
  x.state.user = { code: 'unknown' };
  await assert.rejects(x.service.load(), /権限/);
  await assert.rejects(x.service.sync(), /権限/);
});

test('T22 500件を超えるデータを取得し、取得失敗をエラーとして返す', async () => {
  const x = setup();
  await x.init();
  for (let i = 0; i < 501; i++) x.addOrder({ location_status: '工場' });
  const data = await x.service.load();
  assert.equal(data.orders.length, 501);
  x.mock.fault((c) => c.method === 'GET' && Number(c.body.app) === 16);
  await assert.rejects(x.service.load(), /通信に失敗/);
  x.mock.fault((c) => c.method === 'GET' && Number(c.body.app) === 16);
  await assert.rejects(x.service.sync(), /通信に失敗/);
  assert.equal(x.tasks().length, 0);
});

test('T22 顧客情報の取得失敗を警告として区別する', async () => {
  const x = setup();
  await x.ready();
  x.mock.fault((c) => c.method === 'GET' && Number(c.body.app) === 96);
  const data = await x.service.load();
  assert.match(data.customerError, /顧客情報を取得できません/);
  assert.equal(data.tasks.length, 1);
});

test('既定では無効で、本番ホストへのアクセスと既存アプリへの書き込みを拒否する', async () => {
  assert.equal(defaultConfig.ENABLED, false);
  assert.ok(Object.values(defaultConfig.FEATURES).every((f) => f === false));
  const x = setup();
  x.config.ALLOWED_HOSTS.push('o5nppg7kb4ly.cybozu.com');
  const prod = API.createService({
    config: x.config, engine: E, request: x.mock.request,
    getUser: () => x.state.user, host: 'o5nppg7kb4ly.cybozu.com'
  });
  await assert.rejects(prod.load(), /この環境/);
  x.config.APPS.tasks = 16;
  await assert.rejects(x.service.load(), /重複/);
  assert.equal(x.mock.calls.length, 0);
});

test('保留機能は独立しており実行できない', async () => {
  const d = require(path.join(base, 'deferred/deferred_features.js'));
  for (const k of ['detectEstimates', 'confirmEstimates', 'updateOrderPrices', 'runScheduledJob']) {
    await assert.rejects(d[k](), /保留中/);
  }
  for (const f of fs.readdirSync(base).filter((f) => f.endsWith('.js'))) {
    const s = fs.readFileSync(path.join(base, f), 'utf8');
    assert.equal(/require\(['"].*deferred/.test(s), false, f);
  }
});
