// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6020 (live 2026-12-22: 282 and 393 MB for two players of one Up or Down round): the client asked all seven seats for the whole window's prices every
// 5 s. It keeps what it has, asks three seats for what is new, and all of them when that brings nothing newer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../../../tools/hosted-games/updown-v30.js', import.meta.url), 'utf8');
const W = {}; new Function('window', 'globalThis', 'document', SRC)(W, W, undefined);
const { priceReader } = W.ARENA_UPDOWN_V30, SEATS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7'], STEP = 300;
/** Seats of a 15 min window: a sample every 5 s, as each seat would hand it from `since` on. `dead` answer nothing, `behind` hold no sample newer than that. */
function seats({ dead = [], behind = {} } = {}) {
  const w = { ms: 0, asks: [], samples: 0, late: null };
  w.ask = async (s, since) => { w.asks.push([s, since]); if (dead.includes(s)) return null;
    const top = Math.min(Math.floor(w.ms / 5000) * STEP, behind[s] ?? Infinity), out = [];
    for (let t = 0; t <= top; t += STEP) if (t >= since && !(t === 0 && w.late !== null && w.ms < w.late)) out.push({ tick: t, priceCents: 4500000 + t });
    w.samples += out.length; return { samples: out }; };
  return w;
}
const run = async (w, ms) => { const read = priceReader(SEATS, w.ask, () => w.ms); let p = null; for (; w.ms <= ms; w.ms += 5000) p = await read(); return p; };

test('#6020 a whole window costs each asked seat its samples about once, not once every 5 s', async () => {
  const w = seats(), p = await run(w, 890000), whole = 179;
  assert.equal(p.tick, 178 * STEP); assert.equal(p.now, 4500000 + 178 * STEP); assert.equal(p.beat, 4500000); assert.equal(p.beatTick, 0);
  const before = SEATS.length * (whole * (whole + 1)) / 2;
  assert.ok(w.samples < before / 50, `${w.samples} samples read, ${before} as before`);
});
test('#6020 seats that die or fall behind: every seat is asked, the newest agreed price goes on', async () => {
  const w = seats({ dead: ['s1'], behind: { s2: 30 * STEP, s3: 30 * STEP } }), p = await run(w, 600000);
  assert.ok(p.tick >= 117 * STEP, `the price stands at tick ${p.tick} of ${120 * STEP}`);
  assert.ok(w.asks.some(([s]) => s === 's7'));
});
test('#6020 the price to beat that stands late is still taken; one seat alone decides nothing', async () => {
  const w = seats(); w.late = 20000; const p = await run(w, 60000); assert.equal(p.beatTick, 0);
  const one = seats({ dead: SEATS.slice(1) }), q = await run(one, 60000); assert.equal(q.now, null); assert.equal(q.beat, null);
});
test('#6020 a player who opens in mid-window reads it from three seats, not from seven', async () => {
  const w = seats(); w.ms = 600000; const p = await priceReader(SEATS, w.ask, () => w.ms)();
  assert.equal(p.beat, 4500000); assert.equal(p.tick, 120 * STEP); assert.equal(w.asks.length, 3);
});
test('#6074 the hosting seat hangs: the price does not wait for it', async () => {
  const w = seats(), ask = w.ask; w.ask = (s, since) => (s === 's1' ? new Promise(() => {}) : ask(s, since));
  const read = priceReader(SEATS, w.ask, () => w.ms, (f) => setImmediate(f));
  for (; w.ms <= 60000; w.ms += 5000) { const p = await read(); assert.ok(p.tick >= (w.ms / 5000 - 3) * STEP, `tick ${p.tick} at ${w.ms} ms`); }
});
