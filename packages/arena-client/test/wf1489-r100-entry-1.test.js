// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r100 entry-1 (find only): a hosted round's client (its hoster - ONE node) asks the confirmation page for a stake and names the amount
// itself (`stake`, sat). The page shows that amount ("a free round: nothing is staked" for 0), checks the player's allowance against it, and then
// the join stakes the ROUND's own stake (named.round.stakeMsat) - the asked amount is never compared to the round. Safe behaviour: a stake
// request whose amount is not the round's stake is refused, nothing joined.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), G = 'ef'.repeat(32);

function acts({ roundStakeSats }) {
  const a = PAGE.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND');
  const b = PAGE.indexOf('    function openMoney(', a);
  assert.ok(a > 0 && b > a);
  const loc = { pathname: '/', search: '' };
  const w = { console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: () => null, setItem() {} } };
  w.window = w;
  const joined = [];
  Object.assign(w, {
    location: loc, URLSearchParams, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math,
    history: { state: null, replaceState: (s, t, u) => { const i = u.indexOf('?'); loc.search = i < 0 ? '' : u.slice(i); } },
    ARENACLIENT: { confirmOrderMost: () => 0, lobbyStakeSats: (r) => Number(r.stakeSats) || 0 },
    openMoney: async () => ({ ok: true }),
    showTheLobbyIfOneWasNamed: async () => {
      // the lobby lists the round with ITS stake: a paid round of `roundStakeSats`
      w.ARENA_LOBBY_ROWS = [{ id: R, joinable: true, free: false, stakeSats: roundStakeSats }];
      // the page's join stakes the round's own stake (index.html: named.round.stakeMsat), whatever the request said
      w.ARENA_LOBBY_ACT = { join: (id) => { joined.push({ id, stakedSats: roundStakeSats, asked: w.ARENA_STAKE_ASKED && w.ARENA_STAKE_ASKED.stakeSats });
        setTimeout(() => { w.ARENA_STAKE_DONE = { round: id, ok: true, entry: 'ee'.repeat(32) }; }, 20); return true; } };
      return true;
    },
  });
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  return { w, joined };
}

test('wf1489 r100 entry-1: a stake request that names 1 sat for a round staking 50,000 sat is not joined', async () => {
  const { w, joined } = acts({ roundStakeSats: 50000 });
  // the hoster's request: shown and allowance-checked as "1 sat"
  const out = await w.ARENA_CONFIRM_ACTS.stake({ kind: 'stake', id: 'x1', round: R, game: G, session: 'ab'.repeat(32), stake: 1 }, { round: R, game: G, index: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(joined)), [], `the page joined the round anyway, staking the round's ${joined[0] && joined[0].stakedSats} sat for a request that said ${joined[0] && joined[0].asked} sat`);
  assert.equal(out.ok, false);
});

test('wf1489 r100 entry-1: a stake request that says "free round" (0 sat) for a paid round is not joined', async () => {
  const { w, joined } = acts({ roundStakeSats: 50000 });
  const out = await w.ARENA_CONFIRM_ACTS.stake({ kind: 'stake', id: 'x2', round: R, game: G, session: 'ab'.repeat(32), stake: 0 }, { round: R, game: G, index: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(joined)), [], 'the page showed "a free round: nothing is staked" and staked 50,000 sat');
  assert.equal(out.ok, false);
});
