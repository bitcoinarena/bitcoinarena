// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1486: the operator names the protocol an app's newly posted days are raised to (ARENA_DUTY_PROTOCOL_<APP>), and the day is
// raised only when the census at that version can draw its committee.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dutyProtocolFloor, gridProtocolOf } from '../src/duty-poster.js';

test('the floor is read per app, and only a version this build reads counts', () => {
  assert.deepEqual(dutyProtocolFloor({ ARENA_DUTY_PROTOCOL_RPS: '27' }, 'rps'), { version: 27, why: null });
  assert.deepEqual(dutyProtocolFloor({ ARENA_DUTY_PROTOCOL_RPS: '27' }, 'nextblock'), { version: null, why: null });
  assert.deepEqual(dutyProtocolFloor({}, 'rps'), { version: null, why: null });
  for (const bad of ['21', '32', '42', '99', 'x', '27.5']) {   // 21 and 32 were never versions, 42 is past 2.0's 41 (38 and 39 are read since #3680/#3612; kanban #3919; 41 since #3982)
    const f = dutyProtocolFloor({ ARENA_DUTY_PROTOCOL_UPDOWN: bad }, 'updown');
    assert.equal(f.version, null, bad);
    assert.match(f.why, /not a protocol version this build reads/);
  }
});

test('no floor, or a floor at or below the template: the version is the template\'s or the app\'s requirement, as before', async () => {
  const never = async () => { throw new Error('the census must not be read'); };
  assert.deepEqual(await gridProtocolOf({ templateVersion: 16, required: 2, floor: null, drawableAt: never }), { version: 16, raised: false, why: null });
  assert.deepEqual(await gridProtocolOf({ templateVersion: 16, required: 20, floor: null, drawableAt: never }), { version: 20, raised: false, why: null });
  assert.deepEqual(await gridProtocolOf({ templateVersion: 27, required: 2, floor: 16, drawableAt: never }), { version: 27, raised: false, why: null });
  assert.deepEqual(await gridProtocolOf({ templateVersion: undefined, required: 0, floor: null, drawableAt: never }), { version: 3, raised: false, why: null });
});

test('a floor above the template raises the day once its census draws the committee', async () => {
  const asked = [];
  const got = await gridProtocolOf({ templateVersion: 16, required: 2, floor: 27, drawableAt: async (v) => { asked.push(v); return { ok: true }; } });
  assert.deepEqual(got, { version: 27, raised: true, why: null });
  assert.deepEqual(asked, [27]);
});

test('a floor whose census draws nobody (adverts not yet speaking it) keeps the old version and says why', async () => {
  const empty = await gridProtocolOf({ templateVersion: 16, required: 2, floor: 27,
    drawableAt: async () => ({ ok: false, why: 'that census carries 0 game nodes' }) });
  assert.equal(empty.version, 16); assert.equal(empty.raised, false);
  assert.match(empty.why, /protocol 27 named, but its census draws no committee: that census carries 0 game nodes/);
  const threw = await gridProtocolOf({ templateVersion: 13, required: 2, floor: 27, drawableAt: async () => { throw new Error('no census at 160900'); } });
  assert.equal(threw.version, 13);
  assert.match(threw.why, /no census at 160900/);
});

// kanban #3921 (RULED 2026-11-28): 40 is written only when its nodes meet the census minimum AND hold 80 % of the bonded capital
import { capitalListing } from '../src/duty-poster.js';
const node = (sats, versions) => ({ bondSats: BigInt(sats), advert: { protocolVersions: versions } });
const ONE9 = [1, 27, 28, 29, 30, 31, 33, 35, 36, 37], TWO0 = [1, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 33, 34, 35, 36, 37, 40];

test('kanban #3921: the capital listing 40 - 60 % is short, 80 % is enough', () => {
  const sixty = [node(100, ONE9), node(100, ONE9), node(100, TWO0), node(100, TWO0), node(100, TWO0)];
  assert.equal(capitalListing(sixty, 40).ok, false); assert.equal(capitalListing(sixty, 40).bps, 6000);
  assert.match(capitalListing(sixty, 40).why, /60 % of the census's bonded capital, under 80 %/);
  const eighty = [node(100, ONE9), node(400, TWO0)];
  assert.equal(capitalListing(eighty, 40).ok, true); assert.equal(capitalListing(eighty, 40).bps, 8000);
  assert.equal(capitalListing([], 40).ok, false);
});

test("kanban #3921: floor 40 with 60 % listing it posts the day's own 33, with every node listing it posts 40", async () => {
  const sixty = [node(100, ONE9), node(100, ONE9), node(100, TWO0), node(100, TWO0), node(100, TWO0)];
  const all7 = [node(100, ONE9), node(100, ONE9), node(100, ONE9), node(100, ONE9), node(100, TWO0), node(100, TWO0), node(100, TWO0)];
  // drawable: at least 5 nodes listing v; the 1.9 nodes of this census speak up to 33 (an older 1.9 build)
  const older = all7.map((e, i) => (i < 4 ? node(100, ONE9.filter((v) => v <= 33)) : e));
  const drawableAt = (es) => async (v) => { const n = es.filter((e) => e.advert.protocolVersions.includes(v)).length; return n >= 5 ? { ok: true } : { ok: false, why: `${n} nodes` }; };
  const capitalAt = (es) => async (v) => capitalListing(es, v);
  const got = await gridProtocolOf({ templateVersion: 33, required: 2, floor: 40, drawableAt: drawableAt(older), capitalAt: capitalAt(older) });
  assert.equal(got.version, 33); assert.equal(got.raised, false); assert.match(got.why, /protocol 40 not written/);
  const got60 = await gridProtocolOf({ templateVersion: 33, required: 2, floor: 40, drawableAt: async () => ({ ok: true }), capitalAt: capitalAt(sixty) });
  assert.equal(got60.version, 33);   // the day keeps its own version
  // a carried 40 template with 60 %: the highest below 40 the whole capital lists (37; 34 the 1.9 nodes do not list)
  assert.equal((await gridProtocolOf({ templateVersion: 40, required: 2, floor: null, drawableAt: async () => ({ ok: true }), capitalAt: capitalAt(sixty) })).version, 37);
  const full = [node(100, TWO0), node(100, TWO0), node(100, TWO0), node(100, TWO0), node(100, TWO0)];
  assert.deepEqual(await gridProtocolOf({ templateVersion: 33, required: 2, floor: 40, drawableAt: drawableAt(full), capitalAt: capitalAt(full) }), { version: 40, raised: true, why: null });
  // a carried 40 template falls back too once the capital is short
  const back = await gridProtocolOf({ templateVersion: 40, required: 2, floor: null, drawableAt: drawableAt(older), capitalAt: capitalAt(older) });
  assert.equal(back.version, 33);
  // no capital reader: 40 is never written
  assert.equal((await gridProtocolOf({ templateVersion: 33, required: 2, floor: 40, drawableAt: async () => ({ ok: true }) })).version < 40, true);
});
