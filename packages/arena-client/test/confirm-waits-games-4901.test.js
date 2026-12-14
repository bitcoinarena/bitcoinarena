// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4901 (live 2026-12-14 08:47Z, Up/Down v28 hosted at seat1, the confirmation page at seat2): every tip was answered "Not entered: this
// page holds no market with a known fee for that round: no order is confirmed". Each tip opens the confirmation page (src/arena-ui/index.html
// confirmPage) afresh; it says READY at once and the order came ~0.5 s later, while the page's games (window.ARENA_GAMES_FULL) were still being
// asked for - so game() was undefined, feeOf(undefined) null, and the #4767 rule refused a legitimate order. A probe of the same page three
// seconds later held the market, attested, with its fee (40 + 60 bps). A request now waits for the page's games; only a list that came and
// holds no such market refuses an order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const html = readFileSync(fileURLToPath(new URL('../../../src/arena-ui/index.html', import.meta.url)), 'utf8');
const lines = html.split('\n');
const helper = lines.find((l) => /const gameWhenKnown = \(find, maxMs\) =>/.test(l));
// the page's own helper, run against a window of the test's
const make = (win) => new Function('window', 'setTimeout', `${(helper || '').trim()}; return gameWhenKnown;`)(win, setTimeout);
const GAME = { id: '4908f9a5', manifest: { resultType: 2, marketTerms: { nodeFeeBps: 40, donationBps: 60 } } };

test('#4901 the confirmation page has a wait for its games', () => {
  assert.ok(helper, 'confirmPage defines gameWhenKnown');
});

test('#4901 a request that comes before the page\'s games waits for them and gets the market', async () => {
  const win = {};
  const find = () => (win.ARENA_GAMES_FULL || []).find((g) => g.id === GAME.id);
  const t0 = Date.now();
  setTimeout(() => { win.ARENA_GAMES_FULL = [{ id: 'other' }, GAME]; }, 600);   // the games answer 0.6 s after the request, as live
  const g = await make(win)(find, 5000);
  assert.equal(g, GAME, 'the market the games named');
  assert.ok(Date.now() - t0 >= 550, 'it waited for the games');
});

test('#4901 a list that came without that game answers at once (the #4767 refusal stands); no list at all, after the wait', async () => {
  const win = { ARENA_GAMES_FULL: [{ id: 'other' }] };
  const t0 = Date.now();
  assert.equal(await make(win)(() => win.ARENA_GAMES_FULL.find((g) => g.id === GAME.id), 5000), undefined);
  assert.ok(Date.now() - t0 < 100, 'no wait once the games are in');
  const none = {};
  const t1 = Date.now();
  assert.equal(await make(none)(() => undefined, 400), undefined);
  assert.ok(Date.now() - t1 >= 380, 'waits up to its bound');
});

test('#4901 confirmPage reads the game for a request only through the wait, before the fee rule', () => {
  const start = lines.findIndex((l) => /const onRequest = async \(event\) =>/.test(l));
  const fee = lines.findIndex((l, i) => i > start && /feeBps = feeOf\(g\)/.test(l));
  assert.ok(start > 0 && fee > start, 'onRequest reads a fee');
  assert.match(lines[fee], /const g = await gameWhenKnown\(game, GAMES_WAIT_MS\)/, 'the game a request is judged by is the one the page\'s games name, waited for');
  const refusal = lines.findIndex((l, i) => i > fee && /no order is confirmed/.test(l));
  assert.ok(refusal > fee, 'the #4767 refusal comes after the wait');
});
