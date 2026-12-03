(function () {
    'use strict';

    /**
     * 請求書 App 35 — 月次売上一覧 UI（請求済・対象期間・取引先）
     * INVOICE_SALES_DESKTOP_JS_VERSION: 1.0.0
     * 前提: invoice_sales.js を先に読み込む（InvoiceSales）
     */

    const INVOICE_SALES_DESKTOP_JS_VERSION = '1.0.0';
    const INVOICE_APP_ID = 35;
    const BUTTON_ID = 'ayanas-invoice-sales-button';
    const DIALOG_ID = 'ayanas-invoice-sales-dialog';
    const STYLE_ID = 'ayanas-invoice-sales-style';
    const INVOICE_CREATE_ACTIONS_ID = 'ayanas-invoice-create-actions';
    const INVOICE_INDEX_TOOLBAR_ID = 'ayanas-invoice-index-toolbar';

    let attachRetryTimer = 0;
    let cachedInvoices = [];
    let viewMode = 'period'; // period | customer
    let selectedPeriodKey = '';
    let selectedCustomerKey = '';

    const InvoiceSalesDesktop = {
        VERSION: INVOICE_SALES_DESKTOP_JS_VERSION,
    };

    const isInvoiceApp = () => {
        if (typeof kintone === 'undefined' || typeof kintone.app?.getId !== 'function') {
            return false;
        }

        return kintone.app.getId() === INVOICE_APP_ID;
    };

    const assertModule = () => {
        if (typeof InvoiceSales === 'undefined') {
            throw new Error('InvoiceSales が読み込まれていません。invoice_sales.js を先に設定してください。');
        }
    };

    const escapeHtml = (value) => String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const formatMoney = (value) => {
        const number = Number(value) || 0;

        return number.toLocaleString('ja-JP');
    };

    const formatYmLabel = (ym) => {
        if (!ym || ym === '未設定') {
            return '締年月 未設定';
        }

        const match = String(ym).match(/^(\d{4})-(\d{2})$/);

        if (!match) {
            return `締年月 ${ym}`;
        }

        return `${match[1]}年${Number(match[2])}月`;
    };

    const currentYm = () => {
        const now = new Date();
        const month = String(now.getMonth() + 1).padStart(2, '0');

        return `${now.getFullYear()}-${month}`;
    };

    const shiftYm = (ym, deltaMonths) => {
        const match = String(ym).match(/^(\d{4})-(\d{2})$/);

        if (!match) {
            return ym;
        }

        const date = new Date(Number(match[1]), Number(match[2]) - 1 + deltaMonths, 1);
        const month = String(date.getMonth() + 1).padStart(2, '0');

        return `${date.getFullYear()}-${month}`;
    };

    const ensureStyle = () => {
        if (document.getElementById(STYLE_ID)) {
            return;
        }

        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
#${DIALOG_ID} {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: flex;
  align-items: stretch;
  justify-content: center;
  font-family: "Hiragino Sans", "Noto Sans JP", sans-serif;
}
#${DIALOG_ID} .ayanas-sales-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(20, 24, 28, 0.45);
}
#${DIALOG_ID} .ayanas-sales-panel {
  position: relative;
  margin: 24px;
  width: min(1100px, calc(100vw - 48px));
  max-height: calc(100vh - 48px);
  overflow: auto;
  background: #f7f4ef;
  border: 1px solid #d8d0c4;
  box-shadow: 0 18px 48px rgba(20, 24, 28, 0.18);
  color: #1f2428;
}
#${DIALOG_ID} .ayanas-sales-header {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  align-items: flex-start;
  padding: 20px 24px 12px;
  border-bottom: 1px solid #e2d9cc;
  background: linear-gradient(180deg, #fffdf9 0%, #f7f4ef 100%);
  position: sticky;
  top: 0;
  z-index: 1;
}
#${DIALOG_ID} .ayanas-sales-title {
  margin: 0;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
#${DIALOG_ID} .ayanas-sales-lead {
  margin: 6px 0 0;
  font-size: 13px;
  color: #5b636a;
  line-height: 1.5;
}
#${DIALOG_ID} .ayanas-sales-close {
  border: 1px solid #c9c0b4;
  background: #fff;
  padding: 8px 14px;
  cursor: pointer;
}
#${DIALOG_ID} .ayanas-sales-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 16px;
  align-items: end;
  padding: 16px 24px;
  border-bottom: 1px solid #e2d9cc;
}
#${DIALOG_ID} .ayanas-sales-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: #5b636a;
}
#${DIALOG_ID} .ayanas-sales-field input,
#${DIALOG_ID} .ayanas-sales-field select {
  min-width: 140px;
  padding: 7px 8px;
  border: 1px solid #c9c0b4;
  background: #fff;
  font-size: 14px;
}
#${DIALOG_ID} .ayanas-sales-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
#${DIALOG_ID} .ayanas-sales-actions button,
#${DIALOG_ID} .ayanas-sales-tabs button {
  border: 1px solid #c9c0b4;
  background: #fff;
  padding: 8px 14px;
  cursor: pointer;
  font-size: 13px;
}
#${DIALOG_ID} .ayanas-sales-actions button.primary,
#${DIALOG_ID} .ayanas-sales-tabs button.active {
  background: #1f2428;
  border-color: #1f2428;
  color: #fff;
}
#${DIALOG_ID} .ayanas-sales-tabs {
  display: flex;
  gap: 8px;
  padding: 12px 24px 0;
}
#${DIALOG_ID} .ayanas-sales-body {
  padding: 12px 24px 24px;
}
#${DIALOG_ID} .ayanas-sales-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 16px 28px;
  margin: 0 0 14px;
  padding: 12px 14px;
  background: #fff;
  border: 1px solid #e2d9cc;
  font-size: 14px;
}
#${DIALOG_ID} .ayanas-sales-summary strong {
  display: block;
  font-size: 12px;
  font-weight: 600;
  color: #5b636a;
  margin-bottom: 2px;
}
#${DIALOG_ID} .ayanas-sales-breadcrumb {
  margin: 0 0 10px;
  font-size: 13px;
  color: #5b636a;
}
#${DIALOG_ID} .ayanas-sales-breadcrumb button {
  border: 0;
  background: transparent;
  color: #0b57d0;
  cursor: pointer;
  padding: 0;
  font-size: 13px;
}
#${DIALOG_ID} table.ayanas-sales-table {
  width: 100%;
  border-collapse: collapse;
  background: #fff;
  border: 1px solid #e2d9cc;
  font-size: 13px;
}
#${DIALOG_ID} table.ayanas-sales-table th,
#${DIALOG_ID} table.ayanas-sales-table td {
  padding: 9px 10px;
  border-bottom: 1px solid #ece5da;
  text-align: left;
  vertical-align: top;
}
#${DIALOG_ID} table.ayanas-sales-table th {
  background: #f3eee6;
  font-weight: 600;
  white-space: nowrap;
}
#${DIALOG_ID} table.ayanas-sales-table td.num,
#${DIALOG_ID} table.ayanas-sales-table th.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
#${DIALOG_ID} table.ayanas-sales-table tr.clickable {
  cursor: pointer;
}
#${DIALOG_ID} table.ayanas-sales-table tr.clickable:hover {
  background: #f5f8fc;
}
#${DIALOG_ID} table.ayanas-sales-table tr.month-row td {
  background: #efe8dc;
  font-weight: 700;
}
#${DIALOG_ID} .ayanas-sales-empty,
#${DIALOG_ID} .ayanas-sales-status {
  padding: 24px 8px;
  color: #5b636a;
  font-size: 14px;
}
#${DIALOG_ID} a.ayanas-sales-link {
  color: #0b57d0;
  text-decoration: none;
}
#${DIALOG_ID} a.ayanas-sales-link:hover {
  text-decoration: underline;
}
`;
        document.head.appendChild(style);
    };

    const removeDialog = () => {
        document.getElementById(DIALOG_ID)?.remove();
    };

    const getFilterValues = () => {
        const dialog = document.getElementById(DIALOG_ID);

        return {
            closingYmFrom: String(dialog?.querySelector('[data-field="closingYmFrom"]')?.value || '').trim(),
            closingYmTo: String(dialog?.querySelector('[data-field="closingYmTo"]')?.value || '').trim(),
            customerCode: String(dialog?.querySelector('[data-field="customerCode"]')?.value || '').trim(),
        };
    };

    const renderTotalsCells = (totals) => `
<td class="num">${formatMoney(totals.count)}</td>
<td class="num">${formatMoney(totals.subtotal)}</td>
<td class="num">${formatMoney(totals.tax)}</td>
<td class="num">${formatMoney(totals.amount)}</td>`;

    const renderSummary = (totals, label) => `
<div class="ayanas-sales-summary">
  <div><strong>${escapeHtml(label || '合計')}</strong>${escapeHtml(formatMoney(totals.count))} 件</div>
  <div><strong>税抜</strong>${escapeHtml(formatMoney(totals.subtotal))} 円</div>
  <div><strong>消費税</strong>${escapeHtml(formatMoney(totals.tax))} 円</div>
  <div><strong>請求額（税込）</strong>${escapeHtml(formatMoney(totals.amount))} 円</div>
</div>`;

    const renderInvoiceRows = (invoices) => {
        if (!invoices.length) {
            return '<div class="ayanas-sales-empty">該当する請求書がありません。</div>';
        }

        const rows = invoices.map((row) => {
            const href = row.recordId
                ? `/k/${INVOICE_APP_ID}/show#record=${encodeURIComponent(row.recordId)}`
                : '';
            const noCell = href
                ? `<a class="ayanas-sales-link" href="${href}" target="_blank" rel="noopener">${escapeHtml(row.invoiceNo || row.recordId)}</a>`
                : escapeHtml(row.invoiceNo || '—');

            return `
<tr>
  <td>${noCell}</td>
  <td>${escapeHtml(row.invoiceDate || '—')}</td>
  <td>${escapeHtml(row.customerLabel)}</td>
  <td>${escapeHtml(row.periodLabel)}</td>
  <td class="num">${escapeHtml(formatMoney(row.subtotal))}</td>
  <td class="num">${escapeHtml(formatMoney(row.tax))}</td>
  <td class="num">${escapeHtml(formatMoney(row.amount))}</td>
</tr>`;
        }).join('');

        return `
<table class="ayanas-sales-table">
  <thead>
    <tr>
      <th>請求番号</th>
      <th>請求日</th>
      <th>取引先</th>
      <th>対象期間</th>
      <th class="num">税抜</th>
      <th class="num">税</th>
      <th class="num">請求額</th>
    </tr>
  </thead>
  <tbody>${rows}</tbody>
</table>`;
    };

    const renderPeriodView = () => {
        const filters = getFilterValues();
        const scoped = cachedInvoices.filter((row) => {
            if (filters.customerCode && row.customerCode !== filters.customerCode) {
                return false;
            }

            return true;
        });

        if (selectedCustomerKey) {
            const customerRows = scoped.filter((row) => row.customerKey === selectedCustomerKey
                && (!selectedPeriodKey || row.periodKey === selectedPeriodKey));
            const label = customerRows[0]?.customerLabel || selectedCustomerKey;
            const periodLabel = selectedPeriodKey
                ? (customerRows[0]?.periodLabel || selectedPeriodKey)
                : '選択中の範囲';

            return `
<div class="ayanas-sales-breadcrumb">
  <button type="button" data-action="back-root">月次・対象期間</button>
  ${selectedPeriodKey ? ` / <button type="button" data-action="back-period">取引先</button>` : ''}
  / ${escapeHtml(label)}（${escapeHtml(periodLabel)}）
</div>
${renderSummary(
        customerRows.reduce((acc, row) => {
            acc.count += 1;
            acc.subtotal += row.subtotal;
            acc.tax += row.tax;
            acc.amount += row.amount;
            return acc;
        }, InvoiceSales.emptyTotals()),
        '選択取引先'
    )}
${renderInvoiceRows(customerRows)}`;
        }

        if (selectedPeriodKey) {
            const byCustomer = InvoiceSales.aggregateByCustomer(scoped, { periodKey: selectedPeriodKey });
            const periodLabel = byCustomer.invoices[0]?.periodLabel || selectedPeriodKey;
            const rows = byCustomer.customers.map((customer) => `
<tr class="clickable" data-action="open-customer" data-customer-key="${escapeHtml(customer.customerKey)}">
  <td>${escapeHtml(customer.customerLabel)}</td>
  ${renderTotalsCells(customer.totals)}
</tr>`).join('');

            return `
<div class="ayanas-sales-breadcrumb">
  <button type="button" data-action="back-root">月次・対象期間</button>
  / ${escapeHtml(periodLabel)}
</div>
${renderSummary(byCustomer.grand, '対象期間合計')}
<table class="ayanas-sales-table">
  <thead>
    <tr>
      <th>取引先</th>
      <th class="num">件数</th>
      <th class="num">税抜</th>
      <th class="num">税</th>
      <th class="num">請求額</th>
    </tr>
  </thead>
  <tbody>${rows || '<tr><td colspan="5">取引先がありません。</td></tr>'}</tbody>
</table>`;
        }

        const byPeriod = InvoiceSales.aggregateByPeriod(scoped);
        const bodyRows = [];

        byPeriod.months.forEach((month) => {
            bodyRows.push(`
<tr class="month-row">
  <td>${escapeHtml(formatYmLabel(month.closingYm))}</td>
  <td>月計</td>
  ${renderTotalsCells(month.totals)}
</tr>`);

            month.periods.forEach((period) => {
                bodyRows.push(`
<tr class="clickable" data-action="open-period" data-period-key="${escapeHtml(period.periodKey)}">
  <td style="padding-left:22px;">${escapeHtml(period.periodLabel)}</td>
  <td>${escapeHtml(period.closingDate || '—')}</td>
  ${renderTotalsCells(period.totals)}
</tr>`);
            });
        });

        return `
${renderSummary(byPeriod.grand, '請求済合計')}
<table class="ayanas-sales-table">
  <thead>
    <tr>
      <th>対象期間 / 月</th>
      <th>締日</th>
      <th class="num">件数</th>
      <th class="num">税抜</th>
      <th class="num">税</th>
      <th class="num">請求額</th>
    </tr>
  </thead>
  <tbody>${bodyRows.join('') || '<tr><td colspan="6">データがありません。集計を実行してください。</td></tr>'}</tbody>
</table>`;
    };

    const renderCustomerView = () => {
        const filters = getFilterValues();
        const scoped = cachedInvoices.filter((row) => {
            if (filters.customerCode && row.customerCode !== filters.customerCode) {
                return false;
            }

            return true;
        });

        if (selectedCustomerKey) {
            const byCustomer = InvoiceSales.aggregateByCustomer(scoped);
            const customer = byCustomer.customers.find((row) => row.customerKey === selectedCustomerKey);

            if (!customer) {
                return '<div class="ayanas-sales-empty">取引先が見つかりません。</div>';
            }

            const periodRows = customer.periods.map((period) => `
<tr class="clickable" data-action="open-period-from-customer" data-period-key="${escapeHtml(period.periodKey)}" data-customer-key="${escapeHtml(customer.customerKey)}">
  <td>${escapeHtml(period.periodLabel)}</td>
  <td>${escapeHtml(period.closingYm || '—')}</td>
  ${renderTotalsCells(period.totals)}
</tr>`).join('');

            return `
<div class="ayanas-sales-breadcrumb">
  <button type="button" data-action="back-root">取引先一覧</button>
  / ${escapeHtml(customer.customerLabel)}
</div>
${renderSummary(customer.totals, '取引先合計')}
<table class="ayanas-sales-table">
  <thead>
    <tr>
      <th>対象期間</th>
      <th>締年月</th>
      <th class="num">件数</th>
      <th class="num">税抜</th>
      <th class="num">税</th>
      <th class="num">請求額</th>
    </tr>
  </thead>
  <tbody>${periodRows}</tbody>
</table>
<div style="margin-top:16px;">
  <h3 style="margin:0 0 8px;font-size:15px;">請求書明細</h3>
  ${renderInvoiceRows(customer.invoices)}
</div>`;
        }

        const byCustomer = InvoiceSales.aggregateByCustomer(scoped);
        const rows = byCustomer.customers.map((customer) => `
<tr class="clickable" data-action="open-customer" data-customer-key="${escapeHtml(customer.customerKey)}">
  <td>${escapeHtml(customer.customerLabel)}</td>
  ${renderTotalsCells(customer.totals)}
</tr>`).join('');

        return `
${renderSummary(byCustomer.grand, '請求済合計')}
<table class="ayanas-sales-table">
  <thead>
    <tr>
      <th>取引先</th>
      <th class="num">件数</th>
      <th class="num">税抜</th>
      <th class="num">税</th>
      <th class="num">請求額</th>
    </tr>
  </thead>
  <tbody>${rows || '<tr><td colspan="5">データがありません。集計を実行してください。</td></tr>'}</tbody>
</table>`;
    };

    const renderBody = () => {
        const body = document.querySelector(`#${DIALOG_ID} .ayanas-sales-body`);

        if (!body) {
            return;
        }

        body.innerHTML = viewMode === 'customer' ? renderCustomerView() : renderPeriodView();

        body.querySelectorAll('[data-action]').forEach((el) => {
            el.addEventListener('click', (event) => {
                const action = el.getAttribute('data-action');

                if (action === 'open-period') {
                    selectedPeriodKey = el.getAttribute('data-period-key') || '';
                    selectedCustomerKey = '';
                    renderBody();
                    return;
                }

                if (action === 'open-customer') {
                    selectedCustomerKey = el.getAttribute('data-customer-key') || '';
                    renderBody();
                    return;
                }

                if (action === 'open-period-from-customer') {
                    selectedPeriodKey = el.getAttribute('data-period-key') || '';
                    selectedCustomerKey = el.getAttribute('data-customer-key') || '';
                    viewMode = 'period';
                    syncTabs();
                    renderBody();
                    return;
                }

                if (action === 'back-root') {
                    selectedPeriodKey = '';
                    selectedCustomerKey = '';
                    renderBody();
                    return;
                }

                if (action === 'back-period') {
                    selectedCustomerKey = '';
                    renderBody();
                }

                event.preventDefault();
            });
        });
    };

    const syncTabs = () => {
        document.querySelectorAll(`#${DIALOG_ID} .ayanas-sales-tabs button`).forEach((button) => {
            const mode = button.getAttribute('data-mode');
            button.classList.toggle('active', mode === viewMode);
        });
    };

    const setStatus = (message) => {
        const body = document.querySelector(`#${DIALOG_ID} .ayanas-sales-body`);

        if (body) {
            body.innerHTML = `<div class="ayanas-sales-status">${escapeHtml(message)}</div>`;
        }
    };

    const loadSales = async () => {
        assertModule();

        const button = document.querySelector(`#${DIALOG_ID} [data-action="load"]`);
        const filters = getFilterValues();

        if (button) {
            button.disabled = true;
            button.textContent = '集計中...';
        }

        setStatus('請求済データを取得しています...');

        try {
            cachedInvoices = await InvoiceSales.fetchBilledInvoices(filters);
            selectedPeriodKey = '';
            selectedCustomerKey = '';
            renderBody();
        } catch (error) {
            console.error('[invoice_sales_desktop]', error);
            const message = error instanceof Error ? error.message : String(error);
            setStatus(`集計に失敗しました: ${message}`);
        } finally {
            if (button) {
                button.disabled = false;
                button.textContent = '集計する';
            }
        }
    };

    const buildDialogHtml = () => {
        const to = currentYm();
        const from = shiftYm(to, -5);

        return `
<div id="${DIALOG_ID}" role="dialog" aria-modal="true" aria-label="売上一覧">
  <div class="ayanas-sales-backdrop" data-action="close"></div>
  <div class="ayanas-sales-panel">
    <div class="ayanas-sales-header">
      <div>
        <h2 class="ayanas-sales-title">売上一覧（請求済）</h2>
        <p class="ayanas-sales-lead">請求書発行済み（請求済）を、請求締年月・対象期間ごとに集計します。行をクリックすると取引先別・請求書明細に進めます。読取専用です。</p>
      </div>
      <button type="button" class="ayanas-sales-close" data-action="close">閉じる</button>
    </div>
    <div class="ayanas-sales-filters">
      <label class="ayanas-sales-field">締年月（開始）
        <input data-field="closingYmFrom" type="month" value="${escapeHtml(from)}">
      </label>
      <label class="ayanas-sales-field">締年月（終了）
        <input data-field="closingYmTo" type="month" value="${escapeHtml(to)}">
      </label>
      <label class="ayanas-sales-field">取引先コード（任意）
        <input data-field="customerCode" type="text" placeholder="例: A001" autocomplete="off">
      </label>
      <div class="ayanas-sales-actions">
        <button type="button" class="primary" data-action="load">集計する</button>
      </div>
    </div>
    <div class="ayanas-sales-tabs">
      <button type="button" class="active" data-mode="period">月次・対象期間</button>
      <button type="button" data-mode="customer">取引先別</button>
    </div>
    <div class="ayanas-sales-body">
      <div class="ayanas-sales-status">締年月を指定して「集計する」を押してください。</div>
    </div>
  </div>
</div>`;
    };

    const bindDialog = (dialog) => {
        dialog.querySelectorAll('[data-action="close"]').forEach((el) => {
            el.addEventListener('click', removeDialog);
        });

        dialog.querySelector('[data-action="load"]')?.addEventListener('click', () => {
            loadSales().catch((error) => {
                window.alert(error instanceof Error ? error.message : String(error));
            });
        });

        dialog.querySelectorAll('.ayanas-sales-tabs button').forEach((button) => {
            button.addEventListener('click', () => {
                viewMode = button.getAttribute('data-mode') || 'period';
                selectedPeriodKey = '';
                selectedCustomerKey = '';
                syncTabs();
                renderBody();
            });
        });
    };

    const showDialog = () => {
        assertModule();
        ensureStyle();
        removeDialog();

        cachedInvoices = [];
        viewMode = 'period';
        selectedPeriodKey = '';
        selectedCustomerKey = '';

        const wrapper = document.createElement('div');
        wrapper.innerHTML = buildDialogHtml().trim();
        const dialog = wrapper.firstElementChild;
        document.body.appendChild(dialog);
        bindDialog(dialog);
    };

    const createButton = () => {
        const button = document.createElement('button');
        button.id = BUTTON_ID;
        button.type = 'button';
        button.className = 'kintoneplugin-button-dialog-ok';
        button.textContent = '売上一覧';
        button.style.margin = '8px';
        button.addEventListener('click', () => {
            try {
                showDialog();
            } catch (error) {
                window.alert(error instanceof Error ? error.message : String(error));
            }
        });

        return button;
    };

    const attachToInvoiceToolbar = (button) => {
        const actions = document.getElementById(INVOICE_CREATE_ACTIONS_ID);

        if (actions) {
            if (button.parentElement !== actions) {
                actions.appendChild(button);
            }

            return true;
        }

        const invoiceToolbar = document.getElementById(INVOICE_INDEX_TOOLBAR_ID);

        if (!invoiceToolbar) {
            return false;
        }

        if (button.parentElement !== invoiceToolbar) {
            invoiceToolbar.appendChild(button);
        }

        return true;
    };

    const mountOwnToolbar = (button) => {
        if (button.parentElement) {
            return;
        }

        const headerMenu = kintone.app.getHeaderMenuSpaceElement();

        if (headerMenu) {
            headerMenu.appendChild(button);
            return;
        }

        const headerSpace = kintone.app.getHeaderSpaceElement();

        if (headerSpace) {
            headerSpace.prepend(button);
        }
    };

    const mountButton = () => {
        let button = document.getElementById(BUTTON_ID);

        if (!(button instanceof HTMLButtonElement)) {
            button = createButton();
        }

        if (attachToInvoiceToolbar(button)) {
            return;
        }

        mountOwnToolbar(button);

        if (attachRetryTimer) {
            window.clearInterval(attachRetryTimer);
        }

        let attempts = 0;

        attachRetryTimer = window.setInterval(() => {
            attempts += 1;
            const existing = document.getElementById(BUTTON_ID) || button;

            if (attachToInvoiceToolbar(existing)) {
                window.clearInterval(attachRetryTimer);
                attachRetryTimer = 0;
                return;
            }

            if (attempts >= 40) {
                window.clearInterval(attachRetryTimer);
                attachRetryTimer = 0;
            }
        }, 250);
    };

    kintone.events.on('app.record.index.show', (event) => {
        if (!isInvoiceApp()) {
            return event;
        }

        mountButton();

        return event;
    });

    window.InvoiceSalesDesktop = InvoiceSalesDesktop;
    console.info(`[invoice_sales_desktop] loaded ${INVOICE_SALES_DESKTOP_JS_VERSION}`);
})();
