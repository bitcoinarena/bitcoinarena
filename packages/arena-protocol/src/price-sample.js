// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PRICE A RUN PLAYS AGAINST, SIGNED BY THE COMMITTEE (§11). "PriceSample { tick, price_cents, attestation }
// ... `attestation` is the game/verify committee's signature over (round_id, tick, price_cents): the committee nodes publish
// one attested sample every 5 s of round time from the contract's named feed - and, with the first, the 64 samples before
// start_time from the feed's history ... The player never chooses the price."
//
// DECIDED HERE (the spec names the fields, not the bytes): each seat signs the sample's id with its node key (BIP-340), and
// an attestation is the list of those signatures - it stands when at least `threshold` distinct keys of the round's
// committee signed it. The 64 prices before the start are one PriceTape object under its own tag, signed the same way.
// The signatures sit BESIDE the object, as for a checkpoint receipt, so an id never changes when it is signed.
import { Writer, Reader } from './encode.js';
import { taggedHash, toHex, fromHex } from './hash.js';
import { isBytes32 } from './bytes.js';
import {
  PROTOCOL_VERSION, CERTIFIED_SAMPLE_VERSION, speaksVersion,
  TYPE_PRICE_SAMPLE, TYPE_PRICE_TAPE, TYPE_CERTIFIED_PRICE_SAMPLE, TYPE_CERTIFIED_PRICE_TAPE, TAG,
} from './constants.js';
import { ticksForMs } from './tick.js';

/** One sample every 5 s of round time (§11); the tape before the start is 64 of them. */
export const PRICE_SAMPLE_EVERY_MS = 5000;
export const PRICE_TAPE_LENGTH = 64;

// isBytes32 imported from bytes.js
const cents = (p) => { if (!Number.isInteger(p) || p <= 0 || p > 0x7fffffff) throw new Error('a price is a whole, positive number of cents'); return p; };

export function encodePriceSample({ roundId, tick, priceCents }) {
  if (!isBytes32(roundId)) throw new Error('a price sample names its 32-byte round');
  const w = new Writer();
  w.u8(TYPE_PRICE_SAMPLE); w.u16(PROTOCOL_VERSION);
  w.bytes32(roundId); w.u32(tick); w.i32(cents(priceCents));
  return w.finish();
}
export function decodePriceSample(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_PRICE_SAMPLE) throw new Error('not a price sample');
  if (!speaksVersion(r.u16())) throw new Error('unknown protocol version');
  const s = { roundId: r.bytes32(), tick: r.u32(), priceCents: r.i32() };
  if (r.at !== bytes.length) throw new Error('trailing bytes after the price sample');
  return s;
}
export const priceSampleId = (s) => taggedHash(TAG.priceSample, encodePriceSample(s));

/** The 64 prices before the start (§11), oldest first, as the run's first batch carries them at `tick`. */
export function encodePriceTape({ roundId, tick, prices }) {
  if (!isBytes32(roundId)) throw new Error('a price tape names its 32-byte round');
  if (!Array.isArray(prices) || prices.length !== PRICE_TAPE_LENGTH) throw new Error(`a price tape is ${PRICE_TAPE_LENGTH} prices`);
  const w = new Writer();
  w.u8(TYPE_PRICE_TAPE); w.u16(PROTOCOL_VERSION);
  w.bytes32(roundId); w.u32(tick);
  for (const p of prices) w.i32(cents(p));
  return w.finish();
}
export const priceTapeId = (t) => taggedHash(TAG.priceTape, encodePriceTape(t));

/**
 * AN ATTESTATION STANDS when at least `threshold` distinct keys of `committee` (x-only, 32 bytes each) signed `id`.
 * `sigs`: [{ key, signature }] (Uint8Array or hex); `verify(signature, message, key)` is BIP-340, injected as everywhere.
 * Answers { ok, signed: [keys that verified], why }. A key outside the committee, a second signature by one key, or a
 * signature that does not verify counts nothing - it never refuses the others.
 */
export function priceAttestationStands({ id, sigs, committee, threshold, verify }) {
  if (!isBytes32(id)) return { ok: false, signed: [], why: 'no 32-byte id to check' };
  if (!Number.isInteger(threshold) || threshold < 1) return { ok: false, signed: [], why: 'no threshold' };
  if (typeof verify !== 'function') return { ok: false, signed: [], why: 'checking a signature needs a verifier, and none was injected' };
  const members = new Set((committee || []).map((k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k))));
  const signed = new Set();
  // kanban #1730: A KEY IS TRIED AT MOST ONCE PER COMMITTEE MEMBER - counted before its signature is verified, so the whole list
  // costs at most n x n BIP-340 checks (49 for 7), however long it is. Before, a key skipped only once a signature of it had
  // VERIFIED: a list repeating one committee key with junk signatures cost one verify per entry, and one POST /price-attested of
  // 3,000 copies held a seat's thread 2.7 s (8 MiB about 30 s). Not once per key: a list merged from the seats' own answers
  // (game-market collect, one entry a seat) may carry a liar's junk under an honest key BEFORE that key's real signature, and
  // the real one must still count - at most n entries come from n seats, so the budget never drops it.
  const tried = new Map();
  for (const s of sigs || []) {
    // kanban #1489 / #1530 / #1566: a signature that is not 64 bytes (as 128 hex or bytes), an odd-length or 1-char hex, a malformed
    // entry - counts nothing and never throws out of here, so one bad seat never hides the result the others signed.
    // kanban #1958 / #1997: a key is a 64-hex string or a Uint8Array of 32 bytes, nothing else - decoded only then. toHex on any
    // other value loops to its .length (a JSON key { "length": 4294967295 } held the seat's one thread), and a JSON array of the
    // 32 bytes counted here while price-feed dropped it, so a seat kept a sample that stood with no signature at all.
    if (!s || typeof s !== 'object') continue;
    let key, sig;
    if (typeof s.key === 'string') { if (!/^[0-9a-f]{64}$/i.test(s.key)) continue; key = s.key.toLowerCase(); }
    else if (isBytes32(s.key)) key = toHex(s.key);
    else continue;
    if (!members.has(key) || signed.has(key) || (tried.get(key) || 0) >= members.size) continue;
    if (typeof s.signature === 'string') { if (!/^[0-9a-f]{128}$/i.test(s.signature)) continue; sig = fromHex(s.signature.toLowerCase()); }
    else if (s.signature instanceof Uint8Array && s.signature.length === 64) sig = s.signature;
    else continue;
    tried.set(key, (tried.get(key) || 0) + 1);
    let good = false;
    try { good = !!verify(sig, id, fromHex(key)); } catch { good = false; }
    if (good) signed.add(key);
  }
  return signed.size >= threshold ? { ok: true, signed: [...signed] }
    : { ok: false, signed: [...signed], why: `${signed.size} of the committee signed it, ${threshold} are needed` };
}

// ---------------------------------------------------------------------------------------------------------------------------
// PROTOCOL 5: THE MEDIAN OF SIGNED READINGS (RULED 2026-10-14 ~21:50Z: "Build A as protocol 5 ... each seat
// signs the price it read, and the sample is the median of five signed readings. Nobody proposes a price, so nobody chooses
// BULLS, BEARS, or FLAT."). Measured before it: rounds 6b51be20 / a45f2ae5 were signed FLAT by 7 seats with both ends at
// $81,766.45 while the run traded $81,713-81,838 - the proposing seat's price, which the others signed within a tolerance.
//
// DECIDED HERE:
//   A READING is one seat's own price for one moment: priceReadingId = taggedHash(PriceReading, round_id || u32 tick || i32
//     cents), BIP-340 with that seat's node key. A seat signs only its own reading; nobody signs anyone else's price.
//   A SAMPLE (protocol 5) is a tick and at least `threshold` readings by DISTINCT keys of the round's committee; its price is
//     the MEDIAN of all the readings it carries: sorted ascending, an odd count the middle one, an even count the LOWER middle
//     (a reading somebody actually signed - never an average no seat read). priceSampleStands5 verifies every signature, the
//     keys and the count and recomputes the median: a stated price is never trusted. A forged reading, a second reading by one
//     key or a key outside the committee refuses the sample (it is not quietly dropped): the readings a sample carries are
//     exactly the ones its price is the median of.
//   THE TAPE (the 64 prices before the start): each seat signs ITS WHOLE TAPE once - taggedHash(PriceTapeReading, round_id ||
//     u32 tick || 64 x i32 cents), its own readings of the 64 moments - and the tape's price at each position is the median of
//     that position over at least `threshold` such tapes (priceTapeStands5). One signature a seat instead of 64: a tape of seven
//     seats is 7 x 352 bytes in a batch, where 64 signed moments a seat would be 7 x 64 x 100 = 44.8 kB - most of a batch -
//     for the same check. A seat that did not read every moment signs no tape (it fills no gap with an older price, as the
//     interim's C), so every position of a standing tape is the median of the same >= threshold seats.
//   AN OUTLIER CANNOT MOVE IT: with at most n - threshold (2 of 7) seats lying, the median of >= threshold (5) readings has at
//     least two honest readings at or above it and at or below it - it lies within the honest seats' range.
//   WHAT IS LEFT: whoever assembles a sample from more than `threshold` readings may leave some out; the median of any 5 of 7
//     is still one of the middle readings (the 3rd to 5th of the seven), all within the honest range. A seat's RoundResult takes
//     every reading of the committee it holds or can fetch (price-feed.js), so the seats agree on the same set.
// ---------------------------------------------------------------------------------------------------------------------------

export function encodePriceReading({ roundId, tick, priceCents }) {
  if (!isBytes32(roundId)) throw new Error('a price reading names its 32-byte round');
  const w = new Writer();
  w.bytes32(roundId); w.u32(tick); w.i32(cents(priceCents));
  return w.finish();
}
export const priceReadingId = (x) => taggedHash(TAG.priceReading, encodePriceReading(x));

export function encodePriceTapeReading({ roundId, tick, prices }) {
  if (!isBytes32(roundId)) throw new Error('a tape reading names its 32-byte round');
  if (!Array.isArray(prices) || prices.length !== PRICE_TAPE_LENGTH) throw new Error(`a tape reading is ${PRICE_TAPE_LENGTH} prices`);
  const w = new Writer();
  w.bytes32(roundId); w.u32(tick);
  for (const p of prices) w.i32(cents(p));
  return w.finish();
}
export const priceTapeReadingId = (x) => taggedHash(TAG.priceTapeReading, encodePriceTapeReading(x));

/** THE MEDIAN (protocol 5): sorted ascending, an odd count the middle one, an even count the lower middle. */
export function medianOf(values) {
  if (!Array.isArray(values) || !values.length) throw new Error('the median of nothing');
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
}

const readingKeyHex = (k) => (typeof k === 'string' ? k.toLowerCase() : k instanceof Uint8Array ? toHex(k) : '');
const readingBytes = (x) => (typeof x === 'string' ? (/^([0-9a-f]{2})*$/i.test(x) ? fromHex(x.toLowerCase()) : new Uint8Array(0)) : x instanceof Uint8Array ? x : new Uint8Array(0));

// the signed readings of one sample or tape, checked one by one: every one is the committee's, by a key not seen before in it,
// and verifies - or the whole is refused, by name
function readingsStand({ list, idOf, committee, threshold, verify, what }) {
  if (!Number.isInteger(threshold) || threshold < 1) return { ok: false, why: 'no threshold' };
  if (typeof verify !== 'function') return { ok: false, why: 'checking a signature needs a verifier, and none was injected' };
  if (!Array.isArray(list)) return { ok: false, why: `a ${what} carries its signed readings` };
  const members = new Set((committee || []).map(readingKeyHex));
  const seen = new Set();
  for (const x of list) {
    const key = readingKeyHex(x && x.key);
    if (!/^[0-9a-f]{64}$/.test(key)) return { ok: false, why: `a reading of the ${what} names no 32-byte key` };
    if (!members.has(key)) return { ok: false, why: `a reading of the ${what} is signed by ${key.slice(0, 16)}, not a key of the round's committee` };
    if (seen.has(key)) return { ok: false, why: `two readings of the ${what} are signed by one key, ${key.slice(0, 16)}: a seat reads once` };
    let id; try { id = idOf(x); } catch (e) { return { ok: false, why: `a reading of the ${what} by ${key.slice(0, 16)}: ${e.message}` }; }
    const sig = readingBytes(x.signature);
    let good = false;
    try { good = sig.length === 64 && !!verify(sig, id, fromHex(key)); } catch { good = false; }
    if (!good) return { ok: false, why: `the reading of the ${what} by ${key.slice(0, 16)} does not verify` };
    seen.add(key);
  }
  if (seen.size < threshold) return { ok: false, why: `${seen.size} of the committee's readings, ${threshold} are needed` };
  return { ok: true, signed: [...seen] };
}

/**
 * A PROTOCOL-5 SAMPLE STANDS when it carries at least `threshold` readings (`readings`: [{ key, priceCents, signature }], hex
 * or bytes) of `tick`, each signed by its own distinct key of `committee`. Answers { ok, priceCents (their median), count,
 * signed } or { ok: false, why }. It never takes a price it is told: the price is the median it computes.
 */
export function priceSampleStands5({ roundId, tick, readings, committee, threshold, verify }) {
  if (!isBytes32(roundId)) return { ok: false, why: 'no 32-byte round to check' };
  if (!Number.isInteger(tick) || tick < 0) return { ok: false, why: 'a sample names its tick' };
  const s = readingsStand({ list: readings, idOf: (x) => priceReadingId({ roundId, tick, priceCents: x.priceCents }), committee, threshold, verify, what: `sample at tick ${tick}` });
  if (!s.ok) return s;
  return { ok: true, priceCents: medianOf(readings.map((x) => x.priceCents)), count: readings.length, signed: s.signed };
}

/**
 * A PROTOCOL-5 TAPE STANDS when it carries at least `threshold` whole tapes (`tapes`: [{ key, prices (64 cents), signature }])
 * by distinct keys of `committee`; its price at each position is the median of that position. Answers { ok, prices, count,
 * signed } or { ok: false, why }.
 */
export function priceTapeStands5({ roundId, tick = 0, tapes, committee, threshold, verify }) {
  if (!isBytes32(roundId)) return { ok: false, why: 'no 32-byte round to check' };
  const s = readingsStand({ list: tapes, idOf: (x) => priceTapeReadingId({ roundId, tick, prices: x.prices }), committee, threshold, verify, what: 'tape' });
  if (!s.ok) return s;
  const prices = Array.from({ length: PRICE_TAPE_LENGTH }, (_, i) => medianOf(tapes.map((x) => x.prices[i])));
  return { ok: true, prices, count: tapes.length, signed: s.signed };
}

/** Sample k of a run (k = 0, 1, ... every 5 s of round time) is applied at this tick - the network's tick rate (tick.js). */
export const sampleTick = (k) => Number(ticksForMs(BigInt(k) * BigInt(PRICE_SAMPLE_EVERY_MS)).ticks);

/** Sample index k for tick t: the k with sampleTick(k) <= t < sampleTick(k + 1) (exact inverse of sampleTick). */
export function sampleIndexForTick(tick) {
  if (!Number.isInteger(tick) || tick < 0) throw new Error('a tick is a non-negative integer');
  const step = sampleTick(1);
  let k = Math.floor(tick / step);
  while (k > 0 && sampleTick(k) > tick) k--;
  while (sampleTick(k + 1) <= tick) k++;
  return k;
}

/**
 * The committee rank that leads certification for sample index `k` (or 0 for the tape):
 * `(k + attempt) mod n` where `attempt = 0` is the primary leader and `attempt >= 1` is pass-over.
 */
export function sampleLeaderIndex(k, committeeSize, attempt = 0) {
  if (!Number.isInteger(k) || k < 0) throw new Error('a sample index is a non-negative integer');
  if (!Number.isInteger(committeeSize) || committeeSize < 1) throw new Error('a committee has at least one seat');
  if (!Number.isInteger(attempt) || attempt < 0) throw new Error('an attempt is a non-negative integer');
  return (k + attempt) % committeeSize;
}

// ---------------------------------------------------------------------------------------------------------------------------
// PROTOCOL 39 AND 42+ (kanban #3864, RULED 2026-11-28 comment 11911; on 2.0 42, kanban #5109 ruling 14897): ONE COMMITTEE-CERTIFIED PRICE SAMPLE PER TICK.
// Leader for tick t (sample index k): rank k mod n. At serve time (SERVE_AFTER_MS), builds the sample from ALL readings of t
// it holds (>= threshold), sorted canonically by committee key, and signs H(round_id, tick, sorted (key, reading_id) pairs).
// Another seat countersigns only if every reading verifies under a distinct committee key, the set contains every reading of
// tick t that seat holds, and it has signed no other sample for tick t. Threshold (leader + countersignatures) certifies the
// sample; its price is the lower-middle median of exactly that set. Signing two different samples for one tick is slashable
// equivocation (slash.js TWO_CERTIFIED_SAMPLES). The pre-start 64-price tape follows the same rule (rank 0, certified tape).
// ---------------------------------------------------------------------------------------------------------------------------

const cmp32 = (a, b) => { for (let i = 0; i < 32; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };

/** Canonical encoding of a certified price sample's signed body: round_id, tick, and sorted (key, readingId) pairs. */
export function encodeCertifiedPriceSample({ roundId, tick, readings, entries }) {
  if (!isBytes32(roundId)) throw new Error('a certified price sample names its 32-byte round');
  if (!Number.isInteger(tick) || tick < 0) throw new Error('a certified price sample names its tick');
  const src = Array.isArray(entries) ? entries : readings;
  if (!Array.isArray(src) || !src.length) throw new Error('a certified price sample carries its readings');
  const norm = src.map((x) => {
    const key = readingBytes(x && x.key);
    if (!isBytes32(key)) throw new Error('a reading of a certified sample names a 32-byte key');
    const rid = x && x.readingId !== undefined
      ? readingBytes(x.readingId)
      : priceReadingId({ roundId, tick, priceCents: x.priceCents });
    if (!isBytes32(rid)) throw new Error('a reading id is 32 bytes');
    return { key, rid, keyHex: toHex(key) };
  }).sort((a, b) => cmp32(a.key, b.key));
  for (let i = 1; i < norm.length; i++) {
    if (norm[i - 1].keyHex === norm[i].keyHex) throw new Error('each committee key appears once in a certified sample');
  }
  const w = new Writer();
  w.u8(TYPE_CERTIFIED_PRICE_SAMPLE);
  w.u16(CERTIFIED_SAMPLE_VERSION);
  w.bytes32(roundId);
  w.u32(tick);
  w.vec(norm, (x, ww) => { ww.bytes32(x.key); ww.bytes32(x.rid); });
  return w.finish();
}

export function decodeCertifiedPriceSample(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_CERTIFIED_PRICE_SAMPLE) throw new Error('not a certified price sample');
  const v = r.u16();
  if (v !== CERTIFIED_SAMPLE_VERSION || !speaksVersion(v)) throw new Error(`certified price sample version ${v}`);
  const roundId = r.bytes32();
  const tick = r.u32();
  const entries = r.vec((rr) => ({ key: rr.bytes32(), readingId: rr.bytes32() }));
  r.end();
  if (!entries.length) throw new Error('a certified price sample carries its readings');
  for (let i = 1; i < entries.length; i++) {
    if (cmp32(entries[i - 1].key, entries[i].key) >= 0) throw new Error('a certified price sample\'s keys are ascending and unique');
  }
  return { roundId, tick, entries };
}

export const certifiedPriceSampleId = (s) => taggedHash(
  TAG.certifiedPriceSample,
  s instanceof Uint8Array ? (decodeCertifiedPriceSample(s), s) : encodeCertifiedPriceSample(s),
);

/** One seat's signature over a certified price sample, as portable slash evidence (exact shape of encodeSignedLockSet). */
export function encodeSignedCertifiedPriceSample({ sample, sig }) {
  const sampleBytes = sample instanceof Uint8Array ? (decodeCertifiedPriceSample(sample), sample) : encodeCertifiedPriceSample(sample);
  const s = readingBytes(sig);
  if (s.length !== 64) throw new Error('a certified price sample signature is 64 bytes');
  const w = new Writer();
  w.u16(sampleBytes.length); w.bytes(sampleBytes); w.bytes(s, 64);
  return w.finish();
}

/**
 * ARE TWO CERTIFIED SAMPLES NESTED? (spec ruling #5228 point 4): true when every (key, reading) of the smaller is in the larger and the larger
 * holds more - a seat that signed a strict superset of a set it signed for the tick committed no offence. Takes two decoded samples.
 */
export function certifiedSamplesNested(a, b) {
  const of = (s) => new Set(s.entries.map((e) => `${toHex(e.key)}:${toHex(e.readingId)}`));
  const x = of(a), y = of(b);
  if (x.size === y.size) return false;
  const [small, big] = x.size < y.size ? [x, y] : [y, x];
  for (const e of small) if (!big.has(e)) return false;
  return true;
}

export function decodeSignedCertifiedPriceSample(bytes) {
  const r = new Reader(bytes);
  const sampleBytes = r.bytes(r.u16());
  const sample = decodeCertifiedPriceSample(sampleBytes);
  const sig = r.bytes(64);
  r.end();
  return { sample, sampleBytes, sig };
}

/** Canonical encoding of a certified price tape's signed body: round_id, tick, and sorted (key, tapeReadingId) pairs. */
export function encodeCertifiedPriceTape({ roundId, tick = 0, tapes, entries }) {
  if (!isBytes32(roundId)) throw new Error('a certified price tape names its 32-byte round');
  if (!Number.isInteger(tick) || tick < 0) throw new Error('a certified price tape names its tick');
  const src = Array.isArray(entries) ? entries : tapes;
  if (!Array.isArray(src) || !src.length) throw new Error('a certified price tape carries its tape readings');
  const norm = src.map((x) => {
    const key = readingBytes(x && x.key);
    if (!isBytes32(key)) throw new Error('a reading of a certified tape names a 32-byte key');
    const rid = x && x.readingId !== undefined
      ? readingBytes(x.readingId)
      : priceTapeReadingId({ roundId, tick, prices: x.prices });
    if (!isBytes32(rid)) throw new Error('a tape reading id is 32 bytes');
    return { key, rid, keyHex: toHex(key) };
  }).sort((a, b) => cmp32(a.key, b.key));
  for (let i = 1; i < norm.length; i++) {
    if (norm[i - 1].keyHex === norm[i].keyHex) throw new Error('each committee key appears once in a certified tape');
  }
  const w = new Writer();
  w.u8(TYPE_CERTIFIED_PRICE_TAPE);
  w.u16(CERTIFIED_SAMPLE_VERSION);
  w.bytes32(roundId);
  w.u32(tick);
  w.vec(norm, (x, ww) => { ww.bytes32(x.key); ww.bytes32(x.rid); });
  return w.finish();
}

export function decodeCertifiedPriceTape(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_CERTIFIED_PRICE_TAPE) throw new Error('not a certified price tape');
  const v = r.u16();
  if (v !== CERTIFIED_SAMPLE_VERSION || !speaksVersion(v)) throw new Error(`certified price tape version ${v}`);
  const roundId = r.bytes32();
  const tick = r.u32();
  const entries = r.vec((rr) => ({ key: rr.bytes32(), readingId: rr.bytes32() }));
  r.end();
  if (!entries.length) throw new Error('a certified price tape carries its tape readings');
  for (let i = 1; i < entries.length; i++) {
    if (cmp32(entries[i - 1].key, entries[i].key) >= 0) throw new Error('a certified price tape\'s keys are ascending and unique');
  }
  return { roundId, tick, entries };
}

export const certifiedPriceTapeId = (t) => taggedHash(
  TAG.certifiedPriceTape,
  t instanceof Uint8Array ? (decodeCertifiedPriceTape(t), t) : encodeCertifiedPriceTape(t),
);

/** One seat's signature over a certified price tape, as portable slash evidence. */
export function encodeSignedCertifiedPriceTape({ tape, sig }) {
  const tapeBytes = tape instanceof Uint8Array ? (decodeCertifiedPriceTape(tape), tape) : encodeCertifiedPriceTape(tape);
  const s = readingBytes(sig);
  if (s.length !== 64) throw new Error('a certified price tape signature is 64 bytes');
  const w = new Writer();
  w.u16(tapeBytes.length); w.bytes(tapeBytes); w.bytes(s, 64);
  return w.finish();
}

export function decodeSignedCertifiedPriceTape(bytes) {
  const r = new Reader(bytes);
  const tapeBytes = r.bytes(r.u16());
  const tape = decodeCertifiedPriceTape(tapeBytes);
  const sig = r.bytes(64);
  r.end();
  return { tape, tapeBytes, sig };
}

/**
 * A CERTIFIED PRICE SAMPLE STANDS (protocol 39 and 42+, kanban #3864) when:
 *   1. every reading verifies under a distinct key of `committee` and there are at least `threshold` of them (priceSampleStands5), AND
 *   2. at least `threshold` distinct keys of `committee` signed certifiedPriceSampleId({ roundId, tick, readings }).
 * Its price is the lower-middle median of exactly that certified set.
 */
export function certifiedPriceSampleStands({ roundId, tick, readings, sigs, committee, threshold, verify }) {
  if (!isBytes32(roundId)) return { ok: false, why: 'no 32-byte round to check' };
  if (!Number.isInteger(tick) || tick < 0) return { ok: false, why: 'a certified sample names its tick' };
  const r = priceSampleStands5({ roundId, tick, readings, committee, threshold, verify });
  if (!r.ok) return r;
  let id;
  try { id = certifiedPriceSampleId({ roundId, tick, readings }); } catch (e) { return { ok: false, why: e.message }; }
  const c = priceAttestationStands({ id, sigs, committee, threshold, verify });
  if (!c.ok) return { ok: false, why: `the certified sample at tick ${tick} lacks committee certification: ${c.why}` };
  return { ok: true, id, priceCents: r.priceCents, count: r.count, signed: r.signed, certSigners: c.signed };
}

/** A CERTIFIED PRICE TAPE STANDS (protocol 39 and 42+, kanban #3864): same rule over the 64-price tape readings. */
export function certifiedPriceTapeStands({ roundId, tick = 0, tapes, sigs, committee, threshold, verify }) {
  if (!isBytes32(roundId)) return { ok: false, why: 'no 32-byte round to check' };
  if (!Number.isInteger(tick) || tick < 0) return { ok: false, why: 'a certified tape names its tick' };
  const r = priceTapeStands5({ roundId, tick, tapes, committee, threshold, verify });
  if (!r.ok) return r;
  let id;
  try { id = certifiedPriceTapeId({ roundId, tick, tapes }); } catch (e) { return { ok: false, why: e.message }; }
  const c = priceAttestationStands({ id, sigs, committee, threshold, verify });
  if (!c.ok) return { ok: false, why: `the certified tape at tick ${tick} lacks committee certification: ${c.why}` };
  return { ok: true, id, prices: r.prices, count: r.count, signed: r.signed, certSigners: c.signed };
}

/**
 * Given two conflicting certified price samples for the same (roundId, tick), find every seat that signed both
 * and return portable signed evidence pairs `{ key, a, b }` for slash.js twoCertifiedSamplesProof / slashHoldsOnTwoCertifiedSamples.
 */
export function findCertifiedSampleEquivocation(certA, certB, { verify } = {}) {
  if (typeof verify !== 'function') return { ok: false, why: 'checking equivocation needs a verifier, and none was injected' };
  if (!certA || !certB) return { ok: false, why: 'two certified samples are needed' };
  let bytesA, bytesB, idA, idB;
  try {
    bytesA = encodeCertifiedPriceSample({ roundId: certA.roundId, tick: certA.tick, readings: certA.readings, entries: certA.entries });
    bytesB = encodeCertifiedPriceSample({ roundId: certB.roundId, tick: certB.tick, readings: certB.readings, entries: certB.entries });
    idA = certifiedPriceSampleId(bytesA);
    idB = certifiedPriceSampleId(bytesB);
  } catch (e) { return { ok: false, why: e.message }; }
  if (toHex(certA.roundId) !== toHex(certB.roundId)) return { ok: false, why: 'those certified samples are for different rounds' };
  if (certA.tick !== certB.tick) return { ok: false, why: 'those certified samples are for different ticks' };
  if (toHex(idA) === toHex(idB)) return { ok: false, why: 'those are the same certified sample' };
  const verifiedMap = (sigs, id) => {
    const m = new Map();
    for (const s of sigs || []) {
      const k = readingKeyHex(s && s.key);
      if (!/^[0-9a-f]{64}$/.test(k) || m.has(k)) continue;
      const sig = readingBytes(s.signature ?? s.sig);
      if (sig.length !== 64) continue;
      let ok = false;
      try { ok = !!verify(sig, id, fromHex(k)); } catch { ok = false; }
      if (ok) m.set(k, sig);
    }
    return m;
  };
  const mapA = verifiedMap(certA.sigs, idA);
  const mapB = verifiedMap(certB.sigs, idB);
  const offenders = [];
  for (const [k, sigA] of mapA) {
    const sigB = mapB.get(k);
    if (!sigB) continue;
    offenders.push({
      key: fromHex(k),
      a: encodeSignedCertifiedPriceSample({ sample: bytesA, sig: sigA }),
      b: encodeSignedCertifiedPriceSample({ sample: bytesB, sig: sigB }),
    });
  }
  if (!offenders.length) return { ok: false, why: 'no signer verified on both certified samples' };
  offenders.sort((x, y) => cmp32(x.key, y.key));
  return { ok: true, offenders };
}

/** Twin of findCertifiedSampleEquivocation for certified price tapes. */
export function findCertifiedTapeEquivocation(certA, certB, { verify } = {}) {
  if (typeof verify !== 'function') return { ok: false, why: 'checking equivocation needs a verifier, and none was injected' };
  if (!certA || !certB) return { ok: false, why: 'two certified tapes are needed' };
  let bytesA, bytesB, idA, idB;
  try {
    bytesA = encodeCertifiedPriceTape({ roundId: certA.roundId, tick: certA.tick ?? 0, tapes: certA.tapes || certA.readings, entries: certA.entries });
    bytesB = encodeCertifiedPriceTape({ roundId: certB.roundId, tick: certB.tick ?? 0, tapes: certB.tapes || certB.readings, entries: certB.entries });
    idA = certifiedPriceTapeId(bytesA);
    idB = certifiedPriceTapeId(bytesB);
  } catch (e) { return { ok: false, why: e.message }; }
  if (toHex(certA.roundId) !== toHex(certB.roundId)) return { ok: false, why: 'those certified tapes are for different rounds' };
  if ((certA.tick ?? 0) !== (certB.tick ?? 0)) return { ok: false, why: 'those certified tapes are for different ticks' };
  if (toHex(idA) === toHex(idB)) return { ok: false, why: 'those are the same certified tape' };
  const verifiedMap = (sigs, id) => {
    const m = new Map();
    for (const s of sigs || []) {
      const k = readingKeyHex(s && s.key);
      if (!/^[0-9a-f]{64}$/.test(k) || m.has(k)) continue;
      const sig = readingBytes(s.signature ?? s.sig);
      if (sig.length !== 64) continue;
      let ok = false;
      try { ok = !!verify(sig, id, fromHex(k)); } catch { ok = false; }
      if (ok) m.set(k, sig);
    }
    return m;
  };
  const mapA = verifiedMap(certA.sigs, idA);
  const mapB = verifiedMap(certB.sigs, idB);
  const offenders = [];
  for (const [k, sigA] of mapA) {
    const sigB = mapB.get(k);
    if (!sigB) continue;
    offenders.push({
      key: fromHex(k),
      a: encodeSignedCertifiedPriceTape({ tape: bytesA, sig: sigA }),
      b: encodeSignedCertifiedPriceTape({ tape: bytesB, sig: sigB }),
    });
  }
  if (!offenders.length) return { ok: false, why: 'no signer verified on both certified tapes' };
  offenders.sort((x, y) => cmp32(x.key, y.key));
  return { ok: true, offenders };
}

/** The tape's unit is 256 a dollar (batch.js); a signed price is in cents. One rule, rounded half up, on both sides. */
export const centsToTapeUnits = (c) => Math.floor((c * 256 + 50) / 100);

/**
 * THE PRICES A BATCH PLAYED, CHECKED AGAINST THE COMMITTEE'S SIGNATURES (§11): every attestation the batch
 * carries must stand (`priceAttestationStands`) for this round, and the sample (or the tape) at its tick must be its price in
 * the tape's unit. `require`: also refuse a sample or a tape that carries no attestation (a round whose contract names a
 * feed - slice 3). Answers { ok, attested: n } or { ok: false, why }.
 *
 * `median` (protocol 5..38 - the ROUND's version says it, constants.js mediansPrices): the batch's prices are kind 2
 * samples [tick, 2, cents, [[key, cents, sig]]] and a kind 3 tape [tick, 3, prices, [[key, prices, sig]]] - the seats' own
 * signed readings - and each stands by priceSampleStands5 / priceTapeStands5, its stated price only when it IS the median of
 * them.
 *
 * `certified` (protocol 39, and 42+ on 2.0 - kanban #3864, #5109 - constants.js certifiesPrices): the batch's prices are kind 4 certified samples
 * [tick, 4, cents, readings, certSigs] and a kind 5 certified tape [tick, 5, prices, tapeReadings, certSigs]. Player-assembled
 * kind 2 / kind 3 samples and proposed kind 0 / kind 1 samples are refused.
 *
 * `heldSize` (42 and on, spec ruling #5228 point 3, kanban #5246): (tick) => the number of readings of the largest certified sample the seat knows
 * for that tick, or 0. A kind 4 sample carrying fewer readings is refused: the set with the most readings stands, so a player cannot pick the
 * smaller set's median once the larger is known. A batch accepted before the larger appeared stands (#4429).
 */
export function checkBatchPrices({ batch, roundId, committee, threshold, verify, require = false, median = false, certified = false, heldSize = null }) {
  const attests = batch.attests || [];
  const at = (list, tick) => (list || []).filter((x) => x[0] === tick);
  const isTape = (kind) => kind === 1 || kind === 3 || kind === 5;
  for (const [tick, kind, cents, sigs, certSigs] of attests) {
    let prices;   // what the batch must have played at that tick, in cents
    if (certified) {
      if (kind !== 4 && kind !== 5) {
        return {
          ok: false,
          why: kind === 2 || kind === 3
            ? `the ${isTape(kind) ? 'tape' : 'sample'} at tick ${tick} is a player-assembled protocol 5 reading set: a round that certifies its prices (protocol 39, or 42 and on) requires a committee-certified ${isTape(kind) ? 'tape' : 'sample'}`
            : `the ${isTape(kind) ? 'tape' : 'sample'} at tick ${tick} is a price one seat proposed: a round that certifies its prices (protocol 39, or 42 and on) plays committee-certified prices`,
        };
      }
      const s = kind === 4
        ? certifiedPriceSampleStands({
            roundId, tick,
            readings: (sigs || []).map(([key, priceCents, signature]) => ({ key, priceCents, signature })),
            sigs: (certSigs || []).map(([key, signature]) => ({ key, signature })),
            committee, threshold, verify,
          })
        : certifiedPriceTapeStands({
            roundId, tick,
            tapes: (sigs || []).map(([key, ps, signature]) => ({ key, prices: ps, signature })),
            sigs: (certSigs || []).map(([key, signature]) => ({ key, signature })),
            committee, threshold, verify,
          });
      if (!s.ok) return { ok: false, why: `the certified ${kind === 4 ? 'sample' : 'tape'} at tick ${tick} does not stand: ${s.why}` };
      if (kind === 4 ? s.priceCents !== cents : !Array.isArray(cents) || cents.some((p, i) => p !== s.prices[i])) {
        return {
          ok: false,
          why: kind === 4
            ? `the certified sample at tick ${tick} names ${cents} cents; the median of its certified set is ${s.priceCents}`
            : `the certified tape at tick ${tick} is not the median of its certified readings`,
        };
      }
      if (kind === 4 && typeof heldSize === 'function') {
        let held = 0; try { held = Number(heldSize(tick)) || 0; } catch { held = 0; }
        const mine = (sigs || []).length;
        if (held > mine) return { ok: false, why: `the certified sample at tick ${tick} carries ${mine} readings; a larger certified set of ${held} readings for that tick is held here, and the largest set stands (spec ruling #5228)` };
      }
      prices = kind === 4 ? s.priceCents : s.prices;
    } else {
      if (kind === 4 || kind === 5) {
        return {
          ok: false,
          why: `the ${isTape(kind) ? 'tape' : 'sample'} at tick ${tick} is a certified price (protocol 39, or 42 and on): this round plays ${median ? 'protocol 5 medians' : 'the committee\'s attested prices'}`,
        };
      }
      if ((kind === 2 || kind === 3) !== !!median) {
        return {
          ok: false,
          why: median
            ? `the ${isTape(kind) ? 'tape' : 'sample'} at tick ${tick} is a price one seat proposed: a round of protocol 5 plays the median of the committee's own signed readings`
            : `the ${isTape(kind) ? 'tape' : 'sample'} at tick ${tick} is a median of signed readings, a protocol 5 price: this round plays the committee's attested prices`,
        };
      }
      if (kind === 2 || kind === 3) {
        const s = kind === 2
          ? priceSampleStands5({ roundId, tick, readings: (sigs || []).map(([key, priceCents, signature]) => ({ key, priceCents, signature })), committee, threshold, verify })
          : priceTapeStands5({ roundId, tick, tapes: (sigs || []).map(([key, ps, signature]) => ({ key, prices: ps, signature })), committee, threshold, verify });
        if (!s.ok) return { ok: false, why: `the ${kind === 2 ? 'sample' : 'tape'} at tick ${tick} does not stand: ${s.why}` };
        if (kind === 2 ? s.priceCents !== cents : !Array.isArray(cents) || cents.some((p, i) => p !== s.prices[i]))
          return { ok: false, why: `the ${kind === 2 ? `sample at tick ${tick} names ${cents} cents; the median of its readings is ${s.priceCents}` : `tape at tick ${tick} is not the median of its readings`}` };
        prices = kind === 2 ? s.priceCents : s.prices;
      } else {
        const id = kind === 0 ? priceSampleId({ roundId, tick, priceCents: cents }) : priceTapeId({ roundId, tick, prices: cents });
        const s = priceAttestationStands({ id, sigs: sigs.map(([key, signature]) => ({ key, signature })), committee, threshold, verify });
        if (!s.ok) return { ok: false, why: `the ${kind === 0 ? 'sample' : 'tape'} at tick ${tick} is not attested: ${s.why}` };
        prices = cents;
      }
    }
    if (!isTape(kind)) {
      const played = at(batch.samples, tick);
      if (played.length !== 1 || played[0][1] !== centsToTapeUnits(prices))
        return { ok: false, why: `the sample at tick ${tick} is not the attested ${prices} cents (${centsToTapeUnits(prices)} in the tape's unit)` };
    } else {
      const played = at(batch.tapes, tick);
      if (played.length !== 1 || played[0].slice(1).some((p, i) => p !== centsToTapeUnits(prices[i])))
        return { ok: false, why: `the tape at tick ${tick} is not the attested tape` };
    }
  }
  if (require) {
    const has = (tape, tick) => attests.some((a) => isTape(a[1]) === tape && a[0] === tick);
    const bare = (batch.samples || []).find((x) => !has(false, x[0])) ? 'sample' : (batch.tapes || []).find((x) => !has(true, x[0])) ? 'tape' : null;
    if (bare) return { ok: false, why: `a ${bare} without the committee's attestation: the player never chooses the price (§11)` };
  }
  return { ok: true, attested: attests.length };
}
