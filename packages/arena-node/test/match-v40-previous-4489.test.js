// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4489 - wf1489 sm1-h2h-1208-1 (state audit, area h2h, rc2 3d60291f0): #4468 BYPASS - ON THE SECOND VERSION-40 ROUND OF A MATCH THE SEATS KEEP DIFFERENT
// MATCH RECORDS AGAIN.
// Machine SM-H2H-M (match.js matchAt, match_records kept once per round, INSERT OR IGNORE). #4468 names a v40 side by entry.identityPubkey, so the
// FIRST round's record is now the same at every seat. But "the round before in the match" is still looked up only through h2h_identities
// (roundsOfIdentity) and lobby_names (roundsOfConsentedIdentity) - the very rows a seat that missed POST /name does not hold on 40 (no carryNames,
// #4281). Seat X (names held) keeps round 2 as "A 2 : 0 B, previous = round 1"; seat Y (same entries, same verdicts) keeps "1 : 0, previous null".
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
  const rids = [];
  // two free version-40 RPS rounds of the same two players, 40 s apart (one match, MATCH_CONTINUE_MS 60 s); A wins both
  for (const [k, closeMs] of [[0, NOW - 3600000 - 40000], [1, NOW - 3600000]].map(([k, c]) => [k, c])) {
    const contract = { ...contractFor(SEATS, 3000n, []), gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, stakeMsat: 0n, minScore: 2, blockTicks: 600, startDeadlineTicks: 300,
      committeeTimeMs: BigInt(closeMs - 60000), entryCloseMs: BigInt(closeMs), startTimeMs: BigInt(closeMs + 30000), protocolVersion: TWO_ZERO_VERSION };
    const rid = roundId(contract); rids.push(rid);
    db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 1, ?)').run(rid, encodeRoundContract(contract), 1);
    round.recordSignerNodes(rid, SEATS);
    [{ outcome: 'DELIVERED', score: 2 }, { outcome: 'FAILED', score: 0 }].forEach((res, p) => {
      const rk = b32(0x61 + 2 * k + p), pk = schnorr.getPublicKey(rk);   // a fresh round key per round, the same identity
      const e = { roundId: rid, playerPubkey: pk, sessionPubkey: b32(0x70 + p), stakeCommitment: b32(0x72 + p), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
        joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x80 + p), stakePoint: Uint8Array.from([2, ...b32(0x90 + p)]), feePreimage: b32(0),
        stakeLockOutpoint: { txid: b32(0), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), commit: b32(0xa0 + p),
        identityPubkey: IDK[p], identitySig: schnorr.sign(matchProofId({ roundId: rid, entryId: pk, identityKey: IDK[p] }), ID[p]) };
      const eid = entryId(e);
      db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(eid, rid, encodeEntryContract(e), 1 + p + 2 * k);
      round.noteEntryIdentity(eid, e);   // kanban #4489: as Round's entry doors do beside the insert (join, importEntry)
      for (let s = 0; s < N; s++) {
        const r = { roundId: rid, playerPubkey: pk, outcome: res.outcome, score: res.score, transcriptHash: b32(0xb0 + p), simCoreHash: contract.simCoreHash, nodePubkey: SEATS[s] };
        db.prepare('INSERT INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
          .run(rid, eid, SEATS[s], resultId(r), joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), SECRETS[s])), 2);
      }
      if (names) {
        const rec = { roundId: rid, playerPubkey: pk, identityPubkey: IDK[p], name: '', atMs: BigInt(closeMs - 30000) };
        assert.ok(round.putLobbyName({ roundId: rid, playerPubkey: pk, record: encodeLobbyName(rec), signature: schnorr.sign(lobbyNameId(rec), rk),
          atMs: rec.atMs, identitySig: schnorr.sign(matchProofId({ roundId: rid, entryId: pk, identityKey: IDK[p] }), ID[p]) }));
      }
    });
  }
  return { round, rids };
}

const scoreOf = (m) => (m ? `${m.score[m.identities.indexOf(toHex(IDK[0]))]}:${m.score[m.identities.indexOf(toHex(IDK[1]))]}` : null);

test('#1489 sm1-h2h-1208-1: the SECOND version-40 round of a match keeps the same match record at a seat that missed POST /name (#4468 bypass)', () => {
  const x = seat(0, { names: true });     // took every POST /name
  const y = seat(1, { names: false });    // missed them (no carryNames on 40, #4281)
  assert.equal(toHex(x.rids[1]), toHex(y.rids[1]));
  const x1 = matchOf(x.round, HOSTED_RPS, x.rids[0]), y1 = matchOf(y.round, HOSTED_RPS, y.rids[0]);
  const x2 = matchOf(x.round, HOSTED_RPS, x.rids[1]), y2 = matchOf(y.round, HOSTED_RPS, y.rids[1]);
  console.log('  FACTS sm1-h2h-1208-1:', JSON.stringify({ round1: { X: scoreOf(x1), Y: scoreOf(y1) }, round2: { X: scoreOf(x2), Y: scoreOf(y2),
    prevX: x2 && x2.previousRound ? x2.previousRound.slice(0, 12) : null, prevY: y2 && y2.previousRound ? y2.previousRound.slice(0, 12) : null } }));
  assert.equal(scoreOf(y1), scoreOf(x1), 'round 1 (fixed by #4468)');
  assert.equal(scoreOf(x2), '2:0', 'precondition: X continues the match');
  assert.equal(scoreOf(y2), scoreOf(x2), `round 2: seat Y keeps ${scoreOf(y2)} (previous ${y2 && y2.previousRound}) where X keeps ${scoreOf(x2)} - two signed match records for one round`);
  assert.equal(y2.previousRound, x2.previousRound);
});
