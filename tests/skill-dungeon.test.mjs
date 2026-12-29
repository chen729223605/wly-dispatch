import assert from 'node:assert/strict';
import test from 'node:test';
import { playSkillDungeon, skillBooks, task } from '../engine/tasks/skill-dungeon.mjs';
import { runInNewContext } from 'node:vm';
import { skillDungeonGame } from '../engine/tasks/skill-dungeon-game.mjs';
import { runDaily, validateRequest, summarize } from '../engine/core/daily-engine.mjs';

function mockDungeon(states, overrides = {}) {
  const calls = [];
  return { calls, order: [1, 5, 3], async select(id) { calls.push(['select', id]); return states[id]; },
    async buyOrder(book, current, required) {
      calls.push(['buyOrder', book.id, required]);
      if (overrides.buyOrder) return overrides.buyOrder(book, current, required);
      const gain = Math.max(10, required - current.orders);
      return { state: { ...current, orders: current.orders + gain, gold: current.gold - 8 }, spent: 8, gained: gain };
    },
    async reset(book, state) {
      calls.push(['reset', book.id]);
      if (overrides.reset) return overrides.reset(book, state);
      return { state: { ...state, left: 3, resets: state.resets + 1 }, spent: 20 };
    },
    async sweep(book, state) {
      calls.push(['sweep', book.id]);
      if (overrides.sweep) return overrides.sweep(book, state, calls);
      return { state: { ...state, left: 0 }, drop: book.id === 1 ? 6 : 0, orders: 9 };
    },
  };
}
const state = (left = 3, resets = 0, maxReset = 16) => ({ left, resets, maxReset, gold: 1000, orders: 500 });

test('skill books are registered by stable ID with verified Chinese names and safe defaults', () => {
  assert.equal(skillBooks.length, 17);
  assert.equal(skillBooks[0].name, '士气系辅助技能书');
  assert.deepEqual(skillBooks.slice(10, 12).map(book => book.id), [6, 4]);
  const request = options => ({ serverId: 86, selection: [{ id: task.id, options }] });
  assert.equal(skillBooks.find(book => book.id === 17).name, '万能技能书');
  assert.deepEqual(validateRequest(request())[0].settings, { books: [17], rounds: 'limit', autoBuyOrders: false });
  assert.deepEqual(validateRequest(request({ books: [] }))[0].settings, { books: [], rounds: 'limit', autoBuyOrders: false });
  assert.equal(validateRequest(request({ rounds: 1 }))[0].settings.rounds, 1);
  assert.deepEqual(validateRequest(request({ books: [5, 1], rounds: 'limit' }))[0].settings.books, [1, 5]);
  for (const options of [{ books: [19] }, { books: [1, 1] }, { books: '1' }, { rounds: 17 }]) {
    assert.throws(() => validateRequest(request(options)), /设置无效/);
  }
});

test('skill dungeon sweeps selected NPCs in map order and settles reset, drops, and army orders', async () => {
  const game = mockDungeon({ 1: state(), 5: state(), 3: state(0, 16) });
  const result = await playSkillDungeon({ books: [3, 5, 1], rounds: 2 }, game);
  assert.deepEqual(game.calls, [['select', 1], ['sweep', 1], ['reset', 1], ['sweep', 1],
    ['select', 5], ['sweep', 5], ['reset', 5], ['sweep', 5], ['select', 3]]);
  assert.equal(result.status, 'completed');
  assert.equal(result.completed, 4);
  assert.equal(result.requested, 4);
  assert.ok(result.details[2].includes('达到 VIP 次数上限'));
  assert.deepEqual(summarize([result], { gold: 1000 }, { gold: 960 }), { spent: 40, earned: 0, change: -40, incomplete: false });
  assert.equal(result.movements.filter(x => x.resource === '士气系辅助技能书').reduce((n, x) => n + x.amount, 0), 12);
  assert.equal(result.movements.filter(x => x.resource === 'militaryOrder').reduce((n, x) => n + x.amount, 0), 36);
});

test('until limit is capped at 16 rounds per NPC, and no extra reset is made at the end', async () => {
  const game = mockDungeon({ 1: state() });
  const result = await playSkillDungeon({ books: [1], rounds: 'limit' }, game);
  assert.equal(result.status, 'completed');
  assert.equal(result.completed, 16);
  assert.equal(game.calls.filter(([op]) => op === 'reset').length, 15);
});

test('the last allowed reset works and an exhausted NPC is skipped without spending', async () => {
  const game = mockDungeon({ 1: state(0, 15), 3: state(0, 16) });
  const result = await playSkillDungeon({ books: [1, 3], rounds: 'limit' }, game);
  assert.equal(result.completed, 1);
  assert.equal(result.requested, 1);
  assert.deepEqual(game.calls, [['select', 1], ['reset', 1], ['sweep', 1], ['select', 3]]);
});

test('a missing sweep receipt retains a confirmed reset and aborts the remaining NPCs', async () => {
  const game = mockDungeon({ 1: state(0), 5: state() }, { sweep() { throw Error('等待技能本扫荡回执超时'); } });
  const result = await playSkillDungeon({ books: [1, 5], rounds: 2 }, game);
  assert.match(result.error, /回执超时/);
  assert.equal(result.fatal, true);
  assert.equal(result.completed, 0);
  assert.deepEqual(result.movements, [{ resource: 'gold', direction: 'spent', amount: 20 }]);
  assert.ok(!game.calls.some(([, id]) => id === 5));
});

test('missing loot keeps the confirmed round and spending but aborts further actions', async () => {
  const game = mockDungeon({ 1: state(0), 5: state() }, { sweep(_book, current) {
    return { state: { ...current, left: 0 }, drop: null, orders: 9 };
  } });
  const result = await playSkillDungeon({ books: [1, 5], rounds: 2 }, game);
  assert.equal(result.completed, 1);
  assert.equal(result.status, 'partial');
  assert.equal(result.fatal, true);
  assert.match(result.error, /掉落/);
  assert.match(result.details[0], /数量待核对/);
  assert.deepEqual(result.movements, [
    { resource: 'gold', direction: 'spent', amount: 20 },
    { resource: 'militaryOrder', direction: 'spent', amount: 9 },
  ]);
  assert.deepEqual(game.calls, [['select', 1], ['reset', 1], ['sweep', 1]]);
});

test('stopping at a sweep boundary preserves the result and avoids the next reset', async () => {
  const stop = new AbortController();
  const game = mockDungeon({ 1: state() }, { sweep(_book, current) {
    stop.abort();
    return { state: { ...current, left: 0 }, drop: 0, orders: 9 };
  } });
  const result = await playSkillDungeon({ books: [1], rounds: 3 }, game, { signal: stop.signal });
  assert.deepEqual(game.calls, [['select', 1], ['sweep', 1]]);
  assert.equal(result.completed, 1);
  assert.match(result.details[0], /已停止/);
});

test('empty and locked selections do not claim a sweep or charge', async () => {
  const unused = await task.run({}, { books: [], rounds: 1 });
  assert.equal(unused.status, 'skipped');
  const result = await playSkillDungeon({ books: [1, 5], rounds: 1 }, mockDungeon({ 1: { reason: '尚未通关' }, 5: { ...state(), orders: 2 } }));
  assert.equal(result.status, 'skipped');
  assert.match(result.details[0], /尚未通关/);
  assert.match(result.details[1], /军令不足/);
  assert.equal(result.movements.length, 0);
});

test('an unavailable skill NPC reports a skip and the daily queue reaches vitality rewards', async () => {
  const npc = { ident: 2147, qtyLimit: 3, Reward: [{ costType: 53, value: 17 }] };
  const map = {
    node: { activeInHierarchy: true }, _curId: 147, _npcNodeMap: new Map(),
    _template: { type: 5, campaign_data: { Object: { [npc.ident]: npc } } },
  };
  const modules = {
    ViewEnum: { ViewModule: { CAMPAIGN_VIEW: 'map' } },
    UIManager: { UIManager: { instance: { getView: id => id === 'map' ? map : undefined } } },
    Connection: { default: { get: () => ({ readyState: 1 }) } },
    Account: { default: { get: () => ({ role: {} }) } },
    ProtocolBase: { Protocol: {} },
    CampaignEnum: { CampaignTypeEnum: { SKILL_ACTIVITY: 5 } },
    TypeEnum: { REWARD_GOODS_TYPE: { SKILL_CARD: 53 } },
  };
  let clock = 0;
  const actions = [];
  const progress = [];
  const context = {
    prepare() { actions.push('city'); },
    snapshot: () => ({ gold: 500 }),
    close() {},
    evaluate(fn, args) {
      if (fn.name === 'collectVitalityRewards') {
        actions.push('vitality');
        return { tasks: 0, chests: [{}], sign: '已领取', credit: 50, errors: [], goldSpent: 0 };
      }
      const { action } = args[0];
      actions.push(action);
      if (action === 'open') return { books: [{ id: 17, npcId: npc.ident, instanceId: 147 }] };
      assert.equal(action, 'select');
      return runInNewContext(`(${fn.toString()})(...args)`, {
        args, window: { __require: id => modules[id] }, WebSocket: { OPEN: 1 },
        performance: { now: () => clock },
        setTimeout: (callback, ms) => { clock += ms; queueMicrotask(callback); },
      });
    },
  };
  const result = await runDaily({ serverId: 41, selection: [{ id: task.id }, { id: 'vitality-rewards' }] }, {
    lock: callback => callback(), connect: () => context,
    emit: event => { if (event.type === 'task-progress') progress.push(event.message); },
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.results.map(entry => [entry.id, entry.status]), [[task.id, 'skipped'], ['vitality-rewards', 'completed']]);
  assert.match(result.results[0].message, /万能技能书.*NPC 未解锁或未显示/);
  assert.ok(progress.some(message => /NPC 未解锁或未显示/.test(message)));
  assert.deepEqual(actions, ['city', 'open', 'select', 'city', 'city', 'vitality']);
});


test('automatically buys only when the next selected sweep lacks orders and accounts for gold', async () => {
  const game = mockDungeon({ 1: state(3, 0, 16) });
  game.order = [1];
  const initial = { ...state(), orders: 2 };
  game.select = async id => { game.calls.push(['select', id]); return initial; };
  const result = await playSkillDungeon({ books: [1], rounds: 1, autoBuyOrders: true }, game);
  assert.deepEqual(game.calls, [['select', 1], ['buyOrder', 1, 9], ['sweep', 1]]);
  assert.equal(result.completed, 1);
  assert.deepEqual(result.movements.slice(0, 2), [
    { resource: 'gold', direction: 'spent', amount: 8 },
    { resource: 'militaryOrder', direction: 'earned', amount: 10 },
  ]);
  assert.deepEqual(summarize([result], { gold: 100 }, { gold: 92 }),
    { spent: 8, earned: 0, change: -8, incomplete: false });
  const orderSpent = result.movements.find(item => item.resource === 'militaryOrder' && item.direction === 'spent');
  assert.equal(orderSpent.amount, 9);
});


test('buys only as many order packets as needed to cover the next sweep', async () => {
  const game = mockDungeon({ 1: { ...state(), orders: 2, gold: 100 } }, {
    buyOrder: async (_book, current) => {
      const cost = current.gold > 95 ? 5 : 8;
      return { state: { ...current, orders: current.orders + 5, gold: current.gold - cost },
        spent: cost, gained: 5 };
    },
  });
  game.order = [1];
  const result = await playSkillDungeon({ books: [1], rounds: 1, autoBuyOrders: true }, game);
  assert.deepEqual(game.calls, [
    ['select', 1], ['buyOrder', 1, 9], ['buyOrder', 1, 9], ['sweep', 1],
  ]);
  assert.deepEqual(result.movements.filter(item => item.resource === 'gold'), [
    { resource: 'gold', direction: 'spent', amount: 5 },
    { resource: 'gold', direction: 'spent', amount: 8 },
  ]);
  assert.match(result.details[0], /确认金币支出 13 金币 · 购买军令 10/);
});

test('automatic army order purchase stays disabled by default', async () => {
  const game = mockDungeon({ 1: { ...state(), orders: 2 } });
  game.order = [1];
  const result = await playSkillDungeon({ books: [1], rounds: 1, autoBuyOrders: false }, game);
  assert.equal(result.completed, 0);
  assert.match(result.details[0], /军令不足/);
  assert.equal(game.calls.some(([op]) => op === 'buyOrder'), false);
});

test('army order purchase limit or insufficient gold stops before sweeping', async () => {
  const game = mockDungeon({ 1: { ...state(), orders: 0 } }, {
    buyOrder: async () => ({ reason: '军令购买次数已达上限' }),
  });
  game.order = [1];
  const result = await playSkillDungeon({ books: [1], rounds: 1, autoBuyOrders: true }, game);
  assert.equal(result.completed, 0);
  assert.match(result.details[0], /军令购买次数已达上限/);
  assert.equal(game.calls.some(([op]) => op === 'sweep'), false);
});


test('a mismatched army order purchase never proceeds to the sweep', async () => {
  const game = mockDungeon({ 1: { ...state(), orders: 0 } }, {
    buyOrder: async (_book, current) => ({
      state: { ...current, orders: current.orders + 10, gold: current.gold - 8 }, spent: 7, gained: 10,
    }),
  });
  game.order = [1];
  const result = await playSkillDungeon({ books: [1], rounds: 1, autoBuyOrders: true }, game);
  assert.equal(result.fatal, true);
  assert.equal(result.goldAccountingComplete, false);
  assert.match(result.error, /军令购买回执与军令或金币变化不符/);
  assert.equal(game.calls.some(([op]) => op === 'sweep'), false);
});

test('an uncertain army order purchase preserves prior charges and halts all selected books', async () => {
  const game = mockDungeon({ 1: { ...state(), orders: 0 }, 5: state() }, {
    buyOrder: async () => { throw Error('等待购买军令回执超时'); },
  });
  const result = await playSkillDungeon({ books: [1, 5], rounds: 1, autoBuyOrders: true }, game);
  assert.equal(result.fatal, true);
  assert.equal(result.goldAccountingComplete, false);
  assert.match(result.error, /购买军令回执超时/);
  assert.equal(game.calls.some(([, id]) => id === 5), false);
  assert.equal(result.unverified.includes('技能本军令购买金币支出'), true);
});

test('skill dungeon waits for the late-loading main-city skill entrance', async () => {
  let loaded = false;
  let clock = 0;
  let listener;
  const passed = [2147];
  const node = { activeInHierarchy: true };
  const campaign = { curPassNpcAry: passed };
  const role = { level: 300, campaign };
  const map = { node, _curId: 147, _npcNodeMap: new Map([[2147, node]]),
    _template: { type: 5, campaign_data: { Object: { 2147: {
      ident: 2147, premiseObjectId: 0, qtyLimit: 3, Reward: [{ costType: 53, value: 1 }],
    } } } } };
  const grid = { getChildByName: () => node };
  const top = {
    getChildByName: () => ({ getChildByName: () => grid }),
    getComponents: () => [{ _gridLayout: grid, _skillCopyId: 147,
      _onGridBtnClick() { listener({ instance_id: 147, npc_id_ary: passed }); },
    }],
  };
  const menu = { node: { activeInHierarchy: true, getChildByName: () => loaded ? top : null } };
  const modules = {
    ViewEnum: { ViewModule: { MENU_VIEW: 'menu', CAMPAIGN_VIEW: 'map' } },
    UIManager: { UIManager: { instance: { getView: id => id === 'menu' ? menu : map } } },
    Connection: { default: { get: () => ({ readyState: 1, on: (_type, callback) => { listener = callback; }, off() {} }) } },
    Account: { default: { get: () => ({ role }) } },
    ProtocolBase: { Protocol: { S_2_C_ACTIVITY_INSTANCE_INFO: 1 } },
    CampaignEnum: { CampaignTypeEnum: { SKILL_ACTIVITY: 5 } },
    TypeEnum: { REWARD_GOODS_TYPE: { SKILL_CARD: 53 } },
  };
  const context = {
    evaluate(fn, args) {
      return runInNewContext('(' + fn.toString() + ')(...args)', {
        args, window: { __require: id => modules[id] }, WebSocket: { OPEN: 1 }, cc: {}, crypto,
        performance: { now: () => clock },
        setTimeout: (callback, ms) => { clock += ms; loaded = true; queueMicrotask(callback); },
      });
    },
  };
  const dungeon = await skillDungeonGame(context, skillBooks, 20);
  assert.deepEqual([...dungeon.order ?? []], [1]);
});


test('a reset detail without day verification must not trigger a sweep', async () => {
  const node = { activeInHierarchy: true };
  const npc = { ident: 7, qtyLimit: 3, Reward: [{ costType: 53, value: 1 }] };
  const map = { node, _curId: 147, _template: { type: 5, campaign_data: { Object: { 7: npc } } } };
  const view = { node, _npcInfo: npc, _day395: () => false,
    _data: { instance_id: 147, npc_id: 7, counts: 3, force_couts: 1, is_pass: 1 },
    _onMopUpBtn() { assert.fail('unverified sweep'); } };
  const role = { gold: 100, militaryOrder: 20, charInfo: { vip_level: 2 } };
  const modules = {
    ViewEnum: { ViewModule: { CAMPAIGN_VIEW: 'map', PRE_FIGHT_VIEW: 'detail' } },
    UIManager: { UIManager: { instance: { getView: id => id === 'map' ? map : view } } },
    Account: { default: { get: () => ({ role }) } },
    Connection: { default: { get: () => ({ readyState: 1, on() {}, off() {} }) } },
    ProtocolBase: { Protocol: {} },
    CampaignEnum: { CampaignTypeEnum: { SKILL_ACTIVITY: 5 } },
    TypeEnum: { REWARD_GOODS_TYPE: { SKILL_CARD: 53 } },
  };
  let clock = 0;
  const context = { evaluate(fn, args) {
    if (args[0].action === 'open') return { books: [{ id: 1, npcId: 7, instanceId: 147 }] };
    return runInNewContext('(' + fn.toString() + ')(...args)', {
      args, window: { __require: id => modules[id] }, WebSocket: { OPEN: 1 }, crypto,
      performance: { now: () => clock },
      setTimeout(callback, ms) { clock += ms; queueMicrotask(callback); },
    });
  } };
  const game = await skillDungeonGame(context, skillBooks, 20);
  const result = await game.sweep({ id: 1 }, state(3, 1));
  assert.match(result.reason, /当日次数尚未核实/);
  assert.equal(result.state.left, 3);
});

test('game adapter buys one order packet and verifies purchase receipt, count, and gold', async () => {
  const listeners = new Map();
  const role = { militaryOrder: 2, gold: 100, charInfo: { buy_military_times: 4, vip_level: 1 },
    getDiscountById: () => 1 };
  const conn = { readyState: 1, on: (type, callback, id) => listeners.set(id, { type, callback }),
    off: (_type, id) => listeners.delete(id) };
  const logic = { checkOrder: () => true, _buyOrder() {
    role.militaryOrder += 5; role.gold -= 7; role.charInfo.buy_military_times++;
    const listener = [...listeners.values()].find(item => item.type === 'buy');
    listener.callback({ result: 0 });
  } };
  const modules = {
    ViewEnum: { ViewModule: {} },
    UIManager: { UIManager: { instance: { getView: () => undefined } } },
    Connection: { default: { get: () => conn } },
    Account: { default: { get: () => ({ role }) } },
    ProtocolBase: { Protocol: { S_2_C_BUY_MILITYORDER_RES: 'buy' } },
    CampaignEnum: { CampaignTypeEnum: {} },
    TypeEnum: { REWARD_GOODS_TYPE: {} },
    Formula: { Formula: { getBuyOrderCost: () => 7 } },
    CommonLogic: { CommonLogic: { instance: logic } },
  };
  const context = { evaluate(fn, args) {
    if (args[0]?.action === 'open') return { books: [{ id: 1, npcId: 1, instanceId: 1 }] };
    return runInNewContext('(' + fn.toString() + ')(...args)', { args, window: { __require: id => modules[id] },
      WebSocket: { OPEN: 1 }, cc: {}, crypto, performance, setTimeout, clearTimeout });
  } };
  const game = await skillDungeonGame(context, skillBooks, 20);
  const expectedState = { left: 3, resets: 0, maxReset: 2, gold: 100, orders: 2 };
  const result = await game.buyOrder({ id: 1 }, expectedState, 9);
  assert.equal(result.spent, 7);
  assert.equal(result.gained, 5);
  assert.equal(result.state.gold, 93);
  assert.equal(result.state.orders, 7);
  assert.equal(role.charInfo.buy_military_times, 5);
  assert.equal(listeners.size, 0);
});

test('game adapter refuses an unaccepted army order purchase before sending it', async () => {
  let calls = 0;
  const role = { militaryOrder: 2, gold: 100, charInfo: { buy_military_times: 4, vip_level: 1 },
    getDiscountById: () => 1 };
  const modules = {
    ViewEnum: { ViewModule: {} }, UIManager: { UIManager: { instance: { getView: () => undefined } } },
    Connection: { default: { get: () => ({ readyState: 1, on() {}, off() {} }) } },
    Account: { default: { get: () => ({ role }) } },
    ProtocolBase: { Protocol: { S_2_C_BUY_MILITYORDER_RES: 'buy' } },
    CampaignEnum: { CampaignTypeEnum: {} }, TypeEnum: { REWARD_GOODS_TYPE: {} },
    Formula: { Formula: { getBuyOrderCost: () => 7 } },
    CommonLogic: { CommonLogic: { instance: { checkOrder: () => false, _buyOrder: () => calls++ } } },
  };
  const context = { evaluate(fn, args) {
    if (args[0]?.action === 'open') return { books: [{ id: 1, npcId: 1, instanceId: 1 }] };
    return runInNewContext('(' + fn.toString() + ')(...args)', { args, window: { __require: id => modules[id] },
      WebSocket: { OPEN: 1 }, cc: {}, crypto, performance, setTimeout, clearTimeout });
  } };
  const game = await skillDungeonGame(context, skillBooks, 20);
  const result = await game.buyOrder({ id: 1 }, { left: 3, resets: 0, maxReset: 2, gold: 100, orders: 2 }, 9);
  assert.match(result.reason, /购买次数已达上限/);
  assert.equal(calls, 0);
});

test('skill targets use today’s server count, including a paid reset still available after relog', async () => {
  const game = mockDungeon({ 1: state(0, 1), 5: state(3, 1), 3: state(0, 0) });
  const result = await playSkillDungeon({ books: [1, 5, 3], rounds: 2 }, game);
  assert.deepEqual(game.calls, [['select', 1], ['select', 5], ['sweep', 5], ['select', 3], ['reset', 3], ['sweep', 3]]);
  assert.equal(result.completed, 2);
  assert.equal(result.requested, 2);
  assert.match(result.details[0], /今日已扫荡 2\/2.*今日已重置 1\/16.*达到今日目标/);
  assert.match(result.details[1], /今日已扫荡 2\/2.*本轮扫荡 1 次.*本轮重置 0 次/);
  assert.deepEqual(result.movements.filter(item => item.resource === 'gold'), [{ resource: 'gold', direction: 'spent', amount: 20 }]);
});
