import assert from 'node:assert/strict';
import test from 'node:test';
import { runDaily } from '../engine/core/daily-engine.mjs';

test('manual silver delegation is accounted as silver and runs only its explicitly requested batches', async () => {
  const calls = [];
  let silver = 20000;
  const report = await runDaily({ serverId: 86, silverDelegation: { count: 2 } }, {
    lock: fn => fn(),
    connect: async () => ({
      async prepare() {},
      async snapshot() { return { gold: 100, silver }; },
      async evaluate(fn, [arg]) {
        calls.push(fn.name);
        if (fn.name === 'openSilverDelegation') return { silver, hundredCost: 9500, canDelegate100: silver >= 9500 };
        assert.equal(fn.name, 'delegateSilverHundred');
        silver -= 9500;
        return { applied: true, delegated: 100, silverSpent: 9500,
          next: { silver, hundredCost: 9500, canDelegate100: silver >= 9500 } };
      },
      close() {},
    }),
  });
  assert.deepEqual(calls, ['openSilverDelegation', 'delegateSilverHundred', 'delegateSilverHundred']);
  assert.equal(report.results.length, 1);
  assert.equal(report.results[0].id, 'manual-silver-delegation');
  assert.equal(report.results[0].completed, 2);
  assert.deepEqual(report.resources, [{ resource: 'silver', spent: 19000, earned: 0 }]);
});

test('manual silver delegation stops after the first confirmed batch when the next full batch is unaffordable', async () => {
  let silver = 10000;
  const report = await runDaily({ serverId: 86, silverDelegation: { count: null } }, {
    lock: fn => fn(),
    connect: async () => ({
      async prepare() {},
      async snapshot() { return { gold: 0, silver }; },
      async evaluate(fn) {
        if (fn.name === 'openSilverDelegation') return { silver, hundredCost: 9500, canDelegate100: true };
        silver -= 9500;
        return { applied: true, delegated: 100, silverSpent: 9500,
          next: { silver, hundredCost: 9500, canDelegate100: false } };
      },
      close() {},
    }),
  });
  assert.equal(report.status, 'completed');
  assert.equal(report.results[0].completed, 1);
  assert.match(report.results[0].details[0], /银币不足/);
  assert.equal(report.results[0].error, undefined);
});

test('manual silver delegation reports a balance-confirmed charge when the batch receipt times out', async () => {
  let silver = 20000;
  const report = await runDaily({ serverId: 86, silverDelegation: { count: 1 } }, {
    lock: fn => fn(),
    connect: async () => ({
      async prepare() {},
      async snapshot() { return { gold: 0, silver }; },
      async evaluate(fn) {
        if (fn.name === 'openSilverDelegation') return { silver, hundredCost: 9500, canDelegate100: true };
        silver -= 9500;
        throw new Error('银币 100 连委派等待回执超时，请先核对');
      },
      close() {},
    }),
  });
  assert.equal(report.status, 'failed');
  assert.equal(report.results[0].completed, 0);
  assert.equal(report.results[0].changes.silver, -9500);
  assert.deepEqual(report.resources, [{ resource: 'silver', spent: 9500, earned: 0 }]);
  assert.match(report.results[0].details.at(-1), /最后一批委派次数仍未确认/);
  assert.equal(report.results[0].unverified.includes('委派批次与银币扣款状态'), true);
});