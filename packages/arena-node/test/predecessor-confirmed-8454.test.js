// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8454: a predecessor's reserve cuts the successor's exposure cap only when f + 1 of the successor's own guardians signed its record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { federationRecords } from '../src/federation-records.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodeFederationRecord, federationRecordId, joinSignedRecord } from '../../arena-protocol/src/federation-record.js';

const FED = new Uint8Array(32).fill(0x37), X = new Uint8Array(32).fill(0x99);
const NET = new Uint8Array(32).fill(0x10);
const inviteFederationId = (inv) => fromHex(String(inv).split(':')[1]);
const cmp = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** `others`: records naming F their successor, served in this order: { fid, reserve, f: [which of F's seven signed], out: how many others signed, nominal, lists } */
const keyOf = (fid, i) => Uint8Array.from([2, ...new Uint8Array(32).fill(fid[0] ^ (i + 1))]);
async function run(others = []) {
  const nodes = Array.from({ length: 7 }, (_, i) => ({ secret: new Uint8Array(32).fill(i + 1) }));
  for (const [i, n] of nodes.entries()) { n.pubkey = schnorr.getPublicKey(n.secret); n.guardianKey = Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]); n.endpoint = `wss://seat-${i}.example`; }
  const entry = (pubkey, i, endpoint, guardianOf) => ({ pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 50000n,
    advert: { operatorId: `op${i}`, endpoint, guardianEndpoint: `wss://g${i}.example`, guardianOf } });
  const honest = nodes.map((n, i) => entry(n.pubkey, i, n.endpoint, [{ federationId: FED, guardianKey: n.guardianKey }]));
  // three bonded nodes that guard nothing of F; a signer of another federation's record names that federation in its own advertisement
  const outs = [0x55, 0x56, 0x57].map((x, i) => { const secret = new Uint8Array(32).fill(x); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `wss://stranger-${i}.example` }; });
  const strangers = outs.map((o, i) => entry(o.pubkey, 20 + i, o.endpoint, []));
  for (const o of others) {
    for (const i of o.f || []) honest[i].advert.guardianOf.push({ federationId: o.fid, guardianKey: keyOf(o.fid, i) });
    for (let i = 0; i < (o.out || 0); i++) strangers[i].advert.guardianOf.push({ federationId: o.fid, guardianKey: keyOf(o.fid, 10 + i) });
  }
  const census = { ok: true, entries: [...honest, ...strangers] };
  let seats, evil = [];
  const make = (pubkey, secret) => federationRecords({
    round: { pubkey, identity: { secret } }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: 156036, networkId: NET } }),
    roster: { censusFor: () => census }, inviteFor: (f) => (f === toHex(FED) ? `fed:${toHex(FED)}` : null), networkId: NET,
    fetcher: async (url) => {
      const u = new URL(url);
      if (url.startsWith('https://stranger-'))
        return new Response(JSON.stringify(u.pathname === '/federations' && evil.length ? { federations: evil } : {}), { status: evil.length ? 200 : 404 });
      const j = seats[nodes.findIndex((m) => url.startsWith(m.endpoint.replace('wss:', 'https:')))];
      if (!j) return new Response('{}', { status: 404 });
      if (u.pathname === '/federations') return new Response(JSON.stringify({ federations: [...evil, ...j.served()] }), { status: 200 });
      const body = await j.mySignature(u.searchParams.get('federation'), null, u.searchParams.get('reserve'), {});
      return new Response(JSON.stringify(body), { status: body.ok ? 200 : 404 });
    },
  });
  seats = nodes.map((n) => make(n.pubkey, n.secret));

  for (const o of others) {
    // the record lists all of F's guardians and the others that sign; only `f` and `out` sign it
    const all = [...nodes.map((n, i) => ({ n, peerKey: keyOf(o.fid, i), signs: (o.f || []).includes(i) })), ...outs.slice(0, o.out || 0).map((n, i) => ({ n, peerKey: keyOf(o.fid, 10 + i), signs: true }))];
    const list = all.filter((x) => x.signs || !o.onlySigners).map((x, i) => ({ peerKey: x.peerKey, nodePubkey: x.n.pubkey, operatorId: `x${i}`, bondTxid: new Uint8Array(32), bondVout: 0, endpoint: '' })).sort((a, b) => cmp(a.nodePubkey, b.nodePubkey));
    const rec = { federationId: o.fid, networkId: NET, invite: `fed:${toHex(o.fid)}`, nominal: o.nominal, threshold: o.nominal - Math.floor((o.nominal - 1) / 3), guardians: list, status: 2,
      successorId: FED, gone: [], exposureCapSats: 0n, reserveSats: o.reserve, height: 156000 };
    const id = federationRecordId(rec);
    evil.push({ federation: toHex(o.fid), record: toHex(joinSignedRecord(encodeFederationRecord(rec), all.filter((x) => x.signs).map((x) => ({ nodePubkey: x.n.pubkey, signature: schnorr.sign(id, x.n.secret) })))) });
  }
  if (others.length) for (const s of seats) await s.gatherAll(inviteFederationId);
  const got = await seats[0].gather(FED, inviteFederationId);
  const kept = seats[0].recordOf(toHex(FED));
  return { got, kept, held: others.map((o) => !!seats[0].recordOf(toHex(o.fid))) };
}
const capOf = (r) => { const k = r.kept && (r.kept.record || r.kept); return k ? BigInt(k.exposureCapSats) : null; };

const MADE_UP = 2_100_000_000_000_000n, Y = new Uint8Array(32).fill(0xa8);
const capWith = async (others) => {
  const r = await run(others);
  assert.equal(r.got.ok, true, `gathered: ${r.got.why}`);
  assert.deepEqual(r.held, others.map(() => true), 'every other record is kept by the seat: it was there to be read');
  return capOf(r);
};

test('#8454 no predecessor: F\'s record has its cap', async () => { assert.equal(await capWith([]), 150000n); });

test('#8454 a stranger\'s own federation naming F its successor, with a made-up reserve, does not cut F\'s cap', async () => {
  assert.equal(await capWith([{ fid: X, reserve: MADE_UP, out: 1, nominal: 1 }]), 150000n);
});

test('#8454 nor does one that f of F\'s own guardians signed', async () => {
  assert.equal(await capWith([{ fid: X, reserve: MADE_UP, f: [2, 5], nominal: 2 }]), 150000n);
});

test('#8454 nobody attacks: a genuine predecessor\'s reserve is taken off as before, signed by all, by five, and by three of F\'s with two that left', async () => {
  for (const p of [{ f: [0, 1, 2, 3, 4, 5, 6] }, { f: [0, 1, 2, 3, 4], onlySigners: true }, { f: [0, 3, 6], out: 2 }])
    assert.equal(await capWith([{ fid: Y, reserve: 60000n, nominal: 7, ...p }]), 90000n, JSON.stringify(p));
});

test('#8454 a stranger\'s record before the genuine one does not take its place', async () => {
  assert.equal(await capWith([{ fid: X, reserve: 1n, out: 1, nominal: 1 }, { fid: Y, reserve: 60000n, f: [0, 1, 2, 3, 4], nominal: 7 }]), 90000n);
});
