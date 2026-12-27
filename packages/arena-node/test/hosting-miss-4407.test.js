// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A HOSTER THAT FAILS IN A ROUND, AT A SEAT (§25B.6 last bullet, kanban #4407): the seat's probes of its round's hoster ranks 1-3 are kept; once the
// entry window has closed it signs one HOSTING note listing the ranks that missed two probes (rounds of protocol 41 only, never itself); the notes
// of the other seats are taken as stall notes; five seats naming a node at a round of a test day make the day's miss that the hosting bundle carries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { stallBook } from '../src/stall-book.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { STALL_STAGE, signStallNote, verifyStallNote } from '../../arena-protocol/src/stall.js';
import { hostingMissStands, checkHostingBundle, buildHostingBundle, hostingRoot, HOSTING_MISS_NOTES_MOST } from '../../arena-protocol/src/hosting-standing.js';
import { contractFor } from './window-fixture.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secretOf = (i) => new Uint8Array(32).fill(i);
const keyOf = (i) => schnorr.getPublicKey(secretOf(i));
const hexOf = (i) => toHex(keyOf(i));
const SEATS = [0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27], ME = 0x21;

function seatFor(version) {
  const c = { ...contractFor(SEATS.map(keyOf), 0n, ['wss://r.example']), protocolVersion: version };
  const rid = roundId(c);
  const round = { db: openStore(), pubkey: keyOf(ME), get: () => ({ contract: encodeRoundContract(c) }), signerNodes: () => SEATS.map(keyOf) };
  const presence = { drawOf: () => ({ drawn: SEATS.map(hexOf) }), heldCert: () => null };
  return { c, rid, round, book: stallBook({ round, presence, verify, sign: (d) => schnorr.sign(d, secretOf(ME)) }) };
}

test('#4407 a seat lists the ranks that missed two of its probes in one HOSTING note, once the entry window has closed; 41 only', () => {
  const { c, rid, book } = seatFor(41);
  const close = Number(c.entryCloseMs), t = close - 120000;
  book.probed(rid, hexOf(0x22), false, t); book.probed(rid, hexOf(0x22), false, t + 60000);   // two misses: listed
  book.probed(rid, hexOf(0x23), true, t); book.probed(rid, hexOf(0x23), false, t + 60000);    // one miss of two: not listed
  book.probed(rid, hexOf(ME), false, t); book.probed(rid, hexOf(ME), false, t + 60000);        // itself: never
  assert.deepEqual({ ...book.probesOf(rid, hexOf(0x22)) }, { tries: 2, misses: 2, last_ms: t + 60000 });
  assert.deepEqual(book.noteRound(rid, c, close - 1), [], 'nothing before the window closed');
  const made = book.noteRound(rid, c, close + 61000);
  const hosting = made.map((b) => verifyStallNote(b, { verify }).note).filter((n) => n.stage === STALL_STAGE.HOSTING);
  assert.equal(hosting.length, 1);
  assert.deepEqual(hosting[0].silent, [hexOf(0x22)]);
  assert.equal(hosting[0].signer, hexOf(ME));
  assert.deepEqual(book.noteRound(rid, c, close + 120000).filter((b) => verifyStallNote(b, { verify }).note.stage === STALL_STAGE.HOSTING), [], 'once');
  // a round of 40: the hosting rule does not run there
  const old = seatFor(40);
  old.book.probed(old.rid, hexOf(0x22), false, t); old.book.probed(old.rid, hexOf(0x22), false, t + 60000);
  assert.equal(old.book.noteRound(old.rid, old.c, close + 61000).length, 0);
});

test('#4407 five seats\' HOSTING notes of a round make the day\'s miss; four do not; the miss stands at a seat that holds the round', () => {
  const { c, rid, book } = seatFor(41);
  const day = Math.floor(Number(c.entryCloseMs) / 86400000);
  const noteBy = (s) => signStallNote({ roundId: rid, stage: STALL_STAGE.HOSTING, silent: [keyOf(0x22)] }, keyOf(s), (d) => schnorr.sign(d, secretOf(s)));
  for (const s of [0x23, 0x24, 0x25, 0x26]) assert.equal(book.take(noteBy(s)).ok, true);
  assert.deepEqual(book.missesOfDay(day), [], 'four seats are not enough');
  assert.equal(book.take(noteBy(0x27)).ok, true);
  const got = book.missesOfDay(day);
  assert.equal(got.length, 1); assert.equal(got[0].node, hexOf(0x22)); assert.equal(got[0].notes.length, 5);
  assert.deepEqual(book.missesOfDay(day + 1), [], 'a round of another day');
  const st = hostingMissStands(got[0].node, got[0], { roundOf: (r) => book.missRoundOf(r), verify });
  assert.equal(st.ok, true, st.why); assert.equal(st.day, day);
  // a note by a node not drawn for the round is not taken
  assert.match(book.take(signStallNote({ roundId: rid, stage: STALL_STAGE.HOSTING, silent: [keyOf(0x22)] }, keyOf(0x30), (d) => schnorr.sign(d, secretOf(0x30)))).why, /not drawn/);
});

test('#6473 a miss carries at most one note a seat, checked before any signature; a bundle with more than that is its sender\'s fault', () => {
  const rid = new Uint8Array(32).fill(0x99), round = toHex(rid);
  const note = toHex(signStallNote({ roundId: rid, stage: STALL_STAGE.HOSTING, silent: [keyOf(0x22)] }, keyOf(0x23), (d) => schnorr.sign(d, secretOf(0x23))));
  let checks = 0;
  const counting = (s, m, k) => { checks++; return verify(s, m, k); };
  const roundOf = () => ({ seats: SEATS.map(hexOf), day: 7 });
  const st = hostingMissStands(hexOf(0x22), { round, notes: Array(SEATS.length + 1).fill(note) }, { roundOf, verify: counting });
  assert.equal(st.ok, false); assert.match(st.why, /8 notes, the round has 7 seats/); assert.equal(checks, 0);
  // the bundle's own bound, at a checker that holds no such round: a padded miss, a miss of a node with standing, and padded proofs of a node without
  const NID = new Uint8Array(32).fill(1), entries = SEATS.slice(0, 3).map((i) => ({ pubkey: keyOf(i), txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 100000n }));
  const bundle = buildHostingBundle({ networkId: NID, day: 7, anchor: 812, entries, held: [] });
  const without = bundle.noStanding[0], miss = (n) => ({ round, notes: Array(n).fill(note) });
  const check = (b) => checkHostingBundle(b, { networkId: NID, root: bundle.root, entries, verify: counting });
  assert.equal(check(bundle).ok, true, check(bundle).why);
  assert.equal(check({ ...bundle, misses: { [without]: miss(5) } }).ok, true, 'a miss of the honest size');
  for (const bad of [{ misses: { [without]: miss(HOSTING_MISS_NOTES_MOST + 1) } }, { misses: { ['ab'.repeat(32)]: miss(1) } }, { misses: { [without]: { round, notes: ['00'.repeat(3000)] } } },
    { proofs: { [without]: ['00'.repeat(3000)] } }]) {
    const c = check({ ...bundle, ...bad });
    assert.equal(c.ok, false); assert.equal(c.peer, true, c.why);
  }
  assert.equal(checks, 0, 'no signature was checked for any of them');
  assert.equal(bundle.root, toHex(hostingRoot({ day: 7, anchor: 812, noStanding: bundle.noStanding })));
});
