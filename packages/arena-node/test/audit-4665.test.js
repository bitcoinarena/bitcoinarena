// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4665 (wf20 d1-collusion-hosting-1): ONE drawn hosting prober that withholds its signed pass splits the seats on the day's hosting root.
//
// The absence rule (hosting-book.js judge -> checkHostingBundle seen()) refuses a root that names a node without standing when THIS seat holds
// 5 passing attests of it - counted over every attest the seat holds NOW, whenever it came (POST /hosting/attest takes any signed attest of the
// last 4 days, its `at` never checked against the prober's slot or the root's posting). A node X (the attacker's own, which picks which probers
// it answers) passes 4 honest probers; its colluding drawn prober signs a pass and keeps it. The duty node correctly posts X without standing.
// After the marker, the colluder POSTs its pass to the seats it chooses: a seat that judges after that refuses the root (it governs nothing
// there, roster.hostingCensus passes over it to an older root or no filter) while the others keep it - two census roots for one round, the
// committee splits and the 41 round is frozen. A seat that already accepted flips on its next restart (verdicts are kept in memory only and the
// kept bundle is judged again against the attests held now).
//
// Safe behaviour stated here: honest seats that judge the same posted root and bundle reach the same verdict, whatever attest a prober hands
// one of them after the root was built; a seat's verdict does not flip across a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { signHostingAttest, drawHostingProbers, hostingDayOf } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook } from '../src/hosting-book.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secretOf = (i) => new Uint8Array(32).fill(i);
const keyOf = (i) => toHex(schnorr.getPublicKey(secretOf(i)));
const signer = (i) => (d) => schnorr.sign(d, secretOf(i));
const NODES = Array.from({ length: 12 }, (_, i) => 0x41 + i);
const ENTRIES = NODES.map((i) => ({ pubkey: schnorr.getPublicKey(secretOf(i)), txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 100000n }));
const NID = toHex(NETWORK_ID_REGTEST);

test('#4665 a withheld pass handed to some seats after the root splits the seats\' hosting verdict', async () => {
  const now = Date.UTC(2026, 11, 4, 12), day = hostingDayOf(now) - 1;
  let t = now - 13 * 3600000;   // inside day `day`: the probers hand their attests out as they test
  const clock = () => t;
  const anchorCensus = async (dd) => (dd === day ? { ok: true, anchor: 812, subjects: ENTRIES, probers: ENTRIES } : { ok: false, why: 'no such day here' });
  const X = keyOf(0x44);
  const honest = [];
  let withheld = null, colluder = null;
  for (const i of NODES) {
    const s = keyOf(i);
    const probers = drawHostingProbers({ networkId: NETWORK_ID_REGTEST, day, subject: s, entries: ENTRIES });
    probers.forEach((p, rank) => {
      const pi = NODES.find((j) => keyOf(j) === p);
      if (s !== X) { honest.push(signHostingAttest({ node: s, day, prober: p, passed: true, at: now - 3600000 }, signer(pi))); return; }
      // X answers honest ranks 0..3, fails 5..8; rank 4 is the attacker's colluding prober: it signs a pass and keeps it
      if (rank === 4) { colluder = p; withheld = signHostingAttest({ node: s, day, prober: p, passed: true, at: now - 3600000 }, signer(pi)); return; }
      honest.push(signHostingAttest({ node: s, day, prober: p, passed: rank < 4, at: now - 3600000 }, signer(pi)));
    });
  }
  assert.ok(withheld && colluder);
  const lines = honest.map(toHex).join('\n');
  // the duty node, holding every honest attest, posts X without standing - correct by what was handed out
  const duty = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: clock });
  duty.takeLines(lines);
  const own = await duty.bundleFor(day);
  assert.equal(own.ok, true, own.why);
  assert.ok(own.bundle.noStanding.includes(X));
  const root = own.bundle.root;
  // two honest seats with the same honest attests; seat S1 judges the root first
  const dbS1 = new DatabaseSync(':memory:');
  const S1 = createHostingBook({ db: dbS1, networkIdHex: NID, verify, anchorCensus, nowMs: clock, fetchBundle: async (r) => duty.bundleBody(r) });
  S1.takeLines(lines);
  t = now;   // the day closed; the duty node posts its root
  await S1.ensure(root);
  assert.equal(S1.verdict(root).ok, true, 'S1 takes the duty node\'s root');
  // after the marker: the colluder POSTs its withheld pass (a valid signed attest of a drawn prober) to seat S2 only
  // (S2 took the honest attests while the day was open as well)
  const S2 = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: clock, fetchBundle: async (r) => duty.bundleBody(r) });
  t = now - 13 * 3600000; S2.takeLines(lines); t = now;
  assert.equal(S2.takeLines(toHex(withheld)).took, 1, 'the late pass is taken');
  await S2.ensure(root);
  const v2 = S2.verdict(root);
  // and to S1, which then restarts (a new book on the same database: verdicts were in memory)
  S1.takeLines(toHex(withheld));
  const S1again = createHostingBook({ db: dbS1, networkIdHex: NID, verify, anchorCensus, nowMs: clock, fetchBundle: async (r) => duty.bundleBody(r) });
  await S1again.ensure(root);
  const v1b = S1again.verdict(root);
  assert.deepEqual({ S2: !!v2.ok, S1afterRestart: !!v1b.ok, why2: v2.ok ? null : v2.why }, { S2: true, S1afterRestart: true, why2: null },
    'honest seats must agree on one posted root: one prober\'s late pass must not make chosen seats refuse it (census split)');
});

test('#4665 the absence rule still holds: a seat that took a node\'s 5 passes while the day was open refuses a root naming it without standing', async () => {
  const now = Date.UTC(2026, 11, 4, 12), day = hostingDayOf(now) - 1;
  let t = now - 13 * 3600000;
  const clock = () => t;
  const anchorCensus = async (dd) => (dd === day ? { ok: true, anchor: 812, subjects: ENTRIES, probers: ENTRIES } : { ok: false, why: 'no such day here' });
  const attests = [];
  for (const i of NODES) {
    const s = keyOf(i);
    for (const p of drawHostingProbers({ networkId: NETWORK_ID_REGTEST, day, subject: s, entries: ENTRIES })) {
      const pi = NODES.find((j) => keyOf(j) === p);
      attests.push(signHostingAttest({ node: s, day, prober: p, passed: true, at: now - 7200000 }, signer(pi)));
    }
  }
  const hide = keyOf(0x45);
  const A = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: clock });
  A.takeLines(attests.map(toHex).join('\n'));   // in the day
  t = now;
  // a poster that left out every pass of 0x45 (and so names it without standing)
  const C = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: clock });
  C.takeLines(attests.filter((b) => toHex(b.subarray(3, 35)) !== hide).map(toHex).join('\n'));
  const hidden = await C.bundleFor(day);
  assert.ok(hidden.ok && hidden.bundle.noStanding.includes(hide));
  const v = await A.judge(hidden.bundle.root, hidden.bundle);
  assert.equal(v.ok, false); assert.match(v.why, /holds 5 passing tests/);
  // a seat that took the same passes only after the day closed does not count them (kanban #4665): it judges as the duty node did
  const L = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus, nowMs: clock });
  L.takeLines(attests.map(toHex).join('\n'));
  assert.equal((await L.judge(hidden.bundle.root, hidden.bundle)).ok, true);
});
