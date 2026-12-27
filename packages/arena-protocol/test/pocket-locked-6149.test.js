// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A PLAYER LOCKED IN A ROUND, AS ITS SEATS SIGN IT (spec ruling 19517 on kanban #6149): which signatures make a statement, and for what alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, taggedHash } from '../src/hash.js';
import { POCKET_LOCKED_TAG, pocketLockedDigest, pocketLockedStands, pocketTicketId, pocketTicketStands } from '../src/pocket.js';

const SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; });
const b = (n) => new Uint8Array(32).fill(n);
const about = { networkId: b(0x10), round: b(0x20), player: b(0x30) };
const said = (amountMsat, seats, o = about) => ({ amountMsat, sigs: seats.map((i) => ({ seat: SEATS[i].hex, sig: toHex(schnorr.sign(pocketLockedDigest({ ...o, amountMsat }), SEATS[i].sk)) })) });
const stands = (locked, o = {}) => pocketLockedStands(locked, { ...about, hoster: b(0x40), seats: SEATS.map((s) => s.pk), need: 5, verify: (s, m, k) => schnorr.verify(s, m, k), ...o });

test('five seats over one amount are a statement, 0 too; four are not, nor one seat five times, nor two amounts together', () => {
  assert.deepEqual([stands(said('20000', [0, 1, 2, 3, 4])).amountMsat, stands(said('0', [2, 3, 4, 5, 6])).amountMsat], ['20000', '0']);
  assert.equal(stands(said('20000', [0, 1, 2, 3, 4, 5, 6])).sigs.length, 5, 'no more signatures travel than are needed');
  assert.equal(stands(said('20000', [0, 1, 2, 3])).ok, false);
  assert.equal(stands(said('20000', [0, 0, 0, 0, 0])).ok, false);
  assert.equal(stands({ amountMsat: '20000', sigs: [...said('20000', [0, 1, 2, 3]).sigs, ...said('0', [4, 5, 6]).sigs] }).ok, false);
});

test('the hoster signs nothing about its own player\'s lock, also where it sat on the round', () => {
  assert.equal(stands(said('20000', [0, 1, 2, 3, 4]), { hoster: SEATS[0].pk }).ok, false);
  assert.equal(stands(said('20000', [0, 1, 2, 3, 4, 5]), { hoster: SEATS[0].pk }).ok, true);
});

test('a statement holds for its network, round, player and amount alone', () => {
  const good = said('20000', [0, 1, 2, 3, 4]);
  for (const name of ['networkId', 'round', 'player']) assert.equal(stands(good, { [name]: b(0x77) }).ok, false, name);
  assert.equal(stands({ ...good, amountMsat: '20001' }).ok, false);
  for (const amountMsat of ['', '-1', '1.5', '020000', '0x10', 'x', null, undefined, '99999999999999999999']) assert.equal(stands({ ...good, amountMsat }).ok, false, String(amountMsat));
  assert.equal(stands(null).ok, false);
});

test('no ticket signature reads as a statement, and no statement as a ticket signature', () => {
  const ticket = { networkId: about.networkId, hoster: b(0x40), round: about.round, player: about.player, claimKey: b(0x50), amountMsat: 20000n, issuedMs: 1n, expiryMs: 2n };
  const id = pocketTicketId(ticket);
  assert.equal(stands({ amountMsat: '20000', sigs: SEATS.map((s) => ({ seat: s.hex, sig: toHex(schnorr.sign(id, s.sk)) })) }).ok, false);
  const verify = (s, m, k) => schnorr.verify(s, m, k), seats = SEATS.map((s) => s.hex);
  assert.equal(pocketTicketStands(ticket, SEATS.map((s) => ({ seat: s.hex, sig: toHex(schnorr.sign(id, s.sk)) })), { seats, need: 5, verify }).ok, true);
  assert.equal(pocketTicketStands(ticket, said('20000', [0, 1, 2, 3, 4]).sigs, { seats, need: 5, verify }).ok, false);
  // the digest is the one the tag names over the four fields, in this order
  assert.equal(toHex(pocketLockedDigest({ ...about, amountMsat: 1 })), toHex(taggedHash('ARENA/v1/PocketLocked', Uint8Array.from([...b(0x10), ...b(0x20), ...b(0x30), 0, 0, 0, 0, 0, 0, 0, 1]))));
  assert.equal(POCKET_LOCKED_TAG, 'ARENA/v1/PocketLocked');
});
