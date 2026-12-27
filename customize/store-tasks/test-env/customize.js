'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const C = require('./common');
const D = require('./definitions');
const B = require('./build');
const R = require('./rewrite');

const STAGES = ['existing', 'estimates', 'price', 'disabled'];
const NEW_JS = ['store_tasks_config.js', 'store_tasks_engine.js', 'store_tasks_estimates.js', 'store_tasks_api.js', 'store_tasks_ui.js'];

function normalizeStage(stage) {
  const aliases = {
    'existing-only': 'existing',
    'new': 'estimates',
    'no-price': 'estimates',
    'with-price': 'price'
  };
  const s = aliases[stage] || stage || 'existing';
  if (!STAGES.includes(s)) throw new Error('--stage は existing、estimates、price、disabled のいずれかを指定してください。');
  return s;
}

function appMap(m) {
  const out = {};
  for (const [k, a] of Object.entries(m.apps)) {
    if (!a.appId || !a.published || a.status !== 'verified') {
      throw new Error(`構築が完了していないアプリがあります: ${D.sourceLabel(k)}`);
    }
    out[k] = Number(a.appId);
  }
  return out;
}

function safeJoin(root, rel) {
  const full = path.resolve(root, rel);
  if (full !== path.resolve(root) && !full.startsWith(path.resolve(root) + path.sep)) {
    throw new Error('許可されたディレクトリ外のファイルは使用できません。');
  }
  return full;
}

function readSource(entry, sourceDir, app, kind) {
  if (sourceDir) {
    const p = safeJoin(sourceDir, path.join('app' + app, 'desktop', kind, entry.name));
    if (!fs.existsSync(p)) throw new Error(`指定した保存先にカスタマイズがありません: ${p}`);
    return fs.readFileSync(p, 'utf8');
  }
  const p = safeJoin(C.ROOT, entry.source);
  const content = fs.readFileSync(p);
  if (C.sha256(content) !== entry.sha256) {
    throw new Error(`保存済みカスタマイズのSHA-256が一致しません: ${entry.source}`);
  }
  return content.toString('utf8');
}

function checkContent(content, filename) {
  const findings = R.sensitiveFindings(content);
  if (findings.length) {
    throw new Error(`公開・配布前に確認が必要な文字列があります: ${filename} ${findings.map((f) => `${f.kind}(${f.line}行)`).join(', ')}`);
  }
  C.assertNoSecrets(content);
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

function makeConfig(map, host, stage) {
  const file = path.join(D.BASE, 'store_tasks_config.js');
  const src = fs.readFileSync(file, 'utf8');
  const sandbox = { module: { exports: {} } };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: file, timeout: 1000 });
  const config = C.clone(sandbox.AYANAS_StoreTasksConfig || sandbox.module.exports);
  const known = {
    order: '16', delivery: '19', customer: '96', portal: '87', calendar: '92',
    invoice: '35', payment: '97', corporatePayment: '21',
    tasks: 'tasks', history: 'history', estimates: 'estimates', settings: 'settings'
  };
  for (const [name, value] of Object.entries(config.APPS || {})) {
    if (known[name]) {
      const k = known[name];
      config.APPS[name] = map[k] == null ? null : map[k];
    } else if (value != null) {
      if (!Object.prototype.hasOwnProperty.call(map, String(value))) {
        throw new Error(`新機能の設定 APPS.${name} の参照先が対応表にありません。`);
      }
      config.APPS[name] = map[String(value)];
    }
  }
  for (const k of D.DEDICATED) {
    if (!config.APPS[k]) throw new Error(`専用アプリがありません: ${k}`);
  }
  config.ENABLED = stage === 'estimates' || stage === 'price';
  config.ALLOWED_HOSTS = [host];
  config.PRODUCTION_HOSTS = [...new Set([...(config.PRODUCTION_HOSTS || []), C.PRODUCTION_HOST])];
  config.FEATURES = Object.assign({}, config.FEATURES, {
    estimates: true,
    priceUpdate: stage === 'price',
    scheduledJob: false,
    lineAutomation: false
  });
  return '(function (root) {\n  \'use strict\';\n  root.AYANAS_StoreTasksConfig = '
    + JSON.stringify(config, null, 2) + ';\n})(window);\n';
}

function prepare(m, opts = {}) {
  B.validateMapping(m);
  if (opts.host && C.normalizeHost(opts.host) !== m.host) throw new Error('対応表のホストと指定した検証ホストが一致しません。');
  const stage = normalizeStage(opts.stage);
  const map = appMap(m);
  for (const k of ['87', '92', ...D.DEDICATED]) {
    if (!map[k]) throw new Error(`必要なアプリがありません: ${D.sourceLabel(k)}`);
  }
  const catalog = C.readJson(path.join(__dirname, 'customizations.json'));
  let targets = ['87', '92'];
  if (opts.regression) targets = Object.keys(catalog.apps).filter((k) => map[k]);
  if (opts.apps) {
    targets = String(opts.apps).split(',').map(D.normalizeKey).filter(Boolean);
    for (const k of targets) {
      if (!catalog.apps[k]) throw new Error(`このアプリのカスタマイズ定義はありません: ${k}`);
      if (!map[k]) throw new Error(`対象アプリが未作成です: ${D.sourceLabel(k)}`);
    }
  }

  const files = {};
  const apps = {};
  const report = [];
  const guardSource = fs.readFileSync(path.join(__dirname, 'browser-guard.js'), 'utf8');
  const measureSource = fs.readFileSync(path.join(__dirname, 'measure.js'), 'utf8');

  for (const app of targets) {
    const prefix = 'app' + app + '/';
    const entry = { appId: String(map[app]), js: [], css: [] };
    const add = (kind, name, content) => {
      const rel = prefix + name;
      if (kind === 'js') new vm.Script(content, { filename: rel });
      C.assertNoSecrets(content);
      files[rel] = content;
      entry[kind].push({ path: rel, name, sha256: C.sha256(content) });
    };
    const guardConfig = JSON.stringify({ host: m.host, apps: map });
    add('js', 'a550_test_guard.js', `window.__AYANAS_TEST_GUARD_CONFIG__ = ${guardConfig};\n${guardSource}`);
    if (!opts.noMeasure) {
      const mc = JSON.stringify({ apps: map, stage });
      add('js', 'a550_test_measure.js', `window.__AYANAS_TEST_MEASURE_CONFIG__ = ${mc};\n${measureSource}`);
    }

    for (const kind of ['js', 'css']) {
      for (const source of catalog.apps[app][kind]) {
        const content = readSource(source, opts.sourceDir, app, kind);
        checkContent(content, source.source);
        const result = kind === 'js'
          ? R.rewriteJs(content, { map, host: m.host, filename: source.name })
          : R.rewriteCss(content, { map, host: m.host });
        add(kind, source.name, kind === 'js' ? wrap(result.code) : result.code);
        if (result.changes.length) report.push({ app, file: source.name, changes: result.changes });
      }
    }

    if ((app === '87' || app === '92') && stage !== 'existing') {
      for (const name of NEW_JS) {
        const p = path.join(D.BASE, name);
        const content = fs.readFileSync(p, 'utf8');
        checkContent(content, name);
        let code;
        if (name === 'store_tasks_config.js') code = makeConfig(map, m.host, stage);
        else {
          const result = R.rewriteJs(content, { map, host: m.host, filename: name });
          code = result.code;
          if (result.changes.length) report.push({ app, file: name, changes: result.changes });
        }
        add('js', name, wrap(code));
      }
      add('css', 'store_tasks.css', fs.readFileSync(path.join(D.BASE, 'store_tasks.css'), 'utf8'));
    }
    if (entry.js.length > 30 || entry.css.length > 30) {
      throw new Error(`${D.sourceLabel(app)} のカスタマイズがkintoneの上限30ファイルを超えています。`);
    }
    apps[app] = entry;
  }

  for (const [rel, content] of Object.entries(files)) {
    let withoutDenylist = content.replace(/"PRODUCTION_HOSTS"\s*:\s*\[[^\]]*\]/g, '');
    if (rel.endsWith('/a550_test_guard.js')) {
      // ガードは本番を拒否するためだけに本番ホストを保持する。
      withoutDenylist = withoutDenylist
        .replace("var PRODUCTION = 'o5nppg7kb4ly.cybozu.com';", '')
        .replace("h.indexOf('o5nppg7kb4ly')", '');
    }
    if (C.mentionsProduction(withoutDenylist)) {
      throw new Error(`生成ファイルに本番ホストが残っています: ${rel}`);
    }
  }

  const manifest = {
    formatVersion: 1,
    kind: 'ayanas-store-tasks-test-customizations',
    host: m.host,
    environmentId: m.environmentId,
    stage,
    mappingHash: C.sha256(JSON.stringify(map)),
    apps,
    rewrites: report
  };
  return { manifest, files };
}

function outputDir(dir, stage) {
  return path.join(dir, 'generated', normalizeStage(stage));
}

function generate(m, dir, opts = {}) {
  const p = prepare(m, opts);
  const out = outputDir(dir, p.manifest.stage);
  for (const [rel, content] of Object.entries(p.files)) C.atomicWrite(safeJoin(out, rel), content);
  C.writeJson(path.join(out, 'manifest.json'), p.manifest);
  return { ...p, out };
}

function loadGenerated(m, dir, stage) {
  const out = outputDir(dir, stage);
  const file = path.join(out, 'manifest.json');
  if (!fs.existsSync(file)) throw new Error('生成済みカスタマイズがありません。先にgenerateを実行してください。');
  const manifest = C.readJson(file);
  if (manifest.kind !== 'ayanas-store-tasks-test-customizations'
    || manifest.host !== m.host || manifest.environmentId !== m.environmentId
    || manifest.stage !== normalizeStage(stage)
    || manifest.mappingHash !== C.sha256(JSON.stringify(appMap(m)))) {
    throw new Error('生成済みカスタマイズが現在の対応表と一致しません。再生成してください。');
  }
  const files = {};
  for (const [app, entry] of Object.entries(manifest.apps)) {
    if (!m.apps[app] || String(m.apps[app].appId) !== String(entry.appId)) throw new Error('配布先アプリが対応表と一致しません。');
    for (const kind of ['js', 'css']) {
      if (entry[kind].length > 30) throw new Error('カスタマイズのファイル数が上限を超えています。');
      for (const f of entry[kind]) {
        const content = fs.readFileSync(safeJoin(out, f.path), 'utf8');
        if (C.sha256(content) !== f.sha256) throw new Error(`生成後に変更されたファイルがあります: ${f.path}`);
        files[f.path] = content;
      }
    }
  }
  return { manifest, files, out };
}

async function remoteFiles(client, list) {
  const out = [];
  for (const item of list || []) {
    if (item.type !== 'FILE' || !item.file) {
      out.push({ type: item.type, url: item.url || '' });
      continue;
    }
    const content = await client.request('GET', '/k/v1/file.json', { fileKey: item.file.fileKey }, { raw: true });
    out.push({ name: item.file.name, sha256: C.sha256(content) });
  }
  return out;
}

function expectedList(list) {
  return (list || []).map((f) => ({ name: f.name, sha256: f.sha256 }));
}
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

async function readRemote(client, app, preview) {
  const r = await client.request('GET', preview ? '/k/v1/preview/app/customize.json' : '/k/v1/app/customize.json', { app });
  return {
    revision: r.revision,
    scope: r.scope,
    js: await remoteFiles(client, r.desktop && r.desktop.js),
    css: await remoteFiles(client, r.desktop && r.desktop.css),
    mobileJs: await remoteFiles(client, r.mobile && r.mobile.js),
    mobileCss: await remoteFiles(client, r.mobile && r.mobile.css)
  };
}

function matches(remote, entry) {
  return same(remote.js, expectedList(entry.js)) && same(remote.css, expectedList(entry.css))
    && remote.mobileJs.length === 0 && remote.mobileCss.length === 0;
}
function empty(remote) {
  return !remote.js.length && !remote.css.length && !remote.mobileJs.length && !remote.mobileCss.length;
}

async function deploy(client, dir, opts = {}, log = () => {}) {
  const m = await B.verifyAll(client, dir);
  const generated = loadGenerated(m, dir, opts.stage);
  const stateFile = path.join(dir, 'customization-state.json');
  const state = fs.existsSync(stateFile) ? C.readJson(stateFile)
    : { environmentId: m.environmentId, host: m.host, apps: {} };
  if (state.environmentId !== m.environmentId || state.host !== client.host) {
    throw new Error('カスタマイズ配布記録が現在の検証環境と一致しません。');
  }
  const save = () => C.writeJson(stateFile, state);
  const scope = opts.adminOnly ? 'ADMIN' : 'ALL';

  // すべての配布先を先に確認し、不明なカスタマイズを上書きしない。
  for (const [app, entry] of Object.entries(generated.manifest.apps)) {
    await B.assertOwned(client, m, app);
    const previous = state.apps[app] || {};
    for (const preview of [false, true]) {
      const remote = await readRemote(client, entry.appId, preview);
      const known = empty(remote) || matches(remote, entry)
        || (previous.deployed && matches(remote, previous.deployed))
        || (previous.pending && matches(remote, previous.pending))
        || (previous.earlier || []).some((e) => matches(remote, e));
      if (!known) throw new Error(`${D.sourceLabel(app)} にこのツールで管理していないカスタマイズがあります。上書きせず停止しました。`);
    }
  }

  for (const [app, entry] of Object.entries(generated.manifest.apps)) {
    const id = entry.appId;
    const previous = state.apps[app] || {};
    const live = await readRemote(client, id, false);
    const preview = await readRemote(client, id, true);
    if (matches(live, entry) && matches(preview, entry) && live.scope === scope && preview.scope === scope) {
      state.apps[app] = { deployed: entry, stage: generated.manifest.stage };
      save();
      log(`配布済み: ${D.sourceLabel(app)}`);
      continue;
    }

    state.apps[app] = {
      deployed: previous.deployed || null,
      pending: entry,
      earlier: [...(previous.earlier || []), ...(previous.pending ? [previous.pending] : [])]
    };
    save();

    if (!matches(preview, entry) || preview.scope !== scope) {
      const desktop = { js: [], css: [] };
      for (const kind of ['js', 'css']) {
        for (const f of entry[kind]) {
          const uploaded = await client.request('POST', '/k/v1/file.json', null, {
            file: { name: f.name, content: generated.files[f.path] }
          });
          if (!uploaded.fileKey) throw new Error(`ファイルをアップロードできません: ${f.path}`);
          desktop[kind].push({ type: 'FILE', file: { fileKey: uploaded.fileKey } });
        }
      }
      const body = { app: id, scope, desktop, mobile: { js: [], css: [] } };
      if (preview.revision != null) body.revision = preview.revision;
      await client.request('PUT', '/k/v1/preview/app/customize.json', body);
    }
    await client.deploy(id);
    const after = await readRemote(client, id, false);
    if (!matches(after, entry) || after.scope !== scope) {
      throw new Error(`配布後のカスタマイズを確認できません: ${D.sourceLabel(app)}`);
    }
    state.apps[app] = { deployed: entry, stage: generated.manifest.stage };
    save();
    log(`配布完了: ${D.sourceLabel(app)} -> ${id}`);
  }
  return generated.manifest;
}

module.exports = { STAGES, normalizeStage, prepare, generate, loadGenerated, deploy, makeConfig, outputDir };
