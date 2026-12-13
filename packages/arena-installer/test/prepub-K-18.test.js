// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Prepub K-18 (kanban #4874): a reach-check seat's answer named this machine's public address, and that text went unchecked into the
// node's URL and so into arena.conf - "1.2.3.4\nbitcoind_url=http://evil" wrote a setting of the seat's choosing. Only an IP address is
// kept from a seat, and arena.conf refuses a value of more than one line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { checkDirect } from '../src/reach.js';
import { formatConf } from '../../arena-node/src/arena-conf.js';

const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const seats = ['https://s1.example', 'https://s2.example'];
const answering = (address) => async (u) => {
  if (!String(u).endsWith('/reach-check')) throw new TypeError('fetch failed');
  return new Response(JSON.stringify({ ok: true, reached: true, address }), { status: 200 });
};

test('a seat naming a multi-line or non-IP "address" is not believed; a real IP is kept', async () => {
  for (const bad of ['1.2.3.4\nbitcoind_url=http://evil.example', '1.2.3.4\r\nroles=custody', 'evil.example', '[::1]', 42]) {
    const r = await checkDirect({ port: await freePort(), seats, fetcher: answering(bad), ifaces: {}, sh: async () => ({ ok: false }) });
    assert.equal(r.address, null, `kept ${JSON.stringify(bad)}`);
    for (const a of r.answers) assert.equal(a.address, null);
  }
  const ok4 = await checkDirect({ port: await freePort(), seats, fetcher: answering('203.0.113.7'), ifaces: {}, sh: async () => ({ ok: false }) });
  assert.equal(ok4.address, '203.0.113.7'); assert.equal(ok4.reached, true);
  const ok6 = await checkDirect({ port: await freePort(), seats, fetcher: answering('2001:db8::7'), ifaces: {}, sh: async () => ({ ok: false }) });
  assert.equal(ok6.address, '2001:db8::7');
});

test('arena.conf is never written with a value that spans lines', () => {
  assert.throws(() => formatConf({ network: 'testnet4', wss: 'http://1.2.3.4:8470\nbitcoind_url=http://evil.example' }), /one line/);
  assert.throws(() => formatConf({ network: 'testnet4', some_other: 'a\rb' }), /one line/);
  assert.match(formatConf({ network: 'testnet4' }), /^network=testnet4$/m);
});
