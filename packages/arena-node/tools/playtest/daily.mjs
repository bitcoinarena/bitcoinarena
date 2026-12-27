#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE DAILY SYNTHETIC PLAY TEST (kanban #5112, prevention after 2026-12-14: Orange Pill Run, Up/Down and Next Block were each broken for hours
 * before a player saw it). On the test machine only (headless Chrome, never the test host), from launchd every 10 min (--tick): it runs
 *   - every day once from 00:20Z,
 *   - after every seat roll (every public seat's GET /release startedAtMs newer than the last run, the newest 15 min old),
 *   - after every page publish (the login page's bytes changed, the same new bytes two ticks in a row),
 * only while the test machine's 1-min load is under PLAYTEST_LOAD_MAX (19), one Chrome at a time (the canary's lock, canary-timeout.pl).
 * Each step is one game as a player plays it: login page -> seat -> new wallet -> join -> a signed result (RPS with two players, Up/Down), or the
 * hosted client reading the round (a day round: Orange Pill Run, Next Block); free and paid. The run's JSON goes to the test host
 * (PLAYTEST_PUSH, scp) where the health watcher reads it and alerts #code on a failure only (health-watcher-playable.mjs, kanban #5114).
 *
 *   node tools/playtest/daily.mjs --tick      decide, run when due (launchd)
 *   node tools/playtest/daily.mjs --now [step,...]   run now (all steps, or the named ones)
 */
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { loadavg } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOME = process.env.HOME;
export const CFG = {
  dir: process.env.PLAYTEST_DIR || join(HOME, 'arena-playtest-5112'),
  seats: (process.env.PLAYTEST_SEATS || [1, 2, 3, 4, 5, 6, 7].map((i) => `https://seat${i}.testnet.bitcoinarena.io`).join(',')).split(','),
  page: process.env.PLAYTEST_PAGE || 'https://arena-verify.github.io/login.html',
  lock: process.env.PLAYTEST_LOCK || join(HOME, 'arena-canary', 'canary.lock'),
  timeoutPl: process.env.PLAYTEST_TIMEOUT_PL || join(HOME, 'arena-canary', 'canary-timeout.pl'),
  push: process.env.PLAYTEST_PUSH || '',   // e.g. user@host:blwp-testnet4/ops/playtest-5112.json
  loadMax: Number(process.env.PLAYTEST_LOAD_MAX || 19),
  dailyAt: process.env.PLAYTEST_DAILY_AT || '00:20',
  rollSettleMs: 15 * 60000,
};

/** The steps, in order: [name, script, env, timeout s]. */
export const STEPS = [
  // kanban #5955 (owner 2026-12-19): no free Rock Paper Scissors - the day grid posts no free table, so there is no rps-free step
  ['rps-paid', 'play-rps2.mjs', { PAID: '1' }, 1500],
  // kanban #4901: no updown-free - Up/Down's day template posts only paid order-book rounds (none free listed), so it could never pass
  ['updown-paid', 'play-one.mjs', { GAMENAME: 'btc-updown-15m', TILE: 'Bitcoin Up or Down', CLICKS: '^\\s*(▲\\s*)?Up\\b', MAXMIN: '40', PAID: '1' }, 3000],
  ['nextblock-free', 'play-one.mjs', { GAMENAME: 'nextblock', TILE: 'Tick Tock, Next Block', LOADONLY: '1', MAXMIN: '8' }, 1200],
  ['nextblock-paid', 'play-one.mjs', { GAMENAME: 'nextblock', TILE: 'Tick Tock, Next Block', LOADONLY: '1', MAXMIN: '8', PAID: '1' }, 1200],
  ['opr-free', 'play-one.mjs', { GAMENAME: 'orange-pill-run', TILE: 'Orange Pill Run', LOADONLY: '1', MAXMIN: '8' }, 1200],
];

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const utcHm = (ms) => new Date(ms).toISOString().slice(11, 16);

/**
 * IS A RUN DUE (pure). `state` { lastDailyDay, rollSeenMs, pageHash, pageCandidate }, `starts` every seat's startedAtMs (null: not read),
 * `pageHash` the login page's hash now (null: not read), `load` the 1-min load. -> { run: false|true, trigger, why, state }
 */
export function due({ nowMs, state = {}, starts = [], pageHash = null, load = 0, cfg = CFG }) {
  const st = { ...state };
  const why = [];
  let trigger = null;
  if (utcHm(nowMs) >= cfg.dailyAt && st.lastDailyDay !== utcDay(nowMs)) trigger = 'daily';
  const known = starts.filter((x) => Number.isFinite(x));
  if (known.length && known.length === starts.length) {
    const oldest = Math.min(...known), newest = Math.max(...known);
    if (st.rollSeenMs === undefined) st.rollSeenMs = newest;   // first tick: no roll known yet
    else if (oldest > st.rollSeenMs && nowMs - newest >= cfg.rollSettleMs) trigger = trigger || 'roll';
    else if (oldest > st.rollSeenMs) why.push(`a roll is settling (newest seat start ${utcHm(newest)}Z)`);
  }
  if (pageHash) {
    if (!st.pageHash) st.pageHash = pageHash;
    else if (pageHash !== st.pageHash) {
      if (st.pageCandidate === pageHash) trigger = trigger || 'page';
      else { st.pageCandidate = pageHash; why.push('the login page changed; run when it is the same on the next tick'); }
    }
  }
  if (trigger && !(load < cfg.loadMax)) return { run: false, trigger, why: `held: load ${load} >= ${cfg.loadMax}`, state };
  if (!trigger) return { run: false, trigger: null, why: why.join('; ') || 'nothing due', state: st };
  // what the run takes as seen (written back only after the run)
  if (trigger === 'daily') st.lastDailyDay = utcDay(nowMs);
  if (known.length) st.rollSeenMs = Math.max(st.rollSeenMs ?? 0, Math.min(...known));
  if (pageHash) { st.pageHash = pageHash; delete st.pageCandidate; }
  return { run: true, trigger, why: trigger, state: st };
}

/** A step's verdict from its output: the last "#5112 STEP {...}" line, else a failure naming the exit. */
export function verdictOf(out, code) {
  const lines = String(out || '').split('\n').filter((l) => l.startsWith('#5112 STEP '));
  if (lines.length) { try { const v = JSON.parse(lines[lines.length - 1].slice('#5112 STEP '.length)); return { ...v, ok: v.ok === true && code === 0 }; } catch { /* below */ } }
  return { ok: false, step: 'run', why: code === 124 ? 'timed out (the whole run was killed)' : code === 75 ? 'lock busy' : `exited ${code} without a verdict: ${String(out || '').trim().split('\n').slice(-2).join(' | ').slice(0, 300)}`, round: null, result: null, shot: null };
}

/** The run's summary as the watcher reads it. */
export function summaryOf({ atMs, trigger, steps }) {
  const failed = steps.filter((s) => !s.ok);
  return { kind: 'playtest-5112', atMs: String(atMs), endMs: String(Date.now()), trigger, ok: !failed.length, steps,
    failed: failed.map((s) => ({ name: s.name, step: s.step, why: s.why, shot: s.shot, round: s.round })) };
}

const run = (cmd, args, { env, timeoutMs }) => new Promise((ok) => {
  execFile(cmd, args, { env, timeout: timeoutMs, maxBuffer: 32 << 20, cwd: HERE }, (e, out, err) => ok({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out) + String(err) }));
});
const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(`${f}.tmp`, JSON.stringify(o, null, 1)); renameSync(`${f}.tmp`, f); };

async function runSteps(names, trigger) {
  const atMs = Date.now(), stamp = new Date(atMs).toISOString().replace(/[:.]/g, '').slice(0, 17);
  const steps = [];
  for (const [name, script, env, secs] of STEPS) {
    if (names && !names.includes(name)) continue;
    const OUT = join(CFG.dir, 'runs', stamp, name); mkdirSync(OUT, { recursive: true });
    const r = await run('nice', ['-n', '10', 'perl', CFG.timeoutPl, String(secs), CFG.lock, '--wait', process.execPath, join(HERE, script)],
      { env: { ...process.env, ...env, OUT }, timeoutMs: (secs + 3600) * 1000 });
    writeFileSync(join(OUT, 'run.log'), r.out);
    const v = verdictOf(r.out, r.code);
    steps.push({ name, ...v, log: join(OUT, 'run.log') });
    console.log(`#5112 ${name}: ${v.ok ? 'PASS' : 'FAIL'}${v.ok ? '' : ` - ${v.why}`}`);
  }
  const sum = summaryOf({ atMs, trigger, steps });
  writeJson(join(CFG.dir, 'last.json'), sum);
  if (CFG.push) { const p = await run('scp', ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', join(CFG.dir, 'last.json'), CFG.push], { env: process.env, timeoutMs: 60000 }); console.log(`#5112 pushed to the watcher: ${p.code === 0 ? 'ok' : `FAILED ${p.out.slice(0, 200)}`}`); }
  return sum;
}

async function tick() {
  const stateFile = join(CFG.dir, 'state.json'), st = readJson(stateFile, {});
  const starts = await Promise.all(CFG.seats.map(async (s) => { try { const r = await fetch(`${s}/release`, { signal: AbortSignal.timeout(10000) }); return Number((await r.json()).startedAtMs) || null; } catch { return null; } }));
  let pageHash = null; try { const r = await fetch(CFG.page, { signal: AbortSignal.timeout(15000) }); if (r.ok) pageHash = createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex'); } catch { /* not read */ }
  const d = due({ nowMs: Date.now(), state: st, starts, pageHash, load: Math.round(loadavg()[0] * 10) / 10 });
  console.log(`#5112 tick ${new Date().toISOString()}: ${d.run ? `RUN (${d.trigger})` : d.why}`);
  if (!d.run) { writeJson(stateFile, d.state); return 0; }
  writeJson(stateFile, d.state);   // taken as seen before the run: a run that fails is not repeated every 10 min
  const sum = await runSteps(null, d.trigger);
  return sum.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  mkdirSync(CFG.dir, { recursive: true });
  const go = argv[0] === '--now' ? runSteps(argv[1] ? argv[1].split(',') : null, 'manual').then((s) => (s.ok ? 0 : 1)) : tick();
  go.then((c) => process.exit(c), (e) => { console.error(`#5112 error: ${e.stack || e.message}`); process.exit(2); });
}

