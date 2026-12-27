// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S 24 H OF CERTIFICATES IS READ IN SLICES (kanban #6104). The absent of a census this seat posts are read off every seating of the 24 h
// before it: each certificate drawn again and every signature in it checked, once per process. After a restart the first posting did all of it in
// one hold of the event loop - 68 to 191 s on the live seats, which answered nobody meanwhile. Here: a day of rounds with real threshold-signed
// certificates and a book as a restarted seat has it. The loop is given back between slices, the answer is byte for byte the one a book read in
// one go gives, and a certificate read once is not read again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { presenceBook } from '../src/presence-book.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { signSeatingBound, signSeen, seatingId, encodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { absentFrom } from '../../arena-protocol/src/presence.js';

const HOUR = 3600000n, T = 1_800_000_000_000n, W = { fromMs: T - 24n * HOUR, toMs: T };
const nodes = Array.from({ length: 5 }, (_, i) => { const secret = taggedHash('TEST/6104', Uint8Array.of(i)); return { secret, key: toHex(schnorr.getPublicKey(secret)) }; })
  .sort((a, b) => (a.key < b.key ? -1 : 1));
const secretOf = new Map(nodes.map((n) => [n.key, n.secret]));
const drawn = nodes.map((n) => n.key), seated = drawn.slice(0, 3), GONE = drawn[4];
const ROUNDS = 240, SLOTS = 3;
const ridOf = (i) => taggedHash('TEST/6104/round', Uint8Array.of(i >> 8, i & 255));
const closeAt = (i) => T - BigInt(i + 1) * (23n * HOUR / BigInt(ROUNDS));

function certOf(rid, role) {
  const keys = seated.map(fromHex), present = drawn.slice(0, 4);   // the fifth is drawn and never there
  const id = seatingId({ roundId: rid, role, seated: keys });
  const by = (h, sign) => ({ nodePubkey: fromHex(h), signature: sign((d) => schnorr.sign(d, secretOf.get(h))) });
  return encodeSeatingCertificate({ roundId: rid, role, seated: keys,
    signatures: seated.map((h) => by(h, (s) => signSeatingBound({ roundId: rid, role, seated: keys }, s))),
    seen: [{ present, leftOut: [], signatures: seated.map((h) => by(h, (s) => signSeen({ roundId: rid, role, seating: id, present, leftOut: [] }, s))) }] });
}

const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE rounds (round_id BLOB PRIMARY KEY, contract BLOB, state INTEGER, opened_ms INTEGER)');
const closes = new Map();
/** A book over the store as a restarted seat has it: nothing checked yet. `count` counts the signature checks. */
function book(count = { n: 0 }) {
  return presenceBook({
    round: { db, pubkey: fromHex(drawn[0]), get: () => null, now: () => Number(T) },
    roster: { committeeFor: () => ({ ok: true, drawn: drawn.map((k) => ({ pubkey: fromHex(k) })) }) },
    verify: (sig, msg, key) => { count.n++; try { return schnorr.verify(sig, msg, key); } catch { return false; } },
    closeOfRound: (rid) => closes.get(toHex(rid)) ?? null, slotsOfRound: () => SLOTS,
  });
}
{
  book();   // its tables
  const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)');
  const cert = db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)');
  for (let i = 0; i < ROUNDS; i++) {
    const rid = ridOf(i); closes.set(toHex(rid), closeAt(i));
    put.run(rid, new Uint8Array(1), Number(closeAt(i)) - 3600000);
    cert.run(rid, 'game', certOf(rid, 'game'));
  }
}
/** The longest the event loop was held while `fn` ran, ms. */
async function longestHold(fn) {
  let last = performance.now(), most = 0, on = true;
  const look = () => { const now = performance.now(); most = Math.max(most, now - last); last = now; if (on) setImmediate(look); };
  setImmediate(look);
  await new Promise((r) => setImmediate(r)); most = 0; last = performance.now();
  const out = await fn();
  await new Promise((r) => setImmediate(r)); on = false;
  return { out, most };
}

test('the 24 h of certificates are read in slices: the loop is given back, and the claim is the one a read in one go gives (kanban #6104)', async () => {
  // the reference: every seating read in one synchronous go, as the claim was made before
  const ref = book();
  const t0 = performance.now();
  const seatings = ref.seatingsIn(W);
  const inOneGo = performance.now() - t0;
  assert.equal(seatings.length, ROUNDS);

  const count = { n: 0 }, cold = book(count);
  const { out, most } = await longestHold(() => cold.absentForPosting({ census: drawn, w: W }));
  console.log(`  24 h of ${ROUNDS} certificates: ${inOneGo.toFixed(0)} ms in one go; read for a posting, longest hold ${most.toFixed(0)} ms, ${count.n} signature checks`);
  assert.ok(count.n > 0);
  assert.ok(most < Math.max(50, inOneGo / 10), `the loop was held ${most.toFixed(0)} ms at a stretch, the whole read is ${inOneGo.toFixed(0)} ms`);

  // byte for byte the same seatings, and the claim over them
  const plain = (x) => JSON.stringify(x, (k, v) => (typeof v === 'bigint' ? String(v) : v));
  assert.equal(plain(cold.seatingsIn(W)), plain(seatings));
  const want = absentFrom({ seatings, census: drawn, window: W, seen: new Set(), dutyOf: ref.dutyOf });
  assert.equal(plain(out.claims), plain(want));

  // and nothing is checked twice
  const before = count.n;
  const again = await longestHold(() => cold.absentForPosting({ census: drawn, w: W }));
  assert.equal(count.n, before);
  assert.equal(plain(again.out), plain(out));
});

test('a kept census read back from its text is the one the reviver gives, its equal bytes shared as before (kanban #6104)', async () => {
  const { censusFromText, censusReplacer, censusReviver } = await import('../src/roster.js');
  const census = { ok: true, root: new Uint8Array(32).fill(7), entries: [{ pubkey: new Uint8Array(32).fill(9), bondSats: 50000n, advert: { roles: ['game'], games: [new Uint8Array(32).fill(9), null], empty: {}, u8: 'text', n: 1 } }],
    excluded: [], why: null, nested: { u8: { u8: '01' } }, one: { big: 5 }, hosting: { root: 'ab' } };
  const text = JSON.stringify(census, censusReplacer), got = censusFromText(text), want = JSON.parse(text, censusReviver);
  assert.deepEqual(got, want);
  assert.equal(JSON.stringify(got, censusReplacer), JSON.stringify(want, censusReplacer));
  assert.equal(got.entries[0].pubkey, got.entries[0].advert.games[0]);
});
