import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { runDaily } from '../engine/core/daily-engine.mjs';
import { task as largess } from '../engine/tasks/largess.mjs';
import { task as ancient } from '../engine/tasks/ancient-city.mjs';

test('a hidden largess button in the city skips without claiming a reward', async () => {
  const button = { activeInHierarchy: false };
  const menu = { getChildByName: name => name === 'btnLargress' ? button : menu };
  const ui = { getView: kind => ({ node: kind === 'menu' ? menu : { activeInHierarchy: true } }) };
  const modules = {
    Account: { default: { get: () => ({ serverId: 86, role: { nation: { isShowLagress: false } } }) } },
    Connection: { default: { get: () => ({ readyState: 1 }) } },
    UIManager: { UIManager: { instance: ui } },
    ViewEnum: { ViewModule: { MAIN_CITY_VIEW: 'city', MENU_VIEW: 'menu' } },
    ProtocolBase: { Protocol: {} },
  };
  const result = await largess.run({
    evaluate: fn => runInNewContext(`(${fn})()`, {
      window: { __require: name => modules[name] }, WebSocket: { OPEN: 1 },
      navigator: { locks: { request: (_name, _options, run) => run({}) } },
    }),
  });
  assert.equal(result.status, 'skipped');
  assert.match(result.message, /暂无可领取/);
});

test('largess and ancient city recover once for a missing entrance and never retry a receipt timeout', async () => {
  for (const task of [largess, ancient]) {
    const steps = [];
    const evaluate = () => {
      steps.push('check');
      return { needsMainCity: true };
    };
    const context = { prepare: () => steps.push('prepare'), evaluate, evaluateExpression: evaluate };
    await assert.rejects(task.run(context, {}), { name: 'TaskUnavailableError' });
    assert.deepEqual(steps, ['check', 'prepare', 'check']);
    steps.length = 0;
    const timeout = () => {
      steps.push('sent');
      throw new Error('回执超时');
    };
    await assert.rejects(task.run({ ...context, evaluate: timeout, evaluateExpression: timeout }, {}), /回执超时/);
    assert.deepEqual(steps, ['sent']);
  }
});

async function simulateStable({ mansionDelay = 0, horseDelay = 0, receiptDelay = 0, failRecovery = false, prices = [20], startCount = 0, mode, discount = 1 } = {}) {
  const request = { serverId: 111, selection: [{ id: 'stable', options: mode ? { mode } : {} }, { id: 'largess' }] };
  let now = 0;
  let nextTimer = 0;
  const timers = new Map();
  const schedule = (callback, ms) => {
    const id = ++nextTimer;
    timers.set(id, { time: now + ms, callback });
    return id;
  };
  async function evaluateInGame(fn, args, timeout) {
    let result;
    let error;
    let settled = false;
    const deadline = now + timeout;
    const response = runInNewContext(`(${fn})(...args)`, {
      args,
      window: { __require: name => modules[name] },
      performance: { now: () => now },
      setTimeout: schedule,
      clearTimeout: id => timers.delete(id),
      WebSocket: { OPEN: 1 },
      crypto,
      navigator: { locks: { request: (_name, _options, run) => run({}) } },
    });
    Promise.resolve(response).then(value => { result = value; settled = true; }, failure => { error = failure; settled = true; });
    for (;;) {
      await setImmediate();
      if (settled) {
        if (error) throw error;
        return result;
      }
      const [id, timer] = [...timers].sort((left, right) => left[1].time - right[1].time)[0] ?? [];
      if (!timer || timer.time > deadline) throw new Error('Runtime.evaluate 超时');
      timers.delete(id);
      now = timer.time;
      timer.callback();
    }
  }

  let interactions = 0;
  let otherTasks = 0;
  let prepareCalls = 0;
  let mansionReady = Infinity;
  let horseReady = Infinity;
  const horse = { blood: 1, name: '测试马匹', isTrain: true };
  const node = { activeInHierarchy: true };
  const stable = {
    get isHorseInfoReady() { return now >= horseReady; },
    curRushTrainNum: startCount, get lashRushNum() { return prices.length - this.curRushTrainNum; },
    getHorseByBloodId: () => horse, getCurPaymentVal() { return prices[this.curRushTrainNum]; },
  };
  const role = { stable, gold: 500, getDiscountById: () => discount };
  const protocol = { C_2_S_HORSE_INFO: 1, S_2_C_HORSE_INFO: 2, C_2_S_HORSE_TRAIN_RUSH: 3, S_2_C_HORSE_TRAIN_RUSH: 4 };
  const listeners = new Map();
  const conn = {
    readyState: 1,
    on: (type, listener) => listeners.set(type, listener),
    off: type => listeners.delete(type),
    send(type) {
      if (type === protocol.C_2_S_HORSE_INFO) {
        schedule(() => listeners.get(2)?.({ rushTrainNum: stable.curRushTrainNum }), 10);
      } else {
        assert.equal(type, protocol.C_2_S_HORSE_TRAIN_RUSH);
        interactions++;
        if (Number.isFinite(receiptDelay)) schedule(() => {
          role.gold -= Math.trunc(stable.getCurPaymentVal() * discount);
          stable.curRushTrainNum++;
          listeners.get(4)?.({ blood: horse.blood });
        }, receiptDelay);
      }
    },
  };
  const ui = {
    show(kind) {
      if (kind === 'mansion') mansionReady = now + mansionDelay;
      if (kind === 'stable') horseReady = now + horseDelay;
    },
    getView(kind) {
      if (kind === 'mansion' && now >= mansionReady) return { node, _btnHorse: node };
      if (kind === 'stable' && now >= horseReady) return { node, _horseData: horse, _rushBtn: { node, interactable: true } };
    },
  };
  const modules = {
    Account: { default: { get: () => ({ serverId: 111, role }) } },
    Connection: { default: { get: () => conn } },
    UIManager: { UIManager: { instance: ui } },
    ViewEnum: { ViewModule: { MANSION_VIEW: 'mansion', STABLE_VIEW: 'stable' } },
    ProtocolBase: { Protocol: protocol },
    TypeEnum: { DISCOUNT_TYPE: { HORSE_INTERACT: 1 } },
  };
  const report = await runDaily(request, {
    lock: run => run(),
    connect: async () => ({
      snapshot: async () => ({ gold: role.gold }),
      prepare: async () => {
        if (++prepareCalls === 2 && failRecovery) throw new Error('主城菜单加载超时');
      },
      close() {},
      evaluate(fn, args, timeout) {
        if (fn.name === 'claimLargess') { otherTasks++; return null; }
        return evaluateInGame(fn, args, timeout);
      },
    }),
  });
  return { report, interactions, otherTasks };
}

test('slow mansion, horse data and interaction receipt succeed without resending', async () => {
  const { report, interactions, otherTasks } = await simulateStable({ mansionDelay: 19000, horseDelay: 23000, receiptDelay: 11000, prices: [20, 60] });
  assert.equal(report.results[0].status, 'completed');
  assert.deepEqual(report.summary, { spent: 80, earned: 0, change: -80, incomplete: false });
  assert.equal(interactions, 2);
  assert.equal(otherTasks, 1);
});

test('horse UI timeout before interaction skips the task and resumes after returning to the city', async () => {
  const { report, interactions, otherTasks } = await simulateStable({ horseDelay: Infinity });
  assert.equal(report.results[0].status, 'skipped');
  assert.match(report.results[0].message, /马场界面加载超时/);
  assert.deepEqual(report.summary, { spent: 0, earned: 0, change: 0, incomplete: false });
  assert.equal(interactions, 0);
  assert.equal(otherTasks, 1);
});

test('a missing paid interaction receipt still stops the run without resending', async () => {
  const { report, interactions, otherTasks } = await simulateStable({ receiptDelay: Infinity, prices: [20] });
  assert.equal(report.status, 'failed');
  assert.match(report.reason, /服务器回执超时/);
  assert.equal(interactions, 1);
  assert.equal(otherTasks, 0);
});

test('other tasks cannot run when the city does not recover after a horse UI timeout', async () => {
  const { report, interactions, otherTasks } = await simulateStable({ horseDelay: Infinity, failRecovery: true });
  assert.equal(report.status, 'failed');
  assert.match(report.reason, /主城菜单加载超时/);
  assert.equal(interactions, 0);
  assert.equal(otherTasks, 0);
});

test('enabled paid horse interaction resumes below 300 from the current server count', async () => {
  const { report, interactions } = await simulateStable({ prices: [0, 20, 100, 300], startCount: 1, mode: 'until300' });
  assert.equal(interactions, 2);
  assert.equal(report.summary.spent, 120);
  assert.match(report.results[0].details.join(' '), /达到 300 金币/);
});

test('two horse interactions can resume at the 300 tier and stop after two receipts', async () => {
  const { report, interactions } = await simulateStable({ prices: [20, 300, 300, 300], startCount: 1, discount: 0.8 });
  assert.equal(interactions, 2);
  assert.equal(report.results[0].requested, 2);
  assert.equal(report.summary.spent, 480);
});

test('the 300 mode stops before the 300 tier even with a discount', async () => {
  const discounted = await simulateStable({ prices: [20, 250, 300, 300], discount: 0.8, mode: 'until300' });
  assert.equal(discounted.interactions, 2);
  assert.equal(discounted.report.summary.spent, 216);
});
