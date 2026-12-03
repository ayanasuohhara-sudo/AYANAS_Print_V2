'use strict';

/**
 * AYANAS Print v153 Import + App75 にプラグイン追加デプロイ + 支払明細書印刷検証
 * CDP Chrome :9399 前提。
 * node scripts/_print_plugin_v153_wasai_payment_prod.js
 */

const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');

const ROOT = '/agent/repos/AYANAS_Print_V2';
const ZIP_SRC = path.join(ROOT, 'plugin.zip');
const ZIP = '/tmp/ayanas-print-v153.zip';
const PLUGIN_ID = 'pblhdbfbejjlplejiiihlnabolagcfhh';
const APP75 = 75;
const RECORD_ID = 11; // WP-20261201-608799
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const WORK_DIR = path.join(ROOT, 'customize/backups', 'print_v153_wasai_payment_' + STAMP);
const ART_DIR = '/opt/cursor/artifacts/print_v153_wasai_payment';
const CDP_PORT = 9399;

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
  await send('DOM.enable');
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

(async () => {
  if (!fs.existsSync(ZIP_SRC)) throw new Error('missing ' + ZIP_SRC);
  fs.copyFileSync(ZIP_SRC, ZIP);
  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.mkdirSync(ART_DIR, { recursive: true });
  fs.copyFileSync(ZIP, path.join(WORK_DIR, 'plugin_v153.zip'));

  // 1) Import plugin
  const admin = await openPage('https://o5nppg7kb4ly.cybozu.com/k/admin/system/plugin/');
  await new Promise((r) => setTimeout(r, 5000));
  const click = evalValue(await admin.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const b = [...document.querySelectorAll('button')]
        .find((x) => /^(Import|インポート)$/.test((x.innerText || '').trim()));
      if (!b) return { ok: false, sample: (document.body.innerText || '').slice(0, 200) };
      b.click();
      return { ok: true };
    })()`,
  }));
  if (!click || !click.ok) throw new Error('Import click failed: ' + JSON.stringify(click));
  await new Promise((r) => setTimeout(r, 2000));
  const doc = await admin.send('DOM.getDocument', { depth: -1 });
  const q = await admin.send('DOM.querySelector', {
    nodeId: doc.result.root.nodeId,
    selector: 'input[type=file]',
  });
  if (!q.result || !q.result.nodeId) throw new Error('no file input');
  await admin.send('DOM.setFileInputFiles', { nodeId: q.result.nodeId, files: [ZIP] });
  await new Promise((r) => setTimeout(r, 1500));
  await admin.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const btns = [...document.querySelectorAll('button')]
        .filter((b) => /^(Import|インポート)$/.test((b.innerText || '').trim()));
      const dialog = btns.find((b) => {
        const c = b.className || '';
        return /DialogOk|_DialogOk/i.test(c) || !/_HeaderButton_/i.test(c);
      });
      const target = dialog || btns[btns.length - 1];
      if (!target) return { ok: false };
      target.click();
      return { ok: true };
    })()`,
  });

  let importVerify = null;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    importVerify = evalValue(await admin.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const text = document.body && document.body.innerText || '';
        return {
          has153: /\\b153\\b/.test(text) && /AYANAS\\s*Print/i.test(text),
          sample: [...text.matchAll(/AYANAS\\s*Print[^\\n]{0,120}/gi)].map((m) => m[0]).slice(0, 3),
        };
      })()`,
    }));
    if (importVerify && importVerify.has153) break;
  }
  await admin.close();
  if (!importVerify || !importVerify.has153) {
    throw new Error('plugin import not confirmed: ' + JSON.stringify(importVerify));
  }

  // 2) Ensure plugin on App75 + deploy
  const appPage = await openPage('https://o5nppg7kb4ly.cybozu.com/k/75/');
  await new Promise((r) => setTimeout(r, 3000));
  const attach = evalValue(await appPage.send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      const api = (p, m, b) => kintone.api(kintone.api.url(p, true), m, b);
      const before = await api('/k/v1/app/plugins.json', 'GET', { app: ${APP75} });
      const ids = (before.plugins || []).map((p) => p.id);
      if (ids.indexOf('${PLUGIN_ID}') < 0) {
        await api('/k/v1/preview/app/plugins.json', 'POST', {
          app: ${APP75},
          ids: ['${PLUGIN_ID}'],
        });
      }
      await api('/k/v1/preview/app/deploy.json', 'POST', { apps: [{ app: ${APP75} }] });
      let last = null;
      for (let i = 0; i < 120; i++) {
        const st = await api('/k/v1/preview/app/deploy.json', 'GET', { apps: [${APP75}] });
        last = (st.apps || [])[0];
        if (last && (last.status === 'SUCCESS' || last.status === 'FAIL')) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      const after = await api('/k/v1/app/plugins.json', 'GET', { app: ${APP75} });
      const pluginsList = await fetch('/k/v1/plugins.json', {
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include',
      }).then((r) => r.json());
      const printPlugin = (pluginsList.plugins || []).find((p) => p.id === '${PLUGIN_ID}');
      return {
        ok: !!(last && last.status === 'SUCCESS'),
        deploy: last,
        beforeIds: ids,
        after: after.plugins,
        pluginVersion: printPlugin && printPlugin.version,
      };
    })()`,
  }));

  // 3) Open record and verify print button + data/tax
  await appPage.send('Page.navigate', {
    url: 'https://o5nppg7kb4ly.cybozu.com/k/75/show#record=' + RECORD_ID,
  });
  await new Promise((r) => setTimeout(r, 6000));

  const verify = evalValue(await appPage.send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      const buttons = [...document.querySelectorAll('button')]
        .map((el) => (el.textContent || '').trim())
        .filter((t) => /印刷|支払明細/.test(t));
      let data = null;
      let dataError = null;
      try {
        if (window.Record && typeof Record.getWasaiPaymentStatementData === 'function') {
          data = Record.getWasaiPaymentStatementData();
        } else if (window.AYANAS && window.AYANAS.Record) {
          data = window.AYANAS.Record.getWasaiPaymentStatementData();
        }
      } catch (e) {
        dataError = e.message || String(e);
      }
      // fallback: build from record fields for tax check even if Record API naming differs
      const rec = kintone.app.record.get().record;
      const lines = (rec.payment_statement_lines && rec.payment_statement_lines.value) || [];
      const paymentTotal = Number(rec.payment_total && rec.payment_total.value || 0);
      const tax = Math.round(paymentTotal * 0.1);
      const globals = Object.keys(window).filter((k) => /Record|WasaiPayment|AYANAS|Layout/i.test(k)).slice(0, 30);
      return {
        buttons,
        hasPrintButton: buttons.some((t) => /支払明細書\\s*印刷|印刷/.test(t)),
        globals,
        dataSummary: data && data.summary,
        dataError,
        expected: {
          payment_total: paymentTotal,
          tax,
          total_with_tax: paymentTotal + tax,
          lineCount: lines.length,
        },
        hasTemplate: typeof window.WasaiPaymentStatementTemplate !== 'undefined',
      };
    })()`,
  }));

  // Click print button if present and capture preview HTML for tax labels
  let preview = null;
  if (verify && verify.hasPrintButton) {
    await appPage.send('Runtime.evaluate', {
      expression: `(() => {
        const b = [...document.querySelectorAll('button')]
          .find((el) => /支払明細書\\s*印刷/.test((el.textContent || '').trim()));
        if (b) b.click();
        return !!b;
      })()`,
    });
    await new Promise((r) => setTimeout(r, 4000));
    preview = evalValue(await appPage.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const frames = [...document.querySelectorAll('iframe')];
        const texts = frames.map((f) => {
          try { return (f.contentDocument && f.contentDocument.body && f.contentDocument.body.innerText || '').slice(0, 1500); }
          catch (e) { return 'cross-origin'; }
        });
        const body = document.body.innerText || '';
        return {
          frameTexts: texts,
          hasTaxLabel: /消費税/.test(body) || texts.some((t) => /消費税/.test(t)),
          hasInclusive: /税込/.test(body) || texts.some((t) => /税込/.test(t)),
          bodySample: body.slice(0, 800),
        };
      })()`,
    }));
  }

  const shot = await appPage.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ART_DIR, 'app75_print.png'), Buffer.from(shot.result.data, 'base64'));
  fs.writeFileSync(path.join(WORK_DIR, 'app75_print.png'), Buffer.from(shot.result.data, 'base64'));

  const out = {
    at: new Date().toISOString(),
    work: WORK_DIR,
    importVerify,
    attach,
    verify,
    preview,
    ok: !!(
      importVerify && importVerify.has153
      && attach && attach.ok
      && verify && verify.hasPrintButton
      && attach.pluginVersion === '153'
    ),
  };
  fs.writeFileSync(path.join(WORK_DIR, 'verify.json'), JSON.stringify(out, null, 2));
  fs.writeFileSync(path.join(ART_DIR, 'verify.json'), JSON.stringify(out, null, 2));
  fs.writeFileSync('/opt/cursor/artifacts/print_v153_wasai_payment.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  await appPage.close();
  if (!out.ok) process.exit(1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
