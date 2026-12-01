// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4019: GET /games held the loop 42 s on testnet4 seat 7 (2026-12-01): listedVersions -> idleVersions read every round of 39 older
// versions (a substr over the whole rounds table, six lookups per round). idleVersions now reads only what can hold a version. Here: on a
// store with many rounds of old versions it answers well under 200 ms, with the verdict of the round-by-round reading (kept below as the
// reference); with ARENA_SEAT_DB_COPY set (a read-only copy of a live seat store) the same on that copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { openStore, OPEN } from '../src/store.js';
import { idleVersions, KEEP_UNLOADED_AFTER_MS, FINAL_AFTER_MS } from '../src/version-idle.js';

const GAME_AT = 36;
// THE ROUND-BY-ROUND READING (version-idle.js before #4019), the reference verdict
function roundByRound(db, ids, { nowMs = Date.now(), seriesGameIds = new Set() } = {}) {
  const idle = new Set(), why = new Map();
  const want = [...new Set([...ids].map((x) => String(x).toLowerCase()).filter((x) => /^[0-9a-f]{64}$/.test(x)))];
  if (!want.length) return { idle, why };
  for (const id of want) if (seriesGameIds.has(id)) why.set(id, 'a series this seat holds names it');
  let rounds;
  try {
    rounds = db.prepare(`SELECT round_id, state, opened_ms, closed_ms, lower(hex(substr(contract, ${GAME_AT}, 32))) AS g FROM rounds
      WHERE substr(contract, ${GAME_AT}, 32) IN (${want.map(() => '?').join(', ')})`).all(...want.map((x) => Buffer.from(x, 'hex')));
  } catch (e) { for (const id of want) if (!why.has(id)) why.set(id, `its rounds cannot be read: ${e.message}`); return { idle, why }; }
  const one = (sql) => { const s = db.prepare(sql); return (rid) => s.get(rid); };
  const all = (sql) => { const s = db.prepare(sql); return (rid) => s.all(rid); };
  let q;
  try {
    q = {
      objection: one('SELECT 1 AS x FROM pending_objections WHERE round_id = ? LIMIT 1'),
      market: one("SELECT 1 AS x FROM market_states WHERE round_id = ? AND state = 'ATTESTED' LIMIT 1"),
      staked: one('SELECT 1 AS x FROM stake_locks WHERE round_id = ? LIMIT 1'),
      lock: one('SELECT state, made_ms FROM lock_settlements WHERE round_id = ?'),
      feds: all('SELECT state, made_ms FROM fed_lock_settlements WHERE round_id = ?'),
      retries: all('SELECT state, updated_ms FROM settle_retries WHERE round_id = ?'),
    };
  } catch (e) { for (const id of want) if (!why.has(id)) why.set(id, `its settlements cannot be read: ${e.message}`); return { idle, why }; }
  const old = (ms) => Number.isFinite(Number(ms)) && nowMs - Number(ms) >= KEEP_UNLOADED_AFTER_MS;
  const roundHolds = (r) => {
    if (r.state === OPEN || r.closed_ms === null || r.closed_ms === undefined) return 'a round of it is open';
    // (2) + (4): closed_ms is when this seat closed the round, at or after its round_end; 24 h is past final_after
    if (!old(r.closed_ms) || nowMs - Number(r.closed_ms) < FINAL_AFTER_MS) return 'a round of it ended under 24 h ago';
    const rid = r.round_id;
    if (q.objection(rid)) return 'an objection to a round of it is pending';
    if (q.market(rid)) return 'a market round of it is still inside its objection window';
    const retries = q.retries(rid), lock = q.lock(rid), feds = q.feds(rid);
    if (retries.some((t) => t.state !== 'SETTLED' && t.state !== 'EXPIRED')) return 'a settlement of it is still being retried';
    if (feds.some((f) => f.state !== 'ACCEPTED')) return 'a federation settlement of it is not accepted';
    if (lock && lock.state !== 'ACCEPTED') return 'a settlement of it is not accepted';
    const terminal = retries.some((t) => t.state === 'SETTLED' || t.state === 'EXPIRED') || (lock && lock.state === 'ACCEPTED') || feds.length > 0;
    if (q.staked(rid) && !terminal) return 'a staked round of it is not settled';
    // (3) read as 24 h after the settlement was taken here (see above)
    if ((lock && !old(lock.made_ms)) || feds.some((f) => !old(f.made_ms)) || retries.some((t) => !old(t.updated_ms))) return 'a settlement of it was taken under 24 h ago';
    return null;
  };
  for (const r of rounds) {
    if (why.has(r.g)) continue;
    let held;
    try { held = roundHolds(r); } catch (e) { held = `a round of it cannot be read: ${e.message}`; }
    if (held) why.set(r.g, held);
  }
  for (const id of want) if (!why.has(id)) idle.add(id);
  return { idle, why };
}

const H24 = 24 * 3600 * 1000;
const put = (db, table, row) => {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all(), full = { ...row };
  for (const c of cols) if (!(c.name in full) && c.notnull && c.dflt_value === null) full[c.name] = /INT/i.test(c.type) ? 0 : /BLOB/i.test(c.type) ? Buffer.alloc(1) : 'x';
  const k = Object.keys(full); db.prepare(`INSERT INTO ${table} (${k.join(', ')}) VALUES (${k.map(() => '?').join(', ')})`).run(...k.map((x) => full[x]));
};
const contractOf = (gid) => Buffer.concat([Buffer.from([1, 0, 1]), Buffer.alloc(32, 7), Buffer.from(gid, 'hex'), Buffer.alloc(200)]);
const rid = (n) => { const b = Buffer.alloc(32); b.writeUInt32BE(n, 0); b.writeUInt32BE(n * 2654435761 >>> 0, 28); return b; };
const timed = (f) => { const t = performance.now(); const r = f(); return { r, ms: performance.now() - t }; };
const verdict = (r, ids) => Object.fromEntries(ids.map((id) => [id, r.idle.has(id) ? 'idle' : 'held']));

test('#4019 idleVersions over 40 old versions with 240,000 rounds answers well under 200 ms, with the round-by-round verdict', () => {
  const db = openStore(':memory:'), now = Date.now();
  const ids = Array.from({ length: 40 }, (_, i) => (i + 16).toString(16).padStart(2, '0').repeat(32));
  let n = 0;
  const ins = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) VALUES (?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  // 6,000 old closed series rounds per version (nobody joined; all 2-60 days old) - the bulk a live seat holds
  for (const id of ids) { const c = contractOf(id); for (let k = 0; k < 6000; k++) { const closed = now - 2 * H24 - (k % 58) * H24 - k; ins.run(rid(++n), c, 1, closed - 900000, closed); } }
  // a reason for some versions, one each, and settled paid rounds (stake lock + ACCEPTED settlement, old) for the rest
  const one = (id, { state = 1, closed = now - 3 * H24 } = {}) => { const r = rid(++n); ins.run(r, contractOf(id), state, (closed || now) - 900000, closed); return r; };
  one(ids[0], { state: OPEN, closed: null });
  one(ids[1], { closed: now - 3600 * 1000 });
  put(db, 'pending_objections', { round_id: one(ids[2]), entry_id: Buffer.alloc(32, 1), arrived_ms: now - H24 });
  put(db, 'stake_locks', { round_id: one(ids[3]), entry_id: Buffer.alloc(32, 2) });
  { const r = one(ids[4]); put(db, 'stake_locks', { round_id: r, entry_id: Buffer.alloc(32, 3) }); put(db, 'lock_settlements', { round_id: r, state: 'SUBMITTING', made_ms: now - 2 * H24 }); }
  { const r = one(ids[5]); put(db, 'stake_locks', { round_id: r, entry_id: Buffer.alloc(32, 4) }); put(db, 'lock_settlements', { round_id: r, state: 'ACCEPTED', made_ms: now - 3600 * 1000 }); }
  put(db, 'market_states', { round_id: one(ids[6]), state: 'ATTESTED' });
  { const r = one(ids[7]); put(db, 'settle_retries', { round_id: r, scope: 'a', state: 'PENDING', updated_ms: now - 3 * H24 }); }
  { const r = one(ids[8]); put(db, 'stake_locks', { round_id: r, entry_id: Buffer.alloc(32, 5) }); put(db, 'fed_lock_settlements', { round_id: r, federation_id: 'f', state: 'SUBMITTING', made_ms: now - 3 * H24 }); }
  { const r = one(ids[9]); put(db, 'stake_locks', { round_id: r, entry_id: Buffer.alloc(32, 6) }); put(db, 'settle_retries', { round_id: r, scope: 'a', state: 'EXPIRED', updated_ms: now - 3600 * 1000 }); }
  one(ids[10], { closed: now + 60000 });   // a clock ahead: closed "in the future" stays held
  for (let i = 12; i < ids.length; i++) for (let k = 0; k < 20; k++) { const r = one(ids[i]); put(db, 'stake_locks', { round_id: r, entry_id: rid(1e7 + n) });
    if (k % 2) put(db, 'lock_settlements', { round_id: r, state: 'ACCEPTED', made_ms: now - 2 * H24 }); else put(db, 'fed_lock_settlements', { round_id: r, federation_id: 'f', state: 'ACCEPTED', made_ms: now - 2 * H24 }); }
  // an unsettled stake lock and an open round of a version NOT asked about hold nothing of the asked ones
  { const other = 'ee'.repeat(32); put(db, 'stake_locks', { round_id: one(other), entry_id: Buffer.alloc(32, 9) }); one(other, { state: OPEN, closed: null }); }
  db.exec('COMMIT');
  const series = new Set([ids[11]]);
  const ref = roundByRound(db, ids, { nowMs: now, seriesGameIds: series });
  idleVersions(db, ids, { nowMs: now, seriesGameIds: series });   // warm, as the seat's second ask is
  const got = timed(() => idleVersions(db, ids, { nowMs: now, seriesGameIds: series }));
  console.log(`#4019 synthetic: ${n} rounds, 40 versions: idleVersions ${got.ms.toFixed(1)} ms; ${got.r.idle.size} idle`);
  assert.deepEqual(verdict(got.r, ids), verdict(ref, ids), 'the verdict is the round-by-round one');
  for (let i = 0; i <= 11; i++) assert.equal(got.r.idle.has(ids[i]), false, `version ${i} is held: ${got.r.why.get(ids[i])}`);
  for (let i = 12; i < ids.length; i++) assert.equal(got.r.idle.has(ids[i]), true, `version ${i} is idle`);
  assert.ok(got.ms < 100, `idleVersions took ${got.ms.toFixed(1)} ms over ${n} rounds (the request path asks it; under 100 ms)`);
});

test('#4019 on a read-only copy of a live seat store (ARENA_SEAT_DB_COPY): every game version it holds rounds of, well under 200 ms, the round-by-round verdict', { skip: !process.env.ARENA_SEAT_DB_COPY && 'ARENA_SEAT_DB_COPY not set' }, () => {
  const db = new DatabaseSync(process.env.ARENA_SEAT_DB_COPY, { readOnly: true });
  const ids = (process.env.ARENA_SEAT_GAME_IDS || '').split(',').filter(Boolean);
  assert.ok(ids.length > 0, 'ARENA_SEAT_GAME_IDS names the older versions to ask about');
  const now = Number(process.env.ARENA_SEAT_DB_NOW_MS) || Date.now();
  idleVersions(db, ids, { nowMs: now });
  const runs = Array.from({ length: 3 }, () => timed(() => idleVersions(db, ids, { nowMs: now })));
  const ms = Math.max(...runs.map((x) => x.ms));
  const base = process.env.ARENA_SEAT_DB_REFERENCE === '1' ? timed(() => roundByRound(db, ids, { nowMs: now })) : null;
  console.log(`#4019 live copy: ${ids.length} versions, idleVersions ${runs.map((x) => x.ms.toFixed(1)).join(' / ')} ms, ${runs[0].r.idle.size} idle;`
    + (base ? ` the round-by-round reading ${base.ms.toFixed(0)} ms, ${base.r.idle.size} idle` : ' (reference not run)'));
  for (const [id, why] of runs[0].r.why) console.log(`#4019   ${id.slice(0, 16)} held: ${why}`);
  if (base) assert.deepEqual(verdict(runs[0].r, ids), verdict(base.r, ids), 'the verdict is the round-by-round one');
  assert.ok(ms < 200, `idleVersions took ${ms.toFixed(1)} ms on the copy`);
});
