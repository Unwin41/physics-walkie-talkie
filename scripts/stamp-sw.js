#!/usr/bin/env node
/**
 * Stamp public/sw.js with a content hash of its precache list.
 *
 * Installed copies only pick up a new build when CACHE_NAME changes. Deriving
 * it from the bytes of every precached file means any change to the shell
 * produces a new name, and an unchanged shell keeps the old one (no needless
 * re-download for an offline classroom).
 *
 *   npm run stamp-sw          rewrite CACHE_NAME in public/sw.js
 *   npm run stamp-sw -- --check   exit 1 if the stamp is stale (used by tests)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SW_PATH = path.join(PUBLIC_DIR, 'sw.js');
const NAME_RX = /const CACHE_NAME = '([^']*)';/;

/** The CORE list exactly as sw.js declares it. */
function coreList(source) {
  const block = source.match(/const CORE = \[([\s\S]*?)\];/);
  if (!block) throw new Error('CORE list not found in sw.js');
  return Array.from(block[1].matchAll(/'([^']+)'/g), (m) => m[1]);
}

/** CACHE_NAME for the current bytes of every precached file. sw.js itself is
 *  hashed with its stamp blanked, so stamping does not change the stamp. */
function expectedName(source) {
  const hash = crypto.createHash('sha256');
  hash.update(source.replace(NAME_RX, "const CACHE_NAME = '';"));
  coreList(source).forEach((file) => {
    hash.update(file);
    hash.update(fs.readFileSync(path.join(PUBLIC_DIR, file)));
  });
  return 'pwt-' + hash.digest('hex').slice(0, 12);
}

function currentName(source) {
  const match = source.match(NAME_RX);
  if (!match) throw new Error('CACHE_NAME not found in sw.js');
  return match[1];
}

if (require.main === module) {
  const source = fs.readFileSync(SW_PATH, 'utf8');
  const want = expectedName(source);
  const have = currentName(source);
  if (process.argv.includes('--check')) {
    if (want !== have) {
      console.error(`sw.js CACHE_NAME is stale (${have}, expected ${want}). Run: npm run stamp-sw`);
      process.exit(1);
    }
  } else if (want !== have) {
    fs.writeFileSync(SW_PATH, source.replace(NAME_RX, `const CACHE_NAME = '${want}';`));
    console.log(`sw.js CACHE_NAME ${have} -> ${want}`);
  } else {
    console.log(`sw.js CACHE_NAME ${have} is current`);
  }
}

module.exports = { coreList, expectedName, currentName, SW_PATH, PUBLIC_DIR };
