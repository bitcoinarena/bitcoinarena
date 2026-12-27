// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LEADING LIST (kanban #4891, RULED 2026-12-14; measured 12-14 01:10Z on RPS table b8966a7a: six seats signed one list of 7, three others each a
// different one, and no certificate ever stood). Before the start a drawn member holding a list L signed by at least threshold - 1 other drawn members
// signs L when it could sign L itself (it holds every PRESENT L seats; L leaves out nobody present here in time above L's last seat) - once; of two
// lists the one more nodes signed, on a tie the lower hash. Of two certificates the lower list hash stands at every seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signPresent, signSeating, encodeSeatingCertificate, seatingId } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const ROLE = 'game';
const START = 600500n, CLOSE = Number(START - 120000n);
const hx = (idx) => idx.map((i) => toHex(nodes[i].pubkey));

// one seat `me`; its peers hand PRESENTs (`early` before the close, `late` from `lateAt` on) and signatures over lists (`lists` [{ seated, by, at }])
function fixture({ me, early, late = [], lateAt = CLOSE + 100000, lists = [] }) {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START, entryCloseMs: START + 600000n, protocolVersion: 2 };
  const bytes = encodeRoundContract(c), rid = roundIdOf(c);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  let now = CLOSE - 50000;
  const presentOf = (i) => ({ role: ROLE, node: toHex(nodes[i].pubkey), present: toHex(signPresent({ roundId: rid, role: ROLE, nodePubkey: nodes[i].pubkey }, signer(nodes[i]))) });
  const fetcher = async (url) => {
    const u = new URL(url);
    const i = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    if (u.pathname !== '/seating-batch') return new Response(JSON.stringify({ rounds: {} }), { status: 200 });
    const presents = [...early, ...(now >= lateAt ? late : [])].filter((k) => k !== me).map(presentOf);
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
  return { agent, rid, tick, mine, logs, certFor: (seated) => { const keys = seated.map((k) => nodes[k].pubkey);
    return encodeSeatingCertificate({ roundId: rid, role: ROLE, seated: keys, signatures: seated.map((k) => ({ nodePubkey: nodes[k].pubkey, signature: signSeating({ roundId: rid, role: ROLE, seated: keys }, signer(nodes[k])) })) }); } };
}
const run = async (f, ds) => { for (const d of ds) await f.tick(CLOSE + d); };
const L = [0, 1, 2, 3, 4, 5, 6];

test('#4891 6 + 1 + 1 + 1: a member that signed its own list re-signs the list six others signed once it holds all of its PRESENTs', async () => {
  // seat 4 holds node 6's PRESENT only late; six others (0, 1, 2, 3, 5, 6) signed L
  const f = fixture({ me: 4, early: [0, 1, 2, 3, 4, 5, 7, 8], late: [6], lateAt: CLOSE + 90000, lists: [{ seated: L, by: [0, 1, 2, 3, 5, 6], at: CLOSE + 2000 }] });
  await run(f, [-50000, -15000, 1000]);
  assert.deepEqual(f.mine(), hx([0, 1, 2, 3, 4, 5, 7]), 'first: node 7 in, node 6 not held');
  await run(f, [5000, 20000, 40000, 95000, 100000, 110000]);
  assert.deepEqual(f.mine(), hx(L), 'it follows L:\n' + f.logs.filter((x) => /seating/.test(x)).slice(-5).join('\n'));
});

test('#4891 a member missing the PRESENT of one of L\'s members does not sign L', async () => {
  const f = fixture({ me: 4, early: [0, 1, 2, 3, 4, 5, 7, 8], lists: [{ seated: L, by: [0, 1, 2, 3, 5, 6], at: CLOSE + 2000 }] });
  await run(f, [-50000, -15000, 1000, 5000, 20000, 40000, 95000, 110000]);
  assert.deepEqual(f.mine(), hx([0, 1, 2, 3, 4, 5, 7]), 'no PRESENT of node 6 here: L is not signed');
});

test('#4891 a member switches once: a second list with more signers later moves it no further', async () => {
  // L6 (six seats, node 7 left out below it) is signed by four others: seat 4 switches to it - #738 would not (L6 comes before its seating of 7).
  // Later node 6 is held and L (seven) gathers six signers: once switched, seat 4 stays.
  const L6 = [0, 1, 2, 3, 4, 5];
  const f = fixture({ me: 4, early: [0, 1, 2, 3, 4, 5, 7, 8], late: [6], lateAt: CLOSE + 50000,
    lists: [{ seated: L6, by: [0, 1, 2, 3], at: CLOSE + 2000 }, { seated: L, by: [5, 6, 0, 1, 2, 3], at: CLOSE + 50000 }] });
  await run(f, [-50000, -15000, 1000, 5000, 10000]);
  assert.deepEqual(f.mine(), hx(L6), 'switched to L6 (4 others = threshold - 1): ' + f.logs.filter((x) => /seating/.test(x)).slice(-3).join(' | '));
  await run(f, [55000, 70000, 90000, 110000]);
  assert.deepEqual(f.mine(), hx(L6), 'and stays there');
});

test('#4891 two certificates of one seating: the lower list hash stands at every seat, whichever came first', async () => {
  const A = [0, 1, 2, 3, 4, 5, 8], B = [0, 1, 2, 3, 4, 6, 7];
  const lower = (() => { const f = fixture({ me: 0, early: [] }); const id = (s) => toHex(seatingId({ roundId: f.rid, role: ROLE, seated: s.map((k) => nodes[k].pubkey) })); return id(A) < id(B) ? A : B; })();
  for (const order of [[A, B], [B, A]]) {
    const f = fixture({ me: 0, early: [] });
    await f.tick(CLOSE + 1000);
    for (const s of order) f.agent.keepCert(f.rid, ROLE, f.certFor(s));
    assert.deepEqual(f.agent.seatedFor(f.rid, ROLE), hx(lower), `order ${order === A ? 'A,B' : 'B,A'}: ` + f.logs.slice(-2).join(' | '));
  }
});
