// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4722 (from audit a20 wf20-c1-page-nostr-3).
// wf20 c1-page-nostr-3: the leaderboard and its badges read a seat's answer with no byte cap. fetchSeason (season-view.js ask) and
// badgeBook (badges-view.js ask) call r.json() on whatever the seat streams - the page gives a season seat 45 s (index.html
// answerMs: 45000, asked again every 30 s while the board is open) and a badge seat 8 s per request. Every other seat answer the page
// reads is cut at a byte cap (readJsonUpTo / answerJsonUpTo: #2740, #2802, #3833, #3834, #3835, #4158); these two are not. One seat
// that streams a padded answer makes the tab buffer and JSON.parse all of it (hundreds of MB in 45 s) - the tab stalls or dies (OOM)
// whenever the player opens the leaderboard.
// SAFE: a seat's /season, /badge-definitions and /badges answers are read to a bounded number of bytes (here: well under 64 MiB);
// the rest is refused as that seat's failure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchSeason, SEASON_ANSWER_BYTES_MAX } from '../src/season-view.js';
import { badgeBook } from '../src/badges-view.js';

const key = (n) => n.toString(16).padStart(2, '0').repeat(32);
const MiB = 1024 * 1024;
const SENT = 64 * MiB;
const LIMIT = 16 * MiB;   // generous: the page's other answer caps are 64 KiB .. 8 MiB
// /season is bounded at the faucet's own 16 MiB (kanban #4761); the reader stops one 1 MiB chunk past it (and the stream may pull one ahead)
const SEASON_LIMIT = SEASON_ANSWER_BYTES_MAX + 2 * MiB;

// a seat's answer that streams `total` bytes of valid JSON, counting what the reader pulled
function padded(head, total, counter) {
  const enc = new TextEncoder();
  const open = enc.encode(head + ',"pad":"'), close = enc.encode('"}');
  const chunk = enc.encode('x'.repeat(MiB));
  let sent = 0, stage = 0;
  return new ReadableStream({
    pull(c) {
      if (stage === 0) { c.enqueue(open); counter.n += open.length; stage = 1; return; }
      if (stage === 1 && sent < total) { c.enqueue(chunk); counter.n += chunk.length; sent += chunk.length; return; }
      if (stage === 1) { c.enqueue(close); counter.n += close.length; stage = 2; return; }
      c.close();
    },
  });
}

test('a season seat\'s padded GET /season answer is not read without limit', async () => {
  const counter = { n: 0 };
  const LIAR = 'https://liar.example', HONEST = 'https://b.example';
  const head = JSON.stringify({ game: { name: 'nextblock' }, days: 7, rows: [], scope: 'network', seats: { asked: 2, answered: 1 } }).slice(0, -1);
  const fetch = async (u) => {
    if (String(u).startsWith(LIAR)) return new Response(padded(head, SENT, counter), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ game: { name: 'nextblock' }, days: 7, rows: [], scope: 'network' }), { status: 200 });
  };
  await fetchSeason({ nodes: [LIAR, HONEST], game: 'nextblock', days: 7, fetch, race: 2 });
  assert.ok(counter.n <= SEASON_LIMIT, `the page read ${(counter.n / MiB).toFixed(1)} MiB of one seat's /season answer (no byte cap)`);
});

test('a badge seat\'s padded GET /badge-definitions and /badges answers are not read without limit', async () => {
  const counter = { n: 0 };
  const LIAR = 'https://liar.example';
  const P = key(0x11);
  const fetch = async (u) => {
    const s = String(u);
    const head = s.includes('/badge-definitions') ? JSON.stringify({ on: true, definitions: [] }).slice(0, -1)
      : JSON.stringify({ player: P, on: true, awards: [], definitions: [] }).slice(0, -1);
    return new Response(padded(head, SENT, counter), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await new Promise((resolve) => {
    const book = badgeBook({ nodes: [LIAR], game: 'nextblock', fetch, onBadges: () => resolve() });
    book.want(P);
    setTimeout(resolve, 20000);
  });
  assert.ok(counter.n <= 2 * LIMIT, `the page read ${(counter.n / MiB).toFixed(1)} MiB of one seat's two badge answers (no byte cap)`);
});
