---
cursor:
  subagentId: "bc-2549b6d9-528f-52af-9059-0107edb40cf1"
---

# A550 開発環境の構築手順（再利用用）

2026-12-27（日本時間）。開発環境 `https://yiuhe8puze3j.cybozu.com/` に23アプリを構築し、再利用した際の手順です。今後、別の開発環境を作る場合や、この環境で追加のアプリ・機能を検証する場合に使用します。検証結果は [開発環境の検証結果](store-task-management-development-verification.md) に記録しています。

## 1. 対象と前提

- 書き込み先は、承認された開発環境だけです。本番 `o5nppg7kb4ly.cybozu.com` への書き込み、設定変更、配布は行いません。
- 使用するデータは架空のデータだけです。
- 現在の23アプリは、標準16アプリにApp95、App30、App34、App84、App23、App26、App27を追加したものです。
- 今回はスペースを使わずに作成しました。
- Node.js 22以上を使います。以下のコマンドはリポジトリのルートで実行します。
- 詳細なオプションは [構築ツールの説明](../customize/store-tasks/test-env/README.md) を参照してください。

## 2. ログインと準備

1. Chromeを `--remote-debugging-port=9222` で起動します。
2. 利用者自身がChromeで開発環境にログインします。パスワード、Cookie、認証トークンをチャットやファイルに記載しません。
3. 開発環境のポータルを開いたままにします。
4. ブラウザのホスト名が開発環境と一致し、ログインユーザーが表示されることを確認します。

```sh
T=customize/store-tasks/test-env/browser-cli.js
TEST_HOST=yiuhe8puze3j.cybozu.com
STATE=/tmp/a550-dev/state
run() { node "$T" "$@" --apply --host "$TEST_HOST" --confirm-host "$TEST_HOST" --state-dir "$STATE"; }

node "$T" list
node "$T" build --include 95,30,34,84,23,26,27 --without-space
node --test tests/store-tasks/*.test.js
```

`--apply` を付けないコマンドは、通信せずに実行内容を表示します。`browser-cli.js` はログイン済みブラウザ内で通信し、書き込み時にブラウザ内のリクエストトークンを付けます。別の認証方法を使う場合は、`cli.js` と環境変数を使用できます。

新しい環境を作る場合は、新しい `STATE` ディレクトリを指定します。既存環境を再利用する場合は、保存しておいた状態ファイルを同じディレクトリに戻します。

## 既存の23アプリを再利用する手順

既存の開発環境では、アプリを作り直さずに次の手順で更新します。

1. 開発ホストが `yiuhe8puze3j.cybozu.com` であることを確認し、保存しておいた状態ファイルを `STATE` に戻します。
2. テストと対応表の確認を行います。

```sh
node --test tests/store-tasks/*.test.js
run verify
```

3. 性能を比較する場合は、更新前に同じ操作を測定します。新規受注を使う場合は、更新前後で同じ件数・同じ内容の架空受注を別の管理番号で用意します。
4. 権限を確認します。`--apply` なしで予定を表示できます。

```sh
node "$T" permissions --state-dir "$STATE"
run permissions
```

5. 店舗対応だけを更新する場合は、App87とApp92へ配布します。

```sh
node "$T" generate --stage price --apps 87,92 --state-dir "$STATE"
run deploy --stage price --apps 87,92
```

開発環境を既存システム改善の作業と共有しているため、店舗対応の更新ではApp16・19・23・27・30・34・84へ配布しません。

6. 画面を再読み込みし、App87とApp92で確認します。App92は `?storeTasks=1` を付けると「対応予定」が開きます。
7. 終了後、状態ファイルと権限のバックアップを保存領域へコピーします。

既存環境では、初期移行を再実行しません。`seed` は既存レコードを上書きしませんが、再利用時に初期データが不要であれば実行を省略できます。削除を禁止したタスク、連絡履歴、見積りは、試験後も残ります。次の試験では新しい管理番号の架空データを追加してください。

## 権限の設定

`permissions` は、23アプリが対応表に記録された開発アプリであることを確認してから、アクセス権を設定します。変更前の権限は `STATE/permissions-backup-<日時>.json` に保存されます。公開済みの権限と未反映の権限が異なる場合は、上書きせずに停止します。

| アプリ | 一般ユーザー（Everyone） | 削除 |
|---|---|---|
| タスク、見積り | 閲覧、追加、編集 | 管理者を含む全員に許可しない |
| 連絡履歴 | 閲覧、追加 | 管理者を含む全員に許可しない |
| 設定 | 閲覧 | 作成者のみ |
| App16、19、27、96、97 | 閲覧、追加、編集 | 作成者のみ |
| App95 | 閲覧、編集 | 作成者のみ |
| App30、34、84 | 閲覧、追加 | 作成者のみ |
| マスタ、App87、App92、App21、App35 | 閲覧 | 作成者のみ |

管理者のアプリ管理権限は維持します。手動で個別ユーザーの権限を追加した後に `permissions` を再実行すると、そのユーザーの削除権限も上の規則に合わせて変更されます。

複数ユーザーの試験では、開発環境に管理者、店舗スタッフ2人、権限のないユーザーを用意し、店舗対応設定の管理者・スタッフに登録します。別々のブラウザプロファイルでログインし、閲覧、連絡、価格入力、同時操作、削除を確認します。同じユーザーの2画面による試験は、別ユーザーによる試験の代わりにはなりません。

## 3. アプリとレイアウトの作成

```sh
run build --include 95,30,34,84,23,26,27 --without-space
run verify
run layout
run permissions
```

`build` は参照先のアプリから順に作成し、`mapping.json` と `mapping.md` に元アプリと開発アプリの対応を保存します。途中で停止した場合は、原因を解消して同じ `STATE` で再実行します。作成済みのアプリは対応表から再利用されます。

`layout` は、App16・19・30・34・84に既存JavaScriptが表示場所として使うスペース要素を追加します。

確認項目：

- 23アプリすべてが `verified` になっている。
- 開発アプリIDに重複がない。
- ルックアップと関連レコード一覧の参照先が、すべて開発環境の対象アプリになっている。
- タスク、履歴、見積りの一意キーが重複禁止になっている。

## 4. 既存機能の配布と初期データ

```sh
node "$T" generate --stage existing --regression --state-dir "$STATE"
run deploy --stage existing
run seed --phase initial --date 2026-12-27
```

生成時に、JavaScript内のアプリIDとリンクが対応表に従って変換されます。作成していないアプリへの参照は0になります。生成ファイルの先頭には、開発ホストと対象アプリ以外への通信を止めるファイルを配置します。

既存機能だけの状態で、App87、App92、App16、App19、App27、App96、App30、App34、App84を開き、表示と通信先を確認します。表示時間とAPI回数も記録しておくと、新機能を追加した後と比較できます。

## 5. 新機能の配布と初期移行

```sh
node "$T" generate --stage estimates --state-dir "$STATE"
run deploy --stage estimates
```

管理者が開発用App87を開き、初期移行を事前確認して実行します。「初期移行・要確認」で既存の商品を確認します。

```sh
run seed --phase post
```

App87を開き直し、移行後に追加した受注からタスクが自動生成されることを確認します。

```sh
node "$T" generate --stage price --state-dir "$STATE"
run deploy --stage price
run verify
```

`generate --stage price` は既定でApp87とApp92だけを生成します。他のアプリの既存カスタマイズは、最初に配布した内容が残ります。

## 6. 検証と終了時の確認

1. 見積りの検出、価格入力、確定、連絡、再連絡、承認、辞退、訂正、顧客変更を画面から操作します。
2. 通信を遮断し、保存失敗時に完了扱いにならず、再試行で重複なく復旧することを確認します。
3. 既存の受注編集、納品、引き取り、顧客採番、作業登録、App27の外注出庫を確認します。App27は画面からルックアップを実行して登録します。App23とApp26のコードは重複禁止ではないため、REST APIからの登録では `GAIA_LO03` になることがあります。
4. App87とApp92で、初回表示までの時間、バックグラウンド同期が終わるまでの時間、API回数を測定します。500件を超えるデータと、120秒ごとの自動同期も確認します。
5. 権限試験で変更した設定を元に戻します。タスク、連絡履歴、見積りの削除が拒否されることを確認します。
6. タスク、履歴、見積りの重複と、保存未完了のレコードが残っていないことを確認します。
7. 結果、未実施の項目、確認用URLをMarkdownで保存します。

新機能を止める場合：

```sh
node "$T" generate --stage disabled --state-dir "$STATE"
run deploy --stage disabled
```

## 7. 状態ファイルの保管と再利用

次のファイルを環境ごとに保管します。認証情報は含まれません。

| ファイル | 内容 |
|---|---|
| `mapping.json`、`mapping.md` | 開発ホスト、環境識別子、アプリIDの対応 |
| `seed-state.json` | 登録済み架空データと基準日 |
| `customization-state.json` | 配布したJavaScript・CSSの記録。不明なカスタマイズの上書きを防ぐために使用 |
| `permissions-backup-*.json` | 権限変更前のアクセス権。開発環境でのみ、必要に応じて復元に使用 |

今回の状態ファイルは、プロジェクトの保存領域 `internal/a550-development-environment-state/` に保管しました。再利用するときは、これらをローカルの `STATE` ディレクトリへコピーし、`run verify` を実行します。生成ファイルは `generate` で再作成できます。

## 8. 将来アプリを追加する場合

1. 追加するアプリと、そのルックアップ先を確認し、対象範囲の承認を得ます。
2. フィールド定義が `fields.json` になければ、`extract` で保存済みメタデータから抽出します。本番レコードや個人情報を含めないでください。
3. JavaScript・CSSが必要な場合は、個人情報や秘密情報を除いたファイルを `sources/` に保存し、`customizations.json` に読み込み順とSHA-256を登録します。
4. アプリIDの変換結果を確認します。新しい書き方のアプリID参照がある場合は、`rewrite.js` の対応を確認します。
5. 既存の `STATE` を使って、追加するアプリを指定して `build` を実行します。
6. 操作画面にスペース要素が必要なら、`layout.js` に追加して `layout` を実行します。
7. アプリを追加すると通信制限ファイルに含まれるアプリ一覧も変わるため、既存アプリも含めて再生成し、全対象へ再配布します。

```sh
node "$T" generate --stage price --regression --state-dir "$STATE"
run deploy --stage price
run verify
```

## 9. 今回発生した構築上の問題と対処

| 問題 | 原因と対処 |
|---|---|
| 最初の作成で `CB_CS01` | ブラウザセッションからの書き込みにリクエストトークンが必要でした。`browser-cli.js` でブラウザ内から付与するようにしました。この失敗ではアプリは作成されていません |
| App16のルックアップ検証で停止 | kintoneが返す `fieldMappings` の順序が定義と異なりました。順序に依存せず内容を比較するように修正し、続きから作成しました |
| 法人入金の登録で `GAIA_LO03` | App21のルックアップ先であるApp35の `invoice_no` に重複禁止が必要でした。開発環境と検証用定義だけで重複禁止に変更し、データ登録を再開しました |
| 価格入力画面が開かない | kintoneでは、テーブル内の数値フィールドに `=` を使えません。App97の `order_record_id` の検索を `in` に変更しました |

## 10. アプリID対応表

| 元アプリ | 開発App ID | 開発アプリ名 | JavaScript | 確認用URL |
|---|---:|---|---|---|
| App8 | 1 | 検証_App8_90_顧客マスタ [1cf91c06] | なし | [開発アプリ1](https://yiuhe8puze3j.cybozu.com/k/1/) |
| App11 | 2 | 検証_App11_93_着物種類マスタ [1cf91c06] | なし | [開発アプリ2](https://yiuhe8puze3j.cybozu.com/k/2/) |
| App13 | 3 | 検証_App13_92_商品マスタ [1cf91c06] | なし | [開発アプリ3](https://yiuhe8puze3j.cybozu.com/k/3/) |
| App96 | 4 | 検証_App96_個人顧客マスタ [1cf91c06] | あり | [開発アプリ4](https://yiuhe8puze3j.cybozu.com/k/4/) |
| App87 | 5 | 検証_App87_店舗ポータル [1cf91c06] | あり | [開発アプリ5](https://yiuhe8puze3j.cybozu.com/k/5/) |
| App92 | 6 | 検証_App92_店舗納期カレンダー [1cf91c06] | あり | [開発アプリ6](https://yiuhe8puze3j.cybozu.com/k/6/) |
| 専用 tasks | 7 | 検証_tasks_A550 店舗対応タスク [1cf91c06] | なし | [開発アプリ7](https://yiuhe8puze3j.cybozu.com/k/7/) |
| 専用 history | 8 | 検証_history_A550 店舗連絡履歴 [1cf91c06] | なし | [開発アプリ8](https://yiuhe8puze3j.cybozu.com/k/8/) |
| 専用 estimates | 9 | 検証_estimates_A550 店舗見積り [1cf91c06] | なし | [開発アプリ9](https://yiuhe8puze3j.cybozu.com/k/9/) |
| 専用 settings | 10 | 検証_settings_A550 店舗対応設定 [1cf91c06] | なし | [開発アプリ10](https://yiuhe8puze3j.cybozu.com/k/10/) |
| App14 | 11 | 検証_App14_91_価格マスタ [1cf91c06] | なし | [開発アプリ11](https://yiuhe8puze3j.cybozu.com/k/11/) |
| App16 | 12 | 検証_App16_01_受注明細管理 [1cf91c06] | あり | [開発アプリ12](https://yiuhe8puze3j.cybozu.com/k/12/) |
| App19 | 13 | 検証_App19_09_納品書作成 [1cf91c06] | あり | [開発アプリ13](https://yiuhe8puze3j.cybozu.com/k/13/) |
| App35 | 14 | 検証_App35_10_請求書作成 [1cf91c06] | あり | [開発アプリ14](https://yiuhe8puze3j.cybozu.com/k/14/) |
| App97 | 15 | 検証_App97_店舗入金管理 [1cf91c06] | あり | [開発アプリ15](https://yiuhe8puze3j.cybozu.com/k/15/) |
| App21 | 16 | 検証_App21_11_入金管理 [1cf91c06] | あり | [開発アプリ16](https://yiuhe8puze3j.cybozu.com/k/16/) |
| App95 | 17 | 検証_App95_個人顧客ID採番 [1cf91c06] | なし | [開発アプリ17](https://yiuhe8puze3j.cybozu.com/k/17/) |
| App30 | 18 | 検証_App30_06_仕上げ完了登録 [1cf91c06] | あり | [開発アプリ18](https://yiuhe8puze3j.cybozu.com/k/18/edit) |
| App34 | 19 | 検証_App34_07_社内入庫登録 [1cf91c06] | あり | [開発アプリ19](https://yiuhe8puze3j.cybozu.com/k/19/edit) |
| App84 | 20 | 検証_App84_08_社内作業登録 [1cf91c06] | あり | [開発アプリ20](https://yiuhe8puze3j.cybozu.com/k/20/edit) |
| App23 | 21 | 検証_App23_95_外注加工マスタ [1cf91c06] | なし | [開発アプリ21](https://yiuhe8puze3j.cybozu.com/k/21/) |
| App26 | 22 | 検証_App26_94_外注先マスタ [1cf91c06] | なし | [開発アプリ22](https://yiuhe8puze3j.cybozu.com/k/22/) |
| App27 | 23 | 検証_App27_02_外注出庫 [1cf91c06] | あり | [開発アプリ23](https://yiuhe8puze3j.cybozu.com/k/23/) |
