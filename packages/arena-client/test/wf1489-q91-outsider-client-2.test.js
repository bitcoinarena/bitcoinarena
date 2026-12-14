// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91-outsider-client-2: any web page's link joins - and stakes - the visitor into a paying round of the link's choosing, on load, with no
// press. The boot (index.html) runs showTheLobbyIfOneWasNamed() -> false for any address with round=, then joinOrBackToTheLobby(): with play=1 and a
// start more than 5 s ahead, heldRoundLink() calls ARENA_LOBBY_ACT.join(id, { link: true }) at once (docs/STATE-MACHINES.md SM-P4: "no press"); the
// join is the PLAY path, which goes straight to the stake lock when the wallet covers it. heldRoundLink cannot tell its own reload (the case it was
// written for, PAID-NIGHT-2155: the tab's own join held to its start) from a fresh tab opened from a stranger's page: nothing it reads was written by
// this tab. A stranger (a forum post, an ad, a game site) only has to know a public round id and its seats.
// Safe behaviour: a round link this tab did not write itself (no order pressed, no held join of this tab's own) does not join a paying round without
// the player's press.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const slice = (from, to) => { const a = HTML.indexOf(from); assert.ok(a > 0, `index.html holds ${from.slice(0, 50)}`); return HTML.slice(a, HTML.indexOf(to, a) + to.length); };
const SRC = slice('    async function heldRoundLink() {', '      return true;\n    }\n');

const NOW = 1_800_000_000_000;
const ID = 'cd'.repeat(32);
const START = NOW + 60_000;

test('a fresh tab opened on a stranger\'s round link (round=..&play=1) does not join the paying round without a press', async () => {
  const joined = [];
  const win = {
    // a fresh tab: no order pressed, no join of its own, nothing in its session
    ARENA_ORDER_PRESSED_AT: undefined, ARENA_JOIN: undefined,
    ARENA_LOBBY_ROWS: [{ id: ID, joinable: true, startTimeMs: START, entryCloseMs: START + 30_000, stakeSats: 1000, pays: true }],
    ARENA_LOBBY_ACT: { join: (id, o) => { joined.push({ id, ...o }); return true; } },
  };
  // the link a third-party page posts: the round's public id and its seats, play=1
  const location = { search: `?node=https://a.example/s1,https://b.example/s2&round=${ID}&play=1`, pathname: '/' };
  const history = { replaceState: () => {} };
  const ARENACLIENT = { lobbyQuery: () => ({ nodes: ['https://a.example/s1', 'https://b.example/s2'] }) };
  const fetch = async () => ({ ok: true, json: async () => ({ rounds: [{ id: ID, startTimeMs: START, committeeTimeMs: NOW - 1000 }] }) });
  const DateS = class extends Date { static now() { return NOW; } };
  const run = new Function('window', 'location', 'history', 'ARENACLIENT', 'fetch', 'Date', 'URLSearchParams', 'AbortSignal', 'console',
    'showTheLobbyIfOneWasNamed', 'gameOnly', 'setTimeout', 'sessionStorage',
    SRC + '\nreturn heldRoundLink();');
  const said = [];
  await run(win, location, history, ARENACLIENT, fetch, DateS, URLSearchParams, { timeout: () => undefined }, { log: (l) => said.push(l), warn() {}, error() {} },
    async () => true, () => '', (f) => f(), { getItem: () => null, setItem() {}, removeItem() {} });
  console.log('FACTS', JSON.stringify({ joined, said }));
  assert.equal(joined.length, 0,
    `the page joined round ${ID.slice(0, 16)} (a 1,000 sat paying round) on load, from a link it did not write, with no press: ${JSON.stringify(joined[0])}`);
});

test('the boot runs that join for any address naming a round (SM-P4), before any press', () => {
  const boot = slice('    showTheLobbyIfOneWasNamed()\n      .catch(', '.then((lobby) => (lobby ? null : joinOrBackToTheLobby()))');
  assert.match(boot, /joinOrBackToTheLobby/);
  const join = slice('    const joinOrBackToTheLobby = async () => {', 'await joinTheRoundIfOneWasNamed();');
  // safe: the join on load waits for the player's press (or a held join this tab wrote itself)
  assert.match(join, /PRESS|pressed|confirm/i, 'joinOrBackToTheLobby joins the round the address names on load with no press or confirmation');
});
