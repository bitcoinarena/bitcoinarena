// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90 collusion-nostr 1: ONE colluding seat (6 of 7) and a colluding player split the honest seats' season accounts of a round.
// The player posts ONE consented name record of his round key to honest seats 0 and 1 and to the colluder only. In verify.js carryNames the
// colluder serves that record (GET /names) to seats 0 and 1 alone: each counts 3 holders (itself + the other + the colluder) = f + 1 and
// marks it held, so it books the player's entry to his identity; seats 2-5 see only seats 0 and 1 (2 < 3), carry nothing, and book the bare
// round key. Seats 0-1 sign one account, seats 2-5 another (4 < 5); the colluder withholds its own - and the round is left out of the season (weekly
// NIP-58 board badge, leaderboard payout) for every player in it, the honest winner included. Permanent: the split never heals.
// Safe behaviour: the five honest seats sign ONE account of the settled round after their carry passes, so the honest winner's round counts.
// RULED #4420 (kanban #4176): (A) on 2.0 for rounds of version 40 - HELD at the door, READY at 2f + 1 held or f + 1 READY, BOOKED at 2f + 1 READY,
// season accounts signed after final_after; (B) on 1.9 - accepted as is. The ruling's four cases are below; a round below 40 reads as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Verifier } from '../src/verify.js';
import { seasonRounds, signedSeasonRoundsJson } from '../src/season-read.js';
import { runId } from '../src/verdict.js';
import { contractFor, b32 } from './window-fixture.js';
import { encodeRoundContract, decodeRoundContract, encodeEntryContract, roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { encodeLobbyName, lobbyNameId, lobbyNameReadyId } from '../../arena-protocol/src/lobby-name.js';
import { matchProofId } from '../../arena-protocol/src/match.js';
import { mergeSignedSeasonAccounts, seasonRoundsFromJson } from '../../arena-protocol/src/season.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED, NEXTBLOCK_GAME_ID } from './plugins/hosted.js';
import { TWO_ZERO_VERSION, DISJOINT_RULES_VERSION } from '../../arena-protocol/src/constants.js';
import { windowsOf } from '../../arena-protocol/src/window.js';

const N = 7, NEEDED = 5;
const STAKE = 100000n, FEE = 2000n, DONATION = 2000n, NET = STAKE - FEE - DONATION;
const SECRETS = Array.from({ length: N }, (_, i) => b32(0x31 + i));
const SEATS = SECRETS.map((s) => schnorr.getPublicKey(s));
const URL_OF = (i) => `http://seat${i}`;
const GRIEFER_SECRET = b32(0x51), ID_A_SECRET = b32(0x52), ID_B_SECRET = b32(0x53), HONEST_SECRET = b32(0x54);
const GRIEFER = schnorr.getPublicKey(GRIEFER_SECRET), ID_A = schnorr.getPublicKey(ID_A_SECRET), ID_B = schnorr.getPublicKey(ID_B_SECRET);
const HONEST = schnorr.getPublicKey(HONEST_SECRET);
const NOW = Date.UTC(2026, 10, 10);
let VERSION = TWO_ZERO_VERSION;

function seatStore(seat, clock) {
  const store = openStore(':memory:');
  store.prepare('INSERT INTO identity (one, secret, pubkey) VALUES (0, ?, ?)').run(SECRETS[seat], SEATS[seat]);
  const round = new Round(store, () => clock.now, { plugins: HOSTED });
  const db = round.db;
  const contract = { ...contractFor(SEATS, 3000n, ['wss://r.example']), gameId: NEXTBLOCK_GAME_ID, stakeMsat: STAKE, startTimeMs: BigInt(NOW - 3600000), censusHeight: 900001, protocolVersion: VERSION };
  const rid = roundId(contract);
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(contract), 1);
  round.recordSignerNodes(rid, SEATS);
  const players = [{ key: HONEST, outcome: 'DELIVERED', score: 500 }, { key: GRIEFER, outcome: 'FAILED', score: 200 }];
  players.forEach((p, i) => {
    const e = { roundId: rid, playerPubkey: p.key, sessionPubkey: b32(0x60 + i), stakeCommitment: b32(0x70 + i), stakeMsat: STAKE,
      feeMsat: FEE, donationMsat: DONATION, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x80 + i),
      stakePoint: Uint8Array.from([2, ...b32(0x90 + i)]), feePreimage: b32(0x11), stakeLockOutpoint: { txid: b32(0xa0 + i), outIdx: 0n },
      feeLockOutpoint: { txid: b32(0x12), outIdx: 0n }, claimKeyAttestationRef: b32(0) };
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

const answerOf = (round, rid, s, toMs = NOW) => {
  const rounds = seasonRounds(round, { games: new Set([toHex(NEXTBLOCK_GAME_ID)]), fromMs: NOW - 7 * 86400000, toMs: Math.max(NOW, toMs) + 1 });
  return seasonRoundsFromJson(signedSeasonRoundsJson(round, rounds, (d) => schnorr.sign(d, SECRETS[s])).filter((j) => j.roundId === toHex(rid)));
};

// what an honest seat's GET /names answers (server.js): the records it took at its door, and the READY marks it holds
const namesOf = (round, rid) => ({
  names: round.lobbyNames(rid).map((n) => ({ record: toHex(n.record), sig: toHex(n.signature), ...(n.identitySig ? { identitySig: toHex(n.identitySig) } : {}) })),
  ready: round.nameReadyMarks ? round.nameReadyMarks(rid).map((m) => ({ record: toHex(m.record), sig: toHex(m.signature), ...(m.identitySig ? { identitySig: toHex(m.identitySig) } : {}),
    consented: m.consented, seat: toHex(m.seat), readySig: toHex(m.readySig) })) : [],
});

// `doors`: the seats the player's page posts the record to; `colluderShows(asker)`: what the colluder (seat 6) answers that asker
async function play({ doors = [0, 1, 6], colluderShows = (asker, A) => (asker === 0 || asker === 1 ? { names: [A.wire] } : { names: [] }), passes = 2, before = null } = {}) {
  const clock = { now: NOW };
  const seats = SEATS.map((_, i) => seatStore(i, clock));
  const rid = seats[0].rid;
  const A = recordOf(rid, ID_A, ID_A_SECRET, 1000n);
  const COLLUDERS = new Set([6]);
  for (const i of doors) assert.ok(seats[i].round.putLobbyName({ roundId: rid, playerPubkey: GRIEFER, record: A.bytes, signature: A.sig, atMs: A.rec.atMs, identitySig: A.identitySig }));
  if (before) before(seats, rid, A);
  let asker = -1;
  const was = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const i = SEATS.findIndex((_, j) => String(u).startsWith(`${URL_OF(j)}/`));
    const body = i >= 0 && !COLLUDERS.has(i) ? namesOf(seats[i].round, rid) : colluderShows(asker, A, seats, rid);
    return new Response(JSON.stringify(body), { status: 200 });
  };
  try {
    for (let p = 0; p < passes; p++) for (const i of [0, 1, 2, 3, 4, 5]) {
      asker = i;
      const v = Object.create(Verifier.prototype);
      v.round = seats[i].round;
      v.peersOf = () => SEATS.map((_, j) => j).filter((j) => j !== i).map(URL_OF);
      await v.carryNames(rid);
    }
  } finally { globalThis.fetch = was; }
  // the season accounts are signed from final_after (version 40)
  clock.now = Math.max(NOW, Number(windowsOf(decodeRoundContract(new Uint8Array(seats[0].round.get(rid).contract))).finalAfterMs));
  const honest = [0, 1, 2, 3, 4, 5];
  const answers = new Map(honest.map((i) => [`seat-${i}`, answerOf(seats[i].round, seats[i].rid, i, clock.now)]));
  const booked = honest.map((i) => { const r = seasonRounds(seats[i].round, { games: new Set([toHex(NEXTBLOCK_GAME_ID)]), fromMs: NOW - 7 * 86400000, toMs: NOW })[0];
    return r.entries.find((e) => e.roundKey === toHex(GRIEFER)).player; });
  const m = mergeSignedSeasonAccounts(answers, { seatsOf: () => ({ ok: true, seats: SEATS.map(toHex), needed: NEEDED }), verify: (s, msg, k) => schnorr.verify(s, msg, k) });
  const readyAt = honest.map((i) => seats[i].round.nameReadyMarks ? seats[i].round.nameReadyMarks(rid).some((x) => toHex(x.seat) === toHex(SEATS[i])) : false);
  console.log(`  MEASURED v${VERSION}: booked ${JSON.stringify(booked.map((b) => b.slice(0, 8)))}, READY at honest seats ${JSON.stringify(readyAt)}, merged ${m.rounds.length}, excluded ${JSON.stringify(m.excluded.map((x) => x.why))}`);
  return { m, booked, readyAt, A };
}

test('q90 collusion-nostr 1: one seat serving a name record to two honest seats only must not split the honest seats\' season accounts', async () => {
  const { m, booked } = await play();
  assert.equal(new Set(booked).size, 1, `every honest seat books the player's entry to one player; booked: ${JSON.stringify(booked.map((b) => b.slice(0, 8)))}`);
  assert.equal(m.rounds.length, 1, `the settled round counts for the honest winner; excluded: ${JSON.stringify(m.excluded.map((x) => x.why))}`);
});

test('q90 collusion-nostr 1b: the honest winner\'s settled round must still count for the season (board badge, leaderboard payout)', async () => {
  const { m } = await play();
  assert.equal(m.rounds.length, 1, `the settled round counts; excluded: ${JSON.stringify(m.excluded.map((x) => x.why))}`);
});

// RULED #4434 (comment 13145, kanban #4281): #4420's READY rule is withdrawn for version 40 - its entries name their identity, and no name record is
// read for a round of 40. A record held by 5 seats is neither marked READY nor booked: the entry (naming no identity) is booked to its round key.
test('RULED #4434 (version 40): a record held by 5 seats is not read - no READY mark, the entry naming no identity is booked to its round key', async () => {
  const { m, booked, readyAt } = await play({ doors: [0, 1, 2, 3, 4], colluderShows: () => ({ names: [] }) });
  assert.deepEqual(readyAt, Array(6).fill(false));
  assert.deepEqual(booked, Array(6).fill(toHex(GRIEFER)));
  assert.equal(m.rounds.length, 1, JSON.stringify(m.excluded));
  assert.equal(m.rounds[0].entries.find((e) => e.roundKey === toHex(GRIEFER)).player, toHex(GRIEFER));
});

test('RULED #4420 (version 40): a READY mark the colluder shows to two seats only is 1 < f + 1 - not taken', async () => {
  const colluderShows = (asker, A) => (asker === 0 || asker === 1 ? { names: [A.wire], ready: [{ ...A.wire, consented: true, seat: toHex(SEATS[6]),
    readySig: toHex(schnorr.sign(lobbyNameReadyId(A.bytes, true), SECRETS[6])) }] } : { names: [] });
  const { m, booked, readyAt } = await play({ colluderShows });
  assert.deepEqual(readyAt, Array(6).fill(false));
  assert.deepEqual(booked, Array(6).fill(toHex(GRIEFER)));
  assert.equal(m.rounds.length, 1, JSON.stringify(m.excluded));
});

test('RULED #4434 (version 40): 3 honest READY marks held beforehand book nothing either', async () => {
  // seats 0, 1, 2 hold READY marks over the record from before; a round of 40 reads no name record, so they change no booking
  const before = (seats, rid, A) => { for (const i of [0, 1, 2]) seats[i].round.putNameReady({ roundId: rid, record: A.bytes, signature: A.sig, identitySig: A.identitySig,
    consented: true, seat: SEATS[i], readySig: schnorr.sign(lobbyNameReadyId(A.bytes, true), SECRETS[i]) }); };
  const { m, booked } = await play({ doors: [0, 1, 2], colluderShows: () => ({ names: [] }), before });
  assert.deepEqual(booked, Array(6).fill(toHex(GRIEFER)));
  assert.equal(m.rounds.length, 1, JSON.stringify(m.excluded));
});

test('RULED #4434 (version 40): #4420\'s signing from final_after is withdrawn - an account is signed as below 40', async () => {
  const clock = { now: NOW };
  const { round, rid } = seatStore(0, clock);
  const finalAfter = Number(windowsOf(decodeRoundContract(new Uint8Array(round.get(rid).contract))).finalAfterMs);
  clock.now = finalAfter - 1;
  const a = answerOf(round, rid, 0, clock.now);
  assert.equal(a.length, 1);
  assert.equal(a[0].sigs.length, 1);
});

test('RULED #4420 (B): below version 40 the one-step count reads as before (1.9 accepted) - the split stands', async () => {
  VERSION = DISJOINT_RULES_VERSION;
  try {
    const { booked } = await play();
    assert.equal(new Set(booked).size, 2);
  } finally { VERSION = TWO_ZERO_VERSION; }
});
