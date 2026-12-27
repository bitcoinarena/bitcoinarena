// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE COMMITTEE'S PRICE FEED (§11): "the committee nodes publish one attested sample every 5 s of round time
// from the contract's named feed - and, with the first, the 64 samples before start_time from the feed's history ... The
// player never chooses the price; he can only replay it or not play."
//
//   READ. Every seat reads the feed itself every 5 s, on the wall clock's 5 s grid, and keeps its own readings (the last 128).
//   LEAD. Sample k of a round (applied at round time k x 5 s) is led by the round's seat k mod n, as an order batch is - ONE
//         PERIOD AHEAD: it takes its own reading at round time (k - 1) x 5 s, signs the sample (round, tick, price) and asks
//         every other seat (POST /price-sign), so the attested sample is at the player's page before the run reaches its
//         tick (measured need: a sample signed at its own moment reached the page 1-2 s after the tick it names).
//         The ask carries the leader's own signature of the sample (`leaderSig`); a seat signs only an ask its leader signed
//         (kanban #1181: any caller could ask every seat first with a price within tolerance, collect a threshold, and choose
//         BULLS, BEARS or FLAT; the real leader was then refused).
//   SIGN. A seat signs only a sample of a round it holds, whose moment is now (within SIGN_SLACK_MS), at the tick that moment
//         names, and whose price is within `tolerance` of its OWN reading at that moment - so no seat can pick the price,
//         only report one the others saw too. It signs one price per (round, k): a second, different ask is refused - and that
//         one price is written to its database before the signature leaves it (kanban #1181), so a restart signs no second one.
//   HOLD. With the threshold of the committee's signatures (receiptsNeeded) the leader hands the attested sample to every
//         seat (POST /price-attested); each checks it stands before keeping it, and keeps the FIRST that stands per (round, k):
//         a second attested sample or tape of the same moment is refused (kanban #1181: INSERT OR REPLACE let a later one replace
//         it). GET /price-samples serves what a seat holds.
//   THE TAPE. The 64 prices before the start are one PriceTape, led by the round's seat 0 at the start: its readings on the
//         grid before the start; a seat signs it when every reading it holds for those moments is within tolerance and it
//         holds at least half of them.
//   THE ENDS. A round's result is made from two samples only: sample 0 (its open) and the last sample at or before its last tick
//         (its close, closeSampleK). Every seat that keeps one of them also writes it to its database, so a restart keeps it; a
//         seat that lacks one at the end asks the committee for it (GET /price-samples?ks=) and keeps it once it stands
//         (measured on testnet4 2026-10-14,: the samples lived in memory only, every seat of a 6 h Tick Tock round
//         had restarted during it, and each held a different first sample - 2151, 2175, 2190 ... - so no two would have signed
//         the same open).
// What a client does with them (the batch carries each attested sample at its tick; a run with none is SIM) is slice 2.
//
// PROTOCOL 5 - THE MEDIAN OF SIGNED READINGS (RULED 2026-10-14 ~21:50Z: "Build A as protocol 5 ... each seat
// signs the price it read, and the sample is the median of five signed readings. Nobody proposes a price, so nobody chooses
// BULLS, BEARS, or FLAT."). For a round whose OWN version is 5 or later (constants.js mediansPrices) - a round below keeps all
// of the above unchanged:
//   READ. As above, with the interim's rules for each seat's own reading: the exchange ticker, at most 5 s old, else none.
//   POST. Every seat of the committee - no leader - signs ITS OWN reading of sample k at round time (k - 1) x 5 s (one period
//         ahead, as above) and posts it to the committee's other seats (POST /price-reading); one reading a seat a sample,
//         and only at its moment. The tape: each seat signs its own 64 readings before the start once, a period before it.
//   HOLD. Every seat keeps every reading that is signed by a key of the round's committee and verifies (a key that signed two
//         different readings of one sample counts for none of them); a sample stands with `needed` (5 of 7) distinct readings,
//         its price their median (price-sample.js priceSampleStands5). GET /price-samples serves each standing sample with its
//         readings once all the committee's are in or SERVE_AFTER_MS has passed since its moment, so the pages take the same
//         set; `ks` serves every reading held of those samples.
//   THE ENDS. The readings of sample 0 and of the closing sample are written to the database as they come; at the end a seat
//         that holds fewer than the whole committee's asks the others (GET /price-samples?ks=) and takes every reading that
//         verifies, so the seats sign the result over the same readings (round-result.js roundResultFromReadings).
import { durably } from './store.js';
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import { schnorr } from './schnorr.js';
import { keptVerifierOf } from './verified.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import {
  priceSampleId, priceTapeId, priceAttestationStands, sampleTick, sampleLeaderIndex,
  PRICE_SAMPLE_EVERY_MS, PRICE_TAPE_LENGTH, priceReadingId, priceTapeReadingId, medianOf,
  priceSampleStands5, priceTapeStands5, certifiedPriceSampleId, certifiedPriceTapeId,
  certifiedPriceSampleStands, certifiedPriceTapeStands, sampleIndexForTick,
} from '../../arena-protocol/src/price-sample.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { roundResultFrom, roundResultFromReadings, roundResultId, frontName } from '../../arena-protocol/src/round-result.js';
import { mediansPrices, certifiesPrices, runsHeldFixes } from '../../arena-protocol/src/constants.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { OBJECTION_WINDOW_MS } from '../../arena-protocol/src/window.js';
import { CLOSED } from './store.js';

const EVERY = PRICE_SAMPLE_EVERY_MS;
export const SIGN_SLACK_MS = 15000;
/** A failed read is tried once more only while this much of its 5 s period is left (kanban #2780). */
export const READ_RETRY_ROOM_MS = 300;
/**
 * THE FIRST ASK GIVES UP IN TIME FOR A SECOND (kanban #2780, measured 2026-12-19 on the testnet seats): every moment without a reading was a
 * timed-out read, most right after the seat's thread had been held 3-5 s, while the venue answered in about 0.1 s. The read starts 100 ms
 * after the mark; with the ticker's 4 s timeout it ended past the retry room (1 s left) every time, so a timed-out read was never asked
 * again, and one such moment refuses the tape of every round starting in the next 64. The first ask now waits this long, and the second
 * gets what is left of the period.
 */
export const READ_FIRST_TIMEOUT_MS = 2500;
/** The venue's ticker timeout when the caller names none. */
export const READ_TIMEOUT_MS = 4000;
/** kanban #5155: the reading timer fires this long after each 5 s mark, the beat (signing and posting) this long after it. */
export const READ_AFTER_MARK_MS = 100;
export const BEAT_AFTER_MARK_MS = 300;
/** A beat is set for every mark, whether the one before has ended or not (kanban #7011); at most this many run at once: the oldest is given up. */
export const BEATS_OPEN_MAX = 3;
/** Protocol 5: a standing sample is served once every committee reading is in, or this long after its moment (all were posted). */
export const SERVE_AFTER_MS = 2500;
/** Protocol 39 and 42+ (kanban #3864, #5109): how long a silent sample leader is waited on before the next committee rank passes it over (matches order-batch.js BATCH_FETCH_MS). */
export const CERT_LEADER_WAIT_MS = 1000;
/**
 * ASKING AGAIN FOR A CERTIFICATE (kanban #6655): a tape or sample that failed was led again by every seat of the committee every second and at
 * every beat until the round closed, beside its own asks still running. One that can never stand (the committee signed two sets) cost each seat
 * several hundred POST /price-cert-sign a minute. Now one ask runs at a time per round and slot; the pause after a failure doubles from the
 * first of these to the second. A new reading makes a new set: asked at once. The asking goes on once a minute until the round is closed: more
 * seats than the threshold can spare may give no signature for minutes and then be back, and a seat that stopped asking left the slot
 * uncertified for good. The pause grows also when no seat answered, or the seats too busy to answer would be asked the most.
 */
export const CERT_AGAIN_MS = 500;
export const CERT_AGAIN_MAX_MS = 60000;
/**
 * OPEN SLOTS DO NOT ADD UP (kanban #6655, review): while every seat is slow no slot is certified, a market opens one every 5 s, and each went on
 * being asked: the load on seats already too slow rose by the minute. A slot asked this often (about half a minute) joins the round's old ones, of
 * which one is asked every CERT_OLD_EVERY_MS. One that is certified shows the seats are back: up to CERT_OLD_AT_ONCE more follow at once.
 */
export const CERT_OLD_TRIES = 6;
export const CERT_OLD_EVERY_MS = 5000;
export const CERT_OLD_AT_ONCE = 5;
/**
 * A ROUND NOBODY PLAYS NEEDS NO CERTIFIED PRICES (kanban #6917): measured over a day, 32 of 2,048 rounds of a game had a player and every one had its
 * tape and 17 samples certified. The tape and the samples up to this one are certified in every round, so they stand for who joins up to the
 * start; a later one is led only by a seat that knows of a player (#playerSince). Readings are signed and posted in every round.
 */
export const CERT_ALWAYS_K = 1;
/** A late entry's first tick may lie this far before its post (round.js LATE_ENTRY_TICK_SLACK_MS and the handout's way here). */
export const PLAYER_BACK_MS = 15000;
/** Protocol 5: a seat short of an end's readings asks the committee again at most this often. */
export const ASK_ENDS_EVERY_MS = 30000;
// the most of one peer's GET /price-samples?ks= answer that is read (kanban #1729): two samples of a committee's readings are a few kB
export const FETCH_READINGS_MAX_BYTES = 256 * 1024;
/** Protocol 5: a seat that has signed no result of a round yet asks the committee again for both ends, and the results they signed, at
 *  most this often (kanban #1693 / #1759 / #1804). */
export const ASK_RESULTS_EVERY_MS = 5000;
/** The held maps' sizes are logged at most this often (kanban #742: the before/after on the live seats). */
export const HELD_LOG_EVERY_MS = 600000;
// THE TOLERANCE, 0.05 % (RULED 2026-10-14 ~21:50Z, interim D): at 0.5 % a seat signed any proposed price
// within about +-$408 of its own reading - more than BTC moves in a run - so the seat that proposed a sample chose BULLS, BEARS
// or FLAT (measured on rounds 6b51be20 / a45f2ae5: both ends the 15:36 close, $81,766.45, while the run traded $81,713-81,838).
// 0.05 % (about +-$41) narrows that choice until protocol 5 signs each seat's own reading and takes the median; a sample whose
// seats are further apart than this stays unsigned rather than signed at a price somebody chose.
export const DEFAULT_TOLERANCE = 0.0005;
// A PRICE SIGNATURE IS CHECKED ONCE: the same readings come again in the leader's countersign ask and in the certified sample. A cache of
// its own, not the seat's shared one: anybody can post junk under a committee's public key, and here it pushes out price answers only.
const PRICE_CHECKS_KEPT = 4096;
const verify = keptVerifierOf((sig, msg, key) => schnorr.verify(sig, msg, key), PRICE_CHECKS_KEPT);
const refuse = (why, status = 409) => ({ ok: false, status, why });
/**
 * HOW A SEAT ANSWERS A REFUSED POST /price-cert-sign (kanban #5246, review of #5228 F6 finding 1): as JSON when the refusal carries something the
 * leader acts on - the certified sample this seat holds (`certified`), or the signed readings the asked set lacks (`missing`, spec ruling #5228
 * point 1) - and as plain text otherwise. server.js answers by this, so the leader reads `missing` over HTTP and rebuilds the set.
 */
export const priceRefusalAsJson = (door, got) => door === 'price-cert-sign' && !!got && got.ok === false && (!!got.certified || Array.isArray(got.missing));
// a peer's JSON answer read to at most `cap` bytes (kanban #1729): a streamed body is cut off past it and refused; an answer without a body
// stream (a test's stub) is read as it is
async function cappedJson(r, cap) {
  if (!r.body || typeof r.body.getReader !== 'function') return r.json();
  return JSON.parse(await cappedText(r, cap));
}
async function cappedText(r, cap) {
  const reader = r.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > cap) { try { await reader.cancel(); } catch { /* gone */ } throw new Error(`an answer of more than ${cap} bytes`); }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}
/** A seat's answer to POST /price-cert-sign: JSON as it is, a refusal in plain text as { why }. */
async function certAnswer(r) {
  if (!r.body || typeof r.body.getReader !== 'function') return r.json();
  const text = await cappedText(r, FETCH_READINGS_MAX_BYTES);
  try { return JSON.parse(text); } catch { return { why: text }; }
}
// the refusal that stays a refusal for that set (countersign (3)): what a seat signed is kept, and a chain of sets only grows
const SIGNED_ANOTHER = /^this seat already signed another certified /;
// kanban #1489 / #1770: ONLY WELL-FORMED SIGNATURES TRAVEL. One committee seat answering the leader's POST /price-sign with
// { key, signature: 'a' } was counted nothing, but its junk was kept raw (in memory, and in price_ends for an end, so across a
// restart), handed to every seat and served by GET /price-samples to every page, whose hex2u8 (`"a".match(/../g)` is null)
// threw inside core.step for every player of the round. A signature is a 64-hex key and a 128-hex signature (lowercase).
const HEX64 = /^[0-9a-f]{64}$/i, HEX128 = /^[0-9a-f]{128}$/i;
const sigShape = (s) => {
  if (!s || typeof s !== 'object') return null;
  const key = typeof s.key === 'string' ? s.key : s.key instanceof Uint8Array && s.key.length === 32 ? toHex(s.key) : null;
  const sig = typeof s.signature === 'string' ? s.signature : s.signature instanceof Uint8Array && s.signature.length === 64 ? toHex(s.signature) : null;
  return key && sig && HEX64.test(key) && HEX128.test(sig) ? { key: key.toLowerCase(), signature: sig.toLowerCase() } : null;
};
/** Well-formed signatures, one per key (the first): what is read back from a store written before #1770. */
const wellFormedSigs = (sigs) => {
  const out = [], seen = new Set();
  for (const s of Array.isArray(sigs) ? sigs : []) { const x = sigShape(s); if (x && !seen.has(x.key)) { seen.add(x.key); out.push(x); } }
  return out;
};
/**
 * THE SIGNATURES THAT COUNTED (kanban #1770, as game-market standingSigs): one per key priceAttestationStands counted (`signed`),
 * each the one that verifies over `id` - only these are kept and handed out, never what a body carried besides.
 */
// kanban #2679 (#1489 r2-attest-1): the kept signatures are the ones the count itself verified (recorded as it verifies), never
// verified a second time - a body padded with junk under the signers' keys cost every entry again here
const standsCounted = ({ id, sigs, committee, threshold }) => {
  const verified = new Map();
  const counting = (sig, msg, key) => {
    const good = verify(sig, msg, key) === true;
    if (good) { const k = toHex(key); if (!verified.has(k)) verified.set(k, toHex(sig)); }
    return good;
  };
  const s = priceAttestationStands({ id, sigs, committee, threshold, verify: counting });
  const want = new Set((s.signed || []).map((k) => String(k).toLowerCase()));
  return { s, kept: [...verified].filter(([key]) => want.has(key)).map(([key, signature]) => ({ key, signature })) };
};
const NO_PROPOSAL = 'a round of protocol 5 takes no proposed price: each seat signs its own reading (POST /price-reading) and the sample is their median';
/**
 * A LEGACY SAMPLE'S STATE AT THIS SEAT (kanban #1181), per (round, k) and per round's tape, one transition function:
 *   SIGNED  this seat signed one value (a price, or a tape's id): the same value is signed again, another is refused
 *   HELD    an attested one stands and is kept: another of the same moment is refused, the same is taken again
 * `x` { signed, held } (each the value or null); `ev` { kind: 'sign' | 'hold', value }. Answers { ok, x, again } or { ok: false, why }.
 */
export const LEGACY_SAMPLE_STATE = Object.freeze({ SIGNED: 'SIGNED', HELD: 'HELD' });
export function legacySampleStep(x, ev) {
  const was = x || { signed: null, held: null };
  const v = String(ev.value);
  if (ev.kind === 'sign') {
    if (was.signed !== null && was.signed !== undefined) return String(was.signed) === v ? { ok: true, x: was, again: true } : { ok: false, why: 'this seat signed another value for that moment' };
    return { ok: true, x: { ...was, signed: v } };
  }
  if (ev.kind === 'hold') {
    if (was.held !== null && was.held !== undefined) return String(was.held) === v ? { ok: true, x: was, again: true } : { ok: false, why: 'another attested value of that moment is held here: the first stands' };
    return { ok: true, x: { ...was, held: v } };
  }
  return { ok: false, why: 'no such step' };
}
const roundOf = (body) => (body && typeof body.round === 'string' && /^[0-9a-f]{64}$/.test(body.round) ? fromHex(body.round) : null);
const grid = (ms) => Math.floor(ms / EVERY) * EVERY;
/** Sample k is applied at round time k x 5 s and reads the price one period before: round time (k - 1) x 5 s. */
export const readingMoment = (startMs, k) => startMs + (k - 1) * EVERY;
/** The round's closing sample: the last k whose tick is at or before `endTick`, its last tick. */
export function closeSampleK(endTick) {
  let k = Math.max(0, Math.floor(Number(msForTicks(BigInt(endTick)).ms) / EVERY));
  while (k > 0 && sampleTick(k) > endTick) k--;
  while (sampleTick(k + 1) <= endTick) k++;
  return k;
}

/**
 * BTC/USD FROM COINBASE'S EXCHANGE TICKER, WITH ITS TIME (interim B): the last trade's price and when it traded -
 * real time, where the consumer spot price (below) is cached and trailed the exchange by 5-20 s (measured 2026-10-14 21:41Z).
 * Answers { cents, atMs }.
 */
export async function exchangeTickerCents(fetcher = fetch, { timeoutMs = READ_TIMEOUT_MS } = {}) {
  const r = await fetcher('https://api.exchange.coinbase.com/products/BTC-USD/ticker', { signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`the ticker answered ${r.status}`);
  // THE ANSWER'S OWN TIME (kanban #2780, ruling #2781): its Date header, to the second - set beside the seat's clock, it says whether the
  // venue answered fresh at all (a frozen venue, or this seat's clock off)
  let answerMs = NaN; try { answerMs = Date.parse(r.headers && typeof r.headers.get === 'function' ? r.headers.get('date') : ''); } catch { answerMs = NaN; }
  const j = await r.json();
  const cents = Math.round(Number(j && j.price) * 100);
  const atMs = Date.parse(j && j.time);
  if (!Number.isInteger(cents) || cents <= 0) throw new Error('the ticker answered no price');
  if (!Number.isFinite(atMs)) throw new Error('the ticker answered no trade time');
  // AND THE BEST BID AND ASK OF THE SAME ANSWER: their mid is the reading when the last trade is stale (ruling #2781 (b))
  const bid = Math.round(Number(j && j.bid) * 100), ask = Math.round(Number(j && j.ask) * 100);
  return { cents, atMs, ...(Number.isFinite(answerMs) ? { answerMs } : {}), ...(Number.isInteger(bid) && Number.isInteger(ask) && bid > 0 && ask >= bid ? { bid, ask } : {}) };
}

/**
 * The default reading: the exchange ticker's answer (ruling #2781: no reading when the venue gives no fresh answer - the spot price is a
 * cached figure with its own lag, and is no longer read in its place).
 */
export async function coinbaseReading(fetcher = fetch, opts = {}) {
  return exchangeTickerCents(fetcher, opts);
}

/** BTC/USD in whole cents from Coinbase's spot price - the fallback feed. */
export async function coinbaseCents(fetcher = fetch) {
  const r = await fetcher('https://api.coinbase.com/v2/prices/BTC-USD/spot', { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`the feed answered ${r.status}`);
  const j = await r.json();
  const c = Math.round(Number(j && j.data && j.data.amount) * 100);
  if (!Number.isInteger(c) || c <= 0) throw new Error('the feed answered no price');
  return c;
}

export class PriceFeed {
  /**
   * `round`: the seat's Round (db, identity, get, openRounds). `priceRound(contract)`: whether that round plays against
   * the feed. `readPrice()`: cents, the seat's own read. `peersFor(roundIdBytes)`: the other seats' base URLs.
   */
  constructor(round, { priceRound = () => false, readPrice = (o) => coinbaseReading(fetch, o), peersFor = () => [], fetcher = (u, o) => fetch(u, o),
    now = () => Date.now(), tolerance = DEFAULT_TOLERANCE, certLeaderWaitMs = CERT_LEADER_WAIT_MS, log = (line) => console.log(line), marketWindow = () => null,
    steady = () => performance.now(), playerIn = () => true } = {}) {   // `steady`: a clock nothing sets back, for pauses (kanban #6655)
    Object.assign(this, { round, priceRound, readPrice, peersFor, fetcher, now, tolerance, certLeaderWaitMs, log, marketWindow, steady, playerIn });
    this.readings = new Map();   // grid ms -> cents, this seat's own
    this.samples = new Map();    // round hex -> Map(k -> { tick, priceCents, sigs })
    this.tapes = new Map();      // round hex -> { tick, prices, sigs }
    this.signed = new Map();     // `${round}:${k}` -> price this seat signed (one price per sample)
    // PROTOCOL 5: the committee's own signed readings
    this.heard = new Map();      // round hex -> Map(k -> Map(key hex -> [{ priceCents, signature }] - two only from a key that read twice))
    this.heardTapes = new Map(); // round hex -> Map(key hex -> [{ prices, signature }])
    this.mine = new Map();       // `${round}:${k}` / `${round}:tape` -> the reading this seat signed (one each)
    this.built = new Map();      // `${round}:${k}` -> the sample made of the readings held (dropped when one more comes)
    // PROTOCOL 39 AND 42+ (certifiesPrices, kanban #3864, #5109): the committee-certified sample per tick (and certified pre-start tape)
    this.certified = new Map();      // round hex -> Map(k -> { k, tick, priceCents, id, readings, sigs })
    this.certifiedTapes = new Map(); // round hex -> { tick: 0, prices, id, readings, sigs }
    this.certAsks = new Map();   // `${round}:${slot}` -> how this seat's own asks for that certificate went (kanban #6655, #leadPaced)
    this.certOld = new Map();    // round hex -> { next, running }: whose turn its old open slots have (#askOld)
    this.players = new Map();    // round hex -> since when this seat knows of a player in it (kanban #6917)
    this.committees = new Map(); // round hex -> { key: its committee's keys, aside: readings of keys that left it } (kanban #6655)
    this.endsAsked = new Map();  // round hex -> when this seat last asked the committee for the ends' readings
    this.endsInFlight = new Map(); // round hex -> the pre-protocol-5 ask of the ends now running (kanban #2395): callers share it
    // every map above but `readings` is let go of a round once it is finished (tidy, kanban #742)
    this.evicted = 0;            // rounds let go of since the last held line
    this.heldLoggedAt = null;
    // the rounds' ENDS (sample 0 and the closing sample), kept across restarts in the seat's database
    this.ends = null;
    this.certEnds = null;
    try {
      round.db.exec('CREATE TABLE IF NOT EXISTS price_ends (round TEXT NOT NULL, k INTEGER NOT NULL, tick INTEGER NOT NULL, cents INTEGER NOT NULL, sigs TEXT NOT NULL, PRIMARY KEY (round, k))');
      // WHAT THIS SEAT SIGNED, per (round, k) or (round, 'tape') - written before the signature leaves it (kanban #1181); made before the
      // ends' statements, whose sweep reads it too (kanban #4833)
      round.db.exec('CREATE TABLE IF NOT EXISTS price_signed (round TEXT NOT NULL, slot TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (round, slot))');
      // THE CERTIFIED ENDS (kanban #3864; on 2.0 #5109): made before the ends' statements, whose sweep reads it too
      round.db.exec('CREATE TABLE IF NOT EXISTS price_cert_ends (round TEXT NOT NULL, k INTEGER NOT NULL, tick INTEGER NOT NULL, cents INTEGER NOT NULL, id TEXT NOT NULL, readings TEXT NOT NULL, sigs TEXT NOT NULL, PRIMARY KEY (round, k))');
      this.ends = {
        put: round.db.prepare('INSERT OR REPLACE INTO price_ends (round, k, tick, cents, sigs) VALUES (?, ?, ?, ?, ?)'),
        get: round.db.prepare('SELECT k, tick, cents, sigs FROM price_ends WHERE round = ? AND k = ?'),
        // a legacy end is kept first-wins (kanban #1181); protocol 5's `put` replaces as more readings come
        putFirst: round.db.prepare('INSERT OR IGNORE INTO price_ends (round, k, tick, cents, sigs) VALUES (?, ?, ?, ?, ?)'),
        drop: round.db.prepare('DELETE FROM price_ends WHERE round = ?'),   // kanban #4290
        // kanban #4816 (gap in #4290): the sweep pages through the rounds in key order from a cursor - a cap with no cursor read the same
        // first 4096 (held) rounds every hour and never reached the ends of a pruned round sorting after them
        // kanban #4833: price_signed's rounds too - a kept result (slot 'result5') of a pruned round is swept with its ends
        rounds: round.db.prepare('SELECT round FROM (SELECT round FROM price_ends UNION SELECT round FROM price_signed UNION SELECT round FROM price_cert_ends) WHERE round > ? ORDER BY round LIMIT 4096'),
      };
      this.certEnds = {
        putFirst: round.db.prepare('INSERT OR IGNORE INTO price_cert_ends (round, k, tick, cents, id, readings, sigs) VALUES (?, ?, ?, ?, ?, ?, ?)'),
        put: round.db.prepare('INSERT OR REPLACE INTO price_cert_ends (round, k, tick, cents, id, readings, sigs) VALUES (?, ?, ?, ?, ?, ?, ?)'),   // #5228: a larger set
        get: round.db.prepare('SELECT k, tick, cents, id, readings, sigs FROM price_cert_ends WHERE round = ? AND k = ?'),
        drop: round.db.prepare('DELETE FROM price_cert_ends WHERE round = ?'),   // let go of with the round's ends (kanban #4290 on 2.0)
      };
      this.signedDb = {
        get: round.db.prepare('SELECT value FROM price_signed WHERE round = ? AND slot = ?'),
        // what this seat signed is on the disk before the signature leaves it (kanban #1243)
        put: (() => { const st = round.db.prepare('INSERT OR IGNORE INTO price_signed (round, slot, value) VALUES (?, ?, ?)'); return { run: (...a) => durably(round.db, () => st.run(...a)) }; })(),
        // kanban #4363 (audit #4138 attest a10-1-1, gap in #1375): the round's one RoundResult (slot 'result5') stays - dropped with the rest, a
        // committee seat's second end reading after the tidy made every honest seat sign a second, different result of the finished round
        drop: round.db.prepare("DELETE FROM price_signed WHERE round = ? AND slot <> 'result5'"),
        // kanban #4833 (audit wf20 e0-longrun-attest-1, gap in #4290 / #4363): a round the store no longer holds loses its kept result too - a
        // stranger's GET /round-result of every finished price round kept one row per round for the seat's whole life. A round not held is
        // answered nothing, so it can never be asked for a second result (#4363 still holds)
        dropAll: round.db.prepare('DELETE FROM price_signed WHERE round = ?'),
      };
    } catch { this.ends = null; this.certEnds = null; this.signedDb = null; }   // a stand-in store without SQL: the ends live in memory only
  }

  /** Sample k of a round as held: in memory, else from the database. */
  #held(roundHex, k) {
    const m = this.samples.get(roundHex);
    if (m && m.has(k)) return m.get(k);
    if (!this.ends) return null;
    let r = null; try { r = this.ends.get.get(roundHex, k); } catch { r = null; }
    if (!r) return null;
    let sigs = []; try { sigs = wellFormedSigs(JSON.parse(r.sigs)); } catch { sigs = []; }   // kanban #1770: a row written before it may hold junk
    const x = { k: Number(r.k), tick: Number(r.tick), priceCents: Number(r.cents), sigs };
    if (!this.samples.has(roundHex)) this.samples.set(roundHex, new Map());
    this.samples.get(roundHex).set(k, x);
    return x;
  }

  /**
   * This seat's own reading for the moment `ms`, or null. NEVER OLDER THAN ONE PERIOD (interim C): only a reading
   * whose price was current within EVERY (5 s) of `ms` counts - the nearest such - so no stale price is vouched for; a seat
   * without one signs nothing for that moment.
   */
  ownAt(ms) {
    this.#drain();
    const g = grid(ms);
    let best = null;
    for (const at of [g, g - EVERY, g + EVERY]) {
      const r = this.readings.get(at);
      if (!r) continue;
      const d = Math.abs(r.atMs - ms);
      if (d <= EVERY && (!best || d < best.d)) best = { d, cents: r.cents };
    }
    return best ? best.cents : null;
  }

  /**
   * This seat's own reading of the current 5 s moment. ONE READ A MOMENT (kanban #5155): the reading timer and the beat both ask for it; a
   * read already running for the same moment is shared, never sent twice to the venue.
   */
  read() {
    this.#drain();
    const at = grid(this.now());
    if (this.readings.has(at)) return Promise.resolve(this.readings.get(at).cents);
    if (this.readingNow && this.readingNow.at === at) return this.readingNow.p;
    // kanban #5170: with the reader thread up, its reading of this moment is waited for (never a second read of the venue)
    // a moment the thread already brought (kept or refused) is not waited for again: its period's end would hold the beat past the next mark
    if (this.thread && this.thread.seen.has(at)) return Promise.resolve(null);
    const p = (this.thread ? this.#threadReading(at) : this.#readNow()).finally(() => { if (this.readingNow && this.readingNow.p === p) this.readingNow = null; });
    this.readingNow = { at, p };
    return p;
  }

  async #readNow() {
    const now = this.now();
    const at = grid(now);
    if (this.readings.has(at)) return this.readings.get(at).cents;
    let got = null, failed = null;
    try { got = await this.readPrice({ timeoutMs: READ_FIRST_TIMEOUT_MS }); } catch (e) { got = null; failed = `the read failed: ${e && e.message ? e.message : e}`; }
    // ONE MORE TRY INSIDE THE SAME PERIOD (kanban #2780): measured 2026-11-15 on the test host, the seats' reads timed out together at the
    // wall clock's 5-minute marks (the host's CPU taken by other jobs for seconds) while the venue answered in 0.2 s; three seats of a committee
    // missing the same moment cost the round that sample. A failed read is asked once more while its period has room left (READ_RETRY_ROOM_MS)
    if (failed && this.now() < at + EVERY - READ_RETRY_ROOM_MS) {
      try { got = await this.readPrice({ timeoutMs: at + EVERY - this.now() }); failed = null; } catch (e) { got = null; failed = `the read failed: ${e && e.message ? e.message : e}`; }
    }
    return this.#take(at, now, got, failed);
  }

  /**
   * One read of the venue for the moment `at`, begun at `now` (this seat's clock): kept as the moment's reading, or counted and said why
   * not. The read itself is made here (#readNow) or on the reader thread (kanban #5170), which hands over the same three facts.
   */
  #take(at, now, got, failed) {
    if (this.readings.has(at)) return this.readings.get(at).cents;
    // a reader may answer cents (read now) or { cents, atMs } (the price's own time, the exchange ticker's last trade) - and, from the
    // exchange ticker, answerMs (the answer's own time) and the best bid and ask of the same answer
    const r = Number.isInteger(got) ? { cents: got, atMs: now } : got && Number.isInteger(got.cents) ? { cents: got.cents, atMs: Number(got.atMs),
      answerMs: Number.isFinite(Number(got.answerMs)) ? Number(got.answerMs) : null, bid: Number.isInteger(got.bid) ? got.bid : null, ask: Number.isInteger(got.ask) ? got.ask : null } : null;
    // THE READING (ruling #2781 (b), kanban #2780): the last trade when it is at most one period old; otherwise the mid of the best bid and
    // ask of the same answer, rounded to the cent ("trade" or "mid", so the mix is seen). No reading only when the venue gave no fresh answer:
    // the read failed, or the answer's own time is more than one period behind this seat's clock (a frozen venue - rule C's case - or a clock off)
    let c = null, src = null, behind = null;
    if (r && r.answerMs !== null && r.answerMs !== undefined) behind = now - r.answerMs;
    const fresh = behind === null || behind <= EVERY;
    if (r && r.cents > 0 && fresh) {
      if (Number.isFinite(r.atMs) && now - r.atMs <= EVERY) { c = r.cents; src = 'trade'; }
      else if (Number.isInteger(r.bid) && Number.isInteger(r.ask) && r.bid > 0 && r.ask >= r.bid && behind !== null) { c = Math.round((r.bid + r.ask) / 2); src = 'mid'; }
    }
    if (c !== null) {
      this.readings.set(at, { cents: c, atMs: src === 'trade' ? Math.min(r.atMs, now) : Math.min(r.answerMs, now), src });
      const n = this.readSources || (this.readSources = { trade: 0, mid: 0 }); n[src] += 1;
    }
    // WHY A MOMENT HAS NO READING, SAID (kanban #2780): every seat's read failed together for hours on 11-14 (no reading of its own, none heard,
    // no sample for any round) and nothing said why - the read dropped it silently. A failed or stale read is counted by its reason and logged
    // at most once a minute: the reason, how many moments since the last line, and the trade's age when the ticker was stale.
    else {
      const s1 = (ms) => `${Math.round(ms / 100) / 10} s`;
      this.#miss(at, now, failed || (!r ? 'the reader answered no price' : !(r.cents > 0) ? `the reader answered ${r.cents} cents`
        : !fresh ? `the venue's answer is ${s1(behind)} behind this seat's clock (a fresh answer is at most ${EVERY / 1000} s behind)`
        : !Number.isFinite(r.atMs) ? 'the reader answered no trade time'
        : `the last trade was ${s1(now - r.atMs)} old and the answer carried no bid and ask to read the mid of (a trade is at most ${EVERY / 1000} s old)`));
    }
    for (const k of [...this.readings.keys()].sort((a, b) => a - b).slice(0, Math.max(0, this.readings.size - 128))) this.readings.delete(k);
    return c;
  }

  /** `n` moments up to `at` without a reading, counted under `why` and logged at most once a minute (kanban #2780). */
  #miss(at, now, why, n = 1) {
    const m = this.readMisses || (this.readMisses = { n: 0, at: 0, why: null });
    m.n += n; m.why = why;
    if (now - m.at >= 60000) { this.log(`[prices] no reading at ${new Date(at).toISOString()}: ${why} (${m.n} moment(s) without one since the last line)`); m.n = 0; m.at = now; }
  }

  /**
   * THE READER THREAD (kanban #5170). Measured 12-18 on the live seats: 400-1300 "did not read every moment" lines an hour on every seat,
   * while the read itself failed for only 1-3 moments an hour. The reads had their own timer (#5155) but on the seat's one thread: a
   * tick that held the thread past the next 5 s mark (a seating tick "took 5027 ms") fired the reading timer only after it, at the next
   * moment, and the moment in between was never read and never counted. One missing moment refuses the tape of every round that starts in
   * the 64 moments after it. The venue is now read on a thread of its own, at every mark, whatever the seat's thread is doing; each read
   * comes back as (moment, when it was read, the venue's answer, why it failed) and is kept exactly as a read made here would have been.
   * The seat takes the readings off the channel synchronously (receiveMessageOnPort) whenever it needs one, so a busy loop delays nothing.
   */
  startThread({ makeWorker = null, readerUrl = null } = {}) {
    if (this.thread) return true;
    try {
      const { port1, port2 } = new MessageChannel();
      const workerData = { blwpPriceReader: true, port: port2, offsetMs: this.now() - Date.now(), ...(readerUrl ? { readerUrl: String(readerUrl) } : {}) };
      const w = makeWorker ? makeWorker(workerData, [port2]) : new Worker(new URL('./price-reader-thread.js', import.meta.url), { workerData, transferList: [port2] });
      const t = { w, port: port1, waiters: new Map(), last: null, seen: new Set() };
      port1.on('message', (msg) => this.#fromThread(msg));
      if (typeof port1.unref === 'function') port1.unref();
      if (w && typeof w.unref === 'function') w.unref();
      const down = (why) => {
        if (this.thread !== t) return;
        this.thread = null;
        this.log(`[prices] the reader thread stopped (${why}): reading on the seat's thread again`);
        for (const [, list] of t.waiters) for (const f of list) f(null);
        try { port1.close(); } catch { /* closed */ }
      };
      if (w && typeof w.on === 'function') { w.on('error', (e) => down(e && e.message ? e.message : String(e))); w.on('exit', (c) => down(`exit ${c}`)); }
      this.thread = t;
      return true;
    } catch (e) { this.log(`[prices] no reader thread (${e && e.message ? e.message : e}): reading on the seat's thread`); this.thread = null; return false; }
  }

  stopThread() {
    const t = this.thread; if (!t) return;
    this.thread = null;
    for (const [, list] of t.waiters) for (const f of list) f(null);
    try { t.port.close(); } catch { /* closed */ }
    try { if (t.w && typeof t.w.terminate === 'function') t.w.terminate(); } catch { /* gone */ }
  }

  /** Every reading the thread has handed over, taken now (synchronously). */
  #drain() {
    const t = this.thread; if (!t) return;
    for (let i = 0; i < 64; i++) { const m = receiveMessageOnPort(t.port); if (!m) break; this.#fromThread(m.message); }
  }

  #fromThread(msg) {
    const t = this.thread;
    if (!t || !msg || !Number.isFinite(msg.at) || !Number.isFinite(msg.now)) return;
    const at = msg.at;
    // a moment the thread itself skipped (it never should: its loop does nothing else) is counted, not lost silently
    if (t.last !== null && at > t.last + EVERY) this.#miss(at, msg.now, 'the reader thread read no venue at the moment(s) before it', (at - t.last) / EVERY - 1);
    if (t.last === null || at > t.last) t.last = at;
    const c = this.#take(at, msg.now, msg.got ?? null, msg.failed ? `the read failed: ${msg.failed}` : null);
    t.seen.add(at);
    if (t.seen.size > 128) for (const k of [...t.seen].sort((x, y) => x - y).slice(0, t.seen.size - 128)) t.seen.delete(k);
    const list = t.waiters.get(at);
    if (list) { t.waiters.delete(at); for (const f of list) f(c); }
  }

  /** The thread's reading of the moment `at`, waited for until its period is over (null when it brought none). */
  #threadReading(at) {
    const t = this.thread;
    return new Promise((resolve) => {
      let done = false;
      const f = (c) => { if (done) return; done = true; clearTimeout(timer); resolve(c); };
      const timer = setTimeout(() => { const l = t.waiters.get(at); if (l) { const i = l.indexOf(f); if (i >= 0) l.splice(i, 1); if (!l.length) t.waiters.delete(at); } this.#drain(); f(this.readings.has(at) ? this.readings.get(at).cents : null); }, Math.max(0, at + EVERY - this.now()));
      if (timer && typeof timer.unref === 'function') timer.unref();
      if (!t.waiters.has(at)) t.waiters.set(at, []);
      t.waiters.get(at).push(f);
    });
  }

  #within(price, own) { return Number.isInteger(price) && Number.isInteger(own) && own > 0 && Math.abs(price - own) <= own * this.tolerance; }
  /**
   * A ROUND'S SAMPLE CLOCK (kanban #5126, the owner: "warum kein BTC-Preis"): a game round's samples run from its start_time to its
   * last tick (closeSampleK). A market on a period (BTC Up or Down 15m: `marketWindow(contract)` names its window, attested.js
   * marketWindowOf) has no run: its samples are the price over its window - sample k is read at window start + k x 5 s, k 0 the price to
   * beat at the window's start, the last (period / 5 s) at its end - and it takes no tape. Its outcome stays the attestors' (no result
   * is made from these samples): they are what the page shows, from the round's own seats.
   */
  #clock(contract) {
    let w = null; try { w = this.marketWindow(contract); } catch { w = null; }
    if (w && w.startMs !== undefined && w.periodMs !== undefined)
      return { startMs: Number(w.startMs) + EVERY, closeK: Math.floor(Number(w.periodMs) / EVERY), tape: false, market: true };
    return { startMs: Number(contract.startTimeMs), closeK: closeSampleK(Number(contract.blockTicks)), tape: true, market: false };
  }
  #contract(roundIdBytes) {
    const row = this.round.get(roundIdBytes);
    if (!row) return refuse('this seat holds no such round', 404);
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    if (!this.priceRound(contract)) return refuse('that round does not play against the price feed');
    // a committee too small for the network's rule (a one-seat test round) needs every seat
    let needed; try { needed = receiptsNeeded(contract.gameVerifySlots); } catch { needed = contract.nodes.length; }
    this.#reseated(toHex(roundIdBytes), contract.nodes.map(toHex));
    // `grows`: the round runs spec ruling #5228 (missing readings sent back, a strictly growing set countersigned, the largest set stands) -
    // 42 and on only; a round of 39 keeps ONE signed set per tick, exactly as a 1.9 seat (kanban #5246, review of F6 finding 2)
    return { ok: true, contract, needed, committee: contract.nodes, median: mediansPrices(contract), certified: certifiesPrices(contract),
      grows: runsHeldFixes(contract.protocolVersion) };
  }
  /**
   * ONLY THE COMMITTEE'S OWN READINGS COUNT, ALSO AFTER IT CHANGED (kanban #6655): a round's certified seating can replace the draw's first seats
   * after the first readings came in. The reading of a seat that left stayed held, so this seat built sets of 8 readings for 7 seats ("invalid
   * certified sample readings") and refused every set without it, for the whole round. Such readings are set aside when the committee changes, and
   * taken back should their key return.
   */
  #reseated(rh, keys) {
    const key = [...keys].sort().join();
    const had = this.committees.get(rh);
    if (had && had.key === key) return;
    const now = { key, aside: [] };
    this.committees.set(rh, now);
    if (!had) return;
    const slots = new Map([...(this.heard.get(rh) || []), ['tape', this.#tapeHeard(rh)]]);
    for (const [slot, byKey] of slots) {
      for (const [k, list] of [...byKey]) if (!keys.includes(k)) { now.aside.push([slot, k, list]); byKey.delete(k); }
      this.built.delete(`${rh}:${slot}`);
    }
    for (const x of had.aside) {
      const [slot, k, list] = x, byKey = slots.get(slot);
      if (!keys.includes(k)) now.aside.push(x);
      else if (byKey && !byKey.has(k)) byKey.set(k, list);
    }
  }
  #sign(id) { return { key: toHex(this.round.identity.pubkey || this.round.pubkey), signature: toHex(schnorr.sign(id, this.round.identity.secret)) }; }

  /**
   * POST /price-sign: { round, kind: 'sample', k, priceCents, leaderSig } or { round, kind: 'tape', prices, leaderSig } - this seat's
   * signature, or why not. Only an ask the moment's LEADER signed (kanban #1181): sample k's leader is the round's seat k mod n, the
   * tape's its seat 0, and `leaderSig` is the leader's own BIP340 signature of the sample's (tape's) id. The leader signs its own
   * sample itself (leadSample), never at this door: a stranger's ask first would pin the leader to his price.
   */
  sign(body) { return this.#signAsk(body, { leading: false }); }
  /** What this seat signed for (round, slot): from memory, else from its database. */
  #signedOf(roundHex, slot) {
    const key = `${roundHex}:${slot}`;
    if (this.signed.has(key)) return this.signed.get(key);
    if (!this.signedDb) return null;
    let r = null; try { r = this.signedDb.get.get(roundHex, String(slot)); } catch { r = null; }
    if (!r) return null;
    const v = slot === 'tape' || slot === 'result5' || String(slot).startsWith('cert:') ? r.value : Number(r.value);   // the round's one result and certified sample ids are kept as strings (kanban #1375, #3864)
    this.signed.set(key, v);
    return v;
  }
  /** One 'sign' step, kept in the database (compare-and-set: a row there with another value refuses) before the signature is made. */
  #stepSign(roundHex, slot, value) {
    const had = this.#signedOf(roundHex, slot);
    const s = legacySampleStep({ signed: had, held: null }, { kind: 'sign', value });
    if (!s.ok || s.again) return s;
    if (this.signedDb) {
      let ch = 0; try { ch = this.signedDb.put.run(roundHex, String(slot), String(value)).changes; } catch { ch = 0; }
      if (ch !== 1) { this.signed.delete(`${roundHex}:${slot}`); const now = this.#signedOf(roundHex, slot); if (String(now) !== String(value)) return { ok: false, why: 'this seat signed another value for that moment' }; }
    }
    this.signed.set(`${roundHex}:${slot}`, value);
    return s;
  }
  /**
   * THE CERTIFIED SAMPLES THIS SEAT SIGNED FOR (round, k), A CHAIN OF STRICTLY GROWING SETS (spec ruling #5228, audit #5152 F6): slot cert:k keeps
   * the first id (as before); slot cert:k:set<size> keeps { id, set: ["key:cents", ...] } per size - sizes differ along a growing chain. The
   * largest is answered: { id, set (a Set, or null for a first id signed before the chain was kept), size }, or null.
   */
  #certChain(rh, k, n) {
    for (let size = n; size >= 1; size--) {
      const v = this.#signedOf(rh, `cert:${k}:set${size}`);
      if (v) { try { const j = JSON.parse(v); return { id: j.id, set: new Set(j.set), size }; } catch { /* a row not ours */ } }
    }
    const first = this.#signedOf(rh, `cert:${k}`);
    return first ? { id: String(first), set: null, size: null } : null;
  }
  /**
   * ONE SIGNED SET PER TICK, OR A CHAIN OF STRICTLY GROWING SETS (spec ruling #5228 point 2): this seat signs `idHex` (the set `readings`) for
   * (round, k) when it signed nothing for it, the same set again, or a STRICT SUPERSET of the largest set it signed (every reading of that set in
   * this one, at least one more). Written before the signature leaves (kanban #1181). { ok, why }.
   */
  #stepSignCert(rh, k, idHex, readings, n, grows = true) {
    // a round below 42 (39): one signed set per tick, the slot cert:k alone, as before #5228 (kanban #5246)
    if (!grows) {
      const st = this.#stepSign(rh, `cert:${k}`, idHex);
      return st.ok ? st : { ok: false, why: 'this seat already signed another certified sample for that tick' };
    }
    const mine = readings.map((r) => `${r.key}:${r.priceCents}`);
    const top = this.#certChain(rh, k, n);
    const keep = () => {
      const st = this.#stepSign(rh, `cert:${k}:set${mine.length}`, JSON.stringify({ id: idHex, set: [...mine].sort() }));
      if (!st.ok) return st;
      return top ? { ok: true } : this.#stepSign(rh, `cert:${k}`, idHex);
    };
    if (!top) return keep();
    if (top.id === idHex) return { ok: true, again: true };
    if (!top.set) return { ok: false, why: 'this seat already signed another certified sample for that tick' };
    const sup = mine.length > top.set.size && [...top.set].every((x) => mine.includes(x));
    if (!sup) return { ok: false, why: 'this seat already signed another certified sample for that tick, and this one does not hold all of its readings and more' };
    return keep();
  }
  #signAsk(body, { leading }) {
    const rid = typeof body.round === 'string' && /^[0-9a-f]{64}$/.test(body.round) ? fromHex(body.round) : null;
    if (!rid) return refuse('a price ask names its round (64 hex)', 400);
    const c = this.#contract(rid); if (!c.ok) return c;
    if (c.median) return refuse(NO_PROPOSAL);
    const clock = this.#clock(c.contract), start = clock.startMs;
    const me = toHex(this.round.identity.pubkey || this.round.pubkey);
    // THE LEADER'S OWN SIGNATURE ON THE ASK (kanban #1181): checked before anything is signed or written
    const leaderOk = (leader, id) => {
      if (leading) return toHex(leader) === me ? null : refuse('this seat does not lead that moment');
      if (toHex(leader) === me) return refuse('this seat leads that moment: it signs its own reading when it leads, never an ask');
      const sig = typeof body.leaderSig === 'string' && /^[0-9a-f]{128}$/.test(body.leaderSig) ? fromHex(body.leaderSig) : null;
      if (!sig) return refuse('a price ask carries its leader\'s signature (leaderSig, 128 hex)', 400);
      return verify(sig, id, leader) ? null : refuse('that ask is not signed by the leader of its moment', 403);
    };
    if (body.kind === 'tape') {
      if (!clock.tape) return refuse('a market on a period takes no tape');
      if (!Array.isArray(body.prices) || body.prices.length !== PRICE_TAPE_LENGTH) return refuse(`a tape is ${PRICE_TAPE_LENGTH} prices`, 400);
      if (this.now() < start - EVERY - 1000 || this.now() > start + SIGN_SLACK_MS * 4) return refuse('a round\'s tape is signed at its start');
      let held = 0;
      const owns = [];
      for (let i = 0; i < PRICE_TAPE_LENGTH; i++) {
        const own = this.ownAt(start - (PRICE_TAPE_LENGTH - i) * EVERY);
        owns.push(own);
        if (own === null) continue;
        held++;
        if (!this.#within(body.prices[i], own)) return refuse(`price ${i} of the tape is not what this seat read (${own} cents)`);
      }
      if (held < PRICE_TAPE_LENGTH / 2) return refuse(`this seat read ${held} of the tape's moments, too few to vouch for it`);
      // NO MOMENT SIGNED BLIND (kanban #2932, feedback #247): a moment this seat did not read was signed whatever it said, so the leader chose
      // up to half the tape. An unread moment must lie within the readings this seat holds on either side of it (the nearest before and
      // after, widened by the tolerance): a gap is bridged by what the price did around it, never by the leader's choice.
      for (let i = 0; i < PRICE_TAPE_LENGTH; i++) {
        if (owns[i] !== null) continue;
        let a = null, b = null;
        for (let j = i - 1; j >= 0 && a === null; j--) a = owns[j];
        for (let j = i + 1; j < PRICE_TAPE_LENGTH && b === null; j++) b = owns[j];
        const ends = [a, b].filter((x) => x !== null);
        const lo = Math.min(...ends), hi = Math.max(...ends), p = body.prices[i];
        if (!Number.isInteger(p) || p < lo - lo * this.tolerance || p > hi + hi * this.tolerance)
          return refuse(`price ${i} of the tape is a moment this seat did not read, and it is not within the readings around it (${lo}-${hi} cents)`);
      }
      let id; try { id = priceTapeId({ roundId: rid, tick: 0, prices: body.prices }); } catch (e) { return refuse(e.message, 400); }
      const lead = leaderOk(c.contract.nodes[0], id); if (lead) return lead;
      const st = this.#stepSign(body.round, 'tape', toHex(id));
      if (!st.ok) return refuse('this seat signed another tape for that round');
      return { ok: true, ...this.#sign(id) };
    }
    const k = Number(body.k);
    if (!Number.isInteger(k) || k < 0 || (clock.market && k > clock.closeK)) return refuse('a sample names its k (0, 1, ... every 5 s of round time)', 400);
    if (!Number.isInteger(body.priceCents) || body.priceCents <= 0) return refuse('a sample names its price in whole cents', 400);
    const sid = priceSampleId({ roundId: rid, tick: sampleTick(k), priceCents: body.priceCents });
    const lead = leaderOk(c.contract.nodes[k % c.contract.nodes.length], sid); if (lead) return lead;
    const at = readingMoment(start, k);
    if (this.now() < at - 1000 || this.now() > at + SIGN_SLACK_MS) return refuse(`sample ${k} reads the price of ${new Date(at).toISOString()}, not now`);
    const own = this.ownAt(at);
    if (own === null) return refuse('this seat has no reading of its own for that moment');
    if (!this.#within(body.priceCents, own)) return refuse(`${body.priceCents} cents is not within ${this.tolerance * 100} % of this seat's reading, ${own}`);
    const st = this.#stepSign(body.round, k, body.priceCents);
    if (!st.ok) return refuse('this seat signed another price for that sample');
    return { ok: true, ...this.#sign(sid) };
  }

  /** POST /price-attested: an attested sample or tape - kept once it stands with the round's committee. */
  hold(body) {
    const rid = typeof body.round === 'string' && /^[0-9a-f]{64}$/.test(body.round) ? fromHex(body.round) : null;
    if (!rid) return refuse('an attested price names its round (64 hex)', 400);
    const c = this.#contract(rid); if (!c.ok) return c;
    if (c.median) return refuse(NO_PROPOSAL);
    if (body.kind === 'tape') {
      const t = { roundId: rid, tick: 0, prices: body.prices };
      let id; try { id = priceTapeId(t); } catch (e) { return refuse(e.message, 400); }
      // kanban #1958 / #1997: the threshold is checked on the signatures in the shape this seat keeps (64-hex key, 128-hex signature), and the kept
      // ones that verify must reach it - a body whose keys count elsewhere but not in that shape is refused, never kept empty
      // kanban #2679: the tape held already is taken again before any signature is checked (as a held sample, #2278)
      const had0 = this.tapes.get(body.round);
      if (had0 && toHex(priceTapeId({ roundId: rid, tick: 0, prices: had0.prices })) === toHex(id)) return { ok: true };
      const shaped = (Array.isArray(body.sigs) ? body.sigs : []).map(sigShape).filter(Boolean);
      const { s, kept } = standsCounted({ id, sigs: shaped, committee: c.committee, threshold: c.needed });
      if (!s.ok) return refuse(`that tape does not stand: ${s.why}`);
      if (kept.length < c.needed) return refuse(`that tape does not stand: ${kept.length} of the committee signed it, ${c.needed} are needed`);
      // THE FIRST TAPE THAT STANDS IS KEPT (kanban #1181): another is refused, the same is taken again
      const had = this.tapes.get(body.round);
      const step = legacySampleStep({ signed: null, held: had ? toHex(priceTapeId({ roundId: rid, tick: 0, prices: had.prices })) : null }, { kind: 'hold', value: toHex(id) });
      if (!step.ok) return refuse(step.why);
      if (!step.again) this.tapes.set(body.round, { tick: 0, prices: body.prices, sigs: kept });   // kanban #1770
      return { ok: true };
    }
    const k = Number(body.k);
    const sample = { roundId: rid, tick: sampleTick(k), priceCents: body.priceCents };
    let id; try { id = priceSampleId(sample); } catch (e) { return refuse(e.message, 400); }
    // kanban #1958 / #1997: the threshold is checked on the signatures in the shape this seat keeps (64-hex key, 128-hex signature), and the kept
    // ones that verify must reach it - a body whose keys count elsewhere but not in that shape is refused, never kept empty
    const shaped = (Array.isArray(body.sigs) ? body.sigs : []).map(sigShape).filter(Boolean);
    const { s, kept: sigs } = standsCounted({ id, sigs: shaped, committee: c.committee, threshold: c.needed });   // kanban #1770, #2679: only the signatures that counted
    if (!s.ok) return refuse(`that sample does not stand: ${s.why}`);
    if (sigs.length < c.needed) return refuse(`that sample does not stand: ${sigs.length} of the committee signed it, ${c.needed} are needed`);
    // THE FIRST SAMPLE THAT STANDS IS KEPT, per (round, k) (kanban #1181): in memory, and an end in the database first-wins
    const had = this.#held(body.round, k);
    const step = legacySampleStep({ signed: null, held: had ? had.priceCents : null }, { kind: 'hold', value: body.priceCents });
    if (!step.ok) return refuse(step.why);
    if (step.again) return { ok: true };
    if (this.ends && (k === 0 || k === this.#clock(c.contract).closeK)) {
      let ch = 1; try { ch = this.ends.putFirst.run(body.round, k, sample.tick, body.priceCents, JSON.stringify(sigs)).changes; } catch { ch = 1; /* kept in memory */ }
      if (ch !== 1) return refuse('another attested value of that moment is held here: the first stands');
    }
    if (!this.samples.has(body.round)) this.samples.set(body.round, new Map());
    this.samples.get(body.round).set(k, { k, tick: sample.tick, priceCents: body.priceCents, sigs });
    return { ok: true };
  }

  /** The ends this seat lacks, from the committee's seats: each kept only once it stands (hold). */
  async #fetchEnds(roundIdBytes, ks) {
    const rh = toHex(roundIdBytes);
    for (const base of this.peersFor(roundIdBytes)) {
      const missing = ks.filter((k) => !this.#held(rh, k));
      if (!missing.length) return;
      try {
        const r = await this.fetcher(`${String(base).replace(/(?<!\/)\/+$/, '')}/price-samples?round=${rh}&ks=${missing.join(',')}`, { signal: AbortSignal.timeout(10000) });
        if (!r.ok) continue;
        // ONE PEER'S ANSWER IS BOUNDED (kanban #2170, #1730 / #1729 variant): at most FETCH_READINGS_MAX_BYTES of it is read, and each
        // missing k is checked at most once per answer (never again once held) - an answer repeating one sample N times costs one
        // hold() per missing k (n x n verifies at most), not one a copy. A wrong first copy leaves that k to the next seat.
        const declared = Number(r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-length') : NaN);
        if (declared > FETCH_READINGS_MAX_BYTES) continue;
        const j = await cappedJson(r, FETCH_READINGS_MAX_BYTES);
        const tried = new Set();
        for (const x of (j && Array.isArray(j.samples) ? j.samples : [])) {
          const k = Number(x && x.k);
          if (!missing.includes(k) || tried.has(k) || this.#held(rh, k)) continue;
          tried.add(k);
          this.hold({ round: rh, kind: 'sample', k, priceCents: x.priceCents, sigs: x.sigs });
        }
      } catch { /* the next seat */ }
    }
  }

  /**
   * GET /round-result?round=: WHO WON THE ROUND (§13 RoundResult) - once its run has ended, the result this seat
   * makes from the round's two ends: sample 0 is the open, the closing sample (closeSampleK) the close. A seat that lacks one
   * asks the committee for it; without both it signs nothing, so no seat signs an open or close of its own choosing. Signed with
   * its node key; a client takes it when the committee's threshold signed the same result (round-result.js roundResultStands).
   */
  async result(roundHex) {
    const rid = typeof roundHex === 'string' && /^[0-9a-f]{64}$/.test(roundHex) ? fromHex(roundHex) : null;
    if (!rid) return refuse('GET /round-result?round=<id, 64 hex>', 400);
    const c = this.#contract(rid); if (!c.ok) return c;
    if (this.#clock(c.contract).market) return refuse('a market\'s outcome is attested: no result is made from its price samples');
    const endTick = Number(c.contract.blockTicks);
    const endMs = Number(c.contract.startTimeMs) + Number(msForTicks(BigInt(endTick)).ms);
    if (this.now() < endMs) return refuse(`the round runs until ${new Date(endMs).toISOString()}: its result is made at its end`);
    const kClose = closeSampleK(endTick);
    if (c.median) return this.#result5(rid, roundHex, c, endTick, kClose);
    // THE ENDS ARE ASKED FOR AT MOST ONCE PER ASK_ENDS_EVERY_MS, AND ONE ASK IS SHARED (kanban #2395, #1489 a44 refute 57, #2170 /
    // #1730 variant): GET /round-result is public, and a stranger reloading it (one after another or 40 at once) made the seat ask the
    // committee again on every call - and redo a lying peer's junk verifies each time. As #result5 does, the ask is marked before the
    // await, and calls that arrive while it runs await the same ask instead of starting their own.
    if (!this.#held(roundHex, 0) || !this.#held(roundHex, kClose)) {
      let asking = this.endsInFlight.get(roundHex);
      if (!asking && !(this.now() - (this.endsAsked.get(roundHex) ?? -Infinity) < ASK_ENDS_EVERY_MS)) {
        this.endsAsked.set(roundHex, this.now());
        asking = this.#fetchEnds(rid, [0, kClose]).finally(() => this.endsInFlight.delete(roundHex));
        this.endsInFlight.set(roundHex, asking);
      }
      if (asking) await asking;
    }
    const open = this.#held(roundHex, 0), close = this.#held(roundHex, kClose);
    if (!open || !close) return refuse(`no attested ${!open ? 'opening sample (k 0)' : `closing sample (k ${kClose})`} of the round is held here or by its committee`);
    const got = roundResultFrom({ roundId: rid, samples: [open, close], endTick });
    if (!got.ok) return refuse(got.why);
    const x = got.result;
    return { ok: true, round: roundHex, openCents: x.openCents, closeCents: x.closeCents, front: frontName(x.front), samples: got.samples,
      openTick: got.openTick, closeTick: got.closeTick, committee: c.committee.map(toHex), needed: c.needed, ...this.#sign(roundResultId(x)) };
  }

  /** GET /price-samples?round=&since=<tick>: the attested samples this seat holds for a round, and its tape; `ks` only those samples. */
  list(roundHex, sinceTick = 0, ks = null) {
    const c5 = this.#median(roundHex);
    if (c5) return this.#list5(roundHex, c5, sinceTick, ks);
    if (Array.isArray(ks)) return { round: roundHex, samples: ks.map((k) => this.#held(roundHex, k)).filter(Boolean), tape: null };
    const m = this.samples.get(roundHex);
    return { round: roundHex, samples: m ? [...m.values()].filter((x) => x.tick >= sinceTick).sort((a, b) => a.tick - b.tick) : [],
      tape: this.tapes.get(roundHex) || null };
  }

  async #ask(roundIdBytes, body) {
    const sigs = [];
    await Promise.all(this.peersFor(roundIdBytes).map(async (base) => {
      try {
        const r = await this.fetcher(`${String(base).replace(/(?<!\/)\/+$/, '')}/price-sign`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
        // kanban #1770: only a 64-hex key with a 128-hex signature is taken; junk is neither counted nor handed out
        // kanban #2458: the answer is one key and one signature - read up to 16 KiB, past it that seat counts nothing
        if (r.ok) { const j = await cappedJson(r, 16 * 1024); const x = sigShape(j); if (x) sigs.push(x); }
      } catch { /* that seat counts nothing */ }
    }));
    return sigs;
  }
  async #handOut(roundIdBytes, body) {
    await Promise.all(this.peersFor(roundIdBytes).map((base) => this.fetcher(`${String(base).replace(/(?<!\/)\/+$/, '')}/price-attested`,
      { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(5000) }).catch(() => null)));
  }

  /** Lead sample k of a round (this seat is its leader): this seat's reading, the others' signatures, kept and handed out. */
  async leadSample(roundIdBytes, k) {
    const rh = toHex(roundIdBytes);
    const c = this.#contract(roundIdBytes); if (!c.ok) return c;
    const at = readingMoment(this.#clock(c.contract).startMs, k);
    const priceCents = this.ownAt(at);
    if (priceCents === null) return refuse('this seat has no reading for that moment');
    const own = this.#signAsk({ round: rh, kind: 'sample', k, priceCents }, { leading: true }); if (!own.ok) return own;
    const sigs = [{ key: own.key, signature: own.signature }, ...await this.#ask(roundIdBytes, { round: rh, kind: 'sample', k, priceCents, leaderSig: own.signature })];
    const held = this.hold({ round: rh, kind: 'sample', k, priceCents, sigs });
    if (!held.ok) return held;
    // kanban #1770: what is handed out is what this seat kept - the signatures that counted, never a peer's junk
    await this.#handOut(roundIdBytes, { round: rh, kind: 'sample', k, priceCents, sigs: (this.#held(rh, k) || { sigs }).sigs });
    return { ok: true, k, priceCents, signed: sigs.length };
  }

  async leadTape(roundIdBytes) {
    const rh = toHex(roundIdBytes);
    const c = this.#contract(roundIdBytes); if (!c.ok) return c;
    if (!this.#clock(c.contract).tape) return refuse('a market on a period takes no tape');
    const start = Number(c.contract.startTimeMs);
    const prices = [];
    for (let i = 0; i < PRICE_TAPE_LENGTH; i++) prices.push(this.ownAt(start - (PRICE_TAPE_LENGTH - i) * EVERY));
    // A MOMENT THIS SEAT DID NOT READ STAYS UNREAD (interim C): it is not filled with an older price - the tape goes
    // out only when this seat read every moment; the other seats vouch for the moments they read (sign: at least half)
    if (prices.some((p) => p === null)) return refuse('this seat did not read every moment before the start, and fills none with an older price');
    const own = this.#signAsk({ round: rh, kind: 'tape', prices }, { leading: true }); if (!own.ok) return own;
    const sigs = [{ key: own.key, signature: own.signature }, ...await this.#ask(roundIdBytes, { round: rh, kind: 'tape', prices, leaderSig: own.signature })];
    const held = this.hold({ round: rh, kind: 'tape', prices, sigs });
    if (!held.ok) return held;
    await this.#handOut(roundIdBytes, { round: rh, kind: 'tape', prices, sigs: (this.tapes.get(rh) || { sigs }).sigs });   // kanban #1770
    return { ok: true, signed: sigs.length };
  }

  /**
   * THE OPEN PRICE ROUNDS, EACH CONTRACT DECODED ONCE (2026-10-15: "Do everything you can to lower the load"; profiled on
   * a testnet4 seat: the beat was 13.8 % of its main thread - every 5 s it read every open round's contract out of the store and
   * decoded it twice, the 8 s grids' thousands of rounds, to find the few that play against the price). Whether a round plays against the price never
   * changes: the open ids are read (no contract), a round seen for the first time is decoded once and remembered as a price round
   * or not (its contract itself is the store's kept one, which a v2 seat write-in replaces - kanban #2780), and a round no longer open is forgotten. And the list itself is read again only once a round opened, closed or had its
   * contract changed (round.openSeq; kanban #576, profiled 2026-10-21 23:1xZ on a test host seat: reading the ~4,560 open ids every
   * beat was 6.7 % of its main thread, a fifth of its busy time, while the open set had not moved).
   */
  #openPriceRounds() {
    if (!this.kept) this.kept = new Map();       // round hex -> its contract when a price round, else null
    const seq = this.round.openSeq;
    if (seq !== undefined && this.keptSeq === seq && this.keptOut) return this.keptOut;
    // THE STORE'S OWN KEPT OPEN LIST AND DECODED CONTRACTS where it has them (kanban #742): the same id objects and their hex, and no
    // contract decoded a second time beside the one the store keeps
    const shared = typeof this.round.openHeld === 'function' && typeof this.round.contractOf === 'function';
    const ids = shared ? this.round.openHeld() : typeof this.round.openRoundIds === 'function' ? this.round.openRoundIds() : this.round.openRounds().map((r) => r.roundId);
    const open = new Set();
    const out = [];
    for (const id of ids) {
      const rh = shared ? this.round.hexOf(id) : toHex(id);
      open.add(rh);
      if (!this.kept.has(rh)) {
        let contract = null;
        try { if (shared) contract = this.round.contractOf(id); else { const row = this.round.get(id); if (row) contract = decodeRoundContract(new Uint8Array(row.contract)); } } catch { contract = null; }
        this.kept.set(rh, contract && this.priceRound(contract) ? contract : null);
      }
      // THE CONTRACT AS THE STORE HOLDS IT NOW (kanban #2780, live 2026-11-15): a v2 round's `nodes` are written in by seatDrawFree - the draw's
      // first seats, then the certified seated set - and the store lets go of its decoded copy then (and bumps openSeq). This list kept its own
      // first copy for the round's life, so after a reseat the beat signed readings for rounds this seat had left ("a reading is signed by a key
      // of the round's committee", refused at its own door) and read nothing for the rounds it was seated into: every seat's own readings fell
      // to 0 within hours, the feed with them, until a restart. Which rounds play against the price is kept; the contract is the store's.
      let c = this.kept.get(rh);
      if (c && shared) { try { c = this.round.contractOf(id) || null; } catch { c = null; } }
      if (c) out.push({ roundId: id, contract: c });
    }
    for (const rh of this.kept.keys()) if (!open.has(rh)) this.kept.delete(rh);
    this.keptSeq = seq; this.keptOut = out;
    return out;
  }

  /** A game hosted after the start (kanban #7586): which open rounds play against the price is asked again. */
  forgetGames() { this.kept = null; this.keptOut = null; }

  /** One beat of the timer (every 5 s): read the feed; lead the samples (and the tape) this seat leads in its open price rounds. */
  async beat({ signal = null } = {}) {   // `signal`: this beat is given up (kanban #7011) - its posts are let go, it leads no further certificate
    await this.read();
    if (signal?.aborted) return [];   // given up, or the feed stopped, while the price was read: nothing is signed (#7011)
    const now = this.now();
    const out = [], fives = [];
    for (const r of this.#openPriceRounds()) {
      if (signal?.aborted) break;
      const contract = r.contract;
      const clock = this.#clock(contract), start = clock.startMs;
      if (now < start - EVERY) continue;   // the tape and sample 0 go out a period before the start
      const rh = toHex(r.roundId);
      const n = contract.nodes.length;
      const me = toHex(this.round.identity.pubkey || this.round.pubkey);
      // protocol 5: every round's readings at once (kanban #2780: one after another, the posts of many rounds made the beat run past its mark)
      if (mediansPrices(contract)) { fives.push(this.#beat5(r.roundId, contract, now, me, signal).catch((e) => [['error', refuse(e.message)]])); continue; }
      if (clock.tape && !this.tapes.has(rh) && toHex(contract.nodes[0]) === me) out.push(['tape', await this.leadTape(r.roundId).catch((e) => refuse(e.message))]);
      const k = Math.floor((now - start) / EVERY) + 1;   // the next sample: one period ahead of its tick
      if (clock.market && k > clock.closeK) continue;
      const m = this.samples.get(rh);
      if (!(m && m.has(k)) && toHex(contract.nodes[k % n]) === me) out.push([k, await this.leadSample(r.roundId, k).catch((e) => refuse(e.message))]);
    }
    for (const got of await Promise.all(fives)) out.push(...got);
    return out;
  }

  /**
   * WHEN A ROUND IS FINISHED FOR THE FEED (kanban #742: every seat's heap reached 1,024 MB about hourly - the per-round maps
   * here kept every price round's samples, readings and signatures forever). Closed on this seat, past its end, and past its
   * objection window after both: max(closed, end) + W, as transcript-prune.js counts a round's close and its window
   * (end: first-mark.js roundEndMs, the end the close sweep closes it at; W: the contract's objectionWindowMs). By then no run
   * plays (a closed round takes no entry and beat leads nothing in it), no sample or reading can be signed (each only within
   * SIGN_SLACK_MS of a moment before the end), and what is still read of it - GET /round-result and GET /price-samples?ks= of
   * its two ends, asked by clients, markets and seats short of an end - comes from the database (price_ends), which #held and
   * #heardAt read back. A round no longer held at all is finished too: every read of it refuses.
   */
  #finished(rh, now) {
    let row;
    try { row = this.round.get(fromHex(rh)); } catch { return false; }
    if (!row) return true;
    if (row.state !== CLOSED || row.closed_ms === null || row.closed_ms === undefined) return false;
    let contract; try { contract = decodeRoundContract(new Uint8Array(row.contract)); } catch { return false; }
    let end = 0; try { end = Number(roundEndMs(contract)); } catch { end = 0; }
    const w = contract.objectionWindowMs !== undefined ? Number(contract.objectionWindowMs) : OBJECTION_WINDOW_MS;
    return now >= Math.max(Number(row.closed_ms), end) + w;
  }

  /** The sizes held now: per map, the rounds in it (and the entries inside, for the maps of maps). */
  heldSizes() {
    const inner = (m) => { let n = 0; for (const x of m.values()) n += x.size; return n; };
    return { samples: this.samples.size, sampleEntries: inner(this.samples), tapes: this.tapes.size, signed: this.signed.size,
      heard: this.heard.size, heardSamples: inner(this.heard), heardTapes: this.heardTapes.size, mine: this.mine.size,
      built: this.built.size, certified: this.certified.size, certifiedSamples: inner(this.certified), certifiedTapes: this.certifiedTapes.size,
      endsAsked: this.endsAsked.size };
  }

  /**
   * LET GO OF THE FINISHED ROUNDS (kanban #742): every entry of a round past #finished leaves every per-round map - samples,
   * tapes, signed, heard, heardTapes, mine, built, certified, certifiedTapes, endsAsked. Without a database the ends live in memory only, so nothing is let
   * go of. A read after that (an end asked again) is answered from the database and held again until the next tidy. Logs the
   * sizes at most every HELD_LOG_EVERY_MS. Answers the rounds let go of.
   */
  // the per-round maps of the results (kanban #1375, #1693 / #1759 / #1804), made only once a result is asked of
  #resultMaps() { return [this.firstResultAsk, this.peerResults, this.resultSigs, this.endsSeq, this.endsSeen, this.mine5].filter(Boolean); }
  tidy() {
    const now = this.now();
    const gone = new Set();
    if (this.ends) {
      const rounds = new Set();
      for (const m of [this.samples, this.tapes, this.heard, this.heardTapes, this.certified, this.certifiedTapes, this.certOld, this.players, this.committees, this.endsAsked, ...this.#resultMaps()]) for (const rh of m.keys()) rounds.add(rh);
      for (const m of [this.signed, this.mine, this.built, this.certAsks]) for (const key of m.keys()) rounds.add(key.slice(0, 64));
      for (const rh of rounds) if (this.#finished(rh, now)) gone.add(rh);
      for (const m of [this.samples, this.tapes, this.heard, this.heardTapes, this.certified, this.certifiedTapes, this.certOld, this.players, this.committees, this.endsAsked, ...this.#resultMaps()]) for (const rh of gone) m.delete(rh);
      if (gone.size) for (const m of [this.signed, this.mine, this.built, this.certAsks]) for (const key of m.keys()) if (gone.has(key.slice(0, 64))) m.delete(key);
      // a finished round signs nothing more: its signed rows go too (kanban #1181)
      if (gone.size && this.signedDb) for (const rh of gone) { try { this.signedDb.drop.run(rh); } catch { /* kept */ } }
      // THE ENDS OF A ROUND THE SEAT NO LONGER HOLDS GO TOO (kanban #4290, audit #4138 q93-longrun-attest-1): price_ends kept both ends of every
      // price round for the seat's whole life, after the unused-round prune had dropped the round itself. A round the store no longer answers
      // loses its ends; once an hour the rows of every round no longer held are swept (a round let go of from memory while still held, pruned later)
      const notHeld = (rh) => { try { return !this.round.get(fromHex(rh)); } catch { return false; } };
      const dropRound = (rh) => { this.ends.drop.run(rh); if (this.signedDb) this.signedDb.dropAll.run(rh); if (this.certEnds) this.certEnds.drop.run(rh); };   // kanban #4833; certified ends #5109
      for (const rh of gone) if (notHeld(rh)) { try { dropRound(rh); } catch { /* kept */ } }
      if (this.endsSweptAt === undefined || now - this.endsSweptAt >= 3600000) {
        this.endsSweptAt = now;
        // kanban #4816: every page of rounds, up to 64 pages (262144 rounds) an hour; a longer table goes on from the cursor next hour
        try {
          let after = this.endsSweepCursor || '';
          for (let page = 0; page < 64; page++) {
            const rows = this.ends.rounds.all(after);
            for (const { round: rh } of rows) if (/^[0-9a-f]{64}$/.test(rh) && notHeld(rh)) dropRound(rh);
            if (rows.length < 4096) { after = ''; break; }
            after = String(rows[rows.length - 1].round);
          }
          this.endsSweepCursor = after;
        } catch { this.endsSweepCursor = ''; /* kept */ }
      }
      this.evicted += gone.size;
    }
    if (this.heldLoggedAt === null || now - this.heldLoggedAt >= HELD_LOG_EVERY_MS) {
      const s = this.heldSizes();
      this.log(`[prices] held: samples ${s.samples} (${s.sampleEntries}), tapes ${s.tapes}, signed ${s.signed}, heard ${s.heard} (${s.heardSamples}), `
        + `heardTapes ${s.heardTapes}, mine ${s.mine}, built ${s.built}, endsAsked ${s.endsAsked}; ${this.evicted} finished round(s) let go of since the last line`
        // (kanban #2780, ruling #2781) the readings since the last line, by what they were read from
        + `; readings ${(this.readSources && this.readSources.trade) || 0} trade, ${(this.readSources && this.readSources.mid) || 0} mid`);
      this.heldLoggedAt = now; this.evicted = 0; this.readSources = { trade: 0, mid: 0 };
    }
    return [...gone];
  }

  // ------------------------------------------------------------------------------------------------------------------------
  // PROTOCOL 5: THE MEDIAN OF SIGNED READINGS

  /** The round's contract facts when it is held, a price round and of protocol 5 - else null. */
  #median(roundHex) {
    if (typeof roundHex !== 'string' || !/^[0-9a-f]{64}$/.test(roundHex)) return null;
    let c; try { c = this.#contract(fromHex(roundHex)); } catch { return null; }
    return c.ok && c.median ? c : null;
  }

  /** This seat's own signed reading of sample k: signed once, at its moment, of its own reading only. */
  ownReading(roundIdBytes, k) {
    const c = this.#contract(roundIdBytes); if (!c.ok) return c;
    if (!c.median) return refuse('that round plays proposed samples: a signed reading is a protocol 5 price');
    const rh = toHex(roundIdBytes);
    const mine = this.mine.get(`${rh}:${k}`);
    if (mine) return { ok: true, ...mine };
    const clock = this.#clock(c.contract);
    if (clock.market && !(Number.isInteger(k) && k >= 0 && k <= clock.closeK)) return refuse(`a reading names its sample, k 0..${clock.closeK}`, 400);
    const at = readingMoment(clock.startMs, k);
    if (this.now() < at - 1000 || this.now() > at + SIGN_SLACK_MS) return refuse(`sample ${k} reads the price of ${new Date(at).toISOString()}, not now`);
    const priceCents = this.ownAt(at);
    if (priceCents === null) return refuse('this seat has no reading of its own for that moment');
    const r = { round: rh, kind: 'sample', k, priceCents, ...this.#sign(priceReadingId({ roundId: roundIdBytes, tick: sampleTick(k), priceCents })) };
    this.mine.set(`${rh}:${k}`, r);
    return { ok: true, ...r };
  }

  /** This seat's own signed tape: its readings of the 64 moments before the start, signed once - only when it read every one. */
  ownTapeReading(roundIdBytes) {
    const c = this.#contract(roundIdBytes); if (!c.ok) return c;
    if (!c.median) return refuse('that round plays proposed samples: a signed reading is a protocol 5 price');
    const rh = toHex(roundIdBytes);
    const mine = this.mine.get(`${rh}:tape`);
    if (mine) return { ok: true, ...mine };
    if (!this.#clock(c.contract).tape) return refuse('a market on a period takes no tape');
    const start = Number(c.contract.startTimeMs);
    if (this.now() < start - EVERY - 1000 || this.now() > start + SIGN_SLACK_MS * 4) return refuse('a round\'s tape is signed at its start');
    const prices = [];
    for (let i = 0; i < PRICE_TAPE_LENGTH; i++) prices.push(this.ownAt(start - (PRICE_TAPE_LENGTH - i) * EVERY));
    if (prices.some((p) => p === null)) return refuse('this seat did not read every moment before the start, and fills none with an older price');
    const r = { round: rh, kind: 'tape', prices, ...this.#sign(priceTapeReadingId({ roundId: roundIdBytes, tick: 0, prices })) };
    this.mine.set(`${rh}:tape`, r);
    return { ok: true, ...r };
  }

  /**
   * POST /price-reading: one seat's own signed reading - { round, kind: 'sample', k, priceCents, key, signature } or { round,
   * kind: 'tape', prices, key, signature } - kept when its key is of the round's committee and it verifies. A second, different
   * reading by one key of one sample is kept beside the first, and that key then counts for neither.
   */
  reading(body, persist = true, heardAtMs = null) {
    const rid = roundOf(body);
    if (!rid) return refuse('a reading names its round (64 hex)', 400);
    const c = this.#contract(rid); if (!c.ok) return c;
    if (!c.median) return refuse('that round plays proposed samples: a signed reading is a protocol 5 price');
    const rh = body.round;
    const key = typeof body.key === 'string' ? body.key.toLowerCase() : '';
    if (!/^[0-9a-f]{64}$/.test(key) || !c.committee.some((m) => toHex(m) === key)) return refuse('a reading is signed by a key of the round\'s committee');
    const signature = typeof body.signature === 'string' && /^[0-9a-f]{128}$/i.test(body.signature) ? body.signature.toLowerCase() : null;
    if (!signature) return refuse('a reading carries its 64-byte signature (128 hex)', 400);
    const tape = body.kind === 'tape';
    const k = tape ? null : Number(body.k);
    const kMax = this.#clock(c.contract).closeK;
    if (tape && !this.#clock(c.contract).tape) return refuse('a market on a period takes no tape');
    if (!tape && !(Number.isInteger(k) && k >= 0 && k <= kMax)) return refuse(`a reading names its sample, k 0..${kMax}`, 400);
    let id;
    try { id = tape ? priceTapeReadingId({ roundId: rid, tick: 0, prices: body.prices }) : priceReadingId({ roundId: rid, tick: sampleTick(k), priceCents: body.priceCents }); }
    catch (e) { return refuse(e.message, 400); }
    // THE CHEAP CHECKS BEFORE THE SIGNATURE CHECK (kanban #1729): a reading already held (same key and signature or price), or one of a
    // key that already read twice, changes nothing - it was dropped after a BIP-340 verify, so one committee seat repeating its readings
    // in a GET /price-samples answer cost every honest seat one verify per copy. Such a reading is now dropped before the verify.
    const byKey = tape ? this.#tapeHeard(rh) : this.#heardAt(rh, k);
    const list = byKey.get(key) || [];
    if (list.some((x) => x.signature === signature || (tape ? x.prices.every((p, i) => p === body.prices[i]) : x.priceCents === body.priceCents))) return { ok: true, kept: false };
    if (list.length >= 2) return { ok: true, kept: false };   // a key that read twice counts for none already
    if (!verify(fromHex(signature), id, fromHex(key))) return refuse('that reading does not verify');
    const r = tape ? { prices: body.prices.slice(), signature } : { priceCents: body.priceCents, signature };
    // WHEN IT CAME IN HERE, kept with it (kanban #4695): #fits lets a result leave out a once-read key on the word of fewer than
    // faulty + 1 signers only when that reading came in after the round's end (a late key, #1935); read back from the database it keeps
    // the time it was first heard (a row written before #4695 names none: 0, on time - the strict rule)
    if (!tape) r.at = Number.isFinite(heardAtMs) ? heardAtMs : this.now();
    byKey.set(key, [...list, r]);
    this.built.delete(`${rh}:${tape ? 'tape' : k}`);
    // every end reading newly kept here is counted (kanban #2077): #result5 asks the committee again when one came in during its exchange
    if (!tape && persist && (k === 0 || k === kMax)) { if (!this.endsSeq) this.endsSeq = new Map(); this.endsSeq.set(rh, (this.endsSeq.get(rh) || 0) + 1); }
    if (!tape && persist && this.ends && (k === 0 || k === kMax)) {
      const s = this.#sample5(rh, rid, k, c);
      try { this.ends.put.run(rh, k, sampleTick(k), s ? s.priceCents : 0, JSON.stringify([...this.#heardAt(rh, k)].flatMap(([key, l]) => l.map((x) => ({ key, priceCents: x.priceCents, signature: x.signature, at: x.at }))))); } catch { /* kept in memory */ }
    }
    return { ok: true, kept: true };
  }

  #tapeHeard(rh) { if (!this.heardTapes.has(rh)) this.heardTapes.set(rh, new Map()); return this.heardTapes.get(rh); }
  /** The readings held of sample k - from memory, else (an end) from the database, each checked again as it is read back. */
  #heardAt(rh, k) {
    if (!this.heard.has(rh)) this.heard.set(rh, new Map());
    const m = this.heard.get(rh);
    if (m.has(k)) return m.get(k);
    m.set(k, new Map());
    if (this.ends) {
      let row = null; try { row = this.ends.get.get(rh, k); } catch { row = null; }
      if (row) for (const x of JSON.parse(row.sigs)) this.reading({ round: rh, kind: 'sample', k, priceCents: x.priceCents, key: x.key, signature: x.signature }, false, Number.isFinite(x.at) ? x.at : 0);
    }
    return m.get(k);
  }
  #allReadings(rh, k) {
    const out = [];
    for (const [key, list] of this.#heardAt(rh, k)) for (const x of list) out.push({ key, priceCents: x.priceCents, signature: x.signature });
    return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
  // the readings that count: one a key, from keys that read once; sorted by key, so every seat writes them the same way
  #counted(byKey, own) {
    return [...byKey].filter(([, list]) => list.length === 1).map(([key, [x]]) => ({ key, ...own(x), signature: x.signature }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
  /** Sample k as the readings held make it: { k, tick, priceCents (their median), readings } once `needed` keys read it, else null. */
  #sample5(rh, rid, k, c) {
    const at = `${rh}:${k}`;
    if (this.built.has(at)) return this.built.get(at);
    const readings = this.#counted(this.#heardAt(rh, k), (x) => ({ priceCents: x.priceCents }));
    const s = readings.length >= c.needed ? { k, tick: sampleTick(k), priceCents: medianOf(readings.map((x) => x.priceCents)), readings } : null;
    this.built.set(at, s);
    return s;
  }
  #tape5(rh, c) {
    const at = `${rh}:tape`;
    if (this.built.has(at)) return this.built.get(at);
    const readings = this.#counted(this.#tapeHeard(rh), (x) => ({ prices: x.prices }));
    const t = readings.length >= c.needed
      ? { tick: 0, prices: Array.from({ length: PRICE_TAPE_LENGTH }, (_, i) => medianOf(readings.map((x) => x.prices[i]))), readings } : null;
    this.built.set(at, t);
    return t;
  }

  #list5(rh, c, sinceTick, ks) {
    const rid = fromHex(rh);
    if (Array.isArray(ks)) {
      // ONLY THE ROUND'S OWN SAMPLES ARE ASKED OF (kanban #1545): a k past the round's last sample (closeSampleK) is no sample, and
      // asking of it held an empty readings map until the round was finished - so a stranger's ?ks= of made-up numbers grew the map
      // without bound and every honest read after sorted and built them all. Such a k is answered with nothing and creates nothing.
      const kMax = this.#clock(c.contract).closeK;
      return { round: rh, samples: ks.filter((k) => Number.isInteger(k) && k >= 0 && k <= kMax).map((k) => {
        if (c.certified) {
          const cert = this.#heldCertified(rh, k);
          if (cert) return { k, tick: cert.tick, priceCents: cert.priceCents, readings: cert.readings, certSigs: cert.sigs };
        }
        const all = this.#allReadings(rh, k);
        if (!all.length) return null;
        const s = this.#sample5(rh, rid, k, c);
        return { k, tick: sampleTick(k), priceCents: s ? s.priceCents : null, readings: all };
      }).filter(Boolean), tape: null, ...this.#keptResultServed(rh) };
    }
    // PROTOCOL 39 AND 42+ (certifiesPrices, kanban #3864, #5109): serve ONLY committee-certified samples and certified tape (never uncertified subsets)
    if (c.certified) {
      const m = this.certified.get(rh);
      const samples = m
        ? [...m.values()].filter((x) => x.tick >= sinceTick).sort((a, b) => a.tick - b.tick)
            .map((x) => ({ k: x.k, tick: x.tick, priceCents: x.priceCents, readings: x.readings, certSigs: x.sigs }))
        : [];
      const ct = this.certifiedTapes.get(rh);
      const tape = ct ? { tick: ct.tick, prices: ct.prices, readings: ct.readings, certSigs: ct.sigs } : null;
      return { round: rh, samples, tape };
    }
    // a standing sample is served once the whole committee's readings are in, or SERVE_AFTER_MS after its moment
    const start = this.#clock(c.contract).startMs, n = c.committee.length, now = this.now();
    const served = (count, moment) => count >= n || now >= moment + SERVE_AFTER_MS;
    const samples = [];
    for (const k of [...(this.heard.get(rh) || new Map()).keys()].sort((a, b) => a - b)) {
      if (sampleTick(k) < sinceTick) continue;
      const s = this.#sample5(rh, rid, k, c);
      if (s && served(s.readings.length, readingMoment(start, k))) samples.push(s);
    }
    const t = this.#tape5(rh, c);
    return { round: rh, samples, tape: t && served(t.readings.length, start - EVERY) ? t : null };
  }

  /** Every reading of samples `ks` the committee's seats hold, taken as each verifies - asked of every seat until all are in (`every`: of every
   *  seat, all of `ks`, even when a reading of each key is already held - kanban #1516). */
  async #fetchReadings(roundIdBytes, ks, c, every = false) {
    const rh = toHex(roundIdBytes);
    const results = [];   // the results the asked seats already signed (kanban #1693 / #1759 / #1804), as each served one
    for (const base of this.peersFor(roundIdBytes)) {
      const short = every ? ks.slice() : ks.filter((k) => this.#heardAt(rh, k).size < c.committee.length);
      if (!short.length) return results;
      try {
        const r = await this.fetcher(`${String(base).replace(/(?<!\/)\/+$/, '')}/price-samples?round=${rh}&ks=${short.join(',')}`, { signal: AbortSignal.timeout(10000) });
        if (!r.ok) continue;
        // ONE PEER'S ANSWER IS BOUNDED (kanban #1729): at most FETCH_READINGS_MAX_BYTES of it is read, and of each sample at most two readings
        // of each committee key are checked - a key reads a sample once, twice already counts it for none - so a padded answer (one
        // seat's readings repeated, or made-up signatures under committee keys) costs a bounded number of signature checks, not one a copy
        const declared = Number(r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-length') : NaN);
        if (declared > FETCH_READINGS_MAX_BYTES) continue;
        const j = await cappedJson(r, FETCH_READINGS_MAX_BYTES);
        const seen = new Map();
        for (const x of (j && Array.isArray(j.samples) ? j.samples : [])) {
          const k = Number(x && x.k);
          if (!short.includes(k) || !Array.isArray(x.readings)) continue;
          for (const y of x.readings) {
            if (!y || typeof y.key !== 'string') continue;
            const at = `${k}:${y.key.toLowerCase()}`, n = seen.get(at) || 0;
            if (n >= 2) continue;
            seen.set(at, n + 1);
            this.reading({ round: rh, kind: 'sample', k, priceCents: y.priceCents, key: y.key, signature: y.signature });
          }
        }
        if (j && j.result && typeof j.result === 'object') results.push(j.result);
      } catch { /* the next seat */ }
    }
    return results;
  }

  /** This seat's kept protocol-5 result, signed, with the readings it counted - served beside the ends (`ks`) so a seat that has not
   *  signed yet can sign the same one (kanban #1693 / #1759 / #1804). A result kept before it carried its readings is not served. */
  #keptResultServed(rh) {
    const kept = this.#signedOf(rh, 'result5');
    if (!kept) return {};
    let r; try { r = JSON.parse(kept, (k, v) => (v && typeof v === 'object' && typeof v.$big === 'string' ? BigInt(v.$big) : v)); } catch { return {}; }
    if (!r || !r.counted || typeof r.resultId !== 'string') return {};
    if (!this.resultSigs) this.resultSigs = new Map();
    let sig = this.resultSigs.get(rh);
    if (!sig || sig.resultId !== r.resultId) { sig = { resultId: r.resultId, ...this.#sign(fromHex(r.resultId)) }; this.resultSigs.set(rh, sig); }
    return { result: { resultId: r.resultId, counted: r.counted, key: sig.key, signature: sig.signature } };
  }

  /**
   * A RESULT ANOTHER SEAT SIGNED, AS THIS SEAT CHECKS IT (kanban #1693 / #1759 / #1804): signed by a committee key over its id, made of
   * readings that each verify (taken here as they come, so a second reading in it is known here too), and its id the result those
   * readings make at this round's own ends. Answers { signer, id, got, open, close } or null.
   */
  /** #peerResult once per answer object (kanban #4223): an answer kept in peerResults is checked when it comes, not again on every GET
   *  /round-result - its signature, readings and id do not change, and its readings were taken here the first time. */
  #peerChecked(x, rid, rh, c, endTick, kClose) {
    if (!x || typeof x !== 'object') return null;
    if (!this.peerChecks) this.peerChecks = new WeakMap();
    const had = this.peerChecks.get(x);
    if (had && had.rh === rh) return had.p;
    const p = this.#peerResult(x, rid, rh, c, endTick, kClose);
    this.peerChecks.set(x, { rh, p });
    return p;
  }

  #peerResult(x, rid, rh, c, endTick, kClose) {
    try {
      const signer = typeof x.key === 'string' ? x.key.toLowerCase() : '';
      if (!/^[0-9a-f]{64}$/.test(signer) || !c.committee.some((m) => toHex(m) === signer)) return null;
      if (typeof x.resultId !== 'string' || !/^[0-9a-f]{64}$/.test(x.resultId) || typeof x.signature !== 'string' || !/^[0-9a-f]{128}$/i.test(x.signature)) return null;
      if (!verify(fromHex(x.signature), fromHex(x.resultId), fromHex(signer))) return null;
      const ends = [];
      for (const list of [x.counted && x.counted.open, x.counted && x.counted.close]) {
        if (!Array.isArray(list) || list.length > c.committee.length) return null;
        const seen = new Set(), out = [];
        for (const y of list) {
          const key = y && typeof y.key === 'string' ? y.key.toLowerCase() : '';
          if (seen.has(key)) return null;
          seen.add(key);
          out.push({ key, priceCents: y.priceCents, signature: typeof y.signature === 'string' ? y.signature.toLowerCase() : '' });
        }
        ends.push(out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)));
      }
      const got = roundResultFromReadings({ roundId: rid, open: { tick: sampleTick(0), readings: ends[0] }, close: { tick: sampleTick(kClose), readings: ends[1] },
        endTick, committee: c.committee, threshold: c.needed, verify });
      if (!got.ok || toHex(roundResultId(got.result)) !== x.resultId) return null;
      ends.forEach((list, i) => { for (const y of list) this.reading({ round: rh, kind: 'sample', k: i ? kClose : 0, priceCents: y.priceCents, key: y.key, signature: y.signature }); });
      return { signer, id: x.resultId, got, open: ends[0], close: ends[1] };
    } catch { return null; }
  }

  /** A checked result this seat may sign too: at each end it counts every key that read ONCE here, with that reading - it may differ
   *  only in a key that read twice (which it counts with either reading or not at all) - so no seat can drop an honest reading by it.
   *  A LATE KEY MAY BE LEFT OUT BY SEATS THAT ALREADY SIGNED (kanban #1935, #1973): a key withheld until some seats had signed without it
   *  (or an honest reader slow past the wait) then reads once at the seats that sign later, and a signature is kept for good - refusing
   *  every result without it split the honest seats 3/3. So a result may also leave out keys that read once here, as long as MORE seats
   *  of the committee signed it (`signers`, this seat not counted) than it leaves keys out: one seat alone still cannot drop even one
   *  honest reading by it (the guard of #1693), and a result that three seats signed - one of them honest - is always joined.
   *  ONLY A LATE KEY ON THE WORD OF FAULTY SEATS (kanban #4695, audit c1 collusion-attest 1): two colluding seats of a 5-of-7 committee
   *  (faulty = n - threshold = 2, what the committee tolerates) waited for the honest readings, signed one result leaving out one honest
   *  close reading and served it - 2 signers > 1 key left out, so every honest seat joined it and two seats chose the round's close. A
   *  key left out whose reading came in here BEFORE the round's end (when no seat could yet sign) is no late key: leaving it out is
   *  joined only when more than `faulty` seats signed it (one of them honest, which never leaves out a reading it held on time). A key
   *  that came in after the end is still left out by more signers than keys left out, as #1935 / #1973 need. */
  #fits(p, rh, kClose, signers = 0, c = null) {
    const left = new Set(), onTime = new Set();
    const endMs = c ? Number(c.contract.startTimeMs) + Number(msForTicks(BigInt(Number(c.contract.blockTicks))).ms) : Infinity;
    const faulty = c ? c.committee.length - c.needed : 0;
    for (const [k, list] of [[0, p.open], [kClose, p.close]]) {
      const theirs = new Map(list.map((y) => [y.key, y]));
      for (const [key, held] of this.#heardAt(rh, k)) {
        if (held.length !== 1) continue;
        const y = theirs.get(key);
        if (!y) { left.add(key); if (!(held[0].at > endMs)) onTime.add(key); }
        else if (y.priceCents !== held[0].priceCents) return false;
      }
    }
    if (onTime.size && signers <= faulty) return false;
    return left.size < Math.max(1, signers);
  }

  async #result5(rid, rh, c, endTick, kClose) {
    // ONE RESULT PER ROUND FROM THIS SEAT (kanban #1375, audit 2 #1204 MKT-2): the first it signed is kept (price_signed, slot 'result5') and is the
    // answer from then on - a result signed again over readings that arrived later could name another close, and two threshold-signed results
    // of one round void or split a market on it
    const kept = this.#signedOf(rh, 'result5');
    // kanban #4223 (audit #4138 q91-outsider-attest-2): the kept result's signature is made once (resultSigs, as #keptResultServed) - a stranger's
    // repeated GET /round-result was a fresh BIP-340 signature each
    if (kept) { try { const { counted, ...r } = JSON.parse(kept, (k, v) => (v && typeof v === 'object' && typeof v.$big === 'string' ? BigInt(v.$big) : v));
      if (!this.resultSigs) this.resultSigs = new Map();
      let sig = this.resultSigs.get(rh);
      if (!sig || sig.resultId !== r.resultId) { sig = { resultId: r.resultId, ...this.#sign(fromHex(r.resultId)) }; this.resultSigs.set(rh, sig); }
      return { ...r, key: sig.key, signature: sig.signature }; } catch { /* not readable: signed anew below */ } }
    if (!this.firstResultAsk) this.firstResultAsk = new Map();
    if (!this.firstResultAsk.has(rh)) this.firstResultAsk.set(rh, this.now());
    // THE ENDS ARE EXCHANGED BEFORE THE FIRST SIGNATURE (kanban #1516): a seat holding a reading of every key still asks every seat of the
    // committee, for both ends. One seat that signs a second, different end reading and shows it to only some seats makes them count its key
    // for none while the others count it - two closes, neither signed by 5 of 7, and no RoundResult of the round stands.
    // ONE EXCHANGE WAS NOT ENOUGH (kanban #1693, #1759, #1804): the second reading can come after some seats signed (anyone can ask GET
    // /round-result first, and POST /price-reading still takes it), or the seats that hold it miss the one exchange - and a signature is kept
    // for good. So the exchange also brings back the result each asked seat ALREADY signed, with the readings it counted, and is asked again
    // (every ASK_RESULTS_EVERY_MS) for as long as this seat has signed none. This seat signs the result most seats of the committee signed,
    // among those it can check (#peerResult) and that fit what it holds (#fits: they count every key that read once here, with that reading,
    // and differ only in a key that read twice, or leave out late keys that read once here when more seats signed it than it leaves out -
    // kanban #1935, #1973) - its own result counted as one more. A seat that signs later therefore joins the seats that
    // signed first instead of splitting from them, whichever readings came to it late; ties go to the lowest result id, so seats that see
    // the same signed results choose the same one.
    // NEVER SIGNED ON A SNAPSHOT OLDER THAN THE READINGS IT COUNTS (kanban #2077, #1516 did not hold): a committee seat can stall its own
    // GET /price-samples answer to some seats while the others run their whole exchange and sign, then hand the stalled seats a second (or a
    // first, withheld) end reading in that answer. The results those seats took from the seats asked earlier were taken before the others
    // signed, so they saw none, counted the late reading and signed another result at once - the honest seats split 3/3. So while an end
    // reading came in here during the exchange (from any seat's answer, a POST /price-reading, or a peer result's counted readings), the whole
    // committee is asked again: the last exchange's answers, results included, are all taken after the last reading this seat counts. Each
    // key adds at most two readings an end (a third is never kept), so this ends after at most 4 x committee + 1 exchanges.
    // ONE EXCHANGE AT A TIME, AND A SECOND CALL WAITS FOR IT (kanban #4273, audit #4138; a bypass of #2077): endsAsked is set before the
    // exchange awaits its answers, so a second GET /round-result while one seat held its own answer open skipped the exchange and signed at
    // once on the results taken before the others signed - the honest seats split 4/2. A call that finds the round's exchange running waits
    // for it, then signs on what it took (the legacy path shares its running ask the same way, #2395)
    // NOR ON AN EXCHANGE OLDER THAN A READING IT COUNTS (kanban #6736): an end reading that comes in after the exchange ended was counted
    // at once, beside the results taken before. endsSeen is the count the last exchange had seen; past it the committee is asked again,
    // however short ago it was asked (at most two readings a key and end, so the asks stay bounded)
    if (!this.endsRunning) this.endsRunning = new Map();
    if (!this.endsSeen) this.endsSeen = new Map();
    const runningExchange = this.endsRunning.get(rh);
    // looked at anew once it ended: a reading may have come in since, or the waiting caller before this one signed
    if (runningExchange) { try { await runningExchange; } catch { /* its own caller reports it */ } return this.#result5(rid, rh, c, endTick, kClose); }
    const newer = this.endsSeen.has(rh) && (this.endsSeq?.get(rh) || 0) !== this.endsSeen.get(rh);
    if (newer || !(this.now() - (this.endsAsked.get(rh) ?? -Infinity) < ASK_RESULTS_EVERY_MS)) {
      const exchange = (async () => {
      if (!this.peerResults) this.peerResults = new Map();
      if (!this.endsSeq) this.endsSeq = new Map();
      for (let pass = 0; pass <= 4 * c.committee.length; pass++) {
        const before = this.endsSeq.get(rh) || 0;
        this.endsAsked.set(rh, this.now());
        const served = await this.#fetchReadings(rid, [0, kClose], c, true);
        const m = this.peerResults.get(rh) || new Map();
        // A RESULT THAT DOES NOT CHECK NEVER REPLACES ONE THAT DOES (kanban #4268, audit #4138): served results are kept by the key they name,
        // so one seat that added a junk result under another seat's key to its answer replaced that seat's real signed result here - the
        // result showed one signer fewer, #fits refused it and the honest seats split 2/4. The first result that checks stays
        for (const x of served) {
          if (!x || typeof x.key !== 'string') continue;
          const k = x.key.toLowerCase(), had = m.get(k);
          if (had && had !== x && this.#peerResult(had, rid, rh, c, endTick, kClose) && !this.#peerResult(x, rid, rh, c, endTick, kClose)) continue;
          m.set(k, x);
        }
        this.peerResults.set(rh, m);
        for (const x of m.values()) this.#peerResult(x, rid, rh, c, endTick, kClose);   // takes their counted readings here too
        this.endsSeen.set(rh, before);
        if ((this.endsSeq.get(rh) || 0) === before) break;
      }
      })();
      this.endsRunning.set(rh, exchange);
      try { await exchange; } finally { if (this.endsRunning.get(rh) === exchange) this.endsRunning.delete(rh); }
    }
    const me = toHex(this.round.identity.pubkey || this.round.pubkey);
    // each checked first: its readings are taken here as they verify, so what fits is judged against everything held
    const peers = [...((this.peerResults && this.peerResults.get(rh)) || new Map()).values()]
      .map((x) => this.#peerChecked(x, rid, rh, c, endTick, kClose)).filter((p) => p && p.signer !== me);
    const open = this.#sample5(rh, rid, 0, c), close = this.#sample5(rh, rid, kClose, c);
    let mine = null, why = null;
    // kanban #4223: this seat's own result is made again only when an end's sample changed (#sample5 keeps one until a reading comes in)
    if (!this.mine5) this.mine5 = new Map();
    const memo = this.mine5.get(rh);
    if (memo && memo.open === open && memo.close === close) ({ mine, why } = memo);
    else if (!open || !close) why = `no ${!open ? 'opening sample (k 0)' : `closing sample (k ${kClose})`} of the round stands: fewer than ${c.needed} of the committee's readings are held here or by its committee`;
    else {
      const got = roundResultFromReadings({ roundId: rid, open: { tick: open.tick, readings: open.readings }, close: { tick: close.tick, readings: close.readings },
        endTick, committee: c.committee, threshold: c.needed, verify });
      if (!got.ok) why = got.why;
      else mine = { signer: me, id: toHex(roundResultId(got.result)), got, open: open.readings, close: close.readings };
    }
    if (!memo || memo.open !== open || memo.close !== close) this.mine5.set(rh, { open, close, mine, why });
    // the seats that signed each result id (this one not counted), so #fits can let a result many seats signed leave out a late key
    const signersOf = new Map();
    for (const p of peers) { const s = signersOf.get(p.id) || new Set(); s.add(p.signer); signersOf.set(p.id, s); }
    const votes = new Map();
    for (const p of [...(mine ? [mine] : []), ...peers.filter((p) => this.#fits(p, rh, kClose, signersOf.get(p.id).size, c))]) {
      const v = votes.get(p.id) || { signers: new Set(), p };
      v.signers.add(p.signer);
      votes.set(p.id, v);
    }
    if (!votes.size) return refuse(why || 'no result of the round stands here');
    const chosen = [...votes.values()].sort((a, b) => b.signers.size - a.signers.size || (a.p.id < b.p.id ? -1 : a.p.id > b.p.id ? 1 : 0))[0].p;
    const got = chosen.got, x = got.result;
    // SIGNED ONCE THE READINGS ARE ALL IN, or two fetch periods after the first ask (kanban #1375): never over a set that is still filling
    const stillShort = [0, kClose].some((k) => this.#heardAt(rh, k).size < c.committee.length);
    if (stillShort && this.now() - this.firstResultAsk.get(rh) < 2 * ASK_ENDS_EVERY_MS)
      return refuse(`not yet: ${c.committee.length} readings of each end are awaited for ${Math.ceil((2 * ASK_ENDS_EVERY_MS - (this.now() - this.firstResultAsk.get(rh))) / 1000)} s more before this seat signs the round's one result`, 503);
    const id = roundResultId(x);
    const answer = { ok: true, round: rh, openCents: x.openCents, closeCents: x.closeCents, front: frontName(x.front), samples: got.samples, readings: got.readings,
      openTick: got.openTick, closeTick: got.closeTick, committee: c.committee.map(toHex), needed: c.needed, resultId: toHex(id) };
    // the readings it counts are kept with it (served beside the ends, #keptResultServed), never in the answer
    const keep = JSON.stringify({ ...answer, counted: { open: chosen.open, close: chosen.close } }, (k, v) => (typeof v === 'bigint' ? { $big: String(v) } : v));
    // KEPT BEFORE IT IS SIGNED (compare-and-set): a row already there names the one this seat signed
    if (this.signedDb) {
      let ch = 0; try { ch = this.signedDb.put.run(rh, 'result5', keep).changes; } catch { ch = 0; }
      if (ch !== 1) { this.signed.delete(`${rh}:result5`); const again = this.#signedOf(rh, 'result5'); if (again) return this.#result5(rid, rh, c, endTick, kClose);
        return refuse('this seat could not keep the round\'s one result before signing it: ask again', 503); }   // kanban #5137
    }
    this.signed.set(`${rh}:result5`, keep);
    return { ...answer, ...this.#sign(id) };
  }

  async #post(roundIdBytes, body, signal = null) {
    const limit = () => (signal ? AbortSignal.any([AbortSignal.timeout(5000), signal]) : AbortSignal.timeout(5000));
    await Promise.all(this.peersFor(roundIdBytes).map((base) => this.fetcher(`${String(base).replace(/(?<!\/)\/+$/, '')}/price-reading`,
      { method: 'POST', body: JSON.stringify(body), signal: limit() }).catch(() => null)));
  }

  /** One beat for a protocol-5 round: this seat's own tape (once, at the start) and its own reading of the next sample, posted. */
  async #beat5(rid, contract, now, me, signal = null) {
    if (!contract.nodes.some((k) => toHex(k) === me)) return [];   // only the committee reads for the round
    const clock = this.#clock(contract), rh = toHex(rid), start = clock.startMs, out = [];
    // SIGNED AT ITS MOMENT, POSTED BESIDE THE REST (kanban #5155): each post waited for its peers' answers (up to 5 s for a seat that is down
    // or slow) before the next reading was signed, so the tape's post pushed sample 0 - and the catch-up samples - past their signing slack.
    // Every reading of this beat is signed first; the posts run together and the beat ends once they have all answered
    const posts = [];
    const send = async (got) => {
      if (!got.ok) return got;
      const { ok, ...body } = got;
      const kept = this.reading(body);
      if (!kept.ok) return kept;
      posts.push(this.#post(rid, body, signal));
      return { ok: true, ...(body.kind === 'tape' ? {} : { priceCents: body.priceCents }) };
    };
    if (clock.tape && !this.mine.has(`${rh}:tape`) && now <= start + SIGN_SLACK_MS * 4) out.push(['tape', await send(this.ownTapeReading(rid)).catch((e) => refuse(e.message))]);
    const k = Math.floor((now - start) / EVERY) + 1;
    // AND THE SAMPLES A LATE BEAT PASSED OVER (kanban #2780): a beat was set for the next 5 s mark only once the last one ended (until
    // #7011), and one that ran past a mark (a slow read, the posts of many rounds) skipped that mark's sample for good - measured 11-15 09:00Z on rounds whose 7
    // seats are all ours: 9 and 10 of 17 samples attested, k 5, 6, 9, 13-16 missing. The two before this one are read too while their moment
    // is still signable (ownReading: within SIGN_SLACK_MS); each is posted once (`mine`)
    const closeK = clock.closeK;
    for (const j of [k - 2, k - 1, k]) {
      if (j < 0 || j > closeK || this.mine.has(`${rh}:${j}`)) continue;
      const got = await send(this.ownReading(rid, j)).catch((e) => refuse(e.message));
      if (j === k || got.ok) out.push([j, got]);   // a caught-up one that is no longer signable says nothing
    }
    await Promise.all(posts);
    if (certifiesPrices(contract) && !signal?.aborted) {
      const certOut = await this.#certifyDue(rid, contract, now, me, signal);
      out.push(...certOut);
    }
    return out;
  }

  // ------------------------------------------------------------------------------------------------------------------------
  // PROTOCOL 39 AND 42+ (certifiesPrices, kanban #3864, #5109, RULED 2026-11-28 comment 11911): ONE COMMITTEE-CERTIFIED PRICE SAMPLE PER TICK

  /** Certified sample k as held: in memory, else (for ends) from the database. */
  #heldCertified(roundHex, k) {
    const m = this.certified.get(roundHex);
    if (m && m.has(k)) return m.get(k);
    if (!this.certEnds) return null;
    let r = null; try { r = this.certEnds.get.get(roundHex, k); } catch { r = null; }
    if (!r) return null;
    let readings = [], sigs = [];
    try { readings = JSON.parse(r.readings); sigs = wellFormedSigs(JSON.parse(r.sigs)); } catch { return null; }
    const x = { k: Number(r.k), tick: Number(r.tick), priceCents: Number(r.cents), id: String(r.id), readings, sigs };
    if (!this.certified.has(roundHex)) this.certified.set(roundHex, new Map());
    this.certified.get(roundHex).set(k, x);
    return x;
  }
  /**
   * HOW MANY READINGS THE CERTIFIED SAMPLE THIS SEAT HOLDS FOR (round, tick) CARRIES, or 0 (kanban #5246, review of #5228 F6 finding 3): the Round
   * refuses a batch whose certified set for that tick is smaller - the largest set stands (spec ruling #5228 point 3).
   */
  heldCertifiedSize(roundHex, tick) {
    const rh = String(roundHex || '').toLowerCase();
    const m = this.certified.get(rh);
    if (m) for (const x of m.values()) if (x && x.tick === tick) return (x.readings || []).length;
    let k = null; try { k = sampleIndexForTick(tick); } catch { return 0; }
    const x = this.#heldCertified(rh, k);
    return x && x.tick === tick ? (x.readings || []).length : 0;
  }

  #normalizeSampleReadings(list) {
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const x of list) {
      if (!x || typeof x !== 'object') return null;
      const key = typeof x.key === 'string' ? x.key.toLowerCase() : x.key instanceof Uint8Array && x.key.length === 32 ? toHex(x.key) : '';
      const signature = typeof x.signature === 'string' ? x.signature.toLowerCase() : x.signature instanceof Uint8Array && x.signature.length === 64 ? toHex(x.signature) : '';
      if (!HEX64.test(key) || !HEX128.test(signature) || !Number.isInteger(x.priceCents) || x.priceCents <= 0) return null;
      out.push({ key, priceCents: x.priceCents, signature });
    }
    return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  #normalizeTapeReadings(list) {
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const x of list) {
      if (!x || typeof x !== 'object') return null;
      const key = typeof x.key === 'string' ? x.key.toLowerCase() : x.key instanceof Uint8Array && x.key.length === 32 ? toHex(x.key) : '';
      const signature = typeof x.signature === 'string' ? x.signature.toLowerCase() : x.signature instanceof Uint8Array && x.signature.length === 64 ? toHex(x.signature) : '';
      if (!HEX64.test(key) || !HEX128.test(signature) || !Array.isArray(x.prices) || x.prices.length !== PRICE_TAPE_LENGTH || !x.prices.every((p) => Number.isInteger(p) && p > 0)) return null;
      out.push({ key, prices: x.prices.slice(), signature });
    }
    return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  /**
   * POST /price-cert-sign (protocol 39 and 42+, kanban #3864, #5109): countersign a leader's certified sample or certified tape ONLY if:
   *   (1) every reading verifies under a distinct committee key and count >= threshold,
   *   (2) the set contains every reading of that tick (or tape) this seat itself holds,
   *   (3) this seat has signed no other certified sample (or tape) for that tick,
   *   and the ask carries the valid signature of the active leader for `(k, attempt)` (pass-over only after wait).
   */
  countersign(body) {
    const rid = roundOf(body);
    if (!rid) return refuse('a cert-sign ask names its round (64 hex)', 400);
    const c = this.#contract(rid); if (!c.ok) return c;
    if (!c.certified) return refuse('that round does not use certified price samples');
    const rh = body.round;
    const n = c.committee.length;
    const start = this.#clock(c.contract).startMs;   // the round's sample clock (a market's window, kanban #5126)
    const attempt = body.attempt === undefined ? 0 : Number(body.attempt);
    if (!Number.isInteger(attempt) || attempt < 0 || attempt >= n) return refuse(`attempt must be 0..${n - 1}`, 400);
    const leaderSig = typeof body.leaderSig === 'string' && HEX128.test(body.leaderSig) ? fromHex(body.leaderSig.toLowerCase()) : null;
    if (!leaderSig) return refuse('a cert-sign ask carries its leader\'s signature (leaderSig, 128 hex)', 400);

    if (body.kind === 'tape') {
      if (!this.#clock(c.contract).tape) return refuse('a market on a period takes no tape');
      const moment = start - EVERY;
      if (attempt > 0 && this.now() < moment + SERVE_AFTER_MS + attempt * this.certLeaderWaitMs) {
        return refuse(`pass-over attempt ${attempt} for the tape is not due yet`);
      }
      const readings = this.#normalizeTapeReadings(body.readings);
      if (!readings || readings.length < c.needed || readings.length > n) return refuse('invalid certified tape readings', 400);
      // (1) every tape reading verifies under a distinct committee key, count >= threshold
      const stood = priceTapeStands5({ roundId: rid, tick: 0, tapes: readings, committee: c.committee, threshold: c.needed, verify });
      if (!stood.ok) return refuse(`that certified tape does not stand: ${stood.why}`);
      let id; try { id = certifiedPriceTapeId({ roundId: rid, tick: 0, tapes: readings }); } catch (e) { return refuse(e.message, 400); }
      const leader = c.committee[sampleLeaderIndex(0, n, attempt)];
      if (!verify(leaderSig, id, leader)) return refuse('that cert-sign ask is not signed by the active leader', 403);
      // (2) contains every tape reading this seat itself holds (keys that read once)
      const byKey = new Map(readings.map((r) => [r.key, r.prices]));
      for (const [key, list] of this.#tapeHeard(rh)) {
        if (list.length !== 1) continue;
        const ps = byKey.get(key);
        if (!ps) return refuse(`that tape is missing the reading of ${key.slice(0, 16)} that this seat holds`);
        if (ps.some((p, i) => p !== list[0].prices[i])) return refuse(`that tape carries different prices for ${key.slice(0, 16)} than this seat holds`);
      }
      // (3) this seat has signed no other certified tape for this round (persisted before signing)
      const idHex = toHex(id);
      const st = this.#stepSign(rh, 'cert:tape', idHex);
      if (!st.ok) {
        const held = this.certifiedTapes.get(rh);
        return { ...refuse('this seat already signed another certified tape for that round'), ...(held ? { certified: { kind: 'tape', readings: held.readings, sigs: held.sigs } } : {}) };
      }
      for (const r of readings) this.reading({ round: rh, kind: 'tape', prices: r.prices, key: r.key, signature: r.signature });
      return { ok: true, id: idHex, ...this.#sign(id) };
    }

    const k = Number(body.k);
    const kMax = this.#clock(c.contract).closeK;
    if (!Number.isInteger(k) || k < 0 || k > kMax) return refuse(`a certified sample names its k (0..${kMax})`, 400);
    const tick = sampleTick(k);
    const moment = readingMoment(start, k);
    if (attempt > 0 && this.now() < moment + SERVE_AFTER_MS + attempt * this.certLeaderWaitMs) {
      return refuse(`pass-over attempt ${attempt} for sample ${k} is not due yet`);
    }
    const readings = this.#normalizeSampleReadings(body.readings);
    if (!readings || readings.length < c.needed || readings.length > n) return refuse('invalid certified sample readings', 400);
    // (1) every reading verifies under a distinct committee key, count >= threshold
    const stood = priceSampleStands5({ roundId: rid, tick, readings, committee: c.committee, threshold: c.needed, verify });
    if (!stood.ok) return refuse(`that certified sample does not stand: ${stood.why}`);
    let id; try { id = certifiedPriceSampleId({ roundId: rid, tick, readings }); } catch (e) { return refuse(e.message, 400); }
    const leader = c.committee[sampleLeaderIndex(k, n, attempt)];
    if (!verify(leaderSig, id, leader)) return refuse('that cert-sign ask is not signed by the active leader', 403);
    if (k > CERT_ALWAYS_K && !this.players.has(rh)) this.players.set(rh, this.now());   // that leader knows of a player (kanban #6917)
    // (2) contains every reading of tick t this seat itself holds (keys that read once)
    const byKey = new Map(readings.map((r) => [r.key, r.priceCents]));
    for (const [key, list] of this.#heardAt(rh, k)) {
      if (list.length !== 1) continue;
      const p = byKey.get(key);
      // REFUSE WITH THE MISSING READINGS (spec ruling #5228 point 1): the leader rebuilds the set before it signs
      // (42 and on; a round of 39 refuses without them, kanban #5246)
      if (p === undefined) {
        const why = refuse(`that sample is missing the reading of ${key.slice(0, 16)} that this seat holds for tick ${tick}`);
        return c.grows ? { ...why, missing: this.#counted(this.#heardAt(rh, k), (x) => ({ priceCents: x.priceCents })).filter((r) => !byKey.has(r.key)) } : why;
      }
      if (p !== list[0].priceCents) return refuse(`that sample carries ${p} cents for ${key.slice(0, 16)}, not the ${list[0].priceCents} cents this seat holds`);
    }
    // (3) this seat has signed no other certified sample for tick t, or this one is a strict superset of the largest it signed (spec ruling
    // #5228 point 2; persisted before signing)
    const idHex = toHex(id);
    const st = this.#stepSignCert(rh, k, idHex, readings, n, c.grows);
    if (!st.ok) {
      const held = this.#heldCertified(rh, k);
      return { ...refuse(st.why || 'this seat already signed another certified sample for that tick'), ...(held ? { certified: { kind: 'sample', k, readings: held.readings, sigs: held.sigs } } : {}) };
    }
    for (const r of readings) this.reading({ round: rh, kind: 'sample', k, priceCents: r.priceCents, key: r.key, signature: r.signature });
    return { ok: true, id: idHex, ...this.#sign(id) };
  }

  /** POST /price-cert (protocol 39 and 42+, kanban #3864, #5109): store a threshold-certified sample or tape once it stands. */
  holdCertified(body) {
    const rid = roundOf(body);
    if (!rid) return refuse('a certified price names its round (64 hex)', 400);
    const c = this.#contract(rid); if (!c.ok) return c;
    if (!c.certified) return refuse('that round does not use certified price samples');
    const rh = body.round;
    const n = c.committee.length;
    const shapedSigs = (Array.isArray(body.sigs) ? body.sigs : []).map(sigShape).filter(Boolean);

    if (body.kind === 'tape') {
      if (!this.#clock(c.contract).tape) return refuse('a market on a period takes no tape');
      const readings = this.#normalizeTapeReadings(body.readings);
      if (!readings || readings.length < c.needed || readings.length > n) return refuse('invalid certified tape readings', 400);
      let id; try { id = certifiedPriceTapeId({ roundId: rid, tick: 0, tapes: readings }); } catch (e) { return refuse(e.message, 400); }
      const idHex = toHex(id);
      const had = this.certifiedTapes.get(rh);
      if (had && had.id === idHex) return { ok: true, id: idHex, prices: had.prices };
      const { s: certCheck, kept } = standsCounted({ id, sigs: shapedSigs, committee: c.committee, threshold: c.needed });
      if (!certCheck.ok || kept.length < c.needed) return refuse(`that certified tape does not stand: ${certCheck.why || 'insufficient signatures'}`);
      const full = certifiedPriceTapeStands({ roundId: rid, tick: 0, tapes: readings, sigs: kept, committee: c.committee, threshold: c.needed, verify });
      if (!full.ok) return refuse(`that certified tape does not stand: ${full.why}`);
      if (had && had.id !== idHex) return refuse('another certified tape for that round is held here');
      kept.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      this.certifiedTapes.set(rh, { tick: 0, prices: full.prices, id: idHex, readings, sigs: kept });
      for (const r of readings) this.reading({ round: rh, kind: 'tape', prices: r.prices, key: r.key, signature: r.signature });
      return { ok: true, id: idHex, prices: full.prices };
    }

    const k = Number(body.k);
    const kMax = this.#clock(c.contract).closeK;
    if (!Number.isInteger(k) || k < 0 || k > kMax) return refuse(`a certified sample names its k (0..${kMax})`, 400);
    const tick = sampleTick(k);
    const readings = this.#normalizeSampleReadings(body.readings);
    if (!readings || readings.length < c.needed || readings.length > n) return refuse('invalid certified sample readings', 400);
    let id; try { id = certifiedPriceSampleId({ roundId: rid, tick, readings }); } catch (e) { return refuse(e.message, 400); }
    const idHex = toHex(id);
    const had = this.#heldCertified(rh, k);
    if (had && had.id === idHex) return { ok: true, id: idHex, priceCents: had.priceCents };
    // THE SET WITH THE MOST READINGS STANDS (spec ruling #5228 point 3): a smaller or equal one is refused once one is held
    // (42 and on; a round of 39 keeps the first set it holds, kanban #5246)
    if (had && (!c.grows || !(readings.length > (had.readings || []).length))) return refuse('another certified sample for that tick is held here');
    const { s: certCheck, kept } = standsCounted({ id, sigs: shapedSigs, committee: c.committee, threshold: c.needed });
    if (!certCheck.ok || kept.length < c.needed) return refuse(`that certified sample does not stand: ${certCheck.why || 'insufficient signatures'}`);
    const full = certifiedPriceSampleStands({ roundId: rid, tick, readings, sigs: kept, committee: c.committee, threshold: c.needed, verify });
    if (!full.ok) return refuse(`that certified sample does not stand: ${full.why}`);
    kept.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const entry = { k, tick, priceCents: full.priceCents, id: idHex, readings, sigs: kept };
    if (this.certEnds && (k === 0 || k === kMax)) {
      let ch = 1;
      // a larger set replaces the end kept (#5228 point 3); a first one is kept first-wins as before
      try { ch = (had && c.grows ? this.certEnds.put : this.certEnds.putFirst).run(rh, k, tick, full.priceCents, idHex, JSON.stringify(readings), JSON.stringify(kept)).changes; } catch { ch = 1; }
      if (ch !== 1) return refuse('another certified sample for that tick is held here');
    }
    if (!this.certified.has(rh)) this.certified.set(rh, new Map());
    this.certified.get(rh).set(k, entry);
    for (const r of readings) this.reading({ round: rh, kind: 'sample', k, priceCents: r.priceCents, key: r.key, signature: r.signature });
    return { ok: true, id: idHex, priceCents: full.priceCents };
  }

  /**
   * The committee's countersignatures of `id`, asked of every seat whose answer to it is not known yet (`mem`, kanban #6655): one that signed it is
   * not asked twice, one that signed another set never again. Answers once the threshold is reached - a slow seat was waited for up to 2 s with
   * enough signatures in, and the next ranks led the same sample meanwhile - so only signatures that verify are counted.
   */
  #askCertSign(roundIdBytes, body, { id, c, mem }) {
    const idHex = toHex(id);
    if (mem.id !== idHex) { mem.id = idHex; mem.sigs = new Map(); mem.never = new Set(); }
    const { sigs, never } = mem;   // a late answer still counts, for the next ask of the same set
    const learned = [], missing = [];
    const committee = new Set(c.committee.map(toHex)), me = toHex(this.round.identity.pubkey || this.round.pubkey);
    const timeoutMs = Math.max(2000, this.certLeaderWaitMs);
    const ask = async (base) => {
      try {
        const r = await this.fetcher(`${String(base).replace(/(?<!\/)\/+$/, '')}/price-cert-sign`, {
          method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
        });
        const j = await certAnswer(r).catch(() => null);
        if (!j) return;
        if (r.ok) {
          const x = sigShape(j);
          if (x && committee.has(x.key) && verify(fromHex(x.signature), id, fromHex(x.key))) sigs.set(base, x);
          return;
        }
        if (SIGNED_ANOTHER.test(String(j.why))) never.add(base);
        if (j.certified && typeof j.certified === 'object') learned.push(j.certified);
        else if (Array.isArray(j.missing)) missing.push(...j.missing.slice(0, 64));   // #5228 point 1: the readings a seat holds that the set lacks
      } catch { /* that seat counts nothing */ }
    };
    const bases = this.peersFor(roundIdBytes).filter((base) => !sigs.has(base) && !never.has(base));
    return new Promise((resolve) => {
      let open = bases.length;
      const check = () => {
        if (open && new Set([me, ...[...sigs.values()].map((x) => x.key).filter((k) => committee.has(k))]).size < c.needed) return;
        resolve({ sigs: [...sigs.values()], learned, missing });
      };
      check();
      for (const base of bases) ask(base).then(() => { open--; check(); });
    });
  }

  /** A certificate this seat's own set can no longer become, asked of one seat that may hold it (kanban #6655): the hand-out can be missed. */
  async #fetchCertified(roundIdBytes, slot, turn) {
    const peers = this.peersFor(roundIdBytes);
    if (!peers.length) return;
    const rh = toHex(roundIdBytes), tape = slot === 'tape';
    try {
      const r = await this.fetcher(`${String(peers[turn % peers.length]).replace(/(?<!\/)\/+$/, '')}/price-samples?round=${rh}${tape ? `&since=${Number.MAX_SAFE_INTEGER}` : `&ks=${slot}`}`, { signal: AbortSignal.timeout(2000) });
      if (!r.ok) return;
      const j = await cappedJson(r, FETCH_READINGS_MAX_BYTES);
      const x = tape ? j && j.tape : j && Array.isArray(j.samples) ? j.samples.find((y) => y && y.k === slot) : null;
      if (x && Array.isArray(x.certSigs)) this.holdCertified({ round: rh, ...(tape ? { kind: 'tape' } : { kind: 'sample', k: slot }), readings: x.readings, sigs: x.certSigs });
    } catch { /* another seat next time */ }
  }

  /**
   * One slot's lead, paced (kanban #6655). `set`: the sample or tape made of the readings held (#sample5 and #tape5 keep one object until a reading
   * comes in). `lead(mem)` asks the committee; once it can not certify this set any more - this seat, or more seats than the threshold can spare,
   * signed another - the committee is not asked for it again, only whether a certificate stands. Answers the lead's own answer, or null.
   */
  async #leadPaced(roundIdBytes, slot, set, c, lead) {
    const at = `${toHex(roundIdBytes)}:${slot}`;
    let st = this.certAsks.get(at);
    if (!st) { st = { set: null, tries: 0, next: 0, never: false, running: false, mem: {} }; this.certAsks.set(at, st); }
    if (st.running) return null;
    if (st.set !== set) Object.assign(st, { set, tries: 0, next: 0, never: false });
    if (this.steady() < st.next) return null;
    st.running = true;
    try {
      if (st.never) { await this.#fetchCertified(roundIdBytes, slot, st.tries); return null; }
      const got = await lead(st.mem).catch((e) => refuse(e.message));
      st.never = !got.ok && (SIGNED_ANOTHER.test(String(got.why)) || (st.mem.never ? st.mem.never.size : 0) > c.committee.length - c.needed);
      return got;
    } finally {
      st.running = false;
      st.next = this.steady() + Math.min(CERT_AGAIN_MAX_MS, CERT_AGAIN_MS * 2 ** st.tries);
      st.tries++;
    }
  }

  /** The round's old open slots, one at a time in no fixed order, so the seats do not all ask for the same one (CERT_OLD_TRIES). */
  async #askOld(rh, old) {
    let b = this.certOld.get(rh);
    if (!b) { b = { next: 0, running: false }; this.certOld.set(rh, b); }
    if (b.running || this.steady() < b.next) return [];
    const out = [], due = old.filter(({ k }) => this.steady() >= this.certAsks.get(`${rh}:${k}`).next);
    if (!due.length) return out;
    b.running = true;
    let back = true;
    try {
      for (let i = 0; i < CERT_OLD_AT_ONCE && back && due.length; i++) {
        const { k, lead } = due.splice(Math.floor(Math.random() * due.length), 1)[0];
        if (this.#heldCertified(rh, k)) continue;
        const got = await lead();
        if (got) out.push([`cert-${k}`, got]);
        back = !!this.#heldCertified(rh, k);
      }
    } finally { b.running = false; b.next = this.steady() + (back ? 0 : CERT_OLD_EVERY_MS); }
    return out;
  }

  async #handOutCertified(roundIdBytes, body) {
    const timeoutMs = Math.max(2000, this.certLeaderWaitMs);
    await Promise.all(this.peersFor(roundIdBytes).map((base) => this.fetcher(`${String(base).replace(/(?<!\/)\/+$/, '')}/price-cert`, {
      method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => null)));
  }

  /** Lead certification of sample k (protocol 39 and 42+): build from ALL held readings, countersign, broadcast certificate. */
  async leadCertifiedSample(roundIdBytes, k, { attempt = 0, mem = {}, signal = null } = {}) {
    const rh = toHex(roundIdBytes);
    const c = this.#contract(roundIdBytes); if (!c.ok) return c;
    if (!c.certified) return refuse('that round does not use certified price samples');
    const existing = this.#heldCertified(rh, k);
    if (existing) return { ok: true, ...existing };
    const n = c.committee.length;
    const me = toHex(this.round.identity.pubkey || this.round.pubkey);
    const expectedLeader = toHex(c.committee[sampleLeaderIndex(k, n, attempt)]);
    if (me !== expectedLeader) return refuse(`this seat does not lead sample ${k} at attempt ${attempt}`);
    const readings = this.#counted(this.#heardAt(rh, k), (x) => ({ priceCents: x.priceCents }));
    if (readings.length < c.needed) return refuse(`only ${readings.length} readings held for sample ${k}, ${c.needed} needed`);
    const tick = sampleTick(k);
    const moment = readingMoment(this.#clock(c.contract).startMs, k);
    if (attempt === 0 && readings.length < n && this.now() < moment + SERVE_AFTER_MS) {
      return refuse(`sample ${k} waits until SERVE_AFTER_MS (${SERVE_AFTER_MS} ms) when fewer than ${n} readings are held`);
    }
    if (attempt > 0 && this.now() < moment + SERVE_AFTER_MS + attempt * this.certLeaderWaitMs) {
      return refuse(`pass-over attempt ${attempt} for sample ${k} is not due yet`);
    }
    // ONE REBUILD (spec ruling #5228 point 1): a seat that refuses for readings the set lacks answers them; they are taken (each verified as
    // any reading) and the set is built again - a strict superset, which this seat and the seats that signed the first may sign (point 2)
    let set = readings, held = null;
    for (let pass = 0; pass < 2; pass++) {
      if (signal?.aborted) return refuse('this beat was given up or the feed stopped: nothing more is signed');   // nor the second signature of a rebuild (#7011)
      const id = certifiedPriceSampleId({ roundId: roundIdBytes, tick, readings: set });
      const idHex = toHex(id);
      // Persist own commitment BEFORE signing so this seat never equivocates (a strict superset of what it signed is no equivocation)
      const st = this.#stepSignCert(rh, k, idHex, set, n, c.grows);
      if (!st.ok) return refuse(st.why || 'this seat already signed another certified sample for that tick');
      const own = this.#sign(id);
      const { sigs: peerSigs, learned, missing } = await this.#askCertSign(roundIdBytes, {
        round: rh, kind: 'sample', k, attempt, readings: set, leaderSig: own.signature,
      }, { id, c, mem });
      for (const l of learned) {
        this.holdCertified({ round: rh, kind: 'sample', k, readings: l.readings, sigs: l.sigs });
      }
      held = this.holdCertified({ round: rh, kind: 'sample', k, readings: set, sigs: [own, ...peerSigs] });
      if (held.ok) break;
      const nowHeld = this.#heldCertified(rh, k);
      if (nowHeld) return { ok: true, ...nowHeld };
      if (!c.grows) break;   // a round of 39 builds once (kanban #5246)
      let added = 0;
      for (const m of missing) {
        if (!m || typeof m.key !== 'string' || set.some((r) => r.key === m.key)) continue;
        const r = this.reading({ round: rh, kind: 'sample', k, priceCents: m.priceCents, key: m.key, signature: m.signature });
        if (r && r.ok !== false) added++;
      }
      if (!added) break;
      const rebuilt = this.#counted(this.#heardAt(rh, k), (x) => ({ priceCents: x.priceCents }));
      if (!(rebuilt.length > set.length)) break;
      set = rebuilt;
    }
    if (!held || !held.ok) return held || refuse(`sample ${k} was not certified`);
    const kept = this.#heldCertified(rh, k);
    await this.#handOutCertified(roundIdBytes, { round: rh, kind: 'sample', k, readings: kept.readings, sigs: kept.sigs });
    return { ok: true, k, tick, priceCents: kept.priceCents, id: kept.id, readings: kept.readings, sigs: kept.sigs };
  }

  /** Lead certification of the pre-start 64-price tape (protocol 39 and 42+): rank 0 + pass-over. */
  async leadCertifiedTape(roundIdBytes, { attempt = 0, mem = {}, signal = null } = {}) {
    const rh = toHex(roundIdBytes);
    const c = this.#contract(roundIdBytes); if (!c.ok) return c;
    if (!c.certified) return refuse('that round does not use certified price samples');
    if (!this.#clock(c.contract).tape) return refuse('a market on a period takes no tape');
    const existing = this.certifiedTapes.get(rh);
    if (existing) return { ok: true, ...existing };
    const n = c.committee.length;
    const me = toHex(this.round.identity.pubkey || this.round.pubkey);
    const expectedLeader = toHex(c.committee[sampleLeaderIndex(0, n, attempt)]);
    if (me !== expectedLeader) return refuse(`this seat does not lead the tape at attempt ${attempt}`);
    const readings = this.#counted(this.#tapeHeard(rh), (x) => ({ prices: x.prices }));
    if (readings.length < c.needed) return refuse(`only ${readings.length} tape readings held, ${c.needed} needed`);
    const moment = this.#clock(c.contract).startMs - EVERY;
    if (attempt === 0 && readings.length < n && this.now() < moment + SERVE_AFTER_MS) {
      return refuse(`the tape waits until SERVE_AFTER_MS (${SERVE_AFTER_MS} ms) when fewer than ${n} readings are held`);
    }
    if (attempt > 0 && this.now() < moment + SERVE_AFTER_MS + attempt * this.certLeaderWaitMs) {
      return refuse(`pass-over attempt ${attempt} for the tape is not due yet`);
    }
    const id = certifiedPriceTapeId({ roundId: roundIdBytes, tick: 0, tapes: readings });
    const idHex = toHex(id);
    if (signal?.aborted) return refuse('this beat was given up or the feed stopped: nothing more is signed');
    const st = this.#stepSign(rh, 'cert:tape', idHex);
    if (!st.ok) return refuse('this seat already signed another certified tape for that round');
    const own = this.#sign(id);
    const { sigs: peerSigs, learned } = await this.#askCertSign(roundIdBytes, {
      round: rh, kind: 'tape', attempt, readings, leaderSig: own.signature,
    }, { id, c, mem });
    for (const l of learned) {
      this.holdCertified({ round: rh, kind: 'tape', readings: l.readings, sigs: l.sigs });
    }
    const nowHeld = this.certifiedTapes.get(rh);
    if (nowHeld) return { ok: true, ...nowHeld };
    const held = this.holdCertified({ round: rh, kind: 'tape', readings, sigs: [own, ...peerSigs] });
    if (!held.ok) return held;
    const kept = this.certifiedTapes.get(rh);
    await this.#handOutCertified(roundIdBytes, { round: rh, kind: 'tape', readings: kept.readings, sigs: kept.sigs });
    return { ok: true, tick: 0, prices: kept.prices, id: kept.id, readings: kept.readings, sigs: kept.sigs };
  }

  /** Lightweight certification sweep (protocol 39 and 42+): certify any due sample/tape on open certified price rounds (safe to call every 1 s). */
  async certify() {
    const now = this.now();
    const me = toHex(this.round.identity.pubkey || this.round.pubkey);
    const jobs = [];
    for (const r of this.#openPriceRounds()) {
      if (!certifiesPrices(r.contract)) continue;
      if (now < this.#clock(r.contract).startMs - EVERY) continue;
      jobs.push(this.#certifyDue(r.roundId, r.contract, now, me, this.ending).catch((e) => [['error', refuse(e.message)]]));
    }
    if (!jobs.length) return [];
    const out = [];
    for (const got of await Promise.all(jobs)) out.push(...got);
    return out;
  }

  /**
   * Since when this seat knows of a player in the round, or null (kanban #6917): `playerIn(roundIdBytes)` - an entry or a player's handout held here
   * - or another seat asked it to sign a later sample. A seat that says there is a player costs the round's ordinary work; none can say there is
   * none for another. A seat that cannot tell goes on as if there were one.
   */
  #playerSince(rid, rh) {
    if (!this.players.has(rh)) {
      let is = true; try { is = !!this.playerIn(rid); } catch { is = true; }
      if (!is) return null;
      this.players.set(rh, this.now());
    }
    return this.players.get(rh);
  }

  /** Protocol 39 and 42+: check any uncertified tape or sample due at `now` that this seat leads (primary or pass-over). */
  async #certifyDue(rid, contract, now, me, signal = null) {
    const rh = toHex(rid);
    const c = this.#contract(rid); if (!c.ok || !c.certified) return [];
    const n = contract.nodes.length;
    const myRank = contract.nodes.findIndex((k) => toHex(k) === me);
    if (myRank < 0) return [];
    const clock = this.#clock(contract), start = clock.startMs;
    const activeAttempt = (moment, count, k) => {
      if (myRank === sampleLeaderIndex(k, n, 0) && (count >= n || now >= moment + SERVE_AFTER_MS)) return 0;
      if (now >= moment + SERVE_AFTER_MS + this.certLeaderWaitMs) {
        const maxAttempt = Math.min(n - 1, Math.floor((now - (moment + SERVE_AFTER_MS)) / this.certLeaderWaitMs));
        for (let a = 1; a <= maxAttempt; a++) {
          if (sampleLeaderIndex(k, n, a) === myRank) return a;
        }
      }
      return -1;
    };
    const out = [];
    if (clock.tape && !this.certifiedTapes.has(rh)) {   // a market on a period takes no tape (kanban #5126)
      const t = this.#tape5(rh, c);
      if (t) {
        const att = activeAttempt(start - EVERY, t.readings.length, 0);
        const got = att >= 0 && !signal?.aborted ? await this.#leadPaced(rid, 'tape', t, c, (mem) => this.leadCertifiedTape(rid, { attempt: att, mem, signal })) : null;
        if (got) out.push(['cert-tape', got]);
      }
    }
    const old = [];
    for (const k of [...(this.heard.get(rh) || new Map()).keys()].sort((a, b) => a - b)) {
      if (signal?.aborted) break;   // this beat was given up (#7011): a newer one, or certify(), leads the rest
      if (this.#heldCertified(rh, k)) continue;
      if (clock.tape && k > CERT_ALWAYS_K) {   // a market shows its price to everyone, with or without an entry
        const since = this.#playerSince(rid, rh);
        // and of a late player's round only what he can still play: a run begins at the tick the round is at
        if (since === null || start + k * EVERY < since - PLAYER_BACK_MS) continue;
      }
      const s = this.#sample5(rh, rid, k, c);
      if (!s) continue;
      const att = activeAttempt(readingMoment(start, k), s.readings.length, k);
      if (att < 0) continue;
      const lead = () => (signal?.aborted ? null : this.#leadPaced(rid, k, s, c, (mem) => this.leadCertifiedSample(rid, k, { attempt: att, mem, signal })));
      const st = this.certAsks.get(`${rh}:${k}`);
      if (st && st.set === s && st.tries >= CERT_OLD_TRIES) { old.push({ k, lead }); continue; }
      const got = await lead();
      if (got) out.push([`cert-${k}`, got]);
    }
    if (old.length && !signal?.aborted) out.push(...await this.#askOld(rh, old));
    return out;
  }

  /**
   * THE FEED'S TIMERS (kanban #5155). Measured 12-16 on the live seats: sample 0 of an Up or Down window stood with 3 of 7 readings, so the
   * page showed no price to beat for the whole window - the seats had no reading of their own for its moment. The seat read the venue only
   * at the start of a beat, and a beat was set for the next 5 s mark only once the last one had ended: a beat that ran past a mark (a read
   * retried, posts waiting on a slow peer, many rounds) left that mark - and the next - with no reading at all, so the tape and the samples
   * of those moments could not be signed by this seat. The reads now have their own timer, one each 5 s mark whatever the beat is doing;
   * the beat follows a little after the mark and takes the reading already made. Returns stop().
   */
  run({ setTimer = setTimeout, clearTimer = clearTimeout, clock = () => Date.now(), report = () => {}, thread = false } = {}) {
    let stopped = false, readT = null, beatT = null, lastRead = null;
    const next = (lead) => EVERY - (clock() % EVERY) + lead;
    const unref = (t) => { if (t && typeof t.unref === 'function') t.unref(); return t; };
    // kanban #5170: the venue is read on a thread of its own (startThread) when the seat asks for it; here the timer only takes its readings
    if (thread) this.startThread(typeof thread === 'object' ? thread : {});
    const reads = () => {
      readT = unref(setTimer(() => {
        if (stopped) return;
        reads();
        if (this.thread) { this.#drain(); return; }
        // A LATE TIMER, COUNTED (kanban #5170): a seat's thread held past a mark fires this timer only at the next one, and the moment
        // between had no read and no line - now it is counted and said with the reads that failed
        const now = this.now(), at = grid(now);
        if (lastRead !== null && at > lastRead + EVERY) this.#miss(at, now, 'the reading timer fired late: the seat\'s thread was busy past the mark', (at - lastRead) / EVERY - 1);
        if (lastRead === null || at > lastRead) lastRead = at;
        this.read().catch(() => null);
      }, next(READ_AFTER_MARK_MS)));
    };
    // THE BEAT DOES NOT WAIT FOR THE ONE BEFORE (kanban #7011, measured 12-23 on the live seats). A beat ends only once every post is answered
    // (up to 5 s) and every certificate it leads has been asked, and the next was set only then: 6-12 % of the seats' own readings were signed
    // one mark late with the seat not standing still, and about a fifth of the prices reached a page after their tick. Now the next mark's beat is
    // set first. At most BEATS_OPEN_MAX run at once, the oldest is given up. Nothing is signed twice: a reading is kept as it is signed
    // (`mine`), a seat's certificate signature is held to one set (#stepSignCert) and one ask runs a slot at a time (#leadPaced).
    const open = [];   // the beats still running, oldest first
    const ending = new AbortController();   // aborted by stop(): a sweep of certify() still under way signs nothing more either
    this.ending = ending.signal;
    const beats = () => {
      beatT = unref(setTimer(async () => {
        if (stopped) return;
        beats();
        const giveUp = new AbortController();
        open.push(giveUp);
        while (open.length > BEATS_OPEN_MAX) open.shift().abort();
        const out = await this.beat({ signal: giveUp.signal }).catch((e) => [['error', refuse(e.message)]]);
        const at = open.indexOf(giveUp); if (at >= 0) open.splice(at, 1);
        try { report(out); } catch { /* a report never stops the beat */ }
      }, next(BEAT_AFTER_MARK_MS)));
    };
    reads(); beats();
    return () => { stopped = true; clearTimer(readT); clearTimer(beatT); ending.abort(); for (const b of open.splice(0)) b.abort(); this.stopThread(); };
  }
}
