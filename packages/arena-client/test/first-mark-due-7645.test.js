// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7645 (live round f5825a85): with three seats still around the start each try of the first mark waited 10 s, was sent to nobody, and the next one had its own tick: 60, 720, 1380, and past 900 it is FORFEIT.
// Now each due mark up to 900 is kept unsigned until five seats hold one; the newest of those is signed and sent, never to fewer. A seat that takes a mark past the start deadline while its first mark is at fewer than
// five seats voids the entry (entry-void.js): the model does so too. NB_CLIENT: another client, NB_TABLE: the cases are printed and only the double marks are asserted, to set two clients side by side.
import { test } from 'node:test'; import assert from 'node:assert/strict';
import { Clock, World } from './seven-seats-sim.js';
import { decodeCheckpoint, checkpointId, splitSigned } from '../../arena-protocol/src/checkpoint.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
const { Client } = await import(process.env.NB_CLIENT || '../src/client.js'), TABLE = !!process.env.NB_TABLE;
let slow = null; const clock = new Clock(); clock.install(); const tab = new Map(), st = (t) => toHex(sha256(new TextEncoder().encode('st' + t)));
globalThis.sessionStorage = { getItem: (k) => tab.get(k) ?? null, setItem: (k, v) => tab.set(k, v), removeItem: (k) => tab.delete(k), key: (i) => [...tab.keys()][i], get length() { return tab.size; } };
const DOOR = 'error FORFEIT: this signer node signed the entry FORFEIT at the door: no first mark came before its start window passed';
/**
 * One run of `end` ticks whose first tick is due `s0` ms after the round's start. `still`: { seat: [[from, to], ...] } ms after the start in which that seat stands still, its frames waiting. `line`: [from, to] the player's line is
 * cut. `reload`: the page is loaded again then. `liar`: a seat that takes no input. The door as the seats have it: 20 s after the start a seat that holds no first mark, awake for 3 s, signs FORFEIT unless another one holds it.
 */
async function run(name, { s0 = 200, end = 3600, still = {}, line = null, reload = null, liar = null, setup = null } = {}) {
  tab.clear(); clock.q = []; const w = slow = new World(clock, { lat: [10, 25, 40, 60, 80, 120, 150] }), shown = new Map(), awake = Array(7).fill(-1e9), voids = new Set(), frames = { marks: 0, all: 0 }, T = clock.t + 12000, ms = () => clock.t - T;
  w.start = T; const mark = w.mark.bind(w), batch = w.batch.bind(w); let c = w.client(Client, 0);
  w.mark = (s, bytes) => { frames.marks++; const k = decodeCheckpoint(splitSigned(bytes).body), first = k.previousHash.every((x) => x === 0); if (first) shown.set(toHex(checkpointId(k)), k.tick);
    if (first && !s.marks.length && ms() >= 20000 && ms() - awake[s.i] >= 3000 && !w.seats.some((x) => x.marks.length)) return DOOR; const a = mark(s, bytes); if (typeof a !== 'string' && k.tick > 900 && !first && w.seats.filter((x) => x.marks.length).length < 5) voids.add(s.i); return a; };
  w.batch = (s, bytes) => { frames.all++; return s.i === liar ? 'error the batch is not to my liking' : batch(s, bytes); };
  for (const [i, spans] of Object.entries(still)) for (const [from, to] of spans) { clock.at(12000 + from, () => w.setSeat(Number(i), 'silent')); clock.at(12000 + to, () => { w.setSeat(Number(i), 'up'); awake[i] = ms(); }); }
  if (line) { clock.at(12000 + line[0], () => w.setLine('cut')); clock.at(12000 + line[1], () => w.setLine('up')); }
  const open = async (x) => { x.opened = { startTimeMs: BigInt(T) }; if (setup) setup(x); await x.connectFirst().catch(() => {}); };
  open(c).then(() => {}); await clock.run(T + Math.min(s0, 0)); c.setRound({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks }); let seen = 0, over = null; const at = (t) => T + s0 + Math.ceil(t * 50 / 3);
  while (seen < end) { await clock.run(at(seen + 1));
    if (reload !== null && ms() >= reload) { reload = null; c.close(); const n = w.client(Client, 0); let got = null; open(n).then(() => n.resumeAfterReload({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks })).then((x) => { got = x; }, (e) => { got = e; });
      for (const stop = clock.t + 30000; !got && clock.t < stop;) await clock.run(clock.t + 100); if (!got || got.nextTick === undefined) { over = `not taken back: ${got && got.message}`; break; } c = n; seen = got.nextTick; }
    c.record([seen + 1, 0, 0, 0, 0]); seen++; if (seen === end) { c.coreWord({ state: 1, stateHash: st(seen), tick: seen }).catch(() => {}); break; }
    if (c.state !== 'ready') continue; if (seen % 6 === 0) { const d = c.drain(); if (d && d.catch) d.catch(() => {}); } if (seen % 60 === 0) { const m = c.markNow(st(seen), seen); if (m && m.catch) m.catch(() => {}); } }
  await clock.run(clock.t + 50000); const o = { firsts: [...shown.values()], held: w.holders(end).filter((i) => !voids.has(i)).length, voids: voids.size, first: w.seats.filter((s) => s.marks.length).length, frames, over }, fork = await w.fork();
  console.log(`CASE ${name} | ${o.held >= 5 ? 'counts' : 'LOST'} | first ${o.firsts.join('+') || '-'} at ${o.first} seats, end at ${o.held}, ${frames.marks} mark frames${voids.size ? `, ${voids.size} VOID` : ''}${over ? `, ${over}` : ''}`); c.close(); await clock.run(clock.t + 1000);
  assert.ok(o.firsts.length <= 1, `${name}: first marks ${o.firsts}`); assert.equal(fork, null, name); assert.equal(w.batchFork(), null, name); return o;
}
const counts = (o, why) => { if (!TABLE) assert.ok(o.held >= 5, `${why}: the end at ${o.held} seats`); }, three = (to, from = -11000) => ({ 1: [[from, to]], 2: [[from, to]], 3: [[from, to]] });
test('#7645 seven seats, six, five: the first mark is the one of tick 60, at once, and each seat is sent each mark once but for the end mark', async () => {
  for (const [name, still, n] of [['seven', {}, 7], ['six', { 6: [[-11000, 1e6]] }, 6], ['five', { 5: [[-11000, 1e6]], 6: [[-11000, 1e6]] }, 5]]) { const o = await run(`${name} seats answer`, { end: 1800, still }); counts(o, name); assert.deepEqual(o.firsts, [60]); assert.ok(o.frames.marks <= 29 * n + 2 * n, `${o.frames.marks}`); }
});
test('#7645 three seats still until 16 to 28 s after the start, the run begun 0 to 14 s after it: one first mark, in time, and the run counts', async () => {
  for (const s0 of [200, 5000, 9200, 14000]) for (const to of [16000, 20000, 22000, 25400, 28000]) { const o = await run(`begun ${s0 / 1000} s, three still until ${to / 1000} s`, { s0, still: three(to) }); counts(o, `${s0} ${to}`); if (!TABLE) assert.ok(o.firsts[0] <= 900); }
});
test('#7645 the player\'s line is away while the first mark is not signed yet: one first mark', async () => {
  for (const from of [10000, 12000, 14000, 17000]) for (const back of [18000, 19000, 21000, 24000]) for (const to of [20000, 25400]) await run(`line ${from / 1000} to ${back / 1000} s, three still until ${to / 1000} s`, { line: [from, back], still: three(to) });
});
test('#7645 the page is loaded again before the first mark is out, or just after: the next page sends the same one or the first one, never a second', async () => {
  for (const reload of [3000, 8000, 14000, 17000, 17600, 19000]) for (const to of [16000, 25400]) { const o = await run(`loaded again at ${reload / 1000} s, three still until ${to / 1000} s`, { reload, still: three(to) }); if (reload <= 14000) counts(o, `${reload} ${to}`); }
});
test('#7645 the run ends before five seats are there: its end mark is the first mark, once; past tick 900 the first mark goes before it', async () => {
  for (const end of [30, 60, 300, 610, 900]) { const o = await run(`ends at ${end}, three still until 20 s`, { end, still: three(20000) }); counts(o, `${end}`); if (!TABLE) assert.deepEqual(o.firsts, [end]); }
  for (const end of [930, 1080, 1500]) { const o = await run(`ends at ${end}, three still until 25.4 s`, { end, still: three(25400) }); counts(o, `${end}`); if (!TABLE) assert.ok(o.firsts[0] <= 900); }
});
test('#7645 one seat takes no input and answers all the same: six good ones carry the run from tick 60 on', async () => { for (const liar of [0, 3]) { const o = await run(`seat ${liar} takes no input`, { liar, end: 1800 }); counts(o, `${liar}`); assert.deepEqual(o.firsts, [60]); } });
test('#7645 the device\'s clock is 30 s off: one first mark, in time, and the run counts', async () => { for (const skew of [-30000, 30000]) { clock.skew = skew; try { const o = await run(`clock ${skew / 1000} s off, three still until 22 s`, { still: three(22000) }); counts(o, `${skew}`); } finally { clock.skew = 0; } } });
test('#7645 every seat is well and the line is about a second behind: the first mark goes out as ever, it does not run ahead of its inputs', async () => {
  for (const s0 of [200, 5000, 10000, 14000]) for (const ms of [300, 600, 900]) { const o = await run(`begun ${s0 / 1000} s, each way ${ms} ms`, { s0, end: 1800, setup: (x) => { if (x) for (const s of slow.seats) s.lat = ms; } }); if (s0 < 14000) counts(o, `${s0} ${ms}`); if (!TABLE) assert.ok(o.firsts[0] <= 300, `${o.firsts}`); }
});
test('#7645 the home seat is gone from 13.4 to 25.4 s in a run begun 10 s late, all others well: the first mark goes out before the door shuts', async () => { for (const from of [11500, 12500, 13400]) { const o = await run(`home seat gone from ${from / 1000} s, begun 10 s`, { s0: 10000, still: { 0: [[from, 25400]] } }); if (from === 13400) counts(o, `${from}`); } });
test('#7645 seats that fall silent in turns around the start: one first mark, never at fewer than five seats', async () => {
  for (const [name, still] of [['four back at 5 s', { 1: [[-11000, 5000]], 3: [[-11000, 5000]], 4: [[-11000, 5000]], 5: [[-11000, 5000]] }], ['four back at 19 to 25 s', { 1: [[-11000, 19000]], 2: [[-11000, 21000]], 3: [[-11000, 23000]], 6: [[-11000, 25000]] }],
    ['one until 34 s, one until 0.9 s', { 1: [[-11000, 34000]], 5: [[-11000, 900]] }], ['in turns', { 1: [[-11000, 12000]], 2: [[-11000, 12000]], 3: [[-11000, 14000]], 4: [[10000, 30000]] }], ['three, and one of the others from 24 s', { 1: [[-11000, 25000]], 2: [[-11000, 25000]], 3: [[-11000, 25000]], 5: [[24000, 40000]] }]]) { const o = await run(`silent: ${name}`, { still }); counts(o, name); if (!TABLE) assert.equal(o.voids, 0, name); }
});
test('#7645 three seats are back at 23 to 32 s and one of them takes the run only as far as an old tick: the first mark is the newest five seats hold, and the run counts', async () => {
  for (const to of [23000, 26000, 29000, 32000]) for (const stops of [60, 180, 300]) { const o = await run(`three back at ${to / 1000} s, one stops at tick ${stops}`, { still: three(to), setup: () => { const batch = slow.batch; slow.batch = (s, bytes) => (s.i === 2 && s.next >= stops ? 'error the batch is not to my liking' : batch(s, bytes)); } }); counts(o, `${to} ${stops}`); }
});
