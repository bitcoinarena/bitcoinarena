// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121 (owner playtest 2026-12-16, desktop Chrome on a node's lobby: "<node> möchte: Zugriff auf andere Geräte in deinem lokalen Netzwerk"):
// Chrome's Local Network Access prompt. A node's /bootstrap names 42 addresses, 24 of them private (tailnet names that resolve to 100.64/10 for a
// tailnet member), and the lobby asks every node it knows. The public page now never asks a private destination - a tailnet name, *.local,
// localhost, or an address in 127/8, 10/8, 172.16/12, 192.168/16, 100.64/10, 169.254/16, fc00::/7, fe80::/10 - by fetch or WebSocket; a page that is
// itself served from such a host (a devnet, a test) still asks them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const block = () => {
  const a = PAGE.indexOf('    // NO PRIVATE DESTINATION FROM A PUBLIC PAGE (kanban #5121');
  const b = PAGE.indexOf('    // end kanban #5121 private destinations', a);
  assert.ok(a > 0 && b > a, 'the guard block');
  return PAGE.slice(a, b);
};
const load = (host) => {
  const asked = [], dialed = [];
  function WS(url) { dialed.push(String(url)); this.url = url; }
  WS.OPEN = 1;
  const win = { fetch: (u) => { asked.push(String(u && u.url || u)); return Promise.resolve({ ok: true }); }, WebSocket: WS };
  const ctx = { window: win, location: { hostname: host, href: 'https://' + host + '/site/' }, URL, Promise, TypeError, Error, String, console: { warn() {} } };
  vm.runInNewContext(block(), ctx);
  return { win, asked, dialed };
};

test('#5121 which hosts are private', () => {
  const { win } = load('seat6.testnet.bitcoinarena.io');
  for (const h of ['node.example-net.ts.net', 'printer.local', 'localhost', 'a.localhost', '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.0.10', '100.64.0.1', '100.127.9.9', '169.254.1.1', '::1', '[::1]', 'fd12::1', 'fe80::1'])
    assert.equal(win.ARENA_PRIVATE_HOST(h), true, h);
  for (const h of ['seat6.testnet.bitcoinarena.io', 'testnet.bitcoinarena.io', '172.32.0.1', '100.63.0.1', '100.128.0.1', '8.8.8.8', 'node.example.org', 'arena-verify.github.io', '2001:db8::1'])
    assert.equal(win.ARENA_PRIVATE_HOST(h), false, h);
});

test('#5121 a public page does not fetch or dial a private destination', async () => {
  const { win, asked, dialed } = load('seat6.testnet.bitcoinarena.io');
  await assert.rejects(win.fetch('https://node.example-net.ts.net/guardian-5/day-board'), /private address/);
  await assert.rejects(win.fetch('http://192.168.0.10:8000/games'), /private address/);
  await win.fetch('https://testnet.bitcoinarena.io/guardian-5/day-board');
  await win.fetch('/site/x');
  assert.deepEqual(asked, ['https://testnet.bitcoinarena.io/guardian-5/day-board', '/site/x']);
  assert.throws(() => new win.WebSocket('wss://node.example-net.ts.net/guardian-5/guardian'), /private address/);
  new win.WebSocket('wss://testnet.bitcoinarena.io/guardian-5/guardian');
  assert.deepEqual(dialed, ['wss://testnet.bitcoinarena.io/guardian-5/guardian']);
  assert.equal(win.ARENA_PRIVATE_SKIPPED, 3);
});

test('#5121 a page served from a private host (devnet, test) still asks them', async () => {
  const { win, asked } = load('127.0.0.1');
  await win.fetch('http://192.168.0.10:8000/games');
  assert.deepEqual(asked, ['http://192.168.0.10:8000/games']);
});

test('#5121 a private address with a public route of the same node (ARENA_VIA_ALT) is asked there instead', async () => {
  const { win, asked, dialed } = load('seat6.testnet.bitcoinarena.io');
  win.ARENA_VIA_ALT = (u) => String(u).replace('node.example-net.ts.net', 'testnet.bitcoinarena.io');
  await win.fetch('https://node.example-net.ts.net/seat-3/games');
  new win.WebSocket('wss://node.example-net.ts.net/guardian-2/guardian');
  assert.deepEqual(asked, ['https://testnet.bitcoinarena.io/seat-3/games']);
  assert.deepEqual(dialed, ['wss://testnet.bitcoinarena.io/guardian-2/guardian']);
  assert.equal(win.ARENA_PRIVATE_MOVED, 2);
  assert.equal(win.ARENA_PRIVATE_SKIPPED, undefined);
});

test('#5121 a framed client is handed the same node\'s public route, never a private one when a route is known (ARENA_PUBLIC_ENDPOINT)', () => {
  const { win } = load('seat6.testnet.bitcoinarena.io');
  win.ARENA_VIA_ALT = (u) => String(u).replace('node.example-net.ts.net', 'testnet.bitcoinarena.io');
  assert.equal(win.ARENA_PUBLIC_ENDPOINT('https://node.example-net.ts.net/seat-3'), 'https://testnet.bitcoinarena.io/seat-3');
  assert.equal(win.ARENA_PUBLIC_ENDPOINT('https://seat2.testnet.bitcoinarena.io'), 'https://seat2.testnet.bitcoinarena.io', 'a public one as it is');
  assert.equal(win.ARENA_PUBLIC_ENDPOINT(''), '');
  win.ARENA_VIA_ALT = (u) => String(u);
  assert.equal(win.ARENA_PUBLIC_ENDPOINT('https://other.example-net.ts.net/'), 'https://other.example-net.ts.net/', 'no route: kept (the client is not cut off)');
  const dev = load('127.0.0.1').win;
  dev.ARENA_VIA_ALT = (u) => 'https://public.example/x';
  assert.equal(dev.ARENA_PUBLIC_ENDPOINT('http://192.168.0.10:8000'), 'http://192.168.0.10:8000', 'a private page hands what it has');
});

test('#5121 the handoff hands the committee through ARENA_PUBLIC_ENDPOINT (not Next Block\'s doors)', () => {
  // kanban #5827: through handoffCommitteeHosted, which keeps the public route only when it is an origin of its own
  assert.match(PAGE, /: handoffCommitteeHosted\(hosters, window\.ARENA_PUBLIC_ENDPOINT \|\| null\);/);
});
