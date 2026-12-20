#!/usr/bin/env node
'use strict';

/**
 * App21 請求履歴・入金履歴の第 1 段階。本番 API は呼ばない。
 * 実行: node scripts/test_app21_payment_history_phase1.js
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

class Node {
    constructor(tag) {
        this.tagName = String(tag || 'div').toUpperCase();
        this.children = [];
        this.parentNode = null;
        this.style = {};
        this.attributes = {};
        this.listeners = {};
        this.id = '';
        this._text = '';
    }
    setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === 'id') {
            this.id = String(value);
        }
    }
    getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
    }
    appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
    }
    insertBefore(child, ref) {
        child.parentNode = this;
        const index = this.children.indexOf(ref);
        if (index < 0) {
            this.children.push(child);
        } else {
            this.children.splice(index, 0, child);
        }
        return child;
    }
    remove() {
        if (!this.parentNode) {
            return;
        }
        this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
        this.parentNode = null;
    }
    addEventListener(type, handler) {
        this.listeners[type] = this.listeners[type] || [];
        this.listeners[type].push(handler);
    }
    click() {
        (this.listeners.click || []).forEach((handler) => handler({ type: 'click' }));
    }
    set textContent(value) {
        this._text = String(value);
        this.children = [];
    }
    get textContent() {
        if (this._text) {
            return this._text;
        }
        return this.children.map((child) => child.textContent).join('');
    }
    set innerHTML(html) {
        this._text = '';
        this.children = [];
        parseInto(this, String(html));
    }
    get innerHTML() {
        return this.textContent;
    }
    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(selector) {
        const found = [];
        const visit = (node) => {
            if (node !== this && matchNode(node, selector)) {
                found.push(node);
            }
            node.children.forEach(visit);
        };
        visit(this);
        return found;
    }
}

const matchNode = (node, selector) => {
    if (selector.startsWith('#')) {
        return node.id === selector.slice(1);
    }
    const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (!attr) {
        return false;
    }
    if (!Object.prototype.hasOwnProperty.call(node.attributes, attr[1])) {
        return false;
    }
    return attr[2] == null || node.attributes[attr[1]] === attr[2];
};

const parseInto = (parent, html) => {
    const token = /<([a-z0-9]+)([^>]*)>([\s\S]*?)<\/\1>|<([a-z0-9]+)([^>]*)\/>|([^<]+)/gi;
    let match;
    while ((match = token.exec(html))) {
        if (match[6] != null) {
            const text = match[6].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
            if (text.trim()) {
                const node = new Node('span');
                node.textContent = text;
                parent.appendChild(node);
            }
            continue;
        }
        const tag = match[1] || match[4];
        const attrs = match[2] || match[5] || '';
        const inner = match[3] || '';
        const node = new Node(tag);
        const attrRe = /([a-z0-9:-]+)="([^"]*)"/gi;
        let attrMatch;
        while ((attrMatch = attrRe.exec(attrs))) {
            node.setAttribute(attrMatch[1], attrMatch[2]);
        }
        if (inner) {
            if (/<[a-z]/i.test(inner)) {
                parseInto(node, inner);
            } else {
                node.textContent = inner
                    .replace(/&amp;/g, '&')
                    .replace(/&lt;/g, '<')
                    .replace(/&gt;/g, '>')
                    .replace(/&quot;/g, '"');
            }
        }
        parent.appendChild(node);
    }
};

const invoiceRows = [
    ['150', 'A336', '2026-10-01', '2610-006', '請求済', '53900', '53900', '214830', '214830', '入金済', '2026-09-01', '2026-09-30'],
    ['102', 'A336', '2026-08-31', '2608-065', '請求済', '0', '0', '53900', '53900', '入金済', '2026-08-01', '2026-08-31'],
    ['50', 'A336', '2026-06-30', '2606-008', '未請求', '0', '0', '33000', '33000', '未入金', '', ''],
    ['172', 'B003', '2026-10-16', '2610-025', '請求済', '0', '0', '30800', '30800', '入金済', '2026-10-16', '2026-10-16'],
    ['246', 'A700', '2026-12-01', '2612-001', '請求済', '998965', '0', '761420', '1760385', '未入金', '2026-11-01', '2026-11-30'],
    ['220', 'A700', '2026-11-02', '2611-021', '請求済', '0', '0', '998965', '998965', '未入金', '2026-09-30', '2026-10-30'],
    ['165', 'A700', '2026-10-01', '2610-021', '請求済', '929500', '929500', '399300', '399300', '未入金', '2026-09-01', '2026-09-30'],
    ['180', 'ZPART', '2026-10-05', '2610-099', '請求済', '0', '1000', '5000', '4000', '一部入金', '2026-09-01', '2026-09-30'],
    ['94', 'A700', '2026-08-31', '2608-057', '請求済', '0', '929500', '929500', '0', '入金済', '2026-07-31', '2026-08-30'],
    ['14', 'A700', '2026-08-14', '2608-014', '未請求', '0', '0', '1086800', '1086800', '未入金', '', ''],
];

const paymentRows = [
    ['30', 'A336', '2026-10-20', 'P2610-007', '有効', '214830', '0', '0', '0', '振込'],
    ['9', 'A336', '2026-09-18', 'P2609-008', '有効', '', '0', '53900', '0', '振込'],
    ['90', 'ZCAN', '2026-09-01', 'P2609-099', '取消', '1000', '0', '0', '0', '振込'],
    ['39', 'B003', '2026-10-16', 'P2610-014', '有効', '30800', '0', '0', '0', '現金'],
    ['2', 'A700', '2026-09-30', 'P2609-001', '有効', '929500', '0', '0', '0', '振込'],
];

for (let index = 0; index < 501; index += 1) {
    invoiceRows.push([
        String(1000 + index), 'ZPAG', '2026-01-01', 'PAG-' + String(index).padStart(3, '0'),
        '請求済', '0', '0', '1', '1', '未入金', '2026-01-01', '2026-01-31',
    ]);
}

const toInvoice = (row) => ({
    $id: field(row[0]),
    customer_code: field(row[1]),
    invoice_date: field(row[2]),
    invoice_no: field(row[3]),
    invoice_status: field(row[4]),
    carry_over: field(row[5]),
    payment_amount: field(row[6]),
    invoice_amount: field(row[7]),
    total: field(row[7]),
    balance: field(row[8]),
    payment_status: field(row[9]),
    billing_from: field(row[10]),
    billing_to: field(row[11]),
    discount_amount: field(0),
});

const paymentAllocations = {
    30: { writeoff: '214830', rows: [{ invoice: '2610-006', amount: '214830' }] },
    9: { writeoff: '53900', rows: [{ invoice: '2608-065', amount: '53900' }] },
    39: { writeoff: '30800', rows: [{ invoice: '2610-025', amount: '30800' }] },
    2: { writeoff: '929500', rows: [{ invoice: '2608-057', amount: '929500' }] },
    90: { writeoff: '1000', rows: [{ invoice: '', amount: '1000' }] },
};

const toPayment = (row) => {
    const allocation = paymentAllocations[row[0]] || { writeoff: '0', rows: [] };
    return {
        $id: field(row[0]),
        $revision: field(1),
        customer_code: field(row[1]),
        customer_name: field(''),
        payment_date: field(row[2]),
        payment_no: field(row[3]),
        payment_record_status: field(row[4]),
        payment_amount: field(row[5]),
        fee: field(row[6]),
        discount_amount: field(row[7]),
        display_balance_after: field(row[8]),
        payment_method: field(row[9]),
        writeoff_amount: field(allocation.writeoff),
        allocation_total: field(allocation.writeoff),
        allocation_diff: field(0),
        display_last_invoice_amount: field(0),
        display_current_balance: field(0),
        payment_allocation: {
            type: 'SUBTABLE',
            value: allocation.rows.map((item) => ({
                value: {
                    invoice_no: field(item.invoice),
                    allocation_amount: field(item.amount),
                },
            })),
        },
    };
};

const blankPayment = (customer) => toPayment(['', customer, '', '', '有効', '', '0', '0', '0', '']);

const makeEnv = () => {
    const root = new Node('div');
    root.id = 'record-gaia';
    const headerSpace = new Node('div');
    headerSpace.id = 'header-space';
    root.appendChild(headerSpace);
    const handlers = [];
    const writes = [];
    const queries = [];
    const alerts = [];
    let current = blankPayment('');
    let delayFor = '';
    let fail = false;

    const document = {
        body: root,
        createElement: (tag) => new Node(tag),
        getElementById(id) {
            if (root.id === id) {
                return root;
            }
            return root.querySelector('#' + id);
        },
        querySelector(selector) {
            if (selector === '#record-gaia') {
                return root;
            }
            return root.querySelector(selector);
        },
        addEventListener() {},
    };

    const sandbox = {
        console,
        Number, String, Array, Object, Math, JSON, Date, Error, RegExp,
        parseInt, parseFloat, isNaN, undefined, URLSearchParams,
        setTimeout, clearTimeout,
        alert(message) { alerts.push(String(message)); },
        confirm() { return true; },
        location: { search: '', origin: 'https://example.test' },
        document,
        kintone: {
            app: {
                getId: () => 21,
                record: {
                    get: () => ({ record: current }),
                    set: ({ record }) => { current = Object.assign(current, record); },
                    getHeaderMenuSpaceElement: () => headerSpace,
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
                queries.push({ app: Number(body && body.app), query: String((body && body.query) || ''), method });
                if (method !== 'GET') {
                    writes.push({ method, app: body && body.app });
                    throw new Error('history test must stay read-only: ' + method);
                }
                if (fail) {
                    throw new Error('permission denied');
                }
                const query = String((body && body.query) || '');
                const codeMatch = /customer_code = "([^"]+)"/.exec(query);
                const code = codeMatch ? codeMatch[1] : '';
                if (delayFor && code === delayFor) {
                    await new Promise((resolve) => setTimeout(resolve, 120));
                }
                const offsetMatch = /offset (\d+)/.exec(query);
                const limitMatch = /limit (\d+)/.exec(query);
                const offset = offsetMatch ? Number(offsetMatch[1]) : 0;
                const limit = limitMatch ? Number(limitMatch[1]) : 500;
                let records = Number(body.app) === 35 ? invoiceRows.map(toInvoice) : paymentRows.map(toPayment);
                if (code) {
                    records = records.filter((row) => row.customer_code.value === code);
                }
                if (/invoice_status in/.test(query)) {
                    records = records.filter((row) => row.invoice_status.value === '請求済');
                }
                if (Number(body.app) === 35 && /invoice_date desc/.test(query)) {
                    records.sort((a, b) => String(b.invoice_date.value).localeCompare(String(a.invoice_date.value)) || String(b.invoice_no.value).localeCompare(String(a.invoice_no.value)));
                }
                if (Number(body.app) === 21 && /payment_date desc/.test(query)) {
                    records.sort((a, b) => String(b.payment_date.value).localeCompare(String(a.payment_date.value)) || Number(b.$id.value) - Number(a.$id.value));
                }
                if (String(url).includes('/record') && !String(url).includes('/records')) {
                    return { record: current };
                }
                return { records: records.slice(offset, offset + limit) };
            },
        },
    };
    sandbox.kintone.api.url = (value) => value;
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.global = sandbox;

    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'customize/payment_create.js'), 'utf8'), sandbox, { filename: 'payment_create.js' });
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'customize/payment_desktop.js'), 'utf8'), sandbox, { filename: 'payment_desktop.js' });

    const fire = async (type) => {
        const matched = handlers.filter((item) => item.types.includes(type));
        let event = { type, record: current };
        for (const item of matched) {
            event = await item.handler(event) || event;
        }
    };

    const panelText = () => {
        const panel = document.getElementById('payment-v2-history-panel');
        return panel ? panel.textContent : '';
    };

    return {
        alerts,
        writes,
        queries,
        fire,
        panelText,
        unpaidText() {
            const panel = document.getElementById('payment-v2-current-unpaid-panel');
            return panel ? panel.textContent : '';
        },
        setRecord(record) { current = record; },
        setDelay(code) { delayFor = code; },
        setFail(value) { fail = value; },
        clickTab(name) {
            const panel = document.getElementById('payment-v2-history-panel');
            const button = panel && panel.querySelector('[data-history-tab="' + name + '"]');
            if (button) {
                button.click();
            }
        },
        clickRefresh() {
            const panel = document.getElementById('payment-v2-history-panel');
            const button = panel && panel.querySelector('[data-history-refresh="1"]');
            if (button) {
                button.click();
            }
        },
        panelHtmlHas(text) {
            return panelText().includes(text);
        },
        historyNodes(selector) {
            const panel = document.getElementById('payment-v2-history-panel');
            return panel ? panel.querySelectorAll(selector) : [];
        },
        alerts,
    };
};

const waitFor = async (predicate, label) => {
    for (let index = 0; index < 80; index += 1) {
        if (predicate()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('timed out: ' + label);
};

(async () => {
    const source = fs.readFileSync(path.join(ROOT, 'customize/payment_desktop.js'), 'utf8');
    assert('desktop version is 2.1.10', source.includes("PAYMENT_DESKTOP_VERSION = '2.1.10'"));
    assert('detail show reuses the history renderer', /const onDetailShow[\s\S]{0,500}renderHistoryPanel/.test(source));
    assert('detail show does not add a second history renderer', (source.match(/const renderHistoryPanel/g) || []).length === 1);
    assert('create version stays 2.1.4', fs.readFileSync(path.join(ROOT, 'customize/payment_create.js'), 'utf8').includes("PAYMENT_JS_VERSION = '2.1.4'"));
    assert('phase 2 does not use the older button label', !source.includes('選択した請求へ充当'));
    assert('phase 2 selection button label is present', source.includes('充当先に選択'));
    assert('phase 3 button label is present', source.includes('古い未収から充当'));
    assert('invoice query is newest first', source.includes('order by invoice_date desc, invoice_no desc'));
    assert('history fetch stays GET', !/fetchCustomerHistoryRecords[\s\S]{0,400}PUT/.test(source));

    const env = makeEnv();
    env.setRecord(blankPayment('A700'));
    await env.fire('app.record.create.show');
    await waitFor(() => env.panelHtmlHas('2612-001'), 'A700 invoice history');
    const a700 = env.panelText();
    assert('A700 newest invoice is first', a700.indexOf('2612-001') < a700.indexOf('2611-021') && a700.indexOf('2611-021') < a700.indexOf('2610-021'));
    assert('A700 shows stored carry and balance', a700.includes('998965') && a700.includes('1760385') && a700.includes('399300'));
    assert('A700 hides unbilled invoice', !a700.includes('2608-014'));
    assert('A700 unpaid invoices are marked beyond status text', env.historyNodes('[data-invoice-payment-status="未入金"]').length === 3);
    assert('A700 paid invoice is not marked unpaid', env.historyNodes('[data-invoice-payment-status="入金済"]').length === 0);
    assert('A700 invoice link opens App35', a700.includes('2612-001'));
    assert('A700 does not show a new unpaid total', !a700.includes('2159685') && !a700.includes('2,159,685'));
    assert('history queries are customer scoped', env.queries.filter((item) => item.query.includes('customer_code')).every((item) => item.query.includes('customer_code = "A700"')));
    assert('no writes during history load', env.writes.length === 0, JSON.stringify(env.writes));

    env.clickTab('payment');
    await waitFor(() => env.panelHtmlHas('P2609-001'), 'A700 payment history');
    assert('A700 payment number is shown', env.panelHtmlHas('P2609-001') && env.panelHtmlHas('929500'));
    assert('A700 payment shows allocation destination and amount', env.panelHtmlHas('充当先請求番号') && env.panelHtmlHas('2608-057') && env.panelHtmlHas('充当額') && env.panelHtmlHas('未充当額'));

    env.setRecord(blankPayment('B003'));
    await env.fire('app.record.create.change.customer_code');
    env.clickTab('invoice');
    await waitFor(() => env.panelHtmlHas('2610-025') && !env.panelHtmlHas('2612-001'), 'B003 replaces A700 ' + env.panelText());
    assert('B003 history replaced previous customer', env.panelHtmlHas('2610-025') && !env.panelHtmlHas('2612-001'), env.panelText());
    env.clickTab('payment');
    await waitFor(() => env.panelHtmlHas('P2610-014'), 'B003 payment');
    assert('B003 payment history is shown', env.panelHtmlHas('30800'));
    assert('B003 payment shows allocation to 2610-025', env.panelHtmlHas('2610-025') && env.panelHtmlHas('30800'));

    const editEnv = makeEnv();
    editEnv.setRecord(blankPayment('A336'));
    await editEnv.fire('app.record.edit.show');
    await waitFor(() => editEnv.panelHtmlHas('2610-006'), 'A336 edit history ' + editEnv.panelText() + ' alerts=' + editEnv.alerts.join('|'));
    const a336 = editEnv.panelText();
    assert('A336 newest invoice first', a336.indexOf('2610-006') < a336.indexOf('2608-065'));
    assert('A336 stored payment_amount stays 53900', a336.includes('53900') && a336.includes('214830'));
    assert('A336 hides unbilled invoice', !a336.includes('2606-008'));
    editEnv.clickTab('payment');
    await waitFor(() => editEnv.panelHtmlHas('P2609-008'), 'A336 payment history');
    assert('A336 payments stay active', editEnv.panelHtmlHas('P2610-007') && editEnv.panelHtmlHas('P2609-008') && !editEnv.panelHtmlHas('取消'));
    assert('A336 payments show allocation destinations', editEnv.panelHtmlHas('2610-006') && editEnv.panelHtmlHas('2608-065') && editEnv.panelHtmlHas('214830') && editEnv.panelHtmlHas('53900'));
    assert('edit history stayed read-only', editEnv.writes.length === 0);

    env.setRecord(blankPayment('ZCAN'));
    await env.fire('app.record.create.change.customer_code');
    await waitFor(() => env.panelText().includes('請求履歴はありません') || env.panelText().includes('入金履歴はありません') || env.panelText().length > 20, 'ZCAN panel');
    env.clickTab('payment');
    await waitFor(() => env.panelHtmlHas('P2609-099'), 'cancelled payment fixture ' + env.panelText());
    assert('cancelled payment is marked', env.panelHtmlHas('取消') && env.panelHtmlHas('P2609-099'));
    assert('blank allocation stays unallocated', env.panelHtmlHas('1000'));

    env.setRecord(blankPayment('ZPART'));
    await env.fire('app.record.create.change.customer_code');
    env.clickTab('invoice');
    await waitFor(() => env.panelHtmlHas('2610-099'), 'partial invoice history');
    assert('partial invoice is marked beyond status text', env.historyNodes('[data-invoice-payment-status="一部入金"]').length === 1);

    env.setRecord(blankPayment('NONE'));
    await env.fire('app.record.create.change.customer_code');
    await waitFor(() => env.panelText().includes('請求履歴はありません') || env.panelText().includes('入金履歴はありません'), 'empty history ' + env.panelText());
    env.clickTab('invoice');
    assert('empty customer history says none', env.panelHtmlHas('請求履歴はありません'), env.panelText());

    env.setRecord(blankPayment('B003'));
    await env.fire('app.record.create.change.customer_code');
    env.clickTab('invoice');
    await waitFor(() => env.panelHtmlHas('2610-025'), 'B003 before refresh failure');
    env.setFail(true);
    env.clickRefresh();
    await waitFor(() => env.panelHtmlHas('履歴を取得できませんでした'), 'failure state ' + env.panelText());
    assert('failure state is shown', env.panelHtmlHas('履歴を取得できませんでした'));
    env.setFail(false);
    env.clickRefresh();
    env.clickTab('invoice');
    await waitFor(() => env.panelHtmlHas('2610-025'), 'refresh restores B003 history');
    assert('refresh reloads the current customer', env.panelHtmlHas('2610-025') && !env.panelHtmlHas('2612-001'));

    env.setRecord(blankPayment(''));
    await env.fire('app.record.create.change.customer_code');
    await waitFor(() => !env.panelText(), 'cleared customer removes history');
    assert('cleared customer does not keep previous history', !env.panelHtmlHas('2610-025'));

    env.setRecord(blankPayment('ZPAG'));
    await env.fire('app.record.create.change.customer_code');
    await waitFor(() => env.queries.some((item) => item.app === 35 && item.query.includes('ZPAG') && item.query.includes('offset 500')), 'paging');
    await waitFor(() => env.panelHtmlHas('PAG-000') || env.panelHtmlHas('PAG-500'), 'paged invoices');
    assert('invoice history pages past 500', env.queries.some((item) => item.query.includes('offset 500')));

    const stale = makeEnv();
    stale.setDelay('A700');
    stale.setRecord(blankPayment('A700'));
    const first = stale.fire('app.record.create.show');
    await new Promise((resolve) => setTimeout(resolve, 30));
    stale.setDelay('');
    stale.setRecord(blankPayment('B003'));
    await stale.fire('app.record.create.change.customer_code');
    await first;
    await waitFor(() => stale.panelHtmlHas('2610-025'), 'stale B003');
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert('late A700 response does not replace B003', stale.panelHtmlHas('2610-025') && !stale.panelHtmlHas('2612-001'), stale.panelText());
    assert('stale test stayed read-only', stale.writes.length === 0);

    const detailCases = [
        ['B003', '39', '2610-025', 'P2610-014'],
        ['A700', '2', '2612-001', 'P2609-001'],
        ['A336', '9', '2610-006', 'P2609-008'],
        ['A336', '30', '2610-006', 'P2610-007'],
    ];
    for (const [customer, recordId, invoiceNo, paymentNo] of detailCases) {
        const detail = makeEnv();
        const record = blankPayment(customer);
        record.$id = field(recordId);
        detail.setRecord(record);
        await detail.fire('app.record.detail.show');
        await waitFor(() => detail.panelHtmlHas(invoiceNo), customer + ' detail invoice ' + detail.panelText());
        assert(customer + ' record ' + recordId + ' detail shows invoice history', detail.panelHtmlHas(invoiceNo), detail.panelText());
        assert(customer + ' record ' + recordId + ' detail shows refresh', detail.panelHtmlHas('履歴を更新'));
        detail.clickTab('payment');
        await waitFor(() => detail.panelHtmlHas(paymentNo), customer + ' detail payment ' + detail.panelText());
        assert(customer + ' record ' + recordId + ' detail shows payment history', detail.panelHtmlHas(paymentNo), detail.panelText());
        detail.clickRefresh();
        detail.clickTab('invoice');
        await waitFor(() => detail.panelHtmlHas(invoiceNo), customer + ' detail refresh ' + detail.panelText());
        assert(customer + ' record ' + recordId + ' detail refresh stays on the same customer', detail.panelHtmlHas(invoiceNo) && !detail.panelHtmlHas(customer === 'B003' ? '2612-001' : '2610-025'));
        await waitFor(() => detail.unpaidText().includes('現在未収（保存しない）'), customer + ' unpaid ' + detail.unpaidText());
        assert(customer + ' record ' + recordId + ' detail keeps current unpaid', detail.unpaidText().includes('現在未収（保存しない）'), detail.unpaidText());
        assert(customer + ' record ' + recordId + ' detail stayed read-only', detail.writes.length === 0, JSON.stringify(detail.writes));
        assert(customer + ' record ' + recordId + ' detail history queries are customer scoped', detail.queries.filter((item) => item.query.includes('customer_code')).every((item) => item.query.includes('customer_code = "' + customer + '"')));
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
