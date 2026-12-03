'use strict';

/**
 * App82 月別請求売上 v1.8.0 本番反映
 * - 反映前に現行本番をバックアップ
 * - AR系・engine・monthly_engine・money は現行本番を維持
 * - config / invoice_sales_engine / desktop / css をローカル反映
 * - invoice_sales_engine は money / desktop より前
 * - 検証失敗時はバックアップから復旧
 *
 *   node scripts/_app82_invoice_sales_v180_prod_deploy.js
 */

const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const SUB = 'o5nppg7kb4ly';
const CDP_PORT = Number(process.env.CDP_PORT || 9399);
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const BACKUP = path.join(ROOT, 'customize/backups', 'app82_invoice_sales_v180_prod_' + STAMP);
const WORK = path.join(ROOT, 'customize/backups', 'app82_invoice_sales_v180_deploy_' + STAMP);
fs.mkdirSync(BACKUP, { recursive: true });
fs.mkdirSync(path.join(BACKUP, 'files'), { recursive: true });
fs.mkdirSync(WORK, { recursive: true });

const JS_ORDER = [
  'business_dashboard_config.js',
  'ar_config.js',
  'payment_create.js',
  'ar_engine.js',
  'business_dashboard_engine.js',
  'business_dashboard_monthly_engine.js',
  'business_dashboard_invoice_sales_engine.js',
  'business_dashboard_money.js',
  'business_dashboard_desktop.js',
];
const CSS_ORDER = ['business_dashboard.css'];
const LOCAL_OVERRIDE = new Set([
  'business_dashboard_config.js',
  'business_dashboard_invoice_sales_engine.js',
  'business_dashboard_desktop.js',
  'business_dashboard.css',
]);
const KEEP_PROD = new Set([
  'ar_config.js',
  'payment_create.js',
  'ar_engine.js',
  'business_dashboard_engine.js',
  'business_dashboard_monthly_engine.js',
  'business_dashboard_money.js',
]);

const httpJson = (p, method = 'GET') => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: CDP_PORT, path: p, method }, (res) => {
    let d = '';
    res.on('data', (c) => { d += c; });
    res.on('end', () => {
      try { resolve(JSON.parse(d || 'null')); } catch (_) { resolve(d); }
    });
  });
  req.on('error', reject);
  req.end();
});

async function openPage(url) {
  const page = await httpJson('/json/new?' + encodeURIComponent(url), 'PUT');
  if (!page || !page.webSocketDebuggerUrl) throw new Error('open failed ' + JSON.stringify(page));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  let id = 1;
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = id++;
    const t = setTimeout(() => rej(new Error('timeout ' + method)), 600000);
    const h = (raw) => {
      const m = JSON.parse(String(raw));
      if (m.id === i) {
        clearTimeout(t);
        ws.off('message', h);
        if (m.error) rej(new Error(JSON.stringify(m.error)));
        else res(m.result);
      }
    };
    ws.on('message', h);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const s = await send('Runtime.evaluate', {
      returnByValue: true,
      expression: "({hasK:typeof kintone!=='undefined',url:location.href,login:!!document.querySelector('input[type=password]')})",
    });
    const v = s.result && s.result.value;
    if (v && v.login) throw new Error('login required: ' + (v.url || url));
    if (v && v.hasK && !/login/i.test(v.url || '')) break;
  }
  return {
    send,
    id: page.id,
    close: async () => { try { await httpJson('/json/close/' + page.id); } catch (_) {} },
  };
}

async function evalJson(send, expression, awaitPromise) {
  const r = await send('Runtime.evaluate', {
    awaitPromise: !!awaitPromise,
    returnByValue: true,
    expression,
  });
  return r.result && r.result.value;
}

async function pushFilesToPage(send, filesMap) {
  await send('Runtime.evaluate', { expression: 'window.__SP_FILES={}; true' });
  for (const [name, buf] of Object.entries(filesMap)) {
    const b64 = Buffer.isBuffer(buf) ? buf.toString('base64') : Buffer.from(buf).toString('base64');
    const CHUNK = 350000;
    await send('Runtime.evaluate', {
      expression: `window.__SP_FILES[${JSON.stringify(name)}]=[]; true`,
    });
    for (let i = 0; i < b64.length; i += CHUNK) {
      await send('Runtime.evaluate', {
        expression: `window.__SP_FILES[${JSON.stringify(name)}].push(${JSON.stringify(b64.slice(i, i + CHUNK))}); true`,
      });
    }
    await send('Runtime.evaluate', {
      expression: `window.__SP_FILES[${JSON.stringify(name)}]=window.__SP_FILES[${JSON.stringify(name)}].join(''); true`,
    });
  }
}

function sha1(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function readLocal(name) {
  return fs.readFileSync(path.join(ROOT, 'customize', name));
}

function readBackup(name) {
  return fs.readFileSync(path.join(BACKUP, 'files', name));
}

function readFileForDeploy(name) {
  if (LOCAL_OVERRIDE.has(name)) return readLocal(name);
  return readBackup(name);
}

async function downloadCustomizeFile(send, fileKey, outPath) {
  const b64 = await evalJson(send, `(async () => {
    const r = await fetch(kintone.api.url('/k/v1/file.json', true) + '?fileKey=' + encodeURIComponent(${JSON.stringify(fileKey)}), {
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    if (!r.ok) throw new Error('download ' + ${JSON.stringify(fileKey)} + ' ' + r.status);
    const buf = await r.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let s = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(s);
  })()`, true);
  fs.writeFileSync(outPath, Buffer.from(b64, 'base64'));
}

async function backupProd() {
  const page = await openPage(`https://${SUB}.cybozu.com/k/82/`);
  const meta = await evalJson(page.send, `(async () => {
    const c = await kintone.api(kintone.api.url('/k/v1/app/customize.json', true), 'GET', { app: 82 });
    const mapKind = (kind) => ((c.desktop && c.desktop[kind]) || []).map((item) => ({
      type: item.type,
      name: item.file && item.file.name,
      fileKey: item.file && item.file.fileKey,
      contentType: item.file && item.file.contentType,
      size: item.file && item.file.size,
    }));
    return { revision: c.revision, scope: c.scope, js: mapKind('js'), css: mapKind('css') };
  })()`, true);
  fs.writeFileSync(path.join(BACKUP, 'before_customize.json'), JSON.stringify(meta, null, 2));

  const files = {};
  for (const item of [...(meta.js || []), ...(meta.css || [])]) {
    if (!item.fileKey || !item.name) continue;
    const out = path.join(BACKUP, 'files', item.name);
    await downloadCustomizeFile(page.send, item.fileKey, out);
    files[item.name] = {
      size: fs.statSync(out).size,
      sha1: sha1(fs.readFileSync(out)),
    };
  }
  await page.close();

  const diff = {};
  for (const name of [...JS_ORDER, ...CSS_ORDER]) {
    const localPath = path.join(ROOT, 'customize', name);
    const prodPath = path.join(BACKUP, 'files', name);
    const hasLocal = fs.existsSync(localPath);
    const hasProd = fs.existsSync(prodPath);
    if (!hasLocal && !hasProd) {
      diff[name] = { status: 'missing_both' };
      continue;
    }
    if (!hasProd) {
      diff[name] = { status: 'local_only', action: LOCAL_OVERRIDE.has(name) ? 'deploy_new' : 'keep_missing' };
      continue;
    }
    if (!hasLocal) {
      diff[name] = { status: 'prod_only', action: 'keep_prod' };
      continue;
    }
    const localSha = sha1(fs.readFileSync(localPath));
    const prodSha = sha1(fs.readFileSync(prodPath));
    const same = localSha === prodSha;
    diff[name] = {
      status: same ? 'identical' : 'different',
      localSha,
      prodSha,
      action: LOCAL_OVERRIDE.has(name)
        ? (same ? 'noop' : 'override_local')
        : 'keep_prod',
    };
  }

  const summary = {
    stamp: STAMP,
    backup: BACKUP,
    revision: meta.revision,
    files,
    jsOrder: (meta.js || []).map((x) => x.name),
    cssOrder: (meta.css || []).map((x) => x.name),
    invoiceBeforeDesktop: (() => {
      const js = (meta.js || []).map((x) => x.name);
      const i = js.indexOf('business_dashboard_invoice_sales_engine.js');
      const d = js.indexOf('business_dashboard_desktop.js');
      return i >= 0 && d > i;
    })(),
    diff,
    keepProdOk: [...KEEP_PROD].every((name) => diff[name] && diff[name].action === 'keep_prod'),
  };
  fs.writeFileSync(path.join(BACKUP, 'diff_summary.json'), JSON.stringify(summary, null, 2));
  return summary;
}

async function putCustomize(filesMap, restore) {
  const page = await openPage(`https://${SUB}.cybozu.com/k/82/`);
  await pushFilesToPage(page.send, filesMap);
  const result = await evalJson(page.send, `(async () => {
    try {
      const APP = 82;
      const jsOrder = ${JSON.stringify(JS_ORDER)};
      const cssOrder = ${JSON.stringify(CSS_ORDER)};
      const files = window.__SP_FILES;
      const api = (p, m, b) => kintone.api(kintone.api.url(p, true), m, b);
      function b64ToBlob(b64, type) {
        const bin = atob(b64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return new Blob([arr], { type });
      }
      async function uploadFile(blob, filename) {
        const fd = new FormData();
        fd.append('__REQUEST_TOKEN__', kintone.getRequestToken());
        fd.append('file', blob, filename);
        const r = await fetch(kintone.api.url('/k/v1/file.json', true), {
          method: 'POST',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
          body: fd,
        });
        const bodyText = await r.text();
        let json = null;
        try { json = JSON.parse(bodyText); } catch (_) {}
        if (!json || !json.fileKey) throw new Error(filename + ' ' + bodyText);
        return json.fileKey;
      }
      const current = await api('/k/v1/app/customize.json', 'GET', { app: APP });
      const desktop = { js: [], css: [] };
      for (const name of jsOrder) {
        if (!files[name]) throw new Error('missing file payload ' + name);
        desktop.js.push({
          type: 'FILE',
          file: { fileKey: await uploadFile(b64ToBlob(files[name], 'text/javascript'), name) },
        });
      }
      for (const name of cssOrder) {
        if (!files[name]) throw new Error('missing file payload ' + name);
        desktop.css.push({
          type: 'FILE',
          file: { fileKey: await uploadFile(b64ToBlob(files[name], 'text/css'), name) },
        });
      }
      await api('/k/v1/preview/app/customize.json', 'PUT', {
        app: APP,
        scope: current.scope || 'ALL',
        desktop,
        mobile: current.mobile || { js: [], css: [] },
      });
      await api('/k/v1/preview/app/deploy.json', 'POST', { apps: [{ app: APP }] });
      let last = null;
      for (let i = 0; i < 120; i++) {
        const st = await api('/k/v1/preview/app/deploy.json', 'GET', { apps: [APP] });
        last = (st.apps || [])[0];
        if (last && (last.status === 'SUCCESS' || last.status === 'FAIL')) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      const after = await api('/k/v1/app/customize.json', 'GET', { app: APP });
      const names = (kind) => ((after.desktop && after.desktop[kind]) || [])
        .map((item) => (item.file && item.file.name) || item.type);
      return {
        ok: last && last.status === 'SUCCESS',
        deploy: last,
        revision: after.revision,
        js: names('js'),
        css: names('css'),
        restore: ${restore ? 'true' : 'false'},
      };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  })()`, true);
  await page.close();
  return result;
}

async function verify() {
  const page = await openPage(`https://${SUB}.cybozu.com/k/82/`);
  await page.send('Page.reload', { ignoreCache: true });
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const s = await page.send('Runtime.evaluate', {
      returnByValue: true,
      expression: "typeof kintone!=='undefined'&&!/login/i.test(location.href)",
    });
    if (s.result && s.result.value) break;
  }

  let dailyReady = null;
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    dailyReady = await evalJson(page.send, `(() => {
      const root = document.getElementById('ayanas-business-dashboard-root');
      const tabs = [...document.querySelectorAll('[data-bd-main-tab]')].map((el) => ({
        id: el.getAttribute('data-bd-main-tab'),
        text: el.textContent.trim(),
        active: el.classList.contains('is-active'),
      }));
      return {
        ver: window.CAYANAS_BUSINESS_DASHBOARD_VERSION || null,
        invoiceVer: (window.CAYANAS_BusinessDashboardInvoiceSales || {}).VERSION || null,
        monthlyVer: (window.CAYANAS_BusinessDashboardMonthly || {}).VERSION || null,
        hasInvoice: typeof window.CAYANAS_BusinessDashboardInvoiceSales !== 'undefined',
        hasMonthly: typeof window.CAYANAS_BusinessDashboardMonthly !== 'undefined',
        hasEngine: typeof window.CAYANAS_BusinessDashboardEngine !== 'undefined',
        invoiceApp: window.CAYANAS_BUSINESS_DASHBOARD && window.CAYANAS_BUSINESS_DASHBOARD.INVOICE_APP_ID,
        root: !!root,
        tabs,
        sections: root ? root.querySelectorAll('.ayanas-bd-section').length : 0,
        title: (root && root.querySelector('.ayanas-bd-title') || {}).textContent || '',
      };
    })()`);
    if (dailyReady && dailyReady.root && dailyReady.ver === '1.8.0'
      && dailyReady.hasInvoice && dailyReady.tabs && dailyReady.tabs.some((t) => t.id === 'invoice_sales')
      && dailyReady.sections > 0) break;
  }

  await evalJson(page.send, `(() => {
    const btn = document.querySelector('[data-bd-main-tab="invoice_sales"]');
    if (btn) btn.click();
    return !!btn;
  })()`);

  let invoiceUi = null;
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    invoiceUi = await evalJson(page.send, `(() => {
      const root = document.getElementById('ayanas-business-dashboard-root');
      const html = root ? root.innerHTML : '';
      const loading = html.indexOf('集計中') >= 0 || html.indexOf('読み込み') >= 0;
      const err = (root && root.querySelector('.ayanas-bd-error') || {}).textContent || '';
      return {
        loading,
        title: (root && root.querySelector('.ayanas-bd-title') || {}).textContent || '',
        err: String(err || '').trim(),
        filters: !!document.querySelector('.ayanas-bd-is-filters'),
        summary: !!document.querySelector('.ayanas-bd-is-summary'),
        trendBars: document.querySelectorAll('.ayanas-bd-is-filters ~ * .ayanas-bd-m-bar-wrap, .ayanas-bd-m-bar-wrap').length,
        customerRows: document.querySelectorAll('.ayanas-bd-is-row').length,
        reviewSection: [...document.querySelectorAll('.ayanas-bd-section__title')].some((el) => /要確認|確認/.test(el.textContent || '')),
        activeTab: (document.querySelector('[data-bd-main-tab].is-active') || {}).getAttribute
          ? document.querySelector('[data-bd-main-tab].is-active').getAttribute('data-bd-main-tab')
          : null,
        noteText: [...document.querySelectorAll('.ayanas-bd-note')].map((n) => n.textContent.trim()).slice(0, 3),
      };
    })()`);
    if (invoiceUi && !invoiceUi.loading && (invoiceUi.summary || invoiceUi.err)) break;
  }

  const probe = await evalJson(page.send, `(async () => {
    try {
      const I = window.CAYANAS_BusinessDashboardInvoiceSales;
      const now = new Date();
      const jst = new Date(now.getTime() + (9 * 60 * 60 * 1000));
      const selectedYm = jst.toISOString().slice(0, 7);
      const t0 = performance.now();
      const report = await I.loadReport({ appId: 35, selectedYm });
      const t1 = performance.now();
      const customerRows = (report.customers && report.customers.rows) || [];
      const customers = customerRows.slice(0, 5).map((c) => ({
        code: c.customerCode || c.code,
        name: c.customerName || c.name,
        subtotal: c.currentSubtotal != null ? c.currentSubtotal : c.subtotal,
        invoiceCount: c.invoiceCount || c.count,
      }));
      const review = report.review || {};
      return {
        ok: true,
        ver: I.VERSION,
        dashVer: window.CAYANAS_BUSINESS_DASHBOARD_VERSION,
        invoiceApp: window.CAYANAS_BUSINESS_DASHBOARD.INVOICE_APP_ID,
        timingMs: Math.round(t1 - t0),
        selectedYm: report.selectedYm,
        summary: report.summary || null,
        customers,
        customerCount: customerRows.length,
        trendLen: (report.trend12 || []).length,
        reviewCount: review.count || 0,
        invoiceCount: (report.invoices || []).length,
        meta: report.meta || null,
        fetchQuery: I.buildFetchQuery(),
        keys: Object.keys(report || {}).slice(0, 30),
      };
    } catch (e) {
      return {
        ok: false,
        code: e && e.code,
        message: String(e && e.message || e),
      };
    }
  })()`, true);

  await evalJson(page.send, `(() => {
    const b = document.querySelector('[data-bd-main-tab="daily"]');
    if (b) b.click();
    return !!b;
  })()`);
  let dailyAfter = null;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    dailyAfter = await evalJson(page.send, `(() => {
      const root = document.getElementById('ayanas-business-dashboard-root');
      return {
        activeDaily: !!document.querySelector('[data-bd-main-tab="daily"].is-active'),
        sections: root ? root.querySelectorAll('.ayanas-bd-section').length : 0,
        title: (root && root.querySelector('.ayanas-bd-title') || {}).textContent || '',
        ver: window.CAYANAS_BUSINESS_DASHBOARD_VERSION || null,
      };
    })()`);
    if (dailyAfter && dailyAfter.activeDaily && dailyAfter.sections > 0) break;
  }

  await evalJson(page.send, `(() => {
    const b = document.querySelector('[data-bd-main-tab="monthly"]');
    if (b) b.click();
    return !!b;
  })()`);
  let monthlyOk = null;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    monthlyOk = await evalJson(page.send, `(() => {
      const root = document.getElementById('ayanas-business-dashboard-root');
      const html = root ? root.innerHTML : '';
      return {
        active: !!document.querySelector('[data-bd-main-tab="monthly"].is-active'),
        loading: html.indexOf('集計中') >= 0,
        hasChart: !!document.querySelector('.ayanas-bd-m-chart'),
        title: (root && root.querySelector('.ayanas-bd-title') || {}).textContent || '',
        monthlyVer: (window.CAYANAS_BusinessDashboardMonthly || {}).VERSION || null,
      };
    })()`);
    if (monthlyOk && monthlyOk.active && !monthlyOk.loading && (monthlyOk.hasChart || monthlyOk.title)) break;
  }

  const customize = await evalJson(page.send, `(async () => {
    const c = await kintone.api(kintone.api.url('/k/v1/app/customize.json', true), 'GET', { app: 82 });
    const js = ((c.desktop && c.desktop.js) || []).map((item) => (item.file && item.file.name) || item.type);
    const css = ((c.desktop && c.desktop.css) || []).map((item) => (item.file && item.file.name) || item.type);
    return { revision: c.revision, js, css };
  })()`, true);

  await page.close();

  const js = customize && customize.js || [];
  const invoiceIdx = js.indexOf('business_dashboard_invoice_sales_engine.js');
  const moneyIdx = js.indexOf('business_dashboard_money.js');
  const desktopIdx = js.indexOf('business_dashboard_desktop.js');

  const checks = {
    ver180: dailyReady && dailyReady.ver === '1.8.0',
    invoiceEngine100: dailyReady && dailyReady.invoiceVer === '1.0.1',
    invoiceApp35: dailyReady && dailyReady.invoiceApp === 35,
    hasInvoiceApi: dailyReady && dailyReady.hasInvoice,
    dailySections: dailyReady && dailyReady.sections > 0,
    invoiceTab: dailyReady && dailyReady.tabs.some((t) => t.id === 'invoice_sales'),
    monthlyTab: dailyReady && dailyReady.tabs.some((t) => t.id === 'monthly'),
    invoiceUiNoError: invoiceUi && !invoiceUi.err,
    invoiceFilters: invoiceUi && invoiceUi.filters,
    invoiceSummary: invoiceUi && invoiceUi.summary,
    invoiceActive: invoiceUi && invoiceUi.activeTab === 'invoice_sales',
    probeOk: !!(probe && probe.ok && probe.ver === '1.0.1' && Number(probe.invoiceCount) >= 0
      && Number(probe.timingMs) >= 0 && probe.selectedYm),
    probeHasTrend: !!(probe && probe.trendLen === 12),
    fetchQuerySafe: !!(probe && probe.fetchQuery && !/確定|作成中/.test(probe.fetchQuery)),
    dailyAfter: dailyAfter && dailyAfter.activeDaily && dailyAfter.sections > 0 && dailyAfter.ver === '1.8.0',
    monthlyStillWorks: !!(monthlyOk && monthlyOk.active && monthlyOk.monthlyVer),
    jsOrder: invoiceIdx >= 0 && moneyIdx > invoiceIdx && desktopIdx > invoiceIdx,
  };

  const ok = Object.values(checks).every(Boolean);
  return {
    ok,
    checks,
    dailyReady,
    invoiceUi,
    probe,
    dailyAfter,
    monthlyOk,
    customize,
  };
}

async function restoreFromBackup() {
  const before = JSON.parse(fs.readFileSync(path.join(BACKUP, 'before_customize.json'), 'utf8'));
  const restoreJs = (before.js || []).map((x) => x.name).filter(Boolean);
  const restoreCss = (before.css || []).map((x) => x.name).filter(Boolean);
  const filesMap = {};
  for (const name of [...restoreJs, ...restoreCss]) {
    const p = path.join(BACKUP, 'files', name);
    if (!fs.existsSync(p)) throw new Error('restore missing ' + name);
    filesMap[name] = fs.readFileSync(p);
  }

  const page = await openPage(`https://${SUB}.cybozu.com/k/82/`);
  await pushFilesToPage(page.send, filesMap);
  const result = await evalJson(page.send, `(async () => {
    try {
      const APP = 82;
      const jsNames = ${JSON.stringify(restoreJs)};
      const cssNames = ${JSON.stringify(restoreCss)};
      const files = window.__SP_FILES;
      const api = (p, m, b) => kintone.api(kintone.api.url(p, true), m, b);
      function b64ToBlob(b64, type) {
        const bin = atob(b64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return new Blob([arr], { type });
      }
      async function uploadFile(blob, filename) {
        const fd = new FormData();
        fd.append('__REQUEST_TOKEN__', kintone.getRequestToken());
        fd.append('file', blob, filename);
        const r = await fetch(kintone.api.url('/k/v1/file.json', true), {
          method: 'POST',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
          body: fd,
        });
        const bodyText = await r.text();
        let json = null;
        try { json = JSON.parse(bodyText); } catch (_) {}
        if (!json || !json.fileKey) throw new Error(filename + ' ' + bodyText);
        return json.fileKey;
      }
      const current = await api('/k/v1/app/customize.json', 'GET', { app: APP });
      const desktop = { js: [], css: [] };
      for (const name of jsNames) {
        desktop.js.push({ type: 'FILE', file: { fileKey: await uploadFile(b64ToBlob(files[name], 'text/javascript'), name) } });
      }
      for (const name of cssNames) {
        desktop.css.push({ type: 'FILE', file: { fileKey: await uploadFile(b64ToBlob(files[name], 'text/css'), name) } });
      }
      await api('/k/v1/preview/app/customize.json', 'PUT', {
        app: APP,
        scope: current.scope || 'ALL',
        desktop,
        mobile: current.mobile || { js: [], css: [] },
      });
      await api('/k/v1/preview/app/deploy.json', 'POST', { apps: [{ app: APP }] });
      let last = null;
      for (let i = 0; i < 120; i++) {
        const st = await api('/k/v1/preview/app/deploy.json', 'GET', { apps: [APP] });
        last = (st.apps || [])[0];
        if (last && (last.status === 'SUCCESS' || last.status === 'FAIL')) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      return { ok: last && last.status === 'SUCCESS', deploy: last, restore: true };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  })()`, true);
  await page.close();
  return result;
}

(async () => {
  const report = {
    stamp: STAMP,
    cdpPort: CDP_PORT,
    backup: BACKUP,
    work: WORK,
    steps: {},
  };
  console.log('BACKUP', BACKUP, 'CDP', CDP_PORT);

  report.steps.backup = await backupProd();
  console.log('backup_diff', JSON.stringify({
    revision: report.steps.backup.revision,
    jsOrder: report.steps.backup.jsOrder,
    keepProdOk: report.steps.backup.keepProdOk,
    overrides: Object.fromEntries(
      Object.entries(report.steps.backup.diff || {}).filter(([k]) => LOCAL_OVERRIDE.has(k) || KEEP_PROD.has(k))
    ),
  }, null, 2));

  for (const name of KEEP_PROD) {
    if (!fs.existsSync(path.join(BACKUP, 'files', name))) {
      throw new Error('missing prod keep file: ' + name);
    }
  }
  for (const name of LOCAL_OVERRIDE) {
    if (!fs.existsSync(path.join(ROOT, 'customize', name))) {
      throw new Error('missing local override: ' + name);
    }
  }

  const filesMap = {};
  for (const name of JS_ORDER.concat(CSS_ORDER)) {
    filesMap[name] = readFileForDeploy(name);
  }

  report.steps.deploy = await putCustomize(filesMap, false);
  console.log('deploy', JSON.stringify(report.steps.deploy, null, 2));
  if (!report.steps.deploy || !report.steps.deploy.ok) {
    throw new Error('deploy failed: ' + JSON.stringify(report.steps.deploy));
  }

  const js = report.steps.deploy.js || [];
  const invoiceIdx = js.indexOf('business_dashboard_invoice_sales_engine.js');
  const desktopIdx = js.indexOf('business_dashboard_desktop.js');
  report.steps.orderOk = invoiceIdx >= 0 && desktopIdx > invoiceIdx;
  if (!report.steps.orderOk) throw new Error('JS order invalid: ' + js.join(','));

  report.steps.verify = await verify();
  console.log('verify', JSON.stringify({
    ok: report.steps.verify.ok,
    checks: report.steps.verify.checks,
    dailyReady: report.steps.verify.dailyReady,
    invoiceUi: report.steps.verify.invoiceUi,
    probe: report.steps.verify.probe,
    dailyAfter: report.steps.verify.dailyAfter,
    monthlyOk: report.steps.verify.monthlyOk,
    customize: report.steps.verify.customize,
  }, null, 2));

  report.ok = !!report.steps.verify.ok;
  if (!report.ok) {
    console.error('VERIFY FAILED — restoring backup');
    report.steps.restore = await restoreFromBackup();
    console.log('restore', JSON.stringify(report.steps.restore, null, 2));
    fs.writeFileSync(path.join(WORK, 'report.json'), JSON.stringify(report, null, 2));
    process.exit(1);
  }

  fs.writeFileSync(path.join(WORK, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    ok: true,
    ver: '1.8.0',
    invoiceVer: '1.0.0',
    js,
    revision: report.steps.deploy.revision,
    probe: report.steps.verify.probe,
    backup: BACKUP,
    work: WORK,
  }, null, 2));
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
