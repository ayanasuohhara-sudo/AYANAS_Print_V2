(() => {
    'use strict';

    /**
     * App 21（入金 V2 充当）と App 35 から請求ヘッダー用の繰越・入金・前回請求額を再集計する。
     */

    const InvoiceHeaderRefresh = {};

    const { INVOICE_FIELDS, INVOICE_STATUS_CONFIRMED, INVOICE_STATUS_CANCELLED } = InvoiceConfig;

    const { kintoneApi, getFieldValue, toNumber, escapeQueryValue } = InvoiceUtils;

    const PAYMENT_V2 = {
        paymentRecordStatus: 'payment_record_status',
        customerCode: 'customer_code',
        allocationTable: 'payment_allocation',
        invoiceNo: 'invoice_no',
        cashAllocation: 'cash_allocation',
        feeAllocation: 'fee_allocation',
        discountAllocation: 'discount_allocation',
    };

    const RECORD_STATUS_ACTIVE = '有効';
    const sumSettled = (totals) => (
        toNumber(totals.cash) + toNumber(totals.fee) + toNumber(totals.discount)
    );

    InvoiceHeaderRefresh.compute = async (customerCode, options = {}) => {

        if (typeof window.PaymentCreateV2 !== 'undefined'
            && typeof window.PaymentCreateV2.computeInvoiceHeaderRefresh === 'function') {

            const refresh = await window.PaymentCreateV2.computeInvoiceHeaderRefresh(customerCode, {
                excludeInvoiceNo: options.excludeInvoiceNo ?? '',
                billingFrom: options.billingFrom ?? '',
                billingTo: options.billingTo ?? '',
                invoiceAmount: options.invoiceAmount ?? 0,
            });

            const carryOver = toNumber(refresh.carryOver ?? refresh.displayLastInvoiceAmount);
            const paymentAmount = toNumber(refresh.paymentAmount ?? refresh.paymentOnLastInvoice);

            return {
                carryOver,
                paymentAmount,
                displayLastInvoiceAmount: carryOver,
                lastInvoiceAmount: carryOver,
                carryOverNet: toNumber(refresh.carryOverNet),
                unallocatedBefore: toNumber(refresh.unallocatedBefore),
                advanceAmount: toNumber(refresh.advanceAmount),
            };

        }

        const code = String(customerCode ?? '').trim();

        if (!code) {
            return {
                carryOver: 0,
                paymentAmount: 0,
                lastInvoiceAmount: 0,
            };
        }

        return InvoiceHeaderRefresh.computeFromHistory(code, options);

    };

    const dayBefore = (isoDate) => {
        const text = String(isoDate ?? '').trim();
        const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!match) {
            return '';
        }
        const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
        date.setUTCDate(date.getUTCDate() - 1);
        return date.toISOString().slice(0, 10);
    };

    const periodEndOf = (invoiceRecord) => (
        String(getFieldValue(invoiceRecord, INVOICE_FIELDS.billingTo) ?? '').trim()
        || String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceDate) ?? '').trim()
    );

    InvoiceHeaderRefresh.computeFromHistory = async (customerCode, options = {}) => {

        const billingFrom = String(options.billingFrom ?? '').trim();
        const billingTo = String(options.billingTo ?? '').trim();
        const excludeInvoiceNo = String(options.excludeInvoiceNo ?? '').trim();
        const cutoff = dayBefore(billingFrom);
        const [invoices, paymentRecords] = await Promise.all([
            InvoiceHeaderRefresh.fetchCustomerInvoices(customerCode),
            InvoiceHeaderRefresh.fetchActivePayments(),
        ]);

        let unpaidTotal = 0;

        invoices.forEach((invoiceRecord) => {
            const status = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceStatus) ?? '').trim();
            const invoiceNo = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo) ?? '').trim();

            if (excludeInvoiceNo && invoiceNo === excludeInvoiceNo) {
                return;
            }

            if (status !== INVOICE_STATUS_CONFIRMED && status !== '確定' && status !== '請求済') {
                return;
            }

            const periodEnd = periodEndOf(invoiceRecord);
            if (!billingFrom || !periodEnd || periodEnd >= billingFrom) {
                return;
            }

            const target = InvoiceCalc.getTaxInclusiveInvoiceAmount(invoiceRecord);
            let settled = 0;

            paymentRecords.forEach((paymentRecord) => {
                const paymentDate = String(getFieldValue(paymentRecord, 'payment_date') ?? '').trim();
                if (cutoff && paymentDate && paymentDate > cutoff) {
                    return;
                }
                settled += sumSettled(InvoiceHeaderRefresh.aggregateInvoiceFromPayments([paymentRecord], invoiceNo));
            });

            unpaidTotal += target - settled;
        });

        let unallocatedBefore = 0;
        let periodPayment = 0;

        paymentRecords.forEach((paymentRecord) => {
            const paymentCustomer = String(getFieldValue(paymentRecord, PAYMENT_V2.customerCode) ?? '').trim();
            if (paymentCustomer && paymentCustomer !== customerCode) {
                return;
            }

            const paymentDate = String(getFieldValue(paymentRecord, 'payment_date') ?? '').trim();
            if (!paymentDate) {
                return;
            }

            const table = paymentRecord[PAYMENT_V2.allocationTable];
            const rows = Array.isArray(table?.value) ? table.value : [];
            let allocated = 0;
            let blank = 0;
            rows.forEach((row) => {
                const amount = toNumber(row?.value?.[PAYMENT_V2.cashAllocation]?.value)
                    + toNumber(row?.value?.[PAYMENT_V2.feeAllocation]?.value)
                    + toNumber(row?.value?.[PAYMENT_V2.discountAllocation]?.value);
                const invoiceNo = String(row?.value?.[PAYMENT_V2.invoiceNo]?.value ?? '').trim();
                if (!invoiceNo) {
                    blank += amount;
                } else {
                    allocated += amount;
                }
            });

            const writeoff = toNumber(getFieldValue(paymentRecord, 'writeoff_amount'))
                || (toNumber(getFieldValue(paymentRecord, 'payment_amount'))
                    + toNumber(getFieldValue(paymentRecord, 'fee'))
                    + toNumber(getFieldValue(paymentRecord, 'discount_amount')))
                || (allocated + blank);
            const unallocated = blank + Math.max(writeoff - allocated - blank, 0);

            if (cutoff && paymentDate <= cutoff) {
                unallocatedBefore += unallocated;
            }

            if (billingFrom && billingTo && paymentDate >= billingFrom && paymentDate <= billingTo) {
                periodPayment += writeoff;
            }
        });

        const carryOver = unpaidTotal - unallocatedBefore;

        return {
            carryOver,
            paymentAmount: periodPayment,
            displayLastInvoiceAmount: carryOver,
            lastInvoiceAmount: carryOver,
            carryOverNet: carryOver,
            unallocatedBefore,
            advanceAmount: carryOver < 0 ? Math.abs(carryOver) : 0,
        };

    };

    InvoiceHeaderRefresh.fetchCustomerInvoices = async (customerCode) => {

        const query = `${INVOICE_FIELDS.customerCode} = "${escapeQueryValue(customerCode)}"`;
        const records = [];
        let offset = 0;
        const limit = 500;

        while (true) {
            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: InvoiceConfig.getAppId('INVOICE'),
                    query: `${query} order by ${INVOICE_FIELDS.invoiceDate} asc limit ${limit} offset ${offset}`,
                    fields: [
                        INVOICE_FIELDS.invoiceNo,
                        INVOICE_FIELDS.invoiceDate,
                        INVOICE_FIELDS.invoiceStatus,
                        INVOICE_FIELDS.invoiceAmount,
                        INVOICE_FIELDS.total,
                        INVOICE_FIELDS.billingFrom,
                        INVOICE_FIELDS.billingTo,
                        INVOICE_FIELDS.customerCode,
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

    InvoiceHeaderRefresh.fetchBilledInvoices = async (customerCode) => {

        const query = [
            `${INVOICE_FIELDS.customerCode} = "${escapeQueryValue(customerCode)}"`,
            `${INVOICE_FIELDS.invoiceStatus} in ("${escapeQueryValue(INVOICE_STATUS_CONFIRMED)}")`,
        ].join(' and ');

        const records = [];
        let offset = 0;
        const limit = 500;

        while (true) {

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: InvoiceConfig.getAppId('INVOICE'),
                    query: `${query} order by ${INVOICE_FIELDS.invoiceDate} asc, ${INVOICE_FIELDS.invoiceNo} asc limit ${limit} offset ${offset}`,
                    fields: [
                        INVOICE_FIELDS.invoiceNo,
                        INVOICE_FIELDS.invoiceAmount,
                        INVOICE_FIELDS.total,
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

    InvoiceHeaderRefresh.fetchLastBilledInvoice = async (customerCode, excludeInvoiceNo = '') => {

        const exclude = String(excludeInvoiceNo ?? '').trim();
        const query = [
            `${INVOICE_FIELDS.customerCode} = "${escapeQueryValue(customerCode)}"`,
            `${INVOICE_FIELDS.invoiceStatus} in ("${escapeQueryValue(INVOICE_STATUS_CONFIRMED)}")`,
        ].join(' and ')
            + ` order by ${INVOICE_FIELDS.invoiceDate} desc, ${INVOICE_FIELDS.invoiceNo} desc limit 20`;

        const response = await kintoneApi(
            kintone.api.url('/k/v1/records', true),
            'GET',
            {
                app: InvoiceConfig.getAppId('INVOICE'),
                query,
                fields: [
                    INVOICE_FIELDS.invoiceNo,
                    INVOICE_FIELDS.invoiceAmount,
                    INVOICE_FIELDS.total,
                ],
            }
        );

        const records = response.records ?? [];

        if (!exclude) {
            return records[0] ?? null;
        }

        return records.find((invoiceRecord) => (
            String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo)).trim() !== exclude
        )) ?? null;

    };

    InvoiceHeaderRefresh.fetchActivePayments = async () => {

        const appId = InvoiceConfig.getAppId('PAYMENT');
        const records = [];
        let offset = 0;
        const limit = 500;

        while (true) {

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: appId,
                    query: `order by レコード番号 asc limit ${limit} offset ${offset}`,
                    fields: [
                        '$id',
                        PAYMENT_V2.paymentRecordStatus,
                        PAYMENT_V2.customerCode,
                        PAYMENT_V2.allocationTable,
                        'payment_date',
                        'payment_amount',
                        'fee',
                        'discount_amount',
                        'writeoff_amount',
                    ],
                }
            );

            records.push(...response.records);

            if (response.records.length < limit) {
                break;
            }

            offset += limit;

        }

        return records.filter((record) => (
            String(getFieldValue(record, PAYMENT_V2.paymentRecordStatus) || RECORD_STATUS_ACTIVE).trim()
            !== '取消'
        ));

    };

    InvoiceHeaderRefresh.aggregateInvoiceFromPayments = (paymentRecords, invoiceNo) => {

        const totals = { cash: 0, fee: 0, discount: 0 };
        const normalized = String(invoiceNo ?? '').trim();

        if (!normalized) {
            return totals;
        }

        paymentRecords.forEach((paymentRecord) => {

            const table = paymentRecord[PAYMENT_V2.allocationTable];
            const rows = Array.isArray(table?.value) ? table.value : [];

            rows.forEach((row) => {

                const rowInvoiceNo = String(row?.value?.[PAYMENT_V2.invoiceNo]?.value ?? '').trim();

                if (rowInvoiceNo !== normalized) {
                    return;
                }

                totals.cash += toNumber(row?.value?.[PAYMENT_V2.cashAllocation]?.value);
                totals.fee += toNumber(row?.value?.[PAYMENT_V2.feeAllocation]?.value);
                totals.discount += toNumber(row?.value?.[PAYMENT_V2.discountAllocation]?.value);

            });

        });

        return totals;

    };

    InvoiceHeaderRefresh.computeOpenBalance = (invoiceRecord, paymentRecords) => {

        const invoiceNo = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo)).trim();
        const target = InvoiceCalc.getTaxInclusiveInvoiceAmount(invoiceRecord);
        const settled = sumSettled(
            InvoiceHeaderRefresh.aggregateInvoiceFromPayments(paymentRecords, invoiceNo)
        );

        return Math.max(target - settled, 0);

    };

    /**
     * 請求後残高 = 前回請求残高 − 今回入金額 ＋ 当月税込売上（= carry + invoice − payment）
     * balance は App35 計算フィールドのため API では更新しない。
     */
    InvoiceHeaderRefresh.buildRecordUpdate = (summaryTotal, headerRefresh) => {

        const carryOver = toNumber(headerRefresh.carryOver);
        const paymentAmount = toNumber(headerRefresh.paymentAmount);
        const displayAmount = toNumber(
            headerRefresh.displayLastInvoiceAmount ?? headerRefresh.carryOver
        );

        void displayAmount;

        return {
            [INVOICE_FIELDS.carryOver]: { value: carryOver },
            [INVOICE_FIELDS.paymentAmount]: { value: paymentAmount },
        };

    };

    window.InvoiceHeaderRefresh = InvoiceHeaderRefresh;

})();
