# App82 月別請求売上 — 調査結果・設計案（承認待ち）

**Version**: 0.1（調査・設計のみ。**実装しない**）  
**作成**: 2026-12-03（Asia/Tokyo）  
**ホスト**: App82 業務ダッシュボード  
**データ元**: App35 請求書作成（読取専用）

---

## 0. 結論（先に）

| 項目 | 結論 |
|------|------|
| 実装可否 | **可**（既存 App82 の第3タブ＋専用エンジンで追加） |
| 既存破壊 | App35 発行／受注／納品／入金 JS・フィールドは **変更しない** |
| 金額の正 | **`subtotal`（税抜）**。`carry_over` / `payment_amount` は売上に含めない |
| 集計月 | **`billing_to` の年月**（複数月またぎも終了月に計上） |
| 発行済み | `invoice_status ∈ {請求済, 確定}`。**取消・未請求・作成中は除外** |
| `billing_to` 未設定 | **月を推定しない**。「要確認」に分離 |
| 本番フィールド一覧 | CDP 未ログインのため **リポジトリ＋入金V2定数で確定**。実装前に form API で再照合推奨 |

関連 WIP: `customize/invoice_sales.js`（App35 一覧ボタン案）は **締年月＋税込請求額** 基準で、本仕様と不一致。本設計採用時は **App82 側を正**とし、App35 ボタン案は仕様揃え or 見送りを承認で決める。

---

## 第1段階：調査結果

### 1. App35 フィールドコード一覧（売上集計に必要な範囲）

出典: `docs/INVOICE_APP.md` / `docs/03_FieldDictionary.md` / `js/record.js` / `customize/payment_create.js`

#### ヘッダー（売上・期間・状態）

| 表示名 | コード | 型 | 集計での扱い |
|--------|--------|----|--------------|
| レコード番号 | `$id` | システム | 重複キー・明細リンク |
| 請求番号 | `invoice_no` | 文字列 | 業務キー・二重計上防止の主キー |
| 請求日 | `invoice_date` | 日付 | 表示・重複時の優先判定に使用可 |
| 締日 | `closing_date` | ドロップダウン | **締日別売上** |
| 請求先コード | `customer_code` | ルックアップ | **得意先キー** |
| 請求先名 | `customer_name` | 文字列 | 表示（合算キーには使わない） |
| 請求状態 | `invoice_status` | ドロップダウン | 発行済み判定 |
| 確定日時 / 確定者 | `confirmed_at` / `confirmed_by` | 日時/文字列 | 参考 |
| 前回請求残高 | `carry_over` | 数値 | **売上に含めない** |
| 今回請求額 | `invoice_amount` | 数値 | **税込の回収対象**（本売上KPIの主指標ではない） |
| 請求後残高 | `balance` | 数値 | 売上に含めない |
| 請求締年月 | `closing_ym` | 文字列 YYYY-MM | 表示補助。**集計月の正ではない** |
| 請求対象期間開始 | `billing_from` | 日付 | 期間表示・重複キー補助 |
| 請求対象期間終了 | `billing_to` | 日付 | **集計月 = この日の YYYY-MM** |
| 税抜合計 | `subtotal` | 数値 | **今回売上額（税抜）＝本KPIの正** |
| 消費税 | `tax` | 数値 | 税額表示 |
| 税込合計 | `total` | 数値 | 税込売上表示（検算用） |
| 入金金額 | `payment_amount` | 数値 | **売上に含めない** |
| 値引・調整等 | `discount_amount` / `adjustment_amount` | 数値 | 売上に含めない（印刷ヘッダ参照） |
| 点数 / 数量 | `item_count` / `qty_total` | 数値 | 任意表示 |
| 備考 | `remarks` | 複数行 | 開始残高 `[開始残高]` 判定に利用可 |

#### 入金・売掛連携（売上KPI外）

`payment_due_date`, `payment_date`, `payment_balance`, `payment_status`, `payment_note`, `accounts_receivable`, `overdue_days`, `collection_status`, `last_payment_date`

#### 明細サブテーブル `invoice_detail`

`delivery_no`, `delivery_date`, `manage_no`, `client_name`, `kimono_type`, `kimono_spec`, `item_name`, `qty`, `unit_price`, `amount`, `slip_no`, `in_charge`

> 月次売上の金額は **ヘッダ `subtotal`/`tax`/`total`** を正とする（明細再合計は検算オプション）。

---

### 2. 請求対象期間フィールド

| 役割 | コード |
|------|--------|
| 開始 | `billing_from` |
| 終了 | `billing_to` |

`closing_ym` は請求処理の締年月ラベル。10/20/月末などでは `billing_to` と同一月になることが多いが、**本仕様の集計月は `billing_to` のみ**。

---

### 3. 今回売上・税・税込

| 意味 | コード | 備考 |
|------|--------|------|
| 今回売上額（税抜） | **`subtotal`** | 明細 `amount` 合計。仕様どおり売上正 |
| 消費税 | **`tax`** | 通常 `round(subtotal×0.10)` |
| 税込合計 | **`total`** | `subtotal + tax` |
| 今回請求額（税込・回収） | `invoice_amount` | 入金V2の `getBillingTarget` はこちら優先。**売掛・回収用** |

**設計ルール**: 月別請求売上では  
- 税抜 = Σ `subtotal`  
- 税 = Σ `tax`  
- 税込 = Σ `total`（または税抜+税の検算）  
`invoice_amount` と `total` が食い違うレコードは「要確認」フラグ候補。

---

### 4. 発行済み・取消・再発行の管理

| 状態 | 実運用（入金 V2 正） | 旧ドキュメント表記 |
|------|---------------------|-------------------|
| 未確定 | `未請求` / `作成中` | 作成中 |
| 発行済み | **`請求済`**（legacy **`確定`** も請求済扱い） | 確定 |
| 取消 | **`取消`** | 取消 |

出典: `payment_create.js`  
`BILLED_INVOICE_STATUSES = ['請求済','確定']`  
未確定: `作成中` / `未請求`

**再発行**: 専用ステータス／フィールドは **無し**。運用想定は「旧票を取消 → 新 `invoice_no` で再作成」。  
二重計上防止は次節。

開始残高請求: 備考 `[開始残高]` 等（Invoice プラグイン）。**売上に含めるか要承認**（推奨: 除外し「開始残高」別枠）。

---

### 5. 同一得意先・同一対象期間の重複可能性

| リスク | 内容 |
|--------|------|
| 正常 | 同一顧客でも締日違いで期間が異なれば複数枚あり得る |
| 異常候補 | 同一 `customer_code` + 同一 `billing_from`/`billing_to` で **請求済が複数** |
| 再集計 | 取消せず再作成すると二重 |
| 業務キー | `invoice_no` は採番一意が前提 |

**推奨除外ルール（承認事項）**

1. `invoice_status` が取消・未請求・作成中 → 除外  
2. 集計キーは **`invoice_no`（なければ `$id`）で1回だけ**  
3. 同一顧客・同一期間に有効票が複数 → **最新 `invoice_date`（同日なら `$id` 大）を採用**し、他は「重複候補」一覧に出す（件数・金額に入れない）  
4. `billing_to` 空 → 月次合計に入れず「要確認」

---

### 6. App82 の現在の集計方法と画面構成

**本番 JS 順（v1.7.2）**

1. `business_dashboard_config.js`  
2. `ar_config.js`  
3. `payment_create.js`  
4. `ar_engine.js`  
5. `business_dashboard_engine.js`（日次: 受注16・納品19 等）  
6. `business_dashboard_monthly_engine.js`（経営月次: **受注日・枚数中心**）  
7. `business_dashboard_money.js`（④お金: App35請求済×App21入金＝**売掛**）  
8. `business_dashboard_desktop.js` + `business_dashboard.css`

**画面タブ**

| タブ | 内容 | 請求売上との関係 |
|------|------|------------------|
| 日次 | 受注・納品・物流・売掛 | ④は売掛。請求月次売上ではない |
| 経営月次 | 8月起算12か月・仕立て枚数・受注減少 | **受注ベース**。請求売上なし |

経営月次は `order_date` / App16。本機能は別KPIとして **第3タブ「月別請求売上」** を推奨（経営月次の数字と混同しない）。

---

### 7. App35 閲覧権限と API 取得範囲

| 項目 | 内容 |
|------|------|
| 取得方法 | ログインユーザーの `kintone.api`（既存 App82 と同じ） |
| ページング | `limit 500` + `offset` ループ（`ar_engine` / monthly_engine と同型） |
| 権限不足 | App35 閲覧なし → API エラー。UI で権限メッセージ |
| レコード範囲 | ユーザーが閲覧可能な請求書のみ（アプリ権限・レコード権限に従う） |
| ゲスト | 想定外。社内ユーザー前提 |

---

### 8. 確定後の金額変更可能性

| 項目 | 調査結果 |
|------|----------|
| 請求済ロック | 入金V2／リポジトリ上、**請求済で金額フィールドを自動ロックする処理は見当たらない** |
| 入金同期 | App21 保存で `payment_*` / 売掛系は更新され得る（売上 `subtotal` とは別） |
| 手修正 | 管理者が `subtotal`/`tax`/`total`/`invoice_amount` を編集し得る |
| 本設計 | **都度ライブ集計**（スナップショットAppは作らない）。過去月も最新レコード値で動く |

スナップショット固定が必要なら別フェーズ（新規Appまたは月次バッチ）。

---

## 第2段階：設計案

### A. 画面

App82 にメインタブ **「月別請求売上」** を追加。

#### A-1. 月次サマリー（選択年月）

- 対象年月（`billing_to` 基準）  
- 税抜売上高 / 消費税額 / 税込売上高 / 請求件数  
- 要確認件数（`billing_to` 欠落・金額不整合・重複候補）  
- 直近12か月売上推移（税抜）  
- 締日別売上（`closing_date`）

#### A-2. 得意先別売上一覧（追加指示反映）

| 列 | 定義 |
|----|------|
| 得意先コード | `customer_code` |
| 得意先名 | 当該月の最新票の `customer_name`（キーはコード） |
| 当月税抜 | 当月 Σ `subtotal` |
| 前月税抜 | 前月同コード |
| 前年同月税抜 | 12か月前同コード |
| 前月比・前年同月比 | 金額差と率（前月0は「—」） |
| 年間累計 | 会計年定義は承認事項（案: 選択月を含む直近12か月 or 暦年1–12 or 経営月次の8–7） |
| 請求書件数 | 当月採用件数 |
| 売上構成比 | 当月税抜 / 当月全体税抜 |

操作: 年月選択、コード・名検索、金額順／コード順、行選択で月別推移＋対象請求書一覧、CSV。

**A550**: 集計対象に **含める**（除外しない）。

#### A-3. 検算

画面フッタ:  
`得意先別税抜合計 === 月次税抜合計`  
不一致時は赤表示（実装バグ or 要確認漏れ）。

---

### B. 集計ロジック（疑似）

```
records = App35 where invoice_status in ("請求済","確定")
          // ページング全件。取消・未請求・作成中はクエリ除外

for each record:
  if opening_balance and EXCLUDE_OPENING: → bucket "開始残高" (非売上)
  if billing_to empty: → bucket "要確認"
  else sales_ym = billing_to[0:7]
  amount_ex = Number(subtotal)
  tax = Number(tax); total = Number(total)
  // carry_over / payment_amount は加算しない

dedupe by invoice_no (unique)
if multiple active same (customer_code, billing_from, billing_to):
  keep newest; others → 重複候補

aggregate by sales_ym, by customer_code, by closing_date
```

API クエリ例（概念）:

```
invoice_status in ("請求済","確定")
  and billing_to >= "2025-01-01"
  and billing_to <= "2026-12-31"
order by billing_to asc, invoice_no asc
```

（要確認票は `billing_to` 空のため別クエリ or 広め取得後フィルタ）

---

### C. 既存機能への影響

| 対象 | 影響 |
|------|------|
| App35 請求発行・確定・印刷 | **なし**（読取のみ） |
| App16/19/21 | **なし** |
| App82 日次・経営月次・④売掛 | **なし**（タブ追加。既存エンジン非改変が原則） |
| App35 フィールド | **追加・削除・変更なし** |
| 既存 `invoice_sales.js`（未デプロイ） | 本仕様と不一致。**統合 or 破棄を承認で決定** |

---

### D. 変更対象ファイル（実装時・案）

| ファイル | 変更内容 |
|----------|----------|
| **新** `customize/business_dashboard_invoice_sales_engine.js` | 取得・重複除外・月次/得意先/締日集計 |
| `customize/business_dashboard_config.js` | タブラベル・列名・注記・年間定義定数。VERSION 上げ |
| `customize/business_dashboard_desktop.js` | 第3タブ UI・検索ソート・明細・CSV |
| `customize/business_dashboard.css` | タブ／表スタイル |
| **新** `scripts/test_business_dashboard_invoice_sales.js` | 単体テスト（ページング・重複・検算） |
| **新** `docs/APP82_MONTHLY_INVOICE_SALES.md` | 運用手順（実装後） |
| App82 カスタマイズ登録 | 新 JS を `monthly_engine` と `desktop` の間（または money の前）に追加 |

**触らない**

- `payment_create.js` / `invoice_balance_desktop.js` / Invoice プラグイン  
- App8/16/19 フィールド・採番 JS  
- `ar_engine.js`（売掛ロジック流用は「請求済取得」の参考に留める。売上金額は `subtotal` 専用）

---

### E. 承認が必要な判断事項

1. **年間累計**の年度定義（直近12か月 / 暦年 / 8月起算）  
2. **開始残高請求**を売上から除外するか  
3. 同一顧客・同一期間の複数請求済の採用ルール（最新1件でよいか）  
4. App35 の未デプロイ「売上一覧」ボタンを本仕様に合わせて残すか、App82 のみにするか  
5. `invoice_amount ≠ total` を要確認にするか（推奨: する）  
6. 本番 form の `invoice_status` 選択肢をログイン後に再確認してよいか（必須）

---

## 実装しないこと（本フェーズ）

- App82 / App35 へのデプロイ  
- エンジン・UI コードの本実装  
- フィールド追加・削除  

承認後に第3段階へ進む。

---

## 付録: 先行 WIP との差分

| 項目 | `invoice_sales.js`（先行） | 本設計 |
|------|---------------------------|--------|
| 配置 | App35 一覧ボタン | **App82 ダッシュボード** |
| 集計月 | `closing_ym` | **`billing_to` 年月** |
| 金額 | `invoice_amount \|\| total`（税込寄り） | **`subtotal`（税抜）** |
| `billing_to` 空 | closing_ym 等へフォールバック | **要確認（推定しない）** |
| 得意先比較 | 期間内のみ | 前月・前年同月・構成比・CSV |
