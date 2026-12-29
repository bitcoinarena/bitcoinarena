// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6520 (#6135): one node's malformed answer is left out, the others count.
// a22 n10-crypto-client 4 (kanban #6135): claimPocketsAfterSlash - (a) one seat's /served-file-proofs row whose `node` is an object throws
// out of the Promise.all, no claim is made; (b) POST /slash-claim has no deadline: the slashed hoster itself, still asked, answers nothing and
// the player's second ticket is never claimed. SAFE: every open ticket is claimed at the honest seats.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
import { claimPocketsAfterSlash } from '../src/pocket-claims.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { playerSecretFor, identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pocketClaimSecret } from '../../arena-protocol/src/pocket.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk, pocketTicketsOfClaim } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const curve = { pointX: (sk) => schnorr.getPublicKey(sk), signSchnorr: (m, sk) => schnorr.sign(m, sk), verify: (s, m, k) => schnorr.verify(s, m, k) };
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key);
const NOW = 1_800_000_000_000, SEAT1 = 'https://seat1.testnet.example';
const contractAt = (closeMs) => ({ ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(closeMs) });
const SEED = new Uint8Array(32).fill(9);
const idSk = identitySecretFor(SEED), identity = { pubkey: curve.pointX(idSk), sign: (d) => curve.signSchnorr(d, idSk) };
const keys = {
  roundKey: (r, order) => { const sk = playerSecretFor(SEED, r, order); return { pubkey: curve.pointX(sk), sign: (d) => curve.signSchnorr(d, sk) }; },
  claimKey: (hoster) => ({ pubkey: curve.pointX(pocketClaimSecret(SEED, hoster)) }),
  consent: () => ({ identityPubkey: identity.pubkey, identitySig: curve.signSchnorr(new Uint8Array(32).fill(1), idSk) }),
};
const door = (s) => `https://door-${s.hex.slice(0, 8)}`;
const list = SEATS.map((s) => ({ pubkey: s.hex, endpoint: door(s) }));

/** One funded pocket at hoster SEATS[0] for a round of its own; -> the seats' Round objects by base. */
async function funded(closeMs) {
  const c = contractAt(closeMs), bytes = encodeRoundContract(c), id = toHex(roundId(c)), rounds = new Map();
  for (const s of SEATS) {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    r.get = (x) => (toHex(x) === id ? { contract: bytes } : null);
    rounds.set(door(s), { r, s });
  }
  const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] };
  const fetcher = async (url, init) => {
    const { r, s } = rounds.get(String(url).replace(/\/pocket-ticket$/, ''));
    const got = pocketTicketAsk(JSON.parse(init.body), { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) });
    return { status: got.status, json: async () => got.body };
  };
  const w = { msat: 3_000_000n };
  w.balanceMsat = async () => String(w.msat);
  w.sendEcash = async (m) => { w.msat -= BigInt(m); return JSON.stringify({ ecash: `notes:${m}` }); };
  w.receiveEcash = async () => JSON.stringify({ state: 'Success' });
  const f = walletFrameServer({ nodes: [{ node: SEATS[0].hex, endpoint: SEAT1 }], parentOrigin: SEAT1, wallet: w, identity, verify: curve.verify, keys,
    committeeOf: async () => ({ ok: true, seats: list }), fetcher, now: () => NOW });
  const got = await f.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: 'pocket.fund', args: { contract: toHex(bytes), needMsat: '120000', session: 'ab'.repeat(32), order: 0 } }, SEAT1);
  assert.equal(got.ok, true, got.why);
  return rounds;
}
const SLASH = 'cd'.repeat(32), hoster = SEATS[0].hex;
const seats = list.map((x) => ({ base: x.endpoint, pubkey: x.pubkey }));
/** The seats over HTTP: `own(base, u)` a hostile seat's own answer, or null. */
const fetcherOver = (pockets, posted, own) => async (url, init) => {
  const u = new URL(url), base = `${u.protocol}//${u.host}`;
  const h = own(base, u); if (h) return h;
  if (u.pathname === '/served-file-proofs') return { ok: true, status: 200, json: async () => ({ proofs: [{ node: hoster, proof: SLASH, slashed: true }] }) };
  if (u.pathname === '/pocket-tickets') return { ok: true, status: 200, json: async () => ({ tickets: pockets.flatMap((m) => { const { r, s } = m.get(base);
    return pocketTicketsOfClaim(u.searchParams.get('claim'), { round: r, sign: (d) => schnorr.sign(d, s.sk) }).body.tickets; }) }) };
  if (u.pathname === '/slash-claim') { posted.add(JSON.parse(init.body).ticket.round); return { status: 201, json: async () => ({ ok: true }) }; }
  return { status: 404, json: async () => ({}) };
};

test('fixture: two pockets at one slashed hoster are both claimed', async () => {
  const pockets = [await funded(NOW + 600000), await funded(NOW + 700000)], posted = new Set();
  const r = await claimPocketsAfterSlash({ seed: SEED, curve, seats, fetcher: fetcherOver(pockets, posted, () => null) });
  assert.equal(r.claims.length, 2, JSON.stringify(r.claims)); assert.equal(posted.size, 2);
});

test('one seat\'s /served-file-proofs row with an object for its node does not stop the claim', async () => {
  const pockets = [await funded(NOW + 600000)], posted = new Set(), bad = door(SEATS[6]);
  const own = (base, u) => (base === bad && u.pathname === '/served-file-proofs'
    ? { status: 200, json: async () => JSON.parse('{"proofs":[{"slashed":true,"node":{"toString":1,"valueOf":1},"proof":"x"}]}') } : null);
  let why = null;
  try { await claimPocketsAfterSlash({ seed: SEED, curve, seats, fetcher: fetcherOver(pockets, posted, own) }); } catch (e) { why = `${e.name}: ${e.message}`; }
  console.log(`  MEASURED junk proof row: claims posted ${posted.size}, threw ${why}`);
  assert.equal(posted.size, 1, `no claim was made: ${why}`);
});

test('the slashed hoster answering no POST /slash-claim does not hold back the claim of the player\'s second pocket', async () => {
  const pockets = [await funded(NOW + 600000), await funded(NOW + 700000)], posted = new Set();
  // as fetch: an answer that never comes, ended only by the caller's own signal
  const fetcher = async (url, init) => {
    const u = new URL(url);
    if (`${u.protocol}//${u.host}` === door(SEATS[0]) && u.pathname === '/slash-claim')
      return new Promise((_, no) => { if (init.signal) init.signal.addEventListener('abort', () => no(new Error('aborted'))); });
    return fetcherOver(pockets, posted, () => null)(url, init);
  };
  const done = await Promise.race([claimPocketsAfterSlash({ seed: SEED, curve, seats, fetcher, ms: 500 }).then(() => 'done'),
    new Promise((r) => { setTimeout(() => r('still waiting'), 10000); })]);
  console.log(`  MEASURED silent hoster, ms 500, after 10 s: ${done}, tickets claimed ${posted.size} of 2`);
  assert.equal(posted.size, 2, `the second pocket was never claimed (${done})`);
});
