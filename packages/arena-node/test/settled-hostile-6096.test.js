// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6096: one or two seats that answer GET /audit-run wrongly, taken first, must not change or stop the arbiter's reading of a settled round
// (settledRunOf cut from server.js, then settledEntries).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as arbiter from '../src/arbiter.js';
import { auditRunFetch } from '../src/round-auditor.js';
import { runId } from '../src/verdict.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { encodeRerunResult, joinSignedRerun, rerunResultId } from '../../arena-protocol/src/rerun.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const ROUND = b32(1), FINAL_AFTER = 1000n;
const secrets = [1, 2, 3, 4, 5, 6, 7].map((n) => b32(0x40 + n));
const committee = secrets.map((s) => schnorr.getPublicKey(s));
const keysHex = committee.map(toHex);
const contract = { gameVerifySlots: 7, settlementSlots: 7, federationId: b32(9), stakeMsat: 1000n };

const entry = (player, roundId = ROUND) => ({ roundId, playerPubkey: b32(player), sessionPubkey: b32(6), stakeCommitment: b32(7), stakeMsat: 1_000_000n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
  worldSecret: b32(0x5e), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0) });
const body = (e, outcome, score, i) => ({ roundId: e.roundId, playerPubkey: e.playerPubkey, outcome, score, transcriptHash: b32(0x71), simCoreHash: b32(0x73), nodePubkey: committee[i] });
const result = (e, outcome, score, i) => { const r = body(e, outcome, score, i); return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), secrets[i]))); };
const rerun = (e, i) => { const x = { contradictedRunId: runId(body(e, 'FAILED', 0, 0)), signedAtMs: 1500n, result: body(e, 'DELIVERED', 50, i) }; return toHex(joinSignedRerun(encodeRerunResult(x), schnorr.sign(rerunResultId(x), secrets[i]))); };
const final = (e, run, i) => toHex(signFinalSig({ roundId: e.roundId, entryId: entryId(e), runId: run, signerPubkey: committee[i], signedAtMs: 2000n }, (m) => schnorr.sign(m, secrets[i])));
const bytesOf = (e) => toHex(encodeEntryContract(e));
const row = (e, parts) => ({ id: toHex(entryId(e)), entry: bytesOf(e), results: [], reruns: [], finals: [], ...parts });

// A settled on the re-run, B on its first run; C is a well-formed entry of this round that only a dishonest seat lists
const A = entry(0x0a), B = entry(0x0b), C = entry(0x0c);
const rowA = row(A, { results: [0, 1, 2, 3, 4, 5, 6].map((i) => result(A, 'FAILED', 0, i)), reruns: [0, 1, 2, 3, 4].map((i) => rerun(A, i)),
  finals: [0, 1, 2, 3, 4].map((i) => final(A, runId(body(A, 'DELIVERED', 50, 0)), i)) });
const rowB = row(B, { results: [0, 1, 2, 3, 4, 5, 6].map((i) => result(B, 'FAILED', 0, i)), finals: [0, 1, 2, 3, 4].map((i) => final(B, runId(body(B, 'FAILED', 0, 0)), i)) });
const HONEST = { round: toHex(ROUND), entries: [rowA, rowB] };

const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const cut = src.slice(src.indexOf('const settledRunOf = async'), src.indexOf("  // OFFENCE (b)'S ROUND"));
/** The first `liars` seats answer `answer` and are taken first; the rest answer honestly. */
async function read(answer, liars) {
  let asked = 0;
  const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
  const fetcher = async (u) => {
    if (Number(/seat(\d)/.exec(u)[1]) < liars) { asked++; return new Response(text); }
    await wait(5);
    return new Response(JSON.stringify(HONEST));
  };
  const urlOfKey = new Map(keysHex.map((k, i) => [k, `http://seat${i}`]));
  const settledRunOf = new Function('toHex', 'readAuditRun', 'roundSeatKeys', 'auditRunFetch', 'fetch', 'round', 'urlOfKey', 'auditEntries', `${cut}\nreturn settledRunOf;`)(
    toHex, arbiter.readAuditRun, () => keysHex, auditRunFetch, fetcher, { pubkey: b32(77), get: () => null }, urlOfKey, () => []);
  const run = await settledRunOf(contract, ROUND);
  assert.equal(asked, liars, 'the dishonest seats were asked');
  return count(run);
}
const count = (run) => arbiter.settledEntries({ run, roundId: ROUND, contract, committee, finalAfterMs: FINAL_AFTER })
  .sort((a, b) => (a.entryId < b.entryId ? -1 : 1));

// a seat whose answer has a wrong type anywhere gave no answer, so the made-up entry it lists first does not come in either
const shaped = (bad) => ({ entries: [row(C), bad, rowB] });
const WRONG_SHAPE = {
  'a result that is not hex': shaped({ ...rowA, results: ['zz'] }),
  'a result of odd length': shaped({ ...rowA, results: ['abc'] }),
  'a result that is a number': shaped({ ...rowA, results: [5] }),
  'a result that is null': shaped({ ...rowA, results: [null] }),
  'results that are an object': shaped({ ...rowA, results: {} }),
  'results that are null': shaped({ ...rowA, results: null }),
  're-runs that are a number': shaped({ ...rowA, reruns: 5 }),
  'a re-run that is an object': shaped({ ...rowA, reruns: [{}] }),
  'finals that are a string': shaped({ ...rowA, finals: 'ab' }),
  'a final that is a list': shaped({ ...rowA, finals: [['ab']] }),
  'an entry in upper case': shaped({ ...rowA, entry: rowA.entry.toUpperCase() }),
  'an entry that is a number': shaped({ ...rowA, entry: 7 }),
  'no entry': shaped({ ...rowA, entry: undefined }),
  'an id that is a list': shaped({ ...rowA, id: [rowA.id] }),
  'no id': shaped({ ...rowA, id: undefined }),
  'a row that is null': shaped(null),
  'entries that are a number': { entries: 5 },
  'an answer that is null': null,
  'an answer that is not JSON': '{"entries":[',
};
// well-typed rows that are not the entry they are filed under: left out, the next seat's row is used
const WRONG_ROW = {
  'the right id with the entry bytes "00"': { entries: [{ ...rowA, entry: '00' }, rowB] },
  'a row with no lists': { entries: [{ id: rowA.id, entry: rowA.entry }, rowB] },
  'the right id with no entry bytes': { entries: [{ ...rowA, entry: '' }, rowB] },
  'the right id with another entry\'s bytes': { entries: [{ ...rowA, entry: rowB.entry }, rowB] },
  'an entry of another round under its own id': { entries: [row(entry(0x0d, b32(2))), rowA, rowB] },
  'a result among the finals and a re-run among the results': { entries: [{ ...rowA, results: [rowA.reruns[0]], reruns: [], finals: [rowA.results[0]] }, rowB] },
};

test('the honest reading: A settled on the re-run, B on its first run, both proven FINAL', async () => {
  const want = (e, outcome, score) => [toHex(entryId(e)), toHex(e.playerPubkey), toHex(runId(body(e, outcome, score, 0))), outcome, score, true];
  assert.deepEqual((await read(HONEST, 0)).map((e) => [e.entryId, toHex(e.playerPubkey), e.runId, e.outcome, e.score, e.finalProven]),
    [want(A, 'DELIVERED', 50), want(B, 'FAILED', 0)].sort());
});

for (const [name, answer] of Object.entries({ ...WRONG_SHAPE, ...WRONG_ROW })) {
  test(`one, then two seats answer with ${name}: the round reads as the honest seats give it`, async () => {
    const honest = await read(HONEST, 0);
    for (const liars of [1, 2]) assert.deepEqual(await read(answer, liars), honest, `${liars} dishonest of 7`);
    if (typeof answer !== 'string') assert.doesNotThrow(() => count(answer), 'read straight by settledEntries');
  });
}
