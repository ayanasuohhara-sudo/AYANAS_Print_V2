'use strict';

// 既存システム改善専用。開発環境 yiuhe8puze3j.cybozu.com の対象6アプリだけを変更する。
// ログイン済みChromeを使い、Cookieやパスワードは保存しない。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');

const HOST = 'yiuhe8puze3j.cybozu.com';
const ROOT = path.resolve(__dirname, '../..');
const BASE = JSON.parse(fs.readFileSync(path.join(__dirname, 'baseline.json'), 'utf8'));
const TARGETS = Object.keys(BASE.apps);
const PROTECTED = {
  5: '検証_App87_店舗ポータル [1cf91c06]',
  6: '検証_App92_店舗納期カレンダー [1cf91c06]',
  7: '検証_tasks_A550 店舗対応タスク [1cf91c06]',
  8: '検証_history_A550 店舗連絡履歴 [1cf91c06]',
  9: '検証_estimates_A550 店舗見積り [1cf91c06]',
  10: '検証_settings_A550 店舗対応設定 [1cf91c06]',
  17: '検証_App95_個人顧客ID採番 [1cf91c06]',
};
const WRITABLE = new Set(TARGETS.map((a) => BASE.apps[a].devAppId));

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const clone = (x) => JSON.parse(JSON.stringify(x));

function stable(x) {
  if (Array.isArray(x)) return '[' + x.map(stable).join(',') + ']';
  if (x && typeof x === 'object') {
    return '{' + Object.keys(x).sort().map((k) => JSON.stringify(k) + ':' + stable(x[k])).join(',') + '}';
  }
  return JSON.stringify(x);
}
const same = (a, b) => stable(a) === stable(b);

function replaceOnce(code, pattern, replacement, label) {
  const matches = code.match(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g')) || [];
  if (matches.length !== 1) throw new Error(`開発用IDへの変換箇所が想定と異なります: ${label}`);
  return code.replace(pattern, replacement);
}

function wrap(code) {
  return '// A550 検証環境専用。本番環境へ反映しないこと。\n'
    + '(function () {\n'
    + '  var g = window.AYANAS_TestEnvironmentGuard;\n'
    + '  if (!g || !g.allowed) return;\n'
    + '  (function (kintone, fetch, XMLHttpRequest, WebSocket, EventSource) {\n'
    + code + '\n'
    + '  }).call(this, g.kintone, g.fetch, g.XMLHttpRequest, g.WebSocket, g.EventSource);\n'
    + '}).call(this);\n';
}

function generate(name) {
  let code = fs.readFileSync(path.join(ROOT, 'customize', name), 'utf8');
  if (name === 'additional_item_engine.js') {
    const start = code.indexOf('  const APP = {');
    const end = code.indexOf('  };', start);
    if (start < 0 || end < 0) throw new Error('APP定義が見つかりません。');
    let block = code.slice(start, end);
    const mapping = {
      product: [13, 3], price: [14, 11], order: [16, 12],
      delivery: [19, 13], outsourceOutbound: [27, 23], outsourceProcessing: [23, 21],
    };
    for (const [key, [from, to]] of Object.entries(mapping)) {
      block = replaceOnce(block, new RegExp(`\\b${key}: ${from},`), `${key}: ${to},`, key);
    }
    code = code.slice(0, start) + block + code.slice(end);
  } else if (name === 'gaityuusyuko.js') {
    code = replaceOnce(code, /const ORDER_APP_ID = 16;/, 'const ORDER_APP_ID = 12;', name);
  } else if (name === 'delivery_completion_guard.js') {
    code = replaceOnce(code, /const DELIVERY_APP_ID = 19;/, 'const DELIVERY_APP_ID = 13;', name);
    code = replaceOnce(code, /const ORDER_APP_ID = 16;/, 'const ORDER_APP_ID = 12;', name);
  }
  const output = wrap(code);
  new vm.Script(output, { filename: name });
  return output;
}

function signature(entry) {
  if (entry.type === 'URL') return { type: 'URL', url: entry.url };
  return { type: entry.type, name: entry.name, sha256: entry.sha256 };
}
function summary(c) {
  const out = { scope: c.scope };
  for (const platform of ['desktop', 'mobile']) {
    out[platform] = {};
    for (const kind of ['js', 'css']) {
      out[platform][kind] = ((c[platform] && c[platform][kind]) || []).map(signature);
    }
  }
  return out;
}

async function readCustom(client, id, preview) {
  const r = await client.request('GET', preview ? '/k/v1/preview/app/customize.json' : '/k/v1/app/customize.json', { app: String(id) });
  const out = { revision: r.revision, scope: r.scope, desktop: {}, mobile: {} };
  for (const platform of ['desktop', 'mobile']) {
    for (const kind of ['js', 'css']) {
      const list = [];
      for (const item of (r[platform] && r[platform][kind]) || []) {
        if (item.type === 'FILE') {
          const content = await client.request('GET', '/k/v1/file.json', { fileKey: item.file.fileKey }, { raw: true });
          list.push({
            type: 'FILE', name: item.file.name, fileKey: item.file.fileKey,
            sha256: sha(content), contentBase64: Buffer.from(content).toString('base64'),
          });
        } else if (item.type === 'URL') {
          list.push({ type: 'URL', url: item.url });
        } else {
          throw new Error(`不明なカスタマイズ形式です: 開発App ${id}`);
        }
      }
      out[platform][kind] = list;
    }
  }
  return out;
}

function withoutRevision(x) {
  const c = clone(x);
  delete c.revision;
  // ルックアップのコピー項目は順序が異なることがある。
  const walk = (v) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === 'object') {
      if (Array.isArray(v.fieldMappings)) {
        v.fieldMappings.sort((a, b) => String(a.field).localeCompare(String(b.field)));
      }
      Object.values(v).forEach(walk);
    }
  };
  walk(c);
  return c;
}

async function readOtherSettings(client, id) {
  const out = {};
  for (const [key, endpoint] of Object.entries({
    fields: 'app/form/fields.json',
    layout: 'app/form/layout.json',
    settings: 'app/settings.json',
    views: 'app/views.json',
    plugins: 'app/plugins.json',
  })) {
    const live = await client.request('GET', '/k/v1/' + endpoint, { app: String(id) });
    const preview = await client.request('GET', '/k/v1/preview/' + endpoint, { app: String(id) });
    out[key] = { live, preview };
  }
  return out;
}

async function assertApps(client) {
  for (const app of TARGETS) {
    const t = BASE.apps[app];
    const info = await client.request('GET', '/k/v1/app.json', { id: t.devAppId });
    if (String(info.appId) !== t.devAppId || info.name !== t.name) {
      throw new Error(`開発アプリの対応が一致しません: App${app}`);
    }
  }
}

function save(dir, backup) {
  const file = path.join(dir, 'backup.json');
  fs.writeFileSync(file + '.tmp', JSON.stringify(backup, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

function loadBackup(dir) {
  const b = JSON.parse(fs.readFileSync(path.join(dir, 'backup.json'), 'utf8'));
  if (b.kind !== 'existing-system-improvements-backup' || b.host !== HOST) {
    throw new Error('この開発環境用のバックアップではありません。');
  }
  if (!same(Object.keys(b.apps).sort(), TARGETS.slice().sort())) {
    throw new Error('バックアップの対象アプリが一致しません。');
  }
  for (const app of TARGETS) {
    if (b.apps[app].id !== BASE.apps[app].devAppId) throw new Error('バックアップのアプリIDが一致しません。');
    for (const platform of ['desktop', 'mobile']) {
      for (const kind of ['js', 'css']) {
        for (const f of b.apps[app].live[platform][kind]) {
          if (f.type === 'FILE' && sha(Buffer.from(f.contentBase64, 'base64')) !== f.sha256) {
            throw new Error(`バックアップファイルが破損しています: ${f.name}`);
          }
        }
      }
    }
  }
  return b;
}

async function backup(client, dir) {
  await assertApps(client);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) {
    throw new Error('バックアップ先が空ではありません。新しいディレクトリを指定してください。');
  }
  const b = { kind: 'existing-system-improvements-backup', host: HOST, createdAt: new Date().toISOString(), apps: {}, protected: {} };
  for (const app of TARGETS) {
    const id = BASE.apps[app].devAppId;
    const live = await readCustom(client, id, false);
    const preview = await readCustom(client, id, true);
    const settings = await readOtherSettings(client, id);
    b.apps[app] = { id, live, preview, settings };
  }
  for (const id of Object.keys(PROTECTED)) {
    b.protected[id] = {
      live: summary(await readCustom(client, id, false)),
      preview: summary(await readCustom(client, id, true)),
    };
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const app of TARGETS) {
    const appDir = path.join(dir, 'app' + app);
    fs.mkdirSync(appDir, { recursive: true });
    for (const platform of ['desktop', 'mobile']) {
      for (const kind of ['js', 'css']) {
        b.apps[app].live[platform][kind].forEach((f, i) => {
          if (f.type === 'FILE') {
            const name = `${platform}-${kind}-${String(i + 1).padStart(2, '0')}-${path.basename(f.name)}`;
            fs.writeFileSync(path.join(appDir, name), Buffer.from(f.contentBase64, 'base64'), { mode: 0o600 });
          }
        });
      }
    }
  }
  save(dir, b);
  return b;
}

function checkUnpublished(app, live, preview, settings) {
  if (!same(summary(live), summary(preview))) {
    throw new Error(`App${app} に未公開のJavaScript/CSS変更があります。停止しました。`);
  }
  for (const [key, pair] of Object.entries(settings)) {
    if (!same(withoutRevision(pair.live), withoutRevision(pair.preview))) {
      throw new Error(`App${app} に未公開の設定変更があります（${key}）。停止しました。`);
    }
  }
}

function fileEntry(name, content) {
  const buf = Buffer.from(content);
  return { type: 'FILE', name, sha256: sha(buf), contentBase64: buf.toString('base64') };
}

function desired(app, original) {
  const out = clone(original);
  let js = out.desktop.js;
  if (!js.length || js[0].name !== 'a550_test_guard.js') {
    throw new Error(`App${app} の先頭に開発環境用の通信制限ファイルがありません。`);
  }
  for (const [name, hashes] of Object.entries(BASE.apps[app].files)) {
    const indexes = js.map((f, i) => f.name === name ? i : -1).filter((i) => i >= 0);
    if (indexes.length !== 1) throw new Error(`App${app} の ${name} が1件ではありません。`);
    const i = indexes[0];
    if (js[i].sha256 !== hashes.developmentSha256) {
      throw new Error(`App${app} の ${name} が修正前の保存内容と異なります。現在の内容を確認してください。`);
    }
    js[i] = fileEntry(name, generate(name));
  }
  if (app === '19') {
    const guardIndex = js.findIndex((f) => f.name === 'delivery_additional_item_guard.js');
    const engineIndex = js.findIndex((f) => f.name === 'additional_item_engine.js');
    if (guardIndex < engineIndex) {
      const [guard] = js.splice(guardIndex, 1);
      const nextEngine = js.findIndex((f) => f.name === 'additional_item_engine.js');
      js.splice(nextEngine + 1, 0, guard);
    }
  }
  return out;
}

async function writeCustom(client, id, target, currentPreview) {
  if (!WRITABLE.has(String(id))) throw new Error(`変更対象外のアプリです: ${id}`);
  const available = new Map();
  for (const platform of ['desktop', 'mobile']) {
    for (const kind of ['js', 'css']) {
      for (const f of currentPreview[platform][kind]) {
        if (f.type === 'FILE') available.set(f.name + ':' + f.sha256, f.fileKey);
      }
    }
  }
  const body = { app: String(id), scope: target.scope, desktop: {}, mobile: {} };
  if (currentPreview.revision != null) body.revision = currentPreview.revision;
  for (const platform of ['desktop', 'mobile']) {
    body[platform] = {};
    for (const kind of ['js', 'css']) {
      body[platform][kind] = [];
      for (const f of target[platform][kind]) {
        if (f.type === 'URL') {
          body[platform][kind].push({ type: 'URL', url: f.url });
          continue;
        }
        let fileKey = available.get(f.name + ':' + f.sha256);
        if (!fileKey) {
          const uploaded = await client.upload(f.name, Buffer.from(f.contentBase64, 'base64'));
          if (!uploaded.fileKey) throw new Error(`アップロードできません: ${f.name}`);
          fileKey = uploaded.fileKey;
        }
        body[platform][kind].push({ type: 'FILE', file: { fileKey } });
      }
    }
  }
  await client.request('PUT', '/k/v1/preview/app/customize.json', body);
  await client.deploy(String(id));
  const after = await readCustom(client, id, false);
  if (!same(summary(after), summary(target))) {
    throw new Error(`反映後の内容を確認できません: 開発App ${id}`);
  }
}

async function checkProtected(client, b) {
  for (const id of Object.keys(b.protected)) {
    const now = {
      live: summary(await readCustom(client, id, false)),
      preview: summary(await readCustom(client, id, true)),
    };
    if (!same(now, b.protected[id])) {
      throw new Error(`変更対象外の開発App ${id} のカスタマイズがバックアップ時と異なります。別の作業による変更か確認してください。`);
    }
  }
}

async function deploy(client, dir, apply, log = console.log) {
  await assertApps(client);
  const b = loadBackup(dir);
  const plans = {};
  for (const app of TARGETS) {
    const saved = b.apps[app];
    const live = await readCustom(client, saved.id, false);
    const preview = await readCustom(client, saved.id, true);
    checkUnpublished(app, live, preview, await readOtherSettings(client, saved.id));
    if (!same(summary(live), summary(saved.live))) {
      throw new Error(`App${app} がバックアップ後に変更されています。停止しました。`);
    }
    plans[app] = desired(app, live);
    log(`App${app} -> 開発App ${saved.id}: ${Object.keys(BASE.apps[app].files).join(', ')}`);
    log('  ' + plans[app].desktop.js.map((f) => f.name || f.url).join(' -> '));
  }
  if (!apply) {
    log('確認のみで終了しました。反映するには --apply を指定してください。');
    return plans;
  }
  b.planned = Object.fromEntries(TARGETS.map((app) => [app, summary(plans[app])]));
  save(dir, b);
  for (const app of TARGETS) {
    const saved = b.apps[app];
    const live = await readCustom(client, saved.id, false);
    const preview = await readCustom(client, saved.id, true);
    checkUnpublished(app, live, preview, await readOtherSettings(client, saved.id));
    if (!same(summary(live), summary(saved.live))) throw new Error(`App${app} が反映直前に変更されました。`);
    await writeCustom(client, saved.id, plans[app], preview);
    log(`反映完了: App${app}`);
  }
  await checkProtected(client, b);
  return plans;
}

async function verify(client, dir, log = console.log) {
  await assertApps(client);
  const b = loadBackup(dir);
  if (!b.planned) throw new Error('反映予定の記録がありません。');
  for (const app of TARGETS) {
    const saved = b.apps[app];
    const live = await readCustom(client, saved.id, false);
    const preview = await readCustom(client, saved.id, true);
    if (!same(summary(live), b.planned[app]) || !same(summary(preview), b.planned[app])) {
      throw new Error(`App${app} の内容が反映予定と一致しません。`);
    }
    log(`確認完了: App${app}`);
  }
  await checkProtected(client, b);
  log('変更対象外アプリのカスタマイズはバックアップ時と同じです。');
}

async function restore(client, dir, apply, log = console.log) {
  await assertApps(client);
  const b = loadBackup(dir);
  const plans = [];
  for (const app of TARGETS) {
    const saved = b.apps[app];
    const live = await readCustom(client, saved.id, false);
    const preview = await readCustom(client, saved.id, true);
    const original = summary(saved.live);
    const planned = b.planned && b.planned[app];
    for (const current of [live, preview]) {
      const s = summary(current);
      if (!same(s, original) && !(planned && same(s, planned))) {
        throw new Error(`App${app} に今回の反映以外の変更があります。上書きせず停止しました。`);
      }
    }
    const settings = await readOtherSettings(client, saved.id);
    for (const [key, pair] of Object.entries(settings)) {
      if (!same(withoutRevision(pair.live), withoutRevision(pair.preview))) {
        throw new Error(`App${app} に未公開の設定変更があります（${key}）。停止しました。`);
      }
    }
    if (!same(summary(live), original) || !same(summary(preview), original)) plans.push(app);
  }
  log('復旧対象: ' + (plans.length ? plans.map((a) => 'App' + a).join(', ') : 'なし'));
  if (!apply) {
    log('確認のみで終了しました。復旧するには --apply を指定してください。');
    return;
  }
  for (const app of plans) {
    const saved = b.apps[app];
    const preview = await readCustom(client, saved.id, true);
    const s = summary(preview);
    if (!same(s, summary(saved.live)) && !(b.planned && same(s, b.planned[app]))) {
      throw new Error(`App${app} が復旧直前に変更されました。`);
    }
    await writeCustom(client, saved.id, saved.live, preview);
    log(`復旧完了: App${app}`);
  }
}

async function connect(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!response.ok) throw new Error('Chromeに接続できません。');
  const pages = await response.json();
  const page = pages.find((p) => {
    try {
      const u = new URL(p.url);
      return p.type === 'page' && u.protocol === 'https:' && u.hostname === HOST && u.pathname.startsWith('/k/');
    } catch (_) { return false; }
  });
  if (!page) throw new Error(`Chromeで ${HOST} にログインしてください。`);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data));
    if (!m.id || !pending.has(m.id)) return;
    const p = pending.get(m.id);
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) p.reject(new Error(m.error.message));
    else p.resolve(m.result);
  });
  ws.addEventListener('close', () => {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('Chromeとの接続が終了しました。'));
    }
    pending.clear();
  });

  function evaluate(expression) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Chromeの応答がタイムアウトしました。'));
      }, 60000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    }).then((r) => {
      if (!r || r.exceptionDetails) throw new Error('ブラウザ内の通信に失敗しました。');
      return r.result && r.result.value;
    });
  }

  async function browserRequest(method, endpoint, data, upload) {
    const allowedRead = method === 'GET' && /^\/k\/v1\/(?:preview\/)?(?:app\.json|file\.json|app\/[a-zA-Z/]+\.json)$/.test(endpoint);
    let allowedWrite = false;
    if (method === 'PUT' && endpoint === '/k/v1/preview/app/customize.json') {
      allowedWrite = WRITABLE.has(String(data.app));
    } else if (method === 'POST' && endpoint === '/k/v1/preview/app/deploy.json') {
      allowedWrite = data.apps.length === 1 && WRITABLE.has(String(data.apps[0].app));
    } else if (method === 'POST' && endpoint === '/k/v1/file.json' && upload) {
      allowedWrite = true;
    }
    if (!allowedRead && !allowedWrite) throw new Error(`許可されていない通信です: ${method} ${endpoint}`);

    const url = new URL('https://' + HOST + endpoint);
    if (method === 'GET') {
      for (const [k, v] of Object.entries(data || {})) {
        if (Array.isArray(v)) v.forEach((x, i) => url.searchParams.append(`${k}[${i}]`, String(x)));
        else url.searchParams.set(k, String(v));
      }
    }
    const payload = { host: HOST, url: url.href, method, data: method === 'GET' ? null : data, upload: upload || null };
    const result = await evaluate(`(async () => {
      const p = ${JSON.stringify(payload)};
      const u = new URL(p.url);
      if (location.protocol !== 'https:' || location.hostname !== p.host || u.protocol !== 'https:' || u.hostname !== p.host) throw new Error('wrong host');
      const opts = { method: p.method, credentials: 'same-origin', redirect: 'error', headers: { 'X-Requested-With': 'XMLHttpRequest' } };
      if (p.method !== 'GET') {
        const token = window.kintone && kintone.getRequestToken && kintone.getRequestToken();
        if (!token) throw new Error('request token unavailable');
        if (p.upload) {
          const bin = atob(p.upload.contentBase64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const form = new FormData();
          form.append('file', new Blob([bytes], { type: p.upload.name.endsWith('.css') ? 'text/css' : 'text/javascript' }), p.upload.name);
          form.append('__REQUEST_TOKEN__', token);
          opts.body = form;
        } else {
          opts.headers['Content-Type'] = 'application/json';
          opts.body = JSON.stringify(Object.assign({}, p.data, { __REQUEST_TOKEN__: token }));
        }
      }
      const r = await fetch(p.url, opts);
      const bytes = new Uint8Array(await r.arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return { status: r.status, body: btoa(s) };
    })()`);
    const buf = Buffer.from(result.body, 'base64');
    if (result.status < 200 || result.status >= 300) {
      let code = '';
      try { code = JSON.parse(buf.toString('utf8')).code || ''; } catch (_) { /* 応答形式を記録しない */ }
      throw new Error(`kintone APIエラー: ${method} ${endpoint} HTTP ${result.status} ${code}`);
    }
    return buf;
  }

  const loggedIn = await evaluate(`location.hostname === ${JSON.stringify(HOST)} && !!(window.kintone && kintone.getLoginUser && kintone.getLoginUser())`);
  if (!loggedIn) {
    ws.close();
    throw new Error('開発環境へのログインを確認できません。');
  }
  const client = {
    async request(method, endpoint, data, options = {}) {
      const buf = await browserRequest(method, endpoint, data);
      if (options.raw) return buf;
      return buf.length ? JSON.parse(buf.toString('utf8')) : {};
    },
    async upload(name, content) {
      return JSON.parse((await browserRequest('POST', '/k/v1/file.json', null, {
        name, contentBase64: content.toString('base64'),
      })).toString('utf8'));
    },
    async deploy(id) {
      await client.request('POST', '/k/v1/preview/app/deploy.json', { apps: [{ app: String(id) }] });
      for (let i = 0; i < 120; i += 1) {
        const r = await client.request('GET', '/k/v1/preview/app/deploy.json', { apps: [String(id)] });
        const item = (r.apps || []).find((a) => String(a.app) === String(id));
        if (item && item.status === 'SUCCESS') return;
        if (!item || item.status === 'FAIL' || item.status === 'CANCEL') throw new Error(`反映に失敗しました: 開発App ${id}`);
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new Error(`反映の確認がタイムアウトしました: 開発App ${id}`);
    },
    close() { ws.close(); },
  };
  return client;
}

async function main(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === '--apply') opts.apply = true;
    else if (['--dir', '--host', '--confirm-host', '--debug-port'].includes(a)) {
      if (!rest[i + 1] || rest[i + 1].startsWith('--')) throw new Error(`${a} の値がありません。`);
      opts[a.slice(2)] = rest[++i];
    } else throw new Error(`不明なオプションです: ${a}`);
  }
  if (!['generate', 'backup', 'deploy', 'verify', 'restore'].includes(command) || !opts.dir) {
    throw new Error('使い方: node customize/existing-system-improvements/dev-deploy.js <generate|backup|deploy|verify|restore> --dir <ディレクトリ> [--host yiuhe8puze3j.cybozu.com --confirm-host yiuhe8puze3j.cybozu.com] [--apply] [--debug-port 9222]');
  }
  const dir = path.resolve(opts.dir);
  if (dir === ROOT || dir.startsWith(ROOT + path.sep)) throw new Error('保存先はリポジトリの外を指定してください。');

  if (command === 'generate') {
    for (const app of TARGETS) {
      const appDir = path.join(dir, 'app' + app);
      fs.mkdirSync(appDir, { recursive: true });
      for (const name of Object.keys(BASE.apps[app].files)) {
        const content = generate(name);
        fs.writeFileSync(path.join(appDir, name), content);
        console.log(`app${app}/${name} ${sha(content)}`);
      }
    }
    return;
  }

  if (opts.host !== HOST || opts['confirm-host'] !== HOST) {
    throw new Error(`--host と --confirm-host に ${HOST} を指定してください。`);
  }
  const port = Number(opts['debug-port'] || 9222);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--debug-port が不正です。');
  const client = await connect(port);
  try {
    if (command === 'backup') {
      await backup(client, dir);
      console.log('バックアップ完了: ' + path.join(dir, 'backup.json'));
    } else if (command === 'deploy') await deploy(client, dir, !!opts.apply);
    else if (command === 'verify') await verify(client, dir);
    else if (command === 'restore') await restore(client, dir, !!opts.apply);
  } finally {
    client.close();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(() => process.exit(0)).catch((e) => {
    console.error(e.message || String(e));
    process.exit(1);
  });
}

module.exports = { generate, backup, deploy, verify, restore, summary, BASE };
