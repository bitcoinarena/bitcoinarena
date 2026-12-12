// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4687 (wf20 c1-outsider-attest-1): POST /polymarket/books (public, no key; server.js mounts createPolymarketRouter on every path under
// /polymarket/ with the seat's 8 MiB read()) walks EVERY element of the body's array - ~60,000 copies of one live market's token_id fit
// in the body limit - and for each decodes the token, reads the market and its cleared ledger, builds the book and sha256-hashes its JSON,
// all synchronously on the seat's one event loop, then answers one book per element. One stranger's POST blocks the seat (every other
// door, the order batches, its signer duties) and makes it build an answer of tens of MB; a few in parallel take the seat down.
// The router is driven here as server.js builds it, with the seat's market and ledger as plain stubs (the lock-round fixture needs the
// nextblock package, which this tree does not carry).
// SAFE BEHAVIOUR: the token list of one request is bounded (refused, or cut to a small number of books).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createPolymarketRouter, tokenIdOf } from '../src/polymarket.js';
import { YES } from '../../arena-protocol/src/order-book.js';

const RID = 'ab'.repeat(32);
const NOW = 1_800_000_000_000;

function seat() {
  // one live Up/Down market: entries close an hour from now; its ledger has a few resting buys on both sides, as a busy book does
  const contract = { entryCloseMs: BigInt(NOW + 3600000), startTimeMs: BigInt(NOW - 60000), committeeTimeMs: BigInt(NOW - 120000), nodes: [{}, {}], federationId: new Uint8Array(32) };
  const manifest = { gameName: 'btc-updown-15m', outcomes: ['Up', 'Down'], marketTerms: {} };
  const buys = [];
  for (let c = 1; c < 100; c += 4) buys.push({ price: BigInt(c) * 1000n, netMsat: 50_000n, outcome: c % 2 });
  const ledger = { ok: true, batches: [{ k: 1, price: 55000n, fills: [], batchId: 'cd'.repeat(32) }], positions: [], resting: { buys: [], sells: [] }, levels: { buys, sells: [] } };
  const orderBook = { market: (rid) => (Buffer.from(rid).toString('hex') === RID ? { ok: true, contract, manifest, feeBps: 100 } : { ok: false }),
    cleared: () => ledger, recentRounds: () => [{ round: RID }], cutoffOf: (k) => BigInt(NOW - 1000 * k) };
  const round = { now: () => NOW, entriesOf: () => [], entry: () => null, db: { prepare: () => ({ get: () => null }) } };
  const read = (req, max = 8 * 1024 * 1024) => new Promise((resolve, reject) => { const parts = []; let n = 0;
    req.on('data', (d) => { n += d.length; if (n > max) reject(new Error('too big')); else parts.push(d); }); req.on('end', () => resolve(Buffer.concat(parts))); req.on('error', reject); });
  const router = createPolymarketRouter({ round, orderBook, hosted: [], read, marketWindowFor: () => null, outcomeOf: () => null, listRounds: async () => [RID] });
  return http.createServer(async (req, res) => { const url = new URL(req.url, 'http://x'); if (!(await router.handle(req, res, url))) { res.writeHead(404); res.end(); } });
}

test('POST /polymarket/books with tens of thousands of copies of one token is bounded: the seat does not build one book per copy', async () => {
  const server = seat();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/polymarket`;
  const up = tokenIdOf(RID, YES);
  try {
    const one = await (await fetch(`${base}/books`, { method: 'POST', body: JSON.stringify([{ token_id: up }]) })).json();
    assert.equal(one.length, 1, 'the live market has a book');
    // a small list with a repeated token still answers, each distinct token's book once
    const few = await (await fetch(`${base}/books`, { method: 'POST', body: JSON.stringify([{ token_id: up }, { token_id: up }, { token_id: up }]) })).json();
    assert.equal(few.length, 1, 'a repeated token is one book');
    const N = 60000;
    const body = `[${Array(N).fill(JSON.stringify({ token_id: up })).join(',')}]`;
    assert.ok(body.length < 8 * 1024 * 1024, 'within the seat\'s body limit');
    const t0 = Date.now();
    const posted = fetch(`${base}/books`, { method: 'POST', body });
    // a bystander's GET /time sent while the seat works the stranger's list
    await new Promise((r) => setTimeout(r, 30));
    const tb = Date.now();
    const bystander = fetch(`${base}/time`).then(() => Date.now() - tb);
    const r = await posted;
    const text = await r.text();
    const ms = Date.now() - t0, waited = await bystander;
    let books = null; try { books = JSON.parse(text); } catch { books = null; }
    const built = Array.isArray(books) ? books.length : 0;
    console.log(`POST /books of ${N} copies (${(body.length / 1e6).toFixed(1)} MB in): status ${r.status}, ${built} books, ${(text.length / 1e6).toFixed(1)} MB out, ${ms} ms; a bystander's GET /time waited ${waited} ms`);
    assert.ok(built <= 1000, `one stranger's POST made the seat build ${built} books (${(text.length / 1e6).toFixed(1)} MB) in ${ms} ms, a bystander waiting ${waited} ms`);
  } finally { server.close(); }
});
