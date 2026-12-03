#!/usr/bin/env node
'use strict';

/**
 * App82 月別請求売上エンジン ユニットテスト（本番 API 非呼び出し）
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

const sandbox = {
    console,
    Number,
    String,
    Array,
    Object,
    Math,
    JSON,
    Date,
    Error,
    RegExp,
    Map,
    Set,
    parseInt,
    parseFloat,
    isNaN,
    undefined,
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.global = sandbox;
sandbox.globalThis = sandbox;

vm.runInNewContext(
    fs.readFileSync(path.join(ROOT, 'customize/business_dashboard_config.js'), 'utf8'),
    sandbox,
    { filename: 'business_dashboard_config.js' }
);
vm.runInNewContext(
    fs.readFileSync(path.join(ROOT, 'customize/business_dashboard_invoice_sales_engine.js'), 'utf8'),
    sandbox,
    { filename: 'business_dashboard_invoice_sales_engine.js' }
);

const S = sandbox.CAYANAS_BusinessDashboardInvoiceSales;
let failed = 0;

const assert = (name, cond, detail) => {
    if (cond) {
        console.log('OK  ' + name);
        return;
    }
    failed += 1;
    console.error('FAIL ' + name + (detail ? ' :: ' + detail : ''));
};

const rec = (opts) => ({
    $id: { value: String(opts.id || '1') },
    invoice_no: { value: opts.no || 'INV-1' },
    invoice_date: { value: opts.date || '2026-11-21' },
    invoice_status: { value: opts.status || '請求済' },
    customer_code: { value: opts.code || 'A001' },
    customer_name: { value: opts.name || '株式会社テスト' },
    closing_ym: { value: opts.ym || '2026-11' },
    closing_date: { value: opts.closingDate || '２０日' },
    billing_from: { value: opts.from || '2026-10-21' },
    billing_to: { value: opts.to === null ? '' : (opts.to || '2026-11-20') },
    subtotal: { value: String(opts.subtotal ?? 1000) },
    tax: { value: String(opts.tax ?? 100) },
    total: { value: String(opts.total ?? 1100) },
    invoice_amount: { value: String(opts.amount ?? opts.total ?? 1100) },
    carry_over: { value: String(opts.carry ?? 5000) },
    payment_amount: { value: String(opts.payment ?? 3000) },
    remarks: { value: opts.remarks || '' },
});

assert('engine version', S.VERSION === '1.0.1');
assert('dashboard version 1.8.0', sandbox.CAYANAS_BUSINESS_DASHBOARD_VERSION === '1.8.0');
assert(
    'fetch query uses App35 dropdown values only',
    S.buildFetchQuery().includes('請求済')
        && S.buildFetchQuery().includes('未請求')
        && S.buildFetchQuery().includes('取消')
        && !S.buildFetchQuery().includes('確定')
        && !S.buildFetchQuery().includes('作成中')
);
assert('fetch statuses constant', Array.isArray(S.FETCH_STATUSES) && S.FETCH_STATUSES.join(',') === '請求済,未請求,取消');

const classified = S.classifyRecords([
    rec({ id: 1, no: 'N1', subtotal: 1000, tax: 100, total: 1100, carry: 9999, payment: 8888 }),
    rec({ id: 2, no: 'N2', status: '取消', subtotal: 5000 }),
    rec({ id: 3, no: 'N3', status: '作成中', subtotal: 4000 }),
    rec({ id: 4, no: 'N4', status: '未請求', subtotal: 3000 }),
    rec({ id: 5, no: 'N5', remarks: '[開始残高] 移行', subtotal: 2000 }),
    rec({ id: 6, no: 'N6', to: null, subtotal: 1500 }),
    rec({ id: 7, no: 'N7', amount: 1200, total: 1100, subtotal: 1000, tax: 100 }),
    rec({ id: 8, no: 'OLD-1', date: '2026-10-01', subtotal: 800, to: '2026-10-20', from: '2026-09-21' }),
    rec({
        id: 9,
        no: 'NEW-1',
        date: '2026-10-05',
        subtotal: 800,
        to: '2026-10-20',
        from: '2026-09-21',
        remarks: '再発行元: OLD-1',
    }),
    rec({ id: 10, no: 'A550-1', code: 'A550', name: '店舗', subtotal: 250, to: '2026-11-30', from: '2026-11-01', closingDate: '末日' }),
    rec({
        id: 11,
        no: 'IND-1',
        code: 'B002',
        name: '乙',
        subtotal: 300,
        to: '2026-11-20',
        from: '2026-10-21',
    }),
    rec({
        id: 12,
        no: 'IND-2',
        code: 'B002',
        name: '乙',
        subtotal: 400,
        to: '2026-11-20',
        from: '2026-10-21',
        date: '2026-11-22',
    }),
]);

assert('excludes cancel/unconfirmed/opening', !classified.salesRows.some((r) => ['N2', 'N3', 'N4', 'N5'].includes(r.invoiceNo)));
assert('excludes missing billing_to from sales', !classified.salesRows.some((r) => r.invoiceNo === 'N6'));
assert('includes amount-mismatch in sales', classified.salesRows.some((r) => r.invoiceNo === 'N7'));
assert('excludes superseded reissue source', !classified.salesRows.some((r) => r.invoiceNo === 'OLD-1'));
assert('keeps reissue replacement', classified.salesRows.some((r) => r.invoiceNo === 'NEW-1'));
assert('includes A550', classified.salesRows.some((r) => r.invoiceNo === 'A550-1'));
assert('counts independent same-period invoices', classified.salesRows.filter((r) => r.customerCode === 'B002').length === 2);

const salesSubtotalNoCarry = classified.salesRows.find((r) => r.invoiceNo === 'N1');
assert('sales uses subtotal not carry/payment', salesSubtotalNoCarry && salesSubtotalNoCarry.subtotal === 1000);

const reportNov = S.buildReport(classified.salesRows.concat(
    // rebuild from raw for full classify path
).length ? [
    rec({ id: 1, no: 'N1', subtotal: 1000, tax: 100, total: 1100 }),
    rec({ id: 7, no: 'N7', amount: 1200, total: 1100, subtotal: 1000, tax: 100 }),
    rec({ id: 10, no: 'A550-1', code: 'A550', name: '店舗', subtotal: 250, to: '2026-11-30', from: '2026-11-01', closingDate: '末日' }),
    rec({ id: 11, no: 'IND-1', code: 'B002', name: '乙', subtotal: 300, to: '2026-11-20', from: '2026-10-21' }),
    rec({ id: 12, no: 'IND-2', code: 'B002', name: '乙', subtotal: 400, to: '2026-11-20', from: '2026-10-21', date: '2026-11-22' }),
    rec({ id: 8, no: 'OLD-1', date: '2026-10-01', subtotal: 800, to: '2026-10-20', from: '2026-09-21' }),
    rec({ id: 9, no: 'NEW-1', date: '2026-10-05', subtotal: 800, to: '2026-10-20', from: '2026-09-21', remarks: '再発行元: OLD-1' }),
    rec({ id: 2, no: 'N2', status: '取消', subtotal: 5000 }),
    rec({ id: 5, no: 'N5', remarks: '[開始残高]', subtotal: 2000 }),
    rec({ id: 6, no: 'N6', to: null, subtotal: 1500 }),
    rec({ id: 20, no: 'P1', code: 'A001', name: '甲', subtotal: 500, to: '2026-10-20', from: '2026-09-21', date: '2026-10-21' }),
    rec({ id: 21, no: 'Y1', code: 'A001', name: '甲', subtotal: 700, to: '2025-11-20', from: '2025-10-21', date: '2025-11-21' }),
] : [], { selectedYm: '2026-11', sortBy: 'amount' });

assert('nov count', reportNov.summary.count === 5, String(reportNov.summary.count));
assert('nov subtotal', reportNov.summary.subtotal === 2950, String(reportNov.summary.subtotal));
assert('customer reconcile', reportNov.customers.reconciled === true);
assert('customer sum equals month', reportNov.customers.customerSumAll === reportNov.summary.subtotal);

const b002 = reportNov.customers.rows.find((r) => r.customerCode === 'B002');
assert('B002 aggregates both invoices', b002 && b002.currentSubtotal === 700 && b002.invoiceCount === 2);

const a550 = reportNov.customers.rows.find((r) => r.customerCode === 'A550');
assert('A550 present', !!a550 && a550.currentSubtotal === 250);

assert('trend12 length', reportNov.trend12.length === 12);
assert(
    'oct in trend includes NEW-1 and P1 (not OLD-1)',
    reportNov.trend12.find((r) => r.ym === '2026-10').subtotal === 800 + 500,
    String(reportNov.trend12.find((r) => r.ym === '2026-10').subtotal)
);

const a001 = reportNov.customers.rows.find((r) => r.customerCode === 'A001');
assert('A001 current includes N1+N7', a001 && a001.currentSubtotal === 2000, a001 ? String(a001.currentSubtotal) : 'missing');
assert('A001 prev month includes P1+NEW-1', a001 && a001.previousSubtotal === 1300, a001 ? String(a001.previousSubtotal) : 'missing');
assert('A001 yoy', a001 && a001.yoySubtotal === 700, a001 ? String(a001.yoySubtotal) : 'missing');
assert(
    'A001 ytd calendar through Nov',
    a001 && a001.yearToDateSubtotal === 2000 + 1300,
    a001 ? String(a001.yearToDateSubtotal) : 'missing'
);

assert('review has opening/missing/cancel/mismatch', reportNov.review.count >= 4);

const closing = reportNov.closingBreakdown.find((r) => r.closingDate === '末日');
assert('closing day breakdown has 末日', !!closing && closing.totals.subtotal === 250);

const desktop = fs.readFileSync(path.join(ROOT, 'customize/business_dashboard_desktop.js'), 'utf8');
assert('desktop has invoice sales tab', desktop.indexOf("tab('invoice_sales'") >= 0 || desktop.indexOf('invoice_sales') >= 0);
assert('desktop does not treat API error as zero silently', desktop.indexOf('lastInvoiceSalesError') >= 0);

const multiMonth = S.buildReport([
    rec({ id: 30, no: 'SPAN', subtotal: 111, to: '2026-03-31', from: '2026-02-01' }),
], { selectedYm: '2026-03' });
assert('multi-month period counts in end month', multiMonth.summary.subtotal === 111);

if (failed) {
    console.error(`\n${failed} failed`);
    process.exit(1);
}

console.log('\nAll business dashboard invoice sales tests passed');
