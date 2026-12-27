(function () {
    'use strict';

    /**
     * 工場・店舗 作業状況ポータル
     * FLOOR_PORTAL_VERSION: 1.9.0
     * 1.9.0: 工場モードに工場専用の月間カレンダーを追加。保管一覧は従来どおり。
     * 1.8.1: 店舗メニュー「顧客カルテ」(App96) を受付の先頭 featured に
     *
     * 工場用アプリと店舗用アプリを作ったあと、
     * APP.factoryPortal と APP.storePortal に App ID を入れてください。
     * 0 のままでは画面は出ません。
     *
     * 切替: App86=工場 / App87=店舗（アプリ ID で resolveMode。同一画面トグルではない）。
     * 店舗ポータル（App87）は A550 業務メニュー＋日次サマリ。
     * 工場ポータル（App86）も日次サマリ／現在状況／納期を同型で表示。
     * App85（旧店舗しみ抜き）は削除済のためメニューに含めない。
     * 作業ステータスは App84（work_status のみ）、場所移動は App34、完了は App30。
     * メニュー表示は権限を付与しない（ACL は各アプリ側）。
     * 文字サイズは工場／店舗で共通（工場相当）。
     *
     * v1.8.0: 共通ハブナビ（TOP/店舗/工場）。店舗メニューから App97 通常業務リンクを外す。
     * 本番 v1.6.1 ベース。リポジトリ v1.7.0 の入金状況リンク変更は未承認のため混入しない。
     */

    const FLOOR_PORTAL_VERSION = '1.9.0';

    const WS = typeof window !== 'undefined' && window.CAYANAS_WORK_STATUS
        ? window.CAYANAS_WORK_STATUS
        : null;

    const WORK = WS
        ? {
            pending: WS.LABELS.notArrived,
            inquireEstimate: WS.LABELS.inquireEstimate,
            maruWait: WS.LABELS.maruWait,
            maruInProgress: WS.LABELS.maruInProgress,
            shimiInProgress: WS.LABELS.shimiInProgress,
            repairInProgress: WS.LABELS.repairInProgress,
            reworkInProgress: WS.LABELS.reworkInProgress,
            finishInProgress: WS.LABELS.finishInProgress,
            finishDone: WS.LABELS.finishDone,
            /** @deprecated dual-read 用。カード正本は shimiInProgress */
            shimiWait: WS.LABELS.shimiInProgress,
        }
        : {
            pending: '未着',
            inquireEstimate: '問合せ・見積り',
            maruWait: '丸洗い待ち',
            maruInProgress: '丸洗い中・乾燥',
            shimiInProgress: 'しみ抜き中',
            repairInProgress: '修理中',
            reworkInProgress: '再直し中',
            finishInProgress: '仕上げ中',
            finishDone: '仕上げ完了',
            shimiWait: 'しみ抜き中',
        };

    const FACTORY_WORK_CARDS = [
        WORK.pending,
        WORK.inquireEstimate,
        WORK.maruWait,
        WORK.maruInProgress,
        WORK.shimiInProgress,
        WORK.repairInProgress,
        WORK.reworkInProgress,
        WORK.finishInProgress,
    ];

    const STORE_WORK_CARDS = [
        WORK.pending,
        WORK.inquireEstimate,
        WORK.shimiInProgress,
        WORK.repairInProgress,
        WORK.reworkInProgress,
        WORK.finishInProgress,
    ];

    const normalizeWorkStatus = (value) => {

        if (WS) {
            return WS.normalize(value);
        }

        const raw = String(value ?? '').trim();
        const aliases = {
            '未着手': '未着',
            '振り分け待ち': '未着',
            'しみ抜き待ち': 'しみ抜き中',
            '仕上げ待ち': '仕上げ中',
            '丸洗い中': '丸洗い中・乾燥',
        };

        return aliases[raw] || raw;

    };

    const CAYANAS_FLOOR_PORTAL = {
        VERSION: FLOOR_PORTAL_VERSION,
        ORDER_APP_ID: 16,
        STORE_PAYMENT_APP_ID: 97,
        REFRESH_INTERVAL_MS: 120000,
        STORE_CUSTOMER_CODE: 'A550',
        APP: {
            factoryPortal: 86,
            storePortal: 87,
            locationInbound: 34,
            internalWork: 84,
            completeRegister: 30,
            /** A550 店舗メニュー用（App85 は載せない） */
            personalCustomer: 96,
            order: 16,
            orderSearch: 88,
            deliverySlip: 19,
            storeDeadline: 92,
            storePayment: 97,
        },
        MODE: {
            factory: 'factory',
            store: 'store',
        },
        LOCATION: {
            factory: '工場',
            store: '店舗',
        },
        DELIVERY: {
            waiting: '納品待ち',
            pickupWaiting: '引き取り待ち',
            delivered: '納品済',
        },
        /** 店舗サマリ「引き取り待ち」に含める納品状態（App92 在庫互換） */
        PICKUP_WAITING_DELIVERY_STATUSES: ['引き取り待ち', '納品待ち'],
        AGGREGATION: {
            fieldCode: 'aggregation_status',
            cancelled: '取消',
        },
        PAYMENT: {
            statusField: 'payment_status',
            amountField: 'payment_amount',
            dateField: 'payment_date',
            kindField: 'record_kind',
            activeStatus: '有効',
            paymentKind: '入金',
        },
        /**
         * 店舗ポータル作業メニュー（A550 中心・PC/iPad・業務順）。
         * featured: よく使う操作（受注登録／受注検索／引き取り）。
         * App97 店舗入金は通常業務リンクに出さない（アプリ・データは削除しない）。
         * App85 は意図的に除外。リンク先アプリの処理ロジックは変更しない。
         * 表示名は App91 / App90 と揃える（正式名称ベース）。
         */
        STORE_MENU_GROUPS: [
            {
                id: 'reception',
                label: '受付・顧客',
                links: [
                    { appKey: 'personalCustomer', label: '顧客カルテ', featured: true, note: '履歴・寸法' },
                    { appKey: 'order', label: '受注明細管理', featured: true },
                    { appKey: 'orderSearch', label: '受注検索', featured: true },
                ],
            },
            {
                id: 'work',
                label: '作業・移動',
                links: [
                    { appKey: 'locationInbound', label: '社内入庫登録', note: 'App34' },
                    { appKey: 'internalWork', label: '社内作業登録', note: '作業＋場所可' },
                    { appKey: 'completeRegister', label: '仕上げ完了登録', note: 'App30' },
                ],
            },
            {
                id: 'delivery_accounting',
                label: '納品・会計',
                links: [
                    { appKey: 'deliverySlip', label: '納品書作成' },
                    { appKey: 'storeDeadline', label: '店舗納期カレンダー', note: '引き取り', featured: true },
                ],
            },
        ],
        WORK,
        /** 正規化後もカード外に残る旧値（修理・直し中など） */
        LEGACY_WORK: ['修理・直し中'],
        FACTORY_WORK_CARDS,
        STORE_WORK_CARDS,
        normalizeWorkStatus,
        SHOW_OTHER_CARD: {
            factory: true,
            store: false,
        },
        FIELDS: {
            id: '$id',
            manageNo: 'manage_no',
            orderDate: 'order_date',
            deadline: 'deadline',
            customerCode: 'customer_code',
            customerName: 'customer_name',
            clientName: 'client_name',
            kimonoType: 'kimono_type',
            kimonoSpec: 'kimono_spec',
            processStatus: 'process_status',
            locationStatus: 'location_status',
            workStatus: 'work_status',
            deliveryStatus: 'delivery_status',
            aggregationStatus: 'aggregation_status',
            detailTable: 'detail_table',
            itemName: 'item_name',
        },
        /**
         * 工場カレンダーの表示色。値は App16 の選択肢。状態は書き換えない。
         * 優先: 完了系 → 仕上げ・検品 → 作業中 → 待ち → その他・未設定。
         * 作業と工程が食い違うときは、より進んだ側を採用する。
         */
        CALENDAR: {
            hash: 'factory-calendar',
            tones: {
                waiting: { key: 'waiting', label: '待ち', rank: 1 },
                progress: { key: 'progress', label: '作業中', rank: 2 },
                finishing: { key: 'finishing', label: '仕上げ・検品', rank: 3 },
                done: { key: 'done', label: '完了', rank: 4 },
                other: { key: 'other', label: 'その他・未設定', rank: 0 },
            },
            workTone: {
                '未着': 'waiting',
                '問合せ・見積り': 'waiting',
                '丸洗い待ち': 'waiting',
                '丸洗い中・乾燥': 'progress',
                'しみ抜き中': 'progress',
                '修理中': 'progress',
                '再直し中': 'progress',
                '仕上げ中': 'finishing',
                '仕上げ完了': 'done',
            },
            processTone: {
                '受注': 'waiting',
                '問合中': 'waiting',
                '外注中': 'progress',
                '海外外注中': 'progress',
                '和裁士作業中': 'progress',
                '工場作業中': 'progress',
                '店舗作業中': 'progress',
                '外注戻り': 'other',
                '海外戻り': 'other',
                '和裁士戻り': 'other',
                '検品仕上中': 'finishing',
                '完了': 'done',
            },
        },
        UI: {
            factoryTitle: '工場作業状況ポータル',
            storeTitle: '店舗ポータル',
            hubAyanasMenu: 'TOP',
            hubFactoryMenu: '工場',
            hubStoreMenu: '店舗',
            hubPortalTop: 'ポータルTOP',
            refresh: '更新',
            clearFilters: '絞り込み解除',
            searchPlaceholder: '管理番号・顧客名・お客様名',
            stockTotal: '在庫総数',
            other: 'その他',
            deliveryWaiting: '納品待ち',
            duplicate: '重複',
            overdue: '納期超過',
            dueToday: '今日納期',
            within7: '7日以内',
            thisMonth: '今月納期',
            shortcutInbound: '社内入庫登録',
            shortcutWork: '社内作業登録',
            shortcutComplete: '仕上げ完了登録',
            storeMenuTitle: '店舗メニュー（A550）',
            storeMenuLead: 'A550 専用・業務順。先頭の顧客カルテ（App96）で氏名・かな・電話から履歴・寸法を確認。社内入庫登録＝App34、社内作業登録＝作業（＋任意で保管場所）、仕上げ完了登録＝App30。店舗納期カレンダー＝App92（引き取り）。メニューはショートカットであり権限付与ではありません。',
            storePermissionNote: 'App92 など権限制限のあるアプリは、権限のないユーザーには操作できません（表示だけでは権限は付きません）。App97 への通常業務リンクは出していません。',
            factoryCalendarTitle: '工場作業カレンダー',
            factoryCalendarLead: '工場にある商品だけを、納期の月で表示します。取消は含みません。納品済でも工場にあれば含みます。工程・作業・納品状態では除外しません。日付は Asia/Tokyo です。',
            factoryCalendarPrev: '前月',
            factoryCalendarNext: '翌月',
            factoryCalendarToday: '今日',
            factoryCalendarOutside: '表示月以外の工場保管',
            factoryCalendarNoDeadline: '納期未設定の工場保管',
            factoryCalendarStorage: '工場保管',
            factoryCalendarInMonth: '表示月',
            factoryCalendarOutsideCount: '表示月外',
            factoryCalendarNoDeadlineCount: '納期未設定',
            factoryCalendarMismatch: '件数が一致しません。工場保管、表示月、表示月外、納期未設定を確認してください。',
            factoryCalendarEmptyDay: 'この日の工場商品はありません。',
            factoryCalendarEmptyList: '該当する商品はありません。',
            factoryModeBadge: '工場',
            storeModeBadge: '店舗 A550',
            factoryOtherNote: '工場現物のみ。上の作業カード以外、旧値、空欄は「その他」です。納品待ちカードは納品状態です。作業カードと重なるため、合計は在庫総数になりません。',
            storeWaitingNote: 'A550・店舗現物のみ（法人データは含めません）。納品待ちカードは納品状態です。作業カードと重なるため、合計は在庫総数になりません。',
            storeSummaryTitle: '本日の店舗状況（A550）',
            factorySummaryTitle: '本日の工場状況',
            summaryTitle: '本日の店舗状況（A550）',
            summaryTodayOrders: '本日のA550受注件数',
            factorySummaryTodayOrders: '本日の工場受注',
            summaryDueToday: '本日納期件数',
            summaryPickupWaiting: '引き取り待ち件数',
            factorySummaryDeliveryWaiting: '納品待ち',
            summaryPaymentAmount: '本日の店舗入金額',
            summaryOverdue: '納期超過件数',
            summaryUnavailable: '—',
            summaryUnavailableTitle: '取得失敗',
            summaryYenSuffix: '円',
            summaryCountSuffix: '件',
            loading: '読み込み中…',
            errorPrefix: '取得に失敗しました。',
            empty: '該当する商品はありません。',
            filteredOut: 'この管理番号は絞り込み中のため表示されていません。',
            notFound: '管理番号が見つかりません。',
            outsidePrefix: '一覧にはありません。',
        },
    };

    window.CAYANAS_FLOOR_PORTAL = CAYANAS_FLOOR_PORTAL;
    window.CAYANAS_FLOOR_PORTAL_VERSION = FLOOR_PORTAL_VERSION;

}());
