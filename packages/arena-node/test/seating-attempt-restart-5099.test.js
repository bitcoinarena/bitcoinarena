// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5099: a #4900 re-attempt survives a restart. The attempt was kept only on the in-memory starts entry (t.attempt), so a seat restarted
// inside attempt n rebuilt its entry without it, the first tick saw "a new attempt" and beginAttempt wiped what the seat holds of the attempt in
// progress: its own PRESENT and signature, the PRESENTs and signatures it took. The attempt is kept in the store (seat_attempts) beside them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent, REATTEMPT_MS } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signPresent, signSeating } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const ROLES = ['game', 'settlement'];
const START = 600500n, CLOSE = Number(START - 120000n), A1 = Number(START + REATTEMPT_MS), DAY = 86400000n;
const hx = (idx) => idx.map((i) => toHex(nodes[i].pubkey));
const ALL = [0, 1, 2, 3, 4, 5, 6];
const SPLIT = { 1: [0, 1, 2, 3, 4, 5], 2: [0, 1, 2, 3, 4, 5], 3: [0, 1, 2, 3, 4], 4: [0, 1, 2, 3, 4], 5: [0, 1, 2, 3, 4, 5], 6: [0, 1, 2, 3, 4] };
const FRESH = [1, 2];   // two peers answer attempt 1: with seat 0, three signatures - short of a certificate, so the attempt stays open

const c = { ...contractFor(nodes.map((n) => n.pubkey)), startTimeMs: START, entryCloseMs: START + DAY - 300000n, committeeTimeMs: 500n, protocolVersion: 2 };
const bytes = encodeRoundContract(c), rid = roundIdOf(c);
const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
const presentOf = (i, role) => ({ role, node: toHex(nodes[i].pubkey), present: toHex(signPresent({ roundId: rid, role, nodePubkey: nodes[i].pubkey }, signer(nodes[i]))) });
const sigOf = (i, role, list) => ({ node: toHex(nodes[i].pubkey), seated: hx(list), signature: toHex(signSeating({ roundId: rid, role, seated: list.map((k) => nodes[k].pubkey) }, signer(nodes[i]))) });

// one life of seat 0 on the store at `path`
function life(path, clock) {
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE IF NOT EXISTS rounds (round_id BLOB, contract BLOB)');
  if (!db.prepare('SELECT 1 FROM rounds WHERE round_id = ?').get(rid)) db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
  const attemptNow = () => (BigInt(clock.now) > START ? Number((BigInt(clock.now) - START) / REATTEMPT_MS) : 0);
  const fetcher = async (url) => {
    const u = new URL(url);
    const i = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    if (u.pathname !== '/seating-batch') return new Response(JSON.stringify({ rounds: {} }), { status: 200 });
    const n = attemptNow(), isFresh = n >= 1 && FRESH.includes(i);
    const presents = ROLES.flatMap((role) => ALL.filter((k) => k !== 0).map((k) => presentOf(k, role)));
    const list = isFresh ? ALL : SPLIT[i];
    const sig = Object.fromEntries(ROLES.map((role) => [role, list && clock.now >= CLOSE + 1000 && (isFresh ? clock.now >= A1 + 61000 : true) ? sigOf(i, role, list) : null]));
    const out = {}; for (const h of u.searchParams.get('rounds').split(',')) out[h] = { presents, sig, cert: { game: null, settlement: null }, ...(isFresh ? { attempt: n } : {}) };
    return new Response(JSON.stringify({ rounds: out }), { status: 200 });
  };
  const logs = [];
  const round = { db, pubkey: nodes[0].pubkey, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null), playersOf: () => ({ joined: 0, playing: 0 }) };
  const agent = seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(nodes[0]), fetcher, nowMs: () => clock.now, log: (x) => logs.push(x),
    verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } } });
  const tick = async (at) => { clock.now = at; await agent.tick(); if (agent.settled) await agent.settled(); };
  const held = () => Object.fromEntries(['seat_presents', 'seat_signed', 'seat_sigs'].map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE round_id = ? AND role = 'game'`).get(rid).n]));
  return { db, agent, tick, logs, held, mine: () => { const m = agent.mySignature(rid, 'game'); return m ? m.seated : null; } };
}

test('#5099 a seat restarted inside a seating attempt keeps the attempt and what it holds of it', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'arena-5099-')), 'node.db');
  const clock = { now: CLOSE - 50000 };
  const one = life(path, clock);
  for (const at of [CLOSE - 50000, CLOSE - 15000, CLOSE + 1000, CLOSE + 5000, CLOSE + 30000, Number(START) + 1000, Number(START) + 600000,
    A1 + 1000, A1 + 20000, A1 + 61000, A1 + 63000, A1 + 70000]) await one.tick(at);
  assert.deepEqual(one.mine(), hx(ALL), 'seat 0 signed the seating of all seven in attempt 1');
  assert.equal(one.agent.certOf(rid, 'game'), null, 'three signatures: attempt 1 is still open');
  const before = one.held();
  assert.ok(before.seat_sigs >= 2 && before.seat_presents >= 6, `attempt 1's PRESENTs and signatures are held: ${JSON.stringify(before)}`);
  one.db.close();
  // the restart: the store closed and opened again, a new agent, still inside attempt 1
  const two = life(path, clock);
  await two.tick(A1 + 75000);
  const after = two.held();
  assert.ok(!two.logs.some((x) => /seating attempt 1/.test(x)), `attempt 1 is not begun again (held before ${JSON.stringify(before)}, after ${JSON.stringify(after)}):\n` + two.logs.filter((x) => /attempt/.test(x)).join('\n'));
  assert.deepEqual(after, before, 'what the seat held of attempt 1 is still held');
  assert.deepEqual(two.mine(), hx(ALL), 'and its own signature of attempt 1');
  assert.equal(two.agent.batchOf([toHex(rid)]).rounds[toHex(rid)].attempt, 1, 'its batch door names attempt 1');
  two.db.close();
});

test('#5099 attempt 2 begins once, and a restart inside it does not begin it again', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'arena-5099-')), 'node.db');
  const clock = { now: CLOSE - 50000 };
  const one = life(path, clock);
  const A2 = A1 + Number(REATTEMPT_MS);
  for (const at of [CLOSE - 50000, CLOSE + 1000, CLOSE + 30000, Number(START) + 1000, A1 + 1000, A1 + 61000, A1 + 70000, A2 + 1000, A2 + 61000, A2 + 70000]) await one.tick(at);
  assert.equal(one.logs.filter((x) => /seating attempt 2/.test(x)).length, 1, 'attempt 2 begun once');
  one.db.close();
  const two = life(path, clock);
  await two.tick(A2 + 75000);
  assert.ok(!two.logs.some((x) => /seating attempt/.test(x)), 'no attempt begun after the restart');
  assert.equal(two.agent.batchOf([toHex(rid)]).rounds[toHex(rid)].attempt, 2);
  two.db.close();
});

test('#5099 the attempt row is a committee row: it never marks a round used, and goes with it', async () => {
  const { usedMarkerTables, COMMITTEE_TABLES } = await import('../src/transcript-prune.js');
  const s = life(join(mkdtempSync(join(tmpdir(), 'arena-5099-')), 'node.db'), { now: 0 });
  assert.ok(COMMITTEE_TABLES.includes('seat_attempts'));
  assert.ok(!usedMarkerTables(s.db).includes('seat_attempts'));
  s.db.close();
});
