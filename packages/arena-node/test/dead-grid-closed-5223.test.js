// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND OF A DEAD GRID TAKES NO ENTRY (kanban #5223, found in #5222): the Up/Down v31 rounds of two dead grids - one with no publication in
// the seats' chain view, one published at or after its beacon block - were listed by every seat with entryOpen true, took paid orders, were
// never seated and went VOID. A paid round whose publication this seat's own view shows missing below its named beacon, or late (at or after
// it), can never be drawn here (roster.js publishedBelowBeacon, §5A.5): it is listed with entryOpen false and the reason, and POST /handout
// and POST /entry refuse it by name. A round whose beacon is not named yet (any other "not ok") is unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { LOSER } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { UPDOWN, UPDOWN_TERMS, UPDOWN_PERIOD_MS } from './plugins/updown/index.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { marketExpiryBlocks } from '../../arena-protocol/src/lock-expiry.js';
import { YES, NO } from '../../arena-protocol/src/order-book.js';

const b32 = (n) => new Uint8Array(32).fill(n);
// THE UP/DOWN MARKET OF THE INCIDENT, as updown-market.test.js stands it: its 15-minute clock, orders from its window's start
const P = Number(UPDOWN_PERIOD_MS);
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n };
const player = (n) => ({ ...LOSER, name: `d${n}`, key: b32(0x50 + n), worldSecret: b32(0) });

test('kanban #5223: a paid round of a dead grid (publication late or missing below its beacon) is not entryOpen and refuses handout and entry; a round whose beacon is not named yet is unchanged', async () => {
  const w = await lockRound({ n: 2, stakeMsat: 10_000n, round: ROUND, alignCloseMs: P, stakeExpiryFor: (c) => marketExpiryBlocks(c, UPDOWN_TERMS).blocks, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  const rid = toHex(w.rid);
  // what each seat's roster says of the round's publication: the test sets it, every other round asks the roster as before
  let said = null;
  for (const d of w.nodes) {
    const own = d.roster.publishedBelowBeacon.bind(d.roster);
    d.roster.publishedBelowBeacon = (r, c) => (said && toHex(r) === rid ? said : own(r, c));
  }
  let q = 0;
  const row = async () => { const b = await (await fetch(`http://127.0.0.1:${w.a.port}/rounds?next=${8 + q++}`)).json(); return b.rounds.find((x) => x.id === rid); };
  const facts = {};
  try {
    // inside the market's window: from entry_close - period on
    skipTo(Math.max(Number(w.c.committeeTimeMs), Number(w.c.entryCloseMs) - P) + 100);
    // 1. THE BEACON NOT NAMED YET (not decided): listed open, as before
    said = { ok: false, why: 'this node has no beacon for that round, so it cannot say who the census assigns' };
    const pending = await row();
    facts.pending = pending && { entryOpen: pending.entryOpen, entryRefused: pending.entryRefused };
    assert.ok(pending, 'the round is listed');
    assert.equal(pending.entryOpen, true, `a round whose beacon is not named yet stays open (${JSON.stringify({ phase: pending.phase, now: testNow(), committee: String(w.c.committeeTimeMs), close: pending.entryCloseMs })})`);
    assert.equal(pending.entryRefused, undefined);
    // 2. PUBLISHED AT OR AFTER ITS BEACON (late): closed in the listing, the reason with it; the page's handout refused before anything is locked
    said = { ok: false, late: true, why: `series ${rid.slice(0, 16)} was published at 166720, not below its beacon block 166718` };
    const late = await row();
    facts.late = late && { entryOpen: late.entryOpen, entryRefused: late.entryRefused };
    assert.equal(late.entryOpen, false, 'a round of a late grid is listed with entryOpen true');
    assert.match(late.entryRefused, /can never be seated: series .* not below its beacon block 166718/);
    const handout = await lockAndPlay(w, player(1), { lockFirst: false, noMarks: true, pick: YES, order: { price: 60000n } }).then(() => 'taken', (e) => e.message.split('\n')[0]);
    facts.handout = handout.slice(0, 220);
    assert.match(handout, /handout refused: that round can never be seated/);
    // 3. NO PUBLICATION BELOW ITS NAMED BEACON (missing): a lock-first client's handout is taken back for its shown lock, its entry refused by name
    said = { ok: false, missing: true, why: `this node's chain view holds no publication of series ${rid.slice(0, 16)}` };
    const missing = await row();
    facts.missing = missing && { entryOpen: missing.entryOpen };
    assert.equal(missing.entryOpen, false);
    const entry = await lockAndPlay(w, player(2), { noMarks: true, pick: NO, order: { price: 45000n } }).then(() => 'taken', (e) => e.message.split('\n')[0]);
    facts.entry = entry.slice(0, 220);
    assert.match(entry, /entry refused: that round can never be seated: this node's chain view holds no publication/);
    for (const d of w.nodes) assert.equal(d.round.entriesOf(w.rid).length, 0, 'an entry of a dead grid was stored');
    // 4. PUBLISHED BELOW ITS BEACON: open and entered as before
    said = { ok: true };
    const live = await row();
    assert.equal(live.entryOpen, true);
    assert.equal(live.entryRefused, undefined);
    await lockAndPlay(w, player(3), { noMarks: true, pick: YES, order: { price: 60000n } });
    facts.liveEntries = w.nodes.map((d) => d.round.entriesOf(w.rid).length);
    assert.deepEqual(facts.liveEntries, w.nodes.map(() => 1));
    console.log('  FACTS:', JSON.stringify(facts));
  } finally { await w.close(); }
});
