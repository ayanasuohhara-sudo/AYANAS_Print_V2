# 外注・和裁士出庫伝票 発行元表記（Print v152）

## 変更
- 外注出庫伝票／和裁士出庫伝票の各シート下部（バーコード下）に **株式会社ayanasu** を追加
- 対象: `js/templates/outsource_outbound_slip_shared.js`（共通）
- CSS: `.order-detail-company`

## 本番
| 項目 | 値 |
| --- | --- |
| プラグイン | AYANAS Print **v152**（pack 済） |
| 反映 | コード反映後、kintone プラグイン Import が必要（本セッションではログイン未実施の場合あり） |
| ローカル検証 | 左右両面に「株式会社ayanasu」が出ること確認 |
