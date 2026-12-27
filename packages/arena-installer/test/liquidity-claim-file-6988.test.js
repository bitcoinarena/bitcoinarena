// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6988: the provider tool wrote its served claim file in place, so a seat that read at that moment could meet half a claim. Written beside and renamed now.
// The tool needs an LND to run, so its own writeClaim line is run here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tool = readFileSync(new URL('../bin/liquidity-provider.mjs', import.meta.url), 'utf8');
const line = /writeClaim: async \(c\) => \{ (.*) \} \}\);$/m.exec(tool)[1];
const AsyncFunction = (async () => {}).constructor;

test('#6988 the claim file is replaced in one step, never written in place, and keeps its mode', async () => {
  const claimFile = join(mkdtempSync(join(tmpdir(), 'claim-6988-')), 'liquidity-claim.json'), written = [];
  const writeClaim = new AsyncFunction('c', 'claimFile', 'writeFileSync', 'renameSync', 'existsSync', 'chmodSync', 'statSync', `let current; ${line}`);
  const write = (c) => writeClaim(c, claimFile, (file, text) => { written.push(file); writeFileSync(file, text); }, renameSync, existsSync, chmodSync, statSync);
  await write({ freeSats: '1' });
  chmodSync(claimFile, 0o640);
  const before = statSync(claimFile).ino;
  await write({ freeSats: '2' });
  assert.ok(!written.includes(claimFile), 'the served file itself is never written');
  assert.notEqual(statSync(claimFile).ino, before, 'another file took its place');
  assert.deepEqual(JSON.parse(readFileSync(claimFile, 'utf8')), { freeSats: '2' });
  assert.equal(existsSync(`${claimFile}.tmp`), false, 'nothing left beside');
  assert.equal(statSync(claimFile).mode & 0o777, 0o640);
});
