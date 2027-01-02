// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAILY SYNTHETIC PLAY TEST (kanban #5112): when a run is due (00:20Z daily, after a seat roll, after a page publish, not at a high load), how
// a step's verdict is read (the kit is tools/playtest, kanban #6079; its own tests are beside it), and that the health watcher alerts a failed run once and a missing run after 26 h.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { due, verdictOf, summaryOf, STEPS, CFG } from '../../../tools/playtest/daily.mjs';
import { playableProblems, playableLines, PLAYTEST_LINES } from '../tools/health-watcher-playable.mjs';

const T = (hhmm, day = '2026-12-15') => Date.parse(`${day}T${hhmm}:00Z`);
const cfg = { ...CFG, dailyAt: '00:20', loadMax: 19, rollSettleMs: 15 * 60000 };

// owner 2026-12-20: a run also starts 15 min after the last one ended ('cycle'); `ended` keeps that out of the cases below
const ended = (hhmm) => ({ lastEndMs: T(hhmm) });

test('#5112 daily from 00:20Z once a day; held at a high load', () => {
  assert.equal(due({ nowMs: T('00:10'), state: { lastDailyDay: '2026-12-14', ...ended('00:09') }, cfg }).run, false);
  const d = due({ nowMs: T('00:20'), state: { lastDailyDay: '2026-12-14' }, cfg });
  assert.deepEqual([d.run, d.trigger, d.state.lastDailyDay], [true, 'daily', '2026-12-15']);
  assert.equal(due({ nowMs: T('03:00'), state: { ...d.state, ...ended('02:50') }, cfg }).run, false, 'once a day');
  const h = due({ nowMs: T('00:30'), state: { lastDailyDay: '2026-12-14' }, load: 25, cfg });
  assert.equal(h.run, false); assert.match(h.why, /held: load 25/); assert.equal(h.state.lastDailyDay, '2026-12-14', 'tried again at the next tick');
});

test('#5112 after a seat roll: skipped until the newest seat is up 15 min, then one run', () => {
  const st = { lastDailyDay: '2026-12-15', rollSeenMs: T('09:00') };
  const all = [T('10:00'), T('10:05'), T('10:10')];
  assert.match(due({ nowMs: T('10:20'), state: st, starts: all, cfg }).why, /^SKIPPED \(roll\)/);
  const d = due({ nowMs: T('10:26'), state: st, starts: all, cfg });
  assert.deepEqual([d.run, d.trigger], [true, 'roll']);
  assert.equal(due({ nowMs: T('10:40'), state: { ...d.state, ...ended('10:39') }, starts: all, cfg }).run, false, 'the same roll runs once');
  assert.equal(due({ nowMs: T('10:40'), state: st, starts: [...all.slice(0, 2), null], cfg }).run, false, 'a seat that does not answer: skipped');
});

test('#5112 after a page publish: the new login page the same on two ticks', () => {
  const st = { lastDailyDay: '2026-12-15', pageHash: 'aa', ...ended('11:59') };
  const a = due({ nowMs: T('12:00'), state: st, pageHash: 'bb', cfg });
  assert.equal(a.run, false); assert.equal(a.state.pageCandidate, 'bb');
  const b = due({ nowMs: T('12:10'), state: a.state, pageHash: 'bb', cfg });
  assert.deepEqual([b.run, b.trigger, b.state.pageHash], [true, 'page', 'bb']);
});

test('#5112 a step\'s verdict: its STEP line and exit code; a kill or a crash is a failure by name', () => {
  assert.equal(verdictOf('x\n#5112 STEP {"ok":true,"step":"play","why":null}\n', 0).ok, true);
  assert.equal(verdictOf('#5112 STEP {"ok":true,"step":"play"}', 1).ok, false);
  assert.match(verdictOf('#2905 timeout after 1500 s', 124).why, /timed out/);
  assert.match(verdictOf('Error: boom\n', 1).why, /exited 1 without a verdict: Error: boom/);
  // paid rounds only (owner 2026-12-16), and Orange Pill Run's free day round; no updown-free (kanban #4901: none is listed)
  assert.deepEqual(STEPS.map((s) => s[0]), ['updown-paid', 'nextblock-paid', 'opr-free']);   // kanban #8439: no Rock Paper Scissors step
});

test('#5112 the watcher alerts each failed line once, and no run for 26 h; a pass is one quiet line', () => {
  const at = T('00:20');
  const failed = summaryOf({ atMs: at, trigger: 'daily', steps: [{ name: 'rps-free', ok: true }, { name: 'opr-free', ok: false, step: 'play', why: 'the hosted client says: protocol version 41, this build speaks 1, 2', shot: '/x/05-client-error.png' }] });
  // one alert a line (kanban #6044), by the line's name; a line the run did not test is seen without an alert, so an alert of it stays open
  const of = (playtest, nowMs, streak) => playableProblems({ nowMs, duty: [], lists: [], playtest }, { problems: [], streak: () => streak, confirm: 2 });
  const all = of(failed, at + 3600000, 1), ps = all.filter((p) => p.alert);
  assert.equal(ps.length, 1); assert.equal(ps[0].key, 'playtest:opr-free');
  assert.deepEqual(all.filter((p) => !p.alert).map((p) => p.key), PLAYTEST_LINES.filter((n) => n !== 'opr-free').map((n) => `playtest:${n}`));
  assert.match(ps[0].title, /daily play test FAILED: opr-free \(daily, 00:20Z\)/);
  assert.match(ps[0].lines[0], /opr-free at play: the hosted client says: protocol version 41.*shot \/x\/05-client-error\.png/);
  const passed = { ...summaryOf({ atMs: at, trigger: 'daily', steps: [{ name: 'rps-paid', ok: true, word: 'PLAYED AND PAID' }] }), endMs: String(at + 600000) };
  assert.deepEqual(of(passed, at + 3600000, 1).filter((p) => p.alert), []);
  assert.deepEqual(playableLines({ nowMs: at, duty: [], lists: [], playtest: passed }), ['play test 12-15T00:20Z (daily): rps-paid PASS PLAYED AND PAID']);
  const stale = of(passed, at + 27 * 3600000, 2).filter((p) => p.alert);
  assert.deepEqual(stale.map((p) => [p.key, p.alert]), [['playtest-stale', true]]);
});

test('#6079 the watcher: a round whose money is not in yet is no alert and no pass; the red money verdict later is one of its own', () => {
  const at = T('00:20'), look = (playtest) => playableProblems({ nowMs: at + 3600000, duty: [], lists: [], playtest }, { problems: [], streak: () => 1, confirm: 2 });
  const pending = summaryOf({ atMs: at, trigger: 'daily', steps: [{ name: 'rps-paid', ok: false, pending: true, step: 'money', why: 'PENDING-MONEY: x', round: 'ab', word: 'PLAYED' }] });
  assert.deepEqual(look(pending).filter((p) => p.alert), []);
  assert.deepEqual(playableLines({ nowMs: at, duty: [], lists: [], playtest: pending }), ['play test 12-15T00:20Z (daily): rps-paid PENDING-MONEY PLAYED']);
  const red = summaryOf({ atMs: at, trigger: 'daily', steps: [{ name: 'rps-paid', ok: false, step: 'money', why: 'the money is overdue', round: 'ab' }] });
  assert.deepEqual(look(red).filter((p) => p.alert).map((p) => p.key), ['playtest:rps-paid:money']);
});
