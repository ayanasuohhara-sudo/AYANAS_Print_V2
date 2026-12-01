'use strict';

/**
 * App75/74 和裁士支払「納品書金額を再取込」を本番 customize へ反映。
 * CDP Chrome :9399 前提。
 * node scripts/_wasai_payment_delivery_reimport_prod_deploy.js
 */

const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');

const ROOT = '/agent/repos/AYANAS_Print_V2';
const SUB = 'o5nppg7kb4ly';
const CDP_PORT = 9399;
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const WORK_DIR = path.join(ROOT, 'customize/backups', 'wasai_payment_delivery_reimport_' + STAMP);
const ART_DIR = '/opt/cursor/artifacts/wasai_payment_delivery_reimport';

const APP_FILES = {
  75: ['wasai_config.js', 'wasai_payment_create.js', 'wasai_payment_desktop.js'],
  74: ['wasai_config.js'],
};

const httpJson = (p, method = 'GET') =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: CDP_PORT, path: p, method }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(d || 'null')); }
        catch (e) { resolve(d); }
      });
    });
    req.on('error', reject);
    req.end();
  });

async function openPage(url) {
  const page = await httpJson('/json/new?' + encodeURIComponent(url), 'PUT');
  if (!page || !page.webSocketDebuggerUrl) throw new Error('open failed');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  let id = 1;
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = id++;
    const t = setTimeout(() => rej(new Error('timeout ' + method)), 180000);
    const h = (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id === i) {
        clearTimeout(t);
        ws.off('message', h);
        if (msg.error) rej(new Error(JSON.stringify(msg.error)));
        else res(msg);
      }
    };
    ws.on('message', h);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  return {
    id: page.id,
    send,
    close: async () => {
      try { ws.close(); } catch (_) { /* ignore */ }
      try { await httpJson('/json/close/' + page.id); } catch (_) { /* ignore */ }
    },
  };
}

function evalValue(resp) {
  return (resp.result && resp.result.result && resp.result.result.value)
    || (resp.result && resp.result.value);
}

async function pushFilesToPage(send, filesMap) {
  await send('Runtime.evaluate', { expression: 'window.__SP_FILES={}; true' });
  for (const [name, buf] of Object.entries(filesMap)) {
    const b64 = Buffer.from(buf).toString('base64');
    const chunk = 80000;
    await send('Runtime.evaluate', {
      expression: `window.__SP_FILES[${JSON.stringify(name)}]=[]; true`,
    });
    for (let i = 0; i < b64.length; i += chunk) {
      const part = b64.slice(i, i + chunk);
      await send('Runtime.evaluate', {
        expression: `window.__SP_FILES[${JSON.stringify(name)}].push(${JSON.stringify(part)}); true`,
      });
    }
    await send('Runtime.evaluate', {
      expression: `window.__SP_FILES[${JSON.stringify(name)}]=window.__SP_FILES[${JSON.stringify(name)}].join(''); true`,
    });
  }
}

async function deployApp(page, appId, jsNames, filesMap) {
  return evalValue(await page.send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      try {
        const APP = ${appId};
        const JS = ${JSON.stringify(jsNames)};
        const files = window.__SP_FILES;
        const api = (p, m, b) => kintone.api(kintone.api.url(p, true), m, b);
        const token = kintone.getRequestToken();
        function b64ToBlob(b64, type) {
          const bin = atob(b64);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          return new Blob([arr], { type: type || 'application/octet-stream' });
        }
        async function uploadFile(blob, name) {
          const fd = new FormData();
          fd.append('__REQUEST_TOKEN__', token);
          fd.append('file', blob, name);
          const bodyText = await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', '/k/v1/file.json');
            xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
            xhr.onload = () => resolve(xhr.responseText);
            xhr.onerror = () => reject(new Error('net'));
            xhr.send(fd);
          });
          const json = JSON.parse(bodyText);
          if (!json.fileKey) throw new Error(bodyText);
          return json.fileKey;
        }

        const before = await api('/k/v1/app/customize.json', 'GET', { app: APP });
        const beforeJs = ((before.desktop && before.desktop.js) || []);
        const beforeCss = ((before.desktop && before.desktop.css) || []);
        const nameToKey = {};
        for (const name of JS) {
          nameToKey[name] = await uploadFile(
            b64ToBlob(files[name], 'text/javascript'),
            name
          );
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

        // ensure requested files exist in order if missing
        JS.forEach((name) => {
          if (!desktopJs.some((item) => item.file && beforeJs.find((b) => b.file && b.file.name === name && item.file.fileKey === nameToKey[name]))) {
            // if name was not in before, append
          }
        });
        const haveNames = beforeJs.map((i) => i.file && i.file.name);
        JS.forEach((name) => {
          if (haveNames.indexOf(name) < 0) {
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
        for (let i = 0; i < 120; i++) {
          const st = await api('/k/v1/preview/app/deploy.json', 'GET', { apps: [APP] });
          last = (st.apps || [])[0];
          if (last && (last.status === 'SUCCESS' || last.status === 'FAIL')) break;
          await new Promise((r) => setTimeout(r, 500));
        }
        const after = await api('/k/v1/app/customize.json', 'GET', { app: APP });
        return {
          ok: !!(last && last.status === 'SUCCESS'),
          deploy: last,
          beforeJs: haveNames,
          afterJs: ((after.desktop && after.desktop.js) || []).map((i) => i.file && i.file.name),
          keys: nameToKey,
        };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
      }
    })()`,
  }));
}

(async () => {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.mkdirSync(ART_DIR, { recursive: true });

  const allNames = Array.from(new Set([].concat(APP_FILES[75], APP_FILES[74])));
  const filesMap = {};
  for (const name of allNames) {
    const buf = fs.readFileSync(path.join(ROOT, 'customize', name));
    filesMap[name] = buf;
    fs.writeFileSync(path.join(WORK_DIR, name), buf);
  }

  const page = await openPage(`https://${SUB}.cybozu.com/k/75/`);
  await new Promise((r) => setTimeout(r, 3500));
  await pushFilesToPage(page.send, filesMap);

  const results = {};
  for (const appId of [75, 74]) {
    // re-push files each time (page may navigate)
    await pushFilesToPage(page.send, filesMap);
    results[appId] = await deployApp(page, appId, APP_FILES[appId], filesMap);
    fs.writeFileSync(
      path.join(WORK_DIR, 'app' + appId + '_deploy.json'),
      JSON.stringify(results[appId], null, 2)
    );
  }

  await page.send('Page.reload', { ignoreCache: true });
  await new Promise((r) => setTimeout(r, 5000));

  const verify = evalValue(await page.send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      const W = window.CAYANAS_Wasai;
      const Pay = window.CAYANAS_WasaiPayment;
      return {
        version: W && W.VERSION,
        hasRefresh: !!(Pay && typeof Pay.refreshPaymentPricesFromDelivery === 'function'),
        hasResolve: !!(Pay && typeof Pay.resolveTransactionPriceFromDelivery === 'function'),
        deliveryApp: W && W.APP && W.APP.delivery,
      };
    })()`,
  }));

  // live dry-run on payment #5 (has zero lines) without saving? Better call and then we could cancel - user wants feature. Test on #5.
  const live = evalValue(await page.send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      try {
        const Pay = window.CAYANAS_WasaiPayment;
        const before = (await kintone.api(kintone.api.url('/k/v1/record', true), 'GET', { app: 75, id: 5 })).record;
        const beforeLines = (before.payment_statement_lines.value || []).map((r) => ({
          manage: r.value.manage_no && r.value.manage_no.value,
          tp: r.value.transaction_price && r.value.transaction_price.value,
          pay: r.value.line_payment_amount && r.value.line_payment_amount.value,
        }));
        const result = await Pay.refreshPaymentPricesFromDelivery(5);
        const after = (await kintone.api(kintone.api.url('/k/v1/record', true), 'GET', { app: 75, id: 5 })).record;
        const afterLines = (after.payment_statement_lines.value || []).map((r) => ({
          manage: r.value.manage_no && r.value.manage_no.value,
          tp: r.value.transaction_price && r.value.transaction_price.value,
          pay: r.value.line_payment_amount && r.value.line_payment_amount.value,
        }));
        return {
          ok: true,
          status: before.payment_status && before.payment_status.value,
          beforeTotal: before.payment_total && before.payment_total.value,
          afterTotal: after.payment_total && after.payment_total.value,
          beforeLines,
          afterLines,
          result,
        };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
      }
    })()`,
  }));

  const out = {
    at: new Date().toISOString(),
    work: WORK_DIR,
    deploy: results,
    verify,
    live,
    ok: !!(results[75] && results[75].ok && results[74] && results[74].ok && verify && verify.hasRefresh && live && live.ok),
  };

  fs.writeFileSync(path.join(WORK_DIR, 'verify.json'), JSON.stringify(out, null, 2));
  fs.writeFileSync(path.join(ART_DIR, 'verify.json'), JSON.stringify(out, null, 2));
  fs.writeFileSync('/opt/cursor/artifacts/wasai_payment_delivery_reimport.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  await page.close();
  if (!out.ok) process.exit(1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
