// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5863 (found by the daily play test #5112, 2026-12-19): on a public page a seat named in the census only by a tailnet address goes
// over its public route (ARENA_ALT_ROUTES, daily.json). When that route failed or was closed, the page's routed fetch asked the raw tailnet
// address again; a public page refuses a private address, so the player read "not asked: a private address" and the route's own error (the
// real cause) was lost. SAFE: from a public page no request goes to a private address, and the error that reaches the caller is the route's.
//
// The test runs the page's own script block (extracted from index.html, unchanged) in a vm with a page-like window on a public host; its
// RealFetch is a stub that records every address asked and fails the public route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PAGE = readFileSync(fileURLToPath(new URL('../../../src/arena-ui/index.html', import.meta.url)), 'utf8');

function routedFetchScript() {
  const anchor = PAGE.indexOf('const routes = window.ARENA_ALT_ROUTES');
  assert.ok(anchor > 0, 'index.html carries the routed fetch block');
  const start = PAGE.lastIndexOf('(function () {', anchor);
  const end = PAGE.indexOf('})();', PAGE.indexOf('window.fetch = async function routedFetch', anchor));
  assert.ok(start > 0 && end > start, 'the block is found whole');
  return PAGE.slice(start, end + '})();'.length);
}

const PRIVATE_SEAT = 'seat-a.tail0000.ts.net';
const PUBLIC_ROUTE = 'route.example.org';

/** A public page; the route for the tailnet seat's /guardian-1 path is a public host whose fetch fails with `routeError`. */
function publicPage(routeError) {
  const asked = [];
  const ctx = {
    console, URL, Map, Set, Promise, TypeError, Error, String, Date, DOMException, AbortSignal, Object, JSON,
    location: { hostname: 'play.example.org', href: 'https://play.example.org/', origin: 'https://play.example.org', protocol: 'https:' },
    WebSocket: class { addEventListener() {} send() {} close() {} },
    addEventListener() {},
    ARENA_ALT_ROUTES: { [`${PRIVATE_SEAT}/guardian-1`]: PUBLIC_ROUTE },
    fetch: async (input) => {
      const u = String(typeof input === 'string' ? input : input && input.url);
      if (u === 'daily.json') return { ok: false, json: async () => null };
      asked.push(u);
      if (new URL(u).hostname === PUBLIC_ROUTE) throw new TypeError(routeError);
      return { ok: true, status: 200, json: async () => ({}) };
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(routedFetchScript(), ctx);
  return { page: ctx, asked };
}

const privateAsked = (asked) => asked.filter((u) => new URL(u).hostname === PRIVATE_SEAT);

test('a failed public route reports the route error, and the tailnet address is never asked (#5863)', async () => {
  const { page, asked } = publicPage('fetch failed: route answered nothing');
  const err = await page.window.fetch(`https://${PRIVATE_SEAT}/guardian-1/headers?from=0`).then(() => null, (e) => e);
  assert.ok(err, 'the request fails');
  console.log('error seen by the caller:', err.message, '| asked:', JSON.stringify(asked));
  assert.doesNotMatch(err.message, /private address/, 'the caller is not told "a private address"');
  assert.match(err.message, /route answered nothing/, 'the caller reads the route error');
  assert.equal(privateAsked(asked).length, 0, 'no request to the private address');
  assert.equal(asked.length, 1, 'the public route was asked once');
});

test('a closed public route reports that the route did not answer, not "a private address" (#5863)', async () => {
  const { page, asked } = publicPage('fetch failed: connection reset');
  await page.window.fetch(`https://${PRIVATE_SEAT}/guardian-1/games`).catch(() => {});
  const err = await page.window.fetch(`https://${PRIVATE_SEAT}/guardian-1/games`).then(() => null, (e) => e);
  assert.ok(err, 'the second request fails too');
  console.log('error seen by the caller (route closed):', err.message, '| asked:', JSON.stringify(asked));
  assert.doesNotMatch(err.message, /private address/);
  assert.match(err.message, new RegExp(`${PUBLIC_ROUTE.replace(/\./g, '\\.')}/guardian-1 did not answer a moment ago`), 'the closed route is named');
  assert.equal(privateAsked(asked).length, 0, 'no request to the private address');
});

test('a public seat whose route fails is still asked directly (the fallback stays for public addresses) (#5863)', async () => {
  const { page } = publicPage('fetch failed');
  page.window.ARENA_ALT_ROUTES['seat-b.example.net/guardian-2'] = PUBLIC_ROUTE;
  const got = await page.window.fetch('https://seat-b.example.net/guardian-2/games');
  assert.equal(got.status, 200, 'the public seat itself answers after its route failed');
});
