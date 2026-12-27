(function (root) {
  'use strict';

  const ES = {
    price: '価格確認中',
    draft: '作成中',
    confirmed: '確定',
    approved: '承認',
    declined: '辞退',
    unnecessary: '不要',
    superseded: '旧版',
    ended: '終了'
  };

  function create(h) {
    const { C, E, A, S, T, text, val, idOf, revOf, q, uid, pack, users, err, messageOf,
      request, fetchAll, findOne, createUnique, update, context, getOrder, getTask,
      mutate, createTask, closePatch, now } = h;
    const enabled = () => !!(C.FEATURES && C.FEATURES.estimates);
    const clone = (v) => JSON.parse(JSON.stringify(v));
    const getEstimate = (key) => findOne(A.estimates, 'st_estimate_key', key);
    const estimatesFor = async (orderId) => sort(await fetchAll(A.estimates, `st_order_id = ${q(orderId)}`));
    const sort = (rows) => [...rows].sort((a, b) => Number(text(a, 'st_version')) - Number(text(b, 'st_version')));
    const tasksFor = async (orderId) => (await fetchAll(A.tasks, `st_order_id = ${q(orderId)}`))
      .filter((t) => E.isEstimateType(text(t, 'st_task_type')));

    function requireEnabled() {
      if (!enabled()) throw err('見積り機能は無効です。', 'ST_DISABLED');
    }

    function makeHistory(est, order, info, before, after, op, actor) {
      return {
        st_history_key: op + ':' + text(est, 'st_estimate_key'),
        st_operation_id: op,
        st_task_key: text(est, 'st_estimate_key'),
        st_order_id: text(est, 'st_order_id'),
        st_manage_no: text(est, 'st_manage_no'),
        st_personal_customer_id: text(est, 'st_personal_customer_id'),
        st_snapshot: JSON.stringify(Object.assign(E.snapshot(order), {
          estimateKey: text(est, 'st_estimate_key'),
          estimateVersion: text(est, 'st_version')
        })),
        st_action: info.action,
        st_method: info.method || '',
        st_result: info.result || '',
        st_performed_at: now().toISOString(),
        st_operator: users(actor),
        st_attempt_no: '0',
        st_before: JSON.stringify(before || {}),
        st_after: JSON.stringify(after || {}),
        st_next_due: '',
        st_note: info.note || '',
        st_corrects_key: info.corrects || '',
        st_customer_answer: info.answer || ''
      };
    }

    function estState(est) {
      const out = {};
      for (const [k, f] of Object.entries(est || {})) {
        if (!k.startsWith('st_') || ['st_pending_operation', 'st_pending_data'].includes(k)) continue;
        if (k === 'st_confirmed_by') out[k] = Array.isArray(f.value) ? f.value.map((u) => ({ code: u.code, type: u.type || 'USER' })) : [];
        else out[k] = f.value == null ? '' : f.value;
      }
      return out;
    }

    async function finishEstimate(est) {
      const op = text(est, 'st_pending_operation');
      if (!op) return est;
      const p = E.parseJson(val(est, 'st_pending_data'), null);
      if (!p) throw err('見積りの保存未完了データを読み取れません。', 'ST_PENDING');
      if (p.kind === 'price') return finishPrice(est, p);
      await createUnique(A.history, 'st_history_key', p.history);
      const current = await getEstimate(text(est, 'st_estimate_key'));
      if (!current) throw err('見積りが見つかりません。');
      if (text(current, 'st_pending_operation') !== op) throw err('見積りが別の操作で更新されました。', 'ST_CONFLICT');
      await update(A.estimates, current, Object.assign({}, p.patch, {
        st_pending_operation: '', st_pending_data: ''
      }));
      return getEstimate(text(est, 'st_estimate_key'));
    }

    async function changeEstimate(est, order, patch, info, actor) {
      if (text(est, 'st_pending_operation')) throw err('この見積りは保存未完了です。再試行してください。', 'ST_PENDING');
      const op = uid();
      const before = estState(est);
      const history = makeHistory(est, order, info, before, Object.assign({}, before, patch), op, actor);
      try {
        await update(A.estimates, est, {
          st_pending_operation: op,
          st_pending_data: JSON.stringify({ kind: 'estimate', history, patch })
        });
      } catch (e) {
        const cur = await getEstimate(text(est, 'st_estimate_key')).catch(() => null);
        if (!cur || text(cur, 'st_pending_operation') !== op) throw e;
      }
      try {
        return await finishEstimate(await getEstimate(text(est, 'st_estimate_key')));
      } catch (e) {
        throw err('見積りを保存できませんでした。' + messageOf(e), 'ST_SAVE_FAILED');
      }
    }

    async function newEstimate(order, previous, kind, reasons, actor, initialContent) {
      const version = previous ? Number(text(previous, 'st_version')) + 1 : 1;
      const key = `A550:estimate:${idOf(order)}:${version}`;
      const op = uid();
      const data = {
        st_estimate_key: key,
        st_store_code: 'A550',
        st_order_id: idOf(order),
        st_manage_no: text(order, 'manage_no'),
        st_personal_customer_id: text(order, 'personal_customer_id'),
        st_version: String(version),
        st_kind: kind,
        st_status: kind === '価格確認' ? ES.price : ES.draft,
        st_detection: JSON.stringify(reasons),
        st_initial_snapshot: JSON.stringify(initialContent || E.estimateContent(order)),
        st_snapshot: '',
        st_amount_ex: '',
        st_amount_inc: '',
        st_confirmed_at: '',
        st_confirmed_by: [],
        st_confirm_method: '',
        st_answer: '',
        st_answered_at: '',
        st_return_status: '',
        st_previous_key: previous ? text(previous, 'st_estimate_key') : '',
        st_pending_operation: '',
        st_pending_data: ''
      };
      const pseudo = pack(data);
      const history = makeHistory(pseudo, order, {
        action: actor ? '見積り手動追加' : '見積り自動検出',
        result: kind,
        note: reasons.join('、')
      }, {}, data, op, actor);
      data.st_pending_operation = op;
      data.st_pending_data = JSON.stringify({ kind: 'estimate', history, patch: {} });
      const res = await createUnique(A.estimates, 'st_estimate_key', data);
      const est = await getEstimate(key);
      if (!res.created) return est;
      return finishEstimate(est);
    }

    function confirmedPatch(order, actor, method) {
      const amount = E.amountOf(order);
      return {
        st_status: ES.confirmed,
        st_snapshot: JSON.stringify(E.estimateContent(order)),
        st_amount_ex: String(amount.ex),
        st_amount_inc: String(amount.inc),
        st_confirmed_at: now().toISOString(),
        st_confirmed_by: users(actor),
        st_confirm_method: method,
        st_answer: '',
        st_answered_at: ''
      };
    }

    const activeEstimate = (est) => est && [ES.price, ES.draft, ES.confirmed].includes(text(est, 'st_status'));

    async function verifyOrder(order) {
      const current = await getOrder(idOf(order));
      if (!current || revOf(current) !== revOf(order)) {
        throw err('同期中に受注が更新されました。次回の同期で再確認します。', 'ST_CONFLICT');
      }
      return current;
    }

    function taskForEstimate(tasks, est, type) {
      return tasks.find((t) => text(t, 'st_estimate_key') === text(est, 'st_estimate_key') && text(t, 'st_task_type') === type) || null;
    }

    async function syncTasks(orderId, order, estimates, ctx, report) {
      let tasks = report.estimateTaskCache && report.estimateTaskCache.has(String(orderId))
        ? report.estimateTaskCache.get(String(orderId))
        : await tasksFor(orderId);
      if (report.estimateTaskCache) report.estimateTaskCache.delete(String(orderId));
      if (tasks.some((t) => text(t, 'st_pending_operation'))) {
        report.pending += 1;
        return;
      }
      const desired = new Map();
      const latest = estimates[estimates.length - 1];
      if (latest && order && E.isStore(order) && !E.terminalReason(order)
        && text(latest, 'st_personal_customer_id') === text(order, 'personal_customer_id')) {
        const st = text(latest, 'st_status');
        let type = '';
        if (st === ES.price) type = T.priceCheck;
        else if (st === ES.draft) type = T.estimateCreate;
        else if (st === ES.confirmed) {
          const contact = taskForEstimate(tasks, latest, T.estimateContact);
          type = contact && E.isClosed(contact) && text(contact, 'st_close_reason') === '連絡完了'
            ? T.estimateAnswer : T.estimateContact;
        } else if (st === ES.declined && text(latest, 'st_return_status') === '要確認') {
          type = T.returnCheck;
        }
        if (type) desired.set(text(latest, 'st_estimate_key'), type);
      }

      for (const t of tasks) {
        const key = text(t, 'st_estimate_key');
        if (desired.get(key) === text(t, 'st_task_type')) continue;
        if (!E.isActive(t)) continue;
        let reason = '見積りの状態変更';
        let status = S.cancel;
        if (!order || !E.isStore(order)) reason = '対象のA550受注を確認できません';
        else if (E.terminalReason(order)) {
          reason = E.terminalReason(order);
          status = reason === '受注取消' ? S.cancel : S.done;
        } else if (text(t, 'st_personal_customer_id') !== text(order, 'personal_customer_id')) reason = '顧客変更';
        else {
          const est = estimates.find((e) => text(e, 'st_estimate_key') === key);
          if (est) {
            const st = text(est, 'st_status');
            if (st === ES.approved) { reason = '見積り承認'; status = S.done; }
            else if (st === ES.declined) { reason = '見積り辞退'; status = S.done; }
            else if (st === ES.unnecessary) reason = '見積り不要';
            else if (st === ES.superseded) reason = '新しい見積り版へ移行';
            else if (st === ES.ended) { reason = '価格入力完了'; status = S.done; }
            else if ([ES.confirmed].includes(st) && text(t, 'st_task_type') === T.estimateCreate) {
              reason = '見積り確定'; status = S.done;
            } else if (st === ES.declined || (st === ES.declined)) reason = '見積り辞退';
            if (text(t, 'st_task_type') === T.returnCheck && text(est, 'st_return_status') !== '要確認') {
              reason = '返却確認済み'; status = S.done;
            }
          }
        }
        await mutate(t, order, closePatch(reason, status), { action: '自動終了', result: reason }, null);
        report.updated += 1;
      }

      for (const [key, type] of desired) {
        const est = estimates.find((e) => text(e, 'st_estimate_key') === key);
        const existing = taskForEstimate(tasks, est, type);
        if (!existing) {
          const res = await createTask(order, type, Number(text(est, 'st_version')), ctx, {
            st_task_key: `${key}:${type}`,
            st_estimate_key: key,
            st_personal_customer_id: text(est, 'st_personal_customer_id'),
            st_status: type === T.estimateAnswer ? S.answer : S.open
          });
          if (res.created) report.created += 1;
        } else if (E.isClosed(existing)) {
          await mutate(existing, order, {
            st_status: type === T.estimateAnswer ? S.answer : S.open,
            st_closed_at: '', st_closed_by: [], st_close_reason: '',
            st_hold_type: '', st_hold_reason: ''
          }, { action: '再開', result: '見積りの状態変更' }, null);
          report.updated += 1;
        } else if (text(existing, 'st_hold_type') === '手動' && text(existing, 'st_due_date') <= E.today(now())) {
          await mutate(existing, order, {
            st_status: type === T.estimateAnswer ? S.answer : (Number(text(existing, 'st_attempt_count')) > 0 ? S.retry : S.open),
            st_hold_type: '', st_hold_reason: ''
          }, { action: '再開', result: '再確認日' }, null);
          report.updated += 1;
        }
      }
    }

    async function reconcile(orderId, order, ctx, report, preloaded) {
      if (!enabled()) return;
      let estimates = preloaded ? sort(preloaded) : await estimatesFor(orderId);
      if (estimates.some((e) => text(e, 'st_pending_operation'))) {
        report.pending += 1;
        return;
      }
      let latest = estimates[estimates.length - 1] || null;
      const replace = (e) => {
        const idx = estimates.findIndex((x) => idOf(x) === idOf(e));
        if (idx >= 0) estimates[idx] = e; else estimates.push(e);
        latest = estimates[estimates.length - 1];
      };
      const auto = async (patch, action, result) => {
        if (order) await verifyOrder(order);
        const e = await changeEstimate(latest, order, patch, { action, result }, null);
        replace(e);
        report.updated += 1;
        return e;
      };
      const create = async (kind, reasons, initialContent) => {
        await verifyOrder(order);
        const e = await newEstimate(order, latest, kind, reasons, null, initialContent);
        replace(e);
        report.updated += 1;
        return e;
      };

      if (!order || !E.isStore(order) || E.terminalReason(order)) {
        if (latest && (activeEstimate(latest) || (text(latest, 'st_status') === ES.declined && text(latest, 'st_return_status') === '要確認'))) {
          // 受注が一時的に取得できない場合も、旧顧客への連絡を止める。
          if (!order || !E.isStore(order)) {
            await syncTasks(orderId, order, estimates, ctx, report);
            return;
          }
          await auto({ st_status: ES.ended, st_return_status: '' }, '自動終了', E.terminalReason(order));
        }
        await syncTasks(orderId, order, estimates, ctx, report);
        return;
      }

      const signals = E.estimateSignals(order);
      const detected = signals.explicit.length > 0 || signals.price;
      const kind = signals.explicit.length ? '見積り' : '価格確認';
      const reasons = [...signals.explicit, ...(signals.price ? ['価格未定'] : [])];

      if (latest && text(latest, 'st_personal_customer_id') !== text(order, 'personal_customer_id')) {
        const oldStatus = text(latest, 'st_status');
        const oldKind = text(latest, 'st_kind');
        if (oldStatus !== ES.superseded && oldStatus !== ES.ended) {
          await auto({ st_status: ES.superseded, st_return_status: '' }, '自動終了', '顧客変更');
        }
        if (detected || [ES.price, ES.draft, ES.confirmed, ES.approved].includes(oldStatus)) {
          await create(oldKind === '価格確認' && !signals.explicit.length ? '価格確認' : '見積り',
            ['顧客変更', ...reasons]);
        }
      }

      if (!latest) {
        if (detected && C.FEATURES.estimateAutoDetect) await create(kind, reasons);
      } else {
        const st = text(latest, 'st_status');
        if (st === ES.price) {
          if (signals.explicit.length && C.FEATURES.estimateAutoDetect) {
            await auto({
              st_kind: '見積り', st_status: ES.draft,
              st_detection: JSON.stringify(reasons)
            }, '見積り対象へ変更', signals.explicit.join('、'));
          } else if (E.priceInputComplete(order)) {
            await auto({ st_status: ES.ended }, '価格入力完了', '価格確認のみ終了');
          }
        } else if ([ES.confirmed, ES.approved].includes(st)) {
          const saved = E.parseJson(val(latest, 'st_snapshot'), null);
          const current = E.estimateContent(order);
          if (!E.sameEstimateContent(saved, current)) {
            const oldContent = saved;
            await auto({ st_status: ES.superseded }, '見積り改訂', '加工内容または金額の変更');
            await create('見積り', ['確定後の内容変更'], oldContent);
          }
        } else if ([ES.ended, ES.superseded].includes(st) && detected && C.FEATURES.estimateAutoDetect) {
          // 価格確認の終了後に新しい検出条件が生じた場合、または終了後に受注が戻った場合。
          await create(kind, reasons);
        } else if ([ES.unnecessary, ES.declined].includes(st) && C.FEATURES.estimateAutoDetect) {
          const previous = E.parseJson(val(latest, 'st_detection'), []);
          const newExplicit = signals.explicit.filter((s) => !previous.includes(s));
          const initial = E.parseJson(val(latest, 'st_initial_snapshot'), { rows: [] });
          const saved = E.parseJson(val(latest, 'st_snapshot'), null) || initial;
          const newUnconfirmed = E.estimateContent(order).rows.some((r) => r.unconfirmed
            && !(saved.rows || []).some((p) => p.id === r.id && p.unconfirmed));
          if (newExplicit.length || newUnconfirmed) {
            await create(newExplicit.length ? '見積り' : kind, reasons);
          }
        }
      }

      if (latest && text(latest, 'st_status') === ES.draft && C.FEATURES.estimateAutoConfirm
        && E.canAutoConfirmEstimate(latest, order)) {
        await auto(confirmedPatch(order, null, '自動'), '見積り確定', '自動確定');
      }

      // 前の版を旧版にした直後に中断した場合、次の版を補う。
      await syncTasks(orderId, order, estimates, ctx, report);
    }

    // 前の版を終了した後、新しい版の作成前に中断した場合の復旧用。
    async function reconcileWithRepair(orderId, order, ctx, report, preloaded) {
      if (!enabled()) return;
      let estimates = preloaded ? sort(preloaded) : await estimatesFor(orderId);
      const latest = estimates[estimates.length - 1];
      if (latest && !text(latest, 'st_pending_operation') && text(latest, 'st_status') === ES.superseded
        && order && E.isStore(order) && !E.terminalReason(order)) {
        const old = E.parseJson(val(latest, 'st_snapshot'), null);
        const customerChanged = text(latest, 'st_personal_customer_id') !== text(order, 'personal_customer_id');
        if (!customerChanged) {
          await verifyOrder(order);
          const e = await newEstimate(order, latest, '見積り', ['確定後の内容変更'], null, old || undefined);
          estimates = [...estimates, e];
        } else {
          const signals = E.estimateSignals(order);
          if (signals.explicit.length || signals.price || text(latest, 'st_kind') === '見積り') {
            await verifyOrder(order);
            const e = await newEstimate(order, latest,
              text(latest, 'st_kind') === '価格確認' && !signals.explicit.length ? '価格確認' : '見積り',
              ['顧客変更', ...signals.explicit, ...(signals.price ? ['価格未定'] : [])]);
            estimates = [...estimates, e];
          }
        }
      }
      return reconcile(orderId, order, ctx, report, estimates);
    }

    const emptyReport = () => ({ created: 0, updated: 0, pending: 0, errors: [], warnings: [] });

    async function refreshOrder(orderId, ctx) {
      const report = emptyReport();
      const order = await getOrder(orderId);
      await reconcileWithRepair(orderId, order, ctx, report);
      return report;
    }

    async function afterSaved(orderId, ctx) {
      try {
        await refreshOrder(orderId, ctx);
      } catch (e) {
        throw err('操作は保存されましたが、一覧の更新が完了していません。「更新」で再同期してください。' + messageOf(e), 'ST_SYNC_PENDING');
      }
    }

    async function checkedEstimate(key, expectedRevision) {
      requireEnabled();
      const est = await getEstimate(key);
      if (!est) throw err('見積りが見つかりません。');
      if (expectedRevision != null && revOf(est) !== String(expectedRevision)) {
        throw err('見積りが別の操作で更新されました。最新の内容を確認してください。', 'ST_CONFLICT');
      }
      if (text(est, 'st_pending_operation')) throw err('この見積りは保存未完了です。再試行してください。', 'ST_PENDING');
      const order = await getOrder(text(est, 'st_order_id'));
      if (!order || !E.isStore(order)) throw err('対象のA550受注を確認できません。');
      const terminal = E.terminalReason(order);
      if (terminal) throw err(`対象商品は${terminal}です。`, 'ST_CONFLICT');
      if (text(est, 'st_personal_customer_id') !== text(order, 'personal_customer_id')) {
        throw err('対象商品の顧客情報が変わりました。最新の内容を確認してください。', 'ST_CONFLICT');
      }
      const all = await estimatesFor(idOf(order));
      if (text(all[all.length - 1], 'st_estimate_key') !== key) throw err('新しい見積り版があります。', 'ST_CONFLICT');
      const tasks = await tasksFor(idOf(order));
      if (tasks.some((t) => text(t, 'st_pending_operation'))) throw err('この商品のタスクは保存未完了です。再試行してください。', 'ST_PENDING');
      return { est, order, tasks };
    }

    async function addEstimate(orderId, expectedOrderRevision) {
      requireEnabled();
      const ctx = await context();
      if (ctx.initialized !== '完了') throw err('初期移行の完了後に追加してください。');
      const order = await getOrder(orderId);
      if (!order || !E.isStore(order)) throw err('対象のA550受注を確認できません。');
      if (E.terminalReason(order)) throw err('納品済または取消の商品には追加できません。');
      if (expectedOrderRevision != null && revOf(order) !== String(expectedOrderRevision)) {
        throw err('受注が更新されました。再検索してください。', 'ST_CONFLICT');
      }
      const all = await estimatesFor(idOf(order));
      const latest = all[all.length - 1] || null;
      if (latest && text(latest, 'st_pending_operation')) throw err('この見積りは保存未完了です。', 'ST_PENDING');
      if (latest && activeEstimate(latest)) {
        if (text(latest, 'st_status') === ES.price) {
          const saved = await changeEstimate(latest, order, {
            st_kind: '見積り', st_status: ES.draft,
            st_detection: JSON.stringify(['手動追加', ...E.parseJson(val(latest, 'st_detection'), [])])
          }, { action: '見積り対象へ変更', result: '見積りが必要' }, ctx.user);
          await afterSaved(idOf(order), ctx);
          return saved;
        }
        throw err('この商品には進行中の見積りがあります。', 'ST_CONFLICT');
      }
      const saved = await newEstimate(order, latest, '見積り', ['手動追加'], ctx.user);
      await afterSaved(idOf(order), ctx);
      return saved;
    }

    async function confirmEstimate(key, revision, expectedOrderRevision) {
      const ctx = await context();
      const { est, order } = await checkedEstimate(key, revision);
      if (text(est, 'st_status') !== ES.draft) throw err('この見積りは確定できる状態ではありません。', 'ST_CONFLICT');
      if (!E.priceInputComplete(order)) throw err('すべての加工行の単価と数量を入力し、価格未定を解除してください。');
      if (expectedOrderRevision != null && revOf(order) !== String(expectedOrderRevision)) {
        throw err('表示後に受注が更新されました。最新の金額を確認してください。', 'ST_CONFLICT');
      }
      const saved = await changeEstimate(est, order, confirmedPatch(order, ctx.user, '手動'), {
        action: '見積り確定', result: `第${text(est, 'st_version')}版を確定`
      }, ctx.user);
      await afterSaved(idOf(order), ctx);
      return saved;
    }

    async function dismissEstimate(key, revision) {
      const ctx = await context();
      const { est, order } = await checkedEstimate(key, revision);
      if (!activeEstimate(est)) throw err('この見積りは終了しています。', 'ST_CONFLICT');
      const signals = E.estimateSignals(order);
      const reasons = [...new Set([...E.parseJson(val(est, 'st_detection'), []), ...signals.explicit, ...(signals.price ? ['価格未定'] : [])])];
      const saved = await changeEstimate(est, order, {
        st_status: ES.unnecessary,
        st_detection: JSON.stringify(reasons),
        st_snapshot: JSON.stringify(E.estimateContent(order))
      }, { action: '見積り不要', result: text(est, 'st_kind') === '価格確認' ? '価格確認不要' : '見積り不要' }, ctx.user);
      await afterSaved(idOf(order), ctx);
      return saved;
    }

    function assertConfirmedContent(est, order) {
      if (text(est, 'st_status') !== ES.confirmed) throw err('この見積りは確定済みの連絡対象ではありません。', 'ST_CONFLICT');
      const saved = E.parseJson(val(est, 'st_snapshot'), null);
      if (!E.sameEstimateContent(saved, E.estimateContent(order))) {
        throw err('見積り確定後に加工内容または金額が変わりました。最新の内容を確認してください。', 'ST_CONFLICT');
      }
    }

    async function answerEstimate(key, revision, answer, note) {
      const ctx = await context();
      const { est, order } = await checkedEstimate(key, revision);
      assertConfirmedContent(est, order);
      if (!['承認', '辞退'].includes(answer)) throw err('回答が不正です。');
      const content = E.str(note);
      if (content.length > 2000) throw err('備考は2000文字以内で入力してください。');
      const saved = await changeEstimate(est, order, {
        st_status: answer === '承認' ? ES.approved : ES.declined,
        st_answer: answer,
        st_answered_at: now().toISOString(),
        st_return_status: answer === '辞退' ? '要確認' : ''
      }, {
        action: '顧客回答', result: answer, answer,
        note: content
      }, ctx.user);
      await afterSaved(idOf(order), ctx);
      return saved;
    }

    async function resolveReturn(key, revision, result) {
      const ctx = await context();
      const { est, order } = await checkedEstimate(key, revision);
      if (text(est, 'st_status') !== ES.declined || text(est, 'st_return_status') !== '要確認') {
        throw err('返却確認の対象ではありません。');
      }
      if (!['返却が必要', '返却不要'].includes(result)) throw err('確認結果が不正です。');
      const saved = await changeEstimate(est, order, { st_return_status: result }, {
        action: '返却確認', result
      }, ctx.user);
      await afterSaved(idOf(order), ctx);
      return saved;
    }

    async function undoEstimate(key, revision) {
      const ctx = await context();
      const { est, order } = await checkedEstimate(key, revision);
      const rows = await fetchAll(A.history, `st_task_key = ${q(key)}`);
      const last = rows.sort((a, b) => Number(idOf(b)) - Number(idOf(a)))[0];
      if (!last || !['顧客回答', '見積り確定', '見積り不要', '返却確認'].includes(text(last, 'st_action'))) {
        throw err('取り消せる見積り操作がありません。', 'ST_CONFLICT');
      }
      if (ctx.role !== 'admin' && h.userCode(last, 'st_operator') !== String(ctx.user.code || '')) {
        throw err('他のスタッフの記録は管理者のみ訂正できます。', 'ST_FORBIDDEN');
      }
      if (text(last, 'st_action') === '見積り確定') {
        const tasks = await tasksFor(idOf(order));
        const contacted = tasks.some((t) => text(t, 'st_estimate_key') === key
          && [T.estimateContact, T.estimateAnswer].includes(text(t, 'st_task_type'))
          && Number(text(t, 'st_attempt_count')) > 0);
        if (contacted) throw err('連絡記録があるため、見積りの確定は取り消せません。', 'ST_CONFLICT');
      }
      const before = E.parseJson(val(last, 'st_before'), null);
      if (!before) throw err('訂正前の状態を読み取れません。');
      const patch = {};
      for (const k of ['st_status', 'st_snapshot', 'st_amount_ex', 'st_amount_inc', 'st_confirmed_at',
        'st_confirmed_by', 'st_confirm_method', 'st_answer', 'st_answered_at', 'st_return_status', 'st_detection']) {
        if (Object.prototype.hasOwnProperty.call(before, k)) patch[k] = before[k];
      }
      if (text(last, 'st_action') === '見積り確定') {
        // 取り消した内容を次回同期で自動確定しない。
        patch.st_initial_snapshot = JSON.stringify(E.estimateContent(order));
      }
      const saved = await changeEstimate(est, order, patch, {
        action: '取り消し', result: text(last, 'st_action') + 'の取り消し',
        corrects: text(last, 'st_history_key'), note: '誤登録の訂正'
      }, ctx.user);
      await afterSaved(idOf(order), ctx);
      return saved;
    }

    async function checkTask(task) {
      requireEnabled();
      const est = await getEstimate(text(task, 'st_estimate_key'));
      if (!est) throw err('見積りが見つかりません。');
      const checked = await checkedEstimate(text(est, 'st_estimate_key'), revOf(est));
      if (text(task, 'st_personal_customer_id') !== text(checked.order, 'personal_customer_id')) {
        throw err('対象商品の顧客情報が変わりました。', 'ST_CONFLICT');
      }
      return checked;
    }

    async function recordContact(taskId, expectedRevision, resultKey, operationId) {
      const ctx = await context();
      const task = await h.freshTask(taskId, expectedRevision);
      if (E.isClosed(task)) throw err('このタスクは終了しています。', 'ST_CONFLICT');
      const type = text(task, 'st_task_type');
      if (![T.estimateContact, T.estimateAnswer].includes(type)) throw err('このタスクには連絡結果を登録できません。');
      const { est, order } = await checkTask(task);
      assertConfirmedContent(est, order);
      const r = E.RESULTS[resultKey];
      if (!r) throw err('連絡結果が不正です。');
      let patch = h.contactPatch(h.stateOf(task), resultKey, ctx);
      if (type === T.estimateAnswer && r.success) {
        // 回答確認で連絡が取れても、承認・辞退がなければ回答待ちを続ける。
        patch = Object.assign(patch, {
          st_status: S.answer,
          st_due_date: E.addDays(E.today(now()), ctx.settings.estimateAnswerDays),
          st_closed_at: '', st_closed_by: [], st_close_reason: ''
        });
      }
      const saved = await mutate(task, order, patch, {
        action: '連絡', method: r.method, result: r.label,
        note: `見積り第${text(est, 'st_version')}版／税込${text(est, 'st_amount_inc')}円`
      }, ctx.user, operationId);
      await afterSaved(idOf(order), ctx);
      return saved;
    }

    // ---------- 価格入力 ----------

    function cancelledDoc(kind, r) {
      if (kind === 'delivery') return text(r, 'aggregation_status') === '取消' || text(r, 'invoice_status') === '取消';
      if (kind === 'invoice') return text(r, 'invoice_status') === '取消';
      if (kind === 'payment') return text(r, 'payment_status') === '取消';
      return false;
    }

    async function relatedDocuments(order) {
      const manage = text(order, 'manage_no');
      const reasons = [];
      if (!order || !E.isStore(order)) return ['対象のA550受注を確認できません'];
      if (E.terminalReason(order)) reasons.push(E.terminalReason(order));
      if (text(order, 'delivery_no')) reasons.push('納品番号があります');
      if (text(order, 'invoice_no')) reasons.push('請求番号があります');
      if (text(order, 'store_payment_status') !== '未入金') {
        reasons.push('入金状況：' + (text(order, 'store_payment_status') || '未確認'));
      }
      if (!manage) {
        reasons.push('管理番号がないため関連伝票を確認できません');
        return reasons;
      }
      const apps = [
        ['delivery', A.delivery, ['$id', 'delivery_no', 'delivery_detail', 'aggregation_status', 'invoice_status'], '納品書'],
        ['invoice', A.invoice, ['$id', 'invoice_no', 'invoice_detail', 'invoice_status'], '請求書'],
        ['payment', A.payment, ['$id', 'store_payment_no', 'store_payment_lines', 'payment_status'], '店舗入金']
      ];
      for (const [, app] of apps) {
        if (!Number.isInteger(Number(app)) || Number(app) <= 0) throw err('関連伝票を確認するアプリIDが設定されていません。', 'ST_CONFIG');
      }
      try {
        const same = await fetchAll(A.order, `manage_no = ${q(manage)}`, ['$id', 'manage_no']);
        if (same.some((o) => idOf(o) !== idOf(order))) reasons.push('同じ管理番号の受注があります');
        for (const [kind, app, fields, label] of apps) {
          let condition;
          if (kind === 'payment') {
            condition = `manage_no in (${q(manage)}) or order_record_id = ${Number(idOf(order))}`;
          } else {
            condition = `manage_no in (${q(manage)})`;
          }
          const rows = await fetchAll(app, condition, fields);
          for (const r of rows) {
            if (cancelledDoc(kind, r)) continue;
            const table = kind === 'delivery' ? 'delivery_detail' : kind === 'invoice' ? 'invoice_detail' : 'store_payment_lines';
            const lines = val(r, table);
            if (!Array.isArray(lines)) throw err(label + 'の明細を取得できませんでした。');
            const hit = lines.some((l) => text(l.value, 'manage_no') === manage
              || (kind === 'payment' && text(l.value, 'order_record_id') === idOf(order)));
            if (hit) {
              const no = text(r, kind === 'delivery' ? 'delivery_no' : kind === 'invoice' ? 'invoice_no' : 'store_payment_no') || idOf(r);
              reasons.push(`${label} ${no} があります`);
            }
          }
        }
      } catch (e) {
        throw err('関連伝票を確認できないため、価格を更新できません。' + messageOf(e), 'ST_RELATED_CHECK');
      }
      return [...new Set(reasons)];
    }

    function missingRows(order) {
      const rows = val(order, 'detail_table');
      if (!Array.isArray(rows)) return [];
      return rows.map((r, index) => ({
        id: String(r.id || ''), index,
        name: text(r.value, 'item_name') || text(r.value, 'item_code'),
        code: text(r.value, 'item_code'),
        qty: text(r.value, 'qty'),
        unitPrice: text(r.value, 'unit_price')
      })).filter((r) => r.unitPrice === '');
    }

    async function previewPrice(key) {
      requireEnabled();
      if (!C.FEATURES.priceUpdate) throw err('価格入力は無効です。', 'ST_DISABLED');
      await context();
      const { est, order } = await checkedEstimate(key);
      if (![ES.price, ES.draft].includes(text(est, 'st_status'))) throw err('この見積りでは価格を入力できません。');
      const reasons = await relatedDocuments(order);
      return { estimate: est, order, rows: missingRows(order), reasons };
    }

    function normalizePrice(v) {
      const s = E.str(v).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
      if (!/^\d+$/.test(s)) throw err('単価は1円以上の整数で入力してください。');
      const n = Number(s);
      if (!Number.isSafeInteger(n) || n <= 0 || n > 100000000) throw err('単価は1円以上の整数で入力してください。');
      return String(n);
    }

    function priceMatches(order, changes) {
      const rows = val(order, 'detail_table');
      if (!Array.isArray(rows)) return false;
      return changes.every((c) => {
        const r = rows.find((x) => String(x.id || '') === c.id);
        return r && text(r.value, 'unit_price') === c.price
          && !(Array.isArray(val(r.value, 'price_unconfirmed')) && val(r.value, 'price_unconfirmed').includes('価格未定'));
      });
    }

    function originalMatches(order, p) {
      return !!order && revOf(order) === p.orderRevision
        && E.sameEstimateContent(E.estimateContent(order), p.beforeContent);
    }

    async function releaseEstimate(est, op) {
      const current = await getEstimate(text(est, 'st_estimate_key'));
      if (!current || text(current, 'st_pending_operation') !== op) {
        throw err('見積りが別の操作で更新されました。', 'ST_CONFLICT');
      }
      await update(A.estimates, current, { st_pending_operation: '', st_pending_data: '' });
      return getEstimate(text(est, 'st_estimate_key'));
    }

    async function finishPrice(est, p, initialAttempt) {
      const op = text(est, 'st_pending_operation');
      await createUnique(A.history, 'st_history_key', p.history);
      let order = await getOrder(p.orderId);
      if (!initialAttempt) {
        const aborted = await findOne(A.history, 'st_history_key', p.history.st_history_key + ':aborted');
        if (aborted) {
          await releaseEstimate(est, op);
          throw err('価格を更新できませんでした。' + text(aborted, 'st_note'), 'ST_PRICE_BLOCKED');
        }
      }

      if (originalMatches(order, p)) {
        let reasons;
        try {
          reasons = await relatedDocuments(order);
          const again = await getOrder(p.orderId);
          if (!originalMatches(again, p)) reasons.push('確認中に受注が更新されました');
          order = again;
        } catch (e) {
          reasons = [messageOf(e)];
        }
        if (reasons.length) {
          return abortPrice(est, p, order, reasons.join('／'));
        }
        const rows = val(order, 'detail_table').map((r) => {
          const c = p.changes.find((x) => x.id === String(r.id || ''));
          return {
            id: String(r.id),
            value: c ? { unit_price: { value: c.price }, price_unconfirmed: { value: [] } } : {}
          };
        });
        try {
          await h.writeOrderPrice(p.orderId, p.orderRevision, rows);
        } catch (e) {
          const after = await getOrder(p.orderId).catch(() => null);
          if (!after || !priceMatches(after, p.changes)) {
            // 結果が不明な場合は保存未完了として残し、再試行で照合する。
            if (e && e.code === 'ST_CONFLICT') {
              return abortPrice(est, p, after, messageOf(e));
            }
            throw err('価格の保存結果を確認できませんでした。再試行してください。' + messageOf(e), 'ST_SAVE_FAILED');
          }
        }
        order = await getOrder(p.orderId);
      }

      if (!order || !priceMatches(order, p.changes)) {
        throw err('価格更新後の受注内容が一致しません。管理者がApp16を確認してください。', 'ST_CONFLICT');
      }
      const done = Object.assign({}, p.history, {
        st_history_key: p.history.st_history_key + ':done',
        st_action: '価格更新完了',
        st_result: '価格更新完了',
        st_performed_at: now().toISOString(),
        st_snapshot: JSON.stringify(E.snapshot(order))
      });
      const reasons = await relatedDocuments(order).catch((e) => [messageOf(e)]);
      if (reasons.length) done.st_note = (done.st_note ? done.st_note + '／' : '') + '更新後の確認：' + reasons.join('／');
      await createUnique(A.history, 'st_history_key', done);
      const released = await releaseEstimate(est, op);
      if (released && reasons.length) {
        Object.defineProperty(released, 'priceWarning', {
          value: '価格は保存しましたが、更新後の関連伝票を確認してください。' + reasons.join('／'),
          enumerable: false, configurable: true
        });
      }
      return released;
    }

    async function abortPrice(est, p, order, reason) {
      const aborted = Object.assign({}, p.history, {
        st_history_key: p.history.st_history_key + ':aborted',
        st_action: '価格更新中止',
        st_result: '価格は更新していません',
        st_performed_at: now().toISOString(),
        st_note: reason
      });
      await createUnique(A.history, 'st_history_key', aborted);
      await releaseEstimate(est, text(est, 'st_pending_operation'));
      throw err('価格を更新できませんでした。' + reason, 'ST_PRICE_BLOCKED');
    }

    async function updatePrices(key, estimateRevision, orderRevision, input) {
      requireEnabled();
      if (!C.FEATURES.priceUpdate) throw err('価格入力は無効です。', 'ST_DISABLED');
      const ctx = await context();
      const { est, order } = await checkedEstimate(key, estimateRevision);
      if (![ES.price, ES.draft].includes(text(est, 'st_status'))) throw err('この見積りでは価格を入力できません。');
      if (revOf(order) !== String(orderRevision)) throw err('受注が別の操作で更新されました。最新の内容を確認してください。', 'ST_CONFLICT');
      const missing = missingRows(order);
      const changes = [];
      for (const [id, value] of Object.entries(input || {})) {
        if (E.str(value) === '') continue;
        const row = missing.find((r) => r.id === String(id));
        if (!row || !row.id) throw err('単価が空欄の加工行だけを入力できます。');
        changes.push({ id: row.id, name: row.name, price: normalizePrice(value) });
      }
      if (!changes.length) throw err('単価を入力してください。');
      const allRows = val(order, 'detail_table');
      if (!Array.isArray(allRows) || allRows.some((r) => !r.id)) throw err('加工行のIDを確認できません。');
      const reasons = await relatedDocuments(order);
      if (reasons.length) throw err('価格を更新できません。' + reasons.join('／'), 'ST_PRICE_BLOCKED');

      const op = uid();
      const history = makeHistory(est, order, {
        action: '価格更新開始',
        result: changes.map((c) => `${c.name}：${c.price}円`).join('、'),
        note: 'App87から不足単価を入力'
      }, { orderRevision: revOf(order), content: E.estimateContent(order) }, { changes }, op, ctx.user);
      const p = {
        kind: 'price', orderId: idOf(order), orderRevision: revOf(order),
        beforeContent: E.estimateContent(order), changes: clone(changes), history
      };
      try {
        await update(A.estimates, est, { st_pending_operation: op, st_pending_data: JSON.stringify(p) });
      } catch (e) {
        const cur = await getEstimate(key).catch(() => null);
        if (!cur || text(cur, 'st_pending_operation') !== op) throw e;
      }
      const locked = await getEstimate(key);
      const saved = await finishPrice(locked, p, true);
      await afterSaved(idOf(order), ctx);
      return saved;
    }

    async function recoverEstimate(key) {
      requireEnabled();
      const ctx = await context();
      const est = await getEstimate(key);
      if (!est) throw err('見積りが見つかりません。');
      const saved = await finishEstimate(est);
      await afterSaved(text(est, 'st_order_id'), ctx);
      return saved;
    }

    async function cancelPriceUpdate(key) {
      requireEnabled();
      const ctx = await context();
      if (ctx.role !== 'admin') throw err('価格更新の中止は管理者のみ実行できます。', 'ST_FORBIDDEN');
      const est = await getEstimate(key);
      const p = est && E.parseJson(val(est, 'st_pending_data'), null);
      if (!p || p.kind !== 'price') throw err('中止できる価格更新がありません。');
      const order = await getOrder(p.orderId);
      if (order && priceMatches(order, p.changes)) {
        return recoverEstimate(key);
      }
      try {
        await abortPrice(est, p, order, '管理者が保存未完了の価格更新を中止しました');
      } catch (e) {
        if (e.code !== 'ST_PRICE_BLOCKED') throw e;
      }
      await afterSaved(p.orderId, ctx);
      return getEstimate(key);
    }

    async function searchOrders(query) {
      requireEnabled();
      await context();
      const term = E.str(query).toLowerCase();
      if (!term) return [];
      const orders = await fetchAll(A.order, 'customer_code = "A550"', h.ORDER_FIELDS);
      const estimates = await fetchAll(A.estimates, 'st_store_code = "A550"');
      return orders.filter((o) => !E.terminalReason(o) && [
        text(o, 'manage_no'), text(o, 'client_name'), text(o, 'personal_customer_id'), text(o, 'kimono_type')
      ].join(' ').toLowerCase().includes(term)).slice(0, 30).map((o) => {
        const list = sort(estimates.filter((e) => text(e, 'st_order_id') === idOf(o)));
        return { order: o, estimate: list[list.length - 1] || null };
      });
    }

    return {
      enabled, reconcile: reconcileWithRepair, refreshOrder, finishEstimate,
      addEstimate, confirmEstimate, dismissEstimate, answerEstimate, resolveReturn,
      undoEstimate, recordContact, checkTask, previewPrice, updatePrices,
      recoverEstimate, cancelPriceUpdate, searchOrders, relatedDocuments
    };
  }

  const api = { create, ES };
  root.AYANAS_StoreTasksEstimates = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
