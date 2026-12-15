// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93 collusion-gossip-1 - Fix does not hold (#3147): two colluding bonded seats grind an invented FREE round's contract offline
// until the census draw on it names both of them, then serve it in GET /served with a FINAL from each.
// server.js drawnOfServed (kanban #3147) checks a posted contract only against its round id and draws the committee on it with the seat's
// roster: the seed is H(census root || round id || beacon), and the round id is the hash of a contract the attacker writes AFTER the beacon
// block is known (any committee_time before a past block, any startTimeMs/entryCloseMs). A free round (stake 0) needs no publication
// before its beacon (roster #chainCheck), so nothing on the chain says the contract existed before the beacon. A few dozen offline tries
// give a round id whose draw names both colluders; mergeServedRounds takes the copy, SERVED_SIGNERS_MIN (2) is met, and both keys are
// listed as served - an equal share of every item purchase's nodes' half, ACTIVE for the funding signal - without sitting on any round.
// FIXED (kanban #4315, ruling #4437 (c)): a round counts as served only when its contract, or its series' posting, is confirmed below its beacon
// (Roster#servedDraw / publishedBelowBeacon at the seats, servedPublicationHolds on the page). Safe behaviour: a round only a peer's /served answer names, whose contract the census draws for two colluders only because its round id
// was chosen after its beacon block, credits nobody.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Round } from '../src/round.js';
import { openStore } from '../src/store.js';
import { Roster } from '../src/roster.js';
import { chainOf, publicationOf, FIRST_TIME, SPACING } from '../../arena-protocol/tools/chainview.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import * as clientCommittee from '../../arena-protocol/src/client-committee.js';
// the page's check (kanban #4315); none on a tree before it, so that test fails there by name
const servedPublicationHolds = clientCommittee.servedPublicationHolds || (() => { throw new Error('no servedPublicationHolds: the page proves no publication (before #4315)'); });
import { merkleBranchOf } from '../../arena-protocol/src/chain.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { encodeRoundContract, decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { bondSetFor } from '../src/curve.js';
import { keyFor, bondFor } from './curve.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { mergeServedRounds, servedNodes } from '../../arena-protocol/src/served-nodes.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const HEIGHT = 900000;
const FROM = HEIGHT - 20, TIP = HEIGHT + 10;
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const NOW = Number(BigInt(FIRST_TIME + 40 * SPACING) * 1000n);

const contractFor = (over = {}) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
  gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: COMMITTEE_TIME + 60500n, entryCloseMs: COMMITTEE_TIME + 200000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot: b32(2),
  committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)], ...over,
});
const ALL = ['game', 'verify', 'settlement'];
const advertFor = (n) => ({
  nodePubkey: keyFor(n), operatorId: `operator-${n}`, protocolVersions: [1], roles: ALL, hostedGames: [NEXTBLOCK_GAME_ID],
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2),
  settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32),
  bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
});
const bondOf = (n) => bondTransaction(advertFor(n), { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), value: 100000 });

const HONEST = [1, 2, 3, 4, 5, 6, 7];
const COLLUDERS = [8, 9];
const BONDS = [...HONEST, ...COLLUDERS].map(bondOf);
const chainWith = (extra = []) => { const blocks = []; for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? BONDS : h === FROM + 5 ? extra : [] }); return chainOf(blocks, FROM); };
const bare = chainWith();
const censusRoot = (() => {
  const contract = decodeRoundContract(encodeRoundContract(contractFor()));
  const byTxid = new Map();
  for (const block of bare.blocks) for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const c = deriveCensus(bare, { contract, bond: bondSetFor('regtest'), resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(c.ok, true, c.why);
  assert.equal(c.entries.length, HONEST.length + COLLUDERS.length);
  return c.root;
})();
// the network's rounds, published in block FROM + 5 (below every beacon here): a duty-posted free round and a paid round; a hand-made free round is not
const contractOf = (over) => decodeRoundContract(encodeRoundContract(contractFor({ censusRoot, ...over })));
const POSTED_FREE = contractOf({ entryCloseMs: COMMITTEE_TIME + 900001n });
const PAID = contractOf({ entryCloseMs: COMMITTEE_TIME + 900002n, stakeMsat: 1000000n });
const HAND_MADE = contractOf({ entryCloseMs: COMMITTEE_TIME + 900003n });
const PUBS = [publicationOf(POSTED_FREE), publicationOf(PAID)];
const chain = chainWith(PUBS);
const headers = chain.blocks.map((b) => b.header);
const beaconOf = (contract) => {
  const named = beaconFromChain(contract, { headers, firstHeight: chain.firstHeight });
  if (!named.ok) throw new Error('no beacon: ' + named.why);
  return { hash: named.hash, height: named.height, timeMs: named.timeMs };
};
const nOf = new Map([...HONEST, ...COLLUDERS].map((n) => [toHex(keyFor(n)).toLowerCase(), n]));
const fromMs = NOW - 3600000, toMs = NOW + 3600000;
const finalOf = (n, rid) => signFinalSig({ roundId: rid, entryId: b32(0xe1), runId: b32(0x77), signerPubkey: keyFor(n), signedAtMs: BigInt(NOW) },
  (m) => schnorr.sign(m, new Uint8Array(32).fill(n)));
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };

const reader = () => {
  const round = new Round(openStore(), () => NOW, { plugins: HOSTED });
  const roster = new Roster(round, { chainFor: () => chain, randomnessFor: ({ contract }) => beaconOf(contract) });
  // THE ATTACKER'S DRAW (and server.js drawnOfServed before #4315): the census draw on a posted contract, nothing asked of the chain about it
  const bareDraw = (rid, contractBytes) => {
    if (!(contractBytes instanceof Uint8Array)) return null;
    let c; try { c = decodeRoundContract(contractBytes); } catch { return null; }
    if (toHex(roundIdOf(c)) !== toHex(rid)) return null;
    const out = new Set();
    for (const role of ['game', 'settlement']) {
      const p = roster.committeeFor(rid, role, { posted: c });
      if (!p || !p.ok) return null;
      for (const e of p.drawn || p.committee) out.add(toHex(e.pubkey).toLowerCase());
    }
    return { keys: out, threshold: Math.min(receiptsNeeded(c.gameVerifySlots), receiptsNeeded(c.settlementSlots)) };
  };
  // THE HONEST SEAT'S DRAW: server.js drawnOfServed is Roster#servedDraw since #4315 (the bare draw on a tree before it)
  const servedDraw = typeof roster.servedDraw === 'function' ? (rid, b) => roster.servedDraw(rid, b) : bareDraw;
  return { roster, bareDraw, servedDraw };
};
// a round as one honest seat's GET /served lists it: its drawn game committee, a FINAL from each
const listed = (contract, draw, committeeKeys = null) => {
  const rid = roundIdOf(contract);
  const d = draw(rid, encodeRoundContract(contract));
  assert.ok(d, 'the fixture round is drawable');
  const keys = committeeKeys || [...d.keys].slice(0, 2);
  return { roundId: rid, committee: keys.map((k) => (typeof k === 'string' ? Uint8Array.from(Buffer.from(k, 'hex')) : k)), finals: keys.map((k) => finalOf(nOf.get(typeof k === 'string' ? k : toHex(k)), rid)), contract: encodeRoundContract(contract) };
};

test('q93 collusion-gossip-1: two colluding seats grind an invented free round whose draw names them both, and are listed as served', () => {
  const { servedDraw } = reader();
  // offline, with their own code: no seat's per-minute budget for rounds it does not hold (kanban #4374) slows the colluders' grind - a fresh
  // reader per draw (one roster's budget refuses all but 8 a minute)
  const bareDraw = (rid, b) => reader().bareDraw(rid, b);
  const colluderKeys = COLLUDERS.map((n) => toHex(keyFor(n)));

  // THE COLLUDERS, OFFLINE, after the beacon block is public: vary a free field of a free round until the draw names them both
  const invented = [];
  let tries = 0;
  for (let i = 0; invented.length < 3 && i < 400; i++) {
    tries++;
    const contract = contractOf({ entryCloseMs: COMMITTEE_TIME + 200000n + BigInt(i) });
    const drawn = bareDraw(roundIdOf(contract), encodeRoundContract(contract));
    if (drawn && colluderKeys.every((k) => drawn.keys.has(k))) invented.push(contract);
  }
  console.log(`  ground ${invented.length} invented free round(s) drawing both colluders in ${tries} offline tries`);
  assert.ok(invented.length > 0, 'the fixture found no ground round (draw never named both colluders)');

  const answer = invented.map((c) => listed(c, bareDraw, COLLUDERS.map(keyFor)));
  const bonded = new Set([...HONEST, ...COLLUDERS].map((n) => toHex(keyFor(n))));
  const served = servedNodes({ rounds: mergeServedRounds([[], answer], { bonded, drawn: servedDraw }).rounds, fromMs, toMs, verify });
  const names = served.nodes.map((x) => x.key);
  console.log(`  served list at the honest seat: ${served.nodes.map((x) => `${x.key.slice(0, 8)}:${x.rounds}`).join(' ') || '(none)'}`);
  assert.ok(!colluderKeys.some((k) => names.includes(k)),
    `two colluding seats that sat on no round are listed as served (${served.nodes.length} node(s), ${served.rounds} invented round(s) counted) - the #3147 draw check does not hold for a free-round contract ground after its beacon`);
});

test('q93 collusion-gossip-1 (ruling #4437): a published free round and a paid round are credited to their drawn committee, a hand-made free round to nobody', () => {
  const { bareDraw, servedDraw } = reader();
  const bonded = new Set([...HONEST, ...COLLUDERS].map((n) => toHex(keyFor(n))));
  const rows = [listed(POSTED_FREE, bareDraw), listed(PAID, bareDraw), listed(HAND_MADE, bareDraw)];
  const merged = mergeServedRounds([[], rows], { bonded, drawn: servedDraw }).rounds.map((r) => toHex(r.roundId));
  assert.ok(merged.includes(toHex(roundIdOf(POSTED_FREE))), 'the duty-posted free round is credited');
  assert.ok(merged.includes(toHex(roundIdOf(PAID))), 'the paid round is credited as before');
  assert.ok(!merged.includes(toHex(roundIdOf(HAND_MADE))), 'a hand-made free round (no publication below its beacon) is credited to nobody');
  const served = servedNodes({ rounds: mergeServedRounds([[], rows], { bonded, drawn: servedDraw }).rounds, fromMs, toMs, verify });
  assert.equal(served.rounds, 2);
});

test('q93 collusion-gossip-1 (ruling #4437): the page proves the same publication in its headers (servedPublicationHolds)', () => {
  const block = chain.blocks[5];
  const proofOf = (i) => { const txids = block.transactions.map((raw) => parseTransaction(raw).txid); return { transaction: toHex(block.transactions[i]), position: i, branch: merkleBranchOf(txids, i).map(toHex) }; };
  const at = (c, p) => servedPublicationHolds({ contract: c, roundId: roundIdOf(c), publication: p, headers, firstHeight: chain.firstHeight });
  assert.equal(at(POSTED_FREE, proofOf(0)).ok, true, at(POSTED_FREE, proofOf(0)).why);
  assert.equal(at(PAID, proofOf(1)).ok, true);
  assert.equal(at(HAND_MADE, proofOf(0)).ok, false, 'another round\'s publication proves nothing');
  assert.equal(at(HAND_MADE, null).ok, false, 'no publication, no credit');
  // a publication in the beacon block or above it is no proof (the contract could have been written knowing the beacon)
  const late = chainWith([]);
  const lateBlocks = late.blocks.map((b, i) => (i === TIP - FROM - 1 ? { transactions: [publicationOf(HAND_MADE)] } : { transactions: b.transactions }));
  const lc = chainOf(lateBlocks, FROM), lh = lc.blocks.map((b) => b.header);
  const lp = { transaction: toHex(lc.blocks[TIP - FROM - 1].transactions[0]), position: 0, branch: [] };
  const r = servedPublicationHolds({ contract: HAND_MADE, roundId: roundIdOf(HAND_MADE), publication: lp, headers: lh, firstHeight: FROM });
  assert.equal(r.ok, false); assert.match(r.why, /not below its beacon/);
});
