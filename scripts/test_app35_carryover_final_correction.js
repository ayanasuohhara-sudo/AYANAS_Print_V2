#!/usr/bin/env node
'use strict';

/**
 * 繰越の最終訂正。保存済みフィクスチャだけを使い、本番 API は呼ばない。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const fixture = JSON.parse(fs.readFileSync(
    path.join(__dirname, 'fixtures/app35-carryover-named-customers.json'),
    'utf8'
));

let failed = 0;

const assert = (name, cond, detail) => {
    if (cond) {
        console.log('OK  ' + name);
        return;
    }
    failed += 1;
    console.error('FAIL ' + name + (detail ? ' :: ' + detail : ''));
};

const field = (value) => ({ value: value == null ? '' : String(value) });

const toInvoiceRecord = (row) => ({
    $id: field(row.id),
    invoice_no: field(row.no),
    invoice_date: field(row.date),
    invoice_status: field(row.status),
    customer_code: field(row.customer),
    invoice_amount: field(row.amount),
    total: field(row.total),
    subtotal: field(row.total),
    tax: field(0),
    carry_over: field(row.carry),
    payment_amount: field(row.pay),
    discount_amount: field(row.discount),
    balance: field(row.balance),
    payment_status: field(row.payStatus),
    billing_from: field(row.from),
    billing_to: field(row.to),
    invoice_detail: { value: [] },
});

const toPaymentRecord = (row) => ({
    $id: field(row.id),
    payment_no: field(row.no),
    payment_date: field(row.date),
    customer_code: field(row.customer),
    payment_amount: field(row.amount),
    fee: field(row.fee),
    discount_amount: field(row.discount),
    writeoff_amount: field(row.writeoff),
    payment_record_status: field(row.status),
    payment_allocation: {
        value: (row.alloc || []).map((alloc) => ({
            value: {
                invoice_no: field(alloc.invoice_no),
                cash_allocation: field(alloc.cash),
                fee_allocation: field(alloc.fee),
                discount_allocation: field(alloc.discount),
                allocation_amount: field(alloc.allocation),
                balance_before: field(alloc.allocation),
            },
        })),
    },
});

const invoices = fixture.invoices.map(toInvoiceRecord);
const payments = fixture.payments.map(toPaymentRecord);
const invoicesOf = (code) => invoices.filter((row) => row.customer_code.value === code);
const paymentsOf = (code) => payments.filter((row) => row.customer_code.value === code);
const invoiceByNo = (no) => invoices.find((row) => row.invoice_no.value === no);
const paymentByNo = (no) => payments.find((row) => row.payment_no.value === no);

const sandbox = {
    console, Number, String, Array, Object, Math, JSON, Date, Error, RegExp,
    parseInt, parseFloat, isNaN, undefined,
};
sandbox.window = sandbox;
sandbox.kintone = {
    app: { getId: () => 21 },
    api: async (url, method, body) => {
        const query = String(body?.query || '');
        const invoiceNo = /invoice_no = "([^"]+)"/.exec(query);
        if (invoiceNo) {
            const found = invoices.filter((row) => row.invoice_no.value === invoiceNo[1]);
            return { records: found, record: found[0] || null };
        }
        if (body?.app === 21 || /payment_record_status/.test(query) || body?.app === undefined) {
            return { records: payments };
        }
        return { records: invoices };
    },
};
sandbox.kintone.api.url = (value) => value;

vm.runInNewContext(
    fs.readFileSync(path.join(ROOT, 'customize/payment_create.js'), 'utf8'),
    sandbox,
    { filename: 'payment_create.js' }
);

const P = sandbox.PaymentCreateV2;

const snapshotFor = (code, billingFrom, billingTo, excludeInvoiceNo, invoiceAmount) => (
    P.computeStatementSnapshot(invoicesOf(code), paymentsOf(code), {
        customerCode: code,
        billingFrom,
        billingTo,
        excludeInvoiceNo: excludeInvoiceNo || '',
        invoiceAmount: invoiceAmount || 0,
    })
);

(async () => {
    assert('PaymentCreateV2 2.1.2 loaded', P && P.VERSION === '2.1.2');

    const a336 = snapshotFor('A336', '2026-09-01', '2026-09-30', '2610-006', 214830);
    assert('A336 September carry is 53900', a336.carryOver === 53900);
    assert('A336 September period payment is 53900', a336.paymentAmount === 53900);
    assert('A336 September sales stay 214830', a336.invoiceAmount === 214830);
    assert('A336 September billed amount is 214830', a336.currentBillingAmount === 214830);
    assert(
        'A336 later allocation is not the September period payment',
        a336.paymentAmount !== 214830
    );

    const issued = JSON.parse(JSON.stringify(invoiceByNo('2610-006')));
    const preserved = P.applyInvoiceHeaderRefreshToRecord(issued, {
        carryOver: a336.carryOver,
        paymentAmount: a336.paymentAmount,
    });
    assert('issued 2610-006 keeps saved carry 53900', issued.carry_over.value === '53900');
    assert('issued 2610-006 keeps the currently saved payment 214830', issued.payment_amount.value === '214830');
    assert('issued 2610-006 keeps saved sales 214830', issued.invoice_amount.value === '214830');
    assert('issued 2610-006 keeps saved balance 53900', issued.balance.value === '53900');
    assert('issued refresh reports preserved values', preserved.issuedPreserved === true);

    const collection = P.buildInvoiceCollectionUpdate(invoiceByNo('2610-006'), paymentsOf('A336'));
    assert(
        'payment sync does not write statement amounts',
        collection.payment_amount === undefined
            && collection.carry_over === undefined
            && collection.invoice_amount === undefined
            && collection.balance === undefined
            && collection.payment_status !== undefined
    );

    const paidOnce = P.aggregateInvoiceFromPayments(paymentsOf('A336'), '2610-006');
    const paidTwice = P.aggregateInvoiceFromPayments(paymentsOf('A336').concat(paymentsOf('A336')), '2610-006');
    const syncOnce = P.buildInvoiceCollectionUpdate(invoiceByNo('2610-006'), paymentsOf('A336'));
    const syncAgain = P.buildInvoiceCollectionUpdate(invoiceByNo('2610-006'), paymentsOf('A336'));
    assert('2610-006 allocation is counted once', paidOnce.cash + paidOnce.fee + paidOnce.discount === 214830);
    assert('duplicated payment array would double the allocation', paidTwice.cash === 429660);
    assert(
        'payment sync twice with the same unique records keeps the same status and discount',
        syncOnce.payment_status.value === syncAgain.payment_status.value
            && syncOnce.discount_amount.value === syncAgain.discount_amount.value
            && syncOnce.payment_status.value === '入金済'
    );
    assert(
        '2610-006 open balance after its allocation is 0',
        P.computeInvoiceOpenBalance(invoiceByNo('2610-006'), paymentsOf('A336')) === 0
    );

    const b003 = P.computeCustomerBalances(invoicesOf('B003'), paymentsOf('B003'), 'B003');
    assert('B003 invoice unpaid stays 30800', b003.invoiceUnpaidTotal === 30800);
    assert('B003 blank payment stays unallocated 30800', b003.unallocated === 30800);
    assert('B003 customer net balance is 0', b003.customerNet === 0);
    assert(
        'B003 2610-025 open balance stays 30800',
        P.computeInvoiceOpenBalance(invoiceByNo('2610-025'), paymentsOf('B003')) === 30800
    );

    const blank = JSON.parse(JSON.stringify(paymentByNo('P2610-014')));
    assert('blank allocation is not auto-filled', P.autoFillAllocationIfEmpty(blank) === false);
    assert(
        'blank allocation invoice number stays blank',
        String(blank.payment_allocation.value[0].value.invoice_no.value || '').trim() === ''
    );
    assert('blank unallocated row passes save validation', P.validateRecord(blank).length === 0);
    assert(
        'blank allocation collects no invoice number for sync',
        P.collectInvoiceNosFromRecord(blank).length === 0
    );

    const later = JSON.parse(JSON.stringify(paymentByNo('P2610-014')));
    later.payment_allocation.value[0].value.invoice_no.value = '2610-025';
    await P.refreshRowSnapshots(later, later.$id.value);
    assert(
        'later allocation onto 2610-025 sees open balance 30800',
        Number(later.payment_allocation.value[0].value.balance_before.value) === 30800
    );
    assert('later allocation onto 2610-025 passes amount validation', P.validateRecord(later).length === 0);
    const laterTargetErrors = await P.validateAllocationTargets(later);
    assert('later allocation onto 2610-025 is the same customer and issued', laterTargetErrors.length === 0);

    const otherCustomer = JSON.parse(JSON.stringify(later));
    otherCustomer.payment_allocation.value[0].value.invoice_no.value = '2610-006';
    const otherErrors = await P.validateAllocationTargets(otherCustomer);
    assert(
        'later allocation onto another customer invoice is rejected',
        otherErrors.some((text) => text.includes('別の請求先'))
    );

    const unissued = JSON.parse(JSON.stringify(later));
    unissued.payment_allocation.value[0].value.invoice_no.value = '2606-008';
    const unissuedErrors = await P.validateAllocationTargets(unissued);
    assert(
        'later allocation onto an unissued invoice is rejected',
        unissuedErrors.some((text) => text.includes('発行済みではありません'))
    );

    const afterAllocationPayments = paymentsOf('B003').map((row) => {
        if (row.payment_no.value !== 'P2610-014') {
            return row;
        }
        const copy = JSON.parse(JSON.stringify(row));
        copy.payment_allocation.value[0].value.invoice_no.value = '2610-025';
        return copy;
    });
    const after = P.computeCustomerBalances(invoicesOf('B003'), afterAllocationPayments, 'B003');
    assert('after later allocation invoice unpaid becomes 0', after.invoiceUnpaidTotal === 0);
    assert('after later allocation unallocated becomes 0', after.unallocated === 0);
    assert('after later allocation customer net stays 0', after.customerNet === 0);
    const issued025 = JSON.parse(JSON.stringify(invoiceByNo('2610-025')));
    const collection025 = P.buildInvoiceCollectionUpdate(issued025, afterAllocationPayments);
    assert(
        'later allocation sync still does not write issued statement amounts',
        collection025.payment_amount === undefined
            && collection025.carry_over === undefined
            && issued025.payment_amount.value === '0'
            && issued025.balance.value === '30800'
    );

    const printSandbox = {
        console, Number, String, Array, Object, Math, JSON, Date, Error, RegExp,
        parseInt, parseFloat, isNaN, undefined,
    };
    printSandbox.window = printSandbox;
    printSandbox.kintone = { app: { getId: () => 35 } };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/core.js'), 'utf8'), printSandbox, { filename: 'core.js' });
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/record.js'), 'utf8'), printSandbox, { filename: 'record.js' });
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/templates/invoice.js'), 'utf8'), printSandbox, { filename: 'invoice.js' });

    const render = (record) => {
        const data = printSandbox.Record.getInvoiceData(record);
        const html = printSandbox.InvoiceTemplate.render(data, {}, { carryOverMode: 'with_carry' });
        return { data, html };
    };
    const money = (value) => printSandbox.Format.formatMoney(value);

    const corrected = {
        invoice_no: field('2610-006'),
        invoice_date: field('2026-10-01'),
        customer_code: field('A336'),
        customer_name: field('A336'),
        carry_over: field(53900),
        payment_amount: field(53900),
        invoice_amount: field(214830),
        subtotal: field(195300),
        tax: field(19530),
        total: field(214830),
        invoice_detail: { value: [] },
    };
    const correctedPrint = render(corrected);
    assert('Print of corrected A336 statement shows billed amount 214830', correctedPrint.data.summary.currentBillingAmount === 214830);
    assert('Print HTML of corrected A336 shows 今回御請求金額 214830', correctedPrint.html.includes('今回御請求金額') && correctedPrint.html.includes(money(214830)));

    const savedWrong = render(invoiceByNo('2610-006'));
    assert(
        'Print of the current saved A336 payment still shows 53900 until the record is corrected',
        savedWrong.data.summary.currentBillingAmount === 53900
    );

    const b003Print = render(invoiceByNo('2610-025'));
    assert('Print of saved B003 2610-025 shows 30800', b003Print.data.summary.currentBillingAmount === 30800);

    const nextB003 = snapshotFor('B003', '2026-10-17', '2026-10-17', '', 0);
    assert('B003 next carry after unallocated offset is 0', nextB003.carryOver === 0);
    assert('B003 next billed amount is 0', nextB003.currentBillingAmount === 0);

    if (failed > 0) {
        console.error('\n' + failed + ' test(s) failed');
        process.exit(1);
    }
    console.log('\nAll carryover final correction tests passed');
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
