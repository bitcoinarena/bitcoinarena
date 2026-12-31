// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5235: A TWO-SIGNED-DEALS PROOF (#4353 4) RECORDED WHILE AN ATTEMPT RUN AWAITS IS SEEN BY THAT RUN. A complaint row of older code (dealbad-,
// #4681) drops no dealer since ruling 21954 on #6273: the run proposes and signs as without it.
//
// finishAttempts read the set of dealers to leave out (badDealers) once, before the run's later awaits: the ABANDONs it writes (a slice
// handed back between them) before it proposes, and the peer ask for the ABANDONs of the last attempt it signed before it signs. A proof
// against a dealer recorded during those awaits was not seen by that run: it could still propose or sign a Q naming a dealer this seat
// already holds proof against. Now the set is read again in the same synchronous step as each proposal and each SIGN.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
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
  const hooks = { onAsk: () => {} };   // hooks.onAsk(from, to, url): called before a member answers another's ask
  const reach = { ok: () => true };
  const fetcherOf = (from) => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    if (dead.has(i) || !reach.ok(from, i, u.pathname, method)) return new Response('no answer', { status: 503 });
    hooks.onAsk(from, i, u);
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(o.body), (o.headers || {})['x-arena-deal-sig'] || null);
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
  for (let i = 0; i < size; i++)
    dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
      deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now, stallMs: Infinity, stallAttempts: Infinity }));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const byRank = nodes.map((k, i) => ({ h: toHex(k), i })).sort((a, b) => (a.h < b.h ? -1 : 1)).map((x) => x.i);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const runOne = (i, opts = {}) => dkgs[i].run(nodes, peersOf(i), { ...K5, ...opts });
  const runAll = async (opts = {}) => { for (let i = 0; i < size; i++) if (!dead.has(i)) await runOne(i, opts); };
  const epoch = () => dkgs[0].epochFor(nodes).epochId;
  const rows = (i, kind) => dkgs[i].round.dkgAttempts(epoch()).filter((r) => r.kind === kind);
  return { dkgs, nodes, byRank, peersOf, clock, dead, reach, hooks, runOne, runAll, epoch, rows, size };
}

// the row against `dealer`, kept at member `at`: dealeq- as take() keeps a proof (only its kind is read), dealbad- as older code kept a complaint
const recordBad = (c, at, kind, dealer) =>
  c.dkgs[at].keepAttempt(c.epoch(), `${kind}-${toHex(c.nodes[dealer])}`, 0, JSON.stringify({ deal: '', sig: '', complaint: '' }));

// every Q this member proposed or signed (its 'seen' rows are the proposals it signed), as dealer hex lists by attempt
const qsOf = (c, i) => [...c.rows(i, 'proposal'), ...c.rows(i, 'seen')]
  .map((r) => ({ k: r.k, q: A.decodeAttemptMessage(r.text).q.map((h) => toHex(h.dealer)) }));

for (const kind of ['dealbad', 'dealeq']) {
  const counts = kind === 'dealeq';   // ruling 21954 on #6273: a dealbad- row counts nowhere
  const what = counts ? 'a two-signed-deals proof (#4353 4)' : 'a stored complaint of older code (#4681)';

  // ruling 21954 on #6273 for the dealbad half
  test(`${what} recorded while a run's peer ask for ABANDONs is held: that run ${counts ? 'does not SIGN' : 'still SIGNs'} a Q naming the dealer`, async () => {
    const c = committee();
    const R = c.byRank;
    const SC = c.clock.now + 60000;
    const opts = { seatingCloseMs: SC };
    await c.runAll(opts); await c.runAll(opts);
    const D = SC + 30000;
    // attempt 0: rank 0's proposal reaches ranks 1-3 only - those four sign it, 4 of 5, no key (as claim-key-proof-4083)
    const four = [R[0], R[1], R[2], R[3]];
    c.reach.ok = (from, to, path, method) => path !== '/dkg-attempts' || (four.includes(from) && four.includes(to)) || (from === R[0] && method === 'GET');
    c.clock.now = D + 1000;
    for (let s = 0; s < 2; s++) { await c.runAll(opts); await c.runAll(opts); c.clock.now += 3000; }
    const T = R[1], X = R[6];
    assert.deepEqual(c.rows(T, 'sign').map((r) => r.k), [0], 'the member under test signed attempt 0');
    // attempt 2,000 (rank 5 proposes): T signed attempt 0, so before it signs it asks its peers for three ABANDON(0) - and while that ask
    // is out, the proof against X (whose signed deal is in every Q) lands here
    c.reach.ok = () => true;
    c.clock.now = D + A.attemptStartMs(2000, WINDOW) + 1000;
    let asked = 0;
    c.hooks.onAsk = (from, to, u) => {
      if (from !== T || u.pathname !== '/dkg-attempts' || u.searchParams.get('abandon') !== '0') return;
      if (asked++ === 0) recordBad(c, T, kind, X);
    };
    for (let s = 0; s < 3; s++) { await c.runAll(opts); await c.runAll(opts); c.clock.now += 3000; }
    assert.ok(asked > 0, 'the member under test asked its peers for ABANDON(0) (the held ask)');
    const proposals = c.rows(R[2000 % 7], 'proposal').filter((r) => r.k >= 2000);
    assert.ok(proposals.length > 0, 'a proposal of attempt 2,000 or later was made');
    const named = qsOf(c, T).filter((x) => x.k >= 2000 && x.q.includes(toHex(c.nodes[X])));
    if (counts) assert.deepEqual(named, [], `the member signed a Q naming the dealer it holds ${what} against`);
    else assert.ok(named.length > 0, `${what} drops no dealer: the member signs a Q naming it`);
  });

  // ruling 21954 on #6273 for the dealbad half
  test(`${what} recorded while a proposer writes its ABANDONs: that run ${counts ? 'does not PROPOSE' : 'still PROPOSES'} a Q naming the dealer`, async () => {
    const c = committee();
    const R = c.byRank;
    await c.runAll(); await c.runAll(); c.clock.now += 1000; await c.runAll(); await c.runAll();
    c.dead.add(R[0]);                       // no proposal of attempt 0
    c.clock.now += DEADLINE;
    for (let s = 0; s < 2; s++) { await c.runAll(); await c.runAll(); c.clock.now += 2000; }
    c.clock.now += WINDOW;                  // attempt 1: rank 1 proposes, with three ABANDON(0)
    const T = R[1], X = R[6];
    // every other member abandons attempt 0 first, so rank 1's own run holds the proof it needs
    for (const i of [R[2], R[3], R[4], R[5], R[6]]) await c.runOne(i);
    assert.equal(c.rows(T, 'abandon').length, 0, 'rank 1 has not abandoned attempt 0 yet');
    // the proof against X lands while rank 1's run writes its ABANDON(0) (the slice handed back after it) - after its first read
    const keep = c.dkgs[T].keepAttempt.bind(c.dkgs[T]);
    let landed = false;
    c.dkgs[T].keepAttempt = (e, k, n, text) => {
      const r = keep(e, k, n, text);
      if (k === 'abandon' && !landed) { landed = true; recordBad(c, T, kind, X); }
      return r;
    };
    await c.runOne(T);
    assert.ok(landed, 'rank 1 wrote ABANDON(0) in that run');
    const p1 = c.rows(T, 'proposal').filter((r) => r.k === 1);
    assert.equal(p1.length, 1, 'rank 1 still proposed attempt 1 in that run (six members are enough)');
    const named = qsOf(c, T).filter((x) => x.q.includes(toHex(c.nodes[X])));
    if (counts) assert.deepEqual(named, [], `rank 1 proposed or signed a Q naming the dealer it holds ${what} against`);
    else assert.ok(named.length > 0, `${what} drops no dealer: rank 1 proposes a Q naming it`);
  });
}
