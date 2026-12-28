(function () {
  'use strict';

  /**
   * App92 バーコード引き取りパネル
   * 依存: store_deadline_config, store_payment_config/engine, store_pickup_shared/api
   * 読み取り中は App16 を更新しない。更新は確認後の一括登録だけ。
   */

  const PANEL_ID = 'cayan-sd-pickup-panel';
  const MAX_BATCH = 100;

  const cfg = () => window.CAYANAS_STORE_DEADLINE;

  if (typeof kintone === 'undefined') {
    return;
  }

  const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const yen = (n) => {
    const v = Math.round(Number(n) || 0);
    return v.toLocaleString('ja-JP');
  };

  const hasDeps = () => !!(
    window.CAYANAS_StorePickup
    && window.CAYANAS_StorePickup_Api
    && window.CAYANAS_StorePayment
    && window.CAYANAS_StorePayment_Engine
  );

  const isPickupAllowedUser = () => {
    const allowed = cfg() && cfg().PICKUP_ALLOWED_LOGIN_CODES;
    // null/undefined = 一般公開（全ユーザー許可）
    if (allowed == null) {
      return true;
    }
    if (!Array.isArray(allowed) || allowed.length === 0) {
      return false;
    }
    const login = (typeof kintone !== 'undefined' && kintone.getLoginUser)
      ? kintone.getLoginUser()
      : null;
    const code = login && login.code ? String(login.code) : '';
    return allowed.indexOf(code) !== -1;
  };

  const todayYmd = () => {
    const P = window.CAYANAS_StorePickup;
    if (P && typeof P.tokyoTodayYmd === 'function') {
      return P.tokyoTodayYmd();
    }
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  };

  const state = {
    cart: { items: [] },
    busy: false,
    message: '',
    messageWarn: false,
    pickupDate: '',
    confirming: false,
    results: [],
  };

  const setMessage = (text, warn) => {
    state.message = text || '';
    state.messageWarn = !!warn;
  };

  const itemLabel = (row) => {
    const customer = row.customerName || '—';
    const client = row.clientName || '—';
    return row.manageNo + ' / ' + customer + ' / ' + client;
  };

  const unpaidRowsOf = (items) => {
    const Status = window.CAYANAS_StorePaymentStatus;
    return items.filter((row) => row.needsSmaregiConfirm || row.guideSmaregiConfirm
      || (Status && Status.needsSmaregiResidualConfirm
        ? Status.needsSmaregiResidualConfirm(row.paymentState || row.storePaymentStatus)
        : !row.paid));
  };

  const paint = () => {
    const panel = document.getElementById(PANEL_ID);
    if (!panel) {
      return;
    }

    if (!hasDeps()) {
      panel.innerHTML = (
        '<div class="cayan-sd-pickup">'
        + '<h2 class="cayan-sd-pickup__title">バーコード引き取り</h2>'
        + '<p class="cayan-sd-pickup__warn">'
        + escapeHtml(cfg().MESSAGES.pickupNeedShared)
        + '</p></div>'
      );
      return;
    }

    if (!isPickupAllowedUser()) {
      panel.innerHTML = (
        '<div class="cayan-sd-pickup">'
        + '<h2 class="cayan-sd-pickup__title">バーコード引き取り</h2>'
        + '<p class="cayan-sd-pickup__warn">'
        + escapeHtml(cfg().MESSAGES.pickupDenied || '検証ユーザーのみ利用できます。')
        + '</p></div>'
      );
      return;
    }

    if (!state.pickupDate) {
      state.pickupDate = todayYmd();
    }

    const items = state.cart.items;
    const locked = state.busy || state.confirming;
    const anyUnpaid = items.some((row) => row.needsSmaregiConfirm || row.guideSmaregiConfirm || !row.paid);
    const canComplete = items.length > 0 && !locked;
    const canRegisterWaiting = items.length > 0
      && items.every((row) => row.canRegisterWaiting)
      && items.some((row) => !row.alreadyWaiting)
      && !locked;

    const rows = items.length === 0
      ? '<tr><td colspan="11">（未読取）</td></tr>'
      : items.map((row) => (
        '<tr>'
        + '<td>' + escapeHtml(row.manageNo) + '</td>'
        + '<td>' + escapeHtml(row.customerName || '—') + '</td>'
        + '<td>' + escapeHtml(row.clientName || '—') + '</td>'
        + '<td>' + escapeHtml(row.productName || row.kimonoType || '—') + '</td>'
        + '<td>' + escapeHtml(row.kimonoType || '—') + '</td>'
        + '<td>' + escapeHtml(row.itemNames || '—') + '</td>'
        + '<td>' + escapeHtml(row.canComplete ? '登録可' : (row.readMessage || (row.pickupGate && row.pickupGate.reason) || '登録不可')) + '</td>'
        + '<td>' + escapeHtml(row.paymentState || '—') + '</td>'
        + '<td class="cayan-sd-pickup__num">'
        + (row.unpaidBalance == null && !(row.balance && row.balance.balance != null)
          ? '—'
          : yen(row.unpaidBalance != null
            ? row.unpaidBalance
            : (row.balance && row.balance.balance)))
        + '</td>'
        + '<td><button type="button" class="cayan-sd-btn cayan-sd-pickup__remove" data-id="'
        + escapeHtml(row.orderRecordId) + '"'
        + (locked ? ' disabled' : '') + '>削除</button></td>'
        + '</tr>'
      )).join('');

    const unpaid = unpaidRowsOf(items);
    const confirmHtml = state.confirming
      ? (
        '<div class="cayan-sd-pickup__confirm" id="cayan-sd-pickup-confirm">'
        + '<p class="cayan-sd-pickup__confirm-title">まとめて引き取り登録の確認</p>'
        + '<p>引き取り日: <strong>' + escapeHtml(state.pickupDate) + '</strong>（Asia/Tokyo）'
        + '<span class="cayan-sd-pickup__unsaved">この日付は保存されません</span></p>'
        + '<p>登録対象: <strong>' + items.length + ' 件</strong></p>'
        + '<ul>'
        + items.map((row) => '<li>' + escapeHtml(itemLabel(row)) + '</li>').join('')
        + '</ul>'
        + (unpaid.length
          ? '<p class="cayan-sd-pickup__guide">未入金または一部入金: '
            + escapeHtml(unpaid.map((row) => row.manageNo + '（' + (row.paymentState || '未入金') + '）').join('、'))
            + '。' + escapeHtml(cfg().MESSAGES.pickupSmaregiConfirm || 'スマレジで残金の支払いを確認しましたか？')
            + '</p>'
          : '')
        + '<p class="cayan-sd-pickup__unsaved">確認するまで App16 は更新しません。引き取り日は画面上の表示だけで、App16にも納品日にも保存されません。</p>'
        + '<div class="cayan-sd-pickup__actions">'
        + '<button type="button" class="cayan-sd-btn is-primary" id="cayan-sd-pickup-confirm-ok"'
        + (state.busy ? ' disabled' : '') + '>この内容で登録する</button>'
        + '<button type="button" class="cayan-sd-btn" id="cayan-sd-pickup-confirm-cancel"'
        + (state.busy ? ' disabled' : '') + '>戻る</button>'
        + '</div></div>'
      )
      : '';

    const resultHtml = state.results.length
      ? (
        '<div class="cayan-sd-pickup__results">'
        + '<p class="cayan-sd-pickup__confirm-title">登録結果</p>'
        + '<ul>'
        + state.results.map((row) => (
          '<li class="' + (row.ok ? 'cayan-sd-pickup__ok' : 'cayan-sd-pickup__ng') + '">'
          + escapeHtml(row.manageNo + ': ' + row.text)
          + '</li>'
        )).join('')
        + '</ul></div>'
      )
      : '';

    panel.innerHTML = (
      '<div class="cayan-sd-pickup">'
      + '<h2 class="cayan-sd-pickup__title">バーコード引き取り</h2>'
      + '<p class="cayan-sd-pickup__lead">'
      + escapeHtml(cfg().MESSAGES.pickupLead)
      + '</p>'
      + '<div class="cayan-sd-pickup__scan">'
      + '<label class="cayan-sd-pickup__label" for="cayan-sd-pickup-input">管理番号</label>'
      + '<input type="text" id="cayan-sd-pickup-input" class="cayan-sd-pickup__input"'
      + ' autocomplete="off" inputmode="none"'
      + (locked ? ' disabled' : '') + '>'
      + '<button type="button" class="cayan-sd-btn is-primary" id="cayan-sd-pickup-add"'
      + (locked ? ' disabled' : '') + '>読取追加</button>'
      + '<button type="button" class="cayan-sd-btn" id="cayan-sd-pickup-clear"'
      + (locked || items.length === 0 ? ' disabled' : '') + '>カートクリア</button>'
      + '<label class="cayan-sd-pickup__label" for="cayan-sd-pickup-date">引き取り日（保存されません）</label>'
      + '<input type="date" id="cayan-sd-pickup-date" class="cayan-sd-pickup__date"'
      + ' value="' + escapeHtml(state.pickupDate) + '"'
      + ' aria-describedby="cayan-sd-pickup-date-note"'
      + (locked ? ' disabled' : '') + '>'
      + '</div>'
      + '<p class="cayan-sd-pickup__unsaved" id="cayan-sd-pickup-date-note">引き取り日は保存されません。表示と確認のためだけに使い、App16の納品日は変更しません。</p>'
      + (anyUnpaid
        ? '<p class="cayan-sd-pickup__guide">'
          + escapeHtml(cfg().MESSAGES.pickupGuideStatus || cfg().MESSAGES.pickupGuideApp97)
          + '</p>'
        : '')
      + '<div class="cayan-sd-pickup__table-wrap"><table class="cayan-sd-pickup__table">'
      + '<thead><tr>'
      + '<th>管理番号</th><th>顧客名（取引先名）</th><th>お客様名</th><th>商品名</th><th>着物種類名</th>'
      + '<th>加工内容</th><th>登録可否</th><th>入金状況</th><th>参考残額</th><th></th>'
      + '</tr></thead><tbody>' + rows + '</tbody></table></div>'
      + '<div class="cayan-sd-pickup__actions">'
      + '<button type="button" class="cayan-sd-btn" id="cayan-sd-pickup-waiting"'
      + (canRegisterWaiting ? '' : ' disabled') + '>引き取り待ち登録</button>'
      + '<button type="button" class="cayan-sd-btn is-primary" id="cayan-sd-pickup-complete"'
      + (canComplete ? '' : ' disabled') + '>まとめて引き取り登録</button>'
      + '<span class="cayan-sd-pickup__count">読取 ' + items.length + ' 件</span>'
      + '</div>'
      + confirmHtml
      + resultHtml
      + (state.message
        ? '<p class="cayan-sd-pickup__msg' + (state.messageWarn ? ' is-warn' : '') + '">'
          + escapeHtml(state.message) + '</p>'
        : '')
      + '</div>'
    );

    bindPanel(panel);
  };

  const focusInput = () => {
    const input = document.getElementById('cayan-sd-pickup-input');
    if (!input || input.disabled) {
      return;
    }
    input.value = '';
    window.setTimeout(() => {
      input.focus();
      if (typeof input.select === 'function') {
        input.select();
      }
    }, 0);
  };

  const addBarcode = async (raw) => {
    if (!hasDeps() || state.busy || state.confirming) {
      return;
    }
    const Api = window.CAYANAS_StorePickup_Api;
    const P = window.CAYANAS_StorePickup;
    const code = window.CAYANAS_StorePayment_Engine.normalizeBarcode(raw);
    if (!code) {
      setMessage('管理番号を入力してください。', true);
      paint();
      focusInput();
      return;
    }

    state.busy = true;
    setMessage('読取中…', false);
    paint();

    try {
      const result = await Api.loadPickupByBarcode(code);
      if (!result.ok) {
        setMessage(result.error || '読取に失敗しました。', true);
        return;
      }

      const candidate = result.candidate;
      if (candidate.pickupGate && candidate.pickupGate.alreadyDone) {
        setMessage(candidate.manageNo + ': 既に引き取り済みのため登録しません。', true);
        return;
      }

      const cartCheck = P.canAddToPickupCart(state.cart, candidate);
      if (!cartCheck.ok) {
        setMessage(cartCheck.reason, true);
        return;
      }

      if (state.cart.items.length >= MAX_BATCH) {
        setMessage('一度に登録できるのは ' + MAX_BATCH + ' 件までです。先に登録してください。', true);
        return;
      }

      state.cart.items.push(candidate);
      state.results = [];

      if (!candidate.canComplete) {
        setMessage(
          candidate.readMessage
            || (candidate.manageNo + ': '
              + ((candidate.pickupGate && candidate.pickupGate.reason) || '引き取り条件を満たしません。')),
          true
        );
      } else if (candidate.needsSmaregiConfirm || candidate.guideSmaregiConfirm) {
        setMessage(
          candidate.manageNo + ' を追加しました（'
          + (candidate.paymentState || '未入金')
          + '）。登録時にスマレジ残金確認が必要です。',
          false
        );
      } else {
        setMessage(candidate.manageNo + ' を追加しました。', false);
      }
    } catch (err) {
      console.error('[store_deadline_pickup] add', err);
      setMessage(err && err.message ? err.message : String(err), true);
    } finally {
      state.busy = false;
      paint();
      focusInput();
    }
  };

  const removeItem = (orderRecordId) => {
    if (state.busy || state.confirming) {
      return;
    }
    state.cart.items = state.cart.items.filter(
      (row) => String(row.orderRecordId) !== String(orderRecordId)
    );
    setMessage('', false);
    paint();
    focusInput();
  };

  const clearCart = () => {
    if (state.busy || state.confirming) {
      return;
    }
    state.cart.items = [];
    state.results = [];
    setMessage('', false);
    paint();
    focusInput();
  };

  const readDateInput = () => {
    const input = document.getElementById('cayan-sd-pickup-date');
    const value = input ? String(input.value || '').trim() : state.pickupDate;
    state.pickupDate = value || todayYmd();
    return state.pickupDate;
  };

  const reloadWaitingStock = () => {
    if (window.CAYANAS_StoreDeadlineDesktop
      && typeof window.CAYANAS_StoreDeadlineDesktop.reloadCurrent === 'function') {
      window.CAYANAS_StoreDeadlineDesktop.reloadCurrent({ preferKpi: 'waitingStock' });
    }
  };

  const registerWaiting = async () => {
    if (!hasDeps() || state.busy || state.confirming) {
      return;
    }
    const items = state.cart.items.slice();
    if (!items.length) {
      setMessage(cfg().MESSAGES.pickupEmpty, true);
      paint();
      return;
    }
    if (items.some((row) => !row.canRegisterWaiting)) {
      const blocked = items.find((row) => !row.canRegisterWaiting);
      setMessage(
        (blocked.waitingRegisterGate && blocked.waitingRegisterGate.reason)
          || cfg().MESSAGES.pickupWaitingRegisterBlocked,
        true
      );
      paint();
      return;
    }
    const pending = items.filter((row) => !row.alreadyWaiting);
    if (!pending.length) {
      setMessage('選択中の商品は既に引き取り待ちです。', false);
      paint();
      return;
    }
    if (!window.confirm(
      pending.length + (cfg().MESSAGES.pickupWaitingRegisterConfirm || '件を引き取り待ちに登録します。よろしいですか？')
    )) {
      setMessage('引き取り待ち登録をキャンセルしました。', true);
      paint();
      return;
    }

    state.busy = true;
    setMessage('更新中…', false);
    paint();

    const Api = window.CAYANAS_StorePickup_Api;
    const errors = [];
    let okCount = 0;

    for (let i = 0; i < pending.length; i += 1) {
      const row = pending[i];
      try {
        const result = await Api.registerPickupWaiting(row.orderRecordId, {
          expectedPersonalCustomerId: row.personalCustomerId,
        });
        if (!result.ok) {
          errors.push(row.manageNo + ': ' + (result.error || '失敗'));
        } else {
          okCount += 1;
          row.deliveryStatus = '引き取り待ち';
          row.alreadyWaiting = true;
          row.canRegisterWaiting = true;
        }
      } catch (err) {
        errors.push(row.manageNo + ': ' + (err && err.message ? err.message : String(err)));
      }
    }

    state.busy = false;
    if (errors.length) {
      setMessage(
        '登録 ' + okCount + ' 件。失敗:\n' + errors.join('\n'),
        true
      );
    } else {
      setMessage(
        (cfg().MESSAGES.pickupWaitingRegistered || '引き取り待ちに登録しました。')
          + '（' + okCount + ' 件）',
        false
      );
      state.cart.items = [];
    }
    paint();
    focusInput();
    if (okCount > 0) {
      reloadWaitingStock();
    }
  };

  const openConfirm = () => {
    if (!hasDeps() || state.busy || state.confirming) {
      return;
    }
    if (!state.cart.items.length) {
      setMessage(cfg().MESSAGES.pickupEmpty, true);
      paint();
      return;
    }
    const date = readDateInput();
    const P = window.CAYANAS_StorePickup;
    if (P && typeof P.isYmd === 'function' ? !P.isYmd(date) : !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setMessage('引き取り日を確認してください。', true);
      paint();
      return;
    }
    if (state.cart.items.length > MAX_BATCH) {
      setMessage('一度に登録できるのは ' + MAX_BATCH + ' 件までです。', true);
      paint();
      return;
    }
    state.confirming = true;
    setMessage('登録対象 ' + state.cart.items.length + ' 件。確認するまで更新しません。', false);
    paint();
  };

  const cancelConfirm = () => {
    if (state.busy) {
      return;
    }
    state.confirming = false;
    setMessage('まとめて引き取り登録をキャンセルしました。', true);
    paint();
    focusInput();
  };

  const completePickup = async () => {
    if (!hasDeps() || state.busy || !state.confirming) {
      return;
    }
    const items = state.cart.items.slice();
    if (!items.length) {
      state.confirming = false;
      setMessage(cfg().MESSAGES.pickupEmpty, true);
      paint();
      return;
    }

    const unpaidInBatch = items.some((row) => row.needsSmaregiConfirm || row.guideSmaregiConfirm
      || !row.paid);
    const smaregiResidualConfirmed = unpaidInBatch;

    state.busy = true;
    setMessage('更新中…', false);
    paint();

    const Api = window.CAYANAS_StorePickup_Api;
    const results = [];
    const remain = [];
    let okCount = 0;
    let stopped = false;

    for (let i = 0; i < items.length; i += 1) {
      const row = items[i];
      if (stopped) {
        results.push({ manageNo: row.manageNo, ok: false, text: '未処理' });
        remain.push(row);
        continue;
      }
      if (!row.canComplete) {
        const reason = (row.pickupGate && row.pickupGate.reason) || row.readMessage || '登録できません';
        results.push({ manageNo: row.manageNo, ok: false, text: '失敗: ' + reason });
        remain.push(row);
        continue;
      }
      try {
        const result = await Api.completePickup(row.orderRecordId, {
          unpaidHandoverApproved: false,
          smaregiResidualConfirmed: smaregiResidualConfirmed,
          expectedPersonalCustomerId: row.personalCustomerId,
          requireDeliveryNo: false,
        });
        if (!result.ok) {
          results.push({
            manageNo: row.manageNo,
            ok: false,
            text: '失敗: ' + (result.error || '失敗'),
          });
          remain.push(row);
        } else if (result.alreadyDone) {
          results.push({ manageNo: row.manageNo, ok: true, text: '既に引き取り済み（再登録していません）' });
          okCount += 1;
        } else {
          results.push({ manageNo: row.manageNo, ok: true, text: '成功（納品済）' });
          okCount += 1;
        }
      } catch (err) {
        results.push({
          manageNo: row.manageNo,
          ok: false,
          text: '失敗: ' + (err && err.message ? err.message : String(err)),
        });
        remain.push(row);
        stopped = true;
      }
    }

    state.busy = false;
    state.confirming = false;
    state.results = results;
    state.cart.items = remain;
    const failCount = results.filter((row) => !row.ok).length;
    if (failCount) {
      setMessage(
        '引き取り日 ' + state.pickupDate + '（保存されていません）。成功 ' + okCount + ' 件、失敗・未処理 ' + failCount
          + ' 件。成功した商品は一覧から外し、残りは再登録できます。',
        true
      );
    } else {
      setMessage(
        (cfg().MESSAGES.pickupDone || '引き取り完了しました。')
          + '（' + okCount + ' 件、引き取り日 ' + state.pickupDate + ' は保存されていません）',
        false
      );
    }
    paint();
    focusInput();
    if (okCount > 0) {
      reloadWaitingStock();
    }
  };

  const bindPanel = (panel) => {
    const input = panel.querySelector('#cayan-sd-pickup-input');
    const addBtn = panel.querySelector('#cayan-sd-pickup-add');
    const clearBtn = panel.querySelector('#cayan-sd-pickup-clear');
    const waitingBtn = panel.querySelector('#cayan-sd-pickup-waiting');
    const completeBtn = panel.querySelector('#cayan-sd-pickup-complete');
    const confirmOk = panel.querySelector('#cayan-sd-pickup-confirm-ok');
    const confirmCancel = panel.querySelector('#cayan-sd-pickup-confirm-cancel');
    const dateInput = panel.querySelector('#cayan-sd-pickup-date');

    if (addBtn) {
      addBtn.addEventListener('click', () => addBarcode(input && input.value));
    }
    if (clearBtn) {
      clearBtn.addEventListener('click', clearCart);
    }
    if (waitingBtn) {
      waitingBtn.addEventListener('click', registerWaiting);
    }
    if (completeBtn) {
      completeBtn.addEventListener('click', openConfirm);
    }
    if (confirmOk) {
      confirmOk.addEventListener('click', completePickup);
    }
    if (confirmCancel) {
      confirmCancel.addEventListener('click', cancelConfirm);
    }
    if (dateInput) {
      dateInput.addEventListener('change', () => {
        state.pickupDate = String(dateInput.value || '').trim() || todayYmd();
      });
    }
    if (input) {
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== 'NumpadEnter' && event.keyCode !== 13) {
          return;
        }
        event.preventDefault();
        addBarcode(input.value);
      });
    }
    panel.querySelectorAll('.cayan-sd-pickup__remove').forEach((btn) => {
      btn.addEventListener('click', () => removeItem(btn.getAttribute('data-id')));
    });
  };

  const ensurePanel = (root) => {
    let panel = document.getElementById(PANEL_ID);
    if (!panel) {
      panel = document.createElement('section');
      panel.id = PANEL_ID;
      panel.className = 'cayan-sd-pickup-wrap';
      const header = root.querySelector('.cayan-sd-header');
      if (header && header.nextSibling) {
        root.insertBefore(panel, header.nextSibling);
      } else {
        root.insertBefore(panel, root.firstChild);
      }
    }
    paint();
  };

  const mountInto = (root) => {
    if (!root) {
      return;
    }
    ensurePanel(root);
  };

  kintone.events.on('app.record.index.show', (event) => {
    if (!cfg() || Number(kintone.app.getId()) !== Number(cfg().STORE_DEADLINE_APP_ID)) {
      return event;
    }
    window.setTimeout(() => {
      const root = document.getElementById('ayanas-store-deadline-root');
      if (root) {
        mountInto(root);
      }
    }, 0);
    return event;
  });

  window.CAYANAS_StoreDeadlinePickup = {
    mountInto: mountInto,
    paint: paint,
    clearCart: clearCart,
  };
}());
