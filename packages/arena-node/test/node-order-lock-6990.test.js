// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE OR TWO DISHONEST SEATS CANNOT MAKE A PLAYER LOCK IN VAIN THROUGH THE ROUND'S `nodes` (kanban #6990). A version-40 round id leaves the
// list out and the page keeps the first seat's answer. Here two of seven seats, asked first among fourteen bonded nodes, serve a changed list:
// the page's own join reads it and picks its bonds by it, derives the committee from the chain, locks, and then opens the session and joins as
// the page does (Client.at, openRound, join). A seat's own check reads the locks against the list it stored itself.
import { test, afterEach } from 'node:test';
import { readFileSync } from 'node:fs';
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
import { encodeRoundContract, decodeRoundContract, decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { arenaLockContractId, namedClaims } from '../../arena-protocol/src/arena-lock.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { joinFromQuery, forgetRounds, entryFor, playerFor } from '../../arena-client/src/join.js';
import { advertInTransaction } from '../../arena-protocol/src/census.js';
import { Client } from '../../arena-client/src/client.js';
import { clientSettlementSignerNodes } from '../../arena-client/src/committee.js';
import { takeSeatedList } from '../../arena-client/src/seated-list.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';
import { lockStake } from '../../arena-client/src/page-lock.js';
import { keyFor, bondFor } from './curve.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const HEIGHT = 900000, FROM = HEIGHT - 20, TIP = HEIGHT + 10;
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const BONDED = Array.from({ length: 14 }, (_, i) => i + 1);
const STRANGER = b32(0xee);

// a node signs its own advertisement: from version 34 the draw counts no other (census.js nodeSigned)
const bondOf = (n) => {
  const advert = {
    nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [40], roles: ['game', 'verify', 'settlement'], hostedGames: [NEXTBLOCK_GAME_ID],
    endpoint: `wss://node${n}.example`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
    bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
  };
  return bondTransaction(advert, { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), signature: schnorr.sign(advertId(advert), b32(n)) });
};
const BONDS = BONDED.map(bondOf);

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

let networks = 0;

/**
 * The lobby's nodes over one seat's round: every bonded node, the first `dishonest` seated ones asked first and the other seated ones last.
 * Those first ones are the liars: they serve `served` for the round and, under `falseBond`, a /bond proof with a false branch.
 */
function network(w, served, dishonest = 2) {
  const view = chainWith(w.contract);
  const headers = Buffer.concat(view.blocks.map((b) => Buffer.from(b.header)));
  const bondOfKey = new Map(w.evidence.entries.map((e) => [toHex(advertInTransaction(fromHex(e.transaction)).nodePubkey), { hex: e.transaction, merkle: e.branch, pos: e.position }]));
  assert.equal(bondOfKey.size, BONDED.length);
  const seated = w.contract.nodes.map(toHex);
  const unseated = [...bondOfKey.keys()].filter((k) => !seated.includes(k));
  const host = `lobby${++networks}.example`;   // the client keeps joins and headers by address: every lobby has its own
  const urlOf = (k) => `https://${k.slice(0, 12)}.${host}`;
  const order = [...seated.slice(0, dishonest), ...unseated, ...seated.slice(dishonest)];
  const keyAt = new Map(order.map((k) => [urlOf(k), k]));
  const liars = seated.slice(0, dishonest).map(urlOf);
  const net = { urlOf, seated, unseated, nodes: order.map(urlOf), liars, asked: [], falseBond: () => false, refusesRound: false, slowBondMs: 0, down: [],
    anchorAt: { hash: blockHashOf(view.blocks[0].header), height: FROM }, proved: { ok: true, headers: view.blocks.map((b) => b.header) } };
  const bytes = served ? withNodes(w.bytes, served(net).map(fromHex)) : w.bytes;
  net.fetcher = async (url, opts = {}) => {
    const u = new URL(url), liar = liars.includes(u.origin);
    const answer = (body, status = body ? 200 : 404) => new Response(body, { status });
    net.asked.push(`${opts.method || 'GET'} ${u.pathname} ${u.origin}`);
    if (u.pathname === '/round') {
      if (opts.method === 'POST') return net.refusesRound ? answer('error no', 500) : answer(w.rid, 201);
      return net.down.includes(u.origin) ? answer(null) : answer(liar ? bytes : w.bytes);
    }
    if (u.pathname === '/entry') return answer(entryId(decodeEntryContract(new Uint8Array(opts.body))), 201);
    if (u.pathname === '/bond') {
      if (net.slowBondMs) await new Promise((r) => setTimeout(r, net.slowBondMs));
      const bond = bondOfKey.get(keyAt.get(u.origin));
      return answer(JSON.stringify(net.falseBond(u.origin) ? { ...bond, merkle: bond.merkle.map(() => 'ff'.repeat(32)) } : bond));
    }
    if (u.pathname === '/headers') return answer(headers);
    if (u.pathname === '/census') return answer(JSON.stringify(w.evidence));
    if (u.pathname === '/committee') return answer(Buffer.concat(w.roster.committeeFor(w.rid, u.searchParams.get('role')).committee.map((e) => Buffer.from(e.pubkey))));
    return answer(null);
  };
  net.search = `?round=${w.rhex}&node=${net.nodes.join(',')}&bond=${net.nodes[0]}/bond`;
  proved = net.proved;
  return net;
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

// as the page wraps it (index.html): every session, the one behind the seats' list too, opens from the chain the page already proved
let proved;
const openSession = Client.at.bind(Client);
Client.at = (discovery, opts) => openSession({ ...discovery, proved }, opts);

const DUMMY = { core: { hash: () => b32(0) }, sign: async () => new Uint8Array(64), verify: pageCurve.verify, localOk: false };
const session = (w, net, named) => Client.at({ headers: named.chain.headers, bonds: named.chain.bonds, committee: named.round.nodes,
  nodes: named.nodes }, { ...DUMMY, contract: named.round, roundIdGiven: w.rid });

/** A press of PLAY as the page runs it up to the lock: the join read, the session warmed, the committee, the seats' list, the locks. */
async function press(w, net, { kept = false } = {}) {
  forgetRounds();
  const named = await joinFromQuery(net.search, { fetcher: net.fetcher, kept });
  assert.equal(namedClaims(named.round), true);
  await session(w, net, named).then((c) => c.openRound(named.round)).catch(() => {});
  const derived = await clientSettlementSignerNodes(w.rhex, named.round, named.nodes, { curve: pageCurve, fetcher: net.fetcher, anchorAt: net.anchorAt });
  const before = net.asked.length;
  await takeSeatedList(named, derived.signerNodes, { curve: pageCurve, fetcher: net.fetcher });
  const askedByList = net.asked.slice(before);
  const player = playerFor({ id: w.rid }, { seed: b32(0x51), curve: pageCurve });
  const stake = { stakePoint: Uint8Array.from([0x03, ...b32(0x5e)]), stakeCommitment: b32(7), vssSharesRef: b32(8) };
  const lock = () => lockStake({ round: named.round, roundId: w.rid, invite: 'fed11invite', seed: b32(0x51), stake, playerPubkey: player.pubkey,
    LockClient, storage: null, seating: derived.signerNodes });
  return { named, lock, player, stake, askedByList };
}

/** After the lock (index.html ARENA_HOSTED_GO): the session by the round's bonds, the round opened at its node, the entry handed in. */
async function goes(w, net, { named, stake }, made) {
  const entry = Object.assign(entryFor({ ...named.round, id: w.rid }, { seed: b32(0x51), curve: pageCurve, random: () => b32(0x33), stake,
    stakeLock: made }), { roundId: w.rid, sessionPubkey: b32(0x44) });
  const client = await session(w, net, named);
  await client.openRound(named.round);
  await client.join(entry);
}

/** The whole press: a lock is made, the honest seats take it, and the entry goes out. */
async function playsThrough(w, net, opts) {
  globalThis.fetch = net.fetcher;
  const at = await press(w, net, opts);
  const made = await at.lock();
  await seatTakes(w, made, { player: at.player.pubkey, stake: at.stake });
  await goes(w, net, at, made);
  return at;
}

const fetchOfTheProcess = globalThis.fetch;
afterEach(() => { globalThis.fetch = fetchOfTheProcess; });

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

const nine = (pick) => ({ seated }) => pick(seated);
const CHANGED = {
  'two seats swapped': [nine(([a, b, ...rest]) => [b, a, ...rest])],
  'the list reversed': [nine((keys) => [...keys].reverse())],
  'one seat doubled over another': [nine(([a, , ...rest]) => [a, a, ...rest])],
  'one seat doubled beside the seven': [nine((keys) => [keys[0], ...keys])],
  'one seat left out': [nine((keys) => keys.slice(1))],
  'every seat left out': [() => []],
  'a stranger added': [nine((keys) => [...keys, toHex(STRANGER)])],
  'a stranger in one seat\'s place': [nine((keys) => [...keys.slice(1), toHex(STRANGER)])],
  'one unseated bonded node in a seat\'s place': [({ seated, unseated }) => [...seated.slice(1), unseated[0]], false, 1],
  'seven bonded nodes that do not sit': [({ unseated }) => unseated],
  'only the one liar, whose /bond has a false branch': [nine((keys) => keys.slice(0, 1)), true, 1],
  'only the two liars, both /bond with a false branch': [nine((keys) => keys.slice(0, 2)), true],
};

// first in the file: an opened round is remembered by the seat's advertised address, which every case here shares
test('a seat that refuses the round: nothing is locked and the reason is named', async () => {
  const w = seatRound();
  const net = network(w, ({ seated }) => seated.slice(1));
  net.refusesRound = true;
  globalThis.fetch = net.fetcher;
  await assert.rejects(press(w, net), /the node did not take the round: its address answered 500/);   // a refusal below 500 names the node's own reason (client.js)
});

test('one or two dishonest seats of seven, asked first, change the round\'s nodes: the stake is locked and the entry goes out', async (t) => {
  const w = seatRound();
  for (const [name, [served, falseBonds, dishonest]] of Object.entries(CHANGED)) {
    await t.test(name, async () => {
      const net = network(w, served, dishonest);
      if (falseBonds) net.falseBond = (origin) => net.liars.includes(origin);
      await playsThrough(w, net);
    });
  }
});

test('an honest join asks for the round once, and the seats\' list asks for nothing', async () => {
  const w = seatRound();
  const net = network(w);
  const at = await playsThrough(w, net);
  assert.deepEqual(at.askedByList, []);
  assert.equal(net.asked.filter((x) => x.startsWith('GET /round ')).length, 1);
  assert.deepEqual(at.named.round.nodes, w.contract.nodes);
});

test('a second PLAY takes the list and the bonds the first one set, and asks for neither', async () => {
  const w = seatRound();
  const net = network(w, ({ unseated }) => unseated);
  await playsThrough(w, net, { kept: true });
  const again = await playsThrough(w, net, { kept: true });
  assert.deepEqual(again.askedByList, []);
});

test('a PLAY that read the round before the one ahead proved its list takes that list, also from seats that no longer answer', async () => {
  const w = seatRound();
  const net = network(w, ({ unseated }) => unseated);
  const second = await joinFromQuery(net.search, { fetcher: net.fetcher, kept: true });
  const { named } = await playsThrough(w, net, { kept: true });
  assert.equal(second.keptRound, named.keptRound); assert.notDeepEqual(second.round.nodes, named.round.nodes);
  net.down = net.nodes;
  const before = net.asked.length;
  await takeSeatedList(second, named.round.nodes, { curve: pageCurve, fetcher: net.fetcher });
  assert.deepEqual(second.round.nodes, named.round.nodes); assert.deepEqual(net.asked.slice(before), []);
});
test('a PLAY that asks the seats while the one ahead proves the list takes that list, although too few seats answer it', async () => {
  const w = seatRound();
  const net = network(w, ({ unseated }) => unseated);
  const second = await joinFromQuery(net.search, { fetcher: net.fetcher, kept: true });
  const derived = net.seated.map(fromHex);
  let asks = 0, answers;
  const proved = new Promise((go) => { answers = go; });
  const taking = takeSeatedList(second, derived, { curve: pageCurve, fetcher: async (u, o) => { if (u.includes('/round?')) { asks += 1; await proved; return new Response('', { status: 503 }); } return net.fetcher(u, o); } });
  const { named } = await playsThrough(w, net, { kept: true });
  assert.ok(asks > 0); assert.equal(second.keptRound, named.keptRound); assert.notDeepEqual(second.round.nodes, named.round.nodes);
  answers(); await taking;
  assert.deepEqual(second.round.nodes, named.round.nodes);
});
test('a list in the kept answer that no seat bore out is not taken', async () => {
  const w = seatRound();
  const net = network(w, ({ unseated }) => unseated);
  const named = await joinFromQuery(net.search, { fetcher: net.fetcher, kept: true });
  const read = named.round.nodes, other = named.keptRound.nodes = [...read].reverse();
  net.down = net.nodes;
  await takeSeatedList(named, net.seated.map(fromHex), { curve: pageCurve, fetcher: net.fetcher });
  assert.equal(named.round.nodes, read); assert.equal(named.keptRound.nodes, other);
});

// the kept join is read again behind a press once it is a minute old: that read picks its bonds by the list as served, while the press sets the list
test('a PLAY that gets the join read again behind the one before takes the seats\' bonds', async (t) => {
  const w = seatRound();
  const net = network(w, ({ unseated }) => unseated);
  net.search += '&chain=https://headers.example';
  const now = Date.now.bind(Date);
  let ahead = 0;
  t.mock.method(Date, 'now', () => now() + ahead);
  forgetRounds();
  globalThis.fetch = net.fetcher;
  await joinFromQuery(net.search, { fetcher: net.fetcher, kept: true });   // the lobby warms it
  ahead = 61000;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  net.slowBondMs = 500;
  const named = await joinFromQuery(net.search, { fetcher: net.fetcher, kept: true });
  await wait(50);
  net.slowBondMs = 0;   // the read behind waits for its bonds; the press has the list set long before it ends
  const derived = await clientSettlementSignerNodes(w.rhex, named.round, named.nodes, { curve: pageCurve, fetcher: net.fetcher, anchorAt: net.anchorAt });
  await takeSeatedList(named, derived.signerNodes, { curve: pageCurve, fetcher: net.fetcher });
  let next = named;
  for (let tries = 0; tries < 200 && next.chain === named.chain; tries++) {
    await wait(50);
    next = await joinFromQuery(net.search, { fetcher: net.fetcher, kept: true });
  }
  assert.notEqual(next.chain, named.chain, 'the answer read behind is the one handed out now');
  await takeSeatedList(next, derived.signerNodes, { curve: pageCurve, fetcher: net.fetcher });
  await session(w, net, next);
});

test('seats whose bonds cannot be proved: nothing is locked and the reason is named; once they prove, the same page plays', async () => {
  const w = seatRound();
  const net = network(w, ({ seated }) => seated.slice(1));
  net.falseBond = () => true;
  globalThis.fetch = net.fetcher;
  await assert.rejects(press(w, net, { kept: true }), /no proven endpoint: no bond/);
  net.falseBond = () => false;
  await playsThrough(w, net, { kept: true });
});

test('a round below the Arena lock keeps the list it was served', async () => {
  const w = seatRound();
  const round = { ...w.contract, protocolVersion: 39, nodes: [...w.contract.nodes].reverse() };
  const listed = round.nodes;
  await takeSeatedList({ round, roundIdHex: w.rhex, nodes: [], chain: {} }, w.contract.nodes, {});
  assert.equal(round.nodes, listed);
});

// fewer copies than the round's threshold name the seating: here four do (one honest seat is down), so no entry could stand and the list is left as served
test('with fewer than five copies naming the derived seats, no lock is made', async () => {
  const w = seatRound();
  const net = network(w, ({ seated }) => seated.slice(1));
  net.nodes = [...net.liars, ...net.seated.slice(2).map(net.urlOf)];
  net.search = `?round=${w.rhex}&node=${net.nodes.join(',')}&bond=${net.nodes[0]}/bond`;
  net.down = [net.nodes[2]];
  globalThis.fetch = net.fetcher;
  const at = await press(w, net);
  await assert.rejects(at.lock(), /not the seating this page verified/);
});

// the wallet frame signs its pocket ticket and collects by the round it is handed; a freshly opened link holds the first seat's copy and no census
test('pocket mode: the frame is handed the seats\' list, before the pocket is funded and for its collect', async () => {
  const w = seatRound();
  const net = network(w, ({ seated }) => [...seated.slice(1), toHex(STRANGER)]);
  globalThis.fetch = net.fetcher;
  forgetRounds();
  const named = await joinFromQuery(net.search, { fetcher: net.fetcher });
  const hexOf = (round) => toHex(encodeRoundContract(round));
  const listOf = (hex) => decodeRoundContract(fromHex(hex)).nodes.map(toHex);
  const stale = hexOf(named.round), seats = w.contract.nodes.map(toHex);
  assert.notDeepEqual(listOf(stale), seats);
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const between = (from, to) => { const a = page.indexOf(from), b = page.indexOf(to, a); assert.ok(a > 0 && b > a, from); return page.slice(a, b); };
  const funded = [], key = `${w.rhex}:0`;
  const window = { ARENA_CURVE: pageCurve, ARENA_POCKET_FRAMED: { [key]: { contractHex: stale, order: 0 } },
    ARENA_POCKET: { fund: async (o) => { funded.push(o.contractHex); return { ok: true, amountMsat: 5n }; } } };
  const lib = { roundKnown: async () => ({ ok: true }), roundLocks: () => true, savedLock: () => ({}), fromHex,   // kanban #8013: an honest round, and the second run is a kept lock
    takeSeatedList, toHex, encodeRoundContract, playerWallet: async () => ({ balanceMsat: async () => '0' }), locksForRound: async () => [], oneRoundNeedMsat: () => 5n };
  const signer = () => clientSettlementSignerNodes(w.rhex, named.round, named.nodes, { curve: pageCurve, fetcher: net.fetcher, anchorAt: net.anchorAt });
  const names = { window, ARENACLIENT: lib, named, prepRound: () => ({ signer: signer() }), joinStep: (_name, f) => f(), player: { order: 0 },
    donation: {}, donationTarget: null, vault: () => null, seed: b32(0x51), wasm: {}, onStep: () => {}, txStep: () => {}, location: { hostname: 'arena.example', origin: 'https://arena.example' },
    pocketFull: null,   // kanban #7307: declared above the funding, no order of its own amount here
    back: null,   // kanban #7814: declared above too, no press kept from before a reload here
    sessionStorage: { setItem: () => {} }, console: { log: () => {} } };
  const known = between('    const roundKnown = (roundIdHex, round)', '    function prepRound(');   // kanban #8013: the page's own check of the round
  const run = (body) => new Function(...Object.keys(names), `return (async () => { ${known}\n${body} })();`)(...Object.values(names));
  await run(between('if (window.ARENA_POCKET) {\n            await mustBeKnown(named);', '// NOT SPENDABLE YET IS SAID'));
  assert.deepEqual(funded.map(listOf), [seats]);
  // a lock kept from before a reload funds nothing: the list set on the way to it is kept for the collect
  window.ARENA_POCKET_FRAMED[key].contractHex = stale;
  await run(`let signerNodes; ${between("signerNodes = await joinStep('clientSettlementSignerNodes'", '// THE ROUND\'S SEATS BY KEY')}`);
  assert.deepEqual(listOf(window.ARENA_POCKET_FRAMED[key].contractHex), seats);
});
