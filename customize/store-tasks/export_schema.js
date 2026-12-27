'use strict';
// kintoneのフィールド追加APIに渡せる定義を標準出力する。通信は行わない。
const fs = require('fs');
const path = require('path');
const schema = JSON.parse(fs.readFileSync(path.join(__dirname, 'schema.json'), 'utf8'));
const E = require('./store_tasks_engine');

function fieldsFor(key) {
  const app = schema.apps[key];
  if (!app) throw new Error('不明なアプリです: ' + key);
  const properties = {};
  for (const [code, [type, label, flag]] of Object.entries(app.fields)) {
    properties[code] = { type, code, label };
    if (flag === 'unique') {
      properties[code].unique = true;
      properties[code].required = true;
    }
  }
  return properties;
}

function initialSettings(adminCode) {
  if (!adminCode) throw new Error('管理者のログイン名を指定してください。');
  return {
    st_setting_key: { value: 'A550' },
    st_settings_json: { value: JSON.stringify(E.validateSettings(Object.assign({}, E.DEFAULT_SETTINGS, { admins: [adminCode] }))) },
    st_initialized: { value: '未実施' }
  };
}

module.exports = { fieldsFor, initialSettings };

if (require.main === module) {
  const [key, admin] = process.argv.slice(2);
  if (!key) {
    const out = {};
    for (const k of Object.keys(schema.apps)) out[k] = { name: schema.apps[k].name, properties: fieldsFor(k) };
    console.log(JSON.stringify(out, null, 2));
  } else if (key === 'initial-settings') {
    console.log(JSON.stringify(initialSettings(admin), null, 2));
  } else {
    console.log(JSON.stringify({ name: schema.apps[key] && schema.apps[key].name, properties: fieldsFor(key) }, null, 2));
  }
}
