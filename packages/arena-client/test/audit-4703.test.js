// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4703 (audit wf20 c1-page-nostr-1)
// wf20 c1-page-nostr-1 (gap in #4132 with one lying seat): the #4132 fix makes confirmRows look up, under a name several rows share,
// the row with THIS row's own key - it confirms that the key exists under the name somewhere on the honest boards, not that it is
// the key of THIS row (its rank, rounds, wins, net). One seat that answers GET /season first (views[0] sets every row the page
// draws) puts the copycat's key on the leader's row - the victim's rank 1, 40 rounds, 30 wins, net - and leaves the copycat's own
// small row out. Both honest seats list a "Satoshi" row under the copycat's key (a sock key that lost a round to it gives it a
// positive net), so the lying row is "confirmed" by two seats and the zap button on the leader's row pays the copycat.
// SAFE: the row the page draws with the leader's numbers pays the key every honest seat gives for those numbers, or it is marked
// keyUnconfirmed (no zap); one seat never moves a key onto it from another row that only shares its name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchSeason } from '../src/season-view.js';

const key = (n) => n.toString(16).padStart(2, '0').repeat(32);
const VICTIM = key(0x5a), COPYCAT = key(0xee);
const honestRows = () => [
  { rank: 1, player: VICTIM, name: 'Satoshi', rounds: 40, wins: 30, netMsat: '900000', bestScore: 8304450 },
  { rank: 2, player: COPYCAT, name: 'Satoshi', rounds: 1, wins: 1, netMsat: '1000', bestScore: 10 },
];
const lyingRows = () => [
  { rank: 1, player: COPYCAT, name: 'Satoshi', rounds: 40, wins: 30, netMsat: '900000', bestScore: 8304450 },
];
const board = (rows) => ({ node: key(0x01), game: { name: 'nextblock', ids: [key(0x0a)] }, days: 7, rows,
  rounds: 41, leftOut: 0, scope: 'network', agree: 3, seats: { asked: 3, answered: 3 } });

test('one seat answering first cannot put a name-sharing copycat\'s key on the leader\'s row (gap in #4132)', async () => {
  const LIAR = 'https://liar.example', seats = [LIAR, 'https://b.example', 'https://c.example'];
  const fetch = async (u) => {
    const liar = String(u).startsWith(LIAR);
    if (!liar) await new Promise((r) => setTimeout(r, 30));   // the liar answers first
    return new Response(JSON.stringify(board(liar ? lyingRows() : honestRows())), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const v = await fetchSeason({ nodes: seats, game: 'nextblock', days: 7, fetch, race: 3 });
  assert.ok(v.ok, v.why);
  const leader = v.rows.find((r) => r.rounds === 40 && r.wins === 30);
  assert.ok(leader, 'the leader\'s row is drawn');
  // index.html onZap: keyUnconfirmed refuses the zap, else ARENA_ZAP.open({ recipient: r.player }) -> zapPlayer pays that key
  const pays = leader.keyUnconfirmed ? null : leader.player;
  assert.ok(pays === null || pays === VICTIM,
    `a zap to the leader's "Satoshi" row (rank 1, 40 rounds, 30 wins - both honest seats name ${VICTIM.slice(0, 8)}… for it) pays the copycat ${String(pays).slice(0, 8)}…`);
});
