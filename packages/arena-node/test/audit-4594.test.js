// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4594 (audit wf20-d0-game-h2h-2, game author): the seats and a drawn H2H auditor handed the game's decide different lists for one round -
// the seat (verify.js #headToHeadClose) { key: hex(entryId), move } in entry id order, h2hCheck { key: hex(session key), move } in the order the
// answering seat's /audit-run listed the entries. An adapter whose verdict looks at the key or the order (an innocent "lower key takes a tie" or
// "first listed takes a tie", or a rigged one) answered one way at the seats and another at every auditor: no auditor's results hash equalled the
// committee's, no H2H_AUDIT was signed, every round of that game waited the 600 s window. SAFE: the auditor's check hands decide exactly the list
// a seat hands it - the entry ids as keys, in entry id order - so its results hash is the seats' for any deterministic adapter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headToHeadResultsAsync } from '../src/verify.js';
import { h2hCheckAsync } from '../src/h2h-auditor.js';
import { h2hCheck, h2hResultsHash } from '../../arena-protocol/src/h2h-audit.js';
import { headToHeadCommit } from '../../arena-protocol/src/head-to-head.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const roundId = new Uint8Array(32).fill(7);
const entryCloseMs = 1_000_000n, revealWindowMs = 30_000n;
const verdicts = (moves, top) => Object.fromEntries(moves.map((m) => [m.key, m.key === top ? 'WIN' : 'LOSS']));
const best = (moves) => moves.filter((m) => m.move === Math.max(...moves.map((x) => x.move)));
// equal moves: the lower key takes the tie / the first listed takes the tie
const LOW_KEY = (moves) => verdicts(moves, best(moves).map((m) => m.key).sort()[0]);
const FIRST = (moves) => verdicts(moves, best(moves)[0].key);

// entry A: low entry id, high session key; entry B: high entry id, low session key - both reveal move 2
const mk = (id, key, s) => ({ entryId: new Uint8Array(32).fill(id), entryKey: new Uint8Array(32).fill(key), salt: new Uint8Array(32).fill(s) });
const A = mk(0x11, 0xee, 1), B = mk(0xdd, 0x22, 2);

async function seatHash(list, decide) {
  // the seat: its entries in entry id order (round.js entriesOf ORDER BY entry_id), keyed by hex(entryId)
  const sorted = [...list].sort((x, y) => (toHex(x.entryId) < toHex(y.entryId) ? -1 : 1));
  const res = await headToHeadResultsAsync(sorted.map((e) => ({ key: toHex(e.entryId), move: 2 })), async (m, c) => decide(m, c), {}, { players: 2 });
  return toHex(h2hResultsHash(sorted.map((e) => ({ entryId: e.entryId, ...res[toHex(e.entryId)] }))));
}
const check = (list, decide) => ({ roundId, decide, config: {}, moveCount: 3, players: 2, entryCloseMs, revealWindowMs,
  entries: list.map((e) => ({ entryId: e.entryId, entryKey: e.entryKey, commit: headToHeadCommit({ roundId, entryKey: e.entryKey, move: 2, salt: e.salt }),
    reveal: { move: 2, salt: e.salt, atMs: entryCloseMs + 1n } })) });

test('kanban #4594: h2hCheck hands decide the seats\' keys - a key-dependent tiebreak gives the seats\' results hash', async () => {
  const want = await seatHash([A, B], LOW_KEY);
  const mine = h2hCheck(check([A, B], LOW_KEY));
  assert.equal(toHex(mine.resultsHash), want, `auditor ${mine.results.map((r) => `${toHex(r.entryId).slice(0, 4)}:${r.outcome}`).join(' ')} differs from the seats`);
});

test('kanban #4594: the order the answering seat lists the entries in does not change what decide is asked', async () => {
  for (const decide of [LOW_KEY, FIRST]) {
    const want = await seatHash([A, B], decide);
    for (const list of [[A, B], [B, A]]) {
      assert.equal(toHex(h2hCheck(check(list, decide)).resultsHash), want, 'h2hCheck');
      assert.equal(toHex((await h2hCheckAsync(check(list, async (m, c) => decide(m, c)))).resultsHash), want, 'h2hCheckAsync (the live auditor)');
    }
  }
});

test('kanban #4594: decide is asked with entry ids as keys, in entry id order', async () => {
  const asked = [];
  await h2hCheckAsync(check([B, A], async (m) => { asked.push(m.map((x) => x.key)); return LOW_KEY(m); }));
  assert.deepEqual(asked, [[toHex(A.entryId), toHex(B.entryId)]]);
  // two entries of one session key are still checked (keyed by their distinct ids)
  const C = mk(0x33, 0xee, 3);
  const r = await h2hCheckAsync(check([C, A], async (m) => LOW_KEY(m)));
  assert.equal(toHex(r.resultsHash), await seatHash([A, C], LOW_KEY));
});
