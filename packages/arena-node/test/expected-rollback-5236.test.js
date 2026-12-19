// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A REPLACED PUBLICATION DOES NOT COME BACK (kanban #5236, defect 1 of the #157 port review): POST /expected replaces a grid's kept
// publication with a fee raise of it - on a seat that reads no chain, any announcement spending one of the kept one's coins. The old
// publication spends the same coins, so posting it again (anyone can: the line and the bytes are public) put the seat back on a txid that
// was replaced and never confirms (A -> B -> A). The txids a kept publication replaced are kept with it; one of them comes back only on
// this node's chain's word (a seat that reads none: never).
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { joinedWithLock } from './lock-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { parseSeriesLine, seriesLineOf } from '../src/series-line.js';
import { seriesId, seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { seriesCreatorMessage } from '../../arena-protocol/src/creator.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';

// the line of Up/Down grid 8f8cb429 (testnet4, 2026-10-20), moved a day past now and signed again by a test creator
const LIVE = '0100031060078b1d4458b32c47aa68279f2260ad8e731ae365ce3f22260dbdc92d7a15fa9a348f9ac4441a05e8ee134d4f3615c758e907626539ef453107e306aaef7200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001a15a416e80000001a15a416e8000000000000927c001337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e0000020f0000001400a5dc55c1ffef31fae9b7450fb687334675089bb33aea54c667e233c9b3c23779000265c100000006a12c0737cfc2bceb017bd214211880bc3c952e5604cc9753ccd82f9a66985c5f000001a15a0db25c0012626974636f696e2d626c6f636b2d6861736800070016687474703a2f2f3132372e302e302e313a33313232310016687474703a2f2f3132372e302e302e313a33313233310016687474703a2f2f3132372e302e302e313a33313234310016687474703a2f2f3132372e302e302e313a33313235310016687474703a2f2f3132372e302e302e313a33313236310016687474703a2f2f3132372e302e302e313a33313237310016687474703a2f2f3132372e302e302e313a3331323831070700000000000186a0000000000000c3501338000003e800000028000000140000001e000000960000000003040000c2583bce50d8c799bb9cb271ebc27e1224b5e1a579a2a138136b9faff7651ba87855492db3b8219967393eb93547d8a79a0deb2938f18059d7915231c146f758ab01debbf0fd2b0dea38523c3158251779b6bd8de0395f2e380cd2f03f8042cd7d53fc29005a2ff8fa0281a276f2604e6f086e80038c31936e693f891d6e21a45b010001000000000000c350000000000000c350c14326d2016d234f867dc5ddd7e52012c20978467b2b9a378b04df660899c22e89 grid period=900000 count=29 creator=575418c15f250d023ec459309e45f054d15996c478300d80001ca868b6ab5765894a4069a15432524e85ac944fbaed1c58dc9d8b0c9bb5e89512f6c171e50376';
function aGrid(secret, over = {}) {
  const t = parseSeriesLine(LIVE);
  const shift = BigInt(Date.now() + 86400000) - t.startTimeMs;
  // a game the test seat hosts (kanban #1378: a seat keeps only grids of games it hosts)
  const u = { ...t, gameId: [...HOSTED.values()][0].gameId, startTimeMs: t.startTimeMs + shift, entryCloseMs: t.entryCloseMs + shift, committeeTimeMs: t.committeeTimeMs + shift, creatorPubkey: schnorr.getPublicKey(secret), ...over };
  delete u.creatorSignature;
  const sid = seriesId(u);
  u.creatorSignature = schnorr.sign(seriesCreatorMessage(sid), secret);
  return { line: seriesLineOf(u, encodeRoundContract), sid, t: u };
}
// a one-input transaction spending coin 07..07:0 whose outputs are `scripts` (each 0 sat) - every one a fee raise of the others
function txWith(scripts) {
  const le = (n, k) => { const b = Buffer.alloc(k); b.writeUIntLE(n, 0, k); return b; };
  const outs = scripts.map((s) => Buffer.concat([Buffer.alloc(8), Buffer.from([s.length]), Buffer.from(s)]));
  return Buffer.concat([le(2, 4), Buffer.from([1]), Buffer.alloc(32, 7), le(0, 4), Buffer.from([0]), Buffer.from([0xff, 0xff, 0xff, 0xff]),
    Buffer.from([outs.length]), ...outs, le(0, 4)]).toString('hex');
}

test('#5236 a chain-less seat: A replaced by its fee raise B, then A posted again - refused, the seat keeps naming B', async () => {
  const s = await joinedWithLock({});
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = async (body) => { const r = await fetch(base + '/expected', { method: 'POST', body: JSON.stringify(body) }); return [r.status, await r.json()]; };
    const named = async () => (await (await fetch(base + '/expected')).json()).expected.map((e) => e.publication.txid);
    const { line, sid } = aGrid(new Uint8Array(32).fill(9));
    const A = txWith([seriesPublicationOutput(sid).script, Uint8Array.from([0x51])]);
    const B = txWith([seriesPublicationOutput(sid).script]);
    const C = txWith([seriesPublicationOutput(sid).script, Uint8Array.from([0x52])]);
    const idOf = (hex) => Buffer.from(parseTransaction(Buffer.from(hex, 'hex')).txid).reverse().toString('hex');
    const [as] = await post({ line, tx: A });
    const [bs] = await post({ line, tx: B });
    assert.deepEqual([as, bs], [200, 200]);
    assert.deepEqual(await named(), [idOf(B)]);
    const [back, bb] = await post({ line, tx: A });
    console.log(`#5236 A -> B -> A on a chain-less seat: ${back} ${bb.why || ''}; named ${(await named()).map((x) => x.slice(0, 16))}`);
    assert.equal(back, 409, 'the replaced publication A does not replace its successor B');
    assert.match(bb.why, /replaced/);
    assert.deepEqual(await named(), [idOf(B)], 'the seat still names B');
    // a new fee raise C still replaces B; then neither A nor B comes back
    const [cs] = await post({ line, tx: C });
    assert.equal(cs, 200);
    const [a2] = await post({ line, tx: A });
    const [b2] = await post({ line, tx: B });
    assert.deepEqual([a2, b2], [409, 409]);
    assert.deepEqual(await named(), [idOf(C)]);
  } finally { await s.d.close(); }
});

test('#5236 a chain-reading seat: a replaced publication comes back only when the chain holds it and not its successor', async () => {
  const pool = new Set();
  const s = await joinedWithLock({ chainInMempool: async (txid) => pool.has(txid) });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = async (body) => { const r = await fetch(base + '/expected', { method: 'POST', body: JSON.stringify(body) }); return [r.status, await r.json()]; };
    const named = async () => (await (await fetch(base + '/expected')).json()).expected.map((e) => e.publication.txid);
    const { line, sid } = aGrid(new Uint8Array(32).fill(9));
    const A = txWith([seriesPublicationOutput(sid).script, Uint8Array.from([0x51])]);
    const B = txWith([seriesPublicationOutput(sid).script]);
    const idOf = (hex) => Buffer.from(parseTransaction(Buffer.from(hex, 'hex')).txid).reverse().toString('hex');
    pool.add(idOf(A));
    assert.equal((await post({ line, tx: A }))[0], 200);
    pool.delete(idOf(A)); pool.add(idOf(B));
    assert.equal((await post({ line, tx: B }))[0], 200);
    // A is in no mempool: refused
    assert.equal((await post({ line, tx: A }))[0], 409);
    assert.deepEqual(await named(), [idOf(B)]);
    // the chain took A back (B dropped): A comes back on that word
    pool.delete(idOf(B)); pool.add(idOf(A));
    const [st, got] = await post({ line, tx: A });
    assert.equal(st, 200, JSON.stringify(got));
    assert.deepEqual(await named(), [idOf(A)]);
  } finally { await s.d.close(); }
});
