import assert from 'node:assert/strict';
import test from 'node:test';
import { validateRequest, runDaily } from '../engine/core/daily-engine.mjs';
import { assistantOutcome } from '../engine/tasks/assistant.mjs';
import { runInNewContext } from 'node:vm';
import { playForceLevy, task as levyTask } from '../engine/tasks/force-levy.mjs';
import { shakeOutcome } from '../engine/tasks/shake-lottery.mjs';

const daily = (...ids) => ({ serverId: 86, selection: ids.map(id => ({ id })) });
const manual = budget => ({ serverId: 86, continuousLevy: { budget } });

function levyGame(prices, onCharge = () => {}) {
  const charges = [];
  return { charges, async open() { return { price: prices[0], gold: 500, popularity: 100, eventCount: 0 }; }, async collect(price) {
    charges.push(price);
    onCharge(charges.length);
    return { spent: price, silver: 100, goldEarned: 0, next: { price: prices[charges.length], gold: 400, popularity: 100, eventCount: 0 } };
  } };
}

test('daily levy follows assistant, accepts thresholds through 50, and rejects mixed manual runs', () => {
  assert.deepEqual(validateRequest(daily('force-levy', 'assistant')).map(({ task }) => task.id), ['assistant', 'force-levy']);
  assert.throws(() => validateRequest({ serverId: 86, selection: [{ id: 'force-levy', options: { stopPrice: 51 } }] }), /设置无效/);
  assert.throws(() => validateRequest({ ...daily('shake-lottery'), ...manual(50) }), /单独运行/);
  assert.throws(() => validateRequest(manual(0)), /预算/);
  assert.equal(validateRequest(manual(50))[0].settings.budget, 50);
});


test('force levy reports local state polling separately from operation round trip', async () => {
  const game = levyGame([2, 4]);
  game.collect = async price => ({ spent: price, silver: 100, goldEarned: 0,
    next: { price: 4, gold: 498, popularity: 100, eventCount: 0 },
    timing: { waits: [{ label: '回执', elapsedMs: 30, polls: 2 }] } });
  const logs = [];
  await playForceLevy({ budget: 2 }, game, { progress: message => logs.push(message) });
  assert.ok(logs.some(message => message.includes('单次操作往返') && message.includes('回执/状态刷新等待 30 ms') && message.includes('本地轮询 2 次')));
});

test('daily levy stops before charging the threshold, while the standalone budget caps the total', async () => {
  const dailyGame = levyGame([2, 4, 6, 50]);
  const dailyResult = await playForceLevy({ stopPrice: 50 }, dailyGame);
  assert.deepEqual(dailyGame.charges, [2, 4, 6]);
  assert.deepEqual(dailyResult.movements, [{ resource: 'gold', direction: 'spent', amount: 12 }, { resource: 'silver', direction: 'earned', amount: 300 }]);
  const standaloneGame = levyGame([2, 4, 7]);
  const budgetResult = await playForceLevy({ budget: 10 }, standaloneGame);
  assert.deepEqual(standaloneGame.charges, [2, 4]);
  assert.match(budgetResult.details.at(-1), /预算/);
  const exact = levyGame([2, 4]);
  await playForceLevy({ budget: 2 }, exact);
  assert.deepEqual(exact.charges, [2]);
});

test('verified levy receipts survive a stop or a later missing receipt', async () => {
  const signal = new AbortController();
  const game = levyGame([2, 3], () => signal.abort());
  const result = await playForceLevy({ budget: 50 }, game, { signal: signal.signal });
  assert.deepEqual(game.charges, [2]);
  assert.equal(result.completed, 1);
  let count = 0;
  const missing = await playForceLevy({ budget: 50 }, { ...game, async collect(price) {
    if (++count === 1) return { spent: price, silver: 100, goldEarned: 0, next: { price: 3, gold: 400, popularity: 100, eventCount: 0 } };
    throw new Error('强征回执超时');
  } });
  assert.equal(missing.completed, 1);
  assert.equal(missing.fatal, true);
  assert.equal(missing.movements[0].amount, 2);
});

test('standalone request uses the daily runner lock and settles only the levy', async () => {
  let lock = 0;
  let gold = 500;
  const calls = [];
  const report = await runDaily(manual(2), {
    lock: run => { lock++; return run(); },
    connect: async () => ({ prepare: async () => {}, snapshot: async () => ({ gold }), close() {},
      async evaluate(_fn, [operation]) {
        calls.push(operation);
        if (operation === 'open') return { price: 2, gold, popularity: 100, eventCount: 0 };
        if (operation === 'close') return;
        gold -= 2;
        return { spent: 2, silver: 100, goldEarned: 0, next: { price: 3, gold, popularity: 100, eventCount: 0 } };
      },
    }),
  });
  assert.equal(lock, 1);
  assert.equal(report.status, 'completed');
  assert.deepEqual(report.results.map(({ id }) => id), ['force-levy']);
  assert.equal(report.summary.spent, 2);
  assert.deepEqual(calls, ['open', 'collect', 'close']);
});

test('shake settlement handles exhausted free draws, rewards, and a partial batch', () => {
  assert.equal(shakeOutcome({ requested: 0 }).status, 'skipped');
  const result = shakeOutcome({ requested: 2, receipts: [{ rewards: [{ resource: 'gold', amount: 20 }, { resource: 'silver', amount: 500 }] }], error: '摇摇乐回执超时' });
  assert.equal(result.completed, 1);
  assert.equal(result.fatal, true);
  assert.deepEqual(result.movements, [{ resource: 'gold', direction: 'earned', amount: 20 }, { resource: 'silver', direction: 'earned', amount: 500 }]);
});

test('only an explicitly rejected legion donation is ignored', () => {
  const rejected = { type: 16, label: '军团捐献', status: 'rejected', errorCode: 105 };
  assert.equal(assistantOutcome({ clicked: true, projects: [rejected] }).error, undefined);
  assert.match(assistantOutcome({ clicked: true, projects: [{ ...rejected, status: 'pending' }] }).error, /回执/);
  assert.match(assistantOutcome({ clicked: true, projects: [{ ...rejected, type: 1 }] }).error, /项目未完成/);
});

test('both levy modes process pending events before a charge and newly generated events after the last charge', async () => {
  for (const settings of [{ stopPrice: 3 }, { budget: 2 }]) {
    const calls = [];
    const logs = [];
    const result = await playForceLevy(settings, {
      async open() { return { price: 2, gold: 500, popularity: 96, eventCount: 2 }; },
      async selectEvent(state) {
        calls.push(['event', state.popularity]);
        return { goldEarned: 5, silver: 10, next: { ...state, gold: state.gold + 5, eventCount: state.eventCount - 1,
          popularity: state.eventCount === 2 ? state.popularity : 100 } };
      },
      async collect(price) {
        calls.push(['collect', price]);
        return { spent: price, silver: 100, goldEarned: 0, next: { price: 3, gold: 508, popularity: 99, eventCount: 2 } };
      },
    }, { progress: message => logs.push(message) });
    assert.deepEqual(calls, [['event', 96], ['event', 96], ['collect', 2], ['event', 99], ['event', 99]]);
    assert.equal(result.completed, 1);
    assert.equal(result.status, 'completed');
    assert.deepEqual(result.movements, [
      { resource: 'gold', direction: 'spent', amount: 2 },
      { resource: 'silver', direction: 'earned', amount: 140 },
      { resource: 'gold', direction: 'earned', amount: 20 },
    ]);
    assert.match(result.details.join(' '), /处理征收事件 4 个.*民心 96.*100\/100/);
    assert.ok(logs.some(message => /民心.*优先处理征收事件/.test(message)));
  }
});

test('levy skips pending events with full popularity and stops on an unconfirmed event without making another charge', async () => {
  const full = levyGame([2, 3]);
  full.open = async () => ({ price: 2, gold: 500, popularity: 100, eventCount: 2 });
  full.selectEvent = async () => assert.fail('full popularity must leave events untouched');
  const report = await playForceLevy({ budget: 2 }, full);
  assert.deepEqual(full.charges, [2]);
  assert.equal(report.completed, 1);

  const failed = levyGame([2, 3]);
  failed.open = async () => ({ price: 2, gold: 500, popularity: 95, eventCount: 1 });
  failed.selectEvent = async () => { throw new Error('征收事件回执超时'); };
  const result = await playForceLevy({ budget: 2 }, failed);
  assert.equal(result.fatal, true);
  assert.match(result.error, /征收事件回执超时/);
  assert.deepEqual(failed.charges, []);
});

test('the browser adapter clicks select_a on the current first event and verifies the refreshed list', async () => {
  const calls = [];
  const listeners = new Map();
  const button = { interactable: true };
  const activeButton = { activeInHierarchy: true, getComponent: () => button };
  const initial = { forceCollectionNeedCoin: 50, popularity: 99, eventNum: 2, eventId: [8, 4] };
  const refreshed = { ...initial, popularity: 100, eventNum: 1, eventId: [4] };
  const role = { gold: 100, money: 1000 };
  const firstOption = { ...activeButton, emit(type, clicked) {
    calls.push('select_a');
    assert.equal(type, 'click');
    assert.equal(clicked, button);
    listeners.get('event')({ ret: 0 });
    panel._collectionInfo = refreshed;
    panel._eventId = 4;
    role.gold += 3;
    role.money += 10;
    listeners.get('refresh')(refreshed);
  } };
  const panel = {
    _onForeCollect() {}, _dataReady: true, _eventId: 8, _selectIndex: 0, _collectionInfo: initial,
    _eventRewards: [[{ costType: 2, value: 3 }]],
    node: { activeInHierarchy: true, getChildByName(name) {
      if (name === 'btn_force_collect') return activeButton;
      assert.equal(name, 'event_box');
      return { getChildByName(option) { assert.equal(option, 'select_a'); return firstOption; } };
    } },
  };
  const wrapper = { node: { activeInHierarchy: true }, _closeBtn: activeButton, _defaultId: 1,
    _menuViewMap: new Map([[1, { getComponents: () => [panel] }]]) };
  const modules = {
    Account: { default: { get: () => ({ role }) } },
    UIManager: { UIManager: { instance: { _state: 'normal', _loadingInfoAry: [], getView: () => wrapper } } },
    ViewEnum: { ViewModule: { COMMON_VIEW: 'common' } },
    GameEnum: { StateEnum: { NORMAL: 'normal' } },
    TypeEnum: { REWARD_GOODS_TYPE: { GOLD: 2 } },
    ProtocolBase: { Protocol: { S_2_C_EVENT_SELECT: 'event', S_2_C_LOAD_COLLECTION_INFO: 'refresh' } },
    Connection: { default: { get: () => ({ readyState: 1, on: (type, listener) => listeners.set(type, listener),
      off: type => listeners.delete(type) }) } },
  };
  const result = await levyTask.run({ evaluate(fn, args) {
    if (args[0] === 'open') return { price: 50, gold: 100, popularity: 99, eventCount: 2, firstEvent: 8 };
    if (args[0] === 'close') { calls.push('close'); return; }
    return runInNewContext(`(${fn})(...args)`, {
      args, window: { __require: name => modules[name] }, cc: {}, WebSocket: { OPEN: 1 },
      performance, setTimeout, crypto,
    });
  } }, { stopPrice: 50 });
  assert.equal(result.fatal, false);
  assert.deepEqual(calls, ['select_a', 'close']);
  assert.equal(listeners.size, 0);
  assert.deepEqual(result.movements, [
    { resource: 'silver', direction: 'earned', amount: 10 }, { resource: 'gold', direction: 'earned', amount: 3 },
  ]);
  assert.match(result.details.join(' '), /处理征收事件 1 个.*民心 99 → 100\/100/);
  assert.equal(panel._collectionInfo.eventNum, 1);
});
