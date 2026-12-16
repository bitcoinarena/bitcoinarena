// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4064: a seat opened 330-410 new TCP connections a second to the one host 21 census seats sit behind, and the home router's
// connection table filled. The process's one dialer (peer-dial.js) now holds new connections to one host:port under a ceiling, cools a host
// down after failures at connect, gives each address 2 s before the next, and reports a host (and fetch-routes.js a lane) asked too often,
// with the call sites that asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { createPeerDialer, dialerAgent, callerOf, DIRECT_ATTEMPT_MS, HOST_OPENS_PER_SECOND, HOST_BURST_SECONDS } from '../src/peer-dial.js';
import { cappedFetch } from '../src/fetch-routes.js';

const listen = (srv, port = 0) => new Promise((ok, no) => { srv.once('error', no); srv.listen(port, '127.0.0.1', () => ok(srv.address().port)); });
const closedPort = async () => { const s = net.createServer(); const p = await listen(s); await new Promise((ok) => s.close(ok)); return p; };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
// a name that resolves to 127.0.0.1, counting its lookups (one lookup = one direct connection attempt)
const lookupLocal = () => { const f = (host, opts, cb) => { if (typeof opts === 'function') { cb = opts; opts = {}; } f.calls++; if (opts && opts.all) cb(null, [{ address: '127.0.0.1', family: 4 }]); else cb(null, '127.0.0.1', 4); }; f.calls = 0; return f; };
const counting = async () => {
  const socks = []; let accepted = 0;
  const srv = net.createServer((c) => { accepted++; socks.push(c); c.on('error', () => {}); });
  const port = await listen(srv);
  return { port, accepted: () => accepted, close: () => { for (const c of socks) c.destroy(); return new Promise((ok) => srv.close(ok)); } };
};

test('#4064 the defaults: 8 new connections a second to one host, each address given 2 s; the operator may move both', () => {
  assert.equal(HOST_OPENS_PER_SECOND, 8);
  assert.equal(DIRECT_ATTEMPT_MS, 2000);
  assert.equal(HOST_BURST_SECONDS, 4, 'a burst of 32: a cold lock-set window of 21 seats behind one name opens at once (review)');
  const d = createPeerDialer({ proxies: 'off', env: {}, log: () => {} });
  assert.deepEqual(d.status().ceiling, { perSecond: 8, attemptMs: 2000 });
  const e = createPeerDialer({ proxies: 'off', env: { ARENA_DIAL_HOST_PER_SECOND: '3', ARENA_DIAL_ATTEMPT_MS: '1500' }, log: () => {} });
  assert.deepEqual(e.status().ceiling, { perSecond: 3, attemptMs: 1500 });
});

test('#4064 the ceiling: a burst of dials to one host waits its turn, the rest fail without a socket', async () => {
  const srv = await counting();
  const d = createPeerDialer({ proxies: 'off', lookup: lookupLocal(), log: () => {}, limits: { hostPerSecond: 5, burstSeconds: 2, openWaitMs: 1000, waitingMost: 3, reportMs: 0 } });
  const t0 = Date.now();
  const res = await Promise.allSettled(Array.from({ length: 20 }, () => d.dial({ host: 'peer.test', port: srv.port }).then((s) => { const at = Date.now() - t0; s.destroy(); return at; })));
  const ok = res.filter((r) => r.status === 'fulfilled').map((r) => r.value).sort((a, b) => a - b);
  const limited = res.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 13, 'a burst of 2 x 5, then the 3 that waited');
  assert.equal(limited.length, 7);
  for (const r of limited) assert.equal(r.reason.code, 'EARENA_DIAL_LIMITED');
  assert.ok(ok[12] >= 450, `the waiting ones were let through at 5 a second, not at once (last after ${ok[12]} ms)`);
  await sleep(50);
  assert.equal(srv.accepted(), 13, 'a dial over the ceiling opened no connection');
  assert.equal(d.status().counts.hostLimited, 7);
  // another host has its own ceiling
  const other = await counting();
  const s = await d.dial({ host: 'other.test', port: other.port }); s.destroy();
  await srv.close(); await other.close();
});

test('#4064 the seat\'s own services (loopback, private, route targets) are not held to the ceiling: they pass no router', async () => {
  const srv = await counting();
  const d = createPeerDialer({ proxies: 'off', log: () => {}, operator: () => new Set(['bitcoind.route']), lookup: lookupLocal(), limits: { hostPerSecond: 1, waitingMost: 0, reportMs: 0 } });
  for (const host of ['127.0.0.1', 'localhost', 'bitcoind.route']) {
    const res = await Promise.all(Array.from({ length: 10 }, () => d.dial({ host, port: srv.port }).then((s) => { s.destroy(); return true; })));
    assert.equal(res.length, 10, host);
  }
  await sleep(50);
  assert.equal(srv.accepted(), 30);
  assert.equal(d.status().counts.hostLimited, 0);
  await srv.close();
});

test('#4064 a loop asking a slow host 200 times a second opens no more than the ceiling', async () => {
  const srv = await counting();
  const d = createPeerDialer({ proxies: 'off', lookup: lookupLocal(), log: () => {}, limits: { openWaitMs: 300, reportMs: 0 } });
  const asks = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 1500) { asks.push(d.dial({ host: 'slow.test', port: srv.port }).then((s) => s.destroy(), () => {})); await sleep(5); }
  await Promise.all(asks);
  const secs = (Date.now() - t0) / 1000;
  assert.ok(asks.length > 150, `asked ${asks.length} times`);
  assert.ok(srv.accepted() <= HOST_BURST_SECONDS * HOST_OPENS_PER_SECOND + Math.ceil(HOST_OPENS_PER_SECOND * secs) + 1, `${srv.accepted()} connections in ${secs.toFixed(1)} s`);
  await srv.close();
});

test('#4064 a host that fails at connect cools down, doubling; a connection that works ends it', async () => {
  const port = await closedPort();
  const lookup = lookupLocal();
  const d = createPeerDialer({ proxies: 'off', lookup, log: () => {}, limits: { coolAfter: 3, coolFirstMs: 300, coolMostMs: 2000, reportMs: 0 } });
  for (let i = 0; i < 3; i++) await assert.rejects(d.dial({ host: 'down.test', port }), { code: 'ECONNREFUSED' });
  assert.equal(lookup.calls, 3);
  await assert.rejects(d.dial({ host: 'down.test', port }), (e) => e.code === 'EARENA_DIAL_COOLING' && /3 failure\(s\) at connect in a row, the last ECONNREFUSED/.test(e.message));
  assert.equal(lookup.calls, 3, 'a host cooling down is not dialed');
  assert.equal(d.status().throttled[0].peer, `down.test:${port}`);
  await sleep(330);
  await assert.rejects(d.dial({ host: 'down.test', port }), { code: 'ECONNREFUSED' });
  assert.equal(lookup.calls, 4, 'dialed again once the cool-down passed');
  await assert.rejects(d.dial({ host: 'down.test', port }), { code: 'EARENA_DIAL_COOLING' });
  await sleep(330);
  await assert.rejects(d.dial({ host: 'down.test', port }), { code: 'EARENA_DIAL_COOLING' }, 'the second cool-down is twice as long');
  // the host comes back: once its cool-down passed it is dialed, and a connection that works clears the count
  const srv = net.createServer((c) => c.destroy());
  await listen(srv, port);
  await sleep(330);
  (await d.dial({ host: 'down.test', port })).destroy();
  assert.equal(d.status().throttled.length, 0);
  await new Promise((ok) => srv.close(ok));
  for (let i = 0; i < 2; i++) await assert.rejects(d.dial({ host: 'down.test', port }), { code: 'ECONNREFUSED' });
  await assert.rejects(d.dial({ host: 'down.test', port }), { code: 'ECONNREFUSED' }, 'three failures in a row again before the next cool-down');
  await assert.rejects(d.dial({ host: 'down.test', port }), { code: 'EARENA_DIAL_COOLING' });
});

test('#4064 review: dials in flight when a cool-down begins do not lengthen it - one blip under a burst is the first step, not the longest', async () => {
  const port = await closedPort();
  const d = createPeerDialer({ proxies: 'off', lookup: lookupLocal(), log: () => {}, limits: { hostPerSecond: 100, coolAfter: 3, coolFirstMs: 300, coolMostMs: 60000, reportMs: 0 } });
  // 16 dials at once, all refused: before the fix each failure past the third doubled the cool-down (300 ms x 2^13 -> the 60 s ceiling)
  const res = await Promise.allSettled(Array.from({ length: 16 }, () => d.dial({ host: 'blip.test', port })));
  assert.equal(res.filter((r) => r.status === 'rejected' && r.reason.code === 'ECONNREFUSED').length, 16);
  const left = d.status().throttled[0].coolUntilMs - Date.now();
  assert.ok(left > 0 && left <= 300, `cooling ${left} ms, the first step of 300 ms`);
  assert.equal(d.status().throttled[0].fails, 16, 'every failure is counted');
  await sleep(330);
  // the next failure after the cool-down passed is the next step: twice as long
  await assert.rejects(d.dial({ host: 'blip.test', port }), { code: 'ECONNREFUSED' });
  const left2 = d.status().throttled[0].coolUntilMs - Date.now();
  assert.ok(left2 > 300 && left2 <= 600, `then ${left2} ms, twice the first`);
});

test('#4064 a host dialed often is reported with what came of the dials and the code that opened them', async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((ok) => wss.once('listening', ok));
  const port = wss.address().port;
  const lines = [];
  const d = createPeerDialer({ proxies: 'off', lookup: lookupLocal(), log: (l) => lines.push(l), limits: { reportMs: 150, reportFrom: 3 } });
  const agent = dialerAgent(d, false);
  const openWebSocket = () => new Promise((ok, no) => { const ws = new WebSocket(`ws://ws.test:${port}/`, { agent }); ws.once('open', () => { ws.close(); ok(); }); ws.once('error', no); });
  for (let i = 0; i < 4; i++) await openWebSocket();
  await sleep(250);
  const line = lines.find((l) => l.includes(`ws.test:${port}`));
  assert.ok(line, lines.join('\n'));
  assert.match(line, /4 dial\(s\), 4 connected, 0 failed, 0 past the ceiling of 8\/s, 0 in a cool-down/);
  assert.match(line, /asked from dial-ceiling-4064\.test\.js:\d+/, 'the call site names the code that opened the websocket');
  wss.close();
});

test('#4064 a fetch lane asked often is reported with its failures and its callers', async () => {
  const lines = [];
  let n = 0;
  const inner = async () => { if (++n % 2) throw new TypeError('fetch failed'); return new Response('ok'); };
  const f = cappedFetch(inner, { reportMs: 150, reportFrom: 4, log: (l) => lines.push(l) });
  const askTheSeats = () => f('https://peers.example/guardian-3/batch').catch(() => null);
  for (let i = 0; i < 4; i++) await askTheSeats();
  await f('https://peers.example/fed2-1/batch').catch(() => null);
  await sleep(250);
  assert.equal(lines.length, 1, 'a lane asked less than the threshold is not reported');
  assert.match(lines[0], /^\[fetch\] https:\/\/peers\.example\/guardian-3 in 0 s: 4 request\(s\), 2 failed, 0 timed out or aborted; asked from dial-ceiling-4064\.test\.js:\d+/);
});

test('#4064 callerOf skips the dialing code and names the two frames under it', () => {
  const stack = ['Error', '    at f (/x/packages/arena-node/src/fetch-routes.js:91:5)', '    at read (/x/packages/arena-node/src/peer-read.js:120:11)',
    '    at lead (/x/packages/arena-node/src/order-batch.js:1199:7)', '    at tick (/x/packages/arena-node/src/server.js:3510:3)'].join('\n');
  assert.equal(callerOf(stack), 'peer-read.js:120 < order-batch.js:1199');
  assert.equal(callerOf('Error\n    at node:internal/x:1:1'), 'unknown');
});
