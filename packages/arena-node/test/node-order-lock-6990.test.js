// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE OR TWO DISHONEST SEATS CANNOT MAKE A PLAYER LOCK IN VAIN THROUGH THE ROUND'S `nodes` (kanban #6990). A version-40 round id leaves the
// list out and the page keeps the first seat's answer. Here two of seven seats, asked first, serve a changed list: the page's own fetchRound
// takes it, the page derives the committee from the chain, lockStake builds the Arena locks, and a seat's own check reads them against the
// list it stored itself.
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Roster } from '../src/roster.js';
import { bondSetFor } from '../src/curve.js';
import { arenaLockStands } from '../src/stake-lock-signer-node.js';
import { chainOf, FIRST_TIME, SPACING, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { arenaLockContractId, namedClaims } from '../../arena-protocol/src/arena-lock.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { fetchRound, forgetRounds } from '../../arena-client/src/join.js';
import { clientSettlementSignerNodes } from '../../arena-client/src/committee.js';
import { takeSeatedList } from '../../arena-client/src/seated-list.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';
import { lockStake } from '../../arena-client/src/page-lock.js';
import { keyFor, bondFor } from './curve.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const HEIGHT = 900000, FROM = HEIGHT - 20, TIP = HEIGHT + 10;
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const SEVEN = [1, 2, 3, 4, 5, 6, 7];
const STRANGER = b32(0xee);

// a node signs its own advertisement: from version 34 the draw counts no other (census.js nodeSigned)
const bondOf = (n) => {
  const advert = {
    nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [40], roles: ['game', 'verify', 'settlement'], hostedGames: [NEXTBLOCK_GAME_ID],
    endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
    bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
  };
  return bondTransaction(advert, { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), signature: schnorr.sign(advertId(advert), b32(n)) });
};
const BONDS = SEVEN.map(bondOf);

const chainWith = (contract) => {
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? BONDS : [] });
  if (contract) blocks[1] = { transactions: [publicationOf(contract)] };
  return chainOf(blocks, FROM);
};

const contractFor = (censusRoot) => ({
  protocolVersion: 40, networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7,
  settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: COMMITTEE_TIME + 60500n,
  entryCloseMs: COMMITTEE_TIME + 200000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot, committeeTimeMs: COMMITTEE_TIME,
  randomnessRule: 'bitcoin-block-hash', stakeMsat: 1000000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000,
  corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [],
});

/** One seat's own round: opened, drawn and the seats written into the list it stores and serves. */
function seatRound() {
  const view = chainWith();
  const raw = new Map(view.blocks.flatMap((b) => b.transactions).map((t) => [toHex(parseTransaction(t).txid), t]));
  const census = deriveCensus(view, { contract: decodeRoundContract(encodeRoundContract(contractFor(b32(2)))), bond: bondSetFor('regtest'),
    resolve: (e) => (raw.has(toHex(e.txid)) ? { transaction: raw.get(toHex(e.txid)) } : null) });
  assert.equal(census.ok, true, census.why);
  const store = new Round(openStore(), () => Number(BigInt(FIRST_TIME + 20 * SPACING) * 1000n), { plugins: HOSTED });
  const rid = store.open(contractFor(census.root));
  const roster = new Roster(store, {
    chainFor: ({ contract } = {}) => chainWith(contract),
    randomnessFor: ({ contract }) => {
      const named = beaconFromChain(contract, { headers: chainWith(contract).blocks.map((b) => b.header), firstHeight: FROM });
      return { hash: named.hash, height: named.height, timeMs: named.timeMs };
    },
  });
  const seats = roster.committeeFor(rid, 'settlement').committee.map((e) => e.pubkey);
  assert.equal(seats.length, 7);
  store.seatDrawFree(rid, seats);
  const bytes = new Uint8Array(store.get(rid).contract);
  return { roster, rid, rhex: toHex(rid), bytes, contract: decodeRoundContract(bytes), evidence: roster.censusEvidenceFor(rid) };
}

/** The stored bytes with another list written where `nodes` stands (the last field of a contract without a tail). */
function withNodes(bytes, keys) {
  const head = bytes.subarray(0, bytes.length - 2 - 32 * decodeRoundContract(bytes).nodes.length);
  return Uint8Array.from([...head, keys.length >> 8, keys.length & 0xff, ...keys.flatMap((k) => [...k])]);
}

const DISHONEST = ['https://liar-a.example', 'https://liar-b.example'];
const HONEST = [1, 2, 3, 4, 5].map((n) => `https://seat-${n}.example`);

function seatsServing(w, served, { down = [] } = {}) {
  const view = chainWith(w.contract);
  const headers = Buffer.concat(view.blocks.map((b) => Buffer.from(b.header)));
  const asked = [];
  const fetcher = async (url) => {
    const u = new URL(url);
    const answer = (body) => new Response(body, { status: body ? 200 : 404 });
    if (u.pathname === '/round') {
      asked.push(u.origin);
      if (down.includes(u.origin)) return answer(null);
      return answer(DISHONEST.includes(u.origin) ? served : w.bytes);
    }
    if (u.pathname === '/headers') return answer(headers);
    if (u.pathname === '/census') return answer(JSON.stringify(w.evidence));
    if (u.pathname === '/committee') return answer(Buffer.concat(w.roster.committeeFor(w.rid, u.searchParams.get('role')).committee.map((e) => Buffer.from(e.pubkey))));
    return answer(null);
  };
  const anchorAt = { hash: blockHashOf(view.blocks[0].header), height: FROM };
  return { fetcher, asked, anchorAt };
}

/** The lock client's calls an Arena lock needs, building each lock from the fields it is handed, as the wasm does. */
class LockClient {
  static async join() { return new LockClient(); }
  static lockAllowanceMsat() { return '0'; }
  async balanceMsat() { return '100000000'; }
  async lockCostMsat(msat) { return String(msat); }
  async feeRule() { return JSON.stringify({ fee_ppm: 0, fee_base_msat: 0 }); }
  async arenaLockSubmit(stakeJson, feeJson, delta) {
    const out = (json, role, outIdx) => {
      const said = JSON.parse(json);
      const f = { paymentImage: { kind: said.paymentImage.kind, bytes: Buffer.from(said.paymentImage.bytes, 'hex') }, amountMsat: BigInt(said.amountMsat),
        expiration: 1000 + delta, fallbackAfter: 1000 + said.stallBlocks, roundId: Buffer.from(said.roundId, 'hex'),
        claimKeys: said.claimKeys.map((k) => Uint8Array.from(Buffer.from(k, 'hex'))), threshold: said.threshold, refundPk: Buffer.from(said.refundPk, 'hex') };
      return { role, out_idx: outIdx, computed_contract_id: toHex(arenaLockContractId(f)), computed_expiration: f.expiration,
        computed_fallback_after: f.fallbackAfter, amount_msat: said.amountMsat };
    };
    return JSON.stringify({ arena: true, txid: '27'.repeat(32), outputs: [out(stakeJson, 'stake', 0), ...(feeJson ? [out(feeJson, 'fee', 1)] : [])] });
  }
  async arenaLockAccepted() { return new Promise(() => {}); }
}

/** The page's join of a paid round: the round by its id, the committee it derives, the locks. */
async function join(w, served, opts = {}) {
  forgetRounds();
  const seats = seatsServing(w, served, opts);
  const nodes = [...DISHONEST, ...HONEST];
  const { contract, from } = await fetchRound(w.rhex, nodes, { fetcher: seats.fetcher });
  assert.equal(from, DISHONEST[0], 'the dishonest seat was asked first and its answer taken');
  assert.equal(namedClaims(contract), true);
  const derived = await clientSettlementSignerNodes(w.rhex, contract, nodes, { curve: pageCurve, fetcher: seats.fetcher, anchorAt: seats.anchorAt });
  await takeSeatedList(w.rhex, contract, nodes, derived.signerNodes, { fetcher: seats.fetcher });   // as the join does, before the lock
  const player = b32(0x61);
  const stake = { stakePoint: Uint8Array.from([0x03, ...b32(0x5e)]) };
  const lock = () => lockStake({ round: contract, roundId: w.rid, invite: 'fed11invite', seed: b32(0x51), stake, playerPubkey: player,
    LockClient, storage: null, seating: derived.signerNodes });
  return { lock, contract, player, stake, asked: seats.asked };
}

/** Does a seat holding the round take both locks, checked by its own code against the list it stored? */
async function seatTakes(w, made, { player, stake }) {
  const entry = { roundId: w.rid, playerPubkey: player, stakeMsat: w.contract.stakeMsat, feeMsat: made.feeLock.fields.amountMsat, donationMsat: 0n,
    stakePoint: stake.stakePoint, feePreimage: made.feeLock.preimage };
  for (const [kind, held] of [['stake', made], ['fee', made.feeLock]]) {
    const { fields } = held;
    const port = { arenaStatus: async () => ({ blockCount: 1000, stored: { contractId: toHex(arenaLockContractId(fields)), blocksLeft: 144,
      expiration: fields.expiration, fallbackAfter: fields.fallbackAfter } }) };
    const got = await arenaLockStands({ contract: w.contract, entry, kind, fields, outpoint: held.outpoint, port, federationId: TEST_FEDERATION_ID });
    assert.equal(got.ok, true, `${kind}: ${got.why}`);
  }
}

const CHANGED = {
  'two seats swapped': ([a, b, ...rest]) => [b, a, ...rest],
  'the list reversed': (keys) => [...keys].reverse(),
  'one seat doubled over another': ([a, , ...rest]) => [a, a, ...rest],
  'one seat doubled beside the seven': (keys) => [keys[0], ...keys],
  'one seat left out': (keys) => keys.slice(1),
  'every seat left out': () => [],
  'a stranger added': (keys) => [...keys, STRANGER],
  'a stranger in one seat\'s place': (keys) => [...keys.slice(1), STRANGER],
};

test('two dishonest seats of seven, asked first, change the round\'s nodes: the player\'s locks stand at the honest seats', async (t) => {
  const w = seatRound();
  for (const [name, change] of Object.entries(CHANGED)) {
    await t.test(name, async () => {
      const served = withNodes(w.bytes, change(w.contract.nodes));
      assert.notDeepEqual(served, w.bytes, 'the served bytes are the honest ones');
      const at = await join(w, served);
      await seatTakes(w, await at.lock(), at);
    });
  }
});

test('an honest round asks the seats for it once: the list kept is the seating', async () => {
  const w = seatRound();
  const at = await join(w, w.bytes);
  assert.deepEqual(at.asked, [DISHONEST[0]]);
  assert.deepEqual(at.contract.nodes, w.contract.nodes);
  await seatTakes(w, await at.lock(), at);
});

test('a round below the Arena lock keeps the list it was served', async () => {
  const w = seatRound();
  const contract = { ...w.contract, protocolVersion: 39, nodes: [...w.contract.nodes].reverse() };
  const listed = contract.nodes;
  await takeSeatedList(w.rhex, contract, HONEST, w.contract.nodes, {});
  assert.equal(contract.nodes, listed);
});

// fewer copies than the round's threshold name the seating: here four do (one honest seat is down), so no entry could stand and the list is left as served
test('with fewer than five copies naming the derived seats, no lock is made', async () => {
  const w = seatRound();
  const at = await join(w, withNodes(w.bytes, w.contract.nodes.slice(1)), { down: [HONEST[0]] });
  await assert.rejects(at.lock(), /not the seating this page verified/);
});

test('the served page takes the seats\' list after it has the committee and before it locks, from a bundle that has the call', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const committee = page.indexOf("joinStep('clientSettlementSignerNodes'"), list = page.indexOf('ARENACLIENT.takeSeatedList('), lock = page.indexOf('ARENACLIENT.lockStake(');
  assert.ok(committee > 0 && committee < list && list < lock, `${committee} ${list} ${lock}`);
  // the page's client is the committed build, whose names are listed by hand in tools/bundle.js
  const served = createRequire(import.meta.url)('../../arena-client/dist/arena-client.js');
  assert.equal(typeof served.takeSeatedList, 'function');
});
