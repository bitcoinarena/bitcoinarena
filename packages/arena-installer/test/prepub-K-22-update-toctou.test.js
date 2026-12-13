// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-21..K-27 (kanban #4877), "manual --update has a TOCTOU window": `arena-install --update <asset>` hashed the asset by its path
// (checkAssetTrusted read the file) and then unpacked it by the same path with tar - a file swapped in between (the asset sits in a
// download folder, often writable by more than the owner's own process) was unpacked unchecked. Now the bytes are read once, those bytes
// are checked, and tar unpacks a private copy of exactly them (stageAsset: a mkdtemp directory, the file 0600).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { stageAsset } from '../src/release-publishers.js';

test('K-22 checkAssetTrusted hashes the bytes it is handed, not the file read again', () => {
  const src = readFileSync(new URL('../src/release-publishers.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('export function checkAssetTrusted'), src.indexOf('export function checkAssetTrusted') + 1200);
  assert.match(fn, /\{ file, bytes = null,/);
  assert.match(fn, /createHash\('sha256'\)\.update\(bytes \?\? readFileSync\(file\)\)/);
});

test('K-22 stageAsset writes exactly those bytes to a private copy under its own name', () => {
  const bytes = Buffer.from('the checked bytes');
  const copy = stageAsset('/somewhere/arena-node-x.tar.gz', bytes);
  assert.equal(basename(copy), 'arena-node-x.tar.gz');
  assert.deepEqual(readFileSync(copy), bytes);
  assert.equal(statSync(copy).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(copy)).mode & 0o777, 0o700);
});

test('K-22 --update reads the asset once and unpacks the staged copy', () => {
  const bin = readFileSync(new URL('../bin/arena-install.mjs', import.meta.url), 'utf8');
  const at = bin.indexOf("if (args.includes('--update')) {");
  const body = bin.slice(at, bin.indexOf('await finish(r.ok ? 0 : 1);', at));
  assert.match(body, /assetBytes = readFileSync\(asset\);/);
  assert.match(body, /checkAssetTrusted\(\{ file: asset, bytes: assetBytes,/);
  assert.match(body, /execFileSync\('tar', \[[^\]]*staged,/);
  assert.ok(!/execFileSync\('tar', \[[^\]]*, asset,/.test(body), 'tar never reads the asset path itself');
});
