// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r50 entry-1 (find-only): ONE seat that proposes the claim key's attempt freezes the committee's key for good.
//
// A seat signs an attempt's proposal when it is in Q and holds Q's dealings (dkg.js finishAttempts step 3) - nothing checks that Q
// names every member whose dealing it holds. A seat of rank 0 (a node key ground to sort first) proposes attempt 0 with
// Q = itself + four honest members, pushes it without its own SIGN and then signs neither SIGN nor ABANDON(0). The four honest
// members sign attempt 0 (4 of 5), and can never sign again: only the two members outside Q abandon 0 - three ABANDON(0) are needed.
// No later proposal reaches five signers either. The committee's claim key never forms: every paying round it serves is VOID.
// Safe: six honest, live members form the key (as they do when that seat is only silent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg } from '../src/dkg.js';
import * as A from '../src/dkg-attempts.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { decodeContribution, contributionId, groupKeyOf } from '../../arena-protocol/src/dkg.js';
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
    deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now });
  for (let i = 0; i < size; i++) dkgs.push(make(new Round(openStore(':memory:')), i));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const byRank = nodes.map((k, i) => ({ h: toHex(k), i })).sort((a, b) => (a.h < b.h ? -1 : 1)).map((x) => x.i);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const said = [];
  const runAll = async (optsOf = () => ({})) => {
    for (let i = 0; i < size; i++) if (!dead.has(i)) said[i] = await dkgs[i].run(nodes, peersOf(i), { ...K5, ...optsOf(i) });
    return said;
  };
  const epoch = () => dkgs[0].epochFor(nodes).epochId;
  const rows = (i, kind) => dkgs[i].round.dkgAttempts(epoch()).filter((r) => r.kind === kind);
  return { dkgs, nodes, byRank, peersOf, clock, dead, runAll, said, epoch, rows };
}
const holders = (c) => c.dkgs.map((d, i) => ({ i, held: c.dead.has(i) ? { ok: false } : d.signerNodeFor(c.nodes) })).filter((x) => x.held.ok);
async function settle(c, { steps = 10, stepMs = 5000, optsOf } = {}) {
  for (let s = 0; s < steps; s++) { await c.runAll(optsOf); await c.runAll(optsOf); c.clock.now += stepMs; }
}

async function dealtCommittee() {
  const c = committee();
  const SC = c.clock.now + 60000;
  const optsOf = () => ({ seatingCloseMs: SC });
  await c.runAll(optsOf); await c.runAll(optsOf);                 // all 7 dealt before D
  for (let i = 0; i < 7; i++) assert.equal(c.dkgs[i].round.contributionsOf(c.epoch()).length, 7, `member ${i} holds all 7 dealings`);
  return { c, optsOf, D: SC + 30000 };
}

test('control: the rank-0 seat only silent from D - six honest members form the key', async () => {
  const { c, optsOf, D } = await dealtCommittee();
  const bad = c.byRank[0];
  c.dead.add(bad);
  c.clock.now = D + 1000;
  await settle(c, { steps: 20, stepMs: 5000, optsOf });
  assert.equal(holders(c).length, 6, `the six honest members hold the key (${c.said.map((s) => s && s.why).filter(Boolean)[0]})`);
});

test('the rank-0 seat proposes attempt 0 with Q of five (itself + four honest), withholds its SIGN and ABANDON: the key must still form', async () => {
  const { c, optsOf, D } = await dealtCommittee();
  const bad = c.byRank[0];
  const four = [c.byRank[1], c.byRank[2], c.byRank[3], c.byRank[4]];
  c.clock.now = D + 1000;                                         // attempt 0, the attacker's
  // the attacker's proposal: a valid one by every check (its attempt, signed, Q of t members, no proof needed at k = 0)
  const ep = c.epoch();
  const qDealers = new Set([bad, ...four].map((i) => toHex(c.nodes[i])));
  const contribs = c.dkgs[bad].round.contributionsOf(ep).map((r) => decodeContribution(new Uint8Array(r.bytes))).filter((x) => qDealers.has(toHex(x.from)));
  assert.equal(contribs.length, 5);
  const key = groupKeyOf(contribs, curve);
  assert.ok(key.ok);
  const p = A.makeProposal({ epochId: ep, k: 0, proposer: c.nodes[bad], q: contribs.map((x) => ({ dealer: x.from, id: contributionId(x) })),
    claimPk: key.groupPublicKey, abandons: [] }, (d) => schnorr.sign(d, c.dkgs[bad].round.identity.secret));
  const push = A.encodeBundle({ from: c.nodes[bad], messages: [p] });  // POST /dkg-attempts - no SIGN of its own
  for (const i of four) { const a = await c.dkgs[i].answerProposal(ep, push); assert.ok(a.ok, a.why); }
  // kanban #4090, ruling #4352 B2 + B3: a proposal without its proposer's own SIGN, and one leaving out members held at D, is signed by nobody
  for (const i of four) assert.deepEqual(c.rows(i, 'sign').map((r) => r.k), [], `honest member ${i} signed the attacker's attempt 0`);
  c.dead.add(bad);                                                // from here the attacker answers nothing: no SIGN, no ABANDON(0)
  await settle(c, { steps: 40, stepMs: 10000, optsOf });           // ~13 attempts later
  const h = holders(c);
  assert.equal(h.length, 6, `one seat's attempt must not freeze the key: ${h.length} of the 6 honest members hold it `
    + `(a signer of 0 says: ${c.said[four[0]].why}; rank 5 says: ${c.said[c.byRank[5]].why}; signs of the four: `
    + `${four.map((i) => c.rows(i, 'sign').map((r) => r.k).join(',')).join(' | ')})`);
});
