// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY KEY THAT SAT ON A COMMITTEE THIS SEAT RECORDED, KEPT AS ITS OWN SMALL TABLE (kanban #7631).
//
// Two doors ask whether a key is a node's: the receipt of a mark this seat does not hold (round.js takeReceipt, #3862) and a served-file proof (#6683).
// They read every row of signer_nodes for it once per start. An index on that column would be a second gigabyte in every store.
//
// The table committee_keys (store.js) holds the few distinct keys. A trigger writes every row recorded from now on, whichever build records it; the rows
// from before are read once in the life of a store, newest first, a page at a time beside the work. `left_below`: the rows below that rowid are not read yet.
import { transact } from './store.js';
import { timed } from './slow.js';

const hasTables = new WeakMap();
const tablesIn = (db) => {
  let v = hasTables.get(db);
  if (v === undefined) {
    v = !!db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'committee_keys_fill'").get();
    hasTables.set(db, v);
  }
  return v;
};
const leftBelow = (db) => { const r = db.prepare('SELECT left_below FROM committee_keys_fill WHERE k = 0').get(); return r ? Number(r.left_below) : Infinity; };

/**
 * Did that key sit on a committee of a round this seat recorded? true, false, or null: not known yet, rows from before are still to be read. The caller
 * never takes null for a no. (A store without the tables, a test's own, is asked directly.)
 */
export function onCommitteeHere(db, pubkey) {
  const key = Buffer.from(pubkey);
  if (!tablesIn(db)) return !!db.prepare('SELECT 1 FROM signer_nodes WHERE pubkey = ? LIMIT 1').get(key);
  if (db.prepare('SELECT 1 FROM committee_keys WHERE pubkey = ?').get(key)) return true;
  return leftBelow(db) > 1 ? null : false;
}

/** The next `rows` rows from before, newest first, in one transaction. Answers { looked, left, more }. */
export function fillCommitteeKeys(db, { rows = 5000 } = {}) {
  if (!tablesIn(db)) return { looked: 0, left: 0, more: false };
  const from = leftBelow(db);
  if (from <= 1) return { looked: 0, left: 0, more: false };
  const got = db.prepare('SELECT pubkey, MIN(n) AS low, COUNT(*) AS c FROM (SELECT rowid AS n, pubkey FROM signer_nodes WHERE rowid < ? ORDER BY rowid DESC LIMIT ?) GROUP BY pubkey')
    .all(Number.isFinite(from) ? from : Number.MAX_SAFE_INTEGER, rows);
  let looked = 0, low = from;
  for (const r of got) { looked += Number(r.c); low = Math.min(low, Number(r.low)); }
  const left = looked < rows ? 0 : low;   // fewer than asked for: none is left
  transact(db, () => {
    const put = db.prepare('INSERT OR IGNORE INTO committee_keys (pubkey) VALUES (?)');
    for (const r of got) put.run(r.pubkey);
    db.prepare('INSERT INTO committee_keys_fill (k, left_below) VALUES (0, ?) ON CONFLICT (k) DO UPDATE SET left_below = excluded.left_below').run(left);
  });
  return { looked, left, more: left > 1 };
}

/** The steps after a start: `rows` rows every `everyMs`, the first after `afterMs`, until none is left - then no timer runs. A step that fails is tried again after `againMs`. Answers stop(). */
export function startCommitteeKeysFill(db, { rows = 5000, everyMs = 100, againMs = 60000, afterMs = 5000, live = () => true, log = () => {}, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let t = null, stopped = false, total = 0;
  const arm = (ms) => { t = setTimer(step, ms); if (t && t.unref) t.unref(); };
  function step() {
    if (stopped || !live()) return;
    let s; try { s = timed('committee keys step', () => fillCommitteeKeys(db, { rows })); } catch (e) { log(`[committee-keys] ${e.message}`); arm(againMs); return; }
    total += s.looked;
    if (s.more) arm(everyMs); else if (total) log(`[committee-keys] ${total} row(s) of before read: every key is known`);
  }
  arm(afterMs);
  return () => { stopped = true; if (t) clearTimer(t); };
}
