// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 seat-hosting-1 (find only, TEST keys only): ONE network seat relays the developer's GENUINE family head (v4) to a seat that
// holds v1, with the ancestors cut down to [v2, v3] - a chain that stands only on the v1 the taker already holds. checkPackage passes it
// (parentOf: the hosted versions), checkHeadUpdate passes it (heldBelow), adoptPackage keeps the relay's ancestors (head take: never the
// taker's own chain) and hosts v4. But every later reader of the installed package checks it WITHOUT the held versions: loadInstalled
// (main.js at every start; the installer's advertisement refresh, apps.js hostedGameIdsOf) refuses v4 ("its version 2 does not stand").
// Safe behaviour: a version the seat took and runs is still hosted after its next start (as one taken from an honest source is).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { loadInstalled } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { closeEach } from './close-each.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const dir0 = mkdtempSync(join(tmpdir(), 'wf1489-q92-1-'));
const SRC = `export const DECIDE = { name: 'fam', decide(moves) { const out = {}; const best = Math.max(...moves.map((m) => m.move));
  const winners = moves.filter((m) => m.move === best).length; for (const m of moves) out[m.key] = winners === moves.length ? 'DRAW' : m.move === best ? 'WIN' : 'LOSS'; return out; } };\n`;
const FILE = join(dir0, 'decide-fam.mjs'); writeFileSync(FILE, SRC);
const HASH = sha(Buffer.from(SRC)), CFG = '33'.repeat(32);
const DEV = testDevKey('wf1489 q92 hosting 1');
const SET = testDonationSet('wf1489 q92 hosting 1');
const bodyOf = (version, parent) => ({ gameName: 'q92game', version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
  cores: [{ hash: Buffer.from(HASH, 'hex'), configs: [Buffer.from(CFG, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: [], gameDonationSetId: donationSetId(SET), players: 2, moveCount: 3,
  revealWindowMs: 60000n, gameDevPubkey: DEV.pubkey });
function family(n) {
  const out = [];
  let parent = NO_PARENT;
  for (let v = 1; v <= n; v++) {
    const manifest = signManifest(bodyOf(v, parent), DEV);
    out.push({ name: 'q92game', manifest, gameId: gameIdOf(manifest), donationSet: SET, clientUrls: [], ancestors: out.map((x) => x.manifest),
      cores: new Map([[HASH, { name: 'fam', hash: HASH, url: pathToFileURL(FILE).href, configs: new Map([[CFG, {}]]) }]]) });
    parent = out[out.length - 1].gameId;
  }
  return out;
}

// a seat B holding v1 (its release's app), automatic updates on with `source` as its one source; answers once it hosts v4
async function takerFrom(fam, source) {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-q92-1-b-'));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(92));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  process.env.ARENA_AUTO_UPDATE_MS = '300';
  const b = await serve(openStore(), { plugins: [fam[0]], port: 0, pluginsDir: dir, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  delete process.env.ARENA_AUTO_UPDATE_MS;
  // kanban #5164: a step after B's start that throws closes B, or its server holds the test file open forever
  try {
    const B = `http://127.0.0.1:${b.port}`;
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = signOwnerRequest({ node, action: 'settings', args: { autoUpdate: true, sources: [source] }, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    assert.equal((await fetch(`${B}/owner/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) })).status, 200);
    const v4 = toHex(fam[3].gameId);
    let held = false;
    for (let i = 0; i < 150 && !held; i++) {
      await new Promise((ok) => setTimeout(ok, 200));
      const games = (await (await fetch(`${B}/games`)).json()).games;
      held = games.some((g) => g.id === v4);
    }
    return { b, dir, held };
  } catch (e) { try { await b.close(); } catch { /* the setup error is the one to report */ } throw e; }
}

test('a head taken from one relaying seat with a chain cut to [v2, v3] is still hosted after the seat restarts', { timeout: 120000 }, async () => {
  const fam = family(4);
  const c = await serve(openStore(), { plugins: fam, port: 0 });   // an honest seat holding v1..v4
  let relay = null, honest = null, poisoned = null, failed = false;
  // kanban #5164: a step after C's start that throws closes C and the relay, or they hold the test file open forever
  try {
    const C = `http://127.0.0.1:${c.port}`;
    const v4 = toHex(fam[3].gameId);
    // THE RELAY: lists the genuine v4 and hands the genuine package, its ancestors cut to the two versions above the taker's v1
    const genuine = await (await fetch(`${C}/plugin?game=${v4}`)).json();
    assert.equal(genuine.ancestors.length, 3, 'the honest seat hands v4 with its whole chain v1..v3');
    const relayed = { ...genuine, ancestors: genuine.ancestors.slice(1) };
    const listing = (await (await fetch(`${C}/games`)).json()).games.filter((g) => g.id === v4);
    relay = createServer((q, r) => {
      const u = new URL(q.url, 'http://x');
      if (u.pathname === '/games') { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ node: '00'.repeat(32), games: listing })); }
      if (u.pathname === '/plugin' && u.searchParams.get('game') === v4) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify(relayed)); }
      r.writeHead(404); r.end();
    });
    await new Promise((ok) => relay.listen(0, '127.0.0.1', ok));
    const R = `http://127.0.0.1:${relay.address().port}`;
    // control: taken from the honest seat, the installed v4 loads at the next start
    honest = await takerFrom(fam, C);
    assert.ok(honest.held, 'control: the seat takes v4 from the honest source');
    const h = await loadInstalled(honest.dir, { verify: verifyEd25519 });
    assert.deepEqual(h.registrations.map((g) => toHex(g.gameId)), [v4], 'control: v4 from the honest source loads at the next start');
    // the attack: the same genuine v4, relayed with the cut chain
    poisoned = await takerFrom(fam, R);
    assert.ok(poisoned.held, 'the seat takes the genuine v4 from the relay and runs it now');
    assert.ok(readdirSync(poisoned.dir).includes(v4), 'v4 is kept on disk');
    const p = await loadInstalled(poisoned.dir, { verify: verifyEd25519 });   // what main.js and the installer's games refresh read
    console.log('  at the next start:', JSON.stringify({ hosted: p.registrations.map((g) => `v${g.manifest.version}`), refused: p.refused.map((x) => x.why) }));
    assert.deepEqual(p.registrations.map((g) => toHex(g.gameId)), [v4], 'the v4 the seat took and runs is still hosted after its next start');
  } catch (e) { failed = true; throw e; } finally {
    await closeEach([honest && (() => honest.b.close()), poisoned && (() => poisoned.b.close()), () => c.close(), relay && (() => { relay.close(); })], failed);
  }
});
