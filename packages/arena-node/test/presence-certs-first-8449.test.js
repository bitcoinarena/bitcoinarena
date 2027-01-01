// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8449: A PRESENT NODE IS NOT LEFT OUT OF A CENSUS BECAUSE A SEAT CUT OFF THE CERTIFICATE THAT LISTS IT. A seat answers those
// that list an asked node first, the poster counts a listing of a slot it holds another certificate of, and it asks every seat of the
// census, again while one says 503. The fixture is heartbeat-census.test.js's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Roster } from '../src/roster.js';
import { presenceBook, CERTS_PER_ANSWER } from '../src/presence-book.js';
import { chainOf, FIRST_TIME, publicationOf } from '../../arena-protocol/tools/chainview.js';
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
import { signHeard, encodeHeartbeatCertificate, heartbeatRole, HEARTBEAT_ROLES, verifyHeartbeatCertificate, heartbeatCloseMs } from '../../arena-protocol/src/heartbeat.js';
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
import { dutyMarkerOutput, dutyOrder, daySlotOf } from '../../arena-protocol/src/duty.js';
import { creatorMessage } from '../../arena-protocol/src/creator.js';

const b32 = (n) => new Uint8Array(32).fill(n);
// THE DUTY POSTING A ROUND BELONGS TO (kanban #727, only the duty postings' rounds prove): the day before its start posts it, by the
// first of that day's duty order over the six bonds; its publication carries the day marker, its contract names that creator
const DUTY_ITEM = 'nextblock-day';
const dutySlotOf = (c) => daySlotOf(Number(c.startTimeMs)) - 1;
const asDuty = (c) => ({ ...c, creatorPubkey: dutyOrder({ networkId: NETWORK_ID_REGTEST, slot: dutySlotOf(c), nodeKeys: [1, 2, 3, 4, 5, 6].map(keyFor), sw: null })[0] });
/** The publications as the duty posts them: one marked transaction per day carrying every duty round of it; a plain one per other round. */
function publicationsOf(contracts) {
  const byDay = new Map();
  const out = [];
  for (const c of contracts) {
    if (!c.creatorPubkey) { out.push(publicationOf(c)); continue; }
    if (!byDay.has(dutySlotOf(c))) byDay.set(dutySlotOf(c), []);
    byDay.get(dutySlotOf(c)).push(c);
  }
  for (const [slot, list] of byDay) out.push(serializeSpend({ inputs: [{ txid: roundId(list[0]), vout: 0, sequence: 0xffffffff }],
    outputs: [...list.map((c) => publicationOutput(roundId(c))), dutyMarkerOutput(slot, DUTY_ITEM)], witnesses: [[new Uint8Array(64)]] }));
  return out;
}
const SPACING = 3600;
const timeOf = (i) => FIRST_TIME + i * SPACING;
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
const advertFor = (n) => ({
  nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [PRESENCE_VERSION], roles: ['game', 'verify', 'settlement'], hostedGames: [NEXTBLOCK_GAME_ID],
  endpoint: `http://node${n}.example`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
});
const NODES = [1, 2, 3, 4, 5, 6];
const bonds = NODES.map((n) => bondTransaction(advertFor(n), { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)) }));
const chainWith = (contracts = []) => {
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? bonds : [] });
  // a round naming a creator is a duty posting's: its publication carries the day marker (a self-posted round's carries none)
  if (contracts.length) blocks[1] = { transactions: publicationsOf(contracts) };
  return chainOf(blocks, FROM, { timeOf });
};
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const nOf = new Map(NODES.map((n) => [toHex(keyFor(n)), n]));
const signBy = (h) => (m) => schnorr.sign(m, b32(nOf.get(h)));
const STOPPED = toHex(keyFor(5));
const LIVE = NODES.filter((n) => n !== 5).map((n) => toHex(keyFor(n)));

function rootFor(absent) {
  const contract = decodeRoundContract(encodeRoundContract(contractFor()));
  const view = chainWith();
  const byTxid = new Map();
  for (const block of view.blocks) for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const census = deriveCensus(view, { contract, bond: bondSetFor('regtest'), absent: absent ? absent.map((node) => ({ node })) : null,
    resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(census.ok, true, census.why);
  return census;
}

/** THE WORLD: the chain, a seat with its presence book, 6 earlier rounds an hour apart (census: the chain's own), the round less node 5. */
function world({ selfPosted = 0, rounds = 6, stepMs = 3600000n } = {}) {
  const full = rootFor(null), less = rootFor([STOPPED]);
  const current = contractFor({ censusRoot: less.root });
  const earlierAt = (j, nodes) => contractFor({ startTimeMs: COMMITTEE_TIME + 60500n - BigInt(j + 1) * stepMs,
    entryCloseMs: COMMITTEE_TIME + 200000n - BigInt(j + 1) * stepMs, committeeTimeMs: COMMITTEE_TIME - BigInt(j + 1) * stepMs, censusRoot: full.root, ...(nodes ? { nodes } : {}) });
  // every earlier round a duty posting's (kanban #727); `selfPosted` more that are nobody's duty - no marker, no creator
  const earlier = Array.from({ length: rounds }, (_, j) => asDuty(earlierAt(j)));
  const others = Array.from({ length: selfPosted }, (_, j) => earlierAt(j, [b32(0x50 + j)]));
  const view = chainWith([current, ...earlier, ...others]);
  const round = new Round(openStore(), () => AFTER_COMMITTEE, { plugins: HOSTED });
  const roster = new Roster(round, { chainFor: () => view, randomnessFor: ({ contract: c }) => beaconOf(view, c) });
  const creators = {};
  const book = presenceBook({ round, roster, verify, creatorOf: (r) => { const s = creators[toHex(r)]; return s ? fromHex(s) : null; } });
  roster.absence = { claimFor: book.claimFor, check: book.check };
  const rids = earlier.map((c) => round.open(c));
  earlier.forEach((c, i) => { creators[toHex(rids[i])] = toHex(signBy(toHex(c.creatorPubkey))(creatorMessage(roundId(c)))); });
  const selfRids = others.map((c) => round.open(c));
  const rid = round.open(current);
  const contract = decodeRoundContract(new Uint8Array(round.get(rid).contract));
  const w = presenceWindow(censusTimeMs(view, HEIGHT));
  const contracts = Object.fromEntries([...rids, ...selfRids].map((r) => [toHex(r), toHex(new Uint8Array(round.get(r).contract))]));
  const publications = Object.fromEntries([...rids, ...selfRids].map((r) => [toHex(r), book.publicationProofOf(toHex(r))]));
  return { round, roster, book, rid, rids, selfRids, contract, view, w, contracts, publications, creators };
}
/** A heartbeat certificate of slot `slot` of round `rid`, signed for real by `signers`, each listing `heard`. */
const certOf = (rid, slot, signers = LIVE, heard = LIVE) => toHex(encodeHeartbeatCertificate({ roundId: rid, slot,
  groups: [{ heard, leftOut: [], signatures: signers.map((h) => ({ nodePubkey: fromHex(h), signature: signHeard({ roundId: rid, slot, heard, leftOut: [] }, signBy(h)) })) }] }));
const claimOf = (node, list) => ({ claims: [{ node, proofs: list.map(({ rid, slot }) => ({ roundId: toHex(rid), role: heartbeatRole(slot) })) }],
  certs: Object.fromEntries(list.map(({ rid, slot, cert }) => [`${toHex(rid)}:${heartbeatRole(slot)}`, cert || certOf(rid, slot)])) });
const client = (W, claim) => {
  const ev = W.roster.censusEvidenceFor(W.rid);
  const own = ev.ok ? committeeFromChain({ contract: W.contract, roundId: W.rid, headers: W.view.blocks.map((b) => b.header), firstHeight: W.view.firstHeight,
    evidence: ev.entries, bond: bondSetFor('regtest'), verify }) : null;
  return absenceFromChain({ contract: W.contract, claim: { ...claim, contracts: W.contracts, publications: W.publications, creators: W.creators }, headers: W.view.blocks.map((b) => b.header),
    firstHeight: W.view.firstHeight, evidenceOf: (r) => W.roster.censusEvidenceFor(fromHex(r)).entries, bond: bondSetFor('regtest'), verify, entries: own && own.ok ? own.checkedCensus.entries : [] });
};


const ALL = NODES.map((n) => toHex(keyFor(n)));
const listing = (rid, slot) => certOf(rid, slot, LIVE, [...LIVE, STOPPED]);
const take = (book, hex) => { const got = book.takeCert(fromHex(hex)); assert.equal(got.ok, true, got.why); };
const namedBy = async (W, ask = null) => (await W.book.absentForPosting({ census: ALL, w: W.w, ask })).claims.map((c) => c.node);

test('#8449 a seat with more certificates that missed a node than one answer holds still answers the one that lists it, and the poster leaves the node in', async () => {
  const slots = HEARTBEAT_ROLES.length;
  const rounds = Math.ceil((CERTS_PER_ANSWER + 2) / slots) + 6, opts = { rounds, stepMs: 100000n };
  const Y = world(opts);
  const all = Y.rids.slice(6).flatMap(   // the newest six close after the census time, outside the window
    (rid) => HEARTBEAT_ROLES.map((_, slot) => ({ rid, slot })));
  const missed = all.slice(0, -1), lists = all.at(-1);   // the oldest: last as the seat reads them
  for (const x of missed.slice(0, CERTS_PER_ANSWER + 1)) take(Y.book, certOf(x.rid, x.slot));
  const held = listing(lists.rid, lists.slot);   // signatures differ from one signing to the next
  take(Y.book, held);
  const answer = await Y.book.answerFor([STOPPED], Y.w);
  assert.equal(answer.certs.length, CERTS_PER_ANSWER, 'the answer is full: more stand in the window than it holds');
  assert.ok(answer.certs.includes(held), `the certificate that lists the node is among the ${answer.certs.length} answered`);

  const X = world(opts);   // the poster: three slots that missed the node, none that lists it
  for (const j of [7, 44, 81]) take(X.book, certOf(X.rids[j], 0));   // a claim takes three closes an hour apart
  assert.deepEqual(await namedBy(X), [STOPPED], 'by what the poster holds, the node is claimed');
  assert.deepEqual(await namedBy(X, async (nodes, w) => Y.book.answerFor(nodes, w)), [], 'after asking that seat it is not');
});

test('#8449 the poster holds another certificate of the same slot with as many signers: the listing it is handed still counts', async () => {
  const W = world();
  for (const rid of W.rids.slice(0, 3)) take(W.book, certOf(rid, 0));
  assert.deepEqual(await namedBy(W), [STOPPED]);
  assert.deepEqual(W.book.takeCert(fromHex(listing(W.rids[0], 0))), { ok: true, held: true }, 'the one held stays');
  assert.deepEqual(await namedBy(W, async () => ({ presents: [], certs: [listing(W.rids[0], 0)] })), []);
});

const five = LIVE.slice(0, 5);
const small = (rid) => certOf(rid, 0, five, [...five, STOPPED].sort());
test('#8449 control: the small certificate alone keeps the node in', async () => {
  const W = world(); for (const r of W.rids.slice(0, 3)) take(W.book, certOf(r, 0));
  assert.deepEqual(await namedBy(W), [STOPPED]);
  assert.deepEqual(await namedBy(W, async () => ({ presents: [], certs: [small(W.rids[3])] })), []);
});
test('#8449 handed the listing, then a bigger certificate of that slot without it, in one answer', async () => {
  const W = world(); for (const r of W.rids.slice(0, 3)) take(W.book, certOf(r, 0));
  const s = small(W.rids[3]);
  const got = await W.book.absentForPosting({ census: ALL, w: W.w, ask: async () => ({ presents: [], certs: [s, certOf(W.rids[3], 0)] }) });
  assert.deepEqual(got.claims.map((c) => c.node), []);
});
test('#8449 other order: bigger first, then the listing', async () => {
  const W = world(); for (const r of W.rids.slice(0, 3)) take(W.book, certOf(r, 0));
  assert.deepEqual(await namedBy(W, async () => ({ presents: [], certs: [certOf(W.rids[3], 0), small(W.rids[3])] })), []);
});

// THE `ask` OF server.js, its source text read from server.js (as gossip-5387.test.js does), with stub fetches
const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const start = server.indexOf('const ask = async (nodes) => {', server.indexOf('const postingLessAbsent'));
const end = server.indexOf('const claim = await presence.absentForPosting', start);
const askWith = (networkSeats, ends, fetch) => new Function('networkSeats', 'ends', 'fetch', 'w',
  server.slice(start, end).replace(/^const ask = /, 'return ').replace(/;\s*$/, ''))(() => networkSeats, ends, fetch, { toMs: 1 });
const node = 'ab'.repeat(32), cert = 'cc'.repeat(80);

test('#8449 a seat that says 503 while it reads is asked again', async () => {
  assert.ok(start > 0 && end > start, 'postingLessAbsent ask found in server.js');
  let calls = 0;
  const ask = askWith(['https://seat.example'], new Map(), async () => (++calls === 1
    ? { ok: false, status: 503, text: async () => '' }
    : { ok: true, status: 200, json: async () => ({ presents: [], certs: [cert] }) }));
  assert.deepEqual((await ask([node])).certs, [cert]);
  assert.equal(calls, 2);
});

test('#8449 a seat of the census that is neither a network seat nor a candidate is asked too', async () => {
  const other = 'https://census-seat.example';
  const ask = askWith(['https://seat.example'], new Map([['ef'.repeat(32), other]]), async (u) => (
    { ok: true, status: 200, json: async () => ({ presents: [], certs: u.startsWith(other) ? [cert] : [] }) }));
  assert.deepEqual((await ask([node])).certs, [cert]);
});
