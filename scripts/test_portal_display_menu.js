'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..', 'customize', 'portal-display-menu');
function load(app, files) {
    const context = {
        console,
        location: { origin: 'https://example.invalid', hash: '', pathname: '/k/' + app + '/' },
        document: { addEventListener() {} },
        kintone: { app: { getId: () => Number(app) }, events: { on() {} } },
    };
    context.window = context;
    vm.createContext(context);
    for (const file of files) {
        const filePath = file === 'work_status_labels.js'
            ? path.join(__dirname, '..', 'customize', file)
            : path.join(root, 'app' + app, file);
        vm.runInContext(fs.readFileSync(filePath, 'utf8'), context, { filename: file });
    }
    return context;
}

const record = (id, values = {}) => {
    const data = {
        $id: String(id),
        manage_no: 'TEST-' + id,
        customer_code: 'TEST-CORP',
        customer_name: 'テスト取引先',
        client_name: 'テストお客様',
        location_status: '店舗',
        delivery_status: '未納品',
        aggregation_status: '',
        work_status: 'しみ抜き中',
        process_status: '受注',
        deadline: '2026-12-28',
        detail_table: null,
        ...values,
    };
    return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, { value }]));
};

const store = load(87, ['work_status_labels.js', 'floor_portal_config.js', 'floor_portal_engine.js']);
const E = store.CAYANAS_FloorPortalEngine;
const mode = store.CAYANAS_FLOOR_PORTAL.MODE.store;
const records = [
    record(1, { customer_code: 'A550' }),
    record(2),
    record(3, { customer_code: '' }),
    record(4, { delivery_status: '納品済' }),
    record(5, { aggregation_status: '取消' }),
    record(6, { location_status: '工場' }),
];
const existing = E.buildStock(records, { mode, today: '2026-12-28' });
const corporate = E.buildStoreCorporateStock(records, { today: '2026-12-28' });
assert.deepStrictEqual(Array.from(existing.rows, r => r.recordId), ['1']);
assert.deepStrictEqual(Array.from(corporate.rows, r => r.recordId), ['2', '3']);
assert.strictEqual(existing.rows[0].customerCategory, 'store');
assert.strictEqual(corporate.rows[0].customerCategory, 'corporate');
assert.strictEqual(corporate.rows[0].customerName, 'テスト取引先');
assert.strictEqual(corporate.rows[0].clientName, 'テストお客様');
assert.strictEqual(corporate.rows[0].processing, '');
assert(E.buildLocationQuery(mode).includes('customer_code = "A550"'));
assert(!E.buildStoreCorporateQuery().includes('customer_code'));
assert.strictEqual(E.orderDetailPath('2'), '/k/16/show#record=2');
const StoreDate = vm.runInContext('Date', store);
assert.strictEqual(E.todayYmdJst(new StoreDate('2026-12-27T15:30:00Z')), '2026-12-28');
assert.strictEqual(E.todayYmdJst(new StoreDate('2026-12-27T14:59:59Z')), '2026-12-27');

for (const app of [86, 87, 90]) {
    const c = load(app, ['hub_nav_config.js', 'hub_nav.js']);
    const html = c.CAYANAS_HubNav.renderHtml({ activeAppId: app });
    assert(html.includes('<a class="cayan-hub-nav__btn is-slate'));
    assert(html.includes('href="https://example.invalid/k/90/"'));
    assert.strictEqual((html.match(/>工場トップ<\/a>/g) || []).length, 1);
    assert.strictEqual(html.includes('data-factory-view="calendar"'), app === 86);
}

// 店舗ポータルの取得処理を模擬APIで実行し、500件を超える取得を確認する。
async function testPagination() {
    const source = fs.readFileSync(path.join(root, 'app87', 'floor_portal_desktop.js'), 'utf8');
    const start = source.indexOf('    const fetchAll = async');
    const end = source.indexOf('    const fetchTodayPaymentAmount = async');
    assert(start >= 0 && end > start);
    const all = Array.from({ length: 1001 }, (_, i) => record(i + 1));
    const offsets = [];
    const context = {
        cfg: () => ({ ORDER_APP_ID: 16 }),
        Engine: E,
        kintone: { api: { url: value => value } },
        kintoneApi: async (url, method, body) => {
            assert.strictEqual(method, 'GET');
            const match = body.query.match(/limit (\d+) offset (\d+)/);
            const limit = Number(match[1]);
            const offset = Number(match[2]);
            offsets.push(offset);
            return { records: all.slice(offset, offset + limit) };
        },
    };
    vm.createContext(context);
    vm.runInContext(source.slice(start, end) + '\nthis.fetchAll = fetchAll;', context);
    const result = await context.fetchAll(E.buildStoreCorporateQuery());
    assert.strictEqual(result.length, 1001);
    assert.deepStrictEqual(offsets, [0, 500, 1000]);
}

testPagination().then(() => {
    console.log('portal display and menu tests passed');
}).catch(error => {
    console.error(error);
    process.exit(1);
});
