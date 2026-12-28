// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The made-up network behind the seats: a mined regtest chain (each block takes a try or two), one bond for each seat, and paid
// Rock Paper Scissors rounds whose committees the page can draw by itself. The seats' own code (Round, Roster) makes the census.
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../../src/store.js';
import { Round } from '../../src/round.js';
import { Roster } from '../../src/roster.js';
import { bondSetFor } from '../../src/curve.js';
import { bondFor } from '../../test/curve.js';
import { mine, EASY, publicationOf } from '../../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../../arena-protocol/tools/bond.js';
import { advertId } from '../../../arena-protocol/src/advert.js';
import { REGTEST_GENESIS, blockHashOf } from '../../../arena-protocol/src/chain.js';
import { beaconFromChain } from '../../../arena-protocol/src/beacon.js';
import { advertInTransaction, deriveCensus } from '../../../arena-protocol/src/census.js';
import { parseTransaction } from '../../../arena-protocol/src/tx.js';
import { encodeRoundContract, decodeRoundContract } from '../../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../../arena-protocol/src/test-donation-sets.js';
import { encodeDonationSetBody } from '../../../arena-protocol/src/authority.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord } from '../../../arena-protocol/src/federation-record.js';
import { inviteForGuardians } from '../../src/invite.js';
import { donationSetId } from '../../../arena-protocol/src/donation.js';
import { toHex, fromHex } from '../../../arena-protocol/src/hash.js';
import { GAME as RPS } from '../../../rock-paper-scissors/plugin/rock-paper-scissors-v19.js';
import { GAME as FIRST_RPS } from '../../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { RPS_ROUND_FIELDS_V15 } from '../../../rock-paper-scissors/plugin/rock-paper-scissors-v15.js';

// a game stands only beside every version it came from
const VERSIONS = [FIRST_RPS, RPS];
for (let v = 2; v < 19; v++) VERSIONS.push((await import(`../../../rock-paper-scissors/plugin/rock-paper-scissors-v${v}.js`)).GAME);
const b32 = (n) => new Uint8Array(32).fill(n);
const GUARDIANS = 7, CENSUS = 40, COMMITTEE = 60, TIP = 90, SPACING_S = 60;

const guardianKey = (i) => Uint8Array.from([2, ...b32(0x60 + i)]);

/** The federation's record, open, signed by the seats that are its guardians. */
function federationRecord({ keys, endpoints, census }) {
  const invite = inviteForGuardians(TEST_FEDERATION_ID, endpoints.slice(0, GUARDIANS).map((url, peer) => ({ url, peer })));
  const seats = keys.slice(0, GUARDIANS).map((secret, i) => { const nodePubkey = schnorr.getPublicKey(secret), e = census.entries.find((x) => toHex(x.pubkey) === toHex(nodePubkey));
    return { secret, nodePubkey, guardian: { peerKey: guardianKey(i), nodePubkey, operatorId: `operator ${i}`, bondTxid: e.txid, bondVout: e.vout, endpoint: endpoints[i], bondSats: e.bondSats } }; });
  const record = buildFederationRecord({ federationId: TEST_FEDERATION_ID, networkId: NETWORK_ID_REGTEST, invite, nominal: GUARDIANS, height: CENSUS, guardians: seats.map((x) => x.guardian) });
  const signatures = seats.map((x) => ({ nodePubkey: x.nodePubkey, signature: schnorr.sign(federationRecordId(record), x.secret) }));
  return { invite, id: toHex(TEST_FEDERATION_ID), record: toHex(joinSignedRecord(encodeFederationRecord(record), signatures)) };
}

function genesisHeader() {
  const h = new Uint8Array(80), v = new DataView(h.buffer);
  v.setUint32(0, 1, true);
  h.set(fromHex('3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a'), 36);
  v.setUint32(68, 1296688602, true); v.setUint32(72, EASY, true); v.setUint32(76, 2, true);
  if (toHex(blockHashOf(h)) !== toHex(REGTEST_GENESIS)) throw new Error('that is not regtest\'s genesis header');
  return h;
}

/** Seats `keys` (secrets) at `endpoints`; `rounds` = [{ stakeSats, closesInS }]. */
export function makeWorld({ keys, endpoints, rounds: wanted, now = Date.now() }) {
  const bonds = keys.map((secret, i) => {
    const nodePubkey = schnorr.getPublicKey(secret);
    const advert = { nodePubkey, operatorId: `operator ${i}`, protocolVersions: [40], roles: ['game', 'verify', 'settlement'], hostedGames: [RPS.gameId],
      endpoint: endpoints[i], region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
      bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: i < GUARDIANS ? [{ federationId: TEST_FEDERATION_ID, guardianKey: guardianKey(i) }] : [], timestamp: BigInt(now) };
    return bondTransaction(advert, { previousTxid: b32(0xa0 + i), previousVout: 0, outputKey: bondFor(nodePubkey), signature: schnorr.sign(advertId(advert), secret) });
  });
  const timeS = (h) => Math.floor(now / 1000) - 30 - (TIP - h) * SPACING_S;
  const chain = (contracts = []) => {
    const out = [{ header: genesisHeader(), transactions: [] }];
    for (let h = 1; h <= TIP; h++) {
      const transactions = h === 5 ? bonds : h === 6 ? contracts.map(publicationOf) : [];
      out.push({ header: mine(transactions, out[h - 1].header, EASY, h, timeS), transactions });
    }
    return { blocks: out.slice(1), firstHeight: 1 };   // the seats read from block 1: genesis' own coinbase is not made up here
  };
  const contractOf = ({ stakeSats, closesInS }, censusRoot) => ({
    ...RPS_ROUND_FIELDS_V15, gameId: RPS.gameId, protocolVersion: 40, networkId: NETWORK_ID_REGTEST, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7,
    startTimeMs: BigInt(now - 60000), entryCloseMs: BigInt(now + closesInS * 1000), objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
    slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: CENSUS, censusRoot, committeeTimeMs: BigInt(timeS(COMMITTEE)) * 1000n,
    randomnessRule: 'bitcoin-block-hash', stakeMsat: BigInt(stakeSats) * 1000n, bondMinSats: 50000n, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, rankNumerator: RPS.manifest.rankNumerator, rankDenominator: RPS.manifest.rankDenominator, nodes: [],
  });
  const bare = chain(), raw = new Map(bonds.map((t) => [toHex(parseTransaction(t).txid), t]));
  const blank = decodeRoundContract(encodeRoundContract(contractOf({ stakeSats: 1, closesInS: 600 }, b32(2))));
  const census = deriveCensus(bare, { contract: blank, bond: bondSetFor('regtest'), resolve: (e) => (raw.has(toHex(e.txid)) ? { transaction: raw.get(toHex(e.txid)) } : null) });
  if (!census.ok) throw new Error(`the made-up census does not stand: ${census.why}`);
  const store = new Round(openStore(), () => now, { plugins: VERSIONS });
  const ids = (wanted.length ? wanted : [{ stakeSats: 1, closesInS: 600 }]).map((r) => store.open(contractOf(r, census.root)));
  const view = chain(ids.map((id) => decodeRoundContract(new Uint8Array(store.get(id).contract))));
  const roster = new Roster(store, { chainFor: () => view, randomnessFor: ({ contract }) => {
    const n = beaconFromChain(contract, { headers: view.blocks.map((b) => b.header), firstHeight: view.firstHeight });
    if (!n.ok) throw new Error(`no beacon: ${n.why}`);
    return { hash: n.hash, height: n.height, timeMs: n.timeMs };
  } });
  const rounds = ids.map((rid) => {
    const committee = (role) => { const c = roster.committeeFor(rid, role); if (!c.committee) throw new Error(`no ${role} committee: ${c.why}`); return c.committee.map((e) => e.pubkey); };
    const settlement = committee('settlement'), game = committee('game');
    store.seatDrawFree(rid, settlement);
    const bytes = new Uint8Array(store.get(rid).contract);
    return { id: toHex(rid), bytes, contract: decodeRoundContract(bytes), committees: { settlement, game } };
  });
  const evidence = roster.censusEvidenceFor(ids[0]);
  if (!evidence.ok) throw new Error(`no census evidence: ${evidence.why}`);
  const bondOf = new Map(evidence.entries.map((e) => [toHex(advertInTransaction(fromHex(e.transaction)).nodePubkey), { hex: e.transaction, merkle: e.branch, pos: e.position }]));
  return { games: [RPS], rounds: wanted.length ? rounds : [], evidence, bondOf, headers: Buffer.concat([genesisHeader(), ...view.blocks.map((b) => b.header)]), federation: federationRecord({ keys, endpoints, census }),
    donationSet: Buffer.concat([encodeDonationSetBody(TEST_DONATION_SET_REGTEST), TEST_DONATION_SET_REGTEST.signature]) };
}
