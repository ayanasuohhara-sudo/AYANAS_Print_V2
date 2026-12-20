(() => {
    'use strict';

    /**
     * AYANAS Invoice
     * invoice_index.js
     *
     * 請求書作成アプリ一覧画面: 集計・絞り込み・一括作成・実行履歴。
     */

    const TOOLBAR_ID = 'ayanas-invoice-index-toolbar';
    const SUMMARY_ID = 'ayanas-invoice-index-summary';
    const FILTERS_ID = 'ayanas-invoice-index-filters';
    const SORTS_ID = 'ayanas-invoice-index-sorts';
    const CREATE_ACTIONS_ID = 'ayanas-invoice-create-actions';
    const BULK_BUTTON_ID = 'ayanas-bulk-invoice-create-button';
    const INDIVIDUAL_BUTTON_ID = 'ayanas-individual-invoice-create-button';
    const RECREATE_BUTTON_ID = 'ayanas-invoice-recreate-button';
    const CANCEL_LIST_BUTTON_ID = 'ayanas-invoice-list-cancel-button';
    const MATSUBA_SUMMARY_BUTTON_ID = 'ayanas-matsuba-summary-button';
    const OPENING_BALANCE_BUTTON_ID = 'ayanas-opening-balance-button';
    const CREATE_DIALOG_ID = 'ayanas-invoice-create-dialog';
    const CREATE_OVERLAY_ID = 'ayanas-invoice-create-overlay';
    const BATCH_PANEL_ID = 'ayanas-batch-history-panel';
    const BATCH_TABLE_BODY_ID = 'ayanas-batch-history-tbody';
    const BATCH_HISTORY_LIMIT = 20;

    const DEFAULT_ORDER = 'order by invoice_date desc, invoice_no asc';
    const AR_ORDER = 'order by accounts_receivable desc, invoice_date desc, invoice_no asc';

    const PAYMENT_ROW_CLASS = {
        未入金: 'ayanas-payment-unpaid',
        一部入金: 'ayanas-payment-partial',
        入金済: 'ayanas-payment-paid',
    };

    const BATCH_STATUS_ROW_CLASS = {
        成功: 'ayanas-batch-history-success',
        一部失敗: 'ayanas-batch-history-partial',
        失敗: 'ayanas-batch-history-failed',
        処理中: 'ayanas-batch-history-running',
    };

    const LIST_SORTS = [
        { id: 'default', label: '請求日順', orderBy: DEFAULT_ORDER },
        { id: 'ar_desc', label: '売掛残高順', orderBy: AR_ORDER },
    ];

    const escapeFilterValue = (value) => (
        String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    );

    const getListFilters = () => {

        const uninvoiced = String(InvoiceConfig.INVOICE_STATUS_CREATING ?? '').trim();
        const invoiced = String(InvoiceConfig.INVOICE_STATUS_CONFIRMED ?? '').trim();
        const cancelled = String(InvoiceConfig.INVOICE_STATUS_CANCELLED ?? '').trim();

        return [
            { id: 'all', label: 'すべて', query: '' },
            { id: 'unpaid', label: '未入金', query: 'payment_status in ("未入金")' },
            { id: 'partial', label: '一部入金', query: 'payment_status in ("一部入金")' },
            {
                id: 'outstanding',
                label: '入金予定',
                query: 'payment_status in ("未入金","一部入金") and invoice_status not in ("取消")',
            },
            { id: 'paid', label: '入金済', query: 'payment_status in ("入金済")' },
            ...(uninvoiced ? [{
                id: 'uninvoiced',
                label: uninvoiced,
                query: `invoice_status in ("${escapeFilterValue(uninvoiced)}")`,
            }] : []),
            ...(invoiced ? [{
                id: 'invoiced',
                label: invoiced,
                query: `invoice_status in ("${escapeFilterValue(invoiced)}")`,
            }] : []),
            ...(cancelled ? [{
                id: 'cancelled',
                label: cancelled,
                query: `invoice_status in ("${escapeFilterValue(cancelled)}")`,
            }] : []),
        ];

    };

    const LIST_VIEW_FIELDS = [
        'invoice_no',
        'invoice_date',
        'customer_code',
        'customer_name',
        'closing_date',
        'due_date',
        'item_count',
        'subtotal',
        'tax',
        'total',
        'payment_status',
        'invoice_status',
        'accounts_receivable',
        'overdue_days',
        'collection_status',
        'last_payment_date',
    ];

    const { kintoneApi, getFieldValue, toNumber } = InvoiceUtils;

    const isInvoiceApp = () => (
        typeof InvoiceCreate !== 'undefined'
        && kintone.app.getId() === InvoiceCreate.getInvoiceAppId()
    );

    const getFields = () => InvoiceCreate.INVOICE_FIELDS;

    const formatYen = (value) => `${toNumber(value).toLocaleString()} 円`;

    const escapeHtml = (value) => String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const getFullQuery = () => {

        const params = new URLSearchParams(window.location.search);

        return String(params.get('q') ?? kintone.app.getQueryCondition() ?? '').trim();

    };

    const normalizeQuery = (query) => String(query ?? '').replace(/\s+order by .+$/i, '').trim();

    const getActiveSortId = () => {

        const fullQuery = getFullQuery();

        if (/order by accounts_receivable desc/i.test(fullQuery)) {
            return 'ar_desc';
        }

        return 'default';

    };

    const getActiveFilterId = () => {

        const condition = normalizeQuery(getFullQuery());

        if (!condition) {
            return 'all';
        }

        const matched = getListFilters().find((filter) => filter.query && filter.query === condition);

        return matched ? matched.id : '';

    };

    const getCurrentFilterQuery = () => {

        const matched = getListFilters().find((filter) => filter.id === getActiveFilterId());

        return matched?.query ?? '';

    };

    const buildNavigationQuery = (filterQuery, sortId) => {

        const sort = LIST_SORTS.find((item) => item.id === sortId) || LIST_SORTS[0];

        if (!filterQuery) {
            return sort.orderBy;
        }

        return `${filterQuery} ${sort.orderBy}`;

    };

    const navigateWithQuery = (filterQuery, sortId = getActiveSortId()) => {

        const appId = kintone.app.getId();
        const query = buildNavigationQuery(filterQuery, sortId);
        const params = new URLSearchParams();

        params.set('q', query);

        window.location.href = `/k/${appId}/?${params.toString()}`;

    };

    const getSummaryFetchQuery = () => buildNavigationQuery(getCurrentFilterQuery(), getActiveSortId());

    const fetchAllRecordsForSummary = async () => {

        const fields = getFields();
        const summaryFields = [
            fields.invoiceAmount,
            fields.paymentAmount,
            fields.paymentBalance,
            fields.total,
            fields.paymentStatus,
            fields.dueDate,
            fields.accountsReceivable,
            fields.overdueDays,
            fields.collectionStatus,
            fields.lastPaymentDate,
        ];
        const query = getSummaryFetchQuery();
        const records = [];
        const limit = 500;
        let offset = 0;

        while (true) {

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: kintone.app.getId(),
                    query: `${query} limit ${limit} offset ${offset}`,
                    fields: summaryFields,
                }
            );

            records.push(...response.records);

            if (response.records.length < limit) {
                break;
            }

            offset += limit;

        }

        return records;

    };

    const getInvoiceAmount = (record) => {

        const fields = getFields();
        const invoiceAmount = toNumber(getFieldValue(record, fields.invoiceAmount));

        if (invoiceAmount !== 0) {
            return invoiceAmount;
        }

        return toNumber(getFieldValue(record, fields.total));

    };

    const getOutstandingAmount = (record) => {

        const fields = getFields();
        const paymentStatus = String(getFieldValue(record, fields.paymentStatus) ?? '').trim();

        if (paymentStatus === InvoiceCreate.PAYMENT_STATUS_PAID) {
            return 0;
        }

        const paymentBalance = getFieldValue(record, fields.paymentBalance);

        if (paymentBalance !== '' && paymentBalance !== null && paymentBalance !== undefined) {
            return toNumber(paymentBalance);
        }

        return InvoiceCreate.calculatePaymentBalance(
            getInvoiceAmount(record),
            getFieldValue(record, fields.paymentAmount)
        );

    };

    const calculateSummary = (records) => {

        let invoiceTotal = 0;
        let outstandingTotal = 0;
        let receivableTotal = 0;

        records.forEach((record) => {
            invoiceTotal += getInvoiceAmount(record);
            outstandingTotal += getOutstandingAmount(record);

            const receivable = InvoiceCreate.computeReceivableDisplay(record);

            receivableTotal += receivable.accounts_receivable;
        });

        return {
            count: records.length,
            invoiceTotal,
            outstandingTotal,
            receivableTotal,
        };

    };

    const renderSummaryContent = (summary) => {

        if (!summary) {
            return '<p class="ayanas-invoice-index-loading">集計を読み込み中...</p>';
        }

        return [
            `<p class="ayanas-invoice-index-summary-item"><strong>請求件数</strong>${summary.count.toLocaleString()} 件</p>`,
            `<p class="ayanas-invoice-index-summary-item"><strong>請求金額合計</strong>${formatYen(summary.invoiceTotal)}</p>`,
            `<p class="ayanas-invoice-index-summary-item"><strong>未入金金額合計</strong>${formatYen(summary.outstandingTotal)}</p>`,
            `<p class="ayanas-invoice-index-summary-item"><strong>売掛残高合計</strong>${formatYen(summary.receivableTotal)}</p>`,
        ].join('');

    };

    const renderSortButtons = () => {

        const activeSortId = getActiveSortId();

        return LIST_SORTS.map((sort) => {

            const activeClass = sort.id === activeSortId ? ' is-active' : '';

            return `<button type="button" class="ayanas-invoice-index-filter-button${activeClass}" data-sort-id="${sort.id}">${sort.label}</button>`;

        }).join('');

    };

    const renderFilterButtons = () => {

        const activeFilterId = getActiveFilterId();

        return getListFilters().map((filter) => {

            const activeClass = filter.id === activeFilterId ? ' is-active' : '';

            return `<button type="button" class="ayanas-invoice-index-filter-button${activeClass}" data-filter-id="${filter.id}">${filter.label}</button>`;

        }).join('');

    };

    const ensureToolbar = () => {

        let toolbar = document.getElementById(TOOLBAR_ID);

        if (toolbar) {
            return toolbar;
        }

        toolbar = document.createElement('div');
        toolbar.id = TOOLBAR_ID;
        toolbar.className = 'ayanas-invoice-index-toolbar';
        toolbar.innerHTML = `
            <div id="${SUMMARY_ID}" class="ayanas-invoice-index-summary">
                <p class="ayanas-invoice-index-loading">集計を読み込み中...</p>
            </div>
            <div id="${FILTERS_ID}" class="ayanas-invoice-index-filters">
                <span class="ayanas-invoice-index-filters-label">絞り込み</span>
            </div>
            <div id="${SORTS_ID}" class="ayanas-invoice-index-filters ayanas-invoice-index-sorts">
                <span class="ayanas-invoice-index-filters-label">並び替え</span>
            </div>
        `;

        const contents = document.querySelector('.contents-gaia');

        if (contents) {
            contents.insertBefore(toolbar, contents.firstChild);
        }

        const filters = toolbar.querySelector(`#${FILTERS_ID}`);

        if (filters) {
            filters.insertAdjacentHTML('beforeend', renderFilterButtons());

            filters.addEventListener('click', (event) => {

                const button = event.target.closest('[data-filter-id]');

                if (!(button instanceof HTMLButtonElement)) {
                    return;
                }

                const filter = getListFilters().find((item) => item.id === button.dataset.filterId);

                if (!filter) {
                    return;
                }

                navigateWithQuery(filter.query, getActiveSortId());

            });
        }

        const sorts = toolbar.querySelector(`#${SORTS_ID}`);

        if (sorts) {
            sorts.insertAdjacentHTML('beforeend', renderSortButtons());

            sorts.addEventListener('click', (event) => {

                const button = event.target.closest('[data-sort-id]');

                if (!(button instanceof HTMLButtonElement)) {
                    return;
                }

                const sort = LIST_SORTS.find((item) => item.id === button.dataset.sortId);

                if (!sort) {
                    return;
                }

                navigateWithQuery(getCurrentFilterQuery(), sort.id);

            });
        }

        return toolbar;

    };

    const updateSummary = async () => {

        const summaryElement = document.getElementById(SUMMARY_ID);

        if (!summaryElement) {
            return;
        }

        summaryElement.innerHTML = '<p class="ayanas-invoice-index-loading">集計を読み込み中...</p>';

        try {

            const records = await fetchAllRecordsForSummary();
            const summary = calculateSummary(records);

            summaryElement.innerHTML = renderSummaryContent(summary);

        } catch (error) {

            console.error('[AYANAS Invoice Index]', error);
            summaryElement.innerHTML = '<p class="ayanas-invoice-index-loading">集計の取得に失敗しました。</p>';

        }

    };

    const applyRowColors = (records) => {

        const fields = getFields();
        const paymentField = fields.paymentStatus;

        window.setTimeout(() => {

            const rows = document.querySelectorAll('.recordlist-gaia tbody tr');

            records.forEach((record, index) => {

                const row = rows[index];

                if (!row) {
                    return;
                }

                Object.values(PAYMENT_ROW_CLASS).forEach((className) => {
                    row.classList.remove(className);
                });

                const status = String(getFieldValue(record, paymentField) ?? '').trim();
                const className = PAYMENT_ROW_CLASS[status];

                if (className) {
                    row.classList.add(className);
                }

            });

        }, 0);

    };

    const formatDefaultClosingYm = () => {

        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');

        return `${year}-${month}`;

    };

    const removeCreateDialog = () => {

        document.getElementById(CREATE_DIALOG_ID)?.remove();
        document.getElementById(CREATE_OVERLAY_ID)?.remove();

    };

    const attachCustomerLookup = (dialog) => {

        const customerFields = InvoiceConfig.CUSTOMER_FIELDS;
        const customerCodeInput = dialog.querySelector('#ayanas-create-customer-code');
        const customerNameSearchInput = dialog.querySelector('#ayanas-create-customer-name-search');
        const customerNameElement = dialog.querySelector('#ayanas-create-customer-name');
        const suggestionsElement = dialog.querySelector('#ayanas-create-customer-suggestions');
        let customerLookupTimer = null;
        let customerSearchTimer = null;
        let latestSearchToken = 0;

        const resetCustomerName = () => {

            if (customerNameElement) {
                customerNameElement.hidden = true;
                customerNameElement.textContent = '';
                customerNameElement.classList.remove('is-error');
            }

        };

        const showCustomerName = (text, isError = false) => {

            if (!customerNameElement) {
                return;
            }

            customerNameElement.textContent = text;
            customerNameElement.hidden = false;
            customerNameElement.classList.toggle('is-error', isError);

        };

        const clearSelectedCustomer = () => {

            delete dialog.dataset.selectedCustomerCode;
            delete dialog.dataset.selectedCustomerName;

        };

        const hideSuggestions = () => {

            if (!suggestionsElement) {
                return;
            }

            suggestionsElement.hidden = true;
            suggestionsElement.innerHTML = '';

        };

        const applyCustomerSelection = (customer) => {

            const customerCode = String(getFieldValue(customer, customerFields.customerCode) ?? '').trim();
            const customerName = String(getFieldValue(customer, customerFields.customerName) ?? '').trim();

            if (customerCodeInput) {
                customerCodeInput.value = customerCode;
            }

            if (customerNameSearchInput) {
                customerNameSearchInput.value = customerName;
            }

            dialog.dataset.selectedCustomerCode = customerCode;
            dialog.dataset.selectedCustomerName = customerName;

            showCustomerName(
                customerName
                    ? `対象顧客: ${customerName}（${customerCode}）`
                    : `対象顧客コード: ${customerCode}`
            );
            hideSuggestions();

        };

        const renderSuggestions = (records) => {

            if (!suggestionsElement) {
                return;
            }

            if (records.length === 0) {
                suggestionsElement.innerHTML = '<li class="is-empty">該当する顧客がありません</li>';
                suggestionsElement.hidden = false;
                return;
            }

            suggestionsElement.innerHTML = records.map((record) => {

                const customerCode = escapeHtml(getFieldValue(record, customerFields.customerCode));
                const customerName = escapeHtml(getFieldValue(record, customerFields.customerName));

                return `
                    <li data-customer-code="${customerCode}">
                        <span>${customerName}</span>
                        <span class="ayanas-customer-suggestions__code">${customerCode}</span>
                    </li>
                `;

            }).join('');

            suggestionsElement.hidden = false;

            suggestionsElement.querySelectorAll('li[data-customer-code]').forEach((item) => {

                item.addEventListener('mousedown', (event) => {
                    event.preventDefault();
                });

                item.addEventListener('click', () => {

                    const customerCode = String(item.dataset.customerCode ?? '').trim();
                    const selected = records.find((record) => (
                        String(getFieldValue(record, customerFields.customerCode) ?? '').trim() === customerCode
                    ));

                    if (selected) {
                        applyCustomerSelection(selected);
                    }

                });

            });

        };

        const lookupCustomerName = async () => {

            const customerCode = String(customerCodeInput?.value ?? '').trim();

            if (!customerCode) {
                resetCustomerName();
                return;
            }

            showCustomerName('顧客名を確認中...');

            try {

                const customer = await InvoiceCreate.fetchCustomerByCode(customerCode);
                const customerName = String(getFieldValue(customer, customerFields.customerName) ?? '').trim();

                if (customerNameSearchInput && !String(customerNameSearchInput.value ?? '').trim()) {
                    customerNameSearchInput.value = customerName;
                }

                dialog.dataset.selectedCustomerCode = customerCode;
                dialog.dataset.selectedCustomerName = customerName;

                showCustomerName(
                    customerName
                        ? `対象顧客: ${customerName}（${customerCode}）`
                        : `対象顧客コード: ${customerCode}`
                );

            } catch (error) {

                clearSelectedCustomer();
                showCustomerName(
                    error instanceof Error ? error.message : '顧客が見つかりません。',
                    true
                );

            }

        };

        const searchCustomersByName = async () => {

            const keyword = String(customerNameSearchInput?.value ?? '').trim();

            if (!keyword) {
                hideSuggestions();
                return;
            }

            const searchToken = latestSearchToken + 1;
            latestSearchToken = searchToken;

            try {

                const records = await InvoiceCreate.searchCustomersByKeyword(keyword, { limit: 20 });

                if (searchToken !== latestSearchToken) {
                    return;
                }

                renderSuggestions(records);

            } catch (error) {

                if (searchToken !== latestSearchToken) {
                    return;
                }

                renderSuggestions([]);
                showCustomerName(
                    error instanceof Error ? error.message : '顧客検索に失敗しました。',
                    true
                );

            }

        };

        if (customerCodeInput) {

            customerCodeInput.addEventListener('input', () => {

                window.clearTimeout(customerLookupTimer);
                clearSelectedCustomer();

                const customerCode = String(customerCodeInput.value ?? '').trim();

                if (!customerCode) {
                    resetCustomerName();
                    return;
                }

                customerLookupTimer = window.setTimeout(() => {
                    lookupCustomerName();
                }, 300);

            });

            customerCodeInput.addEventListener('blur', () => {
                window.clearTimeout(customerLookupTimer);
                lookupCustomerName();
            });

        }

        if (customerNameSearchInput) {

            customerNameSearchInput.addEventListener('input', () => {

                window.clearTimeout(customerSearchTimer);
                clearSelectedCustomer();

                if (customerCodeInput) {
                    customerCodeInput.value = '';
                }

                resetCustomerName();

                const keyword = String(customerNameSearchInput.value ?? '').trim();

                if (!keyword) {
                    hideSuggestions();
                    return;
                }

                customerSearchTimer = window.setTimeout(() => {
                    searchCustomersByName();
                }, 300);

            });

            customerNameSearchInput.addEventListener('blur', () => {

                window.clearTimeout(customerSearchTimer);

                window.setTimeout(() => {
                    hideSuggestions();
                }, 150);

            });

        }

        return () => {
            window.clearTimeout(customerLookupTimer);
            window.clearTimeout(customerSearchTimer);
            hideSuggestions();
        };

    };

    const buildCustomerSearchFieldsHtml = ({ codeLabel, codeRequired = false }) => `
            <div class="ayanas-monthly-billing-dialog-field">
                <label for="ayanas-create-customer-code">${codeLabel}</label>
                <input type="text" id="ayanas-create-customer-code" autocomplete="off" placeholder="customer_code"${codeRequired ? ' required' : ''}>
            </div>
            <div class="ayanas-monthly-billing-dialog-field ayanas-customer-search-field">
                <label for="ayanas-create-customer-name-search">顧客名（部分一致）</label>
                <input type="text" id="ayanas-create-customer-name-search" autocomplete="off" placeholder="例: 山田（株式会社等は省略可）">
                <ul id="ayanas-create-customer-suggestions" class="ayanas-customer-suggestions" hidden></ul>
            </div>
            <p id="ayanas-create-customer-name" class="ayanas-monthly-billing-dialog-customer-name" hidden></p>
        `;

    const resolveCustomerSelectionFromDialog = async (dialog, { required = false } = {}) => {

        const customerFields = InvoiceConfig.CUSTOMER_FIELDS;
        const customerCodeInput = dialog.querySelector('#ayanas-create-customer-code');
        const customerNameSearchInput = dialog.querySelector('#ayanas-create-customer-name-search');
        const customerCode = String(customerCodeInput?.value ?? '').trim();
        const nameSearch = String(customerNameSearchInput?.value ?? '').trim();
        const selectedCustomerCode = String(dialog.dataset.selectedCustomerCode ?? '').trim();
        const selectedCustomerName = String(dialog.dataset.selectedCustomerName ?? '').trim();

        if (customerCode) {
            return { customerCode };
        }

        if (!nameSearch) {

            if (required) {
                alert('顧客コードまたは顧客名を入力してください。');
                return false;
            }

            return { customerCode: '' };

        }

        if (selectedCustomerCode && selectedCustomerName === nameSearch) {

            if (customerCodeInput) {
                customerCodeInput.value = selectedCustomerCode;
            }

            return { customerCode: selectedCustomerCode };

        }

        try {

            const matches = await InvoiceCreate.searchCustomersByKeyword(nameSearch, { limit: 20 });

            if (matches.length === 0) {
                alert('該当する顧客が見つかりません。');
                return false;
            }

            if (matches.length === 1) {

                const code = String(getFieldValue(matches[0], customerFields.customerCode) ?? '').trim();
                const name = String(getFieldValue(matches[0], customerFields.customerName) ?? '').trim();

                if (customerCodeInput) {
                    customerCodeInput.value = code;
                }

                dialog.dataset.selectedCustomerCode = code;
                dialog.dataset.selectedCustomerName = name;

                return { customerCode: code };

            }

            alert(`該当する顧客が ${matches.length} 件あります。一覧から選択してください。`);
            return false;

        } catch (error) {

            alert(error instanceof Error ? error.message : '顧客検索に失敗しました。');
            return false;

        }

    };

    const openCreateDialog = ({ title, note, bodyHtml, onRun }) => new Promise((resolve) => {

        removeCreateDialog();

        const overlay = document.createElement('div');
        overlay.id = CREATE_OVERLAY_ID;
        overlay.className = 'ayanas-monthly-billing-overlay';

        const dialog = document.createElement('div');
        dialog.id = CREATE_DIALOG_ID;
        dialog.className = 'ayanas-monthly-billing-dialog';
        dialog.innerHTML = `
            <h3 class="ayanas-monthly-billing-dialog-title">${escapeHtml(title)}</h3>
            <p class="ayanas-monthly-billing-dialog-note">${note}</p>
            ${bodyHtml}
            <div class="ayanas-monthly-billing-dialog-actions">
                <button type="button" class="ayanas-monthly-billing-dialog-cancel">キャンセル</button>
                <button type="button" class="ayanas-monthly-billing-dialog-run">実行</button>
            </div>
        `;

        overlay.appendChild(dialog);
        document.body.appendChild(overlay);

        const cleanupLookup = onRun.setup?.(dialog) ?? (() => {});

        const close = (value) => {

            cleanupLookup();
            removeCreateDialog();
            resolve(value);

        };

        overlay.addEventListener('click', (event) => {

            if (event.target === overlay) {
                close(null);
            }

        });

        dialog.querySelector('.ayanas-monthly-billing-dialog-cancel')
            .addEventListener('click', () => close(null));

        dialog.querySelector('.ayanas-monthly-billing-dialog-run')
            .addEventListener('click', async () => {

                const value = await Promise.resolve(onRun.validate(dialog));

                if (value === false) {
                    return;
                }

                close(value);

            });

    });

    const loadLiveClosingDayOptions = async () => {

        if (typeof InvoiceCreate === 'undefined' || typeof InvoiceCreate.fetchLiveInvoiceClosingOptions !== 'function') {
            throw new Error('請求書の締日の選択肢を取得できません。');
        }

        const options = await InvoiceCreate.fetchLiveInvoiceClosingOptions();

        if (!Array.isArray(options) || options.length === 0) {
            throw new Error('請求書の締日の選択肢を取得できません。');
        }

        return options;

    };

    const buildClosingDaySelectHtml = (options, selectId = 'ayanas-create-closing-date') => {

        const optionHtml = (Array.isArray(options) ? options : [])
            .map((label) => `<option value="${escapeHtml(label)}">${escapeHtml(label)}</option>`)
            .join('');

        return `
            <div class="ayanas-monthly-billing-dialog-field">
                <label for="${selectId}">締日</label>
                <select id="${selectId}">${optionHtml}</select>
            </div>
        `;

    };

    const buildBillingPeriodInputsHtml = () => `
            <div class="ayanas-monthly-billing-dialog-field">
                <label>請求対象期間</label>
                <div class="ayanas-billing-period-inputs">
                    <input type="date" id="ayanas-create-billing-from" aria-label="開始日">
                    <span class="ayanas-billing-period-separator">～</span>
                    <input type="date" id="ayanas-create-billing-to" aria-label="終了日">
                </div>
            </div>
        `;

    const validateBillingPeriodInput = (dialog) => {

        const billingFrom = String(dialog.querySelector('#ayanas-create-billing-from')?.value ?? '').trim();
        const billingTo = String(dialog.querySelector('#ayanas-create-billing-to')?.value ?? '').trim();

        if (!billingFrom) {
            alert('請求対象期間（開始日）を入力してください。');
            return false;
        }

        if (!billingTo) {
            alert('請求対象期間（終了日）を入力してください。');
            return false;
        }

        if (billingFrom > billingTo) {
            alert('請求対象期間が不正です。開始日は終了日以前にしてください。');
            return false;
        }

        return { billingFrom, billingTo };

    };

    const confirmCreateInvoices = async ({ closingDate, billingFrom, billingTo, customerCode }) => {

        const preview = await BulkInvoiceCreate.previewRun({
            closingDate,
            billingFrom,
            billingTo,
            customerCode,
        });

        return InvoiceConfirmDialog.openCreateConfirm(preview);

    };

    const confirmRecreateInvoice = async (preview) => (
        InvoiceConfirmDialog.openRecreateConfirm(preview)
    );

    const confirmCancelInvoice = async (preview) => (
        InvoiceConfirmDialog.openCancelConfirm(preview)
    );

    const validateClosingDateInput = (dialog) => {

        const closingDate = String(dialog.querySelector('#ayanas-create-closing-date')?.value ?? '').trim();

        if (!closingDate) {
            alert('締日を選択してください。');
            return false;
        }

        return closingDate;

    };

    const showBulkCreateDialog = async () => {

        let closingOptions = [];

        try {
            closingOptions = await loadLiveClosingDayOptions();
        } catch (error) {
            alert(error?.message || '請求書の締日の選択肢を取得できません。');
            return null;
        }

        return openCreateDialog({
        title: '一括請求作成',
        note: '締日と請求対象期間を指定して請求書を作成します。対象期間内の未請求納品（delivery_date）を集計します。請求日は作成日として自動設定されます。顧客コード・顧客名未入力時は全顧客、入力時はその顧客のみが対象です。顧客名は部分一致検索できます（株式会社等は省略可）。',
        bodyHtml: `
            ${buildClosingDaySelectHtml(closingOptions)}
            ${buildBillingPeriodInputsHtml()}
            ${buildCustomerSearchFieldsHtml({ codeLabel: '顧客コード（任意）' })}
        `,
        onRun: {
            setup: (dialog) => attachCustomerLookup(dialog),
            validate: async (dialog) => {

                const closingDate = validateClosingDateInput(dialog);

                if (closingDate === false) {
                    return false;
                }

                const billingPeriod = validateBillingPeriodInput(dialog);

                if (billingPeriod === false) {
                    return false;
                }

                const resolvedCustomer = await resolveCustomerSelectionFromDialog(dialog, { required: false });

                if (resolvedCustomer === false) {
                    return false;
                }

                return {
                    closingDate,
                    billingFrom: billingPeriod.billingFrom,
                    billingTo: billingPeriod.billingTo,
                    customerCode: resolvedCustomer.customerCode,
                };

            },
        },
        });

    };

    const showIndividualCreateDialog = async () => {

        let closingOptions = [];

        try {
            closingOptions = await loadLiveClosingDayOptions();
        } catch (error) {
            alert(error?.message || '請求書の締日の選択肢を取得できません。');
            return null;
        }

        return openCreateDialog({
        title: '個別請求作成',
        note: '締日・請求対象期間と顧客を指定して、その顧客のみ請求書を作成します。請求日は作成日として自動設定されます。顧客コードまたは顧客名（部分一致）で検索できます。',
        bodyHtml: `
            ${buildClosingDaySelectHtml(closingOptions)}
            ${buildBillingPeriodInputsHtml()}
            ${buildCustomerSearchFieldsHtml({ codeLabel: '顧客コード', codeRequired: true })}
        `,
        onRun: {
            setup: (dialog) => attachCustomerLookup(dialog),
            validate: async (dialog) => {

                const closingDate = validateClosingDateInput(dialog);

                if (closingDate === false) {
                    return false;
                }

                const billingPeriod = validateBillingPeriodInput(dialog);

                if (billingPeriod === false) {
                    return false;
                }

                const resolvedCustomer = await resolveCustomerSelectionFromDialog(dialog, { required: true });

                if (resolvedCustomer === false) {
                    return false;
                }

                return {
                    closingDate,
                    billingFrom: billingPeriod.billingFrom,
                    billingTo: billingPeriod.billingTo,
                    customerCode: resolvedCustomer.customerCode,
                };

            },
        },
        });

    };

    const showRecreateDialog = () => openCreateDialog({
        title: '請求書再作成',
        note: '請求番号を指定して、既存請求書の明細を削除し納品管理から再取込・金額再計算します。請求番号は変更しません。',
        bodyHtml: `
            <div class="ayanas-monthly-billing-dialog-field">
                <label for="ayanas-recreate-invoice-no">請求番号（invoice_no）</label>
                <input type="text" id="ayanas-recreate-invoice-no" autocomplete="off" placeholder="invoice_no">
            </div>
        `,
        onRun: {
            validate: (dialog) => {

                const invoiceNo = String(dialog.querySelector('#ayanas-recreate-invoice-no')?.value ?? '').trim();

                if (!invoiceNo) {
                    alert('請求番号（invoice_no）を入力してください。');
                    return false;
                }

                return { invoiceNo };

            },
        },
    });

    const showCancelInvoiceDialog = () => openCreateDialog({
        title: '請求書取消',
        note: '請求番号を指定して、請求済の請求書を取消します。納品管理を未請求に戻し、売掛一覧を取消状態に更新します。入金済の請求書は取消できません。',
        bodyHtml: `
            <div class="ayanas-monthly-billing-dialog-field">
                <label for="ayanas-cancel-invoice-no">請求番号（invoice_no）</label>
                <input type="text" id="ayanas-cancel-invoice-no" autocomplete="off" placeholder="invoice_no">
            </div>
        `,
        onRun: {
            validate: (dialog) => {

                const invoiceNo = String(dialog.querySelector('#ayanas-cancel-invoice-no')?.value ?? '').trim();

                if (!invoiceNo) {
                    alert('請求番号（invoice_no）を入力してください。');
                    return false;
                }

                return { invoiceNo };

            },
        },
    });

    const formatPeriodLabel = (period) => (
        `${period.periodStart} ～ ${period.periodEnd}`
    );

    const buildBulkResultMessage = (result) => (
        `${result.createdCount.toLocaleString()}件の請求書を作成しました。`
    );

    const setButtonBusy = (button, busy, defaultLabel) => {

        if (!(button instanceof HTMLButtonElement)) {
            return;
        }

        button.disabled = busy;
        button.textContent = busy ? '処理中...' : defaultLabel;

    };

    const handleMatsubaSummaryClick = () => {

        if (typeof MatsubaSummaryInvoice !== 'undefined'
            && typeof MatsubaSummaryInvoice.openPreviewDialog === 'function') {
            MatsubaSummaryInvoice.openPreviewDialog();
            return;
        }

        alert('松葉 合計請求書を表示できません。AYANAS Print プラグインを最新版に更新してください。');

    };

    const handleBulkCreateClick = async () => {

        const input = await showBulkCreateDialog();

        if (!input) {
            return;
        }

        const { closingDate, billingFrom, billingTo, customerCode } = input;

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

            console.error('[AYANAS Bulk Invoice Create Preview]', error);
            alert(error?.message || '請求内容の確認に失敗しました。');
            return;

        }

        const button = document.getElementById(BULK_BUTTON_ID);

        setButtonBusy(button, true, '一括請求作成');

        try {

            await InvoicePermission.assertAddRecord();

            const result = await BulkInvoiceCreate.runBulk({ closingDate, billingFrom, billingTo, customerCode });

            alert(buildBulkResultMessage(result));
            location.reload();

        } catch (error) {

            console.error('[AYANAS Bulk Invoice Create]', error);
            alert(error?.message || '一括請求作成に失敗しました。');

        } finally {

            setButtonBusy(button, false, '一括請求作成');

        }

    };

    const handleIndividualCreateClick = async () => {

        const input = await showIndividualCreateDialog();

        if (!input) {
            return;
        }

        const { closingDate, billingFrom, billingTo, customerCode } = input;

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

            console.error('[AYANAS Individual Invoice Create Preview]', error);
            alert(error?.message || '請求内容の確認に失敗しました。');
            return;

        }

        const button = document.getElementById(INDIVIDUAL_BUTTON_ID);

        setButtonBusy(button, true, '個別請求作成');

        try {

            await InvoicePermission.assertAddRecord();

            const result = await BulkInvoiceCreate.runIndividual({ closingDate, billingFrom, billingTo, customerCode });

            alert(buildBulkResultMessage(result));
            location.reload();

        } catch (error) {

            console.error('[AYANAS Individual Invoice Create]', error);
            alert(error?.message || '個別請求作成に失敗しました。');

        } finally {

            setButtonBusy(button, false, '個別請求作成');

        }

    };

    const handleRecreateClick = async () => {

        const input = await showRecreateDialog();

        if (!input) {
            return;
        }

        const { invoiceNo } = input;

        try {

            await InvoicePermission.assertRecreateInvoice();

            const preview = await InvoiceRecreate.previewByInvoiceNo({ invoiceNo });
            const confirmed = await confirmRecreateInvoice(preview);

            if (!confirmed) {
                return;
            }

        } catch (error) {

            console.error('[AYANAS Invoice Recreate Preview]', error);

            if (InvoicePermission.isPermissionDeniedError(error)) {
                return;
            }

            alert(error?.message || '請求書再作成の確認に失敗しました。');
            return;

        }

        const button = document.getElementById(RECREATE_BUTTON_ID);

        setButtonBusy(button, true, '請求書再作成');

        try {

            await InvoicePermission.assertRecreateInvoice();

            const result = await InvoiceRecreate.run({ invoiceNo });

            alert(`${result.updatedCount.toLocaleString()}件更新しました`);
            location.reload();

        } catch (error) {

            console.error('[AYANAS Invoice Recreate]', error);

            if (InvoicePermission.isPermissionDeniedError(error)) {
                return;
            }

            alert(error?.message || '請求書再作成に失敗しました。');

        } finally {

            setButtonBusy(button, false, '請求書再作成');

        }

    };

    const handleCancelInvoiceClick = async () => {

        const input = await showCancelInvoiceDialog();

        if (!input) {
            return;
        }

        const { invoiceNo } = input;

        try {

            await InvoicePermission.assertCancelInvoice();

            const preview = await InvoiceCancel.previewByInvoiceNo({ invoiceNo });
            const confirmed = await confirmCancelInvoice(preview);

            if (!confirmed) {
                return;
            }

        } catch (error) {

            console.error('[AYANAS Invoice Cancel Preview]', error);

            if (InvoicePermission.isPermissionDeniedError(error)) {
                return;
            }

            alert(error?.message || '請求書取消の確認に失敗しました。');
            return;

        }

        const button = document.getElementById(CANCEL_LIST_BUTTON_ID);

        setButtonBusy(button, true, '請求書取消');

        try {

            await InvoicePermission.assertCancelInvoice();

            const result = await InvoiceCancel.cancelConfirmedInvoice({ invoiceNo });

            alert(InvoiceCreate.INVOICE_CANCEL_CONFIRMED_MESSAGE);

            location.reload();

        } catch (error) {

            console.error('[AYANAS Invoice Cancel]', error);

            if (InvoicePermission.isPermissionDeniedError(error)) {
                return;
            }

            alert(error?.message || '請求書取消に失敗しました。');

        } finally {

            setButtonBusy(button, false, '請求書取消');

        }

    };

    const ensureCreateButtons = async () => {

        if (document.getElementById(CREATE_ACTIONS_ID)) {
            return;
        }

        const canAdd = typeof InvoicePermission === 'undefined'
            || (await InvoicePermission.canAddRecord());
        const canManage = typeof InvoicePermission === 'undefined'
            || (await InvoicePermission.canManageInvoice());

        const actions = document.createElement('div');
        actions.id = CREATE_ACTIONS_ID;
        actions.className = 'ayanas-monthly-billing-toolbar ayanas-invoice-create-actions';

        if (canAdd) {

            const bulkButton = document.createElement('button');
            bulkButton.id = BULK_BUTTON_ID;
            bulkButton.type = 'button';
            bulkButton.className = 'ayanas-monthly-billing-button';
            bulkButton.textContent = '一括請求作成';
            bulkButton.addEventListener('click', handleBulkCreateClick);
            actions.appendChild(bulkButton);

            const individualButton = document.createElement('button');
            individualButton.id = INDIVIDUAL_BUTTON_ID;
            individualButton.type = 'button';
            individualButton.className = 'ayanas-monthly-billing-button';
            individualButton.textContent = '個別請求作成';
            individualButton.addEventListener('click', handleIndividualCreateClick);
            actions.appendChild(individualButton);

            if (typeof InvoiceOpeningBalance !== 'undefined') {

                const openingButton = document.createElement('button');
                openingButton.id = OPENING_BALANCE_BUTTON_ID;
                openingButton.type = 'button';
                openingButton.className = 'ayanas-monthly-billing-button ayanas-monthly-billing-button-secondary';
                openingButton.textContent = '開始残高移行';
                openingButton.addEventListener('click', () => InvoiceOpeningBalance.openCreateDialog());
                actions.appendChild(openingButton);

            }

        }

        const existingMatsubaButton = document.getElementById(MATSUBA_SUMMARY_BUTTON_ID);
        const matsubaButton = existingMatsubaButton instanceof HTMLButtonElement
            ? existingMatsubaButton
            : document.createElement('button');

        matsubaButton.id = MATSUBA_SUMMARY_BUTTON_ID;
        matsubaButton.type = 'button';
        matsubaButton.className = 'ayanas-matsuba-summary-button';
        matsubaButton.textContent = '松葉 合計請求書';

        if (!existingMatsubaButton) {
            matsubaButton.addEventListener('click', handleMatsubaSummaryClick);
        }

        actions.appendChild(matsubaButton);
        document.getElementById('ayanas-matsuba-summary-toolbar')?.remove();

        if (canManage) {

            const recreateButton = document.createElement('button');
            recreateButton.id = RECREATE_BUTTON_ID;
            recreateButton.type = 'button';
            recreateButton.className = 'ayanas-monthly-billing-button ayanas-monthly-billing-button-secondary';
            recreateButton.textContent = '請求書再作成';
            recreateButton.addEventListener('click', handleRecreateClick);
            actions.appendChild(recreateButton);

            const cancelButton = document.createElement('button');
            cancelButton.id = CANCEL_LIST_BUTTON_ID;
            cancelButton.type = 'button';
            cancelButton.className = 'ayanas-monthly-billing-button ayanas-monthly-billing-button-danger';
            cancelButton.textContent = '請求書取消';
            cancelButton.addEventListener('click', handleCancelInvoiceClick);
            actions.appendChild(cancelButton);

        }

        const toolbar = document.getElementById(TOOLBAR_ID);
        const headerMenuSpace = kintone.app.getHeaderMenuSpaceElement();

        if (toolbar) {
            toolbar.insertBefore(actions, toolbar.firstChild);
        } else if (headerMenuSpace) {
            headerMenuSpace.appendChild(actions);
        }

    };

    const formatExecutedAt = (value) => {

        const normalized = String(value ?? '').trim();

        if (!normalized) {
            return '';
        }

        return normalized.replace('T', ' ').slice(0, 19);

    };

    const renderBatchHistoryRows = (rows) => {

        if (rows.length === 0) {
            return '<tr><td colspan="6" class="ayanas-batch-history-empty">実行履歴がありません。</td></tr>';
        }

        return rows.map((row) => {

            const statusClass = BATCH_STATUS_ROW_CLASS[row.status] || '';

            return `
                <tr class="${statusClass}">
                    <td>${escapeHtml(formatExecutedAt(row.executed_at))}</td>
                    <td>${escapeHtml(row.status)}</td>
                    <td>${escapeHtml(row.executed_by)}</td>
                    <td>${escapeHtml(row.closing_day)}</td>
                    <td class="num">${Number(row.invoice_count || 0).toLocaleString()}</td>
                    <td class="num">${Number(row.total_amount || 0).toLocaleString()}</td>
                </tr>
            `;

        }).join('');

    };

    const renderBatchHistoryPanel = () => `
        <section id="${BATCH_PANEL_ID}" class="ayanas-batch-history-panel">
            <h3 class="ayanas-batch-history-title">請求締め実行履歴</h3>
            <div class="ayanas-batch-history-table-wrap">
                <table class="ayanas-batch-history-table">
                    <thead>
                        <tr>
                            <th>実行日時</th>
                            <th>処理結果</th>
                            <th>実行者</th>
                            <th>締日</th>
                            <th>請求書件数</th>
                            <th>請求総額</th>
                        </tr>
                    </thead>
                    <tbody id="${BATCH_TABLE_BODY_ID}">
                        <tr><td colspan="6" class="ayanas-batch-history-empty">読み込み中...</td></tr>
                    </tbody>
                </table>
            </div>
        </section>
    `;

    const ensureBatchHistoryPanel = () => {

        if (document.getElementById(BATCH_PANEL_ID)) {
            return;
        }

        const toolbar = document.getElementById(TOOLBAR_ID);
        const panelHtml = renderBatchHistoryPanel();

        if (toolbar) {
            toolbar.insertAdjacentHTML('afterend', panelHtml);
            return;
        }

        const contents = document.querySelector('.contents-gaia');

        if (contents) {
            contents.insertAdjacentHTML('afterbegin', panelHtml);
        }

    };

    const loadBatchHistory = async () => {

        const tbody = document.getElementById(BATCH_TABLE_BODY_ID);

        if (!tbody || typeof BatchHistory === 'undefined') {
            return;
        }

        try {

            const rows = await BatchHistory.fetchRecent(BATCH_HISTORY_LIMIT);

            tbody.innerHTML = renderBatchHistoryRows(rows);

        } catch (error) {

            console.error('[AYANAS Batch History]', error);
            tbody.innerHTML = '<tr><td colspan="6" class="ayanas-batch-history-empty">実行履歴の取得に失敗しました。</td></tr>';

        }

    };

    kintone.events.on('app.record.index.show', async (event) => {

        if (!isInvoiceApp()) {
            return event;
        }

        ensureToolbar();
        updateSummary();
        applyRowColors(event.records);
        await ensureCreateButtons();

        if (typeof BatchHistory !== 'undefined' && BatchHistory.isEnabled()) {
            ensureBatchHistoryPanel();
            loadBatchHistory();
        }

        return event;

    });

    window.InvoiceIndex = {
        LIST_VIEW_FIELDS,
        getListFilters,
        LIST_SORTS,
        DEFAULT_ORDER,
        AR_ORDER,
    };

})();
