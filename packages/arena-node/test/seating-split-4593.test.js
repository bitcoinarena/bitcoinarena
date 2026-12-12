// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SEATINGS SPLIT UNDER DELAY (kanban #4593, measured 2026-12-12 on the live seats, RPS v16 table 35d48016, protocol 40): every drawn seat
// signed the same seating of 7 (9 present of 9 drawn), but the signatures reached each seat late and each a different subset by seating_close
// + 20 s; each seat then called the members it had not heard "silent" and re-signed a different smaller seating (b1 dropped 6, b2 4, the
// others 5) - no seating gathered its signatures, no certificate stood, nothing could be entered.
// Nine live seats, all hear all PRESENTs before the close; after the close, until close + 25 s, seat i does not hear the seating signatures
// of two other seats (a different pair for each); afterwards everybody hears everybody.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { decodeSeatingCertificate, verifySeating } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const START = 60500n;
const NOW = Number(START) - 150000;
const CLOSE = Number(START - 120000n);

async function splitNet({ protocolVersion = 40, missing = (i) => [(i + 1) % 9, (i + 3) % 9], lateUntil = CLOSE + 25000 } = {}) {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START, protocolVersion };
  const bytes = encodeRoundContract(c);
  const rid = roundIdOf(c);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const net = { now: NOW, rid, agents: new Map(), logs: new Map() };
  const fetcherOf = (from) => async (url, init = {}) => {
    const u = new URL(url);
    const to = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    const a = net.agents.get(to);
    if (!a) return new Response('down', { status: 503 });
    // after the close and until `lateUntil`, `from` does not reach the seats it misses (their signatures come late to it), nor they it
    if (net.now >= CLOSE && net.now < lateUntil && (missing(from).includes(to) || missing(to).includes(from))) return new Response('slow', { status: 503 });
    if (u.pathname === '/presents') { const r = a.takePresents(new Uint8Array(await new Response(init.body).arrayBuffer())); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 }); }
    if (u.pathname === '/seating-batch') return new Response(JSON.stringify(a.batchOf(u.searchParams.get('rounds').split(','))), { status: 200 });
    if (u.pathname === '/seating') { const b = new Uint8Array(await new Response(init.body).arrayBuffer()); const r = a.keepCert(rid, decodeSeatingCertificate(b).role, b); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 }); }
    return new Response('no', { status: 404 });
  };
  for (let i = 0; i < 9; i++) {
    const n = nodes[i];
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
    db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
    const round = { db, pubkey: n.pubkey, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null) };
    const logs = []; net.logs.set(i, logs);
    net.agents.set(i, seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(n), fetcher: fetcherOf(i), nowMs: () => net.now,
      verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }, log: (l) => logs.push(l) }));
  }
  net.tickAll = async (times = 1) => { for (let k = 0; k < times; k++) for (const a of net.agents.values()) await a.tick(); };
  net.check = (role) => ({ roundId: rid, role, drawn: drawn.map((e) => e.pubkey), slots: 7, verify: (s, m, k) => schnorr.verify(s, m, k), listsPresent: true });
  net.certs = (role) => [...net.agents.values()].map((a) => a.certOf(rid, role)).filter(Boolean);
  return net;
}

test('#4593 nine seats sign the same seating; signatures late to each a different pair past close + 20 s -> a certificate still forms, one seating for all', async () => {
  const net = await splitNet();
  await net.tickAll(2);                       // PRESENTs exchanged
  net.now = CLOSE + 1000; await net.tickAll(2);   // everyone signs; each misses two others' signatures
  net.now = CLOSE + 21000; await net.tickAll(2);  // past close + 20 s: the silent rule applies
  for (let t = 30000; t <= 90000; t += 5000) { net.now = CLOSE + t; await net.tickAll(1); }   // everybody hears everybody again (before the start)
  const resigned = [...net.logs.entries()].filter(([, l]) => l.some((x) => /re-signed the seating of \d+ past/.test(x))).map(([i]) => i);
  for (const role of ['game', 'settlement']) {
    const certs = net.certs(role);
    assert.ok(certs.length > 0, `${role}: no certificate stands (seats that re-signed past "silent" members: ${resigned.join(', ')})\n` + [...net.logs.entries()].map(([i, l]) => `seat ${i}: ` + l.filter((x) => /signed the seating|re-signed/.test(x)).join(' | ')).join('\n'));
    for (const cert of certs) assert.equal(verifySeating(Buffer.from(cert, 'hex'), net.check(role)).ok, true);
  }
});
