'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const clone = (x) => JSON.parse(JSON.stringify(x));
const DEV = 'yiuhe8puze3j.cybozu.com';
const PROD = 'o5nppg7kb4ly.cybozu.com';

function rec(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = { value: clone(v) };
  return out;
}
const row = (obj, id) => (id ? { id: String(id), value: rec(obj) } : { value: rec(obj) });
const val = (r, k) => r?.[k]?.value;

function parseQuoted(s) {
  return s.replace(/\\(.)/g, '$1');
}

function setup(appId = 19, host = DEV) {
  const db = { 13: [], 14: [], 16: [], 19: [], 23: [], 27: [], 95: [rec({ $id: '1', $revision: '1', counter_key: 'PCM_PERSONAL_ID', next_seq: '990004' })] };
  const calls = [];
  const handlers = new Map();
  const alerts = [];
  const timers = [];
  const elements = new Map();
  const state = { beforePut: null, fail: null, confirm: true };

  function add(app, data) {
    const list = db[app];
    const r = rec(Object.assign({ $id: String(list.length + 1), $revision: '1' }, data));
    list.push(r);
    return r;
  }

  function query(app, q) {
    q = q || '';
    if (app === 95 && /outsource_company_code/.test(q)) throw { code: 'GAIA_IQ11', message: 'Specified field not found.' };
    if (/outsource_detail\.manage_no/.test(q)) throw { code: 'GAIA_IR02', message: 'Invalid query.' };

    let list = db[app].slice();
    const conditions = [];
    const re = /([^\s()]+)\s*(=|in|>|like)\s*(?:"((?:\\.|[^"\\])*)"|\(((?:"(?:\\.|[^"\\])*"|[\s,])*)\)|(\d+))/g;
    let m;
    while ((m = re.exec(q)) !== null) {
      const field = m[1];
      const op = m[2];
      let values;
      if (op === 'in') {
        values = Array.from((m[4] || '').matchAll(/"((?:\\.|[^"\\])*)"/g), (x) => parseQuoted(x[1]));
      } else {
        values = [m[3] !== undefined ? parseQuoted(m[3]) : m[5]];
      }
      conditions.push({ field, op, values });
    }
    for (const c of conditions) {
      list = list.filter((r) => {
        const values = [];
        if (r[c.field]) values.push(String(r[c.field].value ?? ''));
        for (const f of Object.values(r)) {
          if (Array.isArray(f.value)) {
            for (const sub of f.value) {
              if (sub && sub.value && sub.value[c.field]) values.push(String(sub.value[c.field].value ?? ''));
            }
          }
        }
        if (c.op === '>') return Number(val(r, c.field)) > Number(c.values[0]);
        if (c.op === 'like') return values.some((v) => v.includes(c.values[0]));
        return values.some((v) => c.values.includes(v));
      });
    }
    list.sort((a, b) => Number(val(a, '$id')) - Number(val(b, '$id')));
    if (/order by \$id desc/.test(q)) list.reverse();
    const limit = /limit (\d+)/.exec(q);
    return list.slice(0, limit ? Number(limit[1]) : 100);
  }

  async function request(url, method, body) {
    const app = Number(body.app);
    calls.push({ url, method, body: clone(body) });
    if (state.fail) {
      const failure = state.fail(url, method, body);
      if (failure) throw failure.error;
    }
    if (method === 'GET' && url.endsWith('/records.json')) {
      return {
        records: query(app, body.query).map((r) => {
          if (!body.fields) return clone(r);
          const out = {};
          for (const f of body.fields) if (r[f]) out[f] = clone(r[f]);
          return out;
        }),
      };
    }
    const target = (db[app] || []).find((r) => String(val(r, '$id')) === String(body.id));
    if (!target) throw { code: 'GAIA_RE01', message: 'Record not found' };
    if (method === 'GET') return { record: clone(target) };
    if (method === 'PUT') {
      if (state.beforePut) {
        const hook = state.beforePut;
        state.beforePut = null;
        hook(target, body);
      }
      if (body.revision !== undefined && String(body.revision) !== String(val(target, '$revision'))) {
        throw { code: 'GAIA_CO02', message: 'The record has been updated by another user.', status: 409 };
      }
      for (const [k, v] of Object.entries(body.record)) {
        if (k === 'detail_table') {
          const old = target[k]?.value || [];
          target[k] = {
            value: v.value.map((r, i) => {
              if (r.id) {
                const existing = old.find((o) => String(o.id) === String(r.id));
                return existing;
              }
              return { id: String(1000 + i), value: clone(r.value) };
            }),
          };
        } else {
          target[k] = clone(v);
        }
      }
      target.$revision.value = String(Number(target.$revision.value) + 1);
      return { revision: target.$revision.value };
    }
    throw new Error('Unsupported request');
  }

  function element(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        value: '',
        innerHTML: '',
        textContent: '',
        style: {},
        listeners: {},
        addEventListener(type, fn) { this.listeners[type] = fn; },
        querySelectorAll() { return []; },
        focus() {},
        select() {},
        appendChild(child) { elements.set(child.id, child); },
        remove() { elements.delete(id); },
      });
    }
    return elements.get(id);
  }

  const space = { innerHTML: '' };
  const document = {
    getElementById(id) {
      if (id.endsWith('-panel') && !elements.has(id)) return null;
      return element(id);
    },
    createElement() {
      return {
        style: {},
        children: [],
        listeners: {},
        appendChild(c) { this.children.push(c); },
        addEventListener(t, f) { this.listeners[t] = f; },
        focus() {},
        remove() { if (this.id) elements.delete(this.id); },
      };
    },
    addEventListener() {},
    head: { appendChild() {} },
    body: { appendChild(child) { elements.set(child.id, child); } },
    querySelector() { return null; },
  };

  const kintone = {
    api(url, method, body, success, failure) {
      const p = request(url, method, body);
      if (success || failure) {
        p.then(success, failure);
        return undefined;
      }
      return p;
    },
    app: {
      getId: () => appId,
      record: { getSpaceElement: () => space },
    },
  };
  kintone.api.url = (p) => p;

  const context = {
    console: { log() {}, info() {}, warn() {}, error() {} },
    kintone,
    document,
    location: { hostname: host },
    alert: (m) => alerts.push(String(m)),
    confirm: () => state.confirm,
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {},
    Set, Map, Promise,
  };
  context.window = context;
  vm.createContext(context);

  function load(...files) {
    for (const f of files) {
      const file = path.join(root, 'customize', f);
      vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
    }
  }
  kintone.events = {
    on(events, fn) {
      for (const e of [].concat(events)) {
        if (!handlers.has(e)) handlers.set(e, []);
        handlers.get(e).push(fn);
      }
    },
  };

  async function fire(type, event) {
    let current = Object.assign({ type }, event);
    for (const fn of handlers.get(type) || []) {
      current = await fn(current);
      if (current === false) return false;
    }
    return current;
  }

  function order(no, extra = {}) {
    return add(16, Object.assign({
      manage_no: no,
      customer_code: 'C001',
      customer_name: '架空顧客',
      client_name: '架空利用者',
      kimono_type: '着物',
      kimono_type_code: 'K1',
      kimono_spec: '袷',
      location_status: '本社',
      process_status: '受注',
      work_status: '未着',
      delivery_status: '未納品',
      delivery_no: '',
      completion_date: '',
      detail_table: [],
    }, extra));
  }

  function outsource(nos, codes, extra = {}) {
    return add(27, Object.assign({
      barcode_input: nos[0] || '',
      outsource_detail: nos.map((no) => row({ manage_no: no })),
      processing_details_0: codes.map((code) => row({ processing_code: code, processing_details: '' })),
      outsourcing_status: '出庫中',
    }, extra));
  }

  function master(code, name, productName = name, price = '1500') {
    add(23, { outsource_company_code: code, processing_details: name });
    add(13, { item_code: code, item_name: productName });
    if (price !== null) add(14, { price_key: `C001_K1_${code}_袷`, unit_price: price });
  }

  const puts = () => calls.filter((c) => c.method === 'PUT');
  const deliver = (r) => {
    r.delivery_status.value = '納品済';
    r.location_status.value = '納品済';
    r.$revision.value = String(Number(r.$revision.value) + 1);
  };

  return { db, calls, handlers, alerts, timers, elements, element, state, context, load, fire, add, order, outsource, master, puts, deliver };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function settle() {
  for (let i = 0; i < 10; i += 1) await tick();
}

const batchFiles = {
  30: ['complete_register_engine.js', 'complete_register_desktop.js'],
  34: ['location_inbound_engine.js', 'location_inbound_desktop.js'],
  84: ['internal_work_engine.js', 'internal_work_desktop.js'],
};
const prefixes = { 30: 'cayan-complete-register', 34: 'cayan-location-inbound', 84: 'cayan-internal-work' };

async function batch(app) {
  const e = setup(app);
  e.load('internal_ops_config.js', 'barcode_batch_core.js', 'barcode_batch_ui.js', ...batchFiles[app]);
  await e.fire('app.record.create.show', { record: {} });
  const pending = e.timers.splice(0);
  pending.forEach((t) => t.fn());
  const p = prefixes[app];
  if (app === 34) e.element(p + '-dest').value = '店舗';
  if (app === 84) e.element(p + '-status').value = '再直し中';
  const statusId = app === 84 ? p + '-msg' : p + '-status';
  return Object.assign(e, {
    async scan(no) {
      const input = e.element(p + '-barcode');
      input.value = no;
      input.listeners.keydown({ key: 'Enter', target: input, preventDefault() {}, stopPropagation() {} });
      await settle();
    },
    async submit() {
      const id = app === 34 ? p + '-panel-submit' : p + '-submit';
      e.element(id).listeners.click();
      await settle();
    },
    table: () => e.element(p + '-tbody').innerHTML,
    status: () => e.element(statusId).innerHTML,
  });
}

for (const dest of ['工場', '本社', '店舗']) {
  test(`App34: 納品済み商品は${dest}への入庫時に読み取りを拒否する`, async () => {
    const e = await batch(34);
    e.element('cayan-location-inbound-dest').value = dest;
    const o = e.order('B-TEST-001', { delivery_status: '納品済', location_status: '納品済' });
    const before = clone(o);
    await e.scan('B-TEST-001');
    assert.match(e.status(), /納品済のため更新できません/);
    assert.doesNotMatch(e.table(), /B-TEST-001/);
    await e.submit();
    assert.equal(e.puts().length, 0);
    assert.deepEqual(o, before);
    const plan = e.context.CAYANAS_LocationInboundEngine.buildInboundPutRecord(dest, {
      deliveryStatus: '納品済', locationStatus: dest,
    });
    assert.equal(plan.skipReason, 'delivered');
    assert.equal(plan.record, null);
  });
}

test('App34: 読み取り後に納品済みになった商品は更新直前に拒否する', async () => {
  const e = await batch(34);
  const o = e.order('B-TEST-001');
  await e.scan('B-TEST-001');
  e.deliver(o);
  const before = clone(o);
  await e.submit();
  assert.equal(e.puts().length, 0);
  assert.deepEqual(o, before);
  assert.match(e.table(), /納品済のため更新できません/);
});

for (const dest of ['工場', '本社', '店舗']) {
  for (const completed of [false, true]) {
    test(`App34: ${completed ? '完了済み' : '未完了'}・未納品の商品は${dest}へ入庫できる`, async () => {
      const e = await batch(34);
      e.element('cayan-location-inbound-dest').value = dest;
      const o = e.order('B-TEST-001', {
        location_status: '外注先',
        process_status: completed ? '完了' : '外注戻り',
        work_status: completed ? '仕上げ完了' : '再直し中',
      });
      await e.scan('B-TEST-001');
      await e.submit();
      assert.equal(val(o, 'location_status'), dest);
      assert.equal(e.puts()[0].body.revision, '1');
      if (completed) assert.equal(val(o, 'process_status'), '完了');
      assert.match(e.status(), /成功: 1 件/);
    });
  }
}

test('App34: A550の完了品は従来どおり店舗入庫で引き取り待ちになる', async () => {
  const e = await batch(34);
  const o = e.order('B-TEST-001', {
    customer_code: 'A550', process_status: '完了', location_status: '店舗',
    delivery_status: '納品待ち', delivery_no: 'N-TEST',
  });
  await e.scan('B-TEST-001');
  await e.submit();
  assert.equal(val(o, 'delivery_status'), '引き取り待ち');
  assert.equal(e.puts()[0].body.revision, '1');
});

for (const app of [30, 34, 84]) {
  test(`App${app}: 通常更新では取得時のrevisionを送信する`, async () => {
    const e = await batch(app);
    const o = e.order('B-TEST-001');
    o.$revision.value = '7';
    await e.scan('B-TEST-001');
    await e.submit();
    assert.equal(e.puts().length, 1);
    assert.equal(e.puts()[0].body.revision, '7');
    assert.equal(val(o, '$revision'), '8');
    assert.doesNotMatch(e.table(), /B-TEST-001/);
  });

  test(`App${app}: 同時更新は上書きせず、競合した商品だけ一覧に残す`, async () => {
    const e = await batch(app);
    const a = e.order('B-TEST-001');
    const b = e.order('B-TEST-002');
    await e.scan('B-TEST-001');
    await e.scan('B-TEST-002');
    // 一覧は新しい読み取りが先頭。B-TEST-002 を先に処理する。
    e.state.beforePut = (target) => e.deliver(target);
    await e.submit();
    assert.equal(val(b, 'delivery_status'), '納品済');
    assert.equal(val(b, 'location_status'), '納品済');
    assert.equal(val(b, '$revision'), '2');
    assert.equal(val(a, '$revision'), '2');
    assert.match(e.table(), /B-TEST-002/);
    assert.doesNotMatch(e.table(), /B-TEST-001/);
    assert.match(e.table(), /他の操作で更新されました。最新の状態を確認してください/);
    assert.equal(e.puts().length, 2);

    await e.submit();
    assert.equal(e.puts().length, 2);
    assert.match(e.table(), /納品済のため更新できません/);
  });

  test(`App${app}: revisionを取得できない場合は更新しない`, async () => {
    const e = await batch(app);
    const o = e.order('B-TEST-001');
    await e.scan('B-TEST-001');
    delete o.$revision;
    await e.submit();
    assert.equal(e.puts().length, 0);
    assert.match(e.table(), /リビジョン番号を取得できない/);
  });

  test(`App${app}: 未納品に戻した再加工品は更新できる`, async () => {
    const e = await batch(app);
    const o = e.order('B-TEST-001', {
      delivery_status: '未納品', location_status: '本社',
      process_status: '外注戻り', work_status: '再直し中',
    });
    if (app === 84) e.element('cayan-internal-work-status').value = '修理中';
    await e.scan('B-TEST-001');
    await e.submit();
    assert.equal(e.puts().length, 1);
    assert.equal(val(o, '$revision'), '2');
  });
}

function outsourceEnv() {
  const e = setup(27);
  e.load('gaityuusyuko.js', 'additional_item_engine.js', 'outsource_additional_item_sync.js');
  return e;
}
function outsourceEvent(no, codes = ['TG01'], extraNos = []) {
  return {
    record: rec({
      barcode_input: no,
      outsource_detail: extraNos.map((n) => row({ manage_no: n })),
      processing_details_0: codes.map((c) => row({ processing_code: c, processing_details: '' })),
      outsourcing_status: '出庫中',
    }),
  };
}

test('App27: 納品済み商品の新規外注出庫は保存前に拒否する', async () => {
  const e = outsourceEnv();
  const o = e.order('B-TEST-001', { delivery_status: '納品済', location_status: '納品済' });
  const before = clone(o);
  assert.equal(await e.fire('app.record.create.submit', outsourceEvent('B-TEST-001')), false);
  assert.equal(e.puts().length, 0);
  assert.deepEqual(o, before);
  assert.match(e.alerts.join('\n'), /納品済のため更新できません/);
});

test('App27: 明細の別行に納品済み商品がある場合も保存前に拒否する', async () => {
  const e = outsourceEnv();
  e.order('B-TEST-001');
  e.order('B-TEST-002', { delivery_status: '納品済' });
  assert.equal(await e.fire('app.record.create.submit', outsourceEvent('B-TEST-001', ['TG01'], ['B-TEST-002'])), false);
  assert.equal(e.puts().length, 0);
});

test('App27: 通常の外注出庫と再保存はrevision付きで更新し、明細を重複させない', async () => {
  const e = outsourceEnv();
  e.master('TG01', '外注加工A');
  const o = e.order('B-TEST-001', { work_status: '再直し中' });
  const saved = await e.fire('app.record.create.submit', outsourceEvent('B-TEST-001'));
  assert.notEqual(saved, false);
  assert.equal(val(o, 'process_status'), '外注中');
  assert.equal(val(o, 'location_status'), '外注先');
  assert.deepEqual(e.puts().map((p) => p.body.revision), ['1']);
  assert.equal(val(o, 'detail_table').length, 0);

  const slip = e.add(27, {});
  Object.assign(slip, clone(saved.record), { $id: slip.$id, $revision: slip.$revision });
  await e.fire('app.record.create.submit.success', { record: clone(slip) });
  assert.equal(val(o, 'detail_table').length, 1);

  const edited = await e.fire('app.record.edit.submit', { recordId: val(slip, '$id'), record: clone(slip) });
  assert.notEqual(edited, false);
  await e.fire('app.record.edit.submit.success', { record: clone(edited.record) });
  assert.equal(val(o, 'detail_table').length, 1);
  assert.ok(e.puts().every((p) => p.body.revision !== undefined));
});

test('App27: 同時に納品された場合は上書きせず保存を止める', async () => {
  const e = outsourceEnv();
  const o = e.order('B-TEST-001');
  e.state.beforePut = (target) => e.deliver(target);
  assert.equal(await e.fire('app.record.create.submit', outsourceEvent('B-TEST-001')), false);
  assert.equal(val(o, 'delivery_status'), '納品済');
  assert.equal(val(o, 'location_status'), '納品済');
  assert.equal(val(o, 'process_status'), '受注');
  assert.match(e.alerts.join('\n'), /他の操作で更新されました/);
});

test('App27: 納品後も既存の外注伝票は訂正でき、受注は変更しない', async () => {
  const e = outsourceEnv();
  e.master('TG01', '外注加工A');
  const o = e.order('B-TEST-001', { delivery_status: '納品済', location_status: '納品済' });
  const slip = e.outsource(['B-TEST-001'], ['TG01']);
  const before = clone(o);
  const result = await e.fire('app.record.edit.submit', { recordId: val(slip, '$id'), record: clone(slip) });
  assert.notEqual(result, false);
  await e.fire('app.record.edit.submit.success', { record: clone(result.record) });
  assert.deepEqual(o, before);
  assert.equal(e.puts().length, 0);
  assert.match(e.alerts.join('\n'), /外注出庫伝票のみ保存/);
});

test('App27: 既存伝票へ別の納品済み商品を追加することは拒否する', async () => {
  const e = outsourceEnv();
  e.order('B-TEST-001');
  e.order('B-TEST-002', { delivery_status: '納品済' });
  const slip = e.outsource(['B-TEST-001'], ['TG01']);
  const result = await e.fire('app.record.edit.submit', {
    recordId: val(slip, '$id'),
    record: outsourceEvent('B-TEST-002').record,
  });
  assert.equal(result, false);
  assert.equal(e.puts().length, 0);
});

test('App27: 保存後の同期中に納品された場合、再取得して加工明細を追加しない', async () => {
  const e = outsourceEnv();
  e.master('TG01', '外注加工A');
  const o = e.order('B-TEST-001');
  const slip = e.outsource(['B-TEST-001'], ['TG01']);
  e.state.beforePut = (target) => e.deliver(target);
  const result = await e.context.CAYANAS_AdditionalItemEngine.syncOrderDetailsFromApp27Record(slip);
  assert.equal(val(o, 'detail_table').length, 0);
  assert.equal(result.added.length, 0);
  assert.match(result.warnings.join('\n'), /納品済/);
});

test('App27: 同期中の競合では最新の明細を保持して再追加する', async () => {
  const e = outsourceEnv();
  e.master('TG01', '外注加工A');
  const o = e.order('B-TEST-001');
  const slip = e.outsource(['B-TEST-001'], ['TG01']);
  e.state.beforePut = (target) => {
    target.detail_table.value.push(row({ item_code: 'OTHER', item_name: '別の加工' }, '1'));
    target.$revision.value = '2';
  };
  const result = await e.context.CAYANAS_AdditionalItemEngine.syncOrderDetailsFromApp27Record(slip);
  assert.equal(result.errors.length, 0);
  assert.deepEqual(val(o, 'detail_table').map((r) => val(r.value, 'item_code')), ['OTHER', 'TG01']);
  assert.deepEqual(e.puts().map((p) => p.body.revision), ['1', '2']);
});

test('App27: 同期の通信エラーは原因を表示し、再保存で復旧できる', async () => {
  const e = outsourceEnv();
  e.master('TG01', '外注加工A');
  const o = e.order('B-TEST-001');
  const slip = e.outsource(['B-TEST-001'], ['TG01']);
  e.state.fail = (url, method) => method === 'PUT' ? { error: {} } : null;
  await e.fire('app.record.edit.submit.success', { record: clone(slip) });
  assert.match(e.alerts.join('\n'), /通信または保存に失敗しました/);
  e.state.fail = null;
  await e.fire('app.record.edit.submit.success', { record: clone(slip) });
  assert.equal(val(o, 'detail_table').length, 1);
});

for (const app of [16, 19, 27]) {
  test(`App${app}: 共通エンジンはApp23の加工内容を参照し、App95に通信しない`, async () => {
    const e = setup(app);
    e.load('additional_item_engine.js');
    e.master('TG01', '外注加工A', '商品A');
    e.master('TG03', '外注加工C', '');
    e.master('TG06', '', '');
    const counter = clone(e.db[95]);
    const E = e.context.CAYANAS_AdditionalItemEngine;
    assert.equal(E.VERSION, '1.2.3');
    assert.equal(E.APP.outsourceProcessing, 23);
    const a = await E.resolveProductByProcessingCode('TG01');
    const c = await E.resolveProductByProcessingCode('TG03');
    const f = await E.resolveProductByProcessingCode('TG06');
    assert.equal(a.itemName, '商品A');
    assert.equal(a.masterName, '外注加工A');
    assert.equal(c.itemName, '外注加工C');
    assert.equal(f.itemName, 'TG06');
    assert.equal((await E.resolveProductByProcessingCode('NONE')).kind, 'master_missing');
    assert.ok(e.calls.some((c) => c.body.app === 23));
    assert.ok(e.calls.every((c) => c.body.app !== 95));
    assert.deepEqual(e.db[95], counter);
    const pcm = fs.readFileSync(path.join(root, 'customize/pcm_config.js'), 'utf8');
    assert.match(pcm, /COUNTER_APP_ID\s*=\s*95/);
  });
}

function deliveryEvent(nos, extra = {}) {
  return {
    record: rec(Object.assign({
      customer_code: 'C001',
      delivery_detail: nos.map((no) => row({ manage_no: no })),
    }, extra)),
  };
}
function deliveryEnv(host = DEV, order = ['additional_item_engine.js', 'delivery_additional_item_guard.js']) {
  const e = setup(19, host);
  e.load(...order);
  return e;
}
function line(code, price, extra = {}) {
  return row(Object.assign({
    item_code: code, item_name: code, unit_price: price, qty: '1', price_unconfirmed: [],
  }, extra));
}

for (const fallback of [false, true]) {
  test(`App27検索: 501件以上でも古い外注出庫を照合する（${fallback ? '代替の全件取得' : '通常検索'}）`, async () => {
    const e = deliveryEnv();
    e.master('TG01', '外注加工A');
    e.master('TG02', '外注加工B');
    e.outsource(['B-TEST-001'], ['TG01']);
    for (let i = 0; i < 1001; i += 1) {
      e.outsource([fallback ? `B-OTHER-${i}` : 'B-TEST-001'], ['TG02'], { outsourcing_status: '取消' });
    }
    if (fallback) {
      e.state.fail = (url, method, body) => (
        Number(body.app) === 27 && /^manage_no in/.test(body.query || '')
          ? { error: { code: 'GAIA_IR02', message: 'query failed' } }
          : null
      );
    }
    const o = e.order('B-TEST-001');
    const result = await e.fire('app.record.create.submit', deliveryEvent(['B-TEST-001']));
    assert.match(result.error, /TG01/);
    assert.doesNotMatch(result.error, /TG02/);

    const searches = e.calls.filter((c) => c.body.app === 27);
    assert.ok(searches.length >= 3);
    assert.ok(searches.every((c) => !c.body.query.includes('outsource_detail.manage_no')));
    if (!fallback) assert.match(searches[0].body.query, /^manage_no in \("B-TEST-001"\)/);

    o.detail_table.value.push(line('TG01', '1500'));
    const ok = await e.fire('app.record.create.submit', deliveryEvent(['B-TEST-001']));
    assert.equal(ok.error, undefined);
  });
}

test('App27検索: ちょうど500件でも次ページを確認し、部分一致を除外する', async () => {
  const e = deliveryEnv();
  e.master('TG01', '外注加工A');
  e.master('TG02', '外注加工B');
  for (let i = 0; i < 500; i += 1) e.outsource(['B-TEST-001'], ['TG01']);
  e.outsource(['B-TEST-0010'], ['TG02']);
  e.order('B-TEST-001');
  const result = await e.fire('app.record.create.submit', deliveryEvent(['B-TEST-001']));
  assert.match(result.error, /TG01/);
  assert.doesNotMatch(result.error, /TG02/);
  assert.equal(e.calls.filter((c) => c.body.app === 27).length, 2);
});

test('App27検索: 通常検索と代替検索の両方が失敗した場合は納品を保存しない', async () => {
  const e = deliveryEnv();
  e.order('B-TEST-001');
  e.state.fail = (url, method, body) => Number(body.app) === 27
    ? { error: { code: 'NETWORK', message: '接続エラー' } } : null;
  const result = await e.fire('app.record.create.submit', deliveryEvent(['B-TEST-001']));
  assert.match(result.error, /納品書を保存していません/);
  assert.match(result.error, /接続エラー/);
});

test('App27検索: 途中のページ取得に失敗した場合、不完全な結果で許可しない', async () => {
  const e = deliveryEnv();
  e.master('TG01', '外注加工A');
  for (let i = 0; i < 501; i += 1) e.outsource(['B-TEST-001'], ['TG01']);
  e.order('B-TEST-001', { detail_table: [line('TG01', '100')] });
  e.state.fail = (url, method, body) => Number(body.app) === 27 && /\$id >/.test(body.query || '')
    ? { error: { code: 'NETWORK', message: '途中で切断' } } : null;
  const result = await e.fire('app.record.create.submit', deliveryEvent(['B-TEST-001']));
  assert.match(result.error, /途中で切断/);
});

test('App19: 以前の読み込み順ではチェックが登録されない', async () => {
  const e = deliveryEnv(DEV, ['delivery_additional_item_guard.js', 'additional_item_engine.js']);
  assert.equal(e.handlers.has('app.record.create.submit'), false);
});

for (const type of ['app.record.create.submit', 'app.record.edit.submit']) {
  test(`App19 ${type}: 加工登録漏れと価格未定を検出する`, async () => {
    const e = deliveryEnv();
    e.master('TG01', '外注加工A');
    e.outsource(['B-TEST-001'], ['TG01']);
    const o = e.order('B-TEST-001');
    let result = await e.fire(type, deliveryEvent(['B-TEST-001']));
    assert.match(result.error, /追加加工の登録漏れ/);

    o.detail_table.value = [line('TG01', '', { price_unconfirmed: ['価格未定'] })];
    result = await e.fire(type, deliveryEvent(['B-TEST-001']));
    assert.match(result.error, /価格未確定/);

    o.detail_table.value = [line('TG01', '0', { price_unconfirmed: ['価格未定'] })];
    result = await e.fire(type, deliveryEvent(['B-TEST-001']));
    assert.match(result.error, /価格未確定/);

    o.detail_table.value = [line('TG01', '0')];
    result = await e.fire(type, deliveryEvent(['B-TEST-001']));
    assert.equal(result.error, undefined);
  });
}

const allowedCases = [
  ['正規の0円加工', [line('TG01', '0')]],
  ['文字列ではない数値の0円加工', [line('TG01', 0)]],
  ['負の金額による値引き', [line('TG01', '1500'), line('DISCOUNT', '-300', { item_name: '値引き' })]],
  ['値引きで合計0円', [line('TG01', '1500'), line('DISCOUNT', '-1500', { item_name: '値引き' })]],
  ['値引き後の単価', [line('TG01', '1000', { item_name: '値引き適用' })]],
  ['価格未定フラグのない空欄単価', [line('TG01', '')]],
];

for (const [name, lines] of allowedCases) {
  test(`App19: ${name}は新規保存と再保存ができる`, async () => {
    const e = deliveryEnv();
    e.master('TG01', '外注加工A', '外注加工A', '0');
    e.outsource(['B-TEST-001'], ['TG01']);
    const o = e.order('B-TEST-001', { detail_table: lines });
    const before = clone(o);
    for (const type of ['app.record.create.submit', 'app.record.edit.submit']) {
      const result = await e.fire(type, deliveryEvent(['B-TEST-001']));
      assert.equal(result.error, undefined);
    }
    assert.deepEqual(o, before);
    assert.equal(e.puts().length, 0);
  });
}

test('App27: 価格マスタが0円なら確定した0円加工として追加し、納品できる', async () => {
  const e = setup(27);
  e.load('additional_item_engine.js');
  e.master('TG01', '無償加工', '無償加工', '0');
  e.master('TG02', '価格なし', '価格なし', null);
  const o = e.order('B-TEST-001');
  const slip = e.outsource(['B-TEST-001'], ['TG01', 'TG02']);
  await e.context.CAYANAS_AdditionalItemEngine.syncOrderDetailsFromApp27Record(slip);
  const rows = val(o, 'detail_table');
  assert.equal(val(rows[0].value, 'unit_price'), 0);
  assert.deepEqual(val(rows[0].value, 'price_unconfirmed'), []);
  assert.deepEqual(val(rows[1].value, 'price_unconfirmed'), ['価格未定']);
});

test('App19: 外注なし、取消済み外注、管理番号のない値引き行は保存できる', async () => {
  const e = deliveryEnv();
  e.master('TG01', '外注加工A');
  e.order('B-TEST-001');
  e.outsource(['B-TEST-001'], ['TG01'], { outsourcing_status: '取消' });
  e.outsource(['B-TEST-001'], ['TG01'], { outsourcing_status: 'キャンセル' });
  const event = deliveryEvent(['B-TEST-001']);
  event.record.delivery_detail.value.push(row({ manage_no: '', item_name: '値引き', unit_price: '-100' }));
  const result = await e.fire('app.record.create.submit', event);
  assert.equal(result.error, undefined);
});

test('App19: 既存納品書の取消は、加工登録漏れや価格未定があっても保存できる', async () => {
  const e = deliveryEnv();
  e.master('TG01', '外注加工A');
  e.outsource(['B-TEST-001'], ['TG01']);
  e.order('B-TEST-001', { detail_table: [line('X', '', { price_unconfirmed: ['価格未定'] })] });
  const cancelled = await e.fire('app.record.edit.submit', deliveryEvent(['B-TEST-001'], { aggregation_status: '取消' }));
  assert.equal(cancelled.error, undefined);
  const created = await e.fire('app.record.create.submit', deliveryEvent(['B-TEST-001'], { aggregation_status: '取消' }));
  assert.ok(created.error);
});

test('App19: 例外的な納品を判別する専用項目はなく、未登録加工と価格未定は停止する', async () => {
  const e = deliveryEnv();
  e.master('TG01', '外注加工A');
  e.outsource(['B-TEST-001'], ['TG01']);
  e.order('B-TEST-001', {
    customer_code: 'A550', delivery_status: '納品済',
    detail_table: [line('X', '', { price_unconfirmed: ['価格未定'] })],
  });
  const result = await e.fire('app.record.create.submit', deliveryEvent(['B-TEST-001'], { customer_code: 'A550' }));
  assert.match(result.error, /追加加工の登録漏れ/);
  assert.match(result.error, /価格未確定/);
});

test('App19: 本番ホストでは承認前の納品前チェックを有効にしない', async () => {
  const e = deliveryEnv(PROD);
  assert.equal(e.handlers.has('app.record.create.submit'), false);
  assert.equal(e.handlers.has('app.record.edit.submit'), false);
  assert.equal(e.context.CAYANAS_DeliveryAdditionalItemGuard, undefined);
});

async function completionEnv(missing) {
  const e = setup(19);
  e.load(
    'internal_ops_config.js',
    'complete_register_engine.js',
    'delivery_completion_guard.js',
    'additional_item_engine.js',
    'delivery_additional_item_guard.js',
  );
  e.master('TG01', '外注加工A');
  e.outsource(['B-TEST-001'], ['TG01']);
  const o = e.order('B-TEST-001', { detail_table: missing ? [] : [line('TG01', '0')] });
  const promise = e.fire('app.record.create.submit', deliveryEvent(['B-TEST-001']));
  await settle();
  const dialog = e.elements.get('cayan-delivery-complete-confirm');
  assert.ok(dialog);
  const buttons = [];
  const walk = (n) => {
    if (n.textContent === '完了して納品書を作成') buttons.push(n);
    (n.children || []).forEach(walk);
  };
  walk(dialog);
  buttons[0].listeners.click();
  return { e, o, result: await promise };
}

test('App19: 未完了商品でも納品前チェックに通らなければ完了登録しない', async () => {
  const { e, o, result } = await completionEnv(true);
  assert.match(result.error, /追加加工の登録漏れ/);
  assert.equal(e.puts().length, 0);
  assert.equal(val(o, 'process_status'), '受注');
});

test('App19: 未完了商品を確認のうえ納品する既存の例外処理は維持する', async () => {
  const { e, o, result } = await completionEnv(false);
  assert.equal(result.error, undefined);
  assert.equal(e.puts().length, 1);
  assert.equal(val(o, 'process_status'), '完了');
});

test('App16: 共通エンジンでも価格未定を手動解除できる', async () => {
  const e = setup(16);
  e.load('additional_item_engine.js', 'order_price_unconfirmed_clear.js');
  const detail = line('TG01', '0', { price_unconfirmed: ['価格未定'] });
  const event = {
    record: { detail_table: { value: [detail] } },
    changes: { row: detail },
  };
  const result = await e.fire('app.record.edit.change.unit_price', event);
  assert.deepEqual(clone(val(result.changes.row.value, 'price_unconfirmed')), []);
  assert.equal(e.calls.length, 0);
});
