// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// REFERRAL PROGRAMS' NAMES, AS A SEAT KEEPS THEM (kanban #675; protocol referral-name.js): the newest signed name of each website key, kept
// when its signature verifies; GET /referral-fees and the explorer and Health name a website by it.
import { decodeReferralName, referralNameStands } from '../../arena-protocol/src/referral-name.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';

export const REFERRAL_NAMES_SQL = `CREATE TABLE IF NOT EXISTS referral_names (
  site TEXT PRIMARY KEY, name TEXT NOT NULL, at_ms INTEGER NOT NULL, bytes BLOB NOT NULL, signature BLOB NOT NULL, kept_ms INTEGER NOT NULL)`;

/**
 * THE DATE EACH RECORD WAS FIRST READ AT (kanban #3851, the r20 gossip audit): a name dated ahead is read as dated "now" (#1190) - but "now" at
 * each arrival, so a stranger replaying the site's old record (public, every seat gossips it) after its rename got it dated later than the
 * rename, and the old name came back. A record's date, as read, is fixed at its first arrival here and reused on every later one. At most
 * REFERRAL_NAME_SEEN_PER_SITE records per site are remembered (only the site's own key signs them); rows are never removed.
 */
export const REFERRAL_NAME_SEEN_SQL = `CREATE TABLE IF NOT EXISTS referral_name_seen (
  hash TEXT PRIMARY KEY, site TEXT NOT NULL, at_ms INTEGER NOT NULL)`;
export const REFERRAL_NAME_SEEN_PER_SITE = 64;

/**
 * WHICH OF TWO NAMES OF ONE SITE STANDS (kanban #1190, the 2026-11-06 state-machine audit): the later one, its date read no later than this seat's clock when
 * it was taken (a name dated ahead of the clock blocked every rename until its date came: the newest name won by `atMs` alone); two names of one date
 * ordered by their record's hash, the lower first (two seats that got them in another order kept other names). `had` and `next` are
 * { atMs (as kept: clamped), hash }. Answers 'new' (next stands), 'held' (the same record) or 'older' (had stands).
 */
export function referralNameStep(had, next) {
  if (!had) return 'new';
  if (had.hash && had.hash === next.hash) return 'held';
  if (next.atMs !== had.atMs) return next.atMs > had.atMs ? 'new' : 'older';
  return had.hash && next.hash < had.hash ? 'new' : 'older';
}

/**
 * HOW MANY NAMES OF KEYS THAT EARNED NOTHING A SEAT KEEPS (kanban #1927, the r10 gossip audit P5): a name is said by its key alone, so a stranger
 * could mint fresh keys without end, sign a name for each and have POST /referral-name keep every one - and hand each on to every seat. A name of a
 * key this seat saw paid a referral fee (donation_outputs, item 'website') is always kept; a new key that earned nothing is kept only while fewer
 * than this many such names are held (a new program names itself before its first fee), and past it refused - so not gossiped either.
 */
export const REFERRAL_NAMES_UNEARNED_MAX = 256;

/**
 * THE LEAST TIME BETWEEN TWO HANDED-ON RENAMES OF ONE SITE (kanban #4385, audit settle-a10-3-1): one site key could sign rename after rename, 1 ms
 * apart, and each one was handed on to every seat. A rename dated less than this after the name held still stands here (refusing it would let two
 * seats that got two names in other orders keep other names, #1190) but is answered `quiet` and not handed on. The gap is the one #2425 rules for
 * a node's own signed record (FACTS_KEEP_GAP_MS, 15 minutes).
 */
export const REFERRAL_RENAME_GAP_MS = 15 * 60000;

const earnedSql = "SELECT recipient_pk FROM donation_outputs WHERE item = 'website'";
function hasEarned(db, site) {
  try { return !!db.prepare(`${earnedSql} AND recipient_pk = ? LIMIT 1`).get(site); } catch { return false; }   // no donation_outputs yet: nothing earned
}
function unearnedHeld(db) {
  try { return Number(db.prepare(`SELECT COUNT(*) AS n FROM referral_names WHERE site NOT IN (${earnedSql})`).get().n); }
  catch { return Number(db.prepare('SELECT COUNT(*) AS n FROM referral_names').get().n); }
}

/** Check and keep one record ({ record, signature } in hex). { ok, kept: 'new' | 'held' | 'older', site, name } or { ok: false, status, why }. */
export function keepReferralName(db, body, { verify, nowMs = Date.now() }) {
  let r, sig;
  try { r = decodeReferralName(fromHex(String(body.record || '').toLowerCase())); sig = fromHex(String(body.signature || '').toLowerCase()); }
  catch (e) { return { ok: false, status: 400, why: `that is not a referral name: ${e.message}` }; }
  if (Number(r.atMs) > nowMs + 10 * 60000) return { ok: false, status: 422, why: 'that name is dated ahead of this seat\'s clock' };
  const st = referralNameStands(r, sig, { verify });
  if (!st.ok) return { ok: false, status: 422, why: st.why };
  db.exec(REFERRAL_NAMES_SQL);
  db.exec(REFERRAL_NAME_SEEN_SQL);
  const site = toHex(r.site);
  const bytes = fromHex(String(body.record).toLowerCase());
  // A NAME DATED AHEAD IS READ AS DATED NOW (kanban #1190): it stands until a later name comes, not until its own date
  const next = { atMs: Math.min(Number(r.atMs), Number(nowMs)), hash: toHex(sha256(bytes)) };
  // ONE STEP, READ AND WRITTEN IN ONE TRANSACTION: two posts of one site never both win
  const own = !db.isTransaction;   // inside a caller's transaction this step is part of it
  if (own) db.exec('BEGIN IMMEDIATE');
  // kanban #3851: a record read before keeps the date it was read at then, not this arrival's clock
  const seen = () => {
    if (Number(db.prepare('SELECT COUNT(*) AS n FROM referral_name_seen WHERE site = ?').get(site).n) >= REFERRAL_NAME_SEEN_PER_SITE) return;
    db.prepare('INSERT OR IGNORE INTO referral_name_seen (hash, site, at_ms) VALUES (?, ?, ?)').run(next.hash, site, next.atMs);
  };
  try {
    const first = db.prepare('SELECT at_ms FROM referral_name_seen WHERE hash = ?').get(next.hash);
    if (first) next.atMs = Number(first.at_ms);
    const row = db.prepare('SELECT at_ms, name, bytes FROM referral_names WHERE site = ?').get(site);
    const had = row ? { atMs: Number(row.at_ms), hash: toHex(sha256(new Uint8Array(row.bytes))), name: row.name } : null;
    const step = referralNameStep(had, next);
    if (step !== 'new') { if (had) seen(); if (own) db.exec('COMMIT'); return { ok: true, kept: step, site, name: step === 'held' ? r.name : had.name }; }
    // A NEW KEY THAT EARNED NOTHING, PAST THE BOUND, IS REFUSED (kanban #1927): a rename of a kept site never grows the table
    if (!had && unearnedHeld(db) >= REFERRAL_NAMES_UNEARNED_MAX && !hasEarned(db, site)) {
      if (own) db.exec('COMMIT');
      return { ok: false, status: 429, why: `this seat already keeps ${REFERRAL_NAMES_UNEARNED_MAX} names of referral keys that earned no fee here` };
    }
    db.prepare('INSERT OR REPLACE INTO referral_names (site, name, at_ms, bytes, signature, kept_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(site, r.name, next.atMs, Buffer.from(bytes), Buffer.from(sig), nowMs);
    seen();
    if (own) db.exec('COMMIT');
    if (had && next.atMs - had.atMs < REFERRAL_RENAME_GAP_MS) return { ok: true, kept: 'new', quiet: true, site, name: r.name };
  } catch (e) { if (own) { try { db.exec('ROLLBACK'); } catch { /* none open */ } } throw e; }
  return { ok: true, kept: 'new', site, name: r.name };
}

/** Every name kept: Map site hex -> { name, atMs, record, signature }. */
export function referralNames(db) {
  db.exec(REFERRAL_NAMES_SQL);
  return new Map(db.prepare('SELECT site, name, at_ms, bytes, signature FROM referral_names').all()
    .map((x) => [x.site, { name: x.name, atMs: Number(x.at_ms), record: toHex(new Uint8Array(x.bytes)), signature: toHex(new Uint8Array(x.signature)) }]));
}
