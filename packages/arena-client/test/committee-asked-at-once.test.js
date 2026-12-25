// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SEATS ARE ASKED AT ONCE (kanban #5985): the absent claim, both seatings, the table's reseats and both committees were six round trips one after
// another in every committee check, and one silent seat held several of them to their time limit (kanban #5195).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { chainOf, FIRST_TIME, SPACING, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { encodeRoundContract, decodeRoundContract, seriesRoundIdOf } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { committeeFromChain } from '../../arena-protocol/src/client-committee.js';
import { tableAnchorOf } from '../../arena-protocol/src/known-game.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { merkleBranchOf, blockHashOf } from '../../arena-protocol/src/chain.js';
import { encodeSeatingCertificate, signSeating } from '../../arena-protocol/src/seating.js';
import { keyFor, bondFor } from '../../arena-node/test/curve.js';
import { bondSetFor } from '../../arena-node/src/curve.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { clientCommittee, earlyReseatOf, forgetReseats, BOND_TERMS } from '../src/committee.js';
import { pageCurve } from '../src/page-curve.js';
import { READ_MS } from '../src/reread.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SEATS = 14, HEIGHT = 900000, FROM = HEIGHT - 20, VERSION = 41, SERIES = b32(9), ROUND_INDEX = 6;
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const RPS = fromHex('a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea');   // rock-paper-scissors: a table's round
const NODES = Array.from({ length: SEATS }, (_, i) => `https://s${i}.example`);
const hostOf = (url) => Number(new URL(url).host.match(/^s(\d+)/)[1]);

/** Round 6 of a table, seated by the certificates of its first round, as 14 bonded seats hand it out. */
function table() {
  const base = decodeRoundContract(encodeRoundContract({
    networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 2, settlementSlots: 7,
    gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: COMMITTEE_TIME + 60500n, entryCloseMs: COMMITTEE_TIME + 200000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
    stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: HEIGHT, censusRoot: b32(2), committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n,
    bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30,
    timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)],
  }));
  const contractWith = (censusRoot) => ({ ...base, gameId: RPS, protocolVersion: VERSION, seriesId: SERIES, roundIndex: ROUND_INDEX, censusRoot });
  const bonds = NODES.map((_, i) => bondTransaction({
    nodePubkey: keyFor(i + 1), operatorId: 'operator', protocolVersions: [1, VERSION], roles: ['game', 'verify', 'settlement'], hostedGames: [RPS],
    endpoint: `ws://node${i + 1}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
    bondTxid: b32(0), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
  }, { previousTxid: b32(0xa1 + i), previousVout: 0, outputKey: bondFor(keyFor(i + 1)) }));
  const blocks = [];
  for (let h = FROM; h <= HEIGHT + 10; h++) blocks.push({ transactions: h === FROM ? bonds : [] });
  blocks[1] = { transactions: [publicationOf(base)] };
  const view = chainOf(blocks, FROM), headers = view.blocks.map((b) => b.header), first = view.blocks[0].transactions;
  const txids = first.map((raw) => parseTransaction(raw).txid);
  const raws = new Map(first.map((raw, i) => [toHex(txids[i]), raw]));
  const census = deriveCensus(view, { contract: contractWith(b32(2)), bond: bondSetFor('regtest'),
    resolve: (e) => (raws.has(toHex(e.txid)) ? { transaction: raws.get(toHex(e.txid)) } : null) });
  assert.equal(census.ok, true, census.why);
  const contract = contractWith(census.root), roundId = seriesRoundIdOf(SERIES, ROUND_INDEX);
  const entries = first.map((raw, position) => ({ transaction: toHex(raw), position, branch: merkleBranchOf(txids, position).map(toHex) }));
  const derived = committeeFromChain({ contract, roundId, headers, firstHeight: view.firstHeight, evidence: entries, verify: pageCurve.verify,
    bond: { arbitrationKeys: BOND_TERMS.regtest.arbitrationKeys, arbitrationK: 5, bondMaturity: 100, tweakPoint: pageCurve.bondTweakPoint, combine: pageCurve.bondCombine } });
  assert.equal(derived.ok, true, derived.why);
  const secretOf = new Map(NODES.map((_, i) => [toHex(keyFor(i + 1)), b32(i + 1)]));
  const seated = { game: derived.drawn.game.slice(0, 2), settlement: derived.drawn.settlement.slice(0, 7) }, certs = {};
  for (const [role, keys] of Object.entries(seated)) {
    const s = { roundId: tableAnchorOf(contract).anchorId, role, seated: keys };
    certs[role] = toHex(encodeSeatingCertificate({ ...s,
      signatures: keys.map((k) => ({ nodePubkey: k, signature: signSeating(s, (m) => schnorr.sign(m, secretOf.get(toHex(k)))) })) }));
  }
  const answer = (url) => {
    const u = new URL(url), role = u.searchParams.get('role');
    switch (u.pathname) {
      case '/headers': return new Response(Buffer.concat(headers.map((h) => Buffer.from(h))));
      case '/census': return Response.json({ ok: true, root: toHex(census.root), censusHeight: HEIGHT, entries });
      case '/seating': return Response.json({ cert: certs[role], index: 0 });
      case '/committee': return new Response(Buffer.concat(seated[role].map((k) => Buffer.from(k))));
      case '/reseat': return Response.json({ node: toHex(keyFor(hostOf(url) + 1)), reseats: [] });
      default: return new Response('no', { status: 404 });
    }
  };
  return { contract, idHex: toHex(roundId), seated, answer, anchorAt: { hash: blockHashOf(headers[0]), height: view.firstHeight } };
}
const hexes = (keys) => keys.map((k) => toHex(k)).sort();
const kindOf = (url) => { const u = new URL(url); return [u.pathname, u.searchParams.get('role')].filter(Boolean).join(' '); };
const never = () => new Promise(() => {});
/** What `promise` came to, or 'waiting' when it still waits once everything answered so far has been read. */
const nowOf = async (promise) => {
  const turns = (async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); return 'waiting'; })();
  return Promise.race([promise, turns]);
};

// first in this file: a claimless answer for this census is kept from the next test on
test('an absent claim that does not stand, and no seat without one: the round is refused', async () => {
  const t = table();
  const fetcher = async (url) => (kindOf(url) === '/absent' ? Response.json({ claims: [{ node: toHex(keyFor(99)) }], contracts: {} }) : t.answer(url));
  forgetReseats();
  const got = await clientCommittee(t.idHex, t.contract, NODES, { curve: pageCurve, fetcher, anchorAt: t.anchorAt });
  assert.equal(got.ok, false);
  assert.match(got.why, /leaves out a node without proof/);
});

test('a committee check asks the seats everything at once, before the first answer is in', async () => {
  const t = table(), asked = new Set();
  const ALL = ['/absent', '/seating game', '/seating settlement', '/reseat', '/committee game', '/committee settlement'];
  let open; const allAsked = new Promise((r) => { open = r; });
  const fetcher = async (url) => {
    const kind = kindOf(url);
    if (ALL.includes(kind)) { asked.add(kind); if (asked.size === ALL.length) open(); await allAsked; }
    return t.answer(url);
  };
  forgetReseats();
  let timer;
  const got = await Promise.race([clientCommittee(t.idHex, t.contract, NODES, { curve: pageCurve, fetcher, anchorAt: t.anchorAt }),
    new Promise((r) => { timer = setTimeout(r, 10000, null); })]);
  clearTimeout(timer);
  assert.ok(got, `only ${[...asked].join(', ')} asked, and the rest wait for their answers`);
  assert.equal(got.ok, true, got.why);
  for (const role of ['game', 'settlement']) assert.deepEqual(hexes(got.committees[role]), hexes(t.seated[role]), role);
  assert.equal(got.seats.filter((s) => s.agrees === true).length, SEATS);
});

test('a seat that names another committee is named, and a silent one is given back its connection', async () => {
  const t = table(), signals = [];
  const fetcher = async (url, { signal } = {}) => {
    if (hostOf(url) === 13) { if (kindOf(url).startsWith('/committee')) signals.push(signal); return never(); }
    if (hostOf(url) === 12 && kindOf(url) === '/committee settlement') return new Response(b32(0x66));
    return t.answer(url);
  };
  forgetReseats();
  const got = await clientCommittee(t.idHex, t.contract, NODES, { curve: pageCurve, fetcher, anchorAt: t.anchorAt });
  assert.equal(got.ok, true, got.why);
  assert.deepEqual(hexes(got.committees.settlement), hexes(t.seated.settlement));
  const by = Object.fromEntries(got.seats.map((s) => [s.node, s]));
  assert.equal(by[NODES[12]].agrees, false);
  assert.match(by[NODES[12]].why, /names another settlement committee/);
  assert.equal(by[NODES[13]].agrees, null);
  assert.equal(got.seats.filter((s) => s.agrees === true).length, SEATS - 2);
  assert.deepEqual(signals.map((s) => s.aborted), [true, true], 'the silent seat still holds the connections of its /committee reads');
});

test('a check ends at the time limit of a read when most seats never answer /committee', async () => {
  const t = table();
  const fetcher = (url, { signal } = {}) => (hostOf(url) > 3 && kindOf(url).startsWith('/committee')
    ? new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason))) : Promise.resolve(t.answer(url)));
  forgetReseats();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const asked = clientCommittee(t.idHex, t.contract, NODES, { curve: pageCurve, fetcher, anchorAt: t.anchorAt });
    assert.equal(await nowOf(asked), 'waiting');
    mock.timers.tick(READ_MS);
    const got = await nowOf(asked);
    assert.notEqual(got, 'waiting');
    assert.deepEqual(hexes(got.committees.settlement), hexes(t.seated.settlement));
    assert.equal(got.seats.filter((s) => s.agrees === true).length, 4);
  } finally { mock.timers.reset(); }
});

test('no early reseat is said once the seats still to answer are too few to sign one', async () => {
  const held = NODES.map(() => { let give; const p = new Promise((r) => { give = r; }); return { p, give }; });
  const fetcher = (url) => held[hostOf(url)].p;
  const none = (i) => held[i].give(Response.json({ node: toHex(keyFor(i + 1)), reseats: [] }));
  forgetReseats();
  // 7 settlement seats: a reseat stands on 5 signatures
  const asked = earlyReseatOf({ anchorHex: 'aa'.repeat(32), contract: { settlementSlots: 7, gameVerifySlots: 7 }, nodes: NODES, fetcher, verify: pageCurve.verify, base: [b32(1)], drawn: [b32(1)] });
  for (let i = 0; i < 9; i++) none(i);
  assert.equal(await nowOf(asked), 'waiting', 'five seats could still hand a reseat that stands');
  none(9);
  assert.equal(await nowOf(asked), null);
});

test('a reseat any seat names is waited for whole', async () => {
  const held = NODES.map(() => { let give; const p = new Promise((r) => { give = r; }); return { p, give }; });
  const fetcher = (url) => held[hostOf(url)].p;
  forgetReseats();
  const asked = earlyReseatOf({ anchorHex: 'ab'.repeat(32), contract: { settlementSlots: 7, gameVerifySlots: 7 }, nodes: NODES, fetcher, verify: pageCurve.verify, base: [b32(1)], drawn: [b32(1)] });
  for (let i = 0; i < 13; i++) held[i].give(Response.json({ node: toHex(keyFor(i + 1)), reseats: i ? [] : [{ scope: 0 }] }));
  assert.equal(await nowOf(asked), 'waiting');
  held[13].give(new Response('gone', { status: 500 }));
  assert.equal(await nowOf(asked), null);
});

test('a committee answer that comes after the check is over changes nothing in it', async () => {
  const t = table(), late = [];
  const fetcher = (url) => (hostOf(url) === 13 && kindOf(url).startsWith('/committee')
    ? new Promise((r) => { late.push(() => r(t.answer(url))); }) : Promise.resolve(t.answer(url)));
  forgetReseats();
  const got = await clientCommittee(t.idHex, t.contract, NODES, { curve: pageCurve, fetcher, anchorAt: t.anchorAt });
  const before = structuredClone(got.seats);
  assert.equal(late.length, 2);
  for (const give of late) give();
  await nowOf(never());
  assert.deepEqual(got.seats, before);
});

test('a committee size with no threshold of its own has every reseat answer waited for', async () => {
  const held = NODES.map(() => { let give; const p = new Promise((r) => { give = r; }); return { p, give }; });
  forgetReseats();
  const asked = earlyReseatOf({ anchorHex: 'ac'.repeat(32), contract: { settlementSlots: 5, gameVerifySlots: 5 }, nodes: NODES, fetcher: (url) => held[hostOf(url)].p, verify: pageCurve.verify, base: [b32(1)], drawn: [b32(1)] });
  const none = (i) => held[i].give(Response.json({ node: toHex(keyFor(i + 1)), reseats: [] }));
  for (let i = 0; i < 13; i++) none(i);
  assert.equal(await nowOf(asked), 'waiting');
  none(13);
  assert.equal(await nowOf(asked), null);
});
