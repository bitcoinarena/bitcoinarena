// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5990: the first two seats hand the contracts along with their first list, so a tap waits for no round trip more. They are read as that seat's answer to GET /round: what does not hash to
// its round is refused and asked of the next seat, and a seat that does not know the word is asked as ever.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { fetchLobby } from '../src/lobby.js';
import { forgetRounds } from '../src/join.js';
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
    asks.push([u.pathname, i]); return u.pathname === '/round' ? new Response(rounds.find((r) => r.id === u.searchParams.get('id')).bytes) : new Response(seriesLineOf(T)); };
  const paint = () => fetchLobby({ nodes, fetcher, verify: (s, m, k) => schnorr.verify(s, m, k), nowMs: now, steady: true, preferGames: [toHex(T.gameId)] }), got = await paint();
  return { got, asks, lists, rounds, paint, of: (p) => asks.filter(([x]) => x === p) };
}
test('#5990 two seats are asked for them, once; with them no contract and no line is asked for by itself', async () => {
  const r = await read((i, g) => g); assert.deepEqual(r.lists.map(([i, w]) => [i, w]).sort(), [0, 1, 2, 3, 4, 5, 6].map((i) => [i, i < 2 ? 'contracts' : null])); assert.deepEqual(r.asks, []); assert.equal(r.got.why.unreadable, 0, r.got.refused.join('; '));
});
test('#5990 seats that do not know the word: each contract asked as ever', async () => { const r = await read(() => null); assert.equal(r.of('/round').length, 8); assert.equal(r.of('/series-template').length, 1); assert.equal(r.got.why.unreadable, 0); });
test('#5990 a contract that is another round\'s, no contract at all, or a false line is refused by its hash and asked of the next seat', async () => {
  const swapped = await read((i, g) => { const ids = Object.keys(g.contracts); return { ...g, contracts: Object.fromEntries(ids.map((id, k) => [id, g.contracts[ids[(k + 1) % ids.length]]])) }; }); assert.equal(swapped.of('/round').length, 8); assert.equal(swapped.got.why.unreadable, 0);
  const junk = await read((i, g) => ({ contracts: Object.fromEntries(Object.keys(g.contracts).map((id, k) => [id, [7, '%%%', '', null][k % 4]])), series: 5 })); assert.equal(junk.of('/round').length, 8); assert.equal(junk.got.why.unreadable, 0);
  const line = await read((i, g) => ({ ...g, series: { [Object.keys(g.series)[0]]: 'not a line' } })); assert.ok(line.of('/series-template').length >= 1); assert.equal(line.got.why.unreadable, 0);
});
const joinable = (r) => r.got.rows.filter((x) => x.contract && x.contract.nodes.length === 7).length;
test('#7090 one seat with other nodes, or none yet, holds no round back: the other seat\'s contracts are taken, and nothing is asked', async () => {
  const strangers = secrets.map((_, i) => schnorr.getPublicKey(b32(i + 100))), good = await read((i, g) => g); assert.ok(joinable(good) > 0);
  for (const nodes of [strangers, []]) for (const bad of [0, 1]) { const r = await read((i, g, w) => (i === bad ? w(nodes) : g)); assert.deepEqual(r.of('/round'), [], `seat ${bad + 1}, ${nodes.length} nodes`); assert.equal(joinable(r), joinable(good)); }
});
test('#7090 both seats hand nodes nobody of which holds the round, and not the same: asked for as ever; before the draw, when nobody holds it, any is taken', async () => {
  const at = (n) => secrets.map((_, i) => schnorr.getPublicKey(b32(i + n))), r = await read((i, g, w) => w(at(i ? 100 : 150))); assert.equal(r.of('/round').length, 8);
  const early = await read((i, g, w) => w([]), { heldBy: () => false }); assert.deepEqual(early.of('/round'), []);
});
