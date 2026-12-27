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
  await send('Runtime.enable');
  await send('Network.enable');
  await viewport(1440, 1000);
  await control('stage3');

  await check('初期移行の事前確認で見積りと価格確認の件数を表示する', async () => {
    await go('/k/87/');
    await click('初期移行の事前確認');
    const t = await dialogText();
    assert.match(t, /見積り（初期移行・要確認）：2件/);
    assert.match(t, /価格確認（初期移行・要確認）：1件/);
    await click('初期移行を実行', '.st-dialog');
    await wait(`!!document.querySelector('[data-tab="initial"]')`);
    assert.equal((await state()).db[103].length, 3);
  });

  await check('既存商品の見積りと価格確認を通常一覧から分ける', async () => {
    await tab('today');
    let t = await bodyText();
    assert.doesNotMatch(t, /A550-TEST-00[234]/);
    await tab('estimate');
    assert.doesNotMatch(await bodyText(), /A550-TEST-00[234]/);
    await tab('price');
    assert.doesNotMatch(await bodyText(), /A550-TEST-00[234]/);
    await tab('initial');
    t = await bodyText();
    for (const n of ['001', '002', '003', '004']) assert.match(t, new RegExp('A550-TEST-' + n));
    await shot('desktop-initial-list');
    await go('/k/92/?storeTasks=1');
    await wait(`!!document.querySelector('.st-cal')`);
    assert.match(await bodyText(), /初期移行・要確認が4件/);
    assert.equal(await ev(`document.querySelectorAll('.st-cal a').length`), 0);
    await go('/k/87/?storeTaskTab=initial');
  });

  await check('過去の対応状況を表示し、連絡済みだった見積りを回答待ちにする', async () => {
    await control('user', { user: 'staff1' });
    await go('/k/87/?storeTaskTab=initial');
    await click('過去の対応を確認', await erow(3, '見積り作成'));
    const t = await dialogText();
    assert.match(t, /12月20日に電話で見積りを伝えた/);
    assert.match(t, /T-D001/);
    assert.match(t, /取消済み/);
    assert.match(t, /検証用コメント/);
    assert.match(t, /見積り自動検出/);
    await shot('desktop-initial-details');
    await setValue('[name="initial-estimate-note"]', '過去の電話記録を確認');
    await click('導入前に見積り連絡済み', '.st-dialog');
    assert.equal(val(await estFor(3), 'st_status'), '確定');
    const answer = await taskFor(3, '見積り回答確認');
    assert.equal(val(answer, 'st_status'), '顧客回答待ち');
    assert.equal(val(answer, 'st_attempt_count'), '0');
    assert.equal(await taskFor(3, '見積り連絡'), undefined);
  });

  await check('初期移行の確認結果を取り消して再度確認できる', async () => {
    await click('取り消す', '.st-notice');
    assert.equal(val(await estFor(3), 'st_origin'), '初期移行・要確認');
    await tab('initial');
    await click('過去の対応を確認', await erow(3, '見積り作成'));
    await click('導入前に承認済み', '.st-dialog');
    assert.equal(val(await estFor(3), 'st_status'), '承認');
    await tab('initial');
    assert.match(await bodyText(), /初期移行で確認済みの見積り・価格確認 1件/);
    await click('過去の対応を確認', '.st-reviewed');
    assert.equal(await ev(`[...document.querySelectorAll('.st-dialog button')].some(b=>b.textContent==='導入前に承認済み')`), false);
    await click('閉じる', '.st-dialog');
  });

  await check('初期移行の保存失敗と関連情報の取得失敗を表示する', async () => {
    await tab('initial');
    await control('fail-read', { app: 35 });
    await click('過去の対応を確認', await erow(2, '見積り作成'));
    assert.match(await dialogText(), /請求書を取得できませんでした/);
    assert.equal(await ev(`[...document.querySelectorAll('.st-dialog button')].find(b=>b.textContent==='導入前に承認済み').disabled`), true);
    await control('fail');
    await click('見積り作成が必要', '.st-dialog');
    assert.match(await dialogText(), /保存できません/);
    assert.equal(val(await estFor(2), 'st_origin'), '初期移行・要確認');
    await click('閉じる', '.st-dialog');
    await click((await manage(2)) + ' の見積りを再試行');
    assert.equal(val(await estFor(2), 'st_origin'), '初期移行・確認済み');
    await tab('estimate');
    assert.match(await bodyText(), /A550-TEST-002/);
  });

  await check('スマートフォンで初期移行の価格確認を通常対応へ移す', async () => {
    await viewport(390, 844, true);
    await tab('initial');
    await click('過去の対応を確認', await erow(4, '価格確認'));
    const overflow = await ev(`(() => { const r=document.querySelector('.st-dialog'); return r.scrollWidth-r.clientWidth; })()`);
    assert.ok(overflow <= 1, 'ダイアログの横はみ出し: ' + overflow);
    await shot('mobile-initial-details');
    await click('価格確認が必要', '.st-dialog');
    await tab('price');
    assert.match(await bodyText(), /A550-TEST-004/);
    const root = await ev(`(() => { const r=document.querySelector('#ayanas-store-tasks-root'); return r.scrollWidth-r.clientWidth; })()`);
    assert.ok(root <= 1, '横はみ出し: ' + root);
    await viewport(1440, 1000);
  });

  await check('ブラウザで価格入力から見積り確定までの通信回数と時間を測る', async () => {
    await control('user', { user: 'admin' });
    await go('/k/87/');
    for (const latency of [0, 100]) {
      const id = await addNew();
      await tab('estimate');
      await click('価格を入力', await erow(id, '見積り作成'));
      await setValue('.st-dialog [data-price-row="1"]', '2000');
      await control('latency', { ms: latency });
      const before = (await state()).calls.length;
      const started = Date.now();
      await ev(`(() => {
        window.__priceMeasure = null;
        const start = performance.now();
        const root = document.querySelector('#ayanas-store-tasks-root .st-body');
        let began = false;
        const ob = new MutationObserver(() => {
          if (root.getAttribute('aria-busy') === 'true') began = true;
          if (began && root.getAttribute('aria-busy') !== 'true') {
            ob.disconnect();
            requestAnimationFrame(() => requestAnimationFrame(() => { window.__priceMeasure = performance.now() - start; }));
          }
        });
        ob.observe(root, { attributes: true, attributeFilter: ['aria-busy'] });
        [...document.querySelectorAll('.st-dialog button')].find(b => b.textContent === '価格を登録').click();
      })()`);
      await wait('window.__priceMeasure !== null', 'price measurement', 60000);
      const ms = await ev('window.__priceMeasure');
      await control('latency', { ms: 0 });
      const calls = (await state()).calls.slice(before);
      assert.equal(val(await estFor(id), 'st_status'), '確定');
      assert.match(await bodyText(), new RegExp(await manage(id)));
      measurements.push({
        latency, ms: Math.round(ms), wallMs: Date.now() - started,
        totalIncludingReload: calls.length,
        reads: calls.filter((c) => c.method === 'GET').length,
        writes: calls.filter((c) => c.method !== 'GET').length
      });
      console.log(JSON.stringify(measurements[measurements.length - 1]));
    }
  });

  await check('復旧時に入金があれば管理者確認待ちにし、スタッフは解除できない', async () => {
    const id = await addNew();
    await control('fail-price');
    await enterPrice(id, '2400');
    assert.match(await dialogText(), /再試行/);
    await click('キャンセル', '.st-dialog');
    await control('seed', { kind: 'payment', data: {
      store_payment_no: 'T-P001', payment_status: '有効',
      store_payment_lines: [{ id: '1', value: { manage_no: { value: await manage(id) }, order_record_id: { value: id } } }]
    } });
    await control('user', { user: 'staff1' });
    await go('/k/87/');
    await click((await manage(id)) + ' の見積りを再試行');
    assert.match(await bodyText(), /管理者確認待ち/);
    assert.match(await bodyText(), /T-P001/);
    assert.equal(await ev(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('価格更新を管理者が確認'))`), false);
    await control('age', { days: 1 });
    await go('/k/92/?storeTasks=1');
    await wait(`!!document.querySelector('.st-cal')`);
    assert.match(await bodyText(), /管理者確認待ち/);
    const s = await state();
    assert.equal(s.db[16].find((o) => val(o, '$id') === id).detail_table.value[0].value.unit_price.value, '');

    await control('user', { user: 'admin' });
    await go('/k/87/');
    await click((await manage(id)) + ' の価格更新を管理者が確認');
    assert.match(await dialogText(), /自動では復旧できません/);
    assert.equal(await ev(`[...document.querySelectorAll('.st-dialog button')].find(b=>b.textContent==='再確認して復旧').disabled`), true);
    await shot('desktop-admin-recovery');
    await click('確認済みとして終了', '.st-dialog');
    assert.match(await dialogText(), /確認した内容を入力してください/);
    await setValue('[name="price-recovery-note"]', '入金済みのため価格を変更しない');
    await click('確認済みとして終了', '.st-dialog');
    assert.equal(val(await estFor(id), 'st_pending_operation'), '');
    const after = await state();
    assert.equal(after.db[16].find((o) => val(o, '$id') === id).detail_table.value[0].value.unit_price.value, '');
  });

  await check('管理者が再確認し、安全になった価格更新を復旧する', async () => {
    const id = await addNew();
    await control('fail-price');
    await enterPrice(id, '2600');
    await click('キャンセル', '.st-dialog');
    await control('fail-read', { app: 19 });
    await click((await manage(id)) + ' の見積りを再試行');
    assert.match(await bodyText(), /管理者確認待ち/);
    await viewport(390, 844, true);
    await click((await manage(id)) + ' の価格更新を管理者が確認');
    assert.match(await dialogText(), /関連伝票・入金に問題はありません/);
    const overflow = await ev(`(() => { const r=document.querySelector('.st-dialog'); return r.scrollWidth-r.clientWidth; })()`);
    assert.ok(overflow <= 1, 'ダイアログの横はみ出し: ' + overflow);
    await shot('mobile-admin-recovery');
    await click('再確認して復旧', '.st-dialog');
    assert.equal(val(await estFor(id), 'st_status'), '確定');
    await viewport(1440, 1000);
  });

  await check('ブラウザ例外と外部通信がない', async () => {
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.deepEqual((await state()).legacyErrors, []);
  });
} finally {
  fs.writeFileSync(path.join(out, 'stage3-results.json'), JSON.stringify({ results, measurements, errors, external }, null, 2));
  await control('reset').catch(() => {});
  ws.close();
  await fetch(cdp + '/json/close/' + target.id).catch(() => {});
}
if (results.some((r) => !r.ok)) process.exitCode = 1;
