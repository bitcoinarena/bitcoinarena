// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHICH SUPERSEDED GAME VERSIONS A START MAY LEAVE UNLOADED (kanban #3679, ruled in #3706): a local hosting choice, not a protocol rule -
// nothing a seat signs changes. A version is left unloaded only when all four hold at this seat:
//   (1) no round of it is open here and no series this seat holds names it (loadInstalled asks only for versions another installed
//       version supersedes, so it is the current version of no game);
//   (2) every round of it is past final_after (round_end + 600 s + 5 s) with no objection pending here and no market outcome still inside
//       its objection window;
//   (3) every round of it that took a stake is settled (its settlement ACCEPTED, or its retry SETTLED / EXPIRED) and nothing of it is still
//       being submitted;
//   (4) at least 24 h have passed since its last round ended, and since its last settlement was taken here.
// The store records no block height for a settlement, so "6 blocks deep" is read as (4)'s 24 h after the settlement was taken here
// (stake_expiry_blocks 144 = one day; 6 blocks is about an hour). Anything this cannot read keeps the version loaded. A version left
// unloaded is still hosted - its manifest, chain, files and every record stay - and its cores load on the first round, replay, re-run,
// objection or re-verify that reaches it (plugins.js loadKept).
import { OPEN, CLOSED } from './store.js';

/** 24 h: the least time since a version's last round end and last settlement before a start may leave it unloaded. */
export const KEEP_UNLOADED_AFTER_MS = 24 * 3600 * 1000;
/** final_after's distance past round_end (§13A: 600 s + 5 s). */
export const FINAL_AFTER_MS = 605 * 1000;
// a round contract's game_id: after its type (1 byte), protocol version (2) and network id (32) - substr is 1-based
const GAME_AT = 36;

/**
 * Of `ids` (game ids, hex), the versions a start may leave unloaded. `seriesGameIds`: the game ids (hex) of every series this seat
 * holds. Answers { idle: Set<hex>, why: Map<hex, string> } - why names what keeps each other id loaded.
 *
 * READ FROM WHAT CAN HOLD A VERSION, NOT FROM EVERY ROUND OF IT (kanban #4019, measured 2026-12-01 on testnet4 seat 7: GET /games ran
 * this over 39 older versions and held the loop 42 s - every round of those versions found by a substr over the whole rounds table,
 * hundreds of thousands of series rounds, then six lookups per round). A version is held when ANY of its rounds holds it, and each
 * reason is a small set the store indexes: the open rounds and those closed in the last 24 h (rounds_by_state_closed; their game ids read with them), and the rows of
 * pending_objections, ATTESTED market_states, settle_retries, fed_lock_settlements, lock_settlements and stake_locks that are not yet
 * final or are under 24 h old. Only those rounds' game ids are read (one primary-key lookup each); a round of a version not asked
 * about holds nothing. The verdict is the one the round-by-round reading gave (the same disjunction, read the other way round).
 */
export function idleVersions(db, ids, { nowMs = Date.now(), seriesGameIds = new Set() } = {}) {
  const idle = new Set(), why = new Map();
  const want = [...new Set([...ids].map((x) => String(x).toLowerCase()).filter((x) => /^[0-9a-f]{64}$/.test(x)))];
  if (!want.length) return { idle, why };
  const asked = new Set(want);
  for (const id of want) if (seriesGameIds.has(id)) why.set(id, 'a series this seat holds names it');
  const since = nowMs - KEEP_UNLOADED_AFTER_MS;
  let gameOf;
  try { const s = db.prepare(`SELECT lower(hex(substr(contract, ${GAME_AT}, 32))) AS g FROM rounds WHERE round_id = ?`); gameOf = (rid) => { const r = s.get(rid); return r ? r.g : null; }; }
  catch (e) { for (const id of want) if (!why.has(id)) why.set(id, `its rounds cannot be read: ${e.message}`); return { idle, why }; }
  // each reason in the order the round-by-round reading named them, so a version held for several is named by the first
  const reasons = [
    // a round is OPEN or CLOSED (round.js close); both reads are seeks on rounds_by_state_closed
    ['a round of it is open', `SELECT lower(hex(substr(contract, ${GAME_AT}, 32))) AS g FROM rounds WHERE state = ${OPEN} UNION SELECT lower(hex(substr(contract, ${GAME_AT}, 32))) AS g FROM rounds WHERE state = ${CLOSED} AND closed_ms IS NULL`, []],
    // closed_ms is when this seat closed the round, at or after its round_end; 24 h is past final_after (605 s), so this is (2)'s round
    // clock and (4)'s at once: held while under 24 h old, as the round-by-round reading had it (old: nowMs - ms >= 24 h)
    ['a round of it ended under 24 h ago', `SELECT DISTINCT lower(hex(substr(contract, ${GAME_AT}, 32))) AS g FROM rounds WHERE state = ${CLOSED} AND closed_ms >= ?`, [since + 1]],
    ['an objection to a round of it is pending', 'SELECT DISTINCT round_id FROM pending_objections', []],
    ['a market round of it is still inside its objection window', "SELECT round_id FROM market_states WHERE state = 'ATTESTED'", []],
    ['a settlement of it is still being retried', "SELECT DISTINCT round_id FROM settle_retries WHERE state NOT IN ('SETTLED', 'EXPIRED')", []],
    ['a federation settlement of it is not accepted', "SELECT DISTINCT round_id FROM fed_lock_settlements WHERE state <> 'ACCEPTED'", []],
    ['a settlement of it is not accepted', "SELECT round_id FROM lock_settlements WHERE state <> 'ACCEPTED'", []],
    ['a staked round of it is not settled', `SELECT DISTINCT s.round_id FROM stake_locks s
      WHERE NOT EXISTS (SELECT 1 FROM lock_settlements l WHERE l.round_id = s.round_id AND l.state = 'ACCEPTED')
        AND NOT EXISTS (SELECT 1 FROM fed_lock_settlements f WHERE f.round_id = s.round_id)
        AND NOT EXISTS (SELECT 1 FROM settle_retries t WHERE t.round_id = s.round_id AND t.state IN ('SETTLED', 'EXPIRED'))`, []],
    ['a settlement of it was taken under 24 h ago', `SELECT round_id FROM lock_settlements WHERE made_ms >= ?
      UNION SELECT round_id FROM fed_lock_settlements WHERE made_ms >= ? UNION SELECT round_id FROM settle_retries WHERE updated_ms >= ?`, [since + 1, since + 1, since + 1]],
  ];
  for (const [held, sql, args] of reasons) {
    if (want.every((id) => why.has(id))) break;
    let rows;
    try { rows = db.prepare(sql).all(...args); } catch (e) {
      for (const id of want) if (!why.has(id)) why.set(id, `${/stake|settle|objection|market/.test(sql) ? 'its settlements' : 'its rounds'} cannot be read: ${e.message}`);
      return { idle, why };
    }
    for (const r of rows) {
      let g; try { g = r.g !== undefined ? r.g : gameOf(r.round_id); } catch { g = null; }
      if (g && asked.has(g) && !why.has(g)) why.set(g, held);
    }
  }
  for (const id of want) if (!why.has(id)) idle.add(id);
  return { idle, why };
}
