// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93 game-hosting 2 (malicious game author): THE LEXER BUDGET OF #3135 IS PER TREE, AND A PACKAGE CARRIES 32 TREES.
// plugin-check.js blankComments pays every extra reading from LEX_TREE_EXTRA_MOST "shared by the whole tree" - one budget per tree core.
// checkPackage (synchronous: the seat's own thread in adoptPackage / the automatic update, and the owner page's tab) scans every core of a
// package, and a signed version may name MAX_PACKAGE_CORES (32) tree cores: each small tree (30 lines of valid `{}/[(]1/`, then plain
// code) spends its own whole budget, so one package costs 32 budgets - and it passes every check, the trial and the load (valid code).
// The trial mark of #3679 does not help: every start checks every installed version again (loadInstalled -> verifyPackage -> checkPackage
// before trialMarked), and the automatic update takes one new version of the family per hour, none ever removed.
// Safe behaviour (the claim of #2675/#3135): checking one package holds the seat's thread no longer than the trial's bound (ASK_MS).
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPackage, scanTree, treeHashHex, MAX_PACKAGE_CORES, LEX_TREE_EXTRA_MOST } from '../src/plugin-check.js';
import { ASK_MS } from '../src/core-sandbox.js';
import { instrumentCore } from '../src/core-depth.js';
import { installPackage, markTrialPassed, verifyPackage } from '../src/plugin-package.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PEER_PACKAGE_BYTES } from '../src/peer-read.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { testGame, testDonationSet } from './plugins/sign.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeManifest } from '../../arena-protocol/src/manifest.js';
import { askedAgain } from './asked-again.js';

// valid JavaScript: each line is an empty block and a regex literal with a class holding "(" - the lexer cannot tell the slash after `}`
// (regex or division) and follows both, and in the division reading each line opens one more paren, so ~60 readings (a regex and a division one per depth, under STATES_MOST) stay apart for the
// rest of the file
const PREFIX = 'let a = 0;\n' + '{}/[(]1/\n'.repeat(30);
const enc = (t) => new TextEncoder().encode(t);
// one tree: its entry and one helper file of ~96 kB that starts with the prefix; `n` makes each tree's bytes (and hash) its own
const treeOf = (n) => [['adapter.js', `export const CORE = { name: 't${n}' };\n`], ['h.js', PREFIX + 'a = b;\n'.repeat(14000) + `// ${n}\n`]];

function packageOf(count) {
  const trees = Array.from({ length: count }, (_, n) => treeOf(n));
  const hashes = trees.map((files) => treeHashHex(files.map(([path, t]) => ({ path, bytes: enc(t) }))));
  const cores = new Map(hashes.map((h, n) => [h, { name: `t${n}`, hash: h, configs: new Map([['cc'.repeat(32), {}]]) }]));
  const g = testGame({ name: 'many-trees', cores, runTicksMax: 100, dev: 'many-trees-dev' });
  const pkg = { format: 'arena-plugin/v1', name: 'many-trees', manifest: toHex(encodeManifest(g.manifest)), ancestors: [],
    donationSet: testDonationSet('many-trees-dev').map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label })),
    cores: trees.map((files, n) => ({ hash: hashes[n], name: `t${n}`, configs: ['cc'.repeat(32)], entry: 'adapter.js',
      files: files.map(([path, t]) => ({ path, body: Buffer.from(t).toString('base64') })) })), clients: [] };
  return { pkg, gameId: toHex(g.gameId) };
}

test('control: one such tree spends its whole lexer budget, and the same bytes without the prefix scan in a moment', () => {
  const files = treeOf(0).map(([path, t]) => ({ path, bytes: enc(t) }));
  const t0 = Date.now(); scanTree(files); const slow = Date.now() - t0;
  const plain = treeOf(0).map(([path, t]) => ({ path, bytes: enc(t.replace(PREFIX, '')) }));
  const t1 = Date.now(); scanTree(plain); const fast = Date.now() - t1;
  // and it is JavaScript the seat's instrumentation (acorn) and compile take: nothing but the cost refuses it
  for (const [path, t] of treeOf(0)) assert.doesNotThrow(() => instrumentCore(t, path), path);
  console.log(`one tree: ${slow} ms with the prefix, ${fast} ms without (budget ${LEX_TREE_EXTRA_MOST} extra reading-steps per tree)`);
});

test('control: the same trees pass the whole check of a seat - scan, trial and load (two of them, to keep this machine light)', async () => {
  const { pkg, gameId } = packageOf(2);
  const r = await askedAgain(() => verifyPackage(pkg, { verify: verifyEd25519, want: gameId }));
  console.log(`2-tree package: verifyPackage ok=${r.ok} ${String(r.why || '').slice(0, 160)}`);
  assert.equal(r.ok, true, r.why);
});

test(`q93-2: checking one signed package of ${MAX_PACKAGE_CORES} small tree cores holds the seat's thread no longer than ASK_MS`, () => {
  const { pkg, gameId } = packageOf(MAX_PACKAGE_CORES);
  const bytes = Buffer.byteLength(JSON.stringify(pkg));
  assert.ok(bytes <= PEER_PACKAGE_BYTES, `the package is ${bytes} bytes, within what a seat reads from a peer`);
  const t0 = Date.now();
  const r = checkPackage(pkg, { verify: verifyEd25519, want: gameId });
  const held = Date.now() - t0;
  console.log(`package of ${MAX_PACKAGE_CORES} trees, ${(bytes / 1048576).toFixed(2)} MB: checkPackage held the thread ${held} ms; ok=${r.ok} ${String(r.why || '').slice(0, 120)}`);
  assert.ok(held <= ASK_MS, `checking one ${(bytes / 1048576).toFixed(2)} MB package held the seat's thread ${held} ms (ASK_MS ${ASK_MS})`);
});

test('q93-2 at every start: an installed version whose trial mark stands is still scanned again, and holds the start as long', () => {
  const { pkg, gameId } = packageOf(MAX_PACKAGE_CORES);
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-q93-2-'));
  const at = installPackage(dir, pkg, gameId);
  assert.equal(markTrialPassed(at, pkg), true);
  const t0 = Date.now();
  const v = verifyPackage(pkg, { verify: verifyEd25519, want: gameId, trialedAt: at });
  const held = Date.now() - t0;
  console.log(`start check of one installed version (trial kept: ${!!v.trialKept}, ok=${v.ok}): ${held} ms`);
  assert.ok(held <= ASK_MS, `one installed version's start check held the seat's thread ${held} ms though its trial result was kept`);
});
