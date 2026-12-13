// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4792 (wf20 d2-outsider-settle-1): a STRANGER's POST /settle-ack?round=R&fallback=1&txid=<made up> (no ask, no key: the ack door is open) makes
// the asked seat drop its kept fallback build (#askedMessage: "A FALLBACK BUILT ONCE IS NOT KEPT AGAINST THE ASKER'S") and run the stake-lock
// tool's arena-settle again on the seat's shared write directory - once per request, with no bound. Safe behaviour: an asker naming other
// bytes again and again costs the seat at most one rebuild per interval (as bookResync's 30 s), not one tool run per request.
// The harness is named-fallback-1281.test.js's seven-seat world, copied.
// fallback's threshold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as curve from '../src/curve.js';
import { LockSettlement } from '../src/settlement.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { namedKey } from '../src/named-claim.js';
import { namedSlots, decodeNamedList, encodeNamedList } from '../src/named-settlement.js';
import { zKey } from '../../arena-protocol/src/arena-lock.js';
import { lockSettlement } from '../../arena-protocol/src/lock-settlement.js';
import { settlementCommitBody, signSettlementCommit } from '../../arena-protocol/src/settlement-ack.js';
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
    c: claims.map((c) => `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}:${c.preimage ? toHex(c.preimage) : 'fallback'}`), s: set,
    p: payouts.map((p) => `${agg && keyHex(p.payoutPk) === toHex(Z) ? toHex(agg) : keyHex(p.payoutPk)}:${p.msat}`), n: toHex(nonce) })));
  return {
    fees: async () => FEES,
    settle: async () => { throw new Error('a protocol-27 round is never settled by the stock settle'); },
    arenaSettle: async ({ claims, payouts, nonce, signers = null, signature = null, fallback = false }) => {
      log.push({ arenaSettle: { fallback, signers, preimages: claims.map((c) => !!c.preimage) } });
      const bodyId = toHex(bodyOf({ claims, payouts, nonce }));
      if (!signers) return { bodyId, zSlots: payouts.map((p, i) => (toHex(p.payoutPk) === toHex(Z) ? i : -1)).filter((i) => i >= 0) };
      const agg = namedKey(seatKeys, fallback ? 4 : 5, signers);
      const txid = toHex(bodyOf({ claims, payouts, nonce }, signers, Uint8Array.from([0x02, ...agg])));
      if (!signature) return { bodyId, txid, message: txid, aggKey: toHex(agg) };
      const accepted = verify(signature, fromHex(txid), agg);
      log.push({ txid, signers, accepted, fallback });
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

/** Seven seats; `down` seats answer nothing, `spoil` seats answer partials that do not verify. */
function world({ down = [], spoil = [] } = {}) {
  const log = [];
  const stores = Array.from({ length: 7 }, () => new Round(openStore(':memory:')));
  const seatKeys = stores.map((r) => r.pubkey);
  const contract = { stakeMsat: STAKE, protocolVersion: 40, networkId: NETWORK_ID_REGTEST, censusHeight: 900000, federationId: b32(0xfe), nodes: seatKeys, settlementSlots: 7, minScore: 1 };
  const port = arenaPort(seatKeys, log);
  const base = (i) => `http://seat${i}`;
  const seats = [];
  const fetcher = async (url, opts = {}) => {
    const u = new URL(url);
    const i = Number(u.hostname.replace('seat', ''));
    if (down.includes(i)) throw new Error('connection refused');
    const ls = seats[i];
    const r8 = fromHex(u.searchParams.get('round'));
    const named = u.searchParams.get('named') === '1';
    const fallback = u.searchParams.get('fallback') === '1';
    const body = opts.body ? new Uint8Array(opts.body) : new Uint8Array();
    const ask = opts.headers && opts.headers['x-settlement-ask'] ? fromHex(opts.headers['x-settlement-ask']) : null;
    const answer = (got, bytes, headers = {}) => ({ ok: got.ok, status: got.ok ? 200 : got.status || 409, text: async () => got.why || '',
      arrayBuffer: async () => bytes, headers: { get: (h) => headers[h] || null } });
    if (u.pathname === '/settle-ack') { const got = await ls.ack(r8, { txid: u.searchParams.get('txid'), fallback }); return answer(got, got.bytes); }
    if (u.pathname === '/settle-commit') {
      const got = await ls.commit(r8, { txid: u.searchParams.get('txid'), acks: body, door: true, ask, fallback });
      return answer(got, got.wire, got.word ? { 'x-settlement-commit': toHex(got.word) } : {});
    }
    if (u.pathname === '/settle-share') {
      const got = await ls.share(r8, body, { door: true, ask, named, fallback });
      if (got.ok && spoil.includes(i)) return answer(got, Uint8Array.from([0, got.partials.length, ...got.partials.flatMap(() => [...b32(7)])]));
      return answer(got, got.wire);
    }
    if (u.pathname === '/settle-signature') { const got = await ls.take(r8, body, { named, fallback }); return answer(got, new Uint8Array()); }
    throw new Error(`no door ${u.pathname}`);
  };
  stores.forEach((round, i) => {
    const winnings = { round: { sendAttemptsOf: () => [{ attempt: 0, paymentHash: HASH, payoutMsat: PLAN.payouts.find((p) => p.sent).msat, expiration: 500n,
      gatewayPk: '03' + 'cd'.repeat(32), invoice: INVOICE }] } };
    const ls = new LockSettlement(round, { dkg: { signerNodeFor: () => { throw new Error('a protocol-27 round has no claim-key share'); } }, port, curve,
      random: (n) => crypto.getRandomValues(new Uint8Array(n)), stakeSecrets: { open: async () => ({ ok: true, preimage: b32(0x99) }) },
      peersFor: () => seatKeys.map((_, j) => j).filter((j) => j !== i).map(base), fetcher, winnings, peerAskMs: 2000, peerGraceMs: 50 });
    ls.planOf = async () => ({ ok: true, plan: PLAN, base: { plan: PLAN }, contract, claimPk: Z, held: { ok: true, signerNode: null },
      locks, lockEntry: new Map([W1, L1, L2].map((e) => [toHex(e.pubkey), e.entryId])), ackRows: ROWS });
    ls.turn = async () => ({ mine: i === 0, why: 'seat 0 combines' });
    ls.planSends = async () => ({ ok: true });
    ls.sendWinnings = async () => [];
    ls.confirmSoon = () => {};
    seats.push(ls);
  });
  return { seats, stores, seatKeys, log };
}

test('a stranger\'s made-up txid on the open ack door with fallback=1 rebuilds the fallback body once per request (one tool run each)', async () => {
  const { seats, log } = world({ down: [4, 5, 6] });
  const seat = seats[1];
  // the seat holds its fallback build, as during a stalled round's fallback signing
  const own = await seat.fallbackMessage(RID);
  assert.equal(own.ok, true, own.why);
  const before = log.filter((x) => x.arenaSettle && x.arenaSettle.fallback).length;
  const N = 25;
  for (let i = 0; i < N; i++) {
    const junk = toHex(sha256(Uint8Array.from([0x5a, i])));
    const got = await seat.ack(RID, { txid: junk, fallback: true });   // what server.js hands settlements.ack for POST /settle-ack?fallback=1&txid=<junk>
    assert.equal(got.ok, false, 'a made-up txid is refused');
  }
  const runs = log.filter((x) => x.arenaSettle && x.arenaSettle.fallback).length - before;
  console.log(`[wf20-1] ${N} stranger asks with made-up txids -> ${runs} arena-settle tool runs on the write directory`);
  assert.ok(runs <= 2, `${N} unauthenticated asks cost the seat ${runs} arena-settle runs (one per request): a stranger's loop keeps the seat's write directory busy`);
});
