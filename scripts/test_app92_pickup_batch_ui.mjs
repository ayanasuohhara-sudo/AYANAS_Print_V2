/**
 * App92 引き取りパネルのローカル画面テスト。
 * モックの kintone.api だけを使い、本番へは接続しない。
 * node scripts/test_app92_pickup_batch_ui.mjs
 */
import fs from 'fs';
import http from 'http';
import path from 'path';
import {fileURLToPath} from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const batch = path.join(root, 'customize/app92-pickup-batch');
const support = path.join(root, 'customize');

const files = {
  '/store_payment_status.js': path.join(support, 'store_payment_status.js'),
  '/store_payment_config.js': path.join(support, 'store_payment_config.js'),
  '/store_payment_engine.js': path.join(support, 'store_payment_engine.js'),
  '/store_deadline_config.js': path.join(batch, 'store_deadline_config.js'),
  '/store_pickup_shared.js': path.join(batch, 'store_pickup_shared.js'),
  '/store_pickup_api.js': path.join(batch, 'store_pickup_api.js'),
  '/store_deadline_pickup.js': path.join(batch, 'store_deadline_pickup.js'),
  '/store_deadline.css': path.join(batch, 'store_deadline.css'),
};

const html = `<!doctype html>
<html><head><meta charset="utf-8"><link rel="stylesheet" href="/store_deadline.css"></head>
<body>
<div id="ayanas-store-deadline-root"><header class="cayan-sd-header"><h1>店舗納期カレンダー</h1></header></div>
<script>
window.__puts = [];
window.__orders = {};
function order(id, manageNo, pcm, client) {
  return {
    $id: {value: id}, $revision: {value: '1'},
    customer_code: {value: 'A550'}, customer_name: {value: '店舗A550'},
    personal_customer_id: {value: pcm}, client_name: {value: client},
    manage_no: {value: manageNo}, kimono_type: {value: '小紋'}, kimono_spec: {value: '袷'},
    process_status: {value: '完了'}, location_status: {value: '店舗'}, work_status: {value: '仕上げ完了'},
    delivery_status: {value: '引き取り待ち'}, delivery_no: {value: ''}, delivery_date: {value: ''},
    store_payment_status: {value: '入金済み'}, aggregation_status: {value: '有効'},
    detail_table: {value: [{value: {item_name: {value: '丸洗い'}, amount: {value: '1000'}}}]}
  };
}
for (let i = 1; i <= 6; i++) window.__orders[String(i)] = order(String(i), 'M' + i, 'P90000' + i, '試験お客様' + i);
window.__orders['90'] = order('90', 'DONE1', 'P900090', '済お客様');
window.__orders['90'].delivery_status.value = '納品済';
window.__failId = '';
window.kintone = {
  app: { getId: () => 92 },
  getLoginUser: () => ({ code: 'tester' }),
  events: { on: (name, fn) => { window.__show = fn; } },
  api: async (url, method, body) => {
    const pathName = String(url || '');
    if (method === 'GET' && pathName.includes('/records.json')) {
      if (Number(body.app) !== 16) return { records: [] };
      const m = String(body.query || '').match(/manage_no = "([^"]*)"/);
      const manageNo = m ? m[1] : '';
      return { records: Object.values(window.__orders).filter((r) => r.manage_no.value === manageNo).map((r) => JSON.parse(JSON.stringify(r))) };
    }
    if (method === 'GET' && pathName.includes('/record.json')) {
      const rec = window.__orders[String(body.id)];
      if (!rec) throw new Error('missing');
      return { record: JSON.parse(JSON.stringify(rec)) };
    }
    if (method === 'PUT' && pathName.includes('/record.json')) {
      window.__puts.push({ id: String(body.id), record: body.record });
      if (window.__failId && String(body.id) === window.__failId) throw new Error('mock put failed');
      const rec = window.__orders[String(body.id)];
      Object.assign(rec, body.record);
      rec.$revision = { value: String(Number(rec.$revision.value) + 1) };
      return { revision: rec.$revision.value };
    }
    throw new Error('unexpected ' + method + ' ' + pathName);
  }
};
kintone.api.url = (p) => p;
</script>
<script src="/store_payment_status.js"></script>
<script src="/store_deadline_config.js"></script>
<script src="/store_payment_config.js"></script>
<script src="/store_payment_engine.js"></script>
<script src="/store_pickup_shared.js"></script>
<script src="/store_pickup_api.js"></script>
<script src="/store_deadline_pickup.js"></script>
<script>
window.__show({});
setTimeout(() => CAYANAS_StoreDeadlinePickup.mountInto(document.getElementById('ayanas-store-deadline-root')), 0);
</script>
</body></html>`;

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/index.html') {
    res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
    res.end(html);
    return;
  }
  const file = files[req.url];
  if (!file) {
    res.writeHead(404);
    res.end('missing');
    return;
  }
  res.writeHead(200, {'content-type': req.url.endsWith('.css') ? 'text/css' : 'text/javascript'});
  res.end(fs.readFileSync(file));
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const page = await (await fetch('http://127.0.0.1:9222/json/new?about:blank', {method: 'PUT'})).json();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve);
  ws.addEventListener('error', reject);
});
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(String(ev.data));
  if (msg.id && pending.has(msg.id)) {
    const item = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? item.reject(new Error(JSON.stringify(msg.error))) : item.resolve(msg.result);
  }
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, {resolve, reject});
  ws.send(JSON.stringify({id, method, params}));
});
const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  }
  return result.result.value;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failed = 0;
const assert = (name, cond) => {
  if (cond) console.log('OK  ' + name);
  else {
    failed += 1;
    console.error('FAIL ' + name);
  }
};

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', {url: 'http://127.0.0.1:' + port + '/'});
  await sleep(800);
  await evaluate(`new Promise((resolve) => {
    const start = Date.now();
    const tick = () => document.getElementById('cayan-sd-pickup-input') ? resolve(true) : (Date.now() - start > 3000 ? resolve(false) : setTimeout(tick, 50));
    tick();
  })`);

  const scan = async (code) => {
    await evaluate(`(() => {
      const input = document.getElementById('cayan-sd-pickup-input');
      input.value = ${JSON.stringify(code)};
      input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
    })()`);
    await sleep(250);
  };

  for (let i = 1; i <= 5; i++) await scan('M' + i);
  const afterScan = await evaluate(`({
    rows: document.querySelectorAll('.cayan-sd-pickup__table tbody tr').length,
    text: document.querySelector('.cayan-sd-pickup__table').innerText,
    puts: window.__puts.length,
    focused: document.activeElement && document.activeElement.id,
    count: document.querySelector('.cayan-sd-pickup__count').textContent,
    button: document.getElementById('cayan-sd-pickup-complete').textContent
  })`);
  assert('five different customers listed', afterScan.rows === 5 && afterScan.count.includes('5'));
  assert('customer and client names shown', afterScan.text.includes('店舗A550') && afterScan.text.includes('試験お客様1') && afterScan.text.includes('試験お客様5'));
  assert('scan does not update App16', afterScan.puts === 0);
  assert('focus returns to barcode input', afterScan.focused === 'cayan-sd-pickup-input');
  assert('batch button label', afterScan.button === 'まとめて引き取り登録');

  await scan('M1');
  const dup = await evaluate(`({
    message: document.querySelector('.cayan-sd-pickup__msg').textContent,
    rows: document.querySelectorAll('.cayan-sd-pickup__table tbody tr').length,
    puts: window.__puts.length,
    focused: document.activeElement && document.activeElement.id
  })`);
  assert('duplicate scan warned', dup.message.includes('既に追加済み') && dup.rows === 5 && dup.puts === 0);
  assert('focus returns after duplicate', dup.focused === 'cayan-sd-pickup-input');

  await scan('NOPE');
  const missing = await evaluate(`document.querySelector('.cayan-sd-pickup__msg').textContent`);
  assert('missing barcode warned', missing.includes('見つかりません'));

  await scan('DONE1');
  const done = await evaluate(`({
    message: document.querySelector('.cayan-sd-pickup__msg').textContent,
    rows: document.querySelectorAll('.cayan-sd-pickup__table tbody tr').length,
    puts: window.__puts.length
  })`);
  assert('already picked up not added', done.message.includes('既に引き取り済み') && done.rows === 5 && done.puts === 0);

  await evaluate(`document.getElementById('cayan-sd-pickup-complete').click()`);
  await sleep(100);
  const confirm = await evaluate(`({
    text: document.getElementById('cayan-sd-pickup-confirm').innerText,
    puts: window.__puts.length,
    date: document.getElementById('cayan-sd-pickup-date').value
  })`);
  assert('confirm shows count and date', confirm.text.includes('5 件') && confirm.text.includes(confirm.date) && confirm.puts === 0);
  assert('pickup date defaults to Tokyo today', confirm.date === new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date()));
  const unsaved = await evaluate(`({
    label: document.querySelector('label[for="cayan-sd-pickup-date"]').textContent,
    note: document.getElementById('cayan-sd-pickup-date-note').textContent,
    confirm: document.getElementById('cayan-sd-pickup-confirm').innerText
  })`);
  assert('pickup date is clearly marked unsaved', unsaved.label.includes('保存されません') && unsaved.note.includes('保存されません') && unsaved.confirm.includes('保存されません'));

  await evaluate(`window.__failId = '3'`);
  await evaluate(`document.getElementById('cayan-sd-pickup-confirm-ok').click()`);
  await sleep(400);
  const result = await evaluate(`({
    text: document.querySelector('.cayan-sd-pickup__results').innerText,
    remain: document.querySelector('.cayan-sd-pickup__count').textContent,
    puts: window.__puts.map((p) => p.id),
    statuses: Object.fromEntries(Object.entries(window.__orders).map(([id, r]) => [id, r.delivery_status.value])),
    dates: Object.values(window.__orders).map((r) => r.delivery_date.value)
  })`);
  assert('success and failure shown per manage number', result.text.includes('M1: 成功') && result.text.includes('M3: 失敗') && result.text.includes('M5: 成功'));
  assert('failed item remains', result.remain.includes('1'));
  assert('successful records updated', ['1', '2', '4', '5'].every((id) => result.statuses[id] === '納品済'));
  assert('failed record unchanged', result.statuses['3'] === '引き取り待ち');
  assert('delivery date not written', result.dates.every((value) => !value));
  assert('each success updated once', result.puts.filter((id) => id !== '3').length === 4);

  await evaluate(`window.__failId = ''`);
  await evaluate(`document.getElementById('cayan-sd-pickup-complete').click()`);
  await sleep(80);
  await evaluate(`document.getElementById('cayan-sd-pickup-confirm-ok').click()`);
  await sleep(250);
  const retry = await evaluate(`({
    status: window.__orders['3'].delivery_status.value,
    putsForDone: window.__puts.filter((p) => p.id === '1').length,
    remain: document.querySelector('.cayan-sd-pickup__count').textContent
  })`);
  assert('retry registers only the remaining item', retry.status === '納品済' && retry.putsForDone === 1 && retry.remain.includes('0'));

  await evaluate(`(() => {
    window.__orders['6'].delivery_status.value = '引き取り待ち';
    window.__puts = [];
  })()`);
  await scan('M6');
  await evaluate(`document.getElementById('cayan-sd-pickup-complete').click()`);
  await sleep(80);
  await evaluate(`document.getElementById('cayan-sd-pickup-confirm-ok').click()`);
  await sleep(250);
  const single = await evaluate(`({
    status: window.__orders['6'].delivery_status.value,
    puts: window.__puts.length,
    text: document.querySelector('.cayan-sd-pickup__results').innerText
  })`);
  assert('single item registration still works', single.status === '納品済' && single.puts === 1 && single.text.includes('M6: 成功'));
} finally {
  try { await fetch('http://127.0.0.1:9222/json/close/' + page.id); } catch {}
  ws.close();
  server.close();
}

if (failed) process.exit(1);
console.log('\nAll App92 pickup batch UI tests passed.');
