#!/usr/bin/env node
'use strict';

const path = require('path');
const C = require('./common');
const D = require('./definitions');
const B = require('./build');
const S = require('./seed');
const U = require('./customize');

const HELP = `A550 店舗対応タスク管理 検証環境ツール

node customize/store-tasks/test-env/cli.js <command> [options]

  build       アプリを作成（既定は通信しないdry-run）
  verify      作成済みアプリとフィールドを確認
  seed        架空データを登録 --phase initial|post|performance
  generate    検証用JavaScript/CSSをローカルに生成
  deploy      生成済みJavaScript/CSSを検証環境へ配布
  layout      既存JavaScriptが使うスペース要素をフォームに追加
  permissions 検証アプリの権限を設定し、タスク・連絡履歴・見積りの削除を禁止
  recover     作成結果が不明なアプリを復旧 --key <元アプリ> --app-id <検証ID>
  extract     保存済みメタデータから公開用フィールド定義を作成 --meta-dir <dir> --apps-file <file>
  list        標準アプリと追加可能なアプリを表示

共通:
  --state-dir <dir>       対応表と生成物の保存先（既定: customize/store-tasks/test-env/.local）
  --host <host>           検証ホスト
  --confirm-host <host>   同じ検証ホストを再指定
  --apply                 実際に通信して実行する
  --dry-run               通信しない（既定）

build:
  --space <id>            非公開スペースID
  --thread <id>           スレッドID（省略時はスペースの既定スレッド）
  --without-space         スペースを使わずに作成
  --without-app21         App21を作成しない
  --with-app21            既存環境にApp21を追加
  --include 95,86         追加アプリ。allですべての追加アプリ

seed:
  --date YYYY-MM-DD
  --count 501             performanceの件数
  --restore-missing       削除された架空データを再登録

generate / deploy:
  --stage existing|estimates|price|disabled
  --regression            既存機能の回帰試験用カスタマイズも含める
  --apps 87,92            対象アプリを指定
  --source-dir <dir>      別途保存した既存カスタマイズを使用
  --no-measure            計測ヘルパーを含めない
  --admin-only            配布時にアプリ管理者だけに適用
`;

const BOOL = new Set(['apply', 'dry-run', 'without-space', 'without-app21', 'with-app21', 'regression', 'no-measure', 'admin-only', 'help']);
const VALUES = new Set(['state-dir', 'host', 'confirm-host', 'space', 'thread', 'include', 'phase', 'date', 'count', 'stage', 'apps', 'source-dir', 'key', 'app-id', 'meta-dir', 'apps-file', 'out']);
BOOL.add('restore-missing');

function parseArgs(argv) {
  const opts = {};
  let command = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      if (command) throw new Error(`余分な引数があります: ${arg}`);
      command = arg;
      continue;
    }
    const eq = arg.indexOf('=');
    const name = arg.slice(2, eq < 0 ? undefined : eq);
    const camel = name.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
    if (BOOL.has(name)) {
      if (eq >= 0) throw new Error(`--${name} に値は指定できません。`);
      opts[camel] = true;
    } else if (VALUES.has(name)) {
      let value;
      if (eq >= 0) value = arg.slice(eq + 1);
      else {
        value = argv[i + 1];
        i += 1;
      }
      if (value == null || value === '' || value.startsWith('--')) throw new Error(`--${name} の値がありません。`);
      if (Object.prototype.hasOwnProperty.call(opts, camel)) throw new Error(`--${name} が重複しています。`);
      opts[camel] = value;
    } else {
      throw new Error(`不明なオプションです: --${name}`);
    }
  }
  if (opts.apply && opts.dryRun) throw new Error('--apply と --dry-run は同時に指定できません。');
  if (opts.withoutApp21 && opts.withApp21) throw new Error('--without-app21 と --with-app21 は同時に指定できません。');
  return { command, opts };
}

async function main(argv, deps = {}) {
  const print = deps.print || ((s) => console.log(C.redact(s)));
  const log = (s) => print(s);
  const output = (v) => print(JSON.stringify(v, null, 2));
  const { command, opts } = parseArgs(argv);
  if (!command || command === 'help' || opts.help) {
    print(HELP);
    return;
  }
  const dir = path.resolve(opts.stateDir || C.DEFAULT_STATE);

  if (opts.host) C.normalizeHost(opts.host);
  if (opts.confirmHost) C.normalizeHost(opts.confirmHost);
  if (opts.host && opts.confirmHost && C.normalizeHost(opts.host) !== C.normalizeHost(opts.confirmHost)) {
    throw new Error('--host と --confirm-host が一致しません。');
  }

  if (command === 'list') {
    const defs = D.loadDefinitions();
    output({
      standard: D.MAIN.map((k) => ({ key: k, name: defs[k].name })),
      optional: Object.keys(D.OPTIONAL).map((k) => ({ key: k, name: defs[k] && defs[k].name, available: !!defs[k], purpose: D.OPTIONAL[k] }))
    });
    return;
  }

  if (command === 'extract') {
    if (!opts.metaDir) throw new Error('--meta-dir を指定してください。');
    const data = D.extractMetadata(path.resolve(opts.metaDir), opts.appsFile && path.resolve(opts.appsFile));
    if (!opts.out) {
      output(data);
    } else {
      C.writeJson(path.resolve(opts.out), data);
      log(`保存しました: ${path.resolve(opts.out)}`);
    }
    return;
  }

  if (command === 'generate') {
    const m = B.loadMapping(dir);
    const stage = U.normalizeStage(opts.stage);
    const result = U.generate(m, dir, opts);
    output({
      mode: 'local-generation',
      stage,
      host: m.host,
      output: result.out,
      apps: Object.fromEntries(Object.entries(result.manifest.apps).map(([k, a]) => [k, {
        appId: a.appId, js: a.js.map((f) => f.path), css: a.css.map((f) => f.path)
      }]))
    });
    return;
  }

  if (command === 'layout' && !opts.apply) {
    output(require('./layout').plan(dir));
    return;
  }

  if (!['build', 'verify', 'seed', 'deploy', 'recover', 'layout', 'permissions'].includes(command)) {
    throw new Error(`不明なコマンドです: ${command}`);
  }

  if (!opts.apply) {
    if (command === 'build') {
      const p = B.plan(opts, dir);
      const ids = {};
      p.keys.forEach((k, i) => { ids[k] = `<${D.sourceLabel(k)}の検証ID>`; });
      output({
        mode: 'dry-run',
        host: opts.host ? C.normalizeHost(opts.host) : null,
        count: p.keys.length,
        apps: p.keys.map((k) => {
          const existing = p.mapping && p.mapping.apps[k];
          return {
            source: D.sourceLabel(k),
            name: existing ? existing.name : D.appBaseName(k, p.defs[k]),
            action: existing ? 'resume' : 'create',
            create: { method: 'POST', path: '/k/v1/preview/app.json' },
            fields: D.remapFields(p.defs[k].properties, (source) => ids[source])
          };
        })
      });
    } else if (command === 'permissions') {
      output(require('./permissions').plan(dir));
    } else if (command === 'seed') {
      output(S.dryRun(dir, opts));
    } else if (command === 'deploy') {
      const m = B.loadMapping(dir);
      if (opts.host) B.validateMapping(m, C.normalizeHost(opts.host));
      const g = U.loadGenerated(m, dir, opts.stage);
      output({ mode: 'dry-run', host: m.host, stage: g.manifest.stage, apps: g.manifest.apps });
    } else {
      const m = B.loadMapping(dir);
      if (opts.host) B.validateMapping(m, C.normalizeHost(opts.host));
      output({ mode: 'dry-run', command, host: m.host, apps: m.apps });
    }
    return;
  }

  const host = C.confirmHost(opts);
  const existing = B.loadMapping(dir, false);
  if (existing) B.validateMapping(existing, host);
  const client = C.createClient(opts, deps);
  const release = C.acquireLock(dir);
  try {
    if (command === 'build') {
      const m = await B.build(client, dir, opts, log);
      output({ result: 'ok', host, apps: Object.keys(m.apps).length, mapping: B.mappingPath(dir), requests: client.stats.requests });
    } else if (command === 'verify') {
      const m = await B.verifyAll(client, dir);
      B.saveMapping(dir, m);
      output({ result: 'ok', host, apps: Object.keys(m.apps).length, requests: client.stats.requests });
    } else if (command === 'seed') {
      const r = await S.seed(client, dir, opts, { env: deps.env || process.env, log });
      output({ result: 'ok', phase: r.phase, created: r.created, existing: r.existing, skippedDeleted: r.skippedDeleted, requests: client.stats.requests });
    } else if (command === 'deploy') {
      const r = await U.deploy(client, dir, opts, log);
      output({ result: 'ok', host, stage: r.stage, requests: client.stats.requests });
    } else if (command === 'layout') {
      const r = await require('./layout').apply(client, dir, log);
      output({ result: 'ok', host, apps: r, requests: client.stats.requests });
    } else if (command === 'permissions') {
      const r = await require('./permissions').apply(client, dir, log);
      output({ result: 'ok', host, apps: r, requests: client.stats.requests });
    } else if (command === 'recover') {
      if (!opts.key || !opts.appId) throw new Error('--key と --app-id を指定してください。');
      await B.recover(client, dir, opts.key, opts.appId);
      output({ result: 'ok', message: '対応表に復旧しました。buildを再実行してください。' });
    }
  } finally {
    release();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(C.redact(e && e.message ? e.message : String(e)));
    process.exitCode = 1;
  });
}

module.exports = { main, parseArgs };
