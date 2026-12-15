// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 d2-collusion-settle-1: the false-table filer (LockSettlement.fileTableProofs) rebuilds every (table, txid) pair a peer serves at
// GET /settlement-acks - a stock-client run on the seat's shared write directory (port.settle / port.arenaSettle) - BEFORE it reads a single
// ack of that pair (P2: used before verified; P5: no limit on the pairs). One seat of the round (two colluding seats double it) serves
// thousands of made-up tables carrying no ack of any seat; a stranger's one POST /settle-ack with another txid marks the round suspect
// (the ack door asks no signature), and the honest seat re-runs its stock client once per made-up table, every 5 minutes for 6 hours.
// SAFE BEHAVIOUR: a pair that carries no verifying ack by a seat of the round over that table and txid is not rebuilt.
import { moneyWriters } from './money-store-stub.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { LockSettlement } from '../src/settlement.js';
import * as curve from '../src/curve.js';
import { encodeRoundContract, decodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodeSettlementTable, settlementTableId, signSettlementAck } from '../../arena-protocol/src/settlement-ack.js';
import { acksSettlement } from '../../arena-protocol/src/constants.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const b32 = (x) => new Uint8Array(32).fill(x);

test('audit-4805: made-up tables that no seat acked are not rebuilt by the false-table filer', async () => {
  const secrets = Array.from({ length: 7 }, (_, i) => b32(0x41 + i));
  const nodes = secrets.map((s) => schnorr.getPublicKey(s));
  const c = {
    startDeadlineTicks: 10, networkId: NETWORK_ID_REGTEST, configHash: b32(3), censusConfirmations: 1,
    gameVerifySlots: 7, settlementSlots: 7, gameId: b32(4), simCoreHash: b32(5), startTimeMs: 60500n,
    entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION',
    slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: b32(6),
    censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n,
    randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n,
    blockTicks: 100, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes, protocolVersion: 22,
  };
  const contractBytes = encodeRoundContract(c);
  const contract = decodeRoundContract(contractBytes);
  assert.ok(acksSettlement(contract), 'a round that settles with acks');
  const rid = roundId(contract);
  // ONE ENTRY THE SEAT HOLDS, so a made-up table's fee claim on it builds
  const entry = {
    roundId: rid, playerPubkey: b32(0x21), sessionPubkey: b32(0x22), stakeCommitment: b32(0x23), stakeMsat: 100000n, feeMsat: 4000n, donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0x24), vssSharesRef: b32(0), stakePoint: Uint8Array.from([2, ...b32(0x25)]), feePreimage: b32(0x26),
    stakeLockOutpoint: { txid: b32(0x27), outIdx: 0n }, feeLockOutpoint: { txid: b32(0x28), outIdx: 1n }, claimKeyAttestationRef: b32(0),
  };
  const eid = entryId(entry);
  assert.equal(toHex(entryId(entry)), toHex(eid));
  void encodeEntryContract;
  const round = { ...moneyWriters(),
    pubkey: nodes[6], identity: { secret: secrets[6] }, plugins: [],
    get: (r) => (toHex(r) === toHex(rid) ? { contract: contractBytes } : null),
    signerNodes: () => nodes,
    settlementAcksOf: () => [],
    entriesOf: () => [{ entryId: eid, entry }],
    results: () => [],
    entryFinalSigs: () => [],
  };
  let runs = 0;
  const port = {
    fees: async () => null,
    settle: async () => { runs += 1; return { txid: 'ee'.repeat(32) }; },
    arenaSettle: async () => { runs += 1; return { bodyId: 'ee'.repeat(32) }; },
  };
  const s = new LockSettlement(round, { curve, random: (n) => new Uint8Array(n), dkg: {}, port, peersFor: () => ['http://seat-2'] });
  // ONE SEAT'S GET /settlement-acks: N made-up tables (another nonce each), and not one ack
  const N = 300;
  const settlements = [];
  for (let i = 0; i < N; i++) {
    const nonce = new Uint8Array(8); nonce[0] = i & 0xff; nonce[1] = i >> 8;
    const t = { roundId: rid, nonce, rows: [], claims: [{ entryId: eid, outpoint: entry.feeLockOutpoint, amountMsat: 4000n, kind: 'fee' }],
      payouts: [{ payoutPk: Uint8Array.from([2, ...b32(0x31)]), msat: 3000n }] };
    settlements.push({ scope: '', txid: (i + 1).toString(16).padStart(64, '0'), payoutTableId: toHex(settlementTableId(t)), table: toHex(encodeSettlementTable(t)), acks: '' });
  }
  s.fetcher = async (url) => (String(url).includes('/settlement-acks') ? { ok: true, json: async () => ({ settlements }) } : { ok: false, text: async () => 'no' });
  const report = await s.fileTableProofs(rid, { advertOf: () => null });
  console.log('  FACTS:', JSON.stringify({ servedPairs: N, stockClientRuns: runs, filed: report.filed.length, refused: report.refused.slice(0, 2) }));
  assert.equal(report.filed.length, 0);
  assert.equal(runs, 0, `the seat ran its stock client ${runs} times for ${N} tables no seat of the round acked`);
});

test('audit-4805: a pair a seat of the round acked is still rebuilt and judged', async () => {
  const secrets = Array.from({ length: 7 }, (_, i) => b32(0x41 + i));
  const nodes = secrets.map((s) => schnorr.getPublicKey(s));
  const c = {
    startDeadlineTicks: 10, networkId: NETWORK_ID_REGTEST, configHash: b32(3), censusConfirmations: 1,
    gameVerifySlots: 7, settlementSlots: 7, gameId: b32(4), simCoreHash: b32(5), startTimeMs: 60500n,
    entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION',
    slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: b32(6),
    censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n,
    randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n,
    blockTicks: 100, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes, protocolVersion: 22,
  };
  const contractBytes = encodeRoundContract(c);
  const rid = roundId(decodeRoundContract(contractBytes));
  const entry = {
    roundId: rid, playerPubkey: b32(0x21), sessionPubkey: b32(0x22), stakeCommitment: b32(0x23), stakeMsat: 100000n, feeMsat: 4000n, donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0x24), vssSharesRef: b32(0), stakePoint: Uint8Array.from([2, ...b32(0x25)]), feePreimage: b32(0x26),
    stakeLockOutpoint: { txid: b32(0x27), outIdx: 0n }, feeLockOutpoint: { txid: b32(0x28), outIdx: 1n }, claimKeyAttestationRef: b32(0),
  };
  const eid = entryId(entry);
  const round = { ...moneyWriters(),
    pubkey: nodes[6], identity: { secret: secrets[6] }, plugins: [],
    get: (r) => (toHex(r) === toHex(rid) ? { contract: contractBytes } : null),
    signerNodes: () => nodes, settlementAcksOf: () => [], entriesOf: () => [{ entryId: eid, entry }], results: () => [], entryFinalSigs: () => [],
  };
  let runs = 0;
  const port = { fees: async () => null, settle: async () => { runs += 1; return { txid: 'ee'.repeat(32) }; }, arenaSettle: async () => { runs += 1; return { bodyId: 'ee'.repeat(32) }; } };
  const s = new LockSettlement(round, { curve, random: (n) => new Uint8Array(n), dkg: {}, port, peersFor: () => ['http://seat-2'] });
  const t = { roundId: rid, nonce: new Uint8Array(8).fill(7), rows: [], claims: [{ entryId: eid, outpoint: entry.feeLockOutpoint, amountMsat: 4000n, kind: 'fee' }],
    payouts: [{ payoutPk: Uint8Array.from([2, ...b32(0x31)]), msat: 3000n }] };
  const txid = 'ab'.repeat(32);
  const signed = signSettlementAck({ roundId: rid, payoutTableId: settlementTableId(t), settlementTxid: fromHex(txid) }, nodes[0], (d) => schnorr.sign(d, secrets[0]));
  // the same table under another txid that the ack does not name, and one acked by a stranger: neither is rebuilt
  const stranger = b32(0x77);
  const strangerAck = signSettlementAck({ roundId: rid, payoutTableId: settlementTableId(t), settlementTxid: fromHex('cd'.repeat(32)) }, schnorr.getPublicKey(stranger), (d) => schnorr.sign(d, stranger));
  const settlements = [
    { scope: '', txid, payoutTableId: toHex(settlementTableId(t)), table: toHex(encodeSettlementTable(t)), acks: toHex(signed) },
    { scope: '', txid: 'ef'.repeat(32), payoutTableId: toHex(settlementTableId(t)), table: toHex(encodeSettlementTable(t)), acks: toHex(signed) },
    { scope: '', txid: 'cd'.repeat(32), payoutTableId: toHex(settlementTableId(t)), table: toHex(encodeSettlementTable(t)), acks: toHex(strangerAck) },
  ];
  s.fetcher = async (url) => (String(url).includes('/settlement-acks') ? { ok: true, json: async () => ({ settlements }) } : { ok: false, text: async () => 'no' });
  await s.fileTableProofs(rid, { advertOf: () => null });
  assert.equal(runs, 1, 'only the pair a seat of the round acked is rebuilt');
});
