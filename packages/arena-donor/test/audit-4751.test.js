// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4751 (wf20 d1-longrun-donate-1): ONE seat lists fresh made-up outpoints under the dev's key on every pass (a real federation id, any amount).
// The wallet answers stored_before null for any outpoint it holds no contract at, so redeemAll calls each one "spent" (final), and
// settleRead has already written it to the dev's PERMANENT record (donations.jsonl, "never rewritten") and adds it to `done` (state.json).
// #2133/#2195 cap a pass at 200 rows, but nothing caps the passes: over days of uptime (a pass every 300 s) the permanent record and the
// done set grow by ~200 forged donations a pass, ~57,600 a day, each read whole several times a pass, and the dev's income record names
// money nobody paid. Safe: a donation only one seat lists and the federation never held is not written to the permanent record.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gatherDonations, settleRead, readRecord } from '../src/donor.js';

test('one seat\'s made-up donations do not pile up in the dev\'s permanent record pass after pass', async () => {
  const F = 'fe'.repeat(32);
  const key = { recipientPkHex: '02' + '11'.repeat(32), secretHex: '22'.repeat(32) };
  const dir = mkdtempSync(join(tmpdir(), 'wf20-d1-'));
  const path = join(dir, 'donations.jsonl');
  const done = new Set();
  const PASSES = 10;
  let pass = 0;
  const fetcher = async (u, opts) => {
    u = String(u);
    if (u.includes('coingecko')) return new Response(JSON.stringify({ prices: [[Date.now(), 100000]] }), { status: 200 });
    if (opts && opts.method === 'POST') return new Response('ok', { status: 200 });
    if (u.startsWith('https://evil.example')) {
      const rows = Array.from({ length: 500 }, (_, i) => ({ outpoint: `${(pass * 1000 + i).toString(16).padStart(64, 'a')}:0`, federationId: F,
        amountMsat: '50000000', verifiedMs: Date.now(), roundId: '00'.repeat(32), entryId: '00'.repeat(32) }));
      return new Response(JSON.stringify({ donations: rows }), { status: 200 });
    }
    return new Response(JSON.stringify({ donations: [] }), { status: 200 });
  };
  const seats = ['https://evil.example', 'https://honest1.example', 'https://honest2.example'];
  // the federation holds no contract at any of these outpoints: stored_before null, as the lock client answers
  const client = { refund: async () => JSON.stringify({ accepted: false, stored_before: null }) };
  for (pass = 0; pass < PASSES; pass++) {
    const got = await gatherDonations({ recipientPkHex: key.recipientPkHex, seats, fetcher });
    const r = await settleRead({ path, donations: got.byFederation.get(F) || [], client, key, seats, fetcher, done });
    for (const d of [...r.redeemed, ...r.spent]) done.add(d.outpoint);
  }
  const rec = readRecord(path);
  const forgedMsat = rec.reduce((t, x) => t + BigInt(x.amountMsat), 0n);
  assert.equal(rec.length, 0, `after ${PASSES} passes the dev's permanent record holds ${rec.length} donations (${forgedMsat} msat) that only one seat listed and no federation held; done holds ${done.size}`);
});

test('kanban #4751: a donation only one seat lists is still redeemed and recorded once the federation accepts it', async () => {
  const F = 'fe'.repeat(32);
  const key = { recipientPkHex: '02' + '11'.repeat(32), secretHex: '22'.repeat(32) };
  const path = join(mkdtempSync(join(tmpdir(), 'audit-4751-')), 'donations.jsonl');
  const row = { outpoint: `${'ab'.repeat(32)}:1`, federationId: F, amountMsat: '1334', verifiedMs: 10, roundId: '00'.repeat(32), entryId: '00'.repeat(32) };
  const receipts = [];
  const fetcher = async (u, opts) => {
    u = String(u);
    if (u.includes('coingecko')) return new Response(JSON.stringify({ prices: [[10, 100000]] }), { status: 200 });
    if (opts && opts.method === 'POST') { receipts.push(JSON.parse(opts.body).outpoints); return new Response('ok', { status: 200 }); }
    return new Response(JSON.stringify({ donations: u.startsWith('https://s1') ? [row] : [] }), { status: 200 });
  };
  const seats = ['https://s1.example', 'https://s2.example', 'https://s3.example'];
  const got = await gatherDonations({ recipientPkHex: key.recipientPkHex, seats, fetcher });
  const client = { refund: async () => JSON.stringify({ accepted: true, txid: 'cd' }) };
  const r = await settleRead({ path, donations: got.byFederation.get(F) || [], client, key, seats, fetcher });
  assert.equal(r.redeemed.length, 1);
  assert.deepEqual(readRecord(path).map((x) => x.outpoint), [row.outpoint]);
  assert.deepEqual(receipts, [[row.outpoint], [row.outpoint], [row.outpoint]]);
  // already in the record from an earlier pass (redeemed, then the process stopped): no contract left means spent, as before
  const again = await settleRead({ path, donations: got.byFederation.get(F) || [], client: { refund: async () => JSON.stringify({ accepted: false, stored_before: null }) }, key, seats, fetcher });
  assert.deepEqual(again.spent.map((d) => d.outpoint), [row.outpoint]);
});
