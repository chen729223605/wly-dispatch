import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { findGameTarget, openChrome } from '../engine/game/capture-client.mjs';

const app = 'WlyDispatch';
const paths = {
  Chrome: ['Google', 'Chrome', 'Application', 'chrome.exe'],
  Edge: ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
};

async function windows(t, installed = []) {
  const temp = resolve(tmpdir());
  const root = await mkdtemp(join(temp, 'wly-browser-test-'));
  const child = relative(temp, root);
  assert.match(child, /^wly-browser-test-[a-zA-Z0-9]+$/);
  const local = join(root, 'local');
  const entries = {
    LOCALAPPDATA: local,
    ProgramFiles: join(root, 'program'),
    'ProgramFiles(x86)': join(root, 'program-x86'),
    ProgramW6432: join(root, 'program-64'),
  };
  const previous = Object.fromEntries(Object.keys(entries).map(key => [key, process.env[key]]));
  Object.assign(process.env, entries);
  const servers = [];
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    await rm(root, { recursive: true, force: true });
  });
  for (const browser of installed) {
    const path = join(browser === 'Edge' ? entries['ProgramFiles(x86)'] : entries.ProgramFiles, ...paths[browser]);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '');
  }
  return async (browser, targets = []) => {
    const debugPath = `/devtools/browser/test-${browser}`;
    const server = createServer((request, response) => {
      if (request.url === '/json/version') response.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}${debugPath}` }));
      else if (request.url === '/json/list') response.end(JSON.stringify(targets));
      else response.writeHead(404).end();
    }).listen(0, '127.0.0.1');
    servers.push(server);
    await once(server, 'listening');
    const { port } = server.address();
    const profile = join(local, app, browser);
    await mkdir(profile, { recursive: true });
    await writeFile(join(profile, 'DevToolsActivePort'), `${port}\n${debugPath}`);
    return port;
  };
}

const game = { type: 'page', url: 'https://www.87wly.com/g/86' };

test('prefers Chrome and reuses the existing Chrome profile when both browsers are installed', async t => {
  const start = await windows(t, ['Edge', 'Chrome']);
  const chrome = await start('Chrome');
  await start('Edge');
  assert.equal(await openChrome(), chrome);
});

test('automatically uses Edge and reuses its separate session when there is no Chrome', async t => {
  const start = await windows(t, ['Edge']);
  const edge = await start('Edge', [game]);
  await start('Chrome'); // A stale installation's profile should not be selected for startup.
  assert.equal(await openChrome(), edge);
  assert.deepEqual(await findGameTarget(), game);
  assert.equal(await openChrome(), edge);
});

test('standalone commands find the Edge game when the Chrome window has no game', async t => {
  const start = await windows(t, ['Chrome', 'Edge']);
  await start('Chrome', [{ type: 'page', url: 'about:blank' }]);
  await start('Edge', [game]);
  assert.deepEqual(await findGameTarget(), game);
});

test('reports both supported browsers when neither is installed', async t => {
  await windows(t);
  await assert.rejects(() => openChrome(), /Google Chrome.*Microsoft Edge/);
});
