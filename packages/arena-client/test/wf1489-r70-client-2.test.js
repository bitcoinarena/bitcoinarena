// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r70-client-2 (P5, gap in #3834/#3835/#4017/#4027): TWO MORE SEAT ANSWERS EVERY PAGE READS WHOLE.
// games.js fetchGames takes `r.json()` of every lobby seat's GET /games (chooseTheGame runs it at every page load, up to 8 tries), and
// federations.js federationStatuses takes `r.json()` of every seat's GET /federations (balance, deposit pick, evacuation). Both are bounded
// only by time (2.5-8 s; STATUS_ASK_MS). A browser fetch inflates a Content-Encoding: gzip body by itself, ~1000:1 for spaces, so one seat
// answers ~100 KB on the wire and the page holds and parses ~100 MB - at every load - before GAMES_PER_SEAT / FEDERATION_ROWS_PER_SEAT
// cut anything (they count rows after the parse). #3835 bounded the lobby's /rounds and #4027 lists client.js and join.js reads; these two are
// in neither.
// Safe: each seat's answer is read up to a bound (honest answers are far under 1 MB) and a longer one counts as that seat's alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchGames } from '../src/games.js';
import { federationStatuses } from '../src/federations.js';

const MB = 1024 * 1024;
const BAD_TOTAL = 96 * MB;
const BOUND = 32 * MB;

function hugeBody(counter, head, tail) {
  const chunk = new Uint8Array(MB).fill(0x20);
  let sent = 0;
  return new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(head)); },
    pull(c) {
      if (sent >= BAD_TOTAL) { c.enqueue(new TextEncoder().encode(tail)); c.close(); return; }
      sent += chunk.length; counter.pulled += chunk.length; c.enqueue(chunk);
    },
  });
}

test('r70 client-2a: fetchGames does not read one seat\'s huge GET /games answer whole', async () => {
  const counter = { pulled: 0 };
  const fetcher = async (url) => {
    const origin = new URL(url).origin;
    if (origin === 'http://bad.test') return new Response(hugeBody(counter, '{"games":[', ']}'), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ games: [] }), { status: 200 });
  };
  try { await fetchGames({ nodes: ['http://a.test', 'http://bad.test', 'http://b.test'], fetcher, answerMs: 20000 }); } catch { /* the bound is what is asked */ }
  console.log('  FACTS games pulled MB', Math.round(counter.pulled / MB));
  assert.ok(counter.pulled <= BOUND, `fetchGames read ${Math.round(counter.pulled / MB)} MB of one seat's /games answer (bound ${BOUND / MB} MB): no byte cap, only a timer`);
});

test('r70 client-2b: federationStatuses does not read one seat\'s huge GET /federations answer whole', async () => {
  const counter = { pulled: 0 };
  const fetcher = async (url) => {
    const origin = new URL(url).origin;
    if (origin === 'http://bad.test') return new Response(hugeBody(counter, '{"federations":[', ']}'), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ federations: [] }), { status: 200 });
  };
  try { await federationStatuses({ nodes: ['http://a.test', 'http://bad.test', 'http://b.test'], census: null, verify: () => false, fetcher }); } catch { /* the bound is what is asked */ }
  console.log('  FACTS federations pulled MB', Math.round(counter.pulled / MB));
  assert.ok(counter.pulled <= BOUND, `federationStatuses read ${Math.round(counter.pulled / MB)} MB of one seat's /federations answer (bound ${BOUND / MB} MB): no byte cap, only a timer`);
});
