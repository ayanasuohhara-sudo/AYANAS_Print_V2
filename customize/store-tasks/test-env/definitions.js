'use strict';

const fs = require('fs');
const path = require('path');
const { clone, readJson } = require('./common');

const BASE = path.resolve(__dirname, '..');
const DEDICATED = ['tasks', 'history', 'estimates', 'settings'];
const MAIN = ['8', '11', '13', '96', '87', '92', ...DEDICATED, '14', '16', '19', '35', '97', '21'];
const SYSTEM = new Set(['RECORD_NUMBER', 'CREATOR', 'MODIFIER', 'CREATED_TIME', 'UPDATED_TIME', 'STATUS', 'STATUS_ASSIGNEE', 'CATEGORY', '__ID__', '__REVISION__']);

const OPTIONAL = {
  '95': 'App96で個人顧客を新規登録する採番の回帰試験',
  '30': 'App87の作業メニューから仕上げ完了登録を確認',
  '34': 'App87の作業メニューから社内入庫登録を確認',
  '84': 'App87の作業メニューから社内作業登録を確認',
  '88': 'App87のメニューから受注検索を確認',
  '86': '工場ポータルと店舗ポータルの画面判定を確認',
  '90': '共通ナビゲーションの工場メニュー',
  '91': '共通ナビゲーションのTOPメニュー',
  '27': '追加加工処理が参照する外注出庫',
  '23': '外注加工マスタ。App27のルックアップ先',
  '26': '外注先マスタ。App27のルックアップ先',
  '22': 'ナビゲーションから開く売掛一覧',
  '82': 'ナビゲーションから開く業務ダッシュボード',
  '28': 'ナビゲーションから開く海外外注出庫',
  '74': 'ナビゲーションから開く和裁士出庫',
  '73': 'App74のルックアップ先となる和裁士マスタ',
  '75': 'ナビゲーションから開く和裁士支払明細',
  '78': 'ナビゲーションから開く外注入庫'
};

const SENSITIVE_FIELD = /bank|account|email|e-mail|mail|phone|tel|fax|address|password|secret|token|webhook|銀行|口座|支店|通帳|メール|電話|住所|担当者/i;
const SENSITIVE_VALUE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|https?:\/\/|cybozu\.com|o5nppg7kb4ly/i;

function sanitizeFields(properties) {
  const out = {};
  for (const [key, f] of Object.entries(properties || {})) {
    if (!f || SYSTEM.has(f.type)) continue;
    const code = f.code || key;
    const x = { type: f.type, code, label: f.label == null ? code : f.label };
    for (const p of ['label', 'code']) {
      if (SENSITIVE_VALUE.test(String(x[p]))) throw new Error(`公開できない文字列を含むフィールド定義です: ${p}`);
    }
    for (const p of ['required', 'unique', 'hideExpression', 'digit', 'defaultNowValue', 'openGroup']) {
      if (f[p] === true || f[p] === 'true') x[p] = true;
    }
    for (const p of ['minLength', 'maxLength', 'minValue', 'maxValue', 'expression', 'format', 'displayScale', 'protocol', 'align']) {
      if (f[p] !== undefined && f[p] !== null && f[p] !== '') x[p] = f[p];
    }
    if (x.expression && SENSITIVE_VALUE.test(x.expression)) throw new Error(`公開できない計算式です: ${code}`);

    const sensitive = SENSITIVE_FIELD.test(code + ' ' + x.label);
    if (f.options) {
      x.options = {};
      const entries = Object.values(f.options).sort((a, b) => Number(a.index) - Number(b.index));
      entries.forEach((o, i) => {
        let label = o.label;
        if (/銀行/.test(label)) label = `検証銀行${i + 1}`;
        if (SENSITIVE_VALUE.test(label) && !/^検証銀行\d+$/.test(label)) {
          throw new Error(`公開できない選択肢です: ${code}`);
        }
        x.options[label] = { label, index: String(i) };
      });
    }

    const dv = f.defaultValue;
    if (dv !== undefined && dv !== '' && !(Array.isArray(dv) && dv.length === 0) && !sensitive) {
      if (['DROP_DOWN', 'RADIO_BUTTON'].includes(f.type) && x.options && Object.prototype.hasOwnProperty.call(x.options, dv)) {
        x.defaultValue = dv;
      } else if (['CHECK_BOX', 'MULTI_SELECT'].includes(f.type) && Array.isArray(dv) && x.options
        && dv.every((v) => Object.prototype.hasOwnProperty.call(x.options, v))) {
        x.defaultValue = clone(dv);
      } else if (f.type === 'NUMBER' && /^-?\d+(\.\d+)?$/.test(String(dv))) {
        x.defaultValue = String(dv);
      } else if (f.type === 'USER_SELECT' && Array.isArray(dv)
        && dv.every((v) => v && v.type === 'FUNCTION' && v.code === 'LOGINUSER()')) {
        x.defaultValue = dv.map((v) => ({ code: v.code, type: v.type }));
      }
    }

    for (const kind of ['lookup', 'referenceTable']) {
      if (!f[kind]) continue;
      const src = f[kind];
      const app = src.relatedApp && src.relatedApp.app;
      if (!/^[1-9]\d*$/.test(String(app || ''))) throw new Error(`参照先アプリIDがありません: ${code}`);
      const rel = { relatedApp: { app: String(app) } };
      const allowed = kind === 'lookup'
        ? ['relatedKeyField', 'fieldMappings', 'lookupPickerFields', 'filterCond', 'sort']
        : ['condition', 'filterCond', 'displayFields', 'sort', 'size'];
      for (const p of allowed) {
        if (src[p] !== undefined && src[p] !== '') rel[p] = clone(src[p]);
      }
      if (SENSITIVE_VALUE.test(JSON.stringify(rel))) throw new Error(`公開できない参照条件です: ${code}`);
      x[kind] = rel;
    }
    if (f.type === 'SUBTABLE') x.fields = sanitizeFields(f.fields);
    out[code] = x;
  }
  return out;
}

function extractMetadata(dir, appsFile) {
  const names = new Map();
  if (appsFile && fs.existsSync(appsFile)) {
    for (const a of readJson(appsFile)) names.set(String(a.id), a.name);
  }
  const apps = {};
  const ids = [...MAIN.filter((k) => /^\d+$/.test(k)), ...Object.keys(OPTIONAL)];
  for (const id of ids) {
    const file = path.join(dir, `app${id}.json`);
    if (!fs.existsSync(file)) continue;
    const d = readJson(file);
    const props = d.fields && d.fields.properties;
    if (!props) throw new Error(`フィールド定義がありません: app${id}.json`);
    apps[id] = {
      name: names.get(id) || `App${id}`,
      optional: !MAIN.includes(id),
      properties: sanitizeFields(props)
    };
  }
  return {
    formatVersion: 1,
    description: '検証環境構築用のフィールド定義。レコード、権限、通知、プラグイン設定は含まない。',
    apps
  };
}

function loadDefinitions() {
  const saved = readJson(path.join(__dirname, 'fields.json'));
  const apps = clone(saved.apps);
  const schema = readJson(path.join(BASE, 'schema.json'));
  for (const key of DEDICATED) {
    const app = schema.apps && schema.apps[key];
    if (!app) throw new Error(`専用アプリの定義がありません: ${key}`);
    const properties = {};
    for (const [code, def] of Object.entries(app.fields)) {
      const [type, label, flag] = def;
      properties[code] = { type, code, label };
      if (flag === 'unique') {
        properties[code].unique = true;
        properties[code].required = true;
      }
    }
    apps[key] = { name: app.name, optional: false, properties };
  }
  return apps;
}

function normalizeKey(k) {
  return String(k).trim().replace(/^app/i, '');
}

function dependencies(app) {
  const deps = new Set();
  const walk = (props) => {
    for (const f of Object.values(props || {})) {
      for (const kind of ['lookup', 'referenceTable']) {
        if (f[kind]) deps.add(String(f[kind].relatedApp.app));
      }
      if (f.fields) walk(f.fields);
    }
  };
  walk(app.properties);
  return [...deps];
}

function selectApps(defs, opts = {}) {
  let selected = MAIN.slice();
  if (opts.withoutApp21) selected = selected.filter((k) => k !== '21');
  if (opts.include) {
    const list = opts.include === 'all' ? Object.keys(OPTIONAL) : String(opts.include).split(',').map(normalizeKey).filter(Boolean);
    for (const k of list) {
      if (!defs[k]) throw new Error(`追加アプリのフィールド定義がありません: ${k}`);
      if (!selected.includes(k)) selected.push(k);
    }
  }
  for (const k of opts.existing || []) {
    if (!defs[k]) throw new Error(`対応表にあるアプリの定義がありません: ${k}`);
    if (!selected.includes(k)) selected.push(k);
  }
  // 選択した追加アプリのルックアップ先も追加する。
  for (let i = 0; i < selected.length; i += 1) {
    const k = selected[i];
    if (!defs[k]) throw new Error(`アプリの定義がありません: ${k}`);
    for (const d of dependencies(defs[k])) {
      if (d === k || selected.includes(d)) continue;
      if (!defs[d]) throw new Error(`App ${k} の参照先 ${d} の定義がありません。`);
      if (d === '21' && opts.withoutApp21) throw new Error(`App ${k} はApp21を参照しています。`);
      selected.push(d);
    }
  }
  const order = [];
  const visiting = new Set();
  const done = new Set();
  function visit(k) {
    if (done.has(k)) return;
    if (visiting.has(k)) throw new Error(`アプリ間の参照が循環しています: ${k}`);
    visiting.add(k);
    for (const d of dependencies(defs[k])) if (d !== k) visit(d);
    visiting.delete(k);
    done.add(k);
    order.push(k);
  }
  selected.forEach(visit);
  return order;
}

function remapFields(properties, idFor) {
  const out = clone(properties);
  const walk = (props) => {
    for (const f of Object.values(props)) {
      for (const kind of ['lookup', 'referenceTable']) {
        if (f[kind]) {
          const source = String(f[kind].relatedApp.app);
          const target = idFor(source);
          if (target == null) throw new Error(`参照先アプリが未作成です: ${source}`);
          f[kind].relatedApp = { app: String(target) };
        }
      }
      if (f.fields) walk(f.fields);
    }
  };
  walk(out);
  return out;
}

function sourceLabel(k) {
  return /^\d+$/.test(k) ? `App${k}` : `専用:${k}`;
}

function appBaseName(k, def) {
  return `検証_${/^\d+$/.test(k) ? 'App' + k : k}_${def.name}`;
}

function appName(k, def, envId) {
  const suffix = ` [${envId.slice(0, 8)}]`;
  return appBaseName(k, def).slice(0, 64 - suffix.length) + suffix;
}

function marker(envId, k) {
  return `AYANAS-A550-TEST-ENV:${envId}:${k}`;
}

module.exports = {
  BASE, DEDICATED, MAIN, SYSTEM, OPTIONAL, sanitizeFields, extractMetadata,
  loadDefinitions, normalizeKey, dependencies, selectApps, remapFields,
  sourceLabel, appBaseName, appName, marker
};
