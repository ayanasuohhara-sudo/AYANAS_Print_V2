(function (global) {
    'use strict';

    /**
     * 請求書 App 35 — 請求済売上の読取専用集計
     * INVOICE_SALES_JS_VERSION: 1.0.0
     *
     * 集計対象: invoice_status = 請求済（legacy「確定」も請求済扱い）
     * 期間区分: billing_from ～ billing_to（なければ closing_ym）
     * 金額: invoice_amount ≠ 0 なら invoice_amount、否则 total（入金 V2 と同じ）
     */

    const INVOICE_SALES_JS_VERSION = '1.0.0';
    const INVOICE_APP_ID = 35;

    const F = {
        recordId: '$id',
        invoiceNo: 'invoice_no',
        invoiceDate: 'invoice_date',
        invoiceStatus: 'invoice_status',
        customerCode: 'customer_code',
        customerName: 'customer_name',
        closingYm: 'closing_ym',
        closingDate: 'closing_date',
        billingFrom: 'billing_from',
        billingTo: 'billing_to',
        subtotal: 'subtotal',
        tax: 'tax',
        total: 'total',
        invoiceAmount: 'invoice_amount',
    };

    const STATUS_BILLED = '請求済';
    const STATUS_CONFIRMED_LEGACY = '確定';
    const STATUS_CANCEL = '取消';
    const BILLED_STATUSES = [STATUS_BILLED, STATUS_CONFIRMED_LEGACY];

    const InvoiceSales = {
        VERSION: INVOICE_SALES_JS_VERSION,
        FIELDS: F,
        BILLED_STATUSES,
        getInvoiceAppId: () => INVOICE_APP_ID,
    };

    const getFieldValue = (record, fieldCode) => {
        const field = record?.[fieldCode];

        if (!field || field.value === null || field.value === undefined) {
            return '';
        }

        return field.value;
    };

    const toNumber = (value) => {
        if (value === null || value === undefined || value === '') {
            return 0;
        }

        const number = Number(value);

        return Number.isFinite(number) ? number : 0;
    };

    const escapeQueryValue = (value) => String(value).replace(/"/g, '\\"');

    const getBillingTarget = (record) => {
        if (typeof PaymentCreateV2 !== 'undefined'
            && typeof PaymentCreateV2.getBillingTarget === 'function') {
            return toNumber(PaymentCreateV2.getBillingTarget(record));
        }

        const invoiceAmount = toNumber(getFieldValue(record, F.invoiceAmount));
        const total = toNumber(getFieldValue(record, F.total));

        if (invoiceAmount !== 0) {
            return invoiceAmount;
        }

        return total;
    };

    const isBilledStatus = (status) => BILLED_STATUSES.includes(String(status || '').trim());

    const isBilledRecord = (record) => {
        const status = String(getFieldValue(record, F.invoiceStatus) || '').trim();

        if (status === STATUS_CANCEL) {
            return false;
        }

        return isBilledStatus(status);
    };

    const getClosingYm = (record) => {
        const closingYm = String(getFieldValue(record, F.closingYm) || '').trim();

        if (/^\d{4}-\d{2}$/.test(closingYm)) {
            return closingYm;
        }

        const billingTo = String(getFieldValue(record, F.billingTo) || '').trim();

        if (/^\d{4}-\d{2}-\d{2}$/.test(billingTo)) {
            return billingTo.slice(0, 7);
        }

        const invoiceDate = String(getFieldValue(record, F.invoiceDate) || '').trim();

        if (/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate)) {
            return invoiceDate.slice(0, 7);
        }

        return '';
    };

    const getPeriodKey = (record) => {
        const from = String(getFieldValue(record, F.billingFrom) || '').trim();
        const to = String(getFieldValue(record, F.billingTo) || '').trim();

        if (from || to) {
            return `${from}|${to}`;
        }

        const closingYm = getClosingYm(record);

        if (closingYm) {
            return `ym:${closingYm}`;
        }

        return 'unknown';
    };

    const getPeriodLabel = (record) => {
        const from = String(getFieldValue(record, F.billingFrom) || '').trim();
        const to = String(getFieldValue(record, F.billingTo) || '').trim();

        if (from && to) {
            return `${from} ～ ${to}`;
        }

        if (from || to) {
            return `${from || '？'} ～ ${to || '？'}`;
        }

        const closingYm = getClosingYm(record);

        if (closingYm) {
            return `締年月 ${closingYm}`;
        }

        return '期間未設定';
    };

    const emptyTotals = () => ({
        count: 0,
        subtotal: 0,
        tax: 0,
        amount: 0,
    });

    const addTotals = (totals, row) => {
        totals.count += 1;
        totals.subtotal += toNumber(row.subtotal);
        totals.tax += toNumber(row.tax);
        totals.amount += toNumber(row.amount);
        return totals;
    };

    const normalizeInvoice = (record) => {
        const customerCode = String(getFieldValue(record, F.customerCode) || '').trim();
        const customerName = String(getFieldValue(record, F.customerName) || '').trim();

        return {
            recordId: String(getFieldValue(record, F.recordId) || '').trim(),
            invoiceNo: String(getFieldValue(record, F.invoiceNo) || '').trim(),
            invoiceDate: String(getFieldValue(record, F.invoiceDate) || '').trim(),
            invoiceStatus: String(getFieldValue(record, F.invoiceStatus) || '').trim(),
            customerCode,
            customerName,
            customerKey: customerCode || `name:${customerName || 'unknown'}`,
            customerLabel: customerCode
                ? `${customerCode} ${customerName}`.trim()
                : (customerName || '（取引先未設定）'),
            closingYm: getClosingYm(record),
            closingDate: String(getFieldValue(record, F.closingDate) || '').trim(),
            billingFrom: String(getFieldValue(record, F.billingFrom) || '').trim(),
            billingTo: String(getFieldValue(record, F.billingTo) || '').trim(),
            periodKey: getPeriodKey(record),
            periodLabel: getPeriodLabel(record),
            subtotal: toNumber(getFieldValue(record, F.subtotal)),
            tax: toNumber(getFieldValue(record, F.tax)),
            total: toNumber(getFieldValue(record, F.total)),
            invoiceAmount: toNumber(getFieldValue(record, F.invoiceAmount)),
            amount: getBillingTarget(record),
        };
    };

    const compareYmDesc = (a, b) => String(b || '').localeCompare(String(a || ''));

    const comparePeriodDesc = (a, b) => {
        const toA = a.billingTo || a.closingYm || '';
        const toB = b.billingTo || b.closingYm || '';
        const cmpTo = String(toB).localeCompare(String(toA));

        if (cmpTo !== 0) {
            return cmpTo;
        }

        return String(b.billingFrom || '').localeCompare(String(a.billingFrom || ''));
    };

    const compareCustomerAsc = (a, b) => {
        const codeCmp = String(a.customerCode || '').localeCompare(String(b.customerCode || ''), 'ja');

        if (codeCmp !== 0) {
            return codeCmp;
        }

        return String(a.customerName || '').localeCompare(String(b.customerName || ''), 'ja');
    };

    const compareInvoiceDesc = (a, b) => {
        const dateCmp = String(b.invoiceDate || '').localeCompare(String(a.invoiceDate || ''));

        if (dateCmp !== 0) {
            return dateCmp;
        }

        return String(b.invoiceNo || '').localeCompare(String(a.invoiceNo || ''));
    };

    const collectBilledInvoices = (records) => {
        const list = [];

        (records || []).forEach((record) => {
            const row = record && record.periodKey ? record : normalizeInvoice(record);

            if (!isBilledStatus(row.invoiceStatus) || row.invoiceStatus === STATUS_CANCEL) {
                return;
            }

            list.push(row);
        });

        list.sort(compareInvoiceDesc);

        return list;
    };

    const aggregateByPeriod = (records) => {
        const invoices = collectBilledInvoices(records);
        const periodMap = new Map();

        invoices.forEach((row) => {
            let period = periodMap.get(row.periodKey);

            if (!period) {
                period = {
                    periodKey: row.periodKey,
                    periodLabel: row.periodLabel,
                    closingYm: row.closingYm,
                    billingFrom: row.billingFrom,
                    billingTo: row.billingTo,
                    closingDate: row.closingDate,
                    totals: emptyTotals(),
                    invoices: [],
                };
                periodMap.set(row.periodKey, period);
            }

            if (!period.closingYm && row.closingYm) {
                period.closingYm = row.closingYm;
            }

            if (!period.closingDate && row.closingDate) {
                period.closingDate = row.closingDate;
            }

            addTotals(period.totals, row);
            period.invoices.push(row);
        });

        const periods = Array.from(periodMap.values()).sort(comparePeriodDesc);
        const monthMap = new Map();

        periods.forEach((period) => {
            const ym = period.closingYm || '未設定';
            let month = monthMap.get(ym);

            if (!month) {
                month = {
                    closingYm: ym,
                    totals: emptyTotals(),
                    periods: [],
                };
                monthMap.set(ym, month);
            }

            month.periods.push(period);
            month.totals.count += period.totals.count;
            month.totals.subtotal += period.totals.subtotal;
            month.totals.tax += period.totals.tax;
            month.totals.amount += period.totals.amount;
        });

        const months = Array.from(monthMap.values()).sort((a, b) => compareYmDesc(a.closingYm, b.closingYm));
        const grand = emptyTotals();

        months.forEach((month) => {
            grand.count += month.totals.count;
            grand.subtotal += month.totals.subtotal;
            grand.tax += month.totals.tax;
            grand.amount += month.totals.amount;
        });

        return {
            months,
            periods,
            invoices,
            grand,
        };
    };

    const aggregateByCustomer = (records, options = {}) => {
        const periodKey = options.periodKey ? String(options.periodKey) : '';
        const closingYm = options.closingYm ? String(options.closingYm) : '';
        const invoices = collectBilledInvoices(records).filter((row) => {
            if (periodKey && row.periodKey !== periodKey) {
                return false;
            }

            if (closingYm && row.closingYm !== closingYm) {
                return false;
            }

            return true;
        });

        const customerMap = new Map();

        invoices.forEach((row) => {
            let customer = customerMap.get(row.customerKey);

            if (!customer) {
                customer = {
                    customerKey: row.customerKey,
                    customerCode: row.customerCode,
                    customerName: row.customerName,
                    customerLabel: row.customerLabel,
                    totals: emptyTotals(),
                    invoices: [],
                    periods: new Map(),
                };
                customerMap.set(row.customerKey, customer);
            }

            addTotals(customer.totals, row);
            customer.invoices.push(row);

            let period = customer.periods.get(row.periodKey);

            if (!period) {
                period = {
                    periodKey: row.periodKey,
                    periodLabel: row.periodLabel,
                    closingYm: row.closingYm,
                    billingFrom: row.billingFrom,
                    billingTo: row.billingTo,
                    totals: emptyTotals(),
                    invoices: [],
                };
                customer.periods.set(row.periodKey, period);
            }

            addTotals(period.totals, row);
            period.invoices.push(row);
        });

        const customers = Array.from(customerMap.values())
            .map((customer) => ({
                ...customer,
                periods: Array.from(customer.periods.values()).sort(comparePeriodDesc),
                invoices: customer.invoices.slice().sort(compareInvoiceDesc),
            }))
            .sort(compareCustomerAsc);

        const grand = emptyTotals();

        customers.forEach((customer) => {
            grand.count += customer.totals.count;
            grand.subtotal += customer.totals.subtotal;
            grand.tax += customer.totals.tax;
            grand.amount += customer.totals.amount;
        });

        return {
            customers,
            invoices,
            grand,
        };
    };

    const buildBilledQuery = (options = {}) => {
        const parts = [
            `${F.invoiceStatus} in ("${STATUS_BILLED}","${STATUS_CONFIRMED_LEGACY}")`,
        ];

        const closingYmFrom = String(options.closingYmFrom || '').trim();
        const closingYmTo = String(options.closingYmTo || '').trim();
        const customerCode = String(options.customerCode || '').trim();
        const billingFrom = String(options.billingFrom || '').trim();
        const billingTo = String(options.billingTo || '').trim();

        if (closingYmFrom) {
            parts.push(`${F.closingYm} >= "${escapeQueryValue(closingYmFrom)}"`);
        }

        if (closingYmTo) {
            parts.push(`${F.closingYm} <= "${escapeQueryValue(closingYmTo)}"`);
        }

        if (customerCode) {
            parts.push(`${F.customerCode} = "${escapeQueryValue(customerCode)}"`);
        }

        if (billingFrom) {
            parts.push(`${F.billingTo} >= "${escapeQueryValue(billingFrom)}"`);
        }

        if (billingTo) {
            parts.push(`${F.billingFrom} <= "${escapeQueryValue(billingTo)}"`);
        }

        return `${parts.join(' and ')} order by ${F.billingTo} desc, ${F.invoiceNo} desc`;
    };

    const RECORD_FIELDS = [
        F.recordId,
        F.invoiceNo,
        F.invoiceDate,
        F.invoiceStatus,
        F.customerCode,
        F.customerName,
        F.closingYm,
        F.closingDate,
        F.billingFrom,
        F.billingTo,
        F.subtotal,
        F.tax,
        F.total,
        F.invoiceAmount,
    ];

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

    InvoiceSales.fetchBilledInvoices = async (options = {}) => {
        const query = buildBilledQuery(options);
        const records = await fetchAllRecords(
            options.appId || INVOICE_APP_ID,
            query,
            RECORD_FIELDS
        );

        return collectBilledInvoices(records);
    };

    InvoiceSales.getFieldValue = getFieldValue;
    InvoiceSales.toNumber = toNumber;
    InvoiceSales.getBillingTarget = getBillingTarget;
    InvoiceSales.isBilledStatus = isBilledStatus;
    InvoiceSales.isBilledRecord = isBilledRecord;
    InvoiceSales.getClosingYm = getClosingYm;
    InvoiceSales.getPeriodKey = getPeriodKey;
    InvoiceSales.getPeriodLabel = getPeriodLabel;
    InvoiceSales.normalizeInvoice = normalizeInvoice;
    InvoiceSales.collectBilledInvoices = collectBilledInvoices;
    InvoiceSales.aggregateByPeriod = aggregateByPeriod;
    InvoiceSales.aggregateByCustomer = aggregateByCustomer;
    InvoiceSales.buildBilledQuery = buildBilledQuery;
    InvoiceSales.emptyTotals = emptyTotals;

    global.InvoiceSales = InvoiceSales;

    if (typeof console !== 'undefined' && console.info) {
        console.info(`[invoice_sales] loaded ${INVOICE_SALES_JS_VERSION}`);
    }

})(typeof window !== 'undefined' ? window : globalThis);
