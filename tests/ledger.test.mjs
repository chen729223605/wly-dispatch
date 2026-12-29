import test from 'node:test';
import assert from 'node:assert/strict';
import { settleTask } from '../engine/core/ledger.mjs';
import { resourceTotals } from '../engine/core/resource-names.mjs';
import { summarize } from '../engine/core/daily-engine.mjs';
import { movement, outcome } from '../engine/core/task-kit.mjs';
import { task as arena } from '../engine/tasks/arena-challenge.mjs';
import { task as vitality } from '../engine/tasks/vitality-rewards.mjs';

test('arena and vitality reconcile rewards independently of known charges', async () => {
  const chests = await arena.run({ evaluate: async () => ({ claimed: 8, skipped: '冷却' }) });
  const rewards = await vitality.run({ evaluate: async () => ({
    tasks: 22, skipped: 0, chests: [1], sign: '已领取', credit: 140, errors: [], goldSpent: 440,
  }) }, {});
  const results = [
    settleTask(arena.id, chests, { gold: 1000 }, { gold: 1800 }),
    settleTask(vitality.id, rewards, { gold: 1800 }, { gold: 1395 }),
  ];
  assert.deepEqual(summarize(results, { gold: 1000 }, { gold: 1395 }),
    { spent: 440, earned: 835, change: 395, incomplete: false });
});

test('credited food is capped and a full refund retains both directions', () => {
  const food = outcome('封赏', { movements: [movement('food', 'earned', 816039)] });
  const entry = settleTask('largess', food, { food: 1999926573 }, { food: 2000000000 });
  const equipment = settleTask('equipment-strengthen', outcome('强化', {
    completed: 10, requested: 10, unverified: ['降级返还银币'],
    movements: [movement('silver', 'spent', 1075), movement('silver', 'earned', 226)],
  }), { silver: 5000 }, { silver: 5000 });
  assert.deepEqual(equipment.unverified, []);
  assert.deepEqual(resourceTotals([entry, equipment]), [
    { resource: 'food', spent: 0, earned: 73427 }, { resource: 'silver', spent: 1075, earned: 1075 },
  ]);
});

test('inventory deltas supplement receipts without duplicating items or newly loaded inventories', () => {
  const result = outcome('扫荡', { movements: [movement('万能技能书', 'earned', 6)] });
  const before = { inventory: { books: { 万能技能书: 1 }, items: {} }, orangeJade: 20 };
  const after = { inventory: { books: { 万能技能书: 7 }, items: { 礼包: 2 }, other: { 旧物: 90 } }, orangeJade: 56 };
  const entry = settleTask('skill-dungeon', result, before, after);
  assert.deepEqual(resourceTotals([entry]), [
    { resource: '万能技能书', earned: 6, spent: 0 },
    { resource: 'orangeJade', earned: 36, spent: 0 },
    { resource: '礼包', earned: 2, spent: 0 },
  ]);
});

test('uncertain operations and excluded rewards never turn balance increases into income', () => {
  for (const id of ['world-resources', 'stable', 'confidant-talk', 'arena-challenge']) {
    const result = outcome('任务', { completed: 1, reconcileGold: true,
      error: id === 'arena-challenge' ? '回执超时' : undefined });
    const entry = settleTask(id, result, { gold: 0, food: 1 }, { gold: 35, food: 20 });
    assert.deepEqual(entry.movements, []);
  }
});
