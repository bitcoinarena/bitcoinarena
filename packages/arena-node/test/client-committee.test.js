// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CLIENT BUILDS THE COMMITTEE ITSELF (spec 5A.6: "a client MUST NOT take a census, a committee or an
// endpoint on the word of any API"). Measured on the seat's own fixture chain: the census evidence a seat hands over
// (Roster.censusEvidenceFor, GET /census), checked by the client against headers alone - every bond proven, rebuilt and
// filtered, the set hashed to the round's census_root, the beacon off the same headers, the seat's sortition - gives
// exactly the game and settlement committees the seat's Roster.committeeFor draws. An entry withheld, added or altered,
// headers that stop before the beacon is deep enough, or a round naming another root: refused, by name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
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
import { committeeFromChain, censusFromEvidence } from '../../arena-protocol/src/client-committee.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
// A CLOCK AFTER THE COMMITTEE FORMS. It was 1234 - a millisecond in 1970 -
// which is now before the round's own committee_time, and a node refuses an
// entry before that instant (27). The fixture's clock has to be a moment the
// round is actually open in.
const AFTER_COMMITTEE = Number(BigInt(FIRST_TIME + 20 * SPACING) * 1000n);
const HEIGHT = 900000;
// THE BEACON these rounds are seeded from, owned by the fixture the way the
// census root is: a value published ABOVE the census height, which is what
// `beaconIsAfterRound` can prove until `committee_time` exists.
// COMMITTEE_TIME IS INSIDE THIS CHAIN'S OWN CLOCK. It was 500 - 1970 - which
// is before every block a fixture ever mined, so the view could not say which
// block was FIRST after it: the true first would be Bitcoin block 1. The
// fixture chain now runs ten minutes a block from FIRST_TIME, and the round's
// committee time is a moment inside it.
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
// THE BEACON IS THE CHAIN'S OWN. It used to be `{ hash: 0xbe repeated, height:
// 900005, timeMs: 900n }` - a block none of these fixture chains has - and the
// roster now asks whether the beacon is the block ITS chain names. One chain,
// one committee, so the fixture derives its beacon from the same blocks the
// census is derived from.
const beaconOf = (view, contract) => {
  const named = beaconFromChain(contract,
    { headers: view.blocks.map((b) => b.header), firstHeight: view.firstHeight });
  if (!named.ok) throw new Error('this fixture chain names no beacon: ' + named.why);
  return { hash: named.hash, height: named.height, timeMs: named.timeMs };
};
const TIP = HEIGHT + 10;
const FROM = HEIGHT - 20;

const contractFor = (over = {}) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
  gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: COMMITTEE_TIME + 60500n, entryCloseMs: COMMITTEE_TIME + 200000n,
  objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot: b32(2),
  committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)], ...over,
});

const RPS_6928 = 'a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea';   // the table cases of #6928: a round is drawn from the nodes that host its game (§0A.4)
const GAMES_HOSTED = [NEXTBLOCK_GAME_ID, Uint8Array.from(Buffer.from(RPS_6928, 'hex'))].sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)));
const advertFor = (n, roles, guardianOf = []) => ({
  nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [1], roles, hostedGames: GAMES_HOSTED,
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2),
  settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32),
  bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf, timestamp: 1788700000000n,
});
const bondOf = (n, roles = ['game'], guardianOf = []) => bondTransaction(advertFor(n, roles, guardianOf), {
  previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)),
});

/** A mined chain carrying those bonds well under the census height. */
const chainWith = (bonds, contract) => {
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? bonds : [] });
  // AND THE ROUND'S PUBLICATION, well below any beacon (5A.5, v4.6.2): a node
  // signer nodes only a round its own chain shows published before the beacon block.
  if (contract) blocks[1] = { transactions: [publicationOf(contract)] };
  return chainOf(blocks, FROM);
};

/**
 * WHAT THE CHAIN GIVES, computed the way whoever opens a round computes it
 * before writing `censusRoot` into the contract. Every round names one, and
 * this node refuses a round whose named root is not what the blocks produce -
 * so a fixture has to be a round somebody could really have opened.
 */
function rootFor(bonds, over = {}) {
  // THROUGH THE ENCODING, because that is the contract the daemon reads: the
  // store keeps the bytes and hands back what `decodeRoundContract` makes of
  // them, protocol version and all. A root derived from the loose fixture
  // object would be a root of a contract nobody published.
  const contract = decodeRoundContract(encodeRoundContract(contractFor(over)));
  const view = chainWith(bonds);
  const byTxid = new Map();
  for (const block of view.blocks)
    for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const census = deriveCensus(view, {
    contract,
    bond: bondSetFor('regtest'),
    resolve: (e) => {
      const raw = byTxid.get(toHex(e.txid));
      return raw ? { transaction: raw } : null;
    },
  });
  assert.equal(census.ok, true, census.why);
  return census.root;
}

function daemon(bonds, over = {}) {
  const round = new Round(openStore(), () => AFTER_COMMITTEE, { plugins: HOSTED });
  const contract = contractFor({ ...over, censusRoot: rootFor(bonds, over) });
  const rid = round.open(contract);
  const roster = new Roster(round, { chainFor: ({ contract } = {}) => chainWith(bonds, contract),
    randomnessFor: ({ contract }) => beaconOf(chainWith(bonds, contract), contract) });
  return { round, rid, contract, roster };
}


const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const ROLES = [['game', 'verify', 'settlement'], ['game', 'settlement'], ['settlement'], ['game', 'verify'], ['game', 'verify', 'settlement'], ['settlement', 'game']];
const BONDS = ROLES.map((r, i) => bondOf(i + 1, r));
const OVER = { gameVerifySlots: 3, settlementSlots: 3 };
const headersOf = (view) => view.blocks.map((b) => b.header);
const keys = (list) => list.map((k) => toHex(k)).sort();

function setup() {
  const d = daemon(BONDS, OVER);
  const view = chainWith(BONDS, d.contract);
  const ev = d.roster.censusEvidenceFor(d.rid);
  assert.equal(ev.ok, true, ev.why);
  return { ...d, view, ev, contract: decodeRoundContract(new Uint8Array(d.round.get(d.rid).contract)) };
}

test('the client\'s own committee is the seat\'s: game and settlement, from headers and the census evidence alone', () => {
  const { roster, rid, view, ev, contract } = setup();
  assert.equal(ev.entries.length, 6, 'six bonds, each with its transaction and branch');
  const mine = committeeFromChain({ contract, roundId: rid, headers: headersOf(view), firstHeight: view.firstHeight, evidence: ev.entries, bond: bondSetFor('regtest'), verify });
  assert.equal(mine.ok, true, mine.why);
  for (const role of ['game', 'settlement']) {
    const seat = roster.committeeFor(rid, role);
    assert.equal(seat.ok, true, seat.why);
    assert.deepEqual(keys(mine.committees[role]), keys(seat.committee.map((e) => e.pubkey)), `${role}: the client and the seat draw one committee`);
    assert.equal(mine.committees[role].length, 3);
  }
  assert.equal(toHex(mine.census.root), toHex(contract.censusRoot), 'the root the client computed is the round\'s');
});

test('a withheld, added or altered entry is another root, and the round is refused by name', () => {
  const { view, ev, contract } = setup();
  const at = { contract, headers: headersOf(view), firstHeight: view.firstHeight, bond: bondSetFor('regtest'), verify };
  const withheld = censusFromEvidence(ev.entries.slice(1), at);
  assert.equal(withheld.ok, false);
  assert.match(withheld.why, /an entry was left out, added or altered/);
  const stranger = bondOf(9, ['game']);
  // a bond in no block of the agreed headers is refused and left out: it cannot move the set, so the round still stands
  const added = censusFromEvidence([...ev.entries, { transaction: toHex(stranger), branch: [], position: 0 }], at);
  assert.equal(added.ok, true, added.why);
  assert.equal(added.entries.length, 6);
  assert.match(added.refused[0].why, /is not in any block of the agreed headers/);
  const altered = ev.entries.map((e, i) => (i === 0 ? { ...e, position: e.position + 1 } : e));
  assert.equal(censusFromEvidence(altered, at).ok, false, 'a branch that proves nothing');
  const otherRoot = censusFromEvidence(ev.entries, { ...at, contract: { ...contract, censusRoot: new Uint8Array(32).fill(7) } });
  assert.match(otherRoot.why, /this round names 0707070707070707/);
});

// SUPPORTED PROTOCOL VERSIONS (§27A.5): a node is counted for a round only if its bond's advertisement lists the
// round's protocol version - on the client's own check as on the seat's (census.js). The same evidence for a round that runs
// another version names nobody: every entry refused by name, so the census root is not the round's
test('an advertisement that does not list the round\'s protocol version is not counted', () => {
  const { view, ev, contract } = setup();
  const at = { contract, headers: headersOf(view), firstHeight: view.firstHeight, bond: bondSetFor('regtest'), verify };
  assert.equal(censusFromEvidence(ev.entries, at).ok, true, 'the version the adverts list: every node counted');
  const other = censusFromEvidence(ev.entries, { ...at, contract: { ...contract, protocolVersion: contract.protocolVersion + 1 } });
  assert.equal(other.ok, false);
  assert.equal(other.refused.length, ev.entries.length);
  assert.ok(other.refused.every((r) => /does not speak this round's version/.test(r.why)), other.refused[0] && other.refused[0].why);
});

test('headers that end before the beacon is deep enough name no committee', () => {
  const { rid, view, ev, contract } = setup();
  const named = beaconFromChain(contract, { headers: headersOf(view), firstHeight: view.firstHeight });
  assert.equal(named.ok, true);
  const short = headersOf(view).slice(0, named.height - view.firstHeight + contract.censusConfirmations - 1);
  const got = committeeFromChain({ contract, roundId: rid, headers: short, firstHeight: view.firstHeight, evidence: ev.entries, bond: bondSetFor('regtest'), verify });
  assert.equal(got.ok, false);
  assert.match(got.why, /no beacon: the block that seeds this round is \d+ deep and this round asks for 6/);
});

// ---- the page's own function, over what the seats serve (GET /headers, /census, /committee) ----
import { clientCommittee, clientSettlementSignerNodes, settlementSignerNodesFrom, BOND_TERMS, checkedCensusFor } from '../../arena-client/src/committee.js';
import * as pageCommittee from '../../arena-client/src/committee.js';
import { federationStatuses } from '../../arena-client/src/federations.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { inviteForGuardians } from '../src/invite.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';
import { genesisFor } from '../../arena-protocol/src/genesis.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';

test('the bond terms the page carries are genesis\' own', () => {
  for (const n of ['regtest', 'testnet4']) {
    const g = genesisFor(n);
    assert.deepEqual(BOND_TERMS[n].arbitrationKeys.map(toHex), g.arbitrationKeys.map(toHex));
    assert.deepEqual([BOND_TERMS[n].arbitrationK, BOND_TERMS[n].bondMaturity], [g.arbitrationK, g.bondMaturity]);
  }
});

// THE SEATS ANSWER PER ROLE (since e9df1bd5, 2026-10-16, the client compares EVERY role's /committee answer, and a seat that names
// another set refuses the round): a fixture that handed the settlement set for the game role too made every honest seat a liar - the
// game and settlement draws of this census are two different triples - and this test was red from that day. The seat answers each role
// with its own committee; the liar answers both with keys of its choosing.
test('the page derives the settlement committee over the seats\' doors, deals to it, and names a seat that says otherwise', async () => {
  const { roster, rid, view, ev, contract } = setup();
  const headerBytes = Buffer.concat(headersOf(view).map((h) => Buffer.from(h)));
  const seatSetOf = (role) => Buffer.concat(roster.committeeFor(rid, role).committee.map((e) => Buffer.from(e.pubkey)));
  const seatSet = { game: seatSetOf('game'), settlement: seatSetOf('settlement') };
  assert.notEqual(seatSet.game.toString('hex'), seatSet.settlement.toString('hex'), 'this census draws two different committees');
  const liarSet = Buffer.concat([1, 2, 3].map((n) => Buffer.from(keyFor(n))));
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url.replace(/^https?:\/\/[^/]+/, ''));
    const liar = url.startsWith('https://liar.example');
    const role = (/\/committee\?role=(game|settlement)&/.exec(url) || [])[1];
    const body = url.endsWith('/headers') ? headerBytes : url.includes('/census?') ? Buffer.from(JSON.stringify(ev))
      : role ? (liar ? liarSet : seatSet[role]) : null;
    if (!body) return new Response('no', { status: 404 });
    return new Response(body, { status: 200 });
  };
  const rhex = toHex(rid);
  const honest = ['https://seat-a.example', 'https://seat-b.example'];
  const nodes = [...honest, 'https://liar.example'];
  const anchorAt = { hash: blockHashOf(headersOf(view)[0]), height: view.firstHeight };
  const got = await clientCommittee(rhex, contract, nodes, { curve: pageCurve, fetcher, anchorAt });
  assert.equal(got.ok, true, got.why);
  for (const role of ['game', 'settlement'])
    assert.deepEqual(keys(got.committees[role]), keys(roster.committeeFor(rid, role).committee.map((e) => e.pubkey)), `${role}: the client's draw is the seat's`);
  assert.deepEqual(got.seats.map((s) => [s.node, s.agrees]).sort(), [['https://liar.example', false], ['https://seat-a.example', true], ['https://seat-b.example', true]]);
  const liar = got.seats.find((s) => s.node === 'https://liar.example');
  assert.match(liar.why, /names another game committee \(.*\) than the one this client derived \(.*\); names another settlement committee/);
  assert.equal(got.headers.agreed, 4, 'the three seats and one node the page is built with agreed the headers');   // kanban #7064
  // the honest seats alone: the stake is dealt to the client's own committee
  const dealt = await clientSettlementSignerNodes(rhex, contract, honest, { curve: pageCurve, fetcher, anchorAt });
  assert.deepEqual(keys(dealt.signerNodes), keys(got.committees.settlement), 'the stake goes to the client\'s own committee');
  assert.equal(dealt.agreed, 2);
  // with the liar among the seats the round is refused and the liar named with what it answered (RULED 2026-09-28)
  await assert.rejects(clientSettlementSignerNodes(rhex, contract, nodes, { curve: pageCurve, fetcher, anchorAt }),
    (e) => e.message === 'the round is refused: https://liar.example names other seats than this client worked out - nothing is sealed, locked or signed' && /names another game committee .*; names another settlement committee /.test(e.detail));
  // and when every seat names another set, nothing is dealt either
  const allLie = async (url) => (url.includes('/committee?') ? new Response(liarSet, { status: 200 }) : fetcher(url));
  await assert.rejects(clientSettlementSignerNodes(rhex, contract, nodes, { curve: pageCurve, fetcher: allLie, anchorAt, nowMs: Date.now() + 1 }),
    (e) => /^the round is refused: 3 seats name other seats/.test(e.message) && /https:\/\/seat-a\.example names another game committee .*https:\/\/seat-b\.example .*https:\/\/liar\.example /.test(e.detail));
});

test('an explorer outside the network: the census block must be its block; a tip that differs is said, not refused', async () => {
  const { displayHash } = await import('../../arena-client/src/explorer-check.js');
  const { rid, view, ev, contract } = setup();
  const headers = headersOf(view);
  const headerBytes = Buffer.concat(headers.map((h) => Buffer.from(h)));
  const at = (h) => displayHash(blockHashOf(headers[h - view.firstHeight]));
  const tipHeight = view.firstHeight + headers.length - 1;
  const explorerSays = { right: (h) => at(h), wrongCensus: (h) => (h === Number(contract.censusHeight) ? 'ee'.repeat(32) : at(h)), wrongTip: (h) => (h === tipHeight ? 'ee'.repeat(32) : at(h)) };
  const objections = [];
  const fetcher = async (url, o) => {
    if (url.endsWith('/census-objection')) { objections.push([url, JSON.parse(o.body)]); return new Response('{}', { status: 200 }); }
    const ex = /^https:\/\/(right|wrongCensus|wrongTip)\.explorer\/block-height\/(\d+)$/.exec(url);
    if (ex) return new Response(explorerSays[ex[1]](Number(ex[2])), { status: 200 });
    const body = url.endsWith('/headers') ? headerBytes : url.includes('/census?') ? Buffer.from(JSON.stringify(ev)) : null;
    return body ? new Response(body, { status: 200 }) : new Response('no', { status: 404 });
  };
  const nodes = ['https://seat-a.example', 'https://seat-b.example'];
  const anchorAt = { hash: blockHashOf(headers[0]), height: view.firstHeight };
  const ask = (name) => clientCommittee(toHex(rid), contract, nodes, { curve: pageCurve, fetcher, anchorAt, compare: false, explorer: `https://${name}.explorer` });
  const right = await ask('right');
  assert.equal(right.ok, true, right.why);
  assert.deepEqual([right.explorer.census.ok, right.explorer.census.checked, right.explorer.tip.ok], [true, 1, true]);
  const census = await ask('wrongCensus');
  assert.equal(census.ok, false); assert.match(census.why, /the census does not stand outside the network: the explorer names block eeeeeeee/);
  assert.deepEqual(census.objected.map((o) => o.node), nodes, 'the objection is handed to every seat');
  assert.deepEqual(objections.map(([u, b]) => [u, b.round, b.explorer]), nodes.map((n) => [`${n}/census-objection`, toHex(rid), 'https://wrongCensus.explorer']));
  const tip = await ask('wrongTip');
  assert.equal(tip.ok, true, 'a tip that differs is either side\'s lag on testnet4');
  assert.deepEqual([tip.explorer.census.ok, tip.explorer.tip.ok, !!tip.explorer.tip.mismatch], [true, false, true]);
});

test('the explorer is asked for both blocks at once, and its word on the newest one is not waited for (kanban #6928)', async () => {
  const { displayHash } = await import('../../arena-client/src/explorer-check.js');
  const { rid, view, ev, contract } = setup(), headers = headersOf(view), headerBytes = Buffer.concat(headers.map((h) => Buffer.from(h))), tipHeight = view.firstHeight + headers.length - 1;
  const asks = async (tipMs, censusSays = null) => {
    const at = []; const t0 = Date.now(), fetcher = async (url, o) => {
      const h = /block-height\/(\d+)$/.exec(url); if (h) { at.push(Number(h[1])); await new Promise((r) => setTimeout(r, Number(h[1]) === tipHeight ? tipMs : 100)); return new Response(Number(h[1]) !== tipHeight && censusSays ? censusSays : displayHash(blockHashOf(headers[Number(h[1]) - view.firstHeight]))); }
      const body = url.endsWith('/headers') ? headerBytes : url.includes('/census?') ? Buffer.from(JSON.stringify(ev)) : url.endsWith('/census-objection') ? '{}' : null; return body ? new Response(body) : new Response('no', { status: 404 }); };
    const got = await clientCommittee(toHex(rid), contract, ['https://seat-a.example', 'https://seat-b.example'], { curve: pageCurve, fetcher, anchorAt: { hash: blockHashOf(headers[0]), height: view.firstHeight }, compare: false, explorer: `https://e${tipMs}${censusSays ? 'x' : ''}.explorer` });
    return { got, at, ms: Date.now() - t0 }; };
  const quick = await asks(50); assert.equal(quick.at.length, 2); assert.equal(quick.got.explorer.tip.ok, true);
  const slow = await asks(6000); assert.equal(slow.got.ok, true, slow.got.why); assert.deepEqual([slow.got.explorer.census.ok, slow.got.explorer.tip.ok, slow.got.explorer.tip.unreachable], [true, false, true]); assert.ok(slow.ms < 3000, `${slow.ms} ms`);
  const wrong = await asks(6000, 'ee'.repeat(32)); assert.equal(wrong.got.ok, false); assert.match(wrong.got.why, /the census does not stand outside the network/);
});

// THE SEATS' QUESTIONS BESIDE THE HEADERS (kanban #6928), for the round a player tapped (`early`). `say(path, role, seat, n, at)` answers the nth ask of a path at a seat, `at` ms after the
// start; the headers take `headersMs`, everything else 60 ms. A name of its own per run (the explorer's): the agreed chain is kept by it, and a chain in hand asks nothing early.
// `table`: the same round as the first of a Rock Paper Scissors table, seated by its table's anchor and with reseats
let runs6928 = 0;
async function early6928(say, { early = true, headersMs = 400, table = false } = {}) {
  const { displayHash } = await import('../../arena-client/src/explorer-check.js'), { encodeSeatingCertificate, signSeating } = await import('../../arena-protocol/src/seating.js');
  const { tableAnchorOf } = await import('../../arena-protocol/src/known-game.js'), { fromHex } = await import('../../arena-protocol/src/hash.js'), { forgetReseats } = await import('../../arena-client/src/committee.js');
  const { roster, rid, view, ev, contract: own } = setup(), headers = headersOf(view), headerBytes = Buffer.concat(headers.map((h) => Buffer.from(h))); forgetReseats();
  const contract = table ? { ...own, gameId: fromHex(RPS_6928), seriesId: b32(9), roundIndex: 0, protocolVersion: Math.max(2, own.protocolVersion || 0) } : own, anchor = tableAnchorOf(contract); assert.equal(!!anchor, table);
  // a table's rounds are drawn on its anchor, not on this round's id: its own draw then, else the seat's
  const own3 = table ? committeeFromChain({ contract, roundId: rid, headers, firstHeight: view.firstHeight, evidence: ev.entries, bond: bondSetFor('regtest'), verify,
    census: censusFromEvidence(ev.entries, { contract: own, headers, firstHeight: view.firstHeight, bond: bondSetFor('regtest'), verify }) }) : null; if (own3) assert.equal(own3.ok, true, own3.why);
  const T = (role) => (own3 ? own3.drawn[role] : roster.committeeFor(rid, role).drawn).map((e) => e.pubkey || e).slice(0, 3), secretOf = new Map([1, 2, 3, 4, 5, 6].map((n) => [toHex(keyFor(n)), new Uint8Array(32).fill(n)]));
  // the seating the seats left before T: signed by the first and the third alone
  const S = (role) => [T(role)[0], T(role)[2]];
  const cert = (role, seated) => { const x = { roundId: anchor ? anchor.anchorId : rid, role, seated }; return new Response(JSON.stringify({ cert: toHex(encodeSeatingCertificate({ ...x, signatures: seated.map((k) => ({ nodePubkey: k, signature: signSeating(x, (m) => schnorr.sign(m, secretOf.get(toHex(k)))) })) })), index: 0 })); };
  const says = (seated) => ({ seating: (role) => cert(role, seated(role)), committee: (role) => new Response(Buffer.concat(seated(role).map((k) => Buffer.from(k)))) }), NOW = says(T), LEFT = says(S);
  const t0 = Date.now(), asks = [], nth = new Map();
  const fetcher = async (url) => {
    const h = /block-height\/(\d+)$/.exec(url); if (h) return new Response(displayHash(blockHashOf(headers[Number(h[1]) - view.firstHeight])));
    const u = new URL(url), path = u.pathname.slice(1), role = u.searchParams.get('role'), seat = u.hostname.split('.')[0], k = `${seat} ${path} ${role}`, n = (nth.get(k) || 0) + 1, at = Date.now() - t0; nth.set(k, n); asks.push({ path, role, seat, n, at });
    await new Promise((r) => setTimeout(r, path === 'headers' ? headersMs : 60));
    if (path === 'headers') return new Response(headerBytes); if (path === 'census') return new Response(JSON.stringify(ev));
    const said = say(path, role, seat, n, at); if (said) return said === 'left' ? LEFT[path](role) : said;
    return path === 'reseat' ? Response.json({ node: seat, reseats: [] }) : NOW[path] ? NOW[path](role) : new Response('no', { status: 404 });
  };
  const nodes = ['a', 'b', 'c', 'd'].map((x) => `https://seat-${x}.example`);
  const got = await clientCommittee(toHex(rid), contract, nodes, { curve: pageCurve, fetcher, anchorAt: { hash: blockHashOf(headers[0]), height: view.firstHeight }, explorer: `https://e6928-${++runs6928}.explorer`, early });
  return { got, ms: Date.now() - t0, T, S, asks, of: (path, seat = null, role = path === 'reseat' ? null : 'settlement') => asks.filter((x) => x.path === path && x.role === role && (!seat || x.seat === seat)) };
}
const THREE_WRONG = () => new Response(Buffer.concat([1, 2, 3].map((n) => Buffer.from(keyFor(n))))), NOT_YET = () => new Response('no seating certificate for that round', { status: 404 });

test('the tapped round: seating and the seats\' committee are asked beside the headers, once each, and the draw is there right after them (kanban #6928)', async () => {
  const r = await early6928(() => null); assert.equal(r.got.ok, true, r.got.why);
  for (const path of ['seating', 'committee']) for (const role of ['game', 'settlement']) { const x = r.of(path, null, role); assert.equal(x.length, 4, `${path} ${role}`); assert.ok(x.every((y) => y.at < 300), `${path} ${role} asked at ${x.map((y) => y.at)}`); }
  assert.deepEqual(r.got.seats.map((s) => s.agrees), [true, true, true, true]); assert.deepEqual(keys(r.got.committees.settlement), keys(r.T('settlement')));
  assert.ok(r.got.ms.total - r.got.ms.chainAndCensus < 200, `${r.got.ms.total - r.got.ms.chainAndCensus} ms after headers and census`);
});

test('a draw made ahead asks nothing before its headers and census are there; then both at once (kanban #6928)', async () => {
  const r = await early6928(() => null, { early: false }); assert.equal(r.got.ok, true, r.got.why);
  for (const path of ['seating', 'committee']) { const x = r.of(path); assert.equal(x.length, 4); assert.ok(x.every((y) => y.at >= 380), `${path} asked at ${x.map((y) => y.at)}`); }
});

for (const table of [false, true]) test(`${table ? 'a table\'s round' : 'a round of no table'}: the seats seat it anew while the page still reads headers: the old seating and the old committee agree, and are not taken (kanban #6928)`, async () => {
  // every seat says S until 1 s after the start, T from then on; the headers take 2.2 s
  const r = await early6928((path, role, seat, n, at) => ((path === 'seating' || path === 'committee') && at < 1000 ? 'left' : null), { headersMs: 2200, table }); assert.equal(r.got.ok, true, r.got.why);
  assert.ok(r.of('seating').some((x) => x.at < 1000), 'it was asked early'); assert.deepEqual(keys(r.got.committees.settlement), keys(r.T('settlement'))); assert.deepEqual(r.got.seats.map((s) => s.agrees), [true, true, true, true]);
  if (table) assert.ok(r.of('reseat', 'seat-a').some((x) => x.at >= 2100), 'its reseat is asked for again as well');
});

test('no reseat of the table when it was asked early: asked again after the draw (kanban #6928)', async () => {
  const r = await early6928(() => null, { table: true }); assert.equal(r.got.ok, true, r.got.why); const x = r.of('reseat', 'seat-a'); assert.equal(x.length, 2); assert.ok(x[0].at < 300 && x[1].at >= 380, x.map((y) => y.at).join());
});

test('a committee answer older than the seating is asked again before it counts; a seat that says it twice is named (kanban #6928)', async () => {
  const old = await early6928((path, role, seat, n) => (path === 'committee' && seat === 'seat-b' && n === 1 ? THREE_WRONG() : null));
  assert.equal(old.of('committee', 'seat-b').length, 2); assert.equal(old.of('committee', 'seat-a').length, 1); assert.deepEqual(old.got.seats.map((s) => s.agrees), [true, true, true, true]);
  const liar = await early6928((path, role, seat) => (path === 'committee' && seat === 'seat-b' ? THREE_WRONG() : null));
  assert.deepEqual(liar.got.seats.map((s) => s.agrees), [true, false, true, true]); assert.match(liar.got.seats[1].why, /names another settlement committee/);
  // it lies, then stalls: its word stands, and it does not hold the join
  const stalls = await early6928((path, role, seat, n) => (path === 'committee' && seat === 'seat-b' ? (n === 1 ? THREE_WRONG() : new Promise(() => {})) : null));
  assert.equal(stalls.got.seats[1].agrees, false); assert.ok(stalls.ms < 3400, `${stalls.ms} ms`);
});

test('no seating yet when it was asked early: asked again after the draw, and the certificate that stands by then is taken (kanban #6928)', async () => {
  const r = await early6928((path, role, seat, n) => (path === 'seating' && n === 1 ? NOT_YET() : null)); assert.equal(r.got.ok, true, r.got.why);
  assert.deepEqual(keys(r.got.seating.settlement.seated || []), keys(r.T('settlement'))); assert.equal(r.of('seating', 'seat-a').length, 2); assert.ok(r.of('seating', 'seat-a')[1].at >= 380, 'after the draw');
  const never = await early6928((path) => (path === 'seating' ? NOT_YET() : null)); assert.equal(never.got.seating.settlement.missing, true, 'and none is made up');
});

test('seats that did not hold the round yet when they were asked early are compared all the same (kanban #6928)', async () => {
  const none = () => new Response('no', { status: 404 });
  const r = await early6928((path, role, seat, n) => (path === 'committee' && n === 1 ? none() : null)); assert.deepEqual(r.got.seats.map((s) => s.agrees), [true, true, true, true]);
  const liars = await early6928((path, role, seat, n) => (path === 'committee' ? (n === 1 ? none() : THREE_WRONG()) : null)); assert.deepEqual(liars.got.seats.map((s) => s.agrees), [false, false, false, false]);
  assert.throws(() => settlementSignerNodesFrom(liars.got), /4 seats name other seats/);
});

// THE PAGE READS STANDING KEYS ONLY FOR A CENSUS THAT NEEDS THEM (kanban #1048): a census of template 1 and 2 bonds asks nothing new. tools/census-key-regtest.mjs checks the keys themselves.
test('a census holding a template-3 bond reads the standing keys, and one without asks nothing', async () => {
  const { view, ev, contract, rid } = setup();
  const headerBytes = Buffer.concat(headersOf(view).map((h) => Buffer.from(h)));
  const third = bondTransaction({ ...advertFor(9, ['game']), bondScriptTemplateVersion: 3, bondMaturityHeight: HEIGHT + 100, censusKey: b32(0x51), ownerPubkey: b32(0x52) }, { previousTxid: b32(0xc1), previousVout: 0, outputKey: bondFor(keyFor(9)) });
  const asked = [];
  const answers = (entries) => async (url) => {
    asked.push(url.replace(/^https?:\/\/[^/]+/, ''));
    if (url.endsWith('/headers')) return new Response(headerBytes, { status: 200 });
    if (url.includes('/census?')) return new Response(JSON.stringify({ ...ev, entries }), { status: 200 });
    if (url.endsWith('/census-key/records')) return new Response(JSON.stringify({ firstHeight: 1, records: [] }), { status: 200 });
    return new Response('no', { status: 404 });
  };
  const nodes = ['https://seat-a.example', 'https://seat-b.example'];
  const anchorAt = { hash: blockHashOf(headersOf(view)[0]), height: view.firstHeight };
  const asks = { curve: pageCurve, anchorAt, compare: false, roles: ['settlement'] };
  await clientCommittee(toHex(rid), contract, nodes, { ...asks, fetcher: answers(ev.entries) });
  assert.ok(!asked.some((u) => u.includes('/census-key')), 'no key is read for a census that names none');
  const named = { ...contract, censusRoot: b32(0x7e) };
  const got = await clientCommittee(toHex(rid), named, nodes, { ...asks, fetcher: answers([...ev.entries, { transaction: toHex(third), position: 0, branch: [] }]) });
  assert.ok(asked.includes('/census-key/records'), 'a template-3 bond sends the client to the seats\' records');
  assert.equal(got.ok, false, 'and a bond it cannot prove into its chain does not count');
});

// THE SEATS' NEWEST FEDERATION RECORD UNDER AN OLD CENSUS (the test network, 2026-12-25, measured: every sign-in that had checked a census at height 2756 at a tip near 4070 handed its new
// wallet over without a federation, three of three; those before the slack was used up, and all with a newer census, had one)
test('a record up to the tip this page checked stands, however old the census is; one above it does not', async () => {
  const FED = b32(0x37), guard = (n) => Uint8Array.from([2, ...b32(0x60 + n)]), N = [1, 2, 3, 4, 5, 6, 7];
  const bonds = N.map((n) => bondOf(n, ['game', 'verify', 'settlement'], [{ federationId: FED, guardianKey: guard(n) }])), d = daemon(bonds, OVER), view = chainWith(bonds, d.contract);
  const contract = decodeRoundContract(new Uint8Array(d.round.get(d.rid).contract)), ev = d.roster.censusEvidenceFor(d.rid), headers = Buffer.concat(headersOf(view).map((h) => Buffer.from(h)));
  const got = await clientCommittee(toHex(d.rid), contract, ['https://seat-a.example', 'https://seat-b.example'], { curve: pageCurve, roles: [], compare: false, nowMs: Date.now() + 600000, anchorAt: { hash: blockHashOf(headersOf(view)[0]), height: view.firstHeight },
    fetcher: async (u) => (u.endsWith('/headers') ? new Response(headers) : u.includes('/census?') ? new Response(JSON.stringify(ev)) : new Response('no', { status: 404 })) });
  assert.equal(got.ok, true, got.why); const census = checkedCensusFor(contract); assert.equal(census.length, 7);
  const recordAt = (height) => { const r = buildFederationRecord({ federationId: FED, networkId: NETWORK_ID_REGTEST, invite: inviteForGuardians(FED, [{ url: 'wss://g.example/', peer: 0 }]), nominal: 7, height, reserveSats: 1000n,
      guardians: census.map((e) => ({ peerKey: e.advert.guardianOf[0].guardianKey, nodePubkey: e.pubkey, operatorId: '', bondTxid: e.txid, bondVout: e.vout, endpoint: '', bondSats: 50000n })) }), id = federationRecordId(r);
    return toHex(joinSignedRecord(encodeFederationRecord(r), N.map((n) => ({ nodePubkey: keyFor(n), signature: schnorr.sign(id, b32(n)) })))); };
  const read = async (height, censusHeight, entries = census) => (await federationStatuses({ nodes: ['https://x', 'https://y', 'https://z'], census: entries, verify, censusHeight, fetcher: async () => new Response(JSON.stringify({ federations: [{ federation: toHex(FED), record: recordAt(height) }] })) })).get(toHex(FED));
  const old = HEIGHT - 1200, st = await read(TIP - 2, old); assert.equal(st.status, 'OPEN', st.why); assert.equal(st.seats, 3, 'the seats that served it'); assert.equal(pageCommittee.checkedTipFor(census), TIP);
  const above = await read(TIP + 1, old); assert.equal(above.status, 'unverified'); assert.match(above.why, /above the chain tip/);
  assert.equal((await read(TIP - 2, old, census.slice())).status, 'unverified', 'a census this page did not check has no tip: the slack, as before'); assert.equal((await read(TIP + 1, HEIGHT)).status, 'OPEN', 'within the slack, as before');
});
// THE CENSUS'S SIGNATURES WHILE THE HEADERS ARE AWAITED (kanban #6993). A census of its own per run: one already checked by this client is not checked again
// and a clock of its own per run: the chain an earlier case agreed on (other bonds, the same network, no explorer) is kept for 3 minutes and would be taken here
let runs6993 = 0;
async function ahead6993({ bonds, headersMs = 500, spoil = (x) => x, curve = {} }) {
  const d = daemon(bonds, OVER), view = chainWith(bonds, d.contract), ev = d.roster.censusEvidenceFor(d.rid), contract = decodeRoundContract(new Uint8Array(d.round.get(d.rid).contract)), headers = headersOf(view), bytes = Buffer.concat(headers.map((h) => Buffer.from(h)));
  assert.equal(ev.ok, true, ev.why); const said = [], t0 = Date.now(); let here = null;
  const counting = { ...pageCurve, verify: (...a) => { said.push({ k: `v${a.map(toHex).join('|')}`, at: Date.now() - t0 }); return pageCurve.verify(...a); }, bondTweakPoint: (...a) => { said.push({ k: `t${a.map(toHex).join('|')}`, at: Date.now() - t0 }); return pageCurve.bondTweakPoint(...a); }, ...curve };
  const fetcher = async (url) => { if (url.endsWith('/headers')) { await new Promise((r) => setTimeout(r, headersMs)); here = Date.now() - t0; return new Response(bytes); } return url.includes('/census?') ? new Response(JSON.stringify(spoil(structuredClone(ev)))) : new Response('no', { status: 404 }); };
  const got = await clientCommittee(toHex(d.rid), contract, ['https://seat-a.example', 'https://seat-b.example'], { curve: counting, fetcher, anchorAt: { hash: blockHashOf(headers[0]), height: view.firstHeight }, compare: false, explorer: null, nowMs: Date.now() + 1200000 + 600000 * ++runs6993 });
  return { got, said, here, roster: d.roster, rid: d.rid };
}
test('#6993 what the curve is asked for the census is asked before the headers are here, once each, and the committee is the seat\'s', async () => {
  const r = await ahead6993({ bonds: BONDS.slice(0, 5) }); assert.equal(r.got.ok, true, r.got.why);
  assert.ok(r.said.length >= 5, `${r.said.length}`); assert.ok(r.said.every((x) => x.at < r.here), `headers at ${r.here}, asked at ${r.said.map((x) => x.at)}`); assert.equal(new Set(r.said.map((x) => x.k)).size, r.said.length, 'nothing twice');
  assert.deepEqual(keys(r.got.committees.settlement), keys(r.roster.committeeFor(r.rid, 'settlement').committee.map((e) => e.pubkey)));
});
test('#6993 headers first, census after: nothing is lost by it, every check is made then', async () => {
  const r = await ahead6993({ bonds: BONDS.slice(1, 6), headersMs: 0 }); assert.equal(r.got.ok, true, r.got.why); assert.ok(r.said.length >= 5); assert.equal(new Set(r.said.map((x) => x.k)).size, r.said.length);
});
test('#6993 a census that does not stand is refused as before: an entry left out, one that does not read, and a curve that throws', async () => {
  const out = await ahead6993({ bonds: [BONDS[0], BONDS[1], BONDS[2], BONDS[4], BONDS[5]], spoil: (e) => ({ ...e, entries: e.entries.slice(1) }) }); assert.equal(out.got.ok, false); assert.match(out.got.why, /hashes to|only 0|no node/);
  const odd = await ahead6993({ bonds: [BONDS[0], BONDS[1], BONDS[3], BONDS[4], BONDS[5]], spoil: (e) => { e.entries[0].transaction = 'abc'; return e; } }); assert.equal(odd.got.ok, false);
  const bad = await ahead6993({ bonds: [BONDS[0], BONDS[2], BONDS[3], BONDS[4], BONDS[5]], curve: { bondTweakPoint: () => { throw new Error('no curve today'); } } }); assert.equal(bad.got.ok, false);
});
