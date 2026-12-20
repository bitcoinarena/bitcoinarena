// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S OWN ANNOUNCEMENT OUTLIVES A NEWER ADVERTISEMENT (kanban #5970, measured 2026-12-20): each seat's advertisement update for
// protocol 42 (12-18) named its guardian endpoint on a private tunnel name with a new timestamp, while its own address announcement (its
// public name) was dated 12-10 or 12-13. endpointOf takes an announcement only when it is at least as new as the advertisement, so every
// browser got the private name and the round's batches reached no seat. own() kept the old announcement because its endpoint had not
// changed. Now own() signs it again (atMs = now) when the kept one is older than this seat's advertisement in force.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { endpointOf } from '../../arena-protocol/src/address-announcement.js';
import * as addressBook from '../src/address-book.js';

const { createAddressBook } = addressBook;
const ownAdvertMs = (...a) => addressBook.ownAdvertMs(...a);   // a missing export fails its own test, not the file

const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
const secret = new Uint8Array(32).fill(7);
const me = Buffer.from(schnorr.getPublicKey(secret)).toString('hex');
const sign = (d) => schnorr.sign(d, secret);
const DAY = 24 * 3600 * 1000;
const T = 1_800_000_000_000;   // the advertisement in force
const PUBLIC = 'wss://seat7.example.org';
const PRIVATE = 'wss://a-private-tunnel-name.example/guardian-7';

function bookAt(startMs) {
  let clock = startMs;
  const db = new DatabaseSync(':memory:');
  const book = createAddressBook({ db, verify, nowMs: () => clock, isCensusNode: () => true, ownKey: me });
  return { book, setClock: (ms) => { clock = ms; } };
}
const entryAt = (ms) => ({ pubkey: Buffer.from(me, 'hex'), nodeSigned: true, advert: { endpoint: PRIVATE, timestamp: BigInt(ms) } });

test('#5970 a kept own announcement older than the advertisement in force is signed again, and the public endpoint stands', () => {
  const { book, setClock } = bookAt(T - 5 * DAY);
  const old = book.own({ node: me, endpoint: PUBLIC, sign });
  assert.equal(old.atMs, T - 5 * DAY);
  setClock(T + 60_000);
  const entry = entryAt(T);
  const held = { get: (k) => book.map().get(k) };
  assert.equal(endpointOf(entry, held), PRIVATE, 'before: the old announcement does not override the newer advertisement');
  const a = book.own({ node: me, endpoint: PUBLIC, sign, advertMs: T });
  assert.ok(a.atMs >= T, `re-signed at or after the advertisement (${a.atMs} >= ${T})`);
  assert.equal(a.endpoint, PUBLIC);
  assert.equal(book.map().get(me).atMs, a.atMs, 'the new one is held (and so served and pushed)');
  assert.equal(endpointOf(entry, held), PUBLIC);
  assert.equal(book.endpointOf(entry), PUBLIC);
});

test('#5970 an own announcement already newer than the advertisement is kept: no new signature on every call', () => {
  const { book, setClock } = bookAt(T + DAY);
  const first = book.own({ node: me, endpoint: PUBLIC, sign, advertMs: T });
  setClock(T + 2 * DAY);
  const again = book.own({ node: me, endpoint: PUBLIC, sign, advertMs: T });
  assert.deepEqual(again, first, 'the same announcement, not signed again');
  // and once re-signed after an advertisement, the next call keeps it
  const { book: b2, setClock: c2 } = bookAt(T - 5 * DAY);
  b2.own({ node: me, endpoint: PUBLIC, sign });
  c2(T + 1000);
  const re = b2.own({ node: me, endpoint: PUBLIC, sign, advertMs: T });
  c2(T + 600_000);
  assert.deepEqual(b2.own({ node: me, endpoint: PUBLIC, sign, advertMs: T }), re);
  // no advertisement time known: today's behaviour (kept)
  assert.deepEqual(b2.own({ node: me, endpoint: PUBLIC, sign }), re);
  assert.deepEqual(b2.own({ node: me, endpoint: PUBLIC, sign, advertMs: null }), re);
});

test('#5970 an advertisement dated ahead of this seat\'s clock is not chased with a new signature each call', () => {
  const { book, setClock } = bookAt(T - 5 * DAY);
  const old = book.own({ node: me, endpoint: PUBLIC, sign });
  setClock(T - 60_000);   // the advertisement is a minute ahead of this clock
  assert.deepEqual(book.own({ node: me, endpoint: PUBLIC, sign, advertMs: T }), old);
});

test('#5970 ownAdvertMs: the newest timestamp of this node\'s own signed entries; a stranger\'s unsigned bond to its key and other nodes do not count', () => {
  const other = { pubkey: Buffer.alloc(32, 1), advert: { timestamp: BigInt(T + 9 * DAY) } };
  const stranger = { pubkey: Buffer.from(me, 'hex'), nodeSigned: false, advert: { timestamp: BigInt(2 ** 52) } };
  assert.equal(ownAdvertMs([other, stranger, entryAt(T - DAY), entryAt(T)], me), T);
  assert.equal(ownAdvertMs([other], me), null);
  assert.equal(ownAdvertMs(null, me), null);
  assert.equal(ownAdvertMs([{ pubkey: Buffer.from(me, 'hex'), advert: { timestamp: BigInt(T) } }], me.toUpperCase()), T, 'an entry without the mark counts as signed');
});
