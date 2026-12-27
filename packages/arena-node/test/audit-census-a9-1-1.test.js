// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT census a9-1-1 (P4/P5): ONE DRAWN SEAT THAT ANSWERS SLOWLY, BUT ANSWERS, HOLDS EVERY HONEST SEAT'S SEATING TICK.
// seating-agent.js tick(): step 1 posts this node's new PRESENTs to every other drawn node and awaits them all (Promise.all);
// a node whose POST /presents is not ok gets every PRESENT one after another by POST /present (`for (const p of list) await post(b, '/present', p)`).
// Only a timeout, a refusal to connect or a 502-504/530 rests a node (#791); an answer of 500 just under the 5 s timeout rests nothing.
// So one bonded node drawn beside the honest ones answers /presents 500 at once and each /present 500 after 4.9 s: a tick that signs
// N PRESENTs is held N x 4.9 s before it signs any seating, reads any batch or certifies anything - past the rounds' close and start,
// and a started round is only read (`late`), never signed: no certificate, the rounds take no entries.
// SAFE: one drawn peer's slow answers do not keep this seat from signing the seatings of the rounds it was present for.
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
const START = 600500n;
const ROUNDS = 20;
const BAD = 8;

function world({ slow }) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const byId = new Map();
  const rids = [];
  for (let i = 0; i < ROUNDS; i++) {
    const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START + BigInt(i), entryCloseMs: START + BigInt(i) + 600000n };
    const bytes = encodeRoundContract(c); const rid = roundIdOf(c);
    db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
    byId.set(toHex(rid), bytes); rids.push(rid);
  }
  const me = nodes[0];
  const round = { db, pubkey: me.pubkey, get: (id) => (byId.has(toHex(id)) ? { contract: byId.get(toHex(id)) } : null) };
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const roster = { committeeFor: () => ({ ok: true, drawn }) };
  const clock = { now: Number(START) - 150000 };     // inside the PRESENT window, 30 s before seating_close
  const presentsOf = (i, rid) => ['game', 'settlement'].map((role) => ({ role, node: toHex(nodes[i].pubkey),
    present: toHex(signPresent({ roundId: rid, role, nodePubkey: nodes[i].pubkey }, signer(nodes[i]))) }));
  let badPosts = 0;
  const fetcher = async (url, init = {}) => {
    const u = new URL(url); const i = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    if (i === BAD && slow && init.method === 'POST') {
      if (u.pathname === '/presents') return new Response('busy', { status: 500 });
      if (u.pathname === '/present') { badPosts++; clock.now += 4900; return new Response('busy', { status: 500 }); }   // answered 4.9 s later: no timeout
    }
    if (u.pathname === '/presents') return new Response('ok');
    if (u.pathname === '/present' && init.method === 'POST') return new Response('ok');
    if (u.pathname === '/seating-batch') {
      const ids = (u.searchParams.get('rounds') || '').split(',');
      const rounds = {};
      for (const h of ids) { const rid = rids.find((r) => toHex(r) === h); if (rid) rounds[h] = { presents: presentsOf(i, rid), sig: {}, cert: {} }; }
      return new Response(JSON.stringify({ rounds }));
    }
    return new Response('none here', { status: 404 });
  };
  const agent = seatingAgent({ round, roster, sign: signer(me), verify: (s, m, k) => schnorr.verify(s, m, k), fetcher, nowMs: () => clock.now });
  return { agent, clock, db, rids, badPosts: () => badPosts };
}

const run = async (w) => {
  await w.agent.tick();                                   // in the PRESENT window: PRESENTs signed and handed out
  const afterFirst = w.clock.now;
  if (w.clock.now < Number(START) - 119000) w.clock.now = Number(START) - 119000;   // honest timing: the next tick past seating_close
  else w.clock.now += 2000;                               // the next tick, whenever the first one ended
  await w.agent.tick();
  const signed = w.db.prepare("SELECT COUNT(*) AS n FROM seat_signed WHERE role = 'game'").get().n;
  return { signed, firstTickMs: afterFirst - (Number(START) - 150000) };
};

test('control: with every drawn peer answering at once, this seat signs the game seating of every round', async () => {
  const r = await run(world({ slow: false }));
  assert.equal(r.signed, ROUNDS);
});

test('a9-1-1: one drawn peer answering each POST /present 500 after 4.9 s does not keep this seat from signing its seatings', async () => {
  const w = world({ slow: true });
  const r = await run(w);
  console.log(`  FACTS: ${w.badPosts()} sequential POST /present to the slow peer; first tick held ${r.firstTickMs} ms (window 60 s, close->start 120 s); game seatings signed ${r.signed} of ${ROUNDS}`);
  assert.equal(r.signed, ROUNDS, `one slow drawn peer held the tick ${r.firstTickMs} ms: this seat signed ${r.signed} of ${ROUNDS} game seatings`);
});
