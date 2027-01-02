import assert from 'node:assert/strict';
import test from 'node:test';
import { validateRequest } from '../engine/core/daily-engine.mjs';
import { taskCatalog } from '../engine/tasks/task-registry.mjs';

test('silver 100-delegation accepts a finite batch count and remains outside the daily catalog', () => {
  const queue = validateRequest({ serverId: 86, silverDelegation: { count: 3 } });
  assert.equal(queue.length, 1);
  assert.equal(queue[0].task.id, 'manual-silver-delegation');
  assert.equal(queue[0].settings.count, 3);
  assert.equal(taskCatalog.some(task => task.id === queue[0].task.id), false);
});

test('silver 100-delegation accepts a blank count as unlimited mode', () => {
  const [entry] = validateRequest({ serverId: 86, silverDelegation: { count: null } });
  assert.equal(entry.settings.count, null);
});

test('silver 100-delegation rejects empty, noninteger, unsafe, or mixed daily requests', () => {
  for (const count of [0, -1, 1.5, '2', 1000001, Number.MAX_SAFE_INTEGER + 1, undefined]) {
    assert.throws(() => validateRequest({ serverId: 86, silverDelegation: { count } }), /委派次数/);
  }
  assert.throws(() => validateRequest({ serverId: 86, selection: [{ id: 'login-reward' }], silverDelegation: { count: 1 } }), /单独运行/);
});
