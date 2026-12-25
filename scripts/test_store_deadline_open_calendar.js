'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
global.window = global;

vm.runInThisContext(fs.readFileSync(path.join(root, 'customize/app92/store_deadline_config.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(root, 'customize/app92/store_deadline_engine.js'), 'utf8'));

const E = global.CAYANAS_StoreDeadlineEngine;
const desktop = fs.readFileSync(path.join(root, 'customize/app92/store_deadline_desktop.js'), 'utf8');
const pickup = fs.readFileSync(path.join(root, 'customize/app92/store_deadline_pickup.js'), 'utf8');
const shared = fs.readFileSync(path.join(root, 'customize/app92/store_pickup_shared.js'), 'utf8');

let failed = 0;

const assert = (name, cond) => {
    if (cond) {
        console.log('OK  ' + name);
        return;
    }
    failed += 1;
    console.error('FAIL ' + name);
};

const rec = (manageNo, deadline, extra) => {
    const opts = extra || {};
    return {
        $id: { value: opts.id || manageNo },
        manage_no: { value: manageNo },
        deadline: { value: deadline },
        customer_code: { value: opts.customer || 'A550' },
        customer_name: { value: 'ayanasu' },
        client_name: { value: opts.client || '試験' },
        kimono_type: { value: '着物' },
        kimono_spec: { value: '' },
        process_status: { value: opts.process === undefined ? '受注' : opts.process },
        work_status: { value: opts.work === undefined ? '未着' : opts.work },
        location_status: { value: opts.location || '店舗' },
        delivery_status: { value: opts.delivery === undefined ? '未納品' : opts.delivery },
        delivery_no: { value: opts.deliveryNo || '' },
        delivery_date: { value: opts.deliveryDate || '' },
        aggregation_status: { value: opts.aggregation || '' },
        detail_table: { value: [] },
    };
};

const model = E.buildOpenCalendar([
    rec('IN1', '2026-12-09', { delivery: '納品待ち', deliveryNo: 'N20261209-796', location: '本社', process: '完了', work: '仕上げ完了' }),
    rec('IN2', '2026-12-25', { location: '工場', process: '受注', work: '仕上げ中' }),
    rec('OUT1', '2027-01-16', { location: '外注先', process: '外注中', work: 'しみ抜き中' }),
    rec('NONE1', '', { location: '店舗' }),
    rec('DONE1', '2026-12-25', { delivery: '納品済' }),
    rec('CAN1', '2026-12-25', { aggregation: '取消' }),
    rec('BLANK1', '2026-12-26', { delivery: '' }),
    rec('OTHER', '2026-12-25', { customer: 'A001' }),
], new Map(), 2026, 12, '2026-12-25');

assert('未納は納品済と取消と他顧客を除く', model.openCount === 5);
assert('表示月は納品番号ありと空欄納品を含む', model.inMonthCount === 3);
assert('表示月外 1', model.outsideCount === 1);
assert('納期未設定 1', model.noDeadlineCount === 1);
assert('件数式', model.openCount === model.inMonthCount + model.outsideCount + model.noDeadlineCount);
assert('表示件数と未納が一致', model.totalsMatch === true && model.displayedCount === 5);
assert('納品済は履歴', model.historyCount === 1 && model.history[0].manageNo === 'DONE1');
assert('納品番号ありは12月9日に残る', (model.days['2026-12-09'] || { rows: [] }).rows.some((row) => row.manageNo === 'IN1'));
assert('工場の未納が残る', model.inMonth.some((row) => row.manageNo === 'IN2' && row.locationStatus === '工場'));
assert('外注の未納が表示月外', model.outsideMonth.some((row) => row.manageNo === 'OUT1' && row.locationStatus === '外注先'));
assert('空欄納品は要確認', model.inMonth.some((row) => row.manageNo === 'BLANK1' && row.deliveryStatusLabel === '要確認' && row.blankDelivery));
assert('空欄納品は納品済ではない', E.isDelivered(rec('BLANK1', '2026-12-26', { delivery: '' })) === false);
assert('完了は緑', E.calendarTone('完了', '未着') === 'done');
assert('仕上げ中は橙', E.calendarTone('受注', '仕上げ中') === 'finishing');
assert('外注中は黄', E.calendarTone('外注中', '未着') === 'progress');
assert('空欄は灰', E.calendarTone('', '') === 'other');
assert('東京の日付', E.todayParts(new Date('2026-12-25T16:30:00Z')).ymd === '2026-12-26');
assert('全件クエリは A550', E.buildStoreCustomerQuery() === 'customer_code = "A550" order by $id asc');
assert('未納判定は空欄納品を残す', E.isOpenRecord(rec('BLANK1', '2026-12-26', { delivery: '' })) === true);
assert('未納判定は納品済を外す', E.isOpenRecord(rec('DONE1', '2026-12-25', { delivery: '納品済' })) === false);
assert('取得は $id 継続を持つ', /fetchAllById/.test(fs.readFileSync(path.join(root, 'customize/app92/store_deadline_engine.js'), 'utf8')));
assert('手動更新ボタン', desktop.includes('cayan-sd-refresh'));
assert('表示月外一覧', desktop.includes('cayan-sd-outside'));
assert('納期未設定一覧', desktop.includes('cayan-sd-nodeadline'));
assert('引き取り JS は残る', pickup.includes('requireDeliveryNo: false') && shared.includes('requireDeliveryNo'));
assert('カレンダーは納品番号で落とさない', !desktop.includes('excludeSlipCreated: true'));
assert('日セルに管理番号', desktop.includes('cayan-sd-chip') && desktop.includes('dayRows'));
assert('取得未納と表示を比較', desktop.includes('isOpenRecord') && desktop.includes('fetchedOpen'));

if (failed) {
    console.error(failed + ' failed');
    process.exit(1);
}

console.log('all passed');
