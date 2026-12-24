#!/usr/bin/env node
'use strict';

/**
 * App35 繰越の反映前確認。
 * 保存済みフィクスチャだけを使い、本番 API は呼ばない。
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
    carry_over: field(row.carry),
    payment_amount: field(row.pay),
    discount_amount: field(row.discount),
    balance: field(row.balance),
    payment_status: field(row.payStatus),
    billing_from: field(row.from),
    billing_to: field(row.to),
    subtotal: field(row.total),
    tax: field(0),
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

const makeSandbox = (appId) => {
    const handlers = [];
    const sets = [];
    const puts = [];
    let currentRecord = null;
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
        setTimeout: (fn) => {
            fn();
            return 0;
        },
        clearTimeout,
        alert() {},
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.global = sandbox;
    sandbox.document = {
        body: { appendChild() {} },
        getElementById: () => null,
        createElement: () => ({
            style: {},
            appendChild() {},
            setAttribute() {},
            addEventListener() {},
            textContent: '',
        }),
        querySelector: () => null,
        addEventListener() {},
    };
    sandbox.kintone = {
        app: {
            getId: () => appId,
            record: {
                get: () => ({ record: currentRecord }),
                set: ({ record }) => {
                    sets.push(JSON.parse(JSON.stringify(record)));
                    if (currentRecord) {
                        Object.assign(currentRecord, record);
                    }
                },
                getHeaderMenuSpaceElement: () => null,
                getSpaceElement: () => null,
            },
        },
        events: {
            on(types, handler) {
                handlers.push({ types: [].concat(types), handler });
            },
        },
        api: async (url, method, body) => {
            if (method === 'PUT') {
                puts.push(JSON.parse(JSON.stringify(body)));
                return {};
            }
            const query = String(body?.query || '');
            let records = body?.app === 21 ? payments : invoices;
            const code = /customer_code = "([^"]+)"/.exec(query);
            if (code) {
                records = records.filter((row) => row.customer_code.value === code[1]);
            }
            const no = /invoice_no = "([^"]+)"/.exec(query);
            if (no) {
                records = records.filter((row) => row.invoice_no.value === no[1]);
            }
            if (/invoice_status in/.test(query)) {
                if (/"確定"|"作成中"/.test(query)) {
                    throw new Error('The item of "確定" does not exist in the "請求状態" field.');
                }
                records = records.filter((row) => row.invoice_status.value === '請求済');
            }
            return { records, record: records[0] };
        },
    };
    sandbox.kintone.api.url = (p) => p;
    return {
        sandbox,
        handlers,
        sets,
        puts,
        setRecord(record) {
            currentRecord = record;
        },
    };
};

const load = (sandbox, rel) => {
    vm.runInNewContext(
        fs.readFileSync(path.join(ROOT, rel), 'utf8'),
        sandbox,
        { filename: rel }
    );
};

const loadAbsolute = (sandbox, filePath) => {
    vm.runInNewContext(
        fs.readFileSync(filePath, 'utf8'),
        sandbox,
        { filename: filePath }
    );
};

const pluginPaymentDesktopPath = path.join(ROOT, 'local/ayanas-invoice/payment_desktop.js');

const app35 = makeSandbox(35);
load(app35.sandbox, 'customize/payment_create.js');
const P = app35.sandbox.PaymentCreateV2;

const snapshotFor = (code, billingFrom, billingTo, excludeInvoiceNo, invoiceAmount) => (
    P.computeStatementSnapshot(invoicesOf(code), paymentsOf(code), {
        customerCode: code,
        billingFrom,
        billingTo,
        excludeInvoiceNo: excludeInvoiceNo || '',
        invoiceAmount: invoiceAmount || 0,
    })
);

// 1. B003 blank allocation stays unallocated for the customer and period
{
    const pay = paymentByNo('P2610-014');
    const invoiceNo = String(pay.payment_allocation.value[0].value.invoice_no.value || '').trim();
    assert('P2610-014 allocation invoice number is blank', invoiceNo === '');
    assert('P2610-014 customer is B003', pay.customer_code.value === 'B003');
    assert('P2610-014 date is 2026-10-16', pay.payment_date.value === '2026-10-16');
    assert('P2610-014 writeoff is 30800', Number(pay.writeoff_amount.value) === 30800);

    const next = snapshotFor('B003', '2026-10-17', '2026-10-17', '', 0);
    assert('B003 next period counts blank payment as unallocated', next.unallocatedBefore === 30800);
    assert('B003 next carry offsets unpaid and unallocated', next.carryOver === 0);
    assert(
        'B003 blank payment is not settled onto 2610-025',
        next.prior.some((row) => row.invoiceNo === '2610-025' && row.settled === 0 && row.unpaid === 30800)
    );

    const otherCustomer = P.computeStatementSnapshot(invoicesOf('A336'), payments, {
        customerCode: 'A336',
        billingFrom: '2026-10-17',
        billingTo: '2026-10-17',
        excludeInvoiceNo: '',
        invoiceAmount: 0,
    });
    assert(
        'B003 blank payment is not counted for another customer',
        otherCustomer.unallocatedBefore === 0
    );

    const beforePaymentPeriod = snapshotFor('B003', '2026-10-16', '2026-10-16', '2610-025', 0);
    assert(
        'payment dated on the invoice day is outside the prior cutoff of that same day',
        beforePaymentPeriod.unallocatedBefore === 0
    );
}

// 2. B003 30,800 is not allocated twice onto 2610-025
{
    const open = P.computeInvoiceOpenBalance(invoiceByNo('2610-025'), paymentsOf('B003'));
    const settled = P.aggregateInvoiceFromPayments(paymentsOf('B003'), '2610-025');
    assert('2610-025 settled allocation stays 0', settled.allocation === 0);
    assert('2610-025 unpaid stays 30800', open === 30800);

    const doubledPayments = paymentsOf('B003').concat(paymentsOf('B003'));
    const doubled = P.computeStatementSnapshot(invoicesOf('B003'), doubledPayments, {
        customerCode: 'B003',
        billingFrom: '2026-10-17',
        billingTo: '2026-10-17',
        excludeInvoiceNo: '',
        invoiceAmount: 0,
    });
    assert(
        'single B003 payment is not counted twice in the fixture',
        snapshotFor('B003', '2026-10-17', '2026-10-17', '', 0).unallocatedBefore === 30800
    );
    assert(
        'only a duplicated payment array would double the unallocated amount',
        doubled.unallocatedBefore === 61600 && doubled.carryOver === 30800 - 61600
    );

    const editRecord = JSON.parse(JSON.stringify(paymentByNo('P2610-014')));
    const changed = P.autoFillAllocationIfEmpty(editRecord);
    assert('blank allocated payment is not auto-filled again', changed === false);
    assert(
        'blank allocation invoice number stays blank after auto-fill check',
        String(editRecord.payment_allocation.value[0].value.invoice_no.value || '').trim() === ''
    );
    assert(
        'blank allocation amount stays 30800 after auto-fill check',
        Number(editRecord.payment_allocation.value[0].value.allocation_amount.value) === 30800
    );
    assert(
        'collectInvoiceNosFromRecord ignores the blank B003 row',
        P.collectInvoiceNosFromRecord(paymentByNo('P2610-014')).length === 0
    );
}

// 3. A336 P2609-008 stays on 2608-065 only
{
    const pay = paymentByNo('P2609-008');
    assert('P2609-008 allocation invoice is 2608-065', pay.payment_allocation.value[0].value.invoice_no.value === '2608-065');
    assert('P2609-008 writeoff is 53900', Number(pay.writeoff_amount.value) === 53900);
    assert(
        '2608-065 receives the 53900 allocation once',
        P.aggregateInvoiceFromPayments(paymentsOf('A336'), '2608-065').allocation === 53900
    );
    assert(
        '2610-006 does not receive the 53900 allocation',
        P.aggregateInvoiceFromPayments(paymentsOf('A336'), '2610-006').allocation === 214830
    );
    const october = snapshotFor('A336', '2026-10-01', '2026-10-31', '', 0);
    const prior065 = october.prior.find((row) => row.invoiceNo === '2608-065');
    assert('October prior 2608-065 unpaid is 0', prior065 && prior065.unpaid === 0 && prior065.settled === 53900);
    assert(
        'P2609-008 is not also treated as unallocated',
        october.unallocatedBefore === 0
    );
}

// 4. A336 2610-006 saved amounts stay unchanged
{
    const latest = invoiceByNo('2610-006');
    assert('2610-006 saved carry is 53900', Number(latest.carry_over.value) === 53900);
    assert('2610-006 saved payment is 214830', Number(latest.payment_amount.value) === 214830);
    assert('2610-006 saved invoice amount is 214830', Number(latest.invoice_amount.value) === 214830);
    assert('2610-006 saved balance is 53900', Number(latest.balance.value) === 53900);

    const issued = JSON.parse(JSON.stringify(latest));
    P.applyInvoiceHeaderRefreshToRecord(issued, { carryOver: 0, paymentAmount: 53900 });
    assert(
        'refresh apply does not change 2610-006 saved amounts',
        issued.carry_over.value === '53900'
            && issued.payment_amount.value === '214830'
            && issued.invoice_amount.value === '214830'
            && issued.balance.value === '53900'
    );
}

// 5. Issued invoices do not rewrite saved values from display, recalc, or plugin load
(async () => {
    load(app35.sandbox, 'customize/invoice_balance_desktop.js');
    const issued025 = JSON.parse(JSON.stringify(invoiceByNo('2610-025')));
    const issued006 = JSON.parse(JSON.stringify(invoiceByNo('2610-006')));

    const refreshed025 = await P.refreshInvoiceHeaderFromPayments(issued025, { excludeInvoiceNo: '2610-025' });
    const refreshed006 = await P.refreshInvoiceHeaderFromPayments(issued006, { excludeInvoiceNo: '2610-006' });
    assert(
        'issued 2610-025 refresh keeps saved amounts',
        refreshed025.carryOver === 0
            && refreshed025.paymentAmount === 0
            && issued025.balance.value === '30800'
            && issued025.invoice_amount.value === '30800'
    );
    assert(
        'issued 2610-006 refresh keeps saved amounts',
        refreshed006.carryOver === 53900
            && refreshed006.paymentAmount === 214830
            && issued006.balance.value === '53900'
    );

    const fire = async (type, record) => {
        app35.setRecord(record);
        for (const item of app35.handlers) {
            if (item.types.includes(type)) {
                await item.handler({ type, record, recordId: record.$id.value });
            }
        }
    };
    const setsBefore = app35.sets.length;
    await fire('app.record.detail.show', JSON.parse(JSON.stringify(issued025)));
    await fire('app.record.edit.show', JSON.parse(JSON.stringify(issued006)));
    assert('issued screen display does not call record.set', app35.sets.length === setsBefore);

    const pluginHandlers = [];
    const pluginPuts = [];
    const pluginSandbox = makeSandbox(35);
    pluginSandbox.sandbox.kintone.events.on = (types, handler) => {
        pluginHandlers.push({ types: [].concat(types), handler });
    };
    pluginSandbox.sandbox.kintone.api = async (url, method, body) => {
        if (method === 'PUT') {
            pluginPuts.push(JSON.parse(JSON.stringify(body)));
            return {};
        }
        return { records: [], record: issued006 };
    };
    pluginSandbox.sandbox.InvoiceConfig = {
        INVOICE_FIELDS: {
            invoiceNo: 'invoice_no',
            invoiceStatus: 'invoice_status',
            invoiceAmount: 'invoice_amount',
            total: 'total',
            carryOver: 'carry_over',
            paymentAmount: 'payment_amount',
            balance: 'balance',
            customerCode: 'customer_code',
            billingFrom: 'billing_from',
            billingTo: 'billing_to',
        },
        INVOICE_STATUS_CONFIRMED: '請求済',
        INVOICE_STATUS_CANCELLED: '取消',
        PAYMENT_FIELDS: { invoiceNo: 'invoice_no', paymentAmount: 'payment_amount', fee: 'fee' },
        getAppId: (name) => (name === 'PAYMENT' ? 21 : 35),
    };
    pluginSandbox.sandbox.InvoiceUtils = {
        kintoneApi: async (url, method, body) => pluginSandbox.sandbox.kintone.api(url, method, body),
        getFieldValue: (record, code) => (record && record[code] ? record[code].value : ''),
        toNumber: (value) => {
            const number = Number(value);
            return Number.isFinite(number) ? number : 0;
        },
        escapeQueryValue: (value) => String(value ?? ''),
    };
    pluginSandbox.sandbox.InvoiceCreate = {
        getInvoiceAppId: () => 35,
        INVOICE_FIELDS: pluginSandbox.sandbox.InvoiceConfig.INVOICE_FIELDS,
        validateInvoiceBeforeSave: () => [],
        assignInvoiceNoForSave: async () => '2610-006',
    };
    pluginSandbox.sandbox.InvoicePermission = {
        assertAddRecord: async () => {},
        assertEditSubmit: async () => {},
    };
    pluginSandbox.sandbox.PaymentCreateV2 = P;
    load(pluginSandbox.sandbox, 'local/ayanas-invoice/invoice_header_refresh.js');
    load(pluginSandbox.sandbox, 'local/ayanas-invoice/invoice_desktop.js');

    const header = await pluginSandbox.sandbox.InvoiceHeaderRefresh.compute('A336', {
        excludeInvoiceNo: '2610-006',
        billingFrom: '2026-09-01',
        billingTo: '2026-09-30',
        invoiceAmount: 214830,
    });
    assert(
        'plugin header refresh computes September amounts without writing the issued record',
        header.carryOver === 53900 && header.paymentAmount === 53900 && pluginPuts.length === 0
    );

    const desktopRecord = JSON.parse(JSON.stringify(issued006));
    for (const item of pluginHandlers) {
        if (item.types.includes('app.record.detail.show') || item.types.includes('app.record.edit.show')) {
            await item.handler({ type: item.types[0], record: desktopRecord, recordId: '150' });
        }
    }
    assert(
        'plugin desktop load does not rewrite issued saved amounts',
        desktopRecord.carry_over.value === '53900'
            && desktopRecord.payment_amount.value === '214830'
            && desktopRecord.invoice_amount.value === '214830'
            && desktopRecord.balance.value === '53900'
            && pluginPuts.length === 0
    );

    const collection = P.buildInvoiceCollectionUpdate(issued006, paymentsOf('A336'));
    assert(
        'App21 sync payload does not include saved statement fields',
        collection.carry_over === undefined
            && collection.payment_amount === undefined
            && collection.invoice_amount === undefined
            && collection.balance === undefined
    );

    // 6. Unissued invoice creation uses the saved fixture
    const b003Next = snapshotFor('B003', '2026-10-17', '2026-10-17', '', 0);
    const a336Sept = snapshotFor('A336', '2026-09-01', '2026-09-30', '2610-006', 214830);
    const a336Oct = snapshotFor('A336', '2026-10-01', '2026-10-31', '', 0);
    assert('fixture B003 unissued next carry is 0', b003Next.carryOver === 0 && b003Next.paymentAmount === 0);
    assert('fixture B003 unissued next billing is 0', b003Next.currentBillingAmount === 0 && b003Next.balance === 0);
    assert('fixture A336 September carry is 53900', a336Sept.carryOver === 53900);
    assert('fixture A336 September period payment is 53900', a336Sept.paymentAmount === 53900);
    assert('fixture A336 September billing is 214830', a336Sept.currentBillingAmount === 214830);
    assert('fixture A336 October carry is 214830', a336Oct.carryOver === 214830);
    assert('fixture A336 October period payment is 214830', a336Oct.paymentAmount === 214830);
    assert('fixture A336 October billing is 0', a336Oct.currentBillingAmount === 0);

    const draft = {
        invoice_status: field('作成中'),
        invoice_no: field(''),
        customer_code: field('B003'),
        billing_from: field('2026-10-17'),
        billing_to: field('2026-10-17'),
        invoice_amount: field(0),
        total: field(0),
        carry_over: field(1),
        payment_amount: field(1),
        balance: field(1),
    };
    const draftRefresh = await P.refreshInvoiceHeaderFromPayments(draft, { excludeInvoiceNo: '' });
    assert(
        'unissued B003 create refresh writes calculated carry and payment',
        draft.carry_over.value === '0'
            && draft.payment_amount.value === '0'
            && draftRefresh.balance === 0
    );

    const payload = {
        invoice_amount: field(0),
        total: field(0),
        carry_over: field(0),
        payment_amount: field(0),
        balance: field(0),
    };
    const applied = P.applyInvoiceHeaderRefreshToRestPayload(payload, a336Oct);
    assert(
        'unissued A336 October payload gets calculated carry and payment',
        applied.payload.carry_over.value === '214830'
            && applied.payload.payment_amount.value === '214830'
            && applied.applied.balance === 0
            && applied.payload.balance === undefined
    );

    // 7. Load order, duplicate events, double execution
    const customizeSrc = fs.readFileSync(path.join(ROOT, 'customize/payment_create.js'), 'utf8');
    const pluginPaySrc = fs.readFileSync(path.join(ROOT, 'local/ayanas-invoice/payment_create.js'), 'utf8');
    assert('customize defines PaymentCreateV2', customizeSrc.includes('PaymentCreateV2'));
    assert('plugin defines PaymentCreate and not PaymentCreateV2', pluginPaySrc.includes('const PaymentCreate') && !pluginPaySrc.includes('PaymentCreateV2'));
    assert(
        'plugin header refresh calls PaymentCreateV2 at compute time',
        fs.readFileSync(path.join(ROOT, 'local/ayanas-invoice/invoice_header_refresh.js'), 'utf8')
            .includes('window.PaymentCreateV2.computeInvoiceHeaderRefresh')
    );

    const balanceHandlers = app35.handlers.filter((item) => item.types.includes('app.record.detail.show'));
    assert('invoice_balance_desktop registers detail.show once', balanceHandlers.length === 1);

    const pluginPayHandlers = pluginHandlers.filter((item) => (
        item.types.includes('app.record.create.submit.success')
        || item.types.includes('app.record.edit.submit.success')
    ));
    assert('plugin invoice_desktop does not register payment submit.success', pluginPayHandlers.length === 0);

    const paymentApp = makeSandbox(21);
    load(paymentApp.sandbox, 'customize/payment_create.js');
    load(paymentApp.sandbox, 'customize/payment_desktop.js');
    const customizeSubmitSuccess = paymentApp.handlers.filter((item) => (
        item.types.includes('app.record.create.submit.success')
    ));
    assert('App21 customize registers payment submit.success once', customizeSubmitSuccess.length === 1);

    const pluginPayment = makeSandbox(35);
    pluginPayment.sandbox.PaymentCreate = {
        getPaymentAppId: () => 21,
        readInvoiceNoFromUrl: () => '',
    };
    pluginPayment.sandbox.InvoiceConfig = {
        PAYMENT_FIELDS: { invoiceNo: 'invoice_no', paymentNo: 'payment_no', paymentDate: 'payment_date', paymentAmount: 'payment_amount', fee: 'fee' },
    };
    pluginPayment.sandbox.InvoiceUtils = {
        getFieldValue: (record, code) => (record && record[code] ? record[code].value : ''),
    };
    assert('carryover plugin payment_desktop.js is available for the load check', fs.existsSync(pluginPaymentDesktopPath));
    loadAbsolute(pluginPayment.sandbox, pluginPaymentDesktopPath);
    let pluginPaymentSync = 0;
    pluginPayment.sandbox.PaymentCreate.syncInvoiceAfterPayment = async () => {
        pluginPaymentSync += 1;
    };
    for (const item of pluginPayment.handlers) {
        if (item.types.includes('app.record.create.submit.success')) {
            await item.handler({
                type: 'app.record.create.submit.success',
                record: { invoice_no: { value: '2610-006' } },
                recordId: '30',
            });
        }
    }
    assert('plugin payment desktop does not sync while App35 is open', pluginPaymentSync === 0);

    const pluginOnPaymentApp = makeSandbox(21);
    pluginOnPaymentApp.sandbox.PaymentCreate = {
        getPaymentAppId: () => 21,
        syncInvoiceAfterPayment: async () => {
            pluginOnPaymentApp.syncCount = (pluginOnPaymentApp.syncCount || 0) + 1;
        },
    };
    pluginOnPaymentApp.sandbox.InvoiceConfig = {
        PAYMENT_FIELDS: { invoiceNo: 'invoice_no', paymentNo: 'payment_no', paymentDate: 'payment_date', paymentAmount: 'payment_amount', fee: 'fee' },
    };
    pluginOnPaymentApp.sandbox.InvoiceUtils = {
        getFieldValue: (record, code) => (record && record[code] ? record[code].value : ''),
    };
    loadAbsolute(pluginOnPaymentApp.sandbox, pluginPaymentDesktopPath);
    for (const item of pluginOnPaymentApp.handlers) {
        if (item.types.includes('app.record.create.submit.success')) {
            await item.handler({
                type: 'app.record.create.submit.success',
                record: { invoice_no: { value: '' } },
                recordId: '39',
            });
        }
    }
    assert(
        'plugin payment sync does not run for a blank header invoice number',
        !pluginOnPaymentApp.syncCount
    );

    // 8. Print pack display matches App35 calculation
    const printSandbox = {
        console, Number, String, Array, Object, Math, JSON, Date, Error, RegExp,
        parseInt, parseFloat, isNaN, undefined,
    };
    printSandbox.window = printSandbox;
    printSandbox.kintone = { app: { getId: () => 35 } };
    load(printSandbox, 'js/core.js');
    load(printSandbox, 'js/record.js');
    load(printSandbox, 'js/templates/invoice.js');

    const renderCarry = (record) => {
        const data = printSandbox.Record.getInvoiceData(record);
        const html = printSandbox.InvoiceTemplate.render(data, {}, { carryOverMode: 'with_carry' });
        return { data, html };
    };
    const money = (value) => printSandbox.Format.formatMoney(value);
    const htmlHasCarry = (html, label, value) => html.includes(label) && html.includes(money(value));

    const b003Saved = renderCarry(invoiceByNo('2610-025'));
    assert('print B003 saved previous is 0', b003Saved.data.summary.carryOver === 0);
    assert('print B003 saved payment is 0', b003Saved.data.summary.paymentAmount === 0);
    assert('print B003 saved current billing is 30800', b003Saved.data.summary.currentBillingAmount === 30800);
    assert('print B003 HTML shows current billing 30800', htmlHasCarry(b003Saved.html, '今回御請求金額', 30800));

    const b003NextRecord = {
        invoice_no: field('2610-900'),
        invoice_date: field('2026-10-17'),
        customer_code: field('B003'),
        customer_name: field('道明寺天満宮'),
        carry_over: field(b003Next.carryOver),
        payment_amount: field(b003Next.paymentAmount),
        invoice_amount: field(0),
        subtotal: field(0),
        tax: field(0),
        total: field(0),
        invoice_detail: { value: [] },
    };
    const b003NextPrint = renderCarry(b003NextRecord);
    assert(
        'print B003 next invoice matches App35 billing 0',
        b003NextPrint.data.summary.currentBillingAmount === b003Next.currentBillingAmount
            && b003NextPrint.data.summary.carryOver === b003Next.carryOver
            && b003NextPrint.data.summary.paymentAmount === b003Next.paymentAmount
    );

    const a336Saved = renderCarry(invoiceByNo('2610-006'));
    const savedBalance = P.computeHeaderAmounts({
        carryOver: 53900,
        periodPayment: 214830,
        currentInvoiceAmount: 214830,
    });
    assert('print A336 saved previous is 53900', a336Saved.data.summary.carryOver === 53900);
    assert('print A336 saved payment is 214830', a336Saved.data.summary.paymentAmount === 214830);
    assert(
        'print A336 saved current billing matches saved App35 balance',
        a336Saved.data.summary.currentBillingAmount === savedBalance.currentBillingAmount
            && a336Saved.data.summary.currentBillingAmount === 53900
    );
    assert('print A336 saved HTML shows payment 214830', htmlHasCarry(a336Saved.html, '御入金額', 214830));
    assert('print A336 saved HTML shows current billing 53900', htmlHasCarry(a336Saved.html, '今回御請求金額', 53900));

    const a336SeptRecord = {
        invoice_no: field('2610-006'),
        invoice_date: field('2026-10-01'),
        customer_code: field('A336'),
        customer_name: field('有）松川調整所　奈良店こだなや'),
        carry_over: field(a336Sept.carryOver),
        payment_amount: field(a336Sept.paymentAmount),
        invoice_amount: field(214830),
        subtotal: field(195300),
        tax: field(19530),
        total: field(214830),
        invoice_detail: { value: [] },
    };
    const a336SeptPrint = renderCarry(a336SeptRecord);
    assert(
        'print A336 September recalculation matches App35 billing 214830',
        a336SeptPrint.data.summary.carryOver === a336Sept.carryOver
            && a336SeptPrint.data.summary.paymentAmount === a336Sept.paymentAmount
            && a336SeptPrint.data.summary.currentBillingAmount === a336Sept.currentBillingAmount
    );
    assert('print A336 September HTML shows payment 53900', htmlHasCarry(a336SeptPrint.html, '御入金額', 53900));
    assert('print A336 September HTML shows current billing 214830', htmlHasCarry(a336SeptPrint.html, '今回御請求金額', 214830));

    const a336OctRecord = {
        invoice_no: field('2611-900'),
        invoice_date: field('2026-11-01'),
        customer_code: field('A336'),
        customer_name: field('有）松川調整所　奈良店こだなや'),
        carry_over: field(a336Oct.carryOver),
        payment_amount: field(a336Oct.paymentAmount),
        invoice_amount: field(0),
        subtotal: field(0),
        tax: field(0),
        total: field(0),
        invoice_detail: { value: [] },
    };
    const a336OctPrint = renderCarry(a336OctRecord);
    assert(
        'print A336 October next invoice matches App35 billing 0',
        a336OctPrint.data.summary.currentBillingAmount === a336Oct.currentBillingAmount
            && a336OctPrint.data.summary.carryOver === 214830
            && a336OctPrint.data.summary.paymentAmount === 214830
    );

    if (failed > 0) {
        console.error('\n' + failed + ' test(s) failed');
        process.exit(1);
    }
    console.log('\nAll carryover predeploy checks passed');
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
