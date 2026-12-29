// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6074: a seat that missed marks, on the round's own clock (protocol 39 and on: tick t is due at the start + t x 50/3 ms). A seat takes a mark up to
// 1,500 ticks (25 s) behind that clock: MARK_LAG_TICKS 600 + the start deadline 900 (round.js #markLag). What the client can give back, and what it cannot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { secureTranscript } from '../src/transcript-upload.js';
import { rig, drive, marksAt, cut, wait, msAt, verify, HASH } from './marks-rig-6074.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { fastClock } from './fast-clock.js';

fastClock({ stepMs: 25 });

const SHELL = readFileSync(new URL('./fixtures/nextblock-shell-v16.js', import.meta.url), 'utf8');
const W = {}; new Function('window', 'globalThis', 'self', 'document', SHELL)(W, W, W, undefined);

/** A run on the rig: `to(tick)` drives and marks there with the clock at that tick; the numbers a case prints. */
async function start() {
  const clock = { ms: msAt(0) }, r = await rig({ clock });
  const g = { ...r, clock, tick: 0, log: [] };
  g.drive = async (tick) => { clock.ms = msAt(tick); await drive(g.client, tick - g.tick); g.tick = tick; };
  g.mark = async (tick) => {
    await g.drive(tick);
    const t0 = Date.now(), m = await g.client.markNow(HASH, tick) || {};
    g.log.push({ tick, live: !!m.live, ms: Date.now() - t0 });
    return m;
  };
  g.held = () => Promise.all(r.seats.map((s) => marksAt(s, r.rid, r.eid)));
  g.finish = async (tick) => { await g.drive(tick); const fin = await g.client.finish({ stateHash: HASH, tick, why: `the core said DELIVERED at tick ${tick}` }); return fin; };
  g.finalSeats = () => (g.client.finalLink ? g.client.witnessed(g.client.finalLink.id) : 0);
  g.until = async (ok, ms) => { const t0 = Date.now(); while (!ok() && Date.now() - t0 < ms) await wait(50); return Date.now() - t0; };
  g.kill = (i) => { r.fronts[i].dead = 'broken'; cut(r.fronts[i], true); };
  // what the page asks at the end: `client` null is a tab that was reloaded after the run's end
  g.safe = (client) => secureTranscript({ roundId: r.rid, entryId: r.eid, nodes: r.bases, finalTick: g.tick, waitMs: 1500,
    ...(W.NB_HOSTED.finalMarkOf ? { finalMark: W.NB_HOSTED.finalMarkOf(client, `FINISHING the core said DELIVERED at tick ${g.tick}`, g.tick, r.contract.nodes.map((n) => ({ node: toHex(n) })), verify) } : {}) });
  g.facts = async (what) => console.log(`  FACTS ${what}: marks ${g.log.map((x) => `${x.tick}${x.live ? '' : ' NOT CARRIED'} (${x.ms} ms)`).join(', ')}; held ${(await g.held()).join(',')}; `
    + `reached the seats ${r.fronts.map((f) => f.marks.length).join(',')}; final mark at ${g.finalSeats()}; ${g.client.status(g.tick)}`);
  return g;
}

test('an ordinary run: every seat gets every mark once, and nothing else is asked', async () => {
  const g = await start();
  try {
    for (let t = 60; t <= 360; t += 60) assert.ok((await g.mark(t)).live);
    await g.finish(420); await wait(1500); await g.facts('ordinary');
    // the final mark goes to each seat as soon as it holds the last inputs, and is offered again to every seat when one was missing: a seat may see it twice, the same bytes
    // (kanban #7561; before, the home seat alone). What a real seat makes of that: end-mark-twice-seat-7561
    for (const f of g.fronts) { assert.deepEqual([...new Set(f.marks)], [60, 120, 180, 240, 300, 360, 420]); assert.equal(f.marks.filter((t) => t < 420).length, 6, 'no other mark twice'); assert.ok(f.marks.length <= 8, `${f.marks}`); }
    const ends = [...g.client.marks.values()].filter((m) => m.tick === 420); assert.equal(ends.length, 1, 'one end mark, one signature'); assert.equal(g.finalSeats(), 7);
    assert.equal(g.fronts.flatMap((f) => f.gets).filter((u) => u === '/checkpoints' || u === '/receipts').length, 0);
  } finally { await g.close(g.client); }
});

for (const missed of [false, true])
  test(`a slow line (each answer 1.5 s late), ${missed ? 'two seats away for one mark' : 'nothing failed'}: every seat gets every mark once`, async () => {
    const g = await start();
    try {
      await g.mark(60);
      for (const f of g.fronts) f.slowMs = 1500;
      const t0 = Date.now();
      if (missed) for (const i of [5, 6]) cut(g.fronts[i], true);
      await g.mark(120);
      if (missed) for (const i of [5, 6]) cut(g.fronts[i], false);
      for (let t = 180; t <= 300; t += 60) await g.mark(t);
      await g.finish(360); await g.until(() => g.finalSeats() === 7, 12000);
      const n = g.fronts.map((f) => f.marks.length);
      await g.facts(`slow line${missed ? ', two seats away for one mark' : ''}, ${Date.now() - t0} ms, ${n.reduce((a, b) => a + b, 0)} marks sent to seats`);
      assert.ok(g.log.every((x) => x.live)); assert.equal(g.finalSeats(), 7);
      // 43 before and after with nothing failed; with two seats away for one mark 69 before (each refusal, then the final mark offered again and again)
      if (!missed) { assert.deepEqual(n.slice(1), [6, 6, 6, 6, 6, 6], 'no mark is sent twice, none is left out'); assert.ok(n[0] <= 7); return; }
      // kanban #7863: here the end mark may reach a seat twice, the same bytes (#7561, as in the first case); every other mark exactly once
      for (const f of g.fronts) { assert.deepEqual([...new Set(f.marks)], [60, 120, 180, 240, 300, 360], 'none is left out'); assert.equal(f.marks.filter((t) => t < 360).length, 5, `no other mark twice: ${f.marks}`); }
      for (const f of g.fronts.slice(1)) assert.ok(f.marks.length <= 7, `the end mark more than twice: ${f.marks}`);
      assert.ok(n[0] <= 8, `${g.fronts[0].marks}`);
    } finally { await g.close(g.client); }
  });

for (const home of [0, 2])
  test(`the tab is loaded again after the two short absences, ${home ? 'with another hosting seat' : 'with the same hosting seat'}: then a seat dies, and the run is carried`, async () => {
    const g = await start();
    try {
      await g.mark(60); await g.mark(120);
      for (const i of [5, 6]) cut(g.fronts[i], true);
      assert.ok((await g.mark(180)).live);
      for (const i of [5, 6]) cut(g.fronts[i], false);
      const before = g.client; g.client = await g.reload(before, home);
      assert.equal(g.client.nextTick, 180);
      g.kill(1);
      for (const t of [240, 300]) await g.mark(t);
      await g.finish(360); await g.until(() => g.finalSeats() >= 6, 4000); await g.facts(`loaded again at seat ${home + 1}`);
      assert.ok(g.log.every((x) => x.live)); assert.ok(g.finalSeats() >= 5, `the final mark is receipted by ${g.finalSeats()}`);
      assert.deepEqual((await g.held()).filter((_, i) => i !== 1), [6, 6, 6, 6, 6, 6]);
    } finally { await g.close(g.client); }
  });

// THE EDGE: the mark at 240 is missed; at tick 240 + behind the seat is back and offered it
for (const behind of [1500, 1501])
  test(`KNOWN LIMIT, its edge: the mark a seat missed is offered ${behind} ticks behind the round's clock`, async () => {
    const g = await start();
    try {
      await g.mark(60); cut(g.fronts[6], true); assert.ok((await g.mark(240)).live); cut(g.fronts[6], false);
      // kanban #7863: a mark made while that seat's inputs are still on their way offers it the missed one only with the next mark. The round's clock is the test's: waiting here leaves the seat as far behind
      await g.drive(240 + behind); const holds = () => g.client.peerFeed(g.bases[6]).ticks; await g.until(() => holds() >= 240 + behind, 3000);
      assert.ok(holds() >= 240 + behind, `the seat that was away holds the inputs before tick ${holds()} only`);
      const m = await g.mark(240 + behind); assert.ok(m.live);
      await g.until(() => g.fronts[6].marks.length > (behind > 1500 ? 1 : 2), 3000); const offered = g.fronts[6].marks.length;
      await g.mark(1800); await g.mark(1860);
      g.kill(1); const last = await g.mark(1920);
      await g.finish(1980); await wait(2500); await g.facts(`${behind} ticks behind`);
      const f = g.client.markFeeds && g.client.markFeeds.get(g.bases[6]); if (f && f.out) console.log(`  that seat said: ${f.out.why}`);
      assert.ok(last.live); assert.ok(g.log.every((x) => x.live)); assert.equal((await g.held())[0], 7);
      if (behind === 1500) { assert.equal((await g.held())[6], 7, 'it holds every mark again'); assert.equal(g.finalSeats(), 6); } else {
        assert.equal((await g.held())[6], 1); assert.equal(g.finalSeats(), 5);
        assert.equal(offered, 2); assert.equal(g.fronts[6].marks.length, 2, 'refused once and asked for no mark any more');
      }
    } finally { await g.close(g.client); }
  });

test('one seat is away for 40 s, comes back, and then another dies: the five others carry the run, the one that was away is not asked for ever', async () => {
  const g = await start();
  try {
    await g.mark(60); cut(g.fronts[6], true);
    for (let t = 540; t <= 2460; t += 480) assert.ok((await g.mark(t)).live, `the mark at ${t} is carried without it`);
    cut(g.fronts[6], false); await g.mark(2520); const slowest = Math.max(...g.log.slice(-1).map((x) => x.ms));
    await g.mark(2580); g.kill(1); await g.mark(2640);
    await g.finish(2700); await wait(2500); await g.facts('away for 40 s');
    const ticks = g.seats.map((s) => s.round.transcript(g.rid, g.eid).ticks.length); console.log(`  ticks held ${ticks.join(',')}`);
    assert.ok(g.log.every((x) => x.live)); assert.equal(g.finalSeats(), 5); assert.ok(slowest < 2000, `the others waited ${slowest} ms for it`);
    assert.equal(ticks[6], 2700, 'its inputs are whole'); assert.equal((await g.held())[6], 1);
    assert.equal(g.fronts[6].marks.length, 2, 'it was asked once'); assert.equal((await g.safe(g.client)).safe, true);
  } finally { await g.close(g.client); }
});

// THE FIRST MARK IS JUDGED MORE STRICTLY by a seat that never held it (the outage rule of §16 once the start deadline, 900 ticks, is over)
for (const at of [600, 1200])
  test(`a seat that missed the FIRST mark is back ${at} ticks after the start: it takes it and the ones after it`, async () => {
    const g = await start();
    try {
      cut(g.fronts[6], true); assert.ok((await g.mark(60)).live); cut(g.fronts[6], false);
      await g.mark(at); await wait(300); await g.mark(at + 60); g.kill(1); await g.mark(at + 120);
      await g.finish(at + 180); await wait(2500); await g.facts(`first mark missed, back at ${at}`);
      const v = g.seats.map((s) => (s.round.entryVoid(g.eid) ? 'VOID' : '-')); console.log(`  void at the seats: ${v.join(',')}`);
      assert.ok(g.log.every((x) => x.live)); assert.equal(g.finalSeats(), 6); assert.equal((await g.held())[6], 5, 'it holds every mark, the first too'); assert.ok(v.every((x) => x === '-'));
    } finally { await g.close(g.client); }
  });

test('three seats refuse marks for good: too few are left, nobody is asked for ever, and the run is NOT called safe although every seat holds every tick', async () => {
  const g = await start();
  try {
    await g.mark(60); for (const i of [5, 6]) cut(g.fronts[i], true);
    assert.ok((await g.mark(240)).live); for (const i of [5, 6]) cut(g.fronts[i], false);
    assert.ok((await g.mark(1860)).live); await wait(300);
    cut(g.fronts[4], true); await g.mark(1920); cut(g.fronts[4], false);
    await g.mark(3480); await wait(300); await g.mark(3540);
    const n = g.fronts.slice(4).map((f) => f.marks.length);
    await g.finish(3600); await wait(3500); await g.facts('three seats out');
    const ticks = g.seats.map((s) => s.round.transcript(g.rid, g.eid).ticks.length), here = await g.safe(g.client), again = await g.safe(null);
    console.log(`  ticks held ${ticks.join(',')} | said by the tab that played: safe ${here.safe} (${here.why}) | by a reloaded one: safe ${again.safe} (${again.why})`);
    assert.deepEqual(ticks, ticks.map(() => 3600));
    assert.equal(here.safe, false); assert.equal(again.safe, false);
    assert.deepEqual(g.fronts.slice(4).map((f) => f.marks.length), n, 'the seats that are out are asked for nothing more');
  } finally { await g.close(g.client); }
});

test('safe is said over a final mark five seats have receipted, by the tab that played and by a reloaded one', async () => {
  const g = await start();
  try {
    await g.mark(60); g.kill(1); await g.mark(120); await g.finish(180); await g.until(() => g.finalSeats() >= 6, 3000);
    const here = await g.safe(g.client), again = await g.safe(null); console.log(`  safe ${here.safe} with ${here.marked}, reloaded: safe ${again.safe} with ${again.marked} (${again.why})`);
    assert.deepEqual([here.safe, here.marked, again.safe, again.marked], [true, 6, true, 6]);
    assert.match(SHELL, /secureTranscript\(\{[^}]*finalMark: finalMarkOf\(ranHere, word, finalTick, h\.committee, verify\)/, 'and the shell asks it that way');
  } finally { await g.close(g.client); }
});

test('the run ends while the mark before the last is short of five: the final mark goes out once that one is carried', async () => {
  const g = await start();
  try {
    await g.mark(60); for (const i of [4, 5, 6]) g.fronts[i].dropMarks = true;   // their line breaks at every mark; the inputs get through
    const m = await g.mark(120); assert.equal(m.live, false);
    const fin = await g.finish(180); console.log(`  at the end: ${fin.mark && fin.mark.answer}`);
    await wait(1500); for (const i of [4, 5, 6]) g.fronts[i].dropMarks = false;
    const ms = await g.until(() => g.finalSeats() === 7, 8000); await g.facts(`the end behind a pending mark, final mark at ${g.finalSeats()} after ${ms} ms`);
    assert.equal(g.finalSeats(), 7); assert.deepEqual(await g.held(), [3, 3, 3, 3, 3, 3, 3]);
  } finally { await g.close(g.client); }
});

test('no second child: marks caught up long after never move the head back', async () => {
  const g = await start();
  try {
    await g.mark(60); cut(g.fronts[5], true); await g.mark(120); await g.mark(180); await g.mark(240); cut(g.fronts[5], false);
    for (let t = 300; t <= 420; t += 60) assert.ok((await g.mark(t)).live);
    await g.finish(480); await g.until(() => g.finalSeats() === 7, 3000); await g.facts('three marks missed');
    const forks = g.seats.map((s) => s.round.equivocation(g.rid, g.eid).length);
    assert.deepEqual(forks, forks.map(() => 0)); assert.deepEqual(await g.held(), [8, 8, 8, 8, 8, 8, 8]);
  } finally { await g.close(g.client); }
});

test('the hosting seat is one of the two that missed a mark: it comes back, another dies, and the run is carried', async () => {
  const g = await start();
  try {
    await g.mark(60); for (const i of [0, 6]) cut(g.fronts[i], true); assert.ok((await g.mark(120)).live);
    for (const i of [0, 6]) cut(g.fronts[i], false); await g.until(() => g.client.sock && !g.client.reconnecting, 5000);
    await g.mark(180); await g.mark(240); g.kill(1); await g.mark(300); await g.mark(360);
    await g.finish(420); await g.until(() => g.finalSeats() >= 6, 3000); await g.facts('the hosting seat missed one');
    assert.ok(g.log.every((x) => x.live)); assert.equal(g.finalSeats(), 6); assert.deepEqual((await g.held()).filter((_, i) => i !== 1), [7, 7, 7, 7, 7, 7]);
  } finally { await g.close(g.client); }
});

test('a seat that answers every mark "does not follow the chain head": the others go on at their pace, and it is asked less and less', async () => {
  const g = await start();
  try {
    await g.mark(60); g.fronts[6].refuse = 'error the checkpoint does not follow the chain head';
    const t0 = Date.now(); for (let t = 120; t <= 1320; t += 60) { assert.ok((await g.mark(t)).live); await wait(400); }
    const asked = g.fronts[6].marks.length - 1, lists = g.fronts[6].gets.filter((u) => u === '/checkpoints').length, slow = Math.max(...g.log.slice(1).map((x) => x.ms));
    console.log(`  FACTS refuses all: ${g.log.length - 1} marks in ${Date.now() - t0} ms, the slowest ${slow} ms; that seat was sent ${asked} marks and asked for its list ${lists} times`);
    assert.ok(slow < 1000); assert.ok(asked <= 10); assert.ok(lists <= 8);
    g.fronts[6].refuse = null; await wait(4100); await g.mark(1380); await wait(300); await g.mark(1440); await wait(300);
    assert.equal((await g.held())[6], (await g.held())[0], 'it takes marks again: nothing it missed is lost');
  } finally { await g.close(g.client); }
});
