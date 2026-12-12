// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4865 (prepub K-08): the body and websocket budgets took their per-address share from the socket's peer. Behind cloudflared /
// tailscale funnel every caller is 127.0.0.1, so one stranger who held half the budget plus half the reserve blocked every POST of the seat.
// The share must be keyed on the client our own proxy reports (right-most X-Forwarded-For hop, only for a loopback peer), IPv6 by /64,
// while `total` stays one global cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import * as bb from '../src/body-budget.js';

const fakeReq = (remoteAddress, headers = {}) => {
  const r = new EventEmitter();
  r.socket = { remoteAddress }; r.headers = headers;
  r.pause = () => {}; r.resume = () => {}; r.destroy = () => { r.destroyed = true; };
  return r;
};
const outcome = (p) => p.then(() => 'ok', (e) => (e.busy ? 'busy' : e.tooLarge ? 'too large' : `error: ${e.message}`));

test('prepub K-08: a stranger behind the tunnel no longer blocks another caller\'s POST', async () => {
  const b = bb.bodyBudget({ total: 1000, perAddress: 500, reserve: 100, smallMost: 50, idleMs: 60000, defaultMax: 1000 });
  // the stranger: through our local proxy (socket 127.0.0.1), fills its share and half the reserve, never ends its bodies
  const s1 = fakeReq('127.0.0.1', { 'x-forwarded-for': '203.0.113.5' });
  const s2 = fakeReq('::ffff:127.0.0.1', { 'x-forwarded-for': '203.0.113.5' });
  const p1 = outcome(b.read(s1)); const p2 = outcome(b.read(s2));
  s1.emit('data', Buffer.alloc(500)); s2.emit('data', Buffer.alloc(50));
  assert.deepEqual(b.held(), { main: 500, reserve: 50 });
  // an honest caller through the same tunnel, a body of 200 bytes
  const h = fakeReq('127.0.0.1', { 'x-forwarded-for': '198.51.100.7' });
  const ph = outcome(b.read(h));
  h.emit('data', Buffer.alloc(200)); h.emit('end');
  assert.equal(await ph, 'ok', 'the honest caller behind the tunnel was refused: the share is keyed on the tunnel\'s 127.0.0.1');
  // a client-written hop does not name the share: the proxy appends the real one on the right
  const spoof = fakeReq('127.0.0.1', { 'x-forwarded-for': '198.51.100.7, 203.0.113.5' });
  const ps = outcome(b.read(spoof));
  spoof.emit('data', Buffer.alloc(200));
  assert.equal(await ps, 'busy', 'a stranger escaped its full share by writing another address into X-Forwarded-For');
  s1.emit('close'); s2.emit('close'); await p1; await p2;
});

test('prepub K-08: the global cap stays, and IPv6 callers share one /64', async () => {
  const b = bb.bodyBudget({ total: 1000, perAddress: 500, reserve: 100, smallMost: 50, idleMs: 60000, defaultMax: 1000 });
  const a = fakeReq('127.0.0.1', { 'x-forwarded-for': '2001:db8:1:2::1' });
  const pa = outcome(b.read(a)); a.emit('data', Buffer.alloc(500));
  const c = fakeReq('127.0.0.1', { 'x-forwarded-for': '2001:0db8:0001:0002:ffff:1:2:3' });
  const pc = outcome(b.read(c)); c.emit('data', Buffer.alloc(200));
  assert.equal(await pc, 'busy', 'a second address of the same /64 took a fresh share');
  // two other callers fill the rest; the total is never passed
  const d = fakeReq('192.0.2.1'); const pd = outcome(b.read(d)); d.emit('data', Buffer.alloc(500));
  const e = fakeReq('192.0.2.2'); const pe = outcome(b.read(e)); e.emit('data', Buffer.alloc(200));
  assert.equal(await pe, 'busy', 'the global cap was passed');
  assert.ok(b.held().main <= 1000);
  // a direct (non-loopback) socket's X-Forwarded-For is ignored
  assert.equal(bb.requestBudgetKey(fakeReq('192.0.2.9', { 'x-forwarded-for': '203.0.113.77' })), '192.0.2.9');
  assert.equal(bb.budgetKeyOf('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(bb.budgetKeyOf('::ffff:127.0.0.1'), '127.0.0.1');
  a.emit('close'); d.emit('close'); await pa; await pd;
});

test('prepub K-08: every websocket the seat accepts is charged to the caller our proxy reports', () => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const watches = src.match(/wsMessages\.watch\([^)]*\)/g) || [];
  assert.ok(watches.length >= 3, 'the seat watches its websockets');
  for (const w of watches) assert.match(w, /requestBudgetKey\(req\)/, `${w} is keyed on the socket's peer`);
  // the message budget buckets the address it is given like the bodies
  const m = bb.messageBudget({ total: 1000 });
  assert.equal(typeof m.watch, 'function');
});
