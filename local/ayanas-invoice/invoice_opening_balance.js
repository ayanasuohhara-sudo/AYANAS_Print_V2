(() => {
    'use strict';

    /**
     * 開始残高移行 — 納品連携なしの請求書（App 35）を作成し請求済にする
     */

    const InvoiceOpeningBalance = {};

    const {
        INVOICE_FIELDS,
        INVOICE_DETAIL_FIELDS,
        INVOICE_STATUS_CREATING,
        OPENING_BALANCE_REMARKS_MARKER,
        OPENING_BALANCE_DETAIL_ITEM_NAME,
        PAYMENT_STATUS_UNPAID,
        COLLECTION_STATUS_UNCOLLECTED,
    } = InvoiceConfig;

    const { kintoneApi, getFieldValue, formatToday, toNumber } = InvoiceUtils;

    const stripRecordForApi = (record) => {

        const apiRecord = {};

        Object.entries(record).forEach(([fieldCode, field]) => {

            if (!field || typeof field !== 'object' || fieldCode.startsWith('$')) {
                return;
            }

            if (field.type === 'SUBTABLE' || Array.isArray(field.value)) {

                const rows = Array.isArray(field.value) ? field.value : [];

                apiRecord[fieldCode] = {
                    value: rows.map((row) => {

                        const rowValue = row?.value ?? {};
                        const apiRow = {};

                        Object.entries(rowValue).forEach(([subCode, subField]) => {

                            if (!subField || typeof subField !== 'object') {
                                return;
                            }

                            apiRow[subCode] = { value: subField.value ?? '' };

                        });

                        return { value: apiRow };

                    }),
                };

                return;

            }

            apiRecord[fieldCode] = { value: field.value ?? '' };

        });

        return apiRecord;

    };

    const isOpeningBalanceRecord = (record) => (
        typeof InvoiceCalc !== 'undefined'
        && typeof InvoiceCalc.isOpeningBalanceInvoice === 'function'
        && InvoiceCalc.isOpeningBalanceInvoice(record)
    );

    InvoiceOpeningBalance.ensureOpeningBalanceDraft = (record) => {

        if (!isOpeningBalanceRecord(record)) {
            return false;
        }

        const amount = InvoiceCalc.resolveOpeningBalanceAmount(record);
        const invoiceDate = String(getFieldValue(record, INVOICE_FIELDS.invoiceDate) ?? formatToday()).trim();
        const table = record[INVOICE_FIELDS.detailTable];

        if (!table || typeof table !== 'object') {
            record[INVOICE_FIELDS.detailTable] = { type: 'SUBTABLE', value: [] };
        }

        const rows = Array.isArray(record[INVOICE_FIELDS.detailTable].value)
            ? record[INVOICE_FIELDS.detailTable].value
            : [];

        const hasMeaningfulRow = rows.some((row) => {

            const rowFields = row?.value ?? {};
            const deliveryNo = String(getFieldValue(rowFields, INVOICE_DETAIL_FIELDS.deliveryNo) ?? '').trim();
            const itemName = String(getFieldValue(rowFields, INVOICE_DETAIL_FIELDS.itemName) ?? '').trim();

            return deliveryNo !== '' || itemName !== '';

        });

        if (!hasMeaningfulRow && amount > 0) {

            const details = InvoiceOpeningBalance.buildDetailLine(amount, invoiceDate);
            record[INVOICE_FIELDS.detailTable] = InvoiceCalc.toInvoiceDetailFieldValue(details);

        }

        const remarks = String(getFieldValue(record, INVOICE_FIELDS.remarks) ?? '').trim();

        if (!remarks.includes(OPENING_BALANCE_REMARKS_MARKER)) {

            const field = record[INVOICE_FIELDS.remarks];

            if (field && typeof field === 'object') {
                field.value = remarks
                    ? `${OPENING_BALANCE_REMARKS_MARKER}\n${remarks}`
                    : `${OPENING_BALANCE_REMARKS_MARKER}\nシステム移行時点の未回収残高（納品連携なし）`;
            }

        }

        return true;

    };

    InvoiceOpeningBalance.buildDetailLine = (amount, invoiceDate) => ([{
        delivery_no: '',
        delivery_date: invoiceDate,
        manage_no: '',
        client_name: '',
        kimono_type: '',
        kimono_spec: '',
        item_name: OPENING_BALANCE_DETAIL_ITEM_NAME,
        qty: '1',
        unit_price: String(amount),
        amount: String(amount),
        slip_no: '',
        in_charge: '',
    }]);

    InvoiceOpeningBalance.buildDraftRecord = ({
        customerCode,
        customerName,
        amount,
        invoiceDate,
        closingDate,
        billingFrom,
        billingTo,
        extraRemarks = '',
    }) => {

        const normalizedAmount = Math.round(toNumber(amount));

        if (normalizedAmount <= 0) {
            throw new Error('開始残高の金額は 1 円以上を入力してください。');
        }

        const date = String(invoiceDate ?? formatToday()).trim();
        const details = InvoiceOpeningBalance.buildDetailLine(normalizedAmount, date);
        const remarks = [
            OPENING_BALANCE_REMARKS_MARKER,
            'システム移行時点の未回収残高（納品連携なし）',
            String(extraRemarks ?? '').trim(),
        ].filter(Boolean).join('\n');

        const record = {
            [INVOICE_FIELDS.customerCode]: { value: String(customerCode ?? '').trim() },
            [INVOICE_FIELDS.customerName]: { value: String(customerName ?? '').trim() },
            [INVOICE_FIELDS.invoiceDate]: { value: date },
            [INVOICE_FIELDS.closingDate]: { value: String(closingDate ?? '').trim() },
            [INVOICE_FIELDS.billingFrom]: { value: String(billingFrom ?? date).trim() },
            [INVOICE_FIELDS.billingTo]: { value: String(billingTo ?? date).trim() },
            [INVOICE_FIELDS.remarks]: { value: remarks },
            [INVOICE_FIELDS.detailTable]: InvoiceCalc.toInvoiceDetailFieldValue(details),
            [INVOICE_FIELDS.itemCount]: { value: '1' },
            [INVOICE_FIELDS.qtyTotal]: { value: '1' },
            [INVOICE_FIELDS.subtotal]: { value: String(normalizedAmount) },
            [INVOICE_FIELDS.tax]: { value: '0' },
            [INVOICE_FIELDS.total]: { value: String(normalizedAmount) },
            [INVOICE_FIELDS.invoiceAmount]: { value: String(normalizedAmount) },
            [INVOICE_FIELDS.carryOver]: { value: '0' },
            [INVOICE_FIELDS.paymentAmount]: { value: '0' },
            [INVOICE_FIELDS.balance]: { value: String(normalizedAmount) },
            [INVOICE_FIELDS.paymentStatus]: { value: PAYMENT_STATUS_UNPAID },
            [INVOICE_FIELDS.accountsReceivable]: { value: String(normalizedAmount) },
            [INVOICE_FIELDS.collectionStatus]: { value: COLLECTION_STATUS_UNCOLLECTED },
            [INVOICE_FIELDS.invoiceStatus]: { value: INVOICE_STATUS_CREATING },
        };

        return record;

    };

    InvoiceOpeningBalance.createAndConfirm = async (input) => {

        const closingDate = await InvoiceCalc.resolveLiveSavedClosingDate(input?.closingDate);
        const record = InvoiceOpeningBalance.buildDraftRecord({
            ...input,
            closingDate,
        });

        const validationErrors = InvoiceCalc.validateInvoiceBeforeSave(record);

        if (validationErrors.length > 0) {
            throw new Error(validationErrors.join('\n'));
        }

        const invoiceNo = await InvoiceNumber.assignInvoiceNoForSave({ record, recordId: null });

        record[INVOICE_FIELDS.invoiceNo] = { value: invoiceNo };

        const appId = InvoiceConfig.getAppId('INVOICE');
        const apiRecord = stripRecordForApi(record);

        const createResponse = await kintoneApi(
            kintone.api.url('/k/v1/record', true),
            'POST',
            { app: appId, record: apiRecord }
        );

        const saved = await InvoiceConfirm.fetchInvoiceRecord(createResponse.id);

        await InvoiceConfirm.confirmOpeningBalanceInvoice({
            record: saved,
            recordId: createResponse.id,
        });

        return {
            recordId: createResponse.id,
            invoiceNo,
        };

    };

    InvoiceOpeningBalance.openCreateDialog = async () => {

        let liveClosingOptions = [];

        try {
            liveClosingOptions = await InvoiceCalc.fetchLiveInvoiceClosingOptions();
        } catch (error) {
            alert(error?.message || '請求書の締日の選択肢を取得できません。');
            return;
        }

        const overlayId = 'ayanas-opening-balance-overlay';
        document.getElementById(overlayId)?.remove();

        const overlay = document.createElement('div');
        overlay.id = overlayId;
        overlay.className = 'ayanas-monthly-billing-overlay';

        const closingOptions = liveClosingOptions
            .map((label) => `<option value="${label}">${label}</option>`)
            .join('');

        const today = formatToday();

        overlay.innerHTML = `
            <div class="ayanas-monthly-billing-dialog">
                <h3 class="ayanas-monthly-billing-dialog-title">開始残高移行</h3>
                <p class="ayanas-monthly-billing-dialog-note">
                    取引先ごとに未回収残高を1件の請求書として登録し、請求済にします（納品 App 19 とは連携しません）。
                    備考に ${OPENING_BALANCE_REMARKS_MARKER} を付け、明細1行「${OPENING_BALANCE_DETAIL_ITEM_NAME}」を自動作成します。
                </p>
                <div class="ayanas-schedule-field">
                    <label for="ayanas-ob-customer-code">取引先コード</label>
                    <input type="text" id="ayanas-ob-customer-code" autocomplete="off">
                </div>
                <div class="ayanas-schedule-field">
                    <label for="ayanas-ob-customer-name">取引先名</label>
                    <input type="text" id="ayanas-ob-customer-name" autocomplete="off">
                </div>
                <div class="ayanas-schedule-field">
                    <label for="ayanas-ob-amount">開始残高（税込・円）</label>
                    <input type="number" id="ayanas-ob-amount" min="1" step="1">
                </div>
                <div class="ayanas-schedule-field">
                    <label for="ayanas-ob-invoice-date">請求日</label>
                    <input type="date" id="ayanas-ob-invoice-date" value="${today}">
                </div>
                <div class="ayanas-schedule-field">
                    <label for="ayanas-ob-closing-date">締日</label>
                    <select id="ayanas-ob-closing-date">${closingOptions}</select>
                </div>
                <div class="ayanas-schedule-field">
                    <label>請求対象期間</label>
                    <div class="ayanas-billing-period-inputs">
                        <input type="date" id="ayanas-ob-billing-from" value="${today}">
                        <span class="ayanas-billing-period-separator">～</span>
                        <input type="date" id="ayanas-ob-billing-to" value="${today}">
                    </div>
                </div>
                <div class="ayanas-monthly-billing-dialog-actions">
                    <button type="button" class="ayanas-monthly-billing-dialog-cancel">閉じる</button>
                    <button type="button" class="ayanas-ob-submit ayanas-monthly-billing-dialog-run">登録して請求済にする</button>
                </div>
            </div>`;

        document.body.appendChild(overlay);

        overlay.querySelector('.ayanas-monthly-billing-dialog-cancel')
            .addEventListener('click', () => overlay.remove());

        overlay.addEventListener('click', (event) => {
            if (event.target === overlay) {
                overlay.remove();
            }
        });

        const submit = overlay.querySelector('.ayanas-ob-submit');

        submit.addEventListener('click', async () => {

            submit.disabled = true;
            submit.textContent = '登録中…';

            try {

                if (typeof InvoicePermission !== 'undefined') {
                    await InvoicePermission.assertAddRecord();
                }

                const result = await InvoiceOpeningBalance.createAndConfirm({
                    customerCode: overlay.querySelector('#ayanas-ob-customer-code')?.value,
                    customerName: overlay.querySelector('#ayanas-ob-customer-name')?.value,
                    amount: overlay.querySelector('#ayanas-ob-amount')?.value,
                    invoiceDate: overlay.querySelector('#ayanas-ob-invoice-date')?.value,
                    closingDate: overlay.querySelector('#ayanas-ob-closing-date')?.value,
                    billingFrom: overlay.querySelector('#ayanas-ob-billing-from')?.value,
                    billingTo: overlay.querySelector('#ayanas-ob-billing-to')?.value,
                });

                alert(`開始残高請求を登録しました（${result.invoiceNo}）。`);
                overlay.remove();
                location.reload();

            } catch (error) {

                console.error('[AYANAS Opening Balance]', error);
                alert(error?.message || '開始残高の登録に失敗しました。');

            } finally {

                submit.disabled = false;
                submit.textContent = '登録して請求済にする';

            }

        });

    };

    const registerKindChangeEvents = () => {

        const appId = InvoiceConfig.getAppId('INVOICE');

        if (kintone.app.getId() !== appId) {
            return;
        }

        const fieldCodes = [
            INVOICE_FIELDS.invoiceKind,
            ...(InvoiceConfig.INVOICE_KIND_FIELD_CODES ?? []),
        ].filter((code, index, array) => code && array.indexOf(code) === index);

        const events = [];

        fieldCodes.forEach((fieldCode) => {
            events.push(`app.record.create.change.${fieldCode}`);
            events.push(`app.record.edit.change.${fieldCode}`);
        });

        if (events.length === 0) {
            return;
        }

        kintone.events.on(events, (event) => {

            InvoiceOpeningBalance.ensureOpeningBalanceDraft(event.record);

            return event;

        });

    };

    registerKindChangeEvents();

    window.InvoiceOpeningBalance = InvoiceOpeningBalance;

})();
