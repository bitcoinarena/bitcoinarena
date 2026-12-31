// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE AS AN AUDITOR OF HEAD-TO-HEAD ROUNDS (spec §13A.1, RULED 2026-11-10 kanban #1400, build #1412). For every head-to-head round on the short
// window that this node holds and is not seated in, from its PROVISIONALLY_FINAL until the 60 s window closes, a node advertising `audit` runs the
// round's lottery with its own key (five expected); drawn, it reads the round from a seat - the entries (their commitments), the reveals with when the
// seat took them, and the committee's signed results - and
//
//   AGREES   its own check (h2h-audit.js h2hCheck: every commitment against its reveal, FORFEIT for none, VOID under the players, the game's decide over
//            the stood reveals) gives the results hash the committee agreed: an H2H_AUDIT, signed with its node key, posted to every seat of the round
//            (POST /h2h-audit) while the window is open;
//   DIFFERS  no H2H_AUDIT (the ordinary §13A objection is the dissent's path; logged here).
//
// Nothing waits in the round's own clock for it: commit, reveal and decide are unchanged (the owner: "the audit runs in the background").
import { auditAlpha } from '../../arena-protocol/src/auditor.js';
import { isH2hAuditor, h2hCheck, encodeH2hAudit, h2hAuditId, h2hResultsHash } from '../../arena-protocol/src/h2h-audit.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { h2hAgreedResultsOf, h2hAuditLeadMs } from './h2h-audit-desk.js';
import { certifiesLockSet, certifiedSeats, lockSetCertificateStands } from '../../arena-protocol/src/lock-set.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { VOID } from '../../arena-protocol/src/payout.js';
import { peerJsonUpTo } from './peer-body.js';
import { auditRunFetch, breather, readSeats, recordsIn, waitingLine } from './round-auditor.js';
import { H2H_REVEALS_CAP } from '../../arena-client/src/head-to-head.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { SALT_BYTES } from '../../arena-protocol/src/head-to-head.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';

// THE GAME'S DECIDE ASKED WITHOUT BLOCKING, WITH THE SEATS' KEYS (kanban #4701, a way around #3556): the auditor asked decide through the blocking
// box.call with the entries' session keys, the seats through callAsync with their entry ids - a game that spins only on a ground session key
// ('ffff...') let the seats agree and held every drawn auditor's thread ASK_MS (2 s) on every 3 s pass of the 60 s window, the round asked again
// each pass. Now h2hCheck is run once to learn what decide is asked (the two-pass rule of verify.js headToHeadResultsAsync), the core is awaited
// (`check.decide` may answer a promise: server.js wires box.callAsync) with every key turned into its entry id as a seat hands it, and the
// verdict is turned back and checked by the same synchronous h2hCheck. A decide that fails or answers no verdict is DECIDE_FAILED: the caller
// marks the round done ('no answer'), it is not asked again.
export class DecideFailed extends Error {}
export async function h2hCheckAsync(check) {
  const ASK = Symbol('ask');
  let asked = null;
  if (new Set((check.entries || []).map((e) => toHex(e.entryId))).size !== (check.entries || []).length) throw new DecideFailed('two entries share an id');
  try { return h2hCheck({ ...check, decide: (moves, config) => { asked = { moves, config }; throw ASK; } }); }
  catch (e) { if (e !== ASK) throw e; }
  // kanban #4594: h2hCheck now asks decide with the entry ids as keys, in entry id order, as a seat does - its list goes to the core as it is
  let verdict;
  try { verdict = await check.decide(asked.moves.map((m) => ({ key: m.key, move: m.move })), asked.config); }
  catch (e) { throw new DecideFailed(`the game's decide gave no answer: ${e && e.message}`); }
  const back = {};
  if (verdict && typeof verdict === 'object') for (const m of asked.moves) back[m.key] = verdict[m.key];
  try { return h2hCheck({ ...check, decide: () => back }); }
  catch (e) { throw new DecideFailed(e.message); }
}

/** Room kept between ending a seat read and the auditor's posting cutoff, for h2hCheckAsync (up to ASK_MS, 2 s), signing and POST /h2h-audit;
 * a fifth of the lead when that is less (regtest's 5 s window has an 833 ms lead). */
export const H2H_AUDIT_READ_MARGIN_MS = 2000;
/** ROUNDS SIDE BY SIDE (kanban #7957): with silent seats one round takes up to two of the seats' timeouts, so the rounds closing together are not
 *  looked at one after the other. At most H2H_READING rounds are read at once, a place given back when the round is signed, before its post; of
 *  those waiting the one read less often goes first, then the one that closes first. At most H2H_DECIDING games' decides are asked at once, since
 *  each call starts a thread of its own. H2H_SOONEST of the places to read are for the round that closes first of all waiting, whatever its reads:
 *  a round read once before its results were agreed is not left behind by ever new ones. */
export const H2H_READING = 8, H2H_SOONEST = 2, H2H_DECIDING = 2;
/** A round that waited for a place to decide is still decided until this long after the reading end: rounds whose reads all end there (a silent
 *  seat) ask together, and the margin kept for signing and posting is still free. */
export const H2H_DECIDE_GRACE_MS = 1000;
/** An answer past this many bytes is LARGE: of all rounds looked at, one at a time reads on past it, the one that closes first before the others,
 *  and keeps the place until it is signed or its run ends; the others' large answers wait on the connection, unread (kanban #7957). While another
 *  round waits it is held for H2H_LARGE_TURN_MS at most: what is still read then ends as a silent seat's answer does, and the rounds that had
 *  the place less often go first; each turn of a round is twice as long as its last. */
export const H2H_LARGE_BYTES = 8 * 1024 * 1024, H2H_LARGE_TURN_MS = 10_000;

export class H2hAuditor {
  /**
   * `selfKey` this node's key; `prove(alpha)` its VRF proof and `outputOf(pi)` the proof's output; `sign(digest)` its BIP-340 signature; `due()` the
   * head-to-head rounds whose short window is open, [{ roundId, closeMs, leadMs }] (none posted later than
   * closeMs - leadMs, kanban #4559); `eligibleFor(roundId)` { eligible, total } or null; `dataFor(roundId, from, maxWaitMs, skip)` the
   * check's inputs from seat `from` on, the seats in `skip` not asked, read for at most maxWaitMs, and the committee's agreed hash ({ check:
   * h2hCheck's arguments, agreedHash, seat, left: the seats it stopped reading } or null while not every entry is agreed);
   * `post(bytes, signature, roundId)` the number of seats that took it.
   */
  constructor({ selfKey, prove, outputOf, sign, due, eligibleFor, dataFor, post, now = () => Date.now(), log = () => {} }) {
    Object.assign(this, { selfKey, prove, outputOf, sign, due, eligibleFor, dataFor, post, now, log });
    this.draws = new Map();
    this.done = new Map();   // round hex -> 'not drawn' | 'audited' | 'differs' | 'late' | 'no answer' (kanban #4701)
    this.running = new Map();   // round hex -> its run, while it is looked at
    this.reads = new Map();   // round hex -> how often it was read
    this.larges = new Map();   // round hex -> how often it had the place for a large answer
    this.reading = 0; this.soonest = 0; this.deciding = 0;   // the places taken
    this.readLine = waitingLine({ fits: () => this.reading < H2H_READING,
      order: (a, b) => (this.soonest < H2H_SOONEST ? a.closeMs - b.closeMs || a.reads - b.reads : a.reads - b.reads || a.closeMs - b.closeMs),
      begin: (x) => { this.reading++; if (this.soonest < H2H_SOONEST) { this.soonest++; x.soonest = true; } } });
    this.large = null;   // the reading place of the one round that may hold a large answer
    this.largeLine = waitingLine({ fits: (x) => !this.large || this.large === x.place, order: (a, b) => (a.place.larges || 0) - (b.place.larges || 0) || a.place.closeMs - b.place.closeMs,
      begin: (x) => { if (this.large === x.place) return; this.large = x.place; x.place.largeAt = this.now(); this.larges.set(x.place.id, (x.place.larges || 0) + 1); } });
    this.decideLine = waitingLine({ fits: () => this.deciding < H2H_DECIDING, order: (a, b) => a.closeMs - b.closeMs, begin: () => { this.deciding++; } });
  }

  drawOf(roundId) {
    const id = toHex(roundId);
    if (this.draws.has(id)) return this.draws.get(id);
    const set = this.eligibleFor(roundId);
    const weight = set && set.eligible.get(toHex(this.selfKey));
    let out = { drawn: false, pi: null, beta: null };
    if (weight) { const pi = this.prove(auditAlpha(roundId)), beta = this.outputOf(pi); out = { drawn: isH2hAuditor({ beta, weight, total: set.total }), pi, beta }; }
    this.draws.set(id, out);
    return out;
  }

  /** One pass over the rounds due: each audited once, found to differ, or left for the next pass while its results are not all agreed. */
  async pass() {
    const runs = [];
    for (const r of [...this.due()].sort((a, b) => a.closeMs - b.closeMs)) {
      const id = toHex(r.roundId);
      if (this.done.has(id) || this.running.has(id)) continue;
      try {
        // kanban #4559: the seats take a direct H2H_AUDIT only before the close less the lead (r.leadMs, h2h-audit-desk.js) - none is posted later
        const leadMs = r.leadMs ?? h2hAuditLeadMs(60_000);
        const lastMs = r.closeMs - leadMs;
        if (this.now() > lastMs) { this.done.set(id, 'late'); continue; }
        const draw = this.drawOf(r.roundId);
        if (!draw.drawn) { this.done.set(id, 'not drawn'); continue; }
        const run = this.#auditOne(r, id, draw, leadMs, lastMs)
          .catch((e) => this.#failed(id, e))
          .finally(() => this.running.delete(id));
        this.running.set(id, run);
        runs.push(run);
      } catch (e) { this.#failed(id, e); }
    }
    const did = (await Promise.all(runs)).filter(Boolean);
    for (const m of [this.draws, this.done, this.reads, this.larges]) for (const k of [...m.keys()].slice(0, Math.max(0, m.size - 2048))) m.delete(k);
    return did;
  }

  /** One round's run threw: it ends alone, and a later pass takes the round up again. */
  #failed(id, e) { this.log(`[h2h-audit] ${id.slice(0, 16)}: ${e && e.message}`); }

  /** One round, read, checked, signed and posted: what it did, or undefined. */
  async #auditOne(r, id, draw, leadMs, lastMs) {
    const marginMs = Math.min(H2H_AUDIT_READ_MARGIN_MS, Math.floor(leadMs / 5));
    const readMs = () => lastMs - this.now() - marginMs;
    const reads = this.reads.get(id) || 0;
    const place = { id, reads, larges: this.larges.get(id) || 0, closeMs: r.closeMs };
    await this.readLine.turn(place, new AbortController().signal);
    let placed = true;
    const holds = () => this.large === place && !(this.now() - place.largeAt > H2H_LARGE_TURN_MS * 2 ** place.larges && [...this.largeLine.waiting.keys()].some((x) => x.place !== place));
    const large = async (signal) => (await this.largeLine.turn({ place }, signal)) && holds;
    const letLarge = () => { if (this.large === place) { this.large = null; this.largeLine.next(); } };
    const giveBack = () => { if (placed) { placed = false; this.reading--; if (place.soonest) this.soonest--; this.readLine.next(); } };
    try {
      const firstMs = readMs();   // after the wait for a place
      if (firstMs <= 0) { this.done.set(id, 'late'); return; }
      this.reads.set(id, reads + 1);
      let data = null; try { data = await this.dataFor(r.roundId, 0, firstMs, undefined, large); } catch { data = null; }
      if (!data) return;   // not every entry agreed yet: the next pass
      let mine;
      try { mine = await this.#check(data.check, r.closeMs, readMs); } catch (e) {
        // kanban #4701: a decide that failed is not asked again every pass
        if (e instanceof DecideFailed) { this.done.set(id, 'no answer'); this.log(`[h2h-audit] ${id.slice(0, 16)}: ${e.message} - not asked again`); return; }
        this.log(`[h2h-audit] ${id.slice(0, 16)}: the check failed: ${e.message}`); return;
      }
      if (!mine) { this.done.set(id, 'late'); return; }
      // ONE SEAT'S REVEAL TIMES DO NOT DECIDE (kanban #4512): receivedMs is the answering seat's own word - the next seats' reveals are read
      // before the round is found to differ; it differs only when no seat's reveals give the committee's results
      for (let from = data.seat; toHex(mine.resultsHash) !== toHex(data.agreedHash) && Number.isInteger(from); ) {
        const leftMs = readMs();
        if (leftMs <= 0) { this.done.set(id, 'late'); return; }
        let next = null; try { next = await this.dataFor(r.roundId, from + 1, leftMs, data.left, large); } catch { next = null; }
        if (!next) { if (readMs() <= 0) { this.done.set(id, 'late'); return; } break; }
        let m2; try { m2 = await this.#check(next.check, r.closeMs, readMs); } catch { from = next.seat; continue; }   // that seat only: the next is asked
        if (!m2) { this.done.set(id, 'late'); return; }
        if (toHex(m2.resultsHash) === toHex(next.agreedHash)) { data = next; mine = m2; break; }
        from = next.seat;
      }
      if (toHex(mine.resultsHash) !== toHex(data.agreedHash)) {
        this.done.set(id, 'differs');
        this.log(`[h2h-audit] ${id.slice(0, 16)}: the committee's results are not what the moves give${mine.refused.length ? ` (${mine.refused.map((x) => x.why).join('; ')})` : ''} - no H2H_AUDIT; the dissent is a §13A objection`);
        return { round: id, differs: true };
      }
      if (this.now() > lastMs) { this.done.set(id, 'late'); return; }
      const audit = { roundId: r.roundId, resultsHash: mine.resultsHash, nodePubkey: this.selfKey, atMs: BigInt(this.now()), beta: draw.beta, vrfProof: draw.pi };
      const bytes = encodeH2hAudit(audit), signature = this.sign(h2hAuditId(audit));
      const checked = data.check.entries.length; data = null; mine = null;   // nothing large is held over the post
      giveBack(); letLarge();
      let n = 0; try { n = await this.post(bytes, signature, r.roundId); } catch { n = 0; }
      this.done.set(id, 'audited');
      this.log(`[h2h-audit] ${id.slice(0, 16)}: ${checked} entries checked, as agreed - H2H_AUDIT taken by ${n} seat(s)`);
      return { round: id, audited: checked, seats: n };
    } finally {
      giveBack();
      letLarge();
    }
  }

  /** h2hCheckAsync at its turn; null when it waited for one until H2H_DECIDE_GRACE_MS after the reading end. */
  async #check(check, closeMs, readMs) {
    const waits = this.deciding >= H2H_DECIDING;
    await this.decideLine.turn({ closeMs }, new AbortController().signal);
    try { return waits && readMs() <= -H2H_DECIDE_GRACE_MS ? null : await h2hCheckAsync(check); }
    finally { this.deciding--; this.decideLine.next(); }
  }
}

/**
 * WHAT A DRAWN HEAD-TO-HEAD AUDITOR READS AND SENDS, over the round's seats: GET /audit-run (every entry's contract and signed results) and GET
 * /reveals (the moves, salts and when the seat took each) at the first seat that answers both; the committee's agreed results counted here as a seat
 * counts them (h2hAgreedResultsOf); POST /h2h-audit to every seat. `decideFor(roundId)` the game's decide adapter as this node hosts it, with
 * { moveCount, players, config }; `committeeFor`, `contractOf`, `decodeEntry` as the server has them.
 */
// A SEAT'S ANSWER, READ UP TO A CAP (kanban #4621, the #1550 / #1870 peer-body rule): a seat streamed 96 MiB of padded /audit-run and /reveals
// into a drawn auditor in half a second, on every 3 s pass. /reveals is held to what the head-to-head client takes of the same answer
// (H2H_REVEALS_CAP); /audit-run is read as the round auditor reads it (auditRunFetch: a head-to-head table seats up to 16 players, so its wide
// rows pass any few MiB, kanban #5932). Past a cap the read stops, the connection is dropped and the seat gave no answer (the next seat is asked).
export const H2H_AUDIT_LOCK_SET_MAX_BYTES = 4 * 1024 * 1024;
export const H2H_AUDIT_REVEALS_MAX_BYTES = H2H_REVEALS_CAP;
async function seatJsonUpTo(r, cap) {
  if (!r || !r.ok) return null;
  // a test's stub answer is no stream: read as it offers itself
  if (r.body && typeof r.body[Symbol.asyncIterator] === 'function' && r.headers) return peerJsonUpTo(r, cap);
  return typeof r.json === 'function' ? r.json() : null;
}
// `fetcher` whose answers are read past H2H_LARGE_BYTES only once `take(signal)` gave the round the place for a large answer, and while it holds it: until then nothing
// more is taken off the connection, and a read whose signal ends first fails as a silent seat's does
const largeInTurn = (fetcher, take) => async (url, init) => {
  const r = await fetcher(url, init);
  if (!r?.ok || !r.headers || typeof r.body?.getReader !== 'function') return r;   // a test's stub answer is no stream
  const from = r.body.getReader();
  let n = 0, mine = null;
  const body = new ReadableStream({
    async pull(c) {
      const { done, value } = await from.read();
      if (done) return c.close();
      n += value.length;
      if (!mine && n > H2H_LARGE_BYTES && !(mine = await take(init.signal))) { from.cancel().catch(() => {}); throw init.signal.reason; }
      if (mine && !mine()) { from.cancel().catch(() => {}); throw new Error('another round waits for the place for a large answer'); }
      c.enqueue(value);
    },
    cancel: (why) => from.cancel(why),
  }, { highWaterMark: 0 });
  return new Response(body, { status: r.status, headers: r.headers });
};
const HEX64 = /^[0-9a-f]{64}$/;
// GET /reveals parsed into the only form a reveal is read in afterwards, entry id -> { move, salt, atMs }; what does not parse throws (kanban
// #5932). A reveal the seat took names when (receivedMs); one with no time is judged at the window's start, as it stood at that seat
function revealsById(answer, moveCount, entryCloseMs) {
  if (!Array.isArray(answer.reveals)) throw new Error('no list of reveals');
  const byId = new Map();
  for (const { entry, move, salt, receivedMs } of answer.reveals) {
    if (typeof entry !== 'string' || !HEX64.test(entry) || byId.has(entry)) throw new Error('a reveal names no entry of its own');
    if (!Number.isInteger(move) || move < 0 || move >= moveCount) throw new Error('a reveal names no move of the game');
    if (receivedMs !== undefined && !(Number.isSafeInteger(receivedMs) && receivedMs >= 0)) throw new Error('a reveal\'s time is no millisecond');
    const bytes = fromHex(salt);
    if (bytes.length !== SALT_BYTES) throw new Error(`a reveal's salt is not ${SALT_BYTES} bytes`);
    byId.set(entry, { move, salt: bytes, atMs: receivedMs === undefined ? entryCloseMs : BigInt(receivedMs) });
  }
  return byId;
}
export function h2hAuditorNet({ seatsFor, committeeFor, contractOf, decodeEntry, decideFor, revealWindowOf, fetcher = (u, o) => fetch(u, o), timeoutMs = 6000, verify = null, entryIdOf = null }) {
  const breathe = breather();
  // A SEAT'S ROWS BOUND TO THE ENTRY THEY NAME (kanban #4540): a seat swapped two entries under each other's ids - entry bytes, reveal and the
  // committee's signed results together - so its agreed hash and the auditor's own check gave the same swapped hash, the #4512 next-seat loop never
  // ran, and every drawn auditor signed a hash the honest seats refuse. Now an entry's id is the id of its bytes (`entryIdOf(decoded, bytes)`, the
  // server's contracts.js entryId), an entry of another round is refused, and a signed result counts only when it is of this round and names this
  // entry's player (or session) key. A seat whose rows are not bound gave no answer: the next seat is asked.
  function boundEntry(roundId, x, maxResults = Infinity) {
    const bytes = fromHex(x.entry), entryId = fromHex(x.id);
    const entry = decodeEntry(bytes);
    if (!entry || entryId.length !== 32) throw new Error('no entry');
    if (typeof entryIdOf === 'function' && toHex(entryIdOf(entry, bytes)) !== toHex(entryId)) throw new Error('an entry\'s id is not the id of its bytes');
    if (entry.roundId instanceof Uint8Array && toHex(entry.roundId) !== toHex(roundId)) throw new Error('an entry of another round');
    const keys = new Set([entry.playerPubkey, entry.sessionPubkey].filter((k) => k instanceof Uint8Array).map(toHex));
    const results = recordsIn(x.results || [], maxResults).map(fromHex).filter((b) => {
      try { const r = decodePlayerResult(splitSignedResult(b).body); return toHex(r.roundId) === toHex(roundId) && keys.has(toHex(r.playerPubkey)); } catch { return false; }
    });
    return { entryId, entry, results };
  }
  // THE SEATED ENTRIES (kanban #4563): a seat plays only the seated entries of a paying round and signs every other one VOID 0 (verify.js
  // #headToHeadClose), so a lockless or unseated entry - a stranger's free one, a failed lock, a certified third entry above the `players` lowest
  // ids - was judged FORFEIT here, never matched the committee's hash and kept every drawn auditor from posting (the round on the 600 s window).
  // A certificate the seat serves (GET /lock-set) that stands against the committee gives the seats exactly (certifiedSeats); without one, an entry
  // no seat served a reveal for and that the committee agreed VOID 0 is taken as unseated. Every entry that revealed stays seated, so a committee
  // that VOIDs a seated forfeiter leaves its opponent fewer than `players` - VOID for all here too - and its WIN still differs from that.
  async function certifiedOf({ base, roundId, c, committee, game, stop, cutoff }) {
    if (typeof verify === 'function' && certifiesLockSet(c, true)) {
      try {
        const signal = AbortSignal.any([stop, cutoff, AbortSignal.timeout(timeoutMs)].filter(Boolean));
        const r = await fetcher(`${base}/lock-set?round=${toHex(roundId)}`, { signal });
        const ls = await seatJsonUpTo(r, H2H_AUDIT_LOCK_SET_MAX_BYTES);   // kanban #4621: capped (the views and signatures beside the certificate)
        if (ls && typeof ls.certificate === 'string' && !ls.contested && ls.certificate.length <= 2 * 65536) {
          let threshold; try { threshold = receiptsNeeded(committee.length); } catch { threshold = Math.floor(committee.length / 2) + 1; }
          const st = lockSetCertificateStands(fromHex(ls.certificate), { roundId, committee, threshold, entryCloseMs: c.entryCloseMs, verify });
          if (st.ok) return new Set(certifiedSeats(st.entries, c, game.players));
        }
      } catch { /* no certificate from this seat: the agreed VOIDs (countedOf) */ }
    }
    return null;
  }
  // A RESULT COUNTS ONLY WHERE ITS TRANSCRIPT NAMES THE ENTRY (kanban #6047): a PlayerResult carries no entry id, so a seat hung a player's real
  // signatures on a made-up entry of their key, beside the real one or in its place, or on the player's other entry. A head-to-head result signs
  // the hash of its entry's reveal record (verify.js #revealRecord: entry id || move || salt, or entry id || 0xff), which no other entry's equals.
  // A reveal any seat served counts: a seat may lack one the committee signed over. So every seat is read before any answer is counted
  const recordHash = (entryId, reveal) => toHex(transcriptBytesHash(Uint8Array.of(...entryId, ...(reveal ? [reveal.move, ...reveal.salt] : [0xff]))));
  function recordsOf(answers) {
    const records = new Map();
    // an entry's are made when it is first counted
    return (entryId) => {
      const id = toHex(entryId);
      if (!records.has(id)) records.set(id, new Set([null, ...answers.map((a) => a.revealOf.get(id))].map((reveal) => recordHash(entryId, reveal))));
      return records.get(id);
    };
  }
  // one seat's answer counted over the results that name their entry; null while one of its entries has no agreed result among them
  async function countedOf({ roundId, c, committee, game }, { entries: rows, revealOf, certified, seat }, recordsAt) {
    const agreed = await agreedEach(c, committee, rows, (e) => {
      const records = recordsAt(e.entryId);
      return e.results.filter((b) => records.has(toHex(decodePlayerResult(splitSignedResult(b).body).transcriptHash)));
    });
    if (!agreed) return null;
    const { entries, results } = agreed;
    // handed over in entry id order: h2hResultsHash sorts by the id's hex, converted at every comparison, in one piece
    const agreedHash = h2hResultsHash(results.map((x) => [toHex(x.entryId), x]).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, x]) => x));
    let seated = certified;
    if (!seated) {
      const voidOf = new Set(results.filter((x) => x.outcome === VOID && x.score === 0).map((x) => toHex(x.entryId)));
      seated = new Set(entries.map((e) => toHex(e.entryId)).filter((h) => revealOf.has(h) || !voidOf.has(h)));
    }
    const check = { roundId, decide: game.decide, config: game.config, moveCount: game.moveCount, players: game.players, seated,
      entryCloseMs: c.entryCloseMs, revealWindowMs: revealWindowOf(c),
      entries: entries.map((e) => ({ entryId: e.entryId, entryKey: e.entry.sessionPubkey, commit: e.entry.commit, reveal: revealOf.get(toHex(e.entryId)) || null })) };
    return { check, agreedHash, seat };
  }
  // `from` the index of the first seat asked (kanban #4512: the auditor reads the next seats when one seat's reveals differ); the answer names
  // the seat it came from (`seat`)
  // EVERY ENTRY OF THE ROUND (kanban #5390): a seat that left an entry out of /audit-run and /reveals gave a subset whose agreed hash matched the
  // auditor's own check, so the #4512 loop never ran and every drawn auditor signed a hash the honest seats (auditEntries: every entry) refuse.
  // Every seat is read; an entry counts when its row is bound (#4540) and the committee's results for it are agreed - a seat cannot add one the
  // committee did not sign. Only a seat whose entries are all those entries gives the answer; while none does, no answer (the next pass).
  async function dataFor(roundId, from = 0, maxWaitMs, skip = new Set(), large = null) {
    const c = contractOf(roundId), committee = committeeFor(roundId), game = decideFor(roundId);
    if (!c || !committee || !game) return null;
    const all = seatsFor(roundId);
    const cutoff = Number.isFinite(maxWaitMs) && maxWaitMs < 0x7fffffff ? new AbortController() : null;
    let timer, read, left;
    if (cutoff) {
      const quit = () => cutoff.abort(new DOMException('the posting cutoff is near', 'TimeoutError'));
      if (maxWaitMs <= 0) quit();
      else { timer = setTimeout(quit, Math.ceil(maxWaitMs)); timer.unref?.(); }
    }
    try { ({ answers: read, left } = await readSeats(all, committee.length, timeoutMs, (seat, i, stop) => answerOf(roundId, c, committee, game, seat, i, stop, cutoff?.signal, large), skip)); }
    finally { clearTimeout(timer); }
    const answers = read.filter((a) => a?.entries);
    const recordsAt = recordsOf(answers);
    // a throw over one seat's answer puts out that seat only (#6047). No input is known to throw here since #597 (kanban #6081)
    const counted = [];
    for (const a of answers) {
      try { const d = await countedOf({ roundId, c, committee, game }, a, recordsAt); if (d) counted.push(d); } catch { /* that seat only */ }
    }
    const every = new Set(counted.flatMap((d) => d.check.entries.map((e) => toHex(e.entryId))));
    const first = Math.max(0, Number(from) || 0);
    // its ids are distinct (#5389) and all in `every`: all of them
    const found = counted.find((d) => d.seat >= first && d.check.entries.length === every.size);
    return found ? { ...found, left } : null;
  }
  // the round as this seat lists it; {} when it listed the round and its answer gives no check (not all agreed yet); null when it is silent
  async function answerOf(roundId, c, committee, game, seat, i, stop, cutoff, large) {
    const base = String(seat).replace(/(?<!\/)\/+$/, '');
    let listed = false;
      try {
        // EACH READ DECIDES BY ITSELF WHETHER ITS ANSWER IS USABLE (kanban #5932): an unusable one puts the seat out and cancels the other at once,
        // or waiting for that one could make the audit late. So each read parses what the seat sent, and only the parsed values are read after both
        const out = new AbortController();
        const signal = AbortSignal.any([out.signal, stop, cutoff].filter(Boolean));
        const orLeave = async (read) => { try { return await read(); } catch (e) { out.abort(); throw e; } };   // a fetcher that throws at once included
        const reads = [   // capped (kanban #4621)
          orLeave(async () => {
            const r = await auditRunFetch(large ? largeInTurn(fetcher, large) : fetcher, committee.length, timeoutMs)(`${base}/audit-run?round=${toHex(roundId)}`, { signal });
            const rows = [...(r.ok ? await r.json() : null).entries];
            const entries = [], ids = new Set(), records = new Set();
            let agreed = true;
            for (const [n, x] of rows.entries()) {
              rows[n] = null;   // a row is let go once it is read: two long answers are held side by side
              await breathe();
              signal.throwIfAborted();
              const row = boundEntry(roundId, x, committee.length);   // kanban #4540: every row bound to this round and the entry it names
              // kanban #5389: a seat whose /audit-run names one entry twice gave no answer - the next seat is asked. Before, its rows reached the
              // check, which threw 'two entries share an id' and ended the audit as 'no answer' for good, so one seat first in order stopped them all
              if (ids.size === ids.add(toHex(row.entryId)).size) throw new Error('an entry is named twice');
              // kanban #4513: one seat's short /audit-run does not stop the next seat being asked. An early way out only: countedOf counts again.
              // Past the first entry that is not agreed the answer gives no check, and no row of it is kept (kanban #7530). Nor past a second entry
              // agreed on one record: a record names its entry (recordHash), so countedOf would leave such a row without its results
              if (agreed) {
                const one = h2hAgreedResultsOf({ contract: c, committee, entries: [row] });
                agreed = one.ok && records.size !== records.add(toHex(one.results[0].transcriptHash)).size;
              }
              if (agreed) entries.push(row); else entries.length = 0;
            }
            listed = true;
            if (!entries.length) throw new Error('not every entry is agreed');
            return entries;
          }),
          orLeave(async () => {
            const r = await fetcher(`${base}/reveals?round=${toHex(roundId)}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
            return revealsById(await seatJsonUpTo(r, H2H_AUDIT_REVEALS_MAX_BYTES), game.moveCount, c.entryCloseMs);
          }),
        ];
        await Promise.allSettled(reads);   // no read runs on into the next pass
        const [entries, revealOf] = await Promise.all(reads);
        const certified = await certifiedOf({ base, roundId, c, committee, game, stop, cutoff });   // kanban #4563
        if (stop.aborted) return null;   // its certificate read was stopped
        return { entries, revealOf, certified, seat: i };
      } catch { /* this seat gives no check */ }
    return listed && !stop.aborted ? {} : null;
  }
  // `rows`, each with `resultsOf` it and agreed by the committee, checked one at a time so that a long list does not hold the loop; null at the
  // first entry that is not agreed
  async function agreedEach(contract, committee, rows, resultsOf) {
    const entries = [], results = [];
    for (const row of rows) {
      await breathe();
      const entry = { ...row, results: resultsOf(row) };
      const one = h2hAgreedResultsOf({ contract, committee, entries: [entry] });
      if (!one.ok) return null;
      entries.push(entry);
      results.push(...one.results);
    }
    return entries.length ? { entries, results } : null;
  }
  async function post(bytes, signature, roundId) {
    const body = new Uint8Array(bytes.length + 64); body.set(bytes); body.set(signature, bytes.length);
    const took = await Promise.all(seatsFor(roundId).map((seat) => fetcher(`${String(seat).replace(/(?<!\/)\/+$/, '')}/h2h-audit`, { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs) })
      .then((r) => r.status === 201 || r.status === 200, () => false)));
    return took.filter(Boolean).length;
  }
  return { dataFor, post };
}
