// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #1489 q92-seat-gossip-1: ONE SEATED MEMBER THAT TAKES PART IN THE CLAIM-KEY ATTEMPTS AND SERVES TWO VALID DEALINGS OF ITS OWN
// (one to half the honest members, another to the rest, off its own GET /dkg) - the numbered attempts (#4056) leave it in Q, so no
// attempt ever gathers t = 5 signatures and the committee's key never forms.
//
// The whole-committee agreement (dkg-equivocation.test.js, first test) caught this split; under numbered attempts the existing test
// (second test) only shows the case where the equivocating dealer does NOT answer GET /dkg-attempts (then `answered` leaves it out).
// A dealer that answers (it runs the attempt code, signs its ABANDONs and SIGNs) is put in every proposer's Q with whichever of its two
// dealings that proposer holds - and the members holding the other one can never sign (idOf(dealer) !== the id the proposal names;
// the relayed dealing is skipped because they already hold one of that dealer). With a 3/3 split at most 3 honest + the dealer sign.
//
// Not #4088 (a member forges dealings in OTHER members' names; fix: bind c.from to the serving peer) - here the dealer serves its own
// name's dealings. Not #4131 (unsigned bundle `from`) - here the dealer answers with its own correctly signed messages.
// Safe behaviour: the six honest members form one key (the dealer left out), as they do when the equivocating dealer is silent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg } from '../src/dkg.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { dealContribution, encodeContribution } from '../../arena-protocol/src/dkg.js';
import { scalarFrom32, scalarTo32, FIELD } from '../../arena-protocol/src/shares.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const scalar = () => { for (;;) { const s = scalarFrom32(rand(32)); if (s > 0n && s < FIELD) return s; } };
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;
const K5 = { needed: 5 };

function committee({ size = 7 } = {}) {
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const c = { second: null, attacker: null, yGroup: new Set() };
  const fetcherOf = (from) => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(o.body));
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      // THE ATTACK: the dealer serves its second valid dealing to the members of yGroup, its real one to everyone else
      if (i === c.attacker && c.second && c.yGroup.has(from)) return new Response(c.second);
      const held = d.round.epoch(epoch);
      // honest members sign their deal (ruling #4353 1); the equivocating dealer serves both of its deals unsigned (ruling #4358 A: in no Q)
      return held && held.mine ? new Response(held.mine, i === c.attacker ? {} : { headers: { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) } }) : new Response('none', { status: 404 });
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
  const nodes = dkgs.map((d) => d.round.pubkey);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const said = [];
  const runAll = async () => { for (let i = 0; i < size; i++) said[i] = await dkgs[i].run(nodes, peersOf(i), { ...K5 }); return said; };
  const epoch = () => dkgs[0].epochFor(nodes).epochId;
  return Object.assign(c, { dkgs, nodes, peersOf, clock, runAll, said, epoch, size });
}

async function settle(c, { steps, stepMs = 5000 }) {
  for (let s = 0; s < steps; s++) { await c.runAll(); await c.runAll(); c.clock.now += stepMs; }
}

async function run({ attack, proposesFirst = false }) {
  const c = committee();
  const order = [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
  // proposesFirst: the dealer is the member that sorts first, the proposer of attempt 0 (proposerOf), so its proposal reaches every
  // member at D carrying its deal SIGNED (kanban #5220)
  c.attacker = proposesFirst ? c.nodes.findIndex((k) => toHex(k) === toHex(order[0])) : 0;
  const honest = c.nodes.map((_, i) => i).filter((i) => i !== c.attacker);
  if (attack) {
    // the dealer's second dealing: same epoch, same committee, its own key as `from`, valid proof and shares for every member
    const e = rand(32);
    const dealt = await dealContribution({ secret: scalarTo32(scalar()), signerNodes: order, epochId: c.epoch(), from: c.nodes[c.attacker],
      ephemeralSecret: e, ephemeralPubkey: curve.pointX(e), coefficients: Array.from({ length: 4 }, scalar), needed: 5, curve });
    assert.equal(dealt.ok, true, dealt.why);
    c.second = encodeContribution(dealt.contribution);
    c.yGroup = new Set(honest.slice(3));
  }
  await settle(c, { steps: 60 });       // 300 s past the start: D at +30 s, then 13 attempt windows - every rank proposes at least once
  const held = honest.map((i) => ({ i, h: c.dkgs[i].signerNodeFor(c.nodes) })).filter((x) => x.h.ok);
  const keys = new Set(held.map((x) => toHex(x.h.pool.groupPublicKey)));
  const why = honest.map((i) => `${i}: ${c.said[i] && c.said[i].why}`).join(' | ');
  return { held: held.length, keys: keys.size, why };
}

test('control: no equivocation, the key forms among the honest members', async () => {
  const r = await run({ attack: false });
  assert.ok(r.held >= 5, `only ${r.held} honest members hold a share (${r.why})`);
  assert.equal(r.keys, 1);
});

test('one member that answers the attempts and serves two valid dealings of its own does not freeze the claim key', async () => {
  const r = await run({ attack: true });
  console.log(`  FACTS: ${r.held} of 6 honest members hold a share, ${r.keys} key(s); last word: ${r.why.slice(0, 600)}`);
  assert.ok(r.held >= 5, `the equivocating dealer froze the claim key: ${r.held} of 6 honest members hold a share after 13 attempts`);
  assert.equal(r.keys, 1, 'one key');
});

// kanban #5220: the case above failed whenever the dealer happened to sort first (1 run in 7). It proposed attempt 0 at D, and its
// proposal carried its real deal SIGNED (a bundle serves each dealing with its dealer's signature): the half holding that deal unsigned
// took the signature, so from D the dealer was in its B2 set (fullQ) - while the half holding the dealer's other, unsigned deal refused
// the signed one ('keeps another deal of that dealer, unsigned') and could never sign a Q naming it. Every later attempt failed, 4 vs 3.
test('the equivocating dealer that proposes the first attempt does not freeze the claim key either', async () => {
  const r = await run({ attack: true, proposesFirst: true });
  console.log(`  FACTS: ${r.held} of 6 honest members hold a share, ${r.keys} key(s); last word: ${r.why.slice(0, 600)}`);
  assert.ok(r.held >= 5, `the equivocating dealer froze the claim key: ${r.held} of 6 honest members hold a share after 13 attempts`);
  assert.equal(r.keys, 1, 'one key');
});
