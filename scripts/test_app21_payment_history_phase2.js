#!/usr/bin/env node
'use strict';

/**
 * App21 請求履歴から既存の充当明細へ入れる第 2 段階。本番 API は呼ばない。
 * 実行: node scripts/test_app21_payment_history_phase2.js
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
    ['172', 'B003', '2026-10-16', '2610-025', '請求済', '0', '0', '30800', '30800', '入金済', '2026-10-16', '2026-10-16'],
    ['246', 'A700', '2026-12-01', '2612-001', '請求済', '998965', '0', '761420', '1760385', '未入金', '2026-11-01', '2026-11-30'],
    ['220', 'A700', '2026-11-02', '2611-021', '請求済', '0', '0', '998965', '998965', '未入金', '2026-09-30', '2026-10-30'],
    ['165', 'A700', '2026-10-01', '2610-021', '請求済', '929500', '929500', '399300', '399300', '未入金', '2026-09-01', '2026-09-30'],
    ['94', 'A700', '2026-08-31', '2608-057', '請求済', '0', '929500', '929500', '0', '入金済', '2026-07-31', '2026-08-30'],
];

const paymentRows = [
    ['30', 'A336', '2026-10-20', 'P2610-007', '有効', '214830', '0', '0', '0', '振込'],
    ['9', 'A336', '2026-09-18', 'P2609-008', '有効', '', '0', '53900', '0', '振込'],
    ['39', 'B003', '2026-10-16', 'P2610-014', '有効', '30800', '0', '0', '0', '現金'],
    ['2', 'A700', '2026-09-30', 'P2609-001', '有効', '929500', '0', '0', '0', '振込'],
];

const paymentAllocations = {
    30: { writeoff: '214830', rows: [{ invoice: '2610-006', amount: '214830' }] },
    9: { writeoff: '53900', rows: [{ invoice: '2608-065', amount: '53900' }] },
    39: { writeoff: '30800', rows: [{ invoice: '2610-025', amount: '30800' }] },
    2: { writeoff: '929500', rows: [{ invoice: '2608-057', amount: '929500' }] },
};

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
});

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
            value: allocation.rows.map((item, index) => ({
                id: String(index + 1),
                value: {
                    invoice_no: field(item.invoice),
                    invoice_record_id: field(''),
                    allocation_amount: field(item.amount),
                    cash_allocation: field(item.amount),
                    fee_allocation: field(0),
                    discount_allocation: field(0),
                    balance_before: field(item.amount),
                },
            })),
        },
    };
};

const blankPayment = (customer) => {
    const record = toPayment(['', customer, '', '', '有効', '', '0', '0', '0', '']);
    record.payment_allocation = {
        type: 'SUBTABLE',
        value: [{
            value: {
                invoice_no: field(''),
                invoice_record_id: field(''),
                allocation_amount: field(''),
                balance_before: field(''),
            },
        }],
    };
    return record;
};

const makeEnv = () => {
    const root = new Node('div');
    root.id = 'record-gaia';
    const headerSpace = new Node('div');
    root.appendChild(headerSpace);
    const handlers = [];
    const writes = [];
    let current = blankPayment('');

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
        alert() {},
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
                if (method !== 'GET') {
                    writes.push({ method, app: body && body.app });
                    throw new Error('phase 2 test must stay read-only: ' + method);
                }
                const query = String((body && body.query) || '');
                const codeMatch = /customer_code = "([^"]+)"/.exec(query);
                const code = codeMatch ? codeMatch[1] : '';
                const offsetMatch = /offset (\d+)/.exec(query);
                const limitMatch = /limit (\d+)/.exec(query);
                const offset = offsetMatch ? Number(offsetMatch[1]) : 0;
                const limit = limitMatch ? Number(limitMatch[1]) : 500;
                let records = Number(body.app) === 35 ? invoiceRows.map(toInvoice) : paymentRows.map(toPayment);
                if (code) {
                    records = records.filter((row) => row.customer_code.value === code);
                }
                if (Number(body.app) === 35 && /invoice_date desc/.test(query)) {
                    records.sort((a, b) => String(b.invoice_date.value).localeCompare(String(a.invoice_date.value)) || String(b.invoice_no.value).localeCompare(String(a.invoice_no.value)));
                }
                if (Number(body.app) === 21 && /payment_date desc/.test(query)) {
                    records.sort((a, b) => String(b.payment_date.value).localeCompare(String(a.payment_date.value)) || Number(b.$id.value) - Number(a.$id.value));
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

    const panel = () => document.getElementById('payment-v2-history-panel');

    return {
        writes,
        fire,
        setRecord(record) { current = record; },
        getRecord() { return current; },
        panelText() { return panel() ? panel().textContent : ''; },
        selectButtons() { return panel() ? panel().querySelectorAll('[data-history-select]') : []; },
        clickSelect(invoiceNo) {
            const button = panel() && panel().querySelector('[data-history-select="' + invoiceNo + '"]');
            if (button) {
                button.click();
            }
            return Boolean(button);
        },
        allocationRows() {
            return (current.payment_allocation && current.payment_allocation.value) || [];
        },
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

const allocatedNos = (env) => env.allocationRows()
    .map((row) => String(row?.value?.invoice_no?.value ?? '').trim())
    .filter(Boolean);

(async () => {
    const source = fs.readFileSync(path.join(ROOT, 'customize/payment_desktop.js'), 'utf8');
    assert('desktop version is 2.1.10', source.includes("PAYMENT_DESKTOP_VERSION = '2.1.10'"));
    assert('create version stays 2.1.4', fs.readFileSync(path.join(ROOT, 'customize/payment_create.js'), 'utf8').includes("PAYMENT_JS_VERSION = '2.1.4'"));
    assert('selection button label is 充当先に選択', source.includes('充当先に選択'));
    assert('phase 3 button label is present', source.includes('古い未収から充当'));
    assert('selection does not call suggestAllocationAmounts', !/selectHistoryInvoice[\s\S]{0,1800}suggestAllocationAmounts/.test(source));

    const b003 = makeEnv();
    b003.setRecord(blankPayment('B003'));
    await b003.fire('app.record.create.show');
    await waitFor(() => b003.panelText().includes('2610-025'), 'B003 history');
    assert('B003 invoice link stays on the history', b003.panelText().includes('2610-025'));
    assert('B003 paid invoice 2610-025 cannot be selected', !b003.clickSelect('2610-025') && b003.panelText().includes('この請求に充当できる未収はありません'), b003.panelText());
    assert('B003 selection did not write a record', b003.writes.length === 0);

    const a336 = makeEnv();
    a336.setRecord(blankPayment('A336'));
    await a336.fire('app.record.create.show');
    await waitFor(() => a336.panelText().includes('2610-006'), 'A336 history');
    assert('A336 paid invoice 2610-006 cannot be selected', !a336.clickSelect('2610-006') && a336.panelText().includes('この請求に充当できる未収はありません'), a336.panelText());

    const a700 = makeEnv();
    a700.setRecord(blankPayment('A700'));
    await a700.fire('app.record.create.show');
    await waitFor(() => a700.selectButtons().length > 0, 'A700 select buttons ' + a700.panelText());
    assert('A700 shows own unpaid 761420 as the allocatable amount', a700.panelText().includes('761420'), a700.panelText());
    assert('A700 carried invoice says balance is not the allocatable amount', a700.panelText().includes('請求後残高は繰越を含むため、充当可能額には使いません。'));
    assert('A700 can select 2612-001', a700.clickSelect('2612-001'));
    await waitFor(() => allocatedNos(a700).includes('2612-001'), 'A700 first selection ' + JSON.stringify(allocatedNos(a700)));
    const first = a700.allocationRows().find((row) => row.value.invoice_no.value === '2612-001');
    assert('A700 selection writes invoice number and record id', first && first.value.invoice_record_id.value === '246');
    assert('A700 selection writes allocatable amount into 入金前残高', first && first.value.balance_before.value === '761420', first && first.value.balance_before.value);
    assert('A700 selection does not confirm 今回充当額', first && String(first.value.allocation_amount.value || '') === '');
    assert('A700 can select a second invoice', a700.clickSelect('2611-021'));
    await waitFor(() => allocatedNos(a700).includes('2611-021'), 'A700 second selection');
    assert('A700 keeps both selected invoices', allocatedNos(a700).includes('2612-001') && allocatedNos(a700).includes('2611-021'), allocatedNos(a700).join(','));
    const beforeDuplicate = allocatedNos(a700).slice();
    a700.clickSelect('2612-001');
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert('duplicate selection does not add the same invoice again', allocatedNos(a700).filter((no) => no === '2612-001').length === 1, allocatedNos(a700).join(','));
    assert('duplicate selection keeps the earlier rows', beforeDuplicate.every((no) => allocatedNos(a700).includes(no)));

    a700.setRecord(Object.assign(a700.getRecord(), { customer_code: field('B003') }));
    await a700.fire('app.record.create.change.customer_code');
    await waitFor(() => a700.panelText().includes('2610-025') && !a700.panelText().includes('2612-001'), 'customer change ' + a700.panelText());
    assert('customer change replaces selection buttons with the new customer', a700.selectButtons().length === 0 && a700.panelText().includes('2610-025'));
    assert('customer change does not add a B003 invoice by itself', !allocatedNos(a700).includes('2610-025'));

    const edit = makeEnv();
    const saved = toPayment(['39', 'B003', '2026-10-16', 'P2610-014', '有効', '30800', '0', '0', '0', '現金']);
    edit.setRecord(saved);
    await edit.fire('app.record.edit.show');
    await waitFor(() => edit.panelText().includes('2610-025'), 'B003 edit history');
    const savedRow = edit.allocationRows()[0];
    assert('edit keeps the saved allocation invoice', savedRow.value.invoice_no.value === '2610-025' && savedRow.id === '1');
    assert('edit blocks selecting the invoice already on the saved row', !edit.clickSelect('2610-025') && edit.panelText().includes('既に充当明細にあります'), edit.panelText());
    assert('edit selection check did not replace the saved row', edit.allocationRows()[0].id === '1' && edit.allocationRows()[0].value.allocation_amount.value === '30800');

    const detail = makeEnv();
    detail.setRecord(toPayment(['2', 'A700', '2026-09-30', 'P2609-001', '有効', '929500', '0', '0', '0', '振込']));
    await detail.fire('app.record.detail.show');
    await waitFor(() => detail.panelText().includes('2612-001'), 'A700 detail history');
    assert('detail stays read-only and has no selection button', detail.selectButtons().length === 0 && !detail.panelText().includes('充当先に選択'), detail.panelText());
    assert('detail invoice link text remains', detail.panelText().includes('2612-001'));
    assert('detail did not change the saved allocation', detail.allocationRows()[0].value.invoice_no.value === '2608-057');
    assert('phase 2 tests stayed read-only', detail.writes.length === 0 && a700.writes.length === 0 && edit.writes.length === 0);

    if (failed) {
        console.error(failed + ' failed');
        process.exit(1);
    }
    console.log('all passed');
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
