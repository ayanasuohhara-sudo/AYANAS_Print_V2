(function () {
    'use strict';

    /**
     * 入金管理 App 21（V2）
     * payment_desktop.js — 画面イベント・未入金請求取得・請求書同期
     * PAYMENT_DESKTOP_VERSION: 2.1.10
     */

    if (typeof PaymentCreateV2 === 'undefined') {
        console.error('[payment_desktop] payment_create.js を先に読み込んでください。');
        return;
    }

    if (typeof PaymentCreateV2.refreshCustomerDisplayAmounts !== 'function') {
        window.alert(
            '入金管理JSの payment_create.js が古いか、正しく読み込まれていません。\n'
            + 'App 21 のカスタマイズで payment_create.js（V2.0.3）を payment_desktop.js より先に登録し、両方を最新版に差し替えてください。'
        );
        console.error('[payment_desktop] PaymentCreateV2.VERSION=', PaymentCreateV2.VERSION);
        return;
    }

    const PAYMENT_DESKTOP_VERSION = '2.1.10';

    const PAYMENT_APP_ID = PaymentCreateV2.getPaymentAppId();

    if (kintone.app.getId() !== PAYMENT_APP_ID) {
        return;
    }

    const F = PaymentCreateV2.PAYMENT_FIELDS;
    const AF = PaymentCreateV2.ALLOCATION_FIELDS;

    const HIDDEN_ALLOCATION_COLUMNS = [
        `${F.allocationTable}.${AF.cashAllocation}`,
        `${F.allocationTable}.${AF.feeAllocation}`,
        `${F.allocationTable}.${AF.discountAllocation}`,
    ];

    const BUTTON_FETCH_ID = 'payment-v2-fetch-open-invoices';
    const BUTTON_SUGGEST_ID = 'payment-v2-suggest-allocation';
    const BUTTON_OLDEST_ID = 'payment-v2-oldest-allocation';
    const PANEL_HISTORY_ID = 'payment-v2-history-panel';
    const INVOICE_APP_ID = PaymentCreateV2.getInvoiceAppId();
    const HISTORY_PAGE_SIZE = 500;

    let invoiceNosBeforeEdit = [];
    let invoiceNosBeforeDelete = [];
    let isApplyingRecord = false;
    let deferredShowRunning = false;
    let scheduleAutoSaveStarted = false;
    let frozenEditDisplay = null;
    let frozenEditRows = null;
    let recordWork = Promise.resolve();

    const enqueueRecordWork = (work) => {

        const run = recordWork.then(work, work);

        recordWork = run.then(() => undefined, () => undefined);

        return run;

    };

    const PANEL_CURRENT_UNPAID_ID = 'payment-v2-current-unpaid-panel';

    const SEED_HEADER_FIELD_CODES = [
        F.paymentDate,
        F.paymentMethod,
        F.paymentAmount,
        F.fee,
        F.discountAmount,
        F.customerCode,
    ];

    const sleep = (ms) => new Promise((resolve) => {
        window.setTimeout(resolve, ms);
    });

    /** プラグイン（AYANAS Invoice 等）より後に実行する */
    const scheduleAfterPlugins = (callback) => {
        window.setTimeout(callback, 0);
        window.setTimeout(callback, 150);
    };

    /**
     * Invoice v7 等が取引先欄を無効化することがあるため、ルックアップ入力だけ再有効化する。
     * 取引先名（コピー先）は触らない。
     */
    const ensureCustomerLookupEditable = () => {

        const enableField = (fieldCode) => {

            try {

                const el = kintone.app.record.getFieldElement(fieldCode);

                if (!el) {
                    return;
                }

                el.querySelectorAll('input, textarea').forEach((input) => {
                    input.readOnly = false;
                    input.disabled = false;
                });

                el.querySelectorAll('button').forEach((button) => {
                    button.disabled = false;
                });

            } catch (error) {
                console.warn('[payment_desktop] enable field', fieldCode, error);
            }

        };

        enableField(F.customerCode);
        enableField(F.clientName);

    };

    const hideInternalColumns = (event) => {

        HIDDEN_ALLOCATION_COLUMNS.forEach((fieldCode) => {

            try {
                kintone.app.record.setFieldShown(fieldCode, false);
            } catch (error) {
                console.warn('[payment_desktop] setFieldShown', fieldCode, error);
            }

        });

        return event;

    };

    const getRecordId = (record) => {

        const id = record?.$id?.value;

        return id ? String(id) : null;

    };

    const hasAllocationRows = (record) => {

        const rows = record[F.allocationTable]?.value ?? [];

        return rows.some((row) => String(row?.value?.[AF.invoiceNo]?.value ?? '').trim() !== '');

    };

    const fetchPaymentRecord = async (recordId) => {

        const response = await kintone.api(kintone.api.url('/k/v1/record', true), 'GET', {
            app: PAYMENT_APP_ID,
            id: recordId,
        });

        return response.record;

    };

    const isFrozenEditRecord = (record) => {

        if (!frozenEditDisplay || !getRecordId(record)) {
            return false;
        }

        const customerCode = String(record?.[F.customerCode]?.value ?? '').trim();

        return customerCode === String(frozenEditDisplay.customerCode ?? '').trim();

    };

    const refreshCalculationsNow = async (record, excludeId = null) => {

        const freeze = isFrozenEditRecord(record);

        if (!freeze) {
            await PaymentCreateV2.refreshCustomerDisplayAmounts(record, excludeId);
        }

        if (getRecordId(record) && frozenEditRows) {
            await PaymentCreateV2.refreshChangedAllocationRows(record, excludeId, frozenEditRows);
        } else if (hasAllocationRows(record)) {
            await PaymentCreateV2.refreshRowSnapshots(record, excludeId);
        }

        PaymentCreateV2.splitWriteoffToRows(record);

        if (freeze) {

            const allocationUnchanged = PaymentCreateV2.allocationSignatureUnchanged(record, frozenEditDisplay);

            PaymentCreateV2.restoreFrozenDisplayBalances(record, frozenEditDisplay, {
                restoreBalanceAfter: allocationUnchanged,
            });
            PaymentCreateV2.applyHeaderCalculations(record, {
                preserveBalanceAfter: allocationUnchanged,
            });

            if (allocationUnchanged) {
                PaymentCreateV2.restoreFrozenDisplayBalances(record, frozenEditDisplay, {
                    restoreBalanceAfter: true,
                });
            }

        } else {
            PaymentCreateV2.applyHeaderCalculations(record);
        }

        await renderCurrentUnpaidPanel(record);

    };

    const refreshCalculations = (record, excludeId = null) => (
        enqueueRecordWork(() => refreshCalculationsNow(record, excludeId))
    );

    /** ルックアップ欄（取引先コード等）を触らず、計算結果だけ反映する */
    const CALCULATED_HEADER_FIELD_CODES = [
        F.displayLastInvoiceAmount,
        F.displayCurrentBalance,
        F.displayBalanceAfter,
        F.writeoffAmount,
        F.allocationTotal,
        F.allocationDiff,
    ];

    const applyRecordToScreen = (record, options = {}) => {

        const {
            includeAllocationTable = false,
            includeSeedHeader = false,
            customerLookup = false,
        } = options;

        if (isApplyingRecord) {
            return;
        }

        const patch = {};

        if (includeSeedHeader) {

            SEED_HEADER_FIELD_CODES.forEach((fieldCode) => {

                if (!record[fieldCode]) {
                    return;
                }

                patch[fieldCode] = { ...record[fieldCode] };

                if (fieldCode === F.customerCode && customerLookup) {
                    patch[fieldCode].lookup = true;
                }

            });

        }

        CALCULATED_HEADER_FIELD_CODES.forEach((fieldCode) => {

            if (record[fieldCode]) {
                patch[fieldCode] = record[fieldCode];
            }

        });

        if (includeAllocationTable && record[F.allocationTable]) {
            patch[F.allocationTable] = record[F.allocationTable];
        }

        if (Object.keys(patch).length === 0) {
            return;
        }

        isApplyingRecord = true;

        try {
            kintone.app.record.set({ record: patch });
        } finally {
            window.setTimeout(() => {
                isApplyingRecord = false;
            }, 0);
        }

    };

    const ensureHeaderButtons = () => {

        const space = kintone.app.record.getHeaderMenuSpaceElement();

        if (!space) {
            return;
        }

        if (!document.getElementById(BUTTON_FETCH_ID)) {

            const fetchButton = document.createElement('button');

            fetchButton.id = BUTTON_FETCH_ID;
            fetchButton.type = 'button';
            fetchButton.textContent = '未入金請求取得';
            fetchButton.className = 'kintoneplugin-button-dialog-ok';
            fetchButton.style.marginRight = '8px';
            fetchButton.addEventListener('click', onFetchOpenInvoicesClick);
            space.appendChild(fetchButton);

        }

        if (!document.getElementById(BUTTON_SUGGEST_ID)) {

            const suggestButton = document.createElement('button');

            suggestButton.id = BUTTON_SUGGEST_ID;
            suggestButton.type = 'button';
            suggestButton.textContent = '充当案を作成';
            suggestButton.className = 'kintoneplugin-button-dialog-ok';
            suggestButton.addEventListener('click', onSuggestAllocationClick);
            space.appendChild(suggestButton);

        }

        if (!document.getElementById(BUTTON_OLDEST_ID)) {

            const oldestButton = document.createElement('button');

            oldestButton.id = BUTTON_OLDEST_ID;
            oldestButton.type = 'button';
            oldestButton.textContent = '古い未収から充当';
            oldestButton.className = 'kintoneplugin-button-dialog-ok';
            oldestButton.style.marginLeft = '8px';
            oldestButton.addEventListener('click', onOldestAllocationClick);
            space.appendChild(oldestButton);

        }

    };

    const renderCurrentUnpaidPanel = async (record) => {

        const existing = document.getElementById(PANEL_CURRENT_UNPAID_ID);

        if (existing) {
            existing.remove();
        }

        const customerCode = String(record?.[F.customerCode]?.value ?? '').trim();

        if (!customerCode) {
            return;
        }

        const unpaid = await PaymentCreateV2.computeCustomerCurrentUnpaid(customerCode, record);
        const space = kintone.app.record.getHeaderMenuSpaceElement
            ? kintone.app.record.getHeaderMenuSpaceElement()
            : null;

        if (!space) {
            return;
        }

        const panel = document.createElement('div');

        panel.id = PANEL_CURRENT_UNPAID_ID;
        panel.style.margin = '8px 0';
        panel.textContent = `現在未収（保存しない）: ${unpaid.invoiceUnpaidTotal}`;
        space.appendChild(panel);

    };

    let historyRequestId = 0;
    let historyActiveTab = 'invoice';
    let historySelectionEnabled = false;
    let historySelectionState = null;
    let oldestDisplaySnapshot = null;
    let historyFetchState = 'idle';
    let historyFetchCustomer = '';
    let historyLoadedInvoiceCount = null;
    let historyAwaitingCustomerReload = false;

    const markHistoryFetch = (state, customerCode, invoiceCount) => {

        historyFetchState = state;
        historyFetchCustomer = String(customerCode ?? '').trim();
        historyLoadedInvoiceCount = invoiceCount;

    };

    const escapeHistoryText = (value) => String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const historyFieldText = (record, fieldCode) => {
        const value = record?.[fieldCode]?.value;
        if (value === null || value === undefined) {
            return '';
        }
        return String(value);
    };

    const fetchCustomerHistoryRecords = async (appId, query, fields) => {

        const records = [];
        let offset = 0;

        while (true) {

            const response = await kintone.api(kintone.api.url('/k/v1/records', true), 'GET', {
                app: appId,
                query: `${query} limit ${HISTORY_PAGE_SIZE} offset ${offset}`,
                fields,
            });
            const chunk = Array.isArray(response?.records) ? response.records : [];

            records.push(...chunk);

            if (chunk.length < HISTORY_PAGE_SIZE) {
                break;
            }

            offset += HISTORY_PAGE_SIZE;

        }

        return records;

    };

    const placeHistoryPanel = (container) => {

        const anchorCodes = [F.allocationDiff, F.allocationTotal, F.writeoffAmount, F.customerCode];

        for (let index = 0; index < anchorCodes.length; index += 1) {

            const fieldElement = kintone.app.record.getFieldElement
                ? kintone.app.record.getFieldElement(anchorCodes[index])
                : null;

            if (!fieldElement || !fieldElement.parentNode) {
                continue;
            }

            const row = fieldElement.parentNode;
            const host = row.parentNode;

            if (host && host.insertBefore) {
                host.insertBefore(container, row.nextSibling);
                return;
            }

        }

        const recordGaia = document.querySelector ? document.querySelector('#record-gaia') : null;

        if (recordGaia && recordGaia.appendChild) {
            recordGaia.appendChild(container);
        }

    };

    const historyLink = (href, label) => (
        `<a href="${escapeHistoryText(href)}" target="_blank" rel="noopener noreferrer">${escapeHistoryText(label)}</a>`
    );

    const renderHistoryMessage = (container, message) => {

        if (!container || typeof container.querySelector !== 'function') {
            return;
        }

        const body = container.querySelector('[data-history-body]');

        if (body) {
            body.textContent = message;
        }

    };

    const historyFieldBlank = (record, fieldCode) => {
        const value = record?.[fieldCode]?.value;
        return value == null || String(value).trim() === '';
    };

    const historyAllocationInvoiceNos = (record) => {
        const nos = new Set();
        historyAllocationRows(record).forEach((row) => {
            const invoiceNo = String(row?.value?.[AF.invoiceNo]?.value ?? '').trim();
            if (invoiceNo) {
                nos.add(invoiceNo);
            }
        });
        return nos;
    };

    const invoiceSelectionDecision = (invoiceRecord, paymentRecords, customerCode, excludePaymentRecordId, selectedNos) => {

        const invoiceNo = historyFieldText(invoiceRecord, 'invoice_no');
        const invoiceCustomer = historyFieldText(invoiceRecord, 'customer_code');
        const status = historyFieldText(invoiceRecord, 'invoice_status');
        const carryText = historyFieldText(invoiceRecord, 'carry_over');
        const carryNote = carryText !== '' && historyNumber(carryText) !== 0
            ? '請求後残高は繰越を含むため、充当可能額には使いません。'
            : '';

        if (!invoiceNo) {
            return { selectable: false, amount: '', reason: '請求番号がないため、選択できません。', carryNote };
        }

        if (status !== '請求済' && status !== '確定') {
            return { selectable: false, amount: '', reason: '発行済みではないため、選択できません。', carryNote };
        }

        if (!customerCode || !invoiceCustomer) {
            return { selectable: false, amount: '', reason: '取引先を確認できないため、選択できません。', carryNote };
        }

        if (invoiceCustomer !== customerCode) {
            return { selectable: false, amount: '', reason: '画面の取引先と違う請求のため、選択できません。', carryNote };
        }

        if (historyFieldBlank(invoiceRecord, 'invoice_amount') && historyFieldBlank(invoiceRecord, 'total')) {
            return { selectable: false, amount: '', reason: '回収対象額を確認できないため、選択できません。', carryNote };
        }

        if (!Array.isArray(paymentRecords)) {
            return { selectable: false, amount: '', reason: '充当済みの金額を確認できないため、選択できません。', carryNote };
        }

        const missingAllocation = paymentRecords.some((paymentRecord) => !Array.isArray(paymentRecord?.[F.allocationTable]?.value));

        if (missingAllocation) {
            return { selectable: false, amount: '', reason: '充当明細を確認できないため、選択できません。', carryNote };
        }

        const amount = PaymentCreateV2.computeInvoiceOpenBalance(
            invoiceRecord,
            paymentRecords,
            excludePaymentRecordId
        );

        if (selectedNos && selectedNos.has(invoiceNo)) {
            return { selectable: false, amount: String(amount), reason: 'この請求は既に充当明細にあります。', carryNote };
        }

        if (!(amount > 0)) {
            return { selectable: false, amount: String(amount), reason: 'この請求に充当できる未収はありません。', carryNote };
        }

        return { selectable: true, amount: String(amount), reason: '', carryNote };

    };

    const buildHistorySelectionState = async (invoiceRecords, customerCode) => {

        if (!historySelectionEnabled) {
            return null;
        }

        const record = kintone.app.record.get().record;
        const excludeId = getRecordId(record);
        let paymentRecords = null;
        let loadError = '';

        try {
            paymentRecords = await PaymentCreateV2.fetchAllActivePaymentRecords();
        } catch (error) {
            loadError = '充当済みの金額を取得できないため、選択できません。';
            console.error('[payment_desktop] selection payments', error);
        }

        const selectedNos = historyAllocationInvoiceNos(record);
        const decisions = {};

        (invoiceRecords || []).forEach((invoiceRecord) => {
            const invoiceNo = historyFieldText(invoiceRecord, 'invoice_no');
            if (loadError) {
                decisions[invoiceNo] = {
                    selectable: false,
                    amount: '',
                    reason: loadError,
                    carryNote: '',
                };
                return;
            }
            decisions[invoiceNo] = invoiceSelectionDecision(
                invoiceRecord,
                paymentRecords,
                customerCode,
                excludeId,
                selectedNos
            );
        });

        return {
            customerCode,
            invoiceRecords,
            paymentRecords,
            decisions,
        };

    };

    const renderInvoiceHistoryTable = (records) => {

        if (!records.length) {
            return '<p data-history-empty="invoice">請求履歴はありません。</p>';
        }

        const selection = historySelectionEnabled ? historySelectionState : null;
        const rows = records.map((item) => {

            const recordId = historyFieldText(item, '$id');
            const invoiceNo = historyFieldText(item, 'invoice_no');
            const periodFrom = historyFieldText(item, 'billing_from');
            const periodTo = historyFieldText(item, 'billing_to');
            const period = periodFrom || periodTo ? `${periodFrom}〜${periodTo}` : '';
            const numberCell = recordId
                ? historyLink(`/k/${INVOICE_APP_ID}/show#record=${recordId}`, invoiceNo)
                : escapeHistoryText(invoiceNo);
            const payStatus = historyFieldText(item, 'payment_status');
            const unpaid = payStatus === '未入金';
            const partial = payStatus === '一部入金';
            const rowStyle = unpaid
                ? ' data-invoice-payment-status="未入金" style="background:#fff3e0;border-left:4px solid #ef6c00;"'
                : partial
                    ? ' data-invoice-payment-status="一部入金" style="background:#e3f2fd;border-left:4px solid #1565c0;"'
                    : '';
            const statusCell = unpaid || partial
                ? `<strong>${escapeHistoryText(payStatus)}</strong>`
                : escapeHistoryText(payStatus);
            const decision = selection?.decisions?.[invoiceNo];
            const selectionCells = selection
                ? `<td style="border:1px solid #ddd;padding:4px;text-align:right;">${escapeHistoryText(decision?.amount ?? '')}</td>
                <td style="border:1px solid #ddd;padding:4px;">${decision?.selectable
                    ? `<button type="button" data-history-select="${escapeHistoryText(invoiceNo)}">充当先に選択</button>`
                    : `<span data-history-select-blocked="${escapeHistoryText(invoiceNo)}">${escapeHistoryText(decision?.reason || '選択できません。')}</span>`}
                    ${decision?.carryNote ? `<span>${escapeHistoryText(decision.carryNote)}</span>` : ''}</td>`
                : '';

            return `<tr${rowStyle}>
                <td style="border:1px solid #ddd;padding:4px;">${escapeHistoryText(historyFieldText(item, 'invoice_date'))}</td>
                <td style="border:1px solid #ddd;padding:4px;">${numberCell}</td>
                <td style="border:1px solid #ddd;padding:4px;">${escapeHistoryText(period)}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:right;">${escapeHistoryText(historyFieldText(item, 'carry_over'))}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:right;">${escapeHistoryText(historyFieldText(item, 'payment_amount'))}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:right;">${escapeHistoryText(historyFieldText(item, 'invoice_amount'))}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:right;">${escapeHistoryText(historyFieldText(item, 'balance'))}</td>
                <td style="border:1px solid #ddd;padding:4px;">${statusCell}</td>
                ${selectionCells}
            </tr>`;

        }).join('');

        const selectionHeaders = selection
            ? `<th style="border:1px solid #ddd;padding:4px;text-align:right;">充当可能額</th>
                        <th style="border:1px solid #ddd;padding:4px;">選択</th>`
            : '';

        return `<div style="overflow-x:auto;max-width:100%;">
            <table style="width:100%;max-width:920px;border-collapse:collapse;font-size:12px;">
                <thead>
                    <tr>
                        <th style="border:1px solid #ddd;padding:4px;">請求日</th>
                        <th style="border:1px solid #ddd;padding:4px;">請求番号</th>
                        <th style="border:1px solid #ddd;padding:4px;">請求対象期間</th>
                        <th style="border:1px solid #ddd;padding:4px;text-align:right;">前回請求残高</th>
                        <th style="border:1px solid #ddd;padding:4px;text-align:right;">今回入金額</th>
                        <th style="border:1px solid #ddd;padding:4px;text-align:right;">当月税込売上</th>
                        <th style="border:1px solid #ddd;padding:4px;text-align:right;">請求後残高</th>
                        <th style="border:1px solid #ddd;padding:4px;">入金確認</th>
                        ${selectionHeaders}
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
            ${selection ? '<p data-history-select-message="1"></p>' : ''}
        </div>`;

    };

    const showHistorySelectMessage = (message) => {
        const panel = document.getElementById(PANEL_HISTORY_ID);
        const target = panel && panel.querySelector ? panel.querySelector('[data-history-select-message]') : null;
        if (target) {
            target.textContent = message;
        }
    };

    const selectHistoryInvoice = async (invoiceNo) => {

        if (!historySelectionEnabled || !historySelectionState) {
            return;
        }

        const record = kintone.app.record.get().record;
        const customerCode = String(record?.[F.customerCode]?.value ?? '').trim();

        if (customerCode !== historySelectionState.customerCode) {
            showHistorySelectMessage('取引先が変わったため、選択できません。');
            return;
        }

        const invoiceRecord = (historySelectionState.invoiceRecords || []).find((item) => (
            historyFieldText(item, 'invoice_no') === invoiceNo
        ));

        if (!invoiceRecord) {
            showHistorySelectMessage('請求を確認できないため、選択できません。');
            return;
        }

        let paymentRecords = historySelectionState.paymentRecords;

        try {
            paymentRecords = await PaymentCreateV2.fetchAllActivePaymentRecords();
        } catch (error) {
            console.error('[payment_desktop] selection refresh', error);
            showHistorySelectMessage('充当済みの金額を取得できないため、選択できません。');
            return;
        }

        const decision = invoiceSelectionDecision(
            invoiceRecord,
            paymentRecords,
            customerCode,
            getRecordId(record),
            historyAllocationInvoiceNos(record)
        );

        if (!decision.selectable) {
            showHistorySelectMessage(decision.reason);
            return;
        }

        if (!record[F.allocationTable] || !Array.isArray(record[F.allocationTable].value)) {
            showHistorySelectMessage('充当明細を確認できないため、選択できません。');
            return;
        }

        const built = PaymentCreateV2.buildAllocationRowFromInvoice(
            invoiceRecord,
            paymentRecords,
            getRecordId(record)
        );
        built.value[AF.allocationAmount] = { type: 'NUMBER', value: '' };

        const rows = record[F.allocationTable].value;
        const blankIndex = rows.findIndex((row) => {
            const rowInvoice = String(row?.value?.[AF.invoiceNo]?.value ?? '').trim();
            const rowAmount = String(row?.value?.[AF.allocationAmount]?.value ?? '').trim();
            return !rowInvoice && !rowAmount;
        });

        if (blankIndex >= 0) {
            const rowId = rows[blankIndex]?.id;
            rows[blankIndex] = rowId ? { id: rowId, value: built.value } : built;
        } else {
            rows.push(built);
        }

        applyRecordToScreen(record, { includeAllocationTable: true });
        await captureOldestDisplaySnapshot(kintone.app.record.get().record);
        historySelectionState = await buildHistorySelectionState(historySelectionState.invoiceRecords, customerCode);
        showHistorySelectMessage(`${invoiceNo} を充当明細へ入れました。今回充当額は入力してください。`);

        const panel = document.getElementById(PANEL_HISTORY_ID);
        const body = panel && panel.querySelector ? panel.querySelector('[data-history-body]') : null;
        if (body && historyActiveTab !== 'payment') {
            body.innerHTML = renderInvoiceHistoryTable(historySelectionState.invoiceRecords);
            bindHistorySelectionButtons(panel);
            showHistorySelectMessage(`${invoiceNo} を充当明細へ入れました。今回充当額は入力してください。`);
        }

    };

    const bindHistorySelectionButtons = (panel) => {

        if (!historySelectionEnabled || !panel || !panel.querySelectorAll) {
            return;
        }

        Array.prototype.forEach.call(panel.querySelectorAll('[data-history-select]'), (button) => {
            if (!button || typeof button.addEventListener !== 'function') {
                return;
            }
            button.addEventListener('click', () => {
                void selectHistoryInvoice(button.getAttribute('data-history-select'));
            });
        });

    };

    const historyNumber = (value) => {
        const number = Number(value);
        return Number.isFinite(number) ? number : 0;
    };

    const historyAllocationRows = (record) => {
        const table = record?.[F.allocationTable];
        return Array.isArray(table?.value) ? table.value : [];
    };

    const historyPaymentAllocationView = (record) => {

        const invoiceNos = [];
        const allocationAmounts = [];
        let allocatedToInvoice = 0;
        let blankAllocated = 0;

        historyAllocationRows(record).forEach((row) => {
            const rowValue = row?.value || {};
            const invoiceNo = String(rowValue?.[AF.invoiceNo]?.value ?? '').trim();
            const amountText = String(rowValue?.[AF.allocationAmount]?.value ?? '').trim();
            const amount = historyNumber(amountText);

            if (!invoiceNo) {
                blankAllocated += amount;
                return;
            }

            invoiceNos.push(escapeHistoryText(invoiceNo));
            allocationAmounts.push(escapeHistoryText(amountText));
            allocatedToInvoice += amount;
        });

        const writeoffText = historyFieldText(record, F.writeoffAmount);
        const writeoff = writeoffText !== ''
            ? historyNumber(writeoffText)
            : historyNumber(historyFieldText(record, F.paymentAmount))
                + historyNumber(historyFieldText(record, F.fee))
                + historyNumber(historyFieldText(record, F.discountAmount));
        const remainder = writeoff - allocatedToInvoice - blankAllocated;
        const unallocated = blankAllocated + (remainder > 0 ? remainder : 0);

        return {
            invoiceNos: invoiceNos.join('<br/>'),
            allocationAmounts: allocationAmounts.join('<br/>'),
            unallocated: String(unallocated),
        };

    };

    const renderPaymentHistoryTable = (records) => {

        if (!records.length) {
            return '<p data-history-empty="payment">入金履歴はありません。</p>';
        }

        const rows = records.map((item) => {

            const recordId = historyFieldText(item, '$id');
            const paymentNo = historyFieldText(item, F.paymentNo);
            const status = historyFieldText(item, F.paymentRecordStatus);
            const cancelled = status === '取消';
            const allocation = historyPaymentAllocationView(item);
            const numberCell = recordId
                ? historyLink(`/k/${PAYMENT_APP_ID}/show#record=${recordId}`, paymentNo)
                : escapeHistoryText(paymentNo);
            const statusCell = cancelled
                ? '<strong data-payment-cancelled="1">取消</strong>'
                : escapeHistoryText(status);

            return `<tr${cancelled ? ' data-payment-cancelled-row="1" style="background:#f3f3f3;"' : ''}>
                <td style="border:1px solid #ddd;padding:4px;">${escapeHistoryText(historyFieldText(item, F.paymentDate))}</td>
                <td style="border:1px solid #ddd;padding:4px;">${numberCell}${cancelled ? ' <strong>取消</strong>' : ''}</td>
                <td style="border:1px solid #ddd;padding:4px;">${escapeHistoryText(historyFieldText(item, F.paymentMethod))}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:right;">${escapeHistoryText(historyFieldText(item, F.paymentAmount))}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:right;">${escapeHistoryText(historyFieldText(item, F.fee))}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:right;">${escapeHistoryText(historyFieldText(item, F.discountAmount))}</td>
                <td style="border:1px solid #ddd;padding:4px;">${allocation.invoiceNos}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:right;">${allocation.allocationAmounts}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:right;">${escapeHistoryText(allocation.unallocated)}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:right;">${escapeHistoryText(historyFieldText(item, F.displayBalanceAfter))}</td>
                <td style="border:1px solid #ddd;padding:4px;">${statusCell}</td>
            </tr>`;

        }).join('');

        return `<div style="overflow-x:auto;max-width:100%;">
            <table style="width:100%;max-width:920px;border-collapse:collapse;font-size:12px;">
                <thead>
                    <tr>
                        <th style="border:1px solid #ddd;padding:4px;">入金日</th>
                        <th style="border:1px solid #ddd;padding:4px;">入金番号</th>
                        <th style="border:1px solid #ddd;padding:4px;">方法</th>
                        <th style="border:1px solid #ddd;padding:4px;text-align:right;">入金額</th>
                        <th style="border:1px solid #ddd;padding:4px;text-align:right;">手数料</th>
                        <th style="border:1px solid #ddd;padding:4px;text-align:right;">値引</th>
                        <th style="border:1px solid #ddd;padding:4px;">充当先請求番号</th>
                        <th style="border:1px solid #ddd;padding:4px;text-align:right;">充当額</th>
                        <th style="border:1px solid #ddd;padding:4px;text-align:right;">未充当額</th>
                        <th style="border:1px solid #ddd;padding:4px;text-align:right;">入金後残高</th>
                        <th style="border:1px solid #ddd;padding:4px;">状態</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>`;

    };

    const liveHistoryCustomerCode = () => String(
        kintone.app.record.get()?.record?.[F.customerCode]?.value ?? ''
    ).trim();

    const renderHistoryPanel = async (customerCode) => {

        const code = String(customerCode ?? '').trim();
        const liveCode = liveHistoryCustomerCode();

        if (!code) {
            if (liveCode) {
                return;
            }

            historyRequestId += 1;
            markHistoryFetch('idle', '', null);
            historyAwaitingCustomerReload = false;
            oldestDisplaySnapshot = null;

            const emptyPanel = document.getElementById(PANEL_HISTORY_ID);

            if (emptyPanel && emptyPanel.remove) {
                emptyPanel.remove();
            }

            return;
        }

        if (liveCode && liveCode !== code) {
            return;
        }

        const requestId = historyRequestId + 1;
        historyRequestId = requestId;
        markHistoryFetch('loading', code, null);
        oldestDisplaySnapshot = null;

        const existing = document.getElementById(PANEL_HISTORY_ID);

        if (existing && existing.remove) {
            existing.remove();
        }

        const container = document.createElement('div');

        container.id = PANEL_HISTORY_ID;
        container.setAttribute('data-history-customer', code);
        container.style.margin = '12px 0';
        container.style.padding = '10px';
        container.style.border = '1px solid #ccc';
        container.style.background = '#fafafa';
        container.style.maxWidth = '960px';
        container.style.boxSizing = 'border-box';

        container.innerHTML = `
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px;">
                <button type="button" data-history-tab="invoice">請求履歴</button>
                <button type="button" data-history-tab="payment">入金履歴</button>
                <button type="button" data-history-refresh="1">履歴を更新</button>
            </div>
            <div data-history-body="1">読み込み中です。</div>`;

        placeHistoryPanel(container);
        renderHistoryMessage(container, '読み込み中です。');

        const tabButtons = container.querySelectorAll ? container.querySelectorAll('[data-history-tab]') : [];
        const refreshButton = container.querySelector ? container.querySelector('[data-history-refresh]') : null;
        let invoiceRecords = [];
        let paymentRecords = [];
        let loadState = 'loading';

        const showActiveTab = () => {

            if (loadState === 'loading') {
                renderHistoryMessage(container, '読み込み中です。');
                return;
            }

            if (loadState === 'error') {
                renderHistoryMessage(container, '履歴を取得できませんでした。権限と通信を確認してください。');
                return;
            }

            const body = container.querySelector('[data-history-body]');

            if (!body) {
                return;
            }

            body.innerHTML = historyActiveTab === 'payment'
                ? renderPaymentHistoryTable(paymentRecords)
                : renderInvoiceHistoryTable(invoiceRecords);

            if (historyActiveTab !== 'payment') {
                bindHistorySelectionButtons(container);
            }

        };

        Array.prototype.forEach.call(tabButtons, (button) => {
            if (!button || typeof button.addEventListener !== 'function') {
                return;
            }
            button.addEventListener('click', () => {
                historyActiveTab = button.getAttribute('data-history-tab') === 'payment' ? 'payment' : 'invoice';
                showActiveTab();
            });
        });

        if (refreshButton && typeof refreshButton.addEventListener === 'function') {
            refreshButton.addEventListener('click', () => {
                const current = kintone.app.record.get().record;
                void renderHistoryPanel(current?.[F.customerCode]?.value);
            });
        }

        const escaped = code.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

        try {

            const [invoices, payments] = await Promise.all([
                fetchCustomerHistoryRecords(
                    INVOICE_APP_ID,
                    `customer_code = "${escaped}" order by invoice_date desc, invoice_no desc`,
                    ['$id', 'invoice_date', 'invoice_no', 'billing_from', 'billing_to', 'carry_over', 'payment_amount', 'invoice_amount', 'total', 'balance', 'payment_status', 'invoice_status', 'customer_code']
                ),
                fetchCustomerHistoryRecords(
                    PAYMENT_APP_ID,
                    `${F.customerCode} = "${escaped}" order by ${F.paymentDate} desc, $id desc`,
                    ['$id', F.paymentDate, F.paymentNo, F.paymentMethod, F.paymentAmount, F.fee, F.discountAmount, F.writeoffAmount, F.displayBalanceAfter, F.paymentRecordStatus, F.allocationTable]
                ),
            ]);

            if (requestId !== historyRequestId) {
                return;
            }

            const currentCode = String(kintone.app.record.get().record?.[F.customerCode]?.value ?? '').trim();

            if (currentCode !== code) {
                return;
            }

            invoiceRecords = invoices.filter((item) => {
                const status = historyFieldText(item, 'invoice_status');
                return status === '請求済' || status === '確定';
            });
            paymentRecords = payments;
            historySelectionState = await buildHistorySelectionState(invoiceRecords, code);
            await captureOldestDisplaySnapshot(kintone.app.record.get().record);

            if (requestId !== historyRequestId) {
                return;
            }

            markHistoryFetch('ready', code, invoiceRecords.length);
            historyAwaitingCustomerReload = false;
            loadState = 'ready';

            try {
                showActiveTab();
            } catch (renderError) {
                console.error('[payment_desktop] history render', renderError);
            }

        } catch (error) {

            console.error('[payment_desktop] history', error);

            if (requestId !== historyRequestId) {
                return;
            }

            markHistoryFetch('error', code, null);
            loadState = 'error';

            try {
                showActiveTab();
            } catch (renderError) {
                console.error('[payment_desktop] history render', renderError);
            }

        }

    };

    const applyUrlSeedParams = async (record) => {

        const params = new URLSearchParams(window.location.search);
        const customerCode = params.get('customer_code');
        const invoiceNo = params.get('invoice_no');
        const fromSchedule = params.get('from_schedule') === '1';

        const setIfEmpty = (fieldCode, rawValue) => {

            if (rawValue === null || rawValue === undefined || String(rawValue).trim() === '') {
                return;
            }

            const field = record[fieldCode];

            if (!field || typeof field !== 'object') {
                return;
            }

            if (!String(field.value ?? '').trim()) {
                field.value = String(rawValue).trim();
            }

        };

        if (customerCode && record[F.customerCode]) {

            record[F.customerCode].value = customerCode.trim();

            if (fromSchedule) {
                record[F.customerCode].lookup = true;
            }

        }

        if (fromSchedule) {

            setIfEmpty(F.paymentDate, params.get('payment_date'));
            setIfEmpty(F.paymentMethod, params.get('payment_method'));
            setIfEmpty(F.paymentAmount, params.get('payment_amount'));
            setIfEmpty(F.fee, params.get('fee'));
            setIfEmpty(F.discountAmount, params.get('discount_amount'));

        }

        if (fromSchedule && customerCode && !invoiceNo) {

            if (!record[F.allocationTable] || typeof record[F.allocationTable] !== 'object') {
                record[F.allocationTable] = { type: 'SUBTABLE', value: [] };
            }

            const paymentRecords = await PaymentCreateV2.fetchAllActivePaymentRecords();
            const openInvoices = await PaymentCreateV2.fetchOpenInvoicesForCustomer(customerCode, getRecordId(record));

            record[F.allocationTable].value = openInvoices.map((invoiceRecord) => (
                PaymentCreateV2.buildAllocationRowFromInvoice(invoiceRecord, paymentRecords, getRecordId(record))
            ));

            PaymentCreateV2.syncAllocationAmountsWithWriteoff(record);

            return;

        }

        if (!invoiceNo) {
            return;
        }

        const table = record[F.allocationTable];

        if (!table?.value?.length) {
            table.value = [];
        }

        const hasRow = table.value.some((row) => (
            String(row?.value?.[AF.invoiceNo]?.value ?? '').trim() === invoiceNo.trim()
        ));

        if (hasRow) {
            return;
        }

        const invoiceRecord = await PaymentCreateV2.fetchInvoiceRecordByNo(invoiceNo);

        if (!invoiceRecord) {
            return;
        }

        const paymentRecords = await PaymentCreateV2.fetchAllActivePaymentRecords();
        const excludeId = getRecordId(record);

        table.value.push(PaymentCreateV2.buildAllocationRowFromInvoice(
            invoiceRecord,
            paymentRecords,
            excludeId
        ));

    };

    const runCustomerRefresh = async (record, excludeId) => {

        await refreshCalculations(record, excludeId);
        await renderHistoryPanel(record[F.customerCode]?.value);

    };

    const onFetchOpenInvoicesClick = async () => {

        try {

            const record = kintone.app.record.get().record;
            const customerCode = String(record[F.customerCode]?.value ?? '').trim();

            if (!customerCode) {
                window.alert('先に取引先コードを選択してください。');
                return;
            }

            const existingRows = record[F.allocationTable]?.value ?? [];

            if (existingRows.length > 0 && !window.confirm('充当明細を未入金請求で置き換えますか？')) {
                return;
            }

            const excludeId = getRecordId(record);
            const openInvoices = await PaymentCreateV2.fetchOpenInvoicesForCustomer(customerCode, excludeId);
            const paymentRecords = await PaymentCreateV2.fetchAllActivePaymentRecords();

            record[F.allocationTable].value = openInvoices.map((invoiceRecord) => (
                PaymentCreateV2.buildAllocationRowFromInvoice(invoiceRecord, paymentRecords, excludeId)
            ));

            PaymentCreateV2.suggestAllocationAmounts(record);
            PaymentCreateV2.splitWriteoffToRows(record);
            await refreshCalculations(record, excludeId);

            applyRecordToScreen(record, { includeAllocationTable: true });

        } catch (error) {

            console.error('[payment_desktop] fetch open invoices', error);
            window.alert(`未入金請求の取得に失敗しました。\n${error.message ?? error}`);

        }

    };

    const onSuggestAllocationClick = async () => {

        try {

            const record = kintone.app.record.get().record;
            const excludeId = getRecordId(record);

            if (!PaymentCreateV2.manualAllocationIsConsistent(record)) {
                PaymentCreateV2.suggestAllocationAmounts(record);
            }
            PaymentCreateV2.splitWriteoffToRows(record);
            await refreshCalculations(record, excludeId);

            applyRecordToScreen(record, { includeAllocationTable: true });

        } catch (error) {

            console.error('[payment_desktop] suggest allocation', error);
            window.alert(`充当案の作成に失敗しました。\n${error.message ?? error}`);

        }

    };

    const isScheduleAutoSave = () => {

        const params = new URLSearchParams(window.location.search);

        return params.get('from_schedule') === '1' && params.get('auto_save') === '1';

    };

    const getScheduleChannel = () => new URLSearchParams(window.location.search).get('channel') ?? '';

    const notifyScheduleOpener = (payload) => {

        const channel = getScheduleChannel();

        if (!isScheduleAutoSave() || !channel) {
            return;
        }

        try {

            window.opener?.postMessage({
                channel,
                ...payload,
            }, window.location.origin);

        } catch (error) {

            console.warn('[payment_desktop] notify opener', error);

        }

    };

    const clickRecordSaveButton = () => {

        const selectors = [
            '.gaia-ui-actionmenu-save',
            'button[data-cy="record-save-gaia"]',
            '.contents-bottommenu .gaia-ui-actionmenu-save',
        ];

        for (let index = 0; index < selectors.length; index += 1) {

            const button = document.querySelector(selectors[index]);

            if (button && !button.disabled) {
                button.click();
                return true;
            }

        }

        return false;

    };

    const waitScheduleRecordReady = async () => {

        const params = new URLSearchParams(window.location.search);
        const expectedCode = String(params.get('customer_code') ?? '').trim();
        const expectedAmount = Number(params.get('payment_amount') ?? 0);

        for (let attempt = 0; attempt < 40; attempt += 1) {

            const { record } = kintone.app.record.get();
            const code = String(record[F.customerCode]?.value ?? '').trim();
            const paymentAmount = Number(record[F.paymentAmount]?.value ?? 0);
            const rows = record[F.allocationTable]?.value ?? [];

            const hasInvoiceRow = rows.some((row) => (
                String(row?.value?.[AF.invoiceNo]?.value ?? '').trim() !== ''
            ));

            const hasAllocation = rows.some((row) => (
                Number(row?.value?.[AF.allocationAmount]?.value ?? 0) > 0
            ));

            const writeoff = PaymentCreateV2.computeWriteoffAmount(record);
            const allocationTotal = PaymentCreateV2.sumAllocationAmount(record);
            const writeoffMatched = Math.abs(writeoff - allocationTotal) <= 0.0001;

            if (
                code === expectedCode
                && paymentAmount === expectedAmount
                && hasInvoiceRow
                && hasAllocation
                && writeoffMatched
            ) {
                return true;
            }

            await sleep(250);

        }

        return false;

    };

    const runAutoSaveFromSchedule = async () => {

        if (!isScheduleAutoSave() || scheduleAutoSaveStarted) {
            return;
        }

        scheduleAutoSaveStarted = true;

        const ready = await waitScheduleRecordReady();

        if (!ready) {
            notifyScheduleOpener({
                type: 'ayanas-payment-failed',
                message: '入金画面への値の反映または充当明細の準備が完了しませんでした。App 21 で内容を確認して保存してください。',
            });
            return;
        }

        try {

            const current = kintone.app.record.get();
            const record = current.record;
            const excludeId = getRecordId(record);

            await PaymentCreateV2.refreshRowSnapshots(record, excludeId);
            PaymentCreateV2.syncAllocationAmountsWithWriteoff(record);

            applyRecordToScreen(record, {
                includeAllocationTable: true,
                includeSeedHeader: false,
            });

        } catch (error) {

            console.error('[payment_desktop] schedule reconcile before save', error);
            notifyScheduleOpener({
                type: 'ayanas-payment-failed',
                message: error?.message ?? String(error),
            });
            return;

        }

        await sleep(400);

        if (!clickRecordSaveButton()) {
            notifyScheduleOpener({
                type: 'ayanas-payment-failed',
                message: '保存ボタンが見つかりません。App 21 画面で手動保存してください。',
            });
        }

    };

    const onShow = (event) => {

        historySelectionEnabled = true;
        oldestDisplaySnapshot = null;
        deferredShowRunning = false;
        const showCustomer = String(event.record?.[F.customerCode]?.value ?? '').trim();
        markHistoryFetch(showCustomer ? 'loading' : 'idle', showCustomer, null);
        historyAwaitingCustomerReload = false;
        hideInternalColumns(event);
        ensureHeaderButtons();

        if (event.type === 'app.record.edit.show') {
            invoiceNosBeforeEdit = PaymentCreateV2.collectInvoiceNosFromRecord(event.record);
            frozenEditDisplay = PaymentCreateV2.captureDisplayBalances(event.record);
            frozenEditRows = PaymentCreateV2.captureAllocationRowSnapshots(event.record);
        } else {
            frozenEditDisplay = null;
            frozenEditRows = null;
        }

        const runDeferredShowWork = async () => {

            if (deferredShowRunning) {
                return;
            }

            deferredShowRunning = true;

            ensureCustomerLookupEditable();

            try {

                const current = kintone.app.record.get().record;
                const excludeId = getRecordId(current);
                const fromSchedule = new URLSearchParams(window.location.search).get('from_schedule') === '1';

                await applyUrlSeedParams(current);
                await runCustomerRefresh(current, excludeId);

                applyRecordToScreen(current, {
                    includeSeedHeader: fromSchedule,
                    customerLookup: fromSchedule,
                    includeAllocationTable: hasAllocationRows(current),
                });

                if (fromSchedule) {
                    await sleep(300);

                    const synced = kintone.app.record.get().record;

                    await PaymentCreateV2.refreshRowSnapshots(synced, excludeId);
                    PaymentCreateV2.syncAllocationAmountsWithWriteoff(synced);

                    applyRecordToScreen(synced, {
                        includeSeedHeader: true,
                        customerLookup: false,
                        includeAllocationTable: true,
                    });

                    await runCustomerRefresh(synced, excludeId);

                    applyRecordToScreen(kintone.app.record.get().record, {
                        includeAllocationTable: true,
                    });
                }

                await renderHistoryPanel(kintone.app.record.get().record[F.customerCode]?.value);

                await runAutoSaveFromSchedule();

            } catch (error) {

                console.error('[payment_desktop] show (deferred)', error);

                const failedCustomer = liveHistoryCustomerCode();

                if (failedCustomer && historyFetchState !== 'ready') {
                    markHistoryFetch('error', failedCustomer, null);
                }

                if (isScheduleAutoSave()) {
                    notifyScheduleOpener({
                        type: 'ayanas-payment-failed',
                        message: error?.message ?? String(error),
                    });
                } else {
                    window.alert(`画面の初期表示に失敗しました。\n${error.message ?? error}`);
                }

            } finally {
                deferredShowRunning = false;
            }

        };

        if (isScheduleAutoSave()) {
            window.setTimeout(() => {
                void runDeferredShowWork();
            }, 250);
        } else {
            scheduleAfterPlugins(() => {
                void runDeferredShowWork();
            });
        }

        return event;

    };

    const runChangeRefresh = async (isCustomerEvent) => {

        const { record } = kintone.app.record.get();
        const excludeId = getRecordId(record);

        await enqueueRecordWork(async () => {

            await refreshCalculationsNow(record, excludeId);

            if (PaymentCreateV2.autoFillAllocationIfEmpty(record)) {
                PaymentCreateV2.splitWriteoffToRows(record);
                PaymentCreateV2.applyHeaderCalculations(record);
            }

        });

        if (isCustomerEvent) {
            await renderHistoryPanel(record[F.customerCode]?.value);
            ensureCustomerLookupEditable();
        }

        applyRecordToScreen(record, {
            includeAllocationTable: hasAllocationRows(record),
        });

        if (oldestDisplaySnapshot && oldestFieldText(record, F.customerCode) === oldestDisplaySnapshot.customerCode) {
            oldestDisplaySnapshot.writeoff = PaymentCreateV2.computeWriteoffAmount(record);
            oldestDisplaySnapshot.allocations = snapshotAllocationRows(record);
        }

    };

    const onCustomerOrAmountChange = (event) => {

        if (isApplyingRecord) {
            return event;
        }

        const isCustomerEvent = event.type.includes(`change.${F.customerCode}`)
            || event.type.includes(`change.${F.customerName}`);

        if (isCustomerEvent) {
            const changedCustomer = oldestFieldText(event.record, F.customerCode);
            markHistoryFetch(changedCustomer ? 'loading' : 'idle', changedCustomer, null);
            historyAwaitingCustomerReload = Boolean(changedCustomer);
            oldestDisplaySnapshot = null;
        }

        window.setTimeout(() => {

            void runChangeRefresh(isCustomerEvent).catch((error) => {

                console.error('[payment_desktop] change', error);
                window.alert(`金額の再計算に失敗しました。\n${error.message ?? error}`);

            });

        }, 0);

        return event;

    };

    const oldestFieldText = (record, fieldCode) => String(record?.[fieldCode]?.value ?? '').trim();

    const oldestRequiredFieldsReady = (record) => (
        oldestFieldText(record, F.customerCode) !== ''
        && oldestFieldText(record, F.paymentDate) !== ''
        && oldestFieldText(record, F.paymentMethod) !== ''
        && oldestFieldText(record, F.paymentAmount) !== ''
        && record?.[F.fee] != null
        && record?.[F.discountAmount] != null
    );

    const oldestInvoiceUnsafeReason = (invoiceRecord, paymentRecords, customerCode) => {

        const invoiceNo = oldestFieldText(invoiceRecord, 'invoice_no');
        const invoiceCustomer = oldestFieldText(invoiceRecord, 'customer_code');
        const status = oldestFieldText(invoiceRecord, 'invoice_status');

        if (!invoiceNo) {
            return '請求番号がないため、充当できません。';
        }

        if (status !== '請求済' && status !== '確定') {
            return `請求 ${invoiceNo} は発行済みではないため、充当できません。`;
        }

        if (!customerCode || (invoiceCustomer && invoiceCustomer !== customerCode)) {
            return `請求 ${invoiceNo} の取引先を確認できないため、充当できません。`;
        }

        const amountBlank = invoiceRecord?.invoice_amount?.value == null || String(invoiceRecord.invoice_amount.value).trim() === '';
        const totalBlank = invoiceRecord?.total?.value == null || String(invoiceRecord.total.value).trim() === '';

        if (amountBlank && totalBlank) {
            return `請求 ${invoiceNo} の回収対象額を確認できないため、充当できません。`;
        }

        if (!Array.isArray(paymentRecords) || paymentRecords.some((paymentRecord) => !Array.isArray(paymentRecord?.[F.allocationTable]?.value))) {
            return '充当済みの金額を確認できないため、充当できません。';
        }

        return '';

    };

    const buildOldestAllocationPlan = (invoiceRecords, paymentRecords, customerCode, excludePaymentRecordId, writeoff) => {

        const ordered = PaymentCreateV2.sortInvoicesOldestFirst(invoiceRecords || []);
        const rows = [];
        let pool = writeoff;
        const unpaid = [];

        for (let index = 0; index < ordered.length; index += 1) {

            const invoiceRecord = ordered[index];
            const reason = oldestInvoiceUnsafeReason(invoiceRecord, paymentRecords, customerCode);

            if (reason) {
                return { ok: false, reason, rows: [], unpaid: [] };
            }

            const open = PaymentCreateV2.computeInvoiceOpenBalance(
                invoiceRecord,
                paymentRecords,
                excludePaymentRecordId
            );
            const invoiceNo = oldestFieldText(invoiceRecord, 'invoice_no');

            unpaid.push({ invoiceNo, open, status: oldestFieldText(invoiceRecord, 'invoice_status') });

            if (!(open > 0) || pool <= 0) {
                continue;
            }

            const amount = Math.min(open, pool);
            const row = PaymentCreateV2.buildAllocationRowFromInvoice(
                invoiceRecord,
                paymentRecords,
                excludePaymentRecordId
            );

            row.value[AF.allocationAmount] = { type: 'NUMBER', value: String(amount) };
            rows.push(row);
            pool -= amount;

        }

        if (pool > 0) {
            rows.push({
                value: {
                    [AF.invoiceNo]: { type: 'SINGLE_LINE_TEXT', value: '' },
                    [AF.invoiceRecordId]: { type: 'NUMBER', value: '' },
                    [AF.allocationAmount]: { type: 'NUMBER', value: String(pool) },
                    [AF.balanceBefore]: { type: 'NUMBER', value: '' },
                },
            });
        }

        return { ok: true, reason: '', rows, unpaid, remainder: pool > 0 ? pool : 0 };

    };

    const captureOldestDisplaySnapshot = async (record) => {

        const customerCode = oldestFieldText(record, F.customerCode);

        if (!customerCode) {
            oldestDisplaySnapshot = null;
            return null;
        }

        const excludeId = getRecordId(record);
        const invoices = await PaymentCreateV2.fetchBilledInvoicesForCustomer(customerCode);
        const payments = await PaymentCreateV2.fetchAllActivePaymentRecords();
        const customerPayments = payments
            .filter((paymentRecord) => oldestFieldText(paymentRecord, F.customerCode) === customerCode)
            .map((paymentRecord) => ({
                id: oldestFieldText(paymentRecord, '$id'),
                revision: oldestFieldText(paymentRecord, '$revision'),
                signature: JSON.stringify(paymentRecord?.[F.allocationTable]?.value ?? []),
            }))
            .sort((left, right) => left.id.localeCompare(right.id));
        const unpaid = [];

        for (const invoiceRecord of PaymentCreateV2.sortInvoicesOldestFirst(invoices)) {
            const invoiceNo = oldestFieldText(invoiceRecord, 'invoice_no');
            const fetched = invoiceNo ? await PaymentCreateV2.fetchInvoiceRecordByNo(invoiceNo) : null;
            const totals = PaymentCreateV2.aggregateInvoiceFromPayments(payments, invoiceNo, excludeId);

            unpaid.push({
                invoiceNo,
                status: oldestFieldText(fetched || invoiceRecord, 'invoice_status'),
                customerCode: oldestFieldText(fetched || invoiceRecord, 'customer_code') || customerCode,
                open: PaymentCreateV2.computeInvoiceOpenBalance(fetched || invoiceRecord, payments, excludeId),
                allocated: totals.cash + totals.fee + totals.discount,
            });
        }

        oldestDisplaySnapshot = {
            customerCode,
            excludeId,
            writeoff: PaymentCreateV2.computeWriteoffAmount(record),
            allocations: snapshotAllocationRows(record),
            payments: customerPayments,
            unpaid,
        };

        return oldestDisplaySnapshot;

    };

    const snapshotAllocationRows = (record) => (record?.[F.allocationTable]?.value ?? []).map((row) => ({
        invoiceNo: String(row?.value?.[AF.invoiceNo]?.value ?? '').trim(),
        amount: String(row?.value?.[AF.allocationAmount]?.value ?? '').trim(),
    }));

    const formatOldestUnpaid = (unpaid) => (unpaid || [])
        .map((item) => `${item.invoiceNo} ${item.open}`)
        .join('、');

    const verifyOldestDisplayState = async (record) => {

        if (!oldestDisplaySnapshot) {
            return '';
        }

        const customerCode = oldestFieldText(record, F.customerCode);
        const differences = [];

        if (customerCode !== oldestDisplaySnapshot.customerCode) {
            differences.push(`取引先が表示時の ${oldestDisplaySnapshot.customerCode} から ${customerCode || '空'} に変わっています。`);
        }

        const excludeId = getRecordId(record);
        const invoices = await PaymentCreateV2.fetchBilledInvoicesForCustomer(customerCode || oldestDisplaySnapshot.customerCode);
        const payments = await PaymentCreateV2.fetchAllActivePaymentRecords();
        const latestUnpaid = [];

        for (const invoiceRecord of PaymentCreateV2.sortInvoicesOldestFirst(invoices)) {
            const invoiceNo = oldestFieldText(invoiceRecord, 'invoice_no');
            const fetched = invoiceNo ? await PaymentCreateV2.fetchInvoiceRecordByNo(invoiceNo) : null;
            const source = fetched || invoiceRecord;
            const totals = PaymentCreateV2.aggregateInvoiceFromPayments(payments, invoiceNo, excludeId);

            latestUnpaid.push({
                invoiceNo,
                status: oldestFieldText(source, 'invoice_status'),
                customerCode: oldestFieldText(source, 'customer_code'),
                open: PaymentCreateV2.computeInvoiceOpenBalance(source, payments, excludeId),
                allocated: totals.cash + totals.fee + totals.discount,
            });
        }
        const latestByNo = {};

        latestUnpaid.forEach((item) => {
            latestByNo[item.invoiceNo] = item;
        });

        oldestDisplaySnapshot.unpaid.forEach((item) => {
            const latest = latestByNo[item.invoiceNo];

            if (!latest) {
                differences.push(`請求 ${item.invoiceNo} が表示時の一覧から外れています。`);
                return;
            }

            if (latest.status !== item.status) {
                differences.push(`請求 ${item.invoiceNo} の状態が ${item.status} から ${latest.status} に変わっています。`);
            }

            if (Number(latest.open) !== Number(item.open)) {
                differences.push(`請求 ${item.invoiceNo} の未収が表示時の ${item.open} から ${latest.open} に変わっています。`);
            }

            if (latest.customerCode && item.customerCode && latest.customerCode !== item.customerCode) {
                differences.push(`請求 ${item.invoiceNo} の取引先が ${item.customerCode} から ${latest.customerCode} に変わっています。`);
            }

            if (latest.customerCode && customerCode && latest.customerCode !== customerCode) {
                differences.push(`請求 ${item.invoiceNo} は取引先 ${customerCode} の請求ではありません。`);
            }

            if (Number(latest.allocated) !== Number(item.allocated)) {
                differences.push(`請求 ${item.invoiceNo} の充当済額が表示時の ${item.allocated} から ${latest.allocated} に変わっています。`);
            }
        });

        latestUnpaid.forEach((item) => {
            if (!oldestDisplaySnapshot.unpaid.some((shown) => shown.invoiceNo === item.invoiceNo)) {
                differences.push(`請求 ${item.invoiceNo} が表示後に増えています。`);
            }
        });

        const latestPayments = payments
            .filter((paymentRecord) => oldestFieldText(paymentRecord, F.customerCode) === (customerCode || oldestDisplaySnapshot.customerCode))
            .map((paymentRecord) => `${oldestFieldText(paymentRecord, '$id')}:${oldestFieldText(paymentRecord, '$revision')}:${JSON.stringify(paymentRecord?.[F.allocationTable]?.value ?? [])}`)
            .sort();
        const shownPayments = oldestDisplaySnapshot.payments
            .map((item) => `${item.id}:${item.revision}:${item.signature}`)
            .sort();

        if (latestPayments.join('|') !== shownPayments.join('|')) {
            differences.push('表示後に、この取引先の入金が追加または更新されています。');
        }

        const writeoff = PaymentCreateV2.computeWriteoffAmount(record);

        if (Number(writeoff) !== Number(oldestDisplaySnapshot.writeoff)) {
            differences.push(`消込額が表示時の ${oldestDisplaySnapshot.writeoff} から ${writeoff} に変わっています。`);
        }

        const allocationTotal = PaymentCreateV2.sumAllocationAmount(record);

        if (Math.abs(writeoff - allocationTotal) > 0.0001) {
            differences.push(`消込額 ${writeoff} と充当額合計 ${allocationTotal} が一致しません。`);
        }

        const currentAllocations = snapshotAllocationRows(record);
        const shownAllocations = oldestDisplaySnapshot.allocations || [];

        if (JSON.stringify(currentAllocations) !== JSON.stringify(shownAllocations)) {
            differences.push(`充当額が表示時から変わっています。表示時: ${JSON.stringify(shownAllocations)} 保存直前: ${JSON.stringify(currentAllocations)}`);
        }

        (record[F.allocationTable]?.value ?? []).forEach((row) => {
            const invoiceNo = String(row?.value?.[AF.invoiceNo]?.value ?? '').trim();
            const amount = Number(row?.value?.[AF.allocationAmount]?.value ?? 0);
            const latest = latestByNo[invoiceNo];

            if (invoiceNo && latest && amount > Number(latest.open) + 0.0001) {
                differences.push(`請求 ${invoiceNo} への充当額 ${amount} が、最新の未収 ${latest.open} を超えています。`);
            }
        });

        if (differences.length === 0) {
            return '';
        }

        return [
            '保存を止めました。表示した時点から状態が変わっています。',
            differences.join('\n'),
            `最新の未収: ${formatOldestUnpaid(latestUnpaid) || 'なし'}`,
            'kintone にはアプリをまたぐ完全なロックがないため、同時保存の競合は残ります。',
        ].join('\n');

    };

    const checkSavedInvoiceAllocations = async (saved) => {

        const paymentNo = oldestFieldText(saved, F.paymentNo);
        const invoiceNos = PaymentCreateV2.collectInvoiceNosFromRecord(saved);
        const payments = await PaymentCreateV2.fetchAllActivePaymentRecords();
        const messages = [];

        for (let index = 0; index < invoiceNos.length; index += 1) {

            const invoiceNo = invoiceNos[index];
            const invoiceRecord = await PaymentCreateV2.fetchInvoiceRecordByNo(invoiceNo);

            if (!invoiceRecord) {
                messages.push(`入金 ${paymentNo} の請求 ${invoiceNo} を再取得できませんでした。`);
                continue;
            }

            const target = PaymentCreateV2.getBillingTarget(invoiceRecord);
            const totals = PaymentCreateV2.aggregateInvoiceFromPayments(payments, invoiceNo);
            const settled = totals.cash + totals.fee + totals.discount;
            const excess = settled - target;

            if (excess > 0.0001) {
                messages.push(`入金 ${paymentNo}、請求 ${invoiceNo}、超過 ${excess}`);
            }

        }

        return messages;

    };

    const onOldestAllocationClick = async () => {

        try {

            const record = kintone.app.record.get().record;

            if (!oldestRequiredFieldsReady(record)) {
                window.alert('取引先、入金日、入金額、手数料、値引き、入金方法を入力してから実行してください。');
                return;
            }

            const customerCode = oldestFieldText(record, F.customerCode);
            const existingRows = record[F.allocationTable]?.value ?? [];
            const hasExisting = existingRows.some((row) => (
                String(row?.value?.[AF.invoiceNo]?.value ?? '').trim() !== ''
                || String(row?.value?.[AF.allocationAmount]?.value ?? '').trim() !== ''
            ));

            if (hasExisting && !window.confirm('今の充当明細を、古い未収からの充当案で置き換えますか？')) {
                return;
            }

            const excludeId = getRecordId(record);
            const invoices = await PaymentCreateV2.fetchBilledInvoicesForCustomer(customerCode);
            const payments = await PaymentCreateV2.fetchAllActivePaymentRecords();
            const writeoff = PaymentCreateV2.computeWriteoffAmount(record);
            const plan = buildOldestAllocationPlan(invoices, payments, customerCode, excludeId, writeoff);

            if (!plan.ok) {
                window.alert(plan.reason);
                return;
            }

            if (!plan.rows.some((row) => String(row?.value?.[AF.invoiceNo]?.value ?? '').trim() !== '')) {
                window.alert('充当できる未収の請求はありません。');
                return;
            }

            record[F.allocationTable].value = plan.rows;
            PaymentCreateV2.splitWriteoffToRows(record);
            await refreshCalculations(record, excludeId);
            applyRecordToScreen(record, { includeAllocationTable: true });
            await captureOldestDisplaySnapshot(kintone.app.record.get().record);

        } catch (error) {

            console.error('[payment_desktop] oldest allocation', error);
            window.alert(`古い未収からの充当に失敗しました。\n${error.message ?? error}`);

        }

    };

    const allocatedInvoiceRows = (record) => (record?.[F.allocationTable]?.value ?? []).filter((row) => {
        const invoiceNo = String(row?.value?.[AF.invoiceNo]?.value ?? '').trim();
        const amount = Number(row?.value?.[AF.allocationAmount]?.value ?? 0);
        return invoiceNo !== '' && amount > 0;
    });

    const verifyInvoiceHistoryBeforeSave = async (record) => {

        const customerCode = oldestFieldText(record, F.customerCode);

        if (!customerCode) {
            return '';
        }

        if (historyAwaitingCustomerReload || (historyFetchCustomer && historyFetchCustomer !== customerCode)) {
            return '保存を止めました。取引先を変えたあと、請求履歴の読み込みが終わっていません。';
        }

        if (historyFetchState === 'loading' || historyFetchCustomer !== customerCode) {
            return '保存を止めました。請求履歴を読み込み中です。';
        }

        if (historyFetchState === 'error') {
            return '保存を止めました。請求履歴を取得できませんでした。権限と通信を確認してください。';
        }

        if (historyFetchState !== 'ready') {
            return '保存を止めました。請求履歴を読み込み中です。';
        }

        const allocatedRows = allocatedInvoiceRows(record);

        if (allocatedRows.length === 0) {
            return '';
        }

        let paymentRecords;

        try {
            paymentRecords = await PaymentCreateV2.fetchAllActivePaymentRecords();
        } catch (error) {
            return `保存を止めました。充当可能額を確認できません。\n${error.message ?? error}`;
        }

        if (!Array.isArray(paymentRecords)) {
            return '保存を止めました。充当可能額を確認できません。';
        }

        for (let index = 0; index < allocatedRows.length; index += 1) {

            const invoiceNo = String(allocatedRows[index]?.value?.[AF.invoiceNo]?.value ?? '').trim();
            let invoiceRecord;

            try {
                invoiceRecord = await PaymentCreateV2.fetchInvoiceRecordByNo(invoiceNo);
            } catch (error) {
                return `保存を止めました。充当した請求 ${invoiceNo} の状態を確認できません。\n${error.message ?? error}`;
            }

            if (!invoiceRecord) {
                return `保存を止めました。充当した請求 ${invoiceNo} の状態を確認できません。`;
            }

            const status = oldestFieldText(invoiceRecord, 'invoice_status');

            if (!status) {
                return `保存を止めました。充当した請求 ${invoiceNo} の状態を確認できません。`;
            }

            const amountBlank = invoiceRecord?.invoice_amount?.value == null || String(invoiceRecord.invoice_amount.value).trim() === '';
            const totalBlank = invoiceRecord?.total?.value == null || String(invoiceRecord.total.value).trim() === '';

            if (amountBlank && totalBlank) {
                return `保存を止めました。請求 ${invoiceNo} の充当可能額を確認できません。`;
            }

            let open;

            try {
                open = PaymentCreateV2.computeInvoiceOpenBalance(invoiceRecord, paymentRecords, getRecordId(record));
            } catch (error) {
                return `保存を止めました。請求 ${invoiceNo} の充当可能額を確認できません。\n${error.message ?? error}`;
            }

            if (!Number.isFinite(Number(open))) {
                return `保存を止めました。請求 ${invoiceNo} の充当可能額を確認できません。`;
            }

        }

        return '';

    };

    const prepareSubmit = async (event) => {

        await recordWork;

        const record = event.record;
        const excludeId = getRecordId(record);
        const historyMessage = await verifyInvoiceHistoryBeforeSave(record);

        if (historyMessage) {
            event.error = historyMessage;
            return event;
        }

        if (oldestFieldText(record, F.customerCode)) {
            const staleMessage = await verifyOldestDisplayState(record);

            if (staleMessage) {
                event.error = staleMessage;
                return event;
            }
        }

        if (getRecordId(record) && frozenEditRows) {
            await PaymentCreateV2.refreshChangedAllocationRows(record, excludeId, frozenEditRows);
        } else {
            await PaymentCreateV2.refreshRowSnapshots(record, excludeId);
        }
        PaymentCreateV2.autoFillAllocationIfEmpty(record);
        PaymentCreateV2.splitWriteoffToRows(record);
        PaymentCreateV2.removeZeroAllocationRows(record);

        if (isFrozenEditRecord(record)) {

            const allocationUnchanged = PaymentCreateV2.allocationSignatureUnchanged(record, frozenEditDisplay);

            PaymentCreateV2.restoreFrozenDisplayBalances(record, frozenEditDisplay, {
                restoreBalanceAfter: allocationUnchanged,
            });
            PaymentCreateV2.applyHeaderCalculations(record, {
                preserveBalanceAfter: allocationUnchanged,
            });

            if (allocationUnchanged) {
                PaymentCreateV2.restoreFrozenDisplayBalances(record, frozenEditDisplay, {
                    restoreBalanceAfter: true,
                });
            }

        } else if (!getRecordId(record) || (frozenEditDisplay && !isFrozenEditRecord(record))) {
            await PaymentCreateV2.refreshCustomerDisplayAmounts(record, excludeId);
            PaymentCreateV2.applyHeaderCalculations(record);
        } else {
            PaymentCreateV2.applyHeaderCalculations(record);
        }

        const errors = PaymentCreateV2.validateRecord(record);
        const targetErrors = await PaymentCreateV2.validateAllocationTargets(record);
        const allErrors = errors.concat(targetErrors);

        if (allErrors.length > 0) {
            event.error = allErrors.join('\n');
            return event;
        }

        const unallocated = (record[F.allocationTable]?.value ?? []).reduce((sum, row) => {
            const invoiceNo = String(row?.value?.invoice_no?.value ?? '').trim();
            const amount = Number(row?.value?.allocation_amount?.value ?? 0);

            if (!invoiceNo && amount > 0) {
                return sum + amount;
            }

            return sum;
        }, 0);

        if (unallocated > 0 && !window.confirm(`未充当の入金が ${unallocated} 円あります。このまま保存しますか？`)) {
            event.error = '保存をキャンセルしました。';
            return event;
        }

        const duplicateMessage = await PaymentCreateV2.findDuplicateWarning(record, excludeId);

        if (duplicateMessage && !window.confirm(duplicateMessage)) {
            event.error = '保存をキャンセルしました。';
            return event;
        }

        if (!String(record[F.paymentNo]?.value ?? '').trim()) {
            record[F.paymentNo].value = await PaymentCreateV2.generatePaymentNo(record[F.paymentDate]?.value);
        }

        if (!String(record[F.paymentRecordStatus]?.value ?? '').trim()) {
            record[F.paymentRecordStatus].value = '有効';
        }

        return event;

    };

    const onSubmitSuccess = async (event) => {

        try {

            const saved = await fetchPaymentRecord(event.recordId);
            const extra = event.type === 'app.record.edit.submit.success' ? invoiceNosBeforeEdit : [];

            await PaymentCreateV2.syncInvoicesForPaymentRecord(saved, extra);

            const allocationWarnings = await checkSavedInvoiceAllocations(saved);

            if (allocationWarnings.length > 0) {
                window.alert([
                    '保存後の再取得で、二重充当または過充当が見つかりました。レコードは自動で直しません。',
                    allocationWarnings.join('\n'),
                ].join('\n'));
            }

            if (isScheduleAutoSave()) {

                notifyScheduleOpener({
                    type: 'ayanas-payment-saved',
                    paymentNo: String(saved[F.paymentNo]?.value ?? '').trim(),
                    recordId: event.recordId,
                });

                window.setTimeout(() => {
                    window.close();
                }, 200);

            }

        } catch (error) {

            console.error('[payment_desktop] sync failed', error);

            const message = `入金は保存されましたが、請求書の更新に失敗しました。\n${error.message ?? error}`;

            if (isScheduleAutoSave()) {
                notifyScheduleOpener({ type: 'ayanas-payment-failed', message });
            } else {
                window.alert(message);
            }

        }

        return event;

    };

    const onCreateSubmitFailed = (event) => {

        if (!isScheduleAutoSave() || !event.error) {
            return event;
        }

        notifyScheduleOpener({
            type: 'ayanas-payment-failed',
            message: String(event.error),
        });

        return event;

    };

    const onDeleteSubmit = (event) => {

        invoiceNosBeforeDelete = PaymentCreateV2.collectInvoiceNosFromRecord(event.record);
        return event;

    };

    const onDeleteSuccess = async (event) => {

        try {

            const paymentRecords = await PaymentCreateV2.fetchAllActivePaymentRecords();

            for (const invoiceNo of invoiceNosBeforeDelete) {
                await PaymentCreateV2.syncInvoiceByNo(invoiceNo, paymentRecords);
            }

        } catch (error) {

            console.error('[payment_desktop] delete sync failed', error);
            window.alert(`入金は削除されましたが、請求書の再集計に失敗しました。\n${error.message ?? error}`);

        }

        invoiceNosBeforeDelete = [];
        return event;

    };

    const onDetailShow = (event) => {

        historySelectionEnabled = false;
        historySelectionState = null;
        oldestDisplaySnapshot = null;

        window.setTimeout(() => {
            void renderCurrentUnpaidPanel(event.record).catch((error) => {
                console.error('[payment_desktop] current unpaid', error);
            });
            void renderHistoryPanel(event.record?.[F.customerCode]?.value).catch((error) => {
                console.error('[payment_desktop] history', error);
            });
        }, 0);

        return event;

    };

    kintone.events.on([
        'app.record.create.show',
        'app.record.edit.show',
    ], onShow);

    kintone.events.on('app.record.detail.show', onDetailShow);

    kintone.events.on([
        `app.record.create.change.${F.customerCode}`,
        `app.record.edit.change.${F.customerCode}`,
        `app.record.create.change.${F.customerName}`,
        `app.record.edit.change.${F.customerName}`,
        `app.record.create.change.${F.paymentAmount}`,
        `app.record.edit.change.${F.paymentAmount}`,
        `app.record.create.change.${F.fee}`,
        `app.record.edit.change.${F.fee}`,
        `app.record.create.change.${F.discountAmount}`,
        `app.record.edit.change.${F.discountAmount}`,
        `app.record.create.change.${F.allocationTable}`,
        `app.record.edit.change.${F.allocationTable}`,
    ], onCustomerOrAmountChange);

    kintone.events.on([
        'app.record.create.submit',
        'app.record.edit.submit',
    ], prepareSubmit);

    kintone.events.on('app.record.create.submit', onCreateSubmitFailed);

    kintone.events.on([
        'app.record.create.submit.success',
        'app.record.edit.submit.success',
    ], onSubmitSuccess);

    kintone.events.on('app.record.delete.submit', onDeleteSubmit);
    kintone.events.on('app.record.delete.submit.success', onDeleteSuccess);

    console.info(`[payment_desktop] loaded ${PAYMENT_DESKTOP_VERSION}`);

}());
