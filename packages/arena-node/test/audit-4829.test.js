// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4829 (wf20 e0-pat-census-1, P5): the #4470 unattested watch (early-reseat-seat.js gatherAttests) asked every seated member's
// GET /claim-key?round= and read the answer with r.arrayBuffer() BEFORE its length check (SIGNED_ATTESTATION_BYTES = 164); pull() read a
// member's GET /claim-key-stalled with r.text() before checking WORDS_ANSWER_MAX. One hostile member answers an endless body: the honest
// seat buffered all of it, every pass, for every paid table. Safe: an answer is read at most a small bound past what it may hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { gatherAttests, createEarlyReseat } from '../src/early-reseat-seat.js';

const CHUNK = 1 << 20, CHUNKS = 64;   // 64 MiB offered, 1 MiB a chunk
function flood() {
  const s = { pulled: 0 };
  s.fetcher = async () => {
    let sent = 0;
    const body = new ReadableStream({
      pull(ctrl) { if (sent >= CHUNKS) { ctrl.close(); return; } sent++; s.pulled += CHUNK; ctrl.enqueue(new Uint8Array(CHUNK)); },
    }, { highWaterMark: 0 });
    return new Response(body, { status: 200, headers: { 'x-claim-key-epoch': '0' } });
  };
  return s;
}

test('gatherAttests reads a holder answer only up to a small cap (one seat floods the watcher)', async () => {
  const f = flood();
  const by = await gatherAttests({ fetcher: f.fetcher, pairs: [{ url: 'http://hostile.example', key: 'aa'.repeat(32) }],
    ridHex: '11'.repeat(32), claimPkHex: '22'.repeat(32), keyEpoch: 0, verify: () => true, timeoutMs: 20000 });
  assert.equal(by.size, 0);
  assert.ok(f.pulled <= 2 * CHUNK, `the watcher pulled ${f.pulled / CHUNK} MiB of one member's GET /claim-key answer (an attestation is 164 bytes)`);
});

test('pull reads a member GET /claim-key-stalled answer only up to its bound', async () => {
  const f = flood();
  const er = createEarlyReseat({ db: openStore(':memory:'), me: new Uint8Array(32).fill(3), sign: () => new Uint8Array(64), verify: () => false,
    fetcher: f.fetcher, seats: () => ['http://hostile.example'], log: () => {} });
  const words = await er.pull('33'.repeat(32));
  assert.deepEqual(words, []);
  assert.ok(f.pulled <= 2 * CHUNK, `the seat pulled ${f.pulled / CHUNK} MiB of one member's GET /claim-key-stalled answer`);
});
