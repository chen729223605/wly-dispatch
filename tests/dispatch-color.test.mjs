import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { runDispatch } from '../engine/tasks/dispatch.mjs';
import { connectDispatch } from '../engine/game/game-client.mjs';
import { validateRequest } from '../engine/core/daily-engine.mjs';
import { task } from '../engine/tasks/run.mjs';

const day = '2026-12-05';
const makeTask = (id, quality) => ({ id, quality, name: id, available: true });
function adapterFor(tasks, afterRefresh = []) {
  const calls = [];
  let list = tasks;
  const read = () => ({ day, tasks: list, dispatchedCount: list.filter(item => !item.available).length, canRefresh: true, refreshCost: 5 });
  return {
    calls, read,
    dispatch(id, _state, color) {
      calls.push(['dispatch', id, color]);
      list = list.map(item => item.id === id ? { ...item, available: false } : item);
      return { applied: true, state: read() };
    },
    refresh(_state, _remaining, color) {
      calls.push(['refresh', color]);
      list = list.map(item => item.available ? afterRefresh.find(next => next.id === item.id) ?? item : item);
      return { applied: true, state: read() };
    },
  };
}

const taskList = () => [makeTask('a', 'red'), makeTask('b', 'purple'), makeTask('c', 'green')];

test('军事派遣 retains its task id and defaults, with three validated color choices', () => {
  const settings = options => validateRequest({ serverId: 41, selection: [{ id: 'dispatch', options }] })[0].settings;
  assert.equal(task.name, '军事派遣');
  assert.deepEqual(task.options.color.values.map(({ label }) => label), ['全紫色', '紫色或红色', '不限制颜色']);
  assert.equal(settings({}).color, 'purple');
  assert.equal(settings({ color: 'purple-or-red' }).color, 'purple-or-red');
  assert.equal(settings({ color: 'any' }).color, 'any');
  assert.throws(() => settings({ color: 'red' }), /设置无效/);
});

test('each mode sends only eligible tasks in list order', async () => {
  for (const [color, ids] of [[undefined, ['b']], ['purple-or-red', ['a', 'b']], ['any', ['a', 'b', 'c']]]) {
    const adapter = adapterFor(taskList());
    const report = await runDispatch(adapter, { maxGold: 0, color });
    assert.equal(report.goldSpent, 0);
    assert.equal(report.dispatched, ids.length);
    assert.deepEqual(adapter.calls, ids.map(id => ['dispatch', id, color ?? 'purple']));
  }
});

test('combined mode refreshes within budget only when neither purple nor red is available', async () => {
  const refresh = adapterFor([makeTask('c', 'green')], [makeTask('c', 'red')]);
  const report = await runDispatch(refresh, { maxGold: 5, color: 'purple-or-red' });
  assert.equal(report.goldSpent, 5);
  assert.deepEqual(refresh.calls, [['refresh', 'purple-or-red'], ['dispatch', 'c', 'purple-or-red']]);
  const capped = adapterFor([makeTask('c', 'green')]);
  assert.equal((await runDispatch(capped, { maxGold: 4, color: 'purple-or-red' })).reason, 'gold-limit');
  assert.deepEqual(capped.calls, []);
  const matched = adapterFor(taskList());
  await runDispatch(matched, { maxGold: 100, maxDispatches: 2, color: 'purple-or-red' });
  assert.deepEqual(matched.calls, [['dispatch', 'a', 'purple-or-red'], ['dispatch', 'b', 'purple-or-red']]);
});

test('browser adapter checks current task colors before sending dispatch or refresh', async () => {
  const prefix = 'GENERAL_EXTRA_MILITARY_MASION_';
  const list = `C_2_S_${prefix}DISPATCH_LIST`;
  const listBegin = `S_2_C_${prefix}DISPATCH_LIST_BEGIN`;
  const listEnd = `S_2_C_${prefix}DISPATCH_LIST_END`;
  const dispatch = `C_2_S_${prefix}DISPATCH`;
  const dispatchDone = `S_2_C_${prefix}DISPATCH`;
  const refresh = `C_2_S_${prefix}FLUSH_TASK`;
  const listeners = new Map();
  const mutations = [];
  const serverTasks = [3, 4, 2].map(ident => ({ id: ident, ident, status: 0, generals: [{ needType: 1 }] }));
  const conn = {
    readyState: 1,
    on: (event, fn) => listeners.set(event, fn),
    off: event => listeners.delete(event),
    send(event, payload) {
      if (event === list || event === refresh) {
        if (event === refresh) mutations.push(event);
        listeners.get(listBegin)?.();
        listeners.get(listEnd)();
      } else if (event === dispatch) {
        mutations.push(payload.id);
        serverTasks.find(item => item.id === payload.id).status = 1;
        listeners.get(dispatchDone)(payload);
      } else assert.fail(`Unexpected request: ${event}`);
    },
  };
  const role = {
    gold: 100, command: { tasksList: serverTasks, disptachingGenerals: new Set() },
    general: { allGenerals: [{ id: 1, soldier_id_1: 1 }] },
  };
  const modules = {
    Account: { default: { get: () => ({ role, serverId: 86 }) } },
    Connection: { default: { get: () => conn } },
    ProtocolBase: { Protocol: new Proxy({}, { get: (_, name) => name }) },
    TypeEnum: { DISPATCH_STATUS_TYPE: { WILL: 0, ING: 1, GET: 2 } },
    StaticData: { default: { instance: { soldier: { getItemById: () => ({ type: 1 }) } } } },
  };
  const client = connectDispatch({
    evaluateExpression: source => runInNewContext(source, {
      window: { __require: name => modules[name] }, WebSocket: { OPEN: 1 }, crypto, setTimeout, clearTimeout,
      navigator: { locks: { request: (_name, _options, fn) => fn({}) } },
    }),
  });
  const state = await client.read();
  assert.deepEqual(Array.from(state.tasks, item => item.quality), ['red', 'purple', 2]);
  assert.equal((await client.refresh(state, 100, 'purple-or-red')).applied, false);
  assert.equal((await client.dispatch(3, state)).applied, false);
  assert.equal((await client.dispatch(3, state, 'purple-or-red')).applied, true);
  assert.equal((await client.dispatch(4, state, 'purple-or-red')).applied, true);
  assert.equal((await client.dispatch(2, state, 'purple-or-red')).applied, false);
  const onlyOther = await client.read();
  assert.equal((await client.refresh(onlyOther, 100, 'any')).applied, false);
  assert.equal((await client.refresh(onlyOther, 100, 'purple-or-red')).applied, true);
  assert.equal((await client.dispatch(2, onlyOther, 'any')).applied, true);
  assert.deepEqual(mutations, [3, 4, refresh, 2]);
});
