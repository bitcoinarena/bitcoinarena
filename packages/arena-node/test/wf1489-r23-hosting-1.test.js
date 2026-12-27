// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r23-hosting-1: A STORE PACKAGE MAY NAME ANY NUMBER OF CORES (manifest.js: a REPLAY game names "at least one", the vec is
// u16 - up to 65535; checkPackage and plugin-package.js count none). Every core is loaded in its own sandbox thread, synchronously on the
// seat's thread (Atomics.wait): registrationFromPackage loads each (sandboxChecked), and hostedPlugins loads each again - on adoptPackage
// (an owner's install, or autoUpdate taking the developer's next version unattended) and at every start (loadInstalled). The trial's
// one deadline (TRIAL_MS) is per core, never per package. So one developer-signed version with many tiny honest cores holds the seat's
// thread for N x (two thread starts): no round, no HTTP answer meanwhile.
// Safe behaviour: a package's checks and first loads hold the seat's thread for a bound that does not grow with its core count
// (here: at most 3 s for the whole package), or a package with that many cores is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyPackage } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { testGame, testDonationSet } from './plugins/sign.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { askedAgain } from './asked-again.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');

test('#1489 r23-hosting-1: a package with more cores than a seat hosts for one game is refused', async () => {
  const name = 'many-cores', N = 150, cfg = '11'.repeat(32);
  const cores = new Map(), files = [];
  for (let i = 0; i < N; i++) {
    const src = `export const DECIDE = { name: 'many-cores', decide(moves) { return {}; } };\n// ${i}\n`;
    const hash = sha(Buffer.from(src));
    cores.set(hash, { name, hash, configs: new Map([[cfg, {}]]) });
    files.push({ hash, name, configs: [cfg], source: Buffer.from(src).toString('base64') });
  }
  const game = testGame({ name, cores, runTicksMax: 100 });
  const gameId = toHex(gameIdOf(game.manifest));
  const pkg = { format: 'arena-plugin/v1', name, manifest: toHex(encodeManifest(game.manifest)),
    donationSet: testDonationSet(name).map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label })),
    cores: files, clients: [] };
  const v = await askedAgain(() => verifyPackage(pkg, { verify: verifyEd25519, want: gameId }));
  assert.equal(v.ok, false, `a package of ${N} cores was taken: each core is loaded on the seat's thread, so it is held in proportion to their count`);
  assert.match(v.why, /its manifest names 150 cores, more than the \d+ a seat hosts for one game/);
});
