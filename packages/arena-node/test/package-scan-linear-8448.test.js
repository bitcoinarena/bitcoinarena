// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeManifest } from '../../arena-protocol/src/manifest.js';
import { checkPackage, treeHashHex } from '../src/plugin-check.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { testGame, testDonationSet } from './plugins/sign.js';

// A tree core whose import line carries a long run of blanks and one more character after it.
function check(blanks) {
  const src = [['adapter.js', `import a from './b.js'${' '.repeat(blanks)};const y = 1;\n`], ['b.js', 'export default 1;\n']]
    .map(([path, text]) => ({ path, bytes: new Uint8Array(Buffer.from(text)) }));
  const TREE = treeHashHex(src), CFG = 'bb'.repeat(32);
  // as the update sweep takes it: a stranger's own versions 1 and 2 of a game of a hosted name (a newer version than a hosted v1)
  const cores = new Map([[TREE, { name: 't', hash: TREE, configs: new Map([[CFG, {}]]) }]]);
  const first = testGame({ name: 'tree-game', cores, runTicksMax: 100, dev: 'a stranger' });
  const g = testGame({ name: 'tree-game', cores, runTicksMax: 100, dev: 'a stranger', version: 2, parentManifestId: first.gameId });
  const donationSet = testDonationSet('a stranger').map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label }));
  const pkg = { format: 'arena-plugin/v1', name: 'tree-game', manifest: toHex(encodeManifest(g.manifest)), ancestors: [toHex(encodeManifest(first.manifest))], donationSet,
    cores: [{ hash: TREE, name: 't', configs: [CFG], entry: 'adapter.js', files: src.map((f) => ({ path: f.path, body: Buffer.from(f.bytes).toString('base64') })) }], clients: [] };
  const t0 = performance.now();
  const r = checkPackage(pkg, { verify: verifyEd25519, want: toHex(g.gameId) });
  return { ms: Math.round(performance.now() - t0), r };
}

test('au1-filep2-u98-1: a package with 150 kB of blanks after an import is judged at once', () => {
  const small = check(10), half = check(75000), big = check(150000);
  console.log('  MEASURED', JSON.stringify({ blanks: [10, 75000, 150000], ms: [small.ms, half.ms, big.ms], why: big.r.why }));
  assert.ok(big.ms < 2000, `checkPackage held the thread ${big.ms} ms for a 150 kB file (the limit per file is 2 MiB)`);
});
