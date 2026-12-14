// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit opr round 10-3 finding 1 (bypass of the #3277/#3280/#3375 fixes): a player with no chosen name is shown on the public board (GET /board,
// round.best.name, GET /replay/<id>) as 'player <first 8 hex of the key>' (opr-service.mjs nameOf). #3280 reserved that form for the players
// without a name, so no key can CHOOSE it - but the label is only 32 bits of the key. A stranger grinds a Nostr key whose x-only public key starts
// with the leader's 8 hex (2^32 tries: a vanity search, minutes on a GPU, about an hour on one CPU core with batched point additions), plays
// one free run, and shows on the board under exactly the leader's label - no POST /name at all, so no name check is ever asked.
// The test hands the service such a key directly (as the HTTP door does after the NIP-98 check: startAttempt / submit take the signed pubkey).
// The safe behaviour: two board rows of different keys never read the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createOpr } from '../server/opr-service.mjs';
import { stubSim, candles48, logOf } from './server-helpers.mjs';

test("a ground key with the leader's 8-hex prefix shows on the public board under exactly the leader's default label", async () => {
  let t = Date.parse('2026-11-23T00:01:00Z');
  const opr = createOpr({ now: () => t, sim: stubSim, fetchCandles: async (d) => candles48(d), checkLevel: async () => ({ ok: true, seed: 7, tries: 1, hash: 'h' }),
    log: () => {}, cfg: { entrySats: 0 } });   // the defaults: free daily rounds
  await opr.tick(); await opr.tick(); await opr.tick();
  const r = opr.currentRound();
  assert.equal(r.id, '2026-11-23');
  const play = async (pk, n, ip) => {
    const s = await opr.startAttempt(pk, { round: r.id, ip });
    assert.ok(s.ok, s.why);
    t += 60000;
    const out = opr.submit(pk, { attempt: s.attempt, token: s.token, log: logOf(n) }, { ip });
    assert.ok(out.ok, out.why);
  };
  const leader = randomBytes(32).toString('hex');
  await play(leader, 20, '198.51.100.7');   // the leader, no name chosen
  // the stranger's key: same first 8 hex (found by a vanity search), the rest its own
  const copy = leader.slice(0, 8) + randomBytes(28).toString('hex');
  await play(copy, 19, '203.0.113.9');
  const board = opr.publicBoard(r.id);
  assert.equal(board.length, 2);
  const names = board.map((b) => b.name);
  assert.notEqual(names[0], names[1], `two keys' rows read the same on the public board: ${JSON.stringify(names)} (best: ${opr.publicRound(r).best.name})`);
});
