// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT client-a9-2-1 (gap in #3834): the 24 h owed scan (findOwedRounds, run at every page load by findTheRoundsOwed) reads one
// seat's GET /settled answer with `r.json()` and its GET /round?id= answer with `r.arrayBuffer()`, whole. #3834 bounded findLock,
// settlementOf, federationSettlementsOf, forfeitOf and redeemSlashPayout (readJsonUpTo, SEAT_ANSWER_BYTES_MAX = 1 MiB) - not these two.
// One seat of the lobby answers with a gzip body (~100 KB on the wire, ~100 MB inflated): the tab holds and parses it at every load.
// Safe behaviour: each answer is read up to a bound (honest /settled is at most 500 rows; a contract is a few KB).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as PL from '../src/page-lock.js';
import { playerFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { decodeRoundContract, encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { signedSeats } from './settled-signed.js';

const MB = 1024 * 1024;
const BAD_TOTAL = 96 * MB;
const BOUND = 32 * MB;
function hugeBody(counter, open) {
  const chunk = new Uint8Array(MB).fill(0x20);
  let sent = 0;
  return new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(open)); },
    pull(c) { if (sent >= BAD_TOTAL) { c.close(); return; } sent += chunk.length; counter.pulled += chunk.length; c.enqueue(chunk); },
  });
}
const CONTRACT_HEX = readFileSync(new URL('./page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const c0 = decodeRoundContract(fromHex(CONTRACT_HEX));
const bytes = encodeRoundContract(c0);
const id = toHex(roundId(decodeRoundContract(bytes)));
const seed = new Uint8Array(32).fill(5);
const key = toHex(refundKeyOf(playerFor({ id: fromHex(id) }, { seed, curve: pageCurve }).pubkey));

test('owed scan: one seat\'s huge GET /settled answer is not read whole', async () => {
  PL.forgetOwedRounds();
  const counter = { pulled: 0 };
  const inner = async (url) => {
    if (url.startsWith('https://bad.test') && url.includes('/settled?')) return new Response(hugeBody(counter, '{"rounds":['), { status: 200 });
    if (url.includes('/settled?')) return { ok: true, json: async () => ({ since: 0, rounds: [{ id, payouts: [key], refunds: [] }] }) };
    return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
  };
  const nodes = ['https://bad.test', 'https://h1.test'];
  const s = signedSeats(inner, ['https://h1.test']);
  // the bad seat's answer goes to the page as it is (not through the test's signing wrapper)
  const fetcher = (url, o) => (url.startsWith('https://bad.test') ? inner(url, o) : s.fetcher(url, o));
  const found = await PL.findOwedRounds({ seed, curve: pageCurve, nodes, fetcher, sinceMs: 0 });
  console.log(`  FACTS found ${found.length}, read ${Math.round(counter.pulled / MB)} MB of bad.test's /settled`);
  assert.ok(counter.pulled <= BOUND, `findOwedRounds read ${Math.round(counter.pulled / MB)} MB of one seat's /settled answer (bound ${BOUND / MB} MB)`);
});

test('owed scan: one seat\'s huge GET /round?id= answer is not read whole', async () => {
  PL.forgetOwedRounds();
  const counter = { pulled: 0 };
  const inner = async (url) => {
    if (url.includes('/settled?')) return { ok: true, json: async () => ({ since: 0, rounds: [{ id, payouts: [key], refunds: [] }] }) };
    if (url.startsWith('https://bad.test')) return new Response(hugeBody(counter, ''), { status: 200 });
    return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
  };
  const nodes = ['https://bad.test', 'https://h1.test'];
  const s = signedSeats(inner, nodes);
  const found = await PL.findOwedRounds({ seed, curve: pageCurve, nodes, fetcher: s.fetcher, sinceMs: 0 });
  console.log(`  FACTS found ${found.length}, read ${Math.round(counter.pulled / MB)} MB of bad.test's /round`);
  assert.ok(counter.pulled <= BOUND, `findOwedRounds read ${Math.round(counter.pulled / MB)} MB of one seat's /round?id= answer (bound ${BOUND / MB} MB)`);
});
