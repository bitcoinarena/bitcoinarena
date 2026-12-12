// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4681 (wf20 c1-collusion-census-1): ONE SEATED MEMBER DEALS ONE SIGNED, CONSISTENT CLAIM-KEY DEAL WHOSE SEALED SHARES FOR TWO HONEST MEMBERS
// ARE OFF ITS POLYNOMIAL. Not an equivocation (#4251: two deals) - one deal, one signature, the same bytes at every seat.
//
// The two victims refuse the deal at take() (openMyContribution: "a crooked polynomial") and never hold it. The four other honest members
// hold it, signed, at D - so ruling #4353 3 (fullQ) makes them refuse every proposal that leaves the dealer out, and the victims refuse
// every proposal that names it (they do not hold it). There is no complaint in the claim-key DKG (the census DKG has one,
// censusComplaintHolds): nothing proves the deal bad to the four, so they never drop it. At most 4 honest SIGNs per attempt, t = 5:
// the committee's claim key never forms and its paying rounds go VOID. Two colluders split it as one victim each; one seat alone does it.
// Safe behaviour: the six honest members still form one key (the crooked dealer left out, as when it is silent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg, dealDigest } from '../src/dkg.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { dealContribution, encodeContribution } from '../../arena-protocol/src/dkg.js';
import { sealShare } from '../../arena-protocol/src/seal.js';
import { makeCensusComplaint, encodeCensusComplaint } from '../../arena-protocol/src/census-dkg.js';
import { decodeContribution } from '../../arena-protocol/src/dkg.js';
import { scalarFrom32, scalarTo32, FIELD } from '../../arena-protocol/src/shares.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const scalar = () => { for (;;) { const s = scalarFrom32(rand(32)); if (s > 0n && s < FIELD) return s; } };
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;
const K5 = { needed: 5 };

function committee({ size = 7 } = {}) {
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const c = { attacker: 0, deal: null, dealSig: null };
  const fetcherOf = () => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (i === c.attacker) {
      // the attacker serves its one signed deal on GET /dkg and is silent on everything else
      if (u.pathname === '/dkg' && method === 'GET' && c.deal) return new Response(c.deal, { headers: { 'x-arena-deal-sig': c.dealSig } });
      return new Response('no', { status: 409 });
    }
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(o.body));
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
  const runAll = async () => { for (let i = 0; i < size; i++) if (i !== c.attacker) said[i] = await dkgs[i].run(nodes, peersOf(i), { ...K5 }); return said; };
  const epoch = () => dkgs[1].epochFor(nodes).epochId;
  return Object.assign(c, { dkgs, nodes, peersOf, clock, runAll, said, epoch, size });
}

async function settle(c, { steps, stepMs = 5000 }) {
  for (let s = 0; s < steps; s++) { await c.runAll(); await c.runAll(); c.clock.now += stepMs; }
}

async function run({ mode }) {
  const c = committee();
  const honest = [1, 2, 3, 4, 5, 6];
  if (mode !== 'silent') {
    const order = [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
    const e = rand(32);
    const dealt = await dealContribution({ secret: scalarTo32(scalar()), signerNodes: order, epochId: c.epoch(), from: c.nodes[0],
      ephemeralSecret: e, ephemeralPubkey: curve.pointX(e), coefficients: Array.from({ length: 4 }, scalar), needed: 5, curve });
    assert.equal(dealt.ok, true, dealt.why);
    const deal = dealt.contribution;
    if (mode === 'crooked') {
      // THE ATTACK: the envelopes of members 1 and 2 seal a value off the published polynomial (it opens, it does not lie on it)
      for (const victim of [1, 2]) {
        const s = deal.shares.find((x) => toHex(x.signerNodePubkey) === toHex(c.nodes[victim]));
        s.sealed = await sealShare({ value: scalar(), signerNode: s.signerNode, signerNodePubkey: s.signerNodePubkey, ephemeralSecret: e, curve });
      }
    }
    c.deal = encodeContribution(deal);
    c.dealSig = toHex(schnorr.sign(dealDigest(c.epoch(), c.deal), c.dkgs[0].round.identity.secret));
  }
  await settle(c, { steps: 60 });       // 300 s past the start: D at +30 s, then 13 attempt windows - every rank proposes at least once
  const held = honest.map((i) => ({ i, h: c.dkgs[i].signerNodeFor(c.nodes) })).filter((x) => x.h.ok);
  const keys = new Set(held.map((x) => toHex(x.h.pool.groupPublicKey)));
  const why = honest.map((i) => `${i}: ${c.said[i] && c.said[i].why}`).join(' | ');
  return { held: held.length, keys: keys.size, why, c };
}

test('control: a silent seventh member, the six honest form the key', async () => {
  const r = await run({ mode: 'silent' });
  assert.ok(r.held >= 5, `only ${r.held} honest members hold a share (${r.why})`);
  assert.equal(r.keys, 1);
});

test('control: a seventh member that serves a good signed deal and is otherwise silent, the key forms', async () => {
  const r = await run({ mode: 'good' });
  assert.ok(r.held >= 5, `only ${r.held} honest members hold a share (${r.why})`);
  assert.equal(r.keys, 1);
});

test('one member whose one signed deal is crooked for two honest members does not freeze the claim key', async () => {
  const r = await run({ mode: 'crooked' });
  console.log(`  FACTS: ${r.held} of 6 honest members hold a share, ${r.keys} key(s); last word: ${r.why.slice(0, 700)}`);
  assert.ok(r.held >= 5, `the crooked dealer froze the claim key: ${r.held} of 6 honest members hold a share after 13 attempts`);
  assert.equal(r.keys, 1, 'one key');
});

test('a complaint against a good signed deal proves nothing and drops no dealer (no member frames an honest dealer)', async () => {
  const r = await run({ mode: 'good' });
  const { c } = r;
  const deal = decodeContribution(c.deal);
  const victim = c.dkgs[1];
  const mine = deal.shares.find((x) => toHex(x.signerNodePubkey) === toHex(c.nodes[1]));
  const made = makeCensusComplaint({ deal: { runId: deal.epochId, from: deal.from, ephemeralPubkey: deal.ephemeralPubkey }, x: mine.signerNode,
    secret: victim.round.identity.secret, nonce: scalar(), curve });
  const rec = { deal: Buffer.from(c.deal).toString('base64'), sig: c.dealSig, complaint: toHex(encodeCensusComplaint(made)) };
  for (const d of c.dkgs.slice(1)) assert.equal(await d.hearComplaint(c.epoch(), rec), null);
  // and one claiming another member's share x is refused too
  const other = deal.shares.find((x) => toHex(x.signerNodePubkey) === toHex(c.nodes[2]));
  const wrongX = { ...rec, complaint: toHex(encodeCensusComplaint({ ...made, x: other.signerNode })) };
  assert.equal(await c.dkgs[3].hearComplaint(c.epoch(), wrongX), null);
  for (const d of c.dkgs.slice(1)) assert.equal(d.complainedDealers(c.epoch()).size, 0);
});
