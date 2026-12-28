'use strict';

/**
 * App92 引き取りの連続読取・一括登録テスト（kintone.api モック）
 * node scripts/test_app92_pickup_batch.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const batch = path.join(root, 'customize/app92-pickup-batch');

global.window = global;

const orders = new Map();
const paymentsByPcm = new Map();
const apiLog = [];
let failPutIds = new Set();
let throwOnPutId = '';

const makeOrder = (overrides) => Object.assign({
  $id: { value: '100' },
  $revision: { value: '3' },
  customer_code: { value: 'A550' },
  customer_name: { value: '店舗A550' },
  personal_customer_id: { value: 'P900001' },
  client_name: { value: '試験お客様1' },
  manage_no: { value: 'M1' },
  kimono_type: { value: '小紋' },
  kimono_spec: { value: '袷' },
  process_status: { value: '完了' },
  location_status: { value: '店舗' },
  work_status: { value: '仕上げ完了' },
  delivery_status: { value: '引き取り待ち' },
  delivery_no: { value: '' },
  delivery_date: { value: '' },
  store_payment_status: { value: '入金済み' },
  aggregation_status: { value: '有効' },
  detail_table: { value: [{ value: { item_name: { value: '丸洗い' }, amount: { value: '3000' } } }] },
}, overrides || {});

const queryValue = (query, field) => {
  const match = String(query || '').match(new RegExp(field + ' = "([^"]*)"'));
  return match ? match[1] : '';
};

global.kintone = {
  app: { getId: () => 92 },
  getLoginUser: () => ({ code: 'tester' }),
  events: { on: () => {} },
  api: async (url, method, body) => {
    const pathName = String(url || '');
    apiLog.push({ method, path: pathName, app: body && body.app, id: body && body.id });
    const isRecords = /\/k\/v1\/records\.json/.test(pathName);
    const isRecord = /\/k\/v1\/record\.json/.test(pathName) && !isRecords;
    if (method === 'GET' && isRecords) {
      if (Number(body.app) === 97) {
        const pcm = queryValue(body.query, 'personal_customer_id') || ((String(body.query || '').match(/P\d+/) || [])[0] || '');
        return { records: paymentsByPcm.get(pcm) || [] };
      }
      if (Number(body.app) === 96) {
        return { records: [] };
      }
      const manageNo = queryValue(body.query, 'manage_no');
      const found = [...orders.values()].filter((rec) => String(rec.manage_no.value) === manageNo);
      return { records: JSON.parse(JSON.stringify(found)) };
    }
    if (method === 'GET' && isRecord) {
      const rec = orders.get(String(body.id));
      if (!rec) {
        throw new Error('not found ' + body.id);
      }
      return { record: JSON.parse(JSON.stringify(rec)) };
    }
    if (method === 'PUT' && isRecord) {
      if (throwOnPutId && String(body.id) === throwOnPutId) {
        throw new Error('network down');
      }
      if (failPutIds.has(String(body.id))) {
        const err = new Error('revision conflict');
        err.code = 'GA001';
        throw err;
      }
      const rec = orders.get(String(body.id));
      if (!rec) {
        throw new Error('missing ' + body.id);
      }
      if (String(body.revision) !== String(rec.$revision.value)) {
        const err = new Error('revision conflict');
        err.code = 'GA001';
        throw err;
      }
      Object.keys(body.record || {}).forEach((key) => {
        rec[key] = body.record[key];
      });
      rec.$revision = { value: String(Number(rec.$revision.value) + 1) };
      return { revision: rec.$revision.value };
    }
    throw new Error('unexpected api ' + method + ' ' + pathName);
  },
};
global.kintone.api.url = (p) => p;

const load = (file) => vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file });
load(path.join(root, 'customize/store_payment_status.js'));
load(path.join(batch, 'store_pickup_shared.js'));
load(path.join(root, 'customize/store_payment_config.js'));
load(path.join(root, 'customize/store_payment_engine.js'));
load(path.join(batch, 'store_pickup_api.js'));
load(path.join(batch, 'store_deadline_config.js'));

let failed = 0;
const assert = (name, cond) => {
  if (cond) {
    console.log('OK  ' + name);
    return;
  }
  failed += 1;
  console.error('FAIL ' + name);
};

const reset = () => {
  orders.clear();
  paymentsByPcm.clear();
  apiLog.length = 0;
  failPutIds = new Set();
  throwOnPutId = '';
};

const P = global.CAYANAS_StorePickup;
const Api = global.CAYANAS_StorePickup_Api;

assert('tokyo date is ymd', /^\d{4}-\d{2}-\d{2}$/.test(P.tokyoTodayYmd(new Date('2026-12-27T16:30:00Z'))));
assert('tokyo date rolls after midnight JST', P.tokyoTodayYmd(new Date('2026-12-27T16:30:00Z')) === '2026-12-28');
assert('tokyo date before midnight JST', P.tokyoTodayYmd(new Date('2026-12-27T14:30:00Z')) === '2026-12-27');

const cart = { items: [] };
assert('other customer can be added', P.canAddToPickupCart(cart, {
  personalCustomerId: 'P900001', manageNo: 'M1', orderRecordId: '1',
}).ok);
cart.items.push({ personalCustomerId: 'P900001', manageNo: 'M1', orderRecordId: '1' });
assert('second customer can be added', P.canAddToPickupCart(cart, {
  personalCustomerId: 'P900002', manageNo: 'M2', orderRecordId: '2',
}).ok);
assert('duplicate manage no rejected', P.canAddToPickupCart(cart, {
  personalCustomerId: 'P900009', manageNo: 'M1', orderRecordId: '9',
}).code === 'duplicate');

(async () => {
  reset();
  for (let i = 1; i <= 5; i += 1) {
    orders.set(String(i), makeOrder({
      $id: { value: String(i) },
      personal_customer_id: { value: 'P90000' + i },
      client_name: { value: '試験お客様' + i },
      manage_no: { value: 'M' + i },
    }));
  }
  orders.set('90', makeOrder({
    $id: { value: '90' },
    manage_no: { value: 'CORP1' },
    customer_code: { value: 'ZTEST1' },
    personal_customer_id: { value: 'P900090' },
  }));

  const putsBefore = () => apiLog.filter((row) => row.method === 'PUT').length;
  const loaded = [];
  for (let i = 1; i <= 5; i += 1) {
    const result = await Api.loadPickupByBarcode('M' + i);
    assert('load M' + i, result.ok && result.candidate.clientName === '試験お客様' + i
      && result.candidate.customerName === '店舗A550');
    loaded.push(result.candidate);
  }
  assert('scan does not update records', putsBefore() === 0);
  assert('five different customers loaded', new Set(loaded.map((row) => row.personalCustomerId)).size === 5);

  const missing = await Api.loadPickupByBarcode('NO-SUCH');
  assert('missing manage no warns', missing.ok === false && /見つかりません/.test(missing.error));
  const corporate = await Api.loadPickupByBarcode('CORP1');
  assert('non A550 rejected', corporate.ok === false && corporate.code === 'not_store_customer');
  assert('lookup still no puts', putsBefore() === 0);

  const scanCart = { items: [] };
  for (const row of loaded) {
    assert('cart accepts ' + row.manageNo, P.canAddToPickupCart(scanCart, row).ok);
    scanCart.items.push(row);
  }
  assert('duplicate scan rejected', P.canAddToPickupCart(scanCart, loaded[0]).code === 'duplicate');

  failPutIds = new Set(['3']);
  const outcomes = [];
  for (const row of scanCart.items) {
    const result = await Api.completePickup(row.orderRecordId, {
      expectedPersonalCustomerId: row.personalCustomerId,
      requireDeliveryNo: false,
      smaregiResidualConfirmed: false,
    });
    outcomes.push({ manageNo: row.manageNo, ok: !!result.ok, status: orders.get(row.orderRecordId).delivery_status.value });
  }
  assert('partial failure distinguished', outcomes.filter((row) => row.ok).length === 4 && outcomes.find((row) => row.manageNo === 'M3').ok === false);
  assert('successful rows delivered', ['1', '2', '4', '5'].every((id) => orders.get(id).delivery_status.value === '納品済'));
  assert('failed row unchanged', orders.get('3').delivery_status.value === '引き取り待ち');
  assert('pickup does not write delivery date', [...orders.values()].every((rec) => String(rec.delivery_date.value || '') === ''));
  assert('other axes unchanged', orders.get('1').process_status.value === '完了' && orders.get('1').location_status.value === '店舗');

  const retry = await Api.completePickup('1', {
    expectedPersonalCustomerId: 'P900001',
    requireDeliveryNo: false,
  });
  assert('success is not registered twice', retry.ok === true && retry.alreadyDone === true);
  const putCount = apiLog.filter((row) => row.method === 'PUT' && String(row.id) === '1').length;
  assert('already done skips second put', putCount === 1);

  reset();
  orders.set('11', makeOrder({
    $id: { value: '11' },
    manage_no: { value: 'ONE' },
    personal_customer_id: { value: 'P900011' },
    client_name: { value: '単独お客様' },
  }));
  const one = await Api.loadPickupByBarcode('ONE');
  assert('single scan ok', one.ok && one.candidate.canComplete);
  const oneDone = await Api.completePickup(one.candidate.orderRecordId, {
    expectedPersonalCustomerId: one.candidate.personalCustomerId,
    requireDeliveryNo: false,
  });
  assert('single pickup still works', oneDone.ok === true && orders.get('11').delivery_status.value === '納品済');

  reset();
  orders.set('12', makeOrder({
    $id: { value: '12' },
    manage_no: { value: 'DONE1' },
    delivery_status: { value: '納品済' },
  }));
  const done = await Api.loadPickupByBarcode('DONE1');
  assert('already delivered detected on scan', done.ok && done.candidate.pickupGate.alreadyDone === true);
  assert('already delivered scan has no put', apiLog.every((row) => row.method !== 'PUT'));

  if (failed) {
    process.exit(1);
  }
  console.log('\nAll App92 pickup batch tests passed.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
