'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const PRODUCTION_HOST = 'o5nppg7kb4ly.cybozu.com';
const PRODUCTION_SUBDOMAIN = 'o5nppg7kb4ly';
const ROOT = path.resolve(__dirname, '../../..');
const DEFAULT_STATE = path.join(__dirname, '.local');

const clone = (v) => JSON.parse(JSON.stringify(v));
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mentionsProduction(input) {
  let s = String(input == null ? '' : input);
  for (let i = 0; i < 3; i += 1) {
    try {
      const d = decodeURIComponent(s);
      if (d === s) break;
      s = d;
    } catch (_) { break; }
  }
  s = s.normalize('NFKC').toLowerCase().replace(/[\u0000-\u0020\u007f\u200b-\u200f\ufeff]/g, '');
  if (s.includes(PRODUCTION_SUBDOMAIN)) return true;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'https://' + s);
    return u.hostname.toLowerCase().includes(PRODUCTION_SUBDOMAIN);
  } catch (_) {
    return false;
  }
}

function normalizeHost(input) {
  if (typeof input !== 'string' || !input) throw new Error('検証ホストを指定してください。');
  if (mentionsProduction(input)) throw new Error('本番ホストへの接続は禁止されています。');
  let s = input.toLowerCase();
  if (s.startsWith('https://')) s = s.slice(8);
  if (s.endsWith('/')) s = s.slice(0, -1);
  if (s.endsWith('.')) s = s.slice(0, -1);
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:cybozu\.com|kintone\.com)$/.test(s)) {
    throw new Error('検証ホストはkintoneのホスト名（例: example-dev.cybozu.com）で指定してください。ポート、パス、認証情報は指定できません。');
  }
  if (mentionsProduction(s)) throw new Error('本番ホストへの接続は禁止されています。');
  return s;
}

function confirmHost(opts) {
  if (!opts.apply) throw new Error('実行には --apply が必要です。');
  const host = normalizeHost(opts.host);
  if (!opts.confirmHost) throw new Error('実行には --confirm-host <検証ホスト> が必要です。');
  const confirmed = normalizeHost(opts.confirmHost);
  if (host !== confirmed) throw new Error('--host と --confirm-host が一致しません。');
  return host;
}

function credentials(env = process.env) {
  const headers = {};
  const secrets = [];
  const user = env.KINTONE_TEST_USERNAME;
  const pass = env.KINTONE_TEST_PASSWORD;
  const oauth = env.KINTONE_TEST_OAUTH_TOKEN;
  if (oauth && (user || pass)) throw new Error('パスワード認証とOAuth認証はどちらか一方だけを設定してください。');
  if (oauth) {
    headers.Authorization = 'Bearer ' + oauth;
    secrets.push(oauth);
  } else {
    if (!user || !pass) throw new Error('環境変数 KINTONE_TEST_USERNAME と KINTONE_TEST_PASSWORD を設定してください。');
    const encoded = Buffer.from(user + ':' + pass, 'utf8').toString('base64');
    headers['X-Cybozu-Authorization'] = encoded;
    secrets.push(pass, encoded);
  }
  const bu = env.KINTONE_TEST_BASIC_USERNAME;
  const bp = env.KINTONE_TEST_BASIC_PASSWORD;
  if (bu || bp) {
    if (!bu || !bp) throw new Error('BASIC認証の環境変数が不足しています。');
    if (headers.Authorization) throw new Error('OAuth認証とBASIC認証は同時に使用できません。');
    const encoded = Buffer.from(bu + ':' + bp, 'utf8').toString('base64');
    headers.Authorization = 'Basic ' + encoded;
    secrets.push(bp, encoded);
  }
  for (const v of Object.values(headers)) {
    if (/[\r\n]/.test(v)) throw new Error('認証情報に使用できない文字が含まれています。');
  }
  return { headers, secrets, user: user || env.KINTONE_TEST_ADMIN || '' };
}

function redact(message, env = process.env) {
  let s = String(message == null ? '' : message);
  const values = [];
  for (const k of ['KINTONE_TEST_PASSWORD', 'KINTONE_TEST_BASIC_PASSWORD', 'KINTONE_TEST_OAUTH_TOKEN']) {
    if (env[k]) values.push(env[k]);
  }
  if (env.KINTONE_TEST_USERNAME && env.KINTONE_TEST_PASSWORD) {
    values.push(Buffer.from(env.KINTONE_TEST_USERNAME + ':' + env.KINTONE_TEST_PASSWORD).toString('base64'));
  }
  if (env.KINTONE_TEST_BASIC_USERNAME && env.KINTONE_TEST_BASIC_PASSWORD) {
    values.push(Buffer.from(env.KINTONE_TEST_BASIC_USERNAME + ':' + env.KINTONE_TEST_BASIC_PASSWORD).toString('base64'));
  }
  for (const v of values.sort((a, b) => b.length - a.length)) s = s.split(v).join('[REDACTED]');
  return s;
}

function assertNoSecrets(content, env = process.env) {
  const s = Buffer.isBuffer(content) ? content.toString('utf8') : String(content);
  if (redact(s, env) !== s) throw new Error('認証情報を含む内容の保存を中止しました。');
}

function atomicWrite(file, content) {
  assertNoSecrets(content);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp');
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
    try {
      const dir = fs.openSync(path.dirname(file), 'r');
      try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
    } catch (_) { /* ディレクトリの同期に対応しない環境では省略する */ }
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

function writeJson(file, value) {
  atomicWrite(file, JSON.stringify(value, null, 2) + '\n');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function httpsTransport({ url, method, headers, body }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.port || u.username || u.password) {
      reject(new Error('許可されていない接続先です。'));
      return;
    }
    normalizeHost(u.hostname);
    const req = https.request({
      protocol: 'https:',
      hostname: u.hostname,
      servername: u.hostname,
      port: 443,
      path: u.pathname + u.search,
      method,
      headers,
      timeout: 60000
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), url: u.href }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function encodeQuery(data) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(data || {})) {
    if (v === undefined) continue;
    if (Array.isArray(v)) v.forEach((x, i) => p.append(`${k}[${i}]`, String(x)));
    else p.append(k, String(v));
  }
  return p.toString();
}

function multipart(file) {
  const boundary = '----A550Test' + crypto.randomBytes(12).toString('hex');
  const name = path.basename(file.name).replace(/["\r\n]/g, '_');
  const type = name.endsWith('.css') ? 'text/css' : 'text/javascript';
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat([head, Buffer.from(file.content), tail])
  };
}

function createClient(opts, deps = {}) {
  const host = confirmHost(opts);
  const env = deps.env || process.env;
  const auth = credentials(env);
  const transport = deps.transport || httpsTransport;
  const wait = deps.sleep || sleep;
  const stats = { requests: 0 };

  async function request(method, endpoint, data, options = {}) {
    if (!/^\/k\/v1\/[a-zA-Z0-9_./-]+\.json$/.test(endpoint) || endpoint.includes('..')) {
      throw new Error('許可されていないAPIパスです。');
    }
    const url = new URL('https://' + host + endpoint);
    const headers = Object.assign({}, auth.headers, { 'Accept-Language': 'ja' });
    let body;
    if (method === 'GET') {
      url.search = encodeQuery(data);
    } else if (options.file) {
      const m = multipart(options.file);
      body = m.body;
      headers['Content-Type'] = m.contentType;
    } else {
      body = Buffer.from(JSON.stringify(data || {}));
      headers['Content-Type'] = 'application/json';
    }
    if (body) headers['Content-Length'] = String(body.length);

    for (let attempt = 0; ; attempt += 1) {
      if (url.protocol !== 'https:' || url.hostname !== host || url.port || mentionsProduction(url.hostname)) {
        throw new Error('接続先が確認済みの検証ホストと一致しません。');
      }
      let res;
      stats.requests += 1;
      try {
        res = await transport({ url: url.href, method, headers, body, redirect: 'error' });
      } catch (_) {
        const e = new Error(`通信に失敗しました: ${method} ${endpoint}`);
        e.uncertain = true;
        throw e;
      }
      if (res.url) {
        const actual = new URL(res.url);
        if (actual.protocol !== 'https:' || actual.hostname !== host || actual.port) {
          const e = new Error('応答元のホストが確認済みの検証ホストと一致しません。');
          e.uncertain = true;
          throw e;
        }
      }
      if (res.status >= 300 && res.status < 400) {
        const e = new Error(`リダイレクトを拒否しました: ${method} ${endpoint} (HTTP ${res.status})`);
        e.uncertain = true;
        throw e;
      }
      if (res.status === 429 && attempt < 3) {
        // 429は処理されずに拒否された場合に限り再試行する。
        await wait(1000 * (attempt + 1));
        continue;
      }
      const raw = Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.body == null ? '' : res.body);
      if (res.status < 200 || res.status >= 300) {
        let code = '';
        try {
          const parsed = JSON.parse(raw.toString('utf8'));
          if (parsed && /^[A-Z0-9_]+$/i.test(String(parsed.code || ''))) code = String(parsed.code);
        } catch (_) { /* 応答本文はログに出さない */ }
        const e = new Error(`kintone APIエラー: ${method} ${endpoint} HTTP ${res.status}${code ? ' ' + code : ''}`);
        e.status = res.status;
        e.code = code;
        e.uncertain = res.status >= 500 || res.status === 408;
        throw e;
      }
      if (options.raw) return raw;
      if (!raw.length) return {};
      try {
        return JSON.parse(raw.toString('utf8'));
      } catch (_) {
        const e = new Error(`応答を読み取れません: ${method} ${endpoint}`);
        e.uncertain = true;
        throw e;
      }
    }
  }

  async function waitDeployment(app, allowFailure = false) {
    const attempts = deps.pollAttempts || 120;
    for (let i = 0; i < attempts; i += 1) {
      const r = await request('GET', '/k/v1/preview/app/deploy.json', { apps: [String(app)] });
      const item = (r.apps || []).find((a) => String(a.app) === String(app));
      if (!item) throw new Error(`反映状況を取得できません: 検証App ${app}`);
      if (item.status === 'SUCCESS') return item.status;
      if (item.status === 'FAIL' || item.status === 'CANCEL') {
        if (allowFailure) return item.status;
        throw new Error(`アプリ設定の反映に失敗しました: 検証App ${app} (${item.status})`);
      }
      await wait(deps.pollInterval == null ? 1000 : deps.pollInterval);
    }
    throw new Error(`アプリ設定の反映がタイムアウトしました: 検証App ${app}`);
  }

  async function deploy(app) {
    await request('POST', '/k/v1/preview/app/deploy.json', { apps: [{ app: String(app) }] });
    await waitDeployment(app);
  }

  return { host, request, deploy, waitDeployment, stats, user: auth.user };
}

function isId(v) {
  return /^[1-9]\d*$/.test(String(v == null ? '' : v));
}

function quote(v) {
  return '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

async function allRecords(client, app, fields) {
  const out = [];
  let last = 0;
  while (true) {
    const data = { app: String(app), query: `$id > ${last} order by $id asc limit 500` };
    if (fields) data.fields = fields;
    const r = await client.request('GET', '/k/v1/records.json', data);
    if (!Array.isArray(r.records)) throw new Error(`レコード一覧を取得できません: 検証App ${app}`);
    out.push(...r.records);
    if (r.records.length < 500) return out;
    const next = Number(r.records[r.records.length - 1].$id.value);
    if (!Number.isFinite(next) || next <= last) throw new Error('レコードの続きを取得できません。');
    last = next;
  }
}

function acquireLock(stateDir) {
  fs.mkdirSync(stateDir, { recursive: true });
  const file = path.join(stateDir, 'toolkit.lock');
  let fd;
  try {
    fd = fs.openSync(file, 'wx', 0o600);
  } catch (e) {
    if (e.code === 'EEXIST') throw new Error(`別の処理が実行中です。実行中の処理がないことを確認してからロックを削除してください: ${file}`);
    throw e;
  }
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + '\n');
  fs.closeSync(fd);
  return () => { try { fs.unlinkSync(file); } catch (_) { /* 解放済み */ } };
}

module.exports = {
  PRODUCTION_HOST, ROOT, DEFAULT_STATE, clone, sha256, sleep, mentionsProduction,
  normalizeHost, confirmHost, credentials, redact, assertNoSecrets, atomicWrite,
  writeJson, readJson, createClient, isId, quote, allRecords, acquireLock
};
