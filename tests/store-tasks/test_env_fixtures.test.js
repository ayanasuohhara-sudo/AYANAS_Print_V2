'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { setup } = require('./helper');
const dir = path.join(__dirname, '../../customize/store-tasks');
const F = require(path.join(dir, 'test-env/fixtures'));
const S = require(path.join(dir, 'test-env/seed'));
const D = require(path.join(dir, 'test-env/definitions'));
const E = require(path.join(dir, 'store_tasks_engine'));

test('検証環境用の架空データで初期移行、自動検出、価格入力の制限を確認できる', async () => {
  const x = setup();
  const f = F.buildFixtures({ includeApp21: true });
  const defs = D.loadDefinitions();
  const map = { '16': 'order', '19': 'delivery', '96': 'customer', '35': 'invoice', '97': 'payment', '21': 'corporatePayment' };
  const ids = {};

  function load(phase) {
    for (const r of f.records.filter((item) => item.phase === phase)) {
      const kind = map[r.app];
      if (!kind) continue;
      const vals = S.resolve(r.values, { ids, date: '2026-12-27', user: 'admin' });
      const enc = S.encode(vals, defs[r.app].properties, r.key);
      const data = {};
      for (const [k, v] of Object.entries(enc)) {
        if (defs[r.app].properties[k].type === 'SUBTABLE') {
          data[k] = v.value.map((row, i) => ({ id: String(i + 1), value: row.value }));
          if (k === 'detail_table') {
            for (const row of data[k]) {
              const price = row.value.unit_price.value;
              row.value.amount = { value: price === '' ? '' : String(Number(price) * Number(row.value.qty.value)) };
            }
          }
          for (const check of r.verifyLookup || []) {
            if (check.table === k) data[k][0].value[check.field] = { value: ids[check.record] };
          }
        } else data[k] = v.value;
      }
      ids[r.key] = x.mock.seed(kind, data).$id.value;
    }
  }

  load('initial');
  const p = await x.service.previewInitial();
  assert.equal(p.create, 1);
  assert.equal(p.estimates, 4);
  assert.equal(p.priceChecks, 1);
  const initial = await x.service.executeInitial(p.orderIds, p.estimateOrderIds);
  assert.deepEqual(initial.errors, []);
  assert.equal(x.tasks().length, 6);
  assert.ok(x.tasks().every((t) => E.text(t, 'st_origin') === '初期移行・要確認'));

  load('post');
  const sync = await x.service.sync();
  assert.deepEqual(sync.errors, []);
  const blocked = new Set(['P02', 'P03', 'P04', 'P05', 'P06', 'P08']);

  for (const r of f.records.filter((item) => item.app === '16' && item.phase === 'post')) {
    const id = ids[r.key];
    const es = x.mock.rows('estimates').filter((e) => E.text(e, 'st_order_id') === id);
    const ts = x.tasks().filter((t) => E.text(t, 'st_order_id') === id && E.isActive(t));
    assert.ok(ts.every((t) => E.text(t, 'st_origin') === '通常'), r.key);
    if (['D05', 'D06'].includes(r.case)) {
      assert.equal(es.length, 0, r.key);
      assert.equal(ts.length, 0, r.key);
      continue;
    }
    if (r.case === 'LEGACY') {
      assert.equal(es.length, 0, r.key);
      if (r.key !== 'legacy-delivery') assert.equal(ts.length, 1, r.key);
      continue;
    }
    assert.equal(es.length, 1, r.key);
    assert.equal(E.text(es[0], 'st_kind'), r.case === 'D03' ? '価格確認' : '見積り', r.key);
    const preview = await x.service.previewPrice(E.text(es[0], 'st_estimate_key'));
    const shouldBlock = blocked.has(r.case) || r.key === 'p07-refund';
    assert.equal(preview.reasons.length > 0, shouldBlock, r.key + ': ' + preview.reasons.join('／'));
  }

  for (const key of ['c01', 'p01', 'p07-cancel']) {
    const o = x.mock.find('order', ids[key]);
    const e = x.mock.rows('estimates').find((item) => E.text(item, 'st_order_id') === ids[key]);
    await x.service.updatePrices(E.text(e, 'st_estimate_key'), E.revOf(e), E.revOf(o), { '2': '2000' });
    const saved = x.mock.find('order', ids[key]);
    assert.deepEqual(saved.detail_table.value.map((r) => r.id), ['1', '2']);
    assert.deepEqual(saved.detail_table.value.map((r) => r.value.unit_price.value), ['1000', '2000']);
    const after = x.mock.rows('estimates').find((item) => E.text(item, 'st_order_id') === ids[key]);
    assert.equal(E.text(after, 'st_status'), '確定', key);
  }
});
