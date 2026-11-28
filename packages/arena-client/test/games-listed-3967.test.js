// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3967 (#3924 step 2, §25A.2): a game is listed by the chain census - 7 nodes with 34 % of the bonded capital host it - and every
// fact a round needs of it comes from the signed manifest the nodes served; the page build carries no compiled known-good table.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fetchGames } from '../src/games.js';
import { censusListing, gameListing, GAME_LISTED_MIN_NODES, GAME_LISTED_MIN_BPS } from '../../arena-protocol/src/game-listing.js';
import { holdManifest, heldGame, entryOfManifest, clearHeldGames, setListingCensus, listingOf } from '../../arena-protocol/src/game-registry.js';
import { gameIsKnownGood, feeOfKnownGame, marketOf, sharedWorldOf } from '../../arena-protocol/src/known-game.js';
import { KNOWN_GOOD_GAMES } from '../../arena-protocol/src/known-games.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { MARKET } from '../../arena-node/test/plugins/market/index.js';
import { decodeManifest, encodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { reserveBpsOf } from '../../arena-protocol/src/fee.js';

const key = (n) => new Uint8Array(32).fill(n);
const row = (n, bondSats, hosted) => ({ pubkey: key(n), bondSats, roles: ['game', 'settlement'], hostedGames: hosted });
const G = key(0xaa), H = key(0xbb);
const NB = NEXTBLOCK.gameId, NBHEX = toHex(NB);
const NB_CORE = NEXTBLOCK.manifest.cores[0];

beforeEach(() => clearHeldGames());

test('#3967 listed: at least 7 nodes holding at least 34 % of the bonded capital host it; one operator\'s outputs are one node', () => {
  assert.equal(GAME_LISTED_MIN_NODES, 7); assert.equal(GAME_LISTED_MIN_BPS, 3400n);
  // 10 nodes of 100 sat each: 7 hosting G = 70 % -> listed; 6 hosting H -> not (nodes)
  const ten = Array.from({ length: 10 }, (_, i) => row(i + 1, 100n, [...(i < 7 ? [G] : []), ...(i < 6 ? [H] : [])]));
  const l = censusListing(ten);
  assert.equal(l.get(toHex(G)).listed, true); assert.equal(l.get(toHex(G)).nodes, 7); assert.equal(l.get(toHex(G)).bps, 7000);
  assert.equal(l.get(toHex(H)).listed, false); assert.match(l.get(toHex(H)).why, /hosted by 6 nodes/);
  // 7 small hosts beside one large non-host: 7 x 34 against 7 x 34 + 462 -> exactly 34 % listed; one sat more for the large one -> not
  const at = (big) => gameListing([...Array.from({ length: 7 }, (_, i) => row(i + 1, 34n, [G])), row(9, big, [])], G);
  assert.equal(at(462n).bps, 3400); assert.equal(at(462n).listed, true);
  assert.equal(at(463n).listed, false); assert.equal(at(463n).bps, 3395);
  // one node key with seven bond outputs is one node
  const one = Array.from({ length: 7 }, () => row(1, 100n, [G]));
  assert.equal(gameListing(one, G).nodes, 1); assert.equal(gameListing(one, G).listed, false);
  assert.deepEqual(gameListing([], G), { listed: false, nodes: 0, bps: 0, why: 'hosted by no node of the census: unlisted' });
});

test('#3967 a round\'s game is its held, signed manifest: not held refused; unlisted only once confirmed; listed takes stakes', () => {
  const cfg = NB_CORE.configs[0], core = NB_CORE.hash;
  assert.match(gameIsKnownGood(NB, core, cfg, { protocolVersion: 40 }).why, /whose signed manifest no node served this page/);
  holdManifest(NEXTBLOCK.manifest);
  const un = gameIsKnownGood(NB, core, cfg, { protocolVersion: 40 });
  assert.equal(un.ok, false); assert.equal(un.unlisted, true); assert.match(un.why, /not listed by the census: it takes a stake only after you confirm it/);
  assert.match(listingOf(NB).why, /no census verified yet/);
  const conf = gameIsKnownGood(NB, core, cfg, { protocolVersion: 40, confirmed: new Set([NBHEX]) });
  assert.equal(conf.ok, true); assert.equal(conf.confirmed, true);
  setListingCensus(() => ({ entries: Array.from({ length: 7 }, (_, i) => row(i + 1, 100n, [NB])) }));
  const ok = gameIsKnownGood(NB, core, cfg, { protocolVersion: 40 });
  assert.equal(ok.ok, true); assert.equal(ok.confirmed, undefined);
  // the manifest still binds: a core or a config it does not list is refused even for a listed game
  assert.match(gameIsKnownGood(NB, key(0x01), cfg, { protocolVersion: 40 }).why, /does not list/);
  assert.match(gameIsKnownGood(NB, core, key(0x02), { protocolVersion: 40 }).why, /not a config nextblock lists/);
});

test('#3967 a market\'s fee, terms and outcomes come from its manifest, and `known` is the census listing', () => {
  const m = MARKET.registration;
  assert.equal(marketOf(m.gameId), null);
  holdManifest(m.manifest);
  assert.equal(marketOf(m.gameId).known, false);
  setListingCensus(() => ({ entries: Array.from({ length: 7 }, (_, i) => row(i + 1, 100n, [m.gameId])) }));
  assert.equal(marketOf(m.gameId).known, true);
  assert.deepEqual(marketOf(m.gameId).outcomes, [...m.manifest.outcomes]);
  assert.ok(feeOfKnownGame(m.gameId));
  assert.equal(gameIsKnownGood(m.gameId, key(0), key(0), { protocolVersion: 40 }).market, true);
});

// EVERY MANIFEST THE PINNED APPS SHIP: what the registry reads of it is what the compiled table said - nothing a round needs is lost
test('#3967 the registry reads of every shipped manifest what the compiled table held for it', async () => {
  const roots = ['nextblock', 'rock-paper-scissors', 'btc-updown'].map((a) => new URL(`../../${a}/plugin/`, import.meta.url)).filter((u) => existsSync(u));
  if (!roots.length) return;
  const hexes = new Set();
  for (const u of roots) for (const f of readdirSync(u).filter((x) => x.endsWith('.js'))) {
    let mod; try { mod = await import(new URL(f, u).href); } catch { continue; }
    for (const [k, v] of Object.entries(mod)) if (/MANIFEST.*_HEX$/.test(k) && typeof v === 'string') hexes.add(v);
  }
  let compared = 0;
  for (const h of hexes) {
    const m = decodeManifest(fromHex(h)), id = toHex(gameIdOf(m)), want = KNOWN_GOOD_GAMES[id];
    if (!want) continue;
    const e = entryOfManifest(m);
    assert.equal(e.name, want.name, id);
    assert.deepEqual(e.cores, Object.fromEntries(Object.entries(want.cores).map(([c, cs]) => [c, [...cs]])), `${want.name} ${id.slice(0, 8)} cores`);
    assert.deepEqual(e.sharedWorld, [...(want.sharedWorld || [])], `${want.name} ${id.slice(0, 8)} shared world`);
    assert.equal(e.seatsPerTable, want.seatsPerTable === true, `${want.name} ${id.slice(0, 8)} tables`);
    assert.equal(e.gameDonationSetId, want.gameDonationSetId);
    assert.equal(e.requiredProtocolVersion, want.requiredProtocolVersion, `${want.name} ${id.slice(0, 8)} version`);
    if (want.attested) {
      const { networks, ...att } = want.attested; void networks;
      assert.deepEqual(e.attested, { ...att, outcomes: [...att.outcomes], attestors: [...att.attestors], ...(att.attestDraw ? { attestDraw: { ...att.attestDraw } } : {}) }, `${want.name} ${id.slice(0, 8)} market`);
      // the reserve rate is the manifest's (fee.js reserveBpsOf, what the fee locks are computed by): the table had left it out of three
      // Up/Down versions whose manifests name 20 bps, so the seat's no-reserve-key pause did not cover them
      const fee = want.fee ? { ...want.fee, ...(reserveBpsOf(m) ? { reserveBps: reserveBpsOf(m) } : {}) } : undefined;
      assert.deepEqual(e.fee ? { ...e.fee } : undefined, fee, `${want.name} ${id.slice(0, 8)} fee`);
      assert.deepEqual(e.terms ? { a: String(e.terms.resolveAfterCloseMs), b: String(e.terms.deadlineAfterResolveMs) } : undefined,
        want.terms ? { a: want.terms.resolveAfterCloseMs, b: want.terms.deadlineAfterResolveMs } : undefined, `${want.name} ${id.slice(0, 8)} terms`);
      assert.equal(e.periodMs === undefined ? undefined : String(e.periodMs), want.periodMs, `${want.name} ${id.slice(0, 8)} period`);
    }
    compared++;
  }
  assert.ok(compared >= 30, `${compared} manifests compared`);
  // the shared world of a game is read by its id, held or not (seed.js, the node's replay)
  assert.deepEqual(sharedWorldOf(NB), [...(KNOWN_GOOD_GAMES[NBHEX].sharedWorld || [])]);
});

test('#3967 fetchGames: `known` and `listed` from the census it is handed, every signed manifest held', async () => {
  const listedRow = (p) => ({ id: toHex(p.gameId), name: p.name, title: p.name, icon: null, manifest: toHex(encodeManifest(p.manifest)) });
  const fetcher = async (url) => new Response(JSON.stringify({ games: [listedRow(MARKET.registration), listedRow(NEXTBLOCK)] }), { status: 200 });
  const census = { entries: Array.from({ length: 7 }, (_, i) => row(i + 1, 100n, [NB])) };
  const got = await fetchGames({ nodes: ['http://a'], fetcher, census });
  assert.deepEqual(got.games.map((g) => [g.name, g.known, g.listed, g.listing.nodes]), [['nextblock', true, true, 7], ['btc-close', false, false, 0]]);
  assert.ok(heldGame(NB) && heldGame(MARKET.registration.gameId), 'both held');
  const none = await fetchGames({ nodes: ['http://a'], fetcher, census: null });
  assert.deepEqual(none.games.map((g) => g.known), [false, false], 'no census: nothing is listed');
});

test('#3967 the page\'s client bundle carries no compiled known-good table', () => {
  const ROOT = new URL('../../../', import.meta.url).pathname;
  const dir = mkdtempSync(join(tmpdir(), 'blwp-3967-'));
  execFileSync(process.execPath, [ROOT + 'packages/arena-client/tools/bundle.js'], { env: { ...process.env, ARENA_BUNDLE_OUT: dir }, stdio: 'pipe' });
  const js = readFileSync(join(dir, 'arena-client.js'), 'utf8');
  assert.equal(/KNOWN_GOOD_GAMES/.test(js), false, 'KNOWN_GOOD_GAMES is in the bundle');
  for (const id of Object.keys(KNOWN_GOOD_GAMES)) assert.equal(js.includes(`'${id}': Object.freeze({\n    name:`), false, id);
});
