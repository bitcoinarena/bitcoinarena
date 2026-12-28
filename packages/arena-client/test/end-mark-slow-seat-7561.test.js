// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7561 (a red run of the seven-seat model): the end mark went out again only once every seat had the whole run, so one slow seat kept it from four that were ready, past the 25 s in which it is taken.
// Each seat is given what it lacks on its own, and the mark as soon as it has it.
import { test } from 'node:test'; import assert from 'node:assert/strict';
import { Clock, World } from './seven-seats-sim.js';
import { decodeCheckpoint, checkpointId, splitSigned } from '../../arena-protocol/src/checkpoint.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
const { Client } = await import(process.env.NB_CLIENT || '../src/client.js');
const clock = new Clock(); clock.install(); const tab = new Map();
globalThis.sessionStorage = { getItem: (k) => tab.get(k) ?? null, setItem: (k, v) => tab.set(k, v), removeItem: (k) => tab.delete(k), key: (i) => [...tab.keys()][i], get length() { return tab.size; } };
const st = (t) => toHex(sha256(new TextEncoder().encode('st' + t)));
/** One run of `end` ticks. `lat`: ms one way to each seat; `dead`: seats that are gone; `atEnd(w, c)`: what happens as the core says the run is over. -> when each seat took the end mark, ms after the end. */
async function run(name, { lat = {}, dead = [], end = 1300, atEnd = null, silent = [] }) {
  tab.clear(); clock.q = []; const l = [10, 25, 40, 60, 80, 120, 150]; for (const [i, ms] of Object.entries(lat)) l[i] = ms;
  const w = new World(clock, { lat: l }), c = w.client(Client, 0), ends = new Set(), before = [], base = w.mark.bind(w); let over = 0;
  await Promise.all([c.connectFirst().catch(() => {}), clock.run(clock.t + 9000)]); w.start = clock.t; for (const i of dead) w.setSeat(i, 'down'); for (const i of silent) w.setSeat(i, 'silent');
  w.mark = (s, bytes) => { const k = decodeCheckpoint(splitSigned(bytes).body), a = base(s, bytes); if (k.tick === end) { ends.add(toHex(checkpointId(k))); if (typeof a === 'string' && /send the batches first|has not seen/.test(a)) before.push(s.i); } return a; };
  // as the built bridge does it: a tick recorded, then the core's word in the same moment, a drain each 6 ticks, a mark each 60: the last ticks go out with the end mark behind them
  c.setRound({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks });
  for (let seen = 1; seen <= end; seen++) { await clock.run(w.start + Math.ceil(seen * 50 / 3)); c.record([seen, 0, 0, 0, 0]); if (seen === end) { over = clock.t; c.coreWord({ state: 1, stateHash: st(seen), tick: seen }).catch(() => {}); if (atEnd) atEnd(w, c); break; }
    if (c.state !== 'ready') continue; if (seen % 6 === 0) { const d = c.drain(); if (d && d.catch) d.catch(() => {}); } if (seen % 60 === 0) { const m = c.markNow(st(seen), seen); if (m && m.catch) m.catch(() => {}); } }
  await clock.run(clock.t + 60000); const took = w.seats.map((s) => { const m = s.marks.find((x) => x.c.tick === end); return m ? Math.round(m.at - over) : null; });
  console.log(`  FACTS ${name}: the end mark at each seat, ms after the end: ${took.map((x) => x ?? '-').join(' ')} | ticks held ${w.seats.map((s) => s.next).join(' ')}`);
  assert.equal(ends.size, 1, 'one end mark, the same bytes'); assert.deepEqual(before.filter((i) => i), [], 'no other seat is asked for it before it has the inputs'); assert.equal(await w.fork(), null); assert.equal(w.batchFork(), null); c.close(); await clock.run(clock.t + 1000); return took;
}
const within = (took, ms) => took.filter((x) => x !== null && x <= ms).length;
test('#7561 one seat with a round trip of 2 s, or two: the end mark is at the ready seats at once', async () => {
  for (const [name, lat] of [['one seat, 2 s', { 6: 1000 }], ['two seats, 2 s and 3 s', { 5: 1000, 6: 1500 }], ['one seat, 6 s', { 6: 3000 }]]) { const took = await run(name, { lat }); assert.ok(within(took, 10000) >= 5, `${took}`); }
});
test('#7561 the home seat is the slow one: the others have the end mark at once', async () => { const took = await run('home seat, 2 s', { lat: { 0: 1000 } }); assert.ok(within(took.slice(1), 6000) >= 5, `${took}`); });
test('#7561 #6126 two seats dead, the home seat\'s socket gone at the end and its round trip 2 s: it is opened once and waited for, and is the fifth', async () => {
  const took = await run('home seat gone and slow, two dead', { lat: { 0: 1000 }, dead: [5, 6], atEnd: (w) => { for (const s of [...w.socks]) if (s.seat.i === 0) s.cut(); } }); assert.equal(within(took, 24000), 5, `${took}`);
});
test('#7561 one seat silent from the start: the end mark is at the six others at once', async () => { const took = await run('one silent', { silent: [6] }); assert.ok(within(took, 6000) >= 6, `${took}`); });
// runs that started on time and were lost before, from a table of 12 end ticks and round trips from 1 to 3 s: whether a run was among them hung on where its end fell between two marks
test('#7561 the runs of the table that were lost: the end mark is at five seats within the 25 s', async () => {
  for (const [ms, slow, ends] of [[1000, [6], [1560, 1980, 3240]], [625, [6], [2820]], [1500, [5, 6], [720, 1140, 2400]]]) for (const end of ends) { const took = await run(`${slow.length} with ${2 * ms} ms, end at ${end}`, { lat: Object.fromEntries(slow.map((i) => [i, ms])), end }); assert.ok(within(took, 24000) >= 5, `${end}: ${took}`); }
});
test('#7561 the home seat is gone at the end, for good, or its socket alone, with one more seat slow or dead: the five others have the end mark', async () => {
  for (const [name, o] of [['home seat gone, one slow', { lat: { 6: 1000 }, atEnd: (w) => w.setSeat(0, 'down') }], ['home seat gone, one dead', { dead: [6], atEnd: (w) => w.setSeat(0, 'down') }], ['home seat mute, one slow', { lat: { 6: 1000 }, atEnd: (w) => w.setSeat(0, 'silent') }],
    ['home socket closed, one slow', { lat: { 6: 1000 }, atEnd: (w) => { for (const s of [...w.socks]) if (s.seat.i === 0) s.cut(); } }]]) for (const end of [1300, 1560]) {
    const took = await run(`${name}, end at ${end}`, { ...o, end }); assert.ok(within(took.slice(1), 24000) >= 5, `${name} ${end}: ${took}`); }
});
