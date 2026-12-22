// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6109: what a slash pays comes from entries that were in the round. The arbiter's whole reading (slashLossesFor and what it calls, cut from
// server.js) over a round of 7 seats and 2 reserves, some of them dishonest or silent: the losses the honest seats give, or none yet - never others.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as arbiter from '../src/arbiter.js';
import { auditRunFetch } from '../src/round-auditor.js';
import { runId } from '../src/verdict.js';
import { encodeEntryContract, decodeEntryContract, entryId, entryFederation } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, decodePlayerResult, joinSignedResult, splitSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { encodeRerunResult, joinSignedRerun, rerunResultId } from '../../arena-protocol/src/rerun.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { slotsForRole } from '../../arena-protocol/src/sortition.js';
import { withGoneStakes, DELIVERED, FAILED } from '../../arena-protocol/src/payout.js';
import { lockActions, CLAIM } from '../../arena-protocol/src/lock-action.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { OFFENCES, REPLAY_CONTRADICTS, AUDIT_CONTRADICTED, TWO_RESULTS, OFF_TABLE_CLAIM, FORFEIT_OF_LOST_ENTRY, slashDistribution } from '../../arena-protocol/src/slash.js';
import { SLASH_REMAINDERS } from '../../arena-protocol/src/constants.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const range = (n) => Array.from({ length: n }, (_, i) => i);
const ROUND = b32(9), FINAL_AFTER = 1000n;
const secrets = range(18).map((n) => b32(0x40 + n));
const nodes = secrets.map((s) => schnorr.getPublicKey(s)), nodeHex = nodes.map(toHex);
const contract = { protocolVersion: 39, gameVerifySlots: 7, settlementSlots: 7, federationId: b32(8), stakeMsat: 1_000_000n, minScore: 0, slashRemainder: SLASH_REMAINDERS[0] };

const entry = (player, sat = 1000n, seed = 0) => ({ roundId: ROUND, playerPubkey: b32(player), sessionPubkey: b32(6), stakeCommitment: b32(7), stakeMsat: sat * 1000n, feeMsat: 0n, donationMsat: 0n, joinTick: seed,
  worldSecret: b32(0x5e), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(player), outIdx: BigInt(seed) }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0) });
const idOf = (e) => toHex(entryId(e));
const body = (player, score, i) => ({ roundId: ROUND, playerPubkey: b32(player), outcome: score ? DELIVERED : FAILED, score, transcriptHash: b32(0x70 + player), simCoreHash: b32(0x73), nodePubkey: nodes[i] });
const kept = new Map();
const once = (k, make) => { if (!kept.has(k)) kept.set(k, make()); return kept.get(k); };
const result = (player, score, i) => once(`r:${player}:${score}:${i}`, () => { const r = body(player, score, i); return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), secrets[i]))); });
const final = (e, score, i) => once(`f:${idOf(e)}:${score}:${i}`, () => toHex(signFinalSig({ roundId: ROUND, entryId: entryId(e), runId: runId(body(e.playerPubkey[0], score, 0)), signerPubkey: nodes[i], signedAtMs: 2000n }, (m) => schnorr.sign(m, secrets[i]))));
const row = (e, parts = {}) => ({ id: idOf(e), entry: toHex(encodeEntryContract(e)), results: [], reruns: [], finals: [], ...parts });
const settledRow = (e, score, signers = range(7)) => row(e, { results: signers.map((i) => result(e.playerPubkey[0], score, i)), finals: signers.slice(0, 5).map((i) => final(e, score, i)) });

// C's run was false (the replay gives FAILED) and the round settled on it: A and B are owed what C took
const A = entry(1), B = entry(2), C = entry(3), SCORE = { 1: 20, 2: 10, 3: 30 };
// a loser, in the forfeit's round only: its stake was forfeited, so the others miss it
const LOST = entry(6);
const ROWS = [A, B, C].map((e) => settledRow(e, SCORE[e.playerPubkey[0]]));
const runOf = (e) => toHex(runId(body(e.playerPubkey[0], SCORE[e.playerPubkey[0]], 0)));
const claim = (e) => ({ kind: 'claim', lock: { refund_pk: toHex(refundKeyOf(e.playerPubkey)), amount_msat: 1_000_000 }, outputs: [{ refund_pk: toHex(refundKeyOf(C.playerPubkey)), amount_msat: 3_000_000 }] });
const HELD = {
  ...Object.fromEntries(OFFENCES.map((offence) => [offence, { offence, playerPubkey: C.playerPubkey }])),
  [TWO_RESULTS]: { offence: TWO_RESULTS, playerPubkey: C.playerPubkey },
  [REPLAY_CONTRADICTS]: { offence: REPLAY_CONTRADICTS, playerPubkey: C.playerPubkey, signed: { outcome: DELIVERED, score: 30 }, replayed: { outcome: FAILED, score: 0 }, contradictedRunId: runOf(C) },
  [AUDIT_CONTRADICTED]: { offence: AUDIT_CONTRADICTED, playerPubkey: C.playerPubkey, proof: { entryId: entryId(C) }, replayed: { outcome: FAILED, score: 0 }, contradictedRunId: runOf(C) },
  [OFF_TABLE_CLAIM]: { offence: OFF_TABLE_CLAIM, spends: [claim(A), claim(B)], leftMsat: 1_500_000n },
  [`${OFF_TABLE_CLAIM} with the proof's FINAL rows`]: { offence: OFF_TABLE_CLAIM, spends: [claim(A), claim(B)], truth: [A, B, C].map((e) => ({ pubkey: e.playerPubkey, outcome: DELIVERED, score: SCORE[e.playerPubkey[0]] })) },
  [FORFEIT_OF_LOST_ENTRY]: { offence: FORFEIT_OF_LOST_ENTRY, playerPubkey: LOST.playerPubkey, also: settledRow(LOST, 0) },
};

const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const cut = src.slice(src.indexOf('  const roundSeatKeys = ('), src.indexOf('  // A FEDERATION WHOSE GUARDIAN SEATS STAND HAS A RESERVE KEY'));
/** One signer's slashLossesFor. `answer(i)` what drawn node i sends (null: no answer); nodes 7 and 8 are the reserves; `stored(outpoint)` a stake lock its federation still holds. */
const signer = (answer, { drawn = { game: range(9), settlement: range(9) }, round = contract, stored = () => false } = {}) => {
  const urls = new Map(nodeHex.map((k, i) => [k, `http://node${i}`]));
  let also = null;
  const env = { ...arbiter, toHex, fromHex, auditRunFetch, slotsForRole, decodeEntryContract, decodePlayerResult, splitSignedResult, entryFederation, withGoneStakes, OFF_TABLE_CLAIM, FORFEIT_OF_LOST_ENTRY, AUDIT_CONTRADICTED,
    runIdOf: runId, CLAIM_ACTION: CLAIM, urlOfKey: urls, urlOfSeat: (k) => urls.get(k), hosted: new Map(), console: { log: () => {} },
    roster: { committeeFor: (rid, role) => ({ ok: true, drawn: drawn[role].map((i) => ({ pubkey: nodes[i] })), committee: drawn[role].slice(0, 7).map((i) => ({ pubkey: nodes[i] })) }) },
    round: { pubkey: b32(77), get: () => null }, auditEntries: () => [], windowsOf: () => ({ finalAfterMs: FINAL_AFTER }), payoutRuleOfRound: () => ({ ok: true, payoutShares: null }),
    lockActionsOf: lockActions, settlements: { portForFederation: async () => ({ arenaStatus: async (o) => (stored(o) ? { stored: { blocksLeft: 100 } } : {}) }) },
    fetch: async (u) => { const said = answer(Number(/node(\d+)/.exec(u)[1])); return said ? new Response(JSON.stringify({ entries: said.length && also ? [...said, also] : said })) : new Response('', { status: 503 }); } };
  const lossesFor = new Function(...Object.keys(env), `${cut}\nreturn slashLossesFor;`)(...Object.values(env));
  return async (held) => {
    also = held.also || null;
    const r = await lossesFor({ contract: round, rid: ROUND, held });
    if (!r.ok) return { why: r.why };
    return { losses: [...r.losses].map(([k, v]) => [k, String(v), toHex(r.entryIds.get(k))]).sort() };
  };
};
/** Nodes 0..f-1 dishonest, the last `down` of the seven silent, the reserves hold the round and no entry of it. */
const seats = (f, down, lie, good = () => ROWS) => (i) => (i < f ? lie(i) : i >= 7 ? [] : i >= 7 - down ? null : good(i));
const honest = Object.fromEntries(await Promise.all(Object.entries(HELD).map(async ([name, held]) => [name, await signer(seats(0, 0))(held)])));
const sat = (r) => r.losses.map(([k, v]) => [k.slice(0, 2), Number(v) / 1000]);

test('the honest reading: who is owed what, by offence', () => {
  const pays = { [REPLAY_CONTRADICTS]: [['01', 1000]], [AUDIT_CONTRADICTED]: [['01', 1000]], [OFF_TABLE_CLAIM]: [['01', 750], ['02', 750]],
    [`${OFF_TABLE_CLAIM} with the proof's FINAL rows`]: [['01', 1000], ['02', 1000]], [FORFEIT_OF_LOST_ENTRY]: [['03', 1000]] };
  for (const name of Object.keys(HELD)) assert.deepEqual(honest[name].losses && sat(honest[name]), pays[name] || [], name);
});

const madeUp = (player, stake, seed, parts, over = {}) => row({ ...entry(player, stake, seed), ...over }, parts);
const genuine = (player) => ({ results: range(7).map((i) => result(player, SCORE[player], i)) });
const LIES = {
  'the same made-up entry of A with A\'s genuine results': () => [madeUp(1, 1000n, 50, genuine(1)), ...ROWS],
  'a made-up entry of A each, with A\'s genuine results': (i) => [madeUp(1, 1000n, 60 + i, genuine(1)), ...ROWS],
  'the same made-up entry of A without results': () => [madeUp(1, 1000n, 50), ...ROWS],
  'a made-up entry of A with the FINALs of the real one': () => [madeUp(1, 1000n, 50, { ...genuine(1), finals: ROWS[0].finals }), ...ROWS],
  'made-up entries of C with a stake of 100,000 sat': () => [...range(8).map((n) => madeUp(3, 100_000n, 70 + n, genuine(3))), ...ROWS],
  'made-up entries of a player who never was in the round': () => [madeUp(5, 100_000n, 50), ...ROWS],
  'made-up entries in place of the real ones': (i) => [madeUp(1, 1000n, 50, genuine(1)), madeUp(3, 100_000n, 80 + i, genuine(3))],
  'made-up entries of A whose fee is their stake, with A\'s genuine results': () => [...range(8).map((n) => madeUp(1, 1000n, 50 + n, genuine(1), { feeMsat: 1_000_000n })), ...ROWS],
  'a made-up entry of A with no stake': () => [madeUp(1, 0n, 50, genuine(1)), ...ROWS],
  'a made-up entry of A at another federation': () => [madeUp(1, 1000n, 50, genuine(1), { federationId: b32(0x0f) }), ...ROWS],
  'every entry left out': () => [],
};
// the losses of these two are other ones with an entry that has no settled run: a made-up one cannot be told from an honest one few seats hold
const DEPENDS = [FORFEIT_OF_LOST_ENTRY, `${OFF_TABLE_CLAIM} with the proof's FINAL rows`];

for (const [name, lie] of Object.entries(LIES)) for (const f of [1, 2, 3]) {
  test(`${f} dishonest seat(s) of seven, ${name}: every offence's losses are the honest ones, or a named wait where they depend on it`, async () => {
    const wrong = [];
    for (const [offence, held] of Object.entries(HELD)) {
      const got = await signer(seats(f, 0, lie))(held);
      if (got.why && DEPENDS.includes(offence)) { assert.match(got.why, /few of the round's seats list|needed/, offence); continue; }
      if (JSON.stringify(got) !== JSON.stringify(honest[offence])) wrong.push([offence, got.why || sat(got)]);
    }
    assert.deepEqual(wrong, []);
  });
}

test('a forfeit\'s table waits for the locks of the round\'s losers, never for a made-up entry\'s', async () => {
  const held = HELD[FORFEIT_OF_LOST_ENTRY], stored = (o) => o.outIdx !== 0n;
  const loser = settledRow(entry(7), 0), rows = [...ROWS, loser];
  assert.match((await signer(seats(0, 0, null, () => rows), { stored: () => true })(held)).why || '', /remaining locks are not settled yet/, 'the loser\'s own lock');
  const want = await signer(seats(0, 0, null, () => rows), { stored })(held);
  assert.ok(want.losses, want.why);
  const twins = (stake, over) => () => [...range(8).map((n) => madeUp(7, stake, 50 + n, { results: loser.results }, over)), ...rows];
  for (const f of [1, 2, 3]) {
    assert.deepEqual(await signer(seats(f, 0, twins(0n), () => rows), { stored })(held), want, `${f} dishonest, twins with no stake`);
    const other = await signer(seats(f, 0, twins(1000n, { federationId: b32(0x0f) }), () => rows), { stored })(held);
    assert.match(other.why || '', /few of the round's seats list/, `${f} dishonest, twins at another federation: never "remaining locks"`);
  }
});

test('a round of protocol 30: the same losses with every made-up entry', async () => {
  const round = { ...contract, protocolVersion: 30 }, wrong = [];
  for (const [offence, held] of Object.entries(HELD)) {
    const want = await signer(seats(0, 0), { round })(held);
    for (const [name, lie] of Object.entries(LIES)) for (const f of [1, 3]) {
      const got = await signer(seats(f, 0, lie), { round })(held);
      if (got.why && DEPENDS.includes(offence)) continue;
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push([offence, name, got.why || sat(got)]);
    }
  }
  assert.deepEqual(wrong, []);
});

test('a player\'s best run corrected to FAILED, and a twin with the first results and nothing at stake (protocol 42): the honest losses at every offence, no throw', async () => {
  const X = entry(8), first = range(7).map((i) => result(8, 90, i)), ranFalse = body(8, 0, 0);
  const corrected = row(X, { results: first,
    reruns: range(5).map((i) => { const x = { contradictedRunId: runId(body(8, 90, 0)), signedAtMs: 1500n, result: { ...ranFalse, nodePubkey: nodes[i] } }; return toHex(joinSignedRerun(encodeRerunResult(x), schnorr.sign(rerunResultId(x), secrets[i]))); }),
    finals: range(5).map((i) => toHex(signFinalSig({ roundId: ROUND, entryId: entryId(X), runId: runId(ranFalse), signerPubkey: nodes[i], signedAtMs: 2000n }, (m) => schnorr.sign(m, secrets[i])))) });
  const round = { ...contract, protocolVersion: 42 }, rows = [...ROWS, corrected], bare = [...ROWS, { ...corrected, results: [] }];
  const truth = [...range(3).map((n) => ({ pubkey: b32(n + 1), outcome: DELIVERED, score: SCORE[n + 1] })), { pubkey: b32(8), outcome: DELIVERED, score: 90 }];
  const held = { ...HELD, 'an off-table claim whose rows name the twin\'s player': { offence: OFF_TABLE_CLAIM, spends: [claim(A), claim(B)], truth } };
  for (const over of [{ stakeMsat: 0n }, { feeMsat: 1_000_000n }]) for (const f of [1, 2, 3]) {
    const twin = madeUp(8, 1000n, 50, { results: first }, over);
    for (const [offence, h] of Object.entries(held)) {
      const want = await signer(seats(0, 0, null, () => rows), { round })(h), got = await signer(seats(f, 0, () => [twin, ...rows], () => rows), { round })(h);
      if (got.why && offence !== REPLAY_CONTRADICTS && (DEPENDS.includes(offence) || !HELD[offence])) assert.match(got.why, /few of the round's seats list/, offence);
      else assert.deepEqual(got, want, `${offence}, ${f} dishonest`);
      // the honest seats show the entry without its first results: the twin's run is not accounted for, so it may change the losses, and they wait
      const lacking = await signer(seats(f, 0, () => [twin, ...bare], () => bare), { round })(h);
      if (lacking.why) assert.match(lacking.why, /few of the round's seats list/, offence); else assert.deepEqual(lacking, want, offence);
    }
  }
});

test('the bond of 50,000 sat: one made-up entry moves none of it (the table of slash-money.mjs)', async () => {
  const pays = async (lie) => {
    const { losses, why } = await signer(seats(1, 0, lie))(HELD[REPLAY_CONTRADICTS]);
    assert.ok(losses, why);
    const d = slashDistribution({ escrowSats: 50_000n, roundId: ROUND, contract, losses: new Map(losses.map(([k, v]) => [k, BigInt(v)])) });
    return [...d.players].map(([k, v]) => [k.slice(0, 2), Number(v) / 1000]).sort();
  };
  const want = await pays(() => ROWS);
  for (const [name, lie] of Object.entries(LIES)) assert.deepEqual(await pays(lie), want, name);
});

test('an honest entry two of seven seats hold is never taken as absent: a loss it changes waits and names it, one it does not change is paid', async () => {
  const D = entry(4), holds = (i) => (i < 2 ? [...ROWS, row(D, { results: [0, 1].map((k) => result(4, 5, k)) })] : ROWS);
  const ask = signer(seats(0, 0, null, holds));
  const forfeit = await ask(HELD[FORFEIT_OF_LOST_ENTRY]);
  assert.match(forfeit.why || '', new RegExp(idOf(D).slice(0, 16)));
  for (const i of [0, 1, 2, 6]) assert.ok(forfeit.why.includes(nodeHex[i].slice(0, 16)), `the wait names seat ${i}: ${forfeit.why}`);
  for (const offence of [REPLAY_CONTRADICTS, AUDIT_CONTRADICTED, OFF_TABLE_CLAIM]) assert.deepEqual(await ask(HELD[offence]), honest[offence], offence);
  // it reaches a majority: it counts, as every seat's reading gives it
  const all = await signer(seats(0, 0, null, () => holds(0)))(HELD[FORFEIT_OF_LOST_ENTRY]);
  assert.ok(all.losses, all.why);
  assert.deepEqual(await signer(seats(0, 0, null, (i) => holds(i < 4 ? 0 : 6)))(HELD[FORFEIT_OF_LOST_ENTRY]), all, 'four of seven hold it');
});

test('a run five seats signed for a player, on an entry two of seven seats hold and no FINAL proves, is not passed over: the loss it changes waits', async () => {
  const D = entry(4), played = row(D, { results: range(5).map((k) => result(4, 99, k)) });
  const all = await signer(seats(0, 0, null, () => [...ROWS, played]))(HELD[REPLAY_CONTRADICTS]);
  assert.deepEqual(all.losses && sat(all), [['04', 1000]], 'at every seat it is the round\'s best run');
  // seats 0 to 2 may be dishonest: they show the entry to one signer and deny it to the other
  for (const holders of [2, 3, 4, 5]) {
    const got = await signer(seats(0, 0, null, (i) => (i < holders ? [...ROWS, played] : ROWS)))(HELD[REPLAY_CONTRADICTS]);
    if (holders >= 4) assert.deepEqual(got, all, `${holders} hold it`);
    else assert.ok((got.why || '').includes(idOf(D).slice(0, 16)), `${holders} hold it: ${got.why || sat(got)}`);
  }
  // the entry at every seat, its run at two: the run is not passed over either
  const bare = await signer(seats(0, 0, null, (i) => [...ROWS, i < 2 ? played : row(D)]))(HELD[REPLAY_CONTRADICTS]);
  assert.ok((bare.why || '').includes(idOf(D).slice(0, 16)), bare.why || String(sat(bare)));
});

test('a settled entry some honest seats lack counts by its FINAL signatures, whatever dishonest seats deny', async () => {
  const short = (i) => (i === 3 ? ROWS.slice(1) : ROWS);
  for (const f of [1, 2, 3]) assert.deepEqual(await signer(seats(f, 0, () => ROWS.slice(1), short))(HELD[REPLAY_CONTRADICTS]), honest[REPLAY_CONTRADICTS], `${f} dishonest`);
});

test('a run no FINAL proves counts by the seats that name it: another entry\'s genuine results under it change nothing', async () => {
  const noFinal = [settledRow(A, 20), { ...settledRow(B, 10), finals: [] }, settledRow(C, 30)];
  const want = await signer(seats(0, 0, null, () => noFinal))(HELD[REPLAY_CONTRADICTS]);
  assert.ok(want.losses.length, want.why);
  // B's player really played a second entry that scored 99: its results under this one
  const lie = () => [noFinal[0], { ...noFinal[1], results: range(7).map((i) => result(2, 99, i)) }, noFinal[2]];
  for (const f of [1, 2, 3]) assert.deepEqual(await signer(seats(f, 0, lie, () => noFinal))(HELD[REPLAY_CONTRADICTS]), want, `${f} dishonest`);
});

test('0 to 2 seats silent: the same losses; without a majority nothing is built, and the wait names the entry and the seats', async () => {
  for (const [offence, held] of Object.entries(HELD)) for (const down of [0, 1, 2]) assert.deepEqual(await signer(seats(0, down))(held), honest[offence], `${offence}, ${down} silent`);
  assert.deepEqual(await signer(seats(0, 3))(HELD[REPLAY_CONTRADICTS]), honest[REPLAY_CONTRADICTS], 'four of seven are a majority');
  const four = await signer(seats(0, 4))(HELD[REPLAY_CONTRADICTS]);
  assert.match(four.why || '', /3 of the round's seats/);
  for (const i of [3, 4, 5, 6]) assert.ok(four.why.includes(nodeHex[i].slice(0, 16)), `silent seat ${i} is named: ${four.why}`);
  // an unsettled entry three seats list, two answer without, two silent
  const split = await signer(seats(0, 2, null, (i) => (i < 3 ? [...ROWS, row(entry(4))] : ROWS)))(HELD[REPLAY_CONTRADICTS]);
  assert.ok((split.why || '').includes(idOf(entry(4)).slice(0, 16)), split.why);
  for (const i of [3, 4, 5, 6]) assert.ok(split.why.includes(nodeHex[i].slice(0, 16)), `seat ${i} is named: ${split.why}`);
});

test('dishonest seats that tell each signer something else: the same losses at every signer, or none', async () => {
  for (const [offence, held] of Object.entries(HELD)) for (const f of [1, 2, 3]) for (const down of [0, 2]) {
    const built = new Set();
    for (const lie of Object.values(LIES)) { const r = await signer(seats(f, down, lie))(held); if (r.losses) built.add(JSON.stringify(r.losses)); }
    for (const b of built) assert.equal(b, JSON.stringify(honest[offence].losses), `${offence}, ${f} dishonest, ${down} silent`);
  }
});

test('a round of protocol 1 has two committees of seven: a majority is of both, so four dishonest seats of one add nothing', async () => {
  const drawn = { game: range(9), settlement: range(18).slice(9) }, round = { ...contract, protocolVersion: 1 };
  const sits = (i) => i < 7 || (i >= 9 && i < 16);
  const ask = (f) => signer((i) => (!sits(i) ? [] : i < f ? LIES['the same made-up entry of A with A\'s genuine results']() : ROWS), { drawn, round });
  const want = await ask(0)(HELD[REPLAY_CONTRADICTS]);
  assert.ok(want.losses.length, want.why);
  for (const f of [4, 6]) assert.deepEqual(await ask(f)(HELD[REPLAY_CONTRADICTS]), want, `${f} dishonest, all in the game committee`);
});
