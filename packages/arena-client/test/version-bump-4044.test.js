// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE 1.9 VERSION BUMPS (kanban #4044, spec ruling 12268 on #4038): Next Block 9, Rock Paper Scissors 15 and Up or Down 27 are their
// previous versions in every term under new game ids, so a committee of theirs is drawn only among nodes whose bonded advertisement
// lists them. The page and the seats know each one with exactly its parent's terms (RPS: one committee per table), and the bundle the
// page serves carries the ids - the page must know a version before any seat hosts it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { KNOWN_GOOD_GAMES } from '../../arena-protocol/src/known-games.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { LEGACY_GAME_FACTS } from '../../arena-protocol/src/legacy-game-facts.js';

const BUMPS = [
  { name: 'nextblock', version: 9, id: '9db73c4e7bc71b2ed191997120a695a62095e4c48429fc7f673513e508bbd5f2', parent: 'b6f824f777b069a02c56569162440ca935f780b2aef21038c939e24be7d668a6', mod: '../../nextblock/plugin/nextblock-v9.js' },
  { name: 'rock-paper-scissors', version: 15, id: 'bb105b55f0c539ab3bd943486c93d589ba59fbe2f024c6e8f08379385998bec0', parent: '045c0d33570f564a5b1a1fa08774e580bce44f9877204d4423703a67920c94da', mod: '../../rock-paper-scissors/plugin/rock-paper-scissors-v15.js' },
  { name: 'btc-updown-15m', version: 27, id: '264ff2c6f75c52d064ada6a4f111c937aad2708f5c0cf9b381de29228894680a', parent: 'f8df58ed305a4f0ef36fcc9d6c8a2956ace5a85520c1ee69872d38e23fb8fc60', mod: '../../btc-updown/plugin/btc-updown-v27.js' },
];

for (const b of BUMPS) {
  test(`#4044 ${b.name} v${b.version} ${b.id.slice(0, 8)}: known with its parent's terms, and it is the hosted registration's id`, async () => {
    const k = KNOWN_GOOD_GAMES[b.id], p = KNOWN_GOOD_GAMES[b.parent];
    assert.ok(k, `${b.id.slice(0, 16)} is not in KNOWN_GOOD_GAMES`);
    assert.deepEqual(k, p, 'every known term is the parent version\'s');
    const { GAME } = await import(new URL(b.mod, import.meta.url).href);
    assert.equal(toHex(GAME.gameId), b.id);
    assert.equal(GAME.manifest.version, b.version);
    assert.equal(toHex(GAME.manifest.parentManifestId), b.parent);
  });
}

// ON 2.0 (port, kanban #3918): the page lists games from the census (#3967) and compiles no known-good table - so the bundle knows a new
// version exactly as well as its parent: both ids in it, or neither
test('#4044 the bundle the page serves knows each new id as it knows its parent', () => {
  for (const f of ['../dist/arena-client.js', '../../../src/arena-ui/arena-client.js']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    for (const b of BUMPS) assert.equal(src.includes(`'${b.id}'`), src.includes(`'${b.parent}'`), `${f}: ${b.name} v${b.version} and its parent`);
  }
});

// ON 2.0 (kanban #3918): the consensus facts the 2.0 page and seats read by id (legacy-game-facts.js, #3967) - a new version's are its parent's,
// or a 2.0 seat would seed a Next Block v9 world, or seat an RPS v15 table, unlike the 1.9 seats beside it
test('#4044 on 2.0: each new id carries its parent\'s legacy facts', () => {
  for (const b of BUMPS) assert.deepEqual(LEGACY_GAME_FACTS[b.id] || null, LEGACY_GAME_FACTS[b.parent] || null, `${b.name} v${b.version}`);
});

