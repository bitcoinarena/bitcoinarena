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
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signPresent, signSeating, signSeatingBound, seatingCloseMs, encodeSeatingCertificate, decodeSeatingCertificate, signSeen, seatingId } from '../../arena-protocol/src/seating.js';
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

// This seat is node 0 (`self`). Each round row says which nodes' PRESENTs the peers hand (`present`) and which peers sign which list (`lists`; `rid`: a
// signature made over another round's id; `attempt`: the attempt the peers answer for, #4900; `until`: the clock when their answer for it arrives;
// `cert`: a certificate the peers hand in their answer, hex).
// `naming` (every peer): the peers that name `cert` at GET /seating too; `listed`, `listedBy` (every peer): the entries they list; `entries`: held here.
// `other`: the certificate the other peers name. `asked`: every request but the tick's batches.
// `only`: a round of no table; `window`: entry close after the start; `drawn`: the draw, in score order.
// at: seat -> the seat whose address it gives as its own; end: the table's end as its series says it; silent: seats that answer no view, `views` the views each was asked
function tableWorld({ indices = [0, 113, 225], protocolVersion = 2, only = false, window = 0, drawn: drawnCount = 9, self = 0, at = {}, end = null, verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } } } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const rows = new Map(), rounds = {};
  for (const index of indices) {
    const start = 100 * Q + index * 8000;
    const c = { ...contractFor(keys(SEVEN)), protocolVersion, startTimeMs: BigInt(start), entryCloseMs: BigInt(start + window),
      ...(!only && { gameId: RPS_V2, seriesId: new Uint8Array(32).fill(0x51), roundIndex: index }) };
    const contract = encodeRoundContract(c), rid = roundIdOf(c);
    db.prepare('INSERT INTO rounds VALUES (?, ?)').run(rid, contract);
    rounds[index] = { index, rid, contract, start, close: Number(seatingCloseMs(c)), present: [], lists: [] };
    rows.set(toHex(rid), rounds[index]);
  }
  // a peer's SEEN, handed with its signature from protocol 22 (a member that withholds it is a silent one, kanban #6174)
  const seenOf = (r, i, seated) => { const present = hex(r.present).sort();
    return { present, leftOut: [], signature: toHex(signSeen({ roundId: r.rid, role, seating: seatingId({ roundId: r.rid, role, seated: keys(seated) }), present: present.map(fromHex), leftOut: [] }, signer(nodes[i]))) }; };
  const drawn = nodes.slice(0, drawnCount).map((n, i) => ({ pubkey: n.pubkey, advert: { endpoint: nodes[at[i] ?? i].endpoint } }));
  const asked = [], silent = new Set(), views = {};
  let now = 0;
  const fetcher = async (url) => {
    const u = new URL(url), out = {}, who = nodes.findIndex((n) => n.endpoint === u.origin);
    if (u.pathname !== '/seating-batch') asked.push(u.pathname);
    if (u.pathname === '/seating') {
      const all = Object.values(rounds), r = rows.get(u.searchParams.get('round')), to = rows.get(u.searchParams.get('at')) ?? r;
      // the newest seating at or below the round asked for, as the door answers
      const by = all.filter((x) => x.index >= r.index && x.index <= to.index && (x.cert ?? x.shown)).pop();   // shown: named here, handed in no batch answer
      const cert = by && ((by.naming ?? drawn.map((_, k) => k)).includes(who) ? by.cert ?? by.shown : by.other);
      return cert ? Response.json({ cert, index: by.index }) : new Response('none here', { status: 404 });
    }
    if (u.pathname === '/api/round-result') {
      const r = rows.get(u.searchParams.get('round'));
      views[who] = (views[who] ?? 0) + 1;
      if (!r) return new Response('no such round', { status: 404 });
      if (silent.has(who)) throw new Error('timeout');
      return Response.json({ players: (r.listedOf ? r.listedOf(who) : (r.listedBy ?? SEVEN.concat(7, 8)).includes(who) && r.listed || []).map((entry) => ({ entry })) });
    }
    if (u.pathname === '/seating-batch') {
      const i = nodes.findIndex((n) => n.endpoint === u.origin);
      for (const h of u.searchParams.get('rounds').split(',')) {
        const r = rows.get(h);
        if (r.until) now = r.until;
        const presents = r.present.filter((k) => k !== self).map((k) => ({ role, node: toHex(nodes[k].pubkey),
          present: toHex(signPresent({ roundId: r.rid, role, nodePubkey: nodes[k].pubkey }, signer(nodes[k]))) }));
        const list = r.lists.find((l) => l.by.includes(i));
        const sign = protocolVersion >= 22 ? signSeatingBound : signSeating;
        const sig = list ? { node: toHex(nodes[i].pubkey), seated: hex(list.seated),
          signature: toHex(sign({ roundId: list.rid ?? r.rid, role, seated: keys(list.seated) }, signer(nodes[i]))), ...(protocolVersion >= 22 && { seen: seenOf(r, i, list.seated) }) } : null;
        out[h] = { presents, sig: { [role]: sig }, cert: r.cert ? { [role]: r.cert } : {}, ...(r.attempt ? { attempt: r.attempt } : {}) };
      }
    }
    return Response.json({ rounds: out });
  };
  const logs = [], seatedCalls = [];
  let onVerify = null;   // called on each signature check: a test moves the clock in the middle of keepCert's checks
  const round = { db, entriesOf: (id) => rows.get(toHex(id))?.entries ?? [], pubkey: nodes[self].pubkey, get: (id) => rows.get(toHex(id)) ?? null, playersOf: () => ({ joined: 0 }) };
  // restart(): a new agent on the same store, as a seat restarted
  const make = () => seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(nodes[self]), fetcher, nowMs: () => now,
    log: (l) => logs.push(l), contractOf: () => null, tableEndOf: () => end, takeEntry: async (id, e, by) => { if (rows.get(toHex(id)).nobodyHas?.includes(e)) { asked.push('nobody has it'); return { ok: false }; } rows.get(toHex(id)).entries = [{ entryId: fromHex(e) }]; asked.push(`taken of ${by.length}`); return { ok: true }; }, onSeated: (...a) => seatedCalls.push(a),
    verify: (...x) => { if (onVerify) onVerify(); return verify(...x); } });
  let agent = make();
  const tick = async (...times) => { for (now of times) { await agent.tick(); await agent.settled(); } };
  const mine = (r) => agent.mySignature(r.rid, role)?.seated;
  const attempt = (r) => agent.batchOf([toHex(r.rid)]).rounds[toHex(r.rid)]?.attempt ?? 0;
  return { agent, db, asked, silent, views, rounds, tick, mine, attempt, logs, seatedCalls, restart: () => (agent = make()), at: (ms) => { now = ms; }, onVerify: (f) => { onVerify = f; } };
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

// #803: the only round of a table that started without its certificate is joined late, until its entry close (kanban #5211)
test('#803: the only round of a table with no retry, started without its certificate, is joined late until its entry close', async () => {
  const { agent, rounds, tick, mine } = tableWorld({ indices: [0], window: 80000 });
  const r = rounds[0];
  r.present = SEVEN;
  // the PRESENTs are held before the close; this seat's next tick comes only after the start: it signed nothing
  await tick(r.close - 50000);
  r.lists = [{ by: SEVEN.slice(1), seated: SEVEN }];
  await tick(r.start + 1, r.start + 5000);
  assert.deepEqual(mine(r), hex(SEVEN), 'it signed the seating the six others signed');
  assert.equal(!!agent.certOf(r.rid, role), true, 'the certificate stands');
});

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
// attempt ran for it is not kept, also by a seat restarted inside the attempt; 1 ms before it is.
const certOfSeven = (r) => encodeSeatingCertificate({ roundId: r.rid, role, seated: keys(SEVEN),
  signatures: SEVEN.map((i) => ({ nodePubkey: nodes[i].pubkey, signature: signSeating({ roundId: r.rid, role, seated: keys(SEVEN) }, signer(nodes[i])) })) });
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

// AFTER ENTRY CLOSE NO SEAT SIGNS A SEATING, AND IT TAKES A PEER'S CERTIFICATE ONLY FOR A ROUND THAT WAS ENTERED UNDER IT (kanban #5211, #5216, RULED c15419,
// c15455, c15961, c21020; model spec/tla/seating-closed). "Entered": five of the seven seats the certificate seats name that very seating and list one entry
const ENTRY = '5a'.repeat(32);
const has = (w, r) => !!w.agent.certOf(r.rid, role);
const SIX = [{ by: SEVEN.slice(1), seated: SEVEN }];
const LATE = [1, 5000, 65000, 190000];   // ms after entry close: an ask is made at once, again after 60 s and after 120 s more
for (const [name, only] of [['a table', false], ['a round of one', true]]) {
  // PRESENTs held, then away: its next tick is the test's
  const away = async (opts = {}) => { const w = tableWorld({ only, indices: [0], ...opts }), r = w.rounds[0]; r.present = SEVEN; await w.tick(r.close - 50000); return { w, r }; };
  test(`#5211: ${name}: back after entry close with old PRESENTs and six signatures at hand, a seat signs nothing and certifies nothing`, async () => {
    const { w, r } = await away();
    r.lists = SIX;
    await w.tick(...LATE.map((ms) => r.start + ms));
    assert.deepEqual([w.mine(r) ?? null, has(w, r)], [null, false]);
  });
  test(`#5211: ${name}: a seat that signed before entry close makes no certificate after it`, async () => {
    const { w, r } = await away();
    await w.tick(r.close + 1000);
    assert.deepEqual(w.mine(r), hex(SEVEN));
    r.lists = SIX;
    await w.tick(...LATE.map((ms) => r.start + ms));
    assert.equal(has(w, r), false);
  });
  test(`#5211: ${name}: the last signatures arrive 1 ms after entry close in a tick begun before it: no certificate`, async () => {
    const { w, r } = await away();
    await w.tick(r.close + 1000);
    r.lists = SIX; r.until = r.start + 1;
    await w.tick(r.start - 1);
    assert.equal(has(w, r), false);
  });
  test(`#5211: ${name}: the answers of a tick begun before entry close arrive after it: no second seating is signed for the leading list`, async () => {
    const w = tableWorld({ only, indices: [0] }), r = w.rounds[0], own = hex([0, 1, 2, 3, 4, 5, 7]);
    r.present = [0, 1, 2, 3, 4, 5, 7, 8];
    await w.tick(r.close - 50000, r.close - 15000, r.close + 1000);
    assert.deepEqual(w.mine(r), own);
    r.lists = [{ by: [1, 2, 3, 4], seated: [0, 1, 2, 3, 4, 5] }]; r.until = r.start + 1;
    await w.tick(r.start - 1);
    assert.deepEqual(w.mine(r), own);
  });
  for (const by of ['batch answer', 'POST /seating']) {
    const hand = async (w, r, cert = certOfSeven(r)) => {
      r.cert = toHex(cert);
      if (by === 'POST /seating') { w.at(r.start + 1); assert.equal(w.agent.keepCert(r.rid, role, cert).ok, false); }
      await w.tick(...LATE.map((ms) => r.start + ms));
    };
    test(`#5211: ${name}: a certificate handed after entry close by ${by} is not taken while nobody entered`, async () => {
      const { w, r } = await away();
      await hand(w, r);
      assert.equal(has(w, r), false);
      assert.ok(w.asked.includes('/api/round-result'), 'its seats were asked');
    });
    test(`#5211: ${name}: a certificate handed after entry close by ${by} is taken once its seats list an entry, which is held then too`, async () => {
      const { w, r } = await away();
      r.listed = [ENTRY];
      await hand(w, r);
      assert.equal(has(w, r), true);
      assert.deepEqual(r.entries.map((e) => toHex(e.entryId)), [ENTRY]);
    });
    test(`#5211: ${name}: a certificate with one bad signature handed by ${by} is not taken, and no seat is asked for its sake`, async () => {
      const { w, r } = await away();
      r.listed = [ENTRY]; r.entries = [{ entryId: fromHex(ENTRY) }];
      const c = decodeSeatingCertificate(certOfSeven(r));
      c.signatures[3] = { ...c.signatures[3], signature: new Uint8Array(64).fill(7) };
      await hand(w, r, encodeSeatingCertificate(c));
      assert.equal(has(w, r), false);
      assert.deepEqual(w.asked.filter((p) => p === '/api/round-result' || p.startsWith('taken')), []);
    });
  }
  test(`#5211: ${name}: a certificate taken before entry close stands after it`, async () => {
    const { w, r } = await away();
    w.at(r.start - 1);
    assert.equal(w.agent.keepCert(r.rid, role, certOfSeven(r)).ok, true);
    await w.tick(...LATE.map((ms) => r.start + ms));
    assert.equal(has(w, r), true);
  });
  test(`#5211: ${name}: a seat that ran a retry takes the certificate of a round that was entered, too`, async () => {
    const { world: w, r, entryClose } = await inAttempt1(only, [0], 0);
    r.listed = [ENTRY]; r.entries = [{ entryId: fromHex(ENTRY) }]; r.cert = toHex(certOfSeven(r));
    w.at(entryClose + 1);
    w.agent.keepCert(r.rid, role, certOfSeven(r));
    await w.tick(...LATE.map((ms) => entryClose + ms));
    assert.equal(has(w, r), true);
  });
  test(`#5211: ${name}: before entry close a late seat still signs and certifies`, async () => {
    const { w, r } = await away({ window: 80000 });
    r.lists = SIX;
    await w.tick(only ? r.start - 1 : r.start + 1);
    assert.equal(has(w, r), true);
  });
  // who is a witness: five of the seven, each seated by that certificate and naming it as its own
  for (const [what, set, taken] of [
    ['five of its seats list the entry', { listedBy: [1, 2, 3, 4, 5] }, true],
    ['four of its seats and both unseated ones list it', { listedBy: [1, 2, 3, 4, 7, 8] }, false],
    ['all list it, four of its seats name that seating as their own', { naming: [1, 2, 3, 4] }, false],
    ['its four seats that stayed took the entry, the three others were away across the close', { naming: [3, 4, 5, 6], listedBy: [3, 4, 5, 6] }, false],
  ]) test(`#5216: ${name}: a certificate after entry close when ${what}: ${taken ? 'taken' : 'not taken'}`, async () => {
    const { w, r } = await away();
    Object.assign(r, { listed: [ENTRY], cert: toHex(certOfSeven(r)), ...set });
    await w.tick(...LATE.map((ms) => r.start + ms));
    assert.equal(has(w, r), taken);
    if (!taken) assert.equal(r.entries, undefined, 'nor is the entry');
  });
}
for (const signed of [false, true]) test(`#5211: entry close comes while the others' signatures are checked: a seat that ${signed ? 'signed makes no certificate' : 'did not sign yet signs nothing'}`, async () => {
  for (const passes of [false, true]) {
    const w = tableWorld({ indices: [0, 1], window: 80000 }), r = w.rounds[0];
    r.present = SEVEN;
    await w.tick(r.close - 50000, ...(signed ? [r.close + 1000] : []));
    r.lists = SIX;
    if (passes) w.onVerify(() => w.at(r.start + 80001));
    await w.tick(r.start + 79999);
    assert.deepEqual([w.mine(r), has(w, r)], passes ? [signed ? hex(SEVEN) : undefined, false] : [hex(SEVEN), true]);
  }
});
test('#5211: a table certificate after the table\'s last close is taken when only a later round it seats was entered', async () => {
  const w = tableWorld({ indices: [0, 1] }), [r, later] = [w.rounds[0], w.rounds[1]];
  later.listed = [ENTRY]; r.cert = toHex(certOfSeven(r));
  w.at(later.start + 1);
  w.agent.keepCert(r.rid, role, certOfSeven(r));
  await w.tick(...LATE.map((ms) => later.start + ms));
  assert.equal(has(w, r), true);
});
test('#5211: three members of a table away across its first close take its certificate while a later round is open, and that round has seven seats', async () => {
  for (const [self, lastOpen] of [[4, true], [5, true], [6, true], [6, false]]) {
    const w = tableWorld({ indices: [0, 1, 2], self }), r = w.rounds[0], last = w.rounds[2];
    r.cert = toHex(certOfSeven(r)); r.naming = [0, 1, 2, 3];
    await w.tick(lastOpen ? last.start - 1 : last.start + 1);
    assert.deepEqual(w.agent.seatedFor(w.rounds[1].rid, role), lastOpen ? hex(SEVEN) : null);
    assert.equal(w.mine(r), undefined, 'taken, never signed');
    if (lastOpen) assert.deepEqual(w.asked.filter((p) => p === '/api/round-result'), [], 'and no seat is asked for an entry');
  }
});
test('#5216: the seats\' newer check-in is not read as the seating a late seat was handed: the rounds before it are', async () => {
  const w = tableWorld({ indices: [0, 1, 113, 114] }), [r, checkIn, last] = [w.rounds[0], w.rounds[113], w.rounds[114]];
  r.cert = toHex(certOfSeven(r)); checkIn.cert = toHex(certOfSeven(checkIn)); last.listed = [ENTRY];
  w.at(last.start + 1);
  w.agent.keepCert(r.rid, role, certOfSeven(r));
  const times = [1, 61000, 200000, 500000, 1000000, 2000000, 4000000].map((ms) => last.start + ms);
  await w.tick(...times);
  assert.equal(has(w, r), false, 'only a round of the check-in\'s was entered');
  w.rounds[1].listed = [ENTRY];
  for (let i = 1; i <= 16; i++) await w.tick(last.start + 4000000 + i * 1800000);
  assert.equal(has(w, r), true, 'a round before it was');
});
test('#5216: in a table of 601 rounds the only entry, of round 5, is found at the second ask, and the one of round 595 too', async () => {
  for (const entered of [5, 595]) {
    const w = tableWorld({ indices: [0, entered, 600] }), r = w.rounds[0], end = w.rounds[600].start;
    r.cert = toHex(certOfSeven(r)); w.rounds[entered].listed = [ENTRY];
    w.at(end + 1);
    w.agent.keepCert(r.rid, role, certOfSeven(r));
    await w.tick(end + 1);
    assert.equal(has(w, r), false, 'eight rounds an ask');
    assert.equal(w.asked.filter((p) => p === '/api/round-result').length, 8 * 6);
    await w.tick(end + 61000);
    assert.equal(has(w, r), true, `the entry of round ${entered}`);
  }
});
test('#5216: a seat restarted while it asks for an entry asks on, handed nothing again, and has nothing left to ask once it took the certificate', async () => {
  for (const only of [true, false]) {
    const w = tableWorld({ only, indices: [0] }), r = w.rounds[0], kept = () => w.db.prepare('SELECT COUNT(*) AS n FROM seat_entry_asks').get().n;
    w.at(r.start + 1);
    w.agent.keepCert(r.rid, role, certOfSeven(r));
    await w.tick(r.start + 2);
    assert.deepEqual([has(w, r), kept()], [false, 1]);
    const agent = w.restart();
    r.listed = [ENTRY]; r.shown = toHex(certOfSeven(r));
    await w.tick(r.start + 700000);
    assert.deepEqual([agent.seatedFor(r.rid, role), kept()], [hex(SEVEN), 0]);
  }
});
test('#5216: a seated member that gives another\'s address as its own takes no witness away, and adds none', async () => {
  for (const [at, taken] of [[{ 6: 1 }, true], [{ 6: 1, 5: 1 }, false]]) {
    const w = tableWorld({ only: true, indices: [0], at }), r = w.rounds[0];
    r.cert = toHex(certOfSeven(r)); r.listed = [ENTRY];
    await w.tick(r.start + 1);
    assert.equal(has(w, r), taken, `${new Set([1, 2, 3, 4, 5, 6].map((i) => at[i] ?? i)).size} addresses, five needed`);
  }
});
const idsOf = (n) => Array.from({ length: n }, (_, i) => i.toString(16).padStart(64, 'a'));
test('#5216: of the ids its witnesses list an ask tries four, the ones more of them list first', async () => {
  for (const real of [false, true]) {
    const w = tableWorld({ only: true, indices: [0] }), r = w.rounds[0], madeUp = idsOf(40);
    r.cert = toHex(certOfSeven(r)); r.nobodyHas = madeUp;
    r.listedOf = (who) => [...(who === 6 ? [] : madeUp), ...(real ? [ENTRY] : [])];
    await w.tick(r.start + 1);
    assert.deepEqual([has(w, r), w.asked.filter((p) => p === 'nobody has it').length], real ? [true, 0] : [false, 4]);
  }
});
test('#5216: each ask tries the next four of the ids listed, whatever order they are listed in', async () => {
  const w = tableWorld({ only: true, indices: [0] }), r = w.rounds[0], ids = idsOf(9), at = (...order) => order.map((i) => ids[i]);
  r.cert = toHex(certOfSeven(r)); r.nobodyHas = ids.filter((_, i) => i !== 5);
  r.listed = ids;
  await w.tick(r.start + 1);
  assert.equal(has(w, r), false);
  r.listed = at(0, 1, 2, 3, 4, 6, 7, 8, 5);
  await w.tick(r.start + 61000);
  assert.equal(has(w, r), true);
});
test('#5216: a seat restarted between two asks waits out the pause it had reached, not a minute', async () => {
  const w = tableWorld({ only: true, indices: [0] }), r = w.rounds[0], asks = () => w.asked.filter((p) => p === '/seating').length / 6, at = (s) => w.tick(r.start + s * 1000);
  r.cert = toHex(certOfSeven(r));
  for (const s of [1, 62, 183, 424]) await at(s);
  assert.equal(asks(), 4);
  w.restart();
  for (const s of [425, 500, 903]) await at(s);
  assert.equal(asks(), 4, 'eight minutes after the fourth');
  await at(905);
  assert.equal(asks(), 5);
  await at(1800);
  assert.equal(asks(), 5, 'and sixteen after the fifth');
});
test('#5211: a certificate posted while strangers fill their half of the asks is asked for once the seat reads it itself, and only then', async () => {
  const strangers = Array.from({ length: 256 }, (_, i) => i + 1), w = tableWorld({ only: true, indices: [0, ...strangers], protocolVersion: 40, verify: () => true }), r = w.rounds[0];
  const signed = (x, list) => { const signatures = keys(list).map((nodePubkey) => ({ nodePubkey, signature: new Uint8Array(64).fill(1) }));
    return encodeSeatingCertificate({ roundId: x.rid, role, seated: keys(list), signatures, justifications: [], presigs: [], seen: [{ present: hex([0, 1, 2, 3, 4, 5, 6, 7]).sort().map(fromHex), leftOut: [], signatures }] }); };
  const kept = () => w.db.prepare('SELECT COUNT(*) AS n FROM seat_entry_asks').get().n, now = w.rounds[256].start + 1, held = [0, 1, 2, 3, 4, 5, 7];
  w.at(r.start - 1);
  assert.equal(w.agent.keepCert(r.rid, role, signed(r, held)).ok, true);
  w.at(now);
  for (const i of strangers) w.agent.keepCert(w.rounds[i].rid, role, signed(w.rounds[i], SEVEN), { from: `198.51.100.${i >> 5}` });
  for (let i = 0; i < 2; i++) w.agent.keepCert(r.rid, role, signed(r, SEVEN), { from: '203.0.113.1' });
  assert.equal(kept(), 256);
  w.agent.keepCert(r.rid, role, signed(r, SEVEN));
  assert.equal(kept(), 257);
  r.shown = toHex(signed(r, SEVEN)); r.listed = [ENTRY];
  for (let i = 0; i < 70; i++) await w.tick(now + i * 100);
  assert.deepEqual(w.agent.seatedFor(r.rid, role), hex(SEVEN));
});
test('#5216: a witness that gives no answer is asked for one round of an ask, and the entry is found without it', async () => {
  const w = tableWorld({ indices: [0, 1, 2, 3, 4, 5, 6, 7] }), r = w.rounds[0];
  r.cert = toHex(certOfSeven(r)); w.rounds[3].listed = [ENTRY]; w.silent.add(6);   // 3: the last of the eight that is read
  await w.tick(w.rounds[7].start + 1);
  assert.deepEqual([has(w, r), w.views[6], w.views[5]], [true, 1, 8]);
});
test('#5216: a table cut before a certificate\'s own round ends at that round', async () => {
  const w = tableWorld({ indices: [0, 113], end: { index: 50, closeMs: 1n } }), r = w.rounds[113];
  r.cert = toHex(certOfSeven(r));
  w.at(r.start + 1);
  w.agent.keepCert(r.rid, role, certOfSeven(r));
  await w.tick(r.start + 1);
  assert.equal(has(w, r), false);
  r.listed = [ENTRY];
  await w.tick(r.start + 61000);
  assert.deepEqual(w.agent.seatedFor(r.rid, role), hex(SEVEN));
});
test('#5216: certificates strangers post fill half the list of asks and no more, one caller 60 a minute, posted again too, and none a day old; what the seat reads itself is asked', async () => {
  const w = tableWorld({ only: true, indices: Array.from({ length: 330 }, (_, i) => i), verify: () => true }), kept = () => w.db.prepare('SELECT COUNT(*) AS n FROM seat_entry_asks').get().n;
  const signed = (r) => encodeSeatingCertificate({ roundId: r.rid, role, seated: keys(SEVEN), signatures: keys(SEVEN).map((nodePubkey) => ({ nodePubkey, signature: new Uint8Array(64).fill(1) })) });
  const post = (i, from) => w.agent.keepCert(w.rounds[i].rid, role, signed(w.rounds[i]), { from });
  const r = w.rounds[329], now = r.start + 1;
  w.at(now);
  for (let i = 0; i < 320; i++) assert.equal(post(i, `198.51.100.${Math.floor(i / 50)}`).late, true);
  assert.equal(kept(), 256);
  r.cert = toHex(signed(r)); r.listed = [ENTRY];
  for (let i = 0; i < 70; i++) await w.tick(now + i * 100);
  assert.equal(has(w, r), true, 'read in a batch answer, asked beside the 256');
  assert.equal(w.asked.filter((p) => p === '/seating').length, 257 * 6, 'each once within its first minute');
  await w.tick(w.rounds[99].start + 24 * 3600000);
  assert.equal(kept(), 156, 'a hundred are a day old');
  for (let i = 0; i < 100; i++) post(i, '203.0.113.1');
  assert.equal(kept(), 156, 'and none of them is asked for again');
  for (let i = 256; i < 320; i++) post(i, '203.0.113.2');
  assert.equal(kept(), 156 + 60);
});
test('#5216: for a round nobody entered a seat asks at most 53 times in the day after its close, each seat of it twice, and then no more', async () => {
  const w = tableWorld({ only: true, indices: [0] }), r = w.rounds[0];
  r.present = SEVEN;
  await w.tick(r.close - 50000);
  r.cert = toHex(certOfSeven(r));
  for (let ms = 1; ms < 30 * 3600000; ms += 60000) await w.tick(r.start + ms);
  assert.equal(has(w, r), false);
  const named = w.asked.filter((p) => p === '/seating').length, listed = w.asked.filter((p) => p === '/api/round-result').length;
  assert.equal(listed, named);
  assert.ok(named > 45 * 6 && named <= 53 * 6, `${named} requests to the six others`);
});
for (const [when, ms, moved] of [['1 ms before entry close: it signs', -1, true], ['1 ms after it: it does not', 1, false]]) {
  test(`#5211: the answers that make a member sign a second seating (#738) arrive ${when}`, async () => {
    const w = tableWorld({ indices: [0] }), r = w.rounds[0], own = hex([0, 1, 2, 3, 4, 5, 7]);
    r.present = [0, 1, 2, 3, 4, 5, 7, 8];
    await w.tick(r.close - 50000, r.close - 15000, r.close + 1000);
    assert.deepEqual(w.mine(r), own);
    r.present = [0, 1, 2, 3, 4, 5, 6, 7, 8]; r.lists = [{ by: [1, 2], seated: SEVEN }]; r.until = r.start + ms;
    await w.tick(r.start - 2);
    assert.deepEqual(w.mine(r), moved ? hex(SEVEN) : own);
  });
}
// Two complete seatings that share six members. By the code's own order `last` stands over `first`: below 22 the one that left a member out, from 22 on the later
const certOf = (r, list, v) => {
  const ids = { roundId: r.rid, role, seated: keys(list) }, present = hex([0, 1, 2, 3, 4, 5, 6, 7]).sort().map(fromHex), seating = seatingId(ids);
  return encodeSeatingCertificate({ ...ids, signatures: list.map((i) => ({ nodePubkey: nodes[i].pubkey, signature: (v >= 22 ? signSeatingBound : signSeating)(ids, signer(nodes[i])) })),
    ...(v >= 22 && { justifications: [], presigs: [], seen: [{ present, leftOut: [],
      signatures: list.map((i) => ({ nodePubkey: nodes[i].pubkey, signature: signSeen({ roundId: r.rid, role, seating, present, leftOut: [] }, signer(nodes[i])) })) }] }) });
};
const LESS = [0, 1, 2, 3, 4, 5, 7], seats = (w, r) => w.agent.seatedFor(r.rid, role);
for (const [v, first, last, only] of [[2, SEVEN, LESS, true], [40, LESS, SEVEN, true], [2, SEVEN, LESS, false], [40, LESS, SEVEN, false]]) {
  const kind = `protocol ${v}, ${only ? 'a round of one' : 'the last round of a table'}`;
  // it held `first` before the close, `last` was completed after it
  const holding = (opts = {}) => {
    const w = tableWorld({ only, indices: [0], protocolVersion: v, ...opts }), r = w.rounds[0];
    w.at(r.start - 1);
    const k = w.agent.keepCert(r.rid, role, certOf(r, first, v));
    assert.equal(k.ok, true, k.why);
    r.cert = toHex(certOf(r, last, v));
    return { w, r };
  };
  const times = (r) => [1, 6000, 40000, 120000, 300000].map((ms) => r.start + ms);
  test(`#5211: ${kind}: a seating completed after entry close does not replace the one held while nobody entered`, async () => {
    const { w, r } = holding();
    w.at(r.start + 1);
    w.agent.keepCert(r.rid, role, certOf(r, last, v));
    await w.tick(...times(r));
    assert.deepEqual(seats(w, r), hex(first));
  });
  test(`#5211: ${kind}: it replaces the one held once its seats list an entry, at a seat restarted since too`, async () => {
    for (const restarts of [false, true]) {
      const { w, r } = holding();
      await w.tick(r.start + 1, r.start + 2);
      assert.deepEqual(seats(w, r), hex(first));
      r.listed = [ENTRY];
      const agent = restarts ? w.restart() : w.agent;
      await w.tick(...times(r).map((ms) => ms + 60000), r.start + 700000);
      assert.deepEqual(agent.seatedFor(r.rid, role), hex(last), restarts ? 'restarted' : 'running');
    }
  });
  test(`#5211: ${kind}: a late seat that holds the entry and is handed one of two seatings ends on the one the eight others show`, async () => {
    const w = tableWorld({ only, indices: [0], protocolVersion: v }), r = w.rounds[0];
    r.present = SEVEN;
    await w.tick(r.close - 50000);
    r.entries = [{ entryId: fromHex(ENTRY) }]; r.listed = [ENTRY];
    w.at(r.start + 1);
    w.agent.keepCert(r.rid, role, certOf(r, last, v));
    r.cert = toHex(certOf(r, first, v));
    await w.tick(...times(r));
    assert.deepEqual(seats(w, r), hex(first));
  });
}
test('#5211: while a later round of the table is open a held certificate still gives way to the seating that stands', async () => {
  for (const open of [true, false]) {
    const w = tableWorld({ indices: [0, 1], protocolVersion: 40 }), [r, later] = [w.rounds[0], w.rounds[1]];
    await w.tick(r.start - 1);
    assert.equal(w.agent.keepCert(r.rid, role, certOf(r, LESS, 40)).ok, true);
    w.at(later.start + (open ? -1 : 1));
    w.agent.keepCert(r.rid, role, certOf(r, SEVEN, 40));
    assert.deepEqual(seats(w, r), hex(open ? SEVEN : LESS));
  }
});
