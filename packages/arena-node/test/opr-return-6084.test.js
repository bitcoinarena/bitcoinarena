// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6084: Orange Pill Run's way back into a run, and leaving it - the three rules decided after the model of the return (spec/tla/opr-day DayRun): a cut is
// kept until every seat has it; the player is asked to stay until every seat has the last one; a run kept in the browser is gone on from only once the seats said how
// far the run is. The built game script over seven seats' real stores (opr-seats-fixture.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, until, sleep, finished } from './opr-seats-fixture.js';

const run = (name, f) => test(name, { timeout: 110000 }, async () => { const w = world({}); try { await f(w); } finally { w.end(); } });
const SEATS = [1, 2, 3, 4, 5, 6, 7];
const holding = (w, p) => SEATS.filter((n) => w.held(n) === p.O().local.steps);
/** Whether the browser would ask before the tab is closed. */
const asks = (p) => { let asked = false; for (const f of p.listeners.beforeunload || []) f({ preventDefault() { asked = true; } }); return asked; };

run('#6084 a cut five seats took is kept until all seven have it: after a reload the two short of it are offered it, and every seat holds the whole run', async (w) => {
  const tab = new Map(), a = w.load({ tab, press: 4000 });
  await until(() => w.marks(6) >= 1 && w.marks(7) >= 1, 20000, 'the first mark'); await sleep(60);
  w.dead = { 6: 'silent', 7: 'silent' };
  await until(() => a.steps.some(([s, x]) => s === 'sent' && x.to >= 660), 30000, 'the second cut told at five');
  a.close(); w.dead = {};
  const p = w.load({ tab }); await finished(p, 'the run'); await sleep(300);
  assert.equal(p.refused, undefined, `a seat refused: ${p.refused}`); await until(() => holding(w, p).length === 7, 20000, 'every seat');
  assert.equal(w.twice(), 0);
});

run('#6084 after a reload a seat is sent only what it lacks: the seats that hold the parts get their marks, not the parts again', async (w) => {
  const tab = new Map(), a = w.load({ tab, press: 4000 });
  await until(() => w.marks(6) >= 1 && w.marks(7) >= 1, 20000, 'the first mark'); await sleep(60);
  w.dead = { 6: 'silent', 7: 'silent' };
  await until(() => a.steps.some(([s, x]) => s === 'sent' && x.to >= 1260), 40000, 'two more parts told at five');
  a.close(); w.dead = {};
  const again = SEATS.map(() => 0);
  w.rounds.forEach((r, i) => { const take = r.signedBatch.bind(r); r.signedBatch = (m) => { const had = w.held(i + 1); const out = take(m); if (w.held(i + 1) === had) again[i] += 1; return out; }; });
  const p = w.load({ tab }); await finished(p, 'the run'); await until(() => holding(w, p).length === 7, 20000, 'every seat');
  assert.deepEqual(again, [0, 0, 0, 0, 0, 0, 0], 'parts sent to a seat that held them');
  assert.equal(w.twice(), 0); assert.equal(p.refused, undefined);
});

run('#6084 the runs kept of other entries go when a run starts; what else the tab keeps stays', async (w) => {
  const tab = new Map([['arena.hosted.opr.' + 'ab'.repeat(32), 'x'.repeat(1000)], ['arena.hosted.opr.' + 'cd'.repeat(32), 'y'], ['arena.hosted.handoff.' + 'ab'.repeat(32), 'h']]);
  const p = w.load({ tab, press: 4000 }); await until(() => p.did('running'), 20000, 'the start');
  assert.deepEqual([...tab.keys()].filter((k) => k !== 'arena.hosted.opr.' + w.eidHex), ['arena.hosted.handoff.' + 'ab'.repeat(32)]);
});

run('#6084 told held at five, the player is asked to stay until every seat has the last cut, and then no more', async (w) => {
  const p = w.load({ press: 4000 }); await until(() => w.held(6) >= 1260 && w.held(7) >= 1260, 40000, 'the cut before the last'); await sleep(60);
  w.dead = { 6: 'silent', 7: 'silent' }; await finished(p, 'the run');
  assert.ok(p.O().result.receipts >= 5); assert.equal(asks(p), true, 'two seats lack the last cut');
  w.dead = {}; await until(() => !asks(p), 40000, 'every seat has it'); p.close();
  assert.deepEqual(holding(w, p), SEATS);
});

run('#6084 a seat that stays away does not keep the question up past the moment no seat takes the last mark', async (w) => {
  const p = w.load({ press: 4000 }); await until(() => w.held(7) >= 660, 30000, 'the second cut'); w.dead = { 7: 'silent' };
  await finished(p, 'the run'); assert.equal(asks(p), true); const t0 = w.now();
  await until(() => !asks(p), 30000, 'the end of it'); assert.ok(w.now() - t0 <= 27000, `asked for ${Math.round(w.now() - t0)} ms after the result`);
});

/** The run kept at the first address, gone on with at the second; back at the first, no seat answers for `deafMs` of the round's time (Infinity: ever). */
async function backAt(w, deafMs) {
  const tab = new Map(), a = w.load({ at: 1, tab, press: 4000 }); await until(() => w.marks(2) >= 1 && w.held(2) === 60, 20000, 'the first mark'); await sleep(60);
  w.dead = Object.fromEntries(SEATS.map((n) => [n, 'silent']));
  await until(() => [...tab.values()].some((v) => JSON.parse(v).sentTo >= 660), 20000, 'a cut that reached nobody'); a.close(); w.dead = {};
  const b = w.load({ at: 2 }); await until(() => w.held(3) >= 660, 20000, 'the run went on at another address'); await sleep(60); b.close();
  let c = null, since = 0;
  w.dead = new Proxy({}, { get: () => { if (!c || !c.said.some((x) => /Asking the round's nodes how far/.test(x))) return undefined; since = since || w.now(); return w.now() - since < deafMs ? 'silent' : undefined; } });
  c = w.load({ at: 1, tab });
  return c;
}

run('#6084 a finished run is shown after a reload although too few seats say how far it is', async (w) => {
  const tab = new Map(), a = w.load({ tab, press: 4000 }); await finished(a, 'the run'); const want = a.O().local; a.close();
  w.deaf = true; const p = w.load({ tab }); await until(p.done, 60000, 'the result');
  assert.equal(p.O().stopped, undefined, `stopped: ${p.O().stopped}`);
  assert.equal(JSON.stringify([p.O().local.score, p.O().local.steps]), JSON.stringify([want.score, want.steps])); assert.equal(p.did('running'), undefined); assert.equal(w.twice(), 0);
});

run('#6084 back at the first address while no seat answers at once: asked until five answered, and what was kept there is not gone on from', async (w) => {
  const c = await backAt(w, 6500); await until(() => c.done() || c.refused, 60000, 'the run at the first address');
  assert.equal(c.refused, undefined, `a seat refused: ${c.refused}`); assert.ok(c.did('kept run is old')); assert.equal(w.twice(), 0);
});

run('#6084 back at the first address while too few seats answer to the end: said, and nothing is signed from what was kept there', async (w) => {
  const c = await backAt(w, Infinity); await until(c.done, 60000, 'the word');
  assert.match(String(c.O().stopped), /too few of the round's nodes answered to say how far your run is/); assert.equal(w.twice(), 0);
});
