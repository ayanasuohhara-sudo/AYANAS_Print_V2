'use strict';

/**
 * App92 引取り phase 1。本番レコードは更新しない。
 * node scripts/test_store_pickup_phase1.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
global.window = global;

const ordersByManage = new Map();
const ordersById = new Map();
const queryLog = [];
const putLog = [];

const makeOrder = (overrides) => Object.assign({
  $id: { value: '100' },
  $revision: { value: '5' },
  customer_code: { value: 'A550' },
  personal_customer_id: { value: 'P000022' },
  client_name: { value: '小野志津子' },
  manage_no: { value: '120126046' },
  kimono_type: { value: '名古屋帯' },
  kimono_spec: { value: '' },
  process_status: { value: '完了' },
  location_status: { value: '店舗' },
  work_status: { value: '仕上げ完了' },
  delivery_status: { value: '引き取り待ち' },
  delivery_no: { value: 'N20261216-1' },
  delivery_date: { value: '2026-12-16' },
  store_payment_status: { value: '入金済み' },
  detail_table: { value: [] },
}, overrides || {});

const remember = (order) => {
  ordersById.set(String(order.$id.value), order);
  ordersByManage.set(String(order.manage_no.value), order);
};

global.kintone = {
  app: { getId: () => 92 },
  api: async (url, method, body) => {
    const pathName = String(url || '');
    const isRecords = /\/k\/v1\/records\.json/.test(pathName);
    const isRecord = /\/k\/v1\/record\.json/.test(pathName) && !isRecords;
    if (method === 'GET' && isRecords) {
      queryLog.push(String(body.query || ''));
      if (Number(body.app) === 16) {
        const match = String(body.query || '').match(/manage_no = "([^"]*)"/);
        const manageNo = match ? match[1] : '';
        const order = ordersByManage.get(manageNo);
        return { records: order ? [JSON.parse(JSON.stringify(order))] : [] };
      }
      if (Number(body.app) === 96) {
        return {
          records: [{
            $id: { value: '22' },
            personal_customer_id: { value: 'P000022' },
            customer_name: { value: '小野志津子' },
          }],
        };
      }
      return { records: [] };
    }
    if (method === 'GET' && isRecord) {
      const rec = ordersById.get(String(body.id));
      if (!rec) {
        throw new Error('not found ' + body.id);
      }
      return { record: JSON.parse(JSON.stringify(rec)) };
    }
    if (method === 'PUT' && isRecord) {
      putLog.push(JSON.parse(JSON.stringify(body)));
      const rec = ordersById.get(String(body.id));
      if (!rec) {
        throw new Error('missing ' + body.id);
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

vm.runInThisContext(fs.readFileSync(path.join(root, 'customize/store_payment_status.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(root, 'customize/store_pickup_shared.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(root, 'customize/store_payment_config.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(root, 'customize/store_payment_engine.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(root, 'customize/store_pickup_api.js'), 'utf8'));

const P = global.CAYANAS_StorePickup;
const E = global.CAYANAS_StorePayment_Engine;
const Api = global.CAYANAS_StorePickup_Api;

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
  ordersByManage.clear();
  ordersById.clear();
  queryLog.length = 0;
  putLog.length = 0;
};

(async () => {
  assert('half-width stays half-width', E.normalizeBarcode('120126046') === '120126046');
  assert('full-width digits become half-width', E.normalizeBarcode('１２０１２６０４６') === '120126046');
  assert('full-width with CODE39', E.normalizeBarcode('*１２０１２６０４６*') === '120126046');

  reset();
  remember(makeOrder());
  {
    const half = await Api.loadPickupByBarcode('120126046');
    assert('half-width search finds order', half.ok === true && half.candidate.manageNo === '120126046');
    assert('half-width query uses half-width', queryLog.some((q) => q.indexOf('manage_no = "120126046"') !== -1));
    assert('normal record can complete', half.candidate.canComplete === true);
    assert('normal record has no missing conditions', half.candidate.readMessage === '');
  }

  reset();
  remember(makeOrder());
  {
    const full = await Api.loadPickupByBarcode('１２０１２６０４６');
    assert('full-width search finds same order', full.ok === true && full.candidate.manageNo === '120126046');
    assert('full-width query uses half-width', queryLog.some((q) => q.indexOf('manage_no = "120126046"') !== -1));
    assert('full-width query does not keep full-width', queryLog.every((q) => q.indexOf('１２０１２６０４６') === -1));
  }

  reset();
  remember(makeOrder({ delivery_no: { value: '' } }));
  {
    const loaded = await Api.loadPickupByBarcode('120126046');
    assert('missing delivery number can complete on App92', loaded.ok === true && loaded.candidate.canComplete === true);
    assert('missing delivery number has no read gaps', loaded.candidate.readMessage === '');
    assert('missing delivery number can register waiting', loaded.candidate.canRegisterWaiting === true
      || loaded.candidate.alreadyWaiting === true);
    const gateDefault = P.evaluatePickupGate(ordersById.get('100'), {
      paymentStatus: '入金済み',
      requirePaid: false,
    });
    assert('default gate still requires delivery_no', gateDefault.ok === false
      && gateDefault.code === 'no_delivery_no');
    const gateApp92 = P.evaluatePickupGate(ordersById.get('100'), {
      paymentStatus: '入金済み',
      requirePaid: false,
      requireDeliveryNo: false,
    });
    assert('App92 gate allows empty delivery_no', gateApp92.ok === true);
  }

  reset();
  remember(makeOrder({ process_status: { value: '受注' } }));
  {
    const loaded = await Api.loadPickupByBarcode('120126046');
    assert('unfinished process reason', loaded.candidate.readMessage.indexOf('工程の完了') !== -1);
    assert('unfinished process cannot complete', loaded.candidate.canComplete === false);
  }

  reset();
  remember(makeOrder({ location_status: { value: '本社' } }));
  {
    const loaded = await Api.loadPickupByBarcode('120126046');
    assert('not at store reason', loaded.candidate.readMessage.indexOf('店舗への到着') !== -1);
    assert('not at store cannot complete', loaded.candidate.canComplete === false);
  }

  reset();
  remember(makeOrder({
    personal_customer_id: { value: '' },
    process_status: { value: '和裁士戻り' },
    location_status: { value: '本社' },
    delivery_no: { value: '' },
  }));
  {
    const loaded = await Api.loadPickupByBarcode('120126046');
    assert('missing pcm rejected', loaded.ok === false);
    assert('missing pcm reason', String(loaded.error).indexOf('個人顧客ID') !== -1);
    assert('missing pcm also lists other gaps', String(loaded.error).indexOf('工程の完了') !== -1
      && String(loaded.error).indexOf('店舗への到着') !== -1);
    assert('App92 gaps omit delivery_no', String(loaded.error).indexOf('納品書番号') === -1);
  }

  reset();
  remember(makeOrder({ delivery_status: { value: '納品済' } }));
  {
    const loaded = await Api.loadPickupByBarcode('120126046');
    assert('already delivered message', loaded.ok === true
      && loaded.candidate.readMessage === '120126046: 既に引き取り済み');
    assert('already delivered cannot complete', loaded.candidate.canComplete === false);
    const second = await Api.completePickup('100', {
      expectedPersonalCustomerId: 'P000022',
      smaregiResidualConfirmed: true,
    });
    assert('second pickup blocked', second.ok === true && second.alreadyDone === true);
    assert('second pickup does not put', putLog.length === 0);
    assert('second pickup leaves delivered', ordersById.get('100').delivery_status.value === '納品済');
  }

  reset();
  remember(makeOrder({ $id: { value: '200' }, manage_no: { value: '110326507' } }));
  {
    const loaded = await Api.loadPickupByBarcode('110326507');
    assert('normal loaded', loaded.ok === true && loaded.candidate.canComplete === true);
    const done = await Api.completePickup('200', { expectedPersonalCustomerId: 'P000022' });
    assert('normal record completes pickup', done.ok === true && !done.alreadyDone);
    assert('normal put only delivery_status', putLog.length === 1
      && putLog[0].record.delivery_status.value === '納品済'
      && Object.keys(putLog[0].record).join(',') === 'delivery_status');
    assert('normal location unchanged', ordersById.get('200').location_status.value === '店舗');
    assert('normal payment unchanged', ordersById.get('200').store_payment_status.value === '入金済み');
  }

  const pickupUi = fs.readFileSync(path.join(root, 'customize/store_deadline_pickup.js'), 'utf8');
  assert('App92 shows already picked up', pickupUi.indexOf('既に引き取り済み') !== -1);
  assert('App92 shows missing conditions', pickupUi.indexOf('readMessage') !== -1);
  const paymentApi = fs.readFileSync(path.join(root, 'customize/store_payment_api.js'), 'utf8');
  assert('App97 barcode uses shared normalize', paymentApi.indexOf('E.normalizeBarcode(barcode)') !== -1);

  if (failed) {
    process.exit(1);
  }
  console.log('\nAll store pickup phase 1 tests passed.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
