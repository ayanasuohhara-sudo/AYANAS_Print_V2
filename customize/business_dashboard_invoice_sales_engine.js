(function () {
    'use strict';

    /**
     * App82 月別請求売上 — App35 請求済の読取専用集計
     * CAYANAS_BusinessDashboardInvoiceSales
     * VERSION: 1.0.1
     *
     * 集計月: billing_to の YYYY-MM
     * 売上: subtotal（税抜）。carry_over / payment_amount は含めない
     * 開始残高除外 / 再発行で置き換えが明確な旧票のみ売上除外
     * 1.0.1: App35 本番ドロップダウン実値のみで records クエリ（確定/作成中は載せない）
     */

    const VERSION = '1.0.1';
    const INVOICE_APP_ID_DEFAULT = 35;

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
        carryOver: 'carry_over',
        paymentAmount: 'payment_amount',
        remarks: 'remarks',
    };

    const STATUS_BILLED = '請求済';
    const STATUS_CONFIRMED_LEGACY = '確定';
    const STATUS_CANCEL = '取消';
    const STATUS_UNBILLED = '未請求';
    const STATUS_CREATING = '作成中';

    // 集計上の請求済扱い（legacy「確定」はデータに残っていれば請求済相当）
    const BILLED_STATUSES = [STATUS_BILLED, STATUS_CONFIRMED_LEGACY];
    const UNCONFIRMED_STATUSES = [STATUS_CREATING, STATUS_UNBILLED];
    // App35 本番ドロップダウン実値のみ（GAIA_IQ10 回避）。legacy ラベルはクエリに載せない
    const FETCH_STATUSES = [STATUS_BILLED, STATUS_UNBILLED, STATUS_CANCEL];

    const OPENING_BALANCE_MARKER = '[開始残高]';
    const REISSUE_SOURCE_PATTERNS = [
        /再発行元\s*[:：]\s*([A-Za-z0-9\-]+)/,
        /旧請求(?:番号)?\s*[:：]\s*([A-Za-z0-9\-]+)/,
        /再発行\s*[（(]\s*旧\s*([A-Za-z0-9\-]+)\s*[）)]/,
        /replaced\s*invoice\s*[:：]?\s*([A-Za-z0-9\-]+)/i,
    ];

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
        F.carryOver,
        F.paymentAmount,
        F.remarks,
    ];

    const InvoiceSales = {
        VERSION,
        FIELDS: F,
        BILLED_STATUSES,
        UNCONFIRMED_STATUSES,
        FETCH_STATUSES,
        STATUS_CANCEL,
        OPENING_BALANCE_MARKER,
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

    const pad2 = (n) => String(n).padStart(2, '0');

    const shiftYm = (ym, deltaMonths) => {
        const match = String(ym || '').match(/^(\d{4})-(\d{2})$/);
        if (!match) {
            return '';
        }
        const date = new Date(Number(match[1]), Number(match[2]) - 1 + deltaMonths, 1);
        return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
    };

    const ymFromYmd = (ymd) => {
        const s = String(ymd || '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
            return s.slice(0, 7);
        }
        return '';
    };

    const emptyMoney = () => ({
        count: 0,
        subtotal: 0,
        tax: 0,
        total: 0,
    });

    const addMoney = (target, row) => {
        target.count += 1;
        target.subtotal += toNumber(row.subtotal);
        target.tax += toNumber(row.tax);
        target.total += toNumber(row.total);
        return target;
    };

    const isBilledStatus = (status) => BILLED_STATUSES.includes(String(status || '').trim());

    const isUnconfirmedStatus = (status) => UNCONFIRMED_STATUSES.includes(String(status || '').trim());

    const isOpeningBalance = (recordOrRow) => {
        const remarks = String(
            recordOrRow.remarks != null
                ? recordOrRow.remarks
                : getFieldValue(recordOrRow, F.remarks)
        );
        if (remarks.includes(OPENING_BALANCE_MARKER) || remarks.includes('開始残高')) {
            return true;
        }
        return false;
    };

    const extractReissueSourceNo = (remarks) => {
        const text = String(remarks || '');
        for (let i = 0; i < REISSUE_SOURCE_PATTERNS.length; i += 1) {
            const match = text.match(REISSUE_SOURCE_PATTERNS[i]);
            if (match && match[1]) {
                return String(match[1]).trim();
            }
        }
        return '';
    };

    const normalizeInvoice = (record) => {
        const invoiceNo = String(getFieldValue(record, F.invoiceNo) || '').trim();
        const customerCode = String(getFieldValue(record, F.customerCode) || '').trim();
        const customerName = String(getFieldValue(record, F.customerName) || '').trim();
        const billingTo = String(getFieldValue(record, F.billingTo) || '').trim();
        const subtotal = toNumber(getFieldValue(record, F.subtotal));
        const tax = toNumber(getFieldValue(record, F.tax));
        const total = toNumber(getFieldValue(record, F.total));
        const invoiceAmount = toNumber(getFieldValue(record, F.invoiceAmount));
        const remarks = String(getFieldValue(record, F.remarks) || '');

        return {
            recordId: String(getFieldValue(record, F.recordId) || '').trim(),
            invoiceNo,
            invoiceDate: String(getFieldValue(record, F.invoiceDate) || '').trim(),
            invoiceStatus: String(getFieldValue(record, F.invoiceStatus) || '').trim(),
            customerCode,
            customerName,
            customerKey: customerCode || `name:${customerName || 'unknown'}`,
            customerLabel: customerCode
                ? `${customerCode} ${customerName}`.trim()
                : (customerName || '（取引先未設定）'),
            closingYm: String(getFieldValue(record, F.closingYm) || '').trim(),
            closingDate: String(getFieldValue(record, F.closingDate) || '').trim(),
            billingFrom: String(getFieldValue(record, F.billingFrom) || '').trim(),
            billingTo,
            salesYm: ymFromYmd(billingTo),
            subtotal,
            tax,
            total,
            invoiceAmount,
            carryOver: toNumber(getFieldValue(record, F.carryOver)),
            paymentAmount: toNumber(getFieldValue(record, F.paymentAmount)),
            remarks,
            isOpeningBalance: isOpeningBalance({ remarks }),
            reissueSourceNo: extractReissueSourceNo(remarks),
            amountMismatch: Math.abs(invoiceAmount - total) > 0.0001,
        };
    };

    const compareInvoiceDesc = (a, b) => {
        const dateCmp = String(b.invoiceDate || '').localeCompare(String(a.invoiceDate || ''));
        if (dateCmp !== 0) {
            return dateCmp;
        }
        return String(b.invoiceNo || '').localeCompare(String(a.invoiceNo || ''));
    };

    const compareCustomerAsc = (a, b) => {
        const codeCmp = String(a.customerCode || '').localeCompare(String(b.customerCode || ''), 'ja');
        if (codeCmp !== 0) {
            return codeCmp;
        }
        return String(a.customerName || '').localeCompare(String(b.customerName || ''), 'ja');
    };

    /**
     * 再発行で置き換えが明確な旧票番号を抽出。判定不能は review へ。
     * 独立した別請求は除外しない。
     */
    const resolveReissueExclusions = (billedRows) => {
        const byNo = new Map();
        billedRows.forEach((row) => {
            if (row.invoiceNo) {
                byNo.set(row.invoiceNo, row);
            }
        });

        const supersededNos = new Set();
        const unclearPairs = [];

        billedRows.forEach((row) => {
            const sourceNo = row.reissueSourceNo;
            if (!sourceNo) {
                return;
            }
            const source = byNo.get(sourceNo);
            if (!source) {
                return;
            }
            if (source.recordId === row.recordId) {
                return;
            }

            const rowTime = row.invoiceDate || '';
            const sourceTime = source.invoiceDate || '';
            if (rowTime && sourceTime && rowTime >= sourceTime) {
                supersededNos.add(source.invoiceNo);
                return;
            }
            if (rowTime && sourceTime && rowTime < sourceTime) {
                unclearPairs.push({
                    reason: 'reissue_date_unclear',
                    newerInvoiceNo: source.invoiceNo,
                    olderInvoiceNo: row.invoiceNo,
                    message: `再発行関連（${row.invoiceNo} ↔ ${source.invoiceNo}）の新旧が日付から判定できません`,
                });
                return;
            }
            unclearPairs.push({
                reason: 'reissue_unclear',
                invoiceNo: row.invoiceNo,
                sourceNo,
                message: `再発行元 ${sourceNo} が請求済のまま残っており、新旧判定ができません`,
            });
        });

        return { supersededNos, unclearPairs };
    };

    const classifyRecords = (records) => {
        const normalized = (records || []).map((record) => (
            record && record.salesYm !== undefined && record.invoiceStatus !== undefined && record.subtotal !== undefined && record.customerKey
                ? record
                : normalizeInvoice(record)
        ));

        const review = [];
        const billedCandidates = [];

        normalized.forEach((row) => {
            if (row.invoiceStatus === STATUS_CANCEL) {
                review.push({ ...row, reviewReason: '取消' });
                return;
            }
            if (isUnconfirmedStatus(row.invoiceStatus)) {
                review.push({ ...row, reviewReason: '未確定' });
                return;
            }
            if (!isBilledStatus(row.invoiceStatus)) {
                review.push({ ...row, reviewReason: `状態:${row.invoiceStatus || '空'}` });
                return;
            }
            if (row.isOpeningBalance) {
                review.push({ ...row, reviewReason: '開始残高（売上除外）' });
                return;
            }
            billedCandidates.push(row);
        });

        const { supersededNos, unclearPairs } = resolveReissueExclusions(billedCandidates);
        const salesRows = [];

        billedCandidates.forEach((row) => {
            if (row.invoiceNo && supersededNos.has(row.invoiceNo)) {
                review.push({ ...row, reviewReason: '再発行により除外（旧請求）' });
                return;
            }
            if (!row.billingTo || !row.salesYm) {
                review.push({ ...row, reviewReason: '対象期間終了日未設定' });
                return;
            }
            if (row.amountMismatch) {
                review.push({ ...row, reviewReason: 'invoice_amountとtotal不一致（売上には含む）' });
            }
            salesRows.push(row);
        });

        unclearPairs.forEach((pair) => {
            review.push({
                recordId: '',
                invoiceNo: pair.invoiceNo || pair.olderInvoiceNo || '',
                invoiceDate: '',
                invoiceStatus: STATUS_BILLED,
                customerCode: '',
                customerName: '',
                customerKey: '',
                customerLabel: '',
                billingFrom: '',
                billingTo: '',
                salesYm: '',
                subtotal: 0,
                tax: 0,
                total: 0,
                invoiceAmount: 0,
                remarks: pair.message,
                reviewReason: '再発行判定不能',
                meta: pair,
            });
        });

        salesRows.sort(compareInvoiceDesc);
        return { salesRows, review, supersededNos: Array.from(supersededNos) };
    };

    const rateOrNull = (current, previous) => {
        if (previous === 0) {
            return null;
        }
        return (current - previous) / previous;
    };

    const aggregateMonth = (salesRows, selectedYm) => {
        const monthRows = salesRows.filter((row) => row.salesYm === selectedYm);
        const totals = emptyMoney();
        const byClosing = new Map();
        const byCustomer = new Map();

        monthRows.forEach((row) => {
            addMoney(totals, row);

            const closingKey = row.closingDate || '（締日未設定）';
            let closing = byClosing.get(closingKey);
            if (!closing) {
                closing = { closingDate: closingKey, totals: emptyMoney(), invoices: [] };
                byClosing.set(closingKey, closing);
            }
            addMoney(closing.totals, row);
            closing.invoices.push(row);

            let customer = byCustomer.get(row.customerKey);
            if (!customer) {
                customer = {
                    customerKey: row.customerKey,
                    customerCode: row.customerCode,
                    customerName: row.customerName,
                    customerLabel: row.customerLabel,
                    totals: emptyMoney(),
                    invoices: [],
                };
                byCustomer.set(row.customerKey, customer);
            }
            if (row.customerName && customer.customerName !== row.customerName) {
                customer.customerName = row.customerName;
                customer.customerLabel = row.customerLabel;
            }
            addMoney(customer.totals, row);
            customer.invoices.push(row);
        });

        const closingBreakdown = Array.from(byClosing.values())
            .sort((a, b) => String(a.closingDate).localeCompare(String(b.closingDate), 'ja'));

        return {
            selectedYm,
            totals,
            monthRows,
            closingBreakdown,
            byCustomer,
        };
    };

    const sumYm = (salesRows, ym) => {
        const totals = emptyMoney();
        salesRows.forEach((row) => {
            if (row.salesYm === ym) {
                addMoney(totals, row);
            }
        });
        return totals;
    };

    const buildTrend12 = (salesRows, selectedYm) => {
        const series = [];
        for (let i = 11; i >= 0; i -= 1) {
            const ym = shiftYm(selectedYm, -i);
            const totals = sumYm(salesRows, ym);
            series.push({
                ym,
                label: ym,
                ...totals,
            });
        }
        return series;
    };

    const calendarYearSubtotal = (salesRows, selectedYm, customerKey) => {
        const year = String(selectedYm || '').slice(0, 4);
        let sum = 0;
        salesRows.forEach((row) => {
            if (customerKey && row.customerKey !== customerKey) {
                return;
            }
            if (String(row.salesYm || '').slice(0, 4) === year && String(row.salesYm) <= selectedYm) {
                sum += toNumber(row.subtotal);
            }
        });
        return sum;
    };

    const buildCustomerRows = (salesRows, selectedYm, options = {}) => {
        const monthAgg = aggregateMonth(salesRows, selectedYm);
        const prevYm = shiftYm(selectedYm, -1);
        const yoyYm = shiftYm(selectedYm, -12);
        const monthTotal = monthAgg.totals.subtotal;
        const search = String(options.search || '').trim().toLowerCase();
        const sortBy = options.sortBy === 'code' ? 'code' : 'amount';

        const prevByCustomer = new Map();
        const yoyByCustomer = new Map();
        salesRows.forEach((row) => {
            if (row.salesYm === prevYm) {
                prevByCustomer.set(
                    row.customerKey,
                    (prevByCustomer.get(row.customerKey) || 0) + toNumber(row.subtotal)
                );
            }
            if (row.salesYm === yoyYm) {
                yoyByCustomer.set(
                    row.customerKey,
                    (yoyByCustomer.get(row.customerKey) || 0) + toNumber(row.subtotal)
                );
            }
        });

        let rows = Array.from(monthAgg.byCustomer.values()).map((customer) => {
            const current = customer.totals.subtotal;
            const prev = prevByCustomer.get(customer.customerKey) || 0;
            const yoy = yoyByCustomer.get(customer.customerKey) || 0;
            const yearToDate = calendarYearSubtotal(salesRows, selectedYm, customer.customerKey);
            return {
                customerKey: customer.customerKey,
                customerCode: customer.customerCode,
                customerName: customer.customerName,
                customerLabel: customer.customerLabel,
                currentSubtotal: current,
                previousSubtotal: prev,
                yoySubtotal: yoy,
                momDiff: current - prev,
                momRate: rateOrNull(current, prev),
                yoyDiff: current - yoy,
                yoyRate: rateOrNull(current, yoy),
                yearToDateSubtotal: yearToDate,
                invoiceCount: customer.totals.count,
                share: monthTotal > 0 ? current / monthTotal : null,
                tax: customer.totals.tax,
                total: customer.totals.total,
                invoices: customer.invoices.slice().sort(compareInvoiceDesc),
            };
        });

        if (search) {
            rows = rows.filter((row) => (
                String(row.customerCode || '').toLowerCase().includes(search)
                || String(row.customerName || '').toLowerCase().includes(search)
                || String(row.customerLabel || '').toLowerCase().includes(search)
            ));
        }

        if (sortBy === 'code') {
            rows.sort(compareCustomerAsc);
        } else {
            rows.sort((a, b) => (
                b.currentSubtotal - a.currentSubtotal
                || String(a.customerCode || '').localeCompare(String(b.customerCode || ''), 'ja')
            ));
        }

        const customerSum = rows.reduce((acc, row) => acc + toNumber(row.currentSubtotal), 0);
        const unfilteredCustomerSum = Array.from(monthAgg.byCustomer.values())
            .reduce((acc, customer) => acc + toNumber(customer.totals.subtotal), 0);

        return {
            rows,
            monthTotalSubtotal: monthAgg.totals.subtotal,
            customerSumFiltered: customerSum,
            customerSumAll: unfilteredCustomerSum,
            reconciled: Math.abs(unfilteredCustomerSum - monthAgg.totals.subtotal) < 0.0001,
        };
    };

    const buildCustomerTrend = (salesRows, customerKey, selectedYm) => {
        const series = [];
        for (let i = 11; i >= 0; i -= 1) {
            const ym = shiftYm(selectedYm, -i);
            let subtotal = 0;
            let count = 0;
            salesRows.forEach((row) => {
                if (row.customerKey === customerKey && row.salesYm === ym) {
                    subtotal += toNumber(row.subtotal);
                    count += 1;
                }
            });
            series.push({ ym, label: ym, subtotal, count });
        }
        return series;
    };

    const buildReport = (records, options = {}) => {
        const selectedYm = String(options.selectedYm || '').trim();
        if (!/^\d{4}-\d{2}$/.test(selectedYm)) {
            throw new Error('対象年月（YYYY-MM）を指定してください。');
        }

        const classified = classifyRecords(records);
        const monthAgg = aggregateMonth(classified.salesRows, selectedYm);
        const customers = buildCustomerRows(classified.salesRows, selectedYm, {
            search: options.search,
            sortBy: options.sortBy,
        });
        const trend12 = buildTrend12(classified.salesRows, selectedYm);
        const yearToDate = calendarYearSubtotal(classified.salesRows, selectedYm, null);
        const prevTotals = sumYm(classified.salesRows, shiftYm(selectedYm, -1));
        const yoyTotals = sumYm(classified.salesRows, shiftYm(selectedYm, -12));

        const selectedCustomerKey = String(options.selectedCustomerKey || '').trim();
        let selectedCustomer = null;
        if (selectedCustomerKey) {
            const found = customers.rows.find((row) => row.customerKey === selectedCustomerKey)
                || Array.from(monthAgg.byCustomer.values()).find((row) => row.customerKey === selectedCustomerKey);
            if (found) {
                selectedCustomer = {
                    ...found,
                    trend12: buildCustomerTrend(classified.salesRows, selectedCustomerKey, selectedYm),
                    invoices: (found.invoices || monthAgg.byCustomer.get(selectedCustomerKey)?.invoices || [])
                        .slice()
                        .sort(compareInvoiceDesc),
                };
            }
        }

        const reviewForMonth = classified.review.filter((row) => {
            if (!row.salesYm && !row.billingTo) {
                return true;
            }
            if (row.salesYm === selectedYm) {
                return true;
            }
            if (row.reviewReason === '再発行判定不能') {
                return true;
            }
            const year = selectedYm.slice(0, 4);
            return String(row.salesYm || '').startsWith(year)
                || String(row.invoiceDate || '').startsWith(year);
        });

        return {
            version: VERSION,
            selectedYm,
            calendarYear: selectedYm.slice(0, 4),
            summary: {
                ...monthAgg.totals,
                yearToDateSubtotal: yearToDate,
                previousSubtotal: prevTotals.subtotal,
                yoySubtotal: yoyTotals.subtotal,
                momDiff: monthAgg.totals.subtotal - prevTotals.subtotal,
                momRate: rateOrNull(monthAgg.totals.subtotal, prevTotals.subtotal),
                yoyDiff: monthAgg.totals.subtotal - yoyTotals.subtotal,
                yoyRate: rateOrNull(monthAgg.totals.subtotal, yoyTotals.subtotal),
            },
            trend12,
            closingBreakdown: monthAgg.closingBreakdown,
            customers,
            selectedCustomer,
            review: {
                count: reviewForMonth.length,
                items: reviewForMonth.sort(compareInvoiceDesc),
            },
            invoices: monthAgg.monthRows,
            meta: {
                salesRowCount: classified.salesRows.length,
                supersededInvoiceNos: classified.supersededNos,
                a550Included: true,
                amountBasis: 'subtotal',
                monthBasis: 'billing_to',
                yearToDateBasis: 'calendar_year_jan_dec_through_selected_month',
            },
        };
    };

    const fetchAllRecords = async (appId, query, fields) => {
        const out = [];
        let offset = 0;
        const baseQuery = String(query || 'order by レコード番号 asc');

        while (true) {
            const body = {
                app: appId,
                query: `${baseQuery} limit 500 offset ${offset}`,
                totalCount: true,
            };
            if (Array.isArray(fields) && fields.length) {
                body.fields = fields;
            }
            const res = await kintone.api(kintone.api.url('/k/v1/records.json', true), 'GET', body);
            const records = res.records || [];
            out.push(...records);
            const total = Number(res.totalCount || 0);
            if (out.length >= total || records.length === 0) {
                break;
            }
            offset += 500;
            if (offset > 500000) {
                break;
            }
        }

        return out;
    };

    const buildFetchQuery = () => {
        const statuses = FETCH_STATUSES
            .map((status) => `"${escapeQueryValue(status)}"`).join(', ');
        return `${F.invoiceStatus} in (${statuses}) order by ${F.billingTo} asc, ${F.invoiceNo} asc`;
    };

    InvoiceSales.getFieldValue = getFieldValue;
    InvoiceSales.toNumber = toNumber;
    InvoiceSales.shiftYm = shiftYm;
    InvoiceSales.ymFromYmd = ymFromYmd;
    InvoiceSales.isOpeningBalance = isOpeningBalance;
    InvoiceSales.extractReissueSourceNo = extractReissueSourceNo;
    InvoiceSales.normalizeInvoice = normalizeInvoice;
    InvoiceSales.classifyRecords = classifyRecords;
    InvoiceSales.resolveReissueExclusions = resolveReissueExclusions;
    InvoiceSales.aggregateMonth = aggregateMonth;
    InvoiceSales.buildCustomerRows = buildCustomerRows;
    InvoiceSales.buildTrend12 = buildTrend12;
    InvoiceSales.buildReport = buildReport;
    InvoiceSales.buildFetchQuery = buildFetchQuery;

    InvoiceSales.fetchInvoiceRecords = async (options = {}) => {
        const appId = options.appId || INVOICE_APP_ID_DEFAULT;
        return fetchAllRecords(appId, buildFetchQuery(), RECORD_FIELDS);
    };

    InvoiceSales.loadReport = async (options = {}) => {
        const records = options.records || await InvoiceSales.fetchInvoiceRecords(options);
        return buildReport(records, options);
    };

    window.CAYANAS_BusinessDashboardInvoiceSales = InvoiceSales;
    window.CAYANAS_BUSINESS_DASHBOARD_INVOICE_SALES_VERSION = VERSION;

    if (typeof console !== 'undefined' && console.info) {
        console.info(`[business_dashboard_invoice_sales_engine] loaded ${VERSION}`);
    }
}());
