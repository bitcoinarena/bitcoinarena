// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit census a9-2-1 (gap in #1565): the #1565 fix takes at most one PRESENT per (round, role, node) from ONE peer answer. But the tick
// reads a peer's /seating-batch answer once per work item (each round and role it asked about), with a fresh `once` set each time, and
// takes every PRESENT in that round's entry - whatever round and role the PRESENT bytes name (presentsIn filters on the JSON `role` label
// only). One drawn seat that lists, under each round it is asked about, junk PRESENTs for EVERY open round and role of a drawn node not
// held yet (its own key, which it withholds, or an offline node), each with fresh bytes, makes the honest seat verify each such
// (round, role, node) once per work item: 4 x R^2 BIP-340 checks per tick instead of one each.
// Safe behaviour: one peer's answers in one tick cost at most one signature check per (round, role, node).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signPresent } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const START = 60500n;
const NOW = Number(START) - 150000;
const R = 12;   // rounds in their PRESENT window at once (an RPS grid kept ~15, kanban #345)

test('audit census a9-2-1: one drawn seat\'s batch answer makes every (round, role, node) PRESENT be verified once per work item', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const rounds = [];
  for (let i = 0; i < R; i++) {
    const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START + BigInt(i) };
    const bytes = encodeRoundContract(c);
    const rid = roundIdOf(c);
    db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
    rounds.push({ rid, hex: toHex(rid), bytes });
  }
  const byHex = new Map(rounds.map((r) => [r.hex, r]));
  const me = nodes[0];
  const round = { db, pubkey: me.pubkey, get: (id) => { const r = byHex.get(toHex(id)); return r ? { contract: r.bytes } : null; } };
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const roster = { committeeFor: () => ({ ok: true, drawn }) };
  // every check counted by the message it is over (one message per (round, role, node))
  let perMsg = new Map();
  const verify = (s, m, k) => { const h = toHex(m) + toHex(k); perMsg.set(h, (perMsg.get(h) || 0) + 1); try { return schnorr.verify(s, m, k); } catch { return false; } };
  // node 8 offline (no PRESENT anywhere); seat 1 the attacker
  const good = new Map();
  for (const r of rounds) for (const role of ['game', 'settlement']) good.set(`${r.hex}|${role}`, signPresent({ roundId: r.rid, role, nodePubkey: nodes[8].pubkey }, signer(nodes[8])));
  let counter = 0;
  const junk = (y, role) => { const b = Uint8Array.from(good.get(`${y}|${role}`)); const n = ++counter; b[b.length - 1] ^= (n & 0xff) || 1; b[b.length - 2] ^= (n >> 8) & 0xff; b[b.length - 3] ^= ((n >> 16) & 0xff) + 1; return toHex(b); };
  const fetcher = async (url) => {
    const u = new URL(url);
    if (u.pathname === '/seating-batch') {
      const i = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
      if (i === 8) return new Response('down', { status: 503 });
      const asked = String(u.searchParams.get('rounds') || '').split(',').filter(Boolean);
      const out = {};
      for (const x of asked) {
        const r = byHex.get(x); if (!r) continue;
        const own = ['game', 'settlement'].map((role) => ({ role, node: toHex(nodes[i].pubkey), present: toHex(signPresent({ roundId: r.rid, role, nodePubkey: nodes[i].pubkey }, signer(nodes[i]))) }));
        let presents = own;
        if (i === 1) {
          // under round x, labelled for each role: one junk PRESENT of node 8 for every open round y and role - distinct bytes everywhere
          presents = [...own];
          for (const label of ['game', 'settlement']) for (const y of rounds) for (const role of ['game', 'settlement'])
            presents.push({ role: label, node: toHex(nodes[8].pubkey), present: junk(y.hex, role) });
        }
        out[x] = { presents, sig: {}, cert: {} };
      }
      return new Response(JSON.stringify({ rounds: out }), { status: 200 });
    }
    return new Response('ok', { status: 200 });
  };
  const agent = seatingAgent({ round, roster, sign: signer(me), verify, fetcher, nowMs: () => NOW });
  await agent.tick();
  perMsg = new Map();
  await agent.tick();
  const total = [...perMsg.values()].reduce((a, b) => a + b, 0);
  const node8 = toHex(nodes[8].pubkey);
  const worst = Math.max(...[...perMsg.entries()].filter(([h]) => h.endsWith(node8)).map(([, n]) => n));
  console.log(`  MEASURED: second tick ${total} signature checks; node 8's PRESENT of one (round, role) verified up to ${worst} times; ${R} rounds, ${2 * R} (round, role) of node 8 open`);
  assert.equal(rounds.some((r) => agent.presentsOf(r.rid).some((p) => p.node === node8)), false, 'no junk PRESENT is kept');
  assert.ok(worst <= 1, `one seat's answers in one tick had node 8's PRESENT of one (round, role) verified ${worst} times (${total} checks in the tick) - at most once each`);
});
