#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE 2.0 MANIFEST VERSIONS OF NEXT BLOCK, ROCK PAPER SCISSORS AND UP OR DOWN, AS RULED (kanban #3966, spec ruling in card comment 12016):
// each game's next version after its newest placed manifest (tools/fetch-apps.mjs), the same body with the signed `info` and the duty
// template of the ruling, requiring protocol 40 (§25A.2, §25A.4; manifest-info.js).
//
// NOT SIGNED HERE, AND NOT YET (the same ruling, "WHEN TO SIGN"): the versions are signed once, together with #3970, after the poster has
// posted a full day's schedule from exactly these values on the devnet and a paid and a free round of each game settled from them - a
// manifest version is a new game id operators host again, so there is one per game, not two.
// SIGNED BY THE RELEASE KEY SET, 2 OF 3 (kanban #3989: the owner's decision in card comment 12108, the spec's ruling 12109): each body
// names the #3920 set as its developer (manifest.js devKeySet; its developer field the set's id), so its body id - and, since a key-set
// manifest's game id is over its body alone, its GAME ID - is known before anyone signs. Each key holder signs the body id for itself,
// the parts are combined, and the tool refuses below 2 (as tools/release/sign-part.mjs + combine-sigs.mjs for a release):
//     node tools/manifest-v40/sign-part.mjs <game> <private key pem> [--dir <dir>]                 one key's part
//     node tools/manifest-v40/sign-part.mjs <game> <old developer key> --handover [--dir <dir>]   the old key's handover (v8, v15, v27)
//     node tools/manifest-v40/combine-sigs.mjs <game> [--dir <dir>]                                 the manifest, or exit 1
// Next Block v8, RPS v15 and Up or Down v27 move from their old single developer keys to the set: each needs its old key's HANDOVER to
// stay its game's family (ruling 12109). Orange Pill Run v1 has no parent and needs none.
// Run as a script it prints, per game, the newest version it builds on and the next body's id, game id and fields:
//     node tools/manifest-v40.mjs [nextblock|rock-paper-scissors|btc-updown-15m|orange-pill-run ...]
// Orange Pill Run (kanban #3989) is a first version: FIRST and oprBody below.
import { readdirSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import { decodeManifest, encodeManifestBody, manifestBodyId, gameIdOf, ORIENTATION, LIVE_COUNT, DUTY_KIND, infoJson, dutyJson, factsJson,
  RESULT_TYPE, PAYOUT_RULE, NO_PARENT, devKeySetId, devKeySetFits } from '../packages/arena-protocol/src/manifest.js';
import { PINNED_KEYSET } from '../packages/arena-installer/src/release-verify.js';
import { TWO_ZERO_VERSION } from '../packages/arena-protocol/src/constants.js';
import { fromHex, toHex } from '../packages/arena-protocol/src/hash.js';
import { donationSetId } from '../packages/arena-protocol/src/donation.js';
import { DAY_LEVEL_VALUE_ID } from '../packages/arena-protocol/src/day-level.js';
import { clientHash as nextblockHostedClient, CORE_HASH as nextblockHostedCore } from './hosted-nextblock/client.mjs';
import { clientHash as hostedGameClient } from './hosted-games/client.mjs';
import { OPR_NAME, OPR_TITLE, OPR_CORE_HASH, OPR_CONFIG_HASH, OPR_RUN_TICKS, OPR_ATTEMPTS, OPR_DONATION_SET } from '../packages/orange-pill-run/plugin/opr.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * THE DEVELOPER OF THE 2.0 MANIFESTS (kanban #3989, ruling 12109): the release key set of #3920, 2 of 3, its keys ascending as the manifest
 * format orders them (so a key's index here is not its release number: key 1 ce8d1ee7 is index 2).
 */
export const RELEASE_DEV_SET = Object.freeze({ threshold: PINNED_KEYSET.threshold, keys: [...PINNED_KEYSET.keys].sort().map(fromHex) });
/** A body's developer fields: a key set (default: the release set) names itself and its id; a 32-byte key (a devnet's, a test's) names that key. */
export function developerFields(dev = RELEASE_DEV_SET) {
  if (dev instanceof Uint8Array) return { gameDevPubkey: dev, devKeySet: undefined };
  if (!devKeySetFits(dev)) throw new Error('a developer is a 32-byte key or a key set');
  return { gameDevPubkey: devKeySetId(dev), devKeySet: { threshold: dev.threshold, keys: [...dev.keys] } };
}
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
    roundFacts: { sharedWorld: [], seatsPerTable: 2 },
    // ITS CLIENT IS THE HOSTED ONE (kanban #3981, §25B.3): the one HTML file a node serves at /play for its rounds - the move is chosen there and
    // hidden in the stake request's commit (ruling 12093); v14's in-page clients are not named by the 2.0 version
    clients: [fromHex(hostedGameClient('rock-paper-scissors'))] },
  // one market each 15 min (no round facts: the defaults - no shared world, no table), 100 sat (what a plain pick stakes; an order brings its own amount); no free market; entry closes at the start
  'btc-updown-15m': { dir: 'packages/btc-updown',
    info: { title: 'Up or Down', icon: NONE, category: 'market', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.VERSION },
    // kanban #4410 (ruling 12921 point 3): Up or Down 15m is a BOOK - its rounds name book, and the hosted client's Up/Down buttons are market orders
    duty: [{ kind: DUTY_KIND.MARKET_PERIOD, roundMs: 900000n, entryMs: 0n, lateJoinMs: 0, players: 0, stakesSat: [100n], perDay: 96, marketKind: 'book' }],
    // ITS CLIENT IS THE HOSTED ONE (kanban #3981, §25B.3): the side is picked there and named in the stake request's pick (ruling 12093)
    clients: [fromHex(hostedGameClient('btc-updown-15m'))] },
});

/**
 * A GAME'S FIRST MANIFEST (kanban #3989, step 4 of #3926; spec §25A.8): Orange Pill Run becomes a game of the network with version 1 - no
 * placed manifest to build on, no parent. Its duty template names the DAY ROUND as ruled (comment 12010 on #3986, point 12): the UTC day,
 * free, one a day, each entry one attempt of 10,800 ticks from its own join tick, 5 attempts, entries from 600 s, the level the attested
 * value of #3988 (day-level.js DAY_LEVEL_VALUE_ID). Its info as the other games' (#3966): its title, no icon, its hosted client (#3991),
 * "arcade", any orientation, the newest version only, live counts over the game. Its round facts: one world per round - every player of a
 * day plays the same level (the copied-run rule of §13D compares runs on one level). min_score 0: a free board ranks every run.
 * Its developer is the release key set (kanban #3989, ruling 12109), like the other three: its body id and game id are known now.
 */
export const FIRST = Object.freeze({
  'orange-pill-run': {
    info: { title: OPR_TITLE, icon: NONE, category: 'arcade', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.GAME },
    duty: [{ kind: DUTY_KIND.DAY, roundMs: 86400000n, entryMs: 86400000n, lateJoinMs: 0, players: 0, stakesSat: [0n], perDay: 1,
      runTicks: OPR_RUN_TICKS, attempts: OPR_ATTEMPTS, entryOpenAfterS: 600, levelValueId: DAY_LEVEL_VALUE_ID }],
    roundFacts: { sharedWorld: [fromHex(OPR_CONFIG_HASH)], seatsPerTable: 0 } },
});

/** Orange Pill Run's first body for developer `dev`: the release key set (default), or a 32-byte key (a devnet's, a test's). */
export function oprBody(dev = RELEASE_DEV_SET) {
  const f = FIRST['orange-pill-run'];
  const body = { gameName: OPR_NAME, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
    cores: [{ hash: fromHex(OPR_CORE_HASH), configs: [fromHex(OPR_CONFIG_HASH)] }], runTicksMax: OPR_RUN_TICKS, roundPeriodMs: 0n,
    payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 0,
    // ITS CLIENT IS THE HOSTED ONE (kanban #3991 part 2, §25B.3): the one HTML file a node serves at /play for a day round's entry
    // (tools/hosted-games/client.mjs orange-pill-run) - so this body, its id and its game id move with that client's hash
    clients: [fromHex(hostedGameClient('orange-pill-run'))], gameDonationSetId: donationSetId(OPR_DONATION_SET),
    info: f.info, duty: f.duty, roundFacts: f.roundFacts, requiredProtocolVersion: TWO_ZERO_VERSION, ...developerFields(dev) };
  encodeManifestBody(body);   // held to the encoder's rules here, before anyone signs it
  return body;
}

/** Every manifest a placed app ships (its plugin/*.js MANIFEST..._HEX exports), decoded; [] when the app is not placed in this tree. */
export async function shippedManifests(game, root = ROOT) {
  const dir = join(root, game === 'orange-pill-run' ? 'packages/orange-pill-run' : RULED[game].dir, 'plugin');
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

/**
 * The next version's body (unsigned): the newest one's fields, version + 1, parent = its game id, the ruled info and duty, protocol 40 -
 * and its developer `dev`: the release key set (default; then its old key hands it over, ruling 12109), or a 32-byte key.
 */
export function nextBody(newest, ruled, dev = RELEASE_DEV_SET) {
  const { signature, signatures, handover, ...body } = newest;
  const next = { ...body, version: newest.version + 1, parentManifestId: gameIdOf(newest), info: ruled.info, duty: ruled.duty,
    ...(ruled.roundFacts ? { roundFacts: ruled.roundFacts } : {}), ...(ruled.clients ? { clients: ruled.clients } : {}),
    requiredProtocolVersion: Math.max(newest.requiredProtocolVersion || 0, TWO_ZERO_VERSION), ...developerFields(dev) };
  encodeManifestBody(next);   // held to the encoder's rules here, before anyone signs it
  return next;
}

// ORANGE PILL RUN'S NEXT VERSION (kanban #3896, rc3): once a signed version of it is shipped (packages/orange-pill-run/plugin/*.js; v1 574eb19e
// runs on live seats since rc2), a changed hosted client is a new version on it - version + 1, parent = the newest shipped, the same developer
// set (no handover) - never the first version signed again over another body
const oprNextRuled = () => { const f = FIRST['orange-pill-run'];
  return { info: f.info, duty: f.duty, roundFacts: f.roundFacts, clients: [fromHex(hostedGameClient('orange-pill-run'))] }; };
export async function bodyOf(game, root = ROOT, dev = RELEASE_DEV_SET) {
  if (game === 'orange-pill-run') { const shipped = await shippedManifests(game, root); return shipped.length ? nextBody(newestOf(shipped), oprNextRuled(), dev) : oprBody(dev); }
  if (!RULED[game]) throw new Error(`no ruled values for ${game}`);
  const body = nextBody(newestOf(await shippedManifests(game, root)), RULED[game], dev);
  // THE HOSTED CLIENT CARRIES THE CORE THIS BODY NAMES (RULED #4409, 12828): tools/hosted-nextblock derives its core from the same newest
  // placed version; a body whose core is another is never built
  if (game === 'nextblock') {
    const named = [...body.cores].map((c) => toHex((Array.isArray(c) ? c[1] : c).hash));
    if (named.length !== 1 || named[0] !== nextblockHostedCore) throw new Error(`Next Block's version 40 names core ${named.join(', ')}, its hosted client carries ${nextblockHostedCore}`);
  }
  return body;
}
/** The manifest a game's next version builds on (its parent: the one whose developer hands it over), or null for a first version. */
export async function parentOf(game, root = ROOT) {
  if (game === 'orange-pill-run') { const shipped = await shippedManifests(game, root); return shipped.length ? newestOf(shipped) : null; }
  if (!RULED[game]) throw new Error(`no ruled values for ${game}`);
  return newestOf(await shippedManifests(game, root));
}
export const V40_GAMES = Object.freeze(['nextblock', 'rock-paper-scissors', 'btc-updown-15m', 'orange-pill-run']);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const games = args.length ? args : [...Object.keys(RULED), ...Object.keys(FIRST)];
  const devJson = (b) => ({ developer: toHex(b.gameDevPubkey), keySet: b.devKeySet ? { threshold: b.devKeySet.threshold, keys: b.devKeySet.keys.map(toHex) } : null });
  for (const g of games) {
    if (g === 'orange-pill-run' && !(await shippedManifests(g)).length) {
      const b = oprBody();
      console.log(JSON.stringify({ game: g, buildsOn: null, version: b.version, requiredProtocolVersion: b.requiredProtocolVersion,
        core: OPR_CORE_HASH, config: OPR_CONFIG_HASH, bodyId: toHex(manifestBodyId(b)), gameId: toHex(gameIdOf(b)), ...devJson(b), handoverBy: null,
        info: infoJson(b.info), duty: dutyJson(b.duty), roundFacts: factsJson(b.roundFacts), signed: false }));
      continue;
    }
    const all = await shippedManifests(g), newest = newestOf(all), b = nextBody(newest, g === 'orange-pill-run' ? oprNextRuled() : RULED[g]);
    console.log(JSON.stringify({ game: g, buildsOn: { version: newest.version, gameId: toHex(gameIdOf(newest)) }, version: b.version,
      requiredProtocolVersion: b.requiredProtocolVersion, bodyId: toHex(manifestBodyId(b)), gameId: toHex(gameIdOf(b)), ...devJson(b), handoverBy: toHex(newest.gameDevPubkey),
      info: infoJson(b.info), duty: dutyJson(b.duty), roundFacts: factsJson(b.roundFacts || null), signed: false }));
  }
}
