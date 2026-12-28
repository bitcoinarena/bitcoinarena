// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE NODE IS ONE GUARDIAN, AND THE NODE RUNS IT (spec §23A.2, RULED 2026-09-26 22:54): a node started with no
// guardian config starts its guardian, the guardian's endpoint is the node's own public address, and stopping the node
// stops it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { openStore } from '../src/store.js';
import { serve, guardianPipeDoor, GUARDIAN_PIPE_LIMITS } from '../src/server.js';
import { guardianPorts, guardianNextPorts, guardianUnit, guardianEnv, fedimintNetwork, funnelBaseFor, guardianEndpoint, startGuardian } from '../src/guardian.js';
import { HOSTED } from './plugins/hosted.js';
import { connect } from 'node:net';
import { createServer as createServer_a6861 } from 'node:net';

// Tailscale's own answers, as `tailscale status --json` / `tailscale funnel status --json` give them on the test host
const TS = {
  status: { Self: { DNSName: 'seat.example.com.' } },
  funnel: {
    AllowFunnel: { 'seat.example.com:443': true },
    Web: { 'seat.example.com:443': { Handlers: {
      '/': { Proxy: 'http://localhost:3001' },
      '/blwp-a': { Proxy: 'http://198.51.100.98:18080' },
      '/guardian-1': { Proxy: 'http://127.0.0.1:31221' },
      '/guardian-2': { Proxy: 'http://127.0.0.1:31231' } } } },
  },
};

test('the guardian is derived from the node: ports, network, and the testnet4 wallet module', () => {
  assert.deepEqual(guardianPorts(31221), { api: 32221, p2p: 33221, ui: 34221, metrics: 35221 });
  assert.equal(fedimintNetwork('testnet4'), 'testnet4', 'the patched fedimintd names testnet4 by its block-1 hash');
  assert.equal(fedimintNetwork('regtest'), 'regtest');
  assert.equal(fedimintNetwork('main'), 'bitcoin');
  assert.throws(() => fedimintNetwork('nonsense'), /does not run on/);
  const t4 = guardianEnv({ nodePort: 31221, dataDir: '/d', network: 'testnet4', chain: 'testnet4', bitcoindUrl: 'http://127.0.0.1:48332',
    cookieSecret: 's', password: 'p', endpoint: 'wss://x/guardian-1/guardian' });
  assert.equal(t4.FM_API_URL, 'wss://x/guardian-1/guardian');
  assert.equal(t4.FM_BIND_API, '127.0.0.1:32221', 'the guardian binds locally; the public side is the node');
  assert.equal(t4.FM_BITCOIN_NETWORK, 'testnet4');
  assert.equal(t4.FM_ENABLE_MODULE_WALLETV2, 'false', 'walletv2 panics on testnet4 (RULED 2026-09-26)');
  assert.equal(t4.FM_ENABLE_MODULE_WALLET, 'true', "Fedimint's stock wallet module on testnet4");
  assert.equal(t4.FM_DISABLE_BASE_FEES, '1');
  const rt = guardianEnv({ nodePort: 18080, dataDir: '/d', network: 'regtest', bitcoindUrl: 'u', cookieSecret: 's', password: 'p', endpoint: 'e' });
  assert.equal(rt.FM_ENABLE_MODULE_WALLETV2, undefined, 'regtest keeps the rehearsal defaults');
});

test("the endpoint is the node's own public address: the Funnel path that proxies to its port, never one the operator names", () => {
  assert.equal(funnelBaseFor(31221, TS), 'seat.example.com/guardian-1');
  assert.equal(guardianEndpoint(31231, { tailscale: TS }), 'wss://seat.example.com/guardian-2/guardian');
  assert.equal(funnelBaseFor(31299, TS), null, 'no public path reaches this port');
  assert.equal(guardianEndpoint(31299, { host: '127.0.0.1', tailscale: TS }), 'ws://127.0.0.1:31299/guardian');
  const closed = { ...TS, funnel: { ...TS.funnel, AllowFunnel: {} } };
  assert.equal(funnelBaseFor(31221, closed), null, 'a path served only on the tailnet is not public');
});

test("the node carries its guardian's websocket at /guardian, and /play and every other path are as before", async () => {
  // a stand-in guardian API: a websocket that answers what it is sent
  const api = createServer(); const echo = new WebSocketServer({ server: api });
  echo.on('connection', (ws, req) => ws.on('message', (m) => ws.send(`guardian heard ${m} on ${req.url}`)));
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0,
    guardian: { apiPort: api.address().port, endpoint: 'wss://seat.example.com/guardian-1/guardian' } });
  try {
    const said = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${node.port}/guardian`);
      ws.on('open', () => ws.send('status'));
      ws.on('message', (m) => { resolve(String(m)); ws.close(); });
      ws.on('error', reject);
    });
    assert.equal(said, 'guardian heard status on /', 'the guardian sees its own root');
    const play = await new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${node.port}/play`);
      ws.on('open', () => { resolve('open'); ws.close(); }); ws.on('error', (e) => resolve(e.message));
    });
    assert.equal(play, 'open', '/play still upgrades');
    const other = await new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${node.port}/elsewhere`);
      ws.on('open', () => resolve('open')); ws.on('error', (e) => resolve(e.message));
    });
    assert.match(other, /400/, 'any other path is still refused');
    const r = await (await fetch(`http://127.0.0.1:${node.port}/guardian`)).json();
    assert.deepEqual(r, { guardian: true, endpoint: 'wss://seat.example.com/guardian-1/guardian' });
  } finally { await node.close(); echo.close(); api.close(); }
  const plain = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0 });
  try {
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${plain.port}/guardian`)).json(), { guardian: false });
  } finally { await plain.close(); }
});

test('starting the node starts its guardian with nothing configured for it, and stopping it stops the guardian', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-test-'));
  const cookie = join(dir, '.cookie'); writeFileSync(cookie, '__cookie__:sekrit');
  const call = async (m) => { assert.equal(m, 'getblockchaininfo'); return { chain: 'testnet4' }; };
  const quiet = () => {};
  // no chain, and no fedimintd: not a guardian, said by name, and the node still starts
  const noChain = await startGuardian({ nodePort: 31221, host: '127.0.0.1', storePath: join(dir, 'a.db'), log: quiet });
  assert.equal(noChain.running, false); assert.match(noChain.why, /reads no chain/);
  const noBin = await startGuardian({ nodePort: 31221, host: '127.0.0.1', storePath: join(dir, 'a.db'), bitcoindUrl: 'http://127.0.0.1:48332',
    cookiePath: cookie, call, env: { PATH: join(dir, 'empty') }, tailscale: TS, log: quiet });
  assert.equal(noBin.running, false); assert.match(noBin.why, /no fedimintd/);
  // a stand-in fedimintd on the PATH that writes down what it was started with, then waits to be stopped
  const bin = join(dir, 'bin'); const seen = join(dir, 'seen.json');
  const { mkdirSync } = await import('node:fs'); mkdirSync(bin);
  writeFileSync(join(bin, 'fedimintd'), `#!/bin/sh\nenv | grep '^FM_' > ${seen}\nexec sleep 60\n`); chmodSync(join(bin, 'fedimintd'), 0o755);
  const g = await startGuardian({ nodePort: 31221, host: '127.0.0.1', storePath: join(dir, 'a.db'), bitcoindUrl: 'http://127.0.0.1:48332',
    cookiePath: cookie, call, env: { PATH: `${bin}:/usr/bin:/bin` }, tailscale: TS, log: quiet });
  try {
    assert.equal(g.running, true);
    assert.equal(g.endpoint, 'wss://seat.example.com/guardian-1/guardian', "the node's own public address");
    // the shell creates `seen` before grep has written to it: waited for until it holds what grep writes
    for (let i = 0; i < 100 && !(existsSync(seen) && /FM_DATA_DIR=/.test(readFileSync(seen, 'utf8'))); i++) await new Promise((r) => setTimeout(r, 100));
    const env = Object.fromEntries(readFileSync(seen, 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    assert.equal(env.FM_API_URL, 'wss://seat.example.com/guardian-1/guardian');
    assert.equal(env.FM_BITCOIN_NETWORK, 'testnet4', "read off the node's own bitcoind");
    assert.equal(env.FM_ENABLE_MODULE_WALLET, 'true', "the stock wallet module on the testnet4 chain");
    assert.equal(env.FM_BITCOIND_PASSWORD, 'sekrit', "the node's own cookie");
    assert.equal(env.FM_DATA_DIR, join(dir, 'a.db.guardian'), "beside the node's store");
    assert.ok(existsSync(join(dir, 'a.db.guardian', 'admin-password')), 'its admin password made by the node, not typed');
  } finally { await g.stop(); }
  let alive = true; try { process.kill(g.pid, 0); } catch { alive = false; }
  assert.equal(alive, false, 'stopping the node stops its guardian');
});

// A BITCOIND THAT DOES NOT ANSWER ONCE DOES NOT COST THE NODE ITS GUARDIAN (testnet4, 2026-09-28 09:27: node 1 of 7 was
// restarted while bitcoind was busy, got one "fetch failed", and ran the day with no guardian). It is asked again; a
// chain that never answers is still refused by name, with how often it was asked.
test('a chain that fails once is asked again, and the node is still a guardian', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'blwp-guardian-retry-'));
  const cookie = join(dir, 'cookie'); writeFileSync(cookie, '__cookie__:sekrit');
  const bin = join(dir, 'bin'); const { mkdirSync } = await import('node:fs'); mkdirSync(bin);
  writeFileSync(join(bin, 'fedimintd'), '#!/bin/sh\nexec sleep 60\n'); chmodSync(join(bin, 'fedimintd'), 0o755);
  let asked = 0;
  const flaky = async () => { asked++; if (asked < 3) throw new Error('fetch failed'); return { chain: 'testnet4' }; };
  const said = [];
  const g = await startGuardian({ nodePort: 31221, host: '127.0.0.1', storePath: join(dir, 'a.db'), bitcoindUrl: 'http://127.0.0.1:48332',
    cookiePath: cookie, call: flaky, env: { PATH: `${bin}:/usr/bin:/bin` }, tailscale: TS, log: (x) => said.push(x), chainWaitMs: 10 });
  try {
    assert.equal(g.running, true, 'two failed answers and then one: a guardian');
    assert.equal(asked, 3);
    assert.equal(said.filter((x) => /asking again/.test(x)).length, 2);
  } finally { await g.stop(); }
  const dead = await startGuardian({ nodePort: 31221, host: '127.0.0.1', storePath: join(dir, 'b.db'), bitcoindUrl: 'http://127.0.0.1:48332',
    cookiePath: cookie, call: async () => { throw new Error('fetch failed'); }, env: { PATH: `${bin}:/usr/bin:/bin` }, tailscale: TS,
    log: () => {}, chainTries: 3, chainWaitMs: 10 });
  assert.equal(dead.running, false);
  assert.match(dead.why, /fetch failed \(asked 3 times\)/);
});

// THE GUARDIAN-NEXT: its ports, its unit, its endpoint, and the node carrying it at /guardian-next beside /guardian
test('the guardian-next: ports +5000..+8000 that meet no guardian of the row, its unit, its endpoint under the same public address', async () => {
  assert.deepEqual(guardianNextPorts(31221), { api: 36221, p2p: 37221, ui: 38221, metrics: 39221 });
  assert.deepEqual(guardianNextPorts(6221), { api: 11221, p2p: 12221, ui: 13221, metrics: 14221 });
  assert.throws(() => guardianNextPorts(58000), /no ports can follow/);
  const own = new Set(); for (let p = 31221; p <= 31291; p += 10) for (const v of Object.values(guardianPorts(p))) own.add(v);
  for (let p = 31221; p <= 31291; p += 10) for (const v of Object.values(guardianNextPorts(p))) assert.ok(!own.has(v) && v !== p, `${v} is free in the row`);
  assert.equal(guardianUnit(31221), 'blwp-tn4-guardian-31221');
  assert.equal(guardianUnit(31221, 'next'), 'blwp-tn4-guardian-next-31221');
  assert.equal(guardianEndpoint(31231, { tailscale: TS, path: '/guardian-next' }), 'wss://seat.example.com/guardian-2/guardian-next');
  const dir = mkdtempSync(join(tmpdir(), 'guardian-next-'));
  const cookie = join(dir, '.cookie'); writeFileSync(cookie, '__cookie__:sekrit');
  const bin = join(dir, 'bin'); const seen = join(dir, 'seen');
  const { mkdirSync } = await import('node:fs'); mkdirSync(bin);
  writeFileSync(join(bin, 'fedimintd'), `#!/bin/sh\nenv | grep '^FM_' > ${seen}\nexec sleep 60\n`); chmodSync(join(bin, 'fedimintd'), 0o755);
  // a node whose endpoint is named (the test host's fed2 nodes): the guardian-next's is the same base, /guardian-next
  const g = await startGuardian({ nodePort: 6221, host: '127.0.0.1', storePath: join(dir, 'a.db'), bitcoindUrl: 'http://127.0.0.1:48332', slot: 'next',
    cookiePath: cookie, call: async () => ({ chain: 'testnet4' }), env: { PATH: `${bin}:/usr/bin:/bin`, ARENA_GUARDIAN_ENDPOINT_6221: 'wss://seat.example.com/fed2-1/guardian' }, tailscale: null, log: () => {} });
  try {
    assert.deepEqual([g.running, g.slot, g.apiPort, g.dataDir], [true, 'next', 11221, join(dir, 'a.db.guardian-next')]);
    assert.equal(g.endpoint, 'wss://seat.example.com/fed2-1/guardian-next');
    // the shell creates `seen` before grep has written to it: waited for until it holds the data dir (the last FM_ line a loaded machine writes)
    for (let i = 0; i < 100 && !(existsSync(seen) && /FM_DATA_DIR=/.test(readFileSync(seen, 'utf8'))); i++) await new Promise((r) => setTimeout(r, 100));
    const env = Object.fromEntries(readFileSync(seen, 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    assert.deepEqual([env.FM_BIND_API, env.FM_BIND_P2P, env.FM_BIND_UI, env.FM_BIND_METRICS, env.FM_P2P_URL, env.FM_DATA_DIR],
      ['127.0.0.1:11221', '127.0.0.1:12221', '127.0.0.1:13221', '127.0.0.1:14221', 'fedimint://127.0.0.1:12221', join(dir, 'a.db.guardian-next')]);
  } finally { await g.stop(); }
});

test('the node carries /guardian and /guardian-next each to its own guardian API', async () => {
  const echo = (name) => { const api = createServer(); const wss = new WebSocketServer({ server: api }); wss.on('connection', (ws) => ws.on('message', (m) => ws.send(`${name} heard ${m}`)));
    return new Promise((r) => api.listen(0, '127.0.0.1', () => r({ api, wss }))); };
  const [a, b] = [await echo('old'), await echo('next')];
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, guardian: { apiPort: a.api.address().port, endpoint: 'ws://x/guardian' },
    guardianNext: { apiPort: b.api.address().port, endpoint: 'ws://x/guardian-next' } });
  const ask = (path) => new Promise((resolve, reject) => { const ws = new WebSocket(`ws://127.0.0.1:${node.port}${path}`);
    ws.on('open', () => ws.send('status')); ws.on('message', (m) => { resolve(String(m)); ws.close(); }); ws.on('error', reject); });
  try {
    assert.equal(await ask('/guardian'), 'old heard status');
    assert.equal(await ask('/guardian-next'), 'next heard status');
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${node.port}/guardian`)).json(), { guardian: true, endpoint: 'ws://x/guardian', next: 'ws://x/guardian-next' });
  } finally { await node.close(); for (const x of [a, b]) { x.wss.close(); x.api.close(); } }
  const one = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, guardian: { apiPort: 1, endpoint: 'ws://x/guardian' } });
  try {
    const r = await new Promise((resolve) => { const ws = new WebSocket(`ws://127.0.0.1:${one.port}/guardian-next`); ws.on('open', () => resolve('open')); ws.on('error', (e) => resolve(e.message)); });
    assert.match(r, /400/, 'no guardian-next: /guardian-next is refused as any other path');
  } finally { await one.close(); }
});

// kanban #6861: ONE ADDRESS DOES NOT HOLD THE GUARDIAN'S API.
{
const createServer = createServer_a6861;
test('600 idle upgrades from one address on /guardian are not all carried to the guardian', async () => {
  let carried = 0; const inside = new Set();
  const api = createServer((s) => {
    inside.add(s); s.on('error', () => {}); s.on('close', () => inside.delete(s));
    let seen = false; s.on('data', (b) => { if (!seen && b.includes('X-Stranger: 1')) { seen = true; carried++; } });
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const apiPort = api.address().port;
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, guardian: { endpoint: `ws://127.0.0.1:${apiPort}`, apiPort } });
  const mine = [];
  try {
    for (let k = 0; k < 12; k++) {
      await Promise.all(Array.from({ length: 50 }, () => new Promise((done) => {
        const s = connect({ host: '127.0.0.1', port: d.port }, () => {
          s.write('GET /guardian HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nX-Stranger: 1\r\n\r\n'); done();
        });
        s.on('error', () => done()); mine.push(s);
      })));
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 1500));
    const open = mine.filter((s) => !s.destroyed).length;
    console.log('  MEASURED:', JSON.stringify({ asked: mine.length, carried, stillOpen: open }));
    assert.ok(carried > 0, 'the pipe works at all');
    assert.ok(carried < 600, `one address holds ${carried} idle connections of the guardian's API (${open} still open): no limit`);
  } finally {
    for (const s of mine) s.destroy();
    for (const s of inside) s.destroy();
    await new Promise((r) => api.close(r));
    await d.close();
  }
});
}

// WHAT MUST STAY (kanban #6861): ten pages of 35 connections behind one address are carried, and a finished, used pipe stays
const echoApi = async () => {
  const api = createServer(); const wss = new WebSocketServer({ server: api });
  wss.on('connection', (ws) => ws.on('message', (m) => ws.send(`heard ${m}`)));
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  return { api, wss, port: api.address().port, close: () => { for (const c of wss.clients) c.terminate(); wss.close(); api.closeAllConnections(); api.close(); } };
};
const dialed = (port, headers = {}) => new Promise((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/guardian`, { headers });
  ws.on('open', () => resolve(ws)); ws.on('error', (e) => resolve(e));
});
const askOn = (ws, m) => new Promise((resolve) => { ws.once('message', (d) => resolve(String(d))); ws.send(m); });
const closedWithin = (ws, ms) => new Promise((resolve) => { if (ws.readyState === ws.CLOSED) return resolve(true); const t = setTimeout(() => resolve(false), ms); ws.on('close', () => { clearTimeout(t); resolve(true); }); });
/** a bare seat door: every upgrade carried by `door` to `port` */
const doorOn = async (door, port) => {
  const http = createServer();
  http.on('upgrade', (req, socket, head) => { socket.on('error', () => {}); door.carry(req, socket, head, port); });
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  return { port: http.address().port, close: () => { door.destroyAll(); http.closeAllConnections(); http.close(); } };
};

test('ten pages behind one address hold their 35 connections each to the guardian, and every one answers', { timeout: 100000 }, async () => {
  const g = await echoApi();
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, guardian: { apiPort: g.port, endpoint: 'ws://x/guardian' } });
  const mine = [];
  try {
    for (let k = 0; k < 10; k++) mine.push(...await Promise.all(Array.from({ length: 35 }, () => dialed(node.port))));
    assert.deepEqual(mine.filter((x) => x instanceof Error).map((x) => x.message), []);
    assert.equal(g.wss.clients.size, 350);
    assert.deepEqual([...new Set(await Promise.all(mine.map((ws) => askOn(ws, 'status'))))], ['heard status']);
    assert.ok(GUARDIAN_PIPE_LIMITS.perAddress >= 350 && GUARDIAN_PIPE_LIMITS.most >= GUARDIAN_PIPE_LIMITS.perAddress && GUARDIAN_PIPE_LIMITS.most < 1000);
  } finally { for (const ws of mine) ws.terminate?.(); await node.close(); g.close(); }
});

test('past its number one address is refused, another still carried up to the number in all, and a closed pipe gives its place back', { timeout: 60000 }, async () => {
  const g = await echoApi(), seat = await doorOn(guardianPipeDoor({ perAddress: 3, most: 5 }), g.port), mine = [];
  const from = (ip) => dialed(seat.port, { 'x-forwarded-for': ip }).then((ws) => { mine.push(ws); return ws; });
  try {
    for (let i = 0; i < 3; i++) assert.ok((await from('203.0.113.1')) instanceof WebSocket);
    assert.match((await from('203.0.113.1')).message, /503/);
    for (let i = 0; i < 2; i++) assert.ok((await from('203.0.113.2')) instanceof WebSocket);
    assert.match((await from('203.0.113.3')).message, /503/, 'the door is full');
    mine[0].terminate();
    await new Promise((r) => setTimeout(r, 200));
    assert.ok((await from('203.0.113.1')) instanceof WebSocket);
  } finally { for (const ws of mine) ws.terminate?.(); seat.close(); g.close(); }
});

test('a handshake not finished in time is closed; a finished pipe stays while bytes flow and is closed once none did', { timeout: 60000 }, async () => {
  const g = await echoApi(), silent = createServer(); silent.on('upgrade', () => {});   // takes the upgrade and never answers it
  await new Promise((r) => silent.listen(0, '127.0.0.1', r));
  const door = guardianPipeDoor({ openMs: 400, idleMs: 1500 }), seat = await doorOn(door, g.port), stuck = await doorOn(guardianPipeDoor({ openMs: 400, idleMs: 60000 }), silent.address().port);
  try {
    const t0 = Date.now();
    const never = await dialed(stuck.port);
    assert.ok(never instanceof Error, 'no handshake');
    assert.ok(Date.now() - t0 >= 350 && Date.now() - t0 < 5000, `closed after ${Date.now() - t0} ms`);
    const ws = await dialed(seat.port);
    for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 500)); assert.equal(await askOn(ws, i), `heard ${i}`); }
    assert.equal(await closedWithin(ws, 6000), true, 'no byte either way for idleMs');
  } finally { seat.close(); stuck.close(); silent.closeAllConnections(); silent.close(); g.close(); }
});

// kanban #6861: EACH GUARDIAN HAS ITS OWN COUNT. The guardian and the guardian-next take 1000 connections each, so what strangers hold on the
// one takes no place of the other's, neither of the number in all nor of an address's own.
test('900 pipes from three addresses on /guardian-next leave /guardian to a player, and to those addresses themselves', { timeout: 100000 }, async () => {
  const first = await echoApi(), next = await echoApi();
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0,
    guardian: { apiPort: first.port, endpoint: 'ws://x/guardian' }, guardianNext: { apiPort: next.port, endpoint: 'ws://x/guardian-next' } });
  const mine = [];
  const dial = (path, ip) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${node.port}${path}`, { headers: { 'x-forwarded-for': ip } });
    ws.on('open', () => { mine.push(ws); resolve(ws); }); ws.on('error', (e) => resolve(e));
  });
  try {
    for (let k = 1; k <= 3; k++) for (let i = 0; i < 6; i++) await Promise.all(Array.from({ length: 50 }, () => dial('/guardian-next', `203.0.113.${k}`)));
    assert.equal(next.wss.clients.size, GUARDIAN_PIPE_LIMITS.most, 'the second guardian is at its number');
    assert.match((await dial('/guardian-next', '198.51.100.9')).message, /503/);
    const player = await dial('/guardian', '198.51.100.9');
    assert.ok(player instanceof WebSocket, `a player's pipe to the first guardian: ${player.message}`);
    assert.equal(await askOn(player, 'status'), 'heard status');
    assert.ok((await dial('/guardian', '203.0.113.1')) instanceof WebSocket, 'an address full on the one guardian still reaches the other');
  } finally { for (const ws of mine) ws.terminate(); await node.close(); first.close(); next.close(); }
});
