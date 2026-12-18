// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4436 (ruling #4435 (c), ruled on #4436 2026-12-18): the game relay's standing comes only from season accounts signed by the threshold of
// their round's committee, derived by the relay itself. One modified listed seat serving accounts nobody signed, or signed by the wrong keys,
// gives none of its invented keys standing (#4294: 400 keys x 500 events filled the relay's 200,000).
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { readStanding } from '../src/relay-standing.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Roster } from '../src/roster.js';
import { bondSetFor } from '../src/curve.js';
import { chainOf, FIRST_TIME, SPACING, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { signSeasonAccount, seasonRoundsFromJson } from '../../arena-protocol/src/season.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { HOSTED } from './plugins/hosted.js';
import { keyFor, bondFor } from './curve.js';

// ---- one real round on a regtest chain, as client-committee.test.js builds it: six bonded nodes, a settlement committee of 3 (2 of 3) ----
const b32 = (n) => new Uint8Array(32).fill(n);
const HEIGHT = 900000, FROM = HEIGHT - 20, TIP = HEIGHT + 10;
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const AFTER_COMMITTEE = Number(BigInt(FIRST_TIME + 20 * SPACING) * 1000n);
const contractFor = (over = {}) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
  gameVerifySlots: 3, settlementSlots: 3, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: COMMITTEE_TIME + 60500n, entryCloseMs: COMMITTEE_TIME + 200000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot: b32(2),
  committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)], ...over,
});
const ROLES = [['game', 'verify', 'settlement'], ['game', 'settlement'], ['settlement'], ['game', 'verify'], ['game', 'verify', 'settlement'], ['settlement', 'game']];
const bondOf = (n, roles) => bondTransaction({
  nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [1], roles, hostedGames: [NEXTBLOCK_GAME_ID],
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
}, { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)) });
const BONDS = ROLES.map((r, i) => bondOf(i + 1, r));
const chainWith = (contract) => chainOf(Array.from({ length: TIP - FROM + 1 }, (_, i) => ({ transactions: i === 0 ? BONDS : i === 1 && contract ? [publicationOf(contract)] : [] })), FROM);

function realRound() {
  const contract = decodeRoundContract(encodeRoundContract(contractFor()));
  const view = chainWith(null), byTxid = new Map();
  for (const block of view.blocks) for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const census = deriveCensus(view, { contract, bond: bondSetFor('regtest'), resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(census.ok, true, census.why);
  const round = new Round(openStore(), () => AFTER_COMMITTEE, { plugins: HOSTED });
  const rid = round.open(contractFor({ censusRoot: census.root }));
  const opened = decodeRoundContract(new Uint8Array(round.get(rid).contract));
  const roster = new Roster(round, { chainFor: () => chainWith(opened), randomnessFor: () => {
    const b = beaconFromChain(opened, { headers: chainWith(opened).blocks.map((x) => x.header), firstHeight: FROM });
    return { hash: b.hash, height: b.height, timeMs: b.timeMs };
  } });
  const drawn = roster.committeeFor(rid, 'settlement');
  assert.equal(drawn.ok, true, drawn.why);
  const evidence = roster.censusEvidenceFor(rid);
  assert.equal(evidence.ok, true, evidence.why);
  return { rid: toHex(rid), contract: opened, contractHex: toHex(new Uint8Array(round.get(rid).contract)), evidence,
    headers: Buffer.concat(chainWith(opened).blocks.map((x) => Buffer.from(x.header))), drawn: (drawn.drawn || drawn.committee).map((e) => toHex(e.pubkey || e)) };
}
const R = realRound();
const secretOf = (pub) => { for (let n = 1; n < 256; n++) if (toHex(keyFor(n)) === pub) return b32(n); throw new Error('no fixture secret'); };

// ---- season accounts as GET /season-rounds serves them ----
const hex2 = (n) => n.toString(16).padStart(64, '0');
const entry = (player, roundKey) => ({ player, roundKey, name: null, stakeMsat: '100000', payoutMsat: '190000', outcome: 'WON', score: 3 });
/** An account of the real round naming `players`, signed by `signers` (fixture key numbers or pubkeys hex), each with its own key unless `forge`. */
const accountOf = (players, signers, { forge = false } = {}) => {
  const raw = { roundId: R.rid, gameId: toHex(R.contract.gameId), startMs: String(R.contract.startTimeMs), void: false,
    entries: players.map((p) => entry(p, `e${p.slice(1)}`)), contract: R.contractHex };
  const read = seasonRoundsFromJson([raw])[0];
  const sigs = signers.map((s) => {
    const pub = typeof s === 'number' ? toHex(keyFor(s)) : s;
    return forge ? { node: pub, sig: toHex(schnorr.sign(new Uint8Array(32).fill(7), b32(0x42))) } : signSeasonAccount(read, pub, (d) => schnorr.sign(d, typeof s === 'number' ? b32(s) : secretOf(pub)));
  });
  return { ...raw, sigs };
};
const OUTSIDERS = [0x41, 0x42, 0x43];   // keys of no bond in the census: no committee of this chain can draw them
const FAKE = Array.from({ length: 400 }, (_, i) => hex2(0x5000 + i));
// the bad seat's invented accounts: 200 unsigned rounds it made up, 100 accounts of the real round signed by outsiders, 100 "signed" by the
// real committee's keys with signatures that are not theirs
const INVENTED = [
  ...FAKE.slice(0, 200).map((k, i) => ({ roundId: hex2(0x9000 + i), gameId: toHex(NEXTBLOCK_GAME_ID), startMs: String(R.contract.startTimeMs), void: false, entries: [entry(k, hex2(0x7000 + i))] })),
  ...FAKE.slice(200, 300).map((k) => accountOf([k], OUTSIDERS)),
  ...FAKE.slice(300).map((k) => accountOf([k], R.drawn, { forge: true })),
];

/** The listed seats' doors: each serves the chain and the census honestly, and the season accounts `served` names for it. */
const doors = (served) => async (url) => {
  const u = String(url), base = u.slice(0, u.indexOf('/', 8)), path = u.slice(base.length);
  if (path === '/headers') return new Response(R.headers, { status: 200 });
  if (path.startsWith('/census?')) return new Response(JSON.stringify(R.evidence), { status: 200 });
  if (path.startsWith('/season-rounds?')) return new Response(JSON.stringify({ rounds: served[base] || [], next: null }), { status: 200 });
  return new Response('no seating certificate for that round', { status: 404 });
};

test('kanban #4436: 400 invented keys with unsigned or wrongly signed accounts get no relay standing', async () => {
  const seats = ['https://seat-a.example', 'https://seat-b.example', 'https://seat-bad.example'];
  const got = await readStanding(seats, ['nextblock'], doors({ 'https://seat-bad.example': INVENTED }));
  const fake = FAKE.filter((k) => got.has(k)).length;
  assert.equal(fake, 0, `${fake} of ${FAKE.length} keys named only in accounts no committee threshold signed have relay standing (no PoW, never evicted)`);
});
