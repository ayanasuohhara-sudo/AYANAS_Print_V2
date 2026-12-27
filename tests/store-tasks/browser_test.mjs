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

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await viewport(1440, 1000);
  await control('reset');

  await check('App87の初期表示と顧客別表示', async () => {
    await go('/k/87/');
    const t = await bodyText();
    assert.match(t, /テスト顧客A/);
    assert.match(t, /期限超過/);
    assert.match(t, /価格未定/);
    assert.match(t, /電話番号なし/);
    assert.match(t, /出来上がり連絡の対象外/);
    assert.equal(await ev(`document.querySelector('.cayan-fp-header').nextElementSibling.id`), 'ayanas-store-tasks-root');
    assert.equal(await ev(`!!document.querySelector('.cayan-fp-menu') && !!document.querySelector('#cayan-fp-search')`), true);
    await shot('desktop-app87');
  });

  await check('電話不在を1クリックで登録し取り消す', async () => {
    await click('電話不在', await row(2));
    let t = await taskFor(2);
    assert.equal(val(t, 'st_status'), '再対応予定');
    assert.equal(val(t, 'st_attempt_count'), '1');
    assert.match(await ev(`document.querySelector('.st-notice').innerText`), /登録しました/);
    await click('取り消す', '.st-notice');
    t = await taskFor(2);
    assert.equal(val(t, 'st_status'), '未対応');
    assert.equal(val(t, 'st_attempt_count'), '0');
  });

  await check('留守電・電話連絡完了・LINE送信済みの登録', async () => {
    await click('留守電', await row(2));
    assert.equal(val(await taskFor(2), 'st_last_result'), '留守電');
    await click('取り消す', '.st-notice');
    await click('電話連絡完了', await row(2));
    assert.equal(val(await taskFor(2), 'st_status'), '対応完了');
    await click('取り消す', '.st-notice');
    await click('LINE送信済み', await row(2));
    assert.equal(val(await taskFor(2), 'st_last_result'), 'LINE送信済み');
    await click('取り消す', '.st-notice');
  });

  await check('まとめ連絡で商品を除外して登録し、まとめて取り消す', async () => {
    await click('電話連絡完了', '[data-customer="pcm:P001"] .st-bulk');
    assert.equal(await ev(`document.querySelectorAll('.st-dialog [data-bulk-index]').length`), 3);
    await shot('desktop-bulk');
    await setValue('.st-dialog [data-bulk-index="1"]', false, 'change');
    await click('この内容で登録（2点）', '.st-dialog');
    assert.deepEqual(await Promise.all([2, 3, 4].map(async (i) => val(await taskFor(i), 'st_status'))), ['対応完了', '未対応', '対応完了']);
    await click('取り消す', '.st-notice');
    await click('この内容で取り消す', '.st-dialog');
    assert.deepEqual(await Promise.all([2, 3, 4].map(async (i) => val(await taskFor(i), 'st_status'))), ['未対応', '未対応', '未対応']);
  });

  await check('保存失敗を表示し再試行する', async () => {
    await control('fail');
    await click('電話連絡完了', await row(3));
    assert.equal(val(await taskFor(3), 'st_status'), '未対応');
    assert.match(await bodyText(), /保存未完了/);
    await shot('desktop-save-error');
    await click('再試行', await row(3));
    assert.equal(val(await taskFor(3), 'st_status'), '対応完了');
    const s = await state();
    const t = await taskFor(3);
    assert.equal(s.db[102].filter((h) => val(h, 'st_task_key') === val(t, 'st_task_key') && val(h, 'st_action') === '連絡').length, 1);
  });

  await check('履歴から訂正し任意の備考を追加する', async () => {
    await tab('history');
    await setValue('#st-search', 'A550-TEST-003');
    await click('電話不在', '.st-history');
    const t = await taskFor(3);
    assert.equal(val(t, 'st_status'), '再対応予定');
    assert.equal(val(t, 'st_last_result'), '電話不在');
    await click('備考を追加', '.st-notice');
    await setValue('.st-dialog textarea', 'ブラウザテストの備考');
    await click('備考を保存', '.st-dialog');
    const s = await state();
    assert.equal(s.db[102].some((h) => val(h, 'st_note') === 'ブラウザテストの備考'), true);
    await click('条件を解除');
  });

  await check('日付変更と保留', async () => {
    await tab('all');
    await click('その他', await row(4));
    await click('明日まで', await row(4));
    assert.equal(val(await taskFor(4), 'st_status'), '保留');
    await click('取り消す', '.st-notice');
    assert.equal(val(await taskFor(4), 'st_status'), '未対応');
  });

  await check('検索と空の一覧、既存App87の検索', async () => {
    await tab('today');
    await setValue('#st-search', '存在しない顧客');
    assert.match(await bodyText(), /該当するタスクはありません/);
    await click('条件を解除');
    await setValue('#cayan-fp-search', 'A550-TEST-002');
    await wait(`document.querySelectorAll('#cayan-fp-list tbody tr').length === 1`);
    await setValue('#cayan-fp-search', '');
  });

  await check('管理者が設定を変更する', async () => {
    await click('設定');
    await setValue('.st-dialog [name="dateMode"]', 'business', 'change');
    await setValue('.st-dialog [name="weekday"][value="0"]', true, 'change');
    await setValue('.st-dialog [name="holidays"]', '2027-01-01');
    await setValue('.st-dialog [name="firstRetryDays"]', '2');
    await click('設定を保存', '.st-dialog');
    const s = JSON.parse(val((await state()).db[104][0], 'st_settings_json'));
    assert.equal(s.dateMode, 'business');
    assert.deepEqual(s.closedWeekdays, [0]);
    assert.deepEqual(s.holidays, ['2027-01-01']);
    assert.equal(s.firstRetryDays, 2);
    assert.match(await bodyText(), /営業日/);
  });

  await check('新しい出来上がり商品が更新時に自動表示される', async () => {
    await control('add');
    await click('更新');
    const s = await state();
    const last = s.db[16].slice(-1)[0];
    await tab('today');
    assert.equal(await ev(`!!document.querySelector(${JSON.stringify(await row(val(last, '$id')))})`), true);
  });

  await check('App92で納期カレンダーと対応予定を切り替える', async () => {
    await go('/k/92/');
    assert.equal(await ev(`getComputedStyle(document.querySelector('#ayanas-store-deadline-root .cayan-sd-header, #ayanas-store-deadline-root header')).display !== 'none'`), true);
    await wait(`document.querySelectorAll('#cayan-sd-cal [data-ymd]').length > 0`);
    await click('対応予定');
    assert.match(await bodyText(), /お客様対応予定/);
    assert.equal(await ev(`getComputedStyle(document.querySelector('#ayanas-store-deadline-root header')).display`), 'none');
    await shot('desktop-app92');
    const t = await taskFor(4);
    const due = val(t, 'st_due_date');
    await ev(`document.querySelector('[data-st-day="${due}"] .st-day-btn').click()`);
    await sleep(100);
    assert.match(await bodyText(), new RegExp(due + ' の対応予定'));
    await click('納期カレンダー');
    assert.notEqual(await ev(`getComputedStyle(document.querySelector('#ayanas-store-deadline-root header')).display`), 'none');
    await click('翌月 ＞', '#ayanas-store-deadline-root');
    await click('今日', '#ayanas-store-deadline-root');
    await click('対応予定');
    const href = await ev(`document.querySelector('.st-cal-detail a').getAttribute('href')`);
    await go(href);
    assert.equal(await ev(`document.querySelectorAll('#ayanas-store-tasks-root [data-task-id]').length`), 1);
  });

  await check('スマートフォン表示', async () => {
    await viewport(390, 844, true);
    await go('/k/87/');
    await shot('mobile-app87');
    const overflow = await ev(`(() => { const r=document.querySelector('#ayanas-store-tasks-root'); return r.scrollWidth-r.clientWidth; })()`);
    assert.ok(overflow <= 1, 'App87の横はみ出し: ' + overflow);
    await click('電話不在', await row(2));
    assert.equal(val(await taskFor(2), 'st_status'), '再対応予定');
    await go('/k/92/?storeTasks=1');
    await wait(`!!document.querySelector('.st-cal')`);
    await shot('mobile-app92');
    const overflow2 = await ev(`(() => { const r=document.querySelector('#ayanas-store-tasks-root'); return r.scrollWidth-r.clientWidth; })()`);
    assert.ok(overflow2 <= 1, 'App92の横はみ出し: ' + overflow2);
    await viewport(1440, 1000);
  });

  await check('スタッフと権限のないユーザーの表示', async () => {
    await control('user', { user: 'staff1' });
    await go('/k/87/');
    assert.equal(await ev(`[...document.querySelectorAll('#ayanas-store-tasks-root button')].some(b=>b.textContent==='設定')`), false);
    await control('user', { user: 'unknown' });
    await go('/k/87/');
    assert.match(await bodyText(), /権限がありません/);
    assert.equal(await ev(`document.querySelectorAll('[data-task-id]').length`), 0);
  });

  await check('初期移行の事前確認と実行', async () => {
    await control('initial');
    await go('/k/87/');
    await click('初期移行の事前確認');
    assert.match(await ev(`document.querySelector('.st-dialog').innerText`), /2件/);
    assert.equal((await state()).db[101].length, 0);
    await click('初期移行を実行', '.st-dialog');
    assert.equal((await state()).db[101].length, 2);
    await click('連絡済みだった', await row(1));
    assert.equal(val(await taskFor(1), 'st_status'), '対応完了');
    await click('連絡が必要', await row(2));
    await tab('today');
    assert.equal(await ev(`document.querySelectorAll('[data-task-id]').length`), 1);
  });

  await check('無効時と工場ポータルでは新機能を表示しない', async () => {
    await go('/k/87/?disabled=1');
    assert.equal(await ev(`!!document.querySelector('#ayanas-store-tasks-root')`), false);
    await go('/k/92/?disabled=1');
    assert.equal(await ev(`!!document.querySelector('#ayanas-store-tasks-root')`), false);
    await go('/k/86/');
    assert.equal(await ev(`!!document.querySelector('#ayanas-store-tasks-root')`), false);
  });

  await check('ブラウザ例外と外部通信がない', async () => {
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.deepEqual((await state()).legacyErrors, []);
  });
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ results, errors, external }, null, 2));
  await control('reset').catch(() => {});
  ws.close();
  await fetch(cdp + '/json/close/' + target.id).catch(() => {});
}
if (results.some((r) => !r.ok)) process.exitCode = 1;
