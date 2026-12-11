// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r100 gossip 2: ONE SEAT'S /hosting/standing ANSWER PADDED WITH COPIES OF VALID PROOFS BLOCKS THE ASKING SEAT'S EVENT LOOP, AND STANDS.
// server.js fetchBundle reads a peer's answer with r.json() (no size limit) and hosting-book judge() -> checkHostingBundle verifies EVERY string
// of b.proofs[node] (a Schnorr verify each, synchronous, no cap: a node has 9 drawn probers, 5 passes are enough) and then take()s every proof
// again (a second verify and an INSERT each). The root hashes only { day, anchor, noStanding }, so padding the proofs keeps the root, and since
// the copies are valid the padded bundle STANDS, is kept (keepBundle) and served on to every other seat that asks this one.
// SAFE: a proof list longer than the node's drawn probers is refused (or cut) before any signature is checked; the loop is never held for seconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { HOSTING_PROBERS } from '../../arena-protocol/src/hosting.js';
import { signHostingAttest, drawHostingProbers, hostingDayOf } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook } from '../src/hosting-book.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secretOf = (i) => new Uint8Array(32).fill(i);
const keyOf = (i) => toHex(schnorr.getPublicKey(secretOf(i)));
const signer = (i) => (d) => schnorr.sign(d, secretOf(i));
const NODES = Array.from({ length: 12 }, (_, i) => 0x41 + i);
const ENTRIES = NODES.map((i) => ({ pubkey: schnorr.getPublicKey(secretOf(i)), txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 100000n }));
const NID = toHex(NETWORK_ID_REGTEST);

test('wf1489-r100-gossip-2: a peer bundle padded with copies of valid proofs does not hold the seat\'s loop and is not kept', async () => {
  const now = Date.UTC(2026, 11, 4, 12); const day = hostingDayOf(now) - 1;
  const anchorCensus = async (dd) => (dd === day ? { ok: true, anchor: 812, subjects: ENTRIES, probers: ENTRIES } : { ok: false, why: 'no such day here' });
  const attests = [];
  for (const i of NODES) {
    const s = keyOf(i);
    for (const p of drawHostingProbers({ networkId: NETWORK_ID_REGTEST, day, subject: s, entries: ENTRIES })) {
      const pi = NODES.find((j) => keyOf(j) === p);
      attests.push(signHostingAttest({ node: s, day, prober: p, passed: i !== 0x44, at: now - 3600000 }, signer(pi)));
    }
  }
  const A = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: () => now });
  A.takeLines(attests.map(toHex).join('\n'));
  const own = await A.bundleFor(day);
  assert.equal(own.ok, true, own.why);
  const root = own.bundle.root;
  // seat M serves the same root with every node's proof list repeated (~1.6 MB of JSON, inside fetchBundle's 10 s)
  const COPIES = 100;
  const padded = () => { const b = A.bundleBody(root); for (const k of Object.keys(b.proofs)) b.proofs[k] = Array.from({ length: COPIES }, () => b.proofs[k]).flat(); return b; };
  const body = JSON.stringify(padded());
  const B = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: () => now, fetchBundle: async () => JSON.parse(body) });
  let maxLag = 0, last = performance.now();
  const tick = setInterval(() => { const t = performance.now(); maxLag = Math.max(maxLag, t - last - 5); last = t; }, 5);
  const t0 = performance.now();
  B.verdict(root); await B.ensure(root);
  const took = performance.now() - t0;
  await new Promise((ok) => setTimeout(ok, 30)); clearInterval(tick);
  const vb = B.verdict(root);
  const kept = B.bundleBody(root);
  const keptProofs = kept ? Object.values(kept.proofs).reduce((n, l) => n + l.length, 0) : 0;
  console.log(`body ${(body.length / 1e6).toFixed(1)} MB, verdict ok=${vb.ok}, judged in ${took.toFixed(0)} ms, longest loop stall ${maxLag.toFixed(0)} ms, kept and served on: ${keptProofs} proofs`);
  assert.ok(maxLag < 1000, `one peer answer held the seat's event loop ${maxLag.toFixed(0)} ms`);
  assert.ok(keptProofs <= 11 * HOSTING_PROBERS, `the seat keeps and serves on a bundle with ${keptProofs} proofs for 11 nodes (at most ${11 * HOSTING_PROBERS} can be drawn probers)`);
});
