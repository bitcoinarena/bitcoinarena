// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PUT /slash KEEPS A PROOF ONLY WITH THE ROUND'S OWN CONTRACT, AND A PAST GRID'S LINE IS STILL HANDED (kanban #7216). A series round's id does not hash
// its contract: a proof with another contract under the same id holds nowhere and is refused at the door, the same proof with the round's contract is
// kept. The seats that judge it may never have held the grid, so GET /series-template also answers for a grid whose day is over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { encodeSlashProof, joinSlashEvidence, encodeFraudProof, fraudProofHash } from '../../arena-protocol/src/slash.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { seriesId, seriesRound } from '../../arena-protocol/src/series.js';
import { parseSeriesLine, seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { serve } from '../src/server.js';
import { assumeAssigned } from './assignment.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1790700000000n;                                  // months ago: the grid's day is over
const TEMPLATE = {
  protocolVersion: 2, networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: START, entryCloseMs: START, committeeTimeMs: START - 7200000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000,
  corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], seriesGrid: true, seriesPeriodMs: 90000n, seriesCount: 960,
};
const REAL = seriesRound(TEMPLATE, 500);

/** A seat that holds the round, one entry in it, and a signed result of one of its committee. */
async function heldSeat(options = {}) {
  const store = openStore(':memory:'), r = new Round(store, () => Number(REAL.committeeTimeMs) + 1000, { plugins: HOSTED });
  const rid = r.open(REAL), sk = b32(0x62), pk = schnorr.getPublicKey(sk);
  assumeAssigned(r, rid, [pk, schnorr.getPublicKey(b32(0x63)), schnorr.getPublicKey(b32(0x64))]);
  const eid = r.enter({ roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(b32(0x71)), stakeCommitment: b32(7), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) });
  const bond = { bondTxid: b32(0x77), bondVout: 3 };
  const seat = await serve(store, { port: 0, plugins: HOSTED, advertsFor: () => new Map([[toHex(pk), { nodePubkey: pk, ...bond }]]), ...options });
  const result = { roundId: rid, playerPubkey: b32(5), outcome: 'DELIVERED', score: 1, transcriptHash: b32(0x21), simCoreHash: TRUCK_CORE_HASH, nodePubkey: pk };
  const evidence = joinSlashEvidence(encodeSlashProof({ roundId: rid, playerPubkey: b32(5), nodePubkey: pk, transcriptHash: b32(0x21), signedResultId: resultId(result), ...bond }),
    joinSignedResult(encodePlayerResult(result), schnorr.sign(resultId(result), sk)));
  r.putResult(rid, eid, pk, resultId(result), joinSignedResult(encodePlayerResult(result), schnorr.sign(resultId(result), sk)));
  const put = async (contract) => {
    const bytes = encodeFraudProof({ contract: encodeRoundContract(contract), evidence }), id = toHex(fraudProofHash(bytes));
    const res = await fetch(`http://127.0.0.1:${seat.port}/slash/${id}`, { method: 'PUT', body: bytes }), said = await res.text();
    const got = await fetch(`http://127.0.0.1:${seat.port}/slash/${id}`); await got.arrayBuffer();
    return { status: res.status, said, kept: got.status === 200 };
  };
  return { seat, rid, put };
}

test('the door refuses a proof whose contract is not the round\'s, and keeps the same evidence with the round\'s contract', async () => {
  const w = await heldSeat();
  try {
    const other = { ...REAL, minScore: 600 };
    assert.equal(toHex(roundId(other)), toHex(w.rid), 'the id does not see the change');
    const no = await w.put(other);
    assert.equal(no.status, 422, no.said);
    assert.match(no.said, /not the round's/);
    assert.equal(no.kept, false);
    const yes = await w.put(REAL);
    assert.equal(yes.status, 201, yes.said);
    assert.equal(yes.kept, true);
  } finally { await w.seat.close(); }
});

test('GET /series-template hands the line of a grid whose day is over', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'past-grid-')), 'grids.txt');
  writeFileSync(file, `${seriesLineOf(TEMPLATE, encodeRoundContract)}\n`);
  const w = await heldSeat({ gridSeriesFile: file });
  try {
    const id = toHex(seriesId(TEMPLATE));
    const listed = await (await fetch(`http://127.0.0.1:${w.seat.port}/series`)).json();
    assert.equal(listed.series.length, 0, 'the past grid is not held as a running one');
    const r = await fetch(`http://127.0.0.1:${w.seat.port}/series-template?id=${id}`);
    assert.equal(r.status, 200);
    assert.equal(toHex(seriesId(parseSeriesLine((await r.text()).trim()))), id);
  } finally { await w.seat.close(); }
});
