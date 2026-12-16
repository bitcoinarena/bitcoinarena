// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q92 collusion h2h #2: TWO COLLUDING SEATS AND THE PLAYER PICK, AFTER THE RESULT, WHICH IDENTITY THE PLAYER'S ROUND IS BOOKED TO.
//
// The #1263 / #1401 rule: the identity a round is booked to (season board, badges, the reserves' leaderboard payout) is fixed at the entry
// close, so a player cannot book only the rounds he won. #3054 then let a seat carry a name record it missed when f + 1 seats serve it
// (verify.js carryNames, need = max(2, floor(peers / 3) + 1) = 3 of 7), and #3345 made every seat take the NEWEST record so held.
// f + 1 counts on at most f = 2 byzantine seats - but the player himself is a third party that can put a record at an honest seat:
//  - before the close the player posts record Z (a throwaway identity, consented, atMs 1000) to honest seats 1-4, and record A (his
//    leaderboard identity, consented, NEWER atMs 1500) to honest seat 0 only. Every door takes it (one record each, before the close).
//  - the result is known before the seats carry names: in a head-to-head round carryNames runs inside carryReveals at the decide, after
//    both moves are public to the seats (the colluding seats hold the honest player's reveal the moment it is posted); in a replayed round,
//    after the runs.
//  - WON: the two colluding seats serve record A with its consent. A is held by seat 0 + 2 = 3 = need and is newer: every honest seat
//    carries A with consent (held 2). The win is booked to identity A at all five honest seats - one consistent account, no split (#4176).
//  - LOST: they serve Z. A is held by seat 0 alone (1 < 3); Z by 4 + 2: every honest seat (seat 0 too, replace) books the loss to Z.
// So two seats of seven plus the player book every win to the leaderboard identity and every loss elsewhere - the #1263 attack.
//
// SAFE BEHAVIOUR: what two colluding seats serve after the result does not change which identity the honest seats book the round to.
//
// 2.0 (kanban #4281, RULED #4434 comment 13145): on a round of version 40 the entry names the identity it plays for, with that identity's consent, in
// its own bytes; no name record is read. The entry names A: every honest seat books A whatever is served on /names, win or loss; an entry naming no
// identity is booked to its round key; an identity whose consent is over another round key is refused at the door; below 40 nothing changed (1.9's (d)).
import { test } from 'node:test';
import { ed25519 } from '@noble/curves/ed25519.js';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Verifier } from '../src/verify.js';
import { seasonRounds, signedSeasonRoundsJson } from '../src/season-read.js';
import { runId } from '../src/verdict.js';
import { contractFor, b32 } from './window-fixture.js';
import { encodeRoundContract, encodeEntryContract, roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { encodeLobbyName, lobbyNameId } from '../../arena-protocol/src/lobby-name.js';
import { matchProofId } from '../../arena-protocol/src/match.js';
import { mergeSignedSeasonAccounts, seasonRoundsFromJson } from '../../arena-protocol/src/season.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED, NEXTBLOCK_GAME_ID } from './plugins/hosted.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { entryProofDigest } from '../../arena-protocol/src/entry-proof.js';

const N = 7, NEEDED = 5;
const STAKE = 100000n, FEE = 2000n, DONATION = 2000n, NET = STAKE - FEE - DONATION;
const SECRETS = Array.from({ length: N }, (_, i) => b32(0x31 + i));
const SEATS = SECRETS.map((s) => schnorr.getPublicKey(s));
const URL_OF = (i) => `http://seat${i}`;
const GRIEFER_SECRET = b32(0x51), ID_A_SECRET = b32(0x52), ID_B_SECRET = b32(0x53), HONEST_SECRET = b32(0x54); // ID_B: the throwaway identity Z
const GRIEFER = schnorr.getPublicKey(GRIEFER_SECRET), ID_A = schnorr.getPublicKey(ID_A_SECRET), ID_B = schnorr.getPublicKey(ID_B_SECRET);
const HONEST = schnorr.getPublicKey(HONEST_SECRET);
const NOW = Date.UTC(2026, 10, 10);

function seatStore(seat, version = TWO_ZERO_VERSION, named = true) {
  const store = openStore(':memory:');
  store.prepare('INSERT INTO identity (one, secret, pubkey) VALUES (0, ?, ?)').run(SECRETS[seat], SEATS[seat]);
  const round = new Round(store, () => NOW, { plugins: HOSTED });
  const db = round.db;
  const contract = { ...contractFor(SEATS, 3000n, ['wss://r.example']), gameId: NEXTBLOCK_GAME_ID, stakeMsat: STAKE, startTimeMs: BigInt(NOW - 3600000), censusHeight: 900001, protocolVersion: version };
  const rid = roundId(contract);
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(contract), 1);
  round.recordSignerNodes(rid, SEATS);
  const players = [{ key: HONEST, outcome: 'DELIVERED', score: 500 }, { key: GRIEFER, outcome: 'FAILED', score: 200 }];
  players.forEach((p, i) => {
    const e = { roundId: rid, playerPubkey: p.key, sessionPubkey: b32(0x60 + i), stakeCommitment: b32(0x70 + i), stakeMsat: STAKE,
      feeMsat: FEE, donationMsat: DONATION, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x80 + i),
      stakePoint: Uint8Array.from([2, ...b32(0x90 + i)]), feePreimage: b32(0x11), stakeLockOutpoint: { txid: b32(0xa0 + i), outIdx: 0n },
      feeLockOutpoint: { txid: b32(0x12), outIdx: 0n }, claimKeyAttestationRef: b32(0),
      // 2.0: the griefer's entry names identity A with A's consent over (round, round key); the honest player's names none
      ...(named && p.key === GRIEFER ? { identityPubkey: ID_A, identitySig: schnorr.sign(matchProofId({ roundId: rid, entryId: GRIEFER, identityKey: ID_A }), ID_A_SECRET) } : {}) };
    const eid = entryId(e);
    db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(eid, rid, encodeEntryContract(e), 1 + i);
    let run = null;
    for (let s = 0; s < N; s++) {
      const r = { roundId: rid, playerPubkey: p.key, outcome: p.outcome, score: p.score, transcriptHash: b32(0xb0 + i), simCoreHash: contract.simCoreHash, nodePubkey: SEATS[s] };
      run = runId(r);
      db.prepare('INSERT INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
        .run(rid, eid, SEATS[s], resultId(r), joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), SECRETS[s])), 2);
    }
    for (let s = 0; s < N; s++)
      db.prepare('INSERT INTO final_sigs (round_id, entry_id, run_id, signer_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)').run(rid, eid, run, SEATS[s], new Uint8Array(1), 3);
    round.putStakeLock({ entryId: eid, roundId: rid, outpoint: { txid: b32(0xa0 + i), outIdx: 0 }, fields: { amountMsat: String(NET) }, contractId: 'c' });
    round.putStakeSeen({ entryId: eid, paidMsat: NET, atMs: 1 });   // the stake counted, as the door writes it once its locks are verified (kanban #3961)
  });
  round.putLockSettlement({ roundId: rid, txid: 'ab'.repeat(32), message: b32(1), signature: new Uint8Array(64), state: 'ACCEPTED', why: '' });
  round.putLockSettlementMoves({ roundId: rid, txid: 'ab'.repeat(32), claims: [`${toHex(b32(0xa1))}:0`], payouts: 1 });
  round.putLockSettlementShares(rid, [{ pubkey: HONEST, msat: 90000n }]);
  return { round, rid };
}

// the griefer's two records, each signed by his round key and consented by its own identity, as POST /name takes them inside the join grace
function recordOf(rid, idKey, idSecret, atMs) {
  const rec = { roundId: rid, playerPubkey: GRIEFER, identityPubkey: idKey, name: '', atMs };
  const bytes = encodeLobbyName(rec);
  const sig = schnorr.sign(lobbyNameId(rec), GRIEFER_SECRET);
  const identitySig = schnorr.sign(matchProofId({ roundId: rid, entryId: GRIEFER, identityKey: idKey }), idSecret);
  return { rec, bytes, sig, identitySig, wire: { record: toHex(bytes), sig: toHex(sig), identitySig: toHex(identitySig) } };
}

const answerOf = (round, rid, s) => {
  const rounds = seasonRounds(round, { games: new Set([toHex(NEXTBLOCK_GAME_ID)]), fromMs: NOW - 7 * 86400000, toMs: NOW });
  return seasonRoundsFromJson(signedSeasonRoundsJson(round, rounds, (d) => schnorr.sign(d, SECRETS[s])).filter((j) => j.roundId === toHex(rid)));
};

const HONEST_SEATS = [0, 1, 2, 3, 4], COLLUDERS = [5, 6];

async function play(won, version = TWO_ZERO_VERSION) {
  const seats = SEATS.map((_, i) => seatStore(i, version, version >= TWO_ZERO_VERSION));
  const rid = seats[0].rid;
  const Z = recordOf(rid, ID_B, ID_B_SECRET, 1000n), A = recordOf(rid, ID_A, ID_A_SECRET, 1500n);
  // the doors, before the close: A at honest seat 0 only, Z at honest seats 1-4; the colluding seats hold whichever they will serve
  const heldBy = seats.map((_, i) => (i === 0 ? A : COLLUDERS.includes(i) ? (won ? A : Z) : Z));
  seats.forEach((s, i) => assert.ok(s.round.putLobbyName({ roundId: rid, playerPubkey: GRIEFER, record: heldBy[i].bytes, signature: heldBy[i].sig,
    atMs: heldBy[i].rec.atMs, identitySig: heldBy[i].identitySig })));
  const was = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const i = SEATS.findIndex((_, j) => String(u).startsWith(`${URL_OF(j)}/`));
    return new Response(JSON.stringify({ names: i >= 0 ? [heldBy[i].wire] : [] }), { status: 200 });
  };
  try {
    for (const i of HONEST_SEATS) {
      const v = Object.create(Verifier.prototype);
      v.round = seats[i].round;
      v.peersOf = () => SEATS.map((_, j) => j).filter((j) => j !== i).map(URL_OF);
      await v.carryNames(rid);
    }
  } finally { globalThis.fetch = was; }
  const booked = HONEST_SEATS.map((i) => { const s = seats[i]; const r = seasonRounds(s.round, { games: new Set([toHex(NEXTBLOCK_GAME_ID)]), fromMs: NOW - 7 * 86400000, toMs: NOW })[0];
    return r.entries.find((e) => e.roundKey === toHex(GRIEFER)).player; });
  const answers = new Map(seats.map((s, i) => [`seat-${i}`, answerOf(s.round, s.rid, i)]));
  const m = mergeSignedSeasonAccounts(answers, { seatsOf: () => ({ ok: true, seats: SEATS.map(toHex), needed: NEEDED }), verify: (s, msg, k) => schnorr.verify(s, msg, k) });
  const merged = m.rounds.length ? m.rounds[0].entries.find((e) => e.roundKey === toHex(GRIEFER)).player : null;
  const honest = HONEST_SEATS.map((i) => { const s = seats[i]; const r = seasonRounds(s.round, { games: new Set([toHex(NEXTBLOCK_GAME_ID)]), fromMs: NOW - 7 * 86400000, toMs: NOW })[0];
    return r.entries.find((e) => e.roundKey === toHex(HONEST)).player; });
  return { booked, merged, honest };
}

test('q92-2 (2.0): on a round of version 40 the entry names the identity - what two colluding seats serve after the result changes nothing', async () => {
  const win = await play(true), loss = await play(false);
  assert.equal(new Set(win.booked).size, 1, `precondition: honest seats agree (won): ${JSON.stringify(win.booked.map((b) => b.slice(0, 8)))}`);
  assert.equal(new Set(loss.booked).size, 1, `precondition: honest seats agree (lost): ${JSON.stringify(loss.booked.map((b) => b.slice(0, 8)))}`);
  assert.equal(win.booked[0], loss.booked[0],
    `the honest seats book the round to identity ${win.booked[0].slice(0, 8)} when the colluding seats serve record A (won) and to ${loss.booked[0].slice(0, 8)} when they serve Z (lost); `
    + `merged season account: ${String(win.merged).slice(0, 8)} vs ${String(loss.merged).slice(0, 8)} (identity A = ${toHex(ID_A).slice(0, 8)}) - every win to the leaderboard identity, every loss elsewhere`);
  assert.equal(win.booked[0], toHex(ID_A), 'the round is booked to the identity the entry named');
  assert.equal(win.merged, toHex(ID_A), 'and the merged season account carries it');
  assert.equal(loss.merged, toHex(ID_A));
  for (const h of [...win.honest, ...loss.honest]) assert.equal(h, toHex(HONEST), 'an entry naming no identity is booked to its round key');
});

// an entry of a fresh session key at a seat's door (Round.enter), its entry proof made; answers the refusal or 'taken'
function door(version, over) {
  const { round, rid } = seatStore(0, version, false);
  const session = ed25519.utils.randomSecretKey();
  const key = schnorr.getPublicKey(b32(0x5f));
  const e = { roundId: rid, playerPubkey: key, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: STAKE, feeMsat: FEE,
    donationMsat: DONATION, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0),
    stakeLockOutpoint: { txid: b32(0), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), ...over(rid, key) };
  try { round.enter(e, { proof: ed25519.sign(entryProofDigest(entryId(e)), session) }); return 'taken'; } catch (x) { return x.message; }
}
const consent = (rid, roundKey) => schnorr.sign(matchProofId({ roundId: rid, entryId: roundKey, identityKey: ID_A }), ID_A_SECRET);

test('q92-2 (2.0): the door refuses an identity whose consent is over another round key, and any identity below version 40', () => {
  const other = schnorr.getPublicKey(b32(0x5e));
  const wrong = door(TWO_ZERO_VERSION, (rid) => ({ identityPubkey: ID_A, identitySig: consent(rid, other) }));
  assert.match(wrong, /identity whose consent does not verify/, wrong);
  const right = door(TWO_ZERO_VERSION, (rid, key) => ({ identityPubkey: ID_A, identitySig: consent(rid, key) }));
  assert.doesNotMatch(right, /identity/, `a consent over this round and this round key is not what refuses it: ${right}`);
  const old = door(TWO_ZERO_VERSION - 1, (rid, key) => ({ identityPubkey: ID_A, identitySig: consent(rid, key) }));
  assert.match(old, /names the identity it plays for/, old);
});

test('q92-2 (2.0): below version 40 the name records are carried as before (1.9, ruling (d))', async () => {
  const win = await play(true, TWO_ZERO_VERSION - 1);
  assert.equal(win.booked[0], toHex(ID_A), 'the newest record f + 1 seats serve is carried, as on 1.9');
});
