(function (window) {
  'use strict';
  var guard = window.AYANAS_TestEnvironmentGuard;
  if (!guard || !guard.allowed) return;

  var CONFIG = window.__AYANAS_TEST_MEASURE_CONFIG__ || {};
  delete window.__AYANAS_TEST_MEASURE_CONFIG__;
  var apps = CONFIG.apps || {};
  var now = function () {
    return window.performance && typeof window.performance.now === 'function'
      ? window.performance.now() : Date.now();
  };
  var calls = [];
  var segments = [];
  var flows = [];
  var activeFlow = null;
  var activeSegment = null;
  var display = { existingScreenMs: null, newFeatureMs: null, initialSettledMs: null };
  var pending = 0;

  function cleanPath(url) {
    try { return new URL(String(url), window.location.href).pathname; } catch (_) { return ''; }
  }

  function val(record, key) {
    return record && record[key] ? record[key].value : undefined;
  }

  function summarize(list) {
    var byApp = {};
    var byEndpoint = {};
    var errors = 0;
    list.forEach(function (c) {
      var app = c.app == null ? 'unknown' : String(c.app);
      byApp[app] = (byApp[app] || 0) + 1;
      var k = c.method + ' ' + c.path;
      byEndpoint[k] = (byEndpoint[k] || 0) + 1;
      if (c.error) errors += 1;
    });
    return { total: list.length, errors: errors, byApp: byApp, byEndpoint: byEndpoint };
  }

  function finishFlow(flow, status) {
    if (!flow || flow.finished) return;
    flow.finished = true;
    flow.status = status;
    flow.endMs = now();
    flow.durationMs = Math.round(flow.endMs - flow.startMs);
    flow.api = summarize(calls.filter(function (c) { return c.index >= flow.firstCall; }));
    if (flow.saveStartMs != null) {
      flow.saveToDisplayMs = Math.round(flow.endMs - flow.saveStartMs);
      flow.saveApi = summarize(calls.filter(function (c) { return c.index >= flow.saveFirstCall; }));
    }
    if (activeFlow === flow) activeFlow = null;
  }

  function startPrice(label) {
    if (activeFlow) finishFlow(activeFlow, '中断');
    activeFlow = {
      label: label || '価格入力',
      startedAt: new Date().toISOString(),
      startMs: now(),
      firstCall: calls.length,
      orderId: null,
      manageNo: null,
      priceSavedMs: null,
      finished: false
    };
    flows.push(activeFlow);
    return activeFlow;
  }

  function inspectWrite(c, params, success) {
    var f = activeFlow;
    if (!f || !success || !params || c.method === 'GET') return;
    var records = [];
    if (params.record) records.push(params.record);
    if (Array.isArray(params.records)) records = records.concat(params.records.map(function (r) { return r.record || r; }));
    records.forEach(function (r) {
      if (!r || f.finished) return;
      if (String(c.app) === String(apps['16']) && r.detail_table) {
        f.orderId = params.id != null ? String(params.id) : f.orderId;
        f.priceSavedMs = Math.round(now() - f.startMs);
      }
      if (String(c.app) === String(apps.history) && val(r, 'st_action') === '見積り確定') {
        var orderId = val(r, 'st_order_id');
        var manage = val(r, 'st_manage_no');
        if ((f.orderId && String(orderId) === f.orderId) || (f.manageNo && String(manage) === f.manageNo)) {
          f.confirmationHistory = true;
        }
      }
      if (String(c.app) === String(apps.estimates) && val(r, 'st_status') === '確定') {
        f.estimateConfirmedWrite = true;
      }
    });
    if (!f.finished && f.confirmationHistory && f.estimateConfirmedWrite && f.confirmedMs == null) {
      f.confirmedMs = Math.round(now() - f.startMs);
      f.confirmedCall = calls.length;
    }
  }

  function watchSave(f) {
    var doc = window.document;
    var root = doc && doc.querySelector('#ayanas-store-tasks-root .st-body');
    if (!root || !window.MutationObserver) return;
    var began = root.getAttribute('aria-busy') === 'true';
    var observer = new window.MutationObserver(function () {
      if (f.finished) { observer.disconnect(); return; }
      if (root.getAttribute('aria-busy') === 'true') { began = true; return; }
      if (!began) return;
      observer.disconnect();
      var done = function () {
        if (f.finished) return;
        var status = f.confirmationHistory && f.estimateConfirmedWrite ? '確定'
          : f.priceSavedMs != null ? '価格保存（見積り未確定）' : '未完了';
        finishFlow(f, status);
      };
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(function () { window.requestAnimationFrame(done); });
      } else window.setTimeout(done, 0);
    });
    observer.observe(root, { attributes: true, attributeFilter: ['aria-busy'] });
  }

  function recordCall(url, method, params, promise) {
    var c = {
      index: calls.length,
      startMs: Math.round(now()),
      method: String(method || 'GET').toUpperCase(),
      path: cleanPath(url),
      app: params && params.app != null ? String(params.app) : null,
      durationMs: null,
      error: false
    };
    calls.push(c);
    if (promise && typeof promise.then === 'function') {
      pending += 1;
      promise.then(function () {
        pending -= 1;
        c.durationMs = Math.round(now() - c.startMs);
        inspectWrite(c, params, true);
      }, function () {
        pending -= 1;
        c.durationMs = Math.round(now() - c.startMs);
        c.error = true;
      });
    }
  }

  function begin(label) {
    if (activeSegment) end();
    activeSegment = { label: String(label || '測定'), startMs: now(), firstCall: calls.length };
    return activeSegment.label;
  }

  function end() {
    if (!activeSegment) return null;
    var s = activeSegment;
    activeSegment = null;
    var result = {
      label: s.label,
      durationMs: Math.round(now() - s.startMs),
      api: summarize(calls.slice(s.firstCall))
    };
    segments.push(result);
    return result;
  }

  function report() {
    return {
      host: guard.host,
      app: window.kintone && window.kintone.app ? String(window.kintone.app.getId()) : null,
      stage: CONFIG.stage || null,
      generatedAt: new Date().toISOString(),
      display: Object.assign({}, display),
      api: summarize(calls),
      segments: segments.slice(),
      priceToConfirmation: flows.map(function (f) {
        return {
          label: f.label,
          startedAt: f.startedAt,
          manageNo: f.manageNo,
          status: f.finished ? f.status : '測定中',
          priceSavedMs: f.priceSavedMs,
          durationMs: f.finished ? f.durationMs : null,
          api: f.api || null,
          saveToDisplayMs: f.saveToDisplayMs != null ? f.saveToDisplayMs : null,
          saveApi: f.saveApi || null,
          saveToConfirmationMs: f.saveStartMs != null && f.confirmedMs != null
            ? Math.max(0, f.confirmedMs - Math.round(f.saveStartMs - f.startMs)) : null,
          saveToConfirmationApi: f.saveFirstCall != null && f.confirmedCall != null
            ? summarize(calls.slice(f.saveFirstCall, f.confirmedCall)) : null
        };
      }),
      blocked: guard.blocked.slice(),
      calls: calls.slice()
    };
  }

  function reset() {
    calls = [];
    segments = [];
    flows = [];
    activeFlow = null;
    activeSegment = null;
  }

  function download() {
    var blob = new window.Blob([JSON.stringify(report(), null, 2)], { type: 'application/json' });
    var url = window.URL.createObjectURL(blob);
    var a = window.document.createElement('a');
    a.href = url;
    a.download = 'a550-test-measurement.json';
    a.click();
    window.setTimeout(function () { window.URL.revokeObjectURL(url); }, 1000);
  }

  var doc = window.document;
  if (doc) {
    doc.addEventListener('click', function (event) {
      var el = event.target;
      var button = el && el.closest ? el.closest('button') : null;
      if (!button) return;
      var label = String(button.textContent || '').trim();
      if (label === '価格を入力') startPrice('価格入力');
      else if (label === '価格を登録' && button.closest('.st-dialog-wrap')) {
        if (!activeFlow) {
          startPrice('価格入力');
          var headings = doc.querySelectorAll('.st-dialog-wrap h3');
          for (var i = 0; i < headings.length; i += 1) {
            var m = /^不足単価の入力\s+(.+)$/.exec(String(headings[i].textContent || '').trim());
            if (m) activeFlow.manageNo = m[1];
          }
        }
        activeFlow.saveStartMs = now();
        activeFlow.saveFirstCall = calls.length;
        watchSave(activeFlow);
      }
      else if (label === 'キャンセル' && activeFlow && button.closest('.st-dialog-wrap')) finishFlow(activeFlow, 'キャンセル');
    }, true);

    var checkDisplay = function () {
      if (display.existingScreenMs == null
        && (doc.getElementById('ayanas-floor-portal-root') || doc.getElementById('ayanas-store-deadline-root'))) {
        display.existingScreenMs = Math.round(now());
      }
      var root = doc.getElementById('ayanas-store-tasks-root');
      if (display.newFeatureMs == null && root) {
        var body = root.querySelector('.st-body');
        if (body && String(body.textContent || '').trim()) display.newFeatureMs = Math.round(now());
      }
      if (activeFlow && !activeFlow.manageNo) {
        var headings = doc.querySelectorAll('.st-dialog-wrap h3');
        for (var i = 0; i < headings.length; i += 1) {
          var m = /^不足単価の入力\s+(.+)$/.exec(String(headings[i].textContent || '').trim());
          if (m) activeFlow.manageNo = m[1];
        }
      }
    };
    var observe = function () {
      if (!doc.documentElement || !window.MutationObserver) return;
      checkDisplay();
      new window.MutationObserver(checkDisplay).observe(doc.documentElement, { childList: true, subtree: true });
    };
    observe();

    // 初回表示後、API通信が1秒間なくなった時点を記録する。
    var quietSince = now();
    var lastCount = 0;
    var timer = window.setInterval(function () {
      if (calls.length !== lastCount || pending > 0) {
        lastCount = calls.length;
        quietSince = now();
      }
      var shown = display.newFeatureMs != null || (CONFIG.stage === 'existing' && display.existingScreenMs != null);
      if (shown && calls.length > 0 && pending === 0 && now() - quietSince >= 1000) {
        display.initialSettledMs = Math.round(quietSince);
        display.initialApiCalls = calls.length;
        window.clearInterval(timer);
      } else if (now() > 120000) {
        window.clearInterval(timer);
      }
    }, 250);
  }

  window.AYANAS_TestMeasure = {
    recordCall: recordCall,
    begin: begin,
    end: end,
    startPrice: function (label) { startPrice(label); },
    finishPrice: function () { finishFlow(activeFlow, '手動終了'); },
    markDisplayed: function () { display.manualMs = Math.round(now()); },
    report: report,
    reset: reset,
    download: download
  };
})(window);
