// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6126: a paid run of 82 s with one interruption, by who is cut off and for how long; seven modelled seats and the real Client (seven-seats-sim.js). NB_CLIENT=<a built
// arena-client.js> runs the same table on a version's own library, and only prints there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Clock, run } from './seven-seats-sim.js';
const { Client } = process.env.NB_CLIENT ? createRequire(import.meta.url)(process.env.NB_CLIENT) : await import('../src/client.js');
const clock = new Clock(); clock.install(); const JUDGE = !process.env.NB_CLIENT, END = 4920, tab = new Map();
globalThis.sessionStorage = { getItem: (k) => tab.get(k) ?? null, setItem: (k, v) => tab.set(k, v), removeItem: (k) => tab.delete(k), key: (i) => [...tab.keys()][i], get length() { return tab.size; } };
/** The end of the client's own status line, which is a text: `FAILED ...`, `VOID ...`, or nothing. */
const endingOf = (status) => (/\b(VOID|FAILED|FORFEIT)\b.*$/s.exec(String(status)) || [''])[0].slice(0, 120);
/** One run, `from` ms after the start for `ms` (0: for good): the player's own seat goes `down` (its socket closes) or `silent`, or the player's own line is `cut` or `dead` (jammed). */
async function drop(what, ms, from) {
  tab.clear(); const [on, off] = ['cut', 'dead'].includes(what) ? [(w) => w.setLine(what), (w) => w.setLine('up')] : [(w) => w.setSeat(0, what), (w) => w.setSeat(0, 'up')];
  const { w, o } = await run(clock, Client, { end: END, events: (w) => [{ at: from, go: () => on(w) }, ...(ms ? [{ at: from + ms, go: () => off(w) }] : [])] });
  let carried = 0; for (let t = 60; t <= END; t += 60) if (w.holders(t).length >= 5) carried = t;
  return { final: o.final.length, carried, fork: o.fork, batchFork: o.batchFork, ending: endingOf(o.status) };
}
const NAMES = { down: 'the own seat\'s socket closes', silent: 'the own seat falls silent', cut: 'the player\'s line is cut', dead: 'the player\'s line jams' };
for (const what of ['down', 'silent', 'cut', 'dead']) for (const ms of [500, 4000, 20000, 30000, 120000, 0]) test(`#6126 ${NAMES[what]} ${ms ? `for ${ms / 1000} s` : 'for good'}`, async () => {
  const seat = what === 'down' || what === 'silent', out = [];
  for (const from of [3000, 30000, 60000]) out.push([from, await drop(what, ms, from)]);
  console.log(`  FACTS ${what} ${ms || 'for good'}: ${out.map(([from, x]) => `from ${from / 1000} s: last mark at ${x.final} seats, carried to ${x.carried}${x.fork || x.batchFork ? ' DOUBLE' : ''}${x.ending ? ` (${x.ending})` : ''}`).join(' | ')}`);
  if (!JUDGE) return;
  for (const [from, x] of out) {
    assert.equal(x.fork, null, `from ${from}: two marks in one place`); assert.equal(x.batchFork, null, `from ${from}: two batches in one place`);
    if (seat || (ms && ms <= 20000)) assert.ok(x.final >= 5, `from ${from}: the last mark at ${x.final} seats`);   // six other seats carry it, or the line is back before a mark is 1,500 ticks late
    else assert.ok(x.carried >= Math.floor((from * 3 / 50 - 120) / 60) * 60, `from ${from}: carried to ${x.carried}`);   // what was carried before the cut stays carried
  }
});

// WOULD A SEAT THAT ANSWERS A RECONNECTING RUN'S TRANSCRIPT LATER SPARE A VERSION WHOSE CLIENT COUNTS WHILE A BATCH IS OUT (v15)? The own seat's socket closes and opens again
// at once, at 24 moments of a slot; by the seat's delay, how many runs end badly
for (const after of [0, 200, 400, 800]) test(`#6126 the socket closes and opens again at once, the seat answers GET /transcript after ${after} ms`, async () => {
  let bad = 0; const words = new Set();
  for (let k = 0; k < 24; k++) {
    tab.clear(); const { o } = await run(clock, Client, { end: 1800, world: { transcriptAfter: after }, events: (w) => [{ at: 9000 + k * 5, go: () => { for (const x of [...w.socks]) if (x.seat.i === 0) x.cut(); } }] });
    if (o.final.length < 5 || o.fork || o.batchFork) { bad++; words.add(endingOf(o.status) || 'the last mark at fewer than five seats'); }
  }
  console.log(`  FACTS closed for a moment, transcript after ${after} ms: ${bad} of 24 runs end badly${words.size ? `: ${[...words].join(' / ')}` : ''}`);
  if (JUDGE) assert.equal(bad, 0);
});

// THE CASES A CRITIC FOUND BY READING, first printed, not judged: only two marks or two batches in one place are a red here. A seat counts from the round's start, so a run that is
// already behind has less than 25 s for a drop
/** `behind`: ms the round's clock is ahead of the run from the first tick on; `mute`: the line comes back and the old sockets stay open and mute. */
async function hard(what, ms, from, { behind = 0, mute = false } = {}) {
  tab.clear(); const line = what === 'cut' || what === 'dead';
  const { w, o } = await run(clock, Client, { end: END, setup: (x) => { const now = x.nowTick.bind(x); x.nowTick = () => { x.start -= behind; try { return now(); } finally { x.start += behind; } }; },
    events: (x) => [{ at: from, go: () => (line ? x.setLine(what) : x.setSeat(0, what)) }, { at: from + ms, go: () => (mute ? x.backMute() : line ? x.setLine('up') : x.setSeat(0, 'up')) }] });
  let carried = 0; for (let t = 60; t <= END; t += 60) if (w.holders(t).length >= 5) carried = t;
  return { from, final: o.final.length, carried, fork: o.fork, batchFork: o.batchFork, ending: endingOf(o.status) };
}
const say = (name, out) => {
  console.log(`  FACTS ${name}: ${out.map((x) => `from ${x.from / 1000} s: last mark at ${x.final} seats, carried to ${x.carried}${x.fork || x.batchFork ? ' DOUBLE' : ''}${x.ending ? ` (${x.ending})` : ''}`).join(' | ')}`);
  if (JUDGE) for (const x of out) { assert.equal(x.fork, null); assert.equal(x.batchFork, null); }
};
for (const behind of [0, 5000, 10000, 14000]) for (const what of ['down', 'cut', 'dead']) test(`#6126 the run is ${behind / 1000} s behind the round's clock, then ${NAMES[what]} for 2, 5, 11 and 20 s`, async () => {
  for (const ms of [2000, 5000, 11000, 20000]) say(`${behind / 1000} s behind, ${what} ${ms}`, [await hard(what, ms, 30000, { behind })]);
});
for (const behind of [0, 10000]) test(`#6126 the line is back and the old sockets are mute, the run ${behind / 1000} s behind`, async () => {
  for (const ms of [2000, 5000, 11000, 20000]) say(`mute after ${ms}, ${behind / 1000} s behind`, [await hard('dead', ms, 30000, { behind, mute: true })]);
});
for (const what of ['down', 'silent', 'cut', 'dead']) test(`#6126 ${NAMES[what]} over the end of the run`, async () => {
  for (const ms of [4000, 10000, 20000]) say(`over the end, ${what} ${ms}`, [await hard(what, ms, 75000), await hard(what, ms, 80000)]);
});
