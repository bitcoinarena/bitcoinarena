// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE WRITES EVERY ROUND OF THE NEXT 72 HOURS (2026-09-28 11:31, NODE72-1131 / HORIZON72-1131: "the node
// writes and lists every round for the next 72 hours. A 48-hour window is not enough").
//
// A series (arena-protocol/src/series.js) fixes every one of its rounds; this is the node putting them in its round store
// ahead of time - each derived contract opened by the same `Round.open` a posted round goes through, so a series round
// is refused for the same reasons any round is - for every start from now to now + 72 h, and again as the clock
// moves. A series that leaves less than the 72 h lead is refused whole, by the spec's rule.
import { toHex } from '../../arena-protocol/src/hash.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { SERIES_WRITE_AHEAD_MS, seriesLeadIsValid, seriesId, seriesRound, seriesRoundsWithin, seriesRunFits, isGridSeries, roundsPerSeries } from '../../arena-protocol/src/series.js';
import { pluginForRound } from './plugins.js';
import { seriesPeriodFits } from '../../arena-protocol/src/manifest.js';
import { transact } from './store.js';

export const SERIES_HORIZON_MS = SERIES_WRITE_AHEAD_MS;       // 72 h on every network (TN24-1405)
// A GRID'S ROUNDS ARE WRITTEN 3 h AHEAD, not 72 h (2026-10-12: a grid now runs 24 h - 21,600 rounds of 8 s
// across its two tables; a seat opens and assigns them as the clock reaches them, not all at once)
export const GRID_HORIZON_MS = 3n * 3600n * 1000n;
/** What two seats' clocks may differ by at gridAheadRefusal's door. */
export const GRID_CLOCK_TOLERANCE_MS = 10n * 60n * 1000n;

/**
 * WHY A GRID'S ROUND IS NOT TAKEN YET (kanban #7411, spec ruling 21316), or null. No seat writes it before GRID_HORIZON_MS, so no lobby lists it and no
 * page asks for it: only somebody who derived it himself does, to lock a stake so early that the lock runs out before the round is played. Taken like
 * any other once it is inside the horizon. `template` the held series' (a series that is no grid is written 72 h ahead, and is not asked).
 */
export function gridAheadRefusal(contract, template, nowMs) {
  if (!contract || !template || !isGridSeries(template)) return null;
  const most = GRID_HORIZON_MS + GRID_CLOCK_TOLERANCE_MS;
  if (contract.startTimeMs <= BigInt(Math.floor(Number(nowMs))) + most) return null;
  return `that round starts at ${new Date(Number(contract.startTimeMs)).toISOString()}, further ahead than the ${Number(GRID_HORIZON_MS) / 3600000} h this seat opens a grid's rounds: ask again then`;
}

/** The least time before a grid round's start from which stakes are taken for it (#6273, ruling 22274), and the room for a player's clock beside two periods. */
export const STAKES_AHEAD_MS = 600000, STAKES_CLOCK_MS = 120000;
/**
 * WHEN A ROUND OPENS FOR STAKES (#6273, ruling 22274), ms. A round of a series: its start less STAKES_AHEAD_MS, or less two of its game's periods when that is
 * more (a page takes the soonest open round or the one after it: up to 30 min ahead at a 15 min market) - never before its committee time, which is one for the
 * whole day. A series' first two rounds, and any round of none: from the committee time, as a page offers them however far ahead when no earlier grid runs.
 * A round that lasts the whole day: its start, no entry is taken before it (day-round.js dayEntryFits, ruling 22293).
 * `template` the held series', null when none is.
 */
export function stakesOpenAtMs(contract, template = null) {
  const committee = Number(contract.committeeTimeMs), period = Number((template && template.seriesPeriodMs) || 90000n);
  if (!(contract.seriesId instanceof Uint8Array)) return committee;
  if (period >= 86400000) return Number(contract.startTimeMs);
  if (!(Number(contract.roundIndex) >= 2)) return committee;
  return Math.max(committee, Number(contract.startTimeMs) - Math.max(STAKES_AHEAD_MS, 2 * period + STAKES_CLOCK_MS));
}

/**
 * One series' writer over a Round store. `write(nowMs)` opens every round of the series starting in
 * [nowMs, nowMs + horizon] that it has not opened yet, and answers what it holds.
 */
/**
 * ONE SERIES' PASS, KEPT TO ITSELF (2026-10-25 ~10:20Z: a Next Block series naming a core no seat held - a5c5766a - threw out of
 * Round.open in the seat's writer, and every seat on both machines crashed at each start; systemd restarted the the test host's seven 30 times,
 * the test host's stayed down). A series this seat cannot open is left out until the next start, said once; every other series is
 * written as before. Answers the rounds added.
 */
export function writeGuarded(w, nowMs, untilMs, log = (l) => console.error(l)) {
  if (w.broken) return 0;
  try { return w.write(nowMs, untilMs); } catch (e) {
    w.broken = e.message; w.more = false;
    log(`[series] ${toHex(w.id).slice(0, 16)}: not written here (left out until the next start): ${e.message}`);
    return 0;
  }
}

/**
 * ONE COMMIT FOR A WRITER PASS, NOT ONE PER ROUND (kanban #5167, measured 2026-12-18 on the testnet4 seats: ~600 series rounds an hour
 * per seat - 609/h on one seat over 32 min, ~14,600 a day - each opened by its own autocommit INSERT and each assigned by its own
 * write-in transaction, so two to three commits, each a WAL append and a sync point, per round; ~30 grids written 3 h ahead, a pass
 * every 60 s adding about one round to each). `pass` runs inside one transaction on `db`, its rounds and their assignments land together.
 * When the transaction does not land (its BEGIN or COMMIT refused - a busy or full disk), every writer forgets what it remembered as
 * written, so the next pass asks the store again (`round.has`, one key read) and opens what is missing: nothing is taken for written that
 * the store does not hold. Answers what `pass` answered, or null when nothing landed.
 */
export function writeInOneCommit(db, writers, pass, log = (l) => console.error(l)) {
  try { return transact(db, pass); } catch (e) {
    for (const w of writers) if (w && typeof w.forget === 'function') w.forget();
    log(`[series] the writer's pass was not kept (asked again next pass): ${e && e.message}`);
    return null;
  }
}

/**
 * EACH SERIES' PART OF THE PASS UNDONE ON ITS OWN (kanban #5167, review of PR #460): inside the pass's one transaction a write-in no longer
 * rolls back by itself (store.js transact joins the open one), so each series' work runs in its own SAVEPOINT. A throw rolls back that
 * series' rows of this pass only - its writer forgets its memo and asks the store again next pass - and is said; the other series' rows
 * stay for the pass's one commit; `onUndo(w)` drops what the caller cached from the undone rows. Answers how many series threw.
 */
export function eachSeriesApart(db, writers, fn, log = (l) => console.error(l), onUndo = () => {}) {
  let threw = 0;
  for (const w of writers) {
    db.exec('SAVEPOINT series_pass');
    try { fn(w); db.exec('RELEASE series_pass'); } catch (e) {
      threw++;
      try { db.exec('ROLLBACK TO series_pass'); db.exec('RELEASE series_pass'); } catch { /* a transaction SQLite rolled back already: the pass's COMMIT says so */ }
      if (typeof w.forget === 'function') w.forget();
      onUndo(w);
      log(`[series] ${toHex(w.id).slice(0, 16)}: this pass undone for it (asked again next pass): ${e && e.message}`);
    }
  }
  return threw;
}

/** How many rounds a series has: up to its cut, where it was cut. */
export const seriesCountOf = (t) => (Number.isInteger(t.seriesCutFrom) ? t.seriesCutFrom : Number.isInteger(t.seriesCount) ? t.seriesCount : roundsPerSeries(t.seriesPeriodMs ?? undefined));
/** The last round of a series one of `writers` writes, as { index, closeMs }: when the last entry of its table closes (kanban #5211). Null: none writes it, or it has no round. */
export const seriesEndIn = (writers, id) => {
  const t = writers.find((w) => toHex(w.id) === toHex(id))?.template;
  if (!t || seriesCountOf(t) < 1) return null;
  const last = seriesRound(t, seriesCountOf(t) - 1);
  return { index: last.roundIndex, closeMs: last.entryCloseMs };
};

export function seriesWriter(round, template, { horizonMs: given = SERIES_HORIZON_MS } = {}) {
  const horizonMs = isGridSeries(template) && BigInt(given) > GRID_HORIZON_MS ? GRID_HORIZON_MS : given;
  const lead = seriesLeadIsValid(template);
  if (!lead.ok) throw new Error(`series refused: ${lead.why}`);
  // AND ITS RUN FITS ITS SLOT (the 82/90 fork): on a core that takes the round's run length, at most 82 s of 90.
  const runs = round && round.plugins ? pluginForRound(template, round.plugins) : null;
  // AND ITS GAME'S round_period (a market's own, /#237)
  if (runs && runs.ok) {
    const period = seriesPeriodFits(runs.plugin.manifest);
    if (!period.ok) throw new Error(`series refused: ${period.why}`);
    // ON ITS GAME'S OWN PERIOD (§0A.7b.4): stamped on the template, so its id, its rounds and its day's count follow it
    // wherever the node reads this series (series.js periodOf); a 90 s game's series is exactly what it was
    if (period.periodMs !== 90000n) template.seriesPeriodMs = period.periodMs;
  }
  // NOT A GRID'S (2026-10-12): its rounds overlap by design - an 8 s grid of 80 s entry windows - and
  // its rule is its own entry window (series.js gridIsValid), not the 90 s grid's slot
  if (runs && runs.ok && runs.core && !Number.isInteger(runs.core.fixedRunTicks) && !isGridSeries(template)) {
    const fits = seriesRunFits(template);
    if (!fits.ok) throw new Error(`series refused: ${fits.why}`);
  }
  const id = seriesId(template);
  const written = new Map();                                  // index -> { id hex, startTimeMs }
  // `untilMs` (wall clock): stop there and say so (`writer.more`), so a node's start - every round of 72 h opened again,
  // ~4,500 on testnet4 with seven series, measured 21-33 s of a loop that answered nothing - is walked in slices, the
  // soonest rounds first, with requests served between them.
  const writer = { more: false };
  const write = (nowMs, untilMs = Infinity) => {
    const now = BigInt(nowMs);
    let added = 0;
    writer.more = false;
    for (const i of seriesRoundsWithin(template, now, now + BigInt(horizonMs))) {
      // NOT FROM ITS CUT ON (the 82/90 tail): those rounds are its tail's.
      if (Number.isInteger(template.seriesCutFrom) && i >= template.seriesCutFrom) continue;
      if (written.has(i)) continue;
      if (Date.now() >= untilMs) { writer.more = true; break; }
      const c = seriesRound(template, i);
      // A ROUND THE STORE HOLDS ALREADY IS NOT OPENED AGAIN (measured on seat 2's start 2026-10-18 07:51Z: every
      // start re-opened the ~4,500 rounds of its 72 h - each checked against its core's run length in the core's sandbox - and the
      // loop was held 6.4 s in 17 slices): it was checked when it was first opened, and is only remembered as written
      const known = typeof round.has === 'function' ? roundId(c) : null;
      if (known && round.has(known)) { written.set(i, { id: toHex(known), startTimeMs: c.startTimeMs }); continue; }
      const rid = round.open(c);
      written.set(i, { id: toHex(rid), startTimeMs: c.startTimeMs });
      added++;
    }
    return added;
  };
  // what it remembers as written is dropped when the pass that wrote it did not land (kanban #5167): read from the store again
  const forget = () => { written.clear(); };
  const ids = () => new Set([...written.values()].map((w) => w.id));
  /** The rounds written that start in [now, now + ms), soonest first: what the node assigns signer nodes to next. */
  const startingWithin = (nowMs, ms) => [...written.values()]
    .filter((w) => w.startTimeMs >= BigInt(nowMs) && w.startTimeMs < BigInt(nowMs) + BigInt(ms))
    .sort((a, b) => (a.startTimeMs < b.startTimeMs ? -1 : 1)).map((w) => w.id);
  /** The soonest round written that has not started, or null. */
  const soonest = (nowMs) => startingWithin(nowMs, Number.MAX_SAFE_INTEGER - Number(nowMs))[0] || null;
  const summary = (nowMs) => {
    const now = BigInt(nowMs);
    const ahead = [...written.entries()].filter(([, w]) => w.startTimeMs >= now).sort((a, b) => a[0] - b[0]);
    const at = (e) => (e ? { index: e[0], id: e[1].id, startTimeMs: String(e[1].startTimeMs) } : null);
    return { series: toHex(id), startTimeMs: String(template.startTimeMs), committeeTimeMs: String(template.committeeTimeMs),
      // its creator (checked against the line's signature when the series was taken): who a day marker is from (kanban #1168)
      creator: template.creatorPubkey instanceof Uint8Array ? toHex(template.creatorPubkey) : null,
      horizonMs: String(horizonMs), written: written.size, ahead: ahead.length, first: at(ahead[0]), last: at(ahead[ahead.length - 1]) };
  };
  return Object.assign(writer, { id, template, write, forget, ids, summary, startingWithin, soonest });
}
