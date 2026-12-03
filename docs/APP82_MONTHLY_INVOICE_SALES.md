# App82 月別請求売上（運用）

**Version**: 1.0.1（エンジン） / ダッシュボード **1.8.0**  
**状態**: **本番 App82 反映済み**（revision 24 / 2026-12-03 JST）。App35 ボタンは未反映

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
| 発行済み | `invoice_status` = `請求済`（legacy `確定` は分類のみ。クエリには載せない） |
| 取得クエリ | App35 本番選択肢のみ: `請求済` / `未請求` / `取消`（`確定`/`作成中` は GAIA_IQ10 のため除外） |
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

※ 本番ドロップダウンに `確定` / `作成中` は無い。エンジンは legacy ラベルを分類では扱うが、records クエリには載せない（1.0.1）。

## 本番デプロイ結果（2026-12-03 JST）

| 項目 | 結果 |
|------|------|
| App82 customize revision | **24** |
| ダッシュボード | 1.8.0（タブ: 日次 / 経営月次 / 月別請求売上） |
| エンジン | 1.0.1 |
| 2026-11 | 43件 / 税抜 4,510,840 / 得意先 40 / reconcile OK |
| 暦年累計（〜11） | 20,230,395 |
| 売上行（請求済相当） | 165 |
| 要確認 | 77 |
| 日次・経営月次 | 動作維持確認 |

デプロイ: `node scripts/_app82_invoice_sales_v180_prod_deploy.js`（CDP）

## 非対象

- 請求発行・入金・売掛ロジックの変更  
- App8 / 16 / 19 の変更  
- App35「売上一覧」ボタン（保留）  

