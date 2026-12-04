// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN AS A GAME OF THE NETWORK (kanban #3989, step 4 of #3926; spec §25A.8): what its manifest names and what a node is handed
// to host it. The core is src/sim as a tree (kanban #3987: core.js its entry, every .js under it hashed by core-hash.js); its one config
// is the game version every new round plays, opr-6, named by the SHA-256 of its JSON. Older versions (opr-1..5) are not configs of the
// network game: no network round was ever played on them.
//
// The manifest itself is built by tools/manifest-v40.mjs (oprBody) and signed once by the game's developer key with the dev client, after
// the devnet day of #3970 (ruling 12016 "WHEN TO SIGN"); oprRegistration hands a node a signed one.
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { coreTreeHashHex } from '../../arena-sdk/src/core-hash.js';
import { CORE } from '../src/sim/core.js';
import { TESTNET4_DONATION_SET_KEYS } from '../../arena-protocol/src/testnet4-donation-set-keys.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';

const ROOT = new URL('../src/sim/', import.meta.url);
export const OPR_NAME = 'orange-pill-run';
export const OPR_TITLE = 'Orange Pill Run';
/** The core: the simulation tree, by the hash the sandbox checks before a line of it runs. */
export const OPR_CORE_HASH = coreTreeHashHex(fileURLToPath(ROOT));
/** Its one config: the version every round plays (the core reads config.version; opr-6 when a round names none). */
export const OPR_CONFIG = Object.freeze({ version: 'opr-6' });
export const OPR_CONFIG_HASH = createHash('sha256').update(JSON.stringify(OPR_CONFIG)).digest('hex');
/** One run: 10,800 ticks (180 s at 60 a second, the core's own); a player's attempts a day (ruling 12010: read from the game's code). */
export const OPR_RUN_TICKS = CORE.RUN_TICKS;
export const OPR_ATTEMPTS = 5;
/** The donation set every game of the network names (Next Block, RPS, Up or Down): the testnet4 key set. Nothing is paid in a free game. */
export const OPR_DONATION_SET = TESTNET4_DONATION_SET_KEYS.recipients;

export const oprCores = () => new Map([[OPR_CORE_HASH, { name: OPR_NAME, hash: OPR_CORE_HASH, url: new URL('core.js', ROOT).href, root: ROOT.href,
  runTicks: OPR_RUN_TICKS, configs: new Map([[OPR_CONFIG_HASH, { ...OPR_CONFIG }]]) }]]);

/**
 * A node's registration of a signed Orange Pill Run manifest (plugins.js hostedPlugins checks it, its core in the sandbox). `hosted` (kanban
 * #3991): the hosted client's clientUrls and assets (tools/hosted-games/client.mjs registrationOf over a built package) - the file a node
 * serves at /play for the day round's entries; without it the node hosts the rounds and serves no client.
 */
export const oprRegistration = (manifest, hosted = null) => Object.freeze({ name: OPR_NAME, title: OPR_TITLE, manifest, gameId: gameIdOf(manifest), cores: oprCores(),
  donationSet: OPR_DONATION_SET, ...(hosted ? { clientUrls: hosted.clientUrls, assets: hosted.assets } : {}) });
