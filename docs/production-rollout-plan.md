---
cursor:
  subagentId: "bc-2549b6d9-528f-52af-9059-0107edb40cf1"
---

# 本番導入計画書

2026-12-27（日本時間）。両系統の実装・検証結果の承認を受け、新規機能の追加開発を終了し、本番導入の準備として読み取り調査を行いました。

**現在の状態：本番反映前で停止しています。大原の最終承認を待ちます。** 本番環境への書き込み、設定変更、アプリ作成、JavaScript・CSSの配布、本番レコードの変更、PRのマージは行っていません。プログラムも変更していません。

- 本番：`https://o5nppg7kb4ly.cybozu.com/`
- 開発：`https://yiuhe8puze3j.cybozu.com/`
- 調査時刻：本番の設定は2026-12-27 19:05〜19:06、本番レコードは19:06。19:09に19アプリのカスタマイズrevision、アクセス権、全レコードのrevisionを再取得し、変化がないことを確認しました。
- 対象：既存システム改善 [PR 23](https://github.com/ayanasuohhara-sudo/AYANAS_Print_V2/pull/23) `5bc9d2204cd054981635e79236a6f875b4097027`、店舗対応タスク管理 [PR 22](https://github.com/ayanasuohhara-sudo/AYANAS_Print_V2/pull/22) `34766a814db8aa603bc385dc42c93a233b515d75`。
- 関連文書：[反映前チェックリスト](production-rollout-precheck.md)、[残存課題](production-rollout-remaining-issues.md)、[App35の金額調査](app35-amount-investigation-2026-12-27.md)。
- App番号は、特に記載がない限り本番の番号です。レコードの識別にはレコード番号を使います。

## 1. 結論

現在の本番コードは、開発環境で検証した変更の基準と一致しています。A（既存システムの安全性改善）、B（店舗対応タスク管理の基本機能）、C（価格入力機能の有効化）の順に、対象アプリを分けて反映できます。

本番で有効にする前に、次の準備が必要です。

1. 大原が、各段階とApp19の納品禁止制御を個別に承認すること。
2. 承認後に、本番用の設定ファイルを作成すること。現在の店舗対応機能は本番ホストで動作せず、App19の新しい納品前チェックも開発環境でのみ動作します。今回はコードを変更していません。
3. Bの前に、店舗スタッフと管理者を確定し、専用4アプリのアクセス権をkintone側で制限すること。
4. App19の納品禁止制御は、既存受注281件、既存納品書135件に影響するため、Aの配布時は無効のままにし、別途判断すること。

## 2. 本番の現状

### 2.1 アプリ、revision、適用範囲

調査した本番19アプリは、すべてスペース外のアプリで、JavaScript・CSSの適用範囲は `ALL`（全員）です。公開済み設定と未公開設定を比較し、カスタマイズ、フィールド、レイアウト、アプリ設定、一覧、プラグインに未公開の差分はありませんでした。JavaScript・CSSはすべてアップロードされたファイルで、URL指定のファイルはありません。

| App | 名称 | 開発App | 公開revision | 未公開側revision | 適用範囲 | PC JS / CSS | モバイル JS / CSS | レコード数 | プラグイン |
|---:|---|---:|---:|---:|---|---:|---:|---:|---|
| 8 | 90_顧客マスタ | 1 | 32 | 32 | ALL | 0 / 0 | 0 / 0 | 86 | AYANAS Print（有効）、Autoinput address（有効） |
| 11 | 93_着物種類マスタ | 2 | 25 | 25 | ALL | 0 / 0 | 0 / 0 | 117 | AYANAS Print（有効） |
| 13 | 92_商品マスタ | 3 | 24 | 24 | ALL | 0 / 0 | 0 / 0 | 169 | AYANAS Print（有効） |
| 14 | 91_価格マスタ | 11 | 37 | 37 | ALL | 0 / 0 | 0 / 0 | 2,139 | なし |
| 16 | 01_受注明細管理 | 12 | 507 | 507 | ALL | 21 / 5 | 0 / 0 | 4,449 | AYANAS Print（有効）、kintone Lookup Bridge plug-in（有効） |
| 19 | 09_納品書作成 | 13 | 289 | 289 | ALL | 13 / 1 | 0 / 0 | 815 | AYANAS Print（有効）、AYANAS Invoice（有効）、AYANAS Invoice（無効） |
| 21 | 11_入金管理 | 16 | 51 | 51 | ALL | 2 / 0 | 2 / 0 | 43 | AYANAS Invoice（無効） |
| 23 | 95_外注加工マスタ | 21 | 13 | 13 | ALL | 0 / 0 | 0 / 0 | 31 | AYANAS Print（有効） |
| 26 | 94_外注先マスタ | 22 | 15 | 15 | ALL | 0 / 0 | 0 / 0 | 9 | AYANAS Print（有効）、Autoinput address（有効） |
| 27 | 02_外注出庫 | 23 | 57 | 57 | ALL | 5 / 1 | 1 / 0 | 996 | AYANAS Print（有効） |
| 30 | 06_仕上げ完了登録 | 18 | 38 | 38 | ALL | 8 / 1 | 0 / 0 | 56 | なし |
| 34 | 07_社内入庫登録 | 19 | 23 | 23 | ALL | 8 / 1 | 0 / 0 | 7 | なし |
| 35 | 10_請求書作成 | 14 | 49 | 49 | ALL | 4 / 1 | 2 / 0 | 272 | AYANAS Print（有効）、AYANAS Invoice（有効）、AYANAS Invoice（無効） |
| 84 | 08_社内作業登録 | 20 | 28 | 28 | ALL | 8 / 1 | 0 / 0 | 3 | なし |
| 87 | 店舗ポータル | 5 | 23 | 23 | ALL | 6 / 2 | 0 / 0 | 0 | なし |
| 92 | 店舗納期カレンダー | 6 | 21 | 21 | ALL | 9 / 1 | 0 / 0 | 0 | なし |
| 95 | 個人顧客ID採番 | 17 | 5 | 5 | ALL | 0 / 0 | 0 / 0 | 1 | なし |
| 96 | 個人顧客マスタ | 4 | 16 | 16 | ALL | 7 / 1 | 0 / 0 | 145 | なし |
| 97 | 店舗入金管理 | 15 | 15 | 15 | ALL | 8 / 1 | 0 / 0 | 19 | なし |

revisionはカスタマイズ設定の値です。本番のアプリ一覧には35アプリが表示され、店舗対応の専用4アプリに相当するアプリはありませんでした。

### 2.2 現在のアクセス権

| App | アプリのアクセス権（優先順） | レコード単位の設定数 | フィールド単位の設定数 |
|---:|---|---:|---:|
| 8 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 11 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 13 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 14 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 16 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 19 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 21 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 23 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 26 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 27 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 30 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 34 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 35 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 84 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 87 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 92 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集・削除 | 0 | 0 |
| 95 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・編集 | 0 | 0 |
| 96 | 作成者：管理・閲覧・追加・編集・削除・読込・書出<br>Everyone：閲覧・追加・編集 | 0 | 3 |
| 97 | 個別ユーザー：管理・閲覧・追加・編集・読込・書出<br>Administrators：管理・閲覧・追加・編集・削除・読込・書出<br>作成者：管理・閲覧・追加・編集・書出<br>Everyone：閲覧・追加・編集・書出 | 0 | 0 |

App96のフィールド単位の設定は `web_account_id`、`order_count`、`lifetime_amount` の3項目です。本番ユーザーは6人で、有効なユーザーは5人です。グループはAdministratorsとEveryoneのみで、組織はありません。Administratorsには2人が所属し、そのうち1人は使用停止です。店舗スタッフ専用のグループはありません。

### 2.3 本番コードと開発環境で検証したコードの差分

Aで変更する11配置（6アプリ、9種類のファイル）は、すべてPR 23の `customize/existing-system-improvements/baseline.json` に記録された本番のSHA-256と一致しました。開発環境の対応する11配置も、PR 23から生成した開発用ファイルと一致しました。

| App | ファイル | PC用JSの順序（現在→A） | 現在の本番SHA-256 | Aで配布するSHA-256 | 開発環境と検証版 |
|---:|---|---|---|---|---|
| 16 | additional_item_engine.js | 16 → 16 | `fcb4711aba3231d081faedf31922437f1a83e5ee95e2ecc2c9c70fa1d65b2b18` | `d6903f9f56dfe1becab6af0845f939f25e8ecbe85d87432ff2d512d9a82be9f3` | 一致 |
| 19 | delivery_completion_guard.js | 5 → 5 | `6b134d7a4c333c1e97c82cc304766b7eed5abb1acc10194a32e4393c3b299b0b` | `bc6badda00c30bb74be63441205f79d788b97fe06ee45d9dc2f65f78b3d158cd` | 一致 |
| 19 | delivery_additional_item_guard.js | 12 → 13 | `23ddc85dc61c630905bde7f4913eb6a269c84e8d62e1b9bb6f7600169d52a392` | `e4d4f4063cf28428b69e0fab8cf458daada62fcb957d844fdc111bc2aac012e9` | 一致 |
| 19 | additional_item_engine.js | 13 → 12 | `a5553fe7172bb17301dd0c6feb5d0b69c0893372b2343e254906201be8df1079` | `d6903f9f56dfe1becab6af0845f939f25e8ecbe85d87432ff2d512d9a82be9f3` | 一致 |
| 27 | gaityuusyuko.js | 3 → 3 | `3a15de3c23a7b4eabcf36fab1d39935f6e8648d2cf892877787f07efb000f1a1` | `71d2fe4429a060f36e30b85a1709d011be92a596e9519724b3eb6fb6b4652dee` | 一致 |
| 27 | additional_item_engine.js | 4 → 4 | `a5553fe7172bb17301dd0c6feb5d0b69c0893372b2343e254906201be8df1079` | `d6903f9f56dfe1becab6af0845f939f25e8ecbe85d87432ff2d512d9a82be9f3` | 一致 |
| 30 | complete_register_desktop.js | 8 → 8 | `2d1f8a58de566e171f9bc8c12343323ce4c24c4614b09ff63c14194208970cfa` | `44dd6153d5075f1d7b03e3d8f4751494beb6d5830638ab80671f0a769168f242` | 一致 |
| 34 | location_inbound_engine.js | 7 → 7 | `4286bea7ec6ffd90c907aae5a14407e60ee86d9d3d24e3093cd33b6510c00112` | `925864b9929ef46d67d9019d6b385c89060d6f44c55f8e0cc33c3ecd9977a636` | 一致 |
| 34 | location_inbound_desktop.js | 8 → 8 | `7bab43a796cb497a2a2a75188f75c0091a0e1805a4a4fb71770b7632d0b0d386` | `2c6f6137126664fccc16f49cb8526bc4f607bdd430e71f4d2057779e198a6f63` | 一致 |
| 84 | internal_work_desktop.js | 8 → 8 | `4fb13de6e20abda0b3df97c54541809a85ee4aad14f5ac7029a2ceb539b739eb` | `bcaa7996a8f0540e57df00445e2637a88b04a8d82529d575ff9c41f4ae690a1a` | 一致 |

- App16の `additional_item_engine.js` と、App19・App27の同名ファイルは、現在の本番では内容が異なります。Aで3アプリとも1.2.3に統一します。
- App19では、現在 `delivery_additional_item_guard.js` が12番目、`additional_item_engine.js` が13番目です。ガードはエンジンがないと処理を登録せずに終了するため、現在の本番ではこの納品前チェックが動作していません。Aではエンジンを12番目、ガードを13番目にします。
- 現在の本番のガードにはホスト制限がありません。**旧ガードのまま読み込み順だけを変えると、本番で納品禁止制御が有効になる可能性があります。** App19では、3ファイルの置き換えと順序変更を同じ公開操作で行います。
- App27のモバイル用JSは旧 `gaityuusyuko.js` の1件です。Aではモバイル用を変更しません。
- B・Cの対象であるApp87のPC用JS 6件・CSS 2件と、App92のPC用JS 9件・CSS 1件は、PR 22の `customize/store-tasks/baseline-sha256.json` とすべて一致しました。
- 開発環境のApp87（開発5）とApp92（開発6）は、PR 22から生成した現在の段階（価格入力あり）と一致しました。`store_tasks_engine.js`、`store_tasks_estimates.js`、`store_tasks_api.js`、`store_tasks_ui.js` はGitのソースを含み、開発用のアプリID変換と通信制限が付いています。CSSはGitと完全に一致します。`store_tasks_config.js` は開発用の設定です。
- 開発環境の専用4アプリの全フィールドは、`schema.json` の種類、必須、重複禁止と一致しました。
- 本番と開発のフィールド比較では、店舗対応機能が使うApp16、19、96の主要フィールドに差異はありませんでした。App21の銀行選択肢は開発用の値です。App34の更新日時と、App95〜97の標準フィールドはコード名が異なりますが、これらはkintoneの標準フィールドです。
- 開発用に生成したファイルと、開発環境先頭の `a550_test_guard.js`、`a550_test_measure.js` は本番へ配布しません。本番には、承認されたコミットの本番用ファイルを配布します。

全ファイルの読み込み順とGitとの対応は、末尾の付録に記載します。

## 3. PRの依存関係とGitの整合性

| 系統 | 依存関係（左が上位のPR、右へベースをたどる） |
|---|---|
| B・C | PR 22 `cursor/a550-store-tasks-0cf1` → PR 19 `cursor/a550-store-calendar-0cf1` → `main` |
| A | PR 23 `cursor/existing-system-improvements` → PR 5 `cursor/a550-optional-delivery-docs-2b11` → PR 4 `cursor/store-pickup-phase1-2b11` → PR 2 `cursor/cloud-agent-1792944427685-umfsy` → `main` |

- 上記のPRはすべてオープンです。PR 22はPR 19の先頭を含み、PR 23はPR 5、4、2の先頭を含みます。
- PR 22とPR 23の共通祖先は現在の `main`（`f526def568574e06c505f1ec9b6f1774efbbeb6d`）です。`main` には対象のカスタマイズが揃っていないため、`main` から本番ファイルを取り出さないでください。
- ローカルでPR 22とPR 23の統合を試行した結果、Gitの競合はありませんでした。AはApp16、19、27、30、34、84、B・CはApp87、92に配布するため、配布先も重なりません。
- 請求・入金に関するPR 7〜17、20と、その他のPR 3、18は、今回の配布対象に含めません。
- 本番19アプリのJavaScript・CSS全120配置は、すべてPR 22のGit内のいずれかのファイルとSHA-256が一致しました。PR 23では108配置が一致し、App92の一部ファイルなどはPR 22側にのみ保存されています。一致先にはバックアップ用のコピーも含まれます。**ブランチ全体を配布せず、承認したコミットから対象ファイルだけを取り出します。**
- 配布時は、PRのマージを待たずに、承認されたコミットを固定して配布できます。PRのマージは引き続き保留です。将来マージする場合は、各系統のベース側から順に進め、マージ後のファイルのSHA-256を本番配布版と照合します。

## 4. 反映順序の概要

| 段階 | 反映範囲 | 承認 |
|---|---|---|
| A | App16、19、27、30、34、84のPC用JavaScript。App19の納品禁止制御は無効 | Aの承認 |
| B | 専用4アプリの作成とアクセス権設定、App87・92への店舗対応機能の追加、初期移行。価格入力は無効 | Bの承認 |
| C | App87・92の `store_tasks_config.js` で価格入力のみ有効化 | Cの承認 |
| App19納品禁止制御 | App19の `delivery_additional_item_guard.js` のみ | 独立した承認。A、B、Cのいずれとも分けて判断できる |

各段階の直前にバックアップを取り直し、合格条件を満たしてから次の段階へ進みます。ある段階の承認を、別の段階の承認として扱いません。作業は業務の少ない時間帯に行い、対象アプリの設定を他の作業者が変更しないようにします。公開後は、利用者に対象画面を再読み込みしてもらいます。

### 4.1 共通の配布方法

既存の配布ツールは開発環境専用です。本番では、kintoneの各アプリの「設定」→「JavaScript / CSSでカスタマイズ」から、承認済みファイルを手動で登録する手順とします。

1. 承認されたコミットを固定し、配布するファイルのSHA-256を記録します。
2. 直前のバックアップを取り、本番の現在のファイル、順序、revisionがチェックリストと一致することを確認します。未公開の変更があれば停止します。
3. 1アプリずつ、対象ファイルだけを置き換えるか追加します。適用範囲 `ALL`、対象外のファイル、CSS、モバイル用設定、プラグインを保持します。
4. アプリを更新して公開し、公開済みファイルを再取得してSHA-256と順序を確認します。
5. すべての対象アプリを確認した後、各段階の合格条件を確認します。

本番での動作確認は、通常業務の操作に立ち会うか、閲覧だけで行います。試験用レコードの作成や既存レコードの変更が必要な場合は、別途承認を得ます。

## 5. A：既存システムの安全性改善

### 5.1 反映範囲

第2.3節の11配置です。内容は、納品済み商品の保護、同時更新時の上書き防止、外注加工エンジン1.2.3と外注加工マスタApp23への統一、App27の検索修正、App19の読み込み順の修正です。

PR 23の `customize/` 直下のファイルをそのまま配布すると、App19の新しい納品前チェックは本番で無効のままです。この状態をAの初期状態とします。

配布順は、App30、App34、App84、App16、App27、App19とします。App16、19、27はエンジンを統一するため、続けて配布します。App19では `additional_item_engine.js`、`delivery_additional_item_guard.js`、`delivery_completion_guard.js` の置き換えと、エンジン→ガードの順序変更を一度に公開します。

フィールド、アクセス権、金額、計算式、App95は変更しません。

### 5.2 合格条件

- 11配置のSHA-256と読み込み順が計画どおりで、対象外のファイル、CSS、モバイル用設定、アクセス権、フィールドが変わっていないこと。
- App16、19、27でエンジン1.2.3が読み込まれ、外注加工の参照先がApp23であること。App95の個人顧客ID採番が従来どおりであること。
- App34とApp27で、納品済み商品の入庫・新規外注出庫が拒否され、未納品の商品は通常どおり処理できること。
- App30、34、84、27の更新にrevisionが付き、競合時に上書きしないこと。競合の再現は開発環境の結果を使用し、本番では通常業務の更新内容を確認します。
- App19で通常の納品書を保存でき、納品禁止制御が無効であること。
- 確定済みの0円加工、値引き、未入金納品の扱いと、金額・計算結果が変わっていないこと。

### 5.3 復旧方法

1. Aの対象アプリの利用を一時的に止め、現在の設定を保存します。
2. Aの直前に保存したバックアップと現在の設定を比較します。別の作業者による変更があれば、上書きせずに残す変更を確認します。
3. 問題のあるアプリに、バックアップのJavaScriptとCSSを元の順序で再登録し、公開します。App19は3ファイルと元の順序をまとめて戻します。
4. エンジンを戻す場合は、App16、19、27の整合性を確認します。
5. SHA-256と順序を確認し、利用者に画面を再読み込みしてもらいます。
6. 配布後に保存された業務レコードは、設定を戻しても元に戻りません。必要なレコードだけを第10節の方法で個別に確認します。

BまたはCの実施後にAだけを戻す場合も、App87、92と専用4アプリは変更しません。

## 6. App19の納品禁止制御（個別判断）

### 6.1 判定条件

App19のPC画面で納品書を新規保存または編集保存するとき、次のいずれかに該当すると保存を止めます。

- App27の有効な外注出庫にある加工が、App16の受注明細に登録されていない。
- App16の受注明細に `price_unconfirmed` =「価格未定」がある。
- 照合中に通信などのエラーが発生した。

既存納品書の編集で `aggregation_status` を「取消」にした場合は、このチェックを行いません。App16自体の保存は、このチェックでは止まりません。App92での引き取りや、REST API・ファイル読み込みによる保存も、この画面用チェックの対象外です。

### 6.2 有効にした場合の影響

本番データをローカルに保存し、PR 23のエンジン1.2.3で判定しました。App16の4,449件とApp19の815件、合計5,264件で、別途集計した結果との不一致は0件でした。

| App16の受注 | 総数 | 納品書を保存できない受注 | 加工登録漏れのみ | 価格未定のみ |
|---|---:|---:|---:|---:|
| 全体 | 4,449 | **281** | 250 | 31 |
| 納品済 | 3,581 | 238 | 233 | 5 |
| 納品済以外 | 868 | **43** | 17 | 26 |
| うち未納品 | 722 | 41 | 17 | 24 |
| うち引き取り待ち | 50 | 2 | 0 | 2 |
| うち納品待ち | 69 | 0 | 0 | 0 |
| うち納品状態が空欄 | 27 | 0 | 0 | 0 |

両方に該当する受注は0件です。納品済以外の43件は、すべて既存の納品書に紐づいていません。A550では253件中8件（すべて価格未定）、A550以外では615件中35件です。納品済のA550受注94件のうち2件も価格未定です。

納品済以外で影響を受けるApp16のレコード番号：

- 加工登録漏れ（17件）：3474、3557、3934、3946、3995、4119、4120、4136、4139、4332、4333、4339、4447、4507、4515、4664、4666
- 価格未定（26件）：3613、3624、3666、3770、3780、3781、3813、3814、3878、3993、3994、4042、4044、4045、4068、4269、4270、4363、4367、4368、4369、4370、4371、4444、4465、4466

| App19の既存納品書 | 総数 | 再保存できない納品書 | 加工登録漏れのみ | 価格未定のみ |
|---|---:|---:|---:|---:|
| 全体 | 815 | **135** | 132 | 3 |
| 請求済 | 463 | 100 | 100 | 0 |
| 未請求 | 122 | 22 | 19 | 3 |
| 請求状態が空欄 | 230 | 13 | 13 | 0 |
| A550 | 25 | 1 | 0 | 1 |
| A550以外 | 790 | 134 | 132 | 2 |

影響を受ける既存納品書135件は、すべて納品済みなどの完了した受注だけを含みます。既存の保存済みデータが自動で変更されることはありませんが、備考などの訂正を含む再保存ができなくなります。815件すべて `aggregation_status` は空欄です。請求済みの納品書100件も対象です。

月別の既存納品書への影響は、2026年5月0/26件、6月0/96件、7月14/127件、8月20/106件、9月21/106件、10月31/133件、11月26/110件、12月23/126件です。

App13の商品マスタにない加工があるため、一部の照合が省略される受注は170件（うち納品済以外46件）、納品書は77件です。これらは、加工が不足していても保存が止まらない場合があります。

### 6.3 0円加工、値引き、未入金納品の区別

| 区分 | 判定 | 本番の状況 |
|---|---|---|
| 確定済みの0円加工 | 単価が0で「価格未定」が付いていなければ、0円を理由に止めない | App16に54件。3件は加工登録漏れにより停止。0円の納品明細を含むApp19は124件で、27件は別の理由（加工登録漏れ26件、価格未定1件）により停止。合計0円の納品書は28件で、2件が別の理由により停止 |
| 値引き | 値引きを理由に止めない。値引き後に合計0円でも同じ | App16とApp19に、負の単価・金額、または名称に「値引」「割引」を含む明細は0件。開発環境で、300円の値引き、全額値引き、管理番号のない値引き行を確認済み。App21・35の入金時の値引きはApp35の別調査に記載 |
| 未入金納品 | 入金状態を判定条件にしない | A550の納品済以外で「未入金」の受注108件のうち102件は保存可能。残り6件は価格未定により停止。A550の未入金受注を含む納品書のうち、停止するのは価格未定の1件 |
| 価格未定 | 単価が0でも「価格未定」が付いていれば止める | App16に31件。すべて単価空欄 |
| 単価空欄で価格未定なし | 空欄だけでは止めない | App16に440件、うち納品済以外205件。確定済みの0円とは別の状態として扱う |

これらの区分、金額、計算式は、A、B、Cのすべてで維持します。

### 6.4 有効化の手順と合格条件

1. 有効化の直前に、第6.2節と同じ集計を読み取りで再実行します。
2. 大原が、影響対象の扱いを決めて有効化を承認します。有効化前に受注を修正する場合は、レコード変更の別承認が必要です。自動修正は行いません。
3. Aが完了し、App19でエンジンがガードより前にあることを確認します。
4. 承認後、PR 23の `customize/delivery_additional_item_guard.js` のホスト判定に本番ホスト `o5nppg7kb4ly.cybozu.com` を追加したファイルを用意します。開発環境で差分を確認し、App19の13番目だけを置き換えます。
5. 合格条件：加工登録漏れまたは価格未定の納品書が保存されず、保存前に受注が完了へ変わらないこと。確定済みの0円加工、値引き、未入金納品、外注なしの納品書は、他の停止理由がなければ保存できること。既存納品書の取消ができること。

### 6.5 復旧方法

App19の `delivery_additional_item_guard.js` だけを、Aで配布した無効版（SHA-256 `e4d4f4063cf2…`、完全な値は第2.3節）に戻し、エンジンの直後に置いたまま公開します。これでAの他の安全性改善とB・Cを維持できます。Aより前の旧ガードに戻す場合は、読み込み順によって動作が変わるため、App19全体をA直前の状態に戻す手順で行います。

## 7. 専用4アプリの作成とアクセス権

### 7.1 作成手順

Bの承認後に、指定された管理者が実施します。

1. 本番のアプリ一覧を再確認し、同名のアプリがないことを確認します。
2. 店舗スタッフが利用できるアプリグループを選び、スペース外に次の4アプリを作成します。kintoneで新規作成したアプリは、初期状態でEveryoneにレコードの閲覧、追加、編集、削除が許可されます。**レコードを登録する前に、アクセス権を制限して公開します。**
3. PR 22の `customize/store-tasks/schema.json` に従ってフィールドを作成します。`node customize/store-tasks/export_schema.js` はフィールド定義を標準出力するだけで、通信しません。

| 設定キー | アプリ名 | フィールド数 | 用途 |
|---|---|---:|---|
| `tasks` | A550 店舗対応タスク | 31 | 出来上がり連絡、訂正連絡、見積り、価格確認のタスク |
| `history` | A550 店舗連絡履歴 | 19 | 連絡内容、操作履歴、記録時点の受注内容 |
| `estimates` | A550 店舗見積り | 24 | 見積りと価格確認の状態 |
| `settings` | A550 店舗対応設定 | 7 | 管理者、スタッフ、期限、初期移行状態 |

4. 各アプリの一意キー（`st_task_key`、`st_history_key`、`st_estimate_key`、`st_setting_key`）を必須かつ重複禁止にします。
5. 最初は管理者だけに権限を与えて公開します。作成された本番のアプリIDを記録します。開発環境のID 7〜10は使いません。
6. 公開済みのアクセス権をAPIで読み取り、権限のないユーザーから閲覧できないことを確認します。
7. 設定アプリに、`st_setting_key` = `A550` のレコードを1件だけ登録します。`node customize/store-tasks/export_schema.js initial-settings <管理者のログイン名>` の出力を基に、承認された管理者を `admins`、店舗スタッフを `staff` に登録します。`st_initialized` は「未実施」です。
8. 専用4アプリには、プラグイン、Webhook、APIトークン、他アプリからのルックアップや関連レコード一覧を設定しません。標準画面での誤編集を減らすため、一覧でのレコード編集とレコードの再利用は無効にします。
9. 初期移行と管理者による確認が終わった後、店舗スタッフに権限を付与します。

フィールドの全一覧は付録Bに記載します。

### 7.2 アクセス権の設計

画面上の利用者設定だけでは、kintoneのREST APIや標準一覧からの閲覧を防げません。開発環境ではEveryoneに権限を与えて検証したため、本番ではkintoneのアプリのアクセス権で制限します。開発環境の `test-env/permissions.js` は本番に使用しません。

優先順位は、上から「指定した管理者」「店舗スタッフ」「Everyone」とします。kintoneでは、1人に複数の行が該当すると上の行が適用されます。

| アプリ | 指定した管理者 | 店舗スタッフ | Everyone |
|---|---|---|---|
| A550 店舗対応タスク | アプリ管理、閲覧、追加、編集、ファイル書き出し | 閲覧、追加、編集 | すべてなし |
| A550 店舗連絡履歴 | アプリ管理、閲覧、追加、ファイル書き出し | 閲覧、追加 | すべてなし |
| A550 店舗見積り | アプリ管理、閲覧、追加、編集、ファイル書き出し | 閲覧、追加、編集 | すべてなし |
| A550 店舗対応設定 | アプリ管理、閲覧、追加、編集、ファイル書き出し | 閲覧のみ | すべてなし |

- 削除は、管理者を含むすべての行で許可しません。ファイル読み込みも通常運用では許可しません。復旧時に必要な場合だけ、承認を得て一時的に付与します。
- 連絡履歴は追加のみとし、訂正は訂正履歴を追加して残します。
- 作成者は、指定した管理者本人にします。「アプリ作成者」の行を残す場合は、その作成者が指定管理者であることを確認し、削除権限を外します。Administratorsグループ全体への付与は行わず、閲覧を認める管理者を個人で指定します。
- 店舗スタッフは、最初は個人指定で登録できます。将来グループで管理する場合は、承認後に `A550店舗スタッフ` などのグループを作成し、4アプリで同じグループを使います。
- 設定アプリの `admins` と `staff` は、kintoneのアクセス権と同じ利用者に揃えます。利用者を外すときは、両方から外します。
- レコード単位・フィールド単位のアクセス権は追加しません。アプリ単位で閲覧を拒否すれば、REST API、標準一覧、詳細画面、コメント、変更履歴、検索、ファイル書き出しのすべてで閲覧できなくなります。
- cybozu.com共通管理者は、アクセス権にかかわらずアプリ設定を管理できます。共通管理者の一覧を確認し、店舗スタッフ以外の共通管理者がいないか大原が確認します。
- App87とApp92は現在Everyoneが閲覧できます。既存の店舗ポータルとカレンダーを維持するため、この2アプリのアクセス権は変更しません。権限のないユーザーがApp87・92を開いても、専用アプリからデータを取得できない設計です。
- 店舗スタッフには、既存のApp16、19、21、35、96、97の閲覧権限が必要です。現在はEveryoneに閲覧権限があるため、既存アプリの権限変更は不要です。Cで価格を登録するスタッフにはApp16の編集権限が必要で、現在も付与されています。

確認方法：管理者、店舗スタッフ、店舗スタッフ以外の3種類のユーザーで確認します。店舗スタッフ以外のユーザーについて、4アプリそれぞれで、アプリ一覧、標準一覧のURL、レコード詳細のURL、`GET /k/v1/records.json`、`GET /k/v1/record.json`、`GET /k/v1/record/comments.json`、検索を確認し、拒否されることを合格とします。店舗スタッフは、タスクと見積りの閲覧・追加・編集、履歴の閲覧・追加ができ、削除、履歴の編集、設定の編集が拒否されることを確認します。書き込み拒否の試験は開発環境で行い、本番では閲覧拒否と設定内容の確認を中心にします。

この制限の対象は専用4アプリです。App16など既存アプリに保存されている受注情報は、既存のアクセス権のままです。

## 8. B：店舗対応タスク管理の基本機能

### 8.1 反映範囲

専用4アプリと、App87・92への追加ファイルです。価格入力は無効にします。

承認後に、PR 22の `customize/store-tasks/store_tasks_config.js` から本番用設定を作成します。

| 設定 | Bの値 |
|---|---|
| `ENABLED` | `true` |
| `ALLOWED_HOSTS` | `["o5nppg7kb4ly.cybozu.com"]` |
| `PRODUCTION_HOSTS` | 本番ホストを除外する。`checkEnvironment()` は、この一覧にあるホストを `ALLOWED_HOSTS` より優先して拒否するため |
| `APPS` | 既存アプリは16、19、96、87、92、35、97、21。`tasks`、`history`、`estimates`、`settings` は本番で作成したID |
| `FEATURES.estimates`、`estimateAutoDetect`、`estimateAutoConfirm` | `true` |
| `FEATURES.priceUpdate` | **`false`** |
| `FEATURES.atomicWrites` | `true` |
| `FEATURES.scheduledJob`、`lineAutomation`、`longPickup` | `false` |

Gitに保存されている既定の `priceUpdate` は `true` です。Bでは必ず `false` に設定してください。本番用設定は承認されたコミットとして保存し、開発環境と同じ機能の組み合わせであることを確認します。

App87では既存JS 6件の後の7〜11番目、App92では既存JS 9件の後の10〜14番目に、次の順で追加します。

1. `store_tasks_config.js`
2. `store_tasks_engine.js`
3. `store_tasks_estimates.js`
4. `store_tasks_api.js`
5. `store_tasks_ui.js`

`store_tasks.css` は、App87では3番目、App92では2番目に追加します。両アプリに同じ設定ファイルを配布します。`deferred/`、`baseline/`、`test-env/` のファイルは配布しません。

### 8.2 価格入力を無効にしたまま導入できることの確認

- App16へ書き込む処理は `store_tasks_api.js` の `writeOrderPrice()` だけで、`estimates` と `priceUpdate` の両方が有効でなければ書き込み前に停止します。その他の書き込み処理は、専用4アプリ以外への書き込みを拒否します。
- 価格入力の事前確認 `previewPrice()` と保存 `updatePrices()` も、`priceUpdate` が無効なら停止します。
- 無効時は「価格を入力」ボタンが表示されません。出来上がり連絡、連絡履歴、見積りの作成・確定・連絡、App92の対応予定は利用できます。
- 開発環境には、価格入力を無効にする段階 `estimates` と、有効にする段階 `price` があります。以前の開発環境の検証で、無効な段階では価格入力ボタンが表示されないことを確認しています。
- 今回、ローカルの自動テストを再実行し、店舗対応機能95件、既存システム改善62件がすべて成功しました。店舗対応機能のテストには「価格入力を無効にするとApp16へ書き込まない」が含まれます。
- 店舗対応機能は、Aで変更する外注加工エンジンを読み込む必要がありません。配布先も異なるため、技術的にはBを単独で導入できます。運用上は指定されたA→B→Cの順で進めます。
- Bの期間中に価格を入力する必要がある場合は、従来どおりApp16で入力します。

### 8.3 初期移行の対象件数

App16の全4,449件のうち、A550の受注は347件です。納品済94件、取消0件を除く253件が処理対象です。

| 初期移行のタスク | 件数 |
|---|---:|
| 出来上がり連絡 | **62**（引き取り待ち49、納品待ち13） |
| 見積り | **0** |
| 価格確認 | **8** |
| 合計 | **70タスク、68受注** |

2受注は、出来上がり連絡と価格確認の両方に該当します。

- 出来上がり連絡：A550で、納品済・取消ではなく、`process_status` = 完了、`location_status` = 店舗、`delivery_status` = 引き取り待ちまたは納品待ち。
- 見積り：`work_status` = 問合せ・見積り、または `process_status` = 問合中。
- 価格確認：見積りの条件に該当せず、明細に「価格未定」がある受注。
- A550の納品済以外の受注のうち15件は、単価が空欄で「価格未定」が付いていないため、価格確認タスクとして自動検出されません。
- 移行対象68受注のうち、2受注（2378、2901）は個人顧客IDがなく、別に6受注は個人顧客に電話番号がありません。連絡前に連絡先を確認します。
- 初期移行は受注を変更せず、お客様へ連絡も送信しません。作成されたタスクは「初期移行・要確認」になります。

### 8.4 初期移行の手順

1. 管理者だけで実施し、他の利用者にはまだ専用アプリを公開しません。App87・92の他のタブを閉じます。
2. 直前にApp16と専用4アプリをバックアップします。
3. App16のA550受注を読み取り、第9節の照合表を作成します。
4. App87で「初期移行の事前確認」を押し、表示件数を照合表と比較します。
5. 一致したら「初期移行を実行」を押します。「事前確認後に対象が変わりました」と表示された場合は、照合表と事前確認をやり直します。
6. 完了後、第9節の完了確認を行います。
7. 店舗スタッフに権限を付与し、「初期移行・要確認」で、導入前に対応済みか、これから対応が必要かを登録します。

### 8.5 合格条件

- App87・92の既存ファイルが元の順序で残り、追加ファイルのSHA-256と順序が計画どおりであること。
- 両アプリの設定が同一で、`priceUpdate`、`scheduledJob`、`lineAutomation`、`longPickup` が `false` であること。
- 第7.2節のアクセス権の確認に合格すること。
- 初期移行が完了し、第9節の照合で漏れ、重複、保存未完了がないこと。
- 店舗スタッフが連絡を1クリックで登録でき、連絡履歴が1件追加され、App92の対応予定に表示されること。
- 「価格を入力」が表示されず、店舗対応機能によるApp16、19、21、35、97への書き込みがないこと。
- 既存の店舗ポータルと納期カレンダーが従来どおり使えること。

### 8.6 復旧方法

1. 緊急に停止する場合は、App87とApp92から追加した店舗対応のJS 5件とCSS 1件を取り除くか、B直前のバックアップに戻して公開します。設定アプリを編集できる場合は、「お客様対応機能を使用する」を無効にして先に同期を止めることもできます。
2. 利用者に両画面を再読み込みしてもらい、既存の店舗ポータルとカレンダーを確認します。
3. 専用4アプリと作成済みのデータは削除せず、アクセス制限を維持して保存します。
4. 再開時は同じ4アプリを使い、初期移行の状態を確認します。完了済みなら通常の同期で停止期間中の変化を反映します。途中なら第9節の手順で再開します。初期移行状態を手動で「未実施」に戻しません。
5. Aの6アプリは変更しません。

## 9. 初期移行を中断後に再開するときの確認手順

### 9.1 事前確認の件数に含まれないもの

`previewInitial()` は、見積りアプリに既にレコードがある受注を、見積りと価格確認の事前確認件数から除外します。見積りを保存した後、そのタスクを保存する前に中断すると、再開時の画面にはその継続分が表示されません。

実行時の `executeInitial()` は `runSync()` を呼び、現在の対象受注と保存済みの見積り・タスクの両方を処理します。そのため、保存済みの見積りから不足しているタスクが作成されます。画面の事前確認件数が0でも、継続すべき処理が残っている場合があります。

また、出来上がり連絡の事前確認は、その受注に何らかのタスクがあると新規作成件数から除外します。完了判定には、画面の件数だけでなく、以下のレコード単位の照合を使います。

### 9.2 照合表の作成（読み取りのみ）

管理者が、次のデータをGET APIで最後のページまで取得します。`$id > 前回の最後のID order by $id asc limit 500` で繰り返し、500件未満になるまで続けます。標準一覧の表示件数だけで判断しません。取得したデータはリポジトリ外の制限された場所に保存します。

- App16：`customer_code = "A550"` の全受注。
- タスク、見積り：`st_store_code = "A550"` の全レコード。店舗コードが空欄または異なるレコードがないよう、初回と完了時には専用アプリの全件数も確認します。
- 連絡履歴：全レコード。
- 設定：`st_setting_key = "A550"`。

照合表は、次の和集合に含まれる受注を1行ずつ登録します。

1. 最初の移行前に保存した対象受注。
2. 現在、第8.3節の条件に該当する受注。
3. タスクまたは見積りに記録されているすべての `st_order_id`。

各行に、App16のレコード番号とrevision、現在の状態、期待するタスク、保存済みの見積りキー、保存済みのタスクキー、履歴の有無、判定を記録します。

期待するタスクは次のとおりです。

| 対象 | 期待する状態 |
|---|---|
| 現在、出来上がり連絡の条件に該当する受注 | `st_task_type` = 出来上がり連絡のタスクがある。初回のキーは `A550:ready:<受注ID>:1`。再発生時は世代番号が増える |
| 現在、見積りの条件に該当する受注 | 見積りがあり、最新版に対応する見積りタスクがある |
| 現在、価格確認の条件に該当する受注 | 見積りアプリに価格確認があり、最新版に対応する価格確認タスクがある |
| 保存済みの見積りがあり、受注が継続中で顧客も同じ | 最新版の状態が「価格確認中」なら価格確認、「作成中」なら見積り作成、「確定」なら見積り連絡または見積り回答確認、「辞退」で返却確認が「要確認」なら返却確認のタスクがある |
| 納品済、取消 | 未完了のタスクが残っていない。納品済は対応完了、取消は取消 |
| 受注が削除された、またはA550以外に変わった | 管理者の確認対象として記録する |

見積りタスクのキーは `<st_estimate_key>:<タスク種別>` です。最新版は、同じ受注の見積りのうち `st_version` が最大のものです。

### 9.3 再開前

1. エラー内容と発生時刻を記録し、他の利用者がApp87・92を開いていないことを確認します。中断した処理の通信が終了するのを待ちます。
2. 専用4アプリとApp16をバックアップします。
3. 設定アプリで `st_initialized` を確認します。「実施中」なら再開対象です。「完了」なら再実行せず、完了確認へ進みます。
4. 照合表を作成し、各タスクを次の4つに分類します。
   - **保存済み**：タスクと、その `st_last_operation` に対応する履歴があり、`st_pending_operation` が空。
   - **新規**：現在の条件に該当し、見積りもタスクもない。
   - **継続**：見積りまたはタスクの一部が保存されており、対応するタスクや履歴が不足している。
   - **終了・変更**：移行開始後に納品済、取消、顧客変更、条件喪失となったもの。
5. タスクと見積りの `st_pending_operation` が空でないレコードをすべて確認します。画面に「再試行」があれば、管理者が再試行します。管理者確認待ちのものは、受注と関連伝票を確認してから処理します。10分以上経過した保存未完了操作は同期時にも復旧を試みますが、管理者確認待ちのものは自動復旧しません。
6. App87を開き直し、「初期移行の事前確認」を押します。画面の件数を、照合表の新規分と比較します。継続分は別に件数を記録し、画面の件数に含まれていなくても、照合表に残っていることを確認します。
7. 継続分を含む照合表を保存してから、「初期移行を実行」を押します。保存済みの見積りやタスクを削除したり、初期移行状態を手動で書き換えたりしません。

### 9.4 再開後の完了確認

1. 設定の `st_initialized` と `st_estimates_initialized` が両方「完了」で、`st_last_sync_error` が空であることを確認します。
2. App16と専用4アプリを再取得し、最新の受注状態で照合表を作り直します。
3. **最初の対象、再開前の対象、完了時の対象の和集合**について、1受注ずつ、期待するタスクが存在するか、終了・変更の理由が記録されているかを確認します。どちらでもない受注があれば不合格です。
4. タスクの `st_task_key`、見積りの `st_estimate_key`、履歴の `st_history_key` に重複と空欄がないことを確認します。
5. すべてのタスクについて、`st_last_operation` と同じ `st_history_key` の履歴があり、その履歴の `st_task_key` がタスクと一致することを確認します。タスクを参照する履歴についても、参照先のタスクがあることを確認します。
6. タスクと見積りの `st_pending_operation`、`st_sync_error` がすべて空であることを確認します。
7. 再開前に保存済みだったタスクのキー、連絡回数、対応状態が、意図しない変更なく残っていることを確認します。
8. App16の価格、納品、請求、入金が、初期移行によって変更されていないことを確認します。移行中に通常業務で更新された受注は、変更履歴で区別します。
9. App87の「更新」で再同期し、同じデータに対してタスクや履歴が増えないことを確認します。
10. App87の「初期移行・要確認」とApp92の表示を確認します。

照合で不足が見つかった場合は、店舗スタッフへの公開を見送ります。初期移行が「実施中」のままなら、原因を解消して再開します。すでに「完了」になっている場合は、初期移行を再実行できないため、App87の「更新」で通常同期を行い、再照合します。それでも不足する場合は、該当する受注IDを記録して停止し、大原に報告します。

## 10. バックアップとデータ復旧

### 10.1 今回保存したバックアップ

保存先は、リポジトリ外のプロジェクト保存領域です。

`/cursor/stores/bc-cfb640bd-cfab-4134-be21-dd5c4aa1a69a/internal/production-rollout-preparation-20261227/`

| 内容 | 保存したもの |
|---|---|
| `prod/snapshot.json`、`prod/apps/` | 本番19アプリの公開済み設定（カスタマイズ、フィールド、レイアウト、アプリ設定、一覧、プラグイン、アプリ・レコード・フィールドのアクセス権、グラフ、アクション、プロセス管理）と、未公開側の主要設定 |
| `prod/files/` | 本番のJavaScript・CSS。ファイル名はSHA-256 |
| `prod/records/`、`prod/records-manifest.json` | 本番19アプリの全9,357レコード。各アプリの取得件数はkintoneの総件数と一致 |
| `prod/users-groups.json`、`prod/apps.json` | ユーザー、グループ、アプリ一覧 |
| `dev/` | 比較用の開発環境23アプリの設定とカスタマイズ |
| `SHA256SUMS` | 保存ファイルのチェックサム |

保存したカスタマイズファイルを再読み込みし、SHA-256が一致することを確認しました。レコードの圧縮ファイルもすべて読み取れました。

このバックアップには、レコードコメント、変更履歴、添付ファイル本体、プラグイン本体とプラグイン内部設定、通知、Webhook、APIトークンは含まれていません。取得したレコード内の添付ファイルは0件でした。プロセス管理のアクション取得は、使用したエンドポイントが404を返したため取得できていません。各アプリのプロセス管理設定自体は保存しています。

保存領域のファイル権限は、保存時に制限を指定しても、ファイルシステム上では広い権限として表示されます。この保存領域はリポジトリには含まれませんが、導入当日のバックアップは、会社が管理する、管理者だけが閲覧できる保存先にも保管してください。

### 10.2 各段階の直前に行うバックアップ

1. 対象アプリと関連アプリの設定、JavaScript・CSS、読み込み順、適用範囲、アクセス権を取得します。
2. AではApp13、16、19、23、27、30、34、84、95を必須とし、可能なら今回と同じ19アプリを保存します。BではApp16、19、21、35、87、92、96、97と専用4アプリを保存します。CではBと同じ範囲に加え、App16の価格明細を保存します。
3. App16のコメントなど、必要なコメントは別途保存します。
4. 段階ごとに新しいディレクトリを作り、以前のバックアップを上書きしません。
5. 件数、ファイルのSHA-256、圧縮ファイルの展開を確認します。
6. 顧客情報を含むバックアップ、照合表、分析明細は、Gitリポジトリ、PR、公開資料に入れません。

### 10.3 レコードの復旧

1. 該当する段階の機能を停止し、復旧直前の現在データも保存します。
2. バックアップと現在データをレコード番号とrevisionで比較し、復旧が必要なレコードとフィールドを特定します。
3. kintoneの変更履歴で、その後の通常業務による変更を確認します。
4. 大原の承認を得て、対象レコードだけを復旧します。kintoneの変更履歴から戻すか、現在のrevisionを指定して必要なフィールドを更新します。
5. 復旧後に、受注、納品書、請求書、入金、専用4アプリの関連を確認します。

全件の上書き復元は行いません。削除されたレコードを再作成すると新しいレコード番号になり、他アプリからの参照が変わるため、専用アプリと関連レコードを保持する運用とします。今回、本番データを使った復元試験は行っていません。開発環境では、以前にカスタマイズの復旧と再配布を確認しています。

## 11. C：価格入力機能の有効化

### 11.1 反映範囲

Bが合格した後、別の承認を得て、App87とApp92の `store_tasks_config.js` の `FEATURES.priceUpdate` だけを `true` にします。初期移行は再実行しません。App19の納品禁止制御とは独立して判断します。

有効化前に、App97とApp16の入金状態の不一致（残存課題を参照）を店舗スタッフに周知します。価格入力は、関連する納品書、請求書、入金がある受注では制限されます。

### 11.2 合格条件

- App87とApp92の設定ファイルが同一で、Bとの差分が `priceUpdate` のみであること。
- 確認済みの見積り・価格確認タスクで、単価が空欄の加工行にだけ「価格を入力」が表示されること。
- 保存時に、対象の単価と価格未定の状態だけが変わり、既存の単価、確定済みの0円、値引き、他の明細行が保持されること。
- 納品書、請求書、入金がある受注や、同時に更新された受注では、価格が上書きされないこと。
- 価格更新の履歴が1件保存され、保存未完了が残っていないこと。
- 専用4アプリのアクセス権が維持されていること。

### 11.3 復旧方法

1. App87とApp92の設定ファイルを、Bで保存した `priceUpdate: false` の版に戻して公開します。利用者に再読み込みしてもらいます。
2. 保存未完了の価格更新を確認します。価格入力を無効にすると、未適用の価格更新は自動では書き込まれません。管理者が受注、納品書、請求書、入金を確認し、「再確認して復旧」または「確認済みとして終了」を選びます。
3. すでに保存された価格は自動では戻しません。戻す必要がある場合は、価格更新履歴とC直前のバックアップを比較し、その後の変更がないことを確認して、承認を得たレコードだけを復旧します。
4. Bの基本機能は継続して使えます。

## 12. 保留事項と停止点

次の作業は保留します。

- 本番環境への書き込み、設定変更、アプリ作成、JavaScript・CSSの配布
- 本番レコードの変更
- PRのマージ
- 既存機能の追加改修
- 公式LINE自動連携
- 外部定期ジョブ、有料サービスの導入

**ここで停止し、大原の最終承認を待ちます。**

## 付録A：本番のJavaScript・CSSとGitの対応

順序は、各アプリのPC・モバイル、JavaScript・CSSごとの読み込み順です。「PR 22の一致先」は、同じSHA-256のファイルのうち1件です。

| App | 種類 | 順序 | ファイル | SHA-256 | PR 22の一致先 | PR 23に同一ファイル |
|---:|---|---:|---|---|---|---|
| 16 | PC JS | 1 | app_nav_banner_config.js | `0c92d8c91eb3eef1dfd7ae8731d191ae9baf30ac0eb1b5748d75703cc3b12ec9` | `customize/store-tasks/test-env/sources/app16/app_nav_banner_config.js` | あり |
| 16 | PC JS | 2 | app_nav_banner.js | `0ea3819c5e4d759195d95d7b4f359587b6f036a8cde926647f709343f165c3e3` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.js` | あり |
| 16 | PC JS | 3 | saiban.js | `deb27dd9548db07c101fccadc2da53fdc0b5866632ce45745cbfd159f0131ae1` | `customize/store-tasks/test-env/sources/app16/saiban.js` | あり |
| 16 | PC JS | 4 | saiban1.js | `4b1e8dc39867d532bff9d55bbddf06ef418c75c41d69ed8e102bea25e24044da` | `customize/store-tasks/test-env/sources/app16/saiban1.js` | あり |
| 16 | PC JS | 5 | price_master_search11.js | `4aa214d8678f5c9ebabc9578db24392373d8e09a46c22a3034d86c8a91aa5586` | `customize/store-tasks/test-env/sources/app16/price_master_search11.js` | あり |
| 16 | PC JS | 6 | category.js | `a1d5ed1569649080af1548b6a56f943ba3e4c31e7883c6f1a65a815849aabed0` | `customize/store-tasks/test-env/sources/app16/category.js` | あり |
| 16 | PC JS | 7 | order_customer_search.js | `d0249eb6244e482fbd098226344c59e99bea46614b93d5f7cfd473b0df16693e` | `customize/store-tasks/test-env/sources/app16/order_customer_search.js` | あり |
| 16 | PC JS | 8 | store_payment_status.js | `729ce77f8e24c2356a401fa8f77324db786fe58eb3b69f61516fe73c2b6902d0` | `customize/store-tasks/baseline/app92/store_payment_status.js` | あり |
| 16 | PC JS | 9 | store_payment_status_desktop.js | `8db238a951a28f1e8a122bc274e2daa47b2619ff5a7169abd48260a4bd9a7386` | `customize/store-tasks/test-env/sources/app16/store_payment_status_desktop.js` | あり |
| 16 | PC JS | 10 | kana_normalize.js | `b93693d465215d70cbb10a6bb890dded5c3d6874d6c83c0a3156f92d4a093497` | `customize/store-tasks/test-env/sources/app16/kana_normalize.js` | あり |
| 16 | PC JS | 11 | order_client_kana_config.js | `8deaf25bdc18b87b39a6eba810fa1655bed1a91d14749050147cb5dfef137b53` | `customize/store-tasks/test-env/sources/app16/order_client_kana_config.js` | あり |
| 16 | PC JS | 12 | order_client_kana_engine.js | `31e6823f8ffef120d72a4d5d8e97d4ae6df65becba45b8f2a7647dcda5852792` | `customize/store-tasks/test-env/sources/app16/order_client_kana_engine.js` | あり |
| 16 | PC JS | 13 | order_client_kana_desktop.js | `f871b7afb1bc9dbcafa0eefc0eae106f29281d513f098fe0802af246c96e275e` | `customize/store-tasks/test-env/sources/app16/order_client_kana_desktop.js` | あり |
| 16 | PC JS | 14 | price_master_register.js | `6f4ae9660c41ea80c5a055116926e7659752a0fea5ecc85068fe65c09d51f7e6` | `customize/store-tasks/test-env/sources/app16/price_master_register.js` | あり |
| 16 | PC JS | 15 | order_record_form.js | `5b6bf3b80cb70e772e946b595fb0bab770b21ab59b6713cbc2a5f130e7d0e6d1` | `customize/store-tasks/test-env/sources/app16/order_record_form.js` | あり |
| 16 | PC JS | 16 | additional_item_engine.js | `fcb4711aba3231d081faedf31922437f1a83e5ee95e2ecc2c9c70fa1d65b2b18` | `customize/store-tasks/test-env/sources/app16/additional_item_engine.js` | あり |
| 16 | PC JS | 17 | order_price_unconfirmed_clear.js | `26390b1119bfa19b7ec2026358d836b0643a9de6c79aff734fe4095a7d995dac` | `customize/store-tasks/test-env/sources/app16/order_price_unconfirmed_clear.js` | あり |
| 16 | PC JS | 18 | schedule_customer.js | `e77897bf72ebbffca252da46632153f0d0a6d4c7b5210ce7a8487ac0eb5739f8` | `customize/store-tasks/test-env/sources/app16/schedule_customer.js` | あり |
| 16 | PC JS | 19 | order_pcm_config.js | `896ea894f544dea3cada4568c19b55b9f975d5e63a7e386af439dd2f5e153896` | `customize/store-tasks/test-env/sources/app16/order_pcm_config.js` | あり |
| 16 | PC JS | 20 | order_pcm_engine.js | `ee6b710dbe666f711482aba9183ba624d68aa1a4a3954f6c8f468edf31bc16d8` | `customize/store-tasks/test-env/sources/app16/order_pcm_engine.js` | あり |
| 16 | PC JS | 21 | order_pcm_desktop.js | `90ccf5887e3e0492a5b84fa5a1017354aa5d3cc70bbae2ff79f7fc7a640c1e76` | `customize/store-tasks/test-env/sources/app16/order_pcm_desktop.js` | あり |
| 16 | PC CSS | 1 | app_nav_banner.css | `ac04c2b87278d6b48c1b5fa0813932027b55720b0c225370590e1cd7a6781b6b` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.css` | あり |
| 16 | PC CSS | 2 | order_record_form.css | `5e2a96a84be9d0335f21ce88c0e718bf273f683294bcdb63a24840f1c812d207` | `customize/store-tasks/test-env/sources/app16/order_record_form.css` | あり |
| 16 | PC CSS | 3 | order_pcm.css | `021ea5caba3ef2640822817bf97cfa5a29f5cb8746888c81797c2e7ab15326dd` | `customize/store-tasks/test-env/sources/app16/order_pcm.css` | あり |
| 16 | PC CSS | 4 | order_client_kana.css | `2a4caf7f17739caf2b12602c19b7c1931698fd8b1f9e908d21e2b79a85b12c59` | `customize/store-tasks/test-env/sources/app16/order_client_kana.css` | あり |
| 16 | PC CSS | 5 | store_payment_status.css | `7170da3eacc7984733fc9ab9dfcf5c1a6482e765224ba2cbfc7de7d932f36f94` | `customize/store-tasks/test-env/sources/app16/store_payment_status.css` | あり |
| 19 | PC JS | 1 | app_nav_banner_config.js | `0c92d8c91eb3eef1dfd7ae8731d191ae9baf30ac0eb1b5748d75703cc3b12ec9` | `customize/store-tasks/test-env/sources/app16/app_nav_banner_config.js` | あり |
| 19 | PC JS | 2 | app_nav_banner.js | `0ea3819c5e4d759195d95d7b4f359587b6f036a8cde926647f709343f165c3e3` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.js` | あり |
| 19 | PC JS | 3 | internal_ops_config.js | `ab0cf1b9fc8cb2f73e2900640fd4f1be0e5d5760b7d5bd2ba29583cee8b62312` | `customize/store-tasks/test-env/sources/app19/internal_ops_config.js` | あり |
| 19 | PC JS | 4 | complete_register_engine.js | `8b2de0ba662eb22a98b2e2926f01cb0040f32c7518504a9e0348219ca2e6d471` | `customize/store-tasks/test-env/sources/app19/complete_register_engine.js` | あり |
| 19 | PC JS | 5 | delivery_completion_guard.js | `6b134d7a4c333c1e97c82cc304766b7eed5abb1acc10194a32e4393c3b299b0b` | `customize/store-tasks/test-env/sources/app19/delivery_completion_guard.js` | あり |
| 19 | PC JS | 6 | store_delivery_pcm.js | `314d153056346c050649e399ae5dc4d3461f7819c3b941f407f5d2703ff68345` | `customize/store-tasks/test-env/sources/app19/store_delivery_pcm.js` | あり |
| 19 | PC JS | 7 | barcode_delivery.js | `7d8702f03bbff7570ac82f42ed1f85d68dc26ceb09751374c263667f0af11f6e` | `customize/store-tasks/test-env/sources/app19/barcode_delivery.js` | あり |
| 19 | PC JS | 8 | store_pickup_shared.js | `1fb0492eff43086424493f02dc0b9085557a71e852f950bc6aa479963ed04afc` | `customize/store-tasks/test-env/sources/app19/store_pickup_shared.js` | あり |
| 19 | PC JS | 9 | delivery_complete_sync.js | `2ad7594e17c9f5c64b16338a0d1970cc15c16969117c8a7da6b49d9fcf441cc1` | `customize/store-tasks/test-env/sources/app19/delivery_complete_sync.js` | あり |
| 19 | PC JS | 10 | delivery_a550_edit_guard.js | `7aebe5917054a0bc032eb50fa1941509934a692f76bb14ea6c90c232ca1cf7d4` | `customize/store-tasks/test-env/sources/app19/delivery_a550_edit_guard.js` | あり |
| 19 | PC JS | 11 | price_master_register.js | `b782e3be9cc1bee82359902dc2d24aa51fc185e90b5fca286e1fc1bc21c258f4` | `customize/store-tasks/test-env/sources/app19/price_master_register.js` | あり |
| 19 | PC JS | 12 | delivery_additional_item_guard.js | `23ddc85dc61c630905bde7f4913eb6a269c84e8d62e1b9bb6f7600169d52a392` | `customize/store-tasks/test-env/sources/app19/delivery_additional_item_guard.js` | あり |
| 19 | PC JS | 13 | additional_item_engine.js | `a5553fe7172bb17301dd0c6feb5d0b69c0893372b2343e254906201be8df1079` | `customize/store-tasks/test-env/sources/app19/additional_item_engine.js` | あり |
| 19 | PC CSS | 1 | app_nav_banner.css | `ac04c2b87278d6b48c1b5fa0813932027b55720b0c225370590e1cd7a6781b6b` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.css` | あり |
| 21 | PC JS | 1 | payment_create.js | `4bb35136858da532ac179e717783958ec735dabad56ff4cf37ef6fc6ed02c0f5` | `customize/store-tasks/test-env/sources/app21/payment_create.js` | なし |
| 21 | PC JS | 2 | payment_desktop.js | `a3bc51a2cef6a86f0d1787086c5ae6e6278e5a5cf79ee911a6065c29a9f39229` | `customize/store-tasks/test-env/sources/app21/payment_desktop.js` | なし |
| 21 | モバイル JS | 1 | payment_create.js | `4bb35136858da532ac179e717783958ec735dabad56ff4cf37ef6fc6ed02c0f5` | `customize/store-tasks/test-env/sources/app21/payment_create.js` | なし |
| 21 | モバイル JS | 2 | payment_desktop.js | `a3bc51a2cef6a86f0d1787086c5ae6e6278e5a5cf79ee911a6065c29a9f39229` | `customize/store-tasks/test-env/sources/app21/payment_desktop.js` | なし |
| 27 | PC JS | 1 | app_nav_banner_config.js | `0c92d8c91eb3eef1dfd7ae8731d191ae9baf30ac0eb1b5748d75703cc3b12ec9` | `customize/store-tasks/test-env/sources/app16/app_nav_banner_config.js` | あり |
| 27 | PC JS | 2 | app_nav_banner.js | `0ea3819c5e4d759195d95d7b4f359587b6f036a8cde926647f709343f165c3e3` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.js` | あり |
| 27 | PC JS | 3 | gaityuusyuko.js | `3a15de3c23a7b4eabcf36fab1d39935f6e8648d2cf892877787f07efb000f1a1` | `customize/store-tasks/test-env/sources/app27/gaityuusyuko.js` | あり |
| 27 | PC JS | 4 | additional_item_engine.js | `a5553fe7172bb17301dd0c6feb5d0b69c0893372b2343e254906201be8df1079` | `customize/store-tasks/test-env/sources/app19/additional_item_engine.js` | あり |
| 27 | PC JS | 5 | outsource_additional_item_sync.js | `39c847880a5e5f46ca0b6d47c856e4bec6cd7b6d081364d9d8ec3c46ed02039a` | `customize/store-tasks/test-env/sources/app27/outsource_additional_item_sync.js` | あり |
| 27 | PC CSS | 1 | app_nav_banner.css | `ac04c2b87278d6b48c1b5fa0813932027b55720b0c225370590e1cd7a6781b6b` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.css` | あり |
| 27 | モバイル JS | 1 | gaityuusyuko.js | `3a15de3c23a7b4eabcf36fab1d39935f6e8648d2cf892877787f07efb000f1a1` | `customize/store-tasks/test-env/sources/app27/gaityuusyuko.js` | あり |
| 30 | PC JS | 1 | app_nav_banner_config.js | `0c92d8c91eb3eef1dfd7ae8731d191ae9baf30ac0eb1b5748d75703cc3b12ec9` | `customize/store-tasks/test-env/sources/app16/app_nav_banner_config.js` | あり |
| 30 | PC JS | 2 | app_nav_banner.js | `0ea3819c5e4d759195d95d7b4f359587b6f036a8cde926647f709343f165c3e3` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.js` | あり |
| 30 | PC JS | 3 | work_status_labels.js | `1297f0ab44971551f9b2d0731b5849c7fe133a1f0ab723870d4db07c50c909c0` | `customize/store-tasks/baseline/app87/work_status_labels.js` | あり |
| 30 | PC JS | 4 | internal_ops_config.js | `ab0cf1b9fc8cb2f73e2900640fd4f1be0e5d5760b7d5bd2ba29583cee8b62312` | `customize/store-tasks/test-env/sources/app19/internal_ops_config.js` | あり |
| 30 | PC JS | 5 | barcode_batch_core.js | `f25f7c259a28ba9718d052e167b83cbc9b25725766b1e251ceae61e1aa789250` | `customize/store-tasks/test-env/sources/app30/barcode_batch_core.js` | あり |
| 30 | PC JS | 6 | barcode_batch_ui.js | `510645dd5181b2ec1998226fbf73479c0a334f1b54e2ed579859124c0f32fba4` | `customize/store-tasks/test-env/sources/app30/barcode_batch_ui.js` | あり |
| 30 | PC JS | 7 | complete_register_engine.js | `8b2de0ba662eb22a98b2e2926f01cb0040f32c7518504a9e0348219ca2e6d471` | `customize/store-tasks/test-env/sources/app19/complete_register_engine.js` | あり |
| 30 | PC JS | 8 | complete_register_desktop.js | `2d1f8a58de566e171f9bc8c12343323ce4c24c4614b09ff63c14194208970cfa` | `customize/store-tasks/test-env/sources/app30/complete_register_desktop.js` | あり |
| 30 | PC CSS | 1 | app_nav_banner.css | `ac04c2b87278d6b48c1b5fa0813932027b55720b0c225370590e1cd7a6781b6b` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.css` | あり |
| 34 | PC JS | 1 | app_nav_banner_config.js | `0c92d8c91eb3eef1dfd7ae8731d191ae9baf30ac0eb1b5748d75703cc3b12ec9` | `customize/store-tasks/test-env/sources/app16/app_nav_banner_config.js` | あり |
| 34 | PC JS | 2 | app_nav_banner.js | `0ea3819c5e4d759195d95d7b4f359587b6f036a8cde926647f709343f165c3e3` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.js` | あり |
| 34 | PC JS | 3 | internal_ops_config.js | `ab0cf1b9fc8cb2f73e2900640fd4f1be0e5d5760b7d5bd2ba29583cee8b62312` | `customize/store-tasks/test-env/sources/app19/internal_ops_config.js` | あり |
| 34 | PC JS | 4 | store_pickup_shared.js | `1fb0492eff43086424493f02dc0b9085557a71e852f950bc6aa479963ed04afc` | `customize/store-tasks/test-env/sources/app19/store_pickup_shared.js` | あり |
| 34 | PC JS | 5 | barcode_batch_core.js | `f25f7c259a28ba9718d052e167b83cbc9b25725766b1e251ceae61e1aa789250` | `customize/store-tasks/test-env/sources/app30/barcode_batch_core.js` | あり |
| 34 | PC JS | 6 | barcode_batch_ui.js | `510645dd5181b2ec1998226fbf73479c0a334f1b54e2ed579859124c0f32fba4` | `customize/store-tasks/test-env/sources/app30/barcode_batch_ui.js` | あり |
| 34 | PC JS | 7 | location_inbound_engine.js | `4286bea7ec6ffd90c907aae5a14407e60ee86d9d3d24e3093cd33b6510c00112` | `customize/store-tasks/test-env/sources/app34/location_inbound_engine.js` | あり |
| 34 | PC JS | 8 | location_inbound_desktop.js | `7bab43a796cb497a2a2a75188f75c0091a0e1805a4a4fb71770b7632d0b0d386` | `customize/store-tasks/test-env/sources/app34/location_inbound_desktop.js` | あり |
| 34 | PC CSS | 1 | app_nav_banner.css | `ac04c2b87278d6b48c1b5fa0813932027b55720b0c225370590e1cd7a6781b6b` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.css` | あり |
| 35 | PC JS | 1 | app_nav_banner_config.js | `0c92d8c91eb3eef1dfd7ae8731d191ae9baf30ac0eb1b5748d75703cc3b12ec9` | `customize/store-tasks/test-env/sources/app16/app_nav_banner_config.js` | あり |
| 35 | PC JS | 2 | app_nav_banner.js | `0ea3819c5e4d759195d95d7b4f359587b6f036a8cde926647f709343f165c3e3` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.js` | あり |
| 35 | PC JS | 3 | payment_create.js | `1d25c99d968a0ba326d04ce6acebaa7b1f6f396bf2dbaa0940b5a71e382ca5db` | `customize/store-tasks/test-env/sources/app35/payment_create.js` | なし |
| 35 | PC JS | 4 | invoice_balance_desktop.js | `0cc78725100363a55cb06139659ee25996895c40fe354bf75f411db1c2908faa` | `customize/store-tasks/test-env/sources/app35/invoice_balance_desktop.js` | なし |
| 35 | PC CSS | 1 | app_nav_banner.css | `ac04c2b87278d6b48c1b5fa0813932027b55720b0c225370590e1cd7a6781b6b` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.css` | あり |
| 35 | モバイル JS | 1 | payment_create.js | `1d25c99d968a0ba326d04ce6acebaa7b1f6f396bf2dbaa0940b5a71e382ca5db` | `customize/store-tasks/test-env/sources/app35/payment_create.js` | なし |
| 35 | モバイル JS | 2 | invoice_balance_desktop.js | `0cc78725100363a55cb06139659ee25996895c40fe354bf75f411db1c2908faa` | `customize/store-tasks/test-env/sources/app35/invoice_balance_desktop.js` | なし |
| 84 | PC JS | 1 | app_nav_banner_config.js | `0c92d8c91eb3eef1dfd7ae8731d191ae9baf30ac0eb1b5748d75703cc3b12ec9` | `customize/store-tasks/test-env/sources/app16/app_nav_banner_config.js` | あり |
| 84 | PC JS | 2 | app_nav_banner.js | `0ea3819c5e4d759195d95d7b4f359587b6f036a8cde926647f709343f165c3e3` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.js` | あり |
| 84 | PC JS | 3 | work_status_labels.js | `1297f0ab44971551f9b2d0731b5849c7fe133a1f0ab723870d4db07c50c909c0` | `customize/store-tasks/baseline/app87/work_status_labels.js` | あり |
| 84 | PC JS | 4 | internal_ops_config.js | `ab0cf1b9fc8cb2f73e2900640fd4f1be0e5d5760b7d5bd2ba29583cee8b62312` | `customize/store-tasks/test-env/sources/app19/internal_ops_config.js` | あり |
| 84 | PC JS | 5 | barcode_batch_core.js | `f25f7c259a28ba9718d052e167b83cbc9b25725766b1e251ceae61e1aa789250` | `customize/store-tasks/test-env/sources/app30/barcode_batch_core.js` | あり |
| 84 | PC JS | 6 | barcode_batch_ui.js | `510645dd5181b2ec1998226fbf73479c0a334f1b54e2ed579859124c0f32fba4` | `customize/store-tasks/test-env/sources/app30/barcode_batch_ui.js` | あり |
| 84 | PC JS | 7 | internal_work_engine.js | `54f0303df4e194564b8b6965cb22ecddcc5dac5bae078793ddc4360135e81a15` | `customize/store-tasks/test-env/sources/app84/internal_work_engine.js` | あり |
| 84 | PC JS | 8 | internal_work_desktop.js | `4fb13de6e20abda0b3df97c54541809a85ee4aad14f5ac7029a2ceb539b739eb` | `customize/store-tasks/test-env/sources/app84/internal_work_desktop.js` | あり |
| 84 | PC CSS | 1 | app_nav_banner.css | `ac04c2b87278d6b48c1b5fa0813932027b55720b0c225370590e1cd7a6781b6b` | `customize/store-tasks/test-env/sources/app16/app_nav_banner.css` | あり |
| 87 | PC JS | 1 | work_status_labels.js | `1297f0ab44971551f9b2d0731b5849c7fe133a1f0ab723870d4db07c50c909c0` | `customize/store-tasks/baseline/app87/work_status_labels.js` | あり |
| 87 | PC JS | 2 | hub_nav_config.js | `6c8dae2303b96c007cdc612d4f659b6536bcbefb4fa3d01cf5c864103d2e7cff` | `customize/store-tasks/baseline/app87/hub_nav_config.js` | あり |
| 87 | PC JS | 3 | hub_nav.js | `32716570d5b40141a6149d37e69d07eeebb5da0115ed65f0f0923ea06fd84b16` | `customize/store-tasks/baseline/app87/hub_nav.js` | あり |
| 87 | PC JS | 4 | floor_portal_config.js | `bc61fe148ba35374650d10c6299bcacb05f5a761b40342cb67a99c536fd6733f` | `customize/store-tasks/baseline/app87/floor_portal_config.js` | あり |
| 87 | PC JS | 5 | floor_portal_engine.js | `6d5403a72dfd64c52bb7e69119a99db56e050f5dd5ae4afaddd5b5961cd8f4f6` | `customize/store-tasks/baseline/app87/floor_portal_engine.js` | あり |
| 87 | PC JS | 6 | floor_portal_desktop.js | `272bca951591b00481789d45066b7f9dae344ce6438d494793d32a8e8f0c7573` | `customize/store-tasks/baseline/app87/floor_portal_desktop.js` | あり |
| 87 | PC CSS | 1 | hub_nav.css | `41c8fcd989fcf2b94cdc4e854d4794d3bc89c4783d2735046390379e1782fe1d` | `customize/store-tasks/baseline/app87/hub_nav.css` | あり |
| 87 | PC CSS | 2 | floor_portal.css | `b50dbbc3a8cdf6058da750156d26a89700237654f9dd3d0cc0b7eb787b9d05f2` | `customize/store-tasks/baseline/app87/floor_portal.css` | あり |
| 92 | PC JS | 1 | store_payment_status.js | `729ce77f8e24c2356a401fa8f77324db786fe58eb3b69f61516fe73c2b6902d0` | `customize/store-tasks/baseline/app92/store_payment_status.js` | あり |
| 92 | PC JS | 2 | store_deadline_config.js | `f88be3c6febaa2e01d3f8116a5b1628966fff8850d537f9d68448f124ae82119` | `customize/store-tasks/baseline/app92/store_deadline_config.js` | なし |
| 92 | PC JS | 3 | store_deadline_engine.js | `710b07986ad7a1eac72bde9151d0436f5d734e0c05bdd4f96930d072d5d997a2` | `customize/store-tasks/baseline/app92/store_deadline_engine.js` | なし |
| 92 | PC JS | 4 | store_payment_config.js | `c6f6c0d87baf4c7e9dea13fc690414fc89a319e3587a24f48946ff3ad5827981` | `customize/store-tasks/baseline/app92/store_payment_config.js` | あり |
| 92 | PC JS | 5 | store_payment_engine.js | `0b3cde1c1156ae5c8c58aad77693e5b57a29c28a058b62a24d4c2136681204f7` | `customize/store-tasks/baseline/app92/store_payment_engine.js` | あり |
| 92 | PC JS | 6 | store_pickup_shared.js | `282396adc43460edf5c39777b315b3430b84d3c8956d808cb5e646bd9bc76438` | `customize/store-tasks/baseline/app92/store_pickup_shared.js` | あり |
| 92 | PC JS | 7 | store_pickup_api.js | `690363557ba600241dfb26926271e9ca96b789a1fc4f5ffada599a1682d79760` | `customize/store-tasks/baseline/app92/store_pickup_api.js` | あり |
| 92 | PC JS | 8 | store_deadline_desktop.js | `a7f4980a6908b7eb49a6d7cc6715bbe0cfbe5db84409f4ea89cde0bf0d6223ea` | `customize/store-tasks/baseline/app92/store_deadline_desktop.js` | なし |
| 92 | PC JS | 9 | store_deadline_pickup.js | `356b6d5b66a7061d79914158415895004fe23538c58dbaeff7dd2f3fc47eedef` | `customize/store-tasks/baseline/app92/store_deadline_pickup.js` | あり |
| 92 | PC CSS | 1 | store_deadline.css | `0ec609eaf5640dba1a2c2bf8f572980b51bbcf5a0798749fd6c9d4105dbecf2d` | `customize/store-tasks/baseline/app92/store_deadline.css` | なし |
| 96 | PC JS | 1 | pcm_config.js | `4ce3813cc0b403990694b2746075a62ea8c95a4e285d82ee43c4c08339193723` | `customize/store-tasks/test-env/sources/app96/pcm_config.js` | あり |
| 96 | PC JS | 2 | pcm_numbering.js | `2bc99f58c0ee33c7977ae64aa35795705042fb42a907fe28dd70bc8984f3a234` | `customize/store-tasks/test-env/sources/app96/pcm_numbering.js` | あり |
| 96 | PC JS | 3 | pcm_engine.js | `421176ebb0cd0f651ddbf0d677793ada7efd310e55817b2b53de20e22fb55d83` | `customize/store-tasks/test-env/sources/app96/pcm_engine.js` | あり |
| 96 | PC JS | 4 | pcm_measure_engine.js | `f9c5d30adae127a1f928893fb45e36cb7cd1857ad0c9f40c05413abd4ef30646` | `customize/store-tasks/test-env/sources/app96/pcm_measure_engine.js` | あり |
| 96 | PC JS | 5 | pcm_desktop.js | `b0538f42cf30d51528184818c70f59c247ba6d7844a3743213d3fdf6991c52cd` | `customize/store-tasks/test-env/sources/app96/pcm_desktop.js` | あり |
| 96 | PC JS | 6 | pcm_order_history.js | `0f2a95465c91949bae28c274a0d4c8a540a554e40e1d263602a19fefd44ab469` | `customize/store-tasks/test-env/sources/app96/pcm_order_history.js` | あり |
| 96 | PC JS | 7 | pcm_measure_panel.js | `4dfa1b451bae0c182a073faeee170ed0b7da8d58a5a10187927fcb6734f9727e` | `customize/store-tasks/test-env/sources/app96/pcm_measure_panel.js` | あり |
| 96 | PC CSS | 1 | pcm.css | `67161ca7bc6273a50d81e633a5e998e56ad262fc9c97bc4175175cc07ce0e440` | `customize/store-tasks/test-env/sources/app96/pcm.css` | あり |
| 97 | PC JS | 1 | store_payment_config.js | `8a059e2351db5a29e2783c37f0bbc8cac7502bdc64f967ca6039e711eb7bbad4` | `customize/store-tasks/test-env/sources/app97/store_payment_config.js` | あり |
| 97 | PC JS | 2 | store_payment_engine.js | `a9552107f664fdd7589dbff4fd8b09f388402305b23cdd407e732bc9b0a141a0` | `customize/store-tasks/test-env/sources/app97/store_payment_engine.js` | あり |
| 97 | PC JS | 3 | store_payment_numbering.js | `c4e767c908edfcc2178de1e1d78ad9ca41e0bdb5315031250ef0ce47582a4832` | `customize/store-tasks/test-env/sources/app97/store_payment_numbering.js` | あり |
| 97 | PC JS | 4 | store_pickup_shared.js | `1fb0492eff43086424493f02dc0b9085557a71e852f950bc6aa479963ed04afc` | `customize/store-tasks/test-env/sources/app19/store_pickup_shared.js` | あり |
| 97 | PC JS | 5 | store_pickup_api.js | `29b45d6ec7897c097b0deb327061fb4d319a00e98a0a358cc2705ed2eff1e081` | `customize/store-tasks/test-env/sources/app97/store_pickup_api.js` | あり |
| 97 | PC JS | 6 | store_payment_api.js | `a1beb792e5eeae2911e7bb2909578af8642da234b61af4e7e4c9ebbdc44e3c38` | `customize/store-tasks/test-env/sources/app97/store_payment_api.js` | あり |
| 97 | PC JS | 7 | store_payment_desktop.js | `c3ef4fd127ee84db91130b8b5049456884f951ec314942d689f9cd3f85a0ebf7` | `customize/store-tasks/test-env/sources/app97/store_payment_desktop.js` | あり |
| 97 | PC JS | 8 | store_payment_ui.js | `a8cd57c1966742deb0a4a4fb9f192cd7597f518bb76469fbf4d3b60a63e28462` | `customize/store-tasks/test-env/sources/app97/store_payment_ui.js` | あり |
| 97 | PC CSS | 1 | store_payment.css | `5bbeae800623e030cce10d2c829c40323b84ad529ff9d40961c507a4a66340fa` | `customize/store-tasks/test-env/sources/app97/store_payment.css` | あり |

## 付録B：専用4アプリのフィールド

#### A550 店舗対応タスク（`tasks`、31項目）

| フィールドコード | 種類 | 表示名 | 必須・重複禁止 |
|---|---|---|---|
| `st_task_key` | SINGLE_LINE_TEXT | タスク一意キー | はい |
| `st_store_code` | SINGLE_LINE_TEXT | 店舗コード |  |
| `st_order_id` | SINGLE_LINE_TEXT | 受注レコードID |  |
| `st_manage_no` | SINGLE_LINE_TEXT | 管理番号 |  |
| `st_personal_customer_id` | SINGLE_LINE_TEXT | 個人顧客ID |  |
| `st_delivery_id` | SINGLE_LINE_TEXT | 納品書レコードID |  |
| `st_task_type` | SINGLE_LINE_TEXT | タスク種別 |  |
| `st_generation` | NUMBER | 発生世代 |  |
| `st_parent_task_key` | SINGLE_LINE_TEXT | 元タスクキー |  |
| `st_status` | SINGLE_LINE_TEXT | 対応状態 |  |
| `st_created_at` | DATETIME | 発生日時 |  |
| `st_initial_due` | DATE | 初回期限 |  |
| `st_due_date` | DATE | 対応予定日 |  |
| `st_due_rule` | SINGLE_LINE_TEXT | 期限計算ルール |  |
| `st_assignee` | USER_SELECT | 担当者 |  |
| `st_last_result` | SINGLE_LINE_TEXT | 最終連絡結果 |  |
| `st_last_attempt_at` | DATETIME | 最終連絡日時 |  |
| `st_attempt_count` | NUMBER | 連絡回数 |  |
| `st_hold_type` | SINGLE_LINE_TEXT | 保留種別 |  |
| `st_hold_reason` | SINGLE_LINE_TEXT | 保留理由 |  |
| `st_closed_at` | DATETIME | 終了日時 |  |
| `st_closed_by` | USER_SELECT | 終了担当者 |  |
| `st_close_reason` | SINGLE_LINE_TEXT | 終了理由 |  |
| `st_origin` | SINGLE_LINE_TEXT | 発生区分 |  |
| `st_condition_lost` | SINGLE_LINE_TEXT | 連絡後の条件喪失 |  |
| `st_pending_operation` | SINGLE_LINE_TEXT | 保存未完了操作ID |  |
| `st_pending_data` | MULTI_LINE_TEXT | 保存未完了データ |  |
| `st_last_operation` | SINGLE_LINE_TEXT | 最終操作履歴キー |  |
| `st_sync_status` | SINGLE_LINE_TEXT | 同期状態 |  |
| `st_sync_error` | MULTI_LINE_TEXT | 同期エラー |  |
| `st_estimate_key` | SINGLE_LINE_TEXT | 見積りキー |  |

#### A550 店舗連絡履歴（`history`、19項目）

| フィールドコード | 種類 | 表示名 | 必須・重複禁止 |
|---|---|---|---|
| `st_history_key` | SINGLE_LINE_TEXT | 履歴一意キー | はい |
| `st_operation_id` | SINGLE_LINE_TEXT | 操作ID |  |
| `st_task_key` | SINGLE_LINE_TEXT | タスク一意キー |  |
| `st_order_id` | SINGLE_LINE_TEXT | 受注レコードID |  |
| `st_manage_no` | SINGLE_LINE_TEXT | 管理番号 |  |
| `st_personal_customer_id` | SINGLE_LINE_TEXT | 個人顧客ID |  |
| `st_snapshot` | MULTI_LINE_TEXT | 記録時点の受注内容 |  |
| `st_action` | SINGLE_LINE_TEXT | 操作 |  |
| `st_method` | SINGLE_LINE_TEXT | 連絡方法 |  |
| `st_result` | SINGLE_LINE_TEXT | 結果 |  |
| `st_performed_at` | DATETIME | 操作日時 |  |
| `st_operator` | USER_SELECT | 操作者 |  |
| `st_attempt_no` | NUMBER | 連絡回数 |  |
| `st_before` | MULTI_LINE_TEXT | 変更前 |  |
| `st_after` | MULTI_LINE_TEXT | 変更後 |  |
| `st_next_due` | DATE | 次回対応予定日 |  |
| `st_note` | MULTI_LINE_TEXT | 備考 |  |
| `st_corrects_key` | SINGLE_LINE_TEXT | 訂正対象履歴キー |  |
| `st_customer_answer` | MULTI_LINE_TEXT | 顧客回答 |  |

#### A550 店舗見積り（`estimates`、24項目）

| フィールドコード | 種類 | 表示名 | 必須・重複禁止 |
|---|---|---|---|
| `st_estimate_key` | SINGLE_LINE_TEXT | 見積り一意キー | はい |
| `st_store_code` | SINGLE_LINE_TEXT | 店舗コード |  |
| `st_order_id` | SINGLE_LINE_TEXT | 受注レコードID |  |
| `st_manage_no` | SINGLE_LINE_TEXT | 管理番号 |  |
| `st_personal_customer_id` | SINGLE_LINE_TEXT | 個人顧客ID |  |
| `st_version` | NUMBER | 見積り版 |  |
| `st_status` | SINGLE_LINE_TEXT | 見積り状態 |  |
| `st_snapshot` | MULTI_LINE_TEXT | 見積り内容 |  |
| `st_amount_ex` | NUMBER | 税抜金額 |  |
| `st_amount_inc` | NUMBER | 税込金額 |  |
| `st_confirmed_at` | DATETIME | 確定日時 |  |
| `st_answer` | SINGLE_LINE_TEXT | 顧客回答 |  |
| `st_answered_at` | DATETIME | 回答日時 |  |
| `st_previous_key` | SINGLE_LINE_TEXT | 前版キー |  |
| `st_kind` | SINGLE_LINE_TEXT | 区分（見積り・価格確認） |  |
| `st_detection` | MULTI_LINE_TEXT | 検出理由 |  |
| `st_initial_snapshot` | MULTI_LINE_TEXT | 検出時の内容 |  |
| `st_confirmed_by` | USER_SELECT | 確定担当者 |  |
| `st_confirm_method` | SINGLE_LINE_TEXT | 確定方法 |  |
| `st_return_status` | SINGLE_LINE_TEXT | 返却確認状態 |  |
| `st_pending_operation` | SINGLE_LINE_TEXT | 保存未完了操作ID |  |
| `st_pending_data` | MULTI_LINE_TEXT | 保存未完了データ |  |
| `st_origin` | SINGLE_LINE_TEXT | 発生区分 |  |
| `st_initial_result` | SINGLE_LINE_TEXT | 導入前の対応状況 |  |

#### A550 店舗対応設定（`settings`、7項目）

| フィールドコード | 種類 | 表示名 | 必須・重複禁止 |
|---|---|---|---|
| `st_setting_key` | SINGLE_LINE_TEXT | 設定一意キー | はい |
| `st_settings_json` | MULTI_LINE_TEXT | 店舗対応設定 |  |
| `st_start_at` | DATETIME | 初期移行開始日時 |  |
| `st_initialized` | SINGLE_LINE_TEXT | 初期移行状態 |  |
| `st_last_sync_at` | DATETIME | 最終正常同期日時 |  |
| `st_last_sync_error` | MULTI_LINE_TEXT | 最終同期エラー |  |
| `st_estimates_initialized` | SINGLE_LINE_TEXT | 見積りの初期移行状態 |  |

