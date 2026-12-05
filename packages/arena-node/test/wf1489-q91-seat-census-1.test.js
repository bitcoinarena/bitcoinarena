// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q91 seat-census 1: the #3863 foreign-derivation budget (Roster.FOREIGN_DERIVE_MAX a minute) is ONE budget for every caller.
// One seat's GET /served answer of invented rounds (wrong roots even) spends it, and the honest seat's own draw of a genuine round it
// does not hold (a market's source round, a season round, a table's round 0 for a seating check) answers "pending" for the window.
// SAFE: a peer's invented contracts must not deny the draw of a genuine posted round.
import { lockPort } from './lock-fixture.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { test } from 'node:test';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Roster } from '../src/roster.js';
import { chainOf, FIRST_TIME, SPACING, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { keyFor, bondFor } from './curve.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { bondSetFor } from '../src/curve.js';
import { HOSTED } from './plugins/hosted.js';
void lockPort;

const b32 = (n) => new Uint8Array(32).fill(n);
const AFTER_COMMITTEE = Number(BigInt(FIRST_TIME + 20 * SPACING) * 1000n);
const HEIGHT = 900000, TIP = HEIGHT + 10, FROM = HEIGHT - 20;
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const beaconOf = (view, contract) => {
  const named = beaconFromChain(contract, { headers: view.blocks.map((b) => b.header), firstHeight: view.firstHeight });
  if (!named.ok) throw new Error('no beacon: ' + named.why);
  return { hash: named.hash, height: named.height, timeMs: named.timeMs };
};
const contractFor = (over = {}) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
  gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: COMMITTEE_TIME + 60500n, entryCloseMs: COMMITTEE_TIME + 200000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot: b32(2),
  committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)], ...over,
});
const advertFor = (n) => ({
  nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [1], roles: ['game'], hostedGames: [NEXTBLOCK_GAME_ID],
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
});
const bondOf = (n) => bondTransaction(advertFor(n), { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)) });
const chainWith = (bonds, contract) => {
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? bonds : [] });
  if (contract) blocks[1] = { transactions: [publicationOf(contract)] };
  return chainOf(blocks, FROM);
};
function rootFor(bonds, over = {}) {
  const contract = decodeRoundContract(encodeRoundContract(contractFor(over)));
  const view = chainWith(bonds);
  const byTxid = new Map();
  for (const block of view.blocks) for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const census = deriveCensus(view, { contract, bond: bondSetFor('regtest'), resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(census.ok, true, census.why);
  return census.root;
}
const posted = (over) => decodeRoundContract(encodeRoundContract(contractFor(over)));

test('wf1489-q91-1: one peer\'s invented /served rounds spend the foreign-derivation budget, and a genuine posted round is left pending', () => {
  const bonds = [bondOf(0x11), bondOf(0x12)];
  const round = new Round(openStore(), () => AFTER_COMMITTEE, { plugins: HOSTED });
  const roster = new Roster(round, { chainFor: ({ contract } = {}) => chainWith(bonds, contract),
    randomnessFor: ({ contract }) => beaconOf(chainWith(bonds, contract), contract) });

  // control: on a fresh roster the genuine round (not held here, its contract checked against its id by the caller) is drawn
  const genuineOver = { censusRoot: rootFor(bonds), publicationRelays: ['wss://r.example/genuine'] };
  const genuine = posted(genuineOver);
  {
    const fresh = new Roster(new Round(openStore(), () => AFTER_COMMITTEE, { plugins: HOSTED }), { chainFor: ({ contract } = {}) => chainWith(bonds, contract),
      randomnessFor: ({ contract }) => beaconOf(chainWith(bonds, contract), contract) });
    const ok = fresh.committeeFor(roundId(genuine), 'game', { posted: genuine });
    assert.equal(ok.ok, true, `control: ${ok.why}`);
  }

  // THE ATTACK: one seat's GET /served lists invented rounds - each its own bond_min, a made-up census root (refused after it is derived)
  const invented = [];
  for (let i = 1; i <= Roster.FOREIGN_DERIVE_MAX; i++) invented.push(posted({ bondMinSats: 50000n + BigInt(i), censusRoot: b32(0x70 + i), publicationRelays: [`wss://r.example/junk${i}`] }));
  // (drawn as server.js drawnOfServed draws GET /served's rounds: on the served budget, kanban #4208)
  for (const c of invented) { const p = roster.committeeFor(roundId(c), 'game', { posted: c, served: true }); assert.equal(p.ok, false, 'an invented round was drawn'); }

  // the honest seat's own draw of the genuine round right after
  const got = roster.committeeFor(roundId(genuine), 'game', { posted: genuine });
  console.log(`wf1489-q91-1: genuine posted round after ${invented.length} invented ones: ${got.ok ? 'drawn' : `refused: ${got.why}`}`);
  assert.equal(got.ok, true, `a genuine posted round is not drawn after one peer's ${invented.length} invented rounds: ${got.why}`);
});
