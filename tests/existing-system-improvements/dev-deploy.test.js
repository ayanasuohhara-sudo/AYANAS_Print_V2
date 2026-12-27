'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('../../customize/existing-system-improvements/dev-deploy');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const clone = (x) => JSON.parse(JSON.stringify(x));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'existing-improvements-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = new Map();
  let seq = 0;
  const upload = (name, content) => {
    const fileKey = 'key-' + (++seq);
    files.set(fileKey, { name, content: Buffer.from(content) });
    return { type: 'FILE', file: { fileKey, name } };
  };
  const apps = {};
  const make = (js) => ({
    revision: '1', scope: 'ALL',
    desktop: { js: js.map((n) => upload(n, '// original ' + n)), css: [upload('style.css', '/* css */')] },
    mobile: { js: [], css: [] },
  });
  for (const [app, target] of Object.entries(D.BASE.apps)) {
    let names = ['a550_test_guard.js', ...Object.keys(target.files), 'other_existing.js'];
    if (app === '19') {
      names = ['a550_test_guard.js', 'delivery_completion_guard.js', 'delivery_additional_item_guard.js', 'additional_item_engine.js', 'other_existing.js'];
    }
    const c = make(names);
    apps[target.devAppId] = { name: target.name, live: c, preview: clone(c), pendingFields: false };
    for (const name of Object.keys(target.files)) {
      const original = target.files[name].developmentSha256;
      target.files[name].developmentSha256 = sha('// original ' + name);
      t.after(() => { target.files[name].developmentSha256 = original; });
    }
  }
  for (const id of ['5', '6', '7', '8', '9', '10', '17']) {
    const c = make(['protected.js']);
    apps[id] = { name: 'protected', live: c, preview: clone(c) };
  }
  const writes = [];
  const client = {
    async request(method, endpoint, data, options = {}) {
      if (method === 'GET') {
        if (endpoint === '/k/v1/app.json') return { appId: data.id, name: apps[data.id].name };
        if (endpoint === '/k/v1/file.json') {
          assert.equal(options.raw, true);
          return files.get(data.fileKey).content;
        }
        const a = apps[String(data.app)];
        const preview = endpoint.includes('/preview/');
        if (endpoint.endsWith('/customize.json')) return clone(preview ? a.preview : a.live);
        return { revision: '1', pending: preview && a.pendingFields ? true : false };
      }
      writes.push({ method, endpoint, data: clone(data) });
      assert.equal(endpoint, '/k/v1/preview/app/customize.json');
      const a = apps[String(data.app)];
      const next = clone(data);
      for (const p of ['desktop', 'mobile']) {
        for (const k of ['js', 'css']) {
          for (const f of next[p][k]) {
            if (f.type === 'FILE') f.file.name = files.get(f.file.fileKey).name;
          }
        }
      }
      delete next.app;
      next.revision = String(Number(a.preview.revision) + 1);
      a.preview = next;
      return { revision: next.revision };
    },
    async upload(name, content) {
      writes.push({ method: 'POST', endpoint: '/k/v1/file.json', name });
      return { fileKey: upload(name, content).file.fileKey };
    },
    async deploy(id) {
      writes.push({ method: 'POST', endpoint: '/k/v1/preview/app/deploy.json', id });
      apps[id].live = clone(apps[id].preview);
    },
  };
  const names = (id) => apps[id].live.desktop.js.map((f) => f.file.name);
  const content = (id, name) => {
    const f = apps[id].live.desktop.js.find((x) => x.file.name === name);
    return files.get(f.file.fileKey).content.toString('utf8');
  };
  return { dir, client, apps, writes, names, content, upload };
}

const quiet = () => {};

test('開発環境ツール: バックアップ、確認、反映、検証、復旧を対象アプリだけで行う', async (t) => {
  const f = fixture(t);
  const before = clone(f.apps);
  await D.backup(f.client, f.dir);
  assert.equal(f.writes.length, 0);
  assert.ok(fs.existsSync(path.join(f.dir, 'backup.json')));

  await D.deploy(f.client, f.dir, false, quiet);
  assert.equal(f.writes.length, 0);

  await D.deploy(f.client, f.dir, true, quiet);
  await D.verify(f.client, f.dir, quiet);
  assert.deepEqual(f.names('13'), [
    'a550_test_guard.js', 'delivery_completion_guard.js', 'additional_item_engine.js',
    'delivery_additional_item_guard.js', 'other_existing.js',
  ]);
  assert.equal(f.content('12', 'additional_item_engine.js'), f.content('13', 'additional_item_engine.js'));
  assert.equal(f.content('12', 'additional_item_engine.js'), f.content('23', 'additional_item_engine.js'));
  assert.match(f.content('12', 'additional_item_engine.js'), /outsourceProcessing: 21,/);
  for (const id of ['5', '6', '7', '8', '9', '10', '17']) assert.deepEqual(f.apps[id], before[id]);

  const writeCount = f.writes.length;
  await D.restore(f.client, f.dir, false, quiet);
  assert.equal(f.writes.length, writeCount);
  await D.restore(f.client, f.dir, true, quiet);
  for (const target of Object.values(D.BASE.apps)) {
    for (const item of before[target.devAppId].live.desktop.js) {
      assert.equal(f.content(target.devAppId, item.file.name), '// original ' + item.file.name);
    }
    assert.deepEqual(f.names(target.devAppId), before[target.devAppId].live.desktop.js.map((x) => x.file.name));
  }
});

test('開発環境ツール: 未公開の設定変更があれば反映しない', async (t) => {
  const f = fixture(t);
  f.apps['12'].pendingFields = true;
  await D.backup(f.client, f.dir);
  await assert.rejects(D.deploy(f.client, f.dir, true, quiet), /未公開の設定変更/);
  assert.equal(f.writes.length, 0);
});

test('開発環境ツール: バックアップ後の変更や不明なファイルを上書きしない', async (t) => {
  const f = fixture(t);
  await D.backup(f.client, f.dir);
  const changed = f.upload('other_existing.js', '// changed by another worker');
  for (const state of ['live', 'preview']) {
    const list = f.apps['18'][state].desktop.js;
    list[list.length - 1] = clone(changed);
  }
  await assert.rejects(D.deploy(f.client, f.dir, true, quiet), /バックアップ後に変更/);
  assert.equal(f.writes.length, 0);
  await assert.rejects(D.backup(f.client, f.dir), /空ではありません/);
});

test('開発環境ツール: 反映後に別の変更があった場合は復旧で上書きしない', async (t) => {
  const f = fixture(t);
  await D.backup(f.client, f.dir);
  await D.deploy(f.client, f.dir, true, quiet);
  const changed = f.upload('other_existing.js', '// later change');
  for (const state of ['live', 'preview']) {
    const list = f.apps['20'][state].desktop.js;
    list[list.length - 1] = clone(changed);
  }
  const count = f.writes.length;
  await assert.rejects(D.restore(f.client, f.dir, true, quiet), /今回の反映以外の変更/);
  assert.equal(f.writes.length, count);
});

test('開発環境ツール: 本番ホストを指定した場合は接続前に停止する', () => {
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'existing-improvements-'));
  try {
    const r = spawnSync(process.execPath, [
      path.resolve(__dirname, '../../customize/existing-system-improvements/dev-deploy.js'),
      'deploy', '--dir', dir, '--host', 'o5nppg7kb4ly.cybozu.com',
      '--confirm-host', 'o5nppg7kb4ly.cybozu.com', '--apply',
    ], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /yiuhe8puze3j\.cybozu\.com を指定してください/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
