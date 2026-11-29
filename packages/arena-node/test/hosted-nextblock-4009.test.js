// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NEXT BLOCK HOSTED ASKS NOBODY OUTSIDE THE ROUND (kanban #4009, ruling 12099 on #3980 (1), spec §25B.3): every address the pinned build asks
// the world for - measured in the #3980 runs: Unity's analytics, Binance's, Bybit's and OKX's sockets, Binance's klines, three Esplora
// explorers - is outside; what the game shows of it is answered from the round's seats (the committee's price, the seats' headers) in the
// shapes the build reads; the committee's price script is the client's own file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { clientHtml, treeAssets } from '../../../tools/hosted-nextblock/client.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const plain = (r) => (r && typeof r === 'object' ? JSON.parse(JSON.stringify(r)) : r);
function shell() {
  const W = {};
  runInNewContext(readFileSync(join(ROOT, 'tools/hosted-nextblock/shell.js'), 'utf8'), { window: W, URL, btoa, globalThis: W });
  return Object.fromEntries(Object.entries(W.NB_HOSTED).map(([k, f]) => [k, (...a) => plain(f(...a))]));
}
const PLAY = 'http://127.0.0.1:20100/play/' + 'ab'.repeat(32);
const INSIDE = ['http://127.0.0.1:20100', 'http://127.0.0.1:20110', 'https://n2.example'];

test('#4009 every outside address the pinned build asked for in the #3980 runs is outside; this node and the seats are inside', () => {
  const N = shell();
  // the hosts the play policy refused in e3980g/e3980h (browser.json csp), each with the path it was asked at
  const asked = {
    'https://config.uca.cloud.unity3d.com/': 'none', 'https://cdp.cloud.unity3d.com/v1/events': 'none',
    'wss://stream.binance.com:9443/stream?streams=btcusdt@aggTrade/btcusdt@ticker': 'spot', 'wss://fstream.binance.com/market/ws/!forceOrder@arr': 'none',
    'wss://dstream.binance.com/market/stream?streams=!forceOrder@arr': 'none', 'wss://stream.bybit.com/v5/public/linear': 'none', 'wss://ws.okx.com:8443/ws/v5/public': 'none',
    'wss://mempool.space/api/v1/ws': 'none', 'https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1s&limit=320': 'klines',
  };
  for (const host of ['mempool.space', 'mempool.emzy.de', 'blockstream.info']) {
    asked[`https://${host}/api/blocks/tip/height`] = 'tip'; asked[`https://${host}/api/v1/blocks`] = 'blocks';
    for (const p of ['/api/mempool', '/api/v1/fees/mempool-blocks', '/api/v1/fees/recommended', '/api/v1/mining/hashrate/3d', '/api/mempool/recent']) asked[`https://${host}${p}`] = 'none';
  }
  asked['https://mempool.space/testnet4/api/blocks/tip/height'] = 'tip';
  for (const [url, kind] of Object.entries(asked)) assert.deepEqual(N.outsideOf(url, PLAY, INSIDE), { kind, host: new URL(url).host }, url);
  assert.equal(N.outsideOf('https://example.org/x', PLAY, INSIDE).kind, 'none', 'and anything else');
  for (const url of ['/asset/' + '11'.repeat(32), 'StreamingAssets/aa/settings.json', 'http://127.0.0.1:20110/price-samples?round=1', 'ws://127.0.0.1:20110/',
    'wss://n2.example/ws', 'https://n2.example/headers', 'data:text/plain,1', 'blob:http://127.0.0.1:20100/1'])
    assert.equal(N.outsideOf(url, PLAY, INSIDE), null, url);
  assert.equal(N.outsideOf('http://127.0.0.1:20120/headers', PLAY, INSIDE).kind, 'none', 'a node that is no seat of the round is outside too');
});

// LiveTape.FromKlines (unity-proto/Assets/Scripts/Blwp/LiveTape.cs), as written: the 64 closes on the 5 s marks ending at the newest kline
function fromKlines(json) {
  const re = /\[(\d+),"([0-9.]+)","([0-9.]+)","([0-9.]+)","([0-9.]+)"/g; const open = [], close = [];
  for (const m of json.matchAll(re)) { open.push(Number(m[1])); close.push(Number(m[5])); }
  if (!open.length || open[open.length - 1] - open[0] < 63 * 5000) return null;
  const out = []; let j = 0;
  for (let k = 0; k < 64; k++) { const at = open[open.length - 1] - (63 - k) * 5000; while (j + 1 < open.length && open[j + 1] <= at) j++; out.push(close[j]); }
  return out;
}

test('#4009 the committee\'s price in the shapes the build reads: klines for the tape, the spot stream\'s ticker for the chart', () => {
  const N = shell();
  const cents = Array.from({ length: 64 }, (_, i) => 9000000 + i * 137);
  const k = N.klinesOf(cents, 1795940000123);
  assert.deepEqual(fromKlines(k), cents.map((c) => c / 100), 'the build takes the committee\'s 64 prices, in order');
  assert.equal(JSON.parse(k).at(-1)[0], 1795940000000);
  const t = JSON.parse(N.tickerOf(9012345));
  assert.deepEqual([t.data.e, t.data.c], ['24hrTicker', '90123.45'], 'MarketFeed.HandleSpot reads "e" and "c" of "data"');
});

test('#4009 the chain from the seats\' headers: a header\'s fields, and heights from the anchor the agreed chain holds', () => {
  const N = shell();
  // regtest's genesis block header
  const g = Buffer.from('0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4adae5494dffff7f2002000000', 'hex');
  const id = Buffer.from(createHash('sha256').update(createHash('sha256').update(g).digest()).digest()).reverse().toString('hex');
  assert.equal(id, '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206');
  const f = N.headerOf(new Uint8Array(g));
  assert.deepEqual(f, { version: 1, previousblockhash: '00'.repeat(32), merkle_root: '4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b',
    timestamp: 1296688602, bits: 0x207fffff, nonce: 2 });
  assert.equal(N.heightsOf([id, 'aa'.repeat(32)]), 0, 'regtest: the genesis is height 0');
  assert.equal(N.heightsOf(['bb'.repeat(32), '000000000071bdcfebf7356cac050858e1044bbbbeb10705bba51052da193495']), 153999, 'testnet4: its compiled-in block is 154000');
  assert.equal(N.heightsOf(['cc'.repeat(32)]), null, 'a chain without an anchor has no heights');
});

test('#4009 the committee\'s price script is the client\'s own file, loaded before the shell', () => {
  const t = treeAssets(), html = clientHtml().toString('utf8');
  const at = (hash) => html.indexOf(`/asset/${hash}`);
  assert.ok(at(t.prices.hash) > 0 && at(t.prices.hash) < at(t.shell.hash), 'prices.js before shell.js');
  const W = {};
  runInNewContext(t.prices.bytes.toString('utf8'), { window: W, Map, Set, console, setInterval: () => 0, clearInterval: () => {} });
  assert.equal(typeof W.ARENA_PRICES.watch, 'function'); assert.equal(typeof W.ARENA_PRICES.wrap, 'function');
});
