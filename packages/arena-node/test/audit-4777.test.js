// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4777 (wf20 c2-collusion-census-1): an early reseat (kanban #4455) is "decided from signed words and a block, the same at every seat". A seated
// member (one alone, or two colluding with the lowest keys) signs TWO valid STALLED words for the same seating and key epoch that differ
// only in their self-declared tip, and hands one to some seats and the other to the rest. The words name the same signers at every seat,
// yet each seat keeps the first word per signer, computes another H, draws on another block and keeps its reseat for ever (never
// recomputed). The honest seats are split over two reseats of one table whose digests differ: no reseat gathers threshold signatures,
// the table stays VOID. SAFE: honest seats holding words by the same signers for the same epoch end on the same reseat (or refuse an
// equivocating member's words).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { createEarlyReseat } from '../src/early-reseat-seat.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { makeStalled } from '../../arena-protocol/src/early-reseat.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const GAME = new Uint8Array(32).fill(0x3b);
const b32 = (n) => new Uint8Array(32).fill(n);
const ANCHOR = toHex(new Uint8Array(32).fill(0xa7));
const verify = (s, m, k) => schnorr.verify(s, m, k);
const CONTRACT = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, protocolVersion: 40,
  gameId: GAME, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 1000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], roundIndex: 12,
};

test('an equivocating seated member does not split honest seats over two early reseats of one table', async () => {
  const ids = Array.from({ length: 7 }, () => schnorr.utils.randomSecretKey());
  const pk = ids.map((s) => toHex(schnorr.getPublicKey(s)));
  const nodes = [...pk].sort();
  const idx = (hex) => pk.indexOf(hex);
  // the attacker: the member with the lowest key (with a colluder, the two lowest); two honest signers follow
  const [atk, h1, h2] = nodes.slice(0, 3).map(idx);
  const word = (i, tip) => makeStalled({ anchor: ANCHOR, keyEpoch: 1, tip, nodes, absent: [], signer: pk[i] }, (d) => schnorr.sign(d, ids[i]));
  const honest = [word(h1, 100), word(h2, 100)];
  const toSeatA = word(atk, 100);
  const toSeatB = word(atk, 160);   // the same member, the same seating and epoch, another tip
  // a census of 20 bonded nodes (the 7 members among them); the chain is at 400 at both honest seats
  const others = Array.from({ length: 13 }, () => toHex(schnorr.getPublicKey(schnorr.utils.randomSecretKey())));
  const entries = [...pk, ...others].map((k, i) => ({ txid: b32(0x80 + i), vout: 0, pubkey: Uint8Array.from(Buffer.from(k, 'hex')), bondSats: 50000n, height: 1,
    hostedGames: [GAME], roles: ['game', 'settlement'], spent: false }));
  const hashAt = (h) => toHex(Uint8Array.from(Buffer.from(String(h * 7919).padStart(64, '0'), 'hex')));
  const seat = () => {
    const round = new Round(openStore(':memory:'));
    return createEarlyReseat({ db: round.db, me: round.pubkey, sign: (d) => schnorr.sign(d, round.identity.secret), verify, fetcher: async () => new Response('x', { status: 404 }),
      seats: () => [], tipHeight: async () => 400, blockHashAt: async (h) => hashAt(h), blockTimeAt: async () => Date.now(),
      censusEntriesAt: async () => entries, fromMs: 0, log: () => {} });
  };
  const A = seat(); const B = seat();
  const ctx = { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: nodes, drawn: [], slots: 7 };
  assert.equal(A.takeWords([toSeatA, ...honest], ctx), 3);
  assert.equal(B.takeWords([toSeatB, ...honest], ctx), 3);
  // later the words spread: each seat pulls the other's list - the second word of the attacker is ignored (first kept per signer)
  A.takeWords([toSeatB], ctx); B.takeWords([toSeatA], ctx);
  const ea = await A.evaluate(ctx, CONTRACT); const eb = await B.evaluate(ctx, CONTRACT);
  assert.ok(ea.reseated && eb.reseated, 'both seats reseat the table');
  const sa = new Set(A.wordsOf(ANCHOR).map((w) => w.signer)); const sb = new Set(B.wordsOf(ANCHOR).map((w) => w.signer));
  assert.deepEqual([...sa].sort(), [...sb].sort(), 'both seats hold words of the same three signers');
  console.log(`seat A: H ${ea.reseated.H} seated ${ea.reseated.seated.settlement.map((k) => k.slice(0, 8)).join(',')}`);
  console.log(`seat B: H ${eb.reseated.H} seated ${eb.reseated.seated.settlement.map((k) => k.slice(0, 8)).join(',')}`);
  assert.equal(ea.reseated.H, eb.reseated.H, 'two honest seats holding words of the same signers keep the same early reseat');
  assert.deepEqual(ea.reseated.seated, eb.reseated.seated, 'and seat the same members');
});
