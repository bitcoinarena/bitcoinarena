// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SILENT SEAT IS WAITED FOR ONCE (kanban #5195): one of 14 seats that took the connection and never answered GET /identity held every read that
// groups the seats (the fees, the reserve key, a paid join's handout) for the whole time limit of its proof, each time.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { provenKeyAt, seatsOf, identityProofDigest, forgetProofs, PROOF_KEEP_MS } from '../src/seat-identity.js';

const MS = 60, SECRETS = [1, 2, 3].map((n) => new Uint8Array(32).fill(n));
const KEYS = SECRETS.map((s) => toHex(schnorr.getPublicKey(s)));
const NODES = KEYS.map((_, i) => `https://seats.example/s${i}`);      // one host: every URL is asked for its proof
const verify = (s, m, k) => schnorr.verify(s, m, k);

/** Three seats; `how[i]`: 'answers', 'silent' (never, until the ask is given up) or 'refuses'. */
function seats() {
  const how = NODES.map(() => 'answers'), asked = NODES.map(() => 0);
  const fetcher = (url, { signal }) => new Promise((resolve, reject) => {
    const u = new URL(url), i = Number(u.pathname[2]);
    asked[i]++;
    if (how[i] === 'silent') return signal.addEventListener('abort', () => reject(signal.reason));
    if (how[i] === 'refuses') return resolve(new Response('busy', { status: 503 }));
    resolve(Response.json({ node: KEYS[i], sig: toHex(schnorr.sign(identityProofDigest(fromHex(u.searchParams.get('nonce'))), SECRETS[i])) }));
  });
  return { how, asked, fetcher };
}
const turns = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
/** What `promise` came to without any time passing, or 'waiting'. */
const atOnce = (promise) => Promise.race([promise, turns().then(() => 'waiting')]);
const keysOf = (groups) => groups.map((g) => g.key);

beforeEach(forgetProofs);

test('a silent seat holds the first read that groups the seats, and no later one', async () => {
  const s = seats(), read = () => seatsOf(NODES, { keys: KEYS, verify, fetcher: s.fetcher, ms: MS });
  s.how[1] = 'silent';
  const first = read();
  assert.equal(await atOnce(first), 'waiting');
  assert.deepEqual(keysOf(await first), [KEYS[0], null, KEYS[2]]);
  const second = await atOnce(read());
  assert.notEqual(second, 'waiting', 'the silent seat is waited for again');
  assert.deepEqual(keysOf(second), [KEYS[0], null, KEYS[2]], 'the silent seat has no key of its own, as after a wait');
});

test('a seat that is back proves its key to the ask behind the reads', async () => {
  const s = seats(), read = () => provenKeyAt(NODES[1], { verify, fetcher: s.fetcher, ms: MS });
  s.how[1] = 'silent';
  assert.equal(await read(), null);
  s.how[1] = 'answers';
  assert.equal(await atOnce(read()), null);
  await turns();
  assert.equal(await atOnce(read()), KEYS[1]);
  assert.equal(s.asked[1], 2);
});

test('while a seat stays silent one ask at a time is open behind the reads', async () => {
  const s = seats(), read = () => provenKeyAt(NODES[1], { verify, fetcher: s.fetcher, ms: MS });
  s.how[1] = 'silent';
  await read();
  for (let i = 0; i < 5; i++) assert.equal(await atOnce(read()), null);
  assert.equal(s.asked[1], 2);
});

test('a read that gives a seat longer waits for itself, and one much later waits again', async () => {
  const s = seats(), read = (over) => provenKeyAt(NODES[1], { verify, fetcher: s.fetcher, ms: MS, ...over });
  s.how[1] = 'silent';
  await read();
  assert.equal(await atOnce(read({ ms: MS * 2 })), 'waiting');
  assert.equal(await atOnce(read({ now: Date.now() + PROOF_KEEP_MS + 1000 })), 'waiting');
});

test('a seat that refuses at once is asked by every read', async () => {
  const s = seats(), read = () => provenKeyAt(NODES[1], { verify, fetcher: s.fetcher, ms: MS });
  s.how[1] = 'refuses';
  assert.equal(await read(), null);
  s.how[1] = 'answers';
  assert.equal(await read(), KEYS[1]);
});
