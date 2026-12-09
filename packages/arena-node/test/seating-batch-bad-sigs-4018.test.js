// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4018 (second idea of #3951): after #3951 and #1565 a drawn seat's /seating-batch answer costs at most one signature check per
// (round, role, node) per tick, but nothing bounded how many of those may fail. One drawn seat listing, under each round it is asked
// about, a junk PRESENT (fresh bytes each tick) for every open (round, role) of a drawn node not held yet still cost one BIP-340 check
// each per tick. As POST /presents does since #2699 (BAD_VERIFIES_PER_BATCH), after a few PRESENTs of one peer's answer that do not
// verify, the rest of that answer's PRESENTs is not read this tick. An honest answer, however large, has none that fail.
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
const ROLES = ['game', 'settlement'];
const BOUND = 8;   // BAD_VERIFIES_PER_BATCH (kanban #2699)

/** A seat (node 0) with R rounds open; `listOf(i, r)` is what drawn seat i lists under round r, or null for a seat that is down. */
function setup(listOf) {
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
  const checks = { failed: 0, all: 0 };
  const verify = (s, m, k) => { checks.all++; let ok = false; try { ok = schnorr.verify(s, m, k); } catch { ok = false; } if (!ok) checks.failed++; return ok; };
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
  const agent = seatingAgent({ round, roster, sign: signer(me), verify, fetcher, nowMs: () => NOW });
  return { agent, rounds, checks };
}

const goodOf = (n, r, role) => ({ role, node: toHex(n.pubkey), present: toHex(signPresent({ roundId: r.rid, role, nodePubkey: n.pubkey }, signer(n))) });
let counter = 0;
/** A PRESENT of node n for (r, role) that names the right round, role and node but whose signature fails - fresh bytes each call. */
const junkOf = (n, r, role) => {
  const b = Uint8Array.from(Buffer.from(goodOf(n, r, role).present, 'hex')); const k = ++counter;
  b[b.length - 1] ^= (k & 0xff) || 1; b[b.length - 2] ^= (k >> 8) & 0xff; b[b.length - 3] ^= ((k >> 16) & 0xff) + 1;
  return { role, node: toHex(n.pubkey), present: toHex(b) };
};
const own = (i, r) => ROLES.map((role) => goodOf(nodes[i], r, role));
const holds = (agent, r, role, n) => agent.presentsOf(r.rid).some((p) => p.role === role && p.node === toHex(n.pubkey));

test('#4018: a drawn seat\'s junk-heavy /seating-batch answer costs at most BAD_VERIFIES_PER_BATCH failed signature checks per tick', async () => {
  // node 8 is down; seat 1 lists, under every round and role, its own PRESENT and a junk one of node 8 for that round and role:
  // 2 x R = 24 junk PRESENTs, each passing every check before the signature (#3951 under, #1565 once, #1271 drawn, badPresents fresh)
  const { agent, rounds, checks } = setup((i, r) => {
    if (i === 8) return null;
    return i === 1 ? [...own(i, r), ...ROLES.map((role) => junkOf(nodes[8], r, role))] : own(i, r);
  });
  await agent.tick();
  const first = checks.failed;
  checks.failed = 0; checks.all = 0;
  await agent.tick();   // every honest PRESENT is held now: what is checked is seat 1's fresh junk
  console.log(`  MEASURED: failed signature checks from one seat's answers: tick 1 ${first}, tick 2 ${checks.failed} (${2 * R} junk PRESENTs listed per tick)`);
  assert.ok(first <= BOUND, `tick 1: ${first} PRESENTs of seat 1's answer failed their signature check - at most ${BOUND}`);
  assert.ok(checks.failed <= BOUND, `tick 2: ${checks.failed} PRESENTs of seat 1's answer failed their signature check - at most ${BOUND}`);
  // the bound is seat 1's alone: every honest seat's PRESENTs are held (seat 1's own, in the rounds read after its bound, wait - its loss)
  for (const r of rounds) for (const role of ROLES) for (const i of [0, 2, 3, 4, 5, 6, 7])
    assert.ok(holds(agent, r, role, nodes[i]), `node ${i}'s PRESENT of round ${r.hex.slice(0, 8)} ${role} is held`);
  assert.equal(rounds.some((r) => agent.presentsOf(r.rid).some((p) => p.node === toHex(nodes[8].pubkey))), false, 'no junk PRESENT is kept');
});

test('#4018: an honest answer with a few bad PRESENTs keeps the good ones listed before and after them', async () => {
  // nodes 6, 7, 8 are down; seat 1 relays their PRESENTs under every round and role - node 6's and node 8's good, and node 7's with a
  // bad signature in rounds 4, 5 and 6 of the game role only (3 bad, under the bound), so good ones come before and after the bad
  const badAt = new Set([4, 5, 6]);
  const { agent, rounds, checks } = setup((i, r) => {
    if (i >= 6) return null;
    if (i !== 1) return own(i, r);
    const at = rounds.findIndex((x) => x.hex === toHex(r.rid));
    return [...own(i, r), ...ROLES.flatMap((role) => [goodOf(nodes[6], r, role),
      role === 'game' && badAt.has(at) ? junkOf(nodes[7], r, role) : goodOf(nodes[7], r, role), goodOf(nodes[8], r, role)])];
  });
  await agent.tick();
  console.log(`  MEASURED: ${checks.all} signature checks, ${checks.failed} failed`);
  assert.equal(checks.failed, badAt.size, 'each bad PRESENT is checked once');
  rounds.forEach((r, at) => {
    for (const role of ROLES) {
      for (const i of [0, 1, 2, 3, 4, 5, 6, 8]) assert.ok(holds(agent, r, role, nodes[i]), `node ${i}'s PRESENT of round ${at} ${role} is held`);
      assert.equal(holds(agent, r, role, nodes[7]), !(role === 'game' && badAt.has(at)), `node 7's PRESENT of round ${at} ${role}`);
    }
  });
});

test('#4018: one bad PRESENT short of the bound still leaves the rest of that answer read', async () => {
  // seat 1 relays node 8's PRESENTs: bad in the first BOUND - 1 (round, role) pairs, good in all the rest
  const { agent, rounds } = setup((i, r) => {
    if (i >= 8) return null;
    if (i !== 1) return own(i, r);
    const at = rounds.findIndex((x) => x.hex === toHex(r.rid));
    return [...own(i, r), ...ROLES.map((role, j) => (2 * at + j < BOUND - 1 ? junkOf(nodes[8], r, role) : goodOf(nodes[8], r, role)))];
  });
  await agent.tick();
  rounds.forEach((r, at) => ROLES.forEach((role, j) => assert.equal(holds(agent, r, role, nodes[8]), 2 * at + j >= BOUND - 1, `node 8's PRESENT of round ${at} ${role}`)));
});
