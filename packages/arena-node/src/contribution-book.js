// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S BOOK OF COUNTED ROUNDS FOR THE CONTRIBUTION AGREEMENTS (spec §27A.4.2, kanban #1346).
//
// His share at a round's census height is read from facts every seat holds: the rounds that COUNT (kanban #1218), as their own seats signed
// their accounts (#1153, protocol mergeSignedSeasonAccounts - a round counts with one account signed by the threshold of its own draw, as this
// seat draws it). This book keeps them:
//
//   READ     `refresh()` asks every seat's GET /season-rounds for a window (the caller's `accountsFor(window)`), merges the signed accounts
//            and keeps every counted round it did not hold yet: round id, census height, entries - append-only, a kept round never changes.
//   LAG      the share at height H reads only rounds whose census height is at most H - the network's lag (288; regtest 6, #1349): a round is settled and its
//            account signed hours after its census, and by two days every seat has read it. So two seats holding the same counted rounds
//            answer the same share at every height, and the page takes a share only where a majority of the round's seats agree.
//   SHARE    `shareAt(agreement, height, network, { leftAt, terminatedAt })` -> protocol contributionShare over the book's facts.
import { contributionShare, contributionProgress, factsFromSeasonRounds, contributionAgreementId, contributionScaleOf } from '../../arena-protocol/src/contribution.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { SEASON_DAYS_MAX, DAY_MS } from '../../arena-protocol/src/season.js';

/** The share at H reads rounds with census height <= H - this (288 blocks, ~2 days, on mainnet and testnet4; 6 on regtest and a devnet, kanban #1349). */
export const CONTRIBUTION_LAG_BLOCKS = 288;
export const contributionLagOf = (network) => contributionScaleOf(network).lagBlocks;

export const CONTRIBUTION_BOOK_SQL = `CREATE TABLE IF NOT EXISTS contribution_rounds (round_id TEXT PRIMARY KEY, census_height INTEGER NOT NULL,
  round TEXT NOT NULL, kept_ms INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS contribution_ends (agreement_id TEXT NOT NULL, kind TEXT NOT NULL, at_height INTEGER NOT NULL, hex TEXT NOT NULL,
    PRIMARY KEY (agreement_id, kind));
  CREATE TABLE IF NOT EXISTS contribution_read (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS contribution_rounds_h ON contribution_rounds (census_height)`;

const big = (_k, v) => (typeof v === 'bigint' ? { big: String(v) } : v);
const unbig = (_k, v) => (v && typeof v === 'object' && typeof v.big === 'string' && Object.keys(v).length === 1 ? BigInt(v.big) : v);

/**
 * `db` node:sqlite. `accountsFor(window)` -> the merged signed season (mergeSignedSeasonAccounts' answer: { ok, rounds, evidence }) for
 * the window { fromMs, toMs }; `heightOf(contractHex)` -> its census height or null. `now()` ms.
 */
export function createContributionBook({ db, accountsFor, heightOf, now = () => Date.now() }) {
  db.exec(CONTRIBUTION_BOOK_SQL);
  const put = db.prepare('INSERT OR IGNORE INTO contribution_rounds (round_id, census_height, round, kept_ms) VALUES (?, ?, ?, ?)');

  /** Keep the counted rounds of `merged` (mergeSignedSeasonAccounts' answer) not held yet. Answers how many were new. */
  function keep(merged) {
    if (!merged || !merged.ok) return 0;
    const contractOf = new Map((merged.evidence || []).map((e) => [String(e.roundId).toLowerCase(), e.contract]));
    let n = 0;
    for (const r of merged.rounds || []) {
      const rid = String(r.roundId).toLowerCase();
      const c = contractOf.get(rid);
      const h = c ? heightOf(c) : null;
      if (!Number.isInteger(h)) continue;
      const got = put.run(rid, h, JSON.stringify(r, big), now());
      if (got.changes) n += 1;
    }
    return n;
  }

  // FROM WHERE THE BOOK STANDS (kanban #4638): the server asks for the last 3 days every 30 min, and nothing read older rounds again - a seat
  // down from day 1 to day 8, restored onto a fresh DB or new to the census kept a hole for good, and answered another share (another
  // donation split) than the seats that ran throughout. The book now keeps the end of its last window read in full (`covered`) and reads
  // from there: a window starting after it is widened back to it, a book that never read one reads the most a seat serves
  // (SEASON_DAYS_MAX, 90 days - rounds older than that no seat hands on, the limit of GET /season-rounds).
  const coveredGet = db.prepare("SELECT v FROM contribution_read WHERE k = 'covered'");
  const coveredPut = db.prepare("INSERT INTO contribution_read (k, v) VALUES ('covered', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v");
  const covered = () => { const r = coveredGet.get(); return r ? Number(r.v) : null; };
  function widened(window) {
    if (!window || !Number.isSafeInteger(window.toMs) || !Number.isSafeInteger(window.fromMs)) return window;
    const had = covered();
    const oldest = window.toMs - SEASON_DAYS_MAX * DAY_MS;
    const fromMs = Math.max(oldest, had === null ? oldest : Math.min(window.fromMs, had));
    if (fromMs >= window.fromMs) return window;
    return { ...window, fromMs, days: Math.min(SEASON_DAYS_MAX, Math.ceil((window.toMs - fromMs) / DAY_MS)) };
  }

  /** Read the window from every seat - widened back to where the book stands (kanban #4638) - and keep its counted rounds. */
  async function refresh(window) {
    const w = widened(window);
    const merged = await accountsFor(w);
    const kept = keep(merged);
    if (merged && merged.ok && w && Number.isSafeInteger(w.toMs) && w.toMs > (covered() ?? -Infinity)) coveredPut.run(w.toMs);
    return { kept, counted: merged && merged.ok ? (merged.rounds || []).length : 0, why: merged && !merged.ok ? merged.why : null, fromMs: w ? w.fromMs : null };
  }

  // READ ONCE PER CHANGE OF THE BOOK (kanban #4798): every share read (any stranger's GET /contribution-shares?height=, every paid entry's
  // donation split) re-read and JSON-parsed every kept round, twice, and nothing was kept: 23 s of the seat's thread on a busy season's
  // book. The book is append-only, so its facts are now parsed once per change (the count of kept rounds), held sorted by (height,
  // identity) - stable, so an identity's facts keep the order they had, and contributionFacts' own sort answers the same - and the
  // facts at a height are their prefix. Answers are kept per (book, agreement, height, network, ends), at most SHARE_CACHE_MAX.
  const countRounds = db.prepare('SELECT COUNT(*) n FROM contribution_rounds');
  let allFacts = { n: -1, facts: [] };
  function factsAll() {
    const n = Number(countRounds.get().n);
    if (n === allFacts.n) return allFacts.facts;
    const rows = db.prepare('SELECT round_id, census_height, round FROM contribution_rounds ORDER BY round_id').all();
    const heights = new Map(rows.map((x) => [x.round_id, Number(x.census_height)]));
    const facts = factsFromSeasonRounds(rows.map((x) => JSON.parse(x.round, unbig)), (rid) => heights.get(rid) ?? null)
      .sort((a, b) => (a.height - b.height) || (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0));
    allFacts = { n, facts };
    shares.clear();
    return facts;
  }
  /** The facts for a share at `height`: the kept rounds with census height <= height - CONTRIBUTION_LAG_BLOCKS. */
  function factsAt(height, network = 'mainnet') {
    const facts = factsAll(), cut = Number(height) - contributionLagOf(network);
    let lo = 0, hi = facts.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (facts[m].height <= cut) lo = m + 1; else hi = m; }
    return facts.slice(0, lo);
  }
  const SHARE_CACHE_MAX = 512;
  const shares = new Map();

  /**
   * A LEAVE OR A TERMINATION, its signature already checked by the caller (his key; the cold admin key): one kept per agreement and kind.
   * KANBAN #4680: "the first one standing" let the contributor choose, by the order he posted to each seat, which seat held which leave
   * height (and a seat never heard of one posted elsewhere), so the round's seats named no majority share and every paid join was refused.
   * Now every seat keeps the same one whatever the order it heard them in: the EARLIEST at_height, ties by the smaller hex. The server
   * hands each kept end on to every seat and pulls the seats' GET /contribution-end, so all hold the same set. `notBelow` (the door's tip
   * less the lag): an end dated below it is refused - a late end cannot rewrite the shares of rounds already split. Answers { ok, fresh }.
   */
  function addEnd(kind, { agreementId, atHeight }, hex, { notBelow = null } = {}) {
    if (kind !== 'leave' && kind !== 'termination') return { ok: false, why: 'a leave or a termination' };
    const h = Number(atHeight), x = String(hex).toLowerCase();
    if (!Number.isSafeInteger(h) || h < 0) return { ok: false, why: 'its height is no block height' };
    if (notBelow !== null && h < Number(notBelow)) return { ok: false, why: `dated at ${h}, below ${Number(notBelow)} (the tip less the lag): too late to count` };
    const aid = toHex(agreementId);
    const was = db.prepare('SELECT at_height, hex FROM contribution_ends WHERE agreement_id = ? AND kind = ?').get(aid, kind);
    if (was && (Number(was.at_height) < h || (Number(was.at_height) === h && String(was.hex) <= x))) return { ok: true, fresh: false };
    db.prepare('INSERT OR REPLACE INTO contribution_ends (agreement_id, kind, at_height, hex) VALUES (?, ?, ?, ?)').run(aid, kind, h, x);
    return { ok: true, fresh: true };
  }
  /** The agreement's leave and termination heights held here: { leftAt, terminatedAt } (null: none). */
  function endsOf(agreementIdHex) {
    const out = { leftAt: null, terminatedAt: null };
    for (const r of db.prepare('SELECT kind, at_height FROM contribution_ends WHERE agreement_id = ?').all(String(agreementIdHex).toLowerCase()))
      out[r.kind === 'leave' ? 'leftAt' : 'terminatedAt'] = Number(r.at_height);
    return out;
  }

  /** His share at `height` (protocol contributionShare), and the agreement's id; his leave and termination as held here unless given. */
  function shareAt(agreement, height, network, ends = null, { main = network === 'mainnet' } = {}) {
    const agreementId = toHex(contributionAgreementId(agreement));
    const { leftAt, terminatedAt } = ends || endsOf(agreementId);
    const facts = factsAt(height, network);   // first: a changed book empties `shares`
    const key = JSON.stringify([agreementId, Number(height), String(network), !!main, leftAt ?? null, terminatedAt ?? null]);
    const got = shares.get(key);
    if (got) { shares.delete(key); shares.set(key, got); return structuredClone(got); }
    const s = contributionShare(agreement, { facts, height, network, main, leftAt, terminatedAt });
    const out = { agreementId, height: Number(height), ...s, ends: { leftAt, terminatedAt },
      progress: contributionProgress(agreement, { facts, height: Number(height) - contributionLagOf(network), network }) };
    shares.set(key, structuredClone(out));
    while (shares.size > SHARE_CACHE_MAX) shares.delete(shares.keys().next().value);
    return out;
  }

  const held = () => db.prepare('SELECT COUNT(*) n, MAX(census_height) top FROM contribution_rounds').get();
  /** THE COUNTED ROUNDS WITH CENSUS HEIGHT IN (from, to] (kanban #1282, the income term's season): as kept, each round's entries with their stakes. */
  const roundsBetween = (from, to) => db.prepare('SELECT round FROM contribution_rounds WHERE census_height > ? AND census_height <= ? ORDER BY round_id').all(Number(from), Number(to))
    .map((x) => JSON.parse(x.round, unbig));
  const ends = () => db.prepare('SELECT agreement_id, kind, at_height, hex FROM contribution_ends ORDER BY agreement_id, kind').all();
  return { keep, refresh, covered, factsAt, shareAt, held, addEnd, endsOf, ends, roundsBetween };
}
