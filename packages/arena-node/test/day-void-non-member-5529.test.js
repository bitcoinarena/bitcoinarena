// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5529: a seat outside a day round's committee never reads that round's level, and refused its entries with "the day round is VOID"
// although the committee's seats took them. It says it is not in the committee; a committee seat without a level still says VOID.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { readFileSync } from 'node:fs';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { CANDLE_S, dayLevelReadingId, dayLevelReadingsStand, dayLevelCertificateId } from '../../arena-protocol/src/day-level.js';
import { DayLevel, ENTRY_OPEN_AFTER_MS, VOID_AFTER_MS } from '../src/day-level.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const START = Date.UTC(2026, 10, 29), DAY = START / 1000 - 86400;
const candles = Array.from({ length: 48 }, (_, i) => [DAY + i * CANDLE_S, 9100000, 9102500, 9097000, 9100000]);
const keys = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => { const secret = new Uint8Array(32).fill(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const committee = keys.slice(0, 7), outsider = keys[7];
const bytes = encodeRoundContract({ ...decodeRoundContract(Buffer.from(CONTRACT_HEX, 'hex')), nodes: committee.map((k) => k.pubkey), gameVerifySlots: 7, startTimeMs: BigInt(START) });
const rid = roundIdOf(decodeRoundContract(bytes));
const seat = (key) => new DayLevel({ identity: key, get: () => ({ contract: bytes }) }, { dayRound: () => true, now: () => START + 1000 });   // in the round's first hour: a level posted later is no answer of one seat (kanban #6107)

function certificate() {
  const readingId = dayLevelReadingId({ roundId: rid, dayStartS: DAY, candles });
  const readings = committee.map((k) => ({ key: toHex(k.pubkey), candles, signature: toHex(schnorr.sign(readingId, k.secret)) })).sort((a, b) => (a.key < b.key ? -1 : 1));
  const s = dayLevelReadingsStand({ roundId: rid, dayStartS: DAY, readings, committee: committee.map((k) => k.pubkey), threshold: 5, verify: (sig, m, k) => schnorr.verify(sig, m, k) });
  assert.ok(s.ok, s.why);
  const id = dayLevelCertificateId({ roundId: rid, dayStartS: DAY, levelHash: s.levelHash, readingIds: s.readingIds });
  return { levelHash: toHex(s.levelHash), readings, sigs: committee.map((k) => ({ key: toHex(k.pubkey), signature: toHex(schnorr.sign(id, k.secret)) })) };
}

test('kanban #5529: a seat outside the committee says so, at every time of the day, and never says VOID', () => {
  for (const at of [START + VOID_AFTER_MS, START + ENTRY_OPEN_AFTER_MS, START + 1000]) {
    const got = seat(outsider).entryOpen(rid, at);
    assert.deepEqual(got, { ok: false, status: 409, why: 'this seat is not in that day round\'s committee, so it takes no entry of it' }, `at start + ${at - START} ms`);
  }
});

test('kanban #5529: a committee seat without a level keeps its answers', () => {
  const s = seat(committee[3]);
  assert.match(s.entryOpen(rid, START + 1000).why, /takes entries from start_time \+ 600 s/);
  // kanban #5219, #5363: said as "being prepared" and marked for the door (POST /entry answers it with this status)
  assert.deepEqual(s.entryOpen(rid, START + ENTRY_OPEN_AFTER_MS), { ok: false, status: 503, why: 'this seat does not hold the day\'s attested level yet: it is being prepared', door: true });
  assert.deepEqual(s.entryOpen(rid, START + VOID_AFTER_MS), { ok: false, status: 503, why: 'the day round is VOID: no attested level by start_time + 3,600 s' });
});

test('kanban #5529: a seat outside the committee that was handed the certificate still takes entries', () => {
  const s = seat(outsider);
  const kept = s.hold({ round: toHex(rid), certificate: certificate() });
  assert.ok(kept.ok, kept.why);
  assert.deepEqual(s.entryOpen(rid, START + ENTRY_OPEN_AFTER_MS), { ok: true });
});
