// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93-longrun-nostr-2: ONE LISTED SEAT WRITES THE GAME RELAY'S STANDING SET. Since #3866 tools/nostr-relay.mjs readStanding takes
// the UNION of every listed seat's GET /season-rounds entries, and it checks nothing a seat could not make up: no round signature, no
// draw, no other seat's agreement - an entry with a 64-hex player, a different 64-hex roundKey, a payoutMsat and a stakeMsat > 0 is
// enough. One listed seat (bonded, modified code) serves rounds it invented naming any number of fresh keys of its own, and every one of
// them has standing on the game relay within 10 minutes: no proof of work (hasStanding), and oldestUnstanding never evicts its events
// (up to AUTHOR_EVENTS = 500 each). ~400 such keys fill the relay's 200,000-event total with events nobody can evict; from then on every
// author without standing is refused 'blocked: the relay is full' - a new player's first profile and relay list, NWC wallet info, a
// young zap key - proof of work does not help (the #2987 / #3034 lock-out, now from one seat, for as long as the seat keeps serving it:
// the relay re-reads it every 10 minutes, so a long-running relay can never shed it).
// SAFE BEHAVIOUR (ruling #4435, comment 13149, until (c) - standing from threshold-signed season accounts - is built): one listed seat alone adds
// at most 64 identities (64 x 500 = 32,000 of the relay's 200,000 events); #3866's lone-seat identity keeps its standing within that bound.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../tools/nostr-relay.mjs', import.meta.url), 'utf8');
const fn = src.slice(src.indexOf('export async function readStanding'), src.indexOf('\nconst refresh'));
const readStanding = new Function(`return (${fn.replace('export ', '')});`)();

const hex2 = (n) => n.toString(16).padStart(64, '0');
const hex = (b) => b.toString(16).padStart(2, '0').repeat(32);
const ALICE = hex(0xa1), ALICE_RK = hex(0xa2);
const entry = (player, roundKey) => ({ player, roundKey, stakeMsat: '100000', payoutMsat: '190000', outcome: 'WON', score: 3 });
const FAKE = Array.from({ length: 400 }, (_, i) => hex2(0x5000 + i));
const answers = {
  'https://seat-a.example': { node: hex(0x01), next: null, rounds: [{ roundId: hex(0x11), entries: [entry(ALICE, ALICE_RK)] }] },
  'https://seat-b.example': { node: hex(0x02), next: null, rounds: [{ roundId: hex(0x11), entries: [entry(ALICE, ALICE_RK)] }] },
  // the one bad seat: 400 invented rounds, each naming one of its own fresh keys as a staked, paid player
  'https://seat-bad.example': { node: hex(0x03), next: null, rounds: FAKE.map((k, i) => ({ roundId: hex2(0x9000 + i), entries: [entry(k, hex2(0x7000 + i))] })) },
};
const fetcher = async (url) => {
  const base = Object.keys(answers).find((b) => String(url).startsWith(b));
  return { ok: true, status: 200, json: async () => answers[base] };
};

test('q93-longrun-nostr-2 (ruling #4435 b): keys only one listed seat names, unsigned, get standing for at most 64 of them', async () => {
  const got = await readStanding(Object.keys(answers), ['rock-paper-scissors'], fetcher);
  assert.ok(got.has(ALICE), 'the staked player both honest seats name has standing');
  const fake = FAKE.filter((k) => got.has(k)).length;
  assert.ok(fake <= 64, `${fake} of ${FAKE.length} keys named only by one seat's unsigned, invented rounds have relay standing (no PoW, never evicted: 400 x 500 events fill the relay's 200,000 total)`);
});
