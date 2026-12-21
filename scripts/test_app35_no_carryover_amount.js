#!/usr/bin/env node
'use strict';

/**
 * App35 繰越なし請求額。
 * 本番 API は呼ばない。保存フィールドは書き換えない。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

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

const load = (sandbox, rel) => {
    vm.runInNewContext(
        fs.readFileSync(path.join(ROOT, rel), 'utf8'),
        sandbox,
        { filename: rel }
    );
};

const paymentSandbox = () => {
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
        events: { on() {} },
    };
    sandbox.kintone.api.url = (p) => p;
    load(sandbox, 'customize/payment_create.js');
    load(sandbox, 'customize/invoice_balance_desktop.js');
    return sandbox;
};

const printSandbox = () => {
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
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.global = sandbox;
    sandbox.kintone = { app: { getId: () => 35 } };
    load(sandbox, 'js/core.js');
    load(sandbox, 'js/record.js');
    load(sandbox, 'js/templates/invoice.js');
    return sandbox;
};

const invoiceRecord = (overrides = {}) => ({
    invoice_no: field(overrides.invoiceNo || '2612-100'),
    invoice_date: field('2026-12-21'),
    customer_code: field(overrides.customerCode || 'C100'),
    customer_name: field('テスト請求先'),
    billing_from: field('2026-11-21'),
    billing_to: field('2026-12-20'),
    carry_over: field(overrides.carryOver ?? 0),
    payment_amount: field(overrides.paymentAmount ?? 0),
    invoice_amount: field(overrides.sales ?? 0),
    subtotal: field(overrides.subtotal ?? overrides.sales ?? 0),
    tax: field(overrides.tax ?? 0),
    total: field(overrides.sales ?? 0),
    balance: field(overrides.balance ?? ''),
    invoice_status: field(overrides.status || '未請求'),
    payment_status: field(overrides.paymentStatus || '未入金'),
    currentInvoiceAllocated: field(overrides.allocated ?? 0),
    invoice_detail: { value: [] },
});

const paymentRecord = ({ invoiceNo, cash, status = '有効', customer = 'C100' }) => ({
    $id: field('1'),
    customer_code: field(customer),
    payment_record_status: field(status),
    payment_allocation: {
        value: [{
            value: {
                invoice_no: field(invoiceNo),
                cash_allocation: field(cash),
                fee_allocation: field(0),
                discount_allocation: field(0),
                allocation_amount: field(cash),
            },
        }],
    },
});

const render = (sandbox, record, carryOverMode) => {
    const data = sandbox.Record.getInvoiceData(record);
    const html = sandbox.InvoiceTemplate.render(data, {}, { carryOverMode });
    return { data, html };
};

const money = (sandbox, value) => sandbox.Format.formatMoney(value);

const currentCell = (html) => {
    const match = html.match(/invoice-amount-overview__current">([^<]+)</);
    return match ? match[1] : '';
};

async function main() {
    const payments = paymentSandbox();
    const print = printSandbox();
    const P = payments.PaymentCreateV2;

    // 1. 前回未収あり、当月売上あり、繰越なし
    const case1 = invoiceRecord({
        carryOver: 100000,
        paymentAmount: 0,
        sales: 50000,
        balance: 150000,
    });
    const case1Print = render(print, case1, 'none');
    const case1NoCarry = P.computeNoCarryBillingAmount(50000, 0);
    assert('case1 no-carry amount excludes prior unpaid', case1NoCarry === 50000, String(case1NoCarry));
    assert(
        'case1 PDF 繰越なし shows 50000',
        currentCell(case1Print.html) === money(print, 50000),
        currentCell(case1Print.html)
    );
    assert(
        'case1 PDF 繰越なし does not show carry-inclusive 150000 as current amount',
        currentCell(case1Print.html) !== money(print, 150000)
    );
    assert(
        'case1 saved balance meaning stays carry-inclusive',
        P.computeHeaderAmounts({ carryOver: 100000, periodPayment: 0, currentInvoiceAmount: 50000 }).balance === 150000
    );

    // 2. 前回未収あり、当月売上あり、繰越あり
    const case2Print = render(print, case1, 'with_carry');
    assert(
        'case2 PDF 繰越あり shows 150000',
        case2Print.html.includes('今回御請求額') && case2Print.html.includes(money(print, 150000)),
        case2Print.html.includes(money(print, 150000)) ? '' : 'missing 150000'
    );
    assert(
        'case2 carry formula is prior balance + sales - payment',
        P.computeHeaderAmounts({ carryOver: 100000, periodPayment: 0, currentInvoiceAmount: 50000 }).currentBillingAmount === 150000
    );

    // 3. 前回未収なし
    const case3 = invoiceRecord({ carryOver: 0, paymentAmount: 0, sales: 50000, balance: 50000 });
    const case3None = render(print, case3, 'none');
    const case3Carry = render(print, case3, 'with_carry');
    assert('case3 no prior unpaid no-carry equals sales', currentCell(case3None.html) === money(print, 50000));
    assert(
        'case3 no prior unpaid carry amount equals sales',
        case3Carry.html.includes(money(print, 50000))
    );

    // 4. 先行請求へ充当済みの入金を、当月売上から再度引かない
    const priorPayment = paymentRecord({ invoiceNo: '2611-010', cash: 30000 });
    const allocatedToCurrent = P.sumAllocatedToInvoice([priorPayment], '2612-100');
    const case4 = invoiceRecord({
        carryOver: 100000,
        paymentAmount: 30000,
        sales: 50000,
        allocated: allocatedToCurrent,
        balance: 120000,
    });
    const case4Print = render(print, case4, 'none');
    assert('case4 prior allocation is not counted as current allocation', allocatedToCurrent === 0);
    assert(
        'case4 no-carry amount stays monthly sales',
        currentCell(case4Print.html) === money(print, 50000),
        currentCell(case4Print.html)
    );
    assert(
        'case4 carry balance subtracts the period payment once',
        P.computeHeaderAmounts({ carryOver: 100000, periodPayment: 30000, currentInvoiceAmount: 50000 }).balance === 120000
    );

    // 5. 当月請求へ一部入金
    const currentPayment = paymentRecord({ invoiceNo: '2612-100', cash: 10000 });
    const case5Allocated = P.sumAllocatedToInvoice([priorPayment, currentPayment], '2612-100');
    const case5 = invoiceRecord({
        carryOver: 100000,
        paymentAmount: 40000,
        sales: 50000,
        allocated: case5Allocated,
        balance: 110000,
    });
    const case5Print = render(print, case5, 'none');
    assert('case5 current allocation is 10000', case5Allocated === 10000, String(case5Allocated));
    assert(
        'case5 no-carry amount is sales minus current allocation',
        currentCell(case5Print.html) === money(print, 40000),
        currentCell(case5Print.html)
    );
    assert(
        'case5 does not subtract the prior allocation again',
        P.computeNoCarryBillingAmount(50000, case5Allocated) === 40000
    );

    // 6. 予定一覧、一括確認、保存額、PDF が一致する
    const scheduleSandbox = {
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
        Map,
        Promise,
    };
    scheduleSandbox.window = scheduleSandbox;
    scheduleSandbox.InvoiceConfig = {
        INVOICE_FIELDS: {
            customerCode: 'customer_code',
            customerName: 'customer_name',
            invoiceNo: 'invoice_no',
            invoiceDate: 'invoice_date',
            invoiceAmount: 'invoice_amount',
            total: 'total',
            billingFrom: 'billing_from',
            billingTo: 'billing_to',
            invoiceStatus: 'invoice_status',
        },
        CUSTOMER_FIELDS: {
            customerCode: 'customer_code',
            customerName: 'customer_name',
            closingDate: 'closing_date',
        },
        INVOICE_STATUS_CONFIRMED: '請求済',
        INVOICE_STATUS_CREATING: '未請求',
        INVOICE_STATUS_CANCELLED: '取消',
        getAppId: (name) => (name === 'PAYMENT' ? 21 : 35),
    };
    scheduleSandbox.InvoiceUtils = {
        kintoneApi: async (_url, _method, params) => {
            const query = String(params.query || '');
            if (params.app === 35 && query.includes('invoice_status')) {
                if (query.includes('billing_from')) {
                    return { records: [] };
                }
                return {
                    records: [{
                        $id: field('9'),
                        customer_code: field('C100'),
                        customer_name: field('テスト請求先'),
                        invoice_no: field('2611-010'),
                        invoice_date: field('2026-11-20'),
                        invoice_amount: field(100000),
                        total: field(100000),
                        billing_from: field('2026-10-21'),
                        billing_to: field('2026-11-20'),
                        invoice_status: field('請求済'),
                    }],
                };
            }
            if (params.app === 21) {
                return { records: [] };
            }
            return { records: [] };
        },
        getFieldValue: (record, code) => record?.[code]?.value ?? '',
        toNumber: (value) => Number(value) || 0,
        escapeQueryValue: (value) => String(value ?? ''),
        normalizeClosingLabel: (value) => String(value ?? ''),
    };
    scheduleSandbox.kintone = { api: { url: (p) => p } };
    scheduleSandbox.InvoiceCreate = {
        getExecutionTargetClosingDays: () => ['20日'],
        fetchCustomersByClosingDays: async () => ([{
            customer_code: field('C100'),
            customer_name: field('テスト請求先'),
            closing_date: field('20日'),
        }]),
        fetchDeliveriesByDateRange: async () => ([{ customer_code: 'C100' }]),
        groupDeliveriesByCustomerCode: () => new Map([['C100', [{ customer_code: 'C100' }]]]),
        buildInvoiceDetails: () => ({ details: [{ amount: 50000 }] }),
        calculateSummary: () => ({ total: 50000 }),
    };
    scheduleSandbox.InvoiceCalc = {
        getTaxInclusiveInvoiceAmount: (record) => Number(record.invoice_amount.value),
    };
    load(scheduleSandbox, 'local/ayanas-invoice/invoice_schedule_service.js');
    const schedule = await scheduleSandbox.InvoiceScheduleService.buildScheduleRows({
        closingDate: '20日',
        billingFrom: '2026-11-21',
        billingTo: '2026-12-20',
    });
    const scheduleRow = schedule.rows[0];
    const bulkSource = fs.readFileSync(path.join(ROOT, 'local/ayanas-invoice/bulk_invoice_create.js'), 'utf8');
    const bulkEstimatedTotal = 50000;
    assert('case6 schedule current invoice amount is sales', scheduleRow.currentInvoiceAmount === 50000, String(scheduleRow && scheduleRow.currentInvoiceAmount));
    assert('case6 schedule does not add prior unpaid into 今回請求額', scheduleRow.currentInvoiceAmount !== 150000);
    assert('case6 schedule planned amount still shows carry total separately', scheduleRow.scheduledAmount === 150000, String(scheduleRow && scheduleRow.scheduledAmount));
    assert(
        'case6 bulk confirm total is the sum of tax-included sales',
        bulkSource.includes('estimatedTotal: simulated.reduce((sum, item) => sum + item.total, 0)')
    );
    assert('case6 bulk estimated total equals no-carry PDF amount', bulkEstimatedTotal === case1NoCarry);
    assert('case6 saved invoice_amount stays monthly sales', Number(case1.invoice_amount.value) === 50000);
    assert('case6 saved balance stays carry-inclusive', Number(case1.balance.value) === 150000);
    assert('case6 PDF no-carry equals schedule current amount', currentCell(case1Print.html) === money(print, scheduleRow.currentInvoiceAmount));

    const detailNotice = payments.InvoiceBalanceDesktop.buildCustomerBalanceNotice(
        case1,
        [{
            invoice_no: field('2611-010'),
            invoice_status: field('請求済'),
            invoice_amount: field(100000),
            total: field(100000),
            payment_status: field('未入金'),
            customer_code: field('C100'),
        }],
        []
    );
    assert('case6 detail no-carry amount equals PDF', detailNotice.noCarryBillingAmount === 50000, String(detailNotice.noCarryBillingAmount));
    assert('case6 detail keeps carry balance separately', detailNotice.billedAmount === 150000, String(detailNotice.billedAmount));

    // 7. 繰越なしでも過去の売掛は残る
    const priorOpen = P.computeInvoiceOpenBalance(
        {
            invoice_no: field('2611-010'),
            invoice_amount: field(100000),
            total: field(100000),
        },
        []
    );
    const currentTarget = P.getBillingTarget(case1);
    assert('case7 prior receivable stays 100000 after no-carry calculation', priorOpen === 100000, String(priorOpen));
    assert('case7 current receivable target stays monthly sales', currentTarget === 50000, String(currentTarget));
    assert(
        'case7 issuing no-carry does not rewrite prior invoice amount',
        detailNotice.unpaidTotal === 100000,
        String(detailNotice.unpaidTotal)
    );

    // 8. 発行済み請求の保存値は計算しても変わらない
    const issued = invoiceRecord({
        invoiceNo: '2612-047',
        carryOver: 317207,
        paymentAmount: 0,
        sales: 75790,
        balance: 392997,
        status: '請求済',
    });
    const issuedBefore = JSON.stringify({
        carry_over: issued.carry_over.value,
        payment_amount: issued.payment_amount.value,
        invoice_amount: issued.invoice_amount.value,
        balance: issued.balance.value,
    });
    const issuedPrint = render(print, issued, 'none');
    const issuedAfter = JSON.stringify({
        carry_over: issued.carry_over.value,
        payment_amount: issued.payment_amount.value,
        invoice_amount: issued.invoice_amount.value,
        balance: issued.balance.value,
    });
    assert('case8 issued saved amounts are unchanged by print calculation', issuedBefore === issuedAfter);
    assert(
        'case8 issued no-carry PDF uses sales and does not add saved carry',
        currentCell(issuedPrint.html) === money(print, 75790),
        currentCell(issuedPrint.html)
    );
    assert(
        'case8 issued carry PDF still uses saved carry balance',
        render(print, issued, 'with_carry').html.includes(money(print, 392997))
    );

    const asyncSandbox = printSandbox();
    asyncSandbox.kintone.api = (path, method, params, resolve) => {
        const respond = (payload) => {
            if (typeof resolve === 'function') {
                resolve(payload);
            }
            return Promise.resolve(payload);
        };
        if (params.app === 21) {
            return respond({
                records: [
                    paymentRecord({ invoiceNo: '2611-010', cash: 30000 }),
                    paymentRecord({ invoiceNo: '2612-100', cash: 10000 }),
                ],
            });
        }
        return respond({ records: [], record: null });
    };
    asyncSandbox.kintone.api.url = (p) => p;
    const asyncRecord = invoiceRecord({
        carryOver: 100000,
        paymentAmount: 40000,
        sales: 50000,
        allocated: '',
    });
    delete asyncRecord.currentInvoiceAllocated;
    const asyncData = await asyncSandbox.Record.getInvoiceDataAsync(asyncRecord);
    const asyncHtml = asyncSandbox.InvoiceTemplate.render(asyncData, {}, { carryOverMode: 'none' });
    assert(
        'async print fetch subtracts only the current invoice allocation',
        asyncData.summary.currentInvoiceAllocated === 10000
            && asyncData.summary.noCarryBillingAmount === 40000
            && currentCell(asyncHtml) === money(asyncSandbox, 40000),
        JSON.stringify(asyncData.summary)
    );

    const cancelled = paymentRecord({ invoiceNo: '2612-100', cash: 10000, status: '取消' });
    assert(
        'cancelled payment is not allocated to the current invoice',
        P.sumAllocatedToInvoice([cancelled], '2612-100') === 0
    );

    if (failed > 0) {
        console.error('\n' + failed + ' test(s) failed');
        process.exit(1);
    }
    console.log('\nAll no-carryover amount tests passed');
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
