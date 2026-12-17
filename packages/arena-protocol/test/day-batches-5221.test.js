// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5125 rule 7, made exact by the spec's ruling on #5221 (2026-12-16): a paid day round of more than one transaction's 50 inputs settles in
// batches - stake and fee locks mixed, ordered by lock id, at most 50 inputs each; the day's ONE plan split over them (every batch pays every payout
// the same fraction of its own spendable pot); each batch its own nonce H(tag || round id || index)[0:8]; the door takes up to 500 paid entries;
// each batch's table checked for its own claims and its own fraction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayPotTable, dayDoorFits, dayBatchSplit, dayBatchNonce, dayBatchScope, dayBatchOfNonce, dayPlanBatched, dayPotBatches,
  DAY_POT_MAX_PLAYERS, DAY_POT_FULL_WHY, DAY_SETTLE_BATCH_MAX, DAY_BATCHES_MOST } from '../src/day-pot.js';
import { dayAckRows, dayTableDiffers } from '../src/day-pot-check.js';
import { tableFalse } from '../src/settlement-rebuild.js';
import { attestedLockSettlement, lnv2FeeMsat } from '../src/lock-settlement.js';
import { refundKeyOf } from '../src/stake-lock.js';
import { GAME_VERIFY, SETTLEMENT } from '../src/fee.js';
import { DELIVERED, FAILED } from '../src/payout.js';
import { sha256, toHex, fromHex } from '../src/hash.js';
import { dayContract } from './day-round-3990.test.js';

const STAKE = 100000n, FEE = 4000n, NET = STAKE - FEE;   // the node fee table owes 4 % of a stake
const RID = new Uint8Array(32).fill(9);
const NO_FEES = { ppm: 0n, baseMsat: 0n };
const FEES = { ppm: 1000n, baseMsat: 1000n };
const h = (...b) => sha256(Uint8Array.from(b));
const key = (i) => { const k = new Uint8Array(32); k[0] = 0x02; k[30] = (i >> 8) & 0xff; k[31] = i & 0xff; return k; };
const CONTRACT = dayContract({ protocolVersion: 43, stakeMsat: STAKE });
const NODES = { [GAME_VERIFY]: [new Uint8Array(32).fill(5), new Uint8Array(32).fill(6)], [SETTLEMENT]: [new Uint8Array(32).fill(7)] };

/**
 * A DAY OF `n` PAID PLAYERS AS A SEAT HOLDS IT: each an attempt 0 (paid, its stake and fee lock) and a free attempt 1; the pot table; the
 * day's one plan (no fee) as #dayPlan decides it; the Entry Contracts a filer shows (with their lock outpoints).
 */
function bigDay(n, { order = (x) => x } = {}) {
  const entries = [], contracts = new Map();
  for (let i = 0; i < n; i++) for (const a of [0, 1]) {
    const id = h(0xe0, a, i >> 8, i & 0xff);
    const e = { entryId: toHex(id), entryIdBytes: id, pubkey: key(i), attempt: a, stakeMsat: a ? 0n : STAKE, feeMsat: a ? 0n : FEE, donationMsat: 0n,
      outcome: a ? DELIVERED : FAILED, score: a ? 5000 - 7 * i : 10, feePreimage: h(0xf1, i >> 8, i & 0xff) };
    entries.push(e);
    contracts.set(e.entryId, { id, roundId: RID, playerPubkey: e.pubkey, attempt: a, stakeMsat: e.stakeMsat, feeMsat: e.feeMsat, donationMsat: 0n,
      ...(a ? {} : { stakeLockOutpoint: { txid: h(0x51, i >> 8, i & 0xff), outIdx: 0n }, feeLockOutpoint: { txid: h(0x52, i >> 8, i & 0xff), outIdx: 1n } }) });
  }
  const seen = order(entries);
  const t = dayPotTable({ entries: seen });
  const paid = seen.filter((e) => e.attempt === 0);
  const locks = new Map(paid.map((e) => [toHex(e.pubkey), { outpoint: contracts.get(e.entryId).stakeLockOutpoint, amountMsat: NET, refundPk: refundKeyOf(e.pubkey) }]));
  const feeLocks = new Map(paid.map((e) => [toHex(e.pubkey), { outpoint: contracts.get(e.entryId).feeLockOutpoint, amountMsat: FEE, preimage: e.feePreimage }]));
  const plan = attestedLockSettlement({ roundId: RID, table: t, entries: paid, locks, fees: NO_FEES, feeLocks, signerNodes: NODES, contract: CONTRACT });
  assert.equal(plan.ok, true, plan.why);
  return { entries, contracts, t, plan, paid };
}
const outKey = (o) => `${toHex(o.txid)}:${o.outIdx}`;

/** Each batch transaction's table, as the seat acks it (settlement.js fedMessage over a day batch): every row of the day, its claims and payouts. */
function batchTables(d, split) {
  const byKey = new Map(d.paid.map((e) => [toHex(e.pubkey), e]));
  return split.settlements.map((s) => ({ roundId: RID, lateEntryId: new Uint8Array(32), federationId: new Uint8Array(32), nonce: s.nonce, claimPk: new Uint8Array(33),
    rows: dayAckRows(d.t, d.entries),
    claims: s.claims.map((c) => ({ entryId: byKey.get(toHex(c.pubkey)).entryIdBytes, outpoint: c.outpoint, amountMsat: c.amountMsat, kind: c.kind === 'fee' ? 'fee' : 'stake' })),
    payouts: s.payouts.map((p) => ({ payoutPk: p.payoutPk, msat: p.msat })) }));
}
const check = (d, table) => dayTableDiffers({ table, entries: d.contracts, fees: FEES, idOf: (e) => e.id, contract: CONTRACT });

test('#5125/#5221 point 3: the door takes up to 500 paid entries - the 51st..500th are taken, the 501st refused by name before payment', () => {
  assert.equal(DAY_POT_MAX_PLAYERS, 500);
  const day = { paid: true };
  const keys = Array.from({ length: 500 }, (_, i) => key(i));
  const next = (k) => ({ attempt: 0, stakeMsat: STAKE, playerPubkey: k });
  assert.deepEqual(dayDoorFits({ day, entry: next(key(50)), paidKeys: keys.slice(0, 50), network: 'testnet4' }), { ok: true }, 'the 51st');
  assert.deepEqual(dayDoorFits({ day, entry: next(key(499)), paidKeys: keys.slice(0, 499), network: 'testnet4' }), { ok: true }, 'the 500th');
  assert.equal(dayDoorFits({ day, entry: next(key(700)), paidKeys: keys, network: 'testnet4' }).why, DAY_POT_FULL_WHY, 'the 501st');
  assert.match(DAY_POT_FULL_WHY, /today's round is full/);
  assert.equal(DAY_BATCHES_MOST, 20, '1,000 inputs, 20 batches');
});

test('#5125/#5221 point 5: each batch its own nonce H(tag || round id || index)[0:8] and its own scope; a nonce names its batch', () => {
  const n = Array.from({ length: DAY_BATCHES_MOST }, (_, i) => toHex(dayBatchNonce(RID, i)));
  assert.equal(new Set(n).size, n.length);
  for (const x of n) assert.equal(x.length, 16);
  assert.equal(dayBatchOfNonce(RID, dayBatchNonce(RID, 7)), 7);
  assert.equal(dayBatchOfNonce(RID, new Uint8Array(8)), null);
  assert.notEqual(toHex(dayBatchScope(RID, 0)), toHex(dayBatchScope(RID, 1)));
  assert.notEqual(toHex(dayBatchNonce(RID, 0)), toHex(dayBatchNonce(new Uint8Array(32).fill(8), 0)), 'another round, another nonce');
});

for (const n of [60, 120]) {
  test(`#5125/#5221 ${n} entries: all locked, settled in batches of at most 50 inputs (stake and fee mixed, by lock id), every winner paid its share, the same at every seat`, () => {
    const d = bigDay(n);
    assert.equal(d.t.refunded, false);
    assert.equal(d.t.players, n);
    assert.ok(dayPlanBatched(d.plan), `${d.plan.claims.length} inputs`);
    const split = dayBatchSplit(d.plan, { roundId: RID, fees: FEES });
    assert.equal(split.ok, true, split.why);
    const ins = d.plan.claims.length;
    assert.equal(split.settlements.length, Math.ceil(ins / DAY_SETTLE_BATCH_MAX));
    // every claimed lock in exactly one batch, at most 50 inputs each, the batches cut in lock-id order with stake and fee mixed
    const seen = split.settlements.flatMap((s) => s.claims.map((c) => outKey(c.outpoint)));
    assert.equal(seen.length, ins); assert.equal(new Set(seen).size, ins);
    const want = dayPotBatches(d.plan.claims).map((b) => b.map((c) => outKey(c.outpoint)).sort());
    split.settlements.forEach((s, i) => {
      assert.equal(s.batch, i);
      assert.ok(s.claims.length <= DAY_SETTLE_BATCH_MAX);
      assert.deepEqual(s.claims.map((c) => outKey(c.outpoint)).sort(), want[i]);
      assert.equal(toHex(s.nonce), toHex(dayBatchNonce(RID, i)));
      assert.ok(s.unspentMsat >= 0n, `batch ${i} balanced`);
    });
    assert.ok(split.settlements.some((s) => s.claims.some((c) => c.kind === 'fee') && s.claims.some((c) => c.kind !== 'fee')), 'stake and fee locks mixed');
    // every place paid: in each batch it carries stake, every winner gets that batch's fraction; over the batches its share less the guardians' fees
    const places = d.t.ranking.filter((r) => r.payoutMsat > 0n);
    assert.equal(places.length, 5, 'top 5 at 20+ players');
    for (const r of places) {
      const pk = toHex(d.plan.payouts.find((p) => toHex(p.pubkey) === toHex(r.pubkey)).payoutPk);
      const got = split.settlements.reduce((s, b) => s + b.payouts.filter((p) => toHex(p.payoutPk) === pk).reduce((x, p) => x + p.msat, 0n), 0n);
      const owed = d.plan.payouts.find((p) => toHex(p.payoutPk) === pk).msat;
      assert.ok(got > 0n && got <= owed, `place ${r.place}: ${got} of ${owed}`);
      const fees = d.plan.claims.reduce((s, c) => s + lnv2FeeMsat(FEES, c.amountMsat), 0n) + 20n * 2000n;
      assert.ok(owed - got <= fees, `place ${r.place} loses only fees: ${owed - got}`);
    }
    // the same batches whatever order a seat holds the entries in
    const other = bigDay(n, { order: (es) => [...es].reverse() });
    const split2 = dayBatchSplit(other.plan, { roundId: RID, fees: FEES });
    const shape = (sp) => sp.settlements.map((s) => ({ b: s.batch, c: s.claims.map((c) => outKey(c.outpoint)), p: s.payouts.map((p) => `${toHex(p.payoutPk)}:${p.msat}`), n: toHex(s.nonce) }));
    assert.deepEqual(shape(split2), shape(split));
    // and each batch's table reads clean
    for (const t of batchTables(d, split)) {
      assert.deepEqual(check(d, t), [], `batch ${dayBatchOfNonce(RID, t.nonce)}`);
      assert.deepEqual(tableFalse({ table: t, contract: CONTRACT, entries: d.contracts, feesOf: () => FEES, dayPot: true })
        .filter((x) => /nonce/.test(x)), [], 'the batch nonce is the one it takes');
    }
  });
}

test('#5125/#5221 point 5: a batch table claiming a lock of another batch, leaving one of its own out, or paying another fraction is caught', () => {
  const d = bigDay(60);
  const split = dayBatchSplit(d.plan, { roundId: RID, fees: FEES });
  const [t0, t1] = batchTables(d, split);
  const stakeOf1 = t1.claims.find((c) => c.kind === 'stake');
  assert.ok(check(d, { ...t0, claims: [...t0.claims, stakeOf1] }).some((x) => /claimed in batch 0 and the day's ranking and lock order do not claim it there/.test(x)));
  const mine = t0.claims.findIndex((c) => c.kind === 'stake');
  assert.ok(check(d, { ...t0, claims: t0.claims.filter((_, i) => i !== mine) }).some((x) => /left out of batch 0/.test(x)));
  // the winner's part of batch 0 moved to the second place (the sum kept): another fraction
  const ps = t0.payouts.map((p) => ({ ...p }));
  const [a, b] = [...ps.keys()].sort((x, y) => (ps[y].msat > ps[x].msat ? 1 : -1));
  ps[a].msat -= 1000n; ps[b].msat += 1000n;
  assert.ok(check(d, { ...t0, payouts: ps }).some((x) => /batch 0 of the day's plan pays/.test(x)));
  // a table naming a batch the day's locks do not make
  assert.ok(check(d, { ...t0, nonce: dayBatchNonce(RID, 9) }).some((x) => /names batch 9 and the day's locks make 3/.test(x)));
});

test('#5125/#5221: a day of one transaction\'s inputs or fewer is not batched (one settlement as before)', () => {
  const d = bigDay(20);
  assert.equal(d.plan.claims.length <= DAY_SETTLE_BATCH_MAX, true);
  assert.equal(dayPlanBatched(d.plan), false);
});

test('#5125/#5221: a void day of 120 entries refunds every entry - nothing is claimed in any batch', () => {
  const d = bigDay(120);
  for (const t of [dayPotTable({ entries: d.entries, expiryNear: 'chain height 9000, the locks expire at 9100' })]) {
    assert.equal(t.refunded, true);
    assert.equal(t.rows.length, 120);
    for (const r of t.rows) { assert.equal(r.payoutMsat, r.netMsat); assert.equal(r.won, false); }
  }
  const voidPlan = attestedLockSettlement({ roundId: RID, table: dayPotTable({ entries: d.entries, expiryNear: 'x' }), entries: d.paid,
    locks: new Map(), fees: NO_FEES, feeLocks: new Map(), signerNodes: NODES, contract: CONTRACT });
  assert.equal(voidPlan.nothing, true);
  assert.deepEqual(dayBatchSplit(voidPlan, { roundId: RID, fees: FEES }).settlements, []);
  assert.ok(fromHex);
});
