// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Prepub K-10 (kanban #4867): the stats Worker built its upstream URL with new URL(path, ORIGIN), so a request path starting with '//'
// (stats.bitcoinarena.io//attacker.example/x) was fetched from attacker.example - with the visitor's cookies - and served on the project's
// own stats subdomain. Safe: every request goes to ORIGIN's host only, and the visitor's cookies never leave the Worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import stats from '../../../src/website/stats/worker.js';

const ENV = { ORIGIN: 'https://umami-tunnel.example', PLAYED_TOKEN: 's3cret-token' };
const call = async (req) => {
  const passed = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (to, o = {}) => { passed.push({ url: String(to), cookie: new Headers(o.headers).get('cookie') }); return new Response('ok', { status: 200 }); };
  try { await stats.fetch(req, ENV); } finally { globalThis.fetch = realFetch; }
  return passed;
};
// new Request normalises '//' only in the authority, so build a Request-like object with the raw URL the edge hands the Worker
const raw = (url, init = {}) => { const r = new Request('https://stats.bitcoinarena.io/', init); return new Proxy(r, { get: (t, k) => (k === 'url' ? url : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) }); };

test('prepub K-10: a path starting with // is not proxied to another host', async () => {
  for (const path of ['//attacker.example/x.html', '//attacker.example:8443/a?b=1', '/\\attacker.example/x', '//user@attacker.example/']) {
    const passed = await call(raw('https://stats.bitcoinarena.io' + path, { headers: { cookie: 'session=abc' } }));
    console.log('  MEASURED:', JSON.stringify({ path, to: passed.map((p) => p.url) }));
    for (const p of passed) assert.equal(new URL(p.url).host, 'umami-tunnel.example', `${path} went to ${p.url}`);
  }
});

test('prepub K-10: the visitor\'s cookies are not handed upstream; normal paths still pass with their query', async () => {
  const passed = await call(new Request('https://stats.bitcoinarena.io/script.js?v=2', { headers: { cookie: 'session=abc' } }));
  assert.equal(passed.length, 1);
  assert.equal(passed[0].url, 'https://umami-tunnel.example/script.js?v=2');
  assert.equal(passed[0].cookie, null);
});
