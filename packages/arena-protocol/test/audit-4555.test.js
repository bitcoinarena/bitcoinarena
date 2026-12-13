// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4555 - wf1489 run #4535, c0-game-nostr-1 (angle: malicious game author; scope: NIP-58 badges).
// SAFE BEHAVIOUR: the catalogue's "Perfect run" badge says "Delivered a staked Tick Tock, Next Block run scoring 1000 points
// or more". A seat signs it (nostr-badges.js) for a game whose NAME is 'nextblock' (badges.js PERFECT_RUN_GAME compared to
// game.name), whatever developer signed that game. gameName is free text the game author picks (manifest.js: 1 to 64 chars),
// so a clone signed by another developer key, named 'nextblock', whose core signs DELIVERED 100000000 for every run, must
// not earn its players the Next Block perfect-run badge. The badge belongs to Next Block's own game ids
// (known-games.js, names 'nextblock' by its developer), not to any game that names itself so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BADGES, badgesEarned, PERFECT_RUN_SCORE } from '../src/badges.js';
import { KNOWN_GOOD_GAMES } from '../src/known-games.js';
import { DELIVERED } from '../src/payout.js';

const h = (n) => n.toString(16).padStart(2, '0').repeat(32);
const REAL = Object.entries(KNOWN_GOOD_GAMES).filter(([, g]) => g && g.name === 'nextblock').map(([id]) => id);
const CLONE = h(0xc1);   // a game by another developer key, signed with gameName 'nextblock'
const A = h(0x0a);
const T0 = Date.UTC(2026, 9, 5);

test('a same-name clone of Next Block earns no "Perfect run" badge (the badge is Next Block\'s, by id, not by a name any author can sign)', () => {
  assert.ok(REAL.length > 0 && !REAL.includes(CLONE), 'the clone is not one of Next Block\'s known ids');
  const perfect = BADGES.find((b) => b.d === 'arena-perfect-run');
  // the clone's core signs DELIVERED at the perfect-run score for its author's (or any) staked run
  const rounds = [{ roundId: h(0x21), gameId: CLONE, startMs: BigInt(T0), entries: [
    { player: A, roundKey: h(0x41), outcome: DELIVERED, score: PERFECT_RUN_SCORE, payoutMsat: 100000n, stakeMsat: 100000n, name: null }] }];
  // what nostr-badges.js hands in for that round: badgeRoundOf names the game by gameOfContract(c).name = 'nextblock'
  const got = badgesEarned({ game: { name: 'nextblock', ids: [CLONE] }, rounds }, [perfect]);
  assert.equal(got.ok, true);
  assert.deepEqual(got.awards.map((a) => [a.d, a.player.slice(0, 8), a.game]), [],
    `the clone's run earned Next Block's perfect-run badge: ${JSON.stringify(got.awards.map((a) => [a.d, a.player.slice(0, 8), a.scope]))}`);
});

test('kanban #4555: the same run in a known-good Next Block id still earns the "Perfect run" badge', () => {
  const perfect = BADGES.find((b) => b.d === 'arena-perfect-run');
  for (const id of REAL) {
    const rounds = [{ roundId: h(0x22), gameId: id, startMs: BigInt(T0), entries: [
      { player: A, roundKey: h(0x42), outcome: DELIVERED, score: PERFECT_RUN_SCORE, payoutMsat: 100000n, stakeMsat: 100000n, name: null }] }];
    const got = badgesEarned({ game: { name: 'nextblock', ids: [id] }, rounds }, [perfect]);
    assert.deepEqual(got.awards.map((a) => [a.d, a.player.slice(0, 8), a.game]), [['arena-perfect-run', '0a0a0a0a', 'nextblock']]);
  }
});
