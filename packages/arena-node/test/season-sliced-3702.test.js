// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3702 (measured 2026-12-02 after the roll): the season read behind GET /season-rounds and the season boards (the store, every
// round's results verified, every account signed) held a seat's loop 5-7 s at a time, so GET /games and /roles waited up to 7.5 s behind
// it. The read now goes in slices (season-read.js seasonRoundsSliced / signedSeasonRoundsJsonSliced): the loop is never held 200 ms by it,
// and what comes out is the whole read's. Measured here by the rounds read between two turns of the loop, and by a probe timer: a busy seat's store made slow (each round's
// committee read takes 4 ms), asked through the door; and, with ARENA_SEAT_DB_COPY set, on a copy of a live seat's store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { seasonRounds, seasonRoundsSliced, signedSeasonRoundsJson, signedSeasonRoundsJsonSliced, SEASON_ROUNDS_SQL } from '../src/season-read.js';
import { seasonRoundsToJson, seasonRoundsFromJson, mergeSeasonAccounts } from '../../arena-protocol/src/season.js';
import { contractFor, b32, opts } from './window-fixture.js';
import { encodeRoundContract, encodeEntryContract, roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED, NEXTBLOCK_GAME_ID } from './plugins/hosted.js';

const SEATS = [b32(0x31), b32(0x32)];
const HOUR = 3600000;
const HOLD_MAX_MS = 200;
const READS_A_TURN = 20;   // a 20 ms slice of 4 ms reads takes 5; a slow machine fewer

// (fixture from season-keep-2860.test.js)
function writeFreeRound(db, n, startMs) {
  const contract = { ...contractFor(SEATS, 3000n, ['wss://r.example']), gameId: NEXTBLOCK_GAME_ID, stakeMsat: 0n, startTimeMs: BigInt(startMs), censusHeight: 900000 + n };
  const rid = roundId(contract);
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(contract), 1);
  const e = { roundId: rid, playerPubkey: b32(0x51), sessionPubkey: b32(0x60), stakeCommitment: b32(0x70), stakeMsat: 0n,
    feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x80),
    stakePoint: Uint8Array.from([2, ...b32(0x90)]), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0xa0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0) };
  db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(entryId(e), rid, encodeEntryContract(e), 2);
}

// the longest the loop went without turning while `work` ran: a 1 ms timer's late firings
async function longestHold(work) {
  let last = performance.now(), worst = 0;
  const probe = setInterval(() => { const t = performance.now(); worst = Math.max(worst, t - last); last = t; }, 1);
  try { const t = performance.now(); const value = await work(); return { value, worst: Math.max(worst, performance.now() - last), ms: performance.now() - t }; }
  finally { clearInterval(probe); }
}

test('#3702 a cold GET /season-rounds and GET /season read the store a slice at a time', async () => {
  const a = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  try {
    const t0 = Date.now(), N = 300;
    a.round.db.exec('BEGIN');
    for (let n = 0; n < N; n++) writeFreeRound(a.round.db, n, t0 - 3 * 24 * HOUR + n * 60000);
    a.round.db.exec('COMMIT');
    // a busy seat's store: each round's committee read takes 4 ms (300 rounds: 1.2 s of reading)
    const signerNodes = a.round.signerNodes.bind(a.round);
    let reads = 0, inTurn = 0, most = 0;
    a.round.signerNodes = (rid) => {
      // the first read of a turn books its end: nothing runs while no round is read
      if (!inTurn) setImmediate(() => { most = Math.max(most, inTurn); inTurn = 0; });
      reads++; inTurn++;
      const until = performance.now() + 4; while (performance.now() < until) { /* a slow store */ } return signerNodes(rid);
    };
    const mostATurn = async (work) => { most = 0; const value = await work(); return { value, most: Math.max(most, inTurn) }; };
    const base = `http://127.0.0.1:${a.port}`;
    const game = toHex(NEXTBLOCK_GAME_ID);
    const rounds = await mostATurn(async () => JSON.parse(await (await fetch(`${base}/season-rounds?game=${game}&days=7`)).text()).rounds);
    console.log(`#3702 GET /season-rounds cold: ${rounds.value.length} rounds, at most ${rounds.most} read between two turns`);
    assert.equal(rounds.value.length, N);
    assert.ok(reads >= N, 'every round read, and counted');
    assert.ok(rounds.most <= READS_A_TURN, `the read took ${rounds.most} rounds without giving the loop back`);
    const board = await mostATurn(async () => JSON.parse(await (await fetch(`${base}/season?game=${game}&days=7`)).text()));
    console.log(`#3702 GET /season cold: ${board.value.rounds} rounds counted, ${board.value.leftOut} left out (no FINAL result), at most ${board.most} read between two turns`);
    assert.ok(board.value.rounds + board.value.leftOut >= N, 'every round read');
    assert.ok(board.most > 0 && board.most <= READS_A_TURN, `the board's read took ${board.most} rounds without giving the loop back`);
  } finally { await a.close?.(); }
});

test('#3702 a network board merges seventeen seats\' 3,000 rounds each in slices', async () => {
  const game = toHex(NEXTBLOCK_GAME_ID), now = Date.now(), SEATS_N = 17, ROUNDS = 3000;
  const rounds = Array.from({ length: ROUNDS }, (_, n) => ({ roundId: n.toString(16).padStart(64, '0'), gameId: game, startMs: String(now - 3600000 - n * 60000), void: false,
    entries: [0, 1, 2, 3, 4].map((k) => ({ player: toHex(b32(0x40 + k)), name: null, stakeMsat: '0', payoutMsat: '0', outcome: 'DELIVERED', score: n + k, roundKey: toHex(b32(0x40 + k)) })) }));
  const page = (node) => JSON.stringify({ node, roundKeys: true, rounds, next: null });
  const peers = Array.from({ length: SEATS_N }, (_, i) => `http://127.0.0.1:9/seat-${i}`);
  // each seat's answer made before the clock starts: the peers are other processes, their work is not this seat's
  const pages = new Map(peers.map((p, i) => [p, page(toHex(schnorr.getPublicKey(b32(0xa1 + i))))]));
  const seasonFetch = async (u) => {
    const seat = peers.find((p) => u.startsWith(p));
    await new Promise((ok) => setImmediate(ok));   // an answer comes over the network: never in the same turn of the loop
    if (seat && new URL(u).pathname.endsWith('/season-rounds')) return new Response(pages.get(seat), { status: 200 });
    return new Response('not here', { status: 404 });
  };
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, peers, seasonFetch, ...opts });
  try {
    const board = await longestHold(async () => (await fetch(`http://127.0.0.1:${d.port}/season?game=${game}&days=90&scope=network`)).json());
    assert.equal(board.value.rounds, ROUNDS);
    // the merge is one long piece of work: against the same merge made in one go here, on this machine, the board's longest hold is a part
    const read = seasonRoundsFromJson(rounds), accounts = new Map(peers.map((p) => [p, read]));
    const t = performance.now();
    assert.equal(mergeSeasonAccounts(accounts).rounds.length, ROUNDS);
    const inOneGo = performance.now() - t;
    console.log(`#3702 network board of ${SEATS_N} seats x ${ROUNDS} rounds: ${board.value.rounds} rounds in ${board.ms.toFixed(0)} ms, the loop held at most ${board.worst.toFixed(0)} ms; the merge in one go ${inOneGo.toFixed(0)} ms`);
    assert.ok(board.worst < inOneGo * 0.75, `the board held the loop ${board.worst.toFixed(0)} ms; the whole merge in one go takes ${inOneGo.toFixed(0)} ms`);
  } finally { await d.close(); }
});

test('#3702 the sliced read is the whole read: the same rounds in the same order, the same signed accounts', async () => {
  const db = openStore(':memory:');
  const t0 = Date.now();
  db.exec('BEGIN');
  // more rounds than one page of ids (256), inserted out of id order, so the rowid order is not the id order
  for (let n = 0; n < 600; n++) writeFreeRound(db, n, t0 - 2 * 24 * HOUR + n * 1000);
  db.exec('COMMIT');
  const round = new Round(db);
  const q = { games: new Set([toHex(NEXTBLOCK_GAME_ID)]), fromMs: t0 - 7 * 24 * HOUR, toMs: t0 + HOUR };
  const whole = seasonRounds(round, q), cut = await seasonRoundsSliced(round, q, { sliceMs: 1 });
  assert.equal(whole.length, 600);
  // the reference order: SEASON_ROUNDS_SQL's (the rounds table's rowid order)
  assert.deepEqual(whole.map((r) => r.roundId), db.prepare(SEASON_ROUNDS_SQL).all().map((r) => Buffer.from(r.round_id).toString('hex')));
  assert.deepEqual(seasonRoundsToJson(cut), seasonRoundsToJson(whole));
  const secret = new Uint8Array(32).fill(9); const sign = (d) => schnorr.sign(d, secret);
  assert.deepEqual(await signedSeasonRoundsJsonSliced(round, cut, sign, { sliceMs: 1 }), signedSeasonRoundsJson(round, whole, sign));
});

// ARENA_SEAT_DB_COPY: a copy of a live seat's store (opened read-only); ARENA_SEAT_GAME_IDS: a JSON file { name: [game id hex] } of the games
// to read (a market's name in ARENA_SEAT_MARKETS, comma list); ARENA_SEAT_DB_REFERENCE=1 also times the whole read in one go
test('#3702 on a copy of a live seat store: each game\'s season read and signing hold the loop under 200 ms, the whole read\'s rounds', { skip: !process.env.ARENA_SEAT_DB_COPY && 'ARENA_SEAT_DB_COPY not set' }, async () => {
  const db = new DatabaseSync(process.env.ARENA_SEAT_DB_COPY, { readOnly: true });
  const round = new Round(db);
  const games = JSON.parse(readFileSync(process.env.ARENA_SEAT_GAME_IDS, 'utf8'));
  const markets = new Set(String(process.env.ARENA_SEAT_MARKETS || 'btc-updown-15m').split(','));
  const now = Number(process.env.ARENA_SEAT_DB_NOW_MS) || Date.now();
  const secret = new Uint8Array(32).fill(9); const sign = (d) => schnorr.sign(d, secret);
  for (const [name, ids] of Object.entries(games)) {
    const q = { games: new Set(ids), fromMs: now - 90 * 24 * HOUR, toMs: now, isMarket: () => markets.has(name) };
    const read = await longestHold(() => seasonRoundsSliced(round, q));
    const signed = await longestHold(() => signedSeasonRoundsJsonSliced(round, read.value, sign));
    let ref = '';
    if (process.env.ARENA_SEAT_DB_REFERENCE === '1') {
      const t = performance.now(); const whole = seasonRounds(round, q); const r = performance.now() - t;
      const u = performance.now(); signedSeasonRoundsJson(round, whole, sign); const s = performance.now() - u;
      assert.deepEqual(seasonRoundsToJson(read.value), seasonRoundsToJson(whole), `${name}: the whole read's rounds`);
      ref = `; in one go: read ${r.toFixed(0)} ms + signing ${s.toFixed(0)} ms, one hold`;
    }
    console.log(`#3702 live copy ${name}: ${read.value.length} rounds; read ${read.ms.toFixed(0)} ms (loop held at most ${read.worst.toFixed(1)} ms), `
      + `signing ${signed.ms.toFixed(0)} ms (at most ${signed.worst.toFixed(1)} ms)${ref}`);
    assert.ok(read.worst < HOLD_MAX_MS && signed.worst < HOLD_MAX_MS, `${name}: the loop held ${Math.max(read.worst, signed.worst).toFixed(0)} ms`);
  }
});
