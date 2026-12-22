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
import { encodeEntryContract, decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { encodeRerunResult, joinSignedRerun, rerunResultId } from '../../arena-protocol/src/rerun.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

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
  const settledRunOf = new Function('toHex', 'readAuditRun', 'joinAuditRuns', 'roundSeatKeys', 'auditRunFetch', 'fetch', 'round', 'urlOfSeat', 'auditEntries', `${cut}\nreturn settledRunOf;`)(
    toHex, arbiter.readAuditRun, arbiter.joinAuditRuns, () => keysHex, auditRunFetch, fetcher, { pubkey: b32(77), get: () => null }, (k) => urlOfKey.get(k), () => []);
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
// entry bytes that decode and that nothing can be computed from: a net stake under zero, and an order that does not encode again (limit price 0)
const overspent = row({ ...entry(0x0c), stakeMsat: 1n, feeMsat: 2n });
const order = row({ ...entry(0x0c), pick: 1, limitPrice: 1, orderExpiryMs: 0n });
const unwritable = { ...order, entry: order.entry.replace(/a900000001(?=0{16}$)/, 'a900000000') };
assert.equal(decodeEntryContract(fromHex(unwritable.entry)).limitPrice, 0);

// well-typed rows that are not an entry of this round under that id: left out, the next seat's row is used
const WRONG_ROW = {
  'an entry whose fee is above its stake, under its own id': { entries: [overspent, rowA, rowB] },
  'entry bytes that decode and do not encode again': { entries: [unwritable, rowA, rowB] },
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

test('changed entry bytes filed under their own new id never stop the reading or change an honest entry', async () => {
  let seed = 6096;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const tails = [{}, { pick: 1 }, { pick: 1, limitPrice: 5, orderExpiryMs: 9n }, { commit: b32(3) }, { items: [{ itemId: 'a', purchaseId: b32(1), ownerSig: new Uint8Array(64) }] }, { attempt: 1, bot: true }, { federationId: b32(9) }];
  const made = [], tried = { overspent: 0, unwritable: 0, taken: 0 };
  for (let n = 0; n < 4000; n++) {
    const bytes = encodeEntryContract({ ...entry(0x0c), stakeMsat: 1000n, feeMsat: 10n, donationMsat: 10n, ...tails[rnd(tails.length)] });
    // aimed at the stake, fee and donation (after 3 bytes of head and four 32-byte fields), at the last bytes (an order's price), or anywhere
    bytes[[131 + rnd(24), bytes.length - 1 - rnd(16), rnd(bytes.length)][rnd(3)]] = rnd(2) ? 0 : rnd(256);
    let id = rowA.id;
    try {
      const x = decodeEntryContract(bytes);
      if (x.feeMsat + x.donationMsat > x.stakeMsat) tried.overspent++;
      try { id = toHex(entryId(x)); tried.taken++; } catch { tried.unwritable++; }
    } catch { /* does not decode */ }
    made.push({ id, entry: toHex(bytes), results: rowA.results, reruns: rowA.reruns, finals: [] });
  }
  for (const [kind, n] of Object.entries(tried)) assert.ok(n > 0, `${kind} was tried`);
  const honest = count(HONEST), ids = new Set(honest.map((e) => e.entryId));
  assert.deepEqual(count({ entries: [...made, rowA, rowB] }).filter((e) => ids.has(e.entryId)), honest);
});

test('a second row of an entry id is left out and counted, and the first row taken stays', () => {
  const got = arbiter.readAuditRun({ entries: [{ ...rowA, entry: '00' }, rowA, rowB, { ...rowA, results: [] }] }, ROUND);
  assert.equal(got.left, 2);
  assert.deepEqual(got.entries.map((e) => e.id), [rowA.id, rowB.id]);
  assert.deepEqual(got.entries[0].results, rowA.results);
});

test('an answer of more than 4096 rows is no answer, and none of its rows is read', () => {
  assert.equal(arbiter.readAuditRun({ entries: Array(4096).fill(rowA) }, ROUND).left, 4095);
  const rows = Array(4097).fill(rowA);
  Object.defineProperty(rows, 0, { get: () => assert.fail('a row was read') });
  assert.equal(arbiter.readAuditRun({ entries: rows }, ROUND), null);
});

test('the rows of several seats together may pass 4096: every one is counted', async () => {
  const run = await read({ entries: Array.from({ length: 4096 }, (_, i) => row({ ...entry(0x0c), joinTick: i })) }, 1);
  assert.equal(run.length, 4096 + 2);
  assert.deepEqual(run.filter((e) => e.entryId === rowA.id || e.entryId === rowB.id), count(HONEST));
});
