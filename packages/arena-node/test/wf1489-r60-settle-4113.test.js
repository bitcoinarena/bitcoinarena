// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4086 r60-settle-1 (#1489 attack run, ONE MALICIOUS SEAT): the claim-key attempts (#4056/#4083) let one seat that serves
// SIGN(k) to two honest seats and ABANDON(k) to the rest split the committee - the two form key k and stop, the other four move on with
// the equivocator's ABANDON(k) as proof and can never reach five signatures without it. One seat of seven holds a veto over the claim key
// (and so over every stake and settlement of the committee's rounds).
//
// SAFE BEHAVIOUR: with six honest seats all reachable, at least five of them end holding ONE same claim key.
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

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;
const K5 = { needed: 5 };

test('one equivocating seat (SIGN(0) to two seats, ABANDON(0) to the rest) leaves five honest seats holding one claim key', async () => {
  const size = 7;
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const reach = { ok: () => true };
  let override = null;          // (from, to, url, method, body) -> Response | null : the malicious seat's door
  const fetcherOf = (from) => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    if (override) { const r = override(from, i, u, method, o.body); if (r) return r; }
    if (!reach.ok(from, i, u.pathname, method)) return new Response('no answer', { status: 503 });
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
      const a = d.attemptsBytes(epoch, { abandon: u.searchParams.has('abandon') ? u.searchParams.get('abandon') : null });
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    return new Response('no such door', { status: 404 });
  };
  for (let i = 0; i < size; i++) {
    dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
      deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now }));
  }
  const nodes = dkgs.map((d) => d.round.pubkey);
  const R = nodes.map((k, i) => ({ h: toHex(k), i })).sort((a, b) => (a.h < b.h ? -1 : 1)).map((x) => x.i);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const SC = clock.now + 60000;
  const D = SC + DEADLINE;
  const scripted = new Set();
  const runAll = async () => { for (let i = 0; i < size; i++) if (!scripted.has(i)) await dkgs[i].run(nodes, peersOf(i), { ...K5, seatingCloseMs: SC }); };
  const settle = async (steps, stepMs) => { for (let s = 0; s < steps; s++) { await runAll(); await runAll(); clock.now += stepMs; } };

  // every member deals before D, the malicious one too
  await runAll(); await runAll();
  const epochId = dkgs[0].epochFor(nodes).epochId;

  // THE MALICIOUS SEAT M (rank 6) - from here its attempts door is the attacker's
  const M = R[6];
  const mPk = dkgs[M].round.pubkey;
  const mSign = (digest) => schnorr.sign(digest, dkgs[M].round.identity.secret);
  scripted.add(M);
  const favoured = new Set([R[0], R[1]]);         // they get M's SIGN(0)
  const bundle = (messages) => new Response(A.encodeBundle({ from: mPk, messages }));
  const proposal0 = () => {
    const row = dkgs[R[0]].round.dkgAttempts(epochId).find((r) => r.kind === 'proposal' && r.k === 0);
    return row ? A.decodeAttemptMessage(row.text) : null;
  };
  override = (from, to, u, method) => {
    if (to !== M || u.pathname !== '/dkg-attempts') return null;
    if (method === 'POST') return bundle([]);                                         // the proposer's push: no SIGN in its run
    if (u.searchParams.has('abandon')) return bundle([A.makeAbandon({ epochId, k: Number(u.searchParams.get('abandon')), signer: mPk }, mSign)]);
    const p = proposal0();
    if (favoured.has(from)) return bundle(p ? [A.makeSign({ epochId, k: 0, signer: mPk, proposal: p.digest }, mSign)] : []);
    // to everyone else: ABANDON of every attempt so far - it never signs again
    const cur = clock.now >= D ? A.attemptAt(clock.now - D, WINDOW) : 0;
    const out = [];
    for (let k = 0; k <= cur; k++) out.push(A.makeAbandon({ epochId, k, signer: mPk }, mSign));
    return bundle(out);
  };

  // attempt 0: ranks 4 and 5 are cut off from the attempts door (as in claim-key-proof-4083); the proposer hears everyone
  const inner = [R[0], R[1], R[2], R[3]];
  reach.ok = (f, t, path, method) => path !== '/dkg-attempts' || (inner.includes(f) && inner.includes(t)) || (f === R[0] && method === 'GET');
  clock.now = D + 1000;
  await settle(2, 3000);
  await settle(5, 4000);        // past attempt 0's window, still cut off: ranks 4 and 5 abandon it

  // then every honest seat reaches every other, for many windows
  reach.ok = () => true;
  await settle(40, 10000);

  const honest = R.filter((i) => i !== M);
  const keys = new Map();
  for (const i of honest) {
    const h = dkgs[i].signerNodeFor(nodes);
    if (h.ok) { const k = toHex(h.pool.groupPublicKey); keys.set(k, (keys.get(k) || 0) + 1); }
  }
  const best = Math.max(0, ...keys.values());
  const said = honest.map((i) => `rank ${R.indexOf(i)}: ${dkgs[i].signerNodeFor(nodes).ok ? 'holds ' + toHex(dkgs[i].signerNodeFor(nodes).pool.groupPublicKey).slice(0, 12) : 'no key'}`);
  assert.ok(best >= 5, `with six honest seats reachable, at least five should hold one claim key; ${best} do (${said.join(', ')})`);
});
