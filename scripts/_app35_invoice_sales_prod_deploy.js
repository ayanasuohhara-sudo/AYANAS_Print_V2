'use strict';

/**
 * App35 売上一覧（invoice_sales.js / invoice_sales_desktop.js）本番反映
 *
 *   CDP_PORT=9399 node scripts/_app35_invoice_sales_prod_deploy.js
 */

const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const APP = 35;
const CDP_PORT = Number(process.env.CDP_PORT || 9399);
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const WORK_DIR = path.join(ROOT, 'customize/backups', 'app35_invoice_sales_' + STAMP);
const ARTIFACTS = '/opt/cursor/artifacts';
const LOCAL_ENGINE = path.join(ROOT, 'customize/invoice_sales.js');
const LOCAL_DESKTOP = path.join(ROOT, 'customize/invoice_sales_desktop.js');
const EXPECT_ENGINE = '1.0.0';
const EXPECT_DESKTOP = '1.0.0';
const ENGINE_NAME = 'invoice_sales.js';
const DESKTOP_NAME = 'invoice_sales_desktop.js';
const SALES_JS = [ENGINE_NAME, DESKTOP_NAME];

const httpJson = (p, method = 'GET') =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: CDP_PORT, path: p, method }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(d || 'null'));
        } catch (_) {
          resolve(d);
        }
      });
    });
    req.on('error', reject);
    req.end();
  });

async function openPage(url) {
  const page = await httpJson('/json/new?' + encodeURIComponent(url), 'PUT');
  if (!page || !page.webSocketDebuggerUrl) {
    throw new Error('open failed ' + JSON.stringify(page));
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.on('open', res);
    ws.on('error', rej);
  });
  let id = 1;
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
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
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => setTimeout(r, 400));
    const s = await send('Runtime.evaluate', {
      returnByValue: true,
      expression:
        "({hasK:typeof kintone!=='undefined',url:location.href,login:!!document.querySelector('input[type=password]')})",
    });
    const v = s.result && s.result.value;
    if (v && v.login) throw new Error('NEED_LOGIN');
    if (v && v.hasK && !/login/i.test(v.url || '')) break;
  }
  return {
    send,
    id: page.id,
    close: async () => {
      try {
        await httpJson('/json/close/' + page.id);
      } catch (_) {}
    },
  };
}

async function evalJson(page, expression) {
  const r = await page.send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression,
  });
  if (r.exceptionDetails) {
    throw new Error(JSON.stringify(r.exceptionDetails));
  }
  return r.result && r.result.value;
}

function ensureDirs() {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.mkdirSync(path.join(WORK_DIR, 'files'), { recursive: true });
  fs.mkdirSync(ARTIFACTS, { recursive: true });
}

function readLocal() {
  const engine = fs.readFileSync(LOCAL_ENGINE, 'utf8');
  const desktop = fs.readFileSync(LOCAL_DESKTOP, 'utf8');
  const engineVer = (engine.match(/INVOICE_SALES_JS_VERSION:\s*([\d.]+)/) || [])[1];
  const desktopVer = (desktop.match(/INVOICE_SALES_DESKTOP_JS_VERSION:\s*([\d.]+)/) || [])[1];

  if (engineVer !== EXPECT_ENGINE) {
    throw new Error('engine version expected ' + EXPECT_ENGINE + ' got ' + engineVer);
  }
  if (desktopVer !== EXPECT_DESKTOP) {
    throw new Error('desktop version expected ' + EXPECT_DESKTOP + ' got ' + desktopVer);
  }

  fs.writeFileSync(path.join(WORK_DIR, 'files', 'local_' + ENGINE_NAME), engine);
  fs.writeFileSync(path.join(WORK_DIR, 'files', 'local_' + DESKTOP_NAME), desktop);

  return {
    engine,
    desktop,
    engineVer,
    desktopVer,
    filesB64: {
      [ENGINE_NAME]: Buffer.from(engine, 'utf8').toString('base64'),
      [DESKTOP_NAME]: Buffer.from(desktop, 'utf8').toString('base64'),
    },
  };
}

async function backup(page) {
  const meta = await evalJson(
    page,
    `(async()=>{
      const api=(p,m,b)=>kintone.api(kintone.api.url(p,true),m,b);
      return api('/k/v1/app/customize.json','GET',{app:${APP}});
    })()`
  );
  fs.writeFileSync(path.join(WORK_DIR, 'before_customize.json'), JSON.stringify(meta, null, 2));

  const desktopJs = ((meta.desktop || {}).js || []).map((x) => ({
    name: x.file && x.file.name,
    fileKey: x.file && x.file.fileKey,
    type: x.type,
  }));
  const order = desktopJs.map((x) => x.name).filter(Boolean);

  for (const entry of desktopJs) {
    if (!entry.name || !entry.fileKey) continue;
    if (![ENGINE_NAME, DESKTOP_NAME, 'payment_create.js', 'invoice_balance_desktop.js'].includes(entry.name)) {
      continue;
    }
    const text = await evalJson(
      page,
      `(async()=>{
        const res = await fetch('/k/v1/file.json?fileKey=' + encodeURIComponent(${JSON.stringify(entry.fileKey)}), {
          credentials: 'include',
          headers: { 'X-Requested-With': 'XMLHttpRequest' }
        });
        if (!res.ok) throw new Error('download ' + res.status + ' ' + ${JSON.stringify(entry.name)});
        return await res.text();
      })()`
    );
    fs.writeFileSync(path.join(WORK_DIR, 'files', 'prod_' + entry.name), text);
  }

  const summary = {
    order,
    revision: meta.revision,
    hasEngine: order.includes(ENGINE_NAME),
    hasDesktop: order.includes(DESKTOP_NAME),
  };
  fs.writeFileSync(path.join(WORK_DIR, 'diff_summary.json'), JSON.stringify(summary, null, 2));
  return { meta, desktopJs, summary };
}

async function deploy(page, local) {
  const result = await evalJson(
    page,
    `(async()=>{
      const APP = ${APP};
      const SALES_JS = ${JSON.stringify(SALES_JS)};
      const REPLACE = ${JSON.stringify(local.filesB64)};
      const api = (p, m, b) => kintone.api(kintone.api.url(p, true), m, b);
      const token = kintone.getRequestToken();

      const b64ToBlob = (b64, type) => {
        const bin = atob(b64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return new Blob([arr], { type: type || 'application/octet-stream' });
      };

      const uploadFile = (blob, name) => new Promise((resolve, reject) => {
        const fd = new FormData();
        fd.append('__REQUEST_TOKEN__', token);
        fd.append('file', blob, name);
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/k/v1/file.json');
        xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
        xhr.onload = () => {
          try {
            const j = JSON.parse(xhr.responseText);
            if (j.fileKey) resolve(j.fileKey);
            else reject(new Error(xhr.responseText));
          } catch (e) { reject(e); }
        };
        xhr.onerror = () => reject(new Error('upload network'));
        xhr.send(fd);
      });

      const before = await api('/k/v1/app/customize.json', 'GET', { app: APP });
      const beforeJs = ((before.desktop && before.desktop.js) || []);
      const beforeCss = ((before.desktop && before.desktop.css) || []);
      const beforeNames = beforeJs.map((i) => i.file && i.file.name).filter(Boolean);

      if (beforeNames.indexOf('invoice_balance_desktop.js') < 0) {
        throw new Error('invoice_balance_desktop.js missing: ' + JSON.stringify(beforeNames));
      }

      const nameToKey = {};
      for (const name of SALES_JS) {
        nameToKey[name] = await uploadFile(b64ToBlob(REPLACE[name], 'text/javascript'), name);
      }

      const desktopJs = beforeJs.map((item) => {
        const name = item.file && item.file.name;
        if (name && nameToKey[name]) {
          return { type: 'FILE', file: { fileKey: nameToKey[name] } };
        }
        if (item.type === 'URL') return item;
        if (item.file && item.file.fileKey) {
          return { type: 'FILE', file: { fileKey: item.file.fileKey } };
        }
        return item;
      });

      SALES_JS.forEach((name) => {
        if (beforeNames.indexOf(name) < 0) {
          desktopJs.push({ type: 'FILE', file: { fileKey: nameToKey[name] } });
        }
      });

      const desktopCss = beforeCss.map((item) => {
        if (item.type === 'URL') return item;
        if (item.file && item.file.fileKey) {
          return { type: 'FILE', file: { fileKey: item.file.fileKey } };
        }
        return item;
      });

      await api('/k/v1/preview/app/customize.json', 'PUT', {
        app: APP,
        scope: before.scope || 'ALL',
        desktop: { js: desktopJs, css: desktopCss },
        mobile: before.mobile || { js: [], css: [] },
      });
      await api('/k/v1/preview/app/deploy.json', 'POST', { apps: [{ app: APP }] });

      let last = null;
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const st = await api('/k/v1/preview/app/deploy.json', 'GET', { apps: [APP] });
        last = (st.apps || [])[0];
        if (last && (last.status === 'SUCCESS' || last.status === 'FAIL' || last.status === 'CANCEL')) {
          break;
        }
      }
      if (!last || last.status !== 'SUCCESS') {
        throw new Error('deploy failed: ' + JSON.stringify(last));
      }

      const after = await api('/k/v1/app/customize.json', 'GET', { app: APP });
      const afterJs = ((after.desktop && after.desktop.js) || []).map((i) => i.file && i.file.name);
      const engineIdx = afterJs.indexOf(${JSON.stringify(ENGINE_NAME)});
      const desktopIdx = afterJs.indexOf(${JSON.stringify(DESKTOP_NAME)});
      if (engineIdx < 0 || desktopIdx < 0 || engineIdx > desktopIdx) {
        throw new Error('load order invalid after deploy: ' + JSON.stringify(afterJs));
      }

      return {
        status: last.status,
        revision: after.revision,
        beforeJs: beforeNames,
        desktopJs: afterJs,
        keys: nameToKey,
      };
    })()`
  );
  fs.writeFileSync(path.join(WORK_DIR, 'deploy_result.json'), JSON.stringify(result, null, 2));
  return result;
}

async function verifyPage(page) {
  return evalJson(
    page,
    `(async () => {
      await new Promise((r) => setTimeout(r, 1500));
      return {
        url: location.href,
        engine: (typeof InvoiceSales !== 'undefined' && InvoiceSales.VERSION) || null,
        desktop: (typeof InvoiceSalesDesktop !== 'undefined' && InvoiceSalesDesktop.VERSION) || null,
        button: !!document.getElementById('ayanas-invoice-sales-button'),
      };
    })()`
  );
}

async function main() {
  ensureDirs();
  const local = readLocal();
  let page;
  const report = {
    stamp: STAMP,
    workDir: WORK_DIR,
    expect: { engine: EXPECT_ENGINE, desktop: EXPECT_DESKTOP },
  };

  try {
    page = await openPage('https://o5nppg7kb4ly.cybozu.com/k/' + APP + '/');
    report.before = (await backup(page)).summary;
    report.deployed = await deploy(page, local);

    await page.send('Page.navigate', {
      url: 'https://o5nppg7kb4ly.cybozu.com/k/' + APP + '/?t=' + Date.now(),
    });
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 400));
      const s = await page.send('Runtime.evaluate', {
        returnByValue: true,
        expression:
          "({hasK:typeof kintone!=='undefined',url:location.href,login:!!document.querySelector('input[type=password]')})",
      });
      const v = s.result && s.result.value;
      if (v && v.login) throw new Error('NEED_LOGIN after deploy');
      if (v && v.hasK && !/login/i.test(v.url || '')) break;
    }

    report.verified = await verifyPage(page);
    report.ok =
      report.verified.engine === EXPECT_ENGINE
      && report.verified.desktop === EXPECT_DESKTOP
      && report.verified.button === true
      && Array.isArray(report.deployed.desktopJs)
      && report.deployed.desktopJs.includes(ENGINE_NAME)
      && report.deployed.desktopJs.includes(DESKTOP_NAME);

    fs.writeFileSync(path.join(WORK_DIR, 'REPORT.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(ARTIFACTS, 'app35_invoice_sales_prod_deploy_report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exit(2);
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    report.ok = false;
    fs.writeFileSync(path.join(WORK_DIR, 'REPORT.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(ARTIFACTS, 'app35_invoice_sales_prod_deploy_report.json'), JSON.stringify(report, null, 2));
    console.error(report.error);
    process.exit(1);
  } finally {
    if (page) await page.close();
  }
}

main();
