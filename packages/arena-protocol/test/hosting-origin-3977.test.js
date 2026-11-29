// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE NODE, ONE ORIGIN (kanban #3977, #3925 step 3, spec §25B.2): which addresses can host a round - an origin of its own (no path under a
// shared host, no query, fragment or user info) that no other node key's address shares.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hostingOriginOf, hostingOrigins } from '../src/hosting-origin.js';

const A = 'aa'.repeat(32), B = 'bb'.repeat(32), C = 'cc'.repeat(32), D = 'dd'.repeat(32);

test('#3977 hostingOriginOf: an origin of its own, as https/http host[:port]', () => {
  const ok = (a) => hostingOriginOf(a).origin;
  assert.equal(ok('wss://Seat-1.Example.com'), 'https://seat-1.example.com');
  assert.equal(ok('wss://seat.example.com:443/'), 'https://seat.example.com', 'default port dropped, one trailing slash is the root');
  assert.equal(ok('wss://seat.example.com:8443'), 'https://seat.example.com:8443', 'another port is another origin');
  assert.equal(ok('https://a-b-c.trycloudflare.com'), 'https://a-b-c.trycloudflare.com');
  assert.equal(ok('ws://127.0.0.1:24001'), 'http://127.0.0.1:24001');
  assert.equal(ok('http://[::1]:9000'), 'http://[::1]:9000');
});

test('#3977 hostingOriginOf: a path under a shared host (testnet4 2026-11-28), a query, user info, another scheme cannot host', () => {
  for (const [a, why] of [
    ['wss://tn4.bitcoin-arena.io/guardian-3', /tn4\.bitcoin-arena\.io\/guardian-3 is a path under a host shared with other nodes: one node, one origin/],
    ['wss://tn4.bitcoin-arena.io/fed2-1/', /\/fed2-1 is a path under a host/],
    ['https://seat.example.com/a/b', /is a path under a host/],
    ['https://seat.example.com/?x=1', /query or fragment/],
    ['https://seat.example.com#x', /query or fragment/],
    ['https://u:p@seat.example.com', /user info/],
    ['ftp://seat.example.com', /not an http\(s\) or ws\(s\)/],
    ['seat.example.com', /not a URL/],
    ['', /not a URL/],
  ]) {
    const o = hostingOriginOf(a);
    assert.equal(o.origin, null, a);
    assert.match(o.why, why, a);
  }
});

test('#3977 hostingOrigins: two node keys at one origin host neither; one key named twice is one node; order kept', () => {
  const got = hostingOrigins([
    { node: A, endpoint: 'wss://a.example' },
    { node: B, endpoint: 'wss://shared.example' },
    { node: C, endpoint: 'https://shared.example:443' },   // the same origin as B's
    { node: A, endpoint: 'wss://a.example/' },              // A again: still one node at a.example
    { node: Uint8Array.from(Buffer.from(D, 'hex')), endpoint: 'wss://shared.example/guardian-4' },
    { node: 'EE'.repeat(32), endpoint: null },
  ]);
  assert.deepEqual(got.map((r) => r.node), [A, B, C, A, D, 'ee'.repeat(32)]);
  assert.deepEqual(got.map((r) => r.origin), ['https://a.example', null, null, 'https://a.example', null, null]);
  assert.match(got[1].why, /^https:\/\/shared\.example answers for 2 node keys: one node, one origin - none of them hosts there/);
  assert.equal(got[1].why, got[2].why);
  assert.match(got[4].why, /path under a host/, 'a path is refused for the path, not counted at the host\'s origin');
  assert.equal(got[5].why, 'no address');
  assert.deepEqual(hostingOrigins([]), []);
  assert.deepEqual(hostingOrigins(null), []);
});
