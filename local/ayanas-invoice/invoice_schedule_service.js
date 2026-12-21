(() => {
    'use strict';

    /**
     * 請求予定一覧 — App19/21/35 読み取り試算（既存 InvoiceCreate ロジックを呼び出すのみ）
     */

    const InvoiceScheduleService = {};

    const {
        INVOICE_FIELDS,
        INVOICE_STATUS_CONFIRMED,
        INVOICE_STATUS_CREATING,
        INVOICE_STATUS_CANCELLED,
    } = InvoiceConfig;

    const { kintoneApi, getFieldValue, toNumber, escapeQueryValue, normalizeClosingLabel } = InvoiceUtils;

    const PAYMENT_V2 = {
        paymentRecordStatus: 'payment_record_status',
        allocationTable: 'payment_allocation',
        invoiceNo: 'invoice_no',
        cashAllocation: 'cash_allocation',
        feeAllocation: 'fee_allocation',
        discountAllocation: 'discount_allocation',
    };

    const RECORD_STATUS_CANCEL = '取消';

    const fetchAllRecords = async (appId, query, fields = null) => {

        const records = [];
        let offset = 0;
        const limit = 500;

        while (true) {

            const params = {
                app: appId,
                query: `${query} limit ${limit} offset ${offset}`,
            };

            if (fields) {
                params.fields = fields;
            }

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                params
            );

            records.push(...response.records);

            if (response.records.length < limit) {
                break;
            }

            offset += limit;

        }

        return records;

    };

    const getBillingTarget = (invoiceRecord) => {

        if (typeof window.PaymentCreateV2?.getBillingTarget === 'function') {
            return window.PaymentCreateV2.getBillingTarget(invoiceRecord);
        }

        return InvoiceCalc.getTaxInclusiveInvoiceAmount(invoiceRecord);

    };

    const buildBilledStatusQuery = () => {
        const status = String(INVOICE_STATUS_CONFIRMED ?? '').trim();
        return `${INVOICE_FIELDS.invoiceStatus} in ("${escapeQueryValue(status)}")`;
    };

    InvoiceScheduleService.fetchAllBilledInvoices = async () => {

        const query = [
            buildBilledStatusQuery(),
        ].join(' and ')
            + ` order by ${INVOICE_FIELDS.invoiceDate} asc, ${INVOICE_FIELDS.invoiceNo} asc`;

        const fields = [
            '$id',
            INVOICE_FIELDS.customerCode,
            INVOICE_FIELDS.customerName,
            INVOICE_FIELDS.invoiceNo,
            INVOICE_FIELDS.invoiceDate,
            INVOICE_FIELDS.invoiceAmount,
            INVOICE_FIELDS.total,
            INVOICE_FIELDS.billingFrom,
            INVOICE_FIELDS.billingTo,
        ];

        return fetchAllRecords(InvoiceConfig.getAppId('INVOICE'), query, fields);

    };

    InvoiceScheduleService.fetchPeriodInvoices = async (billingFrom, billingTo) => {

        const from = String(billingFrom ?? '').trim();
        const to = String(billingTo ?? '').trim();
        const creating = String(INVOICE_STATUS_CREATING ?? '').trim();
        const confirmed = String(INVOICE_STATUS_CONFIRMED ?? '').trim();
        const statuses = [creating, confirmed].filter(Boolean)
            .map((status) => `"${escapeQueryValue(status)}"`)
            .join(', ');

        if (!from || !to || !statuses) {
            return [];
        }

        const query = [
            `${INVOICE_FIELDS.billingFrom} = "${escapeQueryValue(from)}"`,
            `${INVOICE_FIELDS.billingTo} = "${escapeQueryValue(to)}"`,
            `${INVOICE_FIELDS.invoiceStatus} in (${statuses})`,
        ].join(' and ')
            + ' order by レコード番号 asc';

        const fields = [
            '$id',
            INVOICE_FIELDS.customerCode,
            INVOICE_FIELDS.invoiceNo,
            INVOICE_FIELDS.billingFrom,
            INVOICE_FIELDS.billingTo,
            INVOICE_FIELDS.invoiceStatus,
        ];

        return fetchAllRecords(InvoiceConfig.getAppId('INVOICE'), query, fields);

    };

    InvoiceScheduleService.fetchAllActivePaymentRecords = async () => {

        if (typeof window.PaymentCreateV2?.fetchAllActivePaymentRecords === 'function') {
            return window.PaymentCreateV2.fetchAllActivePaymentRecords();
        }

        const appId = InvoiceConfig.getAppId('PAYMENT');
        const fields = [
            '$id',
            PAYMENT_V2.paymentRecordStatus,
            PAYMENT_V2.allocationTable,
        ];

        const records = await fetchAllRecords(appId, 'order by レコード番号 asc', fields);

        return records.filter((record) => (
            String(getFieldValue(record, PAYMENT_V2.paymentRecordStatus) || '有効').trim()
            !== RECORD_STATUS_CANCEL
        ));

    };

    InvoiceScheduleService.buildPaymentTotalsByInvoiceNo = (paymentRecords) => {

        const map = new Map();

        paymentRecords.forEach((paymentRecord) => {

            const table = paymentRecord[PAYMENT_V2.allocationTable];
            const rows = Array.isArray(table?.value) ? table.value : [];

            rows.forEach((row) => {

                const invoiceNo = String(row?.value?.[PAYMENT_V2.invoiceNo]?.value ?? '').trim();

                if (!invoiceNo) {
                    return;
                }

                const prev = map.get(invoiceNo) ?? { cash: 0, fee: 0, discount: 0 };
                prev.cash += toNumber(row?.value?.[PAYMENT_V2.cashAllocation]?.value);
                prev.fee += toNumber(row?.value?.[PAYMENT_V2.feeAllocation]?.value);
                prev.discount += toNumber(row?.value?.[PAYMENT_V2.discountAllocation]?.value);
                map.set(invoiceNo, prev);

            });

        });

        return map;

    };

    const sumSettled = (totals) => (
        toNumber(totals?.cash) + toNumber(totals?.fee) + toNumber(totals?.discount)
    );

    InvoiceScheduleService.computeOpenBalance = (invoiceRecord, paymentTotalsByInvoiceNo) => {

        const invoiceNo = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo)).trim();
        const target = getBillingTarget(invoiceRecord);
        const totals = paymentTotalsByInvoiceNo.get(invoiceNo) ?? { cash: 0, fee: 0, discount: 0 };

        return Math.max(target - sumSettled(totals), 0);

    };

    InvoiceScheduleService.indexBilledInvoicesByCustomer = (billedInvoices) => {

        const map = new Map();

        billedInvoices.forEach((invoiceRecord) => {

            const code = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.customerCode)).trim();

            if (!code) {
                return;
            }

            if (!map.has(code)) {
                map.set(code, []);
            }

            map.get(code).push(invoiceRecord);

        });

        map.forEach((list) => {

            list.sort((a, b) => {

                const dateA = String(getFieldValue(a, INVOICE_FIELDS.invoiceDate)).trim();
                const dateB = String(getFieldValue(b, INVOICE_FIELDS.invoiceDate)).trim();

                if (dateA !== dateB) {
                    return dateB.localeCompare(dateA);
                }

                const noA = String(getFieldValue(a, INVOICE_FIELDS.invoiceNo)).trim();
                const noB = String(getFieldValue(b, INVOICE_FIELDS.invoiceNo)).trim();

                return noB.localeCompare(noA);

            });

        });

        return map;

    };

    InvoiceScheduleService.resolveTargetCustomers = async (closingDate) => {

        const executionLabel = normalizeClosingLabel(closingDate);
        const closingDays = InvoiceCreate.getExecutionTargetClosingDays(executionLabel);
        const customerRecords = await InvoiceCreate.fetchCustomersByClosingDays(closingDays);
        const customerFields = InvoiceConfig.CUSTOMER_FIELDS;

        return customerRecords.map((record) => ({

            customer_code: String(getFieldValue(record, customerFields.customerCode)).trim(),
            customer_name: String(getFieldValue(record, customerFields.customerName)).trim(),
            closing_date: normalizeClosingLabel(getFieldValue(record, customerFields.closingDate)),

        })).filter((customer) => customer.customer_code !== '');

    };

    InvoiceScheduleService.simulateCurrentInvoiceAmount = (deliveries) => {

        if (!Array.isArray(deliveries) || deliveries.length === 0) {
            return { total: 0, details: [], deliveryCount: 0 };
        }

        const { details } = InvoiceCreate.buildInvoiceDetails(deliveries);
        const summary = InvoiceCreate.calculateSummary(details);

        return {
            total: toNumber(summary.total),
            details,
            deliveryCount: deliveries.length,
            summary,
        };

    };

    InvoiceScheduleService.periodsOverlap = (fromA, toA, fromB, toB) => {

        const aFrom = String(fromA ?? '').trim();
        const aTo = String(toA ?? '').trim();
        const bFrom = String(fromB ?? '').trim();
        const bTo = String(toB ?? '').trim();

        if (!aFrom || !aTo || !bFrom || !bTo) {
            return false;
        }

        return aFrom <= bTo && bFrom <= aTo;

    };

    InvoiceScheduleService.findConflictingInvoices = async ({
        customerCode,
        billingFrom,
        billingTo,
    }) => {

        const code = String(customerCode ?? '').trim();
        const creating = String(INVOICE_STATUS_CREATING ?? '').trim();
        const confirmed = String(INVOICE_STATUS_CONFIRMED ?? '').trim();
        const cancelled = String(INVOICE_STATUS_CANCELLED ?? '').trim();

        const statusValues = [creating, confirmed].filter(Boolean)
            .map((value) => `"${escapeQueryValue(value)}"`)
            .join(', ');

        const query = [
            `${INVOICE_FIELDS.customerCode} = "${escapeQueryValue(code)}"`,
            `${INVOICE_FIELDS.invoiceStatus} in (${statusValues})`,
        ].join(' and ');

        const fields = [
            '$id',
            INVOICE_FIELDS.invoiceNo,
            INVOICE_FIELDS.invoiceStatus,
            INVOICE_FIELDS.billingFrom,
            INVOICE_FIELDS.billingTo,
        ];

        const records = await fetchAllRecords(InvoiceConfig.getAppId('INVOICE'), query, fields);

        return records.filter((record) => {

            const status = String(getFieldValue(record, INVOICE_FIELDS.invoiceStatus)).trim();

            if (status === cancelled) {
                return false;
            }

            return InvoiceScheduleService.periodsOverlap(
                billingFrom,
                billingTo,
                getFieldValue(record, INVOICE_FIELDS.billingFrom),
                getFieldValue(record, INVOICE_FIELDS.billingTo)
            );

        });

    };

    InvoiceScheduleService.revalidateDeliveriesForCustomer = async ({
        customerCode,
        billingFrom,
        billingTo,
    }) => InvoiceImport.fetchUninvoicedDeliveries({
        customerCode,
        billingFrom,
        billingTo,
        singleDelivery: false,
    });

    const sumAllocatedToPeriodInvoice = (
        customerCode,
        billingFrom,
        billingTo,
        billedInvoices,
        paymentTotalsByInvoiceNo
    ) => {

        const from = String(billingFrom ?? '').trim();
        const to = String(billingTo ?? '').trim();
        let allocated = 0;

        (billedInvoices || []).forEach((invoiceRecord) => {

            const code = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.customerCode)).trim();
            const invoiceFrom = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.billingFrom)).trim();
            const invoiceTo = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.billingTo)).trim();
            const invoiceNo = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo)).trim();

            if (code !== customerCode || !invoiceNo || invoiceFrom !== from || invoiceTo !== to) {
                return;
            }

            allocated += sumSettled(
                paymentTotalsByInvoiceNo.get(invoiceNo) ?? { cash: 0, fee: 0, discount: 0 }
            );

        });

        return allocated;

    };

    InvoiceScheduleService.buildScheduleRows = async ({
        closingDate,
        billingFrom,
        billingTo,
    }) => {

        const [targetCustomers, deliveries, billedInvoices, paymentRecords, periodInvoices] = await Promise.all([
            InvoiceScheduleService.resolveTargetCustomers(closingDate),
            InvoiceCreate.fetchDeliveriesByDateRange({ billingFrom, billingTo }),
            InvoiceScheduleService.fetchAllBilledInvoices(),
            InvoiceScheduleService.fetchAllActivePaymentRecords(),
            InvoiceScheduleService.fetchPeriodInvoices(billingFrom, billingTo),
        ]);

        const paymentTotalsByInvoiceNo = InvoiceScheduleService.buildPaymentTotalsByInvoiceNo(paymentRecords);
        const billedByCustomer = InvoiceScheduleService.indexBilledInvoicesByCustomer(billedInvoices);
        const deliveryGroups = InvoiceCreate.groupDeliveriesByCustomerCode(deliveries);

        const rows = [];

        targetCustomers.forEach((customer) => {

            const code = customer.customer_code;
            const customerDeliveries = deliveryGroups.get(code) ?? [];
            const simulation = InvoiceScheduleService.simulateCurrentInvoiceAmount(customerDeliveries);
            const customerInvoices = billedByCustomer.get(code) ?? [];
            const latestInvoice = customerInvoices[0] ?? null;

            let lastInvoiceAmount = 0;
            let settlementOnLastInvoice = 0;
            let lastInvoiceNo = '';

            if (latestInvoice) {
                lastInvoiceAmount = getBillingTarget(latestInvoice);
                lastInvoiceNo = String(getFieldValue(latestInvoice, INVOICE_FIELDS.invoiceNo)).trim();
                settlementOnLastInvoice = sumSettled(
                    paymentTotalsByInvoiceNo.get(lastInvoiceNo) ?? { cash: 0, fee: 0, discount: 0 }
                );
            }

            let currentBalance = 0;

            customerInvoices.forEach((invoiceRecord) => {
                currentBalance += InvoiceScheduleService.computeOpenBalance(
                    invoiceRecord,
                    paymentTotalsByInvoiceNo
                );
            });

            // 繰越なしの今回請求額。前回残高は足さない。当月請求への充当だけを引く。
            const currentInvoiceAllocated = sumAllocatedToPeriodInvoice(
                code,
                billingFrom,
                billingTo,
                periodInvoices,
                paymentTotalsByInvoiceNo
            );
            const currentInvoiceAmount = simulation.total - currentInvoiceAllocated;
            const scheduledAmount = currentBalance + currentInvoiceAmount;

            if (currentInvoiceAmount <= 0.0001 && currentBalance <= 0.0001) {
                return;
            }

            rows.push({
                customerCode: code,
                customerName: customer.customer_name
                    || String(getFieldValue(latestInvoice, INVOICE_FIELDS.customerName)).trim(),
                lastInvoiceAmount,
                settlementOnLastInvoice,
                currentBalance,
                currentInvoiceAmount,
                scheduledAmount,
                lastInvoiceNo,
                details: simulation.details,
                deliveryCount: simulation.deliveryCount,
            });

        });

        rows.sort((a, b) => a.customerCode.localeCompare(b.customerCode, 'ja'));

        const totals = rows.reduce((acc, row) => {

            acc.currentBalance += row.currentBalance;
            acc.currentInvoiceAmount += row.currentInvoiceAmount;
            acc.scheduledAmount += row.scheduledAmount;

            return acc;

        }, {
            currentBalance: 0,
            currentInvoiceAmount: 0,
            scheduledAmount: 0,
        });

        return {
            rows,
            totals,
            context: { closingDate, billingFrom, billingTo },
        };

    };

    window.InvoiceScheduleService = InvoiceScheduleService;

})();
