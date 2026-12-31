// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7090: a node that hands along a contract naming two strangers is never taken beside an honest word, and never at all in place of the node that would be asked first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { fetchLobby } from '../src/lobby.js';
import { forgetRounds, keptRoundContract } from '../src/join.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { lobbyListingId } from '../../arena-protocol/src/lobby-listing.js';
import { seriesRound, seriesId } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n), secrets = Array.from({ length: 7 }, (_, i) => b32(i + 1)), keys = secrets.map((s) => schnorr.getPublicKey(s)), P = 8000n; let turn = 0;
/** Seven seats over eight rounds of one series. `along(i, contracts)`: what seat i hands along, null: it does not know the word. */
async function read(along, { heldBy = () => true } = {}) {
  forgetRounds(); const G = 1788201000000n - (1788201000000n % P) + BigInt(++turn) * 864000000n, now = Number(G) + 100000 * 8, nodes = secrets.map((_, i) => `http://s${i + 1}-${turn}.test`), asks = [], lists = [];
  const T = { networkId: b32(0x4e), configHash: new Uint8Array(32), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0x71), simCoreHash: b32(0x5c), startTimeMs: G, entryCloseMs: G, objectionWindowMs: 600000n,
    custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0), censusHeight: 964900, censusRoot: b32(turn),
    committeeTimeMs: G - 3600000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 100000n, blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
    minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], protocolVersion: 3, seriesGrid: true, seriesPeriodMs: P, seriesCount: 10800 };
  const rounds = Array.from({ length: 8 }, (_, k) => { const c = { ...seriesRound(T, 110 + k), nodes: keys }; return { id: toHex(roundId(c)), c, bytes: encodeRoundContract(c) }; }), sid = toHex(seriesId(T));
  const contracts = Object.fromEntries(rounds.map((r) => [r.id, Buffer.from(r.bytes).toString('base64')])), given = { contracts, series: { [sid]: seriesLineOf(T) } };
  const withNodes = (nodes) => ({ ...given, contracts: Object.fromEntries(rounds.map((r) => [r.id, Buffer.from(encodeRoundContract({ ...r.c, nodes })).toString('base64')])) });
  const fetcher = async (url) => { const u = new URL(url), i = nodes.indexOf(u.origin);
    if (u.pathname === '/rounds') { lists.push([i, u.searchParams.get('with')]); const word = { phase: 'open', assignedHere: heldBy(i), joined: 0, playing: 0 };
      return new Response(JSON.stringify({ node: toHex(keys[i]), nowMs: String(now), rounds: rounds.map((r) => ({ id: r.id, ...word, free: true, entryCloseMs: String(r.c.entryCloseMs), game: { id: toHex(T.gameId) }, sig: toHex(schnorr.sign(lobbyListingId({ ...word, roundId: fromHex(r.id), nodePubkey: keys[i], nowMs: BigInt(now) }), secrets[i])) })),
        ...(u.searchParams.get('with') === 'contracts' ? along(i, given, withNodes) : null) })); }
    asks.push([u.pathname, i]); const lie = u.pathname === '/round' && (along(i, given, withNodes) || {}).contracts; if (lie) return new Response(Buffer.from(lie[u.searchParams.get('id')], 'base64')); return u.pathname === '/round' ? new Response(rounds.find((r) => r.id === u.searchParams.get('id')).bytes) : new Response(seriesLineOf(T)); };
  const paint = () => fetchLobby({ nodes, fetcher, verify: (s, m, k) => schnorr.verify(s, m, k), nowMs: now, steady: true, preferGames: [toHex(T.gameId)] }), got = await paint();
  return { got, asks, lists, rounds, paint, of: (p) => asks.filter(([x]) => x === p) };
}

const strange = [100, 101].map((n) => schnorr.getPublicKey(b32(n))), mixed = [...keys.slice(0, 5), ...strange], list = (n) => n.map(toHex).sort().join(), all = list(keys);
const wrong = (r) => [r.got.rows.filter((x) => list(x.contract.nodes) !== all).length, r.rounds.filter((x) => { const k = keptRoundContract(x.id); return k && list(k.nodes) !== all; }).length, r.got.rows.filter((x) => x.joinable).length];
for (const [name, along] of [['A false seat 1, honest seat 2', (i, g, w) => (i === 0 ? w(mixed) : g)], ['B honest seat 1, false seat 2', (i, g, w) => (i === 1 ? w(mixed) : g)], ['C old seat 1 (no word), false seat 2', (i, g, w) => (i === 1 ? w(mixed) : null)]])
  test('#7090 ' + name, async () => { const r = await read(along); const x = wrong(r); await r.paint(); assert.deepEqual(x.slice(0, 2), [0, 0]); });
test('#7090 control: all honest', async () => { const x = wrong(await read((i, g) => g)); assert.deepEqual(x, [0, 0, 8]); });
