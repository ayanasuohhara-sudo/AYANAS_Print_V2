'use strict';
// ローカル模擬環境で、価格入力から見積り確定までを測定する。
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const { performance } = require('perf_hooks');

async function measure(root, latency, kind) {
  const { setup } = require(path.join(root, 'tests/store-tasks/helper'));
  const E = require(path.join(root, 'customize/store-tasks/store_tasks_engine'));
  const API = require(path.join(root, 'customize/store-tasks/store_tasks_api'));
  const x = setup();
  await x.init();
  x.addOrder({
    manage_no: 'T-O001',
    process_status: kind === 'price' ? '受注' : '問合中',
    work_status: kind === 'price' ? '未着' : '問合せ・見積り',
    location_status: '工場', delivery_status: '未納品',
    detail_table: [{ id: '1', value: {
      item_code: { value: 'TI01' }, item_name: { value: '検証修理' }, qty: { value: '1' },
      unit_price: { value: '' }, amount: { value: '' }, price_unconfirmed: { value: ['価格未定'] }
    } }]
  });
  await x.service.sync();
  const calls = [];
  const names = Object.fromEntries(Object.entries(x.mock.apps).map(([k, id]) => [Number(id), k]));
  const service = API.createService({
    config: x.config, engine: E, host: 'localhost', now: () => new Date(x.state.now), getUser: () => x.state.user,
    request: async (method, p, body) => {
      const r = body.record || {};
      const c = { method, app: names[Number(body.app)] || String(body.app), action: r.st_action ? r.st_action.value : '' };
      calls.push(c);
      const start = performance.now();
      try {
        if (latency) await new Promise((resolve) => setTimeout(resolve, latency));
        return await x.mock.request(method, p, body);
      } finally { c.ms = Math.round((performance.now() - start) * 100) / 100; }
    }
  });
  const e = x.mock.rows('estimates')[0], o = x.mock.find('order', 1);
  const start = performance.now();
  await service.updatePrices(E.text(e, 'st_estimate_key'), E.revOf(e), E.revOf(o), { 1: '2000' });
  const ms = performance.now() - start;
  const saved = x.mock.rows('estimates')[0];
  assert.equal(E.text(saved, 'st_status'), kind === 'price' ? '終了' : '確定');
  assert.equal(E.text(saved, 'st_pending_operation'), '');
  const loadStart = performance.now();
  const before = calls.length;
  await service.load();
  const loadMs = performance.now() - loadStart;
  const own = calls.slice(0, before);
  const byApp = {};
  for (const c of own) byApp[c.method + ' ' + c.app] = (byApp[c.method + ' ' + c.app] || 0) + 1;
  return {
    kind, latency, ms: Math.round(ms * 10) / 10, total: own.length,
    reads: own.filter((c) => c.method === 'GET').length,
    writes: own.filter((c) => c.method !== 'GET').length,
    reloadCalls: calls.length - before, reloadMs: Math.round(loadMs * 10) / 10,
    byApp, calls: own
  };
}

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

async function main() {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const root = path.resolve(opt('--root', path.join(__dirname, '../..')));
  const runs = Number(opt('--runs', '3'));
  const output = opt('--out', '');
  const measurements = [];
  const summary = [];
  for (const kind of ['estimate', 'price']) {
    for (const latency of [0, 100]) {
      const group = [];
      for (let i = 0; i < runs; i += 1) {
        const m = await measure(root, latency, kind);
        group.push(m); measurements.push(m);
      }
      summary.push({
        kind, latency, runs,
        total: median(group.map((m) => m.total)),
        reads: median(group.map((m) => m.reads)),
        writes: median(group.map((m) => m.writes)),
        ms: median(group.map((m) => m.ms)),
        reloadCalls: median(group.map((m) => m.reloadCalls)),
        reloadMs: median(group.map((m) => m.reloadMs)),
        byApp: group[0].byApp
      });
    }
  }
  const result = {
    environment: 'local-mock', actualKintone: 'pending',
    measuredAt: new Date().toISOString(), node: process.version, summary, measurements
  };
  if (output) fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
  console.table(summary.map(({ byApp, ...s }) => s));
}
if (require.main === module) main().catch((e) => { console.error(e); process.exitCode = 1; });
module.exports = { measure };
