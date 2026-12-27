// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ENTRY'S FIRST SEAT IS A SEATED ONE (kanban #5956, play test 2026-12-19 21:45-21:57Z, Next Block round 328a70e5, 100 sat):
// 9 seats drawn, 7 seated. The page's hosted join proved the first committee bond it found - a drawn seat the seating left out
// (contract.nodes is the drawn committee, so the advert check passed) - and that seat became Client.base. The handout went to the
// seated seven; the entry went to the unseated seat alone, which refused it 16 times ("that entry names shares this node has not
// accepted: publish the handout first"), and the join ended with no seated seat holding the entry: "Could not start", stake returned.
// Now Client.at takes the seated keys and proves a seated seat's bond as the home seat, and a home seat known to be unseated is
// asked once: the entry goes to the other seats (entry-elsewhere.js, kanban #7028).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Client } from '../src/client.js';
import { roundId, entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { hash256, parseTransaction } from '../../arena-protocol/src/tx.js';
import { blockHashOf, BITCOIN_MAINNET_GENESIS_HEADER } from '../../arena-protocol/src/chain.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { bondTransaction, blockOf } from '../../arena-protocol/tools/bond.js';
import { COUNTER, CONFIGS, COUNTER_GAME_ID } from '../../arena-node/test/cores/counter.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const session = ed25519.utils.randomSecretKey();
const sign = (id) => ed25519.sign(id, session);
const [LOW] = CONFIGS;

// two seats of one drawn committee: UNSEATED (drawn, left out by the seating - 2fca1090 in the measured round) and SEATED
const unseated = ed25519.utils.randomSecretKey(), unseatedPk = schnorr.getPublicKey(unseated);
const seated = ed25519.utils.randomSecretKey(), seatedPk = schnorr.getPublicKey(seated);
const UNSEATED_AT = 'ws://127.0.0.1:9101', SEATED_AT = 'ws://127.0.0.1:9102';

const contract = {
  networkId: NETWORK_ID_REGTEST, configHash: LOW.hash, censusConfirmations: 6,
  gameVerifySlots: 2, settlementSlots: 2, gameId: COUNTER_GAME_ID, simCoreHash: fromHex(COUNTER.hash),
  committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  startTimeMs: 500n + MIN_ENTRY_WINDOW_MS, entryCloseMs: 200000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: LOW.config.ticks,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [unseatedPk, seatedPk],   // the DRAWN committee: both
};

const advertFor = (endpoint, nodePubkey) => ({
  nodePubkey, operatorId: 'somebody', protocolVersions: [1],
  hostedGames: [COUNTER_GAME_ID], roles: ['game', 'verify'], endpoint, region: 'eu-west', capacityClass: 2,
  softwareHash: b32(3), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1,
  payoutPubkey: b32(4), guardianOf: [], timestamp: 1788700000000n,
});
const bondFor = (a, secret) => bondTransaction(a, { signature: schnorr.sign(advertId(a), secret) });
const tagged = (tag, get) => { const f = (...a) => get(...a); f.tag = tag; return f; };

// both bonds in one block mined on the real genesis: the unseated seat's first, as the measured round's first proven bond was
function discovery() {
  const txU = bondFor(advertFor(UNSEATED_AT, unseatedPk), unseated);
  const txS = bondFor(advertFor(SEATED_AT, seatedPk), seated);
  const idU = parseTransaction(txU).txid, idS = parseTransaction(txS).txid;
  const { header } = blockOf(hash256, [idU, idS], { previous: blockHashOf(BITCOIN_MAINNET_GENESIS_HEADER) });
  const chain = [BITCOIN_MAINNET_GENESIS_HEADER, header];
  return {
    headers: [tagged('one.example', () => chain), tagged('two.example', () => chain)],
    bonds: [
      tagged('unseated.example', () => ({ transaction: txU, branch: [idS], position: 0 })),
      tagged('seated.example', () => ({ transaction: txS, branch: [idU], position: 1 })),
    ],
  };
}

test('#5956: a drawn seat the seating left out is not the home seat when a seated seat\'s bond proves', async () => {
  const client = await Client.at({ ...discovery(), seated: [seatedPk] }, { core: COUNTER.adapter, sign, verify, contract, roundIdGiven: roundId(contract) });
  assert.equal(client.base, SEATED_AT.replace(/^ws/, 'http'), 'the entry\'s first seat is the unseated drawn seat - it holds no handout and refuses the entry');
  assert.equal(client.homeSeated, true);
});

test('#5956: without seated keys the first proven bond stays the home seat, as before', async () => {
  const client = await Client.at(discovery(), { core: COUNTER.adapter, sign, verify, contract, roundIdGiven: roundId(contract) });
  assert.equal(client.base, UNSEATED_AT.replace(/^ws/, 'http'));
  assert.equal(client.homeSeated, null);
});

// THE JOIN: a paid entry (its shares named) and a home seat answering as the measured unseated seat did
const paidEntry = () => ({
  roundId: roundId(contract), playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session),
  stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
  joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: b32(0x33), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
  stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
});
const HOME = 'http://127.0.0.1:9101', PEER = 'http://127.0.0.1:9102';
const HANDOUT_FIRST = 'error that entry names shares this node has not accepted: publish the handout first, and it is refused if it is not one polynomial';

async function withSeats(entry, fn) {
  const real = globalThis.fetch;
  const posted = { [HOME]: 0, [PEER]: 0 };
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    for (const base of [HOME, PEER]) {
      if (u === `${base}/entry` && opts.method === 'POST') {
        posted[base]++;
        return base === HOME ? new Response(HANDOUT_FIRST, { status: 400 }) : new Response(entryIdOf(entry), { status: 201 });
      }
    }
    return new Response('no such door', { status: 404 });
  };
  try { return await fn(posted); } finally { globalThis.fetch = real; }
}

test('#5956: an unseated home seat\'s "publish the handout first" does not end a paid join - the seated peer takes the entry', async () => {
  const entry = paidEntry();
  await withSeats(entry, async (posted) => {
    const client = new Client({ base: HOME, core: COUNTER.adapter, sign, verify });
    client.homeSeated = false;   // what Client.at says when none of the proven bonds is a seated seat's
    client.deliverTo([PEER]);
    const eid = await client.join(entry);
    assert.deepEqual(eid, entryIdOf(entry));
    assert.equal(posted[PEER], 1, 'the seated peer got the entry');
    assert.equal(posted[HOME], 1, 'the unseated home seat is asked once, not 16 times');
  });
});

test('#5956, #7028: a home seat not known to be unseated is asked until it is ready, and the entry stands at the peer that took it', async () => {
  const entry = paidEntry();
  await withSeats(entry, async (posted) => {
    const client = new Client({ base: HOME, core: COUNTER.adapter, sign, verify });
    client.deliverTo([PEER]);
    assert.deepEqual(await client.join(entry), entryIdOf(entry));
    assert.equal(posted[PEER], 1);
    assert.ok(posted[HOME] > 1, 'the home seat was asked again');
  });
});
