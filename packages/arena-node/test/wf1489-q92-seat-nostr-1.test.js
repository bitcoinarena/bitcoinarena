// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #1489 q92-seat-nostr-1 (angle: ONE malicious seat operator). The game relay's host (tools/nostr-relay.mjs) reads standing from every
// listed seat's GET /season-rounds (ARENA_RELAY_STANDING_SEATS, kanban #2847/#3866) with a bare `(await fetcher(...)).json()`: no byte
// bound on a page, in the relay's own process. The node's own read of the same listing is bounded (kanban #1856/#2273: textUpTo
// PEER_LISTING_BYTES a page, SEASON_PEER_ANSWER_BYTES a seat). One listed seat answering a page of hundreds of MB within the 30 s timeout
// makes the relay process buffer it whole, build the string and JSON.parse it - the relay's heap (every player's Nostr login, seeds,
// NWC, NIP-46) - and it is asked again every 10 minutes and at every start.
// SAFE: a seat's standing page is read up to a bound (at most the node's own 48 MB whole-seat bound here); past it the seat counts as
// not answered and the rest of its body is not pulled.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// the host relay tool's own readStanding, taken from its source (importing the tool would start a relay on its port)
const src = readFileSync(new URL('../tools/nostr-relay.mjs', import.meta.url), 'utf8');
const fn = src.slice(src.indexOf('export async function readStanding'), src.indexOf('\nconst refresh'));
const readStanding = new Function(`return (${fn.replace('export ', '')});`)();

const MB = 1024 * 1024;
const BODY_MB = 64;                     // a modest stand-in for the hundreds of MB one seat can send in 30 s

test('q92-seat-nostr-1: one standing seat\'s oversized /season-rounds page is not read whole into the relay process', async () => {
  let pulled = 0;
  const chunk = new Uint8Array(MB).fill(0x20);   // JSON whitespace
  const head = new TextEncoder().encode('{"node":"' + '01'.repeat(32) + '","rounds":[],"next":null');
  const tail = new TextEncoder().encode('}');
  let i = 0;
  const fetcher = async () => new Response(new ReadableStream({
    pull(c) {
      if (i === 0) { c.enqueue(head); pulled += head.length; }
      else if (i <= BODY_MB) { c.enqueue(chunk); pulled += chunk.length; }
      else { c.enqueue(tail); pulled += tail.length; c.close(); }
      i++;
    },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  await readStanding(['https://bad-seat.example'], ['rock-paper-scissors'], fetcher);
  assert.ok(pulled <= 48 * MB,
    `the relay host pulled ${(pulled / MB).toFixed(1)} MB of one seat's single standing page into its own process (no byte bound; the node bounds the same listing at 4 MB a page / 48 MB a seat)`);
});
