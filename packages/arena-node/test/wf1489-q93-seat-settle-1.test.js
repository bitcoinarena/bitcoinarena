// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93-seat-settle-1: ONE MALICIOUS GUARDIAN SEAT REPLAYS A SUPERSEDED, GENUINELY SIGNED SEASON ACCOUNT in its GET /leaderboard-winners
// evidence. A round's account changes after its seats signed it (season-read.js: a late loser's entry, FINAL and FAILED, reads as its lock
// amount back until its own late settlement is ACCEPTED, then 0) - so the round's own seats signed two accounts of it at two times. The
// malicious guardian kept the old one (any GET /season-rounds read during that window) and hands it in beside the current one. The
// coordinator's union (leaderboard-freeze.js) then counts two standing accounts and leaves the round out; its own check refuses that plan
// ("leaves out round ... which this seat counts"), every pass, at every coordinator: the leaderboard payout is never planned.
// SAFE BEHAVIOUR: one guardian's evidence cannot keep a round every honest seat's own frozen read counts off the plan; the payout is PAID.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { createReservePayouts, PAYOUT } from '../src/reserve-payout.js';
import { createWinnersBook, winnersStep, WINNERS, WINNERS_EVENT, FREEZE_GRACE_MS } from '../src/leaderboard-freeze.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { trustedDealerSplit } from '../../arena-protocol/src/frost.js';
import { evenGroupSecret } from '../../arena-protocol/src/frost-bip340.js';
import { mergeSeasonAccounts, mergeSignedSeasonAccounts, SEASON_NETWORK_AGREE } from '../../arena-protocol/src/season.js';
import { leaderboardWinners } from '../../arena-protocol/src/leaderboard-winners.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { DELIVERED, FAILED } from '../../arena-protocol/src/payout.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { contractRound, seatAnswer, drawOf } from './signed-season-fixture.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const h = (n) => n.toString(16).padStart(2, '0').repeat(32);
const GAME = h(0x9a);
const T0 = Date.UTC(2026, 9, 10);
const S = 100000n;
const en = (player, payoutMsat, roundKey) => ({ player, roundKey, name: null, stakeMsat: S, payoutMsat, outcome: payoutMsat > S ? DELIVERED : FAILED, score: 1 });
const [A, B, C, D, X] = [0x0a, 0x0b, 0x0c, 0x0d, 0x0e].map(h);
const R1 = contractRound({ gameId: GAME, startMs: T0 + 3600000, n: 1, entries: [en(A, 3n * S, h(0xa1)), en(B, 0n, h(0xb1)), en(C, 0n, h(0xc1)), en(D, S, h(0xd1))] });
// kanban #2841: a place needs an identity older than the week with 3 older opponents - A, B, C and D played a paid round the day before;
// A's one entry of the week paid 10 % of S in fees, so its place is capped at 10 x 10,000 = 100,000 msat
const R0 = contractRound({ gameId: GAME, startMs: T0 - 86400000, n: 5, entries: [en(A, 90000n, h(0xa0)), en(B, 90000n, h(0xb0)), en(C, 90000n, h(0xc0)), en(D, 90000n, h(0xd0))] });
const R2 = contractRound({ gameId: GAME, startMs: T0 + 7200000, n: 2, entries: [en(C, 2n * S, h(0xc2)), en(D, 0n, h(0xd2))] });
const R3 = contractRound({ gameId: GAME, startMs: T0 + 8000000, n: 4, entries: [en(D, 9n * S, h(0xd4)), en(B, 0n, h(0xb4))] });
const SEASON = { games: [GAME], fromMs: T0, toMs: T0 + 7 * 86400000, top: 3, amountMsat: 3000000n, splitBps: [] };
const DUE_MS = SEASON.toMs + FREEZE_GRACE_MS;
// THE DRAWS EVERY GUARDIAN COMPUTES: honest rounds on seats 1-9; the invented one on the colluders 11-13 and six others
const DRAW = drawOf(new Map(), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
const HONEST = (rounds, seats = [1, 2, 3, 4, 5]) => seats.map((n) => [`seat-${n}`, seatAnswer(n, rounds)]);

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const G = evenGroupSecret(0x7654321n, curve);
const DEAL = trustedDealerSplit({ secret: G.secret, max: 7, min: 5, coefficients: [3n, 5n, 7n, 11n], curve });
const KEY = DEAL.groupPublicKey;
const NODE_KEYS = Array.from({ length: 7 }, (_, i) => toHex(schnorr.getPublicKey(Uint8Array.from({ length: 32 }, (_, j) => (j === 31 ? i + 1 : 8))))).sort();
// each seat's node key signs the payout records it hands on (kanban #1156)
const SECRET_OF = new Map(Array.from({ length: 7 }, (_, i) => { const sk = Uint8Array.from({ length: 32 }, (_, j) => (j === 31 ? i + 1 : 8)); return [toHex(schnorr.getPublicKey(sk)), sk]; }));
const FEES = { ppm: 100n, baseMsat: 1000n };
const FED = 'b1'.repeat(32);
const LB = 'cc'.repeat(32);

/** Seven guardian seats; `views(i)` what seat i's collect gets from the network (a Map of answers). */
function world(views, { clock = { now: DUE_MS } } = {}) {
  const fed = { contracts: new Map(), submits: [], atSubmit: [] };
  const reserveRows = [20000000n, 20000000n].map((m, i) => ({ outpoint: `${String(i + 1).padStart(2, '0').repeat(32)}:0`, amountMsat: String(m), verifiedMs: i + 1 }));
  for (const r of reserveRows) fed.contracts.set(r.outpoint, { key: toHex(KEY), msat: BigInt(r.amountMsat), spent: false });
  const msgOf = (o) => sha256(new TextEncoder().encode(JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v))));
  const seats = [];
  const chain = { tip: null };
  const port = {
    fees: async () => FEES,
    status: async (at) => { const c = fed.contracts.get(`${toHex(at.txid)}:${at.outIdx}`); return { blockCount: 0, stored: c && !c.spent ? { contractId: 'c', blocksLeft: 0 } : null }; },
    settle: async ({ claimPk, refunds, payouts, nonce, signature = null }) => {
      const message = msgOf({ k: claimPk, r: refunds.map((x) => [toHex(x.outpoint.txid), String(x.outpoint.outIdx), x.amountMsat]), p: payouts, n: nonce });
      if (!signature) return { message: toHex(message) };
      if (!schnorr.verify(signature, message, claimPk.subarray(1))) return { accepted: false, error: 'the signature does not verify' };
      // THE IRREVERSIBLE STEP: what every seat holds persisted at this moment
      fed.atSubmit.push(seats.map((s) => ({ winners: s.book.stateOf(LB), payout: (s.api.stateOf(LB) || {}).state || null, list: s.book.recordOf(LB).winnersId || null })));
      for (const x of refunds) { const c = fed.contracts.get(`${toHex(x.outpoint.txid)}:${x.outpoint.outIdx}`); if (!c || c.spent) return { accepted: false, error: 'an input is not spendable' }; }
      for (const x of refunds) fed.contracts.get(`${toHex(x.outpoint.txid)}:${x.outpoint.outIdx}`).spent = true;
      const txid = toHex(message);
      payouts.forEach((p, i) => fed.contracts.set(`${txid}:${i}`, { key: toHex(p.payoutPk), msat: p.msat, spent: false }));   // as the real federation
      fed.submits.push({ txid, payouts: payouts.map((p) => [toHex(p.payoutPk), p.msat]) });
      return { txid, accepted: true };
    },
  };
  const due = [{ id: LB, federation: FED, amountSats: 3000n, paymentHeight: 600, decidableAt: 520 }];
  for (let i = 0; i < 7; i++) {
    const s = { inbox: [], collects: 0 };
    const db = openStore(':memory:');
    s.book = createWinnersBook({ db, paramsOf: async () => ({ ok: true, ...SEASON }), collect: async () => { s.collects++; return new Map(views(i)); },
      seatsOf: DRAW, verify, now: () => clock.now });
    s.api = createReservePayouts({ db, me: NODE_KEYS[i], heightNow: () => chain.tip, curve, random: rand, network: 'testnet4', passed: () => [], leaderboards: () => due, winners: s.book, sign: (d) => schnorr.sign(d, SECRET_OF.get(NODE_KEYS[i])),
      reserveRows: () => reserveRows, portOf: async () => port, payRequest: async () => ({ ok: false }), invoiceFor: async () => ({ ok: false }),
      broadcast: (rec) => { for (const o of seats) if (o !== s) o.inbox.push(rec); },
      guardians: () => new Map([[FED, { members: NODE_KEYS, key: KEY, needed: 5, signer: { id: i + 1, share: DEAL.shares[i].share },
        peers: seats.filter((o) => o !== s).map((o) => ({ commit: (b) => o.api.commit(b), share: (b) => o.api.share(b), winners: async (id) => o.book.recordOf(id) })) }]]) });
    // ONE CHAIN (kanban #1159): every seat reads the height the last pass ran at, as a seat reads its tip
    { const pass = s.api.round; s.api.round = (o = {}) => { chain.tip = o.height; return pass(o); }; }
    seats.push(s);
  }
  const deliver = async () => { for (const s of seats) { while (s.inbox.length) await s.api.learn(s.inbox.shift()); } };
  return { fed, seats, deliver, clock };
}
const paidTo = (w) => w.fed.submits[0].payouts.slice(0, -1).map(([k, msat]) => [k, String(msat)]);
const keyOf = (p) => toHex(refundKeyOf(fromHex(p)));


// R1 AS ITS SEATS SIGNED IT BEFORE B's LATE SETTLEMENT: B (FAILED) read as its lock amount back - the same contract, the same round id
const R1_EARLIER = contractRound({ gameId: GAME, startMs: T0 + 3600000, n: 1, entries: [en(A, 3n * S, h(0xa1)), { ...en(B, 0n, h(0xb1)), payoutMsat: S, outcome: FAILED }, en(C, 0n, h(0xc1)), en(D, S, h(0xd1))] });

test('control: seven honest guardians pay the leaderboard', async () => {
  const w = world(() => HONEST([R0, R1, R2]));
  const r = (await w.seats[0].api.round({ height: 600 })).find((x) => x.id === LB);
  assert.deepEqual([r.ok, r.state], [true, PAYOUT.PAID], r.why);
});

test('one guardian replaying R1\'s superseded signed account does not stop the leaderboard payout', async () => {
  assert.equal(R1_EARLIER.roundId, R1.roundId, 'the same round');
  // the five seats' genuine signatures over the earlier account, as their GET /season-rounds handed them on in the window
  const stale = mergeSignedSeasonAccounts(HONEST([R1_EARLIER]).map(([, v]) => v), { seatsOf: DRAW, verify });
  assert.equal(stale.rounds.length, 1, 'the earlier account stood on its own: five of its seats signed it');
  const w = world(() => HONEST([R0, R1, R2]));
  const bad = w.seats[6];
  const real = bad.book.recordOf.bind(bad.book);
  bad.book.recordOf = (id) => {
    const r = real(id);
    return { ...r, state: WINNERS.FROZEN, evidence: [...(r.evidence || []), ...stale.evidence] };
  };
  await bad.book.freeze(LB);
  const r = (await w.seats[0].api.round({ height: 600 })).find((x) => x.id === LB);
  assert.deepEqual([r.ok, r.state], [true, PAYOUT.PAID], `one guardian's replayed evidence stopped the payout: ${r.why}`);
});
