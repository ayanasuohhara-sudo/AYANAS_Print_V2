(function (root) {
  'use strict';
  const C = root.AYANAS_StoreTasksConfig;
  const E = root.AYANAS_StoreTasksEngine;
  const API = root.AYANAS_StoreTasksApi;
  if (!C || !E || !API || typeof kintone === 'undefined') return;
  if (!C.ENABLED) return;

  const { text, idOf, revOf } = E;
  const A = C.APPS;
  const T = E.TYPE;
  const S = E.STATUS;
  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const msg = (e) => {
    if (e && (e.message || e.errorMessage || e.code)) return String(e.message || e.errorMessage || e.code);
    if (typeof e === 'string' && e) return e;
    return '通信エラーが発生しました。通信状態を確認して、もう一度お試しください。';
  };
  const yen = (n) => Number(n || 0).toLocaleString('ja-JP') + '円';
  const fmt = (s) => {
    if (!s) return '';
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return String(s);
    return new Intl.DateTimeFormat('ja-JP', {
      timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).format(d);
  };
  const userName = (r, k) => {
    const v = E.val(r, k);
    return Array.isArray(v) && v.length ? v.map((u) => u.name || u.code).join('、') : '';
  };

  let service;
  let host = null;
  let container = null;
  let observer = null;
  let timer = 0;
  let mode = '';
  let calendarMode = 'delivery';
  let hiddenChildren = [];
  let data = null;
  let historyRows = [];
  let busy = false;
  let refreshing = null;
  let loadError = '';
  let syncReport = null;
  let rowErrors = new Map();
  let expanded = new Set();
  let notice = null;
  let tab = 'today';
  let limit = 30;
  let focusTask = '';
  let dialogOpen = false;
  let dialogError = '';
  let dialogRender = null;
  let filters = { query: '', type: '', assignee: '', from: '', to: '', due: '' };
  let filtersOpen = false;
  let month = '';
  let selectedDay = '';
  let calType = '';
  let handlers = new Map();
  let scopes = new Map();
  let scope = '';
  let serial = 0;

  function on(fn) {
    const id = String(++serial);
    handlers.set(id, fn);
    if (!scopes.has(scope)) scopes.set(scope, []);
    scopes.get(scope).push(id);
    return id;
  }
  function begin(name) {
    for (const id of scopes.get(name) || []) handlers.delete(id);
    scopes.set(name, []);
    scope = name;
  }
  function btn(label, fn, cls, disabled, extra) {
    return `<button type="button" class="st-btn ${cls || ''}" data-st-action="${on(fn)}"${disabled || busy ? ' disabled' : ''} ${extra || ''}>${esc(label)}</button>`;
  }
  const day = () => E.today(new Date());
  const isAdmin = () => data && data.ctx.role === 'admin';
  const taskById = (id) => data && data.tasks.find((t) => idOf(t) === String(id));

  function customerOf(t) {
    return data.customers.get(text(t, 'st_personal_customer_id')) || null;
  }
  function customerChanged(t) {
    const o = data.orderMap.get(text(t, 'st_order_id'));
    return !!(o && text(o, 'personal_customer_id') !== text(t, 'st_personal_customer_id'));
  }
  function estimateOf(t) {
    return (data.estimates || []).find((e) => text(e, 'st_estimate_key') === text(t, 'st_estimate_key')) || null;
  }
  function customerName(t) {
    const c = customerOf(t);
    if (c && text(c, 'customer_name')) return text(c, 'customer_name');
    const o = data.orderMap.get(text(t, 'st_order_id'));
    if (customerChanged(t)) return '変更前のお客様';
    return (o && text(o, 'client_name')) || 'お客様名未確認';
  }
  function taskWarnings(t) {
    const o = data.orderMap.get(text(t, 'st_order_id'));
    const w = E.warnings(o, o ? data.customers.get(text(o, 'personal_customer_id')) : null, data.customerError ? 'denied' : '');
    if (text(t, 'st_sync_error')) w.push(text(t, 'st_sync_error'));
    if (text(t, 'st_pending_operation')) w.push('保存未完了');
    if (o && E.isActive(t) && text(t, 'st_task_type') === T.ready) {
      if (E.terminalReason(o)) w.push('受注状態が変更されています（' + E.terminalReason(o) + '）');
      else if (!E.isReady(o) && text(t, 'st_hold_type') !== '自動') w.push('受注状態が変更されています');
    }
    return [...new Set(w)];
  }
  function eligible(t) {
    if (!t || E.isClosed(t) || text(t, 'st_pending_operation')) return false;
    if (text(t, 'st_origin') === '初期移行・要確認') return false;
    if (['自動', '異常'].includes(text(t, 'st_hold_type'))) return false;
    const o = data.orderMap.get(text(t, 'st_order_id'));
    if (!o || E.terminalReason(o) || customerChanged(t)) return false;
    if (text(t, 'st_task_type') === T.ready) {
      return E.isReady(o);
    }
    if (E.isEstimateType(text(t, 'st_task_type'))) {
      const e = estimateOf(t);
      if (!e || text(e, 'st_pending_operation')) return false;
      if ([T.estimateContact, T.estimateAnswer].includes(text(t, 'st_task_type'))) {
        return text(e, 'st_status') === '確定'
          && E.sameEstimateContent(E.parseJson(E.val(e, 'st_snapshot'), null), E.estimateContent(o));
      }
    }
    return true;
  }

  function amountHtml(o) {
    if (!o) return '';
    const a = E.amountOf(o);
    return a.complete ? `<span>税込 ${esc(yen(a.inc))}</span>` : '<span>金額未確定</span>';
  }

  function itemName(o) {
    if (!o) return '受注を確認できません';
    const ds = E.details(o);
    return [text(o, 'kimono_type'), ds.map((d) => `${d.name || d.code}${d.qty ? ' ×' + d.qty : ''}`).join('、')]
      .filter(Boolean).join(' / ');
  }

  function portalUrl(id) {
    return `/k/${A.portal}/?storeTask=${encodeURIComponent(id)}`;
  }

  let background = null;
  let generation = 0;
  let changeVersion = 0;
  let resyncNeeded = false;

  function interacting() {
    return busy || dialogOpen || expanded.size > 0 || editing();
  }

  function startBackground(input) {
    if (!container) return Promise.resolve();
    if (background) return background;
    if (data && (!data.ctx.settings.enabled)) return Promise.resolve();
    const gen = generation;
    const version = changeVersion;
    background = (async () => {
      // 呼び出し元がbackgroundを保持してから描画する。
      await Promise.resolve();
      render();
      try {
        let synced = null;
        let syncError = null;
        try {
          synced = await service.sync(input ? { input } : undefined);
        } catch (e) {
          if (e && (e.code === 'ST_FORBIDDEN' || e.code === 'ST_ENV')) throw e;
          syncError = e;
        }
        if (gen !== generation || !container) return;
        if (busy || version !== changeVersion) {
          resyncNeeded = true;
          return;
        }
        let next;
        if (synced && input && data && !data.customerError) {
          // 初回表示で取得した顧客情報を再利用する。
          next = await service.loadAfterSync(synced, data);
        } else if (synced && data && !data.customerError) {
          next = await service.loadAfterSync(synced, data, { refreshCustomers: true });
        } else {
          next = await service.load(synced);
        }
        const histories = tab === 'history' ? await service.history() : null;
        if (gen !== generation || !container) return;
        if (busy || version !== changeVersion) {
          resyncNeeded = true;
          return;
        }
        data = next;
        if (histories && tab === 'history') historyRows = histories;
        loadError = '';
        if (syncError) {
          syncReport = syncError.code === 'ST_DISABLED' ? null
            : { errors: [{ orderId: '', message: msg(syncError) }], warnings: [], created: 0, updated: 0, pending: 0 };
        } else syncReport = synced && synced.skipped ? null : synced;
      } catch (e) {
        if (gen !== generation || !container) return;
        if (e && (e.code === 'ST_FORBIDDEN' || e.code === 'ST_ENV')) {
          data = null;
          historyRows = [];
          loadError = msg(e);
        } else {
          syncReport = { errors: [{ orderId: '', message: msg(e) }], warnings: [], created: 0, updated: 0, pending: 0 };
        }
      } finally {
        if (gen === generation) {
          background = null;
          if (container) render();
          if (resyncNeeded && !busy && container) {
            resyncNeeded = false;
            startBackground(null);
          }
        }
      }
    })();
    return background;
  }

  async function refresh(options) {
    const opts = options || {};
    if (!container) return;
    if (refreshing) {
      await refreshing;
      if (!opts.force) return;
    }
    if (opts.auto && interacting()) return;
    if (opts.auto && background) return background;
    if (data && opts.sync !== false) {
      if (background) {
        if (!opts.force) return background;
        await background;
        if (background) return background;
      }
      return startBackground(null);
    }
    const gen = generation;
    refreshing = (async () => {
      try {
        const loaded = await service.load();
        const histories = tab === 'history' ? await service.history() : null;
        if (gen !== generation) return;
        data = loaded;
        if (histories) historyRows = histories;
        loadError = '';
      } catch (e) {
        if (gen !== generation) return;
        loadError = msg(e);
        if (e && (e.code === 'ST_FORBIDDEN' || e.code === 'ST_ENV')) {
          data = null;
          historyRows = [];
        }
      } finally {
        refreshing = null;
        if (gen === generation) render();
      }
    })();
    await refreshing;
    if (gen === generation && container && data && !loadError && opts.sync !== false) {
      const pending = startBackground(data.syncInput);
      if (opts.initial) {
        scrollToFocus();
        pending.then(scrollToFocus);
        return;
      }
      return pending;
    }
  }

  function scrollToFocus() {
    if (!focusTask || !container) return;
    const el = container.querySelector(`[data-task-id="${CSS.escape(focusTask)}"]`);
    if (el) el.scrollIntoView({ block: 'center' });
  }

  function editing() {
    if (!container) return false;
    const a = document.activeElement;
    return !!(a && container.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName));
  }

  function mergeView(change) {
    if (!data || !change) return false;
    const byId = (a, b) => Number(idOf(a)) - Number(idOf(b));
    let tasks = [...data.tasks];
    for (const t of change.tasks || []) {
      if (!t || !idOf(t)) return false;
      const i = tasks.findIndex((x) => idOf(x) === idOf(t));
      if (i >= 0) tasks[i] = t; else tasks.push(t);
    }
    let orders = data.orders;
    let orderMap = data.orderMap;
    if (change.order) {
      orders = data.orders.filter((o) => idOf(o) !== idOf(change.order));
      if (E.isStore(change.order)) orders.push(change.order);
      orders.sort(byId);
      orderMap = new Map(orders.map((o) => [idOf(o), o]));
    }
    let estimates = data.estimates || [];
    if (change.estimate) {
      estimates = estimates.filter((e) => idOf(e) !== idOf(change.estimate)).concat([change.estimate]).sort(byId);
    }
    tasks.sort(byId);
    data = Object.assign({}, data, { tasks, orders, orderMap, estimates });
    return true;
  }

  async function perform(fn, taskId, options) {
    if (busy) return;
    const opts = options || {};
    busy = true;
    changeVersion += 1;
    let applied = false;
    let failed = false;
    const apply = (change) => { applied = mergeView(change); };
    render();
    renderDialog();
    try {
      if (refreshing) await refreshing;
      await fn(apply);
      if (taskId) rowErrors.delete(String(taskId));
    } catch (e) {
      failed = true;
      applied = false;
      const m = msg(e);
      if (taskId) {
        const t = taskById(taskId);
        rowErrors.set(String(taskId), { message: m, manageNo: t ? text(t, 'st_manage_no') : '' });
      }
      if (dialogOpen) dialogError = m;
      else if (!taskId) notice = { error: true, message: m };
    } finally {
      try {
        if (!applied) {
          const task = taskId ? taskById(taskId) : null;
          const orderId = opts.orderId || (task && text(task, 'st_order_id'));
          if (!failed && data && orderId && service.loadOrderView) data = await service.loadOrderView(data, orderId);
          else data = await service.load();
        }
        if (tab === 'history') historyRows = await service.history();
        loadError = '';
      } catch (e) {
        loadError = msg(e);
        if (e && (e.code === 'ST_FORBIDDEN' || e.code === 'ST_ENV')) {
          data = null;
          historyRows = [];
        }
      }
      busy = false;
      changeVersion += 1;
      render();
      renderDialog();
      if (container && data && (resyncNeeded || (failed && opts.resyncOnError))) {
        if (background) resyncNeeded = true;
        else {
          resyncNeeded = false;
          startBackground(null);
        }
      }
    }
  }

  function successNotice(tasks, label) {
    const entries = tasks.map((t) => ({
      id: idOf(t), revision: revOf(t), key: text(t, 'st_last_operation')
    }));
    const first = tasks[0];
    let message = `登録しました：${customerName(first)} ${tasks.length > 1 ? tasks.length + '点' : text(first, 'st_manage_no')} ${label}`;
    if (tasks.length === 1 && E.isActive(first) && text(first, 'st_due_date')) message += `／次回 ${text(first, 'st_due_date')}`;
    notice = { message, entries };
  }

  function lineAllowed(t, key) {
    if (key !== 'line') return true;
    const c = customerOf(t);
    if (c && text(c, 'line_permission') === '不同意') {
      return root.confirm('このお客様はLINE配信に不同意です。LINE送信済みとして記録しますか？');
    }
    return true;
  }

  async function contact(t, key) {
    if (!lineAllowed(t, key)) return;
    const id = idOf(t), revision = revOf(t);
    const operationId = service.uid();
    const hint = {
      orderId: text(t, 'st_order_id'),
      estimateKey: E.isEstimateType(text(t, 'st_task_type')) ? text(t, 'st_estimate_key') : ''
    };
    const run = async (apply) => {
      try {
        const saved = await service.recordContact(id, revision, key, operationId, hint);
        successNotice([saved], E.RESULTS[key].label);
        if (typeof apply === 'function' && saved) {
          if (!E.isEstimateType(text(t, 'st_task_type'))) apply({ tasks: [saved] });
          else if (saved.viewTasks) apply({ tasks: saved.viewTasks });
        }
      } catch (e) {
        const current = await service.getTask(id).catch(() => null);
        if (current && text(current, 'st_pending_operation') === operationId) {
          setTimeout(() => {
            rowErrors.set(id, { message: `保存できませんでした。${E.RESULTS[key].label}の保存が完了していません。${msg(e)}`, retry: () => recover(id) });
            render();
          }, 0);
        } else if (current && revOf(current) === revision && !text(current, 'st_pending_operation')) {
          setTimeout(() => {
            rowErrors.set(id, { message: `保存できませんでした。${E.RESULTS[key].label}は登録されていません。${msg(e)}`, retry: () => perform(run, id) });
            render();
          }, 0);
        }
        throw e;
      }
    };
    await perform(run, id);
  }

  async function recover(id) {
    await perform(async () => {
      const before = await service.getTask(id);
      const pending = before && E.parseJson(E.val(before, 'st_pending_data'), null);
      const saved = await service.recover(id);
      if (pending && pending.history && ['連絡', '初期移行確認', '保留', '期限変更', '訂正'].includes(pending.history.st_action)) {
        successNotice([saved], pending.history.st_result);
      } else {
        notice = { message: '保存未完了だった処理を完了しました。' };
      }
    }, id);
  }

  function openDialog(renderFn) {
    dialogOpen = true;
    dialogError = '';
    dialogRender = renderFn;
    renderDialog();
  }
  function closeDialog() {
    if (busy) return;
    dialogOpen = false;
    dialogRender = null;
    dialogError = '';
    renderDialog();
  }

  function openBulk(pcm, type, key) {
    const tasks = data.tasks.filter((t) => text(t, 'st_personal_customer_id') === pcm && text(t, 'st_task_type') === type && eligible(t));
    if (!tasks.length) return;
    if (!lineAllowed(tasks[0], key)) return;
    const items = tasks.map((t) => ({ id: idOf(t), revision: revOf(t), selected: true }));
    const name = customerName(tasks[0]);
    openDialog(() => {
      const selected = items.filter((i) => i.selected);
      return `<h3>まとめ連絡の確認</h3>
        <p><strong>${esc(name)}</strong> ／ ${esc(type)} ／ <strong>${esc(E.RESULTS[key].label)}</strong></p>
        <p>連絡していない商品はチェックを外してください。</p>
        <div class="st-check-list">${items.map((i, idx) => {
          const t = taskById(i.id);
          if (!t) return '';
          const o = data.orderMap.get(text(t, 'st_order_id'));
          const w = taskWarnings(t);
          return `<label class="st-check"><input type="checkbox" data-st-change="${on((el) => { i.selected = el.checked; renderDialog(); })}" ${i.selected ? 'checked' : ''} ${busy ? 'disabled' : ''} data-bulk-index="${idx}">
            <span><strong>${esc(text(t, 'st_manage_no'))}</strong> ${esc(itemName(o))} ${amountHtml(o)}
            ${w.length ? `<span class="st-warning">${esc(w.join('／'))}</span>` : ''}</span></label>`;
        }).join('')}</div>
        <div class="st-actions">
          ${btn(`この内容で登録（${selected.length}点）`, () => submitBulk(selected.map((i) => ({ id: i.id, revision: i.revision })), key), 'is-primary', !selected.length)}
          ${btn('キャンセル', closeDialog)}
        </div>`;
    });
  }

  async function submitBulk(items, key, previous) {
    await perform(async () => {
      const res = await service.recordBulk(items, key);
      const ok = res.results.filter((r) => r.ok).map((r) => r.task);
      const failed = res.results.filter((r) => !r.ok);
      const allOk = [...(previous || []), ...ok];
      if (allOk.length) successNotice(allOk, E.RESULTS[key].label);
      if (!failed.length) {
        dialogOpen = false;
        dialogRender = null;
        return;
      }
      dialogRender = () => `<h3>まとめ連絡の結果</h3>
        <p>登録済み ${allOk.length}点 ／ 未登録 ${failed.length}点</p>
        <ul>${failed.map((f) => {
          const t = taskById(f.id);
          return `<li><strong>${esc(t ? text(t, 'st_manage_no') : f.id)}</strong>：${esc(f.error)}
          ${t && text(t, 'st_pending_operation') ? btn('保存を再試行', () => recover(f.id)) : ''}</li>`;
        }).join('')}</ul>
        <p>失敗した商品は、内容を確認してから再度選択してください。</p>
        <div class="st-actions">${btn('閉じる', closeDialog)}</div>`;
    });
  }

  function undoEntries(entries) {
    if (!entries || !entries.length) return;
    if (entries.length === 1) {
      const e = entries[0];
      perform(async () => {
        await service.correct(e.id, e.revision, e.key);
        notice = { message: '取り消しました。取り消しの履歴を保存しました。' };
      }, e.id);
      return;
    }
    openDialog(() => `<h3>まとめ連絡の取り消し</h3>
      <p>次の商品の連絡記録を取り消します。</p>
      <ul>${entries.map((e) => {
        const t = taskById(e.id);
        return `<li>${esc(t ? text(t, 'st_manage_no') : e.id)}</li>`;
      }).join('')}</ul>
      <div class="st-actions">
      ${btn('この内容で取り消す', () => perform(async () => {
        const errors = [];
        let count = 0;
        for (const e of entries) {
          try { await service.correct(e.id, e.revision, e.key); count++; }
          catch (err) { errors.push(`${e.id}: ${msg(err)}`); }
        }
        notice = { error: errors.length > 0, message: `${count}点を取り消しました。` + (errors.length ? ' 取り消せなかった商品：' + errors.join('／') : '') };
        dialogOpen = false;
        dialogRender = null;
      }), 'is-danger')}
      ${btn('キャンセル', closeDialog)}
      </div>`);
  }

  function openNote(id) {
    let value = '';
    openDialog(() => `<h3>備考を追加</h3>
      <textarea class="st-input" maxlength="2000" aria-label="備考" data-st-input="${on((el) => { value = el.value; })}">${esc(value)}</textarea>
      <div class="st-actions">
      ${btn('備考を保存', () => perform(async () => {
        await service.addNote(id, value);
        dialogOpen = false; dialogRender = null;
        notice = { message: '備考を保存しました。' };
      }), 'is-primary')}
      ${btn('キャンセル', closeDialog)}</div>`);
  }

  function canCorrect(t, h) {
    if (!t || !h || text(t, 'st_pending_operation')) return false;
    if (text(t, 'st_last_operation') !== text(h, 'st_history_key')) return false;
    if (!['連絡', '初期移行確認', '保留', '期限変更', '訂正'].includes(text(h, 'st_action'))) return false;
    if (E.isEstimateType(text(t, 'st_task_type')) && text(h, 'st_action') === '初期移行確認') return false;
    return isAdmin() || service.userCode(h, 'st_operator') === String(data.ctx.user.code || '');
  }

  function historyHtml(h, inDialog) {
    const t = data.tasks.find((x) => text(x, 'st_task_key') === text(h, 'st_task_key'));
    const snap = E.parseJson(E.val(h, 'st_snapshot'), {});
    let actions = '';
    if (canCorrect(t, h)) {
      const id = idOf(t), rev = revOf(t), key = text(h, 'st_history_key');
      actions += btn('取り消す', () => perform(async () => {
        await service.correct(id, rev, key);
        dialogOpen = false; dialogRender = null;
        notice = { message: '取り消しました。取り消しの履歴を保存しました。' };
      }, inDialog ? '' : id));
      if (['連絡', '訂正'].includes(text(h, 'st_action'))) {
        actions += `<span class="st-muted">訂正：</span>` + Object.keys(E.RESULTS).map((k) =>
          btn(E.RESULTS[k].label, () => perform(async () => {
            const saved = await service.correct(id, rev, key, k);
            dialogOpen = false; dialogRender = null;
            successNotice([saved], '訂正：' + E.RESULTS[k].label);
          }, inDialog ? '' : id))
        ).join('');
      }
    }
    return `<div class="st-history">
      <div><strong>${esc(fmt(text(h, 'st_performed_at')))}</strong> ${esc(userName(h, 'st_operator') || '自動処理')}
      ${text(h, 'st_manage_no') ? ' ／ ' + esc(text(h, 'st_manage_no')) : ''}</div>
      <div>${esc(text(h, 'st_action'))}${text(h, 'st_result') ? '：' + esc(text(h, 'st_result')) : ''}
      ${text(h, 'st_action') === '連絡' ? `（${esc(text(h, 'st_attempt_no'))}回目）` : ''}</div>
      ${snap.details ? `<div class="st-muted">${esc(snap.details.map((d) => d.name || d.code).join('、'))}${snap.amount && snap.amount.complete ? ' ／ 税込 ' + esc(yen(snap.amount.inc)) : ''}</div>` : ''}
      ${text(h, 'st_note') ? `<div>備考：${esc(text(h, 'st_note'))}</div>` : ''}
      ${actions ? `<div class="st-actions">${actions}</div>` : ''}
    </div>`;
  }

  async function openHistory(t) {
    try {
      const rows = await service.history(text(t, 'st_task_key'));
      openDialog(() => `<h3>履歴・訂正 ${esc(text(t, 'st_manage_no'))}</h3>
        ${rows.length ? rows.map((h) => historyHtml(h, true)).join('') : '<p>履歴はありません。</p>'}
        <div class="st-actions">${btn('閉じる', closeDialog)}</div>`);
    } catch (e) {
      rowErrors.set(idOf(t), { message: '履歴を取得できませんでした。' + msg(e) });
      render();
    }
  }

  function contactButtons(t) {
    return ['phone', 'absent', 'voicemail', 'line'].map((k) =>
      btn(E.RESULTS[k].label, () => contact(t, k), k === 'phone' ? 'is-primary' : '')
    ).join('');
  }

  async function estimateAction(label, fn, undoable) {
    await perform(async () => {
      const saved = await fn();
      dialogOpen = false;
      dialogRender = null;
      notice = { message: label };
      if (undoable && saved) {
        notice.estimateUndo = { key: text(saved, 'st_estimate_key'), revision: revOf(saved) };
      }
    });
  }

  function estimateSummary(e, o) {
    const content = E.parseJson(E.val(e, 'st_snapshot'), null);
    const confirmed = ['確定', '承認', '辞退'].includes(text(e, 'st_status')) && content;
    const rows = confirmed ? content.rows : (E.estimateContent(o) || { rows: [] }).rows;
    const amount = confirmed
      ? `税込 ${yen(text(e, 'st_amount_inc'))}（税抜 ${yen(text(e, 'st_amount_ex'))}）`
      : (o && E.priceInputComplete(o) ? `税込 ${yen(E.amountOf(o).inc)}（価格入力完了・未確定）` : '価格入力未完了');
    return `<div class="st-estimate">
      <strong>${text(e, 'st_kind') === '価格確認' ? '価格確認' : '見積り第' + esc(text(e, 'st_version')) + '版'}</strong>
      ／ ${esc(text(e, 'st_status'))} ／ ${esc(amount)}
      <div class="st-muted">${rows.map((r) => esc(`${r.name || r.code} ×${r.qty || '?'}：${r.unitPrice === '' ? '単価空欄' : yen(r.unitPrice)}${r.unconfirmed ? '（価格未定）' : ''}`)).join('、')}</div>
      <div class="st-muted">検出理由：${esc(E.parseJson(E.val(e, 'st_detection'), []).join('、'))}</div>
      ${text(e, 'st_initial_result') ? `<div class="st-muted">初期移行の確認結果：${esc(text(e, 'st_initial_result'))}</div>` : ''}
      ${text(e, 'st_kind') === '価格確認' ? '<div class="st-muted">価格の確認だけを行います。お客様への見積りが必要な場合は「見積りが必要」を押してください。</div>' : ''}
    </div>`;
  }

  function openAnswer(e, o, answer) {
    const key = text(e, 'st_estimate_key'), rev = revOf(e);
    let note = '';
    openDialog(() => `<h3>見積りの${esc(answer)}</h3>
      <p>${esc(text(o, 'manage_no'))} ／ ${esc((data.customers.get(text(e, 'st_personal_customer_id')) && text(data.customers.get(text(e, 'st_personal_customer_id')), 'customer_name')) || text(o, 'client_name'))}</p>
      ${estimateSummary(e, o)}
      <label class="st-field"><span>備考（任意）</span><textarea class="st-input" maxlength="2000" data-st-input="${on((el) => { note = el.value; })}">${esc(note)}</textarea></label>
      <div class="st-actions">
        ${btn(`${answer}を登録`, () => estimateAction(`見積りの${answer}を登録しました。`, () => service.answerEstimate(key, rev, answer, note), true), answer === '承認' ? 'is-primary' : 'is-danger')}
        ${btn('キャンセル', closeDialog)}
      </div>`);
  }

  async function openPrice(e) {
    try {
      const displayedOrder = data && data.orderMap.get(text(e, 'st_order_id'));
      const p = await service.previewPrice(text(e, 'st_estimate_key'), displayedOrder ? { order: displayedOrder } : undefined);
      const input = {};
      openDialog(() => `<h3>不足単価の入力 ${esc(text(p.order, 'manage_no'))}</h3>
        ${p.reasons.length ? `<div class="st-error">この商品の価格はApp87から更新できません。${esc(p.reasons.join('／'))}</div>` : ''}
        ${p.rows.length ? p.rows.map((r) => `<label class="st-field"><span>${esc(r.name)} ×${esc(r.qty)}　税抜単価（円）</span>
          <input class="st-input" type="text" inputmode="numeric" name="price-${esc(r.id)}" data-price-row="${esc(r.id)}" value="${esc(input[r.id] || '')}" ${p.reasons.length ? 'disabled' : ''} data-st-input="${on((el) => { input[r.id] = el.value; })}"></label>`).join('') : '<p>単価が空欄の加工行はありません。</p>'}
        <div class="st-actions">
          ${btn('価格を登録', () => perform(async (apply) => {
            const saved = await service.updatePrices(text(p.estimate, 'st_estimate_key'), revOf(p.estimate), revOf(p.order), input, { order: p.order });
            dialogOpen = false; dialogRender = null;
            if (saved && saved.viewChange) apply(saved.viewChange);
            notice = saved && saved.priceWarning
              ? { error: true, message: saved.priceWarning }
              : { message: '価格を登録しました。' };
          }, null, { orderId: idOf(p.order) }), 'is-primary', p.reasons.length > 0 || !p.rows.length)}
          ${btn('キャンセル', closeDialog)}
        </div>`);
    } catch (ex) {
      notice = { error: true, message: msg(ex) };
      render();
    }
  }

  async function openEstimateHistory(e) {
    try {
      const rows = await service.history(text(e, 'st_estimate_key'));
      const last = rows[0];
      const canUndo = last && ['顧客回答', '見積り確定', '見積り不要', '返却確認', '初期移行確認'].includes(text(last, 'st_action'))
        && (isAdmin() || service.userCode(last, 'st_operator') === String(data.ctx.user.code || ''));
      openDialog(() => `<h3>見積りの履歴 ${esc(text(e, 'st_manage_no'))}</h3>
        ${rows.map((h) => historyHtml(h, true)).join('') || '<p>履歴はありません。</p>'}
        <div class="st-actions">
        ${canUndo ? btn('最新の見積り操作を取り消す', () => estimateAction('見積りの操作を取り消しました。', () => service.undoEstimate(text(e, 'st_estimate_key'), revOf(e)), false)) : ''}
        ${btn('閉じる', closeDialog)}</div>`);
    } catch (ex) {
      notice = { error: true, message: msg(ex) };
      render();
    }
  }

  async function openInitialEstimate(e) {
    try {
      const info = await service.initialEstimateInfo(text(e, 'st_estimate_key'));
      const current = info.estimate, o = info.order;
      const priceOnly = text(current, 'st_kind') === '価格確認';
      const complete = E.priceInputComplete(o);
      const readOnly = text(current, 'st_origin') !== '初期移行・要確認';
      let note = '';
      const choose = (decision, label, cls, disabled) => btn(label, () => estimateAction(
        '初期移行の確認結果を登録しました：' + label,
        () => service.decideInitialEstimate(text(current, 'st_estimate_key'), revOf(current), revOf(o), decision, note),
        true
      ), cls || '', !!disabled);
      const show = (v) => esc(v || 'なし');
      openDialog(() => `<h3>初期移行：過去の対応状況 ${esc(text(o, 'manage_no'))}</h3>
        <p>${esc(text(o, 'client_name'))} ／ ${esc(itemName(o))}</p>
        ${estimateSummary(current, o)}
        <div class="st-past">
          <h4>受注の現在の記録</h4>
          <dl>
            <dt>受注日</dt><dd>${show(text(o, 'order_date'))}</dd>
            <dt>作業・工程</dt><dd>${show(text(o, 'work_status'))} ／ ${show(text(o, 'process_status'))}</dd>
            <dt>保管場所・納品</dt><dd>${show(text(o, 'location_status'))} ／ ${show(text(o, 'delivery_status'))}</dd>
            <dt>納品番号・請求番号</dt><dd>${show(text(o, 'delivery_no'))} ／ ${show(text(o, 'invoice_no'))}</dd>
            <dt>入金状況</dt><dd>${esc(text(o, 'store_payment_status') || '未確認')}</dd>
            <dt>備考</dt><dd class="st-prewrap">${show(text(o, 'remark'))}</dd>
          </dl>
          <a href="/k/${A.order}/show#record=${encodeURIComponent(idOf(o))}" target="_blank" rel="noopener noreferrer">App16の受注を開く</a>
        </div>
        ${info.errors.length ? `<div class="st-error" role="alert">${info.errors.map(esc).join('<br>')}<br>取得できなかった情報があります。App16などで確認してください。</div>` : ''}
        <h4>関連伝票・入金</h4>
        ${info.documents.length ? info.documents.map((d) => `<div class="st-history">
          ${d.id ? `<a href="/k/${esc(d.app)}/show#record=${encodeURIComponent(d.id)}" target="_blank" rel="noopener noreferrer">${esc(d.label)} ${esc(d.number)}</a>` : esc(d.label)}
          ${d.date ? ' ／ ' + esc(d.date) : ''} ${d.status ? ' ／ ' + esc(d.status) : ''}${d.cancelled ? '（取消済み）' : ''}
          ${d.note ? `<div class="st-prewrap">${esc(d.note)}</div>` : ''}</div>`).join('')
          : `<p class="st-muted">${info.errors.length ? '表示できる関連伝票はありません。' : '関連伝票はありません。'}</p>`}
        <h4>この商品の対応履歴</h4>
        ${info.history.length ? info.history.map((h) => `<div class="st-history">
          <div><strong>${esc(fmt(text(h, 'st_performed_at')))}</strong> ${esc(userName(h, 'st_operator') || '自動処理')}</div>
          <div>${esc(text(h, 'st_action'))}${text(h, 'st_result') ? '：' + esc(text(h, 'st_result')) : ''}</div>
          ${text(h, 'st_note') ? `<div class="st-prewrap">備考：${esc(text(h, 'st_note'))}</div>` : ''}</div>`).join('')
          : '<p class="st-muted">対応履歴はありません。</p>'}
        ${info.tasks.some((t) => Number(text(t, 'st_attempt_count')) > 0 || text(t, 'st_last_result'))
          ? `<h4>連絡の記録</h4>${info.tasks.filter((t) => Number(text(t, 'st_attempt_count')) > 0 || text(t, 'st_last_result')).map((t) =>
            `<div class="st-history">${esc(text(t, 'st_task_type'))} ／ 連絡 ${esc(text(t, 'st_attempt_count') || '0')}回 ／ ${esc(text(t, 'st_last_result'))} ${esc(fmt(text(t, 'st_last_attempt_at')))}</div>`).join('')}` : ''}
        ${C.READ_ORDER_COMMENTS ? `<h4>受注のコメント（最新10件）</h4>${info.comments.length ? info.comments.map((c) =>
          `<div class="st-history"><div><strong>${esc(fmt(c.at))}</strong> ${esc(c.user)}</div><div class="st-prewrap">${esc(c.text)}</div></div>`).join('')
          : '<p class="st-muted">表示できるコメントはありません。</p>'}` : ''}
        ${readOnly ? '' : `<h4>確認結果を登録</h4>
        <p class="st-muted">導入前の対応を登録しても、新しい連絡回数には加算されません。</p>
        ${!priceOnly && !complete ? '<p class="st-warning">単価が揃っていないため、「導入前に見積り連絡済み」と「導入前に承認済み」は登録できません。</p>' : ''}
        <label class="st-field"><span>備考（任意）</span><textarea class="st-input" maxlength="2000" name="initial-estimate-note" data-st-input="${on((el) => { note = el.value; })}">${esc(note)}</textarea></label>
        <div class="st-actions">
          ${priceOnly
            ? choose('needed', '価格確認が必要', 'is-primary') + choose('estimate', '見積りが必要')
            : choose('needed', '見積り作成が必要', 'is-primary')
              + choose('contacted', '導入前に見積り連絡済み', '', !complete)
              + choose('approved', '導入前に承認済み', '', !complete)
              + choose('declined', '導入前に辞退・返却確認が必要')
              + choose('declinedDone', '導入前に辞退・返却対応済み')}
          ${choose('unnecessary', '対応不要')}
        </div>`}
        <div class="st-actions">${btn('閉じる', closeDialog)}</div>`);
    } catch (ex) {
      notice = { error: true, message: '過去の対応状況を取得できませんでした。' + msg(ex) };
      render();
    }
  }

  function openReviewedEstimate(e) {
    return openInitialEstimate(e);
  }

  async function openPriceRecovery(e) {
    try {
      const key = text(e, 'st_estimate_key');
      const p = await service.previewPriceRecovery(key);
      let note = '';
      const o = p.order;
      openDialog(() => `<h3>価格更新の管理者確認 ${esc(text(p.estimate, 'st_manage_no'))}</h3>
        <p>入力しようとした単価：${esc(p.changes.map((c) => `${c.name}：${yen(c.price)}`).join('、'))}</p>
        <h4>App16の最新の内容</h4>
        ${o ? `<div class="st-past">
          ${E.details(o).map((d) => `<div>${esc(d.name || d.code)} ×${esc(d.qty)}：${esc(d.unitPrice === '' ? '単価空欄' : yen(d.unitPrice))}${d.unconfirmed ? '（価格未定）' : ''}</div>`).join('')}
          <div>入金状況：${esc(text(o, 'store_payment_status') || '未確認')}</div>
          <div>納品番号：${esc(text(o, 'delivery_no') || 'なし')} ／ 請求番号：${esc(text(o, 'invoice_no') || 'なし')}</div>
          <a href="/k/${A.order}/show#record=${encodeURIComponent(idOf(o))}" target="_blank" rel="noopener noreferrer">App16の受注を開く</a>
        </div>` : '<p class="st-error">対象の受注を取得できませんでした。</p>'}
        ${p.safe
          ? `<div class="st-info">${p.state === 'applied' ? '入力した単価は保存済みです。' : '単価はまだ保存されていません。'}関連伝票・入金に問題はありません。再確認して復旧できます。</div>`
          : `<div class="st-error">自動では復旧できません。<ul>${p.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>`}
        <div class="st-actions">
          ${btn('再確認して復旧', () => estimateAction('価格更新を復旧しました。', () => service.recoverEstimate(key, true), false), 'is-primary', !p.safe)}
          ${btn('最新の内容を再取得', () => openPriceRecovery(p.estimate))}
        </div>
        <h4>受注を変更せずに終了する</h4>
        <p>App16の現在の価格を残し、この保存未完了だけを終了します。見積りは自動確定しません。</p>
        <label class="st-field"><span>確認した内容（必須）</span><textarea class="st-input" maxlength="2000" name="price-recovery-note" data-st-input="${on((el) => { note = el.value; })}">${esc(note)}</textarea></label>
        <div class="st-actions">
          ${btn('確認済みとして終了', () => {
            if (!note.trim()) { dialogError = '確認した内容を入力してください。'; renderDialog(); return; }
            estimateAction('受注を変更せず、保存未完了を終了しました。', () => service.cancelPriceUpdate(
              key, revOf(p.estimate), o ? revOf(o) : '', note), false);
          }, 'is-danger')}
          ${btn('閉じる', closeDialog)}
        </div>`);
    } catch (ex) {
      if (dialogOpen) { dialogError = msg(ex); renderDialog(); }
      else { notice = { error: true, message: msg(ex) }; render(); }
    }
  }

  function estimateActions(t) {
    const e = estimateOf(t);
    const o = data.orderMap.get(text(t, 'st_order_id'));
    if (!e || !o || customerChanged(t)) return '<span class="st-warning">最新の内容を確認してください。</span>';
    if (text(e, 'st_pending_operation')) return '<span class="st-error">見積りは保存未完了です。</span>';
    const key = text(e, 'st_estimate_key'), rev = revOf(e);
    const type = text(t, 'st_task_type');
    const price = C.FEATURES.priceUpdate && E.details(o).some((d) => d.unitPrice === '')
      ? btn('価格を入力', () => openPrice(e)) : '';
    if (type === T.priceCheck) {
      return price + btn('見積りが必要', () => estimateAction('見積り対象にしました。', () => service.addEstimate(idOf(o), revOf(o)), false), 'is-primary')
        + btn('価格確認不要', () => estimateAction('価格確認を終了しました。', () => service.dismissEstimate(key, rev), true));
    }
    if (type === T.estimateCreate) {
      return price + btn('この金額で見積り確定', () => estimateAction('見積りを確定しました。', () => service.confirmEstimate(key, rev, revOf(o)), true),
        'is-primary', !E.priceInputComplete(o));
    }
    if (type === T.estimateContact || type === T.estimateAnswer) {
      let h = '';
      if (eligible(t)) {
        h += btn('承認', () => openAnswer(e, o, '承認'), 'is-primary')
          + btn('辞退', () => openAnswer(e, o, '辞退'))
          + contactButtons(t);
      }
      return h;
    }
    if (type === T.returnCheck) {
      return ['返却が必要', '返却不要'].map((r) => btn(r, () => estimateAction('返却確認を登録しました。', () => service.resolveReturn(key, rev, r), true))).join('');
    }
    return '';
  }

  function openManualEstimate() {
    let query = filters.query || '';
    let results = null;
    let searched = false;
    const search = async () => {
      try {
        results = await service.searchOrders(query);
        searched = true;
        dialogError = '';
      } catch (e) { dialogError = msg(e); }
      renderDialog();
    };
    openDialog(() => `<h3>見積りを手動で追加</h3>
      <p>自動検出されなかった商品を、管理番号またはお客様名で検索してください。</p>
      <div class="st-actions">
        <input class="st-input" type="search" name="manual-estimate-search" aria-label="見積りを追加する商品" value="${esc(query)}" data-st-input="${on((el) => { query = el.value; })}">
        ${btn('検索', search, 'is-primary')}
      </div>
      ${searched && results && !results.length ? '<p>該当する商品はありません。</p>' : ''}
      ${(results || []).map((r) => {
        const o = r.order;
        const active = r.estimate && ['作成中', '確定'].includes(text(r.estimate, 'st_status'));
        return `<div class="st-history"><strong>${esc(text(o, 'manage_no'))}</strong> ${esc(text(o, 'client_name'))} ${esc(itemName(o))}
          <div class="st-actions">${r.estimate && text(r.estimate, 'st_origin') === '初期移行・要確認' && ['作成中', '価格確認中'].includes(text(r.estimate, 'st_status'))
            ? '<span class="st-muted">初期移行・要確認で過去の対応を確認してください</span>' :
            active ? '<span class="st-muted">見積り登録済み</span>' :
            btn('見積り対象にする', () => estimateAction('見積りを追加しました。', () => service.addEstimate(idOf(o), revOf(o)), false), 'is-primary')}</div></div>`;
      }).join('')}
      <div class="st-actions">${btn('閉じる', closeDialog)}</div>`);
  }

  function taskHtml(t) {
    const id = idOf(t);
    const o = data.orderMap.get(text(t, 'st_order_id'));
    const w = taskWarnings(t);
    const today = day();
    const err = rowErrors.get(id);
    const initial = text(t, 'st_origin') === '初期移行・要確認';
    let actions = '';
    if (text(t, 'st_pending_operation')) {
      actions = `<span class="st-error">保存未完了です。</span>${btn('再試行', () => recover(id), 'is-primary')}`;
    } else if (E.isActive(t) && customerChanged(t)) {
      actions = '<span class="st-warning">対象商品の顧客情報が変わりました。</span>';
    } else if (E.isActive(t)) {
      if (initial && E.isEstimateType(text(t, 'st_task_type'))) {
        const e = estimateOf(t);
        actions = e
          ? (text(e, 'st_pending_operation')
            ? '<span class="st-error">見積りは保存未完了です。</span>'
            : btn('過去の対応を確認', () => openInitialEstimate(e), 'is-primary'))
          : '<span class="st-warning">最新の内容を確認してください。</span>';
      } else if (initial) {
        const can = o && E.isReady(o);
        actions = btn('連絡済みだった', () => perform(async () => {
          const saved = await service.decideInitial(id, revOf(t), 'contacted');
          successNotice([saved], '導入前に連絡済み');
        }, id), '', !can)
        + btn('連絡が必要', () => perform(async () => {
          const saved = await service.decideInitial(id, revOf(t), 'needed');
          successNotice([saved], '連絡が必要');
        }, id), 'is-primary', !can);
      } else if (E.isEstimateType(text(t, 'st_task_type'))) {
        actions = estimateActions(t);
      } else if (eligible(t)) actions = contactButtons(t);
    }

    const schedule = (date, hold) => perform(async () => {
      const saved = await service.reschedule(id, revOf(t), date, hold);
      expanded.delete(id);
      successNotice([saved], hold ? '保留' : '日付変更');
    }, id);

    let more = '';
    if (expanded.has(id)) {
      let customDate = E.addDays(today, 1);
      more = `<div class="st-more">
        ${eligible(t) ? `${(!E.isEstimateType(text(t, 'st_task_type')) || [T.estimateContact, T.estimateAnswer].includes(text(t, 'st_task_type'))) ? `<div class="st-actions">${btn('お客様から連絡', () => { expanded.delete(id); contact(t, 'inbound'); })}</div>` : ''}
          <div class="st-actions"><span>日付変更：</span>${[['明日', 1], ['3日後', 3], ['1週間後', 7]].map(([l, n]) => btn(l, () => schedule(E.addDays(today, n), false))).join('')}</div>
          <div class="st-actions"><span>保留：</span>${[['明日まで', 1], ['3日後まで', 3], ['1週間後まで', 7]].map(([l, n]) => btn(l, () => schedule(E.addDays(today, n), true))).join('')}</div>
          <div class="st-actions"><input type="date" class="st-input" aria-label="対応予定日" min="${today}" value="${customDate}" data-st-input="${on((el) => { customDate = el.value; })}">
          ${btn('指定日に変更', () => schedule(customDate, false))}${btn('指定日まで保留', () => schedule(customDate, true))}</div>` : ''}
        <div class="st-actions">${btn('備考を追加', () => openNote(id))}${btn('履歴・訂正', () => openHistory(t))}
        ${estimateOf(t) ? btn('見積りの履歴', () => openEstimateHistory(estimateOf(t))) : ''}
        ${estimateOf(t) && !initial && E.isActive(t) && ['作成中', '確定'].includes(text(estimateOf(t), 'st_status')) && !customerChanged(t)
          ? btn('見積り不要', () => { const e = estimateOf(t); expanded.delete(id); estimateAction('見積り不要として終了しました。', () => service.dismissEstimate(text(e, 'st_estimate_key'), revOf(e)), true); }) : ''}
        </div>
      </div>`;
    }

    return `<article class="st-task${focusTask === id ? ' is-focus' : ''}" data-task-id="${esc(id)}">
      <div class="st-task-title">
        <a href="/k/${A.order}/show#record=${encodeURIComponent(text(t, 'st_order_id'))}" target="_blank" rel="noopener noreferrer">${esc(text(t, 'st_manage_no') || '受注 ' + text(t, 'st_order_id'))}</a>
        <strong>${esc(itemName(o))}</strong> ${amountHtml(o)}
        <span class="st-badge ${text(t, 'st_task_type') === T.correction ? 'is-correction' : ''}">${esc(text(t, 'st_task_type'))}</span>
        <span class="st-badge">${esc(text(t, 'st_status'))}</span>
        ${E.isOverdue(t, today) && !initial ? '<span class="st-badge is-overdue">期限超過</span>' : ''}
      </div>
      <div class="st-meta">
        <span>${text(t, 'st_status') === S.retry ? '再連絡日' : '対応期限'}：${esc(text(t, 'st_due_date') || 'なし')}</span>
        ${text(t, 'st_initial_due') !== text(t, 'st_due_date') ? `<span>初回期限：${esc(text(t, 'st_initial_due'))}</span>` : ''}
        <span>連絡 ${esc(text(t, 'st_attempt_count') || '0')}回</span>
        ${text(t, 'st_last_result') ? `<span>前回：${esc(text(t, 'st_last_result'))} ${esc(fmt(text(t, 'st_last_attempt_at')))}</span>` : ''}
        <span>担当：${esc(userName(t, 'st_assignee') || '未設定')}</span>
      </div>
      ${estimateOf(t) ? estimateSummary(estimateOf(t), o) : ''}
      ${initial && estimateOf(t) && o ? `<div class="st-past">
        <div>受注日：${esc(text(o, 'order_date') || 'なし')} ／ 作業：${esc(text(o, 'work_status') || 'なし')} ／ 工程：${esc(text(o, 'process_status') || 'なし')}</div>
        <div>納品：${esc(text(o, 'delivery_status') || 'なし')}${text(o, 'delivery_no') ? '（' + esc(text(o, 'delivery_no')) + '）' : ''}
          ／ 請求番号：${esc(text(o, 'invoice_no') || 'なし')} ／ 入金状況：${esc(text(o, 'store_payment_status') || '未確認')}</div>
      </div>` : ''}
      ${text(t, 'st_hold_reason') ? `<div class="st-muted">保留理由：${esc(text(t, 'st_hold_reason'))}</div>` : ''}
      ${E.isClosed(t) ? `<div class="st-muted">終了理由：${esc(text(t, 'st_close_reason'))}</div>` : ''}
      ${w.length ? `<div class="st-warning">要確認：${esc(w.join('／'))}</div>` : ''}
      <div class="st-actions">${actions}${btn(expanded.has(id) ? '閉じる' : 'その他', () => {
        if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
        render();
      })}</div>
      ${err ? `<div class="st-error" role="alert">${esc(err.message)} ${err.retry ? btn('再試行', err.retry) : ''}${btn('表示を消す', () => { rowErrors.delete(id); render(); })}</div>` : ''}
      ${more}
    </article>`;
  }

  function matches(t) {
    const f = filters;
    const o = data.orderMap.get(text(t, 'st_order_id'));
    if (f.query) {
      const hay = [customerName(t), text(t, 'st_manage_no'), text(t, 'st_personal_customer_id'), itemName(o), ...E.phones(customerOf(t))].join(' ').toLowerCase();
      if (!hay.includes(f.query.toLowerCase())) return false;
    }
    if (f.type && text(t, 'st_task_type') !== f.type) return false;
    if (f.assignee === '__none__' && service.userCode(t, 'st_assignee')) return false;
    if (f.assignee && f.assignee !== '__none__' && service.userCode(t, 'st_assignee') !== f.assignee) return false;
    const due = text(t, 'st_due_date');
    if (f.from && due < f.from) return false;
    if (f.to && due > f.to) return false;
    if (f.due === 'overdue' && !E.isOverdue(t, day())) return false;
    if (f.due === 'today' && due !== day()) return false;
    if (f.due === 'future' && due <= day()) return false;
    return true;
  }

  function categories() {
    const today = day();
    // 顧客変更後、同期前であっても旧顧客のタスクを連絡対象に表示しない。
    const active = data.tasks.filter((t) => E.isActive(t) && (!customerChanged(t) || text(t, 'st_pending_operation')));
    const normal = active.filter((t) => text(t, 'st_origin') !== '初期移行・要確認');
    const warningOrders = data.orders.filter((o) => !E.terminalReason(o) && E.warnings(
      o, data.customers.get(text(o, 'personal_customer_id')), data.customerError ? 'denied' : ''
    ).some((w) => w.startsWith('状態不一致')));
    return {
      today: active.filter((t) => E.isTodayTask(t, today)),
      overdue: normal.filter((t) => E.isOverdue(t, today)),
      ready: normal.filter((t) => text(t, 'st_task_type') === T.ready),
      estimate: normal.filter((t) => [T.estimateCreate, T.estimateContact, T.returnCheck].includes(text(t, 'st_task_type'))),
      price: normal.filter((t) => text(t, 'st_task_type') === T.priceCheck),
      answer: normal.filter((t) => text(t, 'st_task_type') === T.estimateAnswer),
      retry: normal.filter((t) => text(t, 'st_status') === S.retry && text(t, 'st_due_date') <= today),
      all: active,
      initial: active.filter((t) => text(t, 'st_origin') === '初期移行・要確認'),
      warning: active.filter((t) => taskWarnings(t).length > 0),
      closed: data.tasks.filter(E.isClosed),
      inconsistent: warningOrders
    };
  }

  function groupHtml(g) {
    const first = g.tasks[0];
    const c = g.pcm ? data.customers.get(g.pcm) : null;
    const ph = E.phones(c);
    let bulk = '';
    if (g.pcm) {
      for (const type of [T.ready, T.correction, T.estimateContact]) {
        if (!g.tasks.some((t) => text(t, 'st_task_type') === type)) continue;
        const all = data.tasks.filter((t) => text(t, 'st_personal_customer_id') === g.pcm && text(t, 'st_task_type') === type && eligible(t));
        if (all.length > 1) {
          bulk += `<div class="st-bulk"><span>まとめ連絡（${esc(type)} ${all.length}点）</span>
            ${['phone', 'absent', 'voicemail', 'line'].map((k) => btn(E.RESULTS[k].label, () => openBulk(g.pcm, type, k))).join('')}</div>`;
        }
      }
    }
    let others = '';
    if (g.pcm && tab !== 'closed') {
      const notReady = data.orders.filter((o) => text(o, 'personal_customer_id') === g.pcm && !E.terminalReason(o) && !E.isReady(o));
      if (notReady.length) {
        const labels = notReady.map((o) => esc(text(o, 'manage_no') + ' ' + (text(o, 'kimono_type') || '') + '（' + text(o, 'process_status') + '・' + text(o, 'location_status') + '）'));
        if (labels.length > 10) {
          others = `<div class="st-muted st-others">出来上がり連絡の対象外（${labels.length}点）：${labels.slice(0, 5).join('、')}
            <details data-st-others="${esc(g.key)}"><summary>残りの${labels.length - 5}点を表示・非表示</summary>${labels.slice(5).join('、')}</details></div>`;
        } else {
          others = `<div class="st-muted st-others">出来上がり連絡の対象外：${labels.join('、')}</div>`;
        }
      }
    }
    return `<section class="st-group" data-customer="${esc(g.key)}">
      <div class="st-group-head"><h3>${esc(customerName(first))}</h3>
      ${ph.map((p) => `<a href="tel:${esc(p.replace(/[^0-9+]/g, ''))}">${esc(p)}</a>`).join('')}
      ${c && text(c, 'line_permission') === '不同意' ? '<span class="st-warning">LINE不同意</span>' : ''}
      <span class="st-muted">${g.tasks.length}件</span></div>
      ${bulk}${g.tasks.map(taskHtml).join('')}${others}
    </section>`;
  }

  async function openInitial() {
    try {
      const p = await service.previewInitial();
      openDialog(() => `<h3>初期移行の事前確認</h3>
        <p>A550の受注 ${p.total}件のうち、現在引き渡し可能な商品は ${p.ready}件です。</p>
        <ul><li>新規に「初期移行・要確認」として登録：出来上がり連絡 ${p.create}件</li>
        ${C.FEATURES.estimates ? `<li>見積り（初期移行・要確認）：${p.estimates || 0}件</li>
        <li>価格確認（初期移行・要確認）：${p.priceChecks || 0}件</li>` : ''}
        <li>納品済（対象外）：${p.delivered}件</li><li>取消（対象外）：${p.cancelled}件</li></ul>
        <p>受注データは変更しません。お客様への連絡も送信しません。</p>
        <div class="st-actions">
        ${btn('初期移行を実行', () => perform(async () => {
          const r = await service.executeInitial(p.orderIds, p.estimateOrderIds || []);
          syncReport = r;
          if (r.errors.length || r.pending) throw new Error(`初期移行が完了していません。エラー${r.errors.length}件、保存未完了${r.pending}件。保存未完了のタスクを再試行してから、もう一度事前確認してください。`);
          dialogOpen = false; dialogRender = null;
          tab = 'initial';
          notice = { message: `初期移行が完了しました。${r.created}件を登録しました。` };
        }), 'is-primary')}
        ${btn('キャンセル', closeDialog)}</div>`);
    } catch (e) {
      notice = { error: true, message: msg(e) };
      render();
    }
  }

  function openSettings() {
    const s = JSON.parse(JSON.stringify(data.ctx.settings));
    const baseSettings = JSON.parse(JSON.stringify(data.ctx.settings));
    const revision = revOf(data.ctx.rec);
    let holidays = s.holidays.join('\n');
    let admins = s.admins.join('\n');
    let staff = s.staff.join('\n');
    const lines = (v) => v.split(/[\n,、]+/).map((x) => x.trim()).filter(Boolean);
    const input = (label, key, min) => `<label class="st-field"><span>${esc(label)}</span><input class="st-input" type="number" min="${min}" max="365" step="1" name="${key}" value="${esc(s[key])}" data-st-input="${on((el) => { s[key] = el.value; })}"></label>`;
    openDialog(() => `<h3>店舗対応設定</h3>
      <label class="st-check"><input type="checkbox" name="enabled" ${s.enabled ? 'checked' : ''} data-st-change="${on((el) => { s.enabled = el.checked; })}">お客様対応機能を使用する</label>
      <label class="st-field"><span>日付の計算方法</span><select class="st-input" name="dateMode" data-st-change="${on((el) => { s.dateMode = el.value; })}">
        <option value="calendar" ${s.dateMode === 'calendar' ? 'selected' : ''}>暦日（休業日も数える）</option>
        <option value="business" ${s.dateMode === 'business' ? 'selected' : ''}>営業日（定休日・休業日を除く）</option>
      </select></label>
      <fieldset><legend>定休日</legend><div class="st-actions">${E.WEEKDAYS.map((w, i) => `<label><input type="checkbox" name="weekday" value="${i}" ${s.closedWeekdays.includes(i) ? 'checked' : ''} data-st-change="${on((el) => {
        s.closedWeekdays = el.checked ? [...new Set([...s.closedWeekdays, i])] : s.closedWeekdays.filter((d) => d !== i);
      })}"> ${w}</label>`).join('')}</div></fieldset>
      <label class="st-field"><span>臨時休業日・祝日（YYYY-MM-DD、1行に1日）</span><textarea class="st-input" name="holidays" data-st-input="${on((el) => { holidays = el.value; })}">${esc(holidays)}</textarea></label>
      ${input('出来上がり連絡の期限（日）', 'readyDueDays', 0)}
      ${input('1回目の不在・留守電後の再連絡（日）', 'firstRetryDays', 1)}
      ${input('2回目以降の不在・留守電後の再連絡（日）', 'repeatRetryDays', 1)}
      ${input('訂正連絡確認の期限（日）', 'correctionDueDays', 0)}
      ${C.FEATURES.estimates ? input('見積り作成・価格確認の期限（日）', 'estimateCreateDueDays', 0)
        + input('見積り連絡・返却確認の期限（日）', 'estimateContactDueDays', 0)
        + input('見積り回答待ちの再連絡（暦日）', 'estimateAnswerDays', 1) : ''}
      <label class="st-field"><span>管理者のログイン名（1行に1人）</span><textarea class="st-input" name="admins" data-st-input="${on((el) => { admins = el.value; })}">${esc(admins)}</textarea></label>
      <label class="st-field"><span>店舗スタッフのログイン名（1行に1人）</span><textarea class="st-input" name="staff" data-st-input="${on((el) => { staff = el.value; })}">${esc(staff)}</textarea></label>
      <p class="st-muted">変更した日数は、今後計算する期限に適用します。保存済みの期限は変更しません。</p>
      <div class="st-actions">${btn('設定を保存', () => perform(async () => {
        await service.saveSettings(Object.assign({}, s, { holidays: lines(holidays), admins: lines(admins), staff: lines(staff) }), revision, baseSettings);
        dialogOpen = false; dialogRender = null;
        notice = { message: '設定を保存しました。' };
      }), 'is-primary')}${btn('キャンセル', closeDialog)}</div>`);
  }

  function statusHtml() {
    let h = '';
    if (background) h += '<div class="st-muted st-syncing" role="status" data-st-syncing="1">自動同期中です。表示中のタスクはそのまま操作できます。</div>';
    if (loadError) h += `<div class="st-error" role="alert">お客様対応のデータを取得できませんでした。${esc(loadError)}${data ? ' 表示は前回取得した内容です。' : ''}</div>`;
    if (data && data.customerError) h += `<div class="st-error" role="alert">${esc(data.customerError)}</div>`;
    if (syncReport) {
      if (syncReport.errors.length) h += `<div class="st-error" role="alert">同期エラー ${syncReport.errors.length}件：${esc(syncReport.errors.map((e) => (e.orderId ? '受注' + e.orderId + ' ' : '') + e.message).join('／'))}</div>`;
      if (syncReport.warnings && syncReport.warnings.length) h += `<div class="st-warning">${esc(syncReport.warnings.join('／'))}</div>`;
    }
    if (data) {
      const pending = data.tasks.filter((t) => text(t, 'st_pending_operation'));
      if (pending.length) {
        h += `<div class="st-error" role="alert">保存未完了のタスクが${pending.length}件あります。
          ${pending.map((t) => btn(text(t, 'st_manage_no') + ' を再試行', () => recover(idOf(t)))).join('')}</div>`;
      }
      const pendingEstimates = (data.estimates || []).filter((e) => text(e, 'st_pending_operation'));
      if (pendingEstimates.length) {
        h += `<div class="st-error" role="alert">保存未完了の見積り・価格更新が${pendingEstimates.length}件あります。
          ${pendingEstimates.map((e) => {
            const key = text(e, 'st_estimate_key');
            const p = E.parseJson(E.val(e, 'st_pending_data'), {});
            const review = p && p.kind === 'price' && p.review && p.review.required;
            return `<div class="st-pending-item" data-pending-estimate="${esc(key)}">`
              + (review ? `<strong>${esc(text(e, 'st_manage_no'))}：管理者確認待ち</strong> ${esc((p.review.reasons || []).join('／'))} ` : '')
              + (!review ? btn(text(e, 'st_manage_no') + ' の見積りを再試行', () => estimateAction('保存未完了だった処理を完了しました。', () => service.recoverEstimate(key), false)) : '')
              + (isAdmin() && p && p.kind === 'price'
                ? btn(text(e, 'st_manage_no') + ' の価格更新を管理者が確認', () => openPriceRecovery(e))
                : '')
              + '</div>';
          }).join('')}</div>`;
      }
    }
    return h;
  }

  function headerHtml(title) {
    let last = data ? text(data.ctx.rec, 'st_last_sync_at') : '';
    if (syncReport && syncReport.at && !syncReport.errors.length && !syncReport.pending
      && (!last || new Date(syncReport.at) > new Date(last))) last = syncReport.at;
    return `<div class="st-head"><h2>${esc(title)}</h2>
      <span class="st-muted">最終正常同期：${last ? esc(fmt(last)) : '未実施'}</span>
      ${btn('更新', () => refresh({ force: true }))}
      ${isAdmin() ? btn('設定', openSettings) : ''}
      ${mode === 'portal' ? `<a class="st-link" href="/k/${A.calendar}/?storeTasks=1">対応予定カレンダー</a>` : ''}
    </div>`;
  }

  function typeOptions() {
    return [['', 'すべて'], ...[T.ready, T.correction, ...(C.FEATURES.estimates ? E.ESTIMATE_TYPES : [])].map((t) => [t, t])];
  }

  function selectHtml(label, key, options) {
    return `<label>${esc(label)}<select class="st-input" name="filter-${key}" data-st-change="${on((el) => { filters[key] = el.value; limit = 30; render(); })}">
      ${options.map(([v, l]) => `<option value="${esc(v)}" ${filters[key] === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  }

  function portalHtml() {
    let h = headerHtml('お客様対応') + statusHtml();
    if (!data) return h + (loadError ? '' : '<p>読み込み中です。</p>');
    if (!data.ctx.settings.enabled) return h + '<p>お客様対応機能は設定により停止しています。</p>';
    if (data.ctx.initialized !== '完了') {
      h += `<div class="st-info"><p>${data.ctx.initialized === '実施中' ? '初期移行が途中です。' : '初期移行がまだ実行されていません。'}管理者による初期移行の後、新しいタスクを自動生成します。</p>
        ${isAdmin() ? btn('初期移行の事前確認', openInitial, 'is-primary') : ''}</div>`;
      if (!data.tasks.length) return h;
    }
    const cats = categories();
    const tabs = [
      ['today', '今日の対応'], ['overdue', '期限超過'], ['ready', '出来上がり未連絡'],
      ...(C.FEATURES.estimates ? [['estimate', '見積り'], ['price', '価格確認'], ['answer', '見積り回答待ち']] : []),
      ['retry', '本日の再連絡'], ['all', '全未完了'], ['initial', '初期移行・要確認'],
      ['warning', '要確認'], ['closed', '終了'], ['history', '履歴']
    ];
    h += `<div class="st-tabs" role="tablist">${tabs.map(([k, l]) => btn(
      l + (cats[k] ? ' ' + cats[k].length : ''),
      async () => {
        tab = k; limit = 30; focusTask = '';
        if (k === 'history') {
          try { historyRows = await service.history(); }
          catch (e) { notice = { error: true, message: '履歴を取得できませんでした。' + msg(e) }; }
        }
        render();
      },
      'st-tab' + (tab === k ? ' is-active' : ''), false, `role="tab" aria-selected="${tab === k}" data-tab="${k}"`
    )).join('')}</div>`;
    h += `<div class="st-search"><input type="search" class="st-input" id="st-search" aria-label="顧客名・管理番号で検索" placeholder="顧客名・管理番号で検索" value="${esc(filters.query)}" data-st-input="${on((el) => {
      filters.query = el.value; limit = 30;
      if (tab === 'today' || tab !== 'history') {
        // 検索中も選択中の区分を維持する。
      }
      render();
    })}">
    ${C.FEATURES.estimates && data.ctx.initialized === '完了' ? btn('見積りを手動で追加', openManualEstimate) : ''}
    ${btn(filtersOpen ? '絞り込みを閉じる' : '絞り込み', () => { filtersOpen = !filtersOpen; render(); })}
    ${btn('条件を解除', () => { filters = { query: '', type: '', assignee: '', from: '', to: '', due: '' }; focusTask = ''; render(); })}
    </div>`;
    if (filtersOpen) {
      const people = [...new Set([...data.ctx.settings.admins, ...data.ctx.settings.staff])];
      h += `<div class="st-filters">
        ${selectHtml('種別', 'type', typeOptions())}
        ${selectHtml('担当', 'assignee', [['', 'すべて'], ['__none__', '未設定'], ...people.map((p) => [p, p])])}
        ${selectHtml('期限区分', 'due', [['', 'すべて'], ['overdue', '期限超過'], ['today', '本日期限'], ['future', '明日以降']])}
        <label>開始日<input type="date" class="st-input" value="${esc(filters.from)}" data-st-change="${on((el) => { filters.from = el.value; render(); })}"></label>
        <label>終了日<input type="date" class="st-input" value="${esc(filters.to)}" data-st-change="${on((el) => { filters.to = el.value; render(); })}"></label>
      </div>`;
    }
    h += `<p class="st-muted">件数はタスク単位です。区分は重複する場合があります。期限は${data.ctx.settings.dateMode === 'business' ? '営業日' : '暦日'}で計算します。</p>`;

    if (tab === 'history') {
      const q = filters.query.toLowerCase();
      const rows = historyRows.filter((r) => {
        const t = data.tasks.find((x) => text(x, 'st_task_key') === text(r, 'st_task_key'));
        if (t) return matches(t);
        return !q || [text(r, 'st_manage_no'), text(r, 'st_action'), text(r, 'st_result')].join(' ').toLowerCase().includes(q);
      });
      h += rows.length ? rows.slice(0, limit).map((r) => historyHtml(r, false)).join('') : '<p>該当する履歴はありません。</p>';
      if (rows.length > limit) h += btn('さらに表示', () => { limit += 30; render(); });
      return h;
    }

    let rows = (cats[tab] || []).filter(matches);
    if (focusTask) rows = data.tasks.filter((t) => idOf(t) === focusTask
      && (!E.isActive(t) || !customerChanged(t) || text(t, 'st_pending_operation')));
    if (focusTask) h += `<div class="st-info">選択したタスクを表示しています。 ${btn('全未完了を表示', () => { focusTask = ''; tab = 'all'; render(); })}</div>`;
    const groups = E.groupTasks(rows, day());
    h += `<p class="st-count">表示対象 ${rows.length}件 ／ ${groups.length}顧客グループ</p>`;
    if (!rows.length) h += loadError ? '' : '<p class="st-empty">該当するタスクはありません。</p>';
    h += groups.slice(0, limit).map(groupHtml).join('');
    if (groups.length > limit) h += btn('さらに表示', () => { limit += 30; render(); });

    if (tab === 'initial' && !focusTask && C.FEATURES.estimates) {
      const reviewed = (data.estimates || []).filter((e) => text(e, 'st_origin') === '初期移行・確認済み');
      if (reviewed.length) {
        h += `<section class="st-reviewed"><h3>初期移行で確認済みの見積り・価格確認 ${reviewed.length}件</h3>
          ${reviewed.slice(0, limit).map((e) => {
            const o = data.orderMap.get(text(e, 'st_order_id'));
            const same = o && text(o, 'personal_customer_id') === text(e, 'st_personal_customer_id');
            return `<div class="st-history"><strong>${esc(text(e, 'st_manage_no'))}</strong>
              ${same ? esc(text(o, 'client_name')) : ''} ／ ${esc(text(e, 'st_initial_result'))}
              ／ 現在：${esc(text(e, 'st_status'))}
              <div class="st-actions">${same ? btn('過去の対応を確認', () => openReviewedEstimate(e)) : ''}
              ${btn('見積りの履歴', () => openEstimateHistory(e))}</div></div>`;
          }).join('')}</section>`;
      }
    }

    if (tab === 'warning') {
      const linked = new Set(data.tasks.filter(E.isActive).map((t) => text(t, 'st_order_id')));
      const extra = cats.inconsistent.filter((o) => !linked.has(idOf(o)));
      if (extra.length) {
        h += `<h3>タスクのない状態不一致の受注</h3><ul>${extra.map((o) => `<li><a href="/k/${A.order}/show#record=${encodeURIComponent(idOf(o))}" target="_blank" rel="noopener noreferrer">${esc(text(o, 'manage_no'))}</a> ${esc(E.warnings(o, data.customers.get(text(o, 'personal_customer_id'))).filter((w) => w.startsWith('状態不一致')).join('／'))}</li>`).join('')}</ul>`;
      }
    }
    return h;
  }

  function calendarHtml() {
    let h = `<div class="st-switch" role="group" aria-label="カレンダーの表示切り替え">
      ${btn('納期カレンダー', () => switchCalendar('delivery'), calendarMode === 'delivery' ? 'is-active' : '', false, 'aria-pressed="' + (calendarMode === 'delivery') + '"')}
      ${btn('対応予定', () => switchCalendar('tasks'), calendarMode === 'tasks' ? 'is-active' : '', false, 'aria-pressed="' + (calendarMode === 'tasks') + '"')}
    </div>`;
    if (calendarMode !== 'tasks') return h;
    h += headerHtml('お客様対応予定') + statusHtml();
    if (!data) return h;
    if (!data.ctx.settings.enabled) return h + '<p>お客様対応機能は設定により停止しています。</p>';
    if (data.ctx.initialized !== '完了') h += `<div class="st-info">初期移行が完了していません。<a href="/k/${A.portal}/">店舗ポータルを開く</a></div>`;

    const today = day();
    if (!month) month = today.slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    const shift = (n) => {
      const d = new Date(Date.UTC(y, m - 1 + n, 1));
      month = d.toISOString().slice(0, 7);
      selectedDay = '';
      render();
    };
    const tasks = data.tasks.filter((t) => E.isActive(t) && !customerChanged(t) && text(t, 'st_origin') !== '初期移行・要確認'
      && (!calType || text(t, 'st_task_type') === calType));
    const overdue = tasks.filter((t) => E.isOverdue(t, today));
    h += `<div class="st-actions st-cal-nav">
      ${btn('＜ 前月', () => shift(-1))}<h3>${y}年${m}月</h3>${btn('翌月 ＞', () => shift(1))}
      ${btn('今日', () => { month = today.slice(0, 7); selectedDay = today; render(); })}
      <label>種別 <select class="st-input" data-st-change="${on((el) => { calType = el.value; render(); })}">
      ${typeOptions().map(([v, l]) => `<option value="${esc(v)}" ${calType === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      </div>
      <div class="st-legend"><span class="st-cal-item">出来上がり連絡</span><span class="st-cal-item is-retry">再連絡</span><span class="st-cal-item is-correction">訂正連絡確認</span><span class="st-cal-item is-overdue">期限超過</span></div>
      <div class="st-cal-wrap"><div class="st-cal">
      ${E.WEEKDAYS.map((w) => `<div class="st-cal-week">${w}</div>`).join('')}`;
    const first = month + '-01';
    const offset = E.weekday(first);
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (let i = 0; i < offset; i++) h += '<div class="st-cal-day is-empty"></div>';
    const cls = (t) => E.isOverdue(t, today) ? 'is-overdue' : text(t, 'st_task_type') === T.correction ? 'is-correction' : text(t, 'st_status') === S.retry ? 'is-retry' : '';
    for (let d = 1; d <= days; d++) {
      const date = month + '-' + String(d).padStart(2, '0');
      const list = tasks.filter((t) => text(t, 'st_due_date') === date);
      const closed = !E.isBusinessDay(date, data.ctx.settings);
      h += `<div class="st-cal-day${date === today ? ' is-today' : ''}${closed ? ' is-closed' : ''}" data-st-day="${date}">
        <button type="button" class="st-day-btn" data-st-action="${on(() => { selectedDay = date; render(); })}">${d}${closed ? ' 休' : ''}</button>
        <div class="st-cal-full">${list.slice(0, 3).map((t) => `<a class="st-cal-item ${cls(t)}" href="${esc(portalUrl(idOf(t)))}">${esc(customerName(t))}<br>${esc(text(t, 'st_manage_no'))}</a>`).join('')}
        ${list.length > 3 ? btn(`ほか${list.length - 3}件`, () => { selectedDay = date; render(); }) : ''}</div>
        ${list.length ? `<button type="button" class="st-cal-compact st-cal-item ${list.some((t) => E.isOverdue(t, today)) ? 'is-overdue' : ''}" data-st-action="${on(() => { selectedDay = date; render(); })}">${list.length}件</button>` : ''}
      </div>`;
    }
    h += '</div></div>';
    const detail = (title, list) => `<section class="st-cal-detail"><h3>${esc(title)}（${list.length}件）</h3>${list.length ? list.map((t) =>
      `<div class="st-cal-row"><a href="${esc(portalUrl(idOf(t)))}">${esc(customerName(t))} ／ ${esc(text(t, 'st_manage_no'))}</a>
      <span>${esc(text(t, 'st_task_type'))}</span><span>${esc(text(t, 'st_due_date'))}</span><span>${esc(text(t, 'st_status'))}</span></div>`
    ).join('') : '<p class="st-muted">該当するタスクはありません。</p>'}</section>`;
    if (selectedDay) h += detail(selectedDay + ' の対応予定', tasks.filter((t) => text(t, 'st_due_date') === selectedDay));
    h += detail('期限超過', overdue);
    const initial = data.tasks.filter((t) => E.isActive(t) && !customerChanged(t) && text(t, 'st_origin') === '初期移行・要確認');
    if (initial.length) h += `<p class="st-info">初期移行・要確認が${initial.length}件あります。<a href="/k/${A.portal}/?storeTaskTab=initial">店舗ポータルで確認する</a></p>`;
    return h;
  }

  function switchCalendar(next) {
    calendarMode = next;
    if (host) {
      if (next === 'tasks') {
        for (const child of Array.from(host.children)) {
          if (!hiddenChildren.some((x) => x.el === child)) {
            hiddenChildren.push({ el: child, display: child.style.display });
          }
          child.style.display = 'none';
        }
      } else {
        for (const x of hiddenChildren) x.el.style.display = x.display;
        hiddenChildren = [];
      }
    }
    render();
  }

  function renderNotice() {
    if (!container) return;
    const el = container.querySelector('.st-notice-wrap');
    begin('notice');
    if (!notice) { el.innerHTML = ''; return; }
    const n = notice;
    el.innerHTML = `<div class="st-notice${n.error ? ' is-error' : ''}" role="${n.error ? 'alert' : 'status'}">
      <span>${esc(n.message)}</span>
      ${n.entries && n.entries.length ? btn('取り消す', () => undoEntries(n.entries)) : ''}
      ${n.entries && n.entries.length === 1 ? btn('備考を追加', () => openNote(n.entries[0].id)) : ''}
      ${n.estimateUndo ? btn('取り消す', () => estimateAction('見積りの操作を取り消しました。', () => service.undoEstimate(n.estimateUndo.key, n.estimateUndo.revision), false)) : ''}
      ${btn('閉じる', () => { notice = null; renderNotice(); })}
    </div>`;
  }

  function renderDialog() {
    if (!container) return;
    const el = container.querySelector('.st-dialog-wrap');
    begin('dialog');
    if (!dialogOpen || !dialogRender) { el.innerHTML = ''; return; }
    const active = document.activeElement;
    const activeName = active && el.contains(active) ? active.getAttribute('name') : null;
    el.innerHTML = `<div class="st-overlay"><div class="st-dialog" role="dialog" aria-modal="true" tabindex="-1">
      ${dialogError ? `<div class="st-error" role="alert">${esc(dialogError)}</div>` : ''}
      ${dialogRender()}
      ${busy ? '<p role="status">保存中です。</p>' : ''}
    </div></div>`;
    const dialog = el.querySelector('.st-dialog');
    const heading = dialog.querySelector('h3');
    if (heading) dialog.setAttribute('aria-label', heading.textContent);
    if (activeName) {
      const target = dialog.querySelector(`[name="${CSS.escape(activeName)}"]`);
      if (target) target.focus();
    } else if (!el.contains(document.activeElement)) dialog.focus({ preventScroll: true });
  }

  function render() {
    if (!container) return;
    const body = container.querySelector('.st-body');
    const active = document.activeElement;
    const searchFocused = active && active.id === 'st-search';
    const start = searchFocused ? active.selectionStart : null;
    const end = searchFocused ? active.selectionEnd : null;
    const openedOthers = new Set(Array.from(body.querySelectorAll('details[data-st-others][open]'))
      .map((el) => el.getAttribute('data-st-others')));
    begin('body');
    body.innerHTML = mode === 'calendar' ? calendarHtml() : portalHtml();
    if (openedOthers.size) {
      for (const el of body.querySelectorAll('details[data-st-others]')) {
        if (openedOthers.has(el.getAttribute('data-st-others'))) el.open = true;
      }
    }
    // 他の操作で終了したタスクなど、現在の一覧にないタスクのエラーも表示する。
    if (rowErrors.size && data) {
      const visible = new Set(Array.from(body.querySelectorAll('[data-task-id]')).map((el) => el.getAttribute('data-task-id')));
      let hidden = '';
      for (const [id, error] of rowErrors) {
        if (visible.has(String(id))) continue;
        const t = taskById(id);
        const no = (t && text(t, 'st_manage_no')) || error.manageNo || '';
        hidden += `<div class="st-error" role="alert" data-hidden-task-error="${esc(id)}">${no ? esc(no) + '：' : ''}${esc(error.message)} ${error.retry ? btn('再試行', error.retry) : ''}${btn('表示を消す', () => { rowErrors.delete(id); render(); })}</div>`;
      }
      if (hidden) {
        const header = body.querySelector('.st-head');
        if (header) header.insertAdjacentHTML('afterend', hidden);
        else body.insertAdjacentHTML('afterbegin', hidden);
      }
    }
    if (busy) body.setAttribute('aria-busy', 'true'); else body.removeAttribute('aria-busy');
    if (searchFocused) {
      const s = body.querySelector('#st-search');
      if (s) {
        s.focus({ preventScroll: true });
        try { s.setSelectionRange(start, end); } catch (_) { /* 選択範囲を設定できない入力欄 */ }
      }
    }
    renderNotice();
  }

  function bind(el) {
    el.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-st-action]');
      if (!b || !el.contains(b) || b.disabled) return;
      ev.stopPropagation();
      const fn = handlers.get(b.getAttribute('data-st-action'));
      if (fn) fn(b, ev);
    });
    el.addEventListener('input', (ev) => {
      const id = ev.target.getAttribute && ev.target.getAttribute('data-st-input');
      if (id && handlers.has(id)) {
        ev.stopPropagation();
        handlers.get(id)(ev.target, ev);
      }
    });
    el.addEventListener('change', (ev) => {
      const id = ev.target.getAttribute && ev.target.getAttribute('data-st-change');
      if (id && handlers.has(id)) {
        ev.stopPropagation();
        handlers.get(id)(ev.target, ev);
      }
    });
    el.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape' && dialogOpen) closeDialog();
    });
  }

  function attach() {
    const appId = Number(kintone.app.getId());
    if (appId === Number(A.portal)) {
      mode = 'portal';
      const r = document.getElementById('ayanas-floor-portal-root');
      if (!r || r.dataset.shell !== '1') return false;
      if (container && container.isConnected && host === r) return true;
      host = r;
      container = document.createElement('section');
      container.id = 'ayanas-store-tasks-root';
      container.className = 'ayanas-st';
      container.innerHTML = '<div class="st-body"></div><div class="st-notice-wrap"></div><div class="st-dialog-wrap"></div>';
      const header = r.querySelector('.cayan-fp-header');
      if (header) header.insertAdjacentElement('afterend', container);
      else r.insertBefore(container, r.firstChild);
    } else if (appId === Number(A.calendar)) {
      mode = 'calendar';
      const r = document.getElementById('ayanas-store-deadline-root');
      if (!r) return false;
      if (container && container.isConnected && host === r) return true;
      host = r;
      container = document.createElement('section');
      container.id = 'ayanas-store-tasks-root';
      container.className = 'ayanas-st';
      container.innerHTML = '<div class="st-body"></div><div class="st-notice-wrap"></div><div class="st-dialog-wrap"></div>';
      r.parentNode.insertBefore(container, r);
    } else return false;
    bind(container);
    render();
    return true;
  }

  function start() {
    const appId = Number(kintone.app.getId());
    if (![Number(A.portal), Number(A.calendar)].includes(appId)) return;
    service = API.createService({
      config: C, engine: E, host: location.hostname,
      getUser: () => kintone.getLoginUser(),
      storage: (() => { try { return root.localStorage; } catch (_) { return null; } })(),
      request: (method, path, body) => kintone.api(kintone.api.url(path, true), method, body)
    });
    try { service.checkEnvironment(); }
    catch (e) { console.warn('[store-tasks]', msg(e)); return; }

    const params = new URLSearchParams(location.search);
    if (params.get('storeTask')) focusTask = params.get('storeTask');
    if (params.get('storeTaskTab') === 'initial') tab = 'initial';

    let started = false;
    const tryAttach = () => {
      const previous = container;
      if (attach() && (!started || previous !== container)) {
        started = true;
        if (mode === 'calendar' && params.get('storeTasks') === '1') switchCalendar('tasks');
        refresh({ force: true, initial: true });
      }
    };
    tryAttach();
    if (!observer) {
      observer = new MutationObserver(() => {
        if (!container || !container.isConnected) tryAttach();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      if (document.visibilityState === 'visible') refresh({ auto: true });
    }, C.REFRESH_MS || 120000);
  }

  function stop() {
    generation += 1;
    background = null;
    resyncNeeded = false;
    if (timer) clearInterval(timer);
    timer = 0;
    if (observer) observer.disconnect();
    observer = null;
    if (mode === 'calendar') {
      for (const x of hiddenChildren) x.el.style.display = x.display;
    }
    hiddenChildren = [];
    if (container) container.remove();
    container = null;
    host = null;
    data = null;
    dialogOpen = false;
    calendarMode = 'delivery';
  }

  kintone.events.on('app.record.index.show', (event) => { start(); return event; });
  kintone.events.on('app.record.index.hide', (event) => { stop(); return event; });
  root.AYANAS_StoreTasksUI = { refresh: () => refresh({ force: true }) };
})(window);
