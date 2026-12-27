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

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await viewport(1440, 1000);
  await control('reset');

  await check('見積りと価格確認を区別して表示する', async () => {
    await go('/k/87/');
    await ev(`document.querySelector('[data-demo="estimates"]').click()`);
    await sleep(800);
    await wait(`!!document.querySelector('[data-tab="estimate"]') && document.querySelector('[data-tab="estimate"]').innerText.includes('4')`);
    await tab('estimate');
    let t = await bodyText();
    assert.match(t, /A550-TEST-010/);
    assert.match(t, /価格入力未完了/);
    assert.match(t, /価格入力完了・未確定/);
    assert.equal(await ev(`[...document.querySelectorAll('.st-task')].some(e=>e.innerText.includes('A550-TEST-014'))`), false);
    await shot('desktop-estimates');
    await tab('price');
    t = await bodyText();
    assert.match(t, /A550-TEST-014/);
    assert.match(t, /価格の確認だけ/);
  });

  await check('価格保存の失敗を表示し、翌日相当の再表示で自動復旧する', async () => {
    await tab('estimate');
    await click('価格を入力', await erow(10, '見積り作成'));
    assert.equal(await ev(`document.querySelectorAll('.st-dialog [data-price-row]').length`), 1);
    await setValue('.st-dialog [data-price-row="1"]', '2500');
    await shot('desktop-price-input');
    await control('fail-price');
    await click('価格を登録', '.st-dialog');
    assert.match(await dialogText(), /再試行/);
    let s = await state();
    assert.equal(s.db[16].find((o) => val(o, '$id') === '10').detail_table.value[0].value.unit_price.value, '');
    assert.ok(val(await estFor(10), 'st_pending_operation'));
    await click('キャンセル', '.st-dialog');
    assert.match(await bodyText(), /保存未完了の見積り・価格更新/);
    await control('age', { days: 2 });
    await go('/k/87/');
    await wait(`document.querySelector('[data-tab="estimate"]') && [...document.querySelectorAll('.st-task')].some(e=>e.innerText.includes('A550-TEST-010') && e.innerText.includes('見積り連絡'))`);
    s = await state();
    const d = s.db[16].find((o) => val(o, '$id') === '10').detail_table.value;
    assert.equal(d[0].value.unit_price.value, '2500');
    assert.equal(d[1].value.unit_price.value, '1000');
    assert.equal(val(await estFor(10), 'st_status'), '確定');
    assert.equal(val(await estFor(10), 'st_confirm_method'), '自動');
    assert.equal(val(await estFor(10), 'st_amount_inc'), '3850');
  });

  await check('関連する納品書がある商品は価格を入力できない', async () => {
    await tab('estimate');
    await click('価格を入力', await erow(15, '見積り作成'));
    assert.match(await dialogText(), /納品書 D-TEST-001/);
    assert.equal(await ev(`document.querySelector('.st-dialog [data-price-row]').disabled`), true);
    await click('キャンセル', '.st-dialog');
  });

  await check('1クリックで見積りを確定し、確定を取り消せる', async () => {
    await tab('estimate');
    await click('この金額で見積り確定', await erow(11, '見積り作成'));
    assert.equal(val(await estFor(11), 'st_status'), '確定');
    await click('取り消す', '.st-notice');
    assert.equal(val(await estFor(11), 'st_status'), '作成中');
    await refresh();
    assert.equal(val(await estFor(11), 'st_status'), '作成中');
    await tab('estimate');
    await click('この金額で見積り確定', await erow(11, '見積り作成'));
    assert.equal(val(await estFor(11), 'st_status'), '確定');
  });

  await check('見積り連絡、不在、回答待ち、承認を登録する', async () => {
    await tab('estimate');
    await click('電話不在', await erow(10, '見積り連絡'));
    assert.equal(val(await taskFor(10, '見積り連絡'), 'st_status'), '再対応予定');
    await click('電話連絡完了', await erow(10, '見積り連絡'));
    assert.equal(val(await taskFor(10, '見積り回答確認'), 'st_status'), '顧客回答待ち');
    await tab('answer');
    await click('電話連絡完了', await erow(10, '見積り回答確認'));
    assert.equal(val(await taskFor(10, '見積り回答確認'), 'st_status'), '顧客回答待ち');
    await click('承認', await erow(10, '見積り回答確認'));
    assert.equal(val(await estFor(10), 'st_status'), '確定');
    await setValue('.st-dialog textarea', '承認のテスト');
    await shot('desktop-estimate-approval');
    await click('承認を登録', '.st-dialog');
    assert.equal(val(await estFor(10), 'st_status'), '承認');
    assert.equal(val(await taskFor(10, '見積り回答確認'), 'st_status'), '対応完了');
  });

  await check('見積りの辞退と返却確認を登録する', async () => {
    await tab('estimate');
    await click('この金額で見積り確定', await erow(12, '見積り作成'));
    await click('辞退', await erow(12, '見積り連絡'));
    await click('キャンセル', '.st-dialog');
    assert.equal(val(await estFor(12), 'st_status'), '確定');
    await click('辞退', await erow(12, '見積り連絡'));
    await click('辞退を登録', '.st-dialog');
    assert.equal(val(await estFor(12), 'st_status'), '辞退');
    await click('返却が必要', await erow(12, '返却確認'));
    assert.equal(val(await estFor(12), 'st_return_status'), '返却が必要');
  });

  await check('自動検出されなかった商品を手動で追加する', async () => {
    await click('見積りを手動で追加');
    await setValue('[name="manual-estimate-search"]', '存在しない商品');
    await click('検索', '.st-dialog');
    assert.match(await dialogText(), /該当する商品はありません/);
    await setValue('[name="manual-estimate-search"]', 'A550-TEST-013');
    await click('検索', '.st-dialog');
    await click('見積り対象にする', '.st-dialog');
    assert.equal(val(await estFor(13), 'st_status'), '作成中');
    assert.ok(await taskFor(13, '見積り作成'));
  });

  await check('価格確認だけの商品は価格入力後に見積り連絡を作らない', async () => {
    await tab('price');
    await click('価格を入力', await erow(14, '価格確認'));
    await setValue('.st-dialog [data-price-row="1"]', '0');
    await click('価格を登録', '.st-dialog');
    assert.match(await dialogText(), /1円以上/);
    await setValue('.st-dialog [data-price-row="1"]', '1800');
    await click('価格を登録', '.st-dialog');
    assert.equal(val(await estFor(14), 'st_status'), '終了');
    assert.equal(await taskFor(14, '見積り連絡'), undefined);
    await tab('price');
    await click('見積りが必要', await erow(6, '価格確認'));
    assert.equal(val(await estFor(6), 'st_kind'), '見積り');
  });

  await check('顧客変更後は旧顧客のタスクをApp87とApp92に表示しない', async () => {
    const old = await taskFor(11, '見積り連絡');
    await control('change', { kind: 'order', id: '11', data: { personal_customer_id: 'P003', client_name: 'テスト顧客C' } });
    await control('change', { kind: 'order', id: '2', data: { personal_customer_id: 'P003', client_name: 'テスト顧客C' } });
    await refresh();
    await tab('all');
    const s = await state();
    for (const id of ['11', '2']) {
      const active = s.db[101].filter((t) => val(t, 'st_order_id') === id && !['対応完了', '取消'].includes(val(t, 'st_status')));
      assert.ok(active.length > 0);
      assert.ok(active.every((t) => val(t, 'st_personal_customer_id') === 'P003'));
    }
    assert.equal(await ev(`!!document.querySelector('[data-task-id="${val(old, '$id')}"]')`), false);
    await go('/k/92/?storeTasks=1');
    await wait(`!!document.querySelector('.st-cal')`);
    const links = await ev(`[...document.querySelectorAll('.st-cal a')].map(a=>a.getAttribute('href'))`);
    assert.equal(links.includes('/k/87/?storeTask=' + val(old, '$id')), false);
    const current = await taskFor(11, '見積り作成');
    assert.ok(current);
    assert.equal(val(current, 'st_personal_customer_id'), 'P003');
    await ev(`(() => { const s=[...document.querySelectorAll('.st-cal-nav select')][0]; s.value='見積り作成'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await sleep(200);
    const due = val(current, 'st_due_date');
    if (!(await ev(`!!document.querySelector('[data-st-day="${due}"]')`))) await click('翌月 ＞', '.st-cal-nav');
    await ev(`document.querySelector('[data-st-day="${due}"] .st-day-btn').click()`);
    await sleep(100);
    assert.match(await bodyText(), /見積り作成/);
    await shot('desktop-estimate-calendar');
    await go('/k/87/?storeTask=' + val(old, '$id'));
    // 終了した旧タスクは履歴として開けるが、連絡操作はできない。
    assert.equal(await ev(`[...document.querySelectorAll('[data-task-id] button')].some(b=>['電話連絡完了','承認'].includes(b.textContent))`), false);
  });

  await check('連絡の保存未完了をApp92で翌日相当に自動復旧する', async () => {
    await go('/k/87/');
    await tab('ready');
    await control('fail');
    await click('電話連絡完了', await row(3));
    assert.ok(val(await taskFor(3), 'st_pending_operation'));
    await control('age', { days: 1 });
    await go('/k/92/?storeTasks=1');
    await wait(`!!document.querySelector('.st-cal')`);
    const t = await taskFor(3);
    assert.equal(val(t, 'st_pending_operation'), '');
    assert.equal(val(t, 'st_status'), '対応完了');
  });

  await check('スマートフォンで見積りと価格入力を操作する', async () => {
    await viewport(390, 844, true);
    await control('estimates');
    await control('user', { user: 'staff1' });
    await go('/k/87/');
    await tab('estimate');
    const overflow = await ev(`(() => { const r=document.querySelector('#ayanas-store-tasks-root'); return r.scrollWidth-r.clientWidth; })()`);
    assert.ok(overflow <= 1, '横はみ出し: ' + overflow);
    await click('価格を入力', await erow(10, '見積り作成'));
    await setValue('.st-dialog [data-price-row="1"]', '2200');
    await shot('mobile-price-input');
    const d = await ev(`(() => { const r=document.querySelector('.st-dialog'); return r.scrollWidth-r.clientWidth; })()`);
    assert.ok(d <= 1, 'ダイアログの横はみ出し: ' + d);
    await click('価格を登録', '.st-dialog');
    assert.equal(val(await estFor(10), 'st_status'), '確定');
    await shot('mobile-estimates');
    await viewport(1440, 1000);
  });

  await check('ブラウザ例外と外部通信がない', async () => {
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.deepEqual((await state()).legacyErrors, []);
  });
} finally {
  fs.writeFileSync(path.join(out, 'estimate-results.json'), JSON.stringify({ results, errors, external }, null, 2));
  await control('reset').catch(() => {});
  ws.close();
  await fetch(cdp + '/json/close/' + target.id).catch(() => {});
}
if (results.some((r) => !r.ok)) process.exitCode = 1;
