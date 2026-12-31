// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6965: a day round is listed as joinable from its committee's time, its entries open later (its start + the template's entry open). A tap, and the
// round the tile gets ready, take one whose entries are open as long as there is one. Run with the page's own join code.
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

const DAY = (id) => ({ id, manifest: { duty: [{ kind: 4, entryOpenAfterS: 600 }] } });
/** `rounds`: [game id, seconds since its start] - free day rounds of one day, all closing together, in the order listed. */
const rowsOf = (rounds, now) => rounds.map(([gameId, since], i) => ({ id: 'r' + i, free: true, stakeSats: 0, contract: { gameId, stakeMsat: 0n, startTimeMs: BigInt(now - since * 1000) }, entryCloseMs: now + 40000 * 1000 }));
/** The page's tap on the tile of game 'aa'; answers the joined round's index, or null. */
function tap(rounds) {
  const rows = rowsOf(rounds, Date.now()), joined = [], notes = new Map();
  const ctx = { window: { ARENA_WALLET_BALANCE: { sats: 0 }, ARENA_HOSTED_READY: () => ({ go: true, why: '' }), ARENA_LOBBY_ACT: { join: (r) => joined.push(r) }, ARENA_GAMES_FULL: [DAY('aa'), DAY('bb')] },
    id: 'aa', headToHead: false, entersInGame: false, loading: null, quiet: false, wholeWay: false, tapOld: () => false, minLeftMs: 20000, waitingSeen: { ids: null }, noDay: new Set(), notes, wait: null, autoLeft: 0, tapped: null,
    NO_ROUND_WAIT: 'none', LOOKING: 'looking', openRows: () => rows, Number, Math, Date, console: { log() {} },
    ARENACLIENT: { ...H, loadRound: () => ({ ready: true, filesFrom: null }), takesAstc: () => false, toHex: (x) => x, versionTakesStake: () => true }, location: { origin: 'x' } };
  vm.createContext(ctx); vm.runInContext(picks + join + ';join(0,{});', ctx);
  return joined.length ? Number(joined[0].slice(1)) : null;
}

test('#6965 two day rounds of one day, the one listed first not open yet: the tap takes the open one', () => {
  assert.equal(tap([['aa', 100], ['aa', 3600]]), 1);
});
test('#6965 the tile\'s own version not open yet, another version\'s day round open: that one', () => {
  assert.equal(tap([['aa', 100], ['bb', 3600]]), 1);
});
test('#6965 no day round open yet: the first is taken as before, and the page says when it opens', () => {
  assert.equal(tap([['aa', 100], ['aa', 200]]), 0);
});
test('#6965 rounds that are no day rounds, and games not listed, are left as they are', () => {
  const now = Date.now(), games = [DAY('aa'), { id: 'cc', manifest: {} }], rows = rowsOf([['cc', 100], ['dd', 100], ['aa', 100]], now);
  assert.deepEqual(H.hostedEntriesOpen(rows, games, now).map((r) => r.id), ['r0', 'r1', 'r2']);
  assert.deepEqual(H.hostedEntriesOpen([...rows, ...rowsOf([['aa', 3600]], now)], games, now).length, 3, 'the day round that is not open leaves, the two others stay');
});
test('#6965 the round the tile gets ready is chosen by the same rule', () => {
  const warm = PAGE.slice(PAGE.indexOf('function tileWarm(g, rows) {'), PAGE.indexOf('function tapLead('));
  assert.match(warm, /ARENACLIENT\.hostedEntriesOpen\(rows, window\.ARENA_GAMES_FULL\b/);   // the call; the seats' time follows it (kanban #7001)
  assert.doesNotMatch(warm, /= \(own\.length \? own : rows\)/);
});
