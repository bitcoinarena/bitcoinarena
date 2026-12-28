// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6017: THE FILE THIS TREE SHIPS, not a stand-in: testnet4's pin and chain-<sha256>.bin as committed (tools/chain-base.mjs),
// read by the client against seats that hold exactly that chain. The mechanism's other cases: shipped-chain-6017.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';

import { blockHashOf, HEADER_BYTES } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { chainAnchorsFor } from '../src/directory.js';
import { CHAIN_BASES } from '../src/chain-base-compiled.js';
import * as H from '../src/headers.js';

const KEY = H.agreedChainKey(NETWORK_ID_TESTNET4), PIN = CHAIN_BASES[KEY], anchor = chainAnchorsFor(NETWORK_ID_TESTNET4);
const fileAt = PIN && new URL(`../../../src/arena-ui/chain-${PIN.sha256}.bin`, import.meta.url);
const file = fileAt && existsSync(fileAt) ? new Uint8Array(readFileSync(fileAt)) : null;
const real = file ? H.unpackChain(file) : [];
// blocks of our own on top of `previous` (easy bits, mined): a chain that left the shipped one
function run(n, previous) {
  const out = []; let prev = previous;
  for (let i = 0; i < n; i++) { const { header } = blockOf(hash256, [new Uint8Array(32).fill((7 + i) & 0xff)], { previous: prev }); out.push(header); prev = blockHashOf(header); }
  return out;
}
async function seat(body) {
  const seen = { asks: [], bytes: 0 };
  const s = createServer((req, res) => {
    const from = new URL(req.url, 'http://x').searchParams.get('from');
    const part = from === null ? body : body.subarray(Math.min(body.length, Number(from) * HEADER_BYTES));
    seen.asks.push(from); seen.bytes += part.length;
    res.writeHead(200, from === null ? {} : { 'x-arena-headers-from': from }); res.end(part);
  });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  return { get: H.httpProvider(`http://127.0.0.1:${s.address().port}/headers`), seen, close: () => { s.closeAllConnections(); return new Promise((ok) => s.close(ok)); } };
}
/** a browser that holds no chain, with the pins as compiled; `served` what comes back for the file's name; `seats` of them hold `chain` */
async function fresh(chain, { seats = 4, served = () => new Response(file) } = {}) {
  H.forgetAgreedChains(); H.setChainStore(null);
  const asked = [];
  H.setChainBases(null, async (url) => { asked.push(String(url)); return served(); });
  const body = Buffer.concat(chain.map((h) => Buffer.from(h)));
  const all = await Promise.all(Array.from({ length: seats }, () => seat(body)));
  try {
    const got = await H.agreedChain(all.map((s) => s.get), { anchor, keep: KEY, timeoutMs: 20000 });
    return { got, asked, asks: all.flatMap((s) => s.seen.asks), bytes: all.reduce((n, s) => n + s.seen.bytes, 0) };
  } finally { await Promise.all(all.map((s) => s.close())); H.setChainBases(null); H.forgetAgreedChains(); }
}
const wholes = (r) => r.asks.filter((x) => x === null).length;
const tipOf = (hs) => toHex(blockHashOf(hs[hs.length - 1]));

test('testnet4\'s chain is shipped: the pin, and the file it names, holding the anchor', () => {
  assert.ok(PIN, 'no chain is pinned for testnet4: every new browser reads it whole from the seats');
  assert.ok(file, 'the pinned file is in src/arena-ui');
  assert.equal(real.length, PIN.headers); assert.equal(file.length, 32 + PIN.headers * 48);
});

test('a new browser reads no seat whole: the file, and from each seat only what lies past it - on the login page\'s two seats and the lobby\'s four', async () => {
  for (const seats of [2, 4]) {
    const r = await fresh(real, { seats });
    assert.equal(r.got.ok, true, r.got.why); assert.equal(r.got.shippedBase, true); assert.equal(tipOf(r.got.headers), tipOf(real));
    assert.equal(wholes(r), 0, `${seats} seats`); assert.equal(r.bytes, seats * H.DELTA_BACK_BLOCKS * HEADER_BYTES);
    assert.match(r.asked[0], new RegExp(`chain-${PIN && PIN.sha256}\\.bin$`));
  }
});

test('the file damaged by one byte, cut short, or the file of another chain under its name: no base, the seats are read as without it', async () => {
  const flipped = file && file.slice(); if (flipped) flipped[file.length >> 1] ^= 1;
  const other = H.packChain(run(200, new Uint8Array(32)));
  for (const [what, bytes] of [['one wrong byte', flipped], ['cut short', file && file.slice(0, file.length - 48)], ['another chain', other]]) {
    const r = await fresh(real, { served: () => new Response(bytes) });
    assert.equal(r.got.ok, true, `${what}: ${r.got.why}`); assert.equal(r.got.shippedBase, undefined, what);
    assert.equal(tipOf(r.got.headers), tipOf(real), what); assert.equal(wholes(r), 1, what);
  }
});

test('a reorganisation below the file\'s end: the seats\' own chain is taken, at the price of reading it whole from one seat (kanban #7601)', async () => {
  const now = real.slice(0, real.length - 40).concat(run(60, blockHashOf(real[real.length - 41])));
  const r = await fresh(now);
  assert.equal(r.got.ok, true, r.got.why); assert.equal(tipOf(r.got.headers), tipOf(now), 'the file does not decide the tip');
  assert.equal(r.got.headers.length, now.length); assert.equal(r.got.deltaReads, 0); assert.equal(wholes(r), 1); assert.equal(r.got.agreed, 4);
});
