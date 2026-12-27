// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6484: a signature in a peer's /seating-batch answer is taken only in its form (hex strings). One whose node is no string is left out,
// and the tick goes on: the reserve signs the seating, and both rounds certify as when that member hands out no signature at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { decodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const START = 1000060500n;
const CLOSE = Number(START - 120000n);
const ODD = 1;

async function run(odd) {
  const rounds = [0, 1].map((i) => {
    const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START + BigInt(i), entryCloseMs: START + BigInt(i) + 600000n, protocolVersion: 40 };
    return { rid: roundIdOf(c), bytes: encodeRoundContract(c) };
  });
  const byHex = new Map(rounds.map((r) => [toHex(r.rid), r]));
  const first = toHex(rounds[0].rid);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const agents = new Map(), logs = new Map(nodes.map((_, i) => [i, []]));
  let now = CLOSE - 60000, quiet = false;
  const fetcher = async (url, init = {}) => {
    const u = new URL(url);
    const to = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    const a = agents.get(to);
    if (u.pathname === '/presents') { const r = a.takePresents(new Uint8Array(await new Response(init.body).arrayBuffer())); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 }); }
    if (u.pathname === '/seating-batch') {
      const got = JSON.parse(JSON.stringify(a.batchOf(u.searchParams.get('rounds').split(','))));
      if (to === ODD && quiet) for (const [rid, part] of Object.entries(got.rounds)) {
        delete part.sig;                                    // no signature handed out, in every round
        if (odd && rid === first) part.sig = Object.fromEntries(['game', 'settlement'].map((r) => [r, { signature: 'x', seated: [], node: { toString: 1 } }]));
      }
      return new Response(JSON.stringify(got), { status: 200 });
    }
    if (u.pathname === '/seating') { const b = new Uint8Array(await new Response(init.body).arrayBuffer()); const d = decodeSeatingCertificate(b); const r = a.keepCert(d.roundId, d.role, b); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 }); }
    return new Response('no', { status: 404 });
  };
  for (const [i, n] of nodes.entries()) {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
    for (const r of rounds) db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(r.rid, r.bytes);
    const round = { db, pubkey: n.pubkey, get: (id) => { const r = byHex.get(toHex(id)); return r ? { contract: r.bytes } : null; } };
    agents.set(i, seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: (m) => schnorr.sign(m, n.secret), fetcher, nowMs: () => now,
      verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }, log: (l) => logs.get(i).push(l) }));
  }
  const tickAll = async () => { for (const [i, a] of agents) { if (quiet && i === ODD) continue; await a.tick(); if (a.settled) await a.settled(); } };
  for (const t of [-55000, -40000, -25000, -10000]) { now = CLOSE + t; await tickAll(); }
  quiet = true;                                              // from the close on that member signs nothing and only answers reads
  for (let t = 1000; t < 118000; t += 6000) { now = CLOSE + t; await tickAll(); }
  const held = rounds.map((r) => [...agents].filter(([i, a]) => i !== ODD && a.certOf(r.rid, 'game')).length);
  const threw = logs.get(7).filter((l) => /primitive/i.test(l));
  console.log(`  MEASURED odd answer=${odd}: honest seats (of 8) holding the game certificate before the start: answered round ${held[0]}, other round ${held[1]}; reserve ticks ended by the answer: ${threw.length} ${threw[0] || ''}`);
  console.log(`  reserve log: ${logs.get(7).slice(-4).join(' / ')}`);
  return held;
}

test('control: a member that hands out no seating signature is replaced by the reserve, both rounds certify', async () => {
  const held = await run(false);
  assert.ok(held[0] > 0 && held[1] > 0, `the reserve replaces the withholder: ${held}`);
});

test('a member whose answered sig holds a node that is no string is replaced by the reserve just the same', async () => {
  const held = await run(true);
  assert.ok(held[0] > 0, `the round of the malformed answer has its certificate before its start (honest seats holding it: ${held[0]} of 8)`);
  assert.ok(held[1] > 0, `another round of the same tick has its certificate too (honest seats holding it: ${held[1]} of 8)`);
});
