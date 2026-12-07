// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HELLO WORLD FIXTURE AS A SEAT HOSTS IT (kanban #4026, ruling 13781): the sample market's registration (`GAME`) - its signed
// manifest, no cores (an attested market runs no game code), the testnet4 donation set, its signed description. Every test that needs the
// sample reads this fixture, never a placed app; it imports only itself and arena-sdk.
import { decodeManifest, gameIdOf } from 'arena-sdk/manifest';
import { fromHex } from 'arena-sdk/hash';
import { TESTNET4_DONATION_SET_KEYS } from 'arena-sdk/testnet4-donation-set-keys';
import { HELLO_WORLD_MANIFEST_HEX } from './hello-world-manifest.js';
import { INFO } from './info.js';

export { HELLO_WORLD_MANIFEST_HEX };
export const HELLO_WORLD_MANIFEST = decodeManifest(fromHex(HELLO_WORLD_MANIFEST_HEX));
export const HELLO_WORLD_GAME_ID = gameIdOf(HELLO_WORLD_MANIFEST);
export const HELLO_WORLD = Object.freeze({ name: 'hello-world', manifest: HELLO_WORLD_MANIFEST, gameId: HELLO_WORLD_GAME_ID, info: INFO,
  cores: new Map(), title: 'Hello World', donationSet: TESTNET4_DONATION_SET_KEYS.recipients });
export const GAME = HELLO_WORLD;
