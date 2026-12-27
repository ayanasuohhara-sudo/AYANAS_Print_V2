'use strict';

const fs = require('fs');
const path = require('path');
const C = require('./common');
const D = require('./definitions');
const B = require('./build');
const { buildFixtures } = require('./fixtures');

const MARKERS = { '16': 'remark', '21': 'remarks', '35': 'remarks', '96': 'customer_note', '97': 'notes', '95': 'remarks' };

function todayJst() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function addDays(s, n) {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function normalizePhase(phase) {
  if (phase === 'initial' || phase === 'initial-migration') return 'initial';
  if (phase === 'post' || phase === 'post-migration') return 'post';
  if (phase === 'performance') return 'performance';
  throw new Error('--phase initial、--phase post、--phase performance のいずれかを指定してください。');
}

function fixturesFor(m, phase, opts = {}) {
  const includeApp21 = m ? !!(m.apps['21'] && m.apps['21'].appId) : !opts.withoutApp21;
  const includeCounter = !!(m && m.apps['95'] && m.apps['95'].appId);
  const all = buildFixtures({
    includeApp21,
    includeCounter,
    performance: phase === 'performance' ? Number(opts.count || 501) : 0
  });
  return { ...all, selected: all.records.filter((r) => r.phase === phase) };
}

function resolve(v, ctx) {
  if (Array.isArray(v)) return v.map((x) => resolve(x, ctx));
  if (v && typeof v === 'object') {
    if (Object.prototype.hasOwnProperty.call(v, '$record')) {
      const id = ctx.ids[v.$record];
      if (!id) {
        if (ctx.dryRun) return `<${v.$record}のレコードID>`;
        throw new Error(`参照先レコードがありません: ${v.$record}`);
      }
      return String(id);
    }
    if (Object.prototype.hasOwnProperty.call(v, '$day')) return addDays(ctx.date, v.$day);
    if (Object.prototype.hasOwnProperty.call(v, '$month')) return addDays(ctx.date, v.$month).slice(0, 7);
    if (Object.prototype.hasOwnProperty.call(v, '$datetime')) return addDays(ctx.date, v.$datetime) + 'T00:00:00Z';
    if (Object.prototype.hasOwnProperty.call(v, '$user')) {
      if (!ctx.user && !ctx.dryRun) throw new Error('入金担当者に使用する検証ユーザーがありません。');
      return [{ code: ctx.user || '<検証ユーザー>', type: 'USER' }];
    }
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = resolve(x, ctx);
    return out;
  }
  return v;
}

function copiedFields(properties) {
  const out = new Set();
  for (const f of Object.values(properties || {})) {
    if (f.lookup) for (const m of f.lookup.fieldMappings || []) out.add(m.field);
  }
  return out;
}

function encode(values, properties, label, dryRun = false) {
  const out = {};
  const copied = copiedFields(properties);
  for (const [code, value] of Object.entries(values)) {
    const f = properties[code];
    const name = `${label}.${code}`;
    if (!f) throw new Error(`定義にないフィールドです: ${name}`);
    if (f.type === 'CALC' || f.expression || copied.has(code) || D.SYSTEM.has(f.type)) {
      throw new Error(`直接書き込めないフィールドです: ${name}`);
    }
    if (f.type === 'SUBTABLE') {
      if (!Array.isArray(value)) throw new Error(`テーブルの値が不正です: ${name}`);
      out[code] = { value: value.map((r) => ({ value: encode(r, f.fields, name, dryRun) })) };
      continue;
    }
    const empty = value == null || value === '' || (Array.isArray(value) && value.length === 0);
    if (f.required && empty) throw new Error(`必須フィールドが空です: ${name}`);
    if (!empty) {
      if (f.type === 'DROP_DOWN' || f.type === 'RADIO_BUTTON') {
        if (!f.options || !Object.prototype.hasOwnProperty.call(f.options, value)) throw new Error(`選択肢にない値です: ${name}`);
      }
      if (f.type === 'CHECK_BOX' || f.type === 'MULTI_SELECT') {
        if (!Array.isArray(value) || value.some((v) => !f.options || !f.options[v])) throw new Error(`選択肢にない値です: ${name}`);
      }
      if (f.type === 'NUMBER' && !(dryRun && /^<.*>$/.test(String(value)))) {
        if (!Number.isFinite(Number(value))) throw new Error(`数値が不正です: ${name}`);
        if (f.minValue !== undefined && Number(value) < Number(f.minValue)) throw new Error(`最小値未満です: ${name}`);
        if (f.maxValue !== undefined && Number(value) > Number(f.maxValue)) throw new Error(`最大値を超えています: ${name}`);
      }
      if (typeof value === 'string') {
        if (f.maxLength && value.length > Number(f.maxLength)) throw new Error(`文字数が上限を超えています: ${name}`);
        if (f.minLength && value.length < Number(f.minLength)) throw new Error(`文字数が下限未満です: ${name}`);
      }
    }
    out[code] = { value: f.type === 'NUMBER' && value != null ? String(value) : value };
  }
  for (const [code, f] of Object.entries(properties)) {
    if (f.required && !Object.prototype.hasOwnProperty.call(values, code) && f.defaultValue === undefined && !copied.has(code)) {
      throw new Error(`必須フィールドがありません: ${label}.${code}`);
    }
  }
  return out;
}

const valueOf = (r, k) => (r && r[k] ? r[k].value : undefined);

function settingsRecord(client, env) {
  const admin = env.KINTONE_TEST_ADMIN || client.user;
  if (!admin) throw new Error('管理者のログイン名を環境変数 KINTONE_TEST_ADMIN または KINTONE_TEST_USERNAME に設定してください。');
  const staff = String(env.KINTONE_TEST_STAFF || '').split(',').map((s) => s.trim()).filter(Boolean);
  const exporter = require(path.join(D.BASE, 'export_schema.js'));
  const E = require(path.join(D.BASE, 'store_tasks_engine.js'));
  const rec = exporter.initialSettings(admin);
  const settings = JSON.parse(rec.st_settings_json.value);
  settings.staff = staff;
  rec.st_settings_json.value = JSON.stringify(E.validateSettings(settings));
  return rec;
}

function dryRun(dir, opts) {
  const phase = normalizePhase(opts.phase);
  const m = B.loadMapping(dir, false);
  if (m && opts.host) B.validateMapping(m, C.normalizeHost(opts.host));
  const defs = D.loadDefinitions();
  const f = fixturesFor(m, phase, opts);
  const date = opts.date || todayJst();
  if (!validDate(date)) throw new Error('--date は YYYY-MM-DD 形式で指定してください。');
  const ctx = { ids: {}, date, dryRun: true };
  const records = f.selected.map((r) => ({
    key: r.key,
    case: r.case,
    app: D.sourceLabel(r.app),
    testAppId: m && m.apps[r.app] ? m.apps[r.app].appId : null,
    record: encode(resolve(r.values, ctx), defs[r.app].properties, r.key, true)
  }));
  return {
    mode: 'dry-run',
    phase,
    date,
    settings: phase === 'initial' ? '設定アプリにA550の初期設定を登録（既存設定は保持）' : undefined,
    count: records.length,
    records
  };
}

async function seed(client, dir, opts, deps = {}) {
  const phase = normalizePhase(opts.phase);
  const env = deps.env || process.env;
  const log = deps.log || (() => {});
  const m = await B.verifyAll(client, dir);
  const defs = D.loadDefinitions();
  const stateFile = path.join(dir, 'seed-state.json');
  let state = fs.existsSync(stateFile) ? C.readJson(stateFile) : null;
  if (state && (state.environmentId !== m.environmentId || state.host !== client.host)) {
    throw new Error('登録済みデータの記録が現在の検証環境と一致しません。');
  }
  if (!state) state = { environmentId: m.environmentId, host: client.host, baseDate: opts.date || todayJst(), records: {}, phases: {} };
  if (opts.date && !validDate(opts.date)) throw new Error('--date は YYYY-MM-DD 形式で指定してください。');
  const date = opts.date || state.baseDate;
  const save = () => C.writeJson(stateFile, state);

  const f = fixturesFor(m, phase, opts);
  const cache = {};
  async function rows(app, refresh = false) {
    if (!cache[app] || refresh) cache[app] = await C.allRecords(client, B.mappedId(m, app));
    return cache[app];
  }

  const settingsApp = B.mappedId(m, 'settings');
  const settingsRows = await rows('settings');
  const settingMatches = settingsRows.filter((r) => valueOf(r, 'st_setting_key') === 'A550');
  if (settingMatches.length > 1) throw new Error('A550の設定レコードが重複しています。');

  const ids = {};
  function find(r, list) {
    const fields = r.matchFields || [r.matchField];
    return list.filter((x) => fields.every((k) => String(valueOf(x, k) == null ? '' : valueOf(x, k)) === String(r.values[k])));
  }

  // 前の段階を含め、既存レコードを読み込んで参照を解決する。
  const relevant = f.records.filter((r) => r.phase === phase || (phase !== 'initial' && r.phase === 'initial'));
  const existingByKey = new Map();
  const missingPreviously = new Set();
  for (const r of relevant) {
    const list = await rows(r.app);
    const saved = state.records[r.key];
    const matches = find(r, list);
    if (matches.length > 1) throw new Error(`同じ識別値のレコードが重複しています: ${r.key}`);
    if (saved) {
      const byId = list.find((x) => String(valueOf(x, '$id')) === String(saved.id));
      if (byId) {
        if (matches.length && String(valueOf(matches[0], '$id')) !== String(saved.id)) {
          throw new Error(`記録済みレコードと識別値が一致しません: ${r.key}`);
        }
        existingByKey.set(r.key, byId);
        ids[r.key] = String(saved.id);
        continue;
      }
      if (matches.length) throw new Error(`記録済みレコードが見つからず、同じ識別値の別レコードがあります: ${r.key}`);
      missingPreviously.add(r.key);
      continue;
    }
    if (matches.length) {
      const found = matches[0];
      const markerField = MARKERS[r.app];
      if (markerField && !String(valueOf(found, markerField) || '').includes('[A550-TEST]')) {
        throw new Error(`このツールの架空データと確認できない既存レコードがあります: ${r.key}`);
      }
      if (!markerField) {
        // マスタは主要な名称も照合する。
        for (const k of ['customer_name', 'kimono_type', 'unit_price', 'delivery_type']) {
          if (r.values[k] !== undefined && String(valueOf(found, k)) !== String(r.values[k])) {
            throw new Error(`既存レコードの内容が架空データと一致しません: ${r.key}.${k}`);
          }
        }
      }
      existingByKey.set(r.key, found);
      ids[r.key] = String(valueOf(found, '$id'));
    }
  }

  if (phase !== 'initial') {
    const initial = f.records.filter((r) => r.phase === 'initial');
    const absent = initial.filter((r) => !existingByKey.has(r.key));
    if (absent.length) throw new Error('初期移行用データが不足しています。先に --phase initial を実行してください。');
    const s = settingMatches[0];
    if (!s || valueOf(s, 'st_initialized') !== '完了' || valueOf(s, 'st_estimates_initialized') !== '完了') {
      throw new Error('初期移行が完了していません。管理者がApp87で初期移行を実行してから、移行後のデータを登録してください。');
    }
  }

  const user = env.KINTONE_TEST_USERNAME || env.KINTONE_TEST_ADMIN || client.user;
  const ctx = { ids, date, user };
  const toCreate = [];
  const skippedDeleted = [];
  for (const r of f.selected) {
    if (existingByKey.has(r.key)) continue;
    if (missingPreviously.has(r.key) && !opts.restoreMissing) {
      skippedDeleted.push(r.key);
      continue;
    }
    toCreate.push(r);
  }

  // 書き込み前に、参照解決以外の入力内容を検証する。
  for (const r of toCreate) {
    encode(resolve(r.values, { ...ctx, dryRun: true }), defs[r.app].properties, r.key, true);
  }

  if (phase === 'initial' && !settingMatches.length) {
    const record = settingsRecord(client, env);
    const res = await client.request('POST', '/k/v1/records.json', { app: settingsApp, records: [record] });
    if (!res.ids || res.ids.length !== 1) throw new Error('設定レコードの登録結果を確認できません。');
    state.records.settings = { app: 'settings', id: String(res.ids[0]) };
    ids.settings = String(res.ids[0]);
  } else if (settingMatches.length) {
    ids.settings = String(valueOf(settingMatches[0], '$id'));
  }

  for (const [key, r] of existingByKey) {
    const fixture = f.records.find((x) => x.key === key);
    state.records[key] = { app: fixture.app, id: String(valueOf(r, '$id')) };
  }
  save();

  let created = 0;
  for (let i = 0; i < toCreate.length;) {
    const app = toCreate[i].app;
    const batch = [];
    while (i < toCreate.length && toCreate[i].app === app && batch.length < 100) batch.push(toCreate[i++]);
    const encoded = batch.map((r) => encode(resolve(r.values, ctx), defs[app].properties, r.key));
    const res = await client.request('POST', '/k/v1/records.json', { app: B.mappedId(m, app), records: encoded });
    if (!Array.isArray(res.ids) || res.ids.length !== batch.length) throw new Error(`レコード登録結果を確認できません: ${D.sourceLabel(app)}`);
    batch.forEach((r, j) => {
      ids[r.key] = String(res.ids[j]);
      state.records[r.key] = { app, id: String(res.ids[j]) };
    });
    save();
    created += batch.length;

    const live = await rows(app, true);
    for (let j = 0; j < batch.length; j += 1) {
      const r = batch[j];
      const actual = live.find((x) => String(valueOf(x, '$id')) === ids[r.key]);
      if (!actual) throw new Error(`登録したレコードを読み戻せません: ${r.key}`);
      checkWritten(encoded[j], actual, r.key);
      for (const check of r.verifyLookup || []) {
        const table = valueOf(actual, check.table) || [];
        if (!table.length || String(valueOf(table[0].value, check.field)) !== String(ids[check.record])) {
          throw new Error(`ルックアップでコピーされた参照IDが一致しません: ${r.key}.${check.field}`);
        }
      }
    }
    log(`登録: ${D.sourceLabel(app)} ${batch.length}件`);
  }

  state.phases[phase] = { completedAt: new Date().toISOString(), date };
  save();
  if (skippedDeleted.length) log(`削除済みのため再登録しなかったデータ: ${skippedDeleted.join(', ')}`);
  return {
    phase,
    created,
    existing: f.selected.filter((r) => existingByKey.has(r.key)).length,
    skippedDeleted,
    ids
  };
}

function normalizeValue(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map(normalizeValue);
  if (typeof v === 'object') {
    if (v.code !== undefined) return String(v.code);
    return v;
  }
  return String(v);
}

function checkWritten(encoded, actual, label) {
  for (const [code, field] of Object.entries(encoded)) {
    const a = actual[code];
    if (!a) throw new Error(`登録後のフィールドを取得できません: ${label}.${code}`);
    if (Array.isArray(field.value) && field.value.length && field.value[0] && field.value[0].value) {
      if (!Array.isArray(a.value) || a.value.length !== field.value.length) throw new Error(`登録後のテーブルが一致しません: ${label}.${code}`);
      field.value.forEach((r, i) => checkWritten(r.value, a.value[i].value, `${label}.${code}[${i}]`));
      continue;
    }
    const expected = normalizeValue(field.value);
    const got = normalizeValue(a.value);
    if (JSON.stringify(expected) === JSON.stringify(got)) continue;
    if (typeof field.value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(field.value)
      && new Date(field.value).getTime() === new Date(a.value).getTime()) continue;
    throw new Error(`登録後の値が一致しません: ${label}.${code}`);
  }
}

module.exports = { seed, dryRun, fixturesFor, encode, resolve, normalizePhase, todayJst };
