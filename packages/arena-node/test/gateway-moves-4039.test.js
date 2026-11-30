// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4039 (from #4038): 300,213,248 msat of e-cash left gw-c in 337ae01a between the readings of 2026-11-29 00:46 and 00:49Z and
// arrived at gw-a. gw-a still held its own open drop of 53,388,441 msat (red since 11-28 07:51Z); the #2865 netting in hosts.js netted
// that drop with the receive first and kept only 246,824,807 msat as a rise, so netMoves found no rise of gw-c's size and gw-c stayed red
// "money at risk" for the whole 24 h window, while gw-a's own drop vanished. The rise now keeps the whole receive: gw-c's drop is a move,
// gw-a's netted drop is judged on its own again. A real loss (no receive of that size anywhere) stays red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readGateway } from '../src/hosts.js';
import { config, pass, logLine } from '../tools/health-watcher.mjs';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FED = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e';
const A_DROP_AT = Date.UTC(2026, 10, 28, 7, 48, 16);       // the pass before gw-a's drop
const MOVE_AT = Date.UTC(2026, 10, 29, 0, 46, 20);         // the pass before the move; the move is read at 00:49:20Z
const MOVED = 300213248n, A_DROP = 53388441n;

function gw(name, msat) {
  const g = { name, msat };
  g.fetcher = async (url) => {
    const p = new URL(url).pathname, j = (b) => ({ ok: true, status: 200, json: async () => b });
    if (p === '/v1/info') return j({ gateway_state: 'Running', federations: [{ federation_id: FED, federation_name: 'blwp-testnet4', balance_msat: Number(g.msat) }] });
    if (p === '/v1/balances') return j({});
    if (p === '/v1/payment_summary') return j(null);
    if (p === '/v1/payment_log') return j([]);   // gw-c's last payment event was 11-27; an e-cash send/receive is not in the log
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return g;
}

function watcher(gws) {
  const cfg = config({ HW_STATE: '/nonexistent/hw.json', HW_HOST_SEATS: 'http://127.0.0.1:1', HW_MAC_SEATS: 'http://127.0.0.1:2', HW_SIGNAL_TO: '+10000000000',
    HW_GATEWAYS: gws.map((g) => `${g.name},http://${g.name},/x/pw`).join(';') }, []);
  const w = { now: A_DROP_AT, posts: [], signals: [] };
  w.io = { now: () => w.now, loadavg: async () => [1, 1, 1], identity: async () => ({ ok: true, key: 'ab'.repeat(32) }), get: async () => ({ ok: false, why: 'HTTP 404' }),
    units: async () => ({}), post: async (t) => { w.posts.push(t); }, signal: async (t) => { w.signals.push(t); }, gatewayMoves: async () => [],
    gateway: (c, prev) => { const g = gws.find((x) => x.name === c.name); return readGateway(c, { prev, fetcher: g.fetcher, readPassword: () => 'pw', nowMs: w.now }); } };
  w.pass = async () => { w.r = await pass(w.io, cfg, w.r ? w.r.state : {}); w.now += 180000; return w.r; };
  return w;
}
const red = (r, name) => r.problems.some((p) => p.key === `gateway:${name}` && p.alert);
const lines = (r, name) => (r.problems.find((p) => p.key === `gateway:${name}`) || { lines: [] }).lines.join(' ');
const moved = (r) => r.problems.filter((p) => /^gateway-move:/.test(p.key)).map((p) => p.title);
const dump = (r) => r.problems.map((p) => `${p.key} ${p.title} ${(p.lines || []).join(' ')}`).join('\n');

// gw-a with its open 11-28 07:51Z drop, then everything as it stood at the 11-29 00:46:20Z pass
async function upToTheMove(order) {
  const a = gw('gw-a', 330549248n + A_DROP), b = gw('gw-b', 385000960n), c = gw('gw-c', 197394632192n);
  const all = { 'gw-a': a, 'gw-b': b, 'gw-c': c };
  const w = watcher(order.map((n) => all[n]));
  await w.pass();
  a.msat -= A_DROP;                                     // gw-a's own drop, unexplained (red since 11-28 07:51Z)
  await w.pass(); const r0 = await w.pass();
  assert.equal(red(r0, 'gw-a'), true);
  w.now = MOVE_AT;
  const r1 = await w.pass();
  assert.equal(red(r1, 'gw-a'), true); assert.equal(red(r1, 'gw-c'), false);
  return { a, b, c, w };
}

test('#4039 the recorded case 11-29 00:46/00:49Z: gw-c -> gw-a 300,213 sat is a move, gw-c never red; gw-a keeps its own 53,388 sat drop', async () => {
  for (const order of [['gw-a', 'gw-b', 'gw-c'], ['gw-c', 'gw-b', 'gw-a']]) {
    const { a, c, w } = await upToTheMove(order);
    const signals0 = w.signals.length;
    c.msat -= MOVED; a.msat += MOVED;                   // ecash send on gw-c, receive on gw-a, read at 00:49:20Z
    const r = await w.pass();
    assert.equal(red(r, 'gw-c'), false, dump(r));
    assert.deepEqual(moved(r), ['moved 300,213 sat gw-c -> gw-a (337ae01a, 00:49 UTC)']);
    // gw-a's drop was not explained by gw-c's e-cash: still red, by its own amount
    assert.equal(red(r, 'gw-a'), true, dump(r));
    assert.match(lines(r, 'gw-a'), /53,388 sat left the e-cash balance with no payment to explain it/);
    for (let i = 0; i < 4; i++) {
      const r2 = await w.pass();
      assert.equal(red(r2, 'gw-c'), false, dump(r2)); assert.equal(moved(r2).length, 1);
      assert.match(lines(r2, 'gw-a'), /53,388 sat left/);
    }
    assert.equal(w.signals.length, signals0, 'no new page for gw-c');
    // the next day gw-a's drop leaves the 24 h window: nothing red
    w.now = Date.UTC(2026, 10, 29, 8, 0, 0);
    const r3 = await w.pass();
    assert.equal(red(r3, 'gw-a'), false, dump(r3)); assert.equal(red(r3, 'gw-c'), false, dump(r3));
  }
});

test('#4039 the receive lands one reading after the drop: still the move, gw-c not red', async () => {
  const { a, c, w } = await upToTheMove(['gw-a', 'gw-b', 'gw-c']);
  c.msat -= MOVED;
  const r1 = await w.pass();
  assert.equal(red(r1, 'gw-c'), false, 'one pass for the matching receive');
  a.msat += MOVED - 500000n;                            // 500 sat of fees
  const r2 = await w.pass();
  assert.equal(red(r2, 'gw-c'), false, dump(r2));
  assert.deepEqual(moved(r2), ['moved 300,213 sat gw-c -> gw-a (337ae01a, 00:49 UTC)']);
  assert.match(lines(r2, 'gw-a'), /53,388 sat left/);
});

test('#4039 a real loss stays red: gw-c loses 300,213 sat and nothing of that size arrives anywhere', async () => {
  const { a, c, w } = await upToTheMove(['gw-a', 'gw-b', 'gw-c']);
  c.msat -= MOVED; a.msat += A_DROP;                    // gw-a only gets its own e-cash back (#2865 out-and-back)
  await w.pass();
  const r = await w.pass();
  assert.equal(red(r, 'gw-c'), true, dump(r));
  assert.match(lines(r, 'gw-c'), /300,213 sat left the e-cash balance with no payment to explain it/);
  assert.deepEqual(moved(r), []);
  assert.equal(red(r, 'gw-a'), false, 'gw-a\'s out-and-back still nets its drop');
  // a receive of another size (200,000 sat) on gw-a does not explain gw-c's loss either
  const x = await upToTheMove(['gw-a', 'gw-b', 'gw-c']);
  x.c.msat -= MOVED; x.a.msat += 200000000n;
  await x.w.pass();
  const r2 = await x.w.pass();
  assert.equal(red(r2, 'gw-c'), true, dump(r2)); assert.deepEqual(moved(r2), []);
  assert.equal(red(r2, 'gw-a'), false);
});

test('#4039 HW_LOG: each pass line goes to the file as well as stdout (ops/health-watcher.log stopped at 11-28 07:16Z)', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'hw4039-')), 'health-watcher.log');
  logLine('{"hw":"pass","n":1}', f); logLine('{"hw":"pass","n":2}\n', f);
  assert.equal(readFileSync(f, 'utf8'), '{"hw":"pass","n":1}\n{"hw":"pass","n":2}\n');
  logLine('{"hw":"pass","n":3}', '/nonexistent/dir/hw.log');   // an unwritable file never stops the watcher
});
