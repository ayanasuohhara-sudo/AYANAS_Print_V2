(() => {
    'use strict';

    /**
     * AYANAS Print V3
     * templates/delivery.js
     *
     * App 19 納品書を「御請求書」見出し＋法人請求書ヘッダ／フッタで出力する。
     * 明細テーブルは従来納品書の 2 段組（管理番号／お客様名／加工内容／伝票番号・係／単価／数量／金額）。
     */

    const DELIVERY_TEMPLATE_VERSION = '2';
    // 2 段組明細＋請求書ヘッダ／フッタ前提（法人請求書の標準密度に合わせる）
    const DETAILS_PER_PAGE_FIRST = 15;
    const DETAILS_PER_PAGE_NEXT = 20;

    const DEFAULT_COMPANY = {
        name: '株式会社ayanasu',
        postalCode: '〒631-0078',
        address: '奈良県奈良市富雄元町1-13-41',
        tel: 'TEL 0742-47-8390',
        fax: 'FAX 0742-47-8391',
        invoiceRegistrationNo: 'T7150001017765',
    };

    const INVOICE_BANK_LINES = [
        '三井住友銀行\u3000奈良支店\u3000普通\u30001591678',
        '三菱UFJ銀行\u3000富雄出張所\u3000普通\u30000083302',
        'ゆうちょ銀行\u3000四五八\u3000普通\u30002155204',
    ];

    const esc = (value) => Format.escapeHtml(value);

    const resolveSealImageUrl = (sealImage, config = {}) => {

        const configDataUrl = String(config.company_seal_data_url ?? '').trim();

        if (configDataUrl.startsWith('data:')) {
            return configDataUrl;
        }

        if (typeof window.CompanySealDataUrl === 'string' && window.CompanySealDataUrl.startsWith('data:')) {
            return window.CompanySealDataUrl;
        }

        const path = String(sealImage ?? '').trim();

        if (!path) {
            return '';
        }

        if (/^(https?:|data:)/i.test(path)) {
            return path;
        }

        return '';

    };

    const getCompanyInfo = (layout = {}, config = {}) => {

        const source = layout.company ?? DEFAULT_COMPANY;

        return {
            name: source.name ?? DEFAULT_COMPANY.name,
            postalCode: source.postalCode ?? DEFAULT_COMPANY.postalCode,
            address: source.address ?? DEFAULT_COMPANY.address,
            tel: source.tel ?? DEFAULT_COMPANY.tel,
            fax: source.fax ?? DEFAULT_COMPANY.fax,
            invoiceRegistrationNo: source.invoiceRegistrationNo ?? DEFAULT_COMPANY.invoiceRegistrationNo,
            sealImageUrl: resolveSealImageUrl(source.sealImage, config),
            sealOpacity: Number(source.sealOpacity ?? 0.65),
        };

    };

    const formatKimonoSubHtml = (type, spec) => {

        const kimonoType = String(type ?? '').trim();
        const kimonoSpec = String(spec ?? '').trim();

        if (kimonoType && kimonoSpec) {
            return `<span class="detail-kimono-type">${esc(kimonoType)}</span>`
                + `<span class="detail-kimono-spec">${esc(kimonoSpec)}</span>`;
        }

        return esc(kimonoType || kimonoSpec);

    };

    const formatCustomerName = (name) => `${String(name ?? '').trim()}様`;

    const resolveCustomerNameFontSize = (name) => {

        const length = formatCustomerName(name).length;

        if (length <= 14) {
            return '12pt';
        }

        if (length <= 18) {
            return '11pt';
        }

        if (length <= 22) {
            return '10pt';
        }

        if (length <= 28) {
            return '9pt';
        }

        if (length <= 34) {
            return '8.5pt';
        }

        return '8pt';

    };

    const buildCustomerNameHtml = (name) => {

        const customerName = formatCustomerName(name);
        const fontSize = resolveCustomerNameFontSize(name);

        return `<p class="invoice-customer-panel__name" style="font-size:${fontSize}">${esc(customerName)}</p>`;

    };

    const formatPostal = (value) => {

        const raw = String(value ?? '').trim();

        if (!raw) {
            return '';
        }

        return raw.startsWith('〒') ? raw : `〒${raw}`;

    };

    const resolveDisplayCustomerName = (header, layout = {}) => {

        if (layout.recipientMode === 'general') {
            return header.general_client_name || header.pcm_customer_name || header.customer_name;
        }

        return header.pcm_customer_name || header.customer_name;

    };

    const buildCustomerPanelHtml = (header, layout = {}) => {

        const postal = formatPostal(header.customer_postal_code);
        const address = String(header.customer_address ?? '').trim();
        const customerCode = String(header.customer_code ?? '').trim();
        const displayName = resolveDisplayCustomerName(header, layout);
        const showCode = layout.recipientMode !== 'general' && customerCode;

        return `
            <div class="invoice-customer-panel">
                ${postal ? `<p class="invoice-customer-panel__postal">${esc(postal)}</p>` : ''}
                ${address ? `<p class="invoice-customer-panel__address">${esc(address)}</p>` : ''}
                ${buildCustomerNameHtml(displayName)}
                ${showCode ? `<p class="invoice-customer-panel__code">お得意様コード：${esc(customerCode)}</p>` : ''}
            </div>`;

    };

    const buildCustomerPanelBriefHtml = (header, layout = {}) => {

        const customerCode = String(header.customer_code ?? '').trim();
        const displayName = resolveDisplayCustomerName(header, layout);
        const showCode = layout.recipientMode !== 'general' && customerCode;

        return `
            <div class="invoice-customer-panel invoice-customer-panel--brief">
                ${buildCustomerNameHtml(displayName)}
                ${showCode ? `<p class="invoice-customer-panel__code">お得意様コード：${esc(customerCode)}</p>` : ''}
            </div>`;

    };

    const buildCompanyHtml = (company) => {

        const registrationNo = String(company.invoiceRegistrationNo ?? '').trim();
        const sealImageUrl = String(company.sealImageUrl ?? '').trim();
        const sealOpacity = Number.isFinite(company.sealOpacity) ? company.sealOpacity : 0.65;
        const sealHtml = sealImageUrl
            ? `<img class="invoice-header__company-seal" src="${esc(sealImageUrl)}" alt="" style="opacity:${sealOpacity}">`
            : '';

        return `

            <div class="invoice-header__company">
                ${sealHtml}
                <div class="invoice-header__company-body">
                    <p class="company-name">${esc(company.name)}</p>
                    ${registrationNo ? `<p class="company-registration">登録番号：${esc(registrationNo)}</p>` : ''}
                    <p class="company-postal">${esc(company.postalCode)}</p>
                    <p class="company-address">${esc(company.address)}</p>
                    <p class="company-contact">${esc(company.tel)}</p>
                    <p class="company-contact">${esc(company.fax)}</p>
                </div>
            </div>`;

    };

    const buildPageNoHtml = (pageNumber, totalPages) => (
        `<p class="invoice-page-no">${pageNumber} / ${totalPages}</p>`
    );

    const buildHeaderHtml = (header, layout, pageMeta = {}, config = {}) => {

        const company = getCompanyInfo(layout, config);
        const pageNumber = pageMeta.pageNumber ?? 1;
        const showFullAddressee = pageNumber === 1;
        const showBriefAddressee = pageNumber > 1;
        const showCompany = pageNumber === 1;

        return `
<header class="invoice-header${showFullAddressee ? '' : ' invoice-header--continued'}">
    <div class="invoice-header__left">
        ${showFullAddressee ? buildCustomerPanelHtml(header, layout) : ''}
        ${showBriefAddressee ? buildCustomerPanelBriefHtml(header, layout) : ''}
    </div>
    <div class="invoice-header__right">
        <div class="invoice-header__info">
            <h1 class="invoice-title">御請求書</h1>
            <div class="invoice-header__doc">
                <p class="invoice-doc-item">納品番号：${esc(header.delivery_no)}</p>
                <p class="invoice-doc-item">納品日：${esc(Format.formatDate(header.delivery_date))}</p>
            </div>
            ${showCompany ? buildCompanyHtml(company) : ''}
        </div>
    </div>
</header>`;

    };

    const buildEmptyDetailPairHtml = () => (
        `<tr class="detail-row detail-row--primary detail-row--empty">`
        + `<td class="detail-cell--merged" rowspan="2"></td>`
        + `<td class="detail-cell--merged" rowspan="2"></td>`
        + `<td class="detail-cell--stack"></td>`
        + `<td class="detail-cell--stack"></td>`
        + `<td class="num detail-cell--merged" rowspan="2"></td>`
        + `<td class="num detail-cell--merged" rowspan="2"></td>`
        + `<td class="num detail-cell--merged" rowspan="2"></td>`
        + `</tr>`
        + `<tr class="detail-row detail-row--secondary detail-row--empty">`
        + `<td class="detail-cell--stack detail-cell--item-sub"></td>`
        + `<td class="detail-cell--stack"></td>`
        + `</tr>`
    );

    const buildDetailPairHtml = (detail) => {

        if (!detail) {
            return buildEmptyDetailPairHtml();
        }

        return `<tr class="detail-row detail-row--primary">`
            + `<td class="detail-cell--merged" rowspan="2">${esc(detail.manage_no)}</td>`
            + `<td class="detail-cell--merged" rowspan="2">${esc(detail.client_name)}</td>`
            + `<td class="detail-cell--stack">${esc(detail.item_name)}</td>`
            + `<td class="detail-cell--stack">${esc(detail.slip_no)}</td>`
            + `<td class="num detail-cell--merged" rowspan="2">${esc(Format.formatMoney(detail.unit_price))}</td>`
            + `<td class="num detail-cell--merged" rowspan="2">${esc(detail.qty)}</td>`
            + `<td class="num detail-cell--merged" rowspan="2">${esc(Format.formatMoney(detail.amount))}</td>`
            + `</tr>`
            + `<tr class="detail-row detail-row--secondary">`
            + `<td class="detail-cell--stack detail-cell--item-sub">${formatKimonoSubHtml(detail.kimono_type, detail.kimono_spec)}</td>`
            + `<td class="detail-cell--stack">${esc(detail.in_charge)}</td>`
            + `</tr>`;

    };

    const buildDetailRowsHtml = (details) => details.map((detail) => buildDetailPairHtml(detail)).join('');

    const buildDetailTableHtml = (details) => `

<table class="delivery-detail-table">
    <thead>
        <tr class="detail-head">
            <th>管理番号</th>
            <th>お客様名</th>
            <th>加工内容</th>
            <th>伝票番号 / 係</th>
            <th>単価</th>
            <th>数量</th>
            <th>金額</th>
        </tr>
    </thead>
    <tbody>
${buildDetailRowsHtml(details)}
    </tbody>
</table>`;

    const resolveSummaryAmounts = (summary) => {

        const subtotal = summary.subtotal
            ?? summary.totalAmount
            ?? summary.exclusive
            ?? 0;
        const tax = summary.tax ?? Math.round(subtotal * 0.10);
        const total = summary.total
            || summary.billedInclusive
            || (subtotal + tax);
        const currentBillingAmount = summary.currentBillingAmount
            ?? summary.invoiceAmount
            ?? summary.billedInclusive
            ?? total;

        return {
            subtotal,
            tax,
            total,
            currentBillingAmount,
        };

    };

    const buildAmountOverviewHtml = (summary) => {

        const amounts = resolveSummaryAmounts(summary);

        return `

<div class="invoice-amount-overview invoice-amount-overview--no-carry">
    <table class="invoice-summary invoice-summary--overview">
        <thead>
            <tr>
                <th>小計</th>
                <th>消費税</th>
                <th>税込合計</th>
                <th class="invoice-amount-overview__current-head">今回ご請求金額</th>
            </tr>
        </thead>
        <tbody>
            <tr>
                <td class="num">${esc(Format.formatMoney(amounts.subtotal))}</td>
                <td class="num">${esc(Format.formatMoney(amounts.tax))}</td>
                <td class="num">${esc(Format.formatMoney(amounts.total))}</td>
                <td class="num invoice-amount-overview__current">${esc(Format.formatMoney(amounts.currentBillingAmount))}</td>
            </tr>
        </tbody>
    </table>
</div>`;

    };

    const buildPage1FooterHtml = (summary) => {

        const amounts = resolveSummaryAmounts(summary);
        const [firstLine, secondLine, thirdLine] = INVOICE_BANK_LINES;

        return `

<table class="invoice-page1-footer-table">
    <colgroup>
        <col class="invoice-page1-footer__col-bank-label">
        <col class="invoice-page1-footer__col-bank-account">
        <col class="invoice-page1-footer__col-total-label">
        <col class="invoice-page1-footer__col-total-value">
    </colgroup>
    <tbody>
        <tr class="invoice-page1-footer__row">
            <th class="invoice-bank-info__label" rowspan="3">振込先</th>
            <td class="invoice-bank-info__account">${esc(firstLine)}</td>
            <th class="invoice-page1-totals__label">税抜合計</th>
            <td class="num invoice-page1-totals__value">${esc(Format.formatMoney(amounts.subtotal))}</td>
        </tr>
        <tr class="invoice-page1-footer__row">
            <td class="invoice-bank-info__account">${esc(secondLine)}</td>
            <th class="invoice-page1-totals__label">消費税（10％）</th>
            <td class="num invoice-page1-totals__value">${esc(Format.formatMoney(amounts.tax))}</td>
        </tr>
        <tr class="invoice-page1-footer__row invoice-summary__total">
            <td class="invoice-bank-info__account">${esc(thirdLine)}</td>
            <th class="invoice-page1-totals__label">税込合計</th>
            <td class="num invoice-page1-totals__value">${esc(Format.formatMoney(amounts.total))}</td>
        </tr>
    </tbody>
</table>`;

    };

    const buildDeliveryDetailPages = (details) => {

        const pages = [];

        if (!Array.isArray(details) || details.length === 0) {
            pages.push(Core.Report.padPageDetails([], DETAILS_PER_PAGE_FIRST));
            return pages;
        }

        pages.push(Core.Report.padPageDetails(
            details.slice(0, DETAILS_PER_PAGE_FIRST),
            DETAILS_PER_PAGE_FIRST
        ));

        let index = DETAILS_PER_PAGE_FIRST;

        while (index < details.length) {

            const chunk = details.slice(index, index + DETAILS_PER_PAGE_NEXT);

            pages.push(Core.Report.padPageDetails(chunk, DETAILS_PER_PAGE_NEXT));
            index += DETAILS_PER_PAGE_NEXT;

        }

        return pages;

    };

    const buildPageHtml = (header, pageDetails, summary, layout, options = {}, config = {}) => {

        const {
            pageNumber = 1,
            totalPages = 1,
        } = options;

        const isPage1 = pageNumber === 1;

        return `
    ${buildHeaderHtml(header, layout, { pageNumber, totalPages }, config)}
    ${isPage1 ? buildAmountOverviewHtml(summary) : ''}
    ${buildDetailTableHtml(pageDetails)}
    ${isPage1 ? buildPage1FooterHtml(summary) : ''}
    ${buildPageNoHtml(pageNumber, totalPages)}`;

    };

    const DeliveryTemplate = TemplateInterface.create('DeliveryTemplate', (data, config = {}, layout = {}) => {

        console.info(`[AYANAS Print V3] delivery template v${DELIVERY_TEMPLATE_VERSION} (御請求書)`);

        if (typeof Format === 'undefined') {
            throw new Error('Format モジュールが読み込まれていません。');
        }

        Validation.assertDetailReportData(data);

        const { header, details, summary } = data;
        const detailPages = buildDeliveryDetailPages(details);
        const totalPages = detailPages.length;
        const pagesHtml = detailPages.map((pageDetails, index) => (
            `<div class="page">${buildPageHtml(
                header,
                pageDetails,
                summary,
                layout,
                {
                    pageNumber: index + 1,
                    totalPages,
                },
                config
            )}
</div>`
        )).join('\n');

        return Common.buildDocumentHtml({
            title: '御請求書',
            bodyClass: Common.getBodyClass(layout),
            content: pagesHtml,
            multiPage: true,
        });

    });

    window.DeliveryTemplate = DeliveryTemplate;

})();
