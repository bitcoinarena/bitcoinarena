// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAY LEVEL'S BYTES AND RULES (kanban #3988, §25A.8, ruling 12010 item 2): pinned vectors of the day's bytes, the level hash, a reading
// id and a certificate id; the level is the per-position median of the committee's readings; a certificate stands only on its own
// readings' median, at the threshold, and a different level is refused by name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../src/hash.js';
import { TAG } from '../src/constants.js';
import { DAY_S, CANDLE_S, centsOfDecimal, levelDayOf, checkDayCandles, encodeDayCandles, dayLevelHash, dayLevelReadingId, dayLevelCertificateId,
  dayLevelOf, dayLevelReadingsStand, dayLevelStands, coreCandles } from '../src/day-level.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const b32 = (n) => new Uint8Array(32).fill(n);
const DAY = Date.UTC(2026, 10, 28) / 1000;           // 2026-11-28, the level of the day round of 2026-11-29
const ROUND = b32(7);
// one seat's read of the day: a gentle wave around $91,000, shifted by `d` cents
const dayOf = (d = 0) => Array.from({ length: 48 }, (_, i) => {
  const o = 9100000 + i * 1234 + d, c = o + (i % 2 ? -5000 : 7000);
  return [DAY + i * CANDLE_S, o, Math.max(o, c) + 2500, Math.min(o, c) - 3100, c];
});
const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 60); return { secret, key: toHex(schnorr.getPublicKey(secret)) }; })
  .sort((a, b) => (a.key < b.key ? -1 : 1));
const committee = keys.map((k) => k.key);
const readingOf = (k, candles, roundId = ROUND) => ({ key: k.key, candles, signature: toHex(schnorr.sign(dayLevelReadingId({ roundId, dayStartS: DAY, candles }), k.secret)) });
const certOf = (readings, signers = keys, roundId = ROUND) => {
  const s = dayLevelReadingsStand({ roundId, dayStartS: DAY, readings, committee, threshold: 5, verify });
  assert.ok(s.ok, s.why);
  const id = dayLevelCertificateId({ roundId, dayStartS: DAY, levelHash: s.levelHash, readingIds: s.readingIds });
  return { levelHash: toHex(s.levelHash), readings, sigs: signers.map((k) => ({ key: k.key, signature: toHex(schnorr.sign(id, k.secret)) })) };
};

test('vectors: the day\'s bytes, the level hash, a reading id and a certificate id are pinned', () => {
  const candles = dayOf(0);
  const bytes = encodeDayCandles({ dayStartS: DAY, candles });
  assert.equal(bytes.length, 8 + 48 * 4 * 8);
  assert.equal(toHex(bytes.slice(0, 16)), '000000006b0a1980' + '00000000008adae0');   // the day start, then candle 0's open (9,100,000 cents)
  assert.equal(toHex(dayLevelHash({ dayStartS: DAY, candles })), 'a0bae14508466104155a687cbea2b983ec6d1b9ebf123e2527f11a366353864f');
  assert.equal(toHex(dayLevelReadingId({ roundId: ROUND, dayStartS: DAY, candles })), '5d080f5821ccb980d9b8fe8e335f757a1c767ce69aec4f76486aed1eb45658f7');
  assert.equal(toHex(dayLevelCertificateId({ roundId: ROUND, dayStartS: DAY, levelHash: b32(9), readingIds: [b32(1), b32(2)] })), 'fb183833bb5f6dc90db3d649d56a0f9e8429c1cc063dc4cbd63a9d08781a472e');
  // three tags of their own, none shared with any other message
  assert.equal(new Set(Object.values(TAG)).size, Object.values(TAG).length);
  for (const t of [TAG.dayLevel, TAG.dayLevelReading, TAG.dayLevelCertificate]) assert.match(t, /^ARENA\/v1\/DayLevel/);
});

test('cents are cut at the cent from the source\'s decimal, never rounded through a float', () => {
  assert.equal(centsOfDecimal('91234.567'), 9123456);
  assert.equal(centsOfDecimal('91234.5'), 9123450);
  assert.equal(centsOfDecimal('91234'), 9123400);
  assert.equal(centsOfDecimal(91234.56), 9123456);
  assert.equal(centsOfDecimal(0.29), 29);                   // 0.29 * 100 is 28.999999999999996 as a float
  for (const bad of ['', '-1', '1e5', 'abc', '0', '0.00', null, undefined, NaN, Infinity, 1e-7]) assert.equal(centsOfDecimal(bad), null, String(bad));
});

test('the level\'s day is the UTC day before a day round\'s start; a start not at 00:00 UTC is no day round', () => {
  assert.equal(levelDayOf((DAY + DAY_S) * 1000), DAY);
  assert.equal(levelDayOf(BigInt((DAY + DAY_S) * 1000)), DAY);
  assert.throws(() => levelDayOf((DAY + DAY_S) * 1000 + 1), /00:00:00 UTC/);
});

test('the day is 48 sane candles in whole cents at their half hours', () => {
  assert.equal(checkDayCandles(dayOf(0), DAY), null);
  assert.match(checkDayCandles(dayOf(0).slice(1), DAY), /48 candles/);
  const shifted = dayOf(0); shifted[3] = [shifted[3][0] + 60, ...shifted[3].slice(1)];
  assert.match(checkDayCandles(shifted, DAY), /candle 3 opens at/);
  const float = dayOf(0); float[0] = [DAY, 9100000.5, 9200000, 9000000, 9100000];
  assert.match(checkDayCandles(float, DAY), /whole, positive number of cents/);
  const mad = dayOf(0); mad[5] = [mad[5][0], 9100000, 9000000, 8900000, 9050000];   // high under the open
  assert.match(checkDayCandles(mad, DAY), /impossible/);
  assert.match(checkDayCandles(dayOf(0), DAY + 1), /UTC day/);
});

test('the level is the per-position lower-middle median: two liars cannot move it out of the honest range', () => {
  const sets = [dayOf(0), dayOf(3), dayOf(-2), dayOf(1), dayOf(2), dayOf(900000), dayOf(-900000)];   // the last two lie by $9,000
  const level = dayLevelOf(DAY, sets);
  assert.deepEqual(level, dayOf(1));       // sorted: -900000, -2, 0, 1, 2, 3, 900000 -> the 4th
  assert.equal(checkDayCandles(level, DAY), null);
  // an even count takes the lower middle - a price some seat read
  assert.deepEqual(dayLevelOf(DAY, [dayOf(0), dayOf(10), dayOf(20), dayOf(30), dayOf(40), dayOf(50)]), dayOf(20));
});

test('a certificate stands on its readings\' median at the threshold; another level, a forged or missing reading is refused by name', () => {
  const readings = keys.map((k, i) => readingOf(k, dayOf(i)));
  const cert = certOf(readings.slice(0, 6), keys.slice(0, 5));
  const s = dayLevelStands({ roundId: ROUND, dayStartS: DAY, certificate: cert, committee, threshold: 5, verify });
  assert.ok(s.ok, s.why);
  assert.equal(s.levelHash, toHex(dayLevelHash({ dayStartS: DAY, candles: dayOf(2) })));
  assert.deepEqual(s.candles, dayOf(2));
  const stands = (c, roundId = ROUND) => dayLevelStands({ roundId, dayStartS: DAY, certificate: c, committee, threshold: 5, verify });
  // a different level, stated: refused
  assert.match(stands({ ...cert, levelHash: toHex(dayLevelHash({ dayStartS: DAY, candles: dayOf(3) })) }).why, /names level .* median of its readings is/);
  // four signatures of five
  assert.match(stands({ ...cert, sigs: cert.sigs.slice(0, 4) }).why, /not certified: 4 of the committee signed it, 5 are needed/);
  // four readings
  assert.match(stands({ ...cert, readings: readings.slice(0, 4) }).why, /4 of the committee's readings of the day, 5 are needed/);
  // a reading whose candles were changed after it was signed
  const forged = readings.slice(0, 6).map((x, i) => (i === 2 ? { ...x, candles: dayOf(77) } : x));
  assert.match(stands({ ...cert, readings: forged }).why, /does not verify/);
  // a key twice, a key outside the committee, keys out of order
  assert.match(stands({ ...cert, readings: [readings[0], readings[0], ...readings.slice(1, 5)] }).why, /two readings of the day are signed by one key/);
  const stranger = { secret: b32(99), key: toHex(schnorr.getPublicKey(b32(99))) };
  assert.match(stands({ ...cert, readings: [...readings.slice(0, 5), readingOf(stranger, dayOf(0))] }).why, /not a key of the round's committee/);
  assert.match(stands({ ...cert, readings: [readings[1], readings[0], ...readings.slice(2, 6)] }).why, /ascending key order/);
  // the same certificate for another round, or another day
  assert.match(stands(cert, b32(8)).why, /does not verify/);
  assert.equal(dayLevelStands({ roundId: ROUND, dayStartS: DAY + DAY_S, certificate: cert, committee, threshold: 5, verify }).ok, false);
  // a set naming more readings than the committee has seats is refused before any signature is checked
  assert.match(stands({ ...cert, readings: Array(8).fill(readings[0]) }).why, /8 readings for a committee of 7/);
});

test('the core takes the level in dollars: cents / 100, the half hours unchanged', () => {
  const c = coreCandles(dayOf(0));
  assert.deepEqual(c[0], [DAY, 91000, 91095, 90969, 91070]);
  assert.equal(c.length, 48);
});
