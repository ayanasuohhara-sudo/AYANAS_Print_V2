(() => {
    'use strict';

    /**
     * AYANAS Invoice
     * invoice_desktop.js
     *
     * 請求書作成アプリ（App 35）レコード詳細画面。
     * Version 1.3: 請求書印刷 / 請求書再作成 / 請求書取消 の3ボタンのみ表示。
     */

    const PRINT_NO_CARRY_BUTTON_ID = 'ayanas-invoice-print-no-carry-button';
    const PRINT_WITH_CARRY_BUTTON_ID = 'ayanas-invoice-print-with-carry-button';
    const RECREATE_BUTTON_ID = 'ayanas-invoice-detail-recreate-button';
    const CANCEL_BUTTON_ID = 'ayanas-invoice-cancel-button';
    const PAYMENT_BUTTON_ID = 'ayanas-invoice-payment-button';
    const PRINT_PLUGIN_BUTTON_ID = 'ayanas-print-button';

    const DETAIL_BUTTON_CLASS = 'ayanas-invoice-detail-button';

    let currentRecordId = null;

    const isInvoiceApp = () => (
        typeof InvoiceCreate !== 'undefined'
        && kintone.app.getId() === InvoiceCreate.getInvoiceAppId()
    );

    const getFieldValue = (record, fieldCode) => {

        const field = record?.[fieldCode];

        if (!field || field.value === null || field.value === undefined) {
            return '';
        }

        return field.value;

    };

    const getRecordId = (record) => {

        const id = record?.$id?.value;

        if (id === null || id === undefined || id === '') {
            return null;
        }

        return Number(id);

    };

    const resolveCurrentInvoiceRecord = async () => {

        try {

            const current = kintone.app.record.get();

            return {
                record: current.record,
                recordId: getRecordId(current.record),
            };

        } catch (error) {

            if (!currentRecordId) {
                throw new Error('レコード ID を取得できません。');
            }

            const record = await InvoiceCreate.fetchInvoiceRecord(currentRecordId);

            return {
                record,
                recordId: currentRecordId,
            };

        }

    };

    const removeDetailButtons = () => {

        document.getElementById(PRINT_NO_CARRY_BUTTON_ID)?.remove();
        document.getElementById(PRINT_WITH_CARRY_BUTTON_ID)?.remove();
        document.getElementById(RECREATE_BUTTON_ID)?.remove();
        document.getElementById(CANCEL_BUTTON_ID)?.remove();
        document.getElementById(PAYMENT_BUTTON_ID)?.remove();
        document.getElementById(PRINT_PLUGIN_BUTTON_ID)?.remove();

    };

    const createButton = (id, className, label, handler) => {

        const button = document.createElement('button');

        button.id = id;
        button.type = 'button';
        button.className = className;
        button.textContent = label;
        button.addEventListener('click', handler);

        return button;

    };

    const getInvoiceStatus = (record) => (
        String(getFieldValue(record, InvoiceCreate.INVOICE_FIELDS.invoiceStatus) ?? '').trim()
    );

    const handlePrintClick = async (carryOverMode) => {

        const buttonIds = [PRINT_NO_CARRY_BUTTON_ID, PRINT_WITH_CARRY_BUTTON_ID];
        const buttons = buttonIds
            .map((id) => document.getElementById(id))
            .filter((button) => button instanceof HTMLButtonElement);

        buttons.forEach((button) => {
            button.disabled = true;
        });

        try {

            const { record, recordId } = await resolveCurrentInvoiceRecord();

            await InvoicePermission.assertPrintInvoice(record);

            const invoiceStatus = getInvoiceStatus(record);

            if (invoiceStatus === InvoiceCreate.INVOICE_STATUS_CANCELLED) {
                await InvoicePrint.openPreview({
                    invoiceLayout: InvoicePrint.LAYOUT_NORMAL,
                    record,
                    carryOverMode,
                });
                alert('請求書を印刷しました。');
                return;
            }

            const result = await InvoicePrint.run({ record, recordId, carryOverMode });

            if (result.alreadyConfirmed) {
                alert('請求書を印刷しました。');
            } else {
                alert('請求書を印刷し、請求済に更新しました。');
                location.reload();
            }

        } catch (error) {

            console.error('[AYANAS Invoice Print]', error);

            if (InvoicePermission.isPermissionDeniedError(error)) {
                return;
            }

            alert(error?.message || '請求書印刷に失敗しました。');

        } finally {

            buttons.forEach((button) => {
                button.disabled = false;
            });

        }

    };

    const handleRecreateClick = async () => {

        const button = document.getElementById(RECREATE_BUTTON_ID);

        if (button instanceof HTMLButtonElement) {
            button.disabled = true;
        }

        try {

            const { record, recordId } = await resolveCurrentInvoiceRecord();

            await InvoicePermission.assertRecreateInvoice(record);

            const preview = await InvoiceRecreate.preview({ record });
            const confirmed = await InvoiceConfirmDialog.openRecreateConfirm(preview);

            if (!confirmed) {
                return;
            }

            const result = await InvoiceRecreate.runByRecord({ record, recordId });

            alert(`${result.updatedCount.toLocaleString()}件更新しました`);
            location.reload();

        } catch (error) {

            console.error('[AYANAS Invoice Recreate]', error);

            if (InvoicePermission.isPermissionDeniedError(error)) {
                return;
            }

            alert(error?.message || '請求書再作成に失敗しました。');

        } finally {

            if (button instanceof HTMLButtonElement) {
                button.disabled = false;
            }

        }

    };

    const handleCancelClick = async () => {

        const button = document.getElementById(CANCEL_BUTTON_ID);

        if (button instanceof HTMLButtonElement) {
            button.disabled = true;
        }

        try {

            const { record, recordId } = await resolveCurrentInvoiceRecord();

            await InvoicePermission.assertCancelInvoice(record);

            const preview = await InvoiceCancel.previewFromRecord({ record });
            const confirmed = await InvoiceConfirmDialog.openCancelConfirm(preview);

            if (!confirmed) {
                return;
            }

            await InvoiceCancel.cancelInvoiceFromDetail({ record, recordId });

            alert(InvoiceCreate.INVOICE_CANCEL_MESSAGE);
            location.reload();

        } catch (error) {

            console.error('[AYANAS Invoice Cancel]', error);

            if (InvoicePermission.isPermissionDeniedError(error)) {
                return;
            }

            alert(error?.message || '請求書取消に失敗しました。');

        } finally {

            if (button instanceof HTMLButtonElement) {
                button.disabled = false;
            }

        }

    };

    const handlePaymentClick = async () => {

        try {

            const { record } = await resolveCurrentInvoiceRecord();
            const fields = InvoiceCreate.INVOICE_FIELDS;
            const invoiceNo = String(getFieldValue(record, fields.invoiceNo) ?? '').trim();

            if (!invoiceNo) {
                throw new Error('請求番号が設定されていません。');
            }

            if (typeof PaymentCreate === 'undefined') {
                throw new Error('入金管理モジュールが読み込まれていません。');
            }

            window.location.href = PaymentCreate.buildPaymentCreateUrl(invoiceNo);

        } catch (error) {

            console.error('[AYANAS Invoice Payment]', error);
            alert(error instanceof Error ? error.message : '入金登録画面を開けませんでした。');

        }

    };

    const appendDetailButtons = (record) => {

        if (!isInvoiceApp()) {
            return;
        }

        const space = kintone.app.record.getHeaderMenuSpaceElement();

        if (!space) {
            return;
        }

        removeDetailButtons();

        const invoiceStatus = getInvoiceStatus(record);
        const isCancelled = invoiceStatus === InvoiceCreate.INVOICE_STATUS_CANCELLED;
        const paymentStatus = String(
            getFieldValue(record, InvoiceCreate.INVOICE_FIELDS.paymentStatus) ?? ''
        ).trim();
        const canRegisterPayment = !isCancelled
            && paymentStatus !== InvoiceCreate.PAYMENT_STATUS_PAID
            && typeof PaymentCreate !== 'undefined';

        space.appendChild(createButton(
            PRINT_NO_CARRY_BUTTON_ID,
            `${DETAIL_BUTTON_CLASS} ayanas-invoice-detail-button-print`,
            '請求書（繰越なし）',
            () => handlePrintClick(InvoicePrint.CARRY_OVER_NONE)
        ));

        space.appendChild(createButton(
            PRINT_WITH_CARRY_BUTTON_ID,
            `${DETAIL_BUTTON_CLASS} ayanas-invoice-detail-button-print`,
            '請求書（繰越あり）',
            () => handlePrintClick(InvoicePrint.CARRY_OVER_WITH)
        ));

        if (!isCancelled) {
            if (canRegisterPayment) {
                space.appendChild(createButton(
                    PAYMENT_BUTTON_ID,
                    `${DETAIL_BUTTON_CLASS} ayanas-invoice-detail-button-print`,
                    '入金登録',
                    handlePaymentClick
                ));
            }

            space.appendChild(createButton(
                RECREATE_BUTTON_ID,
                `${DETAIL_BUTTON_CLASS} ayanas-invoice-detail-button-recreate`,
                '請求書再作成',
                handleRecreateClick
            ));

            space.appendChild(createButton(
                CANCEL_BUTTON_ID,
                `${DETAIL_BUTTON_CLASS} ayanas-invoice-detail-button-cancel`,
                '請求書取消',
                handleCancelClick
            ));
        }

    };

    const handleSubmit = async (event) => {

        if (!isInvoiceApp()) {
            return event;
        }

        if (typeof InvoiceOpeningBalance !== 'undefined') {
            InvoiceOpeningBalance.ensureOpeningBalanceDraft(event.record);
        }

        const closingFieldCode = InvoiceCreate.INVOICE_FIELDS.closingDate;
        const closingField = event.record[closingFieldCode];
        const closingValue = String(closingField?.value ?? '').trim();

        if (closingValue) {
            try {
                closingField.value = await InvoiceCreate.resolveLiveSavedClosingDate(closingValue);
            } catch (error) {
                event.error = error instanceof Error
                    ? error.message
                    : '締日の選択肢を取得できないため、保存しません。';
                return event;
            }
        }

        const validationErrors = InvoiceCreate.validateInvoiceBeforeSave(event.record);

        if (validationErrors.length > 0) {
            event.error = validationErrors.join('\n');
            return event;
        }

        try {

            if (!event.recordId) {
                await InvoicePermission.assertAddRecord();
            } else {
                await InvoicePermission.assertEditSubmit(event.record);
            }

            const fieldsForGuard = InvoiceCreate.INVOICE_FIELDS;
            const status = String(getFieldValue(event.record, fieldsForGuard.invoiceStatus) ?? '').trim();
            const issued = status === '請求済' || status === '確定';

            if (issued && event.recordId) {
                const saved = await kintone.api(kintone.api.url('/k/v1/record', true), 'GET', {
                    app: InvoiceCreate.getInvoiceAppId(),
                    id: event.recordId,
                });
                ['carry_over', 'payment_amount', 'invoice_amount', 'balance'].forEach((fieldCode) => {
                    if (event.record[fieldCode] && saved.record[fieldCode]) {
                        event.record[fieldCode].value = saved.record[fieldCode].value;
                    }
                });
            } else if (typeof PaymentCreateV2 !== 'undefined') {
                const customerCode = String(getFieldValue(event.record, fieldsForGuard.customerCode) ?? '').trim();
                const invoices = await PaymentCreateV2.fetchInvoicesForCustomerHeader(customerCode);
                const overlap = PaymentCreateV2.findOverlappingInvoice(
                    invoices,
                    event.record,
                    String(getFieldValue(event.record, fieldsForGuard.invoiceNo) ?? '').trim()
                );

                if (overlap) {
                    throw new Error(`同一期間の請求 ${String(overlap.invoice_no?.value ?? '').trim()} が既にあります。`);
                }
            }

            const fields = InvoiceCreate.INVOICE_FIELDS;
            const invoiceNo = await InvoiceCreate.assignInvoiceNoForSave({
                record: event.record,
                recordId: event.recordId ?? null,
            });

            if (!event.record[fields.invoiceNo]) {
                event.record[fields.invoiceNo] = { value: invoiceNo };
            } else {
                event.record[fields.invoiceNo].value = invoiceNo;
            }

        } catch (error) {

            console.error('[AYANAS Invoice]', error);

            event.error = error instanceof Error
                ? error.message
                : InvoiceCreate.INVOICE_NO_ASSIGN_ERROR;

        }

        return event;

    };

    kintone.events.on(['app.record.create.show', 'app.record.edit.show'], (event) => {

        if (!isInvoiceApp()) {
            return event;
        }

        const fields = InvoiceCreate.INVOICE_FIELDS;

        if (event.record[fields.invoiceNo]) {
            event.record[fields.invoiceNo].disabled = true;
        }

        removeDetailButtons();

        return event;

    });

    kintone.events.on('app.record.detail.show', async (event) => {

        if (!isInvoiceApp()) {
            return event;
        }

        currentRecordId = event.recordId ?? null;
        appendDetailButtons(event.record);

        return event;

    });

    kintone.events.on(['app.record.create.submit', 'app.record.edit.submit'], handleSubmit);

})();
