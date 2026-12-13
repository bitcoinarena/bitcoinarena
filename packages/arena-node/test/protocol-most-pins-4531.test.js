// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY HOSTED GAME VERSION WHOSE CLIENT LIBRARY STOPS AT 40 IS PINNED AT 40 (kanban #4531, the owner 2026-12-13 21:24Z, Orange Pill Run at seat5:
// the round chip led to the node's /play/ page, which stopped with "protocol version 41, this build speaks ..."). Measured on the live seats:
// the hosted clients of rock-paper-scissors v16 + v17 and orange-pill-run v1, v2, v3 load the client library 74049eb0 (SUPPORTED up to 40);
// btc-updown-15m v28 + v29 load 182b1d4e (up to 41); nextblock v10-v12 load libraries up to 41. apps.lock.json pinned only rps@16, opr@1 and
// updown@28, so the new versions' days were written at 41 and no hosted page could read them (ruling 13892 (b), kanban #4502: a game's rounds at
// the highest version both the seat and that game version speak).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { protocolMostOf } from '../src/game-protocol-most.js';

const DEV = Buffer.from('2688a7e16858e564f310c5ce4d00845bee70d9da0024e168b139541fb97801a7', 'hex');
const most = (gameName, version) => protocolMostOf({ gameName, version, gameDevPubkey: new Uint8Array(DEV) });

test('#4531 the hosted versions whose library stops at 40 are pinned at 40; those at 41 at 41', () => {
  for (const [n, v] of [['rock-paper-scissors', 16], ['rock-paper-scissors', 17], ['orange-pill-run', 1], ['orange-pill-run', 2], ['orange-pill-run', 3]]) {
    assert.equal(most(n, v), 40, `${n}@${v}`);
  }
  for (const v of [28, 29]) assert.equal(most('btc-updown-15m', v), 41, `btc-updown-15m@${v}`);
  assert.equal(protocolMostOf({ gameName: 'orange-pill-run', version: 3, gameDevPubkey: new Uint8Array(32).fill(7) }), null, 'another developer: no pin');
});
