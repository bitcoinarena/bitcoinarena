// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EACH ATTEMPT MESSAGE CHECKED ONCE PER EPOCH, AND NO CLAIM-KEY RUN HOLDS THE LOOP (kanban #4067).
//
// Found live 2026-12-02 ~20:0xZ after the acd63cc74 roll (#2905 helper): b1/b3 at ~95 % CPU with event-loop holds of 13 s, m2/m7 up to
// 6.6 s; a 150 s CPU profile of b3 had 8,394 of 11,114 busy samples in Dkg.verifyKept. A committee whose key does not form goes on by
// attempts (#4056), each seat signs ABANDON of every attempt - b1 held 1,647 of them for one epoch, b3 2,604 - and every run checked every
// signature of every peer's bundle again through one cache of 4,096 entries, oldest dropped first: more signatures than that in turn, so
// each was gone before it was asked again, and the whole lot was checked on the loop in one stretch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg } from '../src/dkg.js';
import { makeAbandon, makeProposal, encodeAttemptMessage, decodeAttemptMessage, ATTEMPTS_KEPT_BACK, attemptStartMs } from '../src/dkg-attempts.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { schnorr } from '@noble/curves/secp256k1.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000, START = 1_000_000;
const K5 = { needed: 5 };

/** Seven members in one process (as claim-key-attempts-4056), reached at http://n<i>; `dead` answer nothing. */
function committee() {
  const clock = { now: START };
  const dkgs = [];
  const dead = new Set();
  const extra = new Map();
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
  for (let i = 0; i < 7; i++)
    dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
      deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now,
      // kanban #4455 FAILS an epoch at attempt 64 / 30 min (the live climb past 1,000 this test was measured on stops there); the loop-hold
      // measure here is of 1,100 attempts' messages, so the cap is off (early-reseat-4455.test.js measures it)
      stallMs: Infinity, stallAttempts: Infinity }));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const byRank = nodes.map((k, i) => ({ h: toHex(k), i })).sort((a, b) => (a.h < b.h ? -1 : 1)).map((x) => x.i);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const epoch = () => dkgs[0].epochFor(nodes).epochId;
  return { dkgs, nodes, byRank, peersOf, clock, dead, extra, epoch };
}

/**
 * A committee stuck the way the live ones were: three members dead from the start (four dealings, t = 5: no Q, no key), and each live
 * member's ABANDON of attempts 0 .. cur - 1 on its disk, as its runs would have written them; the clock in attempt `cur`.
 */
async function stuck(cur) {
  const c = committee();
  for (const r of [4, 5, 6]) c.dead.add(c.byRank[r]);
  const live = [0, 1, 2, 3].map((r) => c.byRank[r]);
  for (const i of live) await c.dkgs[i].run(c.nodes, c.peersOf(i), K5);   // deal, take the others', keep the attempt clock (start)
  for (const i of live) await c.dkgs[i].run(c.nodes, c.peersOf(i), K5);
  const e = c.epoch();
  for (const i of live) {
    const d = c.dkgs[i];
    const sign = (digest) => schnorr.sign(digest, d.round.identity.secret);
    for (let j = 0; j < cur; j++) d.round.keepDkgAttempt(e, 'abandon', j, encodeAttemptMessage(makeAbandon({ epochId: e, k: j, signer: d.round.pubkey }, sign)));
  }
  c.clock.now = START + DEADLINE + attemptStartMs(cur, WINDOW) + 1;   // kanban #4083: windows grow after 16 attempts
  return { c, live, e };
}

/** One run of member i, with the longest stretch the loop was held (a 2 ms ticker's largest gap) and the CPU it took. */
async function measured(c, i) {
  let hold = 0, last = performance.now();
  const tick = setInterval(() => { const n = performance.now(); hold = Math.max(hold, n - last - 2); last = n; }, 2);
  const c0 = process.cpuUsage();
  const said = await c.dkgs[i].run(c.nodes, c.peersOf(i), K5);
  await new Promise((r) => setTimeout(r, 5));
  const u = process.cpuUsage(c0);
  clearInterval(tick);
  return { said, hold, cpuMs: (u.user + u.system) / 1000 };
}

// kanban #4083: the live count again (no cap by count any more); a bundle serves the last attempts only, so a run takes few messages
test('a stuck committee at live counts (4 seats x 1,100 ABANDONs, past the old 4,096): no run holds the loop over 100 ms, a run after the first checks nothing again', async () => {
  const CUR = 1100;
  const { c, live } = await stuck(CUR);
  const me = live[1];
  const first = await measured(c, me);          // every peer's 1,100 ABANDONs checked once, a slice at a time
  const second = await measured(c, me);         // all of them checked already
  const third = await measured(c, me);
  console.log(`  FACTS: ${4 * CUR} ABANDONs in the bundles; first run hold ${first.hold.toFixed(0)} ms cpu ${first.cpuMs.toFixed(0)} ms; `
    + `second hold ${second.hold.toFixed(0)} ms cpu ${second.cpuMs.toFixed(0)} ms; third hold ${third.hold.toFixed(0)} ms cpu ${third.cpuMs.toFixed(0)} ms`);
  for (const r of [first, second, third]) {
    assert.equal(r.said.ok, false, 'no key: three members are dead');
    // kanban #4083: a bundle serves its seat's last ATTEMPTS_KEPT_BACK + 1 attempts, not all 1,100
    assert.ok(r.said.agreeing > 0 && r.said.agreeing <= 4 * (ATTEMPTS_KEPT_BACK + 2), `${r.said.agreeing} messages taken: the last attempts only`);
  }
  assert.ok(first.hold < 100, `the first run held the loop ${first.hold.toFixed(0)} ms`);
  assert.ok(second.hold < 100 && third.hold < 100, `later runs held the loop ${second.hold.toFixed(0)} / ${third.hold.toFixed(0)} ms`);
  for (const r of [first, second, third]) assert.ok(r.cpuMs < 250, `a run took ${r.cpuMs.toFixed(0)} ms of CPU`);
});

test('the checks are kept by the exact bytes: a forged ABANDON in a proposal\'s proof is still refused after the real ones were checked', async () => {
  const CUR = 3;
  const { c, live, e } = await stuck(CUR);
  const R = c.byRank;
  const proposer = R[CUR];                       // attempt 3 is rank 3's, a live member
  const me = live.find((i) => i !== proposer);
  const warmed = await c.dkgs[me].run(c.nodes, c.peersOf(me), K5);   // every real ABANDON checked and kept
  assert.match(warmed.why, /no proposal of the current attempt arrived yet/);
  const abandonsOf = (i) => c.dkgs[i].round.dkgAttempts(e).filter((r) => r.kind === 'abandon').map((r) => decodeAttemptMessage(r.text));
  const proof = [];
  // kanban #4083: the proof of attempt 3 is three ABANDON(2), nothing older
  for (const i of [R[0], R[1], R[2]]) for (const a of abandonsOf(i)) if (a.k === CUR - 1) proof.push({ k: a.k, signer: a.signer, sig: a.sig });
  const d = c.dkgs[proposer];
  const propose = (abandons) => makeProposal({ epochId: e, k: CUR, proposer: d.round.pubkey,
    q: [0, 1, 2, 3, 4].map((r) => ({ dealer: c.nodes[R[r]], id: rand(32) })), claimPk: Uint8Array.from([2, ...rand(32)]), abandons },
  (digest) => schnorr.sign(digest, d.round.identity.secret));
  const runWith = async (p) => { c.extra.set(proposer, [p]); const s = await c.dkgs[me].run(c.nodes, c.peersOf(me), K5); c.extra.delete(proposer); return s; };

  // one signature byte changed
  const flipped = proof.map((a) => ({ ...a }));
  const at = flipped.findIndex((a) => a.k === CUR - 1 && toHex(a.signer) === toHex(c.nodes[R[2]]));
  flipped[at].sig = Uint8Array.from(flipped[at].sig); flipped[at].sig[5] ^= 1;
  assert.match((await runWith(propose(flipped))).why, /no proposal of the current attempt arrived yet/, 'a flipped ABANDON signature: the proposal is refused');

  // a real, already checked signature under another attempt number: other bytes, checked again, refused
  const moved = proof.map((a) => ({ ...a }));
  const from0 = abandonsOf(R[2]).find((a) => a.k === 0);
  moved[at].sig = from0.sig;
  assert.match((await runWith(propose(moved))).why, /no proposal of the current attempt arrived yet/, 'ABANDON(0)\'s signature as ABANDON(2): refused');

  // and the honest proof is taken
  assert.match((await runWith(propose(proof))).why, /cannot sign the newest proposal \(attempt 3\)/, 'the real proof: the proposal is taken');
});

test('a formed key drops its epoch\'s checks; a stuck one keeps them only for itself', async () => {
  const c = committee();
  const runAll = async () => { for (let i = 0; i < 7; i++) await c.dkgs[i].run(c.nodes, c.peersOf(i), K5); };
  await runAll(); await runAll();
  c.clock.now += DEADLINE;
  for (let s = 0; s < 3; s++) { await runAll(); await runAll(); c.clock.now += 1000; }
  const id = toHex(c.epoch());
  for (const d of c.dkgs) {
    assert.ok(d.signerNodeFor(c.nodes).ok, 'the key formed at every member');
    assert.equal(d.attemptChecks.has(id), false, 'its checks are dropped');
  }
  const { c: s, live } = await stuck(2);
  await s.dkgs[live[0]].run(s.nodes, s.peersOf(live[0]), K5);
  const held = s.dkgs[live[0]].attemptChecks.get(toHex(s.epoch()));
  assert.ok(held && held.seen.size >= 8, 'a stuck epoch keeps the checks of its messages');
});
