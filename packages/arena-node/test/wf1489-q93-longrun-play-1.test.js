// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q93 (long-running state, play path): Verifier.carried - the report of every close's receipt carry, by
// `round:entry` (verify.js carryReceipts) - is set for every run a seat ever closes or retries and is never deleted, pruned or
// capped. The transcript prune drops the run's rows from the DB after its claim window; the in-memory report stays for the
// life of the daemon. Days of uptime with every run a seat closes add one report each (one string per peer that was down or
// answered non-200, refused/ignored lines, refusedMarks), so the seat's heap only grows until a restart.
// Safe: what the verifier keeps per run in memory is bounded (a cap, or let go with the run).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Verifier } from '../src/verify.js';

test('#1489-q93-longrun-play-1: the verifier\'s per-run carry reports are bounded over a long uptime', async () => {
  const round = {
    signerNodes: () => [],
    markOfEntry: () => 'entry',
    takeReceipt: () => 'held',
    onTimeFirstMark: () => null,
    now: () => Date.now(),
  };
  // one dead peer, as a seat always has some: each report carries its "down" line
  const v = new Verifier(round, { pool: {}, peers: ['http://127.0.0.1:9'] });
  const RUNS = 6000;
  for (let i = 0; i < RUNS; i++) {
    await v.carryReceipts(new Uint8Array(randomBytes(32)), new Uint8Array(randomBytes(32)));
  }
  const facts = { runsClosed: RUNS, carriedKept: v.carried.size };
  console.log('  FACTS:', JSON.stringify(facts));
  assert.ok(v.carried.size <= 4096, `the verifier still holds ${v.carried.size} carry reports in memory after ${RUNS} closed runs - nothing ever lets one go`);
});
