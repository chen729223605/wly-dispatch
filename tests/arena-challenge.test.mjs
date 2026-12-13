import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { task } from '../engine/tasks/arena-challenge.mjs';
import { taskCatalog } from '../engine/tasks/task-registry.mjs';

async function simulateArena({ available, stale = 0, replyCount = available }) {
  const rewardListType = 'S_2_C_ATHLETICS_VIEW_REWARD';
  const rewardType = 'S_2_C_ATHLETICS_DRAW_REWARD';
  const callbacks = new Map();
  let attempts = 0;
  let time = 0;
  const city = { node: { activeInHierarchy: true } };
  const menu = { node: { activeInHierarchy: true } };
  const arena = {
    node: { activeInHierarchy: false },
    _athleticsData: { challenge_times: 1 },
    _athleticsReward: Array.from({ length: stale }, () => ({})),
    _btnReward: { node: { activeInHierarchy: true } },
    canChallenge: true,
    cdTime: 20,
    _headNode: { getChildByName: () => ({
      activeInHierarchy: true,
      emit() { arena.node.activeInHierarchy = false; },
    }) },
    _onConfirmGetReward() {
      attempts++;
      if (attempts > replyCount) return;
      this._athleticsReward.shift();
      callbacks.get(rewardType)?.({ res: 1 });
    },
  };
  city._getBuildItemById = () => ({
    node: {
      activeInHierarchy: true,
      emit() {
        arena.node.activeInHierarchy = true;
        if (available > 0) arena._athleticsReward = Array.from({ length: available }, () => ({}));
        if (available !== undefined) callbacks.get(rewardListType)?.({ len: available });
      },
    },
  });
  const views = { MAIN_CITY_VIEW: 'city', MENU_VIEW: 'menu', ARENA_VIEW: 'arena' };
  const pane = { city, menu, arena };
  const modules = {
    Account: { default: { get: () => ({ serverId: 41, role: { mainCity: { getBuildIdByBuildType: () => 1 } } }) } },
    Connection: { default: { get: () => ({
      readyState: 1,
      on: (type, fn) => callbacks.set(type, fn),
      off: type => callbacks.delete(type),
    }) } },
    UIManager: { UIManager: { instance: { getView: id => pane[id], _curUIAry: [city.node, menu.node] } } },
    ViewEnum: { ViewModule: views },
    BuildEnum: { BuildEnum: { ARENA: 1 } },
    ProtocolBase: { Protocol: { [rewardListType]: rewardListType, [rewardType]: rewardType } },
  };
  const context = {
    evaluate: fn => runInNewContext(`(${fn.toString()})()`, {
      window: { __require: name => modules[name] },
      WebSocket: { OPEN: 1 },
      navigator: { locks: { request: (_name, _options, callback) => callback({}) } },
      cc: { Node: { EventType: { TOUCH_END: 'touchend' } }, Event: { EventTouch: class {} } },
      performance: { now: () => time },
      setTimeout: (fn, delay) => { time += delay; fn(); },
      crypto,
    }),
  };
  return { context, state: () => ({ attempts, viewOpen: arena.node.activeInHierarchy, listeners: callbacks.size }) };
}

test('arena collects pending chests even while challenges are cooling down', async () => {
  const { context, state } = await simulateArena({ available: 2 });
  const result = await task.run(context);
  assert.equal(result.status, 'completed');
  assert.equal(result.completed, 2);
  assert.match(result.message, /已领取 2 个竞技场宝箱.*冷却/);
  assert.deepEqual(state(), { attempts: 2, viewOpen: false, listeners: 0 });
});

test('arena trusts an empty server reward list over cached chests', async () => {
  const { context, state } = await simulateArena({ available: 0, stale: 1 });
  const result = await task.run(context);
  assert.equal(result.status, 'skipped');
  assert.match(result.message, /暂无可领取/);
  assert.deepEqual(state(), { attempts: 0, viewOpen: false, listeners: 0 });
});

test('arena preserves a confirmed chest and stops after a missing receipt', async () => {
  const { context, state } = await simulateArena({ available: 3, replyCount: 1 });
  const result = await task.run(context);
  assert.equal(result.status, 'partial');
  assert.equal(result.fatal, true);
  assert.equal(result.completed, 1);
  assert.match(result.error, /竞技场宝箱回执/);
  assert.equal(state().attempts, 2);
  assert.equal(state().listeners, 0);
});

test('arena skips unknown chests and still checks challenge availability', async () => {
  const { context, state } = await simulateArena({ stale: 1 });
  const result = await task.run(context);
  assert.equal(result.status, 'skipped');
  assert.match(result.message, /未能核实竞技场宝箱领取状态.*冷却/);
  assert.deepEqual(state(), { attempts: 0, viewOpen: false, listeners: 0 });
});

test('horse interactions default to two rounds and military dispatch defaults to a 2000 gold budget', () => {
  const stable = taskCatalog.find(task => task.id === 'stable');
  assert.deepEqual(Object.keys(stable.options), ['mode']);
  assert.equal(stable.options.mode.default, 'two');
  assert.equal(taskCatalog.find(task => task.id === 'dispatch').options.maxGold.default, 2000);
});
