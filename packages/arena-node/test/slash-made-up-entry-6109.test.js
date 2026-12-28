// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6109: what a slash pays comes from entries that were in the round. The arbiter's whole reading (slashLossesFor and what it calls, cut from
// server.js) over a round of 7 seats and 2 reserves, some of them dishonest or silent: the losses the honest seats give, or none yet - never others.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as arbiter from '../src/arbiter.js';
import { inItsTurn, onePlace } from '../src/slash-turn.js';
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
import { entriesAsRead } from '../src/slash-held-run.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { checkAddressAnnouncement, newerAnnouncement, endpointOf, dialEntryOf } from '../../arena-protocol/src/address-announcement.js';
import { auditEligible } from '../../arena-protocol/src/auditor.js';
import { parseRoutes, routed } from '../src/fetch-routes.js';
import { payoutRuleOfRound } from '../src/plugins.js';
import { gameIdOf, payoutRuleForRound, PAYOUT_RULE } from '../../arena-protocol/src/manifest.js';
import { NEXTBLOCK_MANIFEST, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const range = (n) => Array.from({ length: n }, (_, i) => i);
const ROUND = b32(9), FINAL_AFTER = 1000n;
const secrets = range(18).map((n) => b32(0x40 + n));
const nodes = secrets.map((s) => schnorr.getPublicKey(s)), nodeHex = nodes.map(toHex);
const contract = { protocolVersion: 39, gameVerifySlots: 7, settlementSlots: 7, federationId: b32(8), stakeMsat: 1_000_000n, minScore: 0, slashRemainder: SLASH_REMAINDERS[0] };

const entry = (player, sat = 1000n, seed = 0) => ({ roundId: ROUND, playerPubkey: b32(player), sessionPubkey: b32(6), stakeCommitment: b32(7), stakeMsat: sat * 1000n, feeMsat: 0n, donationMsat: 0n, joinTick: seed,
  worldSecret: b32(0x5e), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(player), outIdx: BigInt(seed) }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0) });
const idOf = (e) => toHex(entryId(e));
// `run`: a transcript names its entry, so two entries of one player never share a run
const body = (player, score, i, run = 0) => ({ roundId: ROUND, playerPubkey: b32(player), outcome: score ? DELIVERED : FAILED, score, transcriptHash: b32(0x70 + player).fill(run, 0, 1), simCoreHash: b32(0x73), nodePubkey: nodes[i] });
const kept = new Map();
const once = (k, make) => { if (!kept.has(k)) kept.set(k, make()); return kept.get(k); };
const result = (player, score, i, run = 0) => once(`r:${player}:${score}:${i}:${run}`, () => { const r = body(player, score, i, run); return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), secrets[i]))); });
const final = (e, score, i, run = 0) => once(`f:${idOf(e)}:${score}:${i}:${run}`, () => toHex(signFinalSig({ roundId: ROUND, entryId: entryId(e), runId: runId(body(e.playerPubkey[0], score, 0, run)), signerPubkey: nodes[i], signedAtMs: 2000n }, (m) => schnorr.sign(m, secrets[i]))));
const row = (e, parts = {}) => ({ id: idOf(e), entry: toHex(encodeEntryContract(e)), results: [], reruns: [], finals: [], ...parts });
const settledRow = (e, score, signers = range(7)) => row(e, { results: signers.map((i) => result(e.playerPubkey[0], score, i)), finals: signers.slice(0, 5).map((i) => final(e, score, i)) });

// C's run was false (the replay gives FAILED) and the round settled on it: A and B are owed what C took
const A = entry(1), B = entry(2), C = entry(3), SCORE = { 1: 20, 2: 10, 3: 30 };
// a loser, in the forfeit's round only: its stake was forfeited, so the others miss it
const LOST = entry(6);
const ROWS = [A, B, C].map((e) => settledRow(e, SCORE[e.playerPubkey[0]]));
const runOf = (e) => toHex(runId(body(e.playerPubkey[0], SCORE[e.playerPubkey[0]], 0)));
const claim = (e) => ({ kind: 'claim', lock: { refund_pk: toHex(refundKeyOf(e.playerPubkey)), amount_msat: 1_000_000 }, outputs: [{ refund_pk: toHex(refundKeyOf(C.playerPubkey)), amount_msat: 3_000_000 }] });
const feeClaim = (e) => { const c = claim(e); return { ...c, lock: { ...c.lock, payment_image: { hash: '00' } }, outputs: [] }; };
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
/** inItsTurn with places of its own, for an asker at the door that asks again once its round's turn has ended; the pass (no `asked`) waits for it anyway. */
const toTheAnswer = () => {
  const at = onePlace(), ended = new Map();
  const take = (round, job, work) => { const end = Promise.withResolvers(); ended.set(round, end.promise); at.take(round, job, (reading) => Promise.resolve(reading).then(work).finally(() => setImmediate(end.resolve))); };
  return async (round, asked, work) => { for (;;) { const got = await inItsTurn(round, asked, work, { ...at, take }); if (!/has its place/.test(got?.why)) return got; await ended.get(round); } };
};
/** One signer's slashLossesFor. `answer(i)` what drawn node i sends (null: no answer); nodes 7 and 8 are the reserves; `stored(outpoint)` a stake lock its federation still holds. */
const signer = (answer, { drawn = { game: range(9), settlement: range(9) }, round = contract, stored = () => false, tip = null, capAt = null, spy = {}, turn = toTheAnswer(), pad = 0, more = {} } = {}) => {
  const urls = new Map(nodeHex.map((k, i) => [k, `http://node${i}`]));
  let also = null;
  const env = { ...arbiter, inItsTurn: turn, entriesAsRead, settledEntries: (x) => (spy.read = arbiter.settledEntries(x)), slashLosses: (x) => { spy.asked = x; return arbiter.slashLosses(x); }, toHex, fromHex, auditRunFetch, slotsForRole, decodeEntryContract, decodePlayerResult, splitSignedResult, entryFederation, withGoneStakes, OFF_TABLE_CLAIM, FORFEIT_OF_LOST_ENTRY, AUDIT_CONTRADICTED, refundKeyOf,
    runIdOf: runId, CLAIM_ACTION: CLAIM, urlOfKey: urls, urlOfSeat: (k) => urls.get(k), hosted: new Map(), console: { log: () => {} },
    roster: { committeeFor: (rid, role) => ({ ok: true, drawn: drawn[role].map((i) => ({ pubkey: nodes[i] })), committee: drawn[role].slice(0, 7).map((i) => ({ pubkey: nodes[i] })) }) },
    round: { pubkey: b32(77), get: () => null }, auditEntries: () => [], windowsOf: () => ({ finalAfterMs: FINAL_AFTER }), payoutRuleOfRound: () => ({ ok: true, payoutShares: null }),
    lockActionsOf: lockActions, settlements: { portForFederation: async () => ({ arenaStatus: async (o) => (stored(o) ? { stored: { blocksLeft: 100 } } : {}) }) },
    fetch: async (u) => { const said = answer(Number(/node(\d+)/.exec(u)[1])); return said ? new Response(JSON.stringify({ entries: said.length && also ? [...said, also] : said, ...(pad && u.startsWith('http://node6/') ? { pad: 'x'.repeat(pad) } : {}) })) : new Response('', { status: 503 }); },
    judgeProofBytes: { waits: () => false }, heldGame: () => null, payoutRuleForRound, judgeGameOf: async () => null, ...more };
  const { slashLossesFor: lossesFor, slashLossesOver: over } = new Function(...Object.keys(env), `${cut}\nreturn { slashLossesFor, slashLossesOver };`)(...Object.values(env));
  spy.over = over;
  return async (held) => {
    also = held.also || null;
    const r = await lossesFor({ contract: round, rid: ROUND, held, tip, capAt });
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

// A SIGNER THAT DOES NOT HOST THE GAME (kanban #7771) reads the same losses, by the rule of the game's own manifest: the one it holds, else the one a seat hands over
const CURVE = NEXTBLOCK_MANIFEST, SPLIT = { ...CURVE, payoutRule: PAYOUT_RULE.TOP_SPLIT, payoutShares: [9000, 1000], requiredProtocolVersion: 4 };
/** That signer for a round of `manifest`: `at` where it finds the manifest. `fetches` counts the packages it asked for, `logs` what it said. */
const ruled = (manifest, at, spy = {}) => {
  const round = { ...contract, gameId: gameIdOf(manifest) }, game = new Map([[toHex(round.gameId), { manifest }]]);
  spy.fetches = 0; spy.logs = []; spy.served = at === 'served';
  return signer(seats(0, 0), { round, spy, more: { payoutRuleOfRound, hosted: at === 'hosted' ? game : new Map(), heldGame: () => (at === 'held' ? { manifest } : null),
    judgeGameOf: async () => { spy.fetches += 1; return spy.served ? game : null; }, console: { log: (l) => spy.logs.push(l) } } });
};
test('a slashed round\'s losses are the same on a seat that hosts the game, one that holds its manifest and one that has to fetch it', async () => {
  const read = {};
  for (const [rule, manifest] of [['curve', CURVE], ['split', SPLIT]]) for (const [name, held] of Object.entries(HELD)) {
    const spy = {}, hosting = await ruled(manifest, 'hosted', spy)(held);
    assert.ok(hosting.losses, `${rule} ${name}: ${hosting.why}`);
    assert.equal(spy.fetches, 0, 'a hosted game asks for no package');
    read[`${rule} ${name}`] = JSON.stringify(sat(hosting));
    for (const at of ['held', 'served']) {
      const got = {};
      assert.deepEqual(await ruled(manifest, at, got)(held), hosting, `${rule} ${name}, ${at}`);
      if (at === 'held') assert.equal(got.fetches, 0, 'a manifest held here is not asked for');
    }
  }
  assert.ok(Object.keys(HELD).some((n) => read[`curve ${n}`] !== read[`split ${n}`]), 'the rule is read off the manifest, not guessed');
});
test('a slashed round whose game no seat hands over waits, says so once, and is read as soon as a seat does', async () => {
  for (const name of [REPLAY_CONTRADICTS, FORFEIT_OF_LOST_ENTRY]) {
    const spy = {}, read = ruled(SPLIT, 'none', spy);
    for (let pass = 0; pass < 3; pass++) assert.match((await read(HELD[name])).why, /no manifest of game/);
    assert.equal(spy.logs.filter((l) => /no seat hands its package over/.test(l)).length, 1, spy.logs.join('\n'));
    spy.served = true;
    assert.deepEqual(await read(HELD[name]), await ruled(SPLIT, 'hosted')(HELD[name]));
  }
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
  // seats 0 to 2 name the run to a signer two seats do not answer, and deny it to the next one: the first may not build with it
  const shown = await signer(seats(3, 2, () => [...ROWS, played], () => [...ROWS, row(D)]))(HELD[REPLAY_CONTRADICTS]);
  const denied = await signer(seats(0, 0, null, () => [...ROWS, row(D)]))(HELD[REPLAY_CONTRADICTS]);
  assert.deepEqual(denied, honest[REPLAY_CONTRADICTS]);
  assert.ok((shown.why || '').includes(idOf(D).slice(0, 16)), shown.why || String(sat(shown)));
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
  // an entry with no run that three seats list, two answer without, two silent: it could still count, so only a loss it changes waits
  const split = signer(seats(0, 2, null, (i) => (i < 3 ? [...ROWS, row(entry(4))] : ROWS)));
  assert.deepEqual(await split(HELD[REPLAY_CONTRADICTS]), honest[REPLAY_CONTRADICTS]);
  const { why = '' } = await split(HELD[FORFEIT_OF_LOST_ENTRY]);
  for (const named of [idOf(entry(4)), ...[3, 4, 5, 6].map((i) => nodeHex[i])]) assert.ok(why.includes(named.slice(0, 16)), `${named.slice(0, 16)} is named: ${why}`);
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

// a round of six and H, an honest player's entry with a run five signed and no FINAL, that seats 0 and 1 alone hold
const SIX = [15, 27, 0, 4, 0, 6].map((score, n) => settledRow(entry(n + 1), score)), H = row(entry(20), { results: range(5).map((k) => result(20, 6, k)) });
const FOURTH = { offence: FORFEIT_OF_LOST_ENTRY, playerPubkey: b32(4) };
const twins = [50, 51].map((n) => row(entry(20, 100_000n, n), { results: H.results }));

test('made-up entries that cancel an honest entry few seats hold do not hide it: a forfeit and an off-table claim wait and name it', async () => {
  assert.deepEqual((await signer(seats(0, 0, null, () => [...SIX, H]))(FOURTH)).losses.map(([k, v]) => [k.slice(0, 2), v]), [['01', '857142']], 'H at every seat');
  const lying = await signer((i) => (i < 2 ? [...SIX, H] : i === 6 ? [...twins, ...SIX] : i > 6 ? [] : SIX))(FOURTH);
  assert.match(lying.why || '', /few of the round's seats list/);
  const scores = { 1: 30, 2: 20, 3: 10, 4: 5, 6: 0 }, rows = Object.entries(scores).map(([p, score]) => settledRow(entry(Number(p)), score)), few = row(entry(8), { results: range(5).map((k) => result(8, 1, k)) });
  const truth = Object.entries(scores).map(([p, score]) => ({ pubkey: b32(Number(p)), outcome: score ? DELIVERED : FAILED, score }));
  // the second time the proof's rows name the player, and the entry has no run of its own
  for (const [mine, named] of [[few, truth], [row(entry(8)), [...truth, { pubkey: b32(8), outcome: DELIVERED, score: 1 }]]]) {
    const held = { offence: OFF_TABLE_CLAIM, spends: [claim(A)], truth: named };
    assert.equal((await signer(seats(0, 0, null, () => [...rows, mine]))(held)).losses[0][1], '1571428', 'at every seat');
    const claimed = await signer((i) => (i < 2 ? [...rows, mine] : i === 6 ? [row(entry(6, 750n, 99)), ...rows] : i > 6 ? [] : rows))(held);
    assert.match(claimed.why || '', /few of the round's seats list/);
  }
});

test('kanban #7530: the losses of a long round are read at every ask of the pass, before the cap too: once the third player\'s run is in, the next ask owes the winner and no longer the other two', async () => {
  const lost = settledRow(LOST, 0), early = [...ROWS.slice(0, 2), { ...ROWS[2], results: [], finals: [] }, lost];
  let shown = early;
  const at = onePlace();
  const one = signer((i) => (i >= 7 ? [] : shown), { tip: 401, capAt: 418, pad: 7 * 1048576, turn: (rid, asked, work) => inItsTurn(rid, asked, work, at) });
  const ask = async () => (await one({ ...HELD[FORFEIT_OF_LOST_ENTRY], also: null })).losses.map(([k, v]) => [k.slice(0, 2), v]);
  assert.deepEqual(await ask(), [['01', '500000'], ['02', '500000']], 'the third player\'s run is not in: the forfeited stake is owed to the other two');
  shown = [...ROWS, lost];
  assert.deepEqual([await ask(), at.has(toHex(ROUND))], [[['03', '1000000']], false], 'the same ask a moment later: it is the winner who is owed');
});

test('kanban #7530: from the cap on too: a seat that was silent held the fifth FINAL, and the next ask of the pass owes the player', async () => {
  let back = false;
  const at = onePlace(), four = ROWS.map((r) => ({ ...r, finals: r.finals.slice(0, 4) }));
  const one = signer((i) => (i >= 7 ? [] : i === 5 ? (back ? ROWS : null) : four), { tip: 418, capAt: 418, pad: 7 * 1048576, turn: (rid, asked, work) => inItsTurn(rid, asked, work, at) });
  const ask = async () => (await one(HELD[REPLAY_CONTRADICTS])).losses.map(([k, v]) => [k.slice(0, 2), v]);
  assert.deepEqual(await ask(), [], 'four seats signed FINAL: the false run has cost nobody yet');
  back = true;
  assert.deepEqual(await ask(), [['01', '1000000']]);
});

test('two signers, one shown the made-up entries and one the honest one: no two tables', async () => {
  const told = (shown) => signer((i) => (i < 2 ? [...SIX, H] : i === 5 || i === 6 ? [...shown, ...SIX] : i > 6 ? [] : SIX))(FOURTH);
  assert.match((await told(twins)).why || '', /few of the round's seats list/);
  assert.deepEqual((await told([H])).losses.map(([k, v]) => [k.slice(0, 2), v]), [['01', '857142']]);
});

test('the held lock of a loser few seats list is waited for, now and once every seat lists it, and past the cap every signer builds one table', async () => {
  const rows = [settledRow(entry(1), 30), settledRow(entry(2), 0), settledRow(entry(4), 0)], loser = row(entry(20, 1000n, 7), { results: range(5).map((k) => result(20, 0, k)) });
  const stored = (o) => o.outIdx === 7n, by = (n) => (i) => (i >= 7 ? [] : i < n ? [...rows, loser] : rows);
  let holders = 2;
  const one = signer((i) => by(holders)(i), { stored });
  assert.match((await one(FOURTH)).why || '', /few of the round's seats list/);
  holders = 7;
  assert.match((await one(FOURTH)).why || '', /remaining locks are not settled yet/, 'the first reading is not remembered as settled');
  const past = await Promise.all([2, 3, 4, 7].map((n) => signer(by(n), { stored, tip: 9, capAt: 9 })(FOURTH)));
  assert.equal(new Set(past.filter((r) => r.losses).map((r) => JSON.stringify(r))).size, 1);
  assert.deepEqual(past.map((r) => !!r.losses), [false, false, true, true]);
  // every lock seen gone: a loser that comes to count after that still has its own lock looked at
  let late = 0;
  const two = signer((i) => (i >= 7 ? [] : late ? [...rows, loser] : rows), { stored });
  assert.ok((await two(FOURTH)).losses);
  late = 1;
  assert.match((await two(FOURTH)).why || '', /remaining locks are not settled yet/);
});

test('a forfeit that waits both for an entry with a run and for a held lock says the entry: that wait comes first', async () => {
  const rows = [settledRow(entry(1), 30), settledRow(entry(2), 0), settledRow(entry(4), 0), row(entry(20, 1000n, 7), { results: range(5).map((k) => result(20, 0, k)) })];
  const stored = (o) => o.outIdx === 7n, other = entry(21, 1000n, 8), ran = row(other, { results: range(5).map((k) => result(21, 5, k)) });
  const ask = async (held) => (await signer(seats(0, 0, null, (i) => (i < 2 ? [...rows, held] : rows)), { stored })(FOURTH)).why || '';
  assert.match(await ask(ran), new RegExp(`few of the round's seats list - entry ${idOf(other).slice(0, 16)}`));
  // the same entry with no run is only compared, after the lock
  assert.match(await ask(row(other)), /remaining locks are not settled yet/);
});

test('a forfeit asks for no lock of an entry with no stake, though it names one that is held', async () => {
  const lost = settledRow(LOST, 0), forfeit = { offence: FORFEIT_OF_LOST_ENTRY, playerPubkey: LOST.playerPubkey }, stored = (o) => o.outIdx === 7n;
  for (const [what, e] of [['no stake', entry(7, 0n, 7)], ['a fee that is all of it', { ...entry(7, 1000n, 7), feeMsat: 1_000_000n }]]) {
    const at = (held, rows) => signer((i) => (i >= 7 ? [] : rows), { stored: held })(forfeit), rows = [...ROWS, lost, settledRow(e, 0)];
    const free = await at(() => false, rows);
    assert.ok(free.losses.length, free.why);
    assert.deepEqual(await at(stored, rows), free, what);
  }
  assert.match((await signer((i) => (i >= 7 ? [] : [...ROWS, lost, settledRow(entry(7, 1n, 7), 0)]), { stored })(forfeit)).why || '', /remaining locks are not settled yet/, 'with a stake it does');
});

test('an offence that pays no player builds its empty table at once, whatever entry few seats list', async () => {
  const pays = [REPLAY_CONTRADICTS, AUDIT_CONTRADICTED, OFF_TABLE_CLAIM, FORFEIT_OF_LOST_ENTRY], none = OFFENCES.filter((o) => !pays.includes(o));
  assert.equal(none.length, 6);
  const played = row(entry(4), { results: range(5).map((k) => result(4, 99, k)) });
  // C, the player a proof names, at two seats alone: the doubled result's proof still finds its entry
  for (const [what, few, rest] of [['another player\'s', [...ROWS, played], ROWS], ['the named player\'s', ROWS, ROWS.slice(0, 2)]])
    for (const offence of none) assert.deepEqual(await signer(seats(0, 0, null, (i) => (i < 2 ? few : rest)))(HELD[offence]), { losses: [] }, `${offence}, ${what}`);
  for (const offence of pays) assert.match((await signer(seats(0, 0, null, (i) => (i < 2 ? [...ROWS, played] : ROWS)))(HELD[offence])).why || '', /few of the round's seats list/, offence);
});

test('a player\'s second entry with no run, at two seats: the table names the same entry at every signer', async () => {
  for (let n = 1; n <= 8; n++) {
    const second = row(entry(1, 1000n, n)), at = (holders) => signer((i) => (i >= 7 ? [] : i < holders ? [...ROWS, second] : ROWS))(HELD[REPLAY_CONTRADICTS]);
    assert.deepEqual(await at(2), honest[REPLAY_CONTRADICTS]);
    assert.deepEqual(await at(7), honest[REPLAY_CONTRADICTS]);
    // neither entry has a run: which one the table names is open until the seats agree on both
    const bare = (holders) => signer((i) => (i >= 7 ? [] : [row(A), ...ROWS.slice(1), ...(i < holders ? [second] : [])]))(HELD[OFF_TABLE_CLAIM]);
    const few = await bare(2), all = await bare(7);
    if (few.losses) assert.deepEqual(few, all); else assert.match(few.why, /few of the round's seats list/);
  }
});

test('entries with no run that hide each other: a loss some of them would change waits, though with all of them it is the same as with none', async () => {
  const byId = (list) => [...list].sort((a, b) => (a.id < b.id ? -1 : 1));
  // `few` at seats 0 and 1, `lies` at seat 6: every seat holding `few` gives another table than none, and `few` with `lies` gives the same as none
  const hidden = async (what, held, rows, few, lies) => {
    const at = (answer) => signer((i) => (i >= 7 ? [] : byId(answer(i))))(held);
    const none = await at(() => rows), honestly = await at(() => [...rows, ...few]), both = await at(() => [...rows, ...few, ...lies]);
    const money = (r) => (r.losses ? r.losses.map(([k, v]) => `${k} ${v}`).join() : r.why);
    assert.ok(none.losses && honestly.losses, `${what}: ${none.why} ${honestly.why}`);
    assert.notEqual(money(honestly), money(none), what);
    assert.equal(money(both), money(none), what);
    assert.match((await at((i) => [...rows, ...(i < 2 ? few : []), ...(i === 6 ? lies : [])])).why || '', /few of the round's seats list/, what);
  };
  // the lost player's stake is read off its first entry, and none of its entries has a run
  const lostOnes = range(40).map((n) => row(entry(1, 500n, 100 + n))), big = range(40).map((n) => row(entry(1, 1000n, 100 + n)));
  const counted = byId(lostOnes).at(-1), few = byId(big).find((e) => e.id < counted.id && e.id > byId(lostOnes)[0].id);
  await hidden('the lost player', { offence: FORFEIT_OF_LOST_ENTRY, playerPubkey: b32(1) }, [counted, ...ROWS.slice(1)], [few], [byId(lostOnes)[0]]);
  // one winner takes the lost stake with every entry settled, and with one that is not; its own second entry with no stake would take it away
  await hidden('a second entry with no stake', { offence: FORFEIT_OF_LOST_ENTRY, playerPubkey: LOST.playerPubkey }, [ROWS[0], settledRow(LOST, 0)], [row(entry(1, 0n, 70))], [row(entry(4))]);
  // C's fee lock alone was claimed: what C is owed is read off its last entry's stake
  const cs = (sats) => byId(range(9).map((n) => row(entry(3, sats, 70 + n))));
  await hidden('a claimed fee lock', { offence: OFF_TABLE_CLAIM, spends: [feeClaim(C)], truth: [{ pubkey: B.playerPubkey, outcome: DELIVERED, score: 10 }] }, [...ROWS, settledRow(LOST, 0)], [cs(1n)[0]], [cs(1000n).at(-1)]);
  // 2 msat split over the locks claimed: each share is under one, so who gets them turns on how many share
  const locks = { 1: 40, 2: 5, 4: 80, 5: 60 }, spends = Object.entries(locks).map(([p, msat]) => { const c = claim(entry(Number(p))); return { ...c, lock: { ...c.lock, amount_msat: msat } }; });
  await hidden('a split of 2 msat', { offence: OFF_TABLE_CLAIM, spends, leftMsat: 2n }, ROWS.slice(0, 2), [row(entry(4))], [row(entry(5))]);
  // the lost player's own entry has a run and another player's has none at any seat: made-up ones of the lost player hold nothing up
  const rows = [...ROWS, settledRow(LOST, 0), row(entry(4))], held = { offence: FORFEIT_OF_LOST_ENTRY, playerPubkey: LOST.playerPubkey };
  const want = await signer(seats(0, 0, null, () => rows))(held);
  assert.ok(want.losses.length, want.why);
  assert.deepEqual(await signer(seats(3, 0, () => [madeUp(6, 5000n, 70), madeUp(6, 0n, 71), ...rows], () => rows))(held), want);
});

test('thousands of entries with no run change no loss a result makes, at one seat or at all; a forfeit is split alike at every signer', async () => {
  const junk = range(5000).map((n) => row({ ...entry(200, 1000n, n), playerPubkey: Uint8Array.from([n & 255, n >> 8, ...b32(7).slice(2)]) }));
  const everywhere = (i) => (i >= 7 ? [] : [...junk, ...ROWS]), atOne = (i) => (i >= 7 ? [] : i === 6 ? [...junk, ...ROWS] : ROWS);
  for (const offence of [REPLAY_CONTRADICTS, OFF_TABLE_CLAIM]) for (const answer of [everywhere, atOne]) assert.deepEqual(await signer(answer)(HELD[offence]), honest[offence], offence);
  const [a, b] = [await signer(everywhere)(HELD[FORFEIT_OF_LOST_ENTRY]), await signer((i) => (i === 3 ? null : everywhere(i)))(HELD[FORFEIT_OF_LOST_ENTRY])];
  assert.ok(a.losses, a.why);
  assert.deepEqual(a, b);
});

// ---- A SEARCH: random rounds, holders, dishonest and silent seats, offences, locks and moments; two signers told different things, and one of them again later ----
const searchOf = (seed0) => {
  let seed = seed0 >>> 0;
  const rnd = (n) => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) % n; };
  const pick = (a) => a[rnd(a.length)], some = (a, least = 0) => { const b = [...a]; while (b.length > least && rnd(3)) b.splice(rnd(b.length), 1); return b; };
  return { rnd, pick, some };
};
/** One random round: what each seat answers each signer at two moments, the proof, and what the honest seats would say with nothing missing. */
const worldOf = (seed) => {
  const { rnd, pick, some } = searchOf(seed);
  const round = { ...contract, protocolVersion: pick([30, 39, 42]) };
  const all = range(7), liars = new Set(some(all).slice(0, rnd(4))), good = all.filter((i) => !liars.has(i));
  let nth = 0;
  // `kind`: 'final' (five signed its run FINAL), 'signed' (a run and no FINAL), 'bare' (no run). A later moment may bring FINALs and more holders, never fewer
  const real = (player, few) => {
    const score = rnd(2) ? 1 + rnd(4) * 10 : 0, e = entry(player, pick([1000n, 1000n, 500n]), nth++), run = nth, kind = pick(few ? ['final', 'signed', 'signed', 'bare'] : ['final', 'final', 'final', 'signed', 'bare']);
    const by = few ? some(all, 1) : all, kinds = [kind, kind === 'signed' && !rnd(2) ? 'final' : kind];
    const parts = { bare: {}, signed: { results: range(5).map((i) => result(player, score, i, run)) }, final: { results: range(7).map((i) => result(player, score, i, run)), finals: range(5).map((i) => final(e, score, i, run)) } };
    return { e, player, score, run, kinds, by: [by, rnd(2) ? all : by], rowAt: (t) => row(e, parts[kinds[t]]), held: rnd(few ? 2 : 6) === 0 ? pick([1, 2]) : 0 };   // `held`: how many moments its lock is held
  };
  const reals = [...range(2 + rnd(4)).map((n) => real(n + 1, false)), ...range(rnd(3)).map((n) => real(rnd(4) ? 20 + n : 1 + rnd(2), true))];
  const fakes = range(liars.size ? rnd(4) : 0).map((n) => {
    const of = pick(reals), sat = pick([0n, 1n, 500n, 1000n, 5000n, 100_000n]), like = of.rowAt(1);
    return row({ ...entry(rnd(6) ? of.player : 30, sat, 50 + n), ...(rnd(4) ? {} : { feeMsat: sat * 1000n }), ...(rnd(5) ? {} : { federationId: b32(0x0f) }) }, pick([{}, { results: like.results }, { results: like.results, finals: like.finals }]));
  });
  const lieOf = (t) => [...some(fakes), ...some(reals.map((x) => x.rowAt(t))).map((x) => pick([x, x, { ...x, finals: [] }, { ...x, results: [], finals: [] }]))];
  const tells = (t) => {
    const down = new Set(some(good).slice(0, rnd(4))), told = all.map((i) => (liars.has(i) ? pick([null, [], lieOf(t), lieOf(t), lieOf(t)]) : down.has(i) ? null : reals.filter((x) => x.by[t].includes(i)).map((x) => x.rowAt(t))));
    return { answer: (i) => (i < 7 ? told[i] : []), heard: reals.every((x) => good.some((i) => !down.has(i) && x.by[t].includes(i))) };
  };
  const accused = pick(reals.filter((x) => x.by[0].length === 7)), pub = accused.e.playerPubkey, offence = pick([REPLAY_CONTRADICTS, AUDIT_CONTRADICTED, TWO_RESULTS, OFF_TABLE_CLAIM, OFF_TABLE_CLAIM, FORFEIT_OF_LOST_ENTRY, FORFEIT_OF_LOST_ENTRY]);
  const base = { offence, playerPubkey: pub }, signed = { outcome: accused.score ? DELIVERED : FAILED, score: accused.score }, replayed = accused.score ? { outcome: FAILED, score: 0 } : { outcome: DELIVERED, score: 25 };
  const contradictedRunId = toHex(runId(body(accused.player, accused.score, 0, accused.run)));
  const held = offence === REPLAY_CONTRADICTS ? { ...base, signed, replayed, contradictedRunId } : offence === AUDIT_CONTRADICTED ? { ...base, proof: { entryId: entryId(accused.e) }, replayed, contradictedRunId }
    : offence !== OFF_TABLE_CLAIM ? base : { offence, spends: some(reals, 1).map((x) => (rnd(4) ? claim(x.e) : feeClaim(x.e))), ...(rnd(2) ? { leftMsat: BigInt(pick([1, 7, 1_500_000])) }
      : { truth: some(reals, 1).map((x) => ({ pubkey: x.e.playerPubkey, outcome: x.score ? DELIVERED : FAILED, score: x.score })) }) };
  const late = rnd(3) === 0 ? { tip: 10, capAt: 5 } : { tip: 1, capAt: 5 };
  return { seed, round, held, accused, reals, liars, late, tells, full: (t) => (i) => (i < 7 ? reals.map((x) => x.rowAt(t)) : []), stored: (t) => (o) => o.outIdx >= 50n || reals.some((x) => x.e.stakeLockOutpoint.outIdx === o.outIdx && x.held > t) };
};
const searched = async (seed) => {
  const w = worldOf(seed), faults = [], count = { built: 0, waits: 0, unheard: 0, alone: 0 };
  let now = 0;
  const spy = {}, make = (answer, more = {}) => signer((i) => answer(i), { round: w.round, stored: (o) => w.stored(now)(o), ...w.late, ...more });
  let telling;
  const x = make((i) => telling.answer(i), { spy });
  const read = async (t, who, said, ask) => {
    now = t; telling = said;
    const want = await make(w.full(t))(w.held), got = await ask(w.held);
    if (got.why) { count.waits++; if (want.losses) count.alone++; return null; }
    count.built++;
    if (!said.heard) { count.unheard++; return null; }
    if (JSON.stringify(got) !== JSON.stringify(want)) faults.push([`${who} at ${t}`, w.held.offence, got.losses, want.why || want.losses]);
    return JSON.stringify(got);
  };
  const first = w.tells(0), other = w.tells(0), later = w.tells(1);
  const a = await read(0, 'x', first, x);
  if (a) {
    // EVERY SET OF THE UNSURE ENTRIES gives the table that was built, not only the one that is true in this round
    const unsure = spy.read.filter((e) => e.unsure).slice(0, 6), listOf = (n) => { const l = spy.read.filter((e) => !e.unsure || (unsure.indexOf(e) >= 0 && n & (1 << unsure.indexOf(e)))); return [...l.filter((e) => e.outcome), ...l.filter((e) => !e.outcome)]; };
    const of = (n) => { const o = arbiter.slashLosses({ ...spy.asked, entries: listOf(n) }); return o.ok ? [...o.losses].sort().join() : o.why; };
    // without the named player's entry there is no table at all: no other one, where no player is owed
    const built = JSON.parse(a).losses.map(([k, v]) => `${k},${v}`).join(), refused = 'that proof names a player the round has no entry for';
    for (let n = 0; n < 1 << unsure.length; n++) if (of(n) !== built && !(of(n) === refused && !arbiter.canOwe(w.held))) faults.push([`a set of ${unsure.length} unsure entries`, w.held.offence, built, of(n)]);
  }
  const b = await read(0, 'y', other, make((i) => telling.answer(i)));
  if (a && b && a !== b) faults.push(['two signers', w.held.offence, a, b]);
  await read(1, 'x again', later, x);
  await read(1, 'z', later, make((i) => telling.answer(i)));
  return { faults, count };
};

test('a search over random rounds: no signer builds another table than the honest one, no two signers two tables, and no set of unsure entries gives another', async () => {
  // SLASH_SEARCH=20000: that many rounds, with their numbers
  const from = Number(process.env.SLASH_SEARCH_FROM || 1), n = Number(process.env.SLASH_SEARCH || 300);
  const sum = { built: 0, waits: 0, unheard: 0, alone: 0 }, wrong = [], kinds = {};
  for (let seed = from; seed < from + n; seed++) {
    const { faults, count } = await searched(seed);
    for (const k of Object.keys(sum)) sum[k] += count[k];
    for (const f of faults) { wrong.push([seed, ...f]); const k = `${f[0].replace(/ \d+ unsure| at \d/, '')}, ${f[1]}`; kinds[k] = (kinds[k] || 0) + 1; }
  }
  if (process.env.SLASH_SEARCH) console.log(JSON.stringify({ rounds: n, ...sum, wrong: wrong.length, kinds }, null, 1));
  assert.deepEqual(wrong.slice(0, 5), []);
  assert.ok(sum.built > n, `most readings build: ${JSON.stringify(sum)}`);
});

test('kanban #6134: a closing over the entries a table counted reads the table\'s losses, at every offence; what no seat shows is a wait, and a rule that reads nothing is said apart', async () => {
  const names = (list) => list.map((e) => ({ entryId: idOf(e), runId: e === LOST ? toHex(runId(body(6, 0, 0))) : runOf(e), finalProven: true }));
  for (const [name, held] of Object.entries(HELD)) {
    const spy = {}, rows = [...ROWS, ...(held.also ? [held.also] : [])];
    await signer(seats(0, 0, null, () => rows), { spy })(held);
    const over = (entries, more = {}) => spy.over({ contract, rid: ROUND, held, entries, shown: [], settled: true, ...more });
    const got = await over(names([A, B, C, ...(held.also ? [LOST] : [])]));
    assert.ok(got.ok, `${name}: ${got.why}`);
    assert.deepEqual([...got.losses].map(([k, v]) => [k, String(v), toHex(got.entryIds.get(k))]).sort(), honest[name].losses, name);
    const lacks = await over([...names([A]), { entryId: idOf(entry(9)), runId: null, finalProven: false }]);
    assert.deepEqual([lacks.ok, lacks.unreadable, /not shown here/.test(lacks.why), lacks.missing], [false, undefined, true, [idOf(entry(9))]], name);
    assert.deepEqual(got.bytes.map((b) => toHex(b.entryId)).sort(), names([A, B, C, ...(held.also ? [LOST] : [])]).map((e) => e.entryId).sort(), 'the bytes of each entry it read');
    if (name !== AUDIT_CONTRADICTED) continue;
    // THE RUN AN AUDIT CONTRADICTS IS READ OFF THE ENTRIES THE CLOSING NAMES, not off a row this seat alone may have: with none of them it cost nobody anything
    const without = await over(names([A, B]));
    assert.deepEqual([without.ok, without.losses.size], [true, 0]);
  }
  // A SECOND ENTRY OF THE ACCUSED PLAYER, counted in the round: neither a table nor a closing takes it for a harmed player's (kanban #6136)
  for (const second of [entry(3, 1000n, 1), entry(3, 1000n, 2)]) {
    const spy = {}, held = HELD[REPLAY_CONTRADICTS], rows = [...ROWS, row(second)];
    const table = await signer(seats(0, 0, null, () => rows), { spy })(held);
    const got = await spy.over({ contract, rid: ROUND, held, entries: [...names([A, B, C]), { entryId: idOf(second), runId: null, finalProven: false }], shown: [], settled: true });
    assert.ok(got.ok, got.why);
    assert.equal(got.losses.has(toHex(C.playerPubkey)), false);
    assert.deepEqual([...got.losses].map(([k, v]) => [k, String(v), toHex(got.entryIds.get(k))]).sort(), table.losses);
  }
  // NO COUNTED ENTRY AND NOTHING PROVEN: what the rule says of a forfeit over an empty round
  const spy = {}, held = HELD[FORFEIT_OF_LOST_ENTRY];
  await signer(seats(0, 0, null, () => ROWS), { spy })(held);
  const empty = await spy.over({ contract, rid: ROUND, held, entries: [], shown: [], settled: false });
  assert.deepEqual([empty.ok, empty.unreadable], [false, true], empty.why);
  assert.deepEqual([...(await spy.over({ contract, rid: ROUND, held: {}, entries: [], shown: [], settled: true })).losses], [], 'an offence nobody lost by');
});

test('ruling A: an off-table claim\'s losses in a closing are over the entries it names and no other: what a judge\'s own store made of the claim changes nothing', async () => {
  const names = (list) => list.map((e) => ({ entryId: idOf(e), runId: e === D ? null : runOf(e), finalProven: e !== D })), D = entry(8), key = toHex(refundKeyOf(D.playerPubkey));
  const spends = [A, B].map((e) => ({ ...claim(e), outputs: [{ kind: 'outgoing', refund_pk: key, claim_pk: key, amount_msat: 1_500_000 }] })), none = new Set();
  const held = (leftMsat, payees = { nodeKeys: none, donationKeys: none, reserveKeys: none }) => ({ offence: OFF_TABLE_CLAIM, spends, leftMsat, ...(payees ? { payees } : {}) });
  const spy = {}, rows = [...ROWS, row(D)];
  await signer(seats(0, 0, null, () => rows), { spy })(HELD[OFF_TABLE_CLAIM]);
  const read = async (h, entries) => { const got = await spy.over({ contract, rid: ROUND, held: h, entries: names(entries), shown: [], settled: true }); assert.ok(got.ok, got.why); return [...got.losses].map(([k, v]) => [k, String(v)]).sort(); };
  const said = await read(held(1_500_000n, null), [A, B, C]);
  assert.ok(said.length > 0);
  // one judge's store holds D's entry, and to it nothing left the round; another's does not
  for (const left of [0n, 1_500_000n]) assert.deepEqual(await read(held(left), [A, B, C]), said, `the judge read ${left}`);
  assert.deepEqual(await read(held(1_500_000n), [A, B, C, D]), await read(held(0n, null), [A, B, C, D]), 'D in the round: the claim paid one of its players');
});

// ---- A LATER PROOF OF A ROUND (kanban #6136): the arbitration tool's `handle`, after the slash of an earlier proof corrected a run; its chain and judges are stubbed
// ARBITER_TOOL: the same cases against another copy of the service (the base of a change)
const service = readFileSync(process.env.ARBITER_TOOL || new URL('../tools/arbiter.mjs', import.meta.url), 'utf8');
const handling = service.slice(service.indexOf('async function announcedFor('), service.indexOf('// WHERE A SLASH\'S RESERVES MAY GO'));
/** One proof the tool handles against node `accused` over its bond of `bondSats`, after the slashes in `handled`: { kept (what it records), pays } of the slash it posts, or { why }. */
const tool = async (answer, held, { round, handled = {}, bondSats, payoutShares = null, accused = 0 }) => {
  const census = nodes.slice(0, 9).map((pubkey, i) => ({ pubkey, nodeSigned: false, roles: ['audit'], bondSats: 100_000n, operatorId: `o${i}`, txid: b32(i), vout: 0, advert: { endpoint: `ws://node${i}` } }));
  const audit = held.offence === AUDIT_CONTRADICTED;
  const verdict = { ...held, slashed: true, ...(audit ? { proof: { ...held.proof, contradictedRunId: fromHex(held.contradictedRunId) } } : {}) };
  const env = { ...arbiter, toHex, fromHex, decodeEntryContract, entryIdOf: entryId, runId, decodePlayerResult, splitSignedResult, checkAddressAnnouncement, newerAnnouncement, endpointOf, dialEntryOf, parseRoutes, routed,
    decodeFraudProof: () => ({ evidence: null, contract: null, entry: new Uint8Array(0), bundle: null }), fraudProofHash: () => b32(1), decodeRoundContract: () => ({ ...round, censusRoot: b32(4) }), roundIdOf: () => ROUND,
    readEvidence: () => ({ kind: audit ? 'audit' : held.offence === TWO_RESULTS ? 'double' : 'result', proof: { nodePubkey: nodes[accused], roundId: ROUND, entryId: held.proof?.entryId || b32(2), playerPubkey: held.playerPubkey } }),
    seats: ['http://configured'], network: 'regtest', env: {}, fetch: null, verifySig: () => false, peerEndpointRefusal: () => null, contractCheck: { check: async () => ({ ok: true }) }, LOOKBACK: 1, cache: null, keep: () => {}, state: { handled, intents: {} },
    get: async (url) => (url.endsWith('/address-announcements') ? { announcements: [] } : new Uint8Array(1)),
    auditRunFetch: () => async (url) => { const said = answer(Number(/node(\d)/.exec(url)[1])); if (!said) throw new Error('no answer'); return { ok: true, json: async () => ({ entries: said }) }; },
    censusAt: async () => ({ ok: true, root: b32(4), entries: census, tip: 10, view: { blocks: [], firstHeight: 0 } }), blocksOver: async () => ({ blocks: [], firstHeight: 0 }), headersFrom: async () => ({ headers: [], firstHeight: 0 }), MAX_HEADERS: 1,
    rpc: async () => ({ value: Number(bondSats) / 1e8, scriptPubKey: { hex: '00' }, txid: 'x' }), beaconFromChain: () => ({ ok: true, hash: b32(5) }), committeeSeedFromBeacon: () => ({ ok: true, seed: b32(5) }),
    drawCommittee: () => census, slotsForRole: () => 7, coreForRound: () => null, hostedPlugins: () => [], hostedApps: async () => [], windowsOf: () => ({ finalAfterMs: FINAL_AFTER }), auditEligible, auditVrf: null,
    judgeProof: async () => verdict, judgeAuditProof: async () => verdict, judgeDoubleProof: () => verdict, payoutRuleOfRound: () => ({ ok: true, payoutShares }), set: { members: [], k: 0 }, PATH_B_FEE_SATS: 2000n,
    buildSlash: (x) => { const owed = arbiter.slashLosses(x); return owed.ok ? { ok: true, truth: owed.truth, built: { amounts: { escrow: x.bond.value - x.feeSats } }, distribution: slashDistribution({ escrowSats: x.bond.value - x.feeSats, roundId: x.roundId, contract: x.contract, losses: owed.losses, paid: x.paid }) } : owed; },
    memberSign: () => null, assemble: () => ({ ok: true, hex: '00', signers: [] }), post: async () => ({ ok: true, txid: 'ab' }) };
  const handle = new Function(...Object.keys(env), `${handling}\nreturn handle;`)(...Object.values(env));
  let got; try { got = await handle(toHex(b32(1)), new Map([['http://configured', {}]])); } catch (e) { return { why: e.message }; }
  return got.posted ? { kept: got, pays: got.players.map((p) => [p.key, p.msat, p.entry]).sort() } : { why: got.why };
};
// the offences the tool itself judges, against one of the round's entries
const against = (x, offence) => ({ offence, playerPubkey: x.e.playerPubkey, ...(offence !== REPLAY_CONTRADICTS && offence !== AUDIT_CONTRADICTED ? {} : {
  replayed: x.score ? { outcome: FAILED, score: 0 } : { outcome: DELIVERED, score: 25 }, contradictedRunId: toHex(runId(body(x.player, x.score, 0, x.run))),
  ...(offence === AUDIT_CONTRADICTED ? { proof: { entryId: entryId(x.e) } } : { signed: { outcome: x.score ? DELIVERED : FAILED, score: x.score } }) }) });
const laterSearched = async (seed) => {
  const w = worldOf(seed), { pick } = searchOf(seed + 7_000_000);
  const final = w.reals.filter((x) => x.kinds[0] === 'final' && x.by[0].length === 7);
  if (!final.length) return null;
  const p = pick(final), bondSats = pick([2_500n, 100_000n]), round = w.round;
  const first = await tool(w.full(0), against(p, REPLAY_CONTRADICTS), { round, bondSats });
  if (!first.kept) return null;
  const handled = { ['11'.repeat(32)]: first.kept }, say = w.tells(0);
  // as often as not a further signer of the same false run
  const held = against(pick([p, w.accused]), pick([REPLAY_CONTRADICTS, REPLAY_CONTRADICTS, AUDIT_CONTRADICTED, TWO_RESULTS, 'TABLE_IS_NOT_F']));
  const got = await tool(say.answer, held, { round, handled, bondSats }), want = await tool(w.full(0), held, { round, handled, bondSats });
  // with every entry at every seat and a majority of the seats honest and answering, only a made-up entry is left to wait for
  const nothingToWaitFor = w.reals.every((x) => x.by[0].length === 7) && range(7).filter((i) => !w.liars.has(i) && say.answer(i)).length >= 4;
  const faults = [];
  if (got.kept && say.heard && JSON.stringify(got.pays) !== JSON.stringify(want.pays)) faults.push(['another table', got.pays, want.pays || want.why]);
  if (got.kept && got.pays.some(([, , id]) => !w.reals.some((x) => idOf(x.e) === id))) faults.push(['a made-up entry named', got.pays]);
  if (!got.kept && want.kept && nothingToWaitFor) faults.push(['held up', got.why]);
  return { faults, got, want, held };
};

test('a search over later proofs of a round: the tool posts the honest table or none, names no made-up entry, and waits for none where no honest entry is missing', async () => {
  // SLASH_LATER=5000: that many rounds, with their numbers
  const n = Number(process.env.SLASH_LATER || 300), sum = { rounds: 0, built: 0, pays: 0, waits: 0 }, wrong = [];
  for (let seed = 1; seed <= n; seed++) {
    const r = await laterSearched(seed);
    if (!r) continue;
    sum.rounds++;
    if (r.got.kept) { sum.built++; if (r.got.pays.length) sum.pays++; } else sum.waits++;
    for (const f of r.faults) wrong.push([seed, ...f]);
  }
  if (process.env.SLASH_LATER) console.log(JSON.stringify({ ...sum, wrong: wrong.length, kinds: wrong.reduce((o, [, k]) => ({ ...o, [k]: (o[k] || 0) + 1 }), {}) }));
  assert.deepEqual(wrong.slice(0, 5), []);
  assert.ok(sum.built * 2 > sum.rounds && sum.pays > n / 20, `most rounds build, and many pay: ${JSON.stringify(sum)}`);
});

test('an entry made up for the accused holds no later proof, whether an earlier proof paid their loss in full or in part', async () => {
  // player 3 ran 25 and claimed 30, player 1 claimed 40 over it: the proof against player 1 pays player 3, the one against player 3 owes nobody
  const round = { ...contract, minScore: 5 };
  const rows = [settledRow(entry(1), 40), settledRow(entry(2), 20), settledRow(entry(3), 30)];
  const ran = (player, score) => ({ player, score, run: 0, e: entry(player) });
  const answer = (few) => (i) => (i >= 7 ? [] : i < 2 ? few : rows);
  const first = await tool(answer(rows), against(ran(1, 40), REPLAY_CONTRADICTS), { round, bondSats: 100_000n });
  assert.deepEqual(first.pays?.map(([key]) => key), [toHex(b32(3))], first.why);
  const later = { ...against(ran(3, 30), REPLAY_CONTRADICTS), replayed: { outcome: DELIVERED, score: 25 } };
  // the second bond size pays player 3 700 of the 1,000 sat: the rest is owed by the other player's run, never by a proof against player 3
  for (const paid of [first, await tool(answer(rows), against(ran(1, 40), REPLAY_CONTRADICTS), { round, bondSats: 2_700n })]) {
    for (const few of [rows, [...rows, madeUp(3, 1000n, 50)]]) {
      const got = await tool(answer(few), later, { round, handled: { ['11'.repeat(32)]: paid.kept }, bondSats: 100_000n });
      assert.deepEqual(got.pays, [], got.why);
    }
  }
});

// the fee of a slash is 2,000 sat: a bond of 2,700 sat leaves 700 sat for a loss of 2,000
const inTurn = async (rows, held, proofs, made = []) => {
  const handled = {}, paid = [];
  for (let k = 0; k < proofs; k++) {
    const got = await tool((i) => (i >= 7 ? [] : i < 2 ? [...rows, ...made] : rows), held, { round: contract, handled, bondSats: 2_700n });
    assert.ok(got.kept, got.why);
    handled[String(k)] = got.kept;
    paid.push(...got.pays);
  }
  return paid;
};

test('a loss larger than one bond is paid by the later proofs, although an entry is made up for a stranger', async () => {
  const rows = [settledRow(entry(1), 20), settledRow(entry(2), 0), settledRow(entry(3), 30)];
  const paid = await inTurn(rows, HELD[REPLAY_CONTRADICTS], 4, [madeUp(30, 100_000n, 50)]);
  assert.deepEqual(paid.map(([key, msat]) => [key, msat]), ['700000', '700000', '600000'].map((msat) => [toHex(b32(1)), msat]));
});

test('the first proof of a round and the later ones name the same one of a player\'s two entries', async () => {
  let second = 9;
  while (idOf(entry(1, 1000n, second)) > idOf(A)) second++;
  const rows = [settledRow(A, 20), settledRow(entry(1, 1000n, second), 10), settledRow(entry(2), 0), settledRow(C, 30)];
  const paid = await inTurn(rows, HELD[REPLAY_CONTRADICTS], 3);
  assert.ok(paid.length > 1, 'a later proof pays too');
  assert.deepEqual([...new Set(paid.map(([, , id]) => id))], [idOf(A)]);
});

// players 2 and 3 ran false, the signers of the two runs overlapping in three of seven bonds, and player 3 is owed by player 2's run too
const twoFalseRuns = async (few, proofs, bondSats, rows, round) => {
  let handled = {};
  const spent = new Set(), paid = {};
  for (let pass = 0; pass < 4; pass++) for (const [k, p] of proofs.entries()) {
    if (handled[k] || spent.has(p.node)) continue;
    const got = await tool((i) => (i >= 7 ? [] : i < 2 ? [...rows, ...few] : rows), p.held, { round, handled, bondSats, payoutShares: [5000, 3000, 2000], accused: p.node });
    if (!got.kept) continue;
    handled[String(k)] = got.kept;
    spent.add(p.node);
    for (const [key, msat] of got.pays) paid[key.slice(0, 2)] = (paid[key.slice(0, 2)] || 0) + Number(msat);
  }
  return { bonds: spent.size, paid };
};

test('one entry made up for a player owed in part changes no bond and no amount over the proofs of two false runs', async () => {
  const entries = [[0, 1000n], [25, 2000n], [40, 1000n], [0, 2000n], [25, 2000n], [20, 2000n]].map(([score, sat], k) => ({ e: entry(k + 1, sat, k), player: k + 1, score, run: 0 }));
  const rows = entries.map((x) => settledRow(x.e, x.score)), round = { ...contract, minScore: 0 };
  const of = (x, score, signers) => signers.map((node) => ({ node, held: { ...against(x, REPLAY_CONTRADICTS), replayed: { outcome: score ? DELIVERED : FAILED, score } } }));
  const all = [...of(entries[1], 0, [0, 1, 2, 3, 4]), ...of(entries[2], 30, [2, 3, 4, 5, 6])];
  const { rnd } = searchOf(77);
  for (const bondSats of [2_300n, 2_600n]) {
    for (let order = 0; order < 12; order++) {
      const proofs = all.map((p) => [rnd(1e6), p]).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
      const honest = await twoFalseRuns([], proofs, bondSats, rows, round);
      assert.equal(honest.bonds, 7);
      assert.deepEqual(await twoFalseRuns([madeUp(3, 1000n, 50)], proofs, bondSats, rows, round), honest, `bond ${bondSats}, order ${order}`);
    }
  }
});
