'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helper');
const E = require('../../customize/store-tasks/store_tasks_engine');
const API = require('../../customize/store-tasks/store_tasks_api');
const v = E.text;
const bulk = (c) => c.path === '/k/v1/bulkRequest.json';

function priceOrder(x) {
  return x.addOrder({
    manage_no: 'STAGE4-1', process_status: '問合中', work_status: '問合せ・見積り',
    detail_table: [{ id: '1', value: {
      item_code: { value: 'X1' }, item_name: { value: '修理' }, qty: { value: '2' },
      unit_price: { value: '' }, amount: { value: '' }, price_unconfirmed: { value: ['価格未定'] }
    } }]
  });
}

async function priceSetup() {
  const x = setup();
  await x.init();
  const o = priceOrder(x);
  await x.service.sync();
  const e = x.mock.rows('estimates')[0];
  const save = () => {
    const order = x.mock.find('order', E.idOf(o));
    return x.service.updatePrices(v(e, 'st_estimate_key'), E.revOf(e), E.revOf(order), { 1: '1500' }, { order });
  };
  return { x, o, e, save };
}

test('価格登録は最初の取得を6件にし、保存開始後にタスクと関連伝票を確認する', async () => {
  const { x, o, save } = await priceSetup();
  x.mock.calls.length = 0;
  await save();
  const firstWrite = x.mock.calls.findIndex((c) => c.method !== 'GET');
  assert.equal(firstWrite, 6);
  assert.equal(x.mock.calls.slice(0, firstWrite).some((c) => Number(c.body.app) === x.mock.apps.tasks), false);
  const priceWrite = x.mock.calls.findIndex((c) => c.method === 'PUT' && Number(c.body.app) === x.mock.apps.order);
  const between = x.mock.calls.slice(firstWrite + 1, priceWrite);
  for (const kind of ['tasks', 'delivery', 'invoice', 'payment']) {
    assert.ok(between.some((c) => c.method === 'GET' && Number(c.body.app) === x.mock.apps[kind]), kind);
  }
  const final = x.mock.calls.filter(bulk).slice(-1)[0];
  assert.ok(final.body.requests.some((r) => r.api === '/k/v1/records.json' && r.method === 'POST'));
  for (const r of final.body.requests.filter((r) => r.method === 'PUT')) {
    for (const row of r.payload.records || [r.payload]) assert.ok(row.revision);
  }
  const order = x.mock.find('order', E.idOf(o));
  assert.equal(order.detail_table.value[0].value.unit_price.value, '1500');
  assert.equal(order.detail_table.value[0].value.amount.value, '3000');
  assert.equal(v(x.mock.rows('estimates')[0], 'st_status'), '確定');
  assert.equal(x.tasks().filter((t) => v(t, 'st_task_type') === E.TYPE.estimateContact && E.isActive(t)).length, 1);
});

for (const mode of ['pending', 'read-failure']) {
  test(`価格登録中にタスクを安全に確認できない場合は単価を変更しない（${mode}）`, async () => {
    const { x, o, save } = await priceSetup();
    const t = x.tasks().find((r) => v(r, 'st_order_id') === E.idOf(o));
    assert.ok(t);
    const isTaskRead = (c) => c.method === 'GET' && Number(c.body.app) === x.mock.apps.tasks;
    if (mode === 'pending') {
      x.mock.fault((c) => {
        if (isTaskRead(c)) x.mock.change('tasks', E.idOf(t), { st_pending_operation: 'other-operation' });
        return false;
      });
    } else {
      x.mock.fault(isTaskRead);
    }
    await assert.rejects(save(), /価格を更新できません/);
    assert.equal(x.mock.find('order', E.idOf(o)).detail_table.value[0].value.unit_price.value, '');
    assert.equal(v(x.mock.rows('estimates')[0], 'st_pending_operation'), '');
    assert.equal(x.history().filter((h) => v(h, 'st_action') === '価格更新中止').length, 1);
  });
}

test('まとめた一括保存の応答が失われても、価格登録を重複させない', async () => {
  const { x, save } = await priceSetup();
  x.mock.fault((c) => bulk(c) && c.body.requests.some((r) => r.api === '/k/v1/records.json'), { when: 'after' });
  const saved = await save();
  assert.ok(saved);
  assert.equal(v(x.mock.rows('estimates')[0], 'st_status'), '確定');
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '価格更新完了').length, 1);
  assert.equal(x.tasks().filter((t) => v(t, 'st_task_type') === E.TYPE.estimateContact && E.isActive(t)).length, 1);
});

test('まとめた一括保存の一部が失敗した場合は、見積り・タスク・履歴をすべて戻す', async () => {
  const { x, o, save } = await priceSetup();
  const t = x.tasks().find((r) => v(r, 'st_order_id') === E.idOf(o));
  x.mock.fault((c) => {
    if (bulk(c) && c.body.requests.some((r) => r.api === '/k/v1/records.json')) {
      x.mock.change('tasks', E.idOf(t), { st_due_date: '2027-01-10' });
    }
    return false;
  });
  await assert.rejects(save(), /再試行/);
  assert.ok(v(x.mock.rows('estimates')[0], 'st_pending_operation'));
  assert.equal(x.history().filter((h) => v(h, 'st_action') === '価格更新完了').length, 0);
  assert.equal(x.tasks().filter((r) => v(r, 'st_task_type') === E.TYPE.estimateContact).length, 0);
});

function memoryStorage() {
  const data = new Map();
  return {
    data,
    getItem: (k) => data.has(k) ? data.get(k) : null,
    setItem: (k, val) => data.set(k, String(val))
  };
}

function serviceWith(x, storage) {
  return API.createService({
    config: x.config, engine: E, request: x.mock.request, now: () => new Date(x.state.now),
    getUser: () => x.state.user, host: x.state.host, retryDelay: 0, storage
  });
}

test('保存したページ境界を使って並行取得し、境界が変わっても重複や欠落を生じさせない', async () => {
  const x = setup();
  await x.init();
  for (let i = 0; i < 1005; i += 1) {
    x.addOrder({ manage_no: 'PAGE-' + i, personal_customer_id: i < 500 ? 'P001' : 'P002' });
  }
  const storage = memoryStorage();
  const first = await serviceWith(x, storage).load();
  assert.equal(first.orders.length, 1005);
  assert.ok(storage.data.size > 0);

  const secondService = serviceWith(x, storage);
  x.mock.calls.length = 0;
  const second = await secondService.load();
  assert.deepEqual(second.orders.map(E.idOf), first.orders.map(E.idOf));
  assert.equal(second.customers.get('P001').customer_name.value, 'テスト顧客A');
  assert.equal(second.customers.get('P002').customer_name.value, 'テスト顧客B');

  // 先頭側のレコードが対象外になり、ページ境界が後ろへずれる。
  for (const o of x.mock.rows('order').slice(0, 20)) x.mock.change('order', E.idOf(o), { customer_code: 'OTHER' });
  x.addOrder({ manage_no: 'PAGE-NEW', delivery_status: '納品済' });
  const third = await serviceWith(x, storage).load();
  const expected = x.mock.rows('order').filter((o) => v(o, 'customer_code') === 'A550').map(E.idOf);
  assert.deepEqual(third.orders.map(E.idOf), expected);

  // 対象レコードが増えてページ境界が前へずれる場合も、全件を一度ずつ取得する。
  for (const o of x.mock.rows('order').slice(0, 20)) x.mock.change('order', E.idOf(o), { customer_code: 'A550' });
  const fourth = await serviceWith(x, storage).load();
  assert.deepEqual(fourth.orders.map(E.idOf), x.mock.rows('order').map(E.idOf));
});

test('ブラウザの保存領域が使えなくても一覧を表示する', async () => {
  const x = setup();
  await x.ready();
  const storage = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); }
  };
  const view = await serviceWith(x, storage).load();
  assert.equal(view.orders.length, 1);
  assert.equal(view.customers.size, 1);
});

test('並行取得したページの取得に失敗した場合は、不完全な一覧を表示しない', async () => {
  const x = setup();
  await x.init();
  for (let i = 0; i < 501; i += 1) x.addOrder({ manage_no: 'FAIL-' + i, delivery_status: '納品済' });
  await x.service.load();
  x.mock.fault((c) => c.method === 'GET' && Number(c.body.app) === x.mock.apps.order && /\$id > [1-9]/.test(c.body.query));
  await assert.rejects(x.service.load(), /通信に失敗しました/);
});
