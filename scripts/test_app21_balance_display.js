#!/usr/bin/env node
'use strict';

/**
 * App21 残高表示の固定。本番 API は呼ばない。
 * 実行: node scripts/test_app21_balance_display.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

let failed = 0;
const results = [];

const assert = (name, cond, detail) => {
    results.push({ name, ok: Boolean(cond), detail: cond ? '' : String(detail || '') });
    if (cond) {
        console.log('OK  ' + name);
        return;
    }
    failed += 1;
    console.error('FAIL ' + name + (detail ? ' :: ' + detail : ''));
};

const field = (value) => ({ value: value == null ? '' : String(value) });

const invoice = (row) => ({
    $id: field(row.id),
    invoice_no: field(row.no),
    invoice_date: field(row.date),
    invoice_status: field('請求済'),
    customer_code: field(row.customer),
    invoice_amount: field(row.amount),
    total: field(row.amount),
    carry_over: field(row.carry || 0),
    payment_amount: field(row.pay || 0),
    discount_amount: field(row.discount || 0),
    balance: field(row.balance || row.amount),
    payment_status: field(row.payStatus || '未入金'),
    billing_from: field(row.from || ''),
    billing_to: field(row.to || ''),
});

const allocationRow = (row) => ({
    value: {
        invoice_no: field(row.invoice || ''),
        invoice_record_id: field(row.recordId || ''),
        invoice_date: field(row.date || ''),
        invoice_amount: field(row.amount || ''),
        billing_target_amount: field(row.target == null ? '' : row.target),
        paid_total_before: field(row.paid == null ? '' : row.paid),
        discount_total_before: field(row.discountBefore == null ? '' : row.discountBefore),
        balance_before: field(row.before == null ? '' : row.before),
        allocation_amount: field(row.allocation == null ? '' : row.allocation),
        cash_allocation: field(row.cash == null ? '' : row.cash),
        fee_allocation: field(row.fee == null ? '' : row.fee),
        discount_allocation: field(row.discount == null ? '' : row.discount),
        balance_after: field(row.after == null ? '' : row.after),
    },
});

const payment = (row) => ({
    $id: field(row.id),
    $revision: field(row.rev || 1),
    payment_no: field(row.no),
    payment_date: field(row.date),
    customer_code: field(row.customer),
    customer_name: field(row.name || ''),
    payment_amount: field(row.amount == null ? '' : row.amount),
    fee: field(row.fee == null ? 0 : row.fee),
    discount_amount: field(row.discount == null ? 0 : row.discount),
    writeoff_amount: field(row.writeoff == null ? 0 : row.writeoff),
    allocation_total: field(row.allocTotal == null ? 0 : row.allocTotal),
    allocation_diff: field(row.diff == null ? 0 : row.diff),
    display_last_invoice_amount: field(row.last == null ? 0 : row.last),
    display_current_balance: field(row.current == null ? 0 : row.current),
    display_balance_after: field(row.after == null ? 0 : row.after),
    payment_record_status: field(row.status || '有効'),
    payment_method: field('振込'),
    payment_allocation: {
        type: 'SUBTABLE',
        value: (row.rows || []).map(allocationRow),
    },
});

const invoices = [
    invoice({ id: 94, no: '2608-057', date: '2026-08-31', customer: 'A700', amount: 929500, pay: 929500, balance: 0, payStatus: '入金済' }),
    invoice({ id: 165, no: '2610-021', date: '2026-10-01', customer: 'A700', amount: 399300, balance: 399300, payStatus: '未入金' }),
    invoice({ id: 172, no: '2610-025', date: '2026-10-16', customer: 'B003', amount: 30800, balance: 30800, payStatus: '入金済' }),
    invoice({ id: 201, no: '2610-101', date: '2026-10-01', customer: 'C900', amount: 10000, balance: 10000 }),
    invoice({ id: 202, no: '2610-102', date: '2026-10-02', customer: 'C900', amount: 20000, balance: 20000 }),
];

const payments = [
    payment({
        id: 2,
        rev: 1,
        no: 'P2609-001',
        date: '2026-09-30',
        customer: 'A700',
        amount: 929500,
        writeoff: 929500,
        allocTotal: 929500,
        last: 929500,
        current: 929500,
        after: 0,
        rows: [{
            invoice: '2608-057',
            recordId: 94,
            amount: 929500,
            target: 929500,
            before: 929500,
            allocation: 929500,
            cash: 929500,
            fee: 0,
            discount: 0,
            after: 0,
        }],
    }),
    payment({
        id: 39,
        rev: 2,
        no: 'P2610-014',
        date: '2026-10-16',
        customer: 'B003',
        amount: 30800,
        writeoff: 30800,
        allocTotal: 30800,
        last: 30800,
        current: 30800,
        after: 0,
        rows: [{
            invoice: '2610-025',
            recordId: 172,
            amount: 30800,
            target: 30800,
            before: 30800,
            allocation: 30800,
            cash: 30800,
            fee: 0,
            discount: 0,
            after: 0,
        }],
    }),
];

const loadCreate = (apiImpl) => {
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
        kintone: {
            api: apiImpl,
        },
    };
    sandbox.window = sandbox;
    sandbox.kintone.api.url = (value) => value;
    vm.runInNewContext(
        fs.readFileSync(path.join(ROOT, 'customize/payment_create.js'), 'utf8'),
        sandbox,
        { filename: 'customize/payment_create.js' }
    );
    return sandbox.PaymentCreateV2;
};

const readOnlyApi = async (url, method, body) => {
    if (method !== 'GET') {
        throw new Error('static test must stay read-only: ' + method);
    }
    const query = String(body?.query || '');
    if (body?.app === 21) {
        return { records: payments.map((row) => JSON.parse(JSON.stringify(row))) };
    }
    let records = invoices.map((row) => JSON.parse(JSON.stringify(row)));
    const invoiceNo = /invoice_no = "([^"]+)"/.exec(query);
    if (invoiceNo) {
        records = records.filter((row) => row.invoice_no.value === invoiceNo[1]);
    }
    const customer = /customer_code = "([^"]+)"/.exec(query);
    if (customer) {
        records = records.filter((row) => row.customer_code.value === customer[1]);
    }
    if (/invoice_status in/.test(query)) {
        records = records.filter((row) => row.invoice_status.value === '請求済');
    }
    if (/invoice_date desc/.test(query)) {
        records.sort((a, b) => String(b.invoice_date.value).localeCompare(String(a.invoice_date.value)) || String(b.invoice_no.value).localeCompare(String(a.invoice_no.value)));
    } else if (/invoice_date asc/.test(query)) {
        records.sort((a, b) => String(a.invoice_date.value).localeCompare(String(b.invoice_date.value)) || String(a.invoice_no.value).localeCompare(String(b.invoice_no.value)));
    }
    return { records, record: records[0] };
};

const makeDesktop = () => {
    const handlers = [];
    let current = null;
    const alerts = [];
    const writes = [];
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
        URLSearchParams,
        setTimeout: (fn) => setTimeout(fn, 0),
        clearTimeout,
        alert(message) {
            alerts.push(String(message));
        },
        confirm() {
            return true;
        },
        location: { search: '', origin: 'https://example.test' },
        document: {
            body: { appendChild() {} },
            getElementById: () => null,
            createElement: () => ({
                style: {},
                appendChild() {},
                setAttribute() {},
                addEventListener() {},
                querySelector: () => ({ appendChild() {} }),
                textContent: '',
                innerHTML: '',
            }),
            querySelector: () => null,
            addEventListener() {},
        },
        kintone: {
            app: {
                getId: () => 21,
                record: {
                    get: () => ({ record: current }),
                    set: ({ record: patch }) => {
                        Object.assign(current, patch);
                    },
                    getHeaderMenuSpaceElement: () => ({ appendChild() {} }),
                    getSpaceElement: () => null,
                    getFieldElement: () => null,
                    setFieldShown() {},
                },
            },
            events: {
                on(types, handler) {
                    handlers.push({ types: [].concat(types), handler });
                },
            },
            api: async (url, method, body) => {
                if (method !== 'GET') {
                    writes.push({ method, body });
                    throw new Error('desktop test must stay read-only: ' + method);
                }
                if (String(url).includes('/record') && !String(url).includes('/records')) {
                    const found = payments.find((row) => row.$id.value === String(body.id));
                    return { record: JSON.parse(JSON.stringify(found || current)) };
                }
                return readOnlyApi(url, method, body);
            },
        },
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.global = sandbox;
    sandbox.kintone.api.url = (value) => value;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'customize/payment_create.js'), 'utf8'), sandbox, { filename: 'payment_create.js' });
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'customize/payment_desktop.js'), 'utf8'), sandbox, { filename: 'payment_desktop.js' });
    return {
        handlers,
        alerts,
        writes,
        setRecord(record) {
            current = record;
        },
        getRecord() {
            return current;
        },
    };
};

const waitFor = async (predicate, label) => {
    for (let index = 0; index < 40; index += 1) {
        if (predicate()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('timed out waiting for ' + label);
};

const fire = async (desktop, type) => {
    const matched = desktop.handlers.filter((item) => item.types.includes(type));
    let event = { type, record: desktop.getRecord() };
    for (const item of matched) {
        event = await item.handler(event) || event;
    }
    await new Promise((resolve) => setImmediate(resolve));
    event.record = desktop.getRecord();
    return event;
};

(async () => {
    const P = loadCreate(readOnlyApi);
    assert('version is 2.1.3', P.VERSION === '2.1.3', P.VERSION);

    const fresh = payment({
        id: '',
        customer: 'C900',
        amount: 30000,
        fee: 0,
        discount: 0,
        rows: [
            { invoice: '2610-101', allocation: 10000, before: 10000, cash: 10000, fee: 0, discount: 0 },
            { invoice: '2610-102', allocation: 20000, before: 20000, cash: 20000, fee: 0, discount: 0 },
        ],
    });
    delete fresh.$id;
    await P.refreshCustomerDisplayAmounts(fresh, null);
    assert('new registration fetches 充当前残高 excluding this unsaved payment', fresh.display_current_balance.value === '30000', fresh.display_current_balance.value);
    assert('new registration last invoice is current latest billed amount', fresh.display_last_invoice_amount.value === '20000', fresh.display_last_invoice_amount.value);
    assert('new registration 入金後残高 subtracts allocated invoice amount', fresh.display_balance_after.value === '0', fresh.display_balance_after.value);

    const partial = payment({
        customer: 'C900',
        amount: 15000,
        rows: [
            { invoice: '2610-101', allocation: 10000, before: 10000, cash: 10000, fee: 0, discount: 0 },
            { invoice: '', allocation: 5000, cash: 5000, fee: 0, discount: 0 },
        ],
    });
    partial.display_current_balance.value = '30000';
    P.splitWriteoffToRows(partial);
    P.applyHeaderCalculations(partial);
    assert('unallocated remainder is not deducted from invoice unpaid', partial.display_balance_after.value === '20000', partial.display_balance_after.value);
    assert('unpaid reduction ignores blank invoice rows', P.computeAllocatedUnpaidReduction(partial) === 10000, String(P.computeAllocatedUnpaidReduction(partial)));

    const splitRecord = payment({
        customer: 'C900',
        amount: 12000,
        fee: 1000,
        discount: 2000,
        rows: [
            { invoice: '2610-101', allocation: 10000, before: 10000 },
            { invoice: '2610-102', allocation: 5000, before: 20000 },
        ],
    });
    P.splitWriteoffToRows(splitRecord);
    const splitRows = splitRecord.payment_allocation.value;
    const splitOk = splitRows.every((row) => {
        const cash = Number(row.value.cash_allocation.value || 0);
        const fee = Number(row.value.fee_allocation.value || 0);
        const discount = Number(row.value.discount_allocation.value || 0);
        const allocation = Number(row.value.allocation_amount.value || 0);
        return cash + fee + discount === allocation;
    });
    const cashSum = splitRows.reduce((sum, row) => sum + Number(row.value.cash_allocation.value || 0), 0);
    const feeSum = splitRows.reduce((sum, row) => sum + Number(row.value.fee_allocation.value || 0), 0);
    const discountSum = splitRows.reduce((sum, row) => sum + Number(row.value.discount_allocation.value || 0), 0);
    assert('cash fee discount split sums to each allocation amount', splitOk, JSON.stringify(splitRows.map((row) => row.value)));
    assert('cash allocation total equals payment amount', cashSum === 12000, String(cashSum));
    assert('fee allocation total equals fee', feeSum === 1000, String(feeSum));
    assert('discount allocation total equals discount', discountSum === 2000, String(discountSum));
    splitRecord.display_current_balance.value = '30000';
    P.applyHeaderCalculations(splitRecord);
    assert('split allocation reduces customer unpaid by allocated total once', splitRecord.display_balance_after.value === '15000', splitRecord.display_balance_after.value);
    assert('split reduction does not add allocation amount on top of cash fee discount', P.computeAllocatedUnpaidReduction(splitRecord) === 15000, String(P.computeAllocatedUnpaidReduction(splitRecord)));

    const feeOnly = payment({
        customer: 'C900',
        amount: 0,
        fee: 1000,
        discount: 2000,
        rows: [{ invoice: '2610-101', allocation: 3000, before: 10000 }],
    });
    P.splitWriteoffToRows(feeOnly);
    feeOnly.display_current_balance.value = '10000';
    P.applyHeaderCalculations(feeOnly);
    assert('fee and discount allocated to an invoice reduce unpaid', feeOnly.display_balance_after.value === '7000', feeOnly.display_balance_after.value);
    assert(
        'fee and discount row split matches allocation',
        Number(feeOnly.payment_allocation.value[0].value.fee_allocation.value) === 1000
        && Number(feeOnly.payment_allocation.value[0].value.discount_allocation.value) === 2000
        && Number(feeOnly.payment_allocation.value[0].value.cash_allocation.value) === 0
    );

    const duplicate = payment({
        customer: 'C900',
        amount: 1000,
        date: '2026-10-03',
        rows: [
            { invoice: '2610-101', allocation: 500, before: 10000 },
            { invoice: '2610-101', allocation: 500, before: 10000 },
        ],
    });
    const duplicateErrors = P.validateRecord(duplicate);
    assert('duplicate invoice allocation is rejected', duplicateErrors.some((text) => text.includes('重複')), duplicateErrors.join(' | '));

    const saved = payments.find((row) => row.payment_no.value === 'P2609-001');
    const openExcludingSelf = P.computeInvoiceOpenBalance(invoices[0], payments, '2');
    const openIncludingSelf = P.computeInvoiceOpenBalance(invoices[0], payments, null);
    assert('saved payment excluded from its own invoice open balance', openExcludingSelf === 929500, String(openExcludingSelf));
    assert('saved payment counted once in current invoice unpaid', openIncludingSelf === 0, String(openIncludingSelf));

    const currentUnpaid = await P.computeCustomerCurrentUnpaid('A700', saved);
    assert('current unpaid includes later invoice and saved allocation', currentUnpaid.invoiceUnpaidTotal === 399300, String(currentUnpaid.invoiceUnpaidTotal));

    const syncPayload = P.buildInvoiceCollectionUpdate(invoices[2], payments);
    assert(
        'App35 sync writes only discount and payment status',
        Object.keys(syncPayload).sort().join(',') === 'discount_amount,payment_status',
        Object.keys(syncPayload).join(',')
    );
    assert('App35 sync marks fully allocated invoice 入金済', syncPayload.payment_status.value === '入金済', syncPayload.payment_status.value);
    assert('issued invoice amount fields are absent from sync payload', !syncPayload.invoice_amount && !syncPayload.balance && !syncPayload.carry_over && !syncPayload.payment_amount);

    const desktop = makeDesktop();
    const created = payment({
        customer: '',
        amount: '',
        last: 0,
        current: 0,
        after: 0,
        rows: [{ invoice: '' }],
    });
    delete created.$id;
    desktop.setRecord(created);
    await fire(desktop, 'app.record.create.show');
    desktop.getRecord().customer_code.value = 'C900';
    await fire(desktop, 'app.record.create.change.customer_code');
    await waitFor(() => desktop.getRecord().display_current_balance.value === '30000', 'new registration balance');
    assert('new registration screen fetches 充当前残高', desktop.getRecord().display_current_balance.value === '30000', desktop.getRecord().display_current_balance.value);
    assert('new registration screen fetches last invoice amount', desktop.getRecord().display_last_invoice_amount.value === '20000', desktop.getRecord().display_last_invoice_amount.value);

    const editRecord = JSON.parse(JSON.stringify(saved));
    desktop.setRecord(editRecord);
    await fire(desktop, 'app.record.edit.show');
    await waitFor(() => desktop.getRecord().payment_allocation.value[0].value.balance_before.value === '929500', 'edit row snapshot');
    assert('editing saved A700 payment keeps frozen last invoice amount', desktop.getRecord().display_last_invoice_amount.value === '929500', desktop.getRecord().display_last_invoice_amount.value);
    assert('editing saved A700 payment keeps frozen 充当前残高', desktop.getRecord().display_current_balance.value === '929500', desktop.getRecord().display_current_balance.value);
    assert('editing saved A700 payment keeps frozen 入金後残高', desktop.getRecord().display_balance_after.value === '0', desktop.getRecord().display_balance_after.value);
    assert('edit show does not write records', desktop.writes.length === 0, JSON.stringify(desktop.writes));

    desktop.getRecord().payment_amount.value = '900000';
    await fire(desktop, 'app.record.edit.change.payment_amount');
    await waitFor(() => desktop.getRecord().writeoff_amount.value === '900000', 'payment amount writeoff');
    assert('payment amount only does not change frozen 充当前残高', desktop.getRecord().display_current_balance.value === '929500', desktop.getRecord().display_current_balance.value);
    assert('payment amount only does not change 入金後残高 while allocation is unchanged', desktop.getRecord().display_balance_after.value === '0', desktop.getRecord().display_balance_after.value);
    assert('payment amount only updates writeoff', desktop.getRecord().writeoff_amount.value === '900000', desktop.getRecord().writeoff_amount.value);

    desktop.getRecord().payment_allocation.value[0].value.allocation_amount.value = '100000';
    await fire(desktop, 'app.record.edit.change.payment_allocation');
    await waitFor(() => desktop.getRecord().display_balance_after.value === '829500', 'allocation change balance after');
    assert('allocation change recalculates 入金後残高 from frozen 充当前残高', desktop.getRecord().display_balance_after.value === '829500', desktop.getRecord().display_balance_after.value);
    assert('allocation change keeps frozen 充当前残高', desktop.getRecord().display_current_balance.value === '929500', desktop.getRecord().display_current_balance.value);
    assert('allocation change keeps frozen last invoice amount', desktop.getRecord().display_last_invoice_amount.value === '929500', desktop.getRecord().display_last_invoice_amount.value);

    const resave = JSON.parse(JSON.stringify(saved));
    desktop.setRecord(resave);
    await fire(desktop, 'app.record.edit.show');
    resave.payment_date.value = '2026-08-01';
    const submitEvent = await fire(desktop, 'app.record.edit.submit');
    assert('resave with no amount change keeps frozen last invoice amount', submitEvent.record.display_last_invoice_amount.value === '929500', submitEvent.record.display_last_invoice_amount.value);
    assert('resave with no amount change keeps frozen 充当前残高', submitEvent.record.display_current_balance.value === '929500', submitEvent.record.display_current_balance.value);
    assert('resave with no amount change keeps frozen 入金後残高', submitEvent.record.display_balance_after.value === '0', submitEvent.record.display_balance_after.value);
    assert('payment date moved earlier does not recalculate frozen balances', submitEvent.record.payment_date.value === '2026-08-01' && submitEvent.record.display_current_balance.value === '929500');
    assert('resave submit does not PUT during calculation', desktop.writes.length === 0, JSON.stringify(desktop.writes));
    assert('resave row balance before excludes this payment once', submitEvent.record.payment_allocation.value[0].value.balance_before.value === '929500', submitEvent.record.payment_allocation.value[0].value.balance_before.value);

    const splitScreen = payment({
        id: '',
        customer: 'C900',
        date: '2026-10-03',
        amount: 30000,
        rows: [
            { invoice: '2610-101', allocation: 10000 },
            { invoice: '2610-102', allocation: 20000 },
        ],
    });
    delete splitScreen.$id;
    desktop.setRecord(splitScreen);
    await fire(desktop, 'app.record.create.show');
    await fire(desktop, 'app.record.create.change.customer_code');
    await waitFor(() => desktop.getRecord().display_current_balance.value === '30000', 'split header balance');
    assert('split payment header 充当前残高 is customer unpaid', desktop.getRecord().display_current_balance.value === '30000', desktop.getRecord().display_current_balance.value);
    await fire(desktop, 'app.record.create.change.payment_allocation');
    await waitFor(() => desktop.getRecord().payment_allocation.value[0].value.balance_before.value === '10000', 'split row snapshot');
    const splitScreenRows = desktop.getRecord().payment_allocation.value;
    assert('split row 1 shows that invoice balance before allocation', splitScreenRows[0].value.balance_before.value === '10000', splitScreenRows[0].value.balance_before.value);
    assert('split row 2 shows that invoice balance before allocation', splitScreenRows[1].value.balance_before.value === '20000', splitScreenRows[1].value.balance_before.value);
    assert('split payment 入金後残高 reflects allocated customer reduction', desktop.getRecord().display_balance_after.value === '0', desktop.getRecord().display_balance_after.value);

    const b003Edit = JSON.parse(JSON.stringify(payments.find((row) => row.$id.value === '39')));
    desktop.setRecord(b003Edit);
    await fire(desktop, 'app.record.edit.show');
    await waitFor(() => desktop.getRecord().display_current_balance.value === '30800', 'B003 frozen balance');
    assert('B003 saved payment edit keeps 30800', desktop.getRecord().display_current_balance.value === '30800' && desktop.getRecord().display_balance_after.value === '0');

    if (failed) {
        console.error('\n' + failed + ' failed');
        process.exit(1);
    }
    console.log('\nAll App21 balance display tests passed');
    console.log(JSON.stringify(results, null, 2));
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
