(function () {
    'use strict';

    /**
     * 店舗納期カレンダー App92 — 定数。
     * 納期表示 + バーコード引き取り。正本は App16。A550 のみ。
     */

    const STORE_DEADLINE_VERSION = '1.4.0';

    const CAYANAS_STORE_DEADLINE = {
        VERSION: STORE_DEADLINE_VERSION,
        STORE_DEADLINE_APP_ID: 92,
        ORDER_APP_ID: 16,
        PRODUCT_APP_ID: 13,
        STORE_PAYMENT_APP_ID: 97,
        PAGE_LIMIT: 500,
        MAX_OFFSET: 10000,
        PRODUCT_BATCH: 100,
        STORE_CUSTOMER_CODE: 'A550',
        /**
         * バーコード引き取りのログイン制限。
         * null / undefined = 全ログインユーザー許可（一般公開）。
         * 配列 = そのコードのみ。空配列 = 全員拒否。
         */
        PICKUP_ALLOWED_LOGIN_CODES: null,
        AGGREGATION_CANCELLED: '取消',
        DELIVERY_DONE: '納品済',
        DELIVERY_WAITING: '納品待ち',
        DELIVERY_PICKUP_WAITING: '引き取り待ち',
        PROCESS_DONE: '完了',
        LOCATION_STORE: '店舗',
        PROCESSING_SEPARATOR: ' / ',
        CATEGORY_SEPARATOR: ' / ',
        DUPLICATE_LABEL: '重複',
        BLANK_DELIVERY_LABEL: '要確認',
        /**
         * カレンダー色。App86 と同じ優先。作業と工程のうちより進んだ側。
         * 状態そのものは書き換えない。
         */
        CALENDAR: {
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
            workAliases: {
                '未着手': '未着',
                '振り分け待ち': '未着',
                'しみ抜き待ち': 'しみ抜き中',
                '仕上げ待ち': '仕上げ中',
                '丸洗い中': '丸洗い中・乾燥',
            },
        },
        WEEKDAY_LABELS: ['月', '火', '水', '木', '金', '土', '日'],
        /**
         * 1 manage_no = 1分類。複数該当時はこの優先順位で1つだけ採用。
         * 画面表示順（CATEGORIES）とは別。
         */
        CATEGORY_PRIORITY: [
            'overseas',
            'domestic',
            'obi',
            'repair',
            'wash',
        ],
        /**
         * 固定表示順。五十音・件数では並べ替えない。
         */
        CATEGORIES: [
            {
                key: 'wash',
                label: '丸洗い・しみ',
                shortLabel: '丸洗い・しみ',
                subcategories: ['丸洗い', 'しみぬき'],
            },
            {
                key: 'overseas',
                label: '海外仕立',
                shortLabel: '海外仕立',
                subcategories: ['海外仕立'],
            },
            {
                key: 'domestic',
                label: '国内仕立',
                shortLabel: '国内仕立',
                subcategories: ['国内仕立'],
            },
            {
                key: 'repair',
                label: '修理',
                shortLabel: '修理',
                subcategories: ['修理・直し', '修理'],
            },
            {
                key: 'obi',
                label: '帯仕立',
                shortLabel: '帯仕立',
                subcategories: ['帯仕立'],
            },
        ],
        KPI: {
            overdue: {
                key: 'overdue',
                label: '納期超過',
            },
            today: {
                key: 'today',
                label: '本日納期',
            },
            within7: {
                key: 'within7',
                label: '7日以内',
            },
            ready: {
                key: 'ready',
                label: '完了・納品待ち',
            },
            waitingStock: {
                key: 'waitingStock',
                label: '引き取り待ち在庫（店舗）',
            },
            slipNotAtStore: {
                key: 'slipNotAtStore',
                label: '納品書済・店舗未到着',
            },
        },
        MESSAGES: {
            loading: '読み込み中…',
            failed: '読み込みに失敗しました。再度お試しください。',
            emptyDay: 'この日の納期明細はありません。',
            emptyKpi: '該当する商品はありません。',
            truncated: '取得上限を超えたため、一部だけ表示しています。',
            productDenied: '商品マスタ(App13)を参照できないため、分類なしで表示しています。App92の実行ユーザーにApp13閲覧権限を付与してください。',
            emptyMonth: 'この月に表示できる未納品の納期はありません。',
            refresh: '更新',
            fetchedOpen: '取得未納',
            openTotal: 'A550未納',
            inMonth: '表示月',
            outsideMonth: '表示月外',
            noDeadline: '納期未設定',
            outsideTitle: '表示月以外の未納',
            noDeadlineTitle: '納期未設定の未納',
            historyTitle: '納品済（履歴）',
            emptyList: '該当する商品はありません。',
            countMismatch: '件数が一致しません。A550未納、表示月、表示月外、納期未設定を確認してください。',
            fetchedMismatch: '取得件数と表示件数が一致しません。',
            confirmBlank: '要確認',
            detailPrefix: '納期明細 ',
            detailSuffix: '件',
            kpiPrefix: '',
            kpiSuffix: '件',
            uncategorized: '未分類',
            lead: 'A550の未納を、保管場所と工程を問わず納期で表示します。納品済と取消はオープンから外します。納品書番号があっても未納なら残します。日付は Asia/Tokyo です。引き取りは従来どおりです。',
            depMissing: '店舗納期カレンダーのJS読込に失敗しました。config → engine → desktop の順で登録されているか確認してください。',
            waitingStockEmpty: '店舗にある引き取り待ち在庫はありません。',
            slipNotAtStoreEmpty: '納品書作成済で店舗以外にある商品はありません。',
            waitingStockLead: '現物が店舗にある引き取り待ち（移行中は納品待ち）商品です。納品書番号は任意です。引き渡し後は表示されません。',
            slipNotAtStoreLead: '納品書は作成済みですが、現物がまだ店舗にありません。店舗へ移動すると引き取り待ち在庫に出ます。',
            pickupLead: '管理番号を連続で読み取り、お客様が異なっても一覧に追加できます。読み取り中は受注を更新しません。最後に「まとめて引き取り登録」で納品済にします。納品書は任意です。未入金・一部入金は登録時にスマレジ残金確認が必要です。入金状況は自動変更しません。引き取り日の入力欄は表示用で、保存されません。App16の納品日は変更しません。',
            pickupNeedShared: '引き取り機能の共通JSが未読込です。store_payment_status → store_payment_config/engine → store_pickup_shared/api を App92 に登録してください。',
            pickupEmpty: 'カートに商品がありません。',
            pickupUnpaid: '未入金または一部入金があります。引き取り完了時にスマレジ残金確認ダイアログで確認してください。',
            pickupDone: '引き取り完了しました（delivery_status=納品済）。',
            pickupWaitingRegistered: '引き取り待ちに登録しました（delivery_status=引き取り待ち）。',
            pickupWaitingRegisterConfirm: '件を引き取り待ちに登録します。よろしいですか？',
            pickupWaitingRegisterBlocked: '引き取り待ち登録の条件を満たしていない商品があります。',
            pickupGuideApp97: '未入金・一部入金は完了時にスマレジ確認が必要です（入金状況は変わりません）',
            pickupGuideStatus: '未入金・一部入金は完了時にスマレジ確認が必要です（入金状況は変わりません）',
            pickupSmaregiConfirm: 'スマレジで残金の支払いを確認しましたか？',
            pickupDenied: 'バーコード引き取りの利用権限がありません。管理者に連絡してください。',
        },
        FIELDS: {
            id: '$id',
            manageNo: 'manage_no',
            deadline: 'deadline',
            customerCode: 'customer_code',
            customerName: 'customer_name',
            clientName: 'client_name',
            kimonoType: 'kimono_type',
            kimonoSpec: 'kimono_spec',
            processStatus: 'process_status',
            workStatus: 'work_status',
            locationStatus: 'location_status',
            deliveryStatus: 'delivery_status',
            deliveryNo: 'delivery_no',
            deliveryDate: 'delivery_date',
            aggregationStatus: 'aggregation_status',
            detailTable: 'detail_table',
            itemCode: 'item_code',
            itemName: 'item_name',
            productCode: 'item_code',
            subcategory: 'subcategory',
            personalCustomerId: 'personal_customer_id',
        },
    };

    window.CAYANAS_STORE_DEADLINE = CAYANAS_STORE_DEADLINE;
    window.CAYANAS_STORE_DEADLINE_VERSION = STORE_DEADLINE_VERSION;

}());
