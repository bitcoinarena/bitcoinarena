// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A MARKET'S CODE AND READS ON A NODE (kanban #920): the sandbox attacked, the reader's address rules, the whole try
import { test } from 'node:test';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { marketSocket, SOCKET_MAX_BYTES, SOCKET_MESSAGES } from '../src/market-reader.js';
import assert from 'node:assert/strict';
import { runMarketCode } from '../src/market-sandbox.js';
import { publicLookup, readMarketSources, readPage, readSocket } from '../src/market-reader.js';
import { testMarket } from '../src/market-test.js';
import { marketUrlProblem, privateAddress } from '../../arena-protocol/src/market-check.js';
import { READ_MAX_BYTES } from '../src/market-reader.js';

const out = (code, reads = { a: 1 }, market = { outcomes: ['Yes', 'No'] }) => runMarketCode({ code, reads, market });

test('plain code answers from what it is handed', async () => {
  assert.deepEqual(await out('function decide(r, m) { return r.a > 0 ? m.outcomes[0] : m.outcomes[1]; }'), { ok: true, out: 'Yes' });
});

test('the sandbox holds', async () => {
  const absent = ['typeof process', 'typeof require', 'typeof fetch', 'typeof Date', 'typeof WebAssembly', 'typeof Function', 'typeof eval', 'typeof Math.random', 'typeof setTimeout', 'typeof console'];
  for (const x of absent) assert.equal((await out(`function decide() { return ${x}; }`)).out, 'undefined', x);
  const made = await out('function decide() { return (() => {}).constructor("return 1")(); }');
  // kanban #4871: the constructor is gone by identity now (`constructor` is Object's), so the call fails before any code is generated
  assert.equal(made.ok, false); assert.match(made.why, /Code generation|not a function/i);
  const host = await out('function decide() { return [].constructor.constructor("return process")(); }');
  assert.equal(host.ok, false);
});

test('a loop is stopped, memory is bounded, a throw is said', async () => {
  const t = Date.now();
  const loop = await runMarketCode({ code: 'function decide() { while (true) { } }' }, { limitMs: 300 });
  assert.equal(loop.ok, false); assert.match(loop.why, /Stopped/); assert.ok(Date.now() - t < 2000);
  const mem = await runMarketCode({ code: 'function decide() { const a = []; while (true) a.push(new Array(1e6).fill(1)); }' }, { limitMs: 20000 });
  assert.equal(mem.ok, false);
  assert.match((await out('function decide() { throw new Error("no"); }')).why, /no/);
});

test('private and local addresses are refused, before and after DNS', () => {
  for (const ip of ['127.0.0.1', '10.0.0.8', '192.0.2.18', '172.20.1.1', '100.64.1.1', '169.254.169.254', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0', '224.0.0.1']) assert.equal(privateAddress(ip), true, ip);
  for (const ip of ['1.1.1.1', '104.21.53.120', '2606:4700::1111', '172.32.0.1', '100.63.0.1']) assert.equal(privateAddress(ip), false, ip);
  // seat.internal, not seat.example.com: a public-looking name is a public host to marketUrlProblem (arena-protocol's own
  // market-source test lists a.example.org as one); only DNS can show it is ours, which readPage checks below (kanban #3919)
  for (const u of ['http://a.example/', 'https://localhost/', 'https://127.0.0.1/', 'https://seat.internal/', 'https://a:b@c.example/', 'https://[::1]/', 'https://192.0.2.18/']) assert.ok(marketUrlProblem(u), u);
  assert.equal(marketUrlProblem('https://api.binance.com/api/v3/time'), null);
  assert.equal(marketUrlProblem('wss://ws-feed.exchange.coinbase.com', true), null);
});

test('a name that resolves private is refused at the connection', async () => {
  await assert.rejects(readPage('https://example.com/', { lookup: (h, o, d) => d(new Error('that host is not public')) }), /not public/);
  await assert.rejects(new Promise((ok, no) => publicLookup('localhost', {}, (e) => (e ? no(e) : ok()))), /not public/);
});

test('reads are limited and named', async () => {
  assert.match((await readMarketSources([{}, {}, {}, {}])).why, /At most 3/);
  assert.match((await readMarketSources([{ id: '1a', url: 'https://a.example/' }])).why, /letters/);
  assert.match((await readMarketSources([{ id: 'a', url: 'http://a.example/' }])).why, /Only https/);
  assert.match((await readMarketSources([{ id: 'a', url: 'https://attacker.example/price' }])).why, /not a listed source/);
});

test('the whole try: read, check, run; each stage names its failure', async () => {
  const read = async () => ({ reads: { btc: { price: 5 } } });
  const parse = (await import('acorn').catch(() => null))?.parse;
  if (!parse) return;
  const ok = await testMarket({ code: 'function decide(reads, market) {\n  return reads.btc.price;\n}' }, { read, parse });
  assert.equal(ok.out, 5);
  assert.equal((await testMarket({ code: 'function decide() {\n  return eval("1");\n}' }, { read, parse })).stage, 'check');
  assert.equal((await testMarket({ code: 'function decide() {\n  throw new Error("x");\n}' }, { read, parse })).stage, 'run');
  assert.equal((await testMarket({}, { read: async () => ({ why: 'no' }) })).stage, 'read');
});

test('a URL rule runs in the sandbox as code does, and a hanging pattern is stopped', async () => {
  const { codeOfSource } = await import('../../arena-protocol/src/market-rule.js');
  const { MARKET_SOURCE_KIND, MARKET_READ, MARKET_RULE } = await import('../../arena-protocol/src/manifest.js');
  const source = { kind: MARKET_SOURCE_KIND.URL, reads: [{ id: 'page' }], read: MARKET_READ.JSON, path: 'data.amount', rule: MARKET_RULE.ABOVE, level: '100' };
  const run = (s, reads) => runMarketCode({ code: codeOfSource(s), reads, market: { outcomes: ['Yes', 'No'] } }, { limitMs: 500 });
  assert.equal((await run(source, { page: { data: { amount: '120.5' } } })).out, 'Yes');
  assert.equal((await run({ ...source, level: '200' }, { page: { data: { amount: '120.5' } } })).out, 'No');
  assert.match((await run({ ...source, path: 'data.none.x' }, { page: { data: {} } })).why, /no field/);
  const hang = await run({ ...source, read: MARKET_READ.PATTERN, path: '(a+)+$', rule: MARKET_RULE.FOUND }, { page: `${'a'.repeat(40)}!` });
  assert.equal(hang.ok, false); assert.match(hang.why, /Stopped/);
});

// kanban #7231: a socket read ends in an answer or a refusal of its own
test('a socket read answers for every address and every throw, and reads a plain address as before', async () => {
  const lookup = (host, options, done) => setImmediate(() => done(null, '1.1.1.1', 4));
  const socket = (said, { send = () => {} } = {}) => class { constructor() { setImmediate(() => { this.onopen(); for (const x of said) this.onmessage({ data: x }); this.onclose(); }); } send(x) { send(x); } close() {} };
  assert.deepEqual(await readSocket({ url: 'wss://feed.invalid/' }, { lookup, WS: socket(['{"p":1}']) }), [{ p: 1 }]);
  // the runtime's own WebSocket: it throws on a fragment, an empty one too
  for (const url of ['wss://feed.invalid/#x', 'wss://feed.invalid/#']) await assert.rejects(readSocket({ url }, { lookup, waitMs: 500 }), /fragment/);
  assert.match((await readMarketSources([{ id: 'feed', kind: 'ws', url: 'wss://feed.invalid/#x' }], { hosts: ['feed.invalid'], socket: { lookup, waitMs: 500 } })).why, /^feed: .*fragment/);
  const throwing = class { constructor() { throw new Error('the constructor refused'); } };
  await assert.rejects(readSocket({ url: 'wss://feed.invalid/' }, { lookup, WS: throwing }), /the constructor refused/);
  const init = 'function init(message, step) { return step === 0 ? "hello" : null; }';
  const shut = () => { throw new Error('the socket is shut'); };
  class Open { constructor() { setImmediate(() => this.onopen()); } send() { shut(); } close() {} }
  await assert.rejects(readSocket({ url: 'wss://feed.invalid/', init }, { lookup, WS: Open, waitMs: 5000 }), /the socket is shut/);
});

// kanban #7494: A SOCKET'S READ HAS A BYTE BOUND.
{
const MESSAGES = 48;
const lookup = (h, o, done) => done(null);
/** A feed that answers the subscription with order book snapshots of `size` bytes each, one a turn, until it is closed. */
function feed(size, sent) {
  const rows = Math.floor(size / 24);
  return class {
    constructor() { this.open = true; setImmediate(() => this.onopen && this.onopen()); }
    send(text) {
      sent.subscribe = text;
      let i = 0;
      const next = () => {
        if (!this.open || i >= MESSAGES) { if (this.open) this.onclose && this.onclose({ code: 1000 }); return; }
        const data = `{"type":"snapshot","n":${i++},"bids":[${Array.from({ length: rows }, (_, k) => `["${70000 + (k % 9999)}.01","0.${10000 + (k % 89999)}"]`).join(',')}]}`;
        sent.bytes += data.length;
        this.onmessage && this.onmessage({ data });
        setImmediate(next);
      };
      setImmediate(next);
    }
    close() { this.open = false; }
  };
}
const read = (WS) => readMarketSources([{ id: 'feed', kind: 'ws', url: 'wss://ws-feed.exchange.coinbase.com', subscribe: '{"type":"subscribe","channels":["level2_batch"]}' }], { socket: { WS, lookup } });

test('control: a feed of small messages is read whole', { timeout: 60000 }, async () => {
  const sent = { bytes: 0 }; const got = await read(feed(240, sent));
  assert.equal(got.reads.feed.length, MESSAGES);
});

test('a socket read takes no more than a few times what a page may be', { timeout: 100000 }, async () => {
  const sent = { bytes: 0 }, before = process.memoryUsage().heapUsed;
  const got = await read(feed(READ_MAX_BYTES, sent));
  const kept = got.reads ? got.reads.feed.length : 0, heap = (process.memoryUsage().heapUsed - before) / 1048576;
  console.log(`  taken ${(sent.bytes / 1048576).toFixed(1)} MB in ${MESSAGES} messages, kept ${kept}; heap grew ${heap.toFixed(0)} MB; ${got.why || 'the read stands'}`);
  assert.ok(sent.bytes <= 8 * READ_MAX_BYTES, `one socket read took ${(sent.bytes / 1048576).toFixed(1)} MB (a page is refused past 1 MB) and kept all ${kept} messages: heap +${heap.toFixed(0)} MB; the limit is 1000 messages of any size`);
});

// WHAT MUST STAY: a normal read ends by count, time or the far end's close, over the real 'ws' client a seat dials with
const resolved = (host, options, done) => setImmediate(() => done(null, '1.1.1.1', 4));
async function served(onSocket, options = {}) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', maxPayload: 1 << 22 });
  await once(wss, 'listening');
  wss.on('connection', (ws) => { ws.on('error', () => {}); onSocket(ws); });
  const here = (host, o, done) => (o && o.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4));
  const WS = function (url) { return marketSocket(`ws://127.0.0.1:${wss.address().port}`, here); };
  try { return await readSocket({ url: 'wss://feed.invalid/', subscribe: 'go' }, { lookup: resolved, WS, ...options }); }
  finally { for (const c of wss.clients) c.terminate(); wss.close(); }
}
const tick = (n) => JSON.stringify({ type: 'ticker', n, price: '77398.27', pad: 'x'.repeat(340) });   // as large as the feed's largest ticker

test('a socket read ends by the far end\'s close, by the count and by time, with what it got', { timeout: 60000 }, async () => {
  assert.deepEqual((await served((ws) => ws.on('message', () => { ws.send('{"a":1}'); ws.send('plain'); ws.close(); }))), [{ a: 1 }, 'plain']);
  const all = await served((ws) => ws.on('message', () => { for (let i = 0; i < 1500; i++) ws.send(tick(i)); }));
  assert.equal(all.length, SOCKET_MESSAGES, '1000 messages of the largest ticker are under the byte bound');
  assert.ok(all.length * Buffer.byteLength(tick(999)) < SOCKET_MAX_BYTES);
  assert.deepEqual(await served((ws) => ws.on('message', () => ws.send('{"a":1}')), { waitMs: 500 }), [{ a: 1 }]);
  assert.deepEqual(await served(() => {}, { waitMs: 200 }), []);
});

test('past the bound the read fails with its reason: many messages together, and one frame alone', { timeout: 60000 }, async () => {
  const big = 'y'.repeat(100000);
  await assert.rejects(served((ws) => ws.on('message', () => { for (let i = 0; i < 50; i++) ws.send(big); })), /its messages are over 4194304 bytes/);
  await assert.rejects(served((ws) => ws.on('message', () => ws.send('z'.repeat(SOCKET_MAX_BYTES + 1)))), /its messages are over 4194304 bytes/);
  assert.equal((await served((ws) => ws.on('message', () => { ws.send('z'.repeat(SOCKET_MAX_BYTES)); ws.close(); }))).length, 1, 'exactly the bound is taken');
});

// the level2 snapshot of Coinbase's BTC-USD alone was 1,024,441 bytes on 2026-12-27: a book that grows past 1 MiB is still read
test('one frame of 1.1 MB is read, one of 4.1 MB is refused with the reason; a page stays at 1 MiB', { timeout: 60000 }, async () => {
  const one = (size) => served((ws) => ws.on('message', () => { ws.send('z'.repeat(size)); ws.close(); }));
  assert.deepEqual((await one(1_100_000)).map((x) => x.length), [1_100_000]);
  await assert.rejects(one(4_300_000), /its messages are over 4194304 bytes/);
  assert.equal(READ_MAX_BYTES, 1048576);
});

test('a binary frame is read as the runtime\'s own WebSocket gave it', { timeout: 60000 }, async () => {
  assert.deepEqual(await served((ws) => ws.on('message', () => { ws.send(Buffer.from('{"a":1}'), { binary: true }); ws.close(); })), ['[object Blob]']);
});
}
