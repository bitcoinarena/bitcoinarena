// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SLASH'S ESCROW HOLDS A PART AND CLOSES ONCE (kanban #6134, spec/tla/slash-close/DESIGN.md): the version 2 bytes, the proofs of an entry, the spend every signer builds and
// the fraud rule. Real keys, real BIP-341 sighashes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { fromHex, taggedHash, toHex } from '../src/hash.js';
import { compareBytes } from '../src/bytes.js';
import { TEST_FEDERATION_ID } from '../src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../src/test-donation-sets.js';
import { donationSetId } from '../src/donation.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { entryFeeMsat } from '../src/fee.js';
import { encodeEntryContract, entryId, roundId as roundIdOf } from '../src/contracts.js';
import { encodePlayerResult } from '../src/result.js';
import { runOf } from '../src/rerun.js';
import { windowsOf } from '../src/window.js';
import { signFinalSig } from '../src/final-sig.js';
import { encodeLockSetCertificate, lockSetId, lockSetOf, lockSetSignatureId } from '../src/lock-set.js';
import { arbitrationCommitment } from '../src/arbitration-tx.js';
import { serializeSpend, tapSighash } from '../src/bond-spend.js';
import { parseTransaction } from '../src/tx.js';
import { carrierEscrowPegInId } from '../src/census-key.js';
import {
  RELEASE_OFF_TABLE, SLASH_UNSURE_MAX, closingPays, decodeSlashEscrowOutputs, decodeSlashPayoutTable, encodeSlashEscrowOutputs, encodeSlashPayoutTable, slashDistribution, slashEscrowOutputsId, slashHoldsOnEscrowSpend, slashOffenceId, slashPayoutTableId,
} from '../src/slash.js';
import { closingPaid, escrowSlices, escrowWitness, slashEscrowOutput, slashEscrowSpend } from '../src/slash-release.js';
import { ENTRY_PROOF_MAX_FINALS, NO_RUN, PROVEN_BY_FINALS, PROVEN_BY_LOCK_SET, decodeSlashEntryProof, encodeSlashEntryProof, entryProofId, entryProofStands } from '../src/slash-entry-proof.js';
import { tweakPoint } from '../../arena-node/src/curve.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
const person = (n) => { const secret = taggedHash('ARENA/test/SlashHeld', Uint8Array.of(n)); return { secret, key: schnorr.getPublicKey(secret) }; };
const byKey = (a, b) => compareBytes(a.key, b.key);

// ---- THE BYTES ----
const escrowScript = fromHex(`5120${'ee'.repeat(32)}`);
const plain = { networkId: b32(0x10), roundId: b32(0x51), proofId: b32(0x52), bondTxid: b32(0x66), bondVout: 0, entries: [{ entryId: b32(0xe1), playerPubkey: b32(0xa1), lossMsat: 1_000_000n }],
  reserves: [], marginMsat: 0n, marginOff: 'reserves', outputs: [{ value: 90_000n, script: escrowScript, pays: 'escrow' }] };
const heldPart = { version: 2, counted: [{ entryId: b32(0xe1), runId: b32(0x71), read: 'finals' }, { entryId: b32(0xe2), runId: NO_RUN, read: 'none' }], unsure: [b32(0xe3)], proofs: [b32(0xb1), b32(0xb2)], settled: true, heldSats: 80_000n, holdAll: false };
const heldTable = { ...plain, ...heldPart };
const HOLD_ALL = { ...heldTable, entries: [], counted: [], unsure: [], proofs: [], heldSats: 90_000n, holdAll: true };
const outs = { tableId: b32(0x61), loadHeight: 700, marginMsat: 5n, marginOff: 'players', outputs: plain.outputs };
const NO_ENTRY = { first: null, offence: b32(0x0f), proofs: [], proven: [], missing: [], entries: [] };
const closing = { ...NO_ENTRY, proofs: [b32(0xb1), b32(0xb2)], proven: [{ entryId: b32(0xe2), runId: b32(0x72), read: 'finals' }], entries: [{ entryId: b32(0xe2), playerPubkey: b32(0xa2), lossMsat: 7n }] };

test('version 1 tables and escrow outputs keep their bytes, and an object that names no version is one', () => {
  const v1 = encodeSlashPayoutTable(plain), h = (n, x) => x.toString(16).padStart(n, '0');
  assert.equal(v1[0], 1);
  assert.deepEqual(decodeSlashPayoutTable(v1), plain, 'the shape too: no field of version 2 on it');
  const v2 = encodeSlashPayoutTable(heldTable);
  assert.equal(toHex(v2.subarray(1, v1.length)), toHex(v1.subarray(1)), 'version 2 is version 1 and what follows');
  assert.equal(toHex(encodeSlashEscrowOutputs(outs)), `01${'61'.repeat(32)}${h(8, 700)}${h(16, 5)}01${h(4, 1)}${h(16, 90000)}0022${toHex(escrowScript)}03`);
  assert.deepEqual(decodeSlashEscrowOutputs(encodeSlashEscrowOutputs(outs)), outs);
  assert.throws(() => encodeSlashEscrowOutputs({ ...outs, closing }), /version 1 has no closing/);
});

test('a version 2 table reads back in its one encoding, field by field, and its id covers every field', () => {
  const h = (n, x) => x.toString(16).padStart(n, '0'), bytes = encodeSlashPayoutTable(heldTable);
  assert.equal(toHex(bytes.subarray(encodeSlashPayoutTable(plain).length)), `0002${'e1'.repeat(32)}${'71'.repeat(32)}02${'e2'.repeat(32)}${'00'.repeat(32)}000001${'e3'.repeat(32)}0002${'b1'.repeat(32)}${'b2'.repeat(32)}01${h(16, 80000)}00`);
  assert.deepEqual(decodeSlashPayoutTable(bytes), heldTable);
  assert.deepEqual(decodeSlashPayoutTable(encodeSlashPayoutTable(HOLD_ALL)), HOLD_ALL);
  const ids = [heldTable, { ...heldTable, counted: [] }, { ...heldTable, counted: [{ ...heldPart.counted[0], read: 'signatures' }, heldPart.counted[1]] }, { ...heldTable, unsure: [] }, { ...heldTable, proofs: [] }, { ...heldTable, settled: false }, { ...heldTable, heldSats: 1n }, HOLD_ALL, plain].map((t) => toHex(slashPayoutTableId(t)));
  assert.equal(new Set(ids).size, ids.length);
});

test('a version 2 table that contradicts itself is neither written nor read', () => {
  const bad = (over, why) => assert.throws(() => encodeSlashPayoutTable({ ...heldTable, ...over }), why);
  bad({ proofs: [b32(2), b32(1)] }, /not sorted/);
  bad({ proofs: [b32(1), b32(1)] }, /not sorted/);
  bad({ unsure: [b32(3), b32(3)] }, /not sorted/);
  bad({ counted: [heldPart.counted[0], heldPart.counted[0]] }, /not sorted/);
  bad({ heldSats: 90_001n }, /more than its escrow/);
  bad({ counted: [{ ...heldPart.counted[0], read: undefined }] }, /read by none, signatures, finals/);
  for (const e of [{ ...heldPart.counted[0], read: 'none' }, { ...heldPart.counted[1], read: 'signatures' }]) bad({ counted: [e] }, /exactly where it read one/);
  bad({ outputs: [{ value: 90_000n, script: escrowScript, pays: 'reserves' }] }, /more than its escrow/);
  bad({ settled: 1 }, /true or false/);
  for (const over of [{ entries: plain.entries }, { proofs: [b32(1)] }, { unsure: [b32(1)] }, { counted: heldPart.counted }, { settled: false }, { heldSats: 80_000n }]) assert.throws(() => encodeSlashPayoutTable({ ...HOLD_ALL, ...over }), /hold-all/);
  const ids = Array.from({ length: SLASH_UNSURE_MAX + 1 }, (_, i) => { const x = b32(0); x[30] = i >> 8; x[31] = i & 255; return x; });
  bad({ unsure: ids }, /at most 256 unsure/);
  // THE LARGEST HONEST ROUND: 256 entries, all unsure and as many proofs
  const wide = { ...heldTable, unsure: ids.slice(1), proofs: ids.slice(1), counted: ids.slice(1).map((entryIdOf) => ({ entryId: entryIdOf, runId: b32(9), read: 'finals' })) };
  assert.equal(decodeSlashPayoutTable(encodeSlashPayoutTable(wide)).counted.length, SLASH_UNSURE_MAX);
  // BYTES FROM OUTSIDE: a flag that is neither 0 nor 1, ids out of order, a byte too many
  const bytes = encodeSlashPayoutTable(heldTable), flag = bytes.slice(); flag[flag.length - 1] = 2;
  assert.throws(() => decodeSlashPayoutTable(flag), /one encoding/);
  const read = bytes.slice(); read[encodeSlashPayoutTable(plain).length + 2 + 64] = 3;
  assert.throws(() => decodeSlashPayoutTable(read), /read by none, signatures, finals/);
  const swapped = bytes.slice(), at = bytes.length - 1 - 8 - 1 - 64;
  swapped.set(b32(0xb2), at); swapped.set(b32(0xb1), at + 32);
  assert.throws(() => decodeSlashPayoutTable(swapped), /not sorted/);
  assert.throws(() => decodeSlashPayoutTable(Uint8Array.from([...bytes, 0])));
  assert.throws(() => decodeSlashPayoutTable(Uint8Array.of(3, ...bytes.subarray(1))), /version 1 or 2/);
});

test('an escrow spend names its closing: the first with its proofs and the entries they prove, a later one with the first and neither, or with what is missing and nobody paid', () => {
  const of = (c) => ({ version: 2, ...outs, closing: c });
  const later = { ...closing, first: b32(0x77), proofs: [], proven: [] }, lost = { ...later, missing: [b32(0xe2)], entries: [] };
  for (const c of [null, closing, later, lost]) assert.deepEqual(decodeSlashEscrowOutputs(encodeSlashEscrowOutputs(of(c))), of(c));
  assert.notEqual(toHex(slashEscrowOutputsId(of(null))), toHex(slashEscrowOutputsId(outs)));
  const h = (n, x) => x.toString(16).padStart(n, '0'), plainly = encodeSlashEscrowOutputs(of(null)), id = (n) => toHex(b32(n));
  assert.equal(toHex(encodeSlashEscrowOutputs(of(closing)).subarray(plainly.length - 1)), `01${id(0)}${id(0x0f)}0002${id(0xb1)}${id(0xb2)}0001${id(0xe2)}${id(0x72)}0200000001${id(0xe2)}${id(0xa2)}${h(16, 7)}`, 'field by field');
  const bad = (c, why) => assert.throws(() => encodeSlashEscrowOutputs(of(c)), why), [one] = closing.entries;
  bad({ ...later, proofs: closing.proofs }, /only the round's first closing names proofs/);
  bad({ ...later, proven: closing.proven }, /only the round's first closing names proofs/);
  bad({ ...closing, missing: [b32(0xe2)] }, /first closing names no missing entry/);
  bad({ ...lost, entries: closing.entries }, /names a missing entry pays no player/);
  bad({ ...closing, entries: [one, { ...one, entryId: b32(0xe3) }] }, /names a player once/);
  bad({ ...closing, entries: [{ ...one, entryId: b32(0xe3) }, { ...one, playerPubkey: b32(0xa3) }] }, /not sorted/);
  bad({ ...closing, proven: [closing.proven[0], closing.proven[0]] }, /not sorted/);
  assert.throws(() => decodeSlashEscrowOutputs(Uint8Array.of(3, ...encodeSlashEscrowOutputs(outs).subarray(1))), /version 1 or 2/);
});

test('an offence has one id: its name, its player and the run or the claim it is about, each alone makes another', () => {
  const x = { offence: 'REPLAY_CONTRADICTS', playerPubkey: b32(1), about: b32(2) }, id = (over = {}) => toHex(slashOffenceId({ ...x, ...over }));
  assert.equal(id(), id());
  const ids = [id(), id({ offence: 'AUDIT_CONTRADICTED' }), id({ playerPubkey: b32(2) }), id({ about: b32(3) }), id({ about: null }), id({ playerPubkey: null }), id({ playerPubkey: x.about, about: x.playerPubkey })];
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(id({ about: null }), id({ about: b32(0) }), 'an offence about no run has zeros there');
});

test('what a closing pays: all it names where there is enough, their shares where there is not, the odd msat one each, and nobody with nothing', () => {
  const e = (n, lossMsat) => ({ entryId: b32(0xe0 + n), playerPubkey: b32(0xa0 + n), lossMsat }), of = { ...NO_ENTRY, entries: [e(1, 100n), e(2, 200n), e(3, 1n)] };
  const pays = (haveMsat) => closingPays({ closing: of, roundId: b32(0x51), haveMsat }).map((x) => x.lossMsat);
  assert.deepEqual([pays(301n), pays(9_000n), pays(0n), pays(-5n)], [[100n, 200n, 1n], [100n, 200n, 1n], [], []]);
  for (const have of [1n, 2n, 150n, 300n]) {
    const got = closingPays({ closing: of, roundId: b32(0x51), haveMsat: have }), sum = got.reduce((a, x) => a + x.lossMsat, 0n);
    assert.equal(sum, have, 'every msat there is, and no more');
    assert.ok(got.every((x) => x.lossMsat <= of.entries.find((y) => y.entryId === x.entryId).lossMsat));
  }
  // THE SAME SHARES AS THE LOSS RULE GIVES, to the msat
  const big = [e(1, 1_001n), e(2, 777n), e(3, 5_003n)], rule = slashDistribution({ escrowSats: 1n, roundId: b32(0x51), contract: { slashRemainder: 'SPLIT' }, losses: new Map(big.map((x) => [toHex(x.playerPubkey), x.lossMsat])) });
  assert.deepEqual(closingPays({ closing: { ...of, entries: big }, roundId: b32(0x51), haveMsat: 1_000n }).map((x) => [toHex(x.playerPubkey), x.lossMsat]), [...rule.players]);
});

// ---- THE PROOFS OF AN ENTRY ----
const seats = Array.from({ length: 9 }, (_, i) => person(i + 1)), stranger = person(99);
const committee = seats.map((s) => s.key);
const contract = {
  protocolVersion: 42, networkId: b32(0x4e), configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: b32(1), startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 600, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 100, rankNumerator: 3, rankDenominator: 4, nodes: committee.slice(0, 7),
};
const ROUND = roundIdOf(contract);
const entryOf = (n, round = ROUND) => ({ roundId: round, playerPubkey: b32(0xa0 + n), sessionPubkey: b32(0x0b), stakeCommitment: b32(0x0c), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0, worldSecret: b32(n),
  vssSharesRef: new Uint8Array(32), stakePoint: fromHex('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), feePreimage: b32(0x20 + n), stakeLockOutpoint: { txid: b32(0x30 + n), outIdx: 0n }, feeLockOutpoint: { txid: b32(0x30 + n), outIdx: 1n }, claimKeyAttestationRef: new Uint8Array(32) });
const resultOf = (n, over = {}) => ({ roundId: ROUND, playerPubkey: b32(0xa0 + n), outcome: 'DELIVERED', score: 900, transcriptHash: b32(0x44), simCoreHash: b32(1), nodePubkey: committee[0], ...over });
const finalBy = (s, entry, run, at = windowsOf(contract).finalAfterMs + 1n) => signFinalSig({ roundId: ROUND, entryId: entryId(entry), runId: run, signerPubkey: s.key, signedAtMs: at }, (d) => schnorr.sign(d, s.secret));
const finalsProof = ({ n = 1, by = seats.slice(0, 5), result = resultOf(n), entry = entryOf(n), finals = by.map((s) => finalBy(s, entry, runOf(result))) } = {}) => encodeSlashEntryProof({ kind: PROVEN_BY_FINALS, entry: encodeEntryContract(entry), result: encodePlayerResult(result), finals });
const certificateOf = (entries, by = seats.slice(0, 5)) => {
  const set = lockSetOf({ roundId: ROUND, entries }), atMs = contract.entryCloseMs + 10n;
  return encodeLockSetCertificate({ set, sigs: [...by].sort(byKey).map((s) => ({ key: s.key, atMs, sig: schnorr.sign(lockSetSignatureId({ setId: lockSetId(set), atMs }), s.secret) })) });
};
const setProof = (n, entries, by) => encodeSlashEntryProof({ kind: PROVEN_BY_LOCK_SET, entry: encodeEntryContract(entryOf(n)), certificate: certificateOf(entries, by) });
const stands = (bytes, over = {}) => entryProofStands(decodeSlashEntryProof(bytes), { roundId: ROUND, contract, committee, headToHead: true, verify, ...over });

test('five FINALs on an entry\'s run prove it, and its id is of the round, the entry and the run, not of the signatures', () => {
  const one = finalsProof(), other = finalsProof({ by: seats.slice(4, 9) }), all = finalsProof({ by: seats });
  for (const p of [one, other, all]) assert.deepEqual(stands(p), { ok: true });
  const ids = [one, other, all].map((p) => toHex(decodeSlashEntryProof(p).id));
  assert.deepEqual(ids, Array(3).fill(toHex(entryProofId({ roundId: ROUND, entryId: entryId(entryOf(1)), runId: runOf(resultOf(1)) }))));
  assert.notEqual(toHex(decodeSlashEntryProof(finalsProof({ result: resultOf(1, { score: 901 }) })).id), ids[0], 'another run, another proof');
  assert.notEqual(toHex(one), toHex(other));
});

test('no proof: four FINALs, one seat five times, a stranger, one signed early, another player\'s run, another round', () => {
  const e = entryOf(1), run = runOf(resultOf(1)), four = seats.slice(0, 4).map((s) => finalBy(s, e, run));
  assert.match(stands(finalsProof({ by: seats.slice(0, 4) })).why, /4 of 5/);
  assert.match(stands(finalsProof({ finals: [...four, finalBy(seats[0], e, run, windowsOf(contract).finalAfterMs + 2n)] })).why, /4 of 5/);
  assert.match(stands(finalsProof({ finals: [...four, finalBy(stranger, e, run)] })).why, /4 of 5/);
  assert.match(stands(finalsProof({ finals: [...four, finalBy(seats[5], e, run, windowsOf(contract).finalAfterMs - 1n)] })).why, /4 of 5/);
  assert.match(stands(finalsProof({ result: resultOf(2) })).why, /another player's/);
  assert.match(stands(finalsProof(), { roundId: b32(7) }).why, /another round/);
  assert.match(stands(finalsProof({ entry: entryOf(1, b32(7)) })).why, /that entry is of another round/, 'though the run and its FINALs are of this one');
  assert.match(stands(finalsProof({ finals: seats.slice(0, 5).map((s) => finalBy(s, entryOf(2), run)) })).why, /0 of 5/, 'FINALs on another entry');
});

test('the round\'s lock-set certificate proves an entry it names, without a run, and only in a round that certifies one', () => {
  const ids = [1, 2].map((n) => entryId(entryOf(n)));
  const p = setProof(1, ids);
  assert.deepEqual(stands(p), { ok: true });
  assert.equal(toHex(decodeSlashEntryProof(p).id), toHex(entryProofId({ roundId: ROUND, entryId: ids[0] })));
  assert.equal(decodeSlashEntryProof(p).runId, null);
  assert.match(stands(setProof(3, ids)).why, /does not name that entry/);
  assert.match(stands(setProof(1, ids, seats.slice(0, 4))).why, /4 good committee signatures, 5 needed/);
  assert.match(stands(p, { headToHead: false }).why, /certifies no lock set/);
});

test('an unknown kind is refused, as is a proof of another version or with a byte too many; the largest honest one reads', () => {
  const p = finalsProof(), at = (i, v) => { const x = p.slice(); x[i] = v; return x; };
  for (const kind of [0, 3, 4]) assert.throws(() => decodeSlashEntryProof(at(1, kind)), /no entry proof of kind/);
  assert.throws(() => encodeSlashEntryProof({ kind: 3, entry: encodeEntryContract(entryOf(1)) }), /no entry proof of kind/);
  assert.throws(() => decodeSlashEntryProof(at(0, 2)), /version 1/);
  assert.throws(() => decodeSlashEntryProof(Uint8Array.from([...p, 0])));
  assert.throws(() => finalsProof({ finals: Array(ENTRY_PROOF_MAX_FINALS + 1).fill(finalBy(seats[0], entryOf(1), b32(1))) }), /at most 9/);
  const many = [entryId(entryOf(1)), ...Array.from({ length: 255 }, (_, i) => taggedHash('x', Uint8Array.of(i)))];
  assert.deepEqual(stands(setProof(1, many, seats)), { ok: true });
});

// ---- THE SPEND EVERY SIGNER BUILDS ----
const A = [1, 2, 3, 4].map((n) => person(20 + n)), B = [1, 2, 3, 4].map((n) => person(30 + n));
const panels = { panelA: A.map((p) => p.key), panelB: B.map((p) => p.key) };
const output = slashEscrowOutput({ ...panels, censusKey: person(50).key, fallbackBlocks: 24 }, { tweakPoint });
const fedA = 'fa'.repeat(32), ESCROW = 200_000n, CLOSE = 1_900_000_000;
const ROOM = [{ federation: fedA, status: 'OPEN', reserveKey: 'k', reserveSats: '0', exposureCapSats: '100000000' }];
const p2tr = (n) => fromHex(`5120${toHex(b32(n))}`);
const carriers = [1, 2].map((n) => ({ key: toHex(A[n].key), federation: fedA, script: p2tr(n), bondSats: 1_000_000n }));
const E1 = { entryId: b32(0xe1), playerPubkey: b32(0xa1), lossMsat: 1_000_000n }, E2 = { entryId: b32(0xe2), playerPubkey: b32(0xa2), lossMsat: 101_000_000n };
const tableOf = (over = {}) => ({ ...plain, ...heldPart, entries: [E1], outputs: [{ value: ESCROW, script: output.script, pays: 'escrow' }], heldSats: 150_000n, ...over });
const v1Of = () => { const { version, counted, unsure, proofs, settled, heldSats, holdAll, ...t } = tableOf(); return t; };
const inputs = (table, over = {}) => ({ path: 'release', escrow: { txid: b32(0x99), vout: 1, value: ESCROW }, output, table, tableId: slashPayoutTableId(table), loadHeight: 700, carriers, playersFederation: fedA, federations: ROOM, rate: 2n, panels, fallbackBlocks: 24, ...over });
const first = (entries = [E2], over = {}) => ({ ...NO_ENTRY, proofs: [b32(0xb1)], proven: [{ entryId: b32(0xe2), runId: b32(0x72), read: 'finals' }], entries, ...over });
const paysOf = (b) => b.outputs.outputs.map((o) => [o.pays, o.value]);
const total = (b, pays) => b.outputs.outputs.filter((o) => o.pays === pays).reduce((a, o) => a + o.value, 0n);
const asSpend = (b, value) => ({ value, ...b.outputs });
const ok = (b) => { assert.equal(b.ok, true, b.why); return b; };

test('before the closing the escrow keeps the held part: the reserves get what is past it, and the fee and margins come off their part first', () => {
  const b = ok(slashEscrowSpend(inputs(tableOf())));
  assert.equal(total(b, 'player_carrier'), 1_000n);
  assert.equal(total(b, 'escrow'), 150_000n);
  assert.equal(total(b, 'reserves'), ESCROW - 151_000n - b.feeSats);
  assert.deepEqual([b.outputs.version, b.outputs.closing, b.spend.tx.locktime], [2, null, 0]);
  const tight = ok(slashEscrowSpend(inputs(tableOf({ heldSats: 199_000n }))));
  assert.equal(total(tight, 'reserves'), 0n);
  assert.equal(total(tight, 'escrow'), 199_000n - tight.feeSats, 'with no part of the reserves the fee comes off the held rest, never off a player');
  assert.equal(slashEscrowSpend(inputs(tableOf({ entries: [], heldSats: ESCROW }))).due, false, 'nothing but the held part: no spend');
});

test('the closing pays what its entries lost, beside what the table still owes, and the reserves the rest, at its lock time', () => {
  const b = ok(slashEscrowSpend(inputs(tableOf(), { closing: first(), lockTime: CLOSE - 1 })));
  assert.equal(total(b, 'player_carrier'), 102_000n);
  assert.equal(total(b, 'reserves'), ESCROW - 102_000n - b.feeSats);
  assert.equal(total(b, 'escrow'), 0n);
  assert.equal(b.spend.tx.locktime, CLOSE - 1);
  assert.deepEqual(b.outputs.closing, first());
  assert.deepEqual(decodeSlashEscrowOutputs(b.bytes), b.outputs);
  const { remaining, spends: [cut] } = escrowSlices({ table: tableOf(), spends: [asSpend(b, ESCROW)] });
  assert.deepEqual([remaining, cut.flatMap((c) => c.slices.map((x) => x.msat))], [[], [1_000_000n, 101_000_000n]]);
});

test('a player owed by the table and by the closing gets both, once', () => {
  const b = ok(slashEscrowSpend(inputs(tableOf(), { closing: first([{ ...E1, lossMsat: 5_000_000n }]), lockTime: CLOSE - 1 })));
  assert.equal(total(b, 'player_carrier'), 6_000n);
  const [cut] = escrowSlices({ table: tableOf(), spends: [asSpend(b, ESCROW)] }).spends;
  assert.deepEqual(cut.flatMap((c) => c.slices), [{ entryId: E1.entryId, playerPubkey: E1.playerPubkey, msat: 6_000_000n }]);
});

test('a closing goes out with no carrier and no room; a later spend, no closing, carries it out; a second closing is refused', () => {
  const c = ok(slashEscrowSpend(inputs(tableOf(), { carriers: [], federations: [], closing: first(), lockTime: CLOSE - 1 })));
  assert.deepEqual(paysOf(c), [['escrow', ESCROW - c.feeSats]]);
  const left = ESCROW - c.feeSats, after = { spends: [asSpend(c, ESCROW)], escrow: { txid: b32(0x98), vout: 1, value: left } };
  const out = ok(slashEscrowSpend(inputs(tableOf(), after)));
  assert.equal(total(out, 'player_carrier'), 102_000n);
  assert.equal(total(out, 'reserves'), left - 102_000n - out.feeSats, 'nothing is held any more');
  assert.deepEqual([out.outputs.closing, out.spend.tx.locktime], [null, 0]);
  assert.match(slashEscrowSpend(inputs(tableOf(), { ...after, closing: first(), lockTime: CLOSE - 1 })).why, /has its closing/);
});

test('no readable loss: the closing pays nobody and the reserves take the rest; a rest below dust joins them, or the fee', () => {
  const hold = tableOf({ entries: [], counted: [], unsure: [], proofs: [], heldSats: ESCROW, holdAll: true });
  const b = ok(slashEscrowSpend(inputs(hold, { closing: first([], { proofs: [] }), lockTime: CLOSE - 1 })));
  assert.deepEqual(paysOf(b), [['reserves', ESCROW - b.feeSats]]);
  // THE CAP LEAVES 100 sat WITH NO ROOM: under dust they join the reserves' output; with no reserves' output they join the fee
  const capped = [{ ...ROOM[0], exposureCapSats: String((ESCROW - b.feeSats - 100n) * 5n / 4n) }];   // reserves are placed up to 80% of a cap
  const joined = ok(slashEscrowSpend(inputs(hold, { federations: capped, closing: first([], { proofs: [] }), lockTime: CLOSE - 1 })));
  assert.deepEqual(paysOf(joined), [['reserves', ESCROW - joined.feeSats]]);
  const noRoom = ok(slashEscrowSpend(inputs(tableOf(), { federations: [], closing: first([{ ...E2, lossMsat: (ESCROW - 1_000n - 900n) * 1000n }]), lockTime: CLOSE - 1 })));
  assert.equal(total(noRoom, 'escrow'), 0n);
  assert.equal(noRoom.feeSats, ESCROW - total(noRoom, 'player_carrier'));
  assert.equal(slashEscrowSpend(inputs(hold, { escrow: { txid: b32(0x99), vout: 1, value: 700n }, closing: first([]), lockTime: CLOSE - 1 })).spent, true, 'an escrow that cannot pay its closing');
});

test('a bond too small for its losses names what is owed and pays all it has past its fee and its table; what it paid follows from its outputs', () => {
  const E3 = { entryId: b32(0xe3), playerPubkey: b32(0xa3), lossMsat: 303_000_000n }, table = tableOf();
  const b = ok(slashEscrowSpend(inputs(table, { closing: first([E2, E3]), lockTime: CLOSE - 1 }))), left = (ESCROW - 1_000n - b.feeSats) * 1000n;
  assert.deepEqual(b.outputs.closing.entries, [E2, E3], 'the full amounts');
  assert.equal(total(b, 'player_carrier') + b.feeSats, ESCROW);
  const paid = closingPaid({ table, spends: [asSpend(b, ESCROW)] });
  assert.deepEqual(paid, closingPays({ closing: first([E2, E3]), roundId: table.roundId, haveMsat: left }));
  assert.equal(paid.reduce((a, e) => a + e.lossMsat, 0n), left);
  assert.ok(paid[0].lossMsat - left / 4n <= 1n && paid[1].lossMsat - (left * 3n) / 4n <= 1n, 'pro rata');
  const { spends: [cut], remaining } = escrowSlices({ table, spends: [asSpend(b, ESCROW)] });
  assert.deepEqual(remaining, [], 'the escrow owes nobody the rest: a later bond does');
  assert.equal(cut.flatMap((c) => c.slices).reduce((a, x) => a + x.msat, 0n), left + 1_000_000n);
  assert.deepEqual([closingPaid({ table, spends: [] }), closingPaid({ table: v1Of(), spends: [asSpend(b, ESCROW)] })], [[], []]);
});

test('a version 1 escrow gets the version 1 spend whatever closing is asked', () => {
  const t = v1Of(), before = ok(slashEscrowSpend(inputs(t))), asked = ok(slashEscrowSpend(inputs(t, { closing: first(), lockTime: CLOSE - 1 })));
  assert.equal(toHex(asked.bytes), toHex(before.bytes));
  assert.equal(toHex(asked.digest), toHex(before.digest));
  assert.deepEqual([before.bytes[0], asked.spend.tx.locktime], [1, 0]);
});

test('a table that holds nothing back has no closing: whatever is asked, its spend is the one without', () => {
  const t = tableOf({ heldSats: 0n }), plainly = ok(slashEscrowSpend(inputs(t))), asked = ok(slashEscrowSpend(inputs(t, { closing: first(), lockTime: CLOSE - 1 })));
  assert.equal(toHex(asked.digest), toHex(plainly.digest));
  assert.deepEqual([asked.outputs.closing, asked.spend.tx.locktime], [null, 0]);
});

// ---- THE FRAUD RULE ----
const judge = ({ table = tableOf(), tx, outputs, earlier = [], closeSec = CLOSE, value = ESCROW }) => {
  const id = slashPayoutTableId(table);
  const release = serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: b32(0x66), vout: 0, sequence: 1 }], outputs: [arbitrationCommitment(plain.proofId, 900, id), ...table.outputs], witnesses: [[new Uint8Array(64)]] });
  const chain = [], from = (raw, vout) => ({ txid: parseTransaction(raw).txid, vout });
  let at = from(release, table.outputs.length);
  const signed = (t, held) => {
    const body = { ...t, inputs: [{ ...t.inputs[0], ...at }] };
    const b = slashEscrowDigest(body, held);
    const signatures = new Map([...A.slice(0, 3), ...B.slice(0, 3)].map((p) => [toHex(p.key), schnorr.sign(b, p.secret)]));
    return serializeSpend({ ...body, witnesses: [escrowWitness({ escrow: output, path: 'release', ...panels, signatures })] });
  };
  let held = table.outputs.at(-1).value;
  for (const e of earlier) { const spend = signed(e.tx, held); chain.push({ spend, outputs: encodeSlashEscrowOutputs(e.said ?? e.outputs) }); at = from(spend, e.outputs.outputs.length); held = e.outputs.outputs.at(-1).value; }
  const spend = signed(tx, held), here = at, accused = A[0].key;
  const advert = { nodePubkey: accused, bondTxid: b32(0x77), bondVout: 1 };
  const proof = { roundId: table.roundId, playerPubkey: new Uint8Array(32), nodePubkey: accused, transcriptHash: id, signedResultId: parseTransaction(spend).txid, bondTxid: advert.bondTxid, bondVout: 1 };
  const pegInOf = (script) => ({ key: A[1].key, outpoint: here, federationId: b32(0xfe), signature: schnorr.sign(carrierEscrowPegInId({ tableId: id, outpoint: here, federationId: b32(0xfe), script }), A[1].secret) });
  return slashHoldsOnEscrowSpend({ proof, spend, outputs: encodeSlashEscrowOutputs(outputs), release, earlier: chain, prevouts: [{ value: held, script: output.script }], table: encodeSlashPayoutTable(table), pegInOf, isCarrier: () => true, closeSec, advert, verify });
};
const slashEscrowDigest = (tx, value) => tapSighash({ ...tx, prevouts: [{ value, script: output.script }], inputIndex: 0, leafHash: output.leaves.release });
const said = (b) => ({ tx: b.spend.tx, outputs: b.outputs });
/** An honest spend with its outputs changed, committed to again. */
const changed = (b, list, over = {}) => {
  const outputs = { ...b.outputs, ...over, outputs: list };
  return { outputs, tx: { ...b.spend.tx, outputs: [{ value: 0n, script: Uint8Array.from([0x6a, 64, ...outputs.tableId, ...slashEscrowOutputsId(outputs)]) }, ...list.map(({ value, script }) => ({ value, script }))] } };
};
const clean = (v) => assert.match(v.why, /answers to its table/);
const guilty = (v, why) => { assert.deepEqual([v.slashed, v.offence], [true, RELEASE_OFF_TABLE], v.why); assert.match(v.why, why); };

test('fraud rule: before the closing a spend that leaves less than held_sats is an offence, the honest one is none', () => {
  const b = ok(slashEscrowSpend(inputs(tableOf())));
  clean(judge(said(b)));
  const [carrier, reserve, back] = b.outputs.outputs;
  guilty(judge(changed(b, [carrier, { ...reserve, value: reserve.value + 1_000n }, { ...back, value: back.value - 1_000n }])), /to reserves where the table left/);
  for (const heldSats of [199_000n, 100n]) { const table = tableOf({ heldSats }); clean(judge({ table, ...said(ok(slashEscrowSpend(inputs(table)))) })); }
});

test('fraud rule: the closing pays its entries and leaves nothing held; one a block before the close can take is an offence', () => {
  const b = ok(slashEscrowSpend(inputs(tableOf(), { closing: first(), lockTime: CLOSE - 1 })));
  clean(judge(said(b)));
  guilty(judge({ ...said(b), closeSec: CLOSE + 1 }), /a block before the escrow's close/);
  const final = { ...b.spend.tx, inputs: [{ ...b.spend.tx.inputs[0], sequence: 0xffffffff }] };
  guilty(judge({ outputs: b.outputs, tx: final }), /a block before the escrow's close/);
  assert.equal(judge({ ...said(b), closeSec: null }).slashed, false, 'nobody is slashed on a close nobody read');
  const [carrier, reserve] = b.outputs.outputs;
  guilty(judge(changed(b, [{ ...carrier, value: carrier.value + 1n }, { ...reserve, value: reserve.value - 1n }])), /to players/);
});

test('fraud rule: a closing that names more than its escrow has answers to its table; its reserves get nothing', () => {
  const b = ok(slashEscrowSpend(inputs(tableOf(), { closing: first([{ ...E2, lossMsat: 900_000_000n }]), lockTime: CLOSE - 1 }))), [carrier] = b.outputs.outputs;
  clean(judge(said(b)));
  guilty(judge(changed(b, [{ ...carrier, value: carrier.value - 1_000n }, { value: 1_000n, script: p2tr(7), pays: 'reserves' }])), /to reserves/);
});

test('fraud rule: after the closing a spend answers to that closing\'s entries, a second closing is an offence', () => {
  const c = ok(slashEscrowSpend(inputs(tableOf(), { carriers: [], federations: [], closing: first(), lockTime: CLOSE - 1 })));
  const left = ESCROW - c.feeSats, next = inputs(tableOf(), { spends: [asSpend(c, ESCROW)], escrow: { txid: b32(0x98), vout: 1, value: left } });
  const out = ok(slashEscrowSpend(next));
  clean(judge({ ...said(out), earlier: [said(c)] }));
  const [carrier, reserve] = out.outputs.outputs;
  guilty(judge({ ...changed(out, [{ ...carrier, value: carrier.value + 1n }, { ...reserve, value: reserve.value - 1n }]), earlier: [said(c)] }), /to players/);
  guilty(judge({ ...changed(out, out.outputs.outputs, { closing: NO_ENTRY }), earlier: [said(c)] }), /second closing/);
  // AN ACCUSER CANNOT HIDE THE CLOSING: another list than the one that spend committed to, or none of it
  assert.match(judge({ ...said(out), earlier: [{ ...said(c), said: { ...c.outputs, closing: null } }] }).why, /not that escrow's spends in their order/);
});

test('fraud rule: a closing of an escrow that holds nothing back is an offence, and its entries owe nobody', () => {
  const table = tableOf({ heldSats: 0n }), b = ok(slashEscrowSpend(inputs(table))), none = NO_ENTRY;
  clean(judge({ table, ...said(b) }));
  guilty(judge({ table, ...changed(b, b.outputs.outputs, { closing: none }) }), /holds nothing back/);
  const [carrier, reserve] = b.outputs.outputs, more = [{ ...carrier, value: carrier.value + 101_000n }, { ...reserve, value: reserve.value - 101_000n }];
  guilty(judge({ table, ...changed(b, more), earlier: [] }), /to players/);
  guilty(judge({ table, ...changed(b, more, { closing: { ...none, entries: [E2] } }) }), /holds nothing back/);
  // AFTER SUCH A CLOSING its entries are still no debt of the escrow
  const left = ESCROW - 1_000n, unlawful = changed(b, [{ value: left, script: output.script, pays: 'escrow' }], { closing: { ...none, entries: [E2] } });
  const next = ok(slashEscrowSpend(inputs(table, { escrow: { txid: b32(0x98), vout: 1, value: left } }))), [player, rest] = next.outputs.outputs;
  clean(judge({ table, ...said(next), earlier: [unlawful] }));
  guilty(judge({ table, ...changed(next, [{ ...player, value: player.value + 101_000n }, { ...rest, value: rest.value - 101_000n }]), earlier: [unlawful] }), /to players/);
});

test('fraud rule: a version 1 escrow is judged as before, whatever its spend says of a closing', () => {
  const b = ok(slashEscrowSpend(inputs(v1Of())));
  clean(judge({ table: v1Of(), ...said(b) }));
  clean(judge({ table: v1Of(), ...changed(b, b.outputs.outputs, { version: 2, closing: { ...NO_ENTRY, entries: [E2] } }) }));
});
