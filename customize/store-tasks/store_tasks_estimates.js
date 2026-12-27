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
      mutate, createTask, closePatch, now, shortHistoryKey } = h;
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

    async function finishEstimate(est, justWritten) {
      const op = text(est, 'st_pending_operation');
      if (!op) return est;
      const p = E.parseJson(val(est, 'st_pending_data'), null);
      if (!p) throw err('見積りの保存未完了データを読み取れません。', 'ST_PENDING');
      if (p.kind === 'price') return finishPrice(est, p);
      await createUnique(A.history, 'st_history_key', p.history);
      const current = justWritten === true ? est : await getEstimate(text(est, 'st_estimate_key'));
      if (!current) throw err('見積りが見つかりません。');
      if (text(current, 'st_pending_operation') !== op) throw err('見積りが別の操作で更新されました。', 'ST_CONFLICT');
      try {
        return await h.updateSaved(A.estimates, current, Object.assign({}, p.patch, {
          st_pending_operation: '', st_pending_data: ''
        }), () => getEstimate(text(est, 'st_estimate_key')));
      } catch (e) {
        if (justWritten === true && e && e.code === 'ST_CONFLICT') {
          // 別の利用者が同じ保存未完了操作を完了した場合。
          const latest = await getEstimate(text(est, 'st_estimate_key'));
          if (latest && !text(latest, 'st_pending_operation')
            && Number(revOf(latest)) === Number(revOf(current)) + 1
            && Object.keys(p.patch || {}).every((k) => JSON.stringify(val(latest, k)) === JSON.stringify(p.patch[k]))) {
            return latest;
          }
        }
        throw e;
      }
    }

    async function changeEstimate(est, order, patch, info, actor) {
      if (text(est, 'st_pending_operation')) throw err('この見積りは保存未完了です。再試行してください。', 'ST_PENDING');
      const op = uid();
      const before = estState(est);
      const history = makeHistory(est, order, info, before, Object.assign({}, before, patch), op, actor);
      if (h.atomic()) {
        const finalPatch = Object.assign({}, patch, { st_pending_operation: '', st_pending_data: '' });
        let res;
        try {
          res = await h.bulkWrite([h.putItem(A.estimates, est, finalPatch), h.postItem(A.history, history)]);
        } catch (e) {
          const checked = await h.atomicResult([history], () => getEstimate(text(est, 'st_estimate_key'))).catch(() => null);
          if (checked && checked.saved && checked.current && !text(checked.current, 'st_pending_operation')) {
            return checked.current;
          }
          if (e && e.code === 'ST_CONFLICT') throw e;
          throw err('見積りを保存できませんでした。' + messageOf(e), 'ST_SAVE_FAILED');
        }
        return h.savedRecord(est, finalPatch, res[0]) || await getEstimate(text(est, 'st_estimate_key'));
      }
      const lock = {
        st_pending_operation: op,
        st_pending_data: JSON.stringify({ kind: 'estimate', history, patch })
      };
      let locked = null;
      try {
        const res = await update(A.estimates, est, lock);
        locked = h.savedRecord(est, lock, res);
      } catch (e) {
        const cur = await getEstimate(text(est, 'st_estimate_key')).catch(() => null);
        if (!cur || text(cur, 'st_pending_operation') !== op) throw e;
        locked = cur;
      }
      try {
        if (!locked) locked = await getEstimate(text(est, 'st_estimate_key'));
        return await finishEstimate(locked, true);
      } catch (e) {
        throw err('見積りを保存できませんでした。' + messageOf(e), 'ST_SAVE_FAILED');
      }
    }

    const INITIAL = '初期移行・要確認';
    const isInitial = (est) => !!est && text(est, 'st_origin') === INITIAL;
    function assertReviewed(est) {
      if (isInitial(est)) throw err('「初期移行・要確認」で過去の対応状況を先に確認してください。', 'ST_INITIAL');
    }

    async function newEstimate(order, previous, kind, reasons, actor, initialContent, initialMigration) {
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
        st_origin: initialMigration || (!actor && isInitial(previous)) ? INITIAL : '通常',
        st_initial_result: '',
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
      if (h.atomic()) {
        const finalData = Object.assign({}, data, { st_pending_operation: '', st_pending_data: '' });
        let res;
        try {
          res = await h.bulkWrite([h.postItem(A.estimates, finalData), h.postItem(A.history, history)]);
        } catch (e) {
          const checked = await h.atomicResult([history], () => getEstimate(key)).catch(() => null);
          if (checked && checked.current) return checked.current;
          throw e;
        }
        return h.savedRecord({ $id: { value: String(res[0].id) } }, finalData, res[0]) || await getEstimate(key);
      }
      const res = await createUnique(A.estimates, 'st_estimate_key', data);
      if (!res.created) return res.existing || getEstimate(key);
      const created = h.savedRecord({ $id: { value: String(res.id) } }, data, res);
      if (created) return finishEstimate(created, true);
      return finishEstimate(await getEstimate(key));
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
      if (!h.atomic()) return syncTasksInner(orderId, order, estimates, ctx, report, null);
      if (report.collector) return syncTasksInner(orderId, order, estimates, ctx, report, report.collector);
      const collector = [];
      const created = report.created, updated = report.updated;
      await syncTasksInner(orderId, order, estimates, ctx, report, collector);
      if (!collector.length) return;
      try {
        // 20件を超える場合は、タスクと履歴の組を分けずに分割する。
        for (let i = 0; i < collector.length; i += 10) {
          const part = collector.slice(i, i + 10);
          try {
            await h.flushCollector(part);
          } catch (e) {
            const checked = await h.atomicResult(part.map((x) => x.history), () => Promise.resolve(null)).catch(() => null);
            if (!checked || !checked.saved) throw e;
          }
        }
      } catch (e) {
        report.created = created;
        report.updated = updated;
        throw e;
      }
    }

    async function syncTasksInner(orderId, order, estimates, ctx, report, collector) {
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
          type = text(latest, 'st_initial_result') === '導入前に見積り連絡済み'
            || (contact && E.isClosed(contact) && text(contact, 'st_close_reason') === '連絡完了')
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
        await mutate(t, order, closePatch(reason, status), { action: '自動終了', result: reason }, null, null, collector);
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
            st_status: type === T.estimateAnswer ? S.answer : S.open,
            st_origin: isInitial(est) ? INITIAL : '通常'
          }, null, collector);
          if (res.created) report.created += 1;
        } else if (E.isClosed(existing)) {
          await mutate(existing, order, {
            st_status: type === T.estimateAnswer ? S.answer : S.open,
            st_closed_at: '', st_closed_by: [], st_close_reason: '',
            st_hold_type: '', st_hold_reason: '',
            ...(isInitial(est) || text(existing, 'st_origin') === INITIAL
              ? { st_origin: isInitial(est) ? INITIAL : '初期移行・確認済み' } : {})
          }, { action: '再開', result: '見積りの状態変更' }, null, null, collector);
          report.updated += 1;
        } else if ((text(existing, 'st_origin') === INITIAL) !== isInitial(est)) {
          const reviewed = !isInitial(est);
          let days = ctx.settings.estimateCreateDueDays;
          if (type === T.estimateContact || type === T.returnCheck) days = ctx.settings.estimateContactDueDays;
          if (type === T.estimateAnswer) days = ctx.settings.estimateAnswerDays;
          const patch = { st_origin: reviewed ? '初期移行・確認済み' : INITIAL };
          if (reviewed) {
            patch.st_due_date = type === T.estimateAnswer
              ? E.addDays(E.today(now()), days) : E.addDue(E.today(now()), days, ctx.settings);
            patch.st_last_result = text(est, 'st_initial_result');
          }
          await mutate(existing, order, patch, {
            action: '初期移行確認',
            result: reviewed ? (text(est, 'st_initial_result') || '対応が必要') : INITIAL
          }, reviewed ? ctx.user : null, null, collector);
          report.updated += 1;
        } else if (text(existing, 'st_hold_type') === '手動' && text(existing, 'st_due_date') <= E.today(now())) {
          await mutate(existing, order, {
            st_status: type === T.estimateAnswer ? S.answer : (Number(text(existing, 'st_attempt_count')) > 0 ? S.retry : S.open),
            st_hold_type: '', st_hold_reason: ''
          }, { action: '再開', result: '再確認日' }, null, null, collector);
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
        const e = await newEstimate(order, latest, kind, reasons, null, initialContent, !!report.initialEstimates);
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
          } else if (!isInitial(latest) && E.priceInputComplete(order)) {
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

      if (latest && !isInitial(latest) && text(latest, 'st_status') === ES.draft && C.FEATURES.estimateAutoConfirm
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
      const [order, estimates, tasks] = await Promise.all([
        getOrder(orderId), estimatesFor(orderId), tasksFor(orderId)
      ]);
      report.estimateTaskCache = new Map([[String(orderId), tasks]]);
      await reconcileWithRepair(orderId, order, ctx, report, estimates);
      return report;
    }

    async function afterSaved(orderId, ctx) {
      try {
        await refreshOrder(orderId, ctx);
      } catch (e) {
        throw err('操作は保存されましたが、一覧の更新が完了していません。「更新」で再同期してください。' + messageOf(e), 'ST_SYNC_PENDING');
      }
    }

    async function prefetchEstimate(key, orderId) {
      const promises = [
        getEstimate(key),
        orderId ? getOrder(orderId) : Promise.resolve(null),
        orderId ? estimatesFor(orderId) : Promise.resolve(null),
        orderId ? tasksFor(orderId) : Promise.resolve(null)
      ];
      for (const p of promises) p.catch(() => {});
      const est = await promises[0];
      if (!est) throw err('見積りが見つかりません。');
      const actual = text(est, 'st_order_id');
      const [order, all, tasks] = orderId && actual === String(orderId)
        ? await Promise.all(promises.slice(1))
        : await Promise.all([getOrder(actual), estimatesFor(actual), tasksFor(actual)]);
      return { est, order, all, tasks };
    }

    async function checkedEstimate(key, expectedRevision, prefetched) {
      requireEnabled();
      let est, order, all, tasks;
      if (prefetched) {
        ({ est, order, all, tasks } = await prefetched);
      } else {
        est = await getEstimate(key);
      }
      if (!est) throw err('見積りが見つかりません。');
      if (text(est, 'st_estimate_key') !== String(key)) throw err('見積りが見つかりません。');
      if (expectedRevision != null && revOf(est) !== String(expectedRevision)) {
        throw err('見積りが別の操作で更新されました。最新の内容を確認してください。', 'ST_CONFLICT');
      }
      if (text(est, 'st_pending_operation')) throw err('この見積りは保存未完了です。再試行してください。', 'ST_PENDING');
      if (!prefetched) {
        [order, all, tasks] = await Promise.all([
          getOrder(text(est, 'st_order_id')),
          estimatesFor(text(est, 'st_order_id')),
          tasksFor(text(est, 'st_order_id'))
        ]);
      }
      if (!order || !E.isStore(order)) throw err('対象のA550受注を確認できません。');
      const terminal = E.terminalReason(order);
      if (terminal) throw err(`対象商品は${terminal}です。`, 'ST_CONFLICT');
      if (text(est, 'st_personal_customer_id') !== text(order, 'personal_customer_id')) {
        throw err('対象商品の顧客情報が変わりました。最新の内容を確認してください。', 'ST_CONFLICT');
      }
      if (!all.length || text(all[all.length - 1], 'st_estimate_key') !== key) throw err('新しい見積り版があります。', 'ST_CONFLICT');
      if (tasks.some((t) => text(t, 'st_pending_operation'))) throw err('この商品のタスクは保存未完了です。再試行してください。', 'ST_PENDING');
      const result = { est, order, tasks, all };
      if (prefetched && (await prefetched).deferredTasks) result.deferredTasks = true;
      return result;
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
        assertReviewed(latest);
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
      assertReviewed(est);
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
      assertReviewed(est);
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
      if (!last || !['顧客回答', '見積り確定', '見積り不要', '返却確認', '初期移行確認'].includes(text(last, 'st_action'))) {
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
      if (text(last, 'st_action') === '初期移行確認') {
        const tasks = await tasksFor(idOf(order));
        const contacted = tasks.some((t) => text(t, 'st_estimate_key') === key
          && Number(text(t, 'st_attempt_count')) > 0);
        if (contacted) throw err('連絡記録があるため、初期移行の確認は取り消せません。', 'ST_CONFLICT');
      }
      const before = E.parseJson(val(last, 'st_before'), null);
      if (!before) throw err('訂正前の状態を読み取れません。');
      const patch = {};
      const undoInitial = text(last, 'st_action') === '初期移行確認'
        ? ['st_origin', 'st_initial_result', 'st_kind', 'st_initial_snapshot'] : [];
      for (const k of [...undoInitial, 'st_status', 'st_snapshot', 'st_amount_ex', 'st_amount_inc', 'st_confirmed_at',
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

    async function checkTask(task, prefetched) {
      requireEnabled();
      const checked = await checkedEstimate(text(task, 'st_estimate_key'), null,
        prefetched || prefetchEstimate(text(task, 'st_estimate_key'), text(task, 'st_order_id')));
      if (text(task, 'st_personal_customer_id') !== text(checked.order, 'personal_customer_id')) {
        throw err('対象商品の顧客情報が変わりました。', 'ST_CONFLICT');
      }
      return checked;
    }

    async function recordContact(taskId, expectedRevision, resultKey, operationId, prepared) {
      const [ctx, task] = prepared ? [prepared.ctx, prepared.task]
        : await Promise.all([context(), h.freshTask(taskId, expectedRevision)]);
      if (E.isClosed(task)) throw err('このタスクは終了しています。', 'ST_CONFLICT');
      const type = text(task, 'st_task_type');
      if (![T.estimateContact, T.estimateAnswer].includes(type)) throw err('このタスクには連絡結果を登録できません。');
      const { est, order, tasks, all } = await checkTask(task, prepared && prepared.prefetched);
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
      const info = {
        action: '連絡', method: r.method, result: r.label,
        note: `見積り第${text(est, 'st_version')}版／税込${text(est, 'st_amount_inc')}円`
      };
      if (h.atomic()) {
        const collector = [];
        const planned = await mutate(task, order, patch, info, ctx.user, operationId, collector);
        const report = emptyReport();
        report.collector = collector;
        report.estimateTaskCache = new Map([[String(idOf(order)), tasks.map((t) => idOf(t) === idOf(planned) ? planned : t)]]);
        await syncTasks(idOf(order), order, all, ctx, report);
        const updatedIds = collector.flatMap((x) => x.requests)
          .filter((x) => x.method === 'PUT').map((x) => String(x.payload.app) + ':' + String(x.payload.id));
        const count = collector.reduce((n, x) => n + x.requests.length, 0);
        if (count <= 20 && new Set(updatedIds).size === updatedIds.length) {
          try {
            await h.flushCollector(collector);
            const changedTasks = collector.map((x) => x.record);
            if (changedTasks.every((t) => idOf(t) && revOf(t))) {
              Object.defineProperty(planned, 'viewTasks', { value: changedTasks, enumerable: false, configurable: true });
            }
            return planned;
          } catch (e) {
            const checked = await h.atomicResult(collector.map((x) => x.history), () => getTask(idOf(task))).catch(() => null);
            if (checked && checked.saved && checked.current) return checked.current;
            if (e && e.code === 'ST_CONFLICT') throw e;
            throw err('保存できませんでした。' + messageOf(e), 'ST_SAVE_FAILED');
          }
        }
      }
      const saved = await mutate(task, order, patch, info, ctx.user, operationId);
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

    async function relatedDocuments(order, sharedOrders) {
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
        const [same, ...documents] = await Promise.all([
          sharedOrders ? sharedOrders.then((rows) => rows.filter((o) => text(o, 'manage_no') === manage))
            : fetchAll(A.order, `manage_no = ${q(manage)}`, ['$id', 'manage_no']),
          ...apps.map(([kind, app, fields]) => {
            const condition = kind === 'payment'
              ? `manage_no in (${q(manage)}) or order_record_id in (${Number(idOf(order))})`
              : `manage_no in (${q(manage)})`;
            return fetchAll(app, condition, fields);
          })
        ]);
        if (same.some((o) => idOf(o) !== idOf(order))) reasons.push('同じ管理番号の受注があります');
        for (const [index, [kind, , , label]] of apps.entries()) {
          const rows = documents[index];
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

    // 同じ受注と、同じ管理番号の受注を一度に取得する。
    function sharedPriceOrders(orderId, manage) {
      if (!manage || !/^\d+$/.test(String(orderId))) return null;
      return fetchAll(A.order, `$id = ${String(orderId)} or manage_no = ${q(manage)}`);
    }

    function orderFromShared(rows, orderId) {
      return rows.find((o) => idOf(o) === String(orderId)) || null;
    }

    async function prefetchPriceEstimate(key, orderId, sharedOrders) {
      const promises = [
        sharedOrders ? sharedOrders.then((rows) => orderFromShared(rows, orderId)) : getOrder(orderId),
        estimatesFor(orderId),
        tasksFor(orderId)
      ];
      for (const p of promises) p.catch(() => {});
      const [order, all, tasks] = await Promise.all(promises);
      const found = all.filter((e) => text(e, 'st_estimate_key') === String(key));
      if (found.length > 1) throw err('重複するデータを検出しました。');
      if (found.length === 1) return { est: found[0], order, all, tasks };
      // 表示後に見積りの対象が変わっていた場合は、見積りキーから取得し直す。
      return prefetchEstimate(key, '');
    }

    function startPriceReads(key, hint, deferTasks) {
      const contextPromise = context();
      const orderId = hint && hint.order ? idOf(hint.order) : '';
      const sharedOrders = orderId ? sharedPriceOrders(orderId, text(hint.order, 'manage_no')) : null;
      if (sharedOrders) sharedOrders.catch(() => {});
      const deferred = !!(deferTasks && sharedOrders);
      // 保存開始時の同時取得を6件に抑え、タスクは保存開始後の確認と同時に取得する。
      const deferredEstimate = async () => {
        const [order, all] = await Promise.all([
          sharedOrders.then((rows) => orderFromShared(rows, orderId)),
          estimatesFor(orderId)
        ]);
        const found = all.filter((e) => text(e, 'st_estimate_key') === String(key));
        if (found.length > 1) throw err('重複するデータを検出しました。');
        if (found.length === 1) return { est: found[0], order, all, tasks: [], deferredTasks: true };
        return prefetchEstimate(key, '');
      };
      const estimatePromise = deferred ? deferredEstimate()
        : orderId ? prefetchPriceEstimate(key, orderId, sharedOrders) : getEstimate(key);
      const relatedPromise = orderId ? relatedDocuments(hint.order, sharedOrders) : null;
      for (const p of [contextPromise, estimatePromise, relatedPromise]) if (p) p.catch(() => {});
      return { contextPromise, estimatePromise, relatedPromise, orderId };
    }

    async function readPriceEstimate(key, revision, reads) {
      const ctx = await reads.contextPromise;
      let checked;
      if (reads.orderId) checked = await checkedEstimate(key, revision, reads.estimatePromise);
      else {
        // 画面からの指定がない場合も、権限確認と見積りの取得は同時に開始している。
        const est = await reads.estimatePromise;
        if (!est) throw err('見積りが見つかりません。');
        if (revision != null && revOf(est) !== String(revision)) {
          throw err('見積りが別の操作で更新されました。最新の内容を確認してください。', 'ST_CONFLICT');
        }
        if (text(est, 'st_pending_operation')) throw err('この見積りは保存未完了です。再試行してください。', 'ST_PENDING');
        const [order, all, tasks] = await Promise.all([
          getOrder(text(est, 'st_order_id')), estimatesFor(text(est, 'st_order_id')), tasksFor(text(est, 'st_order_id'))
        ]);
        checked = await checkedEstimate(key, revision, Promise.resolve({ est, order, all, tasks }));
      }
      return Object.assign({ ctx }, checked);
    }

    async function initialPriceReasons(order, reads) {
      if (reads.relatedPromise && reads.orderId === idOf(order) && reads.hintRevision === revOf(order)) {
        return reads.relatedPromise;
      }
      return relatedDocuments(order);
    }

    async function previewPrice(key, hint) {
      requireEnabled();
      if (!C.FEATURES.priceUpdate) throw err('価格入力は無効です。', 'ST_DISABLED');
      const reads = startPriceReads(key, hint);
      reads.hintRevision = hint && hint.order ? revOf(hint.order) : '';
      const { est, order } = await readPriceEstimate(key, null, reads);
      assertReviewed(est);
      if (![ES.price, ES.draft].includes(text(est, 'st_status'))) throw err('この見積りでは価格を入力できません。');
      const reasons = await initialPriceReasons(order, reads);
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

    async function releaseEstimate(est, op, justWritten, extra) {
      const current = justWritten === true ? est : await getEstimate(text(est, 'st_estimate_key'));
      if (!current || text(current, 'st_pending_operation') !== op) {
        throw err('見積りが別の操作で更新されました。', 'ST_CONFLICT');
      }
      return h.updateSaved(A.estimates, current, Object.assign({}, extra || {}, {
        st_pending_operation: '', st_pending_data: ''
      }), () => getEstimate(text(est, 'st_estimate_key')));
    }

    function priceRows(order, p) {
      return val(order, 'detail_table').map((r) => {
        const c = p.changes.find((x) => x.id === String(r.id || ''));
        return {
          id: String(r.id),
          value: c ? { unit_price: { value: c.price }, price_unconfirmed: { value: [] } } : {}
        };
      });
    }

    function expectedPriceContent(p) {
      const content = clone(p.beforeContent);
      for (const r of content.rows) {
        const c = p.changes.find((x) => x.id === r.id);
        if (c) {
          r.unitPrice = c.price;
          r.unconfirmed = false;
        }
      }
      return content;
    }

    function completionHistory(p, order, reasons) {
      const done = Object.assign({}, p.history, {
        st_history_key: p.history.st_history_key + ':done',
        st_action: '価格更新完了',
        st_result: '価格更新完了',
        st_performed_at: now().toISOString(),
        st_snapshot: JSON.stringify(E.snapshot(order))
      });
      if (reasons.length) done.st_note = (done.st_note ? done.st_note + '／' : '') + '更新後の確認：' + reasons.join('／');
      return done;
    }

    // App21の法人入金は請求書に紐づく。取消済み請求書への入金も復旧時に確認する。
    async function corporatePayments(order, required) {
      if (!A.corporatePayment && !required) return [];
      const manage = text(order, 'manage_no');
      const invoices = manage ? await fetchAll(A.invoice, `manage_no in (${q(manage)})`, ['$id', 'invoice_no', 'invoice_detail']) : [];
      const numbers = new Set();
      const ids = new Set();
      if (text(order, 'invoice_no')) numbers.add(text(order, 'invoice_no'));
      for (const inv of invoices) {
        if (text(inv, 'invoice_no')) numbers.add(text(inv, 'invoice_no'));
        ids.add(Number(idOf(inv)));
      }
      if (text(order, 'invoice_no')) {
        const direct = await fetchAll(A.invoice, `invoice_no = ${q(text(order, 'invoice_no'))}`, ['$id', 'invoice_no']);
        for (const inv of direct) ids.add(Number(idOf(inv)));
      }
      if (!numbers.size && !ids.size) return [];
      if (!A.corporatePayment) return ['法人入金を確認するアプリIDが設定されていません'];
      const conditions = [];
      if (numbers.size) conditions.push(`invoice_no in (${[...numbers].map(q).join(',')})`);
      if (ids.size) conditions.push(`invoice_record_id in (${[...ids].join(',')})`);
      const payments = await fetchAll(A.corporatePayment, conditions.join(' or '),
        ['$id', 'payment_no', 'payment_allocation', 'payment_record_status']);
      const out = [];
      for (const pay of payments) {
        if (text(pay, 'payment_record_status') === '取消') continue;
        const lines = val(pay, 'payment_allocation');
        if (!Array.isArray(lines)) throw err('法人入金の明細を取得できませんでした。');
        if (lines.some((l) => numbers.has(text(l.value, 'invoice_no'))
          || (text(l.value, 'invoice_record_id') !== '' && ids.has(Number(text(l.value, 'invoice_record_id')))))) {
          out.push(`法人入金 ${text(pay, 'payment_no') || idOf(pay)} があります`);
        }
      }
      return out;
    }

    async function inspectPriceRecovery(est, p) {
      const result = { order: null, state: 'unknown', reasons: [], history: [], safe: false };
      const reasons = result.reasons;
      if (!p || !p.history || !Array.isArray(p.changes) || !p.changes.length || !p.beforeContent
        || !Array.isArray(p.beforeContent.rows) || !p.orderId) {
        reasons.push('保存未完了の価格更新データを読み取れません');
        return result;
      }
      try {
        const key = p.history.st_history_key;
        const [order, history] = await Promise.all([
          getOrder(p.orderId),
          fetchAll(A.history, `st_history_key in (${[key, key + ':done', key + ':aborted'].map(q).join(',')})`)
        ]);
        result.order = order;
        result.history = history;
        const aborted = history.find((x) => text(x, 'st_history_key') === shortHistoryKey(key + ':aborted'));
        const done = history.find((x) => text(x, 'st_history_key') === shortHistoryKey(key + ':done'));
        if (!order) {
          reasons.push('対象の受注が見つかりません');
          return result;
        }
        const originalManage = E.str(p.history.st_manage_no);
        if (text(order, 'manage_no') !== originalManage) reasons.push('管理番号が変更されています');
        if (text(order, 'personal_customer_id') !== E.str(p.beforeContent.personalCustomerId)
          || text(est, 'st_personal_customer_id') !== text(order, 'personal_customer_id')) {
          reasons.push('対象商品の顧客情報が変更されています');
        }
        if (![ES.price, ES.draft].includes(text(est, 'st_status'))) reasons.push('見積りの状態が変更されています');

        if (originalMatches(order, p)) {
          result.state = 'unapplied';
          if (!C.FEATURES.priceUpdate) reasons.push('価格入力が無効です');
          if (done) reasons.push('価格更新完了の履歴がありますが、受注の単価は更新前のままです');
          for (const c of p.changes) {
            const row = (val(order, 'detail_table') || []).find((r) => String(r.id || '') === c.id);
            if (!row || text(row.value, 'unit_price') !== '') reasons.push('入力対象の加工行が単価空欄ではありません');
          }
        } else if (priceMatches(order, p.changes)
          && E.sameEstimateContent(E.estimateContent(order), expectedPriceContent(p))) {
          result.state = 'applied';
          if (aborted) reasons.push('価格更新中止の履歴がありますが、受注に単価が保存されています');
        } else {
          reasons.push('最新の単価または加工内容が、保存開始時および入力した内容と一致しません');
        }

        const [related, corporate] = await Promise.all([relatedDocuments(order), corporatePayments(order, true)]);
        reasons.push(...related, ...corporate);
        if (originalManage && text(order, 'manage_no') !== originalManage) {
          const oldOrder = Object.assign({}, order, { manage_no: { value: originalManage } });
          reasons.push(...await relatedDocuments(oldOrder), ...await corporatePayments(oldOrder, true));
        }
        // 関連伝票の確認中に受注が変わっていないことを確認する。
        const again = await getOrder(p.orderId);
        if (!again || revOf(again) !== revOf(order)) {
          reasons.push('確認中に受注が更新されました');
          result.order = again;
        }
        result.aborted = aborted || null;
      } catch (e) {
        reasons.push('最新の価格・関連伝票・入金状況を確認できませんでした。' + messageOf(e));
      }
      result.reasons = [...new Set(reasons)];
      result.safe = result.reasons.length === 0 && ['unapplied', 'applied'].includes(result.state);
      return result;
    }

    async function holdPrice(est, p, inspection) {
      const op = text(est, 'st_pending_operation');
      const reason = inspection.reasons.join('／') || '安全性を確認できません';
      const current = await getEstimate(text(est, 'st_estimate_key'));
      if (!current || text(current, 'st_pending_operation') !== op) {
        throw err('見積りが別の操作で更新されました。', 'ST_CONFLICT');
      }
      const stored = E.parseJson(val(current, 'st_pending_data'), null) || p;
      const review = {
        required: true,
        at: now().toISOString(),
        reasons: inspection.reasons.length ? inspection.reasons : [reason],
        state: inspection.state,
        orderRevision: inspection.order ? revOf(inspection.order) : '',
        content: inspection.order ? E.estimateContent(inspection.order) : null,
        paymentStatus: inspection.order ? text(inspection.order, 'store_payment_status') : ''
      };
      const next = Object.assign({}, stored, { review });
      try {
        await update(A.estimates, current, { st_pending_data: JSON.stringify(next) });
      } catch (e) {
        throw err('価格更新の安全性を確認できません。管理者に確認してください。' + reason + '／' + messageOf(e), 'ST_ADMIN_REVIEW');
      }
      if (p && p.history && p.history.st_history_key) {
        const history = Object.assign({}, p.history, {
          st_history_key: p.history.st_history_key + ':review:' + uid(),
          st_action: '価格更新の管理者確認待ち',
          st_result: '管理者確認待ち',
          st_performed_at: now().toISOString(),
          st_operator: [],
          st_snapshot: JSON.stringify(E.snapshot(inspection.order)),
          st_after: JSON.stringify(review),
          st_note: reason
        });
        try { await createUnique(A.history, 'st_history_key', history); }
        catch (e) {
          throw err('価格更新は管理者の確認待ちです。' + reason + '／履歴を保存できませんでした。' + messageOf(e), 'ST_ADMIN_REVIEW');
        }
      }
      throw err('価格更新は管理者の確認待ちです。' + reason, 'ST_ADMIN_REVIEW');
    }

    async function recoverPrice(est, p, adminRetry) {
      const op = text(est, 'st_pending_operation');
      if (p.review && p.review.required && !adminRetry) {
        throw err('価格更新は管理者の確認待ちです。' + (p.review.reasons || []).join('／'), 'ST_ADMIN_REVIEW');
      }
      let inspection = await inspectPriceRecovery(est, p);
      if (!inspection.safe) return holdPrice(est, p, inspection);
      let order = inspection.order;

      if (inspection.aborted) {
        await releaseEstimate(est, op, true);
        throw err('価格を更新できませんでした。' + text(inspection.aborted, 'st_note'), 'ST_PRICE_BLOCKED');
      }

      // 開始履歴が未保存なら補う。
      if (!inspection.history.some((x) => text(x, 'st_history_key') === shortHistoryKey(p.history.st_history_key))) {
        await createUnique(A.history, 'st_history_key', p.history);
      }

      if (inspection.state === 'unapplied') {
        // 管理者確認待ちへの変更など、別の操作がないことを書き込み前に確認する。
        const current = await getEstimate(text(est, 'st_estimate_key'));
        if (!current || text(current, 'st_pending_operation') !== op || revOf(current) !== revOf(est)) {
          throw err('見積りが別の操作で更新されました。', 'ST_CONFLICT');
        }
        try {
          await h.writeOrderPrice(p.orderId, p.orderRevision, priceRows(order, p));
        } catch (e) {
          const after = await inspectPriceRecovery(est, p);
          if (!after.safe || after.state !== 'applied') {
            after.reasons = [...new Set([...after.reasons, '復旧時の価格保存結果：' + messageOf(e)])];
            return holdPrice(est, p, after);
          }
        }
        inspection = await inspectPriceRecovery(est, p);
        if (!inspection.safe || inspection.state !== 'applied') {
          if (inspection.state !== 'applied' && !inspection.reasons.length) inspection.reasons.push('復旧後の価格を確認できません');
          return holdPrice(est, p, inspection);
        }
        order = inspection.order;
      }

      await createUnique(A.history, 'st_history_key', completionHistory(p, order, []));
      return releaseEstimate(est, op, true);
    }

    async function finishPrice(est, p, initialAttempt, knownOrder, adminRetry, prepared) {
      if (!initialAttempt) return recoverPrice(est, p, adminRetry);
      const op = text(est, 'st_pending_operation');
      if (!prepared) await createUnique(A.history, 'st_history_key', p.history);
      // 開始時に確認した受注のリビジョンを指定して書き込む。
      // その間に受注が変わっていれば、kintoneが更新を拒否する。
      let order = knownOrder || await getOrder(p.orderId);
      let written = null;

      if (originalMatches(order, p)) {
        let reasons;
        let taskError = null;
        const taskRead = prepared && prepared.deferredTasks
          ? tasksFor(p.orderId).then((rows) => { prepared.tasks = rows; prepared.tasksLoaded = true; }, (e) => { taskError = e || new Error('タスクを取得できませんでした。'); })
          : Promise.resolve();
        try {
          reasons = await relatedDocuments(order);
        } catch (e) {
          reasons = [messageOf(e)];
        }
        await taskRead;
        if (taskError) {
          reasons = [...reasons, 'タスクを確認できないため、価格を更新できません。' + messageOf(taskError)];
        } else if (prepared && prepared.deferredTasks && prepared.tasks.some((t) => text(t, 'st_pending_operation'))) {
          reasons = [...reasons, 'この商品のタスクは保存未完了です。再試行してください。'];
        }
        if (reasons.length) {
          return abortPrice(est, p, order, reasons.join('／'), true);
        }
        try {
          written = await h.writeOrderPrice(p.orderId, p.orderRevision, priceRows(order, p));
        } catch (e) {
          const after = await getOrder(p.orderId).catch(() => null);
          if (!after || !priceMatches(after, p.changes)) {
            // 結果が不明な場合は保存未完了として残し、再試行で照合する。
            if (e && e.code === 'ST_CONFLICT') {
              return abortPrice(est, p, after, messageOf(e), true);
            }
            throw err('価格の保存結果を確認できませんでした。再試行してください。' + messageOf(e), 'ST_SAVE_FAILED');
          }
        }
        // 保存された実際の単価と計算金額を読み取る。
        const beforeWrite = order;
        const sharedOrders = sharedPriceOrders(p.orderId, text(beforeWrite, 'manage_no'));
        const [actual, checked] = await Promise.all([
          sharedOrders ? sharedOrders.then((rows) => orderFromShared(rows, p.orderId)) : getOrder(p.orderId),
          relatedDocuments(beforeWrite, sharedOrders).then((r) => ({ reasons: r }), (e) => ({ reasons: [messageOf(e)] }))
        ]);
        order = actual;
        if (!order || !priceMatches(order, p.changes)) {
          throw err('価格更新後の受注内容が一致しません。管理者がApp16を確認してください。', 'ST_CONFLICT');
        }
        let afterReasons = checked.reasons;
        if (text(order, 'manage_no') !== text(beforeWrite, 'manage_no')
          || text(order, 'delivery_no') || text(order, 'invoice_no')
          || text(order, 'store_payment_status') !== '未入金'
          || !E.isStore(order) || E.terminalReason(order)) {
          afterReasons = [...new Set([...afterReasons, ...await relatedDocuments(order).catch((e) => [messageOf(e)])])];
        }
        if (!E.sameEstimateContent(E.estimateContent(order), expectedPriceContent(p))) {
          return holdPrice(est, p, await inspectPriceRecovery(est, p));
        }
        if (written && written.revision != null && String(written.revision) !== revOf(order)) {
          // 保存後に別の更新があった場合も、実際に読み取った内容で判断する。
          afterReasons = [...new Set([...afterReasons, ...await relatedDocuments(order).catch((e) => [messageOf(e)])])];
        }
        if (prepared) {
          const combined = await completePriceWithTasks(est, p, order, afterReasons, prepared);
          if (combined) return combined;
        }
        return completeInitialPrice(est, p, order, afterReasons);
      }

      // 開始後に受注が変わっていた場合は、復旧と同じ確認を行う。
      return recoverPrice(est, p, false);
    }

    async function completeInitialPrice(est, p, order, reasons) {
      await createUnique(A.history, 'st_history_key', completionHistory(p, order, reasons));
      // 更新後に関連伝票が見つかった場合は、自動確定せずスタッフの確認を待つ。
      const extra = reasons.length ? { st_initial_snapshot: JSON.stringify(E.estimateContent(order)) } : {};
      const released = await releaseEstimate(est, text(est, 'st_pending_operation'), true, extra);
      if (released) {
        Object.defineProperty(released, 'savedOrder', { value: order, enumerable: false, configurable: true });
        if (reasons.length) {
          Object.defineProperty(released, 'priceWarning', {
            value: '価格は保存しましたが、更新後の関連伝票を確認してください。' + reasons.join('／'),
            enumerable: false, configurable: true
          });
        }
      }
      return released;
    }

    // 価格更新の完了、見積りの自動確定、関連タスクの更新を一つのトランザクションで保存する。
    async function completePriceWithTasks(est, p, order, reasons, prepared) {
      if (!order || !E.isStore(order) || E.terminalReason(order)
        || text(est, 'st_personal_customer_id') !== text(order, 'personal_customer_id')) return null;
      if (prepared.tasks.some((t) => text(t, 'st_pending_operation'))) return null;
      const all = sort(prepared.all);
      if (!all.length || idOf(all[all.length - 1]) !== idOf(est)) return null;

      let patch = Object.assign({ st_pending_operation: '', st_pending_data: '' },
        reasons.length ? { st_initial_snapshot: JSON.stringify(E.estimateContent(order)) } : {});
      let current = Object.assign({}, est, pack(patch));
      const histories = [completionHistory(p, order, reasons)];
      const plan = (next, action, result) => {
        const before = estState(current);
        histories.push(makeHistory(current, order, { action, result }, before, Object.assign({}, before, next), uid(), null));
        patch = Object.assign({}, patch, next);
        current = Object.assign({}, current, pack(next));
      };
      const signals = E.estimateSignals(order);
      if (text(current, 'st_status') === ES.price) {
        if (signals.explicit.length && C.FEATURES.estimateAutoDetect) {
          plan({
            st_kind: '見積り', st_status: ES.draft,
            st_detection: JSON.stringify([...signals.explicit, ...(signals.price ? ['価格未定'] : [])])
          }, '見積り対象へ変更', signals.explicit.join('、'));
        } else if (!isInitial(current) && E.priceInputComplete(order)) {
          plan({ st_status: ES.ended }, '価格入力完了', '価格確認のみ終了');
        }
      }
      if (!isInitial(current) && text(current, 'st_status') === ES.draft && C.FEATURES.estimateAutoConfirm
        && E.canAutoConfirmEstimate(current, order)) {
        plan(confirmedPatch(order, null, '自動'), '見積り確定', '自動確定');
      }

      const collector = [];
      const report = emptyReport();
      report.collector = collector;
      report.estimateTaskCache = new Map([[String(idOf(order)), prepared.tasks]]);
      const estimates = all.map((e) => idOf(e) === idOf(est) ? current : e);
      await syncTasks(idOf(order), order, estimates, prepared.ctx, report);
      const prefix = [h.putItem(A.estimates, est, patch), ...histories.map((x) => h.postItem(A.history, x))];
      const count = prefix.length + collector.reduce((n, x) => n + x.requests.length, 0);
      if (count > 20) return null;

      let saved;
      try {
        const results = await h.flushCollector(collector, prefix);
        saved = h.savedRecord(est, patch, results[0]) || await getEstimate(text(est, 'st_estimate_key'));
      } catch (e) {
        const checked = await h.atomicResult([...histories, ...collector.map((x) => x.history)],
          () => getEstimate(text(est, 'st_estimate_key'))).catch(() => null);
        if (!checked || !checked.saved || !checked.current || text(checked.current, 'st_pending_operation')) {
          throw err('価格の保存後、見積りの更新を完了できませんでした。再試行してください。' + messageOf(e), 'ST_SAVE_FAILED');
        }
        saved = checked.current;
      }
      Object.defineProperty(saved, 'savedOrder', { value: order, enumerable: false, configurable: true });
      Object.defineProperty(saved, 'priceReconciled', { value: true, enumerable: false, configurable: true });
      const changedTasks = collector.map((x) => x.record);
      if (changedTasks.every((t) => idOf(t) && revOf(t))) {
        Object.defineProperty(saved, 'viewChange', {
          value: { order, estimate: saved, tasks: changedTasks }, enumerable: false, configurable: true
        });
      }
      if (reasons.length) {
        Object.defineProperty(saved, 'priceWarning', {
          value: '価格は保存しましたが、更新後の関連伝票を確認してください。' + reasons.join('／'),
          enumerable: false, configurable: true
        });
      }
      return saved;
    }

    async function abortPrice(est, p, order, reason, justWritten) {
      const aborted = Object.assign({}, p.history, {
        st_history_key: p.history.st_history_key + ':aborted',
        st_action: '価格更新中止',
        st_result: '価格は更新していません',
        st_performed_at: now().toISOString(),
        st_note: reason
      });
      await createUnique(A.history, 'st_history_key', aborted);
      await releaseEstimate(est, text(est, 'st_pending_operation'), justWritten);
      throw err('価格を更新できませんでした。' + reason, 'ST_PRICE_BLOCKED');
    }

    async function updatePrices(key, estimateRevision, orderRevision, input, hint) {
      requireEnabled();
      if (!C.FEATURES.priceUpdate) throw err('価格入力は無効です。', 'ST_DISABLED');
      const reads = startPriceReads(key, hint, h.atomic());
      reads.hintRevision = hint && hint.order ? revOf(hint.order) : '';
      const { ctx, est, order, tasks, all, deferredTasks } = await readPriceEstimate(key, estimateRevision, reads);
      assertReviewed(est);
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
      const reasons = await initialPriceReasons(order, reads);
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
      const lock = { st_pending_operation: op, st_pending_data: JSON.stringify(p) };
      let locked = null;
      if (h.atomic()) {
        // 開始履歴と保存中状態を同時に保存する。
        try {
          const res = await h.bulkWrite([h.putItem(A.estimates, est, lock), h.postItem(A.history, history)]);
          locked = h.savedRecord(est, lock, res[0]);
        } catch (e) {
          const checked = await h.atomicResult([history], () => getEstimate(key)).catch(() => null);
          if (!checked || !checked.saved || !checked.current || text(checked.current, 'st_pending_operation') !== op) {
            if (e && e.code === 'ST_CONFLICT') throw e;
            if (checked && checked.current && !checked.any && !text(checked.current, 'st_pending_operation')) {
              throw err('価格を保存できませんでした。価格は更新していません。' + messageOf(e), 'ST_SAVE_FAILED');
            }
            throw err('価格の保存結果を確認できませんでした。画面を更新して確認してください。' + messageOf(e), 'ST_SAVE_FAILED');
          }
          locked = checked.current;
        }
        if (!locked) locked = await getEstimate(key);
        const prepared = { tasks, all, ctx, deferredTasks };
        const saved = await finishPrice(locked, p, true, order, false, prepared);
        if (saved && saved.priceReconciled) return saved;
        if (deferredTasks && !prepared.tasksLoaded) {
          try {
            prepared.tasks = await tasksFor(idOf(order));
          } catch (e) {
            throw err('操作は保存されましたが、一覧の更新が完了していません。「更新」で再同期してください。' + messageOf(e), 'ST_SYNC_PENDING');
          }
        }
        return finishPriceView(saved, order, prepared.tasks, all, ctx);
      }
      try {
        const res = await update(A.estimates, est, lock);
        locked = h.savedRecord(est, lock, res);
      } catch (e) {
        const cur = await getEstimate(key).catch(() => null);
        if (!cur || text(cur, 'st_pending_operation') !== op) throw e;
        locked = cur;
      }
      if (!locked) locked = await getEstimate(key);
      const saved = await finishPrice(locked, p, true, order);
      return finishPriceView(saved, order, tasks, all, ctx);
    }

    async function finishPriceView(saved, order, tasks, all, ctx) {
      try {
        const report = emptyReport();
        report.estimateTaskCache = new Map([[String(idOf(order)), tasks]]);
        const estimates = all.map((e) => idOf(e) === idOf(saved) ? saved : e);
        await reconcileWithRepair(idOf(order), saved.savedOrder || await getOrder(idOf(order)), ctx, report, estimates);
      } catch (e) {
        throw err('操作は保存されましたが、一覧の更新が完了していません。「更新」で再同期してください。' + messageOf(e), 'ST_SYNC_PENDING');
      }
      return saved;
    }

    async function recoverEstimate(key, adminRetry) {
      requireEnabled();
      const ctx = await context();
      const est = await getEstimate(key);
      if (!est) throw err('見積りが見つかりません。');
      const p = E.parseJson(val(est, 'st_pending_data'), null);
      if (adminRetry === true && ctx.role !== 'admin') throw err('管理者のみ実行できます。', 'ST_FORBIDDEN');
      const saved = p && p.kind === 'price'
        ? await recoverPrice(est, p, adminRetry === true && ctx.role === 'admin')
        : await finishEstimate(est);
      await afterSaved(text(est, 'st_order_id'), ctx);
      return saved;
    }

    async function previewPriceRecovery(key) {
      requireEnabled();
      const ctx = await context();
      if (ctx.role !== 'admin') throw err('価格更新の確認は管理者のみ実行できます。', 'ST_FORBIDDEN');
      const est = await getEstimate(key);
      const p = est && E.parseJson(val(est, 'st_pending_data'), null);
      if (!est || !text(est, 'st_pending_operation') || !p || p.kind !== 'price') {
        throw err('確認できる価格更新がありません。', 'ST_CONFLICT');
      }
      const inspection = await inspectPriceRecovery(est, p);
      return {
        estimate: est, operation: text(est, 'st_pending_operation'),
        changes: p.changes || [], order: inspection.order,
        state: inspection.state, reasons: inspection.reasons, safe: inspection.safe
      };
    }

    async function cancelPriceUpdate(key, expectedRevision, expectedOrderRevision, note) {
      requireEnabled();
      const ctx = await context();
      if (ctx.role !== 'admin') throw err('価格更新の中止は管理者のみ実行できます。', 'ST_FORBIDDEN');
      const content = E.str(note);
      if (content.length > 2000) throw err('備考は2000文字以内で入力してください。');
      const est = await getEstimate(key);
      const p = est && E.parseJson(val(est, 'st_pending_data'), null);
      if (!est || !text(est, 'st_pending_operation') || !p || p.kind !== 'price') {
        throw err('中止できる価格更新がありません。');
      }
      if (expectedRevision != null && revOf(est) !== String(expectedRevision)) {
        throw err('見積りが別の操作で更新されました。最新の内容を確認してください。', 'ST_CONFLICT');
      }
      const inspection = await inspectPriceRecovery(est, p);
      const order = inspection.order;
      if (expectedOrderRevision !== undefined
        && String(order ? revOf(order) : '') !== String(expectedOrderRevision == null ? '' : expectedOrderRevision)) {
        throw err('確認画面の表示後に受注が更新されました。最新の内容を確認してください。', 'ST_CONFLICT');
      }
      if (inspection.safe && expectedRevision == null) return recoverEstimate(key);
      if (!content) {
        if (expectedRevision != null) throw err('管理者が確認した内容を備考に入力してください。');
      }
      // 受注は変更せず、現在の内容を管理者が確認したものとして保存未完了を終了する。
      const op = text(est, 'st_pending_operation');
      const patch = {};
      if (order) patch.st_initial_snapshot = JSON.stringify(E.estimateContent(order));
      const history = Object.assign({}, p.history || {}, {
        st_history_key: op + ':admin-close:' + key,
        st_operation_id: op,
        st_task_key: key,
        st_order_id: text(est, 'st_order_id'),
        st_manage_no: text(est, 'st_manage_no'),
        st_personal_customer_id: text(est, 'st_personal_customer_id'),
        st_action: '価格更新の管理者確認',
        st_result: '受注を変更せず保存未完了を終了',
        st_performed_at: now().toISOString(),
        st_operator: users(ctx.user),
        st_snapshot: JSON.stringify(E.snapshot(order)),
        st_after: JSON.stringify({ state: inspection.state, reasons: inspection.reasons, content: order ? E.estimateContent(order) : null }),
        st_note: [content, ...inspection.reasons].filter(Boolean).join('／')
      });
      // 中断しても履歴と終了処理を同じ内容で完了できるよう、通常の見積り操作に切り替える。
      const pending = { kind: 'estimate', history, patch };
      const locked = await h.updateSaved(A.estimates, est, {
        st_pending_data: JSON.stringify(pending)
      }, () => getEstimate(key));
      const saved = await finishEstimate(locked, true);
      await afterSaved(text(est, 'st_order_id'), ctx);
      return saved;
    }

    async function initialEstimateInfo(key) {
      requireEnabled();
      await context(false);
      const est = await getEstimate(key);
      if (!est) throw err('見積りが見つかりません。');
      const order = await getOrder(text(est, 'st_order_id'));
      if (!order || !E.isStore(order)) throw err('対象のA550受注を確認できません。');
      if (text(est, 'st_personal_customer_id') !== text(order, 'personal_customer_id')) {
        throw err('対象商品の顧客情報が変わりました。最新の内容を確認してください。', 'ST_CONFLICT');
      }
      const manage = text(order, 'manage_no');
      const errors = [];
      const documents = [];
      const specs = [
        ['delivery', A.delivery, 'delivery_detail', 'delivery_no', '納品書'],
        ['invoice', A.invoice, 'invoice_detail', 'invoice_no', '請求書'],
        ['payment', A.payment, 'store_payment_lines', 'store_payment_no', '店舗入金']
      ];
      const jobs = specs.map(async ([kind, app, table, number, label]) => {
        if (!manage) return;
        try {
          const condition = kind === 'payment'
            ? `manage_no in (${q(manage)}) or order_record_id in (${Number(idOf(order))})`
            : `manage_no in (${q(manage)})`;
          const rows = await fetchAll(app, condition);
          for (const r of rows) {
            const lines = val(r, table);
            if (!Array.isArray(lines)) throw err(label + 'の明細を取得できませんでした。');
            if (!lines.some((l) => text(l.value, 'manage_no') === manage
              || (kind === 'payment' && text(l.value, 'order_record_id') === idOf(order)))) continue;
            const status = kind === 'delivery'
              ? [text(r, 'aggregation_status'), text(r, 'invoice_status')].filter(Boolean).join('・')
              : kind === 'invoice'
                ? [text(r, 'invoice_status'), text(r, 'payment_status')].filter(Boolean).join('・')
                : text(r, 'payment_status');
            documents.push({
              kind, app, id: idOf(r), label, number: text(r, number) || idOf(r), status,
              cancelled: cancelledDoc(kind, r),
              date: text(r, kind === 'delivery' ? 'delivery_date' : kind === 'invoice' ? 'invoice_date' : 'payment_date'),
              note: kind === 'invoice' ? text(r, 'remarks') : kind === 'payment' ? text(r, 'notes') : ''
            });
          }
        } catch (e) {
          errors.push(label + 'を取得できませんでした。' + messageOf(e));
        }
      });
      let history = [];
      let comments = [];
      jobs.push((async () => {
        try {
          const rows = await fetchAll(A.history, `st_order_id = ${q(idOf(order))}`);
          history = rows.filter((r) => !text(r, 'st_personal_customer_id')
            || text(r, 'st_personal_customer_id') === text(order, 'personal_customer_id'))
            .sort((a, b) => Number(idOf(b)) - Number(idOf(a)));
        } catch (e) { errors.push('対応履歴を取得できませんでした。' + messageOf(e)); }
      })());
      jobs.push((async () => {
        try {
          const corporate = await corporatePayments(order);
          for (const c of corporate) documents.push({ kind: 'corporate', label: '法人入金', number: '', status: c, cancelled: false });
        } catch (e) { errors.push('法人入金を取得できませんでした。' + messageOf(e)); }
      })());
      jobs.push((async () => {
        if (!C.READ_ORDER_COMMENTS) return;
        try {
          const res = await request('GET', '/k/v1/record/comments.json', {
            app: A.order, record: idOf(order), order: 'desc', limit: 10
          });
          comments = (res && Array.isArray(res.comments) ? res.comments : []).map((c) => ({
            text: c.text || '', at: c.createdAt || '',
            user: c.creator ? (c.creator.name || c.creator.code || '') : ''
          }));
        } catch (e) { errors.push('受注のコメントを取得できませんでした。' + messageOf(e)); }
      })());
      await Promise.all(jobs);
      if (!manage) errors.push('管理番号がないため、関連伝票を確認できません。');
      const orderIndex = { delivery: 0, invoice: 1, payment: 2, corporate: 3 };
      documents.sort((a, b) => orderIndex[a.kind] - orderIndex[b.kind] || Number(a.id || 0) - Number(b.id || 0));
      const tasks = (await fetchAll(A.tasks, `st_order_id = ${q(idOf(order))}`))
        .filter((t) => text(t, 'st_personal_customer_id') === text(order, 'personal_customer_id'));
      return { estimate: est, order, documents, history, comments, tasks, errors };
    }

    async function decideInitialEstimate(key, revision, expectedOrderRevision, decision, note) {
      requireEnabled();
      const ctx = await context();
      const { est, order } = await checkedEstimate(key, revision);
      if (!isInitial(est)) throw err('初期移行の確認対象ではありません。', 'ST_CONFLICT');
      if (!activeEstimate(est)) throw err('この見積りは終了しています。', 'ST_CONFLICT');
      if (expectedOrderRevision != null && revOf(order) !== String(expectedOrderRevision)) {
        throw err('表示後に受注が更新されました。最新の内容を確認してください。', 'ST_CONFLICT');
      }
      const content = E.str(note);
      if (content.length > 2000) throw err('備考は2000文字以内で入力してください。');
      const priceOnly = text(est, 'st_kind') === '価格確認';
      const labels = {
        needed: priceOnly ? '価格確認が必要' : '見積り作成が必要',
        estimate: '見積りが必要',
        contacted: '導入前に見積り連絡済み',
        approved: '導入前に承認済み',
        declined: '導入前に辞退（返却確認が必要）',
        declinedDone: '導入前に辞退（返却対応済み・不要）',
        unnecessary: '対応不要'
      };
      if (!Object.prototype.hasOwnProperty.call(labels, decision)) throw err('確認結果が不正です。');
      if (priceOnly && !['needed', 'estimate', 'unnecessary'].includes(decision)) {
        throw err('価格確認では選択できない結果です。');
      }
      if (!priceOnly && decision === 'estimate') throw err('確認結果が不正です。');

      let patch = { st_origin: '初期移行・確認済み', st_initial_result: labels[decision] };
      const signals = E.estimateSignals(order);
      const detection = JSON.stringify([...new Set([
        ...E.parseJson(val(est, 'st_detection'), []), ...signals.explicit, ...(signals.price ? ['価格未定'] : [])
      ])]);
      if (decision === 'needed' || decision === 'estimate') {
        if (decision === 'estimate') {
          patch.st_kind = '見積り';
          patch.st_status = ES.draft;
        } else if (priceOnly && E.priceInputComplete(order)) {
          patch.st_status = ES.ended;
        }
      } else if (decision === 'contacted' || decision === 'approved') {
        if (!E.priceInputComplete(order)) {
          throw err('現在の単価が揃っていないため、導入前の見積り金額を確定できません。「見積り作成が必要」を選ぶか、App16で単価を確認してください。');
        }
        Object.assign(patch, confirmedPatch(order, ctx.user, '初期移行'));
        if (decision === 'approved') {
          Object.assign(patch, { st_status: ES.approved, st_answer: '承認', st_answered_at: now().toISOString() });
        }
      } else if (decision === 'declined' || decision === 'declinedDone') {
        Object.assign(patch, {
          st_status: ES.declined,
          st_answer: '辞退',
          st_answered_at: now().toISOString(),
          st_return_status: decision === 'declined' ? '要確認' : '返却不要',
          st_detection: detection,
          st_snapshot: JSON.stringify(E.estimateContent(order))
        });
      } else if (decision === 'unnecessary') {
        Object.assign(patch, {
          st_status: ES.unnecessary,
          st_detection: detection,
          st_snapshot: JSON.stringify(E.estimateContent(order))
        });
      }
      await verifyOrder(order);
      const saved = await changeEstimate(est, order, patch, {
        action: '初期移行確認',
        result: labels[decision],
        answer: ['approved', 'declined', 'declinedDone'].includes(decision) ? patch.st_answer : '',
        note: content
      }, ctx.user);
      await afterSaved(idOf(order), ctx);
      return saved;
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
      enabled, reconcile: reconcileWithRepair, refreshOrder, finishEstimate, prefetchEstimate,
      addEstimate, confirmEstimate, dismissEstimate, answerEstimate, resolveReturn,
      undoEstimate, recordContact, checkTask, previewPrice, updatePrices,
      recoverEstimate, cancelPriceUpdate, previewPriceRecovery, searchOrders, relatedDocuments,
      initialEstimateInfo, decideInitialEstimate
    };
  }

  const api = { create, ES };
  root.AYANAS_StoreTasksEstimates = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
