// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r100 census-3 (find-only): POST /hosting/attest takes any HOSTING_ATTEST signed by the key it names - any key, drawn prober or not,
// census key or not - one row per (node, day, prober, at), no limit per prober or in all. held(day, node) reads LIMIT 4096 rows in index order
// (node, day, prober, at). A stranger signs 4096 "failed" attests about a victim node under one key whose hex sorts first ("00..."), with 4096
// times: the victim's 5 real passes from its drawn probers fall past the limit. seenPasses (the check that refuses a root which names a node
// without standing that this seat holds 5 passes of) and GET /hosting/attests read none of them, and the duty node's bundleFor (held(day),
// LIMIT 65536) is grown the same way. Safe: attests of keys that are not the node's drawn probers do not crowd out the drawn probers' word.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { signHostingAttest, hostingDayOf } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook, ATTESTS_PER_POST } from '../src/hosting-book.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };

test('r100-census-3: a stranger\'s 4096 attests under one key do not hide a node\'s 5 passes from its drawn probers', () => {
  const now = Date.now(), day = hostingDayOf(now);
  const book = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: '00'.repeat(32), verify, anchorCensus: async () => ({ ok: false }), nowMs: () => now });
  const victim = toHex(schnorr.getPublicKey(randomBytes(32)));
  // five drawn probers pass the victim (their keys random; for the test, all of them sort after "00")
  const probers = [];
  while (probers.length < 5) { const sk = randomBytes(32), pk = toHex(schnorr.getPublicKey(sk)); if (pk.startsWith('00')) continue; probers.push({ sk, pk }); }
  for (const p of probers) {
    const t = book.takeLines(toHex(signHostingAttest({ node: victim, day, prober: p.pk, passed: true, at: now }, (d) => schnorr.sign(d, p.sk))));
    assert.equal(t.took, 1);
  }
  assert.equal(book.seenPasses(victim, day, probers.map((p) => p.pk)), 5, 'the five passes are seen before');
  // the stranger: one key whose x-only hex starts "00" (about 256 tries), 4096 attests with distinct times, posted in ATTESTS_PER_POST lines
  let esk, epk;
  do { esk = randomBytes(32); epk = toHex(schnorr.getPublicKey(esk)); } while (!epk.startsWith('00'));
  let lines = [];
  for (let i = 0; i < 4096; i++) {
    lines.push(toHex(signHostingAttest({ node: victim, day, prober: epk, passed: false, at: now - 1 - i }, (d) => schnorr.sign(d, esk))));
    if (lines.length === ATTESTS_PER_POST) { book.takeLines(lines.join('\n')); lines = []; }
  }
  if (lines.length) book.takeLines(lines.join('\n'));
  const seen = book.seenPasses(victim, day, probers.map((p) => p.pk));
  const listed = book.held(day, victim).filter((x) => probers.some((p) => p.pk === x.attest.prober)).length;
  assert.deepEqual({ seen, listed }, { seen: 5, listed: 5 }, 'a stranger\'s rows crowd the drawn probers\' passes out of what the seat reads');
});
