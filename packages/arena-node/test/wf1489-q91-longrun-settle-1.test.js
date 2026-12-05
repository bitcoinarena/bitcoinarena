// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q91 longrun-settle 1: GET /settled (round.js settledSince) answers the OLDEST 500 settlements of the window
// (ORDER BY made_ms LIMIT 500). The page's owed scan asks since = now - 24 h once per seat and takes "newest first"
// from the answer (page-lock.js findOwedRounds, owedNewest). On a seat that has settled more than 500 rounds in the
// last day, the rounds settled most recently - the ones a player whose tab just closed is owed - are in no seat's answer.
// SAFE BEHAVIOUR: the newest settlement of the asked window is listed (the answer keeps the newest, or pages).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';

test('q91-1: a seat with more than 500 settlements in the last 24 h still lists the one made a minute ago', () => {
  const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
  let clock = NOW - 23 * 3600000;
  const round = new Round(openStore(':memory:'), () => clock);
  round.db.exec('PRAGMA foreign_keys = OFF');
  const b = new Uint8Array(4).fill(1);
  const N = 600;   // one settlement every ~2.3 min over 23 h: a busy market seat (measured: 2,350 attested rounds a seat with 20 bots)
  const ids = [];
  for (let i = 0; i < N; i++) {
    const rid = new Uint8Array(32); rid[0] = i >> 8; rid[1] = i & 255; rid[31] = 0x77;
    ids.push(Buffer.from(rid).toString('hex'));
    round.putLockSettlement({ roundId: rid, txid: 'ab'.repeat(32), message: b, signature: b, state: 'ACCEPTED', why: '' });
    clock += Math.floor((23 * 3600000 - 60000) / N);
  }
  clock = NOW;
  // exactly what GET /settled does for the page's since = now - 24 h (server.js: since = max(asked, now - 7 d))
  const listed = round.settledSince(NOW - 24 * 3600000).map((r) => Buffer.from(r.roundId).toString('hex'));
  const newest = ids[N - 1];
  console.log('  MEASURED q91-1:', JSON.stringify({ settledInWindow: N, listed: listed.length, newestListed: listed.includes(newest),
    lastListedIndex: ids.indexOf(listed[listed.length - 1]), hidden: N - listed.length }));
  assert.ok(listed.includes(newest), `the settlement made a minute ago is in no answer: GET /settled lists the oldest ${listed.length} of ${N} and hides the newest ${N - listed.length}`);
});
