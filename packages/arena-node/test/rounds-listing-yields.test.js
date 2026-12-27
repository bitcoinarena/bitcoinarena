// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT KEEPS ANSWERING WHILE IT LISTS ROUNDS (2026-10-04 07:15: "One listing held seat 1's loop 7.1 s. Cut that.").
// Measured live before the cut: seat 7, one uncached GET /rounds of 1709 rounds held the loop 6368 ms and /identity waited
// 6383 ms. Here a node holding four series (every round of the next 72 h) is asked for its whole listing while /identity
// is asked every 10 ms: no large share of the work may be in one turn of the loop, and two listings asked together are one build, one answer.
// Counted is the processor time the two asks for the listing use in one turn (own-cpu.js), not how long /identity waited: on a runner busy with other
// test files that was up to 481 ms with no turn at fault (kanban #7692), and the thread's other work in that turn is not the listing's (kanban #7739). A turn that waits without working, as on a slow disk, is therefore not seen here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Server } from 'node:http';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { seriesTemplate, seriesIndexAt } from '../../arena-protocol/src/series.js';
import { HOSTED } from './plugins/hosted.js';
import { ownCpu } from './own-cpu.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1790600000000;
const base = (nodes) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1,
  gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 0n, entryCloseMs: 0n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 4920,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
});

test('a whole /rounds listing does not hold the loop: /identity is answered while it is built, and two asks share one build', async (t) => {
  const first = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, now: () => NOW });
  const nodes = [first.round.pubkey];
  await first.close();
  const k0 = seriesIndexAt(NETWORK_ID_REGTEST, NOW) - 1;
  const series = [0, 1, 2, 3].map((j) => seriesTemplate(base(nodes), k0 + j));
  const s = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => NOW, series });
  try {
    const at = `http://127.0.0.1:${s.port}`;
    // THE SERIES WRITTEN FIRST: the writer writes a series' rounds in steps (444, then 617, then 343 more ...), so 30 ms after the
    // start the store held 266 - the large listing this test is about exists only once they are in (up to 60 s)
    const stored = () => s.round.db.prepare('SELECT count(*) AS n FROM rounds').get().n;
    for (let i = 0; i < 600 && stored() <= 2000; i++) await new Promise((r) => setTimeout(r, 100));
    let listing = true, asks = 0;
    const cpu = ownCpu(), emit = Server.prototype.emit;
    t.mock.method(Server.prototype, 'emit', function (...a) { return a[0] === 'request' && a[1].url.startsWith('/rounds') ? cpu.run(() => emit.apply(this, a)) : emit.apply(this, a); });
    t.after(cpu.stop);
    let longest = 0, worked = 0, squares = 0, before = cpu.ms;
    const turn = () => { const now = cpu.ms, spent = now - before; before = now; worked += spent; squares += spent * spent; longest = Math.max(longest, spent); if (listing) setImmediate(turn); };
    setImmediate(turn);
    const pinger = (async () => {
      while (listing) {
        await (await fetch(`${at}/identity`)).arrayBuffer();
        asks++;
        await new Promise((r) => setTimeout(r, 10));
      }
    })();
    await new Promise((r) => setTimeout(r, 30));
    const t0 = performance.now();
    const [a, b] = await Promise.all([fetch(`${at}/rounds?ahead=72h`).then((r) => r.text()), fetch(`${at}/rounds?ahead=72h`).then((r) => r.text())]);
    const listMs = performance.now() - t0;
    listing = false; await pinger;
    const rows = JSON.parse(a).rounds.length;
    const held = squares / worked / worked;
    console.log('  FACTS:', JSON.stringify({ rows, listMs: Math.round(listMs), identityAsks: asks, workedMs: Math.round(worked), longestTurnMs: Math.round(longest), held: +held.toFixed(3) }));
    // since kanban #2790 a listing is cut from the window's bounded background build (72 a series and the next 20 min), which this first ask waits for
    // the first ask after a start waits for a bare window's build (kanban #2790: the next 8 a series and the next 15 min)
    assert.ok(rows >= 20, `the node lists ${rows} rounds`);
    assert.equal(a, b, 'two listings asked together answered differently');
    assert.ok(asks >= 3, `/identity was answered ${asks} times while ${rows} rounds were listed in ${Math.round(listMs)} ms`);
    // the share of the work that is in the same turn as a millisecond of it taken at random: what an ask waits behind, and about the same on a fast and a slow
    // runner. Measured, free and on one processor shared with a busy program: 0.05 to 0.08 in slices of LISTING_SLICE_MS, 0.27 to 0.39 without them
    assert.ok(held < 0.15, `a listing of ${rows} rounds held the loop: ${held.toFixed(2)} of its ${Math.round(worked)} ms are in one turn, the longest ${Math.round(longest)} ms`);
  } finally { await s.close(); }
});
