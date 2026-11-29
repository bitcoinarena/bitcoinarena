// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DUTY POSTS THE DAY ROUND (kanban #3990, ruling 12090 OPEN 1 and Q5): the duty poster posts the DAY shape of a manifest's duty template -
// one round a day per stake, starting at the day's start, its entry close and blockTicks as day-round.js rules them - by the duty order of the
// day (rank 1, then rank 2 a fallback later), the next day's round posted during the day before. A regtest devnet may run a shorter day D
// (dividing 86,400 s, at least 1,800 s); the duty's timeline scales with it, and the grid's own 45 min of lead needs a D of at least 3,600 s.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { DUTY_KIND } from '../../arena-protocol/src/manifest-info.js';
import { dayRoundOf, dayShapeOf, dayLengthFits } from '../../arena-protocol/src/day-round.js';
import { seriesLeadIsValid } from '../../arena-protocol/src/series.js';
import { dayContract, OPR_TEST_MANIFEST } from '../../arena-protocol/test/day-round-3990.test.js';
import * as guard from '../src/duty-guard.js';
import { templateFamilies } from '../src/duty-poster.js';

const SHAPE = dayShapeOf(OPR_TEST_MANIFEST);
const DEV = toHex(OPR_TEST_MANIFEST.gameDevPubkey);
const OPR = { id: 'ee'.repeat(32), name: OPR_TEST_MANIFEST.gameName, version: 1, dev: DEV, requiredProtocolVersion: 40, manifest: OPR_TEST_MANIFEST };
const census = (n, hosts) => Array.from({ length: n }, (_, i) => ({ pubkey: new Uint8Array(32).fill(0x10 + i), bondSats: 1_000_000n,
  roles: ['game', 'verify', 'settlement'], hostedGames: hosts.map(fromHex), advert: { protocolVersions: [27, 33, 40] } }));

test('#3990b the DAY shape is posted: picked from the newest listed version, its family marked a day', () => {
  assert.equal(SHAPE.kind, DUTY_KIND.DAY);
  const cat = new Map([[OPR.id, OPR]]);
  const tp = guard.pickTemplateVersion({ name: OPR.name, dev: DEV, catalog: cat, entries: census(10, [OPR.id]), contract: { networkId: NETWORK_ID_REGTEST } });
  assert.equal(tp.ok, true, tp.why);
  assert.equal(tp.shape.kind, DUTY_KIND.DAY);
  const fams = templateFamilies(cat);
  const f = [...fams.values()][0];
  assert.equal(f.kind, DUTY_KIND.DAY);
  assert.equal(f.item, `${[...fams.keys()][0]}-day`);
  const src = readFileSync(new URL('../src/duty-guard.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /which this poster does not post yet/);
});

test('#3990b the day round\'s shape and fields: one a day, the day long, its entry to round_end - (run + 2 x start deadline), free, blockTicks = runTicks', () => {
  for (const dayMs of [86400000, 3600000]) {
    const s = guard.templateShapeOf(SHAPE, { dayMs });
    assert.equal(s.periodMs, dayMs); assert.equal(s.perDay, 1); assert.equal(s.kind, DUTY_KIND.DAY);
    const f = guard.templateFieldsOf(OPR, SHAPE, { fromHex });
    assert.equal(f.ok, true, f.why);
    assert.equal(f.fields.blockTicks, SHAPE.runTicks); assert.equal(f.fields.stakeMsat, 0n);
    // the round the grid writes from it (start at a multiple of the day, entry close start + entryAfterStartMs) IS the day round at every seat
    const start = 1796083200000n + BigInt(dayMs) * 3n;
    const c = dayContract({ startMs: start, dayMs: BigInt(dayMs), entryCloseMs: start + BigInt(s.entryAfterStartMs) });
    const d = dayRoundOf(c, OPR_TEST_MANIFEST);
    assert.equal(d && d.ok, true, d && d.why);
    assert.equal(d.day.endMs, start + BigInt(dayMs));
    // and the grid of one round is a grid series every seat takes, its committee the clock's lead before it
    const clock = guard.dayClockOf(NETWORK_ID_REGTEST, dayMs).clock;
    const t = { ...c, committeeTimeMs: start - BigInt(clock.committeeLeadMs), seriesGrid: true, seriesPeriodMs: BigInt(dayMs), seriesCount: 1 };
    assert.equal(seriesLeadIsValid(t).ok, true, seriesLeadIsValid(t).why);
  }
});

test('#3990b the duty clock: the UTC day as it stands; a regtest day scaled; a day the grid lead does not fit refused by name', () => {
  const utc = guard.dayClockOf(NETWORK_ID_TESTNET4, 86400000);
  assert.deepEqual(utc.clock, { dayMs: 86400000, fallbackMs: 3600000, postByMs: 12 * 3600000, committeeLeadMs: 12 * 3600000, anchorBackMs: 3 * 3600000, pastCapStepMs: 180000 });
  const h = guard.dayClockOf(NETWORK_ID_REGTEST, 3600000);
  assert.equal(h.ok, true, h.why);
  assert.deepEqual(h.clock, { dayMs: 3600000, fallbackMs: 150000, postByMs: 600000, committeeLeadMs: 2760000, anchorBackMs: 450000, pastCapStepMs: 7500 });
  assert.equal(dayLengthFits(NETWORK_ID_REGTEST, 1800000n), true, 'Q5: a regtest day of 1,800 s is a day round');
  assert.equal(dayLengthFits(NETWORK_ID_REGTEST, 1200000n), false, 'Q5: not below 1,800 s');
  assert.match(guard.dayClockOf(NETWORK_ID_REGTEST, 1800000).why, /at least 3,600 s/);
  assert.match(guard.dayClockOf(NETWORK_ID_TESTNET4, 3600000).why, /UTC day's only/);
});

test('#3990b who posts when: rank 1 from the day\'s start, rank 2 a fallback later, nothing regular after the post-by; the UTC timeline unchanged', () => {
  const c = guard.dayClockOf(NETWORK_ID_REGTEST, 3600000).clock, slot = 500000, at = slot * 3600000;
  const due = (rank, t) => guard.dayDueCapped({ nowMs: at + t, slot, rank, posted: false, clock: c });
  assert.equal(due(0, 0), true); assert.equal(due(1, 149000), false); assert.equal(due(1, 150000), true); assert.equal(due(2, 300000), true);
  assert.equal(due(0, 600000), false, 'past the post-by: 4 min before the committee time');
  assert.equal(guard.dayDueCapped({ nowMs: at, slot, rank: 0, posted: true, clock: c }), false, 'posted: not again');
  // the next day's round exists before this one ends: its committee time is inside the posting day
  assert.ok((slot + 1) * 3600000 - c.committeeLeadMs > at + c.postByMs);
  // no clock: the UTC day exactly as before
  const u = 20000;
  assert.equal(guard.dayDueFromMs(u, 1), u * 86400000 + 3600000);
  assert.equal(guard.dayDueFromMs(u, 5), u * 86400000 + 2 * 3600000 + 3 * 180000);
  assert.equal(guard.dayDueCapped({ nowMs: u * 86400000 + 12 * 3600000, slot: u, rank: 0, posted: false }), false);
});
