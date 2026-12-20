(() => {
    'use strict';

    /**
     * AYANAS Invoice
     * invoice_confirm.js
     *
     * 請求確定・納品書への請求済書き戻し。
     */

    const InvoiceConfirm = {};

    const {
        DELIVERY_INVOICE_STATUS_INVOICED,
        DELIVERY_INVOICE_STATUS_UNINVOICED,
        DELIVERY_FIELDS,
        INVOICE_FIELDS,
    } = InvoiceConfig;

    const {
        kintoneApi,
        getFieldValue,
        formatNowDateTime,
        getLoginUserDisplayName,
        escapeQueryValue,
    } = InvoiceUtils;

    const toNumber = (value) => {
        const number = Number(value);
        return Number.isFinite(number) ? number : 0;
    };

    InvoiceConfirm.buildInvoiceConfirmUpdate = () => ({
        [INVOICE_FIELDS.invoiceStatus]: { value: InvoiceConfig.INVOICE_STATUS_CONFIRMED },
        [INVOICE_FIELDS.confirmedAt]: { value: formatNowDateTime() },
        [INVOICE_FIELDS.confirmedBy]: { value: getLoginUserDisplayName() },
    });

    const buildDeliveryConfirmUpdate = (invoiceNo, invoiceDate) => (
        InvoiceImport.buildDeliveryInvoicedUpdate({
            status: DELIVERY_INVOICE_STATUS_INVOICED,
            invoiceNo,
            invoiceDate,
            updatedAt: formatNowDateTime(),
        })
    );

    const updateDeliveryRecord = async (id, updateRecord) => {

        await kintoneApi(
            kintone.api.url('/k/v1/record', true),
            'PUT',
            {
                app: InvoiceConfig.getAppId('DELIVERY'),
                id,
                record: updateRecord,
            }
        );

    };

    const updateDeliveriesByMap = async ({ deliveryMap, updateRecord, failFast = false }) => {

        const failedNos = [];
        const entries = [...deliveryMap.entries()].map(([deliveryNo, record]) => ({
            deliveryNo,
            id: Number(record.$id?.value),
        })).filter(({ id }) => !Number.isNaN(id) && id > 0);
        let successCount = 0;

        for (const { deliveryNo, id } of entries) {

            try {
                await updateDeliveryRecord(id, updateRecord);
                successCount += 1;
            } catch (singleError) {
                failedNos.push(deliveryNo);
                console.error('[AYANAS Invoice]', deliveryNo, singleError);

                if (failFast) {
                    break;
                }
            }

        }

        return {
            failedNos,
            successCount,
            totalCount: entries.length,
        };

    };

    InvoiceConfirm.validateDeliveriesForConfirm = (deliveryMap, invoiceNo) => {

        const conflicts = [];

        deliveryMap.forEach((record, deliveryNo) => {

            const status = InvoiceImport.getDeliveryInvoiceStatus(record);
            const existingNo = String(getFieldValue(record, DELIVERY_FIELDS.invoiceNo) ?? '').trim();

            if (status === DELIVERY_INVOICE_STATUS_INVOICED && existingNo && existingNo !== invoiceNo) {
                conflicts.push(deliveryNo);
            }

        });

        if (conflicts.length > 0) {
            throw new Error(
                `以下の納品書は既に別請求で確定済みです。\n\n${conflicts.join('\n')}`
            );
        }

    };

    InvoiceConfirm.writeBackDeliveriesAsInvoiced = async ({ deliveryMap, invoiceNo, invoiceDate }) => {

        const updateRecord = buildDeliveryConfirmUpdate(invoiceNo, invoiceDate);
        const result = await updateDeliveriesByMap({
            deliveryMap,
            updateRecord,
            failFast: true,
        });

        console.log('[AYANAS Invoice] 納品請求済書戻し');
        console.log('更新件数:', result.totalCount);
        console.log('成功件数:', result.successCount);
        console.log('失敗件数:', result.failedNos.length);

        return result;

    };

    InvoiceConfirm.updateDeliveriesOnConfirm = async ({ deliveryMap, invoiceNo, invoiceDate }) => {

        const { failedNos } = await InvoiceConfirm.writeBackDeliveriesAsInvoiced({
            deliveryMap,
            invoiceNo,
            invoiceDate,
        });

        return failedNos;

    };

    InvoiceConfirm.updateInvoiceStatus = async (recordId, status) => {

        await kintoneApi(
            kintone.api.url('/k/v1/record', true),
            'PUT',
            {
                app: InvoiceConfig.getAppId('INVOICE'),
                id: recordId,
                record: {
                    [INVOICE_FIELDS.invoiceStatus]: { value: status },
                },
            }
        );

    };

    InvoiceConfirm.confirmInvoiceRecord = async (recordId) => {

        await kintoneApi(
            kintone.api.url('/k/v1/record', true),
            'PUT',
            {
                app: InvoiceConfig.getAppId('INVOICE'),
                id: recordId,
                record: InvoiceConfirm.buildInvoiceConfirmUpdate(),
            }
        );

    };

    InvoiceConfirm.persistInvoiceRecordBeforeConfirm = async ({ record, recordId }) => {

        const id = Number(recordId);

        if (Number.isNaN(id) || id <= 0) {
            throw new Error('レコード ID を取得できません。保存後に再度お試しください。');
        }

        const persistFields = [
            INVOICE_FIELDS.invoiceNo,
            INVOICE_FIELDS.invoiceDate,
            INVOICE_FIELDS.closingDate,
            INVOICE_FIELDS.dueDate,
            INVOICE_FIELDS.customerCode,
            INVOICE_FIELDS.customerName,
            INVOICE_FIELDS.closingYm,
            INVOICE_FIELDS.billingFrom,
            INVOICE_FIELDS.billingTo,
            INVOICE_FIELDS.itemCount,
            INVOICE_FIELDS.qtyTotal,
            INVOICE_FIELDS.subtotal,
            INVOICE_FIELDS.tax,
            INVOICE_FIELDS.total,
            INVOICE_FIELDS.invoiceAmount,
            INVOICE_FIELDS.carryOver,
            INVOICE_FIELDS.balance,
            INVOICE_FIELDS.remarks,
            INVOICE_FIELDS.detailTable,
        ];

        const updateRecord = {
            [INVOICE_FIELDS.invoiceStatus]: { value: InvoiceConfig.INVOICE_STATUS_CREATING },
        };

        for (const fieldCode of persistFields) {

            const field = record[fieldCode];

            if (!field || !Object.prototype.hasOwnProperty.call(field, 'value')) {
                continue;
            }

            if (fieldCode === INVOICE_FIELDS.closingDate) {
                updateRecord[fieldCode] = {
                    value: await InvoiceCalc.resolveLiveSavedClosingDate(field.value),
                };
                continue;
            }

            updateRecord[fieldCode] = { value: field.value };

        }

        await kintoneApi(
            kintone.api.url('/k/v1/record', true),
            'PUT',
            {
                app: InvoiceConfig.getAppId('INVOICE'),
                id,
                record: updateRecord,
            }
        );

    };

    InvoiceConfirm.confirmOpeningBalanceInvoice = async ({ record, recordId }) => {

        const id = Number(recordId);

        if (Number.isNaN(id) || id <= 0) {
            throw new Error('レコード ID を取得できません。保存後に再度お試しください。');
        }

        if (!InvoiceCalc.isOpeningBalanceInvoice(record)) {
            throw new Error('開始残高請求として認識できません。備考に [開始残高] を付けるか、請求種別を設定してください。');
        }

        const invoiceNo = String(getFieldValue(record, INVOICE_FIELDS.invoiceNo) ?? '').trim();
        const invoiceDate = String(getFieldValue(record, INVOICE_FIELDS.invoiceDate) ?? '').trim();
        const invoiceStatus = String(getFieldValue(record, INVOICE_FIELDS.invoiceStatus) ?? '').trim();
        const amount = InvoiceCalc.resolveOpeningBalanceAmount(record);

        if (!invoiceNo) {
            throw new Error('請求番号（invoice_no）が未設定です。');
        }

        if (!invoiceDate) {
            throw new Error('請求日（invoice_date）が未設定です。');
        }

        if (amount <= 0) {
            throw new Error('開始残高の請求金額が 0 です。');
        }

        if (invoiceStatus === InvoiceConfig.INVOICE_STATUS_CONFIRMED) {
            throw new Error('この請求書は既に請求済です。');
        }

        if (invoiceStatus !== InvoiceConfig.INVOICE_STATUS_CREATING) {
            throw new Error('未請求の請求書のみ確定できます。');
        }

        await InvoiceConfirm.persistInvoiceRecordBeforeConfirm({ record, recordId });
        await InvoiceConfirm.confirmInvoiceRecord(id);

        const confirmUpdate = InvoiceConfirm.buildInvoiceConfirmUpdate();

        return {
            updatedDeliveryCount: 0,
            invoiceNo,
            invoiceStatus: InvoiceConfig.INVOICE_STATUS_CONFIRMED,
            confirmedAt: confirmUpdate[INVOICE_FIELDS.confirmedAt].value,
            confirmedBy: confirmUpdate[INVOICE_FIELDS.confirmedBy].value,
            openingBalance: true,
        };

    };

    InvoiceConfirm.confirmInvoice = async ({ record, recordId }) => {

        if (InvoiceCalc.isOpeningBalanceInvoice(record)) {
            return InvoiceConfirm.confirmOpeningBalanceInvoice({ record, recordId });
        }

        const id = Number(recordId);

        if (Number.isNaN(id) || id <= 0) {
            throw new Error('レコード ID を取得できません。保存後に再度お試しください。');
        }

        const invoiceNo = String(getFieldValue(record, INVOICE_FIELDS.invoiceNo) ?? '').trim();
        const invoiceDate = String(getFieldValue(record, INVOICE_FIELDS.invoiceDate) ?? '').trim();
        const invoiceStatus = String(getFieldValue(record, INVOICE_FIELDS.invoiceStatus) ?? '').trim();

        if (!invoiceNo) {
            throw new Error('請求番号（invoice_no）が未設定です。');
        }

        if (!invoiceDate) {
            throw new Error('請求日（invoice_date）が未設定です。');
        }

        if (invoiceStatus === InvoiceConfig.INVOICE_STATUS_CONFIRMED) {
            throw new Error('この請求書は既に請求済です。');
        }

        if (invoiceStatus !== InvoiceConfig.INVOICE_STATUS_CREATING) {
            throw new Error('未請求の請求書のみ確定できます。');
        }

        const deliveryNos = InvoiceImport.collectDeliveryNosFromRecord(record);

        if (deliveryNos.length === 0) {
            throw new Error('請求明細に納品番号がありません。');
        }

        const { deliveryMap, notFoundNos } = await InvoiceImport.fetchDeliveryMapByNos(deliveryNos);

        if (notFoundNos.length > 0) {
            throw new Error(
                `更新できなかった納品書があります。請求書は確定しませんでした。\n\n${notFoundNos.join('\n')}`
            );
        }

        InvoiceConfirm.validateDeliveriesForConfirm(deliveryMap, invoiceNo);

        await InvoiceConfirm.persistInvoiceRecordBeforeConfirm({ record, recordId });

        const { failedNos, successCount } = await InvoiceConfirm.writeBackDeliveriesAsInvoiced({
            deliveryMap,
            invoiceNo,
            invoiceDate,
        });

        if (failedNos.length > 0) {
            throw new Error(
                `更新できなかった納品書があります。請求書は確定しませんでした。\n\n${failedNos.join('\n')}`
            );
        }

        await InvoiceConfirm.confirmInvoiceRecord(id);

        const confirmUpdate = InvoiceConfirm.buildInvoiceConfirmUpdate();

        return {
            updatedDeliveryCount: successCount,
            invoiceNo,
            invoiceStatus: InvoiceConfig.INVOICE_STATUS_CONFIRMED,
            confirmedAt: confirmUpdate[INVOICE_FIELDS.confirmedAt].value,
            confirmedBy: confirmUpdate[INVOICE_FIELDS.confirmedBy].value,
        };

    };

    InvoiceConfirm.fetchInvoiceRecord = async (recordId) => {

        const id = Number(recordId);

        if (Number.isNaN(id) || id <= 0) {
            throw new Error('レコード ID を取得できません。');
        }

        const response = await kintoneApi(
            kintone.api.url('/k/v1/record', true),
            'GET',
            {
                app: InvoiceConfig.getAppId('INVOICE'),
                id,
            }
        );

        return response.record;

    };

    InvoiceConfirm.fetchInvoiceByNo = async (invoiceNo) => {

        const normalized = String(invoiceNo ?? '').trim();

        if (!normalized) {
            throw new Error('請求番号（invoice_no）を入力してください。');
        }

        const query = `${INVOICE_FIELDS.invoiceNo} = "${escapeQueryValue(normalized)}" limit 1`;
        const response = await kintoneApi(
            kintone.api.url('/k/v1/records', true),
            'GET',
            {
                app: InvoiceConfig.getAppId('INVOICE'),
                query,
            }
        );

        if (response.records.length === 0) {
            throw new Error(`請求番号 ${normalized} の請求書が見つかりません。`);
        }

        return response.records[0];

    };

    InvoiceConfirm.markInvoicedAfterPrint = async ({ record, recordId }) => {

        if (InvoiceCalc.isOpeningBalanceInvoice(record)) {
            return InvoiceConfirm.confirmOpeningBalanceInvoice({ record, recordId });
        }

        const id = Number(recordId);

        if (Number.isNaN(id) || id <= 0) {
            throw new Error('レコード ID を取得できません。');
        }

        const invoiceNo = String(getFieldValue(record, INVOICE_FIELDS.invoiceNo) ?? '').trim();
        const invoiceDate = String(getFieldValue(record, INVOICE_FIELDS.invoiceDate) ?? '').trim();
        const invoiceStatus = String(getFieldValue(record, INVOICE_FIELDS.invoiceStatus) ?? '').trim();

        if (!invoiceNo) {
            throw new Error('請求番号（invoice_no）が未設定です。');
        }

        if (!invoiceDate) {
            throw new Error('請求日（invoice_date）が未設定です。');
        }

        if (invoiceStatus === InvoiceConfig.INVOICE_STATUS_CONFIRMED) {
            return {
                invoiceNo,
                invoiceStatus: InvoiceConfig.INVOICE_STATUS_CONFIRMED,
                updatedDeliveryCount: 0,
                alreadyConfirmed: true,
            };
        }

        if (invoiceStatus !== InvoiceConfig.INVOICE_STATUS_CREATING) {
            throw new Error('未請求の請求書のみ印刷確定できます。');
        }

        const deliveryNos = InvoiceImport.collectDeliveryNosFromRecord(record);
        const carryForward = toNumber(getFieldValue(record, INVOICE_FIELDS.carryOver))
            - toNumber(getFieldValue(record, INVOICE_FIELDS.paymentAmount));
        const zeroSalesCarry = toNumber(getFieldValue(record, INVOICE_FIELDS.total)) === 0
            && Math.abs(carryForward) > 0.0001;

        if (deliveryNos.length === 0 && !zeroSalesCarry) {
            throw new Error('請求明細に納品番号がありません。');
        }

        if (deliveryNos.length === 0 && zeroSalesCarry) {
            await InvoiceConfirm.confirmInvoiceRecord(id);

            return {
                updatedDeliveryCount: 0,
                invoiceNo,
                invoiceStatus: InvoiceConfig.INVOICE_STATUS_CONFIRMED,
            };
        }

        const { deliveryMap, notFoundNos } = await InvoiceImport.fetchDeliveryMapByNos(deliveryNos);

        if (notFoundNos.length > 0) {
            throw new Error(
                `更新できなかった納品書があります。\n\n${notFoundNos.join('\n')}`
            );
        }

        InvoiceConfirm.validateDeliveriesForConfirm(deliveryMap, invoiceNo);

        const { failedNos, successCount } = await InvoiceConfirm.writeBackDeliveriesAsInvoiced({
            deliveryMap,
            invoiceNo,
            invoiceDate,
        });

        if (failedNos.length > 0) {
            throw new Error(
                `更新できなかった納品書があります。\n\n${failedNos.join('\n')}`
            );
        }

        await InvoiceConfirm.confirmInvoiceRecord(id);

        const confirmUpdate = InvoiceConfirm.buildInvoiceConfirmUpdate();

        return {
            updatedDeliveryCount: successCount,
            invoiceNo,
            invoiceStatus: InvoiceConfig.INVOICE_STATUS_CONFIRMED,
            confirmedAt: confirmUpdate[INVOICE_FIELDS.confirmedAt].value,
            confirmedBy: confirmUpdate[INVOICE_FIELDS.confirmedBy].value,
        };

    };

    window.InvoiceConfirm = InvoiceConfirm;

})();
