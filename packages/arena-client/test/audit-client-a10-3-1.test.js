// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT client-a10-3-1 (find, verify, report - never fix): the page's own fetch guard (src/arena-ui/index.html, guardedFetch / closeKey,
// kanban #593/#594) closes "a host or route - its origin and first path segment" for 5 min (30 min from the second time) when a GET of
// /headers, /rounds or /games answers 404. The key is taken from the REQUEST URL's first path segment, not from the node base the
// request was made for. A link (lobby or join link, node=...) that names an honest path seat with one more segment
// (https://seats/guardian-1/x) makes the page ask https://seats/guardian-1/x/games; the honest seat answers 404 ('no such door'), and the
// page closes https://seats/guardian-1 - the honest seat itself. Every later request of the tab to that seat (lobby, join, collect,
// /lock-settlement, /forfeit ...) fails at once with "not asked: ... did not answer a moment ago", without reaching the seat.
//
// The test runs the page's own script block (extracted from index.html, unchanged) in a vm with a page-like window, over two honest
// seats served on one local host under path prefixes, as the live seats are (https://h/guardian-1 .. /guardian-7, seat-identity.js).
// SAFE: a 404 under a deeper path than the seat's base does not close the seat; the honest seat is still asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fetchGames } from '../src/games.js';

const PAGE = readFileSync(fileURLToPath(new URL('../../../src/arena-ui/index.html', import.meta.url)), 'utf8');

/** The page's routed WebSocket / fetch block, exactly as index.html carries it. */
function routedFetchScript() {
  const anchor = PAGE.indexOf('const routes = window.ARENA_ALT_ROUTES');
  assert.ok(anchor > 0, 'index.html carries the routed fetch block');
  const start = PAGE.lastIndexOf('(function () {', anchor);
  const end = PAGE.indexOf('})();', PAGE.indexOf('window.fetch = async function routedFetch', anchor));
  assert.ok(start > 0 && end > start, 'the block is found whole');
  return PAGE.slice(start, end + '})();'.length);
}

/** Two honest seats on one host, under /guardian-1 and /guardian-2 (the live layout); any other door answers 404 'no such door'. */
function seatsServer() {
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url);
    const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
    const m = /^\/(guardian-[12])(\/[^?]*)?(\?.*)?$/.exec(req.url);
    const door = m ? (m[2] || '/') : null;
    if (m && door === '/games') { res.writeHead(200, cors); res.end(JSON.stringify({ node: null, games: [] })); return; }
    if (m && door === '/lock-settlement') { res.writeHead(200, cors); res.end(JSON.stringify({ state: 'PENDING' })); return; }
    res.writeHead(404, { 'access-control-allow-origin': '*', 'content-type': 'text/plain' }); res.end('no such door');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, asked, base: `http://127.0.0.1:${server.address().port}` })));
}

/** A page-like window running the page's block; its RealFetch is Node's fetch. */
function pageWindow() {
  const ctx = {
    console, URL, Map, Set, Promise, TypeError, Error, String, Date, DOMException, AbortSignal,
    location: { hostname: '127.0.0.2', href: 'http://127.0.0.2/', origin: 'http://127.0.0.2', protocol: 'http:' },
    WebSocket: class { addEventListener() {} send() {} close() {} },
    addEventListener() {},
    ARENA_ALT_ROUTES: {},
    fetch: async (input, init) => (String(input) === 'daily.json' ? { ok: false, json: async () => null } : fetch(input, init)),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(routedFetchScript(), ctx);
  return ctx;
}

test('a link naming an honest path seat with one more segment does not close that seat for the tab (a10-3-1)', async () => {
  const { server, asked, base } = await seatsServer();
  try {
    const page = pageWindow();
    const honest1 = `${base}/guardian-1`, honest2 = `${base}/guardian-2`;
    const pageFetch = (u, o) => page.window.fetch(u, o);

    // the page reads the honest seats first (they answer, as they do on any lobby read)
    const first = await fetchGames({ nodes: [honest1, honest2], fetcher: pageFetch, verify: () => true });
    assert.equal(first.refused.length, 0, `both honest seats answer /games: ${first.refused.join('; ')}`);

    // the link adds one more segment under each honest seat; the seats answer that /games with 404 ('no such door')
    const linked = await fetchGames({ nodes: [honest1, honest2, `${honest1}/x`, `${honest2}/x`], fetcher: pageFetch, verify: () => true });
    console.log('link read refused:', JSON.stringify(linked.refused));
    console.log('closed routes after the link read:', JSON.stringify(page.window.ARENA_CLOSED_ROUTES()));

    // the honest seats, asked again by the page: a lobby read, then a collect's /lock-settlement
    const askedBefore = asked.length;
    const again = await fetchGames({ nodes: [honest1, honest2], fetcher: pageFetch, verify: () => true });
    let settle = null;
    try { const r = await pageFetch(`${honest1}/lock-settlement?round=${'ab'.repeat(32)}`); settle = `answered ${r.status}`; }
    catch (e) { settle = `not sent: ${e.message}`; }
    const reached = asked.slice(askedBefore);
    console.log('MEASURED a10-3-1:', JSON.stringify({ closed: page.window.ARENA_CLOSED_ROUTES(), againRefused: again.refused, settle, reachedSeat: reached }));

    assert.deepEqual(again.refused, [], `the honest seats were not asked again after a link's sub-path answered 404: ${again.refused.join('; ')}`);
    assert.match(settle, /^answered 200/, `the honest seat's /lock-settlement was not sent: ${settle}`);
    assert.deepEqual([...page.window.ARENA_CLOSED_ROUTES()], [],   // copied out of the vm's realm (kanban #4390)
      'a 404 under a deeper path closed the honest seat\'s own route');
  } finally {
    server.close();
  }
});
