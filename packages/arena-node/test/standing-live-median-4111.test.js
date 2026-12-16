// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4086 attack run r60 hosting-1 (#1489): GET /owner/standing's per-game standing (kanban #3935) takes "the network's open rounds per
// game" from up to three address-book nodes' GET /games `live` counts and keeps THE LARGEST ANSWER (networkLiveRounds). The counts are
// signed by nobody, so ONE seat answering made-up counts decides every share the owner page shows: a game the node is left out of on
// 90 % of the network's rounds (the #3935 incident) no longer gets its warning, and invented games show up as rows. Safe behaviour: one
// seat's unsigned answer cannot replace what the other nodes agree on - the left-out warning stays. TEST keys only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { closeEach } from './close-each.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const dir0 = mkdtempSync(join(tmpdir(), 'wf1489-r60-hosting-1-'));
const SRC = `export const DECIDE = { name: 'stand', decide(moves) { const out = {}; for (const m of moves) out[m.key] = 'DRAW'; return out; } };\n`;
const FILE = join(dir0, 'decide-stand.mjs'); writeFileSync(FILE, SRC);
const HASH = sha(Buffer.from(SRC)), CFG = '44'.repeat(32);
const DEV = testDevKey('r60 hosting 1');
const SET = testDonationSet('r60 hosting 1');
const manifest = signManifest({ gameName: 'standgame', version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.HEAD_TO_HEAD,
  cores: [{ hash: Buffer.from(HASH, 'hex'), configs: [Buffer.from(CFG, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: [], gameDonationSetId: donationSetId(SET), players: 2, moveCount: 3,
  revealWindowMs: 60000n, gameDevPubkey: DEV.pubkey }, DEV);
const plugin = { name: 'standgame', manifest, gameId: gameIdOf(manifest), donationSet: SET, clientUrls: [], ancestors: [],
  cores: new Map([[HASH, { name: 'stand', hash: HASH, url: pathToFileURL(FILE).href, configs: new Map([[CFG, {}]]) }]]) };

const keyOf = (b) => { const secret = new Uint8Array(32).fill(b); return { secret, hex: Buffer.from(schnorr.getPublicKey(secret)).toString('hex') }; };
const announce = (k, endpoint) => signAddressAnnouncement({ node: k.hex, endpoint, atMs: Date.now() }, (d) => schnorr.sign(d, k.secret));

// the other nodes' GET /games, answered here (the seat reads them over https; globalThis.fetch is what server.js's capped fetch calls)
const honest = { node: 'aa'.repeat(32), games: [{ id: toHex(plugin.gameId), name: 'standgame', live: { rounds: 90, players: 180 } }, { id: 'bb'.repeat(32), name: 'other', live: { rounds: 10, players: 20 } }] };
const forged = { node: 'cc'.repeat(32), games: [{ id: 'dd'.repeat(32), name: 'invented', live: { rounds: 1e9, players: 1 } }] };
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, init) => {
  const s = String(u && u.url ? u.url : u);
  if (s.startsWith('https://honest-1.example/') || s.startsWith('https://honest-2.example/')) return new Response(JSON.stringify(honest), { status: 200, headers: { 'content-type': 'application/json' } });
  if (s.startsWith('https://malicious.example/')) return new Response(JSON.stringify(forged), { status: 200, headers: { 'content-type': 'application/json' } });
  return realFetch(u, init);
};

async function seatWith(endpoints) {
  const rec = { pubkey: toHex(schnorr.getPublicKey(new Uint8Array(32).fill(41))), claimedAtMs: 1 };
  const s = await serve(openStore(), { plugins: [plugin], port: 0, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  const B = `http://127.0.0.1:${s.port}`;
  let n = 61;
  // kanban #5164: a refused announcement closes the seat, or its server holds the test file open forever
  try {
    for (const e of endpoints) {
      const r = await realFetch(`${B}/address-announcement`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(announce(keyOf(n++), e)) });
      assert.equal(r.status, 200, `the book takes ${e}: ${await r.text()}`);
    }
  } catch (e) { try { await s.close(); } catch { /* the setup error is the one to report */ } throw e; }
  return { s, B };
}
const standing = async (B) => (await (await realFetch(`${B}/owner/standing`)).json());

test('#4111 (r60-hosting-1): one seat\'s made-up GET /games live counts do not hide the warning that the node is left out of 90 % of the rounds', { timeout: 60000 }, async () => {
  let a, b, failed = false;
  try {
    a = await seatWith(['https://honest-1.example', 'https://honest-2.example']);
    b = await seatWith(['https://honest-1.example', 'https://honest-2.example', 'https://malicious.example']);
    const ok = await standing(a.B);
    const g0 = (ok.games || []).find((g) => g.name === 'standgame');
    console.log('  honest only:', JSON.stringify({ share: g0 && g0.share, warnings: (ok.warnings || []).map((w) => w.kind) }));
    assert.ok(g0 && g0.share >= 0.85, 'control: the honest nodes say standgame is 90 % of the open rounds');
    assert.ok((ok.warnings || []).some((w) => w.kind === 'missing standgame'), 'control: the left-out warning is shown');
    const got = await standing(b.B);
    const g = (got.games || []).find((x) => x.name === 'standgame');
    console.log('  with one forging seat:', JSON.stringify({ share: g && g.share, warnings: (got.warnings || []).map((w) => w.kind), rows: (got.games || []).map((x) => `${x.name}:${x.rounds}`) }));
    assert.ok((got.warnings || []).some((w) => w.kind === 'missing standgame'), 'one seat\'s unsigned counts must not hide the left-out warning');
    assert.ok(!(got.games || []).some((x) => x.name === 'invented'), 'a game only one seat claims is not shown as most of the network\'s rounds');
  } catch (e) { failed = true; throw e; } finally {
    await closeEach([a && (() => a.s.close()), b && (() => b.s.close()), () => { globalThis.fetch = realFetch; }], failed);
  }
});
