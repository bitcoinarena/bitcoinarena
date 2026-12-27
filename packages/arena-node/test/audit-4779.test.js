// kanban #4779 (audit wf20-d2-seat-settle-1, one malicious seat): a seat's signed named commit over public nonces that are no curve points.
// kanban #3921: the Arena lock is version 40 (2.0's own number); 27 is 1.9's and locks stock LNv2.
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PROTOCOL-27 SETTLEMENT IS SIGNED BY ITS NAMED SIGNER SET (kanban #1044 B1, rulings #1131 3, #1134 2, #1135, #1136). Seven seats of a 5-of-7
// round, each its own node key, reach each other's doors as server.js serves them. The seats ack and commit over the BODY id; each commit carries one
// nonce pair per message of the batch (the claim, the send's auth, the qualifier's refund (c)); S is the 5 lowest seats with a signed commit; the
// claim, the auth and the refund are signed under KeyAgg(S) before anything is submitted, and every seat keeps the batch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as curve from '../src/curve.js';
import { LockSettlement } from '../src/settlement.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { namedKey } from '../src/named-claim.js';
import { namedSlots, decodeNamedList, encodeNamedList, encodeNamedCommitment, decodeNamedCommitment, checkPubnonces } from '../src/named-settlement.js';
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

/** Seven seats; `down` seats answer nothing, `spoil` seats answer partials that do not verify. */
function world({ down = [], spoil = [], evil = null } = {}) {
  const log = [];
  const stores = Array.from({ length: 7 }, () => new Round(openStore(':memory:')));
  const seatKeys = stores.map((r) => r.pubkey);
  const contract = { stakeMsat: STAKE, protocolVersion: 40, networkId: NETWORK_ID_REGTEST, censusHeight: 900000, federationId: b32(0xfe), nodes: seatKeys, settlementSlots: 7, minScore: 1 };
  const port = arenaPort(seatKeys, log);
  const base = (i) => `http://seat${i}`;
  const seats = [];
  const evilNext = [2, 3, 4, 5, 6];
  const fetcher = async (url, opts = {}) => {
    const u = new URL(url);
    const i = Number(u.hostname.replace('seat', ''));
    if (down.includes(i)) throw new Error('connection refused');
    const ls = seats[i];
    const r8 = fromHex(u.searchParams.get('round'));
    const named = u.searchParams.get('named') === '1';
    const body = opts.body ? new Uint8Array(opts.body) : new Uint8Array();
    const ask = opts.headers && opts.headers['x-settlement-ask'] ? fromHex(opts.headers['x-settlement-ask']) : null;
    const answer = (got, bytes, headers = {}) => ({ ok: got.ok, status: got.ok ? 200 : got.status || 409, text: async () => got.why || '',
      arrayBuffer: async () => bytes, headers: { get: (h) => headers[h] || null } });
    if (u.pathname === '/settle-ack') { const got = await ls.ack(r8, { txid: u.searchParams.get('txid') }); return answer(got, got.bytes); }
    if (u.pathname === '/settle-commit' && evil === i) {
      // THE ONE MALICIOUS SEAT: it commits honestly to the body, under its OWN node key, but to public nonces that are no curve points
      // (66 bytes of 0x05 each). Its word verifies: it signed exactly these bytes.
      const honest = await ls.commit(r8, { txid: u.searchParams.get('txid'), acks: body, door: true, ask });
      if (!honest.ok) return answer(honest, new Uint8Array());
      const junk = honest.pubnonces.map(() => new Uint8Array(66).fill(5));
      const word = signSettlementCommit({ roundId: r8, settlementBodyId: fromHex(u.searchParams.get('txid')), nonces: junk }, stores[i].pubkey,
        (d) => schnorr.sign(d, stores[i].identity.secret));
      return answer({ ok: true }, encodeNamedCommitment(junk), { 'x-settlement-commit': toHex(word) });
    }
    if (u.pathname === '/settle-share' && evil === i) return answer({ ok: false, why: 'busy', status: 503 }, new Uint8Array());
    if (u.pathname === '/settle-commit') {
      const got = await ls.commit(r8, { txid: u.searchParams.get('txid'), acks: body, door: true, ask });
      return answer(got, got.wire, got.word ? { 'x-settlement-commit': toHex(got.word) } : {});
    }
    if (u.pathname === '/settle-share') {
      const got = await ls.share(r8, body, { door: true, ask, named });
      if (got.ok && spoil.includes(i)) return answer(got, Uint8Array.from([0, got.partials.length, ...got.partials.flatMap(() => [...b32(7)])]));
      return answer(got, got.wire);
    }
    if (u.pathname === '/settle-signature') { const got = await ls.take(r8, body, { named }); return answer(got, new Uint8Array()); }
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


test('control: seven honest seats settle a protocol-40 round under the named signer set', async () => {
  const { seats, log } = world();
  const got = await seats[0].settle(RID);
  assert.equal(got.ok, true, got.why);
  assert.equal(log.filter((x) => x.accepted).length, 1);
});

test('one seat whose signed /settle-commit carries public nonces that are no curve points must not stop a 5-of-7 settlement that 6 honest seats can sign', async () => {
  // seat 1 is the attacker: it commits to junk nonces under its own key, so its word verifies and it lands in S (the t lowest committed seats).
  // Every honest member's share door then throws in nonceAgg after its secret nonce is spent, the asker's own share refuses, and nobody is
  // dropped: the safe outcome is the attacker left out and a settlement signed by honest seats only.
  const { seats, log } = world({ evil: 1 });
  // three passes of the asker, as its retry would run them: none may be stopped by the same seat again
  const whys = [];
  let got = { ok: false };
  for (let pass = 0; pass < 3 && !got.ok; pass++) {
    try { got = await seats[0].settle(RID); } catch (e) { got = { ok: false, why: `threw: ${e.message}` }; }
    if (!got.ok) whys.push(got.why);
  }
  assert.equal(got.ok, true, `six honest seats of a 5-of-7 round must settle despite one seat's junk nonces; passes refused: ${whys.join(' | ')}`);
  assert.equal(log.filter((x) => x.accepted).length, 1);
  assert.ok(!log.find((x) => x.accepted).signers.includes(1));
});

test('#7485: a list read `unread` and a commit of another number of nonces leave the points unread', () => {
  const junk = new Uint8Array(66).fill(0xff);
  assert.throws(() => decodeNamedCommitment(encodeNamedCommitment([junk, junk]), 3), /another number of nonces/);
  assert.throws(() => decodeNamedCommitment(encodeNamedCommitment([junk]), 1), /not two points/);
  const body = encodeNamedList([{ seat: 0, word: new Uint8Array(195), pubnonces: [junk] }]);
  assert.throws(() => decodeNamedList(body), /not two points/);
  const list = decodeNamedList(body, { unread: true });
  assert.equal(list[0].pubnonces.length, 1);
  assert.throws(() => checkPubnonces(list[0].pubnonces), /not two points/);
});
