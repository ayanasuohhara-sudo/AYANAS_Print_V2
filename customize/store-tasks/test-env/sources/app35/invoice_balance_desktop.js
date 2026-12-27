(function () {
    'use strict';

    /**
     * 請求書 App 35 — 前回請求額・入金の自動引き継ぎ
     * 前提: payment_create.js を先に読み込む（PaymentCreateV2）
     * INVOICE_BALANCE_JS_VERSION: 1.2.3
     *
     * トリガー:
     * - 新規作成・編集・詳細画面表示（customer_code あり）
     * - 請求先コード変更
     * - 未請求データ取込完了後
     * - 請求書作成ボタン実行直前
     * - 手動「入金・繰越を再取得」
     * - InvoiceCreate / BulkInvoiceCreate が存在する場合は一括作成の 0 固定をパッチ
     */

    const INVOICE_BALANCE_JS_VERSION = '1.2.3';
    const INVOICE_APP_ID = 35;
    const REFRESH_BUTTON_ID = 'ayanas-invoice-balance-refresh-button';
    const NOTICE_ID = 'ayanas-invoice-customer-balance-notice';
    const IMPORT_BUTTON_ID = 'ayanas-invoice-import-button';
    const CREATE_BUTTON_ID = 'ayanas-invoice-create-button';

    let isApplying = false;
    let importHookInstalled = false;
    let createHookInstalled = false;
    let invoiceCreatePatched = false;
    let bulkPatched = false;
    let patchTimer = null;

    const InvoiceBalanceDesktop = {
        VERSION: INVOICE_BALANCE_JS_VERSION,
    };

    const isInvoiceApp = () => {

        if (typeof kintone === 'undefined' || typeof kintone.app?.getId !== 'function') {
            return false;
        }

        return kintone.app.getId() === INVOICE_APP_ID;

    };

    const assertPaymentModule = () => {

        if (typeof PaymentCreateV2 === 'undefined') {
            throw new Error('PaymentCreateV2 が読み込まれていません。payment_create.js を先に設定してください。');
        }

    };

    const getFieldValue = (record, fieldCode) => {

        const field = record?.[fieldCode];

        if (!field || field.value === null || field.value === undefined) {
            return '';
        }

        return field.value;

    };

    const getCustomerCode = (record) => {

        const fields = PaymentCreateV2.INVOICE_FIELDS;

        return String(getFieldValue(record, fields.customerCode)).trim();

    };

    const getExcludeInvoiceNo = (record) => {

        const fields = PaymentCreateV2.INVOICE_FIELDS;

        return String(getFieldValue(record, fields.invoiceNo)).trim();

    };

    const buildNumberUpdate = (currentField, value) => {

        const update = { value: String(value) };

        // kintone.app.record.set では既存フィールドの type を維持しないと
        // submit 時に event.record[code].type is invalid になる
        if (currentField && currentField.type) {
            update.type = currentField.type;
        }

        return update;

    };

    const toNumber = (value) => {

        const number = Number(value);

        return Number.isFinite(number) ? number : 0;

    };

    const formatYen = (value) => `${toNumber(value).toLocaleString('ja-JP')}円`;

    const paymentIsCancelled = (paymentRecord) => (
        String(getFieldValue(paymentRecord, PaymentCreateV2.PAYMENT_FIELDS.paymentRecordStatus) ?? '').trim() === '取消'
    );

    const allocationRowAmount = (rowValue) => {

        const fields = PaymentCreateV2.ALLOCATION_FIELDS;
        const explicit = toNumber(getFieldValue(rowValue, fields.allocationAmount));

        if (explicit) {
            return explicit;
        }

        return toNumber(getFieldValue(rowValue, fields.cashAllocation))
            + toNumber(getFieldValue(rowValue, fields.feeAllocation))
            + toNumber(getFieldValue(rowValue, fields.discountAllocation));

    };

    const sumCustomerUnallocated = (paymentRecords, customerCode) => {

        const paymentFields = PaymentCreateV2.PAYMENT_FIELDS;
        const allocationFields = PaymentCreateV2.ALLOCATION_FIELDS;
        let total = 0;

        (paymentRecords || []).forEach((paymentRecord) => {

            if (paymentIsCancelled(paymentRecord)) {
                return;
            }

            const paymentCustomer = String(getFieldValue(paymentRecord, paymentFields.customerCode) ?? '').trim();

            if (customerCode && paymentCustomer && paymentCustomer !== customerCode) {
                return;
            }

            const rows = Array.isArray(paymentRecord?.[paymentFields.allocationTable]?.value)
                ? paymentRecord[paymentFields.allocationTable].value
                : [];
            let allocated = 0;
            let blank = 0;

            rows.forEach((row) => {
                const amount = allocationRowAmount(row?.value);
                const invoiceNo = String(row?.value?.[allocationFields.invoiceNo]?.value ?? '').trim();

                if (!invoiceNo) {
                    blank += amount;
                    return;
                }

                allocated += amount;
            });

            const writeoff = toNumber(getFieldValue(paymentRecord, paymentFields.writeoffAmount))
                || (
                    toNumber(getFieldValue(paymentRecord, paymentFields.paymentAmount))
                    + toNumber(getFieldValue(paymentRecord, paymentFields.fee))
                    + toNumber(getFieldValue(paymentRecord, paymentFields.discountAmount))
                );

            total += blank + Math.max(writeoff - allocated - blank, 0);

        });

        return total;

    };

    const billedAmountOf = (record) => {

        const fields = PaymentCreateV2.INVOICE_FIELDS;
        return PaymentCreateV2.getBillingTarget(record)
            + toNumber(getFieldValue(record, fields.carryOver))
            - toNumber(getFieldValue(record, fields.paymentAmount));

    };

    const buildCustomerBalanceNotice = (record, billedInvoices, paymentRecords) => {

        const fields = PaymentCreateV2.INVOICE_FIELDS;
        const customerCode = getCustomerCode(record);
        const invoiceNo = String(getFieldValue(record, fields.invoiceNo) ?? '').trim();
        const monthlySales = PaymentCreateV2.getBillingTarget(record);
        const billedAmount = billedAmountOf(record);
        const paymentStatus = String(getFieldValue(record, fields.paymentStatus) ?? '').trim();
        const unpaid = [];
        let unpaidTotal = 0;

        PaymentCreateV2.sortInvoicesOldestFirst(billedInvoices || []).forEach((invoiceRecord) => {

            const status = String(getFieldValue(invoiceRecord, fields.invoiceStatus) ?? '').trim();

            if (!PaymentCreateV2.isIssuedInvoiceStatus(status)) {
                return;
            }

            const open = PaymentCreateV2.computeInvoiceOpenBalance(invoiceRecord, paymentRecords);
            const priorNo = String(getFieldValue(invoiceRecord, fields.invoiceNo) ?? '').trim();

            if (open <= 0) {
                return;
            }

            unpaidTotal += open;
            unpaid.push({
                invoiceNo: priorNo,
                open,
                paymentStatus: String(getFieldValue(invoiceRecord, fields.paymentStatus) ?? '').trim(),
            });

        });

        const balances = PaymentCreateV2.computeCustomerBalances(
            billedInvoices,
            paymentRecords,
            customerCode
        );
        const unallocated = balances.unallocated;
        const allocatedToCurrent = invoiceNo
            ? PaymentCreateV2.sumAllocatedToInvoice(paymentRecords, invoiceNo)
            : 0;
        const invoiceStatus = String(getFieldValue(record, fields.invoiceStatus) ?? '').trim();
        const issued = PaymentCreateV2.isIssuedInvoiceStatus(invoiceStatus);
        // 発行済みの繰越なし表示は、反映前の本番表示額（請求後残高と同じ式）を維持する。
        const noCarryBillingAmount = issued
            ? billedAmount
            : PaymentCreateV2.computeNoCarryBillingAmount(
                monthlySales,
                allocatedToCurrent
            );
        const lines = [
            issued
                ? `繰越なしの今回請求額は ${formatYen(noCarryBillingAmount)} です（発行済みのため、再印刷は現在の表示額のまま。当月税込売上は ${formatYen(monthlySales)}）。`
                : `繰越なしの今回請求額は ${formatYen(noCarryBillingAmount)} です（当月税込売上は ${formatYen(monthlySales)}、当月請求への充当 ${formatYen(allocatedToCurrent)}）。`,
            `繰越ありの請求後残高 ${formatYen(billedAmount)} です。当月税込売上は ${formatYen(monthlySales)}。保存済みフィールドの意味は変えません。`,
        ];

        if (paymentStatus === '入金済' && (unpaidTotal > 0 || unallocated > 0 || monthlySales === 0)) {
            lines.push('入金確認の「入金済」はこの請求の当月売上に対する状態です。請求先全体の完済ではありません。');
        } else if (paymentStatus) {
            lines.push(`この請求の入金確認: ${paymentStatus}`);
        }

        if (unpaid.length > 0) {
            lines.push(
                `請求単位の未収 ${formatYen(unpaidTotal)}: `
                + unpaid.map((row) => `${row.invoiceNo} ${formatYen(row.open)}`).join('、')
            );
        } else {
            lines.push('請求単位の未収はありません。');
        }

        if (unallocated > 0) {
            lines.push(`未充当入金 ${formatYen(unallocated)}。請求単位の未収は減らしません。`);
        }

        lines.push(`顧客単位の差引残高 ${formatYen(balances.customerNet)}。`);

        if (invoiceNo) {
            lines.push(`表示中の請求番号: ${invoiceNo}`);
        }

        return {
            customerCode,
            billedAmount,
            monthlySales,
            allocatedToCurrent,
            noCarryBillingAmount,
            paymentStatus,
            unpaid,
            unpaidTotal,
            unallocated,
            customerNet: balances.customerNet,
            text: lines.join('\n'),
            lines,
        };

    };

    const renderCustomerBalanceNotice = async (record) => {

        assertPaymentModule();

        const customerCode = getCustomerCode(record || {});

        if (!customerCode || typeof document === 'undefined') {
            return null;
        }

        const [billedInvoices, paymentRecords] = await Promise.all([
            PaymentCreateV2.fetchBilledInvoicesForCustomer(customerCode),
            PaymentCreateV2.fetchAllActivePaymentRecords(),
        ]);
        const notice = buildCustomerBalanceNotice(record, billedInvoices, paymentRecords);
        const host = kintone.app.record.getHeaderMenuSpaceElement?.()
            || document.body;

        if (!host) {
            return notice;
        }

        let element = document.getElementById(NOTICE_ID);

        if (!element) {
            element = document.createElement('div');
            element.id = NOTICE_ID;
            element.style.margin = '8px 0';
            element.style.padding = '8px 12px';
            element.style.border = '1px solid #c5c5c5';
            element.style.background = '#fff8e5';
            element.style.whiteSpace = 'pre-wrap';
            element.style.lineHeight = '1.5';
            host.appendChild(element);
        }

        element.textContent = notice.text;

        return notice;

    };

    InvoiceBalanceDesktop.buildCustomerBalanceNotice = buildCustomerBalanceNotice;

    const applyRefreshToScreen = (applied) => {

        const fields = PaymentCreateV2.INVOICE_FIELDS;
        const currentRecord = kintone.app.record.get().record ?? {};
        const updates = {};

        if (currentRecord[fields.carryOver]) {
            updates[fields.carryOver] = buildNumberUpdate(
                currentRecord[fields.carryOver],
                applied.carryOver
            );
        }

        if (currentRecord[fields.paymentAmount]) {
            updates[fields.paymentAmount] = buildNumberUpdate(
                currentRecord[fields.paymentAmount],
                applied.paymentAmount
            );
        }

        if (currentRecord[fields.displayLastInvoiceAmount]) {
            updates[fields.displayLastInvoiceAmount] = buildNumberUpdate(
                currentRecord[fields.displayLastInvoiceAmount],
                applied.displayLastInvoiceAmount ?? applied.carryOver
            );
        }

        if (currentRecord[fields.lastInvoiceAmount]) {
            updates[fields.lastInvoiceAmount] = buildNumberUpdate(
                currentRecord[fields.lastInvoiceAmount],
                applied.lastInvoiceAmount ?? applied.carryOver
            );
        }

        // balance が CALC の場合は set しない（kintone 計算式に任せる）
        if (currentRecord[fields.balance]
            && currentRecord[fields.balance].type
            && currentRecord[fields.balance].type !== 'CALC') {
            updates[fields.balance] = buildNumberUpdate(
                currentRecord[fields.balance],
                applied.balance
            );
        }

        if (Object.keys(updates).length > 0) {
            kintone.app.record.set({ record: updates });
        }

    };

    const runBalanceRefresh = async (options = {}) => {

        assertPaymentModule();

        const { record } = kintone.app.record.get();
        const customerCode = getCustomerCode(record);
        const invoiceStatus = String(record?.invoice_status?.value ?? '').trim();

        if (PaymentCreateV2.isIssuedInvoiceStatus(invoiceStatus)) {
            const notice = await renderCustomerBalanceNotice(record);

            if (!options.silent) {
                const lines = ['発行済みの請求書です。保存済みの前回請求残高・今回入金額・当月税込売上・請求後残高は変更しません。'];

                if (notice?.text) {
                    lines.push(notice.text);
                }

                window.alert(lines.join('\n'));
            }

            return null;
        }

        if (!customerCode) {
            if (options.silent) {
                return null;
            }

            window.alert('請求先コードを入力してから実行してください。');

            return null;
        }

        isApplying = true;

        try {

            const applied = await PaymentCreateV2.refreshInvoiceHeaderFromPayments(record, {
                excludeInvoiceNo: getExcludeInvoiceNo(record),
            });

            applyRefreshToScreen(applied);

            const refreshedRecord = kintone.app.record.get().record ?? record;
            const notice = await renderCustomerBalanceNotice(refreshedRecord);

            if (!options.silent) {
                const lines = [
                    '入金・前回請求を再取得しました。',
                    `前回請求残高（carry_over）: ${applied.carryOver}`,
                    `今回入金額（期間内）: ${applied.paymentAmount}`,
                    `繰越額: ${applied.carryForwardAmount ?? (applied.carryOver - applied.paymentAmount)}`,
                    `前受・過入金: ${applied.advanceAmount ?? 0}`,
                    `未充当入金（締切以前）: ${applied.unallocatedBefore ?? 0}`,
                    `未充当入金（期間内）: ${applied.unallocatedInPeriod ?? 0}`,
                ];

                if (notice?.text) {
                    lines.push(notice.text);
                }

                if (applied.priorInvoiceNo) {
                    lines.push(
                        `参照請求: ${applied.priorInvoiceNo}`
                        + (applied.priorInvoiceDate ? `（${applied.priorInvoiceDate}）` : '')
                        + (applied.priorInvoiceStatus ? ` [${applied.priorInvoiceStatus}]` : '')
                    );
                }

                if (applied.skippedUnconfirmedPrior && applied.unconfirmedInvoiceNo) {
                    lines.push(`未確定請求をスキップ: ${applied.unconfirmedInvoiceNo}`);
                }

                if (applied.note) {
                    lines.push(applied.note);
                }

                window.alert(lines.join('\n'));
            }

            return applied;

        } finally {
            isApplying = false;
        }

    };

    InvoiceBalanceDesktop.refresh = runBalanceRefresh;

    const createRefreshButton = () => {

        const button = document.createElement('button');

        button.id = REFRESH_BUTTON_ID;
        button.type = 'button';
        button.textContent = '入金・繰越を再取得';
        button.className = 'ayanas-invoice-balance-refresh-button';
        button.style.marginLeft = '8px';
        button.addEventListener('click', () => {

            void runBalanceRefresh().catch((error) => {

                console.error('[invoice_balance_desktop]', error);
                window.alert(`再取得に失敗しました。\n${error.message ?? error}`);

            });

        });

        return button;

    };

    const mountRefreshButton = () => {

        if (document.getElementById(REFRESH_BUTTON_ID)) {
            return;
        }

        const anchor = document.getElementById(IMPORT_BUTTON_ID)
            || document.getElementById(CREATE_BUTTON_ID)
            || kintone.app.record.getSpaceElement('ayanas-invoice-create-actions');

        if (!anchor?.parentElement) {
            return;
        }

        anchor.parentElement.appendChild(createRefreshButton());

    };

    /**
     * 取込完了後に再取得。InvoiceCreate.importUninvoicedData をラップできれば完了後に実行。
     * フォールバック: 取込ボタン click 後、明細反映を待ってから再取得。
     */
    const scheduleRefreshAfterImport = () => {

        const startedAt = Date.now();
        const fields = PaymentCreateV2.INVOICE_FIELDS;
        const beforeTotal = String(
            getFieldValue(kintone.app.record.get().record, fields.total) || ''
        );

        const tryRefresh = async () => {

            try {
                await runBalanceRefresh({ silent: true });
            } catch (error) {
                console.warn('[invoice_balance_desktop] auto refresh after import', error);
            }

        };

        const poll = () => {

            const record = kintone.app.record.get().record;
            const total = String(getFieldValue(record, fields.total) || '');
            const table = record[fields.detailTable || 'invoice_detail'];
            const rows = Array.isArray(table?.value) ? table.value : [];
            const changed = total !== beforeTotal || rows.length > 0;

            if (changed || Date.now() - startedAt > 15000) {
                void tryRefresh();
                return;
            }

            window.setTimeout(poll, 400);

        };

        window.setTimeout(poll, 500);

    };

    const installImportHook = () => {

        if (importHookInstalled) {
            return;
        }

        importHookInstalled = true;

        document.addEventListener('click', (event) => {

            const target = event.target;

            if (!(target instanceof HTMLElement)) {
                return;
            }

            const button = target.closest(`#${IMPORT_BUTTON_ID}`);

            if (!button) {
                return;
            }

            scheduleRefreshAfterImport();

        }, true);

    };

    /**
     * 請求書作成ボタン: 作成処理の前に最新繰越・入金を画面へ反映。
     * capture で一度止め、再取得後に pass フラグ付きで再クリックして元ハンドラへ渡す。
     */
    const installCreateHook = () => {

        if (createHookInstalled) {
            return;
        }

        createHookInstalled = true;

        document.addEventListener('click', (event) => {

            const target = event.target;

            if (!(target instanceof HTMLElement)) {
                return;
            }

            const button = target.closest(`#${CREATE_BUTTON_ID}`);

            if (!button) {
                return;
            }

            if (button.dataset.ayanasCarryPass === '1') {
                button.dataset.ayanasCarryPass = '0';
                return;
            }

            event.preventDefault();
            event.stopImmediatePropagation();

            void (async () => {

                try {
                    await runBalanceRefresh({ silent: true });
                } catch (error) {
                    console.warn('[invoice_balance_desktop] refresh before create', error);
                }

                button.dataset.ayanasCarryPass = '1';
                button.click();

            })();

        }, true);

    };

    const patchInvoiceCreateModule = () => {

        if (invoiceCreatePatched || typeof InvoiceCreate === 'undefined') {
            return false;
        }

        assertPaymentModule();

        if (typeof InvoiceCreate.buildMonthlyInvoiceRecord === 'function') {

            const originalBuild = InvoiceCreate.buildMonthlyInvoiceRecord.bind(InvoiceCreate);

            InvoiceCreate.buildMonthlyInvoiceRecord = (args) => {

                const payload = originalBuild(args);
                const customerCode = String(args?.customerCode ?? '').trim();

                // 同期 API 互換のため payload に Promise を付与。一括側で await する。
                payload.__ayanasHeaderEnrichPromise = PaymentCreateV2
                    .enrichRestPayloadWithHeaderRefresh(payload, customerCode, {
                        excludeInvoiceNo: String(args?.invoiceNo ?? '').trim(),
                    })
                    .then((result) => result.payload)
                    .catch((error) => {
                        console.warn('[invoice_balance_desktop] monthly carry enrich failed', error);
                        return payload;
                    });

                return payload;

            };

        }

        if (typeof InvoiceCreate.buildInvoiceCompletion === 'function') {

            const originalCompletion = InvoiceCreate.buildInvoiceCompletion.bind(InvoiceCreate);

            InvoiceCreate.buildInvoiceCompletion = async (record) => {

                try {
                    await PaymentCreateV2.refreshInvoiceHeaderFromPayments(record, {
                        excludeInvoiceNo: String(
                            getFieldValue(record, PaymentCreateV2.INVOICE_FIELDS.invoiceNo)
                        ).trim(),
                    });
                } catch (error) {
                    console.warn('[invoice_balance_desktop] completion refresh failed', error);
                }

                return originalCompletion(record);

            };

        }

        if (typeof InvoiceCreate.importUninvoicedData === 'function') {

            const originalImport = InvoiceCreate.importUninvoicedData.bind(InvoiceCreate);

            InvoiceCreate.importUninvoicedData = async (...args) => {

                const result = await originalImport(...args);

                window.setTimeout(() => {
                    void runBalanceRefresh({ silent: true }).catch((error) => {
                        console.warn('[invoice_balance_desktop] post-import refresh', error);
                    });
                }, 0);

                return result;

            };

        }

        invoiceCreatePatched = true;
        console.info('[invoice_balance_desktop] InvoiceCreate patched for carry-over');

        return true;

    };

    const patchBulkInvoiceCreateModule = () => {

        if (bulkPatched || typeof BulkInvoiceCreate === 'undefined') {
            return false;
        }

        if (typeof BulkInvoiceCreate.run !== 'function') {
            return false;
        }

        assertPaymentModule();

        const originalRun = BulkInvoiceCreate.run.bind(BulkInvoiceCreate);

        BulkInvoiceCreate.run = async (options) => {

            // buildMonthly が付与する enrich Promise を、POST 前に消化できるよう
            // createInvoiceRecord 相当をラップ（Bulk 実装差吸収）
            const ensurePayloadEnriched = async (payload) => {

                if (payload && payload.__ayanasHeaderEnrichPromise) {
                    await payload.__ayanasHeaderEnrichPromise;
                    delete payload.__ayanasHeaderEnrichPromise;
                } else if (payload) {
                    const code = String(payload.customer_code?.value ?? '').trim();
                    if (code) {
                        await PaymentCreateV2.enrichRestPayloadWithHeaderRefresh(payload, code, {
                            excludeInvoiceNo: String(payload.invoice_no?.value ?? '').trim(),
                        });
                    }
                }

                return payload;

            };

            if (typeof InvoiceCreate !== 'undefined'
                && typeof InvoiceCreate.buildMonthlyInvoiceRecord === 'function'
                && !InvoiceCreate.__ayanasBulkEnrichWrapped) {

                const build = InvoiceCreate.buildMonthlyInvoiceRecord.bind(InvoiceCreate);

                InvoiceCreate.buildMonthlyInvoiceRecord = (args) => {
                    const payload = build(args);
                    // enrich promise already attached by patchInvoiceCreateModule
                    return payload;
                };

                InvoiceCreate.__ayanasBulkEnrichWrapped = true;
            }

            // kintone POST を一時ラップして enrich 完了を待つ。
            // InvoiceUtils.kintoneApi はコールバック式 kintone.api(path, method, body, success, fail)
            // のため、第4/5引数を落とすと Promise が永遠に settle せず「処理中...」固着になる。
            const originalApi = kintone.api;
            const wrappedApi = (url, method, body, success, fail) => {

                const path = typeof url === 'string' ? url : String(url);
                const isRecordPost = method === 'POST'
                    && body
                    && body.record
                    && path.indexOf('/k/v1/record') !== -1
                    && Number(body.app) === INVOICE_APP_ID;

                const hasCallbacks = typeof success === 'function' || typeof fail === 'function';

                if (!isRecordPost) {
                    return originalApi(url, method, body, success, fail);
                }

                const pending = Promise.resolve()
                    .then(() => ensurePayloadEnriched(body.record))
                    .then(() => {
                        if (!hasCallbacks) {
                            return originalApi(url, method, body);
                        }
                        return new Promise((resolve, reject) => {
                            originalApi(
                                url,
                                method,
                                body,
                                (resp) => {
                                    resolve(resp);
                                },
                                (err) => {
                                    reject(err);
                                }
                            );
                        });
                    });

                if (hasCallbacks) {
                    pending.then(
                        (resp) => {
                            if (typeof success === 'function') {
                                success(resp);
                            }
                        },
                        (err) => {
                            if (typeof fail === 'function') {
                                fail(err);
                            }
                        }
                    );
                }

                return pending;

            };

            wrappedApi.url = originalApi.url;
            kintone.api = wrappedApi;

            try {
                return await originalRun(options);
            } finally {
                kintone.api = originalApi;
            }

        };

        bulkPatched = true;
        console.info('[invoice_balance_desktop] BulkInvoiceCreate patched for carry-over');

        return true;

    };

    const tryPatchInvoiceModules = () => {

        try {
            patchInvoiceCreateModule();
            patchBulkInvoiceCreateModule();
        } catch (error) {
            console.warn('[invoice_balance_desktop] patch failed', error);
        }

        if ((!invoiceCreatePatched || !bulkPatched) && !patchTimer
            && typeof window.setInterval === 'function') {
            let attempts = 0;
            patchTimer = window.setInterval(() => {
                attempts += 1;
                patchInvoiceCreateModule();
                patchBulkInvoiceCreateModule();
                if ((invoiceCreatePatched && bulkPatched) || attempts > 40) {
                    window.clearInterval(patchTimer);
                    patchTimer = null;
                }
            }, 250);
        }

    };

    const onShow = (event) => {

        if (!isInvoiceApp()) {
            return event;
        }

        tryPatchInvoiceModules();

        window.setTimeout(() => {
            mountRefreshButton();
            installImportHook();
            installCreateHook();
        }, 0);

        const customerCode = getCustomerCode(event.record || {});
        const invoiceStatus = String(event.record?.invoice_status?.value ?? '').trim();
        const issued = PaymentCreateV2.isIssuedInvoiceStatus(invoiceStatus);

        if (customerCode && !isApplying && !issued) {
            window.setTimeout(() => {
                void runBalanceRefresh({ silent: true }).catch((error) => {
                    console.warn('[invoice_balance_desktop] show refresh', error);
                });
            }, 300);
        } else if (customerCode) {
            window.setTimeout(() => {
                void renderCustomerBalanceNotice(event.record || {}).catch((error) => {
                    console.warn('[invoice_balance_desktop] customer balance notice', error);
                });
            }, 0);
        }

        return event;

    };

    const onDetailShow = (event) => {

        if (!isInvoiceApp()) {
            return event;
        }

        const customerCode = getCustomerCode(event.record || {});

        if (customerCode) {
            window.setTimeout(() => {
                void renderCustomerBalanceNotice(event.record || {}).catch((error) => {
                    console.warn('[invoice_balance_desktop] customer balance notice', error);
                });
            }, 0);
        }

        return event;

    };

    const onCustomerChange = (event) => {

        if (!isInvoiceApp() || isApplying) {
            return event;
        }

        const invoiceStatus = String(event.record?.invoice_status?.value ?? '').trim();

        if (PaymentCreateV2.isIssuedInvoiceStatus(invoiceStatus)) {
            return event;
        }

        window.setTimeout(() => {

            void runBalanceRefresh({ silent: true }).catch((error) => {

                console.warn('[invoice_balance_desktop] customer change refresh', error);

            });

        }, 0);

        return event;

    };

    kintone.events.on([
        'app.record.create.show',
        'app.record.edit.show',
    ], onShow);

    kintone.events.on(['app.record.detail.show'], onDetailShow);

    kintone.events.on([
        'app.record.create.change.customer_code',
        'app.record.edit.change.customer_code',
    ], onCustomerChange);

    // 一覧の一括作成画面などでもパッチを試みる
    if (typeof kintone !== 'undefined' && kintone.events?.on) {
        kintone.events.on(['app.record.index.show'], () => {
            tryPatchInvoiceModules();
            return undefined;
        });
    }

    window.InvoiceBalanceDesktop = InvoiceBalanceDesktop;
    tryPatchInvoiceModules();

    console.info(`[invoice_balance_desktop] loaded ${INVOICE_BALANCE_JS_VERSION}`);

}());
