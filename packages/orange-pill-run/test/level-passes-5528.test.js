// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5528 (owner playtest 2026-12-18 ~14:45Z, #5381 comment 16554): "only 4 of the round's nodes name the same level, 5 are needed - asking
// again". The hosted client asked the 7 committee seats per pass (6 s each) and counted one pass only; with 3 seats stalling 4-16 s no pass ever
// had 5. Now each seat's answer is kept across passes, a node counts once, and only the seats short of the leading level are asked again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readAgreedLevel } from '../client/src/hosted-plan.js';

const RUN = readFileSync(new URL('../client/src/hosted-run.js', import.meta.url), 'utf8');
const SEATS = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://seat${i}.example`);
const LEVEL = { seed: 42, levelHash: 'aa', candles: [[0, 1, 2, 0, 1]] };
const board = (i, level = LEVEL) => ({ node: String(i).repeat(64), level, day: { attempts: 3 } });
// pass p: which seats answer in time (1-based seat numbers)
const answering = (plan) => { const asked = []; let p = 0;
  const ask = async (some) => { const on = plan[Math.min(p, plan.length - 1)]; p++; asked.push(some.slice()); return some.map((s) => { const i = SEATS.indexOf(s) + 1; return on.includes(i) ? board(i) : null; }); };
  return { ask, asked }; };
const noWait = async () => {};

test('#5528 4 seats in one pass, 4 others in the next: 5 equal levels in total are enough', async () => {
  const a = answering([[1, 2, 3, 4], [1, 5, 6], [7]]);
  const lv = await readAgreedLevel({ seats: SEATS, ask: a.ask, needed: 5, passes: 24, wait: noWait });
  assert.equal(lv.ok, true, lv.why);
  assert.ok(lv.seats >= 5);
  assert.equal(a.asked.length, 2, 'two passes, not 24');
  assert.deepEqual(a.asked[1], SEATS.slice(4), 'the second pass asks only the seats short of the level');
});

test('#5528 a node at two addresses counts once', async () => {
  const seats = [...SEATS.slice(0, 4), 'https://other-path.example'];
  const ask = async (some) => some.map((s) => (s === 'https://other-path.example' ? board(1) : board(SEATS.indexOf(s) + 1)));
  // the committee of the handoff names the same key at both addresses
  const keyOf = (s) => board(s === 'https://other-path.example' ? 1 : SEATS.indexOf(s) + 1).node;
  const lv = await readAgreedLevel({ seats, ask, needed: 5, passes: 3, wait: noWait, keyOf });
  assert.equal(lv.ok, false);
  assert.match(lv.why, /only 4 of the round's nodes/);
});

test('#5528 a later pass without an answer does not drop a level kept; a different level is not counted with it', async () => {
  const other = { seed: 7, levelHash: 'bb', candles: [[0, 1, 1, 1, 1]] };
  let p = 0;
  const ask = async (some) => { p++; return some.map((s) => { const i = SEATS.indexOf(s) + 1; if (p === 1) return i <= 3 ? board(i) : i <= 6 ? board(i, other) : null; return i === 7 ? board(i) : null; }); };
  const lv = await readAgreedLevel({ seats: SEATS, ask, needed: 5, passes: 4, wait: noWait });
  assert.equal(lv.ok, false, 'only 4 seats name LEVEL, 3 another');
  assert.match(lv.why, /only 4 of/);
});

test('#5528 the hosted client reads the level with readAgreedLevel, not one pass at a time', () => {
  assert.match(RUN, /readAgreedLevel\(\{ seats, ask: \(some, enough\) => boards\(some, rid, enough\)/);
  assert.doesNotMatch(RUN, /bs = await boards\(seats, rid\); lv = agreedLevel\(bs, needed\)/);
});

test('#6083 a seat that names a neighbour\'s key takes nothing from the neighbour: the handoff\'s committee says which key is at which address', async () => {
  const other = { seed: 8, levelHash: 'bb', candles: [[0, 1, 2, 0, 2]] }, keyOf = (s) => board(SEATS.indexOf(s) + 1).node;
  for (const [liars, silent] of [[{ 1: 2 }, [7]], [{ 1: 3, 2: 4 }, []]]) {
    const ask = async (some) => some.map((s) => { const i = SEATS.indexOf(s) + 1; return silent.includes(i) ? null : liars[i] ? board(liars[i], other) : board(i); });
    const lv = await readAgreedLevel({ seats: SEATS, ask, needed: 5, passes: 4, wait: noWait, keyOf });
    assert.equal(lv.ok, true, `${JSON.stringify(liars)}: ${lv.why}`);
    assert.equal(lv.seats, 5);
  }
});
