# A550 店舗対応タスク管理（非本番開発版）

App87（店舗ポータル）とApp92（店舗納期カレンダー）に追加する機能です。既定では無効で、本番ホストでは動作しません。

## ローカル検証

```sh
node --test tests/store-tasks/*.test.js
node tests/store-tasks/local_server.js
```

http://localhost:8787/k/87/ を開きます。架空データだけを使い、外部のkintoneには接続しません。「見積りデータを表示」で見積りと価格入力の架空データを表示できます。

Chromeを `--remote-debugging-port=9222` で起動している場合、別のターミナルで次を実行できます。

```sh
node tests/store-tasks/browser_test.mjs
node tests/store-tasks/browser_estimates_test.mjs
node tests/store-tasks/browser_performance_test.mjs
node tests/store-tasks/browser_stage3_test.mjs
node tests/store-tasks/browser_measure_test.mjs
```

価格入力から見積り確定までのローカル測定：

```sh
node tests/store-tasks/measure_price.js --out /tmp/price-measurement.json
```

見積りと価格入力は、非本番用の設定でのみ有効です。価格更新の本番有効化には別途承認が必要です。

## 非本番kintoneでの準備

1. `schema.json` の4アプリを非本番環境に作成します。`node customize/store-tasks/export_schema.js` でフィールド追加API用の定義を出力できます。このコマンドは通信しません。
2. `node customize/store-tasks/export_schema.js initial-settings <管理者のログイン名>` で設定レコードの初期値を出力し、設定アプリに登録します。
3. `store_tasks_config.js` に検証環境のアプリIDとホストを設定し、`ENABLED` を `true` にします。
4. App87とApp92の既存JavaScriptの後に、次の順で追加します。
   - `store_tasks_config.js`
   - `store_tasks_engine.js`
   - `store_tasks_estimates.js`
   - `store_tasks_api.js`
   - `store_tasks_ui.js`
5. `store_tasks.css` を追加します。
6. 管理者がApp87で初期移行を事前確認し、実行します。

`baseline/` は2026-12-27に取得した本番のApp87・App92のコピーで、ローカル検証に使います。再配布・再反映する必要はありません。`deferred/` は保留機能であり、読み込み対象に含めません。

## 初期移行と価格更新の復旧

初期移行時に存在する商品の見積りと価格確認は、「初期移行・要確認」に登録します。「過去の対応を確認」で、受注の備考、関連伝票、入金、対応履歴、受注コメントを確認し、導入前の対応状況を登録します。確認前の商品は自動確定しません。

価格更新の復旧時は、最新の単価、関連伝票、入金状況（App21の法人入金を含む）を再確認します。安全性を確認できない場合は管理者の確認待ちにし、自動復旧を止めます。管理者は最新情報を確認して再復旧するか、受注を変更せずに保存未完了を終了できます。

## 再利用できる検証環境

REST APIによる検証アプリの構築、アプリID対応表、架空の試験データ、検証手順は `test-env/README.md` を参照してください。
