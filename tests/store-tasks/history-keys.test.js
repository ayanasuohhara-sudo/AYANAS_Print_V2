'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const vm = require('vm');
const { setup } = require('./helper');
const base = path.join(__dirname, '../../customize/store-tasks');
const E = require(path.join(base, 'store_tasks_engine'));
const API = require(path.join(base, 'store_tasks_api'));
const v = E.text;

function rows(price = '') {
  return [{ id: '1', value: {
    item_code: { value: 'X1' }, item_name: { value: '修理' }, qty: { value: '1' },
    unit_price: { value: price }, amount: { value: price },
    price_unconfirmed: { value: price === '' ? ['価格未定'] : [] }
  } }];
}
function add(x, data = {}) {
  const n = x.mock.rows('order').length + 1;
  const o = x.addOrder(Object.assign({
    manage_no: 'T-O00' + n, process_status: '問合中', work_status: '問合せ・見積り',
    location_status: '工場', delivery_status: '未納品', detail_table: rows(),
    remark: '導入前に電話で説明済み'
  }, data));
  o.$id.value = String(123456 + n);
  return o;
}
const est = (x, id = 123457) => x.mock.rows('estimates').filter((e) => v(e, 'st_order_id') === String(id)).slice(-1)[0];
const active = (x, id = 1) => x.tasks().filter((t) => v(t, 'st_order_id') === String(id) && E.isActive(t));
const doc = (table, manage, extra = {}) => ({
  [table]: [{ id: '1', value: { manage_no: { value: manage }, ...extra } }]
});
function decide(x, id, decision, note) {
  const e = est(x, id), o = x.mock.find('order', id);
  return x.service.decideInitialEstimate(v(e, 'st_estimate_key'), E.revOf(e), E.revOf(o), decision, note);
}
function price(x, svc = x.service) {
  const e = est(x), o = x.mock.find('order', 123457);
  return svc.updatePrices(v(e, 'st_estimate_key'), E.revOf(e), E.revOf(o), { 1: '2500' });
}
function wrapped(x, fn) {
  return API.createService({
    config: x.config, engine: E, host: 'localhost', now: () => new Date(x.state.now),
    getUser: () => x.state.user, request: (m, p, b) => fn(m, p, b, x.mock.request), retryDelay: 0
  });
}
async function interrupted(applied) {
  const x = setup();
  await x.init();
  add(x);
  await x.service.sync();
  if (!applied) {
    x.mock.fault((c) => c.method === 'PUT' && Number(c.body.app) === 16);
  } else {
    x.mock.fault((c) => c.method === 'POST' && Number(c.body.app) === 102
      && c.body.record.st_action.value === '価格更新完了');
  }
  await assert.rejects(price(x));
  assert.ok(v(est(x), 'st_pending_operation'));
  return x;
}
const recover = (x, admin) => x.service.recoverEstimate(v(est(x), 'st_estimate_key'), admin);
const orderWrites = (x) => x.mock.calls.filter((c) => c.method === 'PUT' && Number(c.body.app) === 16).length;

const short = (key) => Array.from(key).length <= 64 ? key
  : 'hk:' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 61);
const actions = (x, action) => x.history().filter((h) => v(h, 'st_action') === action);
function checkLengths(x) {
  for (const h of x.history()) assert.ok(Array.from(v(h, 'st_history_key')).length <= 64);
}

test('受注IDが大きくても価格登録と復旧で履歴を重複させない', async () => {
  const x = await interrupted(true);
  const pending = JSON.parse(v(est(x), 'st_pending_data'));
  assert.equal(actions(x, '価格更新開始').length, 1);
  assert.equal(v(actions(x, '価格更新開始')[0], 'st_history_key'), short(pending.history.st_history_key));
  const writes = orderWrites(x);
  await recover(x);
  assert.equal(orderWrites(x), writes);
  assert.equal(v(est(x), 'st_pending_operation'), '');
  assert.equal(actions(x, '価格更新完了').length, 1);
  assert.equal(v(actions(x, '価格更新完了')[0], 'st_history_key'), short(pending.history.st_history_key + ':done'));
  checkLengths(x);
});

test('管理者確認待ちの履歴を保存し、管理者が受注を変更せず終了できる', async () => {
  const x = await interrupted(true);
  x.mock.change('order', 123457, { store_payment_status: '入金済み' });
  await assert.rejects(recover(x), /管理者/);
  assert.equal(actions(x, '価格更新の管理者確認待ち').length, 1);
  const key = v(est(x), 'st_estimate_key');
  const p = await x.service.previewPriceRecovery(key);
  const writes = orderWrites(x);
  await x.service.cancelPriceUpdate(key, E.revOf(p.estimate), E.revOf(p.order), '現在の価格を維持');
  assert.equal(orderWrites(x), writes);
  assert.equal(v(est(x), 'st_pending_operation'), '');
  assert.equal(actions(x, '価格更新の管理者確認').length, 1);
  checkLengths(x);
});

test('受注IDが大きい商品でも連絡を登録し、訂正できる', async () => {
  const x = setup();
  await x.init();
  const o = x.addOrder();
  o.$id.value = '12345678901234567890';
  await x.service.sync();
  const t = x.task(o.$id.value);
  assert.ok(t);
  await x.contact(t, 'absent');
  let current = x.mock.find('tasks', E.idOf(t));
  const key = v(current, 'st_last_operation');
  assert.match(key, /^hk:[0-9a-f]{61}$/);
  await x.service.correct(E.idOf(current), E.revOf(current), key, 'phone');
  current = x.mock.find('tasks', E.idOf(t));
  assert.equal(v(current, 'st_last_result'), E.RESULTS.phone.label);
  assert.equal(actions(x, '訂正').length, 1);
  assert.equal(v(actions(x, '訂正')[0], 'st_corrects_key'), key);
  checkLengths(x);
});

test('64文字以内の履歴キーは変更せず、長いキーは同じ値に変換する', () => {
  const source = fs.readFileSync(path.join(base, 'store_tasks_api.js'), 'utf8');
  const start = source.indexOf('  function shortHistoryKey');
  const end = source.indexOf('  function createService');
  const context = {};
  vm.runInNewContext(source.slice(start, end) + '\nthis.shortHistoryKey = shortHistoryKey;', context);
  for (const key of ['', 'a'.repeat(64), 'a'.repeat(65), '日本語'.repeat(30), '😀'.repeat(65), 'x"\\'.repeat(30)]) {
    assert.equal(context.shortHistoryKey(key), short(key));
  }
});
