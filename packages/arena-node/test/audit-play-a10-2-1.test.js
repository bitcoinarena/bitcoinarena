// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
//
// audit play a10-2-1 (P5, regression from the #3862 fix): Round#takeReceipt's foreign path now asks
// `SELECT 1 FROM signer_nodes WHERE pubkey = ? LIMIT 1` before the schnorr verify. signer_nodes' only key is
// PRIMARY KEY (round_id, pubkey), so a lookup by pubkey alone cannot use it: SQLite scans the whole table - one row per
// held round per committee member (1.8 M rows on a live seat, #468). A stranger's TYPE_CHECKPOINT_RECEIPT frame on /play
// naming a random checkpoint id and a random key (no valid signature needed: the scan runs first) is refused only after
// that full scan, on the seat's one thread, and the same frame can be sent again and again.
// Safe: the cost of refusing a stranger's receipt frame does not grow with the number of rounds the seat holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { HOSTED } from './plugins/hosted.js';
import { encodeCheckpointReceipt, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';

const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const strangerFrame = () => joinSignedReceipt(
  encodeCheckpointReceipt({ checkpointId: rand(32), receivedAtMs: 1n, nodePubkey: rand(32) }), rand(64));

const flood = (port, frames) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/play`);
  let got = 0; const answers = new Map(); let t0 = 0;
  ws.on('open', () => { t0 = performance.now(); for (const f of frames) ws.send(f); });
  ws.on('message', (d) => {
    const s = d.toString().replace(/[0-9a-f]{64}/g, "<key>").slice(0, 90); answers.set(s, (answers.get(s) || 0) + 1);
    if (++got === frames.length) { const ms = performance.now() - t0; ws.close(); resolve({ ms, answers: [...answers.entries()] }); }
  });
  ws.on('error', reject);
});

const FRAMES = 100;
const ROWS = 600000;   // a live seat held 1,803,671 signer_nodes rows (#468)

test('a stranger\'s receipt frame on /play is not refused by a full scan of signer_nodes', async () => {
  const db = openStore(':memory:');
  const node = await serve(db, { plugins: HOSTED, port: 0, funded: () => true });
  try {
    const before = await flood(node.port, Array.from({ length: FRAMES }, strangerFrame));
    // the rounds a seat holds over time: one row per round per committee member
    db.exec(`INSERT INTO signer_nodes (round_id, pubkey)
      WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ${ROWS}) SELECT randomblob(32), randomblob(32) FROM c`);
    const rows = db.prepare('SELECT COUNT(*) AS n FROM signer_nodes').get().n;
    const plan = db.prepare('EXPLAIN QUERY PLAN SELECT 1 FROM signer_nodes WHERE pubkey = ? LIMIT 1').all(rand(32)).map((r) => r.detail).join('; ');
    const after = await flood(node.port, Array.from({ length: FRAMES }, strangerFrame));
    const perBefore = before.ms / FRAMES, perAfter = after.ms / FRAMES;
    console.log('  FACTS:', JSON.stringify({ rows, plan, perFrameMsBefore: +perBefore.toFixed(3), perFrameMsAfter: +perAfter.toFixed(3),
      totalMsAfter: Math.round(after.ms), answers: after.answers }));
    assert.ok(after.answers.every(([s]) => s.startsWith('error')), 'the stranger frames were not all refused');
    assert.ok(perAfter < 5 * perBefore + 2,
      `with ${rows} signer_nodes rows each stranger receipt frame holds the seat ${perAfter.toFixed(2)} ms (${perBefore.toFixed(2)} ms with none; `
      + `${FRAMES} frames ${Math.round(after.ms)} ms; plan: ${plan})`);
  } finally {
    await node.close();
  }
});
