// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit census a10-2-1 (gap in #3863): the #3863 fix bounds the CENSUS derivations a round this seat does not hold may cost
// (Roster.FOREIGN_DERIVE_MAX a minute). Roster.committeeFor(rid, role, { posted }) - drawnOfServed for every round one network seat lists
// in GET /served (the funding signal, and POST /item-purchase that any stranger can send) - still runs seedFor for every posted contract,
// whatever censusFor answered. seedFor's chain check is kept per ROUND ID for a round of no series (chainKey), so each invented paying
// round of no series runs #chainCheck anew: beaconFromChain twice over the view's headers, then findPublication(view, rid), which parses
// (parseTransaction, not the kept parse) and hashes EVERY transaction of every block of the round's census view, looking for a
// publication the invented round never had. The invented rounds share one census key (same network, version, floor, depth and height as
// the seat's own rounds), so they are census memory hits and the #3863 budget is never charged.
// Safe behaviour: the draw of rounds this seat does not hold is bounded as a whole - past the #3863 budget, a posted round's draw does
// not read the whole census view again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { chainOf, FIRST_TIME, SPACING, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { encodeRoundContract, decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { mergeServedRounds } from '../../arena-protocol/src/served-nodes.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { Roster, censusOfView } from '../src/roster.js';
import { keyFor, bondFor } from './curve.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const HEIGHT = 900000;
const FROM = HEIGHT - 20, TIP = HEIGHT + 10;
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const contractFor = (over = {}) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
  gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: COMMITTEE_TIME + 60500n, entryCloseMs: COMMITTEE_TIME + 200000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot: b32(2),
  committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)], ...over,
});
const advertFor = (n) => ({
  nodePubkey: keyFor(n), operatorId: `op-${n}`, protocolVersions: [1], roles: ['game', 'settlement'], hostedGames: [NEXTBLOCK_GAME_ID],
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2),
  settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32),
  bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
});
const bondOf = (n) => bondTransaction(advertFor(n), { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)) });

test('audit census a10-2-1: one seat\'s /served list of invented paying rounds does not make every draw re-read the whole census view', () => {
  const nodes = [0x11, 0x12, 0x13];
  // A CENSUS VIEW WITH ORDINARY TRAFFIC: 31 blocks, the bonds at the first, 1,500 other transactions in each of the others
  const filler = Array.from({ length: 1500 }, (_, i) => publicationOf(contractFor({ entryCloseMs: 1n + BigInt(i) })));
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? nodes.map(bondOf) : filler });
  const mined = chainOf(blocks, FROM);
  let reads = 0;   // every read of one block's transaction list
  const view = { firstHeight: mined.firstHeight, blocks: mined.blocks.map((b) => { const txs = b.transactions; return { header: b.header, get transactions() { reads++; return txs; } }; }) };
  const headers = { headers: view.blocks.map((b) => b.header), firstHeight: view.firstHeight };

  // THE SEAT'S OWN ROUND: its census (all three nodes) is derived once and kept
  const base = decodeRoundContract(encodeRoundContract(contractFor()));
  const census = censusOfView(view, base);
  assert.equal(census.ok, true, census.why);
  const held = { ...base, censusRoot: census.root };
  const heldRid = roundIdOf(held);
  const db = { prepare: () => ({ get: () => undefined, run: () => ({ changes: 0 }), all: () => [] }) };
  const round = { contractOf: (rid) => (toHex(rid) === toHex(heldRid) ? held : null), get: () => null, openCount: 1, db };
  const roster = new Roster(round, { chainFor: () => view,
    randomnessFor: ({ contract }) => { const n = beaconFromChain(contract, headers); return n.ok ? { hash: n.hash, height: n.height, timeMs: n.timeMs } : undefined; } });
  assert.equal(roster.censusFor(heldRid).ok, true);

  // server.js drawnOfServed (kanban #3147) as written there: decode, id check, committeeFor posted, both roles
  const drawnOfServed = (rid, contractBytes) => {
    if (!(contractBytes instanceof Uint8Array)) return null;
    let c; try { c = decodeRoundContract(contractBytes); } catch { return null; }
    if (toHex(roundIdOf(c)) !== toHex(rid)) return null;
    const out = new Set();
    for (const role of ['game', 'settlement']) {
      const p = roster.committeeFor(rid, role, { posted: c });
      if (!p || !p.ok) return null;
      for (const e of p.drawn || p.committee) out.add(toHex(e.pubkey).toLowerCase());
    }
    return out;
  };

  // ONE NETWORK SEAT'S GET /served: N invented paying rounds of no series, each the seat's own census (same root), another entry close
  const N = 120;
  const listed = [];
  for (let i = 0; i < N; i++) {
    const c = { ...held, entryCloseMs: held.entryCloseMs + BigInt(i + 1) };
    listed.push({ roundId: roundIdOf(c), committee: nodes.slice(0, 2).map(keyFor), finals: [], contract: encodeRoundContract(c) });
  }
  const bonded = new Set(census.entries.map((e) => toHex(e.pubkey).toLowerCase()));
  reads = 0;
  const t0 = performance.now();
  mergeServedRounds([[], listed], { bonded, drawn: drawnOfServed });
  const ms = performance.now() - t0;
  const fullScans = reads / view.blocks.length;
  console.log(`  ${N} invented rounds of one /served answer: ${reads} block transaction-list reads (${fullScans.toFixed(1)} whole-view scans), ${ms.toFixed(0)} ms on the thread `
    + `(${view.blocks.length} blocks x ${filler.length} transactions)`);
  // the #3863 budget: at most FOREIGN_DERIVE_MAX whole-view readings for rounds the seat does not hold, plus one
  assert.ok(fullScans <= Roster.FOREIGN_DERIVE_MAX + 1,
    `one seat's ${N} invented rounds made the honest seat read its whole census view ${fullScans.toFixed(0)} times (${ms.toFixed(0)} ms): the draw of a round it does not hold is not bounded`);
});
