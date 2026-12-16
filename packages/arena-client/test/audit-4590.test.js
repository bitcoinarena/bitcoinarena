// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4590 (kanban #4590; was wf20-c0-page-play-1: gap in #4202 / #3343: the #2410 "end the run" rule is still live on the reconnect path).
// A malicious HOME seat answers every batch with its tick count - so the client counts it as holding all of them
// (homeHolds === published.length) - then cuts its own store back to a prefix of the player's own batches and drops the play
// socket. reconnect() -> resume() -> #notBehindPublished reads the short chain as a rewind and #servedBehind ENDS THE RUN
// (endRun VOID, client side only): the client stops publishing to the HONEST peers too, so the committee's transcript stops
// where the seat chose and §15 scores the run as stopped (FAILED at its last receipted mark). #4202 already ruled the same thing
// for a forged batch: "the seat is named on homeFault, nothing it served is taken, nothing rewinds, and the peers carry the run".
// Safe behaviour: the same for a cut chain - the run is not ended, and the honest peer gets every tick recorded after the reconnect.
// (Rig: resume-truncated-2410.test.js's, on the counter core - packages/nextblock is not in this tree.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../../arena-node/src/store.js';
import { serve } from '../../arena-node/src/server.js';
import { Client } from '../src/client.js';
import { decodeInputBatch, batchTicks } from '../../arena-protocol/src/batch.js';
import { entryId as entryIdOf, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { assumeStakeSeen } from '../../arena-node/test/assignment.js';
import { COUNTER, CONFIGS, COUNTER_GAME, COUNTER_GAME_ID } from '../../arena-node/test/cores/counter.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FUNDED = { funded: () => true, randomnessFor: () => ({ hash: b32(0xbe), height: 900005, timeMs: 900n }) };
const [LOW] = CONFIGS;

async function rig() {
  const a = await serve(openStore(':memory:'), { plugins: [COUNTER_GAME], port: 0, ...FUNDED });   // the home seat - malicious
  const b = await serve(openStore(':memory:'), { plugins: [COUNTER_GAME], port: 0, ...FUNDED });   // an honest peer
  const session = ed25519.utils.randomSecretKey();
  const sign = (id) => ed25519.sign(id, session);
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
    nodes: [a.round.pubkey, b.round.pubkey],
  };
  const client = new Client({ base: `http://127.0.0.1:${a.port}`, core: COUNTER.adapter, sign, verify });
  client.deliverTo([`http://127.0.0.1:${b.port}`]);
  const rid = await client.openRound(contract);
  const r = await fetch(`http://127.0.0.1:${b.port}/round`, { method: 'POST', body: encodeRoundContract(contract) });
  assert.ok(r.status === 201 || r.status === 200, `the peer took the round (${r.status}: ${await r.text()})`);
  const entry = {
    roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session),
    stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
  };
  const eid = await client.join(entry);
  assert.deepEqual(eid, entryIdOf(entry));
  for (const n of [a, b]) { assert.ok(n.round.entry(eid), 'both seats hold the entry'); assumeStakeSeen(n.round, entry); }
  await client.connect();
  client.setRound({ roundId: rid, entryId: eid, blockTicks: contract.blockTicks });
  return { a, b, client, rid, eid };
}

let recorded = 0;
async function drive(client, n) {
  for (let i = 0; i < n; i++) client.record([65536, (recorded++ % 4096), 0, 0, 0]);
  for (let i = 0; i < 60; i++) {
    const p = client.drain();
    if (p) { try { await p; } catch { /* measured below */ } }
    if (client.recovering) { try { await client.recovering; } catch { /* named on the client */ } }
    await wait(3);
    if ((!client.hold.length && !client.publishing) || client.ended) break;
  }
}
const ticksAt = (node, rid, eid) => node.round.transcript(rid, eid).ticks;
async function settle(client, node, rid, eid, want) {
  for (let i = 0; i < 100; i++) {
    client.pumpPeers();
    await wait(20);
    if (ticksAt(node, rid, eid).length >= want) return;
  }
}
/** The malicious home seat cuts its own store back to its first `keep` batches - every one of them still the player's. */
function truncate(a, rid, eid, keep) {
  const rows = a.round.db.prepare('SELECT seq, bytes FROM batches WHERE round_id = ? AND entry_id = ? ORDER BY seq').all(rid, eid);
  assert.ok(rows.length > keep, `the seat holds ${rows.length} batches, more than the ${keep} it keeps`);
  const last = rows[keep - 1];
  const through = batchTicks(decodeInputBatch(new Uint8Array(last.bytes))).at(-1);
  a.round.db.prepare('DELETE FROM batches WHERE round_id = ? AND entry_id = ? AND seq > ?').run(rid, eid, last.seq);
  a.round.db.prepare('DELETE FROM ticks WHERE round_id = ? AND entry_id = ? AND tick > ?').run(rid, eid, through);
  return through + 1;
}

test('audit-4590: a home seat that acked every batch, then cut its chain and dropped the socket, does not end the honest run', async () => {
  const { a, b, client, rid, eid } = await rig();
  try {
    await drive(client, 30);
    await drive(client, 30);
    await settle(client, b, rid, eid, 60);
    assert.equal(ticksAt(b, rid, eid).length, 60, 'the honest peer holds the player\'s first 60 ticks');
    assert.ok(client.published.length >= 2, `published ${client.published.length}`);
    assert.equal(client.homeHolds, client.published.length, 'the home seat acked every batch');

    truncate(a, rid, eid, 1);                 // the home seat cuts its store back to the player's first batch ...
    client.sock.close();                      // ... and drops the play socket
    for (let i = 0; i < 200 && client.state !== 'dropped'; i++) await wait(10);
    client.sleep = (ms) => wait(Math.min(ms, 20));
    await Promise.race([client.reconnect(), wait(4000)]);
    console.log('  FACTS:', JSON.stringify({ ended: client.ended, ending: client.ending, why: client.endingReason, state: client.state, nodeFault: !!client.nodeFault, peerTicks: ticksAt(b, rid, eid).length }));

    assert.equal(client.ended, false, `one home seat ended the honest run on the reconnect: ${client.endingReason}`);
    await drive(client, 30);
    await settle(client, b, rid, eid, 90);
    assert.equal(ticksAt(b, rid, eid).length, 90, 'the honest peer holds every tick the player recorded after the reconnect');
  } finally { client.close(); await a.close(); await b.close(); }
});
