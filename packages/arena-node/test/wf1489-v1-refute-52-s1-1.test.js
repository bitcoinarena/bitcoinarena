// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1540 refute (#1489 v1): the bound on another seat's GET /games was put on server.js's two readers (readNetworkApps,
// autoUpdate), but every node also reads every census seat's GET /games in its integrated duty poster (main.js -> duty-poster.js
// -> duty-day.js createGridBase seatCatalog, through familyOf on every pass) with `r.json()` and no byte or game bound, and
// duty-guard catalogOf walks every entry. One census seat answering a 120 MB listing grows the reading node's heap the same way.
// kanban #1723 (#1489 v1 refute of #1540): the same reads are bounded in bytes and in games, measured without watching r.json (the
// bounded reader no longer calls it): how many manifests reach decode, and what the read takes of the seat's stream.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createGridBase } from '../src/duty-day.js';
import { PEER_LISTING_BYTES, PEER_LISTING_GAMES } from '../src/peer-read.js';

const serve = async (body) => { const s = createServer((q, r) => { if (!q.url.startsWith('/games')) { r.writeHead(404); return r.end(); } body(r); });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); return s; };
const base = (E, decode, fetchFn) => createGridBase({ chainCall: async () => 0, censusEntriesAt: async () => [], contractAt: () => ({}), catalogSeats: async () => [E],
  chainSeats: async () => [], decode, idOf: () => new Uint8Array(32), blockHashOf: () => null, donationSetAt: () => null, fetchFn });

test('#1723: a census seat listing 1,000 games has at most PEER_LISTING_GAMES of them decoded', async () => {
  const games = Array.from({ length: 1000 }, (_, i) => ({ id: i.toString(16).padStart(64, '0'), manifest: '00' }));
  const s = await serve((r) => { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ games })); });
  let decoded = 0;
  try {
    await base(`http://127.0.0.1:${s.address().port}`, () => { decoded++; throw new Error('not a manifest'); }).seatCatalog().catch(() => null);
    assert.ok(decoded > 0 && decoded <= PEER_LISTING_GAMES, `${decoded} manifests decoded from one seat's listing`);
  } finally { s.closeAllConnections?.(); s.close(); }
});

test('#1489-v1-refute-52-1: the duty poster\'s catalog read of a census seat\'s 120 MB GET /games is bounded: refused before any manifest is decoded, the read stops', { timeout: 30000 }, async () => {
  let sent = 0, decoded = 0, over;
  const ended = new Promise((ok) => { over = ok; });   // the seat's answer: cut by the reader, or sent whole
  const s = await serve((r) => {
    r.writeHead(200, { 'content-type': 'application/json' }); r.write('{"node":"' + '00'.repeat(32) + '","games":[');
    const chunk = '{"id":"00","manifest":"00","title":"x"},'.repeat(10000);
    const pump = () => { while (sent < 120 * 1048576) { sent += chunk.length; if (r.destroyed) return; if (!r.write(chunk)) return r.once('drain', pump); } r.end('{"id":"00","manifest":"00"}]}'); };
    r.on('close', over); pump();
  });
  // the node's own fetch, watched: the heap it holds right after an answer is parsed, and how many listed games it parsed
  let peak = 0, parsedGames = 0;
  const heap = process.memoryUsage().heapUsed;
  const watched = async (u, o) => { const r = await fetch(u, o); const json = r.json.bind(r);
    r.json = async () => { const v = await json(); peak = Math.max(peak, process.memoryUsage().heapUsed - heap); parsedGames = Array.isArray(v && v.games) ? v.games.length : 0; return v; }; return r; };
  try {
    await base(`http://127.0.0.1:${s.address().port}`, () => { decoded++; throw new Error('x'); }, watched).seatCatalog().catch(() => null);
    await ended;
    const mb = Math.round(peak / 1048576);
    console.log(`the duty poster's heap grew ${mb} MB on one census seat's /games; read stopped after ${Math.round(sent / 1048576)} MB sent, ${parsedGames} games parsed, ${decoded} decoded`);
    assert.ok(mb < 64 && parsedGames <= 64, `one census seat's /games answer took ${mb} MB of the reading node's heap in the duty poster's catalog read, ${parsedGames} games parsed`);
    assert.equal(decoded, 0);
    // the listing was read up to the bound: a read that fails for another reason, before the stream, proves nothing
    assert.ok(sent >= PEER_LISTING_BYTES, `the seat sent ${sent} bytes, less than the ${PEER_LISTING_BYTES} the read is bounded at`);
    assert.ok(sent < 64 * 1048576, `the seat kept streaming: ${Math.round(sent / 1048576)} MB`);
  } finally { s.closeAllConnections?.(); s.close(); }
});
