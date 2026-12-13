// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4581 (kanban #4581, wf20 d0-outsider-settle-1): A STRANGER MARKS ANY ROUND FOR THE 6-HOUR FALSE-TABLE SWEEP WITH ONE UNSIGNED POST /settle-ack NAMING A MADE-UP TXID.
// 2-of-2 claim key settle a round of version 22 through each other's doors: the ack comes first, the commit carries the acks, each seat keeps
// them and the table they name. Refused by name: a commit with no acks, with too few, with another table's. A round of an older version
// settles with no acks, as it always did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as curve from '../src/curve.js';
import { LockSettlement, federationPlans } from '../src/settlement.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { trustedDealerSplit } from '../../arena-protocol/src/frost.js';
import { evenGroupSecret } from '../../arena-protocol/src/frost-bip340.js';
import { encodeCommitments, decodeCommitments, encodeShare } from '../src/pool-wire.js';
import { DELIVERED, FAILED, computePayoutTable } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
const NEXTBLOCK_GAME_ID = new Uint8Array(32).fill(0x4e);   // any game id: nextblock is not in this tree
import { tableFalse } from '../../arena-protocol/src/settlement-rebuild.js';
import { joinAcks, splitAcks, splitSignedAck, encodeSettlementTable, decodeSettlementTable, settlementTableId, countAcks, signSettlementAck, planTableRows } from '../../arena-protocol/src/settlement-ack.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const b32 = (n) => new Uint8Array(32).fill(n);
const pk = (n) => { const k = new Uint8Array(32); k[0] = n; k[31] = n; return k; };
const refund = (n) => { const k = new Uint8Array(33); k[0] = 0x02; k[1] = n; k[32] = n; return k; };
const RID = b32(0x5f);
const STAKE = 100000n; const FEE = entryFeeMsat(STAKE);
const A = 'aa'.repeat(32), B = 'bb'.repeat(32);
const entry = (n, outcome, score) => ({ pubkey: pk(n), stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, outcome, score, entryId: b32(0x10 + n) });
const W1 = entry(1, DELIVERED, 5), L1 = entry(3, FAILED, 0), L2 = entry(4, FAILED, 0);
const fedOfPlayer = new Map([[1, A], [3, A], [4, B]]);
const locks = new Map([W1, L1, L2].map((e) => [toHex(e.pubkey), { outpoint: { txid: b32(0x40 + Number(e.pubkey[0])), outIdx: BigInt(e.pubkey[0]) }, amountMsat: STAKE - FEE, refundPk: refund(e.pubkey[0]) }]));
const F = computePayoutTable({ roundId: RID, entries: [W1, L1, L2], minScore: 1 });
const F_ROWS = F.activated.map((e, i) => ({ entryId: e.entryId, pubkey: e.pubkey, amountMsat: F.table[i].amountMsat, outcome: e.outcome, score: e.score }));
const PLAN = federationPlans({ roundId: RID, entries: [W1, L1, L2], minScore: 1, locks, feeLocks: new Map() },
  { federationOf: (o) => fedOfPlayer.get(Number(o.outIdx)), feesOf: (f) => (f === A ? { ppm: 0n, baseMsat: 1000n } : { ppm: 0n, baseMsat: 0n }) });

function fedPort(fid, log) {
  const bytesOf = ({ claims, payouts, nonce }) => sha256(new TextEncoder().encode(JSON.stringify({ fid, c: claims.map((c) => `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}`),
    p: payouts.map((p) => `${toHex(p.payoutPk)}:${p.msat}`), n: toHex(nonce) })));
  return {
    fees: async () => (fid === A ? { ppm: 0n, baseMsat: 1000n } : { ppm: 0n, baseMsat: 0n }),
    settle: async ({ claimPk, claims, payouts, nonce, signature }) => {
      const msg = bytesOf({ claims, payouts, nonce });
      if (!signature) return { message: toHex(msg), txid: toHex(msg) };
      const accepted = schnorr.verify(signature, msg, claimPk.subarray(1));
      log.push({ fid, accepted });
      // AS THE TOOL ANSWERS (kanban #1171, #1172): an accepted submit's payouts stored and its claimed locks gone
      return accepted ? { accepted: true, payoutsStored: payouts.map(() => ({ stored: true })), locksAfter: claims.map(() => null) } : { accepted: false, error: 'bad signature' };
    },
  };
}

const V3 = encodeRoundContract({ networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: new Uint8Array(32),
  stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), stakeMsat: STAKE, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], protocolVersion: 3 });

/** Two seats, each with its own node key, that reach each other's doors as server.js serves them. `rows(id)` lets a seat compute another table. */
function world({ protocolVersion, rows = () => null, door = null }) {
  const G = evenGroupSecret(0x51515n, curve);
  const deal = trustedDealerSplit({ secret: G.secret, max: 2, min: 2, coefficients: [0x77n], curve });
  const log = [];
  const ports = { [A]: fedPort(A, log), [B]: fedPort(B, log) };
  const router = { forFederation: async (f) => ports[f] || null, settle: async () => { throw new Error('a round that takes any federation never settles on the home port'); } };
  const stores = [1, 2].map(() => new Round(openStore(':memory:')));
  const contract = { stakeMsat: STAKE, protocolVersion, networkId: NETWORK_ID_REGTEST, censusHeight: 900000, federationId: new Uint8Array(32), nodes: stores.map((r) => r.pubkey), settlementSlots: 2, minScore: 1 };
  const nodes = stores.map((round, i) => {
    const dkg = { publicSharesFor: () => ({ ok: true, shares: new Map(deal.shares.map((x) => [String(x.id), curve.pointFromScalar(x.share)])) }) };
    const ls = new LockSettlement(round, { dkg, port: router, curve, random: (n) => crypto.getRandomValues(new Uint8Array(n)),
      stakeSecrets: { open: async () => ({ ok: true, preimage: b32(0x99) }) }, peersFor: () => (i === 0 ? ['http://peer2'] : []), peerKeyOf: (rid, base) => (base === 'http://peer2' ? toHex(stores[1].pubkey) : null) });
    ls.planOf = async () => ({ ok: true, anyFed: true, plan: PLAN.plan, split: PLAN.split, contract, claimPk: deal.groupPublicKey,
      held: { signerNode: deal.shares[i] }, lockEntry: new Map([W1, L1, L2].map((e) => [toHex(e.pubkey), e.entryId])), ackRows: rows(i) || F_ROWS });
    round.get = (rid) => (toHex(rid) === toHex(RID) ? { contract: V3 } : null);
    return ls;
  });
  nodes[0].fetcher = async (url, o) => {
    const u = new URL(url); const fed = u.searchParams.get('federation'); const two = nodes[1];
    const ok = (bytes, word = null) => ({ ok: true, headers: new Map(word ? [['x-settlement-commit', toHex(word)]] : []), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), text: async () => '' });
    const no = (why) => ({ ok: false, text: async () => why });
    if (door) { const got = door(u, o); if (got) return got; }
    if (u.pathname === '/settle-ack') { const g = await two.ack(RID, { txid: u.searchParams.get('txid'), federation: fed }); return g.ok ? ok(g.bytes) : no(g.why); }
    if (u.pathname === '/settle-commit') { const g = await two.commit(RID, { txid: u.searchParams.get('txid'), federation: fed, acks: o.body ? new Uint8Array(o.body) : new Uint8Array(0) }); return g.ok ? ok(encodeCommitments([g.commitment]), g.word) : no(g.why); }
    if (u.pathname === '/settle-share') { const g = await two.share(RID, decodeCommitments(new Uint8Array(o.body)), { federation: fed }); return g.ok ? ok(encodeShare(g.share)) : no(g.why); }
    if (u.pathname === '/settle-signature') { const g = await two.take(RID, o.body, { federation: fed }); return g.ok ? ok(new Uint8Array(0)) : no(g.why); }
    return no('no such door');
  };
  return { nodes, stores, log, contract, deal };
}
const close = (w) => { for (const r of w.stores) r.db.close(); };

// server.js POST /settle-ack reads no signed ask (only /settle-commit and /settle-share do, and those only after #askedMessage ran): the door hands
// `txid` straight to settlements.ack -> #askedMessage, which on a txid other than its own build calls #suspect -> round.markSettlementSuspect.
// Every 5 minutes for 6 hours server.js tableFilesTimer runs fileTableProofs on every suspect round at once (each: GET /settlement-acks of every
// peer). The mark is meant for a SEAT of the round that asked about another pair; a stranger's made-up txid is no evidence of anything.
test('wf20-d0-outsider-settle-1: a stranger\'s unsigned /settle-ack with a made-up txid does not mark the round suspect', async () => {
  const w = world({ protocolVersion: 22 });
  const [, two] = w.nodes;
  const honest = await two.fedMessage(RID, A);
  assert.equal(honest.ok, true, honest.why);
  assert.deepEqual(w.stores[1].settlementSuspects(0).map(toHex), [], 'nothing suspect before the stranger');
  // THE STRANGER: no node key, no ask header, a txid it made up - exactly what server.js passes for POST /settle-ack?round=R&federation=A&txid=ff..
  const got = await two.ack(RID, { txid: 'ff'.repeat(32), federation: A, entry: null, fallback: false, carried: null });
  assert.equal(got.ok, false, 'the ask is refused');
  const marked = w.stores[1].settlementSuspects(0).map(toHex);
  console.log(`  stranger ask refused: ${got.why}; rounds now marked suspect at the seat: ${marked.length}`);
  assert.deepEqual(marked, [], 'a stranger\'s made-up txid put the round into the 6 h false-table sweep (fileTableProofs every 5 min, every peer read)');
  close(w);
});

// THE MARK STILL COMES ON A SEAT'S EVIDENCE (kanban #4581): a commit at the door that carries a seat's ack over another pair marks the round;
// a stranger's commit with a made-up txid and junk or no acks, signed by no seat, does not
test('audit-4581: a commit ask carrying a seat\'s ack over another pair marks the round; a stranger\'s commit does not', async () => {
  const w = world({ protocolVersion: 22 });
  const [, two] = w.nodes;
  const honest = await two.fedMessage(RID, A);
  assert.equal(honest.ok, true, honest.why);
  const off = 'ee'.repeat(32);
  const stranger = await two.commit(RID, { txid: off, federation: A, acks: new Uint8Array(200).fill(7), door: true, ask: null });
  assert.equal(stranger.ok, false);
  const unseated = signSettlementAck({ roundId: RID, payoutTableId: b32(0x31), settlementTxid: fromHex(off) }, schnorr.getPublicKey(b32(0x21)), (d) => schnorr.sign(d, b32(0x21)));
  const notSeat = await two.commit(RID, { txid: off, federation: A, acks: joinAcks([unseated]), door: true, ask: null });
  assert.equal(notSeat.ok, false);
  assert.deepEqual(w.stores[1].settlementSuspects(0).map(toHex), [], 'a stranger\'s commit marks nothing');
  const seat = w.stores[0];
  const seatAck = signSettlementAck({ roundId: RID, payoutTableId: b32(0x31), settlementTxid: fromHex(off) }, seat.pubkey, (d) => schnorr.sign(d, seat.identity.secret));
  const asked = await two.commit(RID, { txid: off, federation: A, acks: joinAcks([seatAck]), door: true, ask: null });
  assert.equal(asked.ok, false);
  assert.match(asked.why, /it commits to no other bytes/);
  assert.equal(asked.rebuilt, undefined, 'the refusal carries no build out');
  assert.deepEqual(w.stores[1].settlementSuspects(0).map(toHex), [toHex(RID)], 'a seat that acked another pair marks the round');
  close(w);
});
