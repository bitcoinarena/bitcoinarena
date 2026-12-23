// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4621 regression test (from the 2026.2.0 attack audit, wf20 d0-pat-h2h-2).
// wf20 d0-pat-h2h-2 (P5, the #1507 / #1550 / #1870 peer-body rule missed in h2h-auditor.js): a drawn head-to-head auditor reads each seat's
// GET /audit-run and GET /reveals with a bare `r.json()` (h2hAuditorNet dataFor) - no size cap, only the 6 s AbortSignal. One seat of the round
// streaming a padded answer has the auditing node buffer whatever it sends inside 6 s (and JSON.parse it), on every 3 s pass of every round it
// is drawn for (five drawn nodes per head-to-head round): memory spent on any honest auditor node, up to an OOM of that node.
// Safe behaviour: a seat's /audit-run or /reveals answer is read only up to a cap (peer-body.js peerJsonUpTo), the read dropped past it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h2hAuditorNet } from '../src/h2h-auditor.js';
import { H2H_REVEALS_CAP } from '../../arena-client/src/head-to-head.js';
import { auditRunMaxBytes } from '../../arena-protocol/src/audit-answers.js';

const MiB = 1024 * 1024;
const TOTAL = auditRunMaxBytes(1) + 16 * MiB;   // what the hostile seat would send

function paddedAnswer(counter) {
  const chunk = new Uint8Array(MiB).fill(0x20);   // JSON whitespace
  let sent = 0;
  const body = new ReadableStream({
    pull(ctl) {
      if (sent >= TOTAL) { ctl.enqueue(new TextEncoder().encode('{"entries":[],"reveals":[]}')); ctl.close(); return; }
      sent += chunk.length; counter.n += chunk.length; ctl.enqueue(chunk);
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
}

test('a drawn h2h auditor does not buffer a seat\'s padded /audit-run and /reveals answers whole', async () => {
  const counter = { n: 0 };
  const net = h2hAuditorNet({
    seatsFor: () => ['http://s0'], committeeFor: () => [new Uint8Array(32)], contractOf: () => ({ entryCloseMs: 0n }),
    decodeEntry: () => { throw new Error('not reached'); }, decideFor: () => ({ decide: () => ({}), config: {}, moveCount: 3, players: 2 }),
    revealWindowOf: () => 10000n, fetcher: async () => paddedAnswer(counter), timeoutMs: 30000,
  });
  await net.dataFor(new Uint8Array(32).fill(7));
  assert.ok(counter.n <= auditRunMaxBytes(1) + H2H_REVEALS_CAP + 4 * MiB, `the auditor pulled ${(counter.n / MiB).toFixed(0)} MiB of one seat's two answers into memory (no cap)`);
});
