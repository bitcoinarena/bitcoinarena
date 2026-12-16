// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4691 (kanban #4691, from wf20-d1-reorg-hosting-1): hosting-book.js keeps the first anchor census it reads for a day (censusOfDay, drawnOf) for good, with no block hash
// in its key: once a reorg replaces the anchor block (same height, another block: a bond in or out of the census), main.js anchorCensus answers
// the new census (chainCensusKept is keyed by the block hash), the prober loop draws from it, but the seat's take() still draws from the old one
// and refuses every attest of a prober that is drawn only on the chain the network follows. That prober's passes never reach the seat or the
// duty node's bundle (held(day)): an honest node loses the passes it earned that day.
// Safe behaviour: the drawn-prober filter follows the anchor census the seat reads now, not a census of a block the chain left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { hostingDayOf, drawHostingProbers, signHostingAttest } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook } from '../src/hosting-book.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const key = () => { const sk = randomBytes(32); return { sk, pk: schnorr.getPublicKey(sk) }; };
const entry = (k) => ({ pubkey: k.pk, txid: randomBytes(32), vout: 0, bondSats: 100000n });
const settle = () => new Promise((r) => setTimeout(r, 20));

test('audit-4691: after a reorg of the anchor block, a prober drawn on the followed chain is not refused by a seat', async () => {
  const t0 = Date.now(), day = hostingDayOf(t0);
  let now = t0;
  const nidHex = '00'.repeat(32);
  const subject = key();
  const old = Array.from({ length: 9 }, key);           // the probers of the anchor block the chain later left
  const y = key();                                      // a bond confirmed in the block that replaced it
  const censusA = [entry(subject), ...old.map(entry)];
  const censusB = [entry(subject), ...old.slice(1).map(entry), entry(y)];
  let census = censusA;
  const book = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: nidHex, verify, nowMs: () => now,
    anchorCensus: async () => ({ ok: true, anchor: 120000, subjects: census, probers: census }) });
  const attest = (p) => signHostingAttest({ node: subject.pk, day, prober: p.pk, passed: true, at: BigInt(t0) }, (d) => schnorr.sign(d, p.sk));
  // the seat reads the anchor census once (first attest of the day), on the branch that is later taken back
  assert.equal(book.take(attest(old[1])).ok, true);
  await settle();
  // reorg: the anchor height's block is another one; every census read now answers B
  census = censusB;
  now = t0 + 61000;   // the census is read again at most every CENSUS_RECHECK_MS (60 s)
  const drawnNow = drawHostingProbers({ networkId: fromHex(nidHex), day, subject: subject.pk, entries: censusB });
  assert.ok(drawnNow.includes(toHex(y.pk)), 'y is a drawn prober of the subject on the followed chain');
  const t1 = book.take(attest(y));
  await settle();
  const t2 = book.take(attest(y));
  assert.equal(t1.ok || t2.ok, true, `the drawn prober's pass is refused after the reorg: ${t2.why}`);
});

test('audit-4691: the anchor census is not read again on every attest (at most once per CENSUS_RECHECK_MS)', async () => {
  const now = Date.now(), day = hostingDayOf(now);
  const subject = key(), p = key();
  let reads = 0;
  const census = [entry(subject), entry(p)];
  const book = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: '00'.repeat(32), verify, nowMs: () => now,
    anchorCensus: async () => { reads++; return { ok: true, anchor: 120000, subjects: census, probers: census }; } });
  const stranger = key();
  const a = signHostingAttest({ node: subject.pk, day, prober: stranger.pk, passed: true, at: BigInt(now) }, (d) => schnorr.sign(d, stranger.sk));
  book.take(a); await settle();
  for (let i = 0; i < 50; i++) book.take(a);
  await settle();
  assert.equal(reads, 1);
});
