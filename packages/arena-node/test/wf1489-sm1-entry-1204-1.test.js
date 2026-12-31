// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 sm1-find-entry 1204-1 (state machine audit 2026-12-04, entry): #4079'S GUARD IS HEAD-TO-HEAD ONLY - A POOL PICK'S LOCK A PEER
// VERIFIED BEFORE THE CLOSE IS KEPT AS REFUSED AT THE SEAT THAT MISSED IT.
// A pool pick's entry reached both seats, its locks only seat a (the page said "placed" after one seat, #1790); seat a's hand-on reached nobody
// (seat b down / a restart lost it). Seat b's repair is pullPickLocks -> takeEntryParts at its close (or a resume). Past entry close +
// unenteredGraceMs, POST /refused-lock at seat b - posted by the page's lookOwed or any stranger, every field public - keeps the very lock
// as refused (the entry holds no lock there, its stake is unseen; #4079's peer ask runs only on headToHeadRound). returnedHere (#1639)
// then refuses seat b's pull: seat a counts the pick, seat b does not, and the lock is CLAIMING-capable at a and RETURNING-capable at b.
// Invariant: a lock one seat verified for an entry before the close, of an entry every seat holds, is settled with the round at every seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow, closePickRound } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { lockFieldsToJson } from '../src/stake-lock-signer-node.js';
import { MARKET } from './plugins/market/index.js';
import { post, enter, handBack } from './refused-lock-fixture.js';

const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const STAKE = 1_000_000n;
const ROUND = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 60000n };

const player = (n) => ({ ...LOSER, name: `p${n}`, key: b32(0x40 + n), worldSecret: b32(0) });




async function run({ postRefused, noteFirst = false }) {
  let refusing = null;
  const w = await lockRound({ n: 3, stakeMsat: STAKE, round: ROUND, endMs: testNow() + 900000,
    serveOpts: { refusedFor: () => refusing, plugins: [NEXTBLOCK, MARKET.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  try {
    const [s0, s1, s2] = w.nodes;
    await lockAndPlay(w, player(0), { noMarks: true, pick: 0 });
    await lockAndPlay(w, player(1), { noMarks: true, pick: 1 });
    const peers = [s0.verifier.peers, s1.verifier.peers];
    s0.verifier.peers = ['http://127.0.0.1:1']; s1.verifier.peers = ['http://127.0.0.1:1'];   // the hand-on reaches nobody (seat 2 down a moment)
    const late = await lockAndPlay(w, player(2), { noMarks: true, pick: 0, only: [0, 1], ...(noteFirst ? { unreached: [2] } : {}) });
    if (noteFirst) {   // the stake lock is kept at seat 2 as a refused one before the pick reaches it (kanban #7819)
      assert.equal((await post(s2, '/handout', late.handoutBytes))[0], 201); refusing = 'test: refused'; const kept = await handBack(s2, w, late.outpoint, late.fields); refusing = null; assert.equal(kept[0], 201, kept[1]);
      const got = await enter(s2, late.entry, late.session); assert.equal(got[0], 201, got[1]);
    }
    await wait(2000);
    assert.ok(s0.round.stakeSeen(late.eid) && s1.round.stakeSeen(late.eid), 'precondition: seats 0 and 1 verified the pick\'s locks before the close');
    assert.equal(!!s2.round.stakeSeen(late.eid), false, 'precondition: the hand-on was cut');
    [s0.verifier.peers, s1.verifier.peers] = peers;
    // past the entry close + the unentered grace (120 s), before seat 2's close repair ran (seat 2 down across the close, resumed now)
    skipTo(Number(w.c.entryCloseMs) + 120000 + 500);
    const op = `${toHex(late.outpoint.txid)}:${late.outpoint.outIdx}`;
    let ret = null, retText = '';
    if (postRefused) {
      ret = await fetch(`http://127.0.0.1:${s2.port}/refused-lock?round=${toHex(w.rid)}`,
        { method: 'POST', body: JSON.stringify({ outpoint: op, fields: lockFieldsToJson(late.fields) }) });
      retText = (await ret.text()).slice(0, 200);
    }
    await closePickRound(w);
    const facts = { postRefused, refusedLock: ret && [ret.status, retText], seen: w.nodes.map((d) => !!d.round.stakeSeen(late.eid)),
      keptAsRefusedAt2: !!(s2.round.refusedLockAt && s2.round.refusedLockAt(op)) };
    console.log('  FACTS sm1-entry-1204-1:', JSON.stringify(facts));
    return facts;
  } finally { await w.close(); }
}

test('#1489 sm1-entry-1204-1 control: with no return-door post, seat 2 pulls the pick\'s locks from its two peers at its close', { timeout: 150000 }, async () => {
  const f = await run({ postRefused: false });
  assert.deepEqual(f.seen, [true, true, true], JSON.stringify(f));
});

test('#1489 sm1-entry-1204-1 a pool pick\'s lock two seats verified before the close is not kept as refused at the third after the grace', { timeout: 150000 }, async () => {
  const f = await run({ postRefused: true });
  assert.notEqual(f.refusedLock[0], 201, `seat 2 kept a lock two peers verified before the close as a refused-round lock: ${JSON.stringify(f)}`);
  assert.deepEqual(f.seen, [true, true, true], `the seats hold different stakes for the pick: ${JSON.stringify(f)}`);
});
test('#7819: at seat 2 the stake lock was kept as refused before the pick came: the note keeps nothing out, and seat 2 takes the locks from its two peers at its close', { timeout: 150000 }, async () => {
  const f = await run({ postRefused: false, noteFirst: true });
  assert.equal(f.keptAsRefusedAt2, true); assert.deepEqual(f.seen, [true, true, true], JSON.stringify(f));
});
