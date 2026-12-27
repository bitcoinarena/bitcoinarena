// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4029 (follow-up of #4018): past BAD_VERIFIES_PER_BATCH (8) failing PRESENTs from one drawn seat's /seating-batch
// answers, the rest of that seat's PRESENTs was skipped for the tick - including honest PRESENTs of other nodes that only
// that seat held (for example when the signer posted to one seat and went offline). Reading clean seats' PRESENTs first
// (deferring a seat on its first failed verify) avoids spending the bound on junk naming online nodes, and prioritizing
// unfailed signers when resuming a deferred seat reaches honest relayed PRESENTs within the same BAD_VERIFIES_PER_BATCH cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent, PRESENT_BYTES } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signPresent } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => {
  const secret = new Uint8Array(32).fill(i + 1);
  return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` };
});
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const START = 200000n;
const CLOSE = Number(START) - 120000;   // seatingCloseMs = start - 120 s
const ROLES = ['game', 'settlement'];
const BOUND = 8;                        // BAD_VERIFIES_PER_BATCH

function setup(listOf, { count = 6, initialNow = CLOSE - 5000 } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const rounds = [];
  for (let i = 0; i < count; i++) {
    const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START + BigInt(i), entryCloseMs: START + BigInt(i) + 600000n };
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
  const checks = { failed: 0, all: 0 };
  let now = initialNow;
  const verify = (s, m, k) => {
    checks.all++;
    let ok = false;
    try { ok = schnorr.verify(s, m, k); } catch { ok = false; }
    if (!ok) checks.failed++;
    return ok;
  };
  const fetcher = async (url) => {
    const u = new URL(url);
    const i = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    if (u.pathname === '/seating-batch') {
      const out = {};
      for (const x of String(u.searchParams.get('rounds') || '').split(',').filter(Boolean)) {
        const r = byHex.get(x); if (!r) continue;
        const presents = listOf(i, r);
        if (presents === null) return new Response('down', { status: 503 });
        out[x] = { presents, sig: {}, cert: {} };
      }
      return new Response(JSON.stringify({ rounds: out }), { status: 200 });
    }
    if (listOf(i, rounds[0]) === null) return new Response('down', { status: 503 });
    return new Response('ok', { status: 200 });
  };
  const agent = seatingAgent({ round, roster, sign: signer(me), verify, fetcher, nowMs: () => now });
  return { agent, rounds, checks, setNow: (t) => { now = t; } };
}

const goodOf = (n, r, role) => ({ role, node: toHex(n.pubkey), present: toHex(signPresent({ roundId: r.rid, role, nodePubkey: n.pubkey }, signer(n))) });
let counter = 0;
const junkOf = (n, r, role) => {
  const b = Uint8Array.from(Buffer.from(goodOf(n, r, role).present, 'hex'));
  const k = ++counter;
  b[b.length - 1] ^= (k & 0xff) || 1;
  b[b.length - 2] ^= (k >> 8) & 0xff;
  b[b.length - 3] ^= ((k >> 16) & 0xff) + 1;
  return { role, node: toHex(n.pubkey), present: toHex(b) };
};
const garbageBlob = (role) => {
  const b = new Uint8Array(PRESENT_BYTES);
  const k = ++counter;
  b[0] = 0xff;
  b[1] = k & 0xff;
  b[2] = (k >> 8) & 0xff;
  return { role, node: toHex(nodes[8].pubkey), present: toHex(b) };
};
const own = (i, r) => ROLES.map((role) => goodOf(nodes[i], r, role));
const holds = (agent, r, role, n) => agent.presentsOf(r.rid).some((p) => p.role === role && p.node === toHex(n.pubkey));

test('#4029: 8+ junk PRESENTs for online nodes before a solely-relayed honest PRESENT still holds and seats that honest node', async () => {
  // Node 2 (ranked #2, inside the 7 seats) posted only to seat 1 and then went offline.
  // Seats 3..8 are honest and online. Seat 1 (read first in draw order) lists 12 junk PRESENTs for nodes 3..8 in round 0
  // before node 2's honest PRESENT. Without deferring seat 1 until honest seats are read, seat 1 burns BAD_VERIFIES_PER_BATCH
  // on nodes 3..8 and skips node 2, so the seating cut at seating_close leaves node 2 out.
  const { agent, rounds, checks, setNow } = setup((i, r) => {
    if (i === 2) return null;
    if (i !== 1) return own(i, r);
    const at = rounds.findIndex((x) => x.hex === r.hex);
    if (at === 0) {
      return [
        ...ROLES.flatMap((role) => [3, 4, 5, 6, 7, 8].map((j) => junkOf(nodes[j], r, role))),
        ...ROLES.map((role) => goodOf(nodes[2], r, role)),
        ...own(1, r),
      ];
    }
    return [...own(1, r), ...ROLES.map((role) => goodOf(nodes[2], r, role))];
  }, { count: 2 });

  await agent.tick();
  assert.ok(checks.failed <= BOUND, `failed verifies (${checks.failed}) stays within BAD_VERIFIES_PER_BATCH (${BOUND})`);
  for (const r of rounds) for (const role of ROLES) {
    assert.ok(holds(agent, r, role, nodes[2]), `honest node 2 PRESENT for round ${r.hex.slice(0, 8)} ${role} is held`);
  }

  // Advance just past seating_close (within node 2's 30 s unreachable rest, so node 2 is not silent) and cut the seating.
  setNow(CLOSE + 5000);
  await agent.tick();
  const node2Hex = toHex(nodes[2].pubkey);
  for (const r of rounds) for (const role of ROLES) {
    const sig = agent.mySignature(r.rid, role);
    assert.ok(sig, `seating signed for round ${r.hex.slice(0, 8)} ${role}`);
    assert.ok(sig.seated.includes(node2Hex), `seating for round ${r.hex.slice(0, 8)} ${role} includes honest node 2`);
  }
});

test('#4029: 8 junk PRESENTs for an offline node across rounds before a solely-relayed honest PRESENT still holds and seats that honest node', async () => {
  // Node 7 is completely offline (no seat holds node 7). Node 2 (ranked #2) posted only to seat 1 and is now offline.
  // Seat 1 lists 8 junk PRESENTs for offline node 7 across rounds 0..3 (both roles), then relays honest node 2 in rounds 4..5.
  const { agent, rounds, checks, setNow } = setup((i, r) => {
    if (i === 2 || i === 7) return null;
    if (i !== 1) return own(i, r);
    const at = rounds.findIndex((x) => x.hex === r.hex);
    if (at < 4) return [...ROLES.map((role) => junkOf(nodes[7], r, role)), ...own(1, r)];
    return [...own(1, r), ...ROLES.map((role) => goodOf(nodes[2], r, role))];
  }, { count: 6 });

  await agent.tick();
  assert.ok(checks.failed <= BOUND, `failed verifies (${checks.failed}) stays within BAD_VERIFIES_PER_BATCH (${BOUND})`);
  for (const r of rounds.slice(4)) for (const role of ROLES) {
    assert.ok(holds(agent, r, role, nodes[2]), `honest node 2 PRESENT for round ${r.hex.slice(0, 8)} ${role} is held`);
  }
  assert.equal(rounds.some((r) => agent.presentsOf(r.rid).some((p) => p.node === toHex(nodes[7].pubkey))), false, 'no junk PRESENT of node 7 is kept');

  setNow(CLOSE + 5000);
  await agent.tick();
  const node2Hex = toHex(nodes[2].pubkey);
  for (const r of rounds.slice(4)) for (const role of ROLES) {
    const sig = agent.mySignature(r.rid, role);
    assert.ok(sig, `seating signed for round ${r.hex.slice(0, 8)} ${role}`);
    assert.ok(sig.seated.includes(node2Hex), `seating for round ${r.hex.slice(0, 8)} ${role} includes honest node 2`);
  }
});

test('#4029: junk for 6 offline nodes plus undecodable blobs before a solely-relayed honest PRESENT still holds that honest PRESENT within bound', async () => {
  // Nodes 3..8 are all offline; node 2 posted only to seat 1 and is now offline.
  // Seat 1 lists undecodable 132-byte blobs and 12 junk PRESENTs for offline nodes 3..8 across round 0 before node 2's honest PRESENT in round 1.
  const { agent, rounds, checks } = setup((i, r) => {
    if (i >= 2) return null;
    const at = rounds.findIndex((x) => x.hex === r.hex);
    if (at === 0) {
      return [
        ...ROLES.flatMap((role) => [garbageBlob(role), ...[3, 4, 5, 6, 7, 8].map((j) => junkOf(nodes[j], r, role))]),
        ...own(1, r),
      ];
    }
    return [...own(1, r), ...ROLES.map((role) => goodOf(nodes[2], r, role))];
  }, { count: 2 });

  await agent.tick();
  assert.ok(checks.failed <= BOUND, `failed verifies (${checks.failed}) stays within BAD_VERIFIES_PER_BATCH (${BOUND})`);
  for (const role of ROLES) {
    assert.ok(holds(agent, rounds[1], role, nodes[2]), `honest node 2 PRESENT for round 1 ${role} is held`);
  }
  for (const j of [3, 4, 5, 6, 7, 8]) {
    assert.equal(rounds.some((r) => agent.presentsOf(r.rid).some((p) => p.node === toHex(nodes[j].pubkey))), false, `no junk PRESENT of node ${j} is kept`);
  }
});

test('#4029 / #4018: bad-signature CPU bound still holds when one seat floods junk for all 7 offline drawn nodes across 12 rounds', async () => {
  // Nodes 2..8 are all offline; seat 1 lists fresh junk for all 7 across all 12 rounds x 2 roles = 168 junk PRESENTs per tick.
  const { agent, rounds, checks } = setup((i, r) => {
    if (i >= 2) return null;
    return [...ROLES.flatMap((role) => [2, 3, 4, 5, 6, 7, 8].map((j) => junkOf(nodes[j], r, role))), ...own(1, r)];
  }, { count: 12 });

  await agent.tick();
  const first = checks.failed;
  checks.failed = 0; checks.all = 0;
  await agent.tick();
  console.log(`  MEASURED: 7 offline nodes x 12 rounds (168 junk/tick): tick 1 failed ${first}, tick 2 failed ${checks.failed}`);
  assert.ok(first <= BOUND, `tick 1 failed verifies (${first}) <= ${BOUND}`);
  assert.ok(checks.failed <= BOUND, `tick 2 failed verifies (${checks.failed}) <= ${BOUND}`);
  for (const j of [2, 3, 4, 5, 6, 7, 8]) {
    assert.equal(rounds.some((r) => agent.presentsOf(r.rid).some((p) => p.node === toHex(nodes[j].pubkey))), false, `no junk PRESENT of node ${j} is kept`);
  }
});
