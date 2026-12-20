#!/usr/bin/env node
'use strict';

/**
 * App35 繰越・App21 充当の単体テスト。
 * 読み取り済みスナップショットだけを使い、本番 API は呼ばない。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const fixture = JSON.parse(fs.readFileSync(
    path.join(__dirname, 'fixtures/app35-carryover-named-customers.json'),
    'utf8'
));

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
    parseInt,
    parseFloat,
    isNaN,
    undefined,
    setTimeout,
    clearTimeout,
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.global = sandbox;
sandbox.kintone = {
    app: { getId: () => 35 },
    api: async () => ({ records: [] }),
};
sandbox.kintone.api.url = (p) => p;

vm.runInNewContext(
    fs.readFileSync(path.join(ROOT, 'customize/payment_create.js'), 'utf8'),
    sandbox,
    { filename: 'payment_create.js' }
);

const P = sandbox.PaymentCreateV2;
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
    carry_over: field(row.carry),
    payment_amount: field(row.pay),
    discount_amount: field(row.discount),
    balance: field(row.balance),
    payment_status: field(row.payStatus),
    billing_from: field(row.from),
    billing_to: field(row.to),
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
            },
        })),
    },
});

const invoices = fixture.invoices.map(toInvoiceRecord);
const payments = fixture.payments.map(toPaymentRecord);

const invoicesOf = (code) => invoices.filter((row) => row.customer_code.value === code);
const paymentsOf = (code) => payments.filter((row) => row.customer_code.value === code);
const issuedOf = (code) => invoicesOf(code).filter((row) => (
    row.invoice_status.value === '請求済' || row.invoice_status.value === '確定'
));

const latestIssued = (code) => issuedOf(code).slice().sort((a, b) => {
    const endA = a.billing_to.value || a.invoice_date.value;
    const endB = b.billing_to.value || b.invoice_date.value;
    if (endA !== endB) {
        return endA < endB ? 1 : -1;
    }
    return a.invoice_no.value < b.invoice_no.value ? 1 : -1;
})[0];

const snapshotFor = (code, billingFrom, billingTo, excludeInvoiceNo, invoiceAmount) => (
    P.computeStatementSnapshot(invoicesOf(code), paymentsOf(code), {
        customerCode: code,
        billingFrom,
        billingTo,
        excludeInvoiceNo: excludeInvoiceNo || '',
        invoiceAmount: invoiceAmount || 0,
    })
);

const CASES = [
    {
        code: 'A318',
        latestNo: '2611-032',
        savedCarry: 34826,
        savedPay: 0,
        savedAmount: 80905,
        savedBalance: 115731,
        nextFrom: '2026-11-21',
        nextTo: '2026-12-20',
        nextCarry: 387893,
    },
    {
        code: 'A545',
        latestNo: '2611-035',
        savedCarry: 280390,
        savedPay: 0,
        savedAmount: 171820,
        savedBalance: 452210,
        nextFrom: '2026-11-21',
        nextTo: '2026-12-20',
        nextCarry: 1057210,
    },
    {
        code: 'A622',
        latestNo: '2612-009',
        savedCarry: 72600,
        savedPay: 72600,
        savedAmount: 28600,
        savedBalance: 28600,
        latestCarry: 0,
        latestPay: 0,
        nextFrom: '2026-12-01',
        nextTo: '2026-12-31',
        nextCarry: 28600,
    },
    {
        code: 'M037',
        latestNo: '2612-016',
        savedCarry: 131670,
        savedPay: 0,
        savedAmount: 52910,
        savedBalance: 184580,
        latestCarry: 294910,
        latestPay: 163240,
        nextFrom: '2026-12-01',
        nextTo: '2026-12-31',
        nextCarry: 184580,
    },
    {
        code: 'A199',
        latestNo: '2611-004',
        savedCarry: 0,
        savedPay: 0,
        savedAmount: 42130,
        savedBalance: 42130,
        latestCarry: 42680,
        latestPay: 42680,
        nextFrom: '2026-11-01',
        nextTo: '2026-11-30',
        nextCarry: 42130,
    },
    {
        code: 'A336',
        latestNo: '2610-006',
        savedCarry: 53900,
        savedPay: 214830,
        savedAmount: 214830,
        savedBalance: 53900,
        latestCarry: 53900,
        latestPay: 53900,
        nextFrom: '2026-10-01',
        nextTo: '2026-10-31',
        nextCarry: 214830,
    },
    {
        code: 'A611',
        latestNo: '2611-009',
        savedCarry: 0,
        savedPay: 0,
        savedAmount: 45100,
        savedBalance: 45100,
        latestCarry: 679345,
        latestPay: 300000,
        nextFrom: '2026-11-01',
        nextTo: '2026-11-30',
        nextCarry: 424445,
    },
    {
        code: 'A997',
        latestNo: '2612-023',
        savedCarry: 46200,
        savedPay: 0,
        savedAmount: 22000,
        savedBalance: 68200,
        nextFrom: '2026-12-01',
        nextTo: '2026-12-31',
        nextCarry: 521950,
        includesPrior: ['2612-021', '2612-022'],
    },
    {
        code: 'A550',
        latestNo: '2612-030',
        savedCarry: 0,
        savedPay: 0,
        savedAmount: 44000,
        savedBalance: 44000,
        nextFrom: '2026-12-16',
        nextTo: '2026-12-16',
        nextCarry: 125400,
    },
    {
        code: 'B003',
        latestNo: '2610-025',
        savedCarry: 0,
        savedPay: 0,
        savedAmount: 30800,
        savedBalance: 30800,
        nextFrom: '2026-10-17',
        nextTo: '2026-10-17',
        nextCarry: 0,
        unallocatedBefore: 30800,
        zeroSalesAllowed: true,
    },
];

assert('PaymentCreateV2 2.1.2 loaded', P && P.VERSION === '2.1.2');

CASES.forEach((item) => {
    const latest = latestIssued(item.code);
    assert(item.code + ' latest issued exists', latest && latest.invoice_no.value === item.latestNo);

    const saved = {
        carry: Number(latest.carry_over.value),
        pay: Number(latest.payment_amount.value),
        amount: Number(latest.invoice_amount.value),
        balance: Number(latest.balance.value),
    };
    assert(
        item.code + ' issued saved amounts unchanged',
        saved.carry === item.savedCarry
            && saved.pay === item.savedPay
            && saved.amount === item.savedAmount
            && saved.balance === item.savedBalance,
        JSON.stringify(saved)
    );

    const issuedRecord = {
        invoice_status: { value: '請求済' },
        invoice_amount: { value: String(item.savedAmount) },
        total: { value: String(item.savedAmount) },
        carry_over: { value: String(item.savedCarry) },
        payment_amount: { value: String(item.savedPay) },
        balance: { value: String(item.savedBalance) },
    };
    P.applyInvoiceHeaderRefreshToRecord(issuedRecord, {
        carryOver: item.nextCarry,
        paymentAmount: 1,
    });
    assert(
        item.code + ' issued refresh does not rewrite statement fields',
        issuedRecord.carry_over.value === String(item.savedCarry)
            && issuedRecord.payment_amount.value === String(item.savedPay)
            && issuedRecord.balance.value === String(item.savedBalance)
    );

    if (item.latestCarry != null) {
        const period = snapshotFor(
            item.code,
            latest.billing_from.value,
            latest.billing_to.value,
            latest.invoice_no.value,
            item.savedAmount
        );
        assert(
            item.code + ' latest period carry from history',
            period.carryOver === item.latestCarry,
            String(period.carryOver)
        );
        assert(
            item.code + ' latest period payment from history',
            period.paymentAmount === item.latestPay,
            String(period.paymentAmount)
        );
    }

    const next = snapshotFor(item.code, item.nextFrom, item.nextTo, '', 0);
    assert(
        item.code + ' next invoice carryover',
        next.carryOver === item.nextCarry,
        JSON.stringify({ carry: next.carryOver, prior: next.prior, unallocated: next.unallocatedBefore })
    );

    if (item.includesPrior) {
        const nos = next.prior.map((row) => row.invoiceNo);
        item.includesPrior.forEach((invoiceNo) => {
            assert(item.code + ' next carry includes ' + invoiceNo, nos.includes(invoiceNo));
        });
    }

    if (item.unallocatedBefore != null) {
        assert(
            item.code + ' unallocated payment reduces next carry',
            next.unallocatedBefore === item.unallocatedBefore && next.carryOver === 0
        );
    }

    if (item.zeroSalesAllowed) {
        assert(item.code + ' zero-sales invoice allowed', P.allowsZeroSalesInvoice(next));
    }

    const collection = P.buildInvoiceCollectionUpdate(latest, paymentsOf(item.code));
    assert(
        item.code + ' App21 sync writes only payment_status and discount_amount',
        Object.keys(collection).sort().join(',') === 'discount_amount,payment_status'
            && collection.payment_amount === undefined
            && collection.carry_over === undefined
            && collection.invoice_amount === undefined
            && collection.balance === undefined
    );
});

{
    const ordered = P.sortInvoicesOldestFirst(issuedOf('A318'));
    assert(
        'A318 allocation order is oldest unpaid first',
        ordered.map((row) => row.invoice_no.value).join(',') === '2608-045,2609-011,2610-030,2611-032'
    );
}

{
    const record = {
        payment_amount: { value: '1000' },
        fee: { value: '0' },
        discount_amount: { value: '0' },
        payment_allocation: {
            value: [
                {
                    value: {
                        invoice_no: { value: 'NEWER' },
                        allocation_amount: { value: '400' },
                        balance_before: { value: '400' },
                    },
                },
                {
                    value: {
                        invoice_no: { value: 'OLDER' },
                        allocation_amount: { value: '600' },
                        balance_before: { value: '600' },
                    },
                },
            ],
        },
    };
    assert('manual allocation kept when consistent', P.manualAllocationIsConsistent(record));
    P.syncAllocationAmountsWithWriteoff(record);
    assert(
        'manual allocation not replaced by oldest-first suggestion',
        record.payment_allocation.value[0].value.invoice_no.value === 'NEWER'
            && record.payment_allocation.value[0].value.allocation_amount.value === '400'
    );
}

{
    const record = {
        payment_amount: { value: '1000' },
        fee: { value: '0' },
        discount_amount: { value: '0' },
        customer_code: { value: 'A318' },
        payment_date: { value: '2026-12-01' },
        payment_allocation: {
            value: [{
                value: {
                    invoice_no: { value: '2608-045' },
                    allocation_amount: { value: '100' },
                    balance_before: { value: '132264' },
                },
            }],
        },
    };
    const errors = P.validateRecord(record);
    assert(
        'mismatched manual allocation is a save error',
        errors.some((text) => text.includes('一致しません'))
    );
}

{
    const record = {
        payment_amount: { value: '200' },
        fee: { value: '0' },
        discount_amount: { value: '0' },
        customer_code: { value: 'A318' },
        payment_date: { value: '2026-12-01' },
        payment_allocation: {
            value: [
                {
                    value: {
                        invoice_no: { value: '2608-045' },
                        allocation_amount: { value: '100' },
                        balance_before: { value: '132264' },
                    },
                },
                {
                    value: {
                        invoice_no: { value: '2608-045' },
                        allocation_amount: { value: '100' },
                        balance_before: { value: '132264' },
                    },
                },
            ],
        },
    };
    const errors = P.validateRecord(record);
    assert('duplicate invoice allocation rejected', errors.some((text) => text.includes('重複')));
}

{
    const record = {
        payment_amount: { value: '30800' },
        fee: { value: '0' },
        discount_amount: { value: '0' },
        customer_code: { value: 'B003' },
        payment_date: { value: '2026-10-16' },
        payment_allocation: {
            value: [{
                value: {
                    invoice_no: { value: '' },
                    allocation_amount: { value: '30800' },
                    balance_before: { value: '0' },
                },
            }],
        },
    };
    assert('unallocated blank invoice row is allowed', P.validateRecord(record).length === 0);
}

{
    const zero = P.buildInvoiceCollectionUpdate({
        invoice_no: { value: 'ZERO-1' },
        invoice_amount: { value: '0' },
        total: { value: '0' },
    }, []);
    assert('zero-sales invoice payment_status is 入金済', zero.payment_status.value === '入金済');
}

{
    const overlap = P.findOverlappingInvoice(invoicesOf('A997'), {
        billing_from: { value: '2026-11-21' },
        billing_to: { value: '2026-11-30' },
        invoice_date: { value: '2026-12-01' },
    });
    assert('A997 same-period overlap detected', overlap && overlap.invoice_no.value === '2612-023');
    const priorOnly = snapshotFor('A997', '2026-11-21', '2026-11-30', '2612-023', 22000);
    assert(
        'A997 overlapping invoice excluded from carry',
        !priorOnly.prior.some((row) => row.invoiceNo === '2612-023')
    );
}

{
    const future = snapshotFor('A336', '2026-09-01', '2026-09-30', '2610-006', 214830);
    assert('A336 period payment ignores later allocation date for statement calc', future.paymentAmount === 53900);
}

{
    const printSandbox = {
        console, Number, String, Array, Object, Math, JSON, Date, Error, RegExp,
        parseInt, parseFloat, isNaN, undefined,
    };
    printSandbox.window = printSandbox;
    printSandbox.kintone = { app: { getId: () => 35 } };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/record.js'), 'utf8'), printSandbox, {
        filename: 'record.js',
    });
    const data = printSandbox.Record.getInvoiceData({
        invoice_no: { value: '2610-006' },
        invoice_date: { value: '2026-10-01' },
        customer_code: { value: 'A336' },
        customer_name: { value: 'test' },
        carry_over: { value: '53900' },
        payment_amount: { value: '53900' },
        discount_amount: { value: '214830' },
        invoice_amount: { value: '214830' },
        subtotal: { value: '195300' },
        tax: { value: '19530' },
        total: { value: '214830' },
        invoice_detail: { value: [] },
    });
    assert('print adjustment ignores discount_amount', data.summary.adjustmentAmount === 0);
    assert(
        'print current billing uses carry - payment + sales',
        data.summary.currentBillingAmount === 214830
    );
}

{
    const src = fs.readFileSync(path.join(ROOT, 'js/templates/invoice.js'), 'utf8');
    assert('general recipient shows carry on zero-sales carry invoice', src.includes('zeroSalesWithCarry'));
    assert('negative carry printed as advance', src.includes('前受・過入金'));
    assert('template adjustment is zero', src.includes('const adjustmentAmount = 0'));
}

{
    const pluginPay = fs.readFileSync(path.join(ROOT, 'local/ayanas-invoice/payment_create.js'), 'utf8');
    assert(
        'plugin syncInvoiceAfterPayment writes payment_status only',
        pluginPay.includes('[INVOICE_FIELDS.paymentStatus]')
            && !/updateRecord\s*=\s*\{[\s\S]*paymentAmount/.test(pluginPay)
    );
    const recreate = fs.readFileSync(path.join(ROOT, 'local/ayanas-invoice/invoice_recreate.js'), 'utf8');
    assert('issued recreate refused', recreate.includes('発行済みの請求書は再作成できません'));
    const confirm = fs.readFileSync(path.join(ROOT, 'local/ayanas-invoice/invoice_confirm.js'), 'utf8');
    assert('zero-sales carry invoice can be confirmed', confirm.includes('zeroSalesCarry'));
    const refresh = fs.readFileSync(path.join(ROOT, 'local/ayanas-invoice/invoice_header_refresh.js'), 'utf8');
    assert(
        'header refresh update writes carry_over and payment_amount only',
        refresh.includes('[INVOICE_FIELDS.carryOver]')
            && refresh.includes('[INVOICE_FIELDS.paymentAmount]')
            && !refresh.includes('[INVOICE_FIELDS.balance]')
    );
}

{
    const balSandbox = {
        console, Number, String, Array, Object, Math, JSON, Date, Error, RegExp,
        parseInt, parseFloat, isNaN, undefined, setTimeout, clearTimeout,
    };
    balSandbox.window = balSandbox;
    balSandbox.document = {
        getElementById: () => null,
        createElement: () => ({ style: {}, addEventListener() {}, dataset: {} }),
        addEventListener() {},
        body: { appendChild() {} },
    };
    balSandbox.kintone = {
        app: {
            getId: () => 35,
            record: {
                get: () => ({ record: {} }),
                set() {},
                getSpaceElement: () => null,
                getHeaderMenuSpaceElement: () => null,
            },
        },
        events: { on() {} },
        api: async () => ({ records: [] }),
    };
    balSandbox.kintone.api.url = (p) => p;
    balSandbox.PaymentCreateV2 = P;
    vm.runInNewContext(
        fs.readFileSync(path.join(ROOT, 'customize/invoice_balance_desktop.js'), 'utf8'),
        balSandbox,
        { filename: 'invoice_balance_desktop.js' }
    );

    const b003Zero = {
        invoice_no: field('2610-900'),
        invoice_status: field('請求済'),
        customer_code: field('B003'),
        invoice_amount: field(0),
        total: field(0),
        carry_over: field(0),
        payment_amount: field(0),
        balance: field(0),
        payment_status: field('入金済'),
    };
    const b003Notice = balSandbox.InvoiceBalanceDesktop.buildCustomerBalanceNotice(
        b003Zero,
        issuedOf('B003'),
        paymentsOf('B003')
    );
    assert('B003 zero invoice billed amount stays 0', b003Notice.billedAmount === 0);
    assert('B003 screen still shows unpaid 2610-025', b003Notice.unpaidTotal === 30800
        && b003Notice.unpaid.some((row) => row.invoiceNo === '2610-025' && row.open === 30800));
    assert('B003 screen shows unallocated payment', b003Notice.unallocated === 30800);
    assert(
        'B003 入金済 is not read as customer payoff',
        b003Notice.text.includes('請求先全体の完済ではありません')
            && b003Notice.text.includes('2610-025')
            && b003Notice.text.includes('30,800円')
    );
    assert(
        'B003 past unpaid is not added onto the new invoice number',
        b003Notice.text.includes('請求単位の未収は減らしません')
            && b003Notice.customerNet === 0
            && b003Notice.billedAmount === 0
    );

    const a318Zero = {
        invoice_no: field('2611-900'),
        invoice_status: field('未請求'),
        customer_code: field('A318'),
        invoice_amount: field(0),
        total: field(0),
        carry_over: field(387893),
        payment_amount: field(0),
        balance: field(387893),
        payment_status: field('入金済'),
    };
    const a318Notice = balSandbox.InvoiceBalanceDesktop.buildCustomerBalanceNotice(
        a318Zero,
        issuedOf('A318'),
        paymentsOf('A318')
    );
    assert('A318 zero-sales carry invoice billed amount is not 0', a318Notice.billedAmount === 387893);
    assert(
        'A318 notice separates monthly sales 0 from billed amount',
        a318Notice.text.includes('当月税込売上は 0円')
            && a318Notice.text.includes('請求後残高 387,893円')
    );
    assert('A318 customer unpaid remains visible', a318Notice.unpaidTotal === 387893);
}

if (failed > 0) {
    console.error('\n' + failed + ' test(s) failed');
    process.exit(1);
}

console.log('\nAll named-customer carryover tests passed');
