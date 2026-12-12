// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4632 (audit wf20 c0-outsider-custody-1, run #4535): BYPASS OF #2270 (and #1818) THROUGH `previous`. GET /federation-record (server.js) takes
// ?previous=<up to 14,000 hex> from anyone and hands it to fedRecords.mySignature -> wasFor. wasFor decodes it, and a record whose signatures
// do not verify against the basis census makes the seat call censusAt(r.height) - r.height the stranger's own unsigned word, any height
// below the basis. That is the same chain census derivation (~2,017 blocks walked plus a census_kept row) #2270 put behind the federation
// check, the tip window and the NAMED_CENSUS token bucket in chainReady; wasFor's read has none of them, and it runs before mySignature's
// "this node does not guard that federation" check. Safe behaviour: a stranger's forged `previous` records cost no more chain census reads
// than #2270's bucket allows (here: at most 8 heights for 200 asks).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { federationRecords, guardiansOf } from '../src/federation-records.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const FED = new Uint8Array(32).fill(0x37), NET = new Uint8Array(32).fill(0x10), INVITE = `fed:${toHex(FED)}`;
const inviteFederationId = (inv) => fromHex(String(inv).split(':')[1]);

test('a stranger\'s forged ?previous= records at GET /federation-record do not cost one chain census read per made-up height', async () => {
  const w = { h: 96 };
  const nodes = Array.from({ length: 4 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]), endpoint: `wss://seat-${i}.example` }; });
  const census = { ok: true, entries: nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 50000n,
    advert: { operatorId: `op${i}`, endpoint: n.endpoint, guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } })) };
  const reads = []; let now = 1_000_000;
  // the seat under attack: a seat holding a round whose census names the federation (any seat of the network does), band rules on
  const seat = federationRecords({ round: { pubkey: nodes[1].pubkey, identity: { secret: nodes[1].secret } },
    newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: w.h, networkId: NET } }),
    roster: { censusFor: () => census }, inviteFor: () => INVITE, networkId: NET, bandFrom: 0, nowMs: () => now, chainTip: async () => 102,
    reserveOf: async () => ({ ok: true, reserveSats: 0n }), peerSeats: () => [],
    censusAt: async (h) => { reads.push(h); return census.entries; },
    // the other guardians answer GET /federation-records-at (no records below): askPrevious reaches its threshold
    fetcher: async () => new Response(JSON.stringify({ records: [] })) });
  w.h = 102;
  // the stranger: one forged record per request, each at a different height below the basis, signed by a key of its own
  const stranger = new Uint8Array(32).fill(0x55);
  for (let i = 0; i < 100; i++) {
    const b = buildFederationRecord({ federationId: FED, networkId: NET, invite: INVITE, nominal: 4, guardians: guardiansOf(census, FED), height: i, reserveSats: 0n });
    const hex = toHex(joinSignedRecord(encodeFederationRecord(b), [{ nodePubkey: schnorr.getPublicKey(stranger), signature: schnorr.sign(federationRecordId(b), stranger) }]));
    // what server.js does with GET /federation-record?federation=<fid>&previous=<hex> (no height, no reserve): mySignature(fid, null, null, handed)
    await seat.mySignature(toHex(FED), null, null, { previous: hex, inviteFederationId });
  }
  const distinct = new Set(reads).size;
  console.log(`100 stranger asks with a forged ?previous=: ${reads.length} chain census reads at ${distinct} distinct heights`);
  assert.ok(distinct <= 8, `a stranger's forged previous records made the seat derive the chain's census at ${distinct} made-up heights (#2270 bounds a named height to a burst of 8)`);
});
