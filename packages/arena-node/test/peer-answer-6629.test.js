// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6629 (#6135): one node's malformed answer is left out, the others count.
// a22 n10-seat-client 1: ONE seat's GET /census answer with an entry whose `vout` (or `txid`) has no usable toString makes clientCommittee THROW.
// committee.js bondKeyOf writes `${e.vout}` / String(e.txid); unionOfEntries runs it in readEvidence outside any per-seat guard, before the check
// that refuses a bad provider by name and asks the next one (kanban #2160 / #2228 / #3244 closed this for odd hex and a non-list branch only).
// Safe behaviour: the true census of the three honest seats stands and the page derives the committee.
// The fixture chain is the one of wf1489-q91-page-census-1.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Roster } from '../src/roster.js';
import { chainOf, FIRST_TIME, SPACING, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { keyFor, bondFor } from './curve.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { bondSetFor } from '../src/curve.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { HOSTED } from './plugins/hosted.js';
import { clientCommittee } from '../../arena-client/src/committee.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const AFTER_COMMITTEE = Number(BigInt(FIRST_TIME + 20 * SPACING) * 1000n);
const HEIGHT = 900000, TIP = HEIGHT + 10, FROM = HEIGHT - 20;
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const headersOf = (view) => view.blocks.map((b) => b.header);
const beaconOf = (view, contract) => {
  const named = beaconFromChain(contract, { headers: headersOf(view), firstHeight: view.firstHeight });
  if (!named.ok) throw new Error('this fixture chain names no beacon: ' + named.why);
  return { hash: named.hash, height: named.height, timeMs: named.timeMs };
};
const contractFor = (over = {}) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
  gameVerifySlots: 3, settlementSlots: 3, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: COMMITTEE_TIME + 60500n, entryCloseMs: COMMITTEE_TIME + 200000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot: b32(2),
  committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)], ...over,
});
const bondOf = (n, roles) => bondTransaction({
  nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [1], roles, hostedGames: [NEXTBLOCK_GAME_ID],
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2),
  settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32),
  bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
}, { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)) });
const BONDS = [['game', 'verify', 'settlement'], ['game', 'settlement'], ['settlement'], ['game', 'verify'], ['game', 'verify', 'settlement'], ['settlement', 'game']]
  .map((r, i) => bondOf(i + 1, r));
const chainWith = (contract) => {
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? BONDS : [] });
  if (contract) blocks[1] = { transactions: [publicationOf(contract)] };
  return chainOf(blocks, FROM);
};
function rootFor() {
  const contract = decodeRoundContract(encodeRoundContract(contractFor()));
  const view = chainWith(null);
  const byTxid = new Map();
  for (const block of view.blocks) for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const census = deriveCensus(view, { contract, bond: bondSetFor('regtest'),
    resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(census.ok, true, census.why);
  return census.root;
}
function setup() {
  const round = new Round(openStore(), () => AFTER_COMMITTEE, { plugins: HOSTED });
  const rid = round.open(contractFor({ censusRoot: rootFor() }));
  const roster = new Roster(round, { chainFor: ({ contract } = {}) => chainWith(contract),
    randomnessFor: ({ contract }) => beaconOf(chainWith(contract), contract) });
  const contract = decodeRoundContract(new Uint8Array(round.get(rid).contract));
  const ev = roster.censusEvidenceFor(rid);
  assert.equal(ev.ok, true, ev.why);
  return { rid, view: chainWith(contract), ev, contract };
}

const NODES = ['https://bad.example', 'https://seat-a.example', 'https://seat-b.example', 'https://seat-c.example'];
async function derive(badEntry) {
  const { rid, view, ev, contract } = setup();
  const headerBytes = Buffer.concat(headersOf(view).map((h) => Buffer.from(h)));
  const fetcher = async (url) => {
    const said = url.startsWith('https://bad.example') && badEntry ? { ...ev, entries: [...ev.entries, badEntry] } : ev;
    const body = url.endsWith('/headers') ? headerBytes : url.includes('/census?') ? Buffer.from(JSON.stringify(said)) : null;
    return body ? new Response(body, { status: 200 }) : new Response('no', { status: 404 });
  };
  const anchorAt = { hash: blockHashOf(headersOf(view)[0]), height: view.firstHeight };
  let got;
  try { got = await clientCommittee(toHex(rid), contract, NODES, { curve: pageCurve, fetcher, anchorAt, compare: false }); }
  catch (e) { got = { ok: false, threw: true, why: `clientCommittee threw: ${e.message}` }; }
  console.log('  MEASURED:', JSON.stringify({ entry: badEntry, ok: got.ok, threw: !!got.threw, why: got.why || null, censusRefused: got.censusRefused || null }));
  return got;
}

// the two shapes first: a census that stood is kept by its root, so the controls run after them
test('one seat adding an entry with a vout that has no usable toString does not stop the page: the honest census stands', async () => {
  const got = await derive({ txid: 'ab'.repeat(32), vout: { toString: 1 } });
  assert.equal(got.ok, true, got.why);
});
test('control: a plain junk entry of the same seat is refused by name and the honest census stands', async () => {
  const got = await derive({ txid: 'ab'.repeat(32), vout: 0 });
  assert.equal(got.ok, true, got.why);
});
