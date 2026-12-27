// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5383, audit #1489 r40-find-gossip-1 (gap in #4018 by #5204): GET /seating-batch now hands on, per round and role, the other members' seating signatures
// (`relay`), and a seat reads up to `slots` of them per answer per (round, role) through keepSig - each one a BIP-340 check, with no budget of failed
// checks per peer. #4018 holds one drawn seat's answer to BAD_VERIFIES_PER_BATCH (8) failed checks of PRESENTs per tick; the relay field is not
// held to it. One drawn seat that lists, under each round it is asked about, `slots` junk relayed signatures over the honest seating (fresh made-up
// node keys, random signatures) costs every seat that reads it R x roles x slots failed checks per tick, tick after tick, until the start.
// Safe behaviour: one seat's answers cost at most BAD_VERIFIES_PER_BATCH failed signature checks per tick, relayed signatures included.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { decodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const START = 60500n;
const NOW = Number(START) - 200000;
const CLOSE = Number(START - 120000n);
const R = 6;
const BOUND = 8;   // BAD_VERIFIES_PER_BATCH (kanban #2699, #4018)
const EVIL = 1;

function net() {
  const rounds = [];
  for (let i = 0; i < R; i++) {
    const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START + BigInt(i), protocolVersion: 40 };
    rounds.push({ rid: roundIdOf(c), bytes: encodeRoundContract(c) });
  }
  const byHex = new Map(rounds.map((r) => [toHex(r.rid), r]));
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const st = { now: NOW, agents: new Map(), junk: false, members: false, down: new Set(), checks: { failed: 0, all: 0 } };
  const fetcherOf = (from) => async (url, init = {}) => {
    const u = new URL(url);
    const to = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    const a = st.agents.get(to);
    if (!a || st.down.has(to)) throw new Error('timeout');
    if (u.pathname === '/presents') { const r = a.takePresents(new Uint8Array(await new Response(init.body).arrayBuffer())); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 }); }
    if (u.pathname === '/seating-batch') {
      const got = a.batchOf(u.searchParams.get('rounds').split(','));
      if (to === EVIL && st.junk) {
        // the attacking seat: under every round and role, `slots` relayed "signatures" over the seating it signed, by made-up keys
        for (const part of Object.values(got.rounds)) {
          part.relay = part.relay || {};
          for (const role of ['game', 'settlement']) {
            const mine = part.sig && part.sig[role];
            if (!mine || !Array.isArray(mine.seated)) continue;
            if (st.own) { part.sig[role] = { ...mine, signature: toHex(randomBytes(64)) }; part.relay[role] = []; continue; }
            part.relay[role] = Array.from({ length: 7 }, (_, k) => ({ node: st.members ? String(mine.seated[k % mine.seated.length]) : toHex(schnorr.getPublicKey(randomBytes(32))), seated: mine.seated, signature: toHex(randomBytes(64)) }));
          }
        }
      }
      return new Response(JSON.stringify(got), { status: 200 });
    }
    if (u.pathname === '/seating') { const b = new Uint8Array(await new Response(init.body).arrayBuffer()); const r = a.keepCert(decodeSeatingCertificate(b).roundId, decodeSeatingCertificate(b).role, b); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 }); }
    return new Response('no', { status: 404 });
  };
  for (let i = 0; i < 9; i++) {
    const n = nodes[i];
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
    for (const r of rounds) db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(r.rid, r.bytes);
    const round = { db, pubkey: n.pubkey, get: (id) => { const r = byHex.get(toHex(id)); return r ? { contract: r.bytes } : null; } };
    const verify = i === 0
      ? (s, m, k) => { st.checks.all++; let ok = false; try { ok = schnorr.verify(s, m, k); } catch { ok = false; } if (!ok) st.checks.failed++; return ok; }
      : (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
    st.agents.set(i, seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(n), fetcher: fetcherOf(i), nowMs: () => st.now, verify, log: () => {} }));
  }
  st.tickAll = async () => { for (const [i, a] of st.agents) { if (st.down.has(i)) continue; await a.tick(); if (a.settled) await a.settled(); } };
  st.rounds = rounds;
  return st;
}

async function run(members, own = false) {
  const st = net();
  st.own = own;
  st.members = members;
  for (const t of [-55000, -40000, -25000, -10000]) { st.now = CLOSE + t; await st.tickAll(); }
  // seated member 6 answered PRESENT and then went quiet (a loaded or restarting seat): no certificate stands until the silent rule (75 s) -
  // the very window #5204's relay is for
  st.down.add(6);
  st.junk = own;   // its own from the close on: one held already is not read again
  for (const t of [1000, 6000]) { st.now = CLOSE + t; await st.tickAll(); }   // every seat has signed its seating
  const signed = st.rounds.filter((r) => st.agents.get(0).mySignature(r.rid, 'game')).length;
  assert.ok(signed > 0, 'seat 0 signed its seatings');
  st.junk = true;
  const perTick = [];
  for (const t of [11000, 16000, 21000]) {
    st.now = CLOSE + t;
    st.checks.failed = 0; st.checks.all = 0;
    await st.agents.get(0).tick(); if (st.agents.get(0).settled) await st.agents.get(0).settled();
    perTick.push(st.checks.failed);
  }
  const certs = st.rounds.filter((r) => st.agents.get(0).certOf(r.rid, 'game')).length;
  console.log(`  MEASURED: seat 0 holds ${certs} game certificate(s); seat 0 signed ${signed} of ${R} rounds; failed signature checks per tick from seat ${EVIL}'s answers: ${perTick.join(', ')} (bound ${BOUND})`);
  return perTick;
}

test('5383: junk relayed seating signatures by made-up keys cost at most BAD_VERIFIES_PER_BATCH failed checks per tick', async () => {
  const perTick = await run(false);
  for (const [i, n] of perTick.entries()) assert.ok(n <= BOUND, `tick ${i + 1}: ${n} failed signature checks from one seat's /seating-batch answers - at most ${BOUND}`);
});

test('5383: junk relayed seating signatures naming seated members cost at most BAD_VERIFIES_PER_BATCH failed checks per tick', async () => {
  const perTick = await run(true);
  for (const [i, n] of perTick.entries()) assert.ok(n <= BOUND, `tick ${i + 1}: ${n} failed signature checks from one seat's /seating-batch answers - at most ${BOUND}`);
});

test('7440: its own junk signature under every round and role counts into the same budget', async () => {
  const perTick = await run(false, true);
  for (const [i, n] of perTick.entries()) assert.ok(n <= BOUND, `tick ${i + 1}: ${n} failed signature checks of one seat's own signatures - at most ${BOUND}`);
});
