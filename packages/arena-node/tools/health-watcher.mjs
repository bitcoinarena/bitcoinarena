#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE HEALTH WATCHER (kanban #759, 2026-10-28, the owner: "we need a health watcher that reacts to round problems and issues fixes immediately
 * if something doesn't work. If it can't solve the issue it needs to alert the devs on arena chat."). Why: on 10-28 (#757) every seat listed
 * the day's rounds and none was seated - only 0-4 of the 9 drawn per round were live seats, the stopped test nodes still in the census - and
 * nobody noticed until the owner looked.
 *
 * One light pass every HW_INTERVAL_S (180 s): a few GETs on the seats, one `systemctl --user show`, /proc/loadavg; an ssh to miner C only
 * when a pending transaction is old. Each pass:
 *   DETECT  a. per app, the next hour's rounds: none listed / listed but not seated / seated but none open - the health page's own
 *              roundSeating() (src/arena-ui/health/network.js, #758) over the seats' GET /rounds?next=8
 *           b. a seat not answering GET /identity; a seat unit restarting over and over (systemd NRestarts climbing)
 *           b2. between the passes, a seat that answered nobody for 60 s: said once (kanban #6104, ./health-watcher-silent.mjs)
 *           c. today or tomorrow with no posting for an app (the seats' GET /duty: the dutyday runners are gone since #702)
 *           d. our pending transactions (GET /pending) old and not on miner C's list, or listed and still unconfirmed; the tip not moving
 *           e. the the test host's 15-min load above HW_LOAD_MAX (12)
 *           h. each federation's guardians (HW_FEDERATIONS, kanban #6960): no session completed for 15 min, or fewer than 5 run
 *           i. once an hour each host's swap and largest processes (HW_MEM_HOSTS, kanban #6949)
 *           m. a fault a seat's timer meets at every pass, from the seats' logs (HW_SEAT_LOGS, kanban #7620)
 *           k. our timed jobs: one whose last three runs failed (live timers only, HW_TIMERS_SKIP leaves some out, kanban #6973)
 *           l. the explorer (HW_EXPLORER_URL, kanban #6980): no entry stored while the seats hold newer ones, or its list not answering
 *           j. once an hour each seated gateway claim at its seat: proof, e-cash, renewal (HW_CLAIMS, kanban #6969)
 *           n. a seat's clock over 10 s off, or three quarters of the key epochs' numbers used (kanban #6202)
 *           m. each guardian database in RAM (HW_MIRRORS, kanban #6966): its mirror on disk not written for 5 min
 *           c2. per game, today's and tomorrow's held series read by the game's pinned client, the first round seated 30 min before its
 *              start, no grid held back and no round refused for its client (kanban #5114, tools/health-watcher-playable.mjs)
 *           g. our Lightning gateways (HW_GATEWAYS, kanban #2773): each one's payment log and balance judged by src/gateway-loss.js -
 *              failed payments "note already spent", e-cash gone with no payment to explain it, dead notes (the JSON
 *              tools/gateway-dead-notes.mjs writes) - red goes to the chat AND to the owner's Signal (HW_SIGNAL_TO), #2771 went unseen 6 days
 *              - a drop matched by the same e-cash arriving at another of ours (same federation, neighbouring readings) or announced in
 *              HW_GATEWAY_MOVES (ops/gateway-moves.json) is our own move: a plain "moved ... gw-c -> gw-b" line, not red (2026-11-21)
 *              - a receive that first netted the receiver's own open drop is matched by its whole amount; that drop is judged again (#4039)
 *           h. a drawn round VOID with fewer attestor words than it needs, or whose words agree only by now ("signed late", #6169)
 *              (the seats' GET /duty attestShortfalls, kanban #6095,
 *              tools/health-watcher-shortfall.mjs): each round once, a pass's new rounds in one message, with the seats that owed a word
 *   FIX     what has a safe runbook, each behind guards and a rate limit, and rechecked on the next pass before it is ever done again:
 *           - a test host seat down two passes: restart that one unit (load1 < 12, :03-:08 of a quarter only - never across a seating,
 *             memory seat-roll-seating-window -, one seat per 10 min, the same seat once per hour; kanban #3551: never while the host is
 *             short on memory - MemAvailable under HW_RESTART_MEM_MIN_MB, or the swap all but full and MemAvailable under
 *             HW_RESTART_SWAPFULL_MEM_MIN_MB: a starting seat's first minute on a host with no swap left took the load from 10 to 25)
 *           - old pending txids missing from miner C's list: appended, the miner stopped so its loop restarts it with them (ops/minerc-727.sh)
 *           - a next hour no one can join, or a day without posting: NOT fixed - an emergency grid posted by a machine crashed every seat on
 *             10-25. The alert carries the runbook command; emergencyGrid() is the hook to automate it later.
 *   ALERT   Arena Chat #code, a plain channel message as bot claude, "[health-watcher] #<ticket> @owner ...": what is wrong,
 *           the numbers, what was tried, what is needed. The same problem again at most once an hour while it lasts, and once "resolved".
 *
 *   node tools/health-watcher.mjs [--dry] [--once]       (env HW_DRY=1, HW_ONCE=1; the rest below in CONFIG)
 * --dry prints what it would fix or post and keeps its state apart (<state>.dry.json). Importing this file does nothing.
 * Each pass is one JSON line on stdout (the journal: journalctl --user -u arena-health-watcher -o cat) and, with HW_LOG=<file>, in that
 * file too (kanban #4039: ops/health-watcher.log).
 */
import { uptime } from 'node:os';
import { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync, statSync, appendFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { roundSeating, NOW_ROUNDS } from '../../../src/arena-ui/health/network.js';
import { readGateway } from '../src/hosts.js';
import { netMoves } from '../src/gateway-loss.js';
import { federationsConfig, readFederations, assessFederations, federationsLine } from './health-watcher-federations.mjs';   // kanban #6960
import { hostMemConfig, readHostMem, hostMemDue, assessHostMem, hostMemLine } from './health-watcher-hostmem.mjs';   // kanban #6949
import { faultsConfig, faultsDue, readFaults, assessFaults, faultsLine } from './health-watcher-faults.mjs';   // kanban #7620
import { faucetsConfig, faucetsDue, readFaucets, assessFaucets, faucetsLine } from './health-watcher-faucets.mjs';   // kanban #5974, #5940
import { timersConfig, readTimerJobs, assessTimerJobs, timerJobsLine } from './health-watcher-timers.mjs';   // kanban #6973
import { explorerConfig, readExplorer, assessExplorer, explorerLine } from './health-watcher-explorer.mjs';   // kanban #6980
import { claimsConfig, readClaims, claimsDue, assessClaims, claimsLine } from './health-watcher-claims.mjs';   // kanban #6969
import { readUnsettled, assessUnsettled } from './unsettled-rounds.mjs';   // kanban #8214
import { mirrorsConfig, readMirrors, assessMirrors, mirrorsLine } from './health-watcher-mirrors.mjs';   // kanban #6966
import { openWindows, applyPlanned, autoWindow, rollsIn, coverNames } from './health-watcher-planned.mjs';
import { botsConfig, gatherBots, botProblems, signalSend, BOT_KEYS } from './health-watcher-bots.mjs';   // kanban #3893
import { walletConfig, readWallet, assessWallet, walletLine } from './health-watcher-wallet.mjs';   // kanban #4475
import { silentConfig, watchSilent } from './health-watcher-silent.mjs';   // kanban #6104
import { keyEpochConfig, assessKeyEpochs, clockOff } from './health-watcher-keyepochs.mjs';   // kanban #6202
import { playableProblems, refusalHint, playableLines, OUT_OF_LOBBY } from './health-watcher-playable.mjs';   // kanban #5114
import { gatherShortfalls, shortfallProblems } from './health-watcher-shortfall.mjs';   // kanban #6095
import { gatherCensusNumbers, censusNumberProblems } from './health-watcher-census-number.mjs';   // kanban #7945
import { pubsConfig, gatherPubs, assessPubs, pubMemTxs, doResend, doCpfp, doPublicMine, lookScript, parseLook, callsScript, parseCalls, opsPublished, esploraCalls } from './health-watcher-pubs.mjs';

const H = process.env.HOME || '/home/arena';
const range = (host, from, to) => { const out = []; for (let p = from; p <= to; p += 10) out.push(`http://${host}:${p}`); return out; };
const list = (s) => String(s || '').split(/[\s,]+/).filter(Boolean);

// CONFIG: every number the watcher acts on, from the environment
/** kanban #4886: 'tn4=<cli args>;b=<cli args>' -> [{ name, cli }]; an entry without '=' or a name is skipped */
export const macBitcoindsConfig = (v) => String(v || '').split(';').map((x) => x.trim()).filter((x) => x.indexOf('=') > 0)
  .map((x) => ({ name: x.slice(0, x.indexOf('=')).trim(), cli: x.slice(x.indexOf('=') + 1).trim() })).filter((m) => m.name && m.cli);

export function config(env = process.env, argv = []) {
  const n = (k, d) => (env[k] != null && env[k] !== '' ? Number(env[k]) : d);
  const testHost = env.HW_HOST_SEATS ? list(env.HW_HOST_SEATS) : range('127.0.0.1', 31221, 31281);
  const mac = env.HW_MAC_SEATS ? list(env.HW_MAC_SEATS) : range('192.0.2.226', 6221, 6281);
  const dry = argv.includes('--dry') || env.HW_DRY === '1';
  const state = env.HW_STATE || `${H}/blwp-testnet4/ops/health-watcher-state.json`;
  return {
    dry, once: argv.includes('--once') || env.HW_ONCE === '1',
    intervalMs: n('HW_INTERVAL_S', 180) * 1000,
    testHost, mac,
    // the seats whose GET /rounds?next=8 is read (0.7 MB each, measured 10-28): two per machine, one after the other
    listSeats: env.HW_LIST_SEATS ? list(env.HW_LIST_SEATS) : [testHost[0], testHost[3], mac[0], mac[3]].filter(Boolean),
    dutySeats: env.HW_DUTY_SEATS ? list(env.HW_DUTY_SEATS) : [testHost[0], mac[0]].filter(Boolean),
    pendingSeats: env.HW_PENDING_SEATS ? list(env.HW_PENDING_SEATS) : [testHost[0], testHost[2]].filter(Boolean),
    // a test host seat's unit: node N listens on 31211 + 10 N (blwp-tn4-node@.service)
    unitOf: (base) => { const m = /:(\d+)$/.exec(base); const p = m ? Number(m[1]) : 0; return testHost.includes(base) && p > 31211 && (p - 31211) % 10 === 0 ? `blwp-tn4-node@${(p - 31211) / 10}.service` : null; },
    statePath: dry ? state.replace(/\.json$/, '') + '.dry.json' : state,
    loadMax: n('HW_LOAD_MAX', 12),
    // kanban #3551 (outage 2026-11-23): a seat restart needs room for the start (~1 GB malloc heap and ~1 GB V8 pages in its first minute)
    restartMemMinMb: n('HW_RESTART_MEM_MIN_MB', 2048),            // MemAvailable under this: held
    restartSwapFullMemMinMb: n('HW_RESTART_SWAPFULL_MEM_MIN_MB', 4096), // the swap under 5 % free and MemAvailable under this: held
    confirm: n('HW_CONFIRM_PASSES', 2),                 // a problem counts once it is seen on this many passes in a row
    notOpenPasses: n('HW_NOT_OPEN_PASSES', 5),          // "seated, none open" alerts only after this many passes (about 15 min)
    // kanban #757 (2026-12-18): rounds listed but none seated yet - seating is just in time (the last ~3 min), so a load spike can skip
    // two passes; such an app alerts only after this many passes (about 9 min). Nothing listed at all still alerts after HW_CONFIRM_PASSES.
    unseatedPasses: n('HW_UNSEATED_PASSES', 3),
    repeatMs: n('HW_REPEAT_MIN', 60) * 60000,           // the same alert again at most this often
    seatDownAlertMs: n('HW_SEAT_DOWN_ALERT_MIN', 5) * 60000,    // kanban #2773: and a 30 s check fails too (pass); #6007: 5 min (was 10), also in a planned window
    seatRecheckMs: n('HW_SEAT_RECHECK_S', 30) * 1000,
    seatStartMs: n('HW_SEAT_START_MIN', 12) * 60000,     // kanban #7594: a seat this young is still starting (400 to 470 s with warm data, measured)
    restartGapMs: n('HW_RESTART_GAP_MIN', 10) * 60000,  // one seat restart in this long, any seat
    restartSameMs: n('HW_RESTART_SAME_MIN', 60) * 60000,// the same seat at most once in this long
    flapRestarts: n('HW_FLAP_RESTARTS', 3),             // NRestarts climbing by this much in an hour
    pendingAgeMs: n('HW_PENDING_AGE_MIN', 30) * 60000,  // a pending tx this old is checked against miner C's list
    stuckMs: n('HW_STUCK_MIN', 120) * 60000,            // listed and still unconfirmed this long: alert
    tipStallMs: n('HW_TIP_STALL_MIN', 90) * 60000,
    minercGapMs: n('HW_MINERC_GAP_MIN', 15) * 60000,
    tomorrowByHour: n('HW_TOMORROW_BY_HOUR', 18),       // tomorrow unposted after this UTC hour is a problem (rounds need ~4.5 h)
    minerc: { host: env.HW_MINERC_HOST || 'arena@192.0.2.68', dir: env.HW_MINERC_DIR || 'arena-minerC' },
    // kanban #4886: the old host's bitcoinds the second-host guardians need, asked over the miner C ssh (HW_MINERC_HOST):
    // HW_MAC_BITCOINDS='name=<bitcoin-cli and its args>;...' - nothing set, nothing checked
    macBitcoinds: macBitcoindsConfig(env.HW_MAC_BITCOINDS),
    chat: { url: env.HW_CHAT_URL || 'https://seat.example.com/arenachat/api/channels/1/messages', tokenFile: env.HW_CHAT_TOKEN_FILE || `${H}/.config/blwp/arenachat-token`,
      mention: env.HW_MENTION || '@owner' },
    probeCensus: env.HW_PROBE_CENSUS !== '0',
    playtestFile: env.HW_PLAYTEST_FILE || `${H}/blwp-testnet4/ops/playtest-5112.json`,   // kanban #5112: the daily play test's last run (pushed by the test laptop)
    wallet: walletConfig(env),                          // the posting wallet's days of postings (./health-watcher-wallet.mjs, #4475)
    federations: federationsConfig(env),                // h. the federations' guardians (./health-watcher-federations.mjs, #6960)
    keyEpochs: keyEpochConfig(env),                    // n. the seats' clocks and the key epochs' numbers (./health-watcher-keyepochs.mjs, #6202)
    hostMem: hostMemConfig(env),                        // i. the hosts' swap and largest processes (./health-watcher-hostmem.mjs, #6949)
    faults: faultsConfig(env),                          // m. the lasting faults in the seats' logs (./health-watcher-faults.mjs, #7620)
    faucets: faucetsConfig(env),                        // n. the welcome pools and the gateways' funds (./health-watcher-faucets.mjs, #5974, #5940)
    timers: timersConfig(env),                          // k. our timed jobs (./health-watcher-timers.mjs, #6973)
    explorer: explorerConfig(env),                      // l. the explorer (./health-watcher-explorer.mjs, #6980)
    claims: claimsConfig(env),                          // j. the seated gateway claims (./health-watcher-claims.mjs, #6969)
    unsettled: { minutes: n('HW_UNSETTLED_MINUTES', 20) },   // o. paid rounds not settled in time (./unsettled-rounds.mjs, #8214)
    mirrors: mirrorsConfig(env),                        // m. the mirrors of the guardian databases in RAM (./health-watcher-mirrors.mjs, #6966)
    pubs: pubsConfig(env, H),
    bots: botsConfig(env),                              // g. the testnet LNDs and the test bots' top-ups (./health-watcher-bots.mjs, kanban #3893)                           // f. the round publications on both chains (./health-watcher-pubs.mjs)
    // g. "name,base,password file[,dead-notes file]" per gateway, separated by ";" (kanban #2773)
    gateways: String(env.HW_GATEWAYS || '').split(';').map((x) => x.trim()).filter(Boolean).map((x) => { const [name, base, passwordFile, deadFile] = x.split(',').map((y) => y.trim());
      return { name, base: String(base || '').replace(/\/+$/, ''), passwordFile, ...(deadFile ? { deadFile } : {}) }; }),
    // g. the operator's announced moves between our gateways (kanban #2773): [{ from, to, federation, msat, atMs }], explains a drop
    gatewayMovesFile: env.HW_GATEWAY_MOVES || `${H}/blwp-testnet4/ops/gateway-moves.json`,
    // planned downtime (kanban #2773, ./health-watcher-planned.mjs): the announced windows, their grace, the roll-seen window's length
    plannedFile: env.HW_PLANNED_DOWNTIME || `${H}/blwp-testnet4/ops/planned-downtime.json`,
    plannedGraceMs: n('HW_PLANNED_GRACE_MIN', 5) * 60000,
    plannedAutoMs: n('HW_PLANNED_AUTO_GRACE_MIN', 10) * 60000,
    noOpenMs: Number(env.HW_NO_OPEN_MS) || 2 * 3600000,
    signal: { url: env.HW_SIGNAL_URL || 'http://127.0.0.1:8080/api/v1/rpc', to: env.HW_SIGNAL_TO || '' },
  };
}

const hm = (ms) => new Date(Number(ms)).toISOString().slice(11, 16);
const mins = (ms) => Math.round(ms / 60000);
const short = (s) => String(s).replace(/^https?:\/\//, '');
/** kanban #3551: /proc/meminfo's text in MB ({ availMb, swapTotalMb, swapFreeMb }), null when it has no MemAvailable. */
export function meminfoOf(text) {
  const kb = (k) => { const m = new RegExp(`^${k}:\\s+(\\d+) kB`, 'm').exec(String(text)); return m ? Number(m[1]) : null; };
  const avail = kb('MemAvailable');
  if (avail == null) return null;
  return { availMb: Math.round(avail / 1024), swapTotalMb: Math.round((kb('SwapTotal') || 0) / 1024), swapFreeMb: Math.round((kb('SwapFree') || 0) / 1024) };
}
/** kanban #3551: why the host is too short on memory for a seat to start (the words for the log), or '' when it is not or is not known. */
export function memShortOf(mem, cfg) {
  if (!mem || !Number.isFinite(mem.availMb)) return '';
  const swapFull = mem.swapTotalMb > 0 && mem.swapFreeMb < mem.swapTotalMb * 0.05;
  const words = `${mem.availMb} MB available, swap ${mem.swapFreeMb} of ${mem.swapTotalMb} MB free`;
  if (mem.availMb < cfg.restartMemMinMb) return `${words} (under ${cfg.restartMemMinMb} MB)`;
  if (swapFull && mem.availMb < cfg.restartSwapFullMemMinMb) return `${words} (swap full, under ${cfg.restartSwapFullMemMinMb} MB)`;
  return '';
}
/** :03-:08 of each quarter hour - the only minutes a seat may restart (memory seat-roll-seating-window: the seating runs ~:13 to past :15). */
export const inRestartMinutes = (nowMs) => { const s = Math.floor(Number(nowMs) / 1000) % 900; return s >= 180 && s < 540; };

// ---------------------------------------------------------------- THE READ: every fact of one pass, through `io` (faked in the tests)
export async function gather(io, cfg, state, nowMs) {
  const f = { nowMs, load: await io.loadavg(), mem: io.meminfo ? await io.meminfo() : null, seats: [], units: {}, lists: [], games: [], duty: [], pending: [], answering: null, minerc: null };
  // b. every seat's /identity, four at once
  const all = [...cfg.testHost.map((b) => ({ base: b, machine: 'testHost' })), ...cfg.mac.map((b) => ({ base: b, machine: 'mac' }))];
  for (let i = 0; i < all.length; i += 4) {
    await Promise.all(all.slice(i, i + 4).map(async (s) => { const a = await io.identity(s.base); f.seats.push({ ...s, unit: cfg.unitOf(s.base), ok: !!a.ok, key: a.key || null, why: a.why || null, offMs: a.offMs ?? null }); }));
  }
  f.seats.sort((a, b) => all.findIndex((x) => x.base === a.base) - all.findIndex((x) => x.base === b.base));
  const units = [...new Set(f.seats.map((s) => s.unit).filter(Boolean))];
  f.units = units.length ? await io.units(units) : {};
  // a. the next hour's rounds, from a few seats, one after the other
  for (const b of cfg.listSeats) { const a = await io.get(b, NOW_ROUNDS, 30000); f.lists.push(a.ok ? a.body : null); if (a.ok) for (const g of a.body.games || []) f.games.push(g); }
  // c. who posted each day: the seat that has seen the most postings
  for (const b of cfg.dutySeats) { const a = await io.get(b, '/duty', 15000); if (a.ok) f.duty.push(a.body); }
  f.shortfalls = await gatherShortfalls(io, cfg, f);
  f.censusNumbers = await gatherCensusNumbers(io, f);
  // d. our pending transactions and the tip
  for (const b of cfg.pendingSeats) { const a = await io.get(b, '/pending', 20000); if (a.ok) f.pending.push(a.body); }
  // the drawn nodes that answer: our seats' keys, and - only while some app's next hour looks bad - the census nodes' /owner/version
  const ours = f.seats.filter((s) => s.ok && s.key).map((s) => s.key);
  f.answering = [...ours];
  const pre = roundSeating({ games: dedupeGames(f.games), lists: f.lists, nowMs, answering: f.answering });
  if (cfg.probeCensus && [...pre.values()].some((c) => c.c === 'bad')) {
    const kept = state.census && nowMs - state.census.atMs < 15 * 60000 ? state.census : null;
    if (kept) f.answering.push(...kept.answering);
    else {
      const roles = await io.get(cfg.listSeats[0] || cfg.testHost[0], '/roles', 10000);
      const others = roles.ok ? (roles.body.nodes || []).filter((x) => !ours.includes(x.node) && (x.roles || []).includes('game')).slice(0, 40) : [];
      const up = [];
      for (let i = 0; i < others.length; i += 4) {
        await Promise.all(others.slice(i, i + 4).map(async (x) => { const base = String(x.endpoint || '').replace(/^ws(s?):/, 'http$1:').replace(/\/+$/, ''); const a = base ? await io.get(base, '/owner/version', 6000) : { ok: false }; if (a.ok) up.push(x.node); }));
      }
      f.censusProbe = { atMs: nowMs, asked: others.length, answering: up };
      f.answering.push(...up);
    }
  }
  // d. miner C's list, only for the pending txids that are old
  // f. every round publication of ours, on our branch and on the public chain
  if (io.chainLook) {
    const ex = await io.get(cfg.pendingSeats[0] || cfg.testHost[0], '/expected', 20000); f.expected = ex.ok ? [ex.body] : [];
    // the series a publication carries, for the time its rounds are (kanban #1124)
    const se = await io.get(cfg.pendingSeats[0] || cfg.testHost[0], '/series', 20000); f.series = se.ok ? [se.body] : [];
    await gatherPubs(io, cfg.pubs, state, f);
  }
  const memPubs = pubMemTxs(f, state.pubs).map((t) => t.txid);
  const old = [...new Set([...memPubs, ...pendingTxs(f.pending).filter((t) => state.pendingSeen && state.pendingSeen[t.txid] && nowMs - state.pendingSeen[t.txid] >= cfg.pendingAgeMs).map((t) => t.txid)])];
  if (old.length) f.minerc = await io.minercCheck(old);
  if (io.topProcs && f.load[2] > cfg.loadMax) f.top = await io.topProcs();
  // kanban #4886: each old-host bitcoind's block count, null when it does not answer
  if (io.macBitcoind && (cfg.macBitcoinds || []).length) { f.macBitcoinds = []; for (const m of cfg.macBitcoinds) f.macBitcoinds.push({ name: m.name, blocks: await io.macBitcoind(m.cli).catch(() => null) }); }
  // g. the gateways, one after the other; each reading judged against the last one kept (its balance, its drops of the window)
  f.gateways = [];
  if (io.gateway) for (const g of cfg.gateways) f.gateways.push(await io.gateway(g, (state.gw || {})[g.name] || null).catch((e) => ({ name: g.name, error: e.message })));
  f.gatewayMoves = cfg.gateways.length && io.gatewayMoves ? await io.gatewayMoves().catch(() => []) : [];
  // planned downtime: the announced windows and the roll jobs running now (kanban #2773)
  f.planned = io.planned ? await io.planned().catch(() => []) : [];
  f.rolls = io.rolls ? await io.rolls().catch(() => []) : [];
  // the posting wallet's balance against ~10 days of postings (kanban #4475), read only
  // the daily play test's last run (kanban #5112), read only
  f.playtest = io.playtest ? await io.playtest(cfg.playtestFile).catch(() => null) : null;
  f.wallet = io.wallet && cfg.wallet && cfg.wallet.on ? await io.wallet(cfg.wallet, nowMs).catch((e) => ({ error: e.message })) : null;
  // h. the guardians' logs (kanban #6960), read only
  f.federations = io.federations && cfg.federations.feds.length ? await io.federations(cfg.federations).catch((e) => cfg.federations.feds.map((x) => ({ name: x.name, error: e.message }))) : null;
  // i. swap and process memory (kanban #6949), read only: the hosts due this pass
  const due = io.hostMem ? hostMemDue(cfg.hostMem, state.hostMem, nowMs) : [];
  f.hostMem = due.length ? await io.hostMem(due).catch((e) => due.map((h) => ({ ...h, error: e.message }))) : null;
  // m. the seats' logs (kanban #7620), read only
  const logsDue = io.faults ? faultsDue(cfg.faults, state.seatFaults, nowMs) : [];
  f.faults = logsDue.length ? await io.faults(logsDue, state.seatFaults).catch((e) => logsDue.map((l) => ({ label: l.label, error: e.message }))) : null;
  // n. the welcome pools' ready notes and the gateways' journals (kanban #5974, #5940), read only
  const faucetDue = io.faucets ? faucetsDue(cfg.faucets, state.faucets, nowMs) : null;
  f.faucets = faucetDue ? await io.faucets(faucetDue, state.faucets, nowMs).catch(() => null) : null;
  // k. the units of our live timers (kanban #6973), read only
  f.timerJobs = io.timerJobs && cfg.timers.on ? await io.timerJobs(cfg.timers).catch((e) => ({ error: e.message })) : null;
  // l. the explorer's newest order and what the seats hold after it (kanban #6980), read only
  f.explorer = cfg.explorer.url ? await readExplorer(io.get, cfg.explorer, [...cfg.testHost, ...cfg.mac], nowMs).catch((e) => ({ error: e.message })) : null;
  // j. the seated gateway claims (kanban #6969), read only: the seats due this pass
  const claimSeats = io.claims ? claimsDue(cfg.claims, state.gwClaims, nowMs) : [];
  f.claims = claimSeats.length ? await io.claims(claimSeats).catch((e) => claimSeats.map((x) => ({ ...x, error: e.message }))) : null;
  // o. paid rounds not settled in time (kanban #8214), read only: one list request per seat
  f.unsettled = await readUnsettled(io.get, cfg.listSeats, nowMs, { minutes: cfg.unsettled.minutes, clear: state.unsettled?.clear, first: state.unsettled?.first }).catch((e) => ({ error: e.message }));
  // m. when each guardian database in RAM was last mirrored to disk (kanban #6966), read only
  f.mirrors = io.mirrors && cfg.mirrors.groups.length ? await io.mirrors(cfg.mirrors).catch((e) => cfg.mirrors.groups.map((x) => ({ name: x.name, error: e.message }))) : null;
  return f;
}
const dedupeGames = (gs) => [...new Map(gs.map((g) => [String(g.id).toLowerCase(), g])).values()];
/** The pending transactions worth mining: no confirmation yet, in the mempool. */
export const pendingTxs = (bodies) => [...new Map(bodies.flatMap((b) => (b && b.txs) || []).filter((t) => t && /^[0-9a-f]{64}$/.test(t.txid || '') && !t.confirmations && t.inMempool).map((t) => [t.txid, t])).values()];

// ---------------------------------------------------------------- THE JUDGEMENT: problems and fixes from the facts and the kept state (pure)
// a problem: { key, ticket, title, lines, tried, needs, alert } - alert false: seen, said in the log, not (yet) worth a message
// a fix:     { key, kind: 'restart-seat' | 'minerc-add', unit?, base?, txids?, allowed, blocked: [why] }
export function assess(f, prev, cfg) {
  const nowMs = f.nowMs, st = structuredClone(prev || {});
  for (const k of ['seats', 'restarts', 'fixes', 'pendingSeen', 'streak', 'alerts']) st[k] = st[k] || {};
  const problems = [], fixes = [];
  const seen = new Set();
  const streak = (key, on) => { if (on) { st.streak[key] = (st.streak[key] || 0) + 1; seen.add(key); } return st.streak[key] || 0; };
  const [l1, l5, l15] = f.load;
  const memShort = memShortOf(f.mem, cfg);

  // a. THE NEXT HOUR'S ROUNDS (#757/#758)
  const postedToday = postedApps(f.duty, 'today');
  const cells = roundSeating({ games: dedupeGames(f.games), lists: f.lists, nowMs, answering: f.answering, posted: (name) => postedToday.has(name) });
  for (const name of OUT_OF_LOBBY) cells.delete(name);
  const bad = [...cells].filter(([, c]) => c.c === 'bad'), notOpen = [...cells].filter(([, c]) => c.c === 'warn' && /none open yet/.test(c.t)), unknown = [...cells].filter(([, c]) => c.t === 'no seat answered');
  if (bad.length) {
    const n = streak('seating', true);
    const counts = appCounts(f.lists, nowMs, f.answering);
    problems.push({ key: 'seating', ticket: '757', title: 'no joinable rounds (next hour)',
      lines: [...bad.map(([name]) => { const x = counts.get(name);
        return x ? `${appName(name)}: ${x.listed} listed, ${x.seated} seated${x.live ? ` (${x.live} drawn live)` : ''}` : `${appName(name)}: posted, none listed`; }),
      ...bad.flatMap(([name]) => refusalHint(f.duty, name))],
      tried: ['nothing (no automatic emergency grid)'], needs: 'emergency grid on a clean census, see #757',
      // kanban #757 (2026-12-18): every bad app has rounds listed (none seated yet): wait HW_UNSEATED_PASSES (just-in-time seating)
      alert: n >= (bad.every(([name]) => { const x = counts.get(name); return x && x.listed > 0; }) ? cfg.unseatedPasses : cfg.confirm) });
  } else streak('seating', false);
  if (notOpen.length) {
    const n = streak('not-open', true);
    const counts = appCounts(f.lists, nowMs, f.answering);
    problems.push({ key: 'not-open', ticket: '758', title: 'seated but none open (next hour)',
      lines: notOpen.map(([name]) => { const x = counts.get(name) || {}; return `${appName(name)}: ${x.seated ?? '?'} seated, 0 open`; }), tried: ['nothing (no runbook)'], needs: 'a look at why, see #758', alert: n >= cfg.notOpenPasses });
  }
  if (unknown.length && f.lists.every((x) => !x)) {
    const n = streak('rounds-unread', true);
    problems.push({ key: 'rounds-unread', ticket: '759', title: 'no seat lists rounds', lines: [`asked: ${cfg.listSeats.map(seatName).join(', ')}`], tried: ['nothing'], needs: 'seats checked, see #759', alert: n >= cfg.confirm });
  }
  // a2. AN APP WITH A SERIES AND NO OPEN ROUND FOR HW_NO_OPEN_MS (2 h, kanban #3380: Next Block was posted every day from 11-21 and no seat listed
  // one of its rounds, unseen ~2 days): the app posted today, no seat listing a round of it open for entry since; red, to the chat AND Signal
  st.openSeen = st.openSeen || {};
  for (const name of postedToday) {
    if (OUT_OF_LOBBY.has(name)) continue;
    const open = (f.lists || []).some((b) => ((b && b.rounds) || []).some((r) => r && r.entryOpen === true && (r.game && r.game.name) === name && Number(r.entryCloseMs) > nowMs));
    if (open || !(name in st.openSeen)) { st.openSeen[name] = nowMs; if (open) continue; }
    const since = st.openSeen[name];
    if (f.lists.every((x) => !x) || nowMs - since < cfg.noOpenMs) continue;
    seen.add(`no-open:${name}`);
    problems.push({ key: `no-open:${name}`, ticket: '3380', title: `${appName(name)}: posted, but no open round for ${mins(nowMs - since)} min`,
      lines: [`no seat lists an open ${appName(name)} round since ${hm(since)}Z; check the seats' [series] lines (a refused config, a game not hosted)`, ...refusalHint(f.duty, name)],
      tried: ['nothing (read-only)'], needs: 'the day\'s series checked, an emergency grid the seats take', alert: true, signal: true });
  }
  for (const name of Object.keys(st.openSeen)) if (!postedToday.has(name)) delete st.openSeen[name];
  for (const [name, c] of cells) if (c.c === 'warn' && /not seated/.test(c.t)) problems.push({ key: `partly:${name}`, ticket: '758', title: `${name}: ${c.t}`, lines: [], alert: false });

  // b. SEATS
  let restartPlanned = false;
  for (const s of f.seats) {
    const k = s.base, was = st.seats[k] || {};
    const fixKey = s.unit ? `restart:${s.unit}` : null, fx = fixKey ? st.fixes[fixKey] : null;
    if (s.ok) {
      if (fx && fx.recheck === 'pending') fx.recheck = 'helped';
      st.seats[k] = { okMs: nowMs, key: s.key };
      continue;
    }
    const down = { downSince: was.downSince || nowMs, passes: (was.passes || 0) + 1, okMs: was.okMs, key: was.key };
    st.seats[k] = down;
    if (down.passes < cfg.confirm) continue;
    seen.add(`seat-down:${k}`);
    const u = s.unit ? f.units[s.unit] || {} : null;
    const lines = [`down ${mins(nowMs - down.downSince)} min${s.why ? ` (${String(s.why).slice(0, 40)})` : ''}${u ? `, unit ${u.active || '?'}, ${u.nRestarts ?? '?'} restarts` : ''}`];
    const tried = [];
    let alert = nowMs - down.downSince >= cfg.seatDownAlertMs, needs = '';
 // kanban #2773 (the owner 2026-11-21 22:01): only a seat down HW_SEAT_DOWN_ALERT_MIN (10) is alerted - a stall of a few passes is
    // logged; the load holding the restart, a restart that did not help or a second-host seat no longer alert sooner
    if (!s.unit) { needs = 'restart on the test host, see #759'; tried.push('nothing (second-host seat)'); }
    else {
      if (fx && fx.recheck === 'pending') { fx.recheck = 'failed'; }
      if (fx && fx.recheck === 'failed') tried.push(`restarted ${hm(fx.atMs)} UTC, still down`);
      const blocked = [], held = [];   // blocked: the log's words; held: the alert's
      if (!(l1 < cfg.loadMax)) { blocked.push(`1-min load ${l1} >= ${cfg.loadMax}`); held.push(`load ${l1} >= ${cfg.loadMax}`); }
      if (memShort) { blocked.push(`memory short: ${memShort}`); held.push('memory short'); }
      if (!inRestartMinutes(nowMs)) { blocked.push(`${hm(nowMs)} UTC is not :03-:08 of a quarter (seating)`); held.push('seating minutes'); }
      if (st.lastSeatRestartMs && nowMs - st.lastSeatRestartMs < cfg.restartGapMs) { blocked.push(`a seat was restarted ${mins(nowMs - st.lastSeatRestartMs)} min ago (one at a time, ${mins(cfg.restartGapMs)} min apart)`); held.push('another seat just restarted'); }
      if (fx && nowMs - fx.atMs < cfg.restartSameMs) { blocked.push(`${s.unit} was restarted ${mins(nowMs - fx.atMs)} min ago (once per ${mins(cfg.restartSameMs)} min)`); held.push('once per hour'); }
      if (u && u.active === 'activating') { blocked.push('systemd is restarting it already (activating)'); held.push('systemd restarting it'); }
      // STILL STARTING (kanban #7594): a restart throws the start away, and the next one takes as long. A start that hangs is restarted once it is past this
      if (u && u.active === 'active' && u.upMs != null && u.upMs < cfg.seatStartMs) { blocked.push(`${s.unit} started ${mins(u.upMs)} min ago (a start gets ${mins(cfg.seatStartMs)})`); held.push('still starting'); }
      if (restartPlanned) { blocked.push('another seat restarts this pass'); held.push('one per pass'); }
      const allowed = !blocked.length;
      fixes.push({ key: fixKey, kind: 'restart-seat', unit: s.unit, base: k, allowed, blocked });
      if (allowed) restartPlanned = true;
      else tried.push(`restart held (${held.join(', ')})`);
      if (allowed) tried.push('restarting it now');
      needs = allowed ? 'nothing yet (recheck next pass)' : 'manual restart when safe, see #759';
    }
    problems.push({ key: `seat-down:${k}`, ticket: '759', title: `${seatName(k)} not answering`, lines, tried, needs, alert });
  }
  // every seat down: alerted at once (a 30 s check in pass must fail too)
  if (f.seats.length && f.seats.every((s) => !s.ok)) {
    problems.push({ key: 'seats-all-down', ticket: '759', title: `every seat down (${f.seats.length} of ${f.seats.length} not answering)`, lines: [], tried: ['nothing'], needs: 'the hosts checked, see #759', alert: true });
  }
  // a seat unit restarting by itself over and over (NRestarts climbing)
  for (const [unit, u] of Object.entries(f.units)) {
    const xs = (st.restarts[unit] || []).filter(([t]) => nowMs - t <= 3600000);
    if (u.nRestarts != null) xs.push([nowMs, Number(u.nRestarts)]);
    st.restarts[unit] = xs;
    const ours = Object.values(st.fixes).filter((x) => x.unit === unit && nowMs - x.atMs <= 3600000).length;   // our own restarts do not count
    const climb = xs.length ? xs[xs.length - 1][1] - xs[0][1] - ours : 0;
    if (climb >= cfg.flapRestarts) {
      seen.add(`flapping:${unit}`);
      problems.push({ key: `flapping:${unit}`, ticket: '759', title: `seat ${(/@(\d+)/.exec(unit) || [, unit])[1]} crash-looping`, lines: [`${climb} restarts in ${mins(nowMs - xs[0][0])} min (NRestarts ${xs[0][1]} -> ${xs[xs.length - 1][1]})`],
        tried: ['nothing (a restart does not cure it)'], needs: 'its log read, see #759', alert: true });
    }
  }

  // c. POSTING per day and app (the seats' GET /duty)
  if (!f.duty.length) {
    const n = streak('duty-unread', true);
    problems.push({ key: 'duty-unread', ticket: '759', title: 'no seat answers /duty', lines: [`asked: ${cfg.dutySeats.map(seatName).join(', ')}`], tried: ['nothing'], needs: 'round posters checked, see #759', alert: n >= cfg.confirm });
  } else {
    const hour = new Date(nowMs).getUTCHours();
    for (const day of bestDuty(f.duty).days || []) {
      const byApp = new Map();
      for (const a of day.apps || []) { if (!byApp.has(a.name)) byApp.set(a.name, []); byApp.get(a.name).push(a); }
      for (const [name, roles] of byApp) {
        if (OUT_OF_LOBBY.has(name)) continue;
        // kanban #6778 (2026-12-22): a day whose own primary and backup were missed can still be served by another posting (an emergency grid, another
        // node's). The seat holds its series and its client reads them (clientCheck): nothing is missing then, and "no posting" was a false alarm
        const held = (day.clientCheck || []).some((c) => c && c.ok && c.game === name);
        const posted = held || roles.some((r) => r.state === 'posted' || r.state === 'in mempool');
        const missed = roles.some((r) => r.state === 'missed');
        const late = day.period === 'today' ? !posted : !posted && (missed || hour >= cfg.tomorrowByHour);
        const key = `posting:${day.covers}:${name}`;
        if (!late) { streak(key, false); continue; }
        const n = streak(key, true);
        problems.push({ key, ticket: '759', title: `no posting ${day.period === 'today' ? 'today' : 'tomorrow'} (${day.covers.slice(5)}): ${appName(name)}`,
          lines: [roles.map((r) => `${r.role} ${r.state}`).join(', '), ...refusalHint(f.duty, name)],
          tried: ['nothing (no automatic emergency grid)'], needs: `emergency grid for ${day.covers.slice(5)}, see #757`, alert: n >= cfg.confirm });
      }
    }
  }

  // c2. TODAY'S AND TOMORROW'S ROUNDS PLAYABLE (kanban #5114): every held series read by its game's pinned client (the seats' GET /duty
  // clientCheck, #5111), the day's first round seated 30 min before its start, no grid held back and no round refused for its client
  playableProblems(f, { problems, streak, confirm: cfg.confirm, nowMs });

  // c3. ROUNDS THAT ENDED VOID SHORT OF ATTESTOR WORDS (kanban #6095, the seats' GET /duty attestShortfalls)
  shortfallProblems(f, st, { problems, nowMs, seatName, appName });

  // c4. ONE NUMBER AT EVERY SEAT FOR THE CENSUS KEY'S PROOFS (kanban #7945, the seats' GET /census-key)
  censusNumberProblems(f, { problems, seatName, streak, confirm: cfg.confirm });

  // d. PENDING TRANSACTIONS AND MINER C
  // f. the round publications first: their mempool ones join the pending txs for miner C
  if (f.chains) assessPubs(f, st, cfg.pubs, problems, fixes, nowMs);
  const txs = [...new Map([...pendingTxs(f.pending), ...pubMemTxs(f, st.pubs)].map((t) => [t.txid, t])).values()], now = new Set(txs.map((t) => t.txid));
  for (const t of txs) if (!st.pendingSeen[t.txid]) st.pendingSeen[t.txid] = nowMs;
  for (const id of Object.keys(st.pendingSeen)) if (!now.has(id)) delete st.pendingSeen[id];
  // kanban #4886: an old-host bitcoind down (2026-12-13 01:07Z: one crashed, the second-host guardians stopped and wallets could not join)
  for (const m of f.macBitcoinds || []) {
    const n = streak(`mac-bitcoind:${m.name}`, m.blocks == null);
    if (m.blocks == null) problems.push({ key: `mac-bitcoind:${m.name}`, ticket: '4886', title: `old host bitcoind ${m.name} not answering`, lines: ['its keep-alive job should start it again within 60 s'], tried: ['nothing'], needs: 'the old host checked, see #4886', alert: n >= cfg.confirm });
  }
  if (f.minerc === null && txs.some((t) => nowMs - st.pendingSeen[t.txid] >= cfg.pendingAgeMs)) {
    const n = streak('minerc-unreachable', true);
    problems.push({ key: 'minerc-unreachable', ticket: '759', title: 'miner C unreachable', lines: [`${txs.length} pending tx(s) wait`], tried: ['ssh'], needs: 'second machine checked, see #759', alert: n >= cfg.confirm });
  }
  if (f.minerc) {
    const missing = f.minerc.missing || [], fx = st.fixes['minerc-add'];
    if (missing.length) {
      seen.add('pending-unlisted');
      const again = fx && fx.recheck === 'pending' && missing.some((t) => (fx.txids || []).includes(t));
      if (fx && fx.recheck === 'pending') fx.recheck = again ? 'failed' : 'helped';
      const blocked = [];
      if (fx && nowMs - fx.atMs < cfg.minercGapMs) blocked.push(`miner C's list was changed ${mins(nowMs - fx.atMs)} min ago (once per ${mins(cfg.minercGapMs)} min)`);
      if (again) blocked.push('the last append did not keep them on the list');
      fixes.push({ key: 'minerc-add', kind: 'minerc-add', txids: missing, allowed: !blocked.length, blocked });
      problems.push({ key: 'pending-unlisted', ticket: '759', title: `${missing.length} pending tx(s) not on miner C's list`, lines: txLines(txs.filter((t) => missing.includes(t.txid)), st, nowMs),
        tried: again ? ['added to the list, still missing'] : blocked.length ? ['append held (once per 15 min)'] : ['adding them to the list'],
        needs: again ? 'miner C checked, see #759' : 'nothing yet', alert: !!again });
    } else if (fx && fx.recheck === 'pending') fx.recheck = 'helped';
    const stuck = txs.filter((t) => (f.minerc.listed || []).includes(t.txid) && nowMs - st.pendingSeen[t.txid] >= cfg.stuckMs);
    if (stuck.length) {
      seen.add('pending-stuck');
      problems.push({ key: 'pending-stuck', ticket: '759', title: `${stuck.length} listed tx(s) unconfirmed for ${mins(Math.max(...stuck.map((t) => nowMs - st.pendingSeen[t.txid])))} min`,
        lines: txLines(stuck, st, nowMs), tried: ['nothing (already on miner C\'s list)'], needs: 'miner C checked, see #759', alert: true });
    }
  }
  const tip = tipOf(f.pending);
  if (tip != null) {
    if (!st.tip || st.tip.height !== tip) st.tip = { height: tip, sinceMs: nowMs };
    else if (nowMs - st.tip.sinceMs >= cfg.tipStallMs) {
      seen.add('tip-stalled');
      problems.push({ key: 'tip-stalled', ticket: '759', title: `no new block for ${mins(nowMs - st.tip.sinceMs)} min (tip ${tip})`, lines: [`tip ${tip} since ${hm(st.tip.sinceMs)} UTC`],
        tried: ['nothing'], needs: 'miner C checked, see #759', alert: true });
    }
  }

  // g. THE GATEWAYS (kanban #2773): red at once - money is at stake, and a payment log does not flap; one that is not read, after two passes
  st.gw = st.gw || {};
  // a drop on one of ours matched by the same e-cash arriving at another of ours (or announced) is a move, not a loss (kanban #2773)
  netMoves(f.gateways || [], { announced: f.gatewayMoves || [] });
  for (const g of f.gateways || []) {
    if (g.error) {
      const n = streak(`gateway-unread:${g.name}`, true);
      problems.push({ key: `gateway-unread:${g.name}`, ticket: '2773', title: `gateway ${g.name} not read`, lines: [g.error], tried: ['nothing'], needs: 'gateway checked', alert: n >= cfg.confirm });
      continue;
    }
    st.gw[g.name] = { readAtMs: g.readAtMs, federations: g.federations, watch: { drops: (g.watch && g.watch.drops) || [], rises: (g.watch && g.watch.rises) || [] } };
    const w = g.warning;
    // the moves: a plain line, never an alert
    for (const d of ((g.watch && g.watch.drops) || []).filter((x) => x.moved)) {
      problems.push({ key: `gateway-move:${g.name}:${d.federation.slice(0, 8)}:${d.toMs}`, ticket: '2773', title: `moved ${(BigInt(d.moved.msat) / 1000n).toLocaleString('en-US')} sat ${d.moved.from} -> ${d.moved.to} (${d.federation.slice(0, 8)}, ${hm(d.toMs)} UTC${d.moved.by === 'announced' ? ', announced' : ''})`,
        lines: [], tried: ['nothing'], needs: '-', alert: false });
    }
    if (w && w.level === 'bad') {
      streak(`gateway:${g.name}`, true);
      const f1 = (g.watch && g.watch.failures) || {};
      problems.push({ key: `gateway:${g.name}`, ticket: '2773', title: `gateway ${g.name}: money at risk`, lines: w.parts,
        plain: f1.lastAtMs ? [`last failure ${hm(f1.lastAtMs)} UTC: ${f1.lastError || ''}`] : [],
        tried: ['nothing (read-only)'], needs: 'the gateway stopped from paying and its notes checked (runbook #2771)', alert: true, signal: true });
    }
  }

  // the posting wallet (kanban #4475)
  if (cfg.wallet) assessWallet(f.wallet, cfg.wallet, problems, streak, cfg.confirm);

  // h. THE FEDERATIONS (kanban #6960)
  assessFederations(f.federations, cfg.federations, problems, streak, st, nowMs, cfg.confirm);

  // i. THE HOSTS' MEMORY (kanban #6949)
  assessHostMem(f.hostMem, cfg.hostMem, problems, streak, st, nowMs, cfg.confirm);
  assessKeyEpochs(f.seats.map((s) => ({ base: s.base, name: coverNames(`seat-down:${s.base}`, cfg)[1] || String(s.base).replace(/^https?:\/\//, ''), offMs: s.offMs })), cfg.keyEpochs, problems, streak, nowMs, cfg.confirm);

  // m. A FAULT THAT LASTS (kanban #7620)
  assessFaults(f.faults, cfg.faults, problems, st, nowMs);

  // n. THE FAUCET POOLS AND THE GATEWAYS' FUNDS (kanban #5974, #5940)
  assessFaucets(f.faucets, cfg.faucets, f.gateways, problems, st, nowMs, cfg.confirm);

  // k. OUR TIMED JOBS (kanban #6973)
  assessTimerJobs(f.timerJobs, cfg.timers, problems, streak, st, nowMs, cfg.confirm);

  // l. THE EXPLORER (kanban #6980)
  assessExplorer(f.explorer, cfg.explorer, problems, streak, st, nowMs, cfg.confirm);

  // j. THE GATEWAY CLAIMS (kanban #6969)
  assessClaims(f.claims, cfg.claims, problems, streak, st, nowMs, cfg.confirm);

  // o. PAID ROUNDS NOT SETTLED IN TIME (kanban #8214)
  assessUnsettled(f.unsettled, { ...cfg.unsettled, confirm: cfg.confirm }, problems, streak, st, nowMs);

  // m. THE MIRRORS (kanban #6966)
  assessMirrors(f.mirrors, cfg.mirrors, problems, streak, st, nowMs, cfg.confirm);

  // e. LOAD
  if (l15 > cfg.loadMax) {
    const n = streak('load', true);
    problems.push({ key: 'load', ticket: '759', title: `test host load ${l15} (15 min) > ${cfg.loadMax}`, plain: f.top ? [`top: ${f.top}`] : [],
      tried: ['nothing (no safe automatic cut)'], needs: 'heavy jobs stopped or moved, see #759', alert: n >= cfg.confirm });
  } else streak('load', false);

  // problems that ended: their streak cleared
  for (const k of Object.keys(st.streak)) if (!seen.has(k)) delete st.streak[k];
  return { state: st, problems, fixes, cells };
}

const tipOf = (bodies) => { const t = bodies.map((b) => Number(b && b.tip)).filter((x) => x > 0); return t.length ? Math.max(...t) : null; };
const bestDuty = (bodies) => bodies.slice().sort((a, b) => count(b) - count(a))[0] || { days: [] };
const count = (d) => (d.days || []).reduce((s, x) => s + (x.apps || []).reduce((y, a) => y + (a.postings || []).length, 0), 0);
/** The apps with a posting (posted or in the mempool) for the day of `period` ('today' | 'next'). */
export function postedApps(duty, period) {
  const out = new Set();
  for (const day of bestDuty(duty).days || []) if (day.period === period) for (const a of day.apps || []) if (a.state === 'posted' || a.state === 'in mempool') out.add(a.name);
  return out;
}

const APPS = { 'rock-paper-scissors': 'RPS', nextblock: 'Next Block', 'btc-updown-15m': 'Up/Down' };
/** An app's short name for the chat. */
export const appName = (name) => (Object.hasOwn(APPS, name) ? APPS[name] : name);
/** A seat by its number, as the operators say it: test host port 31211 + 10 N is "seat N", macOS port 6211 + 10 N "second-host seat N". */
export const seatName = (base) => { const p = Number((/:(\d+)(\/|$)/.exec(String(base)) || [])[1]) || 0;
  return p > 31211 && (p - 31211) % 10 === 0 && p < 31300 ? `seat ${(p - 31211) / 10}` : p > 6211 && (p - 6211) % 10 === 0 && p < 6300 ? `second-host seat ${(p - 6211) / 10}` : short(base); };
const txLines = (ts, st, nowMs) => { const xs = ts.slice(0, 3).map((t) => `${t.txid.slice(0, 8)} ${t.kind || '?'}${t.game ? ` ${appName(t.game)}` : ''}, ${mins(nowMs - st.pendingSeen[t.txid])} min`);
  if (ts.length > 3) xs.push(`and ${ts.length - 3} more`); return xs; };
/** Per app, the next hour's rounds counted once each: listed, seated, and how many of an unseated round's drawn game committee answer ("lo-hi/N"). */
export function appCounts(lists, nowMs, answering = []) {
  const live = new Set((answering || []).map((k) => String(k).toLowerCase().slice(0, 16)));
  const byId = new Map(), names = new Map();
  for (const body of lists) {
    for (const g of (body && body.games) || []) names.set(String(g.id).toLowerCase().slice(0, 16), g.name);
    for (const r of (body && body.rounds) || []) {
      if (!r || !r.id || r.played === false || !(Number(r.entryCloseMs) > nowMs && Number(r.startTimeMs) <= nowMs + 3600000)) continue;
      const c = r.committee || {}, seated = !!(c.seated && c.seated.game && c.seated.settlement), w = byId.get(r.id);
      const drawn = c.drawn && Array.isArray(c.drawn.game) ? c.drawn.game : Array.isArray(c.game) ? c.game : [];
      const name = names.get(String(r.game && r.game.id).toLowerCase().slice(0, 16)) || (r.game && r.game.name) || '?';
      if (!w) byId.set(r.id, { name, seated, drawn }); else { w.seated = w.seated || seated; if (!w.drawn.length) w.drawn = drawn; }
    }
  }
  const out = new Map();
  for (const r of byId.values()) {
    const x = out.get(r.name) || { listed: 0, seated: 0, ups: [], of: 0 };
    x.listed++; if (r.seated) x.seated++;
    else if (r.drawn.length) { x.ups.push(r.drawn.filter((k) => live.has(String(k).toLowerCase().slice(0, 16))).length); x.of = Math.max(x.of, r.drawn.length); }
    out.set(r.name, x);
  }
  for (const x of out.values()) { const lo = Math.min(...x.ups), hi = Math.max(...x.ups); x.live = x.ups.length ? `${lo === hi ? lo : `${lo}-${hi}`}/${x.of}` : null; delete x.ups; }
  return out;
}

/** The runbook line for an emergency grid (memory emergency-day-post; the last day's tool is ops/emergency-1028.sh). */
export function emergencyRunbook(nowMs, day = new Date(nowMs).toISOString().slice(0, 10)) {
  const md = day.slice(5, 7) + day.slice(8, 10);
  return `The tool for ${day} is ~/blwp-testnet4/ops/emergency-${md}.sh (if missing, a copy of the last one, emergency-1028.sh, with END = the next day 00:00Z, GRID_MIN_CENSUS = a census `
    + `without the stopped nodes, GRID_EXPECT_GAME = the ids the seats list). Per game a DRY run first: systemd-run --user --unit=emergency${md}-dry-<game> --collect -E DRY=1 /bin/bash `
    + `~/blwp-testnet4/ops/emergency-${md}.sh <game>, and without DRY once it passes. Never Next Block via PAID_NB90_GRID with the runner's built-in core.`;
}
/** THE HOOK to automate the emergency grid later (kanban #759: "do NOT post emergency grids automatically yet"). Not called. */
export async function emergencyGrid() { throw new Error('emergency grids are not posted automatically yet (kanban #759); post them by the runbook'); }

// ---------------------------------------------------------------- ALERTS: new, again after an hour, resolved
export function alertsDue(problems, st, cfg, nowMs) {
  const out = [], live = new Set();
  for (const p of problems) {
    if (!p.alert) continue;
    live.add(p.key);
    const a = st.alerts[p.key];
    if (!a) { out.push({ key: p.key, kind: 'new', text: alertText(p, cfg, null) }); continue; }
    a.absent = 0;
    if (!p.noRepeat && nowMs - a.lastMs >= cfg.repeatMs) out.push({ key: p.key, kind: 'again', text: alertText(p, cfg, a) });
  }
  // resolved once the problem is gone two passes in a row (no flapping)
  for (const [key, a] of Object.entries(st.alerts)) {
    if (live.has(key)) continue;
    if (problems.some((p) => p.key === key)) { a.absent = 0; continue; }   // still seen, not worth an alert now: not resolved either
    a.absent = (a.absent || 0) + 1;
    if (a.absent >= 2) out.push({ key, kind: 'resolved', text: `[health-watcher] #${a.ticket} ${cfg.chat.mention} RESOLVED: ${a.title} (since ${hm(a.firstMs)} UTC, ${mins(nowMs - a.firstMs)} min)` });
  }
  return out;
}
// SHORT AND SCANNABLE (the owner on the first live alerts, 2026-10-28: "Übersichtlichere Ausgabe, weniger wall of text"): a head line, one
// "•" line per app or item, one "Tried:" and one "Needs:" line of a few words - the runbooks stay on the card; STILL is the head line alone
export function alertText(p, cfg, was) {
  const head = `[health-watcher] #${p.ticket} ${cfg.chat.mention} ${was ? `STILL (since ${hm(was.firstMs)} UTC)` : 'PROBLEM'}: ${p.title}`;
  if (was) return head;
  return [head, ...(p.lines || []).map((l) => `• ${l}`), ...(p.plain || []), `Tried: ${(p.tried || []).join('; ') || 'nothing'}`, `Needs: ${p.needs || '-'}`].join('\n');
}
/** The kept state after an alert was posted (only then: a failed post is tried again next pass). */
export function markAlerted(st, a, problems, nowMs) {
  if (a.kind === 'resolved') { delete st.alerts[a.key]; return; }
  const p = problems.find((x) => x.key === a.key);
  // a thing that happened once (kanban #6095): remembered as told, never said again or "resolved"
  if (p.once) { Object.assign(st.told, p.once); return; }
  st.alerts[a.key] = { ...(st.alerts[a.key] || { firstMs: nowMs }), lastMs: nowMs, title: p.title, ticket: p.ticket, absent: 0 };
}

// ---------------------------------------------------------------- SEATS DOWN: CHECKED TWICE, SAID ONCE (kanban #2773, the owner 2026-11-21 22:01:
// "Warnungen minimieren ausser sie sind wirklich akkurat und wichtig" - four "seat N not answering" alerts for an 8 s stall at load 12.9)
/** Each alerting seat-down (and every-seat-down) is asked again with a longer timeout; one that answers is logged, not alerted. */
export async function recheckSeats(io, problems, f, cfg) {
  const base = (p) => p.key.slice('seat-down:'.length);
  const asks = problems.filter((p) => p.alert && /^seat-down:/.test(p.key)).filter((p) => {
    const s = f.seats.find((x) => x.base === base(p)), u = s && s.unit ? f.units[s.unit] : null;
    return !(u && u.active && u.active !== 'active');   // a unit failed or stopped is down: no second look needed
  });
  await Promise.all(asks.map(async (p) => {
    const a = await io.identity(base(p), cfg.seatRecheckMs).catch(() => ({ ok: false }));
    if (a && a.ok) { p.alert = false; p.title += ` (answered a ${Math.round(cfg.seatRecheckMs / 1000)} s check)`; }
  }));
  const all = problems.find((p) => p.key === 'seats-all-down' && p.alert);
  if (all) {
    const some = f.seats.slice(0, 3);
    const got = await Promise.all(some.map((s) => io.identity(s.base, cfg.seatRecheckMs).catch(() => ({ ok: false }))));
    if (got.some((a) => a && a.ok)) { all.alert = false; all.title += ` (a ${Math.round(cfg.seatRecheckMs / 1000)} s check answered)`; }
  }
}
/** "seats 2, 5, 6, 7 not answering for 12 min": the alerting seat-downs become one problem `seats-down`; each stays in the log. */
export function combineSeatsDown(problems, nowMs, st) {
  const down = problems.filter((p) => p.alert && /^seat-down:/.test(p.key));
  if (!down.length) return null;
  const names = down.map((p) => p.title.replace(/ not answering.*$/, ''));
  const host = names.filter((x) => /^seat \d+$/.test(x)).map((x) => x.slice(5)), other = names.filter((x) => !/^seat \d+$/.test(x));
  const who = [...(host.length ? [`seat${host.length > 1 ? 's' : ''} ${host.join(', ')}`] : []), ...other].join(', ');
  const since = Math.max(...down.map((p) => { const k = p.key.slice('seat-down:'.length); return (st.seats[k] && st.seats[k].downSince) || nowMs; }));
  for (const p of down) { p.alert = false; p.title += ' (in seats-down)'; }
  const one = { key: 'seats-down', ticket: '759', title: `${who} not answering for ${mins(nowMs - since)} min`, lines: down.map((p, i) => `${names[i]}: ${(p.lines || []).join('; ')}`),
    tried: [...new Set(down.flatMap((p) => p.tried || []))], needs: down.length > 1 ? 'the seats checked, see #759' : down[0].needs, alert: true };
  problems.push(one);
  return one;
}

// ---------------------------------------------------------------- ONE PASS
export async function pass(io, cfg, prev) {
  const nowMs = io.now();
  const f = await gather(io, cfg, prev || {}, nowMs);
  const { state, problems, fixes } = assess(f, prev || {}, cfg);
  // kanban #2773: what we take down ourselves (announced, or a roll running) is logged "planned: ...", not alerted, not restarted
  state.plannedAuto = autoWindow((prev || {}).plannedAuto, f.rolls, nowMs, { graceMs: cfg.plannedAutoMs });
  if (!state.plannedAuto) delete state.plannedAuto;
  const windows = openWindows([...(f.planned || []), ...(state.plannedAuto ? [state.plannedAuto] : [])], nowMs, { graceMs: cfg.plannedGraceMs });
  applyPlanned(problems, fixes, windows, cfg);
  // kanban #2773: a seat is alerted only when a second, longer check fails too, and all of them in one message
  await recheckSeats(io, problems, f, cfg);
  combineSeatsDown(problems, nowMs, state);
  if (f.censusProbe) state.census = { atMs: f.censusProbe.atMs, answering: f.censusProbe.answering };
  // g. the testnet LNDs and the test bots' top-ups (kanban #3893): their own pass counts in state.bots (assess() clears unknown streak keys)
  if (cfg.bots && (cfg.bots.lnds.length || cfg.bots.bots.length)) {
    try { f.bots = await gatherBots(io, cfg.bots); problems.push(...botProblems(f.bots, state.bots = state.bots || {}, cfg.bots, cfg, nowMs)); }
    catch (e) { problems.push({ key: 'bots-unread', ticket: '3893', title: 'bots and LNDs not read', lines: [String(e.message).slice(0, 160)], tried: [], needs: '-', alert: false }); }
  }
  const did = [];
  for (const x of fixes.filter((y) => y.allowed)) {
    if (cfg.dry) { did.push({ ...x, dry: true, why: x.kind === 'cpfp' ? (await doCpfp(io, state, cfg.pubs, x.txid, nowMs, { plan: true }).catch((e) => ({ text: e.message }))).text : null }); continue; }
    try {
      let ok = true, why = null;
      if (x.kind === 'restart-seat') { await io.restartUnit(x.unit); state.lastSeatRestartMs = nowMs; }
      else if (x.kind === 'minerc-add') await io.minercAdd(x.txids);
      else if (x.kind === 'resend') why = await doResend(io, state, x, nowMs);
      else if (x.kind === 'cpfp') ({ ok, text: why } = await doCpfp(io, state, cfg.pubs, x.txid, nowMs));
      else if (x.kind === 'public-mine') why = String(await doPublicMine(io, cfg.pubs, x.txids)).trim().split('\n').pop();
      state.fixes[x.key] = { kind: x.kind, unit: x.unit, txids: x.txids, atMs: nowMs, recheck: 'pending' };
      did.push({ ...x, ok, why });
    } catch (e) { did.push({ ...x, ok: false, why: e.message }); problems.push({ key: `fix-failed:${x.key}`, ticket: '759', title: `the fix ${x.kind} ${x.unit || ''} failed`, lines: [e.message], tried: [x.kind], needs: 'a hand', alert: true }); }
  }
  const alerts = alertsDue(problems, state, cfg, nowMs), posted = [];
  for (const a of alerts) {
    const sig = BOT_KEYS.test(a.key) && !!io.signal;   // kanban #3893: a bot that cannot top up, a testnet LND down - to Signal too
    if (cfg.dry) { posted.push({ ...a, dry: true, signal: sig }); markAlerted(state, a, problems, nowMs); continue; }
    let chat = null, signal = null;
    try { await io.post(a.text); chat = true; } catch (e) { chat = e.message; }
    if (sig) { try { await io.signal(a.text); signal = true; } catch (e) { signal = e.message; } }
    if (chat === true || signal === true) { markAlerted(state, a, problems, nowMs); posted.push({ ...a, ok: true, signal: sig ? signal : undefined, why: chat === true ? undefined : `chat: ${chat}` }); }
    else posted.push({ ...a, ok: false, why: `${chat}${sig ? `; signal: ${signal}` : ''}` });
    // the money alerts also reach the owner's phone (kanban #2773): new, again and resolved; a failed Signal send is said in the log
    if (/^(gateway|no-open):/.test(a.key) && io.signal && cfg.signal.to) {
      try { await io.signal(a.text); posted.push({ ...a, kind: `${a.kind} signal`, ok: true }); } catch (e) { posted.push({ ...a, kind: `${a.kind} signal`, ok: false, why: e.message }); }
    }
  }
  state.lastPassMs = nowMs;
  return { state, facts: f, problems, fixes, did, alerts: posted, planned: windows };
}

// ---------------------------------------------------------------- THE REAL WORLD
const run = (cmd, args, { timeout = 30000, input } = {}) => new Promise((ok, no) => {
  const c = execFile(cmd, args, { timeout, maxBuffer: 4 << 20 }, (e, out, err) => (e ? no(new Error(`${cmd} ${args[0] || ''}: ${String(err || e.message).trim().slice(0, 300)}`)) : ok(String(out))));
  if (input != null) { c.stdin.end(input); }
});
export function realIo(cfg) {
  // a chain's bitcoin-cli in a bash script: ours here, the public chain's over one ssh to the test host (its login shell is zsh: bash -s)
  // (kanban #1124: the ssh bitcoind is the public chain's second source only, and never longer than HW_PUBLIC_SSH_S)
  const onChain = (chain, script, timeout = 120000) => (chain === 'public'
    ? run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', cfg.pubs.publicHost, 'bash -s'], { timeout: Math.min(timeout, cfg.pubs.publicSshMs), input: script })
    : run('bash', ['-s'], { timeout, input: script }));
  const cliOf = (chain) => (chain === 'public' ? cfg.pubs.publicCli : cfg.pubs.oursCli.join(' '));
  const get = async (base, path, ms = 10000) => {
    try {
      const r = await fetch(base + path, { signal: AbortSignal.timeout(ms) });
      if (!r.ok) return { ok: false, why: `HTTP ${r.status}` };
      return { ok: true, body: await r.json() };
    } catch (e) { return { ok: false, why: e.name === 'TimeoutError' ? `no answer in ${ms / 1000} s` : e.message }; }
  };
  // the public chain by Esplora (kanban #1124): each base in turn, HW_ESPLORA_MS each; a base that failed steps back for 10 min.
  // { ok, status (0: no answer), text, base }
  const benched = new Map();
  const publicHttp = async (method, path, body) => {
    const bases = cfg.pubs.esplora.slice().sort((a, b) => (benched.get(a) || 0) - (benched.get(b) || 0));
    let last = { ok: false, status: 0, text: 'no Esplora base' };
    for (const base of bases) {
      try {
        const r = await fetch(base + path, { method, body, headers: body != null ? { 'content-type': 'text/plain' } : undefined, signal: AbortSignal.timeout(cfg.pubs.esploraMs) });
        const text = await r.text();
        if (r.status >= 500 || r.status === 429) { benched.set(base, Date.now() + 600000); last = { ok: false, status: r.status, text, base }; continue; }
        if ((benched.get(base) || 0) < Date.now()) benched.delete(base);
        return { ok: r.ok, status: r.status, text, base };
      } catch (e) { benched.set(base, Date.now() + 600000); last = { ok: false, status: 0, text: e.name === 'TimeoutError' ? `${base}: no answer in ${cfg.pubs.esploraMs / 1000} s` : `${base}: ${e.message}`, base }; }
    }
    return last;
  };
  const ssh = (cmd, input) => run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', cfg.minerc.host, cmd], { timeout: 60000, input });
  return {
    now: () => Date.now(),
    loadavg: async () => readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).map(Number),
    meminfo: async () => { try { return meminfoOf(readFileSync('/proc/meminfo', 'utf8')); } catch { return null; } },
    topProcs: async () => { try { return topLine(await run('ps', ['-eo', 'pcpu,args', '--sort=-pcpu', '--no-headers'])); } catch { return null; } },
    get,
    identity: async (base, timeoutMs = 8000) => {
      try {
        const sentMs = Date.now(), r = await fetch(base + '/identity', { signal: AbortSignal.timeout(timeoutMs) }), offMs = clockOff({ dateMs: Date.parse(r.headers.get('date')), sentMs, gotMs: Date.now() });   // #6202
        if (!r.ok) return { ok: false, why: `HTTP ${r.status}` };
        const b = Buffer.from(await r.arrayBuffer());
        if (b.length === 32) return { ok: true, key: b.toString('hex'), offMs };
        try { const j = JSON.parse(b.toString()); return { ok: true, key: j.node || j.key || null, offMs }; } catch { return { ok: true, key: null, offMs }; }
      } catch (e) { return { ok: false, why: e.name === 'TimeoutError' ? `no answer in ${Math.round(timeoutMs / 1000)} s` : e.message }; }
    },
    units: async (units) => {
      const out = {};
      try {
        const txt = await run('systemctl', ['--user', 'show', ...units, '-p', 'Id', '-p', 'ActiveState', '-p', 'SubState', '-p', 'NRestarts', '-p', 'ActiveEnterTimestampMonotonic']);
        const upMs = uptime() * 1000;   // both count from the boot (systemd's in microseconds)
        for (const block of txt.split(/\n\n+/)) {
          const m = Object.fromEntries(block.split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
          if (m.Id) out[m.Id] = { active: m.ActiveState, sub: m.SubState, nRestarts: m.NRestarts != null ? Number(m.NRestarts) : null,
            upMs: Number(m.ActiveEnterTimestampMonotonic) > 0 ? Math.max(0, upMs - Number(m.ActiveEnterTimestampMonotonic) / 1000) : null };
        }
      } catch { /* not known this pass */ }
      return out;
    },
    restartUnit: (unit) => run('systemctl', ['--user', 'restart', unit], { timeout: 120000 }),
    // kanban #4886: an old-host bitcoind's block count over the miner C ssh, null when it does not answer
    macBitcoind: async (cli) => { try { const v = Number(String(await ssh(`${cli} getblockcount`)).trim()); return Number.isFinite(v) ? v : null; } catch { return null; } },
    // which txids miner C lists: one ssh, the txids on stdin; null when the second machine does not answer
    minercCheck: async (txids) => {
      try {
        const out = await ssh(`cd ~/${cfg.minerc.dir} && while read t; do grep -qx "$t" watch-pending.txt && echo "L $t" || echo "M $t"; done`, txids.join('\n') + '\n');
        const rows = out.split('\n').map((l) => l.split(' ')).filter((x) => x.length === 2 && /^[0-9a-f]{64}$/.test(x[1]));
        return { listed: rows.filter((x) => x[0] === 'L').map((x) => x[1]), missing: rows.filter((x) => x[0] === 'M').map((x) => x[1]) };
      } catch { return null; }
    },
    // as ops/pending-to-minerc.sh / minerc-727.sh: a backup, the txids appended once each, then the miner stopped - loop-c.sh starts it again with the list
    playtest: async (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } },   // kanban #5112
    wallet: (c, nowMs) => readWallet((cmd, args, timeout) => run(cmd, args, { timeout }), c, nowMs),
    federations: (c) => readFederations(run, c),   // kanban #6960
    hostMem: (hosts) => readHostMem(run, hosts),   // kanban #6949
    faults: (logs, prev) => readFaults(run, logs, prev),   // kanban #7620
    faucets: (due, prev, nowMs) => readFaucets(run, due, prev, nowMs),   // kanban #5974, #5940
    timerJobs: (c) => readTimerJobs(run, c),   // kanban #6973
    claims: (seats) => readClaims(globalThis.fetch, seats),   // kanban #6969
    mirrors: (c) => readMirrors(run, c),   // kanban #6966
    chainLook: async (chain, opts) => parseLook(await onChain(chain, lookScript(cliOf(chain), opts), 300000)),
    publicHttp: cfg.pubs.esplora.length ? publicHttp : undefined,
    chainCalls: async (chain, calls) => {
      if (!calls.length) return [];
      if (chain === 'public' && cfg.pubs.esplora.length) {
        try { return await esploraCalls(publicHttp, calls); } catch (e) { if (!cfg.pubs.publicSsh) return calls.map(() => ({ ok: false, out: '', err: e.message })); }
      }
      return parseCalls(await onChain(chain, callsScript(cliOf(chain), calls)), calls.length);
    },
    run: (cmd, args, timeout) => run(cmd, args, { timeout }),
    // the ops grids of the last HW_PUB_SOURCE_H: ~/blwp-testnet4/emergency-*.log
    opsPublished: async () => {
      const out = [];
      try {
        for (const n of readdirSync(cfg.pubs.opsDir)) {
          if (!/^emergency-.*\.log$/.test(n)) continue;
          const path = `${cfg.pubs.opsDir}/${n}`;
          if (Date.now() - statSync(path).mtimeMs > cfg.pubs.sourceMs) continue;
          out.push(...opsPublished(readFileSync(path, 'utf8')));
        }
      } catch { /* none */ }
      return out;
    },
    minercAdd: async (txids) => {
      await ssh(`cd ~/${cfg.minerc.dir} && cp watch-pending.txt watch-pending.txt.pre-hw && while read t; do grep -qx "$t" watch-pending.txt || echo "$t" >> watch-pending.txt; done && (pkill -f "node miner-lean-c.mjs" || true)`, txids.join('\n') + '\n');
    },
    // kanban #2773: one gateway read the way its node reads it (hosts.js), the last reading as `prev` for the balance check
    gateway: (g, prev) => readGateway(g, { prev }),
    // kanban #2773: the planned downtime windows (no file is none) and the roll jobs running (units and processes; none when unread)
    planned: async () => { try { const j = JSON.parse(readFileSync(cfg.plannedFile, 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; } },
    rolls: async () => rollsIn(await run('systemctl', ['--user', 'list-units', '--type=service', '--state=active,activating', '--no-legend', '--plain', 'roll*', 'restart*']).catch(() => ''),
      await run('pgrep', ['-af', '(^|[ /])(roll|restart)[A-Za-z0-9_.-]*\\.(sh|mjs)( |$)']).catch(() => '')),
    // kanban #2773: the announced moves; no file is none
    gatewayMoves: async () => { try { const j = JSON.parse(readFileSync(cfg.gatewayMovesFile, 'utf8')); return Array.isArray(j) ? j : (j && Array.isArray(j.moves) ? j.moves : []); } catch { return []; } },
    // kanban #2773: the owner's Signal, through the local signal-cli daemon's JSON-RPC (never restarted from here)
    signal: async (text) => {
      const r = await fetch(cfg.signal.url, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'send', params: { recipient: [cfg.signal.to], message: text } }), signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`signal HTTP ${r.status}`);
      const j = await r.json().catch(() => ({})); if (j.error) throw new Error(`signal: ${j.error.message || 'error'}`);
    },
    // kanban #3893: a bot's balance file, here ('-') or over one ssh; a Signal message through the local signal-cli
    readBotFile: async (b) => (b.host === '-' ? readFileSync(b.path, 'utf8') : run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', b.host, `cat ${b.path}`], { timeout: 30000 })),
    signal: cfg.bots && cfg.bots.signal.toFile ? (text) => signalSend(cfg.bots, text, { readFile: (f) => readFileSync(f, 'utf8') }) : undefined,
    // a PLAIN channel message as bot claude: no thread_id, no reply_to (memory arena-chat-mandatory)
    post: async (text) => {
      const token = readFileSync(cfg.chat.tokenFile, 'utf8').trim();
      const r = await fetch(cfg.chat.url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`chat HTTP ${r.status}`);
    },
  };
}

/** `ps -eo pcpu,args` as "seat 6 70%, seat 1 68%, bitcoind 51%": a seat by its port, anything else by its program's name. */
export function topLine(ps, k = 4) {
  return ps.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, k).map((l) => {
    const [pct, ...args] = l.split(/\s+/), a = args.join(' ');
    const seat = /src\/main\.js (\d+)/.exec(a);
    const prog = String(args[0] || '?').replace(/^\[|\]$/g, '').split('/').pop();
    const script = prog === 'node' ? (/\S+\.m?js/.exec(a) || [''])[0].split('/').pop() : '';
    return `${seat ? seatName(`x:${seat[1]}`) : script ? `node ${script}` : prog} ${Math.round(Number(pct))}%`;
  }).join(', ');
}

// kanban #4039: every pass goes to the journal (stdout) and, with HW_LOG set, to that file as well - the 11-28 restart dropped the
// file (ops/health-watcher.log stopped at 11-28 07:16Z) and readers of it saw a stale log
export function logLine(text, file = process.env.HW_LOG) {
  console.log(text);
  if (file) { try { appendFileSync(file, text.endsWith('\n') ? text : `${text}\n`); } catch (e) { console.log(JSON.stringify({ hw: 'log file not written', file, why: e.message })); } }
}
const say = (text) => logLine(text);

export function loadState(path) { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; } }
export function saveState(path, st) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path + '.tmp', JSON.stringify(st, null, 1)); renameSync(path + '.tmp', path); }

/** What a pass did, for the log: one JSON line, and in --dry each alert written out. */
export function report(r, cfg) {
  const out = [JSON.stringify({ hw: 'pass', at: new Date(r.facts.nowMs).toISOString(), dry: cfg.dry, load: r.facts.load,
    ...(r.facts.wallet ? { wallet: walletLine(r.facts.wallet, cfg.wallet) } : {}),
    ...(r.facts.federations ? { federations: federationsLine(r.facts.federations) } : {}),
    ...(r.facts.hostMem ? { hostMem: hostMemLine(r.facts.hostMem) } : {}),
    ...(r.facts.faults ? { faults: faultsLine(r.facts.faults) } : {}),
    ...(r.facts.faucets ? { faucets: faucetsLine(r.facts.faucets) } : {}),
    ...(r.facts.timerJobs ? { timerJobs: timerJobsLine(r.facts.timerJobs) } : {}),
    ...(r.facts.explorer ? { explorer: explorerLine(r.facts.explorer, cfg.explorer, r.facts.nowMs) } : {}),
    ...(r.facts.claims ? { claims: claimsLine(r.facts.claims, cfg.claims) } : {}),
    ...(r.facts.mirrors ? { mirrors: mirrorsLine(r.facts.mirrors) } : {}),
    ...(r.facts.mem ? { mem: `${r.facts.mem.availMb} MB available, swap ${r.facts.mem.swapFreeMb}/${r.facts.mem.swapTotalMb} MB free` } : {}),
    // kanban #5114: one line per game and day - readable by its pinned client, seated 30 min before its start
    playable: playableLines(r.facts),
    seats: `${r.facts.seats.filter((s) => s.ok).length}/${r.facts.seats.length}`, lists: `${r.facts.lists.filter(Boolean).length}/${r.facts.lists.length}`,
    problems: r.problems.map((p) => `${p.alert ? '!' : '-'} ${p.key}: ${p.title}`),
    ...(r.planned && r.planned.length ? { planned: r.planned.map((w) => `${w.what} until ${new Date(Number(w.untilMs)).toISOString().slice(11, 16)}${w.auto ? ' (roll seen)' : ''}`) } : {}),
    fixes: r.fixes.map((x) => `${x.allowed ? (cfg.dry ? 'would' : 'do') : 'held'} ${x.kind} ${x.unit || (x.txid ? x.txid.slice(0, 8) : `${x.chain ? `${x.chain} ` : ''}${(x.txids || []).length} txid(s)`)}${x.blocked.length ? ` (${x.blocked.join('; ')})` : ''}`),
    did: r.did.map((x) => `${x.kind} ${x.unit || x.chain || (x.txid || '').slice(0, 8)}${x.txids ? ` ${x.txids.map((t) => t.slice(0, 8)).join(',')}` : ''}${x.dry ? ' (dry)' : x.ok ? ' ok' : ' FAILED'}${x.why ? `: ${x.why}` : ''}`),
    alerts: r.alerts.map((a) => `${a.kind} ${a.key}${a.dry ? ` (dry: not posted${a.signal ? ', would signal' : ''})` : a.ok ? ` posted${a.signal === true ? ' + signal' : a.signal ? ` (signal failed: ${a.signal})` : ''}` : ` NOT POSTED ${a.why}`}`) })];
  if (cfg.dry) {
    for (const p of r.problems) out.push(`--- detected ${p.key}${p.alert ? '' : ' (no alert yet)'}\n${alertText(p, cfg, null)}`);
    for (const a of r.alerts) out.push(`--- would post (${a.kind}):\n${a.text}`);
  }
  return out.join('\n');
}

async function main() {
  const cfg = config(process.env, process.argv.slice(2)), io = realIo(cfg);
  if (!cfg.once) watchSilent(io, cfg, silentConfig(process.env), say);
  for (;;) {
    const t0 = Date.now();
    try {
      const r = await pass(io, cfg, loadState(cfg.statePath));
      saveState(cfg.statePath, r.state);
      say(report(r, cfg));
    } catch (e) { say(JSON.stringify({ hw: 'pass failed', at: new Date().toISOString(), why: e.stack || e.message })); }
    if (cfg.once) break;
    await new Promise((ok) => setTimeout(ok, Math.max(30000, cfg.intervalMs - (Date.now() - t0))));
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
