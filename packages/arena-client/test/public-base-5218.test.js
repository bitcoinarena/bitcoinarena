// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5218 (ARENA_VIA_ALT hands an address back unchanged when it knows no route): a client the page opens (Client.at) is based at the proven node's public route when the lobby knows one - never at a
// private (tailnet) address while a public route exists; with none, as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const between = (a, b) => { const i = PAGE.indexOf(a); const j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };

// the guard and the wrapper, run as the page has them
const harness = ({ base, nodes, alt, host = 'seat1.example.org' }) => {
  const guard = between('    window.ARENA_PRIVATE_HOST = function (host) {', '    (function () {\n      if (window.ARENA_PRIVATE_HOST(location.hostname)) return;');
  const i = PAGE.indexOf('            // THE PROVEN NODE ASKED AT ITS PUBLIC ROUTE (kanban #5218');
  const j = PAGE.indexOf('            if (client && typeof client.join === \'function\' && !client.__txWrapped) {', i);
  assert.ok(i > 0 && j > i);
  const client = { base, peers: [], deliverTo(b) { this.peers = b.filter((x) => x !== this.base); return this.peers; } };
  const window = { ARENA_VIA_ALT: alt };
  vm.runInNewContext(guard + PAGE.slice(i, j), { window, location: { hostname: host }, URL, String, client, nodes });
  return client;
};
const ALT = (u) => String(u).replace('https://box.tail0000.ts.net/', 'https://public.example.org/');

test('#5218 a private base with a public route is moved there, the delivery addresses too', () => {
  const c = harness({ base: 'https://box.tail0000.ts.net/guardian-3', nodes: ['https://box.tail0000.ts.net/guardian-3', 'https://box.tail0000.ts.net/guardian-4', 'https://seat2.example.org'], alt: ALT });
  assert.equal(c.base, 'https://public.example.org/guardian-3');
  assert.deepEqual([...c.peers], ['https://public.example.org/guardian-4', 'https://seat2.example.org']);
  for (const u of [c.base, ...c.peers]) assert.ok(!/ts\.net/.test(u), u);
});

test('#5218 no public route known, a public base, or a page on a private host: the base stays', () => {
  assert.equal(harness({ base: 'https://box.tail0000.ts.net/guardian-3', nodes: [], alt: (u) => String(u) }).base, 'https://box.tail0000.ts.net/guardian-3');
  assert.equal(harness({ base: 'https://seat2.example.org', nodes: [], alt: ALT }).base, 'https://seat2.example.org');
  assert.equal(harness({ base: 'https://box.tail0000.ts.net/guardian-3', nodes: [], alt: ALT, host: 'box.tail0000.ts.net' }).base, 'https://box.tail0000.ts.net/guardian-3');
  // an alt that is itself private is not taken
  assert.equal(harness({ base: 'https://box.tail0000.ts.net/guardian-3', nodes: [], alt: () => 'http://10.0.0.5/guardian-3' }).base, 'https://box.tail0000.ts.net/guardian-3');
});
