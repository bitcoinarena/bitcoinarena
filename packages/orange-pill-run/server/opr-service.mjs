// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ORANGE PILL RUN ROUND SERVICE (kanban #3245; #3248 rounds, entry, attempts, board, pot; #3249 server-checked scores, bot signals, replays;
// #3250 X placement, bounty, payout lists with sign-off; #3256 rounds posted on chain, test rounds). One process, one node:sqlite file.
// Everything it needs from outside is handed in, so tests run it with fakes:
//   sim { buildLevel(candles, seed, version), runLog(L, log, { maxSteps }), GAME_VERSION }   (src/sim, the same code the page runs; with newWorld,
//       stepWorld, botInput too the bot likelihood also measures the reactions to hazards on the replayed world, kanban #3274)
//   fetchCandles(day) -> 48 candles of that UTC day                                  (src/candles.mjs)
//   checkLevel(candles, roundId, { version }) -> { ok, seed, tries, hash }                  (src/level-check.mjs)
//   invoices { create, lookup, cancel? }                                             (opr-invoices.mjs: one testnet4 lnd; cancel #4060)
//   chain { post(payloadHex) -> txid, status(txid) -> { confirmations, height } }    (opr-chain.mjs; null: no post, a round opens on its level)
//   xLookup(handle) -> { userId, username, why }: whether an X account of that name exists (arena-node/src/bounty-verify.js xByName; userId null:
//       none, or not read). The game's own X links (kanban #3331) are kept here, per game key, in x_links - never in the bug bounty's book
//   (kanban #3381, owner 2026-11-23: "Bounty und Spiel müssen unabhängig sein"): the bug bounty's Season 2 book is not read here at all - no s2
//   botXHandles() -> Set of lower-case X handles on the bot list (FAUCET_BOT_X_HANDLES, read on every call)
//   alert(text): the owner's alert hook (off unless configured)
//   lnCheck(address) -> { ok, address } | { ok: false, why }: a player's Lightning address asked at its wallet (opr-lnaddress.mjs checkLnAddress)
// NOTHING IS PAID HERE. NO PRIZE ANY MORE (kanban #3927, owner 2026-11-28: "Keine Bounties und Tagespreise mehr"): no payout list is written
// for a round, none is approved, rejected or claimed, and GET /admin/payable names none - the lists already stored are only read (GET /admin/lists),
// a waiting one stays unpaid. No Lightning address or X handle is taken (POST /lnaddress, /x, /claim answer 410); the board is the leaderboard only.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { eventRefusal } from '../../arena-node/src/nostr-relay.js';
import { HTTP_AUTH_KIND } from '../../arena-node/src/feedback-store.js';
import { encodeRoundPost, levelHashOf } from './opr-chain.mjs';
import { bestPerPlayer, payoutLists, SPLIT } from './opr-payout.mjs';
import { checkLnAddress, lnAddressSyntax, LN_CHECKS_PER_HOUR } from './opr-lnaddress.mjs';
import { runFeatures, nearLogs, deviceOf, scoreRun, topReasons, strongRuns, gridOf, HOLD_ABOVE } from './opr-botscore.mjs';
import { ipKey, ipNetsOf } from '../../arena-node/src/faucet.js';
import { readFileSync } from 'node:fs';

/** The X handle as typed (@name, name or an x.com link) -> the bare name, or null when it cannot be one (kanban #3331). */
export function xHandleOf(text) {
  const n = String(text == null ? '' : text).trim().replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, '').replace(/^@/, '').replace(/[/?#].*$/, '');
  return /^[A-Za-z0-9_]{1,15}$/.test(n) ? n : null;
}
export const X_CHECK_GAP_MS = 15000, X_CHECKS_PER_HOUR = 20, LN_CHECK_GAP_MS = 5000;
export const X_HOUSE = 'bitcoinarena_io', X_HOUSE_URL = 'https://x.com/bitcoinarena_io';   // kanban #3534: the account a placed player follows
const NO_PRIZE = { ok: false, code: 410, why: 'the Orange Pill Run has no prize any more - no payout, no Lightning address, no X link (kanban #3927)' };
const houseX = () => new Set(String(process.env.OPR_HOUSE_X || 'bitcoinarena_io').split(',').map((x) => x.trim().replace(/^@/, '').toLowerCase()).filter(Boolean));   // kanban #3392
const botListFromEnv = () => { try { const f = process.env.FAUCET_BOT_X_HANDLES; return new Set(f ? readFileSync(f, 'utf8').split('\n').map((l) => l.trim().replace(/^@/, '').toLowerCase()).filter((l) => l && !l.startsWith('#')) : []); } catch { return new Set(); } };

const DAY_MS = 86400000, MIN_MS = 60000;
export const DEFAULTS = Object.freeze({
  firstDay: '2026-11-23', daily: true, entrySats: 0, maxAttempts: 5, submitMs: 10 * MIN_MS, lastCallMs: 5 * MIN_MS, invoiceS: 600,
  // FOLLOWING @bitcoinarena_io IS REQUIRED (kanban #3534, owner 2026-11-23 ~18:10Z "X folgen Pflicht ab sofort"): a round that ends after followSince
  // places only a key whose X link follows; followTop: how many of a round's best linked keys are asked again on X before its lists are made, and
  // every followEveryMs while a list waits (an unfollow before the payout loses the place)
  followSince: '2026-11-23T18:10:00Z', followTop: 10, followEveryMs: 30 * MIN_MS,
  verifyGraceMs: 60 * MIN_MS,   // kanban #3927: no play bounty any more (it was 2,500 real sats a round)
  lnChecksPerMinAll: 60, xChecksPerMinAll: 15,   // kanban #3333, #3353: wallet asks and X lookups per minute of all keys of ONE caller address (ipKey)
  lnChecksPerMinNet: 600, xChecksPerMinNet: 150,   // kanban #3353: the whole service's backstop per minute; a key with a run in a round still listing is not held by it
  // kanban #3597: X lookups waiting or running at once - per caller address and for the whole service (the X client answers one per 3 s); and how
  // long (wall clock) the tick waits for the list-time follow re-check before it writes the lists with the answers it has
  xInFlightPerCaller: 1, xInFlightMost: 5, followWaitMs: 5000,
  bountyClaimMs: 7 * DAY_MS, alertAfterMs: 15 * MIN_MS, fastSlackMs: 1000, maxSteps: 180 * 60,
  entryPayMs: 30000,   // kanban #3603: a paid run's entry settles within this of its start (and before its submit), or the run does not count
  confirmations: 1, publicBases: ['https://testnet-stage.bitcoinarena.io/api/opr'], promoEnd: null, adminSha: '', workerKey: '', showTest: false, ipCrowd: 3,
  testMinutesMost: 24 * 60, logPressesMost: 6000, bodyMost: 256 * 1024, ipAttemptsShare: 2,
  ipUnplayedShare: 10,   // kanban #3598: an address's attempts that keep nothing, per round, at most this many times its kept-run share (100 in a daily round)
  ipUnplayedWindowMs: MIN_MS,
  unplayedNetRows: 2000,
  unplayedAddrRows: 1000,   // kanban #4841: never-played rows one caller address (ipKey) may hold of its network's unplayedNetRows - the rest stays for the network's other addresses
  openAttemptsPerKey: 1,   // ruling #4438 (2): started, unsubmitted, not timed-out attempts one key holds at once   // kanban #4368/#4378/#4379, ruling #4438 (3): never-played attempt rows kept per round of one network (/24, /48)
    // kanban #3755: ... counted over the attempts it opened in this last span only (a burst never locks the round)
  refusedLogNetBytes: 2e6, refusedLogRoundBytes: 200e6,   // kanban #3355: refused logs kept per round from one network (IPv6 /48, IPv4 /24) and from all
  // (kanban #3582: the network budget counts the logs of scored runs too - every log a round keeps from that network)
});
// FREE ROUNDS (kanban #3273, owner 2026-11-22: "a free round - no testnet sats, but 2,000 real sats for the winner" - since 10,000, #3251): a round made now has
// entry_sats 0. A free run starts at once (no invoice, no lnd), counts as paid (paid_ms = its start), is scored at submit; the round has no pot
// and no pot list - only the bounty list. A round made earlier with entry_sats > 0 keeps the paid path below unchanged
export const AUTH_AGE_MOST_S = 60;
export const TEST_ATTEMPTS_MOST = 99;   // a test round's attempts per player at most (kanban #3256); the daily rounds keep cfg.maxAttempts (5)
const ADMIN_TRY_WINDOW_MS = 15 * MIN_MS, ADMIN_TRIES_PER_CALLER = 5, ADMIN_TRIES_ALL = 30;   // as the faucet's admin (kanban #3243)
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayStart = (day) => Date.parse(`${day}T00:00:00Z`);
const sha = (x) => createHash('sha256').update(x).digest('hex');
const J = (x, d = null) => { try { return x == null ? d : JSON.parse(x); } catch { return d; } };
// A RUN'S PAGE TELEMETRY AS PLAIN DATA (kanban #3310, audit opr-a5-2-1, high): client = {"ua":{"toString":1,"valueOf":1}} made String(client.ua) throw
// in deviceOf at every list tick - no payout list was ever written and GET /admin/runs answered 500. Own toString/valueOf keys are dropped at every depth.
const plainClient = (k, v) => (k === 'toString' || k === 'valueOf' ? undefined : v);
const JC = (x, d = null) => { try { return x == null ? d : JSON.parse(x, plainClient); } catch { return d; } };

/** A well-formed input log: { v, presses: [[down, up], ...] }, sorted, non-overlapping whole steps, nothing else. */
export function logRefusal(log, { maxSteps, most = 6000 } = {}) {
  if (!log || typeof log !== 'object' || Array.isArray(log)) return 'the log is not an object';
  const keys = Object.keys(log).sort().join(',');
  if (keys !== 'presses,v') return 'the log has other fields than v and presses';
  if (typeof log.v !== 'string' || !log.v || log.v.length > 32) return 'the log names no game version';
  if (!Array.isArray(log.presses) || log.presses.length > most) return 'the presses are not a list';
  let last = -1;
  for (const p of log.presses) {
    if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isSafeInteger)) return 'a press is not two whole step numbers';
    const [d, u] = p;
    if (d < 0 || u <= d || d <= last || u > maxSteps) return 'the presses are not sorted, not separate or out of the run';
    last = u;
  }
  return null;
}

/** Bot signals of one run, read from its own log (kanban #3249): too regular, frame-perfect holds; the hidden tab as the page reports it. */
export function runSignals(log, client = {}) {
  const f = {};
  const ps = log.presses;
  if (ps.length >= 12) {
    const gaps = ps.slice(1).map((p, i) => p[0] - ps[i][0]);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length);
    if (mean > 0 && sd / mean < 0.03) f.regular = true;
    if (new Set(ps.map(([d, u]) => u - d)).size === 1) f.sameHold = true;
  }
  if (client && (client.visible === false || Number(client.hiddenMs) > 0)) f.hidden = true;
  return f;
}

// FREE ONLY ON 2.0 (kanban #4061, ruling 13778 (a)): a paid entry without a prize is money taken for nothing. An entry fee is refused wherever
// a round is made (the config, POST /admin/test-round), a round stored with one is not served, no invoice is made for an entry, and no answer
// names a pot, a prize or a fee. A paid run comes back only through #3926's network-game payout (spec §25A.8), as its own decision.
export const FREE_ONLY = 'the 2.0 Orange Pill Run is free: no entry fee (kanban #4061)';
const namesFee = (x) => x && ['entrySats', 'entry_sats', 'fee', 'feeSats', 'sats'].some((k) => x[k] != null && x[k] !== '' && Number(x[k]) !== 0);
export function createOpr(o = {}) {
  const cfg = { ...DEFAULTS, ...(o.cfg || {}) };
  if (namesFee({ entrySats: cfg.entrySats })) throw new Error(`OPR_ENTRY_SATS (cfg.entrySats) is ${cfg.entrySats}: ${FREE_ONLY}`);
  // THE PROMOTION'S END (kanban #3328, owner 2026-11-22: one week from the first daily round - the last one is 2026-11-29, the end 2026-11-30 00:00Z):
  // cfg.promoEnd an ISO time or date (OPR_PROMO_END; null: open-ended). No daily round is made that would end after it; the public round names it
  const promoEndMs = cfg.promoEnd == null || cfg.promoEnd === '' ? null : Date.parse(String(cfg.promoEnd));
  if (promoEndMs !== null && !Number.isFinite(promoEndMs)) throw new Error(`promoEnd is not a time: ${cfg.promoEnd}`);
  const dailyDay = (day) => cfg.daily && day >= cfg.firstDay && (promoEndMs === null || dayStart(day) + DAY_MS <= promoEndMs);
  const now = o.now || (() => Date.now());
  const log = o.log || ((m) => console.log(`${new Date().toISOString()} ${m}`));
  const alert = o.alert || (() => {});
  const { sim, fetchCandles, checkLevel, invoices, chain = null } = o;   // o.s2 (the bounty book) is ignored since #3381
  const ceilingOf = o.ceilingOf || null;   // async (candles, seed, version) -> { total, timeS } (kanban #3332; none: the field measure only)
  const lnCheck = o.lnCheck || ((a) => checkLnAddress(a));
  const xLookup0 = o.xLookup || null, botXHandles = o.botXHandles || botListFromEnv;
  // X LOOKUPS IN FLIGHT ARE BOUNDED (kanban #3597, audit opr a7-3-2, high): the X client (bounty-verify.js xByName) answers one call per 3 s from a
  // queue without end, and the minute caps let 15 calls a minute per caller address and 150 for all in - one stranger address's 15 POST /x queued
  // 45 s, every honest POST /x waited behind them, and so did the tick at list time (no list, no round closed or made). Every lookup is counted
  // while it waits or runs: POST /x is refused (429) while its caller address has xInFlightPerCaller waiting or the service xInFlightMost
  // A FAIR SHARE, NOT FIRST COME (kanban #3735, audit opr a8-1-3): five stranger addresses that each kept one POST /x in flight held every slot,
  // and every honest X check was refused. The lookups now wait in a queue of the service's own and go to the X client one at a time (it answers one
  // per 3 s anyway), round-robin by network (IPv6 /48, IPv4 /24: the network served longest ago next). The bounds stay: xInFlightPerCaller per
  // caller address, xInFlightMost in all. When all are taken, a caller whose network holds at least two fewer places than the network holding the
  // most takes that network's newest waiting place (that one is answered the same 429 and may try again) - so one network never holds more than
  // its share while others wait, and no place moves back and forth. The tick's own re-checks (no caller) always get in and go first
  let xBusy = 0;
  const xBusyBy = new Map(), xNetBusy = new Map(), xServed = new Map(), xWait = [];
  let xRunning = false, xSeq = 0;
  const bump = (m, k, d) => { const n = (m.get(k) || 0) + d; if (n > 0) m.set(k, n); else m.delete(k); };
  const xNetOf = (ck) => { if (!ck) return null; if (!ck.startsWith('ip:')) return ck; const ik = ck.slice(3); return ipNetsOf(ik)[0] || ik; };
  const xDone = (e) => { xBusy--; if (e.ck) { bump(xBusyBy, e.ck, -1); bump(xNetBusy, e.net, -1); } };
  const xNext = () => {
    if (xRunning || !xWait.length) return;
    let i = xWait.findIndex((e) => !e.ck);   // the tick's re-checks first
    if (i < 0) {
      i = 0;
      for (let k = 1; k < xWait.length; k++) if ((xServed.get(xWait[k].net) ?? -1) < (xServed.get(xWait[i].net) ?? -1)) i = k;
    }
    const [e] = xWait.splice(i, 1);
    if (e.net) xServed.set(e.net, ++xSeq);
    xRunning = true;
    Promise.resolve().then(() => xLookup0(e.name)).then(e.ok, e.no).finally(() => { xRunning = false; xDone(e); xNext(); });
  };
  /** Room for one more counted lookup of caller ck: true, false (refused), or a waiting place taken from a fuller network (it is answered evicted). */
  const xRoom = (ck) => {
    if ((xBusyBy.get(ck) || 0) >= cfg.xInFlightPerCaller) return false;
    if (xBusy < cfg.xInFlightMost) return true;
    const net = xNetOf(ck), mine = xNetBusy.get(net) || 0;
    let take = -1;
    for (let k = xWait.length - 1; k >= 0; k--) {
      const e = xWait[k];
      if (e.ck && e.net !== net && (xNetBusy.get(e.net) || 0) >= mine + 2 && (take < 0 || (xNetBusy.get(e.net) || 0) > (xNetBusy.get(xWait[take].net) || 0))) take = k;
    }
    if (take < 0) return false;
    const [e] = xWait.splice(take, 1);
    xDone(e); e.ok({ evicted: true });
    return true;
  };
  const xLookup = xLookup0 && ((name, ck = null) => new Promise((ok, no) => {
    const e = { name, ck, net: xNetOf(ck), ok, no };
    xBusy++; if (ck) { bump(xBusyBy, ck, 1); bump(xNetBusy, e.net, 1); }
    xWait.push(e); xNext();
  }));
  const db = new DatabaseSync(o.dbPath || ':memory:');
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS rounds (id TEXT PRIMARY KEY, num INTEGER NOT NULL UNIQUE, test INTEGER NOT NULL, day TEXT, chart_day TEXT NOT NULL,
      start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, candles TEXT, seed TEXT, level_hash TEXT, check_hash TEXT, game_version TEXT NOT NULL,
      entry_sats INTEGER NOT NULL, max_attempts INTEGER NOT NULL, state TEXT NOT NULL, post_txid TEXT, post_height INTEGER, post_ms INTEGER, post_why TEXT,
      ready_ms INTEGER, alerted INTEGER NOT NULL DEFAULT 0, created_ms INTEGER NOT NULL, created_by TEXT, closed_ms INTEGER, listed_ms INTEGER);
    CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, round TEXT NOT NULL, player TEXT NOT NULL, ip TEXT, invoice TEXT, paid_hash TEXT UNIQUE,
      invoice_expires_ms INTEGER, created_ms INTEGER NOT NULL, started_ms INTEGER, token TEXT, deadline_ms INTEGER, submitted_ms INTEGER, log TEXT,
      log_hash TEXT, score TEXT, flags TEXT, client TEXT, state TEXT NOT NULL, why TEXT, review TEXT NOT NULL DEFAULT 'none');
    CREATE INDEX IF NOT EXISTS attempts_by_round ON attempts (round, player);
    CREATE INDEX IF NOT EXISTS attempts_by_state ON attempts (state);
    CREATE TABLE IF NOT EXISTS players (pubkey TEXT PRIMARY KEY, name TEXT, x_account TEXT, x_user_id TEXT, verified INTEGER, seen_ms INTEGER);
    CREATE TABLE IF NOT EXISTS disqualified (round TEXT NOT NULL, player TEXT NOT NULL, why TEXT NOT NULL, by TEXT, at_ms INTEGER NOT NULL, PRIMARY KEY (round, player));
    CREATE TABLE IF NOT EXISTS payout_lists (round TEXT NOT NULL, kind TEXT NOT NULL, rows TEXT NOT NULL, sats INTEGER NOT NULL, carry_sats INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL, by TEXT, at_ms INTEGER, why TEXT, made_ms INTEGER NOT NULL, PRIMARY KEY (round, kind));
    CREATE TABLE IF NOT EXISTS row_rejects (round TEXT NOT NULL, kind TEXT NOT NULL, player TEXT NOT NULL, why TEXT, by TEXT, at_ms INTEGER NOT NULL, PRIMARY KEY (round, kind, player));
    CREATE TABLE IF NOT EXISTS approvals (n INTEGER PRIMARY KEY AUTOINCREMENT, round TEXT NOT NULL, kind TEXT NOT NULL, action TEXT NOT NULL, by TEXT NOT NULL,
      at_ms INTEGER NOT NULL, why TEXT, rows TEXT);
    CREATE TABLE IF NOT EXISTS bounty_claims (round TEXT PRIMARY KEY, player TEXT NOT NULL, ln_address TEXT NOT NULL, at_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS auth_seen (id TEXT PRIMARY KEY, at_ms INTEGER NOT NULL);
    -- kanban #3356 (audit opr a6-1-2): the name check reads lower(name) - without this index every POST /name scanned every player row
    CREATE INDEX IF NOT EXISTS players_name_lc ON players (lower(name));`);
  // PAID WHEN (kanban #3265): a run may start before its entry is paid ("pending entry"); paid_ms is when lnd settled its invoice, and only a paid
  // run is in the pot, on the board and on a list. Rows from before (paid, then started) are paid at their start
  try { db.exec('ALTER TABLE attempts ADD COLUMN paid_ms INTEGER'); db.exec("UPDATE attempts SET paid_ms = started_ms WHERE paid_ms IS NULL AND started_ms IS NOT NULL AND state IN ('started', 'scored', 'rejected', 'timeout')"); } catch { /* there already */ }
  // A CARRY IS DECIDED ONCE (kanban #3266): carry_to is the round an approved pot list's carry went into (null: none open yet, the next one takes it)
  try { db.exec('ALTER TABLE payout_lists ADD COLUMN carry_to TEXT'); } catch { /* there already */ }
  // THE PLAYER'S LIGHTNING ADDRESS (kanban #3250): ln_address the last one its wallet confirmed, ln_address_ms when, ln_since_ms when the player
  // first had a valid one (never moved by a later change: the bounty's "saved by one hour after the round"); ln_checks: the wallet asks of the last hour
  for (const col of ['ln_address TEXT', 'ln_address_ms INTEGER', 'ln_since_ms INTEGER']) { try { db.exec(`ALTER TABLE players ADD COLUMN ${col}`); } catch { /* there already */ } }
  // THE BOT LIKELIHOOD (kanban #3274): bot_feat a run's own features (opr-botscore.mjs runFeatures), made once at submit; held: a list's held rows
  try { db.exec('ALTER TABLE attempts ADD COLUMN bot_feat TEXT'); } catch { /* there already */ }
  try { db.exec('ALTER TABLE payout_lists ADD COLUMN held TEXT'); } catch { /* there already */ }
  // A FLAGGED RUN STOPS THE LIST (kanban #3332): waiting - why a list has no row yet (a suspiciously strong or inhumanly precise run above it waits
  // for the owner's decision); null when none
  try { db.exec('ALTER TABLE payout_lists ADD COLUMN waiting TEXT'); } catch { /* there already */ }
  // THE LEVEL'S CEILING (kanban #3332): what the service's own search reaches on the round's level (src/level-ceiling.mjs, o.ceilingOf in a worker),
  // made once per round after its level; admin only
  for (const col of ['ceiling INTEGER', 'ceiling_s REAL']) { try { db.exec(`ALTER TABLE rounds ADD COLUMN ${col}`); } catch { /* there already */ } }
  // THE GAME'S OWN X LINKS (kanban #3331, owner 2026-11-22: the game must not be tied to feedback reports): one X account per game key and one game
  // key per X account (user_id UNIQUE); linked_ms is when this key took it (the placement rules count from there). x_checks: the lookups asked, for
  // the per-key limit. A MOVE (kanban #3382, owner 2026-11-23): an account moves to another key while the key holding it has no attempt in a
  // running round - the old row stays, released (user_id 'released-<ms>-<id>', never read as a link), and x_link_moves keeps what it held
  db.exec(`CREATE TABLE IF NOT EXISTS x_links (pubkey TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE, username TEXT NOT NULL, linked_ms INTEGER NOT NULL, checked_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS x_link_moves (user_id TEXT NOT NULL, username TEXT NOT NULL, from_pubkey TEXT NOT NULL, from_linked_ms INTEGER NOT NULL, to_pubkey TEXT NOT NULL, at_ms INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS x_link_moves_by_from ON x_link_moves (from_pubkey, at_ms);
    CREATE TABLE IF NOT EXISTS x_checks (player TEXT NOT NULL, at_ms INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS x_checks_by_player ON x_checks (player, at_ms); CREATE INDEX IF NOT EXISTS x_checks_by_time ON x_checks (at_ms);`);
  // FOLLOWS @bitcoinarena_io (kanban #3534): follows 1 / 0 as X last answered (null: not asked yet), follows_ms when, follows_why X's words
  for (const col of ['follows INTEGER', 'follows_ms INTEGER', 'follows_why TEXT']) { try { db.exec(`ALTER TABLE x_links ADD COLUMN ${col}`); } catch { /* there already */ } }
  // A MOVE KEEPS WHAT X SAID (kanban #3579): follows / follows_ms of the link as it was when it moved away (null: a move from before)
  for (const col of ['follows INTEGER', 'follows_ms INTEGER']) { try { db.exec(`ALTER TABLE x_link_moves ADD COLUMN ${col}`); } catch { /* there already */ } }
  db.exec('CREATE TABLE IF NOT EXISTS ln_checks (player TEXT NOT NULL, at_ms INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS ln_checks_by_player ON ln_checks (player, at_ms); CREATE INDEX IF NOT EXISTS ln_checks_by_time ON ln_checks (at_ms);');
  // THE CALLER'S ADDRESS OF A CHECK (kanban #3353): the minute caps of #3333 are counted per caller address, not for all callers together
  for (const tb of ['ln_checks', 'x_checks']) { try { db.exec(`ALTER TABLE ${tb} ADD COLUMN ip_key TEXT`); } catch { /* there already */ } db.exec(`CREATE INDEX IF NOT EXISTS ${tb}_by_ip ON ${tb} (ip_key, at_ms)`); }
  // ONE ADDRESS, A FEW PLAYERS' ATTEMPTS (kanban #3283): ip_key the caller's address as a limit counts it (an IPv6 /64 as one, faucet.js ipKey)
  try { db.exec('ALTER TABLE attempts ADD COLUMN ip_key TEXT'); } catch { /* there already */ }
  db.exec('CREATE INDEX IF NOT EXISTS attempts_by_ip_key ON attempts (round, ip_key)');
  db.exec('CREATE INDEX IF NOT EXISTS attempts_by_ip_time ON attempts (round, ip_key, created_ms); CREATE INDEX IF NOT EXISTS attempts_by_ip_state ON attempts (round, ip_key, state)');   // kanban #3755
  // A REFUSED LOG'S NETWORK AND SIZE (kanban #3355): log_net the caller's IPv6 /48 or IPv4 /24, log_bytes the kept log's length - for the budgets
  for (const col of ['log_net TEXT', 'log_bytes INTEGER']) { try { db.exec(`ALTER TABLE attempts ADD COLUMN ${col}`); } catch { /* there already */ } }
  db.exec('CREATE INDEX IF NOT EXISTS attempts_refused_logs ON attempts (round, log_net, log_bytes)');
  // THE CALLER'S NETWORK OF AN ATTEMPT (kanban #4378, ruling #4438 (3)): its /24 or /48 (netOf), for the never-played row bound per network
  try { db.exec('ALTER TABLE attempts ADD COLUMN net TEXT'); } catch { /* there already */ }
  db.exec('CREATE INDEX IF NOT EXISTS attempts_by_net ON attempts (round, net, submitted_ms)');
  // NEAR-IDENTICAL RUNS, FOUND ONCE (kanban #3282): near_rep the first earlier run of the round this run's log is near (nearLogs) - its own id when
  // none - and presses_n its press count; set at submit, so the bot pass reads groups instead of comparing every pair of logs at list time
  for (const col of ['near_rep TEXT', 'presses_n INTEGER']) { try { db.exec(`ALTER TABLE attempts ADD COLUMN ${col}`); } catch { /* there already */ } }
  db.exec('CREATE INDEX IF NOT EXISTS attempts_near ON attempts (round, near_rep, presses_n); CREATE INDEX IF NOT EXISTS attempts_by_player ON attempts (player, created_ms);');
  const q = (sql) => db.prepare(sql);
  // THE STORE STATE THE KEPT PUBLIC ANSWERS ARE STAMPED WITH (kanban #3737, audit opr a8-1-2): SQLite's total_changes() moved on every valid
  // sign-in (its auth_seen row) and every wallet or X ask (ln_checks, x_checks), none of which is on any board - so a stranger's free signed
  // GET /me before each unsigned GET /board rebuilt the board every time, as before #3354. Those bookkeeping writes go through sideRun and are
  // taken off: storeState() moves only with a write the public answers may read
  // ONLY WRITES THE KEPT ANSWERS SHOW MOVE IT (kanban #3768, follow-up of #3737): every other write a stranger makes for free still moved it - a
  // fresh key's POST /name (its name is on no board), its POST /attempt (a free round's run, a paid round's unpaid one), a refused, late or unpaid
  // submit, an entry that was never paid - so one such write before each unsigned GET /board, /rounds or /replay/<id> still rebuilt the board
  // every time. Those writes run quietly() and are taken off as well. What the kept answers show: the scored runs (rows, ranks, best runs), the
  // names and paid-attempt counts of board rows, the paid entries (the pot) and the rounds themselves - a write of any of these, and any write
  // not named quiet here, still drops them at once. The kept board's flags and review fields are on no public answer
  let sideChanges = 0;
  const totalChanges = () => q('SELECT total_changes() AS n').get().n;
  const quietly = (fn) => { const n0 = totalChanges(); try { return fn(); } finally { sideChanges += totalChanges() - n0; } };
  const sideRun = (sql, ...args) => { const r = q(sql).run(...args); sideChanges += Number(r.changes) || 0; return r; };
  const storeState = () => totalChanges() - sideChanges;
  // a key with a scored run (of round `round`, or of any): its name and its paid attempts are on a board (#3768)
  const hasScored = (player, round = null) => !!(round == null
    ? q("SELECT 1 FROM attempts WHERE player = ? AND state = 'scored' LIMIT 1").get(player)
    : q("SELECT 1 FROM attempts WHERE round = ? AND player = ? AND state = 'scored' LIMIT 1").get(round, player));
  const roundRow = (id) => q('SELECT * FROM rounds WHERE id = ?').get(String(id));
  const levels = new Map();   // round id -> built level
  const levelOf = (r) => { let L = levels.get(r.id); if (!L) { L = sim.buildLevel(J(r.candles), J(r.seed), r.game_version); levels.set(r.id, L); } return L; };

  // ---------- rounds ----------
  const LIVE = "state IN ('waiting', 'posting', 'ready')";
  const liveOther = (t, id = null) => q(`SELECT * FROM rounds WHERE ${LIVE} AND end_ms > ? AND id IS NOT ? ORDER BY start_ms LIMIT 1`).get(t, id);
  const nextNum = () => (q('SELECT COALESCE(MAX(num), 0) + 1 AS n FROM rounds').get().n);
  function insertRound({ id, test, day, chartDay, startMs, endMs, by, maxAttempts = cfg.maxAttempts }) {
    q(`INSERT INTO rounds (id, num, test, day, chart_day, start_ms, end_ms, game_version, entry_sats, max_attempts, state, created_ms, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`).run(id, nextNum(), test ? 1 : 0, day, chartDay, startMs, endMs, String(sim.GAME_VERSION),
      cfg.entrySats, maxAttempts, now(), by || null);
    return roundRow(id);
  }
  /** Only one round open at a time (kanban #3256): a test round may not overlap any round, nor a daily round's day. */
  // a test round may allow more attempts (kanban #3256, maxAttempts 1..99, default 5; owner 2026-11-22: up to 99); the daily rounds keep cfg.maxAttempts (the owner's rule: 5)
  function testRound(body = {}) {
    const { startMs: start0, minutes: minutes0, chartDay, by = 'admin', maxAttempts = null } = body;
    let startMs = start0, minutes = minutes0;
    if (namesFee(body)) return { ok: false, code: 400, why: `a test round names no entry fee - ${FREE_ONLY}` };
    const t = now();
    const most = maxAttempts == null ? cfg.maxAttempts : Number(maxAttempts);
    if (!Number.isInteger(most) || most < 1 || most > TEST_ATTEMPTS_MOST) return { ok: false, why: `maxAttempts is a whole number from 1 to ${TEST_ATTEMPTS_MOST}` };
    startMs = startMs == null ? t : Number(startMs);
    minutes = Number(minutes);
    if (!Number.isSafeInteger(startMs) || startMs < t - MIN_MS) return { ok: false, why: 'the start is a time from now on (ms)' };
    if (!Number.isInteger(minutes) || minutes < 10 || minutes > cfg.testMinutesMost) return { ok: false, why: `a test round runs 10 to ${cfg.testMinutesMost} minutes` };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(chartDay)) || !Number.isFinite(dayStart(chartDay)) || dayStart(chartDay) + DAY_MS > t) return { ok: false, why: 'the chart day is a past, complete UTC day (YYYY-MM-DD)' };
    const endMs = startMs + minutes * MIN_MS;
    const live = liveOther(t);
    if (live) return { ok: false, why: `round ${live.id} is open or about to open until ${new Date(live.end_ms).toISOString()}: one round at a time` };
    const hit = q("SELECT id FROM rounds WHERE state NOT IN ('void') AND start_ms < ? AND end_ms > ? LIMIT 1").get(endMs, startMs);
    if (hit) return { ok: false, why: `that time overlaps round ${hit.id}: one round at a time` };
    if (cfg.daily && endMs > dayStart(cfg.firstDay) && (promoEndMs === null || startMs < promoEndMs)) {
      const d = dayOf(Math.max(startMs, dayStart(cfg.firstDay)));
      return { ok: false, why: `the daily round of ${d} runs then: one round at a time` };
    }
    const id = `test-${nextNum()}`;
    const r = insertRound({ id, test: true, day: null, chartDay, startMs, endMs, by, maxAttempts: most });
    log(`round ${id} (test) made by ${by}: ${new Date(startMs).toISOString()} for ${minutes} min, chart ${chartDay}, ${most} attempts`);
    return { ok: true, round: publicRound(r) };
  }
  /** The daily round of the day `t` falls in, made once; a live test round holds it back until it ends (one round at a time). */
  let blockedNote = null;
  function ensureDaily(t) {
    if (!cfg.daily) return null;
    const day = dayOf(t);
    if (!dailyDay(day) || roundRow(day)) return null;
    const live = liveOther(t);
    if (live) { if (blockedNote !== `${day}/${live.id}`) { blockedNote = `${day}/${live.id}`; log(`the daily round ${day} waits: round ${live.id} is open until ${new Date(live.end_ms).toISOString()}`); } return null; }
    const s = dayStart(day);
    log(`round ${day} made (chart ${dayOf(s - DAY_MS)})`);
    return insertRound({ id: day, test: false, day, chartDay: dayOf(s - DAY_MS), startMs: s, endMs: s + DAY_MS, by: 'daily' });
  }
  async function prepare(r) {
    if (r.state !== 'waiting' || now() >= r.end_ms) return;
    try {
      let candles = J(r.candles);
      if (!candles) {   // fetched once, stored, never fetched again (kanban #3245)
        candles = await fetchCandles(r.chart_day);
        if (!Array.isArray(candles) || candles.length !== 48) throw new Error(`the chart of ${r.chart_day} is not 48 candles`);
        q('UPDATE rounds SET candles = ? WHERE id = ? AND candles IS NULL').run(JSON.stringify(candles), r.id);
        candles = J(roundRow(r.id).candles);
      }
      const c = await checkLevel(candles, r.id, { version: r.game_version });
      if (!c || !c.ok) { q('UPDATE rounds SET post_why = ? WHERE id = ?').run('the level check found no playable level', r.id); log(`round ${r.id}: the level check failed`); return; }
      const hash = levelHashOf({ gameVersion: r.game_version, seed: c.seed, candles });
      q("UPDATE rounds SET seed = ?, level_hash = ?, check_hash = ?, state = 'posting', post_why = NULL WHERE id = ? AND state = 'waiting'")
        .run(JSON.stringify(c.seed), hash, c.hash == null ? null : String(c.hash), r.id);
      log(`round ${r.id}: level ok after ${c.tries} tries, hash ${hash.slice(0, 16)}`);
    } catch (e) { q('UPDATE rounds SET post_why = ? WHERE id = ?').run(String(e.message).slice(0, 200), r.id); log(`round ${r.id}: no level yet (${e.message})`); }
  }
  const postFields = (r) => ({ test: !!r.test, number: r.num, startMs: r.start_ms, endMs: r.end_ms, entrySats: r.entry_sats, attempts: r.max_attempts,
    split: [...SPLIT], chartDay: r.chart_day, gameVersion: r.game_version, levelHash: r.level_hash });
  let posting = false;
  async function post(r) {
    if (r.state !== 'posting' || now() >= r.end_ms) return;
    if (!chain) { q("UPDATE rounds SET state = 'ready', ready_ms = ? WHERE id = ? AND state = 'posting'").run(now(), r.id); return; }
    try {
      if (!r.post_txid) {
        if (posting) return;
        posting = true;
        try {
          const txid = await chain.post(encodeRoundPost(postFields(r)).toString('hex'));
          q('UPDATE rounds SET post_txid = ?, post_ms = ?, post_why = NULL WHERE id = ? AND post_txid IS NULL').run(txid, now(), r.id);
          log(`round ${r.id}: posted on chain ${txid}`);
        } finally { posting = false; }
        return;
      }
      const s = await chain.status(r.post_txid);
      if (s && s.confirmations >= cfg.confirmations) {
        q("UPDATE rounds SET state = 'ready', ready_ms = ?, post_height = ? WHERE id = ? AND state = 'posting'").run(now(), s.height, r.id);
        log(`round ${r.id}: post confirmed at ${s.height}, open`);
      }
    } catch (e) { q('UPDATE rounds SET post_why = ? WHERE id = ?').run(String(e.message).slice(0, 200), r.id); log(`round ${r.id}: post not done (${e.message})`); }
  }
  function close(r, t) {
    q("UPDATE attempts SET state = 'timeout', why = 'not submitted in time' WHERE round = ? AND state = 'started'").run(r.id);
    q("UPDATE attempts SET state = 'expired' WHERE round = ? AND state = 'invoiced'").run(r.id);
    q("UPDATE rounds SET state = 'closed', closed_ms = ? WHERE id = ? AND state IN ('waiting', 'posting', 'ready')").run(t, r.id);
    log(`round ${r.id} closed`);
  }

  // ---------- attempts ----------
  // THE 5 (kanban #3248, #3265): every run that opened counts for the whole round, paid or not - an unpaid run is a seen level, so runs left
  // unpaid never buy free practice before paying (the coordinator's ruling 2026-11-21). Only an invoice of the earlier flow that expired
  // before any run opened ('expired': no level was shown) does not count
  const usedBy = (round, player) => q(`SELECT COUNT(*) AS n FROM attempts WHERE round = ? AND player = ? AND state != 'expired'`).get(round, player).n;
  // PER ADDRESS (kanban #3283): keys are free, so the per-key 5 alone let one address open attempts (and store refused runs) without end. One
  // address opens at most ipAttemptsShare x the round's attempts (2 players' worth: 10 in a daily round); a caller with no address is not counted
  // A KEY'S FIRST ATTEMPT IS NOT TAKEN BY ATTEMPTS NOBODY PLAYED (kanban #3374, audit opr a6-3-1): every attempt of the address counted, so a stranger
  // behind a shared public IPv4 (CGNAT, cafe Wi-Fi) opened 10 attempts from two free keys, played none, and every other player there was refused
  // for the whole daily round. A key's first attempt of the round now counts only the address's PLAYED attempts (scored or refused at submit -
  // what #3283 bounds: the stored runs); its further attempts count every attempt of the address, as before
  // PLAYED MEANS A RUN THAT IS KEPT (kanban #3590, audit opr a7-2-1): a refusal costs nothing - a junk log sent right after the start is
  // refused at once ('malformed', nothing stored) - so 10 throw-away refusals from two free keys locked the address again. A key's first attempt
  // counts only the address's runs that are kept: scored ones ('awaiting': one waiting for its entry) and refusals that stored their log (what #3283
  // bounds) - a refusal that kept nothing does not take another key's first attempt
  // THE OTHER ATTEMPTS ARE BOUNDED TOO (kanban #3598, audit opr a7-3-1): counting only kept runs, one address opened one never-played attempt per
  // fresh key without end (20,000 rows in 42 s, each read again by ipFull, ipCrowd and the board). A first attempt is also refused once the
  // address has ipUnplayedShare x its kept-run share of attempts that keep nothing (never sent, timed out, refused with no log): 100 in a daily
  // round - ten times the kept runs, so a few throw-away attempts never lock a shared address, and the rows of one address stay bounded
  // ONLY A RUN THAT TOOK ITS GAME TIME (kanban #3748, audit opr a8-2-3): a refusal that stored its log counted as kept, and the wrong-version and
  // no-replay refusals store one and are answered at once - ten instant 20-byte submits from two free keys locked a shared address for the round
  // again. Every refusal that keeps a log is answered before the run's game time is known to be waited (wrong version, no replay, too fast), so
  // only scored runs ('awaiting': one waiting for its entry) count as kept; a refused run with its log counts with the attempts that keep nothing
  // (still bounded by ipUnplayedShare, and its log by the #3355 network budget)
  const KEPT = "(state IN ('scored', 'awaiting'))";
  const ipFull = (r, key, { first = false } = {}) => {
    if (!key) return false;
    const share = cfg.ipAttemptsShare * r.max_attempts;
    if (!first) return q("SELECT COUNT(*) AS n FROM attempts WHERE round = ? AND ip_key = ? AND state != 'expired'").get(r.id, key).n >= share;
    // A BURST OF THROW-AWAY ATTEMPTS LOCKS NOTHING FOR THE ROUND (kanban #3755, audit opr a8-3-1, #3374 again): the #3598 bound counted the
    // round's never-played attempts, so 100 POST /attempt from fresh keys on a shared IPv4 (22 ms) refused every other player there for the whole
    // daily round. They are now counted over the attempts the address opened in the last ipUnplayedWindowMs only: still at most 100 at once
    // (#3598), and at most that many a minute after; a minute later the address's honest players get their first attempt again
    // NO ADDRESS LOCKS A KEY'S FIRST ATTEMPT (kanban #4368, #4378, #4379, ruling #4438 (a)): every per-address count that refused a first
    // attempt was the lock - a stranger's ten bot runs (#4368) or a stream of throw-away starts (#4379) refused everyone on a shared address.
    // In a free game an address is no identity: what is bounded now is one open attempt per key and the never-played rows per network
    // (startAttempt), never another key's first attempt
    return false;
  };
  const IP_FULL = 'this address opened all the attempts it may in this round';
  // ruling #4438 (2): a started run before its deadline, or a run waiting for its entry while its invoice lives
  const OPEN_ATTEMPT = 'finish your open attempt, or let it time out, first';
  const openAttemptOf = (round, player, t) => q(`SELECT COUNT(*) AS n FROM attempts WHERE round = ? AND player = ? AND submitted_ms IS NULL
    AND ((state = 'started' AND deadline_ms > ?) OR (state = 'pending' AND invoice_expires_ms > ?))`).get(round, player, t, t).n >= cfg.openAttemptsPerKey;
  // ruling #4438 (3): at most cfg.unplayedNetRows never-played (never submitted) rows per round of one network. Past it, that network's oldest
  // timed-out ones are dropped (their data is worth nothing once timed out; a paid round's paid row is never dropped - it is in the pot); none
  // timed out yet, the network's new attempts wait (429) - never a lock for the day
  const UNPLAYED = "submitted_ms IS NULL AND state NOT IN ('scored', 'awaiting', 'rejected')";
  // ONE ADDRESS NEVER FILLS ITS NETWORK (kanban #4841, audit wf20 e0-pat-opr 1): a stranger sending a fresh key's POST /attempt every 200 ms
  // (3,000 open rows per 10 minutes) kept its /24 at the bound and took every slot that timed out, so every honest first attempt on the /24 got
  // 429 for the whole round. One caller address now holds at most cfg.unplayedAddrRows never-played rows of a round (its own oldest timed-out
  // ones are dropped first, as below); past it only that address waits (429) - the network's other addresses keep their share of the bound
  const addrRoom = (r, net, ik, t) => {
    if (!ik) return null;
    let n = q(`SELECT COUNT(*) AS n FROM attempts WHERE round = ? AND ip_key = ? AND net = ? AND ${UNPLAYED}`).get(r.id, ik, net).n;
    if (n < cfg.unplayedAddrRows) return null;
    const gone = q(`SELECT id FROM attempts WHERE round = ? AND ip_key = ? AND net = ? AND ${UNPLAYED} AND (paid_ms IS NULL OR ? = 1)
      AND (state IN ('expired', 'timeout', 'unpaid') OR (state = 'started' AND deadline_ms <= ?) OR (state = 'pending' AND invoice_expires_ms <= ?))
      ORDER BY created_ms, rowid LIMIT ?`).all(r.id, ik, net, isFree(r) ? 1 : 0, t, t, n - cfg.unplayedAddrRows + 1);
    for (const x of gone) q('DELETE FROM attempts WHERE id = ?').run(x.id);
    n -= gone.length;
    if (n < cfg.unplayedAddrRows) return null;
    const next = q(`SELECT MIN(deadline_ms) AS m FROM attempts WHERE round = ? AND ip_key = ? AND net = ? AND state = 'started' AND ${UNPLAYED}`).get(r.id, ik, net).m;
    return { ok: false, code: 429, retryAfterS: Math.max(1, Math.ceil(((Number(next) || t + MIN_MS) - t) / 1000)),
      why: 'too many attempts from your address are open right now - try again in a few minutes' };
  };
  const netRoom = (r, net, t, ik = null) => {
    const own = addrRoom(r, net, ik, t);   // kanban #4841
    if (own) return own;
    const held = () => q(`SELECT COUNT(*) AS n FROM attempts WHERE round = ? AND net = ? AND ${UNPLAYED}`).get(r.id, net).n;
    let n = held();
    if (n < cfg.unplayedNetRows) return null;
    const gone = q(`SELECT id FROM attempts WHERE round = ? AND net = ? AND ${UNPLAYED} AND (paid_ms IS NULL OR ? = 1)
      AND (state IN ('expired', 'timeout', 'unpaid') OR (state = 'started' AND deadline_ms <= ?) OR (state = 'pending' AND invoice_expires_ms <= ?))
      ORDER BY created_ms, rowid LIMIT ?`).all(r.id, net, isFree(r) ? 1 : 0, t, t, n - cfg.unplayedNetRows + 1);
    for (const x of gone) q('DELETE FROM attempts WHERE id = ?').run(x.id);
    n -= gone.length;
    if (n < cfg.unplayedNetRows) return null;
    const next = q(`SELECT MIN(deadline_ms) AS m FROM attempts WHERE round = ? AND net = ? AND state = 'started' AND ${UNPLAYED}`).get(r.id, net).m;
    return { ok: false, code: 429, retryAfterS: Math.max(1, Math.ceil(((Number(next) || t + MIN_MS) - t) / 1000)),
      why: 'too many attempts from your network are open right now - try again in a few minutes' };
  };
  // ONE NETWORK'S KEPT LOGS, SCORED RUNS COUNTED (kanban #3582, audit opr a7-1-4): the #3355 budget counted refused logs only. Every log a round
  // keeps is now counted against its network's refusedLogNetBytes, but a scored run is never refused for it and always keeps its log (ruling
  // 2026-11-24: an IPv4 /24 is shared by honest players, so a full budget must not lock the network out of the round). A scored run that does
  // not fit takes the room from that network's oldest kept logs of refused runs, which are dropped first; a refused run past the budget keeps
  // no log (#3355). Scored runs - the round's best runs among them - are never dropped
  const netOf = (ik, player) => (ik && ipNetsOf(ik)[0]) || ik || `key:${player}`;
  const netLogBytes = (round, net) => q('SELECT COALESCE(SUM(log_bytes), 0) AS n FROM attempts WHERE round = ? AND log_net = ?').get(round, net).n;
  const dropRefusedLogs = (round, net, need) => {
    let held = netLogBytes(round, net);
    if (held + need <= cfg.refusedLogNetBytes) return 0;
    let dropped = 0;
    for (const x of q("SELECT id, log_bytes, flags FROM attempts WHERE round = ? AND log_net = ? AND state = 'rejected' AND log IS NOT NULL ORDER BY submitted_ms, rowid").all(round, net)) {
      if (held + need <= cfg.refusedLogNetBytes) break;
      const f = J(x.flags, {}) || {}; f.logDropped = true;
      q('UPDATE attempts SET log = NULL, log_net = NULL, log_bytes = NULL, flags = ? WHERE id = ?').run(JSON.stringify(f), x.id);
      held -= Number(x.log_bytes) || 0; dropped++;
    }
    return dropped;
  };
  const startedCount = (round) => q('SELECT COUNT(*) AS n FROM attempts WHERE round = ? AND paid_ms IS NOT NULL').get(round).n;   // the pot: paid entries only
  const phaseOf = (r, t = now()) => (t >= r.end_ms || ['closed', 'listed'].includes(r.state) ? 'ended' : r.state !== 'ready' ? (r.state === 'posting' ? 'posting' : 'preparing')
    : t < r.start_ms ? 'soon' : t >= r.end_ms - cfg.lastCallMs ? 'last-call' : 'open');
  // CARRY (kanban #3266): a round takes a carry only from an APPROVED pot list - a waiting list can still be rebuilt to pay it, so its carry
  // is not decided yet. An approved carry goes to the first later daily round whose pot list is not final (none yet, or waiting)
  function carryTarget(fromId) {
    const f = roundRow(fromId);
    const x = f && q(`SELECT r.id FROM rounds r LEFT JOIN payout_lists l ON l.round = r.id AND l.kind = 'pot'
      WHERE r.test = 0 AND r.entry_sats > 0 AND r.state != 'void' AND r.start_ms > ? AND (l.state IS NULL OR l.state = 'waiting') ORDER BY r.start_ms LIMIT 1`).get(f.start_ms);
    return x ? x.id : null;
  }
  const freeCarries = () => q("SELECT round, carry_sats FROM payout_lists WHERE kind = 'pot' AND state = 'approved' AND carry_sats > 0 AND carry_to IS NULL").all();
  function carryIn(r) {
    if (r.test) return 0;
    const pinned = q("SELECT COALESCE(SUM(carry_sats), 0) AS s FROM payout_lists WHERE kind = 'pot' AND state = 'approved' AND carry_to = ?").get(r.id).s;
    return pinned + freeCarries().filter((l) => carryTarget(l.round) === r.id).reduce((a, l) => a + l.carry_sats, 0);
  }
  /** Pin the approved carries that flow into r (before r's list is written, so the carry is in exactly one list). */
  function claimCarries(r) {
    if (r.test) return;
    for (const l of freeCarries()) if (carryTarget(l.round) === r.id) q("UPDATE payout_lists SET carry_to = ? WHERE round = ? AND kind = 'pot' AND carry_to IS NULL").run(r.id, l.round);
  }
  const isFree = (r) => !(r.entry_sats > 0);
  const served = (r) => !!r && isFree(r);   // #4061: a round stored with a fee is not served
  const potOf = (r) => (isFree(r) ? 0 : r.entry_sats * startedCount(r.id) + carryIn(r));   // a free round has no pot and takes no carry (#3273)

  async function startAttempt(player, { round, ip = null } = {}) {
    const t = now();
    const r = round ? roundRow(round) : currentRound(t);
    if (!r) return { ok: false, why: 'no round is open' };
    if (r.test && !cfg.showTest) return { ok: false, why: 'no round is open' };
    if (!served(r)) return { ok: false, why: `that round names an entry fee and is not served - ${FREE_ONLY}` };   // no invoice, lnd never asked
    const ph = phaseOf(r, t);
    if (ph === 'last-call') return { ok: false, why: 'no new attempts in the last 5 minutes of a round' };
    if (ph !== 'open') return { ok: false, why: `the round is not open (${ph})` };
    if (usedBy(r.id, player, t) >= r.max_attempts) return { ok: false, why: `all ${r.max_attempts} attempts of this round are used` };
    const ik = ipKey(ip);
    const first = !q("SELECT 1 FROM attempts WHERE round = ? AND player = ? LIMIT 1").get(r.id, player);   // kanban #3374
    if (ipFull(r, ik, { first })) return { ok: false, why: IP_FULL };
    // ONE OPEN ATTEMPT PER KEY (ruling #4438 (2)): a key holding a started, unsubmitted attempt that has not timed out gets no second one
    if (openAttemptOf(r.id, player, t)) return { ok: false, why: OPEN_ATTEMPT };
    const net = netOf(ik, player);
    const room = netRoom(r, net, t, ik);   // kanban #4841: the caller address's share first
    if (room) return room;
    // THE RUN OPENS AT ONCE (kanban #3265, the owner 2026-11-21: play at once with an empty new wallet): the level, a token and the entry invoice
    // together; the invoice lives exactly as long as the run's 10 minutes, so an entry paid after the deadline is impossible
    const deadline = Math.min(t + cfg.submitMs, r.end_ms);
    const expirySeconds = Math.floor((deadline - t) / 1000);
    if (expirySeconds < 60 || t >= r.end_ms - cfg.lastCallMs) return { ok: false, why: 'no new attempts in the last 5 minutes of a round' };
    if (isFree(r)) {   // FREE (kanban #3273): started and paid at once - no invoice, lnd is never asked
      const id = randomBytes(16).toString('hex');
      const token = randomBytes(32).toString('hex');
      // kanban #3768: a free round has no pot, so the new paid attempt shows only as the attempt count of the key's board row - none without a scored run
      const write = () => {
        q(`INSERT INTO attempts (id, round, player, ip, ip_key, net, created_ms, started_ms, paid_ms, token, deadline_ms, state)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'started')`).run(id, r.id, player, ip, ik, net, t, t, t, token, deadline);
        q('INSERT INTO players (pubkey, seen_ms) VALUES (?, ?) ON CONFLICT (pubkey) DO UPDATE SET seen_ms = excluded.seen_ms').run(player, t);
      };
      if (hasScored(player, r.id)) write(); else quietly(write);
      return { ok: true, attempt: id, state: 'started', paid: true, free: true, sats: 0, token, startedMs: t, deadlineMs: deadline, level: levelFor(r) };
    }
    return { ok: false, why: FREE_ONLY };   // #4061: not reached (refused above); the paid path below is kept as the reference only
    // eslint-disable-next-line no-unreachable
    if (!invoices) return { ok: false, why: 'the entry invoice could not be made - try again in a minute' };
    // PAID FIRST (kanban #3603, feedback #437): the entry invoice lives entryPayMs (30 s), not the run's 10 minutes - a run paid after its score
    // was known (the submit's answer, or the deterministic sim run locally) let a player pay only for the runs that beat the board
    const invoiceSeconds = Math.max(1, Math.min(expirySeconds, Math.ceil(cfg.entryPayMs / 1000)));
    let inv;
    try { inv = await invoices.create({ sats: r.entry_sats, memo: `Orange Pill Run ${r.id} entry`, expirySeconds: invoiceSeconds }); }
    catch (e) { log(`entry invoice not made: ${e.message}`); return { ok: false, why: 'the entry invoice could not be made - try again in a minute' }; }
    // the count again after the wait: two starts at once never make a sixth
    if (usedBy(r.id, player, now()) >= r.max_attempts) return { ok: false, why: `all ${r.max_attempts} attempts of this round are used` };
    if (ipFull(r, ik, { first })) return { ok: false, why: IP_FULL };
    if (openAttemptOf(r.id, player, now())) return { ok: false, why: OPEN_ATTEMPT };
    const id = randomBytes(16).toString('hex');
    const token = randomBytes(32).toString('hex');
    quietly(() => {   // kanban #3768: an unpaid entry is in no pot and on no row; its payment (settle) is the write that shows
      q(`INSERT INTO attempts (id, round, player, ip, ip_key, net, invoice, paid_hash, invoice_expires_ms, created_ms, started_ms, token, deadline_ms, state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`).run(id, r.id, player, ip, ik, net, inv.invoice, inv.hash, t + invoiceSeconds * 1000, t, t, token, deadline);
      q('INSERT INTO players (pubkey, seen_ms) VALUES (?, ?) ON CONFLICT (pubkey) DO UPDATE SET seen_ms = excluded.seen_ms').run(player, t);
    });
    return { ok: true, attempt: id, state: 'pending-entry', invoice: inv.invoice, sats: r.entry_sats, expiresMs: t + invoiceSeconds * 1000,
      token, startedMs: t, deadlineMs: deadline, level: levelFor(r) };
  }
  const levelFor = (r) => ({ round: r.id, chartDay: r.chart_day, candles: J(r.candles), seed: J(r.seed), gameVersion: r.game_version, levelHash: r.level_hash });
  /**
   * THE ENTRY, READ FROM LND (kanban #3248, #3265, #3603). A run's invoice settled for the whole entry within entryPayMs of its start (its
   * expiry): the run is paid (paid_ms) - a pending run is started, a submitted one waiting for its entry is scored only if the entry settled before
   * its submit (else refused, not ranked; the entry in the pot). Not settled by then (the
   * invoice has expired with it): "entry not paid" - not ranked, not in the pot. A row of the earlier flow ('invoiced': paid first, then the
   * token) is still settled as it was.
   */
  async function settle(a) {
    const open = ['pending', 'awaiting'].includes(a.state) || (a.state === 'rejected' && a.paid_ms == null && a.paid_hash);
    if (a.state !== 'invoiced' && !open) return a;
    let l;
    try { l = await invoices.lookup(a.paid_hash); } catch (e) { log(`invoice ${String(a.paid_hash).slice(0, 12)} not read: ${e.message}`); return a; }
    const t = now(), r = roundRow(a.round);
    if (open) {
      // PAID FIRST (kanban #3603, feedback #437): the entry counts only if it settled by payBy - entryPayMs after the run's start (the invoice's own
      // expiry), never past the deadline. A run sent while its entry was unpaid ('awaiting') is never scored by a later payment: the score was
      // known then. Such a payment is still the pot's (the sats came in), as a refused run's is; the run is refused, not ranked
      const payBy = Math.min(a.deadline_ms, (a.started_ms ?? a.created_ms) + cfg.entryPayMs, a.invoice_expires_ms || Infinity);
      const paidAt = Number.isFinite(l.settleMs) && l.settleMs > 0 ? l.settleMs : Math.min(t, payBy);   // no settle time read: lnd's expiry (= payBy) vouches
      if (l.state === 'SETTLED' && l.paidMsat >= r.entry_sats * 1000 && paidAt <= payBy + 5000) {
        if (a.state === 'awaiting' && !(a.submitted_ms != null && paidAt <= a.submitted_ms)) {
          if (q("UPDATE attempts SET paid_ms = ?, state = 'rejected', why = 'entry paid after the run was sent - this run is not ranked' WHERE id = ? AND state = 'awaiting' AND paid_ms IS NULL")
            .run(Math.min(paidAt, t), a.id).changes) log(`attempt ${a.id.slice(0, 8)} of ${a.round}: entry paid after the run was sent - refused, not ranked`);
          return q('SELECT * FROM attempts WHERE id = ?').get(a.id);
        }
        const next = a.state === 'pending' ? 'started' : a.state === 'awaiting' ? 'scored' : a.state;
        if (q('UPDATE attempts SET paid_ms = ?, state = ? WHERE id = ? AND state = ? AND paid_ms IS NULL').run(Math.min(paidAt, t), next, a.id, a.state).changes) {
          log(`attempt ${a.id.slice(0, 8)} of ${a.round}: entry paid${next === 'scored' ? ', run scored' : ''}`);
          if (next === 'scored' && r.state === 'listed') refreshLists(r.id);
        }
      } else if (t > payBy + 5000 && a.state !== 'rejected') {   // the invoice expired at payBy: not paid (or not in full, or too late) for good
        const marked = sideRun("UPDATE attempts SET state = 'unpaid', why = 'entry not paid - this run does not count' WHERE id = ? AND state = ? AND paid_ms IS NULL", a.id, a.state).changes;   // #3768: on no answer
        // kanban #4060: lnd's invoice should have expired with payBy; one still open (made late, or an lnd clock behind ours) is cancelled, so a
        // payment the run no longer counts is never taken
        if (marked && l.state === 'OPEN' && invoices.cancel) {
          try { await invoices.cancel(a.paid_hash); log(`attempt ${a.id.slice(0, 8)} of ${a.round}: entry invoice still open after its time - cancelled`); }
          catch (e) { log(`invoice ${String(a.paid_hash).slice(0, 12)} not cancelled: ${e.message}`); }
        }
      }
      return q('SELECT * FROM attempts WHERE id = ?').get(a.id);
    }
    if (l.state === 'SETTLED' && l.paidMsat >= r.entry_sats * 1000) {
      const deadline = Math.min(t + cfg.submitMs, r.end_ms);
      q("UPDATE attempts SET state = 'started', started_ms = ?, paid_ms = ?, token = ?, deadline_ms = ? WHERE id = ? AND state = 'invoiced'").run(t, t, randomBytes(32).toString('hex'), deadline, a.id);
    } else if (l.state === 'CANCELED' || (l.state !== 'SETTLED' && t > a.invoice_expires_ms + 60000)) {
      sideRun("UPDATE attempts SET state = 'expired' WHERE id = ? AND state = 'invoiced'", a.id);   // #3768: on no answer
    }
    return q('SELECT * FROM attempts WHERE id = ?').get(a.id);
  }
  async function checkAttempt(player, id) {
    let a = q('SELECT * FROM attempts WHERE id = ?').get(String(id || ''));
    if (!a || a.player !== player) return { ok: false, why: 'no such attempt of yours' };
    a = await settle(a);
    const r = roundRow(a.round);
    if (a.state === 'invoiced') return { ok: true, state: 'invoiced', invoice: a.invoice, expiresMs: a.invoice_expires_ms };
    if (a.state === 'pending' && now() <= a.deadline_ms) return { ok: true, state: 'pending-entry', paid: false, invoice: a.invoice, expiresMs: a.invoice_expires_ms, token: a.token, startedMs: a.started_ms, deadlineMs: a.deadline_ms, level: levelFor(r) };
    if (a.state === 'awaiting') return { ok: true, state: 'pending-entry', paid: false, submitted: true, invoice: a.invoice, deadlineMs: a.deadline_ms, score: J(a.score) };
    if (a.state === 'unpaid') return { ok: true, state: 'entry-not-paid', paid: false, why: a.why, score: J(a.score) };
    if (a.state === 'started' && now() < a.deadline_ms) return { ok: true, state: 'started', paid: true, token: a.token, startedMs: a.started_ms, deadlineMs: a.deadline_ms, level: levelFor(r) };
    return { ok: true, state: a.state, paid: a.paid_ms != null, why: a.why || null, score: J(a.score) };
  }

  // the page's run telemetry (kanban #3274): kept as sent, cut to 2,000 chars - the t object is shortened first so the rest stays readable JSON
  /**
   * PLACE ONE RUN AMONG THE ROUND'S NEAR GROUPS (kanban #3282): its log against the groups' first runs with about as many presses (nearLogs' own
   * length window), the newest NEAR_CANDIDATES_MOST of them - bounded work per submit, never a pass over every pair of the round's runs.
   */
  const NEAR_CANDIDATES_MOST = 200;
  // presses the replay actually used (kanban #3613, #3955): drop presses after score.steps so post-end padding cannot leave the leader's length window
  const playedOf = (lg, score) => {
    if (!lg || !Array.isArray(lg.presses)) return [];
    const steps = score && Number.isSafeInteger(score.steps) ? score.steps : null;
    return steps == null ? lg.presses : lg.presses.filter(([d]) => d < steps).map(([d, u]) => [d, Math.min(u, steps)]);
  };
  function placeNear(id) {
    const a = q('SELECT id, round, log, score, near_rep FROM attempts WHERE id = ?').get(id);
    if (!a || a.near_rep || a.log == null) return;
    const lg0 = J(a.log), ps = playedOf(lg0, J(a.score, null)), lg = lg0 ? { ...lg0, presses: ps } : null, n = ps.length;
    let rep = a.id;
    if (n >= 10) {
      const slack = Math.max(1, Math.floor(n * 0.05));
      const cands = q('SELECT id, log, score FROM attempts WHERE round = ? AND near_rep = id AND id != ? AND presses_n BETWEEN ? AND ? ORDER BY created_ms DESC LIMIT ?')
        .all(a.round, a.id, n - slack, n + slack, NEAR_CANDIDATES_MOST);
      for (const c of cands) { const cl = J(c.log); if (nearLogs(lg, cl ? { ...cl, presses: playedOf(cl, J(c.score, null)) } : null)) { rep = c.id; break; } }
    }
    q('UPDATE attempts SET near_rep = ?, presses_n = ? WHERE id = ?').run(rep, n, a.id);
  }
  // one page telemetry value as stored (kanban #3736): a finite number, a boolean, null, or a word of at most 40 chars - nothing else is kept
  const telOne = (v) => (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) ? v : typeof v === 'string' ? v.slice(0, 40) : undefined);
  const clientText = (c0) => { const c = JC(JSON.stringify(c0 && typeof c0 === 'object' ? c0 : {}), {}); const s = JSON.stringify(c); if (s.length <= 2000) return s;
    // EVERY FIELD OF t IS CUT TOO (kanban #3736, audit opr a8-1-1): the rebuild kept t.src, t.jit, t.dc and t.auto whole, so a free key's junk
    // submit stored up to the 256 KB body limit as page telemetry, counted by no budget. Each t field is now what the page sends - a number, a
    // boolean or a short word (src: its four counts) - and the text is never longer than 2,000 chars
    const { t, ...rest } = c;
    const tt = t && typeof t === 'object' ? { src: t.src && typeof t.src === 'object' && !Array.isArray(t.src) ? { touch: telOne(t.src.touch), mouse: telOne(t.src.mouse), pen: telOne(t.src.pen), key: telOne(t.src.key) } : telOne(t.src),
      jit: telOne(t.jit), taps: telOne(t.taps), blur: telOne(t.blur), hidden: telOne(t.hidden), hiddenMs: telOne(t.hiddenMs), first: telOne(t.first), wd: telOne(t.wd),
      auto: Array.isArray(t.auto) ? t.auto.slice(0, 6).map(telOne) : undefined, dc: telOne(t.dc), dpr: telOne(t.dpr) } : undefined;
    const s2 = JSON.stringify({ ...rest, ua: String(rest.ua || '').slice(0, 160), t: tt }); if (s2.length <= 2000) return s2;
    const s3 = JSON.stringify({ t: tt }); return s3.length <= 2000 ? s3 : '{}'; };
  // A SUBMIT SHOWS ONLY AS A SCORED RUN (kanban #3768): a refused run, one sent after its deadline and one kept waiting for its entry ('awaiting')
  // are on no board; what else such a submit writes (the run's own row, dropped refused logs, the copied / nearCopied counts of other runs' flags)
  // is on no public answer either. So the writes of a submit that did not score are taken off the kept answers' stamp; a scored one drops them
  function submit(player, body = {}, opts = {}) {
    const n0 = totalChanges();
    const out = submitRun(player, body, opts);
    if (!(out && out.ok && out.state === 'scored')) sideChanges += totalChanges() - n0;
    return out;
  }
  function submitRun(player, body = {}, { ip = null } = {}) {
    const t = now();
    const a = q('SELECT * FROM attempts WHERE id = ?').get(String(body.attempt || ''));
    const tok = String(body.token || '');
    if (!a || !a.token || tok.length !== a.token.length || !timingSafeEqual(Buffer.from(tok), Buffer.from(a.token))) return { ok: false, why: 'unknown token' };
    if (a.player !== player) return { ok: false, why: 'that token is not yours' };
    if (body.round != null && String(body.round) !== a.round) return { ok: false, why: 'that token is of another round' };
    // THE SAME RUN SENT AGAIN (kanban #3387): a page whose submit answer was lost on the way (a phone's network) sends it again, also after a
    // reload; the run already taken answers as it did, never "used already" - the same token and the same presses only
    if ((a.state === 'scored' || a.state === 'awaiting') && a.log_hash && body.log && Array.isArray(body.log.presses) && sha(JSON.stringify(body.log.presses)) === a.log_hash)
      return { ok: true, attempt: a.id, score: J(a.score, null), paid: a.state === 'scored', state: a.state === 'scored' ? 'scored' : 'pending-entry', again: true };
    if (a.state !== 'started' && a.state !== 'pending') return { ok: false, why: a.state === 'unpaid' ? 'entry not paid - this run does not count' : 'that token was used already' };
    const r = roundRow(a.round);
    const from = a.state;
    // A REFUSED RUN KEEPS ITS LOG ONLY WHEN IT IS A LOG (kanban #3283): a well-formed one (at most logPressesMost presses) stays for the bot pass and
    // the replay; anything else (up to 256 KB of junk each, from free keys) is not stored - the refusal and its reason are
    // A NETWORK'S REFUSED LOGS ARE BOUNDED (kanban #3355, audit opr a6-1-4): the per-address cap counts one IPv6 /64, and a /48 holds 65,536 of
    // them - each well-formed refused log (~60 KB) was kept, so one host filled the shared disk again. A round keeps at most refusedLogNetBytes
    // of refused logs from one network (its /48, or an IPv4 /24) and refusedLogRoundBytes from all; past that the refusal and its reason only
    const reject = (why, extra = {}) => {
      let text = extra.keepLog ? JSON.stringify(body.log) : null;
      const net = netOf(a.ip_key, a.player);
      if (text != null) {
        const held = (sql, ...args) => q(sql).get(...args).n;
        if (netLogBytes(a.round, net) + text.length > cfg.refusedLogNetBytes
          || held("SELECT COALESCE(SUM(log_bytes), 0) AS n FROM attempts WHERE round = ? AND log_net IS NOT NULL AND state = 'rejected'", a.round) + text.length > cfg.refusedLogRoundBytes) {
          text = null; extra = { ...extra, keepLog: false };
        }
      }
      q("UPDATE attempts SET state = 'rejected', why = ?, submitted_ms = ?, log = ?, client = ?, flags = ?, log_net = ?, log_bytes = ? WHERE id = ? AND state = ?")
        .run(why, t, text, clientText(body.client), JSON.stringify(extra.flags || {}), text != null ? net : null, text != null ? text.length : null, a.id, from);
      // its features and near group now, as a scored run's (kanban #3282: none of it is left for the list time).
      // A REFUSED RUN GETS ITS PRESS FEATURES ONLY (kanban #3954, audit opr a9-2-1): runFeatures with the level replays the whole level with the
      // bot look-ahead on every step (~40 ms), and every refusal paid it - an instant 20-byte wrong-version log too, so one IPv6 /48's fresh keys
      // held the service's one thread. A refused run never counts on the board, so it is scored from its presses alone (no level, no replay);
      // a scored run keeps its full features as before
      if (extra.keepLog) {
        try { q('UPDATE attempts SET bot_feat = ? WHERE id = ? AND bot_feat IS NULL').run(JSON.stringify(runFeatures(null, null, body.log)), a.id); } catch { /* none */ }
        placeNear(a.id);
      }
      log(`attempt ${a.id.slice(0, 8)} of ${a.round} refused: ${why}`);
      return { ok: false, why, closed: true };
    };
    if (t > a.deadline_ms) { if (from === 'started') q("UPDATE attempts SET state = 'timeout', why = 'not submitted in time' WHERE id = ? AND state = 'started'").run(a.id); return { ok: false, why: 'the 10 minutes of this attempt are over', closed: true }; }
    const bad = logRefusal(body.log, { maxSteps: cfg.maxSteps, most: cfg.logPressesMost });
    if (bad) return reject(`malformed log: ${bad}`);
    if (body.log.v !== r.game_version) return reject(`wrong game version: the round plays ${r.game_version}`, { keepLog: true });
    // A TOO-FAST RUN IS NOT REPLAYED TO ITS END (kanban #3954, ruling 2026-11-29): a run is too fast when its game time is longer than the
    // time since its attempt started plus the slack, i.e. when it lasts fastCap steps or more. The replay stops there: a run that reaches
    // fastCap is too fast whatever follows (the full replay's verdict), and a run that ends before it was replayed whole. A submit sent at once
    // after POST /attempt cost a full replay (up to 10,800 steps, ~13 ms for a long log) and now costs about 60 steps; a refused run never
    // costs more than an honest run of the same wall time. The refusal then names a lower bound of the game time, not its exact length
    const fastCap = Math.floor(((t - a.started_ms + cfg.fastSlackMs) * 60) / 1000) + 1;
    let res;
    try { res = sim.runLog(levelOf(r), body.log, { maxSteps: Math.min(cfg.maxSteps, Math.max(1, fastCap)) }); } catch (e) { return reject(`the log does not replay (${String(e.message).slice(0, 80)})`, { keepLog: true }); }
    if (!res || !Number.isSafeInteger(res.steps) || !Number.isFinite(res.total)) return reject('the log does not replay', { keepLog: true });
    const gameMs = (res.steps * 1000) / 60;
    if (t - a.started_ms + cfg.fastSlackMs < gameMs) {
      const length = res.steps >= fastCap ? `more than ${Math.floor((t - a.started_ms + cfg.fastSlackMs) / 1000)} s` : `${Math.round(gameMs / 1000)} s`;
      return reject(`submitted faster than the run's game time (${length})`, { flags: { tooFast: true }, keepLog: true });
    }
    const score = { total: res.total, parts: res.parts, clean: !!res.clean, finished: !!res.finished, steps: res.steps, deaths: res.deaths, timeS: res.timeS };
    // #3613 (feedback #449): the duplicate check and the bot signals read only what the replay used - presses that start before the run's end
    // (res.steps), each released at the end at most. A copied log with presses appended after the end, or its last release moved past it,
    // replayed to the same score under a new hash and was never sameLog
    const played = body.log.presses.filter(([d]) => d < res.steps).map(([d, u]) => [d, Math.min(u, res.steps)]);
    const logHash = sha(JSON.stringify(played));
    const flags = runSignals({ ...body.log, presses: played }, JC(JSON.stringify(body.client ?? null), null));
    const same = q("SELECT id, player FROM attempts WHERE round = ? AND log_hash = ? AND player != ? AND state = 'scored'").all(a.round, logHash, player);
    // THE LATER COPY IS FLAGGED, NEVER THE ORIGINAL (kanban #3580, audit opr a7-1-2): every board row's best run is a public replay during the round
    // (#3336), so a stranger submitted the leader's presses from a fresh key - and the leader's EARLIER run was flagged sameLog and put under review:
    // the waiting bounty row went to the next player. Only the run sent later is flagged and reviewed; the earlier one only counts its copies
    // (copied, shown to the admin) and keeps its review
    if (same.length) {
      flags.sameLog = true;
      for (const s of same) { const f = J(q('SELECT flags FROM attempts WHERE id = ?').get(s.id).flags, {}); f.copied = (Number(f.copied) || 0) + 1; q('UPDATE attempts SET flags = ? WHERE id = ?').run(JSON.stringify(f), s.id); }
    }
    if (ip) {
      const n = q('SELECT COUNT(DISTINCT player) AS n FROM attempts WHERE round = ? AND ip = ?').get(a.round, ip).n;
      if (n >= cfg.ipCrowd) flags.ipCrowd = n;
    }
    let feat = null;
    try { feat = runFeatures(sim, levelOf(r), body.log); } catch (e) { log(`attempt ${a.id.slice(0, 8)}: no bot features (${String(e.message).slice(0, 80)})`); }
    // kanban #3582: a scored run always keeps its log; past its network's budget the room comes from that network's oldest refused logs
    const net = netOf(a.ip_key, a.player);
    const text = JSON.stringify(body.log);
    dropRefusedLogs(a.round, net, text.length);
    const review = Object.keys(flags).length ? 'pending' : 'none';
    // a run whose entry is not paid yet is kept with its score, waiting: it is placed only if the entry settled before this submit, within the
    // entry's 30 s (#3265, #3603) - a payment after it never scores it
    const to = from === 'started' ? 'scored' : 'awaiting';
    const done = q(`UPDATE attempts SET state = ?, submitted_ms = ?, log = ?, log_hash = ?, score = ?, flags = ?, client = ?, review = ?, bot_feat = ?, log_net = ?, log_bytes = ? WHERE id = ? AND state = ?`)
      .run(to, t, text, logHash, JSON.stringify(score), JSON.stringify(flags), clientText(body.client), review, feat ? JSON.stringify(feat) : null,
        text != null ? net : null, text != null ? text.length : null, a.id, from);
    if (!done.changes) return { ok: false, why: 'that token was used already' };
    placeNear(a.id);
    // A NEAR COPY IS HELD AS AN EXACT ONE IS (kanban #3747, audit opr a8-2-1): the leader's public replay (#3336), changed a little to score just
    // above it, had a new log hash - no sameLog, review 'none' - and took the bounty row unheld (the near-copy signal is 40 bot points, below
    // HOLD_ABOVE). A scored run that lands in a near group (nearLogs: within the 5 % length window, 90 % of the presses within 2 steps) whose
    // first run is ANOTHER player's earlier scored run is now flagged nearCopy and put under review like a sameLog copy (#3580): held for the
    // owner, who clears it if it was played - never refused. The earlier run only counts it (nearCopied) and keeps its review
    if (!flags.sameLog) {
      const me = q('SELECT near_rep FROM attempts WHERE id = ?').get(a.id);
      const rep = me && me.near_rep && me.near_rep !== a.id ? q("SELECT id, player, flags FROM attempts WHERE id = ? AND state = 'scored'").get(me.near_rep) : null;
      if (rep && rep.player !== player) {
        flags.nearCopy = rep.id;
        q("UPDATE attempts SET flags = ?, review = CASE WHEN review = 'none' THEN 'pending' ELSE review END WHERE id = ?").run(JSON.stringify(flags), a.id);
        const f = J(rep.flags, {}) || {}; f.nearCopied = (Number(f.nearCopied) || 0) + 1;
        q('UPDATE attempts SET flags = ? WHERE id = ?').run(JSON.stringify(f), rep.id);
        log(`attempt ${a.id.slice(0, 8)} of ${a.round}: nearly the same inputs as ${rep.id.slice(0, 8)} of another player - held for review (#3747)`);
      }
    }
    if (to === 'scored' && r.state === 'listed') refreshLists(r.id);
    return { ok: true, attempt: a.id, score, paid: to === 'scored', state: to === 'scored' ? 'scored' : 'pending-entry' };
  }
  /** Submit over the wire (kanban #3265): the entry is read from lnd before and, for a run still waiting for it, again after. */
  async function submitChecked(player, body = {}, opts = {}) {
    let a = q('SELECT * FROM attempts WHERE id = ?').get(String(body.attempt || ''));
    if (a && a.player === player && a.state === 'pending') await settle(a);
    const out = submit(player, body, opts);
    a = q('SELECT * FROM attempts WHERE id = ?').get(String(body.attempt || ''));
    if (out.ok && a && a.state === 'awaiting') {
      a = await settle(a);
      if (a.state === 'scored') return { ...out, paid: true, state: 'scored' };
    }
    return out;
  }

  // ---------- board, players, placement ----------
  const nameOf = (pk) => { const p = q('SELECT name FROM players WHERE pubkey = ?').get(pk); return (p && p.name) || `player ${pk.slice(0, 16)}`; };
  // ONE NAME, ONE PLAYER (kanban #3277, #3280): a chosen name another key holds (any case) is refused, and the default form 'player <16 hex>' is kept
  // for the players without one (the old 8-hex form too). The default label is 64 bits of the key (#4389): 8 hex (32 bits) could be ground offline,
  // so a fresh key showed under the leader's label with no name ever chosen. A board row names its player by rowKey (a hash of the key; GET /me tells a player its own), never by name
  const nameRefusal = (pk, n) => (/^player [0-9a-f]{8}([0-9a-f]{8})?$/i.test(n) ? "that name is kept for players without one ('player' and 16 hex)"
    : q('SELECT 1 AS x FROM players WHERE lower(name) = lower(?) AND pubkey != ?').get(n, pk) ? 'that name is taken - pick another' : null);
  const rowKeyOf = (pk) => sha(`opr-row|${pk}`).slice(0, 16);
  const dq = (round) => new Set(q('SELECT player FROM disqualified WHERE round = ?').all(round).map((x) => x.player));
  function runsOf(round) {
    const out = dq(round);
    return q("SELECT * FROM attempts WHERE round = ? AND state = 'scored'").all(round).filter((a) => !out.has(a.player)).map((a) => {
      const s = J(a.score, {});
      return { attempt: a.id, player: a.player, total: s.total, timeS: s.timeS, submittedMs: a.submitted_ms, finished: s.finished, clean: s.clean, deaths: s.deaths, flags: J(a.flags, {}), review: a.review };
    });
  }
  /** A player's Lightning address for round r's lists: { address, inTime } - inTime: a valid one saved by the X grace after the round (#3250). */
  const lnOf = (r) => (pk) => { const p = q('SELECT ln_address, ln_since_ms FROM players WHERE pubkey = ?').get(pk);
    return { address: (p && p.ln_address) || null, inTime: !!(p && p.ln_address && p.ln_since_ms != null && p.ln_since_ms <= r.end_ms + cfg.verifyGraceMs) }; };
  const storedLn = (pk) => { const p = q('SELECT ln_address FROM players WHERE pubkey = ?').get(pk); return (p && p.ln_address) || null; };
  /**
   * SAVE A LIGHTNING ADDRESS (kanban #3250, POST /lnaddress): the syntax first (no wallet asked for a typo), then at most LN_CHECKS_PER_HOUR wallet
   * asks per player and hour, then the wallet itself. Kept only when it answered as a Lightning address; the waiting lists are rebuilt with it.
   */
  // ONE CALLER'S FLOOD LOCKS ONLY THAT CALLER (kanban #3353, audit opr a6-1-1): the all-keys minute caps of #3333 were one window for every
  // caller, so a stranger's free fresh keys filled it each minute and no honest player could save an address or link X - the bounty skipped
  // the honest best player. The cap is now counted per caller address (ipKey; a call with none, never from the HTTP door, is its key's own);
  // a much larger whole-service backstop stays for the lookups' cost, and a key with a run in a round still listing (an attempt) passes it
  const checkKeyOf = (player, ip) => { const ik = ipKey(ip); return ik ? `ip:${ik}` : `key:${player}`; };
  const hasStake = (pk, t) => !!q(`SELECT 1 FROM attempts a JOIN rounds r ON r.id = a.round WHERE a.player = ? AND a.state != 'expired' AND r.end_ms + ? > ? LIMIT 1`).get(String(pk), cfg.verifyGraceMs, t);
  const checkCapped = (tb, player, ck, t, perCaller, perNet) => {
    if (q(`SELECT COUNT(*) AS n FROM ${tb} WHERE ip_key = ? AND at_ms > ?`).get(ck, t - MIN_MS).n >= perCaller) return true;
    return q(`SELECT COUNT(*) AS n FROM ${tb} WHERE at_ms > ?`).get(t - MIN_MS).n >= perNet && !hasStake(player, t);
  };
  async function saveLnAddress() { return { ...NO_PRIZE }; }   // kanban #3927
  function boardOf(round) { return bestPerPlayer(runsOf(round)).map((b) => ({ ...b, name: nameOf(b.player) })); }
  // A ROUND'S BEST RUNS, BUILT ONCE PER STORE STATE (kanban #3581, audit opr a7-1-3): the unsigned GET /replay/<id> rebuilt the whole board per
  // request (boardOf: every scored run parsed, a players read per row) only to ask whether the run is a board row's best - ~41 ms at 1,000
  // players on the one thread. The set of each round's best attempt ids is kept while nothing was written to the store (SQLite total_changes)
  // ONE BOARD PER ROUND AND STORE STATE FOR THE PUBLIC READS (kanban #3591): publicRound and publicBoard built it once each per answer; they share
  // this one (read only - never changed by a caller)
  const bestKept = new Map(), BEST_KEPT_MOST = 64;
  function keptBoard(round) {
    const n = storeState(), k = bestKept.get(round);   // kanban #3737: bookkeeping writes left out
    if (k && k.n === n) return k;
    const board = boardOf(round), v = { n, board, ids: new Set(board.map((b) => b.attempt)) };
    if (bestKept.size >= BEST_KEPT_MOST) bestKept.clear();
    bestKept.set(round, v);
    return v;
  }
  const bestRunsOf = (round) => keptBoard(round).ids;
  /**
   * THE BOT LIKELIHOOD OF A ROUND (kanban #3274), admin and lists only: { runs: Map attempt -> { score, reasons, top }, players: Map player ->
   * { score, top, attempt } } - a player's is their most bot-like scored run. Across runs: near-identical inputs of other players and of the
   * player's own runs, players per address and per device, new players arriving together, a known bot X account.
   */
  // LINEAR IN THE ROUND'S RUNS (kanban #3282): the near groups were found at submit (placeNear; a run from before that is placed here once), the
  // first-seen times come from one grouped read, new players together are looked for among the players of the same address only, X read once a player
  function botsOf(round) {
    round = String(round);
    for (const x of q("SELECT id FROM attempts WHERE round = ? AND state IN ('scored', 'rejected') AND log IS NOT NULL AND near_rep IS NULL ORDER BY created_ms").all(round)) placeNear(x.id);
    const rows = q("SELECT id, player, ip, client, flags, bot_feat, state, created_ms, near_rep FROM attempts WHERE round = ? AND state IN ('scored', 'rejected') AND log IS NOT NULL ORDER BY created_ms").all(round);
    const rr = roundRow(round);
    const ipPlayers = new Map(), devPlayers = new Map(), devOf = new Map(), groups = new Map();
    const addTo = (m, k, p) => { if (!k) return; const s = m.get(k) || new Set(); s.add(p); m.set(k, s); };
    for (const a of rows) {
      const d = deviceOf(JC(a.client, {})); devOf.set(a.id, d); addTo(ipPlayers, a.ip, a.player); addTo(devPlayers, d, a.player);
      const g = groups.get(a.near_rep || a.id) || new Map(); g.set(a.player, (g.get(a.player) || 0) + 1); groups.set(a.near_rep || a.id, g);
    }
    const firsts = new Map(q('SELECT player, MIN(created_ms) AS m FROM attempts WHERE player IN (SELECT DISTINCT player FROM attempts WHERE round = ?) GROUP BY player').all(round).map((x) => [x.player, x.m]));
    const xs = new Map(), xFor = (p) => { if (!xs.has(p)) xs.set(p, xOf(p)); return xs.get(p); };
    const runs = new Map(), players = new Map();
    for (const a of rows) {
      let feat = J(a.bot_feat);
      if (feat && feat.gridK === undefined) { const lg = J(q('SELECT log FROM attempts WHERE id = ?').get(a.id).log); Object.assign(feat, gridOf(lg && lg.presses)); }   // stored before #3332
      if (!feat && rr) { try { feat = runFeatures(sim, levelOf(rr), J(q('SELECT log FROM attempts WHERE id = ?').get(a.id).log)); q('UPDATE attempts SET bot_feat = ? WHERE id = ? AND bot_feat IS NULL').run(JSON.stringify(feat), a.id); } catch { feat = {}; } }
      const g = groups.get(a.near_rep || a.id);
      // kanban #3580: a near group's first run (its own rep) is the original - near copies sent after it do not count against it
      const othersN = (a.near_rep || a.id) === a.id ? 0 : g.size - (g.has(a.player) ? 1 : 0), repeatOwn = (g.get(a.player) || 0) >= 2;
      const f0 = firsts.get(a.player);
      let near = 0;   // new players together from one address
      if (a.ip && f0 != null) for (const p of ipPlayers.get(a.ip) || []) { const m = firsts.get(p); if (p !== a.player && m != null && Math.abs(m - f0) <= 10 * MIN_MS) near++; }
      const x = xFor(a.player);
      const s = scoreRun({ feat: feat || {}, flags: J(a.flags, {}), client: JC(a.client, {}), cross: { nearOther: othersN, repeatOwn,
        ipPlayers: a.ip ? (ipPlayers.get(a.ip) || new Set()).size : 0, devicePlayers: devOf.get(a.id) ? devPlayers.get(devOf.get(a.id)).size : 0,
        ageMs: f0 == null ? null : a.created_ms - f0, newNearby: near ? near + 1 : 0, botX: x.why === 'a known bot account' } });
      const v = { score: s.score, top: topReasons(s), reasons: s.reasons };
      runs.set(a.id, v);
      const pl = players.get(a.player);
      if (a.state === 'scored' && (!pl || v.score > pl.score)) players.set(a.player, { score: v.score, top: v.top, attempt: a.id });
    }
    return { runs, players };
  }
  /**
   * PLACED (kanban #3245, #3250, #3331, #3381): an X account this game key linked in the game's own x_links (found on X at save time), not on the
   * bot list. ONLY THE GAME'S OWN LINK (kanban #3381, owner playtest 2026-11-23: the phone's game screen said "✓ X @fexx_off" - a typed link in the
   * bug bounty's Season 2 book on that key - although the owner never linked an X account in the game; owner: "Bounty und Spiel müssen unabhängig
   * sein"): the bounty book is neither shown nor counted; a player who linked X only there links it again in the game.
   * BY THE ROUND'S END (kanban #3720; was the hour after it, #3278, #3286, #3250): with round r given, a link made at or after r.end_ms does not
   * place the player in r - a later list rebuild (any POST /lnaddress) cannot bring a late link in.
   * LINKED BY THE ROUND'S END (kanban #3720, owner 2026-11-25 "Ja": the X box shows only after a run, so a new player links after its first
   * run - it counts in that round). Was (#3281, #3288): placed only with a link made before the key's first attempt of r - the 5 attempts are
   * counted per key, the bounty is paid per X account, keys are free, so one person could play 5 runs on each of N fresh keys and link the one
   * X account to the best of them. That attack is now HELD, not refused: xOf answers late: true for a link newer than the key's first run of r,
   * flagsOf flags such a key ('late-x') and the lists hold its row - and stop below it - until the owner clears its run (POST /admin/review)
   * or disqualifies it. One X account is still on one key at a time, and a move away from a key with an attempt in a running round stays
   * refused (#3382), so the account still stands behind one key's attempts per round.
   */
  const firstRunOf = (round, pk) => q("SELECT MIN(created_ms) AS m FROM attempts WHERE round = ? AND player = ? AND state != 'expired'").get(round, pk).m;
  const isBotX = (name) => { const b = botXHandles(); return !!name && b.has(String(name).replace(/^@/, '').toLowerCase()); };
  const lastRunOf = (round, pk) => q("SELECT MAX(created_ms) AS m FROM attempts WHERE round = ? AND player = ? AND state != 'expired'").get(round, pk).m;
  // a released row (a move, #3382, or by hand: user_id 'released-...') is no link
  const xLinkOf = (pk) => q("SELECT * FROM x_links WHERE pubkey = ? AND user_id NOT LIKE 'released-%'").get(String(pk)) || null;
  /**
   * WHAT A KEY HELD FOR A FINISHED ROUND (kanban #3382): a key that gave its X account away by a move stays placed in a round all of whose runs it
   * made while holding it - a move never changes a finished round's list. A move is refused while the holder has an attempt in a running round,
   * so a key's runs of the round a move happens in are all after it (not covered), and one account stands behind one key's runs per round.
   */
  const heldFor = (pk, r) => {
    const first = firstRunOf(r.id, pk);
    if (first == null) return null;
    const last = lastRunOf(r.id, pk);
    // kanban #3720: a link the key made after its first run (before the end) is kept too - xOf marks it late; while the key had an attempt in a
    // running round the account could not move away (#3382), so the move came after its last run
    const m = q('SELECT * FROM x_link_moves WHERE from_pubkey = ? AND from_linked_ms < ? AND at_ms > ? ORDER BY at_ms DESC LIMIT 1').get(String(pk), r.end_ms, last);
    if (!m) return null;
    // kanban #3579 (audit opr a7-1-1): the held link's follows answer is the one it had when it moved - read from the account's current row, a
    // stranger who moved the winner's account to a throwaway key and linked that key to another account emptied it, and the winner fell off the
    // waiting bounty list ('not checked yet'). A move from before this column keeps the old read
    return { user_id: m.user_id, username: m.username, linked_ms: m.from_linked_ms, ...(m.follows == null ? {} : { follows: m.follows, follows_ms: m.follows_ms }) };
  };
  // kanban #3534: what X last said about the account behind a link (a moved account's: as it moved, #3579; a move from before: its current row's)
  const followSinceMs = cfg.followSince == null || cfg.followSince === '' ? null : Date.parse(String(cfg.followSince));
  const followRuleOn = (r) => followSinceMs !== null && Number(r.end_ms) > followSinceMs;
  function followsOf(g) {
    const row = g.follows !== undefined ? g : q('SELECT follows, follows_ms FROM x_links WHERE user_id = ?').get(String(g.user_id)) || {};
    return { follows: row.follows == null ? null : row.follows === 1, ms: row.follows_ms == null ? null : Number(row.follows_ms) };
  }
  function xOf(pk, r = null) {
    let g = xLinkOf(pk);
    if (r && !(g && Number(g.linked_ms) <= (firstRunOf(r.id, pk) ?? Infinity))) g = heldFor(pk, r) || g;
    if (!g) return { placed: false, x: null, why: 'no X account linked' };
    const l = { userId: g.user_id, username: g.username, linkedMs: g.linked_ms };
    const f = followsOf(g);
    const x = { userId: String(l.userId), username: l.username || null, proof: 'game', follows: f.follows, followsMs: f.ms };   // shown at sign-off (#3279)
    if (isBotX(l.username)) return { placed: false, x, why: 'a known bot account' };
    if (houseX().has(String(l.username || '').toLowerCase())) return { placed: false, x, why: 'the Bitcoin Arena account is not a player account' };   // kanban #3392
    // kanban #3534: a round ending after followSince (and /me with no round) places only an X account that follows @bitcoinarena_io
    if ((!r || followRuleOn(r)) && f.follows !== true) return { placed: false, x, why: f.follows === false ? `@${l.username} does not follow @${X_HOUSE} yet - follow, then press Check again` : `not checked yet whether @${l.username} follows @${X_HOUSE} - press Check` };
    // kanban #3720 (owner 2026-11-25: saved by the END of the round; was end + verifyGraceMs, #3278): after the end an account may move off a key
    // with runs (#3382), so a link made then would put a second key behind it in r
    if (r && !(Number(l.linkedMs) < r.end_ms)) return { placed: false, x, why: 'the X account was saved after the round ended - it counts from the next round' };
    if (r) {   // kanban #3720: a link made after the key's first run of r places it - held for the owner's decision (flagsOf 'late-x')
      const first = firstRunOf(r.id, pk);
      if (first != null && !(Number(l.linkedMs) <= first)) return { placed: true, x, why: null, late: { linkedMs: Number(l.linkedMs), firstRunMs: Number(first) } };
    }
    return { placed: true, x, why: null };
  }
  /**
   * SAVE AN X HANDLE (kanban #3331, POST /x { x }): the name looked up on X (it must exist; following is not asked), then kept for this game key.
   * Another game key holding that X account (kanban #3382, owner 2026-11-23: his own second device was refused): the account moves here when that
   * key has no attempt (any state but expired) in a running round - it keeps no link from then on, this key's link counts from now; refused
   * while it has one. The same account again: saved, linked_ms unchanged. Another account: replaces this key's link with a new linked_ms (the old
   * one is free again; the new one counts from the key's next round it has not played yet).
   */
  // an attempt (any state but expired, as firstRunOf counts) in a round still running (#3382)
  const playingNow = (pk, t) => !!q(`SELECT 1 FROM attempts a JOIN rounds r ON r.id = a.round WHERE a.player = ? AND a.state != 'expired'
    AND r.end_ms > ? AND r.state NOT IN ('closed', 'listed') LIMIT 1`).get(String(pk), t);
  async function saveX() { return { ...NO_PRIZE }; }   // kanban #3927
  /**
   * ASK X AGAIN WHETHER THESE LINKS FOLLOW (kanban #3534): each key's link looked up by its name; the answer counts only for the same account id
   * (a name given away and taken by someone else: does not follow). No answer from X keeps what was there. -> { asked, follows, not, unread, changed }
   */
  async function recheckFollows(pubkeys) {
    const out = { asked: 0, follows: 0, not: 0, unread: 0, changed: [] };
    if (!xLookup) return out;
    for (const pk of [...new Set(pubkeys.map(String))]) {
      const g = xLinkOf(pk); if (!g) continue;
      out.asked++;
      let a; try { a = await xLookup(g.username); } catch (e) { a = { userId: null, member: null, why: String(e && e.message || e) }; }
      let f = null, why = a && a.why;
      if (a && a.userId && String(a.userId) !== String(g.user_id)) { f = 0; why = 'that X name belongs to another account now'; }
      else if (a && !a.userId && /no such X account/i.test(String(a.why || ''))) { f = 0; why = 'no X account of that name now'; }
      else if (a && a.userId && (a.member === true || a.member === false)) f = a.member ? 1 : 0;
      if (f === null) { out.unread++; continue; }
      if (f) out.follows++; else out.not++;
      const t = now(), cur = xLinkOf(pk);
      if (!cur || cur.user_id !== g.user_id) continue;   // changed while X was asked
      q('UPDATE x_links SET follows = ?, follows_ms = ?, follows_why = ? WHERE pubkey = ? AND user_id = ?').run(f, t, String(why || ''), pk, g.user_id);
      if (cur.follows !== f) { out.changed.push(pk); log(`x @${g.username} of ${pk.slice(0, 8)}: ${f ? 'follows' : 'does not follow'} now (#3534 re-check)`); }
    }
    return out;
  }
  /** EVERY LINK X WAS NEVER ASKED ABOUT (kanban #3534: the links saved before the rule), asked once - the service does it at its start. */
  const recheckUnchecked = () => recheckFollows(q("SELECT pubkey FROM x_links WHERE follows IS NULL AND user_id NOT LIKE 'released-%' ORDER BY linked_ms").all().map((x) => x.pubkey));
  /** THE ROUND'S BEST LINKED KEYS, asked again (kanban #3534): the board in order, the first cfg.followTop keys with an X link. */
  async function recheckRound(r) {
    const pks = [];
    for (const b of boardOf(r.id)) { if (pks.length >= cfg.followTop) break; if (xLinkOf(b.player)) pks.push(b.player); }
    const res = await recheckFollows(pks);
    if (res.asked) log(`round ${r.id}: X follows re-checked for ${res.asked} (${res.follows} follow, ${res.not} do not, ${res.unread} not read) (#3534)`);
    return res;
  }
  function publicBoard(round, viewer = null) {
    const r = roundRow(round);
    const used = new Map(q('SELECT player, COUNT(*) AS n FROM attempts WHERE round = ? AND paid_ms IS NOT NULL GROUP BY player').all(round).map((x) => [x.player, x.n]));
    return keptBoard(round).board.map((b) => ({ rank: b.rank, name: b.name, key: rowKeyOf(b.player), player: b.player, score: b.total, timeS: b.timeS, attempts: used.get(b.player) || 0,
      replay: `/replay/${b.attempt}` }));   // #3336: every row's best run is public, during the round too (owner 2026-11-22)
  }

  /**
   * THE FLAGGED RUNS OF A ROUND (kanban #3332), admin and lists only: each player whose best run is SUSPICIOUSLY STRONG (opr-botscore strongRuns:
   * far above the best unflagged run below it) or INHUMANLY PRECISE (its bot likelihood above HOLD_ABOVE, #3274). decision: 'pending' until the
   * owner approves the run (POST /admin/review clear - its review 'cleared') or disqualifies the player (who then leaves the board).
   */
  function flagsOf(round, board = boardOf(round), bots = botsOf(round)) {
    const best = new Map(board.map((b) => [b.player, b]));
    const isCleared = (p) => { const b = best.get(p); return !!(b && b.review === 'cleared'); };
    const precise = (p) => { const bt = bots.players.get(p); return !!(bt && bt.score > HOLD_ABOVE); };
    const rr = roundRow(round);
    const strong = strongRuns(board, { flagged: (p) => precise(p) && !isCleared(p), cleared: isCleared, ceiling: rr ? rr.ceiling : null });
    const out = new Map();
    for (const b of board) {
      const s = strong.get(b.player), bt = bots.players.get(b.player);
      // X SAVED AFTER THE FIRST RUN (kanban #3720, keeps #3281 covered): placed, but its row waits for the owner - one person may have played
      // several fresh keys and saved the one X account on the best
      const lx = !s && !precise(b.player) && rr ? xOf(b.player, rr) : null, late = lx && lx.placed && lx.late;
      if (!s && !precise(b.player) && !late) continue;
      out.set(b.player, { player: b.player, name: b.name || nameOf(b.player), attempt: b.attempt, score: b.total, timeS: b.timeS, rank: b.rank,
        kind: s ? 'strong' : late ? 'late-x' : 'precise',
        why: s ? s.why : late ? `X @${lx.x.username} saved ${Math.max(1, Math.round((late.linkedMs - late.firstRunMs) / MIN_MS))} min after this key's first run of the round - several keys may stand behind one X account; held for the owner's decision` : `bot likelihood ${bt.score} - held for review`,
        ref: s ? s.ref : null, bot: bt ? { score: bt.score, reasons: bt.top } : null, decision: isCleared(b.player) ? 'approved' : 'pending' });
    }
    return out;
  }

  // ---------- payout lists ----------
  /**
   * ONLY THE ROUNDS THIS KEY CAN CHANGE (kanban #3333, audit 2 #3330): an address or X save changes a waiting list only where the key has a scored run
   * (it is on that round's board). Every waiting list was rebuilt on every save before - ~0.5 s of blocked service per fresh key's request.
   */
  function refreshListsOf() { /* kanban #3927: no list is written any more */ }
  function refreshLists() { /* kanban #3927: no list is written any more - a stored one stays as it is */ }
  // kanban #3927: a closed round is listed (its board final) without a payout list
  function makeLists(r, t) {
    q("UPDATE rounds SET state = 'listed', listed_ms = ? WHERE id = ? AND state = 'closed'").run(t, r.id);
    log(`round ${r.id}: closed, board final (no prize, kanban #3927)`);
  }
  // THE VERSION A SIGN-OFF NAMES (kanban #3287): a hash of what the owner reviews - rows, held rows, sats, carry. A waiting list is rebuilt by
  // any player's POST /lnaddress, a review, a row reject, a late entry; an approve names the version it was shown and is refused for another
  const listVersion = (x) => sha(JSON.stringify([J(x.rows, []), J(x.held, []), x.sats, x.carry_sats])).slice(0, 16);
  const listRow = (x) => (x ? { round: x.round, kind: x.kind, rows: J(x.rows, []), sats: x.sats, carrySats: x.carry_sats, state: x.state, by: x.by, atMs: x.at_ms, why: x.why, madeMs: x.made_ms, held: J(x.held, []), waiting: x.waiting || null, version: listVersion(x) } : null);
  const listsOf = (round) => q('SELECT * FROM payout_lists WHERE round = ? ORDER BY kind DESC').all(round).map(listRow);
  /** THE POT NEVER PAYS MORE THAN WAS PAID IN (kanban #3266): over the approved pot lists (plus `also`, a list about to be approved), what they
   *  commit - rows paid plus carries not taken into another approved list - against the paid entries of their rounds. */
  function potLedger(also = null) {
    const lists = q("SELECT * FROM payout_lists WHERE kind = 'pot'").all().filter((l) => l.state === 'approved' || l.round === also);
    const ids = new Set(lists.map((l) => l.round));
    let committed = 0, entries = 0;
    for (const l of lists) {
      committed += l.sats + (l.carry_to && ids.has(l.carry_to) ? 0 : l.carry_sats);
      const r = roundRow(l.round); entries += r ? r.entry_sats * startedCount(r.id) : 0;
    }
    return { committed, entries, why: committed > entries ? `the approved pot lists would commit ${committed} pot sats (paid or carried), more than the ${entries} sat of paid entries of their rounds` : null };
  }
  function decideList() { return { ...NO_PRIZE }; }   // kanban #3927: a stored list is neither approved nor rejected any more
  function rejectRow() { return { ...NO_PRIZE }; }
  function disqualify({ round, player, why, by = 'admin' } = {}) {
    if (!roundRow(round)) return { ok: false, why: 'no such round' };
    if (!why || !String(why).trim()) return { ok: false, why: 'a disqualification needs a reason' };
    q('INSERT OR REPLACE INTO disqualified (round, player, why, by, at_ms) VALUES (?, ?, ?, ?, ?)').run(String(round), String(player), String(why).slice(0, 300), String(by).slice(0, 80), now());
    log(`player ${String(player).slice(0, 8)} disqualified in ${round} by ${by}: ${why}`);
    refreshLists(String(round));
    return { ok: true, lists: listsOf(String(round)) };
  }
  function review({ attempt, action, by = 'admin' } = {}) {
    const a = q('SELECT * FROM attempts WHERE id = ?').get(String(attempt || ''));
    if (!a) return { ok: false, why: 'no such attempt' };
    if (!['clear', 'hold'].includes(action)) return { ok: false, why: 'clear or hold' };
    q('UPDATE attempts SET review = ? WHERE id = ?').run(action === 'clear' ? 'cleared' : 'pending', a.id);
    log(`attempt ${a.id.slice(0, 8)} review ${action} by ${by}`);
    refreshLists(a.round);
    return { ok: true };
  }
  /** What may be paid: approved lists only, each with its approval record (who, when). */
  function payable() { return []; }   // kanban #3927: nothing is paid - no list, an approved one of before included
  function claimBounty() { return { ...NO_PRIZE }; }

  // ---------- the level's ceiling (kanban #3332) ----------
  const ceilingJobs = new Map(), ceilingFailed = new Map();
  /** The round's ceiling, once (a worker thread): stored with the round; a waiting list is rebuilt with it. A failure is tried again after 10 min. */
  function ensureCeiling(r) {
    if (!ceilingOf || !r || r.ceiling != null || r.seed == null || r.candles == null) return Promise.resolve();
    if (ceilingJobs.has(r.id)) return ceilingJobs.get(r.id);
    if (now() - (ceilingFailed.get(r.id) || -Infinity) < 10 * MIN_MS) return Promise.resolve();
    const job = (async () => {
      try {
        const c = await ceilingOf(J(r.candles), J(r.seed), r.game_version);
        if (!c || !Number.isFinite(c.total) || c.total <= 0) throw new Error('no finished run found');
        q('UPDATE rounds SET ceiling = ?, ceiling_s = ? WHERE id = ? AND ceiling IS NULL').run(Math.round(c.total), Number.isFinite(c.timeS) ? c.timeS : null, r.id);
        log(`round ${r.id}: level ceiling ${Math.round(c.total)} points in ${c.timeS} s`);
        refreshLists(r.id);
      } catch (e) { ceilingFailed.set(r.id, now()); log(`round ${r.id}: no level ceiling (${String(e.message).slice(0, 120)})`); }
      finally { ceilingJobs.delete(r.id); }
    })();
    ceilingJobs.set(r.id, job);
    return job;
  }

  // ---------- the clock ----------
  function currentRound(t = now()) {
    const vis = (cfg.showTest ? '' : 'AND test = 0') + ' AND NOT entry_sats > 0';   // #4061
    return q(`SELECT * FROM rounds WHERE start_ms <= ? AND end_ms > ? ${vis} ORDER BY start_ms DESC LIMIT 1`).get(t, t)
      || q(`SELECT * FROM rounds WHERE start_ms > ? ${vis} ORDER BY start_ms LIMIT 1`).get(t)
      || q(`SELECT * FROM rounds WHERE 1 ${vis} ORDER BY end_ms DESC LIMIT 1`).get() || null;
  }
  let ticking = false, followJob = null;
  const alertedDays = new Set(), followAsked = new Map();
  async function tick() {
    if (ticking) return; ticking = true;
    try {
      const t = now();
      ensureDaily(t);
      for (const r of q("SELECT * FROM rounds WHERE state = 'waiting' AND end_ms > ?").all(t)) await prepare(r);
      for (const r of q("SELECT * FROM rounds WHERE state = 'posting' AND end_ms > ?").all(now())) await post(roundRow(r.id));
      for (const r of q(`SELECT * FROM rounds WHERE ${LIVE} AND test = 0 AND alerted = 0 AND state != 'ready' AND start_ms + ? <= ?`).all(cfg.alertAfterMs, now())) {
        q('UPDATE rounds SET alerted = 1 WHERE id = ?').run(r.id);
        alert(`Orange Pill Run ${r.id}: no round open ${Math.round(cfg.alertAfterMs / MIN_MS)} min after the start (${r.state}${r.post_why ? `: ${r.post_why}` : ''})`);
      }
      if (cfg.daily) {   // no round at all by the alert time (the daily one held back or never made)
        const d = dayOf(now()), s = dayStart(d);
        if (dailyDay(d) && now() >= s + cfg.alertAfterMs && !roundRow(d) && !alertedDays.has(d)) { alertedDays.add(d); alert(`Orange Pill Run ${d}: no daily round by ${new Date(s + cfg.alertAfterMs).toISOString().slice(11, 16)}Z`); }
      }
      for (const a of q(`SELECT * FROM attempts WHERE state IN ('invoiced', 'pending', 'awaiting') OR (state = 'rejected' AND paid_ms IS NULL AND paid_hash IS NOT NULL AND deadline_ms > ?)
          ORDER BY created_ms LIMIT 100`).all(now() - 60000)) await settle(a);
      sideRun("UPDATE attempts SET state = 'timeout', why = 'not submitted in time' WHERE state = 'started' AND deadline_ms < ?", now());   // #3768: on no answer (paid_ms stays)
      for (const r of q(`SELECT * FROM rounds WHERE ${LIVE} AND end_ms <= ?`).all(now())) close(r, now());
      // the ceiling of every round that has a level and may still be listed or rebuilt (in the background); a round's lists wait for its own
      for (const r of q("SELECT * FROM rounds WHERE ceiling IS NULL AND seed IS NOT NULL AND state IN ('posting', 'ready', 'closed', 'listed') AND end_ms > ? ORDER BY start_ms DESC LIMIT 3").all(now() - 8 * DAY_MS)) ensureCeiling(r);
      for (const r of q("SELECT * FROM rounds WHERE state = 'closed' AND end_ms + ? <= ?").all(cfg.verifyGraceMs, now())) {
        await ensureCeiling(r);
        makeLists(roundRow(r.id), now());   // kanban #3927: no X re-check and no list - the round's board is final
      }
      sideRun('DELETE FROM auth_seen WHERE at_ms < ?', now() - 5 * MIN_MS);
      sideRun('DELETE FROM ln_checks WHERE at_ms < ?', now() - 60 * MIN_MS);
    } finally { ticking = false; }
  }

  // the bodies of GET /round, /rounds and /board (kanban #3354: served through the kept answers)
  function publicRead(path, url, sendKept) {
    if (path === '/round') {
      const r = url.searchParams.get('id') ? roundRow(url.searchParams.get('id')) : currentRound();
      return visible(r) ? sendKept(200, { ok: true, round: publicRound(r) }) : sendKept(404, { ok: false, why: 'no round' });
    }
    if (path === '/rounds') return sendKept(200, { ok: true, rounds: q(`SELECT * FROM rounds ${cfg.showTest ? '' : 'WHERE test = 0'} ORDER BY start_ms DESC LIMIT 30`).all().filter(served).map((r) => publicRound(r)) });
    if (path === '/board') {
      const r = url.searchParams.get('round') ? roundRow(url.searchParams.get('round')) : currentRound();
      if (!visible(r)) return sendKept(404, { ok: false, why: 'no round' });
      return sendKept(200, { ok: true, round: publicRound(r), board: publicBoard(r.id).map(({ player, ...x }) => x) });
    }
    return sendKept(404, { ok: false, why: 'no such route' });
  }
  const publicKept = new Map(), PUBLIC_KEPT_MOST = 256;
  function publicRound(r, t = now()) {
    if (!r) return null;
    const board = keptBoard(r.id).board, best = board[0];
    return { id: r.id, number: r.num, test: !!r.test, chartDay: r.chart_day, startMs: r.start_ms, endMs: r.end_ms, phase: phaseOf(r, t), lastCallMs: r.end_ms - cfg.lastCallMs,
      free: isFree(r), maxAttempts: r.max_attempts,   // #4061: no pot, split or fee
      gameVersion: r.game_version, levelHash: r.level_hash, players: board.length,
      post: { txid: r.post_txid, height: r.post_height, confirmed: r.state !== 'waiting' && r.state !== 'posting' && (!!r.post_height || !chain) },
      best: best ? { score: best.total, timeS: best.timeS, name: best.name } : null };
  }

  // ---------- HTTP ----------
  const seenAuth = (id) => { try { sideRun('INSERT INTO auth_seen (id, at_ms) VALUES (?, ?)', id, now()); return false; } catch { return true; } };
  /** WHO ASKS (NIP-98, the feedback sign-in's kind 27235): signed within a minute, naming this URL and method, the body's hash on a POST, used once. */
  function authOf(req, path, body) {
    let e = null;
    try { const h = String(req.headers.authorization || ''); if (h.startsWith('Nostr ')) e = JSON.parse(Buffer.from(h.slice(6), 'base64').toString('utf8')); } catch { e = null; }
    if (!e) return { ok: false, why: 'sign in first (NIP-98)' };
    const nowS = Math.floor(now() / 1000);
    const refused = eventRefusal(e, { kinds: [HTTP_AUTH_KIND], nowS });
    if (refused) return { ok: false, why: refused.startsWith('blocked:') ? 'that is not a sign-in (NIP-98)' : refused };
    if (Math.abs(nowS - e.created_at) > AUTH_AGE_MOST_S) return { ok: false, why: 'that sign-in is older than a minute' };
    const tag = (n) => { const x = e.tags.find((t) => t[0] === n); return x ? x[1] : null; };
    if (!cfg.publicBases.some((b) => tag('u') === b + path) || String(tag('method') || '').toUpperCase() !== req.method) return { ok: false, why: 'that sign-in names another address or method' };
    if (req.method === 'POST' && tag('payload') !== sha(body)) return { ok: false, why: 'that sign-in is for another body' };
    if (seenAuth(e.id)) return { ok: false, why: 'that sign-in was used already' };
    return { ok: true, pubkey: e.pubkey };
  }
  const adminSha = String(cfg.adminSha || '').trim().toLowerCase();
  const fails = new Map(), good = new Set(), ADMIN_FAILS_MOST = 5000;   // kanban #4380: the counts' bound; the /64s that showed the right code
  const isAdminCode = (code) => /^[0-9a-f]{64}$/.test(adminSha) && !!code && timingSafeEqual(Buffer.from(sha(code)), Buffer.from(adminSha));
  // THE ADMIN DOOR (kanban #3284, the faucet's #3263 ported): a caller is the Worker-named address (x-arena-ip under the Worker's key) or, on this
  // host, the socket's - each by ipKey (an IPv6 /64 is one caller); the all-callers count locks only callers that sent a wrong code themselves, so
  // strangers never lock out the owner. A request that came in through a proxy without the Worker's key (the public funnel path /opr reaches
  // 127.0.0.1:18877 with X-Forwarded-For) is no admin caller at all: refused before any count, so it cannot lock the local 127.0.0.1 caller
  const proxied = (req) => !fromWorker(req) && ['x-forwarded-for', 'forwarded', 'x-forwarded-host', 'tailscale-funnel-request'].some((h) => req.headers[h] != null);
  function adminGate(req, ip) {
    if (proxied(req)) return [403, 'the admin door is open through the site or on this host only'];
    const who = `admin:${ipKey(ip) || 'unnamed'}`, t = now();
    for (const [k, v] of fails) if (t - v.since > ADMIN_TRY_WINDOW_MS) fails.delete(k);
    const mine = fails.get(who), all = fails.get('admin:*');
    // THE NETWORK COUNTS TOO (kanban #4380, the faucet's #3823 ported; audit opr-a10-2-1): every fresh /64 of one /48 was a caller with no
    // wrong code, so past the all-callers limit a stranger kept one checked guess per /64 without end. The caller's networks (IPv6 /48 and /32,
    // IPv4 /24, ipNetsOf) count wrong codes; a caller whose network guessed wrong is locked too unless that /64 showed the right code before
    // (good); the counts are bounded (ADMIN_FAILS_MOST, oldest first, never the all-callers count)
    const nets = ipNetsOf(who.slice(6)).map((n) => `admin:net:${n}`);
    const netGuessed = nets.some((k) => (fails.get(k) || { n: 0 }).n > 0) && !good.has(who);
    if ((mine && mine.n >= ADMIN_TRIES_PER_CALLER) || (all && all.n >= ADMIN_TRIES_ALL && ((mine && mine.n > 0) || netGuessed))) return [429, 'too many wrong admin codes - try again later'];
    if (!isAdminCode(String(req.headers['x-arena-admin'] || '').trim())) {
      for (const k of [who, 'admin:*', ...nets]) { const v = fails.get(k) || { n: 0, since: t }; v.n++; fails.set(k, v); }
      for (const k of fails.keys()) { if (fails.size <= ADMIN_FAILS_MOST) break; if (k !== 'admin:*') fails.delete(k); }
      return [403, 'not the admin code'];
    }
    good.delete(who); good.add(who); if (good.size > 1000) good.delete(good.values().next().value);
    return null;
  }
  const fromWorker = (req) => { const k = String(req.headers['x-arena-worker'] || ''); return !!cfg.workerKey && k.length === cfg.workerKey.length && timingSafeEqual(Buffer.from(k), Buffer.from(cfg.workerKey)); };
  const ipOf = (req) => (fromWorker(req) ? String(req.headers['x-arena-ip'] || '').trim() || null : (req.socket && req.socket.remoteAddress) || null);
  const visible = (r) => served(r) && (cfg.showTest || !r.test);

  async function handle(req, res) {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    try {
      const url = new URL(req.url, 'http://opr');
      const path = url.pathname.replace(/^\/api\/opr/, '') || '/';
      let raw = '';
      if (req.method === 'POST') {
        for await (const c of req) { raw += c; if (raw.length > cfg.bodyMost) return send(413, { ok: false, why: 'too big' }); }
      }
      // THE WORKER'S DOOR ONLY (kanban #3334, audit 2 #3330): the Tailscale funnel path /opr and tn4.bitcoin-arena.io/opr reach this port too; a request
      // that came through a proxy without the Worker's key is refused on every route. Direct calls on this host (127.0.0.1, no proxy header) stay
      // open for the e2e helper and the owner's tools
      if (proxied(req)) return send(403, { ok: false, why: 'the round service answers through the site only' });
      const body = J(raw, {}) || {};
      const ip = ipOf(req);
      if (path.startsWith('/admin/')) {
        const g = adminGate(req, ip);
        if (g) return send(g[0], { ok: false, why: g[1] });
        const by = String(body.by || 'admin').slice(0, 80);
        if (req.method === 'GET' && path === '/admin/rounds') return send(200, { ok: true, rounds: q('SELECT * FROM rounds ORDER BY start_ms DESC LIMIT 60').all().map((r) => ({ ...publicRound(r), state: r.state, postWhy: r.post_why, ceiling: r.ceiling, ceilingS: r.ceiling_s })) });
        if (req.method === 'GET' && path === '/admin/runs') {
          const round = url.searchParams.get('round'), player = url.searchParams.get('player');
          const rows = q('SELECT * FROM attempts WHERE round = ? ORDER BY created_ms').all(String(round)).filter((a) => !player || a.player === player);
          const out = dq(String(round));
          const bots = botsOf(String(round));   // kanban #3274: each run's bot likelihood and the player's, with the top 3 reasons
          return send(200, { ok: true, runs: rows.map((a) => ({ attempt: a.id, player: a.player, name: nameOf(a.player), state: a.state, why: a.why, score: J(a.score), flags: J(a.flags, {}),
            bot: bots.runs.has(a.id) ? { score: bots.runs.get(a.id).score, reasons: bots.runs.get(a.id).top } : null,
            playerBot: bots.players.has(a.player) ? { score: bots.players.get(a.player).score, reasons: bots.players.get(a.player).top } : null,
            review: a.review, ip: a.ip, startedMs: a.started_ms, submittedMs: a.submitted_ms, client: JC(a.client), x: xOf(a.player), disqualified: out.has(a.player), replay: `/replay/${a.id}` })),
            players: [...bots.players].filter(([p]) => !player || p === player).map(([p, b]) => ({ player: p, name: nameOf(p), bot: { score: b.score, reasons: b.top }, attempt: b.attempt })).sort((x, y) => y.bot.score - x.bot.score),
            holdAbove: HOLD_ABOVE, disqualified: q('SELECT * FROM disqualified WHERE round = ?').all(String(round)),
            ceiling: (roundRow(String(round)) || {}).ceiling ?? null, flagged: [...flagsOf(String(round), undefined, bots).values()].filter((f) => !player || f.player === player) });   // kanban #3332
        }
        if (req.method === 'GET' && path === '/admin/lists') return send(200, { ok: true, lists: listsOf(String(url.searchParams.get('round'))), approvals: q('SELECT * FROM approvals WHERE round = ? ORDER BY n').all(String(url.searchParams.get('round'))), claim: q('SELECT * FROM bounty_claims WHERE round = ?').get(String(url.searchParams.get('round'))) || null });
        if (req.method === 'GET' && path === '/admin/payable') { try { return send(200, { ok: true, lists: payable() }); } catch (e) { alert(`Orange Pill Run: payable refused - ${e.message}`); return send(409, { ok: false, why: e.message }); } }
        if (req.method === 'POST' && (path === '/admin/list' || path === '/admin/row')) { const { code, ...r } = NO_PRIZE; return send(code, r); }   // kanban #3927
        if (req.method === 'POST' && path === '/admin/disqualify') { const r = disqualify({ ...body, by }); return send(r.ok ? 200 : 400, r); }
        if (req.method === 'POST' && path === '/admin/review') { const r = review({ ...body, by }); return send(r.ok ? 200 : 400, r); }
        if (req.method === 'POST' && path === '/admin/test-round') { const r = testRound({ ...body, by }); if (r.ok) tick().catch(() => {}); return send(r.ok ? 200 : 400, r); }
        // ANY RUN'S REPLAY FOR REVIEW (kanban #3533, owner 2026-11-23): GET /replay/<id> is public only for each board row's best run (#3336);
        // the admin watches every run whose log is stored - a weaker one, a refused one kept with its log, a disqualified player's, a test round's
        const am = /^\/admin\/replay\/([0-9a-f]{32})$/.exec(path);
        if (req.method === 'GET' && am) {
          const a = q('SELECT * FROM attempts WHERE id = ?').get(am[1]);
          const r = a && roundRow(a.round);
          if (!a || !r) return send(404, { ok: false, why: 'no such run' });
          if (a.log == null) return send(404, { ok: false, why: `that run has no stored log (${a.state}${a.why ? ': ' + a.why : ''})` });
          return send(200, { ok: true, attempt: a.id, player: a.player, name: nameOf(a.player), state: a.state, why: a.why, review: a.review, log: J(a.log), score: J(a.score), level: levelFor(r) });
        }
        return send(404, { ok: false, why: 'no such admin route' });
      }
      // THE PUBLIC READS ARE BUILT ONCE PER STATE AND SECOND (kanban #3354, audit opr a6-1-3): GET /board, /round and /rounds need no sign-in and
      // rebuilt the whole board per request (every scored run parsed, an X, first-run and bot-list read per player) on the one thread - a few
      // requests a second from a stranger stalled every start and submit. The answer is kept and served again while nothing was written to the
      // store (SQLite total_changes) and the service's clock is in the same second; at most PUBLIC_KEPT_MOST answers are held
      if (req.method === 'GET' && (path === '/board' || path === '/round' || path === '/rounds')) {
        // kanban #3591 (audit opr a7-2-2): keyed by the route and the round it answers (the one it names, else the current one; '-' for none) - the
        // whole query text let a junk parameter that changes per request (/board?z=1, ?z=2, ... or ?round=<junk>) miss the kept answer every time,
        // rebuild the board as before #3354 and push the honest answers out of the kept map
        const arg = path === '/board' ? url.searchParams.get('round') : path === '/round' ? url.searchParams.get('id') : null;
        const rr = path === '/rounds' ? null : arg ? roundRow(arg) : currentRound();
        const stamp = `${storeState()}|${Math.floor(now() / 1000)}`, k = `${path}|${rr ? rr.id : '-'}`;
        const kept = publicKept.get(k);
        if (kept && kept.stamp === stamp) { res.writeHead(kept.code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(kept.body); return; }
        const sendKept = (code, body) => { const b = JSON.stringify(body); if (publicKept.size >= PUBLIC_KEPT_MOST) publicKept.clear(); publicKept.set(k, { stamp, code, body: b }); res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(b); };
        return publicRead(path, url, sendKept);
      }
      const rm = /^\/replay\/([0-9a-f]{32})$/.exec(path);
      if (req.method === 'GET' && rm) {
        const a = q("SELECT * FROM attempts WHERE id = ? AND state IN ('scored', 'rejected')").get(rm[1]);
        const r = a && roundRow(a.round);
        if (!a || !visible(r)) return send(404, { ok: false, why: 'no such run' });
        let viewer = null;
        if (req.headers.authorization) { const w = authOf(req, path, raw); if (w.ok) viewer = w.pubkey; }
        // #3336 (owner 2026-11-22: "Und wir wollen alle Replays sehen"): the best run of every board row is public at any time, also while the
        // round runs; any other run (an older, weaker one; a disqualified player's) only to its own player
        const onBoard = bestRunsOf(r.id).has(a.id);   // #3581: kept per store state
        if (!onBoard && viewer !== a.player) return send(403, { ok: false, why: 'only the best run of each leaderboard row is public; your own runs always' });
        if (a.log == null) return send(404, { ok: false, why: 'that run has no stored log' });   // kanban #3582: a run past its network's log budget
        return send(200, { ok: true, attempt: a.id, name: nameOf(a.player), log: J(a.log), score: J(a.score), level: levelFor(r) });
      }
      // signed-in doors
      const who = authOf(req, path, raw);
      if (!who.ok) return send(401, { ok: false, why: who.why });
      const me = who.pubkey;
      if (req.method === 'GET' && path === '/me') {
        const r = url.searchParams.get('round') ? roundRow(url.searchParams.get('round')) : currentRound();
        const mine = r ? q('SELECT * FROM attempts WHERE round = ? AND player = ? ORDER BY created_ms').all(r.id, me) : [];
        return send(200, { ok: true, pubkey: me, name: nameOf(me), rowKey: rowKeyOf(me),
          round: r ? r.id : null, used: r ? usedBy(r.id, me, now()) : 0, maxAttempts: r ? r.max_attempts : cfg.maxAttempts,
          attempts: mine.map((a) => ({ attempt: a.id, state: a.state === 'pending' || a.state === 'awaiting' ? 'pending-entry' : a.state === 'unpaid' ? 'entry-not-paid' : a.state,
            paid: a.paid_ms != null, why: a.why, score: J(a.score), startedMs: a.started_ms })) });
      }
      if (req.method === 'POST' && path === '/name') {
        const n = String(body.name || '').trim().replace(/\s+/g, ' ');   // kanban #3375: a run of spaces reads as one on the board - kept as one
        if (!/^[A-Za-z0-9 _.-]{2,20}$/.test(n)) return send(400, { ok: false, why: 'a name is 2 to 20 letters, digits, space, _ . -' });
        const taken = nameRefusal(me, n);
        if (taken) return send(409, { ok: false, why: taken });
        // kanban #3768: a name shows only on a key with a scored run, and only when it changed; a later scored run is a write that shows it
        const was = q('SELECT name FROM players WHERE pubkey = ?').get(me);
        const save = () => q('INSERT INTO players (pubkey, name, seen_ms) VALUES (?, ?, ?) ON CONFLICT (pubkey) DO UPDATE SET name = excluded.name').run(me, n, now());
        if (!(was && was.name === n) && hasScored(me)) save(); else quietly(save);
        return send(200, { ok: true, name: n });
      }
      if (req.method === 'POST' && (path === '/x' || path === '/lnaddress' || path === '/claim')) { const { code, ...out } = NO_PRIZE; return send(code, out); }   // kanban #3927
      if (req.method === 'POST' && path === '/attempt') { const r = await startAttempt(me, { round: body.round, ip }); return send(r.ok ? 200 : r.code === 429 ? 429 : 409, r); }   // kanban #4378: 429 waits
      if (req.method === 'POST' && path === '/attempt/check') { const r = await checkAttempt(me, body.attempt); return send(r.ok ? 200 : 404, r); }
      if (req.method === 'POST' && path === '/submit') { const r = await submitChecked(me, body, { ip }); return send(r.ok ? 200 : 409, r); }
      return send(404, { ok: false, why: 'no such route' });
    } catch (e) { log(`request failed: ${e.stack || e.message}`); return send(500, { ok: false, why: 'the round service failed on that' }); }
  }

  return { db, cfg, tick, handle, testRound, ensureDaily, startAttempt, checkAttempt, submit, submitChecked, settle, boardOf, publicBoard, publicRound, currentRound, roundRow: (id) => roundRow(id),
    potOf: (id) => potOf(roundRow(id)), listsOf, decideList, rejectRow, disqualify, review, payable, claimBounty, saveLnAddress, saveX, xOf, recheckFollows, recheckRound, recheckUnchecked, postFields: (id) => postFields(roundRow(id)), close: () => db.close() };
}
