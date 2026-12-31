// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The Arena page of this tree, served from memory at the paths the site has. `html` changes index.html (a planted fault);
// `stand` replaces a file by its path, or changes its text when it is a function.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { sources, sitePath, fill, withIntegrity, PIN } from '../../../../tools/build-arena-page.mjs';
import { NETWORK_ID_REGTEST } from '../../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../../arena-protocol/src/hash.js';

const REGTEST = toHex(NETWORK_ID_REGTEST);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json' };

// The page runs as itself under /site/ once a node's guard stands there (its first script asks for it). This guard lets everything pass; it is not what is checked.
const GUARD = 'addEventListener("install", () => skipWaiting()); addEventListener("activate", (e) => e.waitUntil(clients.claim()));';
const ARRIVE = `<!doctype html><title>arrive</title><script>
navigator.serviceWorker.register('/site/verify-sw.js', { scope: '/site/' }).then(async (r) => {
  await navigator.serviceWorker.ready;
  sessionStorage.setItem('arena.player.seed', location.hash.slice(1)); sessionStorage.setItem('arena.player.seed.from', 'imported');
  document.title = 'arrived';
});
</script>`;

export async function servePage({ html = (s) => s, stand = {} } = {}) {
  const files = new Map(Object.entries(sources()).map(([rel, file]) => [sitePath(rel), file]));
  const read = (p) => { const own = files.has(p) ? readFileSync(files.get(p)) : null; return !(p in stand) ? own : Buffer.from(typeof stand[p] === 'function' ? stand[p](own.toString('utf8')) : stand[p]); };
  const pin = JSON.parse(readFileSync(PIN, 'utf8'));
  const index = Buffer.from(withIntegrity(fill(html(read('index.html').toString('utf8')), { pin, ui: 0, sizes: {} }), read));
  const server = createServer((req, res) => {
    const at = new URL(req.url, 'http://x');
    // the page's own node runs regtest, so the page stakes in a regtest round without the built-in nodes' word (kanban #8013, census-known.js)
    if (at.pathname === '/network') { res.writeHead(at.searchParams.get('network') === REGTEST ? 409 : 404, { 'content-type': 'application/json' }); return res.end('{}'); }
    let p = decodeURIComponent(at.pathname).replace(/^\/(site\/)?/, '');
    if (!p || p.endsWith('/')) p += 'index.html';
    const body = p === 'index.html' ? index : p === 'verify-sw.js' ? Buffer.from(GUARD) : p === 'arrive.html' ? Buffer.from(ARRIVE) : read(p);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
    res.end(body);
  });
  await new Promise((ok, no) => server.once('error', no).listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${server.address().port}/site/`;
  return { url, close: () => { server.closeAllConnections(); server.close(); } };
}
