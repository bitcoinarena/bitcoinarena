// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// LONG-RUNNING STATE (wf1489 q91-longrun-entry-1): scaffolding as handout-threshold tests.
//
// Measured on the regtest rehearsal: both daemons reached the loser's settle,
// each held the 2 shares of a stake dealt 2-of-2, and stopped at "2 of 5
// shares" - the settle's `open` asked for SHARES_NEEDED = 5. And the door took
// whatever threshold a handout named: `acceptHandout` checks a handout only
// against ITSELF. A player who expected to lose could send a stake no committee
// can open - a refund on the timelock every time, which 13C says a player
// cannot arrange - or one a single signer node opens alone. So the threshold is the
// ROUND'S (`receiptsNeeded(settlementSlots)`: 2 of 2, 5 of 7) and the door
// refuses any other by name. An honest dealer cannot even make the bad ones
// (`dealHandout` refuses), so the bad ones here are crafted, the way a
// cheating player would send them.
// A PAYING ROUND OPENS ONLY ON A SIGNER NODE THAT REACHES A FEDERATION (RULED 2026-09-25): this file's paying-round
// daemons get the lock fixture's port - the test federation, two gateways, zero base fee. Contracts unchanged.
import { lockPort, bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
// THE RUN LENGTH IS THE CORE'S (2026-09-20). This fixture said 9000 and the core has ended a run at 10800
// since c01cc655, so `Round.open` refused the contract and every test here died with "this node holds no such
// round" before a stake was dealt. These suites are the evidence that the round's own threshold is the one
// that signs (§23.4/§23.6), so a stale number was hiding the proof.
import { BLOCK_TICKS as RUN_TICKS } from '../../nextblock/src/rules/gate.js';
import { test } from 'node:test';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';

import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { feldmanGroup } from '../src/curve.js';
import { assumeAssigned } from './assignment.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { dealHandout, encodeHandout } from '../../arena-protocol/src/handout.js';
import { sealShare } from '../../arena-protocol/src/seal.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { HOSTED } from './plugins/hosted.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const rand = (n) => new Uint8Array(randomBytes(n));
const b32 = (n) => new Uint8Array(32).fill(n);
const FUNDED = { funded: () => true };

// ON A CHAIN THAT BONDS THE ROUND'S NODES (RULED 2026-09-25): the daemon under test and keyless strangers, so the claim key
// is claimKeyFor's. Only censusRoot changes in the contract.
async function onChain() {
  const slot = bondedChainSlot(lockPort());
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...FUNDED, stakeLocks: slot.port, chainFor: slot.chainFor,
    randomnessFor: slot.randomnessFor, claimKeyFor: () => new Uint8Array(33).fill(2) });
  node.slot = slot;
  return node;
}

const contractFor = (nodes) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1,
  gameVerifySlots: nodes.length, settlementSlots: nodes.length, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n,
  entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION',
  slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n,
  randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n,
  blockTicks: RUN_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
});

const secretScalar = () => { let p = rand(32); while (scalarFrom32(p) >= FIELD) p = rand(32); return p; };

/** A real dealing of `needed` over `signer nodes`, the way `stakeFor` deals one. */
async function real(signerNodes, rid, needed, preimage = secretScalar(), ephemeralSecret = rand(32)) {
  const d = await dealHandout({
    preimage, signerNodes, roundId: rid, playerPubkey: b32(5),
    ephemeralSecret, ephemeralPubkey: feldmanGroup.pointX(ephemeralSecret),
    coefficients: Array.from({ length: needed - 1 }, () => scalarFrom32(rand(32)) % FIELD),
    needed, curve: feldmanGroup,
  });
  assert.equal(d.ok, true, d.why);
  return { handout: d.handout, preimage, ephemeralSecret };
}

/** THREE-OF-TWO, crafted: a 3-of-3 dealing with the third signer node's share dropped. */
async function threeOfTwo(signerNodes, rid) {
  const { handout } = await real([...signerNodes, schnorr.getPublicKey(rand(32))], rid, 3);
  return { ...handout, shares: handout.shares.slice(0, 2) };
}

/**
 * ONE-OF-TWO, crafted: a degree-0 polynomial. The one commitment is G*a0 off a
 * real dealing, and every signer node is sealed the constant a0 - which is exactly
 * what such a polynomial gives, so each signer node's own Feldman check passes and
 * any one signer node alone holds the preimage.
 */
async function oneOfTwo(signerNodes, rid) {
  const { handout, preimage, ephemeralSecret } = await real(signerNodes, rid, 2);
  const a0 = scalarFrom32(preimage);
  const shares = [];
  for (const s of handout.shares)
    shares.push({ signerNode: s.signerNode, signerNodePubkey: s.signerNodePubkey,
      sealed: await sealShare({ value: a0, signerNode: s.signerNode, signerNodePubkey: s.signerNodePubkey, ephemeralSecret, curve: feldmanGroup }) });
  return { ...handout, needed: 1, commitments: [handout.commitments[0]], shares };
}

import { pruneUnusedRounds, usedMarkerTables } from '../src/transcript-prune.js';

async function door(node, signerNodes, over = {}) {
  const drafted = { ...contractFor(signerNodes), ...over };
  const c = { ...drafted, censusRoot: bondedChainFor(drafted.nodes, drafted, node.slot,
    { endpoints: [`ws://127.0.0.1:${node.port}`] }).censusRoot };
  const rid = roundId(c);
  const r = await fetch(`http://127.0.0.1:${node.port}/round`, { method: 'POST', body: encodeRoundContract(c) });
  assert.ok(r.status < 300, `round stored: ${r.status} ${(await r.text()).slice(0, 120)}`);
  assumeAssigned(node.round, rid, signerNodes);
  const post = async (h) => {
    const p = await fetch(`http://127.0.0.1:${node.port}/handout`, { method: 'POST', body: encodeHandout(h) });
    return { status: p.status, text: (await p.text()).trim() };
  };
  return { rid, post };
}

// LONG-RUNNING STATE (wf1489 q91-longrun-entry-1): the lean prune (transcript-prune.js pruneUnusedRounds, #468/#2859) deletes a round nobody
// used once its end + W + claim window passed - "used" is ANY row with its round_id in a table outside the committee set. POST /handout needs
// no entry, no lock, no sat and no time check on a round that is not head-to-head (this one closed long ago): one free handout from a stranger
// writes a handouts row, and that round with all its committee and seating rows (and the handout) is kept for good. A stranger who posts one
// handout per round the seat holds (GET /rounds lists them) switches the lean prune off - the store grows with every round again.
// SAFE: a loose handout (no entry names it, no lock stands on it) does not keep a round from the unused-round prune.
test('a stranger\'s loose handout does not pin a long-closed round against the unused-round prune', async () => {
  const a = await onChain();
  try {
    const signerNodes = [a.round.pubkey, schnorr.getPublicKey(rand(32))];
    const control = await door(a, signerNodes, { entryCloseMs: 2000n });
    const pinned = await door(a, signerNodes, { entryCloseMs: 2001n });
    const h = (await real(signerNodes, pinned.rid, 2)).handout;
    const got = await pinned.post(h);
    console.log(`  stranger's handout for a round closed at 2001 ms (now ${Date.now()}): ${got.status} ${got.text.slice(0, 60)}`);
    assert.equal(got.status, 201, 'premise: the free handout is taken');
    const db = a.round.db;
    const marks = usedMarkerTables(db).filter((t) => db.prepare(`SELECT 1 FROM ${t} WHERE round_id = ?`).get(Buffer.from(pinned.rid)));
    const r = pruneUnusedRounds({ db, nowMs: Date.now() + 400 * 86400000 });
    const left = (rid) => !!db.prepare('SELECT 1 FROM rounds WHERE round_id = ?').get(Buffer.from(rid));
    console.log(`  a year later: prune deleted ${r.deleted} round(s); control kept=${left(control.rid)}, handout round kept=${left(pinned.rid)} (marked used by: ${marks.join(', ')})`);
    assert.equal(left(control.rid), false, 'premise: the unused control round is pruned');
    assert.equal(left(pinned.rid), false, `one free handout keeps its round forever (marker tables: ${marks.join(', ')})`);
  } finally { await a.close(); }
});
