(() => {
    'use strict';

    /**
     * AYANAS Invoice
     * invoice_recreate.js
     *
     * 請求書再作成
     * 既存請求書の明細を削除し、納品管理から再取込・金額再計算する。
     * invoice_no / invoice_status は変更しない。
     */

    const InvoiceRecreate = {};

    const { INVOICE_FIELDS } = InvoiceConfig;

    const { kintoneApi, getFieldValue, toNumber } = InvoiceUtils;

    const assertRecreateAllowed = (record) => {

        const invoiceStatus = String(getFieldValue(record, INVOICE_FIELDS.invoiceStatus) ?? '').trim();

        if (invoiceStatus === InvoiceConfig.INVOICE_STATUS_CANCELLED) {
            throw new Error('取消済の請求書は再作成できません。');
        }

        if (invoiceStatus === InvoiceConfig.INVOICE_STATUS_CONFIRMED || invoiceStatus === '確定' || invoiceStatus === '請求済') {
            throw new Error('発行済みの請求書は再作成できません。');
        }

    };

    const buildRecreatePreview = async (record) => {

        assertRecreateAllowed(record);

        const customerCode = String(getFieldValue(record, INVOICE_FIELDS.customerCode) ?? '').trim();

        if (!customerCode) {
            throw new Error('請求先コード（customer_code）が未設定です。');
        }

        const billingFrom = String(getFieldValue(record, INVOICE_FIELDS.billingFrom) ?? '').trim();
        const billingTo = String(getFieldValue(record, INVOICE_FIELDS.billingTo) ?? '').trim();
        const currentItemCount = Number(getFieldValue(record, INVOICE_FIELDS.itemCount) ?? 0)
            || (Array.isArray(record?.[INVOICE_FIELDS.detailTable]?.value)
                ? record[INVOICE_FIELDS.detailTable].value.length
                : 0);
        const currentTotal = toNumber(
            getFieldValue(record, INVOICE_FIELDS.total)
            ?? getFieldValue(record, INVOICE_FIELDS.invoiceAmount)
        );
        const currentDeliveryNos = new Set(InvoiceImport.collectDeliveryNosFromRecord(record));

        const invoiceData = await InvoiceImport.importDataForRecreate(record);

        const afterItemCount = invoiceData.summary.item_count;
        const afterTotal = invoiceData.summary.total;
        const addedDeliveryCount = (invoiceData.deliveryNos ?? [])
            .filter((deliveryNo) => !currentDeliveryNos.has(String(deliveryNo ?? '').trim()))
            .length;

        return {
            invoiceNo: String(getFieldValue(record, INVOICE_FIELDS.invoiceNo) ?? '').trim(),
            customerName: String(getFieldValue(record, INVOICE_FIELDS.customerName) ?? '').trim(),
            billingPeriod: billingFrom && billingTo ? `${billingFrom} ～ ${billingTo}` : '',
            currentItemCount,
            afterItemCount,
            addedDeliveryCount,
            addedAmount: afterTotal - currentTotal,
        };

    };

    const recreateRecord = async (record, recordId) => {

        const id = Number(recordId);

        if (Number.isNaN(id) || id <= 0) {
            throw new Error('レコード ID を取得できません。');
        }

        assertRecreateAllowed(record);

        const customerCode = String(getFieldValue(record, INVOICE_FIELDS.customerCode) ?? '').trim();

        if (!customerCode) {
            throw new Error('請求先コード（customer_code）が未設定です。');
        }

        const invoiceData = await InvoiceImport.importDataForRecreate(record);

        const summary = invoiceData.summary;
        const total = summary.total;
        const invoiceNo = String(getFieldValue(record, INVOICE_FIELDS.invoiceNo) ?? '').trim();

        const headerRefresh = await InvoiceHeaderRefresh.compute(customerCode, {
            excludeInvoiceNo: invoiceNo,
            billingFrom: getFieldValue(record, INVOICE_FIELDS.billingFrom),
            billingTo: getFieldValue(record, INVOICE_FIELDS.billingTo),
            invoiceAmount: total,
        });

        const headerUpdate = InvoiceHeaderRefresh.buildRecordUpdate(total, headerRefresh);

        await kintoneApi(
            kintone.api.url('/k/v1/record', true),
            'PUT',
            {
                app: InvoiceConfig.getAppId('INVOICE'),
                id,
                record: {
                    [INVOICE_FIELDS.detailTable]: InvoiceCalc.toInvoiceDetailFieldValue(invoiceData.details),
                    [INVOICE_FIELDS.itemCount]: { value: summary.item_count },
                    [INVOICE_FIELDS.qtyTotal]: { value: summary.qty_total },
                    [INVOICE_FIELDS.subtotal]: { value: summary.subtotal },
                    [INVOICE_FIELDS.tax]: { value: summary.tax },
                    [INVOICE_FIELDS.total]: { value: total },
                    [INVOICE_FIELDS.invoiceAmount]: { value: total },
                    ...headerUpdate,
                },
            }
        );

        return {
            updatedCount: 1,
            invoiceNo: String(getFieldValue(record, INVOICE_FIELDS.invoiceNo) ?? '').trim(),
        };

    };

    InvoiceRecreate.preview = ({ record }) => buildRecreatePreview(record);

    InvoiceRecreate.runByRecord = ({ record, recordId }) => recreateRecord(record, recordId);

    InvoiceRecreate.run = async ({ invoiceNo }) => {

        const normalized = String(invoiceNo ?? '').trim();

        if (!normalized) {
            throw new Error('請求番号（invoice_no）を入力してください。');
        }

        const found = await InvoiceConfirm.fetchInvoiceByNo(normalized);
        const recordId = Number(found.$id?.value);
        const record = await InvoiceConfirm.fetchInvoiceRecord(recordId);

        return recreateRecord(record, recordId);

    };

    InvoiceRecreate.previewByInvoiceNo = async ({ invoiceNo }) => {

        const normalized = String(invoiceNo ?? '').trim();

        if (!normalized) {
            throw new Error('請求番号（invoice_no）を入力してください。');
        }

        const found = await InvoiceConfirm.fetchInvoiceByNo(normalized);
        const recordId = Number(found.$id?.value);
        const record = await InvoiceConfirm.fetchInvoiceRecord(recordId);

        return buildRecreatePreview(record);

    };

    window.InvoiceRecreate = InvoiceRecreate;

})();
