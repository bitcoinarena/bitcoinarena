// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5373: a chain that is still arriving is an answer, and the chain this client agreed is not read again.
//
// Daily play test 2026-12-17 18:28Z / 18:58Z: "only 0 of 4 providers gave a chain ... no answer in 10000 ms" in a busy tab, while
// curl read the same 1 MB of /headers in 0.6-2.0 s. The wait covered the whole body, and the round's committee and the endpoint's
// proof each read the whole chain again a minute after the client had agreed it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { blockHashOf, BITCOIN_MAINNET_GENESIS_HEADER } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import * as headersMod from '../src/headers.js';
import { agreedChain, httpProvider } from '../src/headers.js';
import { agreedChainFor } from '../src/committee.js';

// mainnet 499998-500000, as headers.test.js
const MAINNET = [
  '00000020c61dd21dd5f1c3d2e556d83f74ece599a256f658947434000000000000000000'
  + 'c11119defe5057e0b57a56e02ed4249746085414f4111daeeb7838a079aaf843bf09385a'
  + '45960018151b5421',
  '00000020ecf348128755dbeea5deb8eddf64566d9d4e59bc65d485000000000000000000'
  + '901f0d92a66ee7dcefd02fa282ca63ce85288bab628253da31ef259b24abe8a0470a385a'
  + '45960018e8d672f8',
  '000000201929eb850a74427d0440cf6b518308837566cd6d0662790000000000000000001f'
  + '6231ed3de07345b607ec2a39b2d01bec2fe10dfb7f516ba4958a42691c95316d0a385a45'
  + '9600185599fc5c',
].map(fromHex);
const ANCHOR = blockHashOf(MAINNET[0]);

/** A provider that sends one header every `gapMs` - a 1 MB answer in a busy tab, in small. `gapMs` null: never answers. */
async function trickling(headers, gapMs) {
  const s = createServer(async (req, res) => {
    if (gapMs === null) return;   // takes the connection and says nothing
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    for (const h of headers) { res.write(Buffer.from(h)); await new Promise((r) => setTimeout(r, gapMs)); }
    res.end();
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { server: s, url: `http://127.0.0.1:${s.address().port}/headers` };
}

// the whole answer takes longer than the wait, and each part comes half a second before it: a wait of 60 ms was over on a busy runner before
// the first byte came (kanban #7692)
const GAP_MS = 300, WAIT_MS = 800;

test('#5373 a chain still arriving is not cut at the wait: 3 headers 300 ms apart, wait 800 ms', async () => {
  const a = await trickling(MAINNET, GAP_MS), b = await trickling(MAINNET, GAP_MS);
  try {
    const got = await agreedChain([httpProvider(a.url), httpProvider(b.url)], { anchor: ANCHOR, timeoutMs: WAIT_MS });
    assert.equal(got.ok, true, got.why + ' ' + (got.refused || ''));
    assert.equal(got.headers.length, 3);
  } finally { a.server.closeAllConnections(); b.server.closeAllConnections(); a.server.close(); b.server.close(); }
});

test('#5373 a provider that never answers still stops at the wait', async () => {
  const a = await trickling(MAINNET, GAP_MS), b = await trickling(MAINNET, GAP_MS), c = await trickling(MAINNET, null);
  try {
    const t0 = Date.now();
    const got = await agreedChain([httpProvider(a.url), httpProvider(b.url), httpProvider(c.url)], { anchor: ANCHOR, timeoutMs: WAIT_MS });
    assert.equal(got.ok, true, got.why);
    assert.match(got.refused.join('; '), /provider 2: (no answer in 800 ms|not waited for any longer: enough others agree)/);
    assert.ok(Date.now() - t0 < 10000);
  } finally { for (const x of [a, b, c]) { x.server.closeAllConnections(); x.server.close(); } }
});

test('#5373 with two seats alone, one that never answers is waited for the plain limit, and there is no chain', async () => {
  for (const silentFirst of [false, true]) {
    const a = await trickling(MAINNET, 5), c = await trickling(MAINNET, null), t0 = Date.now();
    try {
      const got = await agreedChain((silentFirst ? [c, a] : [a, c]).map((x) => httpProvider(x.url)), { anchor: ANCHOR, timeoutMs: 300 }); assert.equal(got.ok, false); assert.match(got.why, /only 1 of 2 providers gave a chain/);
      assert.match(got.refused, /no answer in 300 ms/); assert.ok(Date.now() - t0 >= 295, 'not given up before its time');
    } finally { for (const x of [a, c]) { x.server.closeAllConnections(); x.server.close(); } }
  }
});

test('#5373 a provider that tells no progress has the whole wait, as before', async () => {
  const slow = (ms) => { const f = () => new Promise((r) => setTimeout(() => r(MAINNET), ms)); f.tag = `slow${ms}`; return f; };
  const got = await agreedChain([slow(120), slow(121)], { anchor: ANCHOR, timeoutMs: 60 });
  assert.equal(got.ok, false);
  assert.match(got.refused, /no answer in 60 ms/);
});

test('#5373 the round\'s committee takes the chain the client agreed at the door, without reading again', async () => {
  assert.equal(typeof headersMod.keepAgreedChain, 'function', 'headers.js keeps no agreed chain');
  // genesis plus one block mined on it, the way discovery.test.js builds a chain the mainnet anchor holds
  const { header } = blockOf(hash256, [new Uint8Array(32).fill(7)], { previous: blockHashOf(BITCOIN_MAINNET_GENESIS_HEADER) });
  const both = () => [BITCOIN_MAINNET_GENESIS_HEADER, header];
  const p1 = () => both(); p1.tag = 'https://one.example';
  const p2 = () => both(); p2.tag = 'https://two.example';
  headersMod.setKnownSources([p1.tag, p2.tag]);   // the two are nodes this page knows, as on the real page (kanban #7064)
  const chain = await agreedChain([p1, p2], { anchor: blockHashOf(BITCOIN_MAINNET_GENESIS_HEADER) });
  assert.equal(chain.ok, true, chain.why);
  headersMod.forgetAgreedChains();
  const networkId = new Uint8Array(32).fill(1);   // a network that anchors on Bitcoin's genesis (not testnet4, not regtest)
  headersMod.keepAgreedChain(headersMod.agreedChainKey(networkId), chain);

  let reads = 0;
  const fetcher = async () => { reads++; throw new Error('no network in this test'); };
  const contract = { networkId, censusHeight: 1, committeeTimeMs: 1000000000000 };
  const got = await agreedChainFor(contract, ['https://seat1.example', 'https://seat2.example'], { fetcher });
  assert.equal(got.ok, true, got.why);
  assert.equal(reads, 0, 'the committee read the chain again');
  assert.equal(got.firstHeight, 0);
  assert.equal(toHex(blockHashOf(got.chain.headers[1])), toHex(blockHashOf(header)));

  // a kept chain that does not hold the round's census is no answer: read again (and here refused, with no network)
  const later = await agreedChainFor({ ...contract, censusHeight: 5 }, ['https://seat1.example', 'https://seat2.example'], { fetcher });
  assert.equal(later.ok, false);
  assert.ok(reads > 0);
  headersMod.forgetAgreedChains();
});
