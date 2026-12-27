// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4642 (audit wf20 d0-seat-client 2, P4/P8): the page's own committee derivation of a protocol-22+ round (committee.js clientCommittee) reads the
// round's absent claim in absenceFor - GET /absent?root= of each seat IN TURN, and the FIRST answer carrying a `claims` list is the claim, the
// other seats never asked (and each ask with no deadline). The claim is then checked (absenceFromChain) and a claim that does not stand refuses
// the ROUND: "the round's census leaves out a node without proof". So ONE seat listed before the honest ones answers a claim that cannot stand
// (it names a node the round's own census holds) and the page refuses a round whose honest seats all hold a valid proof; or it never answers
// and the page's join waits for ever. Fixture: presence-census.test.js's world (six bonds, node 5 proven absent at 3 seatings).
// Safe behaviour: one seat's bad or withheld /absent answer is that seat's; the claim the honest seats hold is still found and checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Roster } from '../src/roster.js';
import { presenceBook } from '../src/presence-book.js';
import { chainOf, FIRST_TIME, publicationOf } from '../../arena-protocol/tools/chainview.js';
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
import { presenceWindow, censusTimeMs } from '../../arena-protocol/src/presence.js';
import { signSeatingBound, signSeen, seatingId, encodeSeatingCertificate, signPresent } from '../../arena-protocol/src/seating.js';
import { PRESENCE_VERSION } from '../../arena-protocol/src/constants.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TALLY, TALLY_CORE_HASH, TALLY_CONFIG_HASH, TALLY_GAME_ID } from './plugins/tally/index.js';
const BLOCK_TICKS = 600;
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
const HOSTED = [TALLY];
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { publicationOutput } from '../../arena-protocol/src/publication.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { dutyMarkerOutput, backupMarkerOutput, dutyDrawOrder, daySlotOf, DUTY_PROOF_RANKS } from '../../arena-protocol/src/duty.js';
import { creatorMessage } from '../../arena-protocol/src/creator.js';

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
  networkId: NETWORK_ID_REGTEST, configHash: TALLY_CONFIG_HASH, censusConfirmations: 6,
  gameVerifySlots: 3, settlementSlots: 3, gameId: TALLY_GAME_ID, simCoreHash: TALLY_CORE_HASH,
  startTimeMs: COMMITTEE_TIME + 60500n, entryCloseMs: COMMITTEE_TIME + 200000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot: b32(2),
  committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)], ...over,
});
const advertFor = (n, version) => ({
  nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [version], roles: ['game', 'verify', 'settlement'], hostedGames: [TALLY_GAME_ID],
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
});
const bondsAt = (version) => [1, 2, 3, 4, 5, 6].map((n) => bondTransaction(advertFor(n, version), { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)) }));
const chainWith = (bonds, contracts = []) => {
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? bonds : [] });
  // a round naming a creator is a duty posting's: its publication carries the day marker (a self-posted round's carries none)
  if (contracts.length) blocks[1] = { transactions: publicationsOf(contracts) };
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

import { clientCommittee } from '../../arena-client/src/committee.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';

// the seats' answers over HTTP, as server.js writes them: /headers the chain's header bytes, /census the evidence JSON, /absent the claim
function seatsOf(W, held, { liar = null } = {}) {
  const headerBytes = (() => { const hs = W.view.blocks.map((b) => b.header); const out = new Uint8Array(hs.length * 80); hs.forEach((h, i) => out.set(h, i * 80)); return out; })();
  const ev = W.roster.censusEvidenceFor(W.rid);
  assert.equal(ev.ok, true, ev.why);
  const absent = { root: toHex(W.contract.censusRoot), ...held, contracts: W.contracts, publications: W.publications, primaries: W.primaries, creators: W.creators };
  return async (url) => {
    const u = new URL(String(url));
    if (liar && u.origin === liar.origin) { const r = await liar.answer(u); if (r) return r; }
    if (u.pathname === '/headers') return new Response(headerBytes, { status: 200 });
    if (u.pathname === '/census') {
      const e = W.roster.censusEvidenceFor(fromHex(String(u.searchParams.get('round'))));
      return e.ok ? new Response(JSON.stringify(e), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response(e.why, { status: 404 });
    }
    if (u.pathname === '/absent') return held ? new Response(JSON.stringify(absent), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('no absent claim is held here for that root', { status: 404 });
    return new Response('not here', { status: 404 });
  };
}
const ASK = (W) => ({ curve: pageCurve, least: 2, anchorAt: { hash: blockHashOf(W.view.blocks[0].header), height: FROM }, nowMs: AFTER_COMMITTEE });

test('wf20 d0-seat-client 2: one seat listed first answers an absent claim that cannot stand and the page refuses the round', async () => {
  const W = world();
  const held = claimOf(STOPPED, W.seatings.slice(0, 3));
  assert.equal(W.book.keepClaim(toHex(W.contract.censusRoot), held).ok, true);
  // the liar answers /absent with a claim naming a node of the round's own census (it cannot stand); everything else as an honest seat
  const liar = { origin: 'https://s0.example', answer: async (u) => (u.pathname === '/absent'
    ? new Response(JSON.stringify({ root: toHex(W.contract.censusRoot), claims: [{ node: LIVE_ONE, proofs: [] }], certs: {} }), { status: 200 }) : null) };
  const nodes = ['https://s0.example', 'https://s1.example', 'https://s2.example', 'https://s3.example'];
  const got = await clientCommittee(toHex(W.rid), W.contract, nodes, { ...ASK(W), fetcher: seatsOf(W, held, { liar }) });
  assert.doesNotMatch(String(got.why || ''), /leaves out a node without proof/,
    `one seat's /absent answer refused the round although the 3 honest seats hold a claim that stands: ${got.why}`);
});

test('wf20 d0-seat-client 2b: one seat listed first never answers GET /absent and the page\'s committee derivation never ends', async () => {
  const W = world();
  const held = claimOf(STOPPED, W.seatings.slice(0, 3));
  assert.equal(W.book.keepClaim(toHex(W.contract.censusRoot), held).ok, true);
  const liar = { origin: 'https://t0.example', answer: (u) => (u.pathname === '/absent' ? new Promise(() => {}) : null) };
  const nodes = ['https://t0.example', 'https://t1.example', 'https://t2.example', 'https://t3.example'];
  const done = clientCommittee(toHex(W.rid), W.contract, nodes, { ...ASK(W), fetcher: seatsOf(W, held, { liar }) }).then((g) => ({ ended: true, g }));
  const got = await Promise.race([done, new Promise((r) => setTimeout(() => r({ ended: false }), 30000).unref())]);
  assert.equal(got.ended, true, 'one seat holding GET /absent open holds the page\'s committee (and so the join) past 30 s');
});

test('wf20 d0-seat-client 2c: a round that leaves nobody out (no seat holds a claim): one seat LAST in the list answers a made-up claim and the page refuses the round', async () => {
  const W = world({ absent: [] });
  // the honest seats hold no absent claim for this root and answer 404, so the page asks on down the list and reaches the liar
  const liar = { origin: 'https://u9.example', answer: async (u) => (u.pathname === '/absent'
    ? new Response(JSON.stringify({ root: toHex(W.contract.censusRoot), claims: [{ node: LIVE_ONE, proofs: [] }], certs: {} }), { status: 200 }) : null) };
  const nodes = ['https://u1.example', 'https://u2.example', 'https://u3.example', 'https://u9.example'];
  const got = await clientCommittee(toHex(W.rid), W.contract, nodes, { ...ASK(W), nowMs: AFTER_COMMITTEE + 86400000 * 30, fetcher: seatsOf(W, null, { liar }) });
  assert.doesNotMatch(String(got.why || ''), /leaves out a node without proof/,
    `one seat (last of four) refused a round no seat holds an absent claim for: ${got.why}`);
});

test('wf20 d0-seat-client 2 (control): with honest seats only the absent claim stands at the page', async () => {
  const W = world();
  const held = claimOf(STOPPED, W.seatings.slice(0, 3));
  assert.equal(W.book.keepClaim(toHex(W.contract.censusRoot), held).ok, true);
  const nodes = ['https://h1.example', 'https://h2.example', 'https://h3.example'];
  const got = await clientCommittee(toHex(W.rid), W.contract, nodes, { ...ASK(W), nowMs: AFTER_COMMITTEE + 86400000 * 60, fetcher: seatsOf(W, held) });
  assert.doesNotMatch(String(got.why || ''), /leaves out a node without proof|no agreed headers|census/, `control: ${got.why}`);
  assert.deepEqual(got.absent, [STOPPED]);
});

// kanban #5989 (measured on the live page: 6 to 17 s for one round's committee): the reads that do not need each other run at once, and one silent
// seat holds the absent claim's read for a grace, not for its whole limit
// a client of its own for each: the module keeps a census's claim, and an earlier test's kept answer would be read instead of the seats
const freshClient = async (n) => (await import(`../../arena-client/src/committee.js?fresh-5989-${n}`)).clientCommittee;
const LIAR_CLAIM = (W) => new Response(JSON.stringify({ root: toHex(W.contract.censusRoot), claims: [{ node: LIVE_ONE, proofs: [] }], certs: {} }), { status: 200 });
test('#5989 one seat that never answers GET /absent costs a grace, and the claim the others hold still stands', async () => {
  const W = world();
  const held = claimOf(STOPPED, W.seatings.slice(0, 3));
  assert.equal(W.book.keepClaim(toHex(W.contract.censusRoot), held).ok, true);
  const liar = { origin: 'https://v0.example', answer: (u) => (u.pathname === '/absent' ? new Promise(() => {}) : null) };
  const nodes = ['https://v0.example', 'https://v1.example', 'https://v2.example', 'https://v3.example'];
  const t0 = Date.now();
  const got = await (await freshClient(1))(toHex(W.rid), W.contract, nodes, { ...ASK(W), nowMs: AFTER_COMMITTEE + 86400000 * 90, fetcher: seatsOf(W, held, { liar }) });
  assert.deepEqual(got.absent, [STOPPED]);
  assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
});

test('#5989 a claim that does not stand refuses nothing before every seat was heard: the slow one that says "no claim" still counts', async () => {
  const W = world({ absent: [] });
  const honest = seatsOf(W, null);
  const fetcher = async (url, o) => {
    const u = new URL(String(url));
    if (u.pathname !== '/absent') return honest(url, o);
    if (u.origin !== 'https://w3.example') return LIAR_CLAIM(W);
    await new Promise((r) => setTimeout(r, 1500));   // past the grace
    return new Response('no claim', { status: 404 });
  };
  const nodes = ['https://w0.example', 'https://w1.example', 'https://w2.example', 'https://w3.example'];
  const got = await (await freshClient(2))(toHex(W.rid), W.contract, nodes, { ...ASK(W), nowMs: AFTER_COMMITTEE + 86400000 * 120, fetcher });
  assert.doesNotMatch(String(got.why || ''), /leaves out a node without proof/);
  // and with no seat saying so, it is refused as ever, whatever the seating says
  const all = async (url, o) => (new URL(String(url)).pathname === '/absent' ? LIAR_CLAIM(W) : honest(url, o));
  const W2nodes = ['https://x0.example', 'https://x1.example', 'https://x2.example'];
  const bad = await (await freshClient(3))(toHex(W.rid), W.contract, W2nodes, { ...ASK(W), nowMs: AFTER_COMMITTEE + 86400000 * 150, fetcher: all });
  assert.equal(bad.ok, false);
  assert.match(bad.why, /leaves out a node without proof/);
});

test('#5989 the absent claim and both roles\' seatings are asked at once', async () => {
  const W = world();
  const held = claimOf(STOPPED, W.seatings.slice(0, 3));
  assert.equal(W.book.keepClaim(toHex(W.contract.censusRoot), held).ok, true);
  const honest = seatsOf(W, held);
  const open = new Set(); let together = 0;
  const fetcher = async (url, o) => {
    const u = new URL(String(url)), k = u.pathname === '/seating' ? `seating ${u.searchParams.get('role')}` : u.pathname;
    if (!['/absent', 'seating game', 'seating settlement'].includes(k)) return honest(url, o);
    open.add(k); together = Math.max(together, open.size);
    await new Promise((r) => setTimeout(r, 100));
    const a = await honest(url, o); open.delete(k); return a;
  };
  const nodes = ['https://y1.example', 'https://y2.example', 'https://y3.example'];
  const got = await (await freshClient(4))(toHex(W.rid), W.contract, nodes, { ...ASK(W), nowMs: AFTER_COMMITTEE + 86400000 * 180, fetcher });
  assert.deepEqual(got.absent, [STOPPED]);
  assert.equal(together, 3);
});

// kanban #5990, #6017: two seats are asked for the census, the copy is kept between visits by its root, and neither moves what stands
const CENSUS_NODES = ['https://c0.example', 'https://c1.example', 'https://c2.example', 'https://c3.example'];
const pageStoreOf = async () => {
  const kv = new Map();
  (await import('../../arena-client/src/headers.js')).setChainStore({ get: async (k) => structuredClone(kv.get(k)), set: async (k, v) => { kv.set(k, structuredClone(v)); } });
  return kv;
};
const counted = (inner) => { const asked = []; return { asked, fetcher: async (url, o) => { const u = new URL(String(url)); if (u.pathname === '/census') asked.push(u.origin.slice(8, 10)); return inner(url, o); } }; };
const draw = async (name, W, nodes, fetcher, days) => (await freshClient(name))(toHex(W.rid), W.contract, nodes, { ...ASK(W), nowMs: AFTER_COMMITTEE + 86400000 * days, fetcher });

test('#5990 a lying first seat costs one more list: two are asked, the honest one of them is not read twice, the round stands', async (t) => {
  t.mock.method(Math, 'random', () => 0.999999);
  (await import('../../arena-client/src/headers.js')).setChainStore(null);
  const W = world({ absent: [] }), honest = seatsOf(W, null);
  const liar = async (url, o) => {
    const u = new URL(String(url));
    // the honest second seat is a little behind: the liar's copy of each bond is the first in the union
    if (u.origin === CENSUS_NODES[1] && u.pathname === '/census') await new Promise((r) => setTimeout(r, 30));
    if (u.origin !== CENSUS_NODES[0] || u.pathname !== '/census') return honest(url, o);
    const e = await (await honest(url, o)).json();
    e.entries[0] = { ...e.entries[0], position: e.entries[0].position + 1 };
    return new Response(JSON.stringify(e), { status: 200 });
  };
  const s = counted(liar), got = await draw('5990-liar', W, CENSUS_NODES, s.fetcher, 150);
  assert.equal(got.ok, true, got.why);
  assert.deepEqual(s.asked, ['c0', 'c1', 'c2']);
  assert.equal(got.censusRefused.filter((x) => String(x.node).includes('c0')).length, 1, 'the liar is named');
});

test('#5990 the census is kept between visits by its root: the next visit reads none, and a copy that does not hash to the root is thrown out and read anew', async (t) => {
  t.mock.method(Math, 'random', () => 0.999999);
  const kv = await pageStoreOf();
  const W = world({ absent: [] }), root = `arena.census.${toHex(W.contract.censusRoot)}`;
  const first = counted(seatsOf(W, null)), a = await draw('5990-a', W, CENSUS_NODES, first.fetcher, 180);
  assert.equal(a.ok, true, a.why); assert.deepEqual(first.asked, ['c0', 'c1']);
  for (let i = 0; i < 20 && !kv.get(root); i++) await new Promise((r) => setImmediate(r));
  const good = kv.get(root); assert.ok(good && good.entries.length, 'kept by its root');
  const next = counted(seatsOf(W, null)), b = await draw('5990-b', W, CENSUS_NODES, next.fetcher, 210);
  assert.equal(b.ok, true, b.why); assert.deepEqual(next.asked, [], 'the next visit asks no seat for it');
  assert.deepEqual(keys(b.committees.settlement), keys(a.committees.settlement));
  kv.set(root, { ...good, entries: good.entries.slice(1) });
  const after = counted(seatsOf(W, null)), c = await draw('5990-c', W, CENSUS_NODES, after.fetcher, 240);
  assert.equal(c.ok, true, c.why); assert.deepEqual(after.asked, ['c0', 'c1'], 'the wrong copy is thrown out and two seats are asked');
  assert.deepEqual(keys(c.committees.settlement), keys(a.committees.settlement));
  for (let i = 0; i < 20 && !(kv.get(root) && kv.get(root).entries.length === good.entries.length); i++) await new Promise((r) => setImmediate(r));
  assert.equal(kv.get(root).entries.length, good.entries.length, 'and the right one is kept');
  (await import('../../arena-client/src/headers.js')).setChainStore(null);
});
