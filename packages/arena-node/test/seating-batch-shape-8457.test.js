// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// au1-filep2-u53: one drawn seat's GET /seating-batch answer is {"rounds":"<8 MB string>"} - under PEER_ANSWER_BYTES and truthy. The tick (and confirmHeld)
// Object.assign it into a plain object: one property per character. Safe: a `rounds` that is no object is no batch answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signPresent, signSeatingBound } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const ROLE = 'game';
const START = 600500n, CLOSE = Number(START - 120000n);
const ME = 7, EVIL = 0;

test('au1-filep2-u53- one seat\'s string `rounds` is not copied key by key into the seat\'s memory', async () => {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START, entryCloseMs: START + 600000n, protocolVersion: 40 };
  const bytes = encodeRoundContract(c), rid = roundIdOf(c), h = toHex(rid);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  let now = CLOSE - 50000, served = 0;
  const evil = `{"rounds":"${'a'.repeat(8 * 1048576 - 64)}"}`;
  const fetcher = async (url) => {
    const u = new URL(url);
    const i = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    if (u.pathname !== '/seating-batch') return new Response('{}', { status: 404 });
    if (i === EVIL) { served++; return new Response(evil, { status: 200 }); }
    return new Response(JSON.stringify({ rounds: { [h]: { presents: [], sig: {}, cert: {} } } }), { status: 200 });
  };
  const round = { db, pubkey: nodes[ME].pubkey, get: (id) => (toHex(id) === h ? { contract: bytes } : null) };
  const agent = seatingAgent({ round, roster: { committeeFor: (_, role) => (role === ROLE ? { ok: true, drawn } : { ok: false }) }, sign: signer(nodes[ME]), fetcher, nowMs: () => now,
    log: () => {}, verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } } });
  const real = Object.assign;
  let most = 0, grewMb = 0, ms = 0;
  Object.assign = function (to, ...from) {
    const big = from.find((f) => typeof f === 'string' && f.length > 1000);
    if (!big) return real(to, ...from);
    most = Math.max(most, big.length);
    const r0 = process.memoryUsage().rss, t0 = Date.now();
    const out = real(to, ...from);
    grewMb = Math.max(grewMb, (process.memoryUsage().rss - r0) >> 20); ms = Math.max(ms, Date.now() - t0);
    return out;
  };
  try { await agent.tick(); if (agent.settled) await agent.settled(); } finally { Object.assign = real; }
  assert.ok(served > 0, 'the bad seat was asked');
  console.log(`# MEASURED one answer: ${most} keys copied, rss +${grewMb} MB, event loop held ${ms} ms`);
  assert.equal(most, 0, `the tick copied ${most} characters of one seat's answer into its own object: rss +${grewMb} MB, ${ms} ms`);
});
