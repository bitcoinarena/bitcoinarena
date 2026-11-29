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
//     node tools/manifest-v40.mjs [nextblock|rock-paper-scissors|btc-updown-15m|orange-pill-run ...] [--dev-pubkey <hex>]
// Orange Pill Run (kanban #3989) is a first version: FIRST and oprBody below.
import { readdirSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import { decodeManifest, encodeManifestBody, manifestBodyId, gameIdOf, ORIENTATION, LIVE_COUNT, DUTY_KIND, infoJson, dutyJson, factsJson,
  RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../packages/arena-protocol/src/manifest.js';
import { TWO_ZERO_VERSION } from '../packages/arena-protocol/src/constants.js';
import { fromHex, toHex } from '../packages/arena-protocol/src/hash.js';
import { donationSetId } from '../packages/arena-protocol/src/donation.js';
import { DAY_LEVEL_VALUE_ID } from '../packages/arena-protocol/src/day-level.js';
import { clientHash as nextblockHostedClient } from './hosted-nextblock/client.mjs';
import { OPR_NAME, OPR_TITLE, OPR_CORE_HASH, OPR_CONFIG_HASH, OPR_RUN_TICKS, OPR_ATTEMPTS, OPR_DONATION_SET } from '../packages/orange-pill-run/plugin/opr.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NONE = new Uint8Array(32);   // no icon: none was ruled (comment 12016 names none); the page shows the title

/** THE RULED VALUES (comment 12016), by game_name; `dir` is where tools/fetch-apps.mjs places the app. */
export const RULED = Object.freeze({
  // the whole day at 90 s, as today; entry taken 45 s into the round (duty-guard dayShape), late join 45 s; free and 100 sat
  nextblock: { dir: 'packages/nextblock',
    info: { title: 'Next Block', icon: NONE, category: 'arcade', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.GAME },
    duty: [{ kind: DUTY_KIND.SERIES, roundMs: 90000n, entryMs: 45000n, lateJoinMs: 45000, players: 0, stakesSat: [0n, 100n], perDay: 960 }],
    // round facts (ruling 12031 on #3967): its shared-world config, as the frozen legacy table holds it for v7 bb29d429
    roundFacts: { sharedWorld: [fromHex('2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d')], seatsPerTable: 0 },
    // ITS CLIENT IS THE HOSTED ONE (kanban #3980, §25B.3): the one HTML file a node serves at /play for its rounds, and nothing else - the core
    // bundle and the marks v7 named are now that file's assets (tools/hosted-nextblock/client.mjs), loaded by hash
    clients: [fromHex(nextblockHostedClient())] },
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

/**
 * A GAME'S FIRST MANIFEST (kanban #3989, step 4 of #3926; spec §25A.8): Orange Pill Run becomes a game of the network with version 1 - no
 * placed manifest to build on, no parent. Its duty template names the DAY ROUND as ruled (comment 12010 on #3986, point 12): the UTC day,
 * free, one a day, each entry one attempt of 10,800 ticks from its own join tick, 5 attempts, entries from 600 s, the level the attested
 * value of #3988 (day-level.js DAY_LEVEL_VALUE_ID). Its info as the other games' (#3966): its title, no icon (its hosted client is #3991),
 * "arcade", any orientation, the newest version only, live counts over the game. Its round facts: one world per round - every player of a
 * day plays the same level (the copied-run rule of §13D compares runs on one level). min_score 0: a free board ranks every run.
 * Its developer key is the one that signs it: the body carries none (arena-donor sign puts the signer's in), so its id is known only then.
 */
export const FIRST = Object.freeze({
  'orange-pill-run': {
    info: { title: OPR_TITLE, icon: NONE, category: 'arcade', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.GAME },
    duty: [{ kind: DUTY_KIND.DAY, roundMs: 86400000n, entryMs: 86400000n, lateJoinMs: 0, players: 0, stakesSat: [0n], perDay: 1,
      runTicks: OPR_RUN_TICKS, attempts: OPR_ATTEMPTS, entryOpenAfterS: 600, levelValueId: DAY_LEVEL_VALUE_ID }],
    roundFacts: { sharedWorld: [fromHex(OPR_CONFIG_HASH)], seatsPerTable: 0 } },
});

/** Orange Pill Run's first body for developer key `pubkey` (32 bytes), or with none (`undefined`: what the signer is handed). */
export function oprBody(pubkey) {
  const f = FIRST['orange-pill-run'];
  const body = { gameName: OPR_NAME, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
    cores: [{ hash: fromHex(OPR_CORE_HASH), configs: [fromHex(OPR_CONFIG_HASH)] }], runTicksMax: OPR_RUN_TICKS, roundPeriodMs: 0n,
    payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 0,
    clients: [], gameDonationSetId: donationSetId(OPR_DONATION_SET),
    info: f.info, duty: f.duty, roundFacts: f.roundFacts, requiredProtocolVersion: TWO_ZERO_VERSION };
  // held to the encoder's rules here, before anyone signs it (with a stand-in key when it carries none)
  encodeManifestBody({ ...body, gameDevPubkey: pubkey || new Uint8Array(32).fill(1) });
  return pubkey ? { ...body, gameDevPubkey: pubkey } : body;
}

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
    ...(ruled.roundFacts ? { roundFacts: ruled.roundFacts } : {}), ...(ruled.clients ? { clients: ruled.clients } : {}),
    requiredProtocolVersion: Math.max(newest.requiredProtocolVersion || 0, TWO_ZERO_VERSION) };
  encodeManifestBody(next);   // held to the encoder's rules here, before anyone signs it
  return next;
}

export async function bodyOf(game, root = ROOT) {
  if (!RULED[game]) throw new Error(`no ruled values for ${game}`);
  return nextBody(newestOf(await shippedManifests(game, root)), RULED[game]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), k = args.indexOf('--dev-pubkey'), devPub = k >= 0 ? fromHex(args.splice(k, 2)[1]) : null;
  const games = args.length ? args : [...Object.keys(RULED), ...Object.keys(FIRST)];
  for (const g of games) {
    if (g === 'orange-pill-run') {
      const b = oprBody(devPub || undefined);
      console.log(JSON.stringify({ game: g, buildsOn: null, version: b.version, requiredProtocolVersion: b.requiredProtocolVersion,
        core: OPR_CORE_HASH, config: OPR_CONFIG_HASH, bodyId: devPub ? toHex(manifestBodyId(b)) : null, devPubkey: devPub ? toHex(devPub) : 'the signer\'s (none yet)',
        info: infoJson(b.info), duty: dutyJson(b.duty), roundFacts: factsJson(b.roundFacts), signed: false }));
      continue;
    }
    const all = await shippedManifests(g), newest = newestOf(all), b = nextBody(newest, RULED[g]);
    console.log(JSON.stringify({ game: g, buildsOn: { version: newest.version, gameId: toHex(gameIdOf(newest)) }, version: b.version,
      requiredProtocolVersion: b.requiredProtocolVersion, bodyId: toHex(manifestBodyId(b)), info: infoJson(b.info), duty: dutyJson(b.duty), roundFacts: factsJson(b.roundFacts || null), signed: false }));
  }
}
