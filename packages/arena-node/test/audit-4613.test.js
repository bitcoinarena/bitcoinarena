// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 c0-game-attest 1 (malicious game/market author): game-market.js fetchSource keeps its in-flight fetch and its 20 s miss
// (kanban #4219) by SOURCE round id, but asks the peers of the MARKET round it was called for (sourcePeers(marketRid) = that market
// round's census). A market round the author posts on the same source round, whose census peers cannot serve it, poisons the miss
// for EVERY other market round on that source: a POST /game-outcome for it every few seconds keeps another (honest) market's own
// sweep and any helper's POST refused "no seat answered" without its own census ever being asked - until its deadline: VOID.
// SAFE: one market round's peers failing never refuses another market round whose own peers serve the source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { gameMarkets } from '../src/game-market.js';
import { hostedPlugins } from '../src/plugins.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { SOURCE_KIND, GAME_MARKET_REFUND } from '../../arena-protocol/src/manifest.js';
import { roundResultId } from '../../arena-protocol/src/round-result.js';
import { GAME_MARKET_VERSION } from '../../arena-protocol/src/constants.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { testAttestedGame } from './plugins/sign.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => { const sk = b32(n + 40); return { sk, pk: schnorr.getPublicKey(sk) }; });
const verify = (sig, msg, pk) => { try { return schnorr.verify(sig, msg, pk); } catch { return false; } };
const TICK_TOCK_ID = new Uint8Array(32).fill(0x7a);   // the source game's id (any 32 bytes: the market names it)
const MARKET = testAttestedGame({ name: 'tick-tock-fronts-wf20', outcomes: ['BULLS', 'BEARS'],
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
const marketRound = (over) => ({ ...BASE, protocolVersion: GAME_MARKET_VERSION, gameId: MARKET.registration.gameId, simCoreHash: new Uint8Array(32),
  configHash: new Uint8Array(32), startTimeMs: S - 900000n, entryCloseMs: S - 60000n, sourceRoundId: SOURCE_ID, ...over });
// THE HONEST MARKET ROUND and THE AUTHOR'S ROUND on the same source (another census: an older height)
const HONEST = marketRound({});
const AUTHOR = marketRound({ censusHeight: 964000, entryCloseMs: S - 61000n });
const HONEST_ID = roundId(HONEST), AUTHOR_ID = roundId(AUTHOR);

function seat(fetcher) {
  const rows = new Map([HONEST, AUTHOR].map((c) => [toHex(roundId(c)), { contract: encodeRoundContract(c) }]));
  const outcomes = new Map();
  const round = { get: (id) => rows.get(toHex(id)) || null, outcomeAttestations: () => [],
    gameOutcomes: (id) => outcomes.get(toHex(id)) || [],
    putGameOutcome: (o) => { const k = toHex(o.roundId); const l = outcomes.get(k) || []; l.push(o); outcomes.set(k, l); return true; } };
  const committeeFor = (id, role) => (role === 'settlement' ? { ok: true, committee: seats.map((s) => ({ pubkey: s.pk })) } : { ok: false, why: 'not drawn' });
  // the author's round names a census whose seats do not serve the source (or none is derivable): its peer list is empty/dead
  const sourcePeers = (rid) => (toHex(rid) === toHex(HONEST_ID) ? ['http://honest-census.test'] : ['http://dead-census.test']);
  return gameMarkets({ round, plugins: PLUGINS, committeeFor, verify, now: () => Number(S + 200000n), fetcher, sourcePeers });
}
const signed = (openCents, closeCents) => {
  const id = roundResultId({ roundId: SOURCE_ID, openCents, closeCents });
  return { openCents, closeCents, sigs: seats.map((s) => ({ key: toHex(s.pk), signature: toHex(schnorr.sign(id, s.sk)) })) };
};

test('audit-4613 (wf20-c0-game-attest-1): another market round\'s failed source fetch does not refuse an honest market whose own census serves the source', async () => {
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    if (url.startsWith('http://honest-census.test/')) return new Response(encodeRoundContract(SOURCE), { status: 200 });
    return new Response('this node holds no such round', { status: 404 });
  };
  const gm = seat(fetcher);
  // the author's POST /game-outcome on its own round (any body): its census has no copy of the source
  const bad = await gm.hold(AUTHOR_ID, { openCents: 1, closeCents: 2, sigs: [] });
  assert.notEqual(bad.held, true);
  // then the honest market round's real, 7-of-7 signed result (its own sweep, or anybody's POST) - within the author's 20 s miss
  const good = await gm.hold(HONEST_ID, signed(8297000, 8298000));
  console.log(`  FACTS: fetches=${JSON.stringify(asked)}; honest market hold -> held=${good.held} status=${good.status} why=${String(good.why).slice(0, 160)}`);
  assert.equal(good.held, true, `the honest market round is refused because the AUTHOR's round's census could not serve the source: ${good.why}`);
});

test('audit-4613 (wf20-c0-game-attest-1)b: an in-flight fetch for another market round (slow, dead census) is not shared as the honest round\'s answer', async () => {
  const fetcher = async (url, o) => {
    if (url.startsWith('http://honest-census.test/')) return new Response(encodeRoundContract(SOURCE), { status: 200 });
    await new Promise((r) => setTimeout(r, 50));   // a dead census seat: hangs until its timeout
    return new Response('gone', { status: 503 });
  };
  const gm = seat(fetcher);
  const badP = gm.hold(AUTHOR_ID, { openCents: 1, closeCents: 2, sigs: [] });
  await new Promise((r) => setImmediate(r));
  const good = await gm.hold(HONEST_ID, signed(8297000, 8298000));
  await badP;
  console.log(`  FACTS: honest market hold while the author's fetch was in flight -> held=${good.held} why=${String(good.why).slice(0, 160)}`);
  assert.equal(good.held, true, `the honest market round took the author's round's in-flight refusal: ${good.why}`);
});
