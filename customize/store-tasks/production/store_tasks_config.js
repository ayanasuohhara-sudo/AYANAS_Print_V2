(function (root) {
  'use strict';

  // 本番用（段階B）。価格入力、定期ジョブ、公式LINE自動連携は無効。
  const config = {
    VERSION: '0.1.0',
    ENABLED: true,
    ALLOWED_HOSTS: ['o5nppg7kb4ly.cybozu.com'],
    PRODUCTION_HOSTS: [],
    STORE_CODE: 'A550',
    APPS: {
      order: 16,
      delivery: 19,
      customer: 96,
      portal: 87,
      calendar: 92,
      invoice: 35,
      payment: 97,
      corporatePayment: 21,
      tasks: 100,
      history: 101,
      estimates: 102,
      settings: 103
    },
    FEATURES: {
      // ENABLED と ALLOWED_HOSTS の制限内でのみ動作する。
      estimates: true,
      estimateAutoDetect: true,
      estimateAutoConfirm: true,
      priceUpdate: false,
      // タスク・見積りと履歴を、kintoneの一括リクエストで同時に保存する。
      atomicWrites: true,
      scheduledJob: false,
      lineAutomation: false,
      longPickup: false
    },
    READ_ORDER_COMMENTS: true,
    REFRESH_MS: 120000
  };

  root.AYANAS_StoreTasksConfig = config;
  if (typeof module !== 'undefined' && module.exports) module.exports = config;
})(typeof window !== 'undefined' ? window : globalThis);
