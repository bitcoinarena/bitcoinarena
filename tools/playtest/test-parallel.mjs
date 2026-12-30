// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5992: the games run at the same time (staggered, a lock each); a clear fault stops a game at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, fatalOf, CFG } from './daily.mjs';
const todo = [['rps-paid'], ['updown-paid'], ['nextblock-paid'], ['opr-free']];
test('parallel by default: staggered starts, one lock per game', () => {
  const p = plan(todo);
  assert.deepEqual(p.map((x) => x.delayMs), [0, 20000, 40000, 60000]);
  assert.equal(new Set(p.map((x) => x.lock)).size, 4);
});
test('PLAYTEST_PARALLEL=0 keeps the old order and the one lock', () => {
  const p = plan(todo, { ...CFG, parallel: false });
  assert.deepEqual(p.map((x) => x.delayMs), [0, 0, 0, 0]);
  assert.equal(new Set(p.map((x) => x.lock)).size, 1);
});
test('clear faults are seen, console noise is not', () => {
  assert.equal(fatalOf('#5112 18:05:39Z 12s A faucet pool empty (0 ready)'), 'the faucet is empty');
  assert.equal(fatalOf('#5112 18:05:39Z 12s A faucet paid: NO_ROUTE'), 'the faucet is empty');
  assert.equal(fatalOf('#5112 18:05:39Z 12s Your browser does not support WebGL'), 'the browser has no WebGL');
  assert.equal(fatalOf('#5112 18:05:39Z 12s A console [arena] census of round 48 (protocol 41): 22 nodes'), null);
  assert.equal(fatalOf('#5112 18:05:39Z 12s A clicked Play'), null);
});
