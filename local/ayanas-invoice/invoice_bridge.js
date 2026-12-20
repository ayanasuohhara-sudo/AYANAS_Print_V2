(() => {
    'use strict';

    /**
     * AYANAS Invoice
     * invoice_bridge.js
     *
     * 後方互換のため全モジュールを window.InvoiceCreate に統合する。
     */

    const InvoiceCreate = {};

    const configKeys = [
        'NO_DATA_MESSAGE',
        'INVOICE_NO_ASSIGN_ERROR',
        'INVOICE_VALIDATION_MESSAGES',
        'INVOICE_STATUS_CREATING',
        'INVOICE_STATUS_CONFIRMED',
        'INVOICE_STATUS_CANCELLED',
        'INVOICE_CANCEL_BLOCKED_PAID_ERROR',
        'INVOICE_CANCEL_CONFIRMED_DIALOG',
        'INVOICE_CANCEL_CONFIRMED_MESSAGE',
        'INVOICE_COMPLETE_MESSAGE',
        'INVOICE_CONFIRM_MESSAGE',
        'INVOICE_CONFIRM_DIALOG',
        'INVOICE_CANCEL_MESSAGE',
        'INVOICE_CANCEL_DIALOG',
        'INVOICE_VOID_BLOCKED_ERROR',
        'INVOICED_IMPORT_ERROR',
        'INVOICE_NO_IMPORT_ERROR',
        'DELIVERY_INVOICE_STATUS_UNINVOICED',
        'DELIVERY_INVOICE_STATUS_CREATING',
        'DELIVERY_INVOICE_STATUS_INVOICED',
        'PAYMENT_STATUS_LABELS',
        'PAYMENT_STATUS_UNPAID',
        'PAYMENT_STATUS_PARTIAL',
        'PAYMENT_STATUS_PAID',
        'COLLECTION_STATUS_LABELS',
        'COLLECTION_STATUS_UNCOLLECTED',
        'COLLECTION_STATUS_PARTIAL',
        'COLLECTION_STATUS_COLLECTED',
        'CLOSING_OPTIONS',
        'CLOSING',
        'INVOICE_FIELDS',
        'INVOICE_DETAIL_FIELDS',
    ];

    configKeys.forEach((key) => {
        InvoiceCreate[key] = InvoiceConfig[key];
    });

    InvoiceCreate.fetchCustomerClosingOptions = (...args) => (
        InvoiceUtils.fetchCustomerClosingOptions(...args)
    );

    InvoiceCreate.resolveKintoneClosingValues = (...args) => (
        InvoiceUtils.resolveKintoneClosingValues(...args)
    );

    const calcMethods = [
        'resolveClosingPeriod',
        'resolveCustomerBillingPeriod',
        'resolveExecutionFetchPeriod',
        'getExecutionTargetClosingDays',
        'fetchCustomerByCode',
        'searchCustomersByKeyword',
        'validateCustomerClosingDay',
        'buildInvoiceDetails',
        'calculateSummary',
        'toInvoiceDetailFieldValue',
        'getInvoiceInCharge',
        'buildMonthlyInvoiceRecord',
        'resolveBulkFetchPeriod',
        'resolveBulkMonthPeriod',
        'resolveBulkBillingJobs',
        'resolveBulkJobsForExecution',
        'resolveBulkFetchPeriodForExecution',
        'resolveBulkExecutionContext',
        'resolveBillingPeriodContext',
        'resolveEffectiveDeliveryTo',
        'fetchAllCustomers',
        'fetchCustomersByClosingDays',
        'fetchLiveInvoiceClosingOptions',
        'resolveLiveSavedClosingDate',
        'groupDeliveriesByCustomerCode',
        'calculateBalance',
        'validateInvoiceBeforeSave',
        'buildInvoiceCompletion',
        'derivePaymentStatus',
        'calculatePaymentBalance',
        'getTaxInclusiveInvoiceAmount',
        'calculateAccountsReceivable',
        'calculateOverdueDays',
        'deriveCollectionStatus',
        'computeReceivableDisplay',
    ];

    calcMethods.forEach((method) => {
        InvoiceCreate[method] = (...args) => InvoiceCalc[method](...args);
    });

    const importMethods = [
        'fetchUninvoicedDeliveries',
        'fetchDeliveriesByDateRange',
        'fetchAllUninvoicedDeliveries',
        'fetchAllUninvoicedDeliveriesInPeriod',
        'fetchDeliveries',
        'buildInvoiceDetailFromDeliveryRow',
        'resolveImportContext',
        'importUninvoicedData',
        'buildInvoiceData',
        'collectDeliveryNosFromRecord',
        'fetchDeliveryIdsByNos',
        'resolveDeliveryIdsForRecord',
        'fetchDeliveryMapByNos',
        'markDeliveriesAsInvoiced',
    ];

    importMethods.forEach((method) => {
        InvoiceCreate[method] = (...args) => InvoiceImport[method](...args);
    });

    const numberMethods = [
        'isInvoiceNoTaken',
        'fetchMaxInvoiceNoSequence',
        'generateNextInvoiceNo',
        'generateUniqueInvoiceNo',
        'assignInvoiceNoForSave',
    ];

    numberMethods.forEach((method) => {
        InvoiceCreate[method] = (...args) => InvoiceNumber[method](...args);
    });

    const confirmMethods = [
        'buildInvoiceConfirmUpdate',
        'validateDeliveriesForConfirm',
        'writeBackDeliveriesAsInvoiced',
        'updateDeliveriesOnConfirm',
        'updateInvoiceStatus',
        'confirmInvoiceRecord',
        'persistInvoiceRecordBeforeConfirm',
        'confirmInvoice',
        'fetchInvoiceRecord',
        'fetchInvoiceByNo',
        'markInvoicedAfterPrint',
    ];

    confirmMethods.forEach((method) => {
        InvoiceCreate[method] = (...args) => InvoiceConfirm[method](...args);
    });

    const cancelMethods = [
        'buildInvoiceVoidUpdate',
        'buildInvoiceConfirmedCancelUpdate',
        'updateDeliveriesOnCancel',
        'updateArOnCancel',
        'assertCancelAllowedByPayment',
        'voidInvoice',
        'cancelConfirmedInvoice',
        'cancelInvoiceFromDetail',
    ];

    cancelMethods.forEach((method) => {
        InvoiceCreate[method] = (...args) => InvoiceCancel[method](...args);
    });

    InvoiceCreate.getInvoiceAppId = () => InvoiceConfig.getAppId('INVOICE');
    InvoiceCreate.getCustomerAppId = () => InvoiceConfig.getAppId('CUSTOMER');
    InvoiceCreate.getDeliveryAppId = () => InvoiceConfig.getAppId('DELIVERY');
    InvoiceCreate.getOrderAppId = () => InvoiceConfig.getAppId('ORDER');
    InvoiceCreate.getPaymentAppId = () => InvoiceConfig.getAppId('PAYMENT');

    if (typeof PaymentCreate !== 'undefined') {
        InvoiceCreate.buildPaymentCreateUrl = (...args) => PaymentCreate.buildPaymentCreateUrl(...args);
        InvoiceCreate.syncInvoiceAfterPayment = (...args) => PaymentCreate.syncInvoiceAfterPayment(...args);
    }
    InvoiceCreate.formatToday = (...args) => InvoiceUtils.formatToday(...args);

    window.InvoiceCreate = InvoiceCreate;

})();
