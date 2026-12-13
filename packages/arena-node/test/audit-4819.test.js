// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4819 - wf20 f0-pat-hosting 1 (P4/P8, way around the #4522 fix): ONE SEAT SERVES THE HONEST HOSTING BUNDLE WITH ITS `misses` STRIPPED, AND THE
// ASKING SEAT REFUSES THE HONEST ROOT FOR GOOD.
// The root hashes only { day, anchor, noStanding }: a bundle's `misses` (kanban #4407) are not under it, just like its proofs. #4522 made a
// bundle whose proofs fail a `peer` fault (not cached, the next seat asked). But checkHostingBundle's refusal for a node named without standing
// whose miss is absent from the answer (the asking seat holds 5 passes of it) carries no `peer` mark: judge() caches { refused } and the
// seat never asks again - the honest root governs nothing there, while seats that fetched from an honest peer filter it: different census roots.
// SAFE: a missing/invalid miss in the answer is the answer's fault - the next seat's honest bundle (miss included) stands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { signHostingAttest, drawHostingProbers, hostingDayOf } from '../../arena-protocol/src/hosting-standing.js';
import { signStallNote, STALL_STAGE } from '../../arena-protocol/src/stall.js';
import { createHostingBook, BUNDLE_ASK_AGAIN_MS, BUNDLE_MISSING_MS } from '../src/hosting-book.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secretOf = (i) => new Uint8Array(32).fill(i);
const keyOf = (i) => toHex(schnorr.getPublicKey(secretOf(i)));
const signer = (i) => (d) => schnorr.sign(d, secretOf(i));
const NODES = Array.from({ length: 12 }, (_, i) => 0x41 + i);
const ENTRIES = NODES.map((i) => ({ pubkey: schnorr.getPublicKey(secretOf(i)), txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 100000n }));
const NID = toHex(NETWORK_ID_REGTEST);
const SEATS = [0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27];

test('#4819: one seat serving the honest root with its miss stripped does not make another seat refuse that root', async () => {
  let now = Date.UTC(2026, 11, 4, 12); const day = hostingDayOf(now) - 1;
  const anchorCensus = async (dd) => (dd === day ? { ok: true, anchor: 812, subjects: ENTRIES, probers: ENTRIES } : { ok: false, why: 'no such day here' });
  // every node passes all its drawn probers' tests (node X too) ...
  const attests = [];
  for (const i of NODES) {
    const s = keyOf(i);
    for (const p of drawHostingProbers({ networkId: NETWORK_ID_REGTEST, day, subject: s, entries: ENTRIES })) {
      const pi = NODES.find((j) => keyOf(j) === p);
      attests.push(signHostingAttest({ node: s, day, prober: p, passed: true, at: now - 3600000 }, signer(pi)));
    }
  }
  // ... but X missed as hoster in a round of that day: five seats' HOSTING notes (kanban #4407)
  const X = keyOf(0x44);
  const rid = new Uint8Array(32).fill(0x99), ridHex = toHex(rid);
  const notes = SEATS.slice(0, 5).map((s) => toHex(signStallNote({ roundId: rid, stage: STALL_STAGE.HOSTING, silent: [X] }, schnorr.getPublicKey(secretOf(s)), signer(s))));
  const missesOf = (dd) => (dd === day ? [{ node: X, round: ridHex, notes }] : []);
  const missRoundOf = (r) => (r === ridHex ? { seats: SEATS.map(keyOf), day } : null);

  const A = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: () => now, missesOf, missRoundOf });
  A.takeLines(attests.map(toHex).join('\n'));
  const own = await A.bundleFor(day);
  assert.equal(own.ok, true, own.why);
  const root = own.bundle.root;
  assert.ok(own.bundle.noStanding.includes(X) && own.bundle.misses && own.bundle.misses[X], 'the honest bundle names X without standing and carries its miss');

  // seat M (one of 7) answers GET /hosting/standing with the same root, noStanding and proofs - only `misses` dropped (not under the root)
  const stripped = () => { const b = A.bundleBody(root); delete b.misses; return b; };
  const seats = [async () => stripped(), async () => A.bundleBody(root)];
  const fetchBundle = async (r, accept = null) => { for (const s of seats) { const b = await s(); if (b && b.root === r && (!accept || await accept(b))) return b; } return null; };
  // seat B holds the attests (gossip, POST /hosting/attest) - so it holds 5 passes of X - and the round of X's miss
  // (taken while the day was open: only those count for its absence rule, kanban #4665)
  const open = now; now -= 13 * 3600000;
  const B = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: () => now, fetchBundle, missRoundOf });
  B.takeLines(attests.map(toHex).join('\n'));
  now = open;
  B.verdict(root); await B.ensure(root);
  now += BUNDLE_ASK_AGAIN_MS + 1000;
  B.verdict(root); await B.ensure(root);
  const vb = B.verdict(root);
  console.log(`seat A: ${JSON.stringify({ ok: A.verdict(root).ok })}  seat B: ${JSON.stringify({ ok: vb.ok, refused: vb.refused, why: vb.why })}`);
  assert.equal(vb.ok, true, `seat B refuses the honest root posted on the chain after one seat served it with the miss stripped: ${vb.why}`);
});

test('#4819 the absence rule still holds: a root that hides a node\'s passes, served by no seat with a standing miss, is refused as missing', async () => {
  let now = Date.UTC(2026, 11, 4, 12); const day = hostingDayOf(now) - 1;
  const anchorCensus = async (dd) => (dd === day ? { ok: true, anchor: 812, subjects: ENTRIES, probers: ENTRIES } : { ok: false, why: 'no such day here' });
  const attests = [];
  for (const i of NODES) {
    const s = keyOf(i);
    for (const p of drawHostingProbers({ networkId: NETWORK_ID_REGTEST, day, subject: s, entries: ENTRIES })) {
      const pi = NODES.find((j) => keyOf(j) === p);
      attests.push(signHostingAttest({ node: s, day, prober: p, passed: true, at: now - 3600000 }, signer(pi)));
    }
  }
  const hide = keyOf(0x45);
  const C = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: () => now });
  C.takeLines(attests.filter((b) => toHex(b.subarray(3, 35)) !== hide).map(toHex).join('\n'));
  const hidden = await C.bundleFor(day);
  assert.ok(hidden.ok && hidden.bundle.noStanding.includes(hide));
  const root = hidden.bundle.root;
  const fetchBundle = async (r, accept = null) => { const b = C.bundleBody(r); return b && b.root === r && (!accept || await accept(b)) ? b : null; };
  // B took the passes while the day was open (kanban #4665)
  const open = now; now -= 13 * 3600000;
  const B = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: () => now, fetchBundle });
  B.takeLines(attests.map(toHex).join('\n'));
  now = open;
  for (let i = 0; i < 4; i++) { B.verdict(root); await B.ensure(root); if (B.verdict(root).refused) break; now += Math.max(BUNDLE_ASK_AGAIN_MS, BUNDLE_MISSING_MS / 2) + 1000; }
  const v = B.verdict(root);
  assert.equal(v.ok, false); assert.equal(v.refused, true, `the hiding root is refused in the end: ${JSON.stringify(v)}`);
});
