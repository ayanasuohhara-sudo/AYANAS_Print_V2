'use strict';

const path = require('path');
const fs = require('fs');
const C = require('./common');
const B = require('./build');

const STAFF = {
  8: 'V', 11: 'V', 13: 'V', 14: 'V', 23: 'V', 26: 'V',
  87: 'V', 92: 'V',
  16: 'VAE', 19: 'VAE', 27: 'VAE', 96: 'VAE', 97: 'VAE',
  21: 'V', 35: 'V', 95: 'VE',
  30: 'VA', 34: 'VA', 84: 'VA',
  tasks: 'VAE', estimates: 'VAE', history: 'VA', settings: 'V'
};
const PROTECTED = ['tasks', 'history', 'estimates'];

function plan(dir) {
  const m = B.loadMapping(dir);
  return {
    mode: 'dry-run', host: m.host,
    apps: Object.keys(m.apps).filter((k) => STAFF[k]).map((k) => ({
      source: k, appId: m.apps[k].appId, everyone: STAFF[k],
      deletion: PROTECTED.includes(k) ? '管理者を含む全利用者で禁止' : '作成者と管理者のみ'
    }))
  };
}

function desired(key, current) {
  const p = STAFF[key];
  const creator = current.find((r) => r.entity && r.entity.type === 'CREATOR');
  if (!creator) throw new Error(`${key} の作成者権限を確認できません。`);
  const everyone = {
    entity: { type: 'GROUP', code: 'everyone' }, includeSubs: false,
    appEditable: false, recordViewable: p.includes('V'), recordAddable: p.includes('A'),
    recordEditable: p.includes('E'), recordDeletable: false,
    recordImportable: false, recordExportable: false
  };
  const out = current.map((r) => {
    const copy = C.clone(r);
    if (copy.entity.type === 'GROUP' && copy.entity.code === 'everyone') return everyone;
    if (PROTECTED.includes(key)) copy.recordDeletable = false;
    else if (copy.entity.type !== 'CREATOR' && !(copy.entity.type === 'GROUP' && copy.entity.code === 'Administrators')) {
      copy.recordDeletable = false;
    }
    return copy;
  });
  if (!current.some((r) => r.entity.type === 'GROUP' && r.entity.code === 'everyone')) out.push(everyone);
  return out;
}

function normalize(rights) {
  return rights.map((r) => {
    const o = { entity: { type: r.entity.type, code: r.entity.code || null }, includeSubs: String(!!r.includeSubs && r.includeSubs !== 'false') };
    for (const k of ['appEditable', 'recordViewable', 'recordAddable', 'recordEditable', 'recordDeletable', 'recordImportable', 'recordExportable']) {
      o[k] = r[k] === true || r[k] === 'true';
    }
    return o;
  });
}
const same = (a, b) => JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));

async function apply(client, dir, log = () => {}) {
  const m = B.loadMapping(dir);
  B.validateMapping(m, client.host);
  if (client.host === C.PRODUCTION_HOST) throw new Error('本番環境の権限は変更できません。');
  const changes = [];
  for (const key of Object.keys(m.apps)) {
    if (!STAFF[key]) continue;
    await B.assertOwned(client, m, key);
    const app = B.mappedId(m, key);
    const live = await client.request('GET', '/k/v1/app/acl.json', { app });
    const preview = await client.request('GET', '/k/v1/preview/app/acl.json', { app });
    if (!same(live.rights, preview.rights)) throw new Error(`${key} に未反映の権限変更があります。上書きせず停止しました。`);
    changes.push({ key, app, before: live, after: desired(key, live.rights) });
  }
  const changed = changes.filter((c) => !same(c.before.rights, c.after));
  if (changed.length) {
    const file = path.join(dir, `permissions-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    C.writeJson(file, { host: client.host, apps: changed.map((c) => ({ key: c.key, app: c.app, acl: c.before })) });
    fs.chmodSync(file, 0o600);
    log(`変更前の権限を保存しました: ${file}`);
  }
  for (const c of changed) {
    const body = { app: c.app, rights: c.after };
    if (c.before.revision != null) body.revision = c.before.revision;
    await client.request('PUT', '/k/v1/preview/app/acl.json', body);
    await client.deploy(c.app);
    log(`権限を反映しました: ${c.key} -> ${c.app}`);
  }
  const result = [];
  for (const c of changes) {
    const live = await client.request('GET', '/k/v1/app/acl.json', { app: c.app });
    if (!same(live.rights, c.after)) throw new Error(`${c.key} の権限が設定内容と一致しません。`);
    result.push({
      source: c.key, appId: c.app, changed: changed.includes(c),
      deletionAllowed: live.rights.filter((r) => r.recordDeletable === true || r.recordDeletable === 'true')
        .map((r) => r.entity.type === 'CREATOR' ? 'CREATOR' : r.entity.type)
    });
  }
  return result;
}

module.exports = { STAFF, PROTECTED, plan, desired, apply };
