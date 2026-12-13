// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4831 (audit wf20-e0-page-play-1; gap in #2720). #2720 capped what a resume reads from each committee PEER (GET /checkpoints 2 MiB,
// GET /transcript 16 MiB, GET /batch-signatures 1 MiB: bytesCapped) - but the HOME seat's own answers on the same resume are still read
// whole with arrayBuffer(): resume()'s GET /transcript, carriedHead()'s first GET /checkpoints and #ownFrames' GET /batch-signatures.
// resume() runs on every reconnect, on the #afterRefusal resync and on a reload, so one hostile home seat (one seat of n) answering
// GET /transcript with an endless stream or a gzip bomb fills the player's tab before anything is checked - and again on every reload.
// SAFE BEHAVIOUR asserted here: the home seat's GET /transcript is read no further than the cap a peer's transcript has.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Client } from '../src/client.js';

const JUNK = 64 * 1024 * 1024, CHUNK = 1024 * 1024, CAP = 16 * 1024 * 1024;
test('kanban #4831 (wf20-e0-page-play-1): one home seat\'s endless GET /transcript is not read past the cap a peer\'s transcript has (gap in #2720)', async () => {
  let served = 0;
  const http = createServer((req, res) => {
    res.on('error', () => {}); req.socket.on('error', () => {});
    if (req.url.startsWith('/transcript')) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });   // streamed, no content-length
      const piece = Buffer.alloc(CHUNK, 0xff);
      const more = () => { while (served < JUNK) { served += CHUNK; if (!res.write(piece)) { res.once('drain', more); return; } } res.end(); };
      return more();
    }
    res.writeHead(404); return res.end('no');
  });
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  const home = `http://127.0.0.1:${http.address().port}`;
  const realFetch = globalThis.fetch;
  let pulled = 0;
  globalThis.fetch = async (url, init) => {   // counts what the page's code pulls out of the home seat's /transcript body
    const r = await realFetch(url, init);
    if (!String(url).startsWith(`${home}/transcript`) || !r.body) return r;
    const reader = r.body.getReader();
    const counted = new ReadableStream({
      async pull(ctl) { const { done, value } = await reader.read(); if (done) { ctl.close(); return; } pulled += value.byteLength; ctl.enqueue(value); },
      cancel(why) { return reader.cancel(why); },
    });
    return new Response(counted, { status: r.status, headers: r.headers });
  };
  const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
  const c = new Client({ base: home, core: {}, sign: () => new Uint8Array(64), verify });
  c.nodes = [schnorr.getPublicKey(schnorr.utils.randomSecretKey()), new Uint8Array(32).fill(7)];
  const roundId = new Uint8Array(32).fill(1), entryId = new Uint8Array(32).fill(2);
  let why = null;
  try {
    try { await c.resume({ roundId, entryId }); } catch (e) { why = e.message; }
    console.log('  FACTS:', JSON.stringify({ servedByHome: served, pulledByPage: pulled, cap: CAP, resume: why ? why.slice(0, 90) : 'resumed' }));
    assert.ok(why, 'the junk transcript is refused');
    assert.ok(pulled <= CAP + CHUNK, `the page read ${pulled} bytes of ONE home seat's GET /transcript answer before refusing it (a peer's is cut at ${CAP}): `
      + 'no cap on the home seat, so an endless stream or a gzip bomb there takes the tab\'s memory on every resume and reload');
  } finally { globalThis.fetch = realFetch; http.closeAllConnections?.(); await new Promise((d) => http.close(d)); }
});
