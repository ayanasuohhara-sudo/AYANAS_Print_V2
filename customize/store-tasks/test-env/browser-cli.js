#!/usr/bin/env node
'use strict';

// ログイン済みChromeのセッションを使い、既存の構築ツールを実行する。
// Cookieやパスワードは取得・保存しない。
const C = require('./common');
const { main, parseArgs } = require('./cli');

async function openBrowser(host, port) {
  const list = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!list.ok) throw new Error('Chromeのデバッグ接続を取得できません。');
  const pages = await list.json();
  const candidates = pages.filter((p) => {
    if (p.type !== 'page') return false;
    try {
      const u = new URL(p.url);
      return u.protocol === 'https:' && u.hostname === host && u.pathname.startsWith('/k/');
    } catch (_) { return false; }
  });
  // ポータルを優先し、画面移動の影響を減らす。
  const page = candidates.find((p) => /^https:\/\/[^/]+\/k\/(#.*)?$/.test(p.url)) || candidates[0];
  if (!page) throw new Error(`Chromeで検証環境 ${host} にログインしてください。`);
  if (typeof WebSocket === 'undefined') throw new Error('ブラウザ接続にはNode.js 22以上が必要です。');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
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
      const n = ++id;
      const timer = setTimeout(() => {
        pending.delete(n);
        reject(new Error('Chromeの応答がタイムアウトしました。'));
      }, 60000);
      pending.set(n, { resolve, reject, timer });
      ws.send(JSON.stringify({
        id: n,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true }
      }));
    }).then((r) => {
      if (r.exceptionDetails) throw new Error('ブラウザ内の通信に失敗しました。');
      return r.result && r.result.value;
    });
  }

  return { evaluate, close: () => ws.close() };
}

async function run(argv) {
  const args = [];
  let port = 9222;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--debug-port') {
      port = Number(argv[++i]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--debug-port が不正です。');
    } else args.push(argv[i]);
  }
  const { opts } = parseArgs(args);
  if (!opts.apply) return main(args);

  const host = C.confirmHost(opts);
  const browser = await openBrowser(host, port);
  try {
    const user = await browser.evaluate(`(() => {
      if (location.protocol !== 'https:' || location.hostname !== ${JSON.stringify(host)}) return null;
      const u = window.kintone && kintone.getLoginUser && kintone.getLoginUser();
      return u && u.code || null;
    })()`);
    if (!user) throw new Error(`検証環境 ${host} のログインを確認できません。`);

    const env = Object.assign({}, process.env);
    delete env.KINTONE_TEST_USERNAME;
    delete env.KINTONE_TEST_PASSWORD;
    delete env.KINTONE_TEST_BASIC_USERNAME;
    delete env.KINTONE_TEST_BASIC_PASSWORD;
    env.KINTONE_TEST_OAUTH_TOKEN = 'browser-session-local-placeholder';
    env.KINTONE_TEST_ADMIN = env.KINTONE_TEST_ADMIN || user;

    const transport = async ({ url, method, headers, body }) => {
      const u = new URL(url);
      if (u.protocol !== 'https:' || u.hostname !== host || u.port || C.mentionsProduction(u.hostname)) {
        throw new Error('確認済みの検証ホスト以外への通信を拒否しました。');
      }
      const forwarded = {};
      for (const k of ['Content-Type', 'Accept-Language']) {
        if (headers && headers[k]) forwarded[k] = headers[k];
      }
      forwarded['X-Requested-With'] = 'XMLHttpRequest';
      const payload = {
        host, url: u.href, method, headers: forwarded,
        body: body ? Buffer.from(body).toString('base64') : null
      };
      const result = await browser.evaluate(`(async () => {
        const p = ${JSON.stringify(payload)};
        const u = new URL(p.url);
        if (location.hostname !== p.host || u.hostname !== p.host || u.protocol !== 'https:') throw new Error('wrong host');
        const opts = { method: p.method, headers: p.headers, credentials: 'same-origin', redirect: 'error' };
        if (p.body !== null) {
          const bin = atob(p.body);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const token = window.kintone && typeof kintone.getRequestToken === 'function' ? kintone.getRequestToken() : null;
          if (!token) throw new Error('request token unavailable');
          const type = p.headers['Content-Type'] || '';
          if (type === 'application/json') {
            const data = JSON.parse(new TextDecoder().decode(bytes));
            data.__REQUEST_TOKEN__ = token;
            opts.body = JSON.stringify(data);
          } else if (type.startsWith('multipart/form-data; boundary=')) {
            const boundary = type.slice('multipart/form-data; boundary='.length);
            const extra = new TextEncoder().encode('--' + boundary + '\\r\\nContent-Disposition: form-data; name="__REQUEST_TOKEN__"\\r\\n\\r\\n' + token + '\\r\\n');
            const combined = new Uint8Array(extra.length + bytes.length);
            combined.set(extra, 0);
            combined.set(bytes, extra.length);
            opts.body = combined;
          } else {
            opts.body = bytes;
          }
        }
        const r = await fetch(p.url, opts);
        const data = new Uint8Array(await r.arrayBuffer());
        let s = '';
        for (let i = 0; i < data.length; i += 8192) s += String.fromCharCode(...data.subarray(i, i + 8192));
        return { status: r.status, body: btoa(s), url: r.url };
      })()`);
      const response = Buffer.from(result.body, 'base64');
      if (result.status >= 400) {
        try {
          const e = JSON.parse(response.toString('utf8'));
          console.error(C.redact(JSON.stringify({
            method, path: u.pathname, status: result.status,
            code: e.code, message: e.message, errors: e.errors
          })));
        } catch (_) { /* 標準のエラー処理に任せる */ }
      }
      return { status: result.status, headers: {}, body: response, url: result.url };
    };
    await main(args, { env, transport });
  } finally {
    browser.close();
  }
}

if (require.main === module) {
  run(process.argv.slice(2)).then(() => process.exit(process.exitCode || 0)).catch((e) => {
    console.error(C.redact(e && e.message ? e.message : String(e)));
    process.exit(1);
  });
}

module.exports = { run };
