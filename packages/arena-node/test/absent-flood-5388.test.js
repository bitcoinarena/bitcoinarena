// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #5388 (audit wf1489 r41 census 1): POST /absent (presence-book.js keepClaim) took offers for any 32-byte root, and the #4576 bound
// across roots pushed out the oldest rows past OFFERS_MOST (1024) whatever their root. A stranger posting 1100 junk offers under invented
// roots pushed out the posting node's real absent claim for a live round's census root (claimsFor(root) = 0), so absentCensus kept
// answering "not yet". SAFE: an offer for a root a held round names stays; the bound applies to offers for other roots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { presenceBook } from '../src/presence-book.js';

test('a flood of offers under invented roots does not push out the claim for a held round\'s census root', () => {
  const db = openStore();
  const round = { db, get: () => null, now: () => Date.now() };
  const roster = { chainFor: () => null, censusFor: () => ({ ok: false, why: 'none' }) };
  const RID = randomBytes(32), ROOT = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, ?)').run(RID, Buffer.alloc(1), Date.now());
  const book = presenceBook({ round, roster, verify: () => true, closeOfRound: () => null,
    rootOfRound: (rid) => (Buffer.from(rid).equals(RID) ? ROOT : null) });
  const real = { root: ROOT, claims: [{ node: randomBytes(32).toString('hex'), proofs: [] }], certs: {} };
  assert.equal(book.keepClaim(ROOT, real).ok, true);
  const t0 = Date.now();
  for (let i = 0; i < 1100; i++) {
    const root = randomBytes(32).toString('hex');
    book.keepClaim(root, { root, claims: [{ node: randomBytes(32).toString('hex'), proofs: [] }], certs: {} });
  }
  const rows = db.prepare('SELECT COUNT(*) AS n FROM absent_offers').get().n;
  console.log(`1100 junk offers in ${Date.now() - t0} ms; rows held ${rows}; claimsFor(held root) ${book.claimsFor(ROOT).length}`);
  assert.equal(book.claimsFor(ROOT).length, 1, 'the real claim for the held round\'s census root was pushed out by offers for invented roots');
  assert.ok(rows <= 1025, `absent_offers holds ${rows} rows: the bound across invented roots still holds`);
});
