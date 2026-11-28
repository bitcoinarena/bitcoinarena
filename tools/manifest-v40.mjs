#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE 2.0 MANIFEST VERSIONS OF NEXT BLOCK, ROCK PAPER SCISSORS AND UP OR DOWN, AS RULED (kanban #3966, spec ruling in card comment 12016):
// each game's next version after its newest placed manifest (tools/fetch-apps.mjs), the same body with the signed `info` and the duty
// template of the ruling, requiring protocol 40 (§25A.2, §25A.4; manifest-info.js).
//
// NOT SIGNED HERE, AND NOT YET (the same ruling, "WHEN TO SIGN"): the versions are signed once, together with #3970, after the poster has
// posted a full day's schedule from exactly these values on the devnet and a paid and a free round of each game settled from them - a
// manifest version is a new game id operators host again, so there is one per game, not two. Each is signed by its game's developer key
// with the dev client and goes on a 2.0 branch of its app's repository:
//     node packages/arena-donor/bin/arena-donor.mjs sign <dev key dir> tools/manifest-v40/<game>.mjs
// Run as a script it prints, per game, the newest version it builds on and the next body's id and fields:
//     node tools/manifest-v40.mjs [nextblock|rock-paper-scissors|btc-updown-15m ...]
import { readdirSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import { decodeManifest, encodeManifestBody, manifestBodyId, gameIdOf, ORIENTATION, LIVE_COUNT, DUTY_KIND, infoJson, dutyJson, factsJson } from '../packages/arena-protocol/src/manifest.js';
import { TWO_ZERO_VERSION } from '../packages/arena-protocol/src/constants.js';
import { fromHex, toHex } from '../packages/arena-protocol/src/hash.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NONE = new Uint8Array(32);   // no icon: none was ruled (comment 12016 names none); the page shows the title

/** THE RULED VALUES (comment 12016), by game_name; `dir` is where tools/fetch-apps.mjs places the app. */
export const RULED = Object.freeze({
  // the whole day at 90 s, as today; entry taken 45 s into the round (duty-guard dayShape), late join 45 s; free and 100 sat
  nextblock: { dir: 'packages/nextblock',
    info: { title: 'Next Block', icon: NONE, category: 'arcade', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.GAME },
    duty: [{ kind: DUTY_KIND.SERIES, roundMs: 90000n, entryMs: 45000n, lateJoinMs: 45000, players: 0, stakesSat: [0n, 100n], perDay: 960 }],
    // round facts (ruling 12031 on #3967): its shared-world config, as the frozen legacy table holds it for v7 bb29d429
    roundFacts: { sharedWorld: [fromHex('2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d')], seatsPerTable: 0 } },
  // one table a minute per stake; the entry length as today (80 s from the table's start, duty-guard dayShape); more tables come on demand
  // through POST /h2h-want, never as a template number
  'rock-paper-scissors': { dir: 'packages/rock-paper-scissors',
    info: { title: 'Rock Paper Scissors', icon: NONE, category: 'table', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.GAME },
    duty: [{ kind: DUTY_KIND.TABLE_GRID, roundMs: 60000n, entryMs: 80000n, lateJoinMs: 0, players: 2, stakesSat: [0n, 100n], perDay: 1440 }],
    // round facts: a table of two seats (the legacy table's seatsPerTable for v14 045c0d33), no shared world
    roundFacts: { sharedWorld: [], seatsPerTable: 2 } },
  // one market each 15 min (no round facts: the defaults - no shared world, no table), 100 sat (what a plain pick stakes; an order brings its own amount); no free market; entry closes at the start
  'btc-updown-15m': { dir: 'packages/btc-updown',
    info: { title: 'Up or Down', icon: NONE, category: 'market', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.VERSION },
    duty: [{ kind: DUTY_KIND.MARKET_PERIOD, roundMs: 900000n, entryMs: 0n, lateJoinMs: 0, players: 0, stakesSat: [100n], perDay: 96 }] },
});

/** Every manifest a placed app ships (its plugin/*.js MANIFEST..._HEX exports), decoded; [] when the app is not placed in this tree. */
export async function shippedManifests(game, root = ROOT) {
  const dir = join(root, RULED[game].dir, 'plugin');
  if (!existsSync(dir)) return [];
  const out = new Map();
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    let mod; try { mod = await import(pathToFileURL(join(dir, f)).href); } catch { continue; }
    for (const [k, v] of Object.entries(mod)) if (/MANIFEST.*_HEX$/.test(k) && typeof v === 'string') {
      const m = decodeManifest(fromHex(v));
      if (m.gameName === game) out.set(toHex(gameIdOf(m)), m);
    }
  }
  return [...out.values()];
}

/** The newest version: the highest of the developer key's chain (a version's parent is the one before it). */
export function newestOf(manifests) {
  const ms = [...manifests].sort((a, b) => b.version - a.version);
  if (!ms.length) throw new Error('no manifest of this game is placed: run tools/fetch-apps.mjs');
  const top = ms[0];
  if (ms.filter((m) => m.version === top.version).length > 1) throw new Error(`${top.gameName}: two manifests of version ${top.version}`);
  return top;
}

/** The next version's body (unsigned): the newest one's fields, version + 1, parent = its game id, the ruled info and duty, protocol 40. */
export function nextBody(newest, ruled) {
  const { signature, ...body } = newest;
  const next = { ...body, version: newest.version + 1, parentManifestId: gameIdOf(newest), info: ruled.info, duty: ruled.duty,
    ...(ruled.roundFacts ? { roundFacts: ruled.roundFacts } : {}),
    requiredProtocolVersion: Math.max(newest.requiredProtocolVersion || 0, TWO_ZERO_VERSION) };
  encodeManifestBody(next);   // held to the encoder's rules here, before anyone signs it
  return next;
}

export async function bodyOf(game, root = ROOT) {
  if (!RULED[game]) throw new Error(`no ruled values for ${game}`);
  return nextBody(newestOf(await shippedManifests(game, root)), RULED[game]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const games = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(RULED);
  for (const g of games) {
    const all = await shippedManifests(g), newest = newestOf(all), b = nextBody(newest, RULED[g]);
    console.log(JSON.stringify({ game: g, buildsOn: { version: newest.version, gameId: toHex(gameIdOf(newest)) }, version: b.version,
      requiredProtocolVersion: b.requiredProtocolVersion, bodyId: toHex(manifestBodyId(b)), info: infoJson(b.info), duty: dutyJson(b.duty), roundFacts: factsJson(b.roundFacts || null), signed: false }));
  }
}
