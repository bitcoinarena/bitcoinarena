// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r80-hosting-1 (bypass of #2824): #2824 capped a package at MAX_PACKAGE_CORES (32) because each core cost ~33 ms - for TINY cores.
// A core's load is bounded only by TRIAL_MS per core (the trial's one deadline, REGISTER_MS at registration), never per package, and
// the trial, registrationFromPackage and hostedPlugins each load every core again, synchronously on the seat's thread (Atomics.wait).
// So a developer-signed version (autoUpdate takes it unattended) whose 32 replay cores each spend ~1 s in their top level passes the
// trial, loads, and holds the seat's thread 32 x 3 loads: about 100 s per adoption (and 2 loads per core at every start).
// Safe behaviour: the checks and first loads of one package hold the seat's thread for a bound that does not grow with its core
// count (here at most 20 s for the whole package), or such a package is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyPackage, installPackage, registrationFromPackage } from '../src/plugin-package.js';
import { trialRun, TRIAL_MS } from '../src/plugin-trial.js';
import { MAX_PACKAGE_CORES } from '../src/plugin-check.js';
import { hostedPlugins } from '../src/plugins.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { testGame, testDonationSet } from './plugins/sign.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const srcOf = (k, i) => `export const CORE = { name: 'slow-cores', RUN_TICKS: 10, runTicks() { return 10; }, runTicksFits(t) { return t <= 10; } };\n`
  + `let s = 0;\nfor (let i = 0; i < ${k}; i++) { s = (s * 31 + i) | 0; }\nexport const SPENT = s;\n// ${i}\n`;

test('#1489 r80-hosting-1: 32 slow-loading cores hold the seat thread ~3 x 32 x TRIAL_MS at adoption', { timeout: 600000 }, async () => {
  const name = 'slow-cores', cfg = '11'.repeat(32);
  // calibrate: a top level that takes about 60 % of TRIAL_MS on this machine, so each core passes its trial alone
  let k = 2_000_000, took = 0;
  for (let round = 0; round < 6; round++) {
    const t0 = Date.now();
    const r = trialRun(srcOf(k, -1), { resultType: 1, runTicksMax: 10 }, { configs: [] });
    took = Date.now() - t0;
    if (!r.ok && !/did not (stop|finish)/.test(r.why)) assert.fail(`calibration core refused: ${r.why}`);
    if (r.ok && took > TRIAL_MS * 0.5 && took < TRIAL_MS * 0.75) break;
    k = Math.max(1000, Math.floor(k * (TRIAL_MS * 0.62) / Math.max(took, 1)));
  }
  console.log(`  FACTS r80-hosting-1: calibrated ${k} iterations, one core's trial ${took} ms of TRIAL_MS ${TRIAL_MS}`);
  const N = MAX_PACKAGE_CORES;
  const cores = new Map(), files = [];
  for (let i = 0; i < N; i++) {
    const src = srcOf(k, i);
    const hash = sha(Buffer.from(src));
    cores.set(hash, { name, hash, configs: new Map([[cfg, {}]]) });
    files.push({ hash, name, configs: [cfg], source: Buffer.from(src).toString('base64') });
  }
  const game = testGame({ name, cores, runTicksMax: 10 });
  const gameId = toHex(gameIdOf(game.manifest));
  const pkg = { format: 'arena-plugin/v1', name, manifest: toHex(encodeManifest(game.manifest)),
    donationSet: testDonationSet(name).map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label })),
    cores: files, clients: [] };
  const t0 = Date.now();
  const v = verifyPackage(pkg, { verify: verifyEd25519, want: gameId });
  const t1 = Date.now();
  console.log(`  FACTS r80-hosting-1: ${N} cores; verifyPackage (scan + trial) ok=${v.ok} ${v.why || ''} in ${t1 - t0} ms`);
  if (!v.ok) return;   // refused: safe
  const at = installPackage(mkdtempSync(join(tmpdir(), 'wf1489-r80-hosting-1-')), pkg, gameId);
  const reg = await registrationFromPackage(at, pkg);
  const t2 = Date.now();
  const hosted = hostedPlugins([reg], { verify: verifyEd25519 });
  const t3 = Date.now();
  const held = t3 - t0;
  console.log(`  FACTS r80-hosting-1: registrationFromPackage ${t2 - t1} ms, hostedPlugins ${t3 - t2} ms (hosted=${hosted.has(gameId)}); `
    + `seat thread held ${held} ms in one adoption (${(held / N).toFixed(0)} ms per core)`);
  assert.ok(held < 20000, `one ${N}-core package held the seat's thread ${held} ms at adoption (trial + registration + hostedPlugins, all synchronous)`);
});
