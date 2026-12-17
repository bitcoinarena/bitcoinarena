// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /seating-batch KEPT AS TEXT PER ROUND (kanban #5233, measured 2026-12-17 on the testnet seats: the same 12-round query ~170 times a minute at one
// seat, 254-400 KB each, 61 of its 95 MB a minute of answers - built from ~10 SELECTs per round and serialised again for every peer). batchJsonOf keeps
// each round's part as text until a write of the seating agent stamps that round. Here: at every request of a full seating of nine seats (PRESENTs, the
// seating signatures, the relayed ones, SEEN, certificates, a lossy net), and of a re-attempted round, its text is byte for byte JSON.stringify(batchOf).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent, writeStamped } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { decodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const START = 60500n, NOW = Number(START) - 200000, CLOSE = Number(START - 120000n);
const lossy = (seed, p) => { let a = seed >>> 0; const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return (from, to) => from < 7 && to < 7 && rnd() < p; };

// nine seats, two rounds (a second one with the same committee, so a write of one must not stale the other); every /seating-batch answer is served
// as batchJsonOf and checked against JSON.stringify(batchOf) - also with the ids repeated and in another order
function net9({ protocolVersion = 40, cut }) {
  const c1 = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START, protocolVersion };
  const c2 = { ...c1, startTimeMs: START + 1000n };
  const rounds = [c1, c2].map((c) => ({ bytes: encodeRoundContract(c), rid: roundIdOf(c) }));
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const net = { now: NOW, rounds, agents: new Map(), checked: 0, mismatches: [] };
  const answer = (a, ids) => {
    const text = a.batchJsonOf(ids);
    for (const list of [ids, [...ids].reverse(), [...ids, ...ids]]) {
      const want = JSON.stringify(a.batchOf(list)), got = a.batchJsonOf(list);
      net.checked++;
      if (got !== want) net.mismatches.push({ at: net.now, list, got: got.slice(0, 300), want: want.slice(0, 300) });
    }
    return text;
  };
  const fetcherOf = (from) => async (url, init = {}) => {
    const u = new URL(url);
    const to = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    const a = net.agents.get(to);
    if (!a || cut(from, to, net.now)) throw new Error('timeout');
    if (u.pathname === '/presents') { const r = a.takePresents(new Uint8Array(await new Response(init.body).arrayBuffer())); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 }); }
    if (u.pathname === '/seating-batch') return new Response(answer(a, u.searchParams.get('rounds').split(',')), { status: 200 });
    if (u.pathname === '/seating') {
      const b = new Uint8Array(await new Response(init.body).arrayBuffer()); const d = decodeSeatingCertificate(b);
      const r = a.keepCert(d.roundId, d.role, b); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 });
    }
    return new Response('no', { status: 404 });
  };
  for (let i = 0; i < 9; i++) {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
    for (const r of rounds) db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(r.rid, r.bytes);
    const round = { db, pubkey: nodes[i].pubkey, get: (id) => { const r = rounds.find((x) => toHex(x.rid) === toHex(id)); return r ? { contract: r.bytes } : null; } };
    net.agents.set(i, seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(nodes[i]), fetcher: fetcherOf(i), nowMs: () => net.now,
      verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } } }));
  }
  net.tickAll = async () => { for (const a of net.agents.values()) { await a.tick(); if (a.settled) await a.settled(); } };
  return net;
}
async function play(net) {
  for (const t of [-55000, -40000, -25000, -10000]) { net.now = CLOSE + t; await net.tickAll(); }
  for (let t = 1000; t < 120000; t += 5000) { net.now = CLOSE + t; await net.tickAll(); }
}

for (const [name, cut] of [['every seat reaches every seat', () => false], ['40 % of requests between seated seats time out', lossy(3, 0.4)],
  ['each seat misses a different member until close + 10 s', (from, to, now) => now < CLOSE + 10000 && from < 7 && to === (from + 1) % 7]]) {
  test(`#5233 ${name}: every /seating-batch answer as text is byte for byte JSON.stringify(batchOf), through PRESENTs, signatures, relays and certificates`, async () => {
    const net = net9({ cut });
    await play(net);
    assert.ok(net.checked > 100, `${net.checked} answers checked`);
    assert.deepEqual(net.mismatches.slice(0, 3), [], `${net.mismatches.length} of ${net.checked} answers differ`);
    // and the seating did run: a certificate stands at most seats, and the answers carry it
    const a = net.agents.get(0), h = toHex(net.rounds[0].rid);
    const j = JSON.parse(a.batchJsonOf([h]));
    assert.ok(j.rounds[h].cert.game || j.rounds[h].cert.settlement || j.rounds[h].presents.length, 'the answer carries what the seat holds');
    assert.equal(a.batchJsonOf([h]), JSON.stringify(a.batchOf([h])));
  });
}

test('#5233 writeStamped: a write naming its round first stamps that round, any other write every round; reads stamp nothing', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (round_id BLOB, v INTEGER); CREATE TABLE u (x BLOB, round_id BLOB)');
  const got = [];
  const w = writeStamped(db, { stamp: (rid) => got.push(toHex(rid)), stampAll: () => got.push('all') });
  const r1 = new Uint8Array(32).fill(1), r2 = new Uint8Array(32).fill(2);
  w.prepare('INSERT INTO t (round_id, v) VALUES (?, ?)').run(r1, 1);
  w.prepare('INSERT OR IGNORE INTO t (round_id, v) VALUES (?, ?)').run(r2, 2);
  w.prepare('SELECT * FROM t WHERE round_id = ?').all(r1);
  w.prepare('UPDATE t SET v = 3 WHERE round_id = ?').run(r1);
  w.prepare('INSERT INTO u (x, round_id) VALUES (?, ?)').run(r1, r2);
  w.prepare('DELETE FROM t WHERE round_id = ?').run(r2);
  w.prepare('DELETE FROM t WHERE v = ?').run(1);
  w.exec('CREATE TABLE IF NOT EXISTS z (a)');
  assert.deepEqual(got, [toHex(r1), toHex(r2), 'all', 'all', toHex(r2), 'all', 'all']);
});
