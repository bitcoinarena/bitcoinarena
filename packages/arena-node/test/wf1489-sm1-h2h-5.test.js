// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 sm1-h2h-5 (state audit, area h2h, 2.0 candidate a859152bf): ON A VERSION-40 HEAD-TO-HEAD ROUND THE SEATS KEEP DIFFERENT MATCH RECORDS.
//
// Machine SM-H2H-M (match.js matchOf, match_records, kept once per round, INSERT OR IGNORE): a decided head-to-head round whose two sides are
// named gets a signed match record (the score across rounds); each side is named by its reveal's identity (h2h_identities) or by its consented
// name record (lobby_names). #4281 (ruling #4434 (c)) moved the identity into the version-40 Entry Contract itself - every seat holding the entry
// holds it - and withdrew carryNames for 40 ("no name record is read for 40"), so a seat that missed the player's POST /name (restarting, slow,
// unreachable for those seconds) never gets the record: the reveal door keeps a reveal's identity only where the name record is held.
// match.js still names the sides only from those two sources: seat X (which took the names) keeps "A 1 : 0 B", seat Y (same entries, same
// verdicts, the identities in the entries' own bytes) answers no match at all, and keeps nothing - two seats of one round, two signed answers;
// the next round of the match continues from 1:0 at X and starts at 0:0 at Y.
//
// Invariant: every seat holding a round's entries and verdicts keeps the same match record for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { matchOf } from '../src/match.js';
import { hostedPlugins } from '../src/plugins.js';
import { contractFor, b32 } from './window-fixture.js';
import { encodeRoundContract, encodeEntryContract, roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { encodeLobbyName, lobbyNameId } from '../../arena-protocol/src/lobby-name.js';
import { matchProofId } from '../../arena-protocol/src/match.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';

const HOSTED_RPS = hostedPlugins([RPS], { log: () => {} });   // the map a seat serves with (server.js `hosted`)
const N = 2;
const SECRETS = Array.from({ length: N }, (_, i) => b32(0x31 + i));
const SEATS = SECRETS.map((s) => schnorr.getPublicKey(s));
const NOW = Date.UTC(2026, 11, 6);
const ID = [b32(0x52), b32(0x53)];                                   // the two players' identity secrets
const ROUND_KEY = [b32(0x61), b32(0x62)];                            // their round keys
const PK = ROUND_KEY.map((s) => schnorr.getPublicKey(s)), IDK = ID.map((s) => schnorr.getPublicKey(s));

function seat(i, { names }) {
  const store = openStore(':memory:');
  store.prepare('INSERT INTO identity (one, secret, pubkey) VALUES (0, ?, ?)').run(SECRETS[i], SEATS[i]);
  const round = new Round(store, () => NOW, { plugins: HOSTED_RPS });
  const db = round.db;
  // a free version-40 RPS round, closed an hour ago
  const contract = { ...contractFor(SEATS, 3000n, []), gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, stakeMsat: 0n, minScore: 2, blockTicks: 600, startDeadlineTicks: 300,
    committeeTimeMs: BigInt(NOW - 3600000 - 60000), entryCloseMs: BigInt(NOW - 3600000), startTimeMs: BigInt(NOW - 3600000 + 30000), protocolVersion: TWO_ZERO_VERSION };
  const rid = roundId(contract);
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 1, ?)').run(rid, encodeRoundContract(contract), 1);
  round.recordSignerNodes(rid, SEATS);
  // A rock beats B scissors: A DELIVERED, B FAILED, both seats signed both
  [{ outcome: 'DELIVERED', score: 2 }, { outcome: 'FAILED', score: 0 }].forEach((res, p) => {
    const e = { roundId: rid, playerPubkey: PK[p], sessionPubkey: b32(0x70 + p), stakeCommitment: b32(0x72 + p), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
      joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x80 + p), stakePoint: Uint8Array.from([2, ...b32(0x90 + p)]), feePreimage: b32(0),
      stakeLockOutpoint: { txid: b32(0), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), commit: b32(0xa0 + p),
      // VERSION 40 (#4281): the entry names the identity it plays for, with that identity's consent over (round, round key)
      identityPubkey: IDK[p], identitySig: schnorr.sign(matchProofId({ roundId: rid, entryId: PK[p], identityKey: IDK[p] }), ID[p]) };
    const eid = entryId(e);
    db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(eid, rid, encodeEntryContract(e), 1 + p);
    for (let s = 0; s < N; s++) {
      const r = { roundId: rid, playerPubkey: PK[p], outcome: res.outcome, score: res.score, transcriptHash: b32(0xb0 + p), simCoreHash: contract.simCoreHash, nodePubkey: SEATS[s] };
      db.prepare('INSERT INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
        .run(rid, eid, SEATS[s], resultId(r), joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), SECRETS[s])), 2);
    }
    // the page's POST /name (consented), as index.html still posts it on a 40 round - taken at this seat only when it reached it
    if (names) {
      const rec = { roundId: rid, playerPubkey: PK[p], identityPubkey: IDK[p], name: '', atMs: BigInt(NOW - 3600000 - 30000) };
      assert.ok(round.putLobbyName({ roundId: rid, playerPubkey: PK[p], record: encodeLobbyName(rec), signature: schnorr.sign(lobbyNameId(rec), ROUND_KEY[p]),
        atMs: rec.atMs, identitySig: schnorr.sign(matchProofId({ roundId: rid, entryId: PK[p], identityKey: IDK[p] }), ID[p]) }));
    }
  });
  return { round, rid };
}

const scoreOf = (m) => (m ? `${m.score[m.identities.indexOf(toHex(IDK[0]))]}:${m.score[m.identities.indexOf(toHex(IDK[1]))]}` : null);

test('#1489 sm1-h2h-5: two seats holding the same version-40 entries and verdicts keep the same match record, name records held or not', () => {
  const x = seat(0, { names: true });     // took both POST /name
  const y = seat(1, { names: false });    // missed them (no carryNames on 40)
  assert.equal(toHex(x.rid), toHex(y.rid));
  const mx = matchOf(x.round, HOSTED_RPS, x.rid), my = matchOf(y.round, HOSTED_RPS, y.rid);
  const entryIds = y.round.entriesOf(y.rid).map((e) => (e.entry.identityPubkey ? toHex(e.entry.identityPubkey).slice(0, 8) : null));
  console.log('  FACTS sm1-h2h-5:', JSON.stringify({ identitiesInEntriesAtY: entryIds, matchAtX: scoreOf(mx), matchAtY: scoreOf(my) }));
  assert.ok(mx, 'precondition: X (holding the names) keeps a match record');
  assert.equal(scoreOf(mx), '1:0');
  assert.equal(scoreOf(my), scoreOf(mx), `seat Y holds both entries - each naming its identity in its own bytes (#4281) - and both verdicts, and keeps ${scoreOf(my)} where X keeps ${scoreOf(mx)}`);
});
