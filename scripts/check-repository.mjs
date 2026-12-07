import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8').replace(/^\uFEFF/, '');
const readJson = path => JSON.parse(read(path));
const version = readJson('desktop/src-tauri/tauri.conf.json').version;

assert.equal(readJson('desktop/package.json').version, version, 'desktop/package.json version');
const lock = readJson('desktop/package-lock.json');
assert.equal(lock.version, version, 'desktop/package-lock.json version');
assert.equal(lock.packages[''].version, version, 'desktop package lock root version');
assert.equal(read('desktop/src-tauri/Cargo.toml').match(/^version = "([^"]+)"$/m)?.[1], version, 'Cargo package version');
assert.equal(
  read('desktop/src-tauri/Cargo.lock').match(/^name = "wly-dispatch"\r?\nversion = "([^"]+)"$/m)?.[1],
  version,
  'Cargo lock package version',
);
assert.equal(read('docs/使用说明.txt').match(/^卧龙吟日常助手 v([^\r\n]+)$/m)?.[1], version, 'packaged instructions version');

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: fileURLToPath(root), encoding: 'utf8' });
const forbidden = /(?:^|\/)(?:\.build|releases|node_modules|target|ui-dist|capture|temp|\.env(?:\.[^/]+)?)(?:\/|$)|\.(?:zip|exe|dll|msi|pfx|pem|log)$/i;
const unexpected = tracked.split('\0').filter(path => forbidden.test(path) || path.startsWith('desktop/src-tauri/gen/'));
assert.deepEqual(unexpected, [], 'unexpected Git-tracked files');
console.log(`Version ${version} and tracked paths verified.`);
