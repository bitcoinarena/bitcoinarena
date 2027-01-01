// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WATCHER'S "TOMORROW IS PLAYABLE" CHECK (kanban #5114, prevention after 2026-12-14: Orange Pill Run's 12-14 and 12-15 days were posted at 41
// for a client that reads to 40, unseen until the owner played). From committee time on the seats' GET /duty names every held series of today and
// tomorrow with its client check (#5111); the watcher alerts an unreadable one at once with the fix path, a day's first round not seated 30 min
// before its start, a grid held back and a round refused for its client - and logs one line per game and day.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, pass, report, assess } from '../tools/health-watcher.mjs';
import { playableOf, playableLines, playableProblems, seatedAt } from '../tools/health-watcher-playable.mjs';

const NOW = Date.UTC(2026, 11, 14, 13, 0, 0);          // 13:00Z, tomorrow's days posted at committee time
const TOMORROW = Date.UTC(2026, 11, 15), OPR = 'dd'.repeat(32), RPS = 'aa'.repeat(32);
const GAMES = [{ id: OPR, name: 'orange-pill-run' }, { id: RPS, name: 'rock-paper-scissors' }, { id: '0b'.repeat(32), name: 'nextblock' }];
const chk = (game, startMs, protocol, ok) => ({ series: (ok ? 'cc04af9e' : '261c222b').padEnd(64, '0'), game, version: 3, startMs: String(startMs), protocol, ok,
  why: ok ? `client 2f8e016e reads protocol ${protocol}` : `orange-pill-run@3's pinned client 2f8e016e cannot read protocol ${protocol} (it reads 1..38, 40): a round of it at ${protocol} is unplayable`,
  client: '2f8e016e'.padEnd(64, '0'), most: 40 });
const duty = (next, extra = {}) => ({ node: 'ab'.repeat(32), days: [{ period: 'today', covers: '2026-12-14', apps: [], clientCheck: [] }, { period: 'next', covers: '2026-12-15', apps: [], clientCheck: next }], ...extra });
const round = (game, startMs, seated) => ({ id: 'ee'.repeat(32), entryOpen: true, played: true, game: { id: game }, startTimeMs: String(startMs), entryCloseMs: String(startMs + 80000),
  committee: { seated: { game: seated, settlement: seated } } });

test('#5114 a posted series its client cannot read is alerted at once, with the fix path; one line per game and day', () => {
  const f = { nowMs: NOW, lists: [], duty: [duty([chk('orange-pill-run', TOMORROW, 41, false), chk('nextblock', TOMORROW, 40, true), chk('rock-paper-scissors', TOMORROW, 40, true)])] };   // kanban #8439: Rock Paper Scissors is out of the lobby, no line
  const problems = [], st = {};
  playableProblems(f, { problems, streak: (k, on) => (st[k] = on ? (st[k] || 0) + 1 : 0), confirm: 2 });
  console.log('  problems:', JSON.stringify(problems.map((p) => [p.key, p.title, p.alert])));
  assert.equal(problems.length, 1);
  assert.equal(problems[0].key, 'unreadable:2026-12-15:orange-pill-run');
  assert.equal(problems[0].alert, true, 'at once: an unreadable posting does not flap');
  assert.match(problems[0].lines[0], /cannot read protocol 41/);
  assert.match(problems[0].needs, /ARENA_DUTY_LATE_DAY=orange-pill-run:2026-12-15/);
  const lines = playableLines(f);
  console.log('  lines:', JSON.stringify(lines));
  assert.deepEqual(lines, ['Orange Pill Run 12-15: UNREADABLE 1 of 1 series (protocol 41, client 2f8e016e to 40), first 00:00Z, seated: due 23:30Z',
    'Next Block 12-15: 1 series, protocol 40 readable (client 2f8e016e to 40), first 00:00Z, seated: due 23:30Z']);
});

test('#6147 a refused client: no advice to replace it at another version', () => {
  const x = { ...chk('orange-pill-run', TOMORROW, 41, false), refused: true, most: null, why: 'orange-pill-run@3\'s pinned client is not read: a list is longer than 4096 bytes' };
  const problems = [];
  playableProblems({ nowMs: NOW, lists: [], duty: [duty([x])] }, { problems, streak: () => 1, confirm: 2 });
  assert.equal(problems.length, 1);
  assert.match(problems[0].lines[0], /list is longer than 4096 bytes/);
  assert.match(problems[0].needs, /no other protocol version helps/);
  assert.doesNotMatch(problems[0].needs, /ARENA_DUTY_LATE_DAY|emergency grid/);
});

test('#5114 the day\'s first round is seated 30 min before its start: not seated -> alerted after the confirm passes; seated -> quiet', () => {
  const at = TOMORROW - 25 * 60000;
  const unseated = { nowMs: at, lists: [{ games: GAMES, rounds: [round(OPR, TOMORROW, false)] }], duty: [duty([chk('orange-pill-run', TOMORROW, 40, true)])] };
  const st = {}, streak = (k, on) => (st[k] = on ? (st[k] || 0) + 1 : 0);
  let ps = playableProblems(unseated, { problems: [], streak, confirm: 2 });
  assert.equal(ps.length, 1); assert.equal(ps[0].key, 'unseated:2026-12-15:orange-pill-run'); assert.equal(ps[0].alert, false, 'first pass: not yet');
  assert.match(ps[0].title, /first round 00:00Z not seated 25 min before start/);
  ps = playableProblems(unseated, { problems: [], streak, confirm: 2 });
  assert.equal(ps[0].alert, true, 'second pass: alerted');
  assert.equal(seatedAt(unseated.lists, 'orange-pill-run', TOMORROW), false);
  const seated = { ...unseated, lists: [{ games: GAMES, rounds: [round(OPR, TOMORROW, true)] }] };
  assert.deepEqual(playableProblems(seated, { problems: [], streak, confirm: 2 }), []);
  assert.match(playableLines(seated)[0], /seated yes$/);
  assert.deepEqual(playableProblems({ ...unseated, nowMs: TOMORROW - 40 * 60000 }, { problems: [], streak, confirm: 2 }), [], '40 min before: not due yet');
});

test('#5114 a grid a duty held back and a round a seat refused for its client are alerted', () => {
  const f = { nowMs: NOW, lists: [], duty: [duty([], {
    notPosted: [{ atMs: String(NOW - 60000), game: 'orange-pill-run', why: 'client 2f8e016e cannot read protocol 41 (it reads up to 40)', protocol: 41, most: 40 }],
    clientRefusals: [{ atMs: String(NOW - 120000), round: '04a7a92e'.padEnd(64, '0'), game: 'orange-pill-run@3', protocol: 41, most: 40, why: 'orange-pill-run@3\'s pinned client 2f8e016e cannot read protocol 41' },
      { atMs: String(NOW - 2 * 3600000), round: 'd1d716af'.padEnd(64, '0'), game: 'orange-pill-run@2', protocol: 41, most: 40, why: 'old' }] })] };
  const ps = playableProblems(f, { problems: [], streak: () => 1, confirm: 2 });
  assert.deepEqual(ps.map((p) => [p.key, p.alert]), [['not-posted:orange-pill-run', true], ['client-refused:orange-pill-run', true]]);
  assert.match(ps[1].title, /1 round\(s\) refused/, 'only the last hour\'s refusals');
});

test('#5114 seats not yet on #5111 serve no client check: said in the line, nothing alerted', () => {
  const f = { nowMs: NOW, lists: [], duty: [{ days: [{ period: 'next', covers: '2026-12-15', apps: [] }] }] };
  assert.equal(playableOf(f.duty).served, false);
  assert.deepEqual(playableLines(f), ['client check: not served by the duty seats yet (kanban #5111 not rolled)']);
  assert.deepEqual(playableProblems(f, { problems: [], streak: () => 1 }), []);
});

test('#5114 the watcher\'s pass alerts it and its log line carries the per-game lines', async () => {
  const d = duty([chk('orange-pill-run', TOMORROW, 41, false)]);
  const io = { now: () => NOW, loadavg: async () => [1, 1, 1], identity: async () => ({ ok: true, key: 'ab'.repeat(32) }), units: async () => ({}),
    get: async (base, path) => (path === '/duty' ? { ok: true, body: d } : path === '/rounds?next=8' ? { ok: true, body: { games: GAMES, rounds: [] } } : path === '/pending' ? { ok: true, body: { tip: 1, txs: [] } } : { ok: false, why: 'HTTP 404' }),
    minercCheck: async () => ({ listed: [], missing: [] }), post: async (t) => { posted.push(t); } };
  const posted = [];
  const cfg = config({ HW_STATE: '/nonexistent/hw.json', HW_HOST_SEATS: 'http://127.0.0.1:31221', HW_MAC_SEATS: '', HW_GATEWAYS: '' }, []);
  const r = await pass(io, cfg, {});
  assert.ok(r.problems.some((p) => p.key === 'unreadable:2026-12-15:orange-pill-run' && p.alert));
  assert.ok(posted.some((t) => /Orange Pill Run 12-15: posted round\(s\) its client cannot read/.test(t)), `posted: ${posted.join(' | ')}`);
  const line = JSON.parse(report(r, cfg).split('\n')[0]);
  assert.deepEqual(line.playable, ['Orange Pill Run 12-15: UNREADABLE 1 of 1 series (protocol 41, client 2f8e016e to 40), first 00:00Z, seated: due 23:30Z']);
});

test('#5114 (12-19) labelled by the day the first round starts, not by /duty covers; gone from the listing after its start = started, no alert', () => {
  // the 12-15 00:00Z primary held under a day entry that covers 12-16 (as the live /duty served it for 12-19 on 12-19)
  const d = { node: 'ab'.repeat(32), days: [{ period: 'next', covers: '2026-12-16', apps: [], clientCheck: [chk('orange-pill-run', TOMORROW, 40, true)] }] };
  const before = { nowMs: TOMORROW - 10 * 60000, lists: [{ games: GAMES, rounds: [round(OPR, TOMORROW, false)] }], duty: [d] };
  const st = {}, streak = (k, on) => (st[k] = on ? (st[k] || 0) + 1 : 0);
  const ps = playableProblems(before, { problems: [], streak, confirm: 2 });
  assert.match(ps[0].title, /^Orange Pill Run 12-15: first round 00:00Z not seated 10 min before start/);
  assert.match(ps[0].needs, /ARENA_DUTY_LATE_DAY=orange-pill-run:2026-12-15/);
  assert.match(playableLines(before)[0], /^Orange Pill Run 12-15: .*NOT SEATED$/);
  // 5 min after its start the listing no longer has it (another round of another game is listed): started, nothing alerted
  const after = { ...before, nowMs: TOMORROW + 5 * 60000, lists: [{ games: GAMES, rounds: [round(RPS, TOMORROW + 15 * 60000, true)] }] };
  assert.deepEqual(playableProblems(after, { problems: [], streak, confirm: 2 }), []);
  assert.match(playableLines(after)[0], /^Orange Pill Run 12-15: .*, started$/);
  // before its start and not listed: still NOT LISTED
  const unlisted = { ...after, nowMs: TOMORROW - 5 * 60000 };
  assert.match(playableLines(unlisted)[0], /NOT LISTED$/);
  assert.match(playableProblems(unlisted, { problems: [], streak, confirm: 2 })[0].title, /not listed 5 min before start/);
});

// kanban #6147: a client a seat refuses (past a limit) reads no protocol version, so no alert advises a replacement at its version; one held for
// its VERSION still is. The alerts about an app with nothing to play keep their grid advice and name a refusal in one more line. Through assess()
const NOT_READ = 'orange-pill-run@3\'s pinned client is not read: a list is longer than 4096 bytes';
const kind = (refused) => (refused ? { why: NOT_READ, most: null, refused: true } : { why: 'orange-pill-run@3\'s pinned client 2f8e016e cannot read protocol 41', most: 40 });
const held = (refused, startMs = TOMORROW) => ({ ...chk('orange-pill-run', startMs, 41, false), ...kind(refused) });
const kept = (refused) => ({ atMs: String(NOW - 60000), round: '04a7a92e'.padEnd(64, '0'), game: 'orange-pill-run@3', protocol: 41, ...kind(refused) });
const notPosted = (refused) => ({ atMs: String(NOW - 60000), game: 'opr-key', protocol: 41, ...kind(refused) });   // the duty names it by its own key
const appAt = (state) => [{ app: 'opr-key', name: 'orange-pill-run', role: 'primary', state, postings: [] }];
const dayOfDuty = (period, state, clientCheck = []) => ({ period, covers: period === 'today' ? '2026-12-14' : '2026-12-15', apps: appAt(state), clientCheck });
const LIMIT = /pinned client is within the list limits/;
const CFG = config({ HW_STATE: '/nonexistent/hw.json', HW_HOST_SEATS: 'http://127.0.0.1:31221', HW_MAC_SEATS: '', HW_GATEWAYS: '' }, []);
const alertOf = (key, days, extra = {}, { nowMs = NOW, state = {}, rounds = [] } = {}) => {
  const f = { nowMs, load: [1, 1, 1], seats: [], units: {}, games: GAMES, lists: [{ games: GAMES, rounds }], duty: [{ node: 'ab'.repeat(32), days, ...extra }],
    pending: [], answering: [], gateways: [], gatewayMoves: [], planned: [], rolls: [] };
  const p = assess(f, state, CFG).problems.find((x) => x.key.startsWith(key));
  assert.ok(p, `no ${key} alert`);
  return p;
};
const openSeen = () => ({ openSeen: { 'orange-pill-run': NOW - 3 * 3600000 } });
const HINT = /^also seen: orange-pill-run@3's pinned client is not read: a list is longer than 4096 bytes \(refused(, last at \d\d-\d\d \d\d:\d\dZ)?\)$/;
// the three alerts about an app with nothing to play: their advice is the same whatever the seats refuse
const NOTHING_TO_PLAY = {
  'no posting': ['emergency grid for 12-14, see #757', (extra, clientCheck) => alertOf('posting:2026-12-14', [dayOfDuty('today', 'due', clientCheck)], extra)],
  seating: ['emergency grid on a clean census, see #757', (extra, clientCheck) => alertOf('seating', [dayOfDuty('today', 'posted', clientCheck)], extra)],
  'no open round': ['the day\'s series checked, an emergency grid the seats take', (extra, clientCheck) => alertOf('no-open:', [dayOfDuty('today', 'posted', clientCheck)], extra, { state: openSeen() })],
};
const hintsOf = (p) => p.lines.filter((l) => l.startsWith('also seen:'));

for (const [what, alert] of [
  ['not-posted', (r) => alertOf('not-posted:', [], { notPosted: [notPosted(r)] })],
  ['client-refused', (r) => alertOf('client-refused:', [], { clientRefusals: [kept(r)] })],
  ['unseated', (r) => alertOf('unseated:', [dayOfDuty('next', 'posted', [held(r)])], {}, { nowMs: TOMORROW - 25 * 60000 })],
]) {
  test(`#6147 the ${what} alert: a refused client is told its limit, one held for its version keeps its advice`, () => {
    const refused = alert(true);
    assert.match(refused.needs, LIMIT);
    assert.doesNotMatch(refused.needs, /ARENA_DUTY_LATE_DAY|emergency grid/);
    assert.match([refused.title, ...refused.lines].join('\n'), /list is longer than 4096 bytes/, 'the limit is named above the advice');
    const version = alert(false);
    assert.match(version.needs, /ARENA_DUTY_LATE_DAY/);
    assert.doesNotMatch([version.needs, version.title, ...version.lines].join('\n'), /list limits|is longer than/);
  });
}

for (const [what, [needs, alert]] of Object.entries(NOTHING_TO_PLAY)) {
  test(`#6147 the ${what} alert: its grid advice stays, a refused client is one more line, one held for its version adds none`, () => {
    for (const [from, extra, clientCheck] of [
      ['a grid not posted', (r) => ({ notPosted: [notPosted(r)] }), () => []],
      ['a refused round', (r) => ({ clientRefusals: [kept(r)] }), () => []],
      ['a held series', () => ({}), (r) => [held(r, NOW + 3600000)]],
    ]) {
      const refused = alert(extra(true), clientCheck(true));
      assert.equal(refused.needs, needs, from);
      assert.equal(hintsOf(refused).length, 1, from);
      assert.match(hintsOf(refused)[0], HINT, from);
      const version = alert(extra(false), clientCheck(false));
      assert.equal(version.needs, needs, from);
      assert.deepEqual(hintsOf(version), [], from);
    }
  });
}

// the review's four cases: a refusal is not why nothing is posted, so the grid advice must stand
const hoursAgo = (h) => String(NOW - h * 3600000);
const otherDev = 'orange-pill-run@1\'s pinned client is not read: a list is longer than 4096 bytes';
for (const [what, extra, hint] of [
  ['v3 past a limit, refused 26 h ago, a good v4 hosted and today not posted', { clientRefusals: [{ ...kept(true), atMs: hoursAgo(26) }] }, /refused, last at 12-13 11:00Z/],
  ['the same with a fresh offer of v3 by a stranger', { clientRefusals: [{ ...kept(true), atMs: hoursAgo(26) }, { ...kept(true), round: 'cc04af9e'.padEnd(64, '0'), atMs: hoursAgo(0) }] }, /refused, last at 12-14 13:00Z/],
  ['a same-named game of another developer', { clientRefusals: [{ ...kept(true), game: 'orange-pill-run@1', why: otherDev }] }, /orange-pill-run@1's pinned client/],
  ['only an old notPosted entry left', { notPosted: [{ ...notPosted(true), atMs: hoursAgo(26) }] }, /refused, last at 12-13 11:00Z/],
]) {
  test(`#6147 an honest gap keeps the grid advice: ${what}`, () => {
    for (const [needs, alert] of Object.values(NOTHING_TO_PLAY)) {
      const p = alert(extra, []);
      assert.equal(p.needs, needs);
      assert.equal(hintsOf(p).length, 1, p.lines.join(' | '));
      assert.match(hintsOf(p)[0], hint);
    }
  });
}

test('#6147 an alert that covers both kinds keeps its advice; seating over two apps names only the refused one', () => {
  const both = [kept(true), { ...kept(false), round: 'cc04af9e'.padEnd(64, '0') }];
  assert.match(alertOf('client-refused:', [], { clientRefusals: both }).needs, /ARENA_DUTY_LATE_DAY/);
  assert.match(alertOf('unseated:', [dayOfDuty('next', 'posted', [held(true), held(false)])], {}, { nowMs: TOMORROW - 25 * 60000 }).needs, /ARENA_DUTY_LATE_DAY/);
  assert.match(alertOf('unreadable:', [dayOfDuty('next', 'posted', [held(true), held(false)])]).needs, /ARENA_DUTY_LATE_DAY/);
  const two = { ...dayOfDuty('today', 'posted'), apps: [...appAt('posted'), { app: 'nb', name: 'nextblock', role: 'primary', state: 'posted', postings: [] }] };
  const p = alertOf('seating', [{ ...two, clientCheck: [held(true, NOW + 3600000)] }], { notPosted: [notPosted(true)], clientRefusals: [kept(true)] });
  assert.equal(p.lines.length, 3, p.lines.join(' | '));
  assert.match(p.lines[2], HINT);
});
