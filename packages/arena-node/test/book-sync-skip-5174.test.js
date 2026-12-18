// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SKIPPED PEER IS STILL ASKED WHEN THE OTHERS DO NOT CARRY THE THRESHOLD (kanban #5174, measured 2026-12-18): a paid Up/Down round closed,
// its outcome attested by 6 of 7, its winnings plan signed by 6 of 7 - and it stayed unsettled past its result time because every seat's read
// of the other seats' certified batches heard 4 of the 5 it needs: two live peers were skipped (timeouts in other rounds under load, #3914)
// and one more was slow. A loser's share was then refused everywhere ("a batch not decided yet").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OrderBook } from '../src/order-batch.js';

const tick = () => new Promise((r) => setTimeout(r, 10));
const setup = () => {
  const clock = { t: 1_800_000_000_000 };
  const asked = [];
  const state = { dead: new Set() };
  const peers = ['http://a', 'http://b', 'http://c', 'http://d', 'http://e', 'http://f'];
  const fetcher = async (u) => {
    asked.push(u);
    const base = u.slice(0, u.indexOf('/book-certificates'));
    if (state.dead.has(base)) throw new Error('fetch failed');
    return new Response(JSON.stringify({ certificates: [], pending: [] }), { status: 200 });
  };
  const ob = new OrderBook({ db: { prepare: () => ({ all: () => [] }) } }, { peersFor: () => peers, fetcher, now: () => clock.t, syncTimeoutMs: 200 });
  ob.market = () => ({ ok: true, needed: 5 });
  return { ob, asked, state, clock };
};
// c and d fail three reads of another round in a row: skipped from now on (SYNC_PEER_FAILS)
const skipCD = async ({ ob, state }) => {
  state.dead = new Set(['http://c', 'http://d']);
  const R0 = new Uint8Array(32).fill(1);
  for (let i = 0; i < 3; i++) { assert.equal((await ob.sync(R0, { force: true })).ok, true); await tick(); }
};

test('two skipped peers that are alive again are asked when the others heard 4 of 5: the round is heard', async () => {
  const s = setup();
  await skipCD(s);
  // c and d answer again; e is the slow one now
  s.state.dead = new Set(['http://e']);
  const before = s.asked.length;
  const r = await s.ob.sync(new Uint8Array(32).fill(2));
  assert.equal(r.ok, true, r.why);
  assert.equal(r.heard, 6);
  assert.ok(s.asked.slice(before).some((u) => u.startsWith('http://c/')), 'the skipped peer c was not asked');
});

test('skipped peers are not asked while the others carry the threshold (the #3914 saving stays)', async () => {
  const s = setup();
  await skipCD(s);
  s.state.dead = new Set();
  const before = s.asked.length;
  const r = await s.ob.sync(new Uint8Array(32).fill(3));
  await tick();
  assert.equal(r.ok, true, r.why);
  assert.ok(!s.asked.slice(before).some((u) => /^http:\/\/[cd]\//.test(u)), 'a skipped peer was asked though four others answered');
});
