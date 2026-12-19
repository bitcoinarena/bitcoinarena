// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE MEMBER BLIND AT THE SEATING CLOSE (kanban #5854, measured 2026-12-19 00:00Z): an overloaded seat read nobody across the close and in its first tick
// after it signed the seating of the one PRESENT it held - its own ("signed the seating of 1 (1 present of 9 drawn)") - for 9 rounds, both roles. A seating
// of fewer than the threshold opens no entries (seating.js verifySeating), and one that seats only the signer has no other member whose signature could
// ever count as #738's reason to move, so the seat never re-signed and the rounds stayed unseated all day. Now a member holding fewer PRESENTs than the
// threshold signs nothing yet: it reads the PRESENTs late (as #738's late take does) and signs the seating of those it holds, its one signature.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signPresent, signSeating } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const ROLE = 'game';
const START = 600500n, CLOSE = Number(START - 120000n);
const hx = (idx) => idx.map((i) => toHex(nodes[i].pubkey));

// seat `me`, blind (every read fails) until `blindUntil`; then its peers hand every drawn PRESENT and their signatures over `lists` ([{ seated, by, at }])
function fixture({ me, blindUntil, lists = [] }) {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START, protocolVersion: 2 };
  const bytes = encodeRoundContract(c), rid = roundIdOf(c);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  let now = CLOSE - 50000;
  const presentOf = (i) => ({ role: ROLE, node: toHex(nodes[i].pubkey), present: toHex(signPresent({ roundId: rid, role: ROLE, nodePubkey: nodes[i].pubkey }, signer(nodes[i]))) });
  const fetcher = async (url) => {
    if (now < blindUntil) throw new Error('timeout');
    const u = new URL(url);
    const i = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    if (u.pathname !== '/seating-batch') return new Response(JSON.stringify({ rounds: {} }), { status: 200 });
    const presents = nodes.map((_, k) => k).filter((k) => k !== me).map(presentOf);
    const l = lists.find((x) => x.by.includes(i) && now >= (x.at ?? CLOSE));
    const sig = l ? { node: toHex(nodes[i].pubkey), seated: hx(l.seated), signature: toHex(signSeating({ roundId: rid, role: ROLE, seated: l.seated.map((k) => nodes[k].pubkey) }, signer(nodes[i]))) } : null;
    const out = {}; for (const h of u.searchParams.get('rounds').split(',')) out[h] = { presents, sig: { [ROLE]: sig, settlement: null }, cert: { game: null, settlement: null } };
    return new Response(JSON.stringify({ rounds: out }), { status: 200 });
  };
  const logs = [];
  const round = { db, pubkey: nodes[me].pubkey, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null) };
  const agent = seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(nodes[me]), fetcher, nowMs: () => now, log: (x) => logs.push(x),
    verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } } });
  const tick = async (at) => { now = at; await agent.tick(); if (agent.settled) await agent.settled(); };
  const mine = () => { const m = agent.mySignature(rid, ROLE); return m ? m.seated : null; };
  return { agent, rid, tick, mine, logs };
}
const run = async (f, ds) => { for (const d of ds) await f.tick(CLOSE + d); };
const L = [0, 1, 2, 3, 4, 5, 6];
const trail = (f) => f.logs.slice(-12).join('\n');

test('#5854 a member blind across the close signs no seating of only itself; once it reads, it signs the seating the others signed', async () => {
  // node 3 is blind until 3 s after the close; the six other members (0, 1, 2, 4, 5, 6) signed L, which seats it
  const f = fixture({ me: 3, blindUntil: CLOSE + 3000, lists: [{ seated: L, by: [0, 1, 2, 4, 5, 6], at: CLOSE + 2000 }] });
  await run(f, [-50000, -15000, 1000]);
  assert.notDeepEqual(f.mine(), hx([3]), 'blind at the close: no seating of only itself is signed:\n' + trail(f));
  await run(f, [5000, 20000, 40000, 70000, 100000]);
  assert.deepEqual(f.mine(), hx(L), 'it signs L once it reads the PRESENTs:\n' + trail(f));
});

test('#5854 blind across the close with no list signed yet: it signs the seating of the PRESENTs it reads late', async () => {
  const f = fixture({ me: 3, blindUntil: CLOSE + 3000 });
  await run(f, [-50000, -15000, 1000, 5000, 20000, 40000, 70000, 100000]);
  assert.deepEqual(f.mine(), hx(L), 'the top 7 of the PRESENTs read late:\n' + trail(f));
});

test('#5854 a member that never reads anyone before the start signs nothing (no seating below the threshold)', async () => {
  const f = fixture({ me: 3, blindUntil: CLOSE + 1e9 });
  await run(f, [-50000, -15000, 1000, 5000, 20000, 40000, 100000]);
  assert.equal(f.mine(), null, 'nothing signed:\n' + trail(f));
});
