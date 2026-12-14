// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4828 (audit wf20 f0-outsider-installer 1, a way around #3059): a stranger with ADDRESS_PENDING_MAX self-made keys (no bond, no
// auth) re-announcing each of them every 20 minutes kept the pending bucket full for good, and every seat refused a newly installed node
// 503, so the owner page's lookup by key never found it. Now a key from a place holding fewer keys takes the place of a key of the place
// holding the most: the new node is found by its key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { createAddressBook, ADDRESS_PENDING_MAX } from '../src/address-book.js';

const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
const keyOf = (seed) => { const secret = new Uint8Array(32); new DataView(secret.buffer).setUint32(0, seed + 1); secret[31] = 9; return { secret, hex: Buffer.from(schnorr.getPublicKey(secret)).toString('hex') }; };
const T0 = 1_800_000_000_000;
const MIN = 60000;

function run(junkSource) {
  let now = T0;
  const book = createAddressBook({ db: new DatabaseSync(':memory:'), verify, nowMs: () => now, isCensusNode: (k) => k === 'aa'.repeat(32) });
  const junk = Array.from({ length: ADDRESS_PENDING_MAX }, (_, i) => keyOf(i));
  const ann = (k, tag) => signAddressAnnouncement({ node: k.hex, endpoint: `https://${tag}.example.com`, atMs: now }, (d) => schnorr.sign(d, k.secret));
  const fresh = keyOf(777777);
  let found = false, refused = 0;
  for (let t = 0; t <= 120; t += 10) {
    now = T0 + t * MIN;
    if (t % 20 === 0) for (let i = 0; i < junk.length; i++) book.take(ann(junk[i], `junk-${i}`), { source: junkSource(i) });   // the stranger's sweep
    const r = book.take(ann(fresh, 'new-node'), { source: '198.51.100.20' });                                                     // the honest node
    if (r.status === 503) refused++;
    if (book.list({ node: fresh.hex }).some((a) => a.node === fresh.hex)) { found = true; break; }
  }
  return { found, refused };
}

test('kanban #4828: a stranger re-announcing ADDRESS_PENDING_MAX junk keys every 20 min from one address does not keep a new node out', () => {
  const r = run(() => '203.0.113.7');
  assert.equal(r.found, true, `the new node is found by its key (refused 503 ${r.refused} times)`);
});

test('kanban #4828: spread over every address of a /24, or over 64 /24s, the junk still does not keep a new node out', () => {
  const a = run((i) => `203.0.113.${i % 250}`);
  assert.equal(a.found, true, `one /24 (refused 503 ${a.refused} times)`);
  const b = run((i) => `10.${i % 64}.0.1`);
  assert.equal(b.found, true, `64 /24s (refused 503 ${b.refused} times)`);
});
