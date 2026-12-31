// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S PART IN THE CERTIFIED LOCK SET (protocol 28, kanban #2561, ruling #2116 (b); arena-protocol lock-set.js; multiplayer_p2p.md §17A).
//
// From a paying head-to-head round's entry close (by this seat's clock):
//   1. VIEW. The seat signs the entries whose stake it saw before the close (its `viewOf`), under the view tag, once.
//   2. GOSSIP. Views, set signatures and a certificate go to every peer of the round (POST /lock-set) and are pulled (GET /lock-set).
//   3. SIGN ONCE. When it holds every committee seat's view - or at the close + LOCK_SET_VIEW_WAIT_MS with a threshold of views - it signs ONE
//      set: its own view's entries that a threshold of views name (lockSetToSign). Kept in the store before it is served, and never another
//      for that round, after a restart too: two sets can then never both gather a threshold of honest signatures. An entry one view could
//      tip waits too until LOCK_SET_VIEW_HOLD_MS after the last new view taken (kanban #3727), and every new view is handed on at once.
//   4. CERTIFY. A threshold of signatures over one set, each at a time inside [close, close + LOCK_SET_WINDOW_MS], is the certificate; kept.
// No reveal is taken or served here before it (server.js POST /reveal, GET /reveals), and only its entries are seated and decided
// (verify.js #headToHeadClose). None standing anywhere by the close + window: the round is VOID.
import { textUpTo } from './peer-read.js';
import { resultWindow } from './finality.js';
import { decodeEntryContract } from '../../arena-protocol/src/contracts.js';
/** The most of a peer's GET /lock-set answer read (kanban #2706). */
const LOCK_SET_ANSWER_MOST = 262144;
import { schnorr } from './schnorr.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import {
  LOCK_SET_WINDOW_MS, LOCK_SET_FINAL_AFTER_MS, LOCK_SET_VIEW_WAIT_MS, LOCK_SET_VIEW_HOLD_MS, LOCK_SET_VIEW_HOLD_UNTIL_MS, LOCK_SET_MAX_ENTRIES, lockSetOf, lockSetId, lockSetSignatureId, lockSetViewId,
  encodeLockSetCertificate, lockSetCertificateStands, lockSetToSign, decodeLockSetCertificate, encodeSignedLockSet, encodeSignedLockSetView,
} from '../../arena-protocol/src/lock-set.js';

const HEX64 = /^[0-9a-f]{64}$/;
const CHECKED_KEPT = 4096;   // kanban #2817: certificates checked once, kept beside the rooms
const ROOMS_KEPT = 512;      // rooms held; past it the oldest one whose window is not open goes (kanban #3572)
const HEX128 = /^[0-9a-f]{128}$/;
const CHECK_AGAIN_MS = 400;  // kanban #4201: an entry's federation check that could not answer is asked again this much later
/** How often a seat pulls its peers while a round's set is open, and how long it waits for one peer. */
export const LOCK_SET_PULL_MS = Number(process.env.ARENA_LOCK_SET_PULL_MS || 400);   // kanban #2901: was 150 - 798 pulls in 30 s on one seat; pushes carry the fast path
export const LOCK_SET_PEER_MS = 2500;
/**
 * WHEN A LOCK OUTSIDE THE CERTIFICATE GOES BACK (kanban #2585): not before the close + LOCK_SET_WINDOW_MS + this. A seat steps a round's set until
 * the close + the window + 2 s and pushes a certificate to every peer the moment it holds one, so by then any other certificate of the round
 * that stands has reached this seat (and one pull more is made before the first such return).
 */
export const LOCK_SET_RETURN_AFTER_MS = 2000 + LOCK_SET_PEER_MS;
/**
 * WHEN A ROUND'S SET IS FINAL HERE (kanban #2588): the close + LOCK_SET_WINDOW_MS + this - the gossip a seat steps a round's set for. A set
 * signature's time is its signer's own word, so a signature dated inside the window can be made at any time: taken later, one dishonest seat
 * certified a round every seat had answered VOID (the honest player's page stops there and never reveals - he FORFEITS). From then on no
 * signature or certificate is taken while none is held, and VOID is said only from then (before it the set is pending): VOID is never taken back.
 */
export { LOCK_SET_FINAL_AFTER_MS };   // kanban #2984: the protocol's (lock-set.js), so a page waits for it too
// A SIGNATURE CHECKED ONCE (kanban #2864, the owner 2026-11-15: "fuer den User muss alles snappy sein"): a steady seat's profile had lsVerify at ~9 %
// of the seat (~20 % of its busy time) - every pull, push and certificate checks the same few signatures again. The answer for (sig, msg, key)
// is kept; true and false alike (the same bytes give the same answer), at most LS_VERIFIED_MOST entries, the oldest dropped first.
const LS_VERIFIED_MOST = 20000;
const lsVerified = new Map();
const lsHex = (b) => Buffer.from(b).toString('hex');
const lsVerify = (sig, msg, key) => {
  let k;
  try { k = lsHex(sig) + lsHex(msg) + lsHex(key); } catch { return false; }
  const had = lsVerified.get(k); if (had !== undefined) return had;
  let ok; try { ok = schnorr.verify(sig, msg, key); } catch { ok = false; }
  lsVerified.set(k, ok); if (lsVerified.size > LS_VERIFIED_MOST) lsVerified.delete(lsVerified.keys().next().value);
  return ok;
};
export const lsVerifyForTest = lsVerify;   // kanban #2864

export class LockSetBook {
  /**
   * `round` the store (identity, signerNodes, now, db); `peersOf(rid)` the round's other seats' base URLs; `roundOf(rid)` the round's decoded
   * contract when it plays under the certified lock set (certifiesLockSet), else null; `viewOf(rid, contract)` the entry ids (hex) whose stake
   * this seat saw before the close. `fetchFn` for tests.
   * `verifyEntry(rid, contract, entryHex)` (version 40, kanban #4201, ruling #4428): whether an entry this seat did not see itself has its stake
   * and fee locks at the round's federation, as the entry names them and in time - true, false, or null when it could not be checked (the
   * federation or the entry out of reach); may return a promise. Without it such an entry is left out, as below version 40.
   */
  constructor({ round, peersOf, roundOf, viewOf, verifyEntry = null, fetchFn = (u, o) => fetch(u, o), log = () => {}, doorWaitMs = 0 }) {
    this.round = round; this.peersOf = peersOf; this.roundOf = roundOf; this.viewOf = viewOf; this.verifyEntry = verifyEntry; this.fetch = fetchFn; this.log = log;
    // kanban #4342 (audit #4138 n90-race-gossip-1): a lock door that took its time before the close and still waits for the federation keeps that
    // door time when the answer comes by close + doorWaitMs (#1805/#1822) - so the own view waits for such doors up to then, else it was signed
    // without the entry the door then answered 201 for, and the round went VOID. rid hex -> doors in flight.
    this.doorWaitMs = Number(doorWaitMs) || 0;
    this.doorsOpen = new Map();
    /** rid hex -> { views: Map(key -> view), sigs: Map(key -> sig), cert, pulledAt, pulling, pushed: Set } (what this seat heard; memory) */
    this.rooms = new Map();
    /** Test hooks: a seat that answers its peers this much later, or not at all (`silent`). */
    this.answerDelayMs = 0;
    this.db = round.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS lock_set_signed (round_id BLOB PRIMARY KEY, entries TEXT NOT NULL, at_ms INTEGER NOT NULL, sig BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS lock_set_certs (round_id BLOB PRIMARY KEY, cert BLOB NOT NULL, at_ms INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS lock_set_conflicts (round_id BLOB PRIMARY KEY, cert BLOB NOT NULL, at_ms INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS lock_set_double_signs (round_id BLOB NOT NULL, key TEXT NOT NULL, a BLOB NOT NULL, b BLOB NOT NULL, at_ms INTEGER NOT NULL, PRIMARY KEY (round_id, key));
      CREATE TABLE IF NOT EXISTS lock_set_views (round_id BLOB PRIMARY KEY, entries TEXT NOT NULL, at_ms INTEGER NOT NULL, sig BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS lock_set_double_views (round_id BLOB NOT NULL, key TEXT NOT NULL, a BLOB NOT NULL, b BLOB NOT NULL, at_ms INTEGER NOT NULL, PRIMARY KEY (round_id, key))`);
    /** rid hex -> the one pull made before a lock outside the certificate is first returned (kanban #2585) */
    this.returnPulls = new Map();
  }

  /** Whether anything of a round's set was asked, taken or made here yet (kanban #2901): a seat with no entry of the round steps it only from then. */
  touched(rid) { return this.rooms.has(toHex(rid)); }
  /** Whether a view held here names an entry (kanban #2901 b): an empty round's set is worth no signature, whoever asks. */
  // NOT ONE KEY'S WORD (kanban #4300, audit q93-seat-h2h-1): one committee seat's signed view naming a made-up entry made every honest seat step an
  // empty round for its whole window (sign, certify, ~40 pulls) - the load #2901 b removed, back for one signature a round. Views naming an entry
  // from more keys than the committee can hold faulty (n - threshold + 1, at least one) are needed; a seat holding an entry steps the round anyway
  heardEntries(rid) {
    const r = this.rooms.get(toHex(rid)); if (!r) return false;
    let committee = []; try { committee = this.#committee(rid); } catch { committee = []; }
    const need = Math.max(1, committee.length - this.#threshold(committee) + 1);
    let n = 0; for (const v of r.views.values()) if (v && v.entries && v.entries.length && !r.twoViews.has(v.key) && ++n >= need) return true;
    return false;
  }

  #room(ridHex, c = null) {
    let r = this.rooms.get(ridHex);
    if (!r) {
      // otherViews: a key's second view over another set (kanban #3727), held and handed on beside the first; lastViewAt: when the last new view was taken
      r = { views: new Map(), sigs: new Map(), cert: null, pulledAt: new Map(), pulling: new Map(), pushed: new Set(), answeredAt: new Map(), twoViews: new Set(), otherViews: new Map(), lastViewAt: null, closeMs: null, checks: new Map() };
      // a key already shown to have sent two views (the evidence is kept, kanban #3727) stays uncounted after a drop or a restart
      try { for (const row of this.db.prepare('SELECT key FROM lock_set_double_views WHERE round_id = ?').all(fromHex(ridHex))) r.twoViews.add(row.key); } catch { /* none */ }
      this.rooms.set(ridHex, r);
      if (this.rooms.size > ROOMS_KEPT) this.#evict(ridHex);
    }
    if (c && r.closeMs === null) r.closeMs = Number(c.entryCloseMs);
    return r;
  }

  /**
   * A LIVE ROOM IS NEVER DROPPED (kanban #3572, audit h2h-a7-1-1): the rooms held 512 rounds and dropped the oldest first, so a stranger's GET
   * /lock-set over 513 other rounds pushed a round out inside its window - its views, its twoViews and what was pushed went with it, and each
   * seat so treated signed its own view again (#3347: a second view over another set made it an equivocator at every peer; three such honest
   * seats of 7 left 4 views, below the threshold: the paid round VOID). The oldest room whose window is not open (close .. close + the window +
   * LOCK_SET_FINAL_AFTER_MS) is dropped instead; when every room is open none is, so the rooms grow only by the rounds open at once.
   */
  #evict(keep) {
    const now = this.#now();
    for (const [k, r] of this.rooms) {
      if (k === keep) continue;
      if (r.closeMs === null) { let c = null; try { c = this.roundOf(fromHex(k)); } catch { c = null; } r.closeMs = c ? Number(c.entryCloseMs) : -Infinity; }
      if (now < r.closeMs || now > r.closeMs + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS) { this.rooms.delete(k); return; }
    }
  }

  #committee(rid) { return this.round.signerNodes(rid).map(toHex); }
  #threshold(committee) { try { return receiptsNeeded(committee.length); } catch { return Math.floor(committee.length / 2) + 1; } }
  #now() { return Math.floor(Number(this.round.now())); }

  /** The certificate this seat holds for the round: { ok, entries (hex), atMs, bytes } or null. */
  certified(rid) {
    const ridHex = toHex(rid);
    const room = this.rooms.get(ridHex);
    if (room && room.cert) return room.cert;
    // A CERTIFICATE CHECKED ONCE STAYS CHECKED (kanban #2817, #1489 r22-h2h-1): the rooms hold 512 rounds, so a stranger asking GET /lock-set for
    // 513+ certified rounds in turn made every ask re-run the threshold verifies of a certificate this seat checked before (~3 ms each, no login).
    // A checked one is kept here as well, up to CHECKED_KEPT (lockSetRound keeps 4096 contracts: an older round answers null before any check)
    const checked = this.#checked.get(ridHex);
    if (checked) { this.#room(ridHex).cert = checked; return checked; }
    const row = this.db.prepare('SELECT cert, at_ms FROM lock_set_certs WHERE round_id = ?').get(rid);
    if (!row) return null;
    const c = this.roundOf(rid);
    if (!c) return null;
    const committee = this.#committee(rid);
    const got = lockSetCertificateStands(new Uint8Array(row.cert), { roundId: rid, committee, threshold: this.#threshold(committee), entryCloseMs: c.entryCloseMs, verify: lsVerify });
    if (!got.ok) return null;
    const cert = { ...got, bytes: new Uint8Array(row.cert) };
    this.#room(ridHex).cert = cert;
    this.#remember(ridHex, cert);
    return cert;
  }

  /**
   * Is the round VOID? CONTESTED (ruling #2587, kanban #2606): two standing certificates over different sets - VOID at once, whatever this seat
   * certified first (earliest-wins refused: each certificate's time is its signers' own clocks). Else for want of a certificate: only once the
   * window is past and no certificate is held here.
   */
  voidNow(rid, c = this.roundOf(rid)) {
    if (!c) return false;
    if (this.conflicted(rid)) return true;
    return !this.certified(rid) && this.#now() > Number(c.entryCloseMs) + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS;
  }

  #signed(rid) {
    const row = this.db.prepare('SELECT entries, at_ms, sig FROM lock_set_signed WHERE round_id = ?').get(rid);
    if (!row) return null;
    const entries = JSON.parse(row.entries);
    // ALWAYS WITH ITS setId (kanban #2660): #assemble groups the room's signatures by setId, and state() (GET /lock-set, public) put this
    // record back into the room - without a setId the seat's own signature stopped counting and a committee with exactly its threshold went VOID
    return { key: toHex(this.round.pubkey), atMs: Number(row.at_ms), entries, sig: toHex(new Uint8Array(row.sig)), setId: toHex(lockSetId(lockSetOf({ roundId: rid, entries }))) };
  }

  // the entries of this seat's own signed set, or null (kanban #7903)
  signedHere(rid) { return this.#signed(rid)?.entries ?? null; }

  /** GET /lock-set's answer. */
  state(rid) {
    const c = this.roundOf(rid);
    if (!c) return { round: toHex(rid), required: false };
    const room = this.#room(toHex(rid), c);
    const cert = this.certified(rid);
    const own = this.#signed(rid);
    if (own) room.sigs.set(own.key, own);
    return {
      round: toHex(rid), required: true, closeMs: Number(c.entryCloseMs), windowMs: LOCK_SET_WINDOW_MS,
      views: [...room.views.values(), ...room.otherViews.values()], signatures: [...room.sigs.values()],   // kanban #3727: a key's second view too
      certificate: cert ? toHex(cert.bytes) : null, entries: cert ? cert.entries : null, certifiedAtMs: cert ? cert.atMs : null,
      void: this.voidNow(rid, c),
      // RULING #2587: the second certificate is served too, so a seat that pulls sees the contest before it settles
      ...(this.conflicted(rid) ? { contested: true, conflict: toHex(new Uint8Array(this.db.prepare('SELECT cert FROM lock_set_conflicts WHERE round_id = ?').get(rid).cert)) } : {}),
    };
  }

  /** A peer's (or a player's) view, signature or certificate: each taken only if it verifies against the round's committee. */
  take(rid, body) {
    const c = this.roundOf(rid);
    if (!c) return { ok: false, status: 409, why: 'that round does not play under the certified lock set (a paying head-to-head round of protocol 28)' };
    const committee = this.#committee(rid), members = new Set(committee), threshold = this.#threshold(committee);
    const close = Number(c.entryCloseMs), room = this.#room(toHex(rid), c);
    const got = { views: 0, signatures: 0, certificate: false };
    // A FORGED POST COSTS ONE VERIFY (kanban #2822, #1489 r23-h2h-1): every view, signature and both certificates of a body were verified, failed
    // ones too - ~28 BIP-340 verifies (~18 ms) per unauthenticated POST of random signatures, re-sendable at once. A peer hands on only what it
    // checked, so after the first signature in a body that does not verify nothing more of that body is verified (what it carried comes by the pull)
    let burnt = false;
    const verify = (sig, msg, key) => { if (burnt) return false; const ok = lsVerify(sig, msg, key); if (!ok) burnt = true; return ok; };
    // THE SET IS FINAL (kanban #2588): nothing taken past the gossip while no certificate is held - only a second one over another set (#2585)
    if (this.#now() > close + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS && !this.certified(rid)) return { ok: true, ...got, final: true };
    const read = (x, idOf) => {
      if (!x || !HEX64.test(String(x.key)) || !members.has(String(x.key)) || !HEX128.test(String(x.sig))) return null;
      const atMs = Number(x.atMs);
      if (!Number.isSafeInteger(atMs) || atMs < close || atMs > close + LOCK_SET_WINDOW_MS) return null;
      if (!Array.isArray(x.entries) || x.entries.length > LOCK_SET_MAX_ENTRIES || !x.entries.every((e) => HEX64.test(String(e)))) return null;
      let set;
      try { set = lockSetOf({ roundId: rid, entries: x.entries }); } catch { return null; }
      const setId = lockSetId(set);
      if (!verify(fromHex(x.sig), idOf({ setId, atMs }), fromHex(x.key))) return null;
      return { key: String(x.key), atMs, entries: set.entries.map(toHex), sig: String(x.sig), setId: toHex(setId) };
    };
    // TWO VIEWS OF ONE KEY (kanban #3347, audit h2h-a6-1-1; gap in #3257): a seat that signed {A,B,C} to some seats and {A,B} to others tipped an
    // entry seen by threshold - 1 honest seats in at some and out at others - two signed sets, no certificate, the honest pair VOID. A second view
    // of a key over another set is that key's equivocation: neither of its views is counted here from then on (signOnce), and the push carries
    // every view this seat holds, so the other variant reaches each seat before a borderline entry is signed.
    // KANBAN #3727 (gap in #3347): the key's second view is held as well and handed on with the first - at once, as every new view is (below) -
    // and the two are kept as slash evidence (TWO_LOCK_SET_VIEWS, #doubleView). A key's third view and later ones add nothing
    for (const v of (Array.isArray(body && body.views) ? body.views : []).slice(0, 2 * committee.length)) {
      const had = room.views.get(String(v && v.key));
      if (had && (had.sig === String(v.sig) || room.otherViews.has(had.key))) continue;
      const ok = read(v, lockSetViewId);
      if (ok && !had) { room.views.set(ok.key, ok); got.views++; }
      else if (ok && had.setId && ok.setId !== had.setId) {
        room.twoViews.add(ok.key); room.otherViews.set(ok.key, ok); got.views++;
        this.#doubleView(rid, had, ok);
        this.log(`[lock-set] ${toHex(rid).slice(0, 16)}: seat ${ok.key.slice(0, 16)} sent two views over two sets - not counted, kept as slash evidence (kanban #3347, #3727)`);
      }
    }
    if (got.views) room.lastViewAt = this.#now();
    for (const s of (Array.isArray(body && body.signatures) ? body.signatures : []).slice(0, committee.length)) {
      const had = room.sigs.get(String(s && s.key));
      // one set signature a seat; a second over ANOTHER set (an equivocation) is never counted - it is kept as slash evidence (ruling #2587)
      if (had && (had.sig === String(s.sig) || this.#doubleSigned(rid, had.key))) continue;
      const ok = read(s, lockSetSignatureId);
      if (ok && !had) { room.sigs.set(ok.key, ok); got.signatures++; }
      else if (ok && had.setId && ok.setId !== had.setId) this.#doubleSign(rid, had, ok);
    }
    // RULING #2587: a peer's second certificate (state().conflict) is taken as any certificate is - a seat that pulls sees the contest
    const certs = [body && body.certificate, body && body.conflict].filter((x) => typeof x === 'string');
    for (const certificate of certs) if (this.#takeCertificate(rid, c, committee, threshold, certificate, verify)) got.certificate = true;
    const before = this.certified(rid), wasConflicted = this.conflicted(rid);
    this.#assemble(rid, c, committee, threshold);
    // A CERTIFICATE OR CONFLICT MADE HERE TRAVELS (feedback #035): step() returns at once once certified, so one assembled in take() was
    // never pushed and the conflict reached the other side only by a pull
    // A NEW VIEW TRAVELS AT ONCE (kanban #3727): a view taken here was handed on only by this seat's next step after it signed, so a view sent to
    // some seats just before the view wait ended decided their set before it reached the others
    if ((!before && this.certified(rid)) || (!wasConflicted && this.conflicted(rid)) || this.#pushConflict || got.views) {
      this.#pushConflict = false;
      try { this.#push(rid, this.peersOf(rid) || [], this.#room(toHex(rid))); } catch { /* best effort */ }
    }
    return { ok: true, ...got };
  }

  #pushConflict = false;
  /** One certificate a peer (or a player) handed: kept when none is held, kept as the conflict when it stands over another set. True when kept. */
  #takeCertificate(rid, c, committee, threshold, certificate, verify = lsVerify) {
    const body = { certificate };
    if (/^[0-9a-f]+$/.test(body.certificate) && body.certificate.length <= 2 * 32768) {
      const held = this.certified(rid);
      let bytes = null; try { bytes = fromHex(body.certificate); } catch { bytes = null; }
      const st = bytes && !(held && toHex(held.bytes) === body.certificate)
        ? lockSetCertificateStands(bytes, { roundId: rid, committee, threshold, entryCloseMs: c.entryCloseMs, verify }) : { ok: false };
      if (st.ok && !held) { this.#keep(rid, { ...st, bytes }); return true; }
      // A SECOND CERTIFICATE OVER ANOTHER SET (kanban #2585): kept as the round's conflict - see conflicted(); handed on at once (#2587)
      if (st.ok && st.setId !== held.setId) { if (!this.conflicted(rid)) this.#pushConflict = true; this.#conflict(rid, bytes); }
    }
    return false;
  }

  #checked = new Map();   // round hex -> a certificate this seat checked (kanban #2817)
  #remember(ridHex, cert) { this.#checked.delete(ridHex); this.#checked.set(ridHex, cert); while (this.#checked.size > CHECKED_KEPT) this.#checked.delete(this.#checked.keys().next().value); }
  #keptAt = new Map();   // round hex -> this seat's clock when it kept its certificate (kanban #4224: held at the final point or not)
  #keep(rid, cert) {
    this.db.prepare('INSERT OR IGNORE INTO lock_set_certs (round_id, cert, at_ms) VALUES (?, ?, ?)').run(rid, cert.bytes, cert.atMs);
    this.#keptAt.set(toHex(rid), this.#now()); while (this.#keptAt.size > CHECKED_KEPT) this.#keptAt.delete(this.#keptAt.keys().next().value);
    this.#room(toHex(rid)).cert = cert;
    this.#remember(toHex(rid), cert);
    this.log(`[lock-set] ${toHex(rid).slice(0, 16)}: certified ${cert.entries.length} entr${cert.entries.length === 1 ? 'y' : 'ies'} at close + ${cert.atMs - Number(this.roundOf(rid).entryCloseMs)} ms`);
  }

  /** A threshold of signatures over one set: the certificate (the earliest threshold of them, so its time is the earliest it could be). */
  #assemble(rid, c, committee, threshold) {
    const held = this.certified(rid);
    if (held && this.conflicted(rid)) return;
    const room = this.#room(toHex(rid));
    const bySet = new Map();
    for (const s of room.sigs.values()) { const l = bySet.get(s.setId) || []; l.push(s); bySet.set(s.setId, l); }
    for (const list of bySet.values()) {
      if (list.length < threshold || (held && list[0].setId === held.setId)) continue;
      const use = [...list].sort((a, b) => a.atMs - b.atMs).slice(0, threshold).sort((a, b) => (a.key < b.key ? -1 : 1));
      const set = lockSetOf({ roundId: rid, entries: use[0].entries });
      const bytes = encodeLockSetCertificate({ set, sigs: use.map((s) => ({ key: fromHex(s.key), atMs: BigInt(s.atMs), sig: fromHex(s.sig) })) });
      const st = lockSetCertificateStands(bytes, { roundId: rid, committee, threshold, entryCloseMs: c.entryCloseMs, verify: lsVerify });
      if (st.ok) { if (held) this.#conflict(rid, bytes); else this.#keep(rid, { ...st, bytes }); return; }
    }
  }

  /**
   * TWO CERTIFICATES OVER TWO SETS (kanban #2585). An honest seat signs one set, but honest seats sign different sets when their views differ (an
   * entry whose stake only some of them saw), and a committee of 2t - 1 (the draw: 9 for 7 slots, 3 for 2) has two thresholds overlapping in ONE
   * seat: one dishonest seat signing both sets makes two certificates, each held by the seats that signed it. A lock in one and not the other is
   * then claimed by the one side's settlement and was returned at once by the other's forfeit. Kept here once; the round's set is contested.
   */
  #conflict(rid, bytes) {
    // A SECOND CERTIFICATE AFTER THE FINAL POINT IS SLASH EVIDENCE ONLY (version 40, kanban #4224, ruling #4429 2): a colluding seat that kept its
    // signature over another set (dated inside the window, the signer's word) and posted it after the loser had seen the winner's move turned a
    // decided round into a contest - every lock back. From version 40 no move is public before the set is final (setFinal), so a certificate this
    // seat first meets past the final point, while it held its own certificate at that point, is no contest: the double signatures are kept below.
    // A seat that held none at the final point (down, pulling late) still learns a contest from the two certificates, as before.
    const late = this.#lateSecond(rid);
    if (!late) {
      this.db.prepare('INSERT OR IGNORE INTO lock_set_conflicts (round_id, cert, at_ms) VALUES (?, ?, ?)').run(rid, bytes, this.#now());
      this.log(`[lock-set] ${toHex(rid).slice(0, 16)}: a second certificate over another set - the round's set is contested: VOID (kanban #2585, ruling #2587)`);
    } else this.log(`[lock-set] ${toHex(rid).slice(0, 16)}: a second certificate over another set after the set was final here - slash evidence only, no contest (kanban #4224, ruling #4429)`);
    // THE SEATS THAT SIGNED BOTH (ruling #2587): each key on both certificates with its two signatures is the slash evidence
    try {
      const held = this.certified(rid);
      const a = held ? decodeLockSetCertificate(held.bytes) : null, b = decodeLockSetCertificate(bytes);
      if (a && toHex(lockSetId(a.set)) !== toHex(lockSetId(b.set))) {
        for (const x of a.sigs) {
          const y = b.sigs.find((s) => toHex(s.key) === toHex(x.key));
          if (!y) continue;
          this.#doubleSign(rid, { key: toHex(x.key), entries: a.set.entries.map(toHex), atMs: Number(x.atMs), sig: toHex(x.sig) },
            { key: toHex(y.key), entries: b.set.entries.map(toHex), atMs: Number(y.atMs), sig: toHex(y.sig) });
        }
      }
    } catch { /* the certificates stood when taken; nothing to add */ }
  }

  /**
   * Keep one key's two views over two different sets of the round (kanban #3727, ruling 2026-11-25): the evidence of slash.js
   * slashHoldsOnTwoLockSetViews. Once per (round, key).
   */
  #doubleView(rid, x, y) {
    try {
      const bytesOf = (s) => encodeSignedLockSetView({ set: lockSetOf({ roundId: rid, entries: s.entries }), atMs: BigInt(s.atMs), sig: fromHex(s.sig) });
      const w = this.db.prepare('INSERT OR IGNORE INTO lock_set_double_views (round_id, key, a, b, at_ms) VALUES (?, ?, ?, ?, ?)').run(rid, String(x.key), bytesOf(x), bytesOf(y), this.#now());
      if (w.changes) this.log(`[lock-set] ${toHex(rid).slice(0, 16)}: seat ${String(x.key).slice(0, 16)} signed two lock-set views over different sets - slashable, the whole bond to the reserves (kanban #3727)`);
    } catch { /* both views verified when taken; nothing to add */ }
  }

  /**
   * THE KEYS THAT SENT TWO VIEWS OF A ROUND, WITH THE EVIDENCE (kanban #3727): [{ key, signedViews: [a, b] }] - each pair two signed views
   * (protocol lock-set.js encodeSignedLockSetView) by one committee key over two sets: the evidence of slash.js slashHoldsOnTwoLockSetViews,
   * which with the accused's advertised bond (twoLockSetViewsProof) is the proof any seat or auditor files. As doubleSigns (#2606).
   */
  doubleViews(rid) {
    return this.db.prepare('SELECT key, a, b FROM lock_set_double_views WHERE round_id = ? ORDER BY key').all(rid)
      .map((r) => ({ key: r.key, signedViews: [new Uint8Array(r.a), new Uint8Array(r.b)] }));
  }

  #doubleSigned(rid, key) { return !!this.db.prepare('SELECT 1 FROM lock_set_double_signs WHERE round_id = ? AND key = ?').get(rid, String(key)); }

  /** Keep one key's two set signatures over two different sets of the round (ruling #2587): the slash proof's evidence. Once per (round, key). */
  #doubleSign(rid, x, y) {
    const bytesOf = (s) => encodeSignedLockSet({ set: lockSetOf({ roundId: rid, entries: s.entries }), atMs: BigInt(s.atMs), sig: fromHex(s.sig) });
    const w = this.db.prepare('INSERT OR IGNORE INTO lock_set_double_signs (round_id, key, a, b, at_ms) VALUES (?, ?, ?, ?, ?)').run(rid, String(x.key), bytesOf(x), bytesOf(y), this.#now());
    if (w.changes) this.log(`[lock-set] ${toHex(rid).slice(0, 16)}: seat ${String(x.key).slice(0, 16)} signed two different lock sets - slashable, the whole bond to the reserves (ruling #2587)`);
  }

  /**
   * THE DOUBLE SIGNERS OF A ROUND THIS SEAT HOLDS EVIDENCE OF (ruling #2587, kanban #2606): [{ key, signedLockSets: [a, b] }] - each pair two
   * signed LockSets (protocol lock-set.js encodeSignedLockSet) by one committee key over two sets: the evidence of slash.js
   * slashHoldsOnTwoLockSets, which with the accused's advertised bond (twoLockSetsProof) is the proof any seat or auditor files.
   */
  doubleSigns(rid) {
    return this.db.prepare('SELECT key, a, b FROM lock_set_double_signs WHERE round_id = ? ORDER BY key').all(rid)
      .map((r) => ({ key: r.key, signedLockSets: [new Uint8Array(r.a), new Uint8Array(r.b)] }));
  }

  /** Whether a second standing certificate over another set of this round reached this seat (kanban #2585): the set is CONTESTED - VOID (#2587). */
  conflicted(rid) { return !!this.db.prepare('SELECT 1 FROM lock_set_conflicts WHERE round_id = ?').get(rid); }
  contested(rid) { return this.conflicted(rid); }
  /** Version 40 (kanban #4224): past the final point, with the certificate held here since before it (or since a restart: kept on disk). */
  #lateSecond(rid) {
    const c = this.roundOf(rid);
    if (!c || !(Number(c.protocolVersion) >= TWO_ZERO_VERSION)) return false;
    const final = Number(c.entryCloseMs) + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS;
    if (!(this.#now() > final) || !this.certified(rid)) return false;
    const at = this.#keptAt.get(toHex(rid));
    return at === undefined || at <= final;
  }
  /**
   * NO MOVE IS PUBLIC BEFORE THE SET IS FINAL (version 40, kanban #4224, ruling #4429 1): the round's certificate is held, its final point (close +
   * LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS) has passed on this seat's clock and no second certificate is held. The reveal doors ask it; a
   * round below version 40 answers true (as before).
   */
  setFinal(rid) {
    const c = this.roundOf(rid);
    if (!c || !(Number(c.protocolVersion) >= TWO_ZERO_VERSION)) return true;
    return !!this.certified(rid) && !this.conflicted(rid) && this.#now() > Number(c.entryCloseMs) + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS;
  }

  /**
   * WHY A LOCK OF THE ROUND GOES BACK AT ONCE (kanban #2561, the forfeit's lockSetOut), or null: outside the certified set, or every lock once the
   * round is VOID for want of a certificate (none held here past the close + the window, and none pulled from the peers now - the decide's own
   * rule, verify.js #headToHeadClose). OUTSIDE THE SET ONLY ONCE THE SET CANNOT BE CONTESTED (kanban #2585): after the close + the window +
   * LOCK_SET_RETURN_AFTER_MS and one more pull of the peers, and never while a second certificate over another set is held - the lock then waits
   * for its round (or its expiry), as a certified one does.
   */
  async lockOut(rid, entryIdHex) {
    const c = this.roundOf(rid);
    if (!c) return null;
    // A CONTESTED SET IS VOID (ruling #2587, kanban #2606): every lock goes back by forfeit at once - in either set or in none. The contest is
    // handed on again to every peer it has not reached, so the other side settles nothing either
    if (this.conflicted(rid)) { try { this.#push(rid, this.peersOf(rid) || [], this.#room(toHex(rid))); } catch { /* best effort */ } }
    if (this.conflicted(rid)) return 'that round\'s lock set is contested - two certificates over different sets: it is VOID, every lock goes back at once (ruling #2587)';
    let cert = this.certified(rid);
    if (!cert && this.voidNow(rid, c)) cert = await this.settle(rid);
    if (!cert) return this.voidNow(rid, c) ? 'that round has no certified lock set and its window has closed: it is VOID, every lock goes back at once (kanban #2561)' : null;
    if (cert.entries.includes(String(entryIdHex).toLowerCase())) return null;
    if (this.#now() <= Number(c.entryCloseMs) + LOCK_SET_WINDOW_MS + LOCK_SET_RETURN_AFTER_MS) return null;
    // NOT ON ONE MISSED PULL (feedback #035): the pull before a return was made once per round and its misses swallowed, so a peer that
    // held the contesting certificate and missed that one GET let the lock go back for good. Now the peers that have not answered since
    // the window closed (+ 2 s of gossip) are asked again on each call (one pull per peer in flight), and the lock goes back only
    // once every peer answered (feedback #036: not n - t - the overlap seat may be the one that signed both sets).
    const room = this.#room(toHex(rid)), since = Number(c.entryCloseMs) + LOCK_SET_WINDOW_MS + 2000;
    const peers = this.peersOf(rid) || [];
    const fresh = (p) => (room.answeredAt.get(String(p)) || 0) >= since;
    await Promise.all(peers.filter((p) => !fresh(p)).map((p) => this.#pullOne(rid, p, room).catch(() => {})));   // one pull per peer at a time (#pullOne)
    if (this.conflicted(rid)) return 'that round\'s lock set is contested - two certificates over different sets: it is VOID, every lock goes back at once (ruling #2587)';
    // EVERY PEER, NOT n - t (feedback #036): in a draw of 2t - 1 the seat in the overlap of two thresholds is the one that can sign two
    // sets - the attacker's - so its answer met an n - t quorum by itself while the honest seat holding the other certificate stayed
    // unheard. A lock outside the set goes back only once every committee peer answered since the close + the window + 2 s; while one
    // is unheard it waits for its round (or its expiry), as a contested one does.
    if (peers.some((p) => !fresh(p))) return null;
    if (this.#namedStillToTake(rid, c, cert, String(entryIdHex).toLowerCase())) return null;
    return 'that lock is not in the round\'s certified lock set: it is not in the round and goes back at once (kanban #2561)';
  }

  /**
   * NOT WHILE THE PLAYER'S OWN CERTIFIED ENTRY IS STILL TO BE TAKEN HERE (kanban #7903): a return begun on this lock shuts that entry out of this
   * seat for good (one key stakes one entry; a returning lock is never let go). So it waits while the set names an entry of the same player key
   * whose stake is not seen here - or an entry this seat does not hold, whose key it cannot know - until the round's result window is over.
   */
  #namedStillToTake(rid, c, cert, mineHex) {
    const rw = resultWindow(this.round, rid, c);
    if (rw.ok || rw.closesAtMs === undefined) return false;   // the window is over, or the round has none
    const keyOf = (idHex) => { try { const held = this.round.entry(fromHex(idHex)); return held ? toHex(decodeEntryContract(new Uint8Array(held)).playerPubkey) : null; } catch { return null; } };
    const mine = keyOf(mineHex);
    if (!mine) return false;
    return cert.entries.some((id) => { const key = keyOf(String(id)); return !key || (key === mine && !this.round.stakeSeen(fromHex(String(id)))); });
  }

  /**
   * This seat's own view, made once from the close on. KEPT IN THE STORE BEFORE IT IS SERVED, AND ONLY ONCE (kanban #3572): it was held in the
   * room alone, so a room dropped (or a restart) inside the window made it again from viewOf at that time - over another set whenever a stake
   * verified after the close kept its door time (#1805) - and since #3347 a second view over another set is an equivocation: the honest seat's
   * view stopped counting at every peer. The kept one is served again, after a drop and after a restart alike.
   */
  #ownView(rid, c, room) {
    const me = toHex(this.round.pubkey);
    if (room.views.has(me)) return room.views.get(me);
    const kept = this.#keptView(rid);
    if (kept) { room.views.set(me, kept); return kept; }
    const now = this.#now(), close = Number(c.entryCloseMs);
    if (now < close || now > close + LOCK_SET_WINDOW_MS) return null;
    if ((this.doorsOpen.get(toHex(rid)) || 0) > 0 && now < close + this.doorWaitMs) return null;   // kanban #4342: an in-time door is still asking
    const set = lockSetOf({ roundId: rid, entries: this.viewOf(rid, c) });
    const setId = lockSetId(set);
    const sig = schnorr.sign(lockSetViewId({ setId, atMs: now }), this.round.identity.secret);
    const w = this.db.prepare('INSERT OR IGNORE INTO lock_set_views (round_id, entries, at_ms, sig) VALUES (?, ?, ?, ?)').run(rid, JSON.stringify(set.entries.map(toHex)), now, sig);
    const v = w.changes ? { key: me, atMs: now, entries: set.entries.map(toHex), sig: toHex(sig), setId: toHex(setId) } : this.#keptView(rid);
    room.views.set(me, v);
    return v;
  }

  /** kanban #4342: a lock door with a door time before the round's close asks the federation from now; the answer calls the returned function. */
  doorBegin(rid) {
    const k = toHex(rid); this.doorsOpen.set(k, (this.doorsOpen.get(k) || 0) + 1);
    let done = false;
    return () => { if (done) return; done = true; const n = (this.doorsOpen.get(k) || 1) - 1; if (n > 0) this.doorsOpen.set(k, n); else this.doorsOpen.delete(k); };
  }

  /** The own view kept in the store for the round (kanban #3572), or null. */
  #keptView(rid) {
    const row = this.db.prepare('SELECT entries, at_ms, sig FROM lock_set_views WHERE round_id = ?').get(rid);
    if (!row) return null;
    const entries = JSON.parse(row.entries);
    return { key: toHex(this.round.pubkey), atMs: Number(row.at_ms), entries, sig: toHex(new Uint8Array(row.sig)), setId: toHex(lockSetId(lockSetOf({ roundId: rid, entries }))) };
  }

  /** Sign the one set, if it is time: every view held, or the view wait passed with a threshold of them. */
  #signOnce(rid, c, committee, threshold, room) {
    const me = toHex(this.round.pubkey);
    const held = this.#signed(rid);
    if (held) { if (!room.sigs.has(me)) room.sigs.set(me, { ...held, setId: toHex(lockSetId(lockSetOf({ roundId: rid, entries: held.entries }))) }); return; }
    if (!committee.includes(me)) return;
    const now = this.#now(), close = Number(c.entryCloseMs);
    if (now < close || now > close + LOCK_SET_WINDOW_MS) return;
    const own = room.views.get(me);
    if (!own) return;
    const views = [...room.views.values()].filter((v) => committee.includes(v.key) && !room.twoViews.has(v.key));   // kanban #3347
    if (views.length < threshold) return;
    if (views.length < committee.length && now < close + LOCK_SET_VIEW_WAIT_MS) return;
    const v40 = Number(c.protocolVersion) >= TWO_ZERO_VERSION;
    if (v40) this.#namedElsewhere(rid, c, views, own, threshold, room);   // kanban #4201: their checks start at once
    // kanban #3347: an entry whose count f views could tip (threshold - f <= count < threshold + f) is not signed early on every view held - the
    // seat waits the view wait, so a second view of a seat that equivocates reaches it first; an entry every honest seat saw signs at once as before
    // KANBAN #3727 (gap in #3347, ruling 2026-11-25): and until LOCK_SET_VIEW_HOLD_MS after the last new view taken here, which this seat handed
    // on at once (take) - one seat's view (or second view) sent to some seats just before close + LOCK_SET_VIEW_WAIT_MS reaches every seat
    // before any signs on it. Never past the close + LOCK_SET_VIEW_HOLD_UNTIL_MS, so the set is still signed inside the window
    const holdTo = Math.min(close + LOCK_SET_VIEW_HOLD_UNTIL_MS, Math.max(close + LOCK_SET_VIEW_WAIT_MS, room.lastViewAt === null ? -Infinity : room.lastViewAt + LOCK_SET_VIEW_HOLD_MS));
    if (now < holdTo) {
      const f = Math.floor((committee.length - 1) / 3), count = new Map();
      for (const v of views) for (const e of new Set(v.entries)) count.set(e, (count.get(e) || 0) + 1);
      // version 40 (kanban #4201): an entry outside this seat's own view can be signed too (below), so its count is held the same way
      const mine = v40 ? new Set([...own.entries, ...count.keys()]) : new Set(own.entries);
      if (f > 0 && [...mine].some((e) => { const n = count.get(e) || 0; return n >= threshold - f && n < threshold + f; })) return;
    }
    // AN ENTRY'S LOCKS ARE A FACT OF THE FEDERATION, NOT OF ONE SEAT'S VIEW (version 40, kanban #4201, ruling #4428): one seat's lone view {A,B,C}
    // (it then signed no set) lifted C - seen by 4 honest seats of 7 - to the threshold of views; the 4 signed {A,B,C}, the 2 that never got C's
    // locks signed {A,B}, no set reached 5 and the paid round was VOID. Now an entry a threshold of views names that is not in this seat's own
    // view is signed when this seat verified its locks itself at the round's federation (verifyEntry: there, as named, in time) - false leaves it
    // out, at every honest seat alike. While one such check is open, or could not reach the federation, this seat signs nothing (rule 4).
    let ownEntries = own.entries;
    if (v40) {
      const extra = this.#namedElsewhere(rid, c, views, own, threshold, room);
      if (extra.some((e) => typeof room.checks.get(e)?.state !== 'boolean')) return;
      ownEntries = [...own.entries, ...extra.filter((e) => room.checks.get(e).state === true)];
    }
    const entries = lockSetToSign({ own: ownEntries, views: views.map((v) => v.entries), threshold });
    const set = lockSetOf({ roundId: rid, entries });
    const setId = lockSetId(set);
    const sig = schnorr.sign(lockSetSignatureId({ setId, atMs: now }), this.round.identity.secret);
    // KEPT BEFORE IT IS SERVED, AND ONLY ONCE (INSERT OR IGNORE): a restart never signs a second set for the round
    const w = this.db.prepare('INSERT OR IGNORE INTO lock_set_signed (round_id, entries, at_ms, sig) VALUES (?, ?, ?, ?)').run(rid, JSON.stringify(set.entries.map(toHex)), now, sig);
    const mine = w.changes ? { key: me, atMs: now, entries: set.entries.map(toHex), sig: toHex(sig), setId: toHex(setId) } : { ...this.#signed(rid), setId: null };
    if (mine.setId === null) mine.setId = toHex(lockSetId(lockSetOf({ roundId: rid, entries: mine.entries })));
    room.sigs.set(me, mine);
    this.log(`[lock-set] ${toHex(rid).slice(0, 16)}: signed ${entries.length} of ${own.entries.length} verified entr${own.entries.length === 1 ? 'y' : 'ies'} at close + ${now - close} ms (${views.length} views)`);
  }

  /**
   * The entries a threshold of counted views names that this seat's own view lacks (version 40, kanban #4201), each one's federation check
   * started once and kept in the room (true / false); a check that could not answer (null) is asked again after CHECK_AGAIN_MS.
   */
  #namedElsewhere(rid, c, views, own, threshold, room) {
    const count = new Map();
    for (const v of views) for (const e of new Set(v.entries)) count.set(e, (count.get(e) || 0) + 1);
    const mine = new Set(own.entries);
    const extra = [...count.keys()].filter((e) => !mine.has(e) && count.get(e) >= threshold).sort();
    const now = this.#now();
    for (const e of extra) {
      const had = room.checks.get(e);
      if (had && (had.state !== null || now - had.at < CHECK_AGAIN_MS)) continue;
      if (typeof this.verifyEntry !== 'function') { room.checks.set(e, { state: false, at: now }); continue; }
      const check = { state: undefined, at: now };
      room.checks.set(e, check);
      Promise.resolve().then(() => this.verifyEntry(rid, c, e)).then((v) => (v === true ? true : v === false ? false : null), () => null).then((state) => {
        check.state = state; check.at = this.#now();
        this.log(`[lock-set] ${toHex(rid).slice(0, 16)}: entry ${e.slice(0, 16)} (not in this seat's view, named by ${count.get(e)} views): its locks at the federation ${state === true ? 'verified' : state === false ? 'missing, other or late - left out' : 'could not be checked'} (kanban #4201)`);
        try {
          const committee = this.#committee(rid), threshold2 = this.#threshold(committee);
          this.#signOnce(rid, c, committee, threshold2, room); this.#assemble(rid, c, committee, threshold2); this.#push(rid, this.peersOf(rid) || [], room);
        } catch { /* the next step signs */ }
      });
    }
    return extra;
  }

  /** What this seat says to a peer: its own view and signature, and the certificate if held. */
  #say(rid) {
    const me = toHex(this.round.pubkey), room = this.#room(toHex(rid));
    const cert = this.certified(rid);
    // RULING #2587 ("seats share certificates"): the second certificate travels with the first, so every peer sees the contest at once
    const conflict = this.conflicted(rid) ? this.db.prepare('SELECT cert FROM lock_set_conflicts WHERE round_id = ?').get(rid) : null;
    return { views: [...room.views.values(), ...room.otherViews.values()], signatures: room.sigs.has(me) ? [room.sigs.get(me)] : [], ...(cert ? { certificate: toHex(cert.bytes) } : {}),   // kanban #3347, #3727: every view held, a key's second one too
      ...(conflict ? { conflict: toHex(new Uint8Array(conflict.cert)) } : {}) };
  }

  /** Push what is new to each peer (fire and forget) - one push per (peer, what). */
  #push(rid, peers, room) {
    const said = this.#say(rid);
    const tag = `${said.views.length}:${said.signatures.length}:${said.certificate ? 1 : 0}:${said.conflict ? 1 : 0}`;
    for (const p of peers) {
      const k = `${p}|${tag}`;
      if (room.pushed.has(k)) continue;
      room.pushed.add(k);
      this.fetch(`${String(p).replace(/(?<!\/)\/+$/, '')}/lock-set?round=${toHex(rid)}`, { method: 'POST', body: JSON.stringify(said), signal: AbortSignal.timeout(LOCK_SET_PEER_MS) })
        // a push that did not land is made again on the next call (ruling #2587: the contest must reach every seat before it settles)
        .then((r) => r.body && r.body.cancel && r.body.cancel()).catch(() => { room.pushed.delete(k); });
    }
  }

  /** Pull one peer (under LOCK_SET_PEER_MS): each peer on its own, so a slow one holds back no other. */
  async #pullOne(rid, p, room) {
    const k = String(p);
    if (room.pulling.has(k)) return room.pulling.get(k);
    const go = (async () => {
      try {
        const r = await this.fetch(`${k.replace(/(?<!\/)\/+$/, '')}/lock-set?round=${toHex(rid)}`, { signal: AbortSignal.timeout(LOCK_SET_PEER_MS) });
        if (!r.ok) { try { await r.body?.cancel(); } catch { /* gone */ } return; }
        // kanban #2706 (#1489 r4-gossip-3): read up to the bound, not whole and measured after - one peer streamed 96 MiB within
        // LOCK_SET_PEER_MS and every honest seat buffered it on every 150 ms pull (204 MiB held); past 256 KiB the stream is cancelled
        // (an answer with no stream - an injected stand-in - is read as it offers itself, still held to the bound)
        const text = r.body ? await textUpTo(r, LOCK_SET_ANSWER_MOST) : String(await r.text());
        if (text.length > LOCK_SET_ANSWER_MOST) return;
        this.take(rid, JSON.parse(text));
        room.answeredAt.set(k, this.#now());   // feedback #035: this peer answered (its certificate, if any, is taken)
      } catch { /* a peer that is down or slow says nothing */ }
    })().finally(() => { room.pulling.delete(k); room.pulledAt.set(k, Date.now()); });
    room.pulling.set(k, go);
    return go;
  }

  /** Pull every peer once, in parallel. */
  async pull(rid) {
    const room = this.#room(toHex(rid));
    await Promise.all((this.peersOf(rid) || []).map((p) => this.#pullOne(rid, p, room)));
  }

  /** One pass over a round: view, sign, assemble, gossip. Cheap when there is nothing to do. */
  async step(rid) {
    const c = this.roundOf(rid);
    if (!c) return null;
    const now = this.#now(), close = Number(c.entryCloseMs);
    if (now < close || this.certified(rid)) return this.certified(rid);
    if (now > close + LOCK_SET_WINDOW_MS + 2000) return null;   // past the window: nothing more forms (a late pull still may find a certificate)
    const committee = this.#committee(rid), threshold = this.#threshold(committee), room = this.#room(toHex(rid), c);
    const peers = this.peersOf(rid) || [];
    if (committee.includes(toHex(this.round.pubkey))) this.#ownView(rid, c, room);
    this.#signOnce(rid, c, committee, threshold, room);
    this.#assemble(rid, c, committee, threshold);
    this.#push(rid, peers, room);
    for (const p of peers) {
      if (room.pulling.has(String(p)) || Date.now() - (room.pulledAt.get(String(p)) || 0) < LOCK_SET_PULL_MS) continue;
      this.#pullOne(rid, p, room).then(() => {
        this.#signOnce(rid, c, committee, threshold, room); this.#assemble(rid, c, committee, threshold); this.#push(rid, peers, room);
      }).catch(() => {});
    }
    return this.certified(rid);
  }

  /**
   * The certificate for a decide: this seat's, else one pulled from the peers now; null when none stands anywhere it asked - or when the set is
   * CONTESTED (ruling #2587): two certificates over different sets, the round is VOID and every entry is signed VOID.
   */
  async settle(rid) {
    if (!this.certified(rid)) await this.pull(rid);
    // WHILE THE WINDOW IS OPEN, ASKED AGAIN (kanban #2914, measured 2026-11-17: in 7 of 64 two-entry RPS rounds some seats certified the set and
    // others signed every entry VOID - round 2efed1ea certified at seats 4-7 at close + 1.3 s, VOID at seats 1-3, no common result): a seat that
    // closed at the entry close pulled its peers once while they were still signing, found no certificate and kept VOID for good. Now, past the
    // close and until the window and its final 2 s are over (voidNow), the peers are asked again every LOCK_SET_PULL_MS.
    const c = this.roundOf(rid);
    while (c && !this.certified(rid) && !this.conflicted(rid) && this.#now() >= Number(c.entryCloseMs) && !this.voidNow(rid, c)) {
      await new Promise((ok) => setTimeout(ok, LOCK_SET_PULL_MS));
      await this.pull(rid);
    }
    return this.conflicted(rid) ? null : this.certified(rid);
  }
}
