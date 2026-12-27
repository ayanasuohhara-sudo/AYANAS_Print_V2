(function () {
  'use strict';

  /**
   * App19 納品 — 外注追加加工ガード（保存前）
   * 依存: additional_item_engine.js
   *
   * ① 加工登録漏れ（App27 vs App16 item_code）
   * ② 価格未定（App16 price_unconfirmed = 価格未定）
   *
   * unit_price の 0 / 空欄だけでは止めない。
   * 自動追加・価格決定・App27書換はしない。
   * 本番での制御方法は別途承認のため、現在は開発環境だけで有効にする。
   */

  const Engine = window.CAYANAS_AdditionalItemEngine;

  if (!Engine) {
    console.error('[additional_item_guard] additional_item_engine.js を先に読み込んでください。');
    return;
  }

  if (typeof kintone === 'undefined') {
    return;
  }

  if (Number(kintone.app.getId()) !== Engine.APP.delivery) {
    return;
  }

  const DEVELOPMENT_HOST = 'yiuhe8puze3j.cybozu.com';

  if (typeof window.location === 'undefined' || window.location.hostname !== DEVELOPMENT_HOST) {
    console.info('[additional_item_guard] 納品前チェックは開発環境でのみ有効です。');
    return;
  }

  const checkDelivery = async (event) => {
    const record = event.record;

    if (!record) {
      return '';
    }

    // 既存納品書の取消・取消済み伝票の訂正は妨げない。
    if (event.type === 'app.record.edit.submit'
        && String(record.aggregation_status?.value ?? '').trim() === '取消') {
      return '';
    }

    try {
      const results = await Promise.all([
        Engine.findMissingProcessOnDelivery(record),
        Engine.findPriceUnconfirmedOnDelivery(record),
      ]);
      const missingByManageNo = results[0];
      const pendingByManageNo = results[1];
      const hasMissing = missingByManageNo && missingByManageNo.size > 0;
      const hasPending = pendingByManageNo && pendingByManageNo.size > 0;

      if (!hasMissing && !hasPending) {
        return '';
      }

      return Engine.buildDeliveryGuardError(missingByManageNo, pendingByManageNo);
    } catch (err) {
      console.error('[additional_item_guard]', err);
      return '外注追加加工の照合中にエラーが発生したため、納品書を保存していません。\n'
        + Engine.formatKintoneError(err);
    }
  };

  window.CAYANAS_DeliveryAdditionalItemGuard = {
    checkDelivery: checkDelivery,
  };

  kintone.events.on([
    'app.record.create.submit',
    'app.record.edit.submit',
  ], (event) => {
    return checkDelivery(event).then(function (error) {
      if (error) {
        event.error = event.error && event.error !== error
          ? event.error + '\n\n' + error
          : error;
      }
      return event;
    });
  });

})();
