// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4787 (audit wf20 c1 longrun/custody 3, P5, long-running memory): PUT /slash/<id> with an ABANDONED (or theft / halt) proof is public. takeAbandonedProof
// reads the census at the record's own height and then judges the record with keysFor(<the proof's federation id>) BEFORE any signature is
// checked. For a federation id the seat has never seen, keysFor asks fedGuardianKeysOf, whose `kept` map (federation-endpoints.js
// createGuardianKeysOf) stores a miss under that id, and the trusted fetch (trusted-guardian-keys.js) stores a cache entry under it too
// (with its own book and failed Maps). Neither map is ever pruned or bounded. A stranger who sends proofs naming a fresh made-up
// federation id each time grows both maps by one entry per request, for as long as the seat runs - days of uptime, then out of memory.
// SAFE: a seat does not keep per-federation state for every made-up federation id a stranger's proof names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { randomBytes } from 'node:crypto';
import { federationRecords } from '../src/federation-records.js';
import { createGuardianKeysOf } from '../src/federation-endpoints.js';
import { createTrustedGuardianKeys } from '../../arena-protocol/src/trusted-guardian-keys.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord, GONE } from '../../arena-protocol/src/federation-record.js';
import { encodeAbandonedProof, abandonedProofId } from '../../arena-protocol/src/abandoned-slash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const FED = new Uint8Array(32).fill(0x37), INVITE = `fed:${toHex(FED)}`, inviteFederationId = (inv) => fromHex(String(inv).split(':')[1]);
const nodes = Array.from({ length: 4 }, (_, i) => { const secret = new Uint8Array(32).fill(0x20 + i); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]) }; });
const advertOf = (n, i) => ({ nodePubkey: n.pubkey, operatorId: `op${i}`, bondScriptTemplateVersion: 2, bondMaturityHeight: 250, endpoint: `wss://seat-${i}.example`, guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] });
const census = nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 100000n, height: 120, advert: advertOf(n, i) }));
const SPEND = new Uint8Array(32).fill(0xcd);
function recordOf(federationId) {
  const guardians = nodes.map((n, i) => ({ nodePubkey: n.pubkey, peerKey: n.guardianKey, operatorId: `op${i}`, bondTxid: new Uint8Array(32).fill(0xa0 + i), bondVout: 0, bondSats: 100000n, endpoint: `wss://g${i}.example` }));
  const record = buildFederationRecord({ federationId, networkId: NETWORK_ID_REGTEST, invite: `fed:${toHex(federationId)}`, nominal: 4, guardians, gone: [{ peerKey: nodes[3].guardianKey, sinceHeight: 300, kind: GONE.ABANDONED, proofRef: SPEND }], height: 306, reserveSats: 0n });
  const id = federationRecordId(record);
  return joinSignedRecord(encodeFederationRecord(record), nodes.slice(0, 1).map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })));
}

test('kanban #4787: 3000 abandonment proofs naming made-up federation ids leave no per-federation state behind', { timeout: 240000 }, async () => {
  let asked = 0;
  const trusted = createTrustedGuardianKeys({ fetcher: async () => { asked++; throw new Error('nobody'); } });
  const guardianKeysOf = createGuardianKeysOf({ dirs: () => [], trusted, inviteOf: () => null, joinedPort: async () => null });
  const n = nodes[0];
  const s = federationRecords({ round: { pubkey: n.pubkey, identity: { secret: n.secret }, db: { prepare: () => ({ all: () => [], get: () => ({ m: 0 }) }) } }, roster: { censusFor: () => ({ ok: false, why: 'none' }) },
    inviteFor: () => null, networkId: NETWORK_ID_REGTEST, censusAt: async () => census, chainTip: async () => 340, bondsAt: async () => census,
    store: { load: () => [], save: () => {} }, guardianKeysOf });
  await s.restore(inviteFederationId);
  const N = 3000, fids = [];
  const statuses = new Map();
  for (let i = 0; i < N; i++) {
    const fid = new Uint8Array(randomBytes(32)); fids.push(toHex(fid));
    const bytes = encodeAbandonedProof({ federationId: fid, nodePubkey: nodes[3].pubkey, proofRef: SPEND, txid: new Uint8Array(32).fill(0xb3), vout: 1, record: recordOf(fid) });
    const r = await s.takeAbandonedProof(toHex(abandonedProofId(bytes)), bytes, inviteFederationId);
    statuses.set(r.status, (statuses.get(r.status) || 0) + 1);
  }
  const kept = fids.filter((f) => trusted.result(f) !== null).length;
  console.log(`  ${N} proofs (statuses ${JSON.stringify(Object.fromEntries(statuses))}), ${kept} made-up federation ids still hold a trusted-keys cache entry (and a guardianKeysOf miss); fetches asked: ${asked}`);
  assert.ok(kept <= 1024, `${kept} of ${N} stranger-made federation ids are kept in the seat's key caches, with no bound`);
  assert.ok(typeof guardianKeysOf.size === 'function' && guardianKeysOf.size() <= 1024, `guardianKeysOf keeps ${guardianKeysOf.size ? guardianKeysOf.size() : '?'} misses, with no bound`);
});

test('kanban #4787: a bounded cache still keeps the keys a seat agreed, and a made-up flood does not push them out', async () => {
  const keyHex = (i) => '02' + String(i).padStart(2, '0').repeat(32);
  const good = 'ab'.repeat(32);
  const trusted = { of: async (fid) => (fid === good ? [keyHex(1), keyHex(2), keyHex(3)] : null) };
  const guardianKeysOf = createGuardianKeysOf({ dirs: () => [], trusted, inviteOf: () => null, joinedPort: async () => null });
  assert.equal((await guardianKeysOf(good)).length, 3);
  for (let i = 0; i < 3000; i++) assert.equal(await guardianKeysOf(toHex(new Uint8Array(randomBytes(32)))), null);
  assert.ok(guardianKeysOf.size() <= 1024);
  assert.equal(guardianKeysOf.from(good), 'trusted fetch');
});
