# App35 売上一覧（請求済・対象期間・取引先）

**Version**: 1.0.0  
**対象**: 請求書作成 App 35  
**性質**: 読取専用集計（レコード更新なし）

## 何をするか

一覧画面の **売上一覧** ボタンから、請求書発行済み（`invoice_status = 請求済`、legacy `確定` 含む）を集計する。

1. **月次**: `closing_ym`（請求締年月）で束ねる  
2. **対象期間**: `billing_from` ～ `billing_to` ごとに区分  
3. **取引先**: 期間をクリックすると取引先別、さらに請求書明細へドリルダウン  
4. タブ **取引先別** で取引先 → 対象期間の順にも見られる

## 金額の正

入金 V2 と同じ。

- `invoice_amount ≠ 0` → `invoice_amount`
- 否则 → `total`
- 表示補助: `subtotal` / `tax`

取消・未請求は集計しない。

## ファイル

| ファイル | 役割 |
|---------|------|
| `customize/invoice_sales.js` | 集計ロジック（`InvoiceSales`） |
| `customize/invoice_sales_desktop.js` | 一覧 UI |

App35 デスクトップ JS の読み込み順（末尾追記）:

1. …既存…
2. `payment_create.js`（任意。あれば `getBillingTarget` を再利用）
3. `invoice_sales.js`
4. `invoice_sales_desktop.js`

## デプロイ

```bash
CDP_PORT=9399 node scripts/_app35_invoice_sales_prod_deploy.js
```

本番ログイン済みの CDP Chrome（既定 `:9399`）が必要。

## テスト

```bash
node scripts/test_invoice_sales.js
```

## 非対象

- 納品ベース売上（App19）
- 入金・売掛残高（App21）
- 和裁士支払（App75）
