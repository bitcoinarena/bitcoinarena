// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SETTLEMENT BUILT ON A SEND PLAN THIS SEAT LET GO IS NOT SIGNED (kanban #7533): the claim's body kept from before, the fallback's, and one whose build was still waiting
// for the client's run when the plan gave way. One seat's real message() and fallbackMessage() over a real store of send plans; the plan and the tool are the test's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as curve from '../src/curve.js';
import { LockSettlement } from '../src/settlement.js';
import { planKey } from '../src/winnings-send.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { zKey } from '../../arena-protocol/src/arena-lock.js';
import { lockSettlement } from '../../arena-protocol/src/lock-settlement.js';
import { DELIVERED, FAILED, computePayoutTable } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n), RID = b32(0x6e), STAKE = 100000n, FEE = entryFeeMsat(STAKE), Z = zKey();
const pk = (n) => { const k = new Uint8Array(32); k[0] = n; k[31] = n; return k; };
const entry = (n, outcome, score) => ({ pubkey: pk(n), stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, outcome, score, entryId: b32(0x10 + n) });
const W = entry(1, DELIVERED, 5), L = entry(3, FAILED, 0), entries = [W, L];
const locks = new Map(entries.map((e) => [toHex(e.pubkey), { outpoint: { txid: b32(0x40 + e.pubkey[0]), outIdx: 1n }, amountMsat: STAKE - FEE, refundPk: Uint8Array.from([0x02, ...e.pubkey]), fields: { paymentImage: { kind: 'hash' } } }]));
const BASE = lockSettlement({ roundId: RID, entries, minScore: 1, locks, fees: { ppm: 0n, baseMsat: 0n } });
const T = computePayoutTable({ roundId: RID, entries, minScore: 1 });
const ROWS = T.activated.map((e, i) => ({ entryId: e.entryId, pubkey: e.pubkey, amountMsat: T.table[i].amountMsat, outcome: e.outcome, score: e.score }));
const OLD = 'aa'.repeat(32), NEW = 'bb'.repeat(32);

function seat() {
  const round = new Round(openStore(':memory:')), nodes = [round.pubkey, ...[1, 2, 3, 4, 5, 6].map((n) => pk(0x50 + n))];
  const contract = { stakeMsat: STAKE, protocolVersion: 40, networkId: NETWORK_ID_REGTEST, censusHeight: 900000, federationId: b32(0xfe), nodes, settlementSlots: 7, minScore: 1 };
  const first = () => round.sendAttemptsOf(RID).filter((x) => x.attempt === 0);
  const keep = (hash) => { round.dropPlannedSends(RID); round.putSendPlan({ entryId: W.entryId, roundId: RID, attempt: 0, address: 'x@x', invoice: 'i', paymentHash: hash, invoiceMsat: 1n, payoutMsat: 1n, owedMsat: 1n,
    gatewayUrl: 'g', gatewayPk: '03', expiration: 500n, donation: true, why: 't' }); };
  const tool = { wait: null, reached: null };
  const port = { fees: async () => ({ ppm: 0n, baseMsat: 0n }), arenaSettle: async ({ payouts, fallback }) => {
    if (tool.wait) { const w = tool.wait; tool.wait = null; tool.reached(); await w; }
    return { bodyId: toHex(sha256(new TextEncoder().encode(JSON.stringify([!!fallback, payouts.map((p) => (p.sent ? p.sent.paymentHash : toHex(p.payoutPk)))])))), zSlots: [] }; } };
  const ls = new LockSettlement(round, { dkg: { signerNodeFor: () => { throw new Error('no claim-key share'); } }, port, curve, random: (n) => crypto.getRandomValues(new Uint8Array(n)),
    stakeSecrets: { open: async () => ({ ok: true, preimage: b32(0x99) }) }, peersFor: () => [], fetcher: async () => { throw new Error('no peer'); }, winnings: null });
  // the plan as planOf makes it: the kept send plan's hash in it, and that plan's key
  ls.planOf = async () => {
    const hash = first()[0].paymentHash;
    const plan = { ...BASE, payouts: BASE.payouts.map((p) => (toHex(p.pubkey) === toHex(W.pubkey) ? { ...p, payoutPk: Z, kind: 'sent', sent: { paymentHash: hash, gatewayPk: '03' + 'cd'.repeat(32), expiration: 500n } } : p)) };
    return { ok: true, plan, base: { plan }, sendsKey: planKey(first()), contract, claimPk: Z, held: { ok: true, signerNode: null }, locks, lockEntry: new Map(entries.map((e) => [toHex(e.pubkey), e.entryId])), ackRows: ROWS };
  };
  const hold = () => { let release; const reached = new Promise((r) => { tool.reached = r; }); tool.wait = new Promise((r) => { release = r; }); return { reached, release }; };
  return { ls, keep, hold };
}
const paysOf = (m) => m.plan.payouts.filter((p) => p.sent).map((p) => p.sent.paymentHash);

for (const name of ['message', 'fallbackMessage']) {
  test(`#7533 ${name}: a body kept from before is not used once its send plan gave way`, async () => {
    const { ls, keep } = seat();
    keep(OLD);
    const was = await ls[name](RID);
    assert.equal(was.ok, true, was.why);
    assert.equal(await ls[name](RID), was, 'the same plan is not built twice');
    keep(NEW);
    const now = await ls[name](RID);
    assert.equal(now.ok, true, now.why);
    assert.notEqual(now.txid, was.txid, 'the body on the plan let go was handed out');
    assert.deepEqual(paysOf(now), [NEW]);
  });

  test(`#7533 ${name}: a plan that gives way while the client runs is not built into the settlement`, async () => {
    const { ls, keep, hold } = seat();
    keep(OLD);
    const h = hold(), under = ls[name](RID);
    await h.reached;
    keep(NEW);
    h.release();
    const got = await under;
    assert.ok(!got.ok || paysOf(got)[0] === NEW, 'the build under way answered with the plan let go');
    const next = await ls[name](RID);
    assert.equal(next.ok, true, next.why);
    assert.deepEqual(paysOf(next), [NEW]);
  });
}
