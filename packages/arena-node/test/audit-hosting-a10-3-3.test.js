// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit hosting a10-3-3 (find only): every start checks every installed version again (plugin-package.js loadInstalled -> verifyPackage ->
// checkPackage), and main.js gives it no parentOf: each version's package carries its newest 64 ancestors, and each of those is decoded and
// its Ed25519 signature verified again, per version, at every start - versions x 65 manifests, all of the same family. The #3679 trial mark
// skips only the trial. A family whose developer signed one padded version an hour (the auto-update sweep takes one per family per hour,
// nothing is ever removed) makes every later start of every seat hosting it take longer and longer before it listens. TEST keys only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import v8 from 'node:v8';
import vm from 'node:vm';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf, encodeManifest } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { MAX_MANIFEST_BYTES, boundedAncestors } from '../src/plugin-check.js';
import { installPackage, markTrialPassed, loadInstalled } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const SRC = `export const DECIDE = { name: 'pad', decide(moves) { const out = {}; for (const m of moves) out[m.key] = 'DRAW'; return out; } };\n`;
const HASH = sha(Buffer.from(SRC)), CFG = '55'.repeat(32);
const DEV = testDevKey('audit hosting a10-3-3');
const SET = testDonationSet('audit hosting a10-3-3');
const PAD = Array.from({ length: 490 }, (_, i) => Buffer.from(sha(`client ${i}`), 'hex')).sort(Buffer.compare);
const bodyOf = (version, parent) => ({ gameName: 'padgame', version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
  cores: [{ hash: Buffer.from(HASH, 'hex'), configs: [Buffer.from(CFG, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: PAD, gameDonationSetId: donationSetId(SET), players: 2, moveCount: 3,
  revealWindowMs: 60000n, gameDevPubkey: DEV.pubkey });

// the plugins directory of a seat that took v1..vN one by one (adoptPackage keeps each with the newest 64 of its chain), each version's
// trial passed at an earlier start (TRIAL_MARK_FILE), every superseded one idle
function installedFamily(n) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-hosting-a10-3-3-'));
  const hex = [];
  let parent = NO_PARENT;
  for (let v = 1; v <= n; v++) {
    const m = signManifest(bodyOf(v, parent), DEV);
    const id = toHex(gameIdOf(m));
    const pkg = { format: 'arena-plugin/v1', name: 'padgame', title: 'padgame', manifest: toHex(encodeManifest(m)), ancestors: boundedAncestors(hex),
      donationSet: SET.map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label })),
      cores: [{ hash: HASH, name: 'pad', configs: [CFG], source: Buffer.from(SRC).toString('base64') }], clients: [] };
    const at = installPackage(dir, pkg, id, { title: 'padgame' });
    assert.ok(markTrialPassed(at, pkg));
    hex.push(pkg.manifest);
    parent = gameIdOf(m);
  }
  return dir;
}

const GC = (() => { v8.setFlagsFromString('--expose-gc'); try { return vm.runInNewContext('gc'); } finally { v8.setFlagsFromString('--no-expose-gc'); } })();
const heapMb = () => { GC(); GC(); return process.memoryUsage().heapUsed / 1048576; };

test('a seat\'s start keeps a bounded heap per installed version of a game', { timeout: 600000 }, async () => {
  const N = 200;   // one version an hour for a little over 8 days
  const dir = installedFamily(N);
  const before = heapMb();
  const t0 = performance.now();
  const got = await loadInstalled(dir, { verify: verifyEd25519, keepUnloaded: (ids) => ids });
  const ms = performance.now() - t0;
  const kept = heapMb() - before;
  if (got.refused.length) console.log('  first refusal:', got.refused[0].why);
  console.log(`  loadInstalled of ${N} versions: ${(ms / 1000).toFixed(1)} s on the start's thread; the registrations keep ${kept.toFixed(0)} MB of heap (${(kept / N).toFixed(2)} MB a version)`);
  assert.equal(got.registrations.length, N, 'every version is hosted');
  // each registration holds its own decoded copy of its newest 64 ancestors (registrationFromPackage), so the heap a start keeps is
  // versions x 64 manifests: at one padded version an hour a seat's heap grows by GBs a month and the start ends in a heap overrun
  assert.ok(kept / N < 1, `the start keeps ${(kept / N).toFixed(2)} MB of heap per installed version (${kept.toFixed(0)} MB for ${N}): its own decoded copy of each version's 64 ancestors`);
});
