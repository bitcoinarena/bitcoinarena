// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 d1 longrun/halt 1: the arbiter freezes a proven halt's height at its first good pass (state.liquidationHalts, #2617/#4487), but a
// halt proof's height is the need-th smallest first_height of the CURRENT census's observers (#3292). Over a liquidation's weeks the
// census changes size (need moves) and any one census seat may re-sign its own observation with another first_height: the seats' proof
// then names another halt height, liquidationFromSeats refuses every later pass ("this arbiter counts from ...") and no claim is ever paid.
// SAFE (kanban #4723): a halt the arbiter froze keeps being settled at its frozen height while a halt proof still stands (same session when frozen names one).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeFederationRecord, joinSignedRecord, federationRecordId, FEDERATION_STATUS, thresholdOf, splitSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { signHaltObservation, signGuardianHaltObservation, encodeHaltObservation, encodeGuardianHaltObservation } from '../../arena-protocol/src/halt-proof.js';
import { liquidationFromSeats, haltProofFromSeats } from '../src/arbiter.js';
import { inviteForGuardians } from '../src/invite.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const FED = new Uint8Array(32).fill(0x39), FID = toHex(FED);
const NET = new Uint8Array(32).fill(0x10);
const INVITE = inviteForGuardians(FED, Array.from({ length: 7 }, (_, i) => ({ peer: i, url: `wss://g${i}.example` })));
const nodes = Array.from({ length: 10 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]) }; });
const guardians = nodes.slice(0, 7);
const row = (n) => ({ peerKey: n.guardianKey, nodePubkey: n.pubkey, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, endpoint: '' });
const body = { federationId: FED, networkId: NET, invite: INVITE, nominal: 7, threshold: thresholdOf(7),
  guardians: guardians.map(row).sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1)), status: FEDERATION_STATUS.OPEN,
  successorId: new Uint8Array(32), gone: [], exposureCapSats: 0n, reserveSats: 0n, height: 600 };
const OPEN = toHex(joinSignedRecord(encodeFederationRecord(body), guardians.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(federationRecordId(body), n.secret) }))));
const record = splitSignedRecord(fromHex(OPEN)).record;

// each seat first saw the stalled session 28 on its own 10-minute pass: first_heights 900..909 (one block apart), re-signed every pass at the tip
const obs = (s, firstHeight, height) => signHaltObservation({ federationId: FED, session: 28, firstHeight, height, answering: [], observer: s.pubkey }, (h) => schnorr.sign(h, s.secret));
const gObs = [0, 1, 2, 3].map((i) => signGuardianHaltObservation({ federationId: FED, session: 28, firstHeight: 900, height: 1100, peersSeen: [0, 1, 2, 3].map((j) => guardians[j].guardianKey), guardian: guardians[i].guardianKey },
  (h) => schnorr.sign(h, guardians[i].secret)));
const asHex = (o) => ({ observation: toHex(encodeHaltObservation(o)), signature: toHex(o.signature) });
const asHexG = (o) => ({ observation: toHex(encodeGuardianHaltObservation(o)), signature: toHex(o.signature) });

async function pass({ observations, census, frozen }) {
  const said = census.map(() => ({ observations: observations.map(asHex), guardianObservations: gObs.map(asHexG) }));
  const check = () => haltProofFromSeats({ said, record, censusSeats: census.map((n) => n.pubkey), abandonBlocks: REGTEST_CLOCKS.abandonBlocks });
  const seen = check();   // every seat lists the proof its own census makes (the same observations, gossiped)
  const rows = census.map(() => ({ federation: FID, haltRecord: null, record: OPEN, haltProof: seen.ok ? { session: 28, id: toHex(seen.proof.id) } : null, spentSet: null }));
  return liquidationFromSeats(FID, rows, { seatCount: census.length, clocks: REGTEST_CLOCKS, verifyHalt: async () => ({ ok: false, why: 'no record' }), verifyHaltProof: check, frozen });
}

test('wf20-d1-1 a halt the arbiter froze stays settled when one more seat joins the census (need 5 -> 6)', async () => {
  const observations = nodes.map((s, i) => obs(s, 900 + i, 1000 + i));
  const first = await pass({ observations, census: nodes.slice(0, 9), frozen: null });
  assert.equal(first.ok, true, first.why);
  const frozen = { height: first.haltHeight };
  const later = await pass({ observations, census: nodes, frozen });   // weeks later: a tenth seat bonded into the census
  console.log('  MEASURED census change:', JSON.stringify({ frozenAt: frozen.height, later: [later.ok, later.haltHeight ?? null, later.why ?? null] }));
  assert.equal(later.ok, true, `the liquidation stalls for good after a census change: ${later.why}`);
  assert.equal(later.haltHeight, frozen.height);
});

test('wf20-d1-1 a halt the arbiter froze stays settled when ONE census seat re-signs its own observation with an earlier first_height', async () => {
  const census = nodes;
  const honest = nodes.map((s, i) => obs(s, 900 + i, 1000 + i));
  const first = await pass({ observations: honest, census, frozen: null });
  assert.equal(first.ok, true, first.why);
  const frozen = { height: first.haltHeight };
  // seat 9 (first_height 909, never among the lowest six) signs its next pass's observation from 800: newest height, so every seat keeps it
  const attacked = [...honest.slice(0, 9), obs(nodes[9], 800, 1020)];
  const later = await pass({ observations: attacked, census, frozen });
  console.log('  MEASURED one seat:', JSON.stringify({ frozenAt: frozen.height, later: [later.ok, later.haltHeight ?? null, later.why ?? null] }));
  assert.equal(later.ok, true, `one seat stalls the liquidation for good: ${later.why}`);
  assert.equal(later.haltHeight, frozen.height);
});

test('kanban #4723 a frozen halt of another session is not carried by a proof that moved (fails closed)', async () => {
  const observations = nodes.map((s, i) => obs(s, 900 + i, 1000 + i));
  const first = await pass({ observations, census: nodes.slice(0, 9), frozen: null });
  assert.equal(first.ok, true, first.why);
  assert.equal(first.haltSession, 28);
  const later = await pass({ observations, census: nodes, frozen: { height: first.haltHeight, session: 27 } });
  assert.equal(later.ok, false);
  assert.match(later.why, /this arbiter counts from/);
  const same = await pass({ observations, census: nodes, frozen: { height: first.haltHeight, session: 28 } });
  assert.equal(same.ok, true, same.why);
  assert.equal(same.haltHeight, first.haltHeight);
});
