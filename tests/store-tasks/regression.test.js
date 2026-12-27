'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

const repo = path.resolve(__dirname, '../..');
const base = path.join(repo, 'customize/store-tasks');
const hashes = require(path.join(base, 'baseline-sha256.json'));

test('T20 App87・App92の基準ファイルは取得した本番ファイルと一致する', () => {
  for (const [rel, hash] of Object.entries(hashes)) {
    const b = fs.readFileSync(path.join(base, 'baseline', rel));
    assert.equal(crypto.createHash('sha256').update(b).digest('hex'), hash, rel);
    const [app, name] = rel.split('/');
    if (app === 'app92') {
      assert.deepEqual(fs.readFileSync(path.join(repo, 'customize/app92', name)), b, name);
    }
  }
});

test('既定の無効状態では画面とイベントに何も追加しない', () => {
  let touched = false;
  const window = {
    document: new Proxy({}, { get() { touched = true; throw new Error('document accessed'); } })
  };
  const context = {
    window,
    document: window.document,
    kintone: { events: { on() { touched = true; } } },
    console
  };
  vm.createContext(context);
  for (const f of ['store_tasks_config.js', 'store_tasks_engine.js', 'store_tasks_api.js', 'store_tasks_ui.js']) {
    vm.runInContext(fs.readFileSync(path.join(base, f), 'utf8'), context, { filename: f });
  }
  assert.equal(touched, false);
});

test('専用4アプリの定義を出力でき、見積りアプリは未接続である', () => {
  const { fieldsFor, initialSettings } = require(path.join(base, 'export_schema.js'));
  for (const k of ['tasks', 'history', 'estimates', 'settings']) {
    const fields = fieldsFor(k);
    assert.ok(Object.values(fields).some((f) => f.unique && f.required), k);
  }
  assert.equal(require(path.join(base, 'schema.json')).apps.estimates.connected, false);
  assert.equal(initialSettings('admin').st_initialized.value, '未実施');
});
