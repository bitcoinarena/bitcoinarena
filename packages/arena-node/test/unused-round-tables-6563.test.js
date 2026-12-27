// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6563, #6809, #6874: every table with a round_id column marks its round used unless transcript-prune.js says otherwise, and tables were
// forgotten again and again (#4192, #4199, #4931): one row of the seat's own bookkeeping kept a round nobody entered, its contract and every
// committee row for good. Here each such table has a decision with its reason, and a table without one fails by name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { openStore } from '../src/store.js';
import { seatingAgent } from '../src/seating-agent.js';
import { heartbeatAgent } from '../src/heartbeat-agent.js';
import { presenceBook } from '../src/presence-book.js';
import { stallBook } from '../src/stall-book.js';
import { pruneUnusedRounds, readUsedRounds, readUsedRoundsSliced, usedMarkerTables, unusedRoundGoesAt, COMMITTEE_TABLES, ROUND_INDEX_TABLES,
  TRANSCRIPT_TABLES, MARK_WHEN, UNUSED_KEEP_MS, STALL_UNUSED_KEEP_MS, USED_PAGE } from '../src/transcript-prune.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { encodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { headToHeadResults } from '../../arena-protocol/src/head-to-head.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { contractFor } from './window-fixture.js';

// THE TABLES THAT MARK THEIR ROUND USED, by reason. A new table goes here, or into one of transcript-prune.js's own lists.
const MARKS_USE = {
  'a player entered, or named themselves for the round': ['entries', 'entry_identities', 'h2h_identities', 'lobby_names', 'lobby_name_ready', 'entry_voids'],
  'a stake, a lock or a fee': ['stake_locks', 'fee_locks', 'handout_locks', 'handout_lock_outpoints', 'refused_locks', 'gone_stakes', 'lock_fates', 'lock_unopened', 'payout_address',
    'pocket_tickets', 'pocket_tickets_heard', 'pocket_rounds', 'fed_lock_split'],
  'the certified lock set, signed by the seats': ['lock_set_certs', 'lock_set_conflicts', 'lock_set_double_signs', 'lock_set_double_views', 'lock_set_signed', 'lock_set_views'],
  'a play, a result or its finality': ['head_to_head_reveals', 'results', 'final_sigs', 'entry_finals', 'held_final_ask', 'no_quorum', 'reruns', 'close_holds', 'postings', 'match_records',
    'audits', 'h2h_audits', 'offered_marks', 'refused_first_marks', 'refused_mark_ids', 'first_mark_pairs', 'input_arrivals', 'lag_refused_marks'],
  'an objection or a forfeit': ['objections', 'pending_objections', 'rerun_objections', 'audit_objections', 'forfeits', 'start_forfeits', 'forfeit_reasons'],
  'evidence against a node or a player': ['slash_proofs', 'client_slash_proofs', 'audit_slash_proofs', 'rerun_slash_proofs', 'table_slash_proofs', 'double_results', 'equivocations', 'fork_pairs',
    'final_sig_evidence', 'seat_equivocations', 'relayed', 'stall_notes'],
  'a settlement, a payout or money sent': ['lock_settlements', 'fed_lock_settlements', 'late_lock_settlements', 'lock_settlement_moves', 'lock_settlement_payout_keys', 'lock_settlement_shares',
    'lock_settlement_shares_tried', 'lock_settlement_summaries', 'lock_settlement_txids', 'scoped_settlement_txids', 'settle_passes', 'settle_retries', 'settlement_acks', 'settlement_suspects', 'stall_touched',
    'payouts', 'winnings', 'winnings_sends', 'late_winnings_sends', 'held_send_words', 'pool_nonces', 'funding_session_floors', 'named_batches', 'named_batch_txids', 'named_claim_proofs',
    'donation_backfill', 'donation_backfill_tries', 'donation_outputs', 'donation_sends', 'contribution_rounds'],
  'a market: its orders, its batches or its outcome': ['market_orders', 'market_batches', 'market_batch_declines', 'market_batch_equivocations', 'market_batch_leader_equivocations', 'market_batch_skips',
    'market_batch_voids', 'market_book_events', 'market_cancels', 'market_cancel_decided', 'market_cancel_handons', 'market_cancel_provisional', 'market_cancel_ready', 'market_earnings',
    'market_reported', 'market_reported_events', 'outcome_attestations', 'game_outcomes'],
  'a result published under the seat\'s name': ['nostr_results', 'nostr_badge_marks', 'nostr_badge_marked', 'nostr_badge_rounds'],
};
// A SLASH'S START NAMES ITS ROUND IN HEX, not as the round's bytes, so its row marks nothing (kanban #6134). It need not: a seat reads a slashed round from
// the fraud proof, also with no row of the round, and the proof it keeps for a slash (`relayed`) marks the round
const IN_HEX = ['slash_holds', 'slash_ended'];
const NO_MARK = [...IN_HEX, ...COMMITTEE_TABLES, ...TRANSCRIPT_TABLES, ...ROUND_INDEX_TABLES], WHEN = Object.keys(MARK_WHEN);
const decided = new Set([...Object.values(MARKS_USE).flat(), ...NO_MARK, ...WHEN]);

// the store as a seat builds it: every table made by the module that owns it
function seatStore() {
  const db = openStore(':memory:');
  const round = { db, pubkey: new Uint8Array(32).fill(2), get: () => null };
  seatingAgent({ round, roster: [], sign: () => new Uint8Array(64), verify: () => true });
  heartbeatAgent({ round, roster: [], sign: () => new Uint8Array(64), verify: () => true });
  presenceBook({ round, roster: [], verify: () => true });
  stallBook({ round, presence: null });
  return db;
}
const namesRound = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
  .filter((t) => db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'round_id'));
/** Every table a source file of this package makes with a round_id column, also in a module this test does not start. */
function tablesInSource() {
  const src = new URL('../src/', import.meta.url), out = new Set();
  for (const f of readdirSync(src).filter((x) => x.endsWith('.js'))) {
    const text = readFileSync(new URL(f, src), 'utf8');
    for (const m of text.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)\s*\(([\s\S]*?)\)\s*(?:STRICT|WITHOUT ROWID)?\s*[;'"`]/g)) if (/\bround_id\b/.test(m[2])) out.add(m[1]);
    for (const m of text.matchAll(/ALTER TABLE (\w+) ADD COLUMN round_id\b/g)) out.add(m[1]);
  }
  return out;
}

const KEYS = Array.from({ length: 7 }, (_, i) => new Uint8Array(32).fill(0x21 + i));
const contractOn = (networkId, n) => { const c = contractFor(KEYS, 0n, ['wss://r.example']);
  return { ...c, protocolVersion: 41, ...(networkId ? { networkId } : {}), startTimeMs: c.startTimeMs + BigInt(n), entryCloseMs: c.entryCloseMs + BigInt(n) }; };
function addRound(db, c) {
  const rid = Buffer.from(roundId(c));
  db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(rid, encodeRoundContract(c));
  db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)').run(rid, KEYS[0]);
  return rid;
}
const enter = (db, rid) => db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(rid, rid, Buffer.from([1]));
const PUT = {
  hosting_probes: (db, rid) => db.prepare('INSERT INTO hosting_probes (round_id, node, tries, misses, last_ms) VALUES (?, ?, 3, 0, 1)').run(rid, 'aa'),
  stall_noted: (db, rid) => db.prepare('INSERT INTO stall_noted (round_id, stage) VALUES (?, 4)').run(rid),
  presence_proofs: (db, rid) => db.prepare('INSERT INTO presence_proofs (node, round_id, role, close_ms, bytes) VALUES (?, ?, ?, 1, ?)').run('aa', rid, 'settlement', Buffer.from([1])),
  round_creators: (db, rid) => db.prepare('INSERT INTO round_creators (round_id, signature) VALUES (?, ?)').run(rid, Buffer.alloc(64)),
  // the beacon a reorg replaced (kanban #6143): it stays as long as its round stays, and marks nothing by itself
  round_beacons_left: (db, rid) => db.prepare('INSERT INTO round_beacons_left (round_id, hash, height, time_ms) VALUES (?, ?, 1, 1)').run(rid, Buffer.alloc(32, 1)),
  // as the close wrote it before #3915: the results of no entry and no reveal
  head_to_head_decisions: (db, rid) => decide(db, rid, { results: headToHeadResults([], () => ({}), {}), reveals: [] }),
};
const decide = (db, rid, d) => db.prepare('INSERT INTO head_to_head_decisions (round_id, decision) VALUES (?, ?)').run(rid, JSON.stringify(d));
const countOf = (db, t, rid) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE round_id = ?`).get(rid).n);
const goesAt = (c) => unusedRoundGoesAt(c, Number(roundEndMs(c)));
const id = (n) => { const b = Buffer.alloc(32); b.writeUInt32BE(n, 0); return b; };

test('every table with a round_id column has a decision: it marks its round used, does not, or only under a condition', () => {
  const db = seatStore(), real = namesRound(db), all = new Set([...real, ...tablesInSource()]);
  assert.ok(real.length > 100 && all.size > real.length, `the seat's own tables (${real.length}) and those of the other modules (${all.size}) are read`);
  assert.deepEqual([...all].filter((t) => !decided.has(t)), [],
    'a table without a decision marks its rounds used, so one row keeps a round nobody entered for good: name it in MARKS_USE above with its reason, or in COMMITTEE_TABLES or MARK_WHEN of transcript-prune.js');
  const twice = [...Object.values(MARKS_USE).flat(), ...NO_MARK, ...WHEN].filter((t, i, l) => l.indexOf(t) !== i);
  assert.deepEqual(twice, [], 'one decision a table');
  assert.deepEqual([...decided].filter((t) => !all.has(t)), [], 'no decision for a table that is gone');
  assert.deepEqual(usedMarkerTables(db).sort(), real.filter((t) => !NO_MARK.includes(t)).sort(), 'and the prune reads exactly the tables decided so');
});

test('a round nobody entered stays while its fraud proof is kept; the start of a slash alone does not hold it', () => {
  const db = seatStore(), c = contractOn(null, 0), rounds = [addRound(db, c), addRound(db, contractOn(null, 1))];
  db.exec('CREATE TABLE slash_ended (start TEXT PRIMARY KEY, height INTEGER NOT NULL, round_id TEXT, proof_id TEXT, node TEXT NOT NULL)');
  for (const [i, rid] of rounds.entries()) db.prepare('INSERT INTO slash_ended (start, height, round_id, proof_id, node) VALUES (?, 1, ?, ?, ?)').run(`s${i}`, rid.toString('hex'), 'p', 'aa');
  db.prepare('INSERT INTO relayed (hash, bytes, seen_ms, round_id) VALUES (?, ?, 0, ?)').run(id(1), Buffer.from([1]), rounds[0]);
  pruneUnusedRounds({ db, nowMs: goesAt(c) + 1000 });
  assert.deepEqual(rounds.map((rid) => countOf(db, 'rounds', rid)), [1, 0]);
});

/** One row of a table for a round, every column that needs a value filled; the store's own rules on that table (triggers) are not asked. */
const fill = (db, t, rid) => {
  const cols = db.prepare(`PRAGMA table_info(${t})`).all().filter((c) => c.name === 'round_id' || (c.notnull && c.dflt_value === null) || c.pk);
  const value = (c) => (c.name === 'round_id' ? rid : /^until|_until/.test(c.name) ? 9e15 : /INT/i.test(c.type) ? 1 : /TEXT/i.test(c.type) ? '{"results":{"aa":1},"reveals":[]}' : Buffer.alloc(32, 7));
  db.prepare(`INSERT INTO ${t} (${cols.map((c) => c.name).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(value));
};
test('one row of any table that is a sign of use - an entry, a ticket, a stake lock, a fee lock, a result, a certified set, a settlement, a slash\'s evidence - and the round loses no row of any table', () => {
  const marks = [...Object.values(MARKS_USE).flat(), ...WHEN], tried = [];
  const first = seatStore(), has = new Set(namesRound(first));
  for (const t of marks.filter((x) => has.has(x))) {
    const db = seatStore(), c = contractOn(null, 1), rid = addRound(db, c);
    db.exec('PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON');
    for (const [name, put] of Object.entries(PUT)) if (name !== t && !WHEN.includes(name)) put(db, rid);
    db.prepare('INSERT INTO pocket_locks_shown (round_id, player, amount_msat) VALUES (?, ?, ?)').run(rid, KEYS[1], '20000');
    db.prepare("INSERT INTO seat_certs (round_id, role, cert) VALUES (?, 'settlement', ?)").run(rid, Buffer.from([1]));
    db.prepare('INSERT INTO seat_entry_asks (cert_of, role, seating, round_index, until_ms, contract, cert) VALUES (?, ?, ?, 0, 1, ?, ?)').run(rid, 'settlement', 'aa', Buffer.from([1]), Buffer.from([1]));
    fill(db, t, rid);
    const all = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => `${r.name} ${db.prepare(`SELECT COUNT(*) AS n FROM ${r.name}`).get().n}`), before = all();
    const p = pruneUnusedRounds({ db, nowMs: goesAt(c) + 400 * 86400000 });
    assert.deepEqual([t, p.deleted, all()], [t, 0, before]);
    tried.push(t);
  }
  assert.ok(tried.length > 90, `${tried.length} tables tried`);
});

test('the pocket\'s payouts and claims, a slash\'s evidence kept by its start, and the asks for an entry name no round by a round_id: the prune takes no row of them', () => {
  const db = seatStore(), c = contractOn(null, 1), rid = addRound(db, c), hex = rid.toString('hex');
  db.exec(`CREATE TABLE IF NOT EXISTS sf_payouts (start TEXT NOT NULL, seq INTEGER NOT NULL, paid TEXT NOT NULL, PRIMARY KEY (start, seq));
    CREATE TABLE IF NOT EXISTS slash_entry_proofs (round TEXT NOT NULL, x TEXT); CREATE TABLE IF NOT EXISTS slash_entry_bytes (round TEXT NOT NULL, x TEXT)`);
  db.prepare("INSERT INTO sf_payouts VALUES ('s', 0, '[]')").run();
  for (const t of ['slash_entry_proofs', 'slash_entry_bytes']) db.prepare(`INSERT INTO ${t} (round, x) VALUES (?, 'x')`).run(hex);
  db.prepare('INSERT INTO seat_entry_asks (cert_of, role, seating, round_index, until_ms, contract, cert) VALUES (?, ?, ?, 0, 1, ?, ?)').run(rid, 'settlement', 'aa', Buffer.from([1]), Buffer.from([1]));
  for (const t of ['served_file_claims', 'served_file_claims_more']) fill(db, t, rid);
  assert.equal(pruneUnusedRounds({ db, nowMs: goesAt(c) }).deleted, 1);
  for (const t of ['sf_payouts', 'slash_entry_proofs', 'slash_entry_bytes', 'seat_entry_asks', 'served_file_claims', 'served_file_claims_more']) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 1, t);
});

test('a table nobody decided on marks its rounds used', () => {
  const db = seatStore(), c = contractOn(null, 1), rid = addRound(db, c);
  db.exec('CREATE TABLE of_a_later_build (round_id BLOB)');
  db.prepare('INSERT INTO of_a_later_build VALUES (?)').run(rid);
  assert.equal(pruneUnusedRounds({ db, nowMs: goesAt(c) + 1e12 }).deleted, 0);
});

test('a round nobody entered goes with every row of the tables that mark nothing; the same round with an entry keeps them all', () => {
  const db = seatStore(), unused = contractOn(null, 1), used = contractOn(null, 2);
  const a = addRound(db, unused), b = addRound(db, used);
  for (const put of Object.values(PUT)) { put(db, a); put(db, b); }
  enter(db, b);
  assert.equal(pruneUnusedRounds({ db, nowMs: goesAt(used) }).deleted, 1);
  for (const t of ['rounds', 'signer_nodes', ...Object.keys(PUT)]) assert.deepEqual([t, countOf(db, t, a), countOf(db, t, b)], [t, 0, 1]);
});

test('an unused round stays while a census claim can name it, and no longer, whether or not this seat has a row about it', () => {
  for (const [network, keep] of [[NETWORK_ID_TESTNET4, UNUSED_KEEP_MS], [null, STALL_UNUSED_KEEP_MS]])
    for (const t of [null, ...Object.keys(PUT)]) {
      const db = seatStore(), c = contractOn(network, 1), rid = addRound(db, c);
      if (t) PUT[t](db, rid);
      const until = Number(roundEndMs(c)) + Number(c.objectionWindowMs) + keep;
      assert.equal(pruneUnusedRounds({ db, nowMs: until - 1 }).deleted, 0, `${t}: held to the last millisecond`);
      assert.equal(pruneUnusedRounds({ db, nowMs: until }).deleted, 1, `${t}: gone at its time`);
    }
});

// A table (known-game.js tableAnchorOf): round i of one series, 8 s apart, seated by round 0 or by a check-in
const tableRound = (i, series = 0x5e) => { const c = contractOn(NETWORK_ID_TESTNET4, 0);
  return { ...c, gameId: Uint8Array.from(Buffer.from('a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea', 'hex')), seriesId: new Uint8Array(32).fill(series), roundIndex: i,
    nodes: [], startTimeMs: c.startTimeMs + BigInt(i) * 8000n, entryCloseMs: c.entryCloseMs + BigInt(i) * 8000n }; };
const seat = (db, c, seated) => {
  const rid = roundId(c);
  db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(rid, 'settlement', encodeSeatingCertificate({ roundId: rid, role: 'settlement', seated,
    signatures: seated.map((k) => ({ nodePubkey: k, signature: new Uint8Array(64) })) }));
  if (c.roundIndex) db.prepare('INSERT INTO seat_reseats (round_id, role, anchor, idx) VALUES (?, ?, ?, ?)').run(rid, 'settlement', Buffer.from(roundId(tableRound(0))).toString('hex'), c.roundIndex);
};
// who seats a round, as a seat started on this store says it
const seatedOn = (db, c) => seatingAgent({ round: { db, pubkey: KEYS[0], get: (r) => db.prepare('SELECT * FROM rounds WHERE round_id = ?').get(Buffer.from(r)) || null }, roster: [], sign: () => new Uint8Array(64), verify: () => true })
  .seatedFor(roundId(tableRound(0)), 'settlement', roundId(c));

test('a table\'s seating stays with an entered round of the table: its first round and its check-in, not its other unused rounds', () => {
  const db = seatStore(), rounds = [0, 1, 3, 200, 201, 205, 300].map((i) => tableRound(i)), [first, plain, played, checkIn, , late, last] = rounds;
  const rids = rounds.map((c) => addRound(db, c));
  seat(db, first, KEYS.slice(0, 5)); seat(db, checkIn, KEYS.slice(2, 7)); seat(db, last, KEYS.slice(1, 6));
  enter(db, rids[rounds.indexOf(played)]); enter(db, rids[rounds.indexOf(late)]);
  const seatedAt = () => [played, late].map((c) => seatedOn(db, c)), before = seatedAt();
  assert.deepEqual(before.map((s) => s && s.length), [5, 5]); assert.notDeepEqual(before[0], before[1]);
  for (const days of [0, 2, 400]) pruneUnusedRounds({ db, nowMs: goesAt(last) + days * 86400000 });
  assert.deepEqual(rids.map((r) => countOf(db, 'rounds', r)), [1, 0, 1, 1, 0, 1, 0]);
  assert.deepEqual(seatedAt(), before, 'the entered rounds are seated as they were');
  assert.equal(countOf(db, 'rounds', roundId(plain)), 0);
});

test('a table nobody entered goes whole: its other rounds at their time, its seating a day later', () => {
  const db = seatStore(), a = tableRound(0), b = tableRound(7), due = goesAt(a) + 86400000, rids = [a, b].map((c) => addRound(db, c));
  seat(db, a, KEYS.slice(0, 5));
  pruneUnusedRounds({ db, nowMs: due - 1 });
  assert.deepEqual(rids.map((r) => countOf(db, 'rounds', r)), [1, 0]);
  assert.equal(pruneUnusedRounds({ db, nowMs: due, afterRowid: 0, batch: 1 }).done, false, 'not before the sweep has seen every round');
  assert.equal(countOf(db, 'rounds', rids[0]), 1);
  assert.equal(pruneUnusedRounds({ db, nowMs: due }).deleted, 1);
});

test('a sweep that has not seen a table\'s later round used does not delete its seating', () => {
  // the later round is looked at before its time, entered after that, and the first round is past its own time when the sweep comes to it
  const db = seatStore(), a = tableRound(0), b = tableRound(7), late = goesAt(a) + 86400000, rb = addRound(db, b), ra = addRound(db, a);
  const p = pruneUnusedRounds({ db, nowMs: goesAt(b) - 1, batch: 1 });
  enter(db, rb);
  pruneUnusedRounds({ db, nowMs: late, afterRowid: p.lastRowid, used: p.used, sweep: p.sweep });
  assert.equal(countOf(db, 'rounds', ra), 1);
  pruneUnusedRounds({ db, nowMs: late, afterRowid: p.lastRowid });
  assert.equal(countOf(db, 'rounds', ra), 1, 'nor a pass from the middle that was given no sweep');
});

test('a table entered while its seating waits for the end of the sweep keeps its seating', () => {
  const db = seatStore(), a = tableRound(0), b = tableRound(7), ra = addRound(db, a), nowMs = goesAt(b) + 86400000;
  addRound(db, b);
  const p = pruneUnusedRounds({ db, nowMs, batch: 1 });
  assert.equal(p.sweep.waiting.length, 1, 'the first round does not wait: this case proves nothing');
  enter(db, ra);
  assert.equal(pruneUnusedRounds({ db, nowMs, afterRowid: p.lastRowid, used: p.used, sweep: p.sweep }).done, true);
  assert.equal(countOf(db, 'rounds', ra), 1);
});

test('the seatings that waited for the end of the sweep go within the pass\'s time too, the rest in the next passes', () => {
  const db = seatStore(), cs = [1, 2, 3].map((s) => tableRound(0, s));
  for (const c of cs) addRound(db, c);
  let now = 0, p = { lastRowid: 0, used: null, sweep: null }; const passes = [];
  do {
    p = pruneUnusedRounds({ db, nowMs: goesAt(cs[0]) + 86400000, afterRowid: p.lastRowid, used: p.used, sweep: p.sweep, maxMs: 1, clock: () => now, onDeleted: () => { now += 1; } });
    passes.push([p.deleted, p.done]);
  } while (!p.done && passes.length < 9);
  assert.deepEqual(passes, [[1, false], [1, false], [1, true]]);
});

test('a decision that names an entry marks its round, also one written or changed after the used ids were read', async () => {
  for (const read of [readUsedRounds, readUsedRoundsSliced]) {
    const db = seatStore(), rids = [1, 2, 3, 4].map((n) => addRound(db, contractOn(null, n)));
    const [before, written, changed, empty] = rids, real = { results: { aa: { outcome: 'VOID', score: 0 } }, reveals: [] };
    decide(db, before, real);
    PUT.head_to_head_decisions(db, changed); PUT.head_to_head_decisions(db, empty);
    const used = await read(db);
    assert.equal(used.ids.size, 1, 'only the decision that names an entry is a mark when read');
    decide(db, written, real);
    db.prepare('UPDATE head_to_head_decisions SET decision = ? WHERE round_id = ?').run(JSON.stringify(real), changed);
    assert.equal(pruneUnusedRounds({ db, nowMs: goesAt(contractOn(null, 4)), used }).deleted, 1);
    assert.deepEqual(rids.map((r) => countOf(db, 'rounds', r)), [1, 1, 1, 0]);
    assert.deepEqual(rids.map((r) => countOf(db, 'head_to_head_decisions', r)), [1, 1, 1, 0]);
  }
});

test('a store full of decisions that mark nothing is read a page a call, the loop given back between the pages', async () => {
  const db = openStore(':memory:'), pages = 4;
  db.exec('BEGIN');
  for (let n = 1; n <= pages * USED_PAGE; n++) PUT.head_to_head_decisions(db, id(n));
  db.exec('COMMIT');
  const prepare = db.prepare.bind(db), rows = []; let yields = 0;
  db.prepare = (sql) => { const st = prepare(sql); return /^SELECT\b.* FROM head_to_head_decisions\b/.test(sql) ? { all: (...a) => { const r = st.all(...a); rows.push(r.length); return r; } } : st; };
  const used = await readUsedRoundsSliced(db, { sliceMs: 0, yieldNow: async () => { yields += 1; } });
  assert.equal(used.ids.size, 0);
  assert.deepEqual(rows, [...Array(pages).fill(USED_PAGE), 0], 'each call says which rows it looked at: none walks past a page to find a mark');
  assert.ok(yields >= pages);
});

test('a pass stops once its time is up, and the next one goes on from there: every unused round goes, the entered one stays', () => {
  const db = seatStore(), cs = Array.from({ length: 7 }, (_, n) => contractOn(null, n + 1)), rids = cs.map((c) => addRound(db, c));
  enter(db, rids[3]);
  let now = 0, after = 0, used = null, sweep = null; const passes = [];
  for (let p; !(p && p.done) && passes.length < 10; after = p.lastRowid, used = p.used, sweep = p.sweep) {
    p = pruneUnusedRounds({ db, nowMs: goesAt(cs[6]), afterRowid: after, batch: 100, used, sweep, maxMs: 2, clock: () => now, onDeleted: () => { now += 1; } });
    passes.push([p.deleted, p.looked, p.done]);
  }
  assert.deepEqual(passes, [[2, 2, false], [2, 3, false], [2, 2, true]]);
  assert.deepEqual(rids.map((r) => countOf(db, 'rounds', r)), [0, 0, 0, 1, 0, 0, 0]);
  const late = pruneUnusedRounds({ db, nowMs: 0, batch: 100, maxMs: 0, clock: () => (now += 1) });
  assert.equal(late.looked, 1, 'a pass that starts late still looks at one round');
  assert.match(readFileSync(new URL('../src/server.js', import.meta.url), 'utf8'), /pruneUnusedRounds\(\{ db,[^;]*maxMs: UNUSED_PASS_MS, used: unusedUsed, sweep: unusedSweep,/, 'the seat gives its pass a time and what the sweep saw');
});

test('a slow read before the first round takes nothing from the pass: its rounds are looked at', () => {
  const db = seatStore(), cs = [1, 2, 3].map((n) => contractOn(null, n)), prepare = db.prepare.bind(db);
  for (const c of cs) addRound(db, c);
  let now = 0;
  db.prepare = (sql) => { now += 1000; return prepare(sql); };
  assert.deepEqual([pruneUnusedRounds({ db, nowMs: goesAt(cs[2]), maxMs: 50, clock: () => now })].map((p) => [p.looked, p.deleted]), [[3, 3]]);
});

test('the prune deletes by an index in every table it deletes from', () => {
  const db = seatStore();
  const scans = [...COMMITTEE_TABLES, ...TRANSCRIPT_TABLES, ...WHEN].filter((t) => db.prepare(`EXPLAIN QUERY PLAN DELETE FROM ${t} WHERE round_id = ?`).all(id(1)).some((r) => /\bSCAN\b/.test(r.detail)));
  assert.deepEqual(scans, [], 'a scan here is one walk of the table for each round deleted');
});
