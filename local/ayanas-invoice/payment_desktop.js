(() => {
    'use strict';

    /**
     * AYANAS Invoice
     * payment_desktop.js
     *
     * App 21 入金管理: 画面イベント・保存後の請求書同期。
     */

    const isPaymentApp = () => (
        typeof PaymentCreate !== 'undefined'
        && kintone.app.getId() === PaymentCreate.getPaymentAppId()
    );

    const getRecordId = (recordId) => {

        const id = Number(recordId);

        if (Number.isNaN(id) || id <= 0) {
            return null;
        }

        return id;

    };

    const disableReadonlyFields = (record, { lockInvoiceNo = false, lockPaymentNo = false } = {}) => {

        PaymentCreate.READONLY_FIELD_CODES.forEach((fieldCode) => {

            if (record[fieldCode]) {
                record[fieldCode].disabled = true;
            }

        });

        if (lockInvoiceNo && record[InvoiceConfig.PAYMENT_FIELDS.invoiceNo]) {
            record[InvoiceConfig.PAYMENT_FIELDS.invoiceNo].disabled = true;
        }

        if (lockPaymentNo && record[InvoiceConfig.PAYMENT_FIELDS.paymentNo]) {
            record[InvoiceConfig.PAYMENT_FIELDS.paymentNo].disabled = true;
        }

    };

    const applyDefaultPaymentDate = (record) => {

        const field = record[InvoiceConfig.PAYMENT_FIELDS.paymentDate];

        if (!field || typeof field !== 'object') {
            return;
        }

        if (!String(field.value ?? '').trim()) {
            field.value = InvoiceUtils.formatToday();
        }

    };

    /**
     * ルックアップ（invoice_no）は create.show 内で value を書き換えると type エラーになるため、
     * 画面表示後に kintone.app.record.set + lookup=true で設定する。
     */
    const presetInvoiceNoAfterShow = (invoiceNo) => {

        window.setTimeout(() => {

            try {

                const current = kintone.app.record.get();
                const fields = InvoiceConfig.PAYMENT_FIELDS;
                const invoiceField = current.record[fields.invoiceNo];

                if (!invoiceField || typeof invoiceField !== 'object') {
                    return;
                }

                invoiceField.value = invoiceNo;
                invoiceField.lookup = true;
                kintone.app.record.set(current);

            } catch (error) {

                console.error('[AYANAS Payment Preset]', error);

            }

        }, 0);

        window.setTimeout(async () => {

            try {

                const current = kintone.app.record.get();
                await PaymentCreate.applyInvoiceSnapshot({
                    record: current.record,
                    invoiceNo,
                });
                disableReadonlyFields(current.record);
                kintone.app.record.set(current);

            } catch (error) {

                console.error('[AYANAS Payment Supplement]', error);

            }

        }, 400);

    };

    const handleShow = async (event, { isEdit = false } = {}) => {

        applyDefaultPaymentDate(event.record);
        disableReadonlyFields(event.record, {
            lockInvoiceNo: isEdit,
            lockPaymentNo: isEdit,
        });

        if (!isEdit) {

            const presetInvoiceNo = PaymentCreate.readInvoiceNoFromUrl();

            if (presetInvoiceNo) {
                presetInvoiceNoAfterShow(presetInvoiceNo);
            }

        } else {

            try {
                await PaymentCreate.recalculateAmountFields({
                    record: event.record,
                    excludeRecordId: getRecordId(event.recordId),
                });
            } catch (error) {
                console.error('[AYANAS Payment]', error);
            }

        }

        return event;

    };

    const handleInvoiceNoChange = async (event) => {

        const invoiceNo = String(event.record[InvoiceConfig.PAYMENT_FIELDS.invoiceNo]?.value ?? '').trim();

        if (!invoiceNo) {
            return event;
        }

        try {

            await PaymentCreate.applyInvoiceSnapshot({
                record: event.record,
                invoiceNo,
                excludeRecordId: getRecordId(event.recordId),
            });

        } catch (error) {

            console.error('[AYANAS Payment]', error);
            event.error = error instanceof Error ? error.message : String(error);

        }

        return event;

    };

    const handleAmountChange = async (event) => {

        try {

            await PaymentCreate.recalculateAmountFields({
                record: event.record,
                excludeRecordId: getRecordId(event.recordId),
            });

        } catch (error) {

            console.error('[AYANAS Payment]', error);
            event.error = error instanceof Error ? error.message : String(error);

        }

        return event;

    };

    const handleSubmit = async (event) => {

        try {

            if (!event.recordId) {
                await InvoicePermission.assertAddRecord();
            } else {
                await InvoicePermission.assertEditSubmit(event.record);
            }

            const validationErrors = await PaymentCreate.validateBeforeSave({
                record: event.record,
                recordId: event.recordId ?? null,
            });

            if (validationErrors.length > 0) {
                event.error = validationErrors.join('\n');
                return event;
            }

            const fields = InvoiceConfig.PAYMENT_FIELDS;
            const paymentNo = await PaymentCreate.assignPaymentNoForSave({
                record: event.record,
                recordId: event.recordId ?? null,
            });

            const paymentNoField = event.record[fields.paymentNo];

            if (paymentNoField && typeof paymentNoField === 'object') {
                paymentNoField.value = paymentNo;
            }

        } catch (error) {

            console.error('[AYANAS Payment]', error);

            if (InvoicePermission.isPermissionDeniedError(error)) {
                event.error = error.message;
                return event;
            }

            event.error = error instanceof Error
                ? error.message
                : InvoiceConfig.PAYMENT_NO_ASSIGN_ERROR;

        }

        return event;

    };

    const handleSubmitSuccess = async (event) => {

        const invoiceNo = String(
            event.record?.[InvoiceConfig.PAYMENT_FIELDS.invoiceNo]?.value ?? ''
        ).trim();

        if (!invoiceNo) {
            return event;
        }

        try {

            await PaymentCreate.syncInvoiceAfterPayment(invoiceNo);

        } catch (error) {

            console.error('[AYANAS Payment Sync]', error);
            event.error = `入金は保存されましたが、請求書の更新に失敗しました。\n${error?.message || error}`;

        }

        return event;

    };

    const handleDeleteSuccess = async (event) => {

        const invoiceNo = String(
            event.record?.[InvoiceConfig.PAYMENT_FIELDS.invoiceNo]?.value ?? ''
        ).trim();

        if (!invoiceNo) {
            return event;
        }

        try {

            await PaymentCreate.syncInvoiceAfterPayment(invoiceNo);

        } catch (error) {

            console.error('[AYANAS Payment Delete Sync]', error);
            event.error = `入金は削除されましたが、請求書の更新に失敗しました。\n${error?.message || error}`;

        }

        return event;

    };

    kintone.events.on('app.record.create.show', (event) => {

        if (!isPaymentApp()) {
            return event;
        }

        return handleShow(event, { isEdit: false });

    });

    kintone.events.on('app.record.edit.show', (event) => {

        if (!isPaymentApp()) {
            return event;
        }

        return handleShow(event, { isEdit: true });

    });

    kintone.events.on(
        `app.record.create.change.${InvoiceConfig.PAYMENT_FIELDS.invoiceNo}`,
        (event) => {

            if (!isPaymentApp()) {
                return event;
            }

            return handleInvoiceNoChange(event);

        }
    );

    kintone.events.on(
        `app.record.edit.change.${InvoiceConfig.PAYMENT_FIELDS.invoiceNo}`,
        (event) => {

            if (!isPaymentApp()) {
                return event;
            }

            return handleInvoiceNoChange(event);

        }
    );

    kintone.events.on(
        [
            `app.record.create.change.${InvoiceConfig.PAYMENT_FIELDS.paymentAmount}`,
            `app.record.edit.change.${InvoiceConfig.PAYMENT_FIELDS.paymentAmount}`,
            `app.record.create.change.${InvoiceConfig.PAYMENT_FIELDS.fee}`,
            `app.record.edit.change.${InvoiceConfig.PAYMENT_FIELDS.fee}`,
        ],
        (event) => {

            if (!isPaymentApp()) {
                return event;
            }

            return handleAmountChange(event);

        }
    );

    kintone.events.on(['app.record.create.submit', 'app.record.edit.submit'], (event) => {

        if (!isPaymentApp()) {
            return event;
        }

        return handleSubmit(event);

    });

    kintone.events.on(
        ['app.record.create.submit.success', 'app.record.edit.submit.success'],
        (event) => {

            if (!isPaymentApp()) {
                return event;
            }

            return handleSubmitSuccess(event);

        }
    );

    kintone.events.on(
        ['app.record.detail.delete.submit.success', 'app.record.index.delete.submit.success'],
        (event) => {

            if (!isPaymentApp()) {
                return event;
            }

            return handleDeleteSuccess(event);

        }
    );

})();
