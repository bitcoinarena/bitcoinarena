// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /season (feature 1): one game's board across its rounds, from what this node holds - a result counts once
// FINAL here (the committee's threshold of verified results AND of FINAL signatures), an amount once the round's settlement
// is ACCEPTED (the lock it did not claim back, plus the share it paid), a player under its identity, not its round key.
// A real node on an in-memory store; its rows written as the doors and the settlement write them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve, identityProofDigest } from '../src/server.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { seasonRounds } from '../src/season-read.js';
import { runId } from '../src/verdict.js';
import { contractFor, b32, opts } from './window-fixture.js';
import { encodeRoundContract, encodeEntryContract, roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { encodeLobbyName } from '../../arena-protocol/src/lobby-name.js';
import { displayNameFromKey } from '../../arena-protocol/src/display-name.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { seasonRoundsToJson, seasonRoundsFromJson, seasonContractOf, seasonAccountOf } from '../../arena-protocol/src/season.js';
import { HOSTED, NEXTBLOCK_GAME_ID } from './plugins/hosted.js';

const STAKE = 100000n, FEE = 2000n, DONATION = 2000n, NET = STAKE - FEE - DONATION;
const HOUR = 3600000;
const DAY_MS = 24 * HOUR;
// THE ROUND'S COMMITTEE: two seats whose keys this test holds (gameVerifySlots 2 - a threshold of 2)
const SECRETS = [b32(0x31), b32(0x32)];
const SEATS = SECRETS.map((s) => schnorr.getPublicKey(s));
const I1 = b32(0xe1);                 // one player's identity, named by its lobby records in two rounds

/** One round written as a seat holds it; each player `{ key, outcome, score, sigs, finals, lock, record }`. */
function writeRound(round, n, players, { stakeMsat = STAKE, startMs, gameId = NEXTBLOCK_GAME_ID, settlement = null } = {}) {
  const db = round.db;
  const contract = { ...contractFor(SEATS, 3000n, ['wss://r.example']), gameId, stakeMsat, startTimeMs: BigInt(startMs), censusHeight: 900000 + n };
  const rid = roundId(contract);
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(contract), 1);
  round.recordSignerNodes(rid, SEATS);
  players.forEach((p, i) => {
    const e = { roundId: rid, playerPubkey: p.key, sessionPubkey: b32(0x60 + i), stakeCommitment: b32(0x70 + i), stakeMsat,
      feeMsat: stakeMsat ? FEE : 0n, donationMsat: stakeMsat ? DONATION : 0n, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x80 + i),
      stakePoint: Uint8Array.from([2, ...b32(0x90 + i)]), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0xa0 + i), outIdx: 0n },
      feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0) };
    const eid = entryId(e);
    db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(eid, rid, encodeEntryContract(e), 1 + i);
    // THE SEATS' SIGNED RESULTS: `sigs` of them, each verified by the door
    let run = null;
    for (let s = 0; s < (p.sigs ?? 2); s++) {
      const r = { roundId: rid, playerPubkey: p.key, outcome: p.outcome, score: p.score, transcriptHash: b32(0xb0 + i),
        simCoreHash: contract.simCoreHash, nodePubkey: SEATS[s] };
      run = runId(r);
      db.prepare('INSERT INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
        .run(rid, eid, SEATS[s], resultId(r), joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), SECRETS[s])), 2);
    }
    // AND THEIR FINAL SIGNATURES, as final_sigs keeps the ones that counted on arrival
    for (let s = 0; s < (p.finals ?? 2) && run; s++)
      db.prepare('INSERT INTO final_sigs (round_id, entry_id, run_id, signer_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
        .run(rid, eid, run, SEATS[s], new Uint8Array(1), 3);
    if (p.lock) { round.putStakeLock({ entryId: eid, roundId: rid, outpoint: { txid: b32(0xa0 + i), outIdx: 0 }, fields: { amountMsat: String(NET) }, contractId: 'c' });
      round.putStakeSeen({ entryId: eid, paidMsat: NET, atMs: 1 }); }   // the stake counted, as the door writes it once its locks are verified (kanban #3961)
    if (p.record) round.putLobbyName({ roundId: rid, playerPubkey: p.key, signature: new Uint8Array(64), identitySig: new Uint8Array(64), atMs: 5, held: 2 /* held by f + 1 seats (kanban #3054) */,
      record: encodeLobbyName({ roundId: rid, playerPubkey: p.key, identityPubkey: p.record.identity, name: p.record.name || '', atMs: 5 }) });
  });
  if (settlement) {
    round.putLockSettlement({ roundId: rid, txid: 'ab'.repeat(32), message: b32(1), signature: new Uint8Array(64), state: settlement.state, why: '' });
    round.putLockSettlementMoves({ roundId: rid, txid: 'ab'.repeat(32), claims: settlement.claims || [], payouts: 1 });
    round.putLockSettlementShares(rid, settlement.shares || []);
  }
  return toHex(rid);
}

/** The season's rounds: a paid round settled, a free one later, a paid one not settled, one too old, one of another game. */
function seed(round, nowMs) {
  const [P1, P2, P3, P4, P5] = [0x51, 0x52, 0x53, 0x54, 0x55].map(b32);
  // 1 - PAID, ACCEPTED: P1 (identity I1, "alice") delivered and was paid its lock back and 90000 of P2's; P2's lock claimed
  writeRound(round, 1, [
    { key: P1, outcome: 'DELIVERED', score: 500, lock: true, record: { identity: I1, name: 'alice' } },
    { key: P2, outcome: 'FAILED', score: 200, lock: true },
  ], { startMs: nowMs - 2 * HOUR, settlement: { state: 'ACCEPTED', claims: [`${toHex(b32(0xa1))}:0`], shares: [{ pubkey: P1, msat: 90000n }] } });
  // 2 - FREE, later: P3 is I1 again under a new round key, renamed; P4's run has one FINAL signature of two - not FINAL
  writeRound(round, 2, [
    { key: P3, outcome: 'DELIVERED', score: 300, record: { identity: I1, name: 'alice2' } },
    { key: P4, outcome: 'DELIVERED', score: 900, finals: 1 },
  ], { stakeMsat: 0n, startMs: nowMs - HOUR });
  // 3 - PAID, its settlement still SUBMITTING: nothing of it is signed as paid yet
  writeRound(round, 3, [{ key: P5, outcome: 'DELIVERED', score: 999, lock: true }],
    { startMs: nowMs - 3 * HOUR, settlement: { state: 'SUBMITTING', shares: [] } });
  // 4 - FREE, ten days ago: outside a week, inside a fortnight
  writeRound(round, 4, [{ key: P5, outcome: 'DELIVERED', score: 50 }], { stakeMsat: 0n, startMs: nowMs - 10 * 24 * HOUR });
  // 5 - another game's round in the window
  writeRound(round, 5, [{ key: P5, outcome: 'DELIVERED', score: 7000 }], { stakeMsat: 0n, startMs: nowMs - HOUR, gameId: b32(0x77) });
  return { P1, P2, P3, P4, P5 };
}

test('GET /season: FINAL results, the settlement\'s amounts, one row per identity, ordered by net', async () => {
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  try {
    const { P2, P5 } = seed(d.round, Date.now());
    const ask = async (q) => fetch(`http://127.0.0.1:${d.port}/season${q}`);
    const r = await ask('?game=nextblock');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('cache-control'), /max-age=30/);
    const j = await r.json();
    assert.deepEqual(j.game, { name: 'nextblock', ids: [toHex(NEXTBLOCK_GAME_ID)] });
    assert.equal(j.days, 7);
    assert.equal(j.toMs - j.fromMs, 7 * 24 * HOUR);
    assert.equal(j.rounds, 2, 'the settled paid round and the free one');
    assert.deepEqual(j.rows.map((x) => [x.rank, x.player, x.name, x.rounds, x.wins, x.netMsat, x.paidMsat, x.bestScore]), [
      // I1: 96000 back + 90000 of P2's against 100000 staked (a win by rank and by payout), then a free round's sole FINAL top
      [1, toHex(I1), 'alice2', 2, 2, String(NET + 90000n - STAKE), String(NET + 90000n), 500],
      [2, toHex(P2), displayNameFromKey(P2), 1, 0, String(-STAKE), '0', 200],
    ]);
    assert.ok(!j.rows.some((x) => x.player === toHex(P5)), 'an unsettled round, an old one, another game\'s: none of them');
    assert.ok(j.leftOut >= 2, 'the entry short of FINAL and the unsettled one are left out, and counted');
    assert.ok(Array.isArray(j.unchecked) && j.unchecked.length === 2);
    // the game by its id is the same season; a fortnight takes the old round in
    const byId = await (await ask(`?game=${toHex(NEXTBLOCK_GAME_ID)}&days=7`)).json();
    assert.deepEqual(byId.rows, j.rows);
    const two = await (await ask('?game=nextblock&days=14')).json();
    assert.equal(two.rounds, 3);
    assert.ok(two.rows.some((x) => x.player === toHex(P5) && x.wins === 1));
    // refused by name
    assert.equal((await ask('')).status, 400);
    assert.equal((await ask('?game=nosuchgame')).status, 404);
    for (const days of ['0', '91', '1.5', 'x']) assert.equal((await ask(`?game=nextblock&days=${days}`)).status, 400, days);
  } finally { await d.close(); }
});

test('seasonRounds: no amount for an entry until it is FINAL and settled; the payout is the lock it did not claim plus the share', () => {
  const now = Date.UTC(2026, 9, 14);
  const round = new Round(openStore(':memory:'), () => now, { plugins: HOSTED });
  const { P1, P2, P4, P5 } = seed(round, now);
  const read = seasonRounds(round, { games: new Set([toHex(NEXTBLOCK_GAME_ID)]), fromMs: now - 7 * 24 * HOUR, toMs: now });
  const flat = read.flatMap((r) => r.entries.map((e) => [e.player, e.outcome, e.score, e.payoutMsat === null ? null : String(e.payoutMsat)]));
  const of = (k) => flat.find((x) => x[0] === toHex(k));
  assert.equal(read.length, 3, 'the old round and the other game\'s are not read');
  assert.deepEqual(flat.find((x) => x[0] === toHex(I1) && x[2] === 500), [toHex(I1), 'DELIVERED', 500, String(NET + 90000n)], 'P1 under I1');
  assert.deepEqual(of(P2), [toHex(P2), 'FAILED', 200, '0']);
  assert.deepEqual(of(P4), [toHex(P4), null, null, null], 'one FINAL signature of two: no result, no amount');
  assert.deepEqual(of(P5), [toHex(P5), 'DELIVERED', 999, null], 'FINAL, and its settlement not ACCEPTED: no amount');
  assert.ok(!flat.some((x) => x[0] === toHex(P1)), 'a round key with an identity is never its own row');
  // A MARKET'S PICKS: no result read, the amount from the settlement alone; a free market is not on a season at all
  const market = seasonRounds(round, { games: new Set([toHex(NEXTBLOCK_GAME_ID)]), fromMs: now - 7 * 24 * HOUR, toMs: now, isMarket: () => true });
  assert.deepEqual(market.map((r) => r.entries.map((e) => [e.player, e.outcome, e.score, e.payoutMsat === null ? null : String(e.payoutMsat)])
    .sort()).sort((x, y) => y.length - x.length), [
    [[toHex(P2), null, null, '0'], [toHex(I1), null, null, String(NET + 90000n)]],      // in key order: 52.. before e1..
    [[toHex(P5), null, null, null]],
  ]);
});

test('GET /season-rounds: this seat\'s rounds of a season, every msat a decimal string; by name, by id, by a list of ids', async () => {
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  try {
    const { P2, P4, P5 } = seed(d.round, Date.now());
    const ask = async (q) => fetch(`http://127.0.0.1:${d.port}/season-rounds${q}`);
    const r = await ask('?game=nextblock');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('cache-control'), /max-age=30/);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    const j = await r.json();
    assert.equal(j.node, toHex(d.round.pubkey));
    assert.deepEqual(j.game, { ids: [toHex(NEXTBLOCK_GAME_ID)] });
    assert.equal(j.days, 7);
    assert.equal(j.rounds.length, 3, 'the settled round, the free one, the unsettled one: not the old one, not another game\'s');
    const flat = j.rounds.flatMap((x) => x.entries.map((e) => [e.player, e.stakeMsat, e.payoutMsat]));
    assert.ok(j.rounds.every((x) => typeof x.startMs === 'string' && /^[0-9]+$/.test(x.startMs) && x.void === false));
    assert.deepEqual(flat.find((x) => x[0] === toHex(P2)), [toHex(P2), String(STAKE), '0']);
    assert.deepEqual(flat.find((x) => x[0] === toHex(P4)), [toHex(P4), '0', null], 'no FINAL result: no amount, null not 0');
    assert.deepEqual(flat.find((x) => x[0] === toHex(P5)), [toHex(P5), String(STAKE), null]);
    // EACH ENTRY'S ROUND KEY, said to be there: the weekly board badge merges on it
    assert.equal(j.roundKeys, true);
    assert.deepEqual(j.rounds.flatMap((x) => x.entries.filter((e) => e.player === toHex(I1)).map((e) => e.roundKey)).sort(),
      [toHex(b32(0x51)), toHex(b32(0x53))], 'the identity\'s two round keys, not the identity');
    // SIGNED (kanban #1153): every round's contract, its id the round's; this seat's signature over the account of the one round whose
    // every entry is settled here (round 1) - none over the free round with an entry not FINAL, none over the one not ACCEPTED
    assert.equal(j.signed, true);
    const back = seasonRoundsFromJson(j.rounds);
    assert.ok(back.every((x) => seasonContractOf(x).ok), 'each contract checks by id');
    const signedOnes = back.filter((x) => x.sigs.length);
    assert.equal(signedOnes.length, 1);
    assert.deepEqual(signedOnes[0].sigs.map((s) => s.node), [toHex(d.round.pubkey)]);
    const acc = seasonAccountOf(signedOnes[0], seasonContractOf(signedOnes[0]).body);
    assert.equal(schnorr.verify(Buffer.from(signedOnes[0].sigs[0].sig, 'hex'), acc.id, d.round.pubkey), true, 'its signature verifies over the account');
    // the id, and the list of ids a network season asks with, are the same rounds; a list is not taken as a name on /season
    assert.deepEqual((await (await ask(`?game=${toHex(NEXTBLOCK_GAME_ID)}`)).json()).rounds, j.rounds);
    const two = await (await ask(`?game=${toHex(NEXTBLOCK_GAME_ID)},${toHex(b32(0x77))}&days=7`)).json();
    assert.equal(two.rounds.length, 4, 'the other game\'s round too, asked by its id');
    assert.equal((await fetch(`http://127.0.0.1:${d.port}/season?game=${toHex(NEXTBLOCK_GAME_ID)},${toHex(b32(0x77))}`)).status, 404);
    assert.equal((await ask('')).status, 400);
    assert.equal((await ask('?game=nosuchgame')).status, 404);
    assert.equal((await ask('?game=nextblock&days=91')).status, 400);
  } finally { await d.close(); }
});

test('GET /season?scope=network: the other seats\' rounds merged, a round counted only when 3 seats agree on it byte for byte', async () => {
  // SEVEN OTHER SEATS, answered by a fetcher the test holds: A, B and C hold this seat's rounds and one more it does not
  // (B with round 1's amounts altered - one dissent against three); C and D a forged round, which F (answering under this
  // seat's own key) and G (under A's key, at a second address) hand in too - two seats' word, not four; E never answers.
  // kanban #2982: A proves its key (GET /identity?nonce=, signed with it); G names A's key but signs nothing - an unproven claim of a
  // key another address proves adds no voice.
  const key = (n) => toHex(schnorr.getPublicKey(b32(n)));
  const base = (x) => `http://127.0.0.1:9/seat-${x}`;
  const peers = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(base);
  const X = toHex(b32(0x5a)), F = toHex(b32(0x5f));
  const answers = new Map();
  const asked = [];
  const seasonFetch = async (u) => {
    const proof = /^(.*)\/identity\?nonce=([0-9a-f]{64})$/.exec(u);
    if (proof && proof[1] === base('a')) {
      return new Response(JSON.stringify({ node: key(0xa1), nonce: proof[2], sig: toHex(schnorr.sign(identityProofDigest(fromHex(proof[2])), b32(0xa1))) }), { status: 200 });
    }
    if (proof) return new Response('no', { status: 404 });
    asked.push(u);
    const at = peers.find((p) => u.startsWith(`${p}/`));
    const a = answers.get(at);
    if (!a) throw new Error('no answer');
    return new Response(JSON.stringify(a), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, peers, seasonFetch, ...opts });
  try {
    const now = Date.now();
    seed(d.round, now);
    const game = toHex(NEXTBLOCK_GAME_ID);
    const mine = await (await fetch(`http://127.0.0.1:${d.port}/season-rounds?game=nextblock`)).json();
    // kanban #2355: another seat hands on its copies with its own signature or none, never this seat's (a seat that does is not read)
    mine.rounds = mine.rounds.map((r) => ({ ...r, sigs: [] }));
    const local = await (await fetch(`http://127.0.0.1:${d.port}/season?game=nextblock`)).json();
    const extra = { roundId: 'ee'.repeat(32), gameId: game, startMs: String(now - HOUR), void: false,
      entries: [{ player: X, name: 'bob', stakeMsat: '0', payoutMsat: '0', outcome: 'DELIVERED', score: 42 }] };
    const forged = { roundId: 'ff'.repeat(32), gameId: game, startMs: String(now - HOUR), void: false,
      entries: [{ player: F, name: 'mallory', stakeMsat: '1000', payoutMsat: '1000000000', outcome: 'DELIVERED', score: 9999 }] };
    const altered = mine.rounds.map((r) => (r.entries.some((e) => e.payoutMsat !== null && e.payoutMsat !== '0')
      ? { ...r, entries: r.entries.map((e) => ({ ...e, payoutMsat: e.payoutMsat === null ? null : String(BigInt(e.payoutMsat) + 1n) })) } : r));
    assert.notDeepEqual(altered, mine.rounds, 'B\'s copy of round 1 differs');
    const of = (n, rounds) => ({ node: key(n), rounds });
    answers.set(base('a'), of(0xa1, [...mine.rounds, extra]));
    answers.set(base('b'), of(0xa2, [extra, ...altered]));
    answers.set(base('c'), of(0xa3, [forged, ...mine.rounds, extra]));
    answers.set(base('d'), of(0xa4, [forged]));
    answers.set(base('f'), { node: toHex(d.round.pubkey), rounds: [forged] });
    answers.set(base('g'), of(0xa1, [forged]));

    const r = await fetch(`http://127.0.0.1:${d.port}/season?game=nextblock&scope=network`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    const j = await r.json();
    assert.equal(j.scope, 'network');
    assert.equal(j.agree, 3);
    assert.deepEqual(j.seats, { asked: 7, answered: 4 }, 'E silent, F this seat itself, G A\'s second address');
    // kanban #2273: the first page of each (one page here: no answer hands on `next`)
    // kanban #3570: every seat is asked once per game set over the longest window (90 days); the week asked for is a filter of that account
    assert.ok(asked.every((u) => u.endsWith(`/season-rounds?game=${game}&days=90&page=1&after=`)), 'every seat asked for the same ids, over 90 days');
    assert.equal(j.rounds, local.rounds + 1, 'this seat\'s two rounds, round 1 over B\'s dissent, and the one only A, B and C hold');
    const unranked = (rows) => rows.map(({ rank, ...x }) => x);
    assert.deepEqual(j.rows.map((x) => x.rank), [1, 2, 3]);
    assert.deepEqual(unranked(j.rows.filter((x) => x.player !== X)), unranked(local.rows), 'this seat\'s rows, unchanged but for their places');
    assert.deepEqual(j.rows.filter((x) => x.player === X).map((x) => [x.name, x.rounds, x.wins, x.netMsat, x.bestScore]), [['bob', 1, 1, '0', 42]]);
    assert.ok(!j.rows.some((x) => x.player === F), 'a round two seats hand in is no row, however many addresses they answer at');
    assert.ok(j.leftOut > local.leftOut, 'the forged round is left out, and counted');
    assert.equal(j.unchecked.length, local.unchecked.length + 1);
    // kept 30 s: a second ask asks no seat again
    const n = asked.length;
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${d.port}/season?game=nextblock&scope=network`)).json(), j);
    assert.equal(asked.length, n);
    // without the scope, the seat's own board as ever; an unknown scope refused by name
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${d.port}/season?game=nextblock`)).json(), local);
    assert.equal((await fetch(`http://127.0.0.1:${d.port}/season?game=nextblock&scope=galaxy`)).status, 400);
  } finally { await d.close(); }
});

// THE WEEKLY BOARD BADGE READS THE NETWORK, SIGNED (kanban #1153): a node with badges on, one free round of the last closed week with
// three identities in it, and three other seats that hand in byte-identical UNSIGNED accounts of it. Before, three that agreed (this
// one and two) awarded the podium. Now an account counts only when the threshold of the round's own draw signed it: no podium.
test('a real node: byte-identical unsigned accounts from six seats award no weekly top-3 badge', async () => {
  const { lastClosedWeek } = await import('../../arena-protocol/src/badges.js');
  const { BOARD_GRACE_MS, BOARD_NETWORK_GRACE_MS } = await import('../src/nostr-badges.js');
  const key = (n) => toHex(schnorr.getPublicKey(b32(n)));
  const base = (x) => `http://127.0.0.1:9/seat-${x}`;
  const peers = ['a', 'b', 'c', 'd', 'e'].map(base);
  const game = toHex(NEXTBLOCK_GAME_ID);
  const answers = new Map();
  const asked = [];
  const seasonFetch = async (u) => {
    asked.push(u);
    const at = peers.find((p) => u.startsWith(`${p}/`));
    const a = answers.get(at);
    if (!a) throw new Error('no answer');
    const body = u.includes(`game=${game}&`) ? a : { ...a, rounds: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  // THE STORE WRITTEN BEFORE THE NODE STARTS, and the seats' answers made from it: the book reads the week on its first tick
  const store = openStore(':memory:');
  const pre = new Round(store, () => Date.now(), { plugins: HOSTED });
  const week = lastClosedWeek(Date.now() - BOARD_GRACE_MS - BOARD_NETWORK_GRACE_MS);
  const ids = [0xc1, 0xc2, 0xc3].map((n) => schnorr.getPublicKey(b32(n)));
  writeRound(pre, 1, ids.map((identity, i) => ({ key: b32(0x51 + i), outcome: 'DELIVERED', score: 300 - 100 * i, record: { identity, name: `p${i}` } })),
    { stakeMsat: 0n, startMs: week.fromMs + DAY_MS });
  const held = seasonRoundsToJson(seasonRounds(pre, { games: new Set([game]), fromMs: week.fromMs, toMs: week.toMs }));
  assert.equal(held.length, 1);
  assert.equal(held[0].entries.length, 3);
  // FIVE OTHER SEATS, each naming a node of its own, every one handing in the same unsigned account: six byte-identical accounts
  for (const [i, x] of ['a', 'b', 'c', 'd', 'e'].entries()) answers.set(base(x), { node: key(0xa1 + i), roundKeys: true, rounds: held });
  const d = await serve(store, { plugins: HOSTED, port: 0, peers, seasonFetch, ...opts, nostrBadgesOn: true, nostrBadgesTickMs: 100 });
  try {
    const mine = await (await fetch(`http://127.0.0.1:${d.port}/season-rounds?game=${game}&days=14`)).json();
    assert.deepEqual(mine.rounds.map(({ contract, sigs, ...r }) => r), held, 'what the seats hand in is what this node holds');
    assert.equal(mine.signed, true);
    assert.equal(mine.rounds[0].sigs.length, 1, 'this node signs its own settled account, once');
    const of = async (p) => (await (await fetch(`http://127.0.0.1:${d.port}/badges?player=${toHex(p)}`)).json()).awards;
    for (let i = 0; i < 100 && asked.filter((u) => u.includes(`game=${game}&`)).length < 5; i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 300));
    const places = await Promise.all(ids.map(async (p) => (await of(p)).map((a) => [a.d, a.scope, a.evidence])));
    assert.deepEqual(places, [[], [], []], 'six identical unsigned accounts are no signed round: no podium');
    // EVERY SEAT ASKED FOR WHOLE DAYS BACK FROM ITS CLOCK, reaching past the week's start
    const nb = asked.filter((u) => u.includes(`game=${game}&`));
    assert.ok(nb.length >= 5);
    for (const u of nb) {
      const days = Number(/days=(\d+)&page=1&after=$/.exec(u)[1]);   // kanban #2273: the paged ask
      assert.ok(days * DAY_MS > Date.now() - week.fromMs && days <= 90, u);
    }
    // ONCE: later ticks ask nobody again for that week
    const n = asked.length;
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(asked.length, n);
    for (const p of [b32(0x51), b32(0x52)]) assert.deepEqual(await of(p), [], 'a round key holds no place');
  } finally { await d.close(); }
});

// kanban #2859 (testnet4 seat 7, 2026-11-15: storedSeasonGames read every joined round's contract again every 60 s, ~1 s): the stored
// game set reads on from the last entry seen - the same answers, a new game's round counted, an old one not read again
test('the games this store holds rounds of are read on from the last entry: a new game counts, the old rounds are not read again', async () => {
  const db = openStore(':memory:');
  const prepare = db.prepare.bind(db);
  let read = 0;   // rows the stored-games reads handed back
  db.prepare = (sql) => {
    const st = prepare(sql);
    // the stored-games read: before #2859 every joined round (rounds r WHERE EXISTS an entry), now the entries after the last seen
    if (!/^SELECT r\.contract FROM rounds r WHERE EXISTS|^SELECT e\.rowid AS rowid/.test(sql)) return st;
    return { all: (...a) => { const r = st.all(...a); read += r.length; return r; },
      *iterate(...a) { for (const r of st.iterate(...a)) { read += 1; yield r; } }, get: (...a) => st.get(...a), run: (...a) => st.run(...a) };
  };
  const realNow = Date.now;
  let skew = 0;
  Date.now = () => realNow() + skew;
  const d = await serve(db, { plugins: HOSTED, port: 0, ...opts });
  try {
    seed(d.round, realNow());
    const rounds = async (gid) => (await (await fetch(`http://127.0.0.1:${d.port}/season-rounds?game=${toHex(gid)}`)).json()).rounds.length;
    assert.equal(await rounds(b32(0x77)), 1);
    assert.equal(await rounds(b32(0x78)), 0, 'no round of that game held');
    const first = read;
    assert.ok(first >= 5, 'the first look reads every joined round');
    writeRound(d.round, 6, [{ key: b32(0x56), outcome: 'DELIVERED', score: 1 }], { stakeMsat: 0n, startMs: realNow() - HOUR, gameId: b32(0x78) });
    skew = 61000;
    assert.equal(await rounds(b32(0x78)), 1, 'the new game counted after the keep');
    assert.equal(read - first, 1, 'only the new entry read, not every joined round again');
    assert.equal(await rounds(b32(0x77)), 1, 'the old game still counted');
  } finally { Date.now = realNow; await d.close(); }
});

// kanban #2875 (the owner 2026-11-16): a player whose paid rounds went VOID or were refunded is in no season row, and the feedback bounty read him
// as "never played". Beside the account, unsigned: `entered`, everyone with a locked entry in a paid round of the window, whatever it came to
test('#2875 GET /season and ?scope=network carry `entered`: a locked entry in a paid round of any outcome; a free or lockless one is not', async () => {
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, peers: [], ...opts });
  try {
    const now = Date.now();
    const { P2, P3, P4, P5 } = seed(d.round, now);
    const P6 = b32(0x56), P7 = b32(0x57), P8 = b32(0x58);
    // 6 - PAID, it went VOID (no result, no settlement): P6's lock was refunded; P7 posted an entry with no lock
    writeRound(d.round, 6, [{ key: P6, outcome: 'FAILED', score: 0, sigs: 0, lock: true }, { key: P7, outcome: 'FAILED', score: 0, sigs: 0 }],
      { startMs: now - 4 * HOUR });
    // 7 - PAID but ten days ago: outside the week
    writeRound(d.round, 7, [{ key: P8, outcome: 'DELIVERED', score: 1, lock: true }], { startMs: now - 10 * DAY_MS });
    const own = await (await fetch(`http://127.0.0.1:${d.port}/season?game=nextblock`)).json();
    const net = await (await fetch(`http://127.0.0.1:${d.port}/season?game=nextblock&scope=network`)).json();
    console.log('  FACTS #2875 entered:', JSON.stringify({ own: own.entered, net: net.entered, rows: own.rows.length }));
    const want = [toHex(I1), toHex(P2), toHex(P5), toHex(P6)].sort();
    assert.deepEqual(own.entered, want);
    assert.deepEqual(net.entered, want);
    for (const k of [P3, P4, P7, P8]) assert.ok(!own.entered.includes(toHex(k)), toHex(k));
    assert.ok(!own.rows.some((x) => x.player === toHex(P6)), 'the VOID round is still in no row');
  } finally { await d.close(); }
});
