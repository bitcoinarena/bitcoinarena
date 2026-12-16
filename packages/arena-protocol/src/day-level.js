// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAY LEVEL (§25A.8; ruling 12010 on kanban #3986, item 2; kanban #3988, step 3 of #3926): "the previous UTC day's candles are
// an attested value of the round (§0A.7e), read by the committee's seats from the price sources and committed by hash in the round,
// so every player and every seat builds the same level and nobody, the developers included, can hand out another."
//
// DECIDED HERE (the spec names the value, not its bytes; built the way the committee's prices are, §11 protocol 5 and #3864):
//   THE DAY. A day round starts at 00:00:00 UTC of day d (start_time); its level is day d - 1: the 48 thirty-minute BTC-USD candles
//     [t, open, high, low, close] with t = d - 86,400 s + i x 1,800 s (i = 0..47), every price in WHOLE CENTS - a source's decimal
//     string cut at the cent (as the attestors read a price, arena-attestor sources.js centsOf), never a float.
//   A READING is one committee seat's own read of the day: dayLevelReadingId = H_tag(DayLevelReading, round_id || the day's bytes),
//     BIP-340 with that seat's node key. A seat signs one reading a round; nobody signs anyone else's candles.
//   THE LEVEL is the per-position median of at least `threshold` (5 of 7) readings by distinct committee keys: each of the 192
//     prices the lower-middle median of that position (a price some seat read, never an average). With at most two seats lying it
//     lies within the honest seats' range at every position, and it is a sane candle (order statistics keep high >= open, close
//     >= low). Its hash, dayLevelHash = H_tag(DayLevel, the day's bytes), is what a round commits to.
//   THE CERTIFICATE (#3864's certified sample, for the day): the leader builds it from ALL the readings it holds, sorted by key,
//     and signs H_tag(DayLevelCertificate, round_id || day || level hash || the readings' ids); another seat countersigns only if
//     every reading verifies under a committee key once per key, the set holds every reading this seat holds itself, and it has
//     signed no other certificate for the round. Leader + countersignatures = the round's threshold. Two certificates of one round
//     need a seat that signed both (5 + 5 > 7): one level per round, and a level that is not the median of its readings never stands.
import { Writer } from './encode.js';
import { taggedHash, toHex, fromHex } from './hash.js';
import { isBytes32 } from './bytes.js';
import { TAG } from './constants.js';
import { priceAttestationStands } from './price-sample.js';

export const DAY_S = 86400;
export const CANDLE_S = 1800;
export const DAY_CANDLES = 48;
/** The largest price a candle may carry, in cents: far above any BTC price, and exact as a JS number. */
export const MAX_CENTS = 2 ** 48;

// isBytes32 imported from bytes.js
const isCents = (v) => Number.isInteger(v) && v > 0 && v <= MAX_CENTS;

/** A decimal price (a string, or a number written as one) to whole cents, cut at the cent; null if it is not a positive decimal. */
export function centsOfDecimal(v) {
  const text = typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : String(v ?? '');
  const m = /^\s*(\d{1,13})(?:\.(\d+))?\s*$/.exec(text);
  if (!m) return null;
  const c = Number(m[1]) * 100 + Number(((m[2] || '') + '00').slice(0, 2));
  return isCents(c) ? c : null;
}

/** The day a day round's level is: the UTC day before its start. `startTimeMs` must be 00:00:00 UTC of a day. */
export function levelDayOf(startTimeMs) {
  const ms = Number(startTimeMs);
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms % (DAY_S * 1000) !== 0) throw new Error('a day round starts at 00:00:00 UTC of its day');
  return ms / 1000 - DAY_S;
}

/** null when `candles` are the 48 sane candles in cents of the day starting at `dayStartS`, else why not. */
export function checkDayCandles(candles, dayStartS) {
  if (!Number.isSafeInteger(dayStartS) || dayStartS < 0 || dayStartS % DAY_S !== 0) return 'a level names its UTC day (its start in unix seconds)';
  if (!Array.isArray(candles) || candles.length !== DAY_CANDLES) return `a day is ${DAY_CANDLES} candles, got ${Array.isArray(candles) ? candles.length : typeof candles}`;
  for (let i = 0; i < DAY_CANDLES; i++) {
    const c = candles[i];
    if (!Array.isArray(c) || c.length !== 5) return `candle ${i} is not [t, open, high, low, close]`;
    const [t, o, h, l, cl] = c;
    if (t !== dayStartS + i * CANDLE_S) return `candle ${i} opens at ${t}, not ${dayStartS + i * CANDLE_S}`;
    if (![o, h, l, cl].every(isCents)) return `candle ${i} has a price that is not a whole, positive number of cents`;
    if (h < Math.max(o, cl) || l > Math.min(o, cl)) return `candle ${i} has impossible prices`;
  }
  return null;
}

/** The day's bytes: u64 day start (s), then each candle's open, high, low, close in cents (u64); the opens are implied. */
export function encodeDayCandles({ dayStartS, candles }) {
  const bad = checkDayCandles(candles, dayStartS);
  if (bad) throw new Error(bad);
  const w = new Writer();
  w.u64(BigInt(dayStartS));
  for (const [, o, h, l, c] of candles) for (const v of [o, h, l, c]) w.u64(BigInt(v));
  return w.finish();
}
/**
 * WHICH ATTESTED VALUE THE LEVEL IS (kanban #3989; ruling 12010 item 12: a day shape names "the attested value's id for the level"): one
 * id for the kind of value this file reads - BTC-USD, candles of 1,800 s, 48 of them (the UTC day before the round's start), prices in
 * whole cents - never one day's bytes (those are the round's dayLevelHash). The bytes: str "BTC-USD", u32 candle seconds, u16 count,
 * str unit. A duty shape naming another id names a value no seat of this build reads, and its day round is never posted here.
 */
export const DAY_LEVEL_VALUE = Object.freeze({ pair: 'BTC-USD', candleS: CANDLE_S, candles: DAY_CANDLES, unit: 'cents' });
export function dayLevelValueBytes(v = DAY_LEVEL_VALUE) {
  const w = new Writer();
  w.str(v.pair); w.u32(v.candleS); w.u16(v.candles); w.str(v.unit);
  return w.finish();
}
export const DAY_LEVEL_VALUE_ID = taggedHash(TAG.dayLevelValue, dayLevelValueBytes());

/** What a round commits to: the level's hash. */
export const dayLevelHash = (x) => taggedHash(TAG.dayLevel, encodeDayCandles(x));

export function dayLevelReadingId({ roundId, dayStartS, candles }) {
  if (!isBytes32(roundId)) throw new Error('a day level reading names its 32-byte round');
  const day = encodeDayCandles({ dayStartS, candles });
  const b = new Uint8Array(32 + day.length);
  b.set(roundId, 0); b.set(day, 32);
  return taggedHash(TAG.dayLevelReading, b);
}

export function dayLevelCertificateId({ roundId, dayStartS, levelHash, readingIds }) {
  if (!isBytes32(roundId) || !isBytes32(levelHash)) throw new Error('a day level certificate names its round and its level hash (32 bytes each)');
  if (!Array.isArray(readingIds) || !readingIds.length || readingIds.length > 0xffff || !readingIds.every(isBytes32)) throw new Error('a day level certificate names its readings');
  const w = new Writer();
  w.bytes32(roundId); w.u64(BigInt(dayStartS)); w.bytes32(levelHash); w.u16(readingIds.length);
  for (const id of readingIds) w.bytes32(id);
  return taggedHash(TAG.dayLevelCertificate, w.finish());
}

const lowerMiddle = (vs) => { const s = [...vs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };
/** The level a set of readings makes: each of the 192 prices the lower-middle median of its position. */
export function dayLevelOf(dayStartS, candleSets) {
  if (!Array.isArray(candleSets) || !candleSets.length) throw new Error('the level of no readings');
  return Array.from({ length: DAY_CANDLES }, (_, i) => [dayStartS + i * CANDLE_S, ...[1, 2, 3, 4].map((j) => lowerMiddle(candleSets.map((cs) => cs[i][j])))]);
}

const keyHex = (k) => (typeof k === 'string' ? k.toLowerCase() : k instanceof Uint8Array ? toHex(k) : '');
const sigBytes = (s) => (typeof s === 'string' && /^[0-9a-f]{128}$/i.test(s) ? fromHex(s.toLowerCase()) : s instanceof Uint8Array && s.length === 64 ? s : null);

/**
 * THE READINGS STAND when there are at least `threshold`, each by its own key of `committee`, each of the right day and signed by its
 * key; `readings`: [{ key, candles, signature }] (hex or bytes), in ascending key order (one order, so every seat names the same
 * certificate). Answers { ok, candles (the level), levelHash, readingIds, signed } or { ok: false, why } - a forged reading, a second
 * reading of one key, a key outside the committee or keys out of order refuse the whole set, by name.
 */
export function dayLevelReadingsStand({ roundId, dayStartS, readings, committee, threshold, verify }) {
  if (!isBytes32(roundId)) return { ok: false, why: 'no 32-byte round to check' };
  if (!Number.isInteger(threshold) || threshold < 1) return { ok: false, why: 'no threshold' };
  if (typeof verify !== 'function') return { ok: false, why: 'checking a signature needs a verifier, and none was injected' };
  if (!Array.isArray(readings)) return { ok: false, why: 'a day level carries its signed readings' };
  const members = new Set((committee || []).map(keyHex));
  if (readings.length > members.size) return { ok: false, why: `${readings.length} readings for a committee of ${members.size}` };
  const ids = [], sets = [];
  let last = '';
  for (const x of readings) {
    const key = keyHex(x && x.key);
    if (!/^[0-9a-f]{64}$/.test(key)) return { ok: false, why: 'a reading of the day names no 32-byte key' };
    if (!members.has(key)) return { ok: false, why: `a reading of the day is signed by ${key.slice(0, 16)}, not a key of the round's committee` };
    if (key === last) return { ok: false, why: `two readings of the day are signed by one key, ${key.slice(0, 16)}: a seat reads once` };
    if (key < last) return { ok: false, why: 'the readings of the day are not in ascending key order' };
    last = key;
    let id; try { id = dayLevelReadingId({ roundId, dayStartS, candles: x.candles }); } catch (e) { return { ok: false, why: `the reading of the day by ${key.slice(0, 16)}: ${e.message}` }; }
    const sig = sigBytes(x.signature);
    let good = false;
    try { good = !!sig && !!verify(sig, id, fromHex(key)); } catch { good = false; }
    if (!good) return { ok: false, why: `the reading of the day by ${key.slice(0, 16)} does not verify` };
    ids.push(id); sets.push(x.candles);
  }
  if (ids.length < threshold) return { ok: false, why: `${ids.length} of the committee's readings of the day, ${threshold} are needed` };
  const candles = dayLevelOf(dayStartS, sets);
  return { ok: true, candles, levelHash: dayLevelHash({ dayStartS, candles }), readingIds: ids, signed: readings.map((x) => keyHex(x.key)) };
}

/**
 * A DAY LEVEL STANDS (the attested value of a day round): `certificate` = { levelHash, readings, sigs } - its readings stand
 * (dayLevelReadingsStand), the level they make hashes to `levelHash`, and at least `threshold` distinct committee keys signed the
 * certificate's id. Answers { ok, candles, levelHash (hex), certificateId, signed } or { ok: false, why }. A stated level is never
 * trusted: a certificate naming another level than its readings' median is refused by name.
 */
export function dayLevelStands({ roundId, dayStartS, certificate, committee, threshold, verify }) {
  if (!certificate || typeof certificate !== 'object') return { ok: false, why: 'no day level certificate' };
  const stated = typeof certificate.levelHash === 'string' && /^[0-9a-f]{64}$/i.test(certificate.levelHash) ? certificate.levelHash.toLowerCase()
    : isBytes32(certificate.levelHash) ? toHex(certificate.levelHash) : null;
  if (!stated) return { ok: false, why: 'a day level certificate names its 32-byte level hash' };
  const r = dayLevelReadingsStand({ roundId, dayStartS, readings: certificate.readings, committee, threshold, verify });
  if (!r.ok) return r;
  if (toHex(r.levelHash) !== stated) return { ok: false, why: `the certificate names level ${stated.slice(0, 16)}; the median of its readings is ${toHex(r.levelHash).slice(0, 16)}` };
  const certificateId = dayLevelCertificateId({ roundId, dayStartS, levelHash: r.levelHash, readingIds: r.readingIds });
  const s = priceAttestationStands({ id: certificateId, sigs: certificate.sigs, committee, threshold, verify });
  if (!s.ok) return { ok: false, why: `the day level is not certified: ${s.why}` };
  return { ok: true, candles: r.candles, levelHash: stated, certificateId: toHex(certificateId), signed: s.signed };
}

/** The level as the game's core takes it (Orange Pill Run's sim: [t, o, h, l, c] in dollars): each price in cents / 100. */
export const coreCandles = (candles) => candles.map(([t, ...p]) => [t, ...p.map((c) => c / 100)]);
