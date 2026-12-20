(() => {
    'use strict';

    /**
     * AYANAS Invoice
     * invoice_calc.js
     *
     * 締日・税計算・売掛表示の算出ロジック。
     */

    const InvoiceCalc = {};

    const {
        TAX_RATE,
        PAYMENT_STATUS_UNPAID,
        PAYMENT_STATUS_PARTIAL,
        PAYMENT_STATUS_PAID,
        COLLECTION_STATUS_UNCOLLECTED,
        COLLECTION_STATUS_PARTIAL,
        COLLECTION_STATUS_COLLECTED,
        CLOSING_OPTIONS,
        CLOSING_EXECUTION_TARGETS,
        CLOSING,
        INVOICE_VALIDATION_MESSAGES,
        CUSTOMER_FIELDS,
        DELIVERY_FIELDS,
        DELIVERY_DETAIL_FIELDS,
        INVOICE_FIELDS,
        INVOICE_DETAIL_FIELDS,
    } = InvoiceConfig;

    const {
        kintoneApi,
        getFieldValue,
        toNumber,
        pad2,
        formatDate,
        parseClosingYm,
        getLastDayOfMonth,
        shiftMonth,
        addDaysToDate,
        normalizeClosingLabel,
        clampDayToMonth,
        formatToday,
        formatClosingYmFromDate,
        parseDateOnly,
        escapeQueryValue,
    } = InvoiceUtils;

    const fetchLiveCustomerClosingOptions = async () => {

        const response = await kintoneApi(
            kintone.api.url('/k/v1/app/form/fields', true),
            'GET',
            {
                app: InvoiceConfig.getAppId('CUSTOMER'),
            }
        );

        const field = response?.properties?.[CUSTOMER_FIELDS.closingDate];

        return Object.values(field?.options || {})
            .sort((left, right) => Number(left.index) - Number(right.index))
            .map((option) => String(option.label ?? '').trim())
            .filter((label) => label !== '');

    };

    const mapClosingLabelsToKintoneValues = async (labels) => {

        const normalizedTargets = [...new Set(
            (Array.isArray(labels) ? labels : [])
                .map((label) => normalizeClosingLabel(label))
                .filter((label) => label !== '')
        )];

        if (normalizedTargets.length === 0) {
            return [];
        }

        let options = [];

        try {
            options = await fetchLiveCustomerClosingOptions();
        } catch (error) {
            console.warn('[AYANAS Invoice] closing_date live options fetch failed; query skipped', error);
            return [];
        }

        if (options.length === 0) {
            console.warn('[AYANAS Invoice] closing_date live options empty; query skipped');
            return [];
        }

        const resolved = [];

        normalizedTargets.forEach((target) => {

            const match = options.find((option) => normalizeClosingLabel(option) === target);

            if (match) {
                resolved.push(match);
                return;
            }

            console.warn(`[AYANAS Invoice] closing_date option not found for "${target}"; not added to query`);

        });

        return [...new Set(resolved)];

    };

    const readClosingOptionLabels = (field) => Object.values(field?.options || {})
        .sort((left, right) => Number(left.index) - Number(right.index))
        .map((option) => String(option.label ?? '').trim())
        .filter((label) => label !== '');

    const fetchClosingOptionsForApp = async (appId, fieldCode) => {

        const response = await kintoneApi(
            kintone.api.url('/k/v1/app/form/fields', true),
            'GET',
            {
                app: appId,
            }
        );

        return readClosingOptionLabels(response?.properties?.[fieldCode]);

    };

    InvoiceCalc.fetchLiveInvoiceClosingOptions = async () => {

        const options = await fetchClosingOptionsForApp(
            InvoiceConfig.getAppId('INVOICE'),
            INVOICE_FIELDS.closingDate
        );

        if (options.length === 0) {
            throw new Error('請求書の締日の選択肢を取得できません。');
        }

        return options;

    };

    InvoiceCalc.resolveLiveSavedClosingDate = async (label) => {

        const raw = String(label ?? '').trim();
        const target = normalizeClosingLabel(raw);

        if (!target) {
            throw new Error(INVOICE_VALIDATION_MESSAGES.closingDate);
        }

        let invoiceOptions = [];
        let customerOptions = [];

        try {
            invoiceOptions = await InvoiceCalc.fetchLiveInvoiceClosingOptions();
            customerOptions = await fetchClosingOptionsForApp(
                InvoiceConfig.getAppId('CUSTOMER'),
                CUSTOMER_FIELDS.closingDate
            );
        } catch (error) {
            throw new Error('締日の選択肢を取得できないため、保存しません。');
        }

        if (customerOptions.length === 0) {
            throw new Error('顧客管理の締日の選択肢を取得できないため、保存しません。');
        }

        const invoiceMatch = invoiceOptions.find((option) => (
            normalizeClosingLabel(option) === target
        ));

        if (!invoiceMatch || !customerOptions.includes(invoiceMatch)) {
            throw new Error(
                `締日「${raw}」は請求書と顧客管理の選択肢にありません。`
            );
        }

        return invoiceMatch;

    };

    const resolveTenClosingPeriod = (year, month) => {

        const prev = shiftMonth(year, month, -1);

        return {
            periodStart: formatDate(prev.year, prev.month, clampDayToMonth(prev.year, prev.month, 11)),
            periodEnd: formatDate(year, month, clampDayToMonth(year, month, 10)),
        };

    };

    const resolveFifteenClosingPeriod = (year, month) => {

        const prev = shiftMonth(year, month, -1);

        return {
            periodStart: formatDate(prev.year, prev.month, clampDayToMonth(prev.year, prev.month, 16)),
            periodEnd: formatDate(year, month, clampDayToMonth(year, month, 15)),
        };

    };

    const resolveTwentyClosingPeriod = (year, month) => {

        const prev = shiftMonth(year, month, -1);

        return {
            periodStart: formatDate(prev.year, prev.month, clampDayToMonth(prev.year, prev.month, 21)),
            periodEnd: formatDate(year, month, clampDayToMonth(year, month, 20)),
        };

    };

    const resolveThirtyClosingPeriod = (year, month) => ({
        periodStart: formatDate(year, month, 1),
        periodEnd: formatDate(year, month, clampDayToMonth(year, month, 30)),
    });

    const resolveMonthEndClosingPeriod = (year, month) => {

        const lastDay = getLastDayOfMonth(year, month);

        return {
            periodStart: formatDate(year, month, 1),
            periodEnd: formatDate(year, month, lastDay),
        };

    };

    const resolveTripleClosingPeriod = (year, month, executionLabel) => {

        const label = normalizeClosingLabel(executionLabel);
        const lastDay = getLastDayOfMonth(year, month);

        switch (label) {
            case CLOSING.DAY10:
                return {
                    periodStart: formatDate(year, month, 1),
                    periodEnd: formatDate(year, month, clampDayToMonth(year, month, 10)),
                };
            case CLOSING.DAY20:
                return {
                    periodStart: formatDate(year, month, 11),
                    periodEnd: formatDate(year, month, clampDayToMonth(year, month, 20)),
                };
            case CLOSING.END:
                return {
                    periodStart: formatDate(year, month, 21),
                    periodEnd: formatDate(year, month, lastDay),
                };
            default:
                return null;
        }

    };

    const resolveStandardClosingPeriod = (year, month, executionLabel) => {

        const label = normalizeClosingLabel(executionLabel);

        switch (label) {
            case CLOSING.DAY10:
                return resolveTenClosingPeriod(year, month);
            case CLOSING.DAY15:
                return resolveFifteenClosingPeriod(year, month);
            case CLOSING.DAY20:
                return resolveTwentyClosingPeriod(year, month);
            case CLOSING.DAY30:
                return resolveThirtyClosingPeriod(year, month);
            case CLOSING.END:
                return resolveMonthEndClosingPeriod(year, month);
            default:
                return null;
        }

    };

    const buildClosingPeriodResult = (year, month, executionLabel, period, options = {}) => {

        const label = normalizeClosingLabel(executionLabel);
        const closingYmFormatted = `${year}-${pad2(month)}`;

        if (label === CLOSING.ONCE) {
            return {
                periodStart: null,
                periodEnd: null,
                closingYm: closingYmFormatted,
                executionLabel: label,
                adHoc: true,
                singleDelivery: true,
            };
        }

        if (!period) {
            throw new Error(
                `締日（closing_date）が不正です。選択肢: ${CLOSING_OPTIONS.join(' / ')}`
            );
        }

        return {
            ...period,
            closingYm: closingYmFormatted,
            executionLabel: label,
            adHoc: false,
            singleDelivery: Boolean(options.singleDelivery),
        };

    };

    InvoiceCalc.resolveCustomerBillingPeriod = (closingYm, executionLabel, customerClosingDate) => {

        const { year, month } = parseClosingYm(closingYm);
        const customerClosing = normalizeClosingLabel(customerClosingDate);

        if (customerClosing === CLOSING.THREE) {
            const period = resolveTripleClosingPeriod(year, month, executionLabel);

            if (!period) {
                throw new Error(
                    `${CLOSING.THREE}の請求先には ${CLOSING.DAY10} / ${CLOSING.DAY20} / ${CLOSING.END} のいずれかを選択してください。`
                );
            }

            return buildClosingPeriodResult(year, month, executionLabel, period);
        }

        return buildClosingPeriodResult(
            year,
            month,
            executionLabel,
            resolveStandardClosingPeriod(year, month, executionLabel)
        );

    };

    InvoiceCalc.resolveExecutionFetchPeriod = (closingYm, executionLabel) => {

        const { year, month } = parseClosingYm(closingYm);
        const label = normalizeClosingLabel(executionLabel);

        if (!label) {
            throw new Error('締日（closing_date）を選択してください。');
        }

        return buildClosingPeriodResult(
            year,
            month,
            executionLabel,
            resolveStandardClosingPeriod(year, month, executionLabel)
        );

    };

    InvoiceCalc.resolveClosingPeriod = (closingYm, executionLabel, customerClosingDate = null) => {

        const { year, month } = parseClosingYm(closingYm);
        const label = normalizeClosingLabel(executionLabel);

        if (!label) {
            throw new Error('締日（closing_date）を選択してください。');
        }

        if (customerClosingDate) {
            return InvoiceCalc.resolveCustomerBillingPeriod(closingYm, executionLabel, customerClosingDate);
        }

        return buildClosingPeriodResult(
            year,
            month,
            executionLabel,
            resolveStandardClosingPeriod(year, month, executionLabel)
        );

    };

    InvoiceCalc.getExecutionTargetClosingDays = (executionLabel) => {

        const label = normalizeClosingLabel(executionLabel);

        return CLOSING_EXECUTION_TARGETS[label] || [];

    };

    InvoiceCalc.resolveBulkFetchPeriod = (closingYm) => {

        const { year, month } = parseClosingYm(closingYm);
        const prev = shiftMonth(year, month, -1);
        const lastDay = getLastDayOfMonth(year, month);

        return {
            closingYm: `${year}-${pad2(month)}`,
            periodStart: formatDate(prev.year, prev.month, clampDayToMonth(prev.year, prev.month, 11)),
            periodEnd: formatDate(year, month, lastDay),
        };

    };

    InvoiceCalc.resolveBulkMonthPeriod = (closingYm) => {

        const { year, month } = parseClosingYm(closingYm);
        const lastDay = getLastDayOfMonth(year, month);

        return {
            periodStart: formatDate(year, month, 1),
            periodEnd: formatDate(year, month, lastDay),
        };

    };

    InvoiceCalc.resolveBulkBillingJobs = (closingYm, customerClosingDate) => {

        const { year, month } = parseClosingYm(closingYm);
        const customerClosing = normalizeClosingLabel(customerClosingDate);

        if (!customerClosing) {
            return [];
        }

        if (customerClosing === CLOSING.THREE) {
            return [CLOSING.DAY10, CLOSING.DAY20, CLOSING.END]
                .map((executionLabel) => {
                    const period = resolveTripleClosingPeriod(year, month, executionLabel);
                    return buildClosingPeriodResult(year, month, executionLabel, period);
                });
        }

        if (customerClosing === CLOSING.ONCE) {
            return [buildClosingPeriodResult(year, month, CLOSING.ONCE, null)];
        }

        const period = resolveStandardClosingPeriod(year, month, customerClosing);

        if (!period) {
            return [];
        }

        return [buildClosingPeriodResult(year, month, customerClosing, period)];

    };

    InvoiceCalc.resolveBulkJobsForExecution = (closingYm, executionLabel) => {

        const { year, month } = parseClosingYm(closingYm);
        const label = normalizeClosingLabel(executionLabel);

        if (!label) {
            throw new Error('締日（closing_date）を選択してください。');
        }

        if (label === CLOSING.THREE) {
            return [CLOSING.DAY10, CLOSING.DAY20, CLOSING.END]
                .map((subLabel) => {
                    const period = resolveTripleClosingPeriod(year, month, subLabel);
                    return buildClosingPeriodResult(year, month, subLabel, period);
                });
        }

        if (label === CLOSING.ONCE) {
            return [buildClosingPeriodResult(year, month, CLOSING.ONCE, null)];
        }

        const period = resolveStandardClosingPeriod(year, month, label);

        if (!period) {
            throw new Error(
                `締日（closing_date）が不正です。選択肢: ${CLOSING_OPTIONS.join(' / ')}`
            );
        }

        return [buildClosingPeriodResult(year, month, label, period)];

    };

    InvoiceCalc.resolveEffectiveDeliveryTo = (periodEnd, invoiceDate) => {

        const end = String(periodEnd ?? '').trim();
        const target = String(invoiceDate ?? '').trim();

        if (!end) {
            return target;
        }

        if (!target) {
            return end;
        }

        return target <= end ? target : end;

    };

    InvoiceCalc.resolveBillingPeriodContext = ({
        closingDate,
        billingFrom,
        billingTo,
        invoiceDate,
    }) => {

        const label = normalizeClosingLabel(closingDate);
        const from = String(billingFrom ?? '').trim();
        const to = String(billingTo ?? '').trim();
        const issueDate = String(invoiceDate ?? formatToday()).trim();

        if (!label) {
            throw new Error(INVOICE_VALIDATION_MESSAGES.closingDate);
        }

        if (!from) {
            throw new Error(INVOICE_VALIDATION_MESSAGES.billingFrom);
        }

        if (!to) {
            throw new Error(INVOICE_VALIDATION_MESSAGES.billingTo);
        }

        if (!parseDateOnly(from) || !parseDateOnly(to)) {
            throw new Error('請求対象期間を YYYY-MM-DD 形式で入力してください。');
        }

        if (from > to) {
            throw new Error(INVOICE_VALIDATION_MESSAGES.billingPeriod);
        }

        if (!parseDateOnly(issueDate)) {
            throw new Error('請求日（invoice_date）を YYYY-MM-DD 形式で入力してください。');
        }

        const closingYm = formatClosingYmFromDate(to);
        const billingPeriodLabel = `${from}～${to}`;
        const isAdHoc = label === CLOSING.ONCE;

        const jobs = isAdHoc
            ? [{ adHoc: true, executionLabel: label }]
            : [{
                adHoc: false,
                executionLabel: label,
                periodStart: from,
                periodEnd: to,
                deliveryFrom: from,
                deliveryTo: to,
            }];

        return {
            invoiceDate: issueDate,
            closingDate: label,
            executionLabel: label,
            closingYm,
            billingFrom: from,
            billingTo: to,
            billingPeriodLabel,
            isAdHoc,
            jobs,
        };

    };

    InvoiceCalc.resolveBulkExecutionContext = ({ invoiceDate, executionLabel }) => {

        const targetDate = String(invoiceDate ?? '').trim();
        const label = normalizeClosingLabel(executionLabel);

        if (!targetDate) {
            throw new Error('請求日（invoice_date）を入力してください。');
        }

        if (!parseDateOnly(targetDate)) {
            throw new Error('請求日（invoice_date）を YYYY-MM-DD 形式で入力してください。');
        }

        if (!label) {
            throw new Error('締日（closing_date）を選択してください。');
        }

        const closingYm = formatClosingYmFromDate(targetDate);
        const jobs = InvoiceCalc.resolveBulkJobsForExecution(closingYm, label);
        const fetchPeriod = InvoiceCalc.resolveBulkFetchPeriodForExecution(closingYm, label);

        const enrichedJobs = jobs.map((job) => {

            if (job.adHoc) {
                return {
                    ...job,
                    deliveryFrom: '',
                    deliveryTo: targetDate,
                };
            }

            return {
                ...job,
                deliveryFrom: job.periodStart,
                deliveryTo: InvoiceCalc.resolveEffectiveDeliveryTo(job.periodEnd, targetDate),
            };

        });

        let fetchBillingTo = targetDate;

        if (fetchPeriod?.periodEnd) {
            fetchBillingTo = InvoiceCalc.resolveEffectiveDeliveryTo(fetchPeriod.periodEnd, targetDate);
        }

        const periodSummaries = enrichedJobs.map((job) => {

            if (job.adHoc) {
                return {
                    executionLabel: job.executionLabel,
                    billingPeriodLabel: '都度払い',
                    importPeriodLabel: `${targetDate} まで`,
                };
            }

            const importTo = job.deliveryTo;

            return {
                executionLabel: job.executionLabel,
                billingPeriodLabel: `${job.periodStart} ～ ${job.periodEnd}`,
                importPeriodLabel: `${job.deliveryFrom} ～ ${importTo}`,
            };

        });

        return {
            invoiceDate: targetDate,
            closingYm,
            executionLabel: label,
            jobs: enrichedJobs,
            fetchPeriod: fetchPeriod
                ? {
                    ...fetchPeriod,
                    periodEnd: fetchBillingTo,
                }
                : null,
            periodSummaries,
            billingPeriodLabel: periodSummaries.map((item) => item.billingPeriodLabel).join('\n'),
            importPeriodLabel: periodSummaries.map((item) => item.importPeriodLabel).join('\n'),
        };

    };

    InvoiceCalc.resolveBulkFetchPeriodForExecution = (closingYm, executionLabel) => {

        const { year, month } = parseClosingYm(closingYm);
        const label = normalizeClosingLabel(executionLabel);

        if (label === CLOSING.ONCE) {
            return null;
        }

        if (label === CLOSING.THREE) {
            return InvoiceCalc.resolveBulkMonthPeriod(closingYm);
        }

        const period = resolveStandardClosingPeriod(year, month, label);

        if (!period) {
            throw new Error(
                `締日（closing_date）が不正です。選択肢: ${CLOSING_OPTIONS.join(' / ')}`
            );
        }

        return {
            closingYm: `${year}-${pad2(month)}`,
            periodStart: period.periodStart,
            periodEnd: period.periodEnd,
        };

    };

    InvoiceCalc.fetchAllCustomers = async () => {

        const query = '$id > 0 order by $id asc';
        const records = [];
        const limit = 500;
        let offset = 0;

        while (true) {

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: InvoiceConfig.getAppId('CUSTOMER'),
                    query: `${query} limit ${limit} offset ${offset}`,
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

    const COMPANY_NAME_PREFIXES = [
        '株式会社',
        '有限会社',
        '合同会社',
        '合資会社',
        '合名会社',
        '一般社団法人',
        '一般財団法人',
        '（株）',
        '(株)',
        '㈱',
        '（有）',
        '(有)',
    ];

    const normalizeCustomerSearchText = (text) => {

        let normalized = String(text ?? '').trim().replace(/\s+/g, '');

        if (!normalized) {
            return '';
        }

        let changed = true;

        while (changed) {

            changed = false;

            COMPANY_NAME_PREFIXES.forEach((prefix) => {

                if (normalized.startsWith(prefix)) {
                    normalized = normalized.slice(prefix.length);
                    changed = true;
                }

                if (normalized.endsWith(prefix)) {
                    normalized = normalized.slice(0, -prefix.length);
                    changed = true;
                }

            });

        }

        return normalized;

    };

    const customerRecordMatchesKeyword = (record, rawKeyword, normalizedKeyword) => {

        const customerName = String(getFieldValue(record, CUSTOMER_FIELDS.customerName) ?? '');
        const customerCode = String(getFieldValue(record, CUSTOMER_FIELDS.customerCode) ?? '');

        if (rawKeyword && (customerName.includes(rawKeyword) || customerCode.includes(rawKeyword))) {
            return true;
        }

        if (!normalizedKeyword) {
            return false;
        }

        const normalizedName = normalizeCustomerSearchText(customerName);
        const normalizedCode = normalizeCustomerSearchText(customerCode);

        return normalizedName.includes(normalizedKeyword)
            || normalizedCode.includes(normalizedKeyword);

    };

    InvoiceCalc.searchCustomersByKeyword = async (keyword, { limit = 20 } = {}) => {

        const rawKeyword = String(keyword ?? '').trim();
        const normalizedKeyword = normalizeCustomerSearchText(rawKeyword);

        if (!rawKeyword) {
            return [];
        }

        const searchTerms = [...new Set(
            [rawKeyword, normalizedKeyword].filter((term) => term !== '')
        )];
        const conditions = searchTerms.flatMap((term) => {
            const escaped = escapeQueryValue(term);

            return [
                `${CUSTOMER_FIELDS.customerName} like "${escaped}"`,
                `${CUSTOMER_FIELDS.customerCode} like "${escaped}"`,
            ];
        });
        const queryLimit = Math.max(Number(limit) || 20, 20);
        const query = `(${conditions.join(' or ')}) order by ${CUSTOMER_FIELDS.customerCode} asc limit ${queryLimit}`;
        const response = await kintoneApi(
            kintone.api.url('/k/v1/records', true),
            'GET',
            {
                app: InvoiceConfig.getAppId('CUSTOMER'),
                query,
                fields: [
                    CUSTOMER_FIELDS.customerCode,
                    CUSTOMER_FIELDS.customerName,
                    CUSTOMER_FIELDS.closingDate,
                ],
            }
        );
        const recordMap = new Map();

        (response.records ?? []).forEach((record) => {

            const code = String(getFieldValue(record, CUSTOMER_FIELDS.customerCode) ?? '').trim();

            if (!code || recordMap.has(code)) {
                return;
            }

            if (!customerRecordMatchesKeyword(record, rawKeyword, normalizedKeyword)) {
                return;
            }

            recordMap.set(code, record);

        });

        return Array.from(recordMap.values()).slice(0, limit);

    };

    InvoiceCalc.fetchCustomerByCode = async (customerCode) => {

        const code = String(customerCode ?? '').trim();

        if (!code) {
            throw new Error('請求先コード（customer_code）を入力してください。');
        }

        const query = `${CUSTOMER_FIELDS.customerCode} = "${escapeQueryValue(code)}" limit 1`;
        const response = await kintoneApi(
            kintone.api.url('/k/v1/records', true),
            'GET',
            {
                app: InvoiceConfig.getAppId('CUSTOMER'),
                query,
                fields: [
                    CUSTOMER_FIELDS.customerCode,
                    CUSTOMER_FIELDS.customerName,
                    CUSTOMER_FIELDS.closingDate,
                ],
            }
        );

        if (response.records.length === 0) {
            throw new Error(`請求先コード ${code} の顧客が見つかりません。`);
        }

        return response.records[0];

    };

    InvoiceCalc.validateCustomerClosingDay = async (customerCode, executionLabel) => {

        const customer = await InvoiceCalc.fetchCustomerByCode(customerCode);
        const customerClosingDay = normalizeClosingLabel(
            getFieldValue(customer, CUSTOMER_FIELDS.closingDate)
        );
        const targets = InvoiceCalc.getExecutionTargetClosingDays(executionLabel).map(normalizeClosingLabel);

        if (!customerClosingDay) {
            throw new Error('顧客管理の締日（closing_date）が未設定です。');
        }

        if (!targets.includes(customerClosingDay)) {
            throw new Error(
                `この請求先は「${customerClosingDay}」のため、「${normalizeClosingLabel(executionLabel)}」処理の対象外です。`
            );
        }

        return {
            customer_code: getFieldValue(customer, CUSTOMER_FIELDS.customerCode),
            customer_name: getFieldValue(customer, CUSTOMER_FIELDS.customerName),
            closing_date: customerClosingDay,
        };

    };

    const isEmptyDeliveryDetailRow = (rowFields) => {

        const itemName = String(getFieldValue(rowFields, DELIVERY_DETAIL_FIELDS.itemName) ?? '').trim();

        if (itemName !== '') {
            return false;
        }

        if (toNumber(getFieldValue(rowFields, DELIVERY_DETAIL_FIELDS.qty)) !== 0) {
            return false;
        }

        if (toNumber(getFieldValue(rowFields, DELIVERY_DETAIL_FIELDS.amount)) !== 0) {
            return false;
        }

        return true;

    };

    InvoiceCalc.buildInvoiceDetails = (deliveryRecords) => {

        const details = [];
        const deliveryRecordIds = [];
        const deliveryNos = [];

        deliveryRecords.forEach((deliveryRecord) => {

            const deliveryId = Number(deliveryRecord.$id?.value);
            const deliveryNo = getFieldValue(deliveryRecord, DELIVERY_FIELDS.deliveryNo);

            if (!Number.isNaN(deliveryId)) {
                deliveryRecordIds.push(deliveryId);
            }

            if (deliveryNo) {
                deliveryNos.push(deliveryNo);
            }

            const table = deliveryRecord[DELIVERY_FIELDS.detailTable];
            const rows = Array.isArray(table?.value) ? table.value : [];

            rows.forEach((row) => {

                const rowFields = row?.value ?? {};

                if (isEmptyDeliveryDetailRow(rowFields)) {
                    return;
                }

                details.push(
                    InvoiceImport.buildInvoiceDetailFromDeliveryRow(deliveryRecord, rowFields)
                );

            });

        });

        return {
            details,
            deliveryRecordIds: [...new Set(deliveryRecordIds)],
            deliveryNos: [...new Set(deliveryNos)],
        };

    };

    InvoiceCalc.calculateSummary = (details) => {

        const subtotal = details.reduce((sum, detail) => sum + toNumber(detail.amount), 0);
        const qtyTotal = details.reduce((sum, detail) => sum + toNumber(detail.qty), 0);
        const tax = Math.round(subtotal * TAX_RATE);
        const total = subtotal + tax;

        return {
            item_count: details.length,
            qty_total: qtyTotal,
            subtotal,
            tax,
            total,
            count: details.length,
        };

    };

    InvoiceCalc.toInvoiceDetailFieldValue = (details) => ({
        value: (Array.isArray(details) ? details : []).map((detail) => ({
            value: {
                [INVOICE_DETAIL_FIELDS.deliveryNo]: { value: detail.delivery_no },
                [INVOICE_DETAIL_FIELDS.deliveryDate]: { value: detail.delivery_date },
                [INVOICE_DETAIL_FIELDS.manageNo]: { value: detail.manage_no },
                [INVOICE_DETAIL_FIELDS.clientName]: { value: detail.client_name },
                [INVOICE_DETAIL_FIELDS.kimonoType]: { value: detail.kimono_type },
                [INVOICE_DETAIL_FIELDS.kimonoSpec]: { value: detail.kimono_spec },
                [INVOICE_DETAIL_FIELDS.itemName]: { value: detail.item_name },
                [INVOICE_DETAIL_FIELDS.qty]: { value: detail.qty },
                [INVOICE_DETAIL_FIELDS.unitPrice]: { value: detail.unit_price },
                [INVOICE_DETAIL_FIELDS.amount]: { value: detail.amount },
                [INVOICE_DETAIL_FIELDS.slipNo]: { value: detail.slip_no },
                [INVOICE_DETAIL_FIELDS.inCharge]: { value: detail.in_charge },
            },
        })),
    });

    InvoiceCalc.getInvoiceInCharge = (invoiceRecord) => {

        const table = invoiceRecord?.[INVOICE_FIELDS.detailTable];
        const rows = Array.isArray(table?.value) ? table.value : [];

        for (const row of rows) {
            const value = String(
                getFieldValue(row?.value ?? {}, INVOICE_DETAIL_FIELDS.inCharge) ?? ''
            ).trim();

            if (value) {
                return value;
            }
        }

        return '';

    };

    InvoiceCalc.buildMonthlyInvoiceRecord = ({
        customerCode,
        customerName,
        closingYm,
        closingDate,
        billingFrom,
        billingTo,
        details,
        summary,
        invoiceDate,
        invoiceNo,
        dueDate,
        invoiceStatus,
    }) => {

        const total = toNumber(summary?.total);
        const carryOver = 0;
        const paymentAmount = 0;
        const balance = InvoiceCalc.calculateBalance(carryOver, total, paymentAmount);
        const billingFromValue = String(billingFrom ?? '').trim();
        const billingToValue = String(billingTo ?? '').trim();

        const record = {
            [INVOICE_FIELDS.customerCode]: { value: customerCode },
            [INVOICE_FIELDS.customerName]: { value: customerName },
            [INVOICE_FIELDS.closingYm]: { value: closingYm },
            [INVOICE_FIELDS.closingDate]: { value: closingDate },
            [INVOICE_FIELDS.detailTable]: InvoiceCalc.toInvoiceDetailFieldValue(details),
            [INVOICE_FIELDS.itemCount]: { value: summary.item_count },
            [INVOICE_FIELDS.qtyTotal]: { value: summary.qty_total },
            [INVOICE_FIELDS.subtotal]: { value: summary.subtotal },
            [INVOICE_FIELDS.tax]: { value: summary.tax },
            [INVOICE_FIELDS.total]: { value: total },
            [INVOICE_FIELDS.invoiceAmount]: { value: total },
            [INVOICE_FIELDS.invoiceDate]: { value: invoiceDate },
            [INVOICE_FIELDS.invoiceNo]: { value: invoiceNo },
            [INVOICE_FIELDS.carryOver]: { value: carryOver },
            [INVOICE_FIELDS.paymentAmount]: { value: paymentAmount },
            [INVOICE_FIELDS.balance]: { value: balance },
            [INVOICE_FIELDS.paymentStatus]: { value: total <= 0 ? '入金済' : PAYMENT_STATUS_UNPAID },
        };

        if (billingFromValue) {
            record[INVOICE_FIELDS.billingFrom] = { value: billingFromValue };
        }

        if (billingToValue) {
            record[INVOICE_FIELDS.billingTo] = { value: billingToValue };
        }

        const dueDateValue = String(dueDate ?? '').trim();

        if (dueDateValue) {
            record[INVOICE_FIELDS.dueDate] = { value: dueDateValue };
        }

        const invoiceStatusValue = String(
            invoiceStatus ?? InvoiceConfig.INVOICE_STATUS_CREATING ?? ''
        ).trim();

        if (invoiceStatusValue) {
            record[INVOICE_FIELDS.invoiceStatus] = { value: invoiceStatusValue };
        }

        return record;

    };

    InvoiceCalc.fetchCustomersByClosingDays = async (closingDays) => {

        const targets = [...new Set(
            (Array.isArray(closingDays) ? closingDays : [])
                .map((label) => normalizeClosingLabel(label))
                .filter((label) => label !== '')
        )];

        if (targets.length === 0) {
            return [];
        }

        const kintoneValues = await mapClosingLabelsToKintoneValues(targets);

        if (kintoneValues.length === 0) {
            return [];
        }

        const inClause = kintoneValues.map((label) => `"${escapeQueryValue(label)}"`).join(', ');
        const query = `${CUSTOMER_FIELDS.closingDate} in (${inClause}) order by ${CUSTOMER_FIELDS.customerCode} asc`;
        const records = [];
        const limit = 500;
        let offset = 0;

        while (true) {

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: InvoiceConfig.getAppId('CUSTOMER'),
                    query: `${query} limit ${limit} offset ${offset}`,
                    fields: [
                        CUSTOMER_FIELDS.customerCode,
                        CUSTOMER_FIELDS.customerName,
                        CUSTOMER_FIELDS.closingDate,
                    ],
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

    InvoiceCalc.groupDeliveriesByCustomerCode = (deliveryRecords) => {

        const groups = new Map();

        (Array.isArray(deliveryRecords) ? deliveryRecords : []).forEach((record) => {

            const code = String(getFieldValue(record, DELIVERY_FIELDS.customerCode) ?? '').trim();

            if (!code) {
                return;
            }

            if (!groups.has(code)) {
                groups.set(code, []);
            }

            groups.get(code).push(record);

        });

        return groups;

    };

    InvoiceCalc.calculateBalance = (carryOver, invoiceAmount, paymentAmount) => (
        toNumber(carryOver) + toNumber(invoiceAmount) - toNumber(paymentAmount)
    );

    const hasInvoiceDetails = (record) => {

        const table = record?.[INVOICE_FIELDS.detailTable];
        const rows = Array.isArray(table?.value) ? table.value : [];

        return rows.some((row) => {

            const rowFields = row?.value ?? {};
            const deliveryNo = String(getFieldValue(rowFields, INVOICE_DETAIL_FIELDS.deliveryNo) ?? '').trim();
            const itemName = String(getFieldValue(rowFields, INVOICE_DETAIL_FIELDS.itemName) ?? '').trim();

            return deliveryNo !== '' || itemName !== '';

        });

    };

    InvoiceCalc.isOpeningBalanceKindLabel = (label) => {

        const normalized = String(label ?? '').trim();

        if (!normalized) {
            return false;
        }

        if (InvoiceConfig.OPENING_BALANCE_KIND_LABELS.includes(normalized)) {
            return true;
        }

        return normalized.includes('開始残高');

    };

    InvoiceCalc.getInvoiceKindFromRecord = (record) => {

        const codes = [
            INVOICE_FIELDS.invoiceKind,
            ...(Array.isArray(InvoiceConfig.INVOICE_KIND_FIELD_CODES)
                ? InvoiceConfig.INVOICE_KIND_FIELD_CODES
                : []),
        ];

        const seen = new Set();

        for (let index = 0; index < codes.length; index += 1) {

            const code = String(codes[index] ?? '').trim();

            if (!code || seen.has(code)) {
                continue;
            }

            seen.add(code);

            if (!record?.[code]) {
                continue;
            }

            const value = String(getFieldValue(record, code) ?? '').trim();

            if (value) {
                return value;
            }

        }

        return '';

    };

    InvoiceCalc.isOpeningBalanceInvoice = (record) => {

        const {
            OPENING_BALANCE_REMARKS_MARKER,
            OPENING_BALANCE_DETAIL_ITEM_NAME,
        } = InvoiceConfig;

        const kind = InvoiceCalc.getInvoiceKindFromRecord(record);

        if (InvoiceCalc.isOpeningBalanceKindLabel(kind)) {
            return true;
        }

        const remarks = String(getFieldValue(record, INVOICE_FIELDS.remarks) ?? '').trim();

        if (remarks.includes(OPENING_BALANCE_REMARKS_MARKER)) {
            return true;
        }

        const table = record?.[INVOICE_FIELDS.detailTable];
        const rows = Array.isArray(table?.value) ? table.value : [];
        const meaningfulRows = rows.filter((row) => {

            const rowFields = row?.value ?? {};
            const deliveryNo = String(getFieldValue(rowFields, INVOICE_DETAIL_FIELDS.deliveryNo) ?? '').trim();
            const itemName = String(getFieldValue(rowFields, INVOICE_DETAIL_FIELDS.itemName) ?? '').trim();

            return deliveryNo !== '' || itemName !== '';

        });

        if (meaningfulRows.length === 0) {
            return false;
        }

        return meaningfulRows.every((row) => {

            const deliveryNo = String(
                getFieldValue(row?.value ?? {}, INVOICE_DETAIL_FIELDS.deliveryNo) ?? ''
            ).trim();

            return deliveryNo === '';

        }) && meaningfulRows.some((row) => {

            const itemName = String(
                getFieldValue(row?.value ?? {}, INVOICE_DETAIL_FIELDS.itemName) ?? ''
            ).trim();

            return itemName.includes(OPENING_BALANCE_DETAIL_ITEM_NAME)
                || itemName.includes('開始残高');

        });

    };

    InvoiceCalc.resolveOpeningBalanceAmount = (record) => {

        const invoiceAmount = toNumber(getFieldValue(record, INVOICE_FIELDS.invoiceAmount));
        const total = toNumber(getFieldValue(record, INVOICE_FIELDS.total));
        const subtotal = toNumber(getFieldValue(record, INVOICE_FIELDS.subtotal));

        if (invoiceAmount > 0) {
            return invoiceAmount;
        }

        if (total > 0) {
            return total;
        }

        return subtotal;

    };

    InvoiceCalc.validateInvoiceBeforeSave = (record) => {

        const errors = [];

        const customerCode = String(getFieldValue(record, INVOICE_FIELDS.customerCode) ?? '').trim();

        if (!customerCode) {
            errors.push(INVOICE_VALIDATION_MESSAGES.customerCode);
        }

        const customerName = String(getFieldValue(record, INVOICE_FIELDS.customerName) ?? '').trim();

        if (!customerName) {
            errors.push(INVOICE_VALIDATION_MESSAGES.customerName);
        }

        const invoiceDate = String(getFieldValue(record, INVOICE_FIELDS.invoiceDate) ?? '').trim();

        if (!invoiceDate) {
            errors.push(INVOICE_VALIDATION_MESSAGES.invoiceDate);
        }

        const closingDate = String(getFieldValue(record, INVOICE_FIELDS.closingDate) ?? '').trim();

        if (!closingDate) {
            errors.push(INVOICE_VALIDATION_MESSAGES.closingDate);
        }

        if (InvoiceCalc.isOpeningBalanceInvoice(record)) {

            if (InvoiceCalc.resolveOpeningBalanceAmount(record) <= 0) {
                errors.push('開始残高の請求金額（invoice_amount または total）を入力してください。');
            }

            return errors;

        }

        const carryForward = toNumber(getFieldValue(record, INVOICE_FIELDS.carryOver))
            - toNumber(getFieldValue(record, INVOICE_FIELDS.paymentAmount));
        const allowZeroSales = Math.abs(carryForward) > 0.0001
            && toNumber(getFieldValue(record, INVOICE_FIELDS.total)) === 0
            && toNumber(getFieldValue(record, INVOICE_FIELDS.invoiceAmount)) === 0;

        if (!allowZeroSales && !hasInvoiceDetails(record)) {
            errors.push(INVOICE_VALIDATION_MESSAGES.invoiceDetail);
        }

        if (!allowZeroSales && toNumber(getFieldValue(record, INVOICE_FIELDS.subtotal)) <= 0) {
            errors.push(INVOICE_VALIDATION_MESSAGES.subtotal);
        }

        if (!allowZeroSales && toNumber(getFieldValue(record, INVOICE_FIELDS.total)) <= 0) {
            errors.push(INVOICE_VALIDATION_MESSAGES.total);
        }

        return errors;

    };

    InvoiceCalc.buildInvoiceCompletion = async (record) => {

        if (InvoiceCalc.isOpeningBalanceInvoice(record)) {

            const amount = InvoiceCalc.resolveOpeningBalanceAmount(record);

            if (amount <= 0) {
                throw new Error('開始残高の請求金額が 0 です。');
            }

            const customerCode = String(getFieldValue(record, INVOICE_FIELDS.customerCode) ?? '').trim();

            if (!customerCode) {
                throw new Error('請求先コード（customer_code）を入力してください。');
            }

            const carryOver = toNumber(getFieldValue(record, INVOICE_FIELDS.carryOver));
            const paymentAmount = toNumber(getFieldValue(record, INVOICE_FIELDS.paymentAmount));
            const invoiceDate = formatToday();
            const balance = InvoiceCalc.calculateBalance(carryOver, amount, paymentAmount);
            const closingYm = formatClosingYmFromDate(invoiceDate);
            const completion = {
                [INVOICE_FIELDS.invoiceDate]: invoiceDate,
                [INVOICE_FIELDS.invoiceAmount]: amount,
                [INVOICE_FIELDS.balance]: balance,
                [INVOICE_FIELDS.closingYm]: closingYm,
            };
            const uninvoicedStatus = String(InvoiceConfig.INVOICE_STATUS_CREATING ?? '').trim();

            if (uninvoicedStatus) {
                completion[INVOICE_FIELDS.invoiceStatus] = uninvoicedStatus;
            }

            return completion;

        }

        const total = toNumber(getFieldValue(record, INVOICE_FIELDS.total));
        const carryForward = toNumber(getFieldValue(record, INVOICE_FIELDS.carryOver))
            - toNumber(getFieldValue(record, INVOICE_FIELDS.paymentAmount));
        const allowZeroSales = total === 0 && Math.abs(carryForward) > 0.0001;

        if (!allowZeroSales && !hasInvoiceDetails(record)) {
            throw new Error('請求明細がありません。先に「未請求データ取込」を実行してください。');
        }

        if (!allowZeroSales && total === 0) {
            throw new Error('税込合計（total）が 0 です。請求明細を確認してください。');
        }

        const customerCode = String(getFieldValue(record, INVOICE_FIELDS.customerCode) ?? '').trim();

        if (!customerCode) {
            throw new Error('請求先コード（customer_code）を入力してください。');
        }

        const carryOver = toNumber(getFieldValue(record, INVOICE_FIELDS.carryOver));
        const paymentAmount = toNumber(getFieldValue(record, INVOICE_FIELDS.paymentAmount));
        const invoiceDate = formatToday();
        const invoiceAmount = total;
        const balance = InvoiceCalc.calculateBalance(carryOver, invoiceAmount, paymentAmount);
        const closingYm = formatClosingYmFromDate(invoiceDate);
        const completion = {
            [INVOICE_FIELDS.invoiceDate]: invoiceDate,
            [INVOICE_FIELDS.invoiceAmount]: invoiceAmount,
            [INVOICE_FIELDS.balance]: balance,
            [INVOICE_FIELDS.closingYm]: closingYm,
        };
        const uninvoicedStatus = String(InvoiceConfig.INVOICE_STATUS_CREATING ?? '').trim();

        if (uninvoicedStatus) {
            completion[INVOICE_FIELDS.invoiceStatus] = uninvoicedStatus;
        }

        return completion;

    };

    InvoiceCalc.derivePaymentStatus = (totalPaid, invoiceAmount) => {

        const paid = toNumber(totalPaid);
        const amount = toNumber(invoiceAmount);

        if (paid <= 0) {
            return PAYMENT_STATUS_UNPAID;
        }

        if (paid >= amount) {
            return PAYMENT_STATUS_PAID;
        }

        return PAYMENT_STATUS_PARTIAL;

    };

    InvoiceCalc.calculatePaymentBalance = (invoiceAmount, paymentAmount) => (
        toNumber(invoiceAmount) - toNumber(paymentAmount)
    );

    InvoiceCalc.getTaxInclusiveInvoiceAmount = (recordOrInvoiceAmount, paymentAmountArg) => {

        if (recordOrInvoiceAmount && typeof recordOrInvoiceAmount === 'object') {
            const record = recordOrInvoiceAmount;
            const invoiceAmount = toNumber(getFieldValue(record, INVOICE_FIELDS.invoiceAmount));

            if (invoiceAmount !== 0) {
                return invoiceAmount;
            }

            return toNumber(getFieldValue(record, INVOICE_FIELDS.total));
        }

        return toNumber(recordOrInvoiceAmount);

    };

    InvoiceCalc.calculateAccountsReceivable = (recordOrInvoiceAmount, paymentAmount) => {

        const taxInclusiveAmount = InvoiceCalc.getTaxInclusiveInvoiceAmount(recordOrInvoiceAmount);
        const paidAmount = recordOrInvoiceAmount && typeof recordOrInvoiceAmount === 'object'
            ? toNumber(getFieldValue(recordOrInvoiceAmount, INVOICE_FIELDS.paymentAmount))
            : toNumber(paymentAmount);

        return taxInclusiveAmount - paidAmount;

    };

    InvoiceCalc.calculateOverdueDays = (dueDate, referenceDate) => {

        const due = parseDateOnly(dueDate);
        const reference = parseDateOnly(referenceDate || formatToday());

        if (!due || !reference) {
            return 0;
        }

        const diffMs = reference.getTime() - due.getTime();
        const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

        return diffDays > 0 ? diffDays : 0;

    };

    InvoiceCalc.deriveCollectionStatus = (accountsReceivable, paymentAmount) => {

        const receivable = toNumber(accountsReceivable);
        const paid = toNumber(paymentAmount);

        if (receivable <= 0) {
            return COLLECTION_STATUS_COLLECTED;
        }

        if (paid > 0) {
            return COLLECTION_STATUS_PARTIAL;
        }

        return COLLECTION_STATUS_UNCOLLECTED;

    };

    InvoiceCalc.computeReceivableDisplay = (record) => {

        const storedReceivable = getFieldValue(record, INVOICE_FIELDS.accountsReceivable);
        const storedOverdueDays = getFieldValue(record, INVOICE_FIELDS.overdueDays);
        const storedCollectionStatus = String(getFieldValue(record, INVOICE_FIELDS.collectionStatus) ?? '').trim();
        const paymentAmount = toNumber(getFieldValue(record, INVOICE_FIELDS.paymentAmount));
        const dueDate = getFieldValue(record, INVOICE_FIELDS.dueDate);

        const accountsReceivable = storedReceivable !== '' && storedReceivable !== null && storedReceivable !== undefined
            ? toNumber(storedReceivable)
            : InvoiceCalc.calculateAccountsReceivable(record);

        const overdueDays = storedOverdueDays !== '' && storedOverdueDays !== null && storedOverdueDays !== undefined
            ? toNumber(storedOverdueDays)
            : InvoiceCalc.calculateOverdueDays(dueDate);

        const collectionStatus = storedCollectionStatus
            || InvoiceCalc.deriveCollectionStatus(accountsReceivable, paymentAmount);

        return {
            accounts_receivable: accountsReceivable,
            overdue_days: overdueDays,
            collection_status: collectionStatus,
            last_payment_date: getFieldValue(record, INVOICE_FIELDS.lastPaymentDate),
        };

    };

    window.InvoiceCalc = InvoiceCalc;

})();
