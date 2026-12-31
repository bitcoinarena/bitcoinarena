// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE AS AN AUDITOR OF ROUNDS IT IS NOT SEATED IN (spec §13A.1, kanban #725, protocol 22). For every paid round of protocol 22 whose
// window is open, a node advertising `audit` runs the round's lottery with its own key (a VRF: nobody else can tell it was drawn); drawn,
// it replays every entry's run and then
//
//   AGREES   every replay gives the run its committee signed: an AUDIT (round, results hash, its key, the time, its VRF proof), signed with
//            its node key and posted to the round's seats - at least AUDIT_LEAD_MS before the window closes, or not at all;
//   OBJECTS  one replay gives another run: the objection of §13A for that entry, to every seat (the seats replay it themselves); no AUDIT.
//
// Not drawn, too late, or a run it cannot replay: nothing is sent. It never signs an AUDIT it has not replayed - an AUDIT over a result a
// valid objection later contradicts slashes its signer (§13A.1).
//
// Everything that touches the network, the census or the replay worker is injected, as drawn-attestor.js does.
import { auditAlpha, isAuditor, auditResultsHash, encodeAudit, auditId, AUDIT_LEAD_MS, auditTickHash } from '../../arena-protocol/src/auditor.js';
import { createHash } from 'node:crypto';
import { toHex } from '../../arena-protocol/src/hash.js';
import { auditsBlindOn } from './test-dissent.js';
import { resultOfAnother } from './verdict.js';
import { OBJECTION_POST_WAIT_MS, goesOnFrom } from './objection-check.js';
import { decodeTranscript } from '../../arena-protocol/src/transcript.js';
import { FINAL_TOLERANCE_MS } from '../../arena-protocol/src/window.js';
import { BODY_MOST } from './body-read.js';
import { answersUpTo, textHead, jsonShapeCheck, ownTurn, PEER_WAIT_MS } from './peer-read.js';
import { auditRunMaxBytes, auditRunMaxStructural, AUDIT_RUN_MAX_ENTRIES, AUDIT_RUN_MAX_RECORD_HEX, entryReadBytes, canonicalMaxBytes, receiptsMaxBytes, replayTranscriptMaxBytes, BUNDLE_MIN_RATE } from '../../arena-protocol/src/audit-answers.js';

/** THE OBJECTIONS OF ALL ROUNDS SHARE ONE LINE (kanban #7788). At most OBJECTIONS_LEAVING bodies leave it at a time, over all rounds, so each arrives
 *  whole; a body that was read to its end leaves its place while its post waits on for the answer. One that is not taken keeps it no longer than
 *  OBJECTION_SLACK_MS plus what it moved at OBJECTION_MIN_RATE bytes a second, or at a quarter of the rate the last bodies had, if that is more. */
export const OBJECTIONS_LEAVING = 4, OBJECTION_SLACK_MS = 3000, OBJECTION_MIN_RATE = 32768;
/** The bundles in memory: together at most OBJECTIONS_HELD_BYTES, OBJECTIONS_BUILDING built at a time, each with BODY_MOST free for it. A seat's door takes no
 *  larger body, so a larger bundle is not sent. A round past that waits with nothing in memory. */
export const OBJECTIONS_HELD_BYTES = 128 * 1024 * 1024, OBJECTIONS_BUILDING = 4;
/** A seat that gave no verdict is sent to again after the first wait, doubled each time up to the second, as long as the window is open. */
export const OBJECTION_AGAIN_MS = 5000, OBJECTION_AGAIN_MOST_MS = 60000;
/** The last wait is shortened once, so that the body is there OBJECTION_LAST_MS before the end. */
export const OBJECTION_LAST_MS = 5000;
/** The posts one seat has under way or waiting for its answer: the node's fetch allows 8 requests a seat, and its other reads go there too. */
export const OBJECTIONS_ASKING = 4;
/** A seat that gave no list or bundle while the others did is LATE for this long (kanban #7818): its answer is still asked for beside theirs, but
 *  once LATE_GRACE_MS are over it is waited for only where theirs do not decide the round. */
export const LATE_MS = 600000, LATE_GRACE_MS = 1000, LATE_BEHIND_MS = 2000;
/** An AUDIT's post waits this long for a seat's answer. THE LINE HOLDS ROUNDS (kanban #7818): at most AUDITS_SENDING rounds are being sent at once, the
 *  round that closes first before the others, and an AUDIT is signed when its round's turn comes, since a seat takes one signed at most 5 s before it
 *  arrives. A turn ends once more than half of the seats took it, every seat answered, or after AUDIT_TURN_MS. */
export const AUDIT_POST_WAIT_MS = 8000, AUDITS_SENDING = 2, AUDIT_TURN_MS = 5000, AUDIT_NEAR_MS = 60000;
/** A seat that gave no verdict is asked again with the same bytes after these waits, only while they were signed less than AUDIT_SAME_MS ago. Then it is
 *  left: it takes the AUDIT from the relays. While fewer than a majority took one, a fresh one goes to the others (not to a seat that answered 400 or 403 to two of them, or another verdict but 409 to one), AUDIT_AGAIN_MS later, doubled each
 *  time up to OBJECTION_AGAIN_MOST_MS. */
export const AUDIT_RETRY_AFTER_MS = [1000, 1500], AUDIT_SAME_MS = 4000, AUDIT_AGAIN_MS = 1000, AUDIT_READ_AGAIN_MS = 30_000;
/** An answer that judges the objection. Not: the seat is busy or cannot say yet (408, 425, 429, 5xx), or does not hold the round or entry yet (404). */
const isVerdict = (status) => status < 500 && ![404, 408, 425, 429].includes(status);

/** A waiting line: `turn(x, signal)` is true at x's turn, false when `signal` ended first. Of those that `fits` the first by `order` goes next; `begin`
 *  takes its place before the next is looked at, and whoever gives one back calls `next()`. */
export function waitingLine({ fits, order, begin }) {
  const waiting = new Map();   // x -> its go(turn)
  const next = () => {
    for (;;) {
      let first = null;
      for (const x of waiting.keys()) if (fits(x) && (!first || order(x, first) < 0)) first = x;
      if (!first) return;
      begin(first); waiting.get(first)(true);
    }
  };
  const turn = (x, signal) => new Promise((resolve) => {
    const go = (mine) => { waiting.delete(x); signal.removeEventListener('abort', ended); resolve(mine); };
    const ended = () => go(false);
    if (signal.aborted) return resolve(false);
    signal.addEventListener('abort', ended, { once: true });
    waiting.set(x, go);
    next();
  });
  return { turn, next, waiting };
}

/** Resolves after `ms`, or at once when `signal` ends. */
const pause = (ms, signal) => new Promise((resolve) => {
  const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, ms);
  if (signal.aborted) done(); else signal.addEventListener('abort', done, { once: true });
});

/** `bytes` as a request body that tells how far it was read: `moved(n)` bytes so far, `out()` once the connection took the last of them. */
const toldBody = (bytes, moved, out) => {
  let at = 0;
  return new ReadableStream({
    pull(c) {
      if (at >= bytes.length) { bytes = null; c.close(); return out(); }
      const part = bytes.slice(at, at + 16384);   // a copy: a part still queued does not keep the whole bundle
      at += part.length; c.enqueue(part); moved(at);
    },
    cancel() { bytes = null; },
  }, { highWaterMark: 0 });
};

export class RoundAuditor {
  /**
   * `selfKey` this node's key (32 bytes); `prove(alpha)` its VRF proof (81 bytes) and `outputOf(pi)` the proof's output (beta);
   * `sign(digest)` its BIP-340 signature; `due()` the rounds whose window is open, [{ roundId (bytes), closeMs }];
   * `eligibleFor(roundId)` { eligible: Map(keyHex -> weight), total } or null; `entriesFor(roundId)` [{ entryId (bytes), runId (bytes) }],
   * the run each entry's committee signed, or null while that is not decided for every entry; `replay(roundId, entryId)` the run id (bytes) this node
   * replays that entry to, or null; `object(roundId, entryId, { signal, closeMs })` posts the objection to every seat until each judged it or
   * the window closed, true if a seat took it; the signal ends it, and it throws then unless one took it; `post(bytes, signature,
   * roundId)` hands the AUDIT to the round's seats, the number that took it.
   */
  // `tickOf(roundId, beta)`: the AUDIT's tick from the round's protocol on (kanban #1383), else null; `stateAt(roundId, entryId)`: the state (32 bytes)
  // this node's replay gave at that tick, or null
  constructor({ selfKey, prove, outputOf, sign, due, eligibleFor, entriesFor, replay, object, post, tickOf = () => null, stateAt = () => null, now = () => Date.now(), log = () => {} }) {
    Object.assign(this, { selfKey, prove, outputOf, sign, due, eligibleFor, entriesFor, replay, object, post, tickOf, stateAt, now, log });
    this.draws = new Map();   // round hex -> { drawn, pi }
    this.posting = new Map(); // round hex -> its objection's run, beside the pass
    this.stopping = new AbortController();
    this.done = new Map();    // round hex -> 'not drawn' | 'audited' | 'objected' | 'late' | 'could not replay'
  }

  /** Whether this node audits a round, and its proof: drawn once per round, from its own key and the round id only. */
  drawOf(roundId) {
    const id = toHex(roundId);
    if (this.draws.has(id)) return this.draws.get(id);
    const set = this.eligibleFor(roundId);
    const weight = set && set.eligible.get(toHex(this.selfKey));
    let out = { drawn: false, pi: null };
    if (weight) {
      const pi = this.prove(auditAlpha(roundId));
      out = { drawn: isAuditor({ beta: this.outputOf(pi), weight, total: set.total }), pi };
    }
    this.draws.set(id, out);
    return out;
  }

  /** A round's objection on its own run: no pass waits for its posts, and the round is not taken again while it runs. `said.taken` is null until it ended. */
  async #objectBeside(roundId, id, entryId, said, closeMs) {
    const { signal } = this.stopping;
    let took = false;
    try { took = await this.object(roundId, entryId, { signal, closeMs }); } catch (e) {
      if (signal.aborted) return;   // the seat closes: not said to be refused, a start audits the round again
      this.log(`[audit] ${id.slice(0, 16)}: objection: ${e && e.message}`);
    }
    this.done.set(id, 'objected');
    said.taken = took;
    this.log(`[audit] ${id.slice(0, 16)}: entry ${toHex(entryId).slice(0, 16)} replays to another run - objection ${took ? 'taken' : 'NOT taken'}`);
  }

  /** A round's AUDIT on its own run (kanban #7818): no replay waits for its lists or its posts. Where `entries` were decided before every seat
   *  answered, it is signed only once the full read gave the same; else the round is left for the next pass. */
  async #auditBeside(r, id, draw, entries, tickHash, did) {
    const { signal } = this.stopping;
    if (entries.whole) {
      const same = await unlessAborted(entries.whole, signal);
      if (signal.aborted) return;
      if (!same) { this.log(`[audit] ${id.slice(0, 16)}: the full read of the lists gives another round: no AUDIT, taken again`); return; }
      if (this.now() > r.closeMs - AUDIT_LEAD_MS) { this.done.set(id, 'late'); return; }
    }
    const resultsHash = auditResultsHash(entries.map((e) => ({ entryId: e.entryId, resultDigest: e.runId })));
    const signed = () => {
      const audit = { roundId: r.roundId, resultsHash, nodePubkey: this.selfKey, atMs: BigInt(this.now()), vrfProof: draw.pi, ...(tickHash ? { tickHash } : {}) };
      return { bytes: encodeAudit(audit), signature: this.sign(auditId(audit)) };
    };
    const said = { round: id, audited: entries.length, seats: null };
    did.push(said);
    let n = 0, changed = false;
    // whether the lists still give what was signed (kanban #7818). No answer, or none decided, says nothing against it: the sending goes on
    const again = async () => {
      let now = null;
      try { now = await this.entriesFor(r.roundId); } catch (e) { this.log(`[audit] ${id.slice(0, 16)}: ${e && e.message}`); }
      if (!now) return true;
      changed = toHex(auditResultsHash(now.map((e) => ({ entryId: e.entryId, resultDigest: e.runId })))) !== toHex(resultsHash) || (!!now.whole && !await now.whole);
      return !changed;
    };
    try { n = await this.post(signed, r.roundId, { signal, untilMs: Number(r.closeMs) - AUDIT_LEAD_MS, again }); } catch (e) { this.log(`[audit] ${id.slice(0, 16)}: AUDIT: ${e && e.message}`); }
    if (signal.aborted) return;   // the seat closes: a start audits the round again
    said.seats = n;
    if (changed) { this.log(`[audit] ${id.slice(0, 16)}: the lists give another round than was signed - AUDIT taken by ${n} seat(s), the round is audited anew`); return; }
    this.done.set(id, 'audited');
    this.log(`[audit] ${id.slice(0, 16)}: ${said.audited} entr${said.audited === 1 ? 'y' : 'ies'} replayed, all as signed - AUDIT taken by ${n} seat(s)`);
  }

  /** Resolves when every objection under way has ended. */
  async settled() { while (this.posting.size) await Promise.allSettled([...this.posting.values()]); }

  /** The seat closes: the posts under way are ended, those waiting are not begun. */
  stop() { this.stopping.abort(new DOMException('the seat closes', 'AbortError')); return this.settled(); }

  /** One pass over the rounds due: each audited once, or objected to, or left. */
  // NO ROUND HOLDS THE OTHERS UP (kanban #4745): the pass used to replay the due rounds one after another, in database order, every entry
  // of one round before the next round's first. One game's slow-but-legal core (a replay just under the sandbox's CALL_MS, times its
  // entries) then held every later round of OTHER games until they were 'late' for good - no AUDIT. Now the rounds are taken soonest close
  // first, and their entries are replayed in turns: one entry of each open round per turn, so a round waits at most one replay of each
  // other round per entry of its own; and a round is left (late) as soon as its own clock passes close - AUDIT_LEAD_MS, before any further
  // replay of it is started.
  async pass() {
    const did = [], jobs = [], posts = [];
    const due = [...(this.due() || [])].sort((a, b) => Number(a.closeMs) - Number(b.closeMs));
    for (const r of due) {
      if (this.stopping.signal.aborted) return did;   // the seat closes: nothing more is begun
      const id = toHex(r.roundId);
      if (this.done.has(id) || this.posting.has(id) || jobs.some((j) => j.id === id)) continue;
      if (this.now() > r.closeMs - AUDIT_LEAD_MS) { this.done.set(id, 'late'); continue; }
      const draw = this.drawOf(r.roundId);
      if (!draw.drawn) { this.done.set(id, 'not drawn'); continue; }
      let entries = null;
      try { entries = await this.entriesFor(r.roundId); } catch (e) { this.log(`[audit] ${id.slice(0, 16)}: ${e && e.message}`); }   // this round at the next pass, the others go on
      if (!entries || !entries.length) continue;   // not all signed yet: the next pass
      // THE REPLAYED TICK (§13A.1 RULED 2026-11-09, kanban #1383): each replay also hands its state at t, from the auditor's own VRF output
      let t = null; try { t = this.tickOf(r.roundId, this.outputOf(draw.pi)); } catch { t = null; }
      jobs.push({ r, id, draw, entries, t, next: 0, differs: null, missing: false });
    }
    let open = jobs;
    while (open.length) {
      for (const j of open) {
        if (this.stopping.signal.aborted) return did;
        if (this.now() > j.r.closeMs - AUDIT_LEAD_MS) { this.done.set(j.id, 'late'); j.over = true; continue; }
        const e = j.entries[j.next++];
        let got = null;
        try { got = await this.replay(j.r.roundId, e.entryId, j.t === null ? [] : [j.t]); } catch { got = null; }
        if (!got) j.missing = true;
        else if (toHex(got) !== toHex(e.runId) && !auditsBlindOn(e.entryId)) j.differs = e;   // the test fault (test-dissent.js `blind`, kanban #3901)
        if (j.missing || j.differs || j.next >= j.entries.length) { j.over = true; await this.finish(j, did, posts); }
      }
      open = open.filter((j) => !j.over);
    }
    // the posts go on beside the next pass; this one waits for them no longer than one answer may take
    if (posts.length) {
      const over = new AbortController();
      await Promise.race([Promise.all(posts), pause(AUDIT_POST_WAIT_MS, AbortSignal.any([over.signal, this.stopping.signal]))]);
      over.abort();
    }
    for (const m of [this.draws, this.done]) for (const k of [...m.keys()].slice(0, Math.max(0, m.size - 2048))) m.delete(k);
    return did;
  }

  /** A round whose replays are over (kanban #4745: split out of pass): the objection, the AUDIT, or nothing. */
  async finish({ r, id, draw, entries, t, differs, missing }, did, posts) {
    if (differs) {
      const said = { round: id, objected: toHex(differs.entryId), taken: null };
      did.push(said);
      this.posting.set(id, this.#objectBeside(r.roundId, id, differs.entryId, said, Number(r.closeMs)).finally(() => this.posting.delete(id)));
      return;
    }
    if (missing) { if (this.now() > r.closeMs - 2 * AUDIT_LEAD_MS) this.done.set(id, 'could not replay'); return; }
    if (this.now() > r.closeMs - AUDIT_LEAD_MS) { this.done.set(id, 'late'); return; }
    let tickHash = null;
    if (t !== null) {
      const states = entries.map((e) => ({ entryId: e.entryId, stateHash: this.stateAt(r.roundId, e.entryId) }));
      if (states.some((x) => !x.stateHash)) { if (this.now() > r.closeMs - 2 * AUDIT_LEAD_MS) this.done.set(id, 'could not replay'); return; }
      tickHash = auditTickHash({ t, entries: states });
    }
    const run = this.#auditBeside(r, id, draw, entries, tickHash, did).finally(() => this.posting.delete(id));
    this.posting.set(id, run); posts.push(run);
  }
}

/** `promise`'s value, or false once `signal` ends; nothing stays listening. */
const unlessAborted = (promise, signal) => new Promise((resolve) => {
  const done = (v) => { signal.removeEventListener('abort', ended); resolve(v); };
  const ended = () => done(false);
  if (signal.aborted) return resolve(false);
  signal.addEventListener('abort', ended, { once: true });
  promise.then(done, ended);
});

// a seat answer read up to `ceiling` bytes, its deadline PEER_WAIT_MS plus the ceiling at BUNDLE_MIN_RATE; a signal in `init` replaces it.
// With `firstByteMs` the read is also left as soon as it falls behind that plus the bytes received at BUNDLE_MIN_RATE (peer-read.js), and a
// signal in `init` can only end it sooner
const fetchUpTo = (fetchFn, ceiling, firstByteMs, shape) => (url, init) => {
  const totalMs = PEER_WAIT_MS + Math.ceil((ceiling * 1000) / BUNDLE_MIN_RATE);
  if (firstByteMs) return answersUpTo(fetchFn, ceiling, { firstByteMs, bytesPerSec: BUNDLE_MIN_RATE, totalMs }, shape)(url, init);
  return answersUpTo(fetchFn, ceiling, undefined, shape)(url, { signal: AbortSignal.timeout(totalMs), ...init });
};

// WHAT AN ANSWER TO /audit-run IS WHERE ITS READERS LOOK (kanban #7530): rows whose id and entry are strings and whose results, reruns and
// finals are lists of strings, or left out. A further field is read by none of them, and is not looked at. No id or
// entry is longer than one can be: each is decoded in one piece. How many rows there are is no reason to refuse one (kanban #5871): an honest seat
// lists every entry it holds, and a stranger can give it thousands without a lock
const isText = (s) => typeof s === 'string';
const isTextList = (a) => a === undefined || (Array.isArray(a) && a.every(isText));
const isAuditRow = (x) => isText(x?.id) && x.id.length <= 64 && isText(x.entry) && x.entry.length <= 2 * entryReadBytes() && isTextList(x.results) && isTextList(x.reruns) && isTextList(x.finals);
const notAuditRun = (answer) => (Array.isArray(answer?.entries) && answer.entries.every(isAuditRow) ? null : 'its answer is not a list of rows of strings');
/** What one seat's list gives a row: its first `most` records, none longer than a record is. */
export const recordsIn = (list, most) => list.slice(0, most).filter((s) => s.length <= AUDIT_RUN_MAX_RECORD_HEX);

/** THE READER OF A SEAT'S GET /audit-run (kanban #5525, #5870, #5872): `fetchFn` with its answers read up to the largest /audit-run an honest
 *  seat sends for a round of `committeeSize` signers (audit-answers.js auditRunMaxBytes), and no further. Past it, at a shape
 *  jsonShapeCheck refuses (kanban #7530, auditRunMaxStructural) and at rows notAuditRun names, the read throws ANSWER_TOO_LARGE and the
 *  seat counts as no answer.
 *  Both auditors and the arbiter's settledRunOf (server.js) read through it; the auditors also name `firstByteMs`, how long they wait on
 *  a seat that sends nothing. `reading` (slash-turn.js smallRead) counts the bytes and the `[ { , :` of one reading's answers together, before any is parsed, and ends the
 *  reading that passes its bound the same way. */
export const auditRunFetch = (fetchFn, committeeSize, firstByteMs, reading) => fetchUpTo(fetchFn, auditRunMaxBytes(committeeSize), firstByteMs,
  Object.assign(() => jsonShapeCheck(auditRunMaxStructural(committeeSize), reading?.took), { parsed: notAuditRun }));

/** How many of `n` seats can be dishonest: 2 of 7, and one seat at any size (kanban #4645). A lone entry of no more seats is left out, and an
 *  auditor stops reading only when the seats still sending are too few to matter. */
export const fewOf = (n) => Math.max(1, Math.floor((n - 1) / 3));

/** A long synchronous pass in short pieces: awaited between its steps, it lets the loop turn every 50 ms. However many passes run at once, one
 *  piece runs in a turn. */
export function breather() {
  let pieceAt = 0;
  return async () => {
    if (performance.now() - pieceAt < 50) return;
    await ownTurn();
    pieceAt = performance.now();
  };
}

/** THE SEATS OF ONE ROUND READ, FOR BOTH AUDITORS (kanban #5872: a seat may send for as long as it keeps the minimum rate): every seat is waited
 *  for `allowanceMs`; after that the reads still running are stopped once more than half of the round's seats have answered AND no more than can
 *  be dishonest are still sending. `read(seat, i, signal)` gives one answer, or null. A stopped seat is a silent one (`left`); a later read of the
 *  round in the same pass gets it as `skip`, does not ask it again and counts it as still sending. { answers (in the seats' order), left }.
 *  With `early` { isLate(seat), decides(answers) }: once only late seats are still sending and what the others answered decides the round, that is
 *  given at once, with `full`, the promise of { answers, left } of the read, which goes on (kanban #7818). The read also says which seats were
 *  `slow`: those whose answer came more than LATE_BEHIND_MS after more than half of the committee had answered. Measured against the other
 *  seats' answers, not the clock, so a slow line of the reading node names none. */
export async function readSeats(seats, committeeSize, allowanceMs, read, skip = new Set(), early = null) {
  const stop = new AbortController(), running = new Set(seats), left = new Set(skip);
  let heard = 0, waited = false, graceOver = false, judging = false, judged = 0, full = null, tell, behindTimer = null, behind = false;
  const slow = [];
  const sooner = new Promise((go) => { tell = go; });
  const sofar = seats.map(() => null);
  // THE LATE SEATS ALONE ARE STILL SENDING (kanban #7818): what the others answered is judged, and again with each further answer until it decides
  const enoughEarly = async () => {
    if (!early || judging) return;
    judging = true;
    try {
      while (graceOver && running.size && heard > judged && heard > Math.min(seats.length, committeeSize) / 2 && [...running].every(early.isLate)) {
        judged = heard;
        if (await early.decides([...sofar])) { tell({ answers: [...sofar], left: new Set([...left, ...running]), full }); break; }
      }
    } catch { /* the full read says why */ } finally { judging = false; }
  };
  const enough = () => {
    if (!waited || heard <= Math.min(seats.length, committeeSize) / 2 || running.size + skip.size > fewOf(committeeSize)) return;
    for (const seat of running) left.add(seat);
    stop.abort(new DOMException('the other seats answered', 'TimeoutError'));
  };
  const grace = early ? setTimeout(() => { graceOver = true; enoughEarly(); }, LATE_GRACE_MS) : null;
  const allowance = setTimeout(() => { waited = true; enough(); }, allowanceMs);
  full = Promise.all(seats.map(async (seat, i) => {
    const a = skip.has(seat) ? null : await read(seat, i, stop.signal);
    running.delete(seat);
    sofar[i] = a;
    if (a) heard++;
    if (a && behind) slow.push(seat);
    if (!behindTimer && heard > Math.min(seats.length, committeeSize) / 2) behindTimer = setTimeout(() => { behind = true; }, LATE_BEHIND_MS);
    enough(); enoughEarly();
    return a;
  })).then((answers) => ({ answers, left, slow })).finally(() => { clearTimeout(allowance); clearTimeout(grace); clearTimeout(behindTimer); });
  return Promise.race([full, sooner]);
}

// EVERY SEAT ANSWER READ UP TO THE LARGEST AN HONEST SEAT SENDS (kanban #5525, #4621's rule for this auditor): a seat streaming a padded
// /audit-run, /canonical or refusal was held whole. Whatever fetcher is handed in is capped here, per round, at the protocol's derived
// ceilings (audit-answers.js): /audit-run by the round's committee, the bundle's parts by its run length and committee. Each of those reads
// ends at PEER_WAIT_MS plus its ceiling at BUNDLE_MIN_RATE, so a dripping seat is left and an honest answer on a slow link is not. Past a
// ceiling the read throws and the seat counts as no answer; refusals are read for their reason only (textHead).
/**
 * WHAT A DRAWN AUDITOR READS AND SENDS, OVER THE ROUND'S SEATS (§13A.1, kanban #725): the network half of RoundAuditor, kept apart so the
 * draw and the rule stay testable with no daemon. The auditor is no seat of the round and holds none of its entries: it asks a seat
 * (GET /audit-run) for every entry and every signed result, counts the agreed run itself against the committee it drew (agreedRunsOf,
 * the same count a seat makes), and replays each entry from what any seat hands out - the canonical transcript, the receipts and the
 * inputs (tools/objection-bundle.mjs, as any objector builds them) - through the very check a seat runs on an objection at its door
 * (`check`, verify.js checkObjection): the replay under the round's own core and beacon, every receipt a committee member's. Agreeing,
 * that check refuses a bundle claiming the signed run ("the replay agrees"); differing, it names the run the replay gives, and the
 * objection then claims that run - the bundle every seat checks again on its own.
 *
 * `seatsFor(rid)` the addresses asked (base URLs), `votersFor(rid, urls)` the signer node key (hex) each of them is, or null (with none, every
 * address is a seat of its own), `committeeFor(rid)` its signer node keys, `contractOf(rid)` its contract, `check(rid, eid,
 * bundle, signedRunId, { entry, committee })` the seat's objection check, `secret` this node's key (it signs the bundle as the objector),
 * `decodeResult(bytes)` { result, runId } of one signed result.
 */
export function auditorNet({ seatsFor, votersFor = null, committeeFor, contractOf, check, secret, buildBundle, decodeEntry, entryIdOf, agreedRunsOf, decodeResult,
  fetcher: seatFetch = fetch, now = () => Date.now(), log = () => {} }) {
  const fetcher = answersUpTo(seatFetch);
  const overCeiling = (e) => e && e.code === 'ANSWER_TOO_LARGE';
  // with `signal` (one of several seats read side by side) a seat that sends nothing is left after AUDIT_RUN_FIRST_BYTE_MS, and the signal ends the read
  const bundleFetcherFor = (roundId, signal = null) => {
    const blockTicks = contractOf(roundId).blockTicks, committee = committeeFor(roundId).length;
    const ceilings = [['/canonical', canonicalMaxBytes(blockTicks)], ['/receipts', receiptsMaxBytes(blockTicks, committee)],
      ['/replay/transcript', replayTranscriptMaxBytes(blockTicks)]];
    return (url, init) => {
      const path = new URL(url).pathname, at = ceilings.find(([p]) => path.endsWith(p));
      if (!at) throw new Error(`the auditor reads no ${path} for a bundle`);
      const [, ceiling] = at;
      return signal ? fetchUpTo(seatFetch, ceiling, AUDIT_RUN_FIRST_BYTE_MS)(url, { ...init, signal }) : fetchUpTo(seatFetch, ceiling)(url, init);
    };
  };
  const lateSeats = new Map();   // address -> until when it is late, not renewed while it is
  const isLate = (seat) => (lateSeats.get(seat) || 0) > now();
  const noteLate = (seat) => {
    if (isLate(seat)) return;
    lateSeats.delete(seat); lateSeats.set(seat, now() + LATE_MS);
    if (lateSeats.size > 1024) lateSeats.delete(lateSeats.keys().next().value);
  };
  const kept = new Map();   // round hex -> { seat, entries: Map(entry hex -> { entry, runId, signed, replayed }) }
  const fromHexStr = (s) => Uint8Array.from(Buffer.from(String(s), 'hex'));
  const seatList = (rid) => { try { return [...new Set(seatsFor(rid) || [])].map((u) => String(u).replace(/(?<!\/)\/+$/, '')); } catch { return []; } };

  // EVERY ANSWERING SEAT, NOT THE FIRST (kanban #4645): one seat listed first (the same order for every drawn auditor) that stripped an entry's
  // signed results held the round as "not all agreed yet" until it was late, and one that left an entry out had the auditor audit a subset
  // every honest seat refuses. The auditor reads GET /audit-run at every seat.
  // THE SEATS' MAJORITY SAYS WHOSE ENTRY A RUN IS (kanban #6091, the owner side's rule; a seat is a signer node key, however many addresses it
  // answers at, and an address that is none has no vote): a signed result names the round and the player and no
  // entry, and an entry id is the hash of bytes anyone can write, so five committee signatures alone do not tie a run to an entry. A run
  // counts for an entry when more than half of the ROUND's seats name it there, and five of the committee signed it, over all answers. An
  // entry is left out when no more seats list it than can be dishonest (2 of 7) AND more than half of the round's seats answer without it.
  // Anything else is not decided: the pass waits, and no missing answer ever counts for or against a run or an entry. A made-up entry that
  // no majority names costs no signature check.
  // Bounded: at most AUDIT_RUN_MAX_ENTRIES entries a seat, and committee.length results per seat and entry.
  const AUDIT_RUN_FIRST_BYTE_MS = 8000;
  // how long one seat's bundle is read before the next seat is asked beside it
  const BUNDLE_ALONE_MS = 2 * AUDIT_RUN_FIRST_BYTE_MS;
  // A PASS HOLDS THE LOOP IN SHORT PIECES (kanban #6091): 4,096 rows a seat are read in one answer
  const breathe = breather();
  const said = new Set();
  const sayOnce = (roundId, reason, line) => {
    const k = `${toHex(roundId)} ${reason}`;
    if (said.has(k)) return;
    said.add(k);
    if (said.size > 1024) said.delete(said.values().next().value);
    log(`[audit] ${toHex(roundId).slice(0, 16)}: ${line}`);
  };
  async function readSeat(roundId, committee, seat, runFetch, signal) {
    let j;
    try {
      const r = await runFetch(`${seat}/audit-run?round=${toHex(roundId)}`, { signal });
      if (r.status !== 200) return null;
      j = await r.json();
    } catch (e) {
      if (overCeiling(e)) log(`[audit] ${toHex(roundId).slice(0, 16)}: ${seat} /audit-run: answer over the protocol's largest honest size (${e.message}) - no answer`);
      return null;
    }
    const rows = [];
    try {
      for (const x of (j && Array.isArray(j.entries) ? j.entries : []).slice(0, AUDIT_RUN_MAX_ENTRIES)) {
        await breathe();
        if (signal.aborted) return null;
        const entry = decodeEntry(fromHexStr(x.entry));
        if (toHex(entry.roundId) !== toHex(roundId)) throw new Error('an entry of another round');
        const results = recordsIn(x.results || [], committee.length)
          .filter((s) => !resultOfAnother(fromHexStr(s), roundId, entry.playerPubkey));
        rows.push({ entryId: entryIdOf(entry), entry, results });
      }
      if (new Set(rows.map((r) => toHex(r.entryId))).size !== rows.length) throw new Error('two rows share an entry id');
    } catch (e) { log(`[audit] ${toHex(roundId).slice(0, 16)}: ${seat} hands an entry that does not read: ${e.message}`); return null; }
    return { seat, rows };
  }

  // the round as `answers` give it, a seat with none silent: { runs, rows, leftOut, few, majority }, or { why, unheard } while not decided
  async function decide(roundId, contract, committee, seats, answers) {
    const silent = seats.filter((_, i) => !answers[i]);
    // ONE VOTE A SIGNER NODE KEY (kanban #6091): what another address hands is read, and counts for no seat
    const heard = seats.filter((_, i) => answers[i]);
    const keys = votersFor ? await votersFor(roundId, heard) : heard;
    const seatKeys = votersFor ? new Set(committee.map(toHex)) : null;
    const voterAt = new Map();
    for (const [i, url] of heard.entries()) {
      if (keys[i] && (!seatKeys || seatKeys.has(keys[i]))) voterAt.set(url, keys[i]);
      else sayOnce(roundId, `no vote ${url}`, `${url} answers and adds no vote: no signer node of the round announces it, and GET /identity there proves none that is still unheard`);
    }
    const unheard = silent.length ? ` - no answer from ${silent.join(', ')}` : '';
    const undecided = (why) => ({ why, unheard });
    const runNamedBy = (record) => { try { return toHex(decodeResult(fromHexStr(record)).runId); } catch { return null; } };
    const byEntry = new Map();   // entry hex -> { entryId, entry, seats: [] addresses listing it, voters: Set, records: Map(hex -> { run, voters }) }; the first readable entry bytes kept
    for (const a of answers) {
      if (!a) continue;
      const voter = voterAt.get(a.seat);
      for (const row of a.rows) {
        await breathe();
        const k = toHex(row.entryId);
        const u = byEntry.get(k) || { entryId: row.entryId, entry: row.entry, seats: [], voters: new Set(), records: new Map() };
        byEntry.set(k, u);
        u.seats.push(a.seat);
        if (voter) u.voters.add(voter);
        for (const x of row.results) {
          const record = u.records.get(x) || { run: runNamedBy(x), voters: new Set() };
          if (voter) record.voters.add(voter);
          u.records.set(x, record);
        }
      }
    }
    const majority = Math.floor(committee.length / 2) + 1, answered = new Set(voterAt.values()).size;
    const few = fewOf(committee.length);
    const rows = [], runs = [];   // each entry's agreed run, counted once
    let leftOut = 0;
    for (const [, u] of [...byEntry].sort(([a], [b]) => (a < b ? -1 : 1))) {
      await breathe();
      if (u.voters.size <= few && answered - u.voters.size >= majority) { leftOut++; continue; }
      const namers = new Map();   // run -> the seats naming it for this entry
      for (const { run, voters: by } of u.records.values()) if (run) namers.set(run, new Set([...(namers.get(run) || []), ...by]));
      const agreed = [];
      for (const [run, by] of namers) {
        if (by.size < majority) continue;
        const records = [...u.records].filter(([, r]) => r.run === run);
        const count = (list) => {
          const row = { entryId: u.entryId, entry: u.entry, results: list.map(([x]) => fromHexStr(x)), seats: u.seats };
          return { row, ...agreedRunsOf({ contract, committee, entries: [row] }) };
        };
        // the records a majority hands first: a minority's forged ones are then never checked
        let c = count(records.filter(([, r]) => r.voters.size >= majority));
        if (!c.ok) c = count(records);
        if (c.ok) agreed.push(c);
      }
      if (agreed.length !== 1) {
        // named: the answering seats that lack the entry, or the run most seats name for it
        const best = [...namers.values()].sort((a, b) => b.size - a.size)[0] || new Set();
        const lack = [...voterAt].filter(([, key]) => !best.has(key)).map(([url]) => url);
        return undecided(`entry ${toHex(u.entryId).slice(0, 16)} has no run that ${majority} of the round's seats name and the committee signed`
          + (lack.length ? ` - lacking it or its run: ${lack.join(', ')}` : ''));
      }
      rows.push(agreed[0].row); runs.push(agreed[0].runs[0]);
    }
    return rows.length ? { runs, rows, voterAt, leftOut, few, majority } : { ...undecided('no seat\'s answer gives an entry to audit'), leftOut, few, majority };
  }

  const readWhole = new Set();   // round hex: its full read gave another round than the early one, so no early decision for it again
  async function entriesFor(roundId) {
    const contract = contractOf(roundId), committee = committeeFor(roundId);
    if (!contract || !committee || !committee.length) return null;
    const seats = seatList(roundId), runFetch = auditRunFetch(seatFetch, committee.length, AUDIT_RUN_FIRST_BYTE_MS);
    const hex = toHex(roundId);
    let early = null;
    const read = await readSeats(seats, committee.length, AUDIT_RUN_FIRST_BYTE_MS, (seat, _i, signal) => readSeat(roundId, committee, seat, runFetch, signal),
      new Set(), readWhole.has(hex) ? null : { isLate, decides: async (some) => { const x = await decide(roundId, contract, committee, seats, some); if (x.runs) early = x; return !!x.runs; } });
    // late only beside a majority that answered (a seat unheard, or far behind the others): a slow line of this node's own makes no seat late
    const noteSeats = ({ answers, slow }) => {
      if (answers.filter(Boolean).length > committee.length / 2) seats.forEach((s, i) => { if (!answers[i]) noteLate(s); });
      slow.forEach(noteLate);
    };
    if (!read.full) noteSeats(read);
    const got = read.full ? early : await decide(roundId, contract, committee, seats, read.answers);
    const { runs, rows, voterAt, leftOut, few, majority } = got, behind = new Set();   // seats whose bundle did not count at one entry: asked last at all of them
    if (leftOut) sayOnce(roundId, 'left out', `${leftOut} entries left out: at most ${few} seats list each and ${majority} answer without it`);
    if (!runs) { sayOnce(roundId, `not decided${got.unheard ? ', seats unheard' : ''}`, `not decided: ${got.why}${got.unheard}`); return null; }
    const entries = new Map();
    for (const [i, run] of runs.entries()) {
      const signed = rows[i].results.map((b) => { try { return decodeResult(b); } catch { return null; } })
        .find((res) => res && toHex(res.runId) === toHex(run.runId));
      entries.set(toHex(run.entryId), { entry: rows[i].entry, runId: run.runId, signed: signed ? signed.result : null, replayed: null, seats: rows[i].seats, voterAt, behind, protocolVersion: contract.protocolVersion });
    }
    kept.set(toHex(roundId), { entries });
    if (kept.size > 256) kept.delete(kept.keys().next().value);
    // decided before every seat answered (kanban #7818): good to object, and to AUDIT only if the full read gives the same entries and runs
    if (read.full) {
      const named = (list) => list.map((x) => `${toHex(x.entryId)} ${toHex(x.runId)}`).join();
      runs.whole = read.full.then(async (whole) => {
        const { answers } = whole;
        noteSeats(whole);
        const all = await decide(roundId, contract, committee, seats, answers);
        if (all.runs && named(all.runs) === named(runs)) {
          // every seat that answered has its say now, the late ones too: a vote on another run than the signed one is theirs as well
          for (const [i, run] of all.runs.entries()) Object.assign(entries.get(toHex(run.entryId)), { seats: all.rows[i].seats, voterAt: all.voterAt });
          return true;
        }
        readWhole.add(hex);
        if (readWhole.size > 1024) readWhole.delete(readWhole.values().next().value);
        return false;
      }).catch((e) => { log(`[audit] ${hex.slice(0, 16)}: ${e && e.message}`); return false; });
      for (const k of entries.values()) k.whole = runs.whole;
    }
    return runs;
  }

  /** The parts of a bundle a seat hands out, as one hash: each part's length and bytes. */
  const digestOf = (b) => {
    const h = createHash('sha256');
    for (const x of [b.transcript, b.receipts, b.inputs]) { h.update(`${x ? x.length : -1}:`); if (x) h.update(x); }
    return h.digest('hex');
  };
  /** A SEAT'S BUNDLE IS USED ONLY AS CHECKED HERE (kanban #7788): the check of one entry's bundles for `bundleOf`. It throws for one that is not `fits`
   *  by its answer, and the next seat is asked, each different bundle checked once; an answer that is about this node or round and not about
   *  the bundle (`later`, `notReady`, step `names`) is the same for every seat's, so it is marked `ends`: no further seat is asked. */
  const checkedBy = (roundId, entryId, k, fits) => {
    const unfit = new Map();   // digest -> what was thrown for it
    const judge = async (b) => {
      const digest = digestOf(b);
      if (unfit.has(digest)) throw unfit.get(digest);
      try {
        const r = await check(roundId, entryId, b.bundle, k.runId, { entry: k.entry, committee: committeeFor(roundId), ...(k.hashTicks.length ? { hashTicks: k.hashTicks } : {}) });
        if (!r || !fits(r)) throw Object.assign(new Error(r ? `${r.step}: ${r.why}` : 'no answer'), { ends: !r || r.notReady || r.later !== undefined || r.step === 'names', unfit: true });
        k.digest = digest;
        return r;
      } catch (e) { unfit.set(digest, e); judge.why = e.message; throw e; }
    };
    return judge;
  };

  /** Whether a seat whose bundle did not come through had its say: it refused, or handed what no run is. Not: it was too slow, busy or down, or this node's check failed. */
  const hadItsSay = (e) => !!e && (e.unfit || overCeiling(e) || (e.status >= 400 && e.status < 500 && ![408, 425, 429].includes(e.status)));

  /** The entry's seats in the order they are asked for a bundle, and one seat's bundle. */
  const inTurn = (k) => [...k.seats].sort((a, b) => (k.behind.has(a) || isLate(a)) - (k.behind.has(b) || isLate(b)));
  const readBundle = (roundId, entryId, k, claimed, base, bundleFetcher) => buildBundle({ base, roundId, entryId, signedRunId: k.runId, playerPubkey: k.entry.playerPubkey, claimed,
    objectorSecret: secret, atMs: BigInt(now()), fetcher: bundleFetcher, protocolVersion: k.protocolVersion });

  // the bundle from the first of the entry's seats that hands one `judge` lets pass, with at most `most` bytes (kanban #4645: no longer one seat's answer for the whole round)
  const bundleOf = async (roundId, entryId, k, claimed, judge, most = Infinity, missed = () => {}) => {
    let last = null, big = 0;
    const slow = [];   // late once a later seat's bundle is taken
    const bundleFetcher = bundleFetcherFor(roundId);
    for (const base of inTurn(k)) {
      try {
        const b = await readBundle(roundId, entryId, k, claimed, base, bundleFetcher);
        if (b.bundle.length <= most) { await judge(b, base); slow.forEach(noteLate); return b; }
        big = b.bundle.length;
      } catch (e) {
        last = e; missed(base, e);
        if (!hadItsSay(e) && !(e && e.ends)) slow.push(base);
        if (e && e.ends) break;
        if (overCeiling(e)) log(`[audit] ${toHex(entryId).slice(0, 16)}: ${base}: answer over the protocol's largest honest size (${e.message}) - no answer`);
      }
    }
    if (big && !last) throw Object.assign(new Error(`${big} bytes, a seat takes at most ${most}: not sent`), { tooBig: true });
    throw last || new Error('no seat hands the entry');
  };

  /** The run this node's replay gives for one entry (bytes), or null when it could not replay it.
   *  THE WHOLE RUN COUNTS, NOT A BEGINNING OF IT (kanban #7829): a true, receipted beginning replays too, to another run, and so does a run a player and one
   *  seat made longer. The first bundle that gives the signed run is the answer. When it gives another, the seats vote, one vote a node key: a run
   *  counts when more seats than can be dishonest handed it, and only then takes the place of its beginnings; of those left the signed one, else the
   *  one with most votes, else the one with more marks. When no run has that many, the audit goes by the best there is, unless more seats than can be faulty were not heard. */
  async function replay(roundId, entryId, hashTicks = []) {
    const at = kept.get(toHex(roundId)), k = at && at.entries.get(toHex(entryId));
    if (!k || !k.signed) return null;
    k.hashTicks = hashTicks;
    const claimed = { outcome: k.signed.outcome, score: k.signed.score }, signed = toHex(k.runId), name = toHex(entryId).slice(0, 16);
    const judge = checkedBy(roundId, entryId, k, (x) => x.replayedRunId), few = fewOf(committeeFor(roundId).length);
    const runs = [];   // the different runs checked: { r, digest, transcript, voters: node keys, same: digests of transcript + inputs }
    const asked = new Set(), heard = new Set(), lost = new Set();   // addresses asked; the keys that had their say; those that did not refuse: they lose if another run is chosen
    const tOf = (x) => { try { return (x.t ||= decodeTranscript(x.transcript)); } catch { return { marks: [], batches: [] }; } };
    const goesOn = (x, y) => x !== y && goesOnFrom(tOf(x), tOf(y)), counts = (x) => x.voters.size > few;
    const better = (a, b) => b.voters.size - a.voters.size || tOf(b).marks.length - tOf(a).marks.length;
    const chosen = () => {
      const left = runs.filter((x) => counts(x) && !runs.some((y) => counts(y) && goesOn(x, y)));
      return left.find((x) => x.r.replayedRunId === signed) || left.sort(better)[0];
    };
    /** Whether `more` further votes cannot change what is chosen. */
    const certain = (more) => {
      const x = chosen();
      return !!x && more <= few && runs.every((y) => y === x || goesOn(y, x) || (x.r.replayedRunId === signed && !goesOn(x, y)) || y.voters.size + more <= few);
    };
    const say = (base, e = null) => {
      const who = k.voterAt.get(base) || base, had = !e || hadItsSay(e);
      asked.add(base);
      if (had) heard.add(who);
      if (!had || !e || !e.status) lost.add(who);
    };
    /** Takes one seat's bundle in, checked unless it cannot count or was; throws when it does not replay. The run it gives, or null. */
    const look = async (b, base) => {
      const same = digestOf({ transcript: b.transcript, inputs: b.inputs });
      let x = runs.find((y) => y.same.has(same));
      if (!x) {
        const mine = { transcript: b.transcript };
        if (runs.some((y) => counts(y) && goesOn(mine, y))) return say(base);
        const r = await judge(b);
        x = runs.find((y) => y.r.replayedRunId === r.replayedRunId);
        if (!x) runs.push(x = { r, digest: k.digest, transcript: b.transcript, voters: new Set(), same: new Set() });
        x.same.add(same);
      }
      say(base);
      if (k.voterAt.has(base)) x.voters.add(k.voterAt.get(base));
    };
    const failed = (why) => { log(`[audit] ${name}: not replayed - ${why}`); return null; };
    try { await bundleOf(roundId, entryId, k, claimed, look, Infinity, say); } catch (e) {
      if (!judge.why) throw e;
      return failed(judge.why);
    }
    let x = runs[0];
    if (x.r.replayedRunId !== signed) {
      // NO VOTE WITHOUT THE LATE SEATS (kanban #7818): an entry decided early is voted on only once the full read is in and gives the same round;
      // where it gives another one there is no vote in this pass
      if (k.whole && !await k.whole) return failed('the full read of the lists gives another round');   // the next pass takes the entry again
      const order = inTurn(k);
      const left = new Map();   // node key -> its addresses not asked yet, until it had its say
      for (const s of order) { const key = k.voterAt.get(s); if (key && !asked.has(s) && !heard.has(key)) left.set(key, [...(left.get(key) || []), s]); }
      const over = new AbortController(), reads = []; let turn = Promise.resolve(), ends = null;
      const ask = async (key, urls) => {
        for (const base of urls) {
          let b = null;
          try { b = await readBundle(roundId, entryId, k, claimed, base, bundleFetcherFor(roundId, over.signal)); } catch (e) { if (over.signal.aborted) return; say(base, e); }
          if (b) await (turn = turn.then(async () => {   // one check at a time
            if (!over.signal.aborted) try { await look(b, base); } catch (e) { if (e.ends) ends = e; else say(base, e); }
          }));
          if (b || heard.has(key)) break;
        }
        left.delete(key);
        if (ends || certain(left.size)) over.abort();
      };
      // one after another: side by side on a slow line each falls behind the rate a read must keep. One that takes long does not hold up the next
      for (const [key, urls] of [...left]) {
        if (over.signal.aborted) break;
        const done = new AbortController();
        reads.push(ask(key, urls).finally(() => done.abort()));
        await pause(BUNDLE_ALONE_MS, AbortSignal.any([done.signal, over.signal]));
      }
      await Promise.all(reads);
      if (ends) return failed(ends.message);   // this node cannot judge now: the next pass takes the entry again
      x = chosen();
      const unheard = new Set(order.map((s) => k.voterAt.get(s)).filter((key) => key && !heard.has(key)));
      if (x) { for (const s of order) { const who = k.voterAt.get(s) || s; if (lost.has(who) && !x.voters.has(who)) k.behind.add(s); } }
      else if (unheard.size > few) return failed(`no run from more than ${few} seats, ${unheard.size} not heard`);   // the next pass asks again
      else x = runs.sort(better)[0];
    }
    const { r } = x;
    k.digest = x.digest; k.replayed = r.replayed; k.replayedRunId = r.replayedRunId;
    // the state at the AUDIT's tick (kanban #1383), kept for stateAt
    k.tickState = hashTicks.length && r.replayed && r.replayed.hashes && r.replayed.hashes[0] && r.replayed.hashes[0].stateHash ? fromHexStr(r.replayed.hashes[0].stateHash) : null;
    return fromHexStr(r.replayedRunId);
  }
  /** The state (32 bytes) this node's last replay of that entry gave at the tick it was asked for, or null. */
  function stateAt(roundId, entryId) {
    const at = kept.get(toHex(roundId)), k = at && at.entries.get(toHex(entryId));
    return k && k.tickState ? k.tickState : null;
  }

  // THE ONE LINE ALL OBJECTIONS LEAVE BY. A round here is { roundId, entryId, k, endsMs, over, say, bundle, size, bodies: under way, building, rests, promise };
  // a post { of: its round, seat, at: its place in the round's list, tries, startMs, moved, placed, under }. It waits in the line also while its round has no bundle
  let leaving = 0, held = 0, building = 0;
  const receiving = new Set();   // seats with a body under way: one that takes nothing holds up no more than one of ours
  const asking = new Map();      // seat -> its posts under way or waiting for an answer
  const holders = new Set();     // rounds with a bundle in memory
  const promised = new Set();    // open seats a bundle is built for, one each, until that round's first body leaves
  const paces = [];              // ms a byte the last bodies took to leave
  const pace = () => (paces.length ? Math.min(...paces) : 0);
  const tooLate = (x) => (now() + x.of.size * pace() > x.of.endsMs ? 1 : 0);
  const open = (seat) => !receiving.has(seat) && (asking.get(seat) || 0) < OBJECTIONS_ASKING;
  // what cannot arrive in time last; a seat's first body before another's next, so that seats which ask again keep no round from being heard; then
  // the round that closes first, and its own committee first
  const sooner = (a, b) => tooLate(a) - tooLate(b) || a.tries - b.tries || (a.of.endsMs === b.of.endsMs ? 0 : a.of.endsMs - b.of.endsMs);
  const order = (a, b) => sooner(a, b) || a.at - b.at;
  const unpromise = (o) => { promised.delete(o.promise); o.promise = null; };
  const line = waitingLine({
    // one that cannot arrive in time does not take from the bodies that are leaving: it goes when none is
    fits: (x) => x.of.bundle && leaving < OBJECTIONS_LEAVING && open(x.seat) && (!leaving || !tooLate(x)), order,
    begin: (x) => { leaving++; receiving.add(x.seat); asking.set(x.seat, (asking.get(x.seat) || 0) + 1); x.of.bodies++; unpromise(x.of); Object.assign(x, { placed: true, under: true, startMs: now(), moved: 0 }); },
  });
  const drop = (o) => { unpromise(o); if (holders.delete(o)) { held -= o.size; o.bundle = null; } };
  /** Builds the bundle of the first post, by the line's order, that has none and whose seat could take it now. Without room for it, rounds give theirs up
   *  that have no body under way and nothing to send now, or only what comes later in the order; each has sent a body since it was built (`promise`). */
  function stock() {
    while (building < OBJECTIONS_BUILDING) {
      const first = new Map(); let x = null;   // a round's first post that could go now; the first of those without a bundle
      for (const p of line.waiting.keys()) {
        if (!open(p.seat)) continue;
        const o = p.of;
        if (!first.has(o) || order(p, first.get(o)) < 0) first.set(o, p);
        if (!o.bundle && !o.building && !o.rests && !promised.has(p.seat) && (!x || order(p, x) < 0)) x = p;
      }
      if (!x) return;
      const over = () => held + (building + 1) * BODY_MOST - OBJECTIONS_HELD_BYTES;
      if (over() > 0) {
        const less = [...holders].filter((o) => !o.bodies && !o.promise && (!first.has(o) || sooner(x, first.get(o)) < 0))
          .sort((a, b) => first.has(a) - first.has(b) || (first.has(a) ? sooner(first.get(b), first.get(a)) : 0));
        if (less.reduce((n, o) => n + o.size, 0) < over()) return;   // would not be enough: nothing is given up in vain
        while (over() > 0) drop(less.shift());
      }
      build(x.of, x.seat);
    }
  }
  // the seat that opened is looked at for a round without a bundle first: otherwise those with one could take it every time
  const go = () => { stock(); line.next(); };
  async function build(o, seat) {
    o.building = true; building++; o.promise = seat; promised.add(seat);
    const fromMs = now(), k = o.k; let made = null;
    // the bytes the replay here was over are used as they are; others (receipts in another order, or more of them) only when they give the same run (kanban #7788)
    const judge = checkedBy(o.roundId, o.entryId, k, (r) => r.replayedRunId === k.replayedRunId);
    try { made = (await bundleOf(o.roundId, o.entryId, k, k.replayed, async (b) => { if (digestOf(b) !== k.digest) await judge(b); }, BODY_MOST)).bundle; } catch (e) {
      if (!o.over.signal.aborted) o.say(`: ${e && e.message}`);
      if (e && e.tooBig) o.over.abort();
    }
    o.building = false; building--; o.builtMs = now() - fromMs;
    if (made && !o.over.signal.aborted) { o.bundle = made; o.size = made.length; held += o.size; holders.add(o); o.fails = 0; } else {
      unpromise(o); o.rests = true; pause(waitFor(o, ++o.fails, o), o.over.signal).then(() => { o.rests = false; go(); });
    }
    go();
  }
  /** The wait before try `tries` (1, 2, ...) of round `o`; `who` had its shortened one (OBJECTION_LAST_MS) when `who.last` is set. */
  const waitFor = (o, tries, who) => {
    const left = o.endsMs - now(), wait = Math.min(OBJECTION_AGAIN_MS * 2 ** (tries - 1), OBJECTION_AGAIN_MOST_MS, left);
    const last = left - OBJECTION_LAST_MS - o.size * pace() - o.builtMs;   // it may have to be built again
    if (who.last || last <= 0 || last >= wait) return wait;
    who.last = true; return last;
  };
  const leave = (x) => { if (x.placed) { x.placed = false; leaving--; go(); } };
  const received = (x) => { if (x.under) { x.under = false; receiving.delete(x.seat); x.of.bodies--; go(); } };
  /** x's post is over. */
  const answered = (x) => {
    const n = asking.get(x.seat) - 1;
    if (n) asking.set(x.seat, n); else asking.delete(x.seat);
    clearTimeout(x.timer); leave(x); received(x); go();
  };
  /** Gives x's place on as soon as its body falls behind (OBJECTION_SLACK_MS); its post goes on. */
  const watch = (x) => {
    const perByte = Math.min(1000 / OBJECTION_MIN_RATE, 4 * pace() || Infinity), left = x.startMs + OBJECTION_SLACK_MS + x.moved * perByte - now();
    if (left <= 0) return leave(x);
    x.timer = setTimeout(() => watch(x), Math.ceil(left));
  };

  /** The §13A objection for an entry whose replay gave another run: the bundle claiming that run, to every seat, all rounds over the one line above. A
   * seat may hold its answer for a minute and more (OBJECTION_POST_WAIT_MS). Its verdict ends its part; one that gave none is sent to again until the
   * round's window is over (`closeMs` and the tolerance a seat gives an arrival): then nothing more is sent, a body still leaving is ended, and only
   * answers are waited for. True when a seat took it. Ended by `signal`, it throws unless one took it. */
  async function object(roundId, entryId, { signal = new AbortController().signal, closeMs = Infinity } = {}) {
    const at = kept.get(toHex(roundId)), k = at && at.entries.get(toHex(entryId));
    if (!k || !k.replayed) return false;
    const endsMs = Number(closeMs) + Number(FINAL_TOLERANCE_MS), over = new AbortController(), end = () => over.abort();
    // the clock decides, not the timer below: it can fire late (a machine that slept, a clock set forward), and none is set for a far end
    const ended = () => { if (now() >= endsMs) end(); return over.signal.aborted; };
    /** Whether there is time for one more try: waits before each but the first. */
    const more = async (tries, who) => {
      if (ended()) return false;
      if (tries) await pause(waitFor(o, tries, who), over.signal);
      return !ended();
    };
    const say = (what) => log(`[audit] ${toHex(entryId).slice(0, 16)}: objection${what}`);
    const o = { roundId, entryId, k, endsMs, over, say, bundle: null, size: 0, bodies: 0, fails: 0, building: false, rests: false, promise: null, builtMs: 0, last: false };
    let took = false;

    /** One post to one seat: true when it gave its verdict. */
    const send = async (x) => {
      const post = new AbortController(), limit = AbortSignal.timeout(OBJECTION_POST_WAIT_MS);
      const late = () => post.abort(limit.reason), closing = () => post.abort(signal.reason), unsent = () => post.abort(new DOMException('its window is over', 'AbortError'));
      limit.addEventListener('abort', late, { once: true }); signal.addEventListener('abort', closing, { once: true }); over.signal.addEventListener('abort', unsent, { once: true });
      if (signal.aborted) closing(); else if (over.signal.aborted) unsent();
      const out = () => {
        over.signal.removeEventListener('abort', unsent);
        if (o.size >= 65536) { paces.push((now() - x.startMs) / o.size); if (paces.length > 8) paces.shift(); }
        clearTimeout(x.timer); leave(x); received(x);
      };
      watch(x);
      try {
        const r = await fetcher(`${x.seat}/objection?round=${toHex(roundId)}&entry=${toHex(entryId)}`, { method: 'POST', signal: post.signal,
          body: toldBody(o.bundle, (n) => { x.moved = n; }, out), duplex: 'half', headers: { 'content-length': String(o.size) } });
        if (r.status === 201 || r.status === 200) took = true;
        say(` at ${x.seat}: ${r.status} ${await textHead(r, 120).catch(() => '')}`);
        return isVerdict(r.status);
      } catch (e) { say(` at ${x.seat}: ${e && e.message}`); return false; } finally {
        limit.removeEventListener('abort', late); signal.removeEventListener('abort', closing); over.signal.removeEventListener('abort', unsent);
        answered(x);
      }
    };

    const toSeat = async (seat, i) => {
      const mine = { last: false };
      for (let tries = 0; await more(tries, mine); tries++) {
        const x = { of: o, seat, at: i, tries }, turn = line.turn(x, over.signal);
        stock();
        if (!await turn) return;
        if (ended()) { answered(x); return; }
        if (await send(x)) return;
      }
    };

    signal.addEventListener('abort', end, { once: true });
    if (signal.aborted) end();
    const timer = endsMs - now() < 2 ** 31 ? setTimeout(end, endsMs - now()) : null;
    try {
      await Promise.all(seatList(roundId).map(toSeat));
      if (signal.aborted && !took) throw signal.reason;
      return took;
    } finally {
      clearTimeout(timer); signal.removeEventListener('abort', end); end();
      drop(o); go();
    }
  }

  // rounds whose AUDIT holds a place in the line. Fewer turns taken go first (kanban #7818): a round without a majority comes back, and by the
  // close time alone it passed every later one that never had a turn
  // - but one that comes back within AUDIT_NEAR_MS of its last moment goes first, once: by its turns alone it closed before its second one
  let sending = 0;
  const hadNear = new Set();   // round hex: that turn was given
  const near = (x) => !hadNear.has(x.round) && x.untilMs - now() < AUDIT_NEAR_MS;
  const auditLine = waitingLine({ fits: () => sending < AUDITS_SENDING, order: (a, b) => near(b) - near(a) || a.turns - b.turns || a.untilMs - b.untilMs,
    begin: (x) => {
      sending++;
      if (!x.turns || !near(x)) return;   // its first turn is not that one: the 409 of it is what it comes back from
      hadNear.add(x.round); if (hadNear.size > 1024) hadNear.delete(hadNear.values().next().value);
    } });
  /** A round's AUDIT to its seats until `untilMs`, the last moment one may be posted: the number that took one (kanban #7818). `signed()` gives
   *  { bytes, signature } as of now; the seats of one turn get the same bytes, side by side. */
  async function post(signed, roundId, { signal, untilMs, again = async () => true }) {
    const over = new AbortController(), ends = AbortSignal.any([over.signal, signal]), name = toHex(roundId).slice(0, 16);
    const timer = setTimeout(() => over.abort(), Math.max(0, untilMs - now()));
    const seats = seatList(roundId), majority = Math.floor(seats.length / 2) + 1, took = new Set(), no = new Map();   // no: seat -> its refusals that count towards 'for good'
    const forGood = (seat) => no.get(seat) >= 2;
    let other = false, readAt = -Infinity;   // other: a seat of this turn said 409
    const toSeat = async (seat, body, signedAt) => {
      for (let tries = 0; ; tries++) {
        try {
          const r = await fetcher(`${seat}/audit`, { method: 'POST', body, signal: AbortSignal.any([signal, AbortSignal.timeout(AUDIT_POST_WAIT_MS)]) });
          if (r.status === 201 || r.status === 200) return true;
          log(`[audit] ${name}: ${seat} refused the AUDIT: ${r.status} ${await textHead(r, 160)}`);
          // 409 is an AUDIT signed too long ago or a run not agreed yet: a fresh one may be taken. 400 or 403 can be a passing fault (a seat of
          // before #7818 says 400 to anything thrown): for good only when a second, freshly signed AUDIT gets it too. Any other verdict is for good
          if (isVerdict(r.status)) { if (r.status === 409) other = true; else no.set(seat, (no.get(seat) || 0) + (r.status === 400 || r.status === 403 ? 1 : 2)); return false; }
        } catch (e) { if (!tries) log(`[audit] ${name}: ${seat}: ${e.message}`); }
        if (tries >= AUDIT_RETRY_AFTER_MS.length) return false;
        await pause(AUDIT_RETRY_AFTER_MS[tries], signal);
        if (signal.aborted || now() - signedAt >= AUDIT_SAME_MS || now() > untilMs) return false;
      }
    };
    try {
      for (let turns = 0; now() <= untilMs && await auditLine.turn({ untilMs, turns, round: toHex(roundId) }, ends); turns++) {
        let held = true, limit = null;
        const release = () => { if (!held) return; held = false; sending--; auditLine.next(); };
        try {
          if (now() > untilMs || signal.aborted) break;
          other = false;
          const signedAt = now(), { bytes, signature } = signed();
          const body = new Uint8Array(bytes.length + 64); body.set(bytes); body.set(signature, bytes.length);
          limit = setTimeout(release, AUDIT_TURN_MS);
          await Promise.all(seats.filter((seat) => !took.has(seat) && !forGood(seat)).map(async (seat) => {
            if (await toSeat(seat, body, signedAt)) took.add(seat);
            if (took.size >= majority) release();
          }));
        } finally { clearTimeout(limit); release(); }
        // never a fresh one while a majority holds the first
        const left = untilMs - now();
        if (took.size >= majority || took.size + seats.filter(forGood).length >= seats.length || signal.aborted || left <= AUDIT_AGAIN_MS) break;
        await pause(Math.min(AUDIT_AGAIN_MS * 2 ** turns, OBJECTION_AGAIN_MOST_MS, left - AUDIT_AGAIN_MS / 2), ends);
        // 409 is also 'other results' (kanban #7818): an entry that reached the seats after the read. The lists are read again, outside the line
        if (other && !ends.aborted && now() - readAt >= AUDIT_READ_AGAIN_MS) {
          readAt = now();
          if (await unlessAborted(again(), ends) === false) break;
        }
      }
      return took.size;
    } finally { clearTimeout(timer); over.abort(); }
  }
  return { entriesFor, replay, object, post, stateAt };
}

