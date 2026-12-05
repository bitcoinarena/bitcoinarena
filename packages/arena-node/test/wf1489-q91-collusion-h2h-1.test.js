// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91 collusion-h2h-1: A SECOND LOCK-SET CERTIFICATE MADE AFTER THE MOVES ARE PUBLIC VOIDS A DECIDED ROUND (a free option on every loss).
//
// Set-up (a draw of 2t - 1 seats, the committee #2585 / #2587 are about; here 3 for 2, threshold 2): honest seats s1, s2 and the attacker's seat x,
// plus the attacker's player E against the honest player A. A sybil entry Y of the attacker is handed so that only s2 saw its stake before the close.
// s1 signs {A, E}, s2 signs {A, E, Y}. x signs {A, E} at once: {A, E} is certified everywhere, the reveals are served (GET /reveals serves the
// certified set's moves from then on), the round is played and decided. x keeps its signature over {A, E, Y} - dated inside the window, since a
// set signature's time is its signer's own word (#2588) - and posts it only after it has read the honest move and E lost, past the set's final
// point (close + window + LOCK_SET_FINAL_AFTER_MS). #2588 refuses a FIRST certificate that late for exactly this reason; a SECOND one is still
// taken, the round becomes "contested", and every lock goes back at once - the loser's too (ruling #2587).
//
// Safe behaviour: past the set's final point a signature first heard then does not make a second certificate that voids a round whose set was
// certified (and whose moves were served) - the loser's lock is not handed back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { LockSetBook } from '../src/lock-set-book.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import * as LS from '../../arena-protocol/src/lock-set.js';

const { lockSetOf, lockSetId, lockSetSignatureId, lockSetViewId, LOCK_SET_WINDOW_MS, LOCK_SET_FINAL_AFTER_MS } = LS;
const CLOSE = 1_900_000_000_000;
const rid = new Uint8Array(randomBytes(32));
const hex = () => toHex(new Uint8Array(randomBytes(32)));
const A = hex(), E = hex(), Y = hex();   // A honest, E the attacker's player, Y the attacker's sybil seen by s2 only
let now = CLOSE + 100;
const seat = (name) => { const secret = new Uint8Array(randomBytes(32)); return { name, secret, pubkey: schnorr.getPublicKey(secret) }; };
const s1 = seat('s1'), s2 = seat('s2'), x = seat('x');
const committee = [s1, s2, x].map((s) => s.pubkey);
// kanban #4224, ruling #4429: the rule is version 40's (2.0); 1.9 keeps the contest (accepted there, release notes)
const contract = { entryCloseMs: BigInt(CLOSE), stakeMsat: 1000n, protocolVersion: 40 };
const books = new Map();
const fetchFn = async (u, o = {}) => {
  const b = books.get(new URL(u).host);
  if (!b) throw new Error('down');
  if (o.method === 'POST') { b.take(rid, JSON.parse(o.body)); return { ok: true, body: null }; }
  const body = JSON.stringify(b.state(rid));
  return { ok: true, text: async () => body, body: null };
};
function bookOf(s, view) {
  const round = { db: new DatabaseSync(':memory:'), signerNodes: () => committee, now: () => now, pubkey: s.pubkey, identity: { secret: s.secret, pubkey: s.pubkey } };
  const peers = ['s1', 's2', 'x'].filter((n) => n !== s.name).map((n) => `http://${n}`);
  const b = new LockSetBook({ round, peersOf: () => peers, roundOf: () => contract, viewOf: () => view, fetchFn });
  books.set(s.name, b);
  return b;
}
const signed = (s, entries, idOf, atMs) => {
  const set = lockSetOf({ roundId: rid, entries }), setId = lockSetId(set);
  return { key: toHex(s.pubkey), atMs, entries: set.entries.map(toHex), sig: toHex(schnorr.sign(idOf({ setId, atMs }), s.secret)) };
};
const tick = () => new Promise((ok) => setTimeout(ok, 20));

test('q91-collusion-h2h-1: a second certificate assembled past the set\'s final point (after the moves were served) does not void the decided round', async () => {
  // x is a quiet peer that answers nothing of its own (its signatures are posted by hand below)
  books.set('x', { take: () => {}, state: () => ({ views: [], signatures: [] }) });
  const b1 = bookOf(s1, [A, E]), b2 = bookOf(s2, [A, E, Y]);
  const xv = signed(x, [A, E, Y], lockSetViewId, CLOSE + 50);
  b1.take(rid, { views: [xv] }); b2.take(rid, { views: [xv] });
  // the view wait and hold pass; each honest seat signs its one set
  now = CLOSE + 2100;
  for (let i = 0; i < 4; i++) { await b1.step(rid); await b2.step(rid); await tick(); }
  // x signs {A, E} at once: {A, E} is certified - the round is played over it
  b1.take(rid, { signatures: [signed(x, [A, E], lockSetSignatureId, CLOSE + 150)] });
  for (let i = 0; i < 4; i++) { await b1.step(rid); await b2.step(rid); await tick(); }
  const c1 = b1.certified(rid), c2 = b2.certified(rid);
  assert.ok(c1 && c2, 'both honest seats hold the certificate over {A, E}');
  assert.deepEqual([...c1.entries].sort(), [A, E].sort());
  assert.deepEqual([...c2.entries].sort(), [A, E].sort());
  assert.equal(b2.conflicted(rid), false, 'no contest while x has not posted its second signature');
  // ... the moves are revealed and served, the round is decided: E lost. Past the set's final point x posts its held-back signature over
  // {A, E, Y}, dated inside the window
  now = CLOSE + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS + 15_000;
  b2.take(rid, { signatures: [signed(x, [A, E, Y], lockSetSignatureId, CLOSE + 160)] });
  for (let i = 0; i < 3; i++) { await b1.step(rid); await b2.step(rid); await tick(); }
  books.set('x', { take: () => {}, state: () => ({ views: [], signatures: [] }) });
  const facts = {};
  for (const [n, b] of [['s1', b1], ['s2', b2]]) {
    facts[n] = { contested: b.conflicted(rid), void: b.voidNow(rid), decideSet: (await b.settle(rid)) ? 'certified' : null, loserLockOut: await b.lockOut(rid, E) };
  }
  console.log('  FACTS (q91-collusion-h2h-1):', JSON.stringify(facts));
  for (const n of ['s1', 's2']) {
    const f = facts[n];
    assert.equal(f.contested, false, `${n}: a second certificate made from a signature first heard ${LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS + 15_000} ms after the close (moves public, round decided) voided the round: ${JSON.stringify(f)}`);
    assert.equal(f.loserLockOut, null, `${n}: the loser's lock is handed back at once after he saw the winner's move: ${f.loserLockOut}`);
  }
});

test('#4224 control: at version 40 a second certificate inside the window still contests the set, and no move is final before it', async () => {
  const rid2 = new Uint8Array(randomBytes(32));
  const c2 = { entryCloseMs: BigInt(CLOSE), stakeMsat: 1000n, protocolVersion: 40 };
  now = CLOSE + 100;
  const db = new DatabaseSync(':memory:');
  const round = { db, signerNodes: () => committee, now: () => now, pubkey: s1.pubkey, identity: { secret: s1.secret, pubkey: s1.pubkey } };
  const b = new LockSetBook({ round, peersOf: () => [], roundOf: () => c2, viewOf: () => [A, E], fetchFn: async () => { throw new Error('down'); } });
  const sig = (s, entries, atMs) => { const set = lockSetOf({ roundId: rid2, entries }), setId = lockSetId(set);
    return { key: toHex(s.pubkey), atMs, entries: set.entries.map(toHex), sig: toHex(schnorr.sign(lockSetSignatureId({ setId, atMs }), s.secret)) }; };
  b.take(rid2, { signatures: [sig(s2, [A, E], CLOSE + 120), sig(x, [A, E], CLOSE + 130)] });
  assert.ok(b.certified(rid2), '{A, E} certified');
  assert.equal(b.setFinal(rid2), false, 'not final before the final point: no move is taken or served');
  // the other two-signature set, as a certificate (a key's second signature is not kept beside its first: it comes as the certificate a peer made)
  const other = [sig(s2, [A, E, Y], CLOSE + 140), sig(x, [A, E, Y], CLOSE + 150)].sort((p, q) => (p.key < q.key ? -1 : 1));
  const cert = LS.encodeLockSetCertificate({ set: lockSetOf({ roundId: rid2, entries: [A, E, Y] }), sigs: other.map((v) => ({ key: fromHex(v.key), atMs: BigInt(v.atMs), sig: fromHex(v.sig) })) });
  b.take(rid2, { certificate: toHex(cert) });
  assert.equal(b.conflicted(rid2), true, 'a second certificate inside the window contests the set (ruling #2587)');
  now = CLOSE + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS + 1;
  assert.equal(b.setFinal(rid2), false, 'a contested set is never final: no move is ever served');
});
