// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6126: random runs with heavy faults (each of six outages up to 32 s, up to 5 % of the answers and 3 % of the frames lost), looked at for one thing: two marks or two
// batches of the player on one parent, which the seats sign as his fraud (FORFEIT). Before: 15 of 808 runs. A resume read the fifth receipt of a mark that was waited for; it was
// carried then, the head stayed on the mark before it, and the next mark was its second child. And the end of a run while a resume counts. (Runner and seeds by a critic.)
// NB_CLIENT=<file> another build; RUNS=<from>:<seconds>[:mild|wild|reload|move|newtab] goes on from that seed (reload: one or two in the run; move: to the next hoster's address; newtab: without the tab's storage).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { Clock, World, play, run } from './seven-seats-sim.js';
import { decodeCheckpoint, splitSigned } from '../../arena-protocol/src/checkpoint.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
const { Client } = process.env.NB_CLIENT ? createRequire(import.meta.url)(process.env.NB_CLIENT) : await import('../src/client.js');
import { MARK_LAG_TICKS } from '../src/client.js';
import { MARK_LAG_TICKS as SEAT_LAG } from '../../arena-node/src/round.js';
import { START_DEADLINE_TICKS } from '../../arena-protocol/src/constants.js';
const clock = new Clock(); clock.install();
const tab = new Map(); globalThis.sessionStorage = { getItem: (k) => tab.get(k) ?? null, setItem: (k, v) => tab.set(k, v), removeItem: (k) => tab.delete(k), key: (i) => [...tab.keys()][i], get length() { return tab.size; } };   // the tab's storage outlives a reload
// THE NEXT HOSTER'S PAGE HAS ANOTHER ADDRESS, SO AN EMPTY STORAGE: what was signed goes along in the address, by the hosted shell's own two functions
const W = {}; new Function('window', 'globalThis', 'self', 'document', readFileSync(new URL('./fixtures/nextblock-shell-v16.js', import.meta.url), 'utf8'))(W, W, W, undefined);
const moveOn = (entryId) => { const e = toHex(entryId), sent = W.NB_HOSTED.sentOf(globalThis.sessionStorage, e); tab.clear(); W.NB_HOSTED.takeSent(globalThis.sessionStorage, e, `#arena-handoff=x${sent}`); };
const tickOf = (d) => (d instanceof Uint8Array && d[0] === 5 ? decodeCheckpoint(splitSigned(d).body).tick : null);
const rng = (s) => () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
async function one(seed, KIND = 'wild') {
  const r = rng(seed), pick = (l) => l[Math.floor(r() * l.length)], end = 1200 + 60 * Math.floor(r() * 30) + 6 * Math.floor(r() * 10);
  tab.clear(); clock.q = []; const w = new World(clock, { lat: Array.from({ length: 7 }, () => 5 + Math.floor(r() * 145)) }); let home = 0, c = w.client(Client, home), salt = 0;
  await Promise.all([c.connectFirst().catch(() => {}), clock.run(clock.t + 500)]); w.start = clock.t; c.setRound({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks });
  const ev = [], endMs = end * 50 / 3, note = []; const add = (at, what, go) => { at = Math.round(at); ev.push({ at, go: () => { note.push(`${(at / 1000).toFixed(1)}s ${what}`); return go(); } }); };
  const dead = new Set();
  if (KIND === 'mild') {   // at most two other seats gone for good, and one to three short blips of the own seat
    const n = Math.floor(r() * 3); while (dead.size < n) dead.add(1 + Math.floor(r() * 6));
    for (const i of dead) { const m = pick(process.env.SILENT ? ['down', 'silent'] : ['down']); add(1500 + r() * endMs, `seat ${i} ${m}`, () => w.setSeat(i, m)); }
    for (let k = 0, m = 1 + Math.floor(r() * 3); k < m; k++) { const at = 1500 + r() * (endMs - 3500), len = r() * 1900; if (r() < 0.5) { add(at, 'home down', () => w.setSeat(home, 'down')); add(at + len, 'home up', () => w.setSeat(home, 'up')); } else add(at, 'home socket cut', () => { for (const s of [...w.socks]) if (s.seat.i === home) s.cut(); }); }
  } else {                 // anything: only the forks are looked for
    for (let k = 0; k < 6; k++) { const i = Math.floor(r() * 7), at = r() * (endMs + 2000), len = r() * (r() < 0.3 ? 32000 : 5000), m = pick(['down', 'silent']); add(at, `seat ${i} ${m}`, () => w.setSeat(i, m)); add(at + len, `seat ${i} up`, () => w.setSeat(i, 'up')); }
    const p = r() * 0.05; w.onAnswer = (k) => { if (!(r() < p)) return null; if (!(process.env.SHIFT || process.env.SEED === '138')) clock.at(1, () => k.cut()); return 'lost'; }; if (r() < 0.5) { const q = r() * 0.03; w.onFrame = (k, d) => { if (d instanceof Uint8Array && r() < q) { const s = k; clock.at(1, () => s.cut()); return 'lost'; } return null; }; }
    if (['reload', 'newtab', 'move'].includes(KIND)) for (let k = 0, m = 1 + Math.floor(r() * 2); k < m; k++) add(3000 + r() * (endMs - 4000), 'reload', () => 'reload');
  }
  if (KIND === 'reload' && r() < 0.3) w.late = true;
  ev.sort((a, b) => a.at - b.at); let tick = 0;
  const word = (t) => [t, salt, 0, 0, 0], hash = (t) => toHex(sha256(new TextEncoder().encode(`st${t}-${salt}`)));
  const reload = async () => { c.close(); c.send = c.sendPeer = () => new Promise((ok) => clock.at(1000, () => ok('closed: no socket, the page is gone'))); c.connect = () => new Promise(() => {}); c.onDrop = null; if (KIND === 'newtab') tab.clear(); if (KIND === 'move') moveOn(w.entryId); salt++; home = pick([home, 1, 2, 3]); const ups = w.seats.filter((s) => s.mode === 'up'); if (ups.length && w.seats[home].mode !== 'up') home = pick(ups).i; note.push(`rejoin at ${home}`);
    for (let k = 0; k < 4; k++) { const n = w.client(Client, home); let ok = null; const p = (async () => { await n.connectFirst({ untilMs: clock.t + 8000 }); ok = await n.resumeAfterReload({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks }); })().catch((e) => { ok = e; });
      const lim = clock.t + 70000; while (ok === null && clock.t < lim) await clock.run(clock.t + 50); void p; if (ok && ok.nextTick !== undefined) { c = n; tick = ok.nextTick; return true; } n.close(); note.push(`resume failed: ${ok && ok.message}`); } return false; };
  let alive = true;
  while (tick < end && alive) {
    const at = Math.max(clock.t, w.start + Math.ceil((tick + 6) * 50 / 3)); let re = false;
    while (ev.length && w.start + ev[0].at <= at) { const e = ev.shift(); await clock.run(Math.max(clock.t, w.start + e.at)); if (e.go() === 'reload') { re = true; break; } }
    if (re) { alive = await reload(); continue; }
    await clock.run(at); if (c.over) break;
    for (let i = 0; i < 6 && tick < end; i++) { c.record(word(tick)); tick++; }
    if (tick % 60 === 0 && tick < end) { const m = c.markNow(hash(tick), tick); if (m && m.catch) m.catch(() => {}); }
    const d = c.drain(); if (d && d.catch) d.catch(() => {});
  }
  if (!c.over) c.coreWord({ state: 1, stateHash: hash(tick), tick });
  const stop = clock.t + 45000; while (ev.length && w.start + ev[0].at < stop) { const e = ev.shift(); await clock.run(Math.max(clock.t, w.start + e.at)); e.go(); } await clock.run(stop);
  const o = { seed, end, fork: await w.fork(), bf: w.batchFork(), final: w.holders(end).length, live: 7 - dead.size, home, lat: w.seats.map((s) => s.lat).join(), status: c.status(), relink: c.finalRelinkWhy, ticks: w.seats.map((s) => s.next).join(), marks: w.seats.map((s) => (s.marks.at(-1) || { c: { tick: 0 } }).c.tick).join(), note: note.join('; ') }; c.close(); return o;
}

test('#6126 the random runs that gave two marks on one parent: one chain', async () => {
  const bad = []; for (const seed of [17, 47, 123, 138, 199, 413, 495, 522, 10039, 10092, 10097, 10142, 10229, 10301, 10306, 10347]) { const o = await one(seed); if (o.fork || o.bf) bad.push(`${seed}: ${o.fork || o.bf}`); }
  assert.deepEqual(bad, []);
});
test('#6126 the run ends within a second after the own seat is back, another seat slow or silent, or all well and one far away: the last ticks and the last mark arrive', async () => {
  const bad = [], away = (b) => [{ at: b - 300, go: (w) => w.setSeat(0, 'down') }, { at: b, go: (w) => w.setSeat(0, 'up') }];
  const look = async (name, b, o) => { const { o: x } = await run(clock, Client, { ...o, events: (w) => [...(o.events ? o.events(w) : []), ...away(b).map((e) => ({ at: e.at, go: () => e.go(w) }))] }); if (x.final.length < 5 || x.fork || x.batchFork) bad.push(`${name} back at ${b}: last mark at ${x.final.length}, ticks ${x.ticks}`); };
  for (let b = 29300; b <= 29900; b += 100) { await look('one slow', b, { events: (w) => [{ at: 3000, go: () => { w.seats[6].lat = 600; } }] }); await look('one silent', b, { events: (w) => [{ at: 3000, go: () => w.setSeat(6, 'silent') }] }); }
  for (const b of [29850, 29900]) await look('all well, one far', b, { world: { lat: [10, 25, 40, 60, 80, 120, 300] } });
  assert.deepEqual(bad, []);
});
test('#6126 a mark at two seats alone, their answers lost, then the page is loaded again at a seat that does not have it: it goes out first, one chain', async () => {
  tab.clear(); clock.q = []; const w = new World(clock), c = w.client(Client, 0); await Promise.all([c.connectFirst().catch(() => {}), clock.run(clock.t + 500)]); w.start = clock.t;
  w.onFrame = (k, d) => (tickOf(d) === 360 && ![3, 4].includes(k.seat.i) ? 'lost' : null); w.onAnswer = (k, d) => { if (tickOf(d) !== 360) return null; clock.at(1, () => k.cut()); return 'lost'; };
  await play(clock, w, c, { end: 1800, untilTick: 372 }); await clock.run(clock.t + 1500); c.close();
  assert.deepEqual(w.holders(300).length, 7); assert.deepEqual(w.holders(360), [3, 4]);
  w.onFrame = w.onAnswer = null; const n = w.client(Client, 0); let at = null;
  const p = (async () => { await n.connectFirst({ untilMs: clock.t + 8000 }); at = (await n.resumeAfterReload({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks })).nextTick; })(); await Promise.all([p, clock.run(clock.t + 3000)]);
  await play(clock, w, n, { end: 900, from: at }); n.close();
  assert.equal(await w.fork(), null); assert.ok(w.holders(360).length >= 5, `mark 360 at ${w.holders(360)}`); assert.ok(w.holders(900).length >= 5, `the last mark at ${w.holders(900)}`);
});
test('#6126 the player\'s line dies right after the own seat took a mark, and is back when the others refuse it for its age: no second mark on its parent', async () => {
  let done = false; const { o, w } = await run(clock, Client, { end: 4800, setup: (x) => { x.onFrame = (k, d) => { if (tickOf(d) === 900 && !done && k.seat.i === 0) { done = true; clock.at(15, () => x.setLine('cut')); clock.at(27500, () => x.setLine('up')); } return null; }; } });
  assert.deepEqual(w.holders(900), [0]); assert.equal(o.fork, null); assert.equal(o.batchFork, null); console.log(`  FACTS mark 900 at the own seat alone: last mark at ${o.final.length} seats, ticks ${o.ticks}`);
});
test('#6126 the line goes 5 s before the run\'s end and is back 1 to 15 s after it: the last ticks and the last mark arrive', async () => {
  const bad = []; for (const back of [31000, 35000, 40000, 45000]) { const { o } = await run(clock, Client, { events: (w) => [{ at: 25000, go: () => w.setLine('cut') }, { at: back, go: () => w.setLine('up') }] }); if (o.final.length < 5 || o.fork || o.ticks.filter((t) => t === 1800).length < 5) bad.push(`back at ${back}: last mark at ${o.final.length}, ticks ${o.ticks}, ${o.fork}`); }
  assert.deepEqual(bad, []);
});
/** The old page is gone at a reload: nothing of it may live on in the simulator. */
const gone = (c) => { c.close(); c.send = c.sendPeer = () => new Promise((ok) => clock.at(1000, () => ok('closed: no socket, the page is gone'))); c.connect = () => new Promise(() => {}); c.onDrop = null; };
/** The page is loaded again at tick 906 and catches up ten times as fast; `before` (w): what happens on the way. -> how long the resume took, and the world */
async function reloaded(before, end = 3600, moves = false, notes = null, untilTick = 906) {
  tab.clear(); clock.q = []; const w = new World(clock), c = w.client(Client, 0), hash = (t) => toHex(sha256(new TextEncoder().encode(`re${t}`)));
  await Promise.all([c.connectFirst(), clock.run(clock.t + 500)]); w.start = clock.t; await play(clock, w, c, { end: 9000, untilTick, events: before(w) }); gone(c); if (notes) notes(`arena.batch.${toHex(w.entryId)}.`, w); if (moves) moveOn(w.entryId);
  const t0 = clock.t, n = w.client(Client, 0); let ok = null; (async () => { await n.connectFirst(); ok = await n.resumeAfterReload({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks }); })().catch((e) => { ok = e; });
  while (ok === null) await clock.run(clock.t + 50);
  const took = clock.t - t0; let tick = ok.nextTick; assert.ok(Number.isInteger(tick), String(ok.message)); const at0 = clock.t, from = tick;
  while (tick < end && !n.ended) {
    await clock.run(Math.max(clock.t, w.start + (tick + 6) * 50 / 3, at0 + (tick + 6 - from) * 5 / 3)); if (w.then) w.then();
    for (let i = 0; i < 6; i++) n.record([tick++, 99, 0, 0, 0]);
    if (tick % 60 === 0 && tick < end) { const m = n.markNow(hash(tick), tick); if (m && m.catch) m.catch(() => {}); } const d = n.drain(); if (d && d.catch) d.catch(() => {});
  }
  n.coreWord({ state: 1, stateHash: hash(tick), tick }); await clock.run(clock.t + 40000); n.close();
  return { took, w, final: w.holders(end), fork: await w.fork() || w.batchFork() };
}
for (const [silent, down] of [[0, 0], [1, 0], [2, 0], [1, 1], [0, 2]]) test(`#6126 the page is loaded again, ${silent} seats silent and ${down} dead: the run is taken back within 7 s and ends well`, async () => {
  const o = await reloaded((w) => [{ at: 3000, go: () => { for (let i = 0; i < silent + down; i++) w.setSeat(6 - i, i < silent ? 'silent' : 'down'); } }]);
  console.log(`  FACTS reload, ${silent} silent, ${down} dead: back after ${o.took} ms, last mark at ${o.final.length} seats`);
  assert.ok(o.took < 7000, `${o.took} ms`); assert.equal(o.fork, null); assert.equal(o.final.length, 7 - silent - down);
});
for (const moves of [false, true]) test(`#6126 one seat alone has the last mark and is silent when the page ${moves ? 'goes to the next hoster, whose address has nothing kept' : 'is loaded again'}: that mark goes out again before any other, one chain`, async () => {
  const o = await reloaded((w) => { w.onFrame = (k, d) => (tickOf(d) === 840 && k.seat.i !== 6 ? 'lost' : null); w.onAnswer = (k, d) => (tickOf(d) === 840 ? 'lost' : null);
    return [{ at: 14900, go: () => { w.setSeat(6, 'silent'); w.onFrame = w.onAnswer = null; w.then = () => { if (clock.t - w.start > 30000) { w.setSeat(6, 'up'); w.then = null; } }; } }]; }, 3600, moves);
  assert.ok(o.w.seats[6].marks.some((m) => m.c.tick === 840)); assert.equal(o.fork, null); assert.ok(o.final.length >= 5, `the last mark at ${o.final}`);
});
test('#6126 random runs with page reloads that signed one place twice: the seats were not equally far, and the first longer chain was taken, not the longest', async () => {
  const bad = []; for (const seed of [3, 9, 15, 17, 24, 29, 50, 57, 67, 92, 106, 514, 519, 525, 544, 545, 550, 554, 563, 568]) { const o = await one(seed, 'reload'); if (o.fork || o.bf) bad.push(`${seed}: ${o.fork || o.bf}`); }
  assert.deepEqual(bad, []);
});
/** Six seats are down while the last batches go to seat 6 alone; it is silent at the reload and up again later. */
const lastAtOne = (from = 14500, silent = 15095) => (w) => [{ at: from, go: () => { for (let i = 0; i < 6; i++) w.setSeat(i, 'down'); } }, { at: silent, go: () => { w.setSeat(6, 'silent'); for (let i = 0; i < 6; i++) w.setSeat(i, 'up'); w.then = () => { if (clock.t - w.start > 30000) { w.setSeat(6, 'up'); w.then = null; } }; } }];
test('#6126 the first batches are at a silent seat alone when the page is loaded again: tick 0 is not signed a second time', async () => {
  const o = await reloaded(lastAtOne(0, 395), 1800, false, null, 24); assert.equal(o.fork, null); assert.ok(o.final.length >= 5, `the last mark at ${o.final}`);
});
test('#6126 one damaged note and one of another run among them: only those are left out', async () => {
  const o = await reloaded(lastAtOne(), 3600, false, (slot) => { const good = [...tab.values()].at(-1); tab.set(`${slot}30`, 'zz'); tab.set(`${slot}36`, `${good.slice(0, -8)}00000000`); });
  assert.equal(o.fork, null); assert.equal(o.final.length, 7);
});
/** Of the notes that go on from what the six show the first stays, the second is gone, more stand behind it. */
const holeInNotes = (slot, w) => {
  const shown = Math.max(...w.seats.slice(0, 6).map((x) => x.next)), at = [...tab.keys()].filter((k) => k.startsWith(slot)).map((k) => Number(k.slice(slot.length))).filter((t) => t >= shown).sort((a, b) => a - b);
  assert.ok(at.length >= 3 && at[0] === shown, `${shown}: ${at}`); tab.delete(`${slot}${at[1]}`);
};
test('#6126 a note is missing in the middle: nothing is signed in its place; the page asks again and goes on when the seat that has it is back', async () => {
  const o = await reloaded((w) => { const e = lastAtOne(13000)(w); return [e[0], { at: e[1].at, go: () => { e[1].go(); w.then = null; clock.at(12000, () => w.setSeat(6, 'up')); } }]; }, 3600, false, holeInNotes);
  console.log(`  FACTS a hole in the notes: taken back after ${o.took} ms, last mark at ${o.final.length}`);
  assert.ok(o.took > 10000 && o.took < 20000, `${o.took} ms`); assert.equal(o.fork, null); assert.equal(o.final.length, 7);
});
for (const back of [40000, 0]) test(`#6126 the seat that has it ${back ? 'is back when no seat takes a mark of the run any more' : 'never comes back'}: the page stops asking then and says what counts`, async () => {
  const f0 = globalThis.fetch, reads = []; let asked = 0;
  await assert.rejects(reloaded((w) => { const e = lastAtOne(13000)(w), f = globalThis.fetch; globalThis.fetch = (u, o = {}) => { if (String(u).startsWith('http://s6.')) reads.push(o.signal); if (String(u).includes('/transcript')) asked = clock.t - w.start; return f(u, o); };
    return [e[0], { at: e[1].at, go: () => { e[1].go(); w.then = null; if (back) clock.at(back, () => w.setSeat(6, 'up')); } }]; }, 3600, false, holeInNotes), /did not come back in time: your run counts up to its last checkpoint five nodes hold/);
  globalThis.fetch = f0;
  // the last note ends at tick 906 or a little after, so 1,500 ticks later is 40.1 s after the start
  assert.ok(asked > 33000 && asked < 48000, `asked until ${asked} ms`); if (!back) assert.ok(reads.length > 3 && reads.every((x) => x && x.aborted), 'no read of the silent seat stays open');
});
test('#6126 the device\'s clock is 30 s fast, or 30 s slow: the seat that has the missing part is back after 12 s and the run goes on', async () => {
  for (const skew of [30000, -30000]) {
    const o = await reloaded((w) => { const e = lastAtOne(13000)(w); return [e[0], { at: e[1].at, go: () => { e[1].go(); w.then = null; clock.skew = skew; clock.at(12000, () => w.setSeat(6, 'up')); } }]; }, 3600, false, holeInNotes).finally(() => { clock.skew = 0; });
    assert.ok(o.took > 10000 && o.took < 20000, `${skew}: ${o.took} ms`); assert.equal(o.fork, null); assert.equal(o.final.length, 7, `${skew}`);
  }
});
test('#6126 a slow clock never ends the asking by itself: 60 s, then said in words', async () => {
  const t0 = clock.t; await assert.rejects(reloaded((w) => { const e = lastAtOne(13000)(w); return [e[0], { at: e[1].at, go: () => { e[1].go(); w.then = null; clock.skew = -600000; } }]; }, 3600, false, holeInNotes).finally(() => { clock.skew = 0; }), /did not come back in time/);
  assert.ok(clock.t - t0 > 70000 && clock.t - t0 < 95000, `${clock.t - t0} ms`);
});
for (const took of [12000, 26000]) test(`#6126 the missing part comes back ${took / 1000} s later, after the last mark could count: the run is taken back all the same, and the player is told`, async () => {
  tab.clear(); clock.q = []; const w = new World(clock), n = w.client(Client, 0), told = []; await Promise.all([n.connectFirst(), clock.run(clock.t + 500)]);
  let calls = 0; n.onWait = (why, late) => told.push([why.slice(0, 30), !!late]);
  n.resume = async () => { if (!calls++) throw Object.assign(new Error('a node that is away holds a part of your run'), { gap: true, last: clock.t + 5000 }); await new Promise((ok) => setTimeout(ok, took)); return { nextTick: 7 }; };
  let got = null; n.resumeAfterReload({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks }).then((r) => { got = r; }, (e) => { got = e; }); await clock.run(clock.t + 40000); n.close();
  assert.equal(got && got.nextTick, 7, String(got && got.message)); assert.deepEqual(told.map((x) => x[1]), [false, true]);
});
test('#6126 the client and the seats mean the same 1,500 ticks', () => { assert.equal(MARK_LAG_TICKS, SEAT_LAG); assert.equal(MARK_LAG_TICKS + START_DEADLINE_TICKS, 1500); });
test('#6126 the page is on its way to another address: nothing of the run leaves it any more', async () => {
  tab.clear(); clock.q = []; const w = new World(clock), c = w.client(Client, 0); await Promise.all([c.connectFirst(), clock.run(clock.t + 500)]); w.start = clock.t; await play(clock, w, c, { end: 9000, untilTick: 366 });
  let after = 0; w.onFrame = () => { after++; return null; }; c.leave();
  for (let i = 0; i < 60; i++) c.record([i, 1, 0, 0, 0]); const d = c.drain(), m = c.markNow('5a'.repeat(32), 420); await Promise.all([clock.run(clock.t + 8000), d && d.catch(() => {}), m && m.catch(() => {})]);
  assert.equal(after, 0);
});
test('#6126 the tab\'s storage is full: the last mark is still kept, the oldest batch notes go, and the run goes on', async () => {
  const set = globalThis.sessionStorage.setItem; globalThis.sessionStorage.setItem = (k, v) => { if (!tab.has(k) && tab.size >= 3) throw new Error('QuotaExceededError'); tab.set(k, v); };
  try {
    const { o, w } = await run(clock, Client, { end: 900, setup: (x) => { tab.clear(); for (let i = 1; i < 7; i++) x.setSeat(i, 'down'); } });
    const mark = tab.get(`arena.mark.${toHex(w.entryId)}`); assert.ok(mark, 'the mark is kept'); assert.equal(o.ticks[0], 900);
  } finally { globalThis.sessionStorage.setItem = set; }
});
for (const moves of [false, true]) test(`#6126 one seat alone has the last batches and is silent when the page ${moves ? 'goes to the next hoster' : 'is loaded again'}: they go out again, no second batch in their place`, async () => {
  const o = await reloaded(lastAtOne(), 3600, moves);
  console.log(`  FACTS last batches at one seat${moves ? ', moved' : ''}: ticks ${o.w.seats.map((x) => x.next)}, last mark at ${o.final.length}`);
  assert.equal(o.fork, null); assert.equal(o.final.length, 7);
});
test('#6126 more random runs', { skip: !process.env.RUNS }, async () => {
  const [from, seconds, kind = 'wild'] = process.env.RUNS.split(':'), t0 = process.hrtime.bigint(), bad = []; let n = 0, short = 0;
  for (let s = Number(from); Number(process.hrtime.bigint() - t0) / 1e9 < Number(seconds); s++) { const o = await one(s, kind); n++; if (o.final < 5) short++; if (o.fork || o.bf) bad.push(`${s}: ${o.fork || o.bf}`); }
  console.log(`  RUNS ${kind} from ${from}: ${n} runs, ${bad.length} with two marks or batches on one parent, last mark at under five seats ${short}`);
  assert.deepEqual(bad, []);
});
