(function() {
  'use strict';

  /**
   * 和裁士支払明細 App 75 — 作成・確定ロジック
   * 依存: wasai_config.js
   * WASAI_PAYMENT_JS_VERSION: 1.0.5
   */

  if (!window.CAYANAS_Wasai) {
    console.error('[wasai_payment_create] wasai_config.js を先に読み込んでください。');
    return;
  }

  const W = window.CAYANAS_Wasai;

  const PAYMENT_DETAIL = {
    outboundRecordId: W.LINE.outboundRecordId,
    outboundLineId: W.LINE.outboundLineId,
    manageNo: W.LINE.manageNo,
    inboundDate: W.LINE.inboundDate,
    customerName: W.LINE.customerName,
    clientName: W.LINE.clientName,
    kimonoType: W.LINE.kimonoType,
    processingSummary: W.LINE.processingSummary,
    transactionPrice: W.LINE.transactionPrice,
    paymentRate: W.LINE.paymentRate,
    basePaymentAmount: W.LINE.basePaymentAmount,
    adjustmentAmount: W.LINE.adjustmentAmount,
    linePaymentAmount: W.LINE.linePaymentAmount,
    eligibleLineCount: W.LINE.eligibleLineCount,
  };

  const EXCLUDED_INSPECTION = [
    W.INSPECTION.rework,
    W.INSPECTION.hold,
    W.INSPECTION.ng,
  ];

  /** App75 実フォーム照合（period_fro 等の誤記含む） */
  const PAYMENT_HEADER_FIELD_CANDIDATES = {
    paymentStatementNo: ['payment_statement_no'],
    wasaiCode: ['wasai_code'],
    wasaiName: ['wasai_name'],
    tradeName: ['trade_name'],
    periodFrom: ['period_fro', 'period_from'],
    periodTo: ['period_to'],
    inboundPeriodYm: ['inbound_period_ym'],
    paymentDueDate: ['payment_due_date'],
    paymentTotal: ['payment_total'],
    paymentStatus: ['payment_status'],
    paymentStatementLines: ['payment_statement_lines'],
  };

  let paymentFormProperties = null;

  const loadPaymentFormProperties = async () => {
    if (paymentFormProperties) {
      return paymentFormProperties;
    }

    const resp = await kintone.api(
      kintone.api.url('/k/v1/app/form/fields.json', true),
      'GET',
      { app: W.APP.wasaiPayment }
    );

    paymentFormProperties = resp.properties || {};
    return paymentFormProperties;
  };

  const resolvePaymentFieldCode = (properties, logicalKey) => {
    const candidates = PAYMENT_HEADER_FIELD_CANDIDATES[logicalKey];

    if (!candidates) {
      return W.F[logicalKey] || logicalKey;
    }

    for (let i = 0; i < candidates.length; i += 1) {
      if (properties[candidates[i]]) {
        return candidates[i];
      }
    }

    return candidates[0];
  };

  const buildPaymentPostRecord = async (headerValues, detailRows) => {
    const properties = await loadPaymentFormProperties();
    const record = {};

    Object.keys(headerValues).forEach(function(logicalKey) {
      const fieldCode = resolvePaymentFieldCode(properties, logicalKey);
      const fieldProp = properties[fieldCode];

      if (!fieldProp) {
        return;
      }

      let scalar = headerValues[logicalKey];

      if (scalar === null || scalar === undefined || scalar === '') {
        return;
      }

      if (fieldProp.type === 'DROP_DOWN' || fieldProp.type === 'RADIO_BUTTON') {
        scalar = W.pickDropdownValue(fieldProp, [String(scalar)], String(scalar));
      } else {
        scalar = String(scalar);
      }

      record[fieldCode] = { value: scalar };
    });

    const linesCode = resolvePaymentFieldCode(properties, 'paymentStatementLines');
    const linesProp = properties[linesCode];

    if (linesProp && Array.isArray(detailRows) && detailRows.length > 0) {
      record[linesCode] = { value: detailRows };
    }

    return record;
  };

  const flattenPayableLines = (records) => {
    const result = [];

    records.forEach(function(rec) {
      const table = rec[W.F.outboundLines];

      if (!table || !Array.isArray(table.value)) {
        return;
      }

      table.value.forEach(function(row) {
        result.push({
          outboundRecord: rec,
          outboundRecordId: String(rec.$id.value),
          lineRow: row,
          lineId: String(row.id),
          wasaiCode: String(W.getFieldValue(rec, W.F.wasaiCode) ?? '').trim(),
          manageNo: String(W.getFieldValue(row.value, W.LINE.manageNo) ?? '').trim(),
          inboundDate: String(W.getFieldValue(row.value, W.LINE.inboundDate) ?? '').trim(),
          lineStatus: String(W.getFieldValue(row.value, W.LINE.lineStatus) ?? '').trim(),
          billingStatus: String(W.getFieldValue(row.value, W.LINE.billingStatus) ?? '').trim(),
          inspectionResult: String(W.getFieldValue(row.value, W.LINE.inspectionResult) ?? '').trim(),
          paymentStatementNo: String(W.getFieldValue(row.value, W.LINE.paymentStatementNo) ?? '').trim(),
          lineValues: row.value,
        });
      });
    });

    return result;
  };

  const isPayableLine = (entry, wasaiCode, periodFrom, periodTo) => {
    if (entry.wasaiCode !== wasaiCode) {
      return false;
    }

    if (entry.billingStatus !== W.BILLING_STATUS.unbilled) {
      return false;
    }

    if (entry.paymentStatementNo !== '') {
      return false;
    }

    if (entry.inboundDate === '') {
      return false;
    }

    if (entry.inboundDate < periodFrom || entry.inboundDate > periodTo) {
      return false;
    }

    if (EXCLUDED_INSPECTION.indexOf(entry.inspectionResult) >= 0) {
      return false;
    }

    // 入庫済以降（検品前含む）を支払明細対象とする。再加工・保留等は上の検品除外で弾く。
    const okStatus = entry.lineStatus === W.LINE_STATUS.inbound
      || entry.lineStatus === W.LINE_STATUS.inspectionOk
      || entry.lineStatus === W.LINE_STATUS.payTarget;

    if (!okStatus) {
      return false;
    }

    return true;
  };

  const generatePaymentStatementNo = () => {
    const now = new Date();
    const ymd = now.getFullYear()
      + String(now.getMonth() + 1).padStart(2, '0')
      + String(now.getDate()).padStart(2, '0');

    return 'WP-' + ymd + '-' + String(Date.now()).slice(-6);
  };

  const buildPaymentDetailRow = (entry) => ({
    value: {
      [PAYMENT_DETAIL.outboundRecordId]: { value: entry.outboundRecordId },
      [PAYMENT_DETAIL.outboundLineId]: { value: entry.lineId },
      [PAYMENT_DETAIL.manageNo]: { value: entry.manageNo },
      [PAYMENT_DETAIL.inboundDate]: { value: entry.inboundDate },
      [PAYMENT_DETAIL.customerName]: { value: W.getFieldValue(entry.lineValues, W.LINE.customerName) },
      [PAYMENT_DETAIL.clientName]: { value: W.getFieldValue(entry.lineValues, W.LINE.clientName) },
      [PAYMENT_DETAIL.kimonoType]: { value: W.getFieldValue(entry.lineValues, W.LINE.kimonoType) },
      [PAYMENT_DETAIL.processingSummary]: { value: W.getFieldValue(entry.lineValues, W.LINE.processingSummary) },
      [PAYMENT_DETAIL.transactionPrice]: { value: W.getFieldValue(entry.lineValues, W.LINE.transactionPrice) },
      [PAYMENT_DETAIL.paymentRate]: { value: W.getFieldValue(entry.lineValues, W.LINE.paymentRate) },
      [PAYMENT_DETAIL.basePaymentAmount]: { value: W.getFieldValue(entry.lineValues, W.LINE.basePaymentAmount) },
      [PAYMENT_DETAIL.adjustmentAmount]: { value: W.getFieldValue(entry.lineValues, W.LINE.adjustmentAmount) },
      [PAYMENT_DETAIL.linePaymentAmount]: { value: String(getLinePaymentAmount(entry.lineValues)) },
      [PAYMENT_DETAIL.eligibleLineCount]: { value: W.getFieldValue(entry.lineValues, W.LINE.eligibleLineCount) },
    },
  });

  const getLinePaymentAmount = (lineValues) => {
    const paymentAmount = W.getFieldValue(lineValues, W.LINE.paymentAmount);

    if (paymentAmount !== '' && paymentAmount !== null && paymentAmount !== undefined) {
      return W.toNumber(paymentAmount);
    }

    return W.toNumber(W.getFieldValue(lineValues, W.LINE.basePaymentAmount));
  };

  const sumPaymentTotal = (entries) => entries.reduce(function(sum, entry) {
    return sum + getLinePaymentAmount(entry.lineValues);
  }, 0);

  const getDeliveryDetailAmount = (rowValue) => {
    const amount = W.toNumber(W.getFieldValue(rowValue, 'amount'));

    if (amount > 0) {
      return amount;
    }

    const unitPrice = W.toNumber(W.getFieldValue(rowValue, 'unit_price'));
    const qty = W.toNumber(W.getFieldValue(rowValue, 'qty')) || 1;

    return unitPrice * qty;
  };

  /**
   * 納品明細行から支払用の取引価格を解決する。
   * eligibleItemNames がある場合は同名行のみ合算（和裁対象品を優先）。
   * @returns {{found:boolean, amount:number, usedFallback:boolean, matchedItems:Array, deliveryNo:string|null}}
   */
  const resolveTransactionPriceFromDelivery = (deliveries, manageNo, eligibleItemNames) => {
    const candidates = W.expandManageNoCandidates(manageNo);
    const candidateSet = {};

    candidates.forEach(function(c) {
      candidateSet[c] = true;
    });

    const hits = [];

    (deliveries || []).forEach(function(delivery) {
      const table = delivery.delivery_detail;
      const rows = table && Array.isArray(table.value) ? table.value : [];
      const deliveryNo = String(W.getFieldValue(delivery, 'delivery_no') ?? '').trim();
      const deliveryDate = String(W.getFieldValue(delivery, 'delivery_date') ?? '').trim();

      rows.forEach(function(row) {
        const rowManage = String(W.getFieldValue(row.value, 'manage_no') ?? '').trim();

        if (!candidateSet[rowManage]) {
          return;
        }

        hits.push({
          deliveryNo: deliveryNo,
          deliveryDate: deliveryDate,
          itemName: String(W.getFieldValue(row.value, 'item_name') ?? '').trim(),
          amount: getDeliveryDetailAmount(row.value),
          rowValue: row.value,
        });
      });
    });

    if (hits.length === 0) {
      return {
        found: false,
        amount: 0,
        usedFallback: false,
        matchedItems: [],
        deliveryNo: null,
      };
    }

    hits.sort(function(a, b) {
      if (a.deliveryDate === b.deliveryDate) {
        return 0;
      }

      return a.deliveryDate < b.deliveryDate ? 1 : -1;
    });

    const latestDate = hits[0].deliveryDate;
    const latestHits = hits.filter(function(h) {
      return h.deliveryDate === latestDate;
    });

    const names = (eligibleItemNames || []).map(function(n) {
      return String(n ?? '').trim();
    }).filter(Boolean);

    let matched = latestHits;
    let usedFallback = false;

    if (names.length > 0) {
      const named = latestHits.filter(function(h) {
        return names.indexOf(h.itemName) >= 0;
      });

      if (named.length > 0) {
        matched = named;
      } else {
        usedFallback = true;
      }
    }

    const amount = matched.reduce(function(sum, h) {
      return sum + h.amount;
    }, 0);

    return {
      found: true,
      amount: amount,
      usedFallback: usedFallback,
      matchedItems: matched.map(function(h) {
        return { itemName: h.itemName, amount: h.amount };
      }),
      deliveryNo: matched[0] ? matched[0].deliveryNo : hits[0].deliveryNo,
    };
  };

  const collectSnapshotItemNames = (outboundRecord, manageNo) => {
    const table = outboundRecord && outboundRecord[W.F.paymentSnapshots];
    const rows = table && Array.isArray(table.value) ? table.value : [];
    const candidates = W.expandManageNoCandidates(manageNo);
    const candidateSet = {};

    candidates.forEach(function(c) {
      candidateSet[c] = true;
    });

    const names = [];

    rows.forEach(function(row) {
      const snapManage = String(
        W.getFieldValue(row.value, W.LINE.snapshotManageNo)
        || W.getFieldValue(row.value, W.LINE.manageNo)
        || ''
      ).trim();

      if (snapManage && !candidateSet[snapManage]) {
        return;
      }

      const itemName = String(W.getFieldValue(row.value, W.LINE.itemName) ?? '').trim();

      if (itemName && names.indexOf(itemName) < 0) {
        names.push(itemName);
      }
    });

    return names;
  };

  const fetchDeliveriesByCustomerCode = async (customerCode) => {
    const code = String(customerCode ?? '').trim();

    if (!code) {
      return [];
    }

    const records = [];
    const limit = 500;
    let offset = 0;

    while (true) {
      const chunk = await W.fetchRecords(
        W.APP.delivery,
        W.LINE.customerCode + ' = "' + W.escapeQueryValue(code) + '"'
          + ' order by delivery_date desc, $id desc limit ' + limit + ' offset ' + offset
      );

      records.push.apply(records, chunk);

      if (chunk.length < limit) {
        break;
      }

      offset += limit;
    }

    return records;
  };

  const markOutboundLines = async (entries, patch, paymentStatementNo) => {
    const byRecord = new Map();

    entries.forEach(function(entry) {
      if (!byRecord.has(entry.outboundRecordId)) {
        byRecord.set(entry.outboundRecordId, {
          record: entry.outboundRecord,
          lineIds: new Set(),
        });
      }

      byRecord.get(entry.outboundRecordId).lineIds.add(entry.lineId);
    });

    const tasks = [];

    byRecord.forEach(function(bundle, recordId) {
      const table = bundle.record[W.F.outboundLines];
      const linePatch = Object.assign({}, patch);

      if (paymentStatementNo !== undefined && paymentStatementNo !== null) {
        linePatch[W.LINE.paymentStatementNo] = paymentStatementNo;
      }

      const rows = table.value.map(function(row) {
        if (!bundle.lineIds.has(String(row.id))) {
          return { id: row.id, value: {} };
        }

        const value = {};

        Object.keys(linePatch).forEach(function(key) {
          value[key] = { value: linePatch[key] };
        });

        return { id: row.id, value: value };
      });

      tasks.push(kintone.api(
        kintone.api.url('/k/v1/record.json', true),
        'PUT',
        {
          app: W.APP.wasaiOutbound,
          id: recordId,
          record: {
            [W.F.outboundLines]: { value: rows },
          },
        }
      ));
    });

    await Promise.all(tasks);
  };

  /**
   * @param {string} wasaiCode
   * @param {string} inboundYm YYYY-MM
   */
  const fetchPayableLines = async (wasaiCode, inboundYm) => {
    const bounds = W.inboundPeriodBounds(inboundYm);
    const records = await W.fetchRecords(
      W.APP.wasaiOutbound,
      W.F.wasaiCode + ' = "' + W.escapeQueryValue(wasaiCode) + '" order by $id desc limit 500'
    );

    const flat = flattenPayableLines(records);

    return flat.filter(function(entry) {
      return isPayableLine(entry, wasaiCode, bounds.from, bounds.to);
    });
  };

  const createPaymentStatement = async (wasaiCode, inboundYm, wasaiName, tradeName) => {
    const bounds = W.inboundPeriodBounds(inboundYm);
    const payable = await fetchPayableLines(wasaiCode, inboundYm);

    if (payable.length === 0) {
      throw new Error('対象となる出庫明細がありません。');
    }

    const paymentStatementNo = generatePaymentStatementNo();
    const paymentTotal = sumPaymentTotal(payable);
    const dueDate = W.paymentDueDateForInboundYm(inboundYm);

    const postRecord = await buildPaymentPostRecord({
      paymentStatementNo: paymentStatementNo,
      wasaiCode: wasaiCode,
      wasaiName: wasaiName || '',
      tradeName: tradeName || '',
      periodFrom: bounds.from,
      periodTo: bounds.to,
      inboundPeriodYm: inboundYm,
      paymentDueDate: dueDate,
      paymentTotal: String(paymentTotal),
      paymentStatus: W.PAYMENT_STATUS.drafting,
    }, payable.map(buildPaymentDetailRow));

    if (Object.keys(postRecord).length === 0) {
      throw new Error('App75にPOST可能なフィールドがありません。フォーム設定を確認してください。');
    }

    const resp = await kintone.api(
      kintone.api.url('/k/v1/record.json', true),
      'POST',
      {
        app: W.APP.wasaiPayment,
        record: postRecord,
      }
    );

    await markOutboundLines(payable, {
      [W.LINE.billingStatus]: W.BILLING_STATUS.drafting,
    });

    return {
      recordId: resp.id,
      paymentStatementNo: paymentStatementNo,
      count: payable.length,
      paymentTotal: paymentTotal,
    };
  };

  const confirmPaymentStatement = async (paymentRecordId) => {
    const resp = await kintone.api(
      kintone.api.url('/k/v1/record.json', true),
      'GET',
      { app: W.APP.wasaiPayment, id: paymentRecordId }
    );

    const record = resp.record;
    const status = String(W.getFieldValue(record, W.F.paymentStatus) ?? '').trim();

    if (status !== W.PAYMENT_STATUS.drafting) {
      throw new Error('「作成中」の明細のみ確定できます。');
    }

    const paymentStatementNo = String(W.getFieldValue(record, W.F.paymentStatementNo) ?? '').trim();
    const detailTable = record[W.F.paymentStatementLines];
    const entries = [];

    if (detailTable && Array.isArray(detailTable.value)) {
      const outboundRecords = await W.fetchRecords(
        W.APP.wasaiOutbound,
        'order by $id desc limit 500'
      );
      const flat = flattenPayableLines(outboundRecords);

      detailTable.value.forEach(function(detailRow) {
        const outboundRecordId = String(W.getFieldValue(detailRow.value, PAYMENT_DETAIL.outboundRecordId) ?? '').trim();
        const outboundLineId = String(W.getFieldValue(detailRow.value, PAYMENT_DETAIL.outboundLineId) ?? '').trim();

        const match = flat.find(function(entry) {
          return entry.outboundRecordId === outboundRecordId
            && entry.lineId === outboundLineId;
        });

        if (match) {
          entries.push(match);
        }
      });
    }

    await markOutboundLines(entries, {
      [W.LINE.billingStatus]: W.BILLING_STATUS.billed,
      [W.LINE.lineStatus]: W.LINE_STATUS.billed,
    }, paymentStatementNo);

    const now = new Date();
    const confirmedAt = now.toISOString();

    await kintone.api(
      kintone.api.url('/k/v1/record.json', true),
      'PUT',
      {
        app: W.APP.wasaiPayment,
        id: paymentRecordId,
        record: {
          [W.F.paymentStatus]: { value: W.PAYMENT_STATUS.confirmed },
          [W.F.confirmedAt]: { value: confirmedAt },
        },
      }
    );
  };

  const cancelPaymentStatement = async (paymentRecordId) => {
    const resp = await kintone.api(
      kintone.api.url('/k/v1/record.json', true),
      'GET',
      { app: W.APP.wasaiPayment, id: paymentRecordId }
    );

    const record = resp.record;
    const status = String(W.getFieldValue(record, W.F.paymentStatus) ?? '').trim();

    if (status !== W.PAYMENT_STATUS.drafting && status !== W.PAYMENT_STATUS.confirmed) {
      throw new Error('取消できる状態ではありません。');
    }

    const detailTable = record[W.F.paymentStatementLines];
    const outboundRecords = await W.fetchRecords(
      W.APP.wasaiOutbound,
      'order by $id desc limit 500'
    );
    const flat = flattenPayableLines(outboundRecords);
    const entries = [];

    if (detailTable && Array.isArray(detailTable.value)) {
      detailTable.value.forEach(function(detailRow) {
        const outboundRecordId = String(W.getFieldValue(detailRow.value, PAYMENT_DETAIL.outboundRecordId) ?? '').trim();
        const outboundLineId = String(W.getFieldValue(detailRow.value, PAYMENT_DETAIL.outboundLineId) ?? '').trim();

        const match = flat.find(function(entry) {
          return entry.outboundRecordId === outboundRecordId
            && entry.lineId === outboundLineId;
        });

        if (match) {
          entries.push(match);
        }
      });
    }

    await markOutboundLines(entries, {
      [W.LINE.billingStatus]: W.BILLING_STATUS.unbilled,
      [W.LINE.lineStatus]: W.LINE_STATUS.inspectionOk,
      [W.LINE.paymentStatementNo]: '',
    }, '');

    await kintone.api(
      kintone.api.url('/k/v1/record.json', true),
      'PUT',
      {
        app: W.APP.wasaiPayment,
        id: paymentRecordId,
        record: {
          [W.F.paymentStatus]: { value: W.PAYMENT_STATUS.cancel },
        },
      }
    );
  };

  /**
   * 作成中の支払明細について、納品書(App19)の金額を再取込する。
   * 出庫時スナップショットが0のまま／納品時に金額訂正したケース向け。
   */
  const refreshPaymentPricesFromDelivery = async (paymentRecordId) => {
    const resp = await kintone.api(
      kintone.api.url('/k/v1/record.json', true),
      'GET',
      { app: W.APP.wasaiPayment, id: paymentRecordId }
    );

    const record = resp.record;
    const status = String(W.getFieldValue(record, W.F.paymentStatus) ?? '').trim();

    if (status !== W.PAYMENT_STATUS.drafting) {
      throw new Error('「作成中」の明細のみ納品書金額を再取込できます。');
    }

    const detailTable = record[W.F.paymentStatementLines];

    if (!detailTable || !Array.isArray(detailTable.value) || detailTable.value.length === 0) {
      throw new Error('支払明細行がありません。');
    }

    const outboundCache = new Map();
    const deliveryCache = new Map();
    const outboundPatches = new Map();

    const updated = [];
    const unchanged = [];
    const notFound = [];
    const stillZero = [];

    const nextDetailRows = [];

    for (let i = 0; i < detailTable.value.length; i += 1) {
      const detailRow = detailTable.value[i];
      const manageNo = String(W.getFieldValue(detailRow.value, PAYMENT_DETAIL.manageNo) ?? '').trim();
      const outboundRecordId = String(
        W.getFieldValue(detailRow.value, PAYMENT_DETAIL.outboundRecordId) ?? ''
      ).trim();
      const outboundLineId = String(
        W.getFieldValue(detailRow.value, PAYMENT_DETAIL.outboundLineId) ?? ''
      ).trim();
      const paymentRate = W.toNumber(
        W.getFieldValue(detailRow.value, PAYMENT_DETAIL.paymentRate)
      );
      const adjustment = W.toNumber(
        W.getFieldValue(detailRow.value, PAYMENT_DETAIL.adjustmentAmount)
      );
      const prevPrice = W.toNumber(
        W.getFieldValue(detailRow.value, PAYMENT_DETAIL.transactionPrice)
      );

      const rowOut = {
        id: detailRow.id,
        value: Object.assign({}, detailRow.value),
      };

      if (!manageNo || !outboundRecordId) {
        notFound.push({ manageNo: manageNo || '(空)', reason: '管理番号または出庫IDなし' });
        nextDetailRows.push(rowOut);
        continue;
      }

      if (!outboundCache.has(outboundRecordId)) {
        const obResp = await kintone.api(
          kintone.api.url('/k/v1/record.json', true),
          'GET',
          { app: W.APP.wasaiOutbound, id: outboundRecordId }
        );
        outboundCache.set(outboundRecordId, obResp.record);
      }

      const outboundRecord = outboundCache.get(outboundRecordId);
      const lineTable = outboundRecord[W.F.outboundLines];
      const outboundLine = (lineTable && lineTable.value || []).find(function(row) {
        return String(row.id) === outboundLineId;
      });

      const customerCode = outboundLine
        ? String(W.getFieldValue(outboundLine.value, W.LINE.customerCode) ?? '').trim()
        : '';

      if (!customerCode) {
        notFound.push({ manageNo: manageNo, reason: '出庫行の顧客コードなし' });
        nextDetailRows.push(rowOut);
        continue;
      }

      if (!deliveryCache.has(customerCode)) {
        deliveryCache.set(customerCode, await fetchDeliveriesByCustomerCode(customerCode));
      }

      const eligibleNames = collectSnapshotItemNames(outboundRecord, manageNo);
      const resolved = resolveTransactionPriceFromDelivery(
        deliveryCache.get(customerCode),
        manageNo,
        eligibleNames
      );

      if (!resolved.found) {
        notFound.push({ manageNo: manageNo, reason: '納品書に管理番号なし' });
        nextDetailRows.push(rowOut);
        continue;
      }

      const nextPrice = resolved.amount;
      const rateFromOutbound = outboundLine
        ? W.toNumber(W.getFieldValue(outboundLine.value, W.LINE.paymentRate))
        : 0;
      const rate = paymentRate > 0 ? paymentRate : rateFromOutbound;
      const effectiveRate = rate > 0
        ? rate
        : W.getPaymentRate(customerCode);
      const basePaymentAmount = nextPrice * effectiveRate;
      const linePaymentAmount = basePaymentAmount + adjustment;

      rowOut.value[PAYMENT_DETAIL.transactionPrice] = { value: String(nextPrice) };
      rowOut.value[PAYMENT_DETAIL.paymentRate] = { value: String(effectiveRate) };
      rowOut.value[PAYMENT_DETAIL.basePaymentAmount] = { value: String(basePaymentAmount) };
      rowOut.value[PAYMENT_DETAIL.linePaymentAmount] = { value: String(linePaymentAmount) };

      if (Math.abs(nextPrice - prevPrice) < 0.0001) {
        unchanged.push({
          manageNo: manageNo,
          transactionPrice: nextPrice,
          deliveryNo: resolved.deliveryNo,
        });
      } else {
        updated.push({
          manageNo: manageNo,
          before: prevPrice,
          after: nextPrice,
          paymentAmount: linePaymentAmount,
          deliveryNo: resolved.deliveryNo,
          usedFallback: resolved.usedFallback,
          items: resolved.matchedItems,
        });
      }

      if (nextPrice <= 0) {
        stillZero.push({ manageNo: manageNo, deliveryNo: resolved.deliveryNo });
      }

      if (outboundLine) {
        if (!outboundPatches.has(outboundRecordId)) {
          outboundPatches.set(outboundRecordId, {
            record: outboundRecord,
            linePatches: new Map(),
            snapPatches: [],
          });
        }

        const bundle = outboundPatches.get(outboundRecordId);
        bundle.linePatches.set(outboundLineId, {
          [W.LINE.transactionPrice]: String(nextPrice),
          [W.LINE.paymentRate]: String(effectiveRate),
          [W.LINE.basePaymentAmount]: String(basePaymentAmount),
          [W.LINE.paymentAmount]: String(basePaymentAmount),
        });

        const snapTable = outboundRecord[W.F.paymentSnapshots];
        const snapRows = snapTable && Array.isArray(snapTable.value) ? snapTable.value : [];
        const candidateSet = {};
        W.expandManageNoCandidates(manageNo).forEach(function(c) {
          candidateSet[c] = true;
        });

        snapRows.forEach(function(snapRow) {
          const snapManage = String(
            W.getFieldValue(snapRow.value, W.LINE.snapshotManageNo)
            || W.getFieldValue(snapRow.value, W.LINE.manageNo)
            || ''
          ).trim();

          if (snapManage && !candidateSet[snapManage]) {
            return;
          }

          const itemName = String(W.getFieldValue(snapRow.value, W.LINE.itemName) ?? '').trim();
          const matchedItem = resolved.matchedItems.find(function(it) {
            return it.itemName === itemName;
          });
          const itemPrice = matchedItem ? matchedItem.amount : (
            resolved.matchedItems.length === 1 ? resolved.matchedItems[0].amount : nextPrice
          );
          const itemBase = itemPrice * effectiveRate;

          bundle.snapPatches.push({
            id: snapRow.id,
            value: {
              [W.LINE.snapshotTransactionPrice]: { value: String(itemPrice) },
              [W.LINE.transactionPrice]: { value: String(itemPrice) },
              [W.LINE.snapshotPaymentRate]: { value: String(effectiveRate) },
              [W.LINE.paymentRate]: { value: String(effectiveRate) },
              [W.LINE.lineBasePaymentAmount]: { value: String(itemBase) },
            },
          });
        });
      }

      nextDetailRows.push(rowOut);
    }

    const paymentTotal = nextDetailRows.reduce(function(sum, row) {
      return sum + W.toNumber(W.getFieldValue(row.value, PAYMENT_DETAIL.linePaymentAmount));
    }, 0);

    const properties = await loadPaymentFormProperties();
    const totalField = resolvePaymentFieldCode(properties, 'paymentTotal');
    const linesField = resolvePaymentFieldCode(properties, 'paymentStatementLines');

    await kintone.api(
      kintone.api.url('/k/v1/record.json', true),
      'PUT',
      {
        app: W.APP.wasaiPayment,
        id: paymentRecordId,
        record: {
          [totalField]: { value: String(paymentTotal) },
          [linesField]: { value: nextDetailRows },
        },
      }
    );

    const outboundTasks = [];

    outboundPatches.forEach(function(bundle, recordId) {
      const lineTable = bundle.record[W.F.outboundLines];
      const lineRows = (lineTable && lineTable.value || []).map(function(row) {
        const patch = bundle.linePatches.get(String(row.id));

        if (!patch) {
          return { id: row.id, value: {} };
        }

        const value = {};
        Object.keys(patch).forEach(function(key) {
          value[key] = { value: patch[key] };
        });

        return { id: row.id, value: value };
      });

      const putRecord = {
        [W.F.outboundLines]: { value: lineRows },
      };

      if (bundle.snapPatches.length > 0 && bundle.record[W.F.paymentSnapshots]) {
        const existingSnaps = bundle.record[W.F.paymentSnapshots].value || [];
        const snapById = {};
        bundle.snapPatches.forEach(function(p) {
          snapById[String(p.id)] = p.value;
        });

        putRecord[W.F.paymentSnapshots] = {
          value: existingSnaps.map(function(row) {
            const patchValue = snapById[String(row.id)];

            if (!patchValue) {
              return { id: row.id, value: {} };
            }

            return { id: row.id, value: patchValue };
          }),
        };
      }

      outboundTasks.push(kintone.api(
        kintone.api.url('/k/v1/record.json', true),
        'PUT',
        {
          app: W.APP.wasaiOutbound,
          id: recordId,
          record: putRecord,
        }
      ));
    });

    if (outboundTasks.length > 0) {
      await Promise.all(outboundTasks);
    }

    return {
      paymentTotal: paymentTotal,
      updatedCount: updated.length,
      unchangedCount: unchanged.length,
      notFoundCount: notFound.length,
      stillZeroCount: stillZero.length,
      updated: updated,
      unchanged: unchanged,
      notFound: notFound,
      stillZero: stillZero,
    };
  };

  const markPaymentPaid = async (paymentRecordId, paymentDate) => {
    const resp = await kintone.api(
      kintone.api.url('/k/v1/record.json', true),
      'GET',
      { app: W.APP.wasaiPayment, id: paymentRecordId }
    );

    const record = resp.record;
    const status = String(W.getFieldValue(record, W.F.paymentStatus) ?? '').trim();

    if (status !== W.PAYMENT_STATUS.confirmed) {
      throw new Error('「確定」状態の明細のみ支払済にできます。');
    }

    const paymentStatementNo = String(W.getFieldValue(record, W.F.paymentStatementNo) ?? '').trim();
    const detailTable = record[W.F.paymentStatementLines];
    const outboundRecords = await W.fetchRecords(
      W.APP.wasaiOutbound,
      'order by $id desc limit 500'
    );
    const flat = flattenPayableLines(outboundRecords);
    const entries = [];

    if (detailTable && Array.isArray(detailTable.value)) {
      detailTable.value.forEach(function(detailRow) {
        const outboundRecordId = String(W.getFieldValue(detailRow.value, PAYMENT_DETAIL.outboundRecordId) ?? '').trim();
        const outboundLineId = String(W.getFieldValue(detailRow.value, PAYMENT_DETAIL.outboundLineId) ?? '').trim();

        const match = flat.find(function(entry) {
          return entry.outboundRecordId === outboundRecordId
            && entry.lineId === outboundLineId;
        });

        if (match) {
          entries.push(match);
        }
      });
    }

    await markOutboundLines(entries, {
      [W.LINE.billingStatus]: W.BILLING_STATUS.paid,
      [W.LINE.lineStatus]: W.LINE_STATUS.paid,
    }, paymentStatementNo);

    await kintone.api(
      kintone.api.url('/k/v1/record.json', true),
      'PUT',
      {
        app: W.APP.wasaiPayment,
        id: paymentRecordId,
        record: {
          [W.F.paymentStatus]: { value: W.PAYMENT_STATUS.paid },
          [W.F.paymentDate]: { value: paymentDate || '' },
        },
      }
    );
  };

  window.CAYANAS_WasaiPayment = {
    fetchPayableLines: fetchPayableLines,
    createPaymentStatement: createPaymentStatement,
    confirmPaymentStatement: confirmPaymentStatement,
    cancelPaymentStatement: cancelPaymentStatement,
    markPaymentPaid: markPaymentPaid,
    refreshPaymentPricesFromDelivery: refreshPaymentPricesFromDelivery,
    resolveTransactionPriceFromDelivery: resolveTransactionPriceFromDelivery,
    getDeliveryDetailAmount: getDeliveryDetailAmount,
  };

})();
