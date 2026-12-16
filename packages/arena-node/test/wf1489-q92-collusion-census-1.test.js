// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 collusion-census-1: a reserve's one seating signature is spent on a two-node "seating" a colluder hands it.
//
// joinLate({ everyOther: true }) (seating-agent.js, kanban #1509) lets an unseated reserve sign any seating that every other member of it signed -
// with no lower bound on its length. Seat 1 (a seated member that withholds, the #1509 shape) hands reserve 7 a signature over {1, 7} and reserve 8
// a signature over {1, 8}: each reserve signs that two-node seating at its first tick after the close (it can never be a certificate: 2 < 5), and its
// one signature is gone. The honest seats' #1509 replacement S' = S less 1, reserve 7 in, then waits WITHHELD_SIG_MS for 7, then S'' with 8 for 8, and
// seat 2 (the second colluder, seated) signs S, S', S'' but withholds the seating without the reserves: four 30 s steps, no certificate by the start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { decodeSeatingCertificate, seatingId } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const START = 60500n;
const NOW = Number(START) - 150000;
const C1 = 1, C2 = 2;

function setup({ burn }) {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START };
  const bytes = encodeRoundContract(c);
  const rid = roundIdOf(c);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const net = { now: NOW, agents: new Map(), dbs: new Map(), rid, bytes, drawn };
  const idx = (k) => nodes.findIndex((n) => toHex(n.pubkey) === k);
  const sigOver = (who, seatedIdx, role) => { const seated = seatedIdx.map((i) => nodes[i].pubkey);
    return { node: toHex(nodes[who].pubkey), seated: seated.map(toHex), signature: toHex(schnorr.sign(seatingId({ roundId: rid, role, seated }), nodes[who].secret)) }; };
  const fetcherOf = (from) => async (url, init = {}) => {
    const u = new URL(url);
    const to = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    const a = net.agents.get(to);
    if (!a) return new Response('down', { status: 503 });
    // the colluders hand no certificate to anybody
    if ((from === C1 || from === C2) && u.pathname === '/seating') return new Response('dropped', { status: 503 });
    if (u.pathname === '/presents') { const r = a.takePresents(new Uint8Array(await new Response(init.body).arrayBuffer())); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 }); }
    if (u.pathname === '/seating-batch') {
      const j = a.batchOf(u.searchParams.get('rounds').split(','));
      for (const r of Object.values(j.rounds)) {
        if (to === C1) {
          // C1 withholds its signature over every seating the honest seats sign; to a reserve it hands a two-node seating {C1, that reserve}
          const s = (role) => (burn && (from === 7 || from === 8) ? sigOver(C1, [C1, from], role) : null);
          r.sig = { game: s('game'), settlement: s('settlement') }; r.cert = { game: null, settlement: null };
        }
        if (to === C2) {
          // C2 signs as an honest seat would, but hands no signature over a seating that leaves out C1 and both reserves
          for (const role of ['game', 'settlement']) {
            const m = r.sig[role];
            if (m && ![C1, 7, 8].some((i) => m.seated.includes(toHex(nodes[i].pubkey)))) r.sig[role] = null;
          }
          r.cert = { game: null, settlement: null };
        }
      }
      return new Response(JSON.stringify(j), { status: 200 });
    }
    if (u.pathname === '/seating') {
      if (to === C1 || to === C2) return new Response('ok', { status: 201 });
      const b = new Uint8Array(await new Response(init.body).arrayBuffer()); const r = a.keepCert(rid, decodeSeatingCertificate(b).role, b);
      return new Response(JSON.stringify(r), { status: r.ok ? 201 : 409 });
    }
    return new Response('no', { status: 404 });
  };
  for (let i = 0; i < 9; i++) {
    const n = nodes[i];
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
    db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
    const round = { db, pubkey: n.pubkey, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null) };
    net.agents.set(i, seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(n), fetcher: fetcherOf(i), nowMs: () => net.now,
      verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } } }));
  }
  // C1 runs only before the close (its PRESENT is handed out); after it, only its batch door answers
  net.tick = async (afterClose) => { for (const [i, a] of net.agents) if (!(afterClose && i === C1)) await a.tick(); };
  net.report = (honest) => {
    const held = honest.filter((i) => net.agents.get(i).certOf(rid, 'settlement'));
    const roles = honest.map((i) => { const m = net.agents.get(i).mySignature(rid, 'settlement'); return `${i}:` + (m ? m.seated.map(idx).join('') : '-'); });
    return { held, roles };
  };
  return net;
}

async function run(burn) {
  const net = setup({ burn });
  await net.tick(false); await net.tick(false);
  // the seats' own tick, ARENA_SEATING_TICK_MS = 2000, from the close to the start
  for (let t = Number(START - 120000n) + 500; t < Number(START); t += 2000) { net.now = t; await net.tick(true); }
  return net.report([0, 3, 4, 5, 6, 7, 8]);
}

test('control: one withholding seated member and a second that withholds late - the honest seats still hold a certificate by the start', async () => {
  const { held, roles } = await run(false);
  assert.ok(held.length > 0, `signed: ${roles.join(' ')}`);
});

test('wf1489 q92 collusion-census-1: a reserve does not spend its one seating signature on a two-node seating a colluder hands it (no certificate can be made of it)', async () => {
  const { held, roles } = await run(true);
  const r7 = roles.find((x) => x.startsWith('7:')), r8 = roles.find((x) => x.startsWith('8:'));
  assert.ok(held.length > 0, `signed at the start: ${roles.join(' ')}; reserves ${r7} and ${r8} each signed a two-node seating with colluder 1 at their first tick after the close, `
    + 'so every #1509 replacement that takes them in waits 30 s more for a signature that never comes - no honest seat holds a settlement certificate at the start: the round takes no entries');
});
