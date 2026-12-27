// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// a22 n00-crypto-play 1. AN OUTAGE ENTRY_VOID AND ONE STALE-HEAD MARK: round.twoFirstMarks answers true for ANY row of equivocation(),
// also an unreceipted "two chains from one parent" pair, which proves nothing (RULED 2026-10-05 (b): a page stuck on an old head costs its
// player nothing; provenEquivocation reads it so). The forfeit door and the settlement (since #2318) read twoFirstMarks: the honest player's
// outage refund is refused as "two first marks" and his stake is listed FORFEIT and claimed into the pool.
// SAFE: with no proven pair the entry stays ENTRY_VOID at both doors and its stake is not claimed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay, closeRound, untilSettled } from './lock-round-fixture.js';
import { b32, WINNER } from './window-fixture.js';
import { LockSettlement } from '../src/settlement.js';
import { Forfeit } from '../src/forfeit.js';
import { decodeCheckpoint, splitSigned } from '../../arena-protocol/src/checkpoint.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const STUCK = { name: 'stuck', key: b32(9), worldSecret: b32(0xc3), ticks: 1000 };
const PLAIN = { name: 'plain', key: b32(5), worldSecret: b32(0xc0), ticks: 1000 };
const key = (o) => `${toHex(o.txid)}:${o.outIdx}`;
// THE LIVE ORDER: decideOutage records the Void (own first mark, short of receipts) while no pair is held, and the page plays on. So the record is
// written here the moment a seat has stored the entry's FIRST mark; every later mark, the stale one too, then comes in over /play as usual.
const voidOnFirstMark = (w, d, skip = () => false) => {
  const real = d.round.checkpoint.bind(d.round);
  d.round.checkpoint = (bytes, ...rest) => {
    const out = real(bytes, ...rest);
    const c = decodeCheckpoint(splitSigned(bytes).body);
    if (!skip(toHex(c.entryId)) && !d.round.entryVoid(c.entryId)) {
      assert.equal(d.round.equivocation(c.roundId, c.entryId).length, 0, 'control: no pair is held when the Void is recorded');
      d.round.putEntryVoid({ entryId: c.entryId, roundId: c.roundId, firstMark: d.round.firstMarkHeld(c.roundId, c.entryId), evidenceKind: 'mark', evidence: bytes, why: 'outage (§16)' });
    }
    return out;
  };
};
const doorSays = async (d, w, eid) => { try { return String((await new Forfeit(d.round, {}).message(w.rid, eid)).why || 'ok'); } catch (e) { return `past the two-first-marks rule (${e.message})`; } };
const listed = (d, w, eid) => { const r = new LockSettlement(d.round, {}).entriesOnRecord(w.rid, null); return r.ok ? r.entries.find((e) => toHex(e.entryId) === toHex(eid))?.outcome : r.why; };

test('an outage ENTRY_VOID of a page that sent one stale-head mark stays ENTRY_VOID at the forfeit door and in the settlement', async () => {
  const w = await lockRound();
  try {
    voidOnFirstMark(w, w.a);
    const plain = await lockAndPlay(w, PLAIN);
    const stuck = await lockAndPlay(w, STUCK, { fork: 'stale' });
    const facts = { stale: stuck.forked.staleAnswers, proven: w.a.round.provenEquivocation(w.rid, stuck.eid),
      plain: { door: await doorSays(w.a, w, plain.eid), listed: listed(w.a, w, plain.eid) },
      stuck: { door: await doorSays(w.a, w, stuck.eid), listed: listed(w.a, w, stuck.eid) } };
    console.log('  FACTS:', JSON.stringify(facts));
    assert.match(facts.stale[0], /does not follow the chain head/);
    assert.equal(facts.proven, false, 'control: the seat holds no proof of an equivocation');
    assert.equal(facts.plain.listed, 'ENTRY_VOID', 'control: the same outage without a stale mark is the refund');
    assert.doesNotMatch(facts.plain.door, /two first marks for this entry/, 'control');
    assert.equal(facts.stuck.listed, 'ENTRY_VOID', 'the settlement lists an honest outage entry FORFEIT on an unreceipted pair that proves nothing');
    assert.doesNotMatch(facts.stuck.door, /two first marks for this entry/, 'the forfeit door refuses the outage refund on a pair that proves nothing');
  } finally { await w.close(); }
});

// one round: a winner, and an entry both seats hold ENTRY_VOID by an outage; `fork` null (control) or 'stale' (one refused stale-head mark)
async function settles(fork) {
  const w = await lockRound();
  try {
    const won = await lockAndPlay(w, WINNER, { address: true });
    for (const d of [w.a, w.b]) voidOnFirstMark(w, d, (e) => e === toHex(won.eid));
    const out = await lockAndPlay(w, STUCK, fork ? { fork } : {});
    await closeRound(w);
    const got = await untilSettled(w, 30000);
    const claims = (w.port.settlements[0] ? w.port.settlements[0].claims : []).map((c) => (key(c.outpoint) === key(out.outpoint) ? 'VOIDED STAKE'
      : key(c.outpoint) === key(won.outpoint) ? 'WINNER STAKE' : 'fee'));
    return { fork, state: got.state, claims, payouts: w.port.payouts.size, noQuorum: [w.a, w.b].map((d) => d.round.noQuorum(out.eid)?.outcome || null),
      proven: [w.a, w.b].map((d) => d.round.provenEquivocation(w.rid, out.eid)), listed: [w.a, w.b].map((d) => listed(d, w, out.eid)) };
  } finally { await w.close(); }
}

test('a round with an outage ENTRY_VOID settles and pays its winner, whether or not that page sent one stale-head mark', async () => {
  const control = await settles(null);
  console.log('  FACTS (control):', JSON.stringify(control));
  assert.equal(control.state, 'ACCEPTED', 'control: the round with the same outage and no stale mark settles');
  assert.equal(control.claims.includes('VOIDED STAKE'), false, 'control');
  const stale = await settles('stale');
  console.log('  FACTS (stale):', JSON.stringify(stale));
  assert.deepEqual(stale.noQuorum, ['VOID', 'VOID'], 'control: both seats decided the entry VOID (§13C)');
  assert.equal(stale.state, 'ACCEPTED', 'one refused stale-head mark of an ENTRY_VOID entry froze the round: no settlement, the winner is not paid');
  assert.equal(stale.claims.includes('VOIDED STAKE'), false, 'the outage-voided stake was claimed into the pool');
});
