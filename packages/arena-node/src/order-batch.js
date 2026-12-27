// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SEATS' MARKET ORDER BOOK (step 4 + comment 1127; 2026-10-09: "Order batches alle 1s, wenn möglich
// alle 0.5s", and "(a)").
//
//   AN ORDER IS AN ENTRY with a limit price (contracts.js ORDER_MARKER). The player locks first - its stake lock is its budget
//   less 1 %, its fee lock the 1 % - and an order is TRADABLE at this seat once this seat verified both locks with the
//   federation (the entry's own door, /stake-lock and /fee-lock). No seat holds the money: the locks are the federation's,
//   under the round's threshold claim key.
//   A CANCEL (POST /cancel, the entry's session key) or a SELL (POST /sell, the same key) takes effect only inside a batch.
//
//   AGREE. Batch k takes what was tradable or asked at any seat before its cutoff, (k + 1) x the interval. Its LEADER is the
//   round's seat k mod n. At the cutoff it asks every seat for its proposal (GET /batch-proposal): its tradable orders, its
//   cancels and sells, and every batch it signed that is not certified yet.
//    1. Earlier batches first. A pending batch is CERTIFIED once at least the threshold of seats signed its id - the leader
//       of that batch counts by its own signature on the record - and the certificate goes to every seat
//       (POST /batch-certificate). Else the leader asks every seat (POST /batch-void-ask, its own signed ask naming the set k's
//       leader signed, kanban #1167): a seat holding the record answers its signature; a seat that never signed DECLINES - only
//       once the next batch's cutoff has passed (k's leader had its interval to hand its set out), never while k's own set is on its way. Once enough have declined
//       that the threshold can no longer be reached, the batch is VOID everywhere (POST /batch-void) and its orders wait for
//       the next one. Until then it is pending and the book does not move on: no seat can count a batch another dropped.
//    2. The new set: the orders tradable at at least the threshold of seats (they verified the locks), every cancel and sell
//       signed by its entry's key - a sell no more than its entry holds unsold. The leader signs its id and hands it to every
//       seat (POST /batch); each checks the leader, every order (its locks verified here), every cancel and sell, that none is
//       in another batch, that no earlier batch is pending here, and that it signed no other set for (round, k) and declined
//       none - and answers its own signature. With the threshold, the certificate goes to every seat.
//   Only certified batches are in the book (book-ledger.js): a fill moves nothing in the federation, it closes the order's
//   locks to the return door; a cancel of an unfilled order opens it; at resolution every filled lock is claimed whole.
import { schnorr } from './schnorr.js';
import { signOnce } from './sign-memo.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { decodeRoundContract, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { bookBatchId, batchDeclineId, batchVoidAskId, cancelId, sellId, BATCH_MS, PRICE_SCALE, TICK } from '../../arena-protocol/src/order-book.js';
import { BookLedgerState, positionFilled } from '../../arena-protocol/src/book-ledger.js';
import { entryFeeBpsOf, feeBpsOf, donationBpsOf, reserveBpsOf } from '../../arena-protocol/src/fee.js';
import { marketBps } from '../../arena-protocol/src/fee-proposal.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { poolsFirst, kindByCertificate, TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';   // kanban #3854, #3948
import { toHex, fromHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { pluginForRound } from './plugins.js';
import { marketOfRound } from '../../arena-protocol/src/manifest.js';
import { verifySchnorrKept, verifyEd25519Kept } from './verified.js';
import { jsonUpTo, BODY_MOST } from './body-read.js';
import { textUpTo } from './peer-read.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { GATHER_DEADLINE_MS } from './settlement.js';
import { pastG } from './round-g.js';
/** The most of a peer's refusal read as its reason (kanban #2705). */
const REFUSAL_MOST = 4096;

const refuse = (why, status = 409) => ({ ok: false, status, why });
const verifyEd = verifyEd25519Kept;   // kept per (sig, msg, key) - verified.js (kanban #576)
const verifySchnorr = verifySchnorrKept;
const isHex = (s, n) => typeof s === 'string' && s.length === 2 * n && /^[0-9a-f]+$/.test(s);

// A PEER'S ANSWER, ITS TYPES CHECKED WHERE IT ARRIVES (kanban #6739): another seat's JSON is held to what a seat sends before any of it is
// read. No answer of a seat names "toString" or "valueOf" - both are dropped from every object - and one nested deeper than PEER_DEPTH is none.
const PEER_DEPTH = 64;
function readableAsText(answer) {
  const open = [[answer, 0]];
  while (open.length) {
    const [v, depth] = open.pop();
    if (!v || typeof v !== 'object') continue;
    if (depth > PEER_DEPTH) throw new Error('an answer nested deeper than a seat sends');
    if (!Array.isArray(v)) for (const name of ['toString', 'valueOf']) if (Object.hasOwn(v, name)) Reflect.deleteProperty(v, name);
    for (const inner of Object.values(v)) if (inner && typeof inner === 'object') open.push([inner, depth + 1]);
  }
  return answer;
}
/** What reading an answer threw, said: each of a lead's promises ends in a catch. */
const unread = (rid, k) => (e) => console.warn(`[orders] ${rid.slice(0, 16)} batch ${k}: an answer was not read: ${e && e.message}`);
/** GET /batch-proposal's answer: an object whose seat is text and whose lists are lists (orders, events and leading of text). */
function proposalShaped(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p) || (p.seat !== undefined && typeof p.seat !== 'string')) return false;
  const text = (x) => typeof x === 'string' || typeof x === 'number';
  return ['orders', 'events', 'leading'].every((f) => p[f] == null || (Array.isArray(p[f]) && p[f].every(text)))
    && ['pending', 'cancels', 'sells'].every((f) => p[f] == null || Array.isArray(p[f]));
}
const isOrder = (e) => e && e.limitPrice !== undefined && e.limitPrice !== null;

/**
 * A MARKET'S RATES AT ONE ROUND: one that pays the protocol reserve (its terms name one) at the market rates of the
 * fee set in force there (`fees`, fee-proposal.js marketBps); any other at its own terms. The website share is the set's. Answers
 * { feeBps, nodeBps, donationBps, reserveBps, websitePct? } - feeBps the whole rate an order's fee lock holds.
 */
export function marketRates(manifest, fees = null) {
  if (fees && reserveBpsOf(manifest) > 0) {
    const r = marketBps(fees);
    return { feeBps: r.nodeBps + r.donationBps, nodeBps: r.nodeBps, donationBps: r.donationBps, reserveBps: r.reserveBps, websitePct: fees.websitePct };
  }
  return { feeBps: entryFeeBpsOf(manifest), nodeBps: feeBpsOf(manifest), donationBps: donationBpsOf(manifest) || 0, reserveBps: reserveBpsOf(manifest),
    ...(fees ? { websitePct: fees.websitePct } : {}) };
}

/** How long an order whose replay was refused waits before it is asked again, of any peer (kanban #1087). */
export const REPLAY_RETRY_MS = 10 * 60 * 1000;
/** A refusal no later block can lift: the lock has expired at the federation. Not the freshness rule any more (kanban #1992): a replay of a
 * certified batch's order is not refused for the blocks since its lock was verified, so that text no longer marks an order for good. */
const REPLAY_NEVER = /that lock has expired at the federation/;
/** Which orders may be asked again (kanban #1087): `allow(o)` false while a refusal holds, `refused(o, why)` answers whether it is for good. */
/** What a seat signs over its GET /batch-proposal answer (kanban #1330): round, batch k and the order ids it reports, sorted. */
// ...and from version 40 (RULED #4418, kanban #4164) the ids of the cancels and sells it holds received before the cutoff (`eventIds`), sorted
export function proposalDigest(roundIdBytes, k, orderIds, eventIds = null) {
  const ids = [...orderIds].map(String).sort();
  const ev = eventIds === null || eventIds === undefined ? '' : `|${[...eventIds].map(String).sort().join(',')}`;
  return taggedHash('ARENA/v1/BatchProposal', new TextEncoder().encode(`${toHex(roundIdBytes)}|${String(k)}|${ids.join(',')}${ev}`));
}
/** Does a round's batch proposal name its cancels and sells (RULED #4418: version 40 on, 2.0 only)? */
const proposesEvents = (contract) => !!contract && Number(contract.protocolVersion) >= TWO_ZERO_VERSION;
// THE SIGNATURE POOL'S BOUNDS (kanban #6457), per set and per leader
export const SIG_SETS_PER_K = 2;
export const SIG_POOL_PER_LEADER = 64;
export const SIG_POOL_LEADER_BYTES = 8 * 1024 * 1024;
export const SIG_POOL_MOST = 4096;
// THE TYPE OF EVERY FIELD OF A CANCEL AND A SELL (kanban #6417): text, or a whole number where a number is meant. A digit test reads a
// value wrapped in a list as its digits, so it passed and was kept and served as it came.
const wholeText = (x) => (typeof x === 'string' ? /^[0-9]{1,20}$/.test(x) : Number.isSafeInteger(x) && x >= 0);
const cancelShaped = (c) => !!c && typeof c.entry === 'string' && typeof c.signature === 'string';
const sellShaped = (x) => !!x && typeof x.entry === 'string' && typeof x.outcome === 'number' && typeof x.signature === 'string'
  && wholeText(x.price) && wholeText(x.sharesMsat) && wholeText(x.nonce);
const itemsShaped = (r) => (!r.cancels || (Array.isArray(r.cancels) && r.cancels.every(cancelShaped)))
  && (!r.sells || (Array.isArray(r.sells) && r.sells.every(sellShaped)));
/** The cancels and sells signed proposals name (RULED #4418): id -> how many name it, each once. The leader and the signers both count with it (kanban #5255). */
const namedEventsOf = (reports) => {
  const named = new Map();
  for (const r of reports) for (const e of new Set(r.events.map((x) => String(x).toLowerCase()))) named.set(e, (named.get(e) || 0) + 1);
  return named;
};

/** A sell whose signature, price, shares and nonce read. */
const sellReads = (s) => !!s && isHex(s.signature, 64) && [s.price, s.sharesMsat, s.nonce].every((x) => /^[0-9]{1,20}$/.test(String(x)));
/** The cancels and sells { kind, body } of `xs` that read, as their own fields only; no more than a proposal hands over. */
const readEvents = (xs) => (Array.isArray(xs) ? xs : []).slice(0, 2 * MAX_PROPOSAL_SELLS).flatMap((x) => {
  const { entry, outcome, price, sharesMsat, nonce, signature } = (x && x.body) || {};
  if (!isHex(entry, 32) || !isHex(signature, 64)) return [];
  if (x.kind === 'cancel') return [{ kind: 'cancel', body: { entry, signature } }];
  return (outcome === 0 || outcome === 1) && sellShaped(x.body) ? [{ kind: 'sell', body: { entry, outcome, price: String(price), sharesMsat: String(sharesMsat), nonce: String(nonce), signature } }] : [];
});
/** What a proposal hands over: its cancels and sells as { kind, body }. */
const handedOver = (p) => ['cancel', 'sell'].flatMap((kind) => (Array.isArray(p[`${kind}s`]) ? p[`${kind}s`] : []).slice(0, MAX_PROPOSAL_SELLS).map((body) => ({ kind, body })));
/** A signed proposal as a record carries it and a seat keeps it; `left`, not signed over: what it handed over that the set leaves out (RULED #7418). */
const reportOf = (p) => { const left = readEvents(p.left); return { seat: String(p.seat), orders: p.orders, ...(Array.isArray(p.events) ? { events: p.events } : {}), signature: p.signature, ...(left.length ? { left } : {}) }; };

export class ReplayGate {
  constructor({ now = () => Date.now(), retryMs = REPLAY_RETRY_MS, max = 4096 } = {}) { this.now = now; this.retryMs = retryMs; this.max = max; this.held = new Map(); }
  allow(o) { const h = this.held.get(o); return !h || h.until <= this.now(); }
  refused(o, why) {
    const forever = REPLAY_NEVER.test(String(why));
    this.held.delete(o);
    this.held.set(o, { until: forever ? Infinity : this.now() + this.retryMs, why });
    if (this.held.size > this.max) this.held.delete(this.held.keys().next().value);
    return forever;
  }
  taken(o) { this.held.delete(o); }
  /** Held for the retry time only, whatever `why` says (kanban #3039: a peer's words never hold an order for good). */
  refusedFor(o, why) {
    this.held.delete(o);
    this.held.set(o, { until: this.now() + this.retryMs, why });
    if (this.held.size > this.max) this.held.delete(this.held.keys().next().value);
    return false;
  }
}

// THE STATE OF ONE BATCH AT THIS SEAT (kanban #1150, the state machine audit of 2026-11-06: the states were implicit - a row with or
// without its own signature or certificate, a decline row - and each door moved them its own way). Read from the store by #state, moved
// only by #move, inside one transaction that reads the state again, checks the move is one of BATCH_MOVES and its guard, and writes:
//   ABSENT     nothing held for (round, k)
//   DECLINED   this seat answered a round seat's signed void ask without having signed, past the next batch's cutoff (kanban #1167): it never
//              signs k (a certificate of k signed by others is still taken)
//   SIGNED     this seat signed the set (its record and own signature held) and no certificate is held yet
//   CERTIFIED  the threshold's certificate is held: in the book, for good
//   VOID       enough seats declined that k can never be certified (POST /batch-void): its orders and events wait again, for good -
//              except a k voided by its leader's two-sets proof (version 40): its valid certificate still moves it VOID -> CERTIFIED until
//              G = final_after + 30 min (RULED 16238, kanban #5395: a valid certificate of k wins everywhere), guarded in certify()
// MONOTONIC: a seat signs k only above every batch it holds (signed or certified) and never while a batch below k is undecided here, so
// once a seat holds K no k < K gets its signature - with every two thresholds of seats sharing one seat, no batch below a certified one
// can be certified after it; the one below it that a seat takes later was certified before it (the seat had missed it, kanban #740).
export const BATCH = Object.freeze({ ABSENT: 'ABSENT', DECLINED: 'DECLINED', SIGNED: 'SIGNED', CERTIFIED: 'CERTIFIED', VOID: 'VOID' });
export const BATCH_MOVES = Object.freeze({
  [BATCH.ABSENT]: Object.freeze([BATCH.SIGNED, BATCH.DECLINED, BATCH.CERTIFIED, BATCH.VOID]),
  [BATCH.DECLINED]: Object.freeze([BATCH.CERTIFIED, BATCH.VOID]),
  [BATCH.SIGNED]: Object.freeze([BATCH.CERTIFIED, BATCH.VOID]),
  [BATCH.CERTIFIED]: Object.freeze([]),
  [BATCH.VOID]: Object.freeze([BATCH.CERTIFIED]),   // kanban #5395: only a proof-void, before G (certify's guard)
});
/**
 * A ROUND'S READ OF THE OTHER SEATS' CERTIFIED BATCHES, AS THIS SEAT KEEPS IT (kanban #1182): UNREAD -> KEPT once a read was complete;
 * KEPT -> STALE when a certificate is stored after it (sync then reads again, whole); a read that saw a certificate stored meanwhile is
 * not kept. In memory: a restart reads again (safe).
 */
export const SYNC_STATE = Object.freeze({ UNREAD: 'UNREAD', KEPT: 'KEPT', STALE: 'STALE' });
/** How many sells of one order a seat keeps waiting for a batch (kanban #1526: unbounded, one order's sells stalled every leader). */
export const MAX_UNBATCHED_SELLS = 16;
/**
 * How many sells (and cancels) the leader takes from one seat's proposal (kanban #1722, #1791): lead() took every sell of every peer's
 * GET /batch-proposal signed by any entry it held, a lockless one too, and verified each fresh one - one seat listing 6,000 held the
 * leader 9 s per batch. Now it takes only sells and cancels of orders tradable at the leader, at most MAX_UNBATCHED_SELLS sells of one
 * order (one cancel) and MAX_PROPOSAL_SELLS in all from each proposal, those cheap checks before any signature is verified.
 */
export const MAX_PROPOSAL_SELLS = 256;
/** How long a seat waits for one other seat's answer while it leads a batch (proposals, void asks, sets, certificates). */
export const BATCH_FETCH_MS = 1000;
/** A leader's answer is in time only this long before its limit D (spec ruling 16690): a round of requests it starts must end by then. */
export const LEAD_MARGIN_MS = 50;

/**
 * WHAT IS LEFT OF A SOURCE ROUND'S POOL FOR ONE MARKET ON IT (§0A.7d RULED #1293, kanban #1329): `poolSats` the source round's max_round_pool,
 * less its own entries' stakes (`sourceStakesSats`) and the filled volume of every OTHER market on the same source round (`othersFilledSats`).
 * Never below 0. Every seat holding the same entries and books computes the same.
 */
export function sourcePoolLeft({ poolSats, sourceStakesSats = 0n, othersFilledSats = [] }) {
  const used = BigInt(sourceStakesSats) + othersFilledSats.reduce((a, x) => a + BigInt(x || 0n), 0n);
  const pool = BigInt(poolSats);
  return pool > used ? pool - used : 0n;
}

/**
 * A BATCH LAPSES (kanban #4123, spec ruling #4356 part 2, comment 12642): a batch k with neither a certificate nor a void this long after its
 * cutoff is LAPSED at this seat. A lapse is not a decision and no seat signs one: lead() does not wait for it (k+1 is led and certified as
 * usual), #signGuard signs above it, its orders are held out of every later batch (they stay "in k"), and a certificate of k taken later
 * certifies it from then on with the effect it would have had at its cutoff (the ledger replays the certified batches in batch order). At the
 * round's settlement a batch still lapsed counts as not filled. A certificate always wins over a lapse; a lapse never becomes a void.
 */
export const BATCH_LAPSE_MS = 10000;
/** How many certificates a leader hands a seat that refused its set over a cancel or sell of a batch it missed (kanban #2000). */
export const MAX_HANDED_CERTS = 64;
class Conflict extends Error {}

// kanban #1547: the sells one entry keeps waiting for a batch at a seat, and the verified sells a seat remembers
export const SELL_PENDING_MAX = 16;
const SELL_CHECKED_MAX = 65536;
// kanban #1933, #1969: the rounds whose parsed certified book a seat keeps (the least recently read goes first)
const REPLAY_ROUNDS_MAX = 64;
// at most this many pending items of one seat's proposal are read by a leader (kanban #1934, #1971, #2004)
const PENDING_PER_PROPOSAL = 64;
/** The void asks of lapsed batches, and as many decisions on them, on their way to one seat at a time (kanban #3757). */
const VOID_CONCURRENCY = 8;
/** Runs what it is handed in order, at most `n` at a time. */
const atMost = (n) => {
  const waiting = [];
  let running = 0;
  const next = () => {
    if (running >= n || !waiting.length) return;
    running++;
    waiting.shift()().finally(() => { running--; next(); });
  };
  return (f) => new Promise((resolve, reject) => { waiting.push(() => Promise.resolve().then(f).then(resolve, reject)); next(); });
};
// A SIGNATURE LIST IS BOUNDED WHERE IT IS COUNTED (kanban #2175, #2253; audit a44 refute of #1686): #counted tries at most
// SIG_TRIES_PER_SEAT signatures per seat and at most that many times the round's seats in one call, whatever list it is handed - a round
// seat's padded void-ask certificate or padded proposal `pending` list held the leader's event loop 15.6 s and 29.2 s.
export const SIG_TRIES_PER_SEAT = 2;
// the pending batches one proposal is read for: one item per k, at most this many k (an honest seat holds one or two pending)
export const PROPOSAL_PENDING_MAX = 16;
// ONE PEER'S /book-certificates ANSWER IS BOUNDED WHERE IT IS TAKEN (kanban #2485; a44 refute of #1686): #take tries one certificate per
// k of an answer and at most SYNC_TAKE_MAX certificates not held here, yielding the event loop every SYNC_TAKE_YIELD of them - one round
// seat's answer of 20,000 junk-signed certificates for one k held the reading seat's loop 19.1 s (one leaderSig verify each) and its
// honest peers' answers timed out. What is left of a long honest list is read on the next pass (the cursor stays below it).
export const SYNC_TAKE_MAX = 256;
// ONE PEER'S /book-certificates ANSWER IS READ IN PAGES (kanban #3960, audit entry a9-3-1): the whole certified book in one body passed the
// BODY_MOST a seat reads after ~2.5 min of one order's 1-msat sells (300 batches of 112: 9.4 MB), so every peer's first read of the round
// threw, no read heard the threshold and the book never settled. A reader asks `page=1` and a seat that knows it answers at most
// BOOK_PAGE_BYTES of certificates with `more: true` when it stopped early; the reader asks again after the page's last k, inside the same
// timeout, while its cursor follows (a page it cannot take whole stops the read there: the next pass goes on from the cursor, as #2485).
// A seat that does not know `page` answers the whole list as before.
export const BOOK_PAGE_BYTES = Math.floor(BODY_MOST / 4);
/** The ids all proposals of one set name together before padded ones are left out (kanban #6500): half the body a peer's door takes, 67 bytes an id in JSON. */
const REPORT_IDS_MOST = Math.floor(BODY_MOST / 2 / 67);
export const SYNC_TAKE_YIELD = 32;
// A ROUND WHOSE SEATS DO NOT ANSWER IS NOT READ AGAIN EVERY SWEEP (kanban #3914, measured 2026-11-28: 275 market rounds at one seat with two dead
// seats in their committee never heard a threshold, and every settle sweep - 60 s at most - asked every other seat of each again: ~11 MB/min from
// one external seat into the seat host's seven seats). A failed read waits SYNC_RETRY_FIRST_MS, doubling to SYNC_RETRY_MAX_MS; a round failing for
// SYNC_GIVE_UP_MS is not read again (until a restart, or a forced read). A peer that failed SYNC_PEER_FAILS reads in a row (any round) is
// skipped, counted unheard, for SYNC_PEER_SKIP_MS doubling to SYNC_PEER_SKIP_MAX_MS. A read that reaches the threshold clears its round.
export const SYNC_RETRY_FIRST_MS = Number(process.env.ARENA_SYNC_RETRY_FIRST_MS || 30000);
export const SYNC_RETRY_MAX_MS = Number(process.env.ARENA_SYNC_RETRY_MAX_MS || 600000);
export const SYNC_GIVE_UP_MS = Number(process.env.ARENA_SYNC_GIVE_UP_MS || 86400000);
export const SYNC_PEER_FAILS = 3;
export const SYNC_PEER_SKIP_MS = 60000;
export const SYNC_PEER_SKIP_MAX_MS = 1800000;

export class OrderBook {
  constructor(round, { plugins, peersFor = () => [], peerKeysOf = () => [], fetcher = (u, o) => fetch(u, o), now = () => Date.now(), intervalMs = Number(BATCH_MS), feesFor = null,
    syncTimeoutMs = 4000, fetchTimeoutMs = BATCH_FETCH_MS, maxLagMs = null, poolCapFor = null } = {}) {
    this.round = round;
    // THE ROUND'S GROSS CEILING (kanban #1329): `poolCapFor(contract, roundIdBytes)` -> max_round_pool in sat, or null (no ceiling: a test network)
    this.poolCapFor = poolCapFor;
    // A LEADER'S PEER THAT DOES NOT ANSWER does not hold the batch up (kanban #1150: the proposal fetches had no timeout)
    this.fetchTimeoutMs = fetchTimeoutMs;
    // HOW FAR BEHIND NOW A BATCH IS STILL SIGNED (kanban #1150: no bound on k - a leader could post a back-dated free k once the outcome
    // was known): its cutoff no more than this before now - two intervals and one peer's answer (null: from the interval in force)
    this.lagMs = maxLagMs;
    // how long a seat waits for another seat's certified batches before it settles (sync, kanban #740)
    this.syncTimeoutMs = syncTimeoutMs;
    // THE FEES IN FORCE AT A ROUND: `feesFor(contract)` -> the fee set at its census height (server.js, funding-book.js
    // feesAt). A market that pays the protocol reserve (its terms name one) trades at that set's market rates
    this.feesFor = feesFor;
    this.plugins = plugins;
    this.peersFor = peersFor;
    this.peerKeysOf = peerKeysOf;   // (roundIdBytes) => [{ url, key }]: whose address each of them is
    this.fetcher = fetcher;
    this.now = now;
    this.intervalMs = intervalMs;
    this.db = round.db;
  }

  /** The round's market: a two-outcome attested game this seat hosts; its rates and its seats. */
  market(roundIdBytes) {
    const row = this.round.get(roundIdBytes);
    if (!row) return refuse('this node holds no such round', 404);
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const found = pluginForRound(contract, this.plugins);
    if (!found.ok || !found.attested) return refuse('that round is not a market this node hosts');
    // a round of a template counts its own outcomes (feature 5)
    if ((marketOfRound(found.plugin.manifest, contract).outcomes || []).length !== 2) return refuse('the order book trades a two-outcome market (Up / Down)');
    // A SCALAR MARKET'S BOOK (§0A.7e): its two sides trade as any two outcomes do; at resolution a LONG share is worth
    // (V - low) / (high - low) of a sat and a SHORT share the rest (book-ledger.js bookSettlement `scalar`)
    const m = found.plugin.manifest;
    return { ok: true, contract, manifest: m, ...marketRates(m, typeof this.feesFor === 'function' ? this.feesFor(contract) : null),
      needed: receiptsNeeded(contract.gameVerifySlots), seats: contract.nodes.map(toHex) };
  }

  /**
   * WHETHER THAT ROUND IS AN ORDER BOOK, THE SAME AT EVERY SEAT (§0A.7b, RULED 2026-11-10 kanban #1417, audit 5 #1411): "a round is a book iff a
   * threshold-certified batch holds an order". It was "an order this seat has seen the stake of" - a fact each seat learns at its own time, so a
   * round holding backed orders and backed plain picks was planned as a book at one seat and a pool at another (no threshold), and one type's
   * stakes waited for their lock timeout. A batch takes only orders whose locks its signers verified (#check), so a lockless order makes no book.
   */
  isBook(roundIdBytes) {
    const m = this.market(roundIdBytes);
    if (!m.ok) return false;
    // A ROUND THAT NAMES ITS KIND IS THAT KIND (kanban #1425): its door took only that type, so nothing is read from the batches
    if (m.contract.marketKind) return m.contract.marketKind === 'book';
    if (!this.holdsCertifiedOrder(roundIdBytes)) return false;
    // POOL FIRST (kanban #3854, ruling comment 11620, protocol 35): a backed plain pick makes the round a pool, whatever orders were certified -
    // one late minimum order no longer refunds every plain pick. Rounds below 35 keep #1417 option B. From 38 (kanban #3948) the kind is the
    // certified batches' alone: a pick backed after the first certified order no longer turns the traded book into a pool (#poolFirst false).
    return !this.#poolFirst(roundIdBytes, m.contract);
  }

  /** Kanban #3854: a round of protocol 35..37 holding a plain pick whose stake this seat saw (the set its settlement counts): a pool, settled.
   *  From 38 (kanban #3948) nothing read live decides the kind: the certified order batches alone (isBook), the backed pick only what a seat signs. */
  #poolFirst(roundIdBytes, contract) {
    return poolsFirst(contract.protocolVersion) && !kindByCertificate(contract.protocolVersion) && this.#backedPlainPick(roundIdBytes) !== null;
  }

  /** A plain pick of the round whose stake this seat saw (a free one counts as backed): its entry id in hex, or null (kanban #3854, #3948). */
  #backedPlainPick(roundIdBytes) {
    const x = this.round.entriesOf(roundIdBytes).find((y) => !isOrder(y.entry)
      && (y.entry.stakeMsat === 0n || typeof this.round.stakeSeen !== 'function' || !!this.round.stakeSeen(y.entryId)));
    return x ? toHex(x.entryId) : null;
  }

  /** #1417 option B: a certified batch of the round holds an order - the round's kind below protocol 35 and from 38 (kanban #3948), and the
   *  entry door's (kanban #3854: the door stays as it was, ruling comment 11620). */
  holdsCertifiedOrder(roundIdBytes) {
    return this.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND certificate IS NOT NULL').all(Buffer.from(roundIdBytes))
      .some((r) => { try { return (JSON.parse(r.record).orders || []).length > 0; } catch { return false; } });
  }

  /** Whether that round takes orders at this seat (an order whose stake it saw, kanban #1270): when its book is worth reading from the other seats. */
  takesOrders(roundIdBytes) {
    const m = this.market(roundIdBytes);
    return m.ok && this.round.entriesOf(roundIdBytes).some((x) => isOrder(x.entry) && (x.entry.stakeMsat === 0n || typeof this.round.stakeSeen !== 'function' || !!this.round.stakeSeen(x.entryId)));
  }

  leaderOf(contract, k) { return contract.nodes[Number(BigInt(k) % BigInt(contract.nodes.length))]; }

  leads(roundIdBytes, k) {
    const row = this.round.get(roundIdBytes);
    return !!row && toHex(this.leaderOf(decodeRoundContract(new Uint8Array(row.contract)), k)) === toHex(this.round.pubkey);
  }

  cutoffOf(k) { return (Number(k) + 1) * this.intervalMs; }

  /** Batch k's limit, the rulings' D (16093, 16094: its maxLag, and the same seat's next turn); a set of k posted after it is signed nowhere (16873). */
  #limitOf(m, k) { return this.cutoffOf(k) + Math.min(this.maxLagMs, m.contract.nodes.length * this.intervalMs); }

  /** Why this seat, its clock at `now`, signs no set of k: past k's limit D (ruling 16873, kanban #5844). Null at or before D. */
  #pastLimit(m, k, now) {
    const cutoff = this.cutoffOf(k), limit = this.#limitOf(m, k);
    return now > limit ? refuse(`batch ${k}'s cutoff was ${now - cutoff} ms ago: a batch is signed no later than ${limit - cutoff} ms after its cutoff`) : null;
  }

  /** How far behind now a batch's cutoff may be when this seat signs it (kanban #1150). */
  get maxLagMs() { return this.lagMs === null || this.lagMs === undefined ? 2 * this.intervalMs + this.fetchTimeoutMs : this.lagMs; }

  /** Batch k's state at this seat (BATCH). */
  batchState(roundIdBytes, k) { return this.#state(Buffer.from(roundIdBytes), Number(k)); }

  #state(rid, k) {
    if (this.db.prepare('SELECT 1 FROM market_batch_voids WHERE round_id = ? AND k = ?').get(rid, k)) return BATCH.VOID;
    const row = this.db.prepare('SELECT own_sig, certificate FROM market_batches WHERE round_id = ? AND k = ?').get(rid, k);
    if (row && row.certificate) return BATCH.CERTIFIED;
    if (row && row.own_sig) return BATCH.SIGNED;
    if (this.db.prepare('SELECT 1 FROM market_batch_declines WHERE round_id = ? AND k = ?').get(rid, k)) return BATCH.DECLINED;
    return BATCH.ABSENT;
  }

  /**
   * THE ONE TRANSITION (kanban #1150): batch k to `to`, compare-and-set - in one transaction the state is read again, the move must be
   * one of BATCH_MOVES from it and `guard(from)` must pass (it answers a refusal or null), then `write(from)` runs. Nothing leaves this
   * seat before its state is committed: a signature, a decline or a void is handed out only after its move answered ok.
   */
  #move(rid, k, to, { guard = () => null, write = () => {} } = {}) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const from = this.#state(rid, k);
      if (!BATCH_MOVES[from].includes(to)) { this.db.exec('ROLLBACK'); return { ...refuse(`batch ${k} is ${from} at this seat: it cannot become ${to}`), from }; }
      const no = guard(from);
      if (no) { this.db.exec('ROLLBACK'); return { ...no, from }; }
      write(from);
      this.db.exec('COMMIT');
      return { ok: true, from };
    } catch (e) {
      this.db.exec('ROLLBACK');
      if (e instanceof Conflict) return refuse(e.message);
      throw e;
    }
  }

  /** An order's locks were verified here: it is tradable from now (the lock doors call this). */
  noteTradable(roundIdBytes) { if (this.market(roundIdBytes).ok) this.#syncTradable(roundIdBytes); }

  /** The orders of a round that are tradable here: entries with a limit price whose two locks this seat verified. */
  #syncTradable(roundIdBytes) {
    const put = this.db.prepare('INSERT OR IGNORE INTO market_orders (order_id, round_id, body, received_ms, batch) VALUES (?, ?, ?, ?, NULL)');
    // ONLY THE ENTRIES NOT IN THE BOOK YET (kanban #576, profiled 2026-10-23 00:5xZ on test host seat 1: every batch proposal decoded
    // every entry of the round and read both its locks, 2.7 s of processor in 90 s, for rows the insert then ignored)
    // AND ONLY THOSE WITH A STAKE LOCK HERE (kanban #4183, audit #4138 q90-outsider-entry-1): a lockless order never reaches market_orders, so every
    // proposal, #check, sell and lock decoded each one again and read its locks - a stranger's free orders grew every seat's batch work without bound.
    // The rows are read from the round's stake locks (stake_locks_by_round), which cost sats; an order without one is not tradable anyway.
    // CROSS JOIN keeps that order (kanban #5821: without ANALYZE SQLite drove a plain JOIN from entries, every lockless one included), and
    // NOT EXISTS skips an order already in the book at its lock, before its entry is read.
    const fresh = this.db.prepare('SELECT e.entry_id AS entry_id, e.contract AS contract FROM stake_locks s CROSS JOIN entries e ON e.entry_id = s.entry_id '
      + 'WHERE s.round_id = ? AND e.round_id = ? AND e.entry_id NOT IN (SELECT entry_id FROM market_cancels) '
      + 'AND NOT EXISTS (SELECT 1 FROM market_orders m WHERE m.order_id = lower(hex(s.entry_id)) AND m.round_id = ?) ORDER BY e.entry_id')
      .all(Buffer.from(roundIdBytes), Buffer.from(roundIdBytes), Buffer.from(roundIdBytes));
    // A MARKET ROUND'S GROSS UNDER §5A.10's CEILING (§0A.7b RULED 2026-11-07, kanban #1293/#1329): an order whose stake would take the round's
    // tradable volume past max_round_pool of its census is not tradable here - in entry id order, as every seat holding the same entries reads them
    let cap = null, filledMsat = 0n;
    if (typeof this.poolCapFor === 'function' && fresh.length) {
      try { const m = this.market(roundIdBytes); cap = m && m.ok ? this.poolCapFor(m.contract, roundIdBytes) : null; } catch { cap = null; }
      if (cap !== null && cap !== undefined) for (const r of this.db.prepare('SELECT order_id FROM market_orders WHERE round_id = ?').all(Buffer.from(roundIdBytes))) {
        try { const e = decodeEntryContract(new Uint8Array(this.round.entry(fromHex(r.order_id)))); filledMsat += BigInt(e.stakeMsat || 0n); } catch { /* not read: not counted */ }
      }
    }
    for (const r of fresh) {
      const entryId = new Uint8Array(r.entry_id);
      // a stored row that no longer decodes is not in its round (kanban #1889, round.js decodedEntryRows): one such row must not stop every batch
      let entry; try { entry = decodeEntryContract(new Uint8Array(r.contract)); } catch { continue; }
      if (!isOrder(entry)) continue;
      const stake = this.round.stakeLock(entryId);
      const fee = this.round.feeLock ? this.round.feeLock(entryId) : null;
      if (!stake || (entry.feeMsat > 0n && !fee)) continue;
      if (cap !== null && cap !== undefined && filledMsat + BigInt(entry.stakeMsat || 0n) > BigInt(cap) * 1000n) continue;
      filledMsat += BigInt(entry.stakeMsat || 0n);
      put.run(toHex(entryId), Buffer.from(roundIdBytes), '', Math.max(stake.verifiedMs || 0, fee ? fee.verifiedMs || 0 : 0));
    }
  }

  /** THE VOLUME A MARKET ROUND HOLDS AS ORDERS (kanban #1329): the stakes of its orders in the book, in sat - what counts into its source committee's exposure. */
  filledSats(roundIdBytes) {
    let msat = 0n;
    for (const r of this.db.prepare('SELECT order_id FROM market_orders WHERE round_id = ?').all(Buffer.from(roundIdBytes))) {
      try { msat += BigInt(decodeEntryContract(new Uint8Array(this.round.entry(fromHex(r.order_id)))).stakeMsat || 0n); } catch { /* not read: not counted */ }
    }
    return msat / 1000n;
  }
  /** Every round this book holds orders of (round ids, bytes). */
  marketRoundIds() { return this.db.prepare('SELECT DISTINCT round_id FROM market_orders').all().map((r) => new Uint8Array(r.round_id)); }

  /** The entry an order, cancel or sell names - an order of that round this seat holds - or why not. */
  #orderEntry(roundIdBytes, entryHex) {
    if (!isHex(entryHex, 32)) return refuse('an entry id is 32 hex bytes', 400);
    const raw = this.round.entry(fromHex(entryHex));
    if (!raw) return { ...refuse(`this seat holds no entry ${entryHex.slice(0, 16)}`), missingEntry: true };
    // A STORED ORDER THAT NO LONGER DECODES (kanban #2036, #1889, #1489 v1-refute-3 s3): taken by the build before settle-2 with an
    // off-curve website key. Refused by name, never thrown - thrown, it stopped ledger() for every caller (each new batch's #check,
    // every sell, GET /book, the settlement's #bookPlan), so the market neither traded on nor settled. `undecodable` lets the ledger
    // tell it from an order this seat lacks.
    let entry;
    try { entry = decodeEntryContract(raw); } catch (e) { return { ...refuse(`that order no longer decodes: ${e.message}`), undecodable: true }; }
    if (toHex(entry.roundId) !== toHex(roundIdBytes)) return refuse('that entry is in another round');
    if (!isOrder(entry)) return refuse('that entry is not an order (it names no limit price)');
    return { ok: true, entry };
  }

  /** A cancel, checked: signed by its order's session key over cancelId. */
  #cancelStands(roundIdBytes, c) {
    if (!c || !isHex(c.signature, 64)) return refuse('a cancel is { entry, signature }', 400);
    const o = this.#orderEntry(roundIdBytes, c.entry);
    if (!o.ok) return o;
    const id = cancelId({ roundId: roundIdBytes, entryId: fromHex(c.entry) });
    if (!verifyEd(fromHex(c.signature), id, o.entry.sessionPubkey)) return refuse('that cancel is not signed by its order\'s session key', 403);
    return { ok: true, id: toHex(id) };
  }

  // A SELL IS VERIFIED ONCE (kanban #1547): the leader checked every pending sell's Ed25519 signature again for each seat's proposal and
  // again in the ledger - 3000 sells of one entry on seven seats made lead() take 39 s and its own batch past the 2 s signing limit.
  // A sell that stood is kept here by its whole body (round, fields and signature), at most SELL_CHECKED_MAX of them, oldest out first.
  #sellChecked = new Map();
  /** A sell, checked: a whole cent, signed by its entry's session key over sellId (what it holds is the ledger's question). */
  #sellStands(roundIdBytes, s) {
    if (!sellReads(s))
      return refuse('a sell is { entry, outcome, price, sharesMsat, nonce, signature }', 400);
    const key = [toHex(roundIdBytes), s.entry, s.outcome, s.price, s.sharesMsat, s.nonce, s.signature].map(String).join('|');
    const kept = this.#sellChecked.get(key);
    if (kept) return { ok: true, id: kept.id, sell: { ...kept.sell } };
    const x = this.#sellVerify(roundIdBytes, s);
    if (x.ok) { this.#sellChecked.set(key, x); if (this.#sellChecked.size > SELL_CHECKED_MAX) this.#sellChecked.delete(this.#sellChecked.keys().next().value); }
    return x.ok ? { ok: true, id: x.id, sell: { ...x.sell } } : x;
  }
  #sellVerify(roundIdBytes, s) {
    const o = this.#orderEntry(roundIdBytes, s.entry);
    if (!o.ok) return o;
    const price = BigInt(s.price);
    if (price < 1n || price >= PRICE_SCALE || price % TICK !== 0n) return refuse(`a sell price is a whole cent below 1: ${s.price} is not`);
    let id;
    try { id = sellId({ roundId: roundIdBytes, entryId: fromHex(s.entry), outcome: s.outcome, price, sharesMsat: BigInt(s.sharesMsat), nonce: BigInt(s.nonce) }); }
    catch (e) { return refuse(e.message, 400); }
    if (!verifyEd(fromHex(s.signature), id, o.entry.sessionPubkey)) return refuse('that sell is not signed by its entry\'s session key', 403);
    return { ok: true, id: toHex(id), sell: { id: toHex(id), entry: s.entry, outcome: s.outcome, price, sharesMsat: BigInt(s.sharesMsat) } };
  }

  /** POST /cancel or POST /sell of a book entry: kept here until a batch carries it; refused after the market closed. */
  ask(roundIdBytes, kind, body) {
    const m = this.market(roundIdBytes);
    if (!m.ok) return m;
    if (BigInt(this.now()) >= m.contract.entryCloseMs) return refuse(`the market closed at ${new Date(Number(m.contract.entryCloseMs)).toISOString()}: no ${kind} after it`);
    if (kind === 'cancel' && !cancelShaped(body)) return refuse('a cancel is { entry, signature }', 400);   // kanban #6417
    if (kind === 'sell' && !sellShaped(body)) return refuse('a sell is { entry, outcome, price, sharesMsat, nonce, signature }', 400);
    const c = kind === 'cancel' ? this.#cancelStands(roundIdBytes, body) : this.#sellStands(roundIdBytes, body);
    if (!c.ok) return c;
    // A CANCEL IS FINAL FOR ITS ENTRY (kanban #2283): cancelId is one id per entry, so a second cancel is the same event - once a batch
    // carried it, no leader carries it again. A sell placed after it rested where no door could take it out, and the door answered
    // "inNextBatch" for a cancel no batch would carry. Now a sell of an entry with a cancel here is refused, and a cancel already in a
    // batch says which one instead of promising the next.
    const rid = Buffer.from(roundIdBytes);
    const cancelRow = this.db.prepare("SELECT batch FROM market_book_events WHERE round_id = ? AND kind = 'cancel' AND entry_id = ?").get(rid, String(body.entry));
    if (kind === 'sell' && cancelRow) return refuse(`that entry's cancel is ${cancelRow.batch === null ? 'waiting for a batch' : `in batch ${cancelRow.batch}`}: a cancelled entry sells nothing more`);
    if (kind === 'cancel' && cancelRow && cancelRow.batch !== null) return refuse(`that cancel is already carried by batch ${cancelRow.batch}`);
    if (kind === 'sell') {
      // A SELL ONLY OF AN ORDER IN THE BOOK HERE, AND A FEW AT A TIME (kanban #1526: a stranger's lockless order - no sat spent - signed
      // thousands of sells, each nonce a new row, and every leader's lead() went quadratic over them): its locks verified at this seat
      // (tradable), and no more than MAX_UNBATCHED_SELLS of its sells waiting for a batch here
      const tradable = this.db.prepare('SELECT 1 FROM market_orders WHERE order_id = ? AND round_id = ?');
      if (!tradable.get(String(body.entry), rid)) { this.#syncTradable(roundIdBytes); if (!tradable.get(String(body.entry), rid)) return refuse('that order is not tradable at this seat: its locks are not verified here, it holds nothing to sell'); }
      const held = this.db.prepare('SELECT 1 FROM market_book_events WHERE event_id = ?').get(c.id);
      const waiting = this.db.prepare("SELECT count(*) AS n FROM market_book_events WHERE round_id = ? AND kind = 'sell' AND entry_id = ? AND batch IS NULL").get(rid, String(body.entry)).n;
      if (!held && waiting >= MAX_UNBATCHED_SELLS) return refuse(`that order has ${waiting} sells waiting for a batch at this seat: at most ${MAX_UNBATCHED_SELLS}`, 429);
      const b = this.#sellBacked(roundIdBytes, c); if (!b.ok) return b;   // kanban #1547: and its entry holds an unsold share of that outcome
    }
    // ONLY THE FIELDS IT IS (kanban #3938, audit entry a9-1-1): the whole body was kept, so two validly signed sells carrying ~4.5 MiB in an
    // extra field each pushed every seat's GET /batch-proposal (and a leader's record) past the 8 MiB a peer reads - the market's batches
    // never certified. A cancel is kept as { entry, signature }, a sell as its six signed-over fields; nothing else is stored or served
    const kept = kind === 'cancel' ? { entry: body.entry, signature: body.signature }
      : { entry: body.entry, outcome: body.outcome, price: body.price, sharesMsat: body.sharesMsat, nonce: body.nonce, signature: body.signature };
    const fresh = this.db.prepare('INSERT OR IGNORE INTO market_book_events (event_id, round_id, kind, entry_id, body, received_ms, batch) VALUES (?, ?, ?, ?, ?, ?, NULL)')
      .run(c.id, Buffer.from(roundIdBytes), kind, String(body.entry), JSON.stringify(kept), this.now()).changes === 1;
    return { ok: true, id: c.id, fresh };
  }

  /**
   * A SELL AT THE DOOR (kanban #1547): ask() kept any signed sell - a fresh nonce a fresh sell, no bound per entry - and a sell its
   * entry could not back was left out of every batch by the leader's ledger but stayed unbatched at every seat until the close, handed
   * to the leader again in every proposal (3000 of one entry stalled every later batch of the market). Now a sell is refused here when
   * the certified ledger shows its entry holds no unsold share of that outcome, and one entry keeps at most SELL_PENDING_MAX sells
   * unbatched at this seat.
   * NOR ONE BEYOND WHAT ITS ENTRY HAS NOT YET OFFERED (RULED #7418 point 5, comment 21027): by the certified book, less its resting sells. The sells that wait here
   * are not counted: of a player's two that cannot both stand each seat kept the one it heard first, and too few held either for a set to carry it.
   * While a batch is undecided here its fills may back the sell, so it is taken as before: what it cannot back a set leaves out.
   */
  #sellBacked(roundIdBytes, c) {
    const rid = Buffer.from(roundIdBytes);
    if (this.db.prepare('SELECT 1 FROM market_book_events WHERE event_id = ?').get(c.id)) return { ok: true };
    const pending = this.db.prepare("SELECT COUNT(*) AS n FROM market_book_events WHERE round_id = ? AND kind = 'sell' AND entry_id = ? AND batch IS NULL").get(rid, c.sell.entry).n;
    if (pending >= SELL_PENDING_MAX) return refuse(`entry ${c.sell.entry.slice(0, 16)} has ${pending} sells waiting for a batch at this seat: at most ${SELL_PENDING_MAX}`, 429);
    if (this.#standsOn(roundIdBytes, {})('sell', c.sell)) return { ok: true };
    const p = this.ledger(roundIdBytes).positions.get(c.sell.entry), o = c.sell.outcome;
    if (!p || p.shares[o] <= p.shares[1 - o]) return refuse(`entry ${c.sell.entry.slice(0, 16)} holds no unsold share of outcome ${o} in the certified book: nothing to sell`);
    if (this.pending(roundIdBytes, { lapsedOut: true }).length) return { ok: true };
    return refuse(`entry ${c.sell.entry.slice(0, 16)} has not ${c.sell.sharesMsat} msat of outcome ${o} left to offer: it holds ${p.shares[o] - p.shares[1 - o]} unsold in the certified book, less what its resting sells offer`);
  }

  /**
   * THE DOOR'S RULES ON A PEER'S PROPOSAL, BEFORE ANY SIGNATURE IS CHECKED (kanban #1728, #1797, a bypass of #1547): ask() refused an
   * unbacked sell and bounded one entry's pending sells, but the leader took every sell a seat's GET /batch-proposal handed it and
   * verified each one's Ed25519 signature - a fresh nonce a cache miss, and a refused verify never cached. One seat serving 3000 sells
   * of an entry holding nothing (or signed by a stranger's key) made lead() take about 4 s and the batch pass its 2 s signing limit,
   * every batch. Now, per proposal: a sell whose entry holds no unsold share of that outcome in this leader's certified ledger is dropped
   * (a Map lookup), and at most SELL_PENDING_MAX sells per entry are kept (the lowest ids). The verify work of a batch is bounded by
   * seats x backed entries x SELL_PENDING_MAX. A sell dropped here stays unbatched where it is held; nothing honest is lost - an
   * honest seat keeps at most SELL_PENDING_MAX per entry, of entries its certified ledger backs. Not a protocol rule: what the leader
   * proposes is checked by every seat as before.
   */
  #sellsWorthChecking(roundIdBytes, L, list) {
    if (!Array.isArray(list) || !list.length) return [];
    const byEntry = new Map();
    for (const s of list) {
      if (!sellShaped(s) || !isHex(s.entry, 32) || !isHex(s.signature, 64)) continue;
      if (L.ok) {
        const p = L.positions.get(s.entry);
        const o = Number(s.outcome);
        const unsold = p && (o === 0 || o === 1) ? p.shares[o] - p.shares[1 - o] : 0n;
        if (unsold <= 0n) continue;
      }
      let id;
      try { id = toHex(sellId({ roundId: roundIdBytes, entryId: fromHex(s.entry), outcome: s.outcome, price: BigInt(s.price), sharesMsat: BigInt(s.sharesMsat), nonce: BigInt(s.nonce) })); }
      catch { continue; }
      if (!byEntry.has(s.entry)) byEntry.set(s.entry, []);
      byEntry.get(s.entry).push([id, s]);
    }
    const out = [];
    for (const xs of byEntry.values()) {
      xs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const seen = new Set();
      for (const [id, s] of xs) { if (seen.has(id)) continue; seen.add(id); out.push(s); if (seen.size >= SELL_PENDING_MAX) break; }
    }
    return out;
  }

  /**
   * WHAT STANDS ON TOP OF A SET (RULED #7418, comment 21027, an exception to #4418): (kind, body) -> boolean, by the certified book here with the set applied.
   * The leader fills its set with it, each signer judges with it what a set leaves out. A cancel stands when the book or the set holds its order. A sell stands
   * when neither holds a cancel of its entry and the entry still holds that many shares unsold: after its resting sells, the set's, and each sell this function
   * said stands. A book that cannot be read excuses nothing.
   */
  #standsOn(roundIdBytes, { orders = [], cancels = [], sells = [] }) {
    const L = this.ledger(roundIdBytes);
    if (!L.ok) return () => true;
    const inSet = new Set(orders), leaving = new Set(cancels.map((c) => c.entry)), sold = new Map();
    const key = (s) => `${s.entry}|${s.outcome}`;
    const offered = (s) => (L.offered.get(key(s)) || 0n) + (sold.get(key(s)) || 0n);
    const sell = (s) => sold.set(key(s), (sold.get(key(s)) || 0n) + BigInt(s.sharesMsat));
    for (const s of sells) sell(s);
    return (kind, x) => {
      const p = L.positions.get(x.entry);
      if (kind === 'cancel') return !!p || inSet.has(x.entry);
      if (!p || p.cancelled || leaving.has(x.entry) || offered(x) + BigInt(x.sharesMsat) > p.shares[x.outcome] - p.shares[1 - x.outcome]) return false;
      sell(x);
      return true;
    };
  }

  /** The cancels and sells of `xs` that read, by id. */
  #eventsById(roundIdBytes, xs) { return new Map(readEvents(xs).map((x) => [this.#idsOf(roundIdBytes, { orders: [], [`${x.kind}s`]: [x.body] })?.[0], x])); }

  /** GET /batch-proposal: this seat's unbatched orders, cancels and sells before batch k's cutoff, and its pending batches. */
  proposal(roundIdBytes, k) {
    this.#syncTradable(roundIdBytes);
    const cutoff = this.cutoffOf(k);
    const rid = Buffer.from(roundIdBytes);
    // THE ROUND READ ONCE PER ANSWER (kanban #5950, profiled 2026-12-19 on a test seat: round.get and its contract decode ran twice per
    // GET /batch-proposal, for the close and for the events rule): null when the round is not held or its contract does not read
    let contract = null;
    try { const row = this.round.get(roundIdBytes); contract = row ? decodeRoundContract(new Uint8Array(row.contract)) : null; } catch { contract = null; }
    // an order tradable here only after the market closed is in no batch (kanban #1150: a late lock filled against resting orders)
    const orders = this.db.prepare('SELECT order_id FROM market_orders WHERE round_id = ? AND batch IS NULL AND received_ms < ? ORDER BY order_id')
      .all(rid, Math.min(cutoff, contract ? Number(contract.entryCloseMs) : Infinity)).map((r) => r.order_id);
    // A CANCEL IS PROPOSED ONLY ONCE ITS ORDER IS IN THE BOOK HERE (kanban #1798, skeptic of #1489 fix:attest:2 791ecbbab): lead() leaves
    // out a cancel whose order neither the book nor its set holds, so a stranger's cancel of a lockless order (no sat spent, tradable at no
    // seat) stayed in every seat's proposal of every batch until the close, verified again per proposal at every lead - 250 of them made
    // each lead take ~41 ms instead of ~6 ms (the #1547 shape). The cancel is still kept (one per entry, its id is cancelId): when the
    // order's locks are verified here later it is proposed from then on, so a player's cancel that came before the lock is not lost.
    const events = this.db.prepare('SELECT kind, body FROM market_book_events WHERE round_id = ? AND batch IS NULL AND received_ms < ? '
      + "AND (kind <> 'cancel' OR lower(entry_id) IN (SELECT order_id FROM market_orders WHERE round_id = ?)) ORDER BY received_ms, event_id").all(rid, cutoff, rid);
    const pending = this.db.prepare('SELECT k, batch_id, record, own_sig, reports FROM market_batches WHERE round_id = ? AND certificate IS NULL ORDER BY k').all(rid)
      .map((r) => ({ k: String(r.k), batchId: r.batch_id, record: OrderBook.served(r), ownSig: r.own_sig }));
    // SIGNED, AND REMEMBERED (§0A.7b.5 RULED 2026-11-07, kanban #1313/#1330): the seat signs its answer - the orders it reports for batch k before
    // the cutoff - and keeps them, so it refuses a batch that leaves one out (#signGuard): omission by the leader was silence, and a free look at
    // the uniform price. Only once the cutoff has passed: what it reports then is what the batch must carry.
    if (this.now() >= cutoff && orders.length) {
      this.db.exec('CREATE TABLE IF NOT EXISTS market_reported (round_id BLOB NOT NULL, k INTEGER NOT NULL, order_id TEXT NOT NULL, PRIMARY KEY (round_id, k, order_id))');
      const put = this.db.prepare('INSERT OR IGNORE INTO market_reported (round_id, k, order_id) VALUES (?, ?, ?)');
      for (const id of orders) put.run(rid, Number(k), id);
    }
    // NO MORE THAN A LEADER READS (kanban #7418): a named cancel or sell it did not read is left out of its set, and the seats refuse that set. Past that many the
    // oldest that stand here go first, so sells that never can keep out no other; the rest is named once those are carried
    const toName = (kind) => {
      // (a row an older build kept with a field of another type is not served, kanban #6417)
      const held = events.filter((e) => e.kind === kind).map((e) => JSON.parse(e.body)).filter(kind === 'cancel' ? cancelShaped : sellShaped), of = new Map();
      if (held.length <= MAX_UNBATCHED_SELLS) return held;
      const stands = this.#standsOn(roundIdBytes, { orders }), first = new Set(held.filter((x) => stands(kind, x)));
      return [...first, ...held.filter((x) => !first.has(x))].filter((x) => { of.set(x.entry, (of.get(x.entry) || 0) + 1); return of.get(x.entry) <= MAX_UNBATCHED_SELLS; }).slice(0, MAX_PROPOSAL_SELLS);
    };
    const cancels = toName('cancel'), sells = toName('sell');
    // THE CANCELS AND SELLS IT HOLDS, NAMED AND SIGNED TOO (RULED #4418, kanban #4164; version 40): a leader dropped a cancel every seat held before
    // the cutoff and the cancelled order filled against a colluder. The proposal names their ids; a batch omitting one the threshold of the carried
    // proposals name is refused (#reportsShown), as an omitted order is (#4361).
    let eventIds = null;
    try { if (contract && proposesEvents(contract)) eventIds = this.#idsOf(roundIdBytes, { orders: [], cancels, sells }); } catch { eventIds = null; }
    if (eventIds && this.now() >= cutoff && eventIds.length) {
      this.db.exec('CREATE TABLE IF NOT EXISTS market_reported_events (round_id BLOB NOT NULL, k INTEGER NOT NULL, PRIMARY KEY (round_id, k))');
      this.db.prepare('INSERT OR IGNORE INTO market_reported_events (round_id, k) VALUES (?, ?)').run(rid, Number(k));
    }
    const signature = toHex(signOnce(proposalDigest(roundIdBytes, k, orders, eventIds), this.round.identity.secret));   // kanban #4890: once per answer
    const ridHex = toHex(roundIdBytes);
    const leading = [...this.leadingNow].filter((x) => x.startsWith(`${ridHex}:`)).map((x) => x.slice(ridHex.length + 1));   // kanban #4087
    return { seat: toHex(this.round.pubkey), k: String(k), orders, ...(eventIds ? { events: eventIds, mayLeaveOut: true } : {}), cancels, sells, pending, signature, leading };
  }

  /**
   * NO MORE SELLS THAN AN HONEST LEADER TAKES (kanban #1722, #1791; #2114 for the pending items and the void ask): MAX_PROPOSAL_SELLS of
   * each seat's proposal, MAX_UNBATCHED_SELLS of one order from each - counted before any signature is checked. A refusal, or null.
   */
  #recordTooBig(m, record) {
    const n = m.contract.nodes.length, sl = Array.isArray(record.sells) ? record.sells : [], cl = Array.isArray(record.cancels) ? record.cancels : [];
    if (sl.length > n * MAX_PROPOSAL_SELLS || cl.length > n * MAX_PROPOSAL_SELLS) return refuse(`a batch carries at most ${n * MAX_PROPOSAL_SELLS} sells and as many cancels`, 400);
    const per = new Map();
    for (const s of sl) { const e = String(s && s.entry); per.set(e, (per.get(e) || 0) + 1); if (per.get(e) > n * MAX_UNBATCHED_SELLS) return refuse(`a batch carries at most ${n * MAX_UNBATCHED_SELLS} sells of one order`, 400); }
    return null;
  }

  /** The same id with no item's signature checked (kanban #2819): only to check the leader's signature first; #recordId still checks every item. */
  #recordIdUnchecked(roundIdBytes, record) {
    try {
      const ids = [...record.orders];
      for (const c of record.cancels || []) { if (!c || !isHex(String(c.entry), 32)) return refuse('a cancel is { entry, signature }', 400); ids.push(toHex(cancelId({ roundId: roundIdBytes, entryId: fromHex(String(c.entry)) }))); }
      for (const x of record.sells || []) {
        if (!x || !isHex(String(x.entry), 32) || !/^[0-9]{1,20}$/.test(String(x.price)) || !/^[0-9]{1,20}$/.test(String(x.sharesMsat)) || !/^[0-9]{1,20}$/.test(String(x.nonce)))
          return refuse('a sell is { entry, outcome, price, sharesMsat, nonce, signature }', 400);
        ids.push(toHex(sellId({ roundId: roundIdBytes, entryId: fromHex(String(x.entry)), outcome: x.outcome, price: BigInt(x.price), sharesMsat: BigInt(x.sharesMsat), nonce: BigInt(x.nonce) })));
      }
      return { ok: true, id: toHex(bookBatchId({ roundId: roundIdBytes, k: BigInt(record.k), orderIds: ids })) };
    } catch (e) { return refuse(e.message, 400); }
  }

  /** The id of a batch record: its orders, cancels and sells, by their ids. */
  #recordId(roundIdBytes, record) {
    const ids = [...record.orders];
    const events = [];
    // ONE CANCEL PER ENTRY (kanban #2485): a record naming an entry's cancel twice is refused before its signature is verified again
    const cancelled = new Set();
    for (const c of record.cancels || []) { if (c && cancelled.has(String(c.entry))) return refuse('a batch cancels one entry twice', 400); if (c) cancelled.add(String(c.entry));
      const x = this.#cancelStands(roundIdBytes, c); if (!x.ok) return x; ids.push(x.id); events.push(x.id); }
    const sells = [];
    for (const s of record.sells || []) { const x = this.#sellStands(roundIdBytes, s); if (!x.ok) return x; ids.push(x.id); sells.push(x.sell); events.push(x.id); }
    let id;
    try { id = bookBatchId({ roundId: roundIdBytes, k: BigInt(record.k), orderIds: ids }); } catch (e) { return refuse(e.message, 400); }
    return { ok: true, id: toHex(id), sells, events };
  }

  // THE CERTIFIED BOOK, PARSED ONCE (kanban #1933, #1969, after #1526/#1722/#1791): ledger() replayed every certified batch from 0 on each
  // call - JSON, every order's entry decoded, every sell through #sellStands - and the verified-sell cache lived only in memory. Two
  // minutes of the sell flood 07d81d630 still lets through (16 sells per seat per 500 ms batch) rest 26,880 sells: the first ledger()
  // after a restart checked 26,880 Ed25519 signatures on the event loop (40 s measured), past 65,536 resting the cache thrashed on every
  // call, and a refused POST /sell - never stored, never counted by the 16-waiting cap - cost a whole replay each (130-140 ms), without
  // bound. Now:
  //  - A CERTIFIED RECORD'S SELLS ARE NOT VERIFIED AGAIN: a record reaches market_batches only through #store, after #check -> #recordId
  //    verified every sell's signature here (signing it, or taking its certificate). On replay its fields are parsed and its ids hashed,
  //    as its cancels already were (a cancel of a certified record was never checked again). A sell that does not parse stays out, as before.
  //  - EACH CERTIFIED BATCH IS PARSED ONCE per round (a certified batch never changes: CERTIFIED is for good, kept by k and batch id), and
  //    the ledger of the certified batches alone is kept until the certified set changes (read from the store on each call - k and batch
  //    id of each certified row, no record - so a certificate stored by any door, a late lower k too, is seen). #sellBacked, GET /book,
  //    standing and settlement read that ledger without replaying; a ledger with one more batch on top (lead, a follower's #check) runs
  //    bookLedger over the parsed batches and verifies only that batch's sells.
  // The kept ledger is shared between callers: read it, never change it.
  #parsedBook = new Map();   // round hex -> { batches: Map(k -> { batchId, batch }), intervalMs, state (the kept BookLedgerState, kanban #2086) }
  // PUBLIC READS KEEP THEIR OWN SLOTS (kanban #3836, bypass of #3294, audit r40-attest-1, high): 64 GET /book of rounds that each hold one
  // certified batch (GET /market-rounds lists 200) still pushed the busy round out of #parsedBook, and its next ledger() replayed the
  // whole book from batch 0 (230 ms on the loop). Now a read (GET /book, GET /standing, standing()) uses the round's kept state where
  // #parsedBook holds it, and otherwise keeps it in #readBook, an LRU of its own: a read never evicts a round that lead(), a follower's
  // #check, POST /sell or the settlement plan keep. Those move a round from #readBook into #parsedBook. A slot is taken only after every
  // certified record of the round parsed.
  #readBook = new Map();
  #parsedBatch(roundIdBytes, rec, { verified }) {
    const entries = new Map();
    const entryOf = (id) => { if (!entries.has(id)) entries.set(id, this.#orderEntry(roundIdBytes, id)); return entries.get(id); };
    const orders = [];
    for (const id of rec.orders) {
      const o = entryOf(id);
      // AN ORDER OF A BATCH THAT NO LONGER DECODES (kanban #2036) is left out of that batch, as round.js entriesOf leaves it out of
      // its round: every seat holds the same bytes and the same decoder, so every seat leaves out the same orders and the certified
      // fills stay the same at all of them. Left out, it fills nothing and no settlement claims it; its locks expire back by their
      // own timelock. An order this seat does not hold still refuses the ledger (it is replayed, kanban #620).
      if (!o.ok && o.undecodable) continue;
      if (!o.ok) return refuse(`a batch names an order this seat cannot read: ${o.why}`);
      orders.push({ id, outcome: o.entry.pick, price: BigInt(o.entry.limitPrice), stakeMsat: o.entry.stakeMsat - o.entry.donationMsat, feeMsat: o.entry.feeMsat, expiryMs: o.entry.orderExpiryMs || 0n });
    }
    const sells = [];
    for (const s of rec.sells || []) {
      const x = verified ? this.#sellParsed(roundIdBytes, s, entryOf) : this.#sellStands(roundIdBytes, s);
      if (x.ok) sells.push(x.sell);
    }
    return { ok: true, batch: { k: Number(rec.k), cutoffMs: BigInt(this.cutoffOf(rec.k)), orders, cancels: (rec.cancels || []).map((c) => c.entry), sells } };
  }
  /** A sell of a certified record (its signature verified when the record was stored here): its fields and id, no signature check. */
  #sellParsed(roundIdBytes, s, entryOf) {
    if (!sellReads(s))
      return refuse('a sell is { entry, outcome, price, sharesMsat, nonce, signature }', 400);
    const o = entryOf(s.entry);
    if (!o.ok) return o;
    const price = BigInt(s.price);
    if (price < 1n || price >= PRICE_SCALE || price % TICK !== 0n) return refuse(`a sell price is a whole cent below 1: ${s.price} is not`);
    let id;
    try { id = toHex(sellId({ roundId: roundIdBytes, entryId: fromHex(s.entry), outcome: s.outcome, price, sharesMsat: BigInt(s.sharesMsat), nonce: BigInt(s.nonce) })); }
    catch (e) { return refuse(e.message, 400); }
    return { ok: true, id, sell: { id, entry: s.entry, outcome: s.outcome, price, sharesMsat: BigInt(s.sharesMsat) } };
  }
  /** The round's certified batches, parsed (each once): { ok, batches, key } - key names the certified set and the interval read. */
  #certifiedBatches(roundIdBytes, { read = false } = {}) {
    const rid = Buffer.from(roundIdBytes), hex = toHex(roundIdBytes);
    const rows = this.db.prepare('SELECT k, batch_id FROM market_batches WHERE round_id = ? AND certificate IS NOT NULL ORDER BY k').all(rid);
    // A ROUND WITH NO CERTIFIED BATCH TAKES NO SLOT (kanban #3294, audit attest-a5-1-1, high): 64 public GET /book of the series' empty
    // coming windows pushed the busy round out, and its next ledger() replayed the whole book from batch 0 (634 ms on the loop).
    if (!rows.length) { this.#parsedBook.delete(hex); this.#readBook.delete(hex); return { ok: true, batches: [], ids: [], kept: { batches: new Map(), intervalMs: this.intervalMs, state: null } }; }
    // kanban #3836: a read takes the busy round's kept state without moving it; else its own LRU (#readBook), never #parsedBook
    const kept = this.#parsedBook.has(hex);
    const into = kept || !read ? this.#parsedBook : this.#readBook;
    let r = kept ? this.#parsedBook.get(hex) : this.#readBook.get(hex);
    if (!r || r.intervalMs !== this.intervalMs) r = { batches: new Map(), intervalMs: this.intervalMs, state: null };
    const recQ = this.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ?');
    const out = [];
    for (const row of rows) {
      const k = Number(row.k);
      let held = r.batches.get(k);
      if (!held || held.batchId !== row.batch_id) {
        const p = this.#parsedBatch(roundIdBytes, JSON.parse(recQ.get(rid, k).record), { verified: true });
        if (!p.ok) return p;   // not kept: read again next time
        held = { batchId: row.batch_id, batch: p.batch };
        r.batches.set(k, held);
      }
      out.push(held.batch);
    }
    if (r.batches.size > rows.length) { const ks = new Set(rows.map((x) => Number(x.k))); for (const k of [...r.batches.keys()]) if (!ks.has(k)) r.batches.delete(k); }
    // the slot is taken only now, every record parsed (kanban #3836); a read of a kept round does not move it
    if (!(read && kept) || r !== this.#parsedBook.get(hex)) {
      if (into === this.#parsedBook) this.#readBook.delete(hex);
      into.delete(hex); into.set(hex, r);   // most recently read last
      while (into.size > REPLAY_ROUNDS_MAX) into.delete(into.keys().next().value);
    }
    return { ok: true, batches: out, ids: rows.map((x) => `${x.k}:${x.batch_id}`), kept: r };
  }

  /** The ledger of the round's certified batches (book-ledger.js), optionally with one more batch on top. */
  ledger(roundIdBytes, extra = null, { read = false } = {}) {
    const m = this.market(roundIdBytes);
    if (!m.ok) return m;
    // `read` (kanban #3836): a public read - GET /book, GET /standing, standing() - never evicts a round the batch path keeps
    const c = this.#certifiedBatches(roundIdBytes, { read });
    if (!c.ok) return c;
    // THE KEPT LEDGER GROWS, IT IS NOT REPLAYED (kanban #2086, after #1526/#1933/#1969): it was rebuilt from batch 0 after each new
    // certificate and replayed whole again for each batch on top - 645,120 resting sells (three minutes of 16 dust orders x 16 sells
    // per seat per batch) cost a seat 3.1 s a batch against the 500 ms interval. Now the kept state (book-ledger.js BookLedgerState)
    // takes only the certified batches after the ones it holds, and a batch on top is applied to it and undone. It is built again
    // from batch 0 only when what it holds is no longer the start of the certified set (a late lower k, another fee or interval).
    const K = c.kept, ids = c.ids;
    let st = K.state;
    if (st && (st.feeBps !== m.feeBps || st.ids.length > ids.length || st.ids.some((x, i) => x !== ids[i]))) st = null;
    if (!st) { st = new BookLedgerState({ feeBps: m.feeBps }); st.ids = []; K.state = st; }
    try {
      for (let i = st.ids.length; i < ids.length; i++) { st.apply(c.batches[i]); st.ids.push(ids[i]); }
    } catch (e) { K.state = null; throw e; }   // a batch that throws leaves the state half applied: built again next time
    if (extra) {
      const p = this.#parsedBatch(roundIdBytes, extra, { verified: false });
      if (!p.ok) return p;
      return { ok: true, ...st.onTop(p.batch), market: m };
    }
    const L = st.result();
    L.ok = true; L.market = m; L.offered = st.offered;
    return L;
  }

  /**
   * THE LAST MOMENT A SELL OR CANCEL RECEIVED HERE MAY BE IN BATCH k (ruling #4432 (a), kanban #4261): its cutoff + maxLagMs (the relay's travel for
   * an event a peer took just before the cutoff), never at or after the market's close - the batch whose cutoff is at or past the close takes only
   * events received before the close.
   */
  #eventLimit(m, k) {
    const close = Number(m.contract.entryCloseMs), cutoff = Number(this.cutoffOf(k));
    return cutoff >= close ? close : Math.min(cutoff + this.maxLagMs, close);
  }

  /** A record's checks at this seat: answers { ok, id, k, events } or why it does not stand. `importing`: a certified record. */
  #check(roundIdBytes, m, record, { importing = false, late = false } = {}) {
    if (!record || !/^[0-9]{1,15}$/.test(String(record.k)) || !Array.isArray(record.orders)) return refuse('a batch is { k, orders, cancels, sells, leader, leaderSig }', 400);
    const k = BigInt(record.k);
    if (BigInt(this.cutoffOf(k)) > m.contract.entryCloseMs + BigInt(this.intervalMs)) return refuse(`batch ${k} is after the market closed: nothing trades after its close`);
    const leader = toHex(this.leaderOf(m.contract, k));
    if (String(record.leader) !== leader) return refuse(`batch ${k} is led by the round's seat ${k % BigInt(m.contract.nodes.length)}, not ${String(record.leader).slice(0, 16)}`);
    const rid = Buffer.from(roundIdBytes);
    // a set asked to be signed: every field of its cancels and sells of its own type (kanban #6417); a certified one is read as before
    if (!importing && !itemsShaped(record)) return refuse('a cancel is { entry, signature } and a sell { entry, outcome, price, sharesMsat, nonce, signature }, each of its own type', 400);
    if (!importing) {
      // A BATCH IS SIGNED ONLY AROUND ITS OWN CUTOFF (kanban #1150): not ahead of it - a far k signed now would hold every batch below it
      // up - and not after its limit D - a back-dated k, posted once the outcome is known, took orders and fills into the past. D is the
      // leader's limit too (ruling 16873, kanban #5844): a set of k that reaches this seat after D is refused, whoever posts it
      const now = this.now(), cutoff = this.cutoffOf(k);
      if (cutoff > now + this.intervalMs) return refuse(`batch ${k}'s cutoff is ${cutoff - now} ms ahead: a batch is signed at its cutoff, not before`);
      // `late` (kanban #2103): a set already signed in time by enough seats that one of them is honest (#lateSign) - not a back-dated one
      if (!late) { const past = this.#pastLimit(m, k, now); if (past) return past; }
      this.#syncTradable(roundIdBytes);
      // AN ORDER IN BATCH k WAS TRADABLE HERE BEFORE k'S CUTOFF AND BEFORE THE MARKET CLOSED (kanban #1150: a late lock filled against
      // resting orders; the batch after the close took what was locked in its last interval)
      const close = Number(m.contract.entryCloseMs);
      for (const id of record.orders) {
        const row = isHex(id, 32) ? this.db.prepare('SELECT received_ms FROM market_orders WHERE order_id = ? AND round_id = ?').get(id, rid) : null;
        if (!row) return refuse(`order ${String(id).slice(0, 16)}: this seat has not verified its locks`);
        if (Number(row.received_ms) >= cutoff) return refuse(`order ${id.slice(0, 16)} was tradable here only ${Number(row.received_ms) - cutoff} ms after batch ${k}'s cutoff: it is in a later batch`);
        if (Number(row.received_ms) >= close) return refuse(`order ${id.slice(0, 16)} was tradable here only after the market closed: it never trades`);
      }
    // a certified batch is taken with an order that no longer decodes (kanban #2036): the ledger leaves that order out at every seat
    } else for (const id of record.orders) { const o = this.#orderEntry(roundIdBytes, id); if (!o.ok && !o.undecodable) return o; }
    // kanban #1722, #1791: no more sells than an honest leader takes (MAX_PROPOSAL_SELLS of each seat's proposal, MAX_UNBATCHED_SELLS of
    // one order from each) - counted before a signature is checked, so a leader's flood costs a follower nothing
    // AND A CERTIFIED ONE TOO (kanban #2819, #1489 r23-entry-1): POST /batch-certificate and a seat's /book-certificates answer reach here
    // importing, with no auth, and #recordId verified every sell (entry decode + Ed25519) before the leader's signature - 4,000 junk sells
    // held the seat 2.4 s before the 403, ~17 s a post under the body limit. An honest leader's record never carries more (lead() takes at
    // most this), so it is counted before any signature, as a proposal is
    { const big = this.#recordTooBig(m, record); if (big) return big; }
    // THE LEADER'S SIGNATURE BEFORE ANY SELL OR CANCEL IS VERIFIED (kanban #2819): the record's id is the hash of its items' ids, which need no
    // signature check - a record its leader did not sign is refused for one Schnorr verify, whatever it carries
    { const pre = this.#recordIdUnchecked(roundIdBytes, record);
      if (!pre.ok) return pre;
      if (!isHex(String(record.leaderSig), 64) || !verifySchnorr(fromHex(String(record.leaderSig)), fromHex(pre.id), fromHex(leader))) return refuse('that batch is not signed by its leader', 403); }
    const rec = this.#recordId(roundIdBytes, record);
    if (!rec.ok) return rec;
    if (!isHex(String(record.leaderSig), 64) || !verifySchnorr(fromHex(String(record.leaderSig)), fromHex(rec.id), fromHex(leader))) return refuse('that batch is not signed by its leader', 403);
    // A SELL OR CANCEL IS SIGNED ONLY ON EVIDENCE IT ARRIVED IN TIME (ruling #4432, comment 13129, kanban #4261): a leader carried its own player's
    // sell signed after the market closed (or after the cutoff, a last look) and every follower signed - #check held only ORDERS to the cutoff and
    // the close. Now a follower (and the leader itself) signs a sell or cancel only when it holds that event itself, received before the cutoff +
    // maxLagMs (the grace covers the relay between seats, server.js) - and for the batch whose cutoff is at or past the close, before the close.
    // A late event makes the batch lapse (#4356); it is never certified one way here and another there
    // (2.0: below version 40; from 40 the carried signed proposals are the evidence, ruling #4432 (c) - #reportsShown)
    if (!importing && !proposesEvents(m.contract)) {
      const limit = this.#eventLimit(m, k), at = this.db.prepare('SELECT received_ms FROM market_book_events WHERE event_id = ? AND round_id = ?');
      for (const id of rec.events) {
        const row = at.get(id, rid);
        if (!row) return refuse(`a sell or cancel of batch ${k} (${String(id).slice(0, 16)}) never reached this seat in time: it is signed only by seats that took it (kanban #4261)`);
        if (Number(row.received_ms) >= limit) return refuse(`a sell or cancel of batch ${k} (${String(id).slice(0, 16)}) reached this seat ${Number(row.received_ms) - limit} ms after the last moment batch ${k} takes one: it is in no batch of it (kanban #4261)`);
      }
    }
    // A SELL NO MORE THAN ITS ENTRY HOLDS UNSOLD, by the certified book and this batch on top
    if (!importing) {
      const L = this.ledger(roundIdBytes, record);
      if (!L.ok) return L;
      const bad = L.refused.filter((r) => rec.sells.some((s) => s.id === r.id));
      if (bad.length) return refuse(`a sell of that batch does not stand: ${bad[0].why}`);
      // A CANCEL ONLY OF AN ORDER THE BOOK HOLDS (kanban #1489): a leader carrying a cancel before its order got the batch signed - the
      // ledger skipped the cancel, the cancel was marked batched for good (one id per entry), and the order filled in the next batch
      const lost = L.refused.find((r) => r.why.startsWith('a cancel') && (record.cancels || []).some((c) => c.entry === r.id));
      if (lost) return refuse(`a cancel of that batch does not stand: ${lost.why}`);
      // NO SELL OF A CANCELLED ENTRY (kanban #2283): its cancel, in this batch or one before, is final - nothing could cancel the sell
      const late = rec.sells.find((s) => L.positions.get(s.entry)?.cancelled);
      if (late) return refuse(`a sell of that batch does not stand: entry ${late.entry.slice(0, 16)} is cancelled, and a cancelled entry sells nothing more`);
    }
    return { ok: true, id: rec.id, k, events: rec.events };
  }

  /**
   * THE GUARD OF -> SIGNED (kanban #1150), read inside the move's transaction: no batch held here above k (a seat signs upward only),
   * none below k undecided, and no order, cancel or sell of the set in another batch here (one signed sell executed twice).
   */
  #signGuard(rid, k, c, record, justified = new Set(), { late = false, reported } = {}) {
    // A BATCH THIS SEAT SKIPPED AS ITS LEADER (kanban #5213, spec ruling 15989 A (i)): its skip is final - no set of k is signed here, its own
    // retried lead's, a late one (#lateSign) or a peer's, so a SKIPPED k never turns CERTIFIED by this seat's signature. This is also #4080's
    // condition (iii) below (ruling 16071 1): a skipped k is never proposed again, so nothing of it is signed late. Only its leader holds the
    // skip; at another seat an honest leader's skip leaves no set of k with its signature, and a late signature needs one (#lateSign).
    const skip = this.#skipOf(rid, k);
    if (skip) return refuse(`this seat skipped batch ${k} as its leader (${skip.why}): it never signs a set of it`);
    // A BATCH THAT LEAVES OUT AN ORDER THIS SEAT REPORTED BEFORE THE CUTOFF (kanban #1330): refused - a leader that then cannot reach the threshold
    // voids, and the next leader takes the union. NARROWED BY RULING #4361 (b): not an order fewer than the threshold of the carried
    // proposals name as tradable - the threshold cannot trade it in this batch; it stays in the book for the next
    const left = this.#omitted(rid, k, record, reported).filter((id) => !justified.has(id));
    if (left.length) return refuse(`batch ${k} leaves out order ${left[0].slice(0, 16)} this seat reported before the cutoff: it signs no batch without it`);
    // A LATE SIGNATURE IS REFUSED ONLY BY A CERTIFIED BATCH ABOVE (kanban #4080, #1489 sm1-market-5): two overlapping leads (k's leader
    // still collecting proposals when k+1's started) split the seats - four signed k, three signed k+1 while k was ABSENT there and then
    // refused k. k's void ask carried its record and four signatures, but the three held k+1 SIGNED above it and declined (3 < needed 5),
    // k+1 could neither be certified nor void with k pending below it at the four: both pending for good, the book frozen with all seven
    // seats up. A late signature (#lateSign: n - needed + 1 seats signed k in time, so k was not back-dated) now passes a higher batch that
    // is only SIGNED here, as long as nothing of k is in it - no order or event (the checks below) and no entry k cancels or sells also
    // cancelled or sold above. Monotonicity rests on certified batches; k+1 then waits on k as any later batch does.
    // THE ONE EXCEPTION TO "NEVER SIGN k AFTER A HIGHER BATCH" (spec ruling 15989 A (ii), kept by ruling 16071 1, kanban #5213): a late k, under a
    // higher batch that is (i) only SIGNED here, not certified, (ii) holding nothing of k, and (iii) for a k its leader did not skip (above).
    // Every other path refuses k under any batch held above it.
    const above = this.db.prepare(`SELECT k, certificate FROM market_batches WHERE round_id = ? AND k > ?${late ? ' AND certificate IS NOT NULL' : ''} ORDER BY k DESC LIMIT 1`).get(rid, k);
    if (above) return refuse(`this seat holds batch ${above.k} (${above.certificate ? 'certified' : 'signed'}): it signs no batch below one it holds`);
    if (late) {
      const entryAbove = this.db.prepare('SELECT batch FROM market_book_events WHERE round_id = ? AND entry_id = ? AND batch > ? LIMIT 1');
      for (const e of [...(record.cancels || []), ...(record.sells || [])]) {
        const r = e && typeof e.entry === 'string' ? entryAbove.get(rid, e.entry, k) : null;
        if (r) return refuse(`entry ${e.entry.slice(0, 16)} has a cancel or sell in batch ${r.batch} at this seat: a late batch below it touches no entry it holds`);
      }
    }
    // a batch below that has LAPSED (kanban #4123, ruling #4356 part 2) does not hold the book: its orders stay in it (the order check below)
    const pendingBefore = this.db.prepare('SELECT k FROM market_batches WHERE round_id = ? AND k < ? AND certificate IS NULL ORDER BY k').all(rid, k)
      .find((r) => !this.lapsed(r.k));
    if (pendingBefore) return refuse(`batch ${pendingBefore.k} is not decided at this seat: the book does not move on before it is`);
    const orderAt = this.db.prepare('SELECT batch FROM market_orders WHERE order_id = ?');
    for (const id of record.orders) { const r = orderAt.get(id); if (r && r.batch !== null && Number(r.batch) !== k) return refuse(`order ${id.slice(0, 16)} is in batch ${r.batch} at this seat`); }
    const eventAt = this.db.prepare('SELECT kind, batch FROM market_book_events WHERE event_id = ?');
    for (const id of c.events) { const r = eventAt.get(id); if (r && r.batch !== null && Number(r.batch) !== k) return refuse(`that ${r.kind} ${id.slice(0, 16)} is in batch ${r.batch} at this seat: a signed cancel or sell is in one batch only`); }
    return null;
  }

  /**
   * THE PROPOSALS A RECORD CARRIES (RULED #4361 (b), comment 12661): { ok, justified: Set of order ids fewer than the threshold of them name },
   * or a refusal. A record without them (a leader before the ruling) justifies nothing: every omission of a reported order is refused as
   * under #1330. With them: each is a seat of the round, once, its signature over (round, k, its order ids) verifies; at least the threshold
   * of them; every order of the set named by at least the threshold (the union follows from them); and this seat's own proposal is there
   * when it reported orders for k (a leader cannot hide a report by leaving a seat's proposal out).
   */
  #reportsShown(roundIdBytes, m, k, record) {
    const justified = new Set();
    const withEvents = proposesEvents(m.contract);   // RULED #4418 (kanban #4164): version 40 names cancels and sells too
    if (record.reports === undefined) return withEvents ? refuse(`batch ${k} carries no proposals: from version ${TWO_ZERO_VERSION} a batch shows the proposals it was built from`, 400) : { ok: true, justified };
    const rs = record.reports;
    if (!Array.isArray(rs) || rs.length > m.seats.length) return refuse(`a batch carries at most ${m.seats.length} proposals, one per seat`, 400);
    const seats = new Set(m.seats.map((x) => String(x).toLowerCase())), seen = new Set(), named = new Map();
    for (const r of rs) {
      const seat = String(r && r.seat).toLowerCase();
      if (seen.has(seat)) return refuse('a proposal the batch carries is not one of the round\'s seats, once', 400);
      const bad = this.#proposalWhy(roundIdBytes, k, r, seats, withEvents);
      if (bad) return bad;
      seen.add(seat);
      for (const o of new Set(r.orders.map((x) => String(x).toLowerCase()))) named.set(o, (named.get(o) || 0) + 1);
    }
    if (seen.size < m.needed) return refuse(`batch ${k} carries ${seen.size} proposals, fewer than the threshold ${m.needed}`);
    const short = (record.orders || []).find((o) => (named.get(String(o).toLowerCase()) || 0) < m.needed);
    if (short) return refuse(`batch ${k} holds order ${String(short).slice(0, 16)}, which fewer than ${m.needed} of the proposals it carries name tradable`);
    const me = toHex(this.round.pubkey).toLowerCase();
    let mine = null;
    try { mine = this.db.prepare('SELECT 1 FROM market_reported WHERE round_id = ? AND k = ? LIMIT 1').get(Buffer.from(roundIdBytes), Number(k)); } catch { mine = null; }
    if (!mine && withEvents) { try { mine = this.db.prepare('SELECT 1 FROM market_reported_events WHERE round_id = ? AND k = ? LIMIT 1').get(Buffer.from(roundIdBytes), Number(k)); } catch { mine = null; } }
    if (mine && !seen.has(me)) return refuse(`batch ${k} leaves out this seat's proposal, which it answered before the cutoff`);
    // A CANCEL OR SELL THE THRESHOLD OF THE CARRIED PROPOSALS NAME IS CARRIED (RULED #4418, kanban #4164): one batched before is not asked again
    if (withEvents) {
      const namedEvents = namedEventsOf(rs);
      const carried = new Set((this.#idsOf(roundIdBytes, { orders: [], cancels: record.cancels, sells: record.sells }) || []).map((x) => x.toLowerCase()));
      // AND A CARRIED CANCEL OR SELL IS NAMED BY AT LEAST f + 1 OF THEM (ruling #4432 (c), comment 13129, kanban #4261): at least one honest seat
      // took it before the cutoff - a leader's own post-close (or last-look) sell, named by its own proposal alone, is not signed
      const fPlusOne = m.seats.length - m.needed + 1;
      for (const e of carried) if ((namedEvents.get(e) || 0) < fPlusOne)
        return refuse(`batch ${k} carries cancel or sell ${e.slice(0, 16)}, which ${namedEvents.get(e) || 0} of the proposals it carries name - fewer than ${fPlusOne}: no evidence it arrived in time (kanban #4261)`);
      // EXCEPT ONE THE LEDGER REFUSES ON TOP OF THIS SET (RULED #7418, comment 21027): it would have counted under no leader, and the leader may not carry it. It stays
      // named until a set carries it. Read from this seat's store, else from what the proposals carry beside it (`left`). With neither it is not
      // excused, nor is it a ground to decline: the set was shown without what this seat needs
      const heldEvent = this.db.prepare('SELECT kind, body, batch FROM market_book_events WHERE round_id = ? AND event_id = ?');
      let stands = null, handed = null;
      for (const [e, n] of namedEvents) {
        if (n < m.needed || carried.has(e)) continue;
        const b = heldEvent.get(Buffer.from(roundIdBytes), e);
        if (b && b.batch !== null && Number(b.batch) < Number(k)) continue;
        const x = b ? { kind: b.kind, body: JSON.parse(b.body) } : (handed ??= new Map(rs.flatMap((r) => [...this.#eventsById(roundIdBytes, r.left)]))).get(e);
        if (x && !(stands ??= this.#standsOn(roundIdBytes, record))(x.kind, x.body)) continue;
        return { ...refuse(`batch ${k} leaves out cancel or sell ${e.slice(0, 16)}, which ${n} of the proposals it carries name (the threshold is ${m.needed})`), ...(x ? {} : { notYet: true }) };
      }
    }
    // every order this seat could have reported is justified unless the threshold of the carried proposals names it
    const reported = this.#reported(Buffer.from(roundIdBytes), Number(k));
    for (const id of reported) if ((named.get(String(id).toLowerCase()) || 0) < m.needed) justified.add(id);
    return { ok: true, justified, reported };
  }

  /** Why one signed proposal of batch k does not stand: not a seat of the round, unreadable, or its signature fails. Null when it stands. */
  #proposalWhy(roundIdBytes, k, r, seats, withEvents) {
    const seat = String(r && r.seat).toLowerCase();
    if (!seats.has(seat)) return refuse('a proposal the batch carries is not one of the round\'s seats, once', 400);
    // ids are strings (kanban #6500): one in an array was counted by some readers only. A repeated one counts once; this seat's own set carries none (#leadOnce)
    const readIds = (ids) => Array.isArray(ids) && ids.every((x) => isHex(x, 32));
    if (typeof r.seat !== 'string' || !readIds(r.orders) || !isHex(r.signature, 64)) return refuse('a proposal the batch carries does not read', 400);
    if (withEvents && (!Array.isArray(r.events) || r.events.length > 2 * MAX_PROPOSAL_SELLS + 1024 || !readIds(r.events))) return refuse('a proposal the batch carries names no cancels and sells', 400);
    if (!verifySchnorr(fromHex(String(r.signature)), proposalDigest(roundIdBytes, k, r.orders, withEvents ? r.events : null), fromHex(seat))) return refuse(`seat ${seat.slice(0, 16)}'s proposal in batch ${k} does not verify`, 403);
    return null;
  }

  /** The orders this seat reported up to batch k (kanban #1330). */
  #reported(rid, k) {
    try { return this.db.prepare('SELECT order_id FROM market_reported WHERE round_id = ? AND k <= ?').all(rid, k).map((r) => r.order_id); } catch { return []; }
  }

  /** The orders this seat reported up to batch k that `record` leaves out and no earlier batch held here carries (kanban #1330). */
  #omitted(rid, k, record, reported = this.#reported(rid, k)) {
    if (!reported.length) return [];
    const inBatch = new Set(record.orders || []), placed = this.db.prepare('SELECT batch FROM market_orders WHERE order_id = ?');
    return reported.filter((id) => { if (inBatch.has(id)) return false; const r = placed.get(id); return !(r && r.batch !== null && Number(r.batch) < k); });
  }

  /**
   * POST /batch AT A SEAT THAT MAY LAG (kanban #1330, measured in book-sync: two seats that never received batch A's certificate held its Up order as
   * reported and unbatched, so they refused batch B as leaving it out - 5 signatures of 7): a batch that would be refused for an omission is
   * checked again after this seat read the round's certificates from the other seats, so an order an earlier certified batch carries is not
   * taken for one left out.
   */
  async acceptSynced(roundIdBytes, record, { by = Infinity, over = () => false } = {}) {
    try {
      const m = this.market(roundIdBytes);
      const c = m.ok ? this.#check(roundIdBytes, m, record) : null;
      if (this.syncBeforeSign !== false && c && c.ok && this.#omitted(Buffer.from(roundIdBytes), Number(c.k), record).length) {
        const synced = this.sync(roundIdBytes, { force: true });
        if (!Number.isFinite(by)) await synced;
        else {
          let timer = null;
          const byEnd = new Promise((r) => { timer = setTimeout(r, Math.max(0, by - this.now())); });
          try { await Promise.race([synced, byEnd]); } finally { clearTimeout(timer); }
        }
      }
    } catch { /* the read is best effort: accept decides on what this seat holds */ }
    if (over() || this.now() >= by) return refuse(`batch ${record.k}'s lead is over: its set is not signed`);
    return this.accept(roundIdBytes, record);
  }

  /** POST /batch: the leader's set for batch k - held here and signed, or refused by name. */
  accept(roundIdBytes, record, { late = false } = {}) {
    const m = this.market(roundIdBytes);
    if (!m.ok) return m;
    const c = this.#check(roundIdBytes, m, record, { late });
    if (!c.ok) return c;
    const rid = Buffer.from(roundIdBytes), k = Number(c.k), seat = toHex(this.round.pubkey);
    const state = this.#state(rid, k);
    if (state === BATCH.DECLINED || state === BATCH.VOID) return refuse(`this seat declined batch ${c.k}: it never signs it`);
    const held = this.db.prepare('SELECT batch_id, own_sig, certificate, stored_ms FROM market_batches WHERE round_id = ? AND k = ?').get(rid, k);
    if (held && held.batch_id !== c.id) {
      const p = proposesEvents(m.contract) ? this.#proofAgainstHeld(roundIdBytes, k, record) : null;   // RULED #4426 (kanban #4184)
      if (p && p.ok && p.voided) return refuse(`batch ${c.k}'s leader signed two sets of it: void by that proof (kanban #4184)`);
      return refuse(`this seat already signed another set for batch ${c.k}: ${held.batch_id.slice(0, 16)}`);
    }
    if (held && held.own_sig) return { ok: true, seat, signature: held.own_sig, storedAtMs: Number(held.stored_ms), fresh: false };
    // the same set certified here already (taken on its certificate): signing it again changes nothing, and after D it is not signed (#5844)
    if (held && held.certificate) {
      const past = late ? null : this.#pastLimit(m, k, this.now());
      if (past) return past;
      return { ok: true, seat, signature: toHex(schnorr.sign(fromHex(c.id), this.round.identity.secret)), storedAtMs: Number(held.stored_ms), fresh: false };
    }
    // WHAT KEEPS A POOL A POOL IS A CONDITION OF THE SIGNATURE (kanban #3948, spec 0A.7b.4c rule 2, protocol 38): a seat holding a plain pick of
    // the round whose stake lock it verified signs no batch holding an order while no certified batch of the round holds one - this leader's
    // own set (lead), a peer's (POST /batch) and a late signature (#lateSign) alike. Once the round is a book such a pick is wrongType there.
    // A ROUND NAMED A POOL (kanban #1425) certifies no order; a round named a book needs no pool guard (its door took no plain pick)
    if (record.orders.length && m.contract.marketKind === 'pool') return refuse('pool: the round names itself a pool (kanban #1425)');
    if (record.orders.length && !m.contract.marketKind && kindByCertificate(m.contract.protocolVersion) && !this.holdsCertifiedOrder(roundIdBytes)) {
      const pick = this.#backedPlainPick(roundIdBytes);
      if (pick !== null) return refuse(`pool: plain pick ${pick}`);
    }
    // THE PROPOSALS THE RECORD CARRIES (RULED #4361 (b)): checked before the move (signatures off the transaction); the orders fewer
    // than the threshold of them name are the omissions the leader justified
    const shown = this.#reportsShown(roundIdBytes, m, k, record);
    if (!shown.ok) return shown;
    let signature = null, storedAtMs = null;
    const moved = this.#move(rid, k, BATCH.SIGNED, {
      // the reported orders #reportsShown read: nothing writes them between it and the guard (one connection, no await)
      // THE SIGNATURE'S OWN READING (kanban #5844): #check's came before the validation; the signature is stamped with this one, and only at or before D
      guard: () => {
        const no = this.#signGuard(rid, k, c, record, shown.justified, { late, reported: shown.reported });
        if (no) return no;
        storedAtMs = this.now();
        return late ? null : this.#pastLimit(m, k, storedAtMs);
      },
      write: () => { signature = toHex(schnorr.sign(fromHex(c.id), this.round.identity.secret)); this.#store(rid, roundIdBytes, k, c.id, record, signature, null, storedAtMs, record.reports); },
    });
    if (!moved.ok) return moved;
    if (proposesEvents(m.contract)) this.#gossipSignature(roundIdBytes, record, seat, signature);   // RULED 16238 point 3 (kanban #5395)
    return { ok: true, seat, signature, storedAtMs, fresh: true };
  }

  /**
   * The rows of batch k, inside its move's transaction. An order, cancel or sell already in another batch here is a CONFLICT (kanban
   * #1150: the event was moved to the later batch and its sell executed twice) and the move is rolled back - except that a certificate
   * takes it from a batch only signed here: that one can no longer be certified (its other signers hold this one, or its void).
   */
  /**
   * A BATCH RECORD AS ITS SIGNED-OVER FIELDS ONLY (kanban #4245, audit #4138; the gap #3938 left at POST /batch-certificate): the batch id hashes
   * the items' ids alone, so a stranger's copy of a certified record with an extra field kept its id and signatures, and a seat that missed the
   * batch kept it whole - 8 MiB of junk in market_batches.record, its GET /book-certificates page past the BODY_MOST every peer reads, that
   * seat unheard for the rest of the market. Stored and served: { k, orders, cancels: { entry, signature }, sells: their six fields, leader,
   * leaderSig }, nothing else.
   */
  static canonicalRecord(r) {
    const out = { k: r.k, orders: r.orders,
      cancels: (r.cancels || []).map((c) => ({ entry: c && c.entry, signature: c && c.signature })),
      sells: (r.sells || []).map((x) => ({ entry: x && x.entry, outcome: x && x.outcome, price: x && x.price, sharesMsat: x && x.sharesMsat, nonce: x && x.nonce, signature: x && x.signature })),
      leader: r.leader };
    if (r.leaderSig !== undefined) out.leaderSig = r.leaderSig;
    return out;
  }

  /** A stored row's record of batch k with the signed proposals kept beside it: served together for a decision (RULED #5533 (a) point 2). */
  static served(row) {
    const record = JSON.parse(row.record);
    if (row.reports) record.reports = JSON.parse(row.reports);
    return record;
  }
  /**
   * RULED #5533 (a), comment 16583: beside the record, the signed proposals carried with it (#reportsShown checked them), so a seat that serves
   * k for a decision serves the evidence it was signed on. At most one per seat; never in the signed bytes.
   */
  #store(rid, roundIdBytes, k, id, record, ownSig, certificate, at, reports = null) {
    record = OrderBook.canonicalRecord(record);
    const kept = Array.isArray(reports) ? JSON.stringify(reports.map(reportOf)) : null;
    this.db.prepare('INSERT INTO market_batches (round_id, k, batch_id, record, own_sig, certificate, stored_ms, reports) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (round_id, k) DO UPDATE SET certificate = COALESCE(excluded.certificate, certificate), reports = COALESCE(reports, excluded.reports)')
      .run(rid, k, id, JSON.stringify(record), ownSig, certificate, at, kept);
    const claim = (what, row, x) => {
      if (!row || row.batch === null || Number(row.batch) === k) return;
      const other = this.#state(rid, Number(row.batch));
      if (!certificate || other === BATCH.CERTIFIED) throw new Conflict(`${what} ${String(x).slice(0, 16)} is in batch ${row.batch} at this seat (${other}): it is in one batch only`);
    };
    const orderAt = this.db.prepare('SELECT batch FROM market_orders WHERE order_id = ?');
    const putOrder = this.db.prepare('INSERT INTO market_orders (order_id, round_id, body, received_ms, batch) VALUES (?, ?, \'\', ?, ?) ON CONFLICT (order_id) DO UPDATE SET batch = excluded.batch');
    for (const o of record.orders) { claim('order', orderAt.get(o), o); putOrder.run(o, rid, at, k); }
    const eventAt = this.db.prepare('SELECT batch FROM market_book_events WHERE event_id = ?');
    const putEvent = this.db.prepare('INSERT INTO market_book_events (event_id, round_id, kind, entry_id, body, received_ms, batch) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (event_id) DO UPDATE SET batch = excluded.batch');
    for (const c of record.cancels || []) { const e = this.#cancelStands(roundIdBytes, c).id; claim('cancel', eventAt.get(e), e); putEvent.run(e, rid, 'cancel', c.entry, JSON.stringify(c), at, k); }
    for (const s of record.sells || []) { const e = this.#sellStands(roundIdBytes, s).id; claim('sell', eventAt.get(e), e); putEvent.run(e, rid, 'sell', s.entry, JSON.stringify(s), at, k); }
  }

  /** Whether a certificate's set carries the threshold of the round's seats' signatures, read without the orders' entries (kanban #1992). */
  #signedByThreshold(roundIdBytes, cert) {
    const m = this.market(roundIdBytes);
    if (!m.ok || !cert || !cert.record) return false;
    const ids = this.#idsOf(roundIdBytes, cert.record);
    if (!ids) return false;
    let id;
    try { id = toHex(bookBatchId({ roundId: roundIdBytes, k: BigInt(cert.record.k), orderIds: ids })); } catch { return false; }
    return this.#counted(m, id, Array.isArray(cert.sigs) ? cert.sigs : []).length >= m.needed;
  }

  /** Signatures over a batch id that count: distinct seats of the round, each verifying. */
  #counted(m, id, sigs, spend = null) {
    // A SIGNATURE IS TRIED ONCE (kanban #1686): a failed (seat, signature) pair is never verified again in the same list, so repeats of
    // one junk signature cost nothing; the doors bound the list itself to the round's seats (certify, applyVoid).
    // AND THE LIST IS BOUNDED HERE (kanban #2175, #2253): at most SIG_TRIES_PER_SEAT tries per seat and SIG_TRIES_PER_SEAT x seats
    // verifies per call - lead() and #decide hand this lists built from the peers' answers, which no door bounds.
    const ok = new Map(), tried = new Set(), tries = new Map();
    const budget = SIG_TRIES_PER_SEAT * m.seats.length;
    if (!Array.isArray(sigs)) return [];
    for (const s of sigs) {
      if (tried.size >= budget || (spend && spend.left <= 0)) break;
      if (!s || !isHex(s.seat, 32) || !isHex(s.signature, 64) || !m.seats.includes(s.seat) || ok.has(s.seat)) continue;
      const pair = `${s.seat}:${s.signature}`;
      if (tried.has(pair) || (tries.get(s.seat) || 0) >= SIG_TRIES_PER_SEAT) continue;
      tried.add(pair);
      tries.set(s.seat, (tries.get(s.seat) || 0) + 1);
      if (spend) spend.left--;
      if (verifySchnorr(fromHex(s.signature), fromHex(id), fromHex(s.seat))) ok.set(s.seat, s.signature);
    }
    return [...ok].map(([seat, signature]) => ({ seat, signature }));
  }

  /**
   * POST /batch-certificate: a batch with at least the threshold of the round's seats' signatures - in the book from now. A certificate
   * stored fresh outside a read of the other seats (`reading`: the read's own takes) makes the round's kept read STALE (kanban #1182):
   * the book moved after it, so the next settlement reads the other seats again, whole.
   */
  certify(roundIdBytes, cert, { reading = false } = {}) {
    const m = this.market(roundIdBytes);
    if (!m.ok) return m;
    // A CERTIFICATE THIS SEAT HOLDS ALREADY (kanban #576): carry() hands every peer's certificates of the round to every settlement,
    // and the same set held certified here was verified when it was stored - not its signatures again. Measured 2026-10-23 00:2xZ on
    // test host seat 1: this re-verification was 10.1 s of processor in 90 s, a third of all the seat did.
    if (cert && cert.record && /^[0-9]{1,15}$/.test(String(cert.record.k)) && Array.isArray(cert.record.orders)) {
      const held = this.db.prepare('SELECT batch_id, certificate FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(roundIdBytes), Number(cert.record.k));
      // COUNTED AND MATCHED BEFORE ANY SELL IS VERIFIED (kanban #3725, a gap in #2819): this ran #recordId over the POSTED record - every
      // sell through #sellStands (entry decode + Ed25519) - before #check's count and the leader's signature: 4,000 fresh sells of one
      // order, for a k held certified here, held the seat 6.3 s before the 400. An honest record carries no more than #recordTooBig
      // lets through, and only a record whose items' ids hash to the held set's id is the held one - anything else goes on to #check
      // (count, the leader's signature, then every item), so #recordId here only checks items already verified when the set was stored
      if (held && held.certificate) {
        { const big = this.#recordTooBig(m, cert.record); if (big) return big; }
        const pre = this.#recordIdUnchecked(roundIdBytes, cert.record);
        if (pre.ok && pre.id === held.batch_id) { const rec = this.#recordId(roundIdBytes, cert.record); if (rec.ok && rec.id === held.batch_id) return { ok: true, fresh: false }; }
      }
    }
    // NO CERTIFICATE OF A LAPSED BATCH TAKEN FROM G (kanban #5190, ruling #5245 point 3 = rule 3 of 15278 on #5162): from G = final_after + 30 min
    // the settlement's #bookPlan, the share door and the return door read the book without lapsed batches, and the return door hands back the
    // locks that plan leaves unfilled. A certificate of a lapsed k that reaches this seat only now (another seat gathered its threshold before the
    // lapse, #4493) would change that plan after a lock was returned - so it is not taken in; the plan as it stood at G stands. A certificate
    // this seat already holds still answers as held (above); before G a certificate still wins (#4356). A k void here by its leader's proof is
    // not refused here: below it stays void and its valid certificate is answered 200, never 409 (ruling 16238, kanban #5395)
    if (cert && cert.record && /^[0-9]{1,15}$/.test(String(cert.record.k)) && this.lapsed(Number(cert.record.k)) && pastG(m.contract, this.now())
      && !this.#voidForGood(roundIdBytes, m, Number(cert.record.k)))
      return refuse(`batch ${cert.record.k} lapsed here and the round is past G: a certificate of it that comes only now is not taken into the book (kanban #5245)`, 409);
    // AT MOST ONE SIGNATURE PER SEAT (kanban #1686): a certificate carrying more signatures than the round has seats is refused before
    // any verify - a stranger's padded list held the seat's event loop for seconds, one BIP-340 verify per junk element.
    if (cert && Array.isArray(cert.sigs) && cert.sigs.length > m.seats.length) return refuse(`that certificate carries ${cert.sigs.length} signatures and the round has ${m.seats.length} seats`, 400);
    // A CERTIFICATE WINS OVER THE LEADER'S PROOF (RULED 16238, kanban #5395; replaces points 3 and 4 of #4426; version 40): for one k there is
    // only one certificate (an honest seat signs one set per k), while a proof was the leader's second switch - it voided a batch honest fills
    // were in, after it knew the outcome. A seat holding the proof takes the valid certificate of k all the same; a certificate of a set
    // other than the one held here is kept as the leader's equivocation proof (evidence), never as a reason to refuse.
    const v40 = proposesEvents(m.contract);
    const c = this.#check(roundIdBytes, m, cert && cert.record, { importing: true });
    if (!c.ok) return c;
    const sigs = this.#counted(m, c.id, (cert && cert.sigs) || []);
    if (sigs.length < m.needed) return refuse(`that certificate carries ${sigs.length} seats' signatures and batch ${c.k} needs ${m.needed}`, 403);
    const rid = Buffer.from(roundIdBytes), k = Number(c.k);
    if (v40) { const row = this.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ?').get(rid, k); let held = null; try { held = row ? JSON.parse(row.record) : null; } catch { held = null; } if (held) this.#keepProof(roundIdBytes, m, k, held, cert.record); }
    // A PROOF-VOID k AFTER G STAYS VOID (RULED 16238 point 1, #5162 rule 3): from G = final_after + 30 min the plan stands and nothing moves;
    // the seat still answers the valid certificate with 200 (never 409), naming why it keeps k void
    if (v40 && this.#voidForGood(roundIdBytes, m, k)) return { ok: true, fresh: false, void: true, why: `batch ${k} is void by its leader's proof and G has passed: nothing moves any more (kanban #5395)` };
    const heldQ = this.db.prepare('SELECT batch_id, own_sig, certificate, reports FROM market_batches WHERE round_id = ? AND k = ?');
    // A SET ONLY SIGNED HERE GIVES WAY TO ANOTHER SET'S CERTIFICATE (kanban #3225, audit #1489 SM-1): k's leader signed two sets, the
    // threshold signed A and this seat signed B. It refused A's certificate ("this seat holds another set") and could never void B (A's
    // signers are too many for B's blockers), so k stayed SIGNED here for good: no later batch signed (#signGuard), the settlement and
    // every order's return refused (pending) - two honest seats out of the round, the faulty leader needed for everything after. An
    // honest seat signs one set per batch and any two thresholds share one, so A's certificate (k's record, its leader's signature and
    // the threshold's, all checked above) proves B can never be certified: SIGNED(B) -> CERTIFIED(A), in the move's one transaction -
    // B's orders, cancels and sells wait again unless A holds them, B's row (and this seat's signature over B) is replaced by A's.
    // Only another CERTIFIED set is refused: two certified sets for one batch cannot be.
    const another = () => { const h = heldQ.get(rid, k); return h && h.batch_id !== c.id && h.certificate ? refuse(`this seat holds another set for batch ${c.k}: two certified sets for one batch cannot be`) : null; };
    { const no = another(); if (no) return no; }
    let superseded = null;
    // ABSENT, DECLINED or SIGNED -> CERTIFIED; a VOID batch only where its leader's proof voided it, before G (RULED 16238, kanban #5395):
    // it is booked again - its void and decline rows give way to the certificate. A k void by declines is never certified (#3384).
    let rebooked = false;
    // RULED #5533 (a): a seat that holds k only by its certificate keeps and serves the proposals it carries that stand, as a signer does
    const h0 = heldQ.get(rid, k);
    const carried = h0 && h0.batch_id === c.id && h0.reports ? [] : [...this.#standing(roundIdBytes, m, k, cert.record.reports).values()];
    const moved = this.#move(rid, k, BATCH.CERTIFIED, {
      guard: (from) => (from === BATCH.VOID && !(v40 && this.leaderEquivocated(roundIdBytes, k) && !this.#pastG(m)) ? refuse(`batch ${k} is VOID at this seat: it cannot become CERTIFIED`) : another()),
      write: (from) => {
        if (from === BATCH.VOID) {
          rebooked = true;
          this.db.prepare('DELETE FROM market_batch_voids WHERE round_id = ? AND k = ?').run(rid, k);
          this.db.prepare('DELETE FROM market_batch_declines WHERE round_id = ? AND k = ?').run(rid, k);
        }
        const h = heldQ.get(rid, k);
        if (h && h.batch_id !== c.id) {
          superseded = h.batch_id;
          this.db.prepare('UPDATE market_orders SET batch = NULL WHERE round_id = ? AND batch = ?').run(rid, k);
          this.db.prepare('UPDATE market_book_events SET batch = NULL WHERE round_id = ? AND batch = ?').run(rid, k);
          this.db.prepare('UPDATE market_batches SET batch_id = ?, record = ?, own_sig = NULL, certificate = NULL, reports = NULL WHERE round_id = ? AND k = ?').run(c.id, JSON.stringify(OrderBook.canonicalRecord(cert.record)), rid, k);   // kanban #4245
        }
        this.#store(rid, roundIdBytes, k, c.id, cert.record, h && h.batch_id === c.id ? h.own_sig : null, JSON.stringify(sigs), this.now(), carried.length ? carried : null);
      },
    });
    if (moved.ok && rebooked) console.log(`[orders] ${toHex(roundIdBytes).slice(0, 16)} batch ${k}: void here by its leader's proof, its certificate ${c.id.slice(0, 16)} came - CERTIFIED and booked again (kanban #5395)`);
    if (moved.ok) this.#sigPoolDrop(toHex(roundIdBytes), k);
    if (moved.ok && superseded) console.log(`[orders] ${toHex(roundIdBytes).slice(0, 16)} batch ${k}: the set ${superseded.slice(0, 16)} signed here is superseded by the certified set ${c.id.slice(0, 16)} (kanban #3225)`);
    if (!moved.ok) return moved.from === BATCH.CERTIFIED ? { ok: true, fresh: false } : moved;
    if (!reading) this.#syncStep(toHex(roundIdBytes), { kind: 'certified', k });
    return { ok: true, fresh: true };
  }

  /**
   * The ids a batch record names - its orders, and its cancels' and sells' ids from their bodies (no check of them here): the list its
   * id is the hash of (bookBatchId). Answers null for a record whose fields do not read.
   */
  #idsOf(roundIdBytes, record) {
    try {
      return [...record.orders.map(String),
        ...(record.cancels || []).map((c) => toHex(cancelId({ roundId: roundIdBytes, entryId: fromHex(c.entry) }))),
        ...(record.sells || []).map((x) => toHex(sellId({ roundId: roundIdBytes, entryId: fromHex(x.entry), outcome: x.outcome, price: BigInt(x.price), sharesMsat: BigInt(x.sharesMsat), nonce: BigInt(x.nonce) })))];
    } catch { return null; }
  }

  /**
   * THIS SEAT'S VOID ASK FOR BATCH k (kanban #1167): the set k's leader signed (`record`), by the ids it hashes, and this seat's
   * signature over (round, k, that set) - what the other seats answer, and nothing else.
   */
  voidAskFor(roundIdBytes, k, record) {
    const ids = record && Array.isArray(record.orders) ? this.#idsOf(roundIdBytes, record) : null;
    if (!ids || !isHex(String(record.leaderSig), 64)) return null;
    let batchId;
    try { batchId = bookBatchId({ roundId: roundIdBytes, k: BigInt(k), orderIds: ids }); } catch { return null; }
    return { seat: toHex(this.round.pubkey), batchId: toHex(batchId), ids, leaderSig: String(record.leaderSig),
      signature: toHex(schnorr.sign(batchVoidAskId({ roundId: roundIdBytes, k: BigInt(k), batchId }), this.round.identity.secret)) };
  }

  /**
   * THE DOOR OF A VOID ASK (kanban #1167: anyone could post one for any k of any round, and every seat declined it for good): a seat of
   * this market's round signed it over (round, k, set); the set hashes from the ids it names and k's leader signed it - so k is pending
   * somewhere - and k is a batch of the round's life (its cutoff no earlier than the committee and no later than one interval after the
   * close: a decline row only for a batch that can be).
   */
  #askStands(roundIdBytes, m, k, ask) {
    if (!ask || !isHex(ask.seat, 32) || !isHex(ask.signature, 64) || !isHex(ask.batchId, 32) || !isHex(ask.leaderSig, 64) || !Array.isArray(ask.ids)
      || ask.ids.length > 100000 || !ask.ids.every((x) => isHex(x, 32)))
      return refuse('a void ask is { seat, batchId, ids, leaderSig, signature }: a seat of the round signs it over the set k\'s leader signed', 400);
    if (!m.seats.includes(ask.seat)) return refuse('that void ask is not from a seat of this round', 403);
    const cutoff = BigInt(this.cutoffOf(k));
    if (cutoff < m.contract.committeeTimeMs || cutoff > m.contract.entryCloseMs + BigInt(this.intervalMs)) return refuse(`batch ${k} is outside this round's book: nothing to decline`);
    let id;
    try { id = bookBatchId({ roundId: roundIdBytes, k: BigInt(k), orderIds: ask.ids }); } catch (e) { return refuse(e.message, 400); }
    if (toHex(id) !== ask.batchId) return refuse(`those ids are not the set ${ask.batchId.slice(0, 16)} of batch ${k}`, 400);
    if (!verifySchnorr(fromHex(ask.leaderSig), id, this.leaderOf(m.contract, k))) return refuse(`batch ${k}'s leader did not sign that set: nothing of it is pending`, 403);
    if (!verifySchnorr(fromHex(ask.signature), batchVoidAskId({ roundId: roundIdBytes, k: BigInt(k), batchId: id }), fromHex(ask.seat))) return refuse('that void ask is not signed by its seat', 403);
    return { ok: true };
  }

  /**
   * POST /batch-void-ask: this seat's signature if it signed batch k (or the certificate, if it holds k certified without having signed
   * it), else its decline - ABSENT -> DECLINED, committed before the decline is handed out - and it never signs k after. Only a round
   * seat's signed ask is answered (#askStands), and a seat declines only once the next batch's cutoff has passed (kanban #1167): k's leader
   * hands its set out in its own interval, and the void ask comes from a later batch's leader - so no ask raced to the seats while k's set is
   * on its way voids it (the next leader decides it at once, as #1150's tests ask: a void at the very next batch, its orders in that one).
   */
  async voidAsk(roundIdBytes, k, ask = null, { by = Infinity } = {}) {
    const m = this.market(roundIdBytes);
    if (!m.ok) return m;
    const rid = Buffer.from(roundIdBytes), seat = toHex(this.round.pubkey);
    k = Number(k);
    const stands = this.#askStands(roundIdBytes, m, k, ask);
    if (!stands.ok) return stands;
    // THE ASKER'S BUDGET (kanban #5837 point 1): the ms its request to this seat has left (an optional, unsigned field; absent or unreadable
    // from an older seat = no budget, as before). Any inner request this answer makes ends LEAD_MARGIN_MS inside it (#proposalsOf)
    const budgetMs = typeof ask.budgetMs === 'number' && Number.isFinite(ask.budgetMs) && ask.budgetMs >= 0 ? Math.floor(ask.budgetMs) : null;
    // THE PAIR TRAVELS (RULED #4426 point 2, kanban #4184; version 40): the asker's record and the one held here, two leader-signed sets of k, void
    // k here by proof; every answer carries this seat's record of k (and the pair once held), so the asker assembles it too
    const v40 = proposesEvents(m.contract);
    if (v40 && ask && ask.record) this.#proofAgainstHeld(roundIdBytes, k, ask.record);
    if (v40 && this.leaderEquivocated(roundIdBytes, k) && this.#state(rid, k) !== BATCH.CERTIFIED) return { ok: true, seat, declined: toHex(signOnce(batchDeclineId({ roundId: roundIdBytes, k: BigInt(k) }), this.round.identity.secret)), proof: this.leaderEquivocationOf(roundIdBytes, k) };
    // NO BARE VOID ASK (kanban #4123, ruling #4356 part 1): a colluding seat's ask without the record moved the seats that missed a three-signed
    // set ABSENT -> DECLINED before the next leader's ask with the record arrived - 3 signed / 4 declined, neither certified nor void
    if (!ask.record || typeof ask.record !== 'object') return refuse('a void ask carries batch k\'s record and the signatures over it the asker holds: no bare void ask (kanban #4123)', 400);
    const declined = () => ({ ok: true, seat, declined: toHex(signOnce(batchDeclineId({ roundId: roundIdBytes, k: BigInt(k) }), this.round.identity.secret)) });
    let state = this.#state(rid, k);
    // A SEAT THAT NEVER GOT THE SET SIGNS IT NOW, INSTEAD OF DECLINING (kanban #2103): with one seat of a 5-of-7 round down and the
    // leader's POST /batch to two live seats lost, k held 4 signatures and 2 declines for good - certify needs 5, void 3, and the two
    // could neither sign (maxLagMs) nor decline enough - so the four signers signed nothing later and the book froze until the down
    // seat came back. A void ask that carries k's record and the signatures of at least n - needed + 1 seats (one of them honest, so
    // the set was signed at its cutoff, not back-dated) is signed here as POST /batch would sign it, with every other check
    if (state === BATCH.ABSENT && ask && ask.record) {
      const s = await this.#lateSign(roundIdBytes, m, k, ask, by, budgetMs);
      if (s.ok) return { ok: true, seat, signed: s.signature, batchId: ask.batchId };
      if (s.notYet) return s;
      state = this.#state(rid, k);
    }
    if (state === BATCH.ABSENT) {
      const late = this.now() - this.cutoffOf(k);
      if (late < this.intervalMs) return refuse(`batch ${k}'s cutoff was ${late} ms ago and its set may still be on its way: this seat declines it only from the next cutoff, ${this.intervalMs} ms after`);
      const moved = this.#move(rid, k, BATCH.DECLINED, { write: () => this.db.prepare('INSERT OR IGNORE INTO market_batch_declines (round_id, k) VALUES (?, ?)').run(rid, k) });
      state = moved.ok ? BATCH.DECLINED : this.#state(rid, k);
    }
    if (state === BATCH.DECLINED || state === BATCH.VOID) return declined();
    const held = this.db.prepare('SELECT batch_id, own_sig, certificate, record, reports FROM market_batches WHERE round_id = ? AND k = ?').get(rid, k);
    // A SIGNER THAT HOLDS k CERTIFIED ANSWERS THE CERTIFICATE TOO (kanban #3225): the asker may hold another set of k signed, and only a
    // certificate of k decides k there (#decide's DECIDED branch) - a bare signature over this set left it pending for good
    if (held.own_sig && held.certificate) return { ok: true, seat, signed: held.own_sig, batchId: held.batch_id, certificate: JSON.parse(held.certificate), record: OrderBook.served(held) };
    if (held.own_sig) { let record = null; if (v40) { try { record = OrderBook.served(held); } catch { record = null; } }
      return { ok: true, seat, signed: held.own_sig, batchId: held.batch_id, ...(record ? { record } : {}) }; }
    // the certified record goes with the certificate (kanban #1886): the asker checks it is a set OF BATCH k before it takes k as decided
    return { ok: true, seat, batchId: held.batch_id, certificate: JSON.parse(held.certificate), record: OrderBook.served(held) };
  }

  /**
   * A LATE SIGNATURE OF BATCH k ON A VOID ASK (kanban #2103): the ask's record is the set it names (ask.batchId), and it carries
   * valid signatures of at least n - needed + 1 distinct round seats over that id, k's leader counted - more than the seats that may
   * be faulty, so at least one honest seat signed it inside maxLagMs of its cutoff. Then accept() with every check but the lag one
   * (the leader, each order's locks verified here before the cutoff, the sells and cancels, #signGuard: nothing held above k, nothing
   * below it undecided, nothing of the set in another batch). Answers { ok, signature }, a refusal with `notYet` (the ask is not declined), or
   * why not (the ask is then declined as before).
   */
  async #lateSign(roundIdBytes, m, k, ask, by, budgetMs = null) {
    const record = ask.record;
    if (!record || typeof record !== 'object' || !Array.isArray(record.orders) || String(record.k) !== String(k) || String(record.leaderSig) !== String(ask.leaderSig)) return refuse('that void ask carries no record of batch k');
    // THE CHEAP CHECKS FIRST (kanban #3919, the #2114 fault again): #recordId Ed25519-verifies every sell and cancel of the record, and it ran
    // here before the leader's signature and the lapse were looked at - one seat's pending records of its own lapsed k's (64 of them, 112
    // sells each) made every seat verify them on each void ask: the #2114 variant's batch 2.0 s instead of 0.5 s. The record is first held to
    // what an honest leader takes and to the id it names by the ids it hashes; its items are verified only for a k this seat may still sign
    if (this.#recordTooBig(m, record)) return refuse('that void ask\'s record is not the set it names');
    const pre = this.#recordIdUnchecked(roundIdBytes, record);
    if (!pre.ok || pre.id !== ask.batchId) return refuse('that void ask\'s record is not the set it names');
    const sigs = Array.isArray(ask.sigs) ? ask.sigs.slice(0, 2 * m.seats.length) : [];
    const counted = this.#counted(m, pre.id, [...sigs, { seat: toHex(this.leaderOf(m.contract, k)), signature: ask.leaderSig }]);
    // A SEAT THAT HOLDS k'S RECORD WITH A VALID LEADER SIGNATURE SIGNS IT (kanban #4123, ruling #4356 part 1: "it was only absent"): the
    // n - needed + 1 signatures #2103 asked for are no longer needed - a signer that withholds its signature no longer keeps the absent seats
    // from signing (2 + 4 = 6 >= 5). The leader's signature was checked by #askStands; `counted` stays for the record
    if (!counted.length) return refuse(`batch ${k}'s record carries no valid signature of its leader`);
    // NEVER PAST THE LAPSE (kanban #4317, audit #4138): a late signature skips maxLagMs, so a leader that signed a set at its cutoff, handed it to
    // nobody and asked for it with a void ask once the outcome was known had it signed - 957 s late, 2-of-2 on its own word - and certified: a
    // back-dated batch, a free option on fills. A seat signs late only while k can still be decided by its signers' asks, within BATCH_LAPSE_MS of
    // its cutoff (the #4356 window); past it k is lapsed here and only a certificate signed in time decides it
    if (this.lapsed(k)) return refuse(`batch ${k} lapsed here ${this.now() - this.cutoffOf(k)} ms after its cutoff: no late signature of it`);
    const rec = this.#recordId(roundIdBytes, record);
    if (!rec.ok || rec.id !== ask.batchId) return refuse('that void ask\'s record is not the set it names');
    // RULED #5533 (a), comment 16583: judged on the same evidence as in time - k's signed proposals from the asker's record, else from the
    // seats this seat reaches; each checked, the rest ignored. Without the threshold of them, "not yet" at every version (point 4): no
    // signature, since it cannot judge the orders the other seats reported, and no decline on that ground - a set it refuses on its own
    // (an order whose locks it never verified, a sell its entry does not hold) is declined as before
    const reports = await this.#proposalsOf(roundIdBytes, m, k, record.reports, by, budgetMs);
    if (reports.length < m.needed) {
      const own = this.#check(roundIdBytes, m, OrderBook.canonicalRecord(record), { late: true });
      return own.ok ? { ...refuse(`batch ${k}: not yet - this seat holds ${reports.length} valid proposals of it, fewer than the threshold ${m.needed} it judges the set on`), notYet: true } : own;
    }
    const a = this.accept(roundIdBytes, { ...OrderBook.canonicalRecord(record), reports }, { late: true });
    return a.ok ? { ok: true, signature: a.signature } : a;
  }

  /**
   * Batch k's signed proposals that stand, one per seat: those carried first, then those the other seats keep (GET /batch-reports) - asked
   * only when that round ends LEAD_MARGIN_MS before `by` (a leader's limit D, rulings 16093/16094/16690: its answer comes back before D).
   * With an asker's budget (kanban #5837 point 1, `budgetMs` of a void ask) the round is cut to end LEAD_MARGIN_MS inside it, and not made
   * when nothing is left: a peer's inner ask took the full fetch timeout, the same as the leader's request to that peer, and its late
   * signature was lost to the leader.
   */
  async #proposalsOf(roundIdBytes, m, k, carried, by, budgetMs = null) {
    const valid = this.#standing(roundIdBytes, m, k, carried);
    if (valid.size < m.needed) {
      const now = this.now();
      let waitMs = now + this.fetchTimeoutMs <= by - LEAD_MARGIN_MS ? this.fetchTimeoutMs : 0;
      if (budgetMs !== null) {
        const until = now + Math.min(budgetMs, this.fetchTimeoutMs); // #5837: switch to #limitOf when #5844 lands
        waitMs = Math.min(waitMs, until - LEAD_MARGIN_MS - now);
      }
      if (waitMs > 0) {
        const rid = toHex(roundIdBytes);
        for (const a of await Promise.all((this.peersFor(roundIdBytes) || []).map((b) => this.#ask(`${b}/batch-reports?round=${rid}&k=${k}`, {}, waitMs)))) if (a.ok && a.body) this.#standing(roundIdBytes, m, k, a.body.reports, valid);
      }
    }
    return [...valid.values()];
  }

  /** The signed proposals of batch k in `rs` that stand, added to `valid` (seat -> proposal): one per seat, at most 2n of `rs` looked at. */
  #standing(roundIdBytes, m, k, rs, valid = new Map()) {
    const seats = new Set(m.seats.map((x) => String(x).toLowerCase())), withEvents = proposesEvents(m.contract);
    for (const r of Array.isArray(rs) ? rs.slice(0, 2 * m.seats.length) : []) {
      const seat = String(r && r.seat).toLowerCase();
      if (!valid.has(seat) && !this.#proposalWhy(roundIdBytes, k, r, seats, withEvents)) valid.set(seat, r);
    }
    return valid;
  }

  /**
   * The proposals a set can carry (kanban #6500): `ps` without the padded ones, while all together pass REPORT_IDS_MOST ids and more than the threshold
   * are left. A seat's signed list of made-up ids made the set larger than any peer's door takes. Padded: most of its ids are listed by no honest
   * seat for sure (f proposals or fewer) - an honest seat's long list is its peers' list too, and a seat left out refuses the set.
   */
  #carriable(m, ps) {
    const idsOf = (p) => [...p.orders, ...(Array.isArray(p.events) ? p.events : [])], me = toHex(this.round.pubkey);
    let ids = ps.reduce((n, p) => n + idsOf(p).length, 0);
    if (ids <= REPORT_IDS_MOST) return ps;
    const listed = new Map();
    for (const p of ps) for (const id of new Set(idsOf(p))) listed.set(id, (listed.get(id) || 0) + 1);
    const alone = new Map(ps.map((p) => [p, idsOf(p).filter((id) => listed.get(id) <= m.seats.length - m.needed).length]));
    const kept = new Set(ps);
    for (const p of ps.filter((x) => x.seat !== me && 2 * alone.get(x) > idsOf(x).length).sort((a, b) => alone.get(b) - alone.get(a))) {
      if (ids <= REPORT_IDS_MOST || kept.size <= m.needed) break;
      kept.delete(p);
      ids -= idsOf(p).length;
    }
    return ps.filter((p) => kept.has(p));
  }

  /** GET /batch-reports: the signed proposals this seat keeps beside its record of batch k ([] when none). */
  reportsOf(roundIdBytes, k) {
    const row = this.db.prepare('SELECT reports FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(roundIdBytes), Number(k));
    try { return row && row.reports ? JSON.parse(row.reports) : []; } catch { return []; }
  }

  /** RULED #4426 (version 40): the id of a record of batch k led and signed by k's leader, or null. */
  #leaderSignedId(roundIdBytes, m, k, r) {
    try {
      if (!r || typeof r !== 'object' || !Array.isArray(r.orders) || String(r.k) !== String(k) || !isHex(String(r.leaderSig), 64)) return null;
      const leader = toHex(this.leaderOf(m.contract, k));
      if (String(r.leader).toLowerCase() !== leader) return null;
      const ids = this.#idsOf(roundIdBytes, r);
      if (!ids || !ids.every((x) => isHex(x, 32))) return null;
      const id = toHex(bookBatchId({ roundId: roundIdBytes, k: BigInt(k), orderIds: ids }));
      return verifySchnorr(fromHex(String(r.leaderSig)), fromHex(id), fromHex(leader)) ? id : null;
    } catch { return null; }
  }

  /** Whether this seat holds the proof that k's leader signed two sets of k (RULED #4426). */
  leaderEquivocated(roundIdBytes, k) {
    return !!this.db.prepare('SELECT 1 FROM market_batch_leader_equivocations WHERE round_id = ? AND k = ?').get(Buffer.from(roundIdBytes), Number(k));
  }

  /** The pair of leader-signed records of k this seat holds, or null. */
  leaderEquivocationOf(roundIdBytes, k) {
    const r = this.db.prepare('SELECT record_a, record_b FROM market_batch_leader_equivocations WHERE round_id = ? AND k = ?').get(Buffer.from(roundIdBytes), Number(k));
    try { return r ? [JSON.parse(r.record_a), JSON.parse(r.record_b)] : null; } catch { return null; }
  }

  /**
   * k IS VOID BY PROOF (RULED #4426 points 1 and 3, kanban #4184; version 40): two records of batch k with different contents, each signed by k's
   * leader, prove the leader equivocated on k. A seat holding the pair keeps it (the leader listed as an equivocator on k) and treats k as VOID -
   * its orders wait again as a void batch's do and the book goes on - and takes no certificate of k from then on (the one exception to #4356's
   * "a certificate wins over a lapse"). The leader and one more seat had held k open as a free option and completed A's certificate after the
   * market's close (audit q90-collusion-entry-2). A k already CERTIFIED here keeps its certificate, and a valid certificate of k arriving
   * later moves the proof-void k back to CERTIFIED until G (RULED 16238, kanban #5395 - replaces #4426 points 3 and 4: the certificate wins
   * everywhere; the pair stays as evidence). Below version 40 nothing: answers null. Else { ok, voided } or why not.
   */
  /**
   * NO WITHHELD CERTIFICATE (RULED 16238 point 3, kanban #5395; version 40): a certificate that sits with k's leader alone let that leader
   * split the honest seats - the certificate to some, its two-sets proof to the others. Every signer now sends its signature on k's set to
   * every seat, not only to the leader (#gossipSignature, POST /batch-signature), and any seat that holds the threshold's signatures on one
   * set - k's leader's own counted through the record's leaderSig - assembles the certificate itself, takes it (certify) and relays it.
   * Only sets that carry something (an order, cancel or sell): an empty batch moves no ledger. `gossipSignatures` false turns it off (tests).
   */
  gossipSignatures = true;
  #sigPool = new Map();   // `${round hex}:${k}:${batch id}` -> { record, sigs: Map(seat -> signature), leader, bytes }

  /** A new set into the pool, within its leader's own bounds (kanban #6457). */
  #sigPoolPut(key, entry) {
    this.#sigPool.set(key, entry);
    let n = 0, bytes = 0;
    for (const e of this.#sigPool.values()) if (e.leader === entry.leader) { n++; bytes += e.bytes; }
    for (const [other, e] of this.#sigPool) {
      if (n <= SIG_POOL_PER_LEADER && bytes <= SIG_POOL_LEADER_BYTES) break;
      if (e.leader !== entry.leader || other === key) continue;
      this.#sigPool.delete(other); n--; bytes -= e.bytes;
    }
    while (this.#sigPool.size > SIG_POOL_MOST) this.#sigPool.delete(this.#sigPool.keys().next().value);
  }

  #sigPoolDrop(ridHex, k) { for (const key of [...this.#sigPool.keys()]) if (key.startsWith(`${ridHex}:${k}:`)) this.#sigPool.delete(key); }

  #gossipSignature(roundIdBytes, record, seat, signature) {
    if (!this.gossipSignatures) return;
    if (!(record.orders.length || (record.cancels || []).length || (record.sells || []).length)) return;
    if (String(record.leader).toLowerCase() === String(seat).toLowerCase()) return;   // the leader's own signature is the record's leaderSig
    const body = { record: OrderBook.canonicalRecord(record), sigs: [{ seat, signature }] };
    const peers = this.peersFor(roundIdBytes) || [];
    Promise.all(peers.map((b) => this.#post(b, `/batch-signature?round=${toHex(roundIdBytes)}`, body))).catch(() => {});
  }

  /** POST /batch-signature { record, sigs }: another seat's signature on k's set (RULED 16238 point 3) - held, and certified at the threshold. */
  takeSignature(roundIdBytes, body) {
    const m = this.market(roundIdBytes);
    if (!m.ok) return m;
    if (!proposesEvents(m.contract)) return refuse('signatures travel between seats from version 40 only', 400);
    const record = body && body.record;
    if (!record || typeof record !== 'object' || !/^[0-9]{1,15}$/.test(String(record.k)) || !Array.isArray(body.sigs) || body.sigs.length > m.seats.length) return refuse('a signature is { record, sigs: [{ seat, signature }] }', 400);
    const k = Number(record.k);
    const cutoff = BigInt(this.cutoffOf(k));
    if (cutoff < m.contract.committeeTimeMs || cutoff > m.contract.entryCloseMs + BigInt(this.intervalMs)) return refuse(`batch ${k} is outside this round's book`);
    { const big = this.#recordTooBig(m, record); if (big) return big; }
    const id = this.#leaderSignedId(roundIdBytes, m, k, record);
    if (!id) return refuse(`that set is not signed by batch ${k}'s leader`, 400);
    if (!itemsShaped(record)) return refuse('a signature is { record, sigs: [{ seat, signature }] }', 400);   // kanban #6417
    const rid = Buffer.from(roundIdBytes), ridHex = toHex(roundIdBytes);
    const held = this.db.prepare('SELECT batch_id, own_sig, certificate FROM market_batches WHERE round_id = ? AND k = ?').get(rid, k);
    if (held && held.certificate) return { ok: true, fresh: false, certified: true };
    const key = `${ridHex}:${k}:${id}`;
    let p = this.#sigPool.get(key);
    const theirs = this.#counted(m, id, body.sigs);
    if (!theirs.length) return refuse(`no signature over batch ${k}'s set ${id.slice(0, 16)} by a seat of the round`, 403);
    if (!p) {
      const leader = toHex(this.leaderOf(m.contract, k));
      // WHEN A SET IS KEPT IN THE POOL (kanban #6457)
      if (!theirs.some((s) => s.seat !== leader) && !(held && held.batch_id === id)) return refuse(`batch ${k}'s set ${id.slice(0, 16)} carries no signature beside its leader's`, 403);
      if ([...this.#sigPool.keys()].filter((x) => x.startsWith(`${ridHex}:${k}:`)).length >= SIG_SETS_PER_K) return refuse(`this seat keeps ${SIG_SETS_PER_K} sets of batch ${k} already`, 429);
      const kept = OrderBook.canonicalRecord(record);
      p = { record: kept, sigs: new Map([[leader, String(record.leaderSig)]]), leader, bytes: JSON.stringify(kept).length };
      this.#sigPoolPut(key, p);
    }
    for (const s of theirs) p.sigs.set(s.seat, s.signature);
    if (held && held.own_sig && held.batch_id === id) p.sigs.set(toHex(this.round.pubkey), held.own_sig);
    if (p.sigs.size < m.needed) return { ok: true, fresh: true, held: p.sigs.size, needed: m.needed };
    const cert = { record: p.record, sigs: [...p.sigs].map(([seat, signature]) => ({ seat, signature })) };
    const c = this.certify(roundIdBytes, cert);
    if (!c.ok) return { ok: true, fresh: true, held: p.sigs.size, needed: m.needed, why: c.why };
    if (c.fresh) {
      console.log(`[orders] ${ridHex.slice(0, 16)} batch ${k}: certificate assembled here from ${p.sigs.size} seats' signatures, relayed (kanban #5395)`);
      Promise.all((this.peersFor(roundIdBytes) || []).map((b) => this.#post(b, `/batch-certificate?round=${ridHex}`, cert))).catch(() => {});
    }
    return { ok: true, fresh: !!c.fresh, certified: !c.void };
  }

  /** Batch k is void here by its leader's proof and G has passed: no certificate moves it and no order comes in for it (ruling 16238). */
  #voidForGood(roundIdBytes, m, k) { return m.ok && this.#state(Buffer.from(roundIdBytes), k) === BATCH.VOID && this.leaderEquivocated(roundIdBytes, k) && this.#pastG(m); }
  /** Past the round's G = final_after + 30 min (ruling #4408, #5162 rule 3): from then a proof-void k is never certified (kanban #5395). */
  #pastG(m) {
    try { return BigInt(Math.floor(Number(this.now()))) >= windowsOf(m.contract).finalAfterMs + GATHER_DEADLINE_MS; } catch { return false; }
  }

  /** Two leader-signed sets of k kept as the leader's equivocation proof (evidence, RULED 16238 point 2): answers [idA, idB] or null. */
  #keepProof(roundIdBytes, m, k, recA, recB) {
    const a = this.#leaderSignedId(roundIdBytes, m, k, recA), b = this.#leaderSignedId(roundIdBytes, m, k, recB);
    if (!a || !b || a === b) return null;
    this.db.prepare('INSERT OR IGNORE INTO market_batch_leader_equivocations (round_id, k, leader, record_a, record_b, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(Buffer.from(roundIdBytes), Number(k), toHex(this.leaderOf(m.contract, k)), JSON.stringify(a < b ? recA : recB), JSON.stringify(a < b ? recB : recA), this.now());
    return [a, b];
  }

  voidByLeaderProof(roundIdBytes, k, recA, recB) {
    const m = this.market(roundIdBytes);
    if (!m.ok || !proposesEvents(m.contract)) return null;
    k = Number(k);
    const pair = this.#keepProof(roundIdBytes, m, k, recA, recB);
    if (!pair) return null;
    const [a, b] = pair;
    const rid = Buffer.from(roundIdBytes);
    // A CERTIFIED k STAYS CERTIFIED (RULED 16238 point 2, kanban #5395): the proof voids k only where no certificate of k is known; here it is
    // kept as evidence of the leader's equivocation and the door answers ok - the batch is not void
    if (this.#state(rid, k) === BATCH.CERTIFIED) {
      console.log(`[orders] ${toHex(roundIdBytes).slice(0, 16)} batch ${k}: certified here, and its leader signed two sets - kept as evidence, k stays certified (kanban #5395)`);
      return { ok: true, voided: false, certified: true, evidence: true, fresh: false };
    }
    const moved = this.#move(rid, k, BATCH.VOID, {
      write: () => {
        this.db.prepare('DELETE FROM market_batches WHERE round_id = ? AND k = ?').run(rid, k);
        this.db.prepare('UPDATE market_orders SET batch = NULL WHERE round_id = ? AND batch = ?').run(rid, k);
        this.db.prepare('UPDATE market_book_events SET batch = NULL WHERE round_id = ? AND batch = ?').run(rid, k);
        this.db.prepare('INSERT OR IGNORE INTO market_batch_declines (round_id, k) VALUES (?, ?)').run(rid, k);
        this.db.prepare('INSERT OR IGNORE INTO market_batch_voids (round_id, k) VALUES (?, ?)').run(rid, k);
      },
    });
    if (moved.ok) { console.log(`[orders] ${toHex(roundIdBytes).slice(0, 16)} batch ${k}: its leader signed two sets (${a.slice(0, 16)}, ${b.slice(0, 16)}) - void by proof (kanban #4184)`); return { ok: true, voided: true, fresh: true }; }
    if (moved.from === BATCH.VOID) return { ok: true, voided: true, fresh: false };
    if (moved.from === BATCH.CERTIFIED) return { ok: true, voided: false, certified: true, evidence: true, fresh: false };   // certified meanwhile
    return moved;
  }

  /** The pair, if `rec` and the set this seat holds for k are two leader-signed sets of k: voids k by proof (version 40). */
  #proofAgainstHeld(roundIdBytes, k, rec) {
    const row = this.db.prepare('SELECT batch_id, record FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(roundIdBytes), Number(k));
    if (!row || !rec) return null;
    let held = null; try { held = JSON.parse(row.record); } catch { return null; }
    return this.voidByLeaderProof(roundIdBytes, k, held, rec);
  }

  /**
   * POST /batch-void: enough seats can never sign batch k that the threshold can no longer be reached - its orders wait again.
   * A SEAT THAT SIGNED ANOTHER SET OF k CAN NEVER SIGN THIS ONE (kanban #2026, #1489; refute of #1519/#1697/#1886): k's leader signed two
   * sets and split the honest seats between them 3/3 - neither set reached the threshold, nobody declined (every honest seat had signed
   * one), k stayed PENDING at every leader and #signGuard kept every seat from signing a later batch: the book froze for good. A void now
   * also carries `sets`: [{ batchId, ids, sigs: [{ seat, signature }] }], each set's ids hashing under (round, k) to its batchId and each
   * signature that seat's over that id. For EVERY set (the ones named and any other), the seats that cannot sign it - its decliners, and
   * the seats that signed a set of k other than it (never a seat that signed it) - must be at least n - needed + 1: no set of k can then
   * be certified (an honest seat signs one set per batch and never declines one it signed, #voidAsk). Declines alone are the same rule as before.
   * SUPERSEDED by kanban #3384 (see THE VOID RULE below): sets no longer void k; they only show who signed (equivocation evidence) or certify it.
   */
  applyVoid(roundIdBytes, body) {
    const m = this.market(roundIdBytes);
    if (!m.ok) return m;
    if (!body || !/^[0-9]{1,15}$/.test(String(body.k))) return refuse('a void is { k, declines, sets }', 400);
    // A VOID BY THE LEADER'S PROOF (RULED #4426, kanban #4184; version 40): { k, proof: [record, record] }, two leader-signed sets of k
    if (Array.isArray(body.proof) && body.proof.length === 2) {
      const v = this.voidByLeaderProof(roundIdBytes, body.k, body.proof[0], body.proof[1]);
      if (v && v.ok) return v;
      return refuse(v ? v.why || `batch ${body.k} is not void here` : 'that is no proof: two different sets of batch k, each signed by its leader', v ? 409 : 400);
    }
    const k = BigInt(body.k);
    // ONE VERIFY BUDGET PER VOID (kanban #2678, #1489 r2-attest-2, bypass of #1686): declines were bounded to the seats, but each of up to
    // seats + 1 made-up `sets` ran #counted with its own SIG_TRIES_PER_SEAT x seats - ~119 BIP-340 verifies per stranger's POST before the 403.
    // Now k must be a batch of this round's book (as #askStands), and declines and every set share SIG_TRIES_PER_SEAT x seats verifies in all.
    const cutoff = BigInt(this.cutoffOf(k));
    if (cutoff < m.contract.committeeTimeMs || cutoff > m.contract.entryCloseMs + BigInt(this.intervalMs)) return refuse(`batch ${k} is outside this round's book: nothing to void`);
    const spend = { left: SIG_TRIES_PER_SEAT * m.seats.length };
    const msg = batchDeclineId({ roundId: roundIdBytes, k });
    // A VOID'S DECLINES ARE BOUNDED BY THE ROUND'S SEATS (kanban #1686): one stranger's POST /batch-void of ~20,000 junk declines held
    // the seat's event loop ~15 s, one BIP-340 verify each. A list longer than the round's seats is refused before any verify, a seat
    // already counted is not verified again, and one (seat, signature) pair is tried once.
    if (body.declines != null && !Array.isArray(body.declines)) return refuse('a void is { k, declines }', 400);
    const declines = body.declines || [];
    if (declines.length > m.seats.length) return refuse(`that void carries ${declines.length} declines and the round has ${m.seats.length} seats`, 400);
    // THE VOID RULE (kanban #3384, closes #3171 #3175 #3194 #3203; spec "Batch voids"): (1) a certified set of k is final - a void is
    // refused once any set of k carries a valid certificate (held here, or named in the void); (2) before a certificate a void needs
    // declines from at least the certificate threshold (needed) of distinct round seats that signed NO set of k: with needed > n/2 a void
    // quorum and a certificate quorum share more seats than may be faulty, so they share an honest seat, which never both signs and
    // declines; (3) a decline by a seat that signed a set of k is equivocation - it is refused and kept as slashable evidence (the signed
    // set and the signed decline, market_batch_equivocations); (4) a competing set counts only with its own valid certificate - an
    // uncertified or invented second set never voids k (it was #2026's 3/3 split path; #3175/#3203 voided a certified k with it).
    // Measured before: one faulty non-leader that signed the certified set (#3194) or named an invented set (#3203) plus two ABSENT
    // declines met the old n - needed + 1 = 3 and voided k at three honest seats while three held it CERTIFIED.
    // k's leader signed every set it handed out (its leaderSig), so its decline counts only where the round's other seats cannot reach
    // the threshold alone (2 of 2): there the void quorum is every seat.
    const leaderHex = toHex(this.leaderOf(m.contract, k)).toLowerCase();
    const leaderCounts = m.contract.nodes.length - 1 < m.needed;
    // BEFORE ANY VERIFY (kanban #2678 kept): fewer distinct seats named in the declines than `needed` is refused at once - sets alone
    // never void k, so a void of made-up sets costs no signature check
    { const named = new Set(declines.filter((d) => d && isHex(d.seat, 32) && isHex(d.signature, 64) && m.seats.includes(d.seat)
        && (leaderCounts || String(d.seat).toLowerCase() !== leaderHex)).map((d) => d.seat));
      if (named.size < m.needed) return refuse(`${named.size} seats declined batch ${k} and it is void only once ${m.needed} that signed no set of it have`, 403); }
    const rid = Buffer.from(roundIdBytes), kn = Number(k);
    // the declines first: a void whose valid declines are fewer than `needed` is refused before any set is verified (kanban #2678)
    const verified = [], tried = new Set();
    for (const d of declines) {
      if (!d || !isHex(d.seat, 32) || !isHex(d.signature, 64) || !m.seats.includes(d.seat) || verified.some((v) => v.seat === d.seat)) continue;
      if (!leaderCounts && String(d.seat).toLowerCase() === leaderHex) continue;
      const pair = `${d.seat}:${d.signature}`;
      if (tried.has(pair)) continue;
      tried.add(pair);
      spend.left--;
      if (verifySchnorr(fromHex(d.signature), msg, fromHex(d.seat))) verified.push(d);
    }
    if (verified.length < m.needed) return refuse(`${verified.length} seats declined batch ${k} and it is void only once ${m.needed} that signed no set of it have`, 403);
    // every seat known here to have signed a set of k, with that signature: this seat's own row, and each set the void names
    const signedSet = new Map();   // seat -> { batchId, signature }
    const row = this.db.prepare('SELECT batch_id, record, own_sig, certificate FROM market_batches WHERE round_id = ? AND k = ?').get(rid, kn);
    if (row) {
      let rec = null, cert = null;
      try { rec = JSON.parse(row.record); } catch {}
      try { cert = row.certificate ? JSON.parse(row.certificate) : null; } catch {}
      if (row.own_sig) signedSet.set(toHex(this.round.pubkey).toLowerCase(), { batchId: row.batch_id, signature: row.own_sig });
      if (rec && isHex(String(rec.leader), 32) && isHex(String(rec.leaderSig), 64)) signedSet.set(String(rec.leader).toLowerCase(), { batchId: row.batch_id, signature: rec.leaderSig });
      const cs = Array.isArray(cert) ? cert : (cert && Array.isArray(cert.sigs) ? cert.sigs : []);
      for (const s of cs) if (s && isHex(s.seat, 32) && isHex(s.signature, 64)) signedSet.set(s.seat.toLowerCase(), { batchId: row.batch_id, signature: s.signature });
    }
    for (const x of (Array.isArray(body.sets) ? body.sets : []).slice(0, m.seats.length + 1)) {
      if (!x || !isHex(x.batchId, 32) || !Array.isArray(x.ids) || x.ids.length > 100000 || !x.ids.every((i) => isHex(i, 32)) || !Array.isArray(x.sigs)) continue;
      let id;
      try { id = toHex(bookBatchId({ roundId: roundIdBytes, k, orderIds: x.ids })); } catch { continue; }
      if (id !== x.batchId) continue;
      const signers = this.#counted(m, id, x.sigs, spend);
      // (1)/(4) a set of k with its own certificate decides k: never void
      if (signers.length >= m.needed) return refuse(`batch ${k} is certified under ${id.slice(0, 16)}: a certified set is final, it cannot be void`);
      for (const s of signers) if (!signedSet.has(s.seat)) signedSet.set(s.seat, { batchId: id, signature: s.signature });
    }
    const ok = new Set(), equivocated = [];
    for (const d of verified) {
      const signed = signedSet.get(d.seat.toLowerCase());
      if (signed) equivocated.push({ seat: d.seat, decline: d.signature, ...signed });
      else ok.add(d.seat);
    }
    if (equivocated.length) {
      const now = Date.now();
      const put = this.db.prepare('INSERT OR IGNORE INTO market_batch_equivocations (round_id, k, seat, decline_sig, batch_id, set_sig, seen_ms) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const e of equivocated) put.run(rid, kn, e.seat, e.decline, e.batchId, e.signature, now);
    }
    const enough = m.needed;
    if (ok.size < enough) {
      const eq = equivocated.length ? `; ${equivocated.length} decline(s) came from seats that signed a set of it (equivocation, kept as evidence)` : '';
      return refuse(`${ok.size} seats that signed no set of batch ${k} declined it and it is void only once ${enough} have${eq}`, 403);
    }
    // ABSENT, DECLINED or SIGNED -> VOID, for good
    const moved = this.#move(rid, kn, BATCH.VOID, {
      write: () => {
        this.db.prepare('DELETE FROM market_batches WHERE round_id = ? AND k = ?').run(rid, kn);
        this.db.prepare('UPDATE market_orders SET batch = NULL WHERE round_id = ? AND batch = ?').run(rid, kn);
        this.db.prepare('UPDATE market_book_events SET batch = NULL WHERE round_id = ? AND batch = ?').run(rid, kn);
        this.db.prepare('INSERT OR IGNORE INTO market_batch_declines (round_id, k) VALUES (?, ?)').run(rid, kn);
        this.db.prepare('INSERT OR IGNORE INTO market_batch_voids (round_id, k) VALUES (?, ?)').run(rid, kn);
      },
    });
    if (!moved.ok) {
      if (moved.from === BATCH.VOID) return { ok: true, voided: true, fresh: false };
      if (moved.from === BATCH.CERTIFIED) return refuse(`batch ${k} is certified here: it cannot be void`);
      return moved;
    }
    return { ok: true, voided: true };
  }

  /**
   * One request to another seat, given up after fetchTimeoutMs (kanban #1150: a peer that never answered held the leader - and every
   * batch after it - up), or after `timeoutMs` when shorter (kanban #5837). Answers { ok, body } or { ok: false, why }. `over` (an AbortSignal)
   * gives it up at once: its round of asks has ended.
   */
  async #ask(url, opts = {}, timeoutMs = this.fetchTimeoutMs, over = null) {
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    const waitMs = Math.max(0, Math.min(this.fetchTimeoutMs, timeoutMs));
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => { if (ac) ac.abort(); reject(new Error(`no answer in ${waitMs} ms`)); }, waitMs);
      if (over) over.addEventListener('abort', () => { if (ac) ac.abort(); reject(new Error('its round of asks is over')); }, { once: true });
    });
    late.catch(() => {});
    try {
      const r = await Promise.race([this.fetcher(url, ac ? { ...opts, signal: ac.signal } : opts), late]);
      // kanban #2705 (#1489 r4-gossip-5): a refusal is a reason, not a body - one seat answered every ask with a 409 streaming junk and each
      // leader buffered whatever came in BATCH_FETCH_MS (96 MiB measured); now its first REFUSAL_MOST bytes, the stream cancelled after
      if (!r.ok) return { ok: false, why: String(await Promise.race([textUpTo(r, REFUSAL_MOST).catch((e) => `its refusal: ${e.message}`), late])).trim() };
      return { ok: true, body: readableAsText(await Promise.race([jsonUpTo(r, BODY_MOST), late])) }; // kanban #2458: capped at what a door takes; #6739
    } catch (e) { return { ok: false, why: e.message }; } finally { clearTimeout(timer); }
  }

  async #post(base, path, body, timeoutMs = this.fetchTimeoutMs, over = null) {
    const a = await this.#ask(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, timeoutMs, over);
    return a.ok ? { ok: true, ...a.body } : a;
  }

  async #proposalOf(base, rid, k, timeoutMs = this.fetchTimeoutMs, over = null) { const a = await this.#ask(`${base}/batch-proposal?round=${rid}&k=${k}`, {}, timeoutMs, over); return a.ok && proposalShaped(a.body) ? a.body : null; }

  /**
   * A SEAT IS ASKED ONCE NOTHING BELOW k IS UNDECIDED THERE (`ready(i)`, go()): a seat that holds a lower batch undecided cannot sign k late
   * (#signGuard), so it declines k for good. This seat's own answer waits the same way, for its own store.
   */
  #decide(roundIdBytes, m, k, record, id, peers, known, lane, ready, then, by) {
    const rid = toHex(roundIdBytes);
    const toAll = (path, body) => Promise.all(peers.map((b, i) => lane.post(i, () => this.#post(b, path, body))));
    const certified = (counted) => {
      const cert = { record, sigs: counted };
      const mine = this.certify(roundIdBytes, cert);
      if (!mine.ok) return { state: 'PENDING', why: mine.why };
      toAll(`/batch-certificate?round=${rid}`, cert);
      return { state: 'CERTIFIED', sigs: counted.length };
    };
    const out = { d: null, look: () => {}, go: () => {}, stop: () => {} };
    const take = (d) => { out.d = d; then(); };
    const signed = () => known.sigs.filter((s) => s.batchId === id);
    const counted = this.#counted(m, id, signed());
    if (counted.length >= m.needed) { take(certified(counted)); return out; }
    // this seat's own signed ask, naming the set k's leader signed (kanban #1167: the seats answer nothing else)
    // with the record and the signatures counted so far (kanban #2103): a seat that never got the set signs it late (#lateSign)
    const bare = this.voidAskFor(roundIdBytes, k, record);
    // kanban #3384: a void needs `needed` decliners that signed nothing, so once n - needed + 1 seats signed the set it can never be
    // void - the only way on is the late signatures (#lateSign), and the ask always carries the record and the signatures then
    // NO BARE VOID ASK (kanban #4123, ruling #4356 part 1): the ask always carries the asker's view of k - its record and every signature
    // over it the asker holds; a seat that holds the record signs it (it was only absent) instead of declining
    const ask = bare && { ...bare, record, sigs: counted };
    if (!ask) { take({ state: 'PENDING', why: `the set of batch ${k} does not read: no void ask for it` }); return out; }
    const answers = peers.map(() => null), asked = peers.map(() => false), over = new AbortController();
    let left = peers.length, own = null, ownAsked = false;
    const ownReady = () => !this.pending(roundIdBytes, { lapsedOut: true }).some((j) => j < Number(k));
    // kanban #5837 point 1: each peer is told what its request has left when it is sent (its budget, from k's limit `by`), so an inner ask it
    // makes ends inside it; this seat's own ask keeps its limit `by` and carries no budget
    const budget = () => Math.max(0, Math.floor(Math.min(this.fetchTimeoutMs, by - this.now())));
    const askOwn = () => {
      if (ownAsked || !ownReady()) return;
      ownAsked = true;
      left++;
      this.voidAsk(roundIdBytes, k, ask, { by }).catch((e) => refuse(e.message)).then((a) => { own = a; left--; out.look(); }).catch(unread(rid, k));
    };
    const judge = () => {
      askOwn();
      // AN ANSWER'S CERTIFICATE NO LONGER THAN THE ROUND'S SEATS (kanban #2175): a longer one is ignored, never verified
      const all = [...(own ? [own] : []), ...answers.filter((a) => a && a.ok && (a.batchId === undefined || typeof a.batchId === 'string')
        && (a.certificate == null || (Array.isArray(a.certificate) && a.certificate.length <= m.seats.length)))];
      // a seat that holds the batch certified without having signed it answers the certificate (kanban #1150: it used to decline it)
      const now = this.#counted(m, id, [...signed(), ...all.filter((a) => a.signed && a.batchId === id).map((a) => ({ seat: a.seat, signature: a.signed })),
        ...all.filter((a) => Array.isArray(a.certificate) && a.batchId === id).flatMap((a) => a.certificate)]);
      if (now.length >= m.needed) return certified(now);
      // A CERTIFICATE FOR ANOTHER SET DECIDES k (kanban #1697, #1762): k's leader signed two sets and the threshold signed the other one -
      // this set can never be certified (an honest seat signs one set per batch) and k is not pending: the book moves on
      // ONLY A CERTIFICATE OF BATCH k (kanban #1886, refute of #1697/#1762): a seat answered the void ask for a half-signed k with the
      // genuine certificate of an earlier batch - k was taken as decided, never voided, the seats that signed it held it pending for good
      // and signed no later batch. The answer carries the certified record: it is batch k's (record.k), led and signed by k's leader, its
      // ids hash to the batchId named under (round, k), and the threshold signed that id. Anything else is ignored and k goes on to void.
      const other = all.find((a) => Array.isArray(a.certificate) && isHex(String(a.batchId), 32) && a.batchId !== id && this.#certificateOfK(roundIdBytes, m, k, a));
      if (other) {
        // stored here if it can be (this seat may hold the other set signed: two sets for one batch are not stored, k is decided still)
        this.certify(roundIdBytes, { record: other.record, sigs: other.certificate });
        return { state: 'DECIDED', batchId: other.batchId, why: `batch ${k} is certified under ${String(other.batchId).slice(0, 16)}` };
      }
      if (proposesEvents(m.contract)) {
        // RULED #4426 (kanban #4184; version 40), once no certificate of k is known (RULED 16238, kanban #5395): an answer's record of k that
        // is another leader-signed set than this one, or the pair an answer carries, voids k here by proof; the proof goes to every peer
        let pair = null;
        for (const a of answers) {
          if (!a || !a.ok) continue;
          if (Array.isArray(a.proof) && a.proof.length === 2) { const v = this.voidByLeaderProof(roundIdBytes, k, a.proof[0], a.proof[1]); if (v && v.ok && v.voided) { pair = a.proof; break; } }
          if (a.record && a.batchId !== id) { const v = this.voidByLeaderProof(roundIdBytes, k, record, a.record); if (v && v.ok && v.voided) { pair = [record, a.record]; break; } }
        }
        if (pair) {
          toAll(`/batch-void?round=${rid}`, { k: String(k), proof: pair });
          return { state: 'VOID', why: `batch ${k}'s leader signed two sets of it (kanban #4184)` };
        }
      }
      const declines = all.filter((a) => a.declined).map((a) => ({ seat: a.seat, signature: a.declined }));
      // EVERY SET OF k A SEAT SIGNED, with its ids (kanban #2026): this set's signatures, and each other set k's leader signed that a
      // seat holds signed - from the proposals' pending items and the void-ask answers. A seat holding another set never signs this one.
      const sets = new Map();
      const add = (bid, seat, signature) => {
        if (!sets.has(bid)) {
          const rec = bid === id ? record : known.records.get(bid);
          const ids = rec && Array.isArray(rec.orders) ? this.#idsOf(roundIdBytes, rec) : null;
          if (!ids) return;
          sets.set(bid, { batchId: bid, ids, sigs: [] });
        }
        sets.get(bid).sigs.push({ seat, signature });
      };
      for (const s of now) add(id, s.seat, s.signature);
      for (const s of known.sigs) if (s && s.batchId !== id) add(s.batchId, s.seat, s.signature);
      for (const a of all) if (a.signed && isHex(String(a.batchId), 32)) add(a.batchId, a.seat, a.signed);
      const signedSets = [...sets.values()].map((x) => ({ ...x, sigs: this.#counted(m, x.batchId, x.sigs) })).filter((x) => x.sigs.length);
      // two sets or more are the leader's equivocation proof; one set alone adds nothing to its declines (the void it always was)
      const body = signedSets.length >= 2 ? { k: String(k), declines, sets: signedSets } : { k: String(k), declines };
      const voided = this.applyVoid(roundIdBytes, body);
      if (!voided.ok) return { state: 'PENDING', why: voided.why };
      toAll(`/batch-void?round=${rid}`, body);
      return { state: 'VOID', declined: declines.length, sets: body.sets ? body.sets.length : 0 };
    };
    out.stop = () => over.abort();
    out.look = () => {
      if (over.signal.aborted) return;
      const d = judge();
      if (d.state === 'PENDING' && left > 0) return;
      const was = out.d;
      out.d = d;
      if (d.state !== 'PENDING') over.abort();
      if (!was || d.state !== 'PENDING') then();
    };
    out.go = () => peers.forEach((b, i) => {
      if (asked[i] || over.signal.aborted || !ready(i)) return;
      asked[i] = true;
      lane.ask(i, () => (over.signal.aborted ? null : this.#post(b, `/batch-void-ask?round=${rid}&k=${k}`, { ...ask, budgetMs: budget() }, this.fetchTimeoutMs, over.signal)))
        .then((a) => { answers[i] = a; left--; out.look(); }).catch(unread(rid, k));
    });
    out.go();
    out.look();
    return out;
  }

  /**
   * A void-ask answer's certificate is a certificate OF BATCH k (kanban #1886): its record is k's, led by k's leader, the ids it names
   * hash under (round, k) to the batchId named, k's leader signed that id and the threshold of the round's seats did.
   */
  #certificateOfK(roundIdBytes, m, k, a) {
    try {
      const r = a.record;
      if (!r || typeof r !== 'object' || !Array.isArray(r.orders) || String(r.k) !== String(k) || !isHex(String(r.leaderSig), 64)) return false;
      const leader = toHex(this.leaderOf(m.contract, k));
      if (String(r.leader) !== leader) return false;
      const ids = this.#idsOf(roundIdBytes, r);
      if (!ids || !ids.every((x) => isHex(x, 32))) return false;
      const id = toHex(bookBatchId({ roundId: roundIdBytes, k: BigInt(k), orderIds: ids }));
      if (id !== String(a.batchId) || !verifySchnorr(fromHex(String(r.leaderSig)), fromHex(id), fromHex(leader))) return false;
      return this.#counted(m, id, a.certificate).length >= m.needed;
    } catch { return false; }
  }

  /** A proposal's pending item a leader may decide (kanban #1519): k in the round's book, the record reads to batchId, k's leader signed it. */
  #pendingStands(roundIdBytes, m, x) {
    try {
      if (!x || typeof x !== 'object' || !x.record || typeof x.record !== 'object' || !Array.isArray(x.record.orders)) return false;
      if (!/^[0-9]{1,15}$/.test(String(x.k)) || String(x.record.k) !== String(x.k) || !isHex(x.batchId, 32) || !isHex(String(x.record.leaderSig), 64)) return false;
      const k = BigInt(x.k), cutoff = BigInt(this.cutoffOf(k));
      if (cutoff < m.contract.committeeTimeMs || cutoff > m.contract.entryCloseMs + BigInt(this.intervalMs)) return false;
      const leader = toHex(this.leaderOf(m.contract, k));
      if (String(x.record.leader) !== leader) return false;
      // the leader's signature over the CLAIMED id first (kanban #1934, #1971, #2004): a forged item costs one Schnorr verify and stops
      // its proposal's pending list (lead()), never a #recordId of its cancels and sells first
      if (!verifySchnorr(fromHex(String(x.record.leaderSig)), fromHex(String(x.batchId)), fromHex(leader))) return null;
      // kanban #2114 (#1489 v1-refute-56-s3-1): the serving seat leads a k of its own and signs its record, so the Schnorr check passes,
      // and #recordId then Ed25519-verified every sell of it (3000 fresh ones: lead() 2 s, every batch). Deciding a pending item needs only
      // that the record reads to the id its leader signed - by the ids it hashes, as voidAskFor names it; its sells and cancels are
      // verified where the record is taken into a book (accept), each held first to what an honest leader takes (#recordTooBig)
      if (this.#recordTooBig(m, x.record)) return null;
      const ids = this.#idsOf(roundIdBytes, x.record);
      // kanban #5011: ids that are not 32 hex bytes read to no batch (fromHex is strict), so the record does not stand: stop this list as before
      if (!ids || !ids.every((y) => isHex(y, 32)) || toHex(bookBatchId({ roundId: roundIdBytes, k, orderIds: ids })) !== String(x.batchId)) return null;
      return true;
    } catch { return false; }
  }

  /**
   * A PROPOSAL'S PENDING ITEMS, BOUNDED (kanban #1934, #1971, #2004, a bypass of #1547/#1728): every item of a seat's pending list went
   * through #recordId (an Ed25519 verify per cancel and sell) and a Schnorr verify of its leaderSig, without bound - 3000 invented items
   * of one seat's GET /batch-proposal made lead() take 2-5 s and the batch pass its signing limit. An honest seat holds one record per k,
   * so per proposal: at most one item per k, at most PENDING_PER_PROPOSAL items, and nothing more of that list after the first item whose
   * signature or record does not stand (malformed items are skipped for free). Not a protocol rule.
   */
  #pendingWorthTaking(roundIdBytes, m, list) {
    const out = [];
    if (!Array.isArray(list)) return out;
    const ks = new Set();
    for (const x of list) {
      if (out.length >= PENDING_PER_PROPOSAL) break;
      const kk = x && typeof x === 'object' ? String(x.k) : '';
      if (ks.has(kk)) continue;
      const st = this.#pendingStands(roundIdBytes, m, x);
      if (st === null) break;
      if (!st) continue;
      ks.add(kk);
      out.push(x);
    }
    return out;
  }

  /**
   * LEAD BATCH k (the round's seat k mod n, at its cutoff). `dropCertificate` (a test of a leader that stops after collecting
   * the signatures): the certificate is not handed out. Answers { ok, batchId, orderIds, heldBy, certified, decided, timings }.
   */
  /**
   * THE BATCHES THIS SEAT IS LEADING NOW (kanban #4087, spec ruling #4357 1, comment 12645): "<round hex>:<k>", named in its proposals
   * (`leading`), so the next leader knows k's set is still on its way and leaves k's orders out (#leadOnce).
   */
  leadingNow = new Set();

  async lead(roundIdBytes, k, opts = {}) {
    const key = `${toHex(roundIdBytes)}:${Number(k)}`;
    // ONE LEAD OF A BATCH AT A TIME (kanban #5213, review finding 2): a second call while the first collects would decide k on its own - one could
    // skip k and the other sign a set of it - and the first to end would clear the other's `leading`
    if (this.leadingNow.has(key)) return refuse(`this seat is leading batch ${k} already`);
    this.leadingNow.add(key);
    const run = { lanes: [], until: Infinity, backstop: Infinity, expired: false, over: false };
    const once = this.#leadOnce(roundIdBytes, k, opts, run);
    once.catch(() => {});
    const timers = [];
    const at = (t, v) => (Number.isFinite(t) ? new Promise((r) => { timers.push(setTimeout(() => r(v), Math.max(0, t - this.now()))); }) : null);
    try {
      if (run.expired) return refuse(`batch ${k}'s limit had passed when its lead began: only the batches before it are decided`);
      const late = refuse(`batch ${k}'s limit came before its lead ended: nothing of it is signed`);
      const backstop = at(run.backstop, late);
      const out = await (backstop ? Promise.race([once, backstop]) : once);
      run.endLapsed?.();   // kanban #3757: k's result waits for no answer on a lapsed batch, and none is asked after it: the next lead goes on with them
      if (out === late) return out;
      const until = at(run.until);
      await (until ? Promise.race([Promise.all(run.lanes), until]) : Promise.all(run.lanes));
      return out;
    } finally {
      for (const t of timers) clearTimeout(t);
      run.over = true;
      this.leadingNow.delete(key);
    }
  }

  /** The skip of batch k this seat made as its leader (kanban #5213, ruling 15989 A (i)): { why, skippedMs }, or null. */
  #skipOf(rid, k) {
    let r = null;
    try { r = this.db.prepare('SELECT why, skipped_ms FROM market_batch_skips WHERE round_id = ? AND k = ?').get(rid, Number(k)); } catch { r = null; }
    return r ? { why: String(r.why), skippedMs: Number(r.skipped_ms) } : null;
  }

  async #leadOnce(roundIdBytes, k, { dropCertificate = false } = {}, run = { lanes: [], until: Infinity }) {
    const lanes = run.lanes;
    const m = this.market(roundIdBytes);
    if (!m.ok) return m;
    if (!this.leads(roundIdBytes, k)) return refuse(`batch ${k} is led by the round's seat ${BigInt(k) % BigInt(m.contract.nodes.length)}, not this one`);
    // A SKIPPED BATCH IS NOT LED AGAIN (kanban #5213, spec ruling 15989 A (i), review finding 2): lead(k) retried after k-1's maxLag certified the k
    // it had skipped. The skip is kept in this seat's store, so a retry or a restart answers it again and asks no seat
    { const skip = this.#skipOf(Buffer.from(roundIdBytes), k);
      if (skip) return { ok: false, state: 'SKIPPED', k: String(k), why: skip.why, final: true, decided: [] }; }
    // A CLOSED MARKET ASKS NOBODY (kanban #576, measured 2026-10-23 02:1xZ on test host seat 1: 2,346 batch-proposal requests a minute,
    // every one for one of the 23 book rounds it held - all closed, none with an undecided batch): nothing trades after the close
    // (#check refuses such a batch), so only a batch still pending here is decided; the seats holding one pending lead it in turn
    // ... AND A LAPSED BATCH PAST G DOES NOT HOLD IT OPEN (kanban #5950, measured 2026-12-19 on the test seats: ~1,000 GET /batch-proposal and
    // ~1,000 POST /batch-void-ask a minute per seat, for rounds closed 57 days, each with a batch one seat signed and nobody certified or voided -
    // a lapse is never a void, so pending() names it for good). Past G a certificate of a lapsed batch is not taken any more (#5245), and no
    // seat signs it late (#lateSign): no answer to an ask moves it. Before G it is asked as before (a late certificate still counts then).
    if (BigInt(this.cutoffOf(k)) > m.contract.entryCloseMs + BigInt(this.intervalMs)
      && !this.pending(roundIdBytes, { lapsedOut: pastG(m.contract, this.now()) }).length) return { ok: true, empty: true, decided: [] };
    const rid = toHex(roundIdBytes);
    const t0 = this.now();
    const peers = this.peersFor(roundIdBytes);
    // ONE LANE PER SEAT (kanban #5213, review w3v3 finding 1): what this lead posts to a seat goes in order - k-1's certificate before k's void ask
    // or set, which the seat signs only above a decided k-1 - and a slow seat's lane holds up no other. lead() ends once every lane has.
    lanes.push(...peers.map(() => Promise.resolve()));
    const send = (i, f) => (lanes[i] = lanes[i].then(f));
    // A LAPSED BATCH'S ASKS LEAVE THE LANE (kanban #3757, model spec/tla/lead-lanes): 64 of them, 100 ms each, held k's set back past its limit. No
    // seat signs a lapsed batch late (#lateSign), so its ask needs no order; what is decided on it still reaches a seat before all sent after it
    const inLane = { ask: send, post: send };
    const asks = peers.map(() => atMost(VOID_CONCURRENCY)), posts = peers.map(() => atMost(VOID_CONCURRENCY));
    const aside = {
      ask: (i, f) => { const sent = asks[i](f); lanes.push(sent); return sent; },
      post: (i, f) => { const sent = posts[i](f); lanes[i] = Promise.all([lanes[i], sent]); return sent; },
    };
    const B = this.intervalMs;
    const leadEnd = this.#limitOf(m, k);
    const deadlineGap = Math.floor(B / 20), backstopGap = Math.floor(B / 50), lastStartGap = Math.floor(B / 10);
    const signBy = leadEnd - deadlineGap;
    run.until = signBy;
    run.backstop = leadEnd - backstopGap;
    const expired = t0 >= leadEnd - lastStartGap;
    run.expired = expired;
    // the re-ask of k-1's leader keeps its end, half an interval before leadEnd (ruling 15989 1; not shortened, ruling 16094)
    const pollBy = leadEnd - Math.floor(B / 2);
    const prevK = Number(k) - 1;
    const prevLagEnd = this.cutoffOf(prevK) + this.maxLagMs;
    const ridBuf = Buffer.from(roundIdBytes);
    const certifiedHere = (kn) => { const r = this.db.prepare('SELECT batch_id, certificate FROM market_batches WHERE round_id = ? AND k = ?').get(ridBuf, kn); return r && r.certificate ? String(r.batch_id) : null; };
    const S = {
      own: null,
      latest: peers.map(() => null),
      inFlight: peers.map(() => 0),
      unanswered: peers.map(() => false),
      thresholdAt: null,
      pending: new Map(),
      deciding: new Map(),
      gaveUp: new Set(),
      recorded: new Set(),
      prevSaid: null,
      prevAskedAt: t0,
      silentReasked: false,
      reaskedAfterVoid: false,
      yielded: false,
    };
    const decided = [], heldOut = new Set();
    // kanban #4466: the cancels and sells a lapsed batch's sets name (id -> its entry), held out as its orders are - see below
    const lapsedEvents = new Map();
    let holdBefore = null;
    // an order the leader itself holds tradable, unbatched, from before the cutoff and the close (its own #check asks the same)
    const limit = Math.min(this.cutoffOf(k), Number(m.contract.entryCloseMs));
    const orderQ = this.db.prepare('SELECT batch, received_ms FROM market_orders WHERE order_id = ?');
    const readyHere = (o) => { const r = orderQ.get(o);
      return !!r && r.batch === null && Number(r.received_ms) < limit && !(holdBefore !== null && Number(r.received_ms) < holdBefore); };
    // 1. EVERY PENDING BATCH FIRST: certified, void, or the book waits
    // A PENDING ITEM COUNTS ONLY IF ITS LEADER SIGNED IT (kanban #1519: one seat listing an invented batch - junk leaderSig, or no
    // record at all - made every leader's lead() refuse "still undecided" or throw, for every batch after: no seat signs it and none can
    // decline it, #askStands refusing an unsigned set). Checked as #askStands checks a void ask: k inside the round's book, the record
    // reads, its id is the batchId named, and k's leader signed that id; anything else is skipped, never thrown on.
    // ONLY A BATCH THAT CAN BE DECIDED NOW HOLDS THE BOOK (kanban #1697, #1762: a seat leads every n-th batch, so it signed a record for a
    // later batch k' it leads and listed it pending - no seat can decline k' before cutoff(k') + interval, and every leader before k'
    // refused "still undecided"; a past leader signed a second set for its own batch already certified - every seat answers the
    // certificate under the other id, nobody declines, and the book froze for good). A pending k' above the batch led here is skipped:
    // its own leader decides it in its turn (it is k there). A k this seat holds CERTIFIED under another id is decided: skipped too.
    // AND BOUNDED PER PROPOSAL BEFORE ANY SIGNATURE (kanban #1934, #1971, #2004): #pendingWorthTaking
    const takePending = (p) => {
      for (const x of this.#pendingWorthTaking(roundIdBytes, m, p.pending)) {
        if (Number(x.k) > Number(k) || (expired && Number(x.k) === Number(k))) continue;
        const held = certifiedHere(Number(x.k));
        if (held !== null && held !== String(x.batchId)) continue;
        if (!S.pending.has(String(x.k))) S.pending.set(String(x.k), { ids: new Map(), sigs: [] });
        const q = S.pending.get(String(x.k));
        if (x.ownSig) q.sigs.push({ seat: p.seat, signature: x.ownSig, batchId: x.batchId });
        q.sigs.push({ seat: x.record.leader, signature: x.record.leaderSig, batchId: x.batchId });
        // A RECORD THAT CARRIES ITS PROPOSALS IS KEPT (kanban #5837 point 2): the ask went out with whichever seat's record of the set came
        // last, though one served without them leaves every late signer to fetch them (#proposalsOf) or answer "not yet" - while an earlier
        // seat had served the same set with them. The last record is taken only when the one held carries none.
        const had = q.ids.get(x.batchId);
        const carries = (r) => !!r && Array.isArray(r.reports) && r.reports.length > 0;
        if (!carries(had) || carries(x.record)) q.ids.set(x.batchId, x.record);
      }
    };
    // A BATCH VOID HERE IS DECIDED AGAIN ONLY FOR A SEAT THAT STILL HOLDS IT SIGNED (kanban #3537, #2114 variant): VOID is for good, yet a k
    // void here went through #decide again - a void ask to every seat and a void posted to every seat, ~50 ms a k - each time a seat listed
    // it pending. One seat's proposal listing records of its own past k's (its own leaderSig, nothing more) made every lead() void again
    // every k it had voided before: 7 new and 7 old ones held one batch 860 ms against a 500 ms interval, and PENDING_PER_PROPOSAL lets it
    // list 64. Such a k is skipped unless a seat other than its leader proves, by its own signature over a set of k, that it holds k signed
    // (a seat the void never reached): for it the void is decided and handed out again, as before.
    const stands = (pk) => {
      if (this.#state(ridBuf, Number(pk)) !== BATCH.VOID) return true;
      const q = S.pending.get(pk), leader = toHex(this.leaderOf(m.contract, BigInt(pk))).toLowerCase();
      const others = q.sigs.filter((s) => String(s.seat).toLowerCase() !== leader);
      return [...q.ids.keys()].some((bid) => this.#counted(m, bid, others.filter((s) => s.batchId === bid)).length);
    };
    const prevLeader = toHex(this.leaderOf(m.contract, prevK)).toLowerCase();
    const isPrev = (p) => !!p && String(p.seat).toLowerCase() === prevLeader;
    const leadsPrev = (p) => Array.isArray(p.leading) && p.leading.map(String).includes(String(prevK));
    const listsPrev = (p) => Array.isArray(p.pending) && p.pending.some((x) => x && String(x.k) === String(prevK));
    const said = () => [S.own, ...S.latest.filter(Boolean)];
    // THE PREVIOUS BATCH'S SET IS HELD, OR NONE CAN STILL COME (kanban #4087, spec ruling #4357 1 - option D): two overlapping leads (k-1's
    // leader still collecting its proposals, BATCH_FETCH_MS 1 s > the 500 ms interval) put the same orders into k-1 and k and split the seats
    // 4/3 for good. This leader leads k only when it holds k-1's set (a record with its leader's signature: signed, certified or listed pending
    // by a seat), k-1 is void here, k-1's leader answered that it leads nothing of k-1 (it led it, or it skipped it: ruling 15989 1), or k-1's
    // maxLag has passed; else k is SKIPPED (ruling 15957, below) and its orders wait for k+1. A normal batch costs nothing.
    const prevHeld = () => S.pending.has(String(prevK)) || [BATCH.SIGNED, BATCH.CERTIFIED, BATCH.VOID].includes(this.#state(ridBuf, prevK))
      || said().some((p) => isPrev(p) && !leadsPrev(p) && !listsPrev(p));
    let fresh = false, wake = null, alarm = null;
    const ping = () => { fresh = true; if (wake) wake(); };
    const next = (until) => new Promise((r) => {
      const go = () => { wake = null; fresh = false; r(); };
      if (fresh) { go(); return; }
      wake = go;
      if (alarm && alarm.at === until) return;
      if (alarm) clearTimeout(alarm.timer);
      alarm = Number.isFinite(until) ? { at: until, timer: setTimeout(() => { alarm = null; if (wake) wake(); }, Math.max(0, until - this.now())) } : null;
    });
    const flights = new Set();
    // A PEER SPEAKS FOR ITS OWN SEAT ONLY (kanban #6363): one that handed on another seat's signed proposal, an early one or without the bodies, hid what that
    // seat said since. An address no committee names (the DKG's own peers) counts for the seat its answer names
    const keys = this.peerKeysOf(roundIdBytes), seatsAt = peers.map((b) => new Set(keys.filter((x) => x.url === b).map((x) => x.key)));
    const itsOwn = (i, p) => !seatsAt[i].size || seatsAt[i].has(String(p.seat).toLowerCase());
    const heard = (i, answer, sent) => {
      const p = answer && itsOwn(i, answer) ? answer : null;
      S.unanswered[i] = !p;
      if (!p) { if (isPrev(S.latest[i])) S.prevSaid = null; return; }
      if (isPrev(p)) S.prevSaid = { p, sent };
      S.latest[i] = p;
      if (S.thresholdAt === null && said().length >= m.needed) S.thresholdAt = this.now();
      takePending(p);
    };
    const reconsider = () => { for (const x of S.deciding.values()) { x.go(); x.look(); } ping(); };
    const askProposal = (i, through = null) => {
      const ac = new AbortController();
      let sent = this.now();
      flights.add(ac);
      S.inFlight[i]++;
      const go = () => { if (ac.signal.aborted) return null; sent = this.now(); return this.#proposalOf(peers[i], rid, k, this.fetchTimeoutMs, ac.signal); };
      Promise.resolve(through ? through(i, go) : go()).then((p) => { flights.delete(ac); S.inFlight[i]--; if (!ac.signal.aborted) heard(i, p, sent); reconsider(); }).catch(unread(rid, k));
    };
    const land = () => { for (const ac of flights) ac.abort(); };
    run.endLapsed = () => { for (const [pk, x] of S.deciding) if (this.lapsed(Number(pk))) x.stop(); };
    peers.forEach((_, i) => askProposal(i));
    S.own = this.proposal(roundIdBytes, k);
    takePending(S.own);
    const round = () => Math.min(Math.floor(B / 10), S.thresholdAt === null ? Infinity : Math.max(Math.floor(B / 50), Math.ceil(1.5 * (S.thresholdAt - t0))));
    const settled = (pk) => { const d = S.deciding.get(pk)?.d; return !!d && d.state !== 'PENDING'; };
    const ready = (pk) => (i) => {
      const p = S.latest[i];
      if (!p) return S.unanswered[i] && !S.inFlight[i];
      return !(Array.isArray(p.pending) && p.pending.some((x) => {
        const j = String(x && x.k);
        return Number(j) < Number(pk) && S.pending.has(j) && stands(j) && !settled(j) && !this.lapsed(Number(j));
      }));
    };
    const moreComing = () => {
      const coming = peers.map((_, i) => i).filter((i) => S.inFlight[i] > 0);
      if (!coming.length) return false;
      const ps = said();
      const lists = (p, key, x) => Array.isArray(p[key]) && p[key].some((y) => String(y) === x);
      const short = (key, ok) => {
        const n = new Map();
        for (const p of ps) for (const x of Array.isArray(p[key]) ? p[key] : []) n.set(String(x), (n.get(String(x)) || 0) + 1);
        return [...n].some(([x, c]) => c < m.needed && ok(x) && c + coming.filter((i) => !S.latest[i] || !lists(S.latest[i], key, x)).length >= m.needed);
      };
      return short('orders', (o) => readyHere(o) && !heldOut.has(o)) || (proposesEvents(m.contract) && short('events', (e) => lists(S.own, 'events', e)));
    };
    const lastSlot = BigInt(this.cutoffOf(Number(k) + 1)) > m.contract.entryCloseMs + BigInt(this.intervalMs);
    const plan = () => {
      const now = this.now(), r = round(), by = (rounds) => signBy - rounds * r, due = [by(1), by(2), pollBy, prevLagEnd, S.prevAskedAt + Math.floor(B / 10)];
      const ks = [...S.pending.keys()].filter(stands).sort((a, b) => Number(a) - Number(b));
      const open = ks.filter((pk) => !S.gaveUp.has(pk) && !settled(pk));
      const ask = open.find((pk) => !S.deciding.has(pk));
      if (ask !== undefined && open.every((pk) => Number(pk) >= Number(ask) || this.lapsed(Number(pk)))) return { act: 'decide', pk: ask };
      for (const pk of open) {
        const d = S.deciding.get(pk)?.d;
        const end = expired ? Infinity : by(1 + open.filter((x) => Number(x) > Number(pk)).length);
        due.push(end);
        if (d || now >= end) return { act: 'giveUp', pk, why: d ? d.why : `no decision ${now - t0} ms into batch ${k}'s lead`, late: !d };
      }
      if (expired) return open.length || S.inFlight.some(Boolean) ? { act: 'wait', until: Infinity } : { act: 'stop' };
      const voided = [...S.deciding.values()].some((x) => x.d && x.d.state === 'VOID');
      if (!open.length && voided && !S.reaskedAfterVoid && now < by(2)) return { act: 'reaskAfterVoid' };
      // K-1'S LEADER IS ASKED AGAIN BEFORE k IS SKIPPED FOR IT (spec ruling 15989 1, review finding 1)
      const held = prevHeld();
      const mayLead = !held && !!S.prevSaid && leadsPrev(S.prevSaid.p);
      // k-1's set may still come: inside its maxLag, or past it while its leader answers an ask sent after the maxLag that it still leads k-1
      const prevOpen = !held && (now < prevLagEnd || (mayLead && S.prevSaid.sent >= prevLagEnd));
      let prevAskFlying = false;
      if (!held && now < pollBy) {
        const at = S.latest.findIndex(isPrev);
        if (at >= 0 && mayLead) {
          if (!S.inFlight[at] && now >= S.prevAskedAt + Math.floor(B / 10)) return { act: 'poll', seats: [at] };
          prevAskFlying = true;
        } else if (at < 0) {
          const silent = peers.map((_, i) => i).filter((i) => !S.latest[i]);
          if (silent.some((i) => S.inFlight[i])) prevAskFlying = true;
          else if (prevOpen && !S.silentReasked && silent.length) return { act: 'poll', seats: silent, silent: true };
        }
      }
      // BATCH k IS SKIPPED WHILE k-1'S SET MAY STILL COME and nobody is left to ask (spec ruling 15957): the one batch the ruling accepts
      if (prevOpen && !prevAskFlying && !lastSlot) return { act: 'skip', why: `batch ${prevK}'s set may still come from its leader`, late: now >= pollBy };
      const more = moreComing();
      // A SEAT THAT ANSWERED REFUSES A SET WITHOUT ITS PROPOSAL (#reportsShown, RULED #4361 (b)): a first proposal on its way is waited for while k's
      // set still fits twice after it
      const unheard = peers.some((_, i) => S.inFlight[i] > 0 && !S.latest[i]);
      if (open.length || prevAskFlying || (more && now < by(1)) || (unheard && now < by(2))) return { act: 'wait', until: Math.min(...due.filter((t) => t > now)) };
      return { act: 'build', holdBack: prevOpen, late: more || unheard };
    };
    // BATCH k IS SKIPPED WHILE k-1 IS PENDING (spec ruling 15957, kanban #5213): k-1 neither certified nor LAPSED here, k carries no order and
    // no set is made - not a set without the orders reported before cutoff(k) (the leader's own #signGuard refused it: ok:false) nor an empty
    // certified one. Like a lapse, SKIPPED is no batch state: every seat holds k ABSENT, its reported orders unbatched, and k+1 carries them
    // with k's (#omitted asks every k' <= k+1). A dishonest k-1 leader delays the book by one batch on its turns; no order is lost or overtaken.
    // AND IT IS FINAL AT THE LEADER (ruling 15989 A (i)): kept in its market_batch_skips - never led again here, never signed here (#signGuard). The
    // other seats need no record of it (A (ii)): #signGuard's `above` refuses k at a seat holding a batch above it. (The one exception stays: a late
    // signature, #4080, passes a batch above that is only SIGNED, and only when nothing of k is in it - so it never carries the held orders again.)
    // A k DECIDED HERE IS NOT SKIPPED (review w3v3 finding 4, re-review of w3v4 finding 4): a lead(k) retried after k was signed or certified here,
    // its k-1 leader unreachable, wrote no skip and still answered SKIPPED; after k was voided here (the void removes k's row) it wrote a skip for
    // good, and every retry read it first. It answers what k is here: a k void or declined here too (re-review of w3v5, low finding: a k its own
    // leader declined on another seat's void ask got a skip row as well).
    const skipped = (why) => {
      const text = `k-1 pending: ${why}`;
      const st = this.#state(ridBuf, Number(k));
      if (st === BATCH.VOID || st === BATCH.DECLINED) return { ok: false, state: st, k: String(k), why: `batch ${k} is ${st.toLowerCase()} here`, decided, already: true };
      const held = this.db.prepare('SELECT batch_id, record, certificate FROM market_batches WHERE round_id = ? AND k = ?').get(ridBuf, Number(k));
      if (held) {
        const rec = JSON.parse(held.record), sigs = held.certificate ? JSON.parse(held.certificate) : [], ms = this.now() - t0;
        return { ok: true, state: this.#state(ridBuf, Number(k)), batchId: String(held.batch_id), orderIds: rec.orders || [], cancels: (rec.cancels || []).length,
          sells: (rec.sells || []).length, heldBy: sigs.length, of: m.contract.nodes.length, certified: !!held.certificate, decided, already: true,
          timings: { proposalsMs: ms, signedMs: ms, certifiedMs: ms } };
      }
      this.db.prepare('INSERT OR IGNORE INTO market_batch_skips (round_id, k, why, skipped_ms) VALUES (?, ?, ?, ?)').run(ridBuf, Number(k), text, this.now());
      return { ok: false, state: 'SKIPPED', k: String(k), why: text, decided };
    };
    // A LAPSED BATCH DOES NOT HOLD THE BOOK (kanban #4123, ruling #4356 part 2) - undecided BATCH_LAPSE_MS past its
    // cutoff, it is passed over and every order its sets name is held out of this batch, never matched twice should its certificate appear later.
    // THE LAST SLOT OF THE ROUND DOES NOT SKIP (spec ruling 15989 B, review finding 3): no batch after it can be signed (its cutoff would be past the
    // entry close + one interval), so a skip would carry its orders nowhere. With k-1 pending it holds back what k-1 may carry - the orders of k-1's
    // sets, or (its set may still come) every order from before cutoff(k-1), rule D as before 15957 - and books its other orders.
    const giveUp = (pk, why) => {
      S.gaveUp.add(pk);
      const q = S.pending.get(pk);
      const orders = () => { for (const rec of q.ids.values()) for (const o of (rec && Array.isArray(rec.orders) ? rec.orders : [])) heldOut.add(String(o)); };
      if (this.lapsed(Number(pk))) {
        orders();
        for (const rec of q.ids.values()) {
          for (const c of (rec && Array.isArray(rec.cancels) ? rec.cancels : [])) { try { lapsedEvents.set(toHex(cancelId({ roundId: roundIdBytes, entryId: fromHex(String(c.entry)) })), String(c.entry)); } catch { /* unread */ } }
          for (const x of (rec && Array.isArray(rec.sells) ? rec.sells : [])) { try { lapsedEvents.set(toHex(sellId({ roundId: roundIdBytes, entryId: fromHex(String(x.entry)), outcome: x.outcome, price: BigInt(x.price), sharesMsat: BigInt(x.sharesMsat), nonce: BigInt(x.nonce) })), String(x.entry)); } catch { /* unread */ } }
        }
        decided.push({ k: pk, state: 'LAPSED', why });
        return null;
      }
      decided.push({ k: pk, state: 'PENDING', why });
      if (expired) return null;
      if (Number(pk) !== prevK) return refuse(`batch ${pk} is still undecided (${why}): the book does not move on before it is`);
      if (!lastSlot) return skipped(`batch ${pk} is still undecided (${why})`);
      orders();   // ruling 15989 B
      return null;
    };
    const ended = (out, { keepAsking = false } = {}) => { clearTimeout(alarm?.timer); if (!keepAsking) land(); return out; };
    let built = false;
    while (!built) {
      for (const [pk, x] of S.deciding) if (settled(pk) && !S.recorded.has(pk)) { S.recorded.add(pk); decided.push({ k: pk, ...x.d }); }
      if (run.over) return ended(refuse(`batch ${k}'s lead is over`), { keepAsking: true });
      const a = plan();
      // A STEP DUE BY THE TIME ALONE WAITS ONE MORE TURN (`late`): the loop wakes on the first of the answers that came in while it was busy, and the
      // others, already in, are read before it gives up on a batch, cuts the proposals or skips
      if (a.late && !S.yielded) { S.yielded = true; await new Promise((r) => setTimeout(r, 0)); continue; }
      switch (a.act) {
        case 'wait': S.yielded = false; await next(a.until); break;
        case 'decide': {
          const q = S.pending.get(a.pk);
          // the set most seats signed (an honest seat signs one set per batch)
          const tally = (bid) => q.sigs.filter((s) => s.batchId === bid).length;
          const [id, record] = [...q.ids].sort((x, y) => tally(y[0]) - tally(x[0]))[0];
          S.deciding.set(a.pk, this.#decide(roundIdBytes, m, a.pk, record, id, peers, { sigs: q.sigs, records: q.ids }, this.lapsed(Number(a.pk)) ? aside : inLane, ready(a.pk), reconsider, leadEnd));
          break;
        }
        case 'giveUp': { const out = giveUp(a.pk, a.why); if (out) return ended(out); break; }
        case 'reaskAfterVoid': S.reaskedAfterVoid = true; S.own = this.proposal(roundIdBytes, k); peers.forEach((_, i) => askProposal(i, send)); break;
        case 'poll': S.prevAskedAt = this.now(); if (a.silent) S.silentReasked = true; for (const i of a.seats) askProposal(i); break;
        case 'skip': return ended(skipped(a.why));
        case 'stop': return ended(refuse(`batch ${k}'s limit had passed when its lead began: only the batches before it were decided`));
        case 'build': holdBefore = a.holdBack ? this.cutoffOf(prevK) : null; built = true; break;
        default: throw new Error(`lead: no step ${a.act}`);
      }
    }
    clearTimeout(alarm?.timer);
    land();
    const tProposals = this.now();
    // ONLY PROPOSALS THE SIGNERS COUNT (kanban #6363): one per seat of the round, its signature verified - #reportsShown refuses a set carrying another
    // AND EACH ID ONCE (kanban #6500): a repeated one made the set larger than a peer's door takes. Only the leader drops such a proposal: an older one's set may hold it
    const once = (ids) => !Array.isArray(ids) || new Set(ids).size === ids.length;
    const standing = [...this.#standing(roundIdBytes, m, k, said().filter((p) => once(p.orders) && once(p.events))).values()], proposals = this.#carriable(m, standing);
    const eventsByProposals = proposesEvents(m.contract);   // 2.0 version 40: the proposals decide (ruling #4432 (c)), not this seat's receipt
    // 2. THE NEW SET: orders tradable at at least the threshold of seats; every cancel and sell that stands
    const seen = new Map();
    for (const p of proposals) for (const o of p.orders || []) seen.set(o, (seen.get(o) || 0) + 1);
    // ONE SET THE SAME THRESHOLD OF SEATS LISTED WHOLE (kanban #2103): R listed by one 5-seat subset and S by another went into one set,
    // and each seat missing one lock refused the whole set - 4 signatures with one seat down, a batch neither certified nor void. An
    // order joins only while at least the threshold of proposals list every order taken so far (most-listed first); the rest wait
    let holders = proposals.map((p) => new Set(p.orders || []));
    const orders = [];
    for (const [o] of [...seen].filter(([o, n]) => n >= m.needed && readyHere(o) && !heldOut.has(o)).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) {
      const h = holders.filter((x) => x.has(o));
      if (h.length >= m.needed) { orders.push(o); holders = h; }
    }
    orders.sort();
    const cancels = new Map();
    const sells = new Map();
    // kanban #4261 (ruling #4432): and only an event this seat holds itself, received in time for batch k (#check signs no other)
    const eventLimit = this.#eventLimit(m, k);
    const eventBatched = (id) => { const r = this.db.prepare('SELECT batch, received_ms FROM market_book_events WHERE event_id = ?').get(id);
      return eventsByProposals ? !!r && r.batch !== null : (!r || r.batch !== null || Number(r.received_ms) >= eventLimit); };
    // kanban #1722, #1791: only of an order tradable here, a few of one order and MAX_PROPOSAL_SELLS of one proposal - read before #sellStands,
    // so junk costs no signature check (the leader's own proposal() synced what is tradable here)
    const tradableQ = this.db.prepare('SELECT 1 FROM market_orders WHERE order_id = ? AND round_id = ?'), ridB = Buffer.from(roundIdBytes), tradable = new Map();
    const tradableHere = (e) => { if (!isHex(e, 32)) return false; if (!tradable.has(e)) tradable.set(e, !!tradableQ.get(e, ridB)); return tradable.get(e); };
    const held = this.ledger(roundIdBytes);   // kanban #1728: a sell of an entry holding no unsold share is dropped before any signature check
    // A LAPSED BATCH'S CANCEL OR SELL IS HELD OUT TOO (kanban #4466): it is in that batch at the seats that signed it and unbatched at the others,
    // so a set carrying it again was refused by every signer of the lapsed batch ("in one batch only") and lapsed in turn - every batch a
    // non-signer led, until the close. It is held out as the lapsed batch's orders are, unless the threshold of the proposals still name it
    // unbatched (then the seats that would sign without it are the ones that refuse a set leaving it out).
    const named = eventsByProposals ? namedEventsOf(proposals) : null;
    const heldOutEvent = (id) => {
      if (!lapsedEvents.has(id)) return false;
      if (named) return (named.get(id) || 0) < m.needed;
      const entry = lapsedEvents.get(id);
      let n = 0;
      for (const p of proposals) {
        const named = [...(Array.isArray(p.cancels) ? p.cancels : []).filter((c) => c && c.entry === entry).map(() => { try { return toHex(cancelId({ roundId: roundIdBytes, entryId: fromHex(entry) })); } catch { return null; } }),
          ...(Array.isArray(p.sells) ? p.sells : []).filter((x) => x && x.entry === entry).map((x) => { try { return toHex(sellId({ roundId: roundIdBytes, entryId: fromHex(entry), outcome: x.outcome, price: BigInt(x.price), sharesMsat: BigInt(x.sharesMsat), nonce: BigInt(x.nonce) })); } catch { return null; } })];
        if (named.includes(id)) n++;
      }
      return n < m.needed;
    };
    for (const p of proposals) {
      const cancelTried = new Set(), sellTried = new Map();
      for (const c of Array.isArray(p.cancels) ? p.cancels : []) {
        if (cancelTried.size >= MAX_PROPOSAL_SELLS) break;
        const e = c && typeof c.entry === 'string' ? c.entry : null;
        if (!e || cancelTried.has(e) || !tradableHere(e)) continue;
        cancelTried.add(e);
        // kanban #1934, #1971, #2004: not at all once this set holds its cancel or the book batched it, and nothing more of the proposal's
        // cancels after one its order's session key did not sign
        let cid;
        try { cid = toHex(cancelId({ roundId: roundIdBytes, entryId: fromHex(e) })); } catch { continue; }
        if (cancels.has(cid) || eventBatched(cid) || heldOutEvent(cid)) continue;   // kanban #4466
        const x = this.#cancelStands(roundIdBytes, c);
        if (!x.ok && x.status === 403) break;
        if (x.ok) cancels.set(x.id, c);
      }
      let tried = 0;
      for (const s of this.#sellsWorthChecking(roundIdBytes, held, p.sells)) {   // kanban #1728, #1797
        if (tried >= MAX_PROPOSAL_SELLS) break;
        const e = s && typeof s.entry === 'string' ? s.entry : null;
        if (!e || (sellTried.get(e) || 0) >= MAX_UNBATCHED_SELLS || !tradableHere(e)) continue;
        sellTried.set(e, (sellTried.get(e) || 0) + 1); tried++;
        const x = this.#sellStands(roundIdBytes, s);
        // a seat that hands over a sell its entry's session key did not sign is not read further in this batch (kanban #1728, #1797)
        if (!x.ok && x.status === 403) break;
        if (x.ok && !sells.has(x.id) && !eventBatched(x.id) && !heldOutEvent(x.id)) sells.set(x.id, s);   // kanban #4466
      }
    }
    // from version 40 the signers refuse a cancel or sell fewer than f + 1 proposals name (#4432 (c)): it waits unbatched for a later batch (kanban #5255)
    if (named) for (const events of [cancels, sells]) for (const id of [...events.keys()]) if ((named.get(id) || 0) < m.seats.length - m.needed + 1) events.delete(id);
    const record = { k: String(k), orders, cancels: [], sells: [], leader: toHex(this.round.pubkey) };
    // THE LEADER SHOWS ITS WORK (RULED #4361 (b), comment 12661): the signed proposals the set was built from - every seat that answered,
    // one each - so a seat that reported an order the threshold could not trade accepts its omission. Not in the batch id (#recordId).
    record.reports = proposals.map((p) => reportOf({ ...p, left: null }));
    // WHAT THE LEDGER REFUSES IS LEFT OUT (the seats would refuse the whole set over it). Of one entry's too many sells the lowest ids go in
    const cancelStandsHere = this.#standsOn(roundIdBytes, record);
    record.cancels = [...cancels.values()].filter((c) => cancelStandsHere('cancel', c));
    const sellStandsHere = this.#standsOn(roundIdBytes, record);
    record.sells = [...sells].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, s]) => s).filter((s) => sellStandsHere('sell', s));
    // BELOW VERSION 40 THE SET'S CANCELS AND SELLS ARE HELD WHOLE BY THE THRESHOLD OF SEATS (kanban #5365): a seat signs only the events it
    // took itself (#4261), and each event was counted on its own - sell A held by five seats, sell B by five others overlapping in three, and
    // only those three could sign the set: never certified, the book waiting on it. As an order does (#2103), an event joins only while at
    // least `needed` seats - among those listing every order taken - still name every event taken so far (most-named first, then by id);
    // the rest wait for a later batch. From 40 the carried proposals are the evidence (#4432 (c)) and nothing changes here.
    if (!eventsByProposals && (record.cancels.length || record.sells.length)) {
      const cid = (c) => { try { return toHex(cancelId({ roundId: roundIdBytes, entryId: fromHex(String(c.entry)) })); } catch { return null; } };
      const sid = (x) => { try { return toHex(sellId({ roundId: roundIdBytes, entryId: fromHex(String(x.entry)), outcome: x.outcome, price: BigInt(x.price), sharesMsat: BigInt(x.sharesMsat), nonce: BigInt(x.nonce) })); } catch { return null; } };
      const want = new Map([...record.cancels.map((c) => [cid(c), c]), ...record.sells.map((x) => [sid(x), x])].filter(([id]) => id));
      const entries = new Set([...want.values()].map((x) => String(x.entry)));
      // the seats naming each wanted event, one count per seat; only bodies of a wanted entry are read (bounded as the proposal loop above)
      const namedBy = new Map(), orderSet = new Set(orders);
      let cover = new Set();
      for (const p of proposals) {
        const seat = p && typeof p.seat === 'string' ? p.seat.toLowerCase() : null;
        if (!seat) continue;
        const listed = new Set(Array.isArray(p.orders) ? p.orders : []);
        if ([...orderSet].every((o) => listed.has(o))) cover.add(seat);
        let read = 0;
        for (const [list, idOf] of [[p.cancels, cid], [p.sells, sid]]) for (const x of Array.isArray(list) ? list : []) {
          if (!x || !entries.has(String(x.entry)) || ++read > 2 * MAX_PROPOSAL_SELLS) continue;
          const id = idOf(x);
          if (!id || !want.has(id) || namedBy.get(id)?.has(seat)) continue;
          // a copy that differs from the verified one is verified too, and the first that fails ends that list (kanban #5255)
          if (x.signature !== want.get(id).signature && !(list === p.cancels ? this.#cancelStands(roundIdBytes, x) : this.#sellStands(roundIdBytes, x)).ok) break;
          if (!namedBy.has(id)) namedBy.set(id, new Set());
          namedBy.get(id).add(seat);
        }
      }
      const kept = new Set();
      for (const id of [...want.keys()].sort((a, b) => (namedBy.get(b)?.size || 0) - (namedBy.get(a)?.size || 0) || (a < b ? -1 : 1))) {
        const h = new Set([...cover].filter((s) => namedBy.get(id)?.has(s)));
        if (h.size >= m.needed) { kept.add(id); cover = h; }
      }
      record.cancels = record.cancels.filter((c) => kept.has(cid(c)));
      record.sells = record.sells.filter((x) => kept.has(sid(x)));
    }
    if (!record.orders.length && !record.cancels.length && !record.sells.length) return { ok: true, empty: true, decided };
    const idc = this.#recordId(roundIdBytes, record);
    if (!idc.ok) return idc;
    // WHAT THE THRESHOLD NAMES AND THIS SET LEAVES OUT (RULED #7418) goes with the proposal that handed it over: a seat that never took an event judges it by its fields
    const carried = new Set(idc.events), left = new Set(named ? [...named].filter(([id, n]) => n >= m.needed && !carried.has(id) && !eventBatched(id)).map(([id]) => id) : []);
    if (left.size) {
      // an older seat refuses such a set. Signed by fewer than the threshold it is neither certified nor void: it would hold the book until it lapses
      const signing = standing.filter((p) => p.mayLeaveOut === true).length;
      if (signing < m.needed) return refuse(`batch ${k} leaves out ${left.size} cancels or sells the ledger refuses: ${signing} of the seats that answered sign such a set, the threshold is ${m.needed}`);
      record.reports = proposals.map((p) => reportOf({ ...p, left: [...this.#eventsById(roundIdBytes, handedOver(p))].filter(([id]) => left.delete(id)).map(([, x]) => x) }));
    }
    if (run.over) return refuse(`batch ${k}'s lead is over: its set is not signed`);
    record.leaderSig = toHex(schnorr.sign(fromHex(idc.id), this.round.identity.secret));
    const own = await this.acceptSynced(roundIdBytes, record, { by: signBy, over: () => run.over });
    if (!own.ok) return own;
    if (run.over) return refuse(`batch ${k}'s lead is over: its set is not posted`);
    const toLimit = () => Math.min(this.fetchTimeoutMs, signBy - this.now());
    const postByLimit = (b, path, body) => { const ms = toLimit(); return ms > 0 && !run.over ? this.#post(b, path, body, ms) : refuse(`batch ${k}'s limit has passed: nothing more is posted for it`); };
    const signers = [{ seat: own.seat, signature: own.signature }];
    let cert = null, failed = null;
    const certify = () => {
      if (cert || failed || dropCertificate) return;
      const sigs = this.#counted(m, idc.id, signers);
      if (sigs.length < m.needed) return;
      const c = { record, sigs };
      const mine = this.certify(roundIdBytes, c);
      if (!mine.ok) { failed = mine; return; }
      cert = c;
      peers.forEach((b, i) => send(i, () => this.#post(b, `/batch-certificate?round=${rid}`, c)));
    };
    const answers = peers.map(() => refuse(`no answer to batch ${k}'s set by its limit`));
    const signedBy = (i, a) => { answers[i] = a; if (a.ok) { signers.push({ seat: a.seat, signature: a.signature }); certify(); } };
    certify();
    await new Promise((resolve) => {
      let left = peers.length, open = true, stop = null;
      const done = () => { open = false; clearTimeout(stop); resolve(); };
      stop = setTimeout(done, Math.max(0, signBy - this.now()));
      if (!left) done();
      peers.forEach((b, i) => send(i, () => postByLimit(b, `/batch?round=${rid}`, record)).then((a) => { if (!open) return; signedBy(i, a); if (--left === 0) done(); }).catch(unread(rid, k)));
    });
    // A SEAT THAT MISSED THE BATCH OF A CANCEL'S OR SELL'S ORDER (kanban #2000, skeptic 4 of #1489 fix:attest:2): an honest seat that was
    // unreachable while that batch was certified (n - needed may be) holds nothing of it, so its ledger refuses the cancel or sell and
    // it refuses the whole set - the book lost its fault margin over one cancel, and a k1 leader could cause it on purpose by handing
    // k1 out to only `needed` seats. This leader put the cancel or sell in because its own certified book holds the order, so it hands
    // that seat the certificates from the order's batch on (each checked there by certify, signatures and all) and asks it once more.
    // A seat that still refuses (the attacker's case: a cancel before its order is in any certified batch) stays refused. So it is with a sell this
    // set leaves out (kanban #7418): by a book without its entry's last sells it still stands.
    const behind = (a) => !a.ok && /^a (cancel|sell) of that batch does not stand|leaves out cancel or sell/.test(String(a.why));
    // A cancel needs its order's batch; a sell also every later one (its fills and earlier sells count against what it may sell). At most
    // MAX_HANDED_CERTS, posted at once: a seat behind further than that reads the rest at the close (sync), as before.
    if (answers.some(behind)) {
      const q = this.db.prepare('SELECT batch FROM market_orders WHERE order_id = ? AND round_id = ? AND batch IS NOT NULL');
      const batchOf = (e) => { const r = isHex(e, 32) ? q.get(e, Buffer.from(roundIdBytes)) : null; return r ? Number(r.batch) : null; };
      const want = new Set(record.cancels.map((c) => batchOf(c.entry)).filter((x) => x !== null));
      const sellFrom = [...record.sells, ...record.reports.flatMap((p) => p.left || []).filter((x) => x.kind === 'sell').map((x) => x.body)].map((s) => batchOf(s.entry)).filter((x) => x !== null);
      const certs = this.certificates(roundIdBytes, sellFrom.length ? Math.min(...sellFrom) - 1 : (want.size ? Math.min(...want) - 1 : null))
        .filter((c) => want.has(Number(c.k)) || (sellFrom.length && Number(c.k) >= Math.min(...sellFrom))).slice(0, MAX_HANDED_CERTS);
      if (certs.length) {
        await Promise.all(peers.map(async (b, i) => {
          if (!behind(answers[i])) return;
          await Promise.all(certs.map((c) => postByLimit(b, `/batch-certificate?round=${rid}`, c)));
          signedBy(i, await postByLimit(b, `/batch?round=${rid}`, record));
        }));
      }
    }
    const tSigned = this.now();
    if (failed) return failed;
    return { ok: true, batchId: idc.id, orderIds: orders, cancels: record.cancels.length, sells: record.sells.length, heldBy: this.#counted(m, idc.id, signers).length,
      of: m.contract.nodes.length, certified: !!cert, decided, refused: answers.filter((a) => !a.ok).map((a) => a.why),
      timings: { proposalsMs: tProposals - t0, signedMs: tSigned - t0, certifiedMs: this.now() - t0 } };
  }

  /**
   * Every certified batch of the round with its certificate (GET /book-certificates), for a seat that missed one - with `after`, only
   * those numbered after it (the reader's cursor, kanban #740).
   */
  /** One page of them (kanban #3960): from after `after`, until the stored rows pass `mostBytes` (at least one); `more` when some are left. */
  certificatesPage(roundIdBytes, after = null, mostBytes = BOOK_PAGE_BYTES) {
    const q = after === null
      ? this.db.prepare('SELECT k, record, certificate, reports FROM market_batches WHERE round_id = ? AND certificate IS NOT NULL ORDER BY k').iterate(Buffer.from(roundIdBytes))
      : this.db.prepare('SELECT k, record, certificate, reports FROM market_batches WHERE round_id = ? AND certificate IS NOT NULL AND k > ? ORDER BY k').iterate(Buffer.from(roundIdBytes), Number(after));
    const certificates = [];
    let bytes = 0, more = false;
    for (const r of q) {
      const size = String(r.record).length + String(r.certificate).length + String(r.reports || '').length + 32;
      if (certificates.length && bytes + size > mostBytes) { more = true; break; }
      bytes += size;
      certificates.push({ k: String(r.k), record: OrderBook.served(r), sigs: JSON.parse(r.certificate) });
    }
    if (typeof q.return === 'function') q.return();
    return { certificates, more };
  }

  certificates(roundIdBytes, after = null) {
    const rows = after === null
      ? this.db.prepare('SELECT k, record, certificate, reports FROM market_batches WHERE round_id = ? AND certificate IS NOT NULL ORDER BY k').all(Buffer.from(roundIdBytes))
      : this.db.prepare('SELECT k, record, certificate, reports FROM market_batches WHERE round_id = ? AND certificate IS NOT NULL AND k > ? ORDER BY k').all(Buffer.from(roundIdBytes), Number(after));
    return rows
      .map((r) => ({ k: String(r.k), record: OrderBook.served(r), sigs: JSON.parse(r.certificate) }));
  }

  /** An order whole at this seat: its entry, its stake lock, and the handout its entry names (kanban #620). */
  #orderWhole(entryHex) {
    const id = fromHex(entryHex);
    const raw = this.round.entry(id);
    if (!raw || !this.round.stakeLock(id)) return false;
    // an order that no longer decodes (kanban #2036) has nothing to replay: the ledger leaves it out, so it is whole as it is
    let ref; try { ref = decodeEntryContract(raw).vssSharesRef; } catch { return true; }
    return !ref || ref.every((b) => b === 0) || typeof this.round.handout !== 'function' || !!this.round.handout(ref);
  }

  /** Before a settlement: every certified batch another seat holds and this one does not, imported on its certificate - read again now. */
  // THE FULL PASS READS EVERY SEAT'S WHOLE LIST AGAIN (order-batch.test, 11-04): the per-seat cursor (#740) skips a batch once it was
  // held whole here, so an order's handout lost after that was never looked for again; carry() is the explicit full pass, not the tick
  async carry(roundIdBytes) { this.#after.delete(toHex(roundIdBytes)); return this.sync(roundIdBytes, { force: true }); }

  /**
   * THE ROUND'S CERTIFIED BATCHES FROM THE OTHER SEATS, ONCE PER ROUND (kanban #740, measured 2026-10-28 00:2xZ, Up/Down round 5d4cbd41,
   * 7 seats, threshold 5: five seats held batches 3586289144 (one Up order) and 3586289193 (one Down order), 193 filled at 40c; two
   * overloaded seats never received 144's record or certificate, cleared 193 alone - price null, no fill - and answered the settlement
   * "no order filled: nothing is claimed", so 3 of the 5 signer nodes needed committed and nothing settled. Batch numbers are time
   * slots: a seat cannot see that a batch it never heard of exists, and "the book does not move on before an earlier batch is decided"
   * covers only the batches it knows). Every other signer seat of the round is asked GET /book-certificates at once, each with a short
   * timeout, and every certificate this seat lacks is taken through certify - the door POST /batch-certificate uses, signatures checked.
   * The read ends once the threshold of seats (this one counted) answered, or at the timeout; an answer that comes later is still
   * taken. The threshold matters: any batch the seats certified carries that many signatures, so any threshold of seats holds at least
   * one that signed it. Answers { ok, heard, needed, fresh } - not ok while fewer than the threshold answered (the settlement then says
   * "not yet", never "no order filled"). KEPT PER ROUND once the threshold answered, every certificate offered was taken, every order
   * is whole here and no seat named a batch still pending there: one read per round per seat (the seats that hit this are the
   * overloaded ones), not one per settle pass. `force` reads again (a settlement whose fills another seat rebuilt otherwise).
   */
  async sync(roundIdBytes, { force = false } = {}) {
    const key = toHex(roundIdBytes);
    const kept = this.#synced.get(key);
    if (kept && kept.state === SYNC_STATE.KEPT && !force) return { ok: true, heard: kept.heard, needed: kept.needed, fresh: 0, kept: true };
    if (this.#syncing.has(key)) return this.#syncing.get(key);
    const failed = this.#syncFailed.get(key);
    if (failed && !force) {
      const t = Number(this.now());
      if (t - failed.first >= SYNC_GIVE_UP_MS) return { ...failed.last, givenUp: true };
      if (t < failed.at) return { ...failed.last, waiting: failed.at - t };
    }
    const p = this.#syncOnce(roundIdBytes).then((r) => { this.#syncDone(key, r); return r; }).finally(() => this.#syncing.delete(key));
    this.#syncing.set(key, p);
    return p;
  }
  #synced = new Map();    // round id hex -> { state, epoch, heard, needed } (SYNC_STATE, kanban #1182)
  #syncFailed = new Map();   // round id hex -> { first, at, tries, last } a round whose reads heard no threshold (kanban #3914)
  #peerFails = new Map();    // seat base -> { n, until } consecutive failed asks of that seat (kanban #3914)
  #syncDone(key, r) {
    if (r && r.ok) { this.#syncFailed.delete(key); return; }
    if (!r || r.status !== 409) return;   // only an unheard threshold waits; a round that is no market here answers at once as before
    const t = Number(this.now()), was = this.#syncFailed.get(key), tries = (was ? was.tries : 0) + 1;
    this.#syncFailed.delete(key);
    this.#syncFailed.set(key, { first: was ? was.first : t, at: t + Math.min(SYNC_RETRY_MAX_MS, SYNC_RETRY_FIRST_MS * 2 ** (tries - 1)), tries, last: r });
    if (this.#syncFailed.size > 8192) this.#syncFailed.delete(this.#syncFailed.keys().next().value);
  }
  #peerSkipped(base) { const f = this.#peerFails.get(base); return !!f && Number(this.now()) < f.until; }
  #peerAnswered(base, ok) {
    if (ok) { this.#peerFails.delete(base); return; }
    const n = ((this.#peerFails.get(base) || {}).n || 0) + 1;
    this.#peerFails.set(base, { n, until: n >= SYNC_PEER_FAILS ? Number(this.now()) + Math.min(SYNC_PEER_SKIP_MAX_MS, SYNC_PEER_SKIP_MS * 2 ** (n - SYNC_PEER_FAILS)) : 0 });
    if (this.#peerFails.size > 1024) this.#peerFails.delete(this.#peerFails.keys().next().value);
  }
  /**
   * THE ONE TRANSITION OF A ROUND'S READ (kanban #1182), compare-and-set on its epoch:
   *   'kept' { epoch, heard, needed }  -> KEPT, only when no certificate was stored since the read began (its epoch is the round's still)
   *   'certified' { k }                -> STALE, the epoch moves on; a k at or below a seat's cursor (a lower k certified late) drops the
   *                                       round's cursors too, so the next read lists every batch again
   * A read is kept no longer than the book it read: a later certificate (a lower k another seat certified late) is read again.
   */
  #syncStep(rid, ev) {
    const was = this.#synced.get(rid) || { state: SYNC_STATE.UNREAD, epoch: 0 };
    if (ev.kind === 'kept') {
      if (ev.epoch !== was.epoch) return { ok: false, why: 'a certificate was stored during the read' };
      this.#synced.delete(rid);
      this.#synced.set(rid, { state: SYNC_STATE.KEPT, epoch: was.epoch, heard: ev.heard, needed: ev.needed });
      if (this.#synced.size > 4096) this.#synced.delete(this.#synced.keys().next().value);
      return { ok: true };
    }
    if (ev.kind === 'certified') {
      const cursors = this.#after.get(rid);
      if (cursors && [...cursors.values()].some((c) => Number(ev.k) <= Number(c))) this.#after.delete(rid);
      // nothing kept or in flight: nothing to move (no entry is made for a round never read)
      if (!this.#synced.has(rid) && !this.#syncing.has(rid)) return { ok: true };
      this.#synced.set(rid, { state: SYNC_STATE.STALE, epoch: was.epoch + 1 });
      return { ok: true };
    }
    return { ok: false, why: 'no such step' };
  }
  /** The state of a round's read of the other seats here (SYNC_STATE). */
  syncState(roundIdBytes) { const x = this.#synced.get(toHex(roundIdBytes)); return x ? x.state : SYNC_STATE.UNREAD; }
  // A REPLAY THAT FAILED IS NOT ASKED AGAIN AT ONCE (kanban #1087, measured 2026-11-03 on a live seat: 108 refusals a minute, the same 6
  // orders of old rounds asked of 18 peers each settle pass, each refused because the stake lock is older than the freshness window - a
  // refusal no later block can lift). An order refused for that reason is not replayed again; any other refusal waits REPLAY_RETRY_MS,
  // across every peer, before the order is asked again. The batch stays incomplete as before.
  #replayGate = null;
  #syncing = new Map();   // round id hex -> the read in flight
  // THE CURSOR PER ROUND AND SEAT (kanban #740 ruling, 2026-10-28: the seats ran out of memory): round id hex -> Map(seat base -> k),
  // the last batch of that seat's list this seat holds with every earlier one it listed - the next read asks only for later batches
  #after = new Map();

  async #syncOnce(roundIdBytes) {
    const m = this.market(roundIdBytes);
    if (!m.ok) return m;
    const rid = toHex(roundIdBytes);
    const epoch = (this.#synced.get(rid) || { epoch: 0 }).epoch;   // the read is kept only if no certificate is stored meanwhile
    const peers = this.peersFor(roundIdBytes);
    // A BATCH CERTIFIED HERE ALREADY IS NOT LOOKED AT AGAIN (kanban #576, profiled 2026-10-24 12:4xZ on test host seat 1: every peer hands
    // every certified batch of the round, and certify() read and decoded the round's contract and hashed the batch for each one - ~3 % of
    // the main thread - to answer "held already" or refuse)
    const held = new Set(this.db.prepare('SELECT k FROM market_batches WHERE round_id = ? AND certificate IS NOT NULL').all(Buffer.from(roundIdBytes)).map((r) => String(r.k)));
    const state = { answered: 0, fresh: 0, complete: true, unheard: [] };
    if (!this.#after.has(rid)) this.#after.set(rid, new Map());
    if (this.#after.size > 4096) this.#after.delete(this.#after.keys().next().value);
    const cursors = this.#after.get(rid);
    let reached = () => {};
    const enough = new Promise((resolve) => { reached = resolve; });
    const ask = async (base) => {
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      let timer = null;
      try {
        const late = new Promise((_, reject) => { timer = setTimeout(() => { if (ac) ac.abort(); reject(new Error(`no answer in ${this.syncTimeoutMs} ms`)); }, this.syncTimeoutMs); });
        late.catch(() => {});
        // ONLY THE BATCHES AFTER THE CURSOR (an older seat ignores `after` and lists them all; what is held here is skipped)
        // IN PAGES (kanban #3960): each page after the last one's last k, while that seat says `more` and the cursor reached the page's end
        let from = cursors.get(base);
        for (let page = 0; ; page += 1) {
          const r = await Promise.race([this.fetcher(`${base}/book-certificates?round=${rid}&page=1${from === undefined ? '' : `&after=${from}`}`, ac ? { signal: ac.signal } : undefined), late]);
          if (!r.ok) throw new Error(`answered ${r.status}`);
          const body = await Promise.race([jsonUpTo(r, BODY_MOST), late]); // kanban #2458: capped
          if (!body || !Array.isArray(body.certificates)) throw new Error('answered no list of certificates');
          if (page === 0) this.#peerAnswered(base, true);
          const next = await this.#take(roundIdBytes, rid, base, body, held, state, cursors.get(base));
          if (next !== undefined) cursors.set(base, next);
          if (body.more !== true) break;
          const ks = body.certificates.map((c) => (c && c.record ? String(c.record.k) : '')).filter((k) => /^[0-9]{1,15}$/.test(k)).map(Number);
          const last = ks.length ? Math.max(...ks) : undefined;
          // the rest of a long list waits for the next pass when this page did not move the cursor to its end (or did not move on at all)
          if (last === undefined || (from !== undefined && last <= Number(from)) || cursors.get(base) !== last) { state.complete = false; break; }
          from = last;
        }
      } catch (e) { state.unheard.push(`${base}: ${e.message}`); this.#peerAnswered(base, false); return; } finally { clearTimeout(timer); }
      state.answered += 1;
      if (1 + state.answered >= m.needed) reached();
    };
    // A SKIPPED PEER IS STILL ASKED WHEN THE OTHERS DID NOT CARRY THE THRESHOLD (kanban #5174, measured 2026-12-18 07:0xZ: an Up/Down round's
    // seats each had two peers skipped up to 30 min for timeouts of other rounds under load - both alive, both signing the winnings plan - and
    // one more slow, so every read heard 4 of the 5 seats, no seat handed a loser's share ("a batch not decided yet") and the round stayed
    // unsettled past its 07:30Z result). The skip saves asks only while the peers asked first carry the threshold; the round's own wait
    // (#3914) still bounds how often a round whose seats are dead is read.
    const skippedNow = peers.filter((b) => this.#peerSkipped(b)), askedFirst = peers.filter((b) => !skippedNow.includes(b));
    const all = Promise.all(askedFirst.map(ask)).then(() => (1 + state.answered >= m.needed ? null : Promise.all(skippedNow.map(ask))));
    if (1 >= m.needed) reached();
    await Promise.race([enough, all]);
    const heard = 1 + state.answered;
    if (heard < m.needed)
      return { ok: false, status: 409, heard, needed: m.needed, fresh: state.fresh,
        why: `${heard} of the ${m.needed} seats' certified batches heard here${state.unheard.length ? ` (${state.unheard.slice(0, 3).join('; ')})` : ''}` };
    if (state.complete) this.#syncStep(rid, { kind: 'kept', epoch, heard, needed: m.needed });
    if (state.fresh) console.log(`[orders] ${rid.slice(0, 16)}: ${state.fresh} certified batch(es) this seat had missed taken from the other seats (${heard} of ${m.needed} heard)`);
    return { ok: true, heard, needed: m.needed, fresh: state.fresh };
  }

  /**
   * One seat's GET /book-certificates answer taken here: what this seat lacks certified, and the orders a held batch lacks. Answers that
   * seat's next cursor: the last batch it listed up to which every listed batch is held and whole here, below any batch still pending
   * there - a batch refused or an order not replayed is listed again on the next read (undefined: no batch to move the cursor to).
   */
  async #take(roundIdBytes, rid, base, body, held, state, after) {
    const done = new Map();   // k -> whether the batch is held here with every order whole
    let below = Infinity;     // the cursor stays below a batch still pending at that seat
    // A BATCH STILL PENDING AT THAT SEAT (its answer's `pending`, absent from an older seat): it may be certified after this read, so
    // the read is not kept and the next settle pass asks again
    for (const k of Array.isArray(body.pending) ? body.pending : []) {
      if (!held.has(String(k))) state.complete = false;
      if (/^[0-9]{1,15}$/.test(String(k))) below = Math.min(below, Number(k));
    }
    let tried = 0;
    for (const cert of body.certificates) {
      const k = cert && cert.record ? String(cert.record.k) : null;
      if (k === null || !/^[0-9]{1,15}$/.test(k)) continue;
      // ONE CERTIFICATE PER k OF ONE ANSWER (kanban #2485): an honest seat lists each batch once; a repeat is not looked at
      if (done.has(k)) continue;
      // AT MOST SYNC_TAKE_MAX NOT HELD HERE PER ANSWER (kanban #2485): the rest waits for the next pass - the read is not kept and the
      // cursor stays below the first batch left
      if (!held.has(k)) {
        if (tried >= SYNC_TAKE_MAX) { state.complete = false; below = Math.min(below, Number(k)); continue; }
        tried += 1;
        if (tried % SYNC_TAKE_YIELD === 0) await new Promise((resolve) => setImmediate(resolve));
      }
      done.set(k, false);
      // A BATCH HELD HERE WHOSE ORDER IS NOT WHOLE HERE (kanban #620, fed2-3 16:51Z: the entry and locks replayed, then "a loser's P could
      // not be opened: this node accepted no handout for that entry"): what is missing is replayed from this peer
      // ONLY THE ORDERS OF THE CERTIFICATE HELD HERE (kanban #1560, audit #1489 r3 gossip: the peer's record is unsigned here - one seat
      // listed a made-up order under a held k and its entry was imported into the round): the peer's list is never read for a held batch
      if (k !== null && held.has(k)) {
        const orders = typeof this.replayOrder === 'function' ? this.#heldOrders(roundIdBytes, k) : null;
        if (orders)
          for (const o of orders) if (isHex(String(o), 32) && !this.#orderWhole(String(o)))
            if (!(await this.#replay(rid, k, String(o), base))) { state.complete = false; done.set(k, null); }
        if (done.get(k) === false) done.set(k, true);
        continue;
      }
      let got = this.certify(roundIdBytes, cert, { reading: true });
      // A CERTIFIED BATCH NAMING AN ORDER THAT NEVER REACHED THIS SEAT (kanban #620: round 42835aaa never settled - two seats lacked
      // one order of batch 3585700432, refused its certificate here without a word, and rebuilt another settlement): the batch's orders
      // this seat lacks are replayed from the seat that handed it (replayOrder: the entry checked by its hash, its locks by the
      // federation), then the certificate is taken again. A refusal that stands is said.
      // Only once the certificate's signatures verify over its record (kanban #1560): an order no threshold of seats certified is not
      // replayed from one seat's answer.
      if (!got.ok && got.missingEntry && typeof this.replayOrder === 'function' && Array.isArray(cert.record.orders)
          && !this.#voidForGood(roundIdBytes, this.market(roundIdBytes), Number(k)) && this.#certifiedSet(roundIdBytes, cert)) {
        for (const o of cert.record.orders) if (isHex(String(o), 32) && !this.#orderWhole(String(o))) await this.#replay(rid, k, String(o), base);
        got = this.certify(roundIdBytes, cert, { reading: true });
      }
      if (got.ok) { held.add(k); done.set(k, true); if (got.fresh) state.fresh += 1; }
      else { state.complete = false; console.log(`[orders] ${rid.slice(0, 16)} batch ${k}: the certificate ${base} holds is not taken here: ${got.why}`); }
    }
    let next = after;
    for (const k of [...done.keys()].map(Number).sort((x, y) => x - y)) {
      if (k >= below || done.get(String(k)) !== true) break;
      if (next === undefined || k > next) next = k;
    }
    return next;
  }

  /** The orders of batch k as the certificate held here names them (kanban #1560); null when none is held or it does not read. */
  #heldOrders(roundIdBytes, k) {
    const row = this.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ? AND certificate IS NOT NULL').get(Buffer.from(roundIdBytes), Number(k));
    if (!row) return null;
    try { const r = JSON.parse(row.record); return Array.isArray(r.orders) ? r.orders.map(String) : null; } catch { return null; }
  }

  /** Whether a certificate not held here carries the threshold's signatures over its record's id (kanban #1560) - before any of its
   *  orders is replayed. */
  #certifiedSet(roundIdBytes, cert) {
    const m = this.market(roundIdBytes);
    if (!m.ok || !cert || !cert.record) return false;
    // the ids the record hashes (#idsOf: no entry needed - its orders are the ones not held here yet)
    const ids = Array.isArray(cert.record.orders) && /^[0-9]{1,15}$/.test(String(cert.record.k)) ? this.#idsOf(roundIdBytes, cert.record) : null;
    if (!ids) return false;
    let id;
    try { id = toHex(bookBatchId({ roundId: roundIdBytes, k: BigInt(cert.record.k), orderIds: ids })); } catch { return false; }
    return this.#counted(m, id, Array.isArray(cert.sigs) ? cert.sigs : []).length >= m.needed;
  }

  async #replay(rid, k, o, base) {
    if (!this.#replayGate) this.#replayGate = new ReplayGate({ now: () => this.now() });
    // ONE PEER'S REFUSAL HOLDS THE ORDER AT THAT PEER ONLY (kanban #3022, audit entry r2-1): the hold was keyed by the order alone, so one seat that
    // answered GET /book-certificates first and then 404 at GET /entry held the order for 10 min at every peer - the honest seats' copies were never
    // asked and the certified batch never reached this seat. A refusal the federation decides (REPLAY_NEVER) still holds the order everywhere
    const atPeer = `${o}@${String(base)}`;
    if (!this.#replayGate.allow(o) || !this.#replayGate.allow(atPeer)) return false;
    // FOR GOOD ONLY ON THIS SEAT'S OWN READ (kanban #3039, audit entry r3-1): REPLAY_NEVER was matched against any text - one peer's /order-locks
    // answer carrying "that lock has expired at the federation" as an amount threw that text from lockFieldsFromJson, and the order was held
    // forever. Only a refusal replayOrder marks `forever` (the federation, asked by this seat, holds the lock expired) holds it for good
    const refused = (why, forever = false) => {
      if (forever) this.#replayGate.refused(o, why); else this.#replayGate.refusedFor(atPeer, why);
      console.log(`[orders] ${rid.slice(0, 16)} batch ${k}: order ${o.slice(0, 16)} not replayed from ${base}: ${why}${forever ? ' (not asked again)' : ''}`);
      return false;
    };
    try {
      const r = await this.replayOrder(o, base, rid);   // the batch's round: an entry of another round, or no order, is refused (kanban #2070)
      if (!r.ok) return refused(r.why, r.forever === true && REPLAY_NEVER.test(String(r.why)));
      this.#replayGate.taken(o); this.#replayGate.taken(atPeer);
      return true;
    } catch (e) { return refused(e.message); }
  }

  /** The batches of the round this seat signed and nobody certified or voided yet. */
  pending(roundIdBytes, { lapsedOut = false } = {}) {
    const ks = this.db.prepare('SELECT k FROM market_batches WHERE round_id = ? AND certificate IS NULL ORDER BY k').all(Buffer.from(roundIdBytes)).map((r) => Number(r.k));
    return lapsedOut ? ks.filter((k) => !this.lapsed(k)) : ks;
  }

  /** kanban #4123 (ruling #4356 part 2): has batch k, undecided, LAPSED at this seat - BATCH_LAPSE_MS past its cutoff on this seat's clock? */
  lapsed(k) { return this.now() - this.cutoffOf(k) >= BATCH_LAPSE_MS; }

  /**
   * THE ROUND'S KIND NOT DECIDED YET AT THIS SEAT (kanban #1666, audit #1489): no certified batch holds an order (isBook false), but a batch this
   * seat signed that holds one is still pending - it can be certified (its signers hold it) and then the round is a book (§0A.7b). Until it is
   * certified or voided the round is neither a pool nor a book here: the pool settlement, a losing plain pick's share and a pool refund wait.
   * Answers the undecided batches holding an order ([] once the round is a book, or when none holds one).
   */
  kindPending(roundIdBytes) {
    if (this.isBook(roundIdBytes)) return [];
    // kanban #3854: a protocol-35 round with a backed plain pick is a pool whatever a pending batch holds - its kind is decided
    { const m = this.market(roundIdBytes); if (m.ok && (m.contract.marketKind || this.#poolFirst(roundIdBytes, m.contract))) return []; }
    return this.db.prepare('SELECT k, record FROM market_batches WHERE round_id = ? AND certificate IS NULL ORDER BY k').all(Buffer.from(roundIdBytes))
      .filter((r) => { try { return (JSON.parse(r.record).orders || []).length > 0; } catch { return true; } }).map((r) => Number(r.k));
  }

  /**
   * WHAT THE RETURN DOOR MAY DO WITH AN ORDER'S LOCKS (comment 1127): { book, filled, cancelled, inPending } - a filled order's
   * locks are closed until settlement (a whole return would hand back filled money); an unfilled order whose cancel a
   * certified batch carried comes back at once; an order in a batch not yet decided waits for it.
   */
  standing(roundIdBytes, entryIdBytes) {
    const raw = this.round.entry(entryIdBytes);
    if (!raw) return { book: false };
    // A PLAIN PICK IN A ROUND THAT BECAME A BOOK (§0A.7b, kanban #1411/#1417): not an entry of that round - its lock comes back at once, whole
    // ... and while a batch holding an order is undecided here the round's kind is not decided (kanban #1666): `kindPending` names it
    if (!isOrder(decodeEntryContract(raw))) {
      if (this.isBook(roundIdBytes)) return { book: false, wrongType: 'a plain pick in a round that is an order book (§0A.7b): not an entry of that round, its stake comes back' };
      const undecided = this.kindPending(roundIdBytes);
      return { book: false, wrongType: null, ...(undecided.length ? { kindPending: undecided } : {}) };
    }
    const L = this.ledger(roundIdBytes, null, { read: true });   // kanban #3836
    // AN ORDER IN A POOL-FIRST POOL (kanban #3854, protocol 35): no entry of the round - never filled, whatever a batch matched; its locks
    // come back as an unfilled order's (cancelled, or the market final), and no share of it is handed out
    { const m = this.market(roundIdBytes);
      if (m.ok && this.#poolFirst(roundIdBytes, m.contract)) {
        const p = L.ok ? L.positions.get(toHex(entryIdBytes)) : null;
        return { book: true, filled: false, cancelled: !!(p && p.cancelled), inPending: false, pool: 'an order in a round that is a pool (a backed plain pick, kanban #3854)' };
      } }
    if (!L.ok) return { book: true, filled: true, cancelled: false, inPending: false, why: L.why };
    const p = L.positions.get(toHex(entryIdBytes));
    // ANY BATCH OF THE ROUND UNDECIDED HERE, not only the order's own (kanban #1150: a batch this seat signed below a certified cancel can
    // still be certified and fill the order; "cancelled, unfilled" was said before it was decided). Every seat that signed a batch holds it
    // signed or certified, and any threshold of seats holds one of them: no threshold of seats returns a lock a certified batch filled.
    // A LAPSED BATCH HOLDS ONLY ITS OWN ORDERS (kanban #4467, ruling #4356 part 2): it is never certified nor voided, so counting it kept every
    // order of the round "in a batch not decided yet" at each seat that signed it - no return, no stake secret, though the settlement
    // (pending({ lapsedOut })) passed it over. An order a lapsed set names still waits (its locks by expiry); every other is read off the ledger.
    const eh = toHex(entryIdBytes).toLowerCase();
    // ... AND EVERY ORDER IT WOULD FILL (kanban #4493, state audit 2026-12-08): a lapsed k is still certified later "with the effect it would have
    // had at its cutoff" (ruling #4356 part 2), so a resting order its set crosses - not named in it - was read cancelled, unfilled, decided and
    // returned here, then filled by k's late certificate. The certified batches are replayed with k in its place: an order k would fill waits.
    const rid = Buffer.from(roundIdBytes);
    const recvd = this.db.prepare('SELECT received_ms FROM market_orders WHERE order_id = ? AND round_id = ?').get(eh, rid);
    const wouldFill = (rec) => {
      if (!((rec.orders || []).length || (rec.sells || []).length) || (recvd && Number(recvd.received_ms) >= this.cutoffOf(rec.k))) return false;   // tradable only after k: never in it
      const x = this.#parsedBatch(roundIdBytes, rec, { verified: false });
      const c = this.#certifiedBatches(roundIdBytes, { read: true });
      if (!x.ok || !c.ok) return true;   // not read: it waits, as an unread record does
      try {
        const st = new BookLedgerState({ feeBps: L.market.feeBps });
        let put = false;
        for (const b of c.batches) { if (!put && b.k > x.batch.k) { st.apply(x.batch); put = true; } st.apply(b); }
        if (!put) st.apply(x.batch);
        return positionFilled(st.result().positions.get(toHex(entryIdBytes)));
      } catch { return true; }
    };
    const inLapsed = () => this.db.prepare('SELECT k, record FROM market_batches WHERE round_id = ? AND certificate IS NULL').all(rid)
      .some((r) => { if (!this.lapsed(Number(r.k))) return false; try { const rec = JSON.parse(r.record); return (rec.orders || []).some((o) => String(o).toLowerCase() === eh) || wouldFill(rec); } catch { return true; } });
    // kanban #5162: `lapsedOnly` says the wait is for a LAPSED batch alone (no live pending one) - the share door passes it over from G, as
    // the settlement (#bookPlan, pending({ lapsedOut: true })) already does; the return door reads inPending as before
    const live = this.pending(roundIdBytes, { lapsedOut: true }).length > 0;
    const lapsedOnly = !live && inLapsed();
    const inPending = live || lapsedOnly;
    return { book: true, filled: positionFilled(p), cancelled: !!(p && p.cancelled), inPending, ...(lapsedOnly ? { lapsedOnly: true } : {}) };
  }

  /**
   * GET /cancel (kanban #3080, feedback #359): where a book order's cancel stands at this seat - `held`: this seat holds the player's signed
   * cancel (what POST /cancel answers 202 "inNextBatch" for), `cancelled`: a certified batch carried it (the ledger's position says so), and
   * `batch`, the batch this seat holds it in. A page that read the order back from the seats in a new session shows it cancelled from this.
   * Read-only: one indexed row, and the kept ledger (a public read, as GET /book) only when this seat holds a batched cancel for the entry.
   */
  cancelState(roundIdBytes, entryIdBytes) {
    const entry = toHex(entryIdBytes);
    const row = this.db.prepare("SELECT batch FROM market_book_events WHERE round_id = ? AND kind = 'cancel' AND entry_id = ?").get(Buffer.from(roundIdBytes), entry);
    if (!row) return { held: false, cancelled: false };
    if (row.batch === null) return { held: true, cancelled: false };
    const L = this.ledger(roundIdBytes, null, { read: true });
    const p = L.ok ? L.positions.get(entry) : null;
    return { held: true, cancelled: !!(p && p.cancelled), batch: Number(row.batch) };
  }

  /** GET /market-rounds: the rounds that took orders here since `sinceMs` (at most 2 days back), newest first, at
   *  most 200 - where a player's own orders are read back from after a reload, open or closed. Ids only: each round's contract
   *  is fetched by its id and hashes to it. */
  recentRounds(sinceMs, nowMs = Date.now()) {
    const from = Math.max(Number(sinceMs) || 0, nowMs - 2 * 24 * 3600 * 1000);
    return this.db.prepare('SELECT round_id, MAX(received_ms) AS last FROM market_orders WHERE received_ms >= ? GROUP BY round_id ORDER BY last DESC LIMIT 200')
      .all(from).map((r) => ({ round: toHex(new Uint8Array(r.round_id)), lastOrderMs: r.last }));
  }

  /** GET /book: the certified batches as this seat clears them, and every position. */
  cleared(roundIdBytes) {
    const L = this.ledger(roundIdBytes, null, { read: true });   // kanban #3836: GET /book is a public read
    if (!L.ok) return L;
    const ids = this.db.prepare('SELECT k, batch_id FROM market_batches WHERE round_id = ? AND certificate IS NOT NULL ORDER BY k').all(Buffer.from(roundIdBytes));
    return { ok: true, batches: L.batches.map((b, i) => ({ ...b, batchId: ids[i] && ids[i].batch_id })), refused: L.refused, resting: L.resting, levels: L.levels, pending: this.pending(roundIdBytes),
      positions: [...L.positions.values()].map((p) => ({ entry: p.entry, outcome: p.outcome, shares: p.shares, cost: p.cost, buyFee: p.buyFee, sellDebt: p.sellDebt, sellFee: p.sellFee, cancelled: p.cancelled })) };
  }
}
