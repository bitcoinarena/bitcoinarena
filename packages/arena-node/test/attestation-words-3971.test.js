// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PINNED ATTESTORS MEET THROUGH THE ROUND'S SEATS (RULED 2026-11-29 on kanban #3971, comment 12044, Q1 (b)): a seat takes a word only signed by a
// key the round's manifest pins, for a round not final here; holds it until final; hands it on to the round's other seats; never judges it;
// its own bounds per word and per key and round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, sign as edSign } from 'node:crypto';
import { attestationWords, WORDS_PER_KEY } from '../src/attestation-words.js';
import { attestorKey, wordToJson, combine } from '../../arena-attestor/src/attestor.js';
import { attestationBodyId } from '../../arena-protocol/src/attested.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const RID = 'ab'.repeat(32);
const wordOf = (a, outcome, at = 1788700000000n, rid = RID) => {
  const body = { roundId: Uint8Array.from(Buffer.from(rid, 'hex')), outcome, observedAtMs: at };
  return wordToJson({ body, key: toHex(a.pubkey), signature: toHex(new Uint8Array(edSign(null, Buffer.from(attestationBodyId(body)), a.key))) });
};

test('a seat carries the words of the round\'s pinned attestors, and refuses any other word by name', async () => {
  const [a, b, c, stranger] = [1, 2, 3, 4].map(() => attestorKey(randomBytes(32)));
  let final = false;
  const posts = [];
  const relay = attestationWords({
    pinnedOf: (rid) => (rid === RID ? { attestors: [a, b, c].map((k) => toHex(k.pubkey)), final } : { why: 'this seat holds no such round' }),
    peersOf: () => ['http://seat2', 'http://seat3/'],
    fetcher: async (u, o) => { posts.push({ u, relayed: o.headers['x-arena-relayed'] }); return { status: 201 }; } });
  const wa = wordOf(a, 1);
  const got = relay.take(RID, wa);
  assert.deepEqual([got.ok, got.status, got.fresh], [true, 201, true]);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(posts.map((p) => p.u), [`http://seat2/attestation-word?round=${RID}`, `http://seat3/attestation-word?round=${RID}`], 'handed on to the round\'s other seats');
  assert.ok(posts.every((p) => p.relayed === '1'), 'marked as a hand-on');
  assert.deepEqual([relay.take(RID, wa).status, relay.take(RID, wa).fresh], [200, false], 'held already: 200, not handed on again');
  assert.equal(posts.length, 2);
  // what the word says is not the seat's business: another outcome of the same key is carried too (the attestation is judged at POST /outcome)
  assert.equal(relay.take(RID, wordOf(a, 0)).status, 201);
  assert.equal(relay.take(RID, wordOf(b, 1)).status, 201);
  // refused by name
  assert.match(relay.take(RID, wordOf(stranger, 1)).why, /not an attestor the round's manifest pins/);
  const forged = { ...wordOf(c, 1), signature: wordOf(c, 2).signature };
  assert.match(relay.take(RID, forged).why, /signature is not its key's/);
  assert.match(relay.take(RID, wordOf(c, 1, 1n, 'cd'.repeat(32))).why, /another round/);
  assert.match(relay.take('cd'.repeat(32), wordOf(c, 1, 1n, 'cd'.repeat(32))).why, /holds no such round/);
  assert.match(relay.take(RID, { key: 'x' }).why, /not an attestor's word/);
  // the bound per key and round
  for (let i = 2; i < WORDS_PER_KEY; i++) assert.equal(relay.take(RID, wordOf(a, 1, BigInt(i))).status, 201);
  assert.equal(relay.take(RID, wordOf(a, 1, 99n)).status, 429);
  // GET answers them; two pinned keys of the same body combine at threshold 2 without either attestor knowing the other's address
  const words = relay.wordsOf(RID);
  assert.equal(words.length, WORDS_PER_KEY + 1);
  const { wordFromJson } = await import('../../arena-attestor/src/attestor.js');
  const att = combine(words.map(wordFromJson), { attestors: [a, b, c].map((k) => toHex(k.pubkey)), threshold: 2 });
  assert.ok(att, 'a and b\'s words of outcome 1 make the attestation');
  // final here: no longer carried, and let go
  final = true;
  assert.equal(relay.take(RID, wordOf(c, 1)).status, 409);
  assert.deepEqual(relay.wordsOf(RID), []);
  assert.equal(relay.size(), 0);
});
