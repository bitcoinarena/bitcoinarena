// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4664 (audit wf20 c1 outsider/census 3) (P5, gap in #2699/#3050 for the heartbeat door): POST /heartbeats (server.js, `heartbeat.takeHeartbeats(new
// Uint8Array(await read(req)))`) takes a body of any number of 132-byte HEARTBEATs up to the 8 MiB default cap (~63,500), and
// takeHeartbeat runs a full BIP-340 verify for each one naming a public round with an open heartbeat slot - before it asks whether this
// node is on that slot's committee or the named node in the census. There is no count cap (POST /presents has MAX_PRESENTS_PER_BATCH) and
// no early stop after bad signatures (#2699's BAD_VERIFIES_PER_BATCH). A stranger with no bond only needs a public round id: every
// 22+ round has an open slot in the minutes before its seating closes, so one POST holds the seat's thread for about a minute.
// SAFE: one stranger's body of junk HEARTBEATs costs at most a handful of signature checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { heartbeatAgent } from '../src/heartbeat-agent.js';
import { signHeartbeat, HEARTBEAT_BYTES, hasHeartbeats, heartbeatCloseMs } from '../../arena-protocol/src/heartbeat.js';
import { encodeRoundContract, decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
const b32 = (n) => new Uint8Array(32).fill(n);
// a 2.0 round as presence-family-3970.test.js builds one
const contractAt = (START, nodes) => ({
  protocolVersion: 40, networkId: NETWORK_ID_REGTEST, configHash: b32(0x31), censusConfirmations: 6, gameVerifySlots: 3, settlementSlots: 3,
  gameId: b32(0x9a), simCoreHash: b32(0x32), startTimeMs: START, entryCloseMs: START + 140000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: START - 60500n,
  randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 30, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes, creatorPubkey: b32(5),
});

test('POST /heartbeats: a stranger\'s junk HEARTBEATs for a public round cost at most 8 signature checks', async () => {
  const me = { secret: new Uint8Array(32).fill(1) }; me.pubkey = schnorr.getPublicKey(me.secret);
  const start = BigInt(Date.UTC(2026, 10, 30, 9, 15));
  const c = decodeRoundContract(encodeRoundContract(contractAt(start, [me.pubkey])));
  assert.ok(hasHeartbeats(c), 'the fixture round has heartbeat slots');
  const rid = roundIdOf(c);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, encodeRoundContract(c));
  const now = heartbeatCloseMs(c, 0) - 30000n;           // slot 0 open: its last minute
  let verifies = 0;
  const verify = (s, m, k) => { verifies++; try { return schnorr.verify(s, m, k); } catch { return false; } };
  const roster = { heartbeatCommitteeFor: () => ({ ok: false, why: 'no census in this test' }), committeeFor: () => ({ ok: false, why: 'none' }) };
  const hb = heartbeatAgent({ round: { db, pubkey: me.pubkey }, roster, sign: (d) => schnorr.sign(d, me.secret), verify, fetcher: async () => new Response('', { status: 404 }), nowMs: () => Number(now) });
  await hb.tick();                                         // indexes the held round, as the seat's timer does
  // the stranger's body: 8,192 HEARTBEATs (1 MiB) under one valid curve key, random signatures - the door's 8 MiB cap allows ~63,500
  const attacker = schnorr.getPublicKey(new Uint8Array(32).fill(42));
  const N = 8192;
  const body = new Uint8Array(N * HEARTBEAT_BYTES);
  for (let i = 0; i < N; i++) body.set(signHeartbeat({ roundId: rid, slot: 0, nodePubkey: attacker }, () => randomBytes(64)), i * HEARTBEAT_BYTES);
  verifies = 0;
  const t0 = performance.now();
  const r = hb.takeHeartbeats(body);
  const ms = performance.now() - t0;
  console.log(`one POST /heartbeats of ${N} junk HEARTBEATs (${body.length} bytes): ${verifies} BIP-340 verifies, ${ms.toFixed(0)} ms of the seat thread; answer ok=${r.ok} taken=${r.taken}; at the 8 MiB cap: ~${Math.floor(8 * 1048576 / HEARTBEAT_BYTES)} verifies, ~${(ms / N * Math.floor(8 * 1048576 / HEARTBEAT_BYTES) / 1000).toFixed(0)} s`);
  assert.equal(r.taken || 0, 0);
  assert.ok(verifies <= 8, `a stranger's junk body cost ${verifies} signature checks (${ms.toFixed(0)} ms)`);
});

test('POST /heartbeats: junk HEARTBEATs naming a census node, at a member, stop after 8 bad signatures; an honest batch is still taken', async () => {
  const me = { secret: new Uint8Array(32).fill(1) }; me.pubkey = schnorr.getPublicKey(me.secret);
  const honest = { secret: new Uint8Array(32).fill(7) }; honest.pubkey = schnorr.getPublicKey(honest.secret);
  const start = BigInt(Date.UTC(2026, 10, 30, 9, 15));
  const c = decodeRoundContract(encodeRoundContract(contractAt(start, [me.pubkey])));
  const rid = roundIdOf(c);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, encodeRoundContract(c));
  const now = heartbeatCloseMs(c, 0) - 30000n;
  let verifies = 0;
  const verify = (s, m, k) => { verifies++; try { return schnorr.verify(s, m, k); } catch { return false; } };
  const hex = (b) => Buffer.from(b).toString('hex');
  const committee = { ok: true, committee: [{ pubkey: me.pubkey }], census: [hex(me.pubkey), hex(honest.pubkey)], leftOut: [] };
  const roster = { heartbeatCommitteeFor: () => committee, committeeFor: () => ({ ok: false, why: 'none' }) };
  const hb = heartbeatAgent({ round: { db, pubkey: me.pubkey }, roster, sign: (d) => schnorr.sign(d, me.secret), verify, fetcher: async () => new Response('', { status: 404 }), nowMs: () => Number(now) });
  await hb.tick();
  const N = 1000;
  const body = new Uint8Array(N * HEARTBEAT_BYTES);
  for (let i = 0; i < N; i++) body.set(signHeartbeat({ roundId: rid, slot: 0, nodePubkey: honest.pubkey }, () => randomBytes(64)), i * HEARTBEAT_BYTES);
  verifies = 0;
  const r = hb.takeHeartbeats(body);
  assert.equal(r.taken || 0, 0);
  assert.ok(verifies <= 8, `a junk body naming a census node cost ${verifies} signature checks`);
  // the honest node's own HEARTBEAT is still kept
  const good = signHeartbeat({ roundId: rid, slot: 0, nodePubkey: honest.pubkey }, (d) => schnorr.sign(d, honest.secret));
  const g = hb.takeHeartbeats(good);
  assert.equal(g.ok, true); assert.equal(g.taken, 1);
  // a body far larger than any seat's own beats is refused unread
  verifies = 0;
  const huge = hb.takeHeartbeats(new Uint8Array(8192 * HEARTBEAT_BYTES));
  assert.equal(huge.ok, false); assert.equal(verifies, 0);
});
