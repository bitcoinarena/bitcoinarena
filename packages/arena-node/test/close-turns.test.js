// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHEN A CLOSE THAT THREW RUNS AGAIN (kanban #6116), on a simulated clock: a day of rounds that never close and rounds that close once their fault is
// over. A round that would close now was closed by 2.0 on its watch's next pass, 2 s later in the objection window and up to 60 s later past it; here
// it is at most 60 s later than that. close-fails.test.js has the closes of a real seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { closesRunAgain } from '../src/server.js';

const S = 1000, MIN = 60 * S, HOUR = 60 * MIN;
const LOCKED = 'database is locked', BROKEN = 'the replay of 4f2a9c did not end after 81 ticks';
const lockedUntil = (ms) => (now) => (now < ms ? LOCKED : null);
const always = (message) => () => message;
const many = (n, round) => Array.from({ length: n }, (_, i) => round(i));

/** The clock from 0, and the closes run again on it. A round is `{ at, fault(now) }`: its first close runs at `at`, `fault` says what a close throws. */
function world(t, knobs = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setImmediate', 'Date'], now: 0 });
  const lines = [], failedAt = [];
  let wakes = 0;
  const { setTimeout: set } = globalThis;
  globalThis.setTimeout = (fn, ms) => set(() => { wakes++; fn(); }, ms);
  t.after(() => { globalThis.setTimeout = set; });
  const again = closesRunAgain(knobs, (line) => lines.push(line));
  const close = (r) => {
    r.tries = (r.tries ?? 0) + 1;
    const message = r.fault(Date.now(), r);
    if (message === null) { r.closedAt = Date.now(); again.returned(r); return; }
    failedAt.push(Date.now());
    r.left = !again.failed(r, new Error(message), { name: r.name ?? 'round', run: () => close(r), stays: r.stays });
  };
  let waiting = [];
  return {
    again, lines, close,
    add(...rounds) { waiting.push(...rounds); },
    to(ms) {
      while (Date.now() < ms) {
        const now = Date.now(), due = waiting.filter((r) => (r.at ?? 0) <= now);
        waiting = waiting.filter((r) => !due.includes(r));
        due.forEach(close);
        t.mock.timers.tick(500);
      }
    },
    failed: (from, to) => failedAt.filter((ms) => ms >= from && ms < to).length,
    get wakes() { return wakes; },
  };
}
const slowest = (rounds, healedMs) => Math.max(...rounds.map((r) => (r.closedAt ?? Infinity) - healedMs)) / S;

test('a round whose fault is over closes within a minute of its next pass, beside 43 that never close', (t) => {
  const w = world(t);
  const at = [0, 3 * S, 2 * HOUR], healed = [];
  w.add(...many(43, () => ({ fault: always(BROKEN) })));
  for (const from of at) for (const length of [1 * S, 5 * S, 61 * S, 5 * MIN, 9 * MIN]) healed.push([from + length, { at: from, fault: lockedUntil(from + length) }]);
  // each alone with the 43, not helped by another's return
  for (const [ms, r] of healed) r.fault = ((n) => (now) => (now < ms ? `peer ${'abcdefghijklmnop'[n]} said no` : null))(healed.findIndex((x) => x[1] === r));
  w.add(...healed.map(([, r]) => r));
  w.to(3 * HOUR);
  const waits = healed.map(([ms, r]) => (r.closedAt - ms) / S);
  assert.ok(waits.every((s) => s <= 62), `waited ${waits} s`);
});

test('a round that throws what 43 older ones always throw goes before them', (t) => {
  const w = world(t);
  w.add(...many(43, () => ({ fault: always(LOCKED) })));
  const good = { at: 6 * HOUR, fault: lockedUntil(6 * HOUR + 5 * MIN) };
  w.add(good);
  w.to(7 * HOUR);
  assert.ok(slowest([good], 6 * HOUR + 5 * MIN) <= 62, `waited ${slowest([good], 6 * HOUR + 5 * MIN)} s`);
});

test('an old round is not kept behind a new one that never closes', (t) => {
  const w = world(t);
  const good = { fault: lockedUntil(20 * HOUR + 11 * MIN) };
  w.add(good, { at: 20 * HOUR, fault: always(LOCKED) });
  w.to(21 * HOUR);
  assert.ok(slowest([good], 20 * HOUR + 11 * MIN) <= 122, `waited ${slowest([good], 20 * HOUR + 11 * MIN)} s`);
});

test('1,000 rounds behind a store locked for five minutes close within a minute of its end, 43 broken ones among them', (t) => {
  const w = world(t);
  const good = many(1000, () => ({ fault: lockedUntil(5 * MIN) }));
  const bad = many(43, () => ({ fault: (now) => (now < 5 * MIN ? LOCKED : BROKEN) }));
  w.add(...bad, ...good);
  w.to(5 * MIN);
  assert.equal(w.failed(0, 5 * MIN), 2 * 1043 + 4, 'two tries each, then one a minute');
  w.to(10 * MIN);
  assert.ok(slowest(good, 5 * MIN) <= 62, `waited ${slowest(good, 5 * MIN)} s`);
});

test('a store locked for half an hour, 43 broken rounds among 1,000: two minutes', (t) => {
  const w = world(t);
  const good = many(1000, () => ({ at: HOUR, fault: lockedUntil(90 * MIN) }));
  w.add(...many(43, () => ({ fault: (now) => (now >= HOUR && now < 90 * MIN ? LOCKED : BROKEN) })), ...good);
  w.to(2 * HOUR);
  assert.ok(slowest(good, 90 * MIN) <= 120, `waited ${slowest(good, 90 * MIN)} s`);
});

test('one lock of any length, a few good rounds beside 43 that were broken before it', (t) => {
  const slow = [];
  for (const brokenAt of [0, 55 * MIN]) for (const goods of [1, 5, 50, 1000]) for (const minutes of [5, 11, 20, 30, 45, 59, 61, 90, 180]) {
    const w = world(t), to = HOUR + minutes * MIN;
    const good = many(goods, () => ({ at: HOUR, fault: lockedUntil(to) }));
    w.add(...many(43, () => ({ at: brokenAt, fault: (now) => (now >= HOUR && now < to ? LOCKED : BROKEN) })), ...good);
    w.to(to + 2 * MIN);
    if (!(slowest(good, to) <= 62)) slow.push(`${goods} good, broken at ${brokenAt / MIN} min, locked for ${minutes} min: ${slowest(good, to)} s`);
    w.again.stop();
    t.mock.timers.reset();
  }
  assert.deepEqual(slow, []);
});

test('a round that came to an error from another one is not kept behind those that always throw it', (t) => {
  const w = world(t);
  const healed = 5 * HOUR;
  const good = { fault: (now, r) => (r.tries === 1 ? 'peer said no' : lockedUntil(healed)(now)) };
  w.add(...many(43, () => ({ fault: always(LOCKED) })), good);
  w.to(8 * HOUR);
  assert.ok(slowest([good], healed) <= 62 * 60, `waited ${slowest([good], healed)} s`);
});

test('rounds that never close cost about 60 failing closes an hour, all together, and a wake for each', (t) => {
  const got = {};
  for (const n of [43, 1000]) {
    const w = world(t);
    w.add(...many(n, (i) => ({ fault: always(`${BROKEN}, round ${i}`) })));   // one fault, a number of its own in each message
    w.to(HOUR);
    const wakes = w.wakes;
    w.to(5 * HOUR);
    got[n] = { first5: w.failed(0, 5 * MIN), hours: [1, 2, 3, 4].map((h) => w.failed(h * HOUR, (h + 1) * HOUR)), wakes: Math.ceil((w.wakes - wakes) / 4) };
    w.again.stop();
    t.mock.timers.reset();
  }
  console.log(JSON.stringify(got));
  for (const [n, g] of Object.entries(got)) {
    assert.equal(g.first5, 2 * n + 4);
    assert.ok(g.hours.every((x) => x <= 61) && g.wakes <= 125, JSON.stringify(g));
  }
});

test('43 rounds that each throw an error of their own share the minute after ten minutes', (t) => {
  const w = world(t);
  w.add(...many(43, (i) => ({ fault: always(`broken ${String.fromCharCode(0x3b1 + i)}`) })));
  w.to(5 * HOUR);
  const hours = [0, 1, 2, 3, 4].map((h) => w.failed(h * HOUR, (h + 1) * HOUR));
  console.log(JSON.stringify(hours));
  assert.ok(hours.slice(1).every((x) => x <= 90 && x >= 40), `${hours}`);
});

test('43 rounds that throw two errors in turn let the others through once an hour each', (t) => {
  const w = world(t);
  w.add(...many(43, () => ({ fault: (_, r) => (r.tries % 2 ? LOCKED : BROKEN) })));
  w.to(5 * HOUR);
  const hours = [1, 2, 3, 4].map((h) => w.failed(h * HOUR, (h + 1) * HOUR));
  console.log(JSON.stringify(hours));
  assert.ok(hours.every((x) => x <= 60 + 2 * 43), `${hours}`);
});

test('a close that takes longer than the turn is followed by a pause', (t) => {
  const w = world(t);
  let running = 0, most = 0, tries = 0;
  const key = {}, run = () => {
    tries++; most = Math.max(most, ++running);
    setTimeout(() => { running--; w.again.failed(key, new Error(BROKEN), { name: 'slow', run }); }, 90 * S);
  };
  run();
  w.to(HOUR);
  assert.equal(most, 1);
  assert.ok(tries <= HOUR / (150 * S) + 2, `${tries} closes of 90 s in an hour`);
});

test('a close that never ends holds up no other', (t) => {
  const w = world(t);
  const good = { fault: lockedUntil(4 * MIN) };
  let hangs = 0;
  const run = () => { hangs++; };
  w.add(good);
  for (const key of ['a', 'b']) for (let i = 0; i < 2; i++) w.again.failed(key, new Error(LOCKED), { name: key, run });
  w.to(8 * MIN);
  assert.equal(hangs, 2);
  assert.ok(slowest([good], 4 * MIN) <= 62, `waited ${slowest([good], 4 * MIN)} s`);
});

test('what a close does when it throws or returns never runs another close inside it', (t) => {
  const w = world(t);
  let inside = false, nested = 0;
  const run = () => { if (inside) nested++; };
  const opts = { name: 'r', run };
  for (const key of ['a', 'b', 'c']) for (let i = 0; i < 2; i++) w.again.failed(key, new Error(LOCKED), opts);
  inside = true;
  w.again.failed('a', new Error(BROKEN), opts);
  w.again.returned('b');
  inside = false;
  assert.equal(nested, 0);
});

test('a second close that came to its watch says nothing for the others when its watch threw the same', (t) => {
  const w = world(t);
  let ran = 0;
  const opts = { name: 'r', run: () => { ran++; } };
  for (const key of ['a', 'b', 'c']) for (let i = 0; i < 2; i++) w.again.failed(key, new Error(LOCKED), opts);
  w.again.returned('a', new Error(LOCKED));
  w.to(1 * S);
  assert.equal(ran, 0);
  w.again.returned('b', new Error(BROKEN));
  w.to(2 * S);
  assert.equal(ran, 1);
});

test('the log says when the next one runs', (t) => {
  const w = world(t);
  w.add(...many(3, (i) => ({ name: `r${i}`, fault: always(BROKEN) })));
  w.to(3 * S);
  assert.deepEqual(w.lines.slice(2, 4), [`[verify] r2 the close failed: ${BROKEN} - again in 2 s`, `[verify] r0 the close failed: ${BROKEN} - try 2; 1 wait on this error, the next runs in 60 s`]);
  assert.match(w.lines.at(-1), /try 2; 3 wait on this error, the next runs in 60 s$/);
});

test('a day: the round is left to the next start, a watch that stood goes on, and another wait of the round is its own', (t) => {
  const w = world(t);
  const left = { name: 'left', fault: always(BROKEN) }, stays = { name: 'stays', fault: always(BROKEN), stays: true };
  const late = { name: 'left', at: 23 * HOUR, fault: always(BROKEN) };   // the same round's second close
  w.add(left, stays, late);
  w.to(25 * HOUR);
  assert.deepEqual([left.left, stays.left, late.left], [true, false, false]);
  assert.equal(w.lines.filter((l) => l.endsWith('left to the next start')).length, 1);
  const had = [left.tries, stays.tries, late.tries];
  w.to(26 * HOUR);
  assert.equal(left.tries, had[0]);
  assert.ok(stays.tries > had[1] && late.tries > had[2], 'both go on');
});

test('a stopped server runs none', (t) => {
  const w = world(t);
  const r = { fault: always(BROKEN) };
  w.add(r);
  w.to(10 * S);
  assert.equal(w.again.waits(r), true);
  w.again.stop();
  w.to(10 * MIN);
  assert.equal(r.tries, 2);
  assert.equal(w.again.failed({}, new Error(LOCKED), { name: 'late', run: () => assert.fail('ran') }), true);   // one that was running
  w.to(20 * MIN);
});
