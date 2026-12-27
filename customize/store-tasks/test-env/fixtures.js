'use strict';

// すべて架空のデータ。本番レコードは使用しない。
const ref = (key) => ({ $record: key });
const day = (offset = 0) => ({ $day: offset });
const user = () => ({ $user: true });

const ITEMS = {
  TI01: { name: '検証丸洗い', price: '1000', category: '悉皆', subcategory: '丸洗い' },
  TI02: { name: '検証しみ抜き', price: '2000', category: '悉皆', subcategory: 'しみぬき' },
  TI03: { name: '検証修理', price: '3000', category: '修理', subcategory: '修理' }
};
const CUSTOMERS = {
  A: { id: 'P990001', name: '検証顧客A', kana: 'ケンショウコキャクエー' },
  B: { id: 'P990002', name: '検証顧客B', kana: 'ケンショウコキャクビー' },
  C: { id: 'P990003', name: '検証顧客C', kana: 'ケンショウコキャクシー' }
};

function buildFixtures(options = {}) {
  const records = [];
  const cases = [];
  let orderNo = 0, deliveryNo = 0, invoiceNo = 0, paymentNo = 0;
  const pad = (n) => String(n).padStart(3, '0');

  function add(app, key, phase, caseId, matchField, values) {
    if (records.some((r) => r.key === key)) throw new Error('架空データのキーが重複しています: ' + key);
    const r = { key, app: String(app), phase, case: caseId, matchField, values };
    records.push(r);
    return r;
  }
  const get = (key) => records.find((r) => r.key === key);

  add('8', 'store-a550', 'initial', 'MASTER', 'customer_code', {
    customer_code: 'A550', customer_name: '検証店舗', ドロップダウン_0: '店舗', ドロップダウン: '法人', closing_date: '月末'
  });
  add('8', 'store-t900', 'initial', 'MASTER', 'customer_code', {
    customer_code: 'T900', customer_name: '検証用別店舗', ドロップダウン_0: '店舗', ドロップダウン: '法人', closing_date: '月末'
  });
  add('11', 'kimono', 'initial', 'MASTER', 'kimono_type_code', { kimono_type_code: 'TK01', kimono_type: '検証着物' });
  for (const [code, item] of Object.entries(ITEMS)) {
    add('13', 'item-' + code, 'initial', 'MASTER', 'item_code', {
      item_code: code, item_name: item.name, category: item.category, subcategory: item.subcategory
    });
  }
  // App14には単独の一意キーがないため、商品コードと顧客コードの組み合わせで識別する。
  for (const [code, item] of Object.entries(ITEMS)) {
    const r = add('14', 'price-' + code, 'initial', 'MASTER', 'item_code', {
      customer_code: 'A550', kimono_type_code: 'TK01', item_code: code, kimono_spec: '袷', unit_price: item.price
    });
    r.matchFields = ['customer_code', 'kimono_type_code', 'item_code', 'kimono_spec'];
  }
  for (const [letter, c] of Object.entries(CUSTOMERS)) {
    add('96', 'customer-' + letter, 'initial', 'MASTER', 'personal_customer_id', {
      personal_customer_id: c.id,
      customer_name: c.name,
      customer_kana: c.kana,
      phone: '',
      mobile_phone: '',
      email: `customer-${letter.toLowerCase()}@example.invalid`,
      line_permission: '未設定',
      customer_note: '[A550-TEST] 架空の顧客'
    });
  }
  if (options.includeCounter) {
    add('95', 'counter-pcm', 'initial', 'MASTER', 'counter_key', {
      counter_key: 'PCM_PERSONAL_ID', next_seq: '990004', remarks: '[A550-TEST] 架空顧客の採番'
    });
  }

  function row(code, price, unconfirmed = false) {
    return {
      item_code: code,
      qty: '1',
      unit_price: price == null ? '' : String(price),
      price_unconfirmed: unconfirmed ? ['価格未定'] : []
    };
  }

  function order(key, phase, caseId, description, expected, patch = {}, rows) {
    orderNo += 1;
    const c = CUSTOMERS.A;
    const values = Object.assign({
      manage_no: 'T-O' + pad(orderNo),
      customer_code: 'A550',
      personal_customer_id: c.id,
      client_name: c.name,
      client_name_kana: c.kana,
      kimono_type_code: 'TK01',
      kimono_spec: '袷',
      category: '悉皆',
      subcategory: '丸洗い',
      order_date: day(-3),
      deadline: day(2),
      work_status: '丸洗い待ち',
      process_status: '受注',
      location_status: '店舗',
      delivery_status: '未納品',
      aggregation_status: '有効',
      store_payment_status: '未入金',
      delivery_no: '',
      invoice_no: '',
      remark: `[A550-TEST] ${caseId} ${description}`,
      detail_table: rows || [row('TI01', '1000'), row('TI02', '')]
    }, patch);
    const r = add('16', key, phase, caseId, 'manage_no', values);
    cases.push({ case: caseId, key, phase, manageNo: values.manage_no, description, expected });
    return r;
  }

  const ready = { work_status: '仕上げ完了', process_status: '完了', delivery_status: '引き取り待ち', completion_date: day(0) };
  const estimate = { work_status: '問合せ・見積り' };

  order('initial-ready', 'initial', 'INIT', '初期移行前の出来上がり品', '初期移行・要確認に表示される', ready,
    [row('TI01', '1000'), row('TI02', '2000')]);
  order('initial-estimate', 'initial', 'INIT', '初期移行前の見積り', '初期移行・要確認に見積りとして表示される', estimate);
  order('initial-price', 'initial', 'INIT', '初期移行前の価格確認', '初期移行・要確認に価格確認として表示される', {},
    [row('TI01', '1000'), row('TI02', '', true)]);
  for (let i = 1; i <= 3; i += 1) {
    order('initial-estimate-' + i, 'initial', 'INIT', `初期移行の選択肢確認 ${i}`,
      '見積り・価格確認の5種類の選択肢をそれぞれ別の商品で確認できる', estimate,
      [row('TI01', '1000'), row('TI02', '2000')]);
  }

  const E = (key, caseId, description, expected, patch = {}, rows) =>
    order(key, 'post', caseId, description, expected, Object.assign({}, estimate, patch), rows);

  E('d01', 'D01', '作業ステータスが問合せ・見積り', '見積りを1件検出');
  order('d02', 'post', 'D02', '工程ステータスが問合中', '見積りを1件検出', { process_status: '問合中' });
  order('d03', 'post', 'D03', '価格未定のみ', '価格確認として扱い、見積りと区別する', {},
    [row('TI01', '1000'), row('TI02', '', true)]);
  E('d04', 'D04', 'D01〜D03が同時に成立', '同じ商品の重複を作らない', { process_status: '問合中' },
    [row('TI01', '1000'), row('TI02', '', true)]);
  order('d05-blank', 'post', 'D05', '単価空欄のみ', '自動検出しない。手動追加できる');
  order('d05-zero', 'post', 'D05', '0円のみ', '自動検出しない。手動追加できる', {},
    [row('TI01', '1000'), row('TI02', '0')]);
  order('d05-normal', 'post', 'D05', '検出条件なし', '自動検出しない。手動追加できる', {},
    [row('TI01', '1000'), row('TI02', '2000')]);
  E('d06-other', 'D06', 'T900の商品', '検出対象外', { customer_code: 'T900' });
  E('d06-cancel', 'D06', '取消の商品', '検出対象外', { aggregation_status: '取消' });
  E('d06-delivered', 'D06', '納品済の商品', '検出対象外', { delivery_status: '納品済', location_status: '納品済', delivery_date: day(-1) });

  E('c01', 'C01', '検出後に全行の価格を入力', '価格入力完了と見積り確定を区別し、条件を満たせば自動確定');
  E('c02-priced', 'C02', '検出時から価格あり', '自動確定せず、手動で確定できる', {},
    [row('TI01', '1000'), row('TI02', '2000')]);
  E('c02-zero', 'C02', '検出時から0円', '自動確定しない', {},
    [row('TI01', '1000'), row('TI02', '0')]);
  E('c02-partial', 'C02', '一部入力', '一部だけの入力では自動確定しない', {},
    [row('TI01', '1000'), row('TI02', ''), row('TI03', '')]);
  E('c02-delete', 'C02', '明細行削除用', '明細行を削除した場合は自動確定しない', {},
    [row('TI01', '1000'), row('TI02', '', true), row('TI03', '')]);
  for (const [suffix, label] of [['approve', '承認'], ['decline', '辞退']]) {
    E('c03-' + suffix, 'C03', `連絡と${label}`, `連絡日時、担当者、回数、履歴、回答待ち、次回予定日を記録し、${label}を保存する`);
  }
  E('c03-nophone', 'C03', '電話番号のない顧客', '連絡先確認の警告を表示する', {
    personal_customer_id: CUSTOMERS.C.id, client_name: CUSTOMERS.C.name, client_name_kana: CUSTOMERS.C.kana
  });
  E('c04-detail', 'C04', '確定後の明細変更', '旧版への承認を防ぐ');
  E('c04-customer', 'C04', '確定後の顧客変更', '旧版への承認を防ぎ、旧顧客への連絡タスクを残さない');

  E('p01', 'P01', '関連伝票なし', '2行目の不足単価だけを保存し、他の行と行IDを保持する');

  function delivery(o, patch = {}) {
    deliveryNo += 1;
    const no = 'T-D' + pad(deliveryNo);
    return add('19', 'delivery-' + o.key, o.phase, o.case, 'delivery_no', Object.assign({
      delivery_no: no,
      customer_code: o.values.customer_code,
      customer_name: o.values.customer_code === 'A550' ? '検証店舗' : '検証用別店舗',
      delivery_type: '店舗引渡し',
      sales_date: day(0),
      delivery_date: day(0),
      aggregation_status: '有効',
      invoice_status: '未請求',
      delivery_detail: [{
        manage_no: o.values.manage_no, qty: '1', unit_price: '1000',
        item_name: ITEMS.TI01.name, kimono_type: '検証着物', client_name: CUSTOMERS.A.name, kimono_spec: '袷'
      }]
    }, patch));
  }

  function invoice(o, patch = {}) {
    invoiceNo += 1;
    const no = 'T-I' + pad(invoiceNo);
    return add('35', 'invoice-' + o.key, o.phase, o.case, 'invoice_no', Object.assign({
      invoice_no: no,
      customer_code: o.values.customer_code,
      invoice_date: day(0),
      due_date: day(30),
      billing_from: day(-3),
      billing_to: day(0),
      closing_ym: { $month: 0 },
      invoice_kind: '通常',
      invoice_status: '請求済',
      subtotal: '1000',
      tax: '100',
      total: '1100',
      invoice_amount: '1100',
      carry_over: '0',
      payment_amount: '0',
      item_count: '1',
      qty_total: '1',
      remarks: `[A550-TEST] ${o.case}`,
      invoice_detail: [{
        manage_no: o.values.manage_no, qty: '1', unit_price: '1000',
        item_name: ITEMS.TI01.name, kimono_type: '検証着物', client_name: CUSTOMERS.A.name
      }]
    }, patch));
  }

  function payment(o, patch = {}, linePatch = {}) {
    paymentNo += 1;
    const no = 'T-P' + pad(paymentNo);
    return add('97', 'payment-' + o.key, o.phase, o.case, 'store_payment_no', Object.assign({
      record_kind: '入金',
      store_payment_no: no,
      transaction_id: 'T-TX-' + pad(paymentNo),
      personal_customer_id: CUSTOMERS.A.id,
      client_name_snapshot: CUSTOMERS.A.name,
      payment_staff: user(),
      payment_date: day(0),
      payment_method: '現金',
      payment_status: '有効',
      payment_amount: '1100',
      payment_timing: '受付時',
      payment_channel: '店舗',
      notes: `[A550-TEST] ${o.case}`,
      store_payment_lines: [Object.assign({
        order_record_id: ref(o.key),
        personal_customer_id_line: CUSTOMERS.A.id,
        manage_no: o.values.manage_no,
        allocated_amount: '1100',
        previously_paid_amount: '0',
        billed_ex_tax: '1000',
        billed_amount: '1100',
        balance_after_line: '0',
        kimono_type_snapshot: '検証着物'
      }, linePatch)]
    }, patch));
  }

  const p02d = E('p02-delivery', 'P02', 'App16に納品番号あり', '価格更新を拒否');
  p02d.values.delivery_no = delivery(p02d).values.delivery_no;
  const p02i = E('p02-invoice', 'P02', 'App16に請求番号あり', '価格更新を拒否');
  p02i.values.invoice_no = invoice(p02i).values.invoice_no;

  delivery(E('p03', 'P03', 'App19にのみ関連納品書あり', 'App19を確認して価格更新を拒否'));
  invoice(E('p04-unbilled', 'P04', 'App35に未請求の請求書あり', 'App35を確認して価格更新を拒否'), { invoice_status: '未請求' });
  invoice(E('p04-billed', 'P04', 'App35に請求済の請求書あり', 'App35を確認して価格更新を拒否'), { invoice_status: '請求済' });
  payment(E('p05', 'P05', 'App97に有効な入金あり', 'App97を確認して価格更新を拒否'));
  payment(E('p05-record', 'P05', 'App97の入金がレコードIDのみで関連', 'レコードIDの関連でも価格更新を拒否'), {}, { manage_no: 'T-O-UNLINKED' });

  E('p06-paid', 'P06', '入金済み', '価格更新を拒否', { store_payment_status: '入金済み' });
  E('p06-partial', 'P06', '一部入金', '価格更新を拒否', { store_payment_status: '一部入金' });
  E('p06-blank', 'P06', '入金状況が空欄', '価格更新を拒否', { store_payment_status: '' });
  E('p06-smaregi', 'P06', 'スマレジのみで入金', 'App97の記録がなくても価格更新を拒否', {
    store_payment_status: '入金済み', remark: '[A550-TEST] P06 スマレジのみで入金した状態'
  });

  const p07 = E('p07-cancel', 'P07', '関連伝票がすべて取消', '取消伝票を除外し、価格更新できる');
  delivery(p07, { aggregation_status: '取消', invoice_status: '取消' });
  invoice(p07, { invoice_status: '取消' });
  payment(p07, { payment_status: '取消', cancel_datetime: { $datetime: 0 }, cancel_reason: '[A550-TEST] 取消確認' });
  payment(E('p07-refund', 'P07', 'App97が返金済', '取消とは区別され、価格更新を拒否'), {
    payment_status: '返金済', cancel_reason: '[A550-TEST] 返金確認'
  });

  const p08 = E('p08', 'P08', 'App35の請求書にApp21の入金を充当', 'App21を確認対象にする場合は拒否。対象外でもApp35により拒否');
  const inv = invoice(p08);
  if (options.includeApp21 !== false) {
    paymentNo += 1;
    add('21', 'allocation-p08', 'post', 'P08', 'payment_no', {
      payment_no: 'T-P' + pad(paymentNo),
      customer_code: 'A550',
      client_name: CUSTOMERS.A.name,
      payment_date: day(0),
      payment_method: '現金',
      payment_amount: '1100',
      allocation_total: '1100',
      allocation_diff: '0',
      payment_record_status: '有効',
      remarks: '[A550-TEST] P08',
      payment_allocation: [{
        invoice_no: inv.values.invoice_no,
        allocation_amount: '1100',
        cash_allocation: '1100',
        balance_before: '1100',
        balance_after: '0',
        billing_target_amount: '1100'
      }]
    });
    records[records.length - 1].verifyLookup = [{ table: 'payment_allocation', field: 'invoice_record_id', record: inv.key }];
  }

  E('p09', 'P09', '入力中のApp16更新', 'リビジョン不一致で停止し、上書きしない');
  for (const app of ['19', '35', '97']) {
    E('p10-' + app, 'P10', `価格入力中にApp${app}を作成`, '保存前後の再確認で検出し、要確認にする');
  }
  E('p11', 'P11', '関連アプリの閲覧権限なし', '価格を更新せず、エラーを表示する');
  E('p12', 'P12', '不正な価格入力', '空欄、負数、文字列、既存価格の上書きを拒否');

  for (const [suffix, label] of [
    ['history', '履歴保存時の通信遮断'],
    ['order', 'App16保存時の通信遮断'],
    ['estimate', '見積り保存時の通信遮断'],
    ['price', '保存後に価格が変更された復旧'],
    ['delivery', '復旧前に納品書が作成された場合'],
    ['invoice', '復旧前に請求書が作成された場合'],
    ['payment', '復旧前に入金が作成された場合']
  ]) {
    E('r01-' + suffix, 'R01', label,
      ['history', 'order', 'estimate'].includes(suffix)
        ? '完了扱いにせず、翌日に別ユーザーで重複なく復旧する'
        : '最新の価格、関連伝票、入金を再確認し、安全でなければ管理者の確認を待つ');
  }
  E('r02', 'R02', 'App87とApp92を同時に開く', '同じタスクを表示し、重複生成しない');

  for (const [key, label, expected] of [
    ['legacy-ready', '既存の出来上がり連絡', '電話不在、再連絡、連絡完了、訂正を記録できる'],
    ['legacy-customer', '既存の出来上がり連絡の顧客変更', '顧客変更後に旧顧客への連絡が残らない'],
    ['legacy-pickup', 'App92の引き取り', 'App92から引き取りを登録できる']
  ]) {
    order(key, 'post', 'LEGACY', label, expected, ready, [row('TI01', '1000'), row('TI02', '2000')]);
  }
  const legacyDelivery = order('legacy-delivery', 'post', 'LEGACY', 'App19の納品とApp16の受注編集', '既存の受注編集と納品処理を実行できる',
    { work_status: '仕上げ完了', process_status: '完了', delivery_status: '納品待ち', completion_date: day(0) },
    [row('TI01', '1000'), row('TI02', '2000')]);
  delivery(legacyDelivery);

  if (options.performance) {
    const count = Number(options.performance);
    if (!Number.isInteger(count) || count < 1 || count > 5000) throw new Error('性能試験の件数は1〜5000で指定してください。');
    for (let i = 1; i <= count; i += 1) {
      const n = String(i).padStart(4, '0');
      add('16', 'perf-' + n, 'performance', 'PERF', 'manage_no', {
        manage_no: 'T-O-PERF-' + n,
        customer_code: 'A550',
        personal_customer_id: CUSTOMERS.A.id,
        client_name: CUSTOMERS.A.name,
        kimono_type_code: 'TK01',
        kimono_spec: '袷',
        order_date: day(-3),
        deadline: day(2),
        work_status: i % 2 ? '問合せ・見積り' : '仕上げ完了',
        process_status: i % 2 ? '受注' : '完了',
        location_status: '店舗',
        delivery_status: i % 2 ? '未納品' : '引き取り待ち',
        aggregation_status: '有効',
        store_payment_status: '未入金',
        remark: '[A550-TEST] PERF',
        detail_table: [row('TI01', '1000'), row('TI02', i % 2 ? '' : '2000')]
      });
    }
  }

  // 参照先を先に登録する。App16の番号は伝票作成前に確定している。
  const rank = { '8': 0, '11': 0, '13': 0, '96': 0, '95': 0, '14': 1, '16': 2, '19': 3, '35': 3, '97': 4, '21': 4 };
  records.sort((a, b) => rank[a.app] - rank[b.app]);
  return { records, cases, get };
}

module.exports = { buildFixtures };
