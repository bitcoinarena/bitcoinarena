// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ORDER IS NOT HELD OR REFUSED BY A SLOW KEY PROOF (kanban #6891, the critic 2026-12-23): only proven seats count, and with GET /identity 3 s late the order was 3 s later, with three of
// seven 9 s late it was refused after 8 s though all seven had taken the handout. The proofs are asked while the round is shown, and one under way has the handout's own time.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as J from '../src/join.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const warm = J.warmHandoutProofs || (() => {}), verify = (s, m, k) => schnorr.verify(s, m, k);
const secrets = Array.from({ length: 14 }, (_, i) => new Uint8Array(32).fill(0x31 + i)), keys = secrets.map((s) => schnorr.getPublicKey(s));
const nodes = secrets.map((_, i) => `https://seat${i + 1}.example`), ROUND = { protocolVersion: 41, stakeMsat: 100000n };
/** Seats 1..7 are the round's; `late(i)` ms before seat i answers /identity (Infinity: never), the handout at once. `wrong` seats sign for another host. */
function seats({ late = () => 0, wrong = [] } = {}) {
  const w = { proofs: 0 };
  w.fetcher = async (u, o = {}) => {
    const url = new URL(u), i = Number(url.hostname.replace(/\D/g, ''));
    if (url.pathname === '/handout') { await new Promise((go) => setTimeout(go, 20)); return i <= 7 ? new Response('taken', { status: 201 }) : new Response('this node is not one of the signer nodes that handout was dealt to', { status: 409 }); }
    w.proofs += 1;
    const ms = late(i);
    await new Promise((go, no) => { if (Number.isFinite(ms)) setTimeout(go, ms + 20); if (o.signal) o.signal.addEventListener('abort', () => no(new Error('timed out'))); });
    const n = fromHex(url.searchParams.get('nonce')), host = wrong.includes(i) ? 'other.example' : url.host;
    return Response.json({ node: toHex(keys[i - 1]), sig: toHex(schnorr.sign(identityProofDigest(n), secrets[i - 1])), at: host, atSig: toHex(schnorr.sign(identityBoundDigest(n, host), secrets[i - 1])) });
  };
  return w;
}
const order = async (w, o = {}) => { const t = Date.now(), put = await J.postHandout({ body: new Uint8Array([1]) }, nodes, { needed: 5, fetcher: w.fetcher, keys: keys.slice(0, 7), verify, bound: true, ...o }); return { ...put, ms: Date.now() - t }; };
const pause = (ms) => new Promise((go) => setTimeout(go, ms));
beforeEach(() => forgetProofs());

test('#6891 /identity 3 s late: an order five seconds after the round was shown is not held', async () => {
  const w = seats({ late: () => 3000 }); warm(ROUND, nodes, { fetcher: w.fetcher, verify }); await pause(5000);
  const put = await order(w); console.log(`  FACTS 3 s late, asked ahead: ${put.ok ? 'taken' : 'refused'} after ${put.ms} ms`);
  assert.ok(put.ok && put.ms < 800, `${put.ms} ms`); assert.ok(w.proofs <= 14, `${w.proofs} proofs asked`);
});

test('#6891 /identity 3 s late: an order one second after the round was shown waits only for what is left', async () => {
  const w = seats({ late: () => 3000 }); warm(ROUND, nodes, { fetcher: w.fetcher, verify }); await pause(1000);
  const put = await order(w); console.log(`  FACTS 3 s late, tapped 1 s in: ${put.ok ? 'taken' : 'refused'} after ${put.ms} ms`);
  assert.ok(put.ok && put.ms < 2700, `${put.ms} ms`);
});

test('#6891 /identity 9 s late at three of seven: the order all seven took is not refused, with or without proofs asked ahead', async () => {
  const cold = seats({ late: (i) => (i <= 3 ? 9000 : 0) }), a = await order(cold);
  console.log(`  FACTS 9 s late at three of seven, nothing asked ahead: ${a.ok ? 'taken' : 'refused'} after ${a.ms} ms`);
  assert.ok(a.ok, a.why);
  // right before a head-to-head lock the handout is posted once more, with 6 s: the proofs of the first are kept
  const again = await order(cold, { waitMs: 6000 }); assert.ok(again.ok && again.ms < 800, `${again.ms} ms`);
  forgetProofs();
  const w = seats({ late: (i) => (i <= 3 ? 9000 : 0) }); warm(ROUND, nodes, { fetcher: w.fetcher, verify }); await pause(5000);
  const b = await order(w, { waitMs: 6000 }); console.log(`  FACTS the same, shown 5 s before: ${b.ok ? 'taken' : 'refused'} after ${b.ms} ms`);
  assert.ok(b.ok && b.ms < 4900, `${b.ms} ms`);
});

test('#6891 no weaker rule: seats that never prove, or prove for another host, do not count, asked ahead or not', async () => {
  for (const o of [{ late: (i) => (i <= 3 ? Infinity : 0) }, { wrong: [1, 2, 3] }]) {
    forgetProofs(); const w = seats(o); warm(ROUND, nodes, { fetcher: w.fetcher, verify }); await pause(100);
    const put = await order(w, { waitMs: 2500 });
    assert.deepEqual([put.ok, put.accepted], [false, 4]);
  }
});

test('#6891 a proof that was asked ahead on a dead connection does not hold the order: it asks again itself', async () => {
  let first = true; const w = seats({ late: () => (first ? Infinity : 0) });
  warm(ROUND, nodes, { fetcher: w.fetcher, verify }); await pause(200); first = false;
  const put = await order(w); console.log(`  FACTS asked ahead in vain: ${put.ok ? 'taken' : 'refused'} after ${put.ms} ms`);
  assert.ok(put.ok && put.ms < 1900, `${put.ms} ms`);
});

test('#6891 asked again quietly before they run out, never twice for nothing, and only for a paid round of 34 and later', async () => {
  const w = seats(), T = Date.now(), at = async (ms, r = ROUND) => { const n = w.proofs; warm(r, nodes, { fetcher: w.fetcher, verify, now: T + ms }); await pause(150); return w.proofs - n; };
  assert.equal(await at(0, { ...ROUND, stakeMsat: 0n }), 0); assert.equal(await at(0, { ...ROUND, protocolVersion: 33 }), 0);
  assert.equal(await at(0), 14); assert.equal(await at(1000), 0); assert.equal(await at(200000), 0);
  assert.equal(await at(215000), 14, 'a proof about to run out was not asked again');
  assert.equal(await at(400000), 0, 'the new proofs are not kept');
  const dead = seats({ wrong: [1] }); forgetProofs(); warm(ROUND, nodes, { fetcher: dead.fetcher, verify, now: T }); await pause(150);
  for (const s of [1, 5, 14]) warm(ROUND, nodes, { fetcher: dead.fetcher, verify, now: T + s * 1000 });
  await pause(100); assert.equal(dead.proofs, 14, 'a seat without a proof is asked every second');
});

test('#6891 below protocol 34 one silent seat holds a handout no longer than before', async () => {
  const w = seats({ late: (i) => (i === 14 ? Infinity : 0) }), list = nodes.map((_, i) => `https://seats.example/s${i + 1}`), t = Date.now();
  await J.postHandout({ body: new Uint8Array([1]) }, list, { needed: 5, fetcher: (u, o) => w.fetcher(u.replace(/seats\.example\/s(\d+)/, 'seat$1.example'), o), keys: keys.slice(0, 7), verify, bound: false, waitMs: 20000 });
  assert.ok(Date.now() - t < 9000, `${Date.now() - t} ms`);
});

test('#6891 the page asks for them where a round is prepared', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.match(page, /function prepRound\(roundIdHex, round, nodes\) \{\n\s+if \(ARENACLIENT\.roundPays\(round\)\) \{ proofsFor = \[round, nodes\]; warmProofs\(\); \}/);
  assert.match(page, /setInterval\(warmProofs, 20000\);/);
});
