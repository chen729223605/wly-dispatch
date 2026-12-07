import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const parseJson = text => JSON.parse(text.replace(/^\uFEFF/, ''));
const version = parseJson(read('desktop/src-tauri/tauri.conf.json')).version;
assert.match(version, /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\da-z-]+(?:\.[\da-z-]+)*)?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i,
  'Expected a version such as 1.3.10 in tauri.conf.json');
const sync = process.argv[2] === '--sync-version';
const changes = new Map();

function syncJson(path, versionRecords) {
  const original = read(path);
  const data = parseJson(original);
  const records = versionRecords(data);
  if (records.every(record => record?.version === version)) return;
  for (const record of records) {
    assert.equal(typeof record?.version, 'string', `Missing version in ${path}`);
    if (!sync) assert.equal(record.version, version, path);
    record.version = version;
  }
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : '';
  const trailing = original.match(/\r?\n$/)?.[0] ?? '';
  const formatted = JSON.stringify(data, null, 2);
  changes.set(path, bom + (original.includes('\r\n') ? formatted.replaceAll('\n', '\r\n') : formatted) + trailing);
}

function syncText(path, pattern) {
  const original = read(path);
  const match = original.match(pattern);
  assert.ok(match, `Missing version in ${path}`);
  const [, prefix, current] = match;
  if (current === version) return;
  if (!sync) assert.equal(current, version, path);
  const offset = match.index + prefix.length;
  changes.set(path, original.slice(0, offset) + version + original.slice(offset + current.length));
}

syncJson('desktop/package.json', data => [data]);
syncJson('desktop/package-lock.json', data => [data, data.packages?.['']]);
syncText('desktop/src-tauri/Cargo.toml', /(^\[package\]\r?\n(?:(?!\[)[^\r\n]*\r?\n)*?version = ")([^"\r\n]+)"/m);
syncText('desktop/src-tauri/Cargo.lock', /(^name = "wly-dispatch"\r?\nversion = ")([^"\r\n]+)"/m);
syncText('docs/使用说明.txt', /(^\uFEFF?卧龙吟日常助手 v)([^\r\n]+)/m);

if (sync) {
  for (const [path, updated] of changes) writeFileSync(new URL(path, root), updated);
  console.log(`Version ${version} synchronized (${changes.size} files updated).`);
} else {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: fileURLToPath(root), encoding: 'utf8' });
  const forbidden = /(?:^|\/)(?:\.build|releases|node_modules|target|ui-dist|capture|temp|\.env(?:\.[^/]+)?)(?:\/|$)|\.(?:zip|exe|dll|msi|pfx|pem|log)$/i;
  const unexpected = tracked.split('\0').filter(path => forbidden.test(path) || path.startsWith('desktop/src-tauri/gen/'));
  assert.deepEqual(unexpected, [], 'unexpected Git-tracked files');
  console.log(`Version ${version} and tracked paths verified.`);
}
