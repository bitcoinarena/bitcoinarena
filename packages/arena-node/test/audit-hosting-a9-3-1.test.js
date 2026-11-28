// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit hosting a9 round 3, finding 1 (gap in #2751): THE PACKAGE SCAN IS STILL QUADRATIC, ON BLANK LINES.
// #2751 moved the `import ... from` branch of SCAN_RULES[0] to the linear importFromAt, but the rule keeps the branch
// /^\s*import\s+['"]/m. With the m flag `^` matches at every line start, and `\s*` also takes newlines: on a run of N
// blank (whitespace-only) lines every line start runs `\s*` to the end of the run and backtracks - O(N^2). A signed core
// that is an honest decide plus a long run of blank lines (or a comment of empty lines) passes the scan and the trial, but
// checkPackage holds the seat's own thread first: adoptPackage (owner install, autoUpdateSweep unattended), every start
// (loadInstalled) and the owner page's tab. moduleLoadLines (scanTree) runs the same regex again with 'gm'.
// Safe behaviour: checking a package spends time linear in its size; a few hundred kB of source checks in well under a second.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { checkPackage, scanSource } from '../src/plugin-check.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { testHeadToHeadGame, testDonationSet } from './plugins/sign.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeManifest } from '../../arena-protocol/src/manifest.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
function pkgOf(src, { name, moveCount = 3 }) {
  const core = { name, hash: sha(Buffer.from(src)), configs: new Map([['11'.repeat(32), {}]]) };
  const game = testHeadToHeadGame({ name, core, moveCount });
  return { format: 'arena-plugin/v1', name, manifest: toHex(encodeManifest(game.manifest)),
    donationSet: testDonationSet(name).map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label })),
    cores: [{ hash: core.hash, name, configs: ['11'.repeat(32)], source: Buffer.from(src).toString('base64') }], clients: [] };
}
const honest = 'export const DECIDE = { name: "x", decide(moves) { const out = {}; for (const m of moves) out[m.key] = "DRAW"; return out; } };\n';

test('audit-hosting-a9-3-1: a signed core with a run of blank lines is checked in time linear in its size (gap in #2751)', () => {
  const timed = (lines) => {
    const src = honest + '\n'.repeat(lines);
    const pkg = pkgOf(src, { name: `blank-${lines}` });
    const t0 = Date.now();
    const r = checkPackage(pkg, { verify: verifyEd25519 });
    const ms = Date.now() - t0;
    console.log(`checkPackage of a ${Math.round(src.length / 1024)} kB core (${lines} blank lines): ok=${r.ok}, ${ms} ms on this thread`);
    assert.equal(r.ok, true, r.why || '');
    return { ms, kb: Math.round(src.length / 1024) };
  };
  const small = timed(10000);
  const big = timed(80000);
  console.log(`8x the lines took ${(big.ms / Math.max(1, small.ms)).toFixed(1)}x the time`);
  assert.equal(scanSource(honest + '\n'.repeat(10)).length, 0, 'the core passes the scan');
  assert.ok(big.ms < 1000, `checkPackage held the seat's thread ${big.ms} ms for a ${big.kb} kB core of blank lines: /^\\s*import\\s+['"]/m is quadratic (a 2 MB tree file ~45 min, a 12 MB one-file core days)`);
});
