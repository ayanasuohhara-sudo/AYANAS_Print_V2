// Chrome DevTools Protocolを使うローカルブラウザテスト。
// 実行前に local_server.js と Chrome（--remote-debugging-port=9222）を起動する。
import fs from 'fs';
import path from 'path';
import assert from 'assert/strict';

const base = process.env.STORE_TASKS_URL || 'http://localhost:8787';
const cdp = process.env.CDP_URL || 'http://127.0.0.1:9222';
const out = process.env.STORE_TASKS_OUT || '/tmp/store-tasks-browser';
if (!['localhost', '127.0.0.1'].includes(new URL(base).hostname)) throw new Error('ローカル環境専用です。');
fs.mkdirSync(out, { recursive: true });

const target = await (await fetch(cdp + '/json/new?about:blank', { method: 'PUT' })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
let seq = 0;
const pending = new Map();
const errors = [];
const external = [];
const results = [];
function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result);
  } else if (m.method === 'Runtime.exceptionThrown') {
    errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  } else if (m.method === 'Page.javascriptDialogOpening') {
    send('Page.handleJavaScriptDialog', { accept: true });
  } else if (m.method === 'Network.requestWillBeSent') {
    const u = m.params.request.url;
    if (/^https?:/.test(u) && !['localhost', '127.0.0.1'].includes(new URL(u).hostname)) external.push(u);
  }
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function wait(expression, label = expression, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { if (await ev(expression)) return; } catch (_) { /* ページ遷移中 */ }
    await sleep(100);
  }
  throw new Error('待機時間を超えました: ' + label + '\n' + await ev('document.body.innerText').catch(() => ''));
}
async function control(action, extra = {}) {
  const r = await fetch(base + '/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...extra }) });
  assert.equal(r.ok, true);
}
const state = async () => (await fetch(base + '/state')).json();
const val = (r, k) => r && r[k] ? r[k].value : '';
async function taskFor(orderId, type = '出来上がり連絡') {
  const s = await state();
  return s.db[101].filter((t) => val(t, 'st_order_id') === String(orderId) && val(t, 'st_task_type') === type).slice(-1)[0];
}
async function viewport(width, height, mobile = false) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
}
async function go(p) {
  await send('Page.navigate', { url: base + p });
  await sleep(200);
  await wait('document.readyState === "complete"');
  if (!p.includes('disabled=1') && !p.includes('/k/86/')) {
    await wait(`!!document.querySelector('#ayanas-store-tasks-root') && !!document.querySelector('#ayanas-store-tasks-root .st-body') && document.querySelector('#ayanas-store-tasks-root .st-body').innerText.length > 0`);
    if (p.startsWith('/k/87')) await wait(`!!document.querySelector('.st-tabs, #ayanas-store-tasks-root .st-info, #ayanas-store-tasks-root .st-error')`);
  } else {
    await wait(`!!document.querySelector('#ayanas-floor-portal-root, #ayanas-store-deadline-root')`);
  }
  await sleep(300);
}
async function click(label, selector = '#ayanas-store-tasks-root') {
  const found = await ev(`(() => {
    const roots=[...document.querySelectorAll(${JSON.stringify(selector)})];
    for(const r of roots){
      const b=[...r.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)} && b.getClientRects().length);
      if(b){ if(b.disabled) return 'disabled'; b.scrollIntoView({block:'center'}); const x=b.getBoundingClientRect(); return {x:x.left+x.width/2,y:x.top+x.height/2}; }
    }
    return false;
  })()`);
  if (!found || found === 'disabled') throw new Error(`ボタンを押せません: ${label} (${selector}) ${found || ''}`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: found.x, y: found.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: found.x, y: found.y, button: 'left', clickCount: 1 });
  await sleep(150);
  await idle();
}
async function idle() {
  await wait(`!document.querySelector('#ayanas-store-tasks-root [aria-busy="true"]')`);
  await sleep(150);
}
async function tab(name) {
  await ev(`document.querySelector('[data-tab="${name}"]').click()`);
  await sleep(200);
  await idle();
}
async function row(orderId) {
  const t = await taskFor(orderId);
  return `[data-task-id="${val(t, '$id')}"]`;
}
async function setValue(selector, value, event = 'input') {
  await ev(`(() => {
    const el=document.querySelector(${JSON.stringify(selector)});
    if(!el) throw new Error('入力欄がありません: '+${JSON.stringify(selector)});
    if(el.type==='checkbox') el.checked=${JSON.stringify(value)}; else el.value=${JSON.stringify(value)};
    el.dispatchEvent(new Event(${JSON.stringify(event)},{bubbles:true}));
  })()`);
  await sleep(100);
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(r.data, 'base64'));
}
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log('PASS ' + name);
  } catch (e) {
    results.push({ name, ok: false, error: e.stack || String(e) });
    console.error('FAIL ' + name + '\n' + (e.stack || e));
    await shot('failure-' + results.length).catch(() => {});
  }
}
const bodyText = () => ev(`document.querySelector('#ayanas-store-tasks-root')?.innerText || ''`);

const measurements = [];

const estFor = async (id) => (await state()).db[103].filter((e) => val(e, 'st_order_id') === String(id)).slice(-1)[0];
async function erow(id, type) {
  const t = await taskFor(id, type);
  assert.ok(t, `タスクがありません: ${id} ${type}`);
  return `[data-task-id="${val(t, '$id')}"]`;
}
async function refresh() {
  await click('更新');
  await sleep(300);
}
const dialogText = () => ev(`document.querySelector('.st-dialog')?.innerText || ''`);

const manage = async (id) => val((await state()).db[16].find((o) => val(o, '$id') === String(id)), 'manage_no');

async function addNew() {
  const r = await fetch(base + '/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'stage3-new' }) });
  const j = await r.json();
  await refresh();
  return String(j.id);
}
async function enterPrice(id, value) {
  await tab('estimate');
  await click('価格を入力', await erow(id, '見積り作成'));
  await setValue('.st-dialog [data-price-row="1"]', value);
  await click('価格を登録', '.st-dialog');
}

try {
  await send('Page.enable');
  await control('stage3');
  await go('/k/87/');
  await click('初期移行の事前確認');
  await click('初期移行を実行', '.st-dialog');
  await wait(`!!document.querySelector('[data-tab="initial"]')`);

  await ev(`(() => {
    window.AYANAS_TestEnvironmentGuard = { allowed: true, host: location.hostname, blocked: [] };
    window.__AYANAS_TEST_MEASURE_CONFIG__ = {
      apps: { '16': 16, '87': 87, tasks: 101, history: 102, estimates: 103, settings: 104 },
      stage: 'price'
    };
  })()`);
  await ev(fs.readFileSync(path.resolve('customize/store-tasks/test-env/measure.js'), 'utf8'));
  await ev(`(() => {
    const original = kintone.api;
    const wrapped = function (url, method, body) {
      const p = original.apply(this, arguments);
      window.AYANAS_TestMeasure.recordCall(url, method, body, p);
      return p;
    };
    wrapped.url = original.url;
    kintone.api = wrapped;
  })()`);

  await check('保存失敗を未完了として記録し、再試行を別に測定する', async () => {
    const id = await addNew();
    await control('fail-price');
    await enterPrice(id, '2400');
    await wait(`AYANAS_TestMeasure.report().priceToConfirmation.length === 1 && AYANAS_TestMeasure.report().priceToConfirmation[0].status !== '測定中'`);
    const first = await ev('AYANAS_TestMeasure.report().priceToConfirmation[0]');
    assert.equal(first.status, '未完了');
    assert.ok(first.saveApi.errors > 0);
    await click('キャンセル', '.st-dialog');
    await click((await manage(id)) + ' の見積りを再試行');
    assert.equal(val(await estFor(id), 'st_status'), '確定');
  });

  await check('価格の登録から見積り確定と画面再表示までを分けて測定する', async () => {
    const id = await addNew();
    await tab('estimate');
    await click('価格を入力', await erow(id, '見積り作成'));
    await setValue('.st-dialog [data-price-row="1"]', '2000');
    await sleep(300);
    const before = (await state()).calls.length;
    await click('価格を登録', '.st-dialog');
    await wait(`AYANAS_TestMeasure.report().priceToConfirmation.length === 2 && AYANAS_TestMeasure.report().priceToConfirmation[1].status !== '測定中'`);
    const m = await ev('AYANAS_TestMeasure.report().priceToConfirmation[1]');
    const calls = (await state()).calls.slice(before);
    assert.equal(m.status, '確定');
    assert.equal(m.manageNo, await manage(id));
    assert.equal(m.saveApi.total, calls.length);
    assert.equal(m.saveApi.total, 38);
    assert.ok(m.saveToConfirmationApi.total > 0 && m.saveToConfirmationApi.total < m.saveApi.total);
    assert.ok(m.saveToConfirmationMs >= 0 && m.saveToConfirmationMs <= m.saveToDisplayMs);
    assert.ok(m.durationMs >= m.saveToDisplayMs + 300);
    measurements.push(m);
    console.log(JSON.stringify(m));
  });

  await check('ブラウザ例外と外部通信がない', async () => {
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  });
} finally {
  fs.writeFileSync(path.join(out, 'measure-results.json'), JSON.stringify({ results, measurements, errors, external }, null, 2));
  await control('reset').catch(() => {});
  ws.close();
  await fetch(cdp + '/json/close/' + target.id).catch(() => {});
}
if (results.some((r) => !r.ok)) process.exitCode = 1;
