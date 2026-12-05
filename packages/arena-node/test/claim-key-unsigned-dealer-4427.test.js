// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4427: A TABLE WHOSE ONLY FIFTH LIVE MEMBER DEALS UNSIGNED NEVER GOT ITS CLAIM KEY AFTER #4251.
//
// Measured live 2026-12-05 06:1xZ (all 14 seats on 1.9 b1663bf2b): the paid RPS table of round 547ce029 is seated 7, threshold 5, epoch
// 9e3a4e41. Two members are gone (ef863bbc vm-24-130: every GET /dkg fails; b7de99f8 workers.dev: 500 / 1103). One member is an outside
// node on older code (b36828fa, trycloudflare): it takes part in the numbered attempts (its GET /dkg-attempts answers ABANDONs) and serves
// its deal from its own GET /dkg with no x-arena-deal-sig header - it predates dealer-signed deals (#4090). The seats b3 b5 b6 each hold
// five deals (438af56f 5549ca25 b36828fa ba8f85d1 d5faf294) and four dealer signatures - all but b36828fa. #4251 (ruling #4358 A) puts only
// a signed deal into an attempt's Q, so Q is 4 < t = 5 for good: no attempt is ever proposed, the table never gets its key, and every
// paid RPS canary waits at "join step -> claim key" ("this signer node is making that table's claim key now"). On 27e081d91 (before
// #4251) Q held the five, and the same tables formed.
//
// The fix: an unsigned deal - kept only when fetched from its dealer's own endpoint (#4088) - counts toward Q only while the signed ones
// are fewer than t. With t signed deals the rule of #4251 holds unchanged (an unsigned equivocating dealer is in no Q:
// wf1489-q92-seat-gossip-1 stays green); below t, no key could form without the unsigned ones, so taking them can cost nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg } from '../src/dkg.js';
import { attemptTimingOf } from '../src/dkg-attempts.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;

// the live shape: seated 7, threshold 5; `dead` members answer nothing and never run; `unsigned` members serve their deal unsigned
function table({ dead = [], unsigned = [], version = null }) {
  const size = 7;
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const fetcherOf = () => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    if (dead.includes(i)) return new Response('error code: 1103', { status: 500 });
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(o.body));
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const held = d.round.epoch(epoch);
      if (!held || !held.mine) return new Response('none', { status: 404 });
      // a seat on code before #4090 sends no x-arena-deal-sig header
      return new Response(held.mine, unsigned.includes(i) ? {} : { headers: { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) } });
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
  for (let i = 0; i < size; i++)
    dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
      deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now }));
  // a seat on code before #4090 signs no deal at all - not its own in GET /dkg, nor in the bundles it pushes or serves
  for (const i of unsigned) dkgs[i].dealSigHex = () => null;
  const nodes = dkgs.map((d) => d.round.pubkey);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const live = [...Array(size).keys()].filter((i) => !dead.includes(i));
  const said = [];
  const runAll = async () => { for (const i of live) said[i] = await dkgs[i].run(nodes, peersOf(i), { needed: 5, ...attemptTimingOf({ protocolVersion: version }) }); };
  return { dkgs, nodes, clock, runAll, said, live };
}

async function play(shape) {
  const c = table(shape);
  for (let s = 0; s < 60; s++) { await c.runAll(); await c.runAll(); c.clock.now += 5000; }   // D at +30 s, then 13 windows: every rank proposes
  const held = c.live.map((i) => ({ i, h: c.dkgs[i].signerNodeFor(c.nodes) })).filter((x) => x.h.ok);
  const keys = new Set(held.map((x) => toHex(x.h.pool.groupPublicKey)));
  const why = c.live.map((i) => `${i}: ${c.said[i] && c.said[i].why}`).join(' | ');
  return { held: held.length, keys: keys.size, why };
}

test('control: five live members, all signed deals - the table key forms', async () => {
  const r = await play({ dead: [5, 6] });
  assert.equal(r.held, 5, `only ${r.held} of the 5 live members hold a share (${r.why})`);
  assert.equal(r.keys, 1);
});

test('kanban #4427: two members gone, the fifth live member deals unsigned (older code) - the table key still forms', async () => {
  const r = await play({ dead: [5, 6], unsigned: [4] });
  console.log(`  FACTS: ${r.held} of 5 live members hold a share, ${r.keys} key(s); last word: ${r.why.slice(0, 400)}`);
  assert.equal(r.held, 5, `no claim key for the table: ${r.held} of the 5 live members hold a share - the unsigned deal kept Q below t`);
  assert.equal(r.keys, 1, 'one key');
});

test('kanban #4427: with t signed deals an unsigned dealer stays out of Q (ruling #4358 A unchanged)', async () => {
  const c = table({ dead: [], unsigned: [6] });
  for (let s = 0; s < 60; s++) { await c.runAll(); await c.runAll(); c.clock.now += 5000; }
  const held = [0, 1, 2, 3, 4, 5].map((i) => c.dkgs[i].signerNodeFor(c.nodes)).filter((h) => h.ok);
  assert.ok(held.length >= 5, `only ${held.length} signed members hold a share`);
  assert.equal(new Set(held.map((h) => toHex(h.pool.groupPublicKey))).size, 1, 'one key');
  // the unsigned dealer is in no Q: it holds no share of the key the six signed members formed
  assert.equal(c.dkgs[6].signerNodeFor(c.nodes).ok, false, 'the unsigned dealer was taken into Q although six deals were signed');
});

// ruling #4433 (comment 13120): the fallback holds for rounds below version 40 and is OFF for version 40 and later - every node that lists
// 40 signs its deals, so an unsigned deal never counts there (#4358 A as ruled)
test('kanban #4427 / ruling #4433: the same table on a round of version 39 - the unsigned deal counts, the key forms', async () => {
  const r = await play({ dead: [5, 6], unsigned: [4], version: 39 });
  assert.equal(r.held, 5, `no claim key on a version-39 round: ${r.held} of 5 hold a share (${r.why.slice(0, 300)})`);
  assert.equal(r.keys, 1);
});

test('kanban #4427 / ruling #4433: the same table on a round of version 40 - the unsigned deal never counts, no key (VOID)', async () => {
  const r = await play({ dead: [5, 6], unsigned: [4], version: 40 });
  console.log(`  FACTS v40: ${r.held} of 5 live members hold a share; last word: ${r.why.slice(0, 300)}`);
  assert.equal(r.held, 0, `a version-40 round formed a key with an unsigned deal in Q (${r.held} hold a share)`);
});

test('ruling #4433: attemptTimingOf marks version 40 and later signed-deals-only, below 40 not', () => {
  assert.equal(attemptTimingOf({ protocolVersion: 40 }).signedDealsOnly, true);
  assert.equal(attemptTimingOf({ protocolVersion: 41n }).signedDealsOnly, true);
  assert.equal(attemptTimingOf({ protocolVersion: 39 }).signedDealsOnly, undefined);
  assert.equal(attemptTimingOf({}).signedDealsOnly, undefined);
});

test('ruling #4433: a version-40 table whose five live members all sign still forms its key', async () => {
  const r = await play({ dead: [5, 6], version: 40 });
  assert.equal(r.held, 5, `only ${r.held} of 5 hold a share (${r.why.slice(0, 300)})`);
  assert.equal(r.keys, 1);
});
