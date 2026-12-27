'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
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
  return x.addOrder(Object.assign({
    manage_no: 'T-O00' + n, process_status: '問合中', work_status: '問合せ・見積り',
    location_status: '工場', delivery_status: '未納品', detail_table: rows(),
    remark: '導入前に電話で説明済み'
  }, data));
}
const est = (x, id = 1) => x.mock.rows('estimates').filter((e) => v(e, 'st_order_id') === String(id)).slice(-1)[0];
const active = (x, id = 1) => x.tasks().filter((t) => v(t, 'st_order_id') === String(id) && E.isActive(t));
const doc = (table, manage, extra = {}) => ({
  [table]: [{ id: '1', value: { manage_no: { value: manage }, ...extra } }]
});
function decide(x, id, decision, note) {
  const e = est(x, id), o = x.mock.find('order', id);
  return x.service.decideInitialEstimate(v(e, 'st_estimate_key'), E.revOf(e), E.revOf(o), decision, note);
}
function price(x, svc = x.service) {
  const e = est(x), o = x.mock.find('order', 1);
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
const review = (x) => (E.parseJson(v(est(x), 'st_pending_data'), {}) || {}).review;
const orderWrites = (x) => x.mock.calls.filter((c) => c.method === 'PUT' && Number(c.body.app) === 16).length;

test('既存商品の見積りと価格確認を初期移行一覧に分け、新規商品は通常一覧にする', async () => {
  const x = setup();
  x.addOrder({ manage_no: 'T-READY' });
  add(x);
  add(x, { process_status: '受注', work_status: '未着' });
  add(x, { delivery_status: '納品済' });
  const p = await x.service.previewInitial();
  assert.equal(p.create, 1);
  assert.equal(p.estimates, 1);
  assert.equal(p.priceChecks, 1);
  await x.service.executeInitial(p.orderIds, p.estimateOrderIds);
  for (const id of [1, 2, 3]) assert.equal(v(active(x, id)[0], 'st_origin'), '初期移行・要確認');
  assert.equal(active(x, 4).length, 0);

  add(x);
  x.mock.change('order', 2, { detail_table: rows('3000') });
  x.mock.change('order', 3, { detail_table: rows('3000') });
  await x.service.sync();
  assert.equal(v(est(x, 2), 'st_status'), '作成中');
  assert.equal(v(est(x, 3), 'st_status'), '価格確認中');
  assert.equal(v(active(x, 2)[0], 'st_origin'), '初期移行・要確認');
  assert.equal(v(active(x, 5)[0], 'st_origin'), '通常');

  const e = est(x, 2);
  await assert.rejects(x.service.confirmEstimate(v(e, 'st_estimate_key'), E.revOf(e)), /初期移行/);
  await assert.rejects(x.service.dismissEstimate(v(e, 'st_estimate_key'), E.revOf(e)), /初期移行/);
  const t = active(x, 2)[0];
  await assert.rejects(x.service.decideInitial(E.idOf(t), E.revOf(t), 'needed'), /過去の対応/);
});

test('初期移行の事前確認後に見積り対象が変わったら実行しない', async () => {
  const x = setup();
  add(x);
  const p = await x.service.previewInitial();
  add(x);
  await assert.rejects(x.service.executeInitial(p.orderIds, p.estimateOrderIds), /見積り・価格確認/);
  assert.equal(x.mock.rows('estimates').length, 0);
});

test('初期移行で備考、関連伝票、履歴、コメントを確認できる', async () => {
  const x = setup();
  add(x, { detail_table: rows('3000') });
  x.mock.seed('delivery', Object.assign(doc('delivery_detail', 'T-O001'), { delivery_no: 'T-D001', aggregation_status: '取消' }));
  x.mock.seed('payment', Object.assign(doc('store_payment_lines', 'T-O001'), { store_payment_no: 'T-P001', payment_status: '有効' }));
  x.mock.db.__comments = { '16:1': [{ text: 'お客様へ連絡済み', createdAt: '2026-12-20T00:00:00Z', creator: { code: 'staff1' } }] };
  await x.init();
  const before = x.mock.calls.length;
  const info = await x.service.initialEstimateInfo(v(est(x), 'st_estimate_key'));
  assert.equal(v(info.order, 'remark'), '導入前に電話で説明済み');
  assert.deepEqual(info.documents.map((d) => d.number), ['T-D001', 'T-P001']);
  assert.equal(info.documents[0].cancelled, true);
  assert.equal(info.comments[0].text, 'お客様へ連絡済み');
  assert.ok(info.history.length > 0);
  assert.ok(x.mock.calls.slice(before).every((c) => c.method === 'GET'));

  x.mock.fault((c) => c.method === 'GET' && Number(c.body.app) === 35);
  const failed = await x.service.initialEstimateInfo(v(est(x), 'st_estimate_key'));
  assert.match(failed.errors.join(''), /請求書を取得できません/);
});

test('初期移行の確認結果に応じて通常対応へ移し、導入前の連絡を重複させない', async () => {
  const x = setup();
  for (let i = 0; i < 7; i += 1) add(x, { detail_table: rows('3000') });
  add(x, { process_status: '受注', work_status: '未着' });
  add(x, { process_status: '受注', work_status: '未着' });
  add(x);
  await x.init();
  x.state.user = { code: 'staff1' };

  await decide(x, 1, 'needed');
  assert.equal(v(active(x, 1)[0], 'st_task_type'), E.TYPE.estimateCreate);
  assert.equal(v(active(x, 1)[0], 'st_origin'), '初期移行・確認済み');

  await decide(x, 2, 'contacted', '紙の記録で確認');
  assert.equal(v(active(x, 2)[0], 'st_task_type'), E.TYPE.estimateAnswer);
  assert.equal(v(active(x, 2)[0], 'st_attempt_count'), '0');
  assert.equal(v(active(x, 2)[0], 'st_due_date'), '2027-01-03');

  await decide(x, 3, 'approved');
  assert.equal(v(est(x, 3), 'st_status'), '承認');
  assert.equal(active(x, 3).length, 0);

  await decide(x, 4, 'declined');
  assert.equal(v(active(x, 4)[0], 'st_task_type'), E.TYPE.returnCheck);
  await decide(x, 5, 'declinedDone');
  assert.equal(active(x, 5).length, 0);
  await decide(x, 6, 'unnecessary');
  assert.equal(active(x, 6).length, 0);

  await decide(x, 8, 'needed');
  assert.equal(v(active(x, 8)[0], 'st_task_type'), E.TYPE.priceCheck);
  await decide(x, 9, 'estimate');
  assert.equal(v(active(x, 9)[0], 'st_task_type'), E.TYPE.estimateCreate);
  await assert.rejects(decide(x, 10, 'approved'), /単価が揃っていない/);

  await x.service.sync();
  assert.equal(x.mock.rows('estimates').length, 10);
  assert.equal(active(x, 3).length, 0);
  assert.equal(active(x, 5).length, 0);
  assert.equal(active(x, 6).length, 0);

  const e = est(x, 2);
  await x.service.undoEstimate(v(e, 'st_estimate_key'), E.revOf(e));
  assert.equal(v(est(x, 2), 'st_origin'), '初期移行・要確認');
  assert.equal(v(active(x, 2)[0], 'st_origin'), '初期移行・要確認');
  assert.equal(v(active(x, 2)[0], 'st_task_type'), E.TYPE.estimateCreate);
});

test('初期移行の確認保存に失敗した場合は完了にせず、復旧後に一覧を更新する', async () => {
  const x = setup();
  // 以前の分割保存で残った保存未完了データの復旧を確認する。
  x.config.FEATURES.atomicWrites = false;
  add(x);
  await x.init();
  x.mock.fault((c) => c.method === 'POST' && Number(c.body.app) === 102);
  await assert.rejects(decide(x, 1, 'needed'), /保存できません/);
  assert.equal(v(est(x), 'st_origin'), '初期移行・要確認');
  await recover(x);
  assert.equal(v(est(x), 'st_origin'), '初期移行・確認済み');
  assert.equal(v(active(x)[0], 'st_origin'), '初期移行・確認済み');
});

test('初期移行中の中断と、見積り機能を後から有効にした場合も初期移行に分ける', async () => {
  const x = setup();
  add(x);
  x.mock.fault((c) => c.method === 'POST' && Number(c.body.app) === 101);
  const first = await x.init();
  assert.ok(first.errors.length);
  await x.init();
  assert.equal(v(active(x)[0], 'st_origin'), '初期移行・要確認');

  const y = setup();
  y.config.FEATURES.estimates = false;
  const disabled = y.make();
  add(y);
  const p = await disabled.previewInitial();
  await disabled.executeInitial(p.orderIds);
  y.config.FEATURES.estimates = true;
  y.state.user = { code: 'staff1' };
  const enabled = y.make();
  await enabled.sync();
  assert.equal(v(active(y)[0], 'st_origin'), '初期移行・要確認');
  y.state.user = { code: 'admin' };
  await enabled.sync();
  assert.equal(v(y.mock.rows('settings')[0], 'st_estimates_initialized'), '完了');
  add(y);
  await enabled.sync();
  assert.equal(v(active(y, 2)[0], 'st_origin'), '通常');
});

test('初期移行の顧客変更後も、新しい顧客の商品を初期移行に残す', async () => {
  const x = setup();
  add(x);
  await x.init();
  x.mock.change('order', 1, { personal_customer_id: 'P002' });
  await x.service.sync();
  assert.equal(active(x).length, 1);
  assert.equal(v(active(x)[0], 'st_personal_customer_id'), 'P002');
  assert.equal(v(active(x)[0], 'st_origin'), '初期移行・要確認');
});

test('価格入力から見積り確定までのAPI通信を減らし、保存結果を確認する', async () => {
  const x = setup();
  await x.init();
  add(x);
  await x.service.sync();
  const n = x.mock.calls.length;
  await price(x);
  const calls = x.mock.calls.slice(n);
  assert.ok(calls.length <= 33, String(calls.length));
  assert.equal(v(est(x), 'st_status'), '確定');
  const write = calls.findIndex((c) => c.method === 'PUT' && Number(c.body.app) === 16);
  for (const app of [19, 35, 97]) {
    assert.ok(calls.slice(0, write).some((c) => c.method === 'GET' && Number(c.body.app) === app));
    assert.ok(calls.slice(write + 1).some((c) => c.method === 'GET' && Number(c.body.app) === app));
  }
  assert.equal(calls[write].body.revision, '1');
});

test('保存応答にリビジョンがない場合と、応答を失った場合も重複なく保存する', async () => {
  const x = setup();
  await x.init();
  add(x);
  await x.service.sync();
  const svc = wrapped(x, async (m, p, b, next) => {
    const res = await next(m, p, b);
    if (m !== 'GET') {
      const copy = Object.assign({}, res);
      delete copy.revision;
      return copy;
    }
    return res;
  });
  await price(x, svc);
  assert.equal(v(est(x), 'st_status'), '確定');

  const y = setup();
  await y.init();
  add(y);
  await y.service.sync();
  y.mock.fault((c) => c.method === 'PUT' && Number(c.body.app) === 103, { when: 'after' });
  await price(y);
  assert.equal(v(est(y), 'st_status'), '確定');
  assert.equal(y.history().filter((h) => v(h, 'st_action') === '価格更新開始').length, 1);
});

test('保存後に別の利用者がタスクを変更した場合、上書きしない', async () => {
  const x = setup();
  // 以前の分割保存で残った保存未完了データの復旧を確認する。
  x.config.FEATURES.atomicWrites = false;
  await x.init();
  add(x);
  await x.service.sync();
  let changed = false;
  const svc = wrapped(x, async (m, p, b, next) => {
    const res = await next(m, p, b);
    if (!changed && m === 'POST' && Number(b.app) === 102 && b.record.st_action.value === '自動終了') {
      changed = true;
      x.mock.change('tasks', 1, { st_hold_reason: '別の利用者の変更' });
    }
    return res;
  });
  await assert.rejects(price(x, svc), /一覧の更新が完了していません/);
  assert.equal(v(x.mock.find('tasks', 1), 'st_hold_reason'), '別の利用者の変更');
  assert.ok(v(x.mock.find('tasks', 1), 'st_pending_operation'));
});

test('未適用・適用済みの価格更新は、最新状態が安全なら復旧する', async () => {
  for (const applied of [false, true]) {
    const x = await interrupted(applied);
    const n = x.mock.calls.length;
    await recover(x);
    const calls = x.mock.calls.slice(n);
    for (const app of [16, 19, 35, 97]) assert.ok(calls.some((c) => c.method === 'GET' && Number(c.body.app) === app));
    assert.equal(v(est(x), 'st_pending_operation'), '');
    assert.equal(v(est(x), 'st_status'), '確定');
    assert.equal(x.history().filter((h) => v(h, 'st_action') === '価格更新完了').length, 1);
  }
});

test('復旧時に価格、関連伝票、入金状況が変わっていれば管理者確認待ちにする', async () => {
  const cases = [
    ['価格変更', (x) => x.mock.change('order', 1, { detail_table: rows('9000') })],
    ['顧客変更', (x) => x.mock.change('order', 1, { personal_customer_id: 'P002' })],
    ['納品書', (x) => x.mock.seed('delivery', Object.assign(doc('delivery_detail', 'T-O001'), { delivery_no: 'T-D1' }))],
    ['請求書', (x) => x.mock.seed('invoice', Object.assign(doc('invoice_detail', 'T-O001'), { invoice_no: 'T-I1' }))],
    ['店舗入金', (x) => x.mock.seed('payment', Object.assign(doc('store_payment_lines', 'T-O001'), { payment_status: '有効' }))],
    ['入金済み', (x) => x.mock.change('order', 1, { store_payment_status: '入金済み' })],
    ['入金不明', (x) => x.mock.change('order', 1, { store_payment_status: '' })],
    ['取得失敗', (x) => x.mock.fault((c) => c.method === 'GET' && Number(c.body.app) === 97)],
    ['法人入金', (x) => {
      x.mock.seed('invoice', Object.assign(doc('invoice_detail', 'T-O001'), { invoice_no: 'T-I9', invoice_status: '取消' }));
      x.mock.seed('corporatePayment', {
        payment_no: 'T-C1', payment_record_status: '有効',
        payment_allocation: [{ id: '1', value: { invoice_no: { value: 'T-I9' }, invoice_record_id: { value: '1' } } }]
      });
    }]
  ];
  for (const applied of [false, true]) {
    for (const [name, change] of cases) {
      const x = await interrupted(applied);
      change(x);
      const writes = orderWrites(x);
      x.state.user = { code: 'staff1' };
      await assert.rejects(recover(x), /管理者/, `${name} applied=${applied}`);
      assert.equal(orderWrites(x), writes, name);
      assert.ok(review(x) && review(x).required, name);
      assert.equal(v(est(x), 'st_status'), '作成中', name);
      if (name === '法人入金') assert.match(review(x).reasons.join(''), /法人入金/);

      x.state.now = new Date('2026-12-29T01:00:00Z');
      await x.service.sync();
      await x.service.recoverStalePending();
      assert.ok(review(x).required, name);
      assert.equal(orderWrites(x), writes, name);
      await assert.rejects(recover(x, true), /管理者のみ/);
      await assert.rejects(x.service.previewPriceRecovery(v(est(x), 'st_estimate_key')), /管理者のみ/);
    }
  }
});

test('管理者は再確認して復旧するか、受注を変更せずに終了できる', async () => {
  const x = await interrupted(false);
  x.mock.fault((c) => c.method === 'GET' && Number(c.body.app) === 19);
  await assert.rejects(recover(x), /管理者/);
  const key = v(est(x), 'st_estimate_key');
  const p = await x.service.previewPriceRecovery(key);
  assert.equal(p.safe, true);
  await recover(x, true);
  assert.equal(v(est(x), 'st_status'), '確定');

  const y = await interrupted(true);
  y.mock.change('order', 1, { store_payment_status: '入金済み' });
  await assert.rejects(recover(y), /管理者/);
  const k = v(est(y), 'st_estimate_key');
  let q = await y.service.previewPriceRecovery(k);
  assert.equal(q.safe, false);
  await assert.rejects(recover(y, true), /管理者/);

  q = await y.service.previewPriceRecovery(k);
  y.mock.change('order', 1, { remark: '変更' });
  await assert.rejects(y.service.cancelPriceUpdate(k, E.revOf(q.estimate), E.revOf(q.order), '確認'), /受注が更新/);
  q = await y.service.previewPriceRecovery(k);
  await assert.rejects(y.service.cancelPriceUpdate(k, E.revOf(q.estimate), E.revOf(q.order), ''), /備考/);
  const writes = orderWrites(y);
  await y.service.cancelPriceUpdate(k, E.revOf(q.estimate), E.revOf(q.order), '入金済みのため現在の価格を維持');
  assert.equal(orderWrites(y), writes);
  assert.equal(v(est(y), 'st_pending_operation'), '');
  assert.equal(v(est(y), 'st_status'), '作成中');
  await y.service.sync();
  assert.equal(v(est(y), 'st_status'), '作成中');
  assert.ok(y.history().some((h) => v(h, 'st_action') === '価格更新の管理者確認'));
});

test('管理者による終了が途中で失敗しても、履歴を重複させず復旧する', async () => {
  const x = await interrupted(false);
  x.mock.seed('delivery', doc('delivery_detail', 'T-O001'));
  await assert.rejects(recover(x), /管理者/);
  const key = v(est(x), 'st_estimate_key');
  const p = await x.service.previewPriceRecovery(key);
  x.mock.fault((c) => c.method === 'POST' && Number(c.body.app) === 102);
  await assert.rejects(x.service.cancelPriceUpdate(key, E.revOf(p.estimate), E.revOf(p.order), '納品書を確認'));
  await recover(x);
  assert.equal(v(est(x), 'st_pending_operation'), '');
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '価格更新の管理者確認').length, 1);
  assert.equal(x.mock.find('order', 1).detail_table.value[0].value.unit_price.value, '');
});

test('復旧時に取消済み請求書があり法人入金の確認先が未設定なら管理者確認待ちにする', async () => {
  const x = await interrupted(true);
  x.mock.seed('invoice', Object.assign(doc('invoice_detail', 'T-O001'), { invoice_no: 'T-I9', invoice_status: '取消' }));
  x.config.APPS.corporatePayment = null;
  const svc = x.make();
  await assert.rejects(svc.recoverEstimate(v(est(x), 'st_estimate_key')), /法人入金を確認するアプリID/);
  assert.ok(review(x).required);
  assert.equal(v(est(x), 'st_status'), '作成中');
});
