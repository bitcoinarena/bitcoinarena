// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT client-a9-2-2 (gap in #3834 / #3833): the bound those fixes put on a seat's ANSWER (readJsonUpTo) covers the 200 answers
// only. The text beside them is still read whole:
//   - forfeitOf (collect loop, every stake return): a non-200 /forfeit answer, `await r.text()`;
//   - seatPost (#3060: POST /refused-lock, the /handout re-hand, POST /lock-claim): `String(await r.text()).slice(0, 4096)` - the
//     whole body is read first, the cut only after it;
//   - handLock (the paid join's POST /lock and /fee-lock): `await r.text()` of every answer, 201 included;
//   - postHandout (the paid join's POST /handout): a non-200 answer's text.
// One seat of the round answers with a gzip body (~100 KB on the wire, ~100 MB in the tab): every collect pass and every paid join holds it.
// Safe behaviour: a seat's refusal or acceptance text is read up to a bound (a reason is a line; 4096 is the page's own cut).
import test from 'node:test';
import assert from 'node:assert/strict';
import { forfeitOf, handRefusedLock, handLock } from '../src/page-lock.js';
import { postHandout } from '../src/join.js';

const MB = 1024 * 1024;
const BAD_TOTAL = 96 * MB;
const BOUND = 32 * MB;
function hugeBody(counter) {
  const chunk = new Uint8Array(MB).fill(0x20);
  let sent = 0;
  return new ReadableStream({
    pull(c) { if (sent >= BAD_TOTAL) { c.close(); return; } sent += chunk.length; counter.pulled += chunk.length; c.enqueue(chunk); },
  });
}
const b32 = (n) => new Uint8Array(32).fill(n);
const KEY = Uint8Array.from([2, ...b32(0x11)]);
const fields = { paymentImage: { kind: 'hash', bytes: b32(0x21) }, amountMsat: 96000n, claimPk: KEY, refundPk: KEY, expiration: 1000 };
const bad = (counter, status) => async (url) => (new URL(url).host === 'bad.test'
  ? new Response(hugeBody(counter), { status }) : new Response('no', { status: 409 }));

test('forfeitOf: one seat\'s huge /forfeit refusal is not read whole', async () => {
  const counter = { pulled: 0 };
  try { await forfeitOf({ roundId: b32(7), entryId: 'ef'.repeat(32), nodes: ['http://bad.test', 'http://a.test'], fetcher: bad(counter, 409) }); } catch { /* fine */ }
  assert.ok(counter.pulled <= BOUND, `forfeitOf read ${Math.round(counter.pulled / MB)} MB of one seat's /forfeit refusal (bound ${BOUND / MB} MB)`);
});

test('seatPost (POST /refused-lock): one seat\'s huge answer is not read whole before its 4096-char cut', async () => {
  const counter = { pulled: 0 };
  try { await handRefusedLock({ roundId: b32(7), lock: { outpoint: { txid: b32(3), outIdx: 0n }, fields }, nodes: ['http://bad.test', 'http://a.test'], fetcher: bad(counter, 409) }); } catch { /* fine */ }
  assert.ok(counter.pulled <= BOUND, `handRefusedLock read ${Math.round(counter.pulled / MB)} MB of one seat's /refused-lock answer (bound ${BOUND / MB} MB)`);
});

test('handLock (paid join POST /lock): one seat\'s huge 201 text is not read whole', async () => {
  const counter = { pulled: 0 };
  try { await handLock({ entryId: b32(0x0e), fields, nodes: ['http://bad.test', 'http://a.test'], needed: 1, fetcher: bad(counter, 201) }); } catch { /* fine */ }
  assert.ok(counter.pulled <= BOUND, `handLock read ${Math.round(counter.pulled / MB)} MB of one seat's /lock answer (bound ${BOUND / MB} MB)`);
});

test('postHandout (paid join POST /handout): one seat\'s huge refusal is not read whole', async () => {
  const counter = { pulled: 0 };
  try { await postHandout({ body: new Uint8Array(8) }, ['http://bad.test', 'http://a.test'], { fetcher: bad(counter, 409), needed: 1, waitMs: 5000 }); } catch { /* fine */ }
  assert.ok(counter.pulled <= BOUND, `postHandout read ${Math.round(counter.pulled / MB)} MB of one seat's /handout refusal (bound ${BOUND / MB} MB)`);
});
