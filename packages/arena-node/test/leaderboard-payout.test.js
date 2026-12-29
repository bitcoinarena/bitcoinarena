// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A LEADERBOARD PAYOUT, END TO END (2026-10-17/18): the pass rule - YES >= 25 % of the voting weight over the 2-week
// vote, no signal, a larger NO does not block it; the winners - the top N of the season by P&L, identities only (rows without one are
// skipped and the next moves up), a tie at the cut sharing the places it spans; the 10 % cap; and the payout - seven guardian seats on
// one fake federation pay the winners in the federation from the reserves, and a winner's page collects its payout as a zap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { createFundingBook } from '../src/funding-book.js';
import { createReservePayouts, PAYOUT, PLAN_EXPIRY_BLOCKS, leaderboardAmounts, planIdOf, nonceOf, askDigestOf, commitmentListOf, recordDigestOf } from '../src/reserve-payout.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { trustedDealerSplit } from '../../arena-protocol/src/frost.js';
import { evenGroupSecret, aggregate340 } from '../../arena-protocol/src/frost-bip340.js';
import { encodeLeaderboardPayout, leaderboardPayoutId, leaderboardPasses, leaderboardVotePeriod, LB_SCOPE } from '../../arena-protocol/src/leaderboard-payout.js';
import { leaderboardWinners, leaderboardCap } from '../../arena-protocol/src/leaderboard-winners.js';
import { fundingTally, FUNDING_SCHEDULES } from '../../arena-protocol/src/funding.js';
import { encodeVote, voteMessage, CHOICE } from '../../arena-protocol/src/ballot.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { DELIVERED, FAILED } from '../../arena-protocol/src/payout.js';
import { collectZaps } from '../../arena-client/src/identity.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { createWinnersBook, winnersIdOf, FREEZE_GRACE_MS } from '../src/leaderboard-freeze.js';
import { contractRound, answersOf, drawOf } from './signed-season-fixture.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const sk = (n) => { const b = new Uint8Array(32); b[0] = 7; b[31] = n; return b; };
const pk = (n) => schnorr.getPublicKey(sk(n));
const hx = (n) => n.toString(16).padStart(2, '0').repeat(32);
const FED = 'b1'.repeat(32);
const P = (over = {}) => ({ networkId: new Uint8Array(32).fill(7), author: pk(1), publishedHeight: 100, scope: LB_SCOPE.GAME, gameName: 'btc-updown-15m', top: 3,
  amountSats: 3000n, federationId: fromHex(FED), splitBps: [], periodDays: 7, paymentHeight: 600, purpose: 'the best three of the week', ...over });

// ---- 1. THE PASS RULE: YES >= 25 % of the voting weight, nothing else ----
test('the pass edge: YES at 24.99 % of the voting weight fails, at 25 % passes - also when NO outweighs YES; ABSTAIN is not YES', () => {
  const id = leaderboardPayoutId(P());
  const census = (yes, no, abstain = 0) => [[21, yes], [22, no], [23, abstain]].filter(([, w]) => w > 0)
    .map(([n, w]) => ({ pubkey: pk(n), outpoint: `${hx(n)}:0`, bondSats: BigInt(w), weight: BigInt(w) }));
  const vote = (n, choice) => ({ payload: encodeVote({ proposalId: id, choice, signature: schnorr.sign(voteMessage(id, choice), sk(n)) }), height: 105, txid: 'aa'.repeat(32) });
  const count = (yes, no, abstain = 0) => leaderboardPasses(fundingTally({ proposalId: id, census: census(yes, no, abstain),
    votes: [vote(21, CHOICE.YES), vote(22, CHOICE.NO), ...(abstain ? [vote(23, CHOICE.ABSTAIN)] : [])], from: 100, until: 2116, verify }));
  const under = count(2499, 7501), at = count(2500, 7500);
  assert.deepEqual([under.yesOfAllPct, under.passed], [24.99, false]);
  assert.deepEqual([at.yesOfAllPct, at.passed, at.approvalPct], [25, true, 25], '25 % YES passes though NO is 75 % of the votes');
  assert.equal(count(2000, 2000, 6000).passed, false, 'ABSTAIN is not YES: 20 % YES of the weight fails');
  assert.equal(at.rule, 'YES >= 25 % of the voting weight');
  // no signal: the vote starts at publication and runs 2016 blocks
  assert.deepEqual(leaderboardVotePeriod({ proposal: P() }), { from: 100, until: 2116, last: 2115, decidableAt: 2120 });
});

test('a seat keeps it, opens its vote at publication with no signal, and decides it by the 25 % rule alone', async () => {
  const S = FUNDING_SCHEDULES.short;
  const chain = { tip: 100, blocks: new Map(), bonds: [] };
  const at = (h) => chain.blocks.get(h) || (chain.blocks.set(h, { hash: `${h}`.padStart(64, '0'), votes: [] }), chain.blocks.get(h));
  const bond = (n, sats) => ({ pubkey: pk(n), outpoint: `${hx(n)}:0`, bondSats: BigInt(sats), height: 50, maturity: 100000 });
  chain.bonds = [bond(21, 2500), bond(22, 7500)];
  const book = createFundingBook({ db: openStore(':memory:'), verify, schedule: S, tip: async () => chain.tip, isBonded: () => true,
    activeAt: async () => ({ ok: false, why: 'no signal is asked' }),
    voteChain: { tipHeight: async () => chain.tip, blockHashAt: async (h) => (h <= chain.tip ? at(h).hash : null), votesAt: async (h) => at(h).votes.map((v) => ({ ...v, height: h })),
      censusAt: async () => chain.bonds.map((b) => ({ ...b })) } });
  const p = P({ paymentHeight: 100 + S.vote + S.decideDepth + 5 });
  const id = leaderboardPayoutId(p);
  const kept = await book.add('leaderboard', toHex(Uint8Array.from([...encodeLeaderboardPayout(p), ...schnorr.sign(id, sk(1))])));
  assert.equal(kept.ok, true, kept.why);
  assert.deepEqual(await book.decide(), [], 'no signal is decided for it');
  at(100).votes.push({ payload: encodeVote({ proposalId: id, choice: CHOICE.YES, signature: schnorr.sign(voteMessage(id, CHOICE.YES), sk(21)) }), txid: 'aa'.repeat(32) });
  at(101).votes.push({ payload: encodeVote({ proposalId: id, choice: CHOICE.NO, signature: schnorr.sign(voteMessage(id, CHOICE.NO), sk(22)) }), txid: 'bb'.repeat(32) });
  chain.tip = 100 + S.vote - 1 + S.decideDepth - 1;
  const [v] = await book.voteRound();
  assert.deepEqual([v.passed, v.yesSats, v.noSats, v.yesOfAllPct], [true, '2500', '7500', 25], 'decided passed at 25 % YES, NO at 75 %');
  assert.deepEqual(book.leaderboardsPassed().map((x) => x.id), [toHex(id)]);
  assert.equal(book.leaderboardList(chain.tip)[0].vote.state, 'passed');
  // a payment height before the vote can be decided: refused
  const early = P({ paymentHeight: 101 });
  assert.match((await book.add('leaderboard', toHex(Uint8Array.from([...encodeLeaderboardPayout(early), ...schnorr.sign(leaderboardPayoutId(early), sk(1))])))).why, /comes before its vote is decided/);
});

// ---- 2. THE WINNERS ----
// identities: a seed's identity key for the winner whose page collects; a row's player is an identity when its entries name a round key
// that is not the player
const SEED = new Uint8Array(32).fill(0x5e);
const A = toHex(schnorr.getPublicKey(identitySecretFor(SEED)));
const B = hx(0x0b), C = hx(0x0c), D = hx(0x0d), E = hx(0x0e), F = hx(0x0f);
const GAME = hx(0x9a);
const T0 = Date.UTC(2026, 9, 10);
// kanban #2841: a place needs an identity older than the week with 3 distinct opponents older than the week, and is capped at 10x its week's
// entry fees (10 % of a stake each): all six played a paid round the day before, the week's round seats all six, and a 10,000 sat stake caps a
// place at 10,000,000 msat
const S0 = 10000000n;
const en = (player, netMsat, roundKey) => ({ player, outcome: netMsat > -S0 ? DELIVERED : FAILED, score: null, payoutMsat: S0 + netMsat, stakeMsat: S0, name: null, roundKey });
const ROUNDS = [
  { roundId: hx(0x10), gameId: GAME, startMs: T0 - 86400000, entries: [A, B, C, D, E, F].map((p, i) => en(p, -S0 / 10n, hx(0x30 + i))) },
  { roundId: hx(0x11), gameId: GAME, startMs: T0 + 3600000, entries: [en(A, 300000n, hx(0xa1)), en(B, 1000000n, B), en(F, 900000n, null),
    en(C, 200000n, hx(0xc1)), en(D, 100000n, hx(0xd1)), en(E, 100000n, hx(0xe1))] },
];
const WIN = { rounds: ROUNDS, games: [GAME], fromMs: T0, toMs: T0 + 7 * 86400000, top: 3, amountMsat: 3000000n };
// THE SAME ROUNDS WITH THEIR CONTRACTS, as the seats sign them (kanban #1153): what the payout counts
const SIGNED = ROUNDS.map((r, i) => contractRound({ gameId: r.gameId, startMs: r.startMs, n: 100 + i, entries: r.entries }));

test('the winners: rows without an identity skipped, the next moving up; a tie at the cut shares its place', () => {
  const w = leaderboardWinners(WIN);
  assert.equal(w.ok, true, w.why);
  assert.deepEqual(w.skipped, [B, F], 'B joined under its own key, F named none: no identity, skipped');
  // by P&L: A 300000, C 200000, then D and E 100000 each - tied for place 3
  assert.deepEqual(w.winners.map((x) => [x.player.slice(0, 4), x.msat, x.places]),
    [[A.slice(0, 4), 1000000n, '1'], [C.slice(0, 4), 1000000n, '2'], [D.slice(0, 4), 500000n, '3-3 shared by 2'], [E.slice(0, 4), 500000n, '3-3 shared by 2']]);
  assert.equal(w.totalMsat, 3000000n);
  assert.equal(w.winners[0].payoutPk, toHex(refundKeyOf(fromHex(A))), 'paid to the identity\'s refund key');
  // a split by place: 50 / 30 / 20 - the tie at place 3 shares its 20 %
  const s = leaderboardWinners({ ...WIN, splitBps: [5000, 3000, 2000] });
  assert.deepEqual(s.winners.map((x) => x.msat), [1500000n, 900000n, 300000n, 300000n]);
});

test('the 10 % cap: at most 10 % of the paying federation\'s reserves', () => {
  assert.equal(leaderboardCap({ amountSats: 3000n, reservesSats: 30000n }).ok, true);
  assert.match(leaderboardCap({ amountSats: 3001n, reservesSats: 30000n }).why, /more than 10 % of the 30000 sat reserves/);
});

// ---- 3. THE PAYOUT: seven guardian seats, one fake federation ----
const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const G = evenGroupSecret(0x7654321n, curve);
const DEAL = trustedDealerSplit({ secret: G.secret, max: 7, min: 5, coefficients: [3n, 5n, 7n, 11n], curve });
const KEY = DEAL.groupPublicKey;
const NODE_KEYS = Array.from({ length: 7 }, (_, i) => toHex(schnorr.getPublicKey(Uint8Array.from({ length: 32 }, (_, j) => (j === 31 ? i + 1 : 8))))).sort();
const SECRET_OF = new Map(Array.from({ length: 7 }, (_, i) => { const sk = Uint8Array.from({ length: 32 }, (_, j) => (j === 31 ? i + 1 : 8)); return [toHex(schnorr.getPublicKey(sk)), sk]; }));
const FEES = { ppm: 100n, baseMsat: 1000n };
const LB = 'cc'.repeat(32);

function world({ reserves = [20000000n, 20000000n], create = () => createReservePayouts } = {}) {
  const fed = { contracts: new Map(), submits: [] };
  const reserveRows = reserves.map((m, i) => ({ outpoint: `${String(i + 1).padStart(2, '0').repeat(32)}:0`, amountMsat: String(m), verifiedMs: i + 1 }));
  for (const r of reserveRows) fed.contracts.set(r.outpoint, { key: toHex(KEY), msat: BigInt(r.amountMsat), spent: false });
  const msgOf = (o) => sha256(new TextEncoder().encode(JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v))));
  const port = {
    fees: async () => FEES,
    status: async (at) => { const c = fed.contracts.get(`${toHex(at.txid)}:${at.outIdx}`); return { blockCount: 0, stored: c && !c.spent ? { contractId: 'c', blocksLeft: 0 } : null }; },
    settle: async ({ claimPk, refunds, payouts, nonce, signature = null }) => {
      if (!(nonce instanceof Uint8Array) || nonce.length !== 8) throw new Error('--nonce is 8 bytes');   // as the stake-lock tool
      const message = msgOf({ k: claimPk, r: refunds.map((x) => [toHex(x.outpoint.txid), String(x.outpoint.outIdx), x.amountMsat]), p: payouts, n: nonce });
      if (!signature) return { message: toHex(message) };
      if (!schnorr.verify(signature, message, claimPk.subarray(1))) return { accepted: false, error: 'the signature does not verify' };
      for (const x of refunds) { const c = fed.contracts.get(`${toHex(x.outpoint.txid)}:${x.outpoint.outIdx}`); if (!c || c.spent || c.key !== toHex(claimPk)) return { accepted: false, error: 'an input is not spendable' }; }
      for (const x of refunds) fed.contracts.get(`${toHex(x.outpoint.txid)}:${x.outpoint.outIdx}`).spent = true;
      const txid = toHex(message);
      payouts.forEach((p, i) => fed.contracts.set(`${txid}:${i}`, { key: toHex(p.payoutPk), msat: p.msat, spent: false }));
      fed.submits.push({ txid, payouts: payouts.map((p) => [toHex(p.payoutPk), p.msat]) });
      return { txid, accepted: true };
    },
  };
  const state = { kept: [] };
  const due = [{ id: LB, federation: FED, amountSats: 3000n, paymentHeight: 600, decidableAt: 520 }];
  const seats = [];
  const chain = { tip: null };
  for (let i = 0; i < 7; i++) {
    const s = { inbox: [], down: false };
    // THE WINNERS (kanban #1153): each seat's winners book over the season's rounds as five seats of each round's draw signed them
    const db = openStore(':memory:');
    s.rounds = new Round(db);   // the seat's own donation rows, as GET /donations reads them
    s.book = createWinnersBook({ db, paramsOf: async () => ({ ok: true, ...WIN, rounds: undefined }), collect: async () => answersOf(SIGNED),
      seatsOf: drawOf(new Map(), [1, 2, 3, 4, 5, 6, 7, 8, 9]), verify, now: () => WIN.toMs + FREEZE_GRACE_MS });
    s.db = db;
    s.api = create(i)({ db, me: NODE_KEYS[i], heightNow: () => chain.tip, curve, random: rand, network: 'testnet4', passed: () => [], sign: (d) => schnorr.sign(d, SECRET_OF.get(NODE_KEYS[i])),
      leaderboards: () => due, winners: s.book,
      reserveRows: () => [...reserveRows, ...state.kept.filter((k) => k.seat === i && k.row.recipientPk === toHex(KEY)).map((k) => ({ outpoint: k.row.outpoint, amountMsat: k.row.amountMsat, verifiedMs: 99 }))],
      portOf: async () => port, payRequest: async () => ({ ok: false }), invoiceFor: async () => ({ ok: false }),
      keepRow: (row) => { s.rounds.putDonationOutputsOnce([row]); const o = `${toHex(row.outpoint.txid)}:${row.outpoint.outIdx}`; if (!state.kept.some((k) => k.seat === i && k.row.outpoint === o))
        state.kept.push({ seat: i, row: { outpoint: o, amountMsat: String(row.amountMsat), recipientPk: toHex(row.recipientPk), federationId: toHex(row.federationId), senderOnContract: !!row.senderOnContract, item: row.item } }); },
      broadcast: (rec) => { for (const o of seats) if (o !== s) o.inbox.push(rec); },
      guardians: () => new Map([[FED, { members: NODE_KEYS, key: KEY, needed: 5, signer: { id: i + 1, share: DEAL.shares[i].share },
        peers: seats.filter((o) => o !== s).map((o) => ({ commit: async (b) => (o.down ? { ok: false, why: 'down' } : o.api.commit(b)), share: async (b) => (o.down ? { ok: false, why: 'down' } : o.api.share(b)), winners: async (id) => o.book.recordOf(id) })) }]]) });
    // ONE CHAIN (kanban #1159): every seat reads the height the last pass ran at, as a seat reads its tip
    { const pass = s.api.round; s.api.round = (o = {}) => { chain.tip = o.height; return pass(o); }; }
    seats.push(s);
  }
  const deliver = async () => { for (const s of seats) { while (s.inbox.length) await s.api.learn(s.inbox.shift()); } };
  return { fed, seats, state, deliver, due, port, reserveRows, chain };
}

test('the payout: from the payment height, once, the four winners paid in the federation from the reserves; every seat records it; the winner collects it as a zap', async () => {
  const w = world();
  const coord = w.seats.findIndex((s, i) => NODE_KEYS.indexOf(NODE_KEYS[i]) === 0);
  assert.deepEqual(await w.seats[coord].api.round({ height: 599 }), [], 'not before the payment height');
  const out = await w.seats[coord].api.round({ height: 600 });
  const r = out.find((x) => x.id === LB);
  assert.deepEqual([r.ok, r.state], [true, PAYOUT.PAID], r.why);
  assert.equal(w.fed.submits.length, 1);
  const paid = w.fed.submits[0].payouts;
  assert.deepEqual(paid.slice(0, 4), [[toHex(refundKeyOf(fromHex(A))), 1000000n], [toHex(refundKeyOf(fromHex(C))), 1000000n], [toHex(refundKeyOf(fromHex(D))), 500000n], [toHex(refundKeyOf(fromHex(E))), 500000n]]);
  assert.equal(paid[4][0], toHex(KEY), 'the change back to the reserve key');
  await w.deliver();
  for (const s of w.seats) assert.equal(s.api.stateOf(LB).state, PAYOUT.PAID);
  // again, later, on every seat: nothing more is paid
  for (const s of w.seats) await s.api.round({ height: 900 });
  assert.equal(w.fed.submits.length, 1, 'paid once');

  // THE WINNER COLLECTS: its page asks the seats what was paid to its identity's refund key and spends it into its wallet
  const mine = toHex(refundKeyOf(fromHex(A)));
  const rows = w.state.kept.filter((k) => k.row.recipientPk === mine && k.row.item === 'leaderboard payout');
  assert.equal(new Set(rows.map((k) => k.seat)).size, 7, 'every seat keeps the winner\'s output under its key');
  const fetcher = async (u) => { const key = /key=([0-9a-f]+)/.exec(u)[1];
    return new Response(JSON.stringify({ donations: rows.filter((k) => k.row.recipientPk === key).map((k) => ({ outpoint: k.row.outpoint, federationId: k.row.federationId, amountMsat: k.row.amountMsat, senderOnContract: false })) })); };
  const wallet = { got: 0n, refund: async (txid, outIdx, fields, secretHex) => {
    const f = JSON.parse(fields), c = w.fed.contracts.get(`${txid}:${outIdx}`);
    if (!c || c.spent) return JSON.stringify({ accepted: false, stored_before: null });
    if (c.key !== f.claimPk || BigInt(f.amountMsat) !== c.msat || toHex(refundKeyOf(schnorr.getPublicKey(fromHex(secretHex)))) !== c.key) return JSON.stringify({ accepted: false, stored_before: {}, error: 'not this key' });
    c.spent = true; wallet.got += c.msat; return JSON.stringify({ accepted: true, txid: 'f1'.repeat(32) }); } };
  const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const storage = mem(); storage.setItem('arena.player.seed', toHex(SEED));
  const curveC = { pointX: (s) => schnorr.getPublicKey(s) };
  const got = await collectZaps({ storage, keep: mem(), curve: curveC, clients: new Map([[FED, wallet]]), seats: ['https://s1.example', 'https://s2.example'], fetcher });
  assert.deepEqual([got.collected.length, got.totalMsat, wallet.got], [1, '1000000', 1000000n], 'the winner\'s 1,000 sat in its wallet');
});

test('over the 10 % cap the payout is SHORT for good: nothing is signed or paid', async () => {
  const w = world({ reserves: [10000000n, 10000000n] });     // 20,000 sat of reserves: 3,000 sat is over 10 %
  const out = await w.seats[0].api.round({ height: 600 });
  const r = out.find((x) => x.id === LB) || {};
  assert.equal(r.state, PAYOUT.SHORT);
  assert.match(r.why, /more than 10 % of the 20000 sat reserves/);
  assert.equal(w.fed.submits.length, 0);
});

// kanban #6328 (audit #6135): the rule of #4334 for a leaderboard payout too. Attempt 0 is signed and handed to nobody; whatever its holder does later, at most
// one transaction of the payout lands. `share`: how many of the co-signers gave a share of attempt 0
async function attemptZeroKept({ over, share = 5, then = null, until = 640 }) {
  const w = world({ reserves: [20000000n, 20000000n, 20000000n] }), from = NODE_KEYS[0], signAs = (d) => toHex(schnorr.sign(d, SECRET_OF.get(from)));
  const ask = (a) => { const x = { ...a, from }; return { ...x, sig: signAs(askDigestOf(x)) }; };
  w.chain.tip = 600;
  const u = await w.seats[0].book.union(LB, []);
  const winners = u.winners.map((x) => ({ player: x.player, payoutPk: x.payoutPk, msat: String(x.msat) })), refunds = [{ outpoint: w.reserveRows[over].outpoint, amountMsat: w.reserveRows[over].amountMsat }];
  const plan = { kind: 'leaderboard', proposal: LB, federation: FED, reserveKey: toHex(KEY), amountSats: '3000', winners, rounds: u.pairs, winnersId: u.winnersId, refunds,
    changeMsat: String(leaderboardAmounts({ inputs: refunds, winners, fees: FEES }).changeMsat), nonce: toHex(nonceOf(LB, 0)) };
  const planId = planIdOf(plan), signers = w.seats.slice(0, 5), commitments = [], shares = [];
  w.seats[5].down = w.seats[6].down = true;
  for (const s of signers) { const r = await s.api.commit({ plan, kind: 'tx', ...ask({ ask: 'commit', kind: 'tx', planId, txid: null }) }); assert.equal(r.ok, true, r.why); commitments.push(r.commitment); }
  const shareOf = (s) => s.api.share({ planId, kind: 'tx', commitments, ...ask({ ask: 'share', kind: 'tx', planId, list: commitmentListOf(commitments) }) });
  for (const s of signers.slice(0, share)) { const r = await shareOf(s); assert.equal(r.ok, true, r.why); shares.push(r.share); }
  const tx = { claimPk: KEY, claims: [], refunds: refunds.map((x) => ({ outpoint: { txid: fromHex(x.outpoint.split(':')[0]), outIdx: 0n }, amountMsat: BigInt(x.amountMsat) })), payouts: w.seats[0].api.payoutsOfRecord({ plan }), nonce: fromHex(plan.nonce) };
  const signature = share === 5 ? aggregate340({ commitments, message: fromHex((await w.port.settle(tx)).message), groupPublicKey: KEY, shares, curve }).signature : null;
  const rec = { ...w.seats[0].api.stateOf(LB), from };
  for (const s of signers.slice(1)) await s.api.learn({ ...rec, sig: signAs(recordDigestOf(rec)) });
  w.seats[0].down = true;
  // the others go on: attempt 0 expires, the guardian on turn plans the next one
  let expired = null;
  if (then) then({ w, tx, signature });
  for (let h = 601; h <= until && (then || !w.fed.submits.length); h++) {
    w.at = h;
    if (h === 600 + PLAN_EXPIRY_BLOCKS) w.seats[5].down = w.seats[6].down = false;
    for (const s of w.seats.slice(1).filter((x) => !x.down)) {
      await s.api.round({ height: h });
      if (!expired && w.seats[1].api.stateOf(LB).state === PAYOUT.EXPIRED) expired = await shareOf(w.seats[1]);
      for (const o of w.seats) while (o.inbox.length) { const r = o.inbox.shift(); if (!o.down) await o.api.learn(r); }
    }
  }
  return { w, tx, signature, expired };
}
const paidTo = (w, who) => w.fed.submits.flatMap((x) => x.payouts).filter(([k]) => k === toHex(refundKeyOf(fromHex(who)))).reduce((t, [, m]) => t + m, 0n);

test('#6328 a signed attempt handed to nobody: the later attempt spends its inputs, so the winners are paid once', async () => {
  const { w, tx, signature } = await attemptZeroKept({ over: 2 });
  assert.equal(w.fed.submits.length, 1, 'the later attempt was paid');
  const late = await w.port.settle({ ...tx, signature });
  assert.equal(late.accepted, false, 'the two transactions spend the same reserve output');
  assert.deepEqual([w.fed.submits.length, paidTo(w, A)], [1, 1000000n]);
  assert.equal(w.seats[1].api.stateOf(LB).plan.attempt, '1');
});

test('#6328 an attempt nobody gave a share of binds nothing: the later one pays from the oldest reserve output', async () => {
  const { w } = await attemptZeroKept({ over: 2, share: 0 });
  assert.deepEqual([w.fed.submits.length, paidTo(w, A)], [1, 1000000n]);
  assert.deepEqual(w.seats[1].api.stateOf(LB).plan.refunds.map((x) => x.outpoint), [w.reserveRows[0].outpoint]);
});

// kanban #7605: the kept attempt 0 lands after all, late: here in the moment the transaction of `against` (attempt 1, or the next payout) is handed in, so that
// the federation refuses that one
const NEXT = 'dd'.repeat(32);
const lateTx = (against, attempt) => ({ w, tx, signature }) => {
  const { settle } = w.port, nonce = toHex(nonceOf(against, attempt));
  w.port.settle = async (a) => { if (a.signature && toHex(a.nonce) === nonce && !w.late) { w.late = true; assert.equal((await settle({ ...tx, signature })).accepted, true, 'attempt 0 lands'); } return settle(a); };
};
const said = (w, id) => w.seats.slice(1).map((s) => { const r = s.api.stateOf(id); return r ? `${r.state}/${(r.plan && r.plan.attempt) || 0}` : '-'; }).join(' ');
const pageRows = (w, who) => w.seats.slice(1).map((_, i) => w.state.kept.filter((k) => k.seat === i + 1 && k.row.recipientPk === toHex(refundKeyOf(fromHex(who)))
  && w.fed.contracts.has(k.row.outpoint)).length).join(' ');

test('#7605 the kept attempt lands as the next one is handed in: every seat says paid, with that transaction, and the winner\'s page lists the prize', async () => {
  const { w } = await attemptZeroKept({ over: 2, then: lateTx(LB, 1), until: 680 });
  assert.equal(w.late, true);
  assert.deepEqual([said(w, LB), pageRows(w, A)], [Array(6).fill('PAID/0').join(' '), '1 1 1 1 1 1']);
  for (const s of w.seats.slice(1)) assert.equal(s.api.stateOf(LB).txid, w.fed.submits[0].txid);
  assert.deepEqual([w.fed.submits.length, paidTo(w, A)], [1, 1000000n], 'paid once');
});

test('#7605 the first winner, who kept the attempt, collects at once: the others are told all the same', async () => {
  const { w } = await attemptZeroKept({ over: 2, until: 680, then: ({ w, tx, signature }) => { lateTx(LB, 1)({ w, tx, signature });
    const { settle } = w.port; w.port.settle = async (a) => { const r = await settle(a); if (w.late) w.fed.contracts.get(`${w.fed.submits[0].txid}:0`).spent = true; return r; }; } });
  assert.deepEqual([said(w, LB), pageRows(w, C)], [Array(6).fill('PAID/0').join(' '), '1 1 1 1 1 1']);
});

test('#7605 the kept attempt lands while it reads expired and nothing else is planned: every seat says paid', async () => {
  const { w } = await attemptZeroKept({ over: 2, until: 680, then: ({ w, tx, signature }) => { const { round } = w.seats[1].api;
    w.seats[1].api.round = async (o) => { const r = await round(o); if (!w.late && w.seats.slice(1, 5).every((s) => s.api.stateOf(LB).state === PAYOUT.EXPIRED)) { w.late = true; assert.equal((await w.port.settle({ ...tx, signature })).accepted, true); } return r; }; } });
  assert.equal(w.late, true);
  assert.deepEqual([said(w, LB), pageRows(w, A), paidTo(w, A)], [Array(6).fill('PAID/0').join(' '), '1 1 1 1 1 1', 1000000n]);
});

// the next payout of the federation, due once attempt 0 expired; it is asked before the first one and takes attempt 0's reserve output, the oldest by then
const nextPayout = (more = () => {}) => (x) => { more(x); const { w } = x, { round } = w.seats[1].api;
  w.seats[1].api.round = async (o) => { if (w.due.length === 1 && w.at === 600 + PLAN_EXPIRY_BLOCKS + 1) { w.due.unshift({ ...w.due[0], id: NEXT }); w.reserveRows[2].verifiedMs = 0; } return round(o); }; };

test('#7605 another payout took the kept attempt\'s input: that attempt can never land, and its winners are paid by the next one', async () => {
  const { w, tx, signature } = await attemptZeroKept({ over: 2, until: 700, then: nextPayout() });
  assert.deepEqual([said(w, NEXT), said(w, LB)], [Array(6).fill('PAID/0').join(' '), Array(6).fill('PAID/1').join(' ')]);
  assert.equal((await w.port.settle({ ...tx, signature })).accepted, false);
  assert.deepEqual([w.fed.submits.length, paidTo(w, A), pageRows(w, A)], [2, 2000000n, '2 2 2 2 2 2'], 'each payout once');
});

test('#7605 the kept attempt lands on an input the next payout had signed for: the first is paid, and the next does not wait for ever', async () => {
  const { w } = await attemptZeroKept({ over: 2, until: 700, then: nextPayout(lateTx(NEXT, 0)) });
  assert.equal(w.late, true);
  assert.deepEqual([said(w, LB), said(w, NEXT)], [Array(6).fill('PAID/0').join(' '), Array(6).fill('PAID/1').join(' ')]);
  assert.deepEqual([w.fed.submits.length, paidTo(w, A), pageRows(w, A)], [2, 2000000n, '2 2 2 2 2 2'], 'each payout once');
});

// ---- 4. A HELD PLAN ASKED AGAIN (kanban #6588, #7008): what is signed is the kept plan's own list, whatever list the ask carries ----
const asSeat0 = (a) => { const x = { ...a, from: NODE_KEYS[0] }; return { ...x, sig: toHex(schnorr.sign(askDigestOf(x), SECRET_OF.get(x.from))) }; };
// ACCEPTED IS NOT LANDED (kanban #7605, #7756): the real tool answers accepted once one guardian queued the transaction, also when another over the same input is
// ordered first
const queued = (against, attempt) => ({ w, tx, signature }) => {
  const { settle } = w.port, nonce = toHex(nonceOf(against, attempt));
  w.port.settle = async (a) => { if (a.signature && toHex(a.nonce) === nonce && !w.late) { w.late = true; assert.equal((await settle({ ...tx, signature })).accepted, true); return { ...(await settle(a)), accepted: true, error: null }; } return settle(a); };
};
test('#7605 the next payout is only queued and the kept attempt is ordered first: both reach their winners, once, and the landed attempt is dead at no seat', async () => {
  const { w } = await attemptZeroKept({ over: 2, until: 760, then: nextPayout(queued(NEXT, 0)) });
  assert.equal(w.late, true);
  const dead = w.seats.flatMap((s) => s.db.prepare('SELECT dead_by FROM reserve_payout_signed WHERE proposal = ? AND attempt = 0').all(LB)).filter((x) => x.dead_by);
  assert.equal(dead.length, 0, 'a seat that calls the landed attempt dead would sign a second payment of it');
  assert.deepEqual([said(w, LB), said(w, NEXT)], [Array(6).fill('PAID/0').join(' '), Array(6).fill('PAID/1').join(' ')]);
  assert.deepEqual([w.fed.submits.length, paidTo(w, A), pageRows(w, A)], [2, 2000000n, '2 2 2 2 2 2'], 'each payout once');
});

// WHAT A TREE FROM BEFORE #7605 AND #7756 LEFT BEHIND: signed attempts without their plan, and a payout booked paid that was only queued
test('#7605 an attempt signed before its plan was kept lands under the next one: its plan is made again, every seat says paid and lists the prize', async () => {
  const { w } = await attemptZeroKept({ over: 2, until: 700, then: (x) => { lateTx(LB, 1)(x); const { settle } = x.w.port;
    x.w.port.settle = async (a) => { if (a.signature && !x.w.late) for (const s of x.w.seats) x.w.nulled = (x.w.nulled || 0) + s.db.prepare('UPDATE reserve_payout_signed SET plan = NULL WHERE proposal = ? AND attempt = 0').run(LB).changes; return settle(a); }; } });
  assert.deepEqual([w.late, w.nulled], [true, 5]);
  assert.equal(listed(w, A), '1 1 1 1 1 1');
  assert.deepEqual([said(w, LB), pageRows(w, A), w.fed.submits.length, paidTo(w, A)], [Array(6).fill('PAID/0').join(' '), '1 1 1 1 1 1', 1, 1000000n]);
});

// THE WINNER'S LIST as GET /donations serves it, whether or not an output is behind a row
const listed = (w, who) => w.seats.slice(1).map((s) => s.rounds.donationsFor(toHex(refundKeyOf(fromHex(who)))).length).join(' ');
// `old`: the seats that run the tree from before and book the queued payout paid; the others never say paid
for (const [name, old] of [['every seat', [0, 1, 2, 3, 4, 5, 6]], ['some seats', [1, 2]]]) test(`#7756 a payout booked paid that was only queued, its input taken by the kept attempt, at ${name}: open again, both reach their winners once and the list has each once`, async () => {
  let said0 = null;
  const { w } = await attemptZeroKept({ over: 2, until: 790, then: nextPayout(({ w, tx, signature }) => {
    const { settle } = w.port, nonce = toHex(nonceOf(NEXT, 0));
    w.port.settle = async (a) => {
      if (!a.signature || toHex(a.nonce) !== nonce || w.late) return settle(a);
      w.late = true; const txid = toHex(fromHex((await settle({ ...a, signature: null })).message));
      assert.equal((await settle({ ...tx, signature })).accepted, true);
      w.booked = 0; w.phantom = `${txid}:${a.payouts.length - 1}`;
      w.seats.forEach((s, seat) => {
        if (!old.includes(seat)) return;
        const n = s.db.prepare("UPDATE reserve_payouts SET state = 'PAID', txid = ? WHERE proposal = ?").run(txid, NEXT).changes; w.booked += n;
        if (!n) return;
        const r = s.db.prepare('SELECT plan_id, plan FROM reserve_payouts WHERE proposal = ?').get(NEXT);
        said0 = { proposal: NEXT, planId: r.plan_id, federation: FED, state: 'PAID', plan: JSON.parse(r.plan), txid, preimage: null, refundTxid: null, why: null, claimTxid: null, claimMsat: null };
        // what that tree booked with it: a row a winner, then the change
        s.rounds.putDonationOutputs(a.payouts.map((p, i) => ({ outpoint: { txid: fromHex(txid), outIdx: BigInt(i) }, entryId: fromHex(NEXT), roundId: new Uint8Array(32), federationId: fromHex(FED),
          recipientPk: p.payoutPk, amountMsat: p.msat, contractId: i < a.payouts.length - 1 ? `leaderboard:${NEXT}:${i}` : `payout-change:${NEXT}`, senderOnContract: false })));
        w.state.kept.push({ seat, row: { outpoint: w.phantom, amountMsat: String(a.payouts.at(-1).msat), recipientPk: toHex(KEY), federationId: FED, senderOnContract: false, item: 'payout change' } });
      });
      return { txid, accepted: true, error: null };
    };
  }) });
  assert.ok(w.booked >= Math.min(old.length, 5), `booked paid at ${w.booked} seats`);
  assert.equal(said(w, LB), Array(6).fill('PAID/0').join(' '));
  assert.match(said(w, NEXT), /^(PAID\/[1-9]\d* ?){6}$/);
  assert.deepEqual([w.fed.submits.length, paidTo(w, A), pageRows(w, A)], [2, 2000000n, '2 2 2 2 2 2'], 'each payout once');
  assert.equal(listed(w, A), '2 2 2 2 2 2', 'no row beside it for an output that never was');
  // A SEAT THAT STILL HOLDS THE FALSE PAID SAYS IT AGAIN, to a seat as it stands right after the reopening (EXPIRED, the same plan: the one state that record
  // could move): refused, and no row comes back
  const from = NODE_KEYS[0], again = { ...said0, from }, record = { ...again, sig: toHex(schnorr.sign(recordDigestOf(again), SECRET_OF.get(from))) };
  w.seats[1].db.prepare("UPDATE reserve_payouts SET state = 'EXPIRED', plan = ?, plan_id = ?, attempt = 0, txid = NULL WHERE proposal = ?").run(JSON.stringify(said0.plan), said0.planId, NEXT);
  assert.match((await w.seats[1].api.learn(record)).why, /shows no output of that payout's transaction/);
  assert.deepEqual([w.seats[1].api.stateOf(NEXT).state, listed(w, A)], ['EXPIRED', '2 2 2 2 2 2']);
  for (const s of w.seats.slice(1)) assert.ok(!s.api.stateOf(NEXT).plan.refunds.some((x) => x.outpoint === w.phantom), 'the change that was never made is spent by nobody');
});

// seat 0 hands its payout in, one guardian queues it, and no session orders it yet
async function queuedOnly() {
  const w = world(), { settle } = w.port;
  w.port.settle = async (a) => { if (!a.signature) return settle(a); w.queued = a; return { txid: toHex(fromHex((await settle({ ...a, signature: null })).message)), accepted: true, error: null }; };
  w.land = async () => assert.equal((await settle(w.queued)).accepted, true);
  const [out] = await w.seats[0].api.round({ height: 600 });
  assert.ok(w.queued, 'it was handed in');
  return { w, out };
}
test('#7605 a payout the federation has queued and not ordered is not paid: no seat says so, no row is made; it is paid on the first pass after it landed', async () => {
  const { w, out } = await queuedOnly();
  await w.deliver();
  assert.deepEqual([out.ok, w.seats[0].api.stateOf(LB).state, w.state.kept.length], [false, PAYOUT.SUBMITTING, 0], out.why);
  for (const s of w.seats.slice(1)) assert.equal(s.api.stateOf(LB).state, PAYOUT.PLANNED);
  await w.land();
  await w.seats[0].api.round({ height: 600 }); await w.deliver();
  for (const s of w.seats) assert.equal(s.api.stateOf(LB).state, PAYOUT.PAID);
  assert.deepEqual([w.fed.submits.length, paidTo(w, A)], [1, 1000000n]);
});

test('#7756 one guardian says PAID while another transaction took the inputs: no seat books it; the same word is looked at again, and booked once it is true', async () => {
  const { w } = await queuedOnly(), from = NODE_KEYS[0];
  await w.deliver();
  const input = w.fed.contracts.get(w.seats[0].api.stateOf(LB).plan.refunds[0].outpoint);
  input.spent = true;                                                    // by whatever transaction
  const rec = { ...w.seats[0].api.stateOf(LB), state: PAYOUT.PAID, from };
  const word = { ...rec, sig: toHex(schnorr.sign(recordDigestOf(rec), SECRET_OF.get(from))) };
  for (const s of w.seats.slice(1)) { const r = await s.api.learn(word); assert.deepEqual([r.ok, r.status, s.api.stateOf(LB).state], [false, 503, PAYOUT.PLANNED], r.why); }
  assert.equal(w.state.kept.length, 0, 'no winner is shown a prize that is not there');
  input.spent = false; await w.land();
  for (const s of w.seats.slice(1)) { await s.api.round({ height: 601 }); assert.equal(s.api.stateOf(LB).state, PAYOUT.PAID); }
  assert.equal(w.fed.submits.length, 1);
});

// A SEAT THAT HEARS OF A FEDERATION IT HAS NO SHARE OF: seat 0 of FED, and FED2 whose one guardian LIAR says what it likes
const FED2 = 'b2'.repeat(32), LIAR = toHex(pk(66)), OP = (n) => `${n.toString(16).padStart(64, '0')}:0`;
function hearing() {
  const own = { down: false };   // the federation of this seat's own payout does not answer
  const log = [], votes = { list: [] };
  const port2 = { status: async (at) => { log.push(`${toHex(at.txid)}:${at.outIdx}`); return { stored: null }; }, fees: async () => FEES,
    settle: async (a) => ({ message: toHex(sha256(new TextEncoder().encode(a.refunds.map((x) => toHex(x.outpoint.txid)).join()))) }) };
  const w = world({ create: (i) => (o) => createReservePayouts(i ? o : { ...o, passed: () => { log.push('vote'); return votes.list; },
    guardians: () => new Map([...o.guardians(), [FED2, { members: [LIAR], key: null }]]), portOf: async (f) => (f === FED2 ? port2 : own.down ? { ...(await o.portOf(f)), fees: async () => { throw new Error('federation down'); } } : o.portOf(f)) }) });
  const word = (n, { first = n * 1000, inputs = 1, attempt = 0, state = PAYOUT.SENT } = {}) => {
    const proposal = n.toString(16).padStart(64, 'e'), refunds = Array.from({ length: inputs }, (_, i) => ({ outpoint: OP(first + i), amountMsat: '1000' }));
    const plan = { kind: 'pay', proposal, federation: FED2, reserveKey: toHex(KEY), amountSats: '1', lnurl: 'a@b.c', invoice: 'x', invoiceMsat: '1000', paymentHash: hx(1), gatewayUrl: 'https://g.example/', gatewayPk: '03' + hx(2),
      expiration: '9', contractMsat: '1000', changeMsat: '0', refunds, nonce: toHex(nonceOf(proposal, attempt)), ...(attempt ? { attempt: String(attempt) } : {}) };
    const rec = { proposal, planId: planIdOf(plan), federation: FED2, state, plan, txid: toHex(sha256(new TextEncoder().encode(refunds.map((x) => x.outpoint.split(':')[0]).join()))), from: LIAR };
    return { ...rec, sig: toHex(schnorr.sign(recordDigestOf(rec), sk(66))) };
  };
  return { own, w, api: w.seats[0].api, log, votes, word };
}
test('#7605 one guardian\'s four records of many made-up inputs: the seat\'s own vote and payout go first, and the pass reads little for them', async () => {
  const { w, api, log, word } = hearing();
  const big = await api.learn(word(9, { inputs: 2000 }));
  assert.deepEqual([big.ok, big.status, log.filter((x) => x !== 'vote').length], [false, 413, 0], 'larger than any transaction: refused unread');
  for (let n = 1; n <= 4; n++) assert.equal((await api.learn(word(n, { inputs: 400 }))).status, 503);
  log.length = 0;
  const submit = w.fed.submits.push.bind(w.fed.submits); w.fed.submits.push = (x) => { log.push('paid'); return submit(x); };
  await api.round({ height: 600 });
  const first = log.findIndex((x) => x.includes(':')), reads = log.filter((x) => x.includes(':')).length;
  console.log('reads for heard records in one pass:', reads);
  assert.equal(w.fed.submits.length, 1);
  assert.ok(first > log.indexOf('paid') && first > log.indexOf('vote') && log.includes('paid') && log.includes('vote'), 'the honest payout and vote before the first look');
  assert.ok(reads >= 4 && reads <= 128, `${reads} reads`);
});
test('#7605 a full guardian\'s slots: an old record posted again pushes no newer one out, a newer one takes the oldest\'s place, and both attempts of a payout are looked at', async () => {
  const looked = async (order) => {
    const { api, log, votes, word } = hearing();
    votes.list = [1, 2, 3, 4, 5].map((n) => ({ id: word(n).proposal, decidableAt: 100 + n }));
    for (const [n, attempt = 0, state] of order) await api.learn(word(n, { attempt, first: n * 1000 + attempt, state }));
    votes.list = []; log.length = 0;
    await api.round({ height: 200 });
    return [...new Set(log.filter((x) => x.includes(':')).map((x) => parseInt(x.slice(48, 64), 16)).filter((x) => x < 9000))].sort();
  };
  assert.deepEqual(await looked([[2], [3], [4], [5], [1]]), [2000, 3000, 4000, 5000], 'the old one again');
  assert.deepEqual(await looked([[1], [2], [3], [4], [5]]), [2000, 3000, 4000, 5000], 'the newest comes in');
  assert.deepEqual(await looked([[1, 1], [1, 0]]), [1000, 1001], 'the earlier attempt again');
});

const askTx = (s, plan) => s.api.commit({ plan, kind: 'tx', ...asSeat0({ ask: 'commit', kind: 'tx', planId: planIdOf(plan), txid: null }) });
// seat 0 opens the genuine plan at its co-signers on its turn and gets no shares: they hold it PLANNED
async function heldPlan() {
  const w = world();
  const real = w.seats.slice(1).map((s) => ({ commit: s.api.commit, share: s.api.share }));
  let plan = null;
  w.seats.slice(1).forEach((s, i) => { s.api.commit = async (b) => { plan = b.plan; return real[i].commit(b); }; s.api.share = async () => ({ ok: false, why: 'no share' }); });
  await w.seats[0].api.round({ height: 600 });
  w.seats.slice(1).forEach((s, i) => Object.assign(s.api, real[i]));
  const holders = w.seats.slice(1).filter((s) => (s.api.stateOf(LB) || {}).state === PAYOUT.PLANNED);
  assert.ok(plan && holders.length >= 4, 'four co-signers hold the plan');
  assert.equal(w.fed.submits.length, 0);
  return { w, plan, holders };
}
const OTHER = toHex(schnorr.getPublicKey(new Uint8Array(32).fill(0x66)));

test('#6588 a held leaderboard plan asked again with other winners is signed by no co-signer; the genuine plan then pays its winners', async () => {
  const { w, plan, holders } = await heldPlan();
  const winners = plan.winners.map((x) => ({ ...x, payoutPk: OTHER }));
  const swapped = { ...plan, winners };
  assert.equal(planIdOf(swapped), planIdOf(plan), 'the id names the list by winnersId only: the check is the co-signer\'s');
  // asked of seat 0 and four holders, to a threshold signature if they give one
  const got = [];
  for (const s of [w.seats[0], ...holders.slice(0, 4)]) got.push({ s, r: await askTx(s, swapped) });
  if (got.every((x) => x.r.ok)) {
    const commitments = got.map((x) => x.r.commitment).sort((a, b) => a.id - b.id), shares = [];
    for (const { s } of [...got].sort((a, b) => a.r.commitment.id - b.r.commitment.id)) {
      const r = await s.api.share({ planId: planIdOf(plan), kind: 'tx', commitments, ...asSeat0({ ask: 'share', kind: 'tx', planId: planIdOf(plan), list: commitmentListOf(commitments) }) });
      if (r.ok) shares.push(r.share);
    }
    const ask = { claimPk: KEY, claims: [], nonce: fromHex(plan.nonce),
      refunds: plan.refunds.map((x) => { const [t, i] = x.outpoint.split(':'); return { outpoint: { txid: fromHex(t), outIdx: BigInt(i) }, amountMsat: BigInt(x.amountMsat) }; }),
      payouts: [...winners.map((x) => ({ payoutPk: fromHex(x.payoutPk), msat: BigInt(x.msat) })), { payoutPk: fromHex(plan.reserveKey), msat: BigInt(plan.changeMsat) }] };
    const { message } = await w.port.settle(ask);
    await w.port.settle({ ...ask, signature: aggregate340({ commitments, message: fromHex(message), groupPublicKey: KEY, shares, curve }).signature });
  }
  assert.deepEqual(w.fed.submits, [], 'nothing was paid');
  for (const { r } of got) { assert.equal(r.ok, false); assert.match(r.why, /not the one kept here under its id/); }
  // with the id of its own list it is another plan of the same payout
  const renamed = { ...swapped, winnersId: winnersIdOf(LB, winners, plan.rounds) };
  assert.notEqual(planIdOf(renamed), planIdOf(plan));
  for (const s of holders) assert.match((await askTx(s, renamed)).why, /no second plan/);
  // THE HONEST WAY ON: the same plan asked again is signed, and pays the four winners once
  assert.equal((await askTx(holders[0], plan)).ok, true);
  const r = (await w.seats[0].api.round({ height: 601 })).find((x) => x.id === LB);
  assert.deepEqual([r.ok, r.state], [true, PAYOUT.PAID], r.why);
  assert.equal(w.fed.submits.length, 1);
  assert.deepEqual(w.fed.submits[0].payouts.slice(0, 4), plan.winners.map((x) => [x.payoutPk, BigInt(x.msat)]));
  assert.ok(!w.fed.submits[0].payouts.some(([k]) => k === OTHER));
});

test('#6588 a first ask whose winners are not its winners id\'s opens no plan', async () => {
  const { plan } = await heldPlan();
  const s = world().seats[1];
  await s.api.round({ height: 600 });   // it reads the height; not its turn
  const r = await askTx(s, { ...plan, winners: plan.winners.map((x) => ({ ...x, payoutPk: OTHER })) });
  assert.equal(r.ok, false); assert.match(r.why, /winners id is not its winners/);
  assert.equal(s.api.stateOf(LB), null, 'nothing kept');
  assert.equal((await askTx(s, plan)).ok, true, 'the genuine plan opens');
});

test('#7756 the federation of this seat\'s own payout is down, and every pass ends there: a heard record of another federation is still looked at', async () => {
  const { own, api, log, word } = hearing();
  assert.equal((await api.learn(word(1))).status, 503);
  own.down = true; log.length = 0;
  for (let i = 0; i < 5; i++) await assert.rejects(api.round({ height: 600 }), /federation down/);
  assert.ok(log.some((x) => x.includes(':')), 'never looked at');
});
