// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY GAME A SEAT CAN HOST IS ONE THE PAGE KNOWS (the live break of 2026-10-16 05:19Z): once the seats
// listed nextblock v3's rounds the page found v3 (b8b88e23) nowhere in KNOWN_GOOD_GAMES and showed "Tick Tock, Next Block cannot be
// loaded". Every module under the seats' game packages' plugin/ that exports a GAME with a manifest - what a seat's ARENA_APPS loads - must be
// listed by its game id, under its manifest's name, with every core its manifest names; a new version that is not fails here first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, existsSync } from 'node:fs';
import { KNOWN_GOOD_GAMES } from '../../arena-protocol/src/known-games.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { holdManifest, heldGame, clearHeldGames } from '../../arena-protocol/src/game-registry.js';
import { gameIsKnownGood } from '../../arena-protocol/src/known-game.js';
import { encodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';

const ROOT = new URL('../../', import.meta.url);
// THE PACKAGES THE SEATS' ARENA_APPS LOAD (hello-world is the developer sample, hosted by no seat)
const HOSTED_PACKAGES = ['nextblock', 'rock-paper-scissors', 'btc-updown'];
// RETIRED (kanban #5536, ruling 104241 of 2026-12-18): no seat runs rounds of these, so the page needs no entry - Up or Down 28-30, RPS 16-18, Next Block 10-11
const RETIRED = new Set([
  '4908f9a51b9e062afbaadb21de49016005cebde1aaade80a9cfcb92787e943fb', '38dae73896e3c2a5a81dad0dbb9c2e506d2a300e78b68495f03d32e8741c3c7f',
  '39c0c47a5b4ae803c4316d1199ffde6ca529fc813aa97f93897c4b7b4951053b', '8842175c7ff0a02d32f20686f50fc847f5d1dba2dd55729eca45c0d78f138ccf',
  'f73fa0eb3f71e5584db11ecb8642ba7ceff952f004e7b66ba9563414089f2c42', '94b9c7751333c2e5642d3602dac82d147934e5cf1e1d61a4c944c2f33e13c6cd',
  'e10f9f8e8f1ec55ce1c3d360dd43ad32f88ac3197ce710d268f42a43f3eb002a', 'd5ba55920a82ddf45bc83d9e5ce43671b48d9da33e2df5f166f5f531642e7db2',
]);

test('no retired game version is still listed', () => {
  assert.deepEqual([...RETIRED].filter((id) => KNOWN_GOOD_GAMES[id]), [], 'a listed version is live: retiring it would hide it from this test');
});

test('every hosted game version is known to the page, by id, name and cores', async () => {
  const seen = [];
  const misses = [], byManifest = [];
  for (const pkg of readdirSync(ROOT).filter((p) => HOSTED_PACKAGES.includes(p))) {
    const dir = new URL(`${pkg}/plugin/`, ROOT);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
      let mod; try { mod = await import(new URL(f, dir).href); } catch { continue; }
      const g = mod.GAME;
      if (!g || !g.manifest) continue;
      const id = toHex(gameIdOf(g.manifest));
      seen.push(`${pkg}/${f} ${id.slice(0, 8)}`);
      if (RETIRED.has(id)) continue;
      const at = `${pkg}/plugin/${f}: game ${id} (${g.manifest.gameName} v${g.manifest.version})`;
      const k = KNOWN_GOOD_GAMES[id];
      // NOT IN THE TABLE (#3967, §25A.2): the versions since 18 December. The page takes them by the signed manifest the nodes serve and the
      // census that lists them, with the page's own judge: held, and a paying round on each of its cores is let through
      if (!k) {
        clearHeldGames(); holdManifest(toHex(encodeManifest(g.manifest)));
        if (!heldGame(id)) { misses.push(`${at}: the page does not hold its signed manifest - a page shown its rounds cannot load it`); continue; }
        for (const core of (g.manifest.cores || []).length ? g.manifest.cores : [{ hash: new Uint8Array(32), configs: [new Uint8Array(32)] }])
          for (const config of core.configs || []) {
            const j = gameIsKnownGood(gameIdOf(g.manifest), core.hash, config, { protocolVersion: 42, listing: { listed: true } });
            if (!j.ok) misses.push(`${at}: a listed round is refused: ${j.why}`);
          }
        byManifest.push(`${pkg} v${g.manifest.version}`); clearHeldGames(); continue;
      }
      if (k.name !== g.manifest.gameName) misses.push(`${at} is listed under the name ${k.name}`);
      for (const c of g.manifest.cores || []) if (!k.cores[toHex(c.hash)]) misses.push(`${at}: core ${toHex(c.hash)} is not listed`);
    }
  }
  assert.ok(seen.length >= 3, `found ${seen.length} hosted games`);
  assert.deepEqual(misses, [], `${misses.length} hosted game version(s) the page does not know:\n${misses.join('\n')}`);
  console.log('  FACTS:', seen.join(', '), '; by the signed manifest:', byManifest.join(', '));
});
