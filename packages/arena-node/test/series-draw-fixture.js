// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The seats, census and day grid of series-contract-draw-7352.test.js, shared with the purchase of layout 38 (kanban #7598).
import assert from 'node:assert/strict';
import { Roster } from '../src/roster.js';
import { bondSetFor } from '../src/curve.js';
import { chainOf, FIRST_TIME, SPACING } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { seriesId, seriesRound, seriesRoundCheck, seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { mergeServedRounds } from '../../arena-protocol/src/served-nodes.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { keyFor, bondFor } from './curve.js';

export const b32 = (n) => new Uint8Array(32).fill(n);
export const GAME = b32(0x7a);
export const HEIGHT = 900000, FROM = HEIGHT - 20, TIP = HEIGHT + 10;
const START = BigInt(FIRST_TIME + 40 * SPACING) * 1000n;
export const NODES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
export const LIAR = 11;                                               // the one seat that answers GET /served with an altered copy
const BONDS = NODES.map((n) => bondTransaction({
  nodePubkey: keyFor(n), operatorId: `operator-${n}`, protocolVersions: [1, 2], roles: ['game', 'verify', 'settlement'], hostedGames: [GAME],
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
}, { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), value: 100000 }));
export const chainWith = (extra) => { const blocks = []; for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? BONDS : h === FROM + 5 ? extra : [] }); return chainOf(blocks, FROM); };
export const BASE = {
  protocolVersion: 2, networkId: NETWORK_ID_REGTEST, bondMinSats: 50000n, configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7,
  gameId: GAME, simCoreHash: b32(1), objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0), censusHeight: HEIGHT, censusRoot: b32(2),
  committeeTimeMs: BigInt(FIRST_TIME + 15 * SPACING) * 1000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 3000000n, blockTicks: 4920, exposureReference: 12451840,
  corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [],
  startTimeMs: START, entryCloseMs: START,
};
export const roundTrip = (c) => decodeRoundContract(encodeRoundContract(c));
export const census = (() => {
  const byTxid = new Map(BONDS.map((raw) => [toHex(parseTransaction(raw).txid), raw]));
  const c = deriveCensus(chainWith([]), { contract: roundTrip(BASE), bond: bondSetFor('regtest'), resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(c.ok, true, c.why);
  return c;
})();
// THE DAY'S GRID, held by this seat and published on chain below its beacon
export const TEMPLATE = { ...BASE, censusRoot: census.root, seriesGrid: true, seriesPeriodMs: 90000n, seriesCount: 960 };
export const SHORT = { ...TEMPLATE, seriesCount: 100 };            // a second grid of the same day, a hundred rounds long
const publication = (t, n) => serializeSpend({ inputs: [{ txid: b32(n), vout: 0, sequence: 0xffffffff }], outputs: [seriesPublicationOutput(seriesId(t))], witnesses: [[new Uint8Array(64)]] });
export const chain = chainWith([publication(TEMPLATE, 0xee), publication(SHORT, 0xef)]);
const beaconOf = (contract, view) => { const b = beaconFromChain(contract, { headers: view.blocks.map((x) => x.header), firstHeight: view.firstHeight }); return b.ok ? { hash: b.hash, height: b.height, timeMs: b.timeMs } : null; };

export const REAL = roundTrip(seriesRound(TEMPLATE, 500));            // round 500: 12.5 h into the day, not opened here yet
export const RID = roundId(REAL);
export function seat(view = chain) {
  const held = new Map(), assigned = [];
  const round = { contractOf: (id) => held.get(toHex(id)) || null, get: (id) => { const c = held.get(toHex(id)); return c ? { contract: encodeRoundContract(c) } : null; },
    seatDrawFree: (id, keys) => { assigned.push(keys.map(toHex)); }, recordSignerNodes: (id, keys) => { assigned.push(keys.map(toHex)); }, openCount: 1,
    db: { prepare: () => ({ get: () => undefined, run: () => ({ changes: 0 }), all: () => [] }) } };
  const roster = new Roster(round, { chainFor: () => view, randomnessFor: ({ contract }) => beaconOf(contract, view) });
  return { roster, assigned, open: (c) => held.set(toHex(roundId(c)), c) };
}
