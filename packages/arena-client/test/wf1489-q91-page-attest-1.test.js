// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE'S MARKET LINES FOR PROTOCOLS 6 AND 7 (docs/PLATFORM-RESEARCH.md items 6 and 8): a scalar market's value and
// a market on a game's source result, each checked by the page itself before a line says what a pick won - the value against the
// attestors its manifest names, the source result against the committee the page derives (never the seats' list).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify as edVerify, createPublicKey } from 'node:crypto';
import { marketForRound, checkMarketOutcome, marketLines, scalarValueLine, pickRecord, fetchSeriesTemplate, roundOfPick } from '../src/market.js';
import { seriesId, seriesRound } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { encodeManifest, manifestBodyId, gameIdOf, decodeManifest, RESULT_TYPE, PAYOUT_RULE, NO_PARENT, SOURCE_KIND, GAME_MARKET_REFUND,
  SCALAR_SIDES } from '../../arena-protocol/src/manifest.js';
import { encodeValueAttestation, valueAttestationBodyId, scalarPayoutTable } from '../../arena-protocol/src/scalar.js';
import { pariMutuelTable } from '../../arena-protocol/src/attested.js';
// THE SEATS' TABLES AS GET /outcome SENDS THEM, built by the protocol's own rule: the page rebuilds each and refuses one that differs
// (kanban #1615; #2153, #2221, #2299, #2354), so a hand-made table no seat would send reads as unverified
const asJson = (t) => JSON.parse(JSON.stringify(t, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
const ent = (id, pick, stakeMsat = 100000n, feeMsat = 1000n, donationMsat = 500n) => ({ entryId: id.repeat(32), stakeMsat, feeMsat, donationMsat, pick });
const scalarTable = (entries, value, low = 8000000n, high = 9000000n) => asJson(scalarPayoutTable({ entries, value, bounds: { low, high } }));
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { roundResultId } from '../../arena-protocol/src/round-result.js';
import { GAME_MARKET_VERSION, SCALAR_VERSION, SCALAR_TEMPLATE_VERSION } from '../../arena-protocol/src/constants.js';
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

// ---- A SCALAR MARKET ---------------------------------------------------------------------------------------------------------
const DEV = edKey();
const ATTESTORS = [edKey(), edKey(), edKey()].sort((x, y) => Buffer.compare(Buffer.from(x.pub), Buffer.from(y.pub)));
const SCALAR_M = signed(DEV, { ...MARKET_BODY, gameName: 'btc-at-18', gameDevPubkey: DEV.pub, outcomes: [...SCALAR_SIDES], attestors: ATTESTORS.map((a) => a.pub),
  attestThreshold: 2, scalar: { low: 8000000n, high: 9000000n, unit: 'USD cents' }, requiredProtocolVersion: SCALAR_VERSION,
  marketTerms: { nodeFeeBps: 100, donationBps: 50, question: 'BTC/USD at 18:00 UTC?', resolveAfterCloseMs: 3600000n, deadlineAfterResolveMs: 3600000n, sourceRule: 'median, cents' } });
const SCALAR_ROUND = { ...BASE, protocolVersion: SCALAR_VERSION, gameId: gameIdOf(SCALAR_M), simCoreHash: new Uint8Array(32), configHash: new Uint8Array(32), nodes: [] };
const SCALAR_RID = roundId(SCALAR_ROUND);
const valueAtt = (value, by, rid = SCALAR_RID) => {
  const body = { roundId: rid, value, observedAtMs: 1788203660000n };
  return toHex(encodeValueAttestation({ ...body, signatures: by.map((a) => ({ key: a.pub, signature: new Uint8Array(sign(null, Buffer.from(valueAttestationBodyId(body)), a.key)) })) }));
};

test('a scalar market\'s value is believed only signed by its manifest\'s attestors for this round, and its line says the value and the share', async () => {
  const market = marketForRound({ gameId: SCALAR_ROUND.gameId }, { manifestBytes: encodeManifest(SCALAR_M) });
  assert.deepEqual([market.scalar.low, market.scalar.high, market.scalar.unit], [8000000n, 9000000n, 'USD cents']);
  const rid = toHex(SCALAR_RID);
  const ok = await checkMarketOutcome({ outcome: { attestation: valueAtt(8300000n, ATTESTORS.slice(0, 2)) }, market, roundIdHex: rid, verify: verifyEd });
  assert.deepEqual([ok.verified, ok.value, ok.clamped], [true, 8300000n, 8300000n], ok.why);
  const one = await checkMarketOutcome({ outcome: { attestation: valueAtt(8300000n, ATTESTORS.slice(0, 1)) }, market, roundIdHex: rid, verify: verifyEd });
  assert.match(one.why, /carries 1 attestor signature/);
  const other = await checkMarketOutcome({ outcome: { attestation: valueAtt(8300000n, ATTESTORS.slice(0, 2), b32(9)) }, market, roundIdHex: rid, verify: verifyEd });
  assert.match(other.why, /not this round/);
  const stranger = edKey();
  const forged = await checkMarketOutcome({ outcome: { attestation: valueAtt(8300000n, [ATTESTORS[0], stranger]) }, market, roundIdHex: rid, verify: verifyEd });
  assert.match(forged.why, /does not name as an attestor/);
  const above = await checkMarketOutcome({ outcome: { attestation: valueAtt(9500000n, ATTESTORS.slice(1)) }, market, roundIdHex: rid, verify: verifyEd });
  assert.deepEqual([above.value, above.clamped], [9500000n, 9000000n]);

  const pick = { roundIdHex: rid, entryIdHex: 'e1'.repeat(32), market, pick: 0, stakeMsat: '100000', entryCloseMs: '1' };
  const table = scalarTable([ent('e1', 0), ent('e2', 1), ent('e4', 1), ent('e5', 1)], 8300000n);
  const [line] = marketLines({ picks: [pick], outcomes: new Map([[rid, { state: 'ATTESTED', label: 'LONG', final: true, table, check: ok }]]), nowMs: 2 });
  assert.equal(line.text, `btc-at-18 ${rid.slice(0, 8)}: value 83,000.00 USD between 80,000.00 USD and 90,000.00 USD (2 of 3 attestors, verified) · 'LONG' gets 118.2 of your 98.5 sats · +19.7`);
  const [clampedLine] = marketLines({ picks: [{ ...pick, pick: 1 }], outcomes: new Map([[rid, { state: 'ATTESTED', label: 'LONG', final: false,
    table: scalarTable([ent('e1', 1), ent('e2', 0)], 9500000n), check: above }]]), nowMs: 2 });
  assert.match(clampedLine.text, /value 95,000.00 USD \(paid as 90,000.00 USD\) .* 'SHORT' gets 0 of your 98.5 sats · -98.5 \(final after the objection window\)$/);
  const [waiting] = marketLines({ picks: [pick], outcomes: new Map(), nowMs: 2 });
  assert.match(waiting.text, /waiting for 2 of 3 attestors to sign the value$/);
  assert.equal(scalarValueLine(-5n, 'USD cents'), '-0.05 USD');
  assert.equal(scalarValueLine(144n, 'blocks'), '144 blocks');
});

// ---- A MARKET ON A GAME ------------------------------------------------------------------------------------------------------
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
const evidence = (openCents, closeCents, keys, source = SOURCE) => ({ source: toHex(roundId(source)), sourceContract: toHex(encodeRoundContract(source)),
  outcome: null, void: false, openCents: String(openCents), closeCents: String(closeCents), sigs: sigsOf({ roundId: roundId(source), openCents, closeCents }, keys) });


import { encodeAttestation } from '../../arena-protocol/src/attested.js';

// SAFE BEHAVIOUR: a market on a game is decided ONLY by its source round's committee-signed RoundResult. One seat's GET /outcome
// answer that carries an outcome attestation with NO signature at all (instead of the gameOutcome evidence) must never be shown
// as verified, and its table must never be drawn as "you won/lost".
test('wf1489-q91-1: one seat\'s unsigned outcome attestation is not a verified result of a market on a game', async () => {
  const market = marketForRound({ gameId: GAME_ROUND.gameId }, { manifestBytes: encodeManifest(GAME_M) });
  assert.ok(market && market.gameSource, 'a market on a game');
  const rid = roundId(GAME_ROUND);
  const record = pickRecord({ roundIdHex: toHex(rid), entryIdHex: 'e2'.repeat(32), pick: 0, round: GAME_ROUND, nodes: ['https://seat.example'] });
  // the seat's forged answer: outcome 1 (BEARS), observed whenever, zero signatures
  const forged = toHex(encodeAttestation({ roundId: rid, outcome: 1, observedAtMs: 1n, signatures: [] }));
  const check = await checkMarketOutcome({ outcome: { attestation: forged }, market, roundIdHex: record.roundIdHex, sourceRoundIdHex: record.sourceRoundIdHex,
    entryCloseMs: record.entryCloseMs, verifySchnorr: verifyEd, sourceCommittee: async () => COMMITTEE.map((k) => toHex(k.pub)) });
  console.log('page check of the unsigned attestation:', JSON.stringify(check));
  // the seat's table: the honest player (pick 0, BULLS) loses everything to the seat's own entry on BEARS
  const table = asJson(pariMutuelTable({ entries: [ent('e2', 0), ent('e5', 1)], outcome: 1 }));
  const [line] = marketLines({ picks: [{ ...record, market }], outcomes: new Map([[record.roundIdHex, { state: 'ATTESTED', label: 'BEARS', final: true, table, check }]]), nowMs: Number(S) });
  console.log('line drawn:', line.state, '|', line.text);
  assert.equal(check.verified, false, 'an attestation with no signature decided a market on a game: ' + check.why);
  assert.notEqual(line.state, 'lost');
});
