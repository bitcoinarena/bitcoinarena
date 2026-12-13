// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4800 (audit wf20 c2-page-play 1). GAP IN #4264 (and #2720): the #4264 fix verifies a receipt only when it names a mark of
// this entry - but "a mark of this entry" is whatever the HOME SEAT's GET /checkpoints lists, decoded with no signature check
// and read with no byte cap (carriedHead's first read is c.arrayBuffer(), not bytesCapped). One hostile home seat lists N
// made-up, UNSIGNED checkpoint records naming this round and entry, and answers GET /receipts with N receipts over exactly
// those ids, each validly signed by its own committee key: every one is in `wanted`, every one is verified. 16 MiB of
// receipts is ~120,000 signature checks per resume (a drop, a reload, the #afterRefusal resync, markNow's head recovery),
// the #4264 effect again, and nothing is published while the resume runs.
// SAFE BEHAVIOUR asserted here: a listed mark that does not verify under this entry's session key does not open the door
// to receipt verification (the page verifies at most a few receipts for marks that are not this player's).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Client } from '../src/client.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt, SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';
import { encodeCheckpoint, checkpointId, joinSigned } from '../../arena-protocol/src/checkpoint.js';

const N = 3000;
test('wf20-c2-1: the home seat\'s made-up unsigned /checkpoints records do not make its junk receipts verified one by one', async () => {
  const secret = schnorr.utils.randomSecretKey();
  const seatKey = schnorr.getPublicKey(secret);
  const roundId = new Uint8Array(32).fill(1), entryId = new Uint8Array(32).fill(2);
  const marks = [], receipts = [];
  for (let i = 0; i < N; i++) {
    const m = { roundId, entryId, tick: 60 + i, stateHash: crypto.getRandomValues(new Uint8Array(32)),
      inputChainHash: new Uint8Array(32), previousHash: new Uint8Array(32) };
    marks.push(joinSigned(encodeCheckpoint(m), new Uint8Array(64)));   // no signature at all
    const r = { checkpointId: checkpointId(m), receivedAtMs: BigInt(Date.now()), nodePubkey: seatKey };
    receipts.push(joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), secret)));
  }
  const markBody = Buffer.concat(marks.map((p) => Buffer.from(p)));
  const receiptBody = Buffer.concat(receipts.map((p) => Buffer.from(p)));
  const http = createServer((req, res) => {
    if (req.url.startsWith('/receipts')) { res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(receiptBody); }
    if (req.url.startsWith('/checkpoints')) { res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(markBody); }
    res.writeHead(404); return res.end('no');
  });
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  const hostile = `http://127.0.0.1:${http.address().port}`;
  let verified = 0;
  const verify = (s, m, k) => { verified++; try { return schnorr.verify(s, m, k); } catch { return false; } };
  const c = new Client({ base: hostile, core: {}, sign: () => new Uint8Array(64), verify });
  c.nodes = [seatKey, new Uint8Array(32).fill(7)];   // the hostile seat is one seat of the round's committee
  c.peers = [];
  try {
    const t0 = Date.now();
    const head = await c.carriedHead({ roundId, entryId });
    const ms = Date.now() - t0;
    const at16 = Math.floor(16 * 1024 * 1024 / SIGNED_RECEIPT_BYTES);
    console.log('  FACTS:', JSON.stringify({ marksListed: N, marksBytes: markBody.length, receiptsServed: N, verified, taken: head.receipts, ms,
      at16MiB: { receipts: at16, estMs: Math.round(ms / N * at16) } }));
    assert.ok(verified <= 64, `the page verified ${verified} receipts (${ms} ms) from ONE home seat, each over a mark that seat made up and `
      + `never signed under the session key; at 16 MiB that is ~${at16} verifies, ~${Math.round(ms / N * at16 / 1000)} s per resume`);
  } finally { await new Promise((d) => http.close(d)); }
});
