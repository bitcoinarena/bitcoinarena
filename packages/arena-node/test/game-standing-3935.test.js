// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3935: per game, whether this node can be drawn for it - with the outside node measured 2026-11-28 (2026.1.9.30): it served RPS
// v1-v14, its bond's advertisement (by 2026.1.9.29) named RPS v1-v5 and protocols up to 31, RPS was 87 of 96 open rounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gameStanding } from '../src/game-standing.js';

const id = (name, v) => (name.length.toString(16).padStart(2, '0') + v.toString(16).padStart(2, '0')).padEnd(64, 'a');
const served = (name, title, n) => Array.from({ length: n }, (_, i) => ({ gameId: id(name, i + 1), name, title, manifest: { version: i + 1 } }));
const SERVED = [...served('nextblock', 'Tick Tock, Next Block', 8), ...served('rock-paper-scissors', 'Rock Paper Scissors', 14), ...served('btc-updown-15m', 'Bitcoin Up or Down', 26)];
const OLD = [...Array.from({ length: 20 }, (_, i) => i + 1), 27, 28, 29, 30, 31];
const SPEAKS = [...OLD, 33];
const ADVERT = [...Array.from({ length: 8 }, (_, i) => id('nextblock', i + 1)), ...Array.from({ length: 5 }, (_, i) => id('rock-paper-scissors', i + 1)), ...Array.from({ length: 24 }, (_, i) => id('btc-updown-15m', i + 1))];
const LIVE = { 'rock-paper-scissors': 87, nextblock: 5, 'btc-updown-15m': 4 };

test('#3935 the measured node: RPS served to v14 but advertised to v5 - left out of 91 % of the rounds, said with the fix', () => {
  const r = gameStanding({ served: SERVED, entry: { hostedGames: ADVERT, protocols: OLD }, speaks: SPEAKS, live: LIVE,
    apps: [{ id: 'nextblock', hosted: true }, { id: 'btc-updown', hosted: true }, { id: 'rock-paper-scissors', hosted: true }] });
  const rps = r.games.find((g) => g.name === 'rock-paper-scissors');
  console.log('  MEASURED #3935', r.games.map((g) => `${g.name}: eligible ${g.eligible}, ${Math.round(g.share * 100)} %`).join('; '));
  assert.deepEqual([rps.hosted, rps.newest, rps.advertised, rps.served, rps.eligible], [true, 14, 5, 14, false]);
  assert.match(rps.why, /names only v1-v5/);
  assert.equal(r.games[0].name, 'rock-paper-scissors', 'the game with most rounds first');
  assert.equal(r.warnings.length, 1);
  assert.equal(r.warnings[0].urgent, true);
  assert.match(r.warnings[0].says, /91 % of the network's open rounds/);
  assert.match(r.warnings[0].says, /send about 2,000 sat to the node's wallet/);
  const nb = r.games.find((g) => g.name === 'nextblock');
  assert.equal(nb.eligible, null, 'named, but the advertisement declares protocols to 31 and the release speaks 33');
  assert.match(nb.why, /up to 31 and this release speaks 33/);
  assert.equal(r.games.find((g) => g.name === 'btc-updown-15m').eligible, false, 'Up/Down v25-v26 not named');
});

test('#3935 all named and declared: eligible, no warning; an app taken out: not hosted, Turn Hosted on', () => {
  const all = SERVED.map((g) => g.gameId);
  const ok = gameStanding({ served: SERVED, entry: { hostedGames: all, protocols: SPEAKS }, speaks: SPEAKS, live: LIVE });
  assert.deepEqual(ok.games.map((g) => g.eligible), [true, true, true]); assert.equal(ok.warnings.length, 0);
  const out = gameStanding({ served: SERVED.filter((g) => g.name !== 'rock-paper-scissors'), entry: { hostedGames: all, protocols: SPEAKS }, speaks: SPEAKS, live: LIVE,
    apps: [{ id: 'nextblock', hosted: true }, { id: 'rock-paper-scissors', hosted: false }] });
  const rps = out.games.find((g) => g.name === 'rock-paper-scissors');
  assert.deepEqual([rps.hosted, rps.eligible, rps.app], [false, false, 'rock-paper-scissors']);
  assert.match(out.warnings[0].says, /Turn Hosted on for it under Apps/);
  const unknown = gameStanding({ served: SERVED, entry: null, speaks: SPEAKS, live: null });
  assert.ok(unknown.games.every((g) => g.eligible === false && g.share === null)); assert.equal(unknown.warnings.length, 0, 'no share known: no warning');
});
