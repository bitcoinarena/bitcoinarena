// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5178 (follow-up of #4971): the seating agent's start read seat_certs whole three times - every certificate decoded for the
// certificate map, again for the #1020 reseat backfill (with the round's row read and its contract decoded, at every start), and the
// check-ins once more through seat_reseats JOIN seat_certs - each one .all() holding every row at once. Measured on a copy of a testnet4
// seat (61,368 certificates, 160 MB of them, 1,079 check-ins): about 9 s of the seat's thread at each start. Now each read takes a page
// (1024 rows) a statement, a certificate is read and decoded once, the backfill sees each certificate once per store (not at every start),
// and the check-ins take their seated lists from the certificate map.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as seatingMod from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signSeating, encodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const { seatingAgent } = seatingMod;
const PAGE = seatingMod.START_PAGE ?? 1024;
const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
const certFor = (rid, list) => { const keys = list.map((n) => n.pubkey);
  return encodeSeatingCertificate({ roundId: rid, role: 'settlement', seated: keys, signatures: list.map((n) => ({ nodePubkey: n.pubkey, signature: signSeating({ roundId: rid, role: 'settlement', seated: keys }, signer(n)) })) }); };

/** Every statement on seat_certs / seat_reseats: the rows it handed at once, and the certificate blobs read. */
const rawPrepare = new WeakMap();
const watch = (db) => {
  const seen = { most: 0, certRows: 0 };
  if (!rawPrepare.has(db)) rawPrepare.set(db, db.prepare.bind(db));
  const prepare = rawPrepare.get(db);
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!/seat_certs|seat_reseats/.test(sql)) return st;
    const blobs = /\bcert\b/.test(sql.split(/\bFROM\b/)[0]);
    const all = st.all.bind(st);
    st.all = (...a) => { const rows = all(...a); seen.most = Math.max(seen.most, rows.length); if (blobs) seen.certRows += rows.length; return rows; };
    const iterate = st.iterate.bind(st);
    st.iterate = function* (...a) { let n = 0; for (const r of iterate(...a)) { n++; seen.most = Math.max(seen.most, n); if (blobs) seen.certRows++; yield r; } };
    return st;
  };
  return seen;
};

test('#5178 the seating agent\'s start reads its certificates and check-ins a page a statement, each certificate once', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const first = seatingAgent({ round: { db, pubkey: nodes[0].pubkey, get: () => null }, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(nodes[0]),
    verify: () => true, fetcher: async () => new Response('{}'), nowMs: () => 0 });
  assert.ok(first);
  // N check-ins (seat_reseats rows beside their certificates) and as many certificates of rounds that are no check-in
  const N = 2 * PAGE + 37;
  const cert = certFor(new Uint8Array(32).fill(0xaa), nodes.slice(0, 7));
  const putCert = db.prepare('INSERT INTO seat_certs (round_id, role, cert, confirmed) VALUES (?, ?, ?, 1)');
  const putReseat = db.prepare('INSERT INTO seat_reseats (round_id, role, anchor, idx) VALUES (?, ?, ?, ?)');
  const ridOf = (i, tag) => { const r = new Uint8Array(32); r[0] = tag; r[1] = i >> 16; r[2] = (i >> 8) & 255; r[3] = i & 255; return r; };
  for (let i = 0; i < N; i++) {
    const rid = ridOf(i, 1);
    putCert.run(rid, 'settlement', cert);
    putReseat.run(rid, 'settlement', toHex(new Uint8Array(32).fill(i % 200)), 1 + i);
    putCert.run(ridOf(i, 2), 'settlement', cert);
  }
  const restart = () => {
    let roundReads = 0;
    const seen = watch(db);
    const agent = seatingAgent({ round: { db, pubkey: nodes[0].pubkey, get: () => { roundReads++; return null; } }, roster: { committeeFor: () => ({ ok: true, drawn }) },
      sign: signer(nodes[0]), verify: () => true, fetcher: async () => new Response('{}'), nowMs: () => 0 });
    return { agent, seen: { ...seen }, roundReads };
  };
  const one = restart();
  const two = restart();
  console.log('  FACTS:', JSON.stringify({ certificates: 2 * N, checkIns: N, page: PAGE, mostRowsAtOnce: [one.seen.most, two.seen.most], certBlobsRead: [one.seen.certRows, two.seen.certRows], roundReads: [one.roundReads, two.roundReads] }));
  assert.ok(one.seen.most <= PAGE, `one statement handed ${one.seen.most} rows at once (page ${PAGE})`);
  assert.ok(one.seen.certRows <= 2 * N, `${one.seen.certRows} certificate blobs read for ${2 * N} certificates`);
  assert.ok(two.seen.most <= PAGE && two.seen.certRows <= 2 * N, 'and at the next start');
  assert.ok(two.roundReads <= PAGE, `the next start read ${two.roundReads} round rows for the reseat backfill again (it ran once already)`);
});

test('#5178 a certificate kept before seat_reseats existed still seats its table\'s later rounds after a restart, and the backfill keeps it', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const RPS_V2 = fromHex('a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea');
  const base = { ...contractFor([]), gameId: RPS_V2, protocolVersion: 2, seriesId: new Uint8Array(32).fill(0x7e), nodes: [], gameVerifySlots: 7, settlementSlots: 7 };
  const Q = 900000n, period = 8000n, t0 = 100n * Q, index = Number(Q / period) + 1;
  const c0 = { ...base, roundIndex: 0, startTimeMs: t0 };
  const cIn = { ...base, roundIndex: index, startTimeMs: t0 + BigInt(index) * period };
  const cAfter = { ...base, roundIndex: index + 1, startTimeMs: t0 + BigInt(index + 1) * period };
  const rows = new Map();
  for (const c of [c0, cIn, cAfter]) { const b = encodeRoundContract(c); rows.set(toHex(roundIdOf(c)), b); db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(roundIdOf(c), b); }
  const round = { db, pubkey: nodes[0].pubkey, get: (id) => (rows.has(toHex(id)) ? { contract: rows.get(toHex(id)) } : null) };
  const make = () => seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(nodes[0]),
    verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }, fetcher: async () => new Response('{}'), nowMs: () => Number(cIn.startTimeMs) - 170000 });
  const agent = make();
  const rid0 = roundIdOf(c0), ridIn = roundIdOf(cIn), ridAfter = roundIdOf(cAfter);
  assert.equal(agent.keepCert(rid0, 'settlement', certFor(rid0, nodes.slice(0, 7))).ok, true);
  const list = [...nodes.slice(0, 6), nodes[7]];
  assert.deepEqual(agent.keepCert(ridIn, 'settlement', certFor(ridIn, list)), { ok: true, kept: true });
  const want = list.map((n) => toHex(n.pubkey));
  // a store from before kanban #1020 held the check-in's certificate, but no seat_reseats row of it
  db.exec('DELETE FROM seat_reseats');
  db.exec('DROP TABLE IF EXISTS seat_reseats_noted');
  const again = make();
  assert.deepEqual(again.seatedFor(ridAfter, 'settlement'), want, 'the backfill seats the table\'s later rounds by the check-in');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM seat_reseats').get().n, 1, 'and writes its row');
  const third = make();
  assert.deepEqual(third.seatedFor(ridAfter, 'settlement'), want, 'a later start reads it from seat_reseats');
  assert.deepEqual(third.seatedFor(rid0, 'settlement'), nodes.slice(0, 7).map((n) => toHex(n.pubkey)), 'the rounds before it keep the table\'s first seating');
});
