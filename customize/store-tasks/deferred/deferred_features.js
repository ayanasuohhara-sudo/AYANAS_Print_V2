(function (root) {
  'use strict';
  // 保留中。App87・App92の読み込み対象には含めない。
  function disabled(name) {
    return async function () {
      const e = new Error(name + 'は保留中のため実行できません。');
      e.code = 'ST_DEFERRED';
      throw e;
    };
  }
  const api = Object.freeze({
    enabled: false,
    detectEstimates: disabled('見積りの自動検出'),
    confirmEstimates: disabled('見積りの自動確定'),
    updateOrderPrices: disabled('App16の価格更新'),
    runScheduledJob: disabled('定期ジョブ')
  });
  root.AYANAS_StoreTasksDeferred = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
