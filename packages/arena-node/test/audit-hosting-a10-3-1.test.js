// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit hosting a10-3-1 (find only): GET /plugin rebuilds the chain it hands on (server.js chainHex -> chainOf) on every ask, before the
// #3830 package cache is read. chainOf walks every hosted ancestor of the game and encodes and hexes every one of them, and only then
// boundedAncestors keeps the newest 64 and the cut. A family whose developer signed one version an hour (each taken by the auto-update
// sweep, #4019 lets one take per family per hour, nothing is ever removed) holds hundreds of versions after a few weeks; each stranger's
// GET /plugin of its head then encodes all of them on the seat's thread (16 KiB manifests: MBs per ask). TEST keys only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf, encodeManifest } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { MAX_PACKAGE_ANCESTORS, MAX_MANIFEST_BYTES } from '../src/plugin-check.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const dir0 = mkdtempSync(join(tmpdir(), 'audit-hosting-a10-3-1-'));
const SRC = `export const DECIDE = { name: 'pad', decide(moves) { const out = {}; for (const m of moves) out[m.key] = 'DRAW'; return out; } };\n`;
const FILE = join(dir0, 'decide-pad.mjs'); writeFileSync(FILE, SRC);
const HASH = sha(Buffer.from(SRC)), CFG = '44'.repeat(32);
const DEV = testDevKey('audit hosting a10-3-1');
const SET = testDonationSet('audit hosting a10-3-1');
// clients[] is a list of hashes the package need not carry: a developer pads each version to just under MAX_MANIFEST_BYTES
const PAD = Array.from({ length: 490 }, (_, i) => Buffer.from(sha(`client ${i}`), 'hex')).sort(Buffer.compare);
const bodyOf = (version, parent) => ({ gameName: 'padgame', version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
  cores: [{ hash: Buffer.from(HASH, 'hex'), configs: [Buffer.from(CFG, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: PAD, gameDonationSetId: donationSetId(SET), players: 2, moveCount: 3,
  revealWindowMs: 60000n, gameDevPubkey: DEV.pubkey });
// v1..vN as an auto-updating seat holds them: each version's chain the newest MAX_PACKAGE_ANCESTORS (adoptPackage: chainHex of the old one),
// every superseded version left unloaded (loadInstalled #3679), all of them hosted (nothing is removed)
function family(n) {
  const out = [];
  let parent = NO_PARENT;
  for (let v = 1; v <= n; v++) {
    const manifest = signManifest(bodyOf(v, parent), DEV);
    out.push({ name: 'padgame', manifest, gameId: gameIdOf(manifest), donationSet: SET, clientUrls: [], unloaded: v < n,
      ancestors: out.slice(-MAX_PACKAGE_ANCESTORS).map((x) => x.manifest),
      cores: new Map([[HASH, { name: 'pad', hash: HASH, url: pathToFileURL(FILE).href, configs: new Map([[CFG, {}]]) }]]) });
    parent = out[out.length - 1].gameId;
  }
  return out;
}

async function timeAsks(base, game, n) {
  const ms = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    const r = await fetch(`${base}/plugin?game=${game}`);
    const body = await r.json();
    ms.push(performance.now() - t0);
    assert.equal(r.status, 200);
    assert.ok(body.ancestors.length <= MAX_PACKAGE_ANCESTORS + 1, 'the served chain is bounded');
  }
  ms.sort((a, b) => a - b);
  return ms[Math.floor(ms.length / 2)];
}

test('GET /plugin of a long-lived family head costs the same as of a short one (its served chain is bounded at 64 + cut)', { timeout: 300000 }, async () => {
  const N = 720;   // one version an hour for 30 days
  const fam = family(N);
  assert.ok(encodeManifest(fam[0].manifest).length <= MAX_MANIFEST_BYTES, 'each version is within the #3847 bound');
  const short = family(MAX_PACKAGE_ANCESTORS + 1);
  const big = await serve(openStore(), { plugins: fam, port: 0 });
  const small = await serve(openStore(), { plugins: short, port: 0 });
  try {
    const head = fam[N - 1].gameId.reduce((s, b) => s + b.toString(16).padStart(2, '0'), '');
    const head2 = short[short.length - 1].gameId.reduce((s, b) => s + b.toString(16).padStart(2, '0'), '');
    // warm both caches
    await timeAsks(`http://127.0.0.1:${small.port}`, head2, 2); await timeAsks(`http://127.0.0.1:${big.port}`, head, 2);
    const s = await timeAsks(`http://127.0.0.1:${small.port}`, head2, 15);
    const b = await timeAsks(`http://127.0.0.1:${big.port}`, head, 15);
    // the seat's own thread per ask, measured as the event loop is held: a plain probe while asks run
    console.log(`  median GET /plugin: ${s.toFixed(1)} ms with ${short.length} versions, ${b.toFixed(1)} ms with ${N} versions (same served chain size)`);
    assert.ok(b < s * 3 + 10, `GET /plugin with ${N} hosted versions took ${b.toFixed(1)} ms per ask against ${s.toFixed(1)} ms with ${short.length}: the seat encodes every hosted ancestor on each ask and serves only 65`);
  } finally { await big.close(); await small.close(); }
});
