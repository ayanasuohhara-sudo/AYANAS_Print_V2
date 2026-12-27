'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { setup } = require('./helper');
const E = require(path.join(__dirname, '../../customize/store-tasks/store_tasks_engine'));
const v = E.text;

function rows(price = '', unconfirmed = true, two = false) {
  const make = (id, p, u) => ({
    id: String(id),
    value: {
      item_code: { value: 'X' + id }, item_name: { value: '修理' + id },
      qty: { value: '1' }, unit_price: { value: p },
      amount: { value: p }, price_unconfirmed: { value: u ? ['価格未定'] : [] }
    }
  });
  const out = [make(1, price, unconfirmed)];
  if (two) out.push(make(2, '1000', false));
  return out;
}

async function fixture() {
  const x = setup();
  await x.init();
  x.add = (data = {}) => {
    const n = x.mock.rows('order').length + 1;
    return x.addOrder(Object.assign({
      manage_no: 'A550-EST-' + n,
      process_status: '問合中', work_status: '問合せ・見積り',
      location_status: '工場', delivery_status: '未納品',
      detail_table: rows('3000', false)
    }, data));
  };
  x.est = (id = 1) => x.mock.rows('estimates').filter((e) => v(e, 'st_order_id') === String(id)).slice(-1)[0];
  x.active = (id = 1) => x.tasks().filter((t) => v(t, 'st_order_id') === String(id) && E.isActive(t));
  x.et = (type, id = 1) => x.active(id).find((t) => v(t, 'st_task_type') === type);
  x.confirm = (id = 1) => {
    const e = x.est(id), o = x.mock.find('order', id);
    return x.service.confirmEstimate(v(e, 'st_estimate_key'), E.revOf(e), E.revOf(o));
  };
  x.price = (input = { 1: '2500' }, id = 1) => {
    const e = x.est(id), o = x.mock.find('order', id);
    return x.service.updatePrices(v(e, 'st_estimate_key'), E.revOf(e), E.revOf(o), input);
  };
  x.setRows = (id, r) => x.mock.change('order', id, { detail_table: r });
  return x;
}

const doc = (table, manage, extra = {}) => ({
  [table]: [{ id: '1', value: { manage_no: { value: manage }, ...extra } }]
});

test('見積りと価格確認を区別して自動検出し、対象外は作らない', async () => {
  const x = await fixture();
  x.add({ detail_table: rows() });
  x.add({ process_status: '受注', work_status: '未着', detail_table: rows() });
  x.add({ process_status: '受注', work_status: '未着', detail_table: rows('', false) });
  x.add({ customer_code: 'A336' });
  x.add({ delivery_status: '納品済' });
  x.add({ process_status: '問合中', work_status: '未着' });
  const r = await x.service.sync();
  assert.deepEqual(r.errors, []);
  assert.equal(x.mock.rows('estimates').length, 3);
  assert.ok(x.et(E.TYPE.estimateCreate, 1));
  assert.ok(x.et(E.TYPE.priceCheck, 2));
  assert.equal(x.active(3).length, 0);
  assert.equal(x.active(4).length, 0);
  assert.equal(x.active(5).length, 0);
  assert.ok(x.et(E.TYPE.estimateCreate, 6));
  await x.service.sync();
  assert.equal(x.mock.rows('estimates').length, 3);

  x.setRows(2, rows('2000', false));
  await x.service.sync();
  assert.equal(v(x.est(2), 'st_status'), '終了');
  assert.equal(x.active(2).length, 0);
});

test('価格入力完了と見積り確定を区別し、安全な場合だけ自動確定する', async () => {
  const x = await fixture();
  x.add();
  x.add({ detail_table: rows() });
  x.add({ detail_table: rows('0', false) });
  await x.service.sync();
  assert.equal(v(x.est(1), 'st_status'), '作成中');
  assert.equal(v(x.est(3), 'st_status'), '作成中');
  await assert.rejects(x.confirm(2), /単価/);
  await x.confirm(1);
  assert.equal(v(x.est(1), 'st_status'), '確定');
  assert.equal(v(x.est(1), 'st_amount_inc'), '3300');
  assert.ok(x.et(E.TYPE.estimateContact, 1));

  x.setRows(2, rows('4000', false));
  await x.service.sync();
  assert.equal(v(x.est(2), 'st_status'), '確定');
  assert.equal(v(x.est(2), 'st_confirm_method'), '自動');
  assert.equal(v(x.est(2), 'st_amount_inc'), '4400');
});

test('手動追加、価格確認から見積りへの変更、見積り不要', async () => {
  const x = await fixture();
  const o = x.add({ process_status: '受注', work_status: '未着' });
  x.add({ process_status: '受注', work_status: '未着', detail_table: rows() });
  await x.service.sync();
  assert.equal((await x.service.searchOrders('A550-EST-1')).length, 1);
  await x.service.addEstimate(E.idOf(o), E.revOf(o));
  assert.ok(x.et(E.TYPE.estimateCreate, 1));
  await assert.rejects(x.service.addEstimate('1'), /進行中/);
  await x.service.addEstimate('2');
  assert.equal(v(x.est(2), 'st_kind'), '見積り');
  assert.ok(x.et(E.TYPE.estimateCreate, 2));
  assert.equal(x.et(E.TYPE.priceCheck, 2), undefined);

  const e = x.est(1);
  await x.service.dismissEstimate(v(e, 'st_estimate_key'), E.revOf(e));
  await x.service.sync();
  assert.equal(v(x.est(1), 'st_status'), '不要');
  assert.equal(x.active(1).length, 0);
  const d = x.est(1);
  await x.service.undoEstimate(v(d, 'st_estimate_key'), E.revOf(d));
  assert.ok(x.et(E.TYPE.estimateCreate, 1));
});

test('見積り連絡、不在、回答待ち、承認、訂正', async () => {
  const x = await fixture();
  x.add();
  await x.service.sync();
  await x.confirm();
  let t = await x.contact(x.et(E.TYPE.estimateContact), 'absent');
  assert.equal(v(t, 'st_status'), '再対応予定');
  assert.equal(v(t, 'st_due_date'), '2026-12-28');
  t = await x.contact(t, 'phone');
  assert.equal(v(t, 'st_status'), '対応完了');
  let a = x.et(E.TYPE.estimateAnswer);
  assert.equal(v(a, 'st_status'), '顧客回答待ち');
  assert.equal(v(a, 'st_due_date'), '2027-01-03');

  t = x.mock.find('tasks', E.idOf(t));
  await x.service.correct(E.idOf(t), E.revOf(t), v(t, 'st_last_operation'));
  assert.ok(x.et(E.TYPE.estimateContact));
  assert.equal(x.et(E.TYPE.estimateAnswer), undefined);

  await x.contact(x.et(E.TYPE.estimateContact), 'line');
  a = x.et(E.TYPE.estimateAnswer);
  assert.ok(a);
  a = await x.contact(a, 'phone');
  assert.equal(v(a, 'st_status'), '顧客回答待ち');
  assert.equal(v(a, 'st_due_date'), '2027-01-03');

  let e = x.est();
  await x.service.answerEstimate(v(e, 'st_estimate_key'), E.revOf(e), '承認');
  assert.equal(v(x.est(), 'st_status'), '承認');
  assert.equal(x.active().length, 0);
  e = x.est();
  await x.service.undoEstimate(v(e, 'st_estimate_key'), E.revOf(e));
  assert.equal(v(x.est(), 'st_status'), '確定');
  assert.ok(x.et(E.TYPE.estimateAnswer));
});

test('見積りの辞退と返却確認、確定後の変更による新版', async () => {
  const x = await fixture();
  x.add(); x.add();
  await x.service.sync();
  await x.confirm(1); await x.confirm(2);
  let e = x.est(1);
  await x.service.answerEstimate(v(e, 'st_estimate_key'), E.revOf(e), '辞退', '今回は見送り');
  assert.ok(x.et(E.TYPE.returnCheck, 1));
  e = x.est(1);
  await x.service.resolveReturn(v(e, 'st_estimate_key'), E.revOf(e), '返却が必要');
  assert.equal(x.active(1).length, 0);

  const oldContact = x.et(E.TYPE.estimateContact, 2);
  x.setRows(2, rows('5000', false));
  await assert.rejects(x.contact(oldContact, 'phone'), /確定後/);
  await x.service.sync();
  assert.equal(v(x.est(2), 'st_version'), '2');
  assert.equal(v(x.est(2), 'st_status'), '確定');
  assert.equal(v(x.mock.find('tasks', E.idOf(oldContact)), 'st_status'), '取消');
  assert.equal(v(x.mock.rows('estimates')[1], 'st_status'), '旧版');
});

test('不足単価だけをApp16へ保存し、他の行を保持する', async () => {
  const x = await fixture();
  x.add({ detail_table: rows('', true, true) });
  await x.service.sync();
  await assert.rejects(x.price({ 2: '2000' }), /空欄/);
  await assert.rejects(x.price({ 1: '-1' }), /整数/);
  await x.price({ 1: '２５００' });
  const o = x.mock.find('order', 1);
  assert.equal(o.detail_table.value[0].value.unit_price.value, '2500');
  assert.deepEqual(o.detail_table.value[0].value.price_unconfirmed.value, []);
  assert.equal(o.detail_table.value[1].value.unit_price.value, '1000');
  assert.equal(v(o, 'process_status'), '問合中');
  assert.equal(v(x.est(), 'st_status'), '確定');
  assert.equal(v(x.est(), 'st_amount_ex'), '3500');
  assert.ok(x.history().some((h) => v(h, 'st_action') === '価格更新完了'));
});

test('納品・請求・入金・関連伝票がある商品の価格更新を拒否する', async () => {
  const cases = [
    ['order', { delivery_status: '納品済' }],
    ['order', { aggregation_status: '取消' }],
    ['order', { delivery_no: 'D1' }],
    ['order', { invoice_no: 'I1' }],
    ['order', { store_payment_status: '入金済み' }],
    ['order', { store_payment_status: '一部入金' }],
    ['order', { store_payment_status: '' }],
    ['delivery', Object.assign(doc('delivery_detail', 'A550-EST-1'), { delivery_no: 'D2', aggregation_status: '有効' })],
    ['invoice', Object.assign(doc('invoice_detail', 'A550-EST-1'), { invoice_no: 'I2', invoice_status: '未請求' })],
    ['payment', Object.assign(doc('store_payment_lines', 'other', { order_record_id: { value: '1' } }), { payment_status: '有効' })]
  ];
  for (const [kind, data] of cases) {
    const x = await fixture();
    x.add({ detail_table: rows() });
    await x.service.sync();
    if (kind === 'order') x.mock.change('order', 1, data);
    else x.mock.seed(kind, data);
    await assert.rejects(x.price(), undefined, JSON.stringify(data));
    assert.equal(x.mock.find('order', 1).detail_table.value[0].value.unit_price.value, '');
  }
});

test('取消済み伝票は価格更新を妨げず、関連伝票の取得失敗時は更新しない', async () => {
  const x = await fixture();
  x.add({ detail_table: rows() });
  await x.service.sync();
  x.mock.seed('invoice', Object.assign(doc('invoice_detail', 'A550-EST-1'), { invoice_status: '取消' }));
  x.mock.fault((c) => c.method === 'GET' && Number(c.body.app) === 19);
  await assert.rejects(x.price(), /関連伝票を確認できない/);
  assert.equal(x.mock.find('order', 1).detail_table.value[0].value.unit_price.value, '');
  await x.price();
  assert.equal(x.mock.find('order', 1).detail_table.value[0].value.unit_price.value, '2500');
});

test('価格更新のリビジョン競合と直前の関連伝票追加を検出する', async () => {
  const x = await fixture();
  x.add({ detail_table: rows() });
  await x.service.sync();
  const e = x.est(), o = x.mock.find('order', 1);
  const old = E.revOf(o);
  x.mock.change('order', 1, { kimono_type: '帯' });
  await assert.rejects(x.service.updatePrices(v(e, 'st_estimate_key'), E.revOf(e), old, { 1: '1000' }), /別の操作/);

  // 事前記録の保存時に納品書が追加された場合。
  const original = x.mock.request;
  let injected = false;
  const svc = require('../..//customize/store-tasks/store_tasks_api').createService({
    config: x.config, engine: E, host: 'localhost', now: () => x.state.now, getUser: () => x.state.user,
    request: async (m, p, b) => {
      const res = await original(m, p, b);
      const writes = p === '/k/v1/bulkRequest.json' ? b.requests.map((r) => Object.assign({ method: r.method }, r.payload))
        : [Object.assign({ method: m }, b)];
      if (!injected && writes.some((w) => w.method === 'POST' && Number(w.app) === 102 && w.record.st_action.value === '価格更新開始')) {
        injected = true;
        x.mock.seed('delivery', doc('delivery_detail', 'A550-EST-1'));
      }
      return res;
    }
  });
  const e2 = x.est();
  await assert.rejects(svc.updatePrices(v(e2, 'st_estimate_key'), E.revOf(e2), E.revOf(x.mock.find('order', 1)), { 1: '1000' }), /納品書/);
  assert.equal(x.mock.find('order', 1).detail_table.value[0].value.unit_price.value, '');
  assert.equal(v(x.est(), 'st_pending_operation'), '');
});

test('価格更新後の応答喪失を翌日に復旧し、二重に書き込まない', async () => {
  const x = await fixture();
  x.add({ detail_table: rows() });
  await x.service.sync();
  x.mock.fault((c) => c.method === 'PUT' && Number(c.body.app) === 16, { when: 'after' });
  x.mock.fault((c) => c.method === 'GET' && Number(c.body.app) === 16 && false);
  // 書き込み後の読み取りも失敗させ、保存未完了の状態を作る。
  let failed = false;
  const original = x.mock.request;
  const API = require('../../customize/store-tasks/store_tasks_api');
  const svc = API.createService({
    config: x.config, engine: E, host: 'localhost', now: () => x.state.now, getUser: () => x.state.user,
    request: async (m, p, b) => {
      if (failed && m === 'GET' && Number(b.app) === 16) throw new Error('読み取り失敗');
      try { return await original(m, p, b); }
      catch (e) {
        if (m === 'PUT' && Number(b.app) === 16) failed = true;
        throw e;
      }
    }
  });
  const e = x.est();
  await assert.rejects(svc.updatePrices(v(e, 'st_estimate_key'), E.revOf(e), E.revOf(x.mock.find('order', 1)), { 1: '2500' }));
  assert.ok(v(x.est(), 'st_pending_operation'));

  x.state.now = new Date('2026-12-28T01:00:00Z');
  const next = x.make();
  const loaded = await next.load();
  assert.ok(v(loaded.estimates[0], 'st_pending_operation'));
  const r = await next.sync();
  assert.deepEqual(r.errors, []);
  assert.equal(r.recovered, 1);
  assert.equal(v(x.est(), 'st_pending_operation'), '');
  assert.equal(v(x.est(), 'st_status'), '確定');
  assert.equal(x.mock.calls.filter((c) => c.method === 'PUT' && Number(c.body.app) === 16).length, 1);
});

test('価格更新が未適用で失敗した場合、再試行で保存する', async () => {
  const x = await fixture();
  x.add({ detail_table: rows() });
  await x.service.sync();
  x.mock.fault((c) => c.method === 'PUT' && Number(c.body.app) === 16);
  await assert.rejects(x.price(), /再試行/);
  assert.ok(v(x.est(), 'st_pending_operation'));
  await x.service.recoverEstimate(v(x.est(), 'st_estimate_key'));
  assert.equal(x.mock.find('order', 1).detail_table.value[0].value.unit_price.value, '2500');
  assert.equal(v(x.est(), 'st_pending_operation'), '');
});

test('連絡の保存未完了を翌日以降も検出し、手動または自動で復旧する', async () => {
  const x = await fixture();
  // 以前の分割保存で残った保存未完了データの復旧を確認する。
  x.config.FEATURES.atomicWrites = false;
  x.addOrder({ manage_no: 'R1' });
  x.addOrder({ manage_no: 'R2' });
  await x.service.sync();
  for (const id of [1, 2]) {
    x.mock.fault((c) => c.method === 'POST' && Number(c.body.app) === 102);
    await assert.rejects(x.contact(x.task(id), 'phone'));
  }
  x.state.now = new Date('2026-12-30T01:00:00Z');
  const next = x.make();
  const data = await next.load();
  assert.equal(data.tasks.filter((t) => v(t, 'st_pending_operation')).length, 2);
  assert.ok(data.tasks.every((t) => E.isTodayTask(t, '2026-12-30')));
  await next.recover(E.idOf(x.task(1)));
  const r = await next.sync();
  assert.equal(r.recovered, 1);
  for (const id of [1, 2]) {
    assert.equal(v(x.task(id), 'st_status'), '対応完了');
    assert.equal(x.history().filter((h) => v(h, 'st_order_id') === String(id) && v(h, 'st_action') === '連絡').length, 1);
  }
});

test('顧客変更時に旧顧客の出来上がり連絡・訂正連絡・見積りを終了する', async () => {
  const x = await fixture();
  x.addOrder({ manage_no: 'R1' });
  x.addOrder({ manage_no: 'R2' });
  x.add();
  await x.service.sync();
  await x.contact(x.task(2), 'phone');
  x.mock.change('order', 2, { location_status: '工場' });
  await x.service.sync();
  assert.ok(x.et(E.TYPE.correction, 2));
  await x.confirm(3);
  await x.contact(x.et(E.TYPE.estimateContact, 3), 'phone');

  const old = [x.task(1), x.et(E.TYPE.correction, 2), x.et(E.TYPE.estimateAnswer, 3)];
  for (const id of [1, 2, 3]) x.mock.change('order', id, { personal_customer_id: 'P002' });
  for (const t of old) await assert.rejects(x.contact(t, 'phone'), /顧客情報/);
  const r = await x.service.sync();
  assert.deepEqual(r.errors, []);
  for (const t of old) {
    const cur = x.mock.find('tasks', E.idOf(t));
    assert.equal(v(cur, 'st_status'), '取消');
    assert.equal(v(cur, 'st_close_reason'), '顧客変更');
  }
  for (const t of x.tasks().filter(E.isActive)) assert.equal(v(t, 'st_personal_customer_id'), 'P002');
  assert.equal(v(x.est(3), 'st_personal_customer_id'), 'P002');
  await x.service.sync();
  for (const t of x.tasks().filter(E.isActive)) assert.equal(v(t, 'st_personal_customer_id'), 'P002');
});

test('見積り保存の途中失敗から復旧し、同時同期でも重複しない', async () => {
  const x = await fixture();
  // 以前の分割保存で残った保存未完了データの復旧を確認する。
  x.config.FEATURES.atomicWrites = false;
  x.add();
  x.mock.fault((c) => c.method === 'POST' && Number(c.body.app) === 102);
  let r = await x.service.sync();
  assert.equal(r.errors.length, 1);
  assert.ok(v(x.est(), 'st_pending_operation'));
  await x.service.recoverEstimate(v(x.est(), 'st_estimate_key'));
  x.add();
  await Promise.all([x.service.sync(), x.make().sync()]);
  assert.equal(x.mock.rows('estimates').length, 2);
  assert.equal(x.tasks().filter((t) => v(t, 'st_task_type') === E.TYPE.estimateCreate).length, 2);
});

test('価格入力を無効にするとApp16へ書き込まない', async () => {
  const x = await fixture();
  x.add({ detail_table: rows() });
  await x.service.sync();
  x.config.FEATURES.priceUpdate = false;
  await assert.rejects(x.price(), /無効/);
  assert.equal(x.mock.calls.some((c) => c.method !== 'GET' && Number(c.body.app) === 16), false);
});

test('変更のない同期結果を表示に再利用し、変更時は再取得する', async () => {
  const x = await fixture();
  x.add();
  await x.service.sync();
  let r = await x.service.sync();
  const before = x.mock.calls.length;
  let data = await x.service.load(r);
  assert.deepEqual(x.mock.calls.slice(before).map((c) => Number(c.body.app)), [96]);
  assert.equal(data.estimates.length, 1);

  x.mock.change('order', 1, { personal_customer_id: 'P002' });
  r = await x.service.sync();
  data = await x.service.load(r);
  assert.ok(data.tasks.filter(E.isActive).every((t) => v(t, 'st_personal_customer_id') === 'P002'));
});

test('見積り確定を取り消した後、同期で自動的に再確定しない', async () => {
  const x = await fixture();
  x.add({ detail_table: rows() });
  await x.service.sync();
  x.setRows(1, rows('4000', false));
  await x.service.sync();
  let e = x.est();
  assert.equal(v(e, 'st_status'), '確定');
  await x.service.undoEstimate(v(e, 'st_estimate_key'), E.revOf(e));
  await x.service.sync();
  assert.equal(v(x.est(), 'st_status'), '作成中');
  await x.confirm();
  assert.equal(v(x.est(), 'st_status'), '確定');
});

test('価格更新後に関連伝票が見つかった場合は警告を返す', async () => {
  const x = await fixture();
  x.add({ detail_table: rows() });
  await x.service.sync();
  const original = x.mock.request;
  const API = require('../../customize/store-tasks/store_tasks_api');
  const svc = API.createService({
    config: x.config, engine: E, host: 'localhost', now: () => x.state.now, getUser: () => x.state.user,
    request: async (m, p, b) => {
      const res = await original(m, p, b);
      if (m === 'PUT' && Number(b.app) === 16) x.mock.seed('invoice', Object.assign(doc('invoice_detail', 'A550-EST-1'), { invoice_no: 'I-LATE' }));
      return res;
    }
  });
  const e = x.est(), o = x.mock.find('order', 1);
  const saved = await svc.updatePrices(v(e, 'st_estimate_key'), E.revOf(e), E.revOf(o), { 1: '2500' });
  assert.match(saved.priceWarning, /I-LATE/);
  assert.ok(x.history().some((h) => v(h, 'st_action') === '価格更新完了' && v(h, 'st_note').includes('I-LATE')));
});

test('見積りの顧客回答を保存できなかった場合、30日後も復旧できる', async () => {
  const x = await fixture();
  // 以前の分割保存で残った保存未完了データの復旧を確認する。
  x.config.FEATURES.atomicWrites = false;
  x.add();
  await x.service.sync();
  await x.confirm();
  const e = x.est();
  x.mock.fault((c) => c.method === 'POST' && Number(c.body.app) === 102);
  await assert.rejects(x.service.answerEstimate(v(e, 'st_estimate_key'), E.revOf(e), '承認'));
  assert.equal(v(x.est(), 'st_status'), '確定');
  x.state.now = new Date('2027-01-26T01:00:00Z');
  const next = x.make();
  assert.ok(v((await next.load()).estimates[0], 'st_pending_operation'));
  const r = await next.sync();
  assert.deepEqual(r.errors, []);
  assert.equal(v(x.est(), 'st_status'), '承認');
  assert.equal(x.active().length, 0);
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '顧客回答').length, 1);
});

test('未適用の価格更新を翌日に自動復旧した同じ同期で見積りを確定する', async () => {
  const x = await fixture();
  x.add({ detail_table: rows() });
  await x.service.sync();
  x.mock.fault((c) => c.method === 'PUT' && Number(c.body.app) === 16);
  await assert.rejects(x.price(), /再試行/);
  x.state.now = new Date('2026-12-28T01:00:00Z');
  const next = x.make();
  const r = await next.sync();
  assert.deepEqual(r.errors, []);
  assert.equal(r.recovered, 1);
  assert.equal(v(x.est(), 'st_status'), '確定');
  assert.ok(x.et(E.TYPE.estimateContact));
});
