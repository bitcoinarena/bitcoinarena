// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE LOBBY START READS EACH SERIES' TEMPLATE ONCE (kanban #6024, measured on a preview page 2026-12-23 00:01:25Z: 1,105 requests in 2 s, 106 template reads at each of nine
// seats). Four games are read side by side as the games screen does it, 14 seats, 40 series with 3 rounds each, on a line where a template takes 1.5 s.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchLobby } from '../src/lobby.js';
import { fetchRound, forgetRounds } from '../src/join.js';
import { seriesId, seriesRound } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';

const b32 = (n) => new Uint8Array(32).fill(n), PERIOD = 900000n, NOW = 1800000000000;
const G = BigInt(NOW) + PERIOD - (BigInt(NOW) % PERIOD);
const template = (game, n) => ({
  networkId: b32(0x4e), configHash: new Uint8Array(32), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0xa0 + game), simCoreHash: new Uint8Array(32),
  startTimeMs: G, entryCloseMs: G, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0),
  censusHeight: 964900 + n, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 100000n,
  blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], protocolVersion: 3, seriesPeriodMs: PERIOD, seriesCount: 96 });
const nodes = Array.from({ length: 14 }, (_, i) => `https://seat${i + 1}.example`);
const GAMES = [0, 1, 2, 3], series = new Map(), rounds = new Map(), listed = new Map(GAMES.map((g) => [toHex(b32(0xa0 + g)), []]));
for (const g of GAMES) for (let n = 0; n < 10; n++) {
  const t = template(g, 100 * g + n); series.set(toHex(seriesId(t)), seriesLineOf(t));
  for (let i = 0; i < 3; i++) { const c = seriesRound(t, i), id = toHex(roundId(c)); rounds.set(id, encodeRoundContract(c)); listed.get(toHex(t.gameId)).push({ id, entryCloseMs: String(c.entryCloseMs), game: { id: toHex(t.gameId) }, phase: 'open' }); }
}

function net({ templateMs = 1500, dead = [], bad = [] } = {}) {
  const f = { asks: [], open: 0, most: 0, rounds: 0 };
  f.fetch = async (u, o = {}) => {
    const url = new URL(u), at = url.origin;
    if (url.pathname === '/rounds') return Response.json({ node: 'cd'.repeat(32), nowMs: String(NOW), rounds: listed.get(url.searchParams.get('games')) || [] });
    if (url.pathname === '/round') { f.rounds += 1; await new Promise((go) => setTimeout(go, 20)); return new Response(rounds.get(url.searchParams.get('id'))); }
    const id = url.searchParams.get('id');
    f.asks.push({ at, id }); f.open += 1; f.most = Math.max(f.most, f.open);
    try {
      if (dead.includes(at)) await new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('silent'))));
      await new Promise((go) => setTimeout(go, templateMs));
      return new Response(bad.includes(at) ? [...series].find(([k]) => k !== id)[1] : series.get(id));
    } finally { f.open -= 1; }
  };
  return f;
}
const start = (f) => Promise.all(GAMES.map((g) => fetchLobby({ nodes, preferGames: [toHex(b32(0xa0 + g))], fetcher: f.fetch, verify: () => false, nowMs: NOW })));
beforeEach(() => forgetRounds());

test('#6024 one lobby start on a slow line: at most 50 template reads for 40 series, never more than 16 open', async () => {
  const f = net(), got = await start(f);
  console.log(`  FACTS ${f.asks.length} template reads, ${f.most} open at most, ${f.rounds} contract reads`);
  assert.equal(got.reduce((n, x) => n + x.rows.length, 0), 120, 'a listed round has no row');
  assert.ok(f.asks.length <= 50 && new Set(f.asks.map((x) => x.id)).size === 40);
  assert.ok(f.most <= 16, `${f.most} template reads were open at once`);
});

test('#6024 on a line that answers within a second: one read per series', async () => {
  const f = net({ templateMs: 50 });   // (the lobby keeps the contracts of the test above, so the rounds are read as it reads them)
  await Promise.all([...rounds.keys()].map((id) => fetchRound(id, nodes, { fetcher: f.fetch, calm: true })));
  console.log(`  FACTS ${f.asks.length} template reads, ${f.most} open at most`);
  assert.equal(f.asks.length, 40);
});

test('#6024 a silent seat and one that hands another series\' template are passed over, one more seat at a time', async () => {
  const [id] = [...rounds.keys()], f = net({ templateMs: 10, dead: [nodes[0]], bad: [nodes[1]] });
  const got = await fetchRound(id, nodes, { fetcher: f.fetch, calm: true });
  assert.equal(toHex(roundId(got.contract)), id);
  assert.deepEqual(f.asks.map((x) => x.at), nodes.slice(0, 3));
});

test('#6024 a template read once is taken from the browser\'s cache after a reload, checked by its hash', async () => {
  const store = new Map();
  globalThis.caches = { open: async () => ({ match: async (k) => (store.has(k) ? new Response(store.get(k)) : undefined), put: async (k, r) => { store.set(k, await r.text()); }, keys: async () => [...store.keys()], delete: async (k) => store.delete(k) }) };
  try {
    const [id] = [...rounds.keys()], f = net({ templateMs: 10 });
    await fetchRound(id, nodes, { fetcher: f.fetch });
    await new Promise((go) => setTimeout(go, 20));
    forgetRounds(); await fetchRound(id, nodes, { fetcher: f.fetch });
    assert.equal(f.asks.length, 1, 'the kept template was read again');
    // a cache someone wrote over is not believed
    const k = [...store.keys()][0]; store.set(k, [...series.values()].find((l) => l !== store.get(k)));
    forgetRounds(); await fetchRound(id, nodes, { fetcher: f.fetch });
    assert.equal(f.asks.length, 2);
  } finally { delete globalThis.caches; }
});

test('#6024 only what the hash covers is kept past the page: no seat\'s cut and no signature; no address; and a page without a cache reads the seats', async () => {
  const store = new Map(), make = () => ({ open: async () => ({ match: async (k) => (store.has(k) ? new Response(store.get(k)) : undefined), put: async (k, r) => { store.set(k, await r.text()); }, keys: async () => [...store.keys()], delete: async (k) => store.delete(k) }) });
  const ids = [...rounds.keys()], [id] = ids, last = ids[2], pause = () => new Promise((go) => setTimeout(go, 20));
  // a seat that lies hands the right template with a cut at round 1: this page refuses round 2 from it, the next page does not
  const f = net({ templateMs: 5 }), honest = f.fetch, lie = async (u, o) => { const r = await honest(u, o); return /series-template/.test(u) ? new Response(`${await r.text()} cut=1 creator=${'ab'.repeat(64)}`) : r; };
  globalThis.caches = make();
  try {
    await fetchRound(id, nodes, { fetcher: lie }); await pause();
    assert.equal(store.size, 0, 'a line with a seat\'s cut was kept past the page');
    forgetRounds(); assert.equal(toHex(roundId((await fetchRound(last, nodes, { fetcher: honest })).contract)), last); await pause();
    assert.equal(store.size, 1);
    for (const [k, v] of store) { assert.doesNotMatch(v, /cut=|creator=/); assert.doesNotMatch(`${k} ${v}`, /seat\d+\.example/, 'a seat\'s address went into the store'); }
    // a kept line that names a cut (an older page's) is not taken
    const [k] = store.keys(); store.set(k, `${store.get(k)} cut=1`);
    forgetRounds(); await fetchRound(last, nodes, { fetcher: honest });
  } finally { delete globalThis.caches; }
  // the lobby inside the sign-in page's frame has an origin of its own: there the browser throws at the very name; a node process has none
  Object.defineProperty(globalThis, 'caches', { configurable: true, get() { throw new Error('SecurityError: the context is sandboxed'); } });
  try { forgetRounds(); await fetchRound(id, nodes, { fetcher: honest }); await pause(); } finally { delete globalThis.caches; }
  forgetRounds(); await fetchRound(id, nodes, { fetcher: honest });
});
