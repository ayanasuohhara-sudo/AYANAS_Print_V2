'use strict';

// JavaScriptを字句単位で読み、アプリ参照として使われている箇所だけを書き換える。
const C = require('./common');

function tokenize(src) {
  const tokens = [];
  let i = 0;
  const stack = [];

  function push(type, start, end) {
    const t = { type, start, end, text: src.slice(start, end) };
    tokens.push(t);
    return t;
  }
  function prevSignificant() {
    for (let j = tokens.length - 1; j >= 0; j -= 1) {
      if (tokens[j].type !== 'comment') return tokens[j];
    }
    return null;
  }
  function regexAllowed() {
    const p = prevSignificant();
    if (!p) return true;
    if (p.type === 'number' || p.type === 'string' || p.type === 'regex' || p.type === 'template') return false;
    if (p.type === 'ident') return ['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await', 'instanceof'].includes(p.text);
    return ![')', ']', '}', '++', '--'].includes(p.text);
  }
  function readTemplate(start, from) {
    let j = from;
    while (j < src.length) {
      if (src[j] === '\\') { j += 2; continue; }
      if (src[j] === '`') {
        i = j + 1;
        push('template', start, i);
        return;
      }
      if (src[j] === '$' && src[j + 1] === '{') {
        i = j + 2;
        push('template', start, i);
        stack.push({ template: true, depth: 0 });
        return;
      }
      j += 1;
    }
    throw new Error('テンプレート文字列が終了していません。');
  }

  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (/\s/.test(c)) { i += 1; continue; }
    const start = i;
    if (c === '/' && n === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i += 1;
      push('comment', start, i);
      continue;
    }
    if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new Error('コメントが終了していません。');
      i = end + 2;
      push('comment', start, i);
      continue;
    }
    if (c === '\'' || c === '"') {
      i += 1;
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\') i += 2;
        else i += 1;
      }
      if (i >= src.length) throw new Error('文字列が終了していません。');
      i += 1;
      push('string', start, i);
      continue;
    }
    if (c === '`') {
      readTemplate(start, i + 1);
      continue;
    }
    if (c === '}' && stack.length && stack[stack.length - 1].depth === 0) {
      stack.pop();
      readTemplate(start, i + 1);
      continue;
    }
    if (c === '{') {
      if (stack.length) stack[stack.length - 1].depth += 1;
    } else if (c === '}') {
      if (stack.length) stack[stack.length - 1].depth -= 1;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(n || ''))) {
      const m = /^(?:0[xX][\da-fA-F]+|0[bB][01]+|0[oO][0-7]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)n?/.exec(src.slice(i, i + 100));
      i += m[0].length;
      push('number', start, i);
      continue;
    }
    if (/[A-Za-z_$\u0080-\uffff]/.test(c)) {
      i += 1;
      while (i < src.length && /[\w$\u0080-\uffff]/.test(src[i])) i += 1;
      push('ident', start, i);
      continue;
    }
    if (c === '/' && regexAllowed()) {
      i += 1;
      let inClass = false;
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) break;
        else if (src[i] === '\n') throw new Error('正規表現を読み取れません。');
        i += 1;
      }
      i += 1;
      while (i < src.length && /[a-z]/i.test(src[i])) i += 1;
      push('regex', start, i);
      continue;
    }
    const multi = ['===', '!==', '>>>', '**=', '&&=', '||', '??', '?.', '==', '!=', '<=', '>=', '&&', '++', '--', '=>', '+=', '-=', '*=', '/=', '**'];
    const op = multi.find((x) => src.startsWith(x, i)) || c;
    i += op.length;
    push('punct', start, i);
  }
  return tokens;
}

function unquote(t) {
  if (t.type === 'string') return t.text.slice(1, -1);
  return t.text;
}

function isAppName(name) {
  if (!name) return false;
  return /^(?:app|apps|app_?id|appid|appIds|APP|APPS|APP_ID|APP_IDS)$/i.test(name)
    || /(?:^|_)APP(?:_?ID)?$/i.test(name)
    || /APP_ID$/i.test(name)
    || /[a-z0-9]App(?:Id|ID)$/.test(name)
    || /(?:^|_)(?:APP|APPS)_(?:ID|IDS)$/i.test(name);
}

function rewriteJs(src, options) {
  const { map, host, filename = 'script.js' } = options;
  const all = tokenize(src);
  const t = all.filter((x) => x.type !== 'comment');
  const edits = [];
  const changes = [];
  const unmapped = [];
  const done = new Set();

  const lineOf = (pos) => src.slice(0, pos).split('\n').length;
  function edit(start, end, text) {
    edits.push({ start, end, text });
  }
  function target(source, token, kind) {
    const key = String(Number(source));
    const mapped = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
    const info = { line: lineOf(token.start), source: key, target: mapped == null ? 0 : Number(mapped), kind };
    changes.push(info);
    if (mapped == null) unmapped.push(info);
    return mapped == null ? 0 : Number(mapped);
  }
  function literalNumber(tok) {
    if (!tok) return null;
    if (tok.type === 'number' && /^\d+$/.test(tok.text)) return tok.text;
    if (tok.type === 'string' && /^\d+$/.test(unquote(tok))) return unquote(tok);
    return null;
  }
  function replaceValue(tok, kind) {
    const v = literalNumber(tok);
    if (v == null || done.has(tok)) return;
    done.add(tok);
    if (Number(v) === 0) return;
    const n = target(v, tok, kind);
    const text = tok.type === 'string' ? tok.text[0] + String(n) + tok.text[0] : String(n);
    edit(tok.start, tok.end, text);
  }

  // 括弧の対応と、オブジェクトの名前を記録する。
  const containers = [];
  const containerAt = new Array(t.length);
  for (let i = 0; i < t.length; i += 1) {
    const x = t[i];
    if (x.type === 'punct' && ['{', '[', '('].includes(x.text)) {
      let name = '';
      if (i >= 2 && [':', '='].includes(t[i - 1].text)) name = unquote(t[i - 2]);
      // Object.freeze({...})
      if (i >= 3 && t[i - 1].text === '(' && t[i - 2].text === 'freeze') {
        // 外側の呼び出し側で判定する
      }
      if (x.text === '{' && i >= 1 && t[i - 1].text === '(' && containers.length) {
        // no-op
      }
      containers.push({ open: x.text, name });
      containerAt[i] = containers[containers.length - 1];
      continue;
    }
    if (x.type === 'punct' && ['}', ']', ')'].includes(x.text)) {
      containers.pop();
      containerAt[i] = containers[containers.length - 1] || null;
      continue;
    }
    containerAt[i] = containers[containers.length - 1] || null;
  }

  // Object.freeze などで包まれた設定オブジェクトにも名前を付ける。
  for (let i = 0; i < t.length; i += 1) {
    if (t[i].text === 'freeze' && t[i + 1] && t[i + 1].text === '(' && t[i + 2] && t[i + 2].text === '{') {
      const name = i >= 4 ? unquote(t[i - 3]) : '';
      if (name) containerAt[i + 2].name = name;
    }
  }

  for (let i = 0; i < t.length; i += 1) {
    const x = t[i];
    const next = t[i + 1];
    const after = t[i + 2];
    const container = containerAt[i];

    // ACTIVE_BY_APP のように、キー自体がアプリIDのオブジェクト。
    if (container && container.open === '{' && /^(?:ACTIVE_BY_APP|APP_MAP|APPS_BY_ID|BY_APP_ID)$/.test(container.name)
      && next && next.text === ':' && literalNumber(x) != null
      && t[i - 1] && ['{', ','].includes(t[i - 1].text)) {
      const v = literalNumber(x);
      done.add(x);
      const mapped = Object.prototype.hasOwnProperty.call(map, String(Number(v))) ? map[String(Number(v))] : null;
      if (mapped == null) {
        const info = { line: lineOf(x.start), source: String(Number(v)), target: null, kind: 'key' };
        changes.push(info);
        unmapped.push(info);
        // 未作成アプリのキーは、実際のアプリIDと衝突しない文字列にする。
        edit(x.start, x.end, JSON.stringify('unmapped-' + v));
      } else {
        changes.push({ line: lineOf(x.start), source: String(Number(v)), target: Number(mapped), kind: 'key' });
        edit(x.start, x.end, String(mapped));
      }
      continue;
    }

    if ((x.type === 'ident' || x.type === 'string') && next && after) {
      const name = unquote(x);
      const isProperty = next.text === ':' && container && container.open === '{'
        && t[i - 1] && ['{', ','].includes(t[i - 1].text);
      const isAssignment = next.text === '=';
      const inAppObject = isProperty && /^(?:APP|APPS|APP_IDS|APP_ID|APP_MAP)$/i.test(container.name);
      if ((isProperty || isAssignment) && (isAppName(name) || inAppObject)) {
        replaceValue(after, name);
        // const X = C.ORDER_APP_ID || 16;
        if (after.type === 'ident' || (after.type === 'punct' && after.text === '(')) {
          let j = i + 2;
          while (j < t.length && ![' ;'.trim(), ',', '\n'].includes(t[j].text)) {
            if (['||', '??'].includes(t[j].text) && literalNumber(t[j + 1]) != null) {
              replaceValue(t[j + 1], name);
              break;
            }
            if (j + 1 < t.length && /\n/.test(src.slice(t[j].end, t[j + 1].start))) break;
            j += 1;
          }
        }
      }

      // X.ORDER_APP_ID || 16 のような、別の変数への代入。
      if (isAppName(name) && ['||', '??'].includes(next.text)) replaceValue(after, name);
    }

    // kintone.app.getId() === 92
    if (x.type === 'ident' && x.text === 'getId' && t[i - 1] && t[i - 1].text === '.'
      && t[i - 2] && t[i - 2].text === 'app') {
      let j = i + 1;
      if (t[j] && t[j].text === '(' && t[j + 1] && t[j + 1].text === ')') {
        j += 2;
        while (t[j] && t[j].text === ')') j += 1;
        if (t[j] && ['===', '==', '!==', '!='].includes(t[j].text)) replaceValue(t[j + 1], 'kintone.app.getId');
      }
    }
    // 92 === Number(kintone.app.getId())
    if (literalNumber(x) != null && next && ['===', '==', '!==', '!='].includes(next.text)) {
      const rest = t.slice(i + 2, i + 9).map((y) => y.text).join('');
      if (/^(?:Number\()?kintone\.app\.getId\(\)/.test(rest)) replaceValue(x, 'kintone.app.getId');
    }

    // アプリIDを表す変数との比較。
    if (x.type === 'ident' && isAppName(x.text) && next && ['===', '==', '!==', '!='].includes(next.text)) {
      replaceValue(after, x.text);
    }

    if (x.type === 'string' || x.type === 'template' || x.type === 'comment' || x.type === 'regex') {
      let text = x.text;
      let changed = false;

      if (x.type !== 'comment') {
        text = text.replace(/(\/(?:k\/)?(?:m\/)?k\/|\/k\/)(\d+)(?=$|[/?#"'`\s<>)])/g, (whole, prefix, id) => {
          changed = true;
          return prefix + String(target(id, x, 'url'));
        });
        // 上の式は /k/16 と /k/m/16 を対象にする。
        text = text.replace(/([?&](?:app|appId|app_id)=)(\d+)/g, (whole, prefix, id) => {
          changed = true;
          return prefix + String(target(id, x, 'url'));
        });
      }

      if (x.type !== 'comment' || options.rewriteComments !== false) {
        const replaced = text.replace(/(?:https?:)?\/\/o5nppg7kb4ly\.cybozu\.com\.?|o5nppg7kb4ly\.cybozu\.com\.?/ig, () => {
          return '__PRODUCTION_HOST__';
        });
        if (replaced !== text) {
          // 本番拒否用の設定は保持する。
          const before = src.slice(Math.max(0, x.start - 200), x.start);
          const keep = /PRODUCTION_HOSTS\s*:\s*(?:Object\.freeze\s*\(\s*)?\[[^\]]*$/.test(before);
          if (!keep) {
            let result = '';
            let last = 0;
            const re = /__PRODUCTION_HOST__/g;
            let m;
            const originals = [...text.matchAll(/(?:https?:)?\/\/o5nppg7kb4ly\.cybozu\.com\.?|o5nppg7kb4ly\.cybozu\.com\.?/ig)];
            let oi = 0;
            while ((m = re.exec(replaced))) {
              const original = originals[oi++][0];
              const prefix = original.startsWith('//') ? '//' : original.startsWith('http') ? 'https://' : '';
              result += replaced.slice(last, m.index) + prefix + host;
              last = m.index + m[0].length;
            }
            text = result + replaced.slice(last);
            changed = true;
          }
        }
      }
      if (changed) edit(x.start, x.end, text);
    }
  }

  // 本番の一覧IDは検証環境に存在しないため、一覧指定を外す。
  for (let i = 0; i < t.length; i += 1) {
    if (t[i].type === 'ident' && t[i].text === 'VIEW_ID' && t[i + 1] && t[i + 1].text === '='
      && t[i + 2] && t[i + 2].type === 'number') {
      edit(t[i + 2].start, t[i + 2].end, '0');
      changes.push({ line: lineOf(t[i].start), source: t[i + 2].text, target: 0, kind: 'VIEW_ID' });
    }
  }

  edits.sort((a, b) => a.start - b.start);
  let out = '';
  let pos = 0;
  for (const e of edits) {
    if (e.start < pos) throw new Error(`書き換え箇所が重複しています: ${filename}:${lineOf(e.start)}`);
    out += src.slice(pos, e.start) + e.text;
    pos = e.end;
  }
  out += src.slice(pos);
  return { code: out, changes, unmapped };
}

function rewriteCss(src, options) {
  const changes = [];
  const code = src.replace(/(https?:)?\/\/o5nppg7kb4ly\.cybozu\.com\.?/ig, (whole, protocol) => {
    changes.push({ kind: 'host' });
    return (protocol || '') + options.host;
  }).replace(/url\(\s*(['"]?)\/k\/(\d+)(?=[/?#)'"])/g, (whole, q, id) => {
    const mapped = options.map[id] || 0;
    changes.push({ kind: 'url', source: id, target: mapped });
    return `url(${q}/k/${mapped}`;
  });
  return { code, changes, unmapped: [] };
}

function sensitiveFindings(content) {
  const findings = [];
  const s = String(content);
  const patterns = [
    ['メールアドレス', /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig],
    ['秘密情報', /(?:X-Cybozu-API-Token|X-Cybozu-Authorization|api[_-]?token|client[_-]?secret|password)\s*['"]?\s*[:=]\s*['"][^'"\s]{6,}['"]/ig],
    ['秘密鍵', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g]
  ];
  for (const [kind, re] of patterns) {
    let m;
    while ((m = re.exec(s))) {
      if (kind === 'メールアドレス' && /@example\.(?:invalid|com|org|net)$/i.test(m[0])) continue;
      findings.push({ kind, line: s.slice(0, m.index).split('\n').length });
    }
  }
  return findings;
}

module.exports = { tokenize, rewriteJs, rewriteCss, sensitiveFindings };
