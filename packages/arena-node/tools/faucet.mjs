#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ARENA FAUCET (kanban #635): testnet4 coins for a new node's installer, from a bitcoind wallet of our own coins. The rules are
// src/faucet.js (an address once, an IP a few times a day, a daily cap). One request at a time, so two can never both pass the book.
//
//   POST /faucet { address, sats }  -> { ok, txid, sats } or { ok: false, why }
//   GET  /faucet                    -> { ok, balanceSats, maxSats, leftTodaySats }
//   POST /player { kind: welcome | topup, account, invoice } -> { ok, sats } or { ok: false, why } (kanban #926: a player's test sats over Lightning)
//   POST /opponent { round, tap?: { key, sig } }  GET /opponent : a table with somebody at it (kanban #926), said by the page, read by tools/rps-opponent.mjs
//   GET  /player                    -> what was given, new accounts and returning apart (no account, no address)
//   POST /feedback { event? , text?, build?, game?, round?, player? } -> a report: posted to Arena Chat; a signed `event` (kind 27842) is also kept for review (kanban #1342)
//   GET  /feedback/mine  (Authorization: Nostr <base64 NIP-98 event>) -> the signed-in key's own reports and their states (kanban #1342)
//                                   FAUCET_FEEDBACK_DB (the store), FAUCET_FEEDBACK_MINE_URLS (the public URLs a sign-in may name, comma separated)
//   GET  /lnurlw/<k1>               -> LUD-03 withdrawRequest of an approved report's reward (kanban #1342); /lnurlw/<k1>/callback?k1=&pr= pays it once
//                                   FAUCET_BOUNTY_PAYER=<lnddir>|<rpc host:port> (the bounty wallet, its own), FAUCET_PUBLIC_BASE (the public /api/faucet URL),
//                                   FAUCET_BOUNTY_NETWORK (mainnet since 2026-11-11, the owner: "echte lightning payments auf mainnet als bounties"; testnet4 before)
//   /feedback/admin/list | /report/<id> | /act | /export.csv  (x-arena-admin: the admin code) -> the review list (kanban #1342 section 4)
//                                   FAUCET_ADMIN_SHA256 (the code's hash, never the code), FAUCET_REWARD_RULES (JSON), FAUCET_FEEDBACK_EXCLUDED (a file of
//                                   our keys, hex, one per line), FAUCET_SEASON_SEATS / FAUCET_SEASON_GAMES (where "finished a round" is read)
//                                   FAUCET_LNCLI, FAUCET_PAYERS=<lnddir>|<rpc host:port>,... : the second pays when an invoice's gateway is on the first
//
// Each payment's txid is appended to FAUCET_PENDING, which the the test host's miner-C feeder (ops/pending-to-minerc.sh) lists for mining.
//   FAUCET_PORT  FAUCET_RPC_URL (with /wallet/<name>)  FAUCET_COOKIE  FAUCET_BOOK  [FAUCET_BOOK_DB: the book in SQLite, kanban #4451]  FAUCET_PENDING  [FAUCET_FEE_RATE sat/vB, 2]
import { createServer } from 'node:http';
import { timingSafeEqual, createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync, renameSync, realpathSync } from 'node:fs';
import { execFile as systemExecFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nodeBountyCheck } from '../src/node-bounty-check.js';
import { seatPublicFetch } from '../src/public-fetch.js';
import { openBountySeason, cleanOpenIssues, seasonEndMs, NO_CARRY_FROM_SEASON, LEVEL_SATS, BOT_PCT, BOUNTY_ENDED_WHY, bountyEndMsOf, receivedAfterBountyEnd, lastSeasonOf } from '../src/bounty-season.js';
import { verifiersFromEnv } from '../src/bounty-verify.js';
import { readJsonBounded } from '../src/lnurl-read.js';   // kanban #2517
import { openFaucetBookStore } from '../src/faucet-book-store.js';   // kanban #4451
import { openFeedbackStore, networkPlayers, imageKind, SHOT_MOST, SHOT_UNCLAIMED_MS, REWARD_LEVELS, NODE_BOUNTY_BASE_SATS, lnAddressWorks, lnAddressUrl, lnAddressInvoice, reportAddress } from '../src/feedback-store.js';
import { eventId } from '../src/nostr-relay.js';   // a resent report is matched by its id's hash (kanban #2456, #2498)
import { mkdirSync, existsSync, readdirSync, statSync, unlinkSync, statfsSync, utimesSync } from 'node:fs';
import { PLAYER_GRANTS, foldPlayerBook, foldedHashSet, playerInvoiceFresh } from '../src/faucet.js';
import { join as pathJoin, dirname, basename } from 'node:path';
import { ipKey, ipNetsOf } from '../src/faucet.js';
import { refillDecide, feedbackDecide, FEEDBACK_PER_IP_PER_DAY, faucetDecide, playerGrantDecide, playerGrantTotals, opponentWant, opponentWants, FAUCET_MAX_SATS, FAUCET_DAY_CAP_SATS, DAY_MS, bountySettleMs } from '../src/faucet.js';
// A BOUNTY INVOICE OF THE PAYOUT NETWORK (kanban #1450): lnbc on mainnet, lntb on testnet4; another network's invoice is refused before lnd is asked
export const BOUNTY_INVOICE = { mainnet: /^lnbc[0-9a-z]{20,1500}$/, testnet4: /^lntb[0-9a-z]{20,1500}$/ };
// THE FAUCET AS A FUNCTION (kanban #7570): { handler, close }, with nothing shared between two of them, so a test opens one in its own process.
// The body is not indented; run as a program, the end of the file listens.
export function openFaucet({ env = process.env, now = Date.now, fetch = globalThis.fetch, execFile = systemExecFile, timers = globalThis } = {}) {
// every Date.now() and new Date() below reads the given clock
class Date extends globalThis.Date {
  constructor(...a) { super(...(a.length ? a : [now()])); }
  static now() { return now(); }
}
const started = [];   // the timers close() ends
const setInterval = (fn, ms) => { const t = timers.setInterval(fn, ms); started.push(t); return t; };
const setTimeout = (fn, ms) => timers.setTimeout(fn, ms);
const LN_ASKS = new Map();   // ip /64 -> times it asked GET /feedback/lnaddress (kanban #1342, #1537)
const LN_ASKS_ALL = [], LN_ASKS_MINUTE = 120;   // every check of the last minute, all callers (kanban #1537)
// ONE GLOBAL WINDOW FOR EVERY DOOR THAT FETCHES A CALLER'S ADDRESS (kanban #1714, refute of #1537): the cap held only GET /feedback/lnaddress, and
// POST /feedback (addressCheckFor, a report's bounty address) fetched caller-named hosts with no bound across callers - a /48 is 65,536 /64s of 50
// checks a day each. Both doors now take a slot here first: true = the check may run (and is counted), false = the minute is full, nothing fetched.
function addressCheckSlot(now = Date.now()) {
  while (LN_ASKS_ALL.length && now - LN_ASKS_ALL[0] >= 60000) LN_ASKS_ALL.shift();
  if (LN_ASKS_ALL.length >= LN_ASKS_MINUTE) return false;
  LN_ASKS_ALL.push(now); return true;
}
// A REPORT'S BOUNTY ADDRESS IS CHECKED ON A BUDGET (kanban #1511): POST /feedback fetched the address's URL before the report was counted, and a report
// whose address failed was never counted - so one caller made the faucet fetch any HTTPS URL it named (an LNURL can name an internal host), without
// limit. Each check is now counted against the caller's ipKey (an IPv6 /64 as one) before it is made, whether the address works or not, at most
// FEEDBACK_PER_IP_PER_DAY a day, and one caller has one check running at a time.
const ADDR_CHECKS = new Map();   // ipKey -> { day, n, busy }
async function addressCheckFor(ip, address) {
  const k = ipKey(ip) || String(ip || ''), day = Math.floor(Date.now() / DAY_MS);
  let c = ADDR_CHECKS.get(k);
  if (!c || c.day !== day) { c = { day, n: 0, busy: false }; ADDR_CHECKS.set(k, c); if (ADDR_CHECKS.size > 5000) for (const [x, v] of ADDR_CHECKS) { if (ADDR_CHECKS.size <= 5000) break; if (!v.busy && x !== k) ADDR_CHECKS.delete(x); } }
  // text that is no address, or names no public host, fetches nothing: answered here, no budget and no slot used (kanban #1873, #1905)
  const u = lnAddressUrl(address); if (!u.ok) return u;
  if (c.busy) return { ok: false, why: 'another address from you is still being checked' };
  if (c.n >= FEEDBACK_PER_IP_PER_DAY) return { ok: false, why: 'this address checked all it can today' };
  // the global minute (kanban #1714) still bounds every fetch of a caller's address, both doors together. A FULL MINUTE NEVER REFUSES A REPORT
  // (kanban #1873, #1905): other callers' checks (GET /feedback/lnaddress takes slots from any Origin) kept the minute full and every honest report
  // naming a bounty address was refused "try again in a minute", for as long as they liked. Now the report is kept with its address unchecked -
  // nothing is fetched for it here, and the address is asked again at payout (lnAddressInvoice), so a reward is still never paid to one that fails.
  if (!addressCheckSlot()) return { ok: true, unchecked: true };
  c.n += 1; c.busy = true; dayLimitNote({ k: 'addr', ip: k });   // kanban #2284
  try { return await lnAddressWorks(address); } finally { c.busy = false; }
}
const PLAYER_WELCOME_SATS = PLAYER_GRANTS.welcome.invoiceSats;
// WHO GAVE FEEDBACK UNDER THEIR KEY, AND WHO HOLDS THE BADGE FOR IT (kanban #926 item 8)
const FOUNDING_FILE = env.FAUCET_FOUNDING_FILE || 'founding-feedback.jsonl', FOUNDING_STATE = env.FAUCET_FOUNDING_STATE || 'founding-state.json';
const feeRate = Number(env.FAUCET_FEE_RATE || 2);
const rpc = async (method, params = []) => {
  const auth = Buffer.from(readFileSync(env.FAUCET_COOKIE, 'utf8').trim()).toString('base64');
  const r = await fetch(env.FAUCET_RPC_URL, { method: 'POST', headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '1.0', id: 'faucet', method, params }), signal: AbortSignal.timeout(30000) });
  // AN HTTP ANSWER THAT IS NO JSON-RPC ANSWER WAS NOT RUN (state audit 2026-11-12, kanban #2533): bitcoind answers a full work queue with HTTP 503
  // "Work queue depth exceeded" (plain text) and a bad cookie with 401 (no body) before it runs the call. r.json() threw a plain error, pay() read it
  // as "unsure" and kept the installer's row pending for good. A non-2xx answer without a JSON-RPC body is `rpcRefused` too: the call never ran
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch { j = null; }
  if (!j || typeof j !== 'object' || !('result' in j || 'error' in j)) {
    const e = new Error(`bitcoind answered HTTP ${r.status}: ${String(text).trim().slice(0, 80) || 'no body'}`);
    if (!r.ok) e.rpcRefused = true;
    throw e;
  }
  if (j.error) throw Object.assign(new Error(j.error.message), { rpcRefused: true });   // bitcoind answered and refused (kanban #1572)
  return j.result;
};
const REPORTS = [];   // this day's reports: their count and address, in memory - and in the day-limits file below (kanban #2284)
// THE DAY'S LIMITS OUTLIVE A RESTART (state audit 2026-11-12, kanban #2284): the reports per address, the address checks (#1511) and the screenshot
// count and bytes (#1405) were kept only in memory, so every restart of the faucet handed each address a fresh day. Each counted event is appended
// to one small file beside the book (FAUCET_DAY_LIMITS, default <book>.day-limits.jsonl), and at start today's lines are read back into the same
// counters (and the file is written again with only today's lines). LN_ASKS (10 min) and NODE_CHECK_ASKS (an hour) stay in memory.
const DAY_LIMITS_FILE = env.FAUCET_DAY_LIMITS || (env.FAUCET_BOOK ? `${env.FAUCET_BOOK}.day-limits.jsonl` : null);
function dayLimitNote(x) { if (!DAY_LIMITS_FILE) return; try { appendFileSync(DAY_LIMITS_FILE, `${JSON.stringify({ ...x, atMs: x.atMs ?? Date.now() })}\n`); } catch (e) { console.error(`${new Date().toISOString()} day limits not written: ${e.message}`); } }
// A SIGNED REPORT SENT AGAIN IS NOT A NEW ONE (kanban #2456, #2498): the ids of kept reports whose chat post failed - only those are posted again
// when the same event comes back; any other resend of a kept event answers the first result, with no new slot and no chat post
const UNPOSTED = new Set();
// THE REPORTS KEPT FOR REVIEW (kanban #1342): one SQLite file beside the book; none when FAUCET_FEEDBACK_DB is not set
// A FIGURE PER SEASON from the environment (kanban #2784): '2:120000,3:100000' -> { 2: 120000, 3: 100000 }
function seasonFigures(text) { const o = {}; for (const part of String(text || '').split(',')) { const m = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(part); if (m) o[Number(m[1])] = Number(m[2]); } return o; }
const FEEDBACK = env.FAUCET_FEEDBACK_DB ? openFeedbackStore(env.FAUCET_FEEDBACK_DB) : null;
// BUG BOUNTY SEASON 2 (kanban #2623): its own file, so Season 1's feedback.db, /bounty and the paid log stay as they are; off when not named
// kanban #3895: the last season and its end ("3:2026-11-29T23:59:59Z"); no later season
const LAST_SEASON = lastSeasonOf(env.FAUCET_BOUNTY_LAST_SEASON);
const S2 = FEEDBACK && env.FAUCET_BOUNTY_S2_DB ? openBountySeason(env.FAUCET_BOUNTY_S2_DB, { lastSeason: LAST_SEASON, startMs: env.FAUCET_BOUNTY_S2_START ? Date.parse(env.FAUCET_BOUNTY_S2_START) : null,
  pots: seasonFigures(env.FAUCET_BOUNTY_POTS), drawPrizes: seasonFigures(env.FAUCET_BOUNTY_DRAW_PRIZES),   // kanban #2784: '2:120000', '2:50000'
  paidOf: (id) => FEEDBACK.paidSatsOf(id) }) : null;   // kanban #2784: the pot counts what was paid
const S2_VERIFY = verifiersFromEnv(env);
// SEASON 2 STARTS (the owner 2026-11-13 ~17:55Z: "Season 2 läuft ab Sonntag"): before it no Season 2 approval; a Season 1 report past the weekly budget
// waits for it and is approved by the Season 2 rules once it runs (the sweep below)
const S2_START_MS = env.FAUCET_BOUNTY_S2_START ? Date.parse(env.FAUCET_BOUNTY_S2_START) : null;
// WEEK 1 ENDED (kanban #2639): a report received at or after this time belongs to Week 2
const S1_END_MS = env.FAUCET_BOUNTY_S1_END ? Date.parse(env.FAUCET_BOUNTY_S1_END) : null;
// THE BUG BOUNTY ENDS (kanban #3895): FAUCET_BOUNTY_END (ISO time, 2026-11-29T23:59:59Z); a report received after it gets no reward, one received
// before keeps its rules; unset: no end
const BOUNTY_END_MS = bountyEndMsOf(env.FAUCET_BOUNTY_END);
const endedFor = (r) => !!r && receivedAfterBountyEnd(r.receivedMs, BOUNTY_END_MS);
const bountyOver = (nowMs = Date.now()) => Number.isFinite(BOUNTY_END_MS) && nowMs > BOUNTY_END_MS;
// a season's end, the last season's from FAUCET_BOUNTY_LAST_SEASON (kanban #3895)
const seasonEnd = (season) => (LAST_SEASON && Number(season) === LAST_SEASON.season ? LAST_SEASON.endMs : seasonEndMs(season, S2_START_MS));
const S2_STARTED = () => !Number.isFinite(S2_START_MS) || Date.now() >= S2_START_MS;
const S2_START_DAY = Number.isFinite(S2_START_MS) ? new Date(S2_START_MS).toISOString().slice(0, 10) : null;
const S2_LEVEL_BY_SATS = { 500: 'useful', 1000: 'low', 2000: 'medium', 5000: 'high', 10000: 'critical' };
// the address a reporter's NIP-98 sign-in names for /feedback/link and /feedback/verify (the stage page's own origin, through its Worker)
const S2_BASES = String(env.FAUCET_BOUNTY_S2_BASES || 'https://testnet-stage.bitcoinarena.io/api/faucet/feedback').split(',').map((x) => x.trim().replace(/\/+$/, '')).filter(Boolean);
const S2_VERIFY_ASKS = new Map();   // pubkey -> last /feedback/verify (one a minute)
const S2_VERIFY_GAP_MS = 60000;
// ONE BUDGET FOR EVERY LIVE SOCIAL READ, ALL CALLERS TOGETHER (kanban #2646, audit #1489 r1-faucet-2; 2.0 port: only /feedback/verify reads live here):
// it was bounded only per signed-in key, and a NIP-98 key costs nothing - a fresh key per request made one live X read each. Now each live check
// takes a slot of one shared minute first; a full minute answers "try again in a minute" at once (nothing read, nothing queued).
// A SHARE PER CALLER FIRST (kanban #2996, audit faucet r2-3): a caller (its ipKey, an IPv6 /64 as one) takes at most S2_LIVE_PER_CALLER of the
// minute's slots; a caller over its share is told so and takes none
const S2_LIVE_ALL = [], S2_LIVE_MINUTE = Math.max(1, Number(env.FAUCET_BOUNTY_S2_LIVE_MINUTE) || 4);
const S2_LIVE_PER_CALLER = Math.max(1, Number(env.FAUCET_BOUNTY_S2_LIVE_PER_CALLER) || 2);
function s2LiveSlot(caller = '', now = Date.now()) {
  while (S2_LIVE_ALL.length && now - S2_LIVE_ALL[0].at >= 60000) S2_LIVE_ALL.shift();
  if (S2_LIVE_ALL.filter((x) => x.caller === caller).length >= S2_LIVE_PER_CALLER) return 'caller';
  if (S2_LIVE_ALL.length >= S2_LIVE_MINUTE) return false;
  S2_LIVE_ALL.push({ at: now, caller }); return true;
}
const s2CallerOf = (req) => ipKey(ipOf(req)) || String(ipOf(req) || '');
const S2_LIVE_REFUSED = (got) => (got === 'caller' ? 'too many checks from this address right now - try again in a minute' : 'too many checks right now - try again in a minute');
const S2_LINK_ASKS = new Map(), S2_LINK_HOUR = { hour: -1, n: 0 };   // kanban #2666: ipKey -> link codes asked this hour; all of them
const S2_LINK_PER_CALLER_HOUR = 20, S2_LINK_PER_HOUR = 600;
// kanban #3366: one network (an IPv6 /48, an IPv4 /24) takes at most a tenth of the hour's link codes
const S2_LINK_NETS = new Map(), S2_LINK_PER_NET_HOUR = 60;
const S2_KEY_PLATFORMS = (only) => Object.fromEntries(Object.entries(S2_VERIFY).filter(([k]) => !only || only.includes(k)));
// THE SCREENSHOTS (the owner 2026-11-07): a folder beside the store, one file per image under its SHA-256
const SHOTS = env.FAUCET_FEEDBACK_SHOTS || (env.FAUCET_FEEDBACK_DB ? `${env.FAUCET_FEEDBACK_DB}.shots` : null);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const shotFile = (h) => { if (!SHOTS || !/^[0-9a-f]{64}$/.test(h)) return null; for (const ext of ['png', 'jpg', 'webp']) { const f = pathJoin(SHOTS, `${h}.${ext}`); if (existsSync(f)) return f; } return null; };
const SHOTS_PER_IP_PER_DAY = 10;
// kanban #2814 (#1489 r22-faucet-2): one network - an IPv6 /48 or /32, an IPv4 /24 - stores at most 1/SHOT_NET_SHARE of the day's screenshot bytes;
// counted per /64 only, twenty /64s of one /48 filled the whole day and every honest reporter's screenshot was refused until midnight
const SHOT_NET_SHARE = 4;
// THE DAY'S UPLOADS ARE COUNTED, NOT ONLY THEIR BYTES, AND KEPT AS TALLIES (kanban #3962): an image the faucet already held was kept as a row of 0 bytes,
// so neither the network's byte share nor the day's bytes ever closed for it - one IPv6 /48 (65,536 /64s x 10) grew the day's rows to ~655k, all
// written to the day-limits file and read back at start, and each later upload filtered every row's networks twice on the faucet's one thread (~0.6 s
// at 300k rows). The day now takes at most SHOT_DAY_UPLOADS uploads and one network a 1/SHOT_NET_SHARE of them, whatever their size, and the counts
// per address, per network and for the day are tallies updated when a slot is taken, sized or given back: no upload scans the day's rows
const SHOT_DAY_UPLOADS = Number(env.FAUCET_SHOT_DAY_UPLOADS || 1000);
const SHOT_TALLY = { day: -1, n: 0, bytes: 0, ip: new Map(), net: new Map() };
const shotTallyDay = (day) => { if (SHOT_TALLY.day === day) return; Object.assign(SHOT_TALLY, { day, n: 0, bytes: 0 }); SHOT_TALLY.ip.clear(); SHOT_TALLY.net.clear(); };
// a row { ip, day, nets, bytes } counted in (+1) or out (-1); a row of another day than the tally's is in none of its counts
const shotCount = (row, sign) => {
  if (row.day !== SHOT_TALLY.day) return;
  const b = sign * (row.bytes || 0);
  SHOT_TALLY.n += sign; SHOT_TALLY.bytes += b;
  if (row.ip) SHOT_TALLY.ip.set(row.ip, (SHOT_TALLY.ip.get(row.ip) || 0) + sign);
  for (const net of row.nets) { const t = SHOT_TALLY.net.get(net) || { n: 0, bytes: 0 }; t.n += sign; t.bytes += b; SHOT_TALLY.net.set(net, t); }
};
if (DAY_LIMITS_FILE) {
  const day = Math.floor(Date.now() / DAY_MS), keep = [];
  shotTallyDay(day);
  let lines = []; try { lines = readFileSync(DAY_LIMITS_FILE, 'utf8').split('\n'); } catch { lines = []; }
  for (const l of lines) {
    let x; try { x = JSON.parse(l); } catch { continue; }
    if (!x || !Number.isFinite(x.atMs) || Math.floor(x.atMs / DAY_MS) !== day) continue;
    keep.push(l);
    if (x.k === 'report') REPORTS.push({ ip: x.ip ?? null, atMs: x.atMs, signed: !!x.signed });
    else if (x.k === 'shot') { const ip = typeof x.ip === 'string' ? x.ip : null; shotCount({ ip, day, nets: ipNetsOf(ip), bytes: Number(x.bytes) || 0 }, 1); }
    else if (x.k === 'addr') { const c = ADDR_CHECKS.get(x.ip) || { day, n: 0, busy: false }; c.n += 1; ADDR_CHECKS.set(x.ip, c); }
  }
  try { writeFileSync(`${DAY_LIMITS_FILE}.new`, keep.length ? `${keep.join('\n')}\n` : ''); renameSync(`${DAY_LIMITS_FILE}.new`, DAY_LIMITS_FILE); } catch (e) { console.error(`${new Date().toISOString()} day limits not rewritten: ${e.message}`); }
}
// THE DISK IS NOT THE UPLOADER'S (audit 5, kanban #1405): an address counts by ipKey (an IPv6 /64 is one), all uploads of a day together write at
// most SHOT_DAY_BYTES, and none is written while the disk holds less than SHOT_FREE_FLOOR_BYTES free
const SHOT_DAY_BYTES = Number(env.FAUCET_SHOT_DAY_BYTES || 300e6);
// A RESERVE FOR NETWORKS NOT YET SEEN TODAY (kanban #3950, audit faucet a9-2-1; same rule as #2827 for the players' faucet):
// four networks at 1/SHOT_NET_SHARE of the day each still took all SHOT_DAY_BYTES and closed screenshots for every other reporter until midnight.
// The day's last SHOT_NEW_NET_RESERVE_BYTES go only to a network (or an address with none) that has sent no screenshot today.
const SHOT_NEW_NET_RESERVE_BYTES = env.FAUCET_SHOT_NEW_NET_RESERVE_BYTES !== undefined
  ? Math.max(0, Math.min(SHOT_DAY_BYTES, Number(env.FAUCET_SHOT_NEW_NET_RESERVE_BYTES) || 0))
  : Math.floor(SHOT_DAY_BYTES / 5);
const SHOT_FREE_FLOOR_BYTES = Number(env.FAUCET_SHOT_FREE_FLOOR_BYTES || 20e9);
const freeBytes = (dir) => { try { const s = statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch { return null; } };
if (SHOTS && FEEDBACK) setInterval(() => { try { const used = FEEDBACK.shotsInUse(); for (const f of readdirSync(SHOTS)) { const h = f.split('.')[0];
  if (!used.has(h) && Date.now() - statSync(pathJoin(SHOTS, f)).mtimeMs > SHOT_UNCLAIMED_MS) unlinkSync(pathJoin(SHOTS, f)); } } catch { /* next hour */ } }, 3600000).unref();
const MINE_URLS = String(env.FAUCET_FEEDBACK_MINE_URLS || 'https://bitcoinarena.io/api/faucet/feedback/mine').split(',').map((x) => x.trim()).filter(Boolean);
// ONLY A BOOK THAT IS NOT THERE YET IS EMPTY (kanban #2205): any error reading the book was taken as { paid: [] } - one read that failed for a moment
// (EMFILE, EIO, a permission slip) paid an account its welcome again and saveBook() wrote that empty book plus one row over the real one. Now only
// ENOENT is an empty book; any other read or parse error throws, the request is refused ('try again') and nothing is saved
// THE BOOK IN SQLITE (kanban #4451, ruling #4442 item 5): with FAUCET_BOOK_DB set the book is read from and written to that store (one row per
// grant, not the whole file); its first open takes the JSON book at FAUCET_BOOK and moves the file aside. Unset: the JSON file, as before
const BOOK_DB = env.FAUCET_BOOK_DB ? openFaucetBookStore(env.FAUCET_BOOK_DB, { importFrom: env.FAUCET_BOOK || null }) : null;
const readBook = () => {
  if (BOOK_DB) { try { return BOOK_DB.read(); } catch (e) { throw new Error(`the book cannot be read just now (${(e && e.code) || 'error'}): try again`); } }
  let raw;
  try { raw = readFileSync(env.FAUCET_BOOK, 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return { paid: [] }; throw new Error(`the book cannot be read just now (${(e && e.code) || 'error'}): try again`); }
  return JSON.parse(raw);
};
const PLAYER_TOTALS_MS = 30000;   // kanban #4163: GET /player's totals are at most this old
let playerTotalsKept = null;
// THE NODE FAUCET'S OWN LIST, KEPT (kanban #4643, audit wf20 c0-outsider-faucet-1, gap in #4163): GET and POST /faucet read and parsed the WHOLE book
// (today's and yesterday's player rows, ~17 MB at the caps) on every request, before any check - 20 junk POSTs of `{}` held every other door for
// seconds. They now read only `paid` (the store reads that one list), at most once per PAID_KEEP_MS and again after a save; the door's answer is
// only a first look - pay() decides again on a freshly read book in the queue
const PAID_KEEP_MS = 5000;
let paidKept = null;
const FAUCET_ASKING = new Set();   // kanban #4643: callers (ipKey) with a POST /faucet in the queue
// kanban #4884: answers { paid, paidAddresses } - the fold moves past days' paid addresses into paidAddresses, which pay-once reads beside `paid`
const paidCached = () => {
  if (paidKept && Date.now() - paidKept.atMs < PAID_KEEP_MS) return paidKept.book;
  const book = BOOK_DB ? (() => { try { return { paid: BOOK_DB.readList('paid'), paidAddresses: BOOK_DB.readList('paidAddresses') }; } catch (e) { throw new Error(`the book cannot be read just now (${(e && e.code) || 'error'}): try again`); } })()
    : (() => { const b = readBook(); return { paid: b.paid || [], paidAddresses: Array.isArray(b.paidAddresses) ? b.paidAddresses : [] }; })();
  paidKept = { atMs: Date.now(), book };
  return book;
};
const saveBook = (b) => { paidKept = null; if (BOOK_DB) { BOOK_DB.save(b); return; } writeFileSync(`${env.FAUCET_BOOK}.new`, JSON.stringify(b, null, 1)); renameSync(`${env.FAUCET_BOOK}.new`, env.FAUCET_BOOK); };
const balanceSats = async () => Math.round(Number((await rpc('getbalances')).mine.trusted) * 1e8);
// THE PUBLIC BALANCE, READ OUTSIDE THE PAYMENT QUEUE (kanban #2664, #1489 r2-faucet-3): GET /faucet is the installer's open door, and each one
// was a getbalances RPC queued in one() beside every welcome and top-up - a few hundred open GETs held a new player's welcome for 9 s and more.
// It now answers from a balance read at most every BALANCE_KEEP_MS, one read at a time, never through the queue
const BALANCE_KEEP_MS = 5000;
let balanceKept = null, balanceAt = 0, balanceRead = null;
const balanceCached = () => {
  if (balanceKept !== null && Date.now() - balanceAt < BALANCE_KEEP_MS) return Promise.resolve(balanceKept);
  if (!balanceRead) balanceRead = balanceSats().then((v) => { balanceKept = v; balanceAt = Date.now(); return v; }).finally(() => { balanceRead = null; });
  return balanceRead;
};
// THE CALLER'S ADDRESS: the site's Worker names it (behind it x-forwarded-for is Cloudflare's), else the tunnel's header; no header, no limit by address
// ONLY THE WORKER NAMES IT (audit 8, kanban #1434): x-arena-ip counts with the Worker's key (FAUCET_WORKER_KEY); any other caller - straight over
// the tunnel - is the address the tunnel itself added last to x-forwarded-for, whatever the caller wrote before it
const WORKER_KEY = String(env.FAUCET_WORKER_KEY || '');
const fromWorker = (req) => { const k = String(req.headers['x-arena-worker'] || ''); return !!WORKER_KEY && k.length === WORKER_KEY.length && timingSafeEqual(Buffer.from(k), Buffer.from(WORKER_KEY)); };
// NO KEY, NO NAMED ADDRESS (kanban #4870, pre-release audit K-13): without FAUCET_WORKER_KEY the faucet took x-arena-ip (else the FIRST
// x-forwarded-for hop) from any caller as its address - every per-address limit and the admin code's per-caller lockout were reset by a
// made-up header. Without the key a caller is now what it is with a wrong key: the hop the tunnel added last, else the socket's address
if (!WORKER_KEY) console.log(`${new Date().toISOString()} FAUCET_WORKER_KEY is not set: x-arena-ip is ignored, callers are counted by the tunnel's own x-forwarded-for hop (kanban #4870)`);
const ipOf = (req) => {
  if (fromWorker(req)) return String(req.headers['x-arena-ip'] || '').trim() || null;
  const hops = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
  return hops.length ? hops[hops.length - 1] : (req.socket && req.socket.remoteAddress) || null;
};

let queue = Promise.resolve();
const one = (fn) => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };
// THE PLAYERS' BOOK FOLDS ITS PAST DAYS (kanban #4163, ruling #4442): at start and every hour, in the queue. The rows a fold takes out are appended
// to one archive file per UTC day first (FAUCET_PLAYERS_ARCHIVE, default <book>.players-archive/players-YYYY-MM-DD.jsonl; append-only, read by no
// door); the book is rewritten only once every archive write succeeded
const PLAYERS_ARCHIVE = env.FAUCET_PLAYERS_ARCHIVE || `${env.FAUCET_BOOK}.players-archive`;
const foldBook = () => one(() => {
  const { book, archive } = foldPlayerBook(readBook(), Date.now());
  if (!archive.size) return 0;
  // kanban #4451: in the store the archive is a table, written in the folded book's own transaction
  if (BOOK_DB) { BOOK_DB.save(book, { archive }); let n = 0; for (const [, rows] of archive) n += rows.length; console.log(`${new Date().toISOString()} players' book: ${n} row(s) of ${archive.size} past day(s) folded and archived (store)`); return n; }
  mkdirSync(PLAYERS_ARCHIVE, { recursive: true });
  let n = 0;
  for (const [day, rows] of archive) { appendFileSync(`${PLAYERS_ARCHIVE}/players-${day}.jsonl`, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); n += rows.length; }
  saveBook(book);
  console.log(`${new Date().toISOString()} players' book: ${n} row(s) of ${archive.size} past day(s) folded and archived`);
  return n;
}).catch((e) => console.log(`${new Date().toISOString()} players' book not folded: ${e.message}`));
started.push(setTimeout(foldBook, 0).unref()); setInterval(foldBook, Number(env.FAUCET_FOLD_MS || 3600000)).unref();
// THE ADMIN'S OWN QUEUE (audit 6, kanban #1419): an approve reads the seats (played rounds, the node checklist) for half a minute and more; in the
// players' queue that held every welcome behind it past the page's 45 s
let adminQueue = Promise.resolve();
const oneAdmin = (fn) => { const run = adminQueue.then(fn, fn); adminQueue = run.catch(() => {}); return run; };
// THE REWARDS' OWN QUEUE (state audit 2026-11-12, kanban #2023): a reward's LNURL claim and the admin's pay-to-address check the invoice and take the
// open->paying compare-and-set here; payinvoice itself (up to 75 s) runs outside the queue (kanban #3942, audit faucet a9-1-1; same split as #3299 for
// grant()). At most one claim runs per link (BOUNTY_CLAIMING), and a public callback whose payment surely FAILED waits BOUNTY_FAIL_COOLDOWN_MS before
// that link is tried again, so a reporter cancelling hold invoices on his own link never holds other claims or admin payouts behind it.
let bountyQueue = Promise.resolve();
const oneBounty = (fn) => { const run = bountyQueue.then(fn, fn); bountyQueue = run.catch(() => {}); return run; };
const BOUNTY_CLAIMING = new Set();
const BOUNTY_FAILED_AT = new Map();
const BOUNTY_FAILED_MAX = 4096;
const BOUNTY_FAIL_COOLDOWN_MS = env.FAUCET_BOUNTY_FAIL_COOLDOWN_MS !== undefined ? Math.max(0, Number(env.FAUCET_BOUNTY_FAIL_COOLDOWN_MS) || 0) : 60000;
const recordBountyFail = (k1, nowMs = Date.now()) => {
  BOUNTY_FAILED_AT.delete(k1);
  BOUNTY_FAILED_AT.set(k1, nowMs);
  while (BOUNTY_FAILED_AT.size > BOUNTY_FAILED_MAX) BOUNTY_FAILED_AT.delete(BOUNTY_FAILED_AT.keys().next().value);
};
// a welcome answered again to the same caller (its address, an IPv6 /64) within this long: its first answer may never have reached the page
const WELCOME_REISSUE_MS = 15 * 60 * 1000;

// THE ADDRESS IS BOOKED BEFORE THE SEND (state audit 2026-11-12, kanban #1572): pay() sent first and booked after, so a sendtoaddress that bitcoind
// committed but answered after the 30 s RPC timeout (a big wallet, a busy node) - or a crash between the send and saveBook - left coins sent to an
// address with no row, and the installer's retry of the same address was paid again. The row is now written first (`pending`, no txid), as the
// players' grant does. It is taken out again only when bitcoind refused the send, or the wallet shows no send to that address; any other failure
// keeps it (the address is never paid twice; a row without its txid is the worst case).
async function walletSentTo(address, sinceMs = null) {
  // the wallet's own record: a txid when it sent to the address, 'none' when it holds no such send, null when it cannot say
  try {
    const txs = await rpc('listtransactions', ['*', 1000, 0, true]);
    if (!Array.isArray(txs)) return null;
    const t = txs.find((x) => x && x.category === 'send' && x.address === address);
    if (t) return String(t.txid);
    // a full page that starts after the row was booked may have pushed its send out of view (kanban #2533): no word then
    if (sinceMs != null && txs.length >= 1000 && !txs.some((x) => x && Number(x.time) * 1000 <= sinceMs)) return null;
    return 'none';
  } catch { return null; }
}
// A PENDING INSTALLER ROW IS READ AGAIN (state audit 2026-11-12, kanban #2533): a row pay() left `pending` (the send timed out, the wallet could not
// say, the faucet died inside sendtoaddress) was never looked at again - the address refused for good ("got coins already") and counted toward its
// IP's and the day's caps though nothing may have been sent. At start and on a timer, outside the queue, every pending row older than
// PAY_CHECK_GRACE_MS (past the 30 s RPC timeout, so bitcoind has run or dropped the call) whose pay() is not running is asked of the wallet: a send
// found sets its txid (and FAUCET_PENDING), 'none' removes the row so the address can ask again; no word keeps it for the next pass. The decisions
// are applied to a freshly read book in one synchronous step, by address and atMs.
const PAYING = new Set();   // addresses whose pay() is running
const PAY_CHECK_GRACE_MS = Number(env.FAUCET_PAY_CHECK_GRACE_MS || 120000);
async function checkPendingSends(nowMs = Date.now()) {
  const rows = (readBook().paid || []).filter((p) => p.pending && !p.txid && !PAYING.has(p.address) && nowMs - Number(p.atMs || 0) > PAY_CHECK_GRACE_MS);
  const found = new Map(), gone = new Set();
  for (const r of rows) {
    const sent = await walletSentTo(r.address, Number(r.atMs || 0));
    if (sent === 'none') gone.add(`${r.address}|${r.atMs}`);
    else if (sent) found.set(`${r.address}|${r.atMs}`, sent);
  }
  if (!found.size && !gone.size) return false;
  const b = readBook(); b.paid = b.paid || [];
  const key = (p) => `${p.address}|${p.atMs}`;
  for (const p of b.paid) if (p.pending && !PAYING.has(p.address) && found.has(key(p))) {
    p.txid = found.get(key(p)); delete p.pending; appendFileSync(env.FAUCET_PENDING, `${p.txid}\n`);
    console.log(`${new Date().toISOString()} pending send to ${p.address} found in the wallet: ${p.txid}`);
  }
  b.paid = b.paid.filter((p) => { const drop = p.pending && !p.txid && !PAYING.has(p.address) && gone.has(key(p));
    if (drop) console.log(`${new Date().toISOString()} pending send to ${p.address}: the wallet holds none - the row removed (the address can ask again)`); return !drop; });
  saveBook(b);
  return true;
}
let checkingSends = false;
const checkSendsOnce = () => { if (checkingSends) return; checkingSends = true; checkPendingSends().catch(() => {}).finally(() => { checkingSends = false; }); };
if (env.FAUCET_RPC_URL) { started.push(setTimeout(checkSendsOnce, 0).unref()); setInterval(checkSendsOnce, Number(env.FAUCET_PAY_CHECK_MS || 60000)).unref(); }
async function pay(ask) {
  PAYING.add(ask.address);
  try { return await payNow(ask); } finally { PAYING.delete(ask.address); }
}
async function payNow(ask) {
  const book = readBook();
  const d = faucetDecide(ask, book, { balanceSats: await balanceSats(), nowMs: Date.now() });
  if (!d.ok) return d;
  // THE BOOK AS IT IS NOW (kanban #1573): the copy read before the awaits was saved whole, and a refill booked by POST /refill (outside the queue),
  // the payment sweep's decisions and the refill timer's removals made meanwhile were undone - a paid refill no longer counted toward its day cap.
  // Every write goes onto a freshly read book in one synchronous step (read, change, save), as the sweep and the grant's later writes do.
  // THE ROW BEFORE THE SEND (kanban #1572): booked `pending` first, its txid set once the send answers
  const row = { address: ask.address, ip: ask.ip, sats: d.sats, atMs: Date.now(), txid: null, pending: true };
  { const now = readBook(); now.paid = now.paid || []; now.paid.push(row); saveBook(now); }
  const settle = (txid) => {   // only this row changes, in a book read again
    const b = readBook(); const r = (b.paid || []).find((p) => p.address === ask.address && p.pending);
    if (r) { r.txid = txid; delete r.pending; saveBook(b); }
    appendFileSync(env.FAUCET_PENDING, `${txid}\n`);
  };
  let txid;
  try {
    txid = await rpc('sendtoaddress', { address: ask.address, amount: (d.sats / 1e8).toFixed(8), replaceable: true, fee_rate: feeRate });
  } catch (e) {
    const sent = e && e.rpcRefused ? 'none' : await walletSentTo(ask.address);
    if (sent === 'none') { const b = readBook(); b.paid = (b.paid || []).filter((p) => !(p.address === ask.address && p.pending)); saveBook(b); throw e; }
    if (sent) { settle(sent); console.log(`${new Date().toISOString()} paid ${d.sats} sat to ${ask.address} (${ask.ip || 'no ip'}), found after "${e.message}": ${sent}`); return { ok: true, txid: sent, sats: d.sats }; }
    console.log(`${new Date().toISOString()} send of ${d.sats} sat to ${ask.address} unsure ("${e && e.message}"): the address stays booked`);
    throw e;
  }
  settle(txid);
  console.log(`${new Date().toISOString()} paid ${d.sats} sat to ${ask.address} (${ask.ip || 'no ip'}): ${txid}`);
  return { ok: true, txid, sats: d.sats };
}

const PAYERS = String(env.FAUCET_PAYERS || '').split(',').filter(Boolean).map((p) => { const [dir, rpcserver] = p.split('|'); return { dir, rpcserver }; });
// EACH PAYER ON ITS OWN NETWORK (kanban #1450): the faucet's payers are testnet4; the bounty payer is on FAUCET_BOUNTY_NETWORK, with its own lncli if one is named
const lncli = (payer, args, timeoutMs = 20000) => new Promise((res) => execFile(payer.lncli || env.FAUCET_LNCLI, [`--lnddir=${payer.dir}`, `--network=${payer.network || 'testnet4'}`, `--rpcserver=${payer.rpcserver}`, ...args],
  // NO 1 MB CAP ON WHAT LNCLI PRINTS (kanban #1785, state audit 2026-11-12, SM-22): node's default maxBuffer failed a listpayments of a few hundred payments
  { timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 }, (e, out, err) => res({ ok: !e, timedOut: !!(e && e.killed), out: String(out), err: String(err) })));
// AN INVOICE READ BY ANY PAYER THAT ANSWERS (kanban #3893, 2026-11-27): decodepayreq asked only the first payer (LND A); with LND A down every
// refill and every welcome by invoice was "that invoice cannot be read", though LND B could have read and paid it
const decodeAny = async (invoice) => { let last = { ok: false, out: '', err: 'no payer' }; for (const p of PAYERS) { last = await lncli(p, ['decodepayreq', invoice]); if (last.ok) return last; } return last; };
// LNCLI'S STATUS LINE, NEVER THE PAYEE'S WORDS (kanban #2416, #2482, #1489 a44-refute-84 s2): without --json lncli 0.21 prints the payment as a table
// whose ROUTE column holds the hops' node ALIASES - chosen by the payee. An alias "not found" or "Unknown Payment" made trackpayment read as NONE
// while lnd said IN_FLIGHT, the sweep dropped the welcome, and the account was paid a second one. A status is read only from a line that BEGINS with
// "Payment status:" (a table cell never does; the last such line is the payment's), and "never initiated" only from lnd's rpc error on stderr
const lnStatus = (out) => { const said = [...String(out || '').matchAll(/^Payment status:[ \t]*([A-Z_]+)/gm)].map((m) => m[1]); return said[said.length - 1] || null; };
const lnNotInitiated = (err) => /^\[lncli\] rpc error:.*(isn't initiated|not initiated|payment not found|unknown payment)/im.test(String(err || ''));

// THE BOUNTY WALLET (kanban #1342 section 3): its own payer, never the faucet's; the payout network one setting (testnet4 in phase 1)
const BOUNTY_NETWORK = env.FAUCET_BOUNTY_NETWORK || 'testnet4';
const BOUNTY_PAYER = env.FAUCET_BOUNTY_PAYER ? (([dir, rpcserver]) => ({ dir, rpcserver, network: BOUNTY_NETWORK, lncli: env.FAUCET_BOUNTY_LNCLI || null }))(env.FAUCET_BOUNTY_PAYER.split('|')) : null;
const bountyInvoiceOk = (invoice) => (BOUNTY_INVOICE[BOUNTY_NETWORK] || BOUNTY_INVOICE.testnet4).test(String(invoice || ''));
// the routing fee a reward may cost: real sats on mainnet need a route that may cost more than a testnet one (20 sat before); 1 % of the reward, at least 20 sat
const BOUNTY_FEE_LIMIT_PCT = Number(env.FAUCET_BOUNTY_FEE_LIMIT_PCT || 1);
// THE BOUNTY IS OFF UNTIL THE OWNER SAYS SO (the owner 2026-11-07: "ausmachen bis ich es sage und nur auf einer privaten URL aktivieren"): every money path
// answers only while FAUCET_BOUNTY_ORIGINS names the private page's origin(s), and a report's reward is shown only to a request from one of them
const BOUNTY_ORIGINS = String(env.FAUCET_BOUNTY_ORIGINS || '').split(',').map((x) => x.trim()).filter(Boolean);
const bountyOn = () => BOUNTY_ORIGINS.length > 0;
const PUBLIC_BASE = String(env.FAUCET_PUBLIC_BASE || 'https://bitcoinarena.io/api/faucet').replace(/\/$/, '');
// THE PAYOUT WALLET IS READY (kanban #2412, feedback #016 by Hexbox Tools): lnd answers `state` with SERVER_ACTIVE. Measured 2026-11-12: the mainnet
// bounty lnd was LOCKED, every `decodepayreq` failed, and every valid lnbc invoice was answered "that invoice could not be read" - the wallet's fault
// blamed on the invoice. A decode that fails while the wallet is not ready is `paused`: the reward stays open and the claimer is told to come back.
const bountyReady = async () => {
  const r = await lncli(BOUNTY_PAYER, ['state'], 10000);
  if (!r.ok) return false;
  try { return JSON.parse(r.out).state === 'SERVER_ACTIVE'; } catch { return false; }
};
const bountyDecode = async (invoice) => {
  if (!bountyInvoiceOk(invoice)) return { ok: false };
  const r = await lncli(BOUNTY_PAYER, ['decodepayreq', invoice]);
  if (!r.ok) return (await bountyReady()) ? { ok: false } : { ok: false, paused: true };
  const j = JSON.parse(r.out);
  // THE AMOUNT IN MSAT (kanban #2589): num_satoshis is the invoice's msat cut down to whole sats, and payinvoice pays the msat - an invoice for 999 msat
  // over the reward passed "exactly N sat" and was paid N.999 sat. A part-sat amount is not a whole number, so claim() refuses it
  const msat = j.num_msat !== undefined && j.num_msat !== null && j.num_msat !== '' ? Number(j.num_msat) : Number(j.num_satoshis) * 1000;
  return { ok: true, amountSats: msat / 1000, paymentHash: j.payment_hash };
};
const bountyPay = async (invoice, amountSats = 0) => {
  const feeLimit = Math.max(20, Math.ceil(Number(amountSats || 0) * BOUNTY_FEE_LIMIT_PCT / 100));
  const r = await lncli(BOUNTY_PAYER, ['payinvoice', '--force', '--timeout=60s', `--fee_limit=${feeLimit}`, invoice], 75000);
  if (lnStatus(r.out) === 'SUCCEEDED') { const h = /^Payment hash:\s*([0-9a-f]{64})/m.exec(r.out); return { ok: true, paymentHash: h ? h[1] : null }; }
  if (lnStatus(r.out) === 'FAILED' && !r.timedOut) return { ok: false, failed: true, why: (r.out.split('\n').find((l) => /reason/i.test(l)) || 'failed').trim().slice(0, 160) };
  return { ok: false, why: r.timedOut ? 'the payment timed out' : 'in flight' };
};
// A PAYING REWARD READ BY ITS HASH (kanban #1785, state audit 2026-11-12, SM-22): settle read the whole listpayments (500 payments, ~3 KB each) through
// execFile's 1 MB buffer - past a few hundred payments every read failed, 'unknown' for good, and a paid reward stayed `paying` forever. trackpayment
// answers the one hash (as paymentFinal does since #1426), so the read no longer grows with the wallet; only when it gives no answer at all is the list
// read, without the buffer cap, and a hash missing from a full list (it may have fallen out of the newest 500) is 'unknown', never 'failed'
const BOUNTY_LIST_MAX = 500;
const bountyStatus = async (hash) => {
  const t = await paymentFinal(BOUNTY_PAYER, hash);
  if (t === 'SUCCEEDED') return 'paid';
  if (t === 'FAILED' || t === 'NONE') return 'failed';
  if (t === 'IN_FLIGHT') return 'unknown';
  const r = await lncli(BOUNTY_PAYER, ['listpayments', '--include_incomplete', `--max_payments=${BOUNTY_LIST_MAX}`, '--paginate_forwards=false'], 20000);
  if (!r.ok) return 'unknown';
  let list = null; try { list = JSON.parse(r.out).payments || []; } catch { return 'unknown'; }
  const p = list.find((x) => x.payment_hash === hash);
  // NOT LISTED IS NOT FAILED (kanban #1784): a payment another wallet made is in none of this one's lists; trackpayment above answered
  // "not initiated" (NONE -> failed) when this payer never paid it - a list read is only the fallback when trackpayment gave no answer
  return !p ? 'unknown' : p.status === 'SUCCEEDED' ? 'paid' : p.status === 'FAILED' ? 'failed' : 'unknown';
};
// THE BOUNTY WALLET'S IDENTITY (kanban #2177, #1489 a44-refute-76): written on a reward with its paying compare-and-set and compared by settle, so a
// wallet that replaced the payer on the same network is never asked about the old one's payment ("not initiated" read as failed paid the holder twice).
// The network, the node key (lncli getinfo, read until it answers once), the lnddir and the rpcserver: a different value of any is another wallet.
let BOUNTY_PAYER_KEY = null;
const bountyPayerId = async () => {
  if (!BOUNTY_PAYER) return null;
  if (!BOUNTY_PAYER_KEY) { const r = await lncli(BOUNTY_PAYER, ['getinfo']); let k = null; try { k = r.ok ? JSON.parse(r.out).identity_pubkey : null; } catch { k = null; }
    if (typeof k === 'string' && /^[0-9a-f]{66}$/.test(k)) BOUNTY_PAYER_KEY = k; }
  return `${BOUNTY_NETWORK} ${BOUNTY_PAYER_KEY || 'no-key'} ${BOUNTY_PAYER.dir} ${BOUNTY_PAYER.rpcserver}`;
};
// A ROW CLAIMED WHILE GETINFO GAVE NO KEY (kanban #2403, #2469, #1489 a44-refute-76-s2): its payer reads '<net> no-key <dir> <rpc>', and once getinfo answers
// this faucet's payer names the key - the same wallet then never matched its own row, and a reward it paid stayed paying for good. Such a row of this
// network, lnddir and rpcserver may be this wallet's: settle asks it only to confirm (SUCCEEDED marks it paid; FAILED or "not initiated" leaves it paying).
// A no-key row is never fully trusted, and while this faucet's own key is still unknown every row is only confirmed (an exact 'no-key' match proves nothing).
const bountyPayerMayBe = (rowPayer) => !!BOUNTY_PAYER && rowPayer === `${BOUNTY_NETWORK} no-key ${BOUNTY_PAYER.dir} ${BOUNTY_PAYER.rpcserver}`;
// THE ADMIN (kanban #1342 section 4): the owner's code, held to its hash as the explorer holds it (#1092); the rules, our keys, who played
const ADMIN_SHA = String(env.FAUCET_ADMIN_SHA256 || '').trim().toLowerCase();
const ADMIN_FAILS = new Map(), ADMIN_TRY_WINDOW_MS = 15 * 60 * 1000, ADMIN_TRIES_PER_CALLER = 5, ADMIN_TRIES_ALL = 30;   // kanban #3243
const ADMIN_FAILS_MOST = 5000, ADMIN_GOOD = new Set();   // kanban #3823: the counts' bound; the /64s that showed the right code
const isAdmin = (req) => { const code = String(req.headers['x-arena-admin'] || '').trim(); if (!/^[0-9a-f]{64}$/.test(ADMIN_SHA) || !code) return false;
  return timingSafeEqual(Buffer.from(createHash('sha256').update(code).digest('hex')), Buffer.from(ADMIN_SHA)); };
const RULES = (() => { try { return JSON.parse(env.FAUCET_REWARD_RULES || '{}'); } catch { return {}; } })();
const ourKeys = () => { try { return new Set(readFileSync(env.FAUCET_FEEDBACK_EXCLUDED, 'utf8').split(/\s+/).map((x) => x.toLowerCase()).filter((x) => /^[0-9a-f]{64}$/.test(x))); } catch { return new Set(); } };
// THE SEATS A NODE CHECK ASKS (kanban #1342): every seat the season seats list (GET /network-games - a seat does not list itself, so they are merged, and each is one too)
const NODE_CHECKS = new Map();
const NODE_CHECK_ASKS = new Map(); const NODE_CHECKS_PER_HOUR = 10; let NODE_CHECK_BUSY = false;   // audit 5 #1402
let NODE_CHECK_CHAIN = Promise.resolve(), NODE_CHECK_WAITING = 0; const NODE_CHECK_RUNNING = new Map(), NODE_CHECK_QUEUE_MOST = 8;   // kanban #3259
// kanban #3300 (audit faucet a5-1-2): the waiting checks one network (an IPv6 /48, an IPv4 /24) may hold - nine /64s of one /48 filled the queue
const NODE_CHECK_WAIT_BY_NET = new Map(), NODE_CHECK_WAIT_PER_NET = 2;
// AN ANNOUNCED SEAT ENDPOINT IS ASKED ON THE PUBLIC INTERNET ONLY (kanban #1884, re-check of #1511): GET /network-games lists the census nodes'
// endpoints, which any bonded node sets by a free signed address announcement - http://127.0.0.1:8080, 169.254.169.254, a LAN host - and a stranger's
// node check made this faucet GET /owner, /roles and /served there. Only the operator's own are taken as given: the FAUCET_SEASON_SEATS bases, and a
// listed seat at the exact origin of one of them or of FAUCET_SEAT_TRUSTED_ORIGINS (kanban #2074, below). Every other listed seat goes through seatPublicFetch: a public name or a
// public IP literal, a public resolved address, no redirect. A trusted one is never redirected either.
const SEASON_BASES = String(env.FAUCET_SEASON_SEATS || '').split(',').map((u) => u.trim().replace(/\/+$/, '')).filter(Boolean);
// the team's own hosts come from the operator's FAUCET_TEAM_HOSTS (kanban #3388: no host name of ours in the code)
const TEAM_HOSTS = String(env.FAUCET_TEAM_HOSTS || '127.0.0.1,localhost').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
// TRUSTED BY EXACT ORIGIN, NEVER BY HOSTNAME (kanban #2074, re-check of #1511 / #1884): a trust list of host names let any bonded node announce
// http://<trusted host>:<any port>/ - a team host's tailnet name reaches that host's local-only services,
// a loopback/LAN seat host every port on it - and a stranger's node check made this faucet GET /roles, /owner and /served at that port with plain
// fetch. A listed seat is taken as given only when its origin (scheme + host + port) is the origin of a FAUCET_SEASON_SEATS base or one of
// FAUCET_SEAT_TRUSTED_ORIGINS (full origins, comma separated; an entry that is no http(s) origin is ignored). No default list: a tail-net name is
// trusted only by its exact seat origin, named by the operator. FAUCET_SEAT_TRUSTED_HOSTS (bare host names) is no longer read.
const originOf = (u) => { try { const x = new URL(String(u).trim()); return (x.protocol === 'https:' || x.protocol === 'http:') && !x.username && !x.password ? x.origin : ''; } catch { return ''; } };
const SEAT_TRUSTED_ORIGINS = new Set([...SEASON_BASES, ...String(env.FAUCET_SEAT_TRUSTED_ORIGINS || '').split(',')].map(originOf).filter(Boolean));
if (env.FAUCET_SEAT_TRUSTED_HOSTS !== undefined) console.log('faucet: FAUCET_SEAT_TRUSTED_HOSTS is ignored (kanban #2074) - name full seat origins in FAUCET_SEAT_TRUSTED_ORIGINS');
const seatTrusted = (u) => { const o = originOf(u); return !!o && SEAT_TRUSTED_ORIGINS.has(o); };
// A SEAT'S ANSWER IS READ TO A BOUND (kanban #2517): any operator's seat a season seat lists answers /owner, /roles, /served and /network-games here,
// and r.json() buffered whatever it sent (a 40 MB /owner taken whole) in the process that pays the welcomes and the mainnet bounties. Each answer
// is read to NODE_CHECK_MAX_BYTES and the stream cancelled past it; at most NODE_CHECK_MAX_SEATS listed seats are asked
const NODE_CHECK_MAX_BYTES = 2 * 1024 * 1024, NODE_CHECK_MAX_SEATS = 64;
const fetchJson1342 = async (u) => { const signal = AbortSignal.timeout(15000);
  const r = seatTrusted(u) ? await fetch(u, { signal, redirect: 'error' }) : await seatPublicFetch(u, { signal });
  if (!r.ok) { try { await r.body?.cancel(); } catch { /* gone */ } throw new Error(`${r.status}`); } return readJsonBounded(r, NODE_CHECK_MAX_BYTES); };
async function nodeCheckNow(node, npub) {
  const bases = SEASON_BASES;
  const lists = await Promise.all(bases.map((b) => fetchJson1342(`${b}/network-games`).then((j) => (Array.isArray(j && j.seats) ? j.seats : []).slice(0, NODE_CHECK_MAX_SEATS).map((x) => x && x.seat).filter((x) => typeof x === 'string'), () => [])));
  const seats = [...new Set([...bases, ...lists.flat()])].slice(0, bases.length + NODE_CHECK_MAX_SEATS);
  let excluded = new Set(); try { excluded = ourKeys(); } catch { excluded = new Set(); }
  // the hosts the team's own nodes answer at (kanban #1342: team nodes are never paid)
  // THE TEAM'S OWN SEATS BY THEIR NODE KEYS (audit 7, kanban #1428: our-keys.txt held none of them, and the second-host seats' addresses were no team host):
  // every seat this faucet is configured with, and every listed seat at a team host, is the team's - its /roles node key is excluded
  const teamHosts = TEAM_HOSTS;
  const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
  const ours = [...new Set([...bases, ...seats.filter((u) => teamHosts.includes(hostOf(u)))])];
  const keys = await Promise.all(ours.map((u) => fetchJson1342(`${u}/roles`).then((j) => String((j && j.node) || '').toLowerCase(), () => '')));
  for (const k of keys) if (/^[0-9a-f]{64}$/.test(k)) excluded.add(k);
  // the census is read from the faucet's own configured seats only (kanban #1682): a listed seat an outsider adds could name any fresh key
  return nodeBountyCheck({ node, npub, seats, fetchJson: fetchJson1342, excluded, teamHosts, censusSeats: bases, nowMs: Date.now() });
}
const PLAYED = networkPlayers({ seats: String(env.FAUCET_SEASON_SEATS || '').split(',').filter(Boolean), games: String(env.FAUCET_SEASON_GAMES || 'rock-paper-scissors,nextblock,btc-updown').split(',').filter(Boolean), fetcher: fetch });
// kanban #2875: the owner's played mark on a report counts as played for the Season 2 amount, else the network check
const playedFor = (r) => !!(r && S2 && S2.playedMarkOf && S2.playedMarkOf(r.id)) || !!PLAYED.played(r && r.pubkey);
PLAYED.fresh().catch(() => 0);   // kanban #1484: the list is read at start, so the admin page never waits for it
// ONE SETTLE PASS AT A TIME (kanban #1571): a pass waits up to 20 s a paying row on lncli, so passes overlapped and decided on stale rows
let settling = false;
if (FEEDBACK && BOUNTY_PAYER) setInterval(() => { if (settling) return; settling = true; bountyPayerId().then((payer) => FEEDBACK.settle({ status: bountyStatus, network: BOUNTY_NETWORK, payer, mayBe: bountyPayerMayBe, confirmOnly: !BOUNTY_PAYER_KEY, nowMs: Date.now() })).catch(() => {}).finally(() => { settling = false; }); }, bountySettleMs(env.FAUCET_BOUNTY_SETTLE_MS)).unref();

/** A player's grant: read the invoice, decide, keep it in the book BEFORE paying (a crash pays nobody twice), and take it out again if no payer could pay. */
/** Each payer's own node key, read once (lncli getinfo); a payer whose node is the invoice's destination goes last. */
const PAYER_KEYS = new Map();
async function payersFor(destination) {
  for (const payer of PAYERS) {
    if (PAYER_KEYS.has(payer)) continue;
    const r = await lncli(payer, ['getinfo']);
    let key = null; try { key = JSON.parse(r.out).identity_pubkey || null; } catch { key = null; }
    if (key) PAYER_KEYS.set(payer, key);
  }
  const own = (p) => !!destination && PAYER_KEYS.get(p) === destination;
  return [...PAYERS.filter((p) => !own(p)), ...PAYERS.filter(own)];
}

/** After a payinvoice that timed out: 'sent' once the payment SUCCEEDED or has an HTLC in flight, 'no' once it FAILED or none went out in time. */
const PAY_SETTLE_MS = Number(env.FAUCET_PAY_SETTLE_MS || 45000), PAY_WAIT_MS = Number(env.FAUCET_PAY_WAIT_MS || 15000), PAY_POLL_MS = Number(env.FAUCET_PAY_POLL_MS || 3000);   // the tests' to shorten
async function paymentSent(payer, hash) {
  const until = Date.now() + PAY_SETTLE_MS;
  while (Date.now() < until) {
    const r = await lncli(payer, ['listpayments', '--include_incomplete', '--max_payments', '30']);
    let p = null; try { p = (JSON.parse(r.out).payments || []).find((x) => x.payment_hash === hash) || null; } catch { p = null; }
    if (p && p.status === 'SUCCEEDED') return 'paid';   // final (kanban #2100): not booked pending, not answered pending
    if (p && p.status === 'FAILED') return 'no';
    if (p && (p.htlcs || []).some((h) => h.status === 'IN_FLIGHT' || h.status === 'SUCCEEDED')) return 'sent';
    await new Promise((ok) => setTimeout(ok, PAY_POLL_MS));
  }
  return 'no';
}

// A PAYMENT'S FINAL WORD (audit 6, kanban #1421): the grant's verdict was taken while the payment could still change - IN_FLIGHT read as paid (it
// may fail downstream: a welcome booked that never arrived), a timeout as unpaid (a late attempt may succeed: paid, the row gone, a second welcome
// possible). The grant now books an unsure verdict as such - a row `pending` with its payers, or a removed row kept in `unsure` - and this sweep reads
// each payer's own record of the payment until it is SUCCEEDED or FAILED, and sets the book to it.
// BY THE PAYMENT'S HASH (audit 6 re-check N2, kanban #1426): listpayments shows the newest 200 only, so a payment that fell out of it read as "no record"
// and its row stayed pending for good. trackpayment answers one hash: its status, or "not initiated" (this payer never paid it: NONE); no answer in
// time is still in flight
async function paymentFinal(payer, hash) {
  if (!payer) return null;
  const r = await lncli(payer, ['trackpayment', hash], 10000);
  // the payment's own status line decides whenever lncli printed one; NONE only from lnd's rpc error, never from stdout (kanban #2416, #2482;
  // the same alias hole as #2288 and #2589: lncli prints each HTLC's route as the hops' aliases, which their owners choose)
  // LNCLI'S OWN WORDS (audit 7, kanban #1430): without --json lncli 0.21 prints a table and "Payment status: SUCCEEDED, preimage: ..." (the refill timer
  // reads the same line) - the JSON match found nothing live, so a settled welcome read as no answer; the payment's line, the last one printed, decides
  const last = lnStatus(r.out);
  if (last === 'SUCCEEDED' || last === 'FAILED') return last;
  if (last || r.timedOut) return 'IN_FLIGHT';
  return lnNotInitiated(r.err) ? 'NONE' : null;
}
// THE LAST WORD OF A PAYINVOICE (kanban #2206): with table output lncli prints every update of the payment (lnd PrintLivePayment "Always print in-flight
// updates"; with stdout not a terminal the clear-line codes erase nothing), so a payment that FAILED within the wait printed IN_FLIGHT first - any
// IN_FLIGHT line read as sent, the welcome was answered paid and the next payer never asked. The last "Payment status:" line printed decides
const lastPayStatus = (out) => { const said = [...String(out || '').matchAll(/Payment status:\s*([A-Z_]+)/g)].map((m) => m[1]); return said[said.length - 1] || null; };
const UNSURE_KEEP_MS = 24 * 3600 * 1000;
const PENDING_TO_ONE_NODE = 3, PENDING_ELSEWHERE = 20;   // kanban #4336: in-flight payments to nodes not the payers' own
const UNSURE_CAP = 500;   // kanban #2132: grant() refuses while `unsure` holds this many; grantPay never cuts the list
// OUT OF THE PLAYERS' QUEUE, AND ONLY ITS OWN CHANGES (audit 6 re-check N3/N4, kanban #1426): in the queue its lncli reads held welcomes past the page's
// 45 s again, and saving the book it had read before its awaits dropped refill rows written meanwhile. The reads run first; the book is read again
// and only this sweep's decisions, by payment hash, are applied to it in one synchronous step
const notPaid = (states) => states.length > 0 && states.every((x) => x === 'FAILED' || x === 'NONE');
// THE PAYER BY WHO IT IS, NOT WHERE IT STOOD IN THE LIST (kanban #1926): `payers` holds indexes into FAUCET_PAYERS, and a restart with the list in
// another order (a payer added in front) had the sweep ask a different lnd - "not initiated", the row removed while the real payer still held the
// payment in flight, and a second welcome paid. Each asked payer is now also kept by its own entry (`payerIds`: lnddir|rpcserver) and resolved by it;
// a payer no longer listed answers nothing (null), so the row stays pending and is never dropped on another node's word. Rows written before keep
// their indexes
const payerId = (p) => `${p.dir}|${p.rpcserver}`;
const askedOf = (r) => Array.isArray(r.payerIds) ? r.payerIds.map((id) => PAYERS.find((p) => payerId(p) === id) || null) : (r.payers || []).map((i) => PAYERS[i]);
const UNSURE_SAID = new Set();   // kanban #4099: an unsure row a payer leaves unanswered past a day is said once
async function sweepPayments(nowMs = Date.now()) {
  const seen = readBook();
  const keep = new Set(), drop = new Set(), rebook = new Map(), forget = new Set();
  for (const r of (seen.players || []).filter((x) => x.pending && !GRANTING.has(x.hash))) {
    const states = await Promise.all(askedOf(r).map((p) => paymentFinal(p, r.hash).catch(() => null)));
    if (states.includes('SUCCEEDED')) keep.add(r.hash);
    else if (notPaid(states)) drop.add(r.hash);
  }
  // A REFILL STILL UNSURE (kanban #2130): read the same way; NONE/FAILED at every payer asked takes it out of the day's count
  // REFILL ROWS BY THE PAYER'S OWN ENTRY TOO (kanban #3810, the #1926 hole at the second door): the refill row still named its payers by index, so a
  // restart with a payer added in front asked another lnd - "not initiated", the row dropped while the real payer held the HTLC in flight, the day cap
  // no longer counting it and the same invoice paid again by the other lnd. Rows now carry payerIds and are resolved by them; a row from before (no
  // payerIds) or a payer no longer listed answers nothing (null), so the row stays pending and is never decided by whichever lnd now has that index
  const keepRefill = new Set(), dropRefill = new Set();
  for (const r of (seen.refills || []).filter((x) => x.pending && !GRANTING.has(x.hash))) {
    const states = await Promise.all((Array.isArray(r.payerIds) ? askedOf(r) : [null]).map((p) => paymentFinal(p, r.hash).catch(() => null)));
    if (states.includes('SUCCEEDED')) keepRefill.add(r.hash);
    else if (notPaid(states)) dropRefill.add(r.hash);
  }
  for (const u of seen.unsure || []) {
    const states = await Promise.all(askedOf(u).map((p) => paymentFinal(p, u.hash).catch(() => null)));
    if (states.includes('SUCCEEDED')) rebook.set(u.hash, u);
    // NO ANSWER IS NOT AN ANSWER (kanban #4099): a payer down for a day (or one no longer listed) answers null, and after UNSURE_KEEP_MS the row
    // was forgotten - the only block against a second welcome gone while the first could still settle. It is forgotten only once every payer
    // asked answered with a status, none in flight; a null keeps it unsure (UNSURE_CAP bounds the list)
    else if (notPaid(states) || (states.every((x) => x !== null && x !== 'IN_FLIGHT') && nowMs - Number(u.removedMs || 0) > UNSURE_KEEP_MS)) forget.add(u.hash);
    else if (states.includes(null) && nowMs - Number(u.removedMs || 0) > UNSURE_KEEP_MS && !UNSURE_SAID.has(u.hash)) {
      UNSURE_SAID.add(u.hash);
      console.log(`${new Date().toISOString()} player ${u.kind} ${String(u.hash).slice(0, 16)}: unsure for over 24 h and a payer gives no answer - kept unsure (kanban #4099)`);
    }
  }
  if (!keep.size && !drop.size && !rebook.size && !forget.size && !keepRefill.size && !dropRefill.size) return false;
  const book = readBook();
  book.players = book.players || []; book.unsure = book.unsure || [];
  for (const r of book.players) if (r.pending && keep.has(r.hash)) { delete r.pending; delete r.payers; delete r.payerIds; console.log(`${new Date().toISOString()} player ${r.kind} ${r.hash.slice(0, 16)}: SUCCEEDED, kept`); }
  book.players = book.players.filter((r) => { const gone = r.pending && drop.has(r.hash); if (gone) console.log(`${new Date().toISOString()} player ${r.kind} ${r.hash.slice(0, 16)}: not paid by any payer, the row removed (the welcome can be asked again)`); return !gone; });
  for (const [h, u] of rebook) { const { payers, payerIds, removedMs, ...row } = u; if (!book.players.some((x) => x.hash === h) && !foldedHashSet(book).has(h)) { book.players.push(row); console.log(`${new Date().toISOString()} player ${row.kind} ${h.slice(0, 16)}: paid after all - booked again`); } }
  book.unsure = book.unsure.filter((u) => !rebook.has(u.hash) && !forget.has(u.hash));
  book.refills = book.refills || [];
  for (const r of book.refills) if (r.pending && keepRefill.has(r.hash)) { delete r.pending; delete r.payers; delete r.payerIds; console.log(`${new Date().toISOString()} refill ${r.hash.slice(0, 16)}: SUCCEEDED, kept`); }
  book.refills = book.refills.filter((r) => { const gone = r.pending && dropRefill.has(r.hash); if (gone) console.log(`${new Date().toISOString()} refill ${r.hash.slice(0, 16)}: not paid by any payer - not counted`); return !gone; });
  saveBook(book);
  return true;
}
// A GRANT STILL PAYING IS NOT SWEPT (kanban #1627): its row is pending from before the first payinvoice, so a payer not asked yet answers "not
// initiated" - the grant itself decides it; after a restart nothing is paying and every pending row is read
const GRANTING = new Set();
let sweeping = false;
if (PAYERS.length) setInterval(() => { if (sweeping) return; sweeping = true; sweepPayments().catch(() => {}).finally(() => { sweeping = false; }); }, Number(env.FAUCET_SWEEP_MS || 120000)).unref();

// A WELCOME STILL ON ITS WAY (state audit 2026-11-12, kanban #1834): a row kept in `unsure` is a payment no payer has called FAILED or NONE yet - the
// sweep forgets it only then - so it may still arrive. playerGrantDecide read book.players only: the page's "try again in a minute" paid a second
// welcome on a new invoice, and when the first then SUCCEEDED the sweep booked both. The decide now counts unsure rows as the account's own (toward
// the welcome, the top-ups and the day/hour/address caps), and a welcome still unsure is answered as on its way
function unsureWelcome(book, ask) {
  return ask.kind === 'welcome' && (book.unsure || []).some((u) => u.account === ask.account && u.kind === 'welcome')
    ? { ok: false, why: 'your welcome is still on its way: try again in a few minutes' } : null;
}
// counted ONCE (merged in #1489 beside #1628): the unsure rows go into `players` here, so the decide's own unsure count (#1628, faucet.js) is handed
// none - an unsure top-up counted twice toward PLAYER_TOPUPS_PER_DAY refused an account's last top-up of the day
const withUnsure = (book) => ({ ...book, players: [...(book.players || []), ...(book.unsure || []).map(({ payers, removedMs, ...row }) => row)], unsure: [] });

// WHOLE SATS ONLY AT THE PLAYERS' AND THE REFILL DOOR (kanban #2857, #1489 r26-faucet-1): lnd's num_satoshis is the invoice's msat cut down to whole
// sats and payinvoice pays the msat - #2589 held the bounty payout to num_msat, but grant() and /refill still decided on num_satoshis, so a welcome
// invoice for 3,000,999 msat passed "exactly 3000" and was paid in full. An invoice whose msat is not a whole number of sats is refused here
const wholeSatsOf = (inv) => { const m = inv && inv.num_msat !== undefined && inv.num_msat !== null && inv.num_msat !== '' ? String(inv.num_msat) : null;
  if (m === null) return Number(inv && inv.num_satoshis);
  return /^\d+$/.test(m) && BigInt(m) % 1000n === 0n && BigInt(m) / 1000n === BigInt(String(Number(inv.num_satoshis) || 0)) ? Number(inv.num_satoshis) : null; };
// THE INVOICE IS READ BEFORE THE QUEUE, A FEW AT A TIME PER CALLER (kanban #3963, audit faucet-a9-3-2): grant()'s first step, inside one(), was an
// lncli decodepayreq per payer (#3893) on any text shaped lntb + 20 letters - before the book, the account or the caller's caps were looked at. A
// stranger posting junk invoices in a loop cost N lncli runs each in the one queue every welcome, e-cash welcome, top-up and installer payout waits in,
// and an honest welcome passed the page's wait. The invoice is now read here, outside one() (a read changes nothing, so the queue need not order it),
// with at most PLAYER_DECODES_PER_CALLER reads in flight per address (an IPv6 /64) and PLAYER_DECODES_PER_NET per network (/48, /32, /24). An ask
// past that waits its turn outside the queue (players behind one NAT asking at once are all read), at most PLAYER_DECODE_WAITING_PER_CALLER of an
// address and PLAYER_DECODE_WAITING_MOST in all; past that it is answered at once, with no lncli. One that stopped waiting is not read. Only the
// booking step, given the read invoice, runs in the queue
const PLAYER_DECODES_PER_CALLER = 2, PLAYER_DECODES_PER_NET = 4, PLAYER_DECODE_WAITING_PER_CALLER = 20, PLAYER_DECODE_WAITING_MOST = 500;
const PLAYER_DECODING = new Map();   // 'ip:<ipKey>' or 'net:<net>' -> invoice reads in flight
const PLAYER_DECODE_WAITERS = [];   // { keys, go } in the order they came
const decodeRoom = (keys) => (PLAYER_DECODING.get(keys[0]) || 0) < PLAYER_DECODES_PER_CALLER && keys.slice(1).every((k) => (PLAYER_DECODING.get(k) || 0) < PLAYER_DECODES_PER_NET);
const decodeTake = (keys, d) => { for (const k of keys) { const n = (PLAYER_DECODING.get(k) || 0) + d; if (n > 0) PLAYER_DECODING.set(k, n); else PLAYER_DECODING.delete(k); } };
const decodeNext = () => { for (let i = 0; i < PLAYER_DECODE_WAITERS.length;) { const w = PLAYER_DECODE_WAITERS[i];
  if (decodeRoom(w.keys)) { PLAYER_DECODE_WAITERS.splice(i, 1); decodeTake(w.keys, 1); w.go(); } else i += 1; } };
async function playerInvoiceRead(ip, invoice, gone = () => false) {
  if (!/^lntb[0-9a-z]{20,1500}$/.test(String(invoice || ''))) return { ok: false, why: 'that is not a testnet invoice' };
  const key = ipKey(ip), keys = [`ip:${key || ''}`, ...ipNetsOf(key).map((n) => `net:${n}`)];
  if (decodeRoom(keys)) decodeTake(keys, 1);
  else {
    if (PLAYER_DECODE_WAITERS.length >= PLAYER_DECODE_WAITING_MOST || PLAYER_DECODE_WAITERS.filter((w) => w.keys[0] === keys[0]).length >= PLAYER_DECODE_WAITING_PER_CALLER) {
      return { ok: false, why: 'too many invoices from this address at once: wait for an answer, then ask again' };
    }
    await new Promise((go) => PLAYER_DECODE_WAITERS.push({ keys, go }));   // its slot is taken by decodeNext()
  }
  let read;
  try { if (gone()) return { ok: false, why: 'the page stopped waiting: ask again' }; read = await decodeAny(invoice); }
  finally { decodeTake(keys, -1); decodeNext(); }
  if (!read.ok) return { ok: false, why: 'that invoice cannot be read' };
  return { ok: true, inv: JSON.parse(read.out) };
}
// `inv`: the invoice as playerInvoiceRead() read it, before the queue
async function grant(ask, inv) {
  // AN OLD INVOICE IS NOT TAKEN (kanban #4545): the fold keeps only the last folded days' hashes, so a hash older than that is refused by its date
  { const fresh = playerInvoiceFresh(inv, Date.now()); if (!fresh.ok) return fresh; }
  // THE PAYERS' KEYS ARE READ BEFORE THE BOOK (kanban #4457): payersFor may wait for lncli (up to its timeout per payer), and a book read before it
  // was saved whole after - a refill paid meanwhile at POST /refill lost its row (the refill day cap no longer counted it). No await below this read.
  await payersFor(String(inv.destination || '')).catch(() => null);
  const book = readBook();
  book.players = book.players || [];
  const onWay = unsureWelcome(book, ask);   // kanban #1834
  if (onWay) return onWay;
  // FAIL CLOSED WHEN `unsure` IS FULL (kanban #2132): an invoice grant may end in `unsure`, and no unsure row is ever dropped for room - so while it
  // holds UNSURE_CAP rows no new invoice grant is paid (the sweep empties it as payers give their final word); a pool note adds no unsure row
  if ((book.unsure || []).length >= UNSURE_CAP) return { ok: false, why: 'the faucet is checking earlier payments: try again in a few minutes' };
  if (wholeSatsOf(inv) === null) return { ok: false, why: 'the invoice must be for whole sats' };   // kanban #2857
  // FAIL CLOSED ON PAYMENTS LEFT IN FLIGHT TO A STRANGER'S NODE (kanban #4336, audit #4138 n90-federation-faucet-1; as #2132 for `unsure`): a node
  // that takes each HTLC of its own hold invoices and never settles them was paid every welcome it asked (40 of 40 left in flight), holding the
  // gateways' lnd slots and outgoing liquidity. An invoice to a node that is not one of the faucet's payers' own (the federation's gateways) is
  // not paid while PENDING_TO_ONE_NODE payments to that node, or PENDING_ELSEWHERE to such nodes in all, are still in flight
  { const dest = String(inv.destination || '');   // payersFor was asked before the book was read (kanban #4457)
    if (![...PAYER_KEYS.values()].includes(dest)) {
      const away = (book.players || []).filter((x) => x && x.pending && !x.ecash && x.dest !== undefined);
      if (away.filter((x) => x.dest === dest).length >= PENDING_TO_ONE_NODE || away.length >= PENDING_ELSEWHERE)
        return { ok: false, why: 'the faucet waits for earlier payments to that wallet\'s node to finish: try again in a few minutes' };
    } }
  const d = playerGrantDecide({ kind: ask.kind, account: ask.account, ip: ask.ip, invoiceSats: wholeSatsOf(inv), nowMs: Date.now() }, withUnsure(book));
  if (!d.ok) return d;
  // (after the account's own answers, so an honest repeat still hears "already has its welcome")
  // A HASH ALREADY BOOKED IS NOT A NEW GRANT (kanban #2473, #2505, refute of #1834/#1835): the hash is the invoice's own payment_hash, which its maker
  // chooses (addholdinvoice, a hand-signed invoice) - an e-cash row's hash is sha256 of its note, known to the note's holder. An unpayable invoice named
  // by a booked hash had its failed-grant cleanup drop that row (an e-cash welcome: the start scan put the handed-out note back on the shelf, and the
  // account was handed a second welcome). A hash on any row - players, unsure, refills - or one being paid now is refused before anything is booked
  const hash = String(inv.payment_hash || '');
  if (!/^[0-9a-f]{64}$/.test(hash) || GRANTING.has(hash) || [...book.players, ...(book.unsure || []), ...(book.refills || [])].some((x) => x && x.hash === hash)
    || foldedHashSet(book).has(hash)) {   // kanban #4494: a folded row's hash too (#4545: the last folded days')
    return { ok: false, why: 'that invoice was already used: make a new one' };
  }
  const row = { account: ask.account, kind: ask.kind, ip: ask.ip, sats: d.grant.invoiceSats, atMs: Date.now(), hash,
    ...([...PAYER_KEYS.values()].includes(String(inv.destination || '')) ? {} : { dest: String(inv.destination || '') }) };   // kanban #4336
  // BOOKED PENDING BEFORE ANY PAYINVOICE (kanban #1627, state audit 2026-11-12 SM-19): a plain row booked here was a welcome (or a refill) paid for
  // good when the faucet died inside payinvoice - the sweep reads only pending rows and `unsure`, so a payment never made, or one that FAILED after,
  // refused the account its welcome forever. The row is pending with every payer that may be asked; only SUCCEEDED clears it (here or in the sweep),
  // and after a restart the sweep removes it once every payer answers NONE/FAILED
  GRANTING.add(row.hash);
  // BOOKED IN THE QUEUE, PAID OUTSIDE IT (kanban #3299, audit faucet-a5-1-1): payinvoice ran inside one(), so a stranger's hold invoice (a top-up
  // of a fresh account) held the queue PAY_WAIT_MS each - three of them and an honest welcome, an e-cash welcome or an installer payout waited past
  // the page's 45 s and was dropped. Now the decide and the pending row are made here, in the queue, and the payment runs after it: what the
  // queue orders (the caps, the account's one welcome, the hash) is booked before the next ask is read; the payers are asked in parallel
  try { book.players.push({ ...row, pending: true, payers: PAYERS.map((_, i) => i), payerIds: PAYERS.map(payerId) }); saveBook(book); }   // kanban #1926
  catch (e) { GRANTING.delete(row.hash); throw e; }
  return { pay: () => grantPay(ask, inv, d, row).finally(() => GRANTING.delete(row.hash)) };
}
// THIS GRANT'S OWN ROW (kanban #2473, #2505): never an e-cash row, and the account, kind and booking time the grant wrote - not every row of a hash
const ownRow = (p, row) => !!p && !p.ecash && p.hash === row.hash && p.account === row.account && p.kind === row.kind && p.atMs === row.atMs;
async function grantPay(ask, inv, d, row) {   // the pending row is booked by grant(), in the queue (kanban #3299)
  const tried = [], askedPayers = [], askedIds = [], failedFor = [];
  // A PAYER IS NOT ASKED TO PAY ITS OWN NODE'S INVOICE (kanban #1381): payer a is gateway a's lnd - "self-payments not allowed" cost a call before payer b
  for (const payer of await payersFor(inv.destination)) {
    // A TIMEOUT IS NOT A REFUSAL, AND NOT A PAYMENT EITHER (kanban #1381, the owner 2026-11-09 "scheitere daran die test sats zu bekommen": payer b's
    // channel to node a was down, payinvoice was still looking for a route at 15 s, the page was told "500 sat" and the payment FAILED with NO_ROUTE
    // after): the payment's own state is read - an HTLC on its way (the federation's incoming contract holds it until the client claims) or SUCCEEDED
    // is paid; FAILED, or no part sent within PAY_SETTLE_MS, is not, and the next payer is asked
    const paid = await lncli(payer, ['payinvoice', '--force', '--timeout=60s', '--fee_limit=20', ask.invoice], PAY_WAIT_MS);
    const paidSays = lnStatus(paid.out);
    // a last FAILED line, or an exit (not a timeout) without SUCCEEDED, is 'no' and the next payer is asked; only a timed-out lncli whose last line
    // was IN_FLIGHT counts as sent (kanban #2206)
    const said = paidSays === 'SUCCEEDED' ? 'sent' : paidSays === 'FAILED' || !paid.timedOut ? 'no' : paidSays === 'IN_FLIGHT' ? 'sent' : await paymentSent(payer, inv.payment_hash);
    const state = said === 'paid' ? 'sent' : said, final = said === 'paid' || paidSays === 'SUCCEEDED';   // kanban #2100: a final SUCCEEDED is not pending
    askedPayers.push(PAYERS.indexOf(payer)); askedIds.push(payerId(payer));   // kanban #1926: by its own entry too
    // NOT FINAL YET (kanban #1421): booked as pending with the payers asked; the sweep reads their final word
    if (state === 'sent') {
      // the row stays as booked (pending, kanban #1627) when the book cannot be read again here: the welcome is never paid twice (kanban #2205)
      try {
        const b2 = readBook(); const mine = (b2.players || []).find((x) => ownRow(x, row));
        if (mine && final) { delete mine.pending; delete mine.payers; delete mine.payerIds; saveBook(b2); }
        else if (mine) { mine.pending = true; mine.payers = [...askedPayers]; mine.payerIds = [...askedIds]; saveBook(b2); }
      } catch (e) { console.log(`${new Date().toISOString()} player ${row.hash.slice(0, 16)}: not marked: ${e.message}`); }
    }
    if (state === 'sent') {
      console.log(`${new Date().toISOString()} player ${ask.kind} ${d.grant.invoiceSats} sat (${ask.ip || 'no ip'}): ${inv.payment_hash.slice(0, 16)}${final ? '' : ' (in flight, pending)'}`);
      // AN ANSWER THE SWEEP MAY STILL UNDO SAYS SO (kanban #2100, state audit 2026-11-12): a row booked pending is taken off the book when the
      // payment then FAILS ("the welcome can be asked again"), but { ok, sats } alone read as credited - the page dropped its one-time welcome flag
      // and nothing ever asked again. A pending row is answered { ok, sats, pending: true, hash }: the page keeps its flag until the sats land
      return final ? { ok: true, sats: d.grant.sats } : { ok: true, sats: d.grant.sats, pending: true, hash: inv.payment_hash };
    }
    // FAILED, AND SAID SO IN TIME (kanban #2187): lnd's FAILED is the payment's last state - this payer will never pay it
    // AND AN EXIT WITH NO STATUS LINE AT ALL THAT THE PAYER SAYS IT NEVER STARTED (kanban #4210): lnd refused it before any payment (an expired
    // invoice: "invoice expired") - nothing can still pay it, so it is not parked in `unsure`, where 500 such grants of a stranger closed the faucet
    let gone = !paid.timedOut && paidSays === 'FAILED';
    if (!gone && !paid.timedOut && paidSays === null) { const fin = await paymentFinal(payer, inv.payment_hash); gone = fin === 'NONE' || fin === 'FAILED'; }
    failedFor.push(gone);
    tried.push((paid.err || paid.out).trim().slice(-160));
  }
  const after = readBook();
  after.players = (after.players || []).filter((p) => !ownRow(p, row));   // only the row this grant pushed (kanban #2473, #2505)
  // a payer that timed out may still pay it (kanban #1421): kept in `unsure` for the sweep, booked again if any payer says SUCCEEDED
  // NEVER CUT FOR ROOM (kanban #2132, re-check of #1628/#1834): `.slice(-500)` dropped the oldest unsure rows, so 500 more unsure grants of fresh
  // accounts pushed a welcome still in flight out, and its account was paid a second welcome. A row leaves `unsure` only through the sweep (rebooked or
  // forgotten); the cap is held in grant(), which pays nothing while `unsure` is full
  // AND A GRANT EVERY ASKED PAYER ANSWERED FAILED AT ONCE IS NOT PARKED AT ALL (kanban #2187): lnd's FAILED is final, nothing can still pay it
  const definitelyFailed = askedPayers.length > 0 && failedFor.length === askedPayers.length && failedFor.every(Boolean);
  if (!definitelyFailed) after.unsure = [...(after.unsure || []), { ...row, payers: askedPayers, payerIds: askedIds, removedMs: Date.now() }];
  saveBook(after);
  console.log(`${new Date().toISOString()} player ${ask.kind} not paid: ${tried.join(' | ')}`);
  return { ok: false, why: 'the faucet could not pay just now: try again in a minute' };
}

// THE WELCOME AS READY E-CASH (kanban #1381, the owner 2026-11-09: "Das Ziel ist unter 3s fuer die 500"): an invoice, a Lightning payment
// through a gateway and its claim are three federation steps (12-15 s for a new wallet); a note made ahead of time (tools/faucet-ecash.mjs
// keep) is one reissue in the player's wallet. A page that names its federation gets one when the pool holds one; else it asks by invoice.
const ECASH_POOL = env.FAUCET_ECASH_POOL || null;
function takeEcash(federation, msat) {
  if (!ECASH_POOL || !/^[0-9a-f]{64}$/.test(String(federation || ''))) return null;
  const shelf = pathJoin(ECASH_POOL, federation);
  let names = []; try { names = readdirSync(shelf).filter((f) => f.startsWith(`${msat}-`) && f.endsWith('.json')).sort(); } catch { return null; }
  mkdirSync(pathJoin(shelf, 'taken'), { recursive: true, mode: 0o700 });
  for (const f of names) {
    const to = pathJoin(shelf, 'taken', f);
    try { renameSync(pathJoin(shelf, f), to); } catch { continue; }   // another take had it
    // THE TAKE'S OWN TIME ON THE FILE (kanban #2768): a rename keeps the mint time; the start scan puts back only a note taken minutes ago
    try { const at = new Date(); utimesSync(to, at, at); } catch { /* the scan then leaves it taken */ }
    try { const n = JSON.parse(readFileSync(to, 'utf8')); if (String(n.msat) === String(msat) && n.ecash) return { ecash: String(n.ecash), file: to }; } catch { /* a broken file: the next */ }
  }
  return null;
}
// THE START SCAN (kanban #1835): a faucet killed between the take and the book write left the same stranded note. At start, a note in taken/ that no
// book row names goes back to its shelf - only when the book file is there and reads (a lost book must not put given notes back).
// BY THE NOTE, NOT ITS PATH (kanban #2180, #2263): a row names its note by `hash` (sha256 of the note's ecash, on every e-cash row since #1381) -
// the 11-09..11-10 rows (before #1419) carry no noteFile, and a noteFile is the pool path the faucet had then (a symlink, a moved mount or a relative
// FAUCET_ECASH_POOL names the same pool another way). A note stays in taken/ when its hash is booked, or its federation/taken/file matches a noteFile
const RESHELVE_MS = 15 * 60000;   // kanban #2768: a stranded take is put back only this soon after it was taken
let reshelfOld = 0;
// kanban #4458: with FAUCET_BOOK_DB the book is the store's (its first open moved the JSON file aside): the scan reads it there
if (ECASH_POOL) { try { const b = BOOK_DB ? BOOK_DB.read() : JSON.parse(readFileSync(env.FAUCET_BOOK, 'utf8'));
  const rows = [...(b.players || []), ...(b.unsure || [])].filter((x) => x && x.ecash);
  const hashes = new Set(rows.map((x) => String(x.hash || '')).filter(Boolean));
  const tail = (p) => String(p).split(/[\\/]+/).slice(-3).join('/');   // <federation>/taken/<file>, whatever the pool's own path
  const named = new Set(rows.map((x) => x.noteFile).filter(Boolean).map(tail));
  for (const fed of readdirSync(ECASH_POOL)) { const t = pathJoin(ECASH_POOL, fed, 'taken'); let fs = []; try { fs = readdirSync(t); } catch { continue; }
    for (const f of fs) {
      if (!f.endsWith('.json') || named.has(`${fed}/taken/${f}`)) continue;
      let h = null; try { const n = JSON.parse(readFileSync(pathJoin(t, f), 'utf8')); if (n.ecash) h = createHash('sha256').update(String(n.ecash)).digest('hex'); } catch { /* unreadable: matched by name only */ }
      if (h && hashes.has(h)) continue;
      // ONLY A NOTE TAKEN JUST BEFORE THIS START (kanban #2768): the scan is for a faucet killed between the take and the book write - seconds.
      // A note taken long ago that no row names was handed out under a row the book no longer holds (72 welcomes of 11-09/11-10 are in the log
      // and not in the book): put back on 11-12, each was handed out again and the player's wallet was told Rejected (the notes were spent).
      let takenMs = 0; try { takenMs = statSync(pathJoin(t, f)).mtimeMs; } catch { takenMs = 0; }
      if (!(Date.now() - takenMs <= RESHELVE_MS)) { reshelfOld++; continue; }
      try { renameSync(pathJoin(t, f), pathJoin(ECASH_POOL, fed, f)); console.log(`${new Date().toISOString()} e-cash note ${f} back on the shelf: no welcome booked it`); } catch { /* next start */ } } }
  if (reshelfOld) console.log(`${new Date().toISOString()} ${reshelfOld} e-cash note(s) in taken/ named by no welcome and taken more than ${RESHELVE_MS / 60000} min ago: left there (handed out under a row the book no longer holds)`);
} catch { /* no book yet, or it does not read: nothing is put back */ } }
function grantEcash(ask) {
  const book = readBook();
  book.players = book.players || [];
  // THE SAME NOTE AGAIN (audit 6, kanban #1419): a welcome taken for a page that had already given up was booked, its note gone, and the account could
  // never have its welcome. An account's e-cash welcome is answered again - the same note - to the same caller (its address) within WELCOME_REISSUE_MS
  if (ask.kind === 'welcome') {
    const had = book.players.find((x) => x.account === ask.account && x.kind === 'welcome' && x.ecash && x.noteFile);
    if (had && ipKey(had.ip) && ipKey(had.ip) === ipKey(ask.ip) && Date.now() - Number(had.atMs) < WELCOME_REISSUE_MS) {
      try { const n = JSON.parse(readFileSync(had.noteFile, 'utf8')); if (n.ecash) { console.log(`${new Date().toISOString()} player welcome answered again (${ask.ip || 'no ip'}): ${String(had.hash || '').slice(0, 16)}`); return { ok: true, sats: had.sats, ecash: String(n.ecash), again: true }; } } catch { /* the note file is gone: refused below as before */ }
    }
  }
  const onWay = unsureWelcome(book, ask);   // kanban #1834: an invoice welcome still unsure blocks a pool note too
  if (onWay) return onWay;
  const d = playerGrantDecide({ kind: ask.kind, account: ask.account, ip: ask.ip, invoiceSats: PLAYER_WELCOME_SATS, nowMs: Date.now() }, withUnsure(book));
  if (!d.ok) return d;
  const got = takeEcash(ask.ecash, d.grant.invoiceSats * 1000);
  if (!got) return null;
  const hash = createHash('sha256').update(got.ecash).digest('hex');
  book.players.push({ account: ask.account, kind: ask.kind, ip: ask.ip, sats: d.grant.invoiceSats, atMs: Date.now(), hash, ecash: true, noteFile: got.file });
  // A NOTE LEAVES THE SHELF ONLY FOR A BOOKED WELCOME (state audit 2026-11-12, kanban #1835): a book write that failed (a full disk) left the note in
  // taken/ with no row - nothing handed it out or put it back, and each retry took the next one. It goes back to the shelf before the 500
  try { saveBook(book); } catch (e) { try { renameSync(got.file, pathJoin(dirname(dirname(got.file)), basename(got.file))); } catch { /* the start scan puts it back */ } throw e; }
  console.log(`${new Date().toISOString()} player ${ask.kind} ${d.grant.invoiceSats} sat as e-cash (${ask.ip || 'no ip'}): ${hash.slice(0, 16)}`);
  return { ok: true, sats: d.grant.sats, ecash: got.ecash };
}

// THE TICKET BEHIND A DUPLICATE (kanban #2745): read from the board (FAUCET_KANBAN_URL, the key in FAUCET_KANBAN_KEY_FILE); only title and description are kept
async function dupFromTicket(id, ticket) {
  const n = Number(String(ticket || '').replace(/^#/, ''));
  if (!Number.isInteger(n) || n <= 0) return { ok: false, why: 'dupTicket is a ticket number' };
  const key = readFileSync(env.FAUCET_KANBAN_KEY_FILE || `${env.HOME}/.config/blwp/kanban-key`, 'utf8').trim();
  const r = await fetch(`${env.FAUCET_KANBAN_URL || 'http://127.0.0.1:18850'}/api/tasks/${n}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) });
  if (r.status !== 200) return { ok: false, why: `ticket #${n} could not be read (${r.status})` };
  const t = await r.json();
  return FEEDBACK.dupSnapshot(id, { id: t.id, title: t.title, description: t.description }, { nowMs: Date.now() });
}
const WANTS = new Map();
/** A SEASON 2 APPROVAL the plan fits: the report store approves the season's amount (outside Season 1's weekly budget), the season records it. */
// TWO FILES, ONE DECISION (kanban #3220, state audit SM-21): the approval goes into season2.db first as an intent ('approving', with the plan), then
// the report store approves, then the intent is settled. season2.db busy (the link bot writes it too), full, or the faucet killed: before the report
// moved nothing is decided and the admin's retry runs again; after it the 'approving' row is settled by s2Reconcile below - never an accepted report
// with no Season 2 approval
function s2Approve(r, p, by) {
  S2.intend(r, p, { by, nowMs: Date.now() });
  const out = FEEDBACK.approve(r.id, p.sats, { played: PLAYED.played, excluded: ourKeys(), severity: p.level, by, nowMs: Date.now(),
    rules: { ...RULES, weeklyBudgetSats: Number.MAX_SAFE_INTEGER, mostSats: Math.max(Number(RULES.mostSats) || 20000, p.sats), leastSats: Math.min(Number(RULES.leastSats ?? 100), p.sats) } });
  const season2 = S2.settle(r.id, out.ok);
  return out.ok ? { ...out, season2 } : out;
}
// THE PAIR COMES TOGETHER AGAIN (kanban #3220): read by report, both stores - an accepted (or paid) report's intent becomes its approval; a new one's
// intent is dropped (the row before it back); a rejected or duplicate report's approval, waiting row or intent is taken back. At start, before each
// Season 2 sweep, and before the admin approves, rejects or marks a duplicate (so the refused retry of a half-done step still repairs it).
function s2Reconcile(id) {
  const a = S2.approval(id); const r = a ? FEEDBACK.report(a.report) : null;
  if (!a || !r) return;
  if (r.state === 'rejected' || r.state === 'duplicate') { if (['approved', 'waiting', 'approving'].includes(a.state)) S2.voidApproval(a.report, { why: `the report is ${r.state}`, nowMs: Date.now() }); return; }
  if (a.state === 'approving') S2.settle(a.report, r.state === 'accepted' || r.state === 'paid');
}
function s2ReconcileAll() { for (const st of ['approving', 'approved', 'waiting']) for (const a of S2.approvals({ state: st })) s2Reconcile(a.report); }
if (S2) { try { s2ReconcileAll(); } catch (e) { console.error(`${new Date().toISOString()} season 2 reconcile at start: ${e.message}`); } }
// THE WAITING REPORTS, ONCE SEASON 2 RUNS (kanban #2623): oldest first, the links read live, by the Season 2 rules; one the pot cannot take waits on
if (S2) setInterval(() => { if (!S2_STARTED() || !bountyOn()) return;
  oneAdmin(async () => {
    s2ReconcileAll();   // kanban #3220
    for (const a of S2.approvals({ state: 'waiting' })) {
      const r = FEEDBACK.report(a.report);
      if (!r || r.state !== 'new') continue;
      if (endedFor(r)) continue;   // kanban #3895: received after the bug bounty ended - never approved for money
      await S2.verify(r.pubkey, S2_VERIFY, { cause: 'season2-start', nowMs: Date.now });   // kanban #2876: a node report too
      const p = S2.plan(r, { level: a.level, codeOnly: a.codeOnly, followUp: a.followUp, played: playedFor(r), nowMs: Date.now() });
      if (!p.ok) continue;
      if (p.waits || p.noBounty) { if (p.waits && p.season !== a.season) S2.wait(r, p, { by: 'season2', nowMs: Date.now() }); continue; }   // a Season 2 waiter keeps waiting (#2787: Season 2 keeps its rule)
      const out = s2Approve(r, p, 'season2');
      console.log(`${new Date().toISOString()} season 2: ${r.label || r.id.slice(0, 12)} ${out.ok ? `approved ${p.sats} sat` : `not approved: ${out.why}`}`);
    }
  }).catch(() => {});
}, Number(env.FAUCET_BOUNTY_S2_SWEEP_MS || 60000)).unref();
const ORIGIN_OK = /^https:\/\/([a-z0-9-]+\.)?(testnet(-stage)?\.bitcoin-?arena\.io|bitcoin-arena-site\.pages\.dev)$/;   // testnet-stage: the bounty's stage (kanban #1342)
const handler = (req, res) => {
  const origin = String(req.headers.origin || '');
  try { new URL(req.url, 'http://x'); } catch { res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(JSON.stringify({ ok: false, why: 'not a request target' })); }
  // THE TWO DOORS A NODE'S OWN OWNER PAGE WRITES TO (kanban #1342 node feedback): signed, rate-limited reports and their screenshots, from any origin;
  // every other door only from the Arena's own hosts
  const writePath = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '');
  const anyOrigin = (writePath === '/feedback' || writePath === '/feedback/screenshot') && origin;
  const cors = ORIGIN_OK.test(origin) || anyOrigin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {};
  const path = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '');
  // kanban #3895: a report taken after the bug bounty ended is answered noReward, so the form's thanks says no reward comes
  const send = (status, body) => { if (path === '/feedback' && body && body.ok === true && bountyOver()) body = { ...body, noReward: true };
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors }); res.end(JSON.stringify(body)); };
  // A TABLE WITH SOMEBODY AT IT (kanban #926): said by the page, read by the test opponent
  if (path === '/opponent' || path === '/faucet/opponent') {
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' }); return res.end(); }
    if (req.method === 'GET') return send(200, { ok: true, wants: opponentWants(WANTS, Date.now()) });
    if (req.method !== 'POST') return send(405, { ok: false, why: 'GET or POST' });
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });   // kanban #2087: a signed tap is ~260 bytes more
    req.on('end', () => { try { const b = JSON.parse(raw || '{}'); send(200, opponentWant(WANTS, b.round, Date.now(), b.tap || null, ipKey(ipOf(req)) || 'none')); /* one caller, at most two tables (kanban #1535) */ } catch { send(400, { ok: false, why: 'not JSON' }); } });
    return undefined;
  }
  if (path === '/refill') {
    if (req.method !== 'POST') return send(405, { ok: false, why: 'POST' });
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
    req.on('end', async () => {
      try {
        const b = JSON.parse(raw || '{}'), want = readFileSync(env.FAUCET_REFILL_TOKEN_FILE, 'utf8').trim(), got = Buffer.from(String(b.token || ''));
        // AN EMPTY TOKEN FILE IS NO TOKEN (kanban #4870, pre-release audit K-13): '' equalled a request with no token at all and the refill paid
        if (!want || got.length !== want.length || !timingSafeEqual(got, Buffer.from(want))) return send(403, { ok: false, why: 'no' });
        if (!/^lntb[0-9a-z]{20,1500}$/.test(String(b.invoice || ''))) return send(200, { ok: false, why: 'that is not a testnet invoice' });
        const read = await decodeAny(b.invoice);
        if (!read.ok) return send(200, { ok: false, why: 'that invoice cannot be read' });
        const inv = JSON.parse(read.out);
        if (wholeSatsOf(inv) === null) return send(200, { ok: false, why: 'the invoice must be for whole sats' });   // kanban #2857
        const book = readBook(), d = refillDecide({ invoiceSats: wholeSatsOf(inv), nowMs: Date.now() }, book);
        if (!d.ok) return send(200, d);
        // BOOKED PENDING BEFORE ANY PAYINVOICE (kanban #2130, a44 refute of #1627 at the second door): the refill's row was booked plain and only an
        // in-memory 120 s timer took a failed one out - a faucet killed inside payinvoice (or before that timer ran) kept a refill that never moved a
        // sat counted toward REFILL_DAY_CAP_SATS all day (#1391). The row is now pending with every payer that may be asked, as a player's grant
        // (#1627): SUCCEEDED clears it, IN_FLIGHT or a timeout narrows it to the payers asked, and the payment sweep removes it once every one of them
        // answers NONE/FAILED (after a restart too). refillDecide still counts pending rows, so the cap never pays one twice
        const hash = inv.payment_hash;
        // THE SAME INVOICE AGAIN (kanban #2375, a44 refute 6 s2 of #2130): a refill whose invoice was already asked - paid, pending or still paying
        // here - is refused before any row or payinvoice. A retry of a paid invoice failed at every payer and the failure path removed EVERY row with
        // that hash, the SUCCEEDED one too, so "refill, re-post the invoice" drained past REFILL_DAY_CAP_SATS; a concurrent retry also took the first
        // request's pending row and cleared its GRANTING mark. The check and the push below run in one synchronous step after the last await
        book.refills = book.refills || [];
        if (GRANTING.has(hash) || book.refills.some((r) => r.hash === hash)) return send(200, { ok: false, why: 'that invoice was already asked' });
        // ONLY ITS OWN ROW (kanban #2375): each row carries its own id; every later change finds the row by that id, never by the hash alone
        const id = randomBytes(8).toString('hex'), mineOf = (bk) => (bk.refills || []).find((r) => r.id === id && r.pending);
        book.refills.push({ id, sats: d.sats, atMs: Date.now(), hash, pending: true, payers: PAYERS.map((_, i) => i), payerIds: PAYERS.map(payerId) }); saveBook(book);   // kanban #3810
        GRANTING.add(hash);
        try {
          const askedPayers = [], askedIds = [], failedFor = [];
          let unclear = false;
          for (const payer of PAYERS) {
            const paid = await lncli(payer, ['payinvoice', '--force', '--timeout=60s', '--fee_limit=20', b.invoice], 15000);
            askedPayers.push(PAYERS.indexOf(payer)); askedIds.push(payerId(payer));   // kanban #3810: by its own entry too
            const paidSays = lnStatus(paid.out);   // kanban #2416: the status line, never a node's alias
            if (paidSays === 'SUCCEEDED' || (paid.timedOut && paidSays !== 'FAILED')) {   // kanban #2206: an IN_FLIGHT update before FAILED, or an exit without SUCCEEDED, is no top-up
              const b2 = readBook(), mine = mineOf(b2);
              if (mine && paidSays === 'SUCCEEDED') { delete mine.pending; delete mine.payers; delete mine.payerIds; saveBook(b2); }
              else if (mine) { mine.payers = [...askedPayers]; mine.payerIds = [...askedIds]; saveBook(b2); }
              console.log(`${new Date().toISOString()} refill ${d.sats} sat: ${hash.slice(0, 16)}`); return send(200, { ok: true, sats: d.sats });
            }
            // "already paid" / "in transition" is no proof that nothing moved (kanban #2375): the row stays for the sweep to decide
            if (/already paid|in transition|already exists/i.test(`${paid.err} ${paid.out}`)) unclear = true;
            // FAILED, AND SAID SO IN TIME (kanban #4078, state audit sm1-faucet-41; grantPay's #2187 rule): only lnd's FAILED is final. An lncli that
            // printed IN_FLIGHT and then exited with an error (its stream to lnd broke: lnd restarting, the connection reset) left the HTLC out - the
            // payment settles later from lnd's control tower, so its row must stay pending for the sweep (trackpayment) to decide
            failedFor.push(!paid.timedOut && lnStatus(paid.out) === 'FAILED');
          }
          const after = readBook();
          // kanban #4078: the row is removed only when every payer asked said FAILED; otherwise it stays pending, narrowed to the payers asked
          if (!(askedPayers.length > 0 && failedFor.length === askedPayers.length && failedFor.every(Boolean))) unclear = true;
          if (unclear) { const mine = mineOf(after); if (mine) { mine.payers = [...askedPayers]; mine.payerIds = [...askedIds]; saveBook(after); } }
          else { after.refills = (after.refills || []).filter((r) => !(r.id === id && r.pending)); saveBook(after); }
        } finally { GRANTING.delete(hash); }
        send(200, { ok: false, why: 'could not pay just now' });
      } catch { send(400, { ok: false, why: 'not JSON' }); }
    });
    return undefined;
  }
  // THE REVIEW LIST (kanban #1342 section 4): the admin code on every ask; reads and one action at a time
  if (path.startsWith('/feedback/admin/')) {
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type, x-arena-admin', 'access-control-max-age': '86400' }); return res.end(); }
    if (!FEEDBACK) return send(503, { ok: false, why: 'reports are not kept here' });
    // A WRONG ADMIN CODE IS COUNTED (kanban #3243, audit r10): tries were unlimited, so the code could be guessed as fast as asked. A caller
    // (its address; none named: one shared key) gets ADMIN_TRIES_PER_CALLER wrong codes in ADMIN_TRY_WINDOW_MS, all callers together
    // ADMIN_TRIES_ALL; past either the admin answers 429 until the window ends - also to the right code, so a guess learns nothing
    const who = `admin:${(typeof ipKey === 'function' ? ipKey(ipOf(req)) : ipOf(req)) || 'unnamed'}`, now0 = Date.now();
    for (const [k, v] of ADMIN_FAILS) if (now0 - v.since > ADMIN_TRY_WINDOW_MS) ADMIN_FAILS.delete(k);
    const mine = ADMIN_FAILS.get(who), all = ADMIN_FAILS.get('admin:*');
    // kanban #3823 (audit r40): the networks the caller is in (IPv6 /48 and /32, IPv4 /24, ipNetsOf) count wrong codes too - every fresh /64
    // of one /48 was a caller with no wrong code, so past the all-callers limit a stranger kept one checked guess per /64 without end
    const nets = (typeof ipNetsOf === 'function' ? ipNetsOf(who.slice(6)) : []).map((n) => `admin:net:${n}`);
    const netGuessed = nets.some((k) => (ADMIN_FAILS.get(k) || { n: 0 }).n > 0) && !ADMIN_GOOD.has(who);
    // kanban #3263 (audit r22): the all-callers count locks only callers that guessed wrong themselves - a caller with no wrong code (the
    // owner) is never locked out by strangers; an IPv6 /64 is one caller (ipKey). #3823: a caller whose network guessed wrong is locked too,
    // unless that /64 showed the right code before (ADMIN_GOOD); a caller from another network with no wrong code still gets in
    if ((mine && mine.n >= ADMIN_TRIES_PER_CALLER) || (all && all.n >= ADMIN_TRIES_ALL && ((mine && mine.n > 0) || netGuessed))) return send(429, { ok: false, why: 'too many wrong admin codes - try again later' });
    if (!isAdmin(req)) {
      for (const k of [who, 'admin:*', ...nets]) { const v = ADMIN_FAILS.get(k) || { n: 0, since: now0 }; v.n++; ADMIN_FAILS.set(k, v); }
      // kanban #3823: bounded - the oldest caller/network counts go first, never the all-callers count
      for (const k of ADMIN_FAILS.keys()) { if (ADMIN_FAILS.size <= ADMIN_FAILS_MOST) break; if (k !== 'admin:*') ADMIN_FAILS.delete(k); }
      return send(403, { ok: false, why: 'not the admin code' });
    }
    ADMIN_GOOD.delete(who); ADMIN_GOOD.add(who); if (ADMIN_GOOD.size > 1000) ADMIN_GOOD.delete(ADMIN_GOOD.values().next().value);   // kanban #3823
    const q = new URL(req.url, 'http://x').searchParams;
    const withReward = (r, ours) => { const w = FEEDBACK.rewards({ pubkey: r.pubkey }).find((x) => x.report === r.id);
      return { ...r, lnAddress: FEEDBACK.addressOf(r.id), ours: ours.has(r.pubkey), played: PLAYED.played(r.pubkey), rounds: PLAYED.history ? PLAYED.history(r.pubkey) : null, nodeBounty: FEEDBACK.nodeBountyFor(r), season2: S2 ? { approval: S2.approval(r.id), links: S2.links(r.pubkey), flags: S2.flagsOf(r.pubkey, { nowMs: Date.now() }) } : null, realUser: S2 && S2.realUserOf ? S2.realUserOf(r.pubkey) : null, playedMark: S2 && S2.playedMarkOf ? S2.playedMarkOf(r.id) : null, reward: w ? { ...w, lnurl: w.state === 'paid' ? null : FEEDBACK.lnurlOf(w.k1, { base: PUBLIC_BASE }), page: `${PUBLIC_BASE}/lnurlw/${w.k1}` } : null }; };
    if (path === '/feedback/admin/list' && req.method === 'GET') {
      PLAYED.fresh().catch(() => 0).then(() => { const ours = ourKeys();
        send(200, { ok: true, reports: FEEDBACK.list({ state: q.get('state'), type: q.get('type'), game: q.get('game'), pubkey: q.get('pubkey'), source: q.get('source') }).map((r) => withReward(r, ours))
          // kanban #2904: lite=1 leaves each report's client debug out (1.7 of the list's 2.1 MB); the report view reads it with the report
          .map((r) => (q.get('lite') === '1' && r.debug ? { ...r, debug: null, debugChars: String(r.debug).length } : r)), budget: { ...FEEDBACK.budget({ rules: RULES, nowMs: Date.now() }), network: BOUNTY_NETWORK },   // the payout network, for the admin's wording (kanban #1450)
          // THE SATS EACH LEVEL PAYS (the owner 2026-11-10: "Da muss er auch die sats automatisch ausfüllen die wir definiert haben"): the review form fills them in
          levels: [...REWARD_LEVELS.map((l) => ({ level: l.level, sats: l.sats })), { level: 'node', sats: NODE_BOUNTY_BASE_SATS }] }); });
      return undefined;
    }
    // A NODE REPORT'S BOUNTY CHECKLIST (kanban #1342): the node and the reporter's key read live from the seats, for the review list (admin code, any origin)
    { const m = /^\/feedback\/admin\/node-check\/([0-9a-f]{64})$/.exec(path);
      if (m && req.method === 'GET') {
        const r = FEEDBACK.report(m[1]);
        if (!r || r.source !== 'node' || !r.node) return send(200, { ok: false, why: 'not a node report naming its node' });
        const k = `${r.node}:${r.pubkey}`, kept = NODE_CHECKS.get(k);
        if (kept && Date.now() - kept.at < 600000) return send(200, { ...kept.answer, keptMs: Date.now() - kept.at });
        return nodeCheckNow(r.node, r.pubkey).then((answer) => { NODE_CHECKS.set(k, { at: Date.now(), answer }); send(200, answer); }, (e) => send(502, { ok: false, why: String(e.message || e).slice(0, 160) }));
      } }
    { const m = /^\/feedback\/admin\/report\/([0-9a-f]{64})$/.exec(path);
      if (m && req.method === 'GET') {
        const r = FEEDBACK.report(m[1]); if (!r) return send(404, { ok: false, why: 'no such report' });
        PLAYED.fresh().catch(() => 0).then(() => { const ours = ourKeys();
          send(200, { ok: true, report: withReward(r, ours), moves: FEEDBACK.moves(r.id), earlier: FEEDBACK.list({ pubkey: r.pubkey }).filter((x) => x.id !== r.id) }); });
        return undefined;
      } }
    { const m = /^\/feedback\/admin\/screenshot\/([0-9a-f]{64})$/.exec(path);
      if (m && req.method === 'GET') { const f = shotFile(m[1]); if (!f) return send(404, { ok: false, why: 'no such screenshot' });
        res.writeHead(200, { 'content-type': f.endsWith('.png') ? 'image/png' : f.endsWith('.webp') ? 'image/webp' : 'image/jpeg', 'cache-control': 'private, no-store', ...cors });
        return res.end(readFileSync(f)); } }
    if (S2 && path === '/feedback/admin/season' && req.method === 'GET') {
      const season = Number(q.get('season')) || S2.seasonNow(Date.now());
      return send(200, { ok: true, s1EndMs: Number.isFinite(S1_END_MS) ? S1_END_MS : null, pot: S2.pot(season), approvals: S2.approvals({ season }), waiting: S2.approvals({ state: 'waiting' }), verifiers: Object.keys(S2_VERIFY) });
    }
    if (path === '/feedback/admin/export.csv' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="arena-feedback.csv"', 'cache-control': 'no-store', ...cors });
      return res.end(FEEDBACK.csv());
    }
    if (path === '/feedback/admin/act' && req.method === 'POST') {
      let raw = ''; req.setEncoding('utf8');
      req.on('data', (c) => { raw += c; if (raw.length > 8192) req.destroy(); });
      req.on('end', () => oneAdmin(async () => {
        let b; try { b = JSON.parse(raw || '{}'); } catch { return send(400, { ok: false, why: 'not JSON' }); }
        const by = 'admin';
        if ((b.action === 'approve' || b.action === 'reward') && !bountyOn()) return send(403, { ok: false, why: 'rewards are off until the owner turns them on: reject, duplicate and notes still work' });
        // kanban #3895: a report received after the bug bounty ended is never approved for money and gets no reward link; one received before keeps its rules
        if (b.action === 'approve' || b.action === 'reward') { const r0 = FEEDBACK.report(b.id);
          if (endedFor(r0)) { if (b.action === 'approve' && r0.state === 'new') FEEDBACK.remark(r0.id, BOUNTY_ENDED_WHY, { by, nowMs: Date.now() }); return send(200, { ok: false, bountyEnded: true, why: BOUNTY_ENDED_WHY }); } }
        if (b.action === 'approve') {
          await PLAYED.fresh().catch(() => 0);
          // A NODE BOUNTY ONLY ON ITS CHECKLIST (kanban #1342): the node's census, 1 day online in the last 7, committees and signed rounds, outside the team - read now
          // (the owner key is no condition since the owner 2026-11-10: "npub muss nicht sein"; the answer's `owner` tells the reviewer)
          if (String(b.severity || '').toLowerCase() === 'node') {
            const r = FEEDBACK.report(b.id);
            if (!r || !r.node) return send(200, { ok: false, why: 'a node bounty is for a node report naming its node' });
            const chk = await nodeCheckNow(r.node, r.pubkey).catch((e) => ({ ok: false, why: e.message }));
            // NOT TO A KEY THE NODE SAYS IS NOT ITS OWNER (audit 7, kanban #1429): with no owner named the npub stays no condition (the owner 2026-11-10)
            if (chk.ok && chk.owner && chk.owner.other) return send(200, { ok: false, why: 'the node names another owner: its bounty goes to that owner\'s report', checks: chk.checks, owner: chk.owner });
            if (!chk.ok || !chk.passes) return send(200, { ok: false, why: `the node checklist does not pass: ${(chk.checks || []).filter((c) => !c.ok).map((c) => `${c.label} (${c.says})`).join('; ') || chk.why}`, checks: chk.checks || null });
          }
          // SEASON 2 (kanban #2623): the amount is the season's rule, not the admin's - the level (or a follow-up) halved for a code-only finding, the
          // community bonus from the reporter's links read live now, held to the season's pot (past it the report waits for the next season, still new)
          if (b.season2 === true) {
            if (!S2) return send(503, { ok: false, why: 'Season 2 is not kept here' });
            if (!S2_STARTED()) return send(200, { ok: false, why: `Season 2 starts ${S2_START_DAY}` });
            s2Reconcile(b.id);   // kanban #3220: a half-done earlier approval is settled first
            const r = FEEDBACK.report(b.id);
            if (!r) return send(200, { ok: false, why: 'no such report' });
            if (r.state !== 'new') return send(200, { ok: false, why: `a ${r.state} report is not approved for money` });
            const level = String(b.severity || '').toLowerCase();
            await S2.verify(r.pubkey, S2_VERIFY, { cause: 'approve', nowMs: Date.now });   // kanban #2876: a node report too - its bounty needs a proven human now
            await PLAYED.fresh().catch(() => 0);   // kanban #2784: the full level only for a reporter who played a round (and is proven human)
            const p = S2.plan(r, { level, codeOnly: b.codeOnly === true, followUp: b.followUp === true, played: playedFor(r), nowMs: Date.now() });
            if (!p.ok) return send(200, p);
            // kanban #2787: from Season 3 on a used-up pot is no bounty - nothing waits; a line on the report's log says why
            if (p.noBounty) { FEEDBACK.remark(r.id, p.why, { by, nowMs: Date.now() }); return send(200, { ok: false, noBounty: true, why: p.why, pot: p.pot }); }
            if (p.waits) return send(200, { ok: false, waits: true, why: `Season ${p.season}'s pot has ${p.pot.leftSats} sat left and this report is ${p.sats}: it waits for the next season`, season2: S2.wait(r, p, { by, nowMs: Date.now() }) });
            return send(200, s2Approve(r, p, by));
          }
          // A CRITICAL BUG ABOVE THE BANDS IS THE OWNER'S OWN CALL: critical: true lifts mostSats to the amount for this one approval
          const rules = b.critical === true ? { ...RULES, mostSats: Math.max(Number(b.amountSats) || 0, RULES.mostSats || 0) } : RULES;
          // RECEIVED AFTER WEEK 1 ENDED (kanban #2639, the owner 2026-11-13 20:37:31Z: "Alles was nun reinkommt ist automatisch week 2"): never approved in
          // Week 1, whatever its budget says - it takes the overflow path below
          const late0 = FEEDBACK.report(b.id);
          const late = !!(S2 && Number.isFinite(S1_END_MS) && late0 && late0.state === 'new' && late0.receivedMs >= S1_END_MS);
          const s1 = late ? { ok: false, why: 'received after Season 1 ended' } : FEEDBACK.approve(b.id, b.amountSats, { played: PLAYED.played, excluded: ourKeys(), rules, severity: b.severity || null, by, nowMs: Date.now() });
          // PAST THE WEEK 1 BUDGET THE REPORT MOVES TO WEEK 2 (the owner 2026-11-13 ~17:55Z): kept waiting, a note on its log, approved by the Week 2
          // rules once Week 2 runs; a report that fits stays Week 1 as before
          if (late || (!s1.ok && S2 && /this week's budget/.test(String(s1.why || '')))) {
            const r = FEEDBACK.report(b.id);
            const level = String(b.severity || '').toLowerCase() || S2_LEVEL_BY_SATS[Number(b.amountSats)] || '';
            const p = r ? S2.plan(r, { level, codeOnly: b.codeOnly === true, followUp: b.followUp === true, played: playedFor(r), nowMs: Date.now() }) : { ok: false };
            if (!p.ok) return send(200, s1);
            const waiting = S2.wait(r, p, { by, nowMs: Date.now() });
            FEEDBACK.remark(r.id, late ? 'received after Season 1 ended: Season 2 rules' : `moved to Season 2: the Season 1 budget is used up; approved by the Season 2 rules${S2_START_DAY ? ` once Season 2 starts (${S2_START_DAY})` : ''}`, { by, nowMs: Date.now() });
            return send(200, { ok: true, movedToSeason2: true, why: s1.why, season2: waiting });
          }
          return send(200, s1);
        }
        // kanban #2904: a rejection or a duplicate takes the Season 2 approval back in the same step (the report's amount is cleared by the move)
        // kanban #3220: s2Reconcile first - a rejection whose voidApproval failed before is taken back now, even though the move itself is refused again
        const voidS2 = (out, why) => { if (out.ok && S2 && S2.voidApproval) out.approvalVoided = S2.voidApproval(b.id, { why, nowMs: Date.now() }); return out; };
        if (S2 && (b.action === 'reject' || b.action === 'duplicate')) s2Reconcile(b.id);
        // A DUPLICATE OF A KNOWN TICKET (kanban #2745): with dupTicket, the ticket's title and description go behind a secret link for the reporter
        if (b.action === 'reject') { const out = voidS2(FEEDBACK.move(b.id, 'rejected', { reason: b.reason, by, nowMs: Date.now() }), 'the report was rejected');
          if (!out.ok || b.dupTicket == null) return send(200, out);
          return dupFromTicket(b.id, b.dupTicket).then((d) => send(200, { ...out, dupLink: d }), () => send(200, { ...out, dupLink: { ok: false, why: 'the ticket could not be read' } })); }
        if (b.action === 'dup-link') return dupFromTicket(b.id, b.ticket).then((d) => send(200, d), () => send(200, { ok: false, why: 'the ticket could not be read' }));
        if (b.action === 'duplicate') return send(200, voidS2(FEEDBACK.move(b.id, 'duplicate', { duplicateOf: b.of, by, nowMs: Date.now() }), 'the report is a duplicate'));
        const rewardAct = (b, by, capSats) => { const w = FEEDBACK.createReward(b.id, { network: BOUNTY_NETWORK, comment: b.comment ?? null, by, capSats, nowMs: Date.now() });
          if (!w.ok) return send(200, w);
          const lnurl = FEEDBACK.lnurlOf(w.reward.k1, { base: PUBLIC_BASE });
          // STRAIGHT TO THE REPORT'S LIGHTNING ADDRESS, WITH THE COMMENT (kanban #1474): when it names one and the admin did not ask for the link only; the
          // withdraw link stays the fallback (a wallet that gives no invoice, a failed route) and is answered too
          if (b.payTo === 'link' || !FEEDBACK.addressOf(b.id) || w.reward.state !== 'open') return send(200, { ...w, lnurl, address: FEEDBACK.addressOf(b.id) });
          if (!BOUNTY_PAYER || !bountyOn()) return send(200, { ...w, lnurl, paid: { ok: false, why: 'rewards are off' } });
          const k1 = w.reward.k1;
          if (BOUNTY_CLAIMING.has(k1)) return send(200, { ...w, lnurl, paid: { ok: false, why: 'this reward is being paid' } });
          BOUNTY_CLAIMING.add(k1);
          return oneBounty(async () => FEEDBACK.payToAddress(k1, { invoiceFor: (a, sats, c) => lnAddressInvoice(a, sats, c), decode: bountyDecode, pay: bountyPay, network: BOUNTY_NETWORK, payer: await bountyPayerId(), deferPay: true, nowMs: Date.now() }))
            .then((r) => (r && typeof r.pay === 'function' ? r.pay() : r))   // kanban #3942: payinvoice after the queue
            .then((paid) => { if (paid && paid.ok) BOUNTY_FAILED_AT.delete(k1); return paid; })
            .finally(() => BOUNTY_CLAIMING.delete(k1))
            .then((paid) => send(200, { ...w, reward: paid.reward || w.reward, lnurl: paid.ok ? null : lnurl, paid }), (e) => send(200, { ...w, lnurl, paid: { ok: false, why: e.message } })); }
        // A SEASON 2 REWARD PAYS WHAT IS PAYABLE NOW (kanban #2756, #1489 r7-faucet-3; the owner 2026-11-14, #2641): the reporter's links read again
        // and S2.payable's amount - a community bonus lost since the approval is not paid - caps the link and the address payout
        if (b.action === 'reward') return (async () => {
          let capSats = null;
          const rep = S2 ? FEEDBACK.report(b.id) : null;
          { const r0 = FEEDBACK.report(b.id); if (r0 && (r0.state === 'rejected' || r0.state === 'duplicate')) return send(200, { ok: false, why: `a ${r0.state} report gets no reward` }); }   // kanban #2904
          if (rep && S2.approval && S2.approval(rep.id)) { await S2.verify(rep.pubkey, S2_VERIFY, { cause: 'payout', nowMs: Date.now }); const p = S2.payable(rep.id, { nowMs: Date.now() }); if (p && p.ok) capSats = p.payableSats; }
          return rewardAct(b, by, capSats);
        })().catch((e) => send(200, { ok: false, why: e.message }));
        // WITHDRAW AN OPEN REWARD LINK (kanban #2786): open -> void, its LNURL refuses; a paid or paying link stays
        if (b.action === 'void-reward') return send(200, FEEDBACK.voidReward(b.id, { why: b.why ?? null, by, nowMs: Date.now() }));
        if (b.action === 'note') return send(200, FEEDBACK.note(b.id, { ticket: b.ticket, severity: b.severity, by, nowMs: Date.now() }));
        // kanban #2875: the owner's "real user" mark on the report's key (or a named key), set or cleared; no payout share changes with it
        // kanban #2875: the owner's "played" mark on one report - the Season 2 amount then counts it as played
        if (b.action === 'played-mark' || b.action === 'played-mark-clear') {
          if (!S2 || !S2.markPlayed) return send(503, { ok: false, why: 'no Season 2 book here' });
          if (!FEEDBACK.report(b.id)) return send(404, { ok: false, why: 'no such report' });
          return send(200, b.action === 'played-mark' ? S2.markPlayed(b.id, { by, nowMs: Date.now() }) : S2.clearPlayed(b.id, { by, nowMs: Date.now() }));
        }
        if (b.action === 'real-user' || b.action === 'real-user-clear') {
          if (!S2 || !S2.markRealUser) return send(503, { ok: false, why: 'no Season 2 book here' });
          const key = b.pubkey ? String(b.pubkey).toLowerCase() : (FEEDBACK.report(b.id) || {}).pubkey;
          if (!key) return send(404, { ok: false, why: 'no such report' });
          return send(200, b.action === 'real-user' ? S2.markRealUser(key, { name: b.name, note: b.note, by, nowMs: Date.now() }) : S2.clearRealUser(key, { by, nowMs: Date.now() }));
        }

        // SEASON 2 (kanban #2623): read a reporter's links live; before paying, the amount with the bonus read again; the draw's entries, read again
        if (S2 && b.action === 'verify') { const r = b.id ? FEEDBACK.report(b.id) : null; const k = r ? r.pubkey : String(b.pubkey || '');
          if (!/^[0-9a-f]{64}$/.test(k)) return send(200, { ok: false, why: 'no such report or key' });
          const flags = await S2.verify(k, S2_VERIFY, { cause: 'admin', nowMs: Date.now }); return send(200, { ok: true, flags, links: S2.links(k) }); }
        if (S2 && b.action === 'payable') { const r = FEEDBACK.report(b.id); if (!r) return send(200, { ok: false, why: 'no such report' });
          await S2.verify(r.pubkey, S2_VERIFY, { cause: 'payout', nowMs: Date.now }); return send(200, S2.payable(r.id, { nowMs: Date.now() })); }
        if (S2 && b.action === 'draw-entries') { const season = Number(b.season) || S2.seasonNow(Date.now());
          for (const k of S2.keysOfSeason(season)) await S2.verify(k, S2_KEY_PLATFORMS(['telegram', 'discord']), { cause: 'draw', nowMs: Date.now });
          return send(200, { ok: true, season, entries: S2.drawEntries(season, { nowMs: Date.now() }) }); }
        return send(400, { ok: false, why: 'an action is approve, reject, duplicate, reward or note' });
      }).catch(() => send(500, { ok: false, why: 'try again' })));
      return undefined;
    }
    return send(404, { ok: false, why: 'no such admin door' });
  }
  // A REWARD'S LNURL-WITHDRAW (kanban #1342, LUD-03): the request, then the callback that pays the wallet's invoice once - checked and claimed
  // open->paying in oneBounty() (#2023), paid outside it (#3942, audit faucet a9-1-1) so a cancelled hold invoice never holds other claims or admin payouts
  { const m = /^\/lnurlw\/([0-9a-f]{64})(\/callback)?$/.exec(path);
    if (m) {
      if (!FEEDBACK || !BOUNTY_PAYER || !bountyOn()) return send(503, { status: 'ERROR', reason: 'rewards are off' });
      if (!m[2]) return send(200, FEEDBACK.withdrawRequest(m[1], { base: PUBLIC_BASE, network: BOUNTY_NETWORK }));
      const k1 = m[1];
      const q = new URL(req.url, 'http://x').searchParams;
      if (q.get('k1') !== k1) return send(200, { status: 'ERROR', reason: 'k1 does not match the link' });
      if (BOUNTY_CLAIMING.has(k1)) return send(200, { status: 'ERROR', reason: 'this reward is being paid' });
      const failedAt = BOUNTY_FAILED_AT.get(k1);
      if (failedAt != null) {
        if (BOUNTY_FAIL_COOLDOWN_MS > 0 && Date.now() - failedAt < BOUNTY_FAIL_COOLDOWN_MS) {
          return send(200, { status: 'ERROR', reason: 'the last payment failed: try again in a minute' });
        }
        BOUNTY_FAILED_AT.delete(k1);
      }
      BOUNTY_CLAIMING.add(k1);
      return oneBounty(async () => FEEDBACK.claim(k1, q.get('pr') || '', { decode: bountyDecode, pay: bountyPay, network: BOUNTY_NETWORK, payer: await bountyPayerId(), deferPay: true, onFailed: () => recordBountyFail(k1), nowMs: Date.now() }))
        .then((r) => (r && typeof r.pay === 'function' ? r.pay() : r))   // kanban #3942: payinvoice after the queue
        .then((r) => { if (r && r.status === 'OK') BOUNTY_FAILED_AT.delete(k1); return r; })
        .finally(() => BOUNTY_CLAIMING.delete(k1))
        .then((r) => send(200, r), () => send(200, { status: 'ERROR', reason: 'try again in a minute' }));
    } }
  // A SCREENSHOT FOR A REPORT (the owner 2026-11-07): the raw image, before the report is signed; answers its SHA-256, which the report then names
  if (path === '/feedback/screenshot') {
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' }); return res.end(); }
    if (req.method !== 'POST') return send(405, { ok: false, why: 'POST' });
    if (!FEEDBACK || !SHOTS) return send(503, { ok: false, why: 'screenshots are not kept here' });
    const ip = ipKey(ipOf(req)), day = Math.floor(Date.now() / DAY_MS);
    shotTallyDay(day);
    if (ip && (SHOT_TALLY.ip.get(ip) || 0) >= SHOTS_PER_IP_PER_DAY) return send(429, { ok: false, why: 'this address sent all the screenshots it can today' });
    const nets = ipNetsOf(ip);
    let seenNet = false;   // kanban #3950 with #3962's tallies: a network (or an address with none) that sent a screenshot today
    for (const net of nets) { const t = SHOT_TALLY.net.get(net); if (t && t.n > 0) seenNet = true; if (t && (t.bytes >= SHOT_DAY_BYTES / SHOT_NET_SHARE || t.n >= SHOT_DAY_UPLOADS / SHOT_NET_SHARE))
      return send(429, { ok: false, why: 'this network sent all the screenshots it can today' }); }
    if (!nets.length && ip && (SHOT_TALLY.ip.get(ip) || 0) > 0) seenNet = true;
    if (SHOT_TALLY.bytes >= SHOT_DAY_BYTES || SHOT_TALLY.n >= SHOT_DAY_UPLOADS) return send(429, { ok: false, why: 'the faucet took all the screenshots it keeps today: send the report without one, or try tomorrow' });
    if (seenNet && SHOT_NEW_NET_RESERVE_BYTES > 0 && SHOT_TALLY.bytes >= SHOT_DAY_BYTES - SHOT_NEW_NET_RESERVE_BYTES)
      return send(429, { ok: false, why: 'the faucet keeps the rest of today\'s screenshots for reporters on other networks: send the report without one, or try tomorrow' });
    { const free = freeBytes(SHOTS); if (free !== null && free < SHOT_FREE_FLOOR_BYTES) return send(507, { ok: false, why: 'the faucet has no room for screenshots just now: send the report without one' }); }
    // THE SLOT IS TAKEN BEFORE THE BODY IS READ (kanban #1676): an upload still open counts against its address and the day's bytes at the most it can
    // write (SHOT_MOST), so uploads opened all at once cannot each pass the checks above; at its end the real size is kept, or the slot given back
    const slot = { ip, day, nets, bytes: SHOT_MOST };
    shotCount(slot, 1);
    let settled = false;
    const release = () => { if (settled) return; settled = true; shotCount(slot, -1); };
    req.on('error', release); req.on('close', () => { if (!req.complete) release(); });
    const parts = []; let size = 0, over = false;
    // TOO BIG: read on and keep nothing, answered 413 at its end; cut only past four times the cap
    req.on('data', (c) => { size += c.length; if (size > SHOT_MOST) { over = true; parts.length = 0; if (size > 4 * SHOT_MOST) { release(); req.destroy(); } return; } parts.push(c); });
    req.on('end', () => {
      if (over) { release(); return send(413, { ok: false, why: `a screenshot is at most ${SHOT_MOST / 1e6} MB` }); }
      const bytes = Buffer.concat(parts), kind = imageKind(bytes);
      if (!kind) { release(); return send(415, { ok: false, why: 'a screenshot is a PNG, JPEG or WebP image' }); }
      const h = createHash('sha256').update(bytes).digest('hex');
      // A FILE UNDER A HASH IS THAT HASH'S IMAGE (kanban #2101): the file was written in place, and an upload whose hash had a file wrote nothing - a
      // faucet killed mid-write left a cut file under the image's name, and every later upload of it was answered kept while the cut bytes stayed for
      // good. Each image is now written to a temp name and renamed to <h>.<kind> (as saveBook does), and a file already there whose bytes do not hash
      // to h is written again; one that does has its mtime refreshed, so the hourly sweep does not take an image that was just uploaded again.
      const had = shotFile(h);
      let intact = false;
      if (had) { try { intact = createHash('sha256').update(readFileSync(had)).digest('hex') === h; } catch { intact = false; } }
      const fresh = !intact;
      try {
        if (fresh) { const to = pathJoin(SHOTS, `${h}.${kind}`), tmp = `${to}.${process.pid}.new`; writeFileSync(tmp, bytes); renameSync(tmp, had && had !== to ? had : to); }
        else { try { const now = new Date(); utimesSync(had, now, now); } catch { /* the sweep's next hour */ } }
      } catch { release(); return send(507, { ok: false, why: 'the faucet has no room for screenshots just now: send the report without one' }); }
      settled = true; shotCount(slot, -1); slot.bytes = fresh ? bytes.length : 0; shotCount(slot, 1);
      dayLimitNote({ k: 'shot', ip, bytes: slot.bytes });   // kanban #2284: the day's screenshot count outlives a restart
      return send(200, { ok: true, sha256: h });
    });
    return undefined;
  }
  // "MY FEEDBACK" (kanban #1342): a NIP-98 sign-in by the reporter's key; the reports' reward links are bearer secrets, so never by pubkey alone
  // THE NODE BOUNTY'S CHECKLIST (kanban #1342, the owner 2026-11-08): read live from the seats' public doors for a node and the reporter's key - public,
  // the same answer the form fills in and the admin approves on; kept 10 min per pair (one read asks every seat for 7 days, ~30 s)
  if (path === '/feedback/node-check' && req.method === 'GET') {
    // as every reward detail: only toward the private page's origin while the bounty is off in public (the owner 2026-11-07)
    if (!(bountyOn() && BOUNTY_ORIGINS.includes(String(req.headers.origin || '')))) return send(200, { ok: true, on: false });
    const q = new URL(req.url, 'http://x').searchParams;
    const node = String(q.get('node') || '').toLowerCase(), npub = String(q.get('npub') || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(node) || (npub && !/^[0-9a-f]{64}$/.test(npub))) return send(400, { ok: false, why: 'GET /feedback/node-check?node=<64 hex>[&npub=<64 hex>]' });
    const k = `${node}:${npub}`, kept = NODE_CHECKS.get(k);
    if (kept && Date.now() - kept.at < 600000) return send(200, { ...kept.answer, keptMs: Date.now() - kept.at });
    // A FRESH CHECK ASKS EVERY SEAT (~136 requests), so (audit 5 #1402): one at a time over all callers, and at most NODE_CHECKS_PER_HOUR per address
    // (an IPv6 address counted per /64) - random npubs missed the cache and multiplied the load onto every seat
    const ip = String(ipOf(req) || '');
    const who = ipKey(ip) || ip;   // an IPv6 address by its /64, :: written out (kanban #1405)
    const mine = (NODE_CHECK_ASKS.get(who) || []).filter((t) => t > Date.now() - 3600000);
    if (mine.length >= NODE_CHECKS_PER_HOUR) return send(429, { ok: false, why: `at most ${NODE_CHECKS_PER_HOUR} node checks an hour from one address: try again later` });
    // A QUEUE, NOT A REFUSAL (kanban #3259, audit r21 faucet-3): one global busy flag answered 429 to everyone while a check ran, so a stranger's
    // back-to-back checks of random keys (one /64 each of a /48) kept every honest check refused. Checks still run one at a time over all
    // callers, but a caller waits its turn (at most NODE_CHECK_QUEUE_MOST waiting), and the same node:npub asked meanwhile shares the one check
    const inFlight = NODE_CHECK_RUNNING.get(k);
    if (!inFlight && NODE_CHECK_WAITING >= NODE_CHECK_QUEUE_MOST) return send(429, { ok: false, why: 'node checks are queued: try again in a minute' });
    // ONE NETWORK HOLDS AT MOST NODE_CHECK_WAIT_PER_NET OF THE QUEUE (kanban #3300): a stranger's nine /64s of one /48 took all 8 places and every
    // honest operator's check was refused 429 again - now his network waits for 2 places, and the rest stay for other callers
    const net = ipNetsOf(who)[0] || who;
    if (!inFlight && (NODE_CHECK_WAIT_BY_NET.get(net) || 0) >= NODE_CHECK_WAIT_PER_NET) return send(429, { ok: false, why: 'node checks from your network are queued: try again in a minute' });
    mine.push(Date.now()); NODE_CHECK_ASKS.set(who, mine); if (NODE_CHECK_ASKS.size > 5000) NODE_CHECK_ASKS.delete(NODE_CHECK_ASKS.keys().next().value);
    const run = inFlight || (() => {
      NODE_CHECK_WAITING++; NODE_CHECK_WAIT_BY_NET.set(net, (NODE_CHECK_WAIT_BY_NET.get(net) || 0) + 1);
      const started = () => { NODE_CHECK_WAITING--; const n = (NODE_CHECK_WAIT_BY_NET.get(net) || 1) - 1; if (n > 0) NODE_CHECK_WAIT_BY_NET.set(net, n); else NODE_CHECK_WAIT_BY_NET.delete(net); };
      const p = NODE_CHECK_CHAIN.then(() => { started(); NODE_CHECK_BUSY = true; return nodeCheckNow(node, npub); })
        .then((answer) => { NODE_CHECKS.set(k, { at: Date.now(), answer }); if (NODE_CHECKS.size > 200) NODE_CHECKS.delete(NODE_CHECKS.keys().next().value); return answer; })
        .finally(() => { NODE_CHECK_BUSY = false; NODE_CHECK_RUNNING.delete(k); });
      NODE_CHECK_CHAIN = p.catch(() => {});
      NODE_CHECK_RUNNING.set(k, p);
      return p;
    })();
    return run.then((answer) => send(200, answer), (e) => send(502, { ok: false, why: `the seats could not be read: ${String(e.message || e).slice(0, 120)}` }));
  }
  // THE REWARD TABLE (kanban #1342, the owner 2026-11-08): the levels the form shows are the ones approve pays from - one source; public, no amounts
  // are promised while the bounty is off (the page shows the table only in its bounty build)
  // THE BOUNTY ADDRESS CHECKED WHILE IT IS TYPED (the owner 2026-11-10: "er sagt mir nicht das test@test.de keine valid lightning addresse ist"): the same
  // check a report's address gets at Send (lnAddressWorks), asked by the dialog - only from the page's own origin, at most 30 an IP in 10 minutes
  if (path === '/feedback/lnaddress' && req.method === 'GET') {
    if (!BOUNTY_ORIGINS.includes(String(req.headers.origin || ''))) return send(200, { ok: false, why: 'not asked from the page' });
    // kanban #1537: counted by the caller's /64 (ipKey, as every other faucet limit) - one IPv6 line held 2^64 addresses of 30 checks each, and
    // each check fetches a URL the caller names; and at most LN_ASKS_MINUTE checks a minute from everyone together, so the faucet is never an
    // unlimited fetcher
    const ip = String(ipKey(ipOf(req)) || ipOf(req) || ''), now = Date.now();   // an IPv6 caller by its /64 (kanban #1511, #1537)
    const seen = (LN_ASKS.get(ip) || []).filter((t) => now - t < 600000); if (seen.length >= 30) return send(200, { ok: false, why: 'too many checks - it is checked again at Send' });
    // NO GLOBAL SLOT FOR WHAT FETCHES NOTHING (kanban #1873, #1905): text that is no address (or names no public host) counts toward the caller's own
    // 30 but is answered before the shared minute - a stranger's 'nothing' took a slot and, from a few dozen addresses, kept the minute full
    const asked = String(new URL(req.url, 'http://x').searchParams.get('a') || '').slice(0, 200), u = lnAddressUrl(asked);
    const counted = () => { seen.push(now); LN_ASKS.delete(ip); LN_ASKS.set(ip, seen); if (LN_ASKS.size > 5000) LN_ASKS.delete(LN_ASKS.keys().next().value); };
    if (!u.ok) { counted(); return send(200, { ok: false, why: u.why }); }
    // the global minute shared with POST /feedback's address checks (kanban #1714)
    if (!addressCheckSlot(now)) return send(200, { ok: false, why: 'too many checks - it is checked again at Send' });
    counted();
    lnAddressWorks(asked).then((w) => send(200, { ok: !!w.ok, why: w.ok ? null : w.why }), (e) => send(200, { ok: false, why: String((e && e.message) || e).slice(0, 120) }));
    return;
  }
  // SEASON 2, THE PUBLIC PART (kanban #2623): the open-issues list (areas and ticket numbers only), the season's pot, and a reporter's own links
  if (path === '/feedback/open-issues' && req.method === 'GET') {
    let o = null; try { o = env.FAUCET_OPEN_ISSUES ? JSON.parse(readFileSync(env.FAUCET_OPEN_ISSUES, 'utf8')) : null; } catch { o = null; }
    return send(200, cleanOpenIssues(o));
  }
  if (S2 && path === '/feedback/season' && req.method === 'GET') { const p = S2.pot(S2.seasonNow(Date.now()));
    // usedUp (kanban #2787): from Season 3 on, a pot that cannot take even the smallest payout (a useful note at 25 %) means no bounty this season
    return send(200, { season: p.season, potSats: p.potSats, usedSats: p.usedSats, paidSats: p.paidSats, owedSats: p.owedSats, leftSats: p.leftSats, drawPrizeSats: p.drawPrizeSats, nodes: p.nodes, nodesMost: p.nodesMost,
      usedUp: p.season >= NO_CARRY_FROM_SEASON && p.leftSats < Math.floor((LEVEL_SATS.useful * BOT_PCT) / 100), nextSeasonMs: seasonEnd(p.season),
      // kanban #2789: this season's reports still waiting for review (a number only), for the stage pot banner from 98 %
      pendingNew: FEEDBACK.countNew(seasonEndMs(p.season - 1, S2_START_MS) ?? 0),
      // kanban #3895: when the bug bounty ends, and whether it has
      bountyEndMs: BOUNTY_END_MS, bountyEnded: bountyOver() }); }
  if (S2 && (path === '/feedback/link' || path === '/feedback/verify')) {
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'authorization', 'access-control-max-age': '86400' }); return res.end(); }
    if (req.method !== 'POST') return send(405, { ok: false, why: 'POST' });
    let ev = null;
    try { const h = String(req.headers.authorization || ''); if (h.startsWith('Nostr ')) ev = JSON.parse(Buffer.from(h.slice(6), 'base64').toString('utf8')); } catch { ev = null; }
    if (!ev) return send(401, { ok: false, why: 'sign in with your key (NIP-98)' });
    // THE BODY BEFORE THE SIGN-IN (kanban #3881, audit #1489 r40 nostr-3): the sign-in is taken only for the body its `payload` tag hashes, and
    // only once, so every door reads its body (at most 4 KiB) first and hands it to the check
    let raw = '', big = false;
    req.on('data', (c) => { if (big) return; raw += c; if (raw.length > 4096) { big = true; req.destroy(); } });
    req.on('end', () => { if (!big) door(); });
    return undefined;
    function door() {
    let who = null, last = null;
    for (const base of S2_BASES) { const m = FEEDBACK.mine(ev, { url: base + path.slice('/feedback'.length), method: 'POST', body: raw, nowMs: Date.now() }); if (m.ok) { who = m.pubkey; break; } last = m; }
    if (!who) return send(401, { ok: false, why: last ? last.why : 'that sign-in does not stand' });
    // LINK CODES PER CALLER AND IN ALL, AN HOUR (kanban #2666, #1489 r2-faucet-1): a key costs nothing, so one caller signing in with a fresh key
    // per request made a code (a row) each - 400 in 1.2 s, none refused. Counted by the caller's ipKey (an IPv6 /64 is one) and for every caller
    if (path === '/feedback/link') { const hour = Math.floor(Date.now() / 3600000), k = ipKey(ipOf(req)) || String(ipOf(req) || '');
      if (S2_LINK_HOUR.hour !== hour) { S2_LINK_HOUR.hour = hour; S2_LINK_HOUR.n = 0; S2_LINK_ASKS.clear(); S2_LINK_NETS.clear(); }
      const mine = S2_LINK_ASKS.get(k) || 0;
      if (mine >= S2_LINK_PER_CALLER_HOUR) return send(429, { ok: false, why: 'too many link codes from this address this hour - try again later' });
      // ONE NETWORK'S SHARE OF THE HOUR (kanban #3366, audit faucet a6-2-2): 30 /64s of one /48 took all 600 codes of the hour, and every real
      // reporter got 429 until the next one. A network (an IPv6 /48, an IPv4 /24) takes at most S2_LINK_PER_NET_HOUR of them
      const net = ipNetsOf(k)[0] || k, ours = S2_LINK_NETS.get(net) || 0;
      if (ours >= S2_LINK_PER_NET_HOUR) return send(429, { ok: false, why: 'too many link codes from your network this hour - try again later' });
      if (S2_LINK_HOUR.n >= S2_LINK_PER_HOUR) return send(429, { ok: false, why: 'too many link codes this hour - try again later' });
      S2_LINK_ASKS.set(k, mine + 1); S2_LINK_NETS.set(net, ours + 1); if (S2_LINK_NETS.size > 5000) S2_LINK_NETS.delete(S2_LINK_NETS.keys().next().value); S2_LINK_HOUR.n += 1; if (S2_LINK_ASKS.size > 5000) S2_LINK_ASKS.delete(S2_LINK_ASKS.keys().next().value);
      const c = S2.makeCode(who, { nowMs: Date.now() }); return send(200, { ...c, links: S2.links(who).map(({ userId, ...l }) => l), flags: S2.flagsOf(who, { nowMs: Date.now() }) }); }
    const lastAsk = S2_VERIFY_ASKS.get(who) || 0;
    if (Date.now() - lastAsk < S2_VERIFY_GAP_MS) return send(429, { ok: false, why: 'one check a minute' });
    { const slot = s2LiveSlot(s2CallerOf(req)); if (slot !== true) return send(429, { ok: false, why: S2_LIVE_REFUSED(slot) }); }   // kanban #2646, #2996
    S2_VERIFY_ASKS.set(who, Date.now()); if (S2_VERIFY_ASKS.size > 5000) S2_VERIFY_ASKS.delete(S2_VERIFY_ASKS.keys().next().value);
    S2.verify(who, S2_VERIFY, { cause: 'reporter', nowMs: Date.now }).then((flags) => send(200, { ok: true, flags, links: S2.links(who).map(({ userId, ...l }) => l) }), () => send(200, { ok: false, why: 'try again' }));
    return undefined;
    }
  }
  // A DUPLICATE'S TICKET TEXT (kanban #2745): only by its secret token; the ticket number, title and description, nothing else; never indexed or cached
  { const m = /^\/feedback\/dup\/([0-9a-f]{32})$/.exec(path);
    if (m && req.method === 'GET') { const x = FEEDBACK ? FEEDBACK.dupLink(m[1]) : null;
      const H = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' };
      if (!x) { res.writeHead(404, H); return res.end('<!doctype html><meta name="robots" content="noindex"><title>Not found</title><p>Not found.</p>'); }
      const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
      res.writeHead(200, H);
      return res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>Ticket #${x.ticket}</title>
<style>body{margin:0;background:#0d1117;color:#e6edf3;font:16px/1.5 system-ui,sans-serif;padding:28px 16px}main{max-width:720px;margin:0 auto}h1{font-size:22px;margin:0 0 6px}p.d{color:#8b949e;font-size:14px;margin:0 0 18px}pre{white-space:pre-wrap;word-break:break-word;background:#161b22;border:1px solid #30363d;border-radius:10px;padding:14px;font:14px/1.5 ui-monospace,monospace}</style></head>
<body><main><h1>Ticket #${x.ticket}: ${esc(x.title)}</h1><p class="d">The ticket your report matched, as it read on ${new Date(x.madeMs).toISOString().slice(0, 10)}. This link is only for you.</p><pre>${esc(x.body)}</pre></main></body></html>`); } }
  // THE PUBLIC PAYOUT LOG (kanban #2619): what bitcoinarena.io/bounty/ lists, sorted by report, each with its time (UTC) and its own season
  // (kanban #2868, feedback #091/#092: it was 'Season 1' for every row, so the page's Season 1 sum took in the Season 2 payouts): a report with a
  // Season 2 book approval is paid from that approval's season, every other one from Season 1's budget
  if (path === '/feedback/paid-log' && req.method === 'GET') {
    let rows = []; try { rows = FEEDBACK ? FEEDBACK.paidLog() : []; } catch { rows = []; }
    const at = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '');
    const seasonOf = (id) => { try { const a = S2 ? S2.approval(id) : null; return a && Number.isInteger(a.season) && a.season > 0 ? a.season : 1; } catch { return 1; } };
    // EVERY PAYOUT THE POT COUNTS (kanban #3327, feedback #386): /feedback/season's usedSats counts each approved report, its reward claimed or
    // not, so the log listed 53,680 of Season 2's 63,705 - an approved one not yet paid is a row too, state 'approved' (no paid time), a paid one 'paid'
    const out = rows.map((x) => ({ number: x.number, row: { season: `Season ${seasonOf(x.id)}`, date: at(x.paidMs), reason: `Feedback #${String(x.number).padStart(3, '0')}${x.severity ? ` (${x.severity})` : ''}`, channel: 'bug bounty', sats: x.sats, state: 'paid' } }));
    try {
      for (const c of S2 && S2.counted ? S2.counted() : []) { if (c.paid) continue; const r = FEEDBACK.report(c.report); if (!r) continue;
        out.push({ number: Number(r.number), row: { season: `Season ${c.season}`, date: '', reason: `Feedback #${String(r.number).padStart(3, '0')}${r.severity ? ` (${r.severity})` : ''}`, channel: 'bug bounty', sats: c.sats, state: 'approved' } }); }
    } catch { /* the paid rows stand */ }
    return send(200, out.sort((a, b) => a.number - b.number).map((x) => x.row));
  }
  if (path === '/feedback/rewards' && req.method === 'GET') {
    // THE BUG BOUNTY HAS ENDED (kanban #4042, the owner 2026-11-30: no Season 4): after FAUCET_BOUNTY_END no page is told a reward level, a node
    // bounty or a budget, whatever its origin - feedback still goes in, and My feedback (/feedback/mine) still shows rewards for earlier reports
    if (bountyOver()) return send(200, { ok: true, on: false, ended: true, bountyEndMs: BOUNTY_END_MS });
    // the amounts only toward the private page's origin (the owner 2026-11-07: "Den bounty Funktion ausmachen bis ich es sage und nur auf einer privaten URL aktivieren")
    if (!(bountyOn() && BOUNTY_ORIGINS.includes(String(req.headers.origin || '')))) return send(200, { ok: true, on: false });
    // AND HOW FAR THIS WEEK'S BUDGET IS (the owner 2026-11-10: "das wird im Fenster angezeigt wie weit wir schon sind"): approved this week of the weekly budget
    let budget = null; try { const b = FEEDBACK ? FEEDBACK.budget({ rules: RULES, nowMs: Date.now() }) : null; budget = b ? { weekApprovedSats: b.weekApprovedSats, weeklyBudgetSats: b.weeklyBudgetSats } : null; } catch { budget = null; }
    return send(200, { ok: true, on: true, network: BOUNTY_NETWORK, levels: REWARD_LEVELS, nodeBaseSats: NODE_BOUNTY_BASE_SATS, perKeyPerWeek: RULES.perKeyPerWeek, budget,
      rule: 'A person reviews every report. Only the first report of a bug is paid. Nothing is paid for game results.' });
  }
  if (path === '/feedback/mine') {
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET', 'access-control-allow-headers': 'authorization', 'access-control-max-age': '86400' }); return res.end(); }
    if (!FEEDBACK) return send(503, { ok: false, why: 'reports are not kept here' });
    let ev = null;
    try { const h = String(req.headers.authorization || ''); if (h.startsWith('Nostr ')) ev = JSON.parse(Buffer.from(h.slice(6), 'base64').toString('utf8')); } catch { ev = null; }
    if (!ev) return send(401, { ok: false, why: 'sign in with your key (NIP-98)' });
    let last = null;
    // EACH REPORT WITH ITS REWARD, IF ANY: its state and the link to claim it (lnurl + the stable /reward page)
    for (const url of MINE_URLS) { const m = FEEDBACK.mine(ev, { url, method: 'GET', nowMs: Date.now() });
      // REWARDS ONLY TOWARD THE PRIVATE PAGE (the owner's switch): anywhere else the reports come with their states and no reward
      if (m.ok && !(bountyOn() && BOUNTY_ORIGINS.includes(String(req.headers.origin || '')))) return send(200, { ...m, reports: m.reports.map((r) => ({ ...r, amountSats: null, reward: null })) });
      if (m.ok) { const byReport = new Map(FEEDBACK.rewards({ pubkey: m.pubkey }).map((w) => [w.report, w]));
        // THE AMOUNT SHOWN IS THE AMOUNT PAID (kanban #3267, feedback #382): amountSats was the figure set at approve (the human level, the
        // social bonus), while a bot-listed reporter is paid the bot rate at payout - shown now: the reward's own sats once one exists, else
        // what the season rule pays now (S2.payable), else the recorded figure
        const payNow = (r) => { try { const p = S2 && S2.payable ? S2.payable(r.id, { nowMs: Date.now() }) : null; return p && p.ok ? p.payableSats : r.amountSats; } catch { return r.amountSats; } };
        return send(200, { ...m, reports: m.reports.map((r) => { const w = byReport.get(r.id);
          return { ...r, amountSats: w ? w.amountSats : payNow(r), reward: w ? { sats: w.amountSats, network: w.network, state: w.state, comment: w.comment, address: w.address, paidMs: w.paidMs, lnurl: w.state !== 'open' ? null : FEEDBACK.lnurlOf(w.k1, { base: PUBLIC_BASE }) } : null }; }) }); }   // comment, address: kanban #1474
      last = m; }
    return send(401, { ok: false, why: last ? last.why : 'that sign-in does not stand' });
  }
  if (path === '/feedback') {
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' }); return res.end(); }
    if (req.method !== 'POST') return send(405, { ok: false, why: 'POST' });
    if (!env.FAUCET_CHAT_URL) return send(503, { ok: false, why: 'reports are off' });
    let raw = '';
    req.setEncoding('utf8');
    // THE CLIENT'S DEBUG WITH A REPORT (kanban #1391): a signed report carries up to 60,000 characters of the page's state, so a post is read to 96 KB
    req.on('data', (c) => { raw += c; if (raw.length > 98304) req.destroy(); });
    req.on('end', async () => {
      // A REPORT HOLDS ITS PLACE BEFORE ITS FIRST WAIT (kanban #1808): it was counted only after the chat post came back, so a burst from one address
      // all passed feedbackDecide with none counted yet and FEEDBACK_PER_IP_PER_DAY / FEEDBACK_PER_DAY never tripped. Now its slot is pushed as soon as
      // it passes, and given back if it is not posted after all; earlier days' entries go first, so REPORTS stays one day long
      let slot = null, posted = false, own = null;
      // A SIGNED REPORT THE STORE KEPT IS ANSWERED KEPT (kanban #1985, #2536): its answer when the chat post after it fails - never "could not be kept"
      let keptAnswer = null;
      const giveBack = () => { const i = slot ? REPORTS.indexOf(slot) : -1; if (i >= 0) REPORTS.splice(i, 1); slot = null; };
      { const day = Math.floor(Date.now() / DAY_MS); while (REPORTS.length && Math.floor(REPORTS[0].atMs / DAY_MS) !== day) REPORTS.shift(); }
      try {
        const b0 = JSON.parse(raw || '{}'), ip = ipOf(req);
        // every address check below goes through the caller's budget (kanban #1511): this name stands for addressCheckFor(ip, ...) here
        const lnAddressWorks = (a) => addressCheckFor(ip, a);
        // A SIGNED REPORT (kanban #1342): its own words go to the chat, and it is kept for review - only if it stands
        let b = b0, kept = null, words = {}, counted = false;
        if (b0.event) {
          if (!FEEDBACK) return send(503, { ok: false, why: 'signed reports are not kept here' });
          const e = b0.event;
          const tagOf = (k) => { const t = Array.isArray(e.tags) ? e.tags.find((x) => Array.isArray(x) && x[0] === k) : null; return t ? String(t[1] ?? '') : ''; };
          try { words = JSON.parse(e.content); } catch { words = {}; }
          // and where a bounty for it is paid, if the reporter named it (kanban #1363): the signed content's lnAddress
          b = { ...b0, text: `${String(words.happened || '')}${words.expected ? `\nExpected: ${String(words.expected)}` : ''}${words.lnAddress ? `\nBounty address: ${String(words.lnAddress).slice(0, 200)}` : ''}`, build: tagOf('build'), game: tagOf('game'), round: tagOf('round'),
            // kanban #2799: the founding key is the signed event's own key, and only when the reporter ticked the box for it (the page sends that key)
            player: /^[0-9a-f]{64}$/.test(String(e.pubkey || '')) && String(b0.player || '').toLowerCase() === String(e.pubkey) ? String(e.pubkey) : null };
          // A RESEND OF A KEPT EVENT (kanban #2456, #2498): a page sending its report again after a lost answer or a reload, or anyone holding the event,
          // booked a new slot and posted the words to the chat on every post - 50 chat posts of one report, and the reporter's next report refused.
          // A kept event answers its first result here, before any slot; its chat post is tried again only when the first one failed (UNPOSTED)
          // (only the same bytes: the id is the hash of the event, so a post naming a kept id is that event or answers nothing here)
          let had = null;
          try { if (/^[0-9a-f]{64}$/.test(String(e.id)) && eventId(e) === e.id) had = FEEDBACK.report(e.id); } catch { had = null; }
          const firstAnswer = (x) => ({ ok: true, id: x.id, kept: false, number: x.number ?? null, label: x.label || null });
          if (had && !UNPOSTED.has(had.id)) return send(200, firstAnswer(had));
          if (had) {
            UNPOSTED.delete(had.id);   // one try at a time; put back if it fails again
            const d1 = feedbackDecide({ ...b, ip, signed: true, nowMs: Date.now() }, []);
            if (!d1.ok) { UNPOSTED.add(had.id); return send(200, d1); }
            try {
              const token = readFileSync(env.FAUCET_CHAT_TOKEN_FILE, 'utf8').trim();
              const r = await fetch(`${env.FAUCET_CHAT_URL}/api/channels/${env.FAUCET_CHAT_CHANNEL}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ text: (had.label ? `${had.label} · ` : '') + d1.text }), signal: AbortSignal.timeout(10000) });
              if (!r.ok) throw new Error('chat');
            } catch { UNPOSTED.add(had.id); return send(200, { ...firstAnswer(had), posted: false }); }   // kept already (kanban #1985): its chat post is tried again on the next send
            return send(200, firstAnswer(had));
          }
          const pre = feedbackDecide({ ...b, ip, signed: true, nowMs: Date.now() }, REPORTS);
          if (!pre.ok) return send(200, pre);
          // DECIDED AND COUNTED AT ONCE (kanban #2158, #2226): a signed report's slot is taken here, before its first await (the address checks),
          // so a burst sent together no longer decides against the same count; given back when the report is not taken after all
          own = { ip, atMs: Date.now(), signed: true }; REPORTS.push(own); slot = own;
          // THE BOUNTY ADDRESS MUST WORK (the owner 2026-11-10, #1342): asked before the report is kept, so a reward is never made for an address nothing pays to
          // THE ADDRESS PAID IS THE ADDRESS CHECKED (kanban #2468, #1489 audit44 refute of #1677): an lnAddress that is not a string is refused (it was
          // checked as String() of it while the payout took the unchecked lud16 tag), and the address a reward would go to (reportAddress, what
          // FEEDBACK.addressOf answers) is checked too when it is not the one just checked - a lud16 tag alone, with no content address, included
          if (words && typeof words === 'object' && words.lnAddress !== undefined && words.lnAddress !== null && words.lnAddress !== '' && typeof words.lnAddress !== 'string') { giveBack(); return send(200, { ok: false, why: 'That Lightning address is not text. Check it, or leave it empty.' }); }
          if (words.lnAddress) { const w = await lnAddressWorks(words.lnAddress); if (!w.ok) { giveBack(); return send(200, { ok: false, why: `That Lightning address does not work: ${w.why}. Check it, or leave it empty.` }); } }
          { const pays = reportAddress(e); if (pays && pays !== String(words.lnAddress || '')) { const w = await lnAddressWorks(pays); if (!w.ok) { giveBack(); return send(200, { ok: false, why: `That Lightning address does not work: ${w.why}. Check it, or leave it empty.` }); } } }
          kept = FEEDBACK.take(e, { hasShot: (h) => !!shotFile(h), nowMs: Date.now() });
          if (!kept.ok) { giveBack(); return send(200, kept); }
          // the same event kept meanwhile by a post running beside this one (kanban #2456, #2498): its first result, no slot, no chat post
          if (!kept.kept) { giveBack(); return send(200, { ok: true, id: kept.id, kept: false, number: kept.number ?? null, label: kept.label || null }); }
          // COUNTED WHEN KEPT (audit 6, kanban #1424): it was counted only after the chat post went out - with the chat down every signed report was
          // kept and none counted, so the limits never tripped. A kept one stays counted whatever comes after (its slot is no longer given back)
          counted = true;
          slot = null;
          UNPOSTED.add(kept.id);   // until the chat post below comes back (kanban #2456)
          // KEPT IS KEPT (kanban #1985, #2536): the report is numbered and counted in the store now; a chat post that fails below no longer answers
          // 502 "could not be kept" - the page then signed the same words anew and a second report was kept. Answered kept, posted false; the
          // same event sent again tries the chat post again (UNPOSTED, #2456)
          keptAnswer = { ok: true, id: kept.id, kept: true, number: kept.number ?? null, label: kept.label || null, posted: false };
          dayLimitNote({ k: 'report', ip, signed: true });   // kanban #2284: kept for good, so on the day's file
        }
        // DECIDED AND COUNTED AT ONCE (kanban #2158, #2226): the report was put into REPORTS only after the address check and the chat post came back,
        // so a burst of requests sent together all decided against the same count - one /64 got 1522 reports (and chat posts) past its 50, and the
        // day was closed. The slot is taken here, before any await, and given back when the report is not taken after all. Counted once (#1426).
        const d = feedbackDecide({ ...b, ip, signed: !!b0.event, nowMs: Date.now() }, own ? REPORTS.filter((x) => x !== own) : REPORTS);   // its own slot is not counted twice
        if (!d.ok) giveBack();
        if (!d.ok) return send(200, d);
        // held from here (kanban #1808) - a replayed signed event (kept:false) too, so a burst of one event is counted as well
        if (!counted) { slot = { ip, atMs: Date.now(), signed: !!b0.event }; REPORTS.push(slot); }
        // AN UNSIGNED REPORT'S BOUNTY ADDRESS TOO (#1342, measured on testnet-stage: a report from a tab with no identity named an address nothing pays to and
        // was taken): its "Bounty address:" line must work as well
        if (!b0.event) { const m = /\nBounty address: (\S+)/.exec(String(b0.text || '')); if (m) { const w = await lnAddressWorks(m[1]); if (!w.ok) { giveBack(); return send(200, { ok: false, why: `That Lightning address does not work: ${w.why}. Check it, or leave it empty.` }); } } }
        const key = readFileSync(env.FAUCET_CHAT_TOKEN_FILE, 'utf8').trim();
        // POSTED FROM HERE ON (kanban #2271, #1489 a45 refute of #1808): once the fetch starts, the chat may have the whole report even when its answer
        // comes late (the 10 s timeout) or the connection breaks after the body went out - that report is in the channel, so its slot stays counted
        // and the caller hears "may have been posted", not "not JSON" (a retry would post it twice). Given back only when the chat clearly did not take
        // it: a non-2xx answer, or a connection refused before anything was sent
        posted = true;
        const r = await fetch(`${env.FAUCET_CHAT_URL}/api/channels/${env.FAUCET_CHAT_CHANNEL}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ text: (kept && kept.label ? `${kept.label} · ` : '') + d.text }), signal: AbortSignal.timeout(10000) });
        if (!r.ok) { if (keptAnswer) return send(200, keptAnswer); giveBack(); return send(502, { ok: false, why: 'the report could not be kept just now' }); }
        if (kept) UNPOSTED.delete(kept.id);
        if (slot) dayLimitNote({ k: 'report', ip, signed: !!slot.signed });   // kanban #2284: posted, its slot stays counted - on the day's file (a kept signed one was noted when kept)
        if (d.player) appendFileSync(FOUNDING_FILE, `${JSON.stringify({ player: d.player, atMs: Date.now() })}\n`);
        send(200, { ok: true, ...(kept ? { id: kept.id, kept: kept.kept, number: kept.number ?? null, label: kept.label || null } : {}) });   // its number (kanban #1413)
      } catch (e) {
        if (keptAnswer) return send(200, { ...keptAnswer, posted: null });   // kept; whether the chat took it is not known (kanban #1985)
        if (!posted) { giveBack(); return send(400, { ok: false, why: 'not JSON' }); }
        const code = String((e && e.cause && e.cause.code) || '');
        if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') { giveBack(); return send(502, { ok: false, why: 'the report could not be kept just now' }); }
        send(504, { ok: false, why: 'the chat did not answer in time: the report may have been posted, do not send it again' });
      }
    });
    return undefined;
  }
  // HOLDS THIS KEY THE FOUNDING TESTER BADGE (kanban #926 item 8): the awards tools/founding-badges.mjs made, for the page's own line
  if (path === '/founding') {
    const key = String(new URL(req.url, 'http://x').searchParams.get('player') || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(key)) return send(400, { ok: false, why: 'a player is 32 bytes of hex' });
    let held = {}; try { held = JSON.parse(readFileSync(FOUNDING_STATE, 'utf8')).awarded || {}; } catch { held = {}; }
    return send(200, { ok: true, founding: !!held[key], event: held[key] ? held[key].event : null });
  }
  if (path === '/player' || path === '/faucet/player') {
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' }); return res.end(); }
    // THE TOTALS ARE PUBLIC (no account, no address): any node's dashboard reads them, from its own address
    // ONE READ OF THE BOOK PER PLAYER_TOTALS_MS, NOT ONE PER ASK (kanban #4163, audit #4138 q90-longrun-faucet-1): each public GET parsed the whole
    // book in the one event loop - 20 at once held every other door 2.3 s at a 10-day book; the totals are served from the last read meanwhile
    if (req.method === 'GET') { let totals;
      if (playerTotalsKept && Date.now() - playerTotalsKept.atMs < PLAYER_TOTALS_MS) totals = playerTotalsKept.totals;
      else { try { totals = playerGrantTotals(readBook(), Date.now()); } catch { return send(503, { ok: false, why: 'try again' }); }   // kanban #2205
        playerTotalsKept = { atMs: Date.now(), totals }; }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' }); return res.end(JSON.stringify({ ok: true, ...totals })); }
    if (req.method !== 'POST') return send(405, { ok: false, why: 'POST' });
    if (!PAYERS.length) return send(503, { ok: false, why: 'the players\' faucet is off' });
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
    req.on('end', () => {
      let ask;
      try { ask = JSON.parse(raw || '{}'); } catch { return send(400, { ok: false, why: 'not JSON' }); }
      // kanban #2499, #2531: kind and account are strings, or nothing is asked - every check after compares them with ===
      if (!ask || typeof ask !== 'object' || typeof ask.kind !== 'string' || typeof ask.account !== 'string') return send(400, { ok: false, why: 'kind and account are strings' });
      const who = { kind: ask.kind, account: ask.account, ip: ipOf(req) };
      // A PAGE THAT STOPPED WAITING TAKES NOTHING (audit 6, kanban #1419): a request whose connection closed while it was queued is dropped here
      // kanban #3963: the invoice is read before the queue; the queue books on what was read
      (ask.invoice ? playerInvoiceRead(who.ip, ask.invoice, () => req.socket.destroyed) : Promise.resolve(null))
        .then((read) => one(async () => (req.socket.destroyed ? { ok: false, why: 'the page stopped waiting: ask again' } : null)
          || (ask.kind === 'welcome' && ask.ecash && grantEcash({ ...who, ecash: String(ask.ecash).toLowerCase() }))
          || (ask.invoice ? (read.ok ? grant({ ...who, invoice: ask.invoice }, read.inv) : read) : { ok: false, noEcash: true, why: 'no e-cash is ready: ask with an invoice' })))
        .then((r) => (r && typeof r.pay === 'function' ? r.pay() : r))   // kanban #3299: the payment after the queue
        .then((r) => send(200, r), (e) => { console.log(`${new Date().toISOString()} player failed: ${e.message}`); send(500, { ok: false, why: 'the faucet could not pay just now' }); });
    });
    return undefined;
  }
  if (path !== '' && path !== '/faucet') return send(404, { ok: false, why: 'no such door' });
  if (req.method === 'GET') {
    return (async () => {
      const day = Math.floor(Date.now() / DAY_MS);
      const given = paidCached().paid.filter((p) => Math.floor(p.atMs / DAY_MS) === day).reduce((a, p) => a + p.sats, 0);
      return { ok: true, balanceSats: await balanceCached(), maxSats: FAUCET_MAX_SATS, leftTodaySats: Math.max(0, FAUCET_DAY_CAP_SATS - given) };
    })().then((b) => send(200, b), (e) => send(500, { ok: false, why: e.message }));
  }
  if (req.method !== 'POST') return send(405, { ok: false, why: 'GET or POST' });
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (c) => { body += c; if (body.length > 4096) req.destroy(); });
  req.on('end', () => {
    let ask;
    try { ask = JSON.parse(body || '{}'); } catch { return send(400, { ok: false, why: 'not JSON' }); }
    // THE BOOK'S OWN RULES FIRST, OUTSIDE THE QUEUE (kanban #2664): an ask the book refuses (no address, an address paid, a limit) is answered
    // at once, with no RPC and no place in the queue the welcomes wait in; only an ask the book would pay is queued and checked again there
    // kanban #4643: the checks that need no book (address, amount) first, then the kept `paid` list - never the whole book at the door; and one
    // ask in the queue per caller (ipKey) at a time, so one caller's many fresh addresses do not line up book reads before everyone else
    const first = faucetDecide({ address: ask.address, sats: ask.sats, ip: ipOf(req) }, { paid: [] }, { balanceSats: Number.MAX_SAFE_INTEGER, nowMs: Date.now() });
    if (!first.ok) return send(200, first);
    let pre;
    try { pre = faucetDecide({ address: ask.address, sats: ask.sats, ip: ipOf(req) }, paidCached(), { balanceSats: Number.MAX_SAFE_INTEGER, nowMs: Date.now() }); } catch { return send(503, { ok: false, why: 'try again' }); }
    if (!pre.ok) return send(200, pre);
    const callerKey = ipOf(req) ? (ipKey(ipOf(req)) || String(ipOf(req))) : null;
    if (callerKey && FAUCET_ASKING.has(callerKey)) return send(200, { ok: false, why: 'your earlier ask is still being paid: wait for its answer' });
    if (callerKey) FAUCET_ASKING.add(callerKey);
    one(() => pay({ address: ask.address, sats: ask.sats, ip: ipOf(req) }))
      .finally(() => { if (callerKey) FAUCET_ASKING.delete(callerKey); })
      .then((r) => send(200, r), (e) => { console.log(`${new Date().toISOString()} failed: ${e.message}`); send(500, { ok: false, why: `the faucet could not pay: ${e.message}` }); });
  });
};
const close = () => { for (const t of started) timers.clearInterval(t); FEEDBACK?.close(); S2?.close(); BOOK_DB?.close(); };
return { handler, close };
}

// RUN AS A PROGRAM (node tools/faucet.mjs) it opens one and listens; loaded by import this file does nothing
const isProgram = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isProgram()) {
const port = Number(process.env.FAUCET_PORT || 18866);
const { handler } = openFaucet();
// NO REQUEST ENDS THE FAUCET (state audit 2026-11-12, kanban #2284): one raw target new URL() refuses ("//[") threw in the request listener before
// any try and the process exited, cutting every grant and claim in flight between its payment and its record. The target is parsed once in a try
// (400 when it does not parse), and a last guard below logs anything else that escapes instead of ending the process.
process.on('uncaughtException', (e) => { console.error(`${new Date().toISOString()} uncaught, kept running: ${(e && e.stack) || e}`); });
process.on('unhandledRejection', (e) => { console.error(`${new Date().toISOString()} unhandled rejection, kept running: ${(e && e.stack) || e}`); });
createServer(handler)
  // kanban #3173/#3180 (same hole as the attestor's and chain-api's): a listen that fails (EADDRINUSE on a restart whose port is still held)
  // ends the faucet with exit 1, before the last guard (#2284) can swallow it and leave a process with no HTTP server
  .on('error', (e) => { console.error(`${new Date().toISOString()} http server failed, exiting: ${(e && e.stack) || e}`); process.exit(1); })
  .listen(port, '127.0.0.1', () => console.log(`faucet on 127.0.0.1:${port}`));
}
