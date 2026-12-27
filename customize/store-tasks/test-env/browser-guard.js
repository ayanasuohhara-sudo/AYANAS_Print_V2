(function (window) {
  'use strict';
  // 生成時に検証ホストと対応表を埋め込む。
  var CONFIG = window.__AYANAS_TEST_GUARD_CONFIG__;
  if (!CONFIG) return;

  var PRODUCTION = 'o5nppg7kb4ly.cybozu.com';
  var allowed = {};
  Object.keys(CONFIG.apps || {}).forEach(function (k) {
    if (CONFIG.apps[k] != null) allowed[String(CONFIG.apps[k])] = true;
  });

  function hostAllowed() {
    var h = String(window.location.hostname || '').toLowerCase().replace(/\.+$/, '');
    return h !== PRODUCTION && h.indexOf('o5nppg7kb4ly') === -1
      && window.location.protocol === 'https:' && h === CONFIG.host;
  }

  var blocked = [];
  function deny(reason) {
    var e = new Error('[A550検証環境] ' + reason);
    e.code = 'A550_TEST_BLOCKED';
    blocked.push({ time: new Date().toISOString(), reason: reason });
    if (blocked.length > 200) blocked.shift();
    return e;
  }

  function parse(url) {
    try { return new URL(String(url), window.location.href); } catch (_) { return null; }
  }

  function checkApp(app) {
    if (app == null || !allowed[String(app)]) throw deny('対応表にないアプリへのアクセスを拒否しました: ' + String(app));
  }

  function checkApi(url, params) {
    if (!hostAllowed()) throw deny('確認済みの検証ホストではありません。');
    var u = parse(url);
    if (!u || u.protocol !== 'https:' || u.hostname !== CONFIG.host || u.port) {
      throw deny('検証ホスト以外への通信を拒否しました。');
    }
    var p = u.pathname;
    if (p.indexOf('/k/v1/') !== 0) throw deny('許可されていないAPIです: ' + p);

    var endpoint = p.slice('/k/v1/'.length);
    if (!/\.json$/.test(endpoint)) endpoint += '.json';
    if (endpoint === 'bulkRequest.json') {
      var requests = params && params.requests;
      if (!Array.isArray(requests)) throw deny('一括リクエストの内容を確認できません。');
      requests.forEach(function (r) { checkApi(r.api, r.payload); });
      return;
    }
    if (endpoint === 'records/cursor.json' && params && params.id && params.app == null) {
      // カーソルの継続取得。作成時にアプリを確認済みのカーソルだけを許可する。
      if (!cursors[String(params.id)]) throw deny('確認できないカーソルへのアクセスを拒否しました。');
      return;
    }
    if (endpoint === 'app.json') {
      checkApp(params && (params.id != null ? params.id : params.app));
      return;
    }
    if (endpoint === 'file.json') {
      throw deny('検証用カスタマイズからのファイルAPIは使用できません。');
    }

    var found = false;
    if (params && typeof params === 'object') {
      if (Object.prototype.hasOwnProperty.call(params, 'app')) {
        checkApp(params.app);
        found = true;
      }
      if (Object.prototype.hasOwnProperty.call(params, 'apps')) {
        if (!Array.isArray(params.apps)) throw deny('アプリ指定が不正です。');
        params.apps.forEach(function (a) { checkApp(a && typeof a === 'object' ? a.app : a); });
        found = true;
      }
    }
    if (u.searchParams.has('app')) {
      checkApp(u.searchParams.get('app'));
      found = true;
    }
    if (!found) throw deny('対象アプリを確認できないAPIを拒否しました: ' + p);
  }

  var cursors = {};
  var original = window.kintone;
  var enabled = hostAllowed();
  if (enabled && original && original.app && typeof original.app.getId === 'function') {
    var current = original.app.getId();
    if (current != null && !allowed[String(current)]) enabled = false;
  }

  function notify(url, method, params, promise) {
    var m = window.AYANAS_TestMeasure;
    if (m && typeof m.recordCall === 'function') {
      try { m.recordCall(url, method, params, promise); } catch (_) { /* 計測の失敗で処理を止めない */ }
    }
  }

  function guardedApi(url, method, params, success, failure) {
    try {
      checkApi(url, params);
    } catch (e) {
      if (typeof failure === 'function') {
        failure(e);
        return;
      }
      return Promise.reject(e);
    }
    var result = original.api.apply(original, arguments);
    var promise = result && typeof result.then === 'function' ? result : null;
    if (promise) {
      promise.then(function (r) {
        if (r && r.id && String(url).indexOf('/records/cursor.json') !== -1) cursors[String(r.id)] = true;
      }, function () {});
    }
    notify(url, method, params, promise);
    return result;
  }

  if (original && original.api) {
    guardedApi.url = function (p, https) {
      if (!hostAllowed()) throw deny('確認済みの検証ホストではありません。');
      var u = parse(original.api.url.call(original.api, p, https));
      if (!u || u.hostname !== CONFIG.host || u.protocol !== 'https:') throw deny('検証ホスト以外のAPI URLを拒否しました。');
      return original.api.url.call(original.api, p, https);
    };
  }

  var safeKintone = original;
  if (original) {
    safeKintone = Object.create(original);
    Object.defineProperty(safeKintone, 'api', { value: guardedApi, enumerable: true });
    Object.defineProperty(safeKintone, 'proxy', {
      value: function () { return Promise.reject(deny('外部APIへのプロキシ通信を拒否しました。')); },
      enumerable: true
    });
    Object.defineProperty(safeKintone, 'proxyUrl', {
      value: function () { throw deny('外部APIへのプロキシ通信を拒否しました。'); },
      enumerable: true
    });
  }

  function decodeBody(body) {
    if (body == null || body === '') return {};
    if (typeof body === 'string') {
      try { return JSON.parse(body); } catch (_) {
        var out = {};
        new URLSearchParams(body).forEach(function (v, k) { out[k] = v; });
        return out;
      }
    }
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
      var o = {};
      body.forEach(function (v, k) { o[k] = v; });
      return o;
    }
    return {};
  }

  function checkNetwork(url, body) {
    if (!hostAllowed()) throw deny('確認済みの検証ホストではありません。');
    var u = parse(url);
    if (!u || u.protocol !== 'https:' || u.hostname !== CONFIG.host || u.port) {
      throw deny('検証ホスト以外への通信を拒否しました。');
    }
    if (u.pathname.indexOf('/k/v1/') === 0 || /\/k\/guest\//.test(u.pathname)) {
      var params = decodeBody(body);
      u.searchParams.forEach(function (v, k) {
        if (params[k] === undefined) params[k] = v;
      });
      checkApi(u.href, params);
    } else {
      throw deny('許可されていない通信先です: ' + u.pathname);
    }
  }

  var nativeFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  function guardedFetch(input, init) {
    try {
      var url = input && typeof input === 'object' && input.url ? input.url : input;
      checkNetwork(url, init && init.body);
    } catch (e) {
      return Promise.reject(e);
    }
    if (!nativeFetch) return Promise.reject(deny('fetchを使用できません。'));
    var options = Object.assign({}, init || {}, { redirect: 'error' });
    var promise = nativeFetch(input, options);
    var u = input && typeof input === 'object' && input.url ? input.url : input;
    notify(u, (init && init.method) || 'GET', decodeBody(init && init.body), promise);
    return promise;
  }

  var NativeXHR = window.XMLHttpRequest;
  function GuardedXHR() {
    var xhr = new NativeXHR();
    var open = xhr.open;
    var send = xhr.send;
    var targetUrl = '';
    var method = 'GET';
    xhr.open = function (m, url) {
      method = m;
      targetUrl = url;
      return open.apply(xhr, arguments);
    };
    xhr.send = function (body) {
      checkNetwork(targetUrl, body);
      var result = send.apply(xhr, arguments);
      var promise = new Promise(function (resolve, reject) {
        xhr.addEventListener('loadend', function () {
          if (xhr.status >= 200 && xhr.status < 300) resolve({});
          else reject(new Error('HTTP ' + xhr.status));
        });
      });
      notify(targetUrl, method, decodeBody(body), promise);
      return result;
    };
    return xhr;
  }

  function BlockedConnection() {
    throw deny('外部への常時接続を拒否しました。');
  }

  function linkAllowed(href) {
    if (href == null || href === '') return true;
    var raw = String(href).trim();
    if (raw.charAt(0) === '#') return true;
    if (/^(?:javascript|mailto|tel):/i.test(raw)) return false;
    var u = parse(raw);
    if (!u) return false;
    if (u.protocol !== 'https:' || u.hostname !== CONFIG.host || u.port) return false;
    var m = /^\/(?:k\/)?(?:m\/)?(?:k\/)?(\d+)(?:\/|$)/.exec(u.pathname);
    var appMatch = /^\/k\/(?:m\/)?(\d+)(?:\/|$)/.exec(u.pathname);
    if (appMatch) return !!allowed[appMatch[1]];
    if (/^\/k\/guest\//.test(u.pathname)) return false;
    return !m || !!allowed[m[1]];
  }

  function disableLink(a) {
    var href = a.getAttribute('href');
    if (href == null || linkAllowed(href)) return;
    a.removeAttribute('href');
    a.removeAttribute('target');
    a.setAttribute('aria-disabled', 'true');
    a.setAttribute('title', '検証環境では利用できないリンクです');
    a.setAttribute('data-a550-disabled', '1');
    if (a.style) {
      a.style.opacity = '0.5';
      a.style.cursor = 'not-allowed';
    }
  }

  function scan(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.matches && node.matches('a[href]')) disableLink(node);
    if (node.querySelectorAll) {
      var links = node.querySelectorAll('a[href]');
      for (var i = 0; i < links.length; i += 1) links[i].removeAttribute && disableLink(links[i]);
    }
  }

  var nativeOpen = typeof window.open === 'function' ? window.open.bind(window) : null;
  function guardedOpen(url) {
    if (!hostAllowed() || !linkAllowed(url)) {
      deny('検証環境では利用できないリンクを拒否しました。');
      return null;
    }
    return nativeOpen ? nativeOpen.apply(null, arguments) : null;
  }

  if (window.document) {
    var doc = window.document;
    var onClick = function (event) {
      var el = event.target;
      while (el && el !== doc) {
        if (el.tagName === 'A' && (el.hasAttribute('href') || el.getAttribute('data-a550-disabled'))) {
          if (!hostAllowed() || el.getAttribute('data-a550-disabled') || !linkAllowed(el.getAttribute('href'))) {
            event.preventDefault();
            event.stopPropagation();
          }
          return;
        }
        el = el.parentNode;
      }
    };
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('auxclick', onClick, true);
    doc.addEventListener('contextmenu', function (event) {
      var el = event.target;
      if (el && el.closest) {
        var a = el.closest('a[href]');
        if (a) disableLink(a);
      }
    }, true);

    var startObserver = function () {
      if (!doc.documentElement) return;
      scan(doc.documentElement);
      if (window.MutationObserver) {
        new window.MutationObserver(function (mutations) {
          mutations.forEach(function (m) {
            if (m.type === 'attributes') {
              if (m.target.tagName === 'A') disableLink(m.target);
            } else {
              for (var i = 0; i < m.addedNodes.length; i += 1) scan(m.addedNodes[i]);
            }
          });
        }).observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
      }
    };
    startObserver();
  }

  try { window.open = guardedOpen; } catch (_) { /* 変更できない場合も生成ファイル側で制限する */ }

  window.AYANAS_TestEnvironmentGuard = {
    allowed: enabled,
    host: CONFIG.host,
    kintone: safeKintone,
    fetch: guardedFetch,
    XMLHttpRequest: GuardedXHR,
    WebSocket: BlockedConnection,
    EventSource: BlockedConnection,
    open: guardedOpen,
    checkApi: checkApi,
    linkAllowed: linkAllowed,
    blocked: blocked
  };
  delete window.__AYANAS_TEST_GUARD_CONFIG__;
})(window);
