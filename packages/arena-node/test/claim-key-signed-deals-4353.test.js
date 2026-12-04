// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// DEALER-SIGNED DEALS AND B2 (kanban #4090, spec ruling #4353 comment 12619, correcting #4352 B1/B2).
//
// 1. A deal is signed by its dealer (BIP-340, node identity key, tagged "ARENA/v1/DkgDeal" over scope id || contribution bytes); a signed
//    deal is kept from anywhere and relayed to everyone before D (B1). 2. An unsigned deal (older code) is kept only from its dealer's own
//    endpoint and never relayed. 3. B2: a seat signs a proposal only if Q holds every member whose SIGNED deal it held at D, less proven
//    equivocating dealers. 4. Two different signed deals of one dealer are the pair: both served, neither kept, that dealer in no Q.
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
import { dealContribution, encodeContribution, decodeContribution, contributionId, groupKeyOf } from '../../arena-protocol/src/dkg.js';
import { scalarFrom32, scalarTo32, FIELD } from '../../arena-protocol/src/shares.js';
import { dealDigest } from '../src/dkg.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;
const K5 = { needed: 5 };

function committee({ size = 7 } = {}) {
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const dead = new Set();
  const reach = { ok: () => true };     // reach.ok(from, to, path, method)
  const unsignedSeats = new Set();      // seats on older code: their deals travel without a signature
  const fetcherOf = (from) => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    if (dead.has(i) || !reach.ok(from, i, u.pathname, method)) return new Response('no answer', { status: 503 });
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(o.body), unsignedSeats.has(from) ? null : ((o.headers || {})['x-arena-deal-sig'] || null));   // kanban #4090: a deal with its dealer's signature (#4353)
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const held = d.round.epoch(epoch);
      return held && held.mine ? new Response(held.mine, unsignedSeats.has(i) ? {} : { headers: { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) } }) : new Response('none', { status: 404 });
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
  // `optsOf(i)`: the run's timing for member i (the round it runs for)
  const runAll = async (optsOf = () => ({})) => {
    for (let i = 0; i < size; i++) if (!dead.has(i)) said[i] = await dkgs[i].run(nodes, peersOf(i), { ...K5, ...optsOf(i) });
    return said;
  };
  const epoch = () => dkgs[0].epochFor(nodes).epochId;
  const rows = (i, kind) => dkgs[i].round.dkgAttempts(epoch()).filter((r) => r.kind === kind);
  // A RESTART: a new Dkg over the same database - nothing in memory survives
  const restart = (i) => { dkgs[i] = make(dkgs[i].round, i); };
  return { dkgs, nodes, byRank, peersOf, clock, dead, reach, unsignedSeats, runAll, said, epoch, rows, restart, size };
}

const holders = (c) => c.dkgs.map((d, i) => ({ i, held: c.dead.has(i) ? { ok: false } : d.signerNodeFor(c.nodes) })).filter((x) => x.held.ok);

async function settle(c, { steps = 10, stepMs = 5000, optsOf } = {}) {
  for (let s = 0; s < steps; s++) { await c.runAll(optsOf); await c.runAll(optsOf); c.clock.now += stepMs; }
}



const scalar = () => { for (;;) { const s = scalarFrom32(rand(32)); if (s > 0n && s < FIELD) return s; } };
const holdersKeys = (c) => new Set(holders(c).map((x) => toHex(x.held.pool.groupPublicKey)));

test('a dealer that signs two different deals for two halves of the committee: the pair reaches every seat, the dealer is in no Q, the six form one key', async () => {
  const c = committee();
  const X = c.byRank[3];
  c.dead.add(X);                                                   // the equivocating dealer answers nothing itself
  const SC = c.clock.now + 60000;
  const optsOf = () => ({ seatingCloseMs: SC });
  await c.runAll(optsOf);                                          // the six deal and exchange
  const ep = c.epoch();
  const order = [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
  const forge = async () => {
    const e = rand(32);
    const d = await dealContribution({ secret: scalarTo32(scalar()), signerNodes: order, epochId: ep, from: c.nodes[X], ephemeralSecret: e,
      ephemeralPubkey: curve.pointX(e), coefficients: Array.from({ length: 4 }, scalar), needed: 5, curve });
    assert.ok(d.ok, d.why);
    const bytes = encodeContribution(d.contribution);
    return { bytes, sig: toHex(schnorr.sign(dealDigest(ep, bytes), c.dkgs[X].round.identity.secret)) };
  };
  const a = await forge(), b = await forge();
  const six = [0, 1, 2, 4, 5, 6].map((r) => c.byRank[r]);
  for (const [n, i] of six.entries()) { const t = await c.dkgs[i].take(n < 3 ? a.bytes : b.bytes, { sig: n < 3 ? a.sig : b.sig }); assert.ok(t.ok, t.why); }
  await c.runAll(optsOf); await c.runAll(optsOf);                  // signed deals are relayed (B1): each half gets the other's
  for (const i of six) assert.ok(c.dkgs[i].dealerEquivocated(ep, toHex(c.nodes[X])), `member ${i} holds the pair`);
  c.clock.now = SC + 30000 + 1000;
  await settle(c, { steps: 10, stepMs: 3000, optsOf });
  assert.equal(holders(c).length, 6, `the six hold the key (${c.said.map((s) => s && s.why).filter(Boolean)[0]})`);
  assert.equal(holdersKeys(c).size, 1);
  const q = JSON.parse(c.rows(six[0], 'formed')[0].text).q;
  assert.ok(!q.includes(toHex(c.nodes[X])), 'the equivocating dealer is in no Q');
});

test('rank 0 proposes |Q| = t WITH its SIGN while two more members\' signed deals were held at D: refused by all (B2), abandoned, the next proposal is full', async () => {
  const c = committee();
  const SC = c.clock.now + 60000;
  const D = SC + 30000;
  const optsOf = () => ({ seatingCloseMs: SC });
  await c.runAll(optsOf); await c.runAll(optsOf);                 // all 7 signed deals everywhere before D
  const bad = c.byRank[0];
  const four = [c.byRank[1], c.byRank[2], c.byRank[3], c.byRank[4]];
  const ep = c.epoch();
  const sk = c.dkgs[bad].round.identity.secret;
  const qDealers = new Set([bad, ...four].map((i) => toHex(c.nodes[i])));
  const contribs = c.dkgs[bad].round.contributionsOf(ep).map((r) => decodeContribution(new Uint8Array(r.bytes))).filter((x) => qDealers.has(toHex(x.from)));
  const key = groupKeyOf(contribs, curve);
  const p = A.makeProposal({ epochId: ep, k: 0, proposer: c.nodes[bad], q: contribs.map((x) => ({ dealer: x.from, id: contributionId(x) })),
    claimPk: key.groupPublicKey, abandons: [] }, (d) => schnorr.sign(d, sk));
  const s = A.makeSign({ epochId: ep, k: 0, signer: c.nodes[bad], proposal: p.digest }, (d) => schnorr.sign(d, sk));
  c.dead.add(bad);
  c.clock.now = D + 1000;
  const push = A.encodeBundle({ from: c.nodes[bad], messages: [p, s] });
  for (const i of four) { const a = await c.dkgs[i].answerProposal(ep, push); assert.ok(a.ok, a.why); }
  for (const i of four) assert.deepEqual(c.rows(i, 'sign').map((r) => r.k), [], `member ${i} refused the |Q| = t proposal`);
  await settle(c, { steps: 20, stepMs: 5000, optsOf });
  const h = holders(c);
  assert.equal(h.length, 6, `the six honest hold the key (${c.said.map((x) => x && x.why).filter(Boolean)[0]})`);
  const f = JSON.parse(c.rows(four[0], 'formed')[0].text);
  assert.ok(f.k >= 1 && f.q.length === 7, `formed in attempt ${f.k} with a full Q of ${f.q.length}`);
});

test('a mixed committee: two seats on older code send unsigned deals - kept from their own endpoints, nobody refuses over them, the key forms', async () => {
  const c = committee();
  c.unsignedSeats.add(c.byRank[5]); c.unsignedSeats.add(c.byRank[6]);
  const SC = c.clock.now + 60000;
  const optsOf = () => ({ seatingCloseMs: SC });
  await c.runAll(optsOf); await c.runAll(optsOf);
  c.clock.now = SC + 30000 + 1000;
  await settle(c, { steps: 8, stepMs: 3000, optsOf });
  assert.ok(holders(c).length >= 5, `${holders(c).length} hold the key (${c.said.map((x) => x && x.why).filter(Boolean)[0]})`);
  assert.equal(holdersKeys(c).size, 1);
});

test('a signed deal whose signature does not hold under the dealer it names is refused; an unsigned pushed one is not kept', async () => {
  const c = committee();
  const SC = c.clock.now + 60000;
  await c.runAll(() => ({ seatingCloseMs: SC }));
  const ep = c.epoch();
  const i = c.byRank[0], j = c.byRank[1];
  const mine = new Uint8Array(c.dkgs[j].round.epoch(ep).mine);
  const wrong = toHex(schnorr.sign(dealDigest(ep, mine), c.dkgs[i].round.identity.secret));      // signed by somebody else
  const t = await c.dkgs[c.byRank[2]].take(mine, { sig: wrong });
  assert.equal(t.ok, false); assert.match(t.why, /signature does not hold/);
});
