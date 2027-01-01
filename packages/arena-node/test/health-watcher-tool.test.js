// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEALTH WATCHER (kanban #759): tools/health-watcher.mjs against a fake world. The #757 outage (10-28 ~10:00Z: 120 RPS, 36 Next Block,
// 16 Up/Down rounds in the hour, none seated, 2 of the 9 drawn our live seats) must alert on seating; a test host seat down must be restarted -
// and held at load >= 12 or in the seating minutes; an alert is said again at most once an hour, and "resolved" once the problem is gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, pass, assess, alertsDue, inRestartMinutes, emergencyGrid, topLine, seatName } from '../tools/health-watcher.mjs';

// 2026-10-28 10:05:50Z: :05 of a quarter - a restart minute
const NOW = Date.UTC(2026, 9, 28, 10, 5, 50);
const K = (i) => String(i).padStart(2, '0').repeat(32);
const RPS = 'aa'.repeat(32), NB = 'bb'.repeat(32), UD = 'cc'.repeat(32);
const GAMES = [{ id: RPS, name: 'rock-paper-scissors' }, { id: NB, name: 'nextblock' }, { id: UD, name: 'btc-updown-15m' }];
const TEST_HOST = [31221, 31231, 31241, 31251, 31261, 31271, 31281].map((p) => `http://127.0.0.1:${p}`);
const MAC = [6221, 6231, 6241, 6251, 6261, 6271, 6281].map((p) => `http://192.0.2.226:${p}`);
const SEATKEY = new Map([...TEST_HOST, ...MAC].map((b, i) => [b, K(i + 10)]));
// the drawn game committee of every #757 round: 2 of our seats, 7 stopped test nodes
const DRAWN = [K(10), K(17), ...Array.from({ length: 7 }, (_, i) => K(60 + i))];
let n = 0;
const round = (game, { seated = false, open = true, inMin = 5 } = {}) => {
  const start = NOW + inMin * 60000;
  return { id: (++n).toString(16).padStart(8, '0').padEnd(64, 'f'), entryOpen: open, played: true, game: { id: game, name: GAMES.find((g) => g.id === game).name },
    startTimeMs: String(start), entryCloseMs: String(start + 80000),
    committee: { drawn: { game: DRAWN, settlement: DRAWN }, seated: { game: seated, settlement: seated }, drawnCount: { game: 9, settlement: 9 } } };
};
const times = (k, f) => Array.from({ length: k }, (_, i) => f(i));
const OUTAGE = { games: GAMES, rounds: [...times(120, (i) => round(RPS, { inMin: i % 60 })), ...times(36, (i) => round(NB, { inMin: i % 60 })), ...times(4, () => round(UD)),
  ...times(12, () => round(UD, { open: false, inMin: 30 }))] };
const HEALTHY = { games: GAMES, rounds: [...times(10, (i) => round(RPS, { seated: true, inMin: i * 5 })), ...times(4, (i) => round(NB, { seated: true, inMin: i * 15 })), round(UD, { seated: true })] };
const DUTY = { days: [{ period: 'today', covers: '2026-10-28', order: [], apps: ['btc-updown-15m', 'rock-paper-scissors', 'nextblock'].map((name) => ({ name, role: 'primary', state: 'posted', postings: [{}] })) },
  { period: 'next', covers: '2026-10-29', order: [], apps: ['btc-updown-15m', 'rock-paper-scissors', 'nextblock'].map((name) => ({ name, role: 'primary', state: 'posted', postings: [{}] })) }] };

// a fake world: what each door answers, the load, the units; it records restarts, miner C appends and chat posts
function world({ rounds = OUTAGE, load = [3, 3, 3], down = [], at = NOW, duty = DUTY, pending = { tip: 157830, txs: [] }, minerList = [] } = {}) {
  const w = { now: at, load, down: new Set(down), rounds, duty, pending, minerList: new Set(minerList), restarts: [], adds: [], posts: [], nRestarts: {}, upMs: {} };
  w.io = {
    now: () => w.now,
    loadavg: async () => w.load,
    topProcs: async () => 'node 90%',
    identity: async (base) => (w.down.has(base) ? { ok: false, why: 'ECONNREFUSED' } : { ok: true, key: SEATKEY.get(base) }),
    get: async (base, path) => {
      if (w.down.has(base)) return { ok: false, why: 'ECONNREFUSED' };
      // the same listing as time goes on: every round moved by the time passed since NOW
      if (path === '/rounds?next=8') { const d = w.now - NOW; return { ok: true, body: { ...w.rounds, rounds: w.rounds.rounds.map((r) => ({ ...r, startTimeMs: String(Number(r.startTimeMs) + d), entryCloseMs: String(Number(r.entryCloseMs) + d) })) } }; }
      if (path === '/duty') return { ok: true, body: w.duty };
      if (path === '/pending') return { ok: true, body: w.pending };
      if (path === '/roles') return { ok: true, body: { nodes: [] } };
      return { ok: false, why: 'HTTP 404' };
    },
    units: async (units) => Object.fromEntries(units.map((u) => [u, { active: 'active', sub: 'running', nRestarts: w.nRestarts[u] || 0, upMs: w.upMs[u] ?? null }])),
    restartUnit: async (u) => { w.restarts.push(u); },
    minercCheck: async (txids) => ({ listed: txids.filter((t) => w.minerList.has(t)), missing: txids.filter((t) => !w.minerList.has(t)) }),
    minercAdd: async (txids) => { w.adds.push(txids); for (const t of txids) w.minerList.add(t); },
    post: async (text) => { w.posts.push(text); },
  };
  return w;
}
const CFG = config({ HW_STATE: '/nonexistent/hw.json' }, []);
const passes = async (w, k, st = {}, cfg = CFG) => { let r; for (let i = 0; i < k; i++) { r = await pass(w.io, cfg, st); st = r.state; w.now += 180000; } return { r, st }; };

test('#757: rounds listed, none seated, 2 of 9 drawn live - a seating alert on the third pass (HW_UNSEATED_PASSES), with the numbers and the runbook; no grid posted', async () => {
  const w = world();
  const first = await pass(w.io, CFG, {});
  const seat1 = first.problems.find((p) => p.key === 'seating');
  assert.ok(seat1, 'detected on the first pass');
  assert.equal(seat1.alert, false, 'not alerted on the first pass');
  assert.equal(w.posts.length, 0);
  w.now += 180000;
  const mid = await pass(w.io, CFG, first.state);
  assert.equal(mid.problems.find((p) => p.key === 'seating').alert, false, 'kanban #757 (12-18): listed but unseated waits a third pass');
  assert.equal(w.posts.length, 0);
  w.now += 180000;
  const second = await pass(w.io, CFG, mid.state);
  assert.equal(w.posts.length, 1);
  // short and scannable (2026-10-28: "weniger wall of text"): one line per app, no runbook prose, no commands, no paths
  // kanban #8439: Rock Paper Scissors is out of the lobby - its 120 unseated rounds get no line
  assert.equal(w.posts[0], [
    '[health-watcher] #757 @owner PROBLEM: no joinable rounds (next hour)',
    '• Next Block: 36 listed, 0 seated (2/9 drawn live)',
    '• Up/Down: 16 listed, 0 seated (2/9 drawn live)',
    'Tried: nothing (no automatic emergency grid)',
    'Needs: emergency grid on a clean census, see #757'].join('\n'));
  assert.equal(w.restarts.length + w.adds.length, 0, 'nothing "fixed"');
  assert.deepEqual(second.fixes, []);
  await assert.rejects(emergencyGrid(), /not posted automatically/);
});

test('#7594 a seat that is still starting is left alone; one that hangs past the time of a start is restarted', async () => {
  const down = TEST_HOST[2], unit = 'blwp-tn4-node@3.service';
  const w = world({ rounds: HEALTHY, down: [down] });
  w.upMs[unit] = 6 * 60000;
  let r = await pass(w.io, CFG, {}); w.now += 60000; w.upMs[unit] += 60000; r = await pass(w.io, CFG, r.state);
  assert.equal(w.restarts.length, 0, 'the start was thrown away');
  assert.match(r.fixes.find((x) => x.kind === 'restart-seat').blocked.join(), /started 7 min ago \(a start gets 12\)/);
  w.now += 15 * 60000; w.upMs[unit] = 22 * 60000;   // the next :03-:08 of a quarter
  r = await pass(w.io, CFG, r.state);
  assert.deepEqual(w.restarts, [unit]);
});

test('a test host seat down: restarted after two passes, one seat at a time; held at load >= 12 and in the seating minutes (kanban #2773: no alert before 10 min)', async () => {
  const down = TEST_HOST[2];
  // load 3, at :05 of the quarter: pass 1 sees it, pass 2 restarts blwp-tn4-node@3
  let w = world({ rounds: HEALTHY, down: [down, MAC[1]] });
  let r = await pass(w.io, CFG, {}); assert.equal(w.restarts.length, 0);
  w.now += 60000;
  r = await pass(w.io, CFG, r.state);
  assert.deepEqual(w.restarts, ['blwp-tn4-node@3.service']);
  const d = r.fixes.find((x) => x.kind === 'restart-seat');
  assert.deepEqual([d.unit, d.allowed], ['blwp-tn4-node@3.service', true]);
  assert.ok(!r.problems.find((p) => p.key === `seat-down:${down}`).alert, 'the restart is the answer: no alert yet');
  // the second-host seat is not ours to restart: logged, not alerted before 10 min (kanban #2773)
  assert.equal(w.posts.filter((t) => /not answering/.test(t)).length, 0, w.posts.join('\n---\n'));
  assert.deepEqual(r.problems.find((p) => p.key === `seat-down:${MAC[1]}`).tried, ['nothing (second-host seat)']);
  // the recheck: still down -> "restart did not help", alerted, not restarted again within the hour
  w.now += 120000;
  r = await pass(w.io, CFG, r.state);
  assert.equal(w.restarts.length, 1);
  assert.equal(w.posts.filter((t) => /not answering/.test(t)).length, 0, w.posts.join('\n---\n'));
  assert.deepEqual(r.problems.find((p) => p.key === `seat-down:${down}`).tried, ['restarted 10:06 UTC, still down', 'restart held (another seat just restarted, once per hour)']);

  // load 12.0 (1-min): held and alerted, with the load
  w = world({ rounds: HEALTHY, down: [down], load: [12, 11, 10] });
  r = await pass(w.io, CFG, {}); w.now += 60000; r = await pass(w.io, CFG, r.state);
  assert.equal(w.restarts.length, 0);
  const held = r.fixes.find((x) => x.kind === 'restart-seat');
  assert.equal(held.allowed, false);
  assert.match(held.blocked.join(), /1-min load 12 >= 12/);
  assert.equal(w.posts.length, 0);
  assert.deepEqual(r.problems.find((p) => p.key === `seat-down:${down}`).tried, ['restart held (load 12 >= 12)']);

  // in the seating minutes (:13): held, no alert before 20 min
  w = world({ rounds: HEALTHY, down: [down], at: Date.UTC(2026, 9, 28, 10, 12, 0) });
  r = await pass(w.io, CFG, {}); w.now += 60000; r = await pass(w.io, CFG, r.state);
  assert.equal(w.restarts.length, 0);
  assert.match(r.fixes[0].blocked.join(), /10:13 UTC is not :03-:08 of a quarter/);
  assert.equal(w.posts.length, 0);
  assert.equal(inRestartMinutes(Date.UTC(2026, 9, 28, 10, 3, 0)), true);
  assert.equal(inRestartMinutes(Date.UTC(2026, 9, 28, 10, 9, 0)), false);
  assert.equal(inRestartMinutes(Date.UTC(2026, 9, 28, 10, 59, 0)), false);

  // two seats down at once: only one restarts this pass
  w = world({ rounds: HEALTHY, down: [TEST_HOST[0], TEST_HOST[1]] });
  r = await pass(w.io, CFG, {}); w.now += 60000; r = await pass(w.io, CFG, r.state);
  assert.equal(w.restarts.length, 1);
  assert.match(r.fixes[1].blocked.join(), /another seat restarts this pass/);
});

test('dedupe: the same problem again only after an hour; resolved once it is gone two passes', async () => {
  const w = world();
  let { st } = await passes(w, 3);   // kanban #757 (12-18): listed but unseated alerts on the third pass
  assert.equal(w.posts.length, 1);
  ({ st } = await passes(w, 19, st));   // 57 min more
  assert.equal(w.posts.filter((t) => /no joinable rounds/.test(t)).length, 1, 'not again within the hour');
  ({ st } = await passes(w, 2, st));    // past the hour
  const again = w.posts.filter((t) => /no joinable rounds/.test(t));
  assert.equal(again.length, 2);
  assert.match(again[1], /^\[health-watcher\] #757 @owner STILL \(since 10:1\d UTC\): no joinable rounds \(next hour\)$/, 'one line');
  // the seats seat the rounds: one pass gone - not resolved yet; the second - resolved, once
  w.rounds = HEALTHY;
  ({ st } = await passes(w, 1, st));
  assert.ok(!w.posts.some((t) => /RESOLVED/.test(t)));
  ({ st } = await passes(w, 3, st));
  const res = w.posts.filter((t) => /RESOLVED/.test(t));
  assert.equal(res.length, 1);
  assert.match(res[0], /^\[health-watcher\] #757 @owner RESOLVED: no joinable rounds \(next hour\) \(since 10:1\d UTC, \d+ min\)$/);
  assert.deepEqual(st.alerts, {});
});

test('a post that fails is tried again on the next pass; --dry posts and fixes nothing', async () => {
  const w = world({ down: [TEST_HOST[4]] });
  let fail = true; const post = w.io.post; w.io.post = async (t) => { if (fail) throw new Error('chat HTTP 502'); return post(t); };
  let { r, st } = await passes(w, 3);   // kanban #757 (12-18): listed but unseated alerts on the third pass
  assert.ok(r.alerts.length && r.alerts.every((a) => a.ok === false));
  fail = false;
  ({ r } = await passes(w, 1, st));
  assert.ok(w.posts.some((t) => /no joinable rounds/.test(t)));
  const dry = config({ HW_STATE: '/x/hw.json', HW_DRY: '1' }, []);
  assert.equal(dry.statePath, '/x/hw.dry.json');
  const w2 = world({ down: [TEST_HOST[4]] });
  let st2;
  ({ r, st: st2 } = await passes(w2, 2, {}, dry));
  assert.ok(r.did.some((x) => x.kind === 'restart-seat' && x.dry));
  ({ r } = await passes(w2, 1, st2, dry));   // kanban #757 (12-18): listed but unseated alerts on the third pass
  assert.deepEqual([w2.posts.length, w2.restarts.length], [0, 0]);
  assert.ok(r.alerts.some((a) => a.key === 'seating' && a.dry));
});

test('pending txs: old and unlisted - appended to miner C\'s list once, rechecked; listed and stuck two hours - alerted; tip stalled', async () => {
  const T1 = '11'.repeat(32), T2 = '22'.repeat(32);
  const w = world({ rounds: HEALTHY, pending: { tip: 157830, txs: [{ txid: T1, kind: 'grid publication', game: 'nextblock', inMempool: true }, { txid: T2, kind: 'bond', confirmations: 3 }] } });
  let { r, st } = await passes(w, 12);   // 33 min: seen 30 min on the 11th pass
  assert.deepEqual(w.adds, [[T1]], 'only the unconfirmed one, once');
  ({ r, st } = await passes(w, 5, st));
  assert.equal(w.adds.length, 1);
  assert.equal(st.fixes['minerc-add'].recheck, 'helped');
  ({ r, st } = await passes(w, 26, st)); // past two hours: listed and still unconfirmed, and no block for 90 min
  assert.ok(w.posts.some((t) => /^\[health-watcher\] #759 .*PROBLEM: 1 listed tx\(s\) unconfirmed for \d+ min/.test(t) && /• 11111111 grid publication Next Block, \d+ min/.test(t)));
  assert.ok(w.posts.some((t) => /PROBLEM: no new block for \d+ min \(tip 157830\)/.test(t)));
});

test('posting: tomorrow unposted after 18:00Z and today unposted are problems; load above 12 is alerted; a crash-looping seat is alerted', async () => {
  const duty = structuredClone(DUTY);
  duty.days[1].apps[2].state = 'due'; duty.days[1].apps[2].postings = [];
  const w = world({ rounds: HEALTHY, duty, at: Date.UTC(2026, 9, 28, 19, 4, 0), load: [13.1, 14.2, 15.7] });
  w.nRestarts['blwp-tn4-node@1.service'] = 12;
  const { st } = await passes(w, 2);
  assert.ok(w.posts.some((t) => /PROBLEM: no posting tomorrow \(10-29\): Next Block\n• primary due\nTried: nothing \(no automatic emergency grid\)\nNeeds: emergency grid for 10-29, see #757$/.test(t)));
  assert.ok(w.posts.some((t) => /PROBLEM: test host load 15\.7 \(15 min\) > 12\ntop: node 90%\nTried: nothing \(no safe automatic cut\)\nNeeds: heavy jobs stopped or moved, see #759$/.test(t)));
  // before 18:00Z tomorrow's posting is not late yet
  const early = assess({ nowMs: Date.UTC(2026, 9, 28, 12, 4, 0), load: [1, 1, 1], seats: [], units: {}, lists: [HEALTHY], games: GAMES, duty: [duty], pending: [], answering: [], minerc: null }, {}, CFG);
  assert.ok(!early.problems.some((p) => p.key.startsWith('posting:')));
  // today with no posting for an app is a problem at any hour
  const today = structuredClone(DUTY); today.days[0].apps[1].state = 'missed'; today.days[0].apps[1].postings = [];
  today.days[0].apps[2].state = 'missed'; today.days[0].apps[2].postings = [];
  const t = assess({ nowMs: Date.UTC(2026, 9, 28, 1, 4, 0), load: [1, 1, 1], seats: [], units: {}, lists: [HEALTHY], games: GAMES, duty: [today], pending: [], answering: [], minerc: null }, {}, CFG);
  assert.deepEqual(t.problems.filter((p) => p.key.startsWith('posting:')).map((p) => p.title), ['no posting today (10-28): Next Block']);   // kanban #8439: none for Rock Paper Scissors, which is missed here too
  // NRestarts 12 -> 16 in the hour
  let s = st; ({ st: s } = await passes(w, 1, s));
  w.nRestarts['blwp-tn4-node@1.service'] = 16;
  await passes(w, 1, s);
  assert.ok(w.posts.some((t) => /PROBLEM: seat 1 crash-looping\n• 4 restarts in \d+ min \(NRestarts 12 -> 16\)/.test(t)), w.posts.join("\n---\n"));
  assert.equal(alertsDue([], { alerts: {} }, CFG, NOW).length, 0);
});

test('importing the tool does nothing: no read, no timer', async () => {
  const before = process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length;
  await import('../tools/health-watcher.mjs?again');
  assert.equal(process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length, before);
});

test('names for the chat: seats by number, the top processes as "seat 6 70%"', () => {
  assert.deepEqual([seatName('http://127.0.0.1:31221'), seatName('http://127.0.0.1:31281'), seatName('http://192.0.2.226:6241'), seatName('http://x.example:9000')],
    ['seat 1', 'seat 7', 'second-host seat 3', 'x.example:9000']);
  const ps = ['69.2 /home/arena/.nvm/versions/node/v24.15.0/bin/node src/main.js 31271 /home/arena/blwp-testnet4/node-6.db',
    '68.4 /home/arena/.nvm/versions/node/v24.15.0/bin/node src/main.js 31221 /home/arena/blwp-testnet4/node-1.db',
    '51.1 /srv/arena/bitcoin-31.1/bin/bitcoind -datadir=/srv/arena/tn4 -printtoconsole',
    '50.8 /home/arena/.nvm/versions/node/v24.15.0/bin/node tools/market-bot.mjs --x', '3.0 [chrome] <defunct>'].join('\n');
  assert.equal(topLine(ps), 'seat 6 69%, seat 1 68%, bitcoind 51%, node market-bot.mjs 51%');
});

// KANBAN #3380 (2026-11-22): Next Block was posted every day from 11-21, every seat refused its series, no seat listed a round - unseen ~2 days
test('#3380 an app posted today with no open round for 2 h is red, to the chat and to Signal; an open round clears it', async () => {
  const noNb = { games: GAMES, rounds: HEALTHY.rounds.filter((r) => r.game.id !== NB) };
  const w = world({ rounds: noNb, load: [1, 1, 1] });
  const sent = [];
  w.io.signal = async (text) => { sent.push(text); };
  const cfg = { ...CFG, signal: { ...CFG.signal, to: '+00000000000' } };
  let st = {};
  const firsts = await passes(w, 30, st, cfg);   // 30 passes x 3 min = 90 min: not yet
  assert.ok(!firsts.r.problems.some((p) => p.key === 'no-open:nextblock'), 'under 2 h: nothing');
  const later = await passes(w, 12, firsts.st, cfg);   // past 2 h
  const p = later.r.problems.find((x) => x.key === 'no-open:nextblock');
  assert.ok(p, JSON.stringify(later.r.problems.map((x) => x.key)));
  assert.match(p.title, /Next Block: posted, but no open round for \d+ min/);
  assert.ok(sent.some((t) => /Next Block/.test(t)), 'the alert reached Signal');
  assert.ok(!later.r.problems.some((x) => x.key === 'no-open:rock-paper-scissors'), 'an app with open rounds is not named');
  w.rounds = HEALTHY;
  const back = await passes(w, 1, later.st, cfg);
  assert.ok(!back.r.problems.some((x) => x.key === 'no-open:nextblock'), 'an open round clears it');
});

test('#757 (12-18): posted but nothing listed still alerts on the second pass; HW_UNSEATED_PASSES sets the wait for listed-but-unseated', async () => {
  assert.equal(CFG.unseatedPasses, 3);
  const w = world({ rounds: { games: GAMES, rounds: [] } });
  const first = await pass(w.io, CFG, {});
  assert.equal(first.problems.find((p) => p.key === 'seating').alert, false);
  w.now += 180000;
  const second = await pass(w.io, CFG, first.state);
  assert.equal(second.problems.find((p) => p.key === 'seating').alert, true, 'nothing listed: HW_CONFIRM_PASSES (2)');
  // listed but unseated, HW_UNSEATED_PASSES=2: back to the second pass
  const cfg2 = config({ HW_STATE: '/nonexistent/hw.json', HW_UNSEATED_PASSES: '2' }, []);
  const w2 = world();
  const a = await pass(w2.io, cfg2, {});
  w2.now += 180000;
  const b = await pass(w2.io, cfg2, a.state);
  assert.equal(b.problems.find((p) => p.key === 'seating').alert, true);
});

test('a day served by another posting is not "no posting" (kanban #6778): both of its own were missed, its series is held and its client reads it', () => {
  const day = (clientCheck) => ({ days: [{ period: 'today', covers: '2026-10-28', order: [], clientCheck, apps: [{ name: 'btc-updown-15m', role: 'primary', state: 'missed' }, { name: 'btc-updown-15m', role: 'backup', state: 'missed' }] }] });
  const said = (clientCheck) => assess({ nowMs: NOW, load: [1, 1, 1], seats: [], units: {}, lists: [HEALTHY], games: GAMES, duty: [day(clientCheck)], pending: [], answering: [], minerc: null }, {}, CFG).problems.filter((p) => p.key.startsWith('posting:')).map((p) => p.title);
  const chk = (game, ok) => ({ series: 'ab'.repeat(32), game, version: 33, startMs: String(NOW), protocol: 41, ok });
  assert.deepEqual(said([chk('btc-updown-15m', true)]), []);
  // still said: nothing held, another game's series only, or one its client can not read
  for (const c of [[], undefined, [chk('nextblock', true)], [chk('btc-updown-15m', false)]]) assert.equal(said(c).length, 1);
});
