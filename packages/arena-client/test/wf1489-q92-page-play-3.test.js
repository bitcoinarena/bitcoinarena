// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 page-play 3 (find only). BYPASS OF #2554: ONE PEER SEAT'S DISTINCT RECEIPTS. #2554 bounded the page's recoverReceipts
// (16 MiB per answer, one verify per (mark, signer), a yield every 64) - but every receipt in the answer is still verified, whatever
// mark it names. A receipt names a checkpoint id and nothing else, so one committee seat signs, with its OWN key, receipts over
// as many made-up checkpoint ids as fit in 16 MiB (~120,000): each is a new (mark, signer), each signature is valid, and the page
// verifies every one. carriedHead() calls recoverReceipts on the home seat and on EVERY committee peer, on every resume (a drop,
// a reload, the #afterRefusal resync) and on markNow's head recovery; drain() sends nothing to anyone while that resume runs.
// SAFE BEHAVIOUR asserted here: receipts for marks that are not this entry's are not verified (a peer's answer costs the page at
// most a few signature checks per mark of this run).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Client } from '../src/client.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt, SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';

const N = 3000;
test('q92-3: one committee peer\'s /receipts of distinct made-up marks, each validly signed by that seat, is not verified receipt by receipt', async () => {
  const secret = schnorr.utils.randomSecretKey();
  const seatKey = schnorr.getPublicKey(secret);
  const parts = [];
  for (let i = 0; i < N; i++) {
    const r = { checkpointId: crypto.getRandomValues(new Uint8Array(32)), receivedAtMs: BigInt(Date.now()), nodePubkey: seatKey };
    parts.push(joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), secret)));
  }
  const body = Buffer.concat(parts.map((p) => Buffer.from(p)));
  const http = createServer((req, res) => {
    if (req.url.startsWith('/receipts')) { res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(body); }
    if (req.url.startsWith('/checkpoints')) { res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(Buffer.alloc(0)); }   // kanban #4264: no mark of this entry yet
    res.writeHead(404); return res.end('no');
  });
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  const hostile = `http://127.0.0.1:${http.address().port}`;
  let verified = 0;
  const verify = (s, m, k) => { verified++; try { return schnorr.verify(s, m, k); } catch { return false; } };
  // kanban #4264: the resume's own path - carriedHead reads the home seat's marks and asks the home seat and every peer for receipts
  const c = new Client({ base: 'http://127.0.0.1:9', core: {}, sign: () => new Uint8Array(64), verify });
  c.nodes = [seatKey, new Uint8Array(32).fill(7)];   // the hostile seat is on the round's committee (one seat of n)
  const roundId = new Uint8Array(32).fill(1), entryId = new Uint8Array(32).fill(2);
  try {
    const t0 = Date.now();
    c.base = hostile; c.peers = [hostile];
    const head = await c.carriedHead({ roundId, entryId });
    const got = { length: head.receipts };
    const ms = Date.now() - t0;
    const perMs = ms / N;
    console.log('  FACTS:', JSON.stringify({ receiptsServed: N, bytes: body.length, verified, taken: got.length, witnessesKept: c.witnesses.size, ms,
      at16MiB: { receipts: Math.floor(16 * 1024 * 1024 / SIGNED_RECEIPT_BYTES), estMs: Math.round(perMs * Math.floor(16 * 1024 * 1024 / SIGNED_RECEIPT_BYTES)) } }));
    assert.ok(verified <= 64, `the page verified ${verified} receipts (${ms} ms) of ONE peer seat's answer, none of them for a mark of this entry; `
      + `a 16 MiB answer is ~${Math.floor(16 * 1024 * 1024 / SIGNED_RECEIPT_BYTES)} such receipts, ~${Math.round(perMs * Math.floor(16 * 1024 * 1024 / SIGNED_RECEIPT_BYTES) / 1000)} s per resume`);
  } finally { await new Promise((d) => http.close(d)); }
});
