// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE DEALER, TWO VALID CONTRIBUTIONS - AND NO HONEST SIGNER NODE KEEPS A SHARE OF EITHER KEY.
//
// Measured before the agreement step (this file at its first run): on 5 of 7,
// all six honest signer nodes took the contribution meant for them (201) and finished
// - on 2 distinct group keys and 2 distinct pool addresses.
//
// Ownership is closed (0672ceb): a contribution without a valid proof of
// knowledge is refused. What is left is agreement. A dishonest signer node deals two
// DIFFERENT contributions - both with valid proofs and valid shares for every
// signer node, so every per-contribution check passes - and sends one to some honest
// signer nodes and the other to the rest. Each honest signer node combines what it holds.
//
// Now every signer node signs the set it combined and keeps its share only when every
// signer node signed the same one: the split is refused, naming the dealer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';

import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { epochId, dealContribution, encodeContribution } from '../../arena-protocol/src/dkg.js';
import { poolOutput } from '../../arena-protocol/src/pool.js';
import { scalarFrom32, scalarTo32, FIELD } from '../../arena-protocol/src/shares.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const scalar = () => { for (;;) { const s = scalarFrom32(rand(32)); if (s > 0n && s < FIELD) return s; } };
const sortKeys = (ks) => [...ks].sort((a, b) => (toHex(a) < toHex(b) ? -1 : toHex(a) > toHex(b) ? 1 : 0));

// kanban #4056 (ruling #4055): a round committee's key is agreed by numbered attempts, nothing signed before the deadline. `qualified`
// false is the whole-committee agreement (a federation's reserve key, and the round key before #4051) the first test was written for.
const ATTEMPTS = { deadlineMs: 1500, windowMs: 3000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function equivocate({ honestCount, qualified = false }) {
  const honest = [];
  for (let i = 0; i < honestCount; i++)
    honest.push(await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, poolCurve: curve,
      dkgQualified: qualified, dkgTiming: ATTEMPTS }));
  for (const node of honest)
    node.dkg.peers = honest.filter((o) => o !== node).map((o) => `http://127.0.0.1:${o.port}`);
  const attackerSecret = rand(32);
  const attackerPub = schnorr.getPublicKey(attackerSecret);
  const order = sortKeys([...honest.map((n) => n.round.pubkey), attackerPub]);
  const epoch = epochId(order);
  const needed = order.length === 2 ? 2 : 5;
  return { honest, attackerPub, order, epoch, needed, close: () => Promise.all(honest.map((n) => n.close())) };
}

async function contributionOf(c) {
  const e = rand(32);
  const dealt = await dealContribution({ secret: scalarTo32(scalar()), signerNodes: c.order, epochId: c.epoch,
    from: c.attackerPub, ephemeralSecret: e, ephemeralPubkey: curve.pointX(e),
    coefficients: Array.from({ length: c.needed - 1 }, scalar), needed: c.needed, curve });
  assert.equal(dealt.ok, true, dealt.why);
  return encodeContribution(dealt.contribution);
}

test('5 of 7: a dealer sending two valid contributions to two halves of the honest signer nodes', async () => {
  const c = await equivocate({ honestCount: 6 });
  try {
    for (const node of c.honest) await node.dkg.run(c.order);       // the six honest deals, exchanged
    const one = await contributionOf(c);
    const two = await contributionOf(c);
    const took = [];
    for (const [i, node] of c.honest.entries()) {
      const r = await fetch(`http://127.0.0.1:${node.port}/dkg`, { method: 'POST', body: i < 3 ? one : two });
      took.push(r.status);
    }
    // kanban #3852: a posted contribution is no longer kept (202, "asks the dealer") - a dealer that equivocates now has to serve two
    // halves two different answers off its own GET /dkg, which is what each node's pull then keeps
    for (const [i, node] of c.honest.entries()) { const r = await node.dkg.take(i < 3 ? one : two); assert.equal(r.ok, true, r.why); }
    const done = [];
    for (const node of c.honest) done.push(await node.dkg.finish(c.order));
    const finished = done.filter((d) => d.ok);
    const keys = new Set(finished.map((d) => toHex(d.groupPublicKey)));
    const addresses = new Set(finished.map((d) => toHex(poolOutput({ groupPublicKey: d.groupPublicKey, curve }).outputKey)));
    const facts = {
      postedStatuses: took.join(','), honestFinished: finished.length,
      distinctGroupKeys: keys.size, distinctPoolAddresses: addresses.size,
    };
    console.log('  FACTS (5 of 7, equivocating dealer):', JSON.stringify(facts));
    for (const d of done.filter((x) => !x.ok)) console.log('  refused:', d.why);

    // Each contribution is still valid on its own, so each is taken; the
    // disagreement is caught where it matters - before any signer node keeps a share.
    assert.deepEqual(facts, { postedStatuses: '202,202,202,202,202,202', honestFinished: 0,
      distinctGroupKeys: 0, distinctPoolAddresses: 0 });
    const attacker = toHex(c.attackerPub).slice(0, 16);
    for (const d of done) {
      assert.match(d.why, /hold different contribution sets/);
      assert.ok(d.why.includes(attacker), 'the refusal does not name the dealer who equivocated');
    }
    for (const node of c.honest) assert.equal(node.dkg.signerNodeFor(c.order).ok, false, 'a signer node kept a share of a split key');
  } finally { await c.close(); }
});

test('5 of 7, by numbered attempts (kanban #4056): the equivocating dealer is left out of Q and the six honest form ONE key', async () => {
  const c = await equivocate({ honestCount: 6, qualified: true });
  try {
    const one = await contributionOf(c);
    const two = await contributionOf(c);
    for (const node of c.honest) await node.dkg.run(c.order);
    for (const [i, node] of c.honest.entries()) { const r = await node.dkg.take(i < 3 ? one : two); assert.equal(r.ok, true, r.why); }
    await sleep(1600);                    // past the DKG deadline: nothing is signed before it
    let done = [];
    for (let pass = 0; pass < 30 && !(done.length && done.every((d) => d.ok)); pass++) {
      done = [];
      for (const node of c.honest) done.push(await node.dkg.run(c.order));
      await sleep(600);                   // a peer's GET /dkg-attempts is answered from a copy up to 500 ms old (DOOR_CACHE)
    }
    const keys = new Set(done.filter((d) => d.ok).map((d) => toHex(d.groupPublicKey)));
    console.log(`  FACTS (5 of 7 by attempts, equivocating dealer): ${done.filter((d) => d.ok).length} of 6 honest hold a share, ${keys.size} key`);
    assert.equal(done.filter((d) => d.ok).length, 6);
    assert.equal(keys.size, 1, 'one key: the two halves never split');
    for (const node of c.honest) assert.deepEqual(node.dkg.qualifiedFor(c.order).leftOut.map(toHex), [toHex(c.attackerPub)], 'the dealer is left out');
  } finally { await c.close(); }
});

test('2 of 2 and 7 of 7 with nobody equivocating: every signer node agrees and keeps a share of one key', async () => {
  for (const n of [2, 7]) {
    const nodes = [];
    for (let i = 0; i < n; i++) nodes.push(await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, poolCurve: curve, dkgTiming: { deadlineMs: 1000 } }));
    try {
      for (const node of nodes) node.dkg.peers = nodes.filter((o) => o !== node).map((o) => `http://127.0.0.1:${o.port}`);
      const signerNodes = nodes.map((x) => x.round.pubkey);
      for (const node of nodes) await node.dkg.run(signerNodes);
      for (const node of nodes) await node.dkg.run(signerNodes);
      await sleep(1100);                  // kanban #4056: nothing signed before the deadline
      // each attempt step reads a peer's GET /dkg-attempts, answered from a copy up to 500 ms old (DOOR_CACHE)
      for (let p = 0; p < 10 && !nodes.every((node) => node.dkg.signerNodeFor(signerNodes).ok); p++) {
        for (const node of nodes) await node.dkg.run(signerNodes);
        await sleep(600);
      }
      const held = nodes.map((node) => node.dkg.signerNodeFor(signerNodes));
      for (const h of held) assert.equal(h.ok, true, h.why);
      const keys = new Set(held.map((h) => toHex(h.pool.groupPublicKey)));
      console.log(`  ${n} of ${n} signer nodes, nobody equivocating: ${held.filter((h) => h.ok).length} kept a share, ${keys.size} group key`);
      assert.equal(keys.size, 1);
    } finally { await Promise.all(nodes.map((x) => x.close())); }
  }
});
