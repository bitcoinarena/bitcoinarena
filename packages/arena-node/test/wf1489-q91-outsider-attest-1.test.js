// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91 outsider-attest 1: POST /game-outcome (public, no bond) on a market round whose source contract this seat does not hold
// runs game-market.js fetchSource on every request: up to 16 census seats asked one after another, each up to 5 s - no in-flight
// sharing between concurrent asks and no memory of a fetch that found nothing. A stranger who only knows the market round's id sends
// N concurrent POSTs and the seat makes up to 16 x N outbound GET /round (and holds N requests open up to 80 s each).
// SAFE: concurrent asks for one source share one fetch, and a fetch that found nothing is not run again at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { gameMarkets } from '../src/game-market.js';
import { hostedPlugins } from '../src/plugins.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { decodeManifest, gameIdOf, SOURCE_KIND, GAME_MARKET_REFUND } from '../../arena-protocol/src/manifest.js';
import { GAME_MARKET_VERSION } from '../../arena-protocol/src/constants.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { MANIFEST_V2_HEX as NEXTBLOCK_V2_HEX } from '../../nextblock/plugin/nextblock-v2.js';
import { testAttestedGame } from './plugins/sign.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => { const sk = b32(n + 40); return { sk, pk: schnorr.getPublicKey(sk) }; });
const verify = (sig, msg, pk) => { try { return schnorr.verify(sig, msg, pk); } catch { return false; } };
const TICK_TOCK_ID = gameIdOf(decodeManifest(fromHex(NEXTBLOCK_V2_HEX)));
const MARKET = testAttestedGame({ name: 'tick-tock-fronts-r6', outcomes: ['BULLS', 'BEARS'],
  marketTerms: { nodeFeeBps: 100, donationBps: 50, question: 'Which front wins this Tick Tock round?', resolveAfterCloseMs: 600000n,
    deadlineAfterResolveMs: 3600000n, sourceRule: 'the source round\'s RoundResult (§13), signed by 5 of its 7 seats' },
  gameSource: { sourceGameId: TICK_TOCK_ID, sourceKind: SOURCE_KIND.ROUND_RESULT, mapping: [0, 1, GAME_MARKET_REFUND] },
  requiredProtocolVersion: GAME_MARKET_VERSION });
const PLUGINS = hostedPlugins([MARKET.registration]);
const BASE = {
  networkId: b32(0x4e), configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0x67), simCoreHash: b32(1),
  startTimeMs: 0n, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: b32(0xd0),
  censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 100000n,
  blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [],
};
const S = 1788200000000n;
const SOURCE = { ...BASE, protocolVersion: 2, gameId: TICK_TOCK_ID, startTimeMs: S, entryCloseMs: S + 45000n, nodes: seats.map((s) => s.pk) };
const SOURCE_ID = roundId(SOURCE);
const M = { ...BASE, protocolVersion: GAME_MARKET_VERSION, gameId: MARKET.registration.gameId, simCoreHash: new Uint8Array(32),
  configHash: new Uint8Array(32), startTimeMs: S - 900000n, entryCloseMs: S - 60000n, sourceRoundId: SOURCE_ID };

const PEERS = Array.from({ length: 16 }, (_, i) => `http://census${i}.test`);
function seatWith(rounds, fetcher) {
  const rows = new Map(rounds.map((c) => [toHex(roundId(c)), { contract: encodeRoundContract(c) }]));
  const round = { get: (id) => rows.get(toHex(id)) || null, gameOutcomes: () => [], outcomeAttestations: () => [], putGameOutcome: () => true };
  const committeeFor = (id, role) => (role === 'settlement' ? { ok: true, committee: seats.map((s, i) => ({ pubkey: s.pk, advert: { endpoint: `http://seat${i}.test` } })) } : { ok: false, why: 'not drawn' });
  return gameMarkets({ round, plugins: PLUGINS, committeeFor, verify, now: () => Number(S + 200000n), fetcher, sourcePeers: () => PEERS });
}

test('wf1489-q91-outsider-attest-1: a stranger\'s concurrent POST /game-outcome asks do not each fetch the source from every census seat', async () => {
  const calls = [];
  // the source round is not on any census seat yet (or never was): each answers 404 at once
  const fetcher = async (url) => { calls.push(url); await new Promise((r) => setTimeout(r, 5)); return new Response('this node holds no such round', { status: 404 }); };
  const gm = seatWith([M], fetcher);
  const N = 40;
  const body = { openCents: 1, closeCents: 2, sigs: [] };
  const answers = await Promise.all(Array.from({ length: N }, () => gm.hold(roundId(M), body)));
  console.log(`  FACTS: ${N} stranger POST /game-outcome -> ${calls.length} outbound GET /round to ${PEERS.length} census seats; first answer: ${answers[0].status} ${String(answers[0].why).slice(0, 120)}`);
  assert.ok(answers.every((a) => a.held !== true), 'nothing is held');
  assert.ok(calls.length <= PEERS.length, `${N} stranger asks made ${calls.length} outbound fetches (${calls.length / N} per ask): concurrent asks for one source must share one fetch of at most ${PEERS.length}`);
});
