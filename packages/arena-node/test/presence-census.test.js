// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A 22 CENSUS LESS ITS ABSENT, ONLY WITH PROOF, AT A SEAT AND AT THE CLIENT (§5A.3, kanban #727, the owner 2026-10-27). On the seat's own
// fixture chain: six bonded nodes, rounds of 3 seats drawing 3; node 5 is stopped. Its absence is proven by three seating certificates
// of other rounds of the 24 h, signed for real by their seated: drawn there, present at none. The seat serves a round whose root leaves
// node 5 out, and the client - from headers, the rounds' contracts and their census evidence alone - checks the same proofs and draws
// the seat's committee. A claim naming an honest node, a claim of 2 seatings, a forged or an under-threshold certificate: refused by
// the seat and by the client, by name. The presence book: the posting node's claim with its certificates, from what it holds and asks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Roster } from '../src/roster.js';
import { presenceBook, STEP_SAID_MS } from '../src/presence-book.js';
import { chainOf, FIRST_TIME, publicationOf } from '../../arena-protocol/tools/chainview.js';
// AN HOUR A BLOCK, so the fixture chain spans 30 h and its earlier rounds sit an hour apart inside the census's 24 h, each with a beacon
// of its own (the 3 missed closes of a proof lie at least 1 h apart, presence.js ABSENCE_PROOF_SPACING_MS)
const SPACING = 3600;
const timeOf = (i) => FIRST_TIME + i * SPACING;
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { keyFor, bondFor } from './curve.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { bondSetFor } from '../src/curve.js';
import { committeeFromChain, absenceFromChain } from '../../arena-protocol/src/client-committee.js';
import { presenceWindow, censusTimeMs, checkAbsenceProof } from '../../arena-protocol/src/presence.js';
import { signSeatingBound, signSeen, seatingId, encodeSeatingCertificate, signPresent } from '../../arena-protocol/src/seating.js';
import { PRESENCE_VERSION } from '../../arena-protocol/src/constants.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { HOSTED } from './plugins/hosted.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { publicationOutput } from '../../arena-protocol/src/publication.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { dutyMarkerOutput, backupMarkerOutput, dutyDrawOrder, daySlotOf, DUTY_PROOF_RANKS } from '../../arena-protocol/src/duty.js';
import { creatorMessage } from '../../arena-protocol/src/creator.js';
import { seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { seatingAgent } from '../src/seating-agent.js';

const b32 = (n) => new Uint8Array(32).fill(n);
// THE DUTY POSTING A ROUND BELONGS TO (kanban #727, only the duty postings' rounds prove): the day before its start posts it, by the
// first of that day's duty order over the six bonds; its publication carries the day marker, its contract names that creator. `rank`
// names another rank's key as the creator (a posting the proof rule does not take).
const DUTY_ITEM = 'nextblock-day';
const dutySlotOf = (c) => daySlotOf(Number(c.startTimeMs)) - 1;
// THE DUTY ORDER IS DRAWN BY BOND (kanban #1325): over the census entries this world's bonds make, one census per protocol version
const censusEntriesByVersion = new Map();
const censusEntriesOf = (v) => { if (!censusEntriesByVersion.has(v)) censusEntriesByVersion.set(v, rootFor(bondsAt(v), null, { protocolVersion: v }).entries); return censusEntriesByVersion.get(v); };
const dutyOrderOf = (c) => dutyDrawOrder({ networkId: NETWORK_ID_REGTEST, slot: dutySlotOf(c), entries: censusEntriesOf(c.protocolVersion ?? PRESENCE_VERSION), sw: null });
const asDuty = (c, rank = 1) => ({ ...c, creatorPubkey: dutyOrderOf(c)[rank - 1] });
const rankOf = (c) => dutyOrderOf(c).findIndex((k) => toHex(k) === toHex(c.creatorPubkey)) + 1;
/**
 * THE PUBLICATIONS OF A DAY'S ROUNDS, AS THE DUTY POSTS THEM: one transaction per day and posting carrying every round of it and the day
 * marker - the primary's ('D') by the day's first in order, a backup's ('B') by another rank - and one plain publication per round of
 * nobody's duty. (A grid is one series published by one transaction; here each round has its own publication output in that transaction.)
 */
// kanban #1348: the rank-1 posting as an emergency grid ('no-primary': the day has no confirmed primary; 'with-primary': a primary is confirmed beside it)
let EMERGENCY = null;
// kanban #1372 (audit 2 #1204 FED-C3): a bare primary marker for the same day mined ahead of each honest posting
let BARE_FIRST = false;
function publicationsOf(contracts) {
  const byPosting = new Map();
  const out = [];
  for (const c of contracts) {
    if (!c.creatorPubkey) { out.push(publicationOf(c)); continue; }
    const key = `${dutySlotOf(c)}:${rankOf(c) === 1 ? 'D' : 'B'}`;
    if (!byPosting.has(key)) byPosting.set(key, []);
    byPosting.get(key).push(c);
  }
  for (const [key, list] of byPosting) {
    const marker = key.endsWith(':D') ? dutyMarkerOutput(dutySlotOf(list[0]), EMERGENCY ? `${DUTY_ITEM}-emergency` : DUTY_ITEM) : backupMarkerOutput(dutySlotOf(list[0]), DUTY_ITEM);
    if (BARE_FIRST && key.endsWith(':D'))
      out.push(serializeSpend({ inputs: [{ txid: b32(0x79), vout: dutySlotOf(list[0]) & 0xffff, sequence: 0xffffffff }], outputs: [dutyMarkerOutput(dutySlotOf(list[0]), DUTY_ITEM)], witnesses: [[new Uint8Array(64)]] }));
    if (EMERGENCY === 'with-primary' && key.endsWith(':D'))
      out.push(serializeSpend({ inputs: [{ txid: b32(0x77), vout: dutySlotOf(list[0]) & 0xffff, sequence: 0xffffffff }], outputs: [dutyMarkerOutput(dutySlotOf(list[0]), DUTY_ITEM)], witnesses: [[new Uint8Array(64)]] }));
    out.push(serializeSpend({ inputs: [{ txid: roundId(list[0]), vout: 0, sequence: 0xffffffff }], outputs: [...list.map((c) => publicationOutput(roundId(c))), marker], witnesses: [[new Uint8Array(64)]] }));
  }
  return out;
}
const AFTER_COMMITTEE = Number(BigInt(FIRST_TIME + 20 * SPACING) * 1000n);
const HEIGHT = 900000;
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const TIP = HEIGHT + 10;
const FROM = HEIGHT - 20;
const beaconOf = (view, contract) => {
  const named = beaconFromChain(contract, { headers: view.blocks.map((b) => b.header), firstHeight: view.firstHeight });
  if (!named.ok) throw new Error('this fixture chain names no beacon: ' + named.why);
  return { hash: named.hash, height: named.height, timeMs: named.timeMs };
};
const contractFor = (over = {}) => ({
  protocolVersion: PRESENCE_VERSION,
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
  gameVerifySlots: 3, settlementSlots: 3, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: COMMITTEE_TIME + 60500n, entryCloseMs: COMMITTEE_TIME + 200000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot: b32(2),
  committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)], ...over,
});
const advertFor = (n, version, games = [NEXTBLOCK_GAME_ID]) => ({
  nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [version], roles: ['game', 'verify', 'settlement'], hostedGames: games,
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
});
const bondsAt = (version, games) => [1, 2, 3, 4, 5, 6].map((n) => bondTransaction(advertFor(n, version, games), { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)) }));
// `series`: series ids whose publications the chain carries beside them (a table game's rounds are drawn on their series)
const chainWith = (bonds, contracts = [], series = []) => {
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? bonds : [] });
  // a round naming a creator is a duty posting's: its publication carries the day marker (a self-posted round's carries none)
  if (contracts.length) blocks[1] = { transactions: publicationsOf(contracts) };
  for (const s of series) blocks[1].transactions.push(serializeSpend({ inputs: [{ txid: s, vout: 0, sequence: 0xffffffff }], outputs: [seriesPublicationOutput(s)], witnesses: [[new Uint8Array(64)]] }));
  return chainOf(blocks, FROM, { timeOf });
};
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const nOf = new Map([1, 2, 3, 4, 5, 6].map((n) => [toHex(keyFor(n)), n]));
const signBy = (h) => (m) => schnorr.sign(m, b32(nOf.get(h)));
const STOPPED = toHex(keyFor(5));
const LIVE_ONE = toHex(keyFor(1));
/** The creator's signature over a round's id, as the seat keeps it and GET /absent hands it over. */
const creatorSigOf = (c) => (c.creatorPubkey ? toHex(signBy(toHex(c.creatorPubkey))(creatorMessage(roundId(c)))) : null);

/** The root of the chain census at HEIGHT less `absent` - what the posting node writes. */
function rootFor(bonds, absent, over = {}) {
  const contract = decodeRoundContract(encodeRoundContract(contractFor(over)));
  const view = chainWith(bonds);
  const byTxid = new Map();
  for (const block of view.blocks) for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const census = deriveCensus(view, { contract, bond: bondSetFor('regtest'), absent: absent ? absent.map((node) => ({ node })) : null,
    resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(census.ok, true, census.why);
  return census;
}

/** A 22 certificate of a seating, signed for real by its seated: `present` what each lists, `seenSigner` who signs the SEEN. */
function certOf(s, { present = s.seated, seated = s.seated, seenSigner = signBy } = {}) {
  const rid = fromHex(s.roundId), keys = seated.map(fromHex);
  const id = seatingId({ roundId: rid, role: s.role, seated: keys });
  return toHex(encodeSeatingCertificate({ roundId: rid, role: s.role, seated: keys,
    signatures: seated.map((h) => ({ nodePubkey: fromHex(h), signature: signSeatingBound({ roundId: rid, role: s.role, seated: keys }, signBy(h)) })),
    seen: [{ present, leftOut: [], signatures: seated.map((h) => ({ nodePubkey: fromHex(h), signature: signSeen({ roundId: rid, role: s.role, seating: id, present, leftOut: [] }, seenSigner(h)) })) }] }));
}

/**
 * THE WORLD: one chain holding every round's publication, a seat with its presence book, earlier rounds of the 24 h (their census
 * the chain's own), and the seatings among them that drew the stopped node at different closes - its proofs.
 */
function world({ over = {}, absent = [STOPPED], rounds = 8, selfPosted = 0, wrongRank = 0, least = 4 } = {}) {
  const bonds = bondsAt(over.protocolVersion ?? PRESENCE_VERSION);
  const full = rootFor(bonds, null, over), less = rootFor(bonds, absent, over);
  const current = contractFor({ ...over, censusRoot: less.root });
  // an hour apart, so any 3 of their closes count (presence.js ABSENCE_PROOF_SPACING_MS); every one a duty posting's round (kanban #727)
  const earlierAt = (j, nodes) => contractFor({ ...over, startTimeMs: COMMITTEE_TIME + 60500n - BigInt(j + 1) * 3600000n,
    entryCloseMs: COMMITTEE_TIME + 200000n - BigInt(j + 1) * 3600000n, committeeTimeMs: COMMITTEE_TIME - BigInt(j + 1) * 3600000n, censusRoot: full.root, ...(nodes ? { nodes } : {}) });
  const earlier = Array.from({ length: rounds }, (_, j) => asDuty(earlierAt(j)));
  // AND ROUNDS THAT ARE NO DUTY POSTING'S: self-posted (no marker, no creator), or marked but by a creator past the first 3 of the day's order
  // (at the same closes as the duty rounds - the chain is 20 blocks, an hour each - told apart by their `nodes`)
  const others = [...Array.from({ length: selfPosted }, (_, j) => earlierAt(j % rounds, [b32(0x50 + j)])),
    ...Array.from({ length: wrongRank }, (_, j) => asDuty(earlierAt(j % rounds, [b32(0x70 + j)]), DUTY_PROOF_RANKS + 1 + (j % 3)))];
  const view = chainWith(bonds, [current, ...earlier, ...others]);
  const round = new Round(openStore(), () => AFTER_COMMITTEE, { plugins: HOSTED });
  const roster = new Roster(round, { chainFor: () => view, randomnessFor: ({ contract: c }) => beaconOf(view, c) });
  const book = presenceBook({ round, roster, verify, creatorOf: (r) => { const s = creators[toHex(r)]; return s ? fromHex(s) : null; } });
  roster.absence = { claimFor: book.claimFor, check: book.check };
  const creators = {};
  const seatings = [], other = [];
  const seatingOf = (c, into) => {
    const rid = round.open(c);
    if (c.creatorPubkey) creators[toHex(rid)] = creatorSigOf(c);
    for (const role of ['settlement', 'game']) {
      const d = roster.committeeFor(rid, role);
      assert.equal(d.ok, true, d.why);
      const drawn = d.drawn.map((e) => toHex(e.pubkey));
      if (drawn.includes(STOPPED)) { into.push({ roundId: toHex(rid), role, drawn, seated: drawn.filter((h) => h !== STOPPED), duty: !!c.creatorPubkey && into === seatings }); break; }
    }
  };
  for (const c of earlier) seatingOf(c, seatings);
  for (const c of others) seatingOf(c, other);
  if (rounds) assert.ok(seatings.length >= least, `the earlier rounds drew the stopped node at ${least} or more closes`);
  const rid = round.open(current);
  const contract = decodeRoundContract(new Uint8Array(round.get(rid).contract));
  const w = presenceWindow(censusTimeMs(view, HEIGHT));
  const named = [...seatings, ...other];
  const contracts = Object.fromEntries(named.map((s) => [s.roundId, toHex(new Uint8Array(round.get(fromHex(s.roundId)).contract))]));
  // what GET /absent hands a client beside the contracts: each named round's publication with its branch, and its creator's signature
  const publications = Object.fromEntries(named.map((s) => [s.roundId, book.publicationProofOf(s.roundId)]));
  // and an emergency round's day primary, as GET /absent hands it (kanban #1348)
  const primaries = Object.fromEntries(named.map((s) => [s.roundId, book.primaryProofOf(s.roundId)]).filter(([, p]) => p));
  return { round, roster, book, rid, contract, view, seatings, other, w, contracts, publications, primaries, creators, bonds, less };
}
const proofsOf = (list) => list.map((s) => ({ roundId: s.roundId, role: s.role }));
/** A claim of `node` at `list` seatings, with `certs` (default: each signed honestly). */
const claimOf = (node, list, certs = Object.fromEntries(list.map((s) => [`${s.roundId}:${s.role}`, certOf(s)]))) => ({ claims: [{ node, proofs: proofsOf(list) }], certs });
/** The client's check: the claim, the rounds' contracts and census evidence a seat hands over, the headers. */
const client = (W, claim) => {
  // the round's own census as the client checked it (none where the seat serves it no census: nothing to hold the claim against)
  const ev = W.roster.censusEvidenceFor(W.rid);
  const own = ev.ok ? committeeFromChain({ contract: W.contract, roundId: W.rid, headers: W.view.blocks.map((b) => b.header), firstHeight: W.view.firstHeight,
    evidence: ev.entries, bond: bondSetFor('regtest'), verify }) : null;
  return absenceFromChain({ contract: W.contract, claim: { ...claim, contracts: W.contracts, publications: W.publications, primaries: W.primaries, creators: W.creators }, headers: W.view.blocks.map((b) => b.header),
    firstHeight: W.view.firstHeight, evidenceOf: (r) => W.roster.censusEvidenceFor(fromHex(r)).entries, bond: bondSetFor('regtest'), verify, entries: own && own.ok ? own.checkedCensus.entries : [] });
};
const keys = (list) => list.map((k) => toHex(k)).sort();

test('a 22 round less a node proven absent at 3 seatings: the seat serves it, and the client checks the same proofs and draws the seat\'s committee', () => {
  const W = world();
  assert.equal(W.less.entries.length, 5, 'six bonds less the stopped one');
  const claim = claimOf(STOPPED, W.seatings.slice(0, 3));
  assert.equal(W.book.keepClaim(toHex(W.contract.censusRoot), claim).ok, true);
  const c = W.roster.censusFor(W.rid);
  assert.equal(c.ok, true, c.why);
  assert.deepEqual(c.absent.map((x) => x.node), [STOPPED]);
  const ev = W.roster.censusEvidenceFor(W.rid);
  assert.equal(ev.ok, true, ev.why);
  assert.equal(ev.entries.length, 5, 'the evidence a client gets is the census less the absent');
  const got = client(W, claim);
  assert.equal(got.ok, true, got.why);
  assert.deepEqual(got.absent, [STOPPED]);
  const mine = committeeFromChain({ contract: W.contract, roundId: W.rid, headers: W.view.blocks.map((b) => b.header), firstHeight: W.view.firstHeight,
    evidence: ev.entries, bond: bondSetFor('regtest'), verify });
  assert.equal(mine.ok, true, mine.why);
  for (const role of ['game', 'settlement']) {
    const at = W.roster.committeeFor(W.rid, role);
    assert.equal(at.ok, true, at.why);
    assert.deepEqual(keys(mine.drawn[role]), keys(at.drawn.map((e) => e.pubkey)), `${role}: the client and the seat draw one set`);
    assert.ok(!mine.drawn[role].some((k) => toHex(k) === STOPPED), 'the absent node is drawn by neither');
  }
});

test('a claim naming an honest node is refused by the seat and by the client: listed present, 2 seatings only, a forged certificate, one under threshold', () => {
  const W = world();
  const three = W.seatings.slice(0, 3);
  const k0 = `${three[0].roundId}:${three[0].role}`;
  const cases = [
    // 1. a seated node of a named seating listed it present: it was there
    ['present', claimOf(STOPPED, three, { ...claimOf(STOPPED, three).certs, [k0]: certOf(three[0], { present: [...three[0].seated, STOPPED] }) }), /lists it present/],
    // 2. proven at 2 seatings only (a node flooded at 2 of its seatings)
    ['too-few', claimOf(STOPPED, three.slice(0, 2)), /on 2 missed close\(s\) at least 1 h apart; it takes 3/],
    // 3. a forged certificate: who was present signed by a key that is not the seated
    ['certificate', claimOf(STOPPED, three, { ...claimOf(STOPPED, three).certs, [k0]: certOf(three[0], { seenSigner: () => signBy(LIVE_ONE === three[0].seated[0] ? three[0].seated[1] : LIVE_ONE) }) }), /does not stand/],
    // 4. under threshold: one seated of a 3-seat round needing 2
    ['certificate', claimOf(STOPPED, three, { ...claimOf(STOPPED, three).certs, [k0]: certOf(three[0], { seated: three[0].seated.slice(0, 1), present: three[0].seated.slice(0, 1) }) }), /fewer than the 2/],
  ];
  const census = W.roster.censusFor(W.rid, null, { asRoundsOwn: false });
  for (const [proof, claim, why] of cases) {
    const atSeat = W.book.check(claim, { census: census.entries.map((e) => toHex(e.pubkey)), w: W.w });
    assert.equal(atSeat.ok, false, `${proof}: the seat refuses`);
    assert.equal(atSeat.proof, proof);
    assert.match(atSeat.why, why);
    const atClient = client(W, claim);
    assert.equal(atClient.ok, false, `${proof}: the client refuses`);
    assert.match(atClient.why, why);
  }
  // a live node named absent at seatings that never drew it
  const notDrawn = claimOf(LIVE_ONE, W.seatings.filter((s) => !s.drawn.includes(LIVE_ONE)).slice(0, 3));
  if (notDrawn.claims[0].proofs.length === 3) assert.match(client(W, notDrawn).why, /neither drew it .*nor had it left out/);
  // a seat holding a window certificate that lists the stopped node present refuses whatever the claim names
  const fourth = W.seatings[3];
  assert.equal(W.book.takeCert(fromHex(certOf(fourth, { present: [...fourth.seated, STOPPED] }))).ok, true);
  const held = W.book.check(claimOf(STOPPED, three), { census: census.entries.map((e) => toHex(e.pubkey)), w: W.w });
  assert.equal(held.proof, 'seen');
  // and wired through the roster: the round's census is refused by name, and not served
  W.book.keepClaim(toHex(W.contract.censusRoot), claimOf(STOPPED, three.slice(0, 2)));
  const r = W.roster.censusFor(W.rid);
  assert.equal(r.ok, false);
  assert.ok(r.refuted && r.refuted.node === STOPPED, r.why);
});

// ONLY THE DUTY POSTINGS' ROUNDS PROVE (kanban #727; the heartbeat helper's open hole: a group that posts many rounds of its own gets more
// draws to land 5 of its nodes in). A certificate of a self-posted round - no duty marker on its publication - or of a marked round whose
// creator is past the first 3 of its day's duty order is refused as proof by the seat and by the client, by name; the posting node never
// names one, however many it holds. The duty rounds of the same window are taken as before.
test('a certificate of a self-posted series proves nothing: refused as proof at the seat and at the client; the day\'s duty rounds are accepted; the posting node names only them', async () => {
  // (8 and 3: with them in the publication block the fixture's draws give 6 duty seatings and 7 others that drew the stopped node)
  const W = world({ selfPosted: 8, wrongRank: 3, least: 3 });
  const self = W.other.filter((s) => !W.contracts[s.roundId] || !decodeRoundContract(fromHex(W.contracts[s.roundId])).creatorPubkey);
  const late = W.other.filter((s) => !self.includes(s));
  assert.ok(self.length >= 2 && late.length >= 1, `the self-posted (${self.length}) and the wrong-rank (${late.length}) rounds drew the stopped node`);
  const census = W.roster.censusFor(W.rid, null, { asRoundsOwn: false }).entries.map((e) => toHex(e.pubkey));
  // the seat's and the client's duty check of a named round, by itself
  for (const s of W.seatings) { const d = W.book.dutyOf(s.roundId); assert.equal(d.ok, true, d.why); assert.equal(d.rank, 1); }
  assert.match(W.book.dutyOf(self[0].roundId).why, /no duty marker/);
  assert.match(W.book.dutyOf(late[0].roundId).why, new RegExp(`rank [${DUTY_PROOF_RANKS + 1}-6] of its day's duty order`));
  assert.ok(W.publications[self[0].roundId] && W.publications[late[0].roundId], 'their publications are handed over too (the client reads the marker off them)');
  const cases = [
    ['a self-posted round', claimOf(STOPPED, [self[0], ...W.seatings.slice(0, 2)]), /no duty marker/],
    ['a creator past the first 3', claimOf(STOPPED, [late[0], ...W.seatings.slice(0, 2)]), /of its day's duty order; a duty posting is by one of the first 3/],
  ];
  for (const [what, claim, why] of cases) {
    const atSeat = W.book.check(claim, { census, w: W.w });
    assert.equal(atSeat.ok, false, `${what}: the seat refuses`);
    assert.equal(atSeat.proof, 'not-duty');
    assert.match(atSeat.why, why);
    const atClient = client(W, claim);
    assert.equal(atClient.ok, false, `${what}: the client refuses`);
    assert.match(atClient.why, why);
  }
  // the client reads the publication and the creator's signature itself: without them, or with another key's signature, no proof
  const duty = claimOf(STOPPED, W.seatings.slice(0, 3));
  assert.equal(client(W, duty).ok, true, 'the day\'s duty rounds are accepted');
  assert.equal(W.book.check(duty, { census, w: W.w }).ok, true);
  const r0 = W.seatings[0].roundId;
  assert.match(client({ ...W, publications: { ...W.publications, [r0]: undefined } }, duty).why, /publication was not handed over/);
  assert.match(client({ ...W, publications: { ...W.publications, [r0]: W.publications[self[0].roundId] } }, duty).why, /does not publish it/);
  const creator0 = toHex(decodeRoundContract(fromHex(W.contracts[r0])).creatorPubkey);
  const forger = [1, 2, 3, 4, 5, 6].map((n) => toHex(keyFor(n))).find((h) => h !== creator0);
  assert.match(client({ ...W, creators: { ...W.creators, [r0]: toHex(signBy(forger)(creatorMessage(fromHex(r0)))) } }, duty).why, /not the named creator's/);
  // the posting node: holding the self-posted rounds' certificates and two duty ones, it names nobody; with a third duty one, the stopped
  // node - by duty rounds only
  const hold = (s) => W.round.db.prepare('INSERT OR IGNORE INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(fromHex(s.roundId), s.role, fromHex(certOf(s)));
  for (const s of [...self, ...late, ...W.seatings.slice(0, 2)]) hold(s);
  const chain = [1, 2, 3, 4, 5, 6].map((n) => toHex(keyFor(n)));
  assert.deepEqual((await W.book.absentForPosting({ census: chain, w: W.w })).claims, [], 'two duty misses and any number of self-posted ones: kept');
  hold(W.seatings[2]);
  const posted = await W.book.absentForPosting({ census: chain, w: W.w });
  assert.deepEqual(posted.claims.map((c) => c.node), [STOPPED]);
  assert.ok(posted.claims[0].proofs.every((p) => W.seatings.some((s) => s.roundId === p.roundId)), 'every proof names a duty round');
  assert.equal(client(W, posted).ok, true);
  // a self-posted round's certificate still keeps the nodes it lists in
  const listed = { ...self[1], seated: self[1].seated, present: [...self[1].seated, STOPPED] };
  W.round.db.prepare('INSERT OR REPLACE INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(fromHex(listed.roundId), listed.role, fromHex(certOf(self[1], { present: listed.present })));
  assert.deepEqual((await W.book.absentForPosting({ census: chain, w: W.w })).claims, [], 'listed present at a self-posted round: kept');
});

test('no claim held, a proof seating not drawable yet: not yet, not refused for good; below protocol 22 nothing is left out', () => {
  const W = world();
  assert.match(W.roster.censusFor(W.rid).why, /no absent claim is held here for that root/);
  // a seating this seat does not hold: it cannot draw it yet
  const claim = claimOf(STOPPED, W.seatings.slice(0, 3));
  claim.claims[0].proofs[0] = { roundId: 'ab'.repeat(32), role: 'game' };
  const census = W.roster.censusFor(W.rid, null, { asRoundsOwn: false });
  const r = W.book.check(claim, { census: census.entries.map((e) => toHex(e.pubkey)), w: W.w });
  assert.equal(r.notYet, true, r.why);
  const old = world({ over: { protocolVersion: 20 }, absent: null, rounds: 0 });
  const c = old.roster.censusFor(old.rid);
  assert.equal(c.ok, true, c.why);
  assert.equal(c.entries.length, 6, 'a 20 census keeps every bond');
});

test('the presence book: the posting node leaves out the node its certificates prove absent, with them attached - and keeps one a peer\'s certificate lists present', async () => {
  const W = world();
  // this seat holds the certificates of three of the seatings (it was drawn there)
  for (const s of W.seatings.slice(0, 3)) W.round.db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(fromHex(s.roundId), s.role, fromHex(certOf(s)));
  const chain = [1, 2, 3, 4, 5, 6].map((n) => toHex(keyFor(n)));
  assert.equal(W.book.seatingsIn(W.w).length, 3);
  const asked = [];
  const claim = await W.book.absentForPosting({ census: chain, w: W.w, ask: async (nodes) => { asked.push(...nodes); return { presents: [], certs: [] }; } });
  assert.deepEqual(claim.claims.map((c) => c.node), [STOPPED], 'the node the certificates show drawn and absent at 3 closes');
  assert.ok(asked.includes(STOPPED), 'the nodes this seat saw nowhere are asked for first');
  assert.equal(Object.keys(claim.certs).length, 3, 'the three certificates attached');
  assert.equal(client(W, claim).ok, true, 'and the client takes the claim as posted');
  // a peer holds a fourth seating whose certificate lists it present: handed over, the node is kept
  const fourth = W.seatings[3];
  const kept = await W.book.absentForPosting({ census: chain, w: W.w, ask: async () => ({ presents: [], certs: [certOf(fourth, { present: [...fourth.seated, STOPPED] })] }) });
  assert.deepEqual(kept.claims, [], 'present once in the 24 h: kept');
  assert.equal(W.book.certsOf([STOPPED], W.w).length, 4, 'and the certificates are served on to the next asker');
  // a PRESENT a peer holds, forged or outside the window, is no proof
  const [rid] = [fromHex(W.seatings[0].roundId)];
  assert.match(W.book.takeProof(signPresent({ roundId: rid, role: 'game', nodePubkey: keyFor(5) }, (m) => schnorr.sign(m, b32(4))), W.w).why, /not signed by the node it names/);
  // claims by root, with their certificates
  const root = 'cd'.repeat(32);
  assert.equal(W.book.keepClaim(root, claim).ok, true);
  assert.deepEqual(W.book.claimFor(root).claims.map((c) => c.node), [STOPPED]);
  assert.equal(Object.keys(W.book.claimFor(root).certs).length, 3);
  assert.equal(W.book.claimFor('ef'.repeat(32)), null);
  assert.match(W.book.keepClaim(root, { claims: [{ node: 'zz' }] }).why, /32 bytes hex/);
  // a node left out comes back by being seen: the rounds whose census names it absent, as their seatings come
  W.book.keepClaim(toHex(W.contract.censusRoot), claim);
  const close = BigInt(W.contract.startTimeMs) - 120000n;
  assert.deepEqual(W.book.roundsToReturn(STOPPED, Number(close - 30000n)).map(toHex), [toHex(W.rid)]);
  assert.deepEqual(W.book.roundsToReturn(LIVE_ONE, Number(close - 30000n)), [], 'a node no census left out signs nothing extra');
});

// ---- the page's own function, over what the seats serve (GET /headers, /census, /absent) ----
// KANBAN #8449 (the rest of #1351): a PRESENT of a node the seating did not draw, handed to chosen seats only, made those seats alone refuse the census
// that leaves it out. What refuses is the same at every seat: the claim's proofs, and a certificate that lists the node.
/** A seating of an earlier round that did not draw the stopped node, and its PRESENT for it as a seat keeps one that came before the close. */
const undrawnOf = (W) => {
  const rids = W.round.db.prepare('SELECT round_id FROM rounds').all().map((r) => toHex(new Uint8Array(r.round_id))).filter((h) => h !== toHex(W.rid)).sort();
  for (const roundId of rids) for (const role of ['settlement', 'game']) {
    const drawn = W.roster.committeeFor(fromHex(roundId), role).drawn.map((e) => toHex(e.pubkey));
    if (!drawn.includes(STOPPED)) return { roundId, role, drawn, seated: drawn };
  }
  return null;
};
const holdPresent = (W, s, node) => W.round.db.prepare('INSERT INTO seat_presents (round_id, role, node, bytes) VALUES (?, ?, ?, ?)').run(fromHex(s.roundId), s.role, node,
  signPresent({ roundId: fromHex(s.roundId), role: s.role, nodePubkey: fromHex(node) }, signBy(node)));

test('kanban #8449: a PRESENT handed to one seat alone, by a node not drawn there: both seats derive the same census; the posting seat still keeps the node for it', async () => {
  const chosen = world(), other = world(), s = undrawnOf(chosen);
  assert.ok(s, 'a seating that did not draw the stopped node');
  holdPresent(chosen, s, STOPPED);
  assert.ok(chosen.book.presentsIn(chosen.w).has(STOPPED) && !other.book.presentsIn(other.w).has(STOPPED), 'one seat holds it, in time, the other does not');
  const claim = claimOf(STOPPED, chosen.seatings.slice(0, 3)), root = toHex(chosen.contract.censusRoot);
  const [a, b] = [chosen, other].map((W) => { assert.equal(W.book.keepClaim(root, claim).ok, true); return W.roster.censusFor(W.rid); });
  assert.equal(b.ok, true, b.why);
  assert.equal(a.ok, true, a.why);
  assert.deepEqual(a.entries.map((e) => toHex(e.pubkey)), b.entries.map((e) => toHex(e.pubkey)));
  for (const role of ['settlement', 'game']) assert.deepEqual(chosen.roster.committeeFor(chosen.rid, role).drawn.map((e) => toHex(e.pubkey)), other.roster.committeeFor(other.rid, role).drawn.map((e) => toHex(e.pubkey)));
  // the same claim checked off the sliced read, as a live seat does
  assert.deepEqual(chosen.book.check(claim, { census: null, w: chosen.w, read: await chosen.book.readWindow(chosen.w) }), { ok: true });
  // posting: the seat that holds the PRESENT leaves the node in, the other one out
  const chain = [1, 2, 3, 4, 5, 6].map((n) => toHex(keyFor(n)));
  for (const W of [chosen, other]) for (const x of W.seatings.slice(0, 3)) W.round.db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(fromHex(x.roundId), x.role, fromHex(certOf(x)));
  const posts = (W) => W.book.absentForPosting({ census: chain, w: W.w, ask: async () => ({ presents: [], certs: [] }) }).then((c) => c.claims.map((x) => x.node));
  assert.deepEqual(await posts(chosen), []);
  assert.deepEqual(await posts(other), [STOPPED]);
});

test('kanban #8449: nobody attacks - every claim is answered as by the rule before, and a node that came back is heard through the certificate that lists it', async () => {
  const W = world(), s = undrawnOf(W);
  // the rule before: the same check, with the PRESENTs held counted too
  const before = (claim, w) => checkAbsenceProof(claim.claims, { census: null, window: w, verify, drawOf: W.book.drawOf, dutyOf: W.book.dutyOf, seen: W.book.seenIn(w),
    certOf: (ridHex, role) => { const h = claim.certs[`${ridHex}:${role}`]; return h ? fromHex(h) : null; } });
  const same = (claim, what) => { const now = W.book.check(claim, { census: null, w: W.w }); assert.deepEqual(now, before(claim, W.w), what); return now; };
  const three = W.seatings.slice(0, 3);
  // the live nodes said PRESENT where drawn, and the certificates of the day are held
  for (const x of W.seatings) for (const h of x.seated) holdPresent(W, x, h);
  for (const x of three) assert.equal(W.book.takeCert(fromHex(certOf(x))).ok, true);
  assert.equal(same(claimOf(STOPPED, three), 'the absent node').ok, true);
  assert.equal(same(claimOf(three[0].seated[0], three), 'a node that is there').proof, 'seen');
  // the stopped node is back: its PRESENT went to the seating's drawn in time, and the seated list it
  holdPresent(W, s, STOPPED);
  assert.equal(W.book.takeCert(fromHex(certOf(s, { present: [...s.seated, STOPPED] }))).ok, true);
  assert.equal(same(claimOf(STOPPED, three), 'the node that came back').proof, 'seen');
  // a seat that holds the certificate alone, as every seat can fetch it, refuses too
  const far = world();
  assert.equal(far.book.takeCert(fromHex(certOf(s, { present: [...s.seated, STOPPED] }))).ok, true);
  assert.equal(far.book.check(claimOf(STOPPED, three), { census: null, w: far.w }).proof, 'seen');
});

import { clientCommittee } from '../../arena-client/src/committee.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';

test('the page joins a 22 round only after it checked the absent claim the seats hand over: a proven claim joins, a claim of 2 seatings is refused', async () => {
  // the refusal first: a claim that stood is kept per root, a refused one never is
  for (const [list, ok] of [[2, false], [3, true]]) {
    const W = world();
    const claim = claimOf(STOPPED, W.seatings.slice(0, list));
    // the seat serves the round with the proven claim; the page is handed `claim` by GET /absent
    W.book.keepClaim(toHex(W.contract.censusRoot), claimOf(STOPPED, W.seatings.slice(0, 3)));
    const served = W.roster.censusFor(W.rid);
    assert.equal(served.ok, true, served.why);
    const headers = Buffer.concat(W.view.blocks.map((b) => Buffer.from(b.header)));
    const fetcher = async (url) => {
      const u = new URL(url);
      if (u.pathname === '/headers') return new Response(headers, { status: 200 });
      if (u.pathname === '/census') return new Response(JSON.stringify(W.roster.censusEvidenceFor(fromHex(u.searchParams.get('round')))), { status: 200 });
      // GET /absent: the claim, the named rounds' contracts, their publications with branches and their creators' signatures (kanban #727)
      if (u.pathname === '/absent') return new Response(JSON.stringify({ root: u.searchParams.get('root'), ...claim, contracts: W.contracts, publications: W.publications, creators: W.creators }), { status: 200 });
      return new Response('no', { status: 404 });
    };
    const got = await clientCommittee(toHex(W.rid), W.contract, ['https://seat-a.example', 'https://seat-b.example'], { curve: pageCurve, fetcher, compare: false,
      anchorAt: { hash: blockHashOf(W.view.blocks[0].header), height: W.view.firstHeight } });
    if (ok) { assert.equal(got.ok, true, got.why); assert.deepEqual(got.absent, [STOPPED]); }
    else { assert.equal(got.ok, false); assert.match(got.why, /leaves out a node without proof: .*it takes 3/); }
  }
});

test('kanban #1325: a claim leaving out more than 20 % of the chain census is refused by the seat whatever its proofs, and no census commits to it', () => {
  const W = world();
  const proofs = W.seatings.slice(0, 3);
  const two = { claims: [{ node: STOPPED, proofs: proofsOf(proofs) }, { node: LIVE_ONE, proofs: proofsOf(proofs) }],
    certs: Object.fromEntries(proofs.map((s) => [`${s.roundId}:${s.role}`, certOf(s)])) };
  assert.equal(W.book.keepClaim(toHex(W.contract.censusRoot), two).ok, true, 'kept: the seat decides when it reads it');
  const c = W.roster.censusFor(W.rid);
  assert.equal(c.ok, false);
  assert.match(c.why, /above the 20 % a census may leave out/);
  // and the derivation itself refuses a census less those two (2 of 6 bonds)
  const contract = decodeRoundContract(encodeRoundContract(contractFor({})));
  const view = chainWith(W.bonds);
  const byTxid = new Map();
  for (const block of view.blocks) for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const d = deriveCensus(view, { contract, bond: bondSetFor('regtest'), absent: [{ node: STOPPED }, { node: LIVE_ONE }],
    resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(d.ok, false);
  assert.match(d.why, /above the 20 %/);
});

test('kanban #1325: the client refuses a committed census under 75 % of the chain census it sees itself; the honest one passes', () => {
  const W = world();
  const claim = claimOf(STOPPED, W.seatings.slice(0, 3));
  W.book.keepClaim(toHex(W.contract.censusRoot), claim);
  const ev = W.roster.censusEvidenceFor(W.rid);
  const own = committeeFromChain({ contract: W.contract, roundId: W.rid, headers: W.view.blocks.map((b) => b.header), firstHeight: W.view.firstHeight,
    evidence: ev.entries, bond: bondSetFor('regtest'), verify });
  assert.equal(own.ok, true, own.why);
  const check = (entries) => absenceFromChain({ contract: W.contract, claim: { ...claim, contracts: W.contracts, publications: W.publications, creators: W.creators },
    headers: W.view.blocks.map((b) => b.header), firstHeight: W.view.firstHeight, evidenceOf: (r) => W.roster.censusEvidenceFor(fromHex(r)).entries,
    bond: bondSetFor('regtest'), verify, entries });
  const honest = check(own.checkedCensus.entries);
  assert.equal(honest.ok, true, honest.why);
  // the same claim over a census that also dropped two nodes nobody named: half the chain census the client read from the proof rounds
  const short = check(own.checkedCensus.entries.slice(2));
  assert.equal(short.ok, false);
  assert.match(short.why, /under 75 % of the \d+ this client sees on the chain itself/);
});

test('kanban #1348: the claim\'s proof seatings are emergency grids of the day\'s rank 1 - with no confirmed primary they prove nothing at the seat and at the client; beside a confirmed primary they stand', () => {
  for (const mode of ['no-primary', 'with-primary']) {
    EMERGENCY = mode;
    try {
      const W = world({ least: 3 });
      const claim = claimOf(STOPPED, W.seatings.slice(0, 3));
      W.book.keepClaim(toHex(W.contract.censusRoot), claim);
      const c = W.roster.censusFor(W.rid);
      const got = client(W, claim);
      if (mode === 'no-primary') {
        assert.equal(c.ok, false, 'the seat refuses');
        assert.match(c.why, /no confirmed .*primary: that grid proves nothing/);
        assert.equal(got.ok, false, 'the client refuses');
        assert.match(got.why, /no confirmed .*primary: that grid proves nothing/);
      } else {
        assert.equal(c.ok, true, c.why);
        assert.equal(got.ok, true, got.why);
        assert.deepEqual(got.absent, [STOPPED]);
      }
    } finally { EMERGENCY = null; }
  }
});

// kanban #1367 (audit 2 #1204 INSTALLER-DOORS-4 / FED-B3): anyone may POST /absent, so a posted claim is an offer beside the others and never
// replaces one; the census takes the first that stands and keeps it. Before: last writer wins, and the refusal it caused was kept per block.
test('kanban #1367: a junk absent claim posted after or before the real one does not refuse the census', () => {
  for (const order of ['real-first', 'junk-first', 'junk-alone-then-real']) {
    const W = world();
    W.roster.absence = { claimFor: W.book.claimFor, claimsFor: W.book.claimsFor, check: W.book.check, stand: W.book.standClaim };
    const root = toHex(W.contract.censusRoot);
    const real = claimOf(STOPPED, W.seatings.slice(0, 3));
    const junk = [{ claims: [], certs: {} }, { claims: [{ node: LIVE_ONE, proofs: [] }], certs: {} }];
    if (order === 'real-first') { assert.equal(W.book.keepClaim(root, real).ok, true); for (const j of junk) assert.equal(W.book.keepClaim(root, j).ok, true); }
    if (order === 'junk-first') { for (const j of junk) W.book.keepClaim(root, j); W.book.keepClaim(root, real); }
    if (order === 'junk-alone-then-real') {
      for (const j of junk) W.book.keepClaim(root, j);
      const before = W.roster.censusFor(W.rid);
      assert.equal(before.ok, false, 'only junk held: refused');
      W.book.keepClaim(root, real);
    }
    const c = W.roster.censusFor(W.rid);
    assert.equal(c.ok, true, `${order}: ${c.why}`);
    assert.deepEqual(c.absent.map((x) => x.node), [STOPPED]);
    assert.equal(W.book.stoodFor(root), true, `${order}: the real claim is kept as the root's`);
    assert.deepEqual(W.book.claimFor(root).claims.map((x) => x.node), [STOPPED], `${order}: GET /absent hands over the one that stood`);
    // junk posted after it stood changes nothing
    W.book.keepClaim(root, junk[1]);
    assert.equal(W.roster.censusFor(W.rid).ok, true);
    assert.equal(W.book.claimsFor(root)[0].claims[0].node, STOPPED);
  }
  // the offers for one root are capped: the 17th pushes out the oldest, never the one that stood
  const W = world();
  W.roster.absence = { claimFor: W.book.claimFor, claimsFor: W.book.claimsFor, check: W.book.check, stand: W.book.standClaim };
  const root = toHex(W.contract.censusRoot);
  W.book.keepClaim(root, claimOf(STOPPED, W.seatings.slice(0, 3)));
  assert.equal(W.roster.censusFor(W.rid).ok, true);
  for (let i = 0; i < 40; i++) W.book.keepClaim(root, { claims: [{ node: (i + 0x10).toString(16).padStart(2, '0').repeat(32), proofs: [] }], certs: {} });
  assert.ok(W.book.claimsFor(root).length <= 17);
  assert.equal(W.roster.censusFor(W.rid).ok, true);
});

test('kanban #1372: a bare day marker mined ahead of the honest posting takes nothing: the posting\'s rounds still prove the absent node', () => {
  BARE_FIRST = true;
  try {
    const W = world();
    const claim = claimOf(STOPPED, W.seatings.slice(0, 3));
    W.book.keepClaim(toHex(W.contract.censusRoot), claim);
    const c = W.roster.censusFor(W.rid);
    console.log(`#1372 with a bare marker first: census ${c.ok ? 'ok, absent ' + c.absent.map((x) => x.node.slice(0, 8)).join(',') : 'refused: ' + c.why}`);
    assert.equal(c.ok, true, c.why);
    assert.deepEqual(c.absent.map((x) => x.node), [STOPPED]);
    const duty = W.book.dutyOf(W.seatings[0].roundId);
    assert.equal(duty && duty.ok, true, duty && duty.why);
  } finally { BARE_FIRST = false; }
});

// A CLOSED SEAT'S TABLE PASS STOPS BEFORE THE NEXT TABLE (kanban #4784): two tables whose first round this seat holds but has no
// certificate of; the shutdown comes while the first table's seats are still answering. Nothing is written after the close - not the
// second table's census (the roster keeps a census per draw), no certificate, no reseat row - and the second table is never asked.
test('kanban #4784: a seat closed while it reads the first table of its pass never reads, draws or writes the next table', async () => {
  const RPS_V2 = fromHex('a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea');   // a game seated by table (seatsPerTable)
  const now = Number(COMMITTEE_TIME) + 5 * 3600000;   // the tables' first rounds started 5 h ago: their seating long closed
  const bonds = bondsAt(2, [RPS_V2]), view = chainWith(bonds, [], [b32(1), b32(2)]);
  const db = openStore(':memory:'), rows = new Map(), anchors = [];
  for (const n of [1, 2]) for (const i of [0, 7]) {
    const over = { gameId: RPS_V2, protocolVersion: 2, seriesId: b32(n), roundIndex: i, startTimeMs: i ? BigInt(now + 60000) : COMMITTEE_TIME + 60500n };
    const c = contractFor({ ...over, censusRoot: rootFor(bonds, null, over).root }), rid = roundId(c), bytes = encodeRoundContract(c);
    db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, ?, ?)').run(rid, bytes, 'CLOSED', now);
    rows.set(toHex(rid), { contract: bytes });
    if (!i) anchors.push(toHex(rid));
  }
  const round = { db, pubkey: keyFor(1), get: (id) => rows.get(toHex(id)) };
  // the second table's chain view comes only after the close, so the tick before it cannot draw (and keep a census for) it
  let closed = false;
  const real = new Roster(round, { chainFor: ({ contract }) => (contract.seriesId[0] === 2 && !closed ? { pending: true } : view), randomnessFor: ({ contract }) => beaconOf(view, contract) });
  const drawnAfterClose = [];
  const roster = { committeeFor: (id, ...rest) => { if (closed) drawnAfterClose.push(toHex(id)); return real.committeeFor(id, ...rest); } };
  // the first table's seats answer only once the test lets them
  let release, reading; const held = new Promise((r) => { release = r; }), readingFirst = new Promise((r) => { reading = r; });
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    if (url.includes(`/seating?round=${anchors[0]}`)) { reading(); await held; }
    return new Response('{"rounds":{}}');
  };
  const agent = seatingAgent({ round, roster, fetcher, nowMs: () => now, verify, sign: signBy(LIVE_ONE), log: () => {} });
  const written = () => ['census_kept', 'seat_certs', 'seat_reseats'].map((t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
  await agent.tick(() => closed);
  await readingFirst;
  const before = written();
  assert.equal(before[0], 1, 'the first table drawn: its census kept');
  closed = true;
  const sent = asked.length;
  release();
  await agent.settled();
  assert.deepEqual(written(), before, 'no census, certificate or reseat row written after the close');
  assert.deepEqual(drawnAfterClose, [], 'no table drawn after the close');
  assert.deepEqual(asked.slice(sent), [], 'nobody asked after the close');
  assert.ok(!asked.some((u) => u.includes(anchors[1])), 'the second table is never asked');
});

// ---- kanban #6104: the 24 h read in slices, with the world moving under it
const plain6104 = (x) => JSON.stringify(x, (k, v) => (typeof v === 'bigint' ? String(v) : v));
/** What a book holds of a window, in one order: read in one go by a book that checked nothing yet. */
const inOneGo = (book, w) => ({ seatings: book.seatingsIn(w).map(plain6104).sort(), presents: [...book.presentsIn(w)].sort() });
const asRead = (r) => ({ seatings: [...r.seatings.values()].map(plain6104).sort(), presents: [...r.presents].sort() });
/** A seat over the world's store that has checked nothing yet; its chain can be replaced; `at(n, fn)`: fn runs between two slices, once n signatures were checked. */
function freshSeat(W, view = W.view) {
  const s = { view, checks: 0, hook: null };
  s.roster = new Roster(W.round, { chainFor: () => s.view, randomnessFor: ({ contract: c }) => beaconOf(s.view, c) });
  s.book = presenceBook({ round: W.round, roster: s.roster, verify: (...a) => { if (++s.checks === (s.hook && s.hook.n)) setTimeout(s.hook.fn, 0); return verify(...a); } });
  s.at = (n, fn) => { s.hook = { n, fn }; };
  return s;
}
const keepCert = (W, s, cert = certOf(s)) => W.round.db.prepare('INSERT OR IGNORE INTO presence_certs (round_id, role, close_ms, cert) VALUES (?, ?, ?, ?)')
  .run(fromHex(s.roundId), s.role, Number(decodeRoundContract(new Uint8Array(W.round.get(fromHex(s.roundId)).contract)).startTimeMs) - 60000, fromHex(cert));
const chainKeys = (W) => W.roster.censusFor(W.rid, null, { asRoundsOwn: false }).entries.map((e) => toHex(e.pubkey));

test('the claim of a posting off the sliced read is the one a read in one go gives, and names the node proven absent (kanban #6104)', async () => {
  const W = world();
  for (const s of W.seatings) keepCert(W, s);
  const s = freshSeat(W), census = chainKeys(W);
  const got = await s.book.absentForPosting({ census, w: W.w });
  assert.deepEqual(got.claims.map((c) => c.node), [STOPPED]);
  assert.equal(got.claims[0].proofs.length, 3);
  const ref = freshSeat(W);
  assert.deepEqual(asRead(await s.book.readWindow(W.w)), inOneGo(ref.book, W.w));
  assert.equal(ref.book.check(got, { census, w: W.w }).ok, true);
  assert.equal(s.book.check(got, { census, w: W.w, read: s.book.windowNow(W.w) }).ok, true);
});

test('certificates, a PRESENT and a posted round that come while the 24 h are read are in the answer (kanban #6104)', async () => {
  const W = world();
  const later = W.seatings.slice(-2), first = W.seatings.slice(0, -2);
  for (const s of first) keepCert(W, s);
  // one of the two rounds is not even stored when the read starts: a posting taken in the middle of it
  const newRid = fromHex(later[0].roundId), row = W.round.db.prepare('SELECT * FROM rounds WHERE round_id = ?').get(newRid);
  W.round.db.exec('PRAGMA foreign_keys = OFF');
  W.round.db.prepare('DELETE FROM rounds WHERE round_id = ?').run(newRid);
  const s = freshSeat(W);
  let came = false, over = false;
  s.at(3, () => {
    assert.equal(over, false, 'the read is still going on');
    const cols = Object.keys(row);
    W.round.db.prepare(`INSERT INTO rounds (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => row[c]));
    for (const x of later) keepCert(W, x);
    W.round.db.prepare('INSERT INTO seat_presents (round_id, role, node, bytes, received_ms) VALUES (?, ?, ?, ?, NULL)').run(fromHex(first[0].roundId), 'game', 'ab'.repeat(32), new Uint8Array(1));
    came = true;
  });
  const r = await s.book.readWindow(W.w); over = true;
  assert.equal(came, true);
  assert.equal(r.seatings.size, W.seatings.length, 'every certificate, the late ones too');
  assert.ok(r.presents.has('ab'.repeat(32)));
  assert.deepEqual(asRead(r), inOneGo(freshSeat(W).book, W.w));
  // and what comes after the read is in the next answer, without the day being read again
  const before = s.checks;
  W.round.db.prepare('INSERT INTO seat_presents (round_id, role, node, bytes, received_ms) VALUES (?, ?, ?, ?, NULL)').run(fromHex(first[0].roundId), 'game', 'cd'.repeat(32), new Uint8Array(1));
  assert.ok(s.book.windowNow(W.w).presents.has('cd'.repeat(32)));
  assert.equal(s.checks, before);
});

test('a chain replaced while the 24 h are read, or after: nothing drawn on the old one is in the answer (kanban #6104)', async () => {
  const W = world();
  for (const s of W.seatings) keepCert(W, s);
  // the same rounds and bonds on another branch from its second block on: every beacon, so every draw, is another
  const contracts = W.round.db.prepare('SELECT contract FROM rounds').all().map((x) => decodeRoundContract(new Uint8Array(x.contract)));
  const branch = chainWith(W.bonds, contracts, [b32(0x77)]);
  const old = inOneGo(freshSeat(W).book, W.w), want = inOneGo(freshSeat(W, branch).book, W.w);
  assert.notDeepEqual(old, want, 'the branch draws otherwise');
  const s = freshSeat(W);
  let over = false, came = false;
  s.at(3, () => { assert.equal(over, false); s.view = branch; came = true; });
  const during = await s.book.readWindow(W.w); over = true;
  assert.equal(came, true);
  assert.deepEqual(asRead(during), want);
  // and back, after a read that ended: the kept window is not used again
  s.view = W.view;
  assert.deepEqual(asRead(await s.book.readWindow(W.w)), old);
  s.view = branch;
  assert.equal(s.book.windowNow(W.w), null, 'a check waits for the new read');
  assert.deepEqual(asRead(await s.book.readWindow(W.w)), want);
});

test('all who ask for one window share one read, and GET /presence answers off it what it answered before (kanban #6104)', async () => {
  const W = world();
  for (const s of W.seatings) keepCert(W, s);
  const one = freshSeat(W); await one.book.readWindow(W.w);
  const s = freshSeat(W), nodes = [STOPPED, LIVE_ONE];
  const [a, b, c] = await Promise.all([s.book.readWindow(W.w), s.book.readWindow(W.w), s.book.answerFor(nodes, W.w)]);
  assert.equal(a, b);
  assert.equal(s.checks, one.checks, 'the signatures were checked once for all of them');
  const ref = freshSeat(W).book;
  assert.deepEqual(c, { presents: ref.proofsOf(nodes, W.w), certs: ref.certsOf(nodes, W.w) });
  assert.ok(c.certs.length > 0);
});

/**
 * A store as a long-lived seat has it, and a day another duty posting was confirmed before (kanban #6104): `old` rounds of a series stored a month ago, and in the block
 * of the honest postings, ahead of them, one of the same day and item that publishes series `sid`. Answers the view, and the seatings drawn on it with their certificates kept.
 */
function withEarlierPosting(W, { sid, old = 0 }) {
  const contracts = W.round.db.prepare('SELECT contract FROM rounds').all().map((x) => decodeRoundContract(new Uint8Array(x.contract)));
  const slots = [...new Set(contracts.filter((c) => c.creatorPubkey).map(dutySlotOf))];
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? W.bonds : [] });
  blocks[1] = { transactions: [...slots.map((slot, i) => serializeSpend({ inputs: [{ txid: b32(0xd0 + i), vout: 0, sequence: 0xffffffff }], outputs: [dutyMarkerOutput(slot, DUTY_ITEM), seriesPublicationOutput(sid)], witnesses: [[new Uint8Array(64)]] })),
    ...publicationsOf(contracts)] };
  const view = chainOf(blocks, FROM, { timeOf });
  if (old) {
    const bytes = encodeRoundContract(contractFor({ seriesId: b32(0x31), roundIndex: 0 }));
    const put = W.round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 9, ?)');
    W.round.db.exec('BEGIN');
    for (let i = 0; i < old; i++) {
      const c = Buffer.from(bytes); c.writeUInt32BE(i, c.length - 4);
      const rid = Buffer.alloc(32, 0x32); rid.writeUInt32BE(i, 0);
      put.run(rid, c, Number(AFTER_COMMITTEE) - 30 * 86400000 + i);
    }
    W.round.db.exec('COMMIT');
  }
  const s = freshSeat(W, view), seatings = [];
  for (const c of contracts) {
    if (!c.creatorPubkey) continue;
    const rid = roundId(c);
    for (const role of ['settlement', 'game']) {
      const d = s.roster.committeeFor(rid, role); assert.equal(d.ok, true, d.why);
      const drawn = d.drawn.map((e) => toHex(e.pubkey));
      const x = { roundId: toHex(rid), role, drawn, seated: drawn.filter((h) => h !== STOPPED).slice(0, 3) };
      seatings.push(x); keepCert(W, x);
    }
  }
  return { view, seatings, slots };
}
/** The longest the event loop was held while `fn` ran, ms. */
async function longestHold(fn) {
  let last = performance.now(), most = 0, on = true;
  const look = () => { const now = performance.now(); most = Math.max(most, now - last); last = now; if (on) setImmediate(look); };
  await new Promise((r) => setImmediate(r)); last = performance.now(); setImmediate(look);
  const out = await fn();
  await new Promise((r) => setImmediate(r)); on = false;
  return { out, most };
}

test('GET /presence of two windows, the first given up by its asker: no step holds the loop, though the seat stored 40,000 rounds before that day (kanban #6104)', async () => {
  const W = world();
  const { view, seatings } = withEarlierPosting(W, { sid: b32(0x33), old: 40000 });
  const s = freshSeat(W, view), nodes = [STOPPED, LIVE_ONE], next = presenceWindow(W.w.toMs + 1800000n);
  const { out, most } = await longestHold(async () => {
    const first = await s.book.answerWithin(nodes, W.w, { waitMs: 1 });
    const other = await s.book.answerWithin(nodes, next, { waitMs: 1 });
    const full = await s.book.answerWithin(nodes, presenceWindow(W.w.toMs + 1n), { waitMs: 1, most: 2 });
    const again = await s.book.answerWithin(nodes, W.w, { waitMs: 60000 });
    const second = await s.book.answerWithin(nodes, next, { waitMs: 60000 });
    return { first, other, full, again, second };
  });
  console.log(`  two windows, a first ask given up, 40,000 old rounds: longest hold ${most.toFixed(0)} ms, steps over ${STEP_SAID_MS} ms: ${JSON.stringify(s.book.longSteps)}`);
  assert.equal(out.first, null); assert.equal(out.other, null); assert.equal(out.full, null, 'a third window waits outside');
  const ref = freshSeat(W, view).book;
  assert.deepEqual(out.again, { presents: ref.proofsOf(nodes, W.w), certs: ref.certsOf(nodes, W.w) });
  assert.deepEqual(out.second, { presents: ref.proofsOf(nodes, next), certs: ref.certsOf(nodes, next) });
  assert.ok(out.again.certs.length > 0);
  assert.deepEqual(s.book.longSteps, []);
  assert.ok(most < STEP_SAID_MS, `the loop was held ${most.toFixed(0)} ms`);
  // the earlier posting's series is not held here: it takes no place, every round of the honest posting proves
  const r = await s.book.readWindow(W.w);
  for (const x of seatings) if (r.duty.has(x.roundId)) assert.equal(r.duty.get(x.roundId).ok, true, r.duty.get(x.roundId).why);
});

test('an earlier posting whose series this seat holds takes the day, by the sliced read as by a caller that cannot wait; one that would have to read many rounds first answers not yet (kanban #6104)', async () => {
  const W = world(), sid = b32(0x34);
  const { view, seatings, slots } = withEarlierPosting(W, { sid });
  // the round of that series, by the day's second in order, starting on the marker's day
  const like = W.round.db.prepare('SELECT contract FROM rounds').all().map((x) => decodeRoundContract(new Uint8Array(x.contract))).filter((c) => c.creatorPubkey);
  const c = like.find((x) => dutySlotOf(x) === slots[0]);
  const held = { ...c, creatorPubkey: dutyOrderOf(c)[1], seriesId: sid, roundIndex: 0 };
  const put = (id, contract, atMs) => W.round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 9, ?)').run(id, encodeRoundContract(contract), atMs);
  put(b32(0x35), held, Number(AFTER_COMMITTEE));
  const mine = seatings.filter((x) => dutySlotOf(decodeRoundContract(new Uint8Array(W.round.get(fromHex(x.roundId)).contract))) === slots[0]);
  const s = freshSeat(W, view), r = await s.book.readWindow(W.w), ref = freshSeat(W, view).book;
  for (const x of mine) { assert.equal(r.duty.get(x.roundId).ok, false); assert.match(r.duty.get(x.roundId).why, /not the day's first confirmed/); }
  for (const [id, a] of r.duty) assert.deepEqual(a, ref.dutyOf(id));
  // more rounds of those days than a caller that cannot wait reads itself: not yet, and then the same answer
  for (let i = 0; i < 600; i++) { const id = b32(0x36); id[0] = i >> 8; id[1] = i & 255; put(id, contractFor({ seriesId: b32(0x37), roundIndex: i }), Number(AFTER_COMMITTEE)); }
  const cold = freshSeat(W, view).book;
  assert.equal(cold.dutyOf(mine[0].roundId), null);
  for (let i = 0; i < 200 && cold.dutyOf(mine[0].roundId) === null; i++) await new Promise((ok) => setTimeout(ok, 10));
  assert.deepEqual(cold.dutyOf(mine[0].roundId), ref.dutyOf(mine[0].roundId));
});

test('a step that holds the loop too long is said by its name (kanban #6104)', async () => {
  const W = world(); for (const s of W.seatings) keepCert(W, s);
  const s = freshSeat(W), said = [], censusFor = s.roster.censusFor.bind(s.roster);
  let once = true;
  s.roster.censusFor = (...a) => { if (once) { once = false; const until = performance.now() + STEP_SAID_MS + 20; while (performance.now() < until); } return censusFor(...a); };
  const book = presenceBook({ round: W.round, roster: s.roster, verify, log: (l) => said.push(l) });
  await book.readWindow(W.w);
  assert.equal(book.longSteps.length, 1);
  assert.equal(book.longSteps[0].name, 'a census');
  assert.ok(said.some((l) => /^\[slow\] presence window: one step - a census - held the loop \d+ ms/.test(l)), said.join('\n'));
});
