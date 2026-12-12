// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4685 (audit wf20 d1-outsider-settle-1; fixture copied from named-batch-frozen-1170.test.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as curve from '../src/curve.js';
import * as settlementModule from '../src/settlement.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { namedKey } from '../src/named-claim.js';
import { zKey } from '../../arena-protocol/src/arena-lock.js';
import { lockSettlement } from '../../arena-protocol/src/lock-settlement.js';
import { DELIVERED, FAILED, computePayoutTable } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';

const { LockSettlement } = settlementModule;
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const b32 = (n) => new Uint8Array(32).fill(n);
const pk = (n) => { const k = new Uint8Array(32); k[0] = n; k[31] = n; return k; };
const RID = b32(0x6f);
const STAKE = 100000n; const FEE = entryFeeMsat(STAKE);
const entry = (n, outcome, score) => ({ pubkey: pk(n), stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, outcome, score, entryId: b32(0x10 + n) });
const W1 = entry(1, DELIVERED, 5), L1 = entry(3, FAILED, 0), L2 = entry(4, FAILED, 0);
const Z = zKey();
const FEES = { ppm: 0n, baseMsat: 0n };
const locks = new Map([W1, L1, L2].map((e) => [toHex(e.pubkey), { outpoint: { txid: b32(0x40 + e.pubkey[0]), outIdx: BigInt(e.pubkey[0]) }, amountMsat: STAKE - FEE,
  refundPk: Uint8Array.from([0x02, ...e.pubkey]), fields: { paymentImage: { kind: 'hash' } } }]));
const HASH = 'ab'.repeat(32);
const INVOICE = 'lnbcrt-the-winners-invoice';
const BASE = lockSettlement({ roundId: RID, entries: [W1, L1, L2], minScore: 1, locks, fees: FEES });
const PLAN = { ...BASE, payouts: BASE.payouts.map((p) => (toHex(p.pubkey) === toHex(W1.pubkey)
  ? { ...p, payoutPk: Z, kind: 'sent', sent: { paymentHash: HASH, gatewayPk: '03' + 'cd'.repeat(32), expiration: 500n } } : p)) };
const F = computePayoutTable({ roundId: RID, entries: [W1, L1, L2], minScore: 1 });
const ROWS = F.activated.map((e, i) => ({ entryId: e.entryId, pubkey: e.pubkey, amountMsat: F.table[i].amountMsat, outcome: e.outcome, score: e.score }));
const at = (o) => `${toHex(o.txid)}:${String(o.outIdx)}`;

/**
 * The federation as the stake-lock tool answers for Arena locks, with what the guardians hold: a submit lands only while every lock it claims is held
 * (a second transaction over the same locks is refused), and then its locks are gone and its payout contracts stored (`status`).
 */
function arenaPort(seatKeys, log) {
  const bodyOf = ({ claims, payouts, nonce }, set = [], agg = null) => sha256(new TextEncoder().encode(JSON.stringify({
    c: claims.map((c) => `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}:${toHex(c.preimage)}`), s: set,
    p: payouts.map((p) => `${agg && toHex(p.payoutPk) === toHex(Z) ? toHex(agg) : toHex(p.payoutPk)}:${p.msat}`), n: toHex(nonce) })));
  const spent = new Set(), stored = new Set();
  return {
    spent, stored,
    fees: async () => FEES,
    settle: async () => { throw new Error('a protocol-27 round is never settled by the stock settle'); },
    status: async (o) => ({ blockCount: 500, stored: (o.outIdx !== undefined && stored.has(at(o))) || ([...locks.values()].some((l) => at(l.outpoint) === at(o)) && !spent.has(at(o))) ? { blocksLeft: 100 } : null }),
    arenaSettle: async ({ claims, payouts, nonce, signers = null, signature = null }) => {
      const bodyId = toHex(bodyOf({ claims, payouts, nonce }));
      if (!signers) return { bodyId, zSlots: payouts.map((p, i) => (toHex(p.payoutPk) === toHex(Z) ? i : -1)).filter((i) => i >= 0) };
      const agg = namedKey(seatKeys, 5, signers);
      const txid = toHex(bodyOf({ claims, payouts, nonce }, signers, Uint8Array.from([0x02, ...agg])));
      if (!signature) return { bodyId, txid, message: txid, aggKey: toHex(agg) };
      const good = verify(signature, fromHex(txid), agg);
      const free = claims.every((c) => !spent.has(at(c.outpoint)));
      const accepted = good && free;
      log.push({ txid, signers, accepted });
      if (accepted) { for (const c of claims) spent.add(at(c.outpoint)); payouts.forEach((_, i) => stored.add(`${txid}:${i}`)); }
      return { bodyId, txid, message: txid, aggKey: toHex(agg), accepted, error: accepted ? null : good ? 'the claimed lock is already spent' : 'bad signature', locksSpent: accepted };
    },
    send: async ({ invoice }) => ({ message: sha256(new TextEncoder().encode(invoice)) }),
    arenaSendRefund: async ({ send, refundPk, qualifierPk }) => {
      const t = toHex(sha256(new TextEncoder().encode(`refund:${toHex(send.txid)}:${send.outIdx}:${toHex(refundPk)}:${toHex(qualifierPk)}`)));
      return { txid: t, message: t };
    },
  };
}

function world() {
  const log = [];
  const down = [];
  const stores = Array.from({ length: 7 }, () => new Round(openStore(':memory:')));
  const seatKeys = stores.map((r) => r.pubkey);
  const contract = { stakeMsat: STAKE, protocolVersion: 40, networkId: NETWORK_ID_REGTEST, censusHeight: 900000, federationId: b32(0xfe), nodes: seatKeys, settlementSlots: 7, minScore: 1 };
  const port = arenaPort(seatKeys, log);
  const seats = [];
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
    if (u.pathname === '/settle-commit') {
      const got = await ls.commit(r8, { txid: u.searchParams.get('txid'), acks: body, door: true, ask });
      return answer(got, got.wire, got.word ? { 'x-settlement-commit': toHex(got.word) } : {});
    }
    if (u.pathname === '/settle-share') { const got = await ls.share(r8, body, { door: true, ask, named }); return answer(got, got.wire); }
    if (u.pathname === '/settle-signature') { const got = await ls.take(r8, body, { named }); return answer(got, new Uint8Array()); }
    throw new Error(`no door ${u.pathname}`);
  };
  stores.forEach((round, i) => {
    const winnings = { round: { sendAttemptsOf: () => [{ attempt: 0, paymentHash: HASH, payoutMsat: PLAN.payouts.find((p) => p.sent).msat, expiration: 500n,
      gatewayPk: '03' + 'cd'.repeat(32), invoice: INVOICE }] } };
    const ls = new LockSettlement(round, { dkg: { signerNodeFor: () => { throw new Error('a protocol-27 round has no claim-key share'); } }, port, curve,
      random: (n) => crypto.getRandomValues(new Uint8Array(n)), stakeSecrets: { open: async () => ({ ok: true, preimage: b32(0x99) }) },
      peersFor: () => seatKeys.map((_, j) => j).filter((j) => j !== i).map((j) => `http://seat${j}`), fetcher, winnings, peerAskMs: 2000, peerGraceMs: 50 });
    ls.planOf = async () => ({ ok: true, plan: PLAN, base: { plan: PLAN }, contract, claimPk: Z, held: { ok: true, signerNode: null },
      locks, lockEntry: new Map([W1, L1, L2].map((e) => [toHex(e.pubkey), e.entryId])), ackRows: ROWS });
    ls.turn = async () => ({ mine: i === 0, why: 'seat 0 combines' });
    ls.planSends = async () => ({ ok: true });
    ls.sendWinnings = async () => [];
    ls.confirmSoon = () => {};
    seats.push(ls);
  });
  return { seats, stores, seatKeys, log, down, port };
}

/** What each seat would send and serve now: the txid and signer set its sends read, and its row. */
async function standing(seats, stores) {
  const out = [];
  for (let i = 0; i < seats.length; i++) {
    const built = seats[i].sendBuilt(RID, await seats[i].message(RID));
    const row = stores[i].lockSettlement(RID);
    out.push({ seat: i, sends: built.ok ? built.txid.slice(0, 8) : `none (${built.why.slice(0, 40)})`, S: built.ok ? built.signers.join(',') : null,
      row: row ? `${row.state} ${row.txid.slice(0, 8)}` : 'none', standing: (stores[i].namedBatch(RID, '') || { txid: '-' }).txid.slice(0, 8) });
  }
  return out;
}

// THE STRANGER'S JUNK BATCHES (wf20 d1-outsider-settle-1): POST /settle-signature?named=1 is a public door with no ask header; its body
// is u8 t, t signer indices, u16 k, k "signatures". take() -> #takeNamed -> #namedMessages runs the stake-lock tool (port.arenaSettle with
// `signers`, then one port.send / arenaSendRefund per slot) on the federation client's settle directory BEFORE a single signature is
// checked, and the memo of built signer sets is written only after the run - so concurrent junk posts each spawn their own tool run.
// Safe behaviour: a stranger's junk batches cost the seat at most one tool build per signer set (and none at all in parallel duplicates).
test('wf20-d1-1: concurrent junk POST /settle-signature?named=1 batches each run the stake-lock tool before any signature is checked', async () => {
  const { seats, port } = world();
  const ls = seats[2];
  const ok = await ls.message(RID);
  assert.equal(ok.ok, true, ok.why);
  let runs = 0, live = 0, most = 0;
  const real = port.arenaSettle;
  port.arenaSettle = async (a) => {
    if (!a.signers) return real(a);
    runs++; live++; most = Math.max(most, live);
    await new Promise((r) => setTimeout(r, 20));   // a tool run takes time (a subprocess opening client.db)
    try { return await real(a); } finally { live--; }
  };
  let sideRuns = 0;
  const send = port.send, refund = port.arenaSendRefund;
  port.send = async (x) => { sideRuns++; return send(x); };
  port.arenaSendRefund = async (x) => { sideRuns++; return refund(x); };
  // the stranger's body: signer set 0,1,2,3,4 and three 64-byte junk "signatures"; 200 of them at once
  const junk = new Uint8Array([5, 0, 1, 2, 3, 4, 0, 3, ...new Uint8Array(64 * 3).fill(0x42)]);
  const N = 200;
  const got = await Promise.all(Array.from({ length: N }, () => ls.take(RID, junk, { named: true })));
  assert.ok(got.every((g) => !g.ok), 'every junk batch is refused in the end');
  console.log(`wf20-d1-1: ${N} junk batches of one signer set -> ${runs} arena-settle tool runs (${most} at once) and ${sideRuns} send/refund tool runs, all before a signature was checked`);
  assert.ok(runs <= 1, `${N} unsigned junk batches of ONE signer set made ${runs} arena-settle runs on the settle directory (${most} at once): no in-flight dedupe, no limit`);
});
