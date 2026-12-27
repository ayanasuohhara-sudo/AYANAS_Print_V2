'use strict';

const C = require('./common');
const D = require('./definitions');
const B = require('./build');

// 既存JavaScriptが表示場所として使うスペース要素。
const SPACES = {
  '16': [
    { elementId: 'customer_search_space', width: '117', height: '66' },
    { elementId: 'client_kana_space', width: '120', height: '66' }
  ],
  '19': [{ elementId: 'import_button', width: '117', height: '66' }],
  '30': [{ elementId: 'complete_register_space', width: '117', height: '66' }],
  '34': [
    { elementId: 'message_space', width: '117', height: '66' },
    { elementId: 'location_inbound_space', width: '117', height: '66' }
  ],
  '84': [{ elementId: 'internal_work_space', width: '205', height: '66' }]
};

function spaceIds(layout) {
  const ids = new Set();
  const walk = (items) => {
    for (const x of items || []) {
      if (x.type === 'SPACER' && x.elementId) ids.add(x.elementId);
      walk(x.fields);
      walk(x.layout);
    }
  };
  walk(layout);
  return ids;
}

function missing(layout, key) {
  const ids = spaceIds(layout);
  return (SPACES[key] || []).filter((s) => !ids.has(s.elementId));
}

function plan(dir) {
  const m = B.loadMapping(dir);
  return {
    mode: 'dry-run',
    host: m.host,
    apps: Object.keys(SPACES).filter((k) => m.apps[k]).map((k) => ({
      source: D.sourceLabel(k), appId: m.apps[k].appId,
      spaces: SPACES[k].map((s) => s.elementId)
    }))
  };
}

async function apply(client, dir, log = () => {}) {
  const m = B.loadMapping(dir);
  B.validateMapping(m, client.host);
  const results = [];
  for (const key of Object.keys(SPACES)) {
    if (!m.apps[key]) continue;
    await B.assertOwned(client, m, key);
    const app = B.mappedId(m, key);
    const live = await client.request('GET', '/k/v1/app/form/layout.json', { app });
    const preview = await client.request('GET', '/k/v1/preview/app/form/layout.json', { app });
    if (JSON.stringify(live.layout) !== JSON.stringify(preview.layout)) {
      throw new Error(`${D.sourceLabel(key)} に未反映のレイアウト変更があります。上書きせず停止しました。`);
    }
    const add = missing(preview.layout, key);
    if (add.length) {
      const layout = C.clone(preview.layout);
      // 操作画面を開きやすいよう、先頭に追加する。既存フィールドの配置は保持する。
      layout.unshift(...add.map((s) => ({
        type: 'ROW',
        fields: [{ type: 'SPACER', elementId: s.elementId, size: { width: s.width, height: s.height } }]
      })));
      const body = { app, layout };
      if (preview.revision != null) body.revision = preview.revision;
      await client.request('PUT', '/k/v1/preview/app/form/layout.json', body);
      await client.deploy(app);
    }
    const after = await client.request('GET', '/k/v1/app/form/layout.json', { app });
    const rest = missing(after.layout, key);
    if (rest.length) throw new Error(`${D.sourceLabel(key)} のスペース要素を確認できません: ${rest.map((s) => s.elementId).join(', ')}`);
    log(`レイアウト確認済み: ${D.sourceLabel(key)} -> ${app}`);
    results.push({ source: D.sourceLabel(key), appId: app, added: add.map((s) => s.elementId) });
  }
  return results;
}

module.exports = { SPACES, spaceIds, plan, apply };
