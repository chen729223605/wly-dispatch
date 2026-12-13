import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { activateEntryTarget, inspectPage } from '../engine/game/server-entry.mjs';

test('selects only the requested visible official H5 entrance and upgrades HTTP before clicking', async () => {
  const origin = 'https://www.87wly.com';
  for (const scheme of ['http', 'https']) {
    const clicked = [];
    const anchor = (href, visible = true) => ({
      href, dataset: {}, getClientRects: () => visible ? [{}] : [], click() { clicked.push(this.href); },
    });
    const path = '/server/enter?serverid=86';
    const links = [
      anchor(`http://other.example${path}`), anchor(`http://www.87wly.com:8080${path}`),
      anchor(`${origin}/server/enter?serverid=87`), anchor(`${origin}/other?serverid=86`),
      anchor(`${origin}${path}&hidden=1`, false), anchor(`${scheme}://www.87wly.com${path}`),
    ];
    await runInNewContext(`(${inspectPage})(86, true)`, {
      URL, location: { origin, pathname: '/', hash: '#/servers' },
      window: { WlyLoginDialog: {} }, document: { querySelectorAll: () => links },
    });
    assert.deepEqual(clicked, [origin + path]);
  }
});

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
