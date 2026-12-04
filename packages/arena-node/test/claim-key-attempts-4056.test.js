// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CLAIM KEY BY NUMBERED ATTEMPTS WITH ABANDON PROOFS (kanban #4056, spec ruling #4055 comment 12407).
//
// Found live 2026-12-01 (#4054, all 14 seats on c5d0dd3a9 with #4051): a seat that held all 7 dealings signed the whole committee's set
// before its deadline; when a member then dropped, the proposer named a smaller Q those seats could never sign (one set per epoch), so Q
// stayed at 4 of 5 for good and the seats looped. The ruling: nobody signs before the DKG deadline D; attempt k is proposed by rank
// k mod |S| as (round, k, Q_k, claim_pk_k); a seat signs only the current attempt's proposal, holding every dealing of Q_k; a seat that
// did not sign attempt k by the end of its 20 s window signs ABANDON(k); attempt k+1 is valid only with |S| - 4 ABANDON(k) (three of 7),
// and a seat that signed k may then sign k+1; signing k after ABANDON(k) is the equivocation; no key 30 s before entry close: VOID.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg } from '../src/dkg.js';
import {
  makeSign, makeAbandon, makeProposal, decodeAttemptMessage, decodeBundle, encodeAttemptMessage, attemptEquivocation, proposalValid,
} from '../src/dkg-attempts.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { FIELD } from '../../arena-protocol/src/shares.js';
import { claimKeyAttestationId, claimKeyIsAttested, claimKeyEquivocation, encodeClaimKeyAttestation } from '../../arena-protocol/src/claim-key.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;
const K5 = { needed: 5 };
const verify = (s, m, k) => schnorr.verify(s, m, k);

/**
 * Seven members in one process, reached at http://n<i>, one clock moved by the test. `dead` (a Set of indexes): answers nothing and
 * does not run. `reach(from, to, door)`: whether member `from` reaches member `to`'s door (default every one).
 */
function committee({ size = 7, opts = {} } = {}) {
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const dead = new Set();
  const c = { reach: () => true };
  const extra = new Map();              // index -> extra messages its bundle serves (a seat that misbehaves)
  const fetcherOf = (from) => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    if (dead.has(i) || !c.reach(from, i, u.pathname, method)) return new Response('no answer', { status: 503 });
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
      const a = d.attemptsBytes(epoch);
      if (!a.ok) return new Response(a.why, { status: 409 });
      if (!extra.has(i)) return new Response(a.text);
      const o2 = JSON.parse(a.text); o2.messages.push(...extra.get(i).map((m) => JSON.parse(encodeAttemptMessage(m))));
      return new Response(JSON.stringify(o2));
    }
    if (u.pathname === '/dkg-agreement') {
      const a = d.agreementBytes(epoch);
      return a.ok ? new Response(a.bytes) : new Response(a.why, { status: 409 });
    }
    return new Response('no such door', { status: 404 });
  };
  for (let i = 0; i < size; i++)
    dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
      deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now, ...opts }));
  const nodes = dkgs.map((d) => d.round.pubkey);
  // RANK: the committee's sorted order, which names each attempt's proposer
  const byRank = nodes.map((k, i) => ({ h: toHex(k), i })).sort((a, b) => (a.h < b.h ? -1 : 1)).map((x) => x.i);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const said = [];
  const runAll = async (runOpts = {}) => {
    for (let i = 0; i < size; i++) if (!dead.has(i)) said[i] = await dkgs[i].run(nodes, peersOf(i), { ...K5, ...runOpts });
    return said;
  };
  const epoch = () => dkgs[0].epochFor(nodes).epochId;
  // a seat's attempt messages (and 'seen' / 'formed'); its kept start time is no message
  const rows = (i) => dkgs[i].round.dkgAttempts(epoch()).filter((r) => ['proposal', 'seen', 'sign', 'abandon', 'formed', 'proof'].includes(r.kind) || r.kind.startsWith('evid-'));   // kanban #4082/#4090: the kept clock and the dealers' signatures are no messages   // kanban #4082: the kept clock is no message
  return Object.assign(c, { dkgs, nodes, byRank, peersOf, clock, dead, runAll, said, epoch, rows, extra, size });
}

const holders = (c) => c.dkgs.map((d, i) => ({ i, held: c.dead.has(i) ? { ok: false } : d.signerNodeFor(c.nodes) })).filter((x) => x.held.ok);
const xOnly = (k33) => toHex(k33.subarray(1));

/** Lagrange at 0 over the shares { id, share }: the group secret. */
function secretOf(held) {
  const mod = (x) => ((x % FIELD) + FIELD) % FIELD;
  const pow = (b, e) => { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = mod(r * b); b = mod(b * b); e >>= 1n; } return r; };
  let s = 0n;
  for (const a of held) {
    let num = 1n, den = 1n;
    for (const b of held) if (b !== a) { num = mod(num * BigInt(b.id)); den = mod(den * (BigInt(b.id) - BigInt(a.id))); }
    s = mod(s + a.share * num * pow(den, FIELD - 2n));
  }
  return s;
}
const keyOfSecret = (s) => toHex(curve.pointFromScalar(s).subarray(1));
const combos = (arr, k) => (k === 0 ? [[]] : arr.flatMap((x, i) => combos(arr.slice(i + 1), k - 1).map((cc) => [x, ...cc])));

/** Two passes per step, the clock moved `stepMs` after each step. */
async function settle(c, { steps = 10, stepMs = 5000, runOpts = {} } = {}) {
  for (let s = 0; s < steps; s++) { await c.runAll(runOpts); await c.runAll(runOpts); c.clock.now += stepMs; }
}

function oneKey(c, expect) {
  const h = holders(c);
  assert.equal(h.length, expect, `${h.length} hold a share, ${expect} expected (holders ${h.map((x) => x.i).join(',')})`);
  const keys = new Set(h.map((x) => xOnly(x.held.pool.groupPublicKey)));
  assert.equal(keys.size, 1, 'one key');
  const shares = h.map((x) => x.held.signerNode);
  for (const five of combos(shares, 5)) assert.equal(keyOfSecret(secretOf(five)), [...keys][0], 'every 5 shares make the key');
  return { h, key: [...keys][0] };
}

test('nobody signs before the DKG deadline - not even a seat that holds all 7 dealings; after D attempt 0 forms the key among 7', async () => {
  const c = committee();
  await c.runAll(); await c.runAll(); await c.runAll();
  for (let i = 0; i < 7; i++) {
    assert.equal(c.said[i].have, 7, 'every dealing is held');
    assert.equal(c.said[i].ok, false);
    assert.match(c.said[i].why, /nothing is signed before the DKG deadline/);
    assert.deepEqual(c.rows(i), [], 'no proposal, SIGN or ABANDON on disk before D');
    assert.equal(c.dkgs[i].agreementBytes(c.epoch()).ok, false, 'no set signed on an ask either (the #4051 early full-set signing)');
    assert.equal(decodeBundle(c.dkgs[i].attemptsBytes(c.epoch()).text).messages.length, 0);
  }
  c.clock.now += DEADLINE - 1000;
  await c.runAll();
  assert.equal(holders(c).length, 0, 'still nothing a second before D');
  c.clock.now += 1000;
  await settle(c, { steps: 2, stepMs: 1000 });
  const { h } = oneKey(c, 7);
  for (const x of h) assert.equal(c.dkgs[x.i].qualifiedFor(c.nodes), null, 'nobody left out');
  const p = decodeAttemptMessage(c.rows(c.byRank[0]).find((r) => r.kind === 'proposal').text);
  assert.equal(p.k, 0); assert.equal(p.q.length, 7);
  console.log(`  FACTS: before D 0 messages at 7 seats; after D attempt 0 by rank 0, Q 7, 7 hold one key`);
});

test('one member\'s dealing reaches only four seats directly before D: its signed deal is relayed to all (ruling #4353 B1) and attempt 0 completes with 7', async () => {
  const c = committee();
  const late = c.byRank[6];
  const knows = new Set([late, c.byRank[0], c.byRank[1], c.byRank[2]]);   // four seats hold it (the dealer among them)
  c.reach = (from, to, door) => !(door === '/dkg' && ((to === late && !knows.has(from)) || (from === late && !knows.has(to))));
  await settle(c, { steps: 2, stepMs: 1000 });
  // kanban #4090, ruling #4353 1: the four relay the dealer-signed deal - every seat holds it before D
  for (const i of [c.byRank[3], c.byRank[4], c.byRank[5]]) assert.equal(c.dkgs[i].round.contributionsOf(c.epoch()).length, 7, 'the signed deal reached them by relay before D');
  c.clock.now += DEADLINE;
  await settle(c, { steps: 3, stepMs: 1000 });
  oneKey(c, 7);
  for (const i of [c.byRank[3], c.byRank[4], c.byRank[5]]) assert.equal(c.dkgs[i].round.contributionsOf(c.epoch()).length, 7, 'held');
  assert.ok(c.rows(c.byRank[0]).every((r) => r.kind !== 'abandon'));
});

test('a member dead from D: attempt 0 names all 7 - its signed deal was held at D (ruling #4353 3) - and the other six form the key; the dead one holds nothing', async () => {
  const c = committee();
  await settle(c, { steps: 2, stepMs: 1000 });
  const gone = c.byRank[4];
  c.dead.add(gone);
  c.clock.now += DEADLINE;
  await settle(c, { steps: 3, stepMs: 1000 });
  const { h } = oneKey(c, 6);
  assert.ok(!h.some((x) => x.i === gone));
  const p = decodeAttemptMessage(c.rows(c.byRank[0]).find((r) => r.kind === 'proposal').text);
  // kanban #4090, ruling #4353 3 / #4352 B4: Q holds every member whose signed deal was held at D - a silent one holds nothing in a full Q
  assert.equal(p.q.length, 7, 'Q names the dead member too: its signed deal was held at D');
  assert.equal(c.dkgs[c.byRank[0]].qualifiedFor(c.nodes), null);
});

test('the proposer of attempt 0 drops after D: six ABANDON(0), attempt 1 by rank 1 carries three and forms the key among the six (full Q of 7)', async () => {
  const c = committee();
  await settle(c, { steps: 2, stepMs: 1000 });
  c.dead.add(c.byRank[0]);
  c.clock.now += DEADLINE;
  await settle(c, { steps: 2, stepMs: 2000 });
  assert.equal(holders(c).length, 0, 'no proposal of attempt 0: no key in its window');
  c.clock.now += WINDOW;
  await settle(c, { steps: 3, stepMs: 1000 });
  oneKey(c, 6);
  const p1 = decodeAttemptMessage(c.rows(c.byRank[1]).find((r) => r.kind === 'proposal').text);
  assert.equal(p1.k, 1);
  assert.equal(p1.abandons.filter((a) => a.k === 0).length, 3, 'three ABANDON(0) attached (|S| - 4)');
  assert.equal(p1.q.length, 7, 'Q_1 names the dropped proposer too - its signed deal was held at D (ruling #4353 3); the six form the key');
  for (const r of [1, 2, 3, 4, 5, 6]) assert.ok(c.rows(c.byRank[r]).some((x) => x.kind === 'abandon' && x.k === 0));
});

/**
 * THE LIVE CASE OF #4054: rank 6's dealing reached only ranks 0, 2, 3 (and itself); rank 0 proposes all 7 and is gone right after ranks
 * 2, 3 and 6 saw it - those four sign attempt 0, 4 of 5, for good. Ranks 1, 4, 5 never saw a proposal: ABANDON(0) x 3. Attempt 1 by rank 1
 * names the dealings it holds of the members that answer (rank 6's never reached it, rank 0 is gone): ranks 1-5; ranks 2 and 3 - who
 * signed attempt 0 - sign it with the proof, and the key forms among those 5.
 */
async function liveCase(c) {
  const R = c.byRank;
  const knows = new Set([R[6], R[0], R[2], R[3]]);
  c.reach = (from, to, door, method) => {
    if (door === '/dkg') return !((to === R[6] && !knows.has(from)) || (from === R[6] && !knows.has(to)));
    // rank 0's proposal reaches only those four: their asks of it, and its push to them
    if (door === '/dkg-attempts' && (to === R[0] || (from === R[0] && method === 'POST'))) return knows.has(from) && knows.has(to);
    return true;
  };
  await settle(c, { steps: 2, stepMs: 1000 });
  c.clock.now += DEADLINE;
  await c.runAll(); await c.runAll();
  c.dead.add(R[0]);
  await settle(c, { steps: 2, stepMs: 2000 });
}

test('the live case: four signed all 7, three never could - three ABANDON(0), a later attempt (one window after, #4352 A3) names a smaller Q, all its members sign, key attested', async () => {
  const c = committee();
  const R = c.byRank;
  await liveCase(c);
  for (const r of [0, 2, 3, 6]) assert.ok(c.rows(R[r]).some((x) => x.kind === 'sign' && x.k === 0), `rank ${r} signed attempt 0`);
  assert.equal(holders(c).length, 0, 'attempt 0 is stuck at 4 of 5');
  // kanban #4113, ruling #4352 A3: the signers of attempt 0 move on only one window after attempt 0's - so attempt 2 at the earliest
  c.clock.now += 2 * WINDOW;
  await settle(c, { steps: 3, stepMs: 1000 });
  // one key, held by every live member of its Q (kanban #4106: a Q member that did not sign keeps its share too)
  const { h } = oneKey(c, holders(c).length);
  assert.ok(h.length >= 5, `${h.length} hold the key`);
  const fk = JSON.parse(c.rows(R[2]).find((r) => r.kind === 'formed').text).k;
  const p1 = decodeAttemptMessage(c.rows(c.byRank[fk % 7]).find((r) => r.kind === 'proposal' && r.k === fk).text);
  for (const x of h) assert.ok(p1.q.some((d) => toHex(d.dealer) === toHex(c.nodes[x.i])), 'every holder is in Q');
  assert.ok(proposalValid(p1, { epochId: c.epoch(), S: [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1)), t: 5, verify }).ok);
  // and the client takes a key five of the committee attest (§23.1 step 0, bytes unchanged)
  const rid = rand(32); const claimPk = h[0].held.pool.groupPublicKey;
  const signatures = h.map((x) => {
    const a = { roundId: rid, claimPk, signerNodePubkey: c.nodes[x.i] };
    return { signerNodePubkey: a.signerNodePubkey, signature: schnorr.sign(claimKeyAttestationId(a), c.dkgs[x.i].round.identity.secret) };
  });
  assert.equal(claimKeyIsAttested({ roundId: rid, claimPk, signatures, signerNodes: c.nodes, settlementSlots: 7, verify }).ok, true);
  // ranks 2 and 3 signed two attempts - with the proof that is no equivocation
  const S = [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
  const s0 = decodeAttemptMessage(c.rows(R[2]).find((x) => x.kind === 'sign' && x.k === 0).text);
  const s1 = decodeAttemptMessage(c.rows(R[2]).find((x) => x.kind === 'sign' && x.k === fk).text);
  const said = attemptEquivocation(s0, s1, { S, t: 5, verify, proposal: p1 });
  assert.equal(said.ok, false); assert.match(said.why, /no equivocation proof/);   // kanban #4083: two attempts signed prove nothing
  console.log(`  FACTS: attempt 0 4 of 5 signed (ranks 0,2,3,6), ABANDON(0) by ranks 1,4,5; attempt ${fk} Q ${p1.q.length}, holders ${h.length}`);
});

test('a seat that signed ABANDON(0) and then signs attempt 0: its ABANDON counts toward no proof, its SIGN toward the key (ruling #4352 A2), and the pair is the proof', async () => {
  const c = committee();
  const R = c.byRank;
  // as the live case, but rank 0 stays up: ranks 0, 2, 3, 6 sign attempt 0 (4 of 5); ranks 1, 4, 5 never reach the proposal
  const knows = new Set([R[6], R[0], R[2], R[3]]);
  c.reach = (from, to, door, method) => {
    if (door === '/dkg') return !((to === R[6] && !knows.has(from)) || (from === R[6] && !knows.has(to)));
    // rank 0's proposal reaches only those four: their asks of it, and its push to them
    if (door === '/dkg-attempts' && (to === R[0] || (from === R[0] && method === 'POST'))) return knows.has(from) && knows.has(to);
    return true;
  };
  await settle(c, { steps: 2, stepMs: 1000 });
  c.clock.now += DEADLINE;
  await settle(c, { steps: 2, stepMs: 2000 });
  for (const r of [0, 2, 3, 6]) assert.ok(c.rows(R[r]).some((x) => x.kind === 'sign' && x.k === 0));
  assert.equal(holders(c).length, 0);
  // the window ends; rank 1 signs ABANDON(0) - and then (byzantine) a SIGN of attempt 0 too, which would be the fifth
  c.clock.now += WINDOW;
  const rogue = c.dkgs[R[1]];
  await rogue.run(c.nodes, c.peersOf(R[1]), K5);
  const ab = decodeAttemptMessage(c.rows(R[1]).find((r) => r.kind === 'abandon' && r.k === 0).text);
  const p0 = decodeAttemptMessage(c.rows(R[2]).find((r) => r.kind === 'seen' && r.k === 0).text);
  const forged = makeSign({ epochId: c.epoch(), k: 0, signer: c.nodes[R[1]], proposal: p0.digest }, (d) => schnorr.sign(d, rogue.round.identity.secret));
  c.extra.set(R[1], [forged]);
  const r2 = await c.dkgs[R[2]].run(c.nodes, c.peersOf(R[2]), K5);
  console.log(`  FACTS: rank 2 after the forged SIGN(0): ${r2.ok ? 'a share' : r2.why}`);
  // kanban #4113, ruling #4352 A2: the SIGN counts toward key 0 (5 of 7), the ABANDON(0) counts toward no proof
  assert.equal(r2.ok, true, `rank 2 forms key 0 with the fifth SIGN: ${r2.why}`);
  assert.equal(r2.attempt, 0);
  const S = [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
  const proof = attemptEquivocation(ab, forged, { S, t: 5, verify });
  assert.equal(proof.ok, true, proof.why);
  assert.match(proof.how, /signed attempt 0 after ABANDON\(0\)/);
  assert.equal(toHex(proof.signer), toHex(c.nodes[R[1]]));
  // the honest code itself never makes that SIGN: rank 1 runs with attempt 0's proposal reachable and every dealing held
  c.extra.delete(R[1]); c.reach = () => true;
  await rogue.run(c.nodes, c.peersOf(R[1]), K5);
  assert.ok(!c.rows(R[1]).some((r) => r.kind === 'sign' && r.k === 0));
});

test('the honest code never signs attempt k after ABANDON(k), after a restart too', async () => {
  const c = committee();
  const R = c.byRank;
  await liveCase(c);
  const i = R[4];
  c.clock.now += WINDOW;                 // attempt 0's window over: rank 4 abandons it
  await c.dkgs[i].run(c.nodes, c.peersOf(i), K5);
  assert.ok(c.rows(i).some((r) => r.kind === 'abandon' && r.k === 0));
  // a restart: a fresh Dkg on the same store, and attempt 0's proposal now reachable with every dealing - it still signs no attempt 0
  c.dead.delete(R[0]); c.reach = () => true;
  const again = new Dkg(c.dkgs[i].round, { curve, random: rand, fetcher: c.dkgs[i].fetcher, qualified: true, deadlineMs: DEADLINE, windowMs: WINDOW,
    lateMs: LATE, now: () => c.clock.now });
  again.started.set(toHex(c.epoch()), c.dkgs[i].started.get(toHex(c.epoch())));
  await again.run(c.nodes, c.peersOf(i), K5);
  assert.ok(!c.rows(i).some((r) => r.kind === 'sign' && r.k === 0), 'no SIGN(0) after ABANDON(0)');
});

test('four signed + one dead + two abandoned: attempt 0 can never be left; VOID at entry close - 30 s, no share, no lock', async () => {
  const c = committee();
  const R = c.byRank;
  const voidAtMs = c.clock.now + DEADLINE + 3 * WINDOW;
  // rank 0's proposal reaches ranks 1, 2, 3 only; rank 4 dies at D; ranks 5, 6 never see a proposal
  const sees = [R[0], R[1], R[2], R[3]];
  c.reach = (from, to, door, method) => !(door === '/dkg-attempts' && (to === R[0] || (from === R[0] && method === 'POST')) && !(sees.includes(from) && sees.includes(to)));
  await settle(c, { steps: 2, stepMs: 1000, runOpts: { voidAtMs } });
  c.clock.now += DEADLINE;
  c.dead.add(R[4]);
  await settle(c, { steps: 4, stepMs: 2000, runOpts: { voidAtMs } });
  for (const r of [0, 1, 2, 3]) assert.ok(c.rows(R[r]).some((x) => x.kind === 'sign' && x.k === 0));
  c.clock.now = voidAtMs - 1000;
  await settle(c, { steps: 1, stepMs: 1000, runOpts: { voidAtMs } });
  assert.equal(holders(c).length, 0);
  assert.ok(!c.rows(R[1]).some((x) => x.kind === 'proposal'), 'attempt 1 never had its three ABANDON(0)');
  await settle(c, { steps: 3, stepMs: 5000, runOpts: { voidAtMs } });
  for (const r of [0, 1, 2, 3, 5, 6]) {
    assert.equal(c.said[R[r]].void, true, `rank ${r} says VOID`);
    assert.match(c.said[R[r]].why, /VOID and takes no stake/);
  }
  assert.equal(holders(c).length, 0, 'no share anywhere');
  // the four signatures that exist on a key are not an attested key: the client locks nothing (§23.1 step 0)
  const rid = rand(32); const claimPk = Uint8Array.from([0x02, ...rand(32)]);
  const signatures = [0, 1, 2, 3].map((r) => {
    const a = { roundId: rid, claimPk, signerNodePubkey: c.nodes[R[r]] };
    return { signerNodePubkey: a.signerNodePubkey, signature: schnorr.sign(claimKeyAttestationId(a), c.dkgs[R[r]].round.identity.secret) };
  });
  const said = claimKeyIsAttested({ roundId: rid, claimPk, signatures, signerNodes: c.nodes, settlementSlots: 7, verify });
  assert.equal(said.ok, false); assert.match(said.why, /4 of 7 signer nodes attest/);
});

test('equivocation proofs: SIGN after ABANDON of one attempt, two proposals of one attempt; two attempts signed are none (kanban #4083)', () => {
  const S = Array.from({ length: 7 }, () => rand(32));
  const sks = Array.from({ length: 7 }, () => rand(32));
  const pks = sks.map((sk) => schnorr.getPublicKey(sk));
  const order = pks.map((k, i) => ({ h: toHex(k), i })).sort((a, b) => (a.h < b.h ? -1 : 1)).map((x) => x.i);
  const Ssorted = order.map((i) => pks[i]);
  void S;
  const epochId = rand(32);
  const signer = (i) => (d) => schnorr.sign(d, sks[i]);
  const me = order[3];
  const q = order.slice(0, 5).map((i) => ({ dealer: pks[i], id: rand(32) }));
  const claimPk = Uint8Array.from([0x02, ...rand(32)]);
  const p0 = makeProposal({ epochId, k: 0, proposer: pks[order[0]], q, claimPk, abandons: [] }, signer(order[0]));
  const abandons0 = [order[4], order[5], order[6]].map((i) => makeAbandon({ epochId, k: 0, signer: pks[i] }, signer(i)));
  const p1 = makeProposal({ epochId, k: 1, proposer: pks[order[1]], q, claimPk, abandons: abandons0.map((a) => ({ k: 0, signer: a.signer, sig: a.sig })) }, signer(order[1]));
  const p1bare = makeProposal({ epochId, k: 1, proposer: pks[order[1]], q, claimPk, abandons: abandons0.slice(0, 2).map((a) => ({ k: 0, signer: a.signer, sig: a.sig })) }, signer(order[1]));
  assert.equal(proposalValid(p1, { epochId, S: Ssorted, t: 5, verify }).ok, true);
  assert.match(proposalValid(p1bare, { epochId, S: Ssorted, t: 5, verify }).why, /carries 2 ABANDON\(0\) and needs 3/);
  assert.match(proposalValid({ ...p0, k: 1 }, { epochId, S: Ssorted, t: 5, verify }).why, /not this proposer's|does not verify/);
  const s0 = makeSign({ epochId, k: 0, signer: pks[me], proposal: p0.digest }, signer(me));
  const s1 = makeSign({ epochId, k: 1, signer: pks[me], proposal: p1.digest }, signer(me));
  const s1bare = makeSign({ epochId, k: 1, signer: pks[me], proposal: p1bare.digest }, signer(me));
  const a0 = makeAbandon({ epochId, k: 0, signer: pks[me] }, signer(me));
  const ctx = { S: Ssorted, t: 5, verify };
  // two attempts signed: no proof either way (kanban #4083, ruling #4083 comment 12582: a seat moves on holding three ABANDONs of its own
  // last attempt, which no proposal carries)
  const bad = attemptEquivocation(s0, s1bare, { ...ctx, proposal: p1bare });
  assert.equal(bad.ok, false); assert.match(bad.why, /no equivocation proof/);
  // with them: none
  assert.equal(attemptEquivocation(s0, s1, { ...ctx, proposal: p1 }).ok, false);
  // without the proposal nothing is proven (and two claim keys alone prove nothing - ruling 6)
  assert.equal(attemptEquivocation(s0, s1bare, ctx).ok, false);
  // SIGN after ABANDON of one attempt
  assert.equal(attemptEquivocation(a0, s0, ctx).ok, true);
  // two proposals of one attempt
  const p0b = makeProposal({ epochId, k: 0, proposer: pks[order[0]], q: q.slice(0, 5), claimPk: Uint8Array.from([0x03, ...rand(32)]), abandons: [] }, signer(order[0]));
  const s0b = makeSign({ epochId, k: 0, signer: pks[me], proposal: p0b.digest }, signer(me));
  assert.equal(attemptEquivocation(s0, s0b, ctx).ok, true);
  // two seats, a forged signature: nothing
  const other = makeSign({ epochId, k: 0, signer: pks[order[4]], proposal: p0.digest }, signer(order[4]));
  assert.match(attemptEquivocation(a0, other, ctx).why, /two seats/);
  const forged = { ...s0, sig: Uint8Array.from(s0.sig) }; forged.sig[0] ^= 1;
  assert.match(attemptEquivocation(a0, forged, ctx).why, /does not verify/);
});

test('ruling 6: two claim keys attested for one round by one seat are no longer an equivocation proof', () => {
  const sk = rand(32); const rid = rand(32);
  const signed = (claimPk) => {
    const a = { roundId: rid, claimPk, signerNodePubkey: schnorr.getPublicKey(sk) };
    const body = encodeClaimKeyAttestation(a);
    const out = new Uint8Array(body.length + 64); out.set(body, 0); out.set(schnorr.sign(claimKeyAttestationId(a), sk), body.length);
    return out;
  };
  const said = claimKeyEquivocation(signed(Uint8Array.from([0x02, ...rand(32)])), signed(Uint8Array.from([0x02, ...rand(32)])), { verify });
  assert.equal(said.ok, false); assert.equal(said.doubleSigned, true); assert.equal(said.proof, false);
});

test('a key run that starts after its deadline (a table key asked for late): attempt 0 waits for every dealing, then forms at once', async () => {
  const c = committee();
  const seatingCloseMs = c.clock.now - 10 * 60000;     // long gone
  for (let r = 0; r < 4; r++) await c.runAll({ seatingCloseMs });
  const { h } = oneKey(c, 7);
  assert.equal(h.length, 7);
  const p = decodeAttemptMessage(c.rows(c.byRank[0]).find((r) => r.kind === 'proposal').text);
  assert.equal(p.k, 0); assert.equal(p.q.length, 7);
});

test('a seating close in the future: D is seating close + 30 s - nothing signed before it', async () => {
  const c = committee();
  const seatingCloseMs = c.clock.now + 60000;
  await settle(c, { steps: 4, stepMs: 20000, runOpts: { seatingCloseMs } });   // to +80 s: before D = +90 s
  for (let i = 0; i < 7; i++) assert.deepEqual(c.rows(i), []);
  c.clock.now = seatingCloseMs + 30000;
  await settle(c, { steps: 2, stepMs: 1000, runOpts: { seatingCloseMs } });
  oneKey(c, 7);
});

test('bounds: a proposal padded with ABANDONs beyond its proof, and a push longer than a proposer\'s, are refused before their signatures are checked', async () => {
  const c = committee();
  await c.runAll();
  const S = [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
  const sk = (i) => c.dkgs[i].round.identity.secret;
  const epochId = c.epoch();
  const abandons = [1, 2, 3, 4].map((r) => makeAbandon({ epochId, k: 0, signer: c.nodes[c.byRank[r]] }, (d) => schnorr.sign(d, sk(c.byRank[r]))));
  const q = c.dkgs[0].round.contributionsOf(epochId).slice(0, 5).map((r) => ({ dealer: new Uint8Array(r.dealer), id: rand(32) }));
  const mk = (n) => makeProposal({ epochId, k: 1, proposer: c.nodes[c.byRank[1]], q, claimPk: Uint8Array.from([0x02, ...rand(32)]),
    abandons: abandons.slice(0, n).map((a) => ({ k: 0, signer: a.signer, sig: a.sig })) }, (d) => schnorr.sign(d, sk(c.byRank[1])));
  assert.equal(proposalValid(mk(3), { epochId, S, t: 5, verify }).ok, true);
  assert.match(proposalValid(mk(4), { epochId, S, t: 5, verify }).why, /carries 4 ABANDONs and its proof is 3/);
  const long = JSON.stringify({ from: null, messages: Array.from({ length: 9 }, () => ({})), dealings: [] });
  const said = await c.dkgs[0].answerProposal(epochId, long);
  assert.equal(said.ok, false); assert.match(said.why, /not a proposer's push/);
});
