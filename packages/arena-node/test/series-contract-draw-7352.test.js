// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DRAW OF A ROUND IS ITS OWN CONTRACT'S (kanban #7352). A series round's id is H(series_id || i) and does not hash the contract, and a grid's rounds
// are opened hours after its beacon is out, so a posted copy (GET /served of one peer) can be drawn before this seat holds the round. What such a copy
// draws is kept under the copy's own bytes: the committee, the seed, the slash holds and the publication check of the held round are its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { seriesId, seriesRound, seriesRoundCheck } from '../../arena-protocol/src/series.js';
import { mergeServedRounds } from '../../arena-protocol/src/served-nodes.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { keyFor } from './curve.js';

import { LIAR, roundTrip, census, TEMPLATE, SHORT, chain, chainWith, REAL, RID, seat } from './series-draw-fixture.js';

const settle = (s) => { const p = s.roster.committeeFor(RID, 'settlement'); assert.equal(p.ok, true, p.why); return p.committee.map((e) => toHex(e.pubkey)); };
const bonded = new Set(census.entries.map((e) => toHex(e.pubkey)));

test('control: the genuine round of the grid draws seven settlement seats', () => {
  assert.equal(seriesRoundCheck(REAL, [TEMPLATE]).ok, true);
  const s = seat(); s.open(REAL);
  assert.equal(settle(s).length, 7);
});

test('control: a peer\'s /served copy with the genuine contract changes nothing', () => {
  const s = seat();
  mergeServedRounds([[], [{ roundId: RID, committee: [keyFor(LIAR)], finals: [], contract: encodeRoundContract(REAL) }]], { bonded, drawn: (rid, c) => s.roster.servedDraw(rid, c) });
  s.open(REAL);
  assert.equal(settle(s).length, 7);
});

test('a posted copy with other slots, drawn before the round is opened here, does not set the committee of the round', () => {
  const other = roundTrip({ ...REAL, gameVerifySlots: 2, settlementSlots: 2 });
  assert.equal(toHex(roundId(other)), toHex(RID), 'fixture: the altered contract has the genuine round id');
  assert.equal(seriesRoundCheck(other, [TEMPLATE]).ok, false, 'fixture: the series does not derive the altered contract');
  const want = (() => { const f = seat(); f.open(REAL); return settle(f); })();
  const s = seat();
  // server.js servedRoundsBetween: this seat's own record first, then one peer's answer, drawn by roster.servedDraw (drawnOfServed)
  mergeServedRounds([[], [{ roundId: RID, committee: [keyFor(LIAR)], finals: [], contract: encodeRoundContract(other) }]], { bonded, drawn: (rid, c) => s.roster.servedDraw(rid, c) });
  assert.equal(s.roster.committeeFor(RID, 'settlement', { posted: other }).committee.length, 2, 'the copy was drawn, on its own slots');
  s.open(REAL);
  assert.deepEqual(settle(s), want);
  const a = s.roster.assignSignerNodes(RID);
  assert.equal(a.ok, true, a.why);
  assert.deepEqual(a.signerNodes.map(toHex).sort(), [...want].sort(), 'the round is seated with its own seven');
  const kept = s.roster.committees.size;
  settle(s);
  assert.equal(s.roster.committees.size, kept, 'the held round\'s draw is kept, not made again on every ask');
});

test('a free copy of a paid round whose series was never published does not make the round drawable', () => {
  const bare = chainWith([]);                                    // no publication of the series in this chain
  const s = seat(bare), free = roundTrip({ ...REAL, stakeMsat: 0n });
  assert.equal(toHex(roundId(free)), toHex(RID));
  assert.equal(s.roster.committeeFor(RID, 'settlement', { posted: free }).ok, true, 'a free round needs no publication');
  s.open(REAL);
  const p = s.roster.committeeFor(RID, 'settlement');
  assert.equal(p.ok, false, 'the paid round was drawn on the answer kept for the free copy');
  assert.match(p.why, /holds no publication of series/);
});

// A RECORD OF LAYOUT 38 (kanban #7598): the draw is asked with the series' template, and a round counts only as the series derives it
const templates = new Map([TEMPLATE, SHORT].map((t) => [toHex(seriesId(t)), t]));
const template = (id) => templates.get(id) || null;
// a round the series does not derive: a certain no, so nobody is drawn. null is "cannot say", which leaves the reader's own copy standing (mergeServedRounds)
const NOBODY = { keys: new Set(), threshold: null };
const drawOf = (s, c, opts) => s.roster.servedDraw(roundId(c), encodeRoundContract(c), opts);
const ALTERED = roundTrip({ ...REAL, gameVerifySlots: 2, settlementSlots: 2 });
const PAST_SHORT = roundTrip({ ...seriesRound(SHORT, 99), roundIndex: 500 });   // index 500 of a series of 100
const PAST_END = roundTrip({ ...REAL, roundIndex: 5000 });

test('with the series\' template a round is drawn only as the series derives it (kanban #7598)', () => {
  for (const [name, c] of [['slots 7 to 2', ALTERED], ['index 500 of a series of 100', PAST_SHORT], ['index 5000', PAST_END]]) {
    assert.ok(drawOf(seat(), c).keys.size > 0, `control: the draw itself answers: ${name}`);
    assert.deepEqual(drawOf(seat(), c, { template }), NOBODY, name);
  }
  assert.equal(drawOf(seat(), REAL, { template: () => null }), null, 'a series nobody could read is not credited');
  const five = [500, 501, 502, 503, 504].map((i) => roundTrip(seriesRound(TEMPLATE, i)));
  const credited = five.map((c) => drawOf(seat(), c, { template })).filter(Boolean);
  assert.equal(credited.length, 5, '5 of 5 genuine rounds');
  assert.ok(credited.every((d) => d.threshold === drawOf(seat(), REAL).threshold && d.keys.size >= 7));
  const free = roundTrip({ ...TEMPLATE, seriesGrid: undefined, seriesPeriodMs: undefined, seriesCount: undefined, stakeMsat: 0n });
  assert.deepEqual(drawOf(seat(), free, { template: () => null }), drawOf(seat(), free), 'a round of no series: as before');
});

test('a seat that holds the round and one that does not credit the same, one altered copy among the answers (kanban #7598)', () => {
  const want = drawOf(seat(), REAL, { template });
  const held = seat(); held.open(REAL);
  assert.deepEqual(drawOf(held, REAL, { template }), want);
  assert.deepEqual(drawOf(held, ALTERED, { template }), NOBODY, 'held: its own copy does not stand in for the altered one');
  const other = seat(); other.open(ALTERED);
  assert.equal(drawOf(other, REAL, { template }), null, 'a seat holding another contract under that id credits nothing for it');
  const key = [...want.keys][0];
  const copy = (c) => ({ roundId: RID, committee: [fromHex(key)], finals: [], contract: encodeRoundContract(c) });
  const merged = (s) => mergeServedRounds([[], [copy(ALTERED)], [copy(REAL)]], { bonded, strict: true, drawn: (rid, c) => s.roster.servedDraw(rid, c, { template }) }).rounds;
  const holding = seat(); holding.open(REAL);
  assert.deepEqual(merged(holding), merged(seat()));
  assert.equal(merged(seat())[0].signersMin, want.threshold);
  // the reader's own altered copy counts for nobody either: only the genuine one of the other answer is credited
  const own = (list) => mergeServedRounds(list, { bonded, strict: true, drawn: (rid, c) => other.roster.servedDraw(rid, c, { template }) }).rounds;
  assert.deepEqual(own([[copy(ALTERED)], []]), [], 'its own altered copy is not credited');
  assert.equal(own([[copy(REAL)], []]).length, 1, 'control: an own copy it cannot judge still counts');
});
