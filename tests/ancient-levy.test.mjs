import assert from 'node:assert/strict';
import test from 'node:test';
import { planAncientRounds, readAncientAttempts, task as ancient } from '../engine/tasks/ancient-city.mjs';
import { task as levy } from '../engine/tasks/force-levy.mjs';

test('ancient city purchases only the daily shortfall and can reuse existing paid rounds', () => {
  const options = { maxRounds: null, buyRounds: 2 };
  assert.deepEqual(planAncientRounds({ free: 6, left: 6, purchased: 0, buyLeft: 35 }, options), { buy: 2, rounds: 8 });
  assert.deepEqual(planAncientRounds({ free: 0, left: 1, purchased: 2, buyLeft: 33 }, options), { buy: 0, rounds: 1 });
  assert.deepEqual(planAncientRounds({ free: 0, left: 0, purchased: 2, buyLeft: 33 }, options), { buy: 0, rounds: 0 });
  assert.deepEqual(planAncientRounds({ free: 0, left: 0, purchased: 1, buyLeft: 34 }, options), { buy: 1, rounds: 1 });
  assert.deepEqual(planAncientRounds({ free: 6, left: 8, purchased: 2, buyLeft: 33 }, { maxRounds: null, buyRounds: 0 }), { buy: 0, rounds: 6 });
  assert.deepEqual(planAncientRounds({ free: 0, left: 0, purchased: undefined, buyLeft: 35 }, options), { buy: 0, rounds: 0 });
});

test('ancient city uses only provable free rounds when the server purchase count is unavailable', () => {
  const options = { maxRounds: null, buyRounds: 3 };
  for (const [used, free] of [[2, 4], [6, 0]]) {
    const attempts = readAncientAttempts({ used_times: used }, NaN, NaN, 15);
    assert.equal(attempts.purchased, undefined);
    assert.deepEqual(planAncientRounds(attempts, options), { buy: 0, rounds: free });
  }
  assert.throws(() => readAncientAttempts({}, NaN, NaN, 15), /无法核实/);
});

test('ancient city carries the chosen city and confirmed purchase into settlement even if sweeping fails', async () => {
  const logs = [];
  const result = await ancient.run({ async evaluateExpression() {
    return { name: '长平遗址', level: 300, planned: 2, completed: 0, bought: 1, spent: 10, error: '扫荡回执超时' };
  } }, { maxRounds: null, buyRounds: 1 }, message => logs.push(message));
  assert.ok(logs.some(message => /长平遗址.*300/.test(message)));
  assert.equal(result.fatal, true);
  assert.deepEqual(result.movements, [{ resource: 'gold', direction: 'spent', amount: 10 }]);
});

test('daily levy stops and closes the game panel when the next price reaches its default limit', async () => {
  const stopPrice = levy.options.stopPrice.default;
  assert.equal(stopPrice, 20);
  const operations = [];
  const result = await levy.run({ async evaluate(_fn, [op]) {
    operations.push(op);
    if (op === 'open') return { price: stopPrice, gold: 500, popularity: 100, eventCount: 0 };
  } }, { stopPrice });
  assert.equal(result.status, 'skipped');
  assert.deepEqual(operations, ['open', 'close']);
});

test('ancient city reports the configured purchase target and server count at both stop conditions', async () => {
  for (const [purchase, buyRounds, message] of [
    [{ purchased: 3, buyLeft: 30 }, 3, /设置 3 次.*今日已购 3 次.*已达到目标/],
    [{ purchased: 35, buyLeft: 0 }, 40, /设置 40 次.*今日已购 35 次.*已达购买上限/],
  ]) {
    const logs = [];
    const result = await ancient.run({ async evaluateExpression() {
      return { completed: 0, planned: 0, purchase };
    } }, { maxRounds: null, buyRounds }, message => logs.push(message));
    assert.equal(result.status, 'skipped');
    assert.ok(result.details.some(line => message.test(line)));
    assert.ok(logs.some(line => message.test(line)));
  }
});
