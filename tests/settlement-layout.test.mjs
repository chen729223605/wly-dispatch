import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const css = await readFile(new URL('desktop/ui/style.css', root), 'utf8');
const app = await readFile(new URL('desktop/ui/app.mjs', root), 'utf8');

test('settlement heading reserves a fixed row for changing progress messages and count badge', () => {
  const heading = css.match(/\.run-panel > \.panel-heading\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(heading, /height:\s*100px/);
  assert.match(heading, /flex:\s*0 0 100px/);
});

test('settlement progress is clamped to two lines while the complete message stays available', () => {
  const phase = css.match(/#phase-message\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(phase, /height:\s*36px/);
  assert.match(phase, /overflow:\s*hidden/);
  assert.match(phase, /-webkit-line-clamp:\s*2/);
  assert.match(app, /\$\('phase-message'\)\.title\s*=\s*text/);
});

test('settlement cards stay inside a bounded inner scroll area', () => {
  const reports = css.match(/\.reports\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(reports, /flex:\s*1 1 0/);
  assert.match(reports, /min-height:\s*0/);
  assert.match(reports, /overflow-y:\s*auto/);
  assert.match(reports, /overflow-anchor:\s*none/);
});
