import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { runDaily, summarize, validateRequest } from '../engine/core/daily-engine.mjs';
import { taskCatalog } from '../engine/tasks/task-registry.mjs';
import { planRefinementExchange } from '../engine/tasks/refinement-stone-exchange.mjs';
import { assistantOutcome, trackAssistantReceipts } from '../engine/tasks/assistant.mjs';
import { evaluate, movement, outcome, withRunLock } from '../engine/core/task-kit.mjs';

const noLock = action => action();
const pick = (...ids) => ({ serverId: 111, selection: ids.map(id => ({ id })) });

function simulated(plan, startingGold = 500) {
  let gold = startingGold;
  const steps = [];
  return {
    steps,
    async connect() {
      return {
        async snapshot() { return { gold }; },
        async prepare() { steps.push('prepare'); },
        async evaluate(fn, args) {
          steps.push(fn.name);
          return plan[fn.name](args, change => { gold += change; });
        },
        async evaluateExpression(expression) { return plan.evaluateExpression(expression); },
        close() { steps.push('close'); },
      };
    },
  };
}

test('19 tasks are registered, ordered, and settings are validated', () => {
  assert.equal(taskCatalog.length, 19);
  assert.equal(taskCatalog.at(-1).id, 'vitality-rewards');
  assert.equal(new Set(taskCatalog.map(task => task.id)).size, 19);
  assert.equal(taskCatalog.filter(task => task.defaultChecked).length, 19);
  assert.equal(validateRequest({ serverId: 111, selection: [{ id: 'force-levy' }] })[0].settings.stopPrice, 20);
  const valid = validateRequest({ serverId: 111, selection: [
    { id: 'vitality-rewards', options: { double: false } }, { id: 'dispatch', options: { maxGold: 0 } },
    { id: 'ancient-city', options: { maxRounds: null } },
  ] });
  assert.deepEqual(valid.map(item => item.settings), [
    { color: 'purple', maxDispatches: 10, maxGold: 0 }, { maxRounds: null, buyRounds: null }, { double: false, chests: true, sign: true },
  ]);
  assert.throws(() => validateRequest({ serverId: 111, selection: [{ id: 'dispatch', options: { maxGold: 10001 } }] }), /设置无效/);
  assert.throws(() => validateRequest(pick('stable', 'stable')), /重复/);
});

test('points exchange adapts to the daily limit and the available points', async () => {
  assert.deepEqual(planRefinementExchange(6, 4, 6, 800, 100), { count: 2, reason: '今日剩余 2 次' });
  assert.deepEqual(planRefinementExchange(6, 6, 6, 800, 100), { count: 0, reason: '今日剩余 0 次' });
  assert.deepEqual(planRefinementExchange(6, 0, 6, 200, 100), { count: 1, reason: '积分不足' });
  assert.equal(planRefinementExchange(6, 0, 6, 100, 100).count, 0);
  assert.equal(planRefinementExchange(6, 0, 6, 201, 100).count, 2);
  assert.throws(() => planRefinementExchange(6, NaN, 6, 800, 100), /无法核实/);
  for (const completed of [2, 0]) {
    const game = simulated({ evaluateExpression: () => ({ completed, quantity: 6, spent: completed * 100, awarded: completed * 40 }) });
    const { results } = await runDaily(pick('refinement-stone-exchange'), { lock: noLock, connect: game.connect });
    assert.equal(results[0].status, completed ? 'partial' : 'skipped');
    assert.match(results[0].message, new RegExp(`${completed}/6`));
  }
});

test('points exchange keeps prior defaults and accepts all 15 configured goods', async () => {
  const catalog = taskCatalog.find(task => task.id === 'refinement-stone-exchange');
  assert.equal(catalog.name, '积分兑换');
  assert.equal(catalog.options.product.values.length, 15);
  assert.equal(catalog.options.quantity.max, 303);
  assert.deepEqual(validateRequest(pick(catalog.id))[0].settings, { product: 30, quantity: 6 });
  const maxRequest = pick(catalog.id);
  maxRequest.selection[0].options = { product: 30, quantity: 303 };
  assert.equal(validateRequest(maxRequest)[0].settings.quantity, 303);
  maxRequest.selection[0].options.quantity = 304;
  assert.throws(() => validateRequest(maxRequest), /设置无效/);
  const game = simulated({ evaluateExpression(expression) {
    assert.match(expression, /{"quantity":1,"product":{"id":17,/);
    return { completed: 1, quantity: 1, spent: 20000, awarded: 1 };
  } });
  const request = pick(catalog.id);
  request.selection[0].options = { product: 17, quantity: 6 };
  const { results } = await runDaily(request, { lock: noLock, connect: game.connect });
  assert.ok(results[0].message.includes('司马攸兑换 1/1'));
  assert.deepEqual(results[0].movements, [movement('arenaPoints', 'spent', 20000), movement('司马攸', 'earned', 1)]);
});

test('assistant binds normal and elite receipts and preserves confirmed spend with partial data', () => {
  const tracker = trackAssistantReceipts((response, reply) => response === 2 || reply.errCode === 0, 2);
  tracker.sent(1, 4, '巡查', 4);
  tracker.sent(1, 5, '征收', 5);
  tracker.sent(2, 102, '精英副本（副本 102）', 20);
  tracker.sent(2, 103, '精英副本（副本 103）', 20);
  tracker.sent(1, 6, '试炼', 6);
  tracker.sent(1, 7, '委派', 7);
  const decode = (...events) => accept => events.forEach(accept);
  tracker.receive(1, { ident: 4, errCode: 0 }, decode({ type: 7, cost_gold: 999 }, { type: 4, cost_gold: 30, rewards: [] }, { type: 4, cost_gold: 30, rewards: [] }));
  tracker.receive(1, { ident: 4, errCode: 0 }, decode({ type: 4, cost_gold: 30, rewards: [] }));
  tracker.receive(1, { ident: 5, errCode: 0 }, decode({ type: 5, cost_gold: 0, rewards: [] }));
  tracker.receive(2, { ident: 103 }, decode({ type: 20, cost_gold: 0, rewards: [] }));
  tracker.receive(2, { ident: 102 }, decode({ type: 20, cost_gold: 0, rewards: [] }));
  tracker.receive(1, { ident: 6, errCode: 2 }, decode({ type: 6, errorCode: 2 }));
  tracker.receive(1, { ident: 7, errCode: 0 }, decode({ type: 7 }));
  assert.equal(tracker.pendingCount, 0);
  const result = assistantOutcome({ clicked: true, projects: tracker.requests });
  assert.deepEqual(result.movements, [movement('gold', 'spent', 30)]);
  assert.deepEqual(result.details, ['巡查 · 30 金币', '征收 · 0 金币', '精英副本（副本 102） · 0 金币',
    '精英副本（副本 103） · 0 金币', '试炼 · 游戏未执行（错误码 2）', '委派 · 金币消耗未核实 · 部分金币收入未核实']);
  assert.deepEqual(summarize([result], { gold: 500 }, { gold: 470 }), { spent: 30, earned: 0, change: -30, incomplete: true });
  const known = assistantOutcome({ clicked: true, projects: tracker.requests.slice(0, 4) });
  assert.deepEqual(summarize([known], { gold: 500 }, { gold: 470 }), { spent: 30, earned: 0, change: -30, incomplete: false });
});

test('assistant replays realm 86 gold earnings and skips rejected legion donation', () => {
  const gold = 2;
  const tracker = trackAssistantReceipts((_response, reply) => reply.errCode === 0, gold);
  function record(ident, label, cost, rewards, errCode = 0) {
    const event = { type: ident, cost_gold: cost, rewards, errorCode: errCode };
    tracker.sent(1, ident, label, ident);
    tracker.receive(1, { ident, errCode }, accept => { accept(event); accept(event); });
  }
  record(7, '领取俸禄', 0, [{ type: gold, value: 5 }]);
  record(0, '征收', 0, [{ type: gold, value: 40 }, { type: gold, value: 5 }]);
  record(4, '民居巡查', 0, [{ type: gold, value: 0, num: 44 }, { type: 1, value: 5000 }]);
  record(19, '投资', 100, []);
  record(29, '城战', 1600, []);
  record(5, '作坊', 50, []);
  record(8, '打猎', 180, []);
  record(30, '商旅', 2800, []);
  record(22, '海盗', 90, []);
  record(16, '军团捐献', undefined, undefined, 105);
  const result = assistantOutcome({ clicked: true, projects: tracker.requests });
  assert.equal(result.status, 'completed');
  const summary = summarize([result], { gold: 10000 }, { gold: 5274 });
  assert.deepEqual(summary, { spent: 4820, earned: 94, change: -4726, incomplete: false });
  assert.ok(result.details.includes('领取俸禄 · 0 金币 · 获得 5 金币'));
  assert.ok(result.details.includes('征收 · 0 金币 · 获得 45 金币'));
  assert.ok(result.details.includes('民居巡查 · 0 金币 · 获得 44 金币'));
  assert.ok(result.details.includes('军团捐献 · 已跳过（错误码 105）'));
});

test('assistant counts only confirmed integer amounts when some gold rewards are unreadable', () => {
  const gold = 2;
  const tracker = trackAssistantReceipts(() => true, gold);
  tracker.sent(1, 1, '征收', 1);
  tracker.receive(1, { ident: 1 }, accept => accept({ type: 1, cost_gold: 0, rewards: [
    { type: gold, num: 9, value: 1 }, { type: gold, num: -1 }, { type: gold, value: '20' },
  ] }));
  tracker.sent(2, 101, '精英副本', 28);
  tracker.receive(2, { ident: 101 }, accept => accept({ type: 28, cost_gold: 0, rewards: [{ type: gold, num: 25 }] }), false);
  tracker.sent(1, 3, '游历', 3);
  tracker.receive(1, { ident: 3 }, accept => accept({ type: 3, cost_gold: 0 }));
  const result = assistantOutcome({ clicked: true, projects: tracker.requests });
  assert.deepEqual(result.movements, [movement('gold', 'earned', 9)]);
  assert.ok(result.unverified.some(message => message.includes('金币收入')));
  assert.ok(result.details.includes('征收 · 0 金币 · 获得 9 金币 · 部分金币收入未核实'));
});

test('confirmed gold receipts and expenses appear separately and reconcile with balance', async () => {
  const game = simulated({
    runStableInteractions([options], adjust) {
      assert.equal(options.rounds, 2);
      adjust(-120);
      return { completed: [{ price: 120 }], before: 0, after: 1 };
    },
    claimLargess(_args, adjust) { adjust(100); return { gold: 100, money: 0, food: 0, soul: 0 }; },
  });
  const report = await runDaily({ serverId: 111, selection: [{ id: 'largess' }, { id: 'stable', options: { mode: 'two' } }] }, { lock: noLock, connect: game.connect });
  assert.deepEqual(report.summary, { spent: 120, earned: 100, change: -20, incomplete: false });
  assert.deepEqual(report.results.map(result => result.changes.gold), [-120, 100]);
  assert.deepEqual(game.steps, ['prepare', 'runStableInteractions', 'prepare', 'claimLargess', 'close']);
});

test('recoverable failure allows the next task and timeout preserves confirmed prefix', async () => {
  for (const error of ['金币不足', '等待互动回执超时']) {
    const game = simulated({
      runStableInteractions(_args, adjust) { adjust(-50); return { completed: [{ price: 50 }], before: 0, after: 1, error }; },
      claimLargess() { return null; },
    });
    const report = await runDaily(pick('stable', 'largess'), { lock: noLock, connect: game.connect });
    assert.equal(report.summary.spent, 50);
    assert.equal(report.results[0].status, 'partial');
    assert.equal(report.status, error === '金币不足' ? 'partial' : 'failed');
    assert.deepEqual(report.results.map(result => result.id), error === '金币不足' ? ['stable', 'largess'] : ['stable']);
  }
});

test('a preflight timeout reported by the game is skipped and proceeds to the next task', async () => {
  const game = simulated({
    claimLoginReward() {
      return evaluate({ async send() {
        return { exceptionDetails: { exception: { description: 'TaskUnavailableError: 登录礼界面加载超时\n    at claimLoginReward' } } };
      } }, 'claimLoginReward()', 19000);
    },
    claimSupremeGift() { return null; },
  });
  const report = await runDaily(pick('login-reward', 'supreme-gift'), { lock: noLock, connect: game.connect });
  assert.equal(report.status, 'completed');
  assert.deepEqual(report.results.map(item => [item.id, item.status]), [
    ['login-reward', 'skipped'], ['supreme-gift', 'skipped'],
  ]);
  assert.equal(report.results[0].message, '登录礼界面加载超时');
  assert.equal(report.results[0].error, undefined);
  assert.deepEqual(game.steps, ['prepare', 'claimLoginReward', 'prepare', 'claimSupremeGift', 'close']);
});

test('requested stop waits for current task, then settles only that task', async () => {
  const controller = new AbortController();
  const game = simulated({
    runStableInteractions(_args, adjust) {
      controller.abort();
      adjust(-50);
      return { completed: [{ price: 50 }], before: 0, after: 1 };
    },
  });
  const report = await runDaily(pick('stable', 'largess'), { lock: noLock, connect: game.connect, signal: controller.signal });
  assert.equal(report.status, 'stopped');
  assert.equal(report.summary.change, -50);
  assert.deepEqual(report.results.map(result => result.id), ['stable']);
});

test('unverified amounts are excluded from income and spending', () => {
  const entry = outcome('已领取', { movements: [movement('gold', 'earned', null)], unverified: ['金币收入'] });
  assert.deepEqual(summarize([entry], { gold: 100 }, { gold: 130 }), { spent: 0, earned: 0, change: 30, incomplete: true });
});

test('command-line and desktop worker use the same exclusive lock', { skip: process.env.WLY_SKIP_PIPE_TEST === '1', timeout: 5000 }, async () => {
  await withRunLock(async () => {
    const child = spawn(process.execPath, ['desktop/worker/desktop-worker.mjs'], { cwd: new URL('../', import.meta.url), stdio: ['pipe','pipe','inherit'] });
    const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const events = [];
    reader.on('line', line => events.push(JSON.parse(line)));
    child.stdin.write(JSON.stringify({ type: 'start', request: pick('stable') }) + '\n');
    const [code] = await once(child, 'close');
    assert.equal(code, 1);
    assert.equal(events[0].type, 'ready');
    assert.match(events.at(-1).reason, /已有日常任务正在运行/);
  });
});
