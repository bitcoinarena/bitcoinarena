// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3924 step 2 (§25A.2 "listed or unlisted replaces the compiled known-good table"; "everything a round needs comes from the signed
// manifest the nodes serve"): node code takes no game from the compiled known-good table. The Next Block ids whose staked rounds refuse
// practice ticks (#2654, #2991) come from the games the seat hosts - their signed manifests - not from known-games.js.
// Hosted manifests first; the compiled table stays as the fallback for ids no longer hosted (a stored open round of a removed version), so
// no seat verdict changes. A newer version not in the table is covered once hosted, by server.js and by each Round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Round, nextblockGameIds, noteNextblockGames } from '../src/round.js';
import { hostedPlugins } from '../src/plugins.js';
import { openStore } from '../src/store.js';
import { KNOWN_GOOD_GAMES } from '../../arena-protocol/src/known-games.js';
import { GAME as V1 } from '../../nextblock/plugin/nextblock.js';
import { GAME as V2 } from '../../nextblock/plugin/nextblock-v2.js';
import { GAME as V3 } from '../../nextblock/plugin/nextblock-v3.js';
import { GAME as V4 } from '../../nextblock/plugin/nextblock-v4.js';
import { GAME as V5 } from '../../nextblock/plugin/nextblock-v5.js';
import { GAME as V6 } from '../../nextblock/plugin/nextblock-v6.js';
import { GAME as V7 } from '../../nextblock/plugin/nextblock-v7.js';
import { GAME as V8 } from '../../nextblock/plugin/nextblock-v8.js';
import { GAME as V9 } from '../../nextblock/plugin/nextblock-v9.js';
import { GAME as V10 } from '../../nextblock/plugin/nextblock-v10.js';
import { GAME as V11 } from '../../nextblock/plugin/nextblock-v11.js';
import { GAME as V12 } from '../../nextblock/plugin/nextblock-v12.js';

const ALL = [V1, V2, V3, V4, V5, V6, V7, V8, V9, V10, V11, V12];
const SRC = fileURLToPath(new URL('../src/', import.meta.url));

// first, before any Round is made in this process: the compiled table is only the fallback for ids not hosted (a round stored while its
// version was hosted stays open after the version leaves the apps list, and Round.batch does not ask the plugin again)
test('#3924: before any game is hosted, the practice refusal set is the known-good Next Block ids (fallback, same verdicts)', () => {
  const knownNb = Object.entries(KNOWN_GOOD_GAMES).filter(([, g]) => g && g.name === 'nextblock').map(([id]) => id.toLowerCase()).sort();
  assert.ok(knownNb.length >= 10);
  assert.deepEqual(nextblockGameIds(), knownNb);
});

test('#3924: in arena-node only round.js reads the compiled known-good table, as that fallback', () => {
  const readers = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(m?js)$/.test(e.name) && /from\s+['"][^'"]*known-games\.js['"]|KNOWN_GOOD_GAMES/.test(readFileSync(p, 'utf8'))) readers.push(p.slice(SRC.length));
    }
  };
  walk(SRC);
  assert.deepEqual(readers, ['round.js']);
});

test('#3924: a Round made with its hosted games names their Next Block ids itself', () => {
  new Round(openStore(), () => 1234, { plugins: ALL });   // v12 is hosted with the manifests it descends from
  const v12 = Buffer.from(V12.gameId).toString('hex');
  assert.ok(nextblockGameIds().includes(v12), 'the hosted v12 (not in the known-good table) is in the practice refusal set');
});

test('#3924: same verdicts - every known-good Next Block version a seat can host is named from its own manifest', () => {
  const hosted = hostedPlugins(ALL);
  noteNextblockGames(hosted);
  const named = new Set(nextblockGameIds());
  const knownNb = Object.entries(KNOWN_GOOD_GAMES).filter(([, g]) => g && g.name === 'nextblock').map(([id]) => id.toLowerCase());
  const hostable = knownNb.filter((id) => hosted.has(id));
  console.log(`[#3924] known-good Next Block ids ${knownNb.length}, hostable here ${hostable.length}, named from manifests ${named.size}`);
  assert.ok(hostable.length >= 10, 'the tree carries the plugins of the known-good Next Block versions');
  for (const id of hostable) assert.ok(named.has(id), `${id.slice(0, 16)} is named from its hosted manifest`);
  // and nothing that is not Next Block
  for (const id of named) assert.equal(hosted.has(id) ? (hosted.get(id).name || hosted.get(id).manifest.gameName) : 'nextblock', 'nextblock');
});
