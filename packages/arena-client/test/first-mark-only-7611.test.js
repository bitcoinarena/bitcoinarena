// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7611 (live round 0d4e8102): the line was gone from 5 s before the start to 19 s after it. Every seat refused the first mark as too late, the page signed the next one with no parent too, and all seven seats kept
// the two as the player's own fork. A first mark that has left the page is only ever offered again as it is. (The first case by the agent that found the cause.)
import { test } from 'node:test'; import assert from 'node:assert/strict';
import { Clock, World, play } from './seven-seats-sim.js';
import { decodeCheckpoint, checkpointId, splitSigned } from '../../arena-protocol/src/checkpoint.js';
import { toHex } from '../../arena-protocol/src/hash.js';
const { Client } = await import(process.env.NB_CLIENT || '../src/client.js');
const clock = new Clock(); clock.install(); const tab = new Map();
globalThis.sessionStorage = { getItem: (k) => tab.get(k) ?? null, setItem: (k, v) => tab.set(k, v), removeItem: (k) => tab.delete(k), key: (i) => [...tab.keys()][i], get length() { return tab.size; } };
/** Seven seats with their start door (900 ticks and 5 s, no first mark: FORFEIT). Every first mark a seat is shown stays with it, refused or not. `says(s, tick)`: another answer first. */
async function world({ late = 0, says = null } = {}) {
  tab.clear(); clock.q = []; const lat = [10, 25, 40, 60, 80, 120, 150]; if (late) { lat[5] = late; lat[6] = late; }
  const w = new World(clock, { lat }), c = w.client(Client, 0), base = w.mark.bind(w), shown = w.seats.map(() => new Map()); w.asked = 0;
  await Promise.all([c.connectFirst().catch(() => {}), clock.run(clock.t + 9000)]); c.setRound({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks });
  w.mark = (s, bytes) => { const k = decodeCheckpoint(splitSigned(bytes).body), first = k.previousHash.every((x) => x === 0); if (first) { shown[s.i].set(toHex(checkpointId(k)), k.tick); w.asked++; }
    const other = says && says(w, s, k); if (other) return other;
    if (!s.marks.length && w.nowTick() >= 1200) return 'error FORFEIT: this signer node signed the entry FORFEIT at the door: no first mark came before its start window passed'; return base(s, bytes); };
  w.firsts = () => [...new Set(shown.flatMap((m) => [...m.entries()].map(([id, t]) => `${t}:${id.slice(0, 8)}`)))]; w.start = clock.t + 5000; return { w, c };
}
const tooLate = (c, is) => { if (c.firstMarkTooLate) assert.equal(c.firstMarkTooLate(), is, 'too late'); };
const said = (name, w, c) => { console.log(`  FACTS ${name}: first marks ${w.firsts().join(' ')} (offered ${w.asked} times), marks held ${w.seats.map((s) => s.marks.length).join(',')}, too late ${c.firstMarkTooLate && c.firstMarkTooLate()}`); };

// 36 cases: how the line goes, how late two of the seats answer, when it is back (s after the start) -> how many seats hold the run's end. The same before and after #7611, but for the number of first marks (up to 21).
// NOT RIGHT YET, kept as it is measured: with two seats 3 s late the run is lost at 10 and from 12 s on, the home seat gets the first mark only at tick 1200, when its door has shut (four of the five receipts were there). A card of its own.
const BACK = [9, 10, 11, 12, 13, 14, 16, 19, 21], ENDS = [['dead', 0, [7, 7, 7, 7, 7, 7, 7, 7, 0]], ['dead', 3000, [5, 5, 5, 5, 5, 5, 5, 5, 0]], ['cut', 0, [7, 7, 7, 7, 7, 7, 7, 0, 0]], ['cut', 3000, [5, 0, 5, 0, 0, 0, 0, 0, 0]]];
for (const [how, late, ends] of ENDS) test(`#7611 the line is ${how} from 5 s before the start${late ? ', two seats 3 s late' : ''}: whenever it is back, no seat sees two first marks, and the run counts as often as before`, async () => {
  for (const [i, back] of BACK.entries()) { const { w, c } = await world({ late }); w.setLine(how); await play(clock, w, c, { end: 3600, events: [{ at: back * 1000, go: () => w.setLine('up') }] }); said(`${how}, back ${back} s after the start`, w, c);
    const held = w.holders(3600).length; assert.equal(w.firsts().length, 1, `back ${back}: ${w.firsts()}`); assert.ok(held >= Math.min(ends[i], 5), `back ${back}: ${held} seats hold the end`);   // five make it count; kanban #7645 signs the newest due mark once what five seats hold stands still, up to 1 s later: back at 19 s, one of seven doors of this model (20 s) has shut then
    if (held) tooLate(c, false); if (back === 21) tooLate(c, true); assert.equal(await w.fork(), null); c.close(); }
});
test('#7611 every seat refuses the first mark for the moment, for 8 s: the same one is taken then, and the run counts', async () => {
  const { w, c } = await world({ says: (w, s, k) => (!s.marks.length && w.nowTick() < 540 ? `error the checkpoint is at tick ${k.tick} and this node holds this run's inputs only before tick 0: send the batches first` : null) });
  await play(clock, w, c, { end: 3600 }); said('refused for the moment', w, c); assert.ok(w.asked > 7, 'offered again'); assert.equal(w.firsts().length, 1); assert.ok(w.holders(3600).length >= 5); assert.equal(await w.fork(), null); c.close();
});
test('#7611 refused for good by all, the run plays to its end and the page is loaded again: the first mark is still the only one, also at the end and after the reload', async () => {
  const { w, c } = await world(); w.setLine('cut'); const n = await play(clock, w, c, { end: 6000, untilTick: 2400, events: [{ at: 21000, go: () => w.setLine('up') }] }); await clock.run(clock.t + 3000); tooLate(c, true); const before = w.asked; c.leaving && c.leaving(); c.close();
  const again = w.client(Client, 1); let got = null; again.connectFirst({ untilMs: clock.t + 8000 }).then(() => again.resumeAfterReload({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks })).then((r) => { got = r; }, (e) => { got = e; }); await clock.run(clock.t + 9000);
  assert.ok(got && Number.isInteger(got.nextTick), `taken back: ${got && got.message}`); await play(clock, w, again, { from: got.nextTick, end: n + 1200 }); said('after a reload, to its end', w, again); assert.ok(w.asked > before, 'offered again after the reload'); assert.equal(w.firsts().length, 1); tooLate(again, true); again.close();
});
test('#7611 a later mark that every seat refused is replaced by the next one, as ever', async () => {
  const no = new Set(), { w, c } = await world({ says: (w, s, k) => (k.tick === 600 ? (no.add(s.i), 'error the checkpoint does not fit') : null) }); await play(clock, w, c, { end: 3600 }); said('mark 600 refused', w, c);
  assert.equal(no.size, 7, 'every seat was asked for it'); assert.ok(w.seats[0].marks.some((m) => m.c.tick > 600 && m.c.tick < 3600)); assert.ok(w.holders(3600).length >= 5); assert.equal(await w.fork(), null); c.close();
});
// The line goes DURING the run, before the seats have any mark: what the page signs while it is down and never gets out may be replaced (in the browser run of the card: two signed, one sent).
const signed = (c) => [...c.marks.values()].filter((m) => m.prev === '0'.repeat(64)).map((m) => `${m.tick}:${m.left ? 'left' : 'not-left'}`);
for (const how of ['cut', 'dead']) test(`#7611 the line is ${how} from 1.5 s to 9.5 s into the run: the page may sign a second first mark, but no seat is shown two, and the run counts`, async () => {
  const { w, c } = await world(); let held = null, early = []; const look = () => { held = w.seats.map((s) => s.marks.length); early = signed(c); };
  await play(clock, w, c, { end: 3600, events: [{ at: 1500, go: () => w.setLine(how) }, { at: 9400, go: look }, { at: 9500, go: () => w.setLine('up') }] }); said(`${how} from 1.5 s to 9.5 s`, w, c);
  console.log(`    held at 9.4 s ${held}; first marks the page had signed by then ${early.join(' ')}, in all ${signed(c).join(' ')}`);
  assert.ok(early.length === 1 && held.every((n) => n === 0), `the line was down while the first mark was due: ${early}, held ${held}`); assert.ok(w.seats.every((s) => s.marks.length > 0), 'marks came once the line was back');
  assert.equal(w.firsts().length, 1, `${w.firsts()}`); assert.ok(w.holders(3600).length >= 5); assert.equal(await w.fork(), null); tooLate(c, false); c.close();
});
