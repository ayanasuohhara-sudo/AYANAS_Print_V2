# 和裁士支払明細：入庫済を取込対象に変更

実施日: **2026-12-01**（Asia/Tokyo）

## 変更内容
- 支払明細作成（`wasai_payment_create.js`）の対象行状態に **`入庫済`** を追加
- 従来どおり **`検品OK` / `支払対象`** も対象
- **除外維持**: `再加工` / `保留` / `検品NG`、`billing_status ≠ 未計上`、支払明細番号あり、入庫日が対象月外、`出庫中`

## 反映
| アプリ | ファイル | 内容 |
| --- | --- | --- |
| App75 | `wasai_config.js` / `wasai_payment_create.js` / `wasai_payment_desktop.js` | 抽出条件変更 |
| App74 | `wasai_inspection.js` | UI注記を「入庫済・検品OK・支払対象が支払明細の対象」に更新 |

## 検証
- `node scripts/test_wasai_payment_payable.js`
- 本番 App74 突合: 2026-10/11 で入庫済込みの作成候補が増えること（読取確認）

## 関連
- 事前調査: `docs/WASAI_PAYMENT_INBOUND_GAP_INVESTIGATION.md`
