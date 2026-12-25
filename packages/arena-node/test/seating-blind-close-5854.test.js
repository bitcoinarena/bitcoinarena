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
import { signPresent, signSeating, signSeatingBound, signSeen, encodeJustification, justificationHash, verifySeating, decodeSeatingCertificate, seatingId as seatingIdFn } from '../../arena-protocol/src/seating.js';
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

// THE 12-19 CASE REPLAYED: nine rounds (OPR day round, Up/Down 00:15 x2, five 00:00Z rounds - here two rounds of one start; each shows the bug by itself), nine drawn seats, threshold
// 5 of 7. As measured: the blind seat (2fca, 4th in the draw - here node 3) signs its PRESENTs early and the others read them, but from then on it
// reads nobody and nobody's PRESENT reaches it until `back` after the close; one seat (ba8f - node 5) cannot reach it at all and leaves it out (#979),
// so it signs the seating with the reserve in; one drawn seat (fefa - node 8) is down. Before the fix the blind seat signed the seating of 1 in every
// round, the others split over the seating with it and the one without, and no certificate formed; now every round ends with one at every live seat.
// `mute` (kanban #5860): the blind seat reads everyone, but until `back` after the close nothing of it goes out - its POSTs fail and the others read its
// PRESENT but never its signature (a silent member to them) - so it signs and can certify the seating with itself in while the others move past it
function replay({ blind = 3, cut = 5, dead = 8, back, protocolVersion = 22, rounds = 2, mute = false }) {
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
    if (mute && dark && (to === blind ? (from === cut || u.pathname !== '/seating-batch') : (from === blind && u.pathname !== '/seating-batch'))) throw new TypeError('fetch failed');
    if (!mute && dark && (from === blind || (to === blind && (from === cut || u.pathname !== '/seating-batch')))) throw new TypeError('fetch failed');
    if (dark && to === blind) {
      const body = a.batchJsonOf(u.searchParams.get('rounds').split(','));
      if (!mute) return new Response(body, { status: 200 });
      const j = JSON.parse(body);
      for (const r of Object.values(j.rounds)) { r.sig = { game: null, settlement: null }; delete r.relay; r.cert = { game: null, settlement: null }; }
      return new Response(JSON.stringify(j), { status: 200 });
    }
    if (u.pathname === '/presents') { const r = a.takePresents(new Uint8Array(await new Response(init.body).arrayBuffer())); return new Response(JSON.stringify(r), { status: r.ok ? 201 : 400 }); }
    if (u.pathname === '/seating-batch') return new Response(a.batchJsonOf(u.searchParams.get('rounds').split(',')), { status: 200 });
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
  net.cs = cs; net.drawn = drawn;
  return net;
}
// back at close + 4 s: the 12-19 case (blind until just after the close). Back at close + 90 s, past the silent grace: the members split A/B and one that
// moved B -> A by #738 is pointed back at B - it takes its first B signature up again (a signature does not expire, kanban #5860), the reserve counts it
// and joins B
// (kanban #5860: back at close + 90 s, the blind seat - seated in no certificate - has every peer resting from its failed reads until after the start; the
// seated members and the reserve hold the certificate before the start, the blind seat once it reads them again)
for (const back of [4000, 90000]) {
  test(`#5854 the 12-19 case replayed: a seat blind across the close (back at close + ${back / 1000} s) - both batched rounds end with a certificate at every seat`, async () => {
    const net = replay({ back });
    await net.run(118000);
    const every = (skip) => { for (const c of net.cs) for (const role of ['game', 'settlement']) {
      const at = [...net.agents.keys()].filter((i) => i !== skip).map((i) => net.seated(i, c, role));
      assert.ok(at.every((x) => x && x === at[0]), `${role} round ${c.startTimeMs}: ${JSON.stringify(at)}`);
    } };
    if (back > 75000) { every(3); await net.run(240000); }
    for (const c of net.cs) for (const role of ['game', 'settlement']) {
      const at = [...net.agents.keys()].map((i) => net.seated(i, c, role));
      assert.ok(at.every((x) => x && x === at[0]), `${role} round ${c.startTimeMs}: ${JSON.stringify(at)}\n` + [3, 5, 0].map((i) => net.logs.get(i).filter((l) => /seating\] [0-9a-f]{16} game/.test(l)).slice(-4).join('\n')).join('\n--\n'));
    }
    assert.ok(!net.logs.get(3).some((l) => /signed the seating of 1 /.test(l)), 'the blind seat never signs a seating of only itself');
    for (const l of net.logs.values()) assert.ok(l.every((x) => !/two seatings/.test(x)), 'no equivocation seen');
  });
}

// A SIGNATURE OVER A SEATING DOES NOT EXPIRE (kanban #5860, RULED 2026-12-19 c16974): it says "this member accepts this seating for this round" whatever the
// member signs afterwards. (a) a member whose next step is a seating it signed already takes that one up again as its current one, no new signature;
// (b) whoever counts signatures over a seating (the reserve's joinLate, the certificate) counts every valid one held or relayed, first or latest;
// a member serves every seating it signed; two certificates that both gather every signature: the lower list hash stands at every seat (#4891 rule 4).
const idOf = (c, role, list) => toHex(seatingIdOf(roundIdOf(c), role, list));
const seatingIdOf = (rid, role, list) => seatingIdFn({ roundId: rid, role, seated: list.map((k) => nodes[k].pubkey) });
const B = [0, 1, 2, 4, 5, 6, 7];
test('#5860 the 12-19 replay, blind to close + 90 s: the A -> B -> A member steps back to B with its first B signature, the reserve counts it and joins, B certifies in both batched rounds', async () => {
  const net = replay({ back: 90000 });
  await net.run(10000);
  // node 5 signs B at the close and leaves it for A by #738 in the same tick: its first B signature is the one it serves beside A (c16974 "serving")
  const firstB = net.cs.map((c) => { const h = toHex(roundIdOf(c)), r = net.agents.get(5).batchOf([h]).rounds[h];
    const m = (r.relay?.game || []).find((x) => x.node === toHex(nodes[5].pubkey) && x.seated.join(',') === hx(B).join(','));
    return r.sig.game && r.sig.game.seated.join(',') === hx(L).join(',') && m ? m.signature : null; });
  assert.ok(firstB.every(Boolean), 'node 5 (cannot reach node 3) signed B first, then A: ' + JSON.stringify(firstB));
  await net.run(118000);
  const l5 = net.logs.get(5);
  assert.ok(!l5.some((l) => /that seating is signed already/.test(l)), 'no "signed already" error loop:\n' + l5.slice(-6).join('\n'));
  net.cs.forEach((c, r) => {
    const rid = roundIdOf(c);
    const m = net.agents.get(5).mySignature(rid, 'game');
    assert.deepEqual(m.seated, hx(B), 'node 5 is back on B');
    assert.equal(m.signature, firstB[r], 'with its first B signature - none new');
    assert.equal(net.agents.get(5).sigsOf(rid, 'game').filter((x) => x.node === toHex(nodes[5].pubkey)).length, 2, 'node 5 signed two seatings in all (B, then A)');
    for (const role of ['game', 'settlement']) for (const i of [...net.agents.keys()].filter((k) => k !== 3)) assert.equal(net.seated(i, c, role), B.join(','), `seat ${i} ${role}`);
  });
  assert.ok(net.logs.get(7).some((l) => /joined late - signed the seating of 7 that 6 seated member\(s\) signed/.test(l)), 'the reserve joins B');
  assert.ok(l5.some((l) => /back on the seating of 7 it signed already - its signature over it stands, none new \(kanban #5860\)/.test(l)));
});

test('#5860 a member serves every seating it signed: node 5 hands out its signature over A beside its current one over B', async () => {
  const net = replay({ back: 90000, rounds: 1 });
  await net.run(100000);
  const c = net.cs[0], rid = roundIdOf(c), h = toHex(rid);
  const r = net.agents.get(5).batchOf([h]).rounds[h];
  assert.deepEqual(r.sig.game.seated, hx(B), 'current: B');
  const own = (r.relay?.game || []).filter((x) => x.node === toHex(nodes[5].pubkey));
  assert.deepEqual(own.map((x) => x.seated), [hx(L)], 'and its signature over A');
  assert.ok(own[0].justification && own[0].seen, 'with its justification and SEEN');
  // the batch text the door serves (kanban #5233) says the same
  assert.deepEqual(JSON.parse(net.agents.get(5).batchJsonOf([h])).rounds[h].relay, JSON.parse(JSON.stringify(r.relay)));
});

test('#5860 two certificates: the muted node 3 certifies A while the others move past it to B; once heard, every seat holds B - the later of the ordered pair', async () => {
  const net = replay({ back: 100000, rounds: 1, mute: true });
  const c = net.cs[0];
  await net.run(20000);
  assert.equal(net.seated(3, c, 'game'), L.join(','), 'node 3, muted, certifies A');
  await net.run(85000);
  assert.ok([0, 1, 2, 4, 5, 6, 7].every((i) => net.seated(i, c, 'game') === B.join(',')), 'the others certify B past the silent node 3');
  await net.run(118000);
  // A comes before B in #738's order: the later one, B, stands (c16990 point 1), taken from the two certificates alone (point 3)
  for (const role of ['game', 'settlement']) {
    const at = [...net.agents.keys()].map((i) => net.seated(i, c, role));
    assert.ok(at.every((x) => x === B.join(',')), `${role}: every seat on B: ${JSON.stringify(at)}`);
  }
});

// RULED 2026-12-19 c16990 point 3: the outcome is a function of the two certificates themselves, not of which seat is asked or when - every seat, handed
// both in either order and reading nobody, names B. (An unordered pair goes by the lower list hash: seating-leading-4891.test.js, both orders.)
test('#5860 both certificates of the ordered pair at every seat, in either arrival order, no peer read: every seat names B', async () => {
  const net = replay({ back: 100000, rounds: 1, mute: true });
  const c = net.cs[0], rid = roundIdOf(c);
  await net.run(20000);
  const certA = net.agents.get(3).certOf(rid, 'game');
  await net.run(85000);
  const certB = net.agents.get(0).certOf(rid, 'game');
  assert.ok(certA && certB && certA !== certB);
  for (const first of ['A', 'B']) {
    const fresh = replay({ back: 100000, rounds: 1, mute: true });
    for (const [i, a] of fresh.agents) {
      const order = (i % 2 === 0) === (first === 'A') ? [certA, certB] : [certB, certA];
      for (const x of order) a.keepCert(rid, 'game', Buffer.from(x, 'hex'));
      assert.equal(fresh.seated(i, c, 'game'), B.join(','), `seat ${i}, ${order[0] === certA ? 'A then B' : 'B then A'}:\n` + fresh.logs.get(i).slice(-2).join('\n'));
    }
  }
});

test('#5943 keepSig skips verifyJustification for a held identical row, still keeps SEEN, and checks no other justification beside it (#7440)', async () => {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START, entryCloseMs: START + 600000n, protocolVersion: 22 };
  const bytes = encodeRoundContract(c), rid = roundIdOf(c), rh = toHex(rid);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const S = [0, 1, 2, 4, 5, 6, 7].map((i) => nodes[i].pubkey);
  const T = [0, 1, 2, 3, 4, 5, 6].map((i) => nodes[i].pubkey);
  const jBytes = encodeJustification({ of: S, seated: T, member: nodes[2].pubkey, signature: signSeatingBound({ roundId: rid, role: ROLE, seated: T }, signer(nodes[2])), bound: justificationHash(null) });
  const sig1 = signSeatingBound({ roundId: rid, role: ROLE, seated: T }, signer(nodes[1]), jBytes);
  const seen1 = { present: hx([0, 1, 2, 3, 4, 5, 6]), leftOut: [], signature: toHex(signSeen({ roundId: rid, role: ROLE, seating: seatingIdFn({ roundId: rid, role: ROLE, seated: T }), present: T, leftOut: [] }, signer(nodes[1]))) };
  const tampered = Uint8Array.from(jBytes);
  tampered[tampered.length - 40] ^= 1;
  let now = CLOSE - 50000, verifies = 0, mode = 'no-seen';
  const presents = [0, 1, 2, 3, 4, 5, 6].map((k) => ({ role: ROLE, node: toHex(nodes[k].pubkey), present: toHex(signPresent({ roundId: rid, role: ROLE, nodePubkey: nodes[k].pubkey }, signer(nodes[k]))) }));
  const sigMsg = (j, seen = null) => ({ node: toHex(nodes[1].pubkey), seated: T.map(toHex), signature: toHex(sig1), justification: toHex(j), ...(seen ? { seen } : {}) });
  const fetcher = async (url) => {
    const u = new URL(url);
    const i = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
    if (u.pathname !== '/seating-batch') return new Response(JSON.stringify({ rounds: {} }), { status: 200 });
    const isP1 = i === 1;
    const body = { presents, sig: { game: null, settlement: null }, cert: { game: null, settlement: null } };
    if (isP1 && now >= CLOSE) {
      if (mode === 'no-seen') body.sig.game = sigMsg(jBytes);
      else if (mode === 'with-seen') body.sig.game = sigMsg(jBytes, seen1);
      else if (mode === 'tampered') body.relay = { game: Array.from({ length: 9 }, () => sigMsg(tampered)) };
    }
    return new Response(JSON.stringify({ rounds: { [rh]: body } }), { status: 200 });
  };
  const logs = [];
  const agent = seatingAgent({ round: { db, pubkey: nodes[0].pubkey, get: (id) => (toHex(id) === rh ? { contract: bytes } : null) },
    roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(nodes[0]), fetcher, nowMs: () => now, log: (l) => logs.push(l),
    verify: (s, m, k) => { verifies++; try { return schnorr.verify(s, m, k); } catch { return false; } } });
  await agent.tick(); if (agent.settled) await agent.settled();
  now = CLOSE + 1000;
  verifies = 0;
  await agent.tick(); if (agent.settled) await agent.settled();
  assert.equal(agent.mySignature(rid, ROLE)?.seated.join(','), T.map(toHex).join(','));
  assert.equal(verifies, 2, 'first receipt verifies justification and signature\n' + logs.join('\n'));
  assert.equal(db.prepare('SELECT 1 FROM seat_seen WHERE round_id = ? AND role = ? AND node = ?').get(rid, ROLE, toHex(nodes[1].pubkey)), undefined);

  mode = 'with-seen'; now = CLOSE + 3000; verifies = 0;
  await agent.tick(); if (agent.settled) await agent.settled();
  assert.equal(verifies, 1, 're-served identical justification skips verifyJustification and only verifies SEEN');
  assert.ok(db.prepare('SELECT 1 FROM seat_seen WHERE round_id = ? AND role = ? AND node = ?').get(rid, ROLE, toHex(nodes[1].pubkey)), 'keepSeen still ran for the held signature');

  mode = 'tampered'; now = CLOSE + 5000; verifies = 0;
  await agent.tick(); if (agent.settled) await agent.settled();
  assert.equal(verifies, 0, 'one signature a seating is kept: another justification beside it is not checked');
  assert.equal(toHex(new Uint8Array(db.prepare('SELECT justification FROM seat_sigs WHERE round_id = ? AND role = ? AND node = ?').get(rid, ROLE, toHex(nodes[1].pubkey)).justification)), toHex(jBytes), 'the one held stays');
});

test('#5943 keepSig re-verifies a held identical justification when the draw order changes or after a restart', async () => {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START, entryCloseMs: START + 600000n, protocolVersion: 22 };
  const bytes = encodeRoundContract(c), rid = roundIdOf(c), rh = toHex(rid);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
  const S = [0, 1, 2, 4, 5, 6, 7].map((i) => nodes[i].pubkey);
  const T = [0, 1, 2, 3, 4, 5, 6].map((i) => nodes[i].pubkey);
  const jBytes = encodeJustification({ of: S, seated: T, member: nodes[2].pubkey, signature: signSeatingBound({ roundId: rid, role: ROLE, seated: T }, signer(nodes[2])), bound: justificationHash(null) });
  const sig1 = signSeatingBound({ roundId: rid, role: ROLE, seated: T }, signer(nodes[1]), jBytes);
  const seen1 = { present: hx([0, 1, 2, 3, 4, 5, 6]), leftOut: [], signature: toHex(signSeen({ roundId: rid, role: ROLE, seating: seatingIdFn({ roundId: rid, role: ROLE, seated: T }), present: T, leftOut: [] }, signer(nodes[1]))) };
  const presents = [0, 1, 2, 3, 4, 5, 6].map((k) => ({ role: ROLE, node: toHex(nodes[k].pubkey), present: toHex(signPresent({ roundId: rid, role: ROLE, nodePubkey: nodes[k].pubkey }, signer(nodes[k]))) }));
  const sigMsg = (seen = null) => ({ node: toHex(nodes[1].pubkey), seated: T.map(toHex), signature: toHex(sig1), justification: toHex(jBytes), ...(seen ? { seen } : {}) });
  let now = CLOSE - 50000, verifies = 0, sendSeen = false;
  let drawIdx = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  const makeAgent = () => seatingAgent({
    round: { db, pubkey: nodes[0].pubkey, get: (id) => (toHex(id) === rh ? { contract: bytes } : null) },
    roster: { committeeFor: () => ({ ok: true, drawn: drawIdx.map((i) => ({ pubkey: nodes[i].pubkey, advert: { endpoint: nodes[i].endpoint } })) }) },
    sign: signer(nodes[0]), nowMs: () => now,
    verify: (s, m, k) => { verifies++; try { return schnorr.verify(s, m, k); } catch { return false; } },
    fetcher: async (url) => {
      const u = new URL(url);
      const i = nodes.findIndex((n) => n.endpoint === `${u.protocol}//${u.host}`);
      if (u.pathname !== '/seating-batch') return new Response(JSON.stringify({ rounds: {} }), { status: 200 });
      const body = { presents, sig: { game: i === 1 && now >= CLOSE ? sigMsg(sendSeen ? seen1 : null) : null, settlement: null }, cert: { game: null, settlement: null } };
      return new Response(JSON.stringify({ rounds: { [rh]: body } }), { status: 200 });
    },
  });

  // First receipt without SEEN under the original draw stores the row and remembers the draw
  let agent = makeAgent();
  await agent.tick(); if (agent.settled) await agent.settled();
  now = CLOSE + 1000; verifies = 0;
  await agent.tick(); if (agent.settled) await agent.settled();
  assert.equal(verifies, 2);
  assert.equal(db.prepare('SELECT 1 FROM seat_seen WHERE round_id = ? AND role = ? AND node = ?').get(rid, ROLE, toHex(nodes[1].pubkey)), undefined);

  // Swap draw positions 6 and 7: same justification bytes with valid SEEN must be re-checked, refused, not stored, and not relayed
  drawIdx = [0, 1, 2, 3, 4, 5, 7, 6, 8];
  sendSeen = true; now = CLOSE + 3000; verifies = 0;
  await agent.tick(); if (agent.settled) await agent.settled();
  assert.equal(verifies, 0, 'verifyJustification rejects the out-of-order seated list under the swapped draw before signing');
  assert.equal(db.prepare('SELECT 1 FROM seat_seen WHERE round_id = ? AND role = ? AND node = ?').get(rid, ROLE, toHex(nodes[1].pubkey)), undefined, 'SEEN is not stored under the swapped draw');
  const relayAfterSwap = JSON.parse(agent.batchJsonOf([rh])).rounds[rh].relay?.game || [];
  assert.ok(!relayAfterSwap.some((x) => x.node === toHex(nodes[1].pubkey) && x.seen), 'SEEN is not relayed under the swapped draw');

  // Restore original draw and restart (fresh in-memory draw map): first message is checked once, the next skips re-verification
  drawIdx = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  sendSeen = false;
  agent = makeAgent();
  now = CLOSE + 5000; verifies = 0;
  await agent.tick(); if (agent.settled) await agent.settled();
  assert.equal(verifies, 1, 'after restart the held justification is verified once');
  sendSeen = true; now = CLOSE + 7000; verifies = 0;
  await agent.tick(); if (agent.settled) await agent.settled();
  assert.equal(verifies, 1, 'the next receipt under the same draw skips verifyJustification and only verifies SEEN');
  assert.ok(db.prepare('SELECT 1 FROM seat_seen WHERE round_id = ? AND role = ? AND node = ?').get(rid, ROLE, toHex(nodes[1].pubkey)), 'SEEN is stored once the draw matches again');
});
