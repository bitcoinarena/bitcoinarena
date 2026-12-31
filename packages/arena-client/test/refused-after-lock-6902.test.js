// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6902: a stake locked and then refused by the seats. The tile read out the seats' addresses; a refused move was said to have cost nothing while its stake
// was locked. Said now: why, and that the stake comes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as H from '../src/handoff.js';
import { refusalParts } from '../src/stakes.js';
import { firstChoiceSaid, STAKE_CHECKED, STILL_PLACED } from '../src/page-lock.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = PAGE.indexOf(from); assert.ok(a > 0, from); const b = PAGE.indexOf(to, a); assert.ok(b > a, to); return PAGE.slice(a, b); };
const R = 'ab'.repeat(32), CLOSE = Date.parse('2026-12-23T02:45:00Z');
const BACK = 'Your stake comes back to your wallet by itself while Arena is open in this browser, at the latest once its lock has expired, in about a day';   // no time of day: it is not known (kanban #7814)
const LIVE = 'the seats refused the pick: https://127.0.0.1:4200: that market opens at 2026-12-23T02:30:00.000Z and runs to 2026-12-23T02:45:00.000Z: it takes no pick before its window; https://127.0.0.1:4210: that market opens at';
const MOVE = 'the seats refused the entry: that entry carries no proof', FULL = 'this round is already full (its seats hold its players) - nothing was entered; take the next round: that round already seats game "rock-paper-scissors"\'s 2 players';

test('#6902 the tile: no addresses, and the stake comes back', () => {
  const words = (why, free = false) => H.tileWords({ tapped: R, join: { round: R, state: 'refused', why, entryCloseMs: CLOSE, free } }).words;
  assert.equal(words(LIVE), `This market was not open yet. ${BACK}. Tap to play the next round.`);
  for (const why of [LIVE, MOVE, FULL]) { assert.doesNotMatch(words(why), /https?:/); assert.match(words(why), /Your stake comes back to your wallet by itself/); }
  assert.match(words(MOVE, true), /Nothing was staked/); assert.match(words('your wallet is empty'), /^Could not start: your wallet is empty\. Tap to try again\.$/, 'nothing was locked: as before');
});
/** The confirmation's card for an action that came to nothing. */
function said(out, { locks = [], free = false } = {}) {
  let text = null; const window = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_LOBBY_ROWS: [{ id: R, entryCloseMs: CLOSE, free }] };
  if (PAGE.includes('    window.ARENA_LOCK_MADE = ')) new Function('window', cut('    window.ARENA_LOCK_MADE = ', '    // NOR BEFORE A MARKET OPENS'))(window); window.ARENA_LOCKS = locks;
  new Function('window', 'C', 'rid', 'rec', 'store', 'close', 'location', 'document', 'card', 'out', `${cut('        const notKnown = (why) =>', "        const idle = () => card('Your round")}; ${PAGE.includes('let askedAt = Infinity;   //') ? 'askedAt = 100;' : ''} notDone(out);`)(
    window, { ...H, refusalParts, handoffRecordOf: () => null }, R, {}, () => null, () => {}, {}, {}, (t, lines) => { text = lines[0]; return { querySelector: () => null }; }, out);
  return text;
}
const LOCKED = { locks: [{ round: R, at: 150, gone: false, entry: 'no' }] }, under = (entry) => ({ locks: [{ round: R, at: 150, gone: false, entry }] });
test('#6902 the confirmation says by the lock whether something was paid, however the refusal is worded', () => {
  for (const why of [MOVE, FULL, LIVE, 'no seat took the entry in 90 s', 'some words nobody has written yet', 'the seats said no']) {
    const t = said({ ok: false, why }, LOCKED); assert.doesNotMatch(t, /Nothing was paid|Nothing was staked/, why); assert.ok(t.includes(BACK), why); }
  for (const locks of [[], [{ round: R, at: 50, gone: false }], [{ round: R, at: 150, gone: true }], [{ round: 'cd'.repeat(32), at: 150, gone: false }]]) {   // none, an earlier request's, one that was not made after all, another round's
    assert.match(said({ ok: false, why: 'no seat took the entry in 90 s' }, { locks }), /Nothing was paid\.$/); assert.match(said({ ok: false, why: MOVE }, { locks }), /Nothing was staked\.$/); assert.match(said({ ok: false, why: 'declined' }, { locks }), /You declined\. Nothing was paid\./); }
});
test('#6902 a free round never hears of a stake', () => {
  for (const why of [MOVE, FULL, 'no seat took the entry in 90 s']) assert.doesNotMatch(said({ ok: false, why }, { ...LOCKED, free: true }), /stake comes back/);
});
test('#6902 Next Block\'s refusals after the lock are plain on the tile; where some seats hold the stake already no time is promised', () => {
  const words = (why, locked, entry = 'no') => H.tileWords({ tapped: R, join: { round: R, state: 'refused', why, entryCloseMs: CLOSE, free: false, locked, entry } }).words;
  assert.equal(words('the node refused the entry: that round\'s entry closed at 1766458000000 (and 15000 ms for a join on its way) and it is 1766458020000: an entry new to this seat is not taken', true), `The round closed before its nodes had your entry. ${BACK}. Tap to play the next round.`);
  const some = words('the round\'s seats did not take this entry\'s stake lock (3 of 5): nothing to play for yet - try again', true); assert.match(some, /^Too few of the round’s nodes have your stake, so your game did not open\. If they do not take it, your stake comes back/); assert.doesNotMatch(some, /about|\d/);
  assert.match(words('words nobody has written yet', true), /Your stake comes back to your wallet/); assert.match(words('your wallet is empty', false), /^Could not start: your wallet is empty/);
});
test('#6902 the page notes a lock from right before it is made, and takes it back when none was made or the guardians refused it', () => {
  const w = {}; new Function('window', cut('    window.ARENA_LOCK_MADE = ', '    // NOR BEFORE A MARKET OPENS'))(w); const t = Date.now(), row = w.ARENA_LOCK_MADE(R);
  assert.equal(w.ARENA_LOCKED_SINCE(R, t), true); assert.equal(w.ARENA_LOCKED_SINCE(R, Date.now() + 1), false); row.gone = true; assert.equal(w.ARENA_LOCKED_SINCE(R, t), false);
  const at = (s) => { const i = PAGE.indexOf(s); assert.ok(i > 0, s); return i; }; assert.ok(at('lockRow = window.ARENA_LOCK_MADE') < at('const made = await ARENACLIENT.lockStake('));
  assert.match(PAGE, /\}\)\)\.catch\(\(e\) => \{ lockRow\.gone = true; throw e; \}\);/); assert.match(PAGE, /lockRow\.gone = true;\n\s+console\.error\('\[arena\] the stake lock was not accepted/); assert.match(PAGE, /join\.locked = !!\(window\.ARENA_LOCKED_SINCE && window\.ARENA_LOCKED_SINCE\(id, joinAt\)\)/);
});
test('#6902 "not taken" is said only while no seat has the entry; not settled is said as that; and an entry that is in keeps the refusal\'s own words', () => {
  const tile = (why, entry) => H.tileWords({ tapped: R, join: { round: R, state: 'refused', why, entryCloseMs: CLOSE, free: false, locked: true, entry } }).words;
  for (const why of ['your game is opened in another tab of this browser', 'no game node of your round answered before the last moment to start. If its nodes sign your run as not started, your stake is lost. If they declare it void, your stake comes back by itself']) {
    assert.equal(tile(why, 'in'), `Could not start: ${why}. Tap to try again.`); assert.doesNotMatch(said({ ok: false, why }, under('in')), /Nothing was paid|did not take|comes back to your wallet by itself/); }
  for (const why of ['no seat took the entry in 90 s', MOVE, 'the entry did not go out: fetch failed']) for (const t of [tile(why, 'maybe'), said({ ok: false, why }, under('maybe'))]) {
    assert.match(t, /^The round’s nodes have not confirmed your entry yet\. If they do not take it, your stake comes back/); assert.doesNotMatch(t, /did not take your entry|Nothing was paid|in about a day/); }
  assert.match(tile(MOVE, null), /not confirmed your entry yet/, 'nothing known is not known yet');
});
/** The page's own notes of its locks and of the entries under them. */
function notes() {
  const said = [], w = { ARENA_STAKE_REFUSED: (round, closeMs, order) => said.push([closeMs, order]) }; new Function('window', cut('    window.ARENA_LOCK_MADE = ', '    // NOR BEFORE A MARKET OPENS'))(w); return { w, said };
}
test('#6902 the stake is asked back only once no seat has the entry; not while that is open, and it is taken back when the entry stands after all', () => {
  const { w, said } = notes(), t = Date.now(); w.ARENA_LOCK_MADE(R, 0); assert.equal(w.ARENA_LOCK_STATE(R, t), 'no');
  w.ARENA_LOCK_ENTRY(R, 'maybe', { closeMs: 7 }); assert.equal(w.ARENA_LOCK_STATE(R, t), 'maybe'); assert.deepEqual(said, []);
  w.ARENA_LOCK_ENTRY(R, 'no', { closeMs: 7 }); assert.deepEqual(said, [[7, 0]]); w.ARENA_LOCK_ENTRY(R, 'in'); assert.deepEqual(said, [[7, 0], [0, 0]]); assert.equal(w.ARENA_LOCK_STATE(R, t), 'in');
  w.ARENA_LOCK_MADE(R, 1); w.ARENA_LOCK_ENTRY(R, 'maybe', { order: 1 }); w.ARENA_LOCK_ENTRY(R, 'in', { order: 0 }); assert.equal(w.ARENA_LOCK_STATE(R, t), 'maybe', 'each order its own');
});
test('#6902 Next Block: out is not known, refused by every seat it went to is no, joined is in', () => {
  const go = cut('      const known = (state) =>', '      const entryIdHex = '), at = (x) => { const i = go.indexOf(x); assert.ok(i > 0, x); return i; }; assert.ok(at("known('maybe')") < at('await client.join(entry)') && at('await client.join(entry)') < at("known('in')"));
  // 'no' is said in two places only, both reached from a join that failed (kanban #7964; driven in kept-entry-7964.test.js): every seat refused it, or none has it
  assert.equal(go.split("known('no')").length - 1, 2);
  assert.match(go, /const refused = !anew && !!\(e && e\.nowhere && \/\^the node refused the entry\/\.test\(String\(e\.message\)\)\);\s+if \(refused\) known\('no'\);/);
  assert.match(go, /const noneHas = \(e\) => \{\s+if \(\/one lock is one entry\/\.test\(String\(e && e\.message\)\)\) known\('maybe'\);\s+else if \(e && !e\.saidNo && \(e\.noSeatHasIt \|\| [^{]+\) \{ known\('no'\);/);
  assert.match(PAGE, /window\.ARENA_LOCK_ENTRY\(rid, said\.ok \? 'in' : 'no'/, 'a move that settles later');
});
test('#6909 a lock kept from before a reload that names an entry: that entry may be in, so nothing is promised and nothing asked back until the seats answer', () => {
  const { w, said: asked } = notes(), t = Date.now(), text = () => said({ ok: false, why: 'the round could not be read' }, { locks: [{ round: R, at: 150, gone: false, entry: w.ARENA_LOCK_STATE(R, t) }] });
  w.ARENA_LOCK_MADE(R, 0, 'ee'.repeat(32)); assert.equal(w.ARENA_LOCK_STATE(R, t), 'maybe'); assert.match(text(), /not confirmed your entry yet/); assert.doesNotMatch(text(), /in about a day/);
  w.ARENA_LOCK_ENTRY(R, 'no', { closeMs: 7, oneSeat: true }); assert.equal(w.ARENA_LOCK_STATE(R, t), 'maybe', 'one seat does not speak for the others'); assert.deepEqual(asked, []);
  w.ARENA_LOCK_ENTRY(R, 'no', { closeMs: 7 }); assert.equal(w.ARENA_LOCK_STATE(R, t), 'no'); w.ARENA_LOCK_MADE(R, 0, null); assert.equal(w.ARENA_LOCK_STATE(R, t), 'no', 'a kept lock with no entry');
  w.ARENA_LOCK_ENTRY(R, 'maybe'); w.ARENA_LOCK_ENTRY(R, 'no', { closeMs: 7, oneSeat: true }); assert.equal(w.ARENA_LOCK_STATE(R, t), 'no', 'a new entry refused by the seat it goes in by');
  assert.match(PAGE, /window\.ARENA_LOCK_MADE\(named\.roundIdHex, player\.order \|\| 0, reuse\.entry \|\| reuse\.committedTo \|\| null\)/);
});

// A PRESS REFUSED BESIDE A KEPT STAKE LOCKED NOTHING ITSELF (kanban #7814, seen with the real wallet frame): the lock made in this round meanwhile is the kept one's, whose entry goes in. Its own words stand
test('#7814 a press refused for the first choice, or while that is asked for, is not told as an entry the nodes did not take', () => {
  const first = firstChoiceSaid('buy Up at a price of at most 0.5, for 100 sat') + ' Another order can go in once that one is in.';
  for (const why of [first, STILL_PLACED, STAKE_CHECKED]) for (const entry of ['no', 'maybe', 'in']) assert.equal(H.notTakenWords(why, { locked: true, entry }), null, `${entry}: ${why}`);
  const card = said({ ok: false, why: first }, { locks: [{ round: R, at: 200, gone: false, entry: 'no' }] }); assert.match(card, /belongs to your first choice.*That one is sent/); assert.doesNotMatch(card, /did not take|comes back/);
  assert.match(H.notTakenWords('the seats refused the pick: expired', { locked: true, entry: 'no' }), /comes back to your wallet/, 'a refused entry of its own is told as before');
});
