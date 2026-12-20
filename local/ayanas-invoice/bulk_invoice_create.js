(() => {

    'use strict';



    /**

     * AYANAS Invoice

     * bulk_invoice_create.js

     *

     * 請求書一括作成

     * 締日・請求対象期間を指定し、対象期間の未請求納品から請求書を自動作成する。

     */



    const BulkInvoiceCreate = {};



    const { CLOSING } = InvoiceConfig;



    const { kintoneApi, getFieldValue, normalizeClosingLabel } = InvoiceUtils;

    const allowsZeroSalesCarry = async (customerCode, billingFrom, billingTo) => {

        if (typeof window.PaymentCreateV2?.computeInvoiceHeaderRefresh !== 'function') {
            return false;
        }

        const refresh = await window.PaymentCreateV2.computeInvoiceHeaderRefresh(customerCode, {
            billingFrom,
            billingTo,
            invoiceAmount: 0,
        });

        return typeof window.PaymentCreateV2.allowsZeroSalesInvoice === 'function'
            && window.PaymentCreateV2.allowsZeroSalesInvoice(refresh);

    };

    const assertNoOverlappingInvoice = async (customerCode, billingFrom, billingTo, excludeInvoiceNo = '') => {

        if (typeof window.PaymentCreateV2?.fetchInvoicesForCustomerHeader !== 'function') {
            return;
        }

        const invoices = await window.PaymentCreateV2.fetchInvoicesForCustomerHeader(customerCode);
        const overlap = window.PaymentCreateV2.findOverlappingInvoice(invoices, {
            billing_from: { value: billingFrom },
            billing_to: { value: billingTo },
            invoice_date: { value: billingFrom },
        }, excludeInvoiceNo);

        if (overlap) {
            const invoiceNo = String(overlap.invoice_no?.value ?? '').trim();
            throw new Error(`同一期間の請求 ${invoiceNo} が既にあります。`);
        }

    };



    const buildCustomerMap = (customerRecords) => {



        const map = new Map();

        const customerFields = InvoiceConfig.CUSTOMER_FIELDS;



        customerRecords.forEach((record) => {



            const code = String(getFieldValue(record, customerFields.customerCode) ?? '').trim();



            if (!code) {

                return;

            }



            map.set(code, {

                customer_code: code,

                customer_name: String(getFieldValue(record, customerFields.customerName) ?? '').trim(),

                closing_date: normalizeClosingLabel(

                    getFieldValue(record, customerFields.closingDate)

                ),

            });



        });



        return map;



    };



    const createInvoiceRecord = async (recordPayload) => {



        const response = await kintoneApi(

            kintone.api.url('/k/v1/record', true),

            'POST',

            {

                app: InvoiceConfig.getAppId('INVOICE'),

                record: recordPayload,

            }

        );



        return response.id;



    };



    const createInvoiceFromDeliveries = async ({

        customerCode,

        customerName,

        closingYm,

        job,

        deliveries,

        invoiceDate,

        billingFrom,

        billingTo,

    }) => {



        const { details } = InvoiceCreate.buildInvoiceDetails(deliveries);

        const summary = InvoiceCreate.calculateSummary(details);

        let resolvedBillingFrom = billingFrom || job.periodStart || '';

        let resolvedBillingTo = billingTo || job.periodEnd || '';

        if (details.length === 0) {

            const allowed = await allowsZeroSalesCarry(customerCode, resolvedBillingFrom, resolvedBillingTo);

            if (!allowed) {
                throw new Error('請求対象の明細がありません。');
            }

        }

        await assertNoOverlappingInvoice(customerCode, resolvedBillingFrom, resolvedBillingTo);

        const invoiceNo = await InvoiceCreate.generateUniqueInvoiceNo(invoiceDate);

        const savedClosingDate = await InvoiceCreate.resolveLiveSavedClosingDate(job.executionLabel);

        const recordPayload = InvoiceCreate.buildMonthlyInvoiceRecord({

            customerCode,

            customerName,

            closingYm,

            closingDate: savedClosingDate,

            billingFrom: resolvedBillingFrom,

            billingTo: resolvedBillingTo,

            details,

            summary,

            invoiceDate,

            invoiceNo,

        });



        const recordId = await createInvoiceRecord(recordPayload);



        return {

            recordId,

            customerCode,

            customerName,

            invoiceNo,

            closingDate: job.executionLabel,

            deliveryCount: deliveries.length,

            itemCount: summary.item_count,

            subtotal: summary.subtotal,

            tax: summary.tax,

            total: summary.total,

        };



    };



    const ensureCustomerInMap = async (customerMap, customerCode) => {



        if (customerMap.has(customerCode)) {

            return customerMap.get(customerCode);

        }



        const customerRecord = await InvoiceCreate.fetchCustomerByCode(customerCode);

        const customerFields = InvoiceConfig.CUSTOMER_FIELDS;

        const code = String(getFieldValue(customerRecord, customerFields.customerCode) ?? '').trim();

        const customer = {

            customer_code: code,

            customer_name: String(getFieldValue(customerRecord, customerFields.customerName) ?? '').trim(),

            closing_date: normalizeClosingLabel(getFieldValue(customerRecord, customerFields.closingDate)),

        };



        customerMap.set(code, customer);



        return customer;



    };



    const resolveTargetCustomers = async ({ executionLabel, customerMap, targetCustomerCode }) => {



        if (targetCustomerCode) {

            const customer = await ensureCustomerInMap(customerMap, targetCustomerCode);

            return [customer];

        }



        const closingDays = InvoiceCreate.getExecutionTargetClosingDays(executionLabel);

        const customerRecords = await InvoiceCreate.fetchCustomersByClosingDays(closingDays);



        return customerRecords.map((record) => {



            const customerFields = InvoiceConfig.CUSTOMER_FIELDS;

            const code = String(getFieldValue(record, customerFields.customerCode) ?? '').trim();

            const customer = {

                customer_code: code,

                customer_name: String(getFieldValue(record, customerFields.customerName) ?? '').trim(),

                closing_date: normalizeClosingLabel(getFieldValue(record, customerFields.closingDate)),

            };



            customerMap.set(code, customer);



            return customer;



        }).filter((customer) => customer.customer_code !== '');



    };



    BulkInvoiceCreate.previewContext = ({ closingDate, billingFrom, billingTo }) => (

        InvoiceCreate.resolveBillingPeriodContext({

            closingDate,

            billingFrom,

            billingTo,

        })

    );



    const simulateInvoiceFromDeliveries = ({ customerCode, deliveries }) => {



        if (deliveries.length === 0) {

            return null;

        }



        const { details } = InvoiceCreate.buildInvoiceDetails(deliveries);

        const summary = InvoiceCreate.calculateSummary(details);



        if (details.length === 0) {

            return null;

        }



        return {

            customerCode,

            deliveryCount: deliveries.length,

            total: summary.total,

        };



    };



    const fetchDeliveriesForContext = async (context) => (

        InvoiceCreate.fetchDeliveriesByDateRange({

            billingFrom: context.billingFrom,

            billingTo: context.billingTo,

        })

    );



    const gatherCreateCandidates = async ({ closingDate, billingFrom, billingTo, customerCode }) => {



        const executionLabel = normalizeClosingLabel(closingDate);

        const targetCustomerCode = String(customerCode ?? '').trim();

        const context = InvoiceCreate.resolveBillingPeriodContext({

            closingDate: executionLabel,

            billingFrom,

            billingTo,

        });



        let deliveries = [];



        try {

            deliveries = await fetchDeliveriesForContext(context);

        } catch (error) {



            console.error('[AYANAS Bulk Invoice Create] delivery fetch failed', error);

            throw new Error('納品書の取得に失敗しました。');



        }



        const customerMap = buildCustomerMap(await InvoiceCreate.fetchAllCustomers());

        const deliveryGroups = InvoiceCreate.groupDeliveriesByCustomerCode(deliveries);

        const targetCustomers = await resolveTargetCustomers({

            executionLabel,

            customerMap,

            targetCustomerCode,

        });



        if (targetCustomerCode && targetCustomers.length === 0) {

            throw new Error('指定した顧客コードが見つかりません。');

        }



        if (!targetCustomerCode && targetCustomers.length === 0) {

            throw new Error('選択した締日に該当する顧客がありません。');

        }



        const simulated = [];



        for (const customer of targetCustomers) {



            const code = customer.customer_code;

            const customerDeliveries = deliveryGroups.get(code) ?? [];



            if (customerDeliveries.length === 0) {

                const allowed = await allowsZeroSalesCarry(code, context.billingFrom, context.billingTo);

                if (!allowed) {
                    if (targetCustomerCode) {
                        throw new Error(InvoiceCreate.NO_DATA_MESSAGE);
                    }
                    continue;
                }

                simulated.push({
                    customerCode: code,
                    deliveryCount: 0,
                    total: 0,
                });
                continue;

            }



            const item = simulateInvoiceFromDeliveries({

                customerCode: code,

                deliveries: customerDeliveries,

            });



            if (item) {

                simulated.push(item);

            }



        }



        return { context, simulated };



    };



    BulkInvoiceCreate.previewRun = async ({ closingDate, billingFrom, billingTo, customerCode }) => {



        const { context, simulated } = await gatherCreateCandidates({

            closingDate,

            billingFrom,

            billingTo,

            customerCode,

        });



        if (simulated.length === 0) {

            throw new Error(InvoiceCreate.NO_DATA_MESSAGE);

        }



        return {

            closingDate: context.closingDate,

            billingPeriodLabel: context.billingPeriodLabel,

            customerCount: new Set(simulated.map((item) => item.customerCode)).size,

            deliveryCount: simulated.reduce((sum, item) => sum + item.deliveryCount, 0),

            estimatedTotal: simulated.reduce((sum, item) => sum + item.total, 0),

        };



    };



    BulkInvoiceCreate.run = async ({ closingDate, billingFrom, billingTo, customerCode }) => {



        const executionLabel = normalizeClosingLabel(closingDate);

        const targetCustomerCode = String(customerCode ?? '').trim();

        const context = InvoiceCreate.resolveBillingPeriodContext({

            closingDate: executionLabel,

            billingFrom,

            billingTo,

            invoiceDate: InvoiceCreate.formatToday(),

        });



        try {



            let deliveries = [];



            try {

                deliveries = await fetchDeliveriesForContext(context);

            } catch (error) {



                console.error('[AYANAS Bulk Invoice Create] delivery fetch failed', error);

                throw new Error('納品書の取得に失敗しました。');



            }



            const customerMap = buildCustomerMap(await InvoiceCreate.fetchAllCustomers());

            const deliveryGroups = InvoiceCreate.groupDeliveriesByCustomerCode(deliveries);

            const targetCustomers = await resolveTargetCustomers({

                executionLabel,

                customerMap,

                targetCustomerCode,

            });



            if (targetCustomerCode && targetCustomers.length === 0) {

                throw new Error('指定した顧客コードが見つかりません。');

            }



            if (!targetCustomerCode && targetCustomers.length === 0) {

                throw new Error('選択した締日に該当する顧客がありません。');

            }



            const invoiceDateValue = context.invoiceDate;

            const created = [];

            const errors = [];



            for (const customer of targetCustomers) {



                const code = customer.customer_code;

                const customerDeliveries = deliveryGroups.get(code) ?? [];



                if (customerDeliveries.length === 0) {

                    const allowed = await allowsZeroSalesCarry(code, context.billingFrom, context.billingTo);

                    if (!allowed) {
                        if (targetCustomerCode) {
                            throw new Error(InvoiceCreate.NO_DATA_MESSAGE);
                        }
                        continue;
                    }

                }



                const name = customer.customer_name

                    || String(getFieldValue(customerDeliveries[0] || {}, InvoiceConfig.DELIVERY_FIELDS.customerName) ?? '').trim();



                for (const job of context.jobs) {



                    try {



                        const item = await createInvoiceFromDeliveries({

                            customerCode: code,

                            customerName: name,

                            closingYm: context.closingYm,

                            job,

                            deliveries: customerDeliveries,

                            invoiceDate: invoiceDateValue,

                            billingFrom: context.billingFrom,

                            billingTo: context.billingTo,

                        });



                        created.push(item);



                    } catch (error) {



                        errors.push({

                            customerCode: code,

                            customerName: name,

                            message: error?.message || String(error),

                        });



                    }



                }



            }



            const totalAmount = created.reduce((sum, item) => sum + item.total, 0);

            const status = typeof BatchHistory !== 'undefined'

                ? BatchHistory.determineStatus(created.length, errors.length)

                : (errors.length === 0 ? '成功' : '一部失敗');



            if (created.length === 0) {



                if (errors.length > 0) {

                    throw new Error(errors.map((item) => (

                        `${item.customerCode} ${item.customerName}: ${item.message}`

                    )).join('\n'));

                }



                throw new Error(InvoiceCreate.NO_DATA_MESSAGE);



            }



            return {

                invoiceDate: context.invoiceDate,

                closingYm: context.closingYm,

                closingDate: executionLabel,

                billingFrom: context.billingFrom,

                billingTo: context.billingTo,

                batchNo: '',

                historyId: null,

                createdCount: created.length,

                deliveryCount: created.reduce((sum, item) => sum + item.deliveryCount, 0),

                totalAmount,

                customerCount: new Set(created.map((item) => item.customerCode)).size,

                created,

                errors,

                status,

            };



        } catch (error) {



            throw error;



        }



    };



    BulkInvoiceCreate.runBulk = ({ closingDate, billingFrom, billingTo, customerCode }) => (

        BulkInvoiceCreate.run({ closingDate, billingFrom, billingTo, customerCode: customerCode ?? '' })

    );



    BulkInvoiceCreate.runIndividual = ({ closingDate, billingFrom, billingTo, customerCode }) => {



        const code = String(customerCode ?? '').trim();



        if (!code) {

            throw new Error('顧客コード（customer_code）を入力してください。');

        }



        return BulkInvoiceCreate.run({ closingDate, billingFrom, billingTo, customerCode: code });



    };



    BulkInvoiceCreate.fetchClosingOptions = () => (

        InvoiceUtils.fetchCustomerClosingOptions()

    );



    BulkInvoiceCreate.AD_HOC_LABEL = CLOSING.ONCE;



    window.BulkInvoiceCreate = BulkInvoiceCreate;



    /** @deprecated BulkInvoiceCreate を使用 */

    window.MonthlyBilling = BulkInvoiceCreate;



})();

