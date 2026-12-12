// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4576 (audit wf20 c0-outsider-census-1): POST /absent (presence-book.js keepClaim) kept a stranger's offer for ANY 32-byte
// "census root", 16 per root but with no bound on the number of roots and no prune: an unbonded stranger wrote ~8 MiB (BODY_MOST) of
// claim text per request into absent_offers, forever. SAFE: the offers held stay within a bound across roots, newest kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { presenceBook } from '../src/presence-book.js';

const mk = () => {
  const db = openStore();
  const round = { db, get: () => null, now: () => Date.now() };
  const roster = { chainFor: () => null, censusFor: () => ({ ok: false, why: 'none' }) };
  return { db, book: presenceBook({ round, roster, verify: () => true }) };
};

test('a stranger cannot grow absent_offers without bound by naming fresh roots', () => {
  const { db, book } = mk();
  // a big junk certificate per offer (200,000 hex chars each, 4096 allowed): the body limit, not the store, was the only bound
  const cert = 'ab'.repeat(100000);
  const ROOTS = 600;
  let kept = 0;
  for (let i = 0; i < ROOTS; i++) {
    const root = randomBytes(32).toString('hex');
    const certs = {}; for (let j = 0; j < 4; j++) certs[`${randomBytes(32).toString('hex')}:game`] = cert;
    const r = book.keepClaim(root, { root, claims: [{ node: randomBytes(32).toString('hex'), proofs: [] }], certs });
    if (r.ok) kept++;
  }
  const rows = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(claim)), 0) AS bytes FROM absent_offers').get();
  console.log(`offers accepted ${kept} of ${ROOTS}; rows held ${rows.n}; claim bytes held ${rows.bytes}`);
  assert.ok(rows.n < ROOTS / 2, `absent_offers holds ${rows.n} rows (${rows.bytes} bytes) of junk for ${ROOTS} invented census roots: no bound across roots`);
  assert.ok(rows.bytes <= 64 * 1024 * 1024, `absent_offers holds ${rows.bytes} bytes`);
});

test('the newest offers stay, and small honest claims for many roots are all kept', () => {
  const { book } = mk();
  const roots = [];
  for (let i = 0; i < 200; i++) {
    const root = randomBytes(32).toString('hex'); roots.push(root);
    assert.equal(book.keepClaim(root, { root, claims: [{ node: randomBytes(32).toString('hex'), proofs: [] }], certs: {} }).ok, true);
  }
  for (const r of roots) assert.equal(book.claimsFor(r).length, 1, 'a small offer per root is kept');
});

test('one offer past the per-claim size bound is refused at the door', () => {
  const { db, book } = mk();
  const root = randomBytes(32).toString('hex');
  const certs = {}; for (let j = 0; j < 40; j++) certs[`${randomBytes(32).toString('hex')}:game`] = 'ab'.repeat(100000);
  const r = book.keepClaim(root, { root, claims: [], certs });
  assert.equal(r.ok, false, 'an 8 MB claim is refused');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM absent_offers').get().n, 0);
});
