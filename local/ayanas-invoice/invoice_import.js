(() => {
    'use strict';

    /**
     * AYANAS Invoice
     * invoice_import.js
     *
     * 未請求納品書の取込・検索・書き戻し補助。
     */

    const InvoiceImport = {};

    const {
        INVOICE_FLAG_VALUE,
        INVOICED_STATUS,
        UNINVOICED_STATUS,
        NO_DATA_MESSAGE,
        INVOICED_IMPORT_ERROR,
        INVOICE_NO_IMPORT_ERROR,
        DELIVERY_INVOICE_STATUS_UNINVOICED,
        DELIVERY_INVOICE_STATUS_INVOICED,
        CLOSING,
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
        escapeQueryValue,
        normalizeClosingLabel,
        formatClosingYmFromDate,
    } = InvoiceUtils;

    const allowsZeroSalesCarry = async ({ customerCode, billingFrom, billingTo, invoiceAmount }) => {

        if (typeof window.PaymentCreateV2?.computeInvoiceHeaderRefresh !== 'function') {
            return false;
        }

        const refresh = await window.PaymentCreateV2.computeInvoiceHeaderRefresh(customerCode, {
            billingFrom,
            billingTo,
            invoiceAmount: invoiceAmount ?? 0,
        });

        return typeof window.PaymentCreateV2.allowsZeroSalesInvoice === 'function'
            && window.PaymentCreateV2.allowsZeroSalesInvoice(refresh);

    };

    const resolveDeliveryDetailField = (rowFields, deliveryRecord, detailField, headerField) => {

        const rowValue = String(getFieldValue(rowFields, detailField) ?? '').trim();

        if (rowValue) {
            return rowValue;
        }

        return String(getFieldValue(deliveryRecord, headerField) ?? '').trim();

    };

    InvoiceImport.buildInvoiceDetailFromDeliveryRow = (deliveryRecord, rowFields) => ({

        delivery_no: getFieldValue(deliveryRecord, DELIVERY_FIELDS.deliveryNo),
        delivery_date: getFieldValue(deliveryRecord, DELIVERY_FIELDS.deliveryDate),
        manage_no: getFieldValue(rowFields, DELIVERY_DETAIL_FIELDS.manageNo),
        client_name: getFieldValue(rowFields, DELIVERY_DETAIL_FIELDS.clientName),
        kimono_type: getFieldValue(rowFields, DELIVERY_DETAIL_FIELDS.kimonoType),
        kimono_spec: getFieldValue(rowFields, DELIVERY_DETAIL_FIELDS.kimonoSpec),
        item_name: getFieldValue(rowFields, DELIVERY_DETAIL_FIELDS.itemName),
        qty: toNumber(getFieldValue(rowFields, DELIVERY_DETAIL_FIELDS.qty)),
        unit_price: toNumber(getFieldValue(rowFields, DELIVERY_DETAIL_FIELDS.unitPrice)),
        amount: toNumber(getFieldValue(rowFields, DELIVERY_DETAIL_FIELDS.amount)),
        slip_no: resolveDeliveryDetailField(
            rowFields,
            deliveryRecord,
            DELIVERY_DETAIL_FIELDS.slipNo,
            DELIVERY_FIELDS.slipNo
        ),
        in_charge: resolveDeliveryDetailField(
            rowFields,
            deliveryRecord,
            DELIVERY_DETAIL_FIELDS.inCharge,
            DELIVERY_FIELDS.inCharge
        ),

    });

    const isInvoicedDeliveryLegacy = (record) => {

        const flagValue = getFieldValue(record, DELIVERY_FIELDS.invoiceFlag);

        if (Array.isArray(flagValue)) {
            return flagValue.includes(INVOICE_FLAG_VALUE);
        }

        return String(flagValue) === INVOICE_FLAG_VALUE;

    };

    InvoiceImport.getDeliveryInvoiceStatus = (record) => {

        const status = String(getFieldValue(record, DELIVERY_FIELDS.invoiceStatus) ?? '').trim();

        if (status) {
            return status;
        }

        const billingStatus = String(getFieldValue(record, DELIVERY_FIELDS.billingStatus) ?? '').trim();

        if (billingStatus === DELIVERY_INVOICE_STATUS_INVOICED || billingStatus === INVOICED_STATUS) {
            return DELIVERY_INVOICE_STATUS_INVOICED;
        }

        if (billingStatus === DELIVERY_INVOICE_STATUS_UNINVOICED || billingStatus === UNINVOICED_STATUS) {
            return DELIVERY_INVOICE_STATUS_UNINVOICED;
        }

        if (isInvoicedDeliveryLegacy(record)) {
            return DELIVERY_INVOICE_STATUS_INVOICED;
        }

        return DELIVERY_INVOICE_STATUS_UNINVOICED;

    };

    const hasDeliveryInvoiceNo = (record) => (
        String(getFieldValue(record, DELIVERY_FIELDS.invoiceNo) ?? '').trim() !== ''
    );

    InvoiceImport.buildUninvoicedBillingStatusCondition = () => {

        const field = DELIVERY_FIELDS.invoiceStatus;
        const uninvoiced = DELIVERY_INVOICE_STATUS_UNINVOICED;

        return `${field} in ("${escapeQueryValue(uninvoiced)}")`;

    };

    InvoiceImport.buildDeliveryInvoicedUpdate = ({ status, invoiceNo = '', invoiceDate = '', updatedAt = '' }) => {

        const updateRecord = {
            [DELIVERY_FIELDS.invoiceStatus]: { value: status },
            [DELIVERY_FIELDS.invoiceNo]: { value: invoiceNo },
        };

        if (invoiceDate) {
            updateRecord[DELIVERY_FIELDS.invoiceDate] = { value: invoiceDate };
        }

        if (InvoiceConfig.DELIVERY_INCLUDE_BILLING_STATUS_ON_UPDATE) {
            updateRecord[DELIVERY_FIELDS.billingStatus] = { value: status };
        }

        if (updatedAt) {
            updateRecord[DELIVERY_FIELDS.updatedAt] = { value: updatedAt };
        }

        return updateRecord;

    };

    InvoiceImport.isImportableDelivery = (record) => {

        if (InvoiceImport.getDeliveryInvoiceStatus(record) !== DELIVERY_INVOICE_STATUS_UNINVOICED) {
            return false;
        }

        return !hasDeliveryInvoiceNo(record);

    };

    const assertDeliveriesImportable = (deliveries) => {

        const records = Array.isArray(deliveries) ? deliveries : [];

        if (records.some((record) => InvoiceImport.getDeliveryInvoiceStatus(record) === DELIVERY_INVOICE_STATUS_INVOICED)) {
            throw new Error(INVOICED_IMPORT_ERROR);
        }

        if (records.some((record) => hasDeliveryInvoiceNo(record))) {
            throw new Error(INVOICE_NO_IMPORT_ERROR);
        }

        const blocked = records.filter((record) => !InvoiceImport.isImportableDelivery(record));

        if (blocked.length > 0) {
            throw new Error(INVOICED_IMPORT_ERROR);
        }

    };

    InvoiceImport.fetchUninvoicedDeliveries = async ({
        customerCode,
        billingFrom,
        billingTo,
        singleDelivery = false,
    }) => {

        const code = String(customerCode ?? '').trim();
        const from = String(billingFrom ?? '').trim();
        const to = String(billingTo ?? '').trim();

        if (!code) {
            throw new Error('請求先コード（customer_code）を入力してください。');
        }

        const conditions = [
            `${DELIVERY_FIELDS.customerCode} = "${escapeQueryValue(code)}"`,
            InvoiceImport.buildUninvoicedBillingStatusCondition(),
        ];

        if (from && to) {
            if (from > to) {
                throw new Error('請求対象期間が不正です。billing_from は billing_to 以前の日付にしてください。');
            }

            conditions.push(
                `${DELIVERY_FIELDS.deliveryDate} >= "${escapeQueryValue(from)}"`,
                `${DELIVERY_FIELDS.deliveryDate} <= "${escapeQueryValue(to)}"`
            );
        } else if (!singleDelivery) {
            throw new Error('請求対象期間（billing_from / billing_to）を入力してください。');
        }

        const query = `${conditions.join(' and ')} order by ${DELIVERY_FIELDS.deliveryDate} asc, ${DELIVERY_FIELDS.deliveryNo} asc`;

        const records = [];
        const limit = 500;
        let offset = 0;

        while (true) {

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: InvoiceConfig.getAppId('DELIVERY'),
                    query: `${query} limit ${limit} offset ${offset}`,
                }
            );

            records.push(...response.records);

            if (response.records.length < limit) {
                break;
            }

            offset += limit;

        }

        const deliveries = records.filter((record) => InvoiceImport.isImportableDelivery(record));

        assertDeliveriesImportable(deliveries);

        if (singleDelivery && deliveries.length > 1) {
            return [deliveries[0]];
        }

        return deliveries;

    };

    InvoiceImport.fetchDeliveriesByDateRange = async ({ billingFrom, billingTo }) => {

        const from = String(billingFrom ?? '').trim();
        const to = String(billingTo ?? '').trim();

        if (!from || !to) {
            throw new Error('請求対象期間（billing_from / billing_to）を入力してください。');
        }

        if (from > to) {
            throw new Error('請求対象期間が不正です。billing_from は billing_to 以前の日付にしてください。');
        }

        const query = [
            `${DELIVERY_FIELDS.deliveryDate} >= "${escapeQueryValue(from)}"`,
            `${DELIVERY_FIELDS.deliveryDate} <= "${escapeQueryValue(to)}"`,
        ].join(' and ') + ' order by $id asc';

        console.log('[AYANAS Invoice] fetchDeliveriesByDateRange query:', query);

        const records = [];
        const limit = 500;
        let offset = 0;

        while (true) {

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: InvoiceConfig.getAppId('DELIVERY'),
                    query: `${query} limit ${limit} offset ${offset}`,
                }
            );

            records.push(...response.records);

            if (response.records.length < limit) {
                break;
            }

            offset += limit;

        }

        return records.filter((record) => InvoiceImport.isImportableDelivery(record));

    };

    InvoiceImport.fetchAllUninvoicedDeliveries = async () => {

        const query = `${InvoiceImport.buildUninvoicedBillingStatusCondition()}`
            + ` order by ${DELIVERY_FIELDS.customerCode} asc, ${DELIVERY_FIELDS.deliveryDate} asc, ${DELIVERY_FIELDS.deliveryNo} asc`;

        const records = [];
        const limit = 500;
        let offset = 0;

        while (true) {

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: InvoiceConfig.getAppId('DELIVERY'),
                    query: `${query} limit ${limit} offset ${offset}`,
                }
            );

            records.push(...response.records);

            if (response.records.length < limit) {
                break;
            }

            offset += limit;

        }

        return records.filter((record) => InvoiceImport.isImportableDelivery(record));

    };

    InvoiceImport.fetchAllUninvoicedDeliveriesInPeriod = async ({ billingFrom, billingTo }) => {

        const from = String(billingFrom ?? '').trim();
        const to = String(billingTo ?? '').trim();

        if (!from || !to) {
            throw new Error('請求対象期間（billing_from / billing_to）を入力してください。');
        }

        if (from > to) {
            throw new Error('請求対象期間が不正です。billing_from は billing_to 以前の日付にしてください。');
        }

        const conditions = [
            InvoiceImport.buildUninvoicedBillingStatusCondition(),
            `${DELIVERY_FIELDS.deliveryDate} >= "${escapeQueryValue(from)}"`,
            `${DELIVERY_FIELDS.deliveryDate} <= "${escapeQueryValue(to)}"`,
        ];

        const query = `${conditions.join(' and ')} order by ${DELIVERY_FIELDS.customerCode} asc, ${DELIVERY_FIELDS.deliveryDate} asc, ${DELIVERY_FIELDS.deliveryNo} asc`;

        const records = [];
        const limit = 500;
        let offset = 0;

        while (true) {

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: InvoiceConfig.getAppId('DELIVERY'),
                    query: `${query} limit ${limit} offset ${offset}`,
                }
            );

            records.push(...response.records);

            if (response.records.length < limit) {
                break;
            }

            offset += limit;

        }

        const deliveries = records.filter((record) => InvoiceImport.isImportableDelivery(record));

        assertDeliveriesImportable(deliveries);

        return deliveries;

    };

    InvoiceImport.fetchDeliveries = async ({ closingYm, closingDate, customerCode }) => {

        const code = String(customerCode ?? '').trim();

        if (!code) {
            throw new Error('請求先コード（customer_code）を入力してください。');
        }

        const customer = await InvoiceCalc.fetchCustomerByCode(code);
        const customerClosingDay = normalizeClosingLabel(
            getFieldValue(customer, CUSTOMER_FIELDS.closingDate)
        );
        const period = InvoiceCalc.resolveClosingPeriod(closingYm, closingDate, customerClosingDay);

        await InvoiceCalc.validateCustomerClosingDay(code, closingDate);

        const conditions = [
            `${DELIVERY_FIELDS.customerCode} = "${escapeQueryValue(code)}"`,
            InvoiceImport.buildUninvoicedBillingStatusCondition(),
        ];

        if (!period.adHoc) {
            conditions.push(
                `${DELIVERY_FIELDS.deliveryDate} >= "${escapeQueryValue(period.periodStart)}"`,
                `${DELIVERY_FIELDS.deliveryDate} <= "${escapeQueryValue(period.periodEnd)}"`
            );
        }

        const query = `${conditions.join(' and ')} order by ${DELIVERY_FIELDS.deliveryDate} asc, ${DELIVERY_FIELDS.deliveryNo} asc`;

        const records = [];
        const limit = 500;
        let offset = 0;

        while (true) {

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: InvoiceConfig.getAppId('DELIVERY'),
                    query: `${query} limit ${limit} offset ${offset}`,
                }
            );

            records.push(...response.records);

            if (response.records.length < limit) {
                break;
            }

            offset += limit;

        }

        const deliveries = records.filter((record) => InvoiceImport.isImportableDelivery(record));

        assertDeliveriesImportable(deliveries);

        if (period.singleDelivery && deliveries.length > 1) {
            return [deliveries[0]];
        }

        return deliveries;

    };

    InvoiceImport.resolveImportContext = async ({
        customerCode,
        closingYm,
        closingDate,
        billingFrom,
        billingTo,
        invoiceDate,
    }) => {

        const code = String(customerCode ?? '').trim();

        if (!code) {
            throw new Error('請求先コード（customer_code）を入力してください。');
        }

        const customer = await InvoiceCalc.fetchCustomerByCode(code);
        const customerName = getFieldValue(customer, CUSTOMER_FIELDS.customerName);
        const customerClosingDay = normalizeClosingLabel(
            getFieldValue(customer, CUSTOMER_FIELDS.closingDate)
        );

        if (!customerClosingDay) {
            throw new Error('顧客管理の締日（closing_date）が未設定です。');
        }

        let ym = String(closingYm ?? '').trim();

        if (!ym && invoiceDate) {
            try {
                ym = formatClosingYmFromDate(invoiceDate);
            } catch (error) {
                // invoice_date 未設定時は closing_ym を必須とする
            }
        }

        let execLabel = normalizeClosingLabel(closingDate);
        const fromInput = String(billingFrom ?? '').trim();
        const toInput = String(billingTo ?? '').trim();

        if (ym && !execLabel) {
            if (customerClosingDay === CLOSING.THREE) {
                throw new Error(`${CLOSING.THREE}の請求先です。締日（closing_date）を選択してください。`);
            }

            execLabel = customerClosingDay;
        }

        if (ym && execLabel) {
            const period = InvoiceCalc.resolveClosingPeriod(ym, execLabel, customerClosingDay);

            await InvoiceCalc.validateCustomerClosingDay(code, execLabel);

            return {
                customerName,
                closingYm: period.closingYm,
                closingDate: execLabel,
                billingFrom: period.periodStart || '',
                billingTo: period.periodEnd || '',
                singleDelivery: period.singleDelivery,
                periodLabel: period.adHoc
                    ? `${period.executionLabel}（納品書1件）`
                    : `${period.periodStart} ～ ${period.periodEnd}`,
            };
        }

        if (fromInput && toInput) {
            if (fromInput > toInput) {
                throw new Error('請求対象期間が不正です。billing_from は billing_to 以前の日付にしてください。');
            }

            return {
                customerName,
                closingYm: ym,
                closingDate: execLabel,
                billingFrom: fromInput,
                billingTo: toInput,
                singleDelivery: customerClosingDay === CLOSING.ONCE,
                periodLabel: `${fromInput} ～ ${toInput}`,
            };
        }

        throw new Error('請求締年月（closing_ym）を入力してください。');

    };

    InvoiceImport.fetchDeliveryRecordsByNos = async ({ customerCode, deliveryNos }) => {

        const code = String(customerCode ?? '').trim();
        const uniqueNos = [...new Set(
            deliveryNos
                .map((no) => String(no ?? '').trim())
                .filter((no) => no !== '')
        )];

        if (!code || uniqueNos.length === 0) {
            return [];
        }

        const deliveries = [];
        const chunkSize = 100;

        for (let index = 0; index < uniqueNos.length; index += chunkSize) {

            const chunk = uniqueNos.slice(index, index + chunkSize);
            const inClause = chunk.map((no) => `"${escapeQueryValue(no)}"`).join(', ');
            const query = [
                `${DELIVERY_FIELDS.customerCode} = "${escapeQueryValue(code)}"`,
                `${DELIVERY_FIELDS.deliveryNo} in (${inClause})`,
            ].join(' and ')
                + ` order by ${DELIVERY_FIELDS.deliveryDate} asc, ${DELIVERY_FIELDS.deliveryNo} asc`;

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: InvoiceConfig.getAppId('DELIVERY'),
                    query,
                }
            );

            deliveries.push(...response.records);

        }

        return deliveries;

    };

    /**
     * 請求書再作成: 既存明細の納品番号を再取得し、期間内の未請求分を追加する。
     */
    InvoiceImport.importDataForRecreate = async (record) => {

        const customerCode = String(getFieldValue(record, INVOICE_FIELDS.customerCode) ?? '').trim();

        if (!customerCode) {
            throw new Error('請求先コード（customer_code）が未設定です。');
        }

        const billingFrom = String(getFieldValue(record, INVOICE_FIELDS.billingFrom) ?? '').trim();
        const billingTo = String(getFieldValue(record, INVOICE_FIELDS.billingTo) ?? '').trim();
        const existingNos = InvoiceImport.collectDeliveryNosFromRecord(record);

        const deliveryMap = new Map();

        if (existingNos.length > 0) {

            const linked = await InvoiceImport.fetchDeliveryRecordsByNos({
                customerCode,
                deliveryNos: existingNos,
            });

            linked.forEach((deliveryRecord) => {

                const deliveryNo = String(getFieldValue(deliveryRecord, DELIVERY_FIELDS.deliveryNo) ?? '').trim();

                if (deliveryNo) {
                    deliveryMap.set(deliveryNo, deliveryRecord);
                }

            });

        }

        try {

            const context = await InvoiceImport.resolveImportContext({
                customerCode,
                closingYm: getFieldValue(record, INVOICE_FIELDS.closingYm),
                closingDate: getFieldValue(record, INVOICE_FIELDS.closingDate),
                billingFrom,
                billingTo,
                invoiceDate: getFieldValue(record, INVOICE_FIELDS.invoiceDate),
            });

            const extra = await InvoiceImport.fetchUninvoicedDeliveries({
                customerCode,
                billingFrom: context.billingFrom,
                billingTo: context.billingTo,
                singleDelivery: context.singleDelivery,
            });

            extra.forEach((deliveryRecord) => {

                const deliveryNo = String(getFieldValue(deliveryRecord, DELIVERY_FIELDS.deliveryNo) ?? '').trim();

                if (deliveryNo && !deliveryMap.has(deliveryNo)) {
                    deliveryMap.set(deliveryNo, deliveryRecord);
                }

            });

        } catch (error) {

            if (deliveryMap.size === 0) {
                throw error;
            }

        }

        const deliveries = [...deliveryMap.values()];

        if (deliveries.length === 0) {
            const allowed = await allowsZeroSalesCarry({
                customerCode,
                billingFrom,
                billingTo,
                invoiceAmount: 0,
            });

            if (!allowed) {
                throw new Error(NO_DATA_MESSAGE);
            }

            return {
                details: [],
                summary: InvoiceCalc.calculateSummary([]),
                deliveryRecordIds: [],
                deliveryNos: [],
                deliveryCount: 0,
                zeroSalesCarry: true,
            };
        }

        const { details, deliveryRecordIds, deliveryNos } = InvoiceCalc.buildInvoiceDetails(deliveries);
        const summary = InvoiceCalc.calculateSummary(details);

        if (details.length === 0) {
            throw new Error(NO_DATA_MESSAGE);
        }

        return {
            details,
            summary,
            deliveryRecordIds,
            deliveryNos,
            deliveryCount: deliveries.length,
        };

    };

    InvoiceImport.importUninvoicedData = async ({
        customerCode,
        closingYm,
        closingDate,
        billingFrom,
        billingTo,
        invoiceDate,
    }) => {

        const context = await InvoiceImport.resolveImportContext({
            customerCode,
            closingYm,
            closingDate,
            billingFrom,
            billingTo,
            invoiceDate,
        });

        const deliveries = await InvoiceImport.fetchUninvoicedDeliveries({
            customerCode,
            billingFrom: context.billingFrom,
            billingTo: context.billingTo,
            singleDelivery: context.singleDelivery,
        });

        const { details, deliveryRecordIds, deliveryNos } = InvoiceCalc.buildInvoiceDetails(deliveries);
        const summary = InvoiceCalc.calculateSummary(details);

        if (deliveries.length === 0 || details.length === 0) {
            const allowed = await allowsZeroSalesCarry({
                customerCode,
                billingFrom: context.billingFrom,
                billingTo: context.billingTo,
                invoiceAmount: 0,
            });

            if (!allowed) {
                throw new Error(NO_DATA_MESSAGE);
            }

            return {
                header: {
                    customer_code: customerCode,
                    customer_name: context.customerName,
                    closing_ym: context.closingYm,
                    closing_date: await InvoiceCalc.resolveLiveSavedClosingDate(context.closingDate),
                    billing_from: context.billingFrom,
                    billing_to: context.billingTo,
                    period_label: context.periodLabel,
                },
                details: [],
                summary: InvoiceCalc.calculateSummary([]),
                deliveryRecordIds: [],
                deliveryNos: [],
                deliveryCount: 0,
                zeroSalesCarry: true,
            };
        }

        console.log('[AYANAS Invoice] 未請求データ取込');
        console.log('取得件数:', summary.item_count);
        console.log('subtotal:', summary.subtotal);
        console.log('tax:', summary.tax);
        console.log('total:', summary.total);

        return {
            header: {
                customer_code: customerCode,
                customer_name: context.customerName,
                closing_ym: context.closingYm,
                closing_date: await InvoiceCalc.resolveLiveSavedClosingDate(context.closingDate),
                billing_from: context.billingFrom,
                billing_to: context.billingTo,
                period_label: context.periodLabel,
            },
            details,
            summary,
            deliveryRecordIds,
            deliveryNos,
            deliveryCount: deliveries.length,
        };

    };

    InvoiceImport.buildInvoiceData = async ({ closingYm, closingDate, customerCode }) => {

        const customer = await InvoiceCalc.validateCustomerClosingDay(customerCode, closingDate);
        const period = InvoiceCalc.resolveClosingPeriod(
            closingYm,
            closingDate,
            customer.closing_date
        );
        const deliveries = await InvoiceImport.fetchDeliveries({
            closingYm: period.closingYm,
            closingDate,
            customerCode,
        });

        const periodLabel = period.adHoc
            ? `${period.executionLabel}（納品書1件）`
            : `${period.periodStart} ～ ${period.periodEnd}`;

        if (deliveries.length === 0) {
            throw new Error(`対象の未請求納品書が見つかりません。（${periodLabel}）`);
        }

        const { details, deliveryRecordIds, deliveryNos } = InvoiceCalc.buildInvoiceDetails(deliveries);
        const summary = InvoiceCalc.calculateSummary(details);

        if (details.length === 0) {
            throw new Error('請求対象の明細がありません。');
        }

        return {
            header: {
                closing_date: await InvoiceCalc.resolveLiveSavedClosingDate(closingDate),
                closing_ym: period.closingYm,
                customer_code: customerCode,
                customer_name: customer.customer_name,
                billing_from: period.periodStart,
                billing_to: period.periodEnd,
                period_start: period.periodStart,
                period_end: period.periodEnd,
                period_label: periodLabel,
            },
            details,
            summary,
            deliveryRecordIds,
            deliveryNos,
            deliveryCount: deliveries.length,
        };

    };

    InvoiceImport.collectDeliveryNosFromRecord = (record) => {

        const table = record?.[INVOICE_FIELDS.detailTable];
        const rows = Array.isArray(table?.value) ? table.value : [];
        const nos = [];

        rows.forEach((row) => {

            const deliveryNo = String(
                getFieldValue(row?.value, INVOICE_DETAIL_FIELDS.deliveryNo) ?? ''
            ).trim();

            if (deliveryNo) {
                nos.push(deliveryNo);
            }

        });

        return [...new Set(nos)];

    };

    InvoiceImport.fetchDeliveryIdsByNos = async (deliveryNos) => {

        const uniqueNos = [...new Set(
            deliveryNos
                .map((no) => String(no ?? '').trim())
                .filter((no) => no !== '')
        )];

        if (uniqueNos.length === 0) {
            return [];
        }

        const ids = [];
        const chunkSize = 100;

        for (let index = 0; index < uniqueNos.length; index += chunkSize) {

            const chunk = uniqueNos.slice(index, index + chunkSize);
            const inClause = chunk.map((no) => `"${escapeQueryValue(no)}"`).join(', ');
            const query = `${DELIVERY_FIELDS.deliveryNo} in (${inClause})`;

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: InvoiceConfig.getAppId('DELIVERY'),
                    query,
                    fields: ['$id', DELIVERY_FIELDS.deliveryNo],
                }
            );

            response.records.forEach((record) => {

                const id = Number(record.$id?.value);

                if (!Number.isNaN(id)) {
                    ids.push(id);
                }

            });

        }

        return [...new Set(ids)];

    };

    InvoiceImport.resolveDeliveryIdsForRecord = async (record, fallbackIds = []) => {

        if (fallbackIds.length > 0) {
            return fallbackIds;
        }

        const deliveryNos = InvoiceImport.collectDeliveryNosFromRecord(record);

        return InvoiceImport.fetchDeliveryIdsByNos(deliveryNos);

    };

    InvoiceImport.fetchDeliveryMapByNos = async (deliveryNos) => {

        const uniqueNos = [...new Set(
            deliveryNos
                .map((no) => String(no ?? '').trim())
                .filter((no) => no !== '')
        )];

        const deliveryMap = new Map();
        const chunkSize = 100;

        for (let index = 0; index < uniqueNos.length; index += chunkSize) {

            const chunk = uniqueNos.slice(index, index + chunkSize);
            const inClause = chunk.map((no) => `"${escapeQueryValue(no)}"`).join(', ');
            const query = `${DELIVERY_FIELDS.deliveryNo} in (${inClause})`;

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: InvoiceConfig.getAppId('DELIVERY'),
                    query,
                    fields: [
                        '$id',
                        DELIVERY_FIELDS.deliveryNo,
                        DELIVERY_FIELDS.invoiceStatus,
                        DELIVERY_FIELDS.invoiceNo,
                    ],
                }
            );

            response.records.forEach((record) => {

                const deliveryNo = String(getFieldValue(record, DELIVERY_FIELDS.deliveryNo) ?? '').trim();
                const id = Number(record.$id?.value);

                if (deliveryNo && !Number.isNaN(id)) {
                    deliveryMap.set(deliveryNo, record);
                }

            });

        }

        const notFoundNos = uniqueNos.filter((no) => !deliveryMap.has(no));

        return {
            deliveryMap,
            notFoundNos,
        };

    };

    InvoiceImport.markDeliveriesAsInvoiced = async (deliveryRecordIds) => {

        const uniqueIds = [...new Set(
            deliveryRecordIds
                .map((id) => Number(id))
                .filter((id) => !Number.isNaN(id) && id > 0)
        )];

        if (uniqueIds.length === 0) {
            return 0;
        }

        const chunkSize = 100;
        let updatedCount = 0;

        for (let index = 0; index < uniqueIds.length; index += chunkSize) {

            const chunk = uniqueIds.slice(index, index + chunkSize);
            const records = chunk.map((id) => ({
                id,
                record: {
                    [DELIVERY_FIELDS.invoiceStatus]: { value: DELIVERY_INVOICE_STATUS_INVOICED },
                    [DELIVERY_FIELDS.invoiceNo]: { value: '' },
                },
            }));

            await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'PUT',
                {
                    app: InvoiceConfig.getAppId('DELIVERY'),
                    records,
                }
            );

            updatedCount += chunk.length;

        }

        return updatedCount;

    };

    window.InvoiceImport = InvoiceImport;

})();
