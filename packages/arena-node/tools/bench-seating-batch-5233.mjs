// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5233: GET /seating-batch answered as JSON.stringify(batchOf(ids)) (before) against batchJsonOf(ids) (after), on a store shaped like the
// measured answer of 2026-12-17 (12 rounds, 14-18 PRESENTs each, a seating signature with SEEN and justification per role, 4-5 relayed signatures,
// certificates of ~4 KB) - random bytes, no live data. Statements are kept as store.js keeps them. Usage: node tools/bench-seating-batch-5233.mjs [n]
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { seatingAgent } from '../src/seating-agent.js';
import { seatingId } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const N = Number(process.argv[2] || 2000);
const raw = new DatabaseSync(':memory:');
const compiled = new Map(); const compile = raw.prepare.bind(raw);
raw.prepare = (sql) => { let st = compiled.get(sql); if (!st) { st = compile(sql); compiled.set(sql, st); } return st; };   // as store.js
const rb = (n) => new Uint8Array(randomBytes(n));
const keys = Array.from({ length: 18 }, () => rb(32)), me = keys[0];
const round = { db: raw, pubkey: me, get: () => null };
const agent = seatingAgent({ round, roster: { committeeFor: () => ({ ok: false, why: 'bench' }) }, sign: () => rb(64), verify: () => true, fetcher: async () => { throw new Error('offline'); } });
const rids = Array.from({ length: 12 }, () => rb(32));
for (const [i, rid] of rids.entries()) {
  const nPresent = i < 3 ? 18 : 14 + (i % 3) * 2;
  for (const role of ['game', 'settlement']) for (const k of keys.slice(0, nPresent / 2)) raw.prepare('INSERT INTO seat_presents (round_id, role, node, bytes, received_ms) VALUES (?, ?, ?, ?, ?)').run(rid, role, toHex(k), rb(132), 1);
  if (i >= 9 && i <= 10) continue;   // a few rounds hold nothing signed yet
  for (const role of ['game', 'settlement']) {
    const seated = keys.slice(0, 7).map(toHex);
    raw.prepare('INSERT INTO seat_signed (round_id, role, seated, signature, justification) VALUES (?, ?, ?, ?, ?)').run(rid, role, JSON.stringify(seated), rb(64), rb(140));
    const id = toHex(seatingId({ roundId: rid, role, seated: seated.map((h) => Uint8Array.from(Buffer.from(h, 'hex'))) }));
    for (const node of seated) {
      raw.prepare('INSERT INTO seat_seen (round_id, role, seating, node, present, left_out, signature) VALUES (?, ?, ?, ?, ?, ?, ?)').run(rid, role, id, node, JSON.stringify(keys.slice(0, 16).map(toHex)), JSON.stringify(keys.slice(16).map(toHex)), rb(64));
      if (node !== toHex(me) && i < 3) raw.prepare('INSERT INTO seat_sigs (round_id, role, seating, node, signature, justification, seated) VALUES (?, ?, ?, ?, ?, ?, ?)').run(rid, role, id, node, rb(64), rb(140), JSON.stringify(seated));
    }
    if (i >= 2) raw.prepare('INSERT INTO seat_certs (round_id, role, cert, confirmed) VALUES (?, ?, ?, 1)').run(rid, role, rb(4100));
  }
}
const ids = rids.map(toHex);
const before = () => JSON.stringify(agent.batchOf(ids));
const after = () => agent.batchJsonOf(ids);
if (before() !== after()) throw new Error('the two answers differ');
const bytes = after().length;
const time = (fn) => { for (let i = 0; i < 200; i++) fn(); globalThis.gc?.(); const t = process.hrtime.bigint(); for (let i = 0; i < N; i++) fn(); return Number(process.hrtime.bigint() - t) / 1e6 / N; };
const mb = () => process.memoryUsage().heapUsed;
const b = time(before), a = time(after);
console.log(JSON.stringify({ answerBytes: bytes, rounds: ids.length, beforeMsPerAnswer: +b.toFixed(3), afterMsPerAnswer: +a.toFixed(3), speedup: +(b / a).toFixed(1), heapMB: +(mb() / 1048576).toFixed(1) }));
