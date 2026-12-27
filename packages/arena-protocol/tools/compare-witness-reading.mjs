// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// tx.js witnessRunsOf against the plain reading (plain-witness-reading.mjs), over the blocks of a chain copy (kanban #6996): for every transaction with a
// commitment, the signed bodies both layouts read, in order. Never against a node a seat uses.
// usage: node tools/compare-witness-reading.mjs <bitcoind rpc url> <cookie file> <from height> [to height]
// Ends 0 only when every transaction reads the same. One whose plain reading joins more than PLAIN_MOST bytes is not compared, named and counted (exit 3).
import { readFileSync } from 'node:fs';
import { parseTransaction, commitmentsOf, witnessRunsOf } from '../src/tx.js';
import { splitBlock } from '../src/block.js';
import { fromHex, toHex } from '../src/hash.js';
import { plainRuns, plainBytes, readings } from './plain-witness-reading.mjs';

const [url, cookie, from, to] = process.argv.slice(2), PLAIN_MOST = 1e9;
if (!url || !cookie || !/^\d+$/.test(from || '')) { console.error('usage: node tools/compare-witness-reading.mjs <bitcoind rpc url> <cookie file> <from height> [to height]'); process.exit(2); }
const auth = 'Basic ' + Buffer.from(readFileSync(cookie, 'utf8').trim()).toString('base64');
const rpc = async (method, params = []) => { const r = await (await fetch(url, { method: 'POST', headers: { authorization: auth }, body: JSON.stringify({ jsonrpc: '1.0', id: 1, method, params }), signal: AbortSignal.timeout(60000) })).json(); if (r.error) throw new Error(`${method}: ${r.error.message}`); return r.result; };
const n = { blocks: 0, transactions: 0, committing: 0, own: 0, ancestor: 0, different: 0, notCompared: 0 }; let slowest = { ms: 0 };
const last = to === undefined ? await rpc('getblockcount') : Number(to);
for (let h = Number(from); h <= last; h++) {
  const { transactions } = splitBlock(fromHex(await rpc('getblock', [await rpc('getblockhash', [h]), 0]))); n.blocks++;
  for (const raw of transactions) {
    n.transactions++; const tx = parseTransaction(raw); if (!commitmentsOf(tx).length || !tx.segwit) continue; n.committing++;
    const name = toHex(Uint8Array.from(tx.txid).reverse()), t = performance.now(), got = readings(witnessRunsOf(tx)), ms = performance.now() - t; if (ms > slowest.ms) slowest = { ms: Math.round(ms), height: h, txid: name };
    n.own += got.own.length; n.ancestor += got.ancestor.length;
    if (plainBytes(tx) > PLAIN_MOST) { n.notCompared++; console.log('NOT COMPARED', h, name, JSON.stringify(tx.witnesses.map((s) => s.length))); continue; }
    if (JSON.stringify(readings(plainRuns(tx))) !== JSON.stringify(got)) { n.different++; console.log('DIFFERENT', h, name); }
  }
  if (h % 1000 === 0) console.log(new Date().toISOString(), h, JSON.stringify(n));
}
console.log('END', JSON.stringify({ from: Number(from), to: last, ...n, slowest })); process.exit(n.different ? 1 : n.notCompared ? 3 : 0);
