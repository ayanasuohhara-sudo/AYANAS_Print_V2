(() => {
    'use strict';

    /**
     * AYANAS Invoice
     * payment_create.js
     *
     * App 21 入金管理: 請求書取得・金額計算・App 35 同期。
     */

    const PaymentCreate = {};

    const {
        INVOICE_STATUS_CANCELLED,
        INVOICE_FIELDS,
        INVOICE_DETAIL_FIELDS,
        PAYMENT_FIELDS,
        PAYMENT_VALIDATION_MESSAGES,
    } = InvoiceConfig;

    const {
        kintoneApi,
        getFieldValue,
        toNumber,
        escapeQueryValue,
    } = InvoiceUtils;

    PaymentCreate.getPaymentAppId = () => InvoiceConfig.getAppId('PAYMENT');

    PaymentCreate.buildPaymentCreateUrl = (invoiceNo) => {

        const normalized = String(invoiceNo ?? '').trim();

        if (!normalized) {
            return `/k/${PaymentCreate.getPaymentAppId()}/edit`;
        }

        return `/k/${PaymentCreate.getPaymentAppId()}/edit?invoice_no=${encodeURIComponent(normalized)}`;

    };

    PaymentCreate.resolveBillingTargetAmount = (invoiceRecord) => (
        InvoiceCalc.getTaxInclusiveInvoiceAmount(invoiceRecord)
    );

    PaymentCreate.resolveClientNameFromInvoice = (invoiceRecord) => {

        const table = invoiceRecord?.[INVOICE_FIELDS.detailTable];
        const rows = Array.isArray(table?.value) ? table.value : [];
        const names = [];

        rows.forEach((row) => {

            const name = String(
                getFieldValue(row?.value ?? {}, INVOICE_DETAIL_FIELDS.clientName) ?? ''
            ).trim();

            if (name !== '' && !names.includes(name)) {
                names.push(name);
            }

        });

        if (names.length === 0) {
            return '';
        }

        if (names.length === 1) {
            return names[0];
        }

        return `${names[0]} 他`;

    };

    PaymentCreate.fetchPaymentsByInvoiceNo = async (invoiceNo) => {

        const normalized = String(invoiceNo ?? '').trim();

        if (!normalized) {
            return [];
        }

        const query = `${PAYMENT_FIELDS.invoiceNo} = "${escapeQueryValue(normalized)}" order by $id asc`;
        const records = [];
        const limit = 500;
        let offset = 0;

        while (true) {

            const response = await kintoneApi(
                kintone.api.url('/k/v1/records', true),
                'GET',
                {
                    app: PaymentCreate.getPaymentAppId(),
                    query: `${query} limit ${limit} offset ${offset}`,
                    fields: [
                        '$id',
                        PAYMENT_FIELDS.paymentNo,
                        PAYMENT_FIELDS.paymentAmount,
                        PAYMENT_FIELDS.paymentDate,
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

    PaymentCreate.sumPaymentAmounts = (payments, excludeRecordId = null) => {

        const excludeId = excludeRecordId === null || excludeRecordId === undefined || excludeRecordId === ''
            ? null
            : Number(excludeRecordId);

        return payments.reduce((sum, payment) => {

            const paymentId = Number(payment.$id?.value);

            if (excludeId !== null && !Number.isNaN(excludeId) && paymentId === excludeId) {
                return sum;
            }

            return sum + toNumber(getFieldValue(payment, PAYMENT_FIELDS.paymentAmount));

        }, 0);

    };

    PaymentCreate.resolveLatestPaymentDate = (payments) => {

        let latest = '';

        payments.forEach((payment) => {

            const paymentDate = String(getFieldValue(payment, PAYMENT_FIELDS.paymentDate) ?? '').trim();

            if (!paymentDate) {
                return;
            }

            if (!latest || paymentDate > latest) {
                latest = paymentDate;
            }

        });

        return latest;

    };

    PaymentCreate.calculateReceivedAmount = (paymentAmount, fee) => (
        toNumber(paymentAmount) - toNumber(fee)
    );

    PaymentCreate.calculateRemainingBalance = (billingTargetAmount, paidTotalBefore, paymentAmount) => (
        toNumber(billingTargetAmount) - toNumber(paidTotalBefore) - toNumber(paymentAmount)
    );

    const setField = (record, fieldCode, value, { disabled = undefined } = {}) => {

        const field = record[fieldCode];

        if (!field || typeof field !== 'object') {
            return;
        }

        field.value = value;

        if (disabled !== undefined) {
            field.disabled = disabled;
        }

    };

    const setNumberField = (record, fieldCode, value, options = {}) => {

        setField(record, fieldCode, value === '' || value === null || value === undefined
            ? ''
            : String(value), options);

    };

    PaymentCreate.applyInvoiceSnapshot = async ({
        record,
        invoiceNo,
        excludeRecordId = null,
    }) => {

        const normalized = String(invoiceNo ?? '').trim();

        if (!normalized) {
            return null;
        }

        const invoiceRecord = await InvoiceConfirm.fetchInvoiceByNo(normalized);
        const invoiceStatus = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceStatus) ?? '').trim();

        if (invoiceStatus === INVOICE_STATUS_CANCELLED) {
            throw new Error(PAYMENT_VALIDATION_MESSAGES.invoiceCancelled);
        }

        const billingTargetAmount = PaymentCreate.resolveBillingTargetAmount(invoiceRecord);
        const payments = await PaymentCreate.fetchPaymentsByInvoiceNo(normalized);
        const paidTotalBefore = PaymentCreate.sumPaymentAmounts(payments, excludeRecordId);
        const paymentAmount = toNumber(getFieldValue(record, PAYMENT_FIELDS.paymentAmount));
        const fee = toNumber(getFieldValue(record, PAYMENT_FIELDS.fee));
        const receivedAmount = PaymentCreate.calculateReceivedAmount(paymentAmount, fee);
        const remainingBalance = PaymentCreate.calculateRemainingBalance(
            billingTargetAmount,
            paidTotalBefore,
            paymentAmount
        );
        const totalPaidAfter = paidTotalBefore + paymentAmount;
        const paymentStatusSnapshot = InvoiceCalc.derivePaymentStatus(
            totalPaidAfter,
            billingTargetAmount
        );

        const invoiceRecordId = Number(invoiceRecord.$id?.value);

        setField(record, PAYMENT_FIELDS.invoiceRecordId, Number.isNaN(invoiceRecordId) ? '' : invoiceRecordId, { disabled: true });
        setField(record, PAYMENT_FIELDS.customerCode, getFieldValue(invoiceRecord, INVOICE_FIELDS.customerCode), { disabled: true });
        setField(record, PAYMENT_FIELDS.customerName, getFieldValue(invoiceRecord, INVOICE_FIELDS.customerName), { disabled: true });
        setField(record, PAYMENT_FIELDS.clientName, PaymentCreate.resolveClientNameFromInvoice(invoiceRecord), { disabled: true });
        setField(record, PAYMENT_FIELDS.invoiceDate, getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceDate), { disabled: true });
        setField(record, PAYMENT_FIELDS.invoiceStatus, invoiceStatus, { disabled: true });
        setNumberField(record, PAYMENT_FIELDS.invoiceAmount, getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceAmount), { disabled: true });
        setNumberField(record, PAYMENT_FIELDS.total, getFieldValue(invoiceRecord, INVOICE_FIELDS.total), { disabled: true });
        setNumberField(record, PAYMENT_FIELDS.carryOver, getFieldValue(invoiceRecord, INVOICE_FIELDS.carryOver), { disabled: true });
        setNumberField(record, PAYMENT_FIELDS.billingTargetAmount, billingTargetAmount, { disabled: true });
        setNumberField(record, PAYMENT_FIELDS.paidTotalBefore, paidTotalBefore, { disabled: true });
        setNumberField(record, PAYMENT_FIELDS.receivedAmount, receivedAmount, { disabled: true });
        setNumberField(record, PAYMENT_FIELDS.remainingBalance, remainingBalance, { disabled: true });
        setField(record, PAYMENT_FIELDS.paymentStatusSnapshot, paymentStatusSnapshot, { disabled: true });

        return {
            invoiceRecord,
            billingTargetAmount,
            paidTotalBefore,
            receivedAmount,
            remainingBalance,
            paymentStatusSnapshot,
        };

    };

    PaymentCreate.recalculateAmountFields = async ({
        record,
        excludeRecordId = null,
    }) => {

        const invoiceNo = String(getFieldValue(record, PAYMENT_FIELDS.invoiceNo) ?? '').trim();

        if (!invoiceNo) {
            setNumberField(record, PAYMENT_FIELDS.receivedAmount, '', { disabled: true });
            setNumberField(record, PAYMENT_FIELDS.remainingBalance, '', { disabled: true });
            setField(record, PAYMENT_FIELDS.paymentStatusSnapshot, '', { disabled: true });
            return null;
        }

        return PaymentCreate.applyInvoiceSnapshot({
            record,
            invoiceNo,
            excludeRecordId,
        });

    };

    PaymentCreate.validateBeforeSave = async ({ record, recordId = null }) => {

        const errors = [];
        const paymentDate = String(getFieldValue(record, PAYMENT_FIELDS.paymentDate) ?? '').trim();
        const invoiceNo = String(getFieldValue(record, PAYMENT_FIELDS.invoiceNo) ?? '').trim();
        const paymentAmount = toNumber(getFieldValue(record, PAYMENT_FIELDS.paymentAmount));
        const fee = toNumber(getFieldValue(record, PAYMENT_FIELDS.fee));

        if (!paymentDate) {
            errors.push(PAYMENT_VALIDATION_MESSAGES.paymentDate);
        }

        if (!invoiceNo) {
            errors.push(PAYMENT_VALIDATION_MESSAGES.invoiceNo);
        }

        if (paymentAmount <= 0) {
            errors.push(PAYMENT_VALIDATION_MESSAGES.paymentAmountPositive);
        }

        if (fee < 0) {
            errors.push(PAYMENT_VALIDATION_MESSAGES.feeNegative);
        }

        const receivedAmount = PaymentCreate.calculateReceivedAmount(paymentAmount, fee);

        if (receivedAmount < 0) {
            errors.push(PAYMENT_VALIDATION_MESSAGES.receivedNegative);
        }

        if (errors.length > 0 || !invoiceNo) {
            return errors;
        }

        const snapshot = await PaymentCreate.applyInvoiceSnapshot({
            record,
            invoiceNo,
            excludeRecordId: recordId,
        });

        const billingTargetAmount = snapshot.billingTargetAmount;
        const paidTotalBefore = snapshot.paidTotalBefore;
        const totalPaidAfter = paidTotalBefore + paymentAmount;

        if (totalPaidAfter > billingTargetAmount) {
            errors.push(
                `${PAYMENT_VALIDATION_MESSAGES.overpayment}\n`
                + `（回収対象額: ${billingTargetAmount.toLocaleString()} 円、`
                + `入金後累計: ${totalPaidAfter.toLocaleString()} 円）`
            );
        }

        return errors;

    };

    PaymentCreate.syncInvoiceAfterPayment = async (invoiceNo) => {

        const normalized = String(invoiceNo ?? '').trim();

        if (!normalized) {
            return;
        }

        const invoiceRecord = await InvoiceConfirm.fetchInvoiceByNo(normalized);
        const invoiceRecordId = Number(invoiceRecord.$id?.value);

        if (Number.isNaN(invoiceRecordId) || invoiceRecordId <= 0) {
            throw new Error('請求書レコード ID を取得できません。');
        }

        const payments = await PaymentCreate.fetchPaymentsByInvoiceNo(normalized);
        const totalPaid = PaymentCreate.sumPaymentAmounts(payments);
        const latestPaymentDate = PaymentCreate.resolveLatestPaymentDate(payments);
        const billingTargetAmount = PaymentCreate.resolveBillingTargetAmount(invoiceRecord);
        const carryOver = toNumber(getFieldValue(invoiceRecord, INVOICE_FIELDS.carryOver));
        const invoiceAmount = billingTargetAmount;
        const paymentStatus = InvoiceCalc.derivePaymentStatus(totalPaid, billingTargetAmount);
        const paymentBalance = InvoiceCalc.calculatePaymentBalance(billingTargetAmount, totalPaid);
        const accountsReceivable = billingTargetAmount - totalPaid;
        const balance = InvoiceCalc.calculateBalance(carryOver, invoiceAmount, totalPaid);
        const collectionStatus = InvoiceCalc.deriveCollectionStatus(accountsReceivable, totalPaid);

        const updateRecord = {
            [INVOICE_FIELDS.paymentStatus]: { value: billingTargetAmount <= 0 ? '入金済' : paymentStatus },
        };

        void carryOver;
        void invoiceAmount;
        void paymentBalance;
        void accountsReceivable;
        void balance;
        void collectionStatus;
        void latestPaymentDate;

        await kintoneApi(
            kintone.api.url('/k/v1/record', true),
            'PUT',
            {
                app: InvoiceConfig.getAppId('INVOICE'),
                id: invoiceRecordId,
                record: updateRecord,
            }
        );

        return {
            paymentStatus,
            totalPaid,
            accountsReceivable,
        };

    };

    PaymentCreate.assignPaymentNoForSave = async ({ record, recordId = null }) => (
        PaymentNumber.assignPaymentNoForSave({ record, recordId })
    );

    PaymentCreate.readInvoiceNoFromUrl = () => {

        const params = new URLSearchParams(window.location.search);

        return String(params.get('invoice_no') ?? '').trim();

    };

    PaymentCreate.READONLY_FIELD_CODES = [
        PAYMENT_FIELDS.paymentNo,
        PAYMENT_FIELDS.invoiceRecordId,
        PAYMENT_FIELDS.customerCode,
        PAYMENT_FIELDS.customerName,
        PAYMENT_FIELDS.clientName,
        PAYMENT_FIELDS.invoiceDate,
        PAYMENT_FIELDS.invoiceStatus,
        PAYMENT_FIELDS.invoiceAmount,
        PAYMENT_FIELDS.total,
        PAYMENT_FIELDS.carryOver,
        PAYMENT_FIELDS.billingTargetAmount,
        PAYMENT_FIELDS.paidTotalBefore,
        PAYMENT_FIELDS.receivedAmount,
        PAYMENT_FIELDS.remainingBalance,
        PAYMENT_FIELDS.paymentStatusSnapshot,
    ];

    window.PaymentCreate = PaymentCreate;

})();
