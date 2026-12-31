// kanban #6296: a commit counts for the door that can sign for it. Fixture from audit-4553.test.js / audit-4598.test.js.
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A seat draws a nonce pair per asker (#4598), so its signed word may reach the asker from a door that cannot give the partials for it. The session
// that listed it fails, and what is left out then is that door, never the seat whose word it was: its own door is listed in the next session.
// ARENA_OTHER_NODE: the arena-node folder of another tree. The mixed cases build some seats from it; unset, from this one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as curve from '../src/curve.js';
import { LockSettlement } from '../src/settlement.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { namedKey } from '../src/named-claim.js';
import { decodeNamedList } from '../src/named-settlement.js';
import { zKey } from '../../arena-protocol/src/arena-lock.js';
import { lockSettlement } from '../../arena-protocol/src/lock-settlement.js';
import { signSettlementAsk, ASK_COMMIT, ASK_SHARE } from '../../arena-protocol/src/settlement-ack.js';
import { TAG } from '../../arena-protocol/src/constants.js';
import { DELIVERED, FAILED, computePayoutTable } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { toHex, fromHex, sha256, taggedHash } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const b32 = (n) => new Uint8Array(32).fill(n);
const pk = (n) => { const k = new Uint8Array(32); k[0] = n; k[31] = n; return k; };
const RID = b32(0x6e);
const STAKE = 100000n; const FEE = entryFeeMsat(STAKE);
const entry = (n, outcome, score) => ({ pubkey: pk(n), stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, outcome, score, entryId: b32(0x10 + n) });
const W1 = entry(1, DELIVERED, 5), L1 = entry(3, FAILED, 0), L2 = entry(4, FAILED, 0);
const Z = zKey();
const FEES = { ppm: 0n, baseMsat: 0n };
const locks = new Map([W1, L1, L2].map((e) => [toHex(e.pubkey), { outpoint: { txid: b32(0x40 + e.pubkey[0]), outIdx: BigInt(e.pubkey[0]) }, amountMsat: STAKE - FEE,
  refundPk: Uint8Array.from([0x02, ...e.pubkey]), fields: { paymentImage: { kind: 'hash' } } }]));
const HASH = 'ab'.repeat(32);
const INVOICE = 'lnbcrt-the-winners-invoice';
// the plan with the winner paid by a gateway send refunding to the signer set's key (Z in the body): lockSettlement's own shape of a sent payout
const BASE = lockSettlement({ roundId: RID, entries: [W1, L1, L2], minScore: 1, locks, fees: FEES });
const PLAN = { ...BASE, payouts: BASE.payouts.map((p) => (toHex(p.pubkey) === toHex(W1.pubkey)
  ? { ...p, payoutPk: Z, kind: 'sent', sent: { paymentHash: HASH, gatewayPk: '03' + 'cd'.repeat(32), expiration: 500n } } : p)) };
const F = computePayoutTable({ roundId: RID, entries: [W1, L1, L2], minScore: 1 });
const ROWS = F.activated.map((e, i) => ({ entryId: e.entryId, pubkey: e.pubkey, amountMsat: F.table[i].amountMsat, outcome: e.outcome, score: e.score }));

/** The federation as the stake-lock tool answers for Arena locks: the body with Z, the real transaction with S and KeyAgg(S), the send, the refund (c). */
function arenaPort(seatKeys, log) {
  const keyHex = (k) => toHex(k);
  const bodyOf = ({ claims, payouts, nonce }, set = [], agg = null) => sha256(new TextEncoder().encode(JSON.stringify({
    c: claims.map((c) => `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}:${toHex(c.preimage)}`), s: set,
    p: payouts.map((p) => `${agg && keyHex(p.payoutPk) === toHex(Z) ? toHex(agg) : keyHex(p.payoutPk)}:${p.msat}`), n: toHex(nonce) })));
  return {
    fees: async () => FEES,
    settle: async () => { throw new Error('a protocol-27 round is never settled by the stock settle'); },
    arenaSettle: async ({ claims, payouts, nonce, signers = null, signature = null }) => {
      const bodyId = toHex(bodyOf({ claims, payouts, nonce }));
      if (!signers) return { bodyId, zSlots: payouts.map((p, i) => (toHex(p.payoutPk) === toHex(Z) ? i : -1)).filter((i) => i >= 0) };
      const agg = namedKey(seatKeys, 5, signers);
      const txid = toHex(bodyOf({ claims, payouts, nonce }, signers, Uint8Array.from([0x02, ...agg])));
      if (!signature) return { bodyId, txid, message: txid, aggKey: toHex(agg) };
      const accepted = verify(signature, fromHex(txid), agg);
      log.push({ txid, signers, accepted });
      // AS THE TOOL ANSWERS (stake-lock arena-settle): an accepted submit's first claimed lock is spent within its wait (kanban #1171: locks_spent)
      return { bodyId, txid, message: txid, aggKey: toHex(agg), accepted, error: accepted ? null : 'bad signature', locksSpent: accepted };
    },
    send: async ({ invoice }) => ({ message: sha256(new TextEncoder().encode(invoice)) }),
    arenaSendRefund: async ({ send, refundPk, qualifierPk }) => {
      const t = toHex(sha256(new TextEncoder().encode(`refund:${toHex(send.txid)}:${send.outIdx}:${toHex(refundPk)}:${toHex(qualifierPk)}`)));
      return { txid: t, message: t };
    },
  };
}

const OtherSettlement = process.env.ARENA_OTHER_NODE
  ? (await import(new URL('src/settlement.js', `file://${process.env.ARENA_OTHER_NODE.replace(/\/*$/, '/')}`).href)).LockSettlement : LockSettlement;

/**
 * Seven seats of a 5-of-7 round, seat 0 asking. `relays`: { seat: [victims] } - that seat answers a commit ask with the word a victim drew for the
 * relaying seat's own signed ask, a new victim each time, and gives no partials. `down`: no answer. `slowMs`: { seat: ms } its commit door's delay.
 * `restart`: a seat that starts again between its commit and its share. `askAgain`: a seat whose first commit
 * and share asks are sent to it once more, right after it gave its partials. `other`: seats built from the other tree.
 */
function world({ relays = {}, down = [], slowMs = {}, restart = null, other = [], askAgain = null } = {}) {
  const log = [], seen = { relayed: [], commits: [], shares: [], restarted: 0 };
  const stores = Array.from({ length: 7 }, () => new Round(openStore(':memory:')));
  const seatKeys = stores.map((r) => r.pubkey);
  const contract = { stakeMsat: STAKE, protocolVersion: 40, networkId: NETWORK_ID_REGTEST, censusHeight: 900000, federationId: b32(0xfe), nodes: seatKeys, settlementSlots: 7, minScore: 1 };
  const port = arenaPort(seatKeys, log);
  const base = (i) => `http://seat${i}`;
  const seats = [];
  const askOf = (i, step, txid, payload) => signSettlementAsk({ step, roundId: RID, settlementTxid: fromHex(txid), payload }, seatKeys[i],
    (digest) => schnorr.sign(digest, stores[i].identity.secret));
  const queue = Object.fromEntries(Object.entries(relays).map(([i, v]) => [i, [...v]]));
  const fetcher = async (url, opts = {}) => {
    const u = new URL(url);
    const i = Number(u.hostname.replace('seat', ''));
    if (down.includes(i)) throw new Error('connection refused');
    const r8 = fromHex(u.searchParams.get('round'));
    const txid = u.searchParams.get('txid');
    const named = u.searchParams.get('named') === '1';
    const body = opts.body ? new Uint8Array(opts.body) : new Uint8Array();
    const ask = opts.headers && opts.headers['x-settlement-ask'] ? fromHex(opts.headers['x-settlement-ask']) : null;
    const answer = (got, bytes, headers = {}) => ({ ok: got.ok, status: got.ok ? 200 : got.status || 409, text: async () => got.why || '',
      arrayBuffer: async () => bytes, headers: { get: (h) => headers[h] || null } });
    if (u.pathname === '/settle-ack') { const got = await seats[i].ack(r8, { txid }); return answer(got, got.bytes); }
    if (relays[i] && u.pathname === '/settle-commit' && queue[i].length) {
      const victim = queue[i].shift();
      const got = await seats[victim].commit(r8, { txid, acks: body, door: true, ask: askOf(i, ASK_COMMIT, txid, body) });
      if (got.ok) seen.relayed.push([i, victim]);
      return answer(got, got.wire, got.word ? { 'x-settlement-commit': toHex(got.word) } : {});
    }
    if (relays[i] && u.pathname !== '/settle-signature') return answer({ ok: false, why: 'busy', status: 503 }, new Uint8Array());
    if (u.pathname === '/settle-commit') {
      if (slowMs[i]) await new Promise((r) => setTimeout(r, slowMs[i]));
      const got = await seats[i].commit(r8, { txid, acks: body, door: true, ask });
      seen.commits.push({ i, txid, body, ask, got });
      return answer(got, got.wire, got.word ? { 'x-settlement-commit': toHex(got.word) } : {});
    }
    if (u.pathname === '/settle-share') {
      if (restart === i && !seen.restarted) { seen.restarted += 1; seats[i] = build(i); }
      const got = await seats[i].share(r8, body, { door: true, ask, named });
      seen.shares.push({ i, body, ask, got });
      if (askAgain === i && !seen.again) {
        seen.again = {};
        const c = seen.commits.find((x) => x.i === i);
        seen.again.commit = await seats[i].commit(r8, { txid: c.txid, acks: c.body, door: true, ask: c.ask });
        seen.again.share = await seats[i].share(r8, body, { door: true, ask, named });
      }
      return answer(got, got.wire);
    }
    if (u.pathname === '/settle-signature') { const got = await seats[i].take(r8, body, { named }); return answer(got, new Uint8Array()); }
    throw new Error(`no door ${u.pathname}`);
  };
  function build(i) {
    const winnings = { round: { sendAttemptsOf: () => [{ attempt: 0, paymentHash: HASH, payoutMsat: PLAN.payouts.find((p) => p.sent).msat, expiration: 500n,
      gatewayPk: '03' + 'cd'.repeat(32), invoice: INVOICE }] } };
    const ls = new (other.includes(i) ? OtherSettlement : LockSettlement)(stores[i], { dkg: { signerNodeFor: () => { throw new Error('a named round has no claim-key share'); } }, port, curve,
      random: (n) => crypto.getRandomValues(new Uint8Array(n)), stakeSecrets: { open: async () => ({ ok: true, preimage: b32(0x99) }) },
      peersFor: () => seatKeys.map((_, j) => j).filter((j) => j !== i).map(base), fetcher, winnings, peerAskMs: 5000, peerGraceMs: 50 });
    ls.planOf = async () => ({ ok: true, plan: PLAN, base: { plan: PLAN }, contract, claimPk: Z, held: { ok: true, signerNode: null },
      locks, lockEntry: new Map([W1, L1, L2].map((e) => [toHex(e.pubkey), e.entryId])), ackRows: ROWS });
    ls.turn = async () => ({ mine: i === 0, why: 'seat 0 combines' });
    ls.planSends = async () => ({ ok: true });
    ls.sendWinnings = async () => [];
    ls.confirmSoon = () => {};
    return ls;
  }
  for (let i = 0; i < 7; i++) seats.push(build(i));
  return { seats, log, seen };
}
/** ONE NONCE PAIR, ONE LIST: over every share a seat gave, no pair of its own stands on two lists. */
function onePairOneList(seen) {
  const at = new Map();
  for (const { i, body, got } of seen.shares) {
    if (!got.ok) continue;
    const mine = decodeNamedList(body).find((x) => x.seat === i);
    const k = `${i}:${mine.pubnonces.map(toHex).join()}`, list = toHex(body);
    assert.ok(!at.has(k) || at.get(k) === list, `seat ${i} signed two lists with one nonce pair`);
    at.set(k, list);
  }
  assert.ok(at.size >= 4, 'the seats gave shares');
}
const settledBy = (got, log) => {
  assert.equal(got.ok, true, got.why);
  assert.equal(log.filter((x) => x.accepted).length, 1);
  return log.find((x) => x.accepted).signers;
};

test('control: seven honest seats settle in one session, each asked for one commit', async () => {
  const { seats, log, seen } = world();
  assert.deepEqual(settledBy(await seats[0].settle(RID), log), [0, 1, 2, 3, 4]);
  assert.equal(seen.commits.length, 6);
  onePairOneList(seen);
});

test('#6296 a word drawn for another ask leaves out the door that handed it on, not the seat that signed it', async () => {
  const { seats, log, seen } = world({ relays: { 1: [2, 3, 4, 5, 6] } });
  assert.deepEqual(settledBy(await seats[0].settle(RID), log), [0, 2, 3, 4, 5]);
  assert.deepEqual(seen.relayed[0], [1, 2]);
  onePairOneList(seen);
});

test('#6296 two such doors: the five other seats still settle', async () => {
  const { seats, log, seen } = world({ relays: { 1: [3, 4, 5, 6], 2: [4, 5, 6, 3] } });
  assert.deepEqual(settledBy(await seats[0].settle(RID), log), [0, 3, 4, 5, 6]);
  assert.ok(seen.relayed.length >= 2);
  onePairOneList(seen);
});

test('#6296 a slow honest seat whose word came first from another door is waited for in the next session', async () => {
  // exactly five honest seats answer, and seat 2 answers its own door after the grace of the first session
  const { seats, log, seen } = world({ relays: { 1: [2, 3, 4, 5] }, down: [6], slowMs: { 2: 400 } });
  assert.deepEqual(settledBy(await seats[0].settle(RID), log), [0, 2, 3, 4, 5]);
  assert.deepEqual(seen.relayed[0], [1, 2]);
  onePairOneList(seen);
});

test('control: a seat that starts again between its commit and its share signs nothing with the old pair, and the round settles', async () => {
  const { seats, log, seen } = world({ restart: 2 });
  settledBy(await seats[0].settle(RID), log);
  assert.equal(seen.restarted, 1);
  assert.equal(seen.shares.find((x) => x.i === 2).got.ok, false);
  onePairOneList(seen);
});

test('control: a commit asked for twice after its pair signed gets another pair, and the same list the same partials', async () => {
  const { seats, log, seen } = world({ askAgain: 2 });
  settledBy(await seats[0].settle(RID), log);
  const first = seen.commits.find((x) => x.i === 2).got, gave = seen.shares.find((x) => x.i === 2).got;
  assert.equal(seen.again.commit.ok, true, seen.again.commit.why);
  assert.equal(seen.again.commit.pubnonces.some((p) => first.pubnonces.map(toHex).includes(toHex(p))), false, 'a pair that signed is never handed out again');
  assert.equal(seen.again.share.ok, true, seen.again.share.why);
  assert.deepEqual(seen.again.share.partials.map(toHex), gave.partials.map(toHex));
  onePairOneList(seen);
});

test('#6296 seats of another tree beside this one: this seat asks, with such a door in the round', async () => {
  const { seats, log, seen } = world({ relays: { 1: [2, 3, 4, 5, 6] }, other: [2, 4, 6] });
  assert.deepEqual(settledBy(await seats[0].settle(RID), log), [0, 2, 3, 4, 5]);
  onePairOneList(seen);
});

test('control: a seat of another tree asks, the seats of this tree answer', async () => {
  const { seats, log, seen } = world({ other: [0] });
  settledBy(await seats[0].settle(RID), log);
  onePairOneList(seen);
});
