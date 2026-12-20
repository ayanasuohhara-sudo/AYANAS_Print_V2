#!/usr/bin/env node
'use strict';

/**
 * 繰越コードの検索値が、本番ドロップダウンに存在する値だけかを確認する。
 * 本番 API は呼ばない。画面確認は scripts/verify_carryover_status_query_readonly.py。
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

const LIVE_APP35_STATUS = ['未請求', '請求済', '取消'];
const LIVE_APP8_CLOSING = ['１０日', '１５日', '２０日', '３０日', '月末', '都度払い', '10.20.月末'];

const makePaymentSandbox = () => {
    const handlers = [];
    const queries = [];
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
        window: null,
        kintone: {
            app: {
                getId: () => 21,
                record: {
                    get: () => ({ record: {} }),
                    set: () => {},
                },
            },
            events: {
                on(types, handler) {
                    handlers.push({ types: [].concat(types), handler });
                },
            },
            api: async (url, method, body) => {
                const query = String(body?.query || '');
                queries.push({ app: body?.app, query, method });
                if (method !== 'GET') {
                    throw new Error('test must stay read-only: ' + method);
                }
                if (/"確定"|"作成中"/.test(query)) {
                    throw new Error('The item of "確定" does not exist in the "請求状態" field.');
                }
                return { records: [], record: {} };
            },
        },
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.global = sandbox;
    sandbox.kintone.api.url = (p) => p;
    return { sandbox, handlers, queries };
};

const load = (sandbox, rel) => {
    vm.runInNewContext(
        fs.readFileSync(path.join(ROOT, rel), 'utf8'),
        sandbox,
        { filename: rel }
    );
};

(async () => {
    const payment = makePaymentSandbox();
    load(payment.sandbox, 'customize/payment_create.js');
    const P = payment.sandbox.PaymentCreateV2;
    const condition = P.buildBilledInvoiceStatusCondition();

    assert('payment_create version is 2.1.2', P.VERSION === '2.1.2');
    assert('billed query uses only 請求済', condition === 'invoice_status in ("請求済")', condition);
    assert('billed query does not include 確定', !condition.includes('確定'));
    assert('billed query does not include 作成中', !condition.includes('作成中'));
    assert(
        'query statuses are live App35 options',
        P.QUERY_BILLED_INVOICE_STATUSES.every((status) => LIVE_APP35_STATUS.includes(status))
    );
    assert('in-memory billed check still accepts 請求済', P.isBilledInvoiceStatus('請求済'));
    assert('未請求 is not billed', !P.isBilledInvoiceStatus('未請求'));
    assert('取消 is not billed', !P.isBilledInvoiceStatus('取消'));

    await P.fetchBilledInvoicesForCustomer('B003');
    await P.fetchLastBilledInvoiceForCustomer('B003');
    const statusQueries = payment.queries.filter((item) => item.query.includes('invoice_status'));
    assert('App35 billed searches ran', statusQueries.length >= 2, String(statusQueries.length));
    assert(
        'App35 billed searches use only live options',
        statusQueries.every((item) => (
            item.app === 35
            && item.query.includes('invoice_status in ("請求済")')
            && !item.query.includes('確定')
            && !item.query.includes('作成中')
        )),
        JSON.stringify(statusQueries)
    );

    load(payment.sandbox, 'customize/payment_desktop.js');
    const successHandlers = payment.handlers.filter((item) => (
        item.types.includes('app.record.create.submit.success')
        || item.types.includes('app.record.edit.submit.success')
    ));
    assert('payment save-success event is registered once', successHandlers.length === 1, String(successHandlers.length));

    const desktopSrc = fs.readFileSync(path.join(ROOT, 'customize/payment_desktop.js'), 'utf8');
    const successRegistrations = desktopSrc.match(/kintone\.events\.on\(\[\s*'app\.record\.create\.submit\.success'/g) || [];
    assert(
        'payment_desktop.js registers the save-success handler once',
        successRegistrations.length === 1,
        String(successRegistrations.length)
    );

    const pluginFiles = [
        'local/ayanas-invoice/invoice_header_refresh.js',
        'local/ayanas-invoice/invoice_calc.js',
        'local/ayanas-invoice/invoice_import.js',
        'local/ayanas-invoice/invoice_confirm.js',
        'local/ayanas-invoice/payment_create.js',
        'local/ayanas-invoice/bulk_invoice_create.js',
        'local/ayanas-invoice/invoice_recreate.js',
        'local/ayanas-invoice/invoice_desktop.js',
        'local/ayanas-invoice/general_delivery_invoice.js',
        'customize/invoice_balance_desktop.js',
        'customize/payment_desktop.js',
        'js/record.js',
        'js/layout.js',
        'js/templates/invoice.js',
    ];
    pluginFiles.forEach((rel) => {
        const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        const queryLines = src.split('\n').filter((line) => /invoice_status|closing_date/.test(line) && / in /.test(line));
        const bad = queryLines.filter((line) => /確定|作成中|"10日"|"15日"|"20日"|"30日"/.test(line));
        assert(rel + ' query lines do not use missing dropdown values', bad.length === 0, bad.join(' | '));
    });

    const headerSrc = fs.readFileSync(path.join(ROOT, 'local/ayanas-invoice/invoice_header_refresh.js'), 'utf8');
    assert(
        'invoice header refresh queries confirmed status constant, not literal 確定',
        headerSrc.includes('invoiceStatus} in ("${escapeQueryValue(INVOICE_STATUS_CONFIRMED)}")')
        && !headerSrc.includes('invoice_status in ("確定")')
    );

    const queries = [];
    const calcSandbox = {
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
        window: null,
        kintone: {
            api: {
                url: (p) => p,
            },
        },
        InvoiceConfig: {
            TAX_RATE: 0.1,
            PAYMENT_STATUS_UNPAID: '未入金',
            PAYMENT_STATUS_PARTIAL: '一部入金',
            PAYMENT_STATUS_PAID: '入金済',
            COLLECTION_STATUS_UNCOLLECTED: '未回収',
            COLLECTION_STATUS_PARTIAL: '一部回収',
            COLLECTION_STATUS_COLLECTED: '回収済',
            CLOSING_OPTIONS: ['10日', '15日', '20日', '30日', '月末', '都度払い', '10.20.月末'],
            CLOSING_EXECUTION_TARGETS: {},
            CLOSING: {},
            INVOICE_VALIDATION_MESSAGES: {},
            CUSTOMER_FIELDS: { customerCode: 'customer_code', customerName: 'customer_name', closingDate: 'closing_date' },
            DELIVERY_FIELDS: {},
            DELIVERY_DETAIL_FIELDS: {},
            INVOICE_FIELDS: {},
            INVOICE_DETAIL_FIELDS: {},
            getAppId: () => 8,
        },
        InvoiceUtils: {
            kintoneApi: async (url, method, body) => {
                queries.push({ url, method, body });
                if (String(url).includes('/form/fields')) {
                    return {
                        properties: {
                            closing_date: {
                                options: Object.fromEntries(LIVE_APP8_CLOSING.map((label, index) => [label, { label, index }])),
                            },
                        },
                    };
                }
                const query = String(body?.query || '');
                if (/"10日"|"15日"|"20日"|"30日"/.test(query)) {
                    throw new Error('The item of "10日" does not exist in the "締日" field.');
                }
                return { records: [] };
            },
            getFieldValue: () => '',
            toNumber: (value) => Number(value) || 0,
            pad2: (value) => String(value).padStart(2, '0'),
            formatDate: () => '',
            parseClosingYm: () => null,
            getLastDayOfMonth: () => 31,
            shiftMonth: () => ({ year: 2026, month: 1 }),
            addDaysToDate: () => '',
            normalizeClosingLabel: (label) => String(label ?? '')
                .trim()
                .replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xFEE0)),
            clampDayToMonth: (year, month, day) => day,
            formatToday: () => '',
            formatClosingYmFromDate: () => '',
            parseDateOnly: () => null,
            escapeQueryValue: (value) => String(value).replace(/"/g, '\\"'),
            fetchCustomerClosingOptions: async () => ['10日', '15日', '20日', '30日'],
        },
    };
    calcSandbox.window = calcSandbox;
    calcSandbox.self = calcSandbox;
    load(calcSandbox, 'local/ayanas-invoice/invoice_calc.js');
    await calcSandbox.InvoiceCalc.fetchCustomersByClosingDays(['10日', '30日']);
    const closingQueries = queries.filter((item) => String(item.body?.query || '').includes('closing_date in'));
    assert('closing-date search ran', closingQueries.length === 1, String(closingQueries.length));
    assert(
        'closing-date search uses live full-width options',
        closingQueries[0]
        && closingQueries[0].body.query.includes('"１０日"')
        && closingQueries[0].body.query.includes('"３０日"')
        && !/"10日"|"30日"/.test(closingQueries[0].body.query),
        closingQueries[0] && closingQueries[0].body.query
    );

    if (failed) {
        console.error('\n' + failed + ' failed');
        process.exit(1);
    }
    console.log('\nAll status-query fix tests passed');
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
