// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5125 rule 7 at the seat (ruling on #5221, 2026-12-16): a paid day round of more inputs than one transaction's 50 is planned as batch
// transactions - each a part of the round's settlement (its own scope, row, nonce and table), in the round's one federation; a void day of 120
// refunds every lock at once; rule 6's safety net refunds the whole day only before any batch is accepted by the federation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LockSettlement } from '../src/settlement.js';
import { dayPotOfRound, dayLockFate, noteDayTip, dayInSettlement } from '../src/day-pot-seat.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { FINAL } from '../../arena-protocol/src/objection.js';
import { namedClaims, namedClaimKeys } from '../../arena-protocol/src/arena-lock.js';
import { lockFieldsToJson, refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { dayBatchNonce, dayBatchScope, DAY_SETTLE_BATCH_MAX, dayPotBatches } from '../../arena-protocol/src/day-pot.js';
import { sha256, toHex } from '../../arena-protocol/src/hash.js';
import { dayContract } from '../../arena-protocol/test/day-round-3990.test.js';

const STAKE = 100000n;
const FEES = { ppm: 1000n, baseMsat: 1000n };
const h = (...b) => sha256(Uint8Array.from(b));
const key = (i) => { const k = new Uint8Array(32); k[0] = 0x02; k[30] = (i >> 8) & 0xff; k[31] = i & 0xff; return k; };
const CONTRACT = dayContract({ protocolVersion: 43, stakeMsat: STAKE });
const RID = roundId(CONTRACT);
const ENC = encodeRoundContract(CONTRACT);

/**
 * A SEAT'S VIEW OF A PAID DAY OF `n` PLAYERS, every run FINAL: each player an attempt 0 (paid, its stake lock) and a free attempt 1 (its best).
 * `rows` the round's part rows (fedLockSettlementsOf), `lockState` its own row. No fee lock (the protocol test reads them mixed in).
 */
function seat(n, { rows = [], tip = null } = {}) {
  const entries = [], score = new Map();
  for (let i = 0; i < n; i++) for (const a of [0, 1]) {
    const entryId = h(0xe0, a, i >> 8, i & 0xff);
    entries.push({ entryId, entry: { playerPubkey: key(i), attempt: a, stakeMsat: a ? 0n : STAKE, feeMsat: 0n, donationMsat: 0n, feePreimage: h(0xf1, i >> 8, i & 0xff) } });
    score.set(toHex(entryId), a ? 9000 - 13 * i : 1);
  }
  const named = namedClaims(CONTRACT);
  const { seatKeys, threshold } = namedClaimKeys(CONTRACT);
  const lockOf = (id) => {
    const e = entries.find((x) => toHex(x.entryId) === toHex(id));
    if (!e || e.entry.attempt !== 0) return null;
    const i = (e.entry.playerPubkey[30] << 8) | e.entry.playerPubkey[31];
    const base = { paymentImage: { kind: 'point', bytes: new Uint8Array(33).fill(2) }, amountMsat: STAKE, claimPk: new Uint8Array(33).fill(3), refundPk: refundKeyOf(e.entry.playerPubkey), expiration: 99999 };
    const fields = named ? { ...base, arena: true, threshold, claimKeys: seatKeys, roundId: RID, fallbackAfter: 99000 } : base;
    return { outpoint: `${toHex(h(0x51, i >> 8, i & 0xff))}:0`, fields: lockFieldsToJson(fields) };
  };
  const view = {
    get: (r) => (toHex(r) === toHex(RID) ? { contract: ENC } : null),
    dayOf: () => ({ paid: true, stakeMsat: STAKE }),
    entriesOf: () => entries.map(({ entryId, entry }) => ({ entryId, entry })),
    entryVoid: () => false,
    stakeSeen: () => ({ paidMsat: STAKE, seenMs: 1 }),
    stakeLock: lockOf,
    feeLock: () => null,
    lockSettlement: () => null,
    fedLockSettlementsOf: () => rows,
    fedLockSplitOf: () => [],
  };
  const finalityOf = () => ({ state: FINAL });
  const settledOf = (_r, _rid, id) => ({ outcome: 'DELIVERED', score: score.get(toHex(id)) });
  const settlement = new LockSettlement(view, { dkg: { signerNodeFor: () => ({ ok: true, pool: { groupPublicKey: new Uint8Array(33).fill(3) } }) },
    port: { settle: async () => ({}), fees: async () => FEES }, finalityOf, settledOf,
    turnClock: tip === null ? null : { tip: async () => tip } });
  return { view, entries, settlement, finalityOf, settledOf };
}

for (const n of [60, 120]) {
  test(`#5125/#5221 seat: ${n} paid entries are planned as batch transactions of at most 50 inputs - every lock claimed once, every place paid, each batch its own scope and nonce`, async () => {
    const s = seat(n);
    const got = await s.settlement.planOf(RID);
    assert.equal(got.ok, true, got.why);
    assert.equal(got.dayBatches, true);
    assert.equal(got.anyFed, true, 'settled as parts of the round, as a round in several federations is');
    const claims = got.split.settlements.flatMap((x) => x.claims);
    const kept = got.table.rows.filter((r) => r.won).length;
    assert.equal(kept, 5, 'the top 5 are each owed more than their lock: they keep it and are paid the excess');
    assert.equal(claims.length, n - kept, 'every other lock claimed');
    assert.equal(new Set(claims.map((c) => `${toHex(c.outpoint.txid)}:${c.outpoint.outIdx}`)).size, n - kept, 'each once');
    assert.equal(got.split.settlements.length, Math.ceil((n - kept) / DAY_SETTLE_BATCH_MAX));
    const want = dayPotBatches(got.plan.claims);
    got.split.settlements.forEach((x, i) => {
      assert.ok(x.claims.length <= DAY_SETTLE_BATCH_MAX);
      assert.equal(x.batch, i);
      assert.equal(x.federation, toHex(dayBatchScope(RID, i)), 'its row, acks and asks go by its batch scope');
      assert.equal(x.home, toHex(CONTRACT.federationId), 'its transaction is in the round\'s one federation');
      assert.equal(toHex(x.nonce), toHex(dayBatchNonce(RID, i)));
      assert.deepEqual(x.claims.map((c) => toHex(c.outpoint.txid)).sort(), want[i].map((c) => toHex(c.outpoint.txid)).sort());
      assert.ok(x.unspentMsat >= 0n);
    });
    // every place of the top 5 is paid in every batch, its sum its share less the guardians' fees
    for (const r of got.table.ranking.filter((x) => x.payoutMsat > 0n)) {
      const pk = toHex(refundKeyOf(r.pubkey));
      const per = got.split.settlements.map((x) => x.payouts.filter((p) => toHex(p.payoutPk) === pk).reduce((a, p) => a + p.msat, 0n));
      assert.ok(per.every((m) => m > 0n), `place ${r.place} paid in every batch: ${per}`);
      const owed = got.plan.payouts.find((p) => toHex(p.payoutPk) === pk).msat;
      const sum = per.reduce((a, m) => a + m, 0n);
      assert.ok(sum <= owed && owed - sum < 40000n * BigInt(per.length), `place ${r.place}: ${sum} of ${owed}`);
    }
    // the same plan at a seat that reads the entries in another order
    const t = seat(n);
    const order = t.view.entriesOf();
    t.view.entriesOf = () => [...order].reverse();
    const again = await t.settlement.planOf(RID);
    const shape = (g) => g.split.settlements.map((x) => [x.federation, x.claims.map((c) => toHex(c.outpoint.txid)).sort(), x.payouts.map((p) => `${toHex(p.payoutPk)}:${p.msat}`)]);
    assert.deepEqual(shape(again), shape(got));
  });
}

test('#5125/#5221 seat: a day of 30 players (25 inputs, no fee lock) stays one settlement transaction', async () => {
  const got = await seat(30).settlement.planOf(RID);
  assert.equal(got.ok, true, got.why);
  assert.equal(got.dayBatches, undefined);
  assert.equal(got.plan.claims.length, 25);
});

test('#5125/#5221 seat: a void day of 120 entries refunds every lock at once - nothing is planned, every paid lock RETURNs', async () => {
  const s = seat(120, { tip: 200000 });
  // the chain within 144 blocks of the one expiry height before any batch was accepted: the whole day refunded
  const h0 = Number(CONTRACT.censusHeight) + Number(CONTRACT.stakeExpiryBlocks);
  assert.ok(noteDayTip(s.view, RID, CONTRACT, h0 - 10));
  const got = await s.settlement.planOf(RID);
  assert.equal(got.ok, false);
  assert.match(got.why, /neared the round's lock expiry/);
  const paid = s.entries.filter((e) => e.entry.attempt === 0);
  assert.equal(paid.length, 120);
  for (const e of paid) assert.equal(dayLockFate(s.view, RID, e.entryId, s).action, 'RETURN');
});

test('#5125/#5221 point 4 seat: a batch accepted by the federation, then the chain nears expiry - no whole-day refund, the rest settle as planned', async () => {
  const accepted = [{ federation: toHex(dayBatchScope(RID, 0)), state: 'ACCEPTED', txid: 'aa'.repeat(32) }];
  const s = seat(120, { rows: accepted });
  assert.equal(dayInSettlement(s.view, RID), true);
  const h0 = Number(CONTRACT.censusHeight) + Number(CONTRACT.stakeExpiryBlocks);
  assert.equal(noteDayTip(s.view, RID, CONTRACT, h0 - 10), null, 'the net is off once the day is in its settlement');
  const t = dayPotOfRound(s.view, RID, s);
  assert.equal(t.table.refunded, false);
  const loser = s.entries.find((e) => e.entry.attempt === 0 && e.entry.playerPubkey[31] === 100);
  assert.equal(dayLockFate(s.view, RID, loser.entryId, s).action, 'CLAIM', 'a loser\'s lock is still claimed by its batch (or expires back by itself)');
  const got = await s.settlement.planOf(RID);
  assert.equal(got.ok, true, got.why);
  assert.equal(got.split.settlements.length, 3, 'the same batches as planned');
  // a mark set BEFORE the acceptance (this seat saw the near tip first) no longer refunds once a batch is accepted
  const r = seat(120);
  assert.ok(noteDayTip(r.view, RID, CONTRACT, h0 - 10));
  assert.equal(dayPotOfRound(r.view, RID, r).table.refunded, true, 'before any acceptance: the whole day refunded');
  r.view.fedLockSettlementsOf = () => accepted;
  assert.equal(dayPotOfRound(r.view, RID, r).table.refunded, false, 'after one: not');
  // a row only SUBMITTING (not accepted by the federation) does not put the day in its settlement
  const q = seat(120, { rows: [{ ...accepted[0], state: 'SUBMITTING' }] });
  assert.equal(dayInSettlement(q.view, RID), false);
  assert.ok(noteDayTip(q.view, RID, CONTRACT, h0 - 10));
});
