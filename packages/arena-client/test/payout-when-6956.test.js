// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6956: a winner waits out the round's objection window, and one line says at what time the sats come. Past that time nothing counts down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { payoutWhenWords, PAYOUT_SETTLE_MS } from '../src/page-lock.js';
import { MARKET_CUT_GRACE_MS } from '../../arena-protocol/src/attested.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const END = Date.parse('2026-12-23T13:30:00Z'), MIN = 60000;
/** A pending payout of `sat` as three seats name it: its round ended `after` minutes past END, its window `window` minutes; `say` what each answers beside. */
const owed = (sat, { after = 0, window = 10, say = { provisional: false }, seats = 3 } = {}) => ({ msat: String(sat * 1000),
  said: Array.from({ length: seats }, () => ({ kind: 'payout', windowOpenMs: String(END + after * MIN), windowCloseMs: String(END + (after + window) * MIN), ...say })) });
const at = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const MARKET = { market: true, provisional: true };

test('#6956 the time is the window\'s close, what the seats still wait and the settling, up to the full minute, on the player\'s clock', () => {
  assert.equal(payoutWhenWords([owed(165)], END + MIN), `Your 165 sat come at ${at(END + 11 * MIN)}.`);
  assert.equal(payoutWhenWords([owed(165), owed(1000, { after: 15 })], END + 10 * MIN), `Your 165 sat come at ${at(END + 11 * MIN)}.`, 'the next one to come');
  assert.equal(payoutWhenWords([owed(165), owed(35)], END), `Your 200 sat come at ${at(END + 11 * MIN)}.`, 'two that come together');
});
test('#6956 a market waits its grace after the cut: the time is later by that', () => {
  assert.ok(MARKET_CUT_GRACE_MS + PAYOUT_SETTLE_MS > MIN, 'the test\'s minutes below');
  assert.equal(payoutWhenWords([owed(165, { say: MARKET })], END), `Your 165 sat come at ${at(Math.ceil((END + 10 * MIN + MARKET_CUT_GRACE_MS + PAYOUT_SETTLE_MS) / MIN) * MIN)}.`);
  assert.equal(payoutWhenWords([owed(165, { say: MARKET })], END + 11 * MIN), `Your 165 sat come at ${at(END + 12 * MIN)}.`, 'not late while the seats may not yet settle');
});
test('#6956 a replayed round whose results are not all in promises nothing; a market\'s provisional is only "not final"', () => {
  assert.equal(payoutWhenWords([owed(900, { say: { provisional: true } })], END), '');
  assert.equal(payoutWhenWords([owed(900, { say: {} })], END), '', 'no word of it');
  assert.match(payoutWhenWords([owed(900, { say: MARKET })], END), /^Your 900 sat come at /);
  const one = owed(900, { say: { provisional: true } }); one.said[0] = { ...one.said[0], provisional: false };
  assert.equal(payoutWhenWords([one], END), '', 'one seat of three');
});
test('#6956 nothing before the round\'s end, though every run in so far is decided', () => {
  assert.equal(payoutWhenWords([owed(900, { after: 5 })], END), '');
  assert.match(payoutWhenWords([owed(900, { after: 5 })], END + 5 * MIN), /^Your 900 sat come at /);
});
test('#6956 past its time nothing counts down, and ten minutes after the window the line is gone', () => {
  assert.equal(payoutWhenWords([owed(165)], END + 11 * MIN), 'Your 165 sat take a little longer.');
  assert.equal(payoutWhenWords([owed(165), owed(1000, { after: 15 })], END + 16 * MIN), 'Your 165 sat take a little longer.', 'the late one is said first');
  assert.equal(payoutWhenWords([owed(165)], END + 20 * MIN), '');
});
test('#6956 no one seat names the time, and no time that is none', () => {
  const lie = (v) => { const o = owed(165); o.said[0] = { ...o.said[0], windowCloseMs: v }; return payoutWhenWords([o], END); };
  for (const v of [String(END + 3600000), '9'.repeat(30), 'x', null]) assert.equal(lie(v), `Your 165 sat come at ${at(END + 11 * MIN)}.`, String(v));
  assert.equal(payoutWhenWords([owed(165, { window: 3000 })], END), '', 'more than a day ahead');
});
test('#6956 no line for a window of a minute or less, for nothing owed, or with no window named', () => {
  assert.equal(payoutWhenWords([owed(165, { window: 1 })], END), '');
  assert.equal(payoutWhenWords([owed(0)], END), '');
  assert.equal(payoutWhenWords([owed(165, { say: { provisional: false, windowOpenMs: null } })], END), '');
  assert.equal(payoutWhenWords([{ msat: '165000' }], END), '');
  assert.equal(payoutWhenWords([], END), '');
});

/** The page's own painter of the line, over a small element. */
function line() {
  const span = { textContent: '' }, classes = new Set(), own = new Set();
  const el = { querySelector: () => span, onclick: null, classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), remove: (c) => classes.delete(c) } };
  const window = {}, document = { getElementById: () => el, body: { classList: { contains: (c) => own.has(c) } } };
  const src = PAGE.slice(PAGE.indexOf('    // WHEN THE WINNINGS COME (kanban #6956'), PAGE.indexOf('    // end of the payout\'s time (kanban #6956)'));
  new Function('window', 'document', 'setInterval', src)(window, document, () => 0);
  return { window, el, span, own, shown: () => classes.has('show') };
}
test('#6956 the line shows over the lobby and over a framed market, not over a game, and a tap closes it until it says something new', () => {
  const l = line();
  l.window.ARENA_PAYOUT_WHEN('Your 165 sat come at 13:41.');
  assert.ok(l.shown()); assert.equal(l.span.textContent, 'Your 165 sat come at 13:41.');
  l.window.ARENA_PLAY_FRAME_END = () => {}; l.window.ARENA_PAYOUT_WHEN('Your 165 sat come at 13:41.'); assert.ok(!l.shown(), 'over a game');
  l.window.ARENA_PLAY_FRAME_AT = { market: true }; l.window.ARENA_PAYOUT_WHEN('Your 165 sat come at 13:41.'); assert.ok(l.shown(), 'over the market');
  l.el.onclick(); l.window.ARENA_PAYOUT_WHEN('Your 165 sat come at 13:41.'); assert.ok(!l.shown());
  l.window.ARENA_PAYOUT_WHEN('Your 165 sat take a little longer.'); assert.ok(l.shown());
  l.window.ARENA_PAYOUT_WHEN(''); assert.ok(!l.shown());
});
test('#6956 the page\'s look at /standing hands the line each pending payout with its window, without those already collected', () => {
  assert.match(PAGE, /owed\.push\(\{ key: n\.roundIdHex \+ ':' \+ \(Number\(n\.order\) \|\| 0\), msat: best\[0\], said: answered\.filter\(\(x\) => figOf\(x\) === best\[0\]\) \}\)/);
  assert.match(PAGE, /body:has\(#arena-deposit\.deposit-modal:not\(:empty\)\) #arena-payout-when\.show \{ display: none; \}/);
  // each with what of it is still due (kanban #7032): a collected round is due nothing - run in page-due-once-7032.test.js
  assert.match(PAGE, /window\.ARENA_PAYOUT_WHEN\(ARENACLIENT\.payoutWhenWords\(owed\s*\.map\(\(x\) => \{ const left = dueEach\.get\(x\.key\) \|\| 0n;.*\.filter\(\(x\) => x\.msat !== '0'\)\)\)/);
  assert.match(PAGE, /id="arena-payout-when" role="status"/);
});
