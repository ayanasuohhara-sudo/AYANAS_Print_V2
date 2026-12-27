(function (root) {
  'use strict';

  const STATUS = {
    open: '未対応',
    retry: '再対応予定',
    answer: '顧客回答待ち',
    hold: '保留',
    done: '対応完了',
    cancel: '取消'
  };
  const TYPE = {
    ready: '出来上がり連絡',
    correction: '訂正連絡確認',
    estimateCreate: '見積り作成',
    estimateContact: '見積り連絡',
    estimateAnswer: '見積り回答確認',
    priceCheck: '価格確認',
    returnCheck: '返却確認'
  };
  const ESTIMATE_TYPES = [TYPE.estimateCreate, TYPE.estimateContact, TYPE.estimateAnswer, TYPE.priceCheck, TYPE.returnCheck];
  const isEstimateType = (type) => ESTIMATE_TYPES.includes(type);
  const RESULTS = {
    phone: { label: '電話連絡完了', method: '電話', success: true },
    absent: { label: '電話不在', method: '電話', success: false },
    voicemail: { label: '留守電', method: '電話', success: false },
    line: { label: 'LINE送信済み', method: 'LINE手動', success: true },
    inbound: { label: 'お客様から連絡', method: 'お客様から連絡', success: true }
  };
  const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

  const DEFAULT_SETTINGS = {
    enabled: true,
    dateMode: 'calendar',
    closedWeekdays: [],
    holidays: [],
    readyDueDays: 1,
    firstRetryDays: 1,
    repeatRetryDays: 3,
    correctionDueDays: 1,
    estimateCreateDueDays: 3,
    estimateContactDueDays: 1,
    estimateAnswerDays: 7,
    admins: [],
    staff: []
  };

  const str = (v) => String(v == null ? '' : v).trim();
  const val = (r, k) => {
    if (!r || !r[k]) return '';
    const v = r[k].value;
    return v == null ? '' : v;
  };
  const text = (r, k) => str(val(r, k));
  const idOf = (r) => text(r, '$id');
  const revOf = (r) => text(r, '$revision');

  function parseJson(v, fallback) {
    if (v == null || v === '') return fallback;
    try { return JSON.parse(v); } catch (e) { return fallback; }
  }

  function today(now) {
    const d = now instanceof Date ? now : new Date(now || Date.now());
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(d);
    const get = (t) => parts.find((p) => p.type === t).value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  }

  function isDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str(s))) return false;
    const d = new Date(s + 'T00:00:00Z');
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }

  function addDays(s, n) {
    const d = new Date(s + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  function weekday(s) {
    return new Date(s + 'T00:00:00Z').getUTCDay();
  }

  function isBusinessDay(s, settings) {
    return !(settings.closedWeekdays || []).map(Number).includes(weekday(s))
      && !(settings.holidays || []).includes(s);
  }

  function addDue(s, n, settings) {
    const count = Number(n);
    if (!Number.isInteger(count) || count < 0 || count > 365) throw new Error('日数の設定が不正です。');
    if (settings.dateMode !== 'business') return addDays(s, count);
    let d = s;
    let added = 0;
    for (let i = 0; added < count; i += 1) {
      if (i > 3660) throw new Error('営業日を計算できません。休業日の設定を確認してください。');
      d = addDays(d, 1);
      if (isBusinessDay(d, settings)) added += 1;
    }
    return d;
  }

  function validateSettings(input) {
    const s = Object.assign({}, DEFAULT_SETTINGS, input || {});
    const errors = [];
    if (!['calendar', 'business'].includes(s.dateMode)) errors.push('日付の計算方法が不正です。');
    if (!Array.isArray(s.closedWeekdays) || s.closedWeekdays.some((d) => !Number.isInteger(Number(d)) || Number(d) < 0 || Number(d) > 6)) {
      errors.push('定休日が不正です。');
    } else {
      s.closedWeekdays = [...new Set(s.closedWeekdays.map(Number))].sort();
      if (s.dateMode === 'business' && s.closedWeekdays.length === 7) errors.push('営業日が1日もありません。');
    }
    if (!Array.isArray(s.holidays) || s.holidays.some((d) => !isDate(d))) errors.push('休業日はYYYY-MM-DD形式の正しい日付で指定してください。');
    else s.holidays = [...new Set(s.holidays)].sort();
    for (const k of ['readyDueDays', 'firstRetryDays', 'repeatRetryDays', 'correctionDueDays', 'estimateCreateDueDays', 'estimateContactDueDays', 'estimateAnswerDays']) {
      const n = Number(s[k]);
      const min = ['readyDueDays', 'correctionDueDays', 'estimateCreateDueDays', 'estimateContactDueDays'].includes(k) ? 0 : 1;
      if (s[k] === '' || s[k] == null || !Number.isInteger(n) || n < min || n > 365) {
        errors.push(`日数は${min}〜365の整数で指定してください。`);
      } else s[k] = n;
    }
    for (const k of ['admins', 'staff']) {
      if (!Array.isArray(s[k])) errors.push('ユーザー設定が不正です。');
      else s[k] = [...new Set(s[k].map(str).filter(Boolean))];
    }
    if (Array.isArray(s.admins) && s.admins.length === 0) errors.push('管理者を1人以上設定してください。');
    s.enabled = s.enabled === true;
    if (errors.length) throw new Error([...new Set(errors)].join(' '));
    const clean = {};
    for (const k of Object.keys(DEFAULT_SETTINGS)) clean[k] = s[k];
    return clean;
  }

  function roleOf(settings, user) {
    const code = str(user && user.code);
    if (!code || !settings) return '';
    if ((settings.admins || []).includes(code)) return 'admin';
    if ((settings.staff || []).includes(code)) return 'staff';
    return '';
  }

  function isClosed(task) {
    return [STATUS.done, STATUS.cancel].includes(text(task, 'st_status'));
  }

  function isActive(task) {
    return !isClosed(task);
  }

  function terminalReason(order) {
    if (!order) return '';
    if (text(order, 'aggregation_status') === '取消') return '受注取消';
    if (text(order, 'delivery_status') === '納品済') return '納品済';
    return '';
  }

  function isStore(order) {
    return !!order && text(order, 'customer_code') === 'A550';
  }

  function isReady(order) {
    return isStore(order)
      && !terminalReason(order)
      && text(order, 'process_status') === '完了'
      && text(order, 'location_status') === '店舗'
      && ['引き取り待ち', '納品待ち'].includes(text(order, 'delivery_status'));
  }

  function details(order) {
    const rows = val(order, 'detail_table');
    return Array.isArray(rows) ? rows.map((r) => ({
      code: text(r.value, 'item_code'),
      name: text(r.value, 'item_name'),
      qty: text(r.value, 'qty'),
      unitPrice: text(r.value, 'unit_price'),
      amount: text(r.value, 'amount'),
      unconfirmed: Array.isArray(val(r.value, 'price_unconfirmed'))
        && val(r.value, 'price_unconfirmed').includes('価格未定')
    })) : [];
  }

  function amountOf(order) {
    const ds = details(order);
    let ex = 0;
    let complete = ds.length > 0;
    for (const d of ds) {
      if (d.unitPrice === '' || d.qty === '' || d.unconfirmed) complete = false;
      const a = d.amount !== '' ? Number(d.amount) : Number(d.unitPrice) * Number(d.qty);
      if (Number.isFinite(a)) ex += a;
    }
    return { ex, inc: ex + Math.round(ex * 0.1), complete };
  }

  function phones(customer) {
    if (!customer) return [];
    return [...new Set([text(customer, 'phone'), text(customer, 'mobile_phone')].filter(Boolean))];
  }

  function warnings(order, customer, customerState) {
    const out = [];
    if (!order) return ['受注を確認できません'];
    const ds = details(order);
    if (ds.some((d) => d.unconfirmed)) out.push('価格未定');
    if (ds.some((d) => d.unitPrice === '') || ds.length === 0) out.push('単価空欄');
    const pcm = text(order, 'personal_customer_id');
    if (!pcm) out.push('連絡先確認（個人顧客IDなし）');
    else if (customerState === 'denied') out.push('連絡先を取得できません');
    else if (!customer) out.push('連絡先確認（個人顧客なし）');
    else if (phones(customer).length === 0) out.push('連絡先確認（電話番号なし）');
    if (!terminalReason(order)) {
      const p = text(order, 'process_status');
      const l = text(order, 'location_status');
      const d = text(order, 'delivery_status');
      if (d === '引き取り待ち' && (p !== '完了' || l !== '店舗')) out.push('状態不一致（引き取り待ち）');
      else if (p === '完了' && l === '店舗' && !['引き取り待ち', '納品待ち'].includes(d)) out.push('状態不一致（納品状態）');
      else if (l === '納品済') out.push('状態不一致（保管場所）');
      else if (p === '完了' && text(order, 'work_status') && text(order, 'work_status') !== '仕上げ完了') out.push('状態不一致（作業状態）');
    }
    return out;
  }

  function snapshot(order) {
    if (!order) return {};
    return {
      orderId: idOf(order),
      manageNo: text(order, 'manage_no'),
      personalCustomerId: text(order, 'personal_customer_id'),
      kimono: text(order, 'kimono_type'),
      details: details(order),
      amount: amountOf(order),
      process: text(order, 'process_status'),
      location: text(order, 'location_status'),
      work: text(order, 'work_status'),
      delivery: text(order, 'delivery_status'),
      deliveryNo: text(order, 'delivery_no')
    };
  }

  function estimateContent(order) {
    if (!order) return null;
    const rows = val(order, 'detail_table');
    const ds = details(order);
    return {
      personalCustomerId: text(order, 'personal_customer_id'),
      rows: ds.map((d, i) => ({
        id: String(rows[i].id || ''),
        code: d.code,
        name: d.name,
        qty: d.qty,
        unitPrice: d.unitPrice,
        unconfirmed: d.unconfirmed
      }))
    };
  }

  function sameEstimateContent(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function estimateSignals(order) {
    if (!isStore(order) || terminalReason(order)) return { explicit: [], price: false };
    const explicit = [];
    if (text(order, 'work_status') === '問合せ・見積り') explicit.push('問合せ・見積り');
    if (text(order, 'process_status') === '問合中') explicit.push('問合中');
    return { explicit, price: details(order).some((d) => d.unconfirmed) };
  }

  function priceInputComplete(order) {
    const c = estimateContent(order);
    if (!c || !c.rows.length) return false;
    return c.rows.every((r) => (r.name || r.code)
      && r.unitPrice !== '' && Number.isFinite(Number(r.unitPrice)) && Number(r.unitPrice) >= 0
      && r.qty !== '' && Number.isFinite(Number(r.qty)) && Number(r.qty) > 0
      && !r.unconfirmed);
  }

  function canAutoConfirmEstimate(estimate, order) {
    if (!priceInputComplete(order)) return false;
    const current = estimateContent(order);
    if (current.rows.some((r) => Number(r.unitPrice) <= 0)) return false;
    if (current.personalCustomerId !== text(estimate, 'st_personal_customer_id')) return false;
    if (text(order, 'delivery_no') || text(order, 'invoice_no')) return false;
    if (['入金済み', '一部入金'].includes(text(order, 'store_payment_status'))) return false;
    const initial = parseJson(val(estimate, 'st_initial_snapshot'), null);
    if (!initial || sameEstimateContent(initial, current)) return false;
    const unconfirmed = initial.rows.filter((r) => r.unconfirmed);
    if (unconfirmed.some((r) => !current.rows.some((c) => c.id === r.id && c.code === r.code && c.name === r.name))) {
      // 価格未定の行が削除・置換された場合は自動確定しない。
      return false;
    }
    return true;
  }

  function taskKey(orderId, generation) {
    return `A550:ready:${orderId}:${generation}`;
  }

  function isOverdue(task, day) {
    return isActive(task) && !!text(task, 'st_due_date') && text(task, 'st_due_date') < day;
  }

  function isTodayTask(task, day) {
    if (!isActive(task)) return false;
    if (text(task, 'st_origin') === '初期移行・要確認') return false;
    if (text(task, 'st_pending_operation')) return true;
    if (text(task, 'st_status') === STATUS.hold) {
      return text(task, 'st_hold_type') === '手動' && text(task, 'st_due_date') <= day;
    }
    if (text(task, 'st_due_date') && text(task, 'st_due_date') <= day) return true;
    // 新規の出来上がり連絡と訂正連絡は、期限が翌日でも発生当日から表示する。
    return [TYPE.ready, TYPE.correction, ...ESTIMATE_TYPES].includes(text(task, 'st_task_type'))
      && text(task, 'st_status') === STATUS.open
      && text(task, 'st_due_date') === text(task, 'st_initial_due');
  }

  function sortTasks(a, b, day) {
    const rank = (t) => {
      if (isOverdue(t, day)) return 0;
      if (text(t, 'st_due_date') === day) return 1;
      if (isTodayTask(t, day)) return 2;
      return 3;
    };
    return rank(a) - rank(b)
      || text(a, 'st_due_date').localeCompare(text(b, 'st_due_date'))
      || Number(idOf(a)) - Number(idOf(b));
  }

  function groupTasks(tasks, day) {
    const sorted = [...tasks].sort((a, b) => sortTasks(a, b, day));
    const groups = new Map();
    for (const t of sorted) {
      const pcm = text(t, 'st_personal_customer_id');
      const key = pcm ? 'pcm:' + pcm : 'order:' + text(t, 'st_order_id');
      if (!groups.has(key)) groups.set(key, { key, pcm, tasks: [] });
      groups.get(key).tasks.push(t);
    }
    return [...groups.values()];
  }

  const api = {
    STATUS, TYPE, ESTIMATE_TYPES, isEstimateType, RESULTS, WEEKDAYS, DEFAULT_SETTINGS,
    estimateContent, sameEstimateContent, estimateSignals, priceInputComplete, canAutoConfirmEstimate,
    str, val, text, idOf, revOf, parseJson, today, isDate, addDays, weekday,
    isBusinessDay, addDue, validateSettings, roleOf, isClosed, isActive,
    terminalReason, isStore, isReady, details, amountOf, phones, warnings,
    snapshot, taskKey, isOverdue, isTodayTask, sortTasks, groupTasks
  };
  root.AYANAS_StoreTasksEngine = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
