// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91 (one malicious seat, player page): fetchLobby builds a row's `seating` (and so `joinable` and lobbyRowNotOffered's
// 'not seated') from `committee.seated` of EVERY listing of the round - any seat on the page's list, outside the round's committee,
// stale or unsigned (the listing signature does not cover `committee`). #2555/#2557 limited 'played' and warnings to the listings
// that count; seating was left out. Safe: only the round's own signer nodes' counting listings say whether it is seated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { fetchLobby, lobbyRowNotOffered } from '../src/lobby.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { lobbyListingId } from '../../arena-protocol/src/lobby-listing.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const NOW = 1789300000000;
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const keyOf = (s) => schnorr.getPublicKey(s);
const SEVEN = Array.from({ length: 7 }, () => schnorr.utils.randomSecretKey());
const stranger = schnorr.utils.randomSecretKey();
const at = BigInt(NOW) - 1000n;
const contract = {
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
  gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  committeeTimeMs: at, randomnessRule: 'bitcoin-block-hash',
  startTimeMs: at + MIN_ENTRY_WINDOW_MS, entryCloseMs: at + MIN_ENTRY_WINDOW_MS + 120000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: new Uint8Array(32).fill(2), stakeMsat: 100000n, bondMinSats: 50000n,
  blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: SEVEN.map(keyOf),
};
const id = toHex(roundId(contract));
const drawn = { drawn: { game: SEVEN.map((s) => toHex(keyOf(s))), settlement: SEVEN.map((s) => toHex(keyOf(s))) } };
const listing = (secret, extra = {}) => {
  const signed = { roundId: fromHex(id), nodePubkey: keyOf(secret), nowMs: BigInt(NOW), phase: 'open', assignedHere: true, joined: 0, playing: 0 };
  return { id, phase: 'open', assignedHere: true, joined: 0, playing: 0, free: false, sig: toHex(schnorr.sign(lobbyListingId(signed), secret)), committee: drawn, ...extra };
};
const SEVEN_HEX = SEVEN.map((s) => toHex(keyOf(s)));
const strangerHex = toHex(keyOf(stranger));
const run = async (honestCommittee, liarCommittee) => {
  // the stranger is not on the round's committee; it is named first in the page's node list, and its listing is not even signed
  const seats = { 'http://liar': { secret: stranger, rounds: [listing(stranger, { committee: liarCommittee, sig: '00'.repeat(64) })] } };
  SEVEN.slice(0, 5).forEach((s, i) => { seats[`http://seat${i}`] = { secret: s, rounds: [listing(s, { committee: honestCommittee })] }; });
  const fetcher = async (url) => {
    const u = new URL(url);
    const seat = seats[`${u.protocol}//${u.host}`];
    if (u.pathname === '/rounds') return new Response(JSON.stringify({ node: toHex(keyOf(seat.secret)), nowMs: String(NOW), rounds: seat.rounds }));
    if (u.pathname === '/round') return u.searchParams.get('id') === id ? new Response(encodeRoundContract(contract)) : new Response('no', { status: 404 });
    return new Response('no', { status: 404 });
  };
  const got = await fetchLobby({ nodes: Object.keys(seats), fetcher, verify, nowMs: NOW });
  return got.rows.find((r) => r.id === id);
};

test('q91-2: a stranger seat\'s unsigned committee.seated does not make an unseated round "named" and joinable', async () => {
  // the five signer nodes: drawn, NOT seated yet (no certificate) - the round must not be offered
  const honest = { ...drawn, seated: { game: null, settlement: null }, drawnCount: { game: 7, settlement: 7 } };
  const control = await run(honest, honest);
  const liar = { drawn: { game: [strangerHex], settlement: [strangerHex] }, seated: { game: [strangerHex], settlement: [strangerHex] } };
  const row = await run(honest, liar);
  console.log('FACTS q91-2:', JSON.stringify({ control: { seating: control.seating && control.seating.state, joinable: control.joinable, notOffered: lobbyRowNotOffered(control) },
    attacked: { seating: row.seating && row.seating.state, settlement: row.seating && row.seating.settlement, joinable: row.joinable, notOffered: lobbyRowNotOffered(row) } }));
  assert.equal(control.joinable, false, 'precondition: unseated, not joinable');
  assert.notEqual(row.seating && row.seating.state, 'named', 'a non-committee seat\'s unsigned listing names the round seated (by itself)');
  assert.equal(row.joinable, false, 'the unseated round is made joinable by one stranger seat');
  assert.equal(lobbyRowNotOffered(row), 'not seated');
});

test('q91-2b: a stranger seat\'s committee {seated:{}} does not hold back a round its signer nodes list drawn (seats without reserve seating)', async () => {
  const control = await run(drawn, drawn);
  const row = await run(drawn, { seated: {} });
  console.log('FACTS q91-2b:', JSON.stringify({ control: { joinable: control.joinable, notOffered: lobbyRowNotOffered(control) },
    attacked: { seating: row.seating, joinable: row.joinable, notOffered: lobbyRowNotOffered(row) } }));
  assert.equal(control.joinable, true, 'precondition');
  assert.equal(row.joinable, true, 'one stranger seat\'s unsigned { seated: {} } makes the round unjoinable');
  assert.equal(lobbyRowNotOffered(row), null);
});
