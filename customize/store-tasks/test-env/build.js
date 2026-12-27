'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const C = require('./common');
const D = require('./definitions');

function mappingPath(dir) { return path.join(dir, 'mapping.json'); }

function validateMapping(m, host) {
  if (!m || m.formatVersion !== 1 || m.kind !== 'ayanas-store-tasks-test-env') {
    throw new Error('対応表の形式が不正です。');
  }
  if (m.example) throw new Error('対応表のサンプルは実行に使用できません。buildで作成した対応表を使用してください。');
  const h = C.normalizeHost(m.host);
  if (h !== m.host) throw new Error('対応表のホスト名が正規化されていません。');
  if (host && h !== host) throw new Error('対応表のホストと指定した検証ホストが一致しません。');
  if (!/^[a-f0-9]{32}$/.test(String(m.environmentId || ''))) throw new Error('対応表の環境識別子が不正です。');
  const seen = new Set();
  for (const [k, a] of Object.entries(m.apps || {})) {
    if (a.appId == null) {
      if (a.status !== 'creating') throw new Error(`対応表にアプリIDがありません: ${k}`);
      continue;
    }
    if (!C.isId(a.appId)) throw new Error(`対応表のアプリIDが不正です: ${k}`);
    if (seen.has(String(a.appId))) throw new Error(`対応表のアプリIDが重複しています: ${a.appId}`);
    seen.add(String(a.appId));
    if (a.source !== D.sourceLabel(k)) throw new Error(`対応表の元アプリが不正です: ${k}`);
  }
  return m;
}

function loadMapping(dir, required = true) {
  const file = mappingPath(dir);
  if (!fs.existsSync(file)) {
    if (required) throw new Error(`対応表がありません。先にbuildを実行してください: ${file}`);
    if (fs.existsSync(path.join(dir, 'mapping.md'))) {
      throw new Error('mapping.mdがありますがmapping.jsonがありません。重複作成を防ぐため停止しました。対応表を復元してください。');
    }
    return null;
  }
  return validateMapping(C.readJson(file));
}

function markdown(m) {
  const lines = [
    '# 検証アプリ対応表', '',
    `検証ホスト: ${m.host || '未設定'}`, '',
    '| 元アプリ | 検証App ID | 検証アプリ名 | 状態 |',
    '|---|---|---|---|'
  ];
  for (const [k, a] of Object.entries(m.apps)) {
    const name = String(a.name || '').replace(/\|/g, '\\|');
    lines.push(`| ${D.sourceLabel(k)} | ${a.appId || '未確定'} | ${name} | ${a.status} |`);
  }
  lines.push('');
  return lines.join('\n');
}

function saveMapping(dir, m) {
  validateMapping(m);
  C.writeJson(mappingPath(dir), m);
  C.atomicWrite(path.join(dir, 'mapping.md'), markdown(m));
}

async function listApps(client) {
  const out = [];
  for (let offset = 0; ; offset += 100) {
    const r = await client.request('GET', '/k/v1/apps.json', { limit: 100, offset });
    if (!Array.isArray(r.apps)) throw new Error('アプリ一覧を取得できません。');
    out.push(...r.apps);
    if (r.apps.length < 100) return out;
  }
}

function sameSpace(a, b) {
  return String(a == null ? '' : a) === String(b == null ? '' : b);
}

async function assertOwned(client, m, key, options = {}) {
  const a = m.apps[key];
  if (!a || !a.appId) throw new Error(`対応表に作成済みアプリがありません: ${key}`);
  const settings = await client.request('GET', '/k/v1/preview/app/settings.json', { app: String(a.appId) });
  const expected = D.marker(m.environmentId, key);
  if (settings.name !== a.name) throw new Error(`検証アプリの名前が対応表と一致しません: ${D.sourceLabel(key)}`);
  const desc = String(settings.description || '');
  if (!desc.includes(expected)) {
    if (!(options.allowUnmarked && !a.marked && desc === '')) {
      throw new Error(`このツールで作成したアプリであることを確認できません: ${D.sourceLabel(key)}`);
    }
  }
  if (a.published) {
    const live = await client.request('GET', '/k/v1/app.json', { id: String(a.appId) });
    if (String(live.appId) !== String(a.appId) || live.name !== a.name || !String(live.description || '').includes(expected)) {
      throw new Error(`公開済みアプリの情報が対応表と一致しません: ${D.sourceLabel(key)}`);
    }
    if (!sameSpace(live.spaceId, m.space && m.space.id)) {
      throw new Error(`アプリのスペースが対応表と一致しません: ${D.sourceLabel(key)}`);
    }
  }
  return settings;
}

const truth = (v) => v === true || v === 'true';

function compareFields(expected, actual, prefix = '') {
  const errors = [];
  actual = actual || {};
  for (const [code, e] of Object.entries(expected)) {
    const a = actual[code];
    const name = prefix + code;
    if (!a) { errors.push(`${name}: フィールドがありません`); continue; }
    for (const p of ['type', 'label']) {
      if (String(a[p] == null ? '' : a[p]) !== String(e[p] == null ? '' : e[p])) errors.push(`${name}: ${p} が一致しません`);
    }
    for (const p of ['required', 'unique']) {
      if (truth(a[p]) !== truth(e[p])) errors.push(`${name}: ${p} が一致しません`);
    }
    for (const p of ['expression', 'minLength', 'maxLength', 'minValue', 'maxValue', 'format', 'protocol']) {
      if (e[p] !== undefined && String(a[p] == null ? '' : a[p]) !== String(e[p])) errors.push(`${name}: ${p} が一致しません`);
    }
    if (e.options) {
      const opts = (o) => Object.values(o || {}).sort((x, y) => Number(x.index) - Number(y.index)).map((x) => x.label);
      if (JSON.stringify(opts(e.options)) !== JSON.stringify(opts(a.options))) errors.push(`${name}: 選択肢が一致しません`);
    }
    if (e.defaultValue !== undefined && JSON.stringify(a.defaultValue) !== JSON.stringify(e.defaultValue)) {
      errors.push(`${name}: 初期値が一致しません`);
    }
    for (const kind of ['lookup', 'referenceTable']) {
      if (!e[kind] && !a[kind]) continue;
      if (!e[kind] || !a[kind]) { errors.push(`${name}: ${kind} が一致しません`); continue; }
      const er = e[kind], ar = a[kind];
      if (!ar.relatedApp || String(er.relatedApp.app) !== String(ar.relatedApp.app)) {
        errors.push(`${name}: ${kind} の参照先が一致しません`);
      }
      for (const p of Object.keys(er)) {
        if (p === 'relatedApp') continue;
        let expectedValue = er[p], actualValue = ar[p];
        // kintoneはルックアップのコピー項目を別の順序で返すことがある。
        if (p === 'fieldMappings' && Array.isArray(expectedValue) && Array.isArray(actualValue)) {
          const normalize = (list) => list.map((x) => JSON.stringify([x.field, x.relatedField])).sort();
          expectedValue = normalize(expectedValue);
          actualValue = normalize(actualValue);
        }
        if (JSON.stringify(expectedValue) !== JSON.stringify(actualValue)) errors.push(`${name}: ${kind}.${p} が一致しません`);
      }
    }
    if (e.type === 'SUBTABLE') errors.push(...compareFields(e.fields || {}, a.fields || {}, name + '.'));
  }
  for (const [code, a] of Object.entries(actual)) {
    if (!Object.prototype.hasOwnProperty.call(expected, code) && !D.SYSTEM.has(a.type)) {
      errors.push(`${prefix + code}: 定義にないフィールドがあります`);
    }
  }
  return errors;
}

function mappedId(m, key) {
  const a = m.apps[String(key)];
  if (!a || !a.appId) throw new Error(`アプリが未作成です: ${D.sourceLabel(String(key))}`);
  return String(a.appId);
}

function expectedFields(m, defs, key) {
  return D.remapFields(defs[key].properties, (source) => {
    if (String(source) === String(key)) return mappedId(m, key);
    return mappedId(m, source);
  });
}

async function verifyApp(client, m, defs, key) {
  await assertOwned(client, m, key);
  const id = mappedId(m, key);
  const live = await client.request('GET', '/k/v1/app/form/fields.json', { app: id });
  const errors = compareFields(expectedFields(m, defs, key), live.properties);
  if (errors.length) throw new Error(`${D.sourceLabel(key)} のフィールド検証に失敗しました:\n${errors.join('\n')}`);
  return live.properties;
}

function plan(opts = {}, dir = C.DEFAULT_STATE) {
  const defs = D.loadDefinitions();
  const m = dir ? loadMapping(dir, false) : null;
  if (m && opts.host) validateMapping(m, C.normalizeHost(opts.host));
  const withoutApp21 = opts.withoutApp21 || (m && m.withoutApp21 && !opts.withApp21);
  const keys = D.selectApps(defs, {
    include: opts.include,
    withoutApp21,
    existing: m ? Object.keys(m.apps) : []
  });
  return { defs, keys, mapping: m, withoutApp21: !!withoutApp21 };
}

function conflicts(apps, m, defs, key) {
  const base = D.appBaseName(key, defs[key]);
  const owned = m && m.apps[key] && m.apps[key].appId;
  const planned = m ? D.appName(key, defs[key], m.environmentId) : null;
  return apps.filter((a) => {
    if (owned && String(a.appId) === String(owned)) return false;
    const n = String(a.name || '');
    return n === base || n === planned || n.startsWith(base + ' [') || n.startsWith(base.slice(0, 53) + ' [');
  });
}

async function resolveSpace(client, m, opts) {
  const requested = opts.space == null ? null : String(opts.space);
  if (m) {
    const saved = m.space ? String(m.space.id) : null;
    if (requested && requested !== saved) throw new Error('指定したスペースが既存の対応表と一致しません。');
    if (opts.withoutSpace && saved) throw new Error('既存の対応表はスペース内のアプリを使用しています。');
    if (opts.thread && (!m.space || String(opts.thread) !== String(m.space.thread))) {
      throw new Error('指定したスレッドが既存の対応表と一致しません。');
    }
  }
  const id = requested || (m && m.space && String(m.space.id));
  if (!id) {
    if (opts.withoutSpace || (m && !m.space)) return null;
    throw new Error('非公開スペースを --space <スペースID> で指定してください。スペースを使わない場合は --without-space を指定してください。');
  }
  if (!C.isId(id)) throw new Error('スペースIDが不正です。');
  const s = await client.request('GET', '/k/v1/space.json', { id });
  if (s.isPrivate !== true || s.isGuest === true) throw new Error('通常の非公開スペースを指定してください。ゲストスペースは使用できません。');
  const thread = opts.thread || (m && m.space && m.space.thread) || s.defaultThread;
  if (!C.isId(thread)) throw new Error('スレッドIDを取得できません。--thread を指定してください。');
  return { id: String(id), thread: String(thread) };
}

async function build(client, dir, opts = {}, log = () => {}) {
  const p = plan(opts, dir);
  const { defs, keys } = p;
  let m = p.mapping;
  if (m) validateMapping(m, client.host);
  const space = await resolveSpace(client, m, opts);
  const existing = await listApps(client);

  // 何かを作成する前に、既存アプリとの衝突と所有関係をすべて確認する。
  for (const key of keys) {
    const a = m && m.apps[key];
    if (a && a.status === 'creating' && !a.appId) continue;
    const found = conflicts(existing, m, defs, key);
    if (found.length) {
      throw new Error(`同名の既存アプリがあるため停止しました。既存アプリは取り込みません: ${found.map((x) => `${x.appId} ${x.name}`).join(', ')}`);
    }
    if (a && a.appId) await assertOwned(client, m, key, { allowUnmarked: true });
  }

  if (!m) {
    m = {
      formatVersion: 1,
      kind: 'ayanas-store-tasks-test-env',
      environmentId: crypto.randomBytes(16).toString('hex'),
      host: client.host,
      space,
      withoutApp21: p.withoutApp21,
      apps: {}
    };
    saveMapping(dir, m);
  } else {
    m.withoutApp21 = p.withoutApp21;
    saveMapping(dir, m);
  }
  const save = () => saveMapping(dir, m);

  for (const key of keys) {
    let a = m.apps[key];
    if (a && a.status === 'creating' && !a.appId) {
      const found = (await listApps(client)).filter((x) => x.name === a.name);
      if (found.length === 1 && sameSpace(found[0].spaceId, m.space && m.space.id)
        && String(found[0].description || '').includes(D.marker(m.environmentId, key))) {
        a.appId = String(found[0].appId);
        a.status = 'created';
        a.marked = true;
        save();
      } else {
        throw new Error(`${D.sourceLabel(key)} の前回の作成結果が不明です。重複作成を防ぐため停止しました。READMEの「復旧」を確認してください。対象名: ${a.name}`);
      }
    }

    if (!a) {
      const name = D.appName(key, defs[key], m.environmentId);
      a = m.apps[key] = { source: D.sourceLabel(key), appId: null, name, status: 'creating', published: false, marked: false };
      save();
      const body = { name };
      if (m.space) {
        body.space = Number(m.space.id);
        body.thread = Number(m.space.thread);
      }
      let created;
      try {
        created = await client.request('POST', '/k/v1/preview/app.json', body);
      } catch (e) {
        if (!e.uncertain && e.status >= 400 && e.status < 500) {
          delete m.apps[key];
          save();
        }
        throw e;
      }
      if (!created || !C.isId(created.app)) throw new Error(`${D.sourceLabel(key)} の作成応答からアプリIDを取得できません。`);
      a.appId = String(created.app);
      a.status = 'created';
      save();
      log(`作成: ${D.sourceLabel(key)} -> ${a.appId}`);
    }

    const id = String(a.appId);
    if (a.status === 'deploying') {
      await client.waitDeployment(id, true);
      a.status = 'created';
      save();
    } else if (a.published) {
      // 別の操作による反映処理が進行中なら完了を待つ。
      await client.waitDeployment(id, true);
    }

    const settings = await assertOwned(client, m, key, { allowUnmarked: true });
    let changed = !a.published;
    if (!String(settings.description || '').includes(D.marker(m.environmentId, key))) {
      await client.request('PUT', '/k/v1/preview/app/settings.json', {
        app: id,
        description: D.marker(m.environmentId, key)
      });
      changed = true;
    }
    if (!a.marked) { a.marked = true; save(); }

    const expected = expectedFields(m, defs, key);
    const preview = await client.request('GET', '/k/v1/preview/app/form/fields.json', { app: id });
    const current = preview.properties || {};
    const missing = {};
    const present = {};
    for (const [code, f] of Object.entries(expected)) {
      if (Object.prototype.hasOwnProperty.call(current, code)) present[code] = f;
      else missing[code] = f;
    }
    const before = compareFields(present, current);
    if (before.length) throw new Error(`${D.sourceLabel(key)} の既存フィールドが定義と異なります:\n${before.join('\n')}`);
    if (Object.keys(missing).length) {
      const body = { app: id, properties: missing };
      if (preview.revision != null) body.revision = preview.revision;
      await client.request('POST', '/k/v1/preview/app/form/fields.json', body);
      changed = true;
    }

    if (!changed) {
      const live = await client.request('GET', '/k/v1/app/form/fields.json', { app: id });
      if (compareFields(expected, live.properties).length) changed = true;
    }
    if (changed) {
      a.status = 'deploying';
      save();
      await client.deploy(id);
      a.published = true;
      a.status = 'deployed';
      save();
    }
    await verifyApp(client, m, defs, key);
    a.status = 'verified';
    save();
    log(`確認済み: ${D.sourceLabel(key)} -> ${a.appId}`);
  }
  return m;
}

async function verifyAll(client, dir, requireComplete = true) {
  const m = loadMapping(dir);
  validateMapping(m, client.host);
  const defs = D.loadDefinitions();
  const required = D.MAIN.filter((k) => !(m.withoutApp21 && k === '21'));
  if (requireComplete) {
    for (const k of required) {
      if (!m.apps[k] || !m.apps[k].appId) throw new Error(`必要なアプリが未作成です: ${D.sourceLabel(k)}`);
    }
  }
  for (const [k, a] of Object.entries(m.apps)) {
    if (!a.appId || !a.published) throw new Error(`構築が完了していないアプリがあります: ${D.sourceLabel(k)}`);
    await verifyApp(client, m, defs, k);
  }
  return m;
}

async function recover(client, dir, key, appId) {
  const m = loadMapping(dir);
  validateMapping(m, client.host);
  key = D.normalizeKey(key);
  const a = m.apps[key];
  if (!a || a.status !== 'creating' || a.appId) throw new Error('作成結果が不明なアプリだけを復旧できます。');
  if (!C.isId(appId)) throw new Error('アプリIDが不正です。');
  if (Object.values(m.apps).some((x) => String(x.appId) === String(appId))) throw new Error('そのアプリIDは別の項目で使用されています。');
  const s = await client.request('GET', '/k/v1/preview/app/settings.json', { app: String(appId) });
  const mark = D.marker(m.environmentId, key);
  if (s.name !== a.name) throw new Error('指定したアプリの名前が、この環境用に予約した名前と一致しません。');
  if (s.description && !String(s.description).includes(mark)) throw new Error('指定したアプリは別のアプリです。');
  const fields = await client.request('GET', '/k/v1/preview/app/form/fields.json', { app: String(appId) });
  const custom = Object.values(fields.properties || {}).filter((f) => !D.SYSTEM.has(f.type));
  if (custom.length) throw new Error('指定したアプリには既にフィールドがあるため、作成直後のアプリとして復旧できません。');
  a.appId = String(appId);
  a.status = 'created';
  a.marked = String(s.description || '').includes(mark);
  saveMapping(dir, m);
  return m;
}

module.exports = {
  mappingPath, validateMapping, loadMapping, saveMapping, markdown, listApps,
  assertOwned, compareFields, mappedId, expectedFields, verifyApp, plan,
  build, verifyAll, recover
};
