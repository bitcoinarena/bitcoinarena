// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q93 longrun census-1 (P5, angle: long-running state). The seating agent's `tables` map (seating-agent.js:454) gets one entry per table
// (grid series) whose later rounds it indexes, and nothing ever deletes one. askUnwritten (seating-agent.js:960) walks the whole map every tick and, for
// every table whose round-0 certificates it holds, asks a third of the drawn seats GET /seating?round=<anchor>&role=<role>&at=<rid> for both roles once
// every TABLE_RESEAT_ASK_MS (5 min) - forever, also for a table whose last round ended weeks ago. On a seat up for days the asks grow with every table
// ever played (RPS / grid games open tables every day), and every other seat is asked the same by each seat.
// Safe behaviour: a table whose rounds all ended long ago is not asked for a newer seating any more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signSeating, encodeSeatingCertificate, SEATING_ROLES } from '../../arena-protocol/src/seating.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const RPS_V2 = fromHex('a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea');
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); };

test('q93-1: a table whose rounds ended 30 days ago is not asked for a newer seating every 5 minutes for good', async () => {
  const TABLES = 40;
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const Q = 900000n, t0 = 100n * Q;
  const rows = new Map(), anchors = [];
  for (let i = 0; i < TABLES; i++) {
    const base = { ...contractFor([]), gameId: RPS_V2, protocolVersion: 2, seriesId: new Uint8Array(32).fill(i + 1), nodes: [], gameVerifySlots: 7, settlementSlots: 7 };
    for (const c of [{ ...base, roundIndex: 0, startTimeMs: t0, entryCloseMs: t0 + 600000n }, { ...base, roundIndex: 1, startTimeMs: t0 + 8000n, entryCloseMs: t0 + 8000n + 600000n }]) {
      const b = encodeRoundContract(c); const id = roundIdOf(c);
      rows.set(toHex(id), b); db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(id, b);
      if (c.roundIndex === 0) anchors.push(id);
    }
  }
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const me = nodes[0];
  const asks = [];
  const fetcher = async (url, init = {}) => {
    const u = new URL(url);
    if ((init.method || 'GET') === 'GET' && u.pathname === '/seating' && u.searchParams.get('at')) asks.push(url);
    return new Response(JSON.stringify({ rounds: {} }), { status: 200 });
  };
  let now = Number(t0) - 60000;   // the tables are being played: their round 1 is a minute ahead
  const agent = seatingAgent({ round: { db, pubkey: me.pubkey, get: (id) => (rows.has(toHex(id)) ? { contract: rows.get(toHex(id)) } : null) },
    roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(me), verify, fetcher, nowMs: () => now });
  const certFor = (rid, role) => { const keys = nodes.map((n) => n.pubkey);
    return encodeSeatingCertificate({ roundId: rid, role, seated: keys, signatures: nodes.map((n) => ({ nodePubkey: n.pubkey, signature: signSeating({ roundId: rid, role, seated: keys }, signer(n)) })) }); };
  for (const rid of anchors) for (const role of SEATING_ROLES) assert.equal(agent.keepCert(rid, role, certFor(rid, role)).ok, true, 'round 0 of each table is seated');
  await agent.tick(); await settle();

  // thirty days of uptime later: every one of these tables ended long ago
  const DAY = 86400000;
  const perPass = [];
  for (const at of [30 * DAY, 30 * DAY + 300000, 30 * DAY + 600000]) {
    now = Number(t0) + at;
    const before = asks.length;
    await agent.tick(); await settle();
    perPass.push(asks.length - before);
  }
  console.log('  MEASURED q93-1:', JSON.stringify({ tables: TABLES, asksPer5minPass30DaysLater: perPass, sample: asks[asks.length - 1] }));
  assert.equal(perPass.reduce((a, b) => a + b, 0), 0,
    `30 days after their last round, ${TABLES} dead tables still cost ${perPass.join(' / ')} GET /seating asks of the drawn seats in each 5-minute pass - the tables map is never pruned`);
});
