// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TABLE NO SEATING STANDS FOR IS SEATED AT A CHECK-IN AS RULED (kanban #5108, RULED B 2026-12-16 c15289: no protocol version, no switch). The
// `if (!prior)` branch of reseatingOf against #4892 c14779 rules 1, 2 and 4, and #4900 c14820 Q1 for a table's last or only round.
// One table of 8 s rounds from 100 x 15 min: round 0, check-ins 113 (quarter 101) and 225 (quarter 102); 224 and 226 are rounds between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signPresent, signSeating, signSeatingBound, seatingCloseMs, encodeSeatingCertificate, seatingId, seenId } from '../../arena-protocol/src/seating.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const RPS_V2 = fromHex('a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea');
const nodes = Array.from({ length: 10 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const role = 'game';
const Q = 900000;
const SEVEN = [0, 1, 2, 3, 4, 5, 6];
const keys = (list) => list.map((i) => nodes[i].pubkey);
const hex = (list) => keys(list).map(toHex);

// This seat is node 0. Each round row says which nodes' PRESENTs the peers hand (`present`) and which peers sign which list (`lists`; `rid`: a
// signature made over another round's id; `attempt`: the attempt the peers answer for, #4900; `until`: the clock when their answer for it arrives;
// `cert`: a certificate the peers hand in their answer, hex).
// `only`: a round of no table; `window`: entry close after the start; `drawn`: the draw, in score order.
// `entry` on a round row: the round holds a verified entry (round.entriesOf, kanban #5206); world.lock(r) writes a verified stake lock of it.
// world.posts: every POST this seat sent, `${host}${path}`. `holds`: the seat reads the round's holds (none asked); world.onHolds(f) runs f on each read.
// `peerEntry` on a round row: the round's other seats hold a verified entry of it, which this seat's pull (kanban #5216, server.js pullRoundEntries) takes
// into its store; world.pulls: every pull asked, { rid (hex), bases, nodes (each base's node hex), counted (the keys that count, hex), lap }; world.onPull(f):
// f(rid hex) awaited inside each pull. GET /seating answers `certs[role]`
// (hex), or `cert` for `role`; world.asks: every GET /seating, `${host} ${role}`. `unwritten`: indices of check-ins this seat holds no row of, which
// contractOf builds only when handed their index (#1020).
// world.close(): the server's shutdown begins (the agent's `closing`). world.draw(n, { reach, role }): the draw is the first n nodes from here on (n a
// list: those nodes, in that order) - with `reach: false` none advertises an endpoint; `role`: that role's draw alone. world.trust(on): every signature
// verifies (a test of many rounds signs none).
function tableWorld({ indices = [0, 113, 225], protocolVersion = 2, only = false, window = 0, drawn: drawnCount = 9, holds = false, unwritten = [] } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  db.exec('CREATE TABLE stake_locks (entry_id BLOB, round_id BLOB)');
  const posts = [], asks = [];
  const rows = new Map(), rounds = {};
  for (const index of indices) {
    const start = 100 * Q + index * 8000;
    const c = { ...contractFor(keys(SEVEN)), protocolVersion, startTimeMs: BigInt(start), entryCloseMs: BigInt(start + window),
      ...(!only && { gameId: RPS_V2, seriesId: new Uint8Array(32).fill(0x51), roundIndex: index }) };
    const contract = encodeRoundContract(c), rid = roundIdOf(c);
    if (!unwritten.includes(index)) db.prepare('INSERT INTO rounds VALUES (?, ?)').run(rid, contract);
    rounds[index] = { rid, contract, start, close: Number(seatingCloseMs(c)), present: [], lists: [], unwritten: unwritten.includes(index), index };
    rows.set(toHex(rid), rounds[index]);
  }
  const drawOf = (n, { reach = true } = {}) => (Array.isArray(n) ? n.map((i) => nodes[i]) : nodes.slice(0, n)).map((x) => ({ pubkey: x.pubkey, advert: reach ? { endpoint: x.endpoint } : {} }));
  let drawn = drawOf(drawnCount), closed = false, trusted = false;
  const drawnOf = {};   // role -> that role's own draw, when a test splits them
  let now = 0;
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), out = {};
    if ((init.method || 'GET') === 'POST') posts.push(`${u.host}${u.pathname}`);
    if (u.pathname === '/seating') { const r = rows.get(u.searchParams.get('round')), of = u.searchParams.get('role'); asks.push(`${u.host} ${of}`); return Response.json({ cert: (r && (r.certs ? r.certs[of] : of === role && r.cert)) || null }); }
    if (u.pathname === '/seating-batch') {
      const i = nodes.findIndex((n) => n.endpoint === u.origin);
      for (const h of u.searchParams.get('rounds').split(',')) {
        const r = rows.get(h);
        if (r.until) now = r.until;
        const presents = r.present.filter((k) => k !== 0).map((k) => ({ role, node: toHex(nodes[k].pubkey),
          present: toHex(signPresent({ roundId: r.rid, role, nodePubkey: nodes[k].pubkey }, signer(nodes[k]))) }));
        const list = r.lists.find((l) => l.by.includes(i));
        const sign = protocolVersion >= 22 ? signSeatingBound : signSeating;
        const sig = list ? { node: toHex(nodes[i].pubkey), seated: hex(list.seated),
          signature: toHex(sign({ roundId: list.rid ?? r.rid, role, seated: keys(list.seated) }, signer(nodes[i]))) } : null;
        out[h] = { presents, sig: { [role]: sig }, cert: r.cert ? { [role]: r.cert } : {}, ...(r.attempt ? { attempt: r.attempt } : {}) };
      }
    }
    return Response.json({ rounds: out });
  };
  const logs = [], seatedCalls = [];
  let onVerify = null;   // called on each signature check: a test moves the clock in the middle of keepCert's checks
  let onHolds = null;    // called on each read of the round's holds: a test moves the clock in the middle of presigning
  const entriesOf = (id) => (rows.get(toHex(id))?.entry ? [{ entryId: new Uint8Array(32).fill(0xe1), entry: {} }] : []);
  const pulls = [];
  let onPull = null;
  const pullEntries = async (rid, { peers, counted, lap }) => {
    pulls.push({ rid: toHex(rid), bases: peers.map((p) => p.base), nodes: peers.map((p) => p.node), counted: [...counted], lap });
    if (onPull) await onPull(toHex(rid));
    const r = rows.get(toHex(rid));
    if (!r || !r.peerEntry) return false;
    r.entry = true;
    return true;
  };
  const written = (id) => { const r = rows.get(toHex(id)); return r && !r.unwritten ? r : null; };
  const round = { db, pubkey: nodes[0].pubkey, get: written, entriesOf, playersOf: (id) => ({ joined: entriesOf(id).length }) };
  const contractOf = (id, index = null) => { const r = rows.get(toHex(id)); return r && r.unwritten && index === r.index ? decodeRoundContract(r.contract) : null; };
  // restart(): a new agent on the same store, as a seat restarted
  const make = () => seatingAgent({ round, roster: { committeeFor: (id, of) => ({ ok: true, drawn: drawnOf[of] || drawn }) }, sign: signer(nodes[0]), fetcher, nowMs: () => now,
    log: (l) => logs.push(l), contractOf, onSeated: (...a) => seatedCalls.push(a), pullEntries, closing: () => closed,
    verify: (s, m, k) => { if (onVerify) onVerify(); if (trusted) return true; try { return schnorr.verify(s, m, k); } catch { return false; } },
    ...(holds && { holdsOf: () => { if (onHolds) onHolds(); return { ok: true, plan: new Map() }; } }) });
  let agent = make();
  const tick = async (...times) => { for (now of times) { await agent.tick(); await agent.settled(); } };
  const mine = (r) => agent.mySignature(r.rid, role)?.seated;
  const attempt = (r) => agent.batchOf([toHex(r.rid)]).rounds[toHex(r.rid)]?.attempt ?? 0;
  const lock = (r) => db.prepare('INSERT INTO stake_locks VALUES (?, ?)').run(new Uint8Array(32).fill(0xe2), r.rid);
  return { db, get agent() { return agent; }, rounds, tick, mine, attempt, logs, seatedCalls, posts, asks, pulls, lock, restart: () => (agent = make()), at: (ms) => { now = ms; },
    onVerify: (f) => { onVerify = f; }, onHolds: (f) => { onHolds = f; }, onPull: (f) => { onPull = f; }, close: () => { closed = true; }, draw: (n, o = {}) => { if (o.role) drawnOf[o.role] = drawOf(n, o); else drawn = drawOf(n, o); }, trust: (on) => { trusted = on; } };
}

test('#4892 rule 1: a check-in already in its start lead is never the target; the next not-started check-in is, and rounds before it stay unseated', async () => {
  const { agent, rounds, tick, mine } = tableWorld({ indices: [0, 113, 224, 225, 226] });
  const inLead = rounds[113], next = rounds[225];
  inLead.present = next.present = SEVEN;
  // this seat sees the table first inside check-in 113's start lead (after its close, before its start): it signs nothing for 113
  await tick(inLead.close + 1, inLead.start - 1, inLead.start + 1);
  assert.equal(mine(inLead), undefined, 'a round already in its start lead is not seated');
  assert.equal(agent.certOf(inLead.rid, role), null);
  // check-in 225, its lead not begun: the first seating, and a certificate stands
  await tick(next.close - 50000, next.close + 1);
  assert.deepEqual(mine(next), hex(SEVEN));
  next.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
  await tick(next.close + 5000, next.close + 10000);
  assert.ok(agent.certOf(next.rid, role), 'a certificate of check-in 225 stands');
  for (const i of [0, 113, 224]) assert.equal(agent.seatedFor(rounds[i].rid, role), null, `round ${i}, before the certificate, stays unseated`);
  assert.deepEqual(agent.seatedFor(rounds[226].rid, role), hex(SEVEN), 'the round after it is seated by it (rule 3)');
});

test('#4892 rule 2: the check-in is the normal first seating - its own PRESENTs; round 0\'s signatures are not counted', async () => {
  const { agent, rounds, tick, mine } = tableWorld();
  const first = rounds[0], next = rounds[113];
  // round 0 split: this seat and nodes 1-3 sign the seven, nodes 4-6 nothing - no certificate (every seated member signs one)
  first.present = SEVEN;
  first.lists = [{ by: [1, 2, 3], seated: SEVEN }];
  await tick(first.close - 50000, first.close + 1000, first.close + 5000, first.start + 1);
  assert.equal(agent.sigsOf(first.rid, role).length, 4);
  assert.equal(agent.certOf(first.rid, role), null, 'round 0 never got a certificate');
  // check-in 113: the same seven check in; nodes 1-6 hand signatures over the seven made for round 0 - counted, they would certify it
  next.present = SEVEN;
  next.lists = [{ by: [1, 2, 3, 4, 5, 6], seated: SEVEN, rid: first.rid }];
  await tick(next.close - 50000, next.close + 1000, next.close + 5000, next.close + 10000);
  assert.deepEqual(mine(next), hex(SEVEN), 'the draw\'s first seven of the check-in\'s PRESENTs');
  assert.equal(agent.sigsOf(next.rid, role).length, 1, 'only this seat\'s own signature: round 0\'s are for another round');
  assert.equal(agent.certOf(next.rid, role), null, 'nothing of round 0 counts');
  // nodes 1-6 sign the check-in's own seating: every seated member signed, a certificate stands
  next.lists = [{ by: [1, 2, 3, 4, 5, 6], seated: SEVEN }];
  await tick(next.close + 15000, next.close + 20000);
  assert.ok(agent.certOf(next.rid, role), 'the check-in seats the table');
});

test('#4892 rule 2: #4891\'s convergence - one switch to the leading list before the start, and no second', async () => {
  const { rounds, tick, mine, logs } = tableWorld();
  const next = rounds[113];
  // node 6's PRESENT reaches this seat only after the close: it signs the seven of 0-5 and 7; nodes 1-4 sign L6, the six of 0-5 (threshold - 1 = 4
  // others; L6 comes before this seat's seating, so #738 does not move it - #4891 does)
  const L6 = [0, 1, 2, 3, 4, 5];
  next.present = [0, 1, 2, 3, 4, 5, 7, 8];
  await tick(next.close - 50000, next.close - 15000, next.close + 1000);
  assert.deepEqual(mine(next), hex([0, 1, 2, 3, 4, 5, 7]));
  next.lists = [{ by: [1, 2, 3, 4], seated: L6 }];
  await tick(next.close + 5000, next.close + 10000);
  assert.deepEqual(mine(next), hex(L6), 'this seat followed the leading list L6');
  // later node 6 is held and the seven gather six signers: switched once, this seat stays
  next.present = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  next.lists = [{ by: [1, 2, 3, 4, 5, 6], seated: SEVEN }];
  await tick(next.close + 55000, next.close + 70000, next.close + 90000, next.close + 110000);
  assert.deepEqual(mine(next), hex(L6), 'and stays there');
  assert.equal(logs.filter((l) => /followed the leading seating/.test(l)).length, 1, 'one switch (#4891)');
});

test('#4892 rule 2: the 75 s silent grace - a silent member is left out at close + 75 s, not before', async () => {
  const { rounds, tick, mine } = tableWorld({ protocolVersion: 22, drawn: 10 });
  const next = rounds[113];
  // all ten check in; nodes 1-3 sign the seven, nodes 4-6 sign nothing (4 of 5: no certificate)
  next.present = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  next.lists = [{ by: [1, 2, 3], seated: SEVEN }];
  await tick(next.close - 50000, next.close + 1000, next.close + 74999);
  assert.deepEqual(mine(next), hex(SEVEN), 'within the grace the seating stands');
  await tick(next.close + 75000);
  assert.deepEqual(mine(next), hex([0, 1, 2, 3, 7, 8, 9]), 'past it the silent 4, 5, 6 are left out, the next of the draw in');
});

test('#4892 rule 4: a failed check-in is tried again at the next check-in, with that round\'s own PRESENTs', async () => {
  const { agent, rounds, tick, mine } = tableWorld();
  const failed = rounds[113], retry = rounds[225];
  failed.present = SEVEN;
  await tick(failed.close - 50000, failed.close + 1000, failed.close + 60000, failed.start + 1);
  assert.deepEqual(mine(failed), hex(SEVEN));
  assert.equal(agent.certOf(failed.rid, role), null, 'nobody else signed: check-in 113 fails');
  retry.present = [0, 1, 2, 3, 4, 5, 7];
  retry.lists = [{ by: [1, 2, 3, 4, 5, 7], seated: retry.present }];
  await tick(retry.close - 50000, retry.close + 1000, retry.close + 5000);
  assert.deepEqual(mine(retry), hex(retry.present));
  assert.ok(agent.certOf(retry.rid, role), 'check-in 225 seats the table');
  assert.equal(agent.seatedFor(failed.rid, role), null, 'the failed check-in stays unseated');
});

test('#4900 Q1: a round of one retries every 15 min while its entry close is ahead, then lapses with no certificate', async () => {
  // entry close 45 min + 60 s after the start: attempts at 15 and 30 min; at 45 min the close, less a start lead, is no longer ahead
  const { rounds, agent, tick, mine, attempt } = tableWorld({ only: true, indices: [0], window: 3 * Q + 60000 });
  const r = rounds[0];
  await tick(r.close - 50000, r.close + 1000, r.start + Q - 1);
  assert.equal(attempt(r), 0);
  for (const n of [1, 2]) {
    await tick(r.start + n * Q);
    assert.equal(attempt(r), n, `attempt ${n} at minute ${15 * n}`);
    await tick(r.start + n * Q + 61000, r.start + n * Q + 120000);
    assert.equal(agent.certOf(r.rid, role), null, `attempt ${n}: nobody else checked in, no certificate`);
  }
  await tick(r.start + 3 * Q);
  assert.equal(attempt(r), 0, 'no attempt at minute 45');
  // PRESENTs and signatures now come: a lapsed round signs nothing new and takes no certificate
  const last = mine(r);
  r.present = SEVEN;
  r.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
  await tick(r.start + 3 * Q + 1000, r.start + 3 * Q + 61000, r.start + 3 * Q + 120000);
  assert.deepEqual(mine(r), last, 'nothing signed after the last attempt');
  assert.equal(agent.certOf(r.rid, role), null, 'LAPSED: no certificate');
});

test('#4900 Q1: a table\'s last round whose entry closes 80 s after its start (RPS) gets no attempt and lapses with no certificate', async () => {
  const { rounds, agent, tick, mine, attempt } = tableWorld({ indices: [0, 113], window: 80000 });
  const last = rounds[113];
  last.present = SEVEN;
  await tick(last.close - 50000, last.close + 1000, last.close + 60000, last.start + 1);
  const signed = mine(last);
  assert.deepEqual(signed, hex(SEVEN));
  assert.equal(agent.certOf(last.rid, role), null, 'the last check-in fails');
  last.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
  await tick(last.start + Q, last.start + Q + 61000, last.start + 2 * Q);
  assert.equal(attempt(last), 0, 'its entry close is not 15 min ahead: no attempt');
  assert.deepEqual(mine(last), signed, 'nothing signed again');
  assert.equal(agent.certOf(last.rid, role), null, 'LAPSED: no certificate');
});

// #4900 c14820 rule 4: "Applies to every round that is the only/last round of its table (day rounds, OPR), and to any table's last round"; #5182 c15295
// rule 1: "#4900 Q1 applies to a table's last round exactly as to a day round".
for (const [name, indices, at] of [['the last round of a table (a check-in)', [0, 113], 113], ['the only round of a table (its round 0)', [0], 0]]) {
  test(`#5182: ${name} with its entry close 45 min after its start retries every 15 min`, async () => {
    const { rounds, tick, attempt } = tableWorld({ indices, window: 3 * Q + 60000 });
    const r = rounds[at];
    await tick(r.close - 50000, r.close + 1000, r.start + 1, r.start + Q - 1);
    for (const n of [1, 2]) {
      await tick(r.start + n * Q);
      assert.equal(attempt(r), n, `attempt ${n} at minute ${15 * n}`);
    }
  });
}

test('#5182: a table\'s last round with a split first seating retries at minute 15 and gets a certificate', async () => {
  const { agent, rounds, tick, mine, attempt } = tableWorld({ indices: [0, 113], window: 3 * Q + 60000 });
  const last = rounds[113];
  // its first seating (the check-in) splits: this seat and nodes 1-3 sign the seven, nodes 4-6 nothing
  last.present = SEVEN;
  last.lists = [{ by: [1, 2, 3], seated: SEVEN }];
  await tick(last.close - 50000, last.close + 1000, last.close + 5000, last.start + 1, last.start + Q - 1);
  assert.equal(agent.certOf(last.rid, role), null, 'the first seating split: no certificate');
  // attempt 1: the seven check in again and all six others sign them
  last.attempt = 1;
  last.lists = [{ by: [1, 2, 3, 4, 5, 6], seated: SEVEN }];
  await tick(last.start + Q, last.start + Q + 61000, last.start + Q + 65000, last.start + Q + 70000);
  assert.equal(attempt(last), 1);
  assert.deepEqual(mine(last), hex(SEVEN));
  assert.ok(agent.certOf(last.rid, role), 'a certificate of attempt 1 stands');
  assert.deepEqual(agent.seatedFor(last.rid, role), hex(SEVEN), 'the round is seated by it');
});

// #5182 c15295 rule 2: "An attempt starts only if ... attempt start + SEATING_ATTEMPT_MS + the entry start lead <= entry close" (2 min + 2 min)
test('#5182: an attempt starts while 2 min and the start lead fit before entry close: 10 min ahead it does, 1 min ahead it does not', async () => {
  for (const [ahead, want] of [[10 * 60000, 1], [4 * 60000, 1], [4 * 60000 - 1, 0], [60000, 0]]) {
    const { rounds, tick, attempt } = tableWorld({ only: true, indices: [0], window: Q + ahead });
    const r = rounds[0];
    await tick(r.close - 50000, r.close + 1000, r.start + 1, r.start + Q - 1, r.start + Q);
    assert.equal(attempt(r), want, `entry close ${ahead} ms after minute 15: attempt ${want}`);
  }
});

test('#5182: an attempt\'s certificate stands before entry close, never after it', async () => {
  // entry close 25 min after the start: attempt 1 at minute 15; the others sign it 1 min before entry close, or 1 s after it
  for (const [signAt, stands] of [[-60000, true], [1000, false]]) {
    const { rounds, agent, tick, attempt } = tableWorld({ only: true, indices: [0], window: Q + 10 * 60000 });
    const r = rounds[0], entryClose = r.start + Q + 10 * 60000;
    await tick(r.close - 50000, r.close + 1000, r.start + 1, r.start + Q - 1);
    r.present = SEVEN;
    r.attempt = 1;
    await tick(r.start + Q, r.start + Q + 61000, r.start + Q + 65000);
    assert.equal(attempt(r), 1);
    r.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
    await tick(entryClose + signAt, entryClose + signAt + 5000);
    assert.equal(!!agent.certOf(r.rid, role), stands, `signatures ${signAt} ms from entry close: ${stands ? 'a certificate' : 'none'}`);
  }
});

// #5182 c15295 ("never after it"), the timings the W3k review found - a round of one, the only round of a table and a table's last round (its check-in):
// attempt 1's tick begins 1 ms before entry close, this seat signed in it, and the peers' signatures come back 1 ms after entry close; or this seat
// holds attempt 1's PRESENTs, signed nothing in it, and reads the signatures on a fresh tick 1 ms after entry close, where #803 joined the only round of
// a table late - also restarted inside attempt 1
const RETRIED = [['a round of one', true, [0], 0], ['the only round of a table', false, [0], 0], ['a table\'s last round', false, [0, 113], 113]];
const TIMINGS = [['that come back across entry close', -1, 1, true, false], ['read on a fresh tick 1 ms after entry close', 1, 0, false, false],
  ['read 1 ms after entry close by a seat restarted inside attempt 1', 1, 0, false, true]];
for (const [name, only, indices, at] of RETRIED) {
  for (const [timing, tickAt, until, signs, restarts] of TIMINGS) {
    test(`#5182: ${name}: a retry's signatures ${timing} certify nothing`, async () => {
      const world = tableWorld({ only, indices, window: Q + 10 * 60000 });
      const { rounds, tick, attempt, mine } = world;
      const r = rounds[at], entryClose = r.start + Q + 10 * 60000;
      await tick(r.close - 50000, r.close + 1000, r.start + 1, r.start + Q - 1);
      r.present = SEVEN;
      r.attempt = 1;
      await tick(...(signs ? [r.start + Q, r.start + Q + 61000, r.start + Q + 65000] : [r.start + Q]));
      assert.equal(attempt(r), 1);
      const before = mine(r);
      assert.deepEqual(before, signs ? hex(SEVEN) : undefined);
      const agent = restarts ? world.restart() : world.agent;
      r.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
      if (until) r.until = entryClose + until;
      await tick(entryClose + tickAt);
      assert.deepEqual(mine(r), before, 'nothing signed after entry close');
      assert.equal(!!agent.certOf(r.rid, role), false, 'no certificate after entry close');
    });
  }
}

// and #803's late join of a retried round in the last minute before entry close (no attempt fits there, #5182 c15295 rule 2): its signatures coming
// back 1 ms after entry close are not signed for
test('#5182: the only round of a table: a late join begun 1 ms before entry close after its last attempt signs nothing past it', async () => {
  const { agent, rounds, tick, attempt, mine } = tableWorld({ indices: [0], window: 3 * Q + 60000 });
  const r = rounds[0], entryClose = r.start + 3 * Q + 60000;
  await tick(r.close - 50000, r.close + 1000, r.start + 1, r.start + Q, r.start + Q + 61000, r.start + 2 * Q - 1);
  r.present = SEVEN;
  r.attempt = 2;
  await tick(r.start + 2 * Q);
  assert.equal(attempt(r), 2);
  assert.equal(mine(r), undefined, 'attempt 2\'s PRESENTs held, nothing signed');
  r.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
  r.until = entryClose + 1;
  await tick(entryClose - 1);
  assert.equal(attempt(r), 0, 'no attempt in the last minute');
  assert.equal(mine(r), undefined, 'nothing signed after entry close');
  assert.equal(!!agent.certOf(r.rid, role), false, 'no certificate after entry close');
});

// #803 before entry close, unchanged (#5206 c15419 rule 1): the only round of a table that started without its certificate is joined late
test('#803: the only round of a table with no retry, started without its certificate, is joined late before its entry close', async () => {
  const { agent, rounds, tick, mine } = tableWorld({ indices: [0], window: Q + 10 * 60000 });
  const r = rounds[0];
  r.present = SEVEN;
  // the PRESENTs are held before the close; this seat's next tick comes only after the start, before the entry close: it signed nothing
  await tick(r.close - 50000);
  r.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
  await tick(r.start + 1, r.start + 5000);
  assert.deepEqual(mine(r), hex(SEVEN), 'it signed the seating the six others signed');
  assert.equal(!!agent.certOf(r.rid, role), true, 'the certificate stands');
});

// #5206 c15419 rule 2: from entry close on a seat signs no seating - #803's late join of the only round of a table included, entry or not
for (const entry of [false, true]) {
  test(`#5206: the only round of a table, started without its certificate, is not joined late after its entry close${entry ? ', also with an entry held' : ''}`, async () => {
    const world = tableWorld({ indices: [0] });
    const r = world.rounds[0];
    r.present = SEVEN;
    await world.tick(r.close - 50000);
    r.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
    r.entry = entry;
    await world.tick(r.start + 1, r.start + 5000, r.start + 61000);
    assert.equal(world.mine(r), undefined, 'this seat signed nothing');
    assert.equal(world.agent.batchOf([toHex(r.rid)]).rounds[toHex(r.rid)].sig[role], null, 'its batch door serves no signature of it');
    assert.equal(world.agent.certOf(r.rid, role), null, 'no certificate made here');
    assert.deepEqual(world.posts.filter((p) => p.endsWith('/seating')), [], 'none handed to a peer');
  });
}

// #5206 c15419, the ruling's tests. This seat held the round's PRESENTs from before its seating close, then was down through every retry (attempt 1 at
// minute 15, which the six others ran and signed: six attempt-1 signatures over the seven) and is back - restarted, no attempt row in its store - 1 s
// after entry close. `ranRetry`: it ran attempt 1 instead (its attempt row held), and missed only the certificate.
const backAfterClose = async (only, indices, at, { ranRetry = false } = {}) => {
  const world = tableWorld({ only, indices, window: Q + 10 * 60000 });
  const r = world.rounds[at], entryClose = r.start + Q + 10 * 60000;
  r.present = SEVEN;
  await world.tick(r.close - 50000);
  if (ranRetry) { r.attempt = 1; await world.tick(r.start + 1, r.start + Q); assert.equal(world.attempt(r), 1); }
  r.attempt = 1;
  r.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
  world.restart();
  world.at(entryClose + 1000);
  return { world, r, entryClose };
};
const EVIDENCE = [['a verified entry', (world, r) => { r.entry = true; }], ['a verified stake lock', (world, r) => world.lock(r)]];

// rule 2: with a verified entry or lock the certificate stood before the close - the returning seat takes the peers' certificates (both roles: a
// check-in with entries is served by its settlement seating, #4318) and serves the round
for (const [name, only, indices, at] of RETRIED) {
  for (const [evidence, hold] of EVIDENCE) {
    for (const ranRetry of [false, true]) {
      test(`#5206: ${name} holding ${evidence}: a seat ${ranRetry ? 'that ran the retry' : 'down during every retry'} takes the peers' certificate after entry close and serves the round`, async () => {
        const { world, r, entryClose } = await backAfterClose(only, indices, at, { ranRetry });
        hold(world, r);
        const certs = { game: certOfSeven(r, 'game'), settlement: certOfSeven(r, 'settlement') };
        for (const of of ['game', 'settlement']) assert.equal(world.agent.keepCert(r.rid, of, certs[of]).ok, true, `POST /seating, ${of}: kept`);
        await world.tick(entryClose + 1000, entryClose + 61000);
        const cert = toHex(certs[role]);
        assert.equal(world.agent.certOf(r.rid, role), cert, 'GET /seating serves the certificate');
        assert.equal(world.agent.batchOf([toHex(r.rid)]).rounds[toHex(r.rid)].cert[role], cert, 'and so does its batch door');
        assert.deepEqual(world.agent.seatedFor(r.rid, role), hex(SEVEN), 'the round is seated by it');
        assert.equal(world.mine(r), undefined, 'this seat signed nothing itself');
      });
    }
  }
}

// and the table's only round, which the tick still reads after entry close (#803): the certificate in a peer's batch answer is taken the same way
for (const [evidence, hold] of EVIDENCE) {
  test(`#5206: the only round of a table holding ${evidence}: the certificate a peer's batch answer hands after entry close is taken`, async () => {
    const { world, r, entryClose } = await backAfterClose(false, [0], 0);
    hold(world, r);
    r.cert = toHex(certOfSeven(r));
    await world.tick(entryClose + 1000, entryClose + 61000);
    assert.equal(world.agent.certOf(r.rid, role), r.cert, 'GET /seating serves the peers\' certificate');
    assert.deepEqual(world.agent.seatedFor(r.rid, role), hex(SEVEN));
    assert.equal(world.mine(r), undefined, 'this seat signed nothing itself');
  });
}

// kanban #5216: the round's entry went in at the other seats only. The certificate refused for want of evidence starts a pull of the round's entries
// from the drawn seats; once it lands the certificate is asked again (GET /seating) and kept, with no repost and no tick - handed by POST /seating, and
// by the batch answer where the tick still reads the round after entry close (#803's only round of a table), to a seat down during every retry and to
// one that ran it
const seatCertRows = (world, r) => world.db.prepare('SELECT COUNT(*) n FROM seat_certs WHERE round_id = ? AND role = ?').get(r.rid, role).n;
for (const [name, only, indices, at] of RETRIED) {
  for (const by of only || at ? ['post'] : ['post', 'batch']) {
    for (const ranRetry of [false, true]) {
      test(`#5216: ${name} whose entry is held at its peers only: a seat ${ranRetry ? 'that ran the retry' : 'down during every retry'} pulls it and takes the peers' certificate after entry close (${by === 'post' ? 'POST /seating' : 'the batch answer'})`, async () => {
        const { world, r, entryClose } = await backAfterClose(only, indices, at, { ranRetry });
        r.peerEntry = true;
        // both roles: a check-in with entries is served by its settlement seating (#4318)
        const cert = certOfSeven(r);
        r.cert = toHex(cert);
        r.certs = { game: r.cert, settlement: toHex(certOfSeven(r, 'settlement')) };
        if (by === 'post') assert.equal(world.agent.keepCert(r.rid, role, cert).ok, false, 'POST /seating with no entry held yet: refused');
        else await world.tick(entryClose + 1000);
        await world.agent.settled();
        assert.equal(r.entry, true, 'the peers\' entry is pulled into this seat\'s store');
        assert.equal(seatCertRows(world, r), 1, 'asked again once the pull landed: the peers\' certificate is kept');
        await world.tick(entryClose + 2000, entryClose + 61000);
        assert.equal(world.agent.certOf(r.rid, role), r.cert, 'GET /seating serves it');
        assert.deepEqual(world.agent.seatedFor(r.rid, role), hex(SEVEN), 'the round is seated by it');
        assert.equal(world.mine(r), undefined, 'this seat signed nothing itself');
      });
    }
  }
}

// a table's certificate is taken after entry close for an entry in a later round it seats (#5211 c15455 point 1): the pull reads that round too
test('#5216: the only round of a table with no entry, its later round entered at the peers only: the pull finds it and the table\'s certificate is taken', async () => {
  const { world, r } = await backAfterClose(false, [0, 5], 0);
  world.rounds[5].peerEntry = true;
  const cert = certOfSeven(r);
  r.cert = toHex(cert);
  assert.equal(world.agent.keepCert(r.rid, role, cert).ok, false, 'POST /seating with no entry held yet: refused');
  await world.agent.settled();
  assert.deepEqual(world.pulls.map((p) => p.rid), [toHex(r.rid), toHex(world.rounds[5].rid)], 'round 0, then round 5');
  assert.equal(world.agent.certOf(r.rid, role), r.cert, 'the table\'s certificate is kept');
  assert.deepEqual(world.agent.seatedFor(world.rounds[5].rid, role), hex(SEVEN), 'round 5 is seated by it');
});

// bounded (kanban #5216): one pull at a time per round, none before entry close or with evidence held, the next one a rest after a pull that found
// nothing - and a seat is not left without the certificate for good: a pull a rest later finds the entry its peers held when the first could not reach them
test('#5216: the pull is one at a time per round and rests after finding nothing; a later pull that finds the entry takes the certificate', async () => {
  const { world, r, entryClose } = await backAfterClose(true, [0], 0);
  const cert = certOfSeven(r);
  r.cert = toHex(cert);
  let go; world.onPull(() => new Promise((res) => { go = res; }));
  for (let i = 0; i < 3; i++) assert.equal(world.agent.keepCert(r.rid, role, cert).ok, false, `posted ${i + 1}: refused`);
  assert.equal(world.pulls.length, 1, 'one pull while one runs');
  assert.ok(world.pulls[0].bases.length >= 6 && world.pulls[0].bases.every((b) => b !== nodes[0].endpoint), 'asked of the other drawn seats');
  world.onPull(null);
  go();
  await world.agent.settled();
  world.at(entryClose + 59000);
  assert.equal(world.agent.keepCert(r.rid, role, cert).ok, false, 'reposted 58 s on: refused');
  assert.equal(world.pulls.length, 1, 'and no pull before its rest');
  r.peerEntry = true;
  world.at(entryClose + 62000);
  assert.equal(world.agent.keepCert(r.rid, role, cert).ok, false, 'reposted after the rest: refused, a pull begun');
  await world.agent.settled();
  assert.equal(world.pulls.length, 2, 'a second pull');
  assert.equal(world.agent.certOf(r.rid, role), r.cert, 'it found the entry: the certificate is kept');
});
test('#5216: no pull before entry close, and none with an entry held', async () => {
  for (const [name, only, indices, at] of RETRIED) {
    const { world, r, entryClose } = await inAttempt1(only, indices, at);
    world.at(entryClose - 1);
    assert.equal(world.agent.keepCert(r.rid, role, certOfSeven(r)).ok, true, `${name}: kept 1 ms before entry close`);
    const back = await backAfterClose(only, indices, at);
    back.r.entry = true;
    assert.equal(back.world.agent.keepCert(back.r.rid, role, certOfSeven(back.r)).ok, true, `${name}: kept after entry close with an entry held`);
    await world.agent.settled(); await back.world.agent.settled();
    assert.deepEqual([world.pulls.length, back.world.pulls.length], [0, 0], `${name}: no pull`);
  }
});

// The #5216 review (findings 1, 2, 4, 5). Finding 1: a table's check-in this seat never wrote (#1020) is drawn only by the index the door named, so the
// certificate asked again once the pull lands is checked by that index - kept with no second post
test('#5216 review 1: a check-in this seat never wrote (113), its next round 114 entered at the peers only: the pull lands and the certificate asked again is kept by its index', async () => {
  const world = tableWorld({ indices: [0, 113, 114], unwritten: [113] });
  const r = world.rounds[113];
  world.rounds[114].peerEntry = true;
  world.at(r.start + 1000);
  const cert = certOfSeven(r);
  r.cert = toHex(cert);
  assert.equal(world.agent.keepCert(r.rid, role, cert, { index: 113 }).ok, false, 'POST /seating at=113 with no entry held yet: refused');
  await world.agent.settled();
  assert.deepEqual(world.pulls.map((p) => p.rid), [toHex(r.rid), toHex(world.rounds[114].rid)], 'round 113, then round 114');
  assert.equal(world.rounds[114].entry, true, 'round 114\'s entry is pulled');
  assert.equal(seatCertRows(world, r), 1, 'asked again once the pull landed: the certificate of the unwritten check-in is kept');
  assert.equal(world.agent.certOf(r.rid, role), r.cert, 'GET /seating serves it');
});

// Finding 2: every pull that lands nothing rests PULL_REST_MS (60 s) from its end - one that threw, one that found no peer to ask, one that took 64 s -
// and only a lap that ran to its end doubles the next rest
const throwing = () => { throw new Error('a peer read failed'); };
for (const [exit, setup] of [
  ['a pull that threw', (world) => world.onPull(throwing), (world) => world.onPull(null)],
  ['a pull that found no peer to ask', (world) => world.draw(9, { reach: false }), (world) => world.draw(9)],
  ['a pull that took 64 s', (world, entryClose) => world.onPull(() => world.at(entryClose + 65000)), (world) => world.onPull(null)],
].map(([n, a, b]) => [n, { begin: a, end: b }])) {
  test(`#5216 review 2: ${exit} rests 60 s from its end before the next, and does not double the rest`, async () => {
    const { world, r, entryClose } = await backAfterClose(true, [0], 0);
    const cert = certOfSeven(r);
    const pullsOf = () => world.pulls.filter((p) => p.rid === toHex(r.rid)).length;
    setup.begin(world, entryClose);
    assert.equal(world.agent.keepCert(r.rid, role, cert).ok, false, 'posted: refused, a pull begun');
    await world.agent.settled();
    setup.end(world);
    const first = pullsOf(), end = exit.includes('64 s') ? entryClose + 65000 : entryClose + 1000;
    world.at(end);
    assert.equal(world.agent.keepCert(r.rid, role, cert).ok, false, 'reposted at once: refused');
    await world.agent.settled();
    world.at(end + 59000);
    assert.equal(world.agent.keepCert(r.rid, role, cert).ok, false, 'reposted 59 s after its end: refused');
    await world.agent.settled();
    assert.equal(pullsOf(), first, 'no pull inside the rest');
    world.at(end + 60000);
    world.agent.keepCert(r.rid, role, cert);
    await world.agent.settled();
    assert.equal(pullsOf(), first + 1, 'the next pull 60 s after its end, a lap that found nothing');
    // the rest after it: 60 s doubled once for each lap before it that ran to its end - the 64 s pull did, a pull that threw or asked no one did not
    const rest = 60000 * 2 ** (exit.includes('64 s') ? 1 : 0);
    world.at(end + 60000 + rest - 1);
    world.agent.keepCert(r.rid, role, cert);
    await world.agent.settled();
    assert.equal(pullsOf(), first + 1, `no pull inside the rest of ${rest / 1000} s`);
    world.at(end + 60000 + rest);
    world.agent.keepCert(r.rid, role, cert);
    await world.agent.settled();
    assert.equal(pullsOf(), first + 2, `the next pull ${rest / 1000} s on`);
  });
}

// Finding 4: the server's shutdown fences a running pull - the agent is given it when it is made, before its first tick hands it in - so nothing is
// asked again or kept after close begins
for (const ticked of [false, true]) {
  test(`#5216 review 4: a pull running when the server closes asks nothing again and keeps no certificate (${ticked ? 'after' : 'before'} the agent's first tick)`, async () => {
    const { world, r, entryClose } = await backAfterClose(true, [0], 0);
    if (ticked) await world.tick(entryClose + 1000);
    const cert = certOfSeven(r);
    r.cert = toHex(cert);
    let go; world.onPull(() => new Promise((res) => { go = res; }));
    assert.equal(world.agent.keepCert(r.rid, role, cert).ok, false, 'POST /seating with no entry held yet: refused, a pull begun');
    r.peerEntry = true;
    world.close();
    go();
    await world.agent.settled();
    assert.equal(seatCertRows(world, r), 0, 'no certificate kept after close began');
    assert.equal(world.agent.certOf(r.rid, role), null, 'none served');
  });
}

// Finding 5: the pulls kept (4096 rounds) never forget a running one - a 4097th round evicts an idle record, and the running round is not pulled twice
test('#5216 review 5: 4096 more rounds pulled while one round\'s pull runs: that round is not pulled a second time at once', async () => {
  const n = 4097, world = tableWorld({ only: true, indices: Array.from({ length: n + 1 }, (_, i) => i) });
  world.trust(true);   // unsigned: a pull starts only for a certificate that verifies (#5216 c15961)
  const cheap = (x) => encodeSeatingCertificate({ roundId: x.rid, role, seated: keys(SEVEN), signatures: SEVEN.map((i) => ({ nodePubkey: nodes[i].pubkey, signature: new Uint8Array(64) })) });
  const a = world.rounds[0], aHex = toHex(a.rid);
  world.at(world.rounds[n].start + 1000);
  let go; world.onPull((rid) => (rid === aHex ? new Promise((res) => { go = res; }) : undefined));
  assert.equal(world.agent.keepCert(a.rid, role, cheap(a)).ok, false, 'round 0 posted: refused, its pull begun and held');
  for (let i = 1; i < n; i++) {
    assert.equal(world.agent.keepCert(world.rounds[i].rid, role, cheap(world.rounds[i])).ok, false);
    await new Promise((res) => setImmediate(res));
  }
  assert.equal(world.pulls.length, n, 'each round pulled once');
  world.agent.keepCert(a.rid, role, cheap(a));
  assert.equal(world.pulls.filter((p) => p.rid === aHex).length, 1, 'round 0, still running, is not pulled again');
  go();
  await world.agent.settled();
});

// SPEC RULING #5216 c15961: the incoming certificate's signatures are checked before any pull, and the pull counts only the keys that certificate
// seats - every drawn seat is still asked, each address with the node it is. A game certificate of a legacy split draw (below protocol 2) seats game
// seats: the settlement seating held here counts instead, and with none held the game certificate starts no pull
test('#5216 c15961: a certificate after entry close whose signature does not verify is refused for it, and no pull is made', async () => {
  const { world, r } = await backAfterClose(true, [0], 0);
  r.peerEntry = true;
  const d = certOfSeven(r), bad = new Uint8Array(d);
  bad[bad.length - 1] ^= 1;   // the last seated member's signature
  const got = world.agent.keepCert(r.rid, role, bad);
  assert.equal(got.ok, false);
  assert.match(got.why, /signature on that seating does not verify/, 'refused for its signature, not for want of an entry');
  assert.equal(world.agent.keepCert(r.rid, role, bad).ok, false, 'posted again: refused again');
  await world.agent.settled();
  assert.deepEqual(world.pulls, [], 'no pull');
  assert.equal(seatCertRows(world, r), 0);
});

test('#5216 c15961: the pull is handed the keys the certificate seats, and every other drawn seat with the node it is', async () => {
  const { world, r } = await backAfterClose(true, [0], 0);
  const five = [1, 2, 3, 4, 5];
  assert.equal(world.agent.keepCert(r.rid, role, certOf(r, five)).ok, false, 'a certificate seating nodes 1-5 (this seat, node 0, missed it): refused, a pull begun');
  await world.agent.settled();
  assert.equal(world.pulls.length, 1);
  const [pull] = world.pulls;
  assert.deepEqual(pull.counted.sort(), hex(five).sort(), 'the keys it seats count, this seat and the reserves not');
  assert.deepEqual(pull.bases, nodes.slice(1, 9).map((n) => n.endpoint), 'every drawn seat but this one is asked');
  assert.deepEqual(pull.nodes, hex([1, 2, 3, 4, 5, 6, 7, 8]), 'each with its node');
});

test('#5216 c15961: a legacy split draw: a game certificate counts the settlement seating held, and with none held starts no pull', async () => {
  const world = tableWorld({ only: true, indices: [0], protocolVersion: 1, window: Q + 10 * 60000 });
  const r = world.rounds[0], entryClose = r.start + Q + 10 * 60000;
  world.at(entryClose + 1000);
  assert.equal(world.agent.keepCert(r.rid, 'game', certOf(r, [0, 1, 2, 3, 4], 'game')).ok, false, 'no settlement seating held: refused');
  await world.agent.settled();
  assert.deepEqual(world.pulls, [], 'and no pull: its game seats do not count');
  world.at(entryClose - 1);
  assert.equal(world.agent.keepCert(r.rid, 'settlement', certOf(r, [2, 3, 4, 5, 6], 'settlement')).ok, true, 'the settlement seating, kept before entry close');
  world.at(entryClose + 61000);
  assert.equal(world.agent.keepCert(r.rid, 'game', certOf(r, [1, 2, 3, 4, 5], 'game')).ok, false, 'another game certificate after entry close: refused, a pull begun');
  await world.agent.settled();
  assert.equal(world.pulls.length, 1);
  assert.deepEqual(world.pulls[0].counted.sort(), hex([2, 3, 4, 5, 6]).sort(), 'the settlement seating\'s keys count, not the game certificate\'s');
});

// THE #5216 RE-REVIEW (findings 1-3). Finding 1: a refusal is kept by the certificate's SEEN groups and justifications too, not only its seated
// signatures - on a round that requires SEEN (protocol 22) a copy without them, refused first, does not answer for the complete copy, and a complete
// copy refused for want of an entry does not answer for one without them (and start its pulls)
// the two copies of one seating of the seven, the same signatures (a signing is randomized): `full` with its SEEN group, `bare` without
const copies22Of = (r) => {
  const s = { roundId: r.rid, role, seated: keys(SEVEN) };
  const present = keys(SEVEN).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const sid = seenId({ roundId: r.rid, role, seating: seatingId(s), present, leftOut: [] });
  const signatures = SEVEN.map((i) => ({ nodePubkey: nodes[i].pubkey, signature: signSeatingBound(s, signer(nodes[i])) }));
  const seen = [{ present, leftOut: [], signatures: SEVEN.map((i) => ({ nodePubkey: nodes[i].pubkey, signature: signer(nodes[i])(sid) })) }];
  return { bare: encodeSeatingCertificate({ ...s, signatures }), full: encodeSeatingCertificate({ ...s, signatures, seen }),
    withPresigs: (presigs) => encodeSeatingCertificate({ ...s, signatures, seen, presigs }) };   // the complete copy carrying `presigs`
};
const NO_SEEN = /names nobody present/, NOT_AFTER_CLOSE = /its entry close has passed and it holds no verified entry or lock/;
const after22Close = () => {
  const world = tableWorld({ only: true, indices: [0], protocolVersion: 22, window: Q + 10 * 60000 });
  const r = world.rounds[0], entryClose = r.start + Q + 10 * 60000;
  world.at(entryClose + 1000);
  return { world, r, entryClose };
};
test('#5216 re-review 1: a 22 round, the copy without SEEN posted first: refused for it, and the complete copy after it is refused for want of an entry, pulls it and is kept', async () => {
  const { world, r } = after22Close();
  r.peerEntry = true;
  const { bare: copy, full } = copies22Of(r);
  const bare = world.agent.keepCert(r.rid, role, copy);
  assert.match(String(bare.why), NO_SEEN, 'the copy without SEEN: refused for it');
  await world.agent.settled();
  assert.deepEqual(world.pulls, [], 'and no pull');
  r.cert = toHex(full);
  const got = world.agent.keepCert(r.rid, role, full);
  assert.match(String(got.why), NOT_AFTER_CLOSE, `the complete copy: refused for want of an entry, not for the other copy's SEEN: ${got.why}`);
  await world.agent.settled();
  assert.equal(world.pulls.length, 1, 'its pull begun');
  assert.equal(world.agent.certOf(r.rid, role), r.cert, 'the entry pulled, the complete copy is kept');
});
test('#5216 re-review 1: a 22 round, the complete copy posted first and refused for want of an entry: the copy without SEEN after it is refused for its SEEN and starts no pull', async () => {
  const { world, r, entryClose } = after22Close();
  const { bare: copy, full } = copies22Of(r);
  assert.match(String(world.agent.keepCert(r.rid, role, full).why), NOT_AFTER_CLOSE, 'the complete copy: refused for want of an entry');
  await world.agent.settled();
  assert.equal(world.pulls.length, 1, 'its pull, which found nothing');
  world.at(entryClose + 1000 + 61000);   // past the pull's rest
  const bare = world.agent.keepCert(r.rid, role, copy);
  assert.match(String(bare.why), NO_SEEN, `the copy without SEEN: refused for it, not answered by the complete copy's refusal: ${bare.why}`);
  await world.agent.settled();
  assert.equal(world.pulls.length, 1, 'and it starts no pull');
});

// The final re-review, finding 2: a presig of a key the certificate does not seat is dropped before either check reads it, so copies that differ
// only there share one refusal; a seated key's presig still keys a refusal of its own (the presig check reads it)
test('#5216 final re-review 2: a 22 round, copies differing only in a presig of a key not seated share one refusal; a seated key\'s presig is checked again', async () => {
  const { world, r } = after22Close();
  const { withPresigs } = copies22Of(r);
  const presig = (i, n) => ({ nodePubkey: nodes[i].pubkey, txid: new Uint8Array(32).fill(n), vout: 0, signature: new Uint8Array(65).fill(n) });
  let checks = 0;
  world.onVerify(() => { checks++; });
  assert.match(String(world.agent.keepCert(r.rid, role, withPresigs([presig(8, 1)])).why), NOT_AFTER_CLOSE, 'a copy with a presig of node 8, not seated: refused for want of an entry');
  assert.ok(checks >= 14, `its seating and SEEN signatures checked: ${checks}`);
  checks = 0;
  assert.match(String(world.agent.keepCert(r.rid, role, withPresigs([presig(8, 2)])).why), NOT_AFTER_CLOSE, 'another presig of node 8: refused the same');
  assert.equal(checks, 0, 'answered from the first refusal: no signature checked');
  assert.match(String(world.agent.keepCert(r.rid, role, withPresigs([])).why), NOT_AFTER_CLOSE, 'the copy with no presig');
  assert.ok(checks >= 14, `is checked: no presig list is not an empty one: ${checks}`);
  checks = 0;
  assert.match(String(world.agent.keepCert(r.rid, role, withPresigs([presig(1, 3)])).why), NOT_AFTER_CLOSE, 'a copy with a presig of node 1, seated');
  assert.ok(checks >= 14, `is checked again: ${checks}`);
  await world.agent.settled();
});

// Finding 2: a legacy split draw, the settlement seating held, the game certificate missing: the settlement seating's keys count, so the settlement draw
// is asked too - here node 9, seated for settlement and not drawn for the game. The certificate asked again is the game's alone
test('#5216 re-review 2: a legacy split draw: the game certificate\'s pull asks the settlement seats the game did not draw, and asks again for the game certificate only', async () => {
  const world = tableWorld({ only: true, indices: [0], protocolVersion: 1, window: Q + 10 * 60000 });
  const r = world.rounds[0], entryClose = r.start + Q + 10 * 60000;
  world.draw([0, 1, 2, 3, 4, 5, 6, 7, 9], { role: 'settlement' });   // the game draws nodes 0-8
  world.at(entryClose - 1);
  assert.equal(world.agent.keepCert(r.rid, 'settlement', certOf(r, [2, 3, 4, 5, 9], 'settlement')).ok, true, 'the settlement seating, kept before entry close');
  world.at(entryClose + 1000);
  r.peerEntry = true;
  const game = certOf(r, [1, 2, 3, 4, 5], 'game');
  r.cert = toHex(game);
  assert.equal(world.agent.keepCert(r.rid, 'game', game).ok, false, 'the game certificate after entry close: refused, a pull begun');
  await world.agent.settled();
  assert.equal(world.pulls.length, 1);
  const [pull] = world.pulls;
  assert.deepEqual(pull.counted.sort(), hex([2, 3, 4, 5, 9]).sort(), 'the settlement seating counts');
  assert.ok(pull.bases.includes(nodes[9].endpoint) && pull.nodes.includes(toHex(nodes[9].pubkey)), `node 9, seated for settlement and not game-drawn, is asked: ${pull.bases.join(' ')}`);
  assert.deepEqual([...new Set(pull.bases)].sort(), [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => nodes[i].endpoint).sort(), 'every seat of either draw but this one, once');
  assert.equal(world.agent.certOf(r.rid, 'game'), r.cert, 'the entry pulled, the game certificate is kept');
  assert.ok(world.asks.length && world.asks.every((a) => a.endsWith(' game')), `only the game certificate is asked again: ${world.asks.join(', ')}`);
});

// Finding 3: a legacy game certificate refused while no settlement seating was held (no pull: nothing counts) is refused again from the kept refusals
// once one is - the same certificate posted again reads the settlement seating held now, and its pull starts. (The settlement seating is kept here
// with the clock set back before entry close, as the re-review's probe did.)
test('#5216 re-review 3: a legacy game certificate refused with no settlement seating held, posted again once one is held: its pull counts that seating', async () => {
  const world = tableWorld({ only: true, indices: [0], protocolVersion: 1, window: Q + 10 * 60000 });
  const r = world.rounds[0], entryClose = r.start + Q + 10 * 60000;
  const game = certOf(r, [1, 2, 3, 4, 5], 'game');
  world.at(entryClose + 1000);
  assert.match(String(world.agent.keepCert(r.rid, 'game', game).why), NOT_AFTER_CLOSE, 'no settlement seating held: refused');
  await world.agent.settled();
  assert.deepEqual(world.pulls, [], 'and no pull');
  world.at(entryClose - 1);
  assert.equal(world.agent.keepCert(r.rid, 'settlement', certOf(r, [2, 3, 4, 5, 6], 'settlement')).ok, true, 'the settlement seating, kept');
  world.at(entryClose + 2000);
  assert.match(String(world.agent.keepCert(r.rid, 'game', game).why), NOT_AFTER_CLOSE, 'the same game certificate posted again: refused again');
  await world.agent.settled();
  assert.equal(world.pulls.length, 1, 'and its pull begun');
  assert.deepEqual(world.pulls[0].counted.sort(), hex([2, 3, 4, 5, 6]).sort(), 'counting the settlement seating held now');
});

// rule 3: no verified entry or lock - nothing is signed or taken, whatever signatures exist; the round lapses unsigned (#4896)
for (const [name, only, indices, at] of RETRIED) {
  test(`#5206: ${name} with no entry: a seat down during every retry signs and certifies nothing after entry close, with six attempt-1 signatures and its own PRESENTs`, async () => {
    const { world, r, entryClose } = await backAfterClose(only, indices, at);
    assert.ok(world.agent.presentsOf(r.rid).length >= SEVEN.length, 'its own PRESENTs from before its downtime are held');
    await world.tick(entryClose + 1000, entryClose + 5000, entryClose + 61000);
    assert.equal(world.mine(r), undefined, 'it signed nothing');
    assert.equal(world.agent.batchOf([toHex(r.rid)]).rounds[toHex(r.rid)].sig[role], null, 'its batch door serves no signature of it');
    assert.deepEqual(world.posts.filter((p) => p.endsWith('/seating')), [], 'no certificate handed to a peer');
    unseated(world.agent, r);
  });
  // kanban #5216: a seat that missed its seating holds no entry - its door refused them without a certificate - so it pulls the round's entries and
  // locks from the drawn seats; none of them holds one here, and the certificate is refused
  test(`#5206: ${name} with no entry: a seat down during every retry takes no peer certificate after entry close`, async () => {
    const { world, r, entryClose } = await backAfterClose(only, indices, at);
    assert.equal(world.agent.keepCert(r.rid, role, certOfSeven(r)).ok, false, 'POST /seating: the peers\' certificate is refused');
    r.cert = toHex(certOfSeven(r));
    await world.tick(entryClose + 1000, entryClose + 61000);
    await world.agent.settled();
    assert.ok(world.pulls.some((p) => p.rid === toHex(r.rid)), 'the round\'s entries were pulled from its peers');
    unseated(world.agent, r);
  });
}

// #5182 c15310 rule 2 (a): "a last round that is neither round 0 nor a check-in therefore needs no attempt of its own: if the table has a standing
// certificate, that round is seated by it; if the table never got one, ... that last round lapses unsigned".
test('#5182: a never-seated table\'s last round between check-ins gets no attempt and lapses unsigned', async () => {
  const { agent, rounds, tick, mine, attempt } = tableWorld({ indices: [0, 113, 114], window: 3 * Q + 60000 });
  const last = rounds[114];
  last.present = SEVEN;
  last.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
  await tick(last.close - 50000, last.close + 1000, last.start + 1, last.start + Q, last.start + Q + 61000, last.start + 2 * Q, last.start + 2 * Q + 61000);
  assert.equal(attempt(last), 0, 'no attempt of its own');
  assert.equal(mine(last), undefined, 'nothing signed');
  assert.equal(agent.certOf(last.rid, role), null, 'LAPSED: no certificate');
});

// #5182 c15310: only the table's last round is seated again - a check-in with a later round of its table held is not, even unseated past its minute 15
test('#5182: a check-in with a later round of its table held gets no attempt at its own minute 15', async () => {
  const { rounds, tick, attempt } = tableWorld({ indices: [0, 113, 114], window: 3 * Q + 60000 });
  const checkIn = rounds[113];
  await tick(checkIn.close - 50000, checkIn.close + 1000, checkIn.start + 1, checkIn.start + Q);
  assert.equal(attempt(checkIn), 0, 'round 114 is held: check-in 113 is not the last round, no attempt');
});

test('#5182: a table\'s last round between check-ins is seated by the certificate of its last check-in', async () => {
  const { agent, rounds, tick, attempt } = tableWorld({ indices: [0, 113, 114], window: 3 * Q + 60000 });
  const checkIn = rounds[113], last = rounds[114];
  checkIn.present = SEVEN;
  checkIn.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
  await tick(checkIn.close - 50000, checkIn.close + 1000, checkIn.close + 5000, checkIn.close + 10000);
  assert.ok(agent.certOf(checkIn.rid, role), 'the check-in is seated');
  await tick(last.close + 1000, last.start + 1, last.start + Q, last.start + Q + 61000);
  assert.equal(attempt(last), 0, 'no attempt of its own');
  assert.deepEqual(agent.seatedFor(last.rid, role), hex(SEVEN), 'the round is seated by the check-in\'s certificate');
});

// #5182 c15295 ("never after it") on the receiving side (kanban #5201): a certificate of the seven, every one signed, that a peer - on older code, or a
// dishonest one - hands this seat by its /seating-batch answer or by POST /seating (which stores with keepCert). After the entry close of a round an
// attempt ran for it is not kept, also by a seat restarted inside the attempt; 1 ms before it is. #803 and a round of no retry take it as before.
const certOf = (r, seated, of = role) => encodeSeatingCertificate({ roundId: r.rid, role: of, seated: keys(seated),
  signatures: seated.map((i) => ({ nodePubkey: nodes[i].pubkey, signature: signSeating({ roundId: r.rid, role: of, seated: keys(seated) }, signer(nodes[i])) })) });
const certOfSeven = (r, of = role) => certOf(r, SEVEN, of);
// attempt 1 of the round: its PRESENTs held, nothing signed, entry close 10 min after attempt 1's start
const inAttempt1 = async (only, indices, at) => {
  const world = tableWorld({ only, indices, window: Q + 10 * 60000 });
  const r = world.rounds[at];
  await world.tick(r.close - 50000, r.close + 1000, r.start + 1, r.start + Q - 1);
  r.present = SEVEN;
  r.attempt = 1;
  await world.tick(r.start + Q);
  assert.equal(world.attempt(r), 1);
  return { world, r, entryClose: r.start + Q + 10 * 60000 };
};
const unseated = (agent, r) => { assert.equal(!!agent.certOf(r.rid, role), false, 'no certificate kept'); assert.equal(agent.seatedFor(r.rid, role), null, 'the round stays unseated'); };
for (const [name, only, indices, at] of RETRIED) {
  test(`#5201: ${name}: a retry certificate a peer's batch answer hands 1 ms after entry close is not kept`, async () => {
    const { world, r, entryClose } = await inAttempt1(only, indices, at);
    r.cert = toHex(certOfSeven(r));
    r.until = entryClose + 1;
    await world.tick(entryClose - 1);
    unseated(world.agent, r);
  });
  for (const restarts of [false, true]) {
    test(`#5201: ${name}: a retry certificate POST /seating hands 1 ms after entry close is not kept${restarts ? ', by a seat restarted inside attempt 1' : ''}`, async () => {
      const { world, r, entryClose } = await inAttempt1(only, indices, at);
      const agent = restarts ? world.restart() : world.agent;
      world.at(entryClose + 1);
      assert.equal(agent.keepCert(r.rid, role, certOfSeven(r)).ok, false, 'refused');
      unseated(agent, r);
    });
  }
  // the review of fix round 2: keepCert read entry close before its seven signature checks (9-10 ms measured), so a call begun 1 ms before close
  // kept the certificate after it. Both peer routes store by this keepCert. The clock moves in the middle of the checks here, not by timing
  test(`#5201: ${name}: a retry certificate whose signature checks run past entry close is not kept; one whose checks end before it is`, async () => {
    for (const [to, kept] of [[1, false], [-1, true]]) {
      const { world, r, entryClose } = await inAttempt1(only, indices, at);
      world.at(entryClose - 2);
      const before = world.seatedCalls.length;
      world.onVerify(() => world.at(entryClose + to));
      const k = world.agent.keepCert(r.rid, role, certOfSeven(r));
      world.onVerify(null);
      assert.equal(k.ok, kept, `checks ending at entry close ${to > 0 ? '+' : ''}${to}: ${kept ? 'kept' : 'refused'}`);
      if (kept) { assert.ok(world.agent.certOf(r.rid, role), 'the certificate stands'); assert.equal(world.seatedCalls.length, before + 1, 'onSeated called'); continue; }
      unseated(world.agent, r);
      assert.equal(world.seatedCalls.length, before, 'onSeated not called');
    }
  });
  test(`#5201: ${name}: a retry certificate handed 1 ms before entry close is kept, by the batch answer and by POST /seating`, async () => {
    for (const by of ['batch', 'post']) {
      const { world, r, entryClose } = await inAttempt1(only, indices, at);
      if (by === 'batch') { r.cert = toHex(certOfSeven(r)); await world.tick(entryClose - 1); }
      else { world.at(entryClose - 1); assert.equal(world.agent.keepCert(r.rid, role, certOfSeven(r)).ok, true); }
      assert.ok(world.agent.certOf(r.rid, role), `${by}: the certificate stands`);
      // and it stays after entry close
      await world.tick(entryClose + 1, entryClose + 61000);
      assert.ok(world.agent.certOf(r.rid, role), `${by}: and still stands after entry close`);
    }
  });
}

// #803 and a round of no retry, after entry close (#5206 c15419): a certificate handed by the batch answer or POST /seating is kept only if the round
// holds a verified entry
const NO_RETRY_AFTER_CLOSE = (entries) => test(`#5206: #803 and a round of no retry ${entries.includes(false) ? 'keep no' : 'keep a'} certificate handed after entry close ${entries.includes(false) ? 'with no entry held' : 'with an entry held'}, by the batch answer and by POST /seating`, async () => {
  for (const [name, only] of [['the only round of a table (#803)', false], ['a round of one', true]]) {
    for (const by of ['batch', 'post']) {
      for (const entry of entries) {
        const { agent, rounds, tick, at } = tableWorld({ only, indices: [0] });
        const r = rounds[0];
        r.present = SEVEN;
        await tick(r.close - 50000);
        r.entry = entry;
        if (by === 'batch') { r.cert = toHex(certOfSeven(r)); await tick(r.start + 1); }
        else { at(r.start + 1); assert.equal(agent.keepCert(r.rid, role, certOfSeven(r)).ok, entry, `${name}, ${by}, entry ${entry}: ${entry ? 'kept' : 'refused'}`); }
        assert.equal(!!agent.certOf(r.rid, role), entry, `${name}, ${by}: ${entry ? 'the certificate stands' : 'no certificate'}`);
      }
    }
  }
});
NO_RETRY_AFTER_CLOSE([true]);
NO_RETRY_AFTER_CLOSE([false]);

// The W3k re-review: attempt 1's tick that crosses entry close stores the six peers' signatures (no certificate). They never combine into one later -
// on the next ticks, or at a seat restarted on the same store - and none is served: a batch answer carries this seat's own signature only
for (const [name, only, indices, at] of RETRIED) {
  test(`#5201: ${name}: the peers' signatures a tick across entry close stored make no certificate later, also after a restart`, async () => {
    const world = tableWorld({ only, indices, window: Q + 10 * 60000 });
    const { rounds, tick, attempt, mine } = world;
    const r = rounds[at], entryClose = r.start + Q + 10 * 60000;
    await tick(r.close - 50000, r.close + 1000, r.start + 1, r.start + Q - 1);
    r.present = SEVEN;
    r.attempt = 1;
    await tick(r.start + Q, r.start + Q + 61000, r.start + Q + 65000);
    assert.equal(attempt(r), 1);
    r.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
    r.until = entryClose + 1;
    await tick(entryClose - 1);
    assert.equal(world.agent.sigsOf(r.rid, role).length, 7, 'the six peers\' signatures and this seat\'s are stored');
    delete r.until;
    await tick(entryClose + 5000, entryClose + 61000, entryClose + Q);
    unseated(world.agent, r);
    const agent = world.restart();
    await tick(entryClose + Q + 61000, entryClose + 2 * Q);
    unseated(agent, r);
    const served = agent.batchOf([toHex(r.rid)]).rounds[toHex(r.rid)];
    assert.deepEqual(served.sig[role]?.seated, mine(r), 'only this seat\'s own signature is served');
    assert.equal(served.sig[role]?.node, toHex(nodes[0].pubkey), 'signed by this seat, not a peer: all seven sign the same list');
    assert.equal(served.cert[role], null, 'and no certificate');
  });
}

// The W3t review (kanban #5211), finding 1: entry close read before presigning, not after it. A seat whose first tick after its seating close comes
// 1 ms before entry close signs; its presigning (the round's holds read) runs past entry close here. The clock moves inside that read, not by timing
test('#5206: a seating signature whose presigning runs past entry close is not made; one whose presigning ends before it is', async () => {
  for (const [to, signs] of [[0, false], [-1, true]]) {
    const world = tableWorld({ only: true, indices: [0], holds: true });
    const r = world.rounds[0], entryClose = r.start;
    r.present = SEVEN;
    await world.tick(r.close - 50000);
    assert.equal(world.mine(r), undefined, 'not signed before its seating close');
    world.onHolds(() => world.at(entryClose + to));
    await world.tick(entryClose - 1);
    world.onHolds(null);
    assert.equal(!!world.mine(r), signs, `presigning ending at entry close ${to < 0 ? to : '+0'}: ${signs ? 'signed' : 'nothing signed'}`);
    assert.equal(!!world.agent.batchOf([toHex(r.rid)]).rounds[toHex(r.rid)].sig[role], signs, `its batch door serves ${signs ? 'its' : 'no'} signature`);
  }
});

// finding 2: the after-close refusal waits on evidence that can come later (an entry or lock pulled in), so it is not kept as final. A seat that ran the
// retry refuses the peers' certificates with no evidence, then holds a verified stake lock (or entry) and takes the same ones, with no restart (both
// roles, as above: a check-in with entries is served by its settlement seating, #4318)
for (const [name, only, indices, at] of RETRIED) {
  for (const [evidence, hold] of EVIDENCE) {
    test(`#5206: ${name}: a certificate refused after entry close for want of evidence is taken once ${evidence} is held`, async () => {
      const { world, r } = await backAfterClose(only, indices, at, { ranRetry: true });
      const certs = { game: certOfSeven(r, 'game'), settlement: certOfSeven(r, 'settlement') };
      for (const of of ['game', 'settlement']) assert.equal(world.agent.keepCert(r.rid, of, certs[of]).ok, false, `POST /seating, ${of}, with no entry or lock: refused`);
      // the re-review of fix 1 (finding 1): a repost before the evidence is answered from the refusal cache (#3254), and that answer must not make
      // the refusal final
      let checks = 0; world.onVerify(() => checks++);
      for (const of of ['game', 'settlement']) assert.equal(world.agent.keepCert(r.rid, of, certs[of]).ok, false, `reposted, ${of}, with no entry or lock: refused`);
      world.onVerify(null);
      assert.equal(checks, 0, 'the repost runs no signature check');
      hold(world, r);
      for (const of of ['game', 'settlement']) assert.equal(world.agent.keepCert(r.rid, of, certs[of]).ok, true, `the same certificate, ${of}, with ${evidence}: kept`);
      assert.equal(world.agent.certOf(r.rid, role), toHex(certs[role]), 'GET /seating serves it');
      assert.deepEqual(world.agent.seatedFor(r.rid, role), hex(SEVEN), 'the round is seated by it');
    });
  }
}

// finding 3: a CHANGED certificate after entry close asks for the same evidence as a first one. A seat that ran the retry kept the seven's certificate
// 1 s before entry close; 1 ms after it a different seven's (6 left out for withholding, reserve 7 in: #1681's replacement) comes, by POST /seating
// or as the seating most drawn seats hold (#2245's majority read). With no entry or lock the held one stands and the caller hears the refusal; with a
// lock the replacement is taken as before close. A repost of the held certificate stays accepted
const MOVED = [0, 1, 2, 3, 4, 5, 7], CONFIRM_ASK_MS = 10000;   // the confirm pass's first ask of a round the tick reads no more (seating-agent.js)
for (const [name, only, indices, at] of RETRIED) {
  for (const by of ['post', 'majority']) {
    for (const locked of [false, true]) {
      test(`#5206: ${name}: a different seven's certificate after entry close ${locked ? 'replaces the held one with a lock held' : 'does not replace the held one with no entry or lock'} (${by === 'post' ? 'POST /seating' : 'the majority read'})`, async () => {
        const { world, r, entryClose } = await inAttempt1(only, indices, at);
        const held = certOfSeven(r), moved = certOf(r, MOVED);
        world.at(entryClose - 1000);
        assert.equal(world.agent.keepCert(r.rid, role, held).ok, true, 'the seven\'s certificate is kept 1 s before entry close');
        if (locked) world.lock(r);
        world.at(entryClose + 1);
        if (by === 'post') {
          assert.equal(world.agent.keepCert(r.rid, role, moved).ok, locked, `POST /seating: ${locked ? 'kept' : 'refused'}`);
          // the refusal is answered again with no signature checked (#3254) while no entry or lock comes
          let checks = 0; world.onVerify(() => checks++);
          if (!locked) assert.equal(world.agent.keepCert(r.rid, role, moved).ok, false, 'reposted: refused');
          world.onVerify(null);
          assert.equal(checks, 0, 'the repost runs no signature check');
        }
        else { r.cert = toHex(moved); await world.tick(entryClose + 1, entryClose + 2 * CONFIRM_ASK_MS, entryClose + 61000); }
        assert.equal(world.agent.certOf(r.rid, role), toHex(locked ? moved : held), `GET /seating serves ${locked ? 'the replacement' : 'the certificate held before entry close'}`);
        assert.deepEqual(world.agent.seatedFor(r.rid, role), hex(locked ? MOVED : SEVEN));
        if (!locked) assert.equal(world.agent.keepCert(r.rid, role, held).ok, true, 'a repost of the held certificate is accepted');
      });
    }
  }
}

// the re-review of fix 1, finding 1, on a replacement: the different seven's certificate refused after entry close with no evidence, reposted (answered
// from the refusal cache, #3254) and refused again, is taken when reposted once a verified stake lock is held - no restart between
for (const [name, only, indices, at] of RETRIED) {
  test(`#5206: ${name}: a replacement refused after entry close and reposted before any evidence is taken once a lock is held`, async () => {
    const { world, r, entryClose } = await inAttempt1(only, indices, at);
    const held = certOfSeven(r), moved = certOf(r, MOVED);
    world.at(entryClose - 1000);
    assert.equal(world.agent.keepCert(r.rid, role, held).ok, true, 'the seven\'s certificate is kept 1 s before entry close');
    world.at(entryClose + 1);
    assert.equal(world.agent.keepCert(r.rid, role, moved).ok, false, 'POST /seating, no entry or lock: refused');
    assert.equal(world.agent.keepCert(r.rid, role, moved).ok, false, 'reposted, no entry or lock: refused');
    world.lock(r);
    assert.equal(world.agent.keepCert(r.rid, role, moved).ok, true, 'reposted with a lock held: kept');
    assert.equal(world.agent.certOf(r.rid, role), toHex(moved), 'GET /seating serves the replacement');
    assert.deepEqual(world.agent.seatedFor(r.rid, role), hex(MOVED));
  });
}

// the re-review of fix 1, finding 2: #4891 rule 4's pair (two seatings, each with every signature; #4963's lists) where the lower list hash comes after
// entry close at a seat that ran the retry and holds no entry or lock. Whichever came first, the pair is kept as its proof (GET /seating-equivocation
// reads only these rows, and they keep the round from the prune). The lower list is not taken then: the certificate held stands, here and after a
// restart, and "the lower list hash stands" is not flagged without its certificate (#4963). With a lock held, a repost takes the lower list and its flag
const PAIR = [[0, 1, 2, 3, 4, 5, 8], [0, 1, 2, 3, 4, 6, 7]];
const stored = (world, r) => Object.fromEntries(['seat_equivocations', 'seat_lower_stands'].map((t) => [t, world.db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE round_id = ? AND role = ?`).get(r.rid, role).n]));
for (const [name, only, indices, at] of RETRIED) {
  for (const lowerFirst of [false, true]) {
    test(`#5206: ${name}: #4891's pair with the ${lowerFirst ? 'higher' : 'lower'} list hash 1 ms after entry close and no evidence keeps its proof; the certificate held stands`, async () => {
      const { world, r, entryClose } = await inAttempt1(only, indices, at);
      const idOf = (list) => toHex(seatingId({ roundId: r.rid, role, seated: keys(list) }));
      const [lower, higher] = idOf(PAIR[0]) < idOf(PAIR[1]) ? PAIR : [PAIR[1], PAIR[0]];
      const [first, second] = lowerFirst ? [lower, higher] : [higher, lower];
      const made = new Map(), cert = (list) => { if (!made.has(list)) made.set(list, certOf(r, list)); return made.get(list); };   // each signed once: Schnorr's aux randomness
      world.at(entryClose - 1);
      assert.equal(world.agent.keepCert(r.rid, role, cert(first)).ok, true, 'the first list is kept 1 ms before entry close');
      world.at(entryClose + 1);
      const k = world.agent.keepCert(r.rid, role, cert(second));
      assert.equal(k.ok, lowerFirst, `the second list 1 ms after entry close: ${lowerFirst ? 'the pair recorded' : 'refused'}`);
      const seats = (agent, list, when) => {
        assert.equal(agent.certOf(r.rid, role), toHex(cert(list)), `${when}: GET /seating serves the certificate held`);
        assert.deepEqual(agent.seatedFor(r.rid, role), hex(list), `${when}: the round is seated by it`);
      };
      assert.deepEqual(stored(world, r), { seat_equivocations: 1, seat_lower_stands: lowerFirst ? 1 : 0 }, 'the proof is kept; the flag only with the lower list held');
      assert.equal(world.agent.equivocationOf(r.rid).length, 1, 'GET /seating-equivocation serves the pair');
      seats(world.agent, first, 'no evidence');
      const back = world.restart();
      seats(back, first, 'after a restart');
      assert.deepEqual(stored(world, r), { seat_equivocations: 1, seat_lower_stands: lowerFirst ? 1 : 0 }, 'after a restart: the same rows');
      if (lowerFirst) return;
      world.lock(r);
      const again = back.keepCert(r.rid, role, cert(lower));
      assert.equal(again.ok && again.equivocation, true, 'reposted with a lock held: the lower list hash stands');
      assert.deepEqual(stored(world, r), { seat_equivocations: 1, seat_lower_stands: 1 }, 'with its flag');
      seats(back, lower, 'with a lock held');
      seats(world.restart(), lower, 'with a lock held, after a restart');
    });
  }
}
