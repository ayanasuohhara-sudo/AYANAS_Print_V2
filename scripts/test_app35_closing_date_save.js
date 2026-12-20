#!/usr/bin/env node
'use strict';

/**
 * 締日の保存値が App8 / App35 の現行選択肢だけかを確認する。
 * 請求期間の計算は変更していないことも、修正前の結果と照合する。
 * 本番 API は呼ばない。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const PLUGIN_JS = '/tmp/app35-carryover-redeploy-pack-20261220/invoice/js';
const LOCAL_JS = path.join(ROOT, 'local/ayanas-invoice');

const LIVE_OPTIONS = ['１０日', '１５日', '２０日', '３０日', '月末', '都度払い', '10.20.月末'];
const HALF_WIDTH = ['10日', '15日', '20日', '30日'];

let failed = 0;

const assert = (name, cond, detail) => {
    if (cond) {
        console.log('OK  ' + name);
        return;
    }
    failed += 1;
    console.error('FAIL ' + name + (detail ? ' :: ' + detail : ''));
};

const optionMap = (labels) => {
    const options = {};
    labels.forEach((label, index) => {
        options[label] = { label, index: String(index) };
    });
    return options;
};

const loadCalc = ({ invoiceOptions = LIVE_OPTIONS, customerOptions = LIVE_OPTIONS, failFetch = false } = {}) => {
    const sandbox = {
        console,
        document: { getElementById: () => null, addEventListener: () => {} },
        kintone: {
            api: (url, method, body, resolve, reject) => {
                if (method !== 'GET') {
                    reject(new Error('test must stay read-only: ' + method));
                    return;
                }
                if (failFetch) {
                    reject(new Error('fields unavailable'));
                    return;
                }
                const app = Number(body?.app);
                const labels = app === 35 ? invoiceOptions : app === 8 ? customerOptions : [];
                resolve({
                    properties: {
                        closing_date: {
                            type: 'DROP_DOWN',
                            options: optionMap(labels),
                        },
                    },
                });
            },
        },
    };
    sandbox.kintone.api.url = (value) => value;
    sandbox.window = sandbox;
    sandbox.global = sandbox;
    vm.createContext(sandbox);
    for (const file of ['config.js', 'utils.js']) {
        vm.runInContext(fs.readFileSync(path.join(PLUGIN_JS, file), 'utf8'), sandbox, { filename: file });
    }
    vm.runInContext(
        fs.readFileSync(path.join(LOCAL_JS, 'invoice_calc.js'), 'utf8'),
        sandbox,
        { filename: 'invoice_calc.js' }
    );
    return sandbox.InvoiceCalc;
};

const periodSnapshot = (calc) => {
    const cases = [];
    for (const label of ['１０日', '10日', '１５日', '15日', '２０日', '20日', '３０日', '30日', '月末', '都度払い']) {
        const period = calc.resolveClosingPeriod('2026-10', label, label);
        cases.push({
            label,
            periodStart: period.periodStart,
            periodEnd: period.periodEnd,
            executionLabel: period.executionLabel,
            adHoc: !!period.adHoc,
        });
    }
    const triple = {};
    for (const exec of ['１０日', '10日', '２０日', '20日', '月末']) {
        const period = calc.resolveClosingPeriod('2026-10', exec, '10.20.月末');
        triple[exec] = {
            periodStart: period.periodStart,
            periodEnd: period.periodEnd,
            executionLabel: period.executionLabel,
        };
    }
    const jobs = {};
    for (const label of ['10日', '２０日', '30日', '月末', '都度払い']) {
        jobs[label] = calc.resolveBulkJobsForExecution('2026-10', label).map((job) => ({
            executionLabel: job.executionLabel,
            periodStart: job.periodStart,
            periodEnd: job.periodEnd,
            adHoc: !!job.adHoc,
        }));
    }
    return { cases, triple, jobs };
};

const read = (file) => fs.readFileSync(path.join(LOCAL_JS, file), 'utf8');

(async () => {
    const calc = loadCalc();
    const before = JSON.parse(fs.readFileSync('/tmp/closing-period-before.json', 'utf8'));
    const after = periodSnapshot(calc);
    assert(
        'billing period calculation is unchanged',
        JSON.stringify(after) === JSON.stringify(before),
        JSON.stringify(after)
    );

    const expected = {
        '１０日': '１０日',
        '10日': '１０日',
        '１５日': '１５日',
        '15日': '１５日',
        '２０日': '２０日',
        '20日': '２０日',
        '３０日': '３０日',
        '30日': '３０日',
        '月末': '月末',
        '都度払い': '都度払い',
        '10.20.月末': '10.20.月末',
    };

    for (const [input, live] of Object.entries(expected)) {
        const saved = await calc.resolveLiveSavedClosingDate(input);
        assert(
            'save ' + input + ' as ' + live,
            saved === live && LIVE_OPTIONS.includes(saved) && !HALF_WIDTH.includes(saved),
            saved
        );
        const record = calc.buildMonthlyInvoiceRecord({
            customerCode: 'TEST',
            customerName: 'テスト',
            closingYm: '2026-10',
            closingDate: saved,
            billingFrom: '2026-10-01',
            billingTo: '2026-10-31',
            details: [],
            summary: { item_count: 0, qty_total: 0, subtotal: 0, tax: 0, total: 0 },
            invoiceDate: '2026-10-31',
            invoiceNo: '2610-000',
        });
        assert(
            'record closing_date for ' + input,
            record.closing_date.value === live,
            record.closing_date.value
        );
    }

    const dialogOptions = await calc.fetchLiveInvoiceClosingOptions();
    assert(
        'dialog options are live App35 labels',
        JSON.stringify(dialogOptions) === JSON.stringify(LIVE_OPTIONS),
        JSON.stringify(dialogOptions)
    );

    let rejectedHalf = false;
    try {
        await loadCalc({ invoiceOptions: HALF_WIDTH, customerOptions: LIVE_OPTIONS })
            .resolveLiveSavedClosingDate('10日');
    } catch (error) {
        rejectedHalf = /選択肢にありません/.test(error.message);
    }
    assert('half-width App35 option is not saved', rejectedHalf);

    let rejectedMissing = false;
    try {
        await loadCalc({ failFetch: true }).resolveLiveSavedClosingDate('１０日');
    } catch (error) {
        rejectedMissing = /保存しません/.test(error.message);
    }
    assert('missing live options refuses save', rejectedMissing);

    let rejectedUnknown = false;
    try {
        await calc.resolveLiveSavedClosingDate('末日');
    } catch (error) {
        rejectedUnknown = /選択肢にありません/.test(error.message);
    }
    assert('unknown closing day is not saved', rejectedUnknown);

    const bulk = read('bulk_invoice_create.js');
    assert(
        'bulk create saves the live closing date',
        bulk.includes('resolveLiveSavedClosingDate(job.executionLabel)')
            && bulk.includes('closingDate: savedClosingDate')
    );
    assert(
        'bulk create still calculates with executionLabel',
        bulk.includes('const executionLabel = normalizeClosingLabel(closingDate)')
    );

    const general = read('general_delivery_invoice.js');
    assert(
        'general delivery saves the live once label',
        general.includes('resolveLiveSavedClosingDate(CLOSING.ONCE)')
            && general.includes('closingDate: savedClosingDate')
    );

    const imported = read('invoice_import.js');
    assert(
        'import header returns the live closing date',
        (imported.match(/resolveLiveSavedClosingDate/g) || []).length >= 3
            && !imported.includes('closing_date: context.closingDate')
            && !imported.includes('closing_date: closingDate')
    );
    assert(
        'import period still uses normalized context',
        imported.includes('closingDate: execLabel')
    );

    const opening = read('invoice_opening_balance.js');
    assert(
        'opening balance saves the live closing date',
        opening.includes('resolveLiveSavedClosingDate(input?.closingDate)')
            && opening.includes('fetchLiveInvoiceClosingOptions')
            && !opening.includes('InvoiceCreate.CLOSING_OPTIONS')
    );

    const confirm = read('invoice_confirm.js');
    assert(
        'confirm persist saves the live closing date',
        confirm.includes('resolveLiveSavedClosingDate(field.value)')
    );

    const desktop = read('invoice_desktop.js');
    assert(
        'record submit saves the live closing date',
        desktop.includes('resolveLiveSavedClosingDate(closingValue)')
    );

    const index = read('invoice_index.js');
    const schedule = read('invoice_schedule_desktop.js');
    assert(
        'create dialogs list live invoice options',
        index.includes('fetchLiveInvoiceClosingOptions')
            && !index.includes('InvoiceCreate.CLOSING_OPTIONS')
            && schedule.includes('fetchLiveInvoiceClosingOptions')
            && !schedule.includes('InvoiceCreate.CLOSING_OPTIONS')
    );

    const calcSource = read('invoice_calc.js');
    assert(
        'period resolvers still normalize labels',
        calcSource.includes('const label = normalizeClosingLabel(executionLabel);')
            && calcSource.includes('resolveTenClosingPeriod')
            && calcSource.includes('resolveThirtyClosingPeriod')
    );

    const customizeFiles = [
        'customize/payment_create.js',
        'customize/payment_desktop.js',
        'customize/invoice_balance_desktop.js',
    ];
    for (const file of customizeFiles) {
        const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
        assert(
            file + ' does not write closing_date',
            !/closing_date\s*[:=]|closingDate\s*:/.test(source)
        );
    }

    if (failed) {
        console.error(failed + ' failed');
        process.exit(1);
    }
    console.log('all passed');
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
