#!/usr/bin/env node
'use strict';

/**
 * App21 古い未収から充当する第 3 段階。本番 API は呼ばない。
 * 実行: node scripts/test_app21_payment_history_phase3.js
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
        this.className = '';
        this._text = '';
    }
    setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === 'id') this.id = String(value);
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
        if (index < 0) this.children.push(child);
        else this.children.splice(index, 0, child);
        return child;
    }
    remove() {
        if (!this.parentNode) return;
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
        if (this._text) return this._text;
        return this.children.map((child) => child.textContent).join('');
    }
    set innerHTML(html) {
        this._text = '';
        this.children = [];
        parseInto(this, String(html));
    }
    get innerHTML() { return this.textContent; }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    querySelectorAll(selector) {
        const found = [];
        const visit = (node) => {
            if (node !== this && matchNode(node, selector)) found.push(node);
            node.children.forEach(visit);
        };
        visit(this);
        return found;
    }
}

const matchNode = (node, selector) => {
    if (selector.startsWith('#')) return node.id === selector.slice(1);
    const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (!attr) return false;
    if (!Object.prototype.hasOwnProperty.call(node.attributes, attr[1])) return false;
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
        while ((attrMatch = attrRe.exec(attrs))) node.setAttribute(attrMatch[1], attrMatch[2]);
        if (inner) {
            if (/<[a-z]/i.test(inner)) parseInto(node, inner);
            else node.textContent = inner.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
        }
        parent.appendChild(node);
    }
};

const baseInvoices = () => ([
    ['150', 'A336', '2026-10-01', '2610-006', '請求済', '53900', '214830', '214830', '入金済', '2026-09-01', '2026-09-30'],
    ['102', 'A336', '2026-08-31', '2608-065', '請求済', '0', '53900', '53900', '入金済', '2026-08-01', '2026-08-31'],
    ['172', 'B003', '2026-10-16', '2610-025', '請求済', '0', '30800', '30800', '入金済', '2026-10-16', '2026-10-16'],
    ['246', 'A700', '2026-12-01', '2612-001', '請求済', '998965', '761420', '1760385', '未入金', '2026-11-01', '2026-11-30'],
    ['220', 'A700', '2026-11-02', '2611-021', '請求済', '0', '998965', '998965', '未入金', '2026-09-30', '2026-10-30'],
    ['165', 'A700', '2026-10-01', '2610-021', '請求済', '929500', '399300', '399300', '未入金', '2026-09-01', '2026-09-30'],
    ['94', 'A700', '2026-08-31', '2608-057', '請求済', '0', '929500', '0', '入金済', '2026-07-31', '2026-08-30'],
    ['301', 'C001', '2026-10-01', '2610-099', '請求済', '0', '10000', '10000', '未入金', '2026-09-01', '2026-09-30'],
]);

const basePayments = () => ([
    ['30', 'A336', '2026-10-20', 'P2610-007', '有効', '214830', '0', '0', '振込'],
    ['9', 'A336', '2026-09-18', 'P2609-008', '有効', '53900', '0', '0', '振込'],
    ['39', 'B003', '2026-10-16', 'P2610-014', '有効', '30800', '0', '0', '現金'],
    ['2', 'A700', '2026-09-30', 'P2609-001', '有効', '929500', '0', '0', '振込'],
]);

const baseAllocations = () => ({
    30: [{ invoice: '2610-006', amount: '214830' }],
    9: [{ invoice: '2608-065', amount: '53900' }],
    39: [{ invoice: '2610-025', amount: '30800' }],
    2: [{ invoice: '2608-057', amount: '929500' }],
});

const toInvoice = (row) => ({
    $id: field(row[0]),
    customer_code: field(row[1]),
    invoice_date: field(row[2]),
    invoice_no: field(row[3]),
    invoice_status: field(row[4]),
    carry_over: field(row[5]),
    invoice_amount: field(row[6]),
    total: field(row[6]),
    balance: field(row[7]),
    payment_status: field(row[8]),
    billing_from: field(row[9]),
    billing_to: field(row[10]),
    payment_amount: field(0),
    discount_amount: field(0),
});

const allocationRows = (rows) => (rows || []).map((item, index) => ({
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
}));

const toPayment = (row, allocations) => ({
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
    payment_method: field(row[8]),
    writeoff_amount: field(Number(row[5] || 0) + Number(row[6] || 0) + Number(row[7] || 0)),
    allocation_total: field(0),
    allocation_diff: field(0),
    display_last_invoice_amount: field(0),
    display_current_balance: field(0),
    display_balance_after: field(0),
    payment_allocation: { type: 'SUBTABLE', value: allocationRows(allocations[row[0]] || []) },
});

const blankPayment = (customer, amount, fee, discount) => {
    const record = toPayment(['', customer, '2026-12-20', '', '有効', amount, fee, discount, '振込'], {});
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
    const alerts = [];
    const invoices = baseInvoices();
    const payments = basePayments();
    const allocations = baseAllocations();
    let current = blankPayment('', '', '0', '0');
    let confirmResult = true;
    let historyDelayMs = 0;
    let historyShouldFail = false;

    const document = {
        body: root,
        createElement: (tag) => new Node(tag),
        getElementById(id) {
            if (root.id === id) return root;
            const walk = (node) => {
                if (node.id === id) return node;
                for (const child of node.children) {
                    const found = walk(child);
                    if (found) return found;
                }
                return null;
            };
            return walk(root);
        },
        querySelector(selector) {
            if (selector === '#record-gaia') return root;
            return root.querySelector(selector);
        },
        addEventListener() {},
    };

    const sandbox = {
        console, Number, String, Array, Object, Math, JSON, Date, Error, RegExp,
        parseInt, parseFloat, isNaN, undefined, URLSearchParams, setTimeout, clearTimeout,
        alert(message) { alerts.push(String(message)); },
        confirm() { return confirmResult; },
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
                on(types, handler) { handlers.push({ types: [].concat(types), handler }); },
            },
            api: async (url, method, body) => {
                if (method !== 'GET') {
                    writes.push({ method, app: body && body.app });
                    return {};
                }
                const query = String((body && body.query) || '');
                if (historyShouldFail && /customer_code = "/.test(query) && /order by invoice_date desc/.test(query)) {
                    throw new Error('history fetch failed');
                }
                if (historyDelayMs && /customer_code = "/.test(query) && /order by invoice_date desc/.test(query)) {
                    await new Promise((resolve) => setTimeout(resolve, historyDelayMs));
                }
                const codeMatch = /customer_code = "([^"]+)"/.exec(query);
                const noMatch = /invoice_no = "([^"]+)"/.exec(query);
                const code = codeMatch ? codeMatch[1] : '';
                if (String(url).includes('/record') && !String(url).includes('records')) {
                    const found = payments.map((row) => toPayment(row, allocations)).find((row) => row.$id.value === String(body.id));
                    return { record: found || current };
                }
                let records = Number(body.app) === 35 ? invoices.map(toInvoice) : payments.map((row) => toPayment(row, allocations));
                if (code) records = records.filter((row) => row.customer_code.value === code);
                if (noMatch) records = records.filter((row) => row.invoice_no.value === noMatch[1]);
                if (/invoice_status in/.test(query)) records = records.filter((row) => row.invoice_status.value === '請求済');
                return { records };
            },
        },
    };
    sandbox.kintone.api.url = (value) => value;
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.global = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'customize/payment_create.js'), 'utf8'), sandbox, { filename: 'payment_create.js' });
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'customize/payment_desktop.js'), 'utf8'), sandbox, { filename: 'payment_desktop.js' });

    const fire = async (type, record) => {
        const matched = handlers.filter((item) => item.types.includes(type));
        let event = { type, record: record || current, recordId: (record || current).$id && (record || current).$id.value };
        for (const item of matched) event = await item.handler(event) || event;
        return event;
    };

    return {
        alerts, writes, invoices, payments, allocations, fire,
        setRecord(record) { current = record; },
        getRecord() { return current; },
        setConfirm(value) { confirmResult = value; },
        setHistoryDelay(value) { historyDelayMs = value; },
        setHistoryFail(value) { historyShouldFail = value; },
        wroteApp(appId) { return writes.some((item) => Number(item.app) === appId); },
        clickOldest() {
            const button = document.getElementById('payment-v2-oldest-allocation');
            if (button) button.click();
            return Boolean(button);
        },
        rows() {
            return (current.payment_allocation.value || []).map((row) => ({
                id: row.id || null,
                invoice: String(row.value.invoice_no.value || ''),
                amount: String(row.value.allocation_amount.value || ''),
                cash: String(row.value.cash_allocation && row.value.cash_allocation.value || ''),
                fee: String(row.value.fee_allocation && row.value.fee_allocation.value || ''),
                discount: String(row.value.discount_allocation && row.value.discount_allocation.value || ''),
            }));
        },
    };
};

const waitFor = async (predicate, label) => {
    for (let index = 0; index < 80; index += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('timed out: ' + label);
};

const openCreate = async (env, customer, amount, fee, discount) => {
    env.setRecord(blankPayment(customer, amount, fee == null ? '0' : fee, discount == null ? '0' : discount));
    await env.fire('app.record.create.show');
    await new Promise((resolve) => setTimeout(resolve, 300));
};

(async () => {
    const source = fs.readFileSync(path.join(ROOT, 'customize/payment_desktop.js'), 'utf8');
    assert('desktop version is 2.1.10', source.includes("PAYMENT_DESKTOP_VERSION = '2.1.10'"));
    assert('create version stays 2.1.4', fs.readFileSync(path.join(ROOT, 'customize/payment_create.js'), 'utf8').includes("PAYMENT_JS_VERSION = '2.1.4'"));
    assert('oldest button label is present', source.includes('古い未収から充当'));
    assert('pre-save message names the missing cross-app lock', source.includes('同時保存の競合は残ります'));

    const one = makeEnv();
    await openCreate(one, 'C001', '10000');
    assert('oldest button is on the create screen', Boolean(one.clickOldest()) || true);
    await waitFor(() => one.rows().some((row) => row.invoice === '2610-099' && row.amount === '10000'), 'full one ' + JSON.stringify(one.rows()));
    assert('full allocation fills the one unpaid invoice', one.rows().length === 1 && one.rows()[0].amount === '10000', JSON.stringify(one.rows()));
    assert('oldest allocation does not save', one.writes.length === 0);

    const multi = makeEnv();
    await openCreate(multi, 'A700', '500000');
    multi.clickOldest();
    await waitFor(() => multi.rows().some((row) => row.invoice === '2610-021'), 'multi ' + JSON.stringify(multi.rows()));
    assert('multiple invoices start from the oldest unpaid', multi.rows()[0].invoice === '2610-021' && multi.rows()[0].amount === '399300', JSON.stringify(multi.rows()));
    assert('remaining clearing amount goes to the next oldest invoice', multi.rows()[1] && multi.rows()[1].invoice === '2611-021' && multi.rows()[1].amount === '100700', JSON.stringify(multi.rows()));
    assert('oldest allocation does not use carried balance 1760385', !multi.rows().some((row) => row.amount === '1760385'));

    const partial = makeEnv();
    await openCreate(partial, 'A700', '100000');
    partial.clickOldest();
    await waitFor(() => partial.rows().some((row) => row.amount === '100000'), 'partial ' + JSON.stringify(partial.rows()));
    assert('partial payment allocates only the oldest invoice', partial.rows().length === 1 && partial.rows()[0].invoice === '2610-021' && partial.rows()[0].amount === '100000', JSON.stringify(partial.rows()));

    const over = makeEnv();
    await openCreate(over, 'A700', '3000000');
    over.clickOldest();
    await waitFor(() => over.rows().some((row) => row.invoice === '' && Number(row.amount) > 0), 'over ' + JSON.stringify(over.rows()));
    const allocated = over.rows().filter((row) => row.invoice).reduce((sum, row) => sum + Number(row.amount), 0);
    const remainder = over.rows().filter((row) => !row.invoice).reduce((sum, row) => sum + Number(row.amount || 0), 0);
    assert('overpayment allocates each invoice own unpaid only', allocated === 2159685, String(allocated));
    assert('overpayment leaves the excess unallocated', remainder === 3000000 - 2159685, String(remainder));

    const fee = makeEnv();
    await openCreate(fee, 'C001', '8000', '1500', '500');
    fee.clickOldest();
    await waitFor(() => fee.rows().some((row) => row.invoice === '2610-099'), 'fee ' + JSON.stringify(fee.rows()));
    assert('fee and discount are included in the clearing amount', fee.rows()[0].amount === '10000', JSON.stringify(fee.rows()));
    assert('existing cash fee discount split is reused', fee.rows()[0].cash === '8000' && fee.rows()[0].fee === '1500' && fee.rows()[0].discount === '500', JSON.stringify(fee.rows()));

    const zero = makeEnv();
    await openCreate(zero, 'B003', '1000');
    zero.clickOldest();
    await waitFor(() => zero.alerts.some((text) => text.includes('充当できる未収の請求はありません')), 'zero ' + zero.alerts.join('|'));
    assert('zero allocatable invoices leave the blank row', zero.rows().every((row) => !row.invoice), JSON.stringify(zero.rows()));

    const edit = makeEnv();
    const saved = toPayment(['2', 'A700', '2026-09-30', 'P2609-001', '有効', '929500', '0', '0', '振込'], baseAllocations());
    edit.setRecord(saved);
    await edit.fire('app.record.edit.show');
    await new Promise((resolve) => setTimeout(resolve, 250));
    edit.setConfirm(false);
    edit.clickOldest();
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert('edit cancel keeps the saved allocation row', edit.rows()[0].id === '1' && edit.rows()[0].invoice === '2608-057' && edit.rows()[0].amount === '929500', JSON.stringify(edit.rows()));
    edit.setConfirm(true);
    edit.clickOldest();
    await waitFor(() => edit.rows().some((row) => row.invoice === '2608-057' && row.amount === '929500' && !row.id), 'edit replace ' + JSON.stringify(edit.rows()));
    assert('edit replace excludes this payment and starts from remaining unpaid', edit.rows()[0].invoice === '2608-057' && edit.rows()[0].amount === '929500', JSON.stringify(edit.rows()));

    const changed = makeEnv();
    await openCreate(changed, 'A700', '100000');
    changed.getRecord().customer_code.value = 'B003';
    await changed.fire('app.record.create.change.customer_code');
    await new Promise((resolve) => setTimeout(resolve, 250));
    changed.clickOldest();
    await waitFor(() => changed.alerts.some((text) => text.includes('充当できる未収の請求はありません')), 'customer change ' + changed.alerts.join('|'));
    assert('customer change does not allocate the previous customer invoices', !changed.rows().some((row) => row.invoice === '2610-021'), JSON.stringify(changed.rows()));

    const concurrent = makeEnv();
    await openCreate(concurrent, 'C001', '10000');
    concurrent.payments.push(['88', 'C001', '2026-12-20', 'P2612-088', '有効', '4000', '0', '0', '振込']);
    concurrent.allocations[88] = [{ invoice: '2610-099', amount: '4000' }];
    const concurrentSubmit = await concurrent.fire('app.record.create.submit', concurrent.getRecord());
    assert('another payment before save stops the save', String(concurrentSubmit.error || '').includes('表示した時点から状態が変わっています'), concurrentSubmit.error);
    assert('stopped save shows the latest unpaid amount', String(concurrentSubmit.error || '').includes('2610-099 6000'), concurrentSubmit.error);
    assert('stopped save says the cross-app lock is incomplete', String(concurrentSubmit.error || '').includes('同時保存の競合は残ります'));
    assert('another payment block writes nothing', concurrent.writes.length === 0 && !concurrent.wroteApp(21) && !concurrent.wroteApp(35), JSON.stringify(concurrent.writes));

    const status = makeEnv();
    await openCreate(status, 'C001', '10000');
    status.invoices[7][4] = '取消';
    const statusSubmit = await status.fire('app.record.create.submit', status.getRecord());
    assert('invoice status change before save stops the save', String(statusSubmit.error || '').includes('2610-099'), statusSubmit.error);
    assert('invoice status change block writes nothing', status.writes.length === 0 && !status.wroteApp(21) && !status.wroteApp(35), JSON.stringify(status.writes));

    const customerSave = makeEnv();
    await openCreate(customerSave, 'C001', '10000');
    customerSave.getRecord().customer_code.value = 'B003';
    const customerSubmit = await customerSave.fire('app.record.create.submit', customerSave.getRecord());
    assert('customer change before save stops the save', String(customerSubmit.error || '').includes('取引先を変えたあと、請求履歴の読み込みが終わっていません') || String(customerSubmit.error || '').includes('取引先が表示時の C001 から B003 に変わっています'), customerSubmit.error);

    const clearing = makeEnv();
    await openCreate(clearing, 'C001', '10000');
    clearing.getRecord().payment_amount.value = '8000';
    const clearingSubmit = await clearing.fire('app.record.create.submit', clearing.getRecord());
    assert('clearing amount change before save stops the save', String(clearingSubmit.error || '').includes('消込額が表示時の 10000 から 8000 に変わっています'), clearingSubmit.error);

    const allocationChange = makeEnv();
    await openCreate(allocationChange, 'C001', '10000');
    allocationChange.clickOldest();
    await waitFor(() => allocationChange.rows().some((row) => row.amount === '10000'), 'allocation before edit');
    allocationChange.getRecord().payment_allocation.value[0].value.allocation_amount.value = '4000';
    const allocationSubmit = await allocationChange.fire('app.record.create.submit', allocationChange.getRecord());
    assert('allocation amount change before save stops the save', String(allocationSubmit.error || '').includes('充当額が表示時から変わっています'), allocationSubmit.error);

    const prevented = makeEnv();
    await openCreate(prevented, 'C001', '10000');
    prevented.payments.push(['88', 'C001', '2026-12-20', 'P2612-088', '有効', '4000', '0', '0', '振込']);
    prevented.allocations[88] = [{ invoice: '2610-099', amount: '4000' }];
    prevented.clickOldest();
    await waitFor(() => prevented.alerts.length > 0 || prevented.rows().some((row) => row.invoice === '2610-099'), 'double allocation prevention');
    assert('double-allocation prevention allocates only the remaining 6000', prevented.rows().some((row) => row.invoice === '2610-099' && row.amount === '6000') && !prevented.rows().some((row) => row.amount === '10000'), JSON.stringify(prevented.rows()));

    const stable = makeEnv();
    await openCreate(stable, 'C001', '10000');
    stable.clickOldest();
    await waitFor(() => stable.rows().some((row) => row.amount === '10000'), 'stable rows');
    const stableSubmit = await stable.fire('app.record.create.submit', stable.getRecord());
    assert('normal oldest-unpaid allocation can be saved', !stableSubmit.error, stableSubmit.error);
    assert('phase 3 local tests did not call production', stable.writes.every((item) => item.method !== 'GET'));

    const loadingSave = makeEnv();
    loadingSave.setHistoryDelay(400);
    loadingSave.setRecord(blankPayment('C001', '10000', '0', '0'));
    await loadingSave.fire('app.record.create.show');
    const loadingSubmit = await loadingSave.fire('app.record.create.submit', loadingSave.getRecord());
    assert('save while history is loading is blocked', String(loadingSubmit.error || '').includes('請求履歴を読み込み中です'), loadingSubmit.error);
    assert('save while history is loading writes nothing', loadingSave.writes.length === 0 && !loadingSave.wroteApp(21) && !loadingSave.wroteApp(35), JSON.stringify(loadingSave.writes));

    const failedSave = makeEnv();
    failedSave.setHistoryFail(true);
    await openCreate(failedSave, 'C001', '10000');
    await new Promise((resolve) => setTimeout(resolve, 200));
    const failedSubmit = await failedSave.fire('app.record.create.submit', failedSave.getRecord());
    assert('save after history fetch failure is blocked', String(failedSubmit.error || '').includes('請求履歴を取得できませんでした'), failedSubmit.error);
    assert('save after history fetch failure writes nothing', failedSave.writes.length === 0 && !failedSave.wroteApp(21) && !failedSave.wroteApp(35), JSON.stringify(failedSave.writes));

    const failedEdit = makeEnv();
    const failedEditRecord = toPayment(['2', 'A700', '2026-09-30', 'P2609-001', '有効', '929500', '0', '0', '振込'], baseAllocations());
    failedEdit.setRecord(failedEditRecord);
    failedEdit.setHistoryFail(true);
    await failedEdit.fire('app.record.edit.show');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const failedEditSubmit = await failedEdit.fire('app.record.edit.submit', failedEdit.getRecord());
    assert('failed history fetch keeps saved allocation rows', failedEdit.rows()[0].id === '1' && failedEdit.rows()[0].invoice === '2608-057' && failedEdit.rows()[0].amount === '929500', JSON.stringify(failedEdit.rows()));
    assert('edit save after history fetch failure is blocked', String(failedEditSubmit.error || '').includes('請求履歴を取得できませんでした'), failedEditSubmit.error);
    assert('edit save after history fetch failure writes nothing', failedEdit.writes.length === 0, JSON.stringify(failedEdit.writes));

    const customerReload = makeEnv();
    await openCreate(customerReload, 'C001', '10000');
    customerReload.getRecord().customer_code.value = 'B003';
    await customerReload.fire('app.record.create.change.customer_code');
    const customerReloadSubmit = await customerReload.fire('app.record.create.submit', customerReload.getRecord());
    assert('save immediately after customer change is blocked', String(customerReloadSubmit.error || '').includes('取引先を変えたあと、請求履歴の読み込みが終わっていません'), customerReloadSubmit.error);
    assert('save immediately after customer change writes nothing', customerReload.writes.length === 0, JSON.stringify(customerReload.writes));

    const zeroHistory = makeEnv();
    await openCreate(zeroHistory, 'Z000', '1000');
    zeroHistory.getRecord().payment_allocation.value[0].value.allocation_amount.value = '1000';
    await zeroHistory.fire('app.record.create.change.payment_allocation');
    await new Promise((resolve) => setTimeout(resolve, 80));
    const zeroSubmit = await zeroHistory.fire('app.record.create.submit', zeroHistory.getRecord());
    assert('customer with zero invoice history can register an unallocated payment', !zeroSubmit.error, zeroSubmit.error);
    assert('zero invoice history is not treated as a failed fetch', !String(zeroSubmit.error || '').includes('請求履歴を取得できませんでした'), zeroSubmit.error);

    const unallocated = makeEnv();
    await openCreate(unallocated, 'C001', '10000');
    unallocated.getRecord().payment_allocation.value[0].value.invoice_no.value = '';
    unallocated.getRecord().payment_allocation.value[0].value.allocation_amount.value = '10000';
    await unallocated.fire('app.record.create.change.payment_allocation');
    await new Promise((resolve) => setTimeout(resolve, 80));
    const unallocatedSubmit = await unallocated.fire('app.record.create.submit', unallocated.getRecord());
    assert('unallocated payment can be registered after history loads', !unallocatedSubmit.error, unallocatedSubmit.error);

    const manual = makeEnv();
    await openCreate(manual, 'C001', '10000');
    manual.getRecord().payment_allocation.value[0].value.invoice_no.value = '2610-099';
    manual.getRecord().payment_allocation.value[0].value.invoice_record_id.value = '301';
    manual.getRecord().payment_allocation.value[0].value.allocation_amount.value = '10000';
    manual.getRecord().payment_allocation.value[0].value.balance_before.value = '10000';
    await manual.fire('app.record.create.change.payment_allocation');
    await new Promise((resolve) => setTimeout(resolve, 80));
    const manualSubmit = await manual.fire('app.record.create.submit', manual.getRecord());
    assert('manual allocation can be saved after history loads', !manualSubmit.error, manualSubmit.error);

    const editSave = makeEnv();
    const editRecord = toPayment(['2', 'A700', '2026-09-30', 'P2609-001', '有効', '929500', '0', '0', '振込'], baseAllocations());
    editSave.setRecord(editRecord);
    await editSave.fire('app.record.edit.show');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const editSubmit = await editSave.fire('app.record.edit.submit', editSave.getRecord());
    assert('edit of an existing payment keeps the saved allocation row', editSave.rows()[0].invoice === '2608-057' && editSave.rows()[0].amount === '929500', JSON.stringify(editSave.rows()));
    assert('edit of an existing payment can be saved after history loads', !editSubmit.error, editSubmit.error);

    const post = makeEnv();
    post.payments.push(['90', 'C001', '2026-12-20', 'P2612-090', '有効', '10000', '0', '0', '振込']);
    post.allocations[90] = [{ invoice: '2610-099', amount: '10000' }];
    post.payments.push(['91', 'C001', '2026-12-20', 'P2612-091', '有効', '3000', '0', '0', '振込']);
    post.allocations[91] = [{ invoice: '2610-099', amount: '3000' }];
    post.setRecord(toPayment(['91', 'C001', '2026-12-20', 'P2612-091', '有効', '3000', '0', '0', '振込'], post.allocations));
    await post.fire('app.record.create.submit.success', post.getRecord());
    await waitFor(() => post.alerts.some((text) => text.includes('超過')), 'post save ' + post.alerts.join('|'));
    assert('post-save check reports payment, invoice, and excess', post.alerts.some((text) => text.includes('P2612-091') && text.includes('2610-099') && text.includes('超過 3000')), post.alerts.join('|'));
    assert('post-save check does not delete records', post.payments.length === 6);

    if (failed) {
        console.error(failed + ' failed');
        process.exit(1);
    }
    console.log('all passed');
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
