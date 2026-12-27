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
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

async function instrument() {
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (() => {
      window.__timers = {};
      const original = window.setInterval;
      window.setInterval = function(fn, ms, ...args) {
        const id = original.call(this, fn, ms, ...args);
        if (ms === 120000 && /store_tasks_ui\\.js/.test(new Error().stack || '')) window.__timers[id] = fn;
        return id;
      };
      const clear = window.clearInterval;
      window.clearInterval = function(id) { delete window.__timers[id]; return clear.call(this, id); };
      window.__calls = [];
      document.addEventListener('DOMContentLoaded', () => {});
      let k;
      Object.defineProperty(window, 'kintone', {
        configurable: true,
        get() { return k; },
        set(v) {
          k = v;
          const originalApi = v.api;
          const wrapped = function(p, method, body) {
            const stack = new Error().stack || '';
            const own = /store_tasks_(api|ui|estimates)\\.js/.test(stack);
            const call = { method, app: Number(body && body.app), own };
            window.__calls.push(call);
            return originalApi.apply(this, arguments);
          };
          wrapped.url = originalApi.url;
          v.api = wrapped;
        }
      });
    })();
  ` });
}

async function measure(dataset, app, user, latency, run) {
  const p = app === 87 ? '/k/87/' : '/k/92/?storeTasks=1';
  await send('Page.navigate', { url: base + p });
  await sleep(100);
  await wait(`location.pathname === '/k/${app}/' && window.__calls && window.__calls.length > 0 && document.querySelector('${app === 87 ? '.st-tabs' : '.st-cal'}')`, 'initial display', 60000);
  // 初期表示の計測はページ内の記録を使う。
  const initial = await ev(`new Promise(resolve => {
    const check = () => {
      if (window.__initialDone) return resolve(window.__initialDone);
      setTimeout(check, 10);
    };
    check();
  })`);
  await sleep(300);
  const initialCalls = await ev(`window.__calls.slice()`);
  await ev(`document.activeElement && document.activeElement.blur()`);
  const periodic = await ev(`(async () => {
    const start = performance.now();
    const before = window.__calls.length;
    const root = document.querySelector('#ayanas-store-tasks-root .st-body');
    const timers = Object.values(window.__timers);
    if (timers.length !== 1) throw new Error('120秒タイマーの数: ' + timers.length);
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { observer.disconnect(); reject(new Error('定期更新が表示されません')); }, 60000);
      const observer = new MutationObserver(() => {
        observer.disconnect(); clearTimeout(timeout);
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      });
      observer.observe(root, { childList: true });
      timers[0]();
    });
    return { ms: performance.now() - start, calls: window.__calls.slice(before) };
  })()`);
  const summarize = (calls) => {
    const own = calls.filter((c) => c.own);
    const byApp = {};
    for (const c of own) {
      const key = c.method + ' ' + c.app;
      byApp[key] = (byApp[key] || 0) + 1;
    }
    return { total: own.length, writes: own.filter((c) => c.method !== 'GET').length, byApp, existing: calls.length - own.length };
  };
  const s = await state();
  const m = {
    dataset, app, user, latency, run,
    orders: s.db[16].length, tasks: s.db[101].length, estimates: s.db[103].length,
    initialMs: Math.round(initial), periodicMs: Math.round(periodic.ms),
    initial: summarize(initialCalls), periodic: summarize(periodic.calls)
  };
  measurements.push(m);
  console.log(JSON.stringify(m));
  const err = await ev(`[...document.querySelectorAll('#ayanas-store-tasks-root .st-error')].map(e=>e.innerText).join(' ')`);
  assert.equal(err, '');
}

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await viewport(1440, 1000);
  await instrument();
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (() => {
      const o = new MutationObserver(() => {
        if (document.querySelector('#ayanas-store-tasks-root .st-tabs, #ayanas-store-tasks-root .st-cal')) {
          o.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => { window.__initialDone = performance.now(); }));
        }
      });
      o.observe(document, { childList: true, subtree: true });
    })();
  ` });

  for (const dataset of ['estimates', 'large']) {
    await control(dataset);
    for (const latency of [0, 100]) {
      await control('latency', { ms: latency });
      for (const user of ['staff1', 'admin']) {
        await control('user', { user });
        for (const app of [87, 92]) {
          const count = latency ? 1 : 3;
          for (let run = 1; run <= count; run += 1) await measure(dataset, app, user, latency, run);
        }
      }
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.ok(measurements.every((m) => m.periodic.total > 0));
} finally {
  const groups = [];
  for (const m of measurements) {
    let g = groups.find((x) => x.dataset === m.dataset && x.app === m.app && x.user === m.user && x.latency === m.latency);
    if (!g) {
      g = { dataset: m.dataset, app: m.app, user: m.user, latency: m.latency, orders: m.orders, tasks: m.tasks, estimates: m.estimates, items: [] };
      groups.push(g);
    }
    g.items.push(m);
  }
  const summary = groups.map(({ items, ...g }) => Object.assign(g, {
    runs: items.length,
    initialMs: median(items.map((x) => x.initialMs)),
    periodicMs: median(items.map((x) => x.periodicMs)),
    initialCalls: median(items.map((x) => x.initial.total)),
    periodicCalls: median(items.map((x) => x.periodic.total)),
    periodicWrites: items.map((x) => x.periodic.writes),
    periodicByApp: items[items.length - 1].periodic.byApp
  }));
  fs.writeFileSync(path.join(out, 'performance.json'), JSON.stringify({ summary, measurements, errors, external }, null, 2));
  console.table(summary.map(({ periodicByApp, ...g }) => Object.assign(g, { periodicWrites: g.periodicWrites.join(',') })));
  await control('reset').catch(() => {});
  ws.close();
  await fetch(cdp + '/json/close/' + target.id).catch(() => {});
}
