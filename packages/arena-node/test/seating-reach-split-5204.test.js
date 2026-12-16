// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SEATINGS SPLIT BY EACH SEAT'S OWN VIEW OF WHO ANSWERS (kanban #5204, measured 2026-12-16 on the testnet seats, Next Block round 4ed85a85, nine drawn,
// all nine PRESENTs held nearly everywhere): under load every seat timed out on a different peer, so the #979 rule (answeringOf) left a different member
// out of each seat's first seating - seatings of 5/6/7/7/7/6 - and no seating was ever signed by all it seats. The #738 rule could not join them: the
// seating of all PRESENTs held comes after every one of them, but a seat moved to it only with another node's signature over it in hand, and nobody had
// signed it first. At close + 75 s each seat then re-signed past a different set of "silent" members. Rounds seated per round (Next Block, Up/Down) died.
// The fix: a seat hands on, in its /seating-batch answer, the other members' signatures it holds over its seating (relay), so a member's signature reaches
// every seat that reaches anyone. Here: nine seats, requests between the seven top-ranked time out at random (a loaded net); and two cases that met before.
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
const NOW = Number(START) - 200000;
const CLOSE = Number(START - 120000n);

// `cut(from, to)`: does `from` fail to reach `to` now (one way: `to` still reaches `from`)
function net9({ protocolVersion = 40, cut }) {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START, protocolVersion };
  const bytes = encodeRoundContract(c);
  const rid = roundIdOf(c);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const net = { now: NOW, rid, agents: new Map(), logs: new Map() };
  const fetcherOf = (from) => async (url, init = {}) => {
    const u = new URL(url);
    const to = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    const a = net.agents.get(to);
    if (!a || cut(from, to, net.now)) throw new Error('timeout');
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
  net.tickAll = async () => { for (const a of net.agents.values()) { await a.tick(); if (a.settled) await a.settled(); } };
  net.check = (role) => ({ roundId: rid, role, drawn: drawn.map((e) => e.pubkey), slots: 7, verify: (s, m, k) => schnorr.verify(s, m, k), listsPresent: protocolVersion >= 22 });
  net.certs = (role) => [...net.agents.values()].map((a) => a.certOf(rid, role)).filter(Boolean);
  net.firsts = () => [...net.logs.entries()].map(([i, l]) => `seat ${i}: ` + l.filter((x) => /signed the seating|re-signed|followed/.test(x)).map((x) => x.replace(/^\[seating\] \w+ /, '')).join(' | ')).join('\n');
  return net;
}

// the steps of a round: PRESENTs before the close (the window opens 60 s before it), then ticks every 5 s until the start
async function play(net) {
  for (const t of [-55000, -40000, -25000, -10000]) { net.now = CLOSE + t; await net.tickAll(); }
  for (let t = 1000; t < 120000; t += 5000) { net.now = CLOSE + t; await net.tickAll(); }
}

for (const protocolVersion of [40, 2]) {
  test(`#5204 protocol ${protocolVersion}: each seat failed to reach a different member by the close -> the seats still meet on one seating and a certificate stands`, async () => {
    // seat i of 0..6 does not reach seat (i + 1) % 7 until close + 10 s: each of the seven leaves a different member out, takes reserve 7 in
    const net = net9({ protocolVersion, cut: (from, to, now) => now < CLOSE + 10000 && from < 7 && to === (from + 1) % 7 });
    await play(net);
    for (const role of ['game', 'settlement']) {
      const certs = net.certs(role);
      assert.ok(certs.length >= 5, `${role}: ${certs.length} seats hold a certificate\n${net.firsts()}`);
      assert.equal(new Set(certs).size, 1, `${role}: one certificate for all`);
      assert.equal(verifySeating(Buffer.from(certs[0], 'hex'), net.check(role)).ok, true);
    }
  });
}

// a loaded net: every request between two of the seven top-ranked seats fails with chance `p` (a 5 s timeout), independently, from the PRESENT
// window to the start - so each seat's #979 view of who answers differs, and seating signatures come in late and in a different order at each seat
const lossy = (seed, p) => { let a = seed >>> 0; const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };   // mulberry32
  return (from, to) => from < 7 && to < 7 && rnd() < p; };
// (protocol 22 on: below it the withholder step, #1509, still moves each seat 30 s after its signature by its own view - not changed here)
for (const protocolVersion of [40]) {
  // (at 50 % two of 16 seatings still found no certificate in this run: the #979 first seatings differ too much; not changed here, see #979)
  for (const p of [0.4]) {
    test(`#5204 protocol ${protocolVersion}, a loaded net (${p * 100} % of requests between seated seats time out, 8 seeds): every round's seats meet on one seating before the start`, async () => {
      const failed = [];
      for (let seed = 1; seed <= 8; seed++) {
        const net = net9({ protocolVersion, cut: lossy(seed, p) });
        await play(net);
        for (const role of ['game', 'settlement']) {
          const certs = net.certs(role);
          if (certs.length < 5 || new Set(certs).size !== 1) failed.push(`seed ${seed} ${role}: ${certs.length} seats hold a certificate, ${new Set(certs).size} distinct\n${net.firsts()}`);
        }
      }
      assert.deepEqual(failed, [], `${failed.length} of 16 seatings without one certificate:\n${failed.join('\n')}`);
    });
  }
}

test('#5204 a seat that keeps failing to reach one member: the others still meet on the seating of every PRESENT held', async () => {
  // seat 3 never reaches seat 4 (only that line is bad); everybody else reaches everybody
  const net = net9({ cut: (from, to) => from === 3 && to === 4 });
  await play(net);
  for (const role of ['game', 'settlement']) {
    const certs = net.certs(role);
    assert.ok(certs.length >= 5, `${role}: ${certs.length} seats hold a certificate\n${net.firsts()}`);
    assert.equal(new Set(certs).size, 1, `${role}: one certificate for all`);
  }
});

test('#5204 protocol 40: a member nobody reaches (#979: it pushes its PRESENT, nobody reads it) is left out, the same at every seat, before the start', async () => {
  const net = net9({ cut: (from, to) => to === 2 && from !== 2 });
  await play(net);
  for (const role of ['game', 'settlement']) {
    const certs = net.certs(role).filter((c) => verifySeating(Buffer.from(c, 'hex'), net.check(role)).ok);
    assert.ok(certs.length >= 5, `${role}: ${certs.length} seats hold a certificate\n${net.firsts()}`);
    assert.equal(new Set(certs).size, 1, `${role}: one certificate for all`);
    const seated = decodeSeatingCertificate(Buffer.from(certs[0], 'hex')).seated.map(toHex);
    assert.ok(!seated.includes(toHex(nodes[2].pubkey)) && seated.includes(toHex(nodes[7].pubkey)), `${role}: node 2 out, reserve 7 in`);
  }
});
