// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RUN A RETURNING PLAYER GOES ON WITH (found by the TLA+ model T4 of kanban #5969): two runs of one entry at the seats, both signed by the player - the first cut reached one seat,
// then he began again at another node with six. Before, the first seat of the list won when both were equally long, and marks of two runs were signed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { heldRunOf } from '../client/src/hosted-plan.js';
import { batchId } from '../../arena-protocol/src/batch.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';

const U = (n) => new Uint8Array(32).fill(n), roundId = U(1), entryId = U(2), SIG = 64, tick = (jump) => [jump, 0, 0, 0, 0];
/** A run of `n` batches of 60 ticks; `kind` makes it another run (its first tick jumps or not). */
const chain = (n, kind) => { const batches = []; let prev = GENESIS; for (let i = 0; i < n; i++) { const b = { roundId, entryId, previousHash: prev, firstTick: 100 + i * 60, ticks: Array.from({ length: 60 }, (_, k) => tick(k === 0 && i === 0 ? kind : 0)) }; batches.push(b); prev = batchId(b); } return batches; };
const seat = (node, batches) => ({ node, transcript: { roundId, entryId, batches }, sigs: new Uint8Array(batches.length * SIG) });
const held = (answers) => heldRunOf({ answers, nodes: 7, needed: 5, roundId, entryId, joinTick: 100, runTicks: 6000, verify: async () => true });
const jumped = (r) => r.batches[0] && r.batches[0].jumps[0];

test('two runs of the same length: the one six seats hold, wherever the one seat stands in the list', async () => {
  const old = chain(1, 0), now = chain(1, 1), six = ['b', 'c', 'd', 'e', 'f', 'g'].map((n) => seat(n, now));
  for (const list of [[seat('a', old), ...six], [...six, seat('a', old)]]) { const r = await held(list); assert.equal(jumped(r), 1); assert.equal(r.batches.length, 1); assert.equal(r.known, true); }
});
test('one seat with a longer run of its own does not outvote six', async () => {
  const r = await held([seat('a', chain(5, 0)), ...['b', 'c', 'd', 'e', 'f', 'g'].map((n) => seat(n, chain(2, 1)))]); assert.equal(jumped(r), 1); assert.equal(r.batches.length, 2);
});
test('one run, held to different lengths: the longest, also when one seat alone has its end', async () => {
  const all = chain(6, 1), r = await held(['a', 'b', 'c', 'd', 'e'].map((n, i) => seat(n, all.slice(0, i === 3 ? 6 : 4)))); assert.equal(r.batches.length, 6); assert.deepEqual(r.batches.map((b) => b.from), [0, 60, 120, 180, 240, 300]);
});
test('nothing held, too few seats: as before', async () => {
  assert.deepEqual((await held([seat('a', []), seat('b', [])])).batches, []); assert.equal((await held([seat('a', [])])).known, false);
});
