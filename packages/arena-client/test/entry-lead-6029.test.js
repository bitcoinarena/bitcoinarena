// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6029, live 2026-12-22 00:13Z: a new wallet's first Play took a round 50 s before its entry closed; the stake was locked after 54 s and the seats
// refused the entry, 5 s late. Run with the page's own join code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as H from '../src/handoff.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = PAGE.indexOf('function hostedGameLobby(game) {'), body = PAGE.slice(from, PAGE.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;', from));
const cut = body.indexOf('      const leadFor = '), own = Math.min(...['      function loadsAfter() {', '      let ownSeen = false;'].map((x) => body.indexOf(x)).filter((x) => x > 0));
const picks = body.slice(own > 0 ? own : cut, body.indexOf('\n', body.indexOf('      const pickOf = ', cut)) + 1);
const join = body.slice(body.indexOf('      const stakeLead = '), body.indexOf('      window.ARENA_HOSTED_PLAY = join;'));

/** The page's join over `rounds` [seconds until entry closes]; answers the joined round's index or null, and the words on the card. */
function tap(rounds, { bal = { sats: 3000 }, stakeSats = 100, versions = null, live = 0, takes = true, nb = 15, headToHead = false, entersInGame = false, force = false } = {}) {
  const now = Date.now(), rows = rounds.map((s, i) => ({ id: 'r' + i, free: stakeSats === 0, stakeSats, contract: { gameId: versions ? versions[i] : 'aa', stakeMsat: BigInt(stakeSats) * 1000n }, entryCloseMs: now + s * 1000 }));
  const joined = [], notes = new Map();
  const ctx = { window: { ARENA_WALLET_BALANCE: bal, ARENA_HOSTED_READY: () => ({ go: true, why: '' }), ARENA_LOBBY_ACT: { join: (r) => joined.push(r) }, ARENA_GAMES_FULL: [{ id: 'aa', live: { rounds: live }, manifest: { gameName: 'nextblock', version: nb } }] }, id: 'aa', headToHead, entersInGame, loading: null, quiet: false, wholeWay: false, tapOld: () => false,
    minLeftMs: entersInGame ? 45000 : 20000, waitingSeen: { ids: null }, noDay: new Set(), notes, wait: null, autoLeft: 0, tapped: null, NO_ROUND_WAIT: 'none', openRows: () => rows, Number, Math, Date, console: { log() {} },
    ARENACLIENT: { ...H, loadsFirst: ({ version }) => version >= 15, loadRound: () => ({ ready: true, filesFrom: null }), takesAstc: () => false, toHex: (x) => x, versionTakesStake: (g) => g !== 'aa' || takes }, location: { origin: 'x' } };
  vm.createContext(ctx); vm.runInContext(picks + join + ';join(' + stakeSats + ',{force:' + force + '});', ctx);
  return { joined: joined.length ? Number(joined[0].slice(1)) : null, note: notes.get(stakeSats) };
}
const coming = { sats: 3000, arriving: 3000 };

test('the live case: 50 s left while the welcome is arriving - it waits, and says so', () => {
  const t = tap([50], { bal: coming }); assert.equal(t.joined, null); assert.match(t.note, /closes too soon .* next one/);
});
test('the next round is taken as soon as it is long enough', () => {
  assert.equal(tap([20, 110], { bal: coming }).joined, 1); assert.equal(tap([82], { bal: coming }).joined, 0);
  assert.equal(tap([30, 120]).joined, 1); assert.equal(tap([30]).joined, null); assert.equal(tap([50]).joined, 0);
});
test('free, head-to-head and stakes made in the game keep their own rules; the end of the wait joins what there is', () => {
  assert.equal(tap([25], { stakeSats: 0 }).joined, 0); assert.equal(tap([25], { headToHead: true }).joined, 0);
  // a stake made in the game: the tile's 45 s must be left, at the end of the wait too, or the table closes while he chooses (kanban #6889)
  for (const force of [false, true]) { assert.equal(tap([44], { entersInGame: true, force }).joined, null); assert.equal(tap([46], { entersInGame: true, force }).joined, 0); assert.equal(tap([119], { entersInGame: true, headToHead: true, force }).joined, null); assert.equal(tap([20, 121], { entersInGame: true, headToHead: true, force }).joined, 1); }
  assert.equal(tap([30], { force: true }).joined, 0);
});

test('#6050 a stake goes into the tile\'s own version: no round of it listed yet - it waits, and does not join an older one', () => {
  const t = tap([100], { versions: ['v12'], live: 4 }); assert.equal(t.joined, null, 'staked in the older version'); assert.equal(t.note, 'none');
  assert.equal(tap([60, 100], { versions: ['v12', 'aa'], live: 4 }).joined, 1, 'its own round is taken, though the older one is sooner');
  assert.equal(tap([100], { versions: ['v12'], live: 4, force: true }).joined, 0, 'at the end of the wait the family\'s other version');
  assert.equal(tap([100], { versions: ['v12'], live: 0 }).joined, 0, 'a version without rounds: the older one, as before');
  assert.equal(tap([100], { versions: ['v12'], live: 4, takes: false }).joined, 0, 'a version that takes no stake (unlisted): the older one');
  assert.equal(tap([100], { versions: ['v12'], live: 4, stakeSats: 0 }).joined, 0, 'free rounds as before');
});

test('#6029 a version that loads after the stake (v12) gets the time for it; v15 does not need it', () => {
  assert.equal(tap([69], { nb: 12 }).joined, null, 'the live case of 02:05Z: 69 s left, the game was up 3 s too late'); assert.equal(tap([69], { nb: 15 }).joined, 0);
  assert.equal(tap([30, 78], { nb: 12 }).joined, 1); assert.equal(tap([90], { nb: 12, bal: coming }).joined, null); assert.equal(tap([97], { nb: 12, bal: coming }).joined, 0);
});
