// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r100-faucet-1: THE LOGIN PAGE'S "CENSUS CHECKED AGAINST THE CHAIN" IS A STRANGER'S REGTEST (kanban #4405 ruling 12713 Q4 (a): "the chain
// decides who is a node"; #3980 lets a browser anchor a regtest round at regtest's genesis). censusFromChain asks the first four nodes of the list -
// the link's ?node= hints come first - for a round, and takes the first one whose census clientCommittee checks. A regtest round's chain is anchored
// at regtest's public genesis and mined at 0x207fffff, so two hosts of a stranger (verify.html?node=https://evil-1&node=https://evil-2) mine a few
// blocks carrying bonds of their own keys, open a round on them and answer /rounds, /round, /headers, /census. The page then says the census is
// checked, keeps ONLY the stranger's keys (buildNodeList filters every other node out) and the player's name and PIN go to the stranger's node.
// Safe behaviour: the login page never takes a census of a network anyone can mine (regtest) from remote nodes as the chain-checked node set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeSeatingCertificate, signSeating } from '../../arena-protocol/src/seating.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Roster } from '../src/roster.js';
import { mine, EASY, FIRST_TIME, SPACING, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { encodeRoundContract, decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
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
import * as V from '../../arena-client/src/verify-page.js';

// regtest's first block as every bitcoind has it - public, no work to speak of
const GENESIS = fromHex('0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4adae5494dffff7f2002000000');
const b32 = (n) => new Uint8Array(32).fill(n);
const AFTER_COMMITTEE = Number(BigInt(FIRST_TIME + 20 * SPACING) * 1000n);
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const FROM = 1, HEIGHT = 21, TIP = 31;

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
const advertFor = (n, roles) => ({
  nodePubkey: keyFor(n), operatorId: 'stranger', protocolVersions: [1], roles, hostedGames: [NEXTBLOCK_GAME_ID],
  endpoint: `wss://evil-${n}.example`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
});
const ALL = ['game', 'verify', 'settlement'];
// the stranger's own regtest coins: bonds of keys 4..7 only (no honest node is in it)
const BONDS = [4, 5, 6, 7].map((n) => bondTransaction(advertFor(n, ALL), { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), value: 100000000 }));

/** A regtest chain mined on top of regtest's real genesis: heights 1..TIP (the page is handed genesis + these). */
const chainWith = (bonds, contract) => {
  const blocks = [];
  let previous = GENESIS;
  for (let h = FROM; h <= TIP; h++) {
    const txs = h === FROM ? bonds : (contract && h === FROM + 1 ? [publicationOf(contract)] : []);
    const header = mine(txs, previous, EASY, h - FROM, (i) => FIRST_TIME + i * SPACING);
    blocks.push({ header, transactions: txs }); previous = header;
  }
  return { blocks, firstHeight: FROM };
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
const beaconOf = (view, contract) => {
  const named = beaconFromChain(contract, { headers: view.blocks.map((b) => b.header), firstHeight: view.firstHeight });
  if (!named.ok) throw new Error('no beacon: ' + named.why);
  return { hash: named.hash, height: named.height, timeMs: named.timeMs };
};
const secretOf = (key) => { for (let n = 1; n <= 9; n++) if (toHex(keyFor(n)) === toHex(key)) return new Uint8Array(32).fill(n); throw new Error('no secret'); };
const certOf = (rid, role, seated) => encodeSeatingCertificate({ roundId: rid, role, seated,
  signatures: seated.map((k) => ({ nodePubkey: k, signature: signSeating({ roundId: rid, role, seated }, (m) => schnorr.sign(m, secretOf(k))) })) });

test('wf1489 r100-faucet-1: two hosts of a stranger hand the login page a regtest census it calls chain-checked', async () => {
  const round = new Round(openStore(), () => AFTER_COMMITTEE, { plugins: HOSTED });
  const contract0 = contractFor({ censusRoot: rootFor(BONDS) });
  const rid = round.open(contract0);
  const roster = new Roster(round, { chainFor: ({ contract } = {}) => chainWith(BONDS, contract), randomnessFor: ({ contract }) => beaconOf(chainWith(BONDS, contract), contract) });
  const bytes = new Uint8Array(round.get(rid).contract);
  const contract = decodeRoundContract(bytes);
  assert.equal(toHex(roundIdOf(contract)), toHex(rid));
  const view = chainWith(BONDS, contract);
  const headerBytes = Buffer.concat([Buffer.from(GENESIS), ...view.blocks.map((b) => Buffer.from(b.header))]);
  const ev = roster.censusEvidenceFor(rid);
  assert.equal(ev.ok, true, ev.why);
  const seated = {};
  for (const role of ['game', 'settlement']) seated[role] = roster.committeeFor(rid, role).drawn.map((e) => e.pubkey).slice(0, 2);
  const hex = (b) => Buffer.from(b).toString('hex');
  const realFetch = globalThis.fetch;
  const fetcher = async (url) => {
    const u = new URL(typeof url === 'string' ? url : url.url);
    if (u.pathname === '/rounds') return new Response(JSON.stringify({ rounds: [{ id: toHex(rid) }] }), { status: 200 });
    if (u.pathname === '/round') return new Response(bytes, { status: 200 });
    if (u.pathname === '/headers') return new Response(headerBytes, { status: 200 });
    if (u.pathname === '/census') return new Response(JSON.stringify(ev), { status: 200 });
    const role = u.searchParams.get('role');
    if (u.pathname === '/seating') return new Response(JSON.stringify({ cert: hex(certOf(rid, role, seated[role])), index: 0 }), { status: 200 });
    if (u.pathname === '/committee') return new Response(Buffer.concat(seated[role].map((k) => Buffer.from(k))), { status: 200 });
    return new Response('no', { status: 404 });
  };
  globalThis.fetch = fetcher;
  let got;
  try { got = await V.censusFromChain(['https://evil-1.example', 'https://evil-2.example'], { fetcher }); } finally { globalThis.fetch = realFetch; }
  console.log('  MEASURED r100-faucet-1:', JSON.stringify({ ok: got.ok, why: got.why || null, height: got.height, network: got.network,
    keys: got.keys ? [...got.keys].map((k) => k.slice(0, 8)) : null, strangerKeys: [4, 5, 6, 7].map((n) => toHex(keyFor(n)).slice(0, 8)) }));
  assert.equal(got.ok, false, `the login page took a census of the stranger's own regtest chain (height ${got.height}, ${got.keys ? got.keys.size : 0} keys, all the stranger's) as "checked against the chain": buildNodeList then lists only those nodes`);
});
