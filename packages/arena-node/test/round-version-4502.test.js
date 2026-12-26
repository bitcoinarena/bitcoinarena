// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A GAME'S ROUND AT min(THE NETWORK'S NEWEST, THE GAME'S HIGHEST) (kanban #4502, RULED 2026-12-09 comment 13892): on a network at 41 the hosted RPS v16
// client (its frozen library speaks up to 40) said "protocol version 41, this build speaks ...". A seat writes a game's rounds at the highest version both
// it and that game version speak - the game's from its signed manifest, or from the pinned client library's SUPPORTED list recorded in the apps pin
// (apps.lock.json protocolMost) - and takes such a round below the version in force: RPS v16 and Orange Pill Run v1 at 40, Up or Down v28 at 41.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gridProtocolOf } from '../src/duty-poster.js';
import { protocolMostOf } from '../src/game-protocol-most.js';
import { writtenVersionRefusal } from '../../arena-protocol/src/version-in-force.js';
import { TWO_ZERO_VERSION, HOSTING_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';

// kanban #4742: a pin applies only to the pinned developer's game version (apps.lock.json protocolMostDeveloper: the release key set)
const DEV = JSON.parse(readFileSync(new URL('../../../apps.lock.json', import.meta.url), 'utf8')).protocolMostDeveloper;
const fits = { drawableAt: async () => ({ ok: true }), capitalAt: async () => ({ ok: true }) };

test('#4502 the pinned games\' highest versions: RPS v16 and OPR v1 speak to 40, Up or Down v28 to 41, an unnamed game has no ceiling', () => {
  assert.equal(protocolMostOf({ gameName: 'rock-paper-scissors', version: 16, gameDevPubkey: DEV }), TWO_ZERO_VERSION);
  assert.equal(protocolMostOf({ gameName: 'orange-pill-run', version: 1, gameDevPubkey: DEV }), TWO_ZERO_VERSION);
  assert.equal(protocolMostOf({ gameName: 'btc-updown-15m', version: 28, gameDevPubkey: DEV }), HOSTING_VERSION);
  assert.equal(protocolMostOf({ gameName: 'nextblock', version: 10, gameDevPubkey: DEV }), null);
  assert.equal(protocolMostOf({ gameName: 'x', version: 1, maxProtocolVersion: 40 }), 40, 'a manifest that names it is read first');
});

test('#4502 a day is written at min(the network\'s newest, the game\'s highest): RPS v16 at 40 with 41 drawable and in force; Up or Down at 41', async () => {
  const at = (most, inForce = null) => gridProtocolOf({ templateVersion: TWO_ZERO_VERSION, required: TWO_ZERO_VERSION, floor: null, inForce, most, speaks: SUPPORTED_PROTOCOL_VERSIONS, ...fits });
  assert.equal((await at(TWO_ZERO_VERSION)).version, TWO_ZERO_VERSION, 'RPS v16 is never written at 41');
  assert.equal((await at(TWO_ZERO_VERSION, HOSTING_VERSION)).version, TWO_ZERO_VERSION, 'not even with 41 in force');
  assert.equal((await at(HOSTING_VERSION)).version, HOSTING_VERSION);
  assert.equal((await at(null)).version, Math.max(...SUPPORTED_PROTOCOL_VERSIONS), 'no ceiling: the newest that fits (42 since kanban #5109)');
  assert.equal((await at(HOSTING_VERSION, Math.max(...SUPPORTED_PROTOCOL_VERSIONS))).version, HOSTING_VERSION, 'a game to 41 stays at 41 with 42 in force (kanban #5109)');
});

test('#7678 a template of a newer version does not lift an older version\'s grid above the protocol it speaks', async () => {
  const at = (o) => gridProtocolOf({ templateVersion: 42, required: 40, floor: null, most: 40, ...fits, ...o });
  assert.deepEqual(await at({}), { version: 40, raised: false, why: null });
  assert.equal((await at({ inForce: 42, floor: 42 })).version, 40);
  assert.equal((await at({ most: 41 })).version, 41);
  assert.equal((await at({ most: null })).version, 42, 'no ceiling named: the template\'s');
});

test('#4502 a seat takes a round below the version in force when the game speaks no higher one, and only then', () => {
  assert.equal(writtenVersionRefusal({ written: 40, inForce: 41, gameMost: 40 }), null);
  assert.match(String(writtenVersionRefusal({ written: 40, inForce: 41, gameMost: 41 })), /version in force at its census height is 41/);
  assert.match(String(writtenVersionRefusal({ written: 39, inForce: 41, gameMost: 40 })), /written at version 39/);
  assert.match(String(writtenVersionRefusal({ written: 40, inForce: 41 })), /is 41/, 'no ceiling named: as before');
});
