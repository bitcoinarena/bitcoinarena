// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT settle a10-1-1 (P5): GET /donations?key= is a public door. Its answer is kept per key (round.js donationsFor, kanban #576)
// so a read does not decode every row's stored entry again - but
//  (1) any `since` > 0 skips the kept list: each stranger read of a key with many rows (a federation's reserve key, a network
//      donation recipient) prepares and decodes the stored entry of every row again, up to 5000 a request, on the seat's loop;
//  (2) the kept lists are one per key asked, with no bound: every made-up 66-hex key a stranger asks adds an entry that stays
//      until the next donation row is written.
// The safe behaviour asserted: a repeated read of the same key costs no per-row entry decode, whatever `since` says, and a
// stranger's unknown keys do not grow the seat's memory without bound.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { b32 } from './window-fixture.js';
import { joinedWithLock, CLAIM } from './lock-fixture.js';

const ROWS = 5000;
const KEY = `02${'ab'.repeat(32)}`;   // a recipient with many rows (a reserve key: no read receipt ever deletes them)

async function seatWithRows() {
  const s = await joinedWithLock({ claimKeyFor: () => CLAIM });
  const rows = [];
  for (let i = 0; i < ROWS; i++) {
    const txid = new Uint8Array(32); txid[0] = 0x5e; txid[28] = (i >>> 24) & 255; txid[29] = (i >>> 16) & 255; txid[30] = (i >>> 8) & 255; txid[31] = i & 255;
    rows.push({ outpoint: { txid, outIdx: 0n }, entryId: s.eid, roundId: s.entry.roundId, federationId: b32(0xfe),
      recipientPk: Buffer.from(KEY, 'hex'), amountMsat: 1000n, contractId: `c${i}`, senderOnContract: true });
  }
  s.d.round.putDonationOutputs(rows);
  // count the stored-entry reads the door makes (one prepare + one decode of the entry per row)
  let reads = 0;
  const entry = s.d.round.entry.bind(s.d.round);
  s.d.round.entry = (id) => { reads++; return entry(id); };
  return { s, reads: () => reads, reset: () => { reads = 0; } };
}

test('a repeated stranger read of a key with 5000 rows decodes no stored entry again, with ?since= as without it', async () => {
  const { s, reads, reset } = await seatWithRows();
  const get = async (q) => { const r = await fetch(`http://127.0.0.1:${s.d.port}/donations?key=${KEY}${q}`); assert.equal(r.status, 200); return (await r.json()).donations.length; };
  try {
    assert.equal(await get(''), ROWS);
    reset();
    assert.equal(await get(''), ROWS);
    const keptReads = reads();
    // the same list, asked with a since before every row
    reset();
    const t0 = performance.now();
    for (let i = 0; i < 5; i++) assert.equal(await get(`&since=${1 + i}`), ROWS);
    const ms = performance.now() - t0;
    const sinceReads = reads();
    console.log(`kept read: ${keptReads} entry reads; 5 reads with since=: ${sinceReads} entry reads, ${ms.toFixed(0)} ms`);
    assert.equal(keptReads, 0, 'the kept list decodes no entry');
    assert.ok(sinceReads <= ROWS / 10,
      `5 stranger reads with ?since= re-read the stored entry of every row: ${sinceReads} entry reads (${ms.toFixed(0)} ms on the seat's loop), the kept list 0`);
  } finally { await s.close(); }
});

test('a stranger\'s made-up recipient keys do not each stay kept in the seat\'s memory', async () => {
  const s = await joinedWithLock({ claimKeyFor: () => CLAIM });
  try {
    const N = 6000;
    const ask = async (k) => { const r = await fetch(`http://127.0.0.1:${s.d.port}/donations?key=${k}`); assert.equal(r.status, 200); await r.arrayBuffer(); };
    for (let i = 0; i < N; i += 50) await Promise.all(Array.from({ length: 50 }, () => ask(`03${randomBytes(32).toString('hex')}`)));
    const kept = s.d.round._donationKept ? s.d.round._donationKept.size : 0;
    console.log(`${N} made-up keys asked: ${kept} lists kept`);
    assert.ok(kept <= 4096, `${N} made-up keys asked once each, and the seat keeps ${kept} lists, one per key, until the next donation row`);
  } finally { await s.close(); }
});
