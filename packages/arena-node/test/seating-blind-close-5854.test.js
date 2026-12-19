// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE MEMBER BLIND AT THE SEATING CLOSE (kanban #5854, measured 2026-12-19 00:00Z): an overloaded seat read nobody across the close and in its first tick
// after it signed the seating of the one PRESENT it held - its own ("signed the seating of 1 (1 present of 9 drawn)") - for 9 rounds, both roles. A seating
// of fewer than the threshold opens no entries (seating.js verifySeating), and one that seats only the signer has no other member whose signature could
// ever count as #738's reason to move, so the seat never re-signed and the rounds stayed unseated all day. RULED 2026-12-19 (§5A.7): a member never signs
// a seating below the threshold; one short at the close reads the PRESENTs late (#738's late take) and signs once, its LATE FIRST SIGNATURE, as soon as it
// can - before the start, never after entry close - (i) the leading list (#4891 rule 2) if there is one, else (ii) the seating of what it holds now.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signPresent, signSeating, verifySeating, decodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const ROLE = 'game';
const START = 600500n, CLOSE = Number(START - 120000n);
const hx = (idx) => idx.map((i) => toHex(nodes[i].pubkey));

// seat `me`, blind (every read fails) until `blindUntil`; then its peers hand every drawn PRESENT and their signatures over `lists` ([{ seated, by, at }])
function fixture({ me, blindUntil, lists = [] }) {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START, entryCloseMs: START + 600000n, protocolVersion: 2 };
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

test('#5854 blind at the close with 1 of 9 PRESENTs: signs nothing, reads late, then signs the list six others signed (its leading list)', async () => {
  // node 3 is blind until 3 s after the close; the six other members (0, 1, 2, 4, 5, 6) signed L, which seats it
  const f = fixture({ me: 3, blindUntil: CLOSE + 3000, lists: [{ seated: L, by: [0, 1, 2, 4, 5, 6], at: CLOSE + 2000 }] });
  await run(f, [-50000, -15000, 1000]);
  assert.equal(f.mine(), null, 'blind at the close: nothing signed, no seating of only itself:\n' + trail(f));
  await run(f, [5000, 20000, 40000, 70000, 100000]);
  assert.deepEqual(f.mine(), hx(L), 'it signs L once it reads the PRESENTs:\n' + trail(f));
  assert.ok(f.logs.some((l) => /game: late first signature - the leading seating of 7, signed by 6 other drawn member\(s\)/.test(l)), trail(f));
});

test('#5854 blind at the close, no leading list: it signs its own seating of the PRESENTs read late (>= threshold)', async () => {
  const f = fixture({ me: 3, blindUntil: CLOSE + 3000 });
  await run(f, [-50000, -15000, 1000, 5000, 20000, 40000, 70000, 100000]);
  assert.deepEqual(f.mine(), hx(L), 'the top 7 of the PRESENTs read late:\n' + trail(f));
  assert.ok(f.logs.some((l) => /game: late first signature - the seating of 7 \(9 present of 9 drawn/.test(l)), trail(f));
});

test('#5854 never below the threshold: a member that reads nobody before the start signs nothing', async () => {
  const f = fixture({ me: 3, blindUntil: CLOSE + 1e9 });
  await run(f, [-50000, -15000, 1000, 5000, 20000, 40000, 100000, 119000]);
  assert.equal(f.mine(), null, 'nothing signed:\n' + trail(f));
});

test('#5854 no late first signature once the start lead has ended (the round started)', async () => {
  const f = fixture({ me: 3, blindUntil: Number(START), lists: [{ seated: L, by: [0, 1, 2, 4, 5, 6], at: CLOSE + 2000 }] });
  await run(f, [-50000, -15000, 1000, 60000, 119000, 120000, 125000, 140000, 200000]);
  assert.equal(f.mine(), null, 'nothing signed after the start:\n' + trail(f));
});

// THE 12-19 CASE REPLAYED: nine rounds (OPR day round, Up/Down 00:15 x2, five 00:00Z rounds - here nine rounds of one start), nine drawn seats, threshold
// 5 of 7. As measured: the blind seat (2fca, 4th in the draw - here node 3) signs its PRESENTs early and the others read them, but from then on it
// reads nobody and nobody's PRESENT reaches it until `back` after the close; one seat (ba8f - node 5) cannot reach it at all and leaves it out (#979),
// so it signs the seating with the reserve in; one drawn seat (fefa - node 8) is down. Before the fix the blind seat signed the seating of 1 in every
// round, the others split over the seating with it and the one without, and no certificate formed; now every round ends with one at every live seat.
function replay({ blind = 3, cut = 5, dead = 8, back, protocolVersion = 22, rounds = 9 }) {
  const S0 = 600500n, close = Number(S0 - 120000n);
  const cs = Array.from({ length: rounds }, (_, r) => ({ ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: S0 + BigInt(r), entryCloseMs: S0 + 600000n, protocolVersion }));
  const rows = new Map(cs.map((c) => [toHex(roundIdOf(c)), encodeRoundContract(c)]));
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const net = { now: close - 60000, agents: new Map(), logs: new Map() };
  const fetcherOf = (from) => async (url, init = {}) => {
    const u = new URL(url);
    const to = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    const a = net.agents.get(to);
    const dark = net.now < close + back;   // from the PRESENT window's opening: it holds only its own PRESENT at the close
    if (!a || to === dead) return new Response('', { status: 530 });
    if (dark && (from === blind || (to === blind && (from === cut || u.pathname !== '/seating-batch')))) throw new TypeError('fetch failed');
    if (dark && to === blind) { const j = a.batchOf(u.searchParams.get('rounds').split(',')); return new Response(JSON.stringify(j), { status: 200 }); }
    if (u.pathname === '/presents') { const r = a.takePresents(new Uint8Array(await new Response(init.body).arrayBuffer())); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 }); }
    if (u.pathname === '/seating-batch') return new Response(JSON.stringify(a.batchOf(u.searchParams.get('rounds').split(','))), { status: 200 });
    if (u.pathname === '/seating') { const b = new Uint8Array(await new Response(init.body).arrayBuffer()); const d = decodeSeatingCertificate(b); const r = a.keepCert(d.roundId, d.role, b); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 409 }); }
    return new Response('no', { status: 404 });
  };
  for (let i = 0; i < 9; i++) {
    if (i === dead) continue;
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
    for (const [h, b] of rows) db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(Uint8Array.from(Buffer.from(h, 'hex')), b);
    const round = { db, pubkey: nodes[i].pubkey, get: (id) => (rows.has(toHex(id)) ? { contract: rows.get(toHex(id)) } : null) };
    const logs = []; net.logs.set(i, logs);
    net.agents.set(i, seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(nodes[i]), fetcher: fetcherOf(i), nowMs: () => net.now,
      verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }, log: (l) => logs.push(l) }));
  }
  // every 2 s from the PRESENT window to `until` after the close
  net.run = async (until) => { while (net.now < close + until) { for (const a of net.agents.values()) { await a.tick(); if (a.settled) await a.settled(); } net.now += 2000; } };
  net.seated = (i, c, role) => {
    const cert = net.agents.get(i).certOf(roundIdOf(c), role);
    if (!cert) return null;
    const v = verifySeating(Buffer.from(cert, 'hex'), { roundId: roundIdOf(c), role, drawn: drawn.map((e) => e.pubkey), slots: 7, verify: (s, m, k) => schnorr.verify(s, m, k), listsPresent: protocolVersion >= 22 });
    assert.equal(v.ok, true, v.why);
    return v.seating.seated.map((k) => nodes.findIndex((n) => toHex(n.pubkey) === toHex(k))).join(',');
  };
  net.cs = cs;
  return net;
}
// back at close + 4 s: the 12-19 case (blind until just after the close). Back at close + 90 s, past the silent grace: the members split A/B and one that
// moved A -> B -> A ends 'signed already', so the reserve never joins B - red before and after this fix, its own card (kanban #5860)
for (const back of [4000, 90000]) {
  test(`#5854 the 12-19 case replayed: a seat blind across the close (back at close + ${back / 1000} s) - all 9 rounds end with a certificate at every seat`, { todo: back > 75000 ? 'kanban #5860' : undefined }, async () => {
    const net = replay({ back });
    await net.run(118000);
    for (const c of net.cs) for (const role of ['game', 'settlement']) {
      const at = [...net.agents.keys()].map((i) => net.seated(i, c, role));
      assert.ok(at.every((x) => x && x === at[0]), `${role} round ${c.startTimeMs}: ${JSON.stringify(at)}\n` + [3, 5, 0].map((i) => net.logs.get(i).filter((l) => /seating\] [0-9a-f]{16} game/.test(l)).slice(-4).join('\n')).join('\n--\n'));
    }
    assert.ok(!net.logs.get(3).some((l) => /signed the seating of 1 /.test(l)), 'the blind seat never signs a seating of only itself');
    for (const l of net.logs.values()) assert.ok(l.every((x) => !/two seatings/.test(x)), 'no equivocation seen');
  });
}
