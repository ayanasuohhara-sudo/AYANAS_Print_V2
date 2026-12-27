(function (root) {
  'use strict';

  // kintoneでは、重複を禁止した文字列フィールドに64文字までしか保存できない。
  function shortHistoryKey(value) {
    if (typeof value !== 'string' || Array.from(value).length <= 64) return value;
    const bytes = [];
    const encoded = unescape(encodeURIComponent(value));
    for (let i = 0; i < encoded.length; i += 1) bytes.push(encoded.charCodeAt(i));
    const bits = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (let i = 0; i < 4; i += 1) bytes.push(0);
    for (let i = 3; i >= 0; i -= 1) bytes.push((bits >>> (i * 8)) & 255);
    const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let offset = 0; offset < bytes.length; offset += 64) {
      const w = new Array(64);
      for (let i = 0; i < 16; i += 1) {
        const j = offset + i * 4;
        w[i] = (bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3];
      }
      for (let i = 16; i < 64; i += 1) {
        const a = w[i - 15], b = w[i - 2];
        const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
        const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, hh] = h;
      for (let i = 0; i < 64; i += 1) {
        const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (hh + s1 + ch + SHA256_K[i] + w[i]) | 0;
        const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (s0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0;
        d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      [a, b, c, d, e, f, g, hh].forEach((x, i) => { h[i] = (h[i] + x) | 0; });
    }
    return 'hk:' + h.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('').slice(0, 61);
  }

  const SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  function createService(options) {
    const C = options.config;
    const E = options.engine;
    const transport = options.request;
    const now = options.now || (() => new Date());
    const getUser = options.getUser;
    const A = C.APPS;
    const S = E.STATUS;
    const T = E.TYPE;
    const { text, val, idOf, revOf } = E;

    const ORDER_FIELDS = [
      '$id', '$revision', 'customer_code', 'manage_no', 'personal_customer_id',
      'client_name', 'kimono_type', 'detail_table', 'process_status', 'work_status',
      'location_status', 'delivery_status', 'aggregation_status', 'delivery_no',
      'store_payment_status', 'order_date', 'deadline', 'invoice_no'
    ];
    const MUTABLE = [
      'st_manage_no', 'st_personal_customer_id', 'st_delivery_id', 'st_status',
      'st_due_date', 'st_assignee', 'st_last_result', 'st_last_attempt_at',
      'st_attempt_count', 'st_hold_type', 'st_hold_reason', 'st_closed_at',
      'st_closed_by', 'st_close_reason', 'st_origin', 'st_condition_lost',
      'st_sync_status', 'st_sync_error'
    ];

    const q = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    const uid = () => {
      if (root.crypto && typeof root.crypto.randomUUID === 'function') return root.crypto.randomUUID();
      return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + '-' + Math.random().toString(36).slice(2);
    };
    const pack = (obj) => {
      const out = {};
      for (const [k, v] of Object.entries(obj)) out[k] = { value: v };
      return out;
    };
    const users = (u) => u && u.code ? [{ code: u.code, type: 'USER' }] : [];
    const userCode = (r, k) => {
      const v = val(r, k);
      return Array.isArray(v) && v[0] ? String(v[0].code || '') : '';
    };
    const stateOf = (task) => {
      const out = {};
      for (const k of MUTABLE) {
        const v = val(task, k);
        if (k === 'st_assignee' || k === 'st_closed_by') {
          out[k] = Array.isArray(v) ? v.map((u) => ({ code: u.code, type: u.type || 'USER' })) : [];
        } else out[k] = v;
      }
      return out;
    };
    const err = (message, code) => {
      const e = new Error(message);
      e.code = code || 'ST_ERROR';
      return e;
    };
    const messageOf = (e) => {
      if (e && (e.message || e.errorMessage || e.code)) return String(e.message || e.errorMessage || e.code);
      if (typeof e === 'string' && e) return e;
      return '通信エラーが発生しました。通信状態を確認して、もう一度お試しください。';
    };

    function checkEnvironment() {
      const host = options.host || '';
      if (!C.ENABLED) throw err('お客様対応機能は無効です。', 'ST_DISABLED');
      if ((C.PRODUCTION_HOSTS || []).includes(host) || !(C.ALLOWED_HOSTS || []).includes(host)) {
        throw err('この環境ではお客様対応機能を実行できません。', 'ST_ENV');
      }
      for (const k of ['tasks', 'history', 'estimates', 'settings']) {
        if (!Number.isInteger(Number(A[k])) || Number(A[k]) <= 0) throw err('お客様対応アプリのIDが設定されていません。', 'ST_CONFIG');
      }
      const ids = ['tasks', 'history', 'estimates', 'settings'].map((k) => Number(A[k]));
      const existing = [A.order, A.delivery, A.customer, A.portal, A.calendar, A.invoice, A.payment, A.corporatePayment]
        .filter((v) => v != null).map(Number);
      if (new Set(ids).size !== 4 || ids.some((id) => existing.includes(id))) {
        throw err('お客様対応アプリのIDが既存アプリまたは相互に重複しています。', 'ST_CONFIG');
      }
    }

    const atomic = () => !!(C.FEATURES && C.FEATURES.atomicWrites);
    const isConflict = (e) => !!(e && (e.code === 'GAIA_CO01' || e.code === 'GAIA_CO02'
      || e.code === 'CB_VA10' || e.code === 'ST_CONFLICT' || /revision|リビジョン/i.test(messageOf(e))));

    function checkWrite(method, body) {
      const allowed = [A.tasks, A.history, A.settings].map(Number);
      if (C.FEATURES && C.FEATURES.estimates) allowed.push(Number(A.estimates));
      if (!allowed.includes(Number(body && body.app)) || !['POST', 'PUT'].includes(method)) {
        throw err('許可されていない書き込みです。', 'ST_WRITE_DENIED');
      }
      if (Number(body.app) === Number(A.history) && method !== 'POST') {
        throw err('連絡履歴は追加のみ可能です。', 'ST_WRITE_DENIED');
      }
    }

    // 保存未完了データ内の元のキーは残し、復旧時に同じ履歴キーを作れるようにする。
    function normalizeHistoryFields(record) {
      if (!record || typeof record !== 'object') return record;
      let out = record;
      for (const k of ['st_history_key', 'st_last_operation', 'st_corrects_key']) {
        const f = record[k];
        if (f && typeof f.value === 'string') {
          const short = shortHistoryKey(f.value);
          if (short !== f.value) {
            if (out === record) out = Object.assign({}, record);
            out[k] = Object.assign({}, f, { value: short });
          }
        }
      }
      return out;
    }
    function normalizePayload(body) {
      if (!body || typeof body !== 'object') return body;
      let out = body;
      const change = (k, v) => {
        if (out === body) out = Object.assign({}, body);
        out[k] = v;
      };
      if (body.record) {
        const r = normalizeHistoryFields(body.record);
        if (r !== body.record) change('record', r);
      }
      if (Array.isArray(body.records)) {
        const rows = body.records.map((r) => {
          if (r && r.record) {
            const inner = normalizeHistoryFields(r.record);
            return inner === r.record ? r : Object.assign({}, r, { record: inner });
          }
          return normalizeHistoryFields(r);
        });
        if (rows.some((r, i) => r !== body.records[i])) change('records', rows);
      }
      if (Number(body.app) === Number(A.history) && typeof body.query === 'string' && body.query.includes('st_history_key')) {
        const literal = '"(?:\\\\.|[^"\\\\])*"';
        const decode = (x) => x.slice(1, -1).replace(/\\(.)/g, '$1');
        const shorten = (x) => {
          const original = decode(x);
          const short = shortHistoryKey(original);
          return short === original ? x : q(short);
        };
        const re = new RegExp('(\\bst_history_key\\s*(?:=|!=|in\\s*\\()\\s*)(' + literal + '(?:\\s*,\\s*' + literal + ')*)', 'g');
        const query = body.query.replace(re, (_, prefix, list) => prefix + list.replace(new RegExp(literal, 'g'), shorten));
        if (query !== body.query) change('query', query);
      }
      return out;
    }
    function normalizeRequest(path, body) {
      if (path === '/k/v1/bulkRequest.json') {
        return Object.assign({}, body, {
          requests: body.requests.map((r) => Object.assign({}, r, { payload: normalizePayload(r.payload) }))
        });
      }
      return normalizePayload(body);
    }

    async function request(method, path, body) {
      checkEnvironment();
      if (path === '/k/v1/bulkRequest.json') {
        if (method !== 'POST' || !body || !Array.isArray(body.requests)
          || !body.requests.length || body.requests.length > 20) {
          throw err('許可されていない一括書き込みです。', 'ST_WRITE_DENIED');
        }
        for (const r of body.requests) {
          if (!r || !['/k/v1/record.json', '/k/v1/records.json'].includes(r.api) || !r.payload) {
            throw err('許可されていない一括書き込みです。', 'ST_WRITE_DENIED');
          }
          checkWrite(r.method, r.payload);
          if (r.api === '/k/v1/records.json') {
            const rows = r.payload.records;
            if (!Array.isArray(rows) || !rows.length || rows.length > 100) {
              throw err('許可されていない一括書き込みです。', 'ST_WRITE_DENIED');
            }
            if (r.method === 'PUT') {
              const ids = new Set();
              for (const row of rows) {
                if (!row || row.id == null || row.updateKey || row.revision == null || row.revision === ''
                  || String(row.revision) === '-1' || ids.has(String(row.id))) {
                  throw err('更新対象のリビジョンがありません。', 'ST_WRITE_DENIED');
                }
                ids.add(String(row.id));
              }
            }
          } else if (r.method === 'PUT' && (r.payload.revision == null || r.payload.revision === '')) {
            throw err('更新対象のリビジョンがありません。', 'ST_WRITE_DENIED');
          }
        }
      } else if (method !== 'GET') {
        checkWrite(method, body);
      }
      body = normalizeRequest(path, body);
      let attempt = 0;
      while (true) {
        try {
          return await transport(method, path, body);
        } catch (e) {
          const status = Number(e && (e.status || e.statusCode));
          if (status === 429 && attempt < 2) {
            attempt += 1;
            await new Promise((r) => setTimeout(r, (options.retryDelay == null ? 300 : options.retryDelay) * attempt));
            continue;
          }
          throw e;
        }
      }
    }

    // App16への書き込みは、不足単価の入力だけに限定する。
    async function writeOrderPrice(orderId, revision, rows) {
      checkEnvironment();
      if (!C.FEATURES || !C.FEATURES.estimates || !C.FEATURES.priceUpdate) {
        throw err('価格入力は無効です。', 'ST_DISABLED');
      }
      if (!revision || !Array.isArray(rows) || !rows.length) throw err('価格更新の内容が不正です。');
      for (const r of rows) {
        if (!r.id || !r.value) throw err('加工行の指定が不正です。');
        for (const k of Object.keys(r.value)) {
          if (!['unit_price', 'price_unconfirmed'].includes(k)) throw err('許可されていない価格更新です。', 'ST_WRITE_DENIED');
        }
      }
      try {
        return await transport('PUT', '/k/v1/record.json', {
          app: A.order, id: numericId(orderId), revision: String(revision),
          record: { detail_table: { value: rows } }
        });
      } catch (e) {
        if (isConflict(e)) {
          throw err('別の操作で更新されました。最新の内容を確認してください。', 'ST_CONFLICT');
        }
        throw e;
      }
    }

    async function fetchAll(app, condition, fields) {
      const all = [];
      let last = 0;
      while (true) {
        const query = (condition ? `(${condition}) and ` : '') + `$id > ${last} order by $id asc limit 500`;
        const body = { app, query };
        if (fields) body.fields = fields;
        const res = await request('GET', '/k/v1/records.json', body);
        if (!res || !Array.isArray(res.records)) throw err('データの取得結果が不正です。');
        all.push(...res.records);
        if (res.records.length < 500) break;
        const next = Number(idOf(res.records[res.records.length - 1]));
        if (!Number.isFinite(next) || next <= last) throw err('データの続きを取得できませんでした。');
        last = next;
      }
      return all;
    }

    // 前回の取得件数を目安に、次のページも同時に取得する。保存するのはレコードIDだけ。
    const pageHints = new Map();
    const hintStorage = () => {
      try { return options.storage || null; } catch (_) { return null; }
    };
    const hintKey = (name) => `ayanas-store-tasks:${options.host || ''}:${name}`;
    function readHint(name) {
      if (pageHints.has(name)) return pageHints.get(name);
      try {
        const s = hintStorage();
        const v = s ? JSON.parse(s.getItem(hintKey(name)) || 'null') : null;
        return v;
      } catch (_) { return null; }
    }
    function writeHint(name, value) {
      pageHints.set(name, value);
      try {
        const s = hintStorage();
        if (s) s.setItem(hintKey(name), JSON.stringify(value));
      } catch (_) { /* 保存できなくても通常の取得を続ける。 */ }
    }

    async function fetchView(app, condition, fields, onPage) {
      const name = `pages:${Number(app)}:${condition}`;
      const stored = readHint(name);
      const hints = Array.isArray(stored)
        ? stored.filter((x) => Number.isSafeInteger(x) && x > 0).slice(0, 20) : [];
      const page = (last) => {
        const body = { app, query: `(${condition}) and $id > ${last} order by $id asc limit 500` };
        if (fields) body.fields = fields;
        return request('GET', '/k/v1/records.json', body).then((res) => {
          if (!res || !Array.isArray(res.records)) throw err('データの取得結果が不正です。');
          return res.records;
        });
      };
      const prefetched = hints.map((last) => {
        const promise = page(last);
        promise.catch(() => {});
        return { last, promise, used: false };
      });
      const all = [];
      const boundaries = [];
      let last = 0;
      while (true) {
        let rows = null;
        let from = last;
        if (last > 0) {
          // last以前から始まるページだけを使うと、取得漏れが生じない。
          const candidates = prefetched.filter((p) => !p.used && p.last <= last)
            .sort((x, y) => y.last - x.last);
          const candidate = candidates[0];
          if (candidate) {
            candidate.used = true;
            const got = await candidate.promise;
            if (got.length < 500 || got.some((r) => Number(idOf(r)) > last)) {
              rows = got;
              from = candidate.last;
            }
          }
        }
        if (!rows) {
          rows = await page(last);
          from = last;
        }
        const remaining = rows.filter((r) => Number(idOf(r)) > last);
        all.push(...remaining);
        if (onPage) onPage(remaining);
        if (rows.length < 500) break;
        const next = Number(idOf(rows[rows.length - 1]));
        if (!Number.isFinite(next) || next <= last || next <= from) {
          throw err('データの続きを取得できませんでした。');
        }
        last = next;
        boundaries.push(next);
      }
      writeHint(name, boundaries.slice(0, 20));
      return all;
    }

    function numericId(value) {
      if (!/^\d+$/.test(String(value))) throw err('レコードIDが不正です。');
      return String(value);
    }

    async function findOne(app, field, value) {
      const res = await request('GET', '/k/v1/records.json', {
        app, query: `${field} = ${field === '$id' ? numericId(value) : q(value)} limit 2`
      });
      if (!res || !Array.isArray(res.records)) throw err('データの取得結果が不正です。');
      if (res.records.length > 1) throw err('重複するデータを検出しました。');
      return res.records[0] || null;
    }

    const getTask = (id) => findOne(A.tasks, '$id', id);
    const getOrder = (id) => findOne(A.order, '$id', id);

    async function loadSettings() {
      const rec = await findOne(A.settings, 'st_setting_key', 'A550');
      if (!rec) throw err('店舗対応設定が未登録です。管理者に確認してください。', 'ST_NO_SETTINGS');
      const settings = E.validateSettings(E.parseJson(val(rec, 'st_settings_json'), null));
      return { rec, settings, initialized: text(rec, 'st_initialized') };
    }

    async function context(requireEnabled) {
      const ctx = await loadSettings();
      ctx.user = getUser() || {};
      ctx.role = E.roleOf(ctx.settings, ctx.user);
      if (!ctx.role) throw err('お客様対応を利用する権限がありません。', 'ST_FORBIDDEN');
      if (requireEnabled !== false && !ctx.settings.enabled) throw err('お客様対応機能は設定により停止しています。', 'ST_DISABLED');
      return ctx;
    }

    async function createUnique(app, field, data) {
      try {
        const res = await request('POST', '/k/v1/record.json', { app, record: pack(data) });
        return { id: String(res.id), created: true, revision: res.revision };
      } catch (e) {
        let existing = null;
        try { existing = await findOne(app, field, data[field]); } catch (_) { existing = null; }
        if (existing) return { id: idOf(existing), created: false, existing };
        throw e;
      }
    }

    async function update(app, rec, data) {
      try {
        return await request('PUT', '/k/v1/record.json', {
          app, id: idOf(rec), revision: revOf(rec), record: pack(data)
        });
      } catch (e) {
        if (isConflict(e)) {
          throw err('別の操作で更新されました。最新の内容を確認してください。', 'ST_CONFLICT');
        }
        throw e;
      }
    }

    const putItem = (app, rec, data) => ({
      method: 'PUT', api: '/k/v1/record.json',
      payload: { app, id: idOf(rec), revision: revOf(rec), record: pack(data) }
    });
    const postItem = (app, data) => ({
      method: 'POST', api: '/k/v1/record.json', payload: { app, record: pack(data) }
    });

    // 同じアプリへの追加・更新をまとめ、一括保存の原子性を保ったまま処理数を減らす。
    function compactBulk(requests) {
      if (!requests.length || requests.length > 20 || (C.FEATURES && C.FEATURES.groupWrites === false)) {
        return { requests, compact: false };
      }
      const seen = new Set();
      const groups = [];
      const byKey = new Map();
      for (let i = 0; i < requests.length; i += 1) {
        const r = requests[i];
        if (!r || r.api !== '/k/v1/record.json' || !r.payload || !['POST', 'PUT'].includes(r.method)) {
          return { requests, compact: false };
        }
        checkWrite(r.method, r.payload);
        if (r.method === 'PUT') {
          if (r.payload.revision == null || r.payload.revision === '') {
            throw err('更新対象のリビジョンがありません。', 'ST_WRITE_DENIED');
          }
          const key = `${Number(r.payload.app)}:${r.payload.id}`;
          if (seen.has(key)) return { requests, compact: false };
          seen.add(key);
        }
        const key = `${r.method}:${Number(r.payload.app)}`;
        if (!byKey.has(key)) {
          const g = { method: r.method, app: r.payload.app, items: [] };
          byKey.set(key, g);
          groups.push(g);
        }
        byKey.get(key).items.push({ index: i, request: r });
      }
      if (groups.length === requests.length) return { requests, compact: false };
      return {
        compact: true,
        groups,
        requests: groups.map((g) => {
          if (g.items.length === 1) return g.items[0].request;
          return {
            method: g.method,
            api: '/k/v1/records.json',
            payload: {
              app: g.app,
              records: g.items.map(({ request: r }) => g.method === 'POST' ? r.payload.record : {
                id: r.payload.id, revision: r.payload.revision, record: r.payload.record
              })
            }
          };
        })
      };
    }

    // kintoneの一括リクエストは、1件でも失敗するとすべて取り消される。
    async function bulkWrite(requests) {
      try {
        const packed = compactBulk(requests);
        const res = await request('POST', '/k/v1/bulkRequest.json', { requests: packed.requests });
        if (!res || !Array.isArray(res.results) || res.results.length !== packed.requests.length) {
          throw err('一括保存の結果を確認できませんでした。');
        }
        const failed = res.results.find((r) => r && r.code);
        if (failed) throw failed;
        if (!packed.compact) return res.results;
        const expanded = new Array(requests.length);
        packed.groups.forEach((g, gi) => {
          const result = res.results[gi] || {};
          if (g.items.length === 1) {
            expanded[g.items[0].index] = result;
            return;
          }
          g.items.forEach((item, i) => {
            if (g.method === 'POST') {
              expanded[item.index] = {
                id: Array.isArray(result.ids) ? result.ids[i] : undefined,
                revision: Array.isArray(result.revisions) ? result.revisions[i] : undefined
              };
            } else {
              const row = Array.isArray(result.records) ? result.records[i] : null;
              expanded[item.index] = row && String(row.id) === String(item.request.payload.id)
                ? { revision: row.revision } : {};
            }
          });
        });
        return expanded;
      } catch (e) {
        const inner = e && Array.isArray(e.results) ? e.results.find((r) => r && (r.code || r.message)) : null;
        const cause = inner || e;
        if (isConflict(cause)) throw err('別の操作で更新されました。最新の内容を確認してください。', 'ST_CONFLICT');
        if (cause instanceof Error) throw cause;
        const hasMessage = cause && (cause.message || cause.errorMessage || cause.code || typeof cause === 'string');
        if (!hasMessage) {
          throw err('通信エラーのため、保存結果を確認できませんでした。画面を更新して確認してください。', 'ST_SAVE_FAILED');
        }
        throw err(messageOf(cause), cause && cause.code);
      }
    }

    // 応答が失われた場合に、同じ操作の履歴が保存されたかを確認する。
    async function atomicResult(histories, reload) {
      const keys = histories.map((x) => x.st_history_key);
      const [current, found] = await Promise.all([
        reload(),
        fetchAll(A.history, `st_history_key in (${keys.map(q).join(',')})`, ['$id', 'st_history_key', 'st_operation_id', 'st_task_key'])
      ]);
      const all = histories.every((x) => found.some((f) => text(f, 'st_history_key') === shortHistoryKey(x.st_history_key)
        && text(f, 'st_operation_id') === x.st_operation_id && text(f, 'st_task_key') === x.st_task_key));
      return { current, saved: all, any: found.length > 0 };
    }

    // kintoneが返す保存後のリビジョンを使い、保存直後の再取得を省く。
    // 次の書き込みもこのリビジョンを指定するため、他の操作との競合は検出できる。
    function savedRecord(rec, data, res) {
      if (!res || res.revision == null || !/^\d+$/.test(String(res.revision))) return null;
      const out = Object.assign({}, rec, normalizeHistoryFields(JSON.parse(JSON.stringify(pack(data)))));
      out.$revision = { value: String(res.revision) };
      return out;
    }

    async function updateSaved(app, rec, data, reload) {
      const res = await update(app, rec, data);
      return savedRecord(rec, data, res) || await reload();
    }

    function historyData(task, order, info, before, after, operationId, actor) {
      const at = now().toISOString();
      return {
        st_history_key: operationId + ':' + text(task, 'st_task_key'),
        st_operation_id: operationId,
        st_task_key: text(task, 'st_task_key'),
        st_order_id: text(task, 'st_order_id'),
        st_manage_no: text(task, 'st_manage_no') || (order ? text(order, 'manage_no') : ''),
        st_personal_customer_id: text(task, 'st_personal_customer_id'),
        st_snapshot: JSON.stringify(E.snapshot(order)),
        st_action: info.action,
        st_method: info.method || '',
        st_result: info.result || '',
        st_performed_at: at,
        st_operator: users(actor),
        st_attempt_no: String(after && after.st_attempt_count != null ? after.st_attempt_count : (text(task, 'st_attempt_count') || '0')),
        st_before: JSON.stringify(before || {}),
        st_after: JSON.stringify(after || {}),
        st_next_due: after && after.st_due_date ? after.st_due_date : '',
        st_note: info.note || '',
        st_corrects_key: info.corrects || ''
      };
    }

    async function finishPending(task, justWritten) {
      const pending = E.parseJson(val(task, 'st_pending_data'), null);
      const op = text(task, 'st_pending_operation');
      if (!op) return task;
      if (!pending || !pending.history || !pending.patch) throw err('保存未完了の内容を読み取れません。管理者に確認してください。', 'ST_PENDING');
      const h = pending.history;
      const saved = await createUnique(A.history, 'st_history_key', h);
      if (!saved.created) {
        const existing = saved.existing || await findOne(A.history, 'st_history_key', h.st_history_key);
        if (!existing || text(existing, 'st_operation_id') !== h.st_operation_id
          || text(existing, 'st_task_key') !== h.st_task_key) {
          throw err('連絡履歴の重複を検出しました。', 'ST_CONFLICT');
        }
      }
      const current = justWritten ? task : await getTask(idOf(task));
      if (!current) throw err('タスクが見つかりません。');
      if (text(current, 'st_pending_operation') !== op) {
        if (text(current, 'st_last_operation') === shortHistoryKey(h.st_history_key) || !text(current, 'st_pending_operation')) {
          const done = await findOne(A.history, 'st_history_key', h.st_history_key);
          if (done && text(current, 'st_last_operation') === shortHistoryKey(h.st_history_key)) return current;
        }
        throw err('別の操作で更新されました。最新の内容を確認してください。', 'ST_CONFLICT');
      }
      const finalPatch = Object.assign({}, pending.patch, {
        st_pending_operation: '',
        st_pending_data: '',
        st_last_operation: h.st_history_key
      });
      try {
        return await updateSaved(A.tasks, current, finalPatch, () => getTask(idOf(task)));
      } catch (e) {
        if (justWritten && e && e.code === 'ST_CONFLICT') {
          const latest = await getTask(idOf(task));
          if (latest && !text(latest, 'st_pending_operation') && text(latest, 'st_last_operation') === shortHistoryKey(h.st_history_key)) return latest;
        }
        throw e;
      }
    }

    function collect(collector, requests, history, base, data, created) {
      const simulated = Object.assign({}, base, normalizeHistoryFields(JSON.parse(JSON.stringify(pack(data)))));
      if (!created) simulated.$revision = { value: String(Number(revOf(base)) + 1) };
      const entry = { requests, history, record: simulated };
      collector.push(entry);
      return simulated;
    }

    async function flushCollector(collector, prefix) {
      const requests = [...(prefix || [])];
      for (const entry of collector) {
        entry.offset = requests.length;
        requests.push(...entry.requests);
      }
      if (!requests.length) return [];
      const results = await bulkWrite(requests);
      for (const entry of collector) {
        const r = results[entry.offset];
        if (r && r.id != null) entry.record.$id = { value: String(r.id) };
        if (r && r.revision != null) entry.record.$revision = { value: String(r.revision) };
      }
      return results;
    }

    async function mutate(task, order, patch, info, actor, operationId, collector) {
      if (text(task, 'st_pending_operation')) {
        throw err('このタスクは保存未完了です。「再試行」で保存を完了してください。', 'ST_PENDING');
      }
      const op = operationId || uid();
      const before = stateOf(task);
      const after = Object.assign({}, before, patch);
      const history = historyData(task, order, info, before, after, op, actor);
      if (atomic()) {
        const finalPatch = Object.assign({}, patch, {
          st_pending_operation: '', st_pending_data: '', st_last_operation: history.st_history_key
        });
        if (collector) {
          return collect(collector, [putItem(A.tasks, task, finalPatch), postItem(A.history, history)],
            history, task, finalPatch, false);
        }
        let res;
        try {
          res = await bulkWrite([putItem(A.tasks, task, finalPatch), postItem(A.history, history)]);
        } catch (e) {
          let checked;
          try { checked = await atomicResult([history], () => getTask(idOf(task))); }
          catch (checkError) {
            throw err('保存できませんでした。保存結果を確認できません。画面を更新して確認してください。' + messageOf(e), 'ST_SAVE_FAILED');
          }
          if (checked.saved && checked.current && !text(checked.current, 'st_pending_operation')
            && text(checked.current, 'st_last_operation') === shortHistoryKey(history.st_history_key)) return checked.current;
          if (checked.any) throw err('連絡履歴の重複を検出しました。最新の内容を確認してください。', 'ST_CONFLICT');
          if (e && e.code === 'ST_CONFLICT') throw e;
          const wrapped = err('保存できませんでした。' + messageOf(e), 'ST_SAVE_FAILED');
          wrapped.taskId = idOf(task);
          throw wrapped;
        }
        return savedRecord(task, finalPatch, res[0]) || await getTask(idOf(task));
      }
      const lock = {
        st_pending_operation: op,
        st_pending_data: JSON.stringify({ history, patch })
      };
      let locked = null;
      try {
        const res = await update(A.tasks, task, lock);
        locked = savedRecord(task, lock, res);
      } catch (e) {
        const current = await getTask(idOf(task)).catch(() => null);
        if (!current || text(current, 'st_pending_operation') !== op) throw e;
        locked = current;
      }
      try {
        if (!locked) locked = await getTask(idOf(task));
        return await finishPending(locked, true);
      } catch (e) {
        const current = await getTask(idOf(task)).catch(() => null);
        if (current && text(current, 'st_last_operation') === shortHistoryKey(history.st_history_key) && !text(current, 'st_pending_operation')) {
          return current;
        }
        const wrapped = err('保存できませんでした。' + messageOf(e), 'ST_SAVE_FAILED');
        wrapped.taskId = idOf(task);
        throw wrapped;
      }
    }

    async function createTask(order, type, generation, ctx, extra, info, collector) {
      const day = E.today(now());
      const isCorrection = type === T.correction;
      let days = isCorrection ? ctx.settings.correctionDueDays : ctx.settings.readyDueDays;
      if (type === T.estimateCreate || type === T.priceCheck) days = ctx.settings.estimateCreateDueDays;
      if (type === T.estimateContact || type === T.returnCheck) days = ctx.settings.estimateContactDueDays;
      if (type === T.estimateAnswer) days = ctx.settings.estimateAnswerDays;
      const due = type === T.estimateAnswer ? E.addDays(day, days) : E.addDue(day, days, ctx.settings);
      const key = extra && extra.st_task_key ? extra.st_task_key : isCorrection
        ? `A550:correction:${extra.st_parent_task_key}`
        : E.taskKey(idOf(order), generation);
      const op = uid();
      const data = Object.assign({
        st_task_key: key,
        st_store_code: 'A550',
        st_order_id: idOf(order),
        st_manage_no: text(order, 'manage_no'),
        st_personal_customer_id: text(order, 'personal_customer_id'),
        st_delivery_id: '',
        st_task_type: type,
        st_generation: String(generation),
        st_parent_task_key: '',
        st_status: S.open,
        st_created_at: now().toISOString(),
        st_initial_due: due,
        st_due_date: due,
        st_due_rule: `${type === T.estimateAnswer ? '暦日' : (ctx.settings.dateMode === 'business' ? '営業日' : '暦日')}:${days}`,
        st_assignee: [],
        st_last_result: '',
        st_last_attempt_at: '',
        st_attempt_count: '0',
        st_hold_type: '',
        st_hold_reason: '',
        st_closed_at: '',
        st_closed_by: [],
        st_close_reason: '',
        st_origin: '通常',
        st_condition_lost: '',
        st_pending_operation: '',
        st_pending_data: '',
        st_last_operation: '',
        st_sync_status: '正常',
        st_sync_error: ''
      }, extra || {});
      const pseudo = pack(data);
      const history = historyData(pseudo, order, info || { action: '自動生成', result: type }, {}, stateOf(pseudo), op, null);
      data.st_pending_operation = op;
      data.st_pending_data = JSON.stringify({ history, patch: {} });
      if (atomic()) {
        const finalData = Object.assign({}, data, {
          st_pending_operation: '', st_pending_data: '', st_last_operation: history.st_history_key
        });
        if (collector) {
          const record = collect(collector, [postItem(A.tasks, finalData), postItem(A.history, history)],
            history, { $id: { value: '' } }, finalData, true);
          return { task: record, created: true };
        }
        let res;
        try {
          res = await bulkWrite([postItem(A.tasks, finalData), postItem(A.history, history)]);
        } catch (e) {
          const checked = await atomicResult([history], () => findOne(A.tasks, 'st_task_key', key)).catch(() => null);
          if (!checked || !checked.current) throw e;
          const existing = checked.current;
          if (text(existing, 'st_order_id') !== idOf(order) || text(existing, 'st_task_type') !== type) {
            throw err('タスクの一意キーが重複しています。', 'ST_CONFLICT');
          }
          if (checked.saved && text(existing, 'st_last_operation') === shortHistoryKey(history.st_history_key)) {
            return { task: existing, created: true };
          }
          return { task: existing, created: false };
        }
        const created = savedRecord({ $id: { value: String(res[0].id) } }, finalData, res[0]);
        return { task: created || await getTask(res[0].id), created: true };
      }
      const res = await createUnique(A.tasks, 'st_task_key', data);
      if (!res.created) {
        const existing = res.existing || await getTask(res.id);
        if (!existing || text(existing, 'st_order_id') !== idOf(order) || text(existing, 'st_task_type') !== type) {
          throw err('タスクの一意キーが重複しています。', 'ST_CONFLICT');
        }
        return { task: existing, created: false };
      }
      const created = savedRecord({ $id: { value: String(res.id) } }, data, res);
      const task = created || await getTask(res.id);
      return { task: await finishPending(task, !!created), created: true };
    }

    function closePatch(reason, status) {
      return {
        st_status: status || S.done,
        st_closed_at: now().toISOString(),
        st_closed_by: [],
        st_close_reason: reason,
        st_hold_type: '',
        st_hold_reason: ''
      };
    }

    function reopenStatus(task) {
      return Number(text(task, 'st_attempt_count') || 0) > 0 ? S.retry : S.open;
    }

    async function reconcileOrder(orderId, order, tasks, ctx, initial, deliveryMap, report) {
      let list = [...tasks];
      if (list.some((t) => text(t, 'st_pending_operation'))) {
        report.pending += 1;
        return;
      }
      const verifyOrder = async () => {
        const current = await getOrder(orderId);
        if ((current ? revOf(current) : '') !== (order ? revOf(order) : '')) {
          throw err('同期中に受注が更新されました。次回の同期で再確認します。', 'ST_CONFLICT');
        }
      };
      const auto = async (task, patch, action, result) => {
        await verifyOrder();
        const updated = await mutate(task, order, patch, { action, result }, null);
        list = list.map((t) => idOf(t) === idOf(task) ? updated : t);
        report.updated += 1;
        return updated;
      };

      if (!order || !E.isStore(order)) {
        for (const t of list.filter(E.isActive)) {
          const reason = !order ? 'App16の受注が見つかりません' : 'A550以外の受注に変更されました';
          if (text(t, 'st_hold_type') !== '異常' || text(t, 'st_sync_error') !== reason) {
            await auto(t, {
              st_status: S.hold, st_hold_type: '異常', st_hold_reason: reason,
              st_sync_status: '異常', st_sync_error: reason
            }, '同期異常', reason);
          }
        }
        return;
      }

      const terminal = E.terminalReason(order);
      if (terminal) {
        for (const t of list.filter(E.isActive)) {
          await auto(t, closePatch(terminal, terminal === '受注取消' ? S.cancel : S.done), '自動終了', terminal);
        }
        return;
      }

      // 旧顧客向けの訂正連絡も終了する。
      for (const c of list.filter((t) => text(t, 'st_task_type') === T.correction && E.isActive(t))) {
        const oldPcm = text(c, 'st_personal_customer_id');
        if (oldPcm !== text(order, 'personal_customer_id')) {
          await auto(c, closePatch('顧客変更', S.cancel), '自動終了', '顧客変更');
        }
      }

      const ready = E.isReady(order);
      const readyList = () => list.filter((t) => text(t, 'st_task_type') === T.ready)
        .sort((a, b) => Number(text(a, 'st_generation')) - Number(text(b, 'st_generation')));
      let latest = readyList().slice(-1)[0] || null;
      const deliveryId = deliveryMap.get(text(order, 'delivery_no')) || '';

      const createReady = async () => {
        await verifyOrder();
        const generation = latest ? Number(text(latest, 'st_generation') || 0) + 1 : 1;
        const res = await createTask(order, T.ready, generation, ctx, {
          st_origin: initial ? '初期移行・要確認' : '通常',
          st_delivery_id: deliveryId
        });
        list.push(res.task);
        latest = res.task;
        if (res.created) report.created += 1;
      };

      if (latest && E.isActive(latest)) {
        const oldPcm = text(latest, 'st_personal_customer_id');
        const newPcm = text(order, 'personal_customer_id');
        if (oldPcm && oldPcm !== newPcm) {
          await auto(latest, closePatch('顧客変更', S.cancel), '自動終了', '顧客変更');
          latest = readyList().slice(-1)[0];
        } else {
          const patch = {};
          if (!oldPcm && newPcm) patch.st_personal_customer_id = newPcm;
          if (text(latest, 'st_manage_no') !== text(order, 'manage_no')) patch.st_manage_no = text(order, 'manage_no');
          if (deliveryId && text(latest, 'st_delivery_id') !== deliveryId) patch.st_delivery_id = deliveryId;
          if (Object.keys(patch).length) {
            latest = await auto(latest, patch, '情報更新', '受注情報の更新');
          }
        }
      }

      if (ready) {
        for (const c of list.filter((t) => text(t, 'st_task_type') === T.correction && E.isActive(t))) {
          await auto(c, closePatch('再び引き渡し可能', S.cancel), '自動終了', '再び引き渡し可能');
        }
        if (!latest) {
          await createReady();
        } else if (E.isActive(latest)) {
          const hold = text(latest, 'st_hold_type');
          if (hold === '自動' || hold === '異常') {
            await auto(latest, {
              st_status: reopenStatus(latest), st_hold_type: '', st_hold_reason: '',
              st_sync_status: '正常', st_sync_error: ''
            }, '再開', '再び引き渡し可能');
          } else if (hold === '手動' && text(latest, 'st_due_date') <= E.today(now())) {
            await auto(latest, {
              st_status: reopenStatus(latest), st_hold_type: '', st_hold_reason: ''
            }, '再開', '再確認日');
          }
        } else {
          const reason = text(latest, 'st_close_reason');
          const customerChanged = text(latest, 'st_personal_customer_id')
            && text(latest, 'st_personal_customer_id') !== text(order, 'personal_customer_id');
          if (text(latest, 'st_condition_lost') === 'あり'
            || ['納品済', '受注取消', '顧客変更'].includes(reason)
            || customerChanged) {
            await createReady();
          }
        }
      } else if (latest) {
        if (E.isActive(latest)) {
          if (text(latest, 'st_hold_type') !== '自動') {
            await auto(latest, {
              st_status: S.hold, st_hold_type: '自動',
              st_hold_reason: '店舗で引き渡しできる状態ではありません',
              st_sync_status: '正常', st_sync_error: ''
            }, '自動保留', '引き渡し条件を喪失');
          }
        } else if (text(latest, 'st_status') === S.done
          && ['連絡完了', '初期移行：連絡済み確認'].includes(text(latest, 'st_close_reason'))
          && text(latest, 'st_condition_lost') !== 'あり') {
          latest = await auto(latest, { st_condition_lost: 'あり' }, '状態変化', '連絡後に引き渡し条件を喪失');
        }
        if (latest && E.isClosed(latest) && text(latest, 'st_condition_lost') === 'あり'
          && text(latest, 'st_personal_customer_id') === text(order, 'personal_customer_id')) {
          const key = `A550:correction:${text(latest, 'st_task_key')}`;
          if (!list.some((t) => text(t, 'st_task_key') === key)) {
            await verifyOrder();
            const res = await createTask(order, T.correction, Number(text(latest, 'st_generation')), ctx, {
              st_parent_task_key: text(latest, 'st_task_key'),
              st_personal_customer_id: text(latest, 'st_personal_customer_id')
            });
            list.push(res.task);
            if (res.created) report.created += 1;
          }
        }
      }
    }

    let syncPromise = null;
    let estimatesModule = null;

    function isStale(record) {
      const p = E.parseJson(val(record, 'st_pending_data'), null);
      const at = p && p.history ? Date.parse(p.history.st_performed_at) : NaN;
      return Number.isFinite(at) && at <= now().getTime() - 10 * 60 * 1000;
    }

    async function loadDeliveryMap(report) {
      const map = new Map();
      try {
        const rows = await fetchAll(A.delivery, 'customer_code = "A550"', ['$id', 'delivery_no']);
        for (const r of rows) if (text(r, 'delivery_no')) map.set(text(r, 'delivery_no'), idOf(r));
      } catch (e) {
        report.warnings.push('納品書の参照情報を取得できませんでした。' + messageOf(e));
      }
      return map;
    }

    // 異なる受注は最大3件まで同時に同期する。同じ受注内の処理順序は維持する。
    async function eachOrder(ids, fn) {
      const list = [...ids];
      let next = 0;
      let failure = null;
      const worker = async () => {
        while (!failure && next < list.length) {
          const id = list[next++];
          try { await fn(id); } catch (e) { failure = failure || e; }
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, list.length) }, worker));
      if (failure) throw failure;
    }

    async function runSync(ctx, initial) {
      const report = { created: 0, updated: 0, pending: 0, errors: [], warnings: [], at: '' };
      const estimatesEnabled = !!(estimatesModule && estimatesModule.enabled());
      report.initialEstimates = estimatesEnabled && (!!initial || text(ctx.rec, 'st_estimates_initialized') !== '完了');
      let estimatesForView = [];
      const supplied = !initial && ctx && ctx.syncInput ? ctx.syncInput : null;
      if (ctx) delete ctx.syncInput;
      const ordersPromise = supplied ? Promise.resolve(supplied.orders) : fetchView(A.order, 'customer_code = "A550"', ORDER_FIELDS);
      const [orders, tasks, prefetchedEstimates, deliveryMap] = await Promise.all([
        ordersPromise,
        supplied ? Promise.resolve(supplied.tasks) : fetchView(A.tasks, 'st_store_code = "A550"'),
        estimatesEnabled
          ? (supplied ? Promise.resolve(supplied.estimates) : fetchView(A.estimates, 'st_store_code = "A550"'))
          : Promise.resolve([]),
        ordersPromise.then((rows) => rows.some((o) => E.isReady(o) && text(o, 'delivery_no'))
          ? loadDeliveryMap(report) : new Map())
      ]);
      // 10分以上残っている保存未完了操作は、同じ操作内容で復旧する。
      for (let i = 0; i < tasks.length; i += 1) {
        const t = tasks[i];
        if (!text(t, 'st_pending_operation') || !isStale(t)) continue;
        try {
          tasks[i] = await finishPending(t);
          report.recovered = (report.recovered || 0) + 1;
        } catch (e) {
          report.errors.push({ orderId: text(t, 'st_order_id'), message: '保存未完了の復旧に失敗しました。' + messageOf(e) });
        }
      }
      const orderMap = new Map(orders.map((o) => [idOf(o), o]));
      const byOrder = new Map();
      for (const t of tasks) {
        const type = text(t, 'st_task_type');
        if (type !== T.ready && type !== T.correction) continue;
        const id = text(t, 'st_order_id');
        if (!byOrder.has(id)) byOrder.set(id, []);
        byOrder.get(id).push(t);
      }
      const ids = new Set([...byOrder.keys()]);
      for (const o of orders) if (E.isReady(o)) ids.add(idOf(o));

      await eachOrder(ids, async (id) => {
        try {
          const order = orderMap.get(id) || await getOrder(id);
          await reconcileOrder(id, order, byOrder.get(id) || [], ctx, initial, deliveryMap, report);
        } catch (e) {
          report.errors.push({ orderId: id, message: messageOf(e) });
        }
      });
      if (estimatesModule && estimatesModule.enabled()) {
        const estimates = prefetchedEstimates;
        estimatesForView = estimates;
        const byEstimate = new Map();
        for (let i = 0; i < estimates.length; i += 1) {
          const e = estimates[i];
          const pendingData = E.parseJson(val(e, 'st_pending_data'), null);
          const awaitingAdmin = !!(pendingData && pendingData.review && pendingData.review.required);
          // 管理者の確認待ちは自動復旧しない。
          if (!awaitingAdmin && text(e, 'st_pending_operation') && isStale(e)) {
            try {
              estimates[i] = await estimatesModule.finishEstimate(e);
              report.recovered = (report.recovered || 0) + 1;
            } catch (ex) {
              report.errors.push({ orderId: text(e, 'st_order_id'), message: '見積りの保存未完了の復旧に失敗しました。' + messageOf(ex) });
            }
            // 復旧によって受注の単価が変わるため、同期開始時の受注を使わない。
            const p = E.parseJson(val(e, 'st_pending_data'), null);
            if (p && p.kind === 'price') {
              try {
                const current = await getOrder(text(e, 'st_order_id'));
                if (current && E.isStore(current)) {
                  const index = orders.findIndex((o) => idOf(o) === idOf(current));
                  if (index >= 0) orders[index] = current; else orders.push(current);
                  orderMap.set(idOf(current), current);
                } else {
                  orderMap.delete(text(e, 'st_order_id'));
                }
              } catch (ex) {
                report.errors.push({ orderId: text(e, 'st_order_id'), message: messageOf(ex) });
              }
            }
          }
        }
        for (const e of estimates) {
          const id = text(e, 'st_order_id');
          if (!byEstimate.has(id)) byEstimate.set(id, []);
          byEstimate.get(id).push(e);
        }
        const estimateIds = new Set(byEstimate.keys());
        // 取得済みのタスクを使い、見積りごとの追加取得を避ける。
        Object.defineProperty(report, 'estimateTaskCache', { value: new Map(), enumerable: false });
        for (const id of estimateIds) report.estimateTaskCache.set(String(id), []);
        for (const t of tasks) {
          if (!E.isEstimateType(text(t, 'st_task_type'))) continue;
          const id = text(t, 'st_order_id');
          if (!report.estimateTaskCache.has(id)) report.estimateTaskCache.set(id, []);
          report.estimateTaskCache.get(id).push(t);
        }
        if (C.FEATURES.estimateAutoDetect) {
          for (const o of orders) {
            const s = E.estimateSignals(o);
            if (s.explicit.length || s.price) {
              estimateIds.add(idOf(o));
              if (!report.estimateTaskCache.has(idOf(o))) report.estimateTaskCache.set(idOf(o), []);
            }
          }
        }
        await eachOrder(estimateIds, async (id) => {
          try {
            const order = orderMap.get(id) || await getOrder(id);
            await estimatesModule.reconcile(id, order, ctx, report, byEstimate.get(id) || []);
          } catch (e) {
            report.errors.push({ orderId: id, message: messageOf(e) });
          }
        });
      }
      if (!initial && report.initialEstimates && !report.errors.length && !report.pending && ctx.role === 'admin') {
        try {
          const patch = { st_estimates_initialized: '完了' };
          const saved = await update(A.settings, ctx.rec, patch);
          if (saved && saved.revision != null) {
            ctx.rec = Object.assign({}, ctx.rec, pack(patch), { $revision: { value: String(saved.revision) } });
          } else ctx.settingsRefreshNeeded = true;
        } catch (e) {
          ctx.settingsRefreshNeeded = true;
          report.warnings.push('見積りの初期移行状態を保存できませんでした。' + messageOf(e));
        }
      }
      report.at = now().toISOString();
      if (!report.created && !report.updated && !report.recovered && !report.errors.length) {
        Object.defineProperty(report, 'viewSnapshot', {
          value: { orders, tasks, estimates: estimatesForView }, enumerable: false, configurable: true
        });
      }
      return report;
    }

    async function saveSyncStatus(report, ctx) {
      // スタッフに設定アプリの編集権限を与えずに同期できるようにする。
      if (ctx && ctx.role !== 'admin') return;
      try {
        let s = ctx && ctx.rec ? ctx : await loadSettings();
        const patch = {
          st_last_sync_error: report.errors.length
            ? `${report.errors.length}件の同期エラー：` + report.errors.slice(0, 5).map((e) => `受注${e.orderId} ${e.message}`).join(' / ')
            : ''
        };
        if (!report.errors.length && !report.pending) patch.st_last_sync_at = report.at;
        const last = Date.parse(text(s.rec, 'st_last_sync_at'));
        const unchanged = text(s.rec, 'st_last_sync_error') === patch.st_last_sync_error;
        if (unchanged && Number.isFinite(last) && now().getTime() - last < 10 * 60 * 1000
          && !report.created && !report.updated) return;
        try {
          const saved = await update(A.settings, s.rec, patch);
          if (ctx && saved && saved.revision != null) {
            const rec = Object.assign({}, s.rec, pack(patch), { $revision: { value: String(saved.revision) } });
            ctx.rec = rec;
          } else if (ctx) {
            ctx.settingsRefreshNeeded = true;
          }
        } catch (e) {
          if (!ctx || !e || e.code !== 'ST_CONFLICT') throw e;
          s = await loadSettings();
          await update(A.settings, s.rec, patch);
          ctx.settingsRefreshNeeded = true;
        }
      } catch (e) {
        if (ctx) ctx.settingsRefreshNeeded = true;
        report.warnings.push('同期日時を保存できませんでした。' + messageOf(e));
      }
    }

    function sync(options) {
      if (syncPromise) return syncPromise;
      syncPromise = (async () => {
        const input = options && options.input;
        const ctx = input && input.ctx && String(input.ctx.user.code || '') === String((getUser() || {}).code || '')
          ? Object.assign({}, input.ctx) : await context();
        if (!ctx.role) throw err('お客様対応を利用する権限がありません。', 'ST_FORBIDDEN');
        if (!ctx.settings.enabled) throw err('お客様対応機能は設定により停止しています。', 'ST_DISABLED');
        if (ctx.initialized !== '完了') {
          const skipped = { created: 0, updated: 0, pending: 0, errors: [], warnings: [], skipped: true, at: '' };
          Object.defineProperty(skipped, 'viewContext', { value: ctx });
          return skipped;
        }
        if (input && input.orders && input.tasks && input.estimates) {
          // 表示用の配列とは分け、同期中の復旧処理が表示内容を直接変更しないようにする。
          ctx.syncInput = {
            orders: [...input.orders], tasks: [...input.tasks], estimates: [...input.estimates]
          };
        }
        const report = await runSync(ctx, false);
        await saveSyncStatus(report, ctx);
        Object.defineProperty(report, 'viewContext', { value: ctx });
        return report;
      })().finally(() => { syncPromise = null; });
      return syncPromise;
    }

    async function previewInitial() {
      const ctx = await context();
      if (ctx.role !== 'admin') throw err('初期移行は管理者のみ実行できます。', 'ST_FORBIDDEN');
      const orders = await fetchAll(A.order, 'customer_code = "A550"', ORDER_FIELDS);
      const tasks = await fetchAll(A.tasks, 'st_store_code = "A550"');
      const existing = new Set(tasks.map((t) => text(t, 'st_order_id')));
      const ready = orders.filter(E.isReady);
      let estimateOrders = [];
      let priceOrders = [];
      if (estimatesModule && estimatesModule.enabled() && C.FEATURES.estimateAutoDetect) {
        const estimates = await fetchAll(A.estimates, 'st_store_code = "A550"', ['$id', 'st_order_id']);
        const known = new Set(estimates.map((e) => text(e, 'st_order_id')));
        for (const o of orders) {
          if (known.has(idOf(o))) continue;
          const signals = E.estimateSignals(o);
          if (signals.explicit.length) estimateOrders.push(idOf(o));
          else if (signals.price) priceOrders.push(idOf(o));
        }
      }
      return {
        initialized: ctx.initialized,
        total: orders.length,
        ready: ready.length,
        create: ready.filter((o) => !existing.has(idOf(o))).length,
        estimates: estimateOrders.length,
        priceChecks: priceOrders.length,
        estimateOrderIds: [...estimateOrders.map((id) => 'estimate:' + id), ...priceOrders.map((id) => 'price:' + id)],
        delivered: orders.filter((o) => text(o, 'delivery_status') === '納品済').length,
        cancelled: orders.filter((o) => text(o, 'aggregation_status') === '取消').length,
        orderIds: ready.map(idOf)
      };
    }

    async function executeInitial(expectedOrderIds, expectedEstimateIds) {
      const ctx = await context();
      if (ctx.role !== 'admin') throw err('初期移行は管理者のみ実行できます。', 'ST_FORBIDDEN');
      if (ctx.initialized === '完了') throw err('初期移行は完了しています。');
      const preview = await previewInitial();
      const a = [...preview.orderIds].sort().join(',');
      const b = [...(expectedOrderIds || [])].map(String).sort().join(',');
      if (a !== b) throw err('事前確認後に対象が変わりました。もう一度事前確認してください。', 'ST_CONFLICT');
      if (expectedEstimateIds !== undefined
        && [...preview.estimateOrderIds].sort().join(',') !== [...(expectedEstimateIds || [])].map(String).sort().join(',')) {
        throw err('事前確認後に見積り・価格確認の対象が変わりました。もう一度事前確認してください。', 'ST_CONFLICT');
      }
      if (ctx.initialized !== '実施中') {
        await update(A.settings, ctx.rec, { st_initialized: '実施中', st_start_at: now().toISOString() });
      }
      const report = await runSync(ctx, true);
      if (!report.errors.length && !report.pending) {
        const s = await loadSettings();
        const patch = { st_initialized: '完了' };
        if (report.initialEstimates) patch.st_estimates_initialized = '完了';
        await update(A.settings, s.rec, patch);
      }
      await saveSyncStatus(report);
      return report;
    }

    async function loadCustomers(ids) {
      const unique = [...new Set(ids.filter(Boolean))];
      const map = new Map();
      const chunks = [];
      for (let i = 0; i < unique.length; i += 50) chunks.push(unique.slice(i, i + 50));
      const results = new Array(chunks.length);
      await eachOrder(chunks.map((_, i) => i), async (i) => {
        results[i] = await fetchAll(A.customer, `personal_customer_id in (${chunks[i].map(q).join(',')})`,
          ['$id', 'personal_customer_id', 'customer_name', 'phone', 'mobile_phone', 'line_permission']);
      });
      for (const rows of results) for (const r of rows) map.set(text(r, 'personal_customer_id'), r);
      return map;
    }

    async function load(syncResult) {
      const previous = syncResult && syncResult.viewContext;
      const reuse = previous && !previous.settingsRefreshNeeded
        && String(previous.user.code || '') === String((getUser() || {}).code || '');
      const estimatesEnabled = !!(estimatesModule && estimatesModule.enabled());
      const cached = syncResult && syncResult.viewSnapshot;
      const contextPromise = reuse ? Promise.resolve(previous) : context(false);
      // 顧客情報を一覧データの取得と並行して読み込む。
      let customerPrefetch = null;
      const prefetchCustomers = (ids) => {
        if (customerPrefetch) return;
        const unique = [...new Set(ids.filter(Boolean))];
        if (!unique.length) return;
        const selected = unique.slice(0, 50);
        const promise = loadCustomers(selected);
        promise.catch(() => {});
        customerPrefetch = { ids: new Set(selected), promise };
      };
      let dataPromise;
      if (cached) {
        dataPromise = Promise.resolve([cached.tasks, cached.orders, cached.estimates]);
      } else {
        // 最初に届いたページの顧客情報を先に取得し、残りのページの取得と重ねる。
        const tasksPromise = fetchView(A.tasks, 'st_store_code = "A550"', null,
          (rows) => prefetchCustomers(rows.map((t) => text(t, 'st_personal_customer_id'))));
        const ordersPromise = fetchView(A.order, 'customer_code = "A550"', ORDER_FIELDS,
          (rows) => prefetchCustomers(rows.filter((o) => !E.terminalReason(o)).map((o) => text(o, 'personal_customer_id'))));
        const estimatesPromise = estimatesEnabled ? fetchView(A.estimates, 'st_store_code = "A550"') : Promise.resolve([]);
        dataPromise = Promise.all([tasksPromise, ordersPromise, estimatesPromise]);
      }
      // 権限のない利用者には、取得したデータを返さない。
      const [ctx, [tasks, orders, estimates]] = await Promise.all([
        contextPromise,
        dataPromise
      ]).catch(async (e) => {
        // 権限エラーを優先して表示する。
        await contextPromise;
        throw e;
      });
      const orderMap = new Map(orders.map((o) => [idOf(o), o]));
      const ids = tasks.map((t) => text(t, 'st_personal_customer_id'));
      for (const o of orders) if (!E.terminalReason(o)) ids.push(text(o, 'personal_customer_id'));
      let customers = new Map();
      let customerError = '';
      try {
        if (customerPrefetch) {
          const prefetched = await customerPrefetch.promise;
          const wanted = new Set(ids.filter(Boolean));
          for (const [k, v] of prefetched) if (wanted.has(k)) customers.set(k, v);
          const missing = ids.filter((id) => id && !customerPrefetch.ids.has(id));
          if (missing.length) {
            for (const [k, v] of await loadCustomers(missing)) customers.set(k, v);
          }
        } else customers = await loadCustomers(ids);
      }
      catch (e) { customerError = '顧客情報を取得できませんでした。' + messageOf(e); }
      const view = {
        ctx, tasks: tasks.filter((t) => [T.ready, T.correction].includes(text(t, 'st_task_type'))
          || (estimatesEnabled && E.isEstimateType(text(t, 'st_task_type')))),
        orders, orderMap, customers, customerError, estimates
      };
      Object.defineProperty(view, 'syncInput', {
        value: { ctx, orders, tasks, estimates }, enumerable: false, configurable: true
      });
      return view;
    }

    // 同期結果から表示を作る。顧客情報が変わっていなければ、取得済みの顧客情報を使う。
    async function loadAfterSync(syncResult, previousView, options) {
      if (!previousView || previousView.customerError || !syncResult) return load(syncResult);
      const previous = syncResult.viewContext;
      if (!previous || previous.settingsRefreshNeeded
        || String(previous.user.code || '') !== String((getUser() || {}).code || '')) return load(syncResult);
      const estimatesEnabled = !!(estimatesModule && estimatesModule.enabled());
      const cached = syncResult.viewSnapshot;
      const [tasks, orders, estimates] = cached
        ? [cached.tasks, cached.orders, cached.estimates]
        : await Promise.all([
          fetchView(A.tasks, 'st_store_code = "A550"'),
          fetchView(A.order, 'customer_code = "A550"', ORDER_FIELDS),
          estimatesEnabled ? fetchView(A.estimates, 'st_store_code = "A550"') : Promise.resolve([])
        ]);
      const ids = [...new Set([
        ...tasks.map((t) => text(t, 'st_personal_customer_id')),
        ...orders.filter((o) => !E.terminalReason(o)).map((o) => text(o, 'personal_customer_id'))
      ].filter(Boolean))];
      const refreshCustomers = !!(options && options.refreshCustomers);
      const missing = refreshCustomers ? ids : ids.filter((id) => !previousView.customers.has(id));
      let customers = refreshCustomers ? new Map() : new Map(previousView.customers);
      let customerError = '';
      if (missing.length) {
        try {
          const added = await loadCustomers(missing);
          for (const [k, v] of added) customers.set(k, v);
        } catch (e) { customerError = '顧客情報を取得できませんでした。' + messageOf(e); }
      }
      return {
        ctx: previous,
        tasks: tasks.filter((t) => [T.ready, T.correction].includes(text(t, 'st_task_type'))
          || (estimatesEnabled && E.isEstimateType(text(t, 'st_task_type')))),
        orders, orderMap: new Map(orders.map((o) => [idOf(o), o])),
        customers, customerError, estimates
      };
    }

    // 保存した商品だけを読み直し、他の商品の一覧を再取得しない。
    async function loadOrderView(previousView, orderId) {
      if (!previousView || !orderId) return load();
      const id = numericId(orderId);
      const estimatesEnabled = !!(estimatesModule && estimatesModule.enabled());
      const [order, tasks, estimates] = await Promise.all([
        getOrder(id),
        fetchAll(A.tasks, `st_order_id = ${q(id)}`),
        estimatesEnabled ? fetchAll(A.estimates, `st_order_id = ${q(id)}`) : Promise.resolve([])
      ]);
      const byId = (a, b) => Number(idOf(a)) - Number(idOf(b));
      const visible = (t) => [T.ready, T.correction].includes(text(t, 'st_task_type'))
        || (estimatesEnabled && E.isEstimateType(text(t, 'st_task_type')));
      const orders = previousView.orders.filter((o) => idOf(o) !== id);
      if (order && E.isStore(order)) orders.push(order);
      orders.sort(byId);
      const mergedTasks = previousView.tasks.filter((t) => text(t, 'st_order_id') !== id)
        .concat(tasks.filter((t) => text(t, 'st_store_code') === 'A550' && visible(t))).sort(byId);
      const mergedEstimates = (previousView.estimates || []).filter((e) => text(e, 'st_order_id') !== id)
        .concat(estimates.filter((e) => text(e, 'st_store_code') === 'A550')).sort(byId);
      const customers = new Map(previousView.customers);
      const customerIds = [...new Set([
        ...tasks.map((t) => text(t, 'st_personal_customer_id')),
        order ? text(order, 'personal_customer_id') : ''
      ].filter(Boolean))].filter((c) => !customers.has(c));
      let customerError = previousView.customerError || '';
      if (customerIds.length) {
        try {
          for (const [k, v] of await loadCustomers(customerIds)) customers.set(k, v);
        } catch (e) { customerError = '顧客情報を取得できませんでした。' + messageOf(e); }
      }
      return Object.assign({}, previousView, {
        orders, orderMap: new Map(orders.map((o) => [idOf(o), o])),
        tasks: mergedTasks, estimates: mergedEstimates, customers, customerError
      });
    }

    async function freshTask(taskId, expectedRevision) {
      const task = await getTask(taskId);
      if (!task) throw err('タスクが見つかりません。');
      if (text(task, 'st_store_code') !== 'A550') throw err('A550のタスクではありません。');
      const estimateTask = estimatesModule && estimatesModule.enabled() && E.isEstimateType(text(task, 'st_task_type'));
      if (![T.ready, T.correction].includes(text(task, 'st_task_type')) && !estimateTask) throw err('この種別のタスクは現在利用できません。');
      if (expectedRevision != null && revOf(task) !== String(expectedRevision)) {
        throw err('別の操作で更新されました。最新の内容を確認してください。', 'ST_CONFLICT');
      }
      if (text(task, 'st_pending_operation')) throw err('このタスクは保存未完了です。「再試行」で保存を完了してください。', 'ST_PENDING');
      return task;
    }

    async function checkedOrder(task) {
      const order = await getOrder(text(task, 'st_order_id'));
      return validateOrder(task, order);
    }

    function validateOrder(task, order) {
      if (!order || !E.isStore(order)) throw err('対象のA550受注を確認できません。');
      const terminal = E.terminalReason(order);
      if (terminal) throw err(`対象商品は${terminal}です。最新の内容を確認してください。`, 'ST_CONFLICT');
      if (text(task, 'st_personal_customer_id') !== text(order, 'personal_customer_id')) {
        throw err('対象商品の顧客情報が変わりました。最新の内容を確認してください。', 'ST_CONFLICT');
      }
      if (text(task, 'st_task_type') === T.ready) {
        if (!E.isReady(order)) throw err('対象商品は現在、店舗で引き渡しできる状態ではありません。', 'ST_CONFLICT');
        if (text(task, 'st_personal_customer_id') !== text(order, 'personal_customer_id')) {
          throw err('対象商品の顧客情報が変わりました。最新の内容を確認してください。', 'ST_CONFLICT');
        }
      }
      return order;
    }

    function contactPatch(base, resultKey, ctx) {
      const result = E.RESULTS[resultKey];
      if (!result) throw err('連絡結果が不正です。');
      const day = E.today(now());
      const at = now().toISOString();
      const count = Number(base.st_attempt_count || 0) + 1;
      const patch = {
        st_assignee: users(ctx.user),
        st_last_result: result.label,
        st_last_attempt_at: at,
        st_attempt_count: String(count),
        st_hold_type: '',
        st_hold_reason: ''
      };
      if (result.success) {
        Object.assign(patch, {
          st_status: S.done,
          st_closed_at: at,
          st_closed_by: users(ctx.user),
          st_close_reason: '連絡完了'
        });
      } else {
        const n = count === 1 ? ctx.settings.firstRetryDays : ctx.settings.repeatRetryDays;
        Object.assign(patch, {
          st_status: S.retry,
          st_due_date: E.addDue(day, n, ctx.settings),
          st_closed_at: '',
          st_closed_by: [],
          st_close_reason: ''
        });
      }
      return patch;
    }

    // 画面に表示していた受注IDは、並行して最新データを取得するためだけに使う。
    // 保存前の判定には、必ずkintoneから取得し直したデータを使う。
    async function recordContact(taskId, expectedRevision, resultKey, operationId, hint) {
      const contextPromise = context();
      const taskPromise = freshTask(taskId, expectedRevision);
      const hintedOrder = hint && hint.orderId ? String(hint.orderId) : '';
      const orderPromise = hintedOrder ? getOrder(hintedOrder) : null;
      const estimatePromise = hint && hint.estimateKey && estimatesModule && estimatesModule.enabled()
        ? estimatesModule.prefetchEstimate(String(hint.estimateKey), hintedOrder) : null;
      for (const p of [contextPromise, taskPromise, orderPromise, estimatePromise]) if (p) p.catch(() => {});
      const ctx = await contextPromise;
      const task = await taskPromise;
      if (E.isEstimateType(text(task, 'st_task_type'))) {
        return estimatesModule.recordContact(taskId, expectedRevision, resultKey, operationId, {
          ctx, task,
          prefetched: estimatePromise && String(hint.estimateKey) === text(task, 'st_estimate_key')
            && hintedOrder === text(task, 'st_order_id') ? await estimatePromise : null
        });
      }
      if (E.isClosed(task)) throw err('このタスクは終了しています。', 'ST_CONFLICT');
      if (text(task, 'st_origin') === '初期移行・要確認') throw err('初期移行の連絡状況を先に確認してください。');
      if (['自動', '異常'].includes(text(task, 'st_hold_type'))) throw err('このタスクは保留中です。');
      const order = orderPromise && hintedOrder === text(task, 'st_order_id')
        ? validateOrder(task, await orderPromise) : await checkedOrder(task);
      const patch = contactPatch(stateOf(task), resultKey, ctx);
      const r = E.RESULTS[resultKey];
      return mutate(task, order, patch, { action: '連絡', method: r.method, result: r.label }, ctx.user, operationId);
    }

    async function recordBulk(items, resultKey) {
      const ctx = await context();
      if (!Array.isArray(items) || items.length === 0) throw err('対象商品が選択されていません。');
      const tasks = [];
      for (const item of items) tasks.push(await freshTask(item.id, item.revision));
      const pcm = text(tasks[0], 'st_personal_customer_id');
      const type = text(tasks[0], 'st_task_type');
      if (!pcm || tasks.some((t) => text(t, 'st_personal_customer_id') !== pcm || text(t, 'st_task_type') !== type)) {
        throw err('同じ顧客・同じ種別のタスクだけをまとめて登録できます。');
      }
      if (new Set(tasks.map(idOf)).size !== tasks.length) throw err('対象商品が重複しています。');
      const operationId = uid();
      const results = [];
      for (const item of items) {
        try {
          // 権限と状態は各商品の保存時にも再確認する。
          const task = await recordContact(item.id, item.revision, resultKey, operationId);
          results.push({ id: String(item.id), ok: true, task });
        } catch (e) {
          results.push({ id: String(item.id), ok: false, error: messageOf(e) });
        }
      }
      return { operationId, results, user: ctx.user.code };
    }

    async function decideInitial(taskId, expectedRevision, decision) {
      const ctx = await context();
      const task = await freshTask(taskId, expectedRevision);
      if (E.isClosed(task) || text(task, 'st_origin') !== '初期移行・要確認') throw err('初期移行の確認対象ではありません。');
      if (E.isEstimateType(text(task, 'st_task_type'))) {
        throw err('見積り・価格確認の過去の対応状況を確認してください。');
      }
      const order = await checkedOrder(task);
      let patch;
      if (decision === 'contacted') {
        patch = Object.assign(closePatch('初期移行：連絡済み確認'), {
          st_closed_by: users(ctx.user), st_assignee: users(ctx.user),
          st_origin: '初期移行・確認済み', st_last_result: '導入前に連絡済み'
        });
      } else if (decision === 'needed') {
        patch = {
          st_origin: '通常', st_status: S.open, st_due_date: E.today(now()),
          st_assignee: users(ctx.user)
        };
      } else throw err('確認結果が不正です。');
      return mutate(task, order, patch, {
        action: '初期移行確認',
        result: decision === 'contacted' ? '導入前に連絡済み' : '連絡が必要'
      }, ctx.user);
    }

    async function reschedule(taskId, expectedRevision, date, hold) {
      const ctx = await context();
      if (!E.isDate(date)) throw err('正しい日付を指定してください。');
      if (date < E.today(now())) throw err('今日以降の日付を指定してください。');
      const task = await freshTask(taskId, expectedRevision);
      if (E.isClosed(task)) throw err('このタスクは終了しています。');
      if (['自動', '異常'].includes(text(task, 'st_hold_type'))) throw err('このタスクは保留中です。');
      const order = await checkedOrder(task);
      const patch = { st_due_date: date, st_assignee: users(ctx.user) };
      if (hold) Object.assign(patch, { st_status: S.hold, st_hold_type: '手動', st_hold_reason: 'スタッフによる保留' });
      return mutate(task, order, patch, { action: hold ? '保留' : '期限変更', result: date }, ctx.user);
    }

    async function history(taskKey) {
      await context(false);
      const rows = await fetchAll(A.history, taskKey ? `st_task_key = ${q(taskKey)}` : '');
      return rows.sort((a, b) => Number(idOf(b)) - Number(idOf(a)));
    }

    async function correct(taskId, expectedRevision, historyKey, replacement) {
      const ctx = await context();
      const task = await freshTask(taskId, expectedRevision);
      const h = await findOne(A.history, 'st_history_key', historyKey);
      if (!h || text(h, 'st_task_key') !== text(task, 'st_task_key')) throw err('訂正対象の履歴が見つかりません。');
      if (text(task, 'st_last_operation') !== historyKey) {
        throw err('この記録の後に別の更新があります。最新の記録のみ訂正できます。', 'ST_CONFLICT');
      }
      if (!['連絡', '初期移行確認', '保留', '期限変更', '訂正'].includes(text(h, 'st_action'))) {
        throw err('この記録は取り消せません。');
      }
      if (ctx.role !== 'admin' && userCode(h, 'st_operator') !== String(ctx.user.code || '')) {
        throw err('他のスタッフの記録は管理者のみ訂正できます。', 'ST_FORBIDDEN');
      }
      let original = h;
      const seen = new Set();
      while (text(original, 'st_action') === '訂正' && text(original, 'st_corrects_key')) {
        const key = text(original, 'st_corrects_key');
        if (seen.has(key)) throw err('訂正履歴が循環しています。');
        seen.add(key);
        const previous = await findOne(A.history, 'st_history_key', key);
        if (!previous || text(previous, 'st_task_key') !== text(task, 'st_task_key')) throw err('元の履歴が見つかりません。');
        original = previous;
      }
      const before = E.parseJson(val(original, 'st_before'), null);
      if (!before) throw err('訂正前の状態を読み取れません。');
      const order = await checkedOrder(task);
      if (E.isEstimateType(text(task, 'st_task_type')) && text(h, 'st_action') === '初期移行確認') {
        throw err('見積りの履歴から初期移行の確認を取り消してください。', 'ST_CONFLICT');
      }
      if (E.isEstimateType(text(task, 'st_task_type'))) {
        const checked = await estimatesModule.checkTask(task);
        const est = checked.est;
        if ([T.estimateContact, T.estimateAnswer].includes(text(task, 'st_task_type'))
          && text(est, 'st_status') !== '確定') {
          throw err('見積りの状態が変わっているため、この連絡は訂正できません。', 'ST_CONFLICT');
        }
        if (text(task, 'st_task_type') === T.estimateContact) {
          const answer = (checked.tasks || []).find((t) => text(t, 'st_estimate_key') === text(est, 'st_estimate_key')
            && text(t, 'st_task_type') === T.estimateAnswer);
          if (answer && (Number(text(answer, 'st_attempt_count')) > 0 || text(answer, 'st_pending_operation'))) {
            throw err('回答確認の記録があるため、この連絡は訂正できません。', 'ST_CONFLICT');
          }
        }
      }
      let patch = {};
      for (const k of MUTABLE) if (Object.prototype.hasOwnProperty.call(before, k)) patch[k] = before[k];
      let result = '取り消し';
      let method = '';
      if (replacement) {
        if (!['連絡', '訂正'].includes(text(h, 'st_action'))) throw err('連絡記録のみ別の連絡結果に訂正できます。');
        patch = Object.assign(patch, contactPatch(before, replacement, ctx));
        result = '訂正：' + E.RESULTS[replacement].label;
        method = E.RESULTS[replacement].method;
      }
      if (replacement && text(task, 'st_task_type') === T.estimateAnswer && E.RESULTS[replacement].success) {
        Object.assign(patch, {
          st_status: S.answer,
          st_due_date: E.addDays(E.today(now()), ctx.settings.estimateAnswerDays),
          st_closed_at: '', st_closed_by: [], st_close_reason: ''
        });
      }
      const saved = await mutate(task, order, patch, {
        action: replacement ? '訂正' : '取り消し',
        method, result, corrects: historyKey,
        note: '誤登録の訂正'
      }, ctx.user);
      if (E.isEstimateType(text(task, 'st_task_type'))) {
        await estimatesModule.refreshOrder(text(task, 'st_order_id'), ctx);
      }
      return saved;
    }

    async function addNote(taskId, note) {
      const ctx = await context();
      const content = E.str(note);
      if (!content) throw err('備考を入力してください。');
      if (content.length > 2000) throw err('備考は2000文字以内で入力してください。');
      const task = await getTask(taskId);
      if (!task) throw err('タスクが見つかりません。');
      const order = await getOrder(text(task, 'st_order_id'));
      const h = historyData(task, order, { action: '備考', note: content }, {}, {}, uid(), ctx.user);
      await createUnique(A.history, 'st_history_key', h);
      return h;
    }

    async function recover(taskId) {
      await context();
      const task = await getTask(taskId);
      if (!task) throw err('タスクが見つかりません。');
      if (!text(task, 'st_pending_operation')) return task;
      const saved = await finishPending(task);
      if (estimatesModule && estimatesModule.enabled() && E.isEstimateType(text(task, 'st_task_type'))) {
        await estimatesModule.refreshOrder(text(task, 'st_order_id'), await context());
      }
      return saved;
    }

    async function saveSettings(input, expectedRevision, baseSettings) {
      const ctx = await context(false);
      if (ctx.role !== 'admin') throw err('設定は管理者のみ変更できます。', 'ST_FORBIDDEN');
      if (revOf(ctx.rec) !== String(expectedRevision)) {
        const onlySyncChanged = baseSettings
          && JSON.stringify(ctx.settings) === JSON.stringify(E.validateSettings(baseSettings));
        if (!onlySyncChanged) throw err('設定が別の操作で更新されました。再読込してください。', 'ST_CONFLICT');
      }
      const next = E.validateSettings(input);
      if (!next.admins.includes(String(ctx.user.code || ''))) {
        throw err('自分自身を管理者から外すことはできません。');
      }
      const op = uid();
      const h = {
        st_history_key: op + ':settings',
        st_operation_id: op,
        st_task_key: 'settings:A550',
        st_order_id: '',
        st_manage_no: '',
        st_personal_customer_id: '',
        st_snapshot: '',
        st_action: '設定変更',
        st_method: '',
        st_result: '設定変更',
        st_performed_at: now().toISOString(),
        st_operator: users(ctx.user),
        st_attempt_no: '0',
        st_before: JSON.stringify(ctx.settings),
        st_after: JSON.stringify(next),
        st_next_due: '',
        st_note: '',
        st_corrects_key: ''
      };
      // 変更要求を先に記録する。設定保存に失敗した場合も要求履歴は残る。
      await createUnique(A.history, 'st_history_key', h);
      try {
        await update(A.settings, ctx.rec, { st_settings_json: JSON.stringify(next) });
      } catch (e) {
        throw err('設定を保存できませんでした。' + messageOf(e), e.code || 'ST_SAVE_FAILED');
      }
      return loadSettings();
    }

    let EstimateApi = root.AYANAS_StoreTasksEstimates;
    if (!EstimateApi && typeof require === 'function') {
      try { EstimateApi = require('./store_tasks_estimates'); } catch (e) { throw e; }
    }
    if (EstimateApi) {
      estimatesModule = EstimateApi.create({
        C, E, A, S, T, text, val, idOf, revOf, q, uid, pack, users, err, messageOf,
        request, fetchAll, findOne, createUnique, update, context, getOrder, getTask,
        mutate, createTask, closePatch, now, userCode, freshTask, contactPatch,
        stateOf, writeOrderPrice, ORDER_FIELDS, savedRecord, updateSaved,
        atomic, bulkWrite, putItem, postItem, atomicResult, flushCollector, shortHistoryKey
      });
    } else if (C.FEATURES && C.FEATURES.estimates) {
      throw err('見積り機能のJavaScriptが読み込まれていません。', 'ST_CONFIG');
    }

    async function recoverStalePending() {
      const ctx = await context();
      const cutoff = now().getTime() - 10 * 60 * 1000;
      const result = { recovered: 0, errors: [] };
      const tasks = await fetchAll(A.tasks, 'st_store_code = "A550" and st_pending_operation != ""');
      for (const t of tasks) {
        const p = E.parseJson(val(t, 'st_pending_data'), null);
        const at = p && p.history ? Date.parse(p.history.st_performed_at) : NaN;
        if (!Number.isFinite(at) || at > cutoff) continue;
        try {
          await recover(idOf(t));
          result.recovered += 1;
        } catch (e) {
          result.errors.push({ orderId: text(t, 'st_order_id'), message: messageOf(e) });
        }
      }
      if (estimatesModule && estimatesModule.enabled()) {
        const estimates = await fetchAll(A.estimates, 'st_store_code = "A550" and st_pending_operation != ""');
        for (const e of estimates) {
          const p = E.parseJson(val(e, 'st_pending_data'), null);
          const at = p && p.history ? Date.parse(p.history.st_performed_at) : NaN;
          if (!Number.isFinite(at) || at > cutoff) continue;
          try {
            await estimatesModule.recoverEstimate(text(e, 'st_estimate_key'));
            result.recovered += 1;
          } catch (ex) {
            result.errors.push({ orderId: text(e, 'st_order_id'), message: messageOf(ex) });
          }
        }
      }
      return result;
    }

    const publicEstimates = {};
    if (estimatesModule) {
      for (const k of ['addEstimate', 'confirmEstimate', 'dismissEstimate', 'answerEstimate',
        'resolveReturn', 'undoEstimate', 'previewPrice', 'updatePrices', 'recoverEstimate',
        'cancelPriceUpdate', 'searchOrders', 'previewPriceRecovery',
        'initialEstimateInfo', 'decideInitialEstimate']) {
        publicEstimates[k] = estimatesModule[k];
      }
    }

    return {
      ...publicEstimates,
      checkEnvironment, loadSettings, context, sync, previewInitial, executeInitial,
      load, loadAfterSync, loadOrderView, recordContact, recordBulk, decideInitial, reschedule, history, correct,
      addNote, recover, recoverStalePending, saveSettings, getTask, uid, userCode
    };
  }

  const api = { createService };
  root.AYANAS_StoreTasksApi = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
