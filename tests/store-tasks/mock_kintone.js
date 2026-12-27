(function (root) {
  'use strict';
  // ローカル検証専用。架空データのみを使用する。
  const clone = (v) => JSON.parse(JSON.stringify(v));

  function createMock(options) {
    const opts = options || {};
    const schema = opts.schema;
    const apps = opts.apps || { order: 16, delivery: 19, customer: 96, invoice: 35, payment: 97, corporatePayment: 21, tasks: 101, history: 102, estimates: 103, settings: 104 };
    let db = opts.db || {};
    let nextId = {};
    for (const id of Object.values(apps)) {
      if (!db[id]) db[id] = [];
      nextId[id] = db[id].reduce((m, r) => Math.max(m, Number(r.$id.value)), 0) + 1;
    }
    const calls = [];
    const faults = [];
    const kindOf = (id) => Object.keys(apps).find((k) => Number(apps[k]) === Number(id));

    function fail(message, code, status) {
      const e = new Error(message);
      e.code = code || 'MOCK_ERROR';
      if (status) e.status = status;
      return e;
    }

    function pack(data) {
      const out = {};
      for (const [k, v] of Object.entries(data)) out[k] = { value: clone(v) };
      return out;
    }

    function seed(kind, data) {
      const id = apps[kind];
      const n = String(nextId[id]++);
      const r = Object.assign(pack(data), { $id: { value: n }, $revision: { value: '1' } });
      db[id].push(r);
      return r;
    }

    function parseQuery(query) {
      let s = String(query || '').trim();
      let limit = 100;
      const lm = s.match(/\s+limit\s+(\d+)\s*$/i);
      if (lm) { limit = Number(lm[1]); s = s.slice(0, lm.index).trim(); }
      const om = s.match(/\s+order\s+by\s+.*$/i);
      if (om) s = s.slice(0, om.index).trim();
      if (!s) return { test: () => true, limit };

      const tokens = [];
      const re = /\s*(\(|\)|,|=|!=|>=|<=|>|<|"(?:\\.|[^"\\])*"|[^\s(),=<>"]+)/gy;
      let pos = 0;
      while (pos < s.length) {
        re.lastIndex = pos;
        const m = re.exec(s);
        if (!m) throw fail('クエリを解析できません: ' + s);
        tokens.push(m[1]);
        pos = re.lastIndex;
      }
      let i = 0;
      const peek = () => tokens[i];
      const take = () => tokens[i++];
      const literal = (t) => {
        if (t == null) throw fail('クエリの値がありません');
        if (t.startsWith('"')) return { value: t.slice(1, -1).replace(/\\(["\\])/g, '$1'), numeric: false };
        return { value: t, numeric: true };
      };
      const valueOf = (r, f) => r[f] && r[f].value != null ? String(r[f].value) : '';

      function primary() {
        if (peek() === '(') {
          take();
          const p = orExpr();
          if (take() !== ')') throw fail('括弧が不正です');
          return p;
        }
        const field = take();
        const op = take();
        // kintone実環境では、テーブル内の数値フィールドに = と != を使用できない。
        if ((field === 'order_record_id' || field === 'invoice_record_id') && (op === '=' || op === '!=')) {
          throw fail(`The operator ${op} is not available for the field type of the field ${field} in a table.`, 'GAIA_IQ07', 400);
        }
        if (op === 'in' || op === 'not in') {
          if (take() !== '(') throw fail('inの構文が不正です');
          const values = [];
          while (peek() !== ')') {
            values.push(literal(take()).value);
            if (peek() === ',') take();
            else if (peek() !== ')') throw fail('inの構文が不正です');
          }
          take();
          return (r) => {
            let vals = [valueOf(r, field)];
            if (!r[field]) {
              for (const f of Object.values(r)) {
                if (Array.isArray(f.value)) {
                  for (const row of f.value) {
                    if (row && row.value && row.value[field]) vals.push(String(row.value[field].value));
                  }
                }
              }
            }
            const hit = vals.some((v) => values.includes(v));
            return op === 'in' ? hit : !hit;
          };
        }
        const lit = literal(take());
        return (r) => {
          if (!r[field]) {
            for (const f of Object.values(r)) {
              if (Array.isArray(f.value) && f.value.some((row) => row && row.value && row.value[field])) {
                if (op === '=') return f.value.some((row) => row.value && row.value[field] && String(row.value[field].value) === lit.value);
              }
            }
          }
          const a = valueOf(r, field);
          const b = lit.value;
          if (op === '=') return a === b;
          if (op === '!=') return a !== b;
          const x = lit.numeric ? Number(a) : a;
          const y = lit.numeric ? Number(b) : b;
          if (op === '>') return x > y;
          if (op === '<') return x < y;
          if (op === '>=') return x >= y;
          if (op === '<=') return x <= y;
          throw fail('未対応の演算子: ' + op);
        };
      }
      function andExpr() {
        let p = primary();
        while (peek() === 'and') {
          take();
          const a = p, b = primary();
          p = (r) => a(r) && b(r);
        }
        return p;
      }
      function orExpr() {
        let p = andExpr();
        while (peek() === 'or') {
          take();
          const a = p, b = andExpr();
          p = (r) => a(r) || b(r);
        }
        return p;
      }
      const test = orExpr();
      if (i !== tokens.length) throw fail('クエリの残りを解析できません: ' + tokens.slice(i).join(' '));
      return { test, limit };
    }

    function validate(app, record, current) {
      const kind = kindOf(app);
      const def = schema && schema.apps[kind];
      if (!def) return;
      for (const [k, f] of Object.entries(record)) {
        const d = def.fields[k];
        if (!d) throw fail(`未定義のフィールドです: ${kind}.${k}`, 'GAIA_IQ03', 400);
        const type = d[0];
        const v = f.value;
        if (type === 'USER_SELECT') {
          if (!Array.isArray(v)) throw fail(`ユーザー選択の形式が不正です: ${k}`, 'CB_VA01', 400);
        } else if (typeof v !== 'string') {
          throw fail(`文字列ではありません: ${kind}.${k}`, 'CB_VA01', 400);
        }
        if (v !== '' && type === 'DATE' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw fail('日付が不正です: ' + k);
        if (v !== '' && type === 'DATETIME' && Number.isNaN(Date.parse(v))) throw fail('日時が不正です: ' + k);
        if (v !== '' && type === 'NUMBER' && !Number.isFinite(Number(v))) throw fail('数値が不正です: ' + k);
        if (d[2] === 'unique' && Array.from(v).length > 64) {
          throw fail('64文字以下で入力してください: ' + k, 'CB_VA01', 400);
        }
        if (d[2] === 'unique') {
          if (!v) throw fail('必須項目です: ' + k, 'CB_VA01', 400);
          const dup = db[app].find((r) => r !== current && r[k] && r[k].value === v);
          if (dup) throw fail('重複禁止エラー: ' + k, 'CB_VA01', 400);
        }
      }
    }

    function execute(method, path, body) {
      const app = Number(body.app);
      if (!db[app]) throw fail('アプリがありません: ' + app, 'GAIA_AP01', 404);
      if (method === 'GET' && path === '/k/v1/record/comments.json') {
        const all = (db.__comments && db.__comments[app + ':' + body.record]) || [];
        return { comments: clone(all) };
      }
      if (method === 'GET' && path === '/k/v1/records.json') {
        const p = parseQuery(body.query);
        const rows = [...db[app]].sort((a, b) => Number(a.$id.value) - Number(b.$id.value)).filter(p.test).slice(0, p.limit);
        return { records: rows.map((r) => {
          if (!body.fields) return clone(r);
          const out = {};
          for (const f of body.fields) if (r[f]) out[f] = clone(r[f]);
          return out;
        }) };
      }
      if (method === 'POST' && path === '/k/v1/record.json') {
        validate(app, body.record, null);
        const n = String(nextId[app]++);
        db[app].push(Object.assign(clone(body.record), { $id: { value: n }, $revision: { value: '1' } }));
        return { id: n, revision: '1' };
      }
      if (method === 'PUT' && path === '/k/v1/record.json') {
        const r = db[app].find((x) => String(x.$id.value) === String(body.id));
        if (!r) throw fail('レコードがありません', 'GAIA_RE01', 404);
        if (body.revision != null && String(body.revision) !== String(r.$revision.value)) {
          throw fail('他のユーザーによってレコードが更新されています。', 'GAIA_CO01', 409);
        }
        validate(app, body.record, r);
        const changes = clone(body.record);
        if (kindOf(app) === 'order' && changes.detail_table) {
          const previous = (r.detail_table && r.detail_table.value) || [];
          changes.detail_table.value = changes.detail_table.value.map((row) => {
            const old = previous.find((p) => String(p.id) === String(row.id));
            const value = Object.assign({}, old ? clone(old.value) : {}, row.value || {});
            const price = value.unit_price ? value.unit_price.value : '';
            const qty = value.qty ? value.qty.value : '';
            value.amount = { value: price === '' || price == null || qty === '' ? '' : String(Number(price) * Number(qty)) };
            return { id: row.id, value };
          });
        }
        Object.assign(r, changes);
        r.$revision.value = String(Number(r.$revision.value) + 1);
        return { revision: r.$revision.value };
      }
      throw fail('未対応のAPIです: ' + method + ' ' + path);
    }

    async function request(method, path, body) {
      await Promise.resolve();
      if (method === 'POST' && path === '/k/v1/bulkRequest.json') {
        const call = { method, path, body: clone(body) };
        calls.push(call);
        const inner = body.requests.map((r) => ({ method: r.method, path: r.api, body: clone(r.payload) }));
        const expanded = inner.flatMap((c) => {
          if (c.path !== '/k/v1/records.json') return [c];
          return c.body.records.map((r) => ({
            method: c.method, path: '/k/v1/record.json',
            body: c.method === 'POST' ? { app: c.body.app, record: r } : Object.assign({ app: c.body.app }, r)
          }));
        });
        const idx = faults.findIndex((f) => f.match(call) || expanded.some((c) => f.match(c)));
        const fault = idx >= 0 ? faults.splice(idx, 1)[0] : null;
        if (fault && fault.when !== 'after') throw fail(fault.message || '通信に失敗しました', fault.code || 'MOCK_FAIL', fault.status);
        const snapshot = clone(db);
        const ids = clone(nextId);
        const results = [];
        try {
          for (const c of inner) {
            if (c.path === '/k/v1/records.json') {
              const rows = c.body.records.map((r) => execute(c.method, '/k/v1/record.json',
                c.method === 'POST' ? { app: c.body.app, record: clone(r) } : Object.assign({ app: c.body.app }, clone(r))));
              results.push(c.method === 'POST'
                ? { ids: rows.map((r) => r.id), revisions: rows.map((r) => r.revision) }
                : { records: rows.map((r, i) => ({ id: String(c.body.records[i].id), revision: r.revision })) });
            } else results.push(execute(c.method, c.path, clone(c.body)));
          }
        } catch (e) {
          for (const k of Object.keys(db)) delete db[k];
          Object.assign(db, snapshot);
          nextId = ids;
          const out = fail(e.message, e.code, e.status);
          out.results = inner.map((_, i) => i === results.length ? { code: e.code, message: e.message } : {});
          throw out;
        }
        if (opts.onChange) opts.onChange(db);
        if (fault && fault.when === 'after') throw fail(fault.message || '応答を受信できませんでした', fault.code || 'MOCK_FAIL', fault.status);
        return { results };
      }
      const call = { method, path, body: clone(body) };
      calls.push(call);
      const idx = faults.findIndex((f) => f.match(call));
      const fault = idx >= 0 ? faults.splice(idx, 1)[0] : null;
      if (fault && fault.when !== 'after') throw fail(fault.message || '通信に失敗しました', fault.code || 'MOCK_FAIL', fault.status);
      const result = execute(method, path, clone(body));
      if (opts.onChange && method !== 'GET') opts.onChange(db);
      if (fault && fault.when === 'after') throw fail(fault.message || '応答を受信できませんでした', fault.code || 'MOCK_FAIL', fault.status);
      return result;
    }

    function rows(kind) { return db[apps[kind]]; }
    function find(kind, id) { return rows(kind).find((r) => String(r.$id.value) === String(id)); }
    function change(kind, id, data) {
      const r = find(kind, id);
      Object.assign(r, pack(data));
      r.$revision.value = String(Number(r.$revision.value) + 1);
      return r;
    }

    return {
      apps, calls, request, seed, rows, find, change, pack,
      fault(match, extra) { faults.push(Object.assign({ match }, extra || {})); },
      clearFaults() { faults.length = 0; },
      get db() { return db; }
    };
  }

  function order(data) {
    return Object.assign({
      customer_code: 'A550',
      manage_no: 'A550-TEST-001',
      personal_customer_id: 'P001',
      client_name: 'テスト顧客A',
      kimono_type: '着物',
      detail_table: [{ id: '1', value: {
        item_code: { value: 'X1' }, item_name: { value: '丸洗い' },
        qty: { value: '1' }, unit_price: { value: '3000' },
        amount: { value: '3000' }, price_unconfirmed: { value: [] }
      } }],
      process_status: '完了',
      work_status: '仕上げ完了',
      location_status: '店舗',
      delivery_status: '引き取り待ち',
      aggregation_status: '有効',
      delivery_no: '',
      store_payment_status: '未入金',
      order_date: '2026-12-20',
      deadline: '2026-12-28'
    }, data || {});
  }

  const api = { createMock, order };
  root.AYANAS_StoreTasksMock = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
