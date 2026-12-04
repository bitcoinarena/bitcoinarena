// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// RUNAWAY CLAIM-KEY ATTEMPTS (kanban #4082, ruling #4055 comment 12407, implementation #4056).
//
// Found live 2026-12-04 ~01:30Z, all 14 seats on f542231ab: Beelink load 17-19, GET /dkg-attempts 1.3 s a call, attempts past 1,600
// ("attempt 1350: 2 of the 5 members of its Q have signed it"). Causes, read from the seats' dkg_attempts rows:
//  - the attempt clock D lived in memory only, taken from whichever round a run was for since the process started: b1, restarted 8 min
//    after its committee dealt, counted from a round 9 h later than b6/b7 - each side abandoned what the other proposed;
//  - no cut-off for free rounds or for a run begun past its round's entry close - 30 s (ruling 5): a key asked again went on for hours,
//    and a run after a pause wrote one ABANDON per missed window (355 at once);
//  - each proposal carried the ABANDONs of every earlier attempt (3k), and GET /dkg-attempts decoded every row of the epoch per call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg } from '../src/dkg.js';
import * as A from '../src/dkg-attempts.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;
const K5 = { needed: 5 };

function committee({ size = 7 } = {}) {
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const dead = new Set();
  const fetcherOf = () => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    if (dead.has(i)) return new Response('no answer', { status: 503 });
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(o.body));
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const held = d.round.epoch(epoch);
      return held && held.mine ? new Response(held.mine) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-attempts' && method === 'POST') {
      const a = await d.answerProposal(epoch, String(o.body));
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    if (u.pathname === '/dkg-attempts') {
      const a = d.attemptsBytes(epoch);
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    return new Response('no such door', { status: 404 });
  };
  const make = (round) => new Dkg(round, { curve, random: rand, fetcher: fetcherOf(), qualified: true,
    deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now });
  for (let i = 0; i < size; i++) dkgs.push(make(new Round(openStore(':memory:'))));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const byRank = nodes.map((k, i) => ({ h: toHex(k), i })).sort((a, b) => (a.h < b.h ? -1 : 1)).map((x) => x.i);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const said = [];
  // `optsOf(i)`: the run's timing for member i (the round it runs for)
  const runAll = async (optsOf = () => ({})) => {
    for (let i = 0; i < size; i++) if (!dead.has(i)) said[i] = await dkgs[i].run(nodes, peersOf(i), { ...K5, ...optsOf(i) });
    return said;
  };
  const epoch = () => dkgs[0].epochFor(nodes).epochId;
  const rows = (i, kind) => dkgs[i].round.dkgAttempts(epoch()).filter((r) => r.kind === kind);
  // A RESTART: a new Dkg over the same database - nothing in memory survives
  const restart = (i) => { dkgs[i] = make(dkgs[i].round); };
  return { dkgs, nodes, byRank, peersOf, clock, dead, runAll, said, epoch, rows, restart, size };
}

const holders = (c) => c.dkgs.map((d, i) => ({ i, held: c.dead.has(i) ? { ok: false } : d.signerNodeFor(c.nodes) })).filter((x) => x.held.ok);

async function settle(c, { steps = 10, stepMs = 5000, optsOf } = {}) {
  for (let s = 0; s < steps; s++) { await c.runAll(optsOf); await c.runAll(optsOf); c.clock.now += stepMs; }
}

test('a seat restarted after its committee dealt counts its attempts from the same D (kept on disk), and the key forms among all 7', async () => {
  const c = committee();
  const SC = c.clock.now + 60000;                    // the first round's seating close: D = SC + 30 s
  const LATER = SC + 9 * 3600 * 1000;                // a round of the same committee 9 h later (b1's, live)
  await c.runAll(() => ({ seatingCloseMs: SC }));    // every member deals and hears every dealing before D
  await c.runAll(() => ({ seatingCloseMs: SC }));
  const D0 = c.dkgs[0].deadlineAt(c.nodes);
  assert.equal(D0, SC + 30000);
  // three seats restart (the 12-03 roll) and their next runs are for the later round
  for (const i of [0, 1, 2]) c.restart(i);
  const optsOf = (i) => ({ seatingCloseMs: [0, 1, 2].includes(i) ? LATER : SC });
  c.clock.now = D0 + 1000;
  await settle(c, { steps: 12, optsOf });
  for (let i = 0; i < 7; i++) assert.equal(c.dkgs[i].deadlineAt(c.nodes), D0, `member ${i} counts from the first round's D`);
  const h = holders(c);
  assert.equal(h.length, 7, `all 7 hold a share (holders ${h.map((x) => x.i).join(',')}; ${c.said.map((s) => s && s.why).filter(Boolean)[0]})`);
  assert.equal(new Set(h.map((x) => toHex(x.held.pool.groupPublicKey))).size, 1, 'one key');
});

test('an epoch whose clock is past the last attempt a proposal can carry makes no attempt: no ABANDON, VOID', async () => {
  assert.equal(typeof A.attemptsMost, 'function');
  assert.equal(A.attemptsMost(7, 5), 1024);
  const c = committee();
  const SC = c.clock.now + 60000;
  const optsOf = () => ({ seatingCloseMs: SC });
  await c.runAll(optsOf); await c.runAll(optsOf);   // all 7 dealt
  const D = SC + 30000;
  for (const i of [c.byRank[0], c.byRank[1], c.byRank[2]]) c.dead.add(i);   // stuck: Q of 4, no key
  c.clock.now = D + 2000 * WINDOW + 1;                // attempt 2,000 (b3 was at 1,721 live)
  await c.runAll(optsOf);
  for (let i = 0; i < 7; i++) if (!c.dead.has(i)) {
    assert.equal(c.rows(i, 'abandon').length, 0, `member ${i} signed no ABANDON (one per window would be 2,000)`);
    assert.equal(c.said[i].void, true);
    assert.match(c.said[i].why, /past the last a proposal can carry \(1024\)/);
  }
});

test('GET /dkg-attempts over 2,000 rows is made once and kept: a call costs the same at attempt 2,000 as at attempt 0', async () => {
  const c = committee();
  const SC = c.clock.now + 60000;
  await c.runAll(() => ({ seatingCloseMs: SC })); await c.runAll(() => ({ seatingCloseMs: SC }));
  const d = c.dkgs[0];
  const e = c.epoch();
  const sign = (digest) => schnorr.sign(digest, d.round.identity.secret);
  for (let k = 0; k < 2000; k++)
    d.round.keepDkgAttempt(e, 'abandon', k, A.encodeAttemptMessage(A.makeAbandon({ epochId: e, k, signer: d.round.pubkey }, sign)));
  let t0 = performance.now();
  const first = d.attemptsBytes(e);
  const firstMs = performance.now() - t0;
  assert.ok(first.ok);
  assert.equal(A.decodeBundle(first.text).messages.length, 2000, 'every message served, as before');
  console.log(`  FACTS: GET /dkg-attempts over 2,000 rows: first ${firstMs.toFixed(1)} ms`);
  t0 = performance.now();
  for (let i = 0; i < 500; i++) assert.equal(d.attemptsBytes(e).text, first.text);
  const perCall = (performance.now() - t0) / 500;
  assert.ok(perCall < 1, `${perCall.toFixed(3)} ms a call`);
  // a new row of the epoch is served at once
  d.keepAttempt(e, 'abandon', 2000, A.encodeAttemptMessage(A.makeAbandon({ epochId: e, k: 2000, signer: d.round.pubkey }, sign)));
  assert.ok(A.decodeBundle(d.attemptsBytes(e).text).messages.some((m) => m.k === 2000));
});

test('no attempt from 30 s before the entry close - for a free round and for a run begun past it (ruling 5)', async () => {
  assert.equal(typeof A.attemptTimingOf, 'function', 'the round\'s attempt timing is one function');
  // a free round (no stake) and a run asked for after the time: the cut-off is named all the same
  assert.deepEqual(A.attemptTimingOf({ seatingCloseMs: 1000, entryCloseMs: 500000, begunAtMs: 2000 }), { seatingCloseMs: 1000, voidAtMs: 470000 });
  // a run begun past it (the round is VOID whatever forms, the committee's key serves its next rounds): five windows from its start, then no more
  assert.deepEqual(A.attemptTimingOf({ seatingCloseMs: 1000, entryCloseMs: 500000, begunAtMs: 480000 }), { seatingCloseMs: 1000, voidAtMs: 480000 + 5 * WINDOW });
  const c = committee();
  const SC = c.clock.now + 60000;
  const D = SC + 30000;
  const voidAtMs = D + 5 * WINDOW;
  const optsOf = () => ({ seatingCloseMs: SC, voidAtMs });
  await c.runAll(optsOf); await c.runAll(optsOf);
  for (const i of [c.byRank[0], c.byRank[1], c.byRank[2]]) c.dead.add(i);   // stuck: Q of 4
  c.clock.now = D + 1000;
  await settle(c, { steps: 40, stepMs: 10000, optsOf });                       // 200 s past D: 10 windows, void after 5
  for (let i = 0; i < 7; i++) if (!c.dead.has(i)) {
    assert.ok(c.rows(i, 'abandon').every((r) => r.k < 5), `member ${i} abandoned nothing at or past the void time`);
    assert.equal(c.said[i].void, true, `member ${i}'s run says VOID`);
  }
});

test('a proposal at the last attempt (1,024: 3,072 ABANDONs) is still read by a peer: under 4,096 ABANDONs and under the 1 MB push', () => {
  const ks = Array.from({ length: 7 }, () => { const sk = rand(32); return { sk, pk: schnorr.getPublicKey(sk) }; })
    .sort((a, b) => (toHex(a.pk) < toHex(b.pk) ? -1 : 1));
  const epochId = rand(32);
  const k = A.attemptsMost(7, 5);
  const abandons = [];
  for (let j = 0; j < k; j++) for (const who of [1, 2, 3]) abandons.push({ k: j, signer: ks[who].pk, sig: rand(64) });
  const q = ks.slice(0, 5).map((x) => ({ dealer: x.pk, id: rand(32) }));
  const claimPk = new Uint8Array(33); claimPk[0] = 2; claimPk.set(rand(32), 1);
  const p = A.makeProposal({ epochId, k, proposer: ks[k % 7].pk, q, claimPk, abandons }, (dg) => schnorr.sign(dg, ks[k % 7].sk));
  const push = A.encodeBundle({ from: ks[k % 7].pk, messages: [p], dealings: Array.from({ length: 7 }, () => rand(4096)) });
  assert.ok(push.length < (1 << 20), `${push.length} bytes`);
  assert.equal(A.decodeBundle(push).messages[0].abandons.length, 3 * k);
});
