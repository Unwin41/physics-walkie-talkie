/**
 * The offline shell: every precached file exists, and CACHE_NAME matches the
 * current bytes so installed copies are told about the new build.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { coreList, expectedName, currentName, SW_PATH, PUBLIC_DIR } = require('../scripts/stamp-sw');

const source = fs.readFileSync(SW_PATH, 'utf8');

test('every precached file exists', () => {
  const missing = coreList(source).filter((file) => !fs.existsSync(path.join(PUBLIC_DIR, file)));
  assert.deepEqual(missing, []);
});

test('every script and stylesheet the pages load is precached', () => {
  const core = new Set(coreList(source));
  ['index.html', 'solo.html', 'teacher.html', 'test.html'].forEach((page) => {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, page), 'utf8');
    const refs = Array.from(html.matchAll(/(?:src|href)="([^"#?:]+\.(?:js|css))"/g), (m) => m[1]);
    refs
      .filter((ref) => !ref.startsWith('/socket.io/'))
      .forEach((ref) => assert.ok(core.has(ref.replace(/^\.?\//, '')), `${page} loads ${ref}, not in CORE`));
  });
});

test('CACHE_NAME is stamped for the current build (npm run stamp-sw)', () => {
  assert.equal(currentName(source), expectedName(source));
});
