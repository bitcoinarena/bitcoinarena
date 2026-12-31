// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4681 (wf20 c1-collusion-census-1): ONE SEATED MEMBER DEALS ONE SIGNED, CONSISTENT CLAIM-KEY DEAL WHOSE SEALED SHARES FOR TWO HONEST MEMBERS
// ARE OFF ITS POLYNOMIAL. Not an equivocation (#4251: two deals) - one deal, one signature, the same bytes at every seat.
//
// The two victims refuse the deal at take() (openMyContribution: "a crooked polynomial") and never hold it. The four other honest members
// hold it, signed, at D - so ruling #4353 3 (fullQ) makes them refuse every proposal that leaves the dealer out, and the victims refuse
// every proposal that names it (they do not hold it). At most 4 honest SIGNs per attempt, t = 5.
// Since ruling 21954 on #6273 a seat that cannot open its share drops the deal and tells nobody: the claim-key DKG has no complaint. So such a
// deal stops that key when fewer than t members can read it (the round is VOID, no stake is taken); with t readers the key is made with it.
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
import { makeCensusComplaint, encodeCensusComplaint, censusComplaintHolds } from '../../arena-protocol/src/census-dkg.js';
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
  const c = { attacker: 0, deal: null, dealSig: null, complaint: null, complaintsServed: 0 };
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
      if (a.ok && i === 1 && c.complaint) { c.complaintsServed++; return new Response(JSON.stringify({ ...JSON.parse(a.text), complaints: [c.complaint] })); }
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
  const runAll = async () => { for (let i = 0; i < size; i++) if (i !== c.attacker) said[i] = await dkgs[i].run(nodes, peersOf(i), { ...K5, ...c.times }); return said; };
  const epoch = () => dkgs[1].epochFor(nodes).epochId;
  return Object.assign(c, { dkgs, nodes, peersOf, clock, runAll, said, epoch, size });
}

async function settle(c, { steps, stepMs = 5000 }) {
  for (let s = 0; s < steps; s++) { await c.runAll(); await c.runAll(); c.clock.now += stepMs; }
}

async function run({ mode, victims = [1, 2], complaint = false, times = {} }) {
  const c = committee();
  c.times = times;
  const honest = [1, 2, 3, 4, 5, 6];
  if (mode !== 'silent') {
    const order = [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
    const e = rand(32);
    const dealt = await dealContribution({ secret: scalarTo32(scalar()), signerNodes: order, epochId: c.epoch(), from: c.nodes[0],
      ephemeralSecret: e, ephemeralPubkey: curve.pointX(e), coefficients: Array.from({ length: 4 }, scalar), needed: 5, curve });
    assert.equal(dealt.ok, true, dealt.why);
    const deal = dealt.contribution;
    if (mode === 'crooked') {
      // THE ATTACK: the envelopes of the victims seal a value off the published polynomial (it opens, it does not lie on it)
      for (const victim of victims) {
        const s = deal.shares.find((x) => toHex(x.signerNodePubkey) === toHex(c.nodes[victim]));
        s.sealed = await sealShare({ value: scalar(), signerNode: s.signerNode, signerNodePubkey: s.signerNodePubkey, ephemeralSecret: e, curve });
      }
    }
    c.deal = encodeContribution(deal);
    c.dealSig = toHex(schnorr.sign(dealDigest(c.epoch(), c.deal), c.dkgs[0].round.identity.secret));
    if (complaint) {
      // member 1's true complaint, as code before ruling 21954 built and served it
      const signed = decodeContribution(c.deal);
      const share = signed.shares.find((x) => toHex(x.signerNodePubkey) === toHex(c.nodes[1]));
      const made = makeCensusComplaint({ deal: { runId: signed.epochId, from: signed.from, ephemeralPubkey: signed.ephemeralPubkey }, x: share.signerNode,
        secret: c.dkgs[1].round.identity.secret, nonce: scalar(), curve });
      const sealed = [];
      for (const s of signed.shares) sealed[s.signerNode - 1] = { x: s.signerNode, bytes: s.sealed };
      const proven = await censusComplaintHolds({ complaint: made, deal: { runId: signed.epochId, from: signed.from, ephemeralPubkey: signed.ephemeralPubkey,
        commitments: signed.commitments, sealed }, holders: [{ key: toHex(c.nodes[1]), ids: [share.signerNode] }], curve });
      assert.equal(proven.ok, true, proven.why);
      c.complaint = { deal: Buffer.from(c.deal).toString('base64'), sig: c.dealSig, complaint: toHex(encodeCensusComplaint(made)) };
    }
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

const namesNobody = (c) => {
  for (let i = 1; i < c.size; i++)
    for (const kind of ['dealbad-', 'dealeq-']) assert.equal(c.dkgs[i].round.dkgAttemptsOfKind(c.epoch(), kind).length, 0, `member ${i} keeps no ${kind} row`);
};

// ruling 21954 on #6273: with no complaint, four readers of five needed make no key
test('a key that fewer than five members can read is not made: the round is VOID and nobody is named', async () => {
  const r = await run({ mode: 'crooked', times: { seatingCloseMs: 1_000_000, voidAtMs: 1_100_000 } });
  assert.equal(r.held, 0, `no member holds a share of a key (${r.why})`);
  for (let i = 1; i < r.c.size; i++) assert.deepEqual([r.c.said[i].ok, r.c.said[i].void], [false, true], r.c.said[i].why);
  namesNobody(r.c);
});

// ruling 21954 on #6273: a complaint in a peer's bundle is not read and drops no dealer
test('a complaint in a peer\'s bundle is not read: a true one drops no dealer, the five who can read the deal make the key with it', async () => {
  const r = await run({ mode: 'crooked', victims: [1], complaint: true });
  const { c } = r;
  assert.ok(c.complaintsServed > 0, 'the complaint was served in a bundle');
  assert.equal(r.held, 5, `the five who can read the deal hold a share (${r.why})`);
  assert.equal(r.keys, 1, 'one key');
  assert.equal(c.dkgs[1].signerNodeFor(c.nodes).ok, false, 'the member that could not read the deal keeps no share');
  namesNobody(c);
});
