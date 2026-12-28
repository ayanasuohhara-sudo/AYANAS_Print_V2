(function () {
    'use strict';

    /**
     * 工場・店舗 作業状況ポータル — 一覧画面。
     * ステータスは変更しない。
     */

    const ROOT_ID = 'ayanas-floor-portal-root';
    const BODY_CLASS = 'ayanas-floor-portal-active';

    const Engine = window.CAYANAS_FloorPortalEngine;

    if (!Engine || typeof CAYANAS_FLOOR_PORTAL === 'undefined') {
        console.error('[floor_portal] 依存 JS が未読込です。');
        return;
    }

    const cfg = () => CAYANAS_FLOOR_PORTAL;

    let mode = '';
    let stock = null;
    let dailySummary = null;
    let workId = '';
    let deadlineId = '';
    let query = '';
    let notice = '';
    let highlightManageNo = '';
    let loading = false;
    let loadError = '';
    let timerId = 0;
    let requestSerial = 0;
    let shellReady = false;
    let fetchedRecords = [];
    let factoryCalendar = null;
    let calendarYear = 0;
    let calendarMonth = 0;
    let calendarSelectedYmd = '';
    let calendarWarning = '';

    const escapeHtml = (value) => String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const formatHm = (date) => new Intl.DateTimeFormat('ja-JP', {
        timeZone: 'Asia/Tokyo',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).format(date);

    const appUrl = (appId) => location.origin + '/k/' + appId + '/';

    const resolveAppId = (appKey) => {
        const app = cfg().APP || {};
        const id = app[appKey];
        return typeof id === 'number' && id > 0 ? id : 0;
    };

    /** 店舗: グループ化メニュー。工場: 従来の3ショートカット。App85 は載せない。 */
    const renderMenuHtml = () => {
        const ui = cfg().UI;
        const app = cfg().APP;

        if (mode !== cfg().MODE.store) {
            return ''
                + '<nav class="cayan-fp-links" aria-label="工場ショートカット">'
                + '<a class="cayan-fp-btn" href="' + escapeHtml(appUrl(app.locationInbound)) + '" target="_blank" rel="noopener">' + escapeHtml(ui.shortcutInbound) + '</a>'
                + '<a class="cayan-fp-btn" href="' + escapeHtml(appUrl(app.internalWork)) + '" target="_blank" rel="noopener">' + escapeHtml(ui.shortcutWork) + '</a>'
                + '<a class="cayan-fp-btn" href="' + escapeHtml(appUrl(app.completeRegister)) + '" target="_blank" rel="noopener">' + escapeHtml(ui.shortcutComplete) + '</a>'
                + '</nav>';
        }

        const groups = Array.isArray(cfg().STORE_MENU_GROUPS) ? cfg().STORE_MENU_GROUPS : [];
        const groupsHtml = groups.map((group) => {
            const links = (group.links || []).map((link) => {
                const id = resolveAppId(link.appKey);
                if (!id) {
                    return '';
                }
                const note = link.note
                    ? '<span class="cayan-fp-menu__note">' + escapeHtml(link.note) + '</span>'
                    : '';
                const featuredClass = link.featured ? ' is-featured' : '';
                return ''
                    + '<a class="cayan-fp-btn cayan-fp-btn--menu' + featuredClass + '" href="'
                    + escapeHtml(appUrl(id))
                    + '" target="_blank" rel="noopener">'
                    + '<span class="cayan-fp-menu__label">' + escapeHtml(link.label) + '</span>'
                    + note
                    + '</a>';
            }).join('');

            return ''
                + '<div class="cayan-fp-menu-group" data-menu-group="' + escapeHtml(group.id || '') + '">'
                + '<h3 class="cayan-fp-menu-group__title">' + escapeHtml(group.label || '') + '</h3>'
                + '<div class="cayan-fp-menu-group__links">' + links + '</div>'
                + '</div>';
        }).join('');

        return ''
            + '<section class="cayan-fp-menu" aria-label="' + escapeHtml(ui.storeMenuTitle || '店舗メニュー') + '">'
            + '<h2 class="cayan-fp-menu__title">' + escapeHtml(ui.storeMenuTitle || '店舗メニュー') + '</h2>'
            + '<p class="cayan-fp-note">' + escapeHtml(ui.storeMenuLead || '') + '</p>'
            + '<p class="cayan-fp-note cayan-fp-note--warn">' + escapeHtml(ui.storePermissionNote || '') + '</p>'
            + '<div class="cayan-fp-menu__groups">' + groupsHtml + '</div>'
            + '</section>';
    };

    const summaryTitleForMode = () => {
        const ui = cfg().UI;
        if (mode === cfg().MODE.factory) {
            return ui.factorySummaryTitle || '本日の工場状況';
        }
        return ui.storeSummaryTitle || ui.summaryTitle || '本日の店舗状況';
    };

    const renderSummaryHtml = () => {
        if (mode !== cfg().MODE.store && mode !== cfg().MODE.factory) {
            return '';
        }

        const title = summaryTitleForMode();
        return ''
            + '<section class="cayan-fp-summary" aria-label="' + escapeHtml(title) + '">'
            + '<h2 class="cayan-fp-summary__title">' + escapeHtml(title) + '</h2>'
            + '<div class="cayan-fp-summary__cards" id="cayan-fp-summary-cards"></div>'
            + '</section>';
    };

    const summaryCardHtml = (label, text, unavailable) => {
        const ui = cfg().UI;
        const titleAttr = unavailable
            ? ' title="' + escapeHtml(ui.summaryUnavailableTitle || '取得失敗') + '"'
            : '';
        return ''
            + '<div class="cayan-fp-summary-card' + (unavailable ? ' is-unavailable' : '') + '"'
            + titleAttr + '>'
            + '<span class="cayan-fp-summary-card__label">' + escapeHtml(label) + '</span>'
            + '<span class="cayan-fp-summary-card__value">' + escapeHtml(text) + '</span>'
            + (unavailable
                ? '<span class="cayan-fp-summary-card__hint">'
                    + escapeHtml(ui.summaryUnavailableTitle || '取得失敗')
                    + '</span>'
                : '')
            + '</div>';
    };

    const paintSummary = () => {
        const el = document.getElementById('cayan-fp-summary-cards');
        if (!el || (mode !== cfg().MODE.store && mode !== cfg().MODE.factory)) {
            return;
        }

        const ui = cfg().UI;
        if (loading && !dailySummary) {
            el.innerHTML = summaryCardHtml(summaryTitleForMode(), ui.loading, true);
            return;
        }

        if (mode === cfg().MODE.factory) {
            const s = dailySummary || Engine.buildFactoryDailySummary({});
            el.innerHTML = [
                summaryCardHtml(
                    ui.factorySummaryTodayOrders || '本日の工場受注',
                    Engine.formatSummaryMetric(s.todayOrderCount),
                    s.todayOrderCount.status !== 'ok'
                ),
                summaryCardHtml(
                    ui.summaryDueToday,
                    Engine.formatSummaryMetric(s.dueTodayCount),
                    s.dueTodayCount.status !== 'ok'
                ),
                summaryCardHtml(
                    ui.factorySummaryDeliveryWaiting || ui.deliveryWaiting,
                    Engine.formatSummaryMetric(s.deliveryWaitingCount),
                    s.deliveryWaitingCount.status !== 'ok'
                ),
                summaryCardHtml(
                    ui.summaryOverdue,
                    Engine.formatSummaryMetric(s.overdueCount),
                    s.overdueCount.status !== 'ok'
                ),
            ].join('');
            return;
        }

        const s = dailySummary || Engine.buildStoreDailySummary({});
        el.innerHTML = [
            summaryCardHtml(
                ui.summaryTodayOrders,
                Engine.formatSummaryMetric(s.todayOrderCount),
                s.todayOrderCount.status !== 'ok'
            ),
            summaryCardHtml(
                ui.summaryDueToday,
                Engine.formatSummaryMetric(s.dueTodayCount),
                s.dueTodayCount.status !== 'ok'
            ),
            summaryCardHtml(
                ui.summaryPickupWaiting,
                Engine.formatSummaryMetric(s.pickupWaitingCount),
                s.pickupWaitingCount.status !== 'ok'
            ),
            summaryCardHtml(
                ui.summaryPaymentAmount,
                Engine.formatSummaryMetric(s.paymentAmountToday, { currency: true }),
                s.paymentAmountToday.status !== 'ok'
            ),
            summaryCardHtml(
                ui.summaryOverdue,
                Engine.formatSummaryMetric(s.overdueCount),
                s.overdueCount.status !== 'ok'
            ),
        ].join('');
    };

    const visibleRows = () => {

        if (!stock) {
            return [];
        }

        return Engine.filterRows(stock.rows, {
            mode,
            workId,
            deadlineId,
            query,
        });

    };

    const kintoneApi = (path, method, body) => kintone.api(path, method, body);

    const fetchPage = async (appId, queryText, fields) => {

        const response = await kintoneApi(
            kintone.api.url('/k/v1/records.json', true),
            'GET',
            {
                app: appId,
                query: queryText,
                fields,
            }
        );

        return response.records || [];

    };

    const fetchAllById = async (baseQuery, appId, fields) => {

        const all = [];
        const limit = 500;
        let lastId = 0;
        const condition = String(baseQuery || '').replace(/\s+order by [\s\S]*$/i, '').trim();

        while (true) {

            const idClause = lastId > 0 ? '$id > ' + lastId : '';
            const where = [condition, idClause].filter(Boolean).join(' and ');
            const queryText = (where ? where + ' ' : '') + 'order by $id asc limit ' + limit;
            const records = await fetchPage(appId, queryText, fields);

            all.push(...records);

            if (records.length < limit) {
                break;
            }

            const nextId = Number(records[records.length - 1].$id && records[records.length - 1].$id.value);

            if (!Number.isFinite(nextId) || nextId <= lastId) {
                break;
            }

            lastId = nextId;

        }

        return all;

    };

    const fetchAll = async (queryText, options) => {

        const opts = options || {};
        const appId = opts.appId || cfg().ORDER_APP_ID;
        const fields = opts.fields || Engine.orderFetchFields();
        const all = [];
        let offset = 0;
        const limit = 500;
        const maxOffset = 10000;

        while (true) {

            if (offset >= maxOffset) {
                return fetchAllById(queryText, appId, fields);
            }

            const records = await fetchPage(
                appId,
                queryText + ' limit ' + limit + ' offset ' + offset,
                fields
            );

            all.push(...records);

            if (records.length < limit) {
                break;
            }

            offset += limit;

        }

        return all;

    };

    const fetchTodayPaymentAmount = async (today) => {
        const P = cfg().PAYMENT || {};
        const records = await fetchAll(Engine.buildTodayPaymentQuery(today), {
            appId: cfg().STORE_PAYMENT_APP_ID || cfg().APP.storePayment,
            fields: [P.amountField, P.statusField, P.dateField, P.kindField],
        });
        return Engine.sumPaymentAmount(records);
    };

    const reload = async (cause) => {

        if (!Engine.shouldFetch({
            visibilityState: document.visibilityState,
            cause,
        })) {
            return;
        }

        const serial = requestSerial + 1;

        requestSerial = serial;
        loading = true;
        loadError = '';
        calendarWarning = '';
        paint();

        try {
            const today = Engine.todayYmdJst();
            const records = await fetchAll(Engine.buildLocationQuery(mode));

            if (serial !== requestSerial) {
                return;
            }

            fetchedRecords = records;
            stock = Engine.buildStock(records, { mode, today });
            stock.fetchedAt = new Date();
            rebuildFactoryCalendar(today);

            if (mode === cfg().MODE.store) {
                let todayOrderRecords = null;
                let paymentAmount = null;
                let paymentFetched = false;

                try {
                    todayOrderRecords = await fetchAll(Engine.buildTodayStoreOrderQuery(today));
                } catch (orderError) {
                    console.error('[floor_portal] today orders', orderError && orderError.message, orderError);
                    todayOrderRecords = null;
                }

                try {
                    paymentAmount = await fetchTodayPaymentAmount(today);
                    paymentFetched = true;
                } catch (paymentError) {
                    console.error('[floor_portal] today payments', paymentError && paymentError.message, paymentError);
                    paymentAmount = null;
                    paymentFetched = false;
                }

                if (serial !== requestSerial) {
                    return;
                }

                dailySummary = Engine.buildStoreDailySummary({
                    todayOrderRecords,
                    stock,
                    stockFetched: true,
                    paymentAmount,
                    paymentFetched,
                });
            } else if (mode === cfg().MODE.factory) {
                let todayOrderRecords = null;

                try {
                    todayOrderRecords = await fetchAll(Engine.buildTodayFactoryOrderQuery(today));
                } catch (orderError) {
                    console.error('[floor_portal] factory today orders', orderError && orderError.message, orderError);
                    todayOrderRecords = null;
                }

                if (serial !== requestSerial) {
                    return;
                }

                dailySummary = Engine.buildFactoryDailySummary({
                    todayOrderRecords,
                    stock,
                    stockFetched: true,
                });
            } else {
                dailySummary = null;
            }

            loading = false;
            paint();
        } catch (error) {

            if (serial !== requestSerial) {
                return;
            }

            loading = false;
            loadError = error && error.message ? error.message : String(error);
            factoryCalendar = null;
            calendarWarning = cfg().UI.errorPrefix + ' ' + loadError;
            if (mode === cfg().MODE.store) {
                dailySummary = Engine.buildStoreDailySummary({
                    stockFetched: false,
                    paymentFetched: false,
                });
            } else if (mode === cfg().MODE.factory) {
                dailySummary = Engine.buildFactoryDailySummary({
                    stockFetched: false,
                });
            }
            console.error('[floor_portal]', error && error.code, error && error.message, error);
            paint();

        }

    };

    const lookupManageNo = async (manageNo) => {

        notice = '';
        highlightManageNo = '';

        const exact = (stock?.rows || []).filter((row) => row.manageNo === manageNo);

        if (exact.length > 0) {
            const shown = visibleRows().some((row) => row.manageNo === manageNo);

            highlightManageNo = shown ? manageNo : '';
            notice = shown ? '' : cfg().UI.filteredOut;
            paint();
            scrollToManageNo(manageNo);
            return;
        }

        try {
            const response = await kintoneApi(
                kintone.api.url('/k/v1/records.json', true),
                'GET',
                {
                    app: cfg().ORDER_APP_ID,
                    query: Engine.buildManageNoQuery(manageNo),
                    fields: Engine.orderFetchFields(),
                }
            );

            notice = Engine.describeLookup(response.records || []);
            paint();
        } catch (error) {
            notice = error && error.message ? error.message : String(error);
            paint();
        }

    };

    const scrollToManageNo = (manageNo) => {

        const root = document.getElementById(ROOT_ID);
        const row = root?.querySelector('tr[data-manage-no="' + CSS.escape(manageNo) + '"]');

        if (row) {
            row.scrollIntoView({ block: 'center' });
        }

    };

    const cardButton = (cardId, label, count, active) => (
        '<button type="button" class="cayan-fp-card' + (active ? ' is-active' : '') + '" data-card="' + escapeHtml(cardId) + '">'
        + '<span class="cayan-fp-card__label">' + escapeHtml(label) + '</span>'
        + '<span class="cayan-fp-card__count">' + String(count) + '</span>'
        + '</button>'
    );

    const renderCards = () => {

        const ui = cfg().UI;
        const kpis = stock?.kpis;
        const total = kpis ? kpis.total : 0;
        const work = kpis ? kpis.work : {};
        const other = kpis ? kpis.other : 0;
        const deadline = kpis ? kpis.deadline : { overdue: 0, today: 0, within7: 0, thisMonth: 0 };
        const names = Engine.workCardsForMode(mode);
        let workHtml = cardButton('stock:total', ui.stockTotal, total, workId === '' && deadlineId === '');

        names.forEach((name) => {
            workHtml += cardButton('work:' + name, name, work[name] || 0, workId === name);
        });

        workHtml += cardButton(
            'work:deliveryWaiting',
            ui.deliveryWaiting,
            kpis ? (kpis.deliveryWaiting || 0) : 0,
            workId === 'deliveryWaiting'
        );

        if (cfg().SHOW_OTHER_CARD[mode]) {
            workHtml += cardButton('work:other', ui.other, other, workId === 'other');
        }

        const deadlineHtml = [
            cardButton('deadline:overdue', ui.overdue, deadline.overdue, deadlineId === 'overdue'),
            cardButton('deadline:today', ui.dueToday, deadline.today, deadlineId === 'today'),
            cardButton('deadline:within7', ui.within7, deadline.within7, deadlineId === 'within7'),
            cardButton('deadline:thisMonth', ui.thisMonth, deadline.thisMonth, deadlineId === 'thisMonth'),
        ].join('');

        return { workHtml, deadlineHtml };

    };

    const renderTable = (rows) => {

        const ui = cfg().UI;

        if (!rows.length) {
            return '<p class="cayan-fp-empty">' + escapeHtml(ui.empty) + '</p>';
        }

        const body = rows.map((row) => {

            const classes = ['cayan-fp-row'];

            if (row.urgency) {
                classes.push('is-' + row.urgency);
            }

            if (highlightManageNo && row.manageNo === highlightManageNo) {
                classes.push('is-focus');
            }

            const manageLink = row.recordId
                ? '<a class="cayan-fp-link" href="'
                    + escapeHtml(location.origin + Engine.orderDetailPath(row.recordId))
                    + '" target="_blank" rel="noopener noreferrer">'
                    + escapeHtml(row.manageNo)
                    + '</a>'
                : escapeHtml(row.manageNo);
            const manageCell = manageLink
                + (row.duplicate ? '<span class="cayan-fp-dup">' + escapeHtml(ui.duplicate) + '</span>' : '');

            return '<tr class="' + classes.join(' ') + '" data-manage-no="' + escapeHtml(row.manageNo) + '">'
                + '<td>' + manageCell + '</td>'
                + '<td>' + escapeHtml(row.orderDate) + '</td>'
                + '<td>' + escapeHtml(row.deadline) + '</td>'
                + '<td class="cayan-fp-customer">' + escapeHtml(row.customerName || '—') + '</td>'
                + '<td class="cayan-fp-client">' + escapeHtml(row.clientName || '—') + '</td>'
                + '<td>' + escapeHtml(row.kimonoType) + '</td>'
                + '<td>' + escapeHtml(row.kimonoSpec) + '</td>'
                + '<td>' + escapeHtml(row.processing) + '</td>'
                + '<td>' + escapeHtml(row.processStatus) + '</td>'
                + '<td>' + escapeHtml(row.workStatus) + '</td>'
                + '<td>' + escapeHtml(row.deliveryStatus) + '</td>'
                + '</tr>';

        }).join('');

        return '<div class="cayan-fp-table-wrap"><table class="cayan-fp-table"><thead><tr>'
            + '<th>管理番号</th><th>受注日</th><th>納期</th><th>顧客名（取引先名）</th><th>お客様名</th>'
            + '<th>着物種類</th><th>仕様</th><th>加工内容</th><th>工程</th><th>作業状況</th><th>納品状態</th>'
            + '</tr></thead><tbody>' + body + '</tbody></table></div>';

    };

    const ensureShell = (root) => {

        if (root.dataset.shell === '1') {
            return;
        }

        const ui = cfg().UI;
        const isStore = mode === cfg().MODE.store;
        const title = isStore ? ui.storeTitle : ui.factoryTitle;
        const note = isStore ? ui.storeWaitingNote : ui.factoryOtherNote;
        const modeBadge = isStore
            ? (ui.storeModeBadge || '店舗 A550')
            : (ui.factoryModeBadge || '工場');

        root.classList.remove('cayan-fp-root--store', 'cayan-fp-root--factory');
        root.classList.add(isStore ? 'cayan-fp-root--store' : 'cayan-fp-root--factory');
        root.dataset.mode = mode;

        const hubNavHtml = (typeof CAYANAS_HubNav !== 'undefined' && CAYANAS_HubNav.renderHtml)
            ? CAYANAS_HubNav.renderHtml({
                activeAppId: Number(kintone.app.getId()),
            })
            : (isStore ? '' :
                '<nav class="cayan-fp-links" aria-label="工場メニュー">'
                + '<a class="cayan-fp-btn" href="' + escapeHtml(appUrl(90)) + '">工場トップ</a>'
                + '<a class="cayan-fp-btn" href="' + escapeHtml(appUrl(86) + '#factory-status') + '" data-factory-view="status">工場作業状況</a>'
                + '<a class="cayan-fp-btn" href="' + escapeHtml(appUrl(86) + '#factory-calendar') + '" data-factory-view="calendar">工場納期カレンダー</a>'
                + '</nav>');

        root.dataset.shell = '1';
        root.innerHTML = ''
            + hubNavHtml
            + '<header class="cayan-fp-header">'
            + '<div class="cayan-fp-header__main">'
            + '<div class="cayan-fp-title-row">'
            + '<span class="cayan-fp-mode-badge" aria-label="画面区分">' + escapeHtml(modeBadge) + '</span>'
            + '<h1 class="cayan-fp-title">' + escapeHtml(title) + '</h1>'
            + '</div>'
            + '</div>'
            + '<div class="cayan-fp-header__side">'
            + '<span class="cayan-fp-updated" id="cayan-fp-updated"></span>'
            + '<button type="button" class="cayan-fp-btn" id="cayan-fp-refresh">' + escapeHtml(ui.refresh) + '</button>'
            + '</div></header>'
            + renderMenuHtml()
            + renderSummaryHtml()
            + (isStore ? '' : '<div id="factory-status" class="cayan-fp-factory-status">')
            + '<section class="cayan-fp-section"><h2>現在状況</h2><div class="cayan-fp-cards" id="cayan-fp-work-cards"></div>'
            + '<p class="cayan-fp-note">' + escapeHtml(note) + '</p></section>'
            + '<section class="cayan-fp-section"><h2>納期</h2><div class="cayan-fp-cards" id="cayan-fp-deadline-cards"></div>'
            + '<p class="cayan-fp-note">納期のカードは重なります。空欄の納期は入りません。</p></section>'
            + '<div class="cayan-fp-tools">'
            + '<input id="cayan-fp-search" class="cayan-fp-search" type="search" placeholder="' + escapeHtml(ui.searchPlaceholder) + '" autocomplete="off" inputmode="search">'
            + '<button type="button" class="cayan-fp-btn" id="cayan-fp-clear">' + escapeHtml(ui.clearFilters) + '</button>'
            + '<span class="cayan-fp-status" id="cayan-fp-status"></span>'
            + '</div>'
            + '<p class="cayan-fp-notice" id="cayan-fp-notice" hidden></p>'
            + '<div id="cayan-fp-list"></div>'
            + (isStore ? '' : '</div>')
            + renderFactoryCalendarHtml();

    };

    const rebuildFactoryCalendar = (today) => {

        if (mode !== cfg().MODE.factory) {
            factoryCalendar = null;
            calendarWarning = '';
            return;
        }

        const jstToday = today || Engine.todayYmdJst();
        const parts = String(jstToday).split('-').map(Number);

        if (!calendarYear || !calendarMonth) {
            calendarYear = parts[0];
            calendarMonth = parts[1];
        }

        factoryCalendar = Engine.buildFactoryCalendar(fetchedRecords, {
            year: calendarYear,
            month: calendarMonth,
            today: jstToday,
        });

        if (!calendarSelectedYmd || calendarSelectedYmd < factoryCalendar.start || calendarSelectedYmd > factoryCalendar.end) {
            calendarSelectedYmd = (jstToday >= factoryCalendar.start && jstToday <= factoryCalendar.end)
                ? jstToday
                : '';
        }

        if (!factoryCalendar.totalsMatch) {
            calendarWarning = cfg().UI.factoryCalendarMismatch;
        } else if (!loadError) {
            calendarWarning = '';
        }

    };

    const toneClass = (tone) => ' is-tone-' + String(tone || 'other');

    const calendarRowHtml = (row) => {

        const manageLink = row.recordId
            ? '<a class="cayan-fp-link" href="'
                + escapeHtml(location.origin + Engine.orderDetailPath(row.recordId))
                + '" target="_blank" rel="noopener noreferrer">'
                + escapeHtml(row.manageNo)
                + '</a>'
            : escapeHtml(row.manageNo);

        return '<tr class="cayan-fp-cal-row' + toneClass(row.tone) + '" data-manage-no="' + escapeHtml(row.manageNo) + '">'
            + '<td>' + manageLink + '</td>'
            + '<td class="cayan-fp-customer">' + escapeHtml(row.customerName || '—') + '</td>'
            + '<td class="cayan-fp-client">' + escapeHtml(row.clientName || '—') + '</td>'
            + '<td>' + escapeHtml(row.productName || row.kimonoType || '') + '</td>'
            + '<td>' + escapeHtml(row.deadline) + '</td>'
            + '<td>' + escapeHtml(row.processStatus) + '</td>'
            + '<td>' + escapeHtml(row.workStatus) + '</td>'
            + '<td class="cayan-fp-location">' + escapeHtml(row.locationStatus || '未設定') + '</td>'
            + '</tr>';

    };

    const calendarTableHtml = (rows, emptyText) => {

        if (!rows.length) {
            return '<p class="cayan-fp-empty">' + escapeHtml(emptyText) + '</p>';
        }

        return '<div class="cayan-fp-table-wrap"><table class="cayan-fp-table cayan-fp-cal-table"><thead><tr>'
            + '<th>管理番号</th><th>顧客名（取引先名）</th><th>お客様名</th><th>品名</th><th>納期</th><th>工程</th><th>作業</th><th>現在の保管場所</th>'
            + '</tr></thead><tbody>' + rows.map(calendarRowHtml).join('') + '</tbody></table></div>';

    };

    const renderFactoryCalendarHtml = () => {

        if (mode !== cfg().MODE.factory) {
            return '';
        }

        const ui = cfg().UI;
        const tones = (cfg().CALENDAR && cfg().CALENDAR.tones) || {};
        const legend = ['waiting', 'progress', 'finishing', 'done', 'other'].map((key) => {
            const tone = tones[key] || { label: key };
            return '<span class="cayan-fp-cal-legend__item' + toneClass(key) + '">' + escapeHtml(tone.label) + '</span>';
        }).join('');

        return ''
            + '<section class="cayan-fp-section cayan-fp-calendar" id="factory-calendar" aria-label="' + escapeHtml(ui.factoryCalendarTitle || '工場納期カレンダー') + '">'
            + '<h2>' + escapeHtml(ui.factoryCalendarTitle || '工場納期カレンダー') + '</h2>'
            + '<p class="cayan-fp-note">' + escapeHtml(ui.factoryCalendarLead || '') + '</p>'
            + '<div class="cayan-fp-cal-nav">'
            + '<button type="button" class="cayan-fp-btn" id="cayan-fp-cal-prev">' + escapeHtml(ui.factoryCalendarPrev || '前月') + '</button>'
            + '<h3 class="cayan-fp-cal-month" id="cayan-fp-cal-month"></h3>'
            + '<button type="button" class="cayan-fp-btn" id="cayan-fp-cal-next">' + escapeHtml(ui.factoryCalendarNext || '翌月') + '</button>'
            + '<button type="button" class="cayan-fp-btn" id="cayan-fp-cal-today">' + escapeHtml(ui.factoryCalendarToday || '今日') + '</button>'
            + '</div>'
            + '<div class="cayan-fp-cal-legend">' + legend + '</div>'
            + '<p class="cayan-fp-cal-totals" id="cayan-fp-cal-totals"></p>'
            + '<p class="cayan-fp-notice" id="cayan-fp-cal-warning" hidden></p>'
            + '<div id="cayan-fp-cal-grid"></div>'
            + '<div id="cayan-fp-cal-day"></div>'
            + '<h3>' + escapeHtml(ui.factoryCalendarOutside || '表示月以外の工場保管') + '</h3>'
            + '<div id="cayan-fp-cal-outside"></div>'
            + '<h3>' + escapeHtml(ui.factoryCalendarNoDeadline || '納期未設定の工場保管') + '</h3>'
            + '<div id="cayan-fp-cal-nodeadline"></div>'
            + '</section>';

    };

    const paintFactoryCalendar = () => {

        if (mode !== cfg().MODE.factory) {
            return;
        }

        const ui = cfg().UI;
        const monthEl = document.getElementById('cayan-fp-cal-month');
        const totalsEl = document.getElementById('cayan-fp-cal-totals');
        const warningEl = document.getElementById('cayan-fp-cal-warning');
        const gridEl = document.getElementById('cayan-fp-cal-grid');
        const dayEl = document.getElementById('cayan-fp-cal-day');
        const outsideEl = document.getElementById('cayan-fp-cal-outside');
        const noneEl = document.getElementById('cayan-fp-cal-nodeadline');
        const model = factoryCalendar;

        if (monthEl) {
            monthEl.textContent = model ? model.label : '';
        }

        if (totalsEl) {
            if (!model) {
                totalsEl.textContent = loadError
                    ? (ui.errorPrefix + ' ' + loadError)
                    : ui.loading;
            } else {
                totalsEl.textContent = (ui.factoryCalendarStorage || '工場保管') + ' ' + model.storageCount
                    + ' = ' + (ui.factoryCalendarInMonth || '表示月') + ' ' + model.inMonthCount
                    + ' + ' + (ui.factoryCalendarOutsideCount || '表示月外') + ' ' + model.outsideCount
                    + ' + ' + (ui.factoryCalendarNoDeadlineCount || '納期未設定') + ' ' + model.noDeadlineCount;
            }
        }

        const warningText = calendarWarning || (!model && loadError ? (ui.errorPrefix + ' ' + loadError) : '');

        if (warningEl) {
            warningEl.hidden = !warningText;
            warningEl.textContent = warningText;
        }

        if (!gridEl || !dayEl || !outsideEl || !noneEl) {
            return;
        }

        if (!model) {
            gridEl.innerHTML = '';
            dayEl.innerHTML = '';
            outsideEl.innerHTML = '';
            noneEl.innerHTML = calendarTableHtml([], ui.factoryCalendarEmptyList || ui.empty);
            return;
        }

        const weeks = Engine.buildCalendarWeeks(model.year, model.month);
        const dow = ['月', '火', '水', '木', '金', '土', '日'].map((label, index) => {
            const weekend = index === 6 ? ' is-sun' : (index === 5 ? ' is-sat' : '');
            return '<div class="cayan-fp-cal-dow' + weekend + '">' + label + '</div>';
        }).join('');
        const body = weeks.map((week) => (
            '<div class="cayan-fp-cal-week">' + week.map((cell) => {
                if (!cell) {
                    return '<div class="cayan-fp-cal-cell is-blank"></div>';
                }
                const rows = model.days[cell.ymd] || [];
                const todayClass = cell.ymd === model.today ? ' is-today' : '';
                const selectedClass = cell.ymd === calendarSelectedYmd ? ' is-selected' : '';
                const weekend = cell.isSunday ? ' is-sun' : (cell.isSaturday ? ' is-sat' : '');
                const toneBits = ['waiting', 'progress', 'finishing', 'done', 'other'].map((tone) => {
                    const count = rows.filter((row) => row.tone === tone).length;
                    if (!count) {
                        return '';
                    }
                    return '<span class="cayan-fp-cal-tone' + toneClass(tone) + '">' + count + '</span>';
                }).join('');
                return '<button type="button" class="cayan-fp-cal-cell' + weekend + todayClass + selectedClass + '"'
                    + ' data-cal-ymd="' + escapeHtml(cell.ymd) + '">'
                    + '<span class="cayan-fp-cal-daynum">' + escapeHtml(cell.day) + '</span>'
                    + '<span class="cayan-fp-cal-count">' + String(rows.length) + '</span>'
                    + '<span class="cayan-fp-cal-tones">' + toneBits + '</span>'
                    + '</button>';
            }).join('') + '</div>'
        )).join('');

        gridEl.innerHTML = '<div class="cayan-fp-cal-grid">' + dow + '</div>' + body;

        const selectedRows = calendarSelectedYmd ? (model.days[calendarSelectedYmd] || []) : [];
        dayEl.innerHTML = '<h3>' + escapeHtml(calendarSelectedYmd || '') + '</h3>'
            + calendarTableHtml(selectedRows, ui.factoryCalendarEmptyDay || ui.empty);
        outsideEl.innerHTML = calendarTableHtml(model.outsideMonth, ui.factoryCalendarEmptyList || ui.empty);
        noneEl.innerHTML = calendarTableHtml(model.noDeadline, ui.factoryCalendarEmptyList || ui.empty)
            + '<p class="cayan-fp-note">納期未設定 ' + String(model.noDeadlineCount) + ' 件</p>';

    };

    const factoryView = () => (
        location.hash === '#' + ((cfg().CALENDAR && cfg().CALENDAR.hash) || 'factory-calendar')
            ? 'calendar'
            : 'status'
    );

    const labelTables = (root) => {
        root.querySelectorAll('table.cayan-fp-table').forEach((table) => {
            const headers = Array.from(table.querySelectorAll('thead th'), (th) => th.textContent.trim());
            table.querySelectorAll('tbody tr').forEach((tr) => {
                Array.from(tr.cells).forEach((td, index) => {
                    td.setAttribute('data-label', headers[index] || '');
                });
            });
        });
    };

    const applyFactoryView = () => {
        if (mode !== cfg().MODE.factory) {
            return;
        }
        const root = document.getElementById(ROOT_ID);
        const calendar = document.getElementById('factory-calendar');
        const status = document.getElementById('factory-status');
        if (!root || !calendar || !status) {
            return;
        }
        const view = factoryView();
        if (root.dataset.currentFactoryScreen !== view) {
            if (view === 'calendar') {
                const summary = root.querySelector('.cayan-fp-summary');
                root.insertBefore(calendar, summary || status);
            } else {
                status.insertAdjacentElement('afterend', calendar);
            }
            root.dataset.currentFactoryScreen = view;
        }
        calendar.hidden = view !== 'calendar';
        status.hidden = view !== 'status';
        const summary = root.querySelector('.cayan-fp-summary');
        if (summary) {
            summary.hidden = view !== 'status';
        }
        const title = root.querySelector('.cayan-fp-title');
        if (title) {
            title.textContent = view === 'calendar' ? '工場納期カレンダー' : '工場作業状況';
        }
        root.querySelectorAll('[data-factory-view]').forEach((link) => {
            const active = link.getAttribute('data-factory-view') === view;
            link.classList.toggle('is-active', active);
            if (active) {
                link.setAttribute('aria-current', 'page');
            } else {
                link.removeAttribute('aria-current');
            }
        });
    };

    let factoryNavigationBound = false;
    let factoryScrollPending = true;

    const scrollFactoryView = () => {
        const root = document.getElementById(ROOT_ID);
        if (root && mode === cfg().MODE.factory) {
            window.scrollTo(0, 0);
        }
    };

    const onFactoryHashChange = () => {
        if (mode !== cfg().MODE.factory || !document.getElementById(ROOT_ID)) {
            return;
        }
        applyFactoryView();
        factoryScrollPending = true;
        scrollFactoryView();
        if (!loading) {
            factoryScrollPending = false;
        }
    };

    const bindFactoryNavigation = (root) => {
        if (!factoryNavigationBound) {
            window.addEventListener('hashchange', onFactoryHashChange);
            window.addEventListener('popstate', onFactoryHashChange);
            factoryNavigationBound = true;
        }
        root.addEventListener('click', (event) => {
            const link = event.target.closest('a[data-factory-view]');
            if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
                return;
            }
            event.preventDefault();
            const target = new URL(link.href, location.href);
            if (location.hash !== target.hash) {
                history.pushState(history.state, '', target.pathname + target.search + target.hash);
            }
            onFactoryHashChange();
        });
    };

    const paint = () => {

        const root = document.getElementById(ROOT_ID);

        if (!root) {
            return;
        }

        ensureShell(root);

        const ui = cfg().UI;
        const cards = renderCards();
        const rows = visibleRows();
        const updated = document.getElementById('cayan-fp-updated');
        const workCards = document.getElementById('cayan-fp-work-cards');
        const deadlineCards = document.getElementById('cayan-fp-deadline-cards');
        const status = document.getElementById('cayan-fp-status');
        const noticeEl = document.getElementById('cayan-fp-notice');
        const list = document.getElementById('cayan-fp-list');
        const statusLine = loading
            ? ui.loading
            : (loadError ? ui.errorPrefix + ' ' + loadError : '表示 ' + rows.length + ' 行');

        if (updated) {
            updated.textContent = stock?.fetchedAt ? '最終更新 ' + formatHm(stock.fetchedAt) : '';
        }

        if (workCards) {
            workCards.innerHTML = cards.workHtml;
        }

        if (deadlineCards) {
            deadlineCards.innerHTML = cards.deadlineHtml;
        }

        if (status) {
            status.textContent = statusLine;
        }

        if (noticeEl) {
            noticeEl.hidden = !notice;
            noticeEl.textContent = notice;
        }

        if (list) {
            list.innerHTML = renderTable(rows);
        }

        paintSummary();
        paintFactoryCalendar();
        labelTables(root);
        applyFactoryView();

        if (mode === cfg().MODE.factory && factoryScrollPending && !loading) {
            factoryScrollPending = false;
            scrollFactoryView();
        }

    };

    const onCard = (card) => {

        notice = '';
        highlightManageNo = '';

        if (card === 'stock:total') {
            workId = '';
            deadlineId = '';
            paint();
            return;
        }

        if (card.indexOf('work:') === 0) {
            const next = card.slice(5);

            workId = workId === next ? '' : next;
            paint();
            return;
        }

        if (card.indexOf('deadline:') === 0) {
            const next = card.slice(9);

            deadlineId = deadlineId === next ? '' : next;
            paint();
        }

    };

    const bind = () => {

        const root = document.getElementById(ROOT_ID);

        if (!root || root.dataset.bound === '1') {
            return;
        }

        root.dataset.bound = '1';
        bindFactoryNavigation(root);

        root.addEventListener('click', (event) => {

            const card = event.target.closest('[data-card]');

            if (card) {
                onCard(card.getAttribute('data-card'));
                return;
            }

            if (event.target.id === 'cayan-fp-refresh') {
                reload('manual');
                return;
            }

            if (event.target.id === 'cayan-fp-cal-prev' || event.target.closest('#cayan-fp-cal-prev')) {
                const next = Engine.shiftMonth(calendarYear, calendarMonth, -1);
                calendarYear = next.year;
                calendarMonth = next.month;
                calendarSelectedYmd = '';
                rebuildFactoryCalendar();
                paint();
                return;
            }

            if (event.target.id === 'cayan-fp-cal-next' || event.target.closest('#cayan-fp-cal-next')) {
                const next = Engine.shiftMonth(calendarYear, calendarMonth, 1);
                calendarYear = next.year;
                calendarMonth = next.month;
                calendarSelectedYmd = '';
                rebuildFactoryCalendar();
                paint();
                return;
            }

            if (event.target.id === 'cayan-fp-cal-today' || event.target.closest('#cayan-fp-cal-today')) {
                const today = Engine.todayYmdJst();
                const parts = today.split('-').map(Number);
                calendarYear = parts[0];
                calendarMonth = parts[1];
                calendarSelectedYmd = today;
                rebuildFactoryCalendar(today);
                paint();
                return;
            }

            const dayButton = event.target.closest('[data-cal-ymd]');

            if (dayButton) {
                calendarSelectedYmd = dayButton.getAttribute('data-cal-ymd') || '';
                paint();
                return;
            }

            if (event.target.id === 'cayan-fp-clear') {
                workId = '';
                deadlineId = '';
                notice = '';
                highlightManageNo = '';
                paint();
            }

        });

        root.addEventListener('input', (event) => {

            if (event.target.id !== 'cayan-fp-search') {
                return;
            }

            query = event.target.value;
            highlightManageNo = '';
            paint();

        });

        root.addEventListener('keydown', (event) => {

            if (event.target.id !== 'cayan-fp-search') {
                return;
            }

            if (event.key !== 'Enter') {
                return;
            }

            event.preventDefault();
            const manageNo = query.trim();

            if (!manageNo) {
                return;
            }

            const inStock = (stock?.rows || []).some((row) => row.manageNo === manageNo);

            if (inStock || visibleRows().length === 0) {
                lookupManageNo(manageNo);
            }

        });

    };

    const onVisibility = () => {

        if (document.visibilityState === 'visible' && mode) {
            reload('visible');
        }

    };

    const startTimer = () => {

        if (timerId) {
            window.clearInterval(timerId);
        }

        timerId = window.setInterval(() => {
            reload('interval');
        }, cfg().REFRESH_INTERVAL_MS);

        if (!document.body.dataset.floorPortalVisibility) {
            document.addEventListener('visibilitychange', onVisibility);
            document.body.dataset.floorPortalVisibility = '1';
        }

    };

    const stopTimer = () => {

        if (timerId) {
            window.clearInterval(timerId);
            timerId = 0;
        }

    };

    const mount = () => {

        document.body.classList.add(BODY_CLASS);

        let root = document.getElementById(ROOT_ID);

        if (!root) {
            const header = kintone.app.getHeaderSpaceElement();
            const mountPoint = header || document.querySelector('.contents-gaia') || document.body;

            root = document.createElement('div');
            root.id = ROOT_ID;
            root.className = 'cayan-fp-root';
            mountPoint.insertBefore(root, mountPoint.firstChild);
            shellReady = false;
        }

        bind();

        if (!shellReady) {
            shellReady = true;
            factoryScrollPending = true;
            paint();
        }

        startTimer();
        reload('initial');

    };

    window.CAYANAS_mountFloorPortal = () => {
        mode = Engine.resolveMode(kintone.app.getId());
        if (!mode) {
            return;
        }
        mount();
    };

    kintone.events.on('app.record.index.show', (event) => {

        mode = Engine.resolveMode(kintone.app.getId());

        if (!mode) {
            return event;
        }

        mount();

        return event;

    });

    kintone.events.on('app.record.index.hide', (event) => {

        stopTimer();
        document.body.classList.remove(BODY_CLASS);
        mode = '';
        requestSerial += 1;

        const root = document.getElementById(ROOT_ID);

        if (root) {
            root.remove();
        }

        shellReady = false;
        factoryScrollPending = true;
        fetchedRecords = [];
        factoryCalendar = null;
        calendarYear = 0;
        calendarMonth = 0;
        calendarSelectedYmd = '';
        calendarWarning = '';

        return event;

    });

}());
