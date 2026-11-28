// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3932, spec ruling 2026-11-28 point 2: a seated node names another in its SEEN only if it also reached it - dialled its endpoint and
// got its nonce signed within the seating window. A node whose endpoint is closed still sends PRESENTs and is named in no SEEN (so the
// presence rule's ABSENT proof can form); opened again, it is seen. A node coming back (left out) is dialled at its census entry too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signPresent, verifySeating, decodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const back = (() => { const secret = new Uint8Array(32).fill(40); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: 'http://back' }; })();
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const START = 60500n;
const NOW = Number(START) - 150000;

async function seating({ closed = new Set(), withReach = true }) {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START, protocolVersion: 22 };
  const bytes = encodeRoundContract(c);
  const rid = roundIdOf(c);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  let now = NOW;
  const agents = new Map(), dialled = [];
  const fetcher = async (url, init = {}) => {
    const u = new URL(url);
    const a = agents.get(`${u.protocol}//${u.host}`);
    if (!a) return new Response('down', { status: 503 });
    if (u.pathname === '/presents') { const r = a.takePresents(new Uint8Array(await new Response(init.body).arrayBuffer())); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 }); }
    if (u.pathname === '/seating-batch') return new Response(JSON.stringify(a.batchOf(u.searchParams.get('rounds').split(','))), { status: 200 });
    if (u.pathname === '/seating') { const b = new Uint8Array(await new Response(init.body).arrayBuffer()); const r = a.keepCert(rid, decodeSeatingCertificate(b).role, b); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 409 }); }
    return new Response('no', { status: 404 });
  };
  // the dial: the node behind `at` signs the nonce unless its endpoint is closed
  const proveReach = async (at, node) => { dialled.push(at); const n = [...nodes, back].find((x) => x.endpoint === at); return !!n && toHex(n.pubkey) === node && !closed.has(at); };
  const roster = { committeeFor: () => ({ ok: true, drawn }), censusFor: () => ({ ok: true, entries: drawn, excluded: [{ pubkey: back.pubkey, advert: { endpoint: back.endpoint } }] }) };
  for (const n of nodes.slice(0, 8)) {
    const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
    db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
    const round = { db, pubkey: n.pubkey, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null), keepRoundPeers: (_i, _r, p) => p.length };
    agents.set(n.endpoint, { ...seatingAgent({ round, roster, sign: signer(n), fetcher, nowMs: () => now, verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } },
      leftOutOf: () => [toHex(back.pubkey)], ...(withReach ? { proveReach } : {}) }), db });
  }
  const all = [...agents.values()];
  for (const a of all) for (const role of ['game', 'settlement']) assert.equal(a.takePresent(signPresent({ roundId: rid, role, nodePubkey: back.pubkey }, signer(back))).ok, true);
  for (const a of all) await a.tick();
  await new Promise((ok) => setTimeout(ok, 20));                     // the dials answer
  now = Number(START - 120000n) + 1000;
  for (let i = 0; i < 3; i++) for (const a of all) await a.tick();
  const out = {};
  for (const role of ['game', 'settlement']) {
    const cert = all[0].certOf(rid, role);
    assert.ok(cert, `${role}: certified`);
    out[role] = verifySeating(Buffer.from(cert, 'hex'), { roundId: rid, role, drawn: drawn.map((e) => e.pubkey), slots: 7, verify: (s, m, k) => schnorr.verify(s, m, k), listsPresent: true });
    assert.equal(out[role].ok, true, out[role].why);
  }
  const seenLists = all.flatMap((a) => a.db.prepare('SELECT node, present FROM seat_seen').all().map((r) => ({ by: r.node, present: JSON.parse(r.present) })));
  return { out, seenLists, dialled };
}

test('an endpoint closed from outside: its PRESENTs arrive, it is named in no seat\'s SEEN; the seating itself is as before', async () => {
  const r = await seating({ closed: new Set([nodes[7].endpoint]) });
  const seven = toHex(nodes[7].pubkey);
  assert.ok(r.seenLists.length >= 7);
  for (const s of r.seenLists) if (s.by !== seven) assert.ok(!s.present.includes(seven), `seat ${s.by.slice(0, 8)} names the unreachable node`);
  for (const role of ['game', 'settlement']) {
    assert.deepEqual(r.out[role].seating.seated.map(toHex), nodes.slice(0, 7).map((n) => toHex(n.pubkey)));
    assert.ok(r.out[role].present.includes(toHex(back.pubkey)), 'the node coming back, dialled at its census entry, is seen');
  }
  assert.ok(r.dialled.includes(back.endpoint));
  assert.ok(r.dialled.length <= 8 * 9, `one dial per node per seat at most here (${r.dialled.length})`);
});

test('opened again: reached, so seen - as every node is when its endpoint answers', async () => {
  const r = await seating({});
  for (const role of ['game', 'settlement']) assert.ok(r.out[role].present.includes(toHex(nodes[7].pubkey)), 'the present reserve');
});

test('without proveReach (a harness) SEEN is what it was: every PRESENT held', async () => {
  const r = await seating({ closed: new Set(nodes.map((n) => n.endpoint)), withReach: false });
  for (const role of ['game', 'settlement']) assert.ok(r.out[role].present.includes(toHex(nodes[7].pubkey)));
});
