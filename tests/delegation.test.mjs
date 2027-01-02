import assert from 'node:assert/strict';
import test from 'node:test';
import { runSilverDelegation } from '../engine/tasks/delegation-runner.mjs';

function fakeDelegation({ silver = 5000, cost = 1200 } = {}) {
  const state = { silver, batches: 0, hundredCost: cost };
  const calls = [];
  return {
    calls,
    async read() { return { ...state, hundredCost: cost, canDelegate100: state.silver >= cost }; },
    async delegate100() {
      calls.push('100');
      state.silver -= cost;
      state.batches++;
      return { applied: true, delegated: 100, silverSpent: cost, next: { ...state, canDelegate100: state.silver >= cost } };
    },
  };
}

test('finite count performs exactly that many silver 100-delegation batches', async () => {
  const adapter = fakeDelegation();
  const result = await runSilverDelegation(adapter, { count: 2 });
  assert.equal(adapter.calls.length, 2);
  assert.equal(result.batches, 2);
  assert.equal(result.delegated, 200);
  assert.equal(result.silverSpent, 2400);
  assert.equal(result.reason, 'requested-count');
});

test('blank count continues in batches and stops before a batch the silver balance cannot afford', async () => {
  const adapter = fakeDelegation({ silver: 2500, cost: 1200 });
  const result = await runSilverDelegation(adapter, { count: null });
  assert.equal(adapter.calls.length, 2);
  assert.equal(result.batches, 2);
  assert.equal(result.delegated, 200);
  assert.equal(result.silverSpent, 2400);
  assert.equal(result.reason, 'insufficient-silver');
});

test('unlimited mode does not start a 100 delegation when opening silver cannot afford one', async () => {
  const adapter = fakeDelegation({ silver: 1199, cost: 1200 });
  const result = await runSilverDelegation(adapter, { count: null });
  assert.equal(adapter.calls.length, 0);
  assert.equal(result.batches, 0);
  assert.equal(result.reason, 'insufficient-silver');
});

test('unlimited mode distinguishes a disabled UI from insufficient silver', async () => {
  const adapter = { async read() { return { silver: 2000, hundredCost: 1200, canDelegate100: false }; },
    async delegate100() { assert.fail('disabled UI must not send'); } };
  const result = await runSilverDelegation(adapter, { count: null });
  assert.equal(result.reason, 'unavailable');
  assert.equal(result.silverSpent, 0);
});

test('a failed or mismatched 100-delegation receipt stops without replaying the batch', async () => {
  let calls = 0;
  const adapter = {
    async read() { return { silver: 10000, hundredCost: 1200, canDelegate100: true }; },
    async delegate100() { calls++; return { applied: true, delegated: 99, silverSpent: 1200, next: { silver: 8800, hundredCost: 1200, canDelegate100: true } }; },
  };
  const result = await runSilverDelegation(adapter, { count: null });
  assert.equal(calls, 1);
  assert.equal(result.batches, 0);
  assert.match(result.error, /100/);
  assert.equal(result.fatal, true);
});

test('a requested stop is checked between confirmed batches', async () => {
  const controller = new AbortController();
  const calls = [];
  const adapter = {
    async read() { return { silver: 4000, hundredCost: 1000, canDelegate100: true }; },
    async delegate100() { calls.push('100'); controller.abort(); return { applied: true, delegated: 100, silverSpent: 1000, next: { silver: 3000, hundredCost: 1000, canDelegate100: true } }; },
  };
  const result = await runSilverDelegation(adapter, { count: 5 }, { signal: controller.signal });
  assert.equal(calls.length, 1);
  assert.equal(result.batches, 1);
  assert.equal(result.reason, 'stopped');
});
import { runInNewContext } from 'node:vm';
import { delegateSilverHundred } from '../engine/tasks/silver-delegation.mjs';

async function simulateBrowserBatch({ before = 20000, cost = 9500, resultPanelOpen = false, requireConfirmation = true, updateResult = true, dialogCost = cost } = {}) {
  const calls = [];
  const account = { role: { money: before, appoint: {
    items: resultPanelOpen ? [{ id: 'previous' }] : [],
    skipAnim: false,
    canHundredAppointBySILVER: () => true,
  } } };
  const panel = { _type: 1, _costTen: { string: String(cost) }, node: {
    activeInHierarchy: true,
    getChildByName: name => name === 'appoint_10' ? { getComponent: () => ({ interactable: true }) } : null,
  } };
  const menu = { node: { activeInHierarchy: true }, _menuViewMap: new Map([[20, { getComponentInChildren: () => panel }]]) };
  let message = null;
  const tenView = {
    _type: 1, _SilverType: 100, node: { activeInHierarchy: resultPanelOpen, getChildByName: name => name === 'skip_anim' ? { getComponent: () => ({ isChecked: false }) } : null },
    skipAnim(event) { this.skipAnimChecked = event.isChecked; account.role.appoint.skipAnim = event.isChecked; },
    appoint() { calls.push('continue-from-results'); message = makeMessage(); },
  };
  function applyBatch() {
    calls.push('confirmed-100');
    account.role.money -= cost;
    if (updateResult) account.role.appoint.items = Array.from({ length: 100 }, (_, index) => ({ id: index }));
    tenView.skipAnimChecked = account.role.appoint.skipAnim;
    tenView.node.activeInHierarchy = true;
  }
  function makeMessage() {
    return {
      node: { activeInHierarchy: true, getComponentsInChildren: () => [{ string: `银币 ${dialogCost}，是否确定?` }] },
      _onBtnConfirmClick() { this.node.activeInHierarchy = false; applyBatch(); },
      _onBtnCancelClick() { this.node.activeInHierarchy = false; },
    };
  }
  panel.appointTen = () => {
    calls.push('open-100-result-panel');
    if (requireConfirmation) message = makeMessage(); else applyBatch();
  };
  const ui = { getView: (view, id) => {
    if (view === 'common') return menu;
    if (view === 'message') return message;
    if (view === 'ten') return tenView;
    return null;
  } };
  const modules = {
    Account: { default: { get: () => account } },
    Connection: { default: { get: () => ({ readyState: 1 }) } },
    UIManager: { UIManager: { instance: ui } },
    ViewEnum: { ViewModule: { COMMON_VIEW: 'common', MESSAGE_BOX_VIEW: 'message', APPOINT_TEN: 'ten' } },
    MoudleEnum: { MOUDLE_TYPE: { MOUDLE_EQUIP_DELEGATED: 20 } },
    Appoint: { AppointType: { BT_SILVER: 1 } },
    AppointSilver: { default: class {} },
  };
  const result = await runInNewContext(`(${delegateSilverHundred.toString()})(args)`, {
    args: { hundredCost: cost, waitTimeout: 160 },
    window: { __require: name => modules[name] }, WebSocket: { OPEN: 1 },
    cc: { Button: class Button {}, Label: class Label {} }, setTimeout, clearTimeout,
    performance, Promise, Array, Number, String,
  });
  return { result, calls, skipAnim: account.role.appoint.skipAnim, skipAnimChecked: tenView.skipAnimChecked };
}

test('browser adapter confirms the shown silver cost and verifies refreshed results plus the balance', async () => {
  const { result, calls } = await simulateBrowserBatch();
  assert.deepEqual(calls, ['open-100-result-panel', 'confirmed-100']);
  assert.equal(result.delegated, 100);
  assert.equal(result.silverSpent, 9500);
  assert.equal(result.next.silver, 10500);
  assert.equal(result.next.hundredCost, 9500);
});

test('browser adapter continues from the prior 100-delegation result panel', async () => {
  const { result, calls } = await simulateBrowserBatch({ resultPanelOpen: true });
  assert.deepEqual(calls, ['continue-from-results', 'confirmed-100']);
  assert.equal(result.silverSpent, 9500);
});

test('browser adapter proceeds when the game has already accepted the silver confirmation preference', async () => {
  const { result, calls } = await simulateBrowserBatch({ requireConfirmation: false });
  assert.deepEqual(calls, ['open-100-result-panel', 'confirmed-100']);
  assert.equal(result.applied, true);
});

test('browser adapter refuses a confirmation dialog whose displayed cost changed', async () => {
  await assert.rejects(simulateBrowserBatch({ dialogCost: 10000 }), /金额或按钮文案/);
});

test('browser adapter stops without another request when silver is charged but the result panel does not refresh', async () => {
  await assert.rejects(simulateBrowserBatch({ updateResult: false }), /结果面板或扣款未核实/);
});