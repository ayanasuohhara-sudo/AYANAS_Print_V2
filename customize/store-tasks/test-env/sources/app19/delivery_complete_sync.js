(function() {
  'use strict';

  /**
   * App19 納品書保存時:
   * - delivery_no 採番: 全顧客（一般客・A550・法人）
   * - App16 納品済連携: 法人のみ（location + delivery = 納品済）
   * - App16 店舗同期: A550 のみ（delivery_status/delivery_no/delivery_date。process/location/work 不変）
   *   完了∧店舗∧delivery_no → delivery_status=引き取り待ち、それ以外は納品待ち
   *   既に納品済かつ delivery_no 空 → delivery_no/delivery_date のみ埋める（status は変えない）
   *
   * 依存: store_pickup_shared.js（任意だが推奨。未読込時はローカル定数で同等判定）
   */

  const DELIVERY_APP_ID = 19;
  const ORDER_APP_ID = 16;
  const A550_CUSTOMER_CODE = 'A550';
  const PROCESS_COMPLETE = '完了';
  const STATUS_DELIVERED = '納品済';
  const STATUS_WAITING = '納品待ち';
  const STATUS_PICKUP_WAITING = '引き取り待ち';
  const LOCATION_STORE = '店舗';

  function pickupShared() {
    return typeof window.CAYANAS_StorePickup !== 'undefined'
      ? window.CAYANAS_StorePickup
      : null;
  }

  const FIELD = {
    customerCode: 'customer_code',
    deliveryNo: 'delivery_no',
    deliveryDate: 'delivery_date',
    detailTable: 'delivery_detail',
    manageNo: 'manage_no',
    processStatus: 'process_status',
    locationStatus: 'location_status',
    workStatus: 'work_status',
    deliveryStatus: 'delivery_status',
  };

  function escapeQuery(value) {
    return String(value)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"');
  }

  function fieldValue(record, code) {
    const field = record[code];
    if (!field || field.value === null || field.value === undefined) {
      return '';
    }
    return field.value;
  }

  function trimCustomerCode(record) {
    return String(fieldValue(record, FIELD.customerCode) ?? '').trim();
  }

  function isCorporateCustomer(customerCode) {
    return customerCode !== '' && customerCode !== A550_CUSTOMER_CODE;
  }

  function isStoreCustomer(customerCode) {
    return String(customerCode ?? '').trim() === A550_CUSTOMER_CODE;
  }

  function collectManageNos(record) {
    const table = record[FIELD.detailTable];
    const rows = table && Array.isArray(table.value) ? table.value : [];
    const set = new Set();

    rows.forEach(function(row) {
      const manageNo = String(row?.value?.[FIELD.manageNo]?.value ?? '').trim();
      if (manageNo) {
        set.add(manageNo);
      }
    });

    return set;
  }

  async function fetchDeliveryRecord(recordId) {
    const resp = await kintone.api(
      kintone.api.url('/k/v1/record.json', true),
      'GET',
      { app: DELIVERY_APP_ID, id: recordId }
    );
    return resp.record;
  }

  async function assignDeliveryNoIfNeeded(record, recordId, isCreate) {
    const existing = String(fieldValue(record, FIELD.deliveryNo) ?? '').trim();
    if (existing) {
      return existing;
    }

    if (!isCreate) {
      return '';
    }

    const deliveryDate = String(fieldValue(record, FIELD.deliveryDate) ?? '').trim();
    if (!deliveryDate) {
      console.warn(
        '[delivery_complete_sync] delivery_no 未採番: delivery_date が空です (recordId=' +
        recordId +
        ')'
      );
      return '';
    }

    const yyyymmdd = deliveryDate.replace(/-/g, '');
    const deliveryNo = 'N' + yyyymmdd + '-' + recordId;

    await kintone.api(kintone.api.url('/k/v1/record.json', true), 'PUT', {
      app: DELIVERY_APP_ID,
      id: recordId,
      record: {
        [FIELD.deliveryNo]: { value: deliveryNo },
      },
    });

    return deliveryNo;
  }

  function buildCorporateOrderUpdate(deliveryDate, deliveryNo) {
    const record = {
      [FIELD.locationStatus]: { value: STATUS_DELIVERED },
      [FIELD.deliveryStatus]: { value: STATUS_DELIVERED },
    };
    const date = String(deliveryDate ?? '').trim();
    const number = String(deliveryNo ?? '').trim();

    if (date) {
      record[FIELD.deliveryDate] = { value: date };
    }

    if (number) {
      record[FIELD.deliveryNo] = { value: number };
    }

    return record;
  }

  function resolveTargetStoreDeliveryStatus(orderRec, deliveryNo) {
    const P = pickupShared();
    const processStatus = String(fieldValue(orderRec, FIELD.processStatus) ?? '').trim();
    const locationStatus = String(fieldValue(orderRec, FIELD.locationStatus) ?? '').trim();
    const deliveryStatus = String(fieldValue(orderRec, FIELD.deliveryStatus) ?? '').trim();
    const number = String(deliveryNo ?? '').trim()
      || String(fieldValue(orderRec, FIELD.deliveryNo) ?? '').trim();

    if (P) {
      return P.resolveStoreDeliveryStatusAfterSlip({
        customerCode: A550_CUSTOMER_CODE,
        processStatus: processStatus,
        locationStatus: locationStatus,
        deliveryStatus: deliveryStatus,
        deliveryNo: number,
      }, number);
    }

    if (
      processStatus === PROCESS_COMPLETE
      && locationStatus === LOCATION_STORE
      && number
      && deliveryStatus !== STATUS_DELIVERED
    ) {
      return STATUS_PICKUP_WAITING;
    }

    return STATUS_WAITING;
  }

  /**
   * A550 店舗同期用 PUT。process / location / work は含めない。
   * @param {string} deliveryStatus 納品待ち | 引き取り待ち
   */
  function buildStoreOrderUpdate(deliveryDate, deliveryNo, deliveryStatus) {
    const status = String(deliveryStatus ?? '').trim() || STATUS_WAITING;
    const record = {
      [FIELD.deliveryStatus]: { value: status },
    };
    const date = String(deliveryDate ?? '').trim();
    const number = String(deliveryNo ?? '').trim();

    if (number) {
      record[FIELD.deliveryNo] = { value: number };
    }

    if (date) {
      record[FIELD.deliveryDate] = { value: date };
    }

    return record;
  }

  /**
   * A550 同期の判定（kintone 非依存）。
   * @returns {{ action: 'put'|'skip'|'warn', reason: string, record?: object, targetStatus?: string }}
   */
  function planStoreOrderSync(orderRec, deliveryDate, deliveryNo) {
    const number = String(deliveryNo ?? '').trim();
    const date = String(deliveryDate ?? '').trim();
    const currentDelivery = String(fieldValue(orderRec, FIELD.deliveryStatus) ?? '').trim();
    const currentNo = String(fieldValue(orderRec, FIELD.deliveryNo) ?? '').trim();
    const currentDate = String(fieldValue(orderRec, FIELD.deliveryDate) ?? '').trim();

    if (!number) {
      return { action: 'skip', reason: 'delivery_no_empty' };
    }

    if (currentNo && currentNo !== number) {
      return {
        action: 'warn',
        reason: 'different_delivery_no:' + currentNo,
      };
    }

    // 無伝票で先に納品済にした受注へ、後から納品書番号だけ紐付ける。
    // delivery_status は絶対に戻さない／変えない。既存番号は上書きしない。
    if (currentDelivery === STATUS_DELIVERED) {
      if (currentNo) {
        return {
          action: 'skip',
          reason: currentNo === number
            ? 'already_delivered_applied'
            : 'already_delivered',
          targetStatus: STATUS_DELIVERED,
        };
      }
      const fillRecord = {
        [FIELD.deliveryNo]: { value: number },
      };
      if (date) {
        fillRecord[FIELD.deliveryDate] = { value: date };
      }
      return {
        action: 'put',
        reason: 'fill_delivery_no_after_delivered',
        targetStatus: STATUS_DELIVERED,
        record: fillRecord,
      };
    }

    const targetStatus = resolveTargetStoreDeliveryStatus(orderRec, number);

    if (
      currentDelivery === targetStatus
      && currentNo === number
      && (!date || currentDate === date)
    ) {
      return { action: 'skip', reason: 'already_applied', targetStatus: targetStatus };
    }

    return {
      action: 'put',
      reason: targetStatus === STATUS_PICKUP_WAITING
        ? 'apply_pickup_waiting'
        : 'apply_waiting',
      targetStatus: targetStatus,
      record: buildStoreOrderUpdate(date, number, targetStatus),
    };
  }

  function isStoreDeliveryApplied(orderRec, deliveryDate, deliveryNo, expectedStatus) {
    const delivery = String(fieldValue(orderRec, FIELD.deliveryStatus) ?? '').trim();
    const date = String(deliveryDate ?? '').trim();
    const number = String(deliveryNo ?? '').trim();
    const currentDate = String(fieldValue(orderRec, FIELD.deliveryDate) ?? '').trim();
    const currentNo = String(fieldValue(orderRec, FIELD.deliveryNo) ?? '').trim();
    const expected = String(expectedStatus ?? '').trim();

    if (expected) {
      if (delivery !== expected) {
        return false;
      }
    } else if (
      delivery !== STATUS_WAITING
      && delivery !== STATUS_PICKUP_WAITING
    ) {
      return false;
    }

    if (number && currentNo !== number) {
      return false;
    }

    if (date && currentDate !== date) {
      return false;
    }

    return true;
  }

  async function fetchOrdersByManageNo(manageNo) {
    const resp = await kintone.api(
      kintone.api.url('/k/v1/records.json', true),
      'GET',
      {
        app: ORDER_APP_ID,
        query: FIELD.manageNo + ' = "' + escapeQuery(manageNo) + '"',
        fields: [
          '$id',
          FIELD.manageNo,
          FIELD.customerCode,
          FIELD.processStatus,
          FIELD.locationStatus,
          FIELD.workStatus,
          FIELD.deliveryStatus,
          FIELD.deliveryDate,
          FIELD.deliveryNo,
        ],
      }
    );
    return resp.records || [];
  }

  function isCorporateDeliveryApplied(orderRec, deliveryDate, deliveryNo) {
    const location = String(fieldValue(orderRec, FIELD.locationStatus) ?? '').trim();
    const delivery = String(fieldValue(orderRec, FIELD.deliveryStatus) ?? '').trim();
    const date = String(deliveryDate ?? '').trim();
    const number = String(deliveryNo ?? '').trim();
    const currentDate = String(fieldValue(orderRec, FIELD.deliveryDate) ?? '').trim();
    const currentNo = String(fieldValue(orderRec, FIELD.deliveryNo) ?? '').trim();

    if (location !== STATUS_DELIVERED || delivery !== STATUS_DELIVERED) {
      return false;
    }

    if (date && currentDate !== date) {
      return false;
    }

    if (number && currentNo !== number) {
      return false;
    }

    return true;
  }

  async function markOrderDelivered(orderRec, manageNo, deliveryDate, deliveryNo) {
    const processStatus = String(fieldValue(orderRec, FIELD.processStatus) ?? '').trim();

    if (processStatus !== PROCESS_COMPLETE) {
      console.warn(
        '[delivery_complete_sync] 完了ではないため納品済更新をスキップ: manage_no=' +
        manageNo +
        ', process_status=' +
        (processStatus || '(空)')
      );
      return { updated: false, skipped: true };
    }

    const putRecord = buildCorporateOrderUpdate(deliveryDate, deliveryNo);

    if (isCorporateDeliveryApplied(orderRec, deliveryDate, deliveryNo)) {
      return { updated: false, skipped: false };
    }

    await kintone.api(kintone.api.url('/k/v1/record.json', true), 'PUT', {
      app: ORDER_APP_ID,
      id: orderRec.$id.value,
      record: putRecord,
    });

    const confirmed = await fetchOrdersByManageNo(manageNo);
    const after = confirmed[0];

    if (!after || !isCorporateDeliveryApplied(after, deliveryDate, deliveryNo)) {
      throw new Error('納品済・納品日・納品番号の反映を確認できません');
    }

    return { updated: true, skipped: false };
  }

  async function markStoreOrderWaiting(orderRec, manageNo, deliveryDate, deliveryNo) {
    const plan = planStoreOrderSync(orderRec, deliveryDate, deliveryNo);

    if (plan.action === 'skip') {
      return { updated: false, skipped: true, reason: plan.reason };
    }

    if (plan.action === 'warn') {
      return { updated: false, skipped: true, warned: true, reason: plan.reason };
    }

    await kintone.api(kintone.api.url('/k/v1/record.json', true), 'PUT', {
      app: ORDER_APP_ID,
      id: orderRec.$id.value,
      record: plan.record,
    });

    const confirmed = await fetchOrdersByManageNo(manageNo);
    const after = confirmed[0];
    const expectedStatus = plan.targetStatus
      || (plan.record && plan.record[FIELD.deliveryStatus]
        && plan.record[FIELD.deliveryStatus].value)
      || STATUS_WAITING;

    if (!after || !isStoreDeliveryApplied(after, deliveryDate, deliveryNo, expectedStatus)) {
      throw new Error('店舗納品状態・納品日・納品番号の反映を確認できません');
    }

    // process / location / work が変わっていないこと
    const beforeP = String(fieldValue(orderRec, FIELD.processStatus) ?? '').trim();
    const beforeL = String(fieldValue(orderRec, FIELD.locationStatus) ?? '').trim();
    const beforeW = String(fieldValue(orderRec, FIELD.workStatus) ?? '').trim();
    const afterP = String(fieldValue(after, FIELD.processStatus) ?? '').trim();
    const afterL = String(fieldValue(after, FIELD.locationStatus) ?? '').trim();
    const afterW = String(fieldValue(after, FIELD.workStatus) ?? '').trim();

    if (beforeP !== afterP || beforeL !== afterL || beforeW !== afterW) {
      throw new Error('process/location/work が意図せず変更されました');
    }

    return { updated: true, skipped: false, reason: plan.reason };
  }

  async function syncOrdersByPath(record, deliveryDate, deliveryNo, mode) {
    const manageNos = collectManageNos(record);
    const failures = [];
    const warnings = [];

    for (const manageNo of manageNos) {
      let orders;

      try {
        orders = await fetchOrdersByManageNo(manageNo);
      } catch (err) {
        console.error(
          '[delivery_complete_sync] App16 取得失敗: manage_no=' + manageNo,
          err
        );
        failures.push(manageNo + ' の受注を取得できません');
        continue;
      }

      if (orders.length === 0) {
        console.warn(
          '[delivery_complete_sync] App16 レコードなし: manage_no=' + manageNo
        );
        failures.push(manageNo + ' の受注がありません');
        continue;
      }

      if (orders.length > 1) {
        console.error(
          '[delivery_complete_sync] manage_no重複のため更新停止: manage_no=' +
          manageNo +
          ', 件数=' +
          orders.length
        );
        failures.push(manageNo + ' の受注が複数あります');
        continue;
      }

      try {
        if (mode === 'corporate') {
          await markOrderDelivered(orders[0], manageNo, deliveryDate, deliveryNo);
        } else {
          const result = await markStoreOrderWaiting(
            orders[0],
            manageNo,
            deliveryDate,
            deliveryNo
          );

          if (result.warned) {
            warnings.push(
              manageNo + ' は別納品書番号(' +
              String(result.reason || '').replace('different_delivery_no:', '') +
              ')が既にあるため更新しませんでした'
            );
          }
        }
      } catch (err) {
        console.error(
          '[delivery_complete_sync] App16 更新失敗: manage_no=' + manageNo,
          err
        );
        failures.push(manageNo + ' ' + (err && err.message ? err.message : String(err)));
      }
    }

    if (warnings.length > 0) {
      window.alert(
        '納品書は保存されましたが、一部の受注は二重登録防止のため更新しませんでした。\n\n' +
        warnings.join('\n')
      );
    }

    if (failures.length > 0) {
      const label = mode === 'corporate' ? '納品済反映' : '店舗納品状態反映';
      window.alert(
        '納品書は保存されましたが、受注への' + label + 'に失敗しました。\n\n' +
        failures.join('\n')
      );
    }
  }

  async function syncCorporateOrders(record, deliveryDate, deliveryNo) {
    return syncOrdersByPath(record, deliveryDate, deliveryNo, 'corporate');
  }

  async function syncStoreOrders(record, deliveryDate, deliveryNo) {
    return syncOrdersByPath(record, deliveryDate, deliveryNo, 'store');
  }

  async function afterDeliverySave(recordId, isCreate) {
    let record = await fetchDeliveryRecord(recordId);
    const deliveryDate = String(fieldValue(record, FIELD.deliveryDate) ?? '').trim();

    if (deliveryDate) {
      await assignDeliveryNoIfNeeded(record, recordId, isCreate);
      record = await fetchDeliveryRecord(recordId);
    } else if (isCreate) {
      console.warn(
        '[delivery_complete_sync] delivery_no 未採番: delivery_date が空です (recordId=' +
        recordId +
        ')'
      );
    }

    const customerCode = trimCustomerCode(record);
    const deliveryNo = String(fieldValue(record, FIELD.deliveryNo) ?? '').trim();

    if (isCorporateCustomer(customerCode)) {
      await syncCorporateOrders(record, deliveryDate, deliveryNo);
      return;
    }

    if (isStoreCustomer(customerCode)) {
      if (!deliveryNo) {
        console.warn(
          '[delivery_complete_sync] A550 だが delivery_no が空のため App16 同期スキップ (recordId=' +
          recordId +
          ')'
        );
        return;
      }

      await syncStoreOrders(record, deliveryDate, deliveryNo);
      return;
    }

    if (customerCode === '') {
      console.info(
        '[delivery_complete_sync] customer_code 空のため App16 更新なし (recordId=' +
        recordId +
        ')'
      );
    }
  }

  kintone.events.on(
    [
      'app.record.create.submit.success',
      'app.record.edit.submit.success',
    ],
    async function(event) {
      if (Number(kintone.app.getId()) !== Number(DELIVERY_APP_ID)) {
        return event;
      }

      const isCreate = event.type === 'app.record.create.submit.success';

      try {
        await afterDeliverySave(event.recordId, isCreate);
      } catch (err) {
        console.error('[delivery_complete_sync] 処理エラー', err);
      }

      return event;
    }
  );

  window.CAYANAS_DeliveryCompleteSync = {
    buildCorporateOrderUpdate: buildCorporateOrderUpdate,
    buildStoreOrderUpdate: buildStoreOrderUpdate,
    planStoreOrderSync: planStoreOrderSync,
    resolveTargetStoreDeliveryStatus: resolveTargetStoreDeliveryStatus,
    isCorporateCustomer: isCorporateCustomer,
    isStoreCustomer: isStoreCustomer,
    isStoreDeliveryApplied: isStoreDeliveryApplied,
    assignDeliveryNoIfNeeded: assignDeliveryNoIfNeeded,
    A550_CUSTOMER_CODE: A550_CUSTOMER_CODE,
    STATUS_WAITING: STATUS_WAITING,
    STATUS_PICKUP_WAITING: STATUS_PICKUP_WAITING,
    STATUS_DELIVERED: STATUS_DELIVERED,
  };
})();
