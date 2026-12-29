// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6150 (#6135): one node's malformed answer is left out, the others count.
// One seat's GET /day-board whose level fields cannot be turned into text must count as no answer, never stop the read of the other six.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readAgreedLevel } from '../client/src/hosted-plan.js';
const SEATS = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://seat${i}.example`);
const LEVEL = { seed: 42, levelHash: 'aa', candles: [[0, 1, 2, 0, 1]] };
const body = (i) => JSON.stringify({ node: String(i).repeat(64), level: LEVEL, day: { attempts: 5 } });
const read = async (badBody) => {
  try { return await readAgreedLevel({ seats: SEATS, needed: 5, passes: 2, wait: async () => {},
    ask: async (some) => some.map((s) => JSON.parse(s === SEATS[6] ? badBody : body(SEATS.indexOf(s) + 1))) }); }
  catch (e) { return { ok: false, why: 'THROWN ' + e.name + ': ' + e.message }; }
};
test('control: seven honest seats give the level', async () => { assert.equal((await read(body(7))).ok, true); });
test('one seat of 7 with a levelHash that has no text does not stop the level six honest seats name', async () => {
  const lv = await read(`{"node":"${'7'.repeat(64)}","level":{"seed":1,"candles":[],"levelHash":{"toString":0,"valueOf":0}}}`);
  assert.equal(lv.ok, true, lv.why);
});
test('one seat of 7 with deeply nested candles does not stop the level six honest seats name', async () => {
  const n = 50000;
  const lv = await read(`{"node":"${'7'.repeat(64)}","level":{"seed":1,"candles":${'['.repeat(n)}${']'.repeat(n)}}}`);
  assert.equal(lv.ok, true, lv.why);
});
