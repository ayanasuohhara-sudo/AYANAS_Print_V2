---
cursor:
  subagentId: "bc-2549b6d9-528f-52af-9059-0107edb40cf1"
---

# 工場・店舗ポータル表示改善 本番反映報告

- 実施日：2026年12月28日（時刻はすべて日本時間）
- 対象：本番環境 https://o5nppg7kb4ly.cybozu.com/
- ブランチ：`cursor/portal-display-menu-0cf1`
- 反映したコミット：`844bdea0b9346a3e35e4df07ab8d04402f19be61`
- 結果：承認された5アプリすべてに、指定順 App86 → App90 → App89 → App92 → App87 で反映し、各アプリの反映後に画面を確認した。ロールバックは実施していない。
- 承認内容に基づき、App87の店舗保管中の未納品一覧に、法人取引先の商品も表示する状態にした。

## 1. 反映前の確認とバックアップ

反映前に各アプリの本番customizeを再取得した。5アプリの23ファイルについて、公開版とプレビュー版のSHA-256および読み込み順が、`customize/portal-display-menu/manifest.json` の変更前の記録とすべて一致した。未公開の変更はなかった。各アプリの反映直前にも再取得して照合した。

App86とApp87の同名ファイル（`floor_portal_*`、`hub_nav_*`）は、それぞれのアプリのフォルダー `app86`、`app87` から反映し、アプリごとにSHA-256を照合した。

バックアップ先：`/cursor/stores/bc-cfb640bd-cfab-4134-be21-dd5c4aa1a69a/internal/portal-display-menu-deploy-20261228-124048/before/`

- 公開版とプレビュー版の設定、JavaScript、CSSを保存した。`live/app<番号>/` と `preview/app<番号>/` にアプリ別のファイルがあり、設定全体は `snapshot.json` にある。
- 158件のチェックサムを反映前と反映後に確認し、すべて一致した。
- 顧客レコードは保存していない。以前のバックアップは移動・削除していない。

## 2. 反映前後のリビジョン

| アプリ | 公開版 | プレビュー版 | 反映完了 | 画面確認完了 |
| --- | --- | --- | --- | --- |
| App86 工場作業状況ポータル | 20 → 21 | 20 → 21 | 12:42:27 | 12:43:13 |
| App90 工場メニュー | 10 → 11 | 10 → 11 | 12:43:48 | 12:44:30 |
| App89 全社納期負荷カレンダー | 8 → 9 | 8 → 9 | 12:44:58 | 12:45:31 |
| App92 店舗納期カレンダー | 22 → 23 | 22 → 23 | 12:46:03 | 12:47:20 |
| App87 店舗ポータル | 24 → 25 | 24 → 25 | 12:47:55 | 12:48:16 |

最終確認でも、5アプリの公開版とプレビュー版は承認済みのファイルと一致し、未公開の変更はなかった。フィールド、レイアウト、アクセス権など、customize以外の設定にも変更はなかった。App16の設定はリビジョン508のまま変更なし。

## 3. 変更ファイルとSHA-256

23ファイルを変更した。反映後に本番から再取得した公開版・プレビュー版のSHA-256は、下表の反映後の値と一致した。各画面のブラウザが実際に読み込んだファイルも同じSHA-256だった。

| アプリ | 読み込み順 | ファイル | 反映前SHA-256 | 反映後SHA-256 |
| --- | --- | --- | --- | --- |
| App86 | JS 2 | `hub_nav_config.js` | `6c8dae2303b96c007cdc612d4f659b6536bcbefb4fa3d01cf5c864103d2e7cff` | `3eb847cea934c115f97998e3d2a261546460c988a7a1190a045ced2131a5098a` |
| App86 | JS 3 | `hub_nav.js` | `32716570d5b40141a6149d37e69d07eeebb5da0115ed65f0f0923ea06fd84b16` | `12386510ebd08583d405967bb457008e290d57d3465526c216a4f56f525dcbd6` |
| App86 | JS 4 | `floor_portal_config.js` | `e8c90bfdc6127e055af6d46a6531a066a88106c756ab33092dab1d4cc030ca82` | `19f4d1b3597cb5813798b8e46ab8b6043bfae0247149871031cca19dad85bd99` |
| App86 | JS 6 | `floor_portal_desktop.js` | `cdaa5e5ae900e4027d3961b49b9cf95a8d1be77cf3b75bd089eba26723e10719` | `dfd16aa2222537dcf6f9d33dcf5aeab22b8348917dfe4e04aa16d5b03e31981f` |
| App86 | CSS 1 | `hub_nav.css` | `41c8fcd989fcf2b94cdc4e854d4794d3bc89c4783d2735046390379e1782fe1d` | `e8dbf811fe3ed93c64b3aebf8e4ebb3b15e3bfa30708f91efa3317fa8f2373e4` |
| App86 | CSS 2 | `floor_portal.css` | `2fdb813997e87f866c312099b99c0c149aa44c965311100d011b2fe598921b6b` | `50da7d7b0f765339d4ada841784d68f0945648077af35e3a85f6d9ad3fdc3e76` |
| App90 | JS 1 | `hub_nav_config.js` | `6c8dae2303b96c007cdc612d4f659b6536bcbefb4fa3d01cf5c864103d2e7cff` | `3eb847cea934c115f97998e3d2a261546460c988a7a1190a045ced2131a5098a` |
| App90 | JS 2 | `hub_nav.js` | `32716570d5b40141a6149d37e69d07eeebb5da0115ed65f0f0923ea06fd84b16` | `12386510ebd08583d405967bb457008e290d57d3465526c216a4f56f525dcbd6` |
| App90 | JS 3 | `factory_menu_config.js` | `14eed836335d5bb3b9a448c978d99271151950439502843b9a3249446eccad6b` | `f63ab2505231e4df774afd05182b0c9d50732b5f653186b92ef33f1d828805b6` |
| App90 | JS 4 | `factory_menu_desktop.js` | `385fefbd9db5671cc293e545d2c7d1cadf287c8dcd5b8ced6b8ad1e3248b280c` | `c0c68ca5adad91e06271541f3b0de0ce31dee1a5d1ac7baca18d570ec68ba8a1` |
| App90 | CSS 1 | `hub_nav.css` | `41c8fcd989fcf2b94cdc4e854d4794d3bc89c4783d2735046390379e1782fe1d` | `e8dbf811fe3ed93c64b3aebf8e4ebb3b15e3bfa30708f91efa3317fa8f2373e4` |
| App90 | CSS 2 | `factory_menu.css` | `24994f121192ecfc6686dc7ae92c6deeb5f4d589f5081331651e7598da28a2c8` | `95b16f72b55a12331882b10f2cc14acaf4f3ef3fbc00a01fe2ecda03e64c66a9` |
| App89 | JS 3 | `deadline_load_desktop.js` | `96d2d46cc8b562601a6a541c7cc688f9fc82ec96d7f755510e6fa3996c0d5c37` | `d1067808a12fdf494f861b0e2b0a5ca2260b0a04328ab63199c9ef4e4875bbf0` |
| App89 | CSS 1 | `deadline_load.css` | `a05558ff9dd603c477979870c9d617132f7b6895f11e6eb9c14a782a7209d781` | `dbc28450e2e9b3b3cb5f1a000ece7b7f3871c72b78f47e46b55ee2d861b986f0` |
| App92 | JS 8 | `store_deadline_desktop.js` | `a7f4980a6908b7eb49a6d7cc6715bbe0cfbe5db84409f4ea89cde0bf0d6223ea` | `4ea39a7b610f227062b5e21b6ad14241723812ed11b8ac1e0bfb9b8f02419582` |
| App92 | CSS 1 | `store_deadline.css` | `0ec609eaf5640dba1a2c2bf8f572980b51bbcf5a0798749fd6c9d4105dbecf2d` | `43f5cfb3ebb0c07856bc95ca048f21cae2c0cb33519ad1433d23f039f2fc041f` |
| App87 | JS 2 | `hub_nav_config.js` | `6c8dae2303b96c007cdc612d4f659b6536bcbefb4fa3d01cf5c864103d2e7cff` | `3eb847cea934c115f97998e3d2a261546460c988a7a1190a045ced2131a5098a` |
| App87 | JS 3 | `hub_nav.js` | `32716570d5b40141a6149d37e69d07eeebb5da0115ed65f0f0923ea06fd84b16` | `12386510ebd08583d405967bb457008e290d57d3465526c216a4f56f525dcbd6` |
| App87 | JS 4 | `floor_portal_config.js` | `bc61fe148ba35374650d10c6299bcacb05f5a761b40342cb67a99c536fd6733f` | `d43097fc484ee8b8ca9e361d9c27bc6dce4c32f3fb956287a14b92ff3b4bcbe3` |
| App87 | JS 5 | `floor_portal_engine.js` | `6d5403a72dfd64c52bb7e69119a99db56e050f5dd5ae4afaddd5b5961cd8f4f6` | `296e808096ed8e563c3bc77323a5a85a896021b73fd453a4012c7341c0ebe729` |
| App87 | JS 6 | `floor_portal_desktop.js` | `272bca951591b00481789d45066b7f9dae344ce6438d494793d32a8e8f0c7573` | `a5e1040dd503e2c2420c9ec8f7c108ae1fdfc39e45859f0c494141c032d7dbe0` |
| App87 | CSS 1 | `hub_nav.css` | `41c8fcd989fcf2b94cdc4e854d4794d3bc89c4783d2735046390379e1782fe1d` | `e8dbf811fe3ed93c64b3aebf8e4ebb3b15e3bfa30708f91efa3317fa8f2373e4` |
| App87 | CSS 2 | `floor_portal.css` | `b50dbbc3a8cdf6058da750156d26a89700237654f9dd3d0cc0b7eb787b9d05f2` | `dd6c220379f539f85d1ac52736940d303ee8ba1e76d2df34d3bb640ad2ba606d` |

### 読み込み順

すべてのアプリで、反映前と同じ読み込み順を維持した。App87とApp92の末尾にあるStage Bの店舗タスク用ファイルは、内容も順序も変更していない。

| アプリ | JavaScript | CSS |
| --- | --- | --- |
| App86 | work_status_labels.js → hub_nav_config.js → hub_nav.js → floor_portal_config.js → floor_portal_engine.js → floor_portal_desktop.js | hub_nav.css → floor_portal.css |
| App90 | hub_nav_config.js → hub_nav.js → factory_menu_config.js → factory_menu_desktop.js | hub_nav.css → factory_menu.css |
| App89 | deadline_load_config.js → deadline_load_engine.js → deadline_load_desktop.js | deadline_load.css |
| App92 | store_payment_status.js → store_deadline_config.js → store_deadline_engine.js → store_payment_config.js → store_payment_engine.js → store_pickup_shared.js → store_pickup_api.js → store_deadline_desktop.js → store_deadline_pickup.js → store_tasks_config.js → store_tasks_engine.js → store_tasks_estimates.js → store_tasks_api.js → store_tasks_ui.js | store_deadline.css → store_tasks.css |
| App87 | work_status_labels.js → hub_nav_config.js → hub_nav.js → floor_portal_config.js → floor_portal_engine.js → floor_portal_desktop.js → store_tasks_config.js → store_tasks_engine.js → store_tasks_estimates.js → store_tasks_api.js → store_tasks_ui.js | hub_nav.css → floor_portal.css → store_tasks.css |

## 4. 本番画面のバージョン

| アプリ | 反映後の本番画面で読み込まれたバージョン |
| --- | --- |
| App86 | 工場ポータル 1.9.0、共通ナビ 1.0.0 |
| App90 | 工場メニュー 2.1.0、共通ナビ 1.0.0 |
| App89 | 納期負荷カレンダー 1.2.0 |
| App92 | 店舗納期カレンダー v1.4.0（画面表示）、店舗タスク 0.1.0 |
| App87 | 店舗ポータル 1.8.1、共通ナビ 1.0.0、店舗タスク 0.1.0 |

今回の変更ではバージョン番号を変更していないため、番号は反映前と同じ。新しいファイルが反映されていることは、リビジョン、SHA-256、画面の表示内容で確認した。画面上に番号が表示されるのはApp92で、その他はブラウザに読み込まれた設定値を確認した。

## 5. 件数と表示内容の照合

各一覧の行を、ブラウザ内でApp16の値と照合した。顧客名（取引先名）、お客様名、現在の保管場所、工程、作業状態、管理番号に不一致はなかった。照合結果は件数のみ記録し、顧客データは保存していない。

| 画面 | 本番画面 | App16との照合 |
| --- | --- | --- |
| App86 工場作業状況 | 62行 | 工場保管・未納品・取消以外の62件と一致。全行が工場 |
| App86 工場納期カレンダー | 工場保管64件 = 表示月34件 + 表示月以外30件 + 納期未設定0件 | 工場保管・取消以外の64件と一致。全行が工場。従来の抽出条件を維持 |
| App89 全社納期負荷カレンダー | 2026年12月28日の一覧16件 | 反映前の検証時と同じ16件。16件すべてに現在の保管場所を表示（工場7、店舗5、納品済2、外注先2）。前月の一覧9件も一致 |
| App92 店舗納期カレンダー | A550未納227件 = 表示月94件 + 表示月以外132件 + 納期未設定1件 | App16のA550未納227件とレコード単位で一致。不足0件、余分0件。未納一覧に納品済み・A550以外は0件 |
| App87 店舗ポータル | 133行 | 店舗保管・未納品・取消以外の133件と一致 |

App92の227件の保管場所は、店舗133、工場52、外注先17、本社14、海外8、和裁士3。すべての保管場所のA550未納品が表示されている。別枠の納品済み履歴は従来どおり120件。

App92のKPIは、6項目すべてでカードの件数と一覧の行数が一致した。

| KPI | 件数 |
| --- | ---: |
| 納期超過 | 83 |
| 本日納期 | 13 |
| 7日以内 | 13 |
| 完了・納品待ち | 57 |
| 引き取り待ち在庫（店舗） | 44 |
| 納品書済・店舗未到着 | 6 |

App92の反映直後、検証スクリプトが全件確認で一度失敗し、App87への反映前に停止した。原因は、日付をクリックするたびにカレンダーが再描画されるのに対し、スクリプトが再描画前のボタンを使い続けたこと。現在のボタンを毎回取得し直すと、App92の227件はApp16と完全に一致した。本番の表示件数に問題はなかったため、検証スクリプトだけを修正してApp92の全確認を再実行し、成功後にApp87へ進んだ。

## 6. リンクの動作結果

| 操作 | 結果 |
| --- | --- |
| App86 工場作業状況 → 工場納期カレンダー | `/k/86/#factory-calendar` に切り替わり、カレンダーのみ表示 |
| App86 ブラウザの戻る・進む | 戻ると工場作業状況、進むと工場納期カレンダーを表示 |
| App86 工場作業状況 → 工場トップ | App90を表示 |
| App86 工場納期カレンダー → 工場トップ | App90を表示 |
| App90 → 工場作業状況 | App86の工場作業状況と保管一覧を表示 |
| App90 → 工場納期カレンダー | App86の工場納期カレンダーを表示 |
| App90 → 工場作業状況・カレンダー → 工場トップ | どちらからもApp90に戻った |
| App89、App92、App87 → 工場トップ | いずれもApp90を表示 |
| App90のメニュー | 同じURLの重複リンクなし |

App86の作業状況、App86のカレンダー、App89、App92、App87の各画面で、表示されたすべての管理番号リンクのURLがApp16の該当レコードを指し、管理番号も一致した。さらに各画面から1件ずつ実際にクリックし、5件すべてでApp16の該当レコードが開き、管理番号が一致した。リンクは通常、新しいタブで開く設定になっている。クリック確認では、書き込みを遮断した同じ検証タブで開くようにして確認した。

## 7. App87の店舗客・法人取引先

| 区分 | 件数 | 表示 |
| --- | ---: | --- |
| 店舗客（`customer_code = A550`） | 133 | 青系（背景 `#dbeafe`、文字 `#1e3a8a`）で「店舗客」と表示 |
| 法人取引先（`customer_code != A550`） | 0 | 該当する本番データなし |
| 合計 | 133 | 133行すべてで顧客名（取引先名）とお客様名を別々の列に表示 |

絞り込みボタンを実際にクリックし、「すべて」133件、「店舗客」133件、「法人取引先」0件になることを確認した。どの絞り込みでも、A550専用の在庫総数は133件のままだった。法人取引先の追加取得エラーは発生しなかった。

法人取引先の実データは0件のため、本番レコードは作成していない。法人取引先のオレンジ色（背景 `#ffedd5`、文字 `#9a3412`）と「法人取引先」の文字表示、およびA550の集計から除外されることは、反映前の検証結果を参照する。`docs/portal-display-menu-improvement.md` の第5節に、ブラウザ内だけのテストデータによる確認結果を記録している。反映後に `node scripts/test_portal_display_menu.js` も再実行し、成功した。

## 8. 既存機能への影響と画面サイズ

- App89とApp92で、2026年12月から前月（2026年11月）へ移動し、「今日」で2026年12月に戻れた。App89の抽出・集計用ファイルは変更していない。
- App87とApp92で、Stage Bの店舗タスク画面が表示された。App92の引き取り画面も表示された。
- App87のA550専用KPI、入金、引き取りの処理は変更していない。App92の入金・引き取り用ファイルも反映前と同一。
- PC幅1440px、iPad横向き相当の1024×768、iPad縦向き相当の768×1024で5アプリを確認した。ページ全体の横はみ出しはなく、狭い画面では一覧が項目名付きのカードになり、項目名の欠落やセル内のはみ出しはなかった。iPad相当の確認はブラウザの画面サイズ指定によるもの。
- 書き込みを伴う状態更新、引き取り、入金の操作は実行していない。
- 画面確認は管理者アカウントで行った。利用できるブラウザには店舗スタッフのログインセッションがなかったため、店舗スタッフ本人の権限では確認していない。設定上、App16・App87・App92はeveryoneにレコード閲覧権限があり、App16にレコード単位・フィールド単位のアクセス制限はない。アクセス権は変更していない。

## 9. JavaScriptエラー

今回反映したカスタマイズに由来するJavaScript例外は確認されなかった。確認されたエラーは次のとおり。

| 内容 | 発生箇所 |
| --- | --- |
| `Uncaught Error` | kintone本体の `static.cybozu.com` の `index.js` 161行目。反映前から各ページの読み込み時に発生していた |
| `Uncaught Error` | 管理番号リンクで開いたApp16の詳細画面で、kintone本体の `show.js` 184行目から発生。App16は今回変更していない |
| `[floor_portal] today payments` | App87の「本日の店舗入金額」。下記の別課題 |

### 別課題：App87「本日の店舗入金額」

反映後も取得エラーが続いている。原因は、`buildTodayPaymentQuery()` がApp97を `レコード番号` で並び替えていること。App97のレコード番号フィールドは `Record_number`。今回の改修対象外として修正していない。調査内容は `docs/app87-today-payment-error-investigation.md` を参照。

## 10. レコード変更の有無

12:40:43 と 12:51:07 に、27アプリのレコードIDとリビジョンを比較した。合計9,555件で、追加・更新・削除はすべて0件だった。

検証用ブラウザでは業務レコードへの書き込みを遮断した。App87とApp92を開いた際に、既存の店舗タスク処理がApp103へ同期状態を書き込もうとしたが、検証中はこの通信を遮断した。

| アプリ | 反映前の件数 | 反映後の件数 | 追加・更新・削除 |
| --- | ---: | ---: | ---: |
| App8 | 86 | 86 | 0 |
| App11 | 117 | 117 | 0 |
| App13 | 169 | 169 | 0 |
| App14 | 2139 | 2139 | 0 |
| App16 | 4449 | 4449 | 0 |
| App19 | 817 | 817 | 0 |
| App21 | 43 | 43 | 0 |
| App23 | 31 | 31 | 0 |
| App26 | 9 | 9 | 0 |
| App27 | 996 | 996 | 0 |
| App30 | 57 | 57 | 0 |
| App34 | 7 | 7 | 0 |
| App35 | 272 | 272 | 0 |
| App84 | 3 | 3 | 0 |
| App86 | 0 | 0 | 0 |
| App87 | 0 | 0 | 0 |
| App89 | 0 | 0 | 0 |
| App90 | 0 | 0 | 0 |
| App92 | 0 | 0 | 0 |
| App95 | 1 | 1 | 0 |
| App96 | 146 | 146 | 0 |
| App97 | 19 | 19 | 0 |
| App98 | 0 | 0 | 0 |
| App100 | 75 | 75 | 0 |
| App101 | 110 | 110 | 0 |
| App102 | 8 | 8 | 0 |
| App103 | 1 | 1 | 0 |

## 11. ロールバックとその他

- ロールバック：なし。
- PRの作成・マージ：実施していない。
- 価格入力、App19の納品ブロック、LINE連携：引き続き保留。
