// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SEAT AS ONE OF ITS ROUND'S DRAWN ATTESTORS (kanban #630, protocol 21; 2026-10-24: "Atteststiom should also be pre deterministic
// and be drawed randomly, not a fixed set of nodes ... 5 of 7 is needed"). A game whose manifest names a draw (manifest.js attestDraw) has
// no attestor daemons: each round's 7 attestors are node keys of its census (sortition.js drawAttestors), and a seat drawn for a round
// does what arena-attestor's daemon does for a fixed key:
//
//   READ.    Its own price, every READ_MS (the seat's feed read, cents), kept for KEEP_MS (the longest market window + its due time,
//            kanban #2406) and while a round that needs it is due (kanban #2186).
//   SIGN.    Once the round's window has ended (+ SETTLE_MS), the market's rule over its own readings (up-down.js upDownOutcome) and
//            the attestation body {round, outcome, observed_at = the window's end}, signed BIP-340 with its node key. One word a
//            round: kept, never signed again differently.
//   SERVE.   GET /attestation-word?round= answers that word (wordToJson), so the other drawn seats can combine it.
//   COMBINE. It asks the round's other drawn attestors for theirs; once 5 of the 7 signed one body, that attestation is held here
//            (the /outcome intake, which checks it against the draw) and handed to every seat of the round.
//
// A MARKET WITH ITS OWN SOURCE (kanban #920) is the same but for READ and the rule: at the window's end the seat makes the market's reads and runs its code or field rule
// in the market sandbox (`runSource`, off the node's thread, so this pass waits and the seat does not). A "rises" rule reads once more when its window opens (`opening`),
// within READ_GAP_MS of its opening (kanban #4595): a seat that missed the opening signs nothing for it.
//
// Honest seats whose readings agree sign the same bytes. Seats that read a near tie differently sign different bodies; only 5 over
// ONE body make an attestation, and a round with none by its deadline is refunded as any unattested market is.
import { attestationBodyId } from '../../arena-protocol/src/attested.js';
import { upDownOutcome, UP_DOWN_AVERAGE_MS } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { combine, wordToJson, wordFromJson } from '../../arena-attestor/src/attestor.js';
import { MARKET_RULE } from '../../arena-protocol/src/manifest.js';
import { outcomeIndex } from '../../arena-protocol/src/market-rule.js';
import { jsonUpTo } from './body-read.js';
// the most of one drawn seat's GET /attestation-word answer that is read (kanban #2458)
const WORD_ANSWER_MAX = 16 * 1024;

export const READ_MS = 10000;
// HOW LONG A ROUND IS DUE AFTER ITS WINDOW ENDED (server.js due() lists a drawn round until then; kanban #2186): one constant, so the
// readings are never dropped while a round can still be signed
export const DUE_AFTER_END_MS = 30 * 60 * 1000;
// KEPT AT LEAST 2 H, as the fixed daemon (arena-attestor.mjs KEEP_MS), AND NEVER BELOW THE READING IN FORCE A MINUTE BEFORE THE START OF
// A ROUND STILL DUE (kanban #2186, #1489 refute of #1844): 40 min dropped the reading before a 15 min window's start 24 min after its end,
// while server.js keeps the round due 30 min - a seat back 25 min after the end read the whole window and could not sign it.
// AND NEVER BELOW THE LONGEST LEGAL MARKET WINDOW, DUE, AND THE MINUTE BEFORE IT (kanban #2406, #1489 a44 refute 91-s2): a drawn
// market may run on any period a day divides (manifest.js seriesPeriodFits), and a round is due only once its window ENDED - so with
// 2 h a 3 h window's reading in force a minute before its start was pruned 2 h in, while the round was not yet due; no seat could read
// the price to beat and every round of the market went VOID. A day (the longest period a day divides) + DUE_AFTER_END_MS + 60 s:
// one reading every READ_MS, about 8,900 rows at most.
export const MAX_MARKET_PERIOD_MS = 24 * 3600 * 1000;
export const KEEP_MS = Math.max(2 * 3600 * 1000, MAX_MARKET_PERIOD_MS + DUE_AFTER_END_MS + Number(UP_DOWN_AVERAGE_MS));
export const SETTLE_MS = 5000;
export const ASK_MS = 4000;
// kanban #2461: the longest stretch between two of this seat's readings it still counts as having read (two missed reads)
export const READ_GAP_MS = 3 * READ_MS;
// kanban #5112 (2026-12-18, second fix): THE MOST ONE PRICE READ MAY TAKE. Live, seats 5-7 kept readings 40-70 s apart about six times an
// hour although their reads ran on their own timer: one read in flight at a time, and a read that hung (the venue's socket, the host's
// load) or a rising market's source run behind it (up to 3 reads of 30 s, awaited inside read()) held every tick after it. Up or Down
// 19:15Z: s5, s6 and s7 had such a gap inside an average, signed nothing, 4 of 5 words, VOID. A read now gives up after READ_DEADLINE_MS
// and takes this seat's own feed reading of the same venue when that is at most READ_MS old (readLatest); a source run never holds it.
export const READ_DEADLINE_MS = 7000;
// kanban #4734: a market's own source (up to 3 reads of 30 s, the sandbox) runs beside the plain rounds, never in line before them:
// at most SOURCES_AT_ONCE rounds' sources at a time, one run in flight per round, and a pass waits for them at most SOURCE_PASS_MS
export const SOURCES_AT_ONCE = 8;
export const SOURCE_PASS_MS = 8000;
// kanban #4734: a source that answered a value naming no outcome (its result maybe not posted yet) is run again by the passes only
// after NO_OUTCOME_RETRY_MS - not on every 10 s pass of its 30 min due time
export const NO_OUTCOME_RETRY_MS = 5 * 60 * 1000;
// kanban #4561 (gap in #4290): HOW LONG A SIGNED WORD OR A "RISES" START STAYS IN THE STORE after it was kept. A start is kept when its
// window opens (at most MAX_MARKET_PERIOD_MS before the end) and a word once the window ended; the round is due DUE_AFTER_END_MS past
// its end - so 2 x KEEP_MS (about 49 h) is far past any round still due or a late peer's pull, and the store is bounded by the rounds
// of the last two days, not by uptime. In memory, `held` and `starts` keep at most MEMORY_ROUNDS rounds not due (the store keeps the rest).
export const STORE_KEEP_MS = 2 * KEEP_MS;
export const MEMORY_ROUNDS = 512;

/**
 * WAS THE WINDOW READ (kanban #2461, state audit 2026-11-12): upDownPrices takes each reading as in force until the next, so a seat
 * that was down over the window's end and came back with the readings from before its downtime (#1844 restores them) would sign the
 * END PRICE from a reading minutes old. Each of the two 60 s averages counts only when this seat read it: a reading at most
 * READ_GAP_MS before the average's first moment, no gap over READ_GAP_MS between readings inside it, and one at most READ_GAP_MS
 * before its last moment. A window not read is signed by nobody here - as before #1844 for a seat without the readings.
 */
function windowReadGap(samples, { startMs, endMs }, gapMs = BigInt(READ_GAP_MS)) {
  const at = samples.map((x) => x.atMs).filter((t) => typeof t === 'bigint').sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (!at.length) return { which: 'start', kind: 'no-reading', fromMs: startMs - UP_DOWN_AVERAGE_MS, toMs: endMs, gapMs: null };
  for (const [which, to] of [['start', startMs], ['end', endMs]]) {
    const from = to - UP_DOWN_AVERAGE_MS;
    const inForce = at.filter((t) => t <= from);
    let last = inForce.length ? inForce[inForce.length - 1] : null;
    if (last === null) return { which, kind: 'started-too-late', fromMs: from, toMs: to, gapMs: at[0] - from };
    if (from - last > gapMs) return { which, kind: 'gap', fromMs: last, toMs: from, gapMs: from - last };
    for (const t of at.filter((y) => y > from && y < to)) {
      if (t - last > gapMs) return { which, kind: 'gap', fromMs: last, toMs: t, gapMs: t - last };
      last = t;
    }
    if (to - last > gapMs) return { which, kind: 'gap', fromMs: last, toMs: to, gapMs: to - last };
  }
  return null;
}

export function windowRead(samples, window, gapMs = BigInt(READ_GAP_MS)) {
  return windowReadGap(samples, window, gapMs) === null;
}

/**
 * THE DRAWN ATTESTOR'S STORE in the seat's database (kanban #1376, server.js; kanban #1844): the words it signed and a "rises" market's
 * start value, each kept once (INSERT OR IGNORE: the first stands), read back after a restart.
 */
export function drawnStoreOf(db) {
  db.exec('CREATE TABLE IF NOT EXISTS drawn_words (round TEXT PRIMARY KEY, word TEXT NOT NULL); CREATE TABLE IF NOT EXISTS drawn_starts (round TEXT PRIMARY KEY, value TEXT NOT NULL)');
  // kanban #4561 (gap in #4290): each row carries when it was kept (kept_ms), so prune() lets go of rounds long past their due time -
  // the tables grew by a row per drawn round for the seat's whole life. A row from before this column is dated to the first start
  // with it, so it goes STORE_KEEP_MS later.
  for (const t of ['drawn_words', 'drawn_starts']) {
    if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'kept_ms')) db.exec(`ALTER TABLE ${t} ADD COLUMN kept_ms INTEGER`);
    db.prepare(`UPDATE ${t} SET kept_ms = ? WHERE kept_ms IS NULL`).run(Date.now());
  }
  const big = (k, v) => (typeof v === 'bigint' ? { $big: String(v) } : v), unbig = (k, v) => (v && typeof v === 'object' && typeof v.$big === 'string' ? BigInt(v.$big) : v);
  const wordOf = (id) => { const r = db.prepare('SELECT word FROM drawn_words WHERE round = ?').get(id); return r ? JSON.parse(r.word) : null; };
  const atOf = (atMs) => (Number.isFinite(Number(atMs)) ? Math.floor(Number(atMs)) : Date.now());
  return {
    word: wordOf,
    keepWord: (id, json, atMs) => { db.prepare('INSERT OR IGNORE INTO drawn_words (round, word, kept_ms) VALUES (?, ?, ?)').run(id, JSON.stringify(json), atOf(atMs)); return wordOf(id); },
    start: (id) => { const r = db.prepare('SELECT value FROM drawn_starts WHERE round = ?').get(id); return r ? JSON.parse(r.value, unbig) : undefined; },
    keepStart: (id, v, atMs) => { db.prepare('INSERT OR IGNORE INTO drawn_starts (round, value, kept_ms) VALUES (?, ?, ?)').run(id, JSON.stringify(v, big), atOf(atMs)); },
    // kanban #4561: every word and start kept before `beforeMs` let go
    prune: (beforeMs) => {
      const b = Math.floor(Number(beforeMs));
      if (!Number.isFinite(b)) return;
      db.prepare('DELETE FROM drawn_words WHERE kept_ms < ?').run(b);
      db.prepare('DELETE FROM drawn_starts WHERE kept_ms < ?').run(b);
    },
  };
}

export class DrawnAttestor {
  /**
   * `readPrice()` cents or null; `selfKey` this seat's node key (hex); `sign(digest)` its BIP-340 signature (bytes);
   * `attestorsFor(roundIdBytes)` the round's 7 drawn keys (hex) or null; `peersFor(roundIdBytes)` the drawn attestors' base URLs
   * (this seat's left out); `due()` the rounds to attest now, [{ roundId (bytes), window { startMs, endMs } }]; `hold(bytes, roundId)`
   * takes a combined attestation (this seat's intake, then every seat): true held here and taken by every seat, false not held,
   * { held: true, delivered: false } held here but some seat has not taken it yet (asked again each pass while due, kanban #1989); `threshold` 5. A due round with `source` and `outcomes` is a market with its own source:
   * `runSource(source, market)` answers { ok, out }, and `opening()` names the source rounds whose window has just opened.
   */
  constructor({ readPrice, selfKey, sign, verify, attestorsFor, peersFor, due, hold, threshold = 5, fetcher = (u, o) => fetch(u, o), now = () => Date.now(), runSource = null, opening = () => [], store = null, db = null,
    readLatest = null, readDeadlineMs = READ_DEADLINE_MS, readRecent = null, log = () => {}, attestorsWhy = null }) {
    // kanban #5112: `readLatest()` this seat's own newest feed reading { cents, atMs } or null - the fallback when a read fails or hangs
    // kanban #5958: `readRecent()` every reading this seat's own feed still holds [{ cents, atMs }] (its reader thread's, the last ~10 min) -
    // what fills a hole the seat's thread left in these readings (#fill)
    if (typeof verify !== 'function') throw new Error('a drawn attestor needs verify(signature, bodyId, key): the drawn keys\' BIP-340 check (kanban #1487)');
    // `store` (kanban #1376, audit 2 #1204 MKT-3): { word(id), keepWord(id, json) -> the json now kept, start(id), keepStart(id, value) } - the seat's
    // database, so a restart serves the word it signed and never signs another from a later read of the source
    // `db` the seat's store (node:sqlite), where the readings are kept across a restart (kanban #1844)
    // (a `db` with no `store` keeps its words there too: drawnStoreOf, as server.js builds it)
    if (!store && db) store = drawnStoreOf(db);
    Object.assign(this, { readPrice, selfKey, sign, verify, attestorsFor, peersFor, due, hold, threshold, fetcher, now, runSource, opening, store, db, readLatest, readDeadlineMs, readRecent, log, attestorsWhy });
    this.starts = new Map();    // round hex -> a "rises" market's value when its window opened
    this.samples = [];          // [{ atMs, price }] BigInt, this seat's own readings
    this.words = new Map();     // round hex -> this seat's word
    this.held = new Set();      // round hex: an attestation of it is held - nothing more to do
    this.delivering = new Map(); // round hex -> combined bytes: held here, not yet taken by every seat of the round (kanban #1989)
    this.sourcing = new Map();  // round hex -> its source round still in flight (kanban #4734): never run twice at once
    this.unanswered = new Map(); // round hex -> when its source last answered no outcome (kanban #4734): passes wait NO_OUTCOME_RETRY_MS
    this.silent = new Map();    // round hex -> reason logged when a due round ended without this seat's word (kanban #5962)
    this.unsigned = new Map();  // round hex -> { reason, endMs } while the round is still due (kanban #5962)
    this.readFailures = [];     // [{ atMs, why }] failed readSample() attempts, to tell venue-out from read-gap
    this.startFailures = new Map(); // round hex -> why a rising market's opening read failed
    // THE READINGS AND WORDS IN THE SEAT'S STORE (kanban #1844, state audit 2026-11-12): kept in memory only, a seat restarted after
    // its round's window ended (a host reboot, a roll of the seats) came back with no reading before the window's start and never
    // signed it - three of seven drawn seats restarted together and the market went VOID although all seven read the window. As the
    // fixed daemon keeps them on disk (arena-attestor.mjs SAMPLES_FILE), each reading is written as it is taken and the last KEEP_MS
    // read back here. (2.0: the signed word is kept through `store` already, kanban #1376.)
    if (db) {
      db.exec('CREATE TABLE IF NOT EXISTS drawn_samples (at_ms INTEGER PRIMARY KEY, price TEXT NOT NULL)');
      // every row kept (kanban #2186): the table is pruned by read() to what a due round still needs, which only a pass knows
      for (const r of db.prepare('SELECT at_ms AS at, price FROM drawn_samples ORDER BY at_ms').all()) {
        this.samples.push({ atMs: BigInt(r.at), price: BigInt(r.price) });
      }
      db.exec('CREATE TABLE IF NOT EXISTS drawn_silent (round TEXT PRIMARY KEY, reason TEXT NOT NULL, kept_ms INTEGER NOT NULL)');
      for (const r of db.prepare('SELECT round, reason FROM drawn_silent').all()) {
        this.silent.set(r.round, r.reason);
      }
    }
  }

  /** The word kept for a round: memory, else the store (after a restart). */
  #kept(id) {
    if (this.words.has(id)) return this.words.get(id);
    if (!this.store) return undefined;
    let j = null; try { j = this.store.word(id); } catch { j = null; }
    const w = j ? wordFromJson(j) : null;
    if (w) { this.words.set(id, w); this.unsigned.delete(id); this.startFailures.delete(id); return w; }
    return undefined;
  }
  /** A word signed now, kept before it is served: the store's first stands (INSERT OR IGNORE), so two signings of one round serve one word. */
  #keep(id, word) {
    if (this.store) { try { const j = this.store.keepWord(id, wordToJson(word), this.now()); const w = j ? wordFromJson(j) : null; if (w) word = w; } catch { /* memory only */ } }
    this.words.set(id, word);
    this.unsigned.delete(id);
    this.startFailures.delete(id);
    return word;
  }
  #noteUnsigned(id, reason, endMs) {
    if (this.held.has(id) || this.silent.has(id)) return;
    this.unsigned.set(id, { reason, endMs: endMs === undefined || endMs === null ? null : BigInt(endMs) });
  }
  #logSilent(id, reason) {
    if (this.held.has(id) || this.silent.has(id) || this.#kept(id)) return;
    const text = String(reason);
    let fresh = true;
    if (this.db) {
      try {
        const info = this.db.prepare('INSERT OR IGNORE INTO drawn_silent (round, reason, kept_ms) VALUES (?, ?, ?)').run(id, text, Math.floor(Number(this.now())));
        fresh = info.changes > 0;
      } catch { /* memory dedup still holds */ }
    }
    this.silent.set(id, text);
    if (fresh) this.log(`[attest] ${id.slice(0, 16)}: no word signed (${text})`);
  }
  #flushSilent(due) {
    const now = BigInt(Math.floor(Number(this.now())));
    for (const [id, info] of this.unsigned) {
      if (this.sourcing.has(id)) continue;
      const expired = info.endMs !== null && now >= info.endMs + BigInt(DUE_AFTER_END_MS);
      if (due.has(id) && !expired) continue;
      this.unsigned.delete(id);
      this.startFailures.delete(id);
      this.#logSilent(id, info.reason);
    }
  }
  #failureBetween(fromMs, toMs) {
    const lo = Number(fromMs), hi = Number(toMs);
    let last = null;
    for (const f of this.readFailures) if (f.atMs >= lo && f.atMs <= hi) last = f;
    return last;
  }
  #describeWindowGap(gap) {
    const f = this.#failureBetween(gap.fromMs, gap.toMs);
    if (gap.kind === 'no-reading') return f ? `venue out: ${f.why}` : 'no reading';
    const s = (ms) => Math.round(Number(ms) / 1000);
    if (gap.kind === 'started-too-late') {
      const bf = this.#failureBetween(gap.fromMs - BigInt(READ_GAP_MS), gap.toMs);
      return bf ? `venue out before ${gap.which} average: ${bf.why}` : `started too late (first reading ${s(gap.gapMs)} s after ${gap.which} average began)`;
    }
    return f ? `venue out in ${gap.which} average (${s(gap.gapMs)} s gap): ${f.why}` : `read gap in ${gap.which} average (${s(gap.gapMs)} s > ${s(READ_GAP_MS)} s)`;
  }
  #describeMissingStart(id, window) {
    const sf = this.startFailures.get(id);
    if (sf) return `source opening read failed: ${sf}`;
    const opens = window && window.startMs !== undefined && window.startMs !== null ? BigInt(window.startMs) : null;
    if (opens !== null && BigInt(this.now()) - opens > BigInt(READ_GAP_MS)) return 'started too late: missed opening read';
    return 'no opening reading';
  }
  #drawReason(roundId) {
    let why = null;
    if (typeof this.attestorsWhy === 'function') try { why = this.attestorsWhy(roundId); } catch { why = null; }
    return why ? `draw unavailable: ${why}` : 'draw unavailable';
  }
  #signWord(id, body, endMs) {
    if (typeof this.sign !== 'function') { this.#noteUnsigned(id, 'key not ready: no signing function', endMs); return null; }
    try { return toHex(this.sign(attestationBodyId(body))); }
    catch (e) { this.#noteUnsigned(id, `key not ready: ${e && e.message ? e.message : e}`, endMs); return null; }
  }
  #start(id) {
    if (this.starts.has(id)) return this.starts.get(id);
    if (!this.store) return undefined;
    let v; try { v = this.store.start(id); } catch { v = undefined; }
    if (v !== undefined && v !== null) { this.starts.set(id, v); return v; }
    return undefined;
  }

  /** One reading and the starts of the rising markets just opened (as before kanban #5112's second fix; the timers run them apart). */
  async read() {
    await this.readSample();
    await this.readStarts();
  }

  /**
   * ONE PRICE READING (kanban #5112): this seat's read, given up after `readDeadlineMs`; when it failed, hung or answered no price, this
   * seat's own feed reading when it is at most READ_MS old (taken at that reading's own time). Answers { ok, from: 'read' | 'feed' } or
   * { ok: false, why }. The samples stay in time order: a fallback older than the newest sample is not added.
   */
  async readSample() {
    this.#fill();
    let cents = null, why = null, t;
    try {
      cents = await Promise.race([Promise.resolve().then(() => this.readPrice()),
        new Promise((_, no) => { t = setTimeout(() => no(new Error(`no answer in ${this.readDeadlineMs} ms`)), this.readDeadlineMs); if (t.unref) t.unref(); })]);
    } catch (e) { cents = null; why = `the read failed: ${e && e.message ? e.message : e}`; } finally { clearTimeout(t); }
    let at = this.now(), from = 'read';
    const nowAt = at;
    // a reader answers cents, or { cents, atMs } (the seat's feed: the exchange ticker's last trade)
    if (cents && typeof cents === 'object') cents = cents.cents;
    if (!(Number.isFinite(Number(cents)) && Number(cents) > 0)) {
      why = why || 'the read answered no price';
      let l = null; try { l = this.readLatest ? this.readLatest() : null; } catch { l = null; }
      const lat = l && Number.isFinite(Number(l.atMs)) ? Math.min(Math.floor(Number(l.atMs)), at) : null;
      if (l && Number(l.cents) > 0 && lat !== null && at - lat <= READ_MS) { cents = l.cents; at = lat; from = 'feed'; } else cents = null;
    }
    if (!(Number.isFinite(Number(cents)) && Number(cents) > 0)) {
      this.readFailures.push({ atMs: nowAt, why: why || 'no reading' });
      if (this.readFailures.length > 10000) this.readFailures.shift();
      return { ok: false, why };
    }
    const last = this.samples.length ? this.samples[this.samples.length - 1].atMs : null;
    if (last !== null && BigInt(at) <= last) {
      if (from !== 'read') {
        this.readFailures.push({ atMs: nowAt, why: `${why}; the feed's reading is not newer than the last one` });
        if (this.readFailures.length > 10000) this.readFailures.shift();
      }
      return { ok: from === 'read', from, why: from === 'read' ? null : `${why}; the feed's reading is not newer than the last one` };
    }
    const s = { atMs: BigInt(at), price: BigInt(Math.round(Number(cents))) };
    this.samples.push(s);
    // kanban #1844: kept in the store as it is taken, so a restart loses no window
    if (this.db) try { this.db.prepare('INSERT OR REPLACE INTO drawn_samples (at_ms, price) VALUES (?, ?)').run(at, String(s.price)); } catch { /* memory still holds it */ }
    this.#prune(this.now());
    return { ok: true, from, why };
  }

  /**
   * A HOLE IN THESE READINGS FILLED FROM THE SEAT'S OWN READER THREAD (kanban #5958). Live 2026-12-19 23:00Z (Up or Down 7970a6c2): the
   * seat's thread was held 39-50 s ("waiting for the machine") inside an average's minute on 3 of the 7 drawn seats. No read timer fires
   * while the thread is held, so each had a gap over READ_GAP_MS there, signed nothing, 4 of 5 words, VOID - while the same seats' price
   * feed, read on its own thread (price-reader-thread.js, kanban #5170), read the venue at every 5 s mark through the hold. Those readings
   * are this seat's own reads of the same venue, each at the time it was made, so a reading of the feed that lies in a hole of these (at
   * least READ_MS from the readings beside it) is kept as one of them. A seat that was down has no feed readings of its downtime either:
   * the rule of #2461 (a window is signed only when this seat read it) is unchanged. Answers how many readings were added.
   */
  #fill() {
    if (typeof this.readRecent !== 'function') return 0;
    let list;
    try { list = this.readRecent(); } catch { return 0; }
    if (!list || typeof list[Symbol.iterator] !== 'function') return 0;
    const now = BigInt(Math.floor(Number(this.now()))), step = BigInt(READ_MS);
    const got = [];
    for (const v of list) {
      const at = v && Number.isFinite(Number(v.atMs)) ? BigInt(Math.floor(Number(v.atMs))) : null;
      if (at === null || at > now || !(Number(v.cents) > 0)) continue;
      got.push({ atMs: at, price: BigInt(Math.round(Number(v.cents))) });
    }
    got.sort((a, b) => (a.atMs < b.atMs ? -1 : a.atMs > b.atMs ? 1 : 0));
    let added = 0;
    for (const s of got) {
      // the readings beside it: the last at or before it, the first after it (binary search; the samples stay in time order)
      let lo = 0, hi = this.samples.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (this.samples[mid].atMs <= s.atMs) lo = mid + 1; else hi = mid; }
      const prev = lo > 0 ? this.samples[lo - 1].atMs : null, next = lo < this.samples.length ? this.samples[lo].atMs : null;
      // only into a hole: a feed reading next to one of these by less than READ_MS adds nothing (the table does not grow while all is well)
      if (prev === null || s.atMs - prev < step || (next !== null && next - s.atMs < step)) continue;
      this.samples.splice(lo, 0, s);
      added++;
      if (this.db) try { this.db.prepare('INSERT OR IGNORE INTO drawn_samples (at_ms, price) VALUES (?, ?)').run(Number(s.atMs), String(s.price)); } catch { /* memory still holds it */ }
    }
    return added;
  }

  #prune(at) {
    // kanban #2186: kept from the earlier of KEEP_MS ago and a minute before the start of every round still due, and the reading in
    // force at that moment (the last one at or before it) kept too - upDownPrices needs a reading in force a minute before the start
    const keepFrom = this.keepFrom(at);
    let cut = 0;
    while (cut + 1 < this.samples.length && this.samples[cut + 1].atMs <= keepFrom) cut++;
    if (cut > 0) this.samples.splice(0, cut);
    if (this.db) try { this.db.prepare('DELETE FROM drawn_samples WHERE at_ms < (SELECT MAX(at_ms) FROM drawn_samples WHERE at_ms <= ?)').run(Number(keepFrom)); } catch { /* pruned next read */ }
    if (this.db) try { this.db.prepare('DELETE FROM drawn_silent WHERE kept_ms < ?').run(at - STORE_KEEP_MS); } catch { /* pruned next read */ }
    const keepFromMs = Number(keepFrom);
    while (this.readFailures.length && this.readFailures[0].atMs < keepFromMs) this.readFailures.shift();
    // kanban #4561: the words and starts of rounds long past their due time let go, next to the readings
    if (this.store && typeof this.store.prune === 'function') try { this.store.prune(at - STORE_KEEP_MS); } catch { /* pruned next read */ }
  }

  /** The starts of the rising markets whose window just opened (kanban #4595), apart from the price reading (kanban #5112). */
  async readStarts() {
    const at = this.now();
    if (this.runSource) {
      for (const r of this.opening()) {
        const id = toHex(r.roundId);
        if (r.source.rule !== MARKET_RULE.RISES || this.#start(id) !== undefined) continue;
        // kanban #4595 (gap in #2461 for a market's own source): opening() lists a round for its whole window, and the first value read
        // was kept as its start - a seat restarted over the opening (or whose read failed then, or that learned of the round late) took
        // a value read minutes in and signed the other side, so honest seats split and two colluding seats picked the outcome or VOID.
        // The start is kept only when read within READ_GAP_MS of the window's opening; a seat that missed it keeps none and signs nothing
        const opens = r.window && r.window.startMs !== undefined && r.window.startMs !== null ? BigInt(r.window.startMs) : null;
        if (opens === null || BigInt(at) < opens || BigInt(at) - opens > BigInt(READ_GAP_MS)) continue;
        let got;
        try { got = await this.runSource({ ...r.source, rule: MARKET_RULE.VALUE }, { outcomes: r.outcomes }, r.listed); }
        catch (e) { got = { ok: false, why: e && e.message ? e.message : String(e) }; }
        if (got && got.ok) {
          this.startFailures.delete(id);
          this.starts.set(id, got.out);
          if (this.store) try { this.store.keepStart(id, got.out, this.now()); } catch { /* memory only */ }
        } else {
          this.startFailures.set(id, got && got.why ? got.why : 'no answer');
        }
      }
    }
  }

  /** This seat's word on a market with its own source: as wordFor, the outcome from the source. A read that fails is tried again on the next pass. */
  async wordForSource(r) {
    const id = toHex(r.roundId);
    { const k = this.#kept(id); if (k !== undefined) return k; }
    const endMs = r.window && r.window.endMs;
    const settled = endMs !== undefined && endMs !== null && BigInt(this.now()) >= BigInt(endMs) + BigInt(SETTLE_MS);
    const drawn = this.attestorsFor(r.roundId);
    if (!drawn) { if (settled) this.#noteUnsigned(id, this.#drawReason(r.roundId), endMs); return null; }
    if (!this.selfKey) { if (settled) this.#noteUnsigned(id, 'key not ready: missing node key', endMs); return null; }
    if (!drawn.includes(this.selfKey)) { this.unsigned.delete(id); return null; }
    if (!settled) return null;
    if (r.source.rule === MARKET_RULE.RISES && this.#start(id) === undefined) {
      this.#noteUnsigned(id, this.#describeMissingStart(id, r.window), endMs);
      return null;
    }
    let got;
    try { got = await this.runSource(r.source, { outcomes: r.outcomes, start: this.#start(id) }, r.listed); }
    catch (e) { got = { ok: false, why: e && e.message ? e.message : String(e) }; }
    if (!got || !got.ok) {
      this.#noteUnsigned(id, `source read failed: ${got && got.why ? got.why : 'no answer'}`, endMs);
      return null;
    }
    const outcome = outcomeIndex(got.out, r.outcomes);
    // kanban #4734: an answer naming no outcome is noted, so pass() runs this source again only after NO_OUTCOME_RETRY_MS - a hostile
    // market's source is not rerun on every pass for the whole due time (a failed read is still tried on the next pass)
    if (outcome === null) {
      this.unanswered.set(id, this.now());
      this.#noteUnsigned(id, 'source answered no matching outcome', endMs);
      return null;
    }
    const body = { roundId: r.roundId, outcome, observedAtMs: r.window.endMs };
    const signature = this.#signWord(id, body, endMs);
    if (!signature) return null;
    return this.#keep(id, { body, key: this.selfKey, signature });
  }

  /** The earliest time a reading is still needed at (kanban #2186): KEEP_MS ago, or a minute before the start of a round still due. */
  keepFrom(at) {
    let from = BigInt(at - KEEP_MS);
    let due = [];
    try { due = this.due() || []; } catch { due = []; }
    for (const r of due) {
      const start = r && r.window && typeof r.window.startMs === 'bigint' ? r.window.startMs - UP_DOWN_AVERAGE_MS : null;
      if (start !== null && start < from) from = start;
    }
    return from;
  }

  /** This seat's word on a round: signed once, once its window has ended; null when it is not drawn or cannot read the outcome. */
  wordFor(roundId, window) {
    const id = toHex(roundId);
    { const k = this.#kept(id); if (k !== undefined) return k; }
    const endMs = window && window.endMs;
    const settled = endMs !== undefined && endMs !== null && BigInt(this.now()) >= BigInt(endMs) + BigInt(SETTLE_MS);
    const drawn = this.attestorsFor(roundId);
    if (!drawn) { if (settled) this.#noteUnsigned(id, this.#drawReason(roundId), endMs); return null; }
    if (!this.selfKey) { if (settled) this.#noteUnsigned(id, 'key not ready: missing node key', endMs); return null; }
    if (!drawn.includes(this.selfKey)) { this.unsigned.delete(id); return null; }
    if (!settled) return null;
    // kanban #2461: only a window this seat read is signed - never its end price from a reading before a downtime
    // kanban #5958: the feed's readings of a hole taken first; and a window not read is asked again on the next pass (not kept as no
    // word): after a held thread the timers run before the reader thread's readings are taken off its channel
    this.#fill();
    const gap = windowReadGap(this.samples, window);
    if (gap) { this.#noteUnsigned(id, this.#describeWindowGap(gap), endMs); return null; }
    const out = upDownOutcome(this.samples, window);
    if (!out.ok) { this.words.set(id, null); this.#noteUnsigned(id, `outcome rule failed: ${out.why}`, endMs); return null; }
    const body = { roundId, outcome: out.outcome, observedAtMs: window.endMs };
    const signature = this.#signWord(id, body, endMs);
    if (!signature) return null;
    return this.#keep(id, { body, key: this.selfKey, signature, priceToBeat: out.priceToBeat, endPrice: out.endPrice, label: out.label });
  }

  /** GET /attestation-word's answer for a round, or null. */
  served(roundId) { const w = this.#kept(toHex(roundId)); return w ? wordToJson(w) : null; }

  /** One pass: every due round's word made, the others' asked for, and an attestation of 5 held. */
  async pass() {
    const done = [];
    const dueNow = this.due();
    // kanban #4734: walked in line, one market whose source stalls (a socket held 30 s, three reads, every due round of it) held back
    // every other round's word, combine and hand-on of the pass. Source rounds now run beside the plain ones (at most SOURCES_AT_ONCE,
    // one in flight per round, carried over to the next pass when still running), and the pass waits for them at most SOURCE_PASS_MS
    const sourcing = [];
    for (const r of dueNow) {
      if (!r.source || this.sourcing.size >= SOURCES_AT_ONCE) continue;
      const id = toHex(r.roundId);
      if (this.sourcing.has(id) || this.held.has(id)) continue;
      if (this.unanswered.has(id) && this.now() - this.unanswered.get(id) < NO_OUTCOME_RETRY_MS) continue;
      const p = this.#round(r, done).catch(() => { /* asked again next pass */ }).finally(() => this.sourcing.delete(id));
      this.sourcing.set(id, p); sourcing.push(p);
    }
    for (const r of dueNow) if (!r.source) await this.#round(r, done);
    if (sourcing.length) {
      let t;
      await Promise.race([Promise.all(sourcing), new Promise((res) => { t = setTimeout(res, SOURCE_PASS_MS); if (t.unref) t.unref(); })]);
      clearTimeout(t);
    }
    // a round still due keeps its word in memory (kanban #1376); the store keeps every one
    const due = new Set(dueNow.map((r) => toHex(r.roundId)));
    this.#flushSilent(due);
    for (const id of [...this.words.keys()].filter((k) => !due.has(k)).slice(0, Math.max(0, this.words.size - 512))) this.words.delete(id);
    for (const id of [...this.delivering.keys()].slice(0, Math.max(0, this.delivering.size - 512))) this.delivering.delete(id);
    for (const id of [...this.unanswered.keys()]) if (!due.has(id)) this.unanswered.delete(id);
    // kanban #4561: `held` and `starts` grew by a round each for the seat's whole life - a round not due is kept for at most
    // MEMORY_ROUNDS (a start still needed is read back from the store by #start)
    for (const id of [...this.held].filter((k) => !due.has(k)).slice(0, Math.max(0, this.held.size - MEMORY_ROUNDS))) this.held.delete(id);
    for (const id of [...this.starts.keys()].filter((k) => !due.has(k)).slice(0, Math.max(0, this.starts.size - MEMORY_ROUNDS))) this.starts.delete(id);
    for (const id of [...this.silent.keys()].filter((k) => !due.has(k)).slice(0, Math.max(0, this.silent.size - MEMORY_ROUNDS))) this.silent.delete(id);
    if (this.startFailures.size > MEMORY_ROUNDS) for (const id of [...this.startFailures.keys()].slice(0, this.startFailures.size - MEMORY_ROUNDS)) this.startFailures.delete(id);
    return done;
  }

  /** One due round of a pass: this seat's word made, the others' asked for, and an attestation of 5 held (pushed to `done`). */
  async #round(r, done) {
    {
      const id = toHex(r.roundId);
      if (this.held.has(id)) return;
      // COMBINED, STILL DELIVERING (kanban #1989): the attestation was held here, but a settlement or drawn seat did not take the one
      // push (restarting, past the 8 s, 404/409 at that moment) - and no seat pulls outcomes, so it would stay OPEN and turn VOID at the
      // deadline while the others are FINAL. Handed again on every pass while the round is due, to the seats that have not taken it
      if (this.delivering.has(id)) {
        try { const got = await this.hold(this.delivering.get(id), r.roundId); if (got === true || (got && got.delivered)) { this.delivering.delete(id); this.held.add(id); } } catch { /* asked again next pass */ }
        return;
      }
      const mine = r.source ? await this.wordForSource(r) : this.wordFor(r.roundId, r.window);
      if (!mine) return;
      const drawn = this.attestorsFor(r.roundId) || [];
      const theirs = await Promise.all((this.peersFor(r.roundId) || []).map(async (base) => {
        try {
          const res = await this.fetcher(`${String(base).replace(/(?<!\/)\/+$/, '')}/attestation-word?round=${id}`, { signal: AbortSignal.timeout(ASK_MS) });
          // kanban #2458: a word is under 1 kB - an answer past WORD_ANSWER_MAX counts as no word, like a 404
          return res.status === 200 ? wordFromJson(await jsonUpTo(res, WORD_ANSWER_MAX)) : null;
        } catch { return null; }
      }));
      // each word checked with the drawn attestors' scheme (BIP-340, kanban #1487): a junk signature counts for nothing and never replaces a good one
      const got = combine([mine, ...theirs], { attestors: drawn, threshold: this.threshold, verify: this.verify });
      if (!got) return;
      try {
        const h = await this.hold(got.bytes, r.roundId);
        if (h === true || (h && h.held)) {
          if (h === true || h.delivered) this.held.add(id); else this.delivering.set(id, got.bytes);
          done.push({ round: id, signers: got.signers, outcome: got.body.outcome });
        }
      } catch { /* asked again next pass */ }
    }
  }
}

/**
 * THE DRAWN ATTESTOR'S TWO TIMERS (kanban #5112). The price read ran in the pass's 10 s tick and was skipped while a pass still ran
 * (#4734: one pass at a time). Live 2026-12-18 under load the passes ran past 30 s: a seat kept 156-256 readings an hour of 360, with
 * up to 47 gaps over READ_GAP_MS an hour, windowRead() failed, fewer than 5 of the 7 drawn seats signed and Up or Down rounds went
 * VOID. The read now has its own timer: one read every `everyMs` whatever the pass does (one read in flight at a time), and the pass
 * its own (one pass in flight at a time). The rule of #2461 (a window is signed only when it was read) is unchanged.
 * Answers stop(), which clears both.
 */
export function drawnTimers(attestor, { everyMs = 10000, log = () => {}, setTimer = setInterval, clearTimer = clearInterval } = {}) {
  let reading = false, passing = false, starting = false;
  // kanban #5112 (second fix): an attestor with readSample() takes its price reading on this timer alone (each read given up after
  // READ_DEADLINE_MS, its feed's reading taken instead) and the rising markets' starts on a third timer, so a source run of 30 s or more
  // never holds the reading. A failed reading is logged once when the failures start and once when a reading is taken again.
  const split = typeof attestor.readSample === 'function' && typeof attestor.readStarts === 'function';
  let failing = 0;
  const r = setTimer(async () => {
    if (reading) return;
    reading = true;
    try {
      if (!split) { await attestor.read(); return; }
      const got = await attestor.readSample();
      if (got && got.ok && got.from === 'read') {
        if (failing) log(`[attest] read: the venue answered again after ${failing} failed read(s)`);
        failing = 0;
      } else {
        if (!failing) log(`[attest] read: ${got && got.why ? got.why : 'no reading'}; ${got && got.ok ? 'this seat\'s own feed reading taken instead' : 'no fresh feed reading either'} (said once until it answers again)`);
        failing++;
      }
    } catch (e) { log(`[attest] read: ${e && e.message}`); } finally { reading = false; }
  }, everyMs);
  const st = split ? setTimer(async () => {
    if (starting) return;
    starting = true;
    try { await attestor.readStarts(); } catch (e) { log(`[attest] starts: ${e && e.message}`); } finally { starting = false; }
  }, everyMs) : null;
  const p = setTimer(async () => {
    if (passing) return;
    passing = true;
    try { for (const d of await attestor.pass()) log(`[attest] ${d.round.slice(0, 16)}: outcome ${d.outcome} attested by ${d.signers} of 7 drawn seats, held and handed on`); }
    catch (e) { log(`[attest] pass: ${e && e.message}`); } finally { passing = false; }
  }, everyMs);
  for (const t of [r, p, st]) if (t && t.unref) t.unref();
  return { stop: () => { clearTimer(r); clearTimer(p); if (st) clearTimer(st); } };
}
