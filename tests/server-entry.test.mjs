import assert from 'node:assert/strict';
import test from 'node:test';
import { activateEntryTarget } from '../engine/game/server-entry.mjs';

test('brings the game selection target to the foreground before connecting', async () => {
  const calls = [];
  const result = await activateEntryTarget({ send: async (...args) => { calls.push(args); } }, () => {});
  assert.equal(result, true);
  assert.deepEqual(calls, [['Page.bringToFront']]);
});

test('continues connection and reports a warning when foreground activation fails', async () => {
  const phases = [];
  const result = await activateEntryTarget({ send: async () => { throw Error('OS denied foreground activation'); } },
    (...args) => phases.push(args));
  assert.equal(result, false);
  assert.equal(phases[0][0], 'connecting');
  assert.match(phases[0][1], /浏览器.*前台/);
});
