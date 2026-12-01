'use strict';

/**
 * 和裁士支払明細書の消費税計算（帳票 summary）
 * node scripts/test_wasai_payment_statement_tax.js
 */

const buildTaxSummary = (paymentTotal) => {
  const tax = Math.round(Number(paymentTotal || 0) * 0.1);
  return {
    payment_total: Number(paymentTotal || 0),
    tax,
    total_with_tax: Number(paymentTotal || 0) + tax,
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

const s = buildTaxSummary(65000);
assert('65000の税', s.tax === 6500 && s.total_with_tax === 71500);

const s2 = buildTaxSummary(139300);
assert('端数四捨五入', s2.tax === 13930 && s2.total_with_tax === 153230);

assert('0円', buildTaxSummary(0).tax === 0 && buildTaxSummary(0).total_with_tax === 0);

if (failed) {
  console.error('failed:', failed);
  process.exit(1);
}
console.log('all passed');
