#!/usr/bin/env node
'use strict';

/**
 * App35 売上一覧（InvoiceSales）ユニットテスト — 本番 API は呼ばない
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
    parseInt,
    parseFloat,
    isNaN,
    undefined,
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.global = sandbox;
sandbox.globalThis = sandbox;
sandbox.kintone = {
    app: { getId: () => 35 },
    api: async () => ({ records: [] }),
};
sandbox.kintone.api.url = (p) => p;

vm.runInNewContext(
    fs.readFileSync(path.join(ROOT, 'customize/invoice_sales.js'), 'utf8'),
    sandbox,
    { filename: 'invoice_sales.js' }
);

const S = sandbox.InvoiceSales;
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
    billing_to: { value: opts.to || '2026-11-20' },
    subtotal: { value: String(opts.subtotal ?? 1000) },
    tax: { value: String(opts.tax ?? 100) },
    total: { value: String(opts.total ?? 1100) },
    invoice_amount: { value: String(opts.amount ?? opts.total ?? 1100) },
});

assert('version', S.VERSION === '1.0.0');
assert('billed statuses', S.BILLED_STATUSES.includes('請求済') && S.BILLED_STATUSES.includes('確定'));

const billed = S.normalizeInvoice(rec({ amount: 2200, total: 0, subtotal: 2000, tax: 200 }));
assert('billing target prefers invoice_amount', billed.amount === 2200, String(billed.amount));
assert('period key', billed.periodKey === '2026-10-21|2026-11-20');
assert('period label', billed.periodLabel === '2026-10-21 ～ 2026-11-20');

const zeroAmount = S.normalizeInvoice(rec({ amount: 0, total: 3300 }));
assert('billing target falls back to total', zeroAmount.amount === 3300);

const cancel = S.collectBilledInvoices([
    rec({ id: 1, status: '請求済', amount: 1100 }),
    rec({ id: 2, status: '取消', amount: 9999 }),
    rec({ id: 3, status: '未請求', amount: 8888 }),
    rec({ id: 4, status: '確定', amount: 2200, no: 'INV-LEGACY' }),
]);
assert('excludes cancel/unbilled', cancel.length === 2, String(cancel.length));
assert('includes legacy 確定', cancel.some((r) => r.invoiceNo === 'INV-LEGACY'));

const records = [
    rec({
        id: 1,
        no: 'INV-A',
        code: 'A001',
        name: '甲',
        ym: '2026-11',
        from: '2026-10-21',
        to: '2026-11-20',
        amount: 1100,
        subtotal: 1000,
        tax: 100,
    }),
    rec({
        id: 2,
        no: 'INV-B',
        code: 'B002',
        name: '乙',
        ym: '2026-11',
        from: '2026-10-21',
        to: '2026-11-20',
        amount: 2200,
        subtotal: 2000,
        tax: 200,
    }),
    rec({
        id: 3,
        no: 'INV-C',
        code: 'A001',
        name: '甲',
        ym: '2026-10',
        from: '2026-09-21',
        to: '2026-10-20',
        amount: 550,
        subtotal: 500,
        tax: 50,
        closingDate: '２０日',
    }),
    rec({
        id: 4,
        no: 'INV-D',
        code: 'A001',
        name: '甲',
        ym: '2026-11',
        from: '2026-11-01',
        to: '2026-11-30',
        amount: 330,
        subtotal: 300,
        tax: 30,
        closingDate: '末日',
    }),
];

const byPeriod = S.aggregateByPeriod(records);
assert('month count', byPeriod.months.length === 2, String(byPeriod.months.length));
assert('grand count', byPeriod.grand.count === 4, String(byPeriod.grand.count));
assert('grand amount', byPeriod.grand.amount === 1100 + 2200 + 550 + 330, String(byPeriod.grand.amount));

const nov = byPeriod.months.find((m) => m.closingYm === '2026-11');
assert('nov periods', nov && nov.periods.length === 2, nov ? String(nov.periods.length) : 'missing');
assert('nov amount', nov && nov.totals.amount === 1100 + 2200 + 330, nov ? String(nov.totals.amount) : '');

const periodCustomers = S.aggregateByCustomer(records, {
    periodKey: '2026-10-21|2026-11-20',
});
assert('period customer count', periodCustomers.customers.length === 2);
assert('period customer amount', periodCustomers.grand.amount === 3300, String(periodCustomers.grand.amount));

const byCustomer = S.aggregateByCustomer(records);
const a001 = byCustomer.customers.find((c) => c.customerCode === 'A001');
assert('customer A001 periods', a001 && a001.periods.length === 3, a001 ? String(a001.periods.length) : '');
assert('customer A001 amount', a001 && a001.totals.amount === 1100 + 550 + 330, a001 ? String(a001.totals.amount) : '');

const query = S.buildBilledQuery({ closingYmFrom: '2026-10', closingYmTo: '2026-11' });
assert('query has billed statuses', query.includes('invoice_status in ("請求済","確定")'));
assert('query has ym range', query.includes('closing_ym >= "2026-10"') && query.includes('closing_ym <= "2026-11"'));
assert('query orders by billing_to', query.includes('order by billing_to desc'));

if (failed) {
    console.error(`\n${failed} failed`);
    process.exit(1);
}

console.log('\nAll invoice_sales tests passed');
