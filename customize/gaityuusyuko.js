(function () {
  'use strict';

  /**
   * App 27 外注出庫
   * バーコードで受注(App 16)を明細に追加し、受注の工程・保管場所を更新する。
   *
   * outsource_detail に line_in_date 列がある場合、
   * JS で行を追加するときも { type: 'DATE', value: null } を含める必要がある。
   */

  const ORDER_APP_ID = 16;

  const emptyDateField = () => ({
    type: 'DATE',
    value: null,
  });

  const normalizeOutsourceDetailRows = (record) => {

    const table = record.outsource_detail;

    if (!table || !Array.isArray(table.value)) {
      return;
    }

    table.value = table.value
      .filter((row) => {
        const manageNo = String(row?.value?.manage_no?.value ?? '').trim();
        return manageNo !== '';
      })
      .map((row) => {

        const fields = row.value ?? {};

        if (!fields.line_in_date || typeof fields.line_in_date !== 'object') {
          fields.line_in_date = emptyDateField();
        } else if (fields.line_in_date.type !== 'DATE') {
          fields.line_in_date = {
            type: 'DATE',
            value: fields.line_in_date.value ?? null,
          };
        }

        return { value: fields };

      });

  };

  const buildDetailRowFromOrder = (rec) => ({
    value: {
      manage_no: {
        type: 'SINGLE_LINE_TEXT',
        value: rec.manage_no.value,
      },
      customer_code: {
        type: 'SINGLE_LINE_TEXT',
        value: rec.customer_code.value,
      },
      client_name: {
        type: 'SINGLE_LINE_TEXT',
        value: rec.client_name.value,
      },
      kimono_type: {
        type: 'SINGLE_LINE_TEXT',
        value: rec.kimono_type.value,
      },
      line_in_date: emptyDateField(),
    },
  });

  const isDelivered = (rec) => (
    String(rec?.delivery_status?.value ?? '').trim() === '納品済'
  );

  const escapeQueryValue = (value) => String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');

  const listManageNos = (record) => {
    const rows = record?.outsource_detail?.value;
    const list = [];
    (Array.isArray(rows) ? rows : []).forEach((row) => {
      const no = String(row?.value?.manage_no?.value ?? '').trim();
      if (no && !list.includes(no)) {
        list.push(no);
      }
    });
    return list;
  };

  const getOrders = async (query) => {
    const resp = await kintone.api(
      kintone.api.url('/k/v1/records.json', true),
      'GET',
      { app: ORDER_APP_ID, query: query }
    );
    return resp.records || [];
  };

  const isConflict = (err) => (
    err && (String(err.code || err.errorCode || '') === 'GAIA_CO02' || Number(err.status) === 409)
  );

  const errorMessage = (err) => {
    if (isConflict(err)) {
      return '他の操作で更新されました。最新の状態を確認してください';
    }
    if (err?.message) {
      return err.message;
    }
    if (err?.code || err?.errorCode) {
      return String(err.code || err.errorCode);
    }
    return '通信または保存に失敗しました。通信状態と受注の最新状態を確認してください。';
  };

  const getPreviousManageNos = async (event) => {
    if (event.type !== 'app.record.edit.submit') {
      return [];
    }
    const id = event.recordId || event.record?.$id?.value;
    if (!id) {
      return [];
    }
    const resp = await kintone.api(
      kintone.api.url('/k/v1/record.json', true),
      'GET',
      { app: kintone.app.getId(), id: id }
    );
    const previous = listManageNos(resp.record);
    const barcode = String(resp.record?.barcode_input?.value ?? '').trim();
    if (barcode && !previous.includes(barcode)) {
      previous.push(barcode);
    }
    return previous;
  };

  kintone.events.on([
    'app.record.create.submit',
    'app.record.edit.submit',
  ], async (event) => {

    normalizeOutsourceDetailRows(event.record);

    const barcode = event.record.barcode_input.value;

    if (!barcode) {
      alert('管理番号を入力してください');
      return false;
    }

    try {
      const records = await getOrders(`manage_no = "${escapeQueryValue(barcode)}"`);

      if (records.length === 0) {
        alert('管理番号が見つかりません');
        return false;
      }

      const rec = records[0];
      const mainNo = String(rec.manage_no.value ?? '').trim();

      // 保存後の加工明細追加も、納品済みの受注を更新しないよう保存前に確認する。
      const otherNos = listManageNos(event.record).filter((no) => no !== mainNo);
      const delivered = isDelivered(rec) ? [mainNo] : [];

      for (let i = 0; i < otherNos.length; i += 100) {
        const chunk = otherNos.slice(i, i + 100);
        const others = await getOrders(
          'manage_no in (' + chunk.map((no) => '"' + escapeQueryValue(no) + '"').join(', ') + ') limit 500'
        );
        others.forEach((other) => {
          if (isDelivered(other)) {
            delivered.push(String(other.manage_no.value ?? '').trim());
          }
        });
      }

      if (delivered.length > 0) {
        const previous = await getPreviousManageNos(event);
        const blocked = delivered.filter((no) => !previous.includes(no));

        if (blocked.length > 0) {
          alert(blocked.join('、') + ': 納品済のため更新できません');
          return false;
        }

        // 既存伝票の訂正は保存できるが、納品済みの受注は更新しない。
        alert(delivered.join('、') + ': 納品済のため、受注は更新せずに外注出庫伝票のみ保存します。');
      }

      const exists = event.record.outsource_detail.value.some((row) => (
        row.value.manage_no
        && row.value.manage_no.value === rec.manage_no.value
      ));

      if (!exists) {
        event.record.outsource_detail.value.push(buildDetailRowFromOrder(rec));
      }

      normalizeOutsourceDetailRows(event.record);

      if (isDelivered(rec)) {
        return event;
      }

      const revision = rec.$revision && rec.$revision.value;
      if (revision === undefined || revision === null || String(revision).trim() === '') {
        throw new Error('受注のリビジョン番号を取得できないため、更新しませんでした。もう一度保存してください。');
      }

      await kintone.api(
        kintone.api.url('/k/v1/record.json', true),
        'PUT',
        {
          app: ORDER_APP_ID,
          id: rec.$id.value,
          revision: String(revision),
          record: {
            process_status: {
              value: '外注中',
            },
            location_status: {
              value: '外注先',
            },
          },
        }
      );

      return event;
    } catch (err) {
      console.error(err);
      alert(errorMessage(err));
      return false;
    }

  });

})();
