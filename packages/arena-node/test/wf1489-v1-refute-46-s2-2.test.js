// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 refute (skeptic 2) of #1538: the RETRY path. #1538 bounds ONE trial to TRIAL_MS, but autoUpdate (no owner act;
// its sources are the network's own seats when none are named) takes every entry of a source's GET /games listing - up to
// PEER_LISTING_GAMES (64) - and never remembers a version the trial refused. A peer seat that lists ONE refused, developer-
// signed version many times makes the seat fetch and trial it again for every line, in one sweep: N x TRIAL_MS of the seat's
// own thread, back to back (64 lines: ~96 s per sweep, every sweep). The bound the fix claims ("at most about 1.5 s per core")
// holds per call, not per version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { packageOf } from '../src/plugin-package.js';
import { ownerSecretFromSeed } from '../src/owner.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf, encodeManifest } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const srcDir = mkdtempSync(join(tmpdir(), 'arena-s2-'));
function game({ version, parent = NO_PARENT, src, tag }) {
  const file = join(srcDir, `decide-${tag}.mjs`); writeFileSync(file, src);
  const hash = sha(Buffer.from(src)), cfg = '22'.repeat(32), set = testDonationSet('tic'), key = testDevKey('tic dev');
  const manifest = signManifest({ gameName: 'tic', gameDevPubkey: key.pubkey, version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
    cores: [{ hash: Buffer.from(hash, 'hex'), configs: [Buffer.from(cfg, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
    rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: [], gameDonationSetId: donationSetId(set), players: 2, moveCount: 3, revealWindowMs: 60000n }, key);
  return { name: 'tic', manifest, gameId: gameIdOf(manifest), donationSet: set, clientUrls: [],
    cores: new Map([[hash, { name: `tic ${tag}`, hash, url: pathToFileURL(file).href, configs: new Map([[cfg, {}]]) }]]) };
}
const honest = `export const DECIDE = { name: 'tic', decide(moves) { const out = {}; for (const m of moves) out[m.key] = 'DRAW'; return out; } };\n`;
// passes the scan (no while(true), no for(;;)); spins every call until the trial's deadline ends it
const spinning = `export const DECIDE = { name: 'tic2', decide(moves) { let x = 0; for (let i = 0; i < 1e13; i++) x = (x + i) | 0; return { x }; } };\n`;

test('#1489-v1-refute-46-s2-2: one refused version listed N times by a peer seat is trialed N times in one sweep', async () => {
  const v1 = game({ version: 1, src: honest, tag: 'h1' });
  const v2 = game({ version: 2, parent: v1.gameId, src: spinning, tag: 's2' });
  const id2 = toHex(v2.gameId), pkg2 = JSON.stringify(packageOf(v2));
  const LINES = 6;
  // kanban #5405: the trials of each sweep - a GET /games starts one, and sweeps never overlap (server.js autoUpdating)
  let gamesHits = 0, pluginHits = 0; const perSweep = [];
  // THE PEER SEAT: lists the one signed, refused v2 LINES times; hands its package over each time it is asked
  const peer = createServer((req, res) => {
    if (req.url.startsWith('/games')) { gamesHits++; perSweep.push(0); res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ games: Array.from({ length: LINES }, () => ({ id: id2, manifest: toHex(encodeManifest(v2.manifest)) })) })); }
    if (req.url.startsWith('/plugin')) { pluginHits++; perSweep[perSweep.length - 1]++; res.setHeader('content-type', 'application/json'); return res.end(pkg2); }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  const P = `http://127.0.0.1:${peer.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), 'arena-plugins-'));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1, settings: { autoUpdate: true, sources: [P] } };
  const SWEEP_MS = 3000;   // kanban #5405: a sweep every 3 s, not 60 s; the second one starting shows the first one is over
  process.env.ARENA_AUTO_UPDATE_MS = String(SWEEP_MS);
  const b = await serve(openStore(), { plugins: [v1], port: 0, pluginsDir: dir, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  delete process.env.ARENA_AUTO_UPDATE_MS;
  // the seat's own thread (this process): the longest stretch it could not run a timer
  let last = Date.now(), worstLag = 0, blocked = 0;
  const tick = setInterval(() => { const now = Date.now(), lag = now - last - 20; if (lag > worstLag) worstLag = lag; if (lag > 200) blocked += lag; last = now; }, 20);
  try {
    // one sweep, as the timer would run it (10 minutes on a seat); exposed for the test through the interval it is on
    const t0 = Date.now();
    for (const stop = t0 + 2 * SWEEP_MS + LINES * 1600 + 30000; gamesHits < 2 && Date.now() < stop;) await new Promise((r) => setTimeout(r, 100));
    clearInterval(tick);
    console.log(`sweeps (GET /games) ${gamesHits}, trials (GET /plugin) ${pluginHits}, the seat's thread blocked ${blocked} ms in ${Date.now() - t0} ms, worst stretch ${worstLag} ms`);
    assert.ok(gamesHits >= 2, 'a sweep ran to its end');
    assert.ok(perSweep[0] <= 1, `one refused version listed ${LINES} times was fetched and trialed ${perSweep[0]} times in one sweep: the seat's thread was held ${blocked} ms`);
  } finally { clearInterval(tick); await b.close(); peer.close(); }
});
