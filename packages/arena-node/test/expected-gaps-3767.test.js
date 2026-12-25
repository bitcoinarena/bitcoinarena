// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A STRANGER'S ANNOUNCEMENT DOES NOT STAND IN THE PUBLISHER'S PLACE (kanban #3767), for a grid below version 40 (a later one is announced
// only with its creator's signature, #4284): the creator signs (series id, txid); what it signed gives way to no unsigned announcement; a
// name nobody signed and this node never sees goes away. An older publisher sends no signature and is taken as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { joinedWithLock } from './lock-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { parseSeriesLine, seriesLineOf } from '../src/series-line.js';
import { seriesId, seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { seriesCreatorMessage } from '../../arena-protocol/src/creator.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { announceGrid } from '../src/grid-build.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the line below is testnet4's (tag-switch.js, kanban #5012)

// the line of Up/Down grid 8f8cb429 (testnet4, 2026-10-20), moved a day past now and signed again by a test creator
const LIVE = '0100031060078b1d4458b32c47aa68279f2260ad8e731ae365ce3f22260dbdc92d7a15fa9a348f9ac4441a05e8ee134d4f3615c758e907626539ef453107e306aaef7200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001a15a416e80000001a15a416e8000000000000927c001337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e0000020f0000001400a5dc55c1ffef31fae9b7450fb687334675089bb33aea54c667e233c9b3c23779000265c100000006a12c0737cfc2bceb017bd214211880bc3c952e5604cc9753ccd82f9a66985c5f000001a15a0db25c0012626974636f696e2d626c6f636b2d6861736800070016687474703a2f2f3132372e302e302e313a33313232310016687474703a2f2f3132372e302e302e313a33313233310016687474703a2f2f3132372e302e302e313a33313234310016687474703a2f2f3132372e302e302e313a33313235310016687474703a2f2f3132372e302e302e313a33313236310016687474703a2f2f3132372e302e302e313a33313237310016687474703a2f2f3132372e302e302e313a3331323831070700000000000186a0000000000000c3501338000003e800000028000000140000001e000000960000000003040000c2583bce50d8c799bb9cb271ebc27e1224b5e1a579a2a138136b9faff7651ba87855492db3b8219967393eb93547d8a79a0deb2938f18059d7915231c146f758ab01debbf0fd2b0dea38523c3158251779b6bd8de0395f2e380cd2f03f8042cd7d53fc29005a2ff8fa0281a276f2604e6f086e80038c31936e693f891d6e21a45b010001000000000000c350000000000000c350c14326d2016d234f867dc5ddd7e52012c20978467b2b9a378b04df660899c22e89 grid period=900000 count=29 creator=575418c15f250d023ec459309e45f054d15996c478300d80001ca868b6ab5765894a4069a15432524e85ac944fbaed1c58dc9d8b0c9bb5e89512f6c171e50376';
function aGrid(secret, over = {}) {
  const t = parseSeriesLine(LIVE);
  const shift = BigInt(Date.now() + 86400000) - t.startTimeMs;
  const u = { ...t, gameId: [...HOSTED.values()][0].gameId, startTimeMs: t.startTimeMs + shift, entryCloseMs: t.entryCloseMs + shift, committeeTimeMs: t.committeeTimeMs + shift, creatorPubkey: schnorr.getPublicKey(secret), ...over };
  delete u.creatorSignature;
  const sid = seriesId(u);
  u.creatorSignature = schnorr.sign(seriesCreatorMessage(sid), secret);
  return { line: seriesLineOf(u, encodeRoundContract), pub: seriesPublicationOutput(sid).script };
}
// a one-input transaction spending coin fill..fill:0 whose outputs are the series' publication and, `mark` given, one more
function txWith({ pub }, mark = null, fill = 7) {
  const le = (n, k) => { const b = Buffer.alloc(k); b.writeUIntLE(n, 0, k); return b; };
  const outs = [pub, ...(mark === null ? [] : [Uint8Array.from([mark])])].map((s) => Buffer.concat([Buffer.alloc(8), Buffer.from([s.length]), Buffer.from(s)]));
  return Buffer.concat([le(2, 4), Buffer.from([1]), Buffer.alloc(32, fill), le(0, 4), Buffer.from([0]), Buffer.from([0xff, 0xff, 0xff, 0xff]),
    Buffer.from([outs.length]), ...outs, le(0, 4)]).toString('hex');
}
const txidOf = (hex) => Buffer.from(parseTransaction(Buffer.from(hex, 'hex')).txid).reverse().toString('hex');
/** The doors of the seat `at()` names. `publish` is today's publisher (it signs); `post` sends a body as an older publisher or a stranger does. */
function doors(at) {
  const get = async (path) => (await fetch(at() + path)).json();
  return {
    post: async (body) => (await fetch(at() + '/expected', { method: 'POST', body: JSON.stringify(body) })).status,
    publish: async (g, tx, secret, sent = null) => (await announceGrid({ lines: [g.line], tx, targets: [at()], creatorSecret: secret,
      fetchFn: (u, init) => { sent?.push(JSON.parse(init.body)); return fetch(u, init); } })).took,
    named: async () => (await get('/expected')).expected.map((e) => e.publication.txid),
    pending: async () => (await get('/pending')).grids.map((e) => e.publication.txid),
  };
}
async function withSeat(extra, body) {
  const s = await joinedWithLock(extra);
  try { await body(doors(() => `http://127.0.0.1:${s.d.port}`)); } finally { await s.d.close(); }
}

test('#3767 a seat with no chain: copied coins do not replace what the creator signed, its signed fee raise does', () => withSeat({}, async ({ post, publish, named }) => {
  const secret = new Uint8Array(32).fill(9), g = aGrid(secret);
  const real = txWith(g, 0x51), copied = txWith(g), raised = txWith(g, 0x52);
  assert.equal(await publish(g, real, secret), 1);
  assert.equal(await post({ line: g.line, tx: copied }), 409, 'a stranger\'s unsigned copy of the publisher\'s coins');
  assert.equal(await post({ line: g.line, tx: copied, sig: 'ab'.repeat(64) }), 403, 'a signature that is not the creator\'s');
  assert.equal(await post({ line: g.line, tx: copied, sig: 'not-hex' }), 403);
  // the same publication posted again, unsigned, takes no signature from it
  assert.equal(await post({ line: g.line, tx: real }), 200);
  assert.equal(await post({ line: g.line, tx: copied }), 409, 'nor after its unsigned re-post');
  assert.deepEqual(await named(), [txidOf(real)]);
  assert.equal(await publish(g, raised, secret), 1);
  assert.deepEqual(await named(), [txidOf(raised)]);
}));

test('#3767 a chain-reading seat: the publisher\'s first announcement replaces a stranger\'s unseen one before its transaction arrives', async () => {
  const mempool = new Set();
  await withSeat({ chainInMempool: async (txid) => mempool.has(txid) }, async ({ post, publish, named }) => {
    const secret = new Uint8Array(32).fill(11), g = aGrid(secret);
    const fake = txWith(g, null, 0x42), real = txWith(g, 0x51);
    assert.equal(await post({ line: g.line, tx: fake }), 200);
    assert.equal(await publish(g, real, secret), 1, 'taken although this node does not see it yet');
    assert.deepEqual(await named(), [txidOf(real)]);
    const other = txWith(g, 0x55, 0x99);
    mempool.add(txidOf(other));
    assert.equal(await post({ line: g.line, tx: other }), 409, 'an unsigned one, though in the mempool, does not replace what the creator signed');
    assert.deepEqual(await named(), [txidOf(real)]);
  });
});

test('#3767 an older publisher, which signs nothing, is taken as before: its first announcement and its fee raise', async () => {
  const mempool = new Set();
  for (const extra of [{}, { chainInMempool: async (txid) => mempool.has(txid) }]) {
    await withSeat(extra, async ({ post, named }) => {
      const g = aGrid(new Uint8Array(32).fill(12));
      const first = txWith(g, 0x51), raised = txWith(g, 0x52);
      assert.equal(await post({ line: g.line, tx: first }), 200);
      mempool.add(txidOf(raised));
      assert.equal(await post({ line: g.line, tx: raised }), 200);
      assert.deepEqual(await named(), [txidOf(raised)]);
      mempool.clear();
    });
  }
});

test('#3767 the same publication posted again keeps what it replaced: the replaced one does not come back', () => withSeat({}, async ({ post, named }) => {
  const g = aGrid(new Uint8Array(32).fill(13));
  const A = txWith(g, 0x51), B = txWith(g, 0x52);
  assert.equal(await post({ line: g.line, tx: A }), 200);
  assert.equal(await post({ line: g.line, tx: B }), 200);
  assert.equal(await post({ line: g.line, tx: B }), 200);
  assert.equal(await post({ line: g.line, tx: A }), 409);
  assert.deepEqual(await named(), [txidOf(B)]);
}));

test('#3767 a signed publication that was replaced does not come back over its successor, across a restart too', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'exp-3767-')), 'node.db');
  const start = () => serve(openStore(path), { plugins: HOSTED, port: 0 });
  let d = await start();
  const { post, publish, named } = doors(() => `http://127.0.0.1:${d.port}`);
  try {
    const secret = new Uint8Array(32).fill(31), g = aGrid(secret), sent = [];
    const A = txWith(g, 0x51), B = txWith(g, 0x52, 8);
    assert.equal(await publish(g, A, secret, sent), 1);
    assert.equal(await publish(g, B, secret, sent), 1);
    assert.equal(await post(sent[0]), 409, 'A\'s own signed announcement posted again');
    await d.close();
    d = await start();
    assert.equal(await post(sent[0]), 409, 'nor after a restart');
    assert.equal(await post({ line: g.line, tx: txWith(g, 0x53, 8) }), 409, 'the restart forgets no signature');
    assert.deepEqual(await named(), [txidOf(B)]);
  } finally { await d.close(); }
});

test('#3767 a name nobody signed and this node never sees goes away after 30 minutes, the chain asked at most once in 10', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const minutes = (n) => t.mock.timers.tick(n * 60000);
  const path = join(mkdtempSync(join(tmpdir(), 'exp-3767-')), 'node.db');
  const mempool = new Set(), asked = [];
  let tip = 5000, mined = [], blocksRead = true;
  const start = () => serve(openStore(path), { plugins: HOSTED, port: 0, chainInMempool: async (txid) => { asked.push(txid); return mempool.has(txid); }, chainTip: async () => tip,
    chainBlockTxids: async (h) => { if (!blocksRead) throw new Error('no blocks'); return h === tip ? mined : []; } });
  let d = await start();
  const { post, publish, named, pending } = doors(() => `http://127.0.0.1:${d.port}`);
  try {
    const secret = new Uint8Array(32).fill(41);
    const g = aGrid(secret), older = aGrid(secret, { seriesCount: 28 });
    const fake = txWith(g, null, 0x42), late = txWith(older, 0x51), id = txidOf(fake), lateId = txidOf(late);
    assert.equal(await post({ line: g.line, tx: fake }), 200);
    assert.equal(await post({ line: older.line, tx: late }), 200);
    minutes(29);
    assert.equal(await post({ line: g.line, tx: fake }), 200, 'posted again: the 30 minutes run from the first time');
    assert.deepEqual(await named(), [id, lateId]);
    minutes(2);
    asked.length = 0;
    blocksRead = false; tip += 1;
    assert.deepEqual(await named(), [id, lateId], 'blocks this node cannot read say nothing');
    blocksRead = true; minutes(10);
    for (let i = 0; i < 5; i++) assert.deepEqual(await named(), []);
    tip += 1;
    assert.deepEqual(await pending(), []);
    assert.equal(asked.filter((x) => x === id).length, 2, 'asked once while the blocks were unread, once when they were read');
    assert.equal(await post({ line: g.line, tx: fake }), 200);
    assert.equal(await post({ line: g.line, tx: txWith(g, 0x55, 0x42) }), 409, 'a second made-up one does not start the 30 minutes again');
    assert.deepEqual(await named(), []);
    await d.close();
    d = await start();
    assert.deepEqual(await named(), [], 'nor does a restart');
    // an older publisher's transaction that arrives late is named again, and once seen stays
    mined = [lateId]; tip += 1; minutes(10);
    assert.deepEqual(await named(), [lateId]);
    mined = []; tip += 1; minutes(60);
    await d.close();
    d = await start();
    assert.deepEqual(await named(), [lateId]);
    // the creator's own announcement is named at once, and never goes
    assert.equal(await publish(g, txWith(g, 0x51), secret), 1);
    minutes(120);
    assert.deepEqual((await named()).sort(), [lateId, txidOf(txWith(g, 0x51))].sort());
  } finally { await d.close(); }
});

test('#3767 a version-40 grid stood against both already: a stranger\'s bytes, unsigned or forged, are never named - first or later', async () => {
  const mempool = new Set();
  for (const extra of [{}, { chainInMempool: async (txid) => mempool.has(txid) }]) {
    await withSeat(extra, async ({ post, publish, named }) => {
      const secret = new Uint8Array(32).fill(51), g = aGrid(secret, { protocolVersion: 40 });
      const fake = txWith(g, null, 0x42), real = txWith(g, 0x51), copied = txWith(g);
      assert.equal(await post({ line: g.line, tx: fake }), 422);
      assert.equal(await post({ line: g.line, tx: fake, sig: 'ab'.repeat(64) }), 403);
      assert.deepEqual(await named(), []);
      assert.equal(await publish(g, real, secret), 1);
      assert.equal(await post({ line: g.line, tx: copied }), 422);
      assert.deepEqual(await named(), [txidOf(real)]);
    });
  }
});
