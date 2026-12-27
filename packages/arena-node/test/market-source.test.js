// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A MARKET'S CODE AND READS ON A NODE (kanban #920): the sandbox attacked, the reader's address rules, the whole try
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runMarketCode } from '../src/market-sandbox.js';
import { publicLookup, readMarketSources, readPage, readSocket } from '../src/market-reader.js';
import { testMarket } from '../src/market-test.js';
import { marketUrlProblem, privateAddress } from '../../arena-protocol/src/market-check.js';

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
