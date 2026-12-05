// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91 collusion-census 1: the #2537 superseded step drops the honest #1509 replacement, so the withholder's late S wins at the client.
// A seated member M withholds its seating signature (#1509); the honest seats leave it and certify R = S less M, the next reserve in (resign).
// M then signs S late and completes it from the honest members' old signatures over S (#1707). The seats hold R (keepCert refuses S: it seats a
// withholder, #1509/#1707). M serves S on its own GET /seating. In #738's order R comes BEFORE S (R drops a member and takes in a lower reserve),
// so the client's #2537 step removes R - handed by every honest seat - as "superseded", and S, handed by M alone, is taken: the #2595 guard
// (one seat alone does not override what more seats hand) never sees R. The honest seats' /committee answers (R) are then excused as
// "superseded" (agrees null), so nothing is refused: the stake is dealt to S (the withholder in, the honest reserve out).
// Safe behaviour: the client takes R, the replacement every honest seat hands (#2564), not S that one seat alone hands (#2595).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeSeatingCertificate, signSeating } from '../../arena-protocol/src/seating.js';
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

const advertFor = (n, roles, guardianOf = []) => ({
  nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [1], roles, hostedGames: [NEXTBLOCK_GAME_ID],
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

import { clientCommittee, settlementSignerNodesFrom } from '../../arena-client/src/committee.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';

const secretOf = (key) => { for (let n = 1; n <= 9; n++) if (toHex(keyFor(n)) === toHex(key)) return new Uint8Array(32).fill(n); throw new Error('no fixture secret for that key'); };
const certOf = (rid, role, seated) => encodeSeatingCertificate({ roundId: rid, role, seated,
  signatures: seated.map((k) => ({ nodePubkey: k, signature: signSeating({ roundId: rid, role, seated }, (m) => schnorr.sign(m, secretOf(k))) })) });

test('q91 collusion-census 1: the withholder alone hands its late S; the client still takes R, the replacement every honest seat hands', async () => {
  // 2.0 keeps no seating answers between asks (no forgetSeatings)
  const { roster, rid, view, ev, contract } = setup();
  const headerBytes = Buffer.concat(headersOf(view).map((h) => Buffer.from(h)));
  const R = {}, S = {};
  for (const role of ['game', 'settlement']) {
    const drawn = roster.committeeFor(rid, role).drawn.map((e) => e.pubkey);
    assert.equal(drawn.length, 3, 'the fixture draws 3 for 3 seats');
    S[role] = [drawn[0], drawn[1]];   // the first seating (drawn[2]'s PRESENT came after the close); M = drawn[0] withheld its signature
    R[role] = [drawn[1], drawn[2]];   // #1509: S less the withholder M, the next reserve in - what every honest seat certified
  }
  const { seatingReplaces } = await import('../../arena-client/src/committee.js');
  assert.equal(seatingReplaces(R.settlement, S.settlement, roster.committeeFor(rid, 'settlement').drawn.map((e) => e.pubkey)), true, 'R is the #1509 replacement of S');
  const hex = (b) => Buffer.from(b).toString('hex');
  const nodes = ['https://withholder.example', 'https://seat-a.example', 'https://seat-b.example', 'https://seat-c.example'];
  const fetcher = async (url) => {
    const bad = url.startsWith('https://withholder.example');
    const u = new URL(url);
    if (u.pathname === '/headers') return new Response(headerBytes, { status: 200 });
    if (u.pathname === '/census') return new Response(JSON.stringify(ev), { status: 200 });
    const role = u.searchParams.get('role');
    if (u.pathname === '/seating') {
      const seated = bad ? S[role] : R[role];
      return new Response(JSON.stringify({ cert: hex(certOf(rid, role, seated)), index: 0 }), { status: 200 });
    }
    if (u.pathname === '/committee') return new Response(Buffer.concat((bad ? S : R)[role].map((k) => Buffer.from(k))), { status: 200 });
    return new Response('no', { status: 404 });
  };
  const anchorAt = { hash: blockHashOf(headersOf(view)[0]), height: view.firstHeight };
  const got = await clientCommittee(toHex(rid), contract, nodes, { curve: pageCurve, fetcher, anchorAt });
  assert.equal(got.ok, true, got.why);
  let dealt = null, refused = null; try { dealt = settlementSignerNodesFrom(got).signerNodes; } catch (e) { refused = e.message; }
  console.log('  MEASURED q91-1:', JSON.stringify({ settlement: (got.committees.settlement || []).map((k) => toHex(k).slice(0, 8)),
    R: R.settlement.map((k) => toHex(k).slice(0, 8)), S: S.settlement.map((k) => toHex(k).slice(0, 8)), from: got.seating.settlement.from,
    seats: (got.seats || []).map((s) => `${s.node}:${s.agrees}`), dealt: dealt && dealt.map((k) => toHex(k).slice(0, 8)), refused }));
  assert.deepEqual(keys(got.committees.settlement), keys(R.settlement),
    `the client took S [${S.settlement.map((k) => toHex(k).slice(0, 8))}] that only ${got.seating.settlement.from} handed (the withholder in, the reserve out) over R, the replacement the three honest seats hand`);
});
