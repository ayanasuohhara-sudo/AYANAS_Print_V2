# App82 月別請求売上（運用）

**Version**: 1.0.0（エンジン） / ダッシュボード **1.8.0**  
**状態**: ローカル実装・単体テスト済。**本番 App82 デプロイは別承認後**

## 使い方（デプロイ後）

1. App82 業務ダッシュボードを開く  
2. タブ **月別請求売上**  
3. 対象年月を選び「表示更新」  
4. 得意先行クリックで推移・請求書明細  
5. CSV で得意先別一覧を出力  

## 集計ルール（確定）

| 項目 | 内容 |
|------|------|
| データ元 | App35 |
| 発行済み | `invoice_status` = `請求済` / legacy `確定` |
| 集計月 | `billing_to` の YYYY-MM |
| 売上 | `subtotal`（税抜）。`carry_over` / `payment_amount` は含めない |
| 年間累計 | **暦年**（1月〜選択月） |
| 直近12か月 | サマリーとは別に推移チャート表示 |
| A550 | 集計対象 |
| 開始残高 | 備考に開始残高 → **売上除外**（要確認） |
| 同一顧客・同一期間の別請求 | **すべて計上** |
| 再発行 | 備考に `再発行元:請求番号` 等があり新旧判定できる旧票のみ除外。判定不能は要確認（売上は維持） |
| `invoice_amount`≠`total` | 要確認表示。**売上からは除外しない** |
| `billing_to` 空 | 月推定せず要確認 |

## ファイル

| ファイル | 役割 |
|----------|------|
| `customize/business_dashboard_invoice_sales_engine.js` | 集計 |
| `customize/business_dashboard_config.js` | 1.8.0 UI 文言 |
| `customize/business_dashboard_desktop.js` | 第3タブ UI |
| `customize/business_dashboard.css` | スタイル |

App82 JS 登録順（案）: … `business_dashboard_monthly_engine.js` → **`business_dashboard_invoice_sales_engine.js`** → `business_dashboard_money.js` → `business_dashboard_desktop.js`

## テスト

```bash
node scripts/test_business_dashboard_invoice_sales.js
node scripts/test_business_dashboard_monthly.js
```

## 本番 App35 `invoice_status` 読取調査（2026-12-03）

設定変更なし。form fields 読取のみ。

| 選択肢 |
|--------|
| 未請求 |
| 請求済 |
| 取消 |

※ 本番ドロップダウンに `確定` / `作成中` は無い。エンジンは legacy `確定` と未確定ラベルも安全側で扱う。

## 非対象

- 請求発行・入金・売掛ロジックの変更  
- App8 / 16 / 19 の変更  
- App35「売上一覧」ボタン（保留）  
- **本番 App82 デプロイ**（別承認後）  
