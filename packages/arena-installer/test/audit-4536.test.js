// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4536 (wf20 d0-page-installer #1): ONE hostile seat out of the three asked must not fail an honest install's outside check (kanban #3932 says
// "not ok when a seat could not reach it and none could"; the node's own reach-self.js already treats it so: failedOutright = failed && !reached).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outsideReachTest } from '../src/reach.js';

const ID = 'cd'.repeat(32), URL1 = 'https://honest-node.example.org';
const seats = ['https://s1.example', 'https://s2.example', 'https://hostile.example'];
const fetcher = async (u) => {
  const hostile = String(u).startsWith('https://hostile.example');
  const hit = hostile ? { reached: false, kind: 'other-node' } : { reached: true, ms: 80 };
  return new Response(JSON.stringify({ ok: true, node: ID, results: [{ url: URL1, ...hit }] }), { status: 200 });
};

test('two honest seats reach the address, one hostile seat says it does not: the install outside check passes', async () => {
  const r = await outsideReachTest({ url: URL1, identity: ID, mode: 'permanent', seats, fetcher, tries: 2, waitMs: 0 });
  assert.equal(r.check.reached, 2);
  assert.equal(r.ok, true, `one seat of three failed the install: ${r.why}`);
});

test('one seat reaches the address, two say they cannot: still not ok (the dissent is the majority)', async () => {
  const two = ['https://s1.example', 'https://hostile.example', 'https://hostile.example/b'];
  const r = await outsideReachTest({ url: URL1, identity: ID, mode: 'permanent', seats: two, fetcher, tries: 1, waitMs: 0 });
  assert.equal(r.check.reached, 1); assert.equal(r.check.failed, 2);
  assert.equal(r.ok, false);
});
