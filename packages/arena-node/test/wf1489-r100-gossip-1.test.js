// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r100 gossip 1: ONE SEAT'S TAMPERED /hosting/standing ANSWER MAKES ANOTHER SEAT REFUSE AN HONEST HOSTING ROOT FOR GOOD.
// The root posted on the chain hashes only { day, anchor, noStanding } - the proofs are not under it. server.js fetchBundle takes the first
// seat whose answer names the root; hosting-book judge() then caches { refused } in `verdicts` and verdict() never asks again. One seat (role b)
// that answers with the honest set but one proof dropped makes the asking seat read the root as "governs nothing" (census unfiltered) while the
// seats that fetched from an honest peer filter it: different census roots, different draws for every round of 41 under that root.
// SAFE: a bundle whose proofs fail is not the root's verdict - the seat asks the next seat (or again later) and the honest bundle stands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { signHostingAttest, drawHostingProbers, hostingDayOf } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook, BUNDLE_ASK_AGAIN_MS } from '../src/hosting-book.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secretOf = (i) => new Uint8Array(32).fill(i);
const keyOf = (i) => toHex(schnorr.getPublicKey(secretOf(i)));
const signer = (i) => (d) => schnorr.sign(d, secretOf(i));
const NODES = Array.from({ length: 12 }, (_, i) => 0x41 + i);
const ENTRIES = NODES.map((i) => ({ pubkey: schnorr.getPublicKey(secretOf(i)), txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 100000n }));
const NID = toHex(NETWORK_ID_REGTEST);

test('wf1489-r100-gossip-1: one seat serving the honest root with a proof dropped does not make another seat refuse that root', async () => {
  let now = Date.UTC(2026, 11, 4, 12); const day = hostingDayOf(now) - 1;
  const anchorCensus = async (dd) => (dd === day ? { ok: true, anchor: 812, subjects: ENTRIES, probers: ENTRIES } : { ok: false, why: 'no such day here' });
  const attests = [];
  for (const i of NODES) {
    const s = keyOf(i);
    for (const p of drawHostingProbers({ networkId: NETWORK_ID_REGTEST, day, subject: s, entries: ENTRIES })) {
      const pi = NODES.find((j) => keyOf(j) === p);
      attests.push(signHostingAttest({ node: s, day, prober: p, passed: i !== 0x44, at: now - 3600000 }, signer(pi)));
    }
  }
  // the honest duty seat A posts the root and serves its bundle
  const A = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: () => now });
  A.takeLines(attests.map(toHex).join('\n'));
  const own = await A.bundleFor(day);
  assert.equal(own.ok, true, own.why);
  const root = own.bundle.root;
  // seat M (one seat of 7) answers GET /hosting/standing?root= with the same root and set, but one node's proof cut short
  const forged = () => { const b = A.bundleBody(root); const k = Object.keys(b.proofs)[0]; b.proofs[k] = b.proofs[k].slice(0, 1); return b; };
  // server.js fetchBundle: the seats in order, the first answer whose root matches
  const seats = [async () => forged(), async () => A.bundleBody(root)];
  // (kanban #4522: as server.js now does it - each answer is handed to the book's `accept`, a refused answer passed over for the next seat)
  const fetchBundle = async (r, accept = null) => { for (const s of seats) { const b = await s(); if (b && b.root === r && (!accept || await accept(b))) return b; } return null; };
  const B = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: () => now, fetchBundle });
  B.verdict(root); await B.ensure(root);
  now += BUNDLE_ASK_AGAIN_MS + 1000;   // and asked again later
  B.verdict(root); await B.ensure(root);
  const vb = B.verdict(root);
  console.log(`seat A: ${JSON.stringify({ ok: A.verdict(root).ok })}  seat B: ${JSON.stringify({ ok: vb.ok, refused: vb.refused, why: vb.why })}`);
  assert.equal(vb.ok, true, `seat B refuses the honest root posted on the chain after one seat served it a tampered bundle: ${vb.why}`);
});
