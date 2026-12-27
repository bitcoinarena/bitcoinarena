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
import { toHex } from '../../arena-protocol/src/hash.js';
import { auditsBlindOn } from './test-dissent.js';
import { resultOfAnother } from './verdict.js';
import { answersUpTo, textHead, jsonShapeCheck, ownTurn, PEER_WAIT_MS } from './peer-read.js';
import { auditRunMaxBytes, auditRunMaxStructural, AUDIT_RUN_MAX_ENTRIES, AUDIT_RUN_MAX_RECORD_HEX, entryReadBytes, canonicalMaxBytes, receiptsMaxBytes, replayTranscriptMaxBytes, BUNDLE_MIN_RATE } from '../../arena-protocol/src/audit-answers.js';

export class RoundAuditor {
  /**
   * `selfKey` this node's key (32 bytes); `prove(alpha)` its VRF proof (81 bytes) and `outputOf(pi)` the proof's output (beta);
   * `sign(digest)` its BIP-340 signature; `due()` the rounds whose window is open, [{ roundId (bytes), closeMs }];
   * `eligibleFor(roundId)` { eligible: Map(keyHex -> weight), total } or null; `entriesFor(roundId)` [{ entryId (bytes), runId (bytes) }],
   * the run each entry's committee signed, or null while that is not decided for every entry; `replay(roundId, entryId)` the run id (bytes) this node
   * replays that entry to, or null; `object(roundId, entryId)` posts the objection, true once a seat took it; `post(bytes, signature,
   * roundId)` hands the AUDIT to the round's seats, the number that took it.
   */
  // `tickOf(roundId, beta)`: the AUDIT's tick from the round's protocol on (kanban #1383), else null; `stateAt(roundId, entryId)`: the state (32 bytes)
  // this node's replay gave at that tick, or null
  constructor({ selfKey, prove, outputOf, sign, due, eligibleFor, entriesFor, replay, object, post, tickOf = () => null, stateAt = () => null, now = () => Date.now(), log = () => {} }) {
    Object.assign(this, { selfKey, prove, outputOf, sign, due, eligibleFor, entriesFor, replay, object, post, tickOf, stateAt, now, log });
    this.draws = new Map();   // round hex -> { drawn, pi }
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

  /** One pass over the rounds due: each audited once, or objected to, or left. */
  // NO ROUND HOLDS THE OTHERS UP (kanban #4745): the pass used to replay the due rounds one after another, in database order, every entry
  // of one round before the next round's first. One game's slow-but-legal core (a replay just under the sandbox's CALL_MS, times its
  // entries) then held every later round of OTHER games until they were 'late' for good - no AUDIT. Now the rounds are taken soonest close
  // first, and their entries are replayed in turns: one entry of each open round per turn, so a round waits at most one replay of each
  // other round per entry of its own; and a round is left (late) as soon as its own clock passes close - AUDIT_LEAD_MS, before any further
  // replay of it is started.
  async pass() {
    const did = [], jobs = [];
    const due = [...(this.due() || [])].sort((a, b) => Number(a.closeMs) - Number(b.closeMs));
    for (const r of due) {
      const id = toHex(r.roundId);
      if (this.done.has(id) || jobs.some((j) => j.id === id)) continue;
      if (this.now() > r.closeMs - AUDIT_LEAD_MS) { this.done.set(id, 'late'); continue; }
      const draw = this.drawOf(r.roundId);
      if (!draw.drawn) { this.done.set(id, 'not drawn'); continue; }
      const entries = await this.entriesFor(r.roundId);
      if (!entries || !entries.length) continue;   // not all signed yet: the next pass
      // THE REPLAYED TICK (§13A.1 RULED 2026-11-09, kanban #1383): each replay also hands its state at t, from the auditor's own VRF output
      let t = null; try { t = this.tickOf(r.roundId, this.outputOf(draw.pi)); } catch { t = null; }
      jobs.push({ r, id, draw, entries, t, next: 0, differs: null, missing: false });
    }
    let open = jobs;
    while (open.length) {
      for (const j of open) {
        if (this.now() > j.r.closeMs - AUDIT_LEAD_MS) { this.done.set(j.id, 'late'); j.over = true; continue; }
        const e = j.entries[j.next++];
        let got = null;
        try { got = await this.replay(j.r.roundId, e.entryId, j.t === null ? [] : [j.t]); } catch { got = null; }
        if (!got) j.missing = true;
        else if (toHex(got) !== toHex(e.runId) && !auditsBlindOn(e.entryId)) j.differs = e;   // the test fault (test-dissent.js `blind`, kanban #3901)
        if (j.missing || j.differs || j.next >= j.entries.length) { j.over = true; await this.finish(j, did); }
      }
      open = open.filter((j) => !j.over);
    }
    for (const m of [this.draws, this.done]) for (const k of [...m.keys()].slice(0, Math.max(0, m.size - 2048))) m.delete(k);
    return did;
  }

  /** A round whose replays are over (kanban #4745: split out of pass): the objection, the AUDIT, or nothing. */
  async finish({ r, id, draw, entries, t, differs, missing }, did) {
    if (differs) {
      let took = false;
      try { took = await this.object(r.roundId, differs.entryId); } catch { took = false; }
      this.done.set(id, 'objected');
      this.log(`[audit] ${id.slice(0, 16)}: entry ${toHex(differs.entryId).slice(0, 16)} replays to another run - objection ${took ? 'taken' : 'NOT taken'}`);
      did.push({ round: id, objected: toHex(differs.entryId), taken: took });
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
    const audit = { roundId: r.roundId, resultsHash: auditResultsHash(entries.map((e) => ({ entryId: e.entryId, resultDigest: e.runId }))),
      nodePubkey: this.selfKey, atMs: BigInt(this.now()), vrfProof: draw.pi, ...(tickHash ? { tickHash } : {}) };
    const bytes = encodeAudit(audit), signature = this.sign(auditId(audit));
    let n = 0;
    try { n = await this.post(bytes, signature, r.roundId); } catch { n = 0; }
    this.done.set(id, 'audited');
    this.log(`[audit] ${id.slice(0, 16)}: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} replayed, all as signed - AUDIT taken by ${n} seat(s)`);
    did.push({ round: id, audited: entries.length, seats: n });
  }
}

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
 *  round in the same pass gets it as `skip`, does not ask it again and counts it as still sending. { answers (in the seats' order), left } */
export async function readSeats(seats, committeeSize, allowanceMs, read, skip = new Set()) {
  const stop = new AbortController(), running = new Set(seats), left = new Set(skip);
  let heard = 0, waited = false;
  const enough = () => {
    if (!waited || heard <= Math.min(seats.length, committeeSize) / 2 || running.size + skip.size > fewOf(committeeSize)) return;
    for (const seat of running) left.add(seat);
    stop.abort(new DOMException('the other seats answered', 'TimeoutError'));
  };
  const allowance = setTimeout(() => { waited = true; enough(); }, allowanceMs);
  try {
    const answers = await Promise.all(seats.map(async (seat, i) => {
      const a = skip.has(seat) ? null : await read(seat, i, stop.signal);
      running.delete(seat);
      if (a) heard++;
      enough();
      return a;
    }));
    return { answers, left };
  } finally { clearTimeout(allowance); }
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
  const bundleFetcherFor = (roundId) => {
    const blockTicks = contractOf(roundId).blockTicks, committee = committeeFor(roundId).length;
    const ceilings = [['/canonical', canonicalMaxBytes(blockTicks)], ['/receipts', receiptsMaxBytes(blockTicks, committee)],
      ['/replay/transcript', replayTranscriptMaxBytes(blockTicks)]];
    return (url, init) => {
      const path = new URL(url).pathname, at = ceilings.find(([p]) => path.endsWith(p));
      if (!at) throw new Error(`the auditor reads no ${path} for a bundle`);
      const [, ceiling] = at;
      return fetchUpTo(seatFetch, ceiling)(url, init);
    };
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
    return rows.length ? { runs, rows, leftOut, few, majority } : { ...undecided('no seat\'s answer gives an entry to audit'), leftOut, few, majority };
  }

  async function entriesFor(roundId) {
    const contract = contractOf(roundId), committee = committeeFor(roundId);
    if (!contract || !committee || !committee.length) return null;
    const seats = seatList(roundId), runFetch = auditRunFetch(seatFetch, committee.length, AUDIT_RUN_FIRST_BYTE_MS);
    const { answers } = await readSeats(seats, committee.length, AUDIT_RUN_FIRST_BYTE_MS, (seat, _i, signal) => readSeat(roundId, committee, seat, runFetch, signal));
    const got = await decide(roundId, contract, committee, seats, answers);
    const { runs, rows, leftOut, few, majority } = got;
    if (leftOut) sayOnce(roundId, 'left out', `${leftOut} entries left out: at most ${few} seats list each and ${majority} answer without it`);
    if (!runs) { sayOnce(roundId, `not decided${got.unheard ? ', seats unheard' : ''}`, `not decided: ${got.why}${got.unheard}`); return null; }
    const entries = new Map();
    for (const [i, run] of runs.entries()) {
      const signed = rows[i].results.map((b) => { try { return decodeResult(b); } catch { return null; } })
        .find((res) => res && toHex(res.runId) === toHex(run.runId));
      entries.set(toHex(run.entryId), { entry: rows[i].entry, runId: run.runId, signed: signed ? signed.result : null, replayed: null, seats: rows[i].seats });
    }
    kept.set(toHex(roundId), { entries, protocolVersion: contract.protocolVersion });
    if (kept.size > 256) kept.delete(kept.keys().next().value);
    return runs;
  }

  // the bundle from the first of the entry's seats that hands it (kanban #4645: no longer one seat's answer for the whole round)
  const bundleOf = async (roundId, entryId, k, claimed) => {
    let last = null;
    const bundleFetcher = bundleFetcherFor(roundId);
    for (const base of k.seats) {
      try {
        return await buildBundle({ base, roundId, entryId, signedRunId: k.runId, playerPubkey: k.entry.playerPubkey, claimed, objectorSecret: secret,
          atMs: BigInt(now()), fetcher: bundleFetcher, protocolVersion: kept.get(toHex(roundId)).protocolVersion });
      } catch (e) {
        last = e;
        if (overCeiling(e)) log(`[audit] ${toHex(entryId).slice(0, 16)}: ${base}: answer over the protocol's largest honest size (${e.message}) - no answer`);
      }
    }
    throw last || new Error('no seat hands the entry');
  };

  /** The run this node's replay gives for one entry (bytes), or null when it could not replay it. */
  async function replay(roundId, entryId, hashTicks = []) {
    const at = kept.get(toHex(roundId)), k = at && at.entries.get(toHex(entryId));
    if (!k || !k.signed) return null;
    const b = await bundleOf(roundId, entryId, k, { outcome: k.signed.outcome, score: k.signed.score });
    const r = await check(roundId, entryId, b.bundle, k.runId, { entry: k.entry, committee: committeeFor(roundId), ...(hashTicks.length ? { hashTicks } : {}) });
    if (!r || !r.replayedRunId) { log(`[audit] ${toHex(entryId).slice(0, 16)}: not replayed - ${r ? `${r.step}: ${r.why}` : 'no answer'}`); return null; }
    k.replayed = r.replayed;
    // the state at the AUDIT's tick (kanban #1383), kept for stateAt
    k.tickState = hashTicks.length && r.replayed && r.replayed.hashes && r.replayed.hashes[0] && r.replayed.hashes[0].stateHash ? fromHexStr(r.replayed.hashes[0].stateHash) : null;
    return fromHexStr(r.replayedRunId);
  }
  /** The state (32 bytes) this node's last replay of that entry gave at the tick it was asked for, or null. */
  function stateAt(roundId, entryId) {
    const at = kept.get(toHex(roundId)), k = at && at.entries.get(toHex(entryId));
    return k && k.tickState ? k.tickState : null;
  }

  /** The §13A objection for an entry whose replay gave another run: the bundle claiming that run, to every seat. True once one took it. */
  async function object(roundId, entryId) {
    const at = kept.get(toHex(roundId)), k = at && at.entries.get(toHex(entryId));
    if (!k || !k.replayed) return false;
    const b = await bundleOf(roundId, entryId, k, k.replayed);
    let took = false;
    for (const seat of seatList(roundId)) {
      try {
        const r = await fetcher(`${seat}/objection?round=${toHex(roundId)}&entry=${toHex(entryId)}`, { method: 'POST', body: b.bundle, signal: AbortSignal.timeout(60000) });
        if (r.status === 201 || r.status === 200) took = true;
        log(`[audit] ${toHex(entryId).slice(0, 16)}: objection at ${seat}: ${r.status} ${await textHead(r, 120)}`);
      } catch (e) { log(`[audit] ${toHex(entryId).slice(0, 16)}: objection at ${seat}: ${e.message}`); }
    }
    return took;
  }

  /** The AUDIT (its bytes and signature) to every seat of the round: the number that took it. */
  async function post(bytes, signature, roundId) {
    const body = new Uint8Array(bytes.length + 64); body.set(bytes); body.set(signature, bytes.length);
    let n = 0;
    for (const seat of seatList(roundId)) {
      try {
        const r = await fetcher(`${seat}/audit`, { method: 'POST', body, signal: AbortSignal.timeout(8000) });
        if (r.status === 201 || r.status === 200) n++;
        else log(`[audit] ${toHex(roundId).slice(0, 16)}: ${seat} refused the AUDIT: ${r.status} ${await textHead(r, 160)}`);
      } catch (e) { log(`[audit] ${toHex(roundId).slice(0, 16)}: ${seat}: ${e.message}`); }
    }
    return n;
  }
  return { entriesFor, replay, object, post, stateAt };
}

