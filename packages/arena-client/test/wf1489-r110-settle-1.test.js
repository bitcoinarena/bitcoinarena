// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r110 (attack audit, find-only): a hoster's stake request names its own stake amount. The confirmation window shows THAT amount
// ("a stake of 1 sat", or "a free round: nothing is staked") and the allowance counts THAT amount, but the act joins the round with the
// round's own stake (named.round.stakeMsat) - the player confirms 1 sat and 100,000 sat are locked.
// SAFE: a stake request whose stake is not the round's own is not joined (nothing locked), and an allowance never covers more than it says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { confirmWords, confirmAllowanceCovers, confirmCostSats } from '../src/handoff.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), G = 'ef'.repeat(32);
const ROUND_STAKE_SATS = 100000;   // the paid round's own stake, as its lobby lists it

function acts() {
  const a = PAGE.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND');
  const b = PAGE.indexOf('    function openMoney(', a);
  assert.ok(a > 0 && b > a, 'index.html has no confirmJoin before openMoney');
  const loc = { pathname: '/', search: '' };
  const w = { console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: () => null, setItem() {} } };
  w.window = w;
  const joined = [];
  Object.assign(w, {
    location: loc, URLSearchParams, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math,
    history: { state: null, replaceState: (s, t, u) => { const i = u.indexOf('?'); loc.search = i < 0 ? '' : u.slice(i); } },
    ARENACLIENT: { confirmOrderMost: () => 0 },
    openMoney: async () => ({ ok: true }),
    showTheLobbyIfOneWasNamed: async () => {
      w.ARENA_LOBBY_ROWS = [{ id: R, joinable: true, free: false, stakeSats: ROUND_STAKE_SATS }];
      // the join locks the ROUND's stake (index.html join: stakeFor(named.round), named.round.stakeMsat) - ARENA_STAKE_ASKED.stakeSats is never read
      w.ARENA_LOBBY_ACT = { join: (id) => { joined.push({ id, lockedSats: w.ARENA_LOBBY_ROWS[0].stakeSats, asked: w.ARENA_STAKE_ASKED && w.ARENA_STAKE_ASKED.stakeSats });
        setTimeout(() => { w.ARENA_STAKE_DONE = { round: id, ok: true, entry: 'ee'.repeat(32) }; }, 20); return true; } };
      return true;
    },
  });
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  return { w, joined };
}

test('wf1489-r110-1: a hoster\'s stake request saying 1 sat is not joined into a 100,000 sat round', async () => {
  const req = { kind: 'stake', round: R, game: G, session: 'ab'.repeat(32), stake: 1 };
  // what the player is shown and confirms
  assert.match(confirmWords(req, { title: 'Rock Paper Scissors' }), /stake of 1 sat/);
  const { w, joined } = acts();
  const out = await w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 });
  const locked = joined.map((j) => j.lockedSats);
  assert.ok(!(out && out.ok) && joined.length === 0,
    `the player confirmed "a stake of 1 sat" and the page joined the round with its own stake: locked ${JSON.stringify(locked)} sat, answer ${JSON.stringify(out)}`);
});

test('wf1489-r110-1: an allowance of 100 sat does not sign a 100,000 sat stake without asking', () => {
  const req = { kind: 'stake', round: R, game: G, session: 'ab'.repeat(32), stake: 1 };
  const allowance = { round: R, sats: 100, spent: 0, acts: [] };
  // the allowance is counted on what the hoster SAYS the stake is; the act then locks the round's stake
  const covers = confirmAllowanceCovers(allowance, req);
  const counted = confirmCostSats(req);
  assert.ok(!(covers && counted < ROUND_STAKE_SATS),
    `an allowance of 100 sat covers the request (counted ${counted} sat) while the join locks ${ROUND_STAKE_SATS} sat - signed without a question`);
});
