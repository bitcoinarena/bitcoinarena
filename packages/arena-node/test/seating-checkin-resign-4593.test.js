// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CHECK-IN SIGNS A SECOND SEATING UNDER THE SAME RULE AS ANY ROUND (kanban #4593, §5A.7 "The new seats sign SEATING(check-in round_id, role,
// seated list) under every rule below" - and the rule below is #738's second signature). Measured 2026-12-14 00:15Z-01:10Z on the live seats: at the
// 12-14 RPS tables' seatings the seats had signed different lists, and no check-in after it ever moved a seat - resign() returned at every check-in -
// so the tables stayed unseated and no RPS round could be entered.
// Here: a table seated by nodes 0-6; node 6 is gone (no PRESENT, unreachable) at the next quarter's check-in. This seat (node 0) holds node 7's
// PRESENT only after the close, so it first signs the reserve node 8 in; nodes 1-5 sign node 7 in (a seating after this seat's). Once node 7's
// PRESENT and their signatures are in hand, before the check-in starts, this seat signs their seating - as #738 has any seat do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signPresent, signSeating, encodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const RPS_V2 = fromHex('a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea');
const ROLE = 'settlement';

test('#4593 at a check-in a seat whose seating others left re-signs the seating they signed, before the check-in starts', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const series = new Uint8Array(32).fill(0x7e);
  const base = { ...contractFor([]), gameId: RPS_V2, protocolVersion: 2, seriesId: series, nodes: [], gameVerifySlots: 7, settlementSlots: 7 };
  const Q = 900000n, period = 8000n, t0 = 100n * Q;
  const c0 = { ...base, roundIndex: 0, startTimeMs: t0, entryCloseMs: t0 + 600000n };
  const index = Number(Q / period) + 1;
  const cIn = { ...base, roundIndex: index, startTimeMs: t0 + BigInt(index) * period, entryCloseMs: t0 + BigInt(index) * period + 600000n };
  const rows = new Map();
  for (const c of [c0, cIn]) { const b = encodeRoundContract(c); rows.set(toHex(roundIdOf(c)), b); db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(roundIdOf(c), b); }
  const rid0 = roundIdOf(c0), ridIn = roundIdOf(cIn);
  const close = Number(cIn.startTimeMs) - 120000;
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const me = nodes[0], gone = nodes[6];
  const theirs = [...nodes.slice(0, 6), nodes[7]];                 // the seating nodes 1-5 sign: node 7 in for node 6
  const presentOf = (n) => toHex(signPresent({ roundId: ridIn, role: ROLE, nodePubkey: n.pubkey }, signer(n)));
  let now = close - 50000, lateDone = false;
  const fetcher = async (url) => {
    const u = new URL(url);
    if (url.startsWith(gone.endpoint)) throw new Error('nobody home');
    const i = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    if (u.pathname !== '/seating-batch') return new Response(JSON.stringify({ rounds: {} }), { status: 200 });
    // before the close the peers hand no PRESENT of node 7 to this seat; after it they hand it, and nodes 1-5 their signature over `theirs`
    const late = now >= close + 3000;
    const presents = [...nodes.slice(1, 6), nodes[8], ...(late ? [nodes[7]] : [])].map((n) => ({ role: ROLE, node: toHex(n.pubkey), present: presentOf(n) }));
    const sig = late && i >= 1 && i <= 5 ? { node: toHex(nodes[i].pubkey), seated: theirs.map((n) => toHex(n.pubkey)),
      signature: toHex(signSeating({ roundId: ridIn, role: ROLE, seated: theirs.map((n) => n.pubkey) }, signer(nodes[i]))) } : null;
    if (late) lateDone = true;
    const out = {}; for (const h of u.searchParams.get('rounds').split(',')) out[h] = { presents, sig: { game: null, [ROLE]: sig }, cert: { game: null, [ROLE]: null } };
    return new Response(JSON.stringify({ rounds: out }), { status: 200 });
  };
  const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
  const logs = [];
  const round = { db, pubkey: me.pubkey, get: (id) => (rows.has(toHex(id)) ? { contract: rows.get(toHex(id)) } : null) };
  const agent = seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(me), verify, fetcher, nowMs: () => now, log: (l) => logs.push(l),
    contractOf: () => null, tableEndOf: () => ({ index: 959, closeMs: t0 + 86400000n }) });
  // the table seated by nodes 0-6
  const seat7 = nodes.slice(0, 7), keys = seat7.map((n) => n.pubkey);
  assert.equal(agent.keepCert(rid0, ROLE, encodeSeatingCertificate({ roundId: rid0, role: ROLE, seated: keys,
    signatures: seat7.map((n) => ({ nodePubkey: n.pubkey, signature: signSeating({ roundId: rid0, role: ROLE, seated: keys }, signer(n)) })) })).ok, true);
  const tick = async (at) => { now = at; await agent.tick(); if (agent.settled) await agent.settled(); };
  await tick(close - 50000); await tick(close - 15000); await tick(close + 1000);
  const first = agent.mySignature(ridIn, ROLE);
  assert.ok(first, 'a check-in seating was signed: ' + logs.slice(-4).join(' | '));
  assert.deepEqual(first.seated, [...nodes.slice(0, 6), nodes[8]].map((n) => toHex(n.pubkey)), 'first: node 8 in, node 7 not yet held');
  for (const d of [5000, 10000, 20000, 30000]) await tick(close + d);
  assert.ok(lateDone);
  const now2 = agent.mySignature(ridIn, ROLE);
  assert.deepEqual(now2.seated, theirs.map((n) => toHex(n.pubkey)), 'this seat re-signs the seating nodes 1-5 signed (node 7 in):\n' + logs.filter((x) => /seating|check-in/.test(x)).slice(-6).join('\n'));
  // AND NODE 7 NEVER SIGNS IT (it has no agent here): WITHHELD_SIG_MS after the re-sign this seat leaves node 7 out (#1509) - that step is the seating it
  // signed first, so its first signature is its current one again, none new (kanban #5860, RULED 2026-12-19 c16974: a signature does not expire)
  await tick(close + 45000);
  const now3 = agent.mySignature(ridIn, ROLE);
  assert.deepEqual(now3.seated, first.seated, 'back on its first seating, node 7 left out');
  assert.equal(now3.signature, first.signature, 'with its first signature');
});

// A TABLE ITS FIRST ROUND NEVER SEATED (kanban #4593, measured 2026-12-14 05:00Z): the 12-14 RPS table b8966a7a held no certificate of round 0 - its
// seats had signed different lists - and at every check-in after it all seven held 18 PRESENTs and signed nothing: a check-in moved only a gone
// member of a seating, and there was none. §5A.7: "If the seats do not meet, nothing changes and the next check-in tries again" - a check-in of a
// table with no seating seats it as its first round would, from the PRESENTs held.
test('#4593 a check-in of a table its first round never seated seats it from the PRESENTs held', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const series = new Uint8Array(32).fill(0x7d);
  const base = { ...contractFor([]), gameId: RPS_V2, protocolVersion: 2, seriesId: series, nodes: [], gameVerifySlots: 7, settlementSlots: 7 };
  const Q = 900000n, period = 8000n, t0 = 100n * Q;
  const c0 = { ...base, roundIndex: 0, startTimeMs: t0, entryCloseMs: t0 + 600000n };
  const index = Number(Q / period) + 1;
  const cIn = { ...base, roundIndex: index, startTimeMs: t0 + BigInt(index) * period, entryCloseMs: t0 + BigInt(index) * period + 600000n };
  const rows = new Map();
  for (const c of [c0, cIn]) { const b = encodeRoundContract(c); rows.set(toHex(roundIdOf(c)), b); db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(roundIdOf(c), b); }
  const ridIn = roundIdOf(cIn), close = Number(cIn.startTimeMs) - 120000;
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const presentOf = (n) => toHex(signPresent({ roundId: ridIn, role: ROLE, nodePubkey: n.pubkey }, signer(n)));
  const fetcher = async (url) => {
    const u = new URL(url);
    if (u.pathname !== '/seating-batch') return new Response(JSON.stringify({ rounds: {} }), { status: 200 });
    const presents = nodes.slice(1).map((n) => ({ role: ROLE, node: toHex(n.pubkey), present: presentOf(n) }));
    const out = {}; for (const h of u.searchParams.get('rounds').split(',')) out[h] = { presents, sig: { game: null, [ROLE]: null }, cert: { game: null, [ROLE]: null } };
    return new Response(JSON.stringify({ rounds: out }), { status: 200 });
  };
  let now = close - 50000;
  const round = { db, pubkey: nodes[0].pubkey, get: (id) => (rows.has(toHex(id)) ? { contract: rows.get(toHex(id)) } : null) };
  const agent = seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(nodes[0]), fetcher, nowMs: () => now, contractOf: () => null, tableEndOf: () => ({ index: 959, closeMs: t0 + 86400000n }),
    verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } } });
  for (const at of [close - 50000, close - 15000, close + 1000, close + 5000]) { now = at; await agent.tick(); if (agent.settled) await agent.settled(); }
  const m = agent.mySignature(ridIn, ROLE);
  assert.ok(m, 'the check-in signs a seating');
  assert.deepEqual(m.seated, nodes.slice(0, 7).map((n) => toHex(n.pubkey)), 'the first seven of the draw that checked in');
});
