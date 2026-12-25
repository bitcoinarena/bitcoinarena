// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5233: the day level's beat (every 10 s) read every open round with its contract and decoded each again - past the 8,192 kept
// parses every one of them, every beat - to find the few day rounds. It takes the store's kept open ids and contracts, so a beat over
// rounds it has seen decodes nothing, and a round closed, opened or deleted while a beat waits is treated as before.
// Run with --experimental-test-module-mocks (npm test passes it).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as real from '../../arena-protocol/src/contracts.js';

const counts = { decoded: 0 };
mock.module('../../arena-protocol/src/contracts.js', { namedExports: { ...real, decodeRoundContract: (b) => { counts.decoded += 1; return real.decodeRoundContract(b); } } });
const { openStore } = await import('../src/store.js');
const { Round } = await import('../src/round.js');
const { DayLevel, ASK_EVERY_MS, VOID_AFTER_MS } = await import('../src/day-level.js');
const { CANDLE_S } = await import('../../arena-protocol/src/day-level.js');
const { toHex } = await import('../../arena-protocol/src/hash.js');

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const START = Date.UTC(2026, 10, 29);
const DAY = START / 1000 - 86400;
const candles = () => Array.from({ length: 48 }, (_, i) => [DAY + i * CANDLE_S, 9100000, 9110000, 9090000, 9100000]);

/** A seat's real store; `add(startMs)` holds an open round of this seat's committee starting then, and answers its id. */
function seat() {
  const db = openStore(':memory:');
  const round = new Round(db);
  const me = round.identity.pubkey || round.pubkey;
  const base = real.decodeRoundContract(Buffer.from(CONTRACT_HEX, 'hex'));
  const nodes = [me, ...base.nodes.slice(1)];
  const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)');
  let n = 0;
  const add = (startMs) => {
    n += 1;
    const c = { ...base, nodes, gameVerifySlots: nodes.length, startTimeMs: BigInt(startMs), configHash: Uint8Array.from({ length: 32 }, (_, k) => (n >> (8 * (k % 4))) & 255) };
    const id = real.roundId(c);
    put.run(id, real.encodeRoundContract(c), n);
    return id;
  };
  return { db, round, add };
}

for (const open of [24, 8200]) {
  test(`a second beat over the same ${open} open rounds decodes no contract and still acts on the day rounds`, async () => {
    const { db, round, add } = seat();
    db.exec('BEGIN');
    add(START); add(START);                                                  // two day rounds
    add(START - 60000);                                                      // started, not at 00:00 UTC: no day round
    for (let i = 3; i < open; i++) add(START + 60000 * i);                   // not started yet
    db.exec('COMMIT');
    let now = START + 1000;
    const day = new DayLevel(round, { dayRound: () => true, now: () => now, log: () => {}, readDay: async () => { throw new Error('no source'); } });
    const acted = async () => (await day.beat()).map(([what, got]) => [what, got.status]);
    const twoReadings = [['reading', 503], ['reading', 503]];
    assert.deepEqual(await acted(), twoReadings, 'the first beat reads for both day rounds');
    now += ASK_EVERY_MS;
    counts.decoded = 0;
    assert.deepEqual(await acted(), twoReadings, 'the second beat acts on them again');
    assert.equal(counts.decoded, 0);
  });
}

test('a round closed while the beat waits is still read for in that beat, a deleted one is not, one opened meanwhile from the next', async () => {
  const { db, round, add } = seat();
  const first = add(START), going = add(START), closing = add(START);   // the deleted one is not the newest row, as with a pruned one
  let now = START + 1000, opened = null;
  const day = new DayLevel(round, { dayRound: () => true, now: () => now, log: () => {}, readDay: async () => {
    if (!opened) {
      round.close(closing);
      db.prepare('DELETE FROM rounds WHERE round_id = ?').run(going);
      round.forget(going);
      opened = add(START);
    }
    return { source: 'test', candles: candles() };
  } });
  const read = () => [first, closing, going, opened].map((id) => day.list(toHex(id)).readings?.length ?? 'gone');
  await day.beat();
  assert.deepEqual(read(), [1, 1, 'gone', 0]);
  now += ASK_EVERY_MS;
  await day.beat();
  assert.deepEqual(read(), [1, 1, 'gone', 1]);
});

test('over the kept list the beat acts on a day round from its start until it is VOID, not a moment before or after', async () => {
  const { round, add } = seat();
  add(START);
  const readsAt = async (now) => {
    let reads = 0;
    await new DayLevel(round, { dayRound: () => true, now: () => now, log: () => {}, readDay: async () => { reads += 1; throw new Error('no source'); } }).beat();
    return reads;
  };
  const got = [];
  for (const now of [START - 1, START, START + VOID_AFTER_MS - 1, START + VOID_AFTER_MS]) got.push(await readsAt(now));
  assert.deepEqual(got, [0, 1, 1, 0]);
});
