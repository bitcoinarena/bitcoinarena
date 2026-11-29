// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Regression tests for kanban #3937 (audit gossip a9-1-1, gap after #3852):
// POST /dkg answers cheaply (no EC work, no repeated peer pulls) for unknown epochs, non-committee dealers,
// held dealers, finished epochs, repeated refused/asks-dealer bodies, and floods/variants for a missing dealer,
// while preserving honest re-posts, #3852 pull-from-dealer protection, and convergence once the missing dealer deals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg, DKG_ASKS_DEALER } from '../src/dkg.js';
import { serve } from '../src/server.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import {
  epochId, dealContribution, encodeContribution, decodeContribution,
} from '../../arena-protocol/src/dkg.js';
import { scalarFrom32, FIELD } from '../../arena-protocol/src/shares.js';

const baseCurve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const scalar = () => { for (;;) { const s = rand(32); const v = scalarFrom32(s); if (v > 0n && v < FIELD) return { bytes: s, val: v }; } };

/** Wrap every function on `baseCurve` so every EC operation increments `ops`. */
function countingCurve() {
  let ops = 0;
  const curve = Object.fromEntries(Object.entries(baseCurve).map(([k, v]) => [
    k, typeof v === 'function' ? (...a) => { ops++; return v(...a); } : v,
  ]));
  return { curve, ops: () => ops, reset: () => { ops = 0; } };
}

async function forgeDeal({ order, epoch, from, needed }) {
  const s = scalar();
  const eph = rand(32);
  const dealt = await dealContribution({
    secret: s.bytes, signerNodes: order, epochId: epoch, from,
    ephemeralSecret: eph, ephemeralPubkey: baseCurve.pointX(eph),
    coefficients: Array.from({ length: needed - 1 }, () => scalar().val),
    needed, curve: baseCurve,
  });
  assert.equal(dealt.ok, true, dealt.why);
  return encodeContribution(dealt.contribution);
}

function flipOtherEnvelope(bytes, myPubkey, i) {
  const c = decodeContribution(bytes);
  const other = c.shares.findIndex((s) => Buffer.compare(Buffer.from(s.signerNodePubkey), Buffer.from(myPubkey)) !== 0);
  c.shares[other].sealed = Uint8Array.from(c.shares[other].sealed);
  c.shares[other].sealed[i % c.shares[other].sealed.length] ^= 1 + (i >> 6);
  return encodeContribution(c);
}

test('#3937: unknown epoch, non-committee dealer, held dealer, and finished epoch do zero EC work on POST /dkg', async () => {
  const n = 5, needed = 4;
  const cc = countingCurve();
  let gets = 0;
  const dkgs = [];
  const fetcher = async (url, opts = {}) => {
    const u = new URL(url); const d = dkgs[Number(u.hostname.slice(1))]; const method = opts.method || 'GET';
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(opts.body));
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      gets++;
      const held = d.round.epoch(epoch);
      return held && held.mine ? new Response(held.mine) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-agreement') {
      const a = d.agreementBytes(epoch);
      return a.ok ? new Response(a.bytes) : new Response('none', { status: 404 });
    }
    return new Response('no such door', { status: 404 });
  };
  dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve: cc.curve, random: rand, fetcher }));
  for (let i = 1; i < n; i++) dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve: baseCurve, random: rand, fetcher }));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const order = [...nodes].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const epoch = dkgs[0].epochFor(nodes).epochId;

  // 1. Unknown epoch (before node 0 has dealt) -> zero EC work
  const unknownEpoch = rand(32);
  const unknownBytes = await forgeDeal({ order, epoch: unknownEpoch, from: nodes[1], needed });
  cc.reset();
  const rUnknown = await dkgs[0].accept(unknownBytes);
  assert.equal(rUnknown.ok, false);
  assert.match(rUnknown.why, /knows no such epoch/);
  assert.equal(cc.ops(), 0, 'unknown epoch ran EC work');

  // 2. Open epoch (member 4 hasn't dealt yet): non-committee dealer -> zero EC work; held dealer -> zero EC work
  for (let i = 0; i < 4; i++) await dkgs[i].deal(nodes, { needed });
  await dkgs[0].run(nodes, peersOf(0), { needed });
  assert.equal(dkgs[0].round.epoch(epoch).share, null, 'key not yet made while member 4 is missing');

  const outsider = schnorr.getPublicKey(rand(32));
  const outsiderOrder = [...order.slice(0, n - 1), outsider].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const outsiderBytes = await forgeDeal({ order: outsiderOrder, epoch, from: outsider, needed });
  cc.reset();
  const rOutsider = await dkgs[0].accept(outsiderBytes);
  assert.equal(rOutsider.ok, false);
  assert.match(rOutsider.why, /not on this committee/);
  assert.equal(cc.ops(), 0, 'non-committee dealer ran EC work');

  // Member 1 is ALREADY held (even though key is not finished yet)
  const forgedForHeld = await forgeDeal({ order, epoch, from: nodes[1], needed });
  cc.reset();
  const getsBefore = gets;
  for (let i = 0; i < 10; i++) {
    const r = await dkgs[0].accept(i === 0 ? forgedForHeld : flipOtherEnvelope(forgedForHeld, nodes[0], i));
    assert.equal(r.ok, false);
    assert.match(r.why, /already holds a different contribution/);
  }
  assert.equal(cc.ops(), 0, 'forged deals for an already-held dealer ran EC work');
  assert.equal(gets, getsBefore, 'forged deals for an already-held dealer triggered peer pulls');

  // Honest re-post of member 1's real stored contribution still succeeds with zero EC work
  const real1 = dkgs[1].round.epoch(epoch).mine;
  cc.reset();
  const rReal1 = await dkgs[0].accept(real1);
  assert.equal(rReal1.ok, true);
  assert.equal(rReal1.fresh, false);
  assert.equal(cc.ops(), 0, 'honest re-post ran EC work');

  // 3. Finish the committee's key, then re-verify honest re-post (ok) vs forged variants (refused, 0 EC, 0 pulls)
  await dkgs[4].deal(nodes, { needed });
  for (let pass = 0; pass < 3; pass++) {
    const res = await Promise.all(dkgs.map((d, i) => d.run(nodes, peersOf(i), { needed })));
    if (res.every((x) => x.ok)) break;
  }
  assert.ok(dkgs[0].round.epoch(epoch).share, 'key is now made');

  cc.reset();
  const getsAfterFinish = gets;
  assert.equal((await dkgs[0].accept(real1)).ok, true, 'honest re-post after finish still succeeds');
  const forgedAfter = await forgeDeal({ order, epoch, from: nodes[2], needed });
  for (let i = 0; i < 20; i++) {
    const r = await dkgs[0].accept(i < 10 ? forgedAfter : flipOtherEnvelope(forgedAfter, nodes[0], i));
    assert.equal(r.ok, false);
  }
  assert.equal(cc.ops(), 0, 'forged deals after finish ran EC work');
  assert.equal(gets, getsAfterFinish, 'forged deals after finish triggered peer pulls');
});

test('#3937: missing dealer flood (identical repeats, variants, concurrent burst, bad proof) bounds EC and pulls and still accepts real deal on run()', async () => {
  let clock = 10000;
  const n = 4, needed = 3;
  const cc = countingCurve();
  let pulls = 0;
  const dkgs = [];
  const fetcher = async (url, opts = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const d = dkgs[i]; const method = opts.method || 'GET';
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(opts.body));
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      if (i === 3) pulls++;
      const held = d.round.epoch(epoch);
      return held && held.mine ? new Response(held.mine) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-agreement') {
      const a = d.agreementBytes(epoch);
      return a.ok ? new Response(a.bytes) : new Response('none', { status: 404 });
    }
    return new Response('no such door', { status: 404 });
  };
  dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve: cc.curve, random: rand, fetcher, now: () => clock, postPullMs: 5000, postDealerMs: 2000 }));
  for (let i = 1; i < n; i++) dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve: baseCurve, random: rand, fetcher }));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const order = [...nodes].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const epoch = dkgs[0].epochFor(nodes).epochId;

  // Nodes 0, 1, 2 deal and run; node 3 is missing
  for (let i = 0; i < 3; i++) await dkgs[i].run(nodes, peersOf(i), { needed });
  const forged = await forgeDeal({ order, epoch, from: nodes[3], needed });

  // Concurrent burst of 20 identical + 20 envelope-flipped variants while node 3 is missing
  cc.reset();
  const pullsBefore = pulls;
  const burst = [
    ...Array.from({ length: 20 }, () => forged),
    ...Array.from({ length: 20 }, (_, i) => flipOtherEnvelope(forged, nodes[0], i)),
  ];
  const results = await Promise.all(burst.map((b) => dkgs[0].accept(b)));
  for (const r of results) {
    assert.equal(r.ok, false);
    assert.equal(r.asksDealer, true);
    assert.equal(r.why, DKG_ASKS_DEALER);
  }
  const firstOps = cc.ops();
  assert.ok(firstOps > 0, 'first copy was verified');
  assert.equal(pulls - pullsBefore, 1, 'burst of 40 posts started at most 1 pull');

  // Sending 20 more identical + 20 more variants within cooldown costs 0 EC ops and 0 pulls
  cc.reset();
  for (const b of burst) {
    const r = await dkgs[0].accept(b);
    assert.equal(r.ok, false);
    assert.equal(r.asksDealer, true);
  }
  assert.equal(cc.ops(), 0, 'repeats and variants within cooldown ran zero EC ops');
  assert.equal(pulls - pullsBefore, 1, 'repeats and variants within cooldown triggered zero pulls');

  // Advance past postDealerMs (2s) but still inside postPullMs (5s): identical bytes STILL cached (0 EC, 0 pulls)
  clock += 2500;
  cc.reset();
  const rSameAfterDealerWindow = await dkgs[0].accept(forged);
  assert.equal(rSameAfterDealerWindow.ok, false);
  assert.equal(rSameAfterDealerWindow.asksDealer, true);
  assert.equal(cc.ops(), 0, 'exact repeat stays cached across postPullMs');
  assert.equal(pulls - pullsBefore, 1, 'exact repeat triggered no pull');

  // Bad-proof body: checked once after postDealerMs, then exact repeat stays permanently cached (409, 0 EC) even after postPullMs
  const bad = decodeContribution(forged);
  bad.proof = Uint8Array.from(bad.proof);
  bad.proof[0] ^= 0xff;
  const badBytes = encodeContribution(bad);
  cc.reset();
  const rBad1 = await dkgs[0].accept(badBytes);
  assert.equal(rBad1.ok, false);
  assert.match(rBad1.why, /proof of knowledge does not verify/);
  assert.ok(cc.ops() > 0);
  clock += 60000;
  cc.reset();
  const rBad2 = await dkgs[0].accept(badBytes);
  assert.equal(rBad2.ok, false);
  assert.match(rBad2.why, /proof of knowledge does not verify/);
  assert.equal(cc.ops(), 0, 'invalid-proof body stays refused without re-running EC');

  // Now honest node 3 deals; EVEN WITHOUT advancing clock, node 0's run() pulls it (pushed=false) and the committee finishes
  await dkgs[3].deal(nodes, { needed });
  let said = [];
  for (let pass = 0; pass < 3; pass++) said = await Promise.all(dkgs.map((d, i) => d.run(nodes, peersOf(i), { needed })));
  assert.ok(said.every((s) => s.ok), said.map((s) => s.why).join(' | '));
  // Honest re-post of node 3's real contribution now answers ok/already
  const rHonest3 = await dkgs[0].accept(dkgs[3].round.epoch(epoch).mine);
  assert.equal(rHonest3.ok, true);
  assert.equal(rHonest3.fresh, false);
});

test('#3937 HTTP POST /dkg: finished epoch answers 200 on honest re-post and 409 quickly on forged copies', async () => {
  const nodes = [];
  for (let i = 0; i < 3; i++)
    nodes.push(await serve(openStore(':memory:'), { plugins: [], port: 0, funded: () => true, poolCurve: baseCurve }));
  try {
    for (const node of nodes) node.dkg.peers = nodes.filter((o) => o !== node).map((o) => `http://127.0.0.1:${o.port}`);
    const signerNodes = nodes.map((x) => x.round.pubkey);
    const order = [...signerNodes].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    for (let pass = 0; pass < 3; pass++) {
      for (const node of nodes) await node.dkg.run(signerNodes, node.dkg.peers, { needed: 2 });
    }
    for (const node of nodes) assert.equal(node.dkg.signerNodeFor(signerNodes).ok, true);
    const epoch = epochId(order);

    // Honest re-post -> 200 already
    const real1 = nodes[1].round.epoch(epoch).mine;
    const honestRes = await fetch(`http://127.0.0.1:${nodes[0].port}/dkg`, { method: 'POST', body: real1 });
    assert.equal(honestRes.status, 200);
    assert.equal((await honestRes.text()).trim(), 'already');

    // Forged deal for held dealer -> 409, fast
    const forged = await forgeDeal({ order, epoch, from: nodes[1].round.pubkey, needed: 2 });
    const forgedRes = await fetch(`http://127.0.0.1:${nodes[0].port}/dkg`, { method: 'POST', body: forged });
    assert.equal(forgedRes.status, 409);
    assert.match((await forgedRes.text()).trim(), /already holds a different contribution/);
  } finally {
    await Promise.all(nodes.map((x) => x.close()));
  }
});
