// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE STALL TICK READS ONLY ROUNDS IT CAN STILL ACT ON (kanban #5166, from the #5163 profile: the tick 9 % of a seat, every 60 s over every round
// of 7 days, each contract decoded again). Two seats on the same fixture world, side by side over four hours of passes: one runs the tick as it
// was (every round of the sources, noteRound each), the other the book's tick. Every pass must sign the same notes (round, stage, silent seats),
// and the book's tick must not read again a round no later pass can act on - old settled rounds, rounds off the stall rule, rounds whose every
// stage is noted or past. A settled round whose settlement goes back (a lock row replaced) or that gets a new settlement pass is read again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { stallBook } from '../src/stall-book.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { STALL_STAGE, verifyStallNote, stallsOut } from '../../arena-protocol/src/stall.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { NO_QUORUM_FINAL_GRACE_MS } from '../../arena-protocol/src/constants.js';
import { contractFor } from './window-fixture.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secretOf = (i) => new Uint8Array(32).fill(i);
const keyOf = (i) => schnorr.getPublicKey(secretOf(i));
const hexOf = (i) => toHex(keyOf(i));
const SEATS = [0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27], ME = 0x21;
const DAY = 86400000, MIN = 60000;
const P0 = 30 * DAY;                         // the first pass
const PASSES = 240;                          // four hours, a pass a minute
const STAGE_NAME = Object.fromEntries(Object.entries(STALL_STAGE).map(([k, v]) => [v, k]));

/** A contract whose chosen moment ('ownFinal', 'entriesDue', 'entryClose', 'settleDue') falls at `atMs`. */
function contractAt(moment, atMs, { version = 26, salt = 0 } = {}) {
  const base = { ...contractFor(SEATS.map(keyOf), 0n, ['wss://r.example']), protocolVersion: version };
  const w = windowsOf(base);
  const at = { ownFinal: w.ownFinalAfterMs, entriesDue: w.ownFinalAfterMs + NO_QUORUM_FINAL_GRACE_MS, entryClose: BigInt(base.entryCloseMs) + 60000n, settleDue: w.finalAfterMs + 7200000n }[moment];
  const d = BigInt(atMs) - at + BigInt(salt);
  return { ...base, startTimeMs: base.startTimeMs + d, entryCloseMs: base.entryCloseMs + d, committeeTimeMs: base.committeeTimeMs + d };
}

/** One seat's world: a real store, the round's methods the stall book reads, every contract read counted by round. */
function worldOf(rounds) {
  const db = openStore();
  db.exec('PRAGMA foreign_keys = OFF');
  const bytes = new Map(), member = new Map(), reads = new Map();
  for (const r of rounds) { bytes.set(r.hex, encodeRoundContract(r.c)); member.set(r.hex, r.member !== false); }
  const round = {
    db, pubkey: keyOf(ME), now: () => P0,
    contractOf: (rid) => { const k = toHex(rid); reads.set(k, (reads.get(k) || 0) + 1); const b = bytes.get(k); return b ? decodeRoundContract(b) : null; },
    signerNodes: (rid) => (member.get(toHex(rid)) ? SEATS.map(keyOf) : [keyOf(0x22), keyOf(0x23)]),
    settlePassesOf: (rid) => db.prepare('SELECT scope, step, silent, made_ms FROM settle_passes WHERE round_id = ?').all(Buffer.from(rid))
      .map((r) => ({ scope: r.scope, step: r.step, silent: JSON.parse(r.silent), madeMs: r.made_ms })),
    lockSettlement: (rid) => db.prepare('SELECT state FROM lock_settlements WHERE round_id = ?').get(Buffer.from(rid)) || null,
    fedLockSettlement: (rid, f) => db.prepare('SELECT state FROM fed_lock_settlements WHERE round_id = ? AND federation_id = ?').get(Buffer.from(rid), f) || null,
  };
  const book = stallBook({ round, presence: null, verify, sign: (d) => schnorr.sign(d, secretOf(ME)), stateOf: () => 'PROVISIONALLY_FINAL', settlementPointOf: () => 0 });
  const w = {
    db, round, book, reads,
    pass: (rid, silent, madeMs, scope = '') => db.prepare('INSERT OR REPLACE INTO settle_passes (round_id, scope, step, silent, made_ms) VALUES (?, ?, ?, ?, ?)').run(Buffer.from(rid), scope, 'acks', JSON.stringify(silent.map(hexOf)), madeMs),
    lock: (rid, state, madeMs) => db.prepare('INSERT OR REPLACE INTO lock_settlements (round_id, txid, message, signature, state, why, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?)').run(Buffer.from(rid), 'aa'.repeat(32), Buffer.alloc(1), Buffer.alloc(1), state, '', madeMs),
    fedLock: (rid, fed, state, madeMs) => db.prepare('INSERT OR REPLACE INTO fed_lock_settlements (round_id, federation_id, txid, message, signature, state, why, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(Buffer.from(rid), fed, 'bb'.repeat(32), Buffer.alloc(1), Buffer.alloc(1), state, '', madeMs),
    voidWith: (rid, entry, heardSeats, decidedMs, seenMs) => {
      db.prepare('INSERT INTO no_quorum (entry_id, round_id, outcome, why, decided_ms) VALUES (?, ?, ?, ?, ?)').run(Buffer.from(entry), Buffer.from(rid), 'VOID', 'fixture', decidedMs);
      for (const s of heardSeats) db.prepare('INSERT INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)').run(Buffer.from(rid), Buffer.from(entry), Buffer.from(keyOf(s)), Buffer.alloc(32), Buffer.alloc(1), seenMs);
    },
    finalSig: (rid, entry, s, seenMs) => db.prepare('INSERT INTO final_sigs (round_id, entry_id, run_id, signer_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)').run(Buffer.from(rid), Buffer.from(entry), Buffer.alloc(32, 7), Buffer.from(keyOf(s)), Buffer.alloc(1), seenMs),
  };
  return w;
}

/** The tick as it was before #5166 (stall-book.js at the #5163 roll): every round of the sources each pass, noteRound for each under the rule. */
function oldTicker(w) {
  let lastTick = null;
  return (nowMs) => {
    const now = BigInt(nowMs);
    const upSinceMs = lastTick !== null && now - lastTick <= 300000n ? lastTick : now;
    lastTick = now;
    const since = Number(now - 7n * 86400000n);
    const rows = w.db.prepare(`SELECT DISTINCT round_id FROM no_quorum WHERE outcome = 'VOID' AND decided_ms > ?
      UNION SELECT DISTINCT round_id FROM settle_passes WHERE made_ms > ?
      UNION SELECT DISTINCT round_id FROM final_sigs WHERE seen_ms > ?
      UNION SELECT DISTINCT round_id FROM hosting_probes WHERE last_ms > ?`).all(since, since, Number(now - 3600000n), since);
    const made = [];
    for (const r of rows) {
      const rid = new Uint8Array(r.round_id), c = w.round.contractOf(rid);
      if (!c || !stallsOut(c)) continue;
      made.push(...w.book.noteRound(rid, c, nowMs, { upSinceMs }));
    }
    w.db.prepare('DELETE FROM stall_notes WHERE close_ms < ?').run(since);
    return made;
  };
}

const hx = (x) => (typeof x === 'string' ? x : toHex(x));
const said = (made) => made.map((b) => { const n = verifyStallNote(b, { verify }).note; return `${hx(n.roundId).slice(0, 12)} ${STAGE_NAME[n.stage]} ${[...n.silent].map(hx).sort().join(',')}`; }).sort();
const R = (c, extra = {}) => ({ c, rid: roundId(c), hex: toHex(roundId(c)), ...extra });
const at = (i) => P0 + i * MIN;

/** The fixture: each state the old sweep walked, and its events during the four hours. */
function scenario() {
  const rounds = {
    result: R(contractAt('ownFinal', at(20) + 30000)),                      // RESULT crosses between passes 20 and 21: seats 0x24.. silent on a VOID
    final: R(contractAt('entriesDue', at(40) + 30000)),                     // FINAL crosses between passes 40 and 41: only this seat signed FINAL
    hosting: R(contractAt('entryClose', at(60) + 30000, { version: 41 })), // HOSTING due after pass 60: 0x22 missed two probes
    settleOpen: R(contractAt('settleDue', at(80) + 30000)),                 // SETTLEMENT due after pass 80: a pass that never landed
    wake: R(contractAt('ownFinal', P0 - 5 * DAY)),                          // settled 5 days ago; its lock row goes back to SUBMITTING at pass 120
    newPass: R(contractAt('ownFinal', P0 - 2 * DAY)),                       // a VOID, no settlement pass; a pass that names 0x25 comes at pass 150
    fedWake: R(contractAt('ownFinal', P0 - 3 * DAY)),                       // settled in a federation; that federation's row goes back at pass 170
    offRule: R(contractAt('ownFinal', P0 - 1 * DAY, { version: 20 })),      // not under the stall rule: never acted on
    notMember: R(contractAt('settleDue', P0 - DAY), { member: false }),     // this seat does not sit in it: never acted on, never quiet
    gone: { c: null, rid: new Uint8Array(32).fill(9), hex: toHex(new Uint8Array(32).fill(9)) },   // a source row with no round held
  };
  const old = [];
  for (let i = 0; i < 100; i++) old.push(R(contractAt('ownFinal', P0 - 6 * DAY + i * MIN, { salt: i })));   // 100 settled rounds, 6 days old
  return { rounds, old, all: [...Object.values(rounds).filter((r) => r.c), ...old] };
}

function seed(w, { rounds, old }) {
  const e = (n) => new Uint8Array(32).fill(n);
  const wr = windowsOf(rounds.result.c);
  w.voidWith(rounds.result.rid, e(1), [ME, 0x22, 0x23], P0 - 10 * MIN, Number(wr.rerunDeadlineMs) - 1000);
  w.finalSig(rounds.final.rid, e(2), ME, P0);
  const close = Number(rounds.hosting.c.entryCloseMs);
  w.book.probed(rounds.hosting.rid, hexOf(0x22), false, close - 120000); w.book.probed(rounds.hosting.rid, hexOf(0x22), false, close - 60000);
  w.pass(rounds.settleOpen.rid, [0x24], P0 - 30 * MIN);
  w.pass(rounds.wake.rid, [0x23], P0 - 5 * DAY); w.lock(rounds.wake.rid, 'ACCEPTED', P0 - 5 * DAY);
  w.voidWith(rounds.newPass.rid, e(3), [0x22], P0 - 2 * DAY, P0 - 2 * DAY);
  w.pass(rounds.fedWake.rid, [0x26], P0 - 3 * DAY, 'fed-a'); w.fedLock(rounds.fedWake.rid, 'fed-a', 'ACCEPTED', P0 - 3 * DAY);
  w.pass(rounds.offRule.rid, [0x22], P0 - DAY);
  w.pass(rounds.notMember.rid, [0x22], P0 - DAY);
  w.pass(rounds.gone.rid, [0x22], P0 - DAY);
  for (const r of old) { w.pass(r.rid, [0x22], P0 - 6 * DAY); w.lock(r.rid, 'ACCEPTED', P0 - 6 * DAY); }
}

function events(w, i, { rounds }) {
  if (i === 120) w.lock(rounds.wake.rid, 'SUBMITTING', at(i) - 1000);
  if (i === 150) w.pass(rounds.newPass.rid, [0x25], at(i) - 1000);
  if (i === 170) w.fedLock(rounds.fedWake.rid, 'fed-a', 'SUBMITTING', at(i) - 1000);
}

test('#5166 the book\'s tick signs every note the 7-day sweep signed, pass by pass, and reads only rounds a pass can still act on', async () => {
  const sc = scenario();
  const before = worldOf(sc.all), after = worldOf(sc.all);
  seed(before, sc); seed(after, sc);
  const oldTick = oldTicker(before);
  const allOld = [], allNew = [];
  let oldReads = 0, newReads = 0;
  const readsAt = [];
  for (let i = 0; i < PASSES; i++) {
    events(before, i, sc); events(after, i, sc);
    const r0 = [...before.reads.values()].reduce((a, b) => a + b, 0), n0 = after.book.quietReads();
    const a = said(oldTick(at(i))), b = said(await after.book.tick(at(i)));
    assert.deepEqual(b, a, `pass ${i}: the same notes`);
    allOld.push(...a); allNew.push(...b);
    oldReads += [...before.reads.values()].reduce((x, y) => x + y, 0) - r0;
    newReads += after.book.quietReads() - n0;
    readsAt.push(after.book.quietReads() - n0);
  }
  // the parity is not empty: every stage, every wake, was signed in it
  const want = [['result', 'RESULT', [0x24, 0x25, 0x26, 0x27]], ['final', 'FINAL', [0x22, 0x23, 0x24, 0x25, 0x26, 0x27]], ['hosting', 'HOSTING', [0x22]],
    ['settleOpen', 'SETTLEMENT', [0x24]], ['wake', 'SETTLEMENT', [0x23]], ['newPass', 'SETTLEMENT', [0x25]], ['fedWake', 'SETTLEMENT', [0x26]]];
  for (const [k, stage, silent] of want) {
    const line = `${sc.rounds[k].hex.slice(0, 12)} ${stage} ${silent.map(hexOf).sort().join(',')}`;
    assert.equal(allNew.filter((x) => x === line).length, 1, `${k}: one ${stage} note; signed: ${allNew.join(' / ')}; want ${line}`);
  }
  assert.equal(allNew.length, want.length, 'nothing else signed');
  // what was read: the old sweep read every round of the sources every pass; the book reads a quiet round once
  const sources = sc.all.length + 1;   // + the source row with no round
  assert.ok(oldReads >= (sources - 1) * PASSES, `the old sweep read ${oldReads}`);
  for (const r of [...sc.old, sc.rounds.offRule]) assert.equal(after.reads.get(r.hex), 1, 'a settled or off-rule round: read once, on the first pass');
  assert.equal(after.reads.get(sc.rounds.wake.hex), 2, 'woken once by its lock row');
  assert.equal(after.reads.get(sc.rounds.fedWake.hex), 2, 'woken once by its federation row');
  assert.equal(after.reads.get(sc.rounds.notMember.hex), PASSES, 'a round this seat does not sit in is read as before');
  const steady = readsAt.slice(200);
  assert.ok(steady.every((n) => n <= 2), `a steady pass reads the not-member round and the missing one only: ${steady.join(',')}`);
  assert.ok(newReads * 25 < oldReads, `reads ${newReads} vs ${oldReads}`);
  console.log(`#5166 contract reads over ${PASSES} passes, ${sources} source rounds: old sweep ${oldReads}, book ${newReads}; quiet at the end ${after.book.quietCount()}`);
});

test('#5166 a restarted seat (a new book on the same store) and a clock that went back judge every round again', async () => {
  const sc = scenario();
  const w = worldOf(sc.all);
  seed(w, sc);
  await w.book.tick(at(0)); await w.book.tick(at(1));
  const r1 = w.book.quietReads();
  assert.ok(w.book.quietCount() >= 100);
  await w.book.tick(at(2));
  assert.ok(w.book.quietReads() - r1 <= 6, 'quiet rounds not read: only the 4 with a moment ahead, the not-member and the missing one');
  // a clock that went back: everything judged again
  const r2 = w.book.quietReads();
  await w.book.tick(at(1));
  assert.ok(w.book.quietReads() - r2 >= sc.all.length, 'judged again after the clock went back');
  // a restart: the new book reads everything on its first pass, then only what is not quiet
  const book2 = stallBook({ round: w.round, presence: null, verify, sign: (d) => schnorr.sign(d, secretOf(ME)), stateOf: () => 'PROVISIONALLY_FINAL', settlementPointOf: () => 0 });
  await book2.tick(at(3));
  assert.ok(book2.quietReads() >= sc.all.length);
  const r3 = book2.quietReads();
  await book2.tick(at(4));
  assert.ok(book2.quietReads() - r3 <= 6);
  // a round that left the sources is let go
  w.db.prepare('DELETE FROM settle_passes WHERE round_id = ?').run(Buffer.from(sc.old[0].rid));
  w.db.prepare('DELETE FROM stall_touched').run();
  await book2.tick(at(5));
  const q = book2.quietCount();
  assert.equal(q, 103, `quiet ${q}`);
});

test('#5166 the tick\'s source reads go by index, the round id inside it', () => {
  const db = openStore();
  stallBook({ round: { db, pubkey: keyOf(ME) }, presence: null, verify, sign: () => new Uint8Array(64) });
  // the tick's own reads (stall-book.js tick), as they run
  const p = [["SELECT round_id FROM no_quorum WHERE outcome = 'VOID' AND decided_ms > ?"], ['SELECT round_id FROM settle_passes WHERE made_ms > ?'],
    ['SELECT round_id FROM final_sigs WHERE seen_ms > ?'], ['SELECT round_id FROM hosting_probes WHERE last_ms > ?']]
    .map(([sql]) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(1).map((r) => r.detail).join(' ')).join(' | ');
  assert.match(p, /SEARCH no_quorum USING COVERING INDEX no_quorum_void_by_decided/, p);
  assert.match(p, /SEARCH settle_passes USING COVERING INDEX settle_passes_by_made/, p);
  assert.match(p, /SEARCH hosting_probes USING COVERING INDEX hosting_probes_by_last/, p);
  assert.match(p, /SEARCH final_sigs USING INDEX final_sigs_by_seen/, p);
  assert.doesNotMatch(p, /SCAN (no_quorum|settle_passes|hosting_probes|final_sigs)/, p);
});

test('kanban #5166 review: the wake triggers stay harmless when the db goes back to a tree without the stall tick change', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const file = join(mkdtempSync(join(tmpdir(), 'blwp-5166-')), 'seat.db');
  // this tree: the stall book lays the triggers and the wake table
  const db1 = openStore(file);
  stallBook({ round: { db: db1, pubkey: keyOf(ME), now: () => P0, contractOf: () => null, signerNodes: () => [] }, presence: null, verify, sign: (d) => schnorr.sign(d, secretOf(ME)) });
  const trig = db1.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'stall_touched_%'").all().map((r) => r.name);
  assert.equal(trig.length, 9, `a trigger per writer and event: ${trig.join(', ')}`);
  db1.close();
  // an older tree opens the same file and never makes a stall book of this tree: its writes to the three tables still go through
  const db2 = openStore(file);
  db2.exec('PRAGMA foreign_keys = OFF');
  const rid = Buffer.alloc(32, 7);
  db2.prepare('INSERT INTO settle_passes (round_id, scope, step, silent, made_ms) VALUES (?, ?, ?, ?, ?)').run(rid, '', 'acks', '[]', 1);
  db2.prepare('INSERT INTO lock_settlements (round_id, txid, message, signature, state, why, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?)').run(rid, 'aa', Buffer.alloc(1), Buffer.alloc(1), 'SETTLED', '', 1);
  db2.prepare('UPDATE lock_settlements SET state = ? WHERE round_id = ?').run('DONE', rid);
  db2.prepare('DELETE FROM settle_passes WHERE round_id = ?').run(rid);
  // the wake list holds each round once, however often it is touched (bounded by the rounds, not the writes)
  assert.equal(db2.prepare('SELECT COUNT(*) AS n FROM stall_touched').get().n, 1);
  db2.close();
  // back on this tree: the tick empties the list
  const db3 = openStore(file);
  const book = stallBook({ round: { db: db3, pubkey: keyOf(ME), now: () => P0, contractOf: () => null, signerNodes: () => [] }, presence: null, verify, sign: (d) => schnorr.sign(d, secretOf(ME)) });
  await book.tick(P0);
  assert.equal(db3.prepare('SELECT COUNT(*) AS n FROM stall_touched').get().n, 0, 'read and emptied by the next pass');
  db3.close();
});
