// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4648 (find, never fix): the same gap as -2 in the guardians' own record signing (federation-records.js wasFor/askPrevious,
// kanban #997/#2604): before a guardian seat signs a federation record it asks every fellow guardian's GET /federation-records-at, keeps every
// record string of every row one guardian sends (no row cap), and for each record that decodes with the federation's id below this height but
// does not verify against this basis's census it reads the census AT THAT RECORD'S OWN, UNSIGNED HEIGHT (censusAt, a chain census derivation),
// one height after another. The /federations mirror caps this (#1818/#2339: MIRROR_ROWS_PER_ANSWER rows, MIRROR_CENSUS_PER_ANSWER new heights
// per answer); this read does not. One malicious fellow guardian answers 120 made-up records at 120 heights: every honest guardian reads 120
// censuses before it signs (minutes of bitcoind walks each on a live seat), on every gather.
// Safe behaviour asserted: one fellow guardian's answer costs a bounded number of census reads (the mirror's pass bound).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { federationRecords, guardiansOf, MIRROR_CENSUS_PER_PASS, MIRROR_CENSUS_PER_ANSWER } from '../src/federation-records.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const FED = new Uint8Array(32).fill(0x37), NET = new Uint8Array(32).fill(0x10), INVITE = `fed:${toHex(FED)}`;
const inviteFederationId = (inv) => fromHex(String(inv).split(':')[1]);

async function run(selfSigned) {
  test(`audit-4648${selfSigned ? ' (junk signed by its own made-up guardians)' : ''}: one fellow guardian's /federation-records-at answer neither forces a census read per made-up height nor stops an honest guardian signing (#1818)`, async () => {
  const w = { h: 96, reserve: 0n, evil: false };
  const nodes = Array.from({ length: 4 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]), endpoint: `wss://seat-${i}.example` }; });
  const census = { ok: true, entries: nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 50000n,
    advert: { operatorId: `op${i}`, endpoint: n.endpoint, guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } })) };
  const heights = new Set();
  const censusAt = async (h) => { heights.add(h); return census.entries; };
  // the malicious guardian (seat 3): made-up records, one stranger signature each, at 120 heights below the basis
  const stranger = new Uint8Array(32).fill(0x55);
  // selfSigned: each record lists 4 made-up guardians and carries all their signatures, so it stands against its own guardian list
  const fakes = Array.from({ length: 4 }, (_, i) => { const secret = new Uint8Array(32).fill(0x70 + i); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const fakeCensus = { ok: true, entries: fakes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xc0 + i), vout: 0, bondSats: 50000n,
    advert: { operatorId: `fake${i}`, endpoint: `wss://fake-${i}.example`, guardianOf: [{ federationId: FED, guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x80 + i)]) }] } })) };
  const junk = Array.from({ length: 120 }, (_, k) => {
    const b = buildFederationRecord({ federationId: FED, networkId: NET, invite: INVITE, nominal: 4, guardians: guardiansOf(selfSigned ? fakeCensus : census, FED), height: 2 + k, reserveSats: 0n });
    b.capacityBand = 'CALM';
    const id = federationRecordId(b);
    const sigs = selfSigned ? fakes.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })) : [{ nodePubkey: schnorr.getPublicKey(stranger), signature: schnorr.sign(id, stranger) }];
    return { federation: toHex(FED), record: toHex(joinSignedRecord(encodeFederationRecord(b), sigs)) };
  });
  const seats = nodes.map((n, i) => federationRecords({ round: { pubkey: n.pubkey, identity: { secret: n.secret } }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: w.h, networkId: NET } }),
    roster: { censusFor: () => census }, inviteFor: () => INVITE, networkId: NET, bandFrom: 0, censusAt, reserveOf: async () => ({ ok: true, reserveSats: w.reserve }),
    successorOf: () => null, successionReasonOf: () => null, peerSeats: () => [], fetcher: async (url) => {
      const k = nodes.findIndex((m) => url.startsWith(m.endpoint.replace('wss:', 'https:')));
      const j = seats[k];
      if (url.includes('/federation-records-at')) {
        if (w.evil && k === 3) return new Response(JSON.stringify({ records: junk }));
        const u = new URL(url), r = j.recordAt(toHex(FED), Number(u.searchParams.get('height'))); return new Response(JSON.stringify({ records: r ? [{ federation: toHex(FED), record: r.__hex }] : [] }));
      }
      if (url.endsWith('/federations')) return new Response(JSON.stringify({ federations: [] }));
      const u = new URL(url);
      const player = u.searchParams.get('player') === null ? null : BigInt(u.searchParams.get('player'));
      const body = await j.mySignature(u.searchParams.get('federation'), Number(u.searchParams.get('height')), u.searchParams.get('reserve'), { previous: u.searchParams.get('previous'), inviteFederationId, player });
      return new Response(JSON.stringify(body), { status: body.ok ? 200 : 404 });
    } }));
  w.h = 96; w.reserve = 75000n;
  const first = await seats[0].gather(FED, inviteFederationId);
  assert.equal(first.ok, true, `control: the honest first record (${first.why})`);
  heights.clear();
  w.evil = true; w.h = 102; w.reserve = 65000n;
  const r = await seats[0].gather(FED, inviteFederationId);
  console.log('  FACTS wf20-d0-3:', JSON.stringify({ junkRows: junk.length, censusReadsAtDistinctHeights: heights.size, gatherOk: r.ok, why: r.why || null }));
  assert.equal(r.ok, true, `one fellow guardian's made-up records kept the honest guardians from signing (${r.why})`);
  assert.ok(heights.size <= (selfSigned ? MIRROR_CENSUS_PER_ANSWER : 0), `census read at ${heights.size} heights`);
  assert.ok(heights.size <= MIRROR_CENSUS_PER_PASS, `one fellow guardian's ${junk.length} made-up records made the honest guardians read the census at ${heights.size} heights `
    + `before signing (the /federations mirror allows ${MIRROR_CENSUS_PER_PASS} a pass, #1818)`);
});
}
run(false);
run(true);
