// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A JOIN WAITS A MOMENT FOR SILENT SEATS (kanban #7613): silence no longer lowers how many seats must agree on a round's fees, so a join meets
// "not enough seats yet" while some restart. The page asks again by itself, then says it in plain words; nothing is locked before.
// The step is the page's own (index.html), run here with a made-up clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = PAGE.indexOf('const feesKey = String(named.round.censusHeight);'), to = PAGE.indexOf('named.round.feeSet = fs.fees;', from);
assert.ok(from > 0 && to > from, 'index.html has no fee step in the join');
const step = new Function('window', 'ARENACLIENT', 'named', 'joinStep', 'console', 'Date', 'setTimeout', 'prepRound', 'thisJoin', 'refuse', 'givenUp', `return (async () => { ${PAGE.slice(from, to)} return fs; })();`);

const NOT_YET = { ok: false, why: 'only 4 of 5 nodes agree on the fees at height 900, and 5 must' }, FEES = { ok: true, checked: true, fees: { roundNodeBps: 400 } };
/** Joins with seats that agree on the `agreeAt`-th ask (each ask 3 s); the entry is open for `openMs`. `replacedAt`: another PLAY comes in that ask, -1: before the first. */
const join = async ({ agreeAt, openMs = 600000, replacedAt = 0, early = null, bound = false, committee = Promise.resolve({}), answer = FEES }) => {
  let now = 1000000, asks = 0; const start = now, stages = [], bounds = [];
  const mine = { cancelled: replacedAt < 0, set stage(s) { stages.push(s); } }, other = { stage: 'joining the other round' }, window = { ARENA_JOIN: mine, ARENA_FEES_FLY: new Map(early ? [['900', early]] : []) };
  const fs = await step(window, { bindsIdentity: () => bound, fetchFees: async (o) => { bounds.push(o.bound); now += 3000; if (asks + 1 === replacedAt) { mine.cancelled = true; window.ARENA_JOIN = other; } return ++asks >= agreeAt ? answer : NOT_YET; }, entryOpenUntilMs: () => start + openMs },
    { roundIdHex: 'aa', nodes: [], round: { censusHeight: 900 } }, (_, f) => f(), { log() {}, error() {} }, { now: () => now }, (f, ms) => { now += ms; queueMicrotask(f); }, () => ({ signer: committee }), mine, (why) => { window.ARENA_JOIN_REFUSED = why; }, () => mine.cancelled);
  return { fs, asks, tookMs: now - start, refused: window.ARENA_JOIN_REFUSED, kept: window.ARENA_FEES_KEPT.has('900'), stages, other, bounds };
};

test('seats that answer again within seconds: the join goes on by itself', async () => {
  const r = await join({ agreeAt: 3 });
  assert.deepEqual([r.fs, r.asks, r.refused, r.kept], [FEES, 3, undefined, true]);
  assert.equal(r.stages[0], 'waiting for more game servers to answer');
});

test('a round whose proofs are bound to the host asks for bound ones', async () => assert.deepEqual((await join({ agreeAt: 2, bound: true })).bounds, [true, true]));

test('fees agreed at once are asked for once', async () => assert.equal((await join({ agreeAt: 1 })).asks, 1));

test('seats that stay silent: the join ends within 40 s in plain words, nothing kept', async () => {
  const r = await join({ agreeAt: Infinity });
  assert.equal(r.refused, 'the round\'s nodes could not be read just now. Nothing was locked, your sats stay in your wallet. Please try again.');
  assert.ok(r.asks > 3 && r.tookMs <= 40000, `${r.asks} asks in ${r.tookMs} ms`);
  assert.equal(r.kept, false);
});

test('it is not asked again once the entry closes', async () => assert.equal((await join({ agreeAt: Infinity, openMs: 4000 })).asks, 1));

test('fees read without a checked census do not size a lock (kanban #7614)', async () => {
  const r = await join({ agreeAt: 1, answer: { ok: true, checked: false, fees: { roundNodeBps: 300 } } });
  assert.deepEqual([r.fs, r.kept], [undefined, false]);
  assert.match(r.refused, /^the round's nodes could not be read just now\. Nothing was locked/);
});

test('a committee that cannot be checked refuses the join with its own reason, and no fees are read (kanban #7614)', async () => {
  const committee = Promise.reject(new Error('that federation takes no new entries')); committee.catch(() => {});
  const r = await join({ agreeAt: 1, committee });
  assert.equal(r.refused, 'this round pays and its settlement committee could not be learned, so no stake could be dealt: that federation takes no new entries');
  assert.equal(r.asks, 0);
});

test('a join another PLAY took the place of asks no more, and leaves the new one alone', async () => {
  const r = await join({ agreeAt: Infinity, replacedAt: 2 });
  assert.deepEqual([r.fs, r.asks, r.refused, r.kept, r.other], [undefined, 2, undefined, false, { stage: 'joining the other round' }]);
});

test('fees another round of the same height reads are not waited for (kanban #7614)', async () => {
  assert.equal((await join({ agreeAt: 1, early: Object.assign(new Promise(() => {}), { roundIdHex: 'bb' }) })).asks, 1);
});

test('a replaced join whose committee check fails leaves no refusal on the new one (kanban #7614)', async () => {
  const committee = Promise.reject(new Error('no certificate')); committee.catch(() => {});
  assert.equal((await join({ agreeAt: 1, committee, replacedAt: -1 })).refused, undefined);
});
