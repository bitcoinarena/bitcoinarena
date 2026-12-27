// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4678 (wf1489 a20 c1-page-entry-1): THE DAY ROUND ENTRY THE LOGIN PAGE MAKES (ARENA_HOSTED_GO, kanban #3991) WAS PLANNED FROM ONE SEAT'S GET /day-board.
// The page asks the round's seats in list order and takes the FIRST answer (break), then dayEntryOf trusts its `day` (attempts, runTicks, times)
// and its unsigned `runs` rows. One seat listed first that adds a made-up run of this player (attempt 2, ending at the day's last entry tick)
// makes the page sign and send an entry whose run starts at the end of the day - hours after the player was handed to the hoster - and every
// honest seat takes it (dayEntryFits: join <= the close tick, no run of that player held there). The attempt is spent on a run the player never
// sees. Safe behaviour: with no run of this player held by the honest seats, the entry joins at now + the hand-over lead, as each honest seat's
// board says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { dayEntryOf, dayGameOf, DAY_JOIN_LEAD_MS, readDayBoards, freshJoinTick, dayClockRefusal } from '../src/day-entry.js';
import { dayEntryFits, ticksGone } from '../../arena-protocol/src/day-round.js';
import { ticksForMs } from '../../arena-protocol/src/tick.js';
import { handoffStartByMs } from '../src/handoff.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), G = 'ef'.repeat(32), ME = 'aa'.repeat(32);

test('#4678 (audit c1-page-entry-1): one seat\'s /day-board row pushes the honest player\'s day entry to the end of the day', async () => {
  const a = PAGE.indexOf('    const dayBoardsKept = new Map();');   // kanban #5990: the board's read stands before ARENA_HOSTED_GO
  const b = PAGE.indexOf('    // LOOKING (kanban #3978', a);
  assert.ok(a > 0 && b > a, 'index.html has ARENA_HOSTED_GO');
  const now = Date.now();
  const START = now - 5 * 3600000;
  const day = { start: new Date(START).toISOString(), entryOpen: new Date(START + 3600000).toISOString(), entryClose: new Date(START + 86400000 - 400000).toISOString(), attempts: 3, runTicks: 10800 };
  const closeTick = ticksGone(BigInt(START), BigInt(START + 86400000 - 400000));
  const honest = { day, level: { seed: 1 }, runs: [] };
  // the hostile seat: the same day, plus one invented run of this player that ends exactly at the day's last entry tick
  const hostile = { day, level: { seed: 1 }, runs: [{ player: ME, attempt: 2, joinTick: closeTick - day.runTicks }] };
  const nodes = ['https://seat-evil.example', 'https://seat-1.example', 'https://seat-2.example', 'https://seat-3.example', 'https://seat-4.example'];
  const nodeKey = new Map(nodes.map((u, i) => [u, String(i + 1).padStart(2, '0').repeat(32)]));
  const fetch = async (url) => {
    const base = nodes.find((u) => url.startsWith(u));
    const body = { ...(base === nodes[0] ? hostile : honest), node: nodeKey.get(base) };
    return { ok: true, json: async () => JSON.parse(JSON.stringify(body)) };
  };
  let joined = null;
  const w = { console: { log() {}, warn() {}, error() {} }, Object, JSON, String, Number, Array, Math, Promise, Date, AbortSignal, fetch, setTimeout, clearTimeout, Set, location: { hostname: 'arena.example' } };
  w.window = w;
  Object.assign(w, {
    ARENA_ROUND: { gameId: fromHex(G), startTimeMs: BigInt(START), entryCloseMs: BigInt(START + 86400000 - 400000), nodes: [] },
    ARENA_CHAIN: { headers: [], bonds: [] }, ARENA_ADVERT: null,
    ARENA_ENTRY: { playerPubkey: fromHex(ME) },
    ARENA_ROW_NODES: () => nodes,
    ARENA_GAMES_FULL: [{ id: G, manifest: { duty: [{ kind: 4 }], clients: ['11'.repeat(32)] } }],
    ARENA_HOSTED_SESSION_KEY: async () => ({ priv: {}, pub: new Uint8Array(32).fill(3), pkcs8Hex: '00' }),
    ARENA_HOSTED_COMMITTEE: async () => nodes,
    ARENA_HANDOFF: async (x) => ({ ok: true, x }),
    ARENACLIENT: { toHex, fromHex, dayGameOf, dayEntryOf, readDayBoards, freshJoinTick, dayClockRefusal, handoffStartByMs, entryId: () => new Uint8Array(32).fill(5),
      Client: { at: async () => ({ openRound: async () => {}, join: async (e) => { joined = e; } }) } },
  });
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  await w.ARENA_HOSTED_GO(R);
  assert.ok(joined, 'the page made and sent an entry');

  // what every honest seat's board says: attempt 0, from now plus the hand-over's lead
  const fair = dayEntryOf({ board: honest, playerHex: ME, startMs: START, nowMs: now });
  // the entry the page sent is one each honest seat takes (no run of this player held there)
  const dayB = { startMs: BigInt(START), entryOpenMs: BigInt(START + 3600000), entryCloseMs: BigInt(START + 86400000 - 400000), attempts: 3, runTicks: 10800 };
  const fits = dayEntryFits({ day: dayB, entry: joined, held: [], nowMs: Date.now(), slackMs: 0n });
  const hoursLater = (joined.joinTick - fair.joinTick) / Number(ticksForMs(3600000n).ticks);
  console.log(`page joinTick ${joined.joinTick} (honest plan ${fair.joinTick}, close tick ${closeTick}): run starts ${hoursLater.toFixed(1)} h after the hand-over; honest seat takes it: ${fits.ok}`);
  assert.equal(fits.ok, true, 'an honest seat takes the entry the page sent');
  // SAFE: the run starts when the player is handed over, not at the end of the day because one seat said so
  assert.ok(joined.joinTick <= fair.joinTick + Number(ticksForMs(BigInt(DAY_JOIN_LEAD_MS)).ticks),
    `one seat's unsigned /day-board row moved the player's run to tick ${joined.joinTick}, ${hoursLater.toFixed(1)} h after the hand-over (honest seats: ${fair.joinTick})`);
});
