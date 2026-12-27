// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SOMEBODY WHO WAITS IS NOT HELD UP BY THE LOBBY'S SLOW READS (kanban #6024, the critic's measurements of 2026-12-23): a Rock Paper Scissors reveal after a reload has 10 s. It joined
// the lobby's read of the same series (3, 8, 9 s with 1, 3, 4 silent seats; 1 s before) or round (3, 9, 10 s), and waited in the line of template reads (16 and 32 s).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchRound, forgetRounds } from '../src/join.js';
import { seriesId, seriesRound } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';

const b32 = (n) => new Uint8Array(32).fill(n), PERIOD = 900000n, G = 1800000000000n + PERIOD - (1800000000000n % PERIOD);
const nodes = Array.from({ length: 14 }, (_, i) => `https://seat${i + 1}.example`);
/** `series` series of two rounds; the seats in `lines` never answer /series-template, those in `contracts` never /round. */
function world(series, { lines = 0, contracts = 0, serveMs = 50 } = {}) {
  const line = new Map(), round = new Map(), w = { ids: [], open: 0, most: 0, reads: 0 };
  for (let n = 0; n < series; n++) {
    const t = { networkId: b32(0x4e), configHash: new Uint8Array(32), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0xa0), simCoreHash: new Uint8Array(32), startTimeMs: G, entryCloseMs: G,
      objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0),
      censusHeight: 964900 + n, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 100000n, blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656,
      spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], protocolVersion: 3, seriesPeriodMs: PERIOD, seriesCount: 96 };
    line.set(toHex(seriesId(t)), seriesLineOf(t));
    w.ids.push([0, 1].map((i) => { const c = seriesRound(t, i), id = toHex(roundId(c)); round.set(id, encodeRoundContract(c)); return id; }));
  }
  const never = (o) => new Promise((_, no) => { const e = () => no(new Error('silent')); if (o.signal.aborted) e(); o.signal.addEventListener('abort', e); });
  w.fetcher = async (u, o = {}) => {
    const url = new URL(u), id = url.searchParams.get('id'), at = nodes.indexOf(url.origin), template = url.pathname === '/series-template';
    if (template) { w.reads += 1; w.open += 1; w.most = Math.max(w.most, w.open); }
    try {
      if (at < (template ? lines : contracts)) await never(o);
      await new Promise((go) => setTimeout(go, template ? serveMs : 20));
      return new Response(template ? line.get(id) : round.get(id));
    } finally { if (template) w.open -= 1; }
  };
  return w;
}
const pause = (ms) => new Promise((go) => setTimeout(go, ms));
const timed = async (f) => { const t = Date.now(); await f(); return Date.now() - t; };
beforeEach(() => forgetRounds());

for (const k of [0, 1, 3, 4]) test(`#6024 a reveal while the lobby reads the same series or the same round, ${k} silent seats`, async () => {
  const s = world(1, { lines: k }), [a, b] = s.ids[0];
  fetchRound(a, nodes, { fetcher: s.fetcher, calm: true }).catch(() => {}); await pause(50);
  const series = await timed(() => fetchRound(b, nodes, { fetcher: s.fetcher }));
  forgetRounds();
  const r = world(1, { contracts: k }), [c, d] = r.ids[0];
  await fetchRound(d, nodes.slice(4), { fetcher: r.fetcher });   // the series is known, only the round is missing
  fetchRound(c, nodes, { fetcher: r.fetcher, calm: true }).catch(() => {}); await pause(50);
  const round = await timed(() => fetchRound(c, nodes, { fetcher: r.fetcher }));
  console.log(`  FACTS ${k} silent: the reveal has its round after ${series} ms (same series), ${round} ms (same round)`);
  assert.ok(series < 1500 && round < 1500, `${series} ms, ${round} ms`);
});

for (const k of [0, 1, 2, 4]) test(`#6024 a lobby start of 16 series and a reveal of another one second in, ${k} silent seats`, async () => {
  const w = world(17, { lines: k }), t = Date.now();
  const lobby = Promise.all(w.ids.slice(0, 16).map(([a]) => fetchRound(a, nodes, { fetcher: w.fetcher, calm: true }))).then(() => Date.now() - t);
  await pause(1000);
  const reveal = await timed(() => fetchRound(w.ids[16][1], nodes, { fetcher: w.fetcher })), all = await lobby;
  console.log(`  FACTS ${k} silent: lobby ${all} ms, reveal ${reveal} ms, ${w.reads} template reads, ${w.most} open at most`);
  assert.ok(reveal < 1500, `the reveal waited ${reveal} ms`);
  assert.ok(all < 2500 + 2000 * k, `the lobby waited ${all} ms`);
  assert.ok(w.most <= 16 + 14, `${w.most} open`);   // the line, those beside it, and the reveal's own
});

test('#6024 a browser cache that never answers holds nobody', async () => {
  globalThis.caches = { open: () => new Promise(() => {}) };
  try {
    const w = world(2), urgent = await timed(() => fetchRound(w.ids[0][0], nodes, { fetcher: w.fetcher })), calm = await timed(() => fetchRound(w.ids[1][0], nodes, { fetcher: w.fetcher, calm: true }));
    console.log(`  FACTS a dead cache: ${urgent} ms for a reveal, ${calm} ms for the lobby`);
    assert.ok(urgent < 700 && calm < 1600);
  } finally { delete globalThis.caches; }
});
