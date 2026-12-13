// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4721 (wf20 c1-seat-nostr-1): ONE LISTED SEAT'S SLOW PAGES HOLD THE GAME RELAY'S STANDING READ FOR HOURS (P4: one of n blocks all).
// tools/nostr-relay.mjs readStanding reads the listed seats one after the other, per game, page after page: each page may take up to
// 30 s (AbortSignal.timeout(30000)) and a seat may chain up to 200 pages by answering `next`. One listed seat (bonded, modified code)
// that answers every GET /season-rounds page with a valid, empty page and a `next` cursor just inside the 30 s holds the read
// 200 x 30 s = 100 min per game (3 games by default: ~5 h) - every seat listed after it is asked only then, so a newly staked player
// gets relay standing (no proof of work, never evicted) hours late; the host starts a new refresh every 10 min without waiting for the
// last one, so ~30 such reads run at once, each asking every honest seat for its 90-day pages again.
// SAFE BEHAVIOUR: one seat's slow answers cannot hold the standing read past the relay's own refresh interval (10 min): the seats listed
// after it are still asked within it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../tools/nostr-relay.mjs', import.meta.url), 'utf8');
const fn = src.slice(src.indexOf('export async function readStanding'), src.indexOf('\nconst refresh'));
const readStanding = new Function(`return (${fn.replace('export ', '')});`)();

const hex = (b) => b.toString(16).padStart(2, '0').repeat(32);
const ALICE = hex(0xa1), ALICE_RK = hex(0xa2);
const entry = (player, roundKey) => ({ player, roundKey, stakeMsat: '100000', payoutMsat: '190000', outcome: 'WON', score: 3 });
const REFRESH_MS = 600000;   // the host's setInterval(refresh, 600000)

test('wf20 c1-seat-nostr-1: one listed seat answering each page in 29 s with a next cursor does not hold the standing read past 10 min', async () => {
  let clock = 1_800_000_000_000;
  const realNow = Date.now;
  Date.now = () => clock;   // a fix may bound the read by the clock: the virtual one moves with the bad seat's answers
  const askedAt = new Map();
  let badPages = 0;
  const fetcher = async (url) => {
    const u = String(url);
    if (u.startsWith('https://bad-seat.example')) {
      badPages++;
      clock += 29_000;   // just inside the 30 s page timeout
      return { ok: true, status: 200, json: async () => ({ rounds: [], next: `cursor${badPages}` }) };
    }
    const base = u.slice(0, u.indexOf('/season-rounds'));
    if (!askedAt.has(base)) askedAt.set(base, clock);
    return { ok: true, status: 200, json: async () => ({ rounds: [{ roundId: hex(0x11), entries: [entry(ALICE, ALICE_RK)] }], next: null }) };
  };
  const start = clock;
  let got;
  try {
    got = await readStanding(['https://bad-seat.example', 'https://seat-a.example', 'https://seat-b.example'], ['rock-paper-scissors'], fetcher);
  } finally { Date.now = realNow; }
  assert.ok(got.has(ALICE), 'the staked player both honest seats name has standing in the end');
  const late = (askedAt.get('https://seat-a.example') ?? Infinity) - start;
  assert.ok(late <= REFRESH_MS,
    `the honest seat listed after the slow one was first asked ${Math.round(late / 60000)} min into the read (${badPages} pages of 29 s from one seat); ` +
    `a newly staked player's relay standing waits that long per game, and the host starts a new overlapping read every 10 min`);
});
