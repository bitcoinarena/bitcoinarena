// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The page, which rebuilds the census from the evidence a seat hands it, draws the committee the seats draw - also where some outputs carry
// a body their node did not sign, and where a bond was carried over from the ancestor network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Roster, censusOfView } from '../src/roster.js';
import { bondSetFor } from '../src/curve.js';
import { keyFor, bondFor } from './curve.js';
import { HOSTED } from './plugins/hosted.js';
import { chainOf, FIRST_TIME, SPACING, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction, advertUpdateTransaction, encodeAncestorAdvert, reaffirmationTransaction } from '../../arena-protocol/tools/bond.js';
import { advertId, joinSignedAdvert } from '../../arena-protocol/src/advert.js';
import { ancestorAdvertId, ancestorMarker } from '../../arena-protocol/src/ancestor.js';
import { reaffirmationMessage } from '../../arena-protocol/src/reaffirm.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { censusFromEvidence } from '../../arena-protocol/src/client-committee.js';
import { forgetAgreedChains, setChainStore } from '../../arena-client/src/headers.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { drawCommittee } from '../../arena-protocol/src/sortition.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NO_AUX = new Uint8Array(32);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const HEIGHT = 900000, FROM = HEIGHT - 30, TIP = HEIGHT + 20;
const COMMITTEE_TIME = BigInt(FIRST_TIME + (HEIGHT - FROM + 5) * SPACING) * 1000n;
const SEEDS = 40, ROLES = ['game', 'verify', 'settlement'];

const contractFor = (protocolVersion, censusRoot, nth = 0) => ({
  protocolVersion, networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 3, settlementSlots: 3,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: COMMITTEE_TIME + 60500n + BigInt(nth) * 1000n, entryCloseMs: COMMITTEE_TIME + 200000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: HEIGHT, censusRoot, committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n,
  blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
  rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)],
});
const advertOf = (n, over = {}) => ({
  nodePubkey: keyFor(n), operatorId: `op-${n}`, protocolVersions: [40, 42], roles: ROLES, hostedGames: [NEXTBLOCK_GAME_ID], endpoint: `wss://node${n}.example/`,
  region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32), bondVout: 0,
  bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], guardianCapable: false, guardianEndpoint: '', timestamp: 1788700000000n, ...over,
});
const signedBond = (n, over = {}) => { const a = advertOf(n, over);
  return bondTransaction(a, { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), value: 60000, signature: schnorr.sign(advertId(a), b32(n), NO_AUX) }); };
// an output at node n's bond key with no signature of the node
const strangersOutput = (n, over = {}, nth = 0, value = 330) => bondTransaction(advertOf(n, over), { previousTxid: b32(0x40 + n), previousVout: nth, outputKey: bondFor(keyFor(n)), value });
// node n's bond of the ancestor network, re-affirmed for this one and updated to today's games and versions
const carriedBond = (n) => {
  const old = advertOf(n, { hostedGames: [], protocolVersions: [1] }), body = encodeAncestorAdvert(old), id = ancestorAdvertId(body);
  const signature = schnorr.sign(id, b32(n), NO_AUX);
  const bond = bondTransaction(old, { commitment: id, body: joinSignedAdvert(body, signature), markerProgram: ancestorMarker('regtest'),
    outputKey: bondFor(keyFor(n)), previousTxid: b32(0xa0 + n), value: 100000 });
  const bondTxid = parseTransaction(bond).txid, now = advertOf(n, { timestamp: 1790000000000n });
  return { bond, signature, later: [
    reaffirmationTransaction({ networkId: NETWORK_ID_REGTEST, previousTxid: b32(0xb0 + n), signature: schnorr.sign(reaffirmationMessage({ networkId: NETWORK_ID_REGTEST, bondTxid, bondVout: 0 }), b32(n)) }),
    advertUpdateTransaction(now, { bondTxid, bondVout: 0, signature: schnorr.sign(advertId(now), b32(n)) })] };
};

/** A round over these outputs: its contract, its headers, the census a seat derives and the evidence that seat hands out. */
function seatWith(protocolVersion, { bonds, later = [] }, nth = 0) {
  const view = (contract) => { const blocks = [];
    for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? bonds : h === HEIGHT - 9 ? later.slice(0, 1) : h === HEIGHT - 8 ? later.slice(1) : [] });
    if (contract) blocks[1] = { transactions: [publicationOf(contract)] };
    return chainOf(blocks, FROM); };
  const seen = censusOfView(view(), decodeRoundContract(encodeRoundContract(contractFor(protocolVersion, b32(2), nth))));
  assert.equal(seen.ok, true, seen.why);
  const round = new Round(openStore(), () => Number(COMMITTEE_TIME) + 100000, { plugins: HOSTED });
  const rid = round.open(contractFor(protocolVersion, seen.root, nth));
  const contract = decodeRoundContract(new Uint8Array(round.get(rid).contract));
  const chain = view(contract), headers = chain.blocks.map((b) => b.header);
  const beacon = beaconFromChain(contract, { headers, firstHeight: FROM });
  assert.equal(beacon.ok, true, beacon.why);
  const roster = new Roster(round, { chainFor: () => chain, randomnessFor: () => ({ hash: beacon.hash, height: beacon.height, timeMs: beacon.timeMs }) });
  const seat = roster.censusFor(rid), handed = roster.censusEvidenceFor(rid);
  assert.equal(seat.ok, true, seat.why); assert.equal(handed.ok, true, handed.why);
  return { contract, rid, headers, handed, entries: seat.entries, roster };
}
/** How many of SEEDS seeds draw another committee from the page's entries than from the seat's, and the outputs each marks as not signed by their node. */
function compared(contract, seatEntries, pageEntries) {
  const draw = (entries, seed) => drawCommittee({ entries, contract, role: 'settlement', committeeSeed: b32(seed) }).map((e) => toHex(e.pubkey)).join();
  const unsigned = (entries) => entries.filter((e) => e.nodeSigned === false).map((e) => toHex(e.txid)).sort();
  let other = 0;
  for (let s = 1; s <= SEEDS; s++) if (draw(seatEntries, s) !== draw(pageEntries, s)) other++;
  return { other, entries: seatEntries.length, seatUnsigned: unsigned(seatEntries), pageUnsigned: unsigned(pageEntries), ancestors: seatEntries.filter((e) => e.ancestor).length };
}
function drawnTwice(protocolVersion, chain) {
  const { contract, headers, handed, entries } = seatWith(protocolVersion, chain);
  const page = censusFromEvidence(handed.entries, { contract, headers, firstHeight: FROM, bond: bondSetFor('regtest'), verify });
  assert.equal(page.ok, true, page.why);
  return compared(contract, entries, page.entries);
}

const HONEST = [1, 2, 3, 4, 5].map((n) => signedBond(n)), CARRIED = carriedBond(6), CARRIED_SIGNATURE = CARRIED.signature;
for (const v of [40, 42]) {
  test(`protocol ${v}: the page draws the seats' committee where every body is its node's own`, () => {
    const r = drawnTwice(v, { bonds: HONEST });
    assert.deepEqual([r.other, r.entries, r.seatUnsigned.length], [0, 5, 0]);
  });
  test(`protocol ${v}: and with outputs at three nodes' bond keys that those nodes did not sign`, () => {
    const r = drawnTwice(v, { bonds: [...HONEST, ...[1, 2, 3].map((n) => strangersOutput(n))] });
    assert.deepEqual([r.entries, r.seatUnsigned.length], [8, 3]);
    assert.deepEqual(r.pageUnsigned, r.seatUnsigned);
    assert.equal(r.other, 0);
  });
  test(`protocol ${v}: and with a bond carried over from the ancestor network, which its node signed`, () => {
    const r = drawnTwice(v, { bonds: [...HONEST, CARRIED.bond, strangersOutput(6), strangersOutput(1)], later: CARRIED.later });
    assert.deepEqual([r.entries, r.ancestors, r.seatUnsigned.length], [8, 1, 2]);
    assert.deepEqual(r.pageUnsigned, r.seatUnsigned);
    assert.equal(r.other, 0);
  });
}

// a page of its own: it keeps the headers it has read, and each case here is another chain
let pages = 0;
const freshPage = () => { forgetAgreedChains(); return import(`../../arena-client/src/committee.js?page=${++pages}`); };

for (const v of [40, 42]) {
  test(`protocol ${v}: a paid join takes the seats' committee with unsigned outputs at three nodes' bond keys`, async () => {
    // the nodes speak this version alone: a round below the version in force is not joined at all
    const only = { protocolVersions: [v] }, refused = [];
    for (let nth = 0; nth < 8; nth++) {
      const { contract, rid, headers, handed, roster } = seatWith(v, { bonds: [...[1, 2, 3, 4, 5].map((n) => signedBond(n, only)), ...[1, 2, 3].map((n) => strangersOutput(n, only))] }, nth);
      const headerBytes = Buffer.concat(headers.map((h) => Buffer.from(h)));
      let asked = 0;
      const fetcher = async (url) => {
        const u = new URL(url);
        if (u.pathname === '/headers') return new Response(headerBytes, { status: 200 });
        if (u.pathname === '/census') return new Response(JSON.stringify(handed), { status: 200 });
        if (u.pathname !== '/committee') return new Response('no', { status: 404 });
        const said = roster.committeeFor(rid, u.searchParams.get('role'));
        assert.equal(said.ok, true, said.why); asked++;
        return new Response(Buffer.concat(said.committee.map((e) => Buffer.from(e.pubkey))), { status: 200 });
      };
      const { clientSettlementSignerNodes } = await freshPage();
      try { const got = await clientSettlementSignerNodes(toHex(rid), contract, ['https://a.example', 'https://b.example'], { curve: pageCurve, fetcher, anchorAt: { hash: blockHashOf(headers[0]), height: FROM } });
        assert.equal(got.agreed, 2); } catch (e) { refused.push(e.message); }
      assert.ok(asked >= 4, `both seats named both committees: ${refused.at(-1)}`);
    }
    assert.deepEqual(refused, []);
  });
}

// A body's signature is in the witness, which the txid does not cover, so two copies of one bond can differ in it alone. The page asks two seats,
// and the copy whose signature stands is the one it reads.
const blanked = (raw) => { const out = Uint8Array.from(raw); let hit = 0;
  for (const n of [1, 2, 3, 4, 5, 6]) { const sigs = [schnorr.sign(advertId(advertOf(n)), b32(n), NO_AUX), CARRIED_SIGNATURE];
    for (const sig of sigs) for (let i = 0; i + 64 <= out.length; i++) if (sig.every((b, j) => out[i + j] === b)) { out.fill(0, i, i + 64); hit++; } }
  assert.ok(hit > 0, 'the signature was in that transaction');
  assert.equal(toHex(parseTransaction(out).txid), toHex(parseTransaction(raw).txid));
  return out; };
for (const [name, chain] of [['a bond of this network', { bonds: HONEST }], ['a carried bond', { bonds: [CARRIED.bond, ...HONEST.slice(0, 4)], later: CARRIED.later }]]) {
  test(`a copy without its node's signature on ${name} does not move the page's draw`, async () => {
    const { clientCommittee, checkedCensusFor } = await freshPage();
    const { contract, rid, headers, handed, entries } = seatWith(42, chain);
    const target = toHex(parseTransaction(chain.bonds[0]).txid);
    const raw = (t) => (t instanceof Uint8Array ? t : Uint8Array.from(Buffer.from(t, 'hex')));
    const bad = { ...handed, entries: handed.entries.map((e) => (toHex(parseTransaction(raw(e.transaction)).txid) === target ? { ...e, transaction: toHex(blanked(raw(e.transaction))) } : e)) };
    const headerBytes = Buffer.concat(headers.map((h) => Buffer.from(h)));
    let badFirst; const badAnswered = new Promise((res) => { badFirst = res; });
    const asked = [];
    const fetcher = async (url) => {
      if (url.endsWith('/headers')) return new Response(headerBytes, { status: 200 });
      if (!url.includes('/census?')) return new Response('no', { status: 404 });
      const liar = url.startsWith('https://bad.example'); asked.push(liar);
      if (liar) { setTimeout(badFirst, 20); return new Response(JSON.stringify(bad), { status: 200 }); }
      await badAnswered;
      return new Response(JSON.stringify(handed), { status: 200 });
    };
    const got = await clientCommittee(toHex(rid), contract, ['https://bad.example', 'https://seat.example'], { curve: pageCurve, fetcher, compare: false,
      anchorAt: { hash: blockHashOf(headers[0]), height: FROM } });
    assert.equal(got.ok, true, got.why);
    assert.deepEqual([...asked].sort(), [false, true]);
    const r = compared(contract, entries, checkedCensusFor(contract));
    assert.deepEqual([r.pageUnsigned, r.other], [[], 0]);
  });
}

// WHERE EVERY SEAT ASKED SAYS THE SAME, the page asks the explorer for a bond in doubt. `served`: what the seats hand for the target; `atExplorer`: what the explorer does
const rawOf = (t) => (t instanceof Uint8Array ? t : Uint8Array.from(Buffer.from(t, 'hex')));
const txidOf = (t) => toHex(parseTransaction(rawOf(t)).txid);
async function pageAgainst(chain, { change = null, seats = 'all', atExplorer = 'chain', written = toHex }) {
  const { contract, rid, headers, handed, entries } = seatWith(42, chain);
  const hashes = headers.map((h) => blockHashOf(h)), shown = (b) => toHex(Uint8Array.from(b).reverse());
  const lied = change ? { ...handed, entries: handed.entries.map((e) => ({ ...e, transaction: written(change(rawOf(e.transaction))) })) } : handed;
  const onChain = new Map([...chain.bonds].map((b) => [shown(parseTransaction(b).txid), toHex(b)])), asked = [];
  const fetcher = async (url) => {
    const u = new URL(url), path = u.pathname;
    if (u.host === 'explorer.example') {
      const at = /^\/block-height\/(\d+)$/.exec(path); if (at) return new Response(shown(hashes[Number(at[1]) - FROM]), { status: 200 });
      const id = /^\/tx\/([0-9a-f]{64})\/hex$/.exec(path)[1]; asked.push(id);
      if (atExplorer === 'silent' || asked.length > atExplorer) throw new Error('unreachable');
      return new Response(atExplorer === 'another' ? toHex(chain.bonds.at(-1)) : onChain.get(id), { status: 200 });
    }
    if (path === '/headers') return new Response(Buffer.concat(headers.map((h) => Buffer.from(h))), { status: 200 });
    if (path === '/census') return new Response(JSON.stringify(seats === 'all' || u.host.startsWith('a.') ? lied : handed), { status: 200 });
    return new Response('no', { status: 404 });
  };
  const { clientCommittee, checkedCensusFor } = await freshPage();
  const got = await clientCommittee(toHex(rid), contract, ['https://a.example', 'https://b.example'], { curve: pageCurve, fetcher, compare: false, explorer: 'https://explorer.example',
    anchorAt: { hash: hashes[0], height: FROM } });
  if (!got.ok) return { asked, why: got.why };
  return { asked, ...compared(contract, entries, checkedCensusFor(contract)) };
}
const blankOne = (bond) => (raw) => (txidOf(raw) === txidOf(bond) ? blanked(raw) : raw);

for (const [name, chain] of [['a bond of this network', { bonds: HONEST }], ['a carried bond', { bonds: [CARRIED.bond, ...HONEST.slice(0, 4)], later: CARRIED.later }]]) {
  test(`no seat asked hands the node's signature on ${name}: the explorer's copy is read, and the draw stands`, async () => {
    const r = await pageAgainst(chain, { change: blankOne(chain.bonds[0]) });
    assert.equal(r.asked.length, 1);
    assert.deepEqual([r.pageUnsigned, r.other], [[], 0]);
  });
}
test('the explorer is asked for nothing where every bond is signed, and for the unsigned alone where some are not', async () => {
  assert.deepEqual((await pageAgainst({ bonds: HONEST }, {})).asked, []);
  const r = await pageAgainst({ bonds: [...HONEST, ...[1, 2, 3].map((n) => strangersOutput(n))] }, {});
  assert.deepEqual([r.asked.length, r.pageUnsigned.length, r.other], [3, 3, 0]);
});
test('however many unsigned outputs there are, small or larger than a node\'s bond, a bond in doubt is asked for and stays in the draw', async () => {
  for (const value of [330, 70000]) {
    const chain = { bonds: [...HONEST, ...Array.from({ length: 70 }, (_, i) => strangersOutput(1 + (i % 5), {}, i, value))] };
    for (const [change, asked] of [[null, 70], [blankOne(HONEST[0]), 71]]) {
      const r = await pageAgainst(chain, { change });
      assert.deepEqual([r.why, r.asked.length, r.pageUnsigned, r.other], [undefined, asked, r.seatUnsigned, 0]);
    }
  }
});
test('an explorer that stops answering: small outputs refuse nothing, and after a copy without its signature the seats are not taken alone', async () => {
  const chain = { bonds: [...HONEST, ...Array.from({ length: 70 }, (_, i) => strangersOutput(1 + (i % 5), {}, i))] };
  const quiet = await pageAgainst(chain, { atExplorer: 40 });
  assert.deepEqual([quiet.why, quiet.other], [undefined, 0]);
  const hid = await pageAgainst(chain, { change: blankOne(HONEST[0]), atExplorer: 40 });
  assert.match(hid.why, /hid the signature of 1 bond/);
  const gone = await pageAgainst(chain, { atExplorer: 'silent' });
  assert.deepEqual([gone.asked.length, gone.why], [32, undefined], 'one turn, then no more');
});
test('a list kept from a visit without an explorer is dropped once a copy lacked a signature: the next try asks the seats', async () => {
  const kept = new Map(), chain = { bonds: [...HONEST, ...Array.from({ length: 70 }, (_, i) => strangersOutput(1 + (i % 5), {}, i))] };
  const written = () => new Promise((done) => setImmediate(done)), lists = () => [...kept].filter(([k, v]) => /^arena\.census\.[0-9a-f]{64}$/.test(k) && v).length;
  setChainStore({ get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); } });
  try {
    assert.equal((await pageAgainst(chain, { change: blankOne(HONEST[0]), atExplorer: 'silent' })).why, undefined);
    await written(); assert.equal(lists(), 1, 'the first visit kept its list');
    assert.match((await pageAgainst(chain, { atExplorer: 40 })).why, /hid the signature of 1 bond/);
    await written(); assert.equal(lists(), 0);
    const next = await pageAgainst(chain, { atExplorer: 40 });
    assert.deepEqual([next.why, next.other], [undefined, 0]);
  } finally { setChainStore(null); }
});
test('the same bytes written in capitals are the same copy: nothing is asked', async () => {
  const r = await pageAgainst({ bonds: HONEST }, { change: (raw) => raw, seats: 'one', written: (b) => toHex(b).toUpperCase() });
  assert.deepEqual([r.why, r.asked, r.other], [undefined, [], 0]);
});
test('an explorer that is silent, or hands another transaction, changes nothing: the page goes on with what the seats said', async () => {
  for (const atExplorer of ['silent', 'another']) {
    const r = await pageAgainst({ bonds: [...HONEST, ...[1, 2, 3].map((n) => strangersOutput(n))] }, { atExplorer });
    assert.deepEqual([r.asked.length, r.pageUnsigned.length, r.other], [3, 3, 0], atExplorer);
  }
});
test("a signature that one seat's copy alone has, on an output no node signed: the explorer's copy has none", async () => {
  const stranger = strangersOutput(1), signed = bondTransaction(advertOf(1), { previousTxid: b32(0x41), previousVout: 0, outputKey: bondFor(keyFor(1)), value: 330, signature: schnorr.sign(advertId(advertOf(1)), b32(1), NO_AUX) });
  assert.equal(txidOf(signed), txidOf(stranger));
  const r = await pageAgainst({ bonds: [...HONEST, stranger] }, { change: (raw) => (txidOf(raw) === txidOf(stranger) ? signed : raw), seats: 'one' });
  assert.deepEqual([r.asked.length, r.pageUnsigned, r.other], [1, r.seatUnsigned, 0]);
});
