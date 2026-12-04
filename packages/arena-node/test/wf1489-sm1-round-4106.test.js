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
const verify = (s, m, k) => schnorr.verify(s, m, k); void verify;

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
  const rows = (i) => dkgs[i].round.dkgAttempts(epoch()).filter((r) => r.kind !== 'start' && r.kind !== 'clock');   // kanban #4082: the kept clock is no message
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

// ---------------------------------------------------------------------------------------------------------------------------------------
// wf1489 sm1-round-1 (state machine audit, kanban #4086, base abf56bc20): A Q MEMBER THAT MISSED THE SIGNING WINDOW NEVER HOLDS ITS SHARE.
//
// The proposer's run reads every member's GET /dkg-attempts first ("answered" -> Q), then proposes and pushes the proposal (POST
// /dkg-attempts). A member that answered the GET but did not take the push in attempt 0's window (its process restarted right then, or
// its loop was held past the push's timeout - live #4067 holds of 13 s) is named in Q. The other six sign attempt 0 and keep their
// shares; they never run an attempt again. The member's next run is in window 1: step (1) ABANDONs 0 (it did not sign it), step (3)
// signs only `newest >= cur` - attempt 0 is never signed late (#4083) - and nobody proposes attempt 1 any more. So it never keeps a share
// of a key whose Q names it: it attests no claim key and takes no lock for any round of that committee, for good, and claimKeyAgain runs
// it again every minute; the six holders' records say nobody was left out (qualifiedFor null).
// ---------------------------------------------------------------------------------------------------------------------------------------
test('wf1489 sm1-round-1: a Q member that restarted inside attempt 0 keeps its share once the key formed (it is named in Q)', async () => {
  const c = committee();
  await settle(c, { steps: 2, stepMs: 1000 });                       // every member deals and holds all 7 dealings before D
  for (let i = 0; i < 7; i++) assert.equal(c.said[i].have, 7);
  const slow = c.byRank[3];                                          // neither attempt 0's nor attempt 1's proposer
  const D = c.dkgs[0].deadlineAt(c.nodes);
  c.clock.now = D + 1000;                                            // inside attempt 0's window
  // the slow member answers GET /dkg-attempts (so it is in Q) but the proposer's pushes do not reach it, and it does not run in window 0
  c.reach = (from, to, door, method) => !(to === slow && door === '/dkg-attempts' && method === 'POST');
  for (let pass = 0; pass < 2; pass++)
    for (let i = 0; i < 7; i++) if (i !== slow) c.said[i] = await c.dkgs[i].run(c.nodes, c.peersOf(i), K5);
  const formed = holders(c);
  assert.equal(formed.length, 6, 'the six others formed the key in attempt 0');
  const p = decodeAttemptMessage(c.rows(c.byRank[0]).find((r) => r.kind === 'proposal').text);
  assert.equal(p.k, 0);
  assert.ok(p.q.some((h) => toHex(h.dealer) === toHex(c.nodes[slow])), 'attempt 0 names the slow member in Q');
  for (const x of formed) assert.equal(c.dkgs[x.i].qualifiedFor(c.nodes), null, 'the holders record nobody left out');
  // it restarts (nothing in memory) and is back in window 1, every door open; everybody keeps running
  c.dkgs[slow] = new Dkg(c.dkgs[slow].round, { curve, random: rand, fetcher: c.dkgs[slow].fetcher, qualified: true,
    deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => c.clock.now });
  c.reach = () => true;
  c.clock.now = D + WINDOW + 1000;
  await settle(c, { steps: 30, stepMs: 5000 });                       // 150 s: seven more windows
  const mine = c.dkgs[slow].signerNodeFor(c.nodes);
  const kinds = c.rows(slow).map((r) => `${r.kind}(${r.k})`).join(' ');
  console.log(`  FACTS: slow member rows: ${kinds}; its last run: ${c.said[slow] && c.said[slow].why}`);
  assert.ok(mine.ok, `the slow member is in Q of the formed key and must hold its share - it holds none: ${mine.why}; its last run: ${c.said[slow] && c.said[slow].why}`);
});
