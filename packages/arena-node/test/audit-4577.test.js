// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4577 (wf20-d0-reorg-hosting-1): a seat that read a day's anchor census on a branch the chain then left (the anchor block taken back by a reorg,
// main.js anchorCensus takes the first tip whose median time passes the mark, at 0 confirmations) refuses the honest hosting root for good:
// judge() caches { refused } as "the root's own fault" and verdict() never asks again, even once the anchor census answers the chain's anchor.
// Safe behaviour: a refusal that rests on this seat's own anchor reading is judged again once that reading changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { hostingDayOf } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook } from '../src/hosting-book.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };

test('audit-4577 (wf20-d0-reorg-hosting-1): an anchor read before a reorg does not refuse the honest hosting root for good', async () => {
  const now = Date.now(), day = hostingDayOf(now) - 1;
  const node = schnorr.getPublicKey(randomBytes(32));
  const entries = [{ pubkey: node, txid: randomBytes(32), vout: 0, bondSats: 100000n }];
  const ANCHOR = 120000;   // the anchor on the chain every seat now follows
  // the honest duty node's bundle: built on the chain's anchor
  const honest = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: '00'.repeat(32), verify, nowMs: () => now,
    anchorCensus: async () => ({ ok: true, anchor: ANCHOR, subjects: entries, probers: entries }) });
  const built = await honest.bundleFor(day);
  assert.equal(built.ok, true, built.why);
  const root = built.bundle.root;
  // the lagging seat: its first read of the day's anchor was the tip block that a 1-block reorg took back (the anchor moved one block up)
  let anchorSeen = ANCHOR - 1;
  const seat = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: '00'.repeat(32), verify, nowMs: () => now,
    anchorCensus: async () => ({ ok: true, anchor: anchorSeen, subjects: entries, probers: entries }),
    fetchBundle: async (r, take) => { const b = honest.bundleBody(r); if (b) await take(b); return b; } });
  await seat.ensure(root);
  const before = seat.verdict(root);
  // the chain settles: this seat now reads the same anchor as everybody
  anchorSeen = ANCHOR;
  await seat.ensure(root);
  const after = seat.verdict(root);
  assert.equal(!!after.ok, true, `the honest root stays refused after the reorg: before=${JSON.stringify(before.why)} after=${JSON.stringify(after.why)}`);
});
