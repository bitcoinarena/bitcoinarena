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
  TRANSCRIPT_TABLES, MARK_WHEN, WITNESS_KEEP_MS, STALL_WITNESS_KEEP_MS, USED_PAGE } from '../src/transcript-prune.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { headToHeadResults } from '../../arena-protocol/src/head-to-head.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { contractFor } from './window-fixture.js';

// THE TABLES THAT MARK THEIR ROUND USED, by reason. A new table goes here, or into one of transcript-prune.js's own lists.
const MARKS_USE = {
  'a player entered, or named themselves for the round': ['entries', 'entry_identities', 'h2h_identities', 'lobby_names', 'lobby_name_ready', 'entry_voids'],
  'a stake, a lock or a fee': ['stake_locks', 'fee_locks', 'handout_locks', 'handout_lock_outpoints', 'refused_locks', 'gone_stakes', 'lock_fates', 'lock_unopened', 'payout_address',
    'pocket_tickets', 'pocket_tickets_heard', 'fed_lock_split'],
  'the certified lock set, signed by the seats': ['lock_set_certs', 'lock_set_conflicts', 'lock_set_double_signs', 'lock_set_double_views', 'lock_set_signed', 'lock_set_views'],
  'a play, a result or its finality': ['head_to_head_reveals', 'results', 'final_sigs', 'entry_finals', 'held_final_ask', 'no_quorum', 'reruns', 'close_holds', 'postings', 'match_records',
    'audits', 'h2h_audits', 'offered_marks', 'refused_first_marks', 'refused_mark_ids', 'first_mark_pairs', 'input_arrivals', 'lag_refused_marks'],
  'an objection or a forfeit': ['objections', 'pending_objections', 'rerun_objections', 'audit_objections', 'forfeits', 'start_forfeits'],
  'evidence against a node or a player': ['slash_proofs', 'client_slash_proofs', 'audit_slash_proofs', 'rerun_slash_proofs', 'table_slash_proofs', 'double_results', 'equivocations', 'fork_pairs',
    'final_sig_evidence', 'seat_equivocations', 'slash_holds', 'relayed', 'stall_notes'],
  'a settlement, a payout or money sent': ['lock_settlements', 'fed_lock_settlements', 'late_lock_settlements', 'lock_settlement_moves', 'lock_settlement_payout_keys', 'lock_settlement_shares',
    'lock_settlement_shares_tried', 'lock_settlement_summaries', 'lock_settlement_txids', 'scoped_settlement_txids', 'settle_passes', 'settle_retries', 'settlement_acks', 'settlement_suspects', 'stall_touched',
    'payouts', 'winnings', 'winnings_sends', 'late_winnings_sends', 'held_send_words', 'pool_nonces', 'funding_session_floors', 'named_batches', 'named_batch_txids', 'named_claim_proofs',
    'donation_backfill', 'donation_backfill_tries', 'donation_outputs', 'donation_sends', 'contribution_rounds'],
  'a market: its orders, its batches or its outcome': ['market_orders', 'market_batches', 'market_batch_declines', 'market_batch_equivocations', 'market_batch_leader_equivocations', 'market_batch_skips',
    'market_batch_voids', 'market_book_events', 'market_cancels', 'market_cancel_decided', 'market_cancel_handons', 'market_cancel_provisional', 'market_cancel_ready', 'market_earnings',
    'market_reported', 'market_reported_events', 'outcome_attestations', 'game_outcomes'],
  'a result published under the seat\'s name': ['nostr_results', 'nostr_badge_marks', 'nostr_badge_marked', 'nostr_badge_rounds'],
};
const NO_MARK = [...COMMITTEE_TABLES, ...TRANSCRIPT_TABLES, ...ROUND_INDEX_TABLES], WHEN = Object.keys(MARK_WHEN);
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
  assert.equal(pruneUnusedRounds({ db, nowMs: goesAt(used) + STALL_WITNESS_KEEP_MS }).deleted, 1);
  for (const t of ['rounds', 'signer_nodes', ...Object.keys(PUT)]) assert.deepEqual([t, countOf(db, t, a), countOf(db, t, b)], [t, 0, 1]);
});

test('a round this seat witnessed stays while a census claim can name it, and no longer; the others go when they went before', () => {
  for (const [network, keep] of [[NETWORK_ID_TESTNET4, WITNESS_KEEP_MS], [null, STALL_WITNESS_KEEP_MS]])
    for (const t of Object.keys(PUT)) {
      const db = seatStore(), c = contractOn(network, 1), rid = addRound(db, c);
      PUT[t](db, rid);
      const until = ['hosting_probes', 'presence_proofs'].includes(t) ? Number(roundEndMs(c)) + Number(c.objectionWindowMs) + keep : goesAt(c);
      assert.equal(pruneUnusedRounds({ db, nowMs: until - 1 }).deleted, 0, `${t}: held to the last millisecond`);
      assert.equal(pruneUnusedRounds({ db, nowMs: until }).deleted, 1, `${t}: gone at its time`);
    }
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
  let now = 0, after = 0, used = null; const passes = [];
  for (let p; !(p && p.done) && passes.length < 10; after = p.lastRowid, used = p.used) {
    p = pruneUnusedRounds({ db, nowMs: goesAt(cs[6]), afterRowid: after, batch: 100, used, maxMs: 2, clock: () => now, onDeleted: () => { now += 1; } });
    passes.push([p.deleted, p.looked, p.done]);
  }
  assert.deepEqual(passes, [[2, 2, false], [2, 3, false], [2, 2, true]]);
  assert.deepEqual(rids.map((r) => countOf(db, 'rounds', r)), [0, 0, 0, 1, 0, 0, 0]);
  const late = pruneUnusedRounds({ db, nowMs: 0, batch: 100, maxMs: 0, clock: () => (now += 1) });
  assert.equal(late.looked, 1, 'a pass that starts late still looks at one round');
  assert.match(readFileSync(new URL('../src/server.js', import.meta.url), 'utf8'), /pruneUnusedRounds\(\{ db,[^;]*maxMs: UNUSED_PASS_MS/, 'the seat gives its pass a time');
});

test('the prune deletes by an index in every table it deletes from', () => {
  const db = seatStore();
  const scans = [...COMMITTEE_TABLES, ...TRANSCRIPT_TABLES, ...WHEN].filter((t) => db.prepare(`EXPLAIN QUERY PLAN DELETE FROM ${t} WHERE round_id = ?`).all(id(1)).some((r) => /\bSCAN\b/.test(r.detail)));
  assert.deepEqual(scans, [], 'a scan here is one walk of the table for each round deleted');
});
