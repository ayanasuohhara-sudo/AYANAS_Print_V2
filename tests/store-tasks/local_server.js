'use strict';
// ローカルのブラウザ検証専用。外部のkintoneには接続しない。
const http = require('http');
const fs = require('fs');
const path = require('path');
const repo = path.resolve(__dirname, '../..');
const base = path.join(repo, 'customize/store-tasks');
const E = require(path.join(base, 'store_tasks_engine'));
const API = require(path.join(base, 'store_tasks_api'));
const defaultConfig = require(path.join(base, 'store_tasks_config'));
const schema = require(path.join(base, 'schema.json'));
const { createMock, order } = require('./mock_kintone');

const port = Number(process.env.PORT || 8787);
const config = JSON.parse(JSON.stringify(defaultConfig));
config.ENABLED = true;
Object.assign(config.APPS, { tasks: 101, history: 102, estimates: 103, settings: 104 });

let mock;
let user = 'admin';
let counter = 0;
let legacyErrors = [];
let latency = 0;

function addOrder(data) {
  counter += 1;
  return mock.seed('order', order(Object.assign({
    manage_no: 'A550-TEST-' + String(counter).padStart(3, '0'),
    order_date: E.today(new Date()),
    deadline: E.addDays(E.today(new Date()), 1)
  }, data || {})));
}

async function reset(mode) {
  mock = createMock({ schema });
  user = 'admin';
  latency = 0;
  counter = 0;
  legacyErrors = [];
  mock.seed('customer', { personal_customer_id: 'P001', customer_name: 'テスト顧客A', phone: '000-0000-0001', mobile_phone: '', line_permission: '同意' });
  mock.seed('customer', { personal_customer_id: 'P002', customer_name: 'テスト顧客B', phone: '', mobile_phone: '', line_permission: '不同意' });
  mock.seed('customer', { personal_customer_id: 'P003', customer_name: 'テスト顧客C', phone: '000-0000-0003', mobile_phone: '', line_permission: '未設定' });
  mock.seed('settings', {
    st_setting_key: 'A550',
    st_settings_json: JSON.stringify(Object.assign({}, E.DEFAULT_SETTINGS, { admins: ['admin'], staff: ['staff1', 'staff2'] })),
    st_initialized: '未実施'
  });
  addOrder({ personal_customer_id: 'P003', client_name: 'テスト顧客C', kimono_type: '羽織' });
  if (mode === 'initial') {
    addOrder({ personal_customer_id: 'P003', client_name: 'テスト顧客C', kimono_type: '帯' });
    return;
  }
  const service = API.createService({
    config, engine: E, request: mock.request, host: 'localhost',
    getUser: () => ({ code: 'admin' }), retryDelay: 0
  });
  if (mode === 'stage3') {
    const baseOrder = { location_status: '工場', delivery_status: '未納品', process_status: '問合中', work_status: '問合せ・見積り' };
    const detail = (price) => [{
      id: '1', value: {
        item_code: { value: 'X1' }, item_name: { value: '着物修理' },
        qty: { value: '1' }, unit_price: { value: price }, amount: { value: price },
        price_unconfirmed: { value: price === '' ? ['価格未定'] : [] }
      }
    }];
    addOrder(Object.assign({}, baseOrder, { detail_table: detail(''), remark: '検証用：まだ見積りを連絡していない' })); // 2
    const contacted = addOrder(Object.assign({}, baseOrder, { detail_table: detail('3000'), remark: '検証用：12月20日に電話で見積りを伝えた' })); // 3
    addOrder(Object.assign({}, baseOrder, { process_status: '受注', work_status: '未着', detail_table: detail(''), remark: '検証用：価格確認のみ' })); // 4
    mock.seed('delivery', {
      customer_code: 'A550', delivery_no: 'T-D001', aggregation_status: '取消', invoice_status: '未請求',
      delivery_date: E.today(new Date()),
      delivery_detail: [{ id: '1', value: { manage_no: { value: E.text(contacted, 'manage_no') } } }]
    });
    mock.db.__comments = { '16:3': [{ text: '検証用コメント：お客様の回答待ち', createdAt: new Date().toISOString(), creator: { code: 'staff1' } }] };
    return;
  }
  const p = await service.previewInitial();
  await service.executeInitial(p.orderIds);
  addOrder();
  addOrder({ kimono_type: '帯' });
  addOrder({ kimono_type: 'コート' });
  addOrder({ location_status: '工場', process_status: '工場作業中', work_status: '修理中', delivery_status: '未納品' });
  const warning = addOrder({ personal_customer_id: 'P002', client_name: 'テスト顧客B' });
  warning.detail_table.value[0].value.unit_price.value = '';
  warning.detail_table.value[0].value.amount.value = '';
  warning.detail_table.value[0].value.price_unconfirmed.value = ['価格未定'];
  addOrder({ personal_customer_id: '', client_name: '個人顧客IDなしのテスト' });
  addOrder({ personal_customer_id: 'P003', location_status: '工場', delivery_status: '引き取り待ち' });
  addOrder({ customer_code: 'A336', client_name: '他店舗テスト' });
  await service.sync();
  const last = mock.rows('tasks').find((t) => E.text(t, 'st_order_id') === '7');
  if (last) {
    mock.change('tasks', E.idOf(last), {
      st_initial_due: E.addDays(E.today(new Date()), -1),
      st_due_date: E.addDays(E.today(new Date()), -1)
    });
  }
  if (mode === 'estimates') {
    const baseOrder = { location_status: '工場', delivery_status: '未納品', process_status: '問合中', work_status: '問合せ・見積り' };
    const detail = (id, price, unconfirmed) => ({
      id: String(id), value: {
        item_code: { value: 'X' + id }, item_name: { value: id === 1 ? '着物修理' : '丸洗い' },
        qty: { value: '1' }, unit_price: { value: price }, amount: { value: price },
        price_unconfirmed: { value: unconfirmed ? ['価格未定'] : [] }
      }
    });
    addOrder(Object.assign({}, baseOrder, { detail_table: [detail(1, '', true), detail(2, '1000', false)] })); // 10
    addOrder(Object.assign({}, baseOrder, { work_status: '未着' })); // 11
    addOrder(Object.assign({}, baseOrder, { personal_customer_id: 'P002', client_name: 'テスト顧客B' })); // 12
    addOrder(Object.assign({}, baseOrder, { process_status: '受注', work_status: '未着' })); // 13 手動追加用
    addOrder(Object.assign({}, baseOrder, { process_status: '受注', work_status: '未着', detail_table: [detail(1, '', true)] })); // 14
    const blocked = addOrder(Object.assign({}, baseOrder, { detail_table: [detail(1, '', true)] })); // 15
    mock.seed('delivery', {
      customer_code: 'A550', delivery_no: 'D-TEST-001', aggregation_status: '有効', invoice_status: '未請求',
      delivery_detail: [{ id: '1', value: { manage_no: { value: E.text(blocked, 'manage_no') } } }]
    });
    await service.sync();
  }
  if (mode === 'large') {
    for (let i = 0; i < 350; i += 1) {
      const pcm = 'P' + String(100 + (i % 60));
      if (i < 60) mock.seed('customer', { personal_customer_id: pcm, customer_name: '負荷テスト顧客' + i, phone: '000-0000-0000', mobile_phone: '', line_permission: '同意' });
      const data = { personal_customer_id: pcm, client_name: '負荷テスト顧客' + (i % 60) };
      if (i % 10 === 0) Object.assign(data, { process_status: '問合中', work_status: '問合せ・見積り', location_status: '工場', delivery_status: '未納品' });
      else if (i % 3 !== 0) Object.assign(data, { process_status: '工場作業中', work_status: '修理中', location_status: '工場', delivery_status: '未納品' });
      addOrder(data);
    }
    await service.sync();
  }
}

const scripts = {
  87: ['work_status_labels.js', 'hub_nav_config.js', 'hub_nav.js', 'floor_portal_config.js', 'floor_portal_engine.js', 'floor_portal_desktop.js'],
  92: ['store_payment_status.js', 'store_deadline_config.js', 'store_deadline_engine.js', 'store_payment_config.js', 'store_payment_engine.js', 'store_pickup_shared.js', 'store_pickup_api.js', 'store_deadline_desktop.js', 'store_deadline_pickup.js']
};
const styles = { 87: ['hub_nav.css', 'floor_portal.css'], 92: ['store_deadline.css'] };

function page(app, url) {
  const disabled = url.searchParams.get('disabled') === '1';
  const c = Object.assign({}, config, { ENABLED: !disabled });
  const baselineApp = app === 86 ? 87 : app;
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>A550 ローカル検証 App${app}</title>
${styles[baselineApp].map((f) => `<link rel="stylesheet" href="/customize/store-tasks/baseline/app${baselineApp}/${f}">`).join('')}
<link rel="stylesheet" href="/customize/store-tasks/store_tasks.css">
<style>body{margin:0;font-family:sans-serif;background:#f8fafc}.demo{padding:10px 16px;background:#fff3cd;font-size:13px;display:flex;gap:8px;flex-wrap:wrap;align-items:center}.contents-gaia{padding:12px}</style>
</head><body>
<div class="demo"><strong>ローカル検証（架空データ）</strong>
<a href="/k/87/">App87</a><a href="/k/92/">App92</a>
<label>ユーザー <select id="demo-user">${['admin', 'staff1', 'staff2', 'unknown'].map((u) => `<option ${u === user ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
<button data-demo="reset">通常データに戻す</button>
<button data-demo="initial">初期移行前に戻す</button>
<button data-demo="estimates">見積りデータを表示</button>
<button data-demo="add">出来上がり商品を追加</button>
<button data-demo="fail">次回の履歴保存を失敗させる</button>
<span id="demo-status"></span></div>
<div id="header"></div><div class="contents-gaia"></div>
<script>
const demoEvents = {};
const demoUser = ${JSON.stringify(user)};
async function demoPost(url, body) {
 const r = await fetch(url, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body || {})});
 const j = await r.json();
 if (!r.ok) throw j;
 return j;
}
window.kintone = {
 app: {getId:()=>${app}, getHeaderSpaceElement:()=>document.getElementById('header'), record:{getHeaderMenuSpaceElement:()=>null}},
 getLoginUser:()=>({code:demoUser,name:demoUser}),
 events:{on:(names,fn)=>{for(const n of [].concat(names)){(demoEvents[n]=demoEvents[n]||[]).push(fn);}}},
 api: function(path,method,body){return demoPost('/api',{path,method,body});}
};
kintone.api.url=(p)=>p;
document.getElementById('demo-user').addEventListener('change',async e=>{await demoPost('/control',{action:'user',user:e.target.value});location.reload();});
document.querySelectorAll('[data-demo]').forEach(b=>b.addEventListener('click',async()=>{
 await demoPost('/control',{action:b.dataset.demo});
 if(['reset','initial','estimates'].includes(b.dataset.demo)) location.href='/k/87/';
 else document.getElementById('demo-status').textContent='設定しました';
}));
</script>
${scripts[baselineApp].map((f) => `<script src="/customize/store-tasks/baseline/app${baselineApp}/${f}"></script>`).join('\n')}
<script src="/customize/store-tasks/store_tasks_config.js"></script>
<script>Object.assign(window.AYANAS_StoreTasksConfig, ${JSON.stringify(c)});</script>
<script src="/customize/store-tasks/store_tasks_engine.js"></script>
<script src="/customize/store-tasks/store_tasks_estimates.js"></script>
<script src="/customize/store-tasks/store_tasks_api.js"></script>
<script src="/customize/store-tasks/store_tasks_ui.js"></script>
<script>
window.demoFire=(name)=>{for(const fn of demoEvents[name]||[])fn({type:name});};
window.addEventListener('load',()=>demoFire('app.record.index.show'));
</script>
</body></html>`;
}

async function api(method, apiPath, body) {
  const app = Number(body.app);
  if (method === 'GET' && apiPath === '/k/v1/record.json') {
    const r = (mock.db[app] || []).find((x) => String(x.$id.value) === String(body.id));
    if (!r) throw new Error('レコードがありません');
    return { record: r };
  }
  if (method === 'GET' && apiPath === '/k/v1/records.json') {
    if (!mock.db[app]) return { records: [] };
    let q = String(body.query || '');
    const om = q.match(/\s+offset\s+(\d+)/i);
    const offset = om ? Number(om[1]) : 0;
    if (om) q = q.replace(om[0], '');
    if (om || /order by/i.test(q)) {
      const lm = q.match(/\s+limit\s+(\d+)/i);
      const limit = lm ? Number(lm[1]) : 100;
      q = q.replace(/\s+limit\s+\d+/i, '');
      // 既存画面のページングを再現する。
      const all = [];
      let last = 0;
      const condition = q.replace(/\s+order\s+by\s+.*$/i, '').trim();
      while (true) {
        const query = (condition ? `(${condition}) and ` : '') + `$id > ${last} order by $id asc limit 500`;
        const res = await mock.request('GET', apiPath, Object.assign({}, body, { query }));
        all.push(...res.records);
        if (res.records.length < 500) break;
        last = Number(res.records[res.records.length - 1].$id.value);
      }
      return { records: all.slice(offset, offset + limit) };
    }
  }
  return mock.request(method, apiPath, body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  const send = (status, type, body) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const json = (status, body) => send(status, 'application/json; charset=utf-8', JSON.stringify(body));
  try {
    if (req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const b = raw ? JSON.parse(raw) : {};
      if (url.pathname === '/api') {
        try {
          if (latency) await new Promise((r) => setTimeout(r, latency));
          return json(200, await api(b.method, b.path, b.body || {}));
        } catch (e) {
          if (b.body && ![101, 102, 103, 104].includes(Number(b.body.app)) && /クエリ|演算子|構文/.test(e.message || '')) {
            legacyErrors.push({ query: b.body.query, message: e.message });
            console.error('query error', b.body.query, e.message);
          }
          return json(400, { message: e.message || String(e), code: e.code, status: e.status });
        }
      }
      if (url.pathname === '/control') {
        if (b.action === 'reset') await reset('normal');
        else if (b.action === 'initial') await reset('initial');
        else if (b.action === 'estimates') await reset('estimates');
        else if (b.action === 'large') await reset('large');
        else if (b.action === 'latency') latency = Math.max(0, Math.min(1000, Number(b.ms) || 0));
        else if (b.action === 'age') {
          // 保存未完了の操作を、指定日数前に開始されたものとして扱う。
          const days = Number(b.days || 1);
          for (const kind of ['tasks', 'estimates']) {
            for (const r of mock.rows(kind)) {
              if (!E.text(r, 'st_pending_operation')) continue;
              const p = E.parseJson(E.val(r, 'st_pending_data'), null);
              if (p && p.history) {
                p.history.st_performed_at = new Date(Date.parse(p.history.st_performed_at) - days * 86400000).toISOString();
                mock.change(kind, E.idOf(r), { st_pending_data: JSON.stringify(p) });
              }
            }
          }
        }
        else if (b.action === 'stage3') await reset('stage3');
        else if (b.action === 'stage3-new') {
          const o = addOrder({
            location_status: '工場', delivery_status: '未納品', process_status: '問合中', work_status: '問合せ・見積り',
            detail_table: [{ id: '1', value: {
              item_code: { value: 'X1' }, item_name: { value: '着物修理' }, qty: { value: '1' },
              unit_price: { value: '' }, amount: { value: '' }, price_unconfirmed: { value: ['価格未定'] }
            } }]
          });
          return json(200, { ok: true, id: E.idOf(o) });
        }
        else if (b.action === 'seed') mock.seed(b.kind, b.data);
        else if (b.action === 'fail-read') mock.fault((c) => c.method === 'GET' && Number(c.body.app) === Number(b.app));
        else if (b.action === 'fail-price') mock.fault((c) => c.method === 'PUT' && Number(c.body.app) === 16);
        else if (b.action === 'add') addOrder();
        else if (b.action === 'fail') mock.fault((c) => c.method === 'POST' && Number(c.body.app) === 102);
        else if (b.action === 'user') user = b.user;
        else if (b.action === 'change') mock.change(b.kind, b.id, b.data);
        else throw new Error('不明な操作です');
        return json(200, { ok: true });
      }
    }
    if (url.pathname === '/state') return json(200, { db: mock.db, calls: mock.calls, legacyErrors });
    const m = url.pathname.match(/^\/k\/(87|92|86)\/?$/);
    if (m) return send(200, 'text/html; charset=utf-8', page(Number(m[1]), url));
    if (url.pathname === '/') { res.writeHead(302, { Location: '/k/87/' }); return res.end(); }
    const file = path.resolve(repo, '.' + decodeURIComponent(url.pathname));
    const allowed = [base + path.sep, path.join(repo, 'tests/store-tasks') + path.sep];
    if (allowed.some((p) => file.startsWith(p)) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      const type = file.endsWith('.css') ? 'text/css; charset=utf-8' : file.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/json; charset=utf-8';
      return send(200, type, fs.readFileSync(file));
    }
    send(404, 'text/plain; charset=utf-8', 'ローカル検証ではこの画面を提供していません。');
  } catch (e) {
    json(500, { message: e.message });
  }
});

reset('normal').then(() => {
  server.listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/k/87/`));
}).catch((e) => { console.error(e); process.exit(1); });
