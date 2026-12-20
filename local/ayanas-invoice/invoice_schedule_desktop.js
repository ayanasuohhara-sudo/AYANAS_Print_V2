(() => {
    'use strict';

    /**
     * 請求予定一覧 — App35 一覧 UI
     */

    const SCHEDULE_BUTTON_ID = 'ayanas-invoice-schedule-list-button';
    const OVERLAY_ID = 'ayanas-invoice-schedule-overlay';
    const DIALOG_ID = 'ayanas-invoice-schedule-dialog';
    const DETAIL_OVERLAY_ID = 'ayanas-invoice-schedule-detail-overlay';
    const PAYMENT_OVERLAY_ID = 'ayanas-invoice-schedule-payment-overlay';

    const CREATE_ACTIONS_ID = 'ayanas-invoice-create-actions';
    const { INVOICE_FIELDS } = InvoiceConfig;

    let cachedResult = null;

    const isInvoiceApp = () => (
        typeof InvoiceCreate !== 'undefined'
        && kintone.app.getId() === InvoiceCreate.getInvoiceAppId()
    );

    const { getFieldValue } = InvoiceUtils;

    const escapeHtml = (value) => String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const formatYen = (amount) => Math.round(Number(amount) || 0).toLocaleString('ja-JP');

    const removeElement = (id) => {
        document.getElementById(id)?.remove();
    };

    const loadLiveClosingDayOptions = async () => {

        if (typeof InvoiceCreate.fetchLiveInvoiceClosingOptions !== 'function') {
            throw new Error('請求書の締日の選択肢を取得できません。');
        }

        const options = await InvoiceCreate.fetchLiveInvoiceClosingOptions();

        if (!Array.isArray(options) || options.length === 0) {
            throw new Error('請求書の締日の選択肢を取得できません。');
        }

        return options;

    };

    const buildClosingSelectHtml = (closingOptions) => {

        const options = (Array.isArray(closingOptions) ? closingOptions : [])
            .map((label) => `<option value="${escapeHtml(label)}">${escapeHtml(label)}</option>`)
            .join('');

        return `
            <div class="ayanas-schedule-field">
                <label for="ayanas-schedule-closing-date">締日</label>
                <select id="ayanas-schedule-closing-date">${options}</select>
            </div>`;

    };

    const buildPeriodInputsHtml = () => `
            <div class="ayanas-schedule-field">
                <label>請求対象期間</label>
                <div class="ayanas-billing-period-inputs">
                    <input type="date" id="ayanas-schedule-billing-from" aria-label="開始日">
                    <span class="ayanas-billing-period-separator">～</span>
                    <input type="date" id="ayanas-schedule-billing-to" aria-label="終了日">
                </div>
            </div>`;

    const readDialogInput = (dialog) => {

        const closingDate = String(dialog.querySelector('#ayanas-schedule-closing-date')?.value ?? '').trim();
        const billingFrom = String(dialog.querySelector('#ayanas-schedule-billing-from')?.value ?? '').trim();
        const billingTo = String(dialog.querySelector('#ayanas-schedule-billing-to')?.value ?? '').trim();

        return { closingDate, billingFrom, billingTo };

    };

    const validatePeriod = ({ billingFrom, billingTo, closingDate }) => {

        if (!closingDate) {
            alert('締日を選択してください。');
            return false;
        }

        if (!billingFrom) {
            alert('請求対象期間（開始日）を入力してください。');
            return false;
        }

        if (!billingTo) {
            alert('請求対象期間（終了日）を入力してください。');
            return false;
        }

        if (billingFrom > billingTo) {
            alert('請求対象期間が不正です。');
            return false;
        }

        return true;

    };

    const renderSummaryHtml = (totals) => `
        <div class="ayanas-schedule-summary">
            <p class="ayanas-schedule-summary-item"><strong>現在残高合計</strong> ${formatYen(totals.currentBalance)} 円</p>
            <p class="ayanas-schedule-summary-item"><strong>今回請求額合計</strong> ${formatYen(totals.currentInvoiceAmount)} 円</p>
            <p class="ayanas-schedule-summary-item"><strong>今回請求予定額合計</strong> ${formatYen(totals.scheduledAmount)} 円</p>
        </div>`;

    const renderDataRowCells = (row) => `
                <td>${escapeHtml(row.customerCode)}</td>
                <td>${escapeHtml(row.customerName)}</td>
                <td class="num">${formatYen(row.lastInvoiceAmount)}</td>
                <td class="num">${formatYen(row.settlementOnLastInvoice)}</td>
                <td class="num">${formatYen(row.currentBalance)}</td>
                <td class="num">${formatYen(row.currentInvoiceAmount)}</td>
                <td class="num">${formatYen(row.scheduledAmount)}</td>`;

    const renderTableBody = (rows) => {

        if (rows.length === 0) {
            return '<tr><td colspan="10" class="ayanas-schedule-empty">該当する取引先がありません。</td></tr>';
        }

        return rows.map((row, index) => `
            <tr data-row-index="${index}">
                ${renderDataRowCells(row)}
                <td><button type="button" class="ayanas-schedule-payment-button" data-row-index="${index}">入金登録</button></td>
                <td><button type="button" class="ayanas-schedule-detail-button" data-row-index="${index}">明細確認</button></td>
                <td><button type="button" class="ayanas-schedule-create-button" data-row-index="${index}">請求書作成</button></td>
            </tr>`).join('');

    };

    const renderPrintTableBody = (rows) => {

        if (rows.length === 0) {
            return '<tr><td colspan="7" class="empty">該当する取引先がありません。</td></tr>';
        }

        return rows.map((row) => `<tr>${renderDataRowCells(row)}</tr>`).join('');

    };

    const getPrintedAtLabel = () => {

        if (typeof InvoiceCreate.formatToday === 'function') {
            return InvoiceCreate.formatToday();
        }

        return new Date().toISOString().slice(0, 10);

    };

    const buildPrintDocumentHtml = (result) => {

        const { context, totals, rows } = result;
        const printedAt = getPrintedAtLabel();

        return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>請求予定一覧</title>
<style>
@page { size: A4 landscape; margin: 12mm; }
body { font-family: "Yu Gothic", "Meiryo", sans-serif; font-size: 10pt; color: #000; margin: 0; }
h1 { font-size: 16pt; margin: 0 0 8px; }
.meta { margin: 0 0 12px; line-height: 1.6; font-size: 10pt; }
.summary { margin: 0 0 12px; padding: 8px 10px; border: 1px solid #333; }
.summary p { margin: 4px 0; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
th, td { border: 1px solid #333; padding: 4px 6px; vertical-align: middle; word-break: break-word; }
th { background: #eee; font-weight: 700; text-align: center; font-size: 9pt; }
td.num { text-align: right; white-space: nowrap; }
.footer { margin-top: 10px; font-size: 8pt; color: #444; }
.empty { text-align: center; color: #666; }
</style>
</head>
<body>
<h1>請求予定一覧</h1>
<p class="meta">
締日: ${escapeHtml(context.closingDate)}<br>
請求対象期間: ${escapeHtml(context.billingFrom)} ～ ${escapeHtml(context.billingTo)}<br>
印刷日: ${escapeHtml(printedAt)}　件数: ${rows.length.toLocaleString('ja-JP')}
</p>
<div class="summary">
<p><strong>現在残高合計</strong> ${formatYen(totals.currentBalance)} 円</p>
<p><strong>今回請求額合計</strong> ${formatYen(totals.currentInvoiceAmount)} 円</p>
<p><strong>今回請求予定額合計</strong> ${formatYen(totals.scheduledAmount)} 円</p>
</div>
<table>
<thead>
<tr>
<th>取引先コード</th>
<th>取引先名</th>
<th>前回請求額</th>
<th>入金・消込額</th>
<th>現在残高</th>
<th>今回請求額</th>
<th>今回請求予定額</th>
</tr>
</thead>
<tbody>${renderPrintTableBody(rows)}</tbody>
</table>
<p class="footer">※試算値です。請求書作成時に App19/35 を再取得して確定します。</p>
</body>
</html>`;

    };

    const printScheduleList = () => {

        if (!cachedResult || !Array.isArray(cachedResult.rows) || cachedResult.rows.length === 0) {
            alert('印刷するデータがありません。「再表示」で一覧を取得してください。');
            return;
        }

        const printWindow = window.open('', '_blank');

        if (!printWindow) {
            alert('印刷ウィンドウを開けませんでした。ポップアップのブロックを解除してください。');
            return;
        }

        printWindow.document.open();
        printWindow.document.write(buildPrintDocumentHtml(cachedResult));
        printWindow.document.close();

        const runPrint = () => {

            printWindow.focus();
            printWindow.print();

        };

        if (printWindow.document.readyState === 'complete') {
            window.setTimeout(runPrint, 200);
        } else {
            printWindow.onload = () => window.setTimeout(runPrint, 200);
        }

    };

    const updatePrintButtonState = (dialog) => {

        const printButton = dialog?.querySelector('.ayanas-schedule-print-button');

        if (!printButton) {
            return;
        }

        const canPrint = Boolean(cachedResult?.rows?.length);

        printButton.disabled = !canPrint;

    };

    const renderTableHtml = (result) => `
        ${renderSummaryHtml(result.totals)}
        <div class="ayanas-schedule-table-wrap">
            <table class="ayanas-schedule-table">
                <thead>
                    <tr>
                        <th>取引先コード</th>
                        <th>取引先名</th>
                        <th>前回請求額</th>
                        <th>入金・消込額</th>
                        <th>現在残高</th>
                        <th>今回請求額</th>
                        <th>今回請求予定額</th>
                        <th>入金登録</th>
                        <th>明細確認</th>
                        <th>請求書作成</th>
                    </tr>
                </thead>
                <tbody>${renderTableBody(result.rows)}</tbody>
            </table>
        </div>`;

    const getDefaultPaymentDate = () => {

        if (typeof InvoiceUtils !== 'undefined' && typeof InvoiceUtils.formatToday === 'function') {
            return InvoiceUtils.formatToday();
        }

        return new Date().toISOString().slice(0, 10);

    };

    const openPaymentDialog = async (row, context, scheduleDialog) => {

        if (typeof InvoiceSchedulePayment === 'undefined' || !InvoiceSchedulePayment.isAvailable()) {

            const openApp21 = window.confirm(
                '一覧からの入金登録には App 35 に payment_create.js（V2）の読み込みが必要です。\n\n'
                + 'App 21 の入金画面を開きますか？'
            );

            if (openApp21) {
                const url = InvoiceSchedulePayment?.buildPaymentAppEditUrl?.({
                    customerCode: row.customerCode,
                    invoiceNo: row.lastInvoiceNo,
                }) ?? `/k/21/edit?customer_code=${encodeURIComponent(row.customerCode)}`;

                window.open(url, '_blank');
            }

            return;

        }

        removeElement(PAYMENT_OVERLAY_ID);

        const overlay = document.createElement('div');
        overlay.id = PAYMENT_OVERLAY_ID;
        overlay.className = 'ayanas-monthly-billing-overlay';

        let methodOptions = [];

        try {
            methodOptions = await InvoiceSchedulePayment.fetchPaymentMethodOptions();
        } catch (error) {
            console.error('[AYANAS Invoice Schedule Payment]', error);
            methodOptions = ['振込', '現金', 'その他'];
        }

        const methodSelectHtml = [
            '<option value="">— 選択 —</option>',
            ...methodOptions.map((label) => (
                `<option value="${escapeHtml(label)}">${escapeHtml(label)}</option>`
            )),
        ].join('');

        const defaultAmount = Math.max(Math.round(Number(row.currentBalance) || 0), 0);
        const paymentDateDefault = getDefaultPaymentDate();

        overlay.innerHTML = `
            <div class="ayanas-monthly-billing-dialog ayanas-schedule-payment-dialog">
                <h3 class="ayanas-monthly-billing-dialog-title">入金登録 — ${escapeHtml(row.customerCode)} ${escapeHtml(row.customerName)}</h3>
                <p class="ayanas-monthly-billing-dialog-note">
                    現在残高（試算）: ${formatYen(row.currentBalance)} 円
                    ${row.lastInvoiceNo ? `　直近請求: ${escapeHtml(row.lastInvoiceNo)}` : ''}
                </p>
                <p class="ayanas-schedule-payment-hint">
                    未回収の請求書へ、入金 App 21 と同様に古い順で充当します（入金額＋手数料＋値引き＝今回消込額）。
                </p>
                <div class="ayanas-schedule-payment-form">
                    <div class="ayanas-schedule-field">
                        <label for="ayanas-schedule-payment-date">入金日</label>
                        <input type="date" id="ayanas-schedule-payment-date" value="${escapeHtml(paymentDateDefault)}">
                    </div>
                    <div class="ayanas-schedule-field">
                        <label for="ayanas-schedule-payment-method">入金方法</label>
                        <select id="ayanas-schedule-payment-method">${methodSelectHtml}</select>
                    </div>
                    <div class="ayanas-schedule-field">
                        <label for="ayanas-schedule-payment-amount">今回入金額</label>
                        <input type="number" id="ayanas-schedule-payment-amount" min="0" step="1" value="${defaultAmount}">
                    </div>
                    <div class="ayanas-schedule-field">
                        <label for="ayanas-schedule-payment-fee">手数料</label>
                        <input type="number" id="ayanas-schedule-payment-fee" min="0" step="1" value="0">
                    </div>
                    <div class="ayanas-schedule-field">
                        <label for="ayanas-schedule-payment-discount">値引き</label>
                        <input type="number" id="ayanas-schedule-payment-discount" min="0" step="1" value="0">
                    </div>
                </div>
                <div class="ayanas-monthly-billing-dialog-actions">
                    <button type="button" class="ayanas-monthly-billing-dialog-cancel">キャンセル</button>
                    <button type="button" class="ayanas-schedule-payment-submit ayanas-monthly-billing-dialog-run">登録</button>
                </div>
            </div>`;

        document.body.appendChild(overlay);

        const close = () => overlay.remove();

        overlay.querySelector('.ayanas-monthly-billing-dialog-cancel')
            .addEventListener('click', close);

        overlay.addEventListener('click', (event) => {
            if (event.target === overlay) {
                close();
            }
        });

        const submitButton = overlay.querySelector('.ayanas-schedule-payment-submit');

        submitButton.addEventListener('click', async () => {

            const paymentDate = String(overlay.querySelector('#ayanas-schedule-payment-date')?.value ?? '').trim();
            const paymentMethod = String(overlay.querySelector('#ayanas-schedule-payment-method')?.value ?? '').trim();
            const paymentAmount = overlay.querySelector('#ayanas-schedule-payment-amount')?.value ?? '';
            const fee = overlay.querySelector('#ayanas-schedule-payment-fee')?.value ?? '';
            const discountAmount = overlay.querySelector('#ayanas-schedule-payment-discount')?.value ?? '';

            submitButton.disabled = true;
            submitButton.textContent = '入金画面で保存中…';

            try {

                const result = await InvoiceSchedulePayment.registerPayment({
                    customerCode: row.customerCode,
                    customerName: row.customerName,
                    paymentDate,
                    paymentMethod,
                    paymentAmount,
                    fee,
                    discountAmount,
                });

                if (result?.cancelled) {
                    return;
                }

                alert(`入金を登録しました（${result.paymentNo}）。`);
                close();

                if (scheduleDialog) {
                    await loadSchedule(scheduleDialog);
                }

            } catch (error) {

                console.error('[AYANAS Invoice Schedule Payment]', error);

                const message = error?.message || '入金登録に失敗しました。';
                const openFallback = window.confirm(
                    `${message}\n\nApp 21 の入金画面を開いて、同じ内容を引き継ぎますか？`
                );

                if (openFallback) {

                    const url = InvoiceSchedulePayment.buildPaymentAppEditUrl({
                        customerCode: row.customerCode,
                        invoiceNo: row.lastInvoiceNo,
                        paymentDate,
                        paymentMethod,
                        paymentAmount,
                        fee,
                        discountAmount,
                    });

                    window.open(url, '_blank');

                }

            } finally {

                submitButton.disabled = false;
                submitButton.textContent = '登録';

            }

        });

    };

    const openDetailDialog = (row, context) => {

        removeElement(DETAIL_OVERLAY_ID);

        const overlay = document.createElement('div');
        overlay.id = DETAIL_OVERLAY_ID;
        overlay.className = 'ayanas-monthly-billing-overlay';

        const details = Array.isArray(row.details) ? row.details : [];
        const detailRows = details.length === 0
            ? '<tr><td colspan="6" class="ayanas-schedule-empty">今回請求対象の未請求納品がありません。</td></tr>'
            : details.map((detail) => `
                <tr>
                    <td>${escapeHtml(detail.delivery_date)}</td>
                    <td>${escapeHtml(detail.delivery_no)}</td>
                    <td>${escapeHtml(detail.client_name)}</td>
                    <td>${escapeHtml(detail.kimono_type)}</td>
                    <td>${escapeHtml(detail.item_name)}</td>
                    <td class="num">${formatYen(detail.amount)}</td>
                </tr>`).join('');

        overlay.innerHTML = `
            <div class="ayanas-monthly-billing-dialog ayanas-schedule-detail-dialog">
                <h3 class="ayanas-monthly-billing-dialog-title">明細確認 — ${escapeHtml(row.customerCode)} ${escapeHtml(row.customerName)}</h3>
                <p class="ayanas-monthly-billing-dialog-note">期間: ${escapeHtml(context.billingFrom)} ～ ${escapeHtml(context.billingTo)}　今回請求額(試算): ${formatYen(row.currentInvoiceAmount)} 円</p>
                <div class="ayanas-schedule-table-wrap">
                    <table class="ayanas-schedule-table">
                        <thead>
                            <tr>
                                <th>納品日</th>
                                <th>納品番号</th>
                                <th>お客様名</th>
                                <th>着物種類</th>
                                <th>加工内容</th>
                                <th>金額</th>
                            </tr>
                        </thead>
                        <tbody>${detailRows}</tbody>
                    </table>
                </div>
                <div class="ayanas-monthly-billing-dialog-actions">
                    <button type="button" class="ayanas-monthly-billing-dialog-cancel">閉じる</button>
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

    };

    const confirmCreateInvoices = async (input) => {

        const preview = await BulkInvoiceCreate.previewRun({
            closingDate: input.closingDate,
            billingFrom: input.billingFrom,
            billingTo: input.billingTo,
            customerCode: input.customerCode,
        });

        return InvoiceConfirmDialog.openCreateConfirm(preview);

    };

    const handleCreateInvoice = async (row, context) => {

        const { customerCode } = row;
        const { closingDate, billingFrom, billingTo } = context;

        try {

            await InvoiceScheduleService.revalidateDeliveriesForCustomer({
                customerCode,
                billingFrom,
                billingTo,
            });

        } catch (error) {

            alert(error?.message || '未請求納品の再取得に失敗しました。');
            return;

        }

        const conflicts = await InvoiceScheduleService.findConflictingInvoices({
            customerCode,
            billingFrom,
            billingTo,
        });

        if (conflicts.length > 0) {

            const lines = conflicts.map((record) => {
                const no = String(getFieldValue(record, INVOICE_FIELDS.invoiceNo)).trim();
                const status = String(getFieldValue(record, INVOICE_FIELDS.invoiceStatus)).trim();
                return `・${no || '(番号なし)'}（${status}）`;
            }).join('\n');

            const proceed = window.confirm(
                '同一取引先・同一請求期間に重なる請求書があります。\n'
                + `${lines}\n\nこのまま請求書を作成しますか？`
            );

            if (!proceed) {
                return;
            }

        }

        try {

            const confirmed = await confirmCreateInvoices({
                closingDate,
                billingFrom,
                billingTo,
                customerCode,
            });

            if (!confirmed) {
                return;
            }

        } catch (error) {

            alert(error?.message || '請求内容の確認に失敗しました。');
            return;

        }

        try {

            if (typeof InvoicePermission !== 'undefined') {
                await InvoicePermission.assertAddRecord();
            }

            await BulkInvoiceCreate.runIndividual({
                closingDate,
                billingFrom,
                billingTo,
                customerCode,
            });

            alert('請求書を作成しました。');
            location.reload();

        } catch (error) {

            console.error('[AYANAS Invoice Schedule Create]', error);
            alert(error?.message || '請求書作成に失敗しました。');

        }

    };

    const bindTableActions = (dialog, result) => {

        dialog.querySelectorAll('.ayanas-schedule-payment-button').forEach((button) => {

            button.addEventListener('click', async () => {

                const index = Number(button.getAttribute('data-row-index'));
                const row = result.rows[index];

                if (row) {
                    await openPaymentDialog(row, result.context, dialog);
                }

            });

        });

        dialog.querySelectorAll('.ayanas-schedule-detail-button').forEach((button) => {

            button.addEventListener('click', () => {

                const index = Number(button.getAttribute('data-row-index'));
                const row = result.rows[index];

                if (row) {
                    openDetailDialog(row, result.context);
                }

            });

        });

        dialog.querySelectorAll('.ayanas-schedule-create-button').forEach((button) => {

            button.addEventListener('click', async () => {

                const index = Number(button.getAttribute('data-row-index'));
                const row = result.rows[index];

                if (row) {
                    await handleCreateInvoice(row, result.context);
                }

            });

        });

    };

    const loadSchedule = async (dialog) => {

        const input = readDialogInput(dialog);

        if (!validatePeriod(input)) {
            return;
        }

        const body = dialog.querySelector('.ayanas-schedule-body');
        const loadButton = dialog.querySelector('.ayanas-schedule-load-button');

        if (loadButton) {
            loadButton.disabled = true;
            loadButton.textContent = '読込中…';
        }

        if (body) {
            body.innerHTML = '<p class="ayanas-schedule-loading">集計中です…</p>';
        }

        try {

            cachedResult = await InvoiceScheduleService.buildScheduleRows(input);

            if (body) {
                body.innerHTML = renderTableHtml(cachedResult);
                bindTableActions(dialog, cachedResult);
            }

            updatePrintButtonState(dialog);

        } catch (error) {

            console.error('[AYANAS Invoice Schedule]', error);
            cachedResult = null;

            if (body) {
                body.innerHTML = `<p class="ayanas-schedule-error">${escapeHtml(error?.message || '取得に失敗しました。')}</p>`;
            }

            updatePrintButtonState(dialog);

        } finally {

            if (loadButton) {
                loadButton.disabled = false;
                loadButton.textContent = '再表示';
            }

        }

    };

    const openScheduleDialog = async () => {

        let closingOptions = [];

        try {
            closingOptions = await loadLiveClosingDayOptions();
        } catch (error) {
            alert(error?.message || '請求書の締日の選択肢を取得できません。');
            return;
        }

        removeElement(OVERLAY_ID);

        const overlay = document.createElement('div');
        overlay.id = OVERLAY_ID;
        overlay.className = 'ayanas-monthly-billing-overlay';

        overlay.innerHTML = `
            <div id="${DIALOG_ID}" class="ayanas-monthly-billing-dialog ayanas-schedule-dialog">
                <h3 class="ayanas-monthly-billing-dialog-title">請求予定一覧</h3>
                <p class="ayanas-monthly-billing-dialog-note">締日・請求対象期間を指定し、取引先別の試算一覧を表示します。入金登録は App 21（V2）へ充当付きで登録し、請求書を同期します。</p>
                ${buildClosingSelectHtml(closingOptions)}
                ${buildPeriodInputsHtml()}
                <div class="ayanas-monthly-billing-dialog-actions ayanas-schedule-toolbar-actions">
                    <button type="button" class="ayanas-monthly-billing-dialog-cancel">閉じる</button>
                    <button type="button" class="ayanas-schedule-print-button ayanas-monthly-billing-button-secondary" disabled>印刷</button>
                    <button type="button" class="ayanas-schedule-load-button ayanas-monthly-billing-dialog-run">再表示</button>
                </div>
                <div class="ayanas-schedule-body"></div>
            </div>`;

        document.body.appendChild(overlay);

        const dialog = overlay.querySelector(`#${DIALOG_ID}`);

        overlay.querySelector('.ayanas-monthly-billing-dialog-cancel')
            .addEventListener('click', () => overlay.remove());

        overlay.addEventListener('click', (event) => {
            if (event.target === overlay) {
                overlay.remove();
            }
        });

        dialog.querySelector('.ayanas-schedule-load-button')
            .addEventListener('click', () => loadSchedule(dialog));

        dialog.querySelector('.ayanas-schedule-print-button')
            .addEventListener('click', () => printScheduleList());

    };

    const ensureScheduleButton = async () => {

        if (!isInvoiceApp() || document.getElementById(SCHEDULE_BUTTON_ID)) {
            return;
        }

        const canAdd = typeof InvoicePermission === 'undefined'
            || (await InvoicePermission.canAddRecord());

        if (!canAdd) {
            return;
        }

        const button = document.createElement('button');
        button.id = SCHEDULE_BUTTON_ID;
        button.type = 'button';
        button.className = 'ayanas-monthly-billing-button';
        button.textContent = '請求予定一覧';
        button.addEventListener('click', openScheduleDialog);

        const actions = document.getElementById(CREATE_ACTIONS_ID);
        const headerMenuSpace = kintone.app.getHeaderMenuSpaceElement();

        if (actions) {
            actions.insertBefore(button, actions.children[1] ?? null);
        } else if (headerMenuSpace) {
            headerMenuSpace.appendChild(button);
        }

    };

    kintone.events.on('app.record.index.show', async (event) => {

        if (!isInvoiceApp()) {
            return event;
        }

        window.setTimeout(() => {
            ensureScheduleButton();
        }, 0);

        return event;

    });

    window.InvoiceScheduleList = {
        openScheduleDialog,
        ensureScheduleButton,
        printScheduleList,
    };

})();
