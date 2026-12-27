'use strict';
const path = require('path');
const base = path.join(__dirname, '../../customize/store-tasks');
const E = require(path.join(base, 'store_tasks_engine'));
const API = require(path.join(base, 'store_tasks_api'));
const defaultConfig = require(path.join(base, 'store_tasks_config'));
const schema = require(path.join(base, 'schema.json'));
const { createMock, order } = require('./mock_kintone');

function setup() {
  const mock = createMock({ schema });
  const config = JSON.parse(JSON.stringify(defaultConfig));
  config.ENABLED = true;
  Object.assign(config.APPS, mock.apps);
  const state = { now: new Date('2026-12-27T01:00:00Z'), user: { code: 'admin', name: '管理者' }, host: 'localhost' };
  mock.seed('customer', { personal_customer_id: 'P001', customer_name: 'テスト顧客A', phone: '000-0000-0001', mobile_phone: '', line_permission: '未設定' });
  mock.seed('customer', { personal_customer_id: 'P002', customer_name: 'テスト顧客B', phone: '', mobile_phone: '', line_permission: '不同意' });
  mock.seed('settings', {
    st_setting_key: 'A550',
    st_settings_json: JSON.stringify(Object.assign({}, E.DEFAULT_SETTINGS, { admins: ['admin'], staff: ['staff1', 'staff2'] })),
    st_initialized: '未実施'
  });
  const make = () => API.createService({
    config, engine: E, request: mock.request, now: () => new Date(state.now),
    getUser: () => state.user, host: state.host, retryDelay: 0
  });
  const service = make();
  const addOrder = (data) => mock.seed('order', order(data));
  const tasks = () => mock.rows('tasks');
  const history = () => mock.rows('history');
  const task = (orderId) => tasks().filter((t) => E.text(t, 'st_order_id') === String(orderId || 1) && E.text(t, 'st_task_type') === E.TYPE.ready).slice(-1)[0];
  const init = async () => {
    const p = await service.previewInitial();
    return service.executeInitial(p.orderIds);
  };
  const ready = async (data) => {
    await init();
    const o = addOrder(data);
    await service.sync();
    return o;
  };
  const contact = (t, result, svc) => {
    const current = mock.find('tasks', E.idOf(t));
    return (svc || service).recordContact(E.idOf(current), E.revOf(current), result);
  };
  const setSettings = async (patch) => {
    const s = await service.loadSettings();
    return service.saveSettings(Object.assign({}, s.settings, patch), E.revOf(s.rec));
  };
  return { mock, config, state, service, make, addOrder, tasks, history, task, init, ready, contact, setSettings };
}

module.exports = { setup };
