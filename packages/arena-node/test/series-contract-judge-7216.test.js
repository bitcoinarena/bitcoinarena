// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE JUDGE CHECKS THE CONTRACT IT IS HANDED (kanban #7216). A series round's id is H(series_id || i) and does not hash the contract, so a proof's
// contract is held to the series (or to the round this seat holds) before any kind is judged on it: with another contract nobody is slashed, with
// the round's own contract an honest seat is let go and a guilty one is judged guilty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { entryId, roundId, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { seriesId, seriesTemplate, seriesRound, seriesIndexAt } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { computePayoutTable, netStakeMsat } from '../../arena-protocol/src/payout.js';
import { signSettlementAck, settlementAckId, encodeSettlementTable, settlementTableId, planTableBuild } from '../../arena-protocol/src/settlement-ack.js';
import { encodeSlashProof, joinTableSlashEvidence, joinDoubleSlashEvidence, encodeFraudProof } from '../../arena-protocol/src/slash.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { lockSettlement } from '../../arena-protocol/src/lock-settlement.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { createProofJudge } from '../src/proof-judge.js';
import { roundContractCheck, templateReader } from '../src/round-contract.js';
import { NEXTBLOCK, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(0x40 + n); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const committee = seats.map((s) => s.pubkey);
const FEES = { ppm: 1000n, baseMsat: 100n };
const TXID = b32(0x77), BOND = b32(0x55);
const base = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: b32(9),
  committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 0n, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 100, rankNumerator: 3, rankDenominator: 4, nodes: committee,
};
const TEMPLATE = seriesTemplate(base, seriesIndexAt(NETWORK_ID_REGTEST, 1790700000000));
const REAL = seriesRound(TEMPLATE, 7), ROUND = roundId(REAL);
const SERIES = toHex(REAL.seriesId);
const OTHER = { ...REAL, minScore: 600 };                      // the same round id, another score floor

const entries = [1, 2, 3, 4].map((n) => ({
  roundId: ROUND, playerPubkey: b32(0xa0 + n), sessionPubkey: b32(0x0b), stakeCommitment: b32(0x0c), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0,
  worldSecret: b32(n), vssSharesRef: new Uint8Array(32), stakePoint: secp256k1.getPublicKey(b32(0x10 + n), true), feePreimage: b32(0x20 + n),
  stakeLockOutpoint: { txid: b32(0x30 + n), outIdx: 0n }, feeLockOutpoint: { txid: b32(0x30 + n), outIdx: 1n }, claimKeyAttestationRef: new Uint8Array(32),
}));
const OUTCOMES = [['DELIVERED', 900], ['DELIVERED', 500], ['FAILED', 0], ['FORFEIT', 0]];

/** The table the seats settle by and acked, with the payouts F gives under `minScore`: the round's own floor is honest, another one is a false table. */
function ackedTable(minScore) {
  const inF = entries.map((e, i) => ({ entryId: entryId(e), pubkey: e.playerPubkey, outcome: OUTCOMES[i][0], score: OUTCOMES[i][1], stakeMsat: e.stakeMsat, feeMsat: e.feeMsat, donationMsat: e.donationMsat }));
  const f = computePayoutTable({ roundId: ROUND, entries: inF, minScore });
  const plan = lockSettlement({ roundId: ROUND, entries: inF, minScore, fees: FEES, contract: { ...REAL, minScore }, signerNodes: { gameVerify: committee, settlement: committee },
    locks: new Map(entries.map((e) => [toHex(e.playerPubkey), { outpoint: e.stakeLockOutpoint, amountMsat: netStakeMsat(e), refundPk: refundKeyOf(e.playerPubkey) }])),
    feeLocks: new Map(entries.map((e) => [toHex(e.playerPubkey), { outpoint: e.feeLockOutpoint, amountMsat: e.feeMsat, preimage: e.feePreimage }])) });
  assert.equal(plan.ok, true, plan.why);
  const idOf = new Map(entries.map((e) => [toHex(e.playerPubkey), entryId(e)]));
  const table = { roundId: ROUND, claimPk: refundKeyOf(b32(0xcc)), ...planTableBuild(plan, (c) => idOf.get(toHex(c.pubkey))),
    rows: f.activated.map((e, i) => ({ entryId: e.entryId, pubkey: e.pubkey, amountMsat: f.table[i].amountMsat, outcome: e.outcome, score: e.score })) };
  const ack = { roundId: ROUND, payoutTableId: settlementTableId(table), settlementTxid: TXID };
  return { table, ack, acks: seats.slice(0, 5).map((s) => signSettlementAck(ack, s.pubkey, (d) => schnorr.sign(d, s.secret))) };
}
const tableProof = ({ table, ack, acks }, contract) => encodeFraudProof({ contract: encodeRoundContract(contract), evidence: joinTableSlashEvidence(
  encodeSlashProof({ roundId: ROUND, playerPubkey: new Uint8Array(32), nodePubkey: seats[0].pubkey, transcriptHash: ack.payoutTableId, signedResultId: settlementAckId(ack), bondTxid: BOND, bondVout: 3 }),
  { signedAck: acks[0], acks: acks.slice(1), table: encodeSettlementTable(table), entries }) });
const HONEST = ackedTable(REAL.minScore), FALSE_TABLE = ackedTable(600);

/** The judge as server.js wires it, `check` its reading of whose contract that is. */
const judge = (check) => createProofJudge({ contractIs: check.check,
  committeeOf: () => ({ ok: true, committee }), seatingsOf: () => [committee],
  censusOf: () => ({ ok: true, entries: [{ pubkey: seats[0].pubkey, txid: BOND, vout: 3, advert: { nodePubkey: seats[0].pubkey } }] }),
  coreOf: () => null, beaconOf: () => ({ ok: false, why: 'not asked' }), replayRunOf: () => null,
  manifestOf: () => NEXTBLOCK.manifest,
  clientOf: async () => ({ fees: async () => FEES, txid: async () => TXID, bodyId: async () => TXID }),
});
const answer = (body, status = 200) => new Response(body, { status });
const LINE = seriesLineOf(TEMPLATE, encodeRoundContract);
// THE FOUR WAYS A SEAT CAN KNOW THE ROUND, and the one where it knows nothing
const KNOWS = {
  'the series held': () => roundContractCheck({ template: (id) => (id === SERIES ? TEMPLATE : null) }),
  'the series held with a cut before that round': () => roundContractCheck({ template: (id) => (id === SERIES ? { ...TEMPLATE, seriesCutFrom: 3 } : null) }),
  'the round held': () => roundContractCheck({ held: (rid) => (toHex(rid) === toHex(ROUND) ? REAL : null) }),
  'the series read from a seat': () => roundContractCheck({ fetchTemplate: templateReader({ seats: () => ['http://s'], fetchFn: async () => answer(LINE) }) }),
};

for (const [how, check] of Object.entries(KNOWS)) test(`${how}: honest acks beside another contract slash nobody, and beside the round's own neither`, async () => {
  assert.equal(toHex(roundId(OTHER)), toHex(ROUND), 'the id does not see the change');
  const j = judge(check());
  const other = await j(tableProof(HONEST, OTHER));
  assert.equal(other.verdict, false, other.why);
  assert.match(other.why, /not the round's/);
  const own = await j(tableProof(HONEST, REAL));
  assert.equal(own.verdict, false, own.why);
  assert.match(own.why, /not false on anything shown/, 'it was judged on the round\'s contract');
});

for (const [how, check] of Object.entries(KNOWS)) test(`${how}: the signer of a false table is judged guilty on the round's own contract`, async () => {
  const j = await judge(check())(tableProof(FALSE_TABLE, REAL));
  assert.equal(j.verdict, true, j.why);
});

test('the signer of two results is judged guilty, and his proof with another contract is not taken', async () => {
  const s = seats[0], p = b32(0xa1);
  const signed = [900, 700].map((score) => { const r = { roundId: ROUND, playerPubkey: p, outcome: 'DELIVERED', score, transcriptHash: b32(0x21), simCoreHash: REAL.simCoreHash, nodePubkey: s.pubkey };
    return { id: resultId(r), bytes: joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret)) }; }).sort((a, b) => (toHex(a.id) < toHex(b.id) ? -1 : 1));   // the lower id first, as the protocol names the pair
  const proof = (contract) => encodeFraudProof({ contract: encodeRoundContract(contract), evidence: joinDoubleSlashEvidence(
    encodeSlashProof({ roundId: ROUND, playerPubkey: p, nodePubkey: s.pubkey, transcriptHash: signed[1].id, signedResultId: signed[0].id, bondTxid: BOND, bondVout: 3 }), signed[0].bytes, signed[1].bytes) });
  const j = judge(KNOWS['the series held']());
  const guilty = await j(proof(REAL));
  assert.equal(guilty.verdict, true, guilty.why);
  assert.equal((await j(proof(OTHER))).verdict, false);
});

test('a seat that knows neither the round nor its series says nothing, and says it later once a seat hands the series', async () => {
  let up = false;
  let nowMs = 1000;
  const fetchTemplate = templateReader({ seats: () => ['http://s'], fetchFn: async () => (up ? answer(LINE) : answer('no such series', 404)), now: () => nowMs, missMs: 60000 });
  const j = judge(roundContractCheck({ fetchTemplate }));
  for (const contract of [REAL, OTHER]) assert.equal((await j(tableProof(FALSE_TABLE, contract))).verdict, undefined);
  up = true; nowMs += 60001;
  assert.equal((await j(tableProof(FALSE_TABLE, REAL))).verdict, true);
});

test('a judge given nothing to hold a series round\'s contract against says nothing', async () => {
  const j = await createProofJudge({ committeeOf: () => ({ ok: true, committee }), censusOf: () => ({ ok: true, entries: [] }), coreOf: () => null, beaconOf: () => ({ ok: false }), replayRunOf: () => null })(tableProof(HONEST, OTHER));
  assert.equal(j.verdict, undefined, j.why);
});

test('the template reader believes only a line that hashes to the series, from whichever seat hands it', async () => {
  const wrong = seriesLineOf({ ...TEMPLATE, minScore: 600 }, encodeRoundContract);
  assert.notEqual(toHex(seriesId({ ...TEMPLATE, minScore: 600 })), SERIES);
  const asked = [];
  const read = (answers, more = {}) => templateReader({ seats: () => Object.keys(answers), fetchFn: async (u) => { asked.push(u); const a = answers[new URL(u).origin]; if (a instanceof Error) throw a; return answer(a); }, ...more });
  assert.equal(await read({ 'http://a': wrong, 'http://b': 'not a line', 'http://c': new Error('down') })(SERIES), null);
  const good = read({ 'http://a': wrong, 'http://b': new Error('down'), 'http://c': LINE }, { atOnce: 2 });
  const t = await good(SERIES);
  assert.equal(toHex(seriesId(t)), SERIES);
  asked.length = 0;
  assert.equal(await good(SERIES), t);
  assert.equal(asked.length, 0, 'a template found is kept');
  const none = read({ 'http://a': wrong });
  await none(SERIES); asked.length = 0;
  assert.equal(await none(SERIES), null);
  assert.equal(asked.length, 0, 'an id nobody answered is not asked for again at once');
});

test('seats that never answer: a seat after them is still asked, the ask ends by its own limit, and few asks run at once', async () => {
  const never = () => new Promise(() => {}), seats = Array.from({ length: 24 }, (_, i) => `http://s${i}`);
  const read = (last, more = {}) => templateReader({ seats: () => seats, fetchFn: (u) => (new URL(u).origin === seats[23] ? last() : never()), waveMs: 5, ...more });
  assert.equal(toHex(seriesId(await read(async () => answer(LINE))(SERIES))), SERIES);
  assert.equal(await read(never, { totalMs: 40 })(SERIES), null);
  const one = read(never, { totalMs: 40, asks: 1 }), first = one('ab'.repeat(32));
  assert.equal(await one(SERIES), null, 'past its asks a reader answers at once');
  assert.equal(await first, null);
});

test('a proof of a series nobody knows waits outside the queue: the next proof is judged meanwhile', async () => {
  const held = roundContractCheck({ template: (id) => (id === SERIES ? TEMPLATE : null) });
  const j = judge({ check: async (contract, rid) => (contract.minScore === 600 ? new Promise(() => {}) : held.check(contract, rid)) });
  j(tableProof(HONEST, OTHER));
  assert.equal((await j(tableProof(FALSE_TABLE, REAL))).verdict, true);
});

test('no contract at all is nothing this seat can say, never a false proof', async () => {
  const c = roundContractCheck({});
  assert.equal(c.here(null, ROUND).ok, undefined);
  assert.equal((await c.check(null, ROUND)).ok, undefined);
});
