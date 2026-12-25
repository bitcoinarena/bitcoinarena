// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5530: a restarted seat drew its committees 25-35 min after its start. Measured 2026-12-18: 285 chain view reads went to bitcoind
// at once through the peers' lane cap of 2, the 30 s timeout counted the queue, 280 failed together on getblockcount and rested a minute.
// (1) the chain source has a lane cap of its own; (2) view reads run a few at a time, the round nearest now first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cappedFetch, chainLaneCap, CHAIN_MAX_IN_FLIGHT, laneOf } from '../src/fetch-routes.js';
import { viewReadQueue, viewReadsAtOnce, VIEW_READS_AT_ONCE } from '../src/view-read-queue.js';

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

test('the chain source lane takes its own cap; the peers keep the per-origin cap', async () => {
  let live = new Map(), most = new Map();
  const inner = async (url) => {
    const o = new URL(url).origin;
    live.set(o, (live.get(o) || 0) + 1); most.set(o, Math.max(most.get(o) || 0, live.get(o)));
    await tick(15); live.set(o, live.get(o) - 1); return { ok: true };
  };
  const f = cappedFetch(inner, { maxPerOrigin: 2, timeoutMs: 5000 });
  assert.equal(f.capLane('http://127.0.0.1:48332', 8), 'http://127.0.0.1:48332');
  await Promise.all([
    ...Array.from({ length: 16 }, () => f('http://127.0.0.1:48332/', { method: 'POST' })),
    ...Array.from({ length: 6 }, () => f('http://127.0.0.1:31231/identity')),
  ]);
  assert.equal(most.get('http://127.0.0.1:48332'), 8, 'the chain source: 8 at once');
  assert.equal(most.get('http://127.0.0.1:31231'), 2, 'a peer: still 2 at once');
  assert.throws(() => f.capLane('http://x', 0), /positive whole number/);
});

test('a small chain call is not timed out behind long ones when the chain lane has room (the 14:58:56Z failure)', async () => {
  // a long block batch holds a lane 200 ms; a getblockcount with a 100 ms deadline must not wait for it
  const inner = (url, opts) => new Promise((ok, no) => {
    const ms = String(url).endsWith('/long') ? 200 : 5;
    const t = setTimeout(() => ok({ ok: true, url }), ms);
    if (opts && opts.signal) opts.signal.addEventListener('abort', () => { clearTimeout(t); no(new Error('aborted')); }, { once: true });
  });
  const old = cappedFetch(inner, { maxPerOrigin: 2, timeoutMs: 100 });
  const longs = [old('http://127.0.0.1:48332/long', { signal: AbortSignal.timeout(1000) }), old('http://127.0.0.1:48332/long', { signal: AbortSignal.timeout(1000) })];
  await assert.rejects(old('http://127.0.0.1:48332/count'), /aborted/, 'shared cap of 2: the short call times out in the queue');
  await Promise.all(longs);
  const f = cappedFetch(inner, { maxPerOrigin: 2, timeoutMs: 100 });
  f.capLane('http://127.0.0.1:48332', 8);
  const longs2 = [f('http://127.0.0.1:48332/long', { signal: AbortSignal.timeout(1000) }), f('http://127.0.0.1:48332/long', { signal: AbortSignal.timeout(1000) })];
  const r = await f('http://127.0.0.1:48332/count');
  assert.ok(r.ok, 'its own cap: the short call is answered');
  await Promise.all(longs2);
});

test('ARENA_CHAIN_MAX_IN_FLIGHT: default 8, a positive whole number taken, anything else the default', () => {
  assert.equal(CHAIN_MAX_IN_FLIGHT, 8);
  assert.equal(chainLaneCap({}), 8);
  assert.equal(chainLaneCap({ ARENA_CHAIN_MAX_IN_FLIGHT: '4' }), 4);
  assert.equal(chainLaneCap({ ARENA_CHAIN_MAX_IN_FLIGHT: '0' }), 8);
  assert.equal(chainLaneCap({ ARENA_CHAIN_MAX_IN_FLIGHT: 'x' }), 8);
  assert.equal(laneOf('https://h.example/guardian-2/rounds'), 'https://h.example/guardian-2');
});

test('view reads: at most N at once, the one nearest now next, a failure goes to its own caller only', async () => {
  const NOW = 1_800_000_000_000, H = 3600_000;
  const q = viewReadQueue({ max: 2, now: () => NOW });
  const order = []; let live = 0, most = 0;
  const read = (name, ms = 10, fail = false) => async () => {
    order.push(name); live++; most = Math.max(most, live);
    await tick(ms); live--;
    if (fail) throw new Error(`${name} did not read`);
    return name;
  };
  // the first two start at once (nothing waits yet); then the waiting ones go by distance to now
  const ps = [
    q.run(read('october', 30), NOW - 60 * 24 * H),
    q.run(read('yesterday', 30), NOW - 24 * H),
    q.run(read('far-grid'), NOW + 48 * H),
    q.run(read('old-close'), NOW - 30 * 24 * H),
    q.run(read('today', 10, true), NOW + H),
    q.run(read('now'), NOW - 60_000),
    q.run(read('no-time'), undefined),
  ];
  const got = await Promise.allSettled(ps);
  assert.equal(most, 2, 'never more than 2 at once');
  assert.deepEqual(order, ['october', 'yesterday', 'now', 'today', 'far-grid', 'old-close', 'no-time']);
  assert.equal(got[4].status, 'rejected'); assert.match(got[4].reason.message, /today did not read/);
  assert.ok(got.filter((g, i) => i !== 4).every((g) => g.status === 'fulfilled'), 'the others answered');
  assert.equal(q.running, 0); assert.equal(q.waiting, 0);
});

test('a read that throws at once frees its slot', async () => {
  const q = viewReadQueue({ max: 1 });
  await assert.rejects(q.run(() => { throw new Error('sync'); }, Date.now()), /sync/);
  assert.equal(await q.run(async () => 7, Date.now()), 7);
});

test('ARENA_VIEW_READS_AT_ONCE: default 4, a positive whole number taken', () => {
  assert.equal(VIEW_READS_AT_ONCE, 4);
  assert.equal(viewReadsAtOnce({}), 4);
  assert.equal(viewReadsAtOnce({ ARENA_VIEW_READS_AT_ONCE: '2' }), 2);
  assert.equal(viewReadsAtOnce({ ARENA_VIEW_READS_AT_ONCE: '-1' }), 4);
  assert.throws(() => viewReadQueue({ max: 0 }), /positive whole number/);
});
