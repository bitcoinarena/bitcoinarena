// kanban #4598 (audit a20 d0-collusion-settle 1): #2389/#2394 fix (one nonce pair per asker) does not hold on the protocol-27 named settlement. Fixture copied from named-settlement.test.js.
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
import { namedSlots, decodeNamedList, encodeNamedList } from '../src/named-settlement.js';
import { zKey } from '../../arena-protocol/src/arena-lock.js';
import { lockSettlement } from '../../arena-protocol/src/lock-settlement.js';
import { settlementCommitBody, signSettlementCommit, signSettlementAsk, ASK_COMMIT, ASK_SHARE } from '../../arena-protocol/src/settlement-ack.js';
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
/**
 * Seven seats of a 5-of-7 protocol-40 round; seat `evil` is the one hostile seat. When the asker asks it for its commit it waits a moment (the
 * honest seats have answered the asker by then), asks every honest peer but the asker for its commit itself - a seat of the round, under its own
 * signed ask - and posts its OWN signer list over those very commits to their /settle-share doors, under its own signed share ask. Ruling #1137
 * lets a member sign any well formed list it is named in; the named pair is one per round scope, handed to every asker.
 */
function world({ evil = null } = {}) {
  const log = [];
  const stores = Array.from({ length: 7 }, () => new Round(openStore(':memory:')));
  const seatKeys = stores.map((r) => r.pubkey);
  const contract = { stakeMsat: STAKE, protocolVersion: 40, networkId: NETWORK_ID_REGTEST, censusHeight: 900000, federationId: b32(0xfe), nodes: seatKeys, settlementSlots: 7, minScore: 1 };
  const port = arenaPort(seatKeys, log);
  const base = (i) => `http://seat${i}`;
  const seats = [];
  const attack = { poisoned: [] };
  const evilAsk = (step, txid, payload) => signSettlementAsk({ step, roundId: RID, settlementTxid: fromHex(txid), payload }, seatKeys[evil],
    (digest) => schnorr.sign(digest, stores[evil].identity.secret));
  const fetcher = async (url, opts = {}) => {
    const u = new URL(url);
    const i = Number(u.hostname.replace('seat', ''));
    const ls = seats[i];
    const r8 = fromHex(u.searchParams.get('round'));
    const named = u.searchParams.get('named') === '1';
    const body = opts.body ? new Uint8Array(opts.body) : new Uint8Array();
    const ask = opts.headers && opts.headers['x-settlement-ask'] ? fromHex(opts.headers['x-settlement-ask']) : null;
    const answer = (got, bytes, headers = {}) => ({ ok: got.ok, status: got.ok ? 200 : got.status || 409, text: async () => got.why || '',
      arrayBuffer: async () => bytes, headers: { get: (h) => headers[h] || null } });
    if (u.pathname === '/settle-ack') { const got = await ls.ack(r8, { txid: u.searchParams.get('txid') }); return answer(got, got.bytes); }
    if (evil === i && (u.pathname === '/settle-commit' || u.pathname === '/settle-share')) {
      if (u.pathname === '/settle-commit' && !attack.done) {
        attack.done = true;
        const txid = u.searchParams.get('txid');
        await new Promise((r) => setTimeout(r, 15));
        // its own signer list: the five honest seats that are not the asker (any list but the asker's own S will do)
        const members = [];
        for (const v of [1, 2, 3, 4, 5]) {
          const c = await seats[v].commit(r8, { txid, acks: body, door: true, ask: evilAsk(ASK_COMMIT, txid, body) });
          if (c.ok) members.push({ seat: c.seat, word: c.word, pubnonces: c.pubnonces });
        }
        members.sort((a, b) => a.seat - b.seat);
        const list = encodeNamedList(members);
        for (const v of [1, 2, 3, 4, 5]) {
          const s = await seats[v].share(r8, list, { door: true, ask: evilAsk(ASK_SHARE, txid, list), named: true });
          if (s.ok) attack.poisoned.push(v);
        }
      }
      return answer({ ok: false, why: 'busy', status: 503 }, new Uint8Array());
    }
    if (u.pathname === '/settle-commit') {
      const got = await ls.commit(r8, { txid: u.searchParams.get('txid'), acks: body, door: true, ask });
      return answer(got, got.wire, got.word ? { 'x-settlement-commit': toHex(got.word) } : {});
    }
    if (u.pathname === '/settle-share') {
      const got = await ls.share(r8, body, { door: true, ask, named });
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
  return { seats, stores, seatKeys, log, attack };
}

test('control: seven honest seats settle a protocol-40 round under the named signer set', async () => {
  const { seats, log } = world();
  const got = await seats[0].settle(RID);
  assert.equal(got.ok, true, got.why);
  assert.equal(log.filter((x) => x.accepted).length, 1);
});

test('one seat that posts its own signer list over the honest seats\' commits cannot spend their named nonce pairs and stop a settlement 6 honest seats can sign (#2389 / #2394 on settlement.js #commitNamed/#shareNamed)', async () => {
  const { seats, log, attack } = world({ evil: 6 });
  const got = await seats[0].settle(RID);
  // the safe behaviour (as #2389 for the FROST path, #1806/#2394 for the named send): a pair drawn for the asker is spent only on that asker's list,
  // so a list another seat posts spends nothing the asker was handed, and six honest seats of a 5-of-7 round settle
  assert.equal(got.ok, true, `six honest seats of a 5-of-7 round must settle despite one seat posting its own list (honest seats that signed the hostile list: ${attack.poisoned.join(', ')}): ${got.why}`);
  assert.equal(log.filter((x) => x.accepted).length, 1);
});
