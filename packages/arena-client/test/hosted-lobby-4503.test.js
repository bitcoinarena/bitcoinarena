// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A 2.0 GAME HAS NO CLIENT IN THE PAGE (kanban #4503, found by #4498 on rc2; §25B.8 "the page has no game parts"): Next Block v10 (protocol 40, a
// score game - entered here before the handoff, not in its game) went to loadTheGameClient's legacy path and fetched
// legacy/games/nextblock/index.html, which a 2.0 bundle does not hold (404). index.html's choice, run as written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { handoffEntersInGame } from '../src/handoff.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const FIRST = /async function loadTheGameClient\(game\) \{\n(?:\s*\/\/[^\n]*\n)*(\s*if \(game && game\.manifest[^\n]*return hostedGameLobby\(game\);)\n/.exec(PAGE);

test('#4503 every protocol-40 version gets the hosted lobby, a game entered in its game or not; a 1.9 version its legacy client', async () => {
  assert.ok(FIRST, 'loadTheGameClient starts with the hosted choice');
  const run = (manifest) => vm.runInNewContext(`(async (game) => { ${FIRST[1]} return 'legacy'; })`, { ARENACLIENT: { handoffEntersInGame }, hostedGameLobby: () => 'hosted' })({ manifest });
  assert.equal(await run({ requiredProtocolVersion: 40, resultType: 1 }), 'hosted', 'Next Block v10: a score game, entered here, played at its node');
  assert.equal(await run({ requiredProtocolVersion: 40, resultType: 3 }), 'hosted', 'RPS v16: entered in its game');
  assert.equal(await run({ requiredProtocolVersion: 39, resultType: 1 }), 'legacy', 'a 1.9 version plays here as before');
});
