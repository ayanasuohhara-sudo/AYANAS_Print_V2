(function (root) {
  'use strict';

  // 非本番開発用。アプリIDは検証環境で作成した後に設定する。
  // 本番への反映は別途承認が必要。
  const config = {
    VERSION: '0.1.0',
    ENABLED: false,
    ALLOWED_HOSTS: ['localhost', '127.0.0.1'],
    PRODUCTION_HOSTS: ['o5nppg7kb4ly.cybozu.com'],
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
      tasks: null,
      history: null,
      estimates: null,
      settings: null
    },
    FEATURES: {
      // 非本番用。ENABLED と ALLOWED_HOSTS の制限内でのみ動作する。
      estimates: true,
      estimateAutoDetect: true,
      estimateAutoConfirm: true,
      priceUpdate: true,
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
