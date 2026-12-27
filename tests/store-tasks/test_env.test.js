'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const vm = require('vm');

const base = path.resolve(__dirname, '../../customize/store-tasks');
const dir = path.join(base, 'test-env');
const C = require(path.join(dir, 'common'));
const D = require(path.join(dir, 'definitions'));
const B = require(path.join(dir, 'build'));
const U = require(path.join(dir, 'customize'));
const R = require(path.join(dir, 'rewrite'));
const cli = require(path.join(dir, 'cli'));

const HOST = 'example-dev.cybozu.com';
const ENV = {
  KINTONE_TEST_USERNAME: 'test-admin',
  KINTONE_TEST_PASSWORD: 'test-password-not-real',
  KINTONE_TEST_STAFF: 'test-staff-a,test-staff-b'
};
const APPLY = ['--apply', '--host', HOST, '--confirm-host', HOST];

function systemFields() {
  return {
    レコード番号: { type: 'RECORD_NUMBER', code: 'レコード番号', label: 'レコード番号' },
    作成者: { type: 'CREATOR', code: '作成者', label: '作成者' }
  };
}

async function setup(t) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'a550-test-env-'));
  const apps = new Map();
  const files = new Map();
  const calls = [];
  let nextApp = 1001;
  let nextFile = 1;
  let fault = null;

  function fail(status, code) {
    const e = new Error(code);
    e.status = status;
    e.code = code;
    throw e;
  }

  function handle(method, u, raw, headers) {
    const p = u.pathname;
    let body = {};
    if (method === 'GET') {
      for (const [k, v] of u.searchParams) {
        const m = /^(.*)\[(\d+)\]$/.exec(k);
        if (m) {
          if (!body[m[1]]) body[m[1]] = [];
          body[m[1]][Number(m[2])] = v;
        } else body[k] = v;
      }
    } else if (p === '/k/v1/file.json') {
      const text = raw.toString('utf8');
      const name = /filename="([^"]+)"/.exec(text)[1];
      const start = text.indexOf('\r\n\r\n') + 4;
      const boundary = headers['content-type'].split('boundary=')[1];
      const end = text.lastIndexOf('\r\n--' + boundary + '--');
      const key = 'file-' + (nextFile++);
      files.set(key, { name, content: Buffer.from(text.slice(start, end)) });
      return { fileKey: key };
    } else if (raw.length) {
      body = JSON.parse(raw.toString('utf8'));
    }

    if (p === '/k/v1/space.json') {
      return { id: body.id, name: 'A550 検証', defaultThread: '2', isPrivate: true, isGuest: false };
    }
    if (p === '/k/v1/apps.json') {
      const list = [...apps.values()].filter((a) => a.live).map(info);
      const offset = Number(body.offset || 0);
      return { apps: list.slice(offset, offset + Number(body.limit || 100)) };
    }
    if (p === '/k/v1/app.json') {
      const a = apps.get(String(body.id));
      if (!a || !a.live) fail(404, 'GAIA_AP01');
      return info(a);
    }
    if (p === '/k/v1/preview/app.json' && method === 'POST') {
      const id = String(nextApp++);
      const preview = {
        name: body.name, description: '', properties: systemFields(),
        customize: { scope: 'ALL', desktop: { js: [], css: [] }, mobile: { js: [], css: [] } }
      };
      apps.set(id, {
        id, space: body.space == null ? null : String(body.space),
        thread: body.thread == null ? null : String(body.thread),
        preview, live: null, revision: 1, records: [], nextRecord: 1
      });
      return { app: id, revision: '1' };
    }
    if (p === '/k/v1/preview/app/deploy.json') {
      if (method === 'POST') {
        for (const x of body.apps) {
          const a = apps.get(String(x.app));
          a.live = C.clone(a.preview);
        }
        return {};
      }
      return { apps: body.apps.map((id) => ({ app: String(id), status: 'SUCCESS' })) };
    }
    if (p === '/k/v1/file.json' && method === 'GET') {
      const f = files.get(body.fileKey);
      if (!f) fail(404, 'CB_NO01');
      return { __raw: f.content };
    }

    const a = apps.get(String(body.app));
    if (!a) fail(404, 'GAIA_AP01');
    const preview = p.includes('/preview/');
    const settings = preview ? a.preview : a.live;
    if (!settings) fail(404, 'GAIA_AP01');

    if (p.endsWith('/app/settings.json')) {
      if (method === 'PUT') {
        if (body.description !== undefined) settings.description = body.description;
        if (body.name !== undefined) settings.name = body.name;
        a.revision += 1;
        return { revision: String(a.revision) };
      }
      return { name: settings.name, description: settings.description, revision: String(a.revision) };
    }
    if (p.endsWith('/app/form/fields.json')) {
      if (method === 'POST') {
        for (const [code, f] of Object.entries(body.properties)) {
          if (settings.properties[code]) fail(400, 'GAIA_DUPLICATE');
          const check = (field) => {
            if (D.SYSTEM.has(field.type)) fail(400, 'GAIA_SYSTEM');
            if (field.lookup) {
              const target = apps.get(String(field.lookup.relatedApp.app));
              if (!target || !target.live) fail(400, 'GAIA_LOOKUP');
            }
            if (field.fields) Object.values(field.fields).forEach(check);
          };
          check(f);
          settings.properties[code] = C.clone(f);
        }
        a.revision += 1;
        return { revision: String(a.revision) };
      }
      return { properties: settings.properties, revision: String(a.revision) };
    }
    if (p.endsWith('/app/customize.json')) {
      if (method === 'PUT') {
        const convert = (list) => (list || []).map((x) => {
          const f = files.get(x.file.fileKey);
          if (!f) fail(400, 'CB_FILE');
          return { type: 'FILE', file: { fileKey: x.file.fileKey, name: f.name } };
        });
        settings.customize = {
          scope: body.scope,
          desktop: { js: convert(body.desktop.js), css: convert(body.desktop.css) },
          mobile: { js: convert(body.mobile && body.mobile.js), css: convert(body.mobile && body.mobile.css) }
        };
        a.revision += 1;
        return { revision: String(a.revision) };
      }
      return Object.assign(C.clone(settings.customize), { revision: String(a.revision) });
    }
    if (p === '/k/v1/records.json' && method === 'GET') {
      const m = /\$id > (\d+)/.exec(body.query || '');
      const last = m ? Number(m[1]) : 0;
      return { records: a.records.filter((r) => Number(r.$id.value) > last).slice(0, 500) };
    }
    if (p === '/k/v1/records.json' && method === 'POST') {
      if (body.records.length > 100) fail(400, 'CB_LIMIT');
      const ids = [];
      for (const input of body.records) {
        const id = String(a.nextRecord++);
        const record = { $id: { value: id }, $revision: { value: '1' } };
        const fill = (props, values, out) => {
          for (const [code, f] of Object.entries(props)) {
            if (D.SYSTEM.has(f.type)) continue;
            if (f.type === 'SUBTABLE') {
              out[code] = {
                value: ((values[code] && values[code].value) || []).map((r, i) => {
                  const row = {};
                  fill(f.fields, r.value, row);
                  return { id: String(i + 1), value: row };
                })
              };
            } else {
              out[code] = { value: values[code] ? C.clone(values[code].value) : (f.defaultValue !== undefined ? C.clone(f.defaultValue) : '') };
            }
          }
          for (const [code, f] of Object.entries(props)) {
            if (!f.lookup || !out[code] || out[code].value === '') continue;
            const target = apps.get(String(f.lookup.relatedApp.app));
            const found = target.records.find((r) => String(r[f.lookup.relatedKeyField].value) === String(out[code].value));
            if (!found) fail(400, 'GAIA_LOOKUP_VALUE');
            for (const mapping of f.lookup.fieldMappings || []) {
              out[mapping.field] = { value: mapping.relatedField === 'レコード番号' ? found.$id.value : found[mapping.relatedField].value };
            }
          }
        };
        fill(a.live.properties, input, record);
        for (const [code, f] of Object.entries(a.live.properties)) {
          if (f.unique && record[code].value !== '') {
            if (a.records.some((r) => String(r[code].value) === String(record[code].value))) fail(400, 'CB_VA01');
          }
        }
        a.records.push(record);
        ids.push(id);
      }
      return { ids, revisions: ids.map(() => '1') };
    }
    fail(404, 'CB_NO_ENDPOINT');
  }

  function info(a) {
    return { appId: a.id, name: a.live.name, description: a.live.description, spaceId: a.space, threadId: a.thread };
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const result = handle(req.method, new URL(req.url, 'http://localhost'), Buffer.concat(chunks), req.headers);
        if (result && result.__raw) {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(result.__raw);
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        }
      } catch (e) {
        res.writeHead(e.status || 500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: e.code || 'FAKE_ERROR', message: String(e.message) }));
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    await new Promise((r) => server.close(r));
    fs.rmSync(state, { recursive: true, force: true });
  });

  async function transport(req) {
    const u = new URL(req.url);
    calls.push({ method: req.method, host: u.hostname, path: u.pathname });
    assert.equal(u.hostname, HOST);
    let currentFault = null;
    if (fault && fault.match(req.method, u.pathname)) {
      currentFault = fault;
      fault = null;
    }
    if (currentFault && currentFault.before) {
      if (currentFault.status) return { status: currentFault.status, headers: {}, body: Buffer.from('{}') };
      throw new Error('simulated failure');
    }
    const response = await new Promise((resolve, reject) => {
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = v;
      const r = http.request({
        hostname: '127.0.0.1', port: server.address().port,
        path: u.pathname + u.search, method: req.method, headers
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), url: req.url }));
      });
      r.on('error', reject);
      if (req.body) r.write(req.body);
      r.end();
    });
    if (currentFault && currentFault.after) throw new Error('simulated lost response');
    return response;
  }

  const logs = [];
  async function run(...args) {
    const output = [];
    await cli.main(args[0] === '--no-state' ? args.slice(1) : [...args, '--state-dir', state], {
      transport, env: ENV, sleep: async () => {}, pollInterval: 0,
      print: (s) => { output.push(String(s)); logs.push(String(s)); }
    });
    return output;
  }
  function json(output) {
    const text = output[output.length - 1];
    return JSON.parse(text);
  }
  const mapping = () => C.readJson(path.join(state, 'mapping.json'));
  const app = (key) => apps.get(String(mapping().apps[key].appId));

  return {
    state, apps, files, calls, run, json, mapping, app, logs, transport,
    setFault: (f) => { fault = f; }
  };
}

test('dry-runは通信も保存もせず16アプリの計画を出力する', async (t) => {
  const s = await setup(t);
  const out = s.json(await s.run('build'));
  assert.equal(out.mode, 'dry-run');
  assert.equal(out.count, 16);
  assert.deepEqual(out.apps.map((a) => a.source).sort(), D.MAIN.map(D.sourceLabel).sort());
  const without = s.json(await s.run('build', '--without-app21'));
  assert.equal(without.count, 15);
  const extra = s.json(await s.run('build', '--include', '95,86'));
  assert.equal(extra.count, 18);
  await s.run('seed', '--phase', 'initial');
  assert.equal(s.calls.length, 0);
  assert.deepEqual(fs.readdirSync(s.state), []);
});

test('本番ホスト、確認不足、ホスト不一致、リダイレクトを拒否する', async (t) => {
  const s = await setup(t);
  const variants = [
    'o5nppg7kb4ly.cybozu.com',
    'O5NPPG7KB4LY.CYBOZU.COM',
    'o5nppg7kb4ly.cybozu.com.',
    'o5nppg7kb4ly.cybozu.com..',
    'https://o5nppg7kb4ly.cybozu.com/',
    'https://o5nppg7kb4ly.cybozu.com:443',
    'o5nppg7kb4ly%2ecybozu.com',
    'ｏ５ｎｐｐｇ７ｋｂ４ｌｙ.cybozu.com'
  ];
  for (const host of variants) {
    await assert.rejects(s.run('build', '--apply', '--host', host, '--confirm-host', host, '--space', '1'));
    await assert.rejects(s.run('build', '--host', host));
  }
  await assert.rejects(s.run('build', '--apply', '--host', HOST, '--space', '1'));
  await assert.rejects(s.run('build', '--apply', '--host', HOST, '--confirm-host', 'other.cybozu.com', '--space', '1'));
  await assert.rejects(s.run('build', '--apply', '--host', 'http://' + HOST, '--confirm-host', HOST));
  await assert.rejects(s.run('build', '--apply', '--host', HOST + '.evil.example', '--confirm-host', HOST));
  assert.equal(s.calls.length, 0);

  const client = C.createClient({ apply: true, host: HOST, confirmHost: HOST }, {
    env: ENV,
    transport: async () => ({ status: 302, headers: { location: 'https://o5nppg7kb4ly.cybozu.com/' }, body: Buffer.alloc(0) })
  });
  await assert.rejects(client.request('GET', '/k/v1/apps.json'), /リダイレクト/);

  const mismatch = C.createClient({ apply: true, host: HOST, confirmHost: HOST }, {
    env: ENV,
    transport: async () => ({ status: 200, url: 'https://other.cybozu.com/k/v1/apps.json', body: Buffer.from('{}') })
  });
  await assert.rejects(mismatch.request('GET', '/k/v1/apps.json'), /一致しません/);

  assert.throws(() => C.createClient({ apply: true, host: HOST, confirmHost: HOST }, { env: {} }), /KINTONE_TEST_USERNAME/);
  assert.equal(C.redact('error ' + ENV.KINTONE_TEST_PASSWORD, ENV), 'error [REDACTED]');
});

test('16アプリを作成し、対応表を保存し、再実行で重複させない', async (t) => {
  const s = await setup(t);
  await s.run('build', ...APPLY, '--space', '1');
  const m = s.mapping();
  assert.equal(Object.keys(m.apps).length, 16);
  assert.equal(s.apps.size, 16);
  assert.equal(new Set(Object.values(m.apps).map((a) => a.appId)).size, 16);
  for (const a of Object.values(m.apps)) assert.equal(a.status, 'verified');

  const order = s.app('16').live.properties;
  assert.equal(order.customer_code.lookup.relatedApp.app, m.apps['8'].appId);
  assert.equal(order.detail_table.fields.item_code.lookup.relatedApp.app, m.apps['13'].appId);
  assert.equal(s.app('21').live.properties.payment_allocation.fields.invoice_no.lookup.relatedApp.app, m.apps['35'].appId);
  assert.equal(s.app('tasks').live.properties.st_task_key.unique, true);
  assert.equal(s.app('tasks').live.properties.st_task_key.required, true);

  const md = fs.readFileSync(path.join(s.state, 'mapping.md'), 'utf8');
  assert.match(md, new RegExp(HOST.replace(/\./g, '\\.')));
  assert.ok(md.includes(m.apps['16'].appId));

  await s.run('build', ...APPLY);
  await s.run('verify', ...APPLY);
  assert.equal(s.apps.size, 16);

  await s.run('build', ...APPLY, '--include', '95,86');
  assert.equal(s.apps.size, 18);
  assert.ok(s.mapping().apps['95']);

  const saved = fs.readdirSync(s.state).filter((f) => fs.statSync(path.join(s.state, f)).isFile())
    .map((f) => fs.readFileSync(path.join(s.state, f), 'utf8')).join('\n');
  assert.ok(!saved.includes(ENV.KINTONE_TEST_PASSWORD));
  assert.ok(!s.logs.join('\n').includes(ENV.KINTONE_TEST_PASSWORD));

  await assert.rejects(s.run('build', '--apply', '--host', 'other.cybozu.com', '--confirm-host', 'other.cybozu.com'), /一致しません/);

  s.app('16').live.properties.manage_no.unique = false;
  await assert.rejects(s.run('verify', ...APPLY), /manage_no/);
});

test('途中失敗から再開し、作成応答が失われた場合も重複作成しない', async (t) => {
  const s = await setup(t);
  let count = 0;
  s.setFault({
    match: (method, p) => method === 'POST' && p === '/k/v1/preview/app/form/fields.json' && ++count === 3,
    before: true, status: 400
  });
  await assert.rejects(s.run('build', ...APPLY, '--space', '1'));
  assert.equal(s.apps.size, 3);
  await s.run('build', ...APPLY);
  assert.equal(s.apps.size, 16);

  const s2 = await setup(t);
  s2.setFault({ match: (method, p) => method === 'POST' && p === '/k/v1/preview/app.json', after: true });
  await assert.rejects(s2.run('build', ...APPLY, '--space', '1'));
  assert.equal(s2.apps.size, 1);
  await assert.rejects(s2.run('build', ...APPLY), /前回の作成結果が不明/);
  assert.equal(s2.apps.size, 1);
  const lost = [...s2.apps.values()][0];
  await s2.run('recover', ...APPLY, '--key', '8', '--app-id', lost.id);
  await s2.run('build', ...APPLY);
  assert.equal(s2.apps.size, 16);
});

test('無関係な既存アプリを取り込まず、変更もしない', async (t) => {
  const s = await setup(t);
  const defs = D.loadDefinitions();
  const name = D.appBaseName('16', defs['16']);
  s.apps.set('50', {
    id: '50', space: '1', thread: '2',
    live: { name, description: '' }, preview: { name, description: '' }, records: []
  });
  await assert.rejects(s.run('build', ...APPLY, '--space', '1'), /同名の既存アプリ/);
  assert.equal(s.apps.size, 1);

  const s2 = await setup(t);
  await s2.run('build', ...APPLY, '--space', '1');
  const a = s2.app('8');
  a.preview.description = '別のアプリ';
  await assert.rejects(s2.run('build', ...APPLY), /確認できません/);
  await assert.rejects(s2.run('seed', ...APPLY, '--phase', 'initial'), /確認できません/);

  const example = C.readJson(path.join(dir, 'mapping.example.json'));
  assert.throws(() => B.validateMapping(example), /サンプル/);
});

function markInitialized(s) {
  const r = s.app('settings').records[0];
  r.st_initialized.value = '完了';
  r.st_estimates_initialized.value = '完了';
}

test('初期移行前と移行後の架空データを分けて登録し、再実行で保持する', async (t) => {
  const s = await setup(t);
  await s.run('build', ...APPLY, '--space', '1', '--include', '95');
  await assert.rejects(s.run('seed', ...APPLY, '--phase', 'post'), /初期移行用データ/);

  await s.run('seed', ...APPLY, '--phase', 'initial', '--date', '2026-12-27');
  const E = require(path.join(base, 'store_tasks_engine.js'));
  const initial = s.app('16').records;
  assert.equal(initial.filter(E.isReady).length, 1);
  assert.ok(initial.some((r) => E.estimateSignals(r).explicit.length));
  assert.ok(initial.some((r) => E.estimateSignals(r).price));
  assert.equal(s.app('settings').records.length, 1);
  assert.deepEqual(JSON.parse(s.app('settings').records[0].st_settings_json.value).staff, ['test-staff-a', 'test-staff-b']);
  assert.equal(s.app('95').records[0].next_seq.value, '990004');

  await assert.rejects(s.run('seed', ...APPLY, '--phase', 'post'), /初期移行が完了していません/);
  initial[0].remark.value = '[A550-TEST] 試験中に変更';
  await s.run('seed', ...APPLY, '--phase', 'initial');
  assert.equal(s.app('16').records[0].remark.value, '[A550-TEST] 試験中に変更');

  markInitialized(s);
  // 途中で応答が失われても、登録済みレコードを再利用する。
  s.setFault({ match: (method, p) => method === 'POST' && p === '/k/v1/records.json', after: true });
  await assert.rejects(s.run('seed', ...APPLY, '--phase', 'post'));
  await s.run('seed', ...APPLY, '--phase', 'post');

  const orders = s.app('16').records;
  const count = orders.length;
  const cases = new Set(orders.map((r) => (/\[A550-TEST\] ([A-Z]+\d*)/.exec(r.remark.value) || [])[1]));
  for (const c of ['D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'C01', 'C02', 'C03', 'C04',
    'P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08', 'P09', 'P10', 'P11', 'P12', 'R01', 'R02']) {
    assert.ok(cases.has(c), c);
  }

  const p05 = orders.find((r) => r.remark.value.startsWith('[A550-TEST] P05 App97に有効'));
  const pay = s.app('97').records.find((r) => r.store_payment_lines.value[0].value.order_record_id.value === p05.$id.value);
  assert.ok(pay);
  const allocation = s.app('21').records[0].payment_allocation.value[0].value;
  const invoice = s.app('35').records.find((r) => r.invoice_no.value === allocation.invoice_no.value);
  assert.equal(allocation.invoice_record_id.value, invoice.$id.value);
  assert.equal(orders[0].customer_name.value, '検証店舗');

  await s.run('seed', ...APPLY, '--phase', 'post');
  assert.equal(s.app('16').records.length, count);

  // ローカルの登録記録がなくても、サーバー上の識別値で重複を防ぐ。
  fs.unlinkSync(path.join(s.state, 'seed-state.json'));
  await s.run('seed', ...APPLY, '--phase', 'post');
  assert.equal(s.app('16').records.length, count);

  await s.run('seed', ...APPLY, '--phase', 'performance', '--count', '501');
  assert.equal(s.app('16').records.length, count + 501);
  await s.run('seed', ...APPLY, '--phase', 'performance', '--count', '501');
  assert.equal(s.app('16').records.length, count + 501);
});

function browser(host = HOST, currentApp = '1005') {
  const calls = [];
  const listeners = {};
  const doc = {
    documentElement: null,
    addEventListener(name, fn) { listeners[name] = fn; },
    getElementById() { return null; },
    querySelectorAll() { return []; }
  };
  const window = {
    location: { hostname: host, protocol: 'https:', origin: 'https://' + host, href: 'https://' + host + '/k/' + currentApp + '/' },
    document: doc,
    performance: { now: () => Date.now() },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout,
    open() { return null; },
    kintone: {
      app: { getId: () => Number(currentApp) },
      events: { on() {} },
      api: Object.assign(function (url, method, params) {
        calls.push({ url, method, params });
        return Promise.resolve({ records: [] });
      }, { url: (p) => 'https://' + host + p }),
      proxy() { throw new Error('proxy should not run'); }
    }
  };
  window.window = window;
  const context = vm.createContext({
    window, document: doc, location: window.location, kintone: window.kintone,
    console, URL, URLSearchParams, Promise, Date, setTimeout, clearTimeout
  });
  return { window, context, calls };
}

test('段階ごとに検証用カスタマイズを生成し、通信とリンクを制限する', async (t) => {
  const s = await setup(t);
  const originalConfig = fs.readFileSync(path.join(base, 'store_tasks_config.js'), 'utf8');
  await s.run('build', ...APPLY, '--space', '1');
  const m = s.mapping();

  for (const stage of ['existing', 'estimates', 'price', 'disabled']) {
    await s.run('generate', '--stage', stage);
    const g = U.loadGenerated(m, s.state, stage);
    const names = g.manifest.apps['87'].js.map((f) => f.name);
    assert.equal(names[0], 'a550_test_guard.js');
    if (stage === 'existing') {
      assert.ok(!names.includes('store_tasks_config.js'));
    } else {
      assert.deepEqual(names.slice(-5), ['store_tasks_config.js', 'store_tasks_engine.js', 'store_tasks_estimates.js', 'store_tasks_api.js', 'store_tasks_ui.js']);
      const b = browser(HOST, m.apps['87'].appId);
      for (const f of g.manifest.apps['87'].js.slice(0, 3)) vm.runInContext(g.files[f.path], b.context);
      const configFile = g.manifest.apps['87'].js.find((f) => f.name === 'store_tasks_config.js');
      vm.runInContext(g.files[configFile.path], b.context);
      const cfg = b.window.AYANAS_StoreTasksConfig;
      assert.equal(cfg.ENABLED, stage !== 'disabled');
      assert.equal(cfg.FEATURES.priceUpdate, stage === 'price');
      assert.equal(cfg.FEATURES.scheduledJob, false);
      assert.equal(cfg.FEATURES.lineAutomation, false);
      assert.equal(cfg.APPS.order, Number(m.apps['16'].appId));
      assert.equal(cfg.APPS.tasks, Number(m.apps['tasks'].appId));
      assert.deepEqual([...cfg.ALLOWED_HOSTS], [HOST]);

      const k = b.window.AYANAS_TestEnvironmentGuard.kintone;
      await k.api(k.api.url('/k/v1/records.json', true), 'GET', { app: m.apps['16'].appId });
      await assert.rejects(k.api(k.api.url('/k/v1/records.json', true), 'GET', { app: 16 }));
      await assert.rejects(k.api('https://o5nppg7kb4ly.cybozu.com/k/v1/records.json', 'GET', { app: m.apps['16'].appId }));
      await assert.rejects(k.proxy());
      assert.equal(b.calls.length, 1);
      assert.equal(b.window.AYANAS_TestMeasure.report().api.total, 1);
      assert.equal(b.window.AYANAS_TestEnvironmentGuard.linkAllowed('/k/86/'), false);
      assert.equal(b.window.AYANAS_TestEnvironmentGuard.linkAllowed('/k/' + m.apps['16'].appId + '/'), true);

      const prod = browser('o5nppg7kb4ly.cybozu.com', m.apps['87'].appId);
      for (const f of g.manifest.apps['87'].js) vm.runInContext(g.files[f.path], prod.context);
      assert.equal(prod.window.AYANAS_StoreTasksConfig, undefined);
      assert.equal(prod.calls.length, 0);
    }
    const portal = g.files['app87/floor_portal_config.js'];
    assert.ok(portal.includes('storePortal: ' + m.apps['87'].appId));
    assert.ok(portal.includes('factoryPortal: 0'));
    assert.ok(portal.includes('REFRESH_INTERVAL_MS: 120000'));
  }
  assert.equal(fs.readFileSync(path.join(base, 'store_tasks_config.js'), 'utf8'), originalConfig);
  assert.equal(require(path.join(base, 'store_tasks_config.js')).ENABLED, false);

  await s.run('generate', '--stage', 'price', '--regression');
  const all = U.loadGenerated(m, s.state, 'price');
  assert.ok(all.manifest.apps['16']);
  assert.ok(all.manifest.apps['97']);

  const before = s.calls.length;
  await s.run('deploy', '--stage', 'price');
  assert.equal(s.calls.length, before);

  await s.run('deploy', ...APPLY, '--stage', 'price');
  assert.equal(s.app('87').live.customize.desktop.js[0].file.name, 'a550_test_guard.js');
  await s.run('deploy', ...APPLY, '--stage', 'existing');
  assert.ok(!s.app('87').live.customize.desktop.js.some((f) => f.file.name === 'store_tasks_config.js'));

  s.app('92').live.customize.desktop.js.push({ type: 'URL', url: 'https://example.invalid/other.js' });
  await assert.rejects(s.run('deploy', ...APPLY, '--stage', 'estimates'), /管理していないカスタマイズ/);
});

test('アプリ参照だけを書き換え、金額や件数を変更しない', () => {
  const src = `
    // コメント内の /k/16/ と金額
    const ORDER_APP_ID = 16;
    const amount = 16;
    const APP = { order: 16, factory: 86 };
    const url = '/k/16/show#record=16';
    const re = /\\/k\\//;
    const template = \`/k/\${ORDER_APP_ID}/ \${amount}\`;
  `;
  const r = R.rewriteJs(src, { map: { '16': 1012 }, host: HOST });
  assert.match(r.code, /ORDER_APP_ID = 1012/);
  assert.match(r.code, /const amount = 16/);
  assert.match(r.code, /factory: 0/);
  assert.ok(r.code.includes("'/k/1012/show#record=16'"));
  new vm.Script(r.code);
});

test('保存済みフィールド定義に本番レコードや銀行情報を含めない', () => {
  const text = fs.readFileSync(path.join(dir, 'fields.json'), 'utf8');
  assert.doesNotMatch(text, /o5nppg7kb4ly|三井住友銀行|三菱UFJ銀行|ゆうちょ銀行/);
  const sanitized = D.sanitizeFields({
    email: { type: 'SINGLE_LINE_TEXT', code: 'email', label: 'メール', defaultValue: 'person@example.com' },
    user: { type: 'USER_SELECT', code: 'user', label: '担当者', defaultValue: [{ type: 'USER', code: 'person' }] },
    レコード番号: { type: 'RECORD_NUMBER', code: 'レコード番号', label: 'レコード番号' }
  });
  assert.equal(sanitized.email.defaultValue, undefined);
  assert.equal(sanitized.user.defaultValue, undefined);
  assert.equal(sanitized.レコード番号, undefined);
});
