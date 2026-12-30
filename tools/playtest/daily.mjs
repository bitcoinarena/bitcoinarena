#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE DAILY SYNTHETIC PLAY TEST (kanban #5112, prevention after 2026-12-14: Orange Pill Run, Up/Down and Next Block were each broken for hours
 * before a player saw it). On a test machine only (headless Chrome, never the host the seats run on), from a scheduler every 10 min (--tick): it runs
 *   - every day once from 00:20Z,
 *   - after every seat roll or restart (a public seat's GET /release startedAtMs newer than the last run),
 *   - never while seats roll (owner 2026-12-20): a seat that does not answer or started < 15 min ago -> SKIPPED; it starts by itself
 *     on the first tick once every seat (L and M) is up 15 min,
 *   - after every page publish (the login page's bytes changed, the same new bytes two ticks in a row),
 * only while the test machine's 1-min load is under PLAYTEST_LOAD_MAX (19), one Chrome at a time (a lock file, canary-timeout.pl).
 * Each step is one game as a player plays it: login page -> seat -> new wallet -> join -> a signed result (RPS with two players, Up/Down), or the
 * hosted client reading the round (a day round: Orange Pill Run, Next Block); free and paid. The run's JSON goes to the test host
 * (PLAYTEST_PUSH, scp) where the health watcher reads it and alerts #code on a failure only (health-watcher-playable.mjs, kanban #5114).
 *
 *   node tools/playtest/daily.mjs --tick      decide, run when due (scheduler)
 *   node tools/playtest/daily.mjs --now [step,...]   run now (all steps, or the named ones)
 *   node tools/playtest/daily.mjs --money     look at the PENDING-MONEY rounds again now
 */
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { loadavg } from 'node:os';
import { moneyVerdict, needsWallets, recheck, PENDING } from './money.mjs';
import { judged, lineOf, dayVerdict, NOT_PLAYED } from './judge.mjs';
import { waitClean, watchLine, lineJudged } from './line-watch.mjs';
import { SEATS, withSeats, wordsFile } from './money-read.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOME = process.env.HOME;
export const CFG = {
  dir: process.env.PLAYTEST_DIR || join(HOME || '', 'arena-playtest'),
  seats: SEATS,
  page: process.env.PLAYTEST_PAGE || 'https://arena-verify.github.io/login.html',
  lock: process.env.PLAYTEST_LOCK || join(process.env.PLAYTEST_DIR || join(HOME || '', 'arena-playtest'), 'browser.lock'),
  timeoutPl: process.env.PLAYTEST_TIMEOUT_PL || join(HERE, '..', '..', 'packages', 'arena-node', 'tools', 'canary', 'canary-timeout.pl'),
  push: process.env.PLAYTEST_PUSH || '',   // e.g. user@test-host:path/playtest.json
  loadMax: Number(process.env.PLAYTEST_LOAD_MAX || 19),
  dailyAt: process.env.PLAYTEST_DAILY_AT || '00:20',
  rollSettleMs: 15 * 60000,
  skipMaxMs: 2 * 3600000,
  cycleMs: 15 * 60000,   // owner 2026-12-20: 15 min after a run ends the next one starts; only the red games while any is red
  allMaxMs: 60 * 60000,   // owner 2026-12-20: every game again at the latest 1 h after the last run of all games
  drawnSettleMs: 3 * 60000,   // owner 2026-12-20: every seat answers and has drawn its committees -> run 3 min after the last start, not 15
  parallel: process.env.PLAYTEST_PARALLEL !== '0',   // #5992 (owner 2026-12-20): the games at the same time, one browser each
  parallelMinBps: Number(process.env.PLAYTEST_PARALLEL_MIN_BPS || 4000000),   // owner 2026-12-20: below this the games run one after another
  moneyMaxMs: Number(process.env.PLAYTEST_MONEY_MAX_MIN || 180) * 60000,   // kanban #6079: a payout not in the wallet this long after its run is red
  moneyLookMs: 20 * 60000,   // a wallet is opened again at most this often
  staggerMs: Number(process.env.PLAYTEST_STAGGER_MS || 20000),   // a seat down longer than this no longer holds the play test (owner 2026-12-20: skip while rolling)
};

/** The steps, in order: [name, script, env, timeout s]. */
export const STEPS = [
  // kanban #5112 (owner 2026-12-16: "No need fuer free runden zu testen"): no rps-free, no nextblock-free - the lobby offers paid rounds only (b9d+)
  ['rps-paid', 'play-rps2.mjs', { PAID: '1' }, 1500],
  // kanban #7007: A reloads the lobby between his stake and the reveal and must win; it was run only by a kit outside the repo
  ['rps-reload', 'play-rps2.mjs', { PAID: '1', RELOAD: '1' }, 1900],
  // kanban #4901: no updown-free - Up/Down's day template posts only paid order-book rounds (none free listed), so it could never pass
  // kanban #5112 (2026-12-18): player B buys Down in the same window so A's Up order fills (no other trader on testnet)
  ['updown-paid', 'play-one.mjs', { GAMENAME: 'btc-updown-15m', TILE: 'Bitcoin Up or Down', CLICKS: '^\\s*(▲\\s*)?Up\\b||^Buy Up$', PLAYERB: '1', CLICKSB: '^\\s*Buy Down\\s*(\\d+¢|…)||^\\s*Buy Down\\s*$', MINLEFT: '300000', MAXMIN: '40', PAID: '1', LIMITLP: '60' }, 3000],
  // kanban #5947: PLAYED, not LOADONLY - Next Block's rounds are 2.5 min, so the check plays one and reads the committee's signed result for its
  // entry (DELIVERED, not a forfeit). LOADONLY passed while the browser had no WebGL and the game never loaded.
  // owner 2026-12-21 ~20:37Z: Next Block v12 without a speed cap (it needs ~860 KB/s, #6023); before: 500 KB/s, longer limits kept
  ['nextblock-paid', 'play-one.mjs', { GAMENAME: 'nextblock', TILE: 'Tick Tock, Next Block', PLAYED: '1', STEER: '1', LOSER: '1', MAXMIN: '25', PAID: '1', PLAYTEST_BW_CAP: '0' }, 2700],   // kanban #7004: driven, with a second player who pays
  // kanban #7007: PLAYED, not LOADONLY - the run is played with the space bar and the day's signature is read after the day
  ['opr-free', 'play-opr.mjs', {}, 1200],
];

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const utcHm = (ms) => new Date(ms).toISOString().slice(11, 16);

/**
 * IS A RUN DUE (pure). `state` { lastDailyDay, rollSeenMs, pageHash, pageCandidate }, `starts` every seat's startedAtMs (null: not read),
 * `pageHash` the login page's hash now (null: not read), `load` the 1-min load. -> { run: false|true, trigger, why, state }
 */
export function due({ nowMs, state = {}, starts = [], pageHash = null, load = 0, cfg = CFG, drawn = null }) {
  const st = { ...state };
  const why = [];
  let trigger = null;
  if (utcHm(nowMs) >= cfg.dailyAt && st.lastDailyDay !== utcDay(nowMs)) trigger = 'daily';
  const known = starts.filter((x) => Number.isFinite(x));
  const down = starts.length - known.length;
  const newest = known.length ? Math.max(...known) : null;
  // owner 2026-12-20: no play test while a roll runs. A seat that does not answer, or one that started less than rollSettleMs ago, means a
  // roll (or a restart) is going on: the run is SKIPPED and starts by itself on the first tick after every seat is up rollSettleMs.
  const settle = drawn === true ? cfg.drawnSettleMs : cfg.rollSettleMs;
  const rolling = down > 0 || (newest !== null && nowMs - newest < settle);
  if (known.length) {
    if (st.rollSeenMs === undefined) st.rollSeenMs = newest;   // first tick: no roll known yet
    else if (newest > st.rollSeenMs) trigger = trigger || 'roll';   // any seat restarted since the last run
  }
  if (pageHash) {
    if (!st.pageHash) st.pageHash = pageHash;
    else if (pageHash !== st.pageHash) {
      if (st.pageCandidate === pageHash) trigger = trigger || 'page';
      else { st.pageCandidate = pageHash; why.push('the login page changed; run when it is the same on the next tick'); }
    }
  }
  // owner 2026-12-20: a run 15 min after the last one ended (all green -> all games; any red -> only the red ones until green, all again after 1 h)
  if (!trigger && (st.lastEndMs === undefined || nowMs - st.lastEndMs >= cfg.cycleMs)) trigger = 'cycle';
  if (trigger && rolling) {
    if (st.skipSinceMs === undefined) st.skipSinceMs = nowMs;
    const what = down ? `${down} seat(s) do not answer` : `newest seat start ${utcHm(newest)}Z`;
    if (nowMs - st.skipSinceMs < cfg.skipMaxMs) {
      return { run: false, trigger, skipped: true, why: `SKIPPED (${trigger}): a roll is running (${what}); runs by itself once every seat has drawn its committees (3 min) or is up ${cfg.rollSettleMs / 60000} min`, state: st };
    }
    why.push(`skipped since ${utcHm(st.skipSinceMs)}Z (${what}); running anyway`);
  }
  if (!trigger) { if (!rolling) delete st.skipSinceMs; return { run: false, trigger: null, why: why.join('; ') || 'nothing due', state: st }; }
  if (!(load < cfg.loadMax)) return { run: false, trigger, why: `held: load ${load} >= ${cfg.loadMax}`, state: st };
  // what the run takes as seen (written back only after the run)
  if (trigger === 'daily') st.lastDailyDay = utcDay(nowMs);
  if (known.length) st.rollSeenMs = Math.max(st.rollSeenMs ?? 0, newest);
  if (pageHash) { st.pageHash = pageHash; delete st.pageCandidate; }
  delete st.skipSinceMs;
  const red = Array.isArray(st.red) ? st.red : [];
  const names = trigger === 'cycle' && red.length && st.lastAllMs !== undefined && nowMs - st.lastAllMs < cfg.allMaxMs ? red : null;
  if (names) why.push(`only the red: ${names.join(', ')} (all again ${utcHm(st.lastAllMs + cfg.allMaxMs)}Z)`);
  return { run: true, trigger, names, why: [trigger, ...why].join('; '), state: st };
}

/** A step's verdict from its output: the last "#5112 STEP {...}" line, else a failure naming the exit. */
export function verdictOf(out, code) {
  const lines = String(out || '').split('\n').filter((l) => l.startsWith('#5112 STEP '));
  if (lines.length) { try { const v = JSON.parse(lines[lines.length - 1].slice('#5112 STEP '.length)); return { ...v, ok: v.ok === true && code === 0 }; } catch { /* below */ } }
  return { ok: false, step: 'run', why: code === 124 ? 'timed out (the whole run was killed)' : code === 75 ? 'lock busy' : `exited ${code} without a verdict: ${String(out || '').trim().split('\n').slice(-2).join(' | ').slice(0, 300)}`, round: null, result: null, shot: null };
}

/** The run's summary as the watcher reads it. */
export function summaryOf({ atMs, trigger, steps, endMs = Date.now() }) {
  // kanban #6079: a step whose money is not in yet is neither green nor red - it is listed under `pending` and looked at again by a later tick
  // kanban #7007: a step the test machine's line spoiled is neither: listed under `notJudged`, no red and no alert
  const failed = steps.filter((s) => !s.ok && !s.pending && !s.notJudged), pending = steps.filter((s) => !s.ok && s.pending), spoiled = steps.filter((s) => !s.ok && s.notJudged);
  return { kind: 'playtest-5112', atMs: String(atMs), endMs: String(endMs), trigger, ok: !failed.length && !pending.length, steps: steps.map(({ pendingMoney: _p, pendingDay: _d, ...s }) => s),
    ...(pending.length ? { pending: pending.map((s) => ({ name: s.name, round: s.round, why: s.why })) } : {}),
    ...(spoiled.length ? { notJudged: spoiled.map((s) => ({ name: s.name, round: s.round, why: s.why })) } : {}),
    failed: failed.map((s) => ({ name: s.name, step: s.step, why: s.why, shot: s.shot, round: s.round, ...(s.word ? { word: s.word } : {}) })) };
}

const run = (cmd, args, { env, timeoutMs }) => new Promise((ok) => {
  execFile(cmd, args, { env, timeout: timeoutMs, maxBuffer: 32 << 20, cwd: HERE }, (e, out, err) => ok({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out) + String(err) }));
});
const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(`${f}.tmp`, JSON.stringify(o, null, 1)); renameSync(`${f}.tmp`, f); };

// The dashboard (#5991, owner 2026-12-20): the run's progress, per game a status, a bar and its steps, pushed to the test host's
// playtest-dash.py (board panel + #health topic) every 20 s and at each change. PLAYTEST_DASH = user@test-host, PLAYTEST_DASH_CMD = the command.
const LABEL = { 'rps-paid': 'Rock Paper Scissors', 'rps-reload': 'Rock Paper Scissors, reload', 'updown-paid': 'Bitcoin Up or Down', 'nextblock-paid': 'Tick Tock, Next Block', 'opr-free': 'Orange Pill Run' };
const EXPECT_S = { 'rps-paid': 600, 'rps-reload': 700, 'updown-paid': 1500, 'nextblock-paid': 1800, 'opr-free': 300 };
/** Hosts whose name is never written on the dashboard (PLAYTEST_PRIVATE_HOSTS, a regex; default: names of a private network). */
const PRIVATE_HOST = new RegExp(process.env.PLAYTEST_PRIVATE_HOSTS || '\\.(internal|local|lan)$');
/** A step's output line as a player would say it; null for noise (console lines, shots). Pure. */
export function pageLine(tag, seat, path, raw) {
  const txt = raw.replace(/\s+/g, ' ');
  const bal = /← ([\d,]+|–) sat/.exec(txt), coming = /([\d,]+) arriving/.exec(txt);
  const wallet = !bal ? '' : bal[1] === '–' ? 'wallet still opening' : `wallet ${bal[1]} sat${coming ? ` (+${coming[1]} arriving)` : ''}`;
  let body = txt.replace(/^.*?(?:Console )?BITCOIN ARENA\s*/, '').replace(/^←\s*(?:Arena\s*)?/, '').replace(/^.*?Back to the lobby\s*/, '');
  const where = path === '/play/' ? 'in the game' : 'in the lobby';
  const u = [`${tag ? tag + ': ' : ''}${where} on ${seat}`, wallet, body].filter(Boolean).join(' · ');
  return u.length > 200 ? u.slice(0, 199) + '…' : u;
}
export function readable(line) {
  const m = /^#5112 \d\d:\d\d:\d\dZ \d+s (.*)$/.exec(String(line).trim());
  if (!m) return null;
  let t = m[1];
  if (/^(SHOT|candidates|STEP )/.test(t) || /^[AB]? ?console /.test(t)) return null;
  let r;
  if ((r = /^([AB]) pick index \d+ (\S+)/.exec(t))) return `${r[1]}: picked ${r[2]} as home base`;
  if ((r = /^([AB]) create clicked/.exec(t))) return `${r[1]}: creating a wallet`;
  if ((r = /^([AB]) create step .*?(Creating your wallet|Checking that your username|Why\? Before you go to a node)/.exec(t))) return `${r[1]}: login page - ${r[2] === 'Why? Before you go to a node' ? 'checking the node' : r[2].toLowerCase()}`;
  if (/^([AB]) create step /.test(t)) return null;
  if ((r = /^([AB]) at https:\/\/([^./]+)\.[^ ]*?(\/site\/\S*)? (\d+s) after create/.exec(t))) return `${r[1]}: on ${r[2]}, ${r[4]} after the wallet`;
  // owner 2026-12-20 ("auch bei den anderen Apps"): every frequent step line in plain words
  const P = (x) => (x ? x + ': ' : '');
  const short = (u) => { try { const x = new URL(u); return `${x.pathname.replace(/^\/+/, '') || 'start page'} from ${PRIVATE_HOST.test(x.host) ? 'a private address' : x.host.split('.')[0]}`; } catch { return u.slice(0, 60); } };
  if ((r = /^ROUND ([0-9a-f]{8})[0-9a-f]* start (\S+)(?: end (\S+))? free (true|false)/.exec(t))) return `round ${r[1]} ${r[3] ? `from ${r[2].slice(11, 16)} to ${r[3].slice(11, 16)}Z` : `starts ${r[2].slice(11, 16)}Z`}, ${r[4] === 'true' ? 'free' : 'paid'}`;
  if ((r = /^REQFAIL (\S+) (\S+) (\S+)/.exec(t))) return `a request failed: ${short(r[2])} (${r[3].replace('net::', '')})`;
  if ((r = /^HTTP (\d+) (\S+) (\S+)/.exec(t))) return `${short(r[3])} answered ${r[1]}`;
  if ((r = /^([AB]) clicked Verify later/.exec(t))) return `${r[1]}: backup check skipped (verify later)`;
  if ((r = /^([AB]) PLAYS round ([0-9a-f]{8})/.exec(t))) return `${r[1]}: plays round ${r[2]}`;
  if ((r = /^([AB]) clicked Play,? the page picked ([0-9a-f]{8})/.exec(t))) return `${r[1]}: pressed Play, round ${r[2]}`;
  if ((r = /^([AB]) clicked Play/.exec(t))) return `${r[1]}: pressed Play`;
  if ((r = /^([AB]) MOVED (\S+)/.exec(t))) return `${r[1]}: chose ${r[2]}`;
  if ((r = /^([AB]) opened with words (\S+)/.exec(t))) return `${r[1]}: opened its saved wallet on ${r[2]}`;
  if ((r = /^WEBGL (\{.*\})/.exec(t))) { let w = {}; try { w = JSON.parse(r[1]); } catch { /* raw */ } return w.webgl2 ? 'the browser has WebGL 2' : 'the browser has NO WebGL 2'; }
  if ((r = /^rounds of (\S+) (\d+) candidates (\d+)/.exec(t))) return `found ${r[2]} listed round(s) of ${r[1]}, ${r[3]} to join`;
  if ((r = /^([AB]?) ?#\d+ faucet before (\S+) after (\S+) (NOT )?funded/.exec(t))) return `${P(r[1])}faucet: ${r[4] ? (r[2] === 'null' ? 'nothing sent (balance not read yet)' : `nothing sent (balance ${r[2]} sat)`) : `topped up ${r[2]} -> ${r[3]} sat`}`;
  if ((r = /^([AB]) joined by itself \(its tile\) the page picked ([0-9a-f]{8})/.exec(t))) return `${r[1]}: joined round ${r[2]} from its tile`;
  if ((r = /^([AB]) PLAYCTRL framed in the lobby tab/.exec(t))) return `${r[1]}: the game opened inside the lobby tab`;
  if ((r = /^([AB]) LIMIT set: price (\S+) shares (\S+)/.exec(t))) return `${r[1]}: limit order set, price ${r[2]}, ${r[3]} shares`;
  if ((r = /^([AB]) CONFIRMED/.exec(t))) return `${r[1]}: order confirmed`;
  if ((r = /^([AB]) CLICKED side \/\^?\\s\*(Buy (?:Up|Down))/.exec(t))) return `${r[1]}: pressed ${r[2]}`;
  if ((r = /^([AB]) CLICKED side .*?(Up|Down)/.exec(t))) return `${r[1]}: pressed Buy ${r[2]}`;
  if ((r = /^([AB]) kept this wallet/.exec(t))) return `${r[1]}: wallet saved for the next runs`;
  if ((r = /^BYTES (\{.*\})/.exec(t))) { try { const b = JSON.parse(r[1]); return `downloaded ${b.totalKB >= 1024 ? (b.totalKB / 1024).toFixed(1) + ' MB' : b.totalKB + ' KB'} (websockets ${b.wsKB} KB); most from ${b.top.slice(0, 3).join(', ')}`; } catch { return 'download count unreadable'; } }
  // owner 2026-12-20: a PAGE line is a snapshot of the page text - say where the player is, the wallet balance, and what the page says
  if ((r = /^(?:([AB]) ?)?PAGE https:\/\/([^./]+)\.\S*?(\/play\/|\/site\/)\S* :: (.*)$/.exec(t))) return pageLine(r[1], r[2], r[3], r[4]);
  return t.length > 160 ? t.slice(0, 159) + '…' : t;
}
// #5992: a clear fault ends that game at once instead of waiting for the step's limit. Pure.
export const FATAL = [
  [/faucet[^\n]*(empty|NO_ROUTE|no route|no pool|0 ready|out of funds)/i, 'the faucet is empty'],
  [/does not support WebGL/i, 'the browser has no WebGL'],
  [/ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED[^\n]*login/i, 'the login page is not reachable'],
];
export function fatalOf(line) {
  if (/ console /.test(String(line)) && !/WebGL/.test(String(line))) return null;
  for (const [re, why] of FATAL) if (re.test(String(line))) return why;
  return null;
}
// owner 2026-12-20: Up or Down needs this much of its window (login + wallet + order, MINLEFT 300 s + 180 s)
export const UPDOWN_NEED_MS = 480000;
/** Which game next (pure): Up or Down when its window has room (or unknown, or it is the only one left), else the first other one. */
export function pickNext(names, updownLeftMs, need = UPDOWN_NEED_MS) {
  const others = names.filter((n) => n !== 'updown-paid');
  if (!names.includes('updown-paid') || !others.length) return names[0];
  if (names[0] !== 'updown-paid') return names[0] === undefined ? null : (updownLeftMs !== null && updownLeftMs >= need && names.includes('updown-paid') ? 'updown-paid' : names[0]);
  return updownLeftMs === null || updownLeftMs >= need ? 'updown-paid' : others[0];
}
/** ms left in the open paid Up or Down window, read from a seat (null: not read). */
async function updownLeftMs() {
  for (const s of CFG.seats.slice(0, 3)) {
    try {
      const r = await fetch(`${s}/rounds?next=12`, { signal: AbortSignal.timeout(20000) }); const d = await r.json(); const now = Number(d.nowMs) || Date.now();
      const open = (d.rounds || []).filter((x) => x.game && x.game.name === 'btc-updown-15m' && !x.free && x.entryOpen && Number(x.entryCloseMs) > now).map((x) => Number(x.entryCloseMs) - now).sort((a, b) => a - b);
      if (open.length) return open[0];
    } catch { /* next seat */ }
  }
  return null;
}
/** ms to wait before an Orange Pill Run step (pure): its day's entries open at 00:10Z, so a step between 23:58Z and 00:11Z waits for 00:11Z (owner 2026-12-21 run: `Could not start: the day's entries open at 00:10 UTC`). */
export function oprHoldMs(nowMs) {
  const d = new Date(nowMs), m = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (m >= 23 * 60 + 58) return (24 * 60 + 11 - m) * 60000 - d.getUTCSeconds() * 1000;
  if (m < 11) return (11 - m) * 60000 - d.getUTCSeconds() * 1000;
  return 0;
}
/** every seat's start time now (null: no answer) */
async function seatStarts() {
  return Promise.all(CFG.seats.map(async (s) => { try { const r = await fetch(`${s}/release`, { signal: AbortSignal.timeout(10000) }); return Number((await r.json()).startedAtMs) || null; } catch { return null; } }));
}
/** Did a seat restart (or stop answering) between two reads (pure)? */
export function crossedRoll(before, after) {
  // only a start time that CHANGED is a restart; a seat that is slow to answer one read is not (02:56Z: a real red was voided so)
  return after.some((t, i) => Number.isFinite(t) && Number.isFinite(before[i]) && t !== before[i]);
}
/** The games of a run: in order, or all at once with a short gap between starts. Pure plan: [{ name, delayMs, lock }]. */
/** owner 2026-12-20: a bandwidth test before every run; too slow -> the games one after another. Pure. */
export function chooseParallel(bps, cfg = CFG) {
  if (!cfg.parallel) return { parallel: false, why: 'one after another (PLAYTEST_PARALLEL=0)' };
  if (!(bps >= cfg.parallelMinBps)) return { parallel: false, why: `link ${bps ? Math.round(bps / 1000) + ' KB/s' : 'not measured'} < ${cfg.parallelMinBps / 1000} KB/s: one game after another` };
  return { parallel: true, why: `link ${Math.round(bps / 1000)} KB/s: all games at once` };
}
/** Bytes per second for one /headers read (about 1 MB) from the first seat that answers. */
async function bandwidth() {
  for (const s of CFG.seats.slice(0, 3)) {
    try {
      const t0 = Date.now(); const r = await fetch(`${s}/headers`, { signal: AbortSignal.timeout(60000) });
      const n = (await r.arrayBuffer()).byteLength; const ms = Math.max(1, Date.now() - t0);
      if (r.ok && n > 100000) return Math.round(n * 1000 / ms);
    } catch { /* next seat */ }
  }
  return 0;
}
export function plan(todo, cfg = CFG) {
  return todo.map(([name], i) => ({ name, delayMs: cfg.parallel ? i * cfg.staggerMs : 0, lock: cfg.parallel ? `${cfg.lock}.${name === 'rps-reload' ? 'rps-paid' : name}` : cfg.lock }));
}

// #5993: stored test wallets. A player with stored words opens that wallet (filled only when under MINBAL); a player without gets a new
// one whose words are kept for the next runs. FRESH players always make a new wallet, so the create path stays tested. Pure.
export const WALLETS = process.env.PLAYTEST_WALLETS || join(HOME || '', '.config', 'arena-playtest', 'wallets.json');
export const FRESH = (process.env.PLAYTEST_FRESH ?? "nextblock-paid:A,rps-paid:A,rps-paid:B,rps-reload:A,rps-reload:B,updown-paid:A,updown-paid:B,opr-free:A").split(',').filter(Boolean);
export function walletEnv(name, stored, newDir, fresh = FRESH, minBal = process.env.PLAYTEST_MINBAL || '1000') {
  const env = { MINBAL: minBal };
  for (const tag of ['A', 'B']) {
    if (fresh.includes(`${name}:${tag}`)) continue;
    const w = stored?.[name]?.[tag];
    if (w) env[`WORDS_${tag}`] = w; else env[`KEEP_WORDS_${tag}`] = join(newDir, `${name}-${tag}.words`);
  }
  return env;
}
function takeNewWallets(name, newDir) {
  const W = readJson(WALLETS, {}); let n = 0;
  for (const tag of ['A', 'B']) {
    const f = join(newDir, `${name}-${tag}.words`);
    let w = null; try { w = readFileSync(f, 'utf8').trim(); } catch { continue; }
    if (w.split(/\s+/).length >= 12) { (W[name] ||= {})[tag] = w; n++; }
    renameSync(f, `${f}.taken`);
  }
  if (n) { mkdirSync(dirname(WALLETS), { recursive: true }); writeFileSync(`${WALLETS}.tmp`, JSON.stringify(W), { mode: 0o600 }); renameSync(`${WALLETS}.tmp`, WALLETS); }
}

/** The progress as the board takes it (pure). It knows no 'pending' (kanban #7007, 12-24: the whole last push of a round was refused for one pending
 *  line and the panel kept the older state): a pending line is said as waiting with PENDING in its words, a run with nothing red but something
 *  pending as idle with the pending names. A failed line stays failed, so a real red is not hidden. */
export function forBoard(prog) {
  const open = (prog.games || []).filter((g) => g.status === 'pending');
  const games = (prog.games || []).map((g) => (g.status === 'pending' ? { ...g, status: 'waiting', why: /^(PENDING|NOT )/.test(g.why || '') ? g.why : `PENDING: ${g.why || ''}` } : g));
  const failed = games.some((g) => g.status === 'fail');
  if (prog.state === 'pending') return { ...prog, games, state: failed ? 'fail' : 'idle', why: `PENDING: ${open.map((g) => g.name).join(', ')}${prog.why ? ` (${prog.why})` : ''}` };
  return { ...prog, games, ...(open.length && prog.state === 'fail' ? { why: `PENDING beside the red: ${open.map((g) => g.name).join(', ')}` } : {}) };
}
function dashboard(prog) {
  let busy = false, again = false, timer = null;
  const send = () => new Promise((ok) => {
    if (!process.env.PLAYTEST_DASH) return ok();
    if (busy) { again = true; return ok(); }
    busy = true;
    const c = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', process.env.PLAYTEST_DASH, process.env.PLAYTEST_DASH_CMD || 'python3 playtest-dash.py'], { stdio: ['pipe', 'ignore', 'ignore'] });
    const kill = setTimeout(() => c.kill(), 30000);
    c.on('close', () => { clearTimeout(kill); busy = false; if (again) { again = false; send(); } ok(); });
    c.on('error', () => {});
    c.stdin.on('error', () => {});
    c.stdin.end(JSON.stringify(forBoard(prog)));
  });
  return { push: send, start() { timer = setInterval(send, 20000); send(); }, async stop() { clearInterval(timer); for (let i = 0; i < 40 && busy; i++) await new Promise((r) => setTimeout(r, 500)); await send(); } };
}
const runStream = (cmd, args, { env, timeoutMs, onLine, stopper }) => new Promise((ok) => {
  const c = spawn(cmd, args, { env, cwd: HERE, detached: true });
  let out = '', rest = '';
  const take = (b) => { const s = String(b); out += s; if (out.length > (32 << 20)) out = out.slice(-(16 << 20)); rest += s; const ls = rest.split('\n'); rest = ls.pop(); for (const l of ls) { try { onLine(l); } catch { /* the dashboard never stops a run */ } } };
  c.stdout.on('data', take); c.stderr.on('data', take);
  const kill = setTimeout(() => c.kill('SIGTERM'), timeoutMs);
  if (stopper) stopper.stop = () => { try { process.kill(-c.pid, 'SIGTERM'); } catch { c.kill('SIGTERM'); } };
  c.on('close', (code) => { clearTimeout(kill); ok({ code: typeof code === 'number' ? code : 1, out }); });
  c.on('error', () => { clearTimeout(kill); ok({ code: 1, out }); });
});

const MONEY_FILE = () => join(CFG.dir, 'pending-money.json');
const DAY_FILE = () => join(CFG.dir, 'pending-day.json');   // kanban #7007: day runs whose signature comes after the day
export const NOT_PLAYED_TIME = 'NOT PLAYED: no time for it';
/** The steps in the order PLAYTEST_ORDER names them (pure); what it does not name keeps its place after them. */
export function inOrder(steps, order) {
  const names = String(order || '').split(',').map((s) => s.trim()).filter(Boolean);
  const at = ([n]) => (names.includes(n) ? names.indexOf(n) : names.length);
  return names.length ? [...steps].sort((a, b) => at(a) - at(b)) : steps;
}
// seconds a line takes to its payout, measured 12-23 and 12-24; Up or Down: to its window's end (the next one's when this one has under 8 minutes) and 12 more
const TAKES_S = { 'rps-paid': 1020, 'rps-reload': 1080, 'nextblock-paid': 960, 'opr-free': 240 };
export const needsS = (name, windowLeftMs) => (name === 'updown-paid' ? Math.round((windowLeftMs === null ? 900000 : windowLeftMs >= 480000 ? windowLeftMs : windowLeftMs + 900000) / 1000) + 720 : TAKES_S[name] || 1200);
async function runSteps(names, trigger) {
  const atMs = Date.now(), stamp = new Date(atMs).toISOString().replace(/[:.]/g, '').slice(0, 17);
  const todo = inOrder(STEPS.filter(([name]) => !names || names.includes(name)), process.env.PLAYTEST_ORDER);
  const prog = { state: 'running', trigger, runAt: atMs, games: todo.map(([name, , , secs]) => ({ name, label: LABEL[name] || name, status: 'waiting', expectedS: EXPECT_S[name] || secs, steps: [] })) };
  const dash = dashboard(prog); dash.start();
  const alive5 = setInterval(() => { beat().catch(() => {}); }, 300000);
  const bps = await bandwidth();
  const how = chooseParallel(bps);
  console.log(`#5112 bandwidth ${Math.round(bps / 1000)} KB/s: ${how.why}`);
  const plans = plan(todo, { ...CFG, parallel: how.parallel });
  const NEWW = join(CFG.dir, 'wallets-new'); mkdirSync(NEWW, { recursive: true });
  const one = async (i) => {
    const [name, script, env, secs] = todo[i], pl = plans[i], g = prog.games[i];
    if (pl.delayMs) await new Promise((r) => setTimeout(r, pl.delayMs));
    g.status = 'running'; g.startedAt = Date.now(); g.now = 'starting the browser'; dash.push();
    const OUT = join(CFG.dir, 'runs', stamp, name); mkdirSync(OUT, { recursive: true });
    const stopper = {}; let fatal = null;
    const waiting = readJson(MONEY_FILE(), []).some((x) => x.name === name);   // kanban #6079: a stored wallet whose money is still looked for is not played with

    // kanban #7007: only after a clean minute of pings, asked again for an hour; a run whose line is cut is not judged
    const host = process.env.PLAYTEST_PING_HOST || '';
    // kanban #7581: PLAYTEST_LINE_WAIT=0 when the caller looked at the line itself (it holds a shared turn and must not wait with it)
    if (host && process.env.PLAYTEST_LINE_WAIT !== '0') {
      g.now = 'waiting for a clean minute of the line'; dash.push();
      if (!(await waitClean(host, { log: (t) => console.log(`#7007 ${name}: ${t}`) }))) {
        const v = { ok: false, notJudged: true, step: 'line', word: NOT_PLAYED, why: 'no minute with at most 1 of 60 pings lost within an hour' };
        g.status = 'pending'; g.endedAt = Date.now(); g.why = v.word; delete g.now; dash.push(); console.log(`#5112 ${lineOf({ name, ...v })}`);
        return { name, ...v };
      }
    }
    const watch = host ? watchLine(host) : null;
    const r = await runStream('nice', ['-n', process.env.PLAYTEST_NICE ?? '10', 'perl', CFG.timeoutPl, String(secs), pl.lock, '--wait', process.execPath, join(HERE, script)],
      { env: { ...process.env, ...walletEnv(name, waiting ? {} : readJson(WALLETS, {}), NEWW), ...env, OUT, STEP_S: String(secs), PLAYTEST_DIR: CFG.dir, STEERLOG: join(CFG.dir, 'nb-steer.json'),
        // Next Block with a browser profile of its own per run, as the kit that ran on the test machine did
        ...(name === 'nextblock-paid' && !process.env.PLAYTEST_PROFILE ? { PLAYTEST_PROFILE: join(OUT, 'profile') } : {}) }, timeoutMs: (secs + 3600) * 1000, stopper, onLine: (l) => {
        const t = readable(l); if (t && t !== g.now) { g.steps.push({ at: Date.now(), text: t }); g.now = t; }
        const f = !fatal && fatalOf(l); if (f) { fatal = f; g.steps.push({ at: Date.now(), text: `stopped at once: ${f}` }); stopper.stop?.(); }
      } });
    writeFileSync(join(OUT, 'run.log'), r.out);
    try { takeNewWallets(name, NEWW); } catch (e) { console.log(`#5993 wallets not kept: ${e.message}`); }
    const v = lineJudged(judged(name, fatal ? { ok: false, step: 'fast stop', why: `${fatal} (stopped at once)` } : verdictOf(r.out, r.code)), watch ? watch.stop() : []);
    // kanban #7581: our own second player wrecks on purpose: every record of the line says so
    const plan = name === 'nextblock-paid' && process.env.SECOND_WRECK === '1' ? ' (the second player, the loser, lost by plan)' : '';
    g.status = v.ok ? 'pass' : v.pending || v.notJudged ? 'pending' : 'fail'; g.endedAt = Date.now(); g.why = (v.ok ? v.word : `${v.word} - ${v.why}`) + plan; delete g.now; dash.push();
    if (v.pending && v.pendingDay) writeJson(DAY_FILE(), [...readJson(DAY_FILE(), []).filter((x) => x.id !== v.pendingDay.id), v.pendingDay]);
    if (v.pending && v.pendingMoney) writeJson(MONEY_FILE(), [...readJson(MONEY_FILE(), []).filter((x) => x.id !== v.pendingMoney.id), { ...v.pendingMoney, was: { result: v.result, moved: v.moved, reload: v.reload, played: v.played, steer: v.steer } }]);
    console.log(`#5112 ${lineOf({ name, ...v })}${plan}`);
    return { name, ...v, log: join(OUT, 'run.log') };
  };
  const steps = [];
  prog.how = how.why; dash.push();
  if (how.parallel) steps.push(...(await Promise.all(todo.map((_, i) => one(i)))));
  else {
    // owner 2026-12-20: Up or Down starts when its window still has room for a paid order; until then the other games run first
    const left = [...todo.keys()];
    while (left.length) {
      const ud = left.find((i) => todo[i][0] === 'updown-paid');
      const w = ud !== undefined && left.length > 1 ? await updownLeftMs() : null;
      const i = pickNext(left.map((k) => todo[k][0]), w, UPDOWN_NEED_MS);
      const k = left.find((x) => todo[x][0] === i);
      if (w !== null && todo[k][0] !== 'updown-paid') console.log(`#5112 Up or Down window has ${Math.round(w / 1000)} s left (< ${UPDOWN_NEED_MS / 1000} s): ${todo[k][0]} first`);
      left.splice(left.indexOf(k), 1);
      // kanban #7007: PLAYTEST_UNTIL (an ISO time): no line starts that cannot end by then (seats restart, somebody else needs the line)
      // PLAYTEST_HOLD (a file): no line starts while it is there (somebody else has the line for some minutes), 20 minutes at most
      for (let i = 0; i < 80 && process.env.PLAYTEST_HOLD && existsSync(process.env.PLAYTEST_HOLD); i++) { if (!i) console.log(`#7007 ${todo[k][0]}: waits while the hold file is there`); await new Promise((r) => setTimeout(r, 15000)); }
      // a free line pays nobody: it only has to have ended by PLAYTEST_UNTIL_FREE, when that is set
      const until = Date.parse((todo[k][0] === 'opr-free' && process.env.PLAYTEST_UNTIL_FREE) || process.env.PLAYTEST_UNTIL || ''), needs = Number.isFinite(until) ? needsS(todo[k][0], todo[k][0] === 'updown-paid' ? await updownLeftMs() : null) : 0;
      if (Number.isFinite(until) && Date.now() + needs * 1000 > until) {
        const [name] = todo[k], g = prog.games[k], step = { name, ok: false, notJudged: true, step: 'until', word: NOT_PLAYED_TIME, why: `it needs about ${Math.round(needs / 60)} min and every line must have ended by ${new Date(until).toISOString().slice(11, 16)}Z` };
        g.status = 'pending'; g.why = step.word; dash.push(); console.log(`#5112 ${lineOf(step)}`); steps.push(step); continue;
      }
      if (todo[k][0] === 'opr-free') { const h = oprHoldMs(Date.now()); if (h > 0) { console.log(`#5112 Orange Pill Run: the day's entries are not open yet (they open 00:10Z) - waiting ${Math.round(h / 1000)} s`); await new Promise((r) => setTimeout(r, h)); } }
      const before = await seatStarts();
      const step = await one(k);
      const after = await seatStarts();
      if (crossedRoll(before, after)) { step.void = true; step.why = `DOES NOT COUNT: a seat restarted during this step (${step.why || 'pass'})`; console.log(`#5112 ${todo[k][0]}: a seat restarted during the step - it does not count; the rest of the run waits for the next one`); steps.push(step); break; }
      steps.push(step);
    }
  }
  const sum = summaryOf({ atMs, trigger, steps });
  prog.state = sum.ok ? 'pass' : sum.failed.length ? 'fail' : 'pending'; prog.endAt = Date.now();
  await dash.stop();
  clearInterval(alive5);
  await publish(sum);
  return sum;
}
/** The last run's summary, kept here and pushed to the host whose health watcher reads it. */
async function publish(sum) {
  writeJson(join(CFG.dir, 'last.json'), { ...sum, writtenMs: Date.now() });   // kanban #7007: an hour without a write is a stopped test
  if (CFG.push) { const p = await run('scp', ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', join(CFG.dir, 'last.json'), CFG.push], { env: process.env, timeoutMs: 60000 }); console.log(`#5112 pushed to the watcher: ${p.code === 0 ? 'ok' : `FAILED ${p.out.slice(0, 200)}`}`); }
}

/** The last run's summary with a money verdict put in (pure): its own pending step decided, or - a newer run is the last one - a red added; null: nothing to say. */
export function moneyInto(last, item, { ok, why, money, add }, step = 'money') {
  const steps = (last && last.steps) || [], round = item.facts.players[0].round, at = steps.findIndex((s) => s.name === item.name && s.pending && s.round === round);
  if (at < 0 && ok) return null;
  // kanban #7007: ok, word and why from the one judge, over the step's own evidence with the verdict that just came
  const decided = judged(item.name, { ...item.was, ...(at < 0 ? { name: item.name, round } : steps[at]), ...add, ok, pending: false, step, why: ok ? null : why, money: money || { why } });
  delete decided.pending;
  const { atMs, trigger, endMs } = last || { atMs: item.sinceMs, trigger: 'money', endMs: Date.now() };
  return summaryOf({ atMs, trigger, endMs, steps: at < 0 ? [...steps, decided] : steps.map((s, i) => (i === at ? decided : s)) });
}
/** What to do with a pending item now that the seats were asked (pure): 'decide' (a verdict stands), 'open' (its wallets are worth a look), 'wait'. */
export function moneyStep(item, facts, { nowMs, browser, cfg = CFG }) {
  const overdue = nowMs - item.sinceMs > cfg.moneyMaxMs, v = moneyVerdict({ ...facts, overdue: false });
  if (v.state !== PENDING) return { act: 'decide', verdict: v };
  if (needsWallets(facts)) {
    if (browser && nowMs - (item.triedMs || 0) >= cfg.moneyLookMs) return { act: 'open', overdue };
    // overdue is a word about the player's wallet: it is said only after a look at it since the settlement, or when no look worked for four times as long
    return overdue && (item.openedMs || nowMs - item.sinceMs > 4 * cfg.moneyMaxMs) ? { act: 'decide', verdict: moneyVerdict({ ...facts, overdue: true }) } : { act: 'wait', verdict: v };
  }
  return overdue ? { act: 'decide', verdict: moneyVerdict({ ...facts, overdue: true }) } : { act: 'wait', verdict: v };
}
/** PENDING-MONEY rounds of earlier runs (kanban #6079): the seats are asked at every tick, the wallets opened when the seats' part is through. -> names now red */
async function recheckMoney({ browser }) {
  const red = [], keep = [];
  for (let item of readJson(MONEY_FILE(), [])) {
    try {
      const nowMs = Date.now(); let facts = await withSeats(item.facts), s = moneyStep(item, facts, { nowMs, browser });
      if (s.act === 'open') {
        const words = {}; for (const { tag } of facts.players) { try { words[`WORDS_${tag}`] = readFileSync(wordsFile(CFG.dir, item, tag), 'utf8').trim(); } catch { /* not kept */ } }
        const OUT = join(CFG.dir, 'runs', `${new Date(nowMs).toISOString().replace(/[:.]/g, '').slice(0, 17)}`, `money-${item.id}`); mkdirSync(OUT, { recursive: true });
        const r = await runStream('nice', ['-n', process.env.PLAYTEST_NICE ?? '10', 'perl', CFG.timeoutPl, '1800', CFG.lock, '--wait', process.execPath, join(HERE, 'play-money.mjs')], { env: { ...process.env, ...words, OUT }, timeoutMs: 5400000, onLine: () => {} });
        writeFileSync(join(OUT, 'run.log'), r.out);
        const line = r.out.split('\n').filter((l) => l.startsWith('#5112 MONEY {')).pop(), sats = line ? JSON.parse(line.slice('#5112 MONEY '.length)) : {};
        // a wallet that could not be read leaves its reading open; only a look that read every wallet counts as one
        facts = { ...facts, players: facts.players.map((p) => ({ ...p, afterSat: Number.isFinite(sats[p.tag]) ? sats[p.tag] : p.afterSat })) };
        item = { ...item, facts, triedMs: nowMs, openedMs: facts.players.every((p) => Number.isFinite(sats[p.tag])) ? nowMs : item.openedMs };
        s = { act: 'decide', verdict: moneyVerdict({ ...facts, overdue: !!item.openedMs && s.overdue }) };
      }
      const got = recheck(item, s.verdict, nowMs);
      console.log(`#6079 money of ${item.id}: ${got.done ? (got.ok ? 'GREEN' : 'RED') : 'PENDING'} - ${got.why}`);
      if (!got.done) { keep.push(got.item); continue; }
      const sum = moneyInto(readJson(join(CFG.dir, 'last.json'), null), item, { ...got, money: s.verdict }); if (sum) await publish(sum);
      if (!got.ok || (sum && sum.failed.some((x) => x.name === item.name))) red.push(item.name);
      for (const { tag } of facts.players) { const f = wordsFile(CFG.dir, item, tag), done = join(dirname(f), 'done'); try { mkdirSync(done, { recursive: true }); renameSync(f, join(done, basename(f))); } catch { /* none kept */ } }
    } catch (e) { console.log(`#6079 money of ${item.id} not read: ${e.message}`); keep.push(item); }
  }
  writeJson(MONEY_FILE(), keep);
  return red;
}

/** Day runs played earlier (kanban #7007): the seats' final day boards are asked at every tick until they signed the run, or the time is over. -> names now red */
async function recheckDay() {
  const red = [], keep = [];
  for (const item of readJson(DAY_FILE(), [])) {
    try {
      const boards = await Promise.all(SEATS.map((s) => fetch(`${s}/day-board?round=${item.round}`, { signal: AbortSignal.timeout(20000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null)));
      const got = dayVerdict(item, boards, { nowMs: Date.now(), maxMs: CFG.moneyMaxMs });
      console.log(`#7007 day run ${item.id}: ${got.state}${got.why ? ` - ${got.why}` : ` - signed by ${got.signedBy} seats`}`);
      if (got.state === 'PENDING') { keep.push(item); continue; }
      const ok = got.state === 'GREEN', last = readJson(join(CFG.dir, 'last.json'), null);
      const sum = moneyInto(last, item, { ok, why: got.why, add: { result: item.was.result, facts: { ...item.was.facts, signed: ok } } }, 'day');
      if (sum) await publish(sum);
      if (!ok || (sum && sum.failed.some((x) => x.name === item.name))) red.push(item.name);
    } catch (e) { console.log(`#7007 day run ${item.id} not read: ${e.message}`); keep.push(item); }
  }
  writeJson(DAY_FILE(), keep);
  return red;
}

/** Something is written at every tick and every few minutes of a run: a summary silent for an hour says the test stopped (the watcher reads `writtenMs`). */
async function beat() { const last = readJson(join(CFG.dir, 'last.json'), null); if (last) await publish(last); }

/** The state after a run (pure): its end, which games are red, when all games last ran. `names` null = all games. */
export function afterRun(state, { names, atMs, endMs, steps }) {
  const st = { ...state, lastEndMs: endMs };
  // a step a seat restart ran across proves nothing (CLAUDE.md): it is no red; the game is tested again in the next run
  const failed = steps.filter((x) => !x.ok && !x.void && !x.pending).map((x) => x.name);
  st.red = failed;
  if (!names) st.lastAllMs = atMs;
  return st;
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function runAndKeep(names, trigger, stateFile) {
  writeJson(stateFile, { ...readJson(stateFile, {}), runPid: process.pid });
  const atMs = Date.now();
  let sum;
  try { sum = await runSteps(names, trigger); }
  finally {
    const st = readJson(stateFile, {}); delete st.runPid;
    writeJson(stateFile, sum ? afterRun(st, { names, atMs, endMs: Date.now(), steps: sum.steps || [] }) : st);
  }
  return sum;
}

/** How many open rounds a seat lists with a drawn game committee (null: no answer). */
async function drawnCount(seat) {
  try {
    const r = await fetch(`${seat}/rounds?next=12`, { signal: AbortSignal.timeout(30000) });
    const d = await r.json();
    return (d.rounds || []).filter((x) => x?.committee?.drawn?.game?.length).length;
  } catch { return null; }
}
/** Every seat answered and has drawn at least 90 % of what the best seat has (the roll's own gate rule). Pure. */
export function drawnAll(counts) {
  if (!counts.length || counts.some((c) => c === null)) return false;
  const top = Math.max(...counts);
  return top > 0 && counts.every((c) => c >= 0.9 * top);
}

async function tick() {
  const stateFile = join(CFG.dir, 'state.json'), st = readJson(stateFile, {});
  if (st.runPid && alive(st.runPid)) { console.log(`#5112 tick ${new Date().toISOString()}: a run is going on (pid ${st.runPid})`); return 0; }
  // kanban #7007: a run that died left the report at "running" for good (12-23: from 04:59Z, the test machine off): said to be stopped
  if (st.runPid) { await dashboard({ state: 'stopped', trigger: 'tick', why: 'the last run ended without saying so', games: STEPS.map(([name]) => ({ name, label: LABEL[name] || name, status: 'waiting' })) }).push(); delete st.runPid; writeJson(stateFile, st); }
  await beat();
  const starts = await Promise.all(CFG.seats.map(async (s) => { try { const r = await fetch(`${s}/release`, { signal: AbortSignal.timeout(10000) }); return Number((await r.json()).startedAtMs) || null; } catch { return null; } }));
  let pageHash = null; try { const r = await fetch(CFG.page, { signal: AbortSignal.timeout(15000) }); if (r.ok) pageHash = createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex'); } catch { /* not read */ }
  // owner 2026-12-20: right after a roll, read whether every seat has drawn its committees (only then; it is a larger read)
  let drawn = null;
  const known = starts.filter((x) => Number.isFinite(x));
  if (known.length === starts.length && Date.now() - Math.max(...known) < CFG.rollSettleMs) drawn = drawnAll(await Promise.all(CFG.seats.map(drawnCount)));
  const d = due({ nowMs: Date.now(), state: st, starts, pageHash, load: Math.round(loadavg()[0] * 10) / 10, drawn });
  if (readJson(DAY_FILE(), []).length) {
    const red = await recheckDay();
    if (red.length) d.state.red = [...new Set([...(d.state.red || []), ...red])];
  }
  if (readJson(MONEY_FILE(), []).length) {
    const quiet = known.length === starts.length && (drawn === true || Date.now() - Math.max(...known) >= CFG.rollSettleMs);
    const red = await recheckMoney({ browser: quiet && loadavg()[0] < CFG.loadMax });
    if (red.length) d.state.red = [...new Set([...(d.state.red || []), ...red])];   // the next runs take it up as any red game
  }
  console.log(`#5112 tick ${new Date().toISOString()}: ${d.run ? `RUN (${d.trigger})` : d.why}`);
  if (!d.run) {
    writeJson(stateFile, d.state);
    if (d.skipped) await dashboard({ state: 'skipped', trigger: d.trigger, why: d.why, games: STEPS.map(([name]) => ({ name, label: LABEL[name] || name, status: 'waiting' })) }).push();
    return 0;
  }
  writeJson(stateFile, d.state);   // taken as seen before the run: a run that fails is not repeated every 10 min
  const sum = await runAndKeep(d.names, d.trigger, stateFile);
  return sum.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  mkdirSync(CFG.dir, { recursive: true });
  const go = argv[0] === '--money' ? recheckDay().then(async (day) => ((await recheckMoney({ browser: true })).length + day.length ? 1 : 0)) : argv[0] === '--now' ? runAndKeep(argv[1] ? argv[1].split(',') : null, 'manual', join(CFG.dir, 'state.json')).then((s) => (s.ok ? 0 : 1)) : tick();
  go.then((c) => process.exit(c), (e) => { console.error(`#5112 error: ${e.stack || e.message}`); process.exit(2); });
}

