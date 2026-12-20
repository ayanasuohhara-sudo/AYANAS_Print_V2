(() => {
    'use strict';

    /**
     * AYANAS Invoice
     * general_delivery_invoice.js
     *
     * 一般客向け: App 19 納品書1件 → App 35 請求書1件を直接作成する。
     * 法人向けの締日・一括請求処理とは独立したルート。
     */

    const GeneralDeliveryInvoice = {};

    const {
        CLOSING,
        DELIVERY_FIELDS,
        DELIVERY_DETAIL_FIELDS,
        INVOICE_FIELDS,
        INVOICE_DETAIL_FIELDS,
        INVOICE_STATUS_CONFIRMED,
        INVOICE_STATUS_CANCELLED,
        DELIVERY_INVOICE_STATUS_INVOICED,
    } = InvoiceConfig;

    const {
        kintoneApi,
        getFieldValue,
        escapeQueryValue,
        formatToday,
        formatClosingYmFromDate,
        formatNowDateTime,
    } = InvoiceUtils;

    GeneralDeliveryInvoice.MESSAGES = {
        multipleClients: '複数のお客様名が含まれています。一般客請求書を確認してください。',
        emptyClient: 'お客様名が入力されていません。',
        alreadyIssued: 'この納品書の請求書はすでに発行されています。',
        openExisting: '既存の請求書を開きますか？',
        noDeliveryNo: '納品番号が設定されていません。',
        notImportable: 'この納品書はすでに請求処理されています。',
        noCustomerCode: '請求先コード（customer_code）が未入力です。',
        noCustomerName: '請求先名（customer_name）が未入力です。',
        noDeliveryDate: '納品日が未入力です。',
        noDetails: '請求対象の明細がありません。',
        issueFailed: '一般客請求書の発行に失敗しました。',
    };

    /**
     * delivery_detail.client_name から一般客宛名を判定する
     * @param {Object} deliveryRecord
     * @returns {{ ok: true, clientName: string } | { ok: false, message: string }}
     */
    GeneralDeliveryInvoice.resolveGeneralClientRecipient = (deliveryRecord) => {

        const table = deliveryRecord?.[DELIVERY_FIELDS.detailTable];
        const rows = Array.isArray(table?.value) ? table.value : [];
        const names = new Set();

        rows.forEach((row) => {

            const name = String(
                getFieldValue(row?.value ?? {}, DELIVERY_DETAIL_FIELDS.clientName) ?? ''
            ).trim();

            if (name !== '') {
                names.add(name);
            }

        });

        if (names.size === 0) {
            return {
                ok: false,
                message: GeneralDeliveryInvoice.MESSAGES.emptyClient,
            };
        }

        if (names.size > 1) {
            return {
                ok: false,
                message: GeneralDeliveryInvoice.MESSAGES.multipleClients,
            };
        }

        return {
            ok: true,
            clientName: names.values().next().value,
        };

    };

    /**
     * 明細 delivery_no から既存請求書を検索する（取消済を除く）
     * @param {string} deliveryNo
     * @returns {Promise<Object|null>}
     */
    GeneralDeliveryInvoice.findExistingInvoiceByDeliveryNo = async (deliveryNo) => {

        const normalized = String(deliveryNo ?? '').trim();

        if (!normalized) {
            return null;
        }

        // サブテーブル内フィールドは = 不可 → in 演算子を使用（GAIA_IQ07 回避）
        const query = `${INVOICE_DETAIL_FIELDS.deliveryNo} in ("${escapeQueryValue(normalized)}") `
            + `and ${INVOICE_FIELDS.invoiceStatus} not in ("${escapeQueryValue(INVOICE_STATUS_CANCELLED)}") `
            + 'order by $id desc limit 1';

        const response = await kintoneApi(
            kintone.api.url('/k/v1/records', true),
            'GET',
            {
                app: InvoiceConfig.getAppId('INVOICE'),
                query,
                fields: ['$id', INVOICE_FIELDS.invoiceNo, INVOICE_FIELDS.invoiceStatus],
            }
        );

        return response.records?.[0] ?? null;

    };

    GeneralDeliveryInvoice.buildInvoiceDetailUrl = (recordId) => {

        const appId = InvoiceConfig.getAppId('INVOICE');
        const id = Number(recordId);

        if (Number.isNaN(id) || id <= 0) {
            throw new Error('請求書レコード ID が不正です。');
        }

        return `/k/${appId}/show#record=${id}`;

    };

    /**
     * 納品書1件から請求書を新規作成する
     * @param {Object} deliveryRecord
     * @param {number} deliveryRecordId
     * @returns {Promise<{ duplicate: boolean, recordId: number, invoiceNo?: string }>}
     */
    GeneralDeliveryInvoice.createFromDeliveryRecord = async (deliveryRecord, deliveryRecordId) => {

        const recipient = GeneralDeliveryInvoice.resolveGeneralClientRecipient(deliveryRecord);

        if (!recipient.ok) {
            throw new Error(recipient.message);
        }

        const deliveryNo = String(getFieldValue(deliveryRecord, DELIVERY_FIELDS.deliveryNo) ?? '').trim();

        if (!deliveryNo) {
            throw new Error(GeneralDeliveryInvoice.MESSAGES.noDeliveryNo);
        }

        const existing = await GeneralDeliveryInvoice.findExistingInvoiceByDeliveryNo(deliveryNo);

        if (existing) {

            const existingId = Number(existing.$id?.value);

            return {
                duplicate: true,
                recordId: existingId,
                invoiceNo: String(getFieldValue(existing, INVOICE_FIELDS.invoiceNo) ?? '').trim(),
            };

        }

        if (!InvoiceImport.isImportableDelivery(deliveryRecord)) {
            throw new Error(GeneralDeliveryInvoice.MESSAGES.notImportable);
        }

        const customerCode = String(getFieldValue(deliveryRecord, DELIVERY_FIELDS.customerCode) ?? '').trim();
        const customerName = String(getFieldValue(deliveryRecord, DELIVERY_FIELDS.customerName) ?? '').trim();
        const deliveryDate = String(getFieldValue(deliveryRecord, DELIVERY_FIELDS.deliveryDate) ?? '').trim();

        if (!customerCode) {
            throw new Error(GeneralDeliveryInvoice.MESSAGES.noCustomerCode);
        }

        if (!customerName) {
            throw new Error(GeneralDeliveryInvoice.MESSAGES.noCustomerName);
        }

        if (!deliveryDate) {
            throw new Error(GeneralDeliveryInvoice.MESSAGES.noDeliveryDate);
        }

        if (typeof PaymentCreateV2 !== 'undefined') {
            const invoices = await PaymentCreateV2.fetchInvoicesForCustomerHeader(customerCode);
            const overlap = PaymentCreateV2.findOverlappingInvoice(invoices, {
                billing_from: { value: deliveryDate },
                billing_to: { value: deliveryDate },
                invoice_date: { value: deliveryDate },
            });

            if (overlap) {
                throw new Error(`同一期間の請求 ${String(overlap.invoice_no?.value ?? '').trim()} が既にあります。`);
            }
        }

        const { details } = InvoiceCalc.buildInvoiceDetails([deliveryRecord]);
        const summary = InvoiceCalc.calculateSummary(details);

        if (details.length === 0) {
            throw new Error(GeneralDeliveryInvoice.MESSAGES.noDetails);
        }

        const invoiceDate = formatToday();
        const closingYm = formatClosingYmFromDate(deliveryDate);
        const invoiceNo = await InvoiceNumber.generateUniqueInvoiceNo(invoiceDate);

        const savedClosingDate = await InvoiceCalc.resolveLiveSavedClosingDate(CLOSING.ONCE);

        const recordPayload = InvoiceCalc.buildMonthlyInvoiceRecord({
            customerCode,
            customerName,
            closingYm,
            closingDate: savedClosingDate,
            billingFrom: deliveryDate,
            billingTo: deliveryDate,
            details,
            summary,
            invoiceDate,
            invoiceNo,
            invoiceStatus: INVOICE_STATUS_CONFIRMED,
        });

        const createResponse = await kintoneApi(
            kintone.api.url('/k/v1/record', true),
            'POST',
            {
                app: InvoiceConfig.getAppId('INVOICE'),
                record: recordPayload,
            }
        );

        const invoiceRecordId = Number(createResponse.id);
        const deliveryId = Number(deliveryRecordId);

        if (Number.isNaN(invoiceRecordId) || invoiceRecordId <= 0) {
            throw new Error('請求書の作成に失敗しました。');
        }

        if (!Number.isNaN(deliveryId) && deliveryId > 0) {

            const deliveryUpdate = InvoiceImport.buildDeliveryInvoicedUpdate({
                status: DELIVERY_INVOICE_STATUS_INVOICED,
                invoiceNo,
                invoiceDate,
                updatedAt: formatNowDateTime(),
            });

            await kintoneApi(
                kintone.api.url('/k/v1/record', true),
                'PUT',
                {
                    app: InvoiceConfig.getAppId('DELIVERY'),
                    id: deliveryId,
                    record: deliveryUpdate,
                }
            );

        }

        return {
            duplicate: false,
            recordId: invoiceRecordId,
            invoiceNo,
        };

    };

    window.GeneralDeliveryInvoice = GeneralDeliveryInvoice;

})();
