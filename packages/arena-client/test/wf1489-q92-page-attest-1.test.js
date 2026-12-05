// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT wf1489 q92-page-attest #1 (P2 accepted before verified, P5; angle: the player page against one malicious seat).
// checkMarketOutcome (market.js) checks a market on a game's GET /outcome answer in this order: decode the seat's `sourceContract`, fetch a
// series template for it from the seats (sourceSeries), derive its settlement committee from the chain and census (sourceCommittee ->
// committee.js clientCommittee: GET /headers from the seats, GET /census from every seat, bond checks) - and only THEN, in
// gameMarketResolution -> gameMarketFitsSource, check that this contract IS the source round the player's pick names (roundId(source) ===
// sourceRoundId, a hash compare). One seat that answers /outcome with a made-up `gameOutcome` (any source contract, any `source` id) makes
// every market page that holds a pick of the round run a whole committee derivation for a round that has nothing to do with the pick, on
// every 10 s pass of readMarketOutcomes (btc-updown market-page.js checks every answer holding the pick's row, the lone seat's first while
// the honest seats still answer OPEN) - its census height chosen so no kept chain serves it, so the headers are read again each time.
// SAFE: a source contract that is not the pick's source round is refused before any series template is fetched or any committee derived.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify as edVerify, createPublicKey } from 'node:crypto';
import { marketForRound, checkMarketOutcome, pickRecord } from '../src/market.js';
import { encodeManifest, manifestBodyId, gameIdOf, decodeManifest, RESULT_TYPE, PAYOUT_RULE, NO_PARENT, SOURCE_KIND, GAME_MARKET_REFUND } from '../../arena-protocol/src/manifest.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { roundResultId } from '../../arena-protocol/src/round-result.js';
import { GAME_MARKET_VERSION } from '../../arena-protocol/src/constants.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { MANIFEST_V2_HEX as NEXTBLOCK_V2_HEX } from '../../nextblock/plugin/nextblock-v2.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const edKey = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { key: privateKey, pub: new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)) }; };
const verifyEd = (sig, digest, key) => edVerify(null, Buffer.from(digest), createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key)]), format: 'der', type: 'spki' }), Buffer.from(sig));
const signed = (dev, b) => ({ ...b, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(b)), dev.key)) });
const BASE = {
  networkId: b32(0x4e), configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0x67), simCoreHash: b32(1),
  startTimeMs: 1788200000000n, entryCloseMs: 1788200060000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0),
  censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 100000n,
  blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4), b32(7), b32(9)],
};
const MARKET_BODY = { version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.ATTESTED, cores: [], runTicksMax: 0, roundPeriodMs: 0n,
  payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0, clients: [], gameDonationSetId: b32(0xd0) };
const DEV = edKey();
const COMMITTEE = Array.from({ length: 7 }, edKey);
const TICK_TOCK_ID = gameIdOf(decodeManifest(fromHex(NEXTBLOCK_V2_HEX)));
const GAME_M = signed(DEV, { ...MARKET_BODY, gameName: 'tick-tock-fronts', gameDevPubkey: DEV.pub, outcomes: ['BULLS', 'BEARS'], attestors: [], attestThreshold: 0,
  gameSource: { sourceGameId: TICK_TOCK_ID, sourceKind: SOURCE_KIND.ROUND_RESULT, mapping: [0, 1, GAME_MARKET_REFUND] }, requiredProtocolVersion: GAME_MARKET_VERSION,
  marketTerms: { nodeFeeBps: 100, donationBps: 50, question: 'Which front wins?', resolveAfterCloseMs: 600000n, deadlineAfterResolveMs: 3600000n, sourceRule: '5 of 7' } });
const S = 1788200000000n;
const SOURCE = { ...BASE, protocolVersion: 2, gameId: TICK_TOCK_ID, startTimeMs: S, entryCloseMs: S + 45000n, nodes: COMMITTEE.map((k) => k.pub) };
const SOURCE_ID = roundId(SOURCE);
const GAME_ROUND = { ...BASE, protocolVersion: GAME_MARKET_VERSION, gameId: gameIdOf(GAME_M), simCoreHash: new Uint8Array(32), configHash: new Uint8Array(32),
  startTimeMs: S - 900000n, entryCloseMs: S - 60000n, nodes: [], sourceRoundId: SOURCE_ID };
const sigsOf = (r, keys) => keys.map((k) => ({ key: toHex(k.pub), signature: toHex(new Uint8Array(sign(null, Buffer.from(roundResultId(r)), k.key))) }));
const evidence = (source, keys) => ({ source: toHex(roundId(source)), sourceContract: toHex(encodeRoundContract(source)), outcome: null, void: false,
  openCents: '8300000', closeCents: '8310000', sigs: sigsOf({ roundId: roundId(source), openCents: 8300000, closeCents: 8310000 }, keys) });

test('one seat\'s gameOutcome naming another round than the pick\'s source is refused before any committee is derived or series template fetched', async () => {
  const market = marketForRound({ gameId: GAME_ROUND.gameId }, { manifestBytes: encodeManifest(GAME_M) });
  const record = pickRecord({ roundIdHex: toHex(roundId(GAME_ROUND)), entryIdHex: 'e2'.repeat(32), pick: 0, round: GAME_ROUND, nodes: ['https://seat.example'] });
  assert.equal(record.sourceRoundIdHex, toHex(SOURCE_ID));
  const calls = { committee: 0, series: 0 };
  const sourceCommittee = async () => { calls.committee += 1; return COMMITTEE.map((k) => toHex(k.pub)); };
  const sourceSeries = async () => { calls.series += 1; return { ok: false, why: 'asked every seat' }; };
  const args = { market, roundIdHex: record.roundIdHex, sourceRoundIdHex: record.sourceRoundIdHex, entryCloseMs: record.entryCloseMs, verifySchnorr: verifyEd,
    sourceCommittee, sourceSeries };
  // the lone seat's made-up source: a contract that is not the pick's source round (a census height no kept chain serves), and one naming a made-up series
  const madeUp = { ...SOURCE, censusHeight: 4000000, committeeTimeMs: 4102444800000n, startTimeMs: S + 1n };
  const a = await checkMarketOutcome({ ...args, outcome: { state: 'ATTESTED', gameOutcome: evidence(madeUp, COMMITTEE.slice(0, 5)) } });
  const madeUpSeries = { ...SOURCE, seriesId: b32(0x5e), roundIndex: 7 };
  let seriesEvidence;
  try { seriesEvidence = evidence(madeUpSeries, COMMITTEE.slice(0, 5)); } catch { seriesEvidence = { ...evidence(madeUp, []), sourceContract: toHex(encodeRoundContract(madeUpSeries)) }; }
  const b = await checkMarketOutcome({ ...args, outcome: { state: 'ATTESTED', gameOutcome: seriesEvidence } });
  console.log('  VERDICTS:', JSON.stringify({ a: { verified: a.verified, why: a.why }, b: { verified: b.verified, why: b.why }, calls }));
  assert.equal(a.verified, false);
  assert.equal(b.verified, false);
  assert.deepEqual(calls, { committee: 0, series: 0 },
    'a source contract that is not the pick\'s source round must be refused by the hash compare before the page derives a committee or asks the seats for a series template');
});

test('kanban #4254: the honest answer for the pick\'s own source round still verifies (the hash check refuses only another round)', async () => {
  const market = marketForRound({ gameId: GAME_ROUND.gameId }, { manifestBytes: encodeManifest(GAME_M) });
  const record = pickRecord({ roundIdHex: toHex(roundId(GAME_ROUND)), entryIdHex: 'e2'.repeat(32), pick: 0, round: GAME_ROUND, nodes: ['https://seat.example'] });
  let committee = 0;
  const got = await checkMarketOutcome({ market, roundIdHex: record.roundIdHex, sourceRoundIdHex: record.sourceRoundIdHex, entryCloseMs: record.entryCloseMs,
    verifySchnorr: verifyEd, sourceCommittee: async () => { committee += 1; return COMMITTEE.map((k) => toHex(k.pub)); }, sourceSeries: async () => ({ ok: false }),
    outcome: { state: 'ATTESTED', gameOutcome: evidence(SOURCE, COMMITTEE.slice(0, 5)) } });
  assert.equal(committee, 1, 'the committee of the pick\'s own source round is derived');
  assert.equal(got.verified, true, got.why);
});
