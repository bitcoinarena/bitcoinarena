// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CONSTANT-SIZE PROOF OF THE CLAIM KEY'S ATTEMPTS (kanban #4083, spec ruling #4083 comment 12582, follow-up of #4082).
//
// 1. A proposal for attempt k carries three ABANDON(k-1) of distinct seats (|S| - 4 for |S| < 7) - nothing older.
// 2. A seat signs attempt k only if it holds three ABANDONs of the LAST attempt it signed itself (it asks its peers for them).
// 3. A seat that signed ABANDON(j) never signs j.
// 4. "Four signed + one dead + two abandoned" still cannot be left: its four signers never get three ABANDONs of it.
// Windows: 20 s for the first 16 attempts, doubled with every further 16, at most 10 min; no cap by count; cut-off as #4055 5.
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
  const reach = { ok: () => true };     // reach.ok(from, to, path, method)
  const fetcherOf = (from) => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    if (dead.has(i) || !reach.ok(from, i, u.pathname, method)) return new Response('no answer', { status: 503 });
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(o.body), (o.headers || {})['x-arena-deal-sig'] || null);   // kanban #4090: a deal with its dealer's signature (#4353)
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const held = d.round.epoch(epoch);
      return held && held.mine ? new Response(held.mine, { headers: { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) } }) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-attempts' && method === 'POST') {
      const a = await d.answerProposal(epoch, String(o.body));
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    if (u.pathname === '/dkg-attempts') {
      const a = d.attemptsBytes(epoch, { abandon: u.searchParams.has('abandon') ? u.searchParams.get('abandon') : null });
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    return new Response('no such door', { status: 404 });
  };
  const make = (round, i) => new Dkg(round, { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
    deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now,
    // kanban #4455 (ruling 13599 (1)) FAILS an epoch at its 64th attempt or 30 min after D; these tests measure the attempt rules themselves at
    // attempt 2,000, so the cap is off here (early-reseat-4455.test.js measures it)
    stallMs: Infinity, stallAttempts: Infinity });
  for (let i = 0; i < size; i++) dkgs.push(make(new Round(openStore(':memory:')), i));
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
  const restart = (i) => { dkgs[i] = make(dkgs[i].round, i); };
  return { dkgs, nodes, byRank, peersOf, clock, dead, reach, runAll, said, epoch, rows, restart, size };
}

const holders = (c) => c.dkgs.map((d, i) => ({ i, held: c.dead.has(i) ? { ok: false } : d.signerNodeFor(c.nodes) })).filter((x) => x.held.ok);

async function settle(c, { steps = 10, stepMs = 5000, optsOf } = {}) {
  for (let s = 0; s < steps; s++) { await c.runAll(optsOf); await c.runAll(optsOf); c.clock.now += stepMs; }
}


const R5 = (c) => c.byRank;
const formedOf = (c, i) => { const r = c.rows(i, 'formed')[0]; return r ? JSON.parse(r.text) : null; };

test('windows: 20 s x 16, then 40 s x 16, 80 s x 16 ... up to 10 min, and there they stay', () => {
  assert.deepEqual([0, 15, 16, 31, 32, 47, 48, 64, 80, 96, 5000].map((k) => A.attemptWindowMs(k)),
    [20000, 20000, 40000, 40000, 80000, 80000, 160000, 320000, 600000, 600000, 600000]);
  assert.equal(A.attemptStartMs(16), 16 * 20000);
  assert.equal(A.attemptStartMs(32), 16 * 20000 + 16 * 40000);
  for (const k of [0, 1, 15, 16, 17, 47, 48, 79, 80, 81, 2000]) {
    assert.equal(A.attemptAt(A.attemptStartMs(k)), k);
    if (k > 0) assert.equal(A.attemptAt(A.attemptStartMs(k) - 1), k - 1);
  }
});

test('attempt 2,000 of a long-window scope: proposed with three ABANDON(1,999), signed by seats that signed nothing before, key formed', async () => {
  const c = committee();
  const SC = c.clock.now + 60000;
  const optsOf = () => ({ seatingCloseMs: SC });
  await c.runAll(optsOf); await c.runAll(optsOf);                 // all 7 dealt before D
  const D = SC + 30000;
  const gone = [R5(c)[0], R5(c)[1], R5(c)[2]];
  for (const i of gone) c.dead.add(i);                            // Q of 4: nothing can be signed
  c.clock.now = D + 1000;
  await settle(c, { steps: 4, stepMs: 10000, optsOf });
  for (const i of gone) c.dead.delete(i);
  c.clock.now = D + A.attemptStartMs(2000, WINDOW) + 1000;        // attempt 2,000 (weeks of 10-min windows later)
  await settle(c, { steps: 6, stepMs: 3000, optsOf });
  const h = holders(c);
  assert.equal(h.length, 7, `all 7 hold the key (${c.said.map((s) => s && s.why).filter(Boolean)[0]})`);
  const f = formedOf(c, 0);
  assert.equal(f.k, 2000);
  const p = A.decodeAttemptMessage(c.rows(c.byRank[2000 % 7], 'proposal').find((r) => r.k === 2000).text);
  assert.deepEqual([p.abandons.length, new Set(p.abandons.map((a) => a.k)).size, p.abandons[0].k], [3, 1, 1999]);
  for (let i = 0; i < 7; i++) assert.ok(c.rows(i, 'abandon').length <= 8, `member ${i} wrote ${c.rows(i, 'abandon').length} ABANDONs, not one per window`);
});

test('a seat that signed attempt 0 signs attempt 2,000 only once it holds three ABANDON(0) - asked of its peers, who sign them then', async () => {
  const c = committee();
  const R = R5(c);
  const SC = c.clock.now + 60000;
  const optsOf = () => ({ seatingCloseMs: SC });
  await c.runAll(optsOf); await c.runAll(optsOf);
  const D = SC + 30000;
  // attempt 0: rank 0's proposal reaches ranks 1-3 only; ranks 4-6 reach nobody's attempts door
  const four = [R[0], R[1], R[2], R[3]];
  // (its proposer hears everybody, so Q names all 7)
  c.reach.ok = (from, to, path, method) => path !== '/dkg-attempts' || (four.includes(from) && four.includes(to)) || (from === R[0] && method === 'GET');
  c.clock.now = D + 1000;
  await settle(c, { steps: 2, stepMs: 3000, optsOf });
  for (const i of four) assert.deepEqual(c.rows(i, 'sign').map((r) => r.k), [0], `rank ${four.indexOf(i)} signed attempt 0`);
  assert.equal(holders(c).length, 0, '4 of 5');
  // everyone reaches everyone again - at attempt 2,000
  c.reach.ok = () => true;
  c.clock.now = D + A.attemptStartMs(2000, WINDOW) + 1000;
  await settle(c, { steps: 6, stepMs: 3000, optsOf });
  for (const r of [4, 5, 6]) assert.ok(c.rows(R[r], 'abandon').some((x) => x.k === 0), `rank ${r} signed ABANDON(0) when asked`);
  const h = holders(c);
  assert.equal(h.length, 7, `all 7 hold the key (${c.said.map((s) => s && s.why).filter(Boolean)[0]})`);
  for (const i of four) assert.deepEqual(c.rows(i, 'sign').map((r) => r.k), [0, formedOf(c, i).k], 'attempt 0, then the one that formed');
});

test('four signed + one dead + two abandoned at attempt 5: those four never sign again, no key, VOID at the cut-off', async () => {
  const c = committee();
  const R = R5(c);
  const SC = c.clock.now + 60000;
  const D = SC + 30000;
  const voidAtMs = D + A.attemptStartMs(40, WINDOW);
  const optsOf = () => ({ seatingCloseMs: SC, voidAtMs });
  await c.runAll(optsOf); await c.runAll(optsOf);
  // attempts 0-4: nobody reaches an attempts door - no proposal
  c.reach.ok = (from, to, path) => path !== '/dkg-attempts';
  c.clock.now = D + 1000;
  await settle(c, { steps: 10, stepMs: 10000, optsOf });           // into attempt 5 (rank 5's)
  assert.equal(A.attemptAt(c.clock.now - D, WINDOW), 5);
  // attempt 5: its proposer hears everybody (Q of 7), but its proposal reaches ranks 3, 4, 6 only
  const four = [R[5], R[6], R[3], R[4]];
  c.reach.ok = (from, to, path, method) => path !== '/dkg-attempts' || (four.includes(from) && four.includes(to))
    || (from === R[5] && method === 'GET') || (!four.includes(to) && !four.includes(from));
  await settle(c, { steps: 1, stepMs: 1000, optsOf });
  assert.deepEqual(four.map((i) => c.rows(i, 'sign').some((r) => r.k === 5)), [true, true, true, true], 'four signed attempt 5');
  c.dead.add(R[2]);                                               // one dead; ranks 0 and 1 abandon 5 once its window ended
  c.clock.now = D + A.attemptStartMs(6, WINDOW) + 500;
  c.reach.ok = () => true;
  await settle(c, { steps: 40, stepMs: 20000, optsOf });
  for (const r of [0, 1]) assert.ok(c.rows(R[r], 'abandon').some((x) => x.k === 5), `rank ${r} abandoned 5`);
  for (const i of four) assert.deepEqual(c.rows(i, 'sign').map((r) => r.k), [5], 'a signer of 5 never signs again: two ABANDON(5) exist');
  assert.equal(holders(c).length, 0, 'no key');
  c.clock.now = voidAtMs + 1000;
  await c.runAll(optsOf);
  for (let i = 0; i < 7; i++) if (!c.dead.has(i)) assert.equal(c.said[i].void, true, `member ${i} says VOID`);
});
