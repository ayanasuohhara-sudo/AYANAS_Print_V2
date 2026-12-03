'use strict';

/**
 * 納品書金額 → 和裁士支払 再取込の金額解決ロジック単体テスト
 * node scripts/test_wasai_payment_delivery_reimport.js
 */

const toNumber = (value) => {
  if (value === null || value === undefined || value === '') return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const getFieldValue = (record, fieldCode) => {
  const field = record && record[fieldCode];
  if (!field || field.value === null || field.value === undefined) return '';
  return field.value;
};

const expandManageNoCandidates = (manageNo) => {
  const normalized = String(manageNo ?? '').trim();
  if (!normalized) return [];
  const candidates = [normalized];
  const withoutLeadingZeros = normalized.replace(/^0+(?=\d)/, '');
  if (withoutLeadingZeros && withoutLeadingZeros !== normalized) candidates.push(withoutLeadingZeros);
  if (/^\d+$/.test(normalized)) {
    const padded9 = normalized.padStart(9, '0');
    if (padded9 !== normalized && candidates.indexOf(padded9) < 0) candidates.push(padded9);
  }
  return candidates;
};

const getDeliveryDetailAmount = (rowValue) => {
  const amount = toNumber(getFieldValue(rowValue, 'amount'));
  if (amount > 0) return amount;
  const unitPrice = toNumber(getFieldValue(rowValue, 'unit_price'));
  const qty = toNumber(getFieldValue(rowValue, 'qty')) || 1;
  return unitPrice * qty;
};

const resolveTransactionPriceFromDelivery = (deliveries, manageNo, eligibleItemNames) => {
  const candidates = expandManageNoCandidates(manageNo);
  const candidateSet = {};
  candidates.forEach((c) => { candidateSet[c] = true; });

  const hits = [];
  (deliveries || []).forEach((delivery) => {
    const rows = (delivery.delivery_detail && delivery.delivery_detail.value) || [];
    const deliveryNo = String(getFieldValue(delivery, 'delivery_no') || '').trim();
    const deliveryDate = String(getFieldValue(delivery, 'delivery_date') || '').trim();
    rows.forEach((row) => {
      const rowManage = String(getFieldValue(row.value, 'manage_no') || '').trim();
      if (!candidateSet[rowManage]) return;
      hits.push({
        deliveryNo,
        deliveryDate,
        itemName: String(getFieldValue(row.value, 'item_name') || '').trim(),
        amount: getDeliveryDetailAmount(row.value),
      });
    });
  });

  if (!hits.length) {
    return { found: false, amount: 0, usedFallback: false, matchedItems: [], deliveryNo: null };
  }

  hits.sort((a, b) => (a.deliveryDate < b.deliveryDate ? 1 : (a.deliveryDate > b.deliveryDate ? -1 : 0)));
  const latestDate = hits[0].deliveryDate;
  const latestHits = hits.filter((h) => h.deliveryDate === latestDate);
  const names = (eligibleItemNames || []).map((n) => String(n || '').trim()).filter(Boolean);

  let matched = latestHits;
  let usedFallback = false;
  if (names.length) {
    const named = latestHits.filter((h) => names.indexOf(h.itemName) >= 0);
    if (named.length) matched = named;
    else usedFallback = true;
  }

  return {
    found: true,
    amount: matched.reduce((sum, h) => sum + h.amount, 0),
    usedFallback,
    matchedItems: matched.map((h) => ({ itemName: h.itemName, amount: h.amount })),
    deliveryNo: matched[0] ? matched[0].deliveryNo : hits[0].deliveryNo,
  };
};

let failed = 0;
const assert = (name, cond) => {
  if (!cond) {
    failed += 1;
    console.error('FAIL', name);
  } else {
    console.log('OK  ', name);
  }
};

const deliveries = [{
  delivery_no: { value: 'N20261022-596' },
  delivery_date: { value: '2026-10-22' },
  delivery_detail: {
    value: [
      { value: { manage_no: { value: '090526332' }, item_name: { value: '国内仕立' }, unit_price: { value: '35000' }, qty: { value: '1' }, amount: { value: '35000' } } },
      { value: { manage_no: { value: '090526332' }, item_name: { value: '湯通し' }, unit_price: { value: '3000' }, qty: { value: '1' }, amount: { value: '3000' } } },
    ],
  },
}];

const eligibleOnly = resolveTransactionPriceFromDelivery(deliveries, '090526332', ['国内仕立']);
assert('対象品のみ合算', eligibleOnly.found && eligibleOnly.amount === 35000 && !eligibleOnly.usedFallback);

const allItems = resolveTransactionPriceFromDelivery(deliveries, '090526332', []);
assert('品名指定なしは全行', allItems.found && allItems.amount === 38000);

const missingItem = resolveTransactionPriceFromDelivery(deliveries, '090526332', ['存在しない']);
assert('不一致時はフォールバック', missingItem.found && missingItem.usedFallback && missingItem.amount === 38000);

const missingManage = resolveTransactionPriceFromDelivery(deliveries, '999999999', ['国内仕立']);
assert('管理番号なし', !missingManage.found);

assert('amount優先', getDeliveryDetailAmount({ amount: { value: '100' }, unit_price: { value: '50' }, qty: { value: '2' } }) === 100);
assert('unit×qty', getDeliveryDetailAmount({ amount: { value: '0' }, unit_price: { value: '50' }, qty: { value: '2' } }) === 100);

if (failed) {
  console.error('failed:', failed);
  process.exit(1);
}
console.log('all passed');
