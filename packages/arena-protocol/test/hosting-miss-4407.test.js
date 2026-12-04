// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A HOSTER THAT FAILS IN A ROUND (§25B.6 last bullet, kanban #4407, ruling 12701 (7) on #4392): each seat probes the round's hoster ranks 1-3 in the
// entry window and lists the ones that did not answer in a HOSTING StallNote. Five seats naming a node at a round (every other stage takes four):
//   - it counts toward the node's stall record as a failed round does (stall.js stalledFrom / checkStallProof),
//   - the day's hosting bundle leaves the node without standing even with five passing tests, and carries the miss that proves it; a seat that holds
//     those passes accepts the root only on a miss that stands (five HOSTING notes of a round of that day, by its seats).
// HOSTING notes count only at rounds of protocol 41. The rank order is the login page's own (arena-client handoff.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../src/hash.js';
import { NETWORK_ID_REGTEST } from '../src/genesis-ids.js';
import { STALL_STAGE, HOSTING_MISS_QUORUM, STALL_NOTE_QUORUM, signStallNote, verifyStallNote, stallNoteCounts, namedEnough } from '../src/stall.js';
import { signHostingAttest, verifyHostingAttest, drawHostingProbers, buildHostingBundle, checkHostingBundle, hostingStandingOf, hosterOrder, hostingMissStands,
  HOSTING_MISS_RANKS } from '../src/hosting-standing.js';
import { handoffHosters } from '../../arena-client/src/handoff.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secretOf = (i) => new Uint8Array(32).fill(i);
const keyOf = (i) => schnorr.getPublicKey(secretOf(i));
const hexOf = (i) => toHex(keyOf(i));
const signer = (i) => (d) => schnorr.sign(d, secretOf(i));
const NID = NETWORK_ID_REGTEST, DAY = 20600;
const NODES = Array.from({ length: 12 }, (_, i) => 0x11 + i);
const ENTRIES = NODES.map((i) => ({ pubkey: keyOf(i), txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 100000n }));
const RID = 'c7'.repeat(32), SEATS = NODES.slice(0, 7);
const note = (by, silent, stage = STALL_STAGE.HOSTING, rid = RID) => signStallNote({ roundId: Uint8Array.from(Buffer.from(rid, 'hex')), stage, silent: silent.map(keyOf) }, keyOf(by), signer(by));
const read = (bytes) => ({ ...verifyStallNote(bytes, { verify }).note, bytes: toHex(bytes) });

test('#4407 a HOSTING note: signed, read back, counted at protocol 41 only; five seats name a node, where a failed round takes four', () => {
  const missed = 0x11, b = note(0x12, [missed]);
  const v = verifyStallNote(b, { verify });
  assert.equal(v.ok, true, v.why); assert.equal(v.note.stage, STALL_STAGE.HOSTING); assert.deepEqual(v.note.silent, [hexOf(missed)]);
  assert.equal(stallNoteCounts(v.note, { protocolVersion: 41 }), true);
  assert.equal(stallNoteCounts(v.note, { protocolVersion: 40 }), false, 'before the hosting rule no HOSTING note counts');
  assert.equal(HOSTING_MISS_QUORUM, 5); assert.equal(STALL_NOTE_QUORUM, 4);
  const seated = SEATS.map(hexOf);
  const four = [0x12, 0x13, 0x14, 0x15].map((s) => read(note(s, [missed])));
  assert.equal(namedEnough(hexOf(missed), four, seated), null, 'four HOSTING notes do not name it');
  const five = [...four, read(note(0x16, [missed]))];
  assert.equal(namedEnough(hexOf(missed), five, seated).length, 5);
  const failed = [0x12, 0x13, 0x14, 0x15].map((s) => read(note(s, [missed], STALL_STAGE.RESULT)));
  assert.equal(namedEnough(hexOf(missed), failed, seated).length, 4, 'a failed round still takes four');
  // a note by the node itself, or by a node not seated, does not count
  const odd = [...four, read(note(missed, [0x12])), read(note(0x1c, [missed]))];
  assert.equal(namedEnough(hexOf(missed), odd, seated), null);
});

test('#4407 the ranks a seat probes: 1 to 3 in the login page\'s own hoster order', () => {
  const order = hosterOrder(RID, SEATS.map(keyOf));
  const page = handoffHosters({ roundId: RID, committee: SEATS.map((i) => ({ node: hexOf(i), endpoint: 'https://n.example' })) }).map((h) => h.node);
  assert.deepEqual(order, page);
  assert.equal(HOSTING_MISS_RANKS, 3);
});

function attests() {
  const held = [];
  for (const i of NODES) {
    const s = hexOf(i);
    for (const p of drawHostingProbers({ networkId: NID, day: DAY, subject: s, entries: ENTRIES })) {
      const pi = NODES.find((j) => hexOf(j) === p);
      const bytes = signHostingAttest({ node: s, day: DAY, prober: p, passed: true, at: 1 }, signer(pi));
      held.push({ attest: verifyHostingAttest(bytes, { verify }).attest, hex: toHex(bytes) });
    }
  }
  return held;
}

test('#4407 a miss of the day costs a node its standing although it passed its tests; a seat holding those passes takes the root only on a miss that stands', () => {
  const held = attests(), missed = hexOf(0x11);
  const notes = [0x12, 0x13, 0x14, 0x15, 0x16].map((s) => toHex(note(s, [0x11])));
  const roundOf = (r) => (r === RID ? { seats: SEATS.map(hexOf), day: DAY } : null);
  assert.equal(hostingMissStands(missed, { round: RID, notes }, { roundOf, verify }).ok, true);
  const b = buildHostingBundle({ networkId: NID, day: DAY, anchor: 812, entries: ENTRIES, held, misses: [{ node: missed, round: RID, notes }] });
  assert.deepEqual(b.noStanding, [missed]);
  assert.equal(b.misses[missed].round, RID);
  const seen = (node) => hostingStandingOf({ subject: node, day: DAY, attests: held.map((x) => x.attest), probers: drawHostingProbers({ networkId: NID, day: DAY, subject: node, entries: ENTRIES }) }).passes.length;
  assert.equal(seen(missed), 9, 'it passed every test of the day');
  const ok = checkHostingBundle(b, { networkId: NID, root: b.root, entries: ENTRIES, verify, seen, missRoundOf: roundOf });
  assert.equal(ok.ok, true, ok.why);
  assert.equal(ok.standing.has(missed), false);
  // without the miss, with four notes, of another day, or by a checker that does not hold the round: refused, as hiding passes is
  const strip = { ...b }; delete strip.misses;
  assert.match(checkHostingBundle(strip, { networkId: NID, root: b.root, entries: ENTRIES, verify, seen, missRoundOf: roundOf }).why, /holds 5 passing tests/);
  const short = { ...b, misses: { [missed]: { round: RID, notes: notes.slice(0, 4) } } };
  assert.match(checkHostingBundle(short, { networkId: NID, root: b.root, entries: ENTRIES, verify, seen, missRoundOf: roundOf }).why, /4 seats of round .* it takes 5/);
  assert.match(checkHostingBundle(b, { networkId: NID, root: b.root, entries: ENTRIES, verify, seen, missRoundOf: (r) => ({ ...roundOf(r), day: DAY - 1 }) }).why, /miss is of day/);
  assert.match(checkHostingBundle(b, { networkId: NID, root: b.root, entries: ENTRIES, verify, seen, missRoundOf: () => null }).why, /does not hold round/);
  // a miss by notes from nodes not seated in that round does not stand
  const strangers = [0x18, 0x19, 0x1a, 0x1b, 0x1c].map((s) => toHex(note(s, [0x11])));
  assert.match(hostingMissStands(missed, { round: RID, notes: strangers }, { roundOf, verify }).why, /0 seats/);
  // a RESULT note is no miss
  assert.match(hostingMissStands(missed, { round: RID, notes: [toHex(note(0x12, [0x11], STALL_STAGE.RESULT))] }, { roundOf, verify }).why, /does not name/);
});
