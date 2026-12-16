// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4826 (audit wf20 f0-seat-installer 2): the direct reach check took the public address of the FIRST seat that answered, unchecked
// against the others. A hostile seat answering { ok: true, reached: true, address: <its own IP> } became the node's direct URL (wizard.js
// POST /api/reach/save) and LND's externalip (lnd-setup.js). Reached now needs two or more seats that agree on the address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import * as reachKit from '../src/reach.js';

const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const REAL = '198.51.100.20', HOSTILE = '203.0.113.66';
const sh = async () => ({ ok: false, out: '', err: '' });
const ifaces = { eth0: [{ address: '192.168.1.5', internal: false }] };

test('direct reach: one seat\'s self-declared address does not become the node\'s public address', async () => {
  const fetcher = async (u) => {
    if (u.startsWith('https://hostile.example.org')) return new Response(JSON.stringify({ ok: true, reached: true, address: HOSTILE }), { status: 200 });
    return new Response(JSON.stringify({ ok: true, reached: true, address: REAL }), { status: 200 });
  };
  const r = await reachKit.checkDirect({ port: await freePort(), seats: ['https://hostile.example.org', 'https://honest.example.org'], fetcher, sh, ifaces });
  assert.equal(r.reached, false, `reached with address ${r.address} while the seats disagreed`);
  assert.notEqual(r.address, HOSTILE);
  assert.equal(r.diagnosis.cause, 'seats-disagree');
});

test('direct reach: a single seat that answered (the others down) does not make it reached', async () => {
  const fetcher = async (u) => {
    if (u.startsWith('https://hostile.example.org')) return new Response(JSON.stringify({ ok: true, reached: true, address: HOSTILE }), { status: 200 });
    throw new TypeError('fetch failed');
  };
  const r = await reachKit.checkDirect({ port: await freePort(), seats: ['https://down.example.org', 'https://hostile.example.org', 'https://down2.example.org'], fetcher, sh, ifaces });
  assert.equal(r.reached, false);
});

test('direct reach: two seats that agree (v4-mapped v6 counts as v4) are reached at that address', async () => {
  let n = 0;
  const fetcher = async () => new Response(JSON.stringify({ ok: true, reached: true, address: n++ ? REAL : `::ffff:${REAL}` }), { status: 200 });
  const r = await reachKit.checkDirect({ port: await freePort(), seats: ['https://a.example.org', 'https://b.example.org'], fetcher, sh, ifaces });
  assert.deepEqual([r.reached, r.address], [true, REAL]);
});
