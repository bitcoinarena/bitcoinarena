// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6050, from the TLC traces H2_P2_as_the_code_is and H3_P3_as_the_code_is of spec/tla/protocol-activation.
//   P2: a tile offers the newest version with live rounds, listed or not (games.js oneTilePerGame) - over an older listed one with rounds
//   P3 (kanban #6052): the join moves e-cash into the round's federation before it asks whether the round's game may take a stake (index.html)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { oneTilePerGame } from '../src/games.js';

const version = (v, listed, rounds) => ({ id: String(v).padStart(64, '0'), name: 'nextblock', devKey: 'ab'.repeat(32), title: 'Next Block', titleAgreed: true, listed, known: listed, live: { rounds, players: 0 }, manifest: { version: v } });

test('#6050 P2: with a listed version that has open rounds, the tile offers a listed one', () => {
  const [tile] = oneTilePerGame([version(12, true, 40), version(14, false, 8)]);
  console.log(`  the tile offers v${tile.manifest.version} (listed: ${tile.listed}); v12 is listed and has 40 rounds`);
  assert.equal(tile.listed, true, `the tile offers v${tile.manifest.version}, which the page refuses for a stake, over the listed v12 with open rounds`);
});

test('#6050 P3: the paid join asks whether the game may take a stake before any money moves', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const join = page.slice(page.indexOf('const named = await ARENACLIENT.joinFromQuery(location.search);'));
  const money = join.indexOf('await window.ARENA_EXCHANGE_INTO({ to: here'), dealt = join.indexOf('await ARENACLIENT.stakeFor(');
  assert.ok(money > 0 && dealt > 0, 'the two steps are found in the join');
  const before = join.slice(0, money).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  const asked = /gameIsKnownGood\(|listingOf\(|\.unlisted\b|stakeFor\(/.test(before);
  console.log(`  in the join: the exchange at +${money}, stakeFor (its first gameIsKnownGood) at +${dealt}; a listing check before the exchange: ${asked}`);
  assert.ok(asked, 'nothing before the exchange asks whether this round\'s game is listed: the stake moves, then stakeFor refuses it');
});
