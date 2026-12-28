(function () {
  'use strict';

  /**
   * 店舗引き取り共通（UI / kintone 非依存）
   * - 引き取り待ち遷移判定（App19/App34 は従来どおり delivery_no 必須）
   * - 引き取り完了ゲート（A550 / 完了 / 店舗 / 引き取り待ち(+移行互換)）
   * - App92 は requireDeliveryNo:false で納品書なし完了可。既定 true は App97 互換
   * - 引き取り待ち登録 PUT は delivery_status=引き取り待ち のみ
   * - 完了 PUT は delivery_status=納品済 のみ（process/location/work 不変）
   * - 入金は App16 store_payment_status。App97 残額は使わない。
   * - 未入金／一部入金はスマレジ確認または管理者例外で完了可（入金状況は自動変更しない）
   */

  const STORE_CUSTOMER_CODE = 'A550';
  const PROCESS_DONE = '完了';
  const LOCATION_STORE = '店舗';
  const AGGREGATION_CANCELLED = '取消';
  const PICKUP_VERSION = '1.4.0';

  const DELIVERY = {
    none: '未納品',
    waiting: '納品待ち',
    pickupWaiting: '引き取り待ち',
    done: '納品済',
  };

  /** 移行期間: 旧「納品待ち」在庫も引き取り対象にする */
  const ACCEPT_LEGACY_WAITING = true;

  const norm = (value) => String(value ?? '').trim();

  const readValue = (record, code) => {
    if (!record) {
      return '';
    }
    if (Object.prototype.hasOwnProperty.call(record, code)
      && record[code]
      && typeof record[code] === 'object'
      && Object.prototype.hasOwnProperty.call(record[code], 'value')) {
      return norm(record[code].value);
    }
    return norm(record[code]);
  };

  const isStoreCustomerCode = (customerCode) => (
    norm(customerCode) === STORE_CUSTOMER_CODE
  );

  const isPickupAlreadyDone = (deliveryStatusOrRecord) => {
    if (deliveryStatusOrRecord && typeof deliveryStatusOrRecord === 'object') {
      return readValue(deliveryStatusOrRecord, 'delivery_status') === DELIVERY.done
        || readValue(deliveryStatusOrRecord, 'deliveryStatus') === DELIVERY.done;
    }
    return norm(deliveryStatusOrRecord) === DELIVERY.done;
  };

  /**
   * 引き取り対象ステータスか（移行互換含む）
   */
  const isPickupEligibleDeliveryStatus = (deliveryStatus, options) => {
    const status = norm(deliveryStatus);
    const acceptLegacy = options && options.acceptLegacyWaiting === false
      ? false
      : ACCEPT_LEGACY_WAITING;
    if (status === DELIVERY.pickupWaiting) {
      return true;
    }
    if (acceptLegacy && status === DELIVERY.waiting) {
      return true;
    }
    return false;
  };

  /**
   * A550 で「引き取り待ち」へ遷移すべきか。
   * 想定スナップショット（更新後の値）で判定する。
   */
  const shouldSetPickupWaiting = (snapshot) => {
    const s = snapshot || {};
    const customerCode = norm(s.customerCode);
    const processStatus = norm(s.processStatus);
    const locationStatus = norm(s.locationStatus);
    const deliveryStatus = norm(s.deliveryStatus);
    const deliveryNo = norm(s.deliveryNo);

    if (!isStoreCustomerCode(customerCode)) {
      return false;
    }
    if (processStatus !== PROCESS_DONE) {
      return false;
    }
    if (locationStatus !== LOCATION_STORE) {
      return false;
    }
    if (!deliveryNo) {
      return false;
    }
    if (deliveryStatus === DELIVERY.done) {
      return false;
    }
    return true;
  };

  /**
   * App19 店舗同期の目標 delivery_status
   */
  const resolveStoreDeliveryStatusAfterSlip = (orderSnapshot, deliveryNo) => {
    const processStatus = norm(orderSnapshot && orderSnapshot.processStatus);
    const locationStatus = norm(orderSnapshot && orderSnapshot.locationStatus);
    const deliveryStatus = norm(orderSnapshot && orderSnapshot.deliveryStatus);
    const customerCode = norm(
      orderSnapshot && (orderSnapshot.customerCode || STORE_CUSTOMER_CODE)
    );
    const number = norm(deliveryNo) || norm(orderSnapshot && orderSnapshot.deliveryNo);

    if (shouldSetPickupWaiting({
      customerCode: customerCode,
      processStatus: processStatus,
      locationStatus: locationStatus,
      deliveryStatus: deliveryStatus,
      deliveryNo: number,
    })) {
      return DELIVERY.pickupWaiting;
    }
    return DELIVERY.waiting;
  };

  /**
   * App34 入庫 PUT に載せる delivery_status（不要なら null）
   */
  const resolveInboundDeliveryStatusPatch = (dest, orderSnapshot) => {
    const s = orderSnapshot || {};
    const nextLocation = norm(dest);
    if (nextLocation !== LOCATION_STORE) {
      return null;
    }
    if (!shouldSetPickupWaiting({
      customerCode: s.customerCode,
      processStatus: s.processStatus,
      locationStatus: nextLocation,
      deliveryStatus: s.deliveryStatus,
      deliveryNo: s.deliveryNo,
    })) {
      return null;
    }
    if (norm(s.deliveryStatus) === DELIVERY.pickupWaiting) {
      return null;
    }
    return DELIVERY.pickupWaiting;
  };

  /**
   * 引き取り完了 PUT（delivery_status のみ）
   */
  const buildPickupPutRecord = () => ({
    delivery_status: { value: DELIVERY.done },
  });

  /**
   * 引き取り待ち登録 PUT（delivery_status のみ）
   */
  const buildWaitingRegisterPutRecord = () => ({
    delivery_status: { value: DELIVERY.pickupWaiting },
  });

  const defaultOrderFieldMap = (opts) => (opts && opts.fields) || {
    customerCode: 'customer_code',
    processStatus: 'process_status',
    locationStatus: 'location_status',
    deliveryStatus: 'delivery_status',
    deliveryNo: 'delivery_no',
    personalCustomerId: 'personal_customer_id',
    manageNo: 'manage_no',
    storePaymentStatus: 'store_payment_status',
    aggregationStatus: 'aggregation_status',
  };

  const isCancelledOrder = (orderRecord, fieldMap) => (
    readValue(orderRecord, fieldMap.aggregationStatus || 'aggregation_status')
      === AGGREGATION_CANCELLED
  );

  const evaluatePcmGuard = (personalCustomerId, expectedPersonalCustomerId) => {
    const expectedPcm = norm(expectedPersonalCustomerId);
    if (!expectedPcm) {
      return { ok: true };
    }
    if (!personalCustomerId) {
      return {
        ok: false,
        code: 'missing_pcm',
        reason: '個人顧客IDがありません。',
      };
    }
    if (personalCustomerId !== expectedPcm) {
      return {
        ok: false,
        code: 'pcm_mismatch',
        reason: '別のお客様の商品が混在しています。',
      };
    }
    return { ok: true };
  };

  /**
   * App92 無伝票: 引き取り待ち登録ゲート。delivery_no 不要。
   * @returns {{ ok: boolean, reason?: string, code?: string, alreadyDone?: boolean }}
   */
  const evaluateWaitingRegisterGate = (orderRecord, options) => {
    const opts = options || {};
    const fieldMap = defaultOrderFieldMap(opts);
    const customerCode = readValue(orderRecord, fieldMap.customerCode);
    const processStatus = readValue(orderRecord, fieldMap.processStatus);
    const locationStatus = readValue(orderRecord, fieldMap.locationStatus);
    const deliveryStatus = readValue(orderRecord, fieldMap.deliveryStatus);
    const personalCustomerId = readValue(orderRecord, fieldMap.personalCustomerId);

    if (deliveryStatus === DELIVERY.done) {
      return {
        ok: false,
        code: 'already_done',
        reason: '既に納品済のため引き取り待ち登録できません。',
      };
    }

    if (deliveryStatus === DELIVERY.pickupWaiting) {
      return {
        ok: true,
        alreadyDone: true,
        code: 'already_waiting',
        reason: '既に引き取り待ちです。',
      };
    }

    if (!isStoreCustomerCode(customerCode)) {
      return {
        ok: false,
        code: 'not_store_customer',
        reason: 'A550（店舗）の商品のみ登録できます。',
      };
    }

    if (isCancelledOrder(orderRecord, fieldMap)) {
      return {
        ok: false,
        code: 'cancelled',
        reason: '取消の受注は登録できません。',
      };
    }

    if (processStatus !== PROCESS_DONE) {
      return {
        ok: false,
        code: 'process_not_done',
        reason: '工程が完了していないため登録できません。',
      };
    }

    if (locationStatus !== LOCATION_STORE) {
      return {
        ok: false,
        code: 'not_at_store',
        reason: '現物が店舗にないため登録できません。',
      };
    }

    const pcm = evaluatePcmGuard(personalCustomerId, opts.expectedPersonalCustomerId);
    if (!pcm.ok) {
      return pcm;
    }

    return { ok: true };
  };

  /**
   * @returns {{ ok: boolean, reason?: string, code?: string, alreadyDone?: boolean }}
   */
  const evaluatePickupGate = (orderRecord, options) => {
    const opts = options || {};
    const fieldMap = defaultOrderFieldMap(opts);
    const requireDeliveryNo = opts.requireDeliveryNo !== false;

    const customerCode = readValue(orderRecord, fieldMap.customerCode);
    const processStatus = readValue(orderRecord, fieldMap.processStatus);
    const locationStatus = readValue(orderRecord, fieldMap.locationStatus);
    const deliveryStatus = readValue(orderRecord, fieldMap.deliveryStatus);
    const deliveryNo = readValue(orderRecord, fieldMap.deliveryNo);
    const personalCustomerId = readValue(orderRecord, fieldMap.personalCustomerId);
    const storePaymentStatus = opts.paymentStatus != null && opts.paymentStatus !== ''
      ? norm(opts.paymentStatus)
      : readValue(orderRecord, fieldMap.storePaymentStatus);

    if (deliveryStatus === DELIVERY.done) {
      return { ok: true, alreadyDone: true, code: 'already_done', reason: '既に引き取り済み' };
    }

    if (!isStoreCustomerCode(customerCode)) {
      return {
        ok: false,
        code: 'not_store_customer',
        reason: 'A550（店舗）の商品のみ引き取りできます。',
      };
    }

    if (isCancelledOrder(orderRecord, fieldMap)) {
      return {
        ok: false,
        code: 'cancelled',
        reason: '取消の受注は引き取りできません。',
      };
    }

    if (processStatus !== PROCESS_DONE) {
      return {
        ok: false,
        code: 'process_not_done',
        reason: '工程が完了していないため引き取りできません。',
      };
    }

    if (locationStatus !== LOCATION_STORE) {
      return {
        ok: false,
        code: 'not_at_store',
        reason: '現物が店舗にないため引き取りできません。',
      };
    }

    if (requireDeliveryNo && !deliveryNo) {
      return {
        ok: false,
        code: 'no_delivery_no',
        reason: '納品書番号が未登録のため引き取りできません。',
      };
    }

    if (!isPickupEligibleDeliveryStatus(deliveryStatus, opts)) {
      return {
        ok: false,
        code: 'bad_delivery_status',
        reason: '納品状態が「引き取り待ち」（移行中は「納品待ち」）ではありません。',
      };
    }

    const pcm = evaluatePcmGuard(personalCustomerId, opts.expectedPersonalCustomerId);
    if (!pcm.ok) {
      return pcm;
    }

    if (opts.requirePaid !== false) {
      const unpaidApproved = !!opts.unpaidHandoverApproved;
      const smaregiConfirmed = !!opts.smaregiResidualConfirmed;
      const Status = typeof window !== 'undefined' ? window.CAYANAS_StorePaymentStatus : null;
      if (Status && typeof Status.evaluatePaymentForPickup === 'function') {
        const pay = Status.evaluatePaymentForPickup(storePaymentStatus, {
          unpaidHandoverApproved: unpaidApproved,
          smaregiResidualConfirmed: smaregiConfirmed,
        });
        if (!pay.ok) {
          return {
            ok: false,
            code: pay.code || 'needs_smaregi_confirm',
            reason: pay.reason,
            paymentStatus: pay.status,
            balance: opts.balanceInfo || null,
          };
        }
      } else {
        const paid = storePaymentStatus === '入金済み' || storePaymentStatus === '入金済';
        if (!paid && !unpaidApproved && !smaregiConfirmed) {
          const state = storePaymentStatus || '未入金';
          return {
            ok: false,
            code: 'needs_smaregi_confirm',
            reason: 'スマレジで残金の支払いを確認してください。',
            paymentStatus: state,
            balance: opts.balanceInfo || null,
          };
        }
      }
    }

    return { ok: true, paymentStatus: storePaymentStatus || '未入金' };
  };

  /**
   * 読取時に画面へ出す不足条件。完了可否（evaluatePickupGate）は変えない。
   * 納品済は不足条件ではなく「既に引き取り済み」として扱う。
   */
  const listMissingPickupConditions = (orderRecord, options) => {
    const opts = options || {};
    const fieldMap = defaultOrderFieldMap(opts);
    const requireDeliveryNo = opts.requireDeliveryNo !== false;
    const deliveryStatus = readValue(orderRecord, fieldMap.deliveryStatus);
    if (deliveryStatus === DELIVERY.done) {
      return [];
    }

    const missing = [];
    if (!isStoreCustomerCode(readValue(orderRecord, fieldMap.customerCode))) {
      missing.push('A550（店舗）の商品であること');
    }
    if (isCancelledOrder(orderRecord, fieldMap)) {
      missing.push('取消でないこと');
    }
    if (readValue(orderRecord, fieldMap.processStatus) !== PROCESS_DONE) {
      missing.push('工程の完了');
    }
    if (readValue(orderRecord, fieldMap.locationStatus) !== LOCATION_STORE) {
      missing.push('店舗への到着');
    }
    if (requireDeliveryNo && !readValue(orderRecord, fieldMap.deliveryNo)) {
      missing.push('納品書番号');
    }
    if (!isPickupEligibleDeliveryStatus(deliveryStatus, opts)) {
      missing.push('納品状態が引き取り待ち（移行中は納品待ち）であること');
    }
    if (!/^P\d{6}$/.test(readValue(orderRecord, fieldMap.personalCustomerId))) {
      missing.push('個人顧客ID');
    }
    return missing;
  };

  const formatPickupReadMessage = (manageNo, orderRecord, options) => {
    const code = norm(manageNo);
    if (isPickupAlreadyDone(orderRecord)) {
      return code + ': 既に引き取り済み';
    }
    const missing = listMissingPickupConditions(orderRecord, options);
    if (!missing.length) {
      return '';
    }
    return code + ': 不足している完了条件: ' + missing.join('、');
  };

  /**
   * カートへ追加できるか。
   * お客様（個人顧客ID）が異なっても追加できる。同じ管理番号・受注IDだけ拒否する。
   * 完了時の個人顧客ID照合は、各商品自身のIDで行う。
   */
  const canAddToPickupCart = (cart, candidate) => {
    const items = (cart && cart.items) || [];
    const pcm = norm(candidate && candidate.personalCustomerId);
    const manageNo = norm(candidate && candidate.manageNo);
    const orderRecordId = norm(candidate && candidate.orderRecordId);

    if (!manageNo || !orderRecordId) {
      return { ok: false, reason: '管理番号または受注IDが不正です。' };
    }

    if (!pcm) {
      return { ok: false, reason: '個人顧客IDがありません。' };
    }

    for (let i = 0; i < items.length; i += 1) {
      const row = items[i];
      if (norm(row.orderRecordId) === orderRecordId || norm(row.manageNo) === manageNo) {
        return { ok: false, reason: '同じ管理番号は既に追加済みです。', code: 'duplicate' };
      }
    }

    return { ok: true };
  };

  /** 引き取り日の既定値。Asia/Tokyo の当日。 */
  const tokyoTodayYmd = (date) => {
    const d = date instanceof Date ? date : new Date();
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  };

  const isYmd = (value) => /^\d{4}-\d{2}-\d{2}$/.test(norm(value));

  window.CAYANAS_StorePickup = {
    VERSION: PICKUP_VERSION,
    STORE_CUSTOMER_CODE: STORE_CUSTOMER_CODE,
    PROCESS_DONE: PROCESS_DONE,
    LOCATION_STORE: LOCATION_STORE,
    AGGREGATION_CANCELLED: AGGREGATION_CANCELLED,
    DELIVERY: DELIVERY,
    ACCEPT_LEGACY_WAITING: ACCEPT_LEGACY_WAITING,
    norm: norm,
    readValue: readValue,
    isStoreCustomerCode: isStoreCustomerCode,
    isPickupAlreadyDone: isPickupAlreadyDone,
    isPickupEligibleDeliveryStatus: isPickupEligibleDeliveryStatus,
    shouldSetPickupWaiting: shouldSetPickupWaiting,
    resolveStoreDeliveryStatusAfterSlip: resolveStoreDeliveryStatusAfterSlip,
    resolveInboundDeliveryStatusPatch: resolveInboundDeliveryStatusPatch,
    buildPickupPutRecord: buildPickupPutRecord,
    buildWaitingRegisterPutRecord: buildWaitingRegisterPutRecord,
    evaluateWaitingRegisterGate: evaluateWaitingRegisterGate,
    evaluatePickupGate: evaluatePickupGate,
    listMissingPickupConditions: listMissingPickupConditions,
    formatPickupReadMessage: formatPickupReadMessage,
    canAddToPickupCart: canAddToPickupCart,
    tokyoTodayYmd: tokyoTodayYmd,
    isYmd: isYmd,
  };
}());
