// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4724 (from #1489 run #4535), angle: ONE MALICIOUS SEAT OPERATOR (c1-seat-play-1). Gap in #2661 / #4288.
//
// verify.js carryReceipts reads every peer's GET /receipts (up to PEER_BODY_MAX_BYTES = 16 MiB) at every close and every
// retry of every entry. #2661 put each record that is "no receipt at all" into report.ignored - one string per record,
// unbounded - and never stops reading such an answer (only a record whose signature fails stops it). The report is kept
// in Verifier.carried, which #4288 caps at 4096 RUNS, not in size. One seated peer that answers GET /receipts with 16 MiB
// of junk 144-byte records thus makes every honest seat of its committees keep ~116,000 strings per entry it closes, for
// the newest 4096 entries: hundreds of MB per few dozen entries - the honest seat's heap grows until it dies.
// Safe: what one peer's answer leaves in a run's carry report is bounded (a handful of lines, not one per junk record).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { Verifier } from '../src/verify.js';
import { SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';

test('#1489 c1-seat-play-1: one seat\'s junk GET /receipts answer leaves a bounded carry report at an honest seat', async () => {
  const junk = Buffer.alloc(Math.floor((16 * 1024 * 1024 - 1) / SIGNED_RECEIPT_BYTES) * SIGNED_RECEIPT_BYTES);   // all zeros: no receipt
  const peer = createServer((req, res) => {
    if (req.url.startsWith('/receipts')) { res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(junk); }
    res.writeHead(404); return res.end();
  });
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${peer.address().port}`;
  try {
    const round = {
      signerNodes: () => [],
      markOfEntry: () => 'entry',
      takeReceipt: () => 'held',
      onTimeFirstMark: () => null,
      now: () => Date.now(),
    };
    const v = new Verifier(round, { pool: {}, peers: [at] });
    const ENTRIES = 3;
    if (global.gc) global.gc();
    const before = process.memoryUsage().heapUsed;
    let lines = 0;
    const t0 = Date.now();
    for (let i = 0; i < ENTRIES; i++) {
      const rep = await v.carryReceipts(new Uint8Array(randomBytes(32)), new Uint8Array(randomBytes(32)));
      lines = Math.max(lines, rep.ignored.length + rep.refused.length);
    }
    const ms = Date.now() - t0;
    if (global.gc) global.gc();
    const grownMb = Math.round((process.memoryUsage().heapUsed - before) / 1e6);
    const facts = { junkBytes: junk.length, records: junk.length / SIGNED_RECEIPT_BYTES, entriesClosed: ENTRIES, linesInOneReport: lines,
      reportsKept: v.carried.size, heapGrownMb: grownMb, carryMs: ms, projectedAt4096EntriesGb: Math.round((grownMb / ENTRIES) * 4096 / 100) / 10 };
    console.log('  FACTS:', JSON.stringify(facts));
    assert.ok(lines <= 64, `one seat's junk /receipts answer left ${lines} lines in ONE entry's carry report (heap +${grownMb} MB for ${ENTRIES} entries, kept for the newest 4096 runs) - unbounded per answer`);
  } finally {
    await new Promise((r) => peer.close(r));
  }
});
