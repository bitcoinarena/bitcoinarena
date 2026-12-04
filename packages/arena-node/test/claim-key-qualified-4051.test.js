// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CLAIM KEY FORMS AMONG THE MEMBERS WHO DID THEIR PART (kanban #4051, ruling #4050 comment 12366).
//
// Measured by the #4044 paid RPS v15 canary (2026-11-30): of 7 seated members only 4 held the claim key - two outside members flapping or
// with a dead tunnel never dealt, one warming up - and the key needed all 7, so no paid round could take a stake. The ruling: the DKG
// starts among the seated set S; a member whose dealing or share confirmation is not held by the DKG deadline is left out; the others
// finish among the qualified set Q if |Q| >= 5, a 5-of-|Q| key (the threshold never lower). Q is agreed like a lock set: the
// lowest-ranked member proposes, a seat countersigns only if it holds every dealing of Q and its own share, one set per seat and epoch.
// A seat that signs two claim keys for one round has equivocated.
//
// kanban #4056 (ruling #4055 comment 12407) changed how Q is agreed: numbered attempts with ABANDON proofs, nothing signed before the
// deadline, and two claim keys signed for one round are no longer an equivocation proof. The outcomes here stay (who is left out, 5-of-|Q|);
// the tests that measured the #4051 mechanism itself (the whole set signed before the deadline, one set per epoch) now measure the attempts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg, runAgainIn } from '../src/dkg.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { FIELD } from '../../arena-protocol/src/shares.js';
import { encodeClaimKeyAttestation, claimKeyAttestationId, claimKeyIsAttested, claimKeyEquivocation } from '../../arena-protocol/src/claim-key.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 20000, STEP = 10000;
const K5 = { needed: 5 };

/**
 * `n` members in one process, reached at http://n<i>. `kinds[i]`: 'new' (qualified), 'old' (the code before: waits for all), 'silent'
 * (never deals, answers nothing). One clock for all, moved by the test.
 */
function committee(kinds) {
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const fetcher = async (url, opts = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = opts.method || 'GET';
    const d = dkgs[i];
    if (kinds[i] === 'silent') return new Response('no answer', { status: 503 });
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(opts.body));
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const held = d.round.epoch(epoch);
      // a seat on the new code signs its deal (kanban #4090, ruling #4353 1); one on the old code does not - and is in no attempt's Q (ruling #4358 A)
      return held && held.mine ? new Response(held.mine, kinds[i] === 'old' ? {} : { headers: { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) } }) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-attempts') {
      // kanban #4056: a seat on code older than the attempts has no such door
      if (kinds[i] === 'old') return new Response('no such door', { status: 404 });
      if (method === 'POST') { const a = await d.answerProposal(epoch, String(opts.body)); return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 }); }
      const a = d.attemptsBytes(epoch);
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    if (u.pathname === '/dkg-agreement') {
      // a seat on the old code has no confirmation door: it answers its agreement whatever is asked
      const a = u.searchParams.get('kind') === 'confirm' && kinds[i] !== 'old' ? d.confirmationBytes(epoch) : d.agreementBytes(epoch);
      return a.ok ? new Response(a.bytes) : new Response(a.why, { status: 409 });
    }
    return new Response('no such door', { status: 404 });
  };
  for (const k of kinds)
    dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random: rand, fetcher, qualified: k === 'new',
      deadlineMs: DEADLINE, stepMs: STEP, now: () => clock.now }));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const live = (i) => kinds[i] !== 'silent';
  /** Every live member runs once, in order; `who` limits it. */
  const runAll = async (who = dkgs.map((_, i) => i)) => {
    const out = [];
    for (const i of who) if (live(i)) out[i] = await dkgs[i].run(nodes, peersOf(i), K5);
    return out;
  };
  const byRank = nodes.map((k, i) => ({ h: toHex(k), i })).sort((a, b) => (a.h < b.h ? -1 : 1)).map((x) => x.i);
  return { dkgs, nodes, peersOf, clock, runAll, kinds, byRank };
}

/** Lagrange at 0 over the shares { id, share } this node set holds: the group secret. */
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
const xOnly = (k33) => toHex(k33.subarray(1));
const keyOfSecret = (s) => toHex(curve.pointFromScalar(s).subarray(1));
const combos = (arr, k) => (k === 0 ? [[]] : arr.flatMap((x, i) => combos(arr.slice(i + 1), k - 1).map((c) => [x, ...c])));

/** Runs until nothing changes or `rounds` passes, moving the clock `stepMs` each pass. */
async function settle(c, { rounds = 24, stepMs = 5000 } = {}) {
  for (let r = 0; r < rounds; r++) { await c.runAll(); c.clock.now += stepMs; }
  await c.runAll();
}

function holders(c) {
  return c.dkgs.map((d, i) => ({ i, held: c.kinds[i] === 'silent' ? { ok: false } : d.signerNodeFor(c.nodes) })).filter((x) => x.held.ok);
}

test('7 seated, 2 never deal: the key forms among the 5 who did (5 of 5), and any 5 shares make it', async () => {
  const c = committee(['new', 'new', 'silent', 'new', 'new', 'silent', 'new']);
  await c.runAll();
  const first = await c.runAll();
  assert.equal(first[0].ok, false, 'not before the deadline');
  assert.equal(first[0].have, 5); assert.equal(first[0].of, 7);
  assert.ok(first[0].nextInMs > 0 && first[0].nextInMs <= DEADLINE, 'the next run is due at the deadline');
  assert.ok(runAgainIn(first[0], { waitMs: 30000, had: 5 }).waitMs <= DEADLINE, 'a stuck committee still runs at its deadline');
  await settle(c);
  const h = holders(c);
  console.log(`  FACTS: ${h.length} of 7 hold a share (members ${h.map((x) => x.i).join(',')})`);
  assert.deepEqual(h.map((x) => x.i), [0, 1, 3, 4, 6]);
  const keys = new Set(h.map((x) => xOnly(x.held.pool.groupPublicKey)));
  assert.equal(keys.size, 1, 'one key');
  const shares = h.map((x) => x.held.signerNode);
  assert.equal(keyOfSecret(secretOf(shares)), [...keys][0], 'the five shares interpolate to the claim key');
  // WHO IS LEFT OUT, the same at every holder: the two that never dealt
  for (const x of h) {
    const q = c.dkgs[x.i].qualifiedFor(c.nodes);
    assert.deepEqual(q.leftOut.map(toHex).sort(), [c.nodes[2], c.nodes[5]].map(toHex).sort());
    assert.equal(q.qualified.length, 5);
  }
  // the public shares are Q's: each holder's share times G is what publicSharesFor says it must be
  const pub = c.dkgs[0].publicSharesFor(c.nodes);
  for (const s of shares) assert.equal(toHex(pub.shares.get(String(s.id)).subarray(1)), keyOfSecret(s.share));
});

test('7 seated, one member deals only after the deadline: it is left out and the other six make a 5-of-6 key', async () => {
  const kinds = ['new', 'new', 'new', 'new', 'new', 'new', 'new'];
  const c = committee(kinds);
  const lateOne = c.byRank[6];            // not attempt 0's proposer (kanban #4056: rank 0 proposes at the deadline)
  kinds[lateOne] = 'silent';
  await c.runAll();
  c.clock.now += DEADLINE + 1;
  await c.runAll(); await c.runAll();
  // the late member wakes and deals
  kinds[lateOne] = 'new';
  await settle(c);
  const h = holders(c);
  console.log(`  FACTS: holders ${h.map((x) => x.i).join(',')}; the late member holds ${c.dkgs[lateOne].signerNodeFor(c.nodes).ok ? 'a share' : 'nothing'}`);
  assert.equal(h.length, 6);
  assert.ok(!h.some((x) => x.i === lateOne), 'the late member holds no share');
  assert.equal(new Set(h.map((x) => xOnly(x.held.pool.groupPublicKey))).size, 1);
  const shares = h.map((x) => x.held.signerNode);
  const key = xOnly(h[0].held.pool.groupPublicKey);
  for (const five of combos(shares, 5)) assert.equal(keyOfSecret(secretOf(five)), key, 'every 5 of the 6 make the key');
  assert.notEqual(keyOfSecret(secretOf(shares.slice(0, 4))), key, 'four do not');
  assert.deepEqual(c.dkgs[h[0].i].qualifiedFor(c.nodes).leftOut.map(toHex), [toHex(c.nodes[lateOne])]);
});

test('7 seated, 3 never deal: Q has 4, no seat keeps a share, and a client refuses to lock to any key fewer than 5 attest', async () => {
  const c = committee(['silent', 'new', 'new', 'silent', 'new', 'silent', 'new']);
  await settle(c);
  assert.equal(holders(c).length, 0, 'no share anywhere');
  for (const i of [1, 2, 4, 6]) assert.equal(c.dkgs[i].round.dkgSignedSet(c.dkgs[i].epochFor(c.nodes).epochId), null, 'no set signed');
  // kanban #4056: and no attempt proposed or signed - a Q of 4 is no proposal
  for (const i of [1, 2, 4, 6]) assert.ok(!c.dkgs[i].round.dkgAttempts(c.dkgs[i].epochFor(c.nodes).epochId).some((r) => r.kind === 'proposal' || r.kind === 'sign'));
  // and four seats that attested some key are not an attested key (§23.1 step 0): no lock, so no stake is taken
  const rid = rand(32); const claimPk = Uint8Array.from([0x02, ...rand(32)]);
  const secrets = [0, 1, 2, 3].map(() => rand(32));
  const signatures = secrets.map((sk) => {
    const a = { roundId: rid, claimPk, signerNodePubkey: schnorr.getPublicKey(sk) };
    return { signerNodePubkey: a.signerNodePubkey, signature: schnorr.sign(claimKeyAttestationId(a), sk) };
  });
  const said = claimKeyIsAttested({ roundId: rid, claimPk, signatures, signerNodes: [...signatures.map((s) => s.signerNodePubkey), rand(32), rand(32), rand(32)],
    settlementSlots: 7, verify: (s, m, k) => schnorr.verify(s, m, k) });
  assert.equal(said.ok, false); assert.match(said.why, /4 of 7 signer nodes attest this claim key, and this round needs 5/);
});

test('every member deals: nobody signs before the deadline (kanban #4056), then all 7 hold the key and nobody is left out', async () => {
  const c = committee(['new', 'new', 'new', 'new', 'new', 'new', 'new']);
  await c.runAll(); await c.runAll();
  assert.equal(holders(c).length, 0, 'before the deadline: no key, though every dealing is held');
  c.clock.now += DEADLINE;
  await c.runAll(); await c.runAll(); await c.runAll();
  const h = holders(c);
  assert.equal(h.length, 7);
  assert.equal(new Set(h.map((x) => xOnly(x.held.pool.groupPublicKey))).size, 1);
  for (const d of c.dkgs) assert.equal(d.qualifiedFor(c.nodes), null, 'a key every member made changes no settlement list');
});

test('a mixed set: a seat on the old code waits for all 7 and is left out; the 5 new ones that dealt form the key', async () => {
  const c = committee(['new', 'old', 'new', 'new', 'silent', 'new', 'new']);
  await settle(c);
  const h = holders(c);
  console.log(`  FACTS: holders ${h.map((x) => x.i).join(',')}`);
  assert.deepEqual(h.map((x) => x.i), [0, 2, 3, 5, 6]);
  assert.equal(c.dkgs[1].signerNodeFor(c.nodes).ok, false, 'the old seat never finishes');
  const q = c.dkgs[0].qualifiedFor(c.nodes);
  assert.deepEqual(q.leftOut.map(toHex).sort(), [c.nodes[1], c.nodes[4]].map(toHex).sort(), 'left out: the old seat (dealt, never confirmed) and the silent one');
  assert.equal(keyOfSecret(secretOf(h.map((x) => x.held.signerNode))), xOnly(h[0].held.pool.groupPublicKey));
});

test('after a restart a seat serves the same attempt messages and signs no set on an ask (kanban #4056: attempts replace one set per epoch)', async () => {
  const c = committee(['new', 'new', 'new', 'new', 'new', 'silent', 'silent']);
  await settle(c);
  assert.equal(holders(c).length, 5);
  const i = holders(c)[0].i;
  const e = c.dkgs[i].epochFor(c.nodes).epochId;
  const before = c.dkgs[i].attemptsBytes(e).text;
  const again = new Dkg(c.dkgs[i].round, { curve, random: rand, qualified: true, deadlineMs: DEADLINE, stepMs: STEP, now: () => c.clock.now });
  assert.equal(again.attemptsBytes(e).text, before);
  assert.equal(again.agreementBytes(e).ok, false);
  assert.equal(again.signerNodeFor(c.nodes).ok, true, 'the share is kept');
});

test('two claim keys attested for one round by one seat are checked but are NO equivocation proof (ruling #4055 (6), kanban #4056)', () => {
  const sk = rand(32); const pk = schnorr.getPublicKey(sk);
  const rid = rand(32);
  const signed = (claimPk, k = sk) => {
    const a = { roundId: rid, claimPk, signerNodePubkey: schnorr.getPublicKey(k) };
    const body = encodeClaimKeyAttestation(a);
    const out = new Uint8Array(body.length + 64); out.set(body, 0); out.set(schnorr.sign(claimKeyAttestationId(a), k), body.length);
    return out;
  };
  const verify = (s, m, k) => schnorr.verify(s, m, k);
  const k1 = Uint8Array.from([0x02, ...rand(32)]); const k2 = Uint8Array.from([0x02, ...rand(32)]);
  const proof = claimKeyEquivocation(signed(k1), signed(k2), { verify });
  assert.equal(proof.ok, false); assert.equal(proof.doubleSigned, true); assert.equal(proof.proof, false);
  assert.equal(toHex(proof.signer), toHex(pk));
  assert.equal(claimKeyEquivocation(signed(k1), signed(k1), { verify }).ok, false);
  assert.match(claimKeyEquivocation(signed(k1), signed(k2, rand(32)), { verify }).why, /two signers/);
  const forged = signed(k2); forged[forged.length - 1] ^= 1;
  assert.match(claimKeyEquivocation(signed(k1), forged, { verify }).why, /does not verify/);
});
