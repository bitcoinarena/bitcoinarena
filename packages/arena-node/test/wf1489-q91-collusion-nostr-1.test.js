// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91-collusion-nostr-1: ONE seat's GET /season-rounds answer carrying a real round (its genuine contract, a real round id) with a
// gameId (or an entry's player / roundKey / outcome) that is a JSON object whose toString is not a function - {"toString":1,"valueOf":1} -
// makes mergeSignedSeasonAccounts THROW (String(raw.gameId) in seasonContractOf, String(e.player) in readRound), instead of leaving that
// one round out by name. The server.js lane only checks String(x.roundId) and the sigs, then hands the rest on (seasonRoundsFromJson keeps
// the object). So:
//   - the badge book's awardBoards throws out of tick(): no weekly board badge is ever awarded while that seat answers so, and publish()
//     (definitions and every round badge) is never reached in that tick - every tick, for good;
//   - the leaderboard winners book's freeze() rejects: the passed leaderboard payout is never frozen, so never paid.
// SAFE BEHAVIOUR: a malformed round in one seat's answer is left out of the merge (excluded, by name); the honest five seats' signed
// accounts still stand, the board badge is awarded and the payout's winners are frozen as without that seat.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { nostrBadges, BOARD_GRACE_MS, BOARD_NETWORK_GRACE_MS } from '../src/nostr-badges.js';
import { WEEK_MS } from '../../arena-protocol/src/badges.js';
import { mergeSignedSeasonAccounts, seasonRoundsToJson, seasonRoundsFromJson } from '../../arena-protocol/src/season.js';
import { openStore } from '../src/store.js';
import { createWinnersBook, FREEZE_GRACE_MS } from '../src/leaderboard-freeze.js';
import { contractRound, seatAnswer, drawOf } from './signed-season-fixture.js';

const SECRET = new Uint8Array(32).fill(7);
const h = (c) => c.repeat(64);
const keyOf = (n) => Buffer.from(schnorr.getPublicKey(new Uint8Array(32).fill(n))).toString('hex');
const ALICE = keyOf(0x21), BOB = keyOf(0x22), CAROL = keyOf(0x23), DAVE = keyOf(0x24), ERIN = keyOf(0x25);
const GAME = h('a');
const MON = Date.UTC(2026, 9, 12);
const DUE = MON + BOARD_GRACE_MS + BOARD_NETWORK_GRACE_MS;
const S = 100000n;
const wr = (n, entries, startMs = MON - WEEK_MS + n * 3600000) => contractRound({ gameId: GAME, startMs, n, entries });
const en = (player, n, payout, roundKey = keyOf(0x70 + n)) => ({ player, roundKey, name: null, stakeMsat: S, payoutMsat: payout, outcome: 'DELIVERED', score: n });
const WEEK = [wr(1, [en(ALICE, 1, 4n * S), en(BOB, 2, 0n), en(CAROL, 3, 0n), en(DAVE, 7, 0n)]), wr(2, [en(BOB, 4, 2n * S), en(CAROL, 5, S), en(DAVE, 8, 0n)]),
  wr(8, [ALICE, BOB, CAROL, DAVE, ERIN].map((p, i) => en(p, 10 + i, 90000n)), MON - WEEK_MS - 86400000)];
const DRAWN = drawOf(new Map(), [1, 2, 3, 4, 5, 6, 7]);
const verifySig = (s, m, k) => schnorr.verify(s, m, k);

function settlementsDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE lock_settlements (round_id BLOB PRIMARY KEY, txid TEXT, message BLOB, signature BLOB, state TEXT, why TEXT, made_ms INTEGER);
    CREATE TABLE fed_lock_settlements (round_id BLOB, federation_id TEXT, txid TEXT, message BLOB, signature BLOB, state TEXT, why TEXT, made_ms INTEGER, PRIMARY KEY (round_id, federation_id));`);
  return db;
}

// THE ATTACKING SEAT'S ANSWER, as server.js seasonAccounts hands it on: a real round of the week (its real contract and id - public on every
// seat) whose gameId is {"toString":1,"valueOf":1}, parsed from the wire JSON and read back by seasonRoundsFromJson like every page
const poisoned = (r) => {
  const wire = JSON.stringify([{ ...seasonRoundsToJson([r])[0], contract: r.contract }]).replace(`"gameId":"${r.gameId}"`, '"gameId":{"toString":1,"valueOf":1}');
  const list = JSON.parse(wire);
  // the lane's own check passes: the round id is a 64-hex string, no foreign signature
  for (const x of list) assert.match(String(x.roundId || '').toLowerCase(), /^[0-9a-f]{64}$/);
  return seasonRoundsFromJson(list);
};
const honest = (rounds) => [1, 2, 3, 4, 5].map((n) => [`seat-${n}`, seatAnswer(n, rounds)]);

test('mergeSignedSeasonAccounts leaves one seat\'s malformed round out instead of throwing', () => {
  const answers = new Map([...honest(WEEK), ['seat-6', poisoned(WEEK[0])]]);
  let m;
  assert.doesNotThrow(() => { m = mergeSignedSeasonAccounts(answers, { seatsOf: DRAWN, verify: verifySig }); }, 'one seat\'s answer must not stop the merge');
  assert.equal(m.ok, true);
  assert.equal(m.rounds.length, 3, 'the five honest seats\' signed rounds still stand');
});

test('the weekly board badge is awarded although one seat answers a round with an object gameId', async () => {
  const lines = [];
  const book = nostrBadges({ db: settlementsDb(), secret: SECRET, on: true, roundOf: () => ({ ok: false }), log: (l) => lines.push(l),
    apps: () => [{ name: 'nextblock', ids: [GAME] }], seatsOf: DRAWN, verify: verifySig, now: () => DUE,
    accountsOf: async () => ({ bySeat: new Map([...honest(WEEK), ['seat-6', poisoned(WEEK[0])]]), asked: 13 }) });
  try {
    const t = await book.tick();
    assert.equal(t.why, undefined, `tick must not fail on one seat's answer: ${t.why}`);
    assert.equal(t.awarded, 3, 'the podium of the week, as the five honest seats signed it');
    assert.equal(book.awardsOf(ALICE).length, 1);
  } finally { book.stop(); }
});

test('the leaderboard payout\'s winners are frozen although one seat answers a round with an object gameId', async () => {
  const SEASON = { games: [GAME], fromMs: MON - WEEK_MS, toMs: MON, top: 3, amountMsat: 3000000n, splitBps: [] };
  const mk = (extra) => createWinnersBook({ db: openStore(':memory:'), paramsOf: async () => ({ ok: true, ...SEASON }),
    collect: async () => new Map([...honest(WEEK), ...extra]), seatsOf: DRAWN, verify: verifySig, now: () => MON + FREEZE_GRACE_MS + 1 });
  const base = await mk([]).freeze('lb1');
  assert.equal(base.ok, true, `baseline freezes: ${base.why}`);
  let got;
  await assert.doesNotReject(async () => { got = await mk([['seat-6', poisoned(WEEK[0])]]).freeze('lb1'); }, 'one seat\'s answer must not stop the freeze');
  assert.equal(got.ok, true);
  assert.deepEqual(got.record.own.winners, base.record.own.winners);
});
