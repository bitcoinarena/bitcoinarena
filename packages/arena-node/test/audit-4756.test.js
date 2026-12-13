// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4756 (wf1489 a20 d1-seat-gossip-5): THE CENSUS SIGNATURE FILER READS A HOLDER'S ANSWER WHOLE. gatherCensusSignature posts /census-sign/commit and
// /census-sign/share to every census-key holder and reads each answer with a bare r.json(), bounded only by a 60 s timeout; server.js wires
// createSlashStarter / createSlashRelease with no fetchFn, so the module default - the plain global fetch, which caps no body - is used (the
// same for slash-release-run.js getJson, 20 s, on GET /slash-pegin and /slash-release). One holder answering with a huge body is buffered
// whole by every filer, on every pass. Safe behaviour: a holder's commit answer (a few hundred bytes) is read no further than a fixed cap
// (here 8 MiB, the package's PEER_ANSWER_BYTES; census-sign.js reads at most 1 MiB).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gatherCensusSignature } from '../src/census-sign.js';

const TOTAL = 64 * 1024 * 1024, CHUNK = 64 * 1024, CAP = 8 * 1024 * 1024;
function hugeAnswer(counter) {
  const head = new TextEncoder().encode('{"ok":false,"why":"'), pad = new TextEncoder().encode('a'.repeat(CHUNK)), tail = new TextEncoder().encode('"}');
  let step = 0;
  return new Response(new ReadableStream({
    pull(c) {
      if (step === 0) { step = 1; counter.n += head.length; c.enqueue(head); return; }
      if (counter.n + CHUNK < TOTAL) { counter.n += CHUNK; c.enqueue(pad); return; }
      counter.n += tail.length; c.enqueue(tail); c.close();
    },
  }), { status: 200 });
}

test('one census-key holder\'s POST /census-sign/commit answer is not buffered whole by the filer', async () => {
  const counter = { n: 0 };
  const got = await gatherCensusSignature({ request: {}, digest: new Uint8Array(32), publicKey: new Uint8Array(32).fill(2), threshold: 4,
    urls: ['https://evil.example'], fetchFn: async () => hugeAnswer(counter) });
  assert.equal(got.ok, false);
  assert.ok(counter.n <= CAP + 2 * CHUNK, `the filer buffered ${(counter.n / 1048576).toFixed(1)} MiB of one holder's commit answer`);
});

test('a census-key holder\'s honest small commit refusal is still read', async () => {
  const got = await gatherCensusSignature({ request: {}, digest: new Uint8Array(32), publicKey: new Uint8Array(32).fill(2), threshold: 4, rounds: 1,
    urls: ['https://holder.example'], fetchFn: async () => new Response(JSON.stringify({ ok: false, why: 'not now' }), { status: 200 }) });
  assert.equal(got.ok, false);
});
