'use strict';

/**
 * 和裁士支払明細 isPayableLine 条件の単体テスト（Node）
 * node scripts/test_wasai_payment_payable.js
 */

const LINE_STATUS = {
  outbound: '出庫中',
  inbound: '入庫済',
  inspectionOk: '検品OK',
  rework: '再加工',
  hold: '保留',
  payTarget: '支払対象',
  billed: '計上済',
  paid: '支払済',
};

const BILLING_STATUS = {
  unbilled: '未計上',
  drafting: '明細作成中',
  billed: '計上済',
  paid: '支払済',
};

const EXCLUDED_INSPECTION = ['再加工', '保留', '検品NG'];

const isPayableLine = (entry, wasaiCode, periodFrom, periodTo) => {
  if (entry.wasaiCode !== wasaiCode) return false;
  if (entry.billingStatus !== BILLING_STATUS.unbilled) return false;
  if (entry.paymentStatementNo !== '') return false;
  if (entry.inboundDate === '') return false;
  if (entry.inboundDate < periodFrom || entry.inboundDate > periodTo) return false;
  if (EXCLUDED_INSPECTION.indexOf(entry.inspectionResult) >= 0) return false;

  const okStatus = entry.lineStatus === LINE_STATUS.inbound
    || entry.lineStatus === LINE_STATUS.inspectionOk
    || entry.lineStatus === LINE_STATUS.payTarget;

  return !!okStatus;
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

const base = {
  wasaiCode: '002',
  billingStatus: '未計上',
  paymentStatementNo: '',
  inboundDate: '2026-11-15',
  inspectionResult: '',
  lineStatus: '入庫済',
};

assert('入庫済は対象', isPayableLine(base, '002', '2026-11-01', '2026-11-30'));
assert('検品OKは対象', isPayableLine(Object.assign({}, base, { lineStatus: '検品OK', inspectionResult: 'OK' }), '002', '2026-11-01', '2026-11-30'));
assert('支払対象は対象', isPayableLine(Object.assign({}, base, { lineStatus: '支払対象' }), '002', '2026-11-01', '2026-11-30'));
assert('出庫中は対象外', !isPayableLine(Object.assign({}, base, { lineStatus: '出庫中' }), '002', '2026-11-01', '2026-11-30'));
assert('計上済行は対象外', !isPayableLine(Object.assign({}, base, { lineStatus: '計上済', billingStatus: '計上済' }), '002', '2026-11-01', '2026-11-30'));
assert('再加工検品は対象外', !isPayableLine(Object.assign({}, base, { lineStatus: '入庫済', inspectionResult: '再加工' }), '002', '2026-11-01', '2026-11-30'));
assert('月外は対象外', !isPayableLine(Object.assign({}, base, { inboundDate: '2026-10-31' }), '002', '2026-11-01', '2026-11-30'));
assert('明細番号ありは対象外', !isPayableLine(Object.assign({}, base, { paymentStatementNo: 'WP-1' }), '002', '2026-11-01', '2026-11-30'));
assert('和裁士不一致は対象外', !isPayableLine(base, '001', '2026-11-01', '2026-11-30'));

if (failed) {
  console.error('failed:', failed);
  process.exit(1);
}
console.log('all passed');
