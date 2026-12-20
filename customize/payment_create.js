(function () {
    'use strict';

    /**
     * 入金管理 App 21（V2）
     * payment_create.js — 充当集計・請求書 App 35 同期
     * PAYMENT_JS_VERSION: 2.1.4
     *
     * グローバル名 PaymentCreateV2（AYANAS Invoice プラグインの PaymentCreate と衝突しない）
     *
     * 請求書ヘッダー繰越（App35）規約:
     * - carry_over … billing_from 前日時点の前回請求残高（未収合計 − 締切以前の未充当）
     * - payment_amount … billing_from から billing_to までの今回入金額（現金+手数料+値引）
     * - 繰越額 … carry_over − payment_amount
     * - balance … carry_over − payment_amount + invoice_amount（当月税込売上）
     * - 発行済み（請求済 / 確定）の帳票金額は再計算で上書きしない
     * - 再計算は常に絶対値（加算差分ではない）→ 再編集でも二重計上しない
     */

    const PAYMENT_JS_VERSION = '2.1.4';

    const PaymentCreateV2 = {};

    const PAYMENT_APP_ID = 21;
    const INVOICE_APP_ID = 35;

    const PAYMENT_FIELDS = {
        paymentNo: 'payment_no',
        paymentDate: 'payment_date',
        paymentMethod: 'payment_method',
        bankName: 'bank_name',
        bankReference: 'bank_reference',
        customerCode: 'customer_code',
        customerName: 'customer_name',
        clientName: 'client_name',
        paymentAmount: 'payment_amount',
        fee: 'fee',
        discountAmount: 'discount_amount',
        writeoffAmount: 'writeoff_amount',
        allocationTotal: 'allocation_total',
        allocationDiff: 'allocation_diff',
        displayLastInvoiceAmount: 'display_last_invoice_amount',
        displayCurrentBalance: 'display_current_balance',
        displayBalanceAfter: 'display_balance_after',
        paymentRecordStatus: 'payment_record_status',
        remarks: 'remarks',
        allocationTable: 'payment_allocation',
    };

    const ALLOCATION_FIELDS = {
        invoiceNo: 'invoice_no',
        invoiceRecordId: 'invoice_record_id',
        invoiceDate: 'invoice_date',
        invoiceAmount: 'invoice_amount',
        billingTargetAmount: 'billing_target_amount',
        paidTotalBefore: 'paid_total_before',
        discountTotalBefore: 'discount_total_before',
        balanceBefore: 'balance_before',
        allocationAmount: 'allocation_amount',
        cashAllocation: 'cash_allocation',
        feeAllocation: 'fee_allocation',
        discountAllocation: 'discount_allocation',
        balanceAfter: 'balance_after',
    };

    const INVOICE_FIELDS = {
        invoiceNo: 'invoice_no',
        invoiceDate: 'invoice_date',
        invoiceStatus: 'invoice_status',
        customerCode: 'customer_code',
        invoiceAmount: 'invoice_amount',
        total: 'total',
        paymentAmount: 'payment_amount',
        discountAmount: 'discount_amount',
        paymentBalance: 'payment_balance',
        paymentStatus: 'payment_status',
        accountsReceivable: 'accounts_receivable',
        collectionStatus: 'collection_status',
        paymentDate: 'payment_date',
        lastPaymentDate: 'last_payment_date',
        balance: 'balance',
        carryOver: 'carry_over',
        lastInvoiceAmount: 'last_invoice_amount',
        displayLastInvoiceAmount: 'display_last_invoice_amount',
        billingFrom: 'billing_from',
        billingTo: 'billing_to',
    };

    const INVOICE_STATUS_BILLED = '請求済';
    /**
     * App 35 現行の請求状態: 未請求 / 請求済 / 取消。
     * 検索に載せてよいのは、このドロップダウンに存在する値だけ。
     * 「確定」「作成中」は選択肢に無い。records 検索へ入れると GAIA_IQ10 になる。
     * 取得済みレコードの判定では、legacy「確定」も請求済として扱う。
     * 「作成中」「未請求」は未確定 → 繰越ソースにしない。
     */
    const INVOICE_STATUS_CONFIRMED_LEGACY = '確定';
    const INVOICE_STATUS_CANCEL = '取消';
    const INVOICE_STATUS_UNBILLED = '未請求';
    const INVOICE_STATUS_CREATING = '作成中';

    const APP35_INVOICE_STATUS_OPTIONS = [
        INVOICE_STATUS_UNBILLED,
        INVOICE_STATUS_BILLED,
        INVOICE_STATUS_CANCEL,
    ];

    const QUERY_BILLED_INVOICE_STATUSES = [
        INVOICE_STATUS_BILLED,
    ];

    const BILLED_INVOICE_STATUSES = [
        INVOICE_STATUS_BILLED,
        INVOICE_STATUS_CONFIRMED_LEGACY,
    ];

    const ISSUED_INVOICE_STATUSES = BILLED_INVOICE_STATUSES;

    const UNCONFIRMED_INVOICE_STATUSES = [
        INVOICE_STATUS_CREATING,
        INVOICE_STATUS_UNBILLED,
    ];

    const PAYMENT_STATUS_UNPAID = '未入金';
    const PAYMENT_STATUS_PARTIAL = '一部入金';
    const PAYMENT_STATUS_PAID = '入金済';

    const COLLECTION_UNCOLLECTED = '未回収';
    const COLLECTION_PARTIAL = '一部回収';
    const COLLECTION_COLLECTED = '回収済';

    const RECORD_STATUS_ACTIVE = '有効';
    const RECORD_STATUS_CANCEL = '取消';

    const toNumber = (value) => {

        if (value === null || value === undefined || value === '') {
            return 0;
        }

        const number = Number(value);

        return Number.isFinite(number) ? number : 0;

    };

    const escapeQueryValue = (value) => String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');

    const buildQuery = (conditions, options = {}) => {

        const { orderBy = '', limit = null } = options;
        let query = conditions.filter(Boolean).join(' and ');

        if (orderBy) {
            query += ` order by ${orderBy}`;
        }

        if (limit !== null && limit !== undefined) {
            query += ` limit ${limit}`;
        }

        return query;

    };

    const getFieldValue = (record, fieldCode) => {

        const field = record?.[fieldCode];

        if (!field || field.value === null || field.value === undefined) {
            return '';
        }

        return field.value;

    };

    const setNumberField = (record, fieldCode, value) => {

        const text = String(value);

        if (!record[fieldCode]) {
            record[fieldCode] = { type: 'DECIMAL', value: text };
            return;
        }

        record[fieldCode].value = text;

    };

    const fetchAllRecords = async (appId, query, fields) => {

        const all = [];
        let offset = 0;
        const limit = 500;

        while (true) {

            const chunkQuery = `${query} limit ${limit} offset ${offset}`;

            const response = await kintone.api(kintone.api.url('/k/v1/records', true), 'GET', {
                app: appId,
                query: chunkQuery,
                fields,
            });

            all.push(...response.records);

            if (response.records.length < limit) {
                break;
            }

            offset += limit;

        }

        return all;

    };

    PaymentCreateV2.getPaymentAppId = () => PAYMENT_APP_ID;
    PaymentCreateV2.getInvoiceAppId = () => INVOICE_APP_ID;
    PaymentCreateV2.PAYMENT_FIELDS = PAYMENT_FIELDS;
    PaymentCreateV2.ALLOCATION_FIELDS = ALLOCATION_FIELDS;
    PaymentCreateV2.INVOICE_FIELDS = INVOICE_FIELDS;

    PaymentCreateV2.buildBilledInvoiceStatusCondition = () => {

        const labels = QUERY_BILLED_INVOICE_STATUSES
            .filter((status) => APP35_INVOICE_STATUS_OPTIONS.includes(status))
            .map((status) => `"${escapeQueryValue(status)}"`)
            .join(', ');

        return `${INVOICE_FIELDS.invoiceStatus} in (${labels})`;

    };

    PaymentCreateV2.getBillingTarget = (invoiceRecord) => {

        const invoiceAmount = toNumber(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceAmount));
        const total = toNumber(getFieldValue(invoiceRecord, INVOICE_FIELDS.total));

        if (invoiceAmount !== 0) {
            return invoiceAmount;
        }

        return total;

    };

    PaymentCreateV2.derivePaymentStatus = (settledAmount, billingTarget) => {

        const settled = toNumber(settledAmount);
        const target = toNumber(billingTarget);

        if (target <= 0) {
            return PAYMENT_STATUS_PAID;
        }

        if (settled <= 0) {
            return PAYMENT_STATUS_UNPAID;
        }

        if (settled >= target) {
            return PAYMENT_STATUS_PAID;
        }

        return PAYMENT_STATUS_PARTIAL;

    };

    PaymentCreateV2.deriveCollectionStatus = (openBalance, settledAmount) => {

        const open = toNumber(openBalance);
        const settled = toNumber(settledAmount);

        if (open <= 0) {
            return COLLECTION_COLLECTED;
        }

        if (settled > 0) {
            return COLLECTION_PARTIAL;
        }

        return COLLECTION_UNCOLLECTED;

    };

    const emptyTotals = () => ({
        cash: 0,
        fee: 0,
        discount: 0,
        allocation: 0,
    });

    const addRowTotals = (totals, rowValue) => {

        totals.cash += toNumber(rowValue?.[ALLOCATION_FIELDS.cashAllocation]?.value);
        totals.fee += toNumber(rowValue?.[ALLOCATION_FIELDS.feeAllocation]?.value);
        totals.discount += toNumber(rowValue?.[ALLOCATION_FIELDS.discountAllocation]?.value);
        totals.allocation += toNumber(rowValue?.[ALLOCATION_FIELDS.allocationAmount]?.value);

    };

    PaymentCreateV2.aggregateInvoiceFromPayments = (paymentRecords, invoiceNo, excludePaymentRecordId = null) => {

        const totals = emptyTotals();
        const normalizedInvoiceNo = String(invoiceNo ?? '').trim();

        if (!normalizedInvoiceNo) {
            return totals;
        }

        paymentRecords.forEach((paymentRecord) => {

            const paymentId = String(paymentRecord.$id?.value ?? '');

            if (excludePaymentRecordId !== null && paymentId === String(excludePaymentRecordId)) {
                return;
            }

            const status = String(getFieldValue(paymentRecord, PAYMENT_FIELDS.paymentRecordStatus) || RECORD_STATUS_ACTIVE).trim();

            if (status === RECORD_STATUS_CANCEL) {
                return;
            }

            const table = paymentRecord[PAYMENT_FIELDS.allocationTable];
            const rows = Array.isArray(table?.value) ? table.value : [];

            rows.forEach((row) => {

                const rowInvoiceNo = String(row?.value?.[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();

                if (rowInvoiceNo !== normalizedInvoiceNo) {
                    return;
                }

                addRowTotals(totals, row.value);

            });

        });

        return totals;

    };

    PaymentCreateV2.fetchAllActivePaymentRecords = async () => {

        const fields = [
            '$id',
            PAYMENT_FIELDS.paymentNo,
            PAYMENT_FIELDS.paymentDate,
            PAYMENT_FIELDS.paymentRecordStatus,
            PAYMENT_FIELDS.customerCode,
            PAYMENT_FIELDS.paymentAmount,
            PAYMENT_FIELDS.fee,
            PAYMENT_FIELDS.discountAmount,
            PAYMENT_FIELDS.writeoffAmount,
            PAYMENT_FIELDS.allocationTable,
        ];

        return fetchAllRecords(PAYMENT_APP_ID, 'order by レコード番号 asc', fields);

    };

    PaymentCreateV2.fetchInvoiceRecordByNo = async (invoiceNo) => {

        const normalized = String(invoiceNo ?? '').trim();

        if (!normalized) {
            return null;
        }

        const query = `${INVOICE_FIELDS.invoiceNo} = "${escapeQueryValue(normalized)}" limit 1`;
        const response = await kintone.api(kintone.api.url('/k/v1/records', true), 'GET', {
            app: INVOICE_APP_ID,
            query,
            fields: [
                '$id',
                INVOICE_FIELDS.invoiceNo,
                INVOICE_FIELDS.invoiceDate,
                INVOICE_FIELDS.invoiceStatus,
                INVOICE_FIELDS.customerCode,
                INVOICE_FIELDS.invoiceAmount,
                INVOICE_FIELDS.total,
                INVOICE_FIELDS.carryOver,
            ],
        });

        return response.records[0] ?? null;

    };

    PaymentCreateV2.fetchBilledInvoicesForCustomer = async (customerCode) => {

        const code = String(customerCode ?? '').trim();

        if (!code) {
            return [];
        }

        const query = buildQuery([
            `${INVOICE_FIELDS.customerCode} = "${escapeQueryValue(code)}"`,
            PaymentCreateV2.buildBilledInvoiceStatusCondition(),
        ], {
            orderBy: 'invoice_date asc, invoice_no asc',
        });

        const fields = [
            '$id',
            INVOICE_FIELDS.invoiceNo,
            INVOICE_FIELDS.invoiceDate,
            INVOICE_FIELDS.invoiceStatus,
            INVOICE_FIELDS.invoiceAmount,
            INVOICE_FIELDS.total,
            INVOICE_FIELDS.paymentAmount,
            INVOICE_FIELDS.discountAmount,
            INVOICE_FIELDS.paymentStatus,
            INVOICE_FIELDS.billingFrom,
            INVOICE_FIELDS.billingTo,
        ];

        const records = await fetchAllRecords(INVOICE_APP_ID, query, fields);

        return PaymentCreateV2.sortInvoicesOldestFirst(records);

    };

    PaymentCreateV2.computeInvoiceOpenBalance = (invoiceRecord, paymentRecords, excludePaymentRecordId = null) => {

        const invoiceNo = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo)).trim();
        const target = PaymentCreateV2.getBillingTarget(invoiceRecord);
        const totals = PaymentCreateV2.aggregateInvoiceFromPayments(
            paymentRecords,
            invoiceNo,
            excludePaymentRecordId
        );
        const settled = totals.cash + totals.fee + totals.discount;

        return Math.max(target - settled, 0);

    };

    PaymentCreateV2.fetchOpenInvoicesForCustomer = async (customerCode, excludePaymentRecordId = null) => {

        const billed = await PaymentCreateV2.fetchBilledInvoicesForCustomer(customerCode);
        const paymentRecords = await PaymentCreateV2.fetchAllActivePaymentRecords();

        return PaymentCreateV2.sortInvoicesOldestFirst(billed.filter((invoiceRecord) => {

            const target = PaymentCreateV2.getBillingTarget(invoiceRecord);

            if (target <= 0) {
                return false;
            }

            const open = PaymentCreateV2.computeInvoiceOpenBalance(
                invoiceRecord,
                paymentRecords,
                excludePaymentRecordId
            );

            return open > 0.0001;

        }));

    };

    const invoiceSortKey = (invoiceRecord) => {
        const date = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceDate) || '').trim();
        const no = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo) || '').trim();
        return `${date}\t${no}`;
    };

    const isBilledInvoiceStatus = (status) => (
        BILLED_INVOICE_STATUSES.includes(String(status ?? '').trim())
    );

    const isUnconfirmedInvoiceStatus = (status) => (
        UNCONFIRMED_INVOICE_STATUSES.includes(String(status ?? '').trim())
    );

    /**
     * 請求一覧から「直前の確定済み請求」を選ぶ（純関数・テスト用）。
     * 条件: status ∈ {請求済, 確定}、excludeInvoiceNo 以外、invoice_date desc / invoice_no desc。
     * 未確定（作成中・未請求）はソースにしない。取消も除外。
     */
    PaymentCreateV2.selectPriorBilledInvoice = (invoiceRecords, excludeInvoiceNo = '') => {

        const exclude = String(excludeInvoiceNo ?? '').trim();
        const billed = (invoiceRecords || [])
            .filter((invoiceRecord) => {
                const no = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo)).trim();
                if (exclude && no === exclude) {
                    return false;
                }
                return isBilledInvoiceStatus(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceStatus));
            })
            .sort((a, b) => (invoiceSortKey(a) < invoiceSortKey(b) ? 1 : -1));

        return billed[0] ?? null;

    };

    /**
     * 直前確定請求より新しい未確定請求があるか（警告用）。
     */
    PaymentCreateV2.findUnconfirmedAfterPrior = (invoiceRecords, priorInvoice, excludeInvoiceNo = '') => {

        const exclude = String(excludeInvoiceNo ?? '').trim();
        const priorKey = priorInvoice ? invoiceSortKey(priorInvoice) : '';

        return (invoiceRecords || []).find((invoiceRecord) => {
            const no = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo)).trim();
            if (exclude && no === exclude) {
                return false;
            }
            if (!isUnconfirmedInvoiceStatus(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceStatus))) {
                return false;
            }
            if (!priorInvoice) {
                return true;
            }
            return invoiceSortKey(invoiceRecord) > priorKey;
        }) ?? null;

    };

    /**
     * ヘッダー金額の純計算（kintone 不要）。
     * carry は常に前回税込請求額（gross）。入金反映後残高を carry に載せないため、
     * payment は前回請求への充当のみを差し引き、二重控除しない。
     */
    PaymentCreateV2.computeHeaderAmounts = ({
        priorBillingTarget = 0,
        paymentOnPriorInvoice = 0,
        carryOver: carryOverInput,
        periodPayment,
        currentInvoiceAmount = 0,
    } = {}) => {

        const carryOver = toNumber(carryOverInput ?? priorBillingTarget);
        const paymentAmount = toNumber(periodPayment ?? paymentOnPriorInvoice);
        const invoiceAmount = toNumber(currentInvoiceAmount);
        const carryForwardAmount = carryOver - paymentAmount;
        const balance = carryOver - paymentAmount + invoiceAmount;
        const currentBillingAmount = carryForwardAmount + invoiceAmount;

        return {
            carryOver,
            paymentAmount,
            carryForwardAmount,
            invoiceAmount,
            balance,
            currentBillingAmount,
        };

    };

    PaymentCreateV2.fetchLastBilledInvoiceForCustomer = async (customerCode, excludeInvoiceNo = '') => {

        const code = String(customerCode ?? '').trim();
        const exclude = String(excludeInvoiceNo ?? '').trim();

        if (!code) {
            return null;
        }

        const query = buildQuery([
            `${INVOICE_FIELDS.customerCode} = "${escapeQueryValue(code)}"`,
            PaymentCreateV2.buildBilledInvoiceStatusCondition(),
        ], {
            orderBy: 'invoice_date desc, invoice_no desc',
            limit: 20,
        });

        const response = await kintone.api(kintone.api.url('/k/v1/records', true), 'GET', {
            app: INVOICE_APP_ID,
            query,
            fields: [
                INVOICE_FIELDS.invoiceNo,
                INVOICE_FIELDS.invoiceDate,
                INVOICE_FIELDS.invoiceStatus,
                INVOICE_FIELDS.invoiceAmount,
                INVOICE_FIELDS.total,
            ],
        });

        const records = response.records ?? [];

        if (!exclude) {
            return records[0] ?? null;
        }

        return records.find((invoiceRecord) => (
            String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo)).trim() !== exclude
        )) ?? null;

    };

    /** 得意先の請求書一覧（繰越判定・未確定検出用） */
    PaymentCreateV2.fetchInvoicesForCustomerHeader = async (customerCode) => {

        const code = String(customerCode ?? '').trim();

        if (!code) {
            return [];
        }

        const query = buildQuery([
            `${INVOICE_FIELDS.customerCode} = "${escapeQueryValue(code)}"`,
        ], {
            orderBy: 'invoice_date desc, invoice_no desc',
        });

        return fetchAllRecords(INVOICE_APP_ID, query, [
            '$id',
            INVOICE_FIELDS.invoiceNo,
            INVOICE_FIELDS.invoiceDate,
            INVOICE_FIELDS.invoiceStatus,
            INVOICE_FIELDS.invoiceAmount,
            INVOICE_FIELDS.total,
            INVOICE_FIELDS.paymentAmount,
            INVOICE_FIELDS.discountAmount,
            INVOICE_FIELDS.paymentStatus,
            INVOICE_FIELDS.carryOver,
            INVOICE_FIELDS.balance,
            INVOICE_FIELDS.billingFrom,
            INVOICE_FIELDS.billingTo,
        ]);

    };

    /**
     * 前回請求額（App21 display_last_invoice_amount と同義）=
     * 請求済の最新1件の回収対象額。見つからない場合は App21 入金の表示値を参照。
     * ※請求書ヘッダー繰越では billed のみを使い、このフォールバックは入金画面用。
     */
    PaymentCreateV2.fetchDisplayLastInvoiceAmountFromLatestPayment = async (customerCode) => {

        const code = String(customerCode ?? '').trim();

        if (!code) {
            return 0;
        }

        const query = buildQuery([
            `${PAYMENT_FIELDS.customerCode} = "${escapeQueryValue(code)}"`,
        ], {
            orderBy: 'payment_date desc, レコード番号 desc',
            limit: 30,
        });

        const records = await fetchAllRecords(PAYMENT_APP_ID, query, [
            PAYMENT_FIELDS.paymentDate,
            PAYMENT_FIELDS.paymentRecordStatus,
            PAYMENT_FIELDS.displayLastInvoiceAmount,
        ]);

        for (const paymentRecord of records) {

            const status = String(
                getFieldValue(paymentRecord, PAYMENT_FIELDS.paymentRecordStatus) || RECORD_STATUS_ACTIVE
            ).trim();

            if (status === RECORD_STATUS_CANCEL) {
                continue;
            }

            const amount = toNumber(getFieldValue(paymentRecord, PAYMENT_FIELDS.displayLastInvoiceAmount));

            if (amount > 0) {
                return amount;
            }

        }

        return 0;

    };

    PaymentCreateV2.resolveDisplayLastInvoiceAmount = async (customerCode, excludeInvoiceNo = '') => {

        const code = String(customerCode ?? '').trim();
        const exclude = String(excludeInvoiceNo ?? '').trim();

        if (!code) {
            return 0;
        }

        const lastBilled = await PaymentCreateV2.fetchLastBilledInvoiceForCustomer(code, exclude);

        if (lastBilled) {
            return PaymentCreateV2.getBillingTarget(lastBilled);
        }

        const fromPayment = await PaymentCreateV2.fetchDisplayLastInvoiceAmountFromLatestPayment(code);

        if (fromPayment > 0) {
            return fromPayment;
        }

        if (exclude) {

            const latestAny = await PaymentCreateV2.fetchLastBilledInvoiceForCustomer(code, '');

            if (latestAny) {
                return PaymentCreateV2.getBillingTarget(latestAny);
            }

        }

        return 0;

    };

    const sumSettledFromTotals = (totals) => (
        toNumber(totals.cash) + toNumber(totals.fee) + toNumber(totals.discount)
    );

    const emptyHeaderRefresh = () => ({
        displayLastInvoiceAmount: 0,
        lastInvoiceAmount: 0,
        priorPaymentTotal: 0,
        paymentOnLastInvoice: 0,
        carryOverNet: 0,
        priorInvoiceNo: '',
        priorInvoiceDate: '',
        priorInvoiceStatus: '',
        priorSource: 'none',
        paymentScope: 'allocations_to_prior_billed_invoice',
        skippedUnconfirmedPrior: false,
        unconfirmedInvoiceNo: '',
        note: '新規得意先または請求済請求なし → 繰越0',
    });

    const isIssuedInvoiceStatus = (status) => (
        ISSUED_INVOICE_STATUSES.includes(String(status ?? '').trim())
    );

    PaymentCreateV2.isIssuedInvoiceStatus = isIssuedInvoiceStatus;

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

    const invoicePeriodEnd = (invoiceRecord) => (
        String(getFieldValue(invoiceRecord, INVOICE_FIELDS.billingTo) ?? '').trim()
        || String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceDate) ?? '').trim()
    );

    const invoicePeriodStart = (invoiceRecord) => (
        String(getFieldValue(invoiceRecord, INVOICE_FIELDS.billingFrom) ?? '').trim()
        || String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceDate) ?? '').trim()
    );

    PaymentCreateV2.sortInvoicesOldestFirst = (invoiceRecords) => (
        (invoiceRecords || []).slice().sort((a, b) => {
            const endA = invoicePeriodEnd(a);
            const endB = invoicePeriodEnd(b);

            if (endA !== endB) {
                return endA < endB ? -1 : 1;
            }

            const dateA = String(getFieldValue(a, INVOICE_FIELDS.invoiceDate) ?? '').trim();
            const dateB = String(getFieldValue(b, INVOICE_FIELDS.invoiceDate) ?? '').trim();

            if (dateA !== dateB) {
                return dateA < dateB ? -1 : 1;
            }

            const noA = String(getFieldValue(a, INVOICE_FIELDS.invoiceNo) ?? '').trim();
            const noB = String(getFieldValue(b, INVOICE_FIELDS.invoiceNo) ?? '').trim();

            if (noA === noB) {
                return 0;
            }

            return noA < noB ? -1 : 1;
        })
    );

    const paymentIsCancelled = (paymentRecord) => (
        String(getFieldValue(paymentRecord, PAYMENT_FIELDS.paymentRecordStatus) || RECORD_STATUS_ACTIVE).trim()
        === RECORD_STATUS_CANCEL
    );

    const allocationRowAmount = (rowValue) => {

        const cash = toNumber(rowValue?.[ALLOCATION_FIELDS.cashAllocation]?.value);
        const fee = toNumber(rowValue?.[ALLOCATION_FIELDS.feeAllocation]?.value);
        const discount = toNumber(rowValue?.[ALLOCATION_FIELDS.discountAllocation]?.value);
        const split = cash + fee + discount;

        if (split !== 0) {
            return split;
        }

        return toNumber(rowValue?.[ALLOCATION_FIELDS.allocationAmount]?.value);

    };

    const paymentWriteoffAmount = (paymentRecord) => {

        const writeoff = toNumber(getFieldValue(paymentRecord, PAYMENT_FIELDS.writeoffAmount));

        if (writeoff !== 0) {
            return writeoff;
        }

        const header = toNumber(getFieldValue(paymentRecord, PAYMENT_FIELDS.paymentAmount))
            + toNumber(getFieldValue(paymentRecord, PAYMENT_FIELDS.fee))
            + toNumber(getFieldValue(paymentRecord, PAYMENT_FIELDS.discountAmount));

        if (header !== 0) {
            return header;
        }

        const table = paymentRecord?.[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];

        return rows.reduce((sum, row) => sum + allocationRowAmount(row?.value), 0);

    };

    const paymentAllocationParts = (paymentRecord) => {

        const table = paymentRecord?.[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];
        let allocated = 0;
        let blank = 0;

        rows.forEach((row) => {
            const amount = allocationRowAmount(row?.value);
            const invoiceNo = String(row?.value?.[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();

            if (!invoiceNo) {
                blank += amount;
                return;
            }

            allocated += amount;
        });

        return { allocated, blank };

    };

    PaymentCreateV2.periodsOverlap = (left, right) => {

        const leftStart = invoicePeriodStart(left);
        const leftEnd = invoicePeriodEnd(left);
        const rightStart = invoicePeriodStart(right);
        const rightEnd = invoicePeriodEnd(right);

        if (!leftStart || !leftEnd || !rightStart || !rightEnd) {
            return false;
        }

        return leftStart <= rightEnd && rightStart <= leftEnd;

    };

    PaymentCreateV2.findOverlappingInvoice = (invoiceRecords, candidate, excludeInvoiceNo = '') => {

        const exclude = String(excludeInvoiceNo ?? '').trim();

        return (invoiceRecords || []).find((invoiceRecord) => {
            const status = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceStatus) ?? '').trim();
            const invoiceNo = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo) ?? '').trim();

            if (status === INVOICE_STATUS_CANCEL) {
                return false;
            }

            if (exclude && invoiceNo === exclude) {
                return false;
            }

            return PaymentCreateV2.periodsOverlap(invoiceRecord, candidate);
        }) ?? null;

    };

    /**
     * 帳票金額。発行済みレコードは書き換えず、次回請求の繰越計算に使う。
     * 前回請求残高 = billing_from 前日までの先行請求未収 − 同日までの未充当
     * 今回入金額 = billing_from から billing_to までの取消以外の入金
     */
    PaymentCreateV2.computeStatementSnapshot = (invoiceRecords, paymentRecords, options = {}) => {

        const customerCode = String(options.customerCode ?? '').trim();
        const billingFrom = String(options.billingFrom ?? '').trim();
        const billingTo = String(options.billingTo ?? '').trim();
        const excludeInvoiceNo = String(options.excludeInvoiceNo ?? '').trim();
        const invoiceAmount = toNumber(options.invoiceAmount);
        const cutoff = dayBefore(billingFrom);

        const prior = [];
        let unpaidTotal = 0;
        let overlapInvoiceNo = '';

        (invoiceRecords || []).forEach((invoiceRecord) => {

            const status = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceStatus) ?? '').trim();
            const invoiceNo = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo) ?? '').trim();
            const invoiceCustomer = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.customerCode) ?? '').trim();

            if (customerCode && invoiceCustomer && invoiceCustomer !== customerCode) {
                return;
            }

            if (excludeInvoiceNo && invoiceNo === excludeInvoiceNo) {
                return;
            }

            if (status === INVOICE_STATUS_CANCEL || !isBilledInvoiceStatus(status)) {
                return;
            }

            const periodEnd = invoicePeriodEnd(invoiceRecord);

            if (!billingFrom || !periodEnd || periodEnd >= billingFrom) {
                if (billingFrom && PaymentCreateV2.periodsOverlap(invoiceRecord, {
                    billing_from: { value: billingFrom },
                    billing_to: { value: billingTo || billingFrom },
                    invoice_date: { value: billingFrom },
                })) {
                    overlapInvoiceNo = invoiceNo;
                }
                return;
            }

            const target = PaymentCreateV2.getBillingTarget(invoiceRecord);
            let settled = 0;

            (paymentRecords || []).forEach((paymentRecord) => {

                if (paymentIsCancelled(paymentRecord)) {
                    return;
                }

                const paymentCustomer = String(getFieldValue(paymentRecord, PAYMENT_FIELDS.customerCode) ?? '').trim();

                if (customerCode && paymentCustomer && paymentCustomer !== customerCode) {
                    return;
                }

                const paymentDate = String(getFieldValue(paymentRecord, PAYMENT_FIELDS.paymentDate) ?? '').trim();

                if (!paymentDate || (cutoff && paymentDate > cutoff)) {
                    return;
                }

                const table = paymentRecord?.[PAYMENT_FIELDS.allocationTable];
                const rows = Array.isArray(table?.value) ? table.value : [];

                rows.forEach((row) => {
                    const rowInvoiceNo = String(row?.value?.[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();

                    if (rowInvoiceNo === invoiceNo) {
                        settled += allocationRowAmount(row?.value);
                    }
                });

            });

            const unpaid = target - settled;
            unpaidTotal += unpaid;
            prior.push({ invoiceNo, unpaid, target, settled, periodEnd });

        });

        let unallocatedBefore = 0;
        let periodPayment = 0;
        let unallocatedInPeriod = 0;

        (paymentRecords || []).forEach((paymentRecord) => {

            if (paymentIsCancelled(paymentRecord)) {
                return;
            }

            const paymentCustomer = String(getFieldValue(paymentRecord, PAYMENT_FIELDS.customerCode) ?? '').trim();

            if (customerCode && paymentCustomer && paymentCustomer !== customerCode) {
                return;
            }

            const paymentDate = String(getFieldValue(paymentRecord, PAYMENT_FIELDS.paymentDate) ?? '').trim();

            if (!paymentDate) {
                return;
            }

            const parts = paymentAllocationParts(paymentRecord);
            const writeoff = paymentWriteoffAmount(paymentRecord);
            const leftover = Math.max(writeoff - parts.allocated - parts.blank, 0);
            const unallocated = parts.blank + leftover;

            if (cutoff && paymentDate <= cutoff) {
                unallocatedBefore += unallocated;
            }

            if (billingFrom && billingTo && paymentDate >= billingFrom && paymentDate <= billingTo) {
                periodPayment += writeoff;
                unallocatedInPeriod += unallocated;
            }

        });

        const carryOver = unpaidTotal - unallocatedBefore;
        const amounts = PaymentCreateV2.computeHeaderAmounts({
            carryOver,
            periodPayment,
            currentInvoiceAmount: invoiceAmount,
        });

        return {
            carryOver,
            paymentAmount: periodPayment,
            periodPayment,
            invoiceAmount,
            balance: amounts.balance,
            currentBillingAmount: amounts.currentBillingAmount,
            carryForwardAmount: amounts.carryForwardAmount,
            unallocatedBefore,
            unallocatedInPeriod,
            advanceAmount: carryOver < 0 ? Math.abs(carryOver) : 0,
            prior,
            overlapInvoiceNo,
            cutoff,
            billingFrom,
            billingTo,
        };

    };

    PaymentCreateV2.allowsZeroSalesInvoice = (snapshot) => {

        if (!snapshot) {
            return false;
        }

        const carryForward = toNumber(snapshot.carryOver) - toNumber(snapshot.paymentAmount);

        return Math.abs(carryForward) > 0.0001
            || toNumber(snapshot.advanceAmount) > 0.0001
            || toNumber(snapshot.unallocatedBefore) > 0.0001
            || toNumber(snapshot.unallocatedInPeriod) > 0.0001;

    };

    PaymentCreateV2.buildInvoiceCollectionUpdate = (invoiceRecord, paymentRecords) => {

        const invoiceNo = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo) ?? '').trim();
        const billingTarget = PaymentCreateV2.getBillingTarget(invoiceRecord);
        const totals = PaymentCreateV2.aggregateInvoiceFromPayments(paymentRecords, invoiceNo, null);
        const settled = totals.cash + totals.fee + totals.discount;
        const paymentStatus = billingTarget <= 0
            ? PAYMENT_STATUS_PAID
            : PaymentCreateV2.derivePaymentStatus(settled, billingTarget);

        return {
            [INVOICE_FIELDS.discountAmount]: { value: String(totals.discount) },
            [INVOICE_FIELDS.paymentStatus]: { value: paymentStatus },
        };

    };

    /**
     * 請求書ヘッダー用の繰越・入金を App21/35 から再集計（絶対再計算）。
     * 発行済み請求の保存値は、呼び出し側で上書きしない。
     *
     * @param {string} customerCode
     * @param {{ excludeInvoiceNo?: string, billingFrom?: string, billingTo?: string, invoiceAmount?: number }} options
     */
    PaymentCreateV2.computeInvoiceHeaderRefresh = async (customerCode, options = {}) => {

        const code = String(customerCode ?? '').trim();
        const excludeInvoiceNo = String(options.excludeInvoiceNo ?? '').trim();

        if (!code) {
            return emptyHeaderRefresh();
        }

        const [customerInvoices, paymentRecords] = await Promise.all([
            PaymentCreateV2.fetchInvoicesForCustomerHeader(code),
            PaymentCreateV2.fetchAllActivePaymentRecords(),
        ]);

        const billingFrom = String(options.billingFrom ?? '').trim();
        const billingTo = String(options.billingTo ?? '').trim();
        const invoiceAmount = toNumber(options.invoiceAmount);
        const snapshot = PaymentCreateV2.computeStatementSnapshot(customerInvoices, paymentRecords, {
            customerCode: code,
            billingFrom,
            billingTo,
            excludeInvoiceNo,
            invoiceAmount,
        });

        const lastInvoice = PaymentCreateV2.selectPriorBilledInvoice(
            customerInvoices,
            excludeInvoiceNo
        );
        const unconfirmed = PaymentCreateV2.findUnconfirmedAfterPrior(
            customerInvoices,
            lastInvoice,
            excludeInvoiceNo
        );

        let note = `前回請求残高 ${snapshot.carryOver}、今回入金額 ${snapshot.paymentAmount}`;

        if (!billingFrom || !billingTo) {
            note = '請求対象期間（billing_from / billing_to）が未設定のため繰越を計算できない';
        } else if (snapshot.overlapInvoiceNo) {
            note = `同一期間の請求 ${snapshot.overlapInvoiceNo} と重なるため、その請求は繰越に含めない`;
        }

        return {
            displayLastInvoiceAmount: snapshot.carryOver,
            lastInvoiceAmount: snapshot.carryOver,
            priorPaymentTotal: snapshot.paymentAmount,
            paymentOnLastInvoice: snapshot.paymentAmount,
            carryOver: snapshot.carryOver,
            paymentAmount: snapshot.paymentAmount,
            carryOverNet: snapshot.carryOver,
            unallocatedBefore: snapshot.unallocatedBefore,
            unallocatedInPeriod: snapshot.unallocatedInPeriod,
            advanceAmount: snapshot.advanceAmount,
            prior: snapshot.prior,
            overlapInvoiceNo: snapshot.overlapInvoiceNo,
            priorInvoiceNo: lastInvoice
                ? String(getFieldValue(lastInvoice, INVOICE_FIELDS.invoiceNo)).trim()
                : '',
            priorInvoiceDate: lastInvoice
                ? String(getFieldValue(lastInvoice, INVOICE_FIELDS.invoiceDate)).trim()
                : '',
            priorInvoiceStatus: lastInvoice
                ? String(getFieldValue(lastInvoice, INVOICE_FIELDS.invoiceStatus)).trim()
                : '',
            priorSource: lastInvoice ? 'billed' : 'none',
            paymentScope: 'period_payments_and_cutoff_unpaid',
            skippedUnconfirmedPrior: Boolean(unconfirmed),
            unconfirmedInvoiceNo: unconfirmed
                ? String(getFieldValue(unconfirmed, INVOICE_FIELDS.invoiceNo)).trim()
                : '',
            note,
        };

    };

    /** 請求後残高 = 前回請求残高 − 今回入金額 ＋ 当月税込売上 */
    PaymentCreateV2.calculateInvoiceHeaderBalance = (carryOver, invoiceAmount, paymentAmount) => (
        toNumber(carryOver) - toNumber(paymentAmount) + toNumber(invoiceAmount)
    );

    /**
     * computeInvoiceHeaderRefresh の結果を請求書レコードへ反映（絶対上書き）。
     * carry_over … 前回請求残高
     * payment_amount … 請求対象期間内の入金。発行後の充当では上書きしない
     * invoice_amount … 当月税込売上
     * balance … carry_over − payment_amount + invoice_amount
     */
    PaymentCreateV2.applyInvoiceHeaderRefreshToRecord = (record, refresh) => {

        const issued = isIssuedInvoiceStatus(getFieldValue(record, INVOICE_FIELDS.invoiceStatus));
        const invoiceAmount = PaymentCreateV2.getBillingTarget(record);
        const carryOver = issued
            ? toNumber(getFieldValue(record, INVOICE_FIELDS.carryOver))
            : toNumber(refresh?.carryOver ?? refresh?.displayLastInvoiceAmount);
        const paymentAmount = issued
            ? toNumber(getFieldValue(record, INVOICE_FIELDS.paymentAmount))
            : toNumber(refresh?.paymentAmount ?? refresh?.paymentOnLastInvoice);
        const amounts = PaymentCreateV2.computeHeaderAmounts({
            carryOver,
            periodPayment: paymentAmount,
            currentInvoiceAmount: invoiceAmount,
        });

        if (!issued) {
            setNumberField(record, INVOICE_FIELDS.carryOver, amounts.carryOver);
            setNumberField(record, INVOICE_FIELDS.paymentAmount, amounts.paymentAmount);

            if (record[INVOICE_FIELDS.balance]) {
                setNumberField(record, INVOICE_FIELDS.balance, amounts.balance);
            }
        }

        return {
            carryOver: amounts.carryOver,
            paymentAmount: amounts.paymentAmount,
            displayLastInvoiceAmount: amounts.carryOver,
            lastInvoiceAmount: amounts.carryOver,
            carryOverNet: toNumber(refresh?.carryOverNet),
            unallocatedBefore: toNumber(refresh?.unallocatedBefore),
            unallocatedInPeriod: toNumber(refresh?.unallocatedInPeriod),
            advanceAmount: toNumber(refresh?.advanceAmount),
            balance: issued
                ? toNumber(getFieldValue(record, INVOICE_FIELDS.balance))
                : amounts.balance,
            carryForwardAmount: amounts.carryForwardAmount,
            currentBillingAmount: amounts.currentBillingAmount,
            priorInvoiceNo: refresh?.priorInvoiceNo || '',
            priorInvoiceDate: refresh?.priorInvoiceDate || '',
            priorInvoiceStatus: refresh?.priorInvoiceStatus || '',
            priorSource: refresh?.priorSource || 'none',
            skippedUnconfirmedPrior: Boolean(refresh?.skippedUnconfirmedPrior),
            unconfirmedInvoiceNo: refresh?.unconfirmedInvoiceNo || '',
            issuedPreserved: issued,
            note: refresh?.note || '',
        };

    };

    /**
     * 一括作成など REST POST 用レコード payload に繰越・入金を反映。
     * buildMonthlyInvoiceRecord の carryOver=0 固定を置き換える。
     */
    PaymentCreateV2.applyInvoiceHeaderRefreshToRestPayload = (payload, refresh) => {

        if (!payload || typeof payload !== 'object') {
            return payload;
        }

        const invoiceAmount = toNumber(
            payload[INVOICE_FIELDS.invoiceAmount]?.value
            ?? payload[INVOICE_FIELDS.total]?.value
        );
        const displayAmount = toNumber(
            refresh?.carryOver ?? refresh?.displayLastInvoiceAmount ?? refresh?.lastInvoiceAmount
        );
        const paymentTotal = toNumber(refresh?.paymentAmount ?? refresh?.paymentOnLastInvoice);
        const amounts = PaymentCreateV2.computeHeaderAmounts({
            carryOver: displayAmount,
            periodPayment: paymentTotal,
            currentInvoiceAmount: invoiceAmount,
        });

        payload[INVOICE_FIELDS.carryOver] = { value: String(amounts.carryOver) };
        payload[INVOICE_FIELDS.paymentAmount] = { value: String(amounts.paymentAmount) };
        delete payload[INVOICE_FIELDS.balance];
        delete payload[INVOICE_FIELDS.displayLastInvoiceAmount];
        delete payload[INVOICE_FIELDS.accountsReceivable];
        delete payload[INVOICE_FIELDS.collectionStatus];
        delete payload[INVOICE_FIELDS.paymentBalance];
        delete payload[INVOICE_FIELDS.paymentDate];
        delete payload[INVOICE_FIELDS.lastPaymentDate];

        return {
            payload,
            applied: {
                carryOver: amounts.carryOver,
                paymentAmount: amounts.paymentAmount,
                balance: amounts.balance,
                carryForwardAmount: amounts.carryForwardAmount,
                priorInvoiceNo: refresh?.priorInvoiceNo || '',
                priorSource: refresh?.priorSource || 'none',
                note: refresh?.note || '',
            },
        };

    };

    PaymentCreateV2.enrichRestPayloadWithHeaderRefresh = async (
        payload,
        customerCode,
        options = {}
    ) => {

        const refresh = await PaymentCreateV2.computeInvoiceHeaderRefresh(
            customerCode,
            {
                ...options,
                billingFrom: options.billingFrom
                    ?? payload?.[INVOICE_FIELDS.billingFrom]?.value
                    ?? '',
                billingTo: options.billingTo
                    ?? payload?.[INVOICE_FIELDS.billingTo]?.value
                    ?? '',
                invoiceAmount: options.invoiceAmount
                    ?? payload?.[INVOICE_FIELDS.invoiceAmount]?.value
                    ?? payload?.[INVOICE_FIELDS.total]?.value
                    ?? 0,
            }
        );

        return PaymentCreateV2.applyInvoiceHeaderRefreshToRestPayload(payload, refresh);

    };

    PaymentCreateV2.refreshInvoiceHeaderFromPayments = async (record, options = {}) => {

        const customerCode = String(getFieldValue(record, INVOICE_FIELDS.customerCode)).trim();
        const excludeInvoiceNo = String(
            options.excludeInvoiceNo
            ?? getFieldValue(record, INVOICE_FIELDS.invoiceNo)
            ?? ''
        ).trim();

        if (isIssuedInvoiceStatus(getFieldValue(record, INVOICE_FIELDS.invoiceStatus))) {
            return PaymentCreateV2.applyInvoiceHeaderRefreshToRecord(record, {
                carryOver: getFieldValue(record, INVOICE_FIELDS.carryOver),
                paymentAmount: getFieldValue(record, INVOICE_FIELDS.paymentAmount),
                note: '発行済みのため帳票金額は保存値のまま',
            });
        }

        const refresh = await PaymentCreateV2.computeInvoiceHeaderRefresh(customerCode, {
            excludeInvoiceNo,
            billingFrom: getFieldValue(record, INVOICE_FIELDS.billingFrom),
            billingTo: getFieldValue(record, INVOICE_FIELDS.billingTo),
            invoiceAmount: PaymentCreateV2.getBillingTarget(record),
        });

        return PaymentCreateV2.applyInvoiceHeaderRefreshToRecord(record, refresh);

    };

    PaymentCreateV2.BILLED_INVOICE_STATUSES = BILLED_INVOICE_STATUSES;
    PaymentCreateV2.QUERY_BILLED_INVOICE_STATUSES = QUERY_BILLED_INVOICE_STATUSES;
    PaymentCreateV2.APP35_INVOICE_STATUS_OPTIONS = APP35_INVOICE_STATUS_OPTIONS;
    PaymentCreateV2.UNCONFIRMED_INVOICE_STATUSES = UNCONFIRMED_INVOICE_STATUSES;
    PaymentCreateV2.isBilledInvoiceStatus = isBilledInvoiceStatus;
    PaymentCreateV2.isUnconfirmedInvoiceStatus = isUnconfirmedInvoiceStatus;

    PaymentCreateV2.computeWriteoffAmount = (record) => (
        toNumber(getFieldValue(record, PAYMENT_FIELDS.paymentAmount))
        + toNumber(getFieldValue(record, PAYMENT_FIELDS.fee))
        + toNumber(getFieldValue(record, PAYMENT_FIELDS.discountAmount))
    );

    PaymentCreateV2.sumAllocationAmount = (record) => {

        const table = record[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];
        let sum = 0;

        rows.forEach((row) => {

            const amount = toNumber(row?.value?.[ALLOCATION_FIELDS.allocationAmount]?.value);

            if (amount === 0) {
                return;
            }

            sum += amount;

        });

        return sum;

    };

    PaymentCreateV2.splitWriteoffToRows = (record) => {

        let cashPool = toNumber(getFieldValue(record, PAYMENT_FIELDS.paymentAmount));
        let feePool = toNumber(getFieldValue(record, PAYMENT_FIELDS.fee));
        let discountPool = toNumber(getFieldValue(record, PAYMENT_FIELDS.discountAmount));

        const table = record[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];

        rows.forEach((row) => {

            const rowValue = row.value ?? {};
            let remaining = toNumber(rowValue[ALLOCATION_FIELDS.allocationAmount]?.value);

            const cash = Math.min(Math.max(remaining, 0), cashPool);
            remaining -= cash;
            cashPool -= cash;

            const feePart = Math.min(Math.max(remaining, 0), feePool);
            remaining -= feePart;
            feePool -= feePart;

            const discountPart = Math.min(Math.max(remaining, 0), discountPool);
            remaining -= discountPart;
            discountPool -= discountPart;

            rowValue[ALLOCATION_FIELDS.cashAllocation] = { type: 'NUMBER', value: String(cash) };
            rowValue[ALLOCATION_FIELDS.feeAllocation] = { type: 'NUMBER', value: String(feePart) };
            rowValue[ALLOCATION_FIELDS.discountAllocation] = { type: 'NUMBER', value: String(discountPart) };

            const balanceBefore = toNumber(rowValue[ALLOCATION_FIELDS.balanceBefore]?.value);
            const allocation = toNumber(rowValue[ALLOCATION_FIELDS.allocationAmount]?.value);

            rowValue[ALLOCATION_FIELDS.balanceAfter] = {
                type: 'NUMBER',
                value: String(Math.max(balanceBefore - allocation, 0)),
            };

        });

    };

    /**
     * 請求へ実際に充てた額。今回充当額を使い、現金・手数料・値引きの分割額は足さない。
     * 保存時の分割後は、今回充当額 = 現金充当 + 手数料充当 + 値引充当 になる。
     * 請求番号が空の未充当は含めない。行の入金前残高があるときは、その請求の未収を超えて減らさない。
     */
    PaymentCreateV2.computeAllocatedUnpaidReduction = (record) => {

        const table = record?.[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];
        let reduction = 0;

        rows.forEach((row) => {

            const rowValue = row?.value ?? {};
            const invoiceNo = String(rowValue[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();

            if (!invoiceNo) {
                return;
            }

            // 充当額そのものを使う。現金・手数料・値引きの分割額は足さない。
            // 入金額だけ変えて充当額が同じなら、分割途中でも未収の減額は変えない。
            let amount = toNumber(rowValue[ALLOCATION_FIELDS.allocationAmount]?.value);
            const balanceBeforeRaw = rowValue[ALLOCATION_FIELDS.balanceBefore]?.value;

            if (balanceBeforeRaw !== null && balanceBeforeRaw !== undefined && String(balanceBeforeRaw).trim() !== '') {
                amount = Math.min(amount, Math.max(toNumber(balanceBeforeRaw), 0));
            }

            if (amount > 0) {
                reduction += amount;
            }

        });

        return reduction;

    };

    PaymentCreateV2.buildAllocationSignature = (record) => {

        const table = record?.[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];

        return rows.map((row) => {

            const rowValue = row?.value ?? {};
            const invoiceNo = String(rowValue[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();
            const amount = toNumber(rowValue[ALLOCATION_FIELDS.allocationAmount]?.value);

            if (amount === 0) {
                return '';
            }

            return `${invoiceNo}:${amount}`;

        }).filter(Boolean).join('|');

    };

    PaymentCreateV2.captureDisplayBalances = (record) => ({
        customerCode: String(getFieldValue(record, PAYMENT_FIELDS.customerCode) ?? '').trim(),
        lastInvoiceAmount: String(getFieldValue(record, PAYMENT_FIELDS.displayLastInvoiceAmount) ?? ''),
        currentBalance: String(getFieldValue(record, PAYMENT_FIELDS.displayCurrentBalance) ?? ''),
        balanceAfter: String(getFieldValue(record, PAYMENT_FIELDS.displayBalanceAfter) ?? ''),
        allocationSignature: PaymentCreateV2.buildAllocationSignature(record),
    });

    PaymentCreateV2.restoreFrozenDisplayBalances = (record, frozen, options = {}) => {

        if (!record || !frozen) {
            return;
        }

        setNumberField(record, PAYMENT_FIELDS.displayLastInvoiceAmount, toNumber(frozen.lastInvoiceAmount));
        setNumberField(record, PAYMENT_FIELDS.displayCurrentBalance, toNumber(frozen.currentBalance));

        if (options.restoreBalanceAfter) {
            setNumberField(record, PAYMENT_FIELDS.displayBalanceAfter, toNumber(frozen.balanceAfter));
        }

    };

    PaymentCreateV2.allocationSignatureUnchanged = (record, frozen) => (
        Boolean(frozen)
        && PaymentCreateV2.buildAllocationSignature(record) === String(frozen.allocationSignature ?? '')
    );

    /**
     * 保存済みの充当を含む、今の請求未収。未充当は請求未収を減らさない。
     * screenRecord があるときは、その入金の画面上の充当で保存済みの同じ入金を置き換える。
     */
    PaymentCreateV2.computeCustomerCurrentUnpaid = async (customerCode, screenRecord = null) => {

        const code = String(customerCode ?? '').trim();

        if (!code) {
            return {
                invoiceUnpaidTotal: 0,
                unallocated: 0,
            };
        }

        const [invoiceRecords, paymentRecords] = await Promise.all([
            PaymentCreateV2.fetchBilledInvoicesForCustomer(code),
            PaymentCreateV2.fetchAllActivePaymentRecords(),
        ]);

        let recordsForBalance = paymentRecords;

        if (screenRecord) {

            const screenId = String(screenRecord.$id?.value ?? '').trim();

            if (screenId) {
                recordsForBalance = paymentRecords.map((paymentRecord) => (
                    String(paymentRecord.$id?.value ?? '') === screenId ? screenRecord : paymentRecord
                ));
            } else {
                recordsForBalance = paymentRecords.concat([screenRecord]);
            }

        }

        const balances = PaymentCreateV2.computeCustomerBalances(invoiceRecords, recordsForBalance, code);

        return {
            invoiceUnpaidTotal: balances.invoiceUnpaidTotal,
            unallocated: balances.unallocated,
        };

    };

    PaymentCreateV2.applyHeaderCalculations = (record, options = {}) => {

        const writeoff = PaymentCreateV2.computeWriteoffAmount(record);
        const allocationTotal = PaymentCreateV2.sumAllocationAmount(record);
        const diff = writeoff - allocationTotal;
        const currentBalance = toNumber(getFieldValue(record, PAYMENT_FIELDS.displayCurrentBalance));
        const unpaidReduction = PaymentCreateV2.computeAllocatedUnpaidReduction(record);

        setNumberField(record, PAYMENT_FIELDS.writeoffAmount, writeoff);
        setNumberField(record, PAYMENT_FIELDS.allocationTotal, allocationTotal);
        setNumberField(record, PAYMENT_FIELDS.allocationDiff, diff);

        if (!options.preserveBalanceAfter) {
            setNumberField(
                record,
                PAYMENT_FIELDS.displayBalanceAfter,
                Math.max(currentBalance - unpaidReduction, 0)
            );
        }

    };

    const ALLOCATION_SNAPSHOT_FIELDS = [
        ALLOCATION_FIELDS.invoiceRecordId,
        ALLOCATION_FIELDS.invoiceDate,
        ALLOCATION_FIELDS.invoiceAmount,
        ALLOCATION_FIELDS.billingTargetAmount,
        ALLOCATION_FIELDS.paidTotalBefore,
        ALLOCATION_FIELDS.discountTotalBefore,
        ALLOCATION_FIELDS.balanceBefore,
        ALLOCATION_FIELDS.balanceAfter,
    ];

    const writeSnapshotNumber = (rowValue, fieldCode, value) => {
        rowValue[fieldCode] = { type: 'NUMBER', value: String(value) };
    };

    PaymentCreateV2.captureAllocationRowSnapshots = (record) => {

        const table = record?.[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];
        const saved = {};

        rows.forEach((row) => {

            const rowId = String(row?.id ?? '').trim();

            if (!rowId) {
                return;
            }

            const rowValue = row.value ?? {};
            const snapshot = {
                invoiceNo: String(rowValue[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim(),
                allocationAmount: String(rowValue[ALLOCATION_FIELDS.allocationAmount]?.value ?? ''),
                fields: {},
            };

            ALLOCATION_SNAPSHOT_FIELDS.forEach((fieldCode) => {
                snapshot.fields[fieldCode] = rowValue[fieldCode]
                    ? { ...rowValue[fieldCode] }
                    : null;
            });

            saved[rowId] = snapshot;

        });

        return saved;

    };

    const restoreSavedAllocationRow = (row, savedRow) => {

        const rowValue = row.value ?? {};

        ALLOCATION_SNAPSHOT_FIELDS.forEach((fieldCode) => {
            if (savedRow.fields[fieldCode]) {
                rowValue[fieldCode] = { ...savedRow.fields[fieldCode] };
            }
        });

        const allocation = toNumber(rowValue[ALLOCATION_FIELDS.allocationAmount]?.value);
        const savedAllocation = toNumber(savedRow.allocationAmount);

        if (Math.abs(allocation - savedAllocation) > 0.0001) {
            const balanceBefore = toNumber(rowValue[ALLOCATION_FIELDS.balanceBefore]?.value);
            writeSnapshotNumber(
                rowValue,
                ALLOCATION_FIELDS.balanceAfter,
                Math.max(balanceBefore - allocation, 0)
            );
        }

        row.value = rowValue;

    };

    const refreshOneAllocationRow = async (row, paymentRecords, excludePaymentRecordId) => {

        const rowValue = row.value ?? {};
        const invoiceNo = String(rowValue[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();

        if (!invoiceNo) {
            return;
        }

        const invoiceRecord = await PaymentCreateV2.fetchInvoiceRecordByNo(invoiceNo);
        const billingTarget = invoiceRecord
            ? PaymentCreateV2.getBillingTarget(invoiceRecord)
            : toNumber(rowValue[ALLOCATION_FIELDS.billingTargetAmount]?.value);

        const totals = PaymentCreateV2.aggregateInvoiceFromPayments(
            paymentRecords,
            invoiceNo,
            excludePaymentRecordId
        );

        const paidCash = totals.cash + totals.fee;
        const paidDiscount = totals.discount;
        const balanceBefore = Math.max(billingTarget - paidCash - paidDiscount, 0);
        const allocation = toNumber(rowValue[ALLOCATION_FIELDS.allocationAmount]?.value);

        writeSnapshotNumber(rowValue, ALLOCATION_FIELDS.billingTargetAmount, billingTarget);
        writeSnapshotNumber(rowValue, ALLOCATION_FIELDS.paidTotalBefore, paidCash);
        writeSnapshotNumber(rowValue, ALLOCATION_FIELDS.discountTotalBefore, paidDiscount);
        writeSnapshotNumber(rowValue, ALLOCATION_FIELDS.balanceBefore, balanceBefore);
        writeSnapshotNumber(rowValue, ALLOCATION_FIELDS.balanceAfter, Math.max(balanceBefore - allocation, 0));
        row.value = rowValue;

    };

    PaymentCreateV2.refreshRowSnapshots = async (record, excludePaymentRecordId = null) => {

        const paymentRecords = await PaymentCreateV2.fetchAllActivePaymentRecords();
        const table = record[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];

        for (let index = 0; index < rows.length; index += 1) {
            await refreshOneAllocationRow(rows[index], paymentRecords, excludePaymentRecordId);
        }

    };

    /**
     * 編集時は、請求番号が変わっていない既存行の保存値を残す。
     * 請求番号を変えた行と、行 ID のない新しい行だけ、この入金を除いて残高を取り直す。
     * 行オブジェクトと行 ID は作り直さない。
     */
    PaymentCreateV2.refreshChangedAllocationRows = async (record, excludePaymentRecordId = null, savedRows = null) => {

        const table = record[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];
        const paymentRecords = await PaymentCreateV2.fetchAllActivePaymentRecords();

        for (let index = 0; index < rows.length; index += 1) {

            const row = rows[index];
            const rowId = String(row?.id ?? '').trim();
            const invoiceNo = String(row?.value?.[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();
            const savedRow = rowId && savedRows ? savedRows[rowId] : null;

            if (savedRow && savedRow.invoiceNo === invoiceNo) {
                restoreSavedAllocationRow(row, savedRow);
                continue;
            }

            await refreshOneAllocationRow(row, paymentRecords, excludePaymentRecordId);

        }

    };

    PaymentCreateV2.refreshCustomerDisplayAmounts = async (record, excludePaymentRecordId = null) => {

        const customerCode = String(getFieldValue(record, PAYMENT_FIELDS.customerCode)).trim();

        if (!customerCode) {
            setNumberField(record, PAYMENT_FIELDS.displayLastInvoiceAmount, 0);
            setNumberField(record, PAYMENT_FIELDS.displayCurrentBalance, 0);
            setNumberField(record, PAYMENT_FIELDS.displayBalanceAfter, 0);
            return;
        }

        const displayAmount = await PaymentCreateV2.resolveDisplayLastInvoiceAmount(customerCode);

        setNumberField(record, PAYMENT_FIELDS.displayLastInvoiceAmount, displayAmount);

        const paymentRecords = await PaymentCreateV2.fetchAllActivePaymentRecords();
        const billedInvoices = await PaymentCreateV2.fetchBilledInvoicesForCustomer(customerCode);
        let openTotal = 0;

        billedInvoices.forEach((invoiceRecord) => {

            openTotal += PaymentCreateV2.computeInvoiceOpenBalance(
                invoiceRecord,
                paymentRecords,
                excludePaymentRecordId
            );

        });

        setNumberField(record, PAYMENT_FIELDS.displayCurrentBalance, openTotal);
        PaymentCreateV2.splitWriteoffToRows(record);
        PaymentCreateV2.applyHeaderCalculations(record);

    };

    /**
     * 請求単位の未収と、顧客単位の差引残高を分ける。
     * 未充当入金は請求の未収を減らさない。顧客差引残高 = 請求未収合計 − 未充当。
     */
    PaymentCreateV2.computeCustomerBalances = (invoiceRecords, paymentRecords, customerCode) => {

        const code = String(customerCode ?? '').trim();
        let invoiceUnpaidTotal = 0;

        (invoiceRecords || []).forEach((invoiceRecord) => {

            const status = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceStatus) ?? '').trim();
            const invoiceCustomer = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.customerCode) ?? '').trim();

            if (!isIssuedInvoiceStatus(status)) {
                return;
            }

            if (code && invoiceCustomer && invoiceCustomer !== code) {
                return;
            }

            invoiceUnpaidTotal += PaymentCreateV2.computeInvoiceOpenBalance(invoiceRecord, paymentRecords);

        });

        let unallocated = 0;

        (paymentRecords || []).forEach((paymentRecord) => {

            if (paymentIsCancelled(paymentRecord)) {
                return;
            }

            const paymentCustomer = String(getFieldValue(paymentRecord, PAYMENT_FIELDS.customerCode) ?? '').trim();

            if (code && paymentCustomer && paymentCustomer !== code) {
                return;
            }

            const parts = paymentAllocationParts(paymentRecord);
            const writeoff = paymentWriteoffAmount(paymentRecord);
            const leftover = Math.max(writeoff - parts.allocated - parts.blank, 0);

            unallocated += parts.blank + leftover;

        });

        return {
            invoiceUnpaidTotal,
            unallocated,
            customerNet: invoiceUnpaidTotal - unallocated,
        };

    };

    PaymentCreateV2.buildAllocationRowFromInvoice = (invoiceRecord, paymentRecords, excludePaymentRecordId) => {

        const invoiceNo = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceNo)).trim();
        const billingTarget = PaymentCreateV2.getBillingTarget(invoiceRecord);
        const totals = PaymentCreateV2.aggregateInvoiceFromPayments(
            paymentRecords,
            invoiceNo,
            excludePaymentRecordId
        );
        const paidCash = totals.cash + totals.fee;
        const paidDiscount = totals.discount;
        const balanceBefore = Math.max(billingTarget - paidCash - paidDiscount, 0);

        return {
            value: {
                [ALLOCATION_FIELDS.invoiceNo]: {
                    type: 'SINGLE_LINE_TEXT',
                    value: invoiceNo,
                },
                [ALLOCATION_FIELDS.invoiceRecordId]: {
                    type: 'NUMBER',
                    value: String(invoiceRecord.$id.value),
                },
                [ALLOCATION_FIELDS.invoiceDate]: {
                    type: 'DATE',
                    value: getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceDate) || null,
                },
                [ALLOCATION_FIELDS.invoiceAmount]: {
                    type: 'NUMBER',
                    value: String(billingTarget),
                },
                [ALLOCATION_FIELDS.billingTargetAmount]: {
                    type: 'NUMBER',
                    value: String(billingTarget),
                },
                [ALLOCATION_FIELDS.paidTotalBefore]: {
                    type: 'NUMBER',
                    value: String(paidCash),
                },
                [ALLOCATION_FIELDS.discountTotalBefore]: {
                    type: 'NUMBER',
                    value: String(paidDiscount),
                },
                [ALLOCATION_FIELDS.balanceBefore]: {
                    type: 'NUMBER',
                    value: String(balanceBefore),
                },
                [ALLOCATION_FIELDS.allocationAmount]: {
                    type: 'NUMBER',
                    value: '',
                },
                [ALLOCATION_FIELDS.cashAllocation]: {
                    type: 'NUMBER',
                    value: '0',
                },
                [ALLOCATION_FIELDS.feeAllocation]: {
                    type: 'NUMBER',
                    value: '0',
                },
                [ALLOCATION_FIELDS.discountAllocation]: {
                    type: 'NUMBER',
                    value: '0',
                },
                [ALLOCATION_FIELDS.balanceAfter]: {
                    type: 'NUMBER',
                    value: String(balanceBefore),
                },
            },
        };

    };

    PaymentCreateV2.suggestAllocationAmounts = (record) => {

        let pool = PaymentCreateV2.computeWriteoffAmount(record);
        const table = record[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];

        rows.forEach((row) => {

            const rowValue = row.value ?? {};
            const balanceBefore = toNumber(rowValue[ALLOCATION_FIELDS.balanceBefore]?.value);

            if (pool <= 0 || balanceBefore <= 0) {
                rowValue[ALLOCATION_FIELDS.allocationAmount] = { type: 'NUMBER', value: '0' };
                return;
            }

            const alloc = Math.min(balanceBefore, pool);

            pool -= alloc;
            rowValue[ALLOCATION_FIELDS.allocationAmount] = { type: 'NUMBER', value: String(alloc) };

        });

    };

    /**
     * 今回充当額が未入力（合計0）で今回消込額があるとき、明細へ充当案を入れる。
     * ユーザーが既に充当額を入れている場合は何もしない。
     */
    /**
     * 今回消込額（入金＋手数料＋値引き）と充当額合計を一致させる。
     * 手数料だけ後から載った場合など、部分充当が残っているときも再按分する。
     */
    PaymentCreateV2.manualAllocationIsConsistent = (record) => {

        const writeoff = PaymentCreateV2.computeWriteoffAmount(record);
        const allocationTotal = PaymentCreateV2.sumAllocationAmount(record);

        if (writeoff <= 0 || Math.abs(writeoff - allocationTotal) > 0.0001) {
            return false;
        }

        const table = record[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];
        const invoiceNos = new Set();

        for (const row of rows) {

            const rowValue = row?.value ?? {};
            const invoiceNo = String(rowValue[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();
            const allocation = toNumber(rowValue[ALLOCATION_FIELDS.allocationAmount]?.value);
            const balanceBefore = toNumber(rowValue[ALLOCATION_FIELDS.balanceBefore]?.value);

            if (allocation <= 0) {
                continue;
            }

            if (!invoiceNo) {
                continue;
            }

            if (invoiceNos.has(invoiceNo) || allocation > balanceBefore + 0.0001) {
                return false;
            }

            invoiceNos.add(invoiceNo);

        }

        return allocationTotal > 0;

    };

    PaymentCreateV2.syncAllocationAmountsWithWriteoff = (record) => {

        const writeoff = PaymentCreateV2.computeWriteoffAmount(record);

        if (writeoff <= 0) {
            return false;
        }

        const allocationTotal = PaymentCreateV2.sumAllocationAmount(record);
        const needsResuggest = Math.abs(writeoff - allocationTotal) > 0.0001;

        // 手入力済みの充当は、合計がずれても充当案で置き換えない。
        if (needsResuggest && allocationTotal <= 0) {
            PaymentCreateV2.suggestAllocationAmounts(record);
        }

        PaymentCreateV2.splitWriteoffToRows(record);
        PaymentCreateV2.applyHeaderCalculations(record);

        return false;

    };

    PaymentCreateV2.autoFillAllocationIfEmpty = (record) => {

        const writeoff = PaymentCreateV2.computeWriteoffAmount(record);

        if (writeoff <= 0) {
            return false;
        }

        if (PaymentCreateV2.sumAllocationAmount(record) > 0) {
            return PaymentCreateV2.syncAllocationAmountsWithWriteoff(record);
        }

        const table = record[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];

        const hasOpenRow = rows.some((row) => {

            const rowValue = row?.value ?? {};
            const invoiceNo = String(rowValue[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();
            const balanceBefore = toNumber(rowValue[ALLOCATION_FIELDS.balanceBefore]?.value);

            return invoiceNo !== '' && balanceBefore > 0;

        });

        if (!hasOpenRow) {
            return false;
        }

        PaymentCreateV2.suggestAllocationAmounts(record);

        return true;

    };

    PaymentCreateV2.removeZeroAllocationRows = (record) => {

        const table = record[PAYMENT_FIELDS.allocationTable];

        if (!table || !Array.isArray(table.value)) {
            return;
        }

        table.value = table.value.filter((row) => {

            const invoiceNo = String(row?.value?.[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();
            const amount = toNumber(row?.value?.[ALLOCATION_FIELDS.allocationAmount]?.value);

            return amount !== 0;

        });

    };

    PaymentCreateV2.validateRecord = (record) => {

        const errors = [];
        const customerCode = String(getFieldValue(record, PAYMENT_FIELDS.customerCode)).trim();
        const paymentDate = getFieldValue(record, PAYMENT_FIELDS.paymentDate);

        if (!customerCode) {
            errors.push('取引先コードを選択してください。');
        }

        if (!paymentDate) {
            errors.push('入金日を入力してください。');
        }

        const writeoff = PaymentCreateV2.computeWriteoffAmount(record);
        const allocationTotal = PaymentCreateV2.sumAllocationAmount(record);
        const diff = writeoff - allocationTotal;

        if (writeoff <= 0) {
            errors.push('今回入金額・手数料・値引きの合計（今回消込額）が 0 より大きい必要があります。');
        }

        if (Math.abs(diff) > 0.0001) {
            errors.push(`今回消込額（${writeoff}）と充当額合計（${allocationTotal}）が一致しません。差額: ${diff}`);
        }

        const table = record[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];
        const invoiceNos = new Set();
        let unallocatedRows = 0;

        rows.forEach((row, index) => {

            const rowValue = row.value ?? {};
            const invoiceNo = String(rowValue[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();
            const allocation = toNumber(rowValue[ALLOCATION_FIELDS.allocationAmount]?.value);
            const balanceBefore = toNumber(rowValue[ALLOCATION_FIELDS.balanceBefore]?.value);

            if (!invoiceNo) {
                if (allocation > 0) {
                    unallocatedRows += 1;
                    return;
                }

                errors.push(`充当明細 ${index + 1} 行目: 請求番号が空です。`);
                return;
            }

            if (invoiceNos.has(invoiceNo)) {
                errors.push(`充当明細: 請求番号 ${invoiceNo} が重複しています。`);
            }

            invoiceNos.add(invoiceNo);

            if (allocation < 0) {
                errors.push(`充当明細 ${index + 1} 行目: 今回充当額がマイナスです。`);
            }

            if (allocation > balanceBefore + 0.0001) {
                errors.push(`充当明細 ${index + 1} 行目: 今回充当額が入金前残高を超えています。`);
            }

        });

        if (invoiceNos.size === 0 && unallocatedRows === 0) {
            errors.push('充当明細に今回充当額が 1 行以上必要です。');
        }

        return errors;

    };

    /**
     * 後から未充当を既存請求へ付けるときの検査。
     * 請求番号を入れた行だけを見る。空の請求番号は未充当のまま残す。
     */
    PaymentCreateV2.validateAllocationTargets = async (record) => {

        const errors = [];
        const customerCode = String(getFieldValue(record, PAYMENT_FIELDS.customerCode) ?? '').trim();
        const table = record[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];

        for (let index = 0; index < rows.length; index += 1) {

            const rowValue = rows[index]?.value ?? {};
            const invoiceNo = String(rowValue[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();
            const allocation = toNumber(rowValue[ALLOCATION_FIELDS.allocationAmount]?.value);

            if (!invoiceNo || allocation <= 0) {
                continue;
            }

            const invoiceRecord = await PaymentCreateV2.fetchInvoiceRecordByNo(invoiceNo);

            if (!invoiceRecord) {
                errors.push(`充当明細 ${index + 1} 行目: 請求番号 ${invoiceNo} の請求書がありません。`);
                continue;
            }

            const invoiceCustomer = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.customerCode) ?? '').trim();
            const invoiceStatus = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceStatus) ?? '').trim();

            if (customerCode && invoiceCustomer && invoiceCustomer !== customerCode) {
                errors.push(`充当明細 ${index + 1} 行目: 請求番号 ${invoiceNo} は選択中の取引先 ${customerCode} の請求ではありません。保存できません。`);
            }

            if (!isIssuedInvoiceStatus(invoiceStatus)) {
                errors.push(`充当明細 ${index + 1} 行目: 請求番号 ${invoiceNo} は発行済みではありません。`);
            }

        }

        return errors;

    };

    PaymentCreateV2.collectInvoiceNosFromRecord = (record) => {

        const table = record[PAYMENT_FIELDS.allocationTable];
        const rows = Array.isArray(table?.value) ? table.value : [];
        const set = new Set();

        rows.forEach((row) => {

            const invoiceNo = String(row?.value?.[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();

            if (invoiceNo) {
                set.add(invoiceNo);
            }

        });

        return [...set];

    };

    PaymentCreateV2.findLatestPaymentDateForInvoice = (paymentRecords, invoiceNo) => {

        let latest = '';

        paymentRecords.forEach((paymentRecord) => {

            const status = String(getFieldValue(paymentRecord, PAYMENT_FIELDS.paymentRecordStatus) || RECORD_STATUS_ACTIVE).trim();

            if (status === RECORD_STATUS_CANCEL) {
                return;
            }

            const table = paymentRecord[PAYMENT_FIELDS.allocationTable];
            const rows = Array.isArray(table?.value) ? table.value : [];
            let touches = false;

            rows.forEach((row) => {

                const rowInvoiceNo = String(row?.value?.[ALLOCATION_FIELDS.invoiceNo]?.value ?? '').trim();

                if (rowInvoiceNo === invoiceNo && toNumber(row?.value?.[ALLOCATION_FIELDS.allocationAmount]?.value) > 0) {
                    touches = true;
                }

            });

            if (!touches) {
                return;
            }

            const paymentDate = String(getFieldValue(paymentRecord, PAYMENT_FIELDS.paymentDate) ?? '');

            if (paymentDate > latest) {
                latest = paymentDate;
            }

        });

        return latest || null;

    };

    PaymentCreateV2.syncInvoiceByNo = async (invoiceNo, paymentRecords) => {

        const normalized = String(invoiceNo ?? '').trim();

        if (!normalized) {
            return;
        }

        const invoiceRecord = await PaymentCreateV2.fetchInvoiceRecordByNo(normalized);

        if (!invoiceRecord) {
            return;
        }

        const invoiceStatus = String(getFieldValue(invoiceRecord, INVOICE_FIELDS.invoiceStatus)).trim();

        if (invoiceStatus === INVOICE_STATUS_CANCEL || invoiceStatus === INVOICE_STATUS_UNBILLED) {
            return;
        }

        const recordBody = PaymentCreateV2.buildInvoiceCollectionUpdate(invoiceRecord, paymentRecords);

        await kintone.api(kintone.api.url('/k/v1/record', true), 'PUT', {
            app: INVOICE_APP_ID,
            id: invoiceRecord.$id.value,
            record: recordBody,
        });

    };

    PaymentCreateV2.syncInvoicesForPaymentRecord = async (record, extraInvoiceNos = []) => {

        const paymentRecords = await PaymentCreateV2.fetchAllActivePaymentRecords();
        const invoiceNos = new Set([
            ...PaymentCreateV2.collectInvoiceNosFromRecord(record),
            ...extraInvoiceNos.map((no) => String(no ?? '').trim()).filter(Boolean),
        ]);

        for (const invoiceNo of invoiceNos) {
            await PaymentCreateV2.syncInvoiceByNo(invoiceNo, paymentRecords);
        }

    };

    PaymentCreateV2.generatePaymentNo = async (paymentDate) => {

        const date = paymentDate ? new Date(paymentDate) : new Date();
        const yy = String(date.getFullYear()).slice(-2);
        const mm = String(date.getMonth() + 1).padStart(2, '0');
        const prefix = `P${yy}${mm}-`;

        const query = `${PAYMENT_FIELDS.paymentNo} like "${escapeQueryValue(prefix)}" order by ${PAYMENT_FIELDS.paymentNo} desc limit 1`;
        const response = await kintone.api(kintone.api.url('/k/v1/records', true), 'GET', {
            app: PAYMENT_APP_ID,
            query,
            fields: [PAYMENT_FIELDS.paymentNo],
        });

        const last = response.records[0]?.[PAYMENT_FIELDS.paymentNo]?.value ?? '';
        const lastSeq = Number(String(last).slice(prefix.length));

        const nextSeq = Number.isFinite(lastSeq) ? lastSeq + 1 : 1;

        return `${prefix}${String(nextSeq).padStart(3, '0')}`;

    };

    /**
     * REST API POST 用。ルックアップの自動コピーは使わず、キーと JS 計算値のみ送る。
     * （lookup:true はコピー元の「重複禁止」設定が無いと CB 系エラーになるため）
     */
    PaymentCreateV2.buildRestRecordBodyForCreate = (record) => {

        const headerLookupCopyOmit = new Set([
            PAYMENT_FIELDS.customerName,
            PAYMENT_FIELDS.clientName,
        ]);

        const rowLookupCopyOmit = new Set([
            ALLOCATION_FIELDS.invoiceRecordId,
            ALLOCATION_FIELDS.invoiceDate,
            ALLOCATION_FIELDS.invoiceAmount,
            ALLOCATION_FIELDS.billingTargetAmount,
        ]);

        const apiRecord = {};

        Object.entries(record).forEach(([fieldCode, field]) => {

            if (!field || typeof field !== 'object' || fieldCode.startsWith('$')) {
                return;
            }

            if (headerLookupCopyOmit.has(fieldCode)) {
                return;
            }

            if (fieldCode === PAYMENT_FIELDS.allocationTable || field.type === 'SUBTABLE') {

                const rows = Array.isArray(field.value) ? field.value : [];

                apiRecord[fieldCode] = {
                    value: rows.map((row) => {

                        const rowValue = row?.value ?? {};
                        const apiRow = {};

                        Object.entries(rowValue).forEach(([subCode, subField]) => {

                            if (!subField || typeof subField !== 'object' || rowLookupCopyOmit.has(subCode)) {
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

    PaymentCreateV2.createPaymentRecordViaApi = async (record) => {

        const errors = PaymentCreateV2.validateRecord(record);

        if (errors.length > 0) {
            throw new Error(errors.join('\n'));
        }

        const paymentDate = getFieldValue(record, PAYMENT_FIELDS.paymentDate);

        if (!String(getFieldValue(record, PAYMENT_FIELDS.paymentNo)).trim()) {
            record[PAYMENT_FIELDS.paymentNo] = {
                type: 'SINGLE_LINE_TEXT',
                value: await PaymentCreateV2.generatePaymentNo(paymentDate),
            };
        }

        if (!String(getFieldValue(record, PAYMENT_FIELDS.paymentRecordStatus)).trim()) {
            record[PAYMENT_FIELDS.paymentRecordStatus] = {
                type: 'DROP_DOWN',
                value: RECORD_STATUS_ACTIVE,
            };
        }

        const apiRecord = PaymentCreateV2.buildRestRecordBodyForCreate(record);

        const createResponse = await kintone.api(kintone.api.url('/k/v1/record', true), 'POST', {
            app: PAYMENT_APP_ID,
            record: apiRecord,
        });

        const savedResponse = await kintone.api(kintone.api.url('/k/v1/record', true), 'GET', {
            app: PAYMENT_APP_ID,
            id: createResponse.id,
        });

        await PaymentCreateV2.syncInvoicesForPaymentRecord(savedResponse.record);

        return {
            paymentNo: getFieldValue(savedResponse.record, PAYMENT_FIELDS.paymentNo),
            recordId: createResponse.id,
            record: savedResponse.record,
        };

    };

    PaymentCreateV2.findDuplicateWarning = async (record, recordId = null) => {

        const customerCode = String(getFieldValue(record, PAYMENT_FIELDS.customerCode)).trim();
        const paymentDate = getFieldValue(record, PAYMENT_FIELDS.paymentDate);
        const paymentAmount = toNumber(getFieldValue(record, PAYMENT_FIELDS.paymentAmount));

        if (!customerCode || !paymentDate || paymentAmount <= 0) {
            return null;
        }

        let query = [
            `${PAYMENT_FIELDS.customerCode} = "${escapeQueryValue(customerCode)}"`,
            `${PAYMENT_FIELDS.paymentDate} = "${escapeQueryValue(paymentDate)}"`,
            `${PAYMENT_FIELDS.paymentAmount} = ${paymentAmount}`,
            `${PAYMENT_FIELDS.paymentRecordStatus} in ("${RECORD_STATUS_ACTIVE}")`,
        ].join(' and ');

        if (recordId) {
            query += ` and レコード番号 != ${Number(recordId)}`;
        }

        query += ' limit 5';

        const response = await kintone.api(kintone.api.url('/k/v1/records', true), 'GET', {
            app: PAYMENT_APP_ID,
            query,
            fields: [PAYMENT_FIELDS.paymentNo, PAYMENT_FIELDS.bankReference],
        });

        if (response.records.length === 0) {
            return null;
        }

        const numbers = response.records
            .map((item) => item[PAYMENT_FIELDS.paymentNo]?.value)
            .filter(Boolean)
            .join(', ');

        return `同一取引先・同一入金日・同一入金額の入金が既にあります（${numbers}）。続けて保存しますか？`;

    };

    PaymentCreateV2.VERSION = PAYMENT_JS_VERSION;

    window.PaymentCreateV2 = PaymentCreateV2;

    console.info(`[PaymentCreateV2] loaded V2 ${PAYMENT_JS_VERSION}`);

}());
