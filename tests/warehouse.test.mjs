import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { refreshWarehouse } from '../engine/core/inventory.mjs';
import { task as lottery } from '../engine/tasks/shake-lottery.mjs';

test('warehouse refresh releases its callback even on malformed data', async () => {
  for (const data of ['{"55":13}', 'broken']) {
    const listeners = new Map();
    const conn = {
      on: (id, fn) => listeners.set(id, fn),
      off: id => listeners.delete(id),
      send(id) { assert.equal(id, 1); listeners.get(2)({ data }); },
    };
    const modules = {
      Connection: { default: { get: () => conn } },
      ProtocolBase: { Protocol: { C_2_S_LOAD_RESOURCE_WAREHOUSE: 1, S_2_C_LOAD_RESOURCE_WAREHOUSE: 2 } },
    };
    const result = await runInNewContext('(' + refreshWarehouse + ')()', {
      window: { __require: key => modules[key] }, crypto, setTimeout, clearTimeout,
    });
    assert.equal(result, data !== 'broken');
    assert.equal(listeners.size, 0);
  }
});

test('lottery uses the client quantity for item identifiers and the rate for both rewards', async () => {
  const listeners = new Map();
  const conn = { readyState: 1, on: (id, fn) => listeners.set(id, fn), off: id => listeners.delete(id) };
  const info = { free_times: 3, times: 2 };
  const node = { activeInHierarchy: true, getChildByName: () => node, getComponent() {}, emit() {} };
  node.getComponents = () => [{ _gridLayout: node, _onGridBtnClick: () => listeners.get(1)(info) }];
  const pane = { node, _yaoyaoleInfo: info, _btnOneKeyYao: node, _oneKeyNode: node,
    _ebNum: { string: '1' }, _getTotalCost: () => 0,
    _btnSure: { ...node, emit() {
      info.times++;
      listeners.get(2)({ cost_type1: 32, value1: 9, cost_type2: 36, value2: 10, rate: 2 });
    } },
  };
  const modules = {
    Connection: { default: { get: () => conn } },
    Account: { default: { get: () => ({ role: { gold: 100 } }) } },
    UIManager: { UIManager: { instance: { getView: () => pane, hide() {} } } },
    ViewEnum: { ViewModule: { MENU_VIEW: 1, ACTIVITY_YAOYOALE: 2 } },
    ProtocolBase: { Protocol: { S_2_C_LOAD_ACTIVITY_SHAKE_INFO: 1, S_2_C_ACTIVITY_SHAKE: 2, S_2_C_SHAKE_FAILED: 3 } },
    TypeEnum: { REWARD_GOODS_TYPE: { EMPTY: 0 } },
    StaticDataUtil: { default: { getCostInfo: (type, value) =>
      type === 32 && value === 9 ? { name: '丝绸', num: 1 } : { name: '犒赏令', num: value } } },
  };
  const result = await lottery.run({ evaluate: fn => runInNewContext('(' + fn + ')()', {
    window: { __require: key => modules[key] }, crypto, performance, WebSocket: { OPEN: 1 }, cc: {},
  }) });
  assert.deepEqual(result.movements.map(item => [item.resource, item.amount]), [['丝绸', 2], ['犒赏令', 20]]);
  assert.equal(listeners.size, 0);
});
