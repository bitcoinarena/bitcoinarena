// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6020: Up or Down asked all seven seats for the whole book every 3 s, on a wide screen twice. It asks one seat while nothing changed and more than
// half of them for a new book; where they differ, all of them, by majorityBook as before (kanban #4769). UD_SCRIPT names another updown-v30.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(process.env.UD_SCRIPT || new URL('../../../tools/hosted-games/updown-v30.js', import.meta.url), 'utf8');
const W = {}; new Function('window', 'globalThis', 'document', SRC)(W, W, undefined);
const U = W.ARENA_UPDOWN_V30, SEATS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7'];
const book = (n) => ({ batches: Array.from({ length: n }, (_, k) => ({ k: String(k), price: String(40000 + k) })), positions: [], levels: { buys: [], sells: [] } });
/** Seven seats: `at(seat, ms)` the book each hands; null: no answer; 'hang': never answers. The clock and the timers are the test's own. */
function world(at) {
  const w = { ms: 0, asks: [], timers: [] };
  w.ask = (s) => { w.asks.push(s); const b = at(s, w.ms); return b === 'hang' ? new Promise(() => {}) : b === 'cut' ? Promise.reject(new SyntaxError('Unexpected end of JSON input')) : Promise.resolve(b); };
  w.read = U.bookReader(SEATS, w.ask, () => w.ms, (f, ms) => w.timers.push({ at: w.ms + ms, f }));
  w.due = () => { const now = w.timers.filter((t) => t.at <= w.ms); w.timers = w.timers.filter((t) => t.at > w.ms); now.forEach((t) => t.f()); };
  return w;
}
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));

test('#6020 a quiet window: a tenth of the asks, with the chart asking beside the screen', async () => {
  const w = world(() => book(3));
  for (; w.ms < 900000; w.ms += 3000) { w.due(); const [a, b] = await Promise.all([w.read(), w.read()]); same(a, book(3)); same(b, book(3)); }
  const before = 300 * 7 * 2;
  assert.ok(w.asks.length < before / 6, `${w.asks.length} asks in 15 min, ${before} as before`);
  assert.equal(new Set(w.asks).size, 7, 'every seat is asked in turn');
});
test('#6020 a new batch is on the screen with the next read', async () => {
  const w = world((s, ms) => book(1 + Math.floor(ms / 30000)));
  for (; w.ms < 300000; w.ms += 3000) { w.due(); same(await w.read(), book(1 + Math.floor(w.ms / 30000))); }
});
test('#4769 no seat alone, and no three of seven, set the book; the largest group of all seven does', async () => {
  const one = world((s) => (s === 's1' ? book(9) : book(2)));
  for (; one.ms < 60000; one.ms += 3000) { one.due(); same(await one.read(), book(2)); }
  // the first three asked hand a false book, the four others the real one
  const three = world((s) => (['s1', 's2', 's3'].includes(s) ? book(9) : book(2)));
  for (; three.ms < 60000; three.ms += 3000) { three.due(); same(await three.read(), book(2)); }
  // the seats that answer all differ: no book
  const none = world((s) => book(Number(s[1])));
  assert.equal(await none.read(), null);
  // whatever the seats hand, a fresh read is the book majorityBook names over all seven
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 400; i++) {
    const hand = Object.fromEntries(SEATS.map((s) => [s, rnd(5) === 0 ? null : book(1 + rnd(3))])), w = world((s) => hand[s]);
    same(await w.read(), U.majorityBook(SEATS.map((s) => hand[s]), 7));
  }
});
test('#6020 the book after an own order, cancel or sell is asked of the seats at once', async () => {
  let n = 1; const w = world(() => book(n));
  await w.read(); n = 2; w.read.again(); same(await w.read(), book(2));
});
for (const [what, dead] of [['a proxy answers 502', null], ['nothing answers', 'hang'], ['the answer is cut off or no JSON', 'cut']])
  test(`#6074 the hosting seat dies, ${what}: the book goes on`, async () => {
    const w = world((s, ms) => (s === 's1' && ms >= 9000 ? dead : book(1 + Math.floor(ms / 30000))));
    let late = 0;
    for (; w.ms < 180000; w.ms += 3000) {
      w.due(); let got; const p = w.read().then((b) => { got = b; }); await new Promise((r) => setImmediate(r));
      if (got === undefined) { late++; if (dead !== 'hang') assert.fail('no answer'); w.ms += 1500; w.due(); await new Promise((r) => setImmediate(r)); w.ms -= 1500; if (got === undefined) break; }
      await p; same(got, book(1 + Math.floor(w.ms / 30000)));
    }
    assert.ok(w.ms >= 180000 && late <= 3, `the book stood still at ${w.ms} ms, ${late} reads waited`);
  });
test('#5946 a buy past its own expiry is not in the book the quote reads', () => {
  const b = { ...book(1), levels: { buys: [{ outcome: 1, price: '60000', netMsat: '9000', expiryMs: '5000' }, { outcome: 1, price: '50000', netMsat: '9000', expiryMs: '0' }], sells: [] } };
  assert.equal(U.liveBook(b, 4999).levels.buys.length, 2); assert.equal(U.liveBook(b, 5000).levels.buys.length, 1); assert.equal(b.levels.buys.length, 2); assert.equal(U.liveBook(null, 1), null);
});
