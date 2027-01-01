// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SEAT'S PRESENCE BOOK (§5A.3 "Absent from its seatings", protocol 22, kanban #727): the seating certificates of a census's 24 h
// that this seat holds or gathered, the PRESENTs it holds, the absent claims of the censuses it holds, and its two jobs with them:
//
//   posting   the duty node, before it writes a census root into a grid, finds the absent (presence.js absentFrom): the window's
//             22 certificates it holds - for every node that looks absent it first asks every seat and the node's own door for that
//             node's PRESENTs and for the certificates they hold (GET /presence), so a node seen only at seatings this seat was not
//             drawn for is not left out - and attaches to its claim the 3 certificates that prove each absent node absent
//   checking  a seat reading a 22 census whose root is not the chain census's takes the claim held for that root (POST/GET /absent)
//             and checks every proof (presence.js checkAbsenceProof) against its own draw of the seatings named: a forged, short or
//             contradicted proof makes the census invalid here, as at every other seat and at the client. On top, as the owner ruled, a
//             seat refuses a census leaving out a node a window certificate it holds lists. A PRESENT or HEARTBEAT it holds does not
//             refuse one (kanban #8449): its sender chose who got it. Those keep a node in only where this seat posts
//
// ABSENCE ONLY WITH PROOF (the owner 2026-10-27): a node is left out only on threshold-signed certificates (seating.js SEEN), never on
// what the posting node says it collected.
//
// AND THE HEARTBEAT (kanban #727, the owner 2026-10-27): besides seatings, a round's heartbeat slot is a proof too (heartbeat.js) - a
// slot's certificate (hb_certs, made by heartbeat-agent.js or gathered) names every census node it did not hear missed, and a HEARTBEAT
// this seat held as a member (hb_beats) keeps the node in when this seat posts, as a PRESENT does. A proof's role is a seating's (game,
// settlement) or a slot's (heartbeat-0).
import { createHash } from 'node:crypto';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { seatingCloseMs, verifyPresent, decodePresent, decodeSeatingCertificate, SEATING_ROLES } from '../../arena-protocol/src/seating.js';
import { slotsForRole } from '../../arena-protocol/src/sortition.js';
import { tableAnchorOf } from '../../arena-protocol/src/known-game.js';
import { absentFrom, weightsOf, checkAbsenceProof, provenProof, missedAt, inWindow, ABSENCE_PROOF_SEATINGS } from '../../arena-protocol/src/presence.js';
import { heartbeatSlotOf, decodeHeartbeatCertificate, HEARTBEAT_ROLES, HEARTBEAT_SLOTS_PER_ROUND, HEARTBEAT_SPACING_MS } from '../../arena-protocol/src/heartbeat.js';
import { TYPE_HEARTBEAT_HEARD, networkOf } from '../../arena-protocol/src/constants.js';
import { dutyMarkerOf, dutyMarkerAmong, dayMarkersOf, dutyRoundStands, dutyPostingKey, isPrimaryOf, familyDutyItemsOf, legacyAppOf, DUTY_PROOF_ITEMS, DUTY_EMERGENCY_CAP, targetDay } from '../../arena-protocol/src/duty.js';
import { decodeManifest, encodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { TAG_SWITCH } from '../../arena-protocol/src/tag-switch.js';
import { parseTransaction, commitmentsOf } from '../../arena-protocol/src/tx.js';
import { seriesPublicationPayload } from '../../arena-protocol/src/series.js';
import { publicationPayload } from '../../arena-protocol/src/publication.js';
import { positionIn, branchIn } from '../../arena-protocol/src/partial-view.js';
import { roundsAfter } from './rounds-paged.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { warmCommitments, blockCommitments, commitmentsRead } from './roster.js';
import { timed } from './slow.js';

// THE DOOR'S SHARE OF PARSING (kanban #7936): the transactions of a block that carry a payload are found once per block and payload,
// so a later ask parses nothing and asks the store only for those
const carriersKept = new WeakMap();      // block object -> Map(payload -> indexes of the transactions that carry it)
function carriersOf(block, want) {
  let kept = carriersKept.get(block);
  if (!kept) carriersKept.set(block, kept = new Map());
  let got = kept.get(want);
  if (!got) {
    got = [];
    (block.transactions || []).forEach((raw, i) => {
      try { if (commitmentsOf(parseTransaction(raw)).some((p) => toHex(p) === want)) got.push(i); } catch { /* not a transaction */ }
    });
    kept.set(want, got);
  }
  return got;
}
/** Parses what a proof needs of this block and is not kept yet, one pass at a time while `pass()` allows one; false = it did not. */
function blockReadFor(block, want, pass) {
  if (!commitmentsRead(block) && !pass()) return false;
  if (!blockCommitments(block).has(want)) return true;
  if (!blockIndexKept.has(block) && !pass()) return false;
  if (!blockIndexOf(block).txids || carriersKept.get(block)?.has(want)) return true;
  if (!pass()) return false;
  carriersOf(block, want);
  return true;
}

// ONLY THE DUTY POSTINGS' ROUNDS PROVE (kanban #727, duty.js): a block's duty-marked transactions, read once per block object (the
// blocks are shared objects, main.js blockCache) - their txids, markers and OP_RETURN payloads - and every block's txids for a merkle branch.
// FROM 40 A FAMILY'S ITEMS PROVE TOO (ruling 12041 on kanban #3970): which item a marker names depends on the round it publishes (its game's
// family, duty.js familyDutyItemsOf), so every day-marked transaction is kept with its raw markers (`marks`); `marker` is the three apps' item.
const blockIndexKept = new WeakMap();
function blockIndexOf(block) {
  let got = blockIndexKept.get(block);
  if (got) return got;
  const txids = [], marked = [];
  try {
    (block.transactions || []).forEach((raw, i) => {
      const tx = parseTransaction(raw);
      txids.push(tx.txid);
      const marks = dayMarkersOf(tx);
      if (marks.length) marked.push({ i, position: positionIn(block, i), txid: toHex(tx.txid), marks, marker: dutyMarkerOf(tx), payloads: new Set(commitmentsOf(tx).map((p) => toHex(p))) });
    });
    got = { txids, marked };
  } catch { got = { txids: null, marked: [] }; }
  blockIndexKept.set(block, got);
  return got;
}
/** THE DAY'S PRIMARY OF AN EMERGENCY MARKER'S APP in a view's blocks (kanban #1348): { block, m } of the first confirmed, or null. */
function primaryIn(view, marker) {
  for (const block of view.blocks) { const m = blockIndexOf(block).marked.find((x) => x.marks.some((k) => isPrimaryOf(k, marker))); if (m) return { block, m }; }
  return null;
}

/** What a proof names: a seating's role, or a heartbeat slot's. */
/** The longest certificate, in hex characters, a claim carries (keepClaim). */
export const CLAIM_CERT_HEX_MAX = 200000;
const certFitsClaim = (bytes) => bytes.length * 2 <= CLAIM_CERT_HEX_MAX;

export const PROOF_ROLES = Object.freeze([...SEATING_ROLES, ...HEARTBEAT_ROLES]);
/** A round's earliest heartbeat slot closes this long before its seating does. */
const SLOTS_LEAD_MS = BigInt(HEARTBEAT_SLOTS_PER_ROUND - 1) * HEARTBEAT_SPACING_MS;

/** At most this many proofs one GET /presence answers per node (one stands; three survive a round this seat does not hold). */
export const PROOFS_PER_NODE = 3;
/** At most this many certificates one GET /presence answers (each names who was present at one seating). */
export const CERTS_PER_ANSWER = 256;
/** How far before the window a round may have been stored (series are posted up to ~2 days ahead). */
const STORED_LEAD_MS = 4 * 86400000;
const HEX64 = /^[0-9a-f]{64}$/;
// kanban #4576: the game manifests claims hand over (presence_manifests), at most this many held, the newest kept (each up to 100 KB)
const MANIFESTS_MOST = 512;
// kanban #4686: at most this many rounds' seating closes remembered (a stranger's invented round ids reach closeOf)
const CLOSES_KEPT = 16384;
// kanban #6104: a window is read ahead this many ms at a stretch, with the event loop given back this long in between
const WINDOW_SLICE_MS = 15;
const WINDOW_REST_MS = 5;
/** kanban #6104: a read that met seatings it could not draw yet (a starting seat's chain views still coming) is made again after this long. */
const WINDOW_SHORT_MS = 60000;
/** kanban #6104: this many windows read are kept - one per census height asked about. */
const WINDOWS_KEPT = 16;
const WINDOW_PAGE = 512;
/** kanban #6104: a single step of a sliced read longer than this is said by its name - it wants cutting. */
export const STEP_SAID_MS = 250;
// kanban #7936: the door's reading goes by time - at most this long at a stretch, the pause after it as long as it took and at least this long -
// and at most this many rounds wait for it
export const PROOF_SLICE_MS = 15;
const PROOF_REST_MS = 5;
export const PROOF_WAITING_MAX = 32;
const PROOF_CLOCK = Object.freeze({ now: () => performance.now(), later: (fn, ms) => { setTimeout(fn, ms).unref(); } });
/** kanban #6104: how long before a marker's day the rounds of its series are looked for, past the time they may be stored ahead (STORED_LEAD_MS). */
const SERIES_BACK_MS = 2 * 86400000;
/** kanban #6104: a caller that cannot wait reads at most this many rounds itself. */
const SERIES_INLINE = 512;
/** POST /presence: after this many PRESENTs of one body that do not verify, the rest is not read (kanban #4686, as #2699). */
export const BAD_PROOFS_PER_BODY = 8;

/** kanban #6104: the steps of a sliced read, by name - what ran before the step was given back. `rest`: the next one is long by itself, so the slice ends here. */
const STEP = Object.freeze(Object.fromEntries(Object.entries({
  roundIds: 'a page of round ids', roundClose: 'a round\'s close', block: 'a block of the chain view', census: 'a census', seed: 'a beacon checked against the view', cert: 'a certificate drawn and checked',
  presents: 'the PRESENTs of a seating', beats: 'the heartbeats', newRow: 'a row that came meanwhile', duty: 'a duty posting judged', seriesPage: 'a page of rounds by series', row: 'a row of the answer', taken: 'a proof handed over',
}).map(([k, name]) => [k, Object.freeze({ name, rest: k === 'census' || k === 'seed' })])));

/**
 * NOT USED HERE SINCE THE LINES WERE JOINED: the book reads only the rounds of a posting's days, in slices (seriesSteps below, kanban #6104).
 * A HELD ROUND OF A SERIES (kanban #1372): -> `roundOfSeries(sidHex)`, the first stored round of the series or null; the rounds' contracts
 * read once, by rowid, as they arrive. NOT DECODED where a kept series' id stands at a kept series' place, counted from the contract's end
 * (kanban #5530: a start decoded every stored contract here in one turn) - that row's series is known. Only a series' own creator can put
 * another series' id there on purpose, and hides only the own one. It rests on every stored series id being the hash of its
 * template, checked before a round is stored (series-writer.js, server.js `seriesRefusal`): so no id is a creator key someone already holds.
 */
export function seriesFirstRounds(db, { decode = decodeRoundContract } = {}) {
  const rounds = new Map(), places = new Set(); let lastRow = 0;
  const kept = (b) => {
    for (const back of places) if (b.length >= back && rounds.has(b.toString('hex', b.length - back, b.length - back + 32))) return true;
    return false;
  };
  return (sidHex) => {
    if (!rounds.has(sidHex)) {
      for (const r of roundsAfter(db, 'rowid, round_id, contract', lastRow)   /* kanban #3904: a page at a time */) {
        lastRow = r.rowid;
        try {
          const bytes = Buffer.from(r.contract.buffer, r.contract.byteOffset, r.contract.length);
          if (kept(bytes)) continue;
          const c = decode(new Uint8Array(r.contract));
          if (!(c.seriesId instanceof Uint8Array) || rounds.has(toHex(c.seriesId))) continue;
          rounds.set(toHex(c.seriesId), new Uint8Array(r.round_id));
          places.add(bytes.length - bytes.lastIndexOf(c.seriesId));
        } catch { /* not a round */ }
      }
    }
    return rounds.get(sidHex) || null;
  };
}

/** Checked certificates kept (about 3 KB each): three times the largest 24 h window seen on a live seat (about 20,500, 2026-12-27). */
export const PROVEN_KEPT_MAX = 60000;

export function presenceBook({ round, roster, verify, log = () => {}, closeOfRound = null, rootOfRound = null, slotsOfRound = null, creatorOf = null, manifestOf = null, proofClock = PROOF_CLOCK }) {
  // `closeOfRound(rid)`: a round's seating close (bigint) or null; `rootOfRound(rid)`: its census root (hex); `slotsOfRound(rid, role)`:
  // its seats - read off its stored contract unless handed in; `creatorOf(rid, contract)`: the creator's signature this seat holds of a
  // round (a series round: the series line's, over the series id; else the round's own), for GET /absent
  const db = round.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS presence_proofs (node TEXT NOT NULL, round_id BLOB NOT NULL, role TEXT NOT NULL, close_ms INTEGER NOT NULL,
      bytes BLOB NOT NULL, PRIMARY KEY (node, round_id, role));
    CREATE TABLE IF NOT EXISTS presence_certs (round_id BLOB NOT NULL, role TEXT NOT NULL, close_ms INTEGER NOT NULL, cert BLOB NOT NULL,
      PRIMARY KEY (round_id, role));
    CREATE TABLE IF NOT EXISTS absent_claims (root TEXT PRIMARY KEY, claim TEXT NOT NULL, kept_ms INTEGER NOT NULL);
    -- kanban #1367: what anyone posted for a root, kept beside the one that stood (absent_claims) - never in its place
    CREATE TABLE IF NOT EXISTS absent_offers (root TEXT NOT NULL, digest TEXT NOT NULL, claim TEXT NOT NULL, kept_ms INTEGER NOT NULL, PRIMARY KEY (root, digest));
  `);
  // kanban #3970: the manifests of the games proof rounds play, as claims hand them over (a seat need not host every listed game)
  db.exec('CREATE TABLE IF NOT EXISTS presence_manifests (game_id TEXT PRIMARY KEY, bytes BLOB NOT NULL, kept_ms INTEGER NOT NULL)');
  // THE OFFERS AND MANIFESTS HELD ARE BOUNDED ACROSS ROOTS AND GAMES (kanban #4576): POST /absent takes anyone's offer for any 32-byte root, and
  // a stranger naming a fresh root each time wrote up to BODY_MOST (8 MiB) a request into absent_offers - 16 per root, no bound across roots,
  // never pruned - until the disk filled. Each offer's size is kept beside it, and an index on (kept_ms, size) reads the totals without the text.
  if (!db.prepare('PRAGMA table_info(absent_offers)').all().some((c) => c.name === 'size')) {
    db.exec('ALTER TABLE absent_offers ADD COLUMN size INTEGER');
    db.exec('UPDATE absent_offers SET size = LENGTH(claim) WHERE size IS NULL');
  }
  db.exec('CREATE INDEX IF NOT EXISTS absent_offers_kept ON absent_offers (kept_ms, size)');
  db.exec('CREATE INDEX IF NOT EXISTS presence_manifests_kept ON presence_manifests (kept_ms)');
  // the seating agent's tables, so a seat with seating off reads empty ones
  db.exec(`
    CREATE TABLE IF NOT EXISTS seat_presents (round_id BLOB NOT NULL, role TEXT NOT NULL, node TEXT NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (round_id, role, node));
    CREATE TABLE IF NOT EXISTS seat_certs (round_id BLOB NOT NULL, role TEXT NOT NULL, cert BLOB NOT NULL, PRIMARY KEY (round_id, role));
    CREATE TABLE IF NOT EXISTS hb_beats (round_id BLOB NOT NULL, slot INTEGER NOT NULL, node TEXT NOT NULL, close_ms INTEGER NOT NULL, bytes BLOB NOT NULL,
      PRIMARY KEY (round_id, slot, node));
    CREATE TABLE IF NOT EXISTS hb_certs (round_id BLOB NOT NULL, slot INTEGER NOT NULL, close_ms INTEGER NOT NULL, cert BLOB NOT NULL,
      PRIMARY KEY (round_id, slot));
  `);
  // WHEN EACH PRESENT ARRIVED (kanban #1248, audit 3 CONSENSUS-3): a PRESENT carries no time, and one signed after the fact - handed to some seats only -
  // counted as "seen" there and refused, for good, a census root the others served. Only one this seat held before its seating's close counts as seen.
  for (const t of ['presence_proofs', 'seat_presents'])
    if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'received_ms')) db.exec(`ALTER TABLE ${t} ADD COLUMN received_ms INTEGER`);
  // THE WINDOW READS GO BY close_ms (kanban #5165, from #5163): presentsIn and proofsOf ask both tables for a window of seating closes, and
  // with no index on close_ms each pass scanned them whole (~32 % of a seat's sqlite time). The index carries the columns presentsIn reads,
  // so its hot pass is answered from the index alone; proofsOf finds its rows by it. Made at start, also on a store from before it.
  db.exec('CREATE INDEX IF NOT EXISTS presence_proofs_by_close ON presence_proofs (close_ms, received_ms, node, role, round_id)');
  db.exec('CREATE INDEX IF NOT EXISTS hb_beats_by_close ON hb_beats (close_ms, node)');
  // a round's PRESENTs, for the unused-round prune (kanban #6809): the key leads with the node, so each round's delete was a scan
  db.exec('CREATE INDEX IF NOT EXISTS presence_proofs_by_round ON presence_proofs (round_id)');
  const nowMs = () => (typeof round.now === 'function' ? Number(round.now()) : Date.now());

  // EACH STORED ROUND'S SEATING CLOSE, read once: null for a round that seats nothing of its own (a table's later rounds)
  const closes = new Map();
  let pinned = new Set();   // kanban #4890: the hex ids the last roundsIn walked - kept when the remembered answers are trimmed
  const roots = new Map();
  const contracts = new Map();
  // ONE OBJECT PER EQUAL VALUE, AS THE ROUND'S OWN KEPT CONTRACTS (kanban #5527, #927): the window walk keeps the decoded contracts of
  // every round of the last four days (~18,000+ pinned, #4890), each with its own copies of the network id, config hash, census root and
  // node keys - the store's interner shares them, as Round.contractOf does for the open rounds
  const shared = (c) => (c && round.interner && typeof round.interner.share === 'function' ? round.interner.share(c) : c);
  const closeOf = (rid) => {
    const h = toHex(rid);
    if (closes.has(h)) return closes.get(h);
    // BOUNDED (kanban #4686): takeProof now asks this before any signature check, so a stranger's invented round ids reach it; the
    // remembered answers are dropped and read again rather than grow without end
    // kanban #4890: the rounds of the last window walk stay (the return tick walks ~18,000 of them every 30 s; dropping them all at
    // 16,384 read and decoded every one again on each walk) - only the answers of other lookups are dropped, theirs with them
    if (closes.size >= CLOSES_KEPT + pinned.size) for (const k of closes.keys()) if (!pinned.has(k)) { closes.delete(k); roots.delete(k); contracts.delete(k); }
    if (closeOfRound) { const c = closeOfRound(rid); closes.set(h, c); roots.set(h, rootOfRound ? rootOfRound(rid) : null); return c; }
    let got = null, root = null;
    const row = round.get(rid);
    if (row) {
      try {
        const c = shared(decodeRoundContract(new Uint8Array(row.contract)));
        contracts.set(h, c);
        const anchor = tableAnchorOf(c);
        if (typeof c.startTimeMs === 'bigint' && !(anchor && !anchor.first)) got = seatingCloseMs(c);
        if (c.censusRoot instanceof Uint8Array) root = toHex(c.censusRoot);
      } catch { got = null; }
    }
    closes.set(h, got); roots.set(h, root);
    return got;
  };
  const rootOf = (rid) => { closeOf(rid); return roots.get(toHex(rid)) || null; };
  const slotsOf = (rid, role) => {
    if (slotsOfRound) return slotsOfRound(rid, role);
    closeOf(rid);
    const c = contracts.get(toHex(rid));
    return c ? slotsForRole(c, role) : null;
  };
  // a round whose seating closes in the window - or up to 10 min after it, for its heartbeat slots that close inside
  const storedFor = (w) => {
    const rids = db.prepare('SELECT round_id FROM rounds WHERE opened_ms > ?').all(Number(w.fromMs) - STORED_LEAD_MS).map((r) => new Uint8Array(r.round_id));
    pinned = new Set(rids.map((rid) => toHex(rid)));
    return rids;
  };
  const closesIn = (rid, w) => { const c = closeOf(rid); return c !== null && c > w.fromMs && c <= w.toMs + SLOTS_LEAD_MS; };
  const roundsIn = (w) => storedFor(w).filter((rid) => closesIn(rid, w));

  /**
   * THIS SEAT'S OWN DRAW OF A SEATING, with its seats and its close - or null (no such round here, or no draw yet). Drawn on the
   * round's census as its root commits (roster `asCommitted`): the census's own absent claim is not checked again here - its seated
   * checked it before they signed - so a claim's proofs never send a seat back through every earlier day.
   */
  const drawOf = (ridHex, role) => {
    let rid; try { rid = fromHex(ridHex); } catch { return null; }
    // A HEARTBEAT SLOT: its committee and the census it expects to beat, on the round's census as its root commits
    const j = heartbeatSlotOf(role);
    if (j !== null) {
      const c = roster.heartbeatCommitteeFor ? roster.heartbeatCommitteeFor(rid, j, { asCommitted: true }) : null;
      if (c && c.none) return { heartbeat: null, drawn: [], census: null, closeMs: 0n };     // no slots there: a wrong proof, for good
      if (!c || !c.ok) return null;
      return { heartbeat: j, drawn: c.committee.map((e) => toHex(e.pubkey)), census: c.census, closeMs: c.closeMs };
    }
    const closeMs = closeOf(rid);
    if (closeMs === null) return null;
    const slots = slotsOf(rid, role);
    if (!slots) return null;
    const c = roster.committeeFor(rid, role, { asCommitted: true });
    if (!c || !c.ok || !Array.isArray(c.drawn)) return null;
    return { drawn: c.drawn.map((e) => toHex(e.pubkey)), slots, closeMs };
  };

  // THE DRAWN OF A SEATING, KEPT ACROSS PASSES (kanban #5163, a seat's 30 s profile 2026-12-16 13:10Z: 91 % in absentForPosting, 43 % of it
  // drawing committees again): presentsIn asked drawOf for every PRESENT of the 24 h on every pass - three passes a posting, a posting per
  // game - and the roster's own committee cache (sized by the open rounds) never held a day of closed ones. A draw is fixed by the round's
  // census and its beacon seed; it is kept DRAWN_TTL_MS (a reorg past the beacon is read again after that), a refusal is never kept, and
  // only presentsIn reads it - a certificate or a note handed over is still checked against a fresh drawOf.
  const DRAWN_KEPT = 40000;
  const DRAWN_TTL_MS = 600000;
  const drawnKept = new Map();
  const nodeHexes = new Map();   // one string per node key: the kept sets share them
  const nodeHex = (k) => { let s = nodeHexes.get(k); if (s === undefined) { if (nodeHexes.size >= 8192) nodeHexes.clear(); nodeHexes.set(k, k); s = k; } return s; };
  const drawnSetOf = (ridHex, role) => {
    const k = `${ridHex}:${role}`, at = Date.now();
    const hit = drawnKept.get(k);
    if (hit && at - hit.at < DRAWN_TTL_MS) return hit.set;
    let d = null; try { d = drawOf(ridHex, role); } catch { d = null; }
    const set = d && Array.isArray(d.drawn) ? new Set(d.drawn.map(nodeHex)) : null;
    drawnKept.delete(k);
    if (set) {
      drawnKept.set(k, { at, set });
      if (drawnKept.size > DRAWN_KEPT) drawnKept.delete(drawnKept.keys().next().value);
    }
    return set;
  };

  /** A stored round's contract, decoded once; null for a round this seat does not hold. */
  const contractOf = (rid) => {
    const h = toHex(rid);
    if (contracts.has(h)) return contracts.get(h);
    let c = null;
    const row = round.get(rid);
    if (row) { try { c = shared(decodeRoundContract(new Uint8Array(row.contract))); } catch { c = null; } }
    if (contracts.size >= CLOSES_KEPT + pinned.size) for (const k of contracts.keys()) if (!pinned.has(k)) contracts.delete(k);   // kanban #4890: bounded too
    contracts.set(h, c);
    return c;
  };
  const viewOf = (rid, c) => {
    let view; try { view = roster.chainFor ? roster.chainFor({ contract: c, roundIdBytes: rid }) : null; } catch { view = null; }
    return view && Array.isArray(view.blocks) && !view.pending ? view : null;
  };
  const publicationPayloadOf = (rid, c) => toHex(c.seriesId instanceof Uint8Array ? seriesPublicationPayload(c.seriesId) : publicationPayload(rid));
  /**
   * IS THIS ROUND A DUTY POSTING'S (§5A.3, kanban #727; presence.js `dutyOf`): its publication - its series' for a series round - is a
   * duty-marked transaction of this seat's chain view, the day's first confirmed of that item and kind (duty.js dutyPostingsOf), and the
   * round stands by duty.js dutyRoundStands over its census as its root commits. { ok, rank } / { ok: false, why }; null while this seat
   * cannot read it yet (no such round, no chain view, no census). A round the seat can draw (drawOf) has its publication in the view.
   */
  // A HELD ROUND OF A SERIES (kanban #1372): the first stored, by rowid; the contracts read once.
  // ONLY THE ROUNDS A DUTY POSTING CAN BE JUDGED BY (kanban #6104): the first question read and decoded every round this seat ever stored in one go -
  // 967,114 on a copy of a seat's store, 20 s of the event loop. It is asked for one marker's day, and dutyRoundStands takes no round that starts on another day: so
  // the rounds stored from SERIES_BACK_MS and the storing lead before that day are read, a page a step. A series held only from before is as
  // one not held: neither stands.
  const seriesRounds = new Map();       // series id hex -> { rid, n } the lowest rowid seen
  let seriesRow = 0, seriesFrom = Infinity;   // read: every round stored (opened_ms) from seriesFrom on, up to rowid seriesRow
  const noteSeries = (n, rid, bytes) => {
    try {
      const c = decodeRoundContract(new Uint8Array(bytes));
      if (!(c.seriesId instanceof Uint8Array)) return;
      const h = toHex(c.seriesId), had = seriesRounds.get(h);
      if (!had || n < had.n) seriesRounds.set(h, { rid: new Uint8Array(rid), n });
    } catch { /* not a round */ }
  };
  const seriesNeedOf = (slot) => targetDay(slot).startMs - SERIES_BACK_MS - STORED_LEAD_MS;
  function* seriesSteps(fromMs) {
    const page = 128;
    if (fromMs < seriesFrom) {
      const until = seriesFrom, top = seriesFrom === Infinity ? newestRow('rounds') : seriesRow;
      for (let at = [fromMs, 0], rows; ;) {
        rows = db.prepare(`SELECT rowid AS n, round_id, contract, opened_ms FROM rounds WHERE (opened_ms, rowid) >= (?, ?) AND opened_ms < ? ORDER BY opened_ms, rowid LIMIT ${page}`)
          .all(...at, until === Infinity ? Number.MAX_SAFE_INTEGER : until);
        for (const r of rows) { noteSeries(Number(r.n), r.round_id, r.contract); at = [Number(r.opened_ms), Number(r.n) + 1]; }
        yield STEP.seriesPage;
        if (rows.length < page) break;
      }
      seriesFrom = Math.min(seriesFrom, fromMs); seriesRow = Math.max(seriesRow, top);
    }
    for (let at = seriesRow, rows; ;) {
      rows = db.prepare(`SELECT rowid AS n, round_id, contract FROM rounds WHERE rowid > ? ORDER BY rowid LIMIT ${page}`).all(at);
      for (const r of rows) { at = Number(r.n); noteSeries(at, r.round_id, r.contract); }
      seriesRow = Math.max(seriesRow, at);
      if (rows.length < page) return;
      yield STEP.seriesPage;
    }
  }
  /** How many rounds seriesSteps(fromMs) would read, counted to SERIES_INLINE + 1 at most. */
  const seriesLeft = (fromMs) => (fromMs < seriesFrom
    ? Number(db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM rounds WHERE opened_ms >= ? AND opened_ms < ? LIMIT ${SERIES_INLINE + 1})`).get(fromMs, seriesFrom === Infinity ? Number.MAX_SAFE_INTEGER : seriesFrom).n) : 0)
    + (seriesFrom === Infinity ? 0 : Number(db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM rounds WHERE rowid > ? LIMIT ${SERIES_INLINE + 1})`).get(seriesRow).n));
  let seriesNeedNow = null;             // from when on the judging that runs now needs them
  let seriesReading = null;             // the read a caller that could not wait set off
  const readSeriesSoon = (fromMs) => {
    if (seriesReading) return;
    seriesReading = sliced('presence series', seriesSteps(fromMs)).catch((e) => log(`[presence] the rounds' series were not read: ${e.message}`)).finally(() => { seriesReading = null; });
  };
  // A ROUND'S FAMILY ITEMS (kanban #3970, ruling 12041): from 40 its game's family's day items, read off its manifest - this seat's hosted
  // one (`manifestOf(gameIdHex)`), else one a claim handed over (presence_manifests); below 40 none. Undefined: a 40 round whose manifest is
  // held nowhere here (asked again later).
  const families = new Map();
  const heldManifest = (gidHex) => {
    let m = null; try { m = manifestOf ? manifestOf(gidHex) : null; } catch { m = null; }
    if (m) return m;
    const r = db.prepare('SELECT bytes FROM presence_manifests WHERE game_id = ?').get(gidHex);
    if (!r) return null;
    try { return decodeManifest(new Uint8Array(r.bytes)); } catch { return null; }
  };
  const familyOf = (c) => {
    if (!(Number(c.protocolVersion) >= TWO_ZERO_VERSION) || !(c.gameId instanceof Uint8Array)) return null;
    const gid = toHex(c.gameId);
    if (families.has(gid)) return families.get(gid);
    const m = heldManifest(gid);
    if (!m) return undefined;
    const f = familyDutyItemsOf(m);
    families.set(gid, f);
    return f;
  };
  // THE LEGACY APP A 40 ROUND'S GAME IS (kanban #4704): `updown` | `rps` | `nextblock` by its held manifest's name and developer key (duty.js
  // legacyAppOf), null for any other family; undefined while its manifest is held nowhere here. Only that app's rounds carry its `<app>-day` items.
  const legacies = new Map();
  const legacyOf = (c) => {
    const gid = toHex(c.gameId);
    if (legacies.has(gid)) return legacies.get(gid);
    const m = heldManifest(gid);
    if (!m) return undefined;
    let app = null; try { app = legacyAppOf(m.gameName, toHex(m.gameDevPubkey)) || null; } catch { app = null; }
    legacies.set(gid, app);
    return app;
  };
  /** The signed manifest of a game, hex, for a claim to hand over (GET /absent `manifests`) - or null. */
  const manifestHexOf = (gidHex) => {
    const m = heldManifest(String(gidHex).toLowerCase());
    if (!m) return null;
    try { return toHex(encodeManifest(m)); } catch { return null; }
  };
  /** Keep a manifest a claim hands over: only by its own id (gameIdOf). */
  const takeManifest = (gidHex, hex) => {
    const gid = String(gidHex || '').toLowerCase();
    if (!HEX64.test(gid) || typeof hex !== 'string' || !/^([0-9a-f]{2})+$/i.test(hex) || hex.length > 200000) return false;
    if (families.has(gid) || db.prepare('SELECT 1 FROM presence_manifests WHERE game_id = ?').get(gid)) return true;
    let m; try { m = decodeManifest(fromHex(hex.toLowerCase())); } catch { return false; }
    let id; try { id = toHex(gameIdOf(m)); } catch { return false; }
    if (id !== gid) return false;
    db.prepare('INSERT OR IGNORE INTO presence_manifests (game_id, bytes, kept_ms) VALUES (?, ?, ?)').run(gid, Buffer.from(fromHex(hex.toLowerCase())), Date.now());
    // kanban #4576: at most MANIFESTS_MOST held, the newest kept (one read already is cached in `families`; a claim hands it over again)
    db.prepare(`DELETE FROM presence_manifests WHERE rowid IN (SELECT rowid FROM presence_manifests ORDER BY kept_ms DESC, rowid DESC LIMIT -1 OFFSET ${MANIFESTS_MOST})`).run();
    return true;
  };
  // A MARKED TRANSACTION'S DUTY MARKER AS ROUND `c` READS IT: the three apps' items, and from 40 its family's. Null: none; undefined: a marker
  // the three apps do not name on a 40 round whose manifest is not held here - not judged yet.
  const markerFor = (m, c, onlyKey = null) => {
    const marks = onlyKey ? m.marks.filter((k) => dutyPostingKey(k) === onlyKey) : m.marks;
    const f = familyOf(c);
    if (f === undefined) return marks.some((k) => !DUTY_PROOF_ITEMS[k.tag]) ? undefined : dutyMarkerAmong(marks);
    // kanban #4704: a family item whose 4-byte tag a game author ground onto a legacy app's `<app>-day` tag (familyDutyItemsOf skips it, the
    // poster still writes it) is no legacy marker on that family's round - a legacy item marks only that app's own rounds
    if (f instanceof Map && marks.some((k) => DUTY_PROOF_ITEMS[k.tag])) {
      const app = legacyOf(c);
      return dutyMarkerAmong(marks.filter((k) => !DUTY_PROOF_ITEMS[k.tag] || DUTY_PROOF_ITEMS[k.tag].app === app), f);
    }
    return dutyMarkerAmong(marks, f);
  };
  // does a marked transaction stand as `want`'s day posting: true / false, null while its round's census cannot be read here. KANBAN #4704: the
  // key (day, 4-byte tag, kind) is shared by any item a game author grinds onto the same tag, so the earlier marker must read as the SAME item
  // (each round against its own family), and a legacy item on a 40 round only on that app's own round - another family's posting never takes
  // the place of this family's day posting.
  function* standsAsPosting(view, m, key, want) {
    for (const hex of m.payloads) {
      if (hex.length !== 72 || !hex.startsWith('41524e')) continue;
      const kind = hex.slice(6, 8), id = hex.slice(8);
      if (kind === '53') { seriesNeedNow = seriesNeedOf(want.slot); if (seriesLeft(seriesNeedNow)) { yield STEP.seriesPage; yield* seriesSteps(seriesNeedOf(want.slot)); } }
      const rid = kind === '52' ? fromHex(id) : kind === '53' ? (seriesRounds.get(id) || {}).rid : null;
      if (!rid) continue;
      const c = contractOf(rid);
      if (!c || toHex(fromHex(publicationPayloadOf(rid, c))) !== hex) continue;
      const marker = markerFor(m, c, key);
      if (marker === undefined) return null;
      if (!marker) continue;
      if (marker.item !== want.item) continue;
      if (!marker.family && Number(c.protocolVersion) >= TWO_ZERO_VERSION && c.gameId instanceof Uint8Array) {
        const app = legacyOf(c);
        if (app === undefined) return null;
        if (app !== marker.app) continue;
      }
      yield STEP.census;
      const census = roster.censusFor(rid, null, { asCommitted: true });
      yield STEP.census;
      if (!census || !census.ok) return null;
      const st = dutyRoundStands({ contract: c, marker, orderEntries: census.entries, sw: TAG_SWITCH[networkOf(c.networkId)] || null,
        primaryConfirmed: marker.emergency ? !!primaryIn(view, marker) : null });
      if (st && st.ok) return true;
    }
    return false;
  }
  // how many marked transactions of `pub`'s day, item and kind confirmed before it stand (null: one cannot be judged yet)
  function* earlierStanding(view, pub, marker) {
    const key = dutyPostingKey(marker);
    let n = 0;
    for (const block of view.blocks) for (const m of blockIndexOf(block).marked) {
      if (m.txid === pub.txid) return n;
      if (!m.marks.some((k) => dutyPostingKey(k) === key)) continue;
      const st = yield* standsAsPosting(view, m, key, marker);
      if (st === null) return null;
      if (st) n++;
    }
    return n;
  }
  // THE ANSWERS KEPT, BY THE ID'S BYTES (kanban #5836): keyed by the id's first 30 bits (a small integer; ids are hashes), each entry holding its id,
  // so `dutyOfId` looks a round up in a packed id list without making a hex string for each. `dutyOf` (hex) reads the same entries, and finds an
  // entry again by the hex string it asked with first, as before. An answer is kept once judged (null - not yet - is not kept), the oldest go first.
  const dutyKept = new Map();
  const dutyByHex = new Map();
  let dutyKeptN = 0;
  const DUTY_KEPT_MAX = 20000;
  const keyAt = (b, at) => (b[at] << 22) | (b[at + 1] << 14) | (b[at + 2] << 6) | (b[at + 3] >> 2);
  const sameId = (id, b, at, len) => {
    if (id.length !== len) return false;
    for (let j = 0; j < len; j++) if (id[j] !== b[at + j]) return false;
    return true;
  };
  const keptAt = (b, at, len) => {
    const list = dutyKept.get(keyAt(b, at));
    if (list) for (const e of list) if (sameId(e.id, b, at, len)) return e;
    return null;
  };
  const keep = (rid, answer) => {
    const e = { id: rid, answer, hex: null };
    const k = keyAt(rid, 0);
    const list = dutyKept.get(k);
    if (list) list.push(e); else dutyKept.set(k, [e]);
    if (++dutyKeptN > DUTY_KEPT_MAX) {
      const [k0, l0] = dutyKept.entries().next().value;
      dutyKept.delete(k0); dutyKeptN -= l0.length;
      for (const x of l0) if (x.hex !== null) dutyByHex.delete(x.hex);
    }
    return e;
  };
  /** Is the round with this hex id a duty posting's: { ok, why, rank } (dutyRoundStands), or null while it cannot be judged here. */
  const dutyOf = (ridHex) => {
    const h = dutyByHex.get(ridHex);
    if (h) return h.answer;
    let rid; try { rid = fromHex(ridHex); } catch { return { ok: false, why: 'that is no round id' }; }
    let e = keptAt(rid, 0, rid.length);
    if (!e) {
      const answer = judgeDuty(rid);
      if (answer === null) return null;
      e = keep(rid, answer);
    }
    if (e.hex === null) { e.hex = ridHex; dutyByHex.set(ridHex, e); }
    return e.answer;
  };
  /** dutyOf as steps (kanban #6104), for a read in slices: it waits for what dutyOf answers "not yet" to. */
  function* dutySteps(ridHex) {
    const rid = fromHex(ridHex), had = keptAt(rid, 0, rid.length);
    if (had) return had.answer;
    const answer = yield* judgeSteps(rid);
    if (answer !== null && !keptAt(rid, 0, rid.length)) keep(rid, answer);
    return answer;
  }
  /** The same answer as `dutyOf` for the 32-byte round id at `at` of `bytes` (a Buffer or Uint8Array), without a hex string (kanban #5836). */
  const dutyOfId = (bytes, at = 0) => {
    const e = keptAt(bytes, at, 32);
    if (e) return e.answer;
    // a plain copy of its own: what is kept never holds a view into the caller's buffer
    const rid = Uint8Array.from(bytes.subarray(at, at + 32));
    const answer = judgeDuty(rid);
    if (answer !== null) keep(rid, answer);
    return answer;
  };
  /** Is this round a duty posting's, as steps (kanban #6104): what it reads of the store and of censuses is given back in between. Null: not yet. */
  function* judgeSteps(rid) {
    const c = contractOf(rid);
    if (!c) return null;
    const view = viewOf(rid, c);
    if (!view) return null;
    const want = publicationPayloadOf(rid, c);
    let pub = null;
    for (const block of view.blocks) { const m = blockIndexOf(block).marked.find((x) => x.payloads.has(want)); if (m) { pub = m; break; } }
    let answer;
    // THE DAY'S FIRST CONFIRMED POSTING COUNTS AMONG THOSE THAT STAND (kanban #1372, audit 2 #1204 FED-C3; §5A.3 note (7): a marker anyone can write
    // "for proofs counts for nothing"): an earlier marked transaction of the same day, item and kind takes the place only when it publishes a round
    // or series this seat holds and that round stands as a duty round - a bare marker, or one beside a self-posted series, never does. Null (not yet)
    // while an earlier one cannot be judged here.
    const marker = pub ? markerFor(pub, c) : null;
    if (marker === undefined) return null;
    // a round that starts on another day than its marker's stands for nothing, whatever was posted before it (kanban #6104: asked first)
    if (marker) { const day = targetDay(marker.slot), start = Number(c.startTimeMs); if (!(start >= day.startMs && start < day.endMs)) return dutyRoundStands({ contract: c, marker, orderEntries: [] }); }
    const earlier = marker ? yield* earlierStanding(view, pub, marker) : 0;
    if (earlier === null) return null;
    if (!marker) answer = { ok: false, why: 'its publication carries no duty marker: not a duty posting, so no proof' };
    else if (earlier >= (marker.emergency ? DUTY_EMERGENCY_CAP : 1)) {
      answer = { ok: false, why: `its publication is not the day's first confirmed ${marker.item} ${marker.kind === 'B' ? 'backup' : 'posting'}`
        + `${marker.emergency ? ` (the first ${DUTY_EMERGENCY_CAP} count)` : ''}: a later duplicate proves nothing` };
    } else {
      yield STEP.census;
      const census = roster.censusFor(rid, null, { asCommitted: true });
      yield STEP.census;
      if (!census || !census.ok) return null;
      answer = dutyRoundStands({ contract: c, marker, orderEntries: census.entries, sw: TAG_SWITCH[networkOf(c.networkId)] || null,
        primaryConfirmed: marker.emergency ? !!primaryIn(view, marker) : null });
    }
    return answer;
  }
  // FOR A CALLER THAT CANNOT WAIT (kanban #6104): judged at once, unless it takes more rounds read than SERIES_INLINE - then they are read in slices
  // and the answer is not yet
  const judgeDuty = (rid) => {
    const steps = judgeSteps(rid);
    for (let step = steps.next(); ; step = steps.next()) {
      if (step.done) return step.value;
      if (step.value === STEP.seriesPage) {
        const from = seriesNeedNow;
        if (from !== null && seriesLeft(from) > SERIES_INLINE) { readSeriesSoon(from); steps.return(); return null; }
      }
    }
  };
  // THE DOOR READS ON BY ITSELF (kanban #7936): one reader for the whole node, working off a list of waiting rounds, in turn, one slice of
  // PROOF_SLICE_MS each, and then the loop is free again. It rests when the list is empty; at shutdown the list is emptied.
  const proofWaiting = new Map();      // round hex -> { rid, c, want, view, at }, the next one first
  let proofReading = false, proofStopped = null;
  const readSlice = () => {
    if (proofStopped?.()) { proofWaiting.clear(); proofReading = false; return; }
    const [hex, w] = proofWaiting.entries().next().value;
    proofWaiting.delete(hex);
    const from = proofClock.now();
    try {
      const view = viewOf(w.rid, w.c);
      if (view) {                      // no view: the round is out
        if (view !== w.view) { w.view = view; w.at = 0; }      // a replaced view is read anew
        while (w.at < view.blocks.length) {
          blockReadFor(view.blocks[w.at], w.want, () => true);
          w.at++;
          if (proofClock.now() - from >= PROOF_SLICE_MS) break;
        }
        if (w.at < view.blocks.length) proofWaiting.set(hex, w);   // behind all others
      }
    } catch (e) { log(`[publication] reading on stopped for round ${hex.slice(0, 16)}: ${e.message}`); }
    if (proofWaiting.size) proofClock.later(readSlice, Math.max(PROOF_REST_MS, proofClock.now() - from));
    else proofReading = false;
  };
  /** A round not read through waits for the reader, one place each; a full list takes none, the next ask tries again. */
  const readProofLater = (rid, c, view, want, stopped, took) => {
    const hex = toHex(rid);
    proofStopped = stopped;
    if (!proofWaiting.has(hex) && proofWaiting.size < PROOF_WAITING_MAX) proofWaiting.set(hex, { rid, c, want, view, at: 0 });
    if (proofReading) return;
    proofReading = true;
    proofClock.later(readSlice, Math.max(PROOF_REST_MS, took));
  };
  /** A round's publication (its series' for a series round) with its merkle branch, for a client to prove: { transaction, branch, position } or null.
   * `signed` (Round#seriesPublicationRule): the first one its creator signed, whoever posted a copy before it (kanban #7936); none signed = the first.
   * `newBlocks` (the door, kanban #7936): blocks not parsed yet are parsed for at most PROOF_SLICE_MS in one call, and not at all while a round
   * waits for the reader; what is not ready then is { reading: true } and is read on without a further call (`stopped` = the node is shutting
   * down). Without it, all of them. */
  const publicationProofOf = (ridHex, signed = null, { newBlocks = false, stopped = null } = {}) => {
    let first = null;
    let rid; try { rid = fromHex(ridHex); } catch { return null; }
    let c = contractOf(rid);
    // a null kept from before the round was held is read anew (kanban #7936)
    if (!c && round.get(rid)) { contracts.delete(toHex(rid)); c = contractOf(rid); }
    if (!c) return null;
    const view = viewOf(rid, c);
    // a view not read yet is no "not published": the door says it is still reading (kanban #7936)
    if (!view) return newBlocks ? { reading: true } : null;
    const want = publicationPayloadOf(rid, c);
    const from = newBlocks ? proofClock.now() : 0;
    const busy = !!newBlocks && proofReading;      // the reader has the loop's share: this call parses nothing
    const pass = () => !newBlocks || (!busy && proofClock.now() - from < PROOF_SLICE_MS);
    for (const block of view.blocks) {
      // passed over by its kept payload set: only a block that holds the round's payload has its transactions parsed (kanban #7936)
      if (!blockReadFor(block, want, pass)) { readProofLater(rid, c, view, want, stopped, proofClock.now() - from); return { reading: true }; }
      if (!blockCommitments(block).has(want)) continue;
      const ix = blockIndexOf(block);
      if (!ix.txids) continue;
      const carriers = carriersOf(block, want);
      // a partial block (the seat's index, kanban #925) answers its kept position and branch
      const proof = (i) => ({ transaction: toHex(block.transactions[i]), position: positionIn(block, i), branch: branchIn(block, i, ix.txids).map(toHex) });
      const i = ix.marked.find((x) => x.payloads.has(want))?.i ?? carriers[0] ?? -1;
      if (i < 0) continue;
      if (!signed) return proof(i);
      first ||= proof(i);
      const own = carriers.find((k) => signed(toHex(ix.txids[k])));
      if (own !== undefined) return proof(own);
    }
    return first;
  };
  /** AN EMERGENCY ROUND'S DAY PRIMARY, for a client to prove (kanban #1348): { transaction, branch, position } of the first confirmed primary of the
   * day and app its publication marks, or null - no such primary in this seat's view, or not an emergency round. */
  const primaryProofOf = (ridHex) => {
    let rid; try { rid = fromHex(ridHex); } catch { return null; }
    const c = contractOf(rid);
    if (!c) return null;
    const view = viewOf(rid, c);
    if (!view) return null;
    const want = publicationPayloadOf(rid, c);
    let pub = null;
    for (const block of view.blocks) { const m = blockIndexOf(block).marked.find((x) => x.payloads.has(want)); if (m) { pub = m; break; } }
    const marker = pub ? markerFor(pub, c) : null;
    if (!marker || !marker.emergency) return null;
    const got = primaryIn(view, marker);
    if (!got) return null;
    const ix = blockIndexOf(got.block);
    if (!ix.txids) return null;
    return { transaction: toHex(got.block.transactions[got.m.i]), position: positionIn(got.block, got.m.i), branch: branchIn(got.block, got.m.i, ix.txids).map(toHex) };
  };
  /** The creator's signature this seat holds of a round, hex - or null. */
  const creatorSignatureOf = (ridHex) => {
    if (!creatorOf) return null;
    let rid; try { rid = fromHex(ridHex); } catch { return null; }
    const c = contractOf(rid);
    if (!c) return null;
    let sig = null; try { sig = creatorOf(rid, c); } catch { sig = null; }
    return sig instanceof Uint8Array && sig.length === 64 ? toHex(sig) : null;
  };

  /** A certificate this seat holds for a seating: its own (seat_certs) or one gathered (presence_certs). */
  const heldCert = (rid, role) => {
    const j = heartbeatSlotOf(role);
    if (j !== null) { const h = db.prepare('SELECT cert FROM hb_certs WHERE round_id = ? AND slot = ?').get(rid, j); return h ? new Uint8Array(h.cert) : null; }
    const r = db.prepare('SELECT cert FROM seat_certs WHERE round_id = ? AND role = ?').get(rid, role)
      || db.prepare('SELECT cert FROM presence_certs WHERE round_id = ? AND role = ?').get(rid, role);
    return r ? new Uint8Array(r.cert) : null;
  };
  // A CERTIFICATE IS CHECKED ONCE per its bytes: its signatures do not change. ROOM FOR MORE THAN ONE 24 H WINDOW (kanban #7768): with a
  // window over the bound the oldest went first, the read of the window took them in that order, and every read checked them all again
  // (measured: 20,400 certificates, 285,600 signature checks at every read, the heap 49 MB higher a read; 19,600: none after the first)
  const proven = new Map();
  const provenOf = (rid, role) => {
    const bytes = heldCert(rid, role);
    if (!bytes) return null;
    const key = `${toHex(rid)}:${role}:${bytes.length}:${toHex(bytes.subarray(bytes.length - 32))}`;
    if (proven.has(key)) return proven.get(key).seating;
    const d = drawOf(toHex(rid), role);
    if (!d) return null;          // not drawable yet: asked again next time
    const got = provenProof(bytes, { roundId: rid, role, d, verify });
    const s = got.ok ? got.seating : null;
    proven.set(key, { seating: s, view: viewKeyOf(contractOf(rid)) });   // kanban #6104: let go when that view's chain changes
    if (proven.size > PROVEN_KEPT_MAX) proven.delete(proven.keys().next().value);
    return s;
  };

  /**
   * THE 24 H READ IN SLICES (kanban #6104). A posting, GET /presence and the check of a claim read every seating of the 24 h: each round's
   * contract, each certificate drawn again with its signatures checked, the draws of the PRESENTs, the duty postings of the view. What was checked
   * is kept, but only in this process, so the first of them after a start read all of it in one hold of the event loop. Measured on the live
   * seats 2026-12-20 to 12-22: 64 to 191 s, and the seat answered nobody. Now it is read here, WINDOW_SLICE_MS at a time, by one read at a
   * time that every asker of the window shares; seatingsIn and presentsIn give the same answer in one go.
   *
   * THE ANSWER IS THAT OF THE MOMENT THE READ ENDS: rows written meanwhile (certificates, PRESENTs, heartbeats, rounds) are read last, by rowid, until
   * a pass finds none; and a view whose chain changed under it (a reorganisation past the view's end) lets go what was drawn on it and the
   * read starts again. { w, rids, seatings: Map `${roundId}:${role}` -> seating, presents: Set, duty: Map of dutyOf's answers, missing, at }.
   */
  const viewTips = new Map();           // view key -> { height, hash } of the last block it was drawn on
  const viewKeyOf = (c) => (c ? `${c.censusHeight}:${c.committeeTimeMs}:${c.censusConfirmations}` : '-');
  const hashAt = (view, height) => { const b = view.blocks[height - view.firstHeight]; return b && b.header instanceof Uint8Array ? toHex(blockHashOf(b.header)) : null; };
  /** Does the view of this round still hold the chain it was last read on? One that only grew does. If not, what was drawn on it is let go. */
  function viewStands(rid, c) {
    const view = c ? viewOf(rid, c) : null;
    if (!view || !view.blocks.length) return true;
    const key = viewKeyOf(c), had = viewTips.get(key), height = view.firstHeight + view.blocks.length - 1;
    const stands = !had || hashAt(view, had.height) === had.hash;
    if (!had && viewTips.size >= 1024) viewTips.delete(viewTips.keys().next().value);
    if (!had || !stands || had.height !== height) viewTips.set(key, { height, hash: hashAt(view, height) });
    if (stands) return true;
    for (const [k, x] of proven) if (x.view === key) proven.delete(k);
    drawnKept.clear(); dutyKept.clear(); dutyByHex.clear(); dutyKeptN = 0;
    log(`[presence] the chain of view ${key} changed: its seatings are drawn again`);
    return false;
  }
  const NEW_ROWS = ['rounds', 'seat_certs', 'presence_certs', 'hb_certs', 'seat_presents', 'presence_proofs', 'hb_beats'];
  const newestRow = (t) => Number(db.prepare(`SELECT MAX(rowid) AS m FROM ${t}`).get().m || 0);
  function takeSeating(r, rid, role) {
    const s = provenOf(rid, role), key = `${toHex(rid)}:${role}`;
    if (s && inWindow(r.w, s.closeMs)) { r.seatings.set(key, s); return s; }
    r.seatings.delete(key);
    if (!s && heldCert(rid, role) && !drawOf(toHex(rid), role)) r.missing++;
    return null;
  }
  function takePresents(r, ridHex, role, list) {
    if (!list.length) return;
    const d = drawnSetOf(ridHex, role);
    if (d === null) r.missing++;
    for (const node of list) if (d === null || !d.has(node)) r.presents.add(node);
  }
  function* readRound(r, rid) {
    const h = toHex(rid), c = contractOf(rid), close = closeOf(rid);
    const vk = viewKeyOf(c);
    if (c && !r.views.has(vk)) {
      const view = viewOf(rid, c);
      if (view) {
        r.views.set(vk, { rid, c });
        viewStands(rid, c);               // changed since an earlier read: nothing of this one was drawn on it yet
        for (const block of view.blocks) { warmCommitments(block); blockIndexOf(block); yield STEP.block; }
      }
    }
    // the first draw of a series reads its census and checks its beacon against every header of the view: each a slice of its own
    const drawKey = c ? `${c.seriesId instanceof Uint8Array ? toHex(c.seriesId) : h}:${vk}` : null;
    if (drawKey && !r.draws.has(drawKey)) {
      r.draws.add(drawKey);
      if (typeof roster.censusFor === 'function') { yield STEP.census; try { roster.censusFor(rid, null, { asCommitted: true }); } catch { /* as below */ } yield STEP.census; }
      if (typeof roster.seedFor === 'function') { yield STEP.seed; try { roster.seedFor(rid, c); } catch { /* as below */ } yield STEP.seed; }
    }
    for (const role of PROOF_ROLES) { takeSeating(r, rid, role); yield STEP.cert; }
    const by = new Map();
    for (const x of db.prepare('SELECT node, role, received_ms FROM seat_presents WHERE round_id = ?').all(rid))
      if (x.received_ms === null || close === null || Number(x.received_ms) <= Number(close)) (by.get(x.role) || by.set(x.role, []).get(x.role)).push(x.node);
    for (const [role, list] of by) { takePresents(r, h, role, list); yield STEP.presents; }
  }
  const inTime = 'close_ms > ? AND close_ms <= ?';
  function* readAll(r) {
    const { w } = r, from = Number(w.fromMs), to = Number(w.toMs);
    for (const t of NEW_ROWS) r.marks[t] = newestRow(t);
    const rids = [];
    for (let at = [from - STORED_LEAD_MS, Number.MAX_SAFE_INTEGER], rows; ; ) {
      rows = db.prepare(`SELECT rowid AS n, round_id, opened_ms FROM rounds WHERE (opened_ms, rowid) > (?, ?) ORDER BY opened_ms, rowid LIMIT ${WINDOW_PAGE}`).all(...at);
      for (const x of rows) { rids.push(new Uint8Array(x.round_id)); at = [Number(x.opened_ms), Number(x.n)]; }
      yield STEP.roundIds;
      if (rows.length < WINDOW_PAGE) break;
    }
    pinned = new Set(rids.map((rid) => toHex(rid)));
    yield STEP.roundIds;
    for (const rid of rids) { if (closesIn(rid, w)) r.rids.push(rid); yield STEP.roundClose; }
    // the rounds a duty posting of these days may be judged by, before the first is
    yield* seriesSteps(from - 2 * SERIES_BACK_MS - STORED_LEAD_MS);
    for (const rid of r.rids) { yield* readRound(r, rid); }
    for (let at = [from, Number.MAX_SAFE_INTEGER], rows; ;) {
      rows = db.prepare(`SELECT rowid AS n, round_id, role, node, close_ms, received_ms FROM presence_proofs WHERE (close_ms, rowid) > (?, ?) AND close_ms <= ? ORDER BY close_ms, rowid LIMIT ${WINDOW_PAGE}`).all(...at, to);
      for (const x of rows) {
        at = [Number(x.close_ms), Number(x.n)];
        if (x.received_ms === null || x.received_ms <= x.close_ms) takePresents(r, toHex(new Uint8Array(x.round_id)), x.role, [x.node]);
        yield STEP.presents;
      }
      if (rows.length < WINDOW_PAGE) break;
    }
    for (const x of db.prepare(`SELECT DISTINCT node FROM hb_beats WHERE ${inTime}`).all(from, to)) r.presents.add(x.node);
    yield STEP.beats;
  }
  /** What was written since the read's last row of each table; the newest row again too (one replaced in place takes its number). Ends once a whole pass finds none. */
  function* readNew(r, { duty = true } = {}) {
    if (duty) for (const [h, a] of r.duty) if (a === null) r.duty.delete(h);   // not judged yet then: asked again
    const { w } = r, from = Number(w.fromMs), to = Number(w.toMs);
    for (let more = true; more;) {
      more = false;
      for (const t of NEW_ROWS) {
        const cols = t === 'rounds' ? 'round_id, opened_ms' : t === 'hb_certs' ? 'round_id, slot' : t.endsWith('_certs') ? 'round_id, role' : t === 'hb_beats' ? 'node, close_ms' : t === 'seat_presents' ? 'round_id, role, node, received_ms' : 'round_id, role, node, close_ms, received_ms';
        const rows = db.prepare(`SELECT rowid AS n, ${cols} FROM ${t} WHERE rowid >= ? ORDER BY rowid LIMIT ${WINDOW_PAGE}`).all(r.marks[t]);
        for (const x of rows) {
          const fresh = Number(x.n) > r.marks[t];
          if (fresh) { more = true; r.marks[t] = Number(x.n); }
          const rid = x.round_id ? new Uint8Array(x.round_id) : null;
          if (t === 'hb_beats') { if (x.close_ms > from && x.close_ms <= to) r.presents.add(x.node); }
          else if (t === 'rounds') { if (fresh && x.opened_ms > from - STORED_LEAD_MS && closesIn(rid, w)) { r.rids.push(rid); yield* readRound(r, rid); } }
          else if (t === 'presence_proofs') { if (x.close_ms > from && x.close_ms <= to && (x.received_ms === null || x.received_ms <= x.close_ms)) takePresents(r, toHex(rid), x.role, [x.node]); }
          else if (!closesIn(rid, w)) { /* of another day */ }
          else if (t === 'seat_presents') { const close = closeOf(rid); if (x.received_ms === null || Number(x.received_ms) <= Number(close)) takePresents(r, toHex(rid), x.role, [x.node]); }
          else takeSeating(r, rid, t === 'hb_certs' ? HEARTBEAT_ROLES[x.slot] : x.role);
          if (fresh) yield STEP.newRow;
        }
      }
      // whether each round proven is a duty posting's: judged ahead, so the claim finds it kept
      if (duty) for (const s of r.seatings.values()) if (!r.duty.has(s.roundId)) { r.duty.set(s.roundId, yield* dutySteps(s.roundId)); more = true; yield STEP.duty; }
      for (const v of r.views.values()) if (!viewStands(v.rid, v.c)) r.moved = true;   // every one, so the read made again finds them all noted
      if (r.moved) return;
    }
  }
  /**
   * Run steps to their end, WINDOW_SLICE_MS at a stretch, the loop given back in between. EACH STEP IS TIMED: one over STEP_SAID_MS is said by its name
   * (kanban #6104: a soak found one of 20 s that the phase alone could not name) and kept in `longSteps`.
   */
  async function sliced(label, steps) {
    for (;;) {
      let step;
      timed(label, () => {
        const until = performance.now() + WINDOW_SLICE_MS;
        for (let from = performance.now(), now; ; from = now) {
          step = steps.next(); now = performance.now();
          if (now - from >= STEP_SAID_MS) {
            const name = step.done ? 'the last' : step.value.name;
            longSteps.push({ label, name, ms: now - from }); if (longSteps.length > 64) longSteps.shift();
            log(`[slow] ${label}: one step - ${name} - held the loop ${(now - from).toFixed(0)} ms (kanban #6104)`);
          }
          if (step.done || step.value.rest || now >= until) return;
        }
      });
      if (step.done) return step.value;
      await new Promise((ok) => setTimeout(ok, WINDOW_REST_MS));
    }
  }
  const longSteps = [];
  const windows = new Map();            // window end -> its read, the newest last
  const reading = new Map();            // window end -> the read running or waiting its turn, shared by all who ask
  let lastRead = Promise.resolve();     // one at a time
  const whole = (r) => !r.missing || Date.now() - r.at < WINDOW_SHORT_MS;
  /** The window's read as of now: a kept one with what came since, or a new one. A chain changing again and again throws after the third time. */
  function readWindow(w) {
    const key = String(w.toMs);
    if (reading.has(key)) return reading.get(key);
    const p = lastRead.catch(() => {}).then(async () => {
      let r = windows.get(key);
      for (let tries = 0; tries < 3; tries++) {
        const kept = r && !r.moved && !r.missing;
        if (!kept) r = { w, rids: [], seatings: new Map(), presents: new Set(), missing: 0, marks: {}, views: new Map(), draws: new Set(), duty: new Map(), moved: false, at: 0 };
        const mine = r;
        await sliced('presence window', (function* () { if (!kept) yield* readAll(mine); if (!mine.moved) yield* readNew(mine); })());
        if (!r.moved) { r.at = Date.now(); windows.delete(key); windows.set(key, r); if (windows.size > WINDOWS_KEPT) windows.delete(windows.keys().next().value); return r; }
      }
      windows.delete(key);
      throw new Error('the chain changed three times under this read of the 24 h');
    }).finally(() => reading.delete(key));
    reading.set(key, p); lastRead = p; p.catch(() => {});
    return p;
  }
  /** The kept read of a window brought up to now in at most one slice; null: not read yet, or more came than that - then it is being read. */
  function windowNow(w) {
    const r = windows.get(String(w.toMs));
    if (r && !r.moved && whole(r) && !reading.has(String(w.toMs))) {
      const until = performance.now() + WINDOW_SLICE_MS, steps = readNew(r, { duty: false });
      let step; do step = steps.next(); while (!step.done && performance.now() < until);
      if (step.done && !r.moved) return r;
    }
    readWindow(w);
    return null;
  }

  /** THE WINDOW'S PROVEN SEATINGS THIS SEAT HOLDS: [{ roundId, role, closeMs, drawn, seated, present, leftOut }] (presence.js). */
  function seatingsIn(w) {
    const out = [];
    for (const rid of roundsIn(w)) for (const role of PROOF_ROLES) { const s = provenOf(rid, role); if (s && inWindow(w, s.closeMs)) out.push(s); }
    return out;
  }

  /** The nodes this seat holds a window PRESENT of: its own store (the seating agent's) or a peer's proof. */
  function presentsIn(w) {
    const seen = new Set();
    // A DRAWN NODE'S PRESENCE IS WHAT THE CERTIFICATE SAYS (kanban #1351, audit 4 seats-3): a PRESENT the node itself hands to chosen seats before
    // the close (POST /presence, or a seat drawn but not seated) was held in time only where it chose, and those seats alone refuted the census
    // root that leaves it out - one node split the seats on a root for good. A PRESENT counts here only for a node the seating did not draw;
    // whether a drawn node was there is its seating certificate's word (seenIn), the same at every seat that holds it. A seating this
    // seat cannot draw is read as before.
    const drawn = new Map();
    const wasDrawn = (ridHex, role, node) => {
      const k = `${ridHex}:${role}`;
      if (!drawn.has(k)) drawn.set(k, drawnSetOf(ridHex, role));   // kanban #5163: kept across passes
      const d = drawn.get(k);
      return d !== null && d.has(node);
    };
    // only a PRESENT held before its seating's close (kanban #1248); one kept before this rule has no time and reads as before
    for (const rid of roundsIn(w)) { const close = closeOf(rid); const ridHex = toHex(rid);
      for (const r of db.prepare('SELECT node, role, received_ms FROM seat_presents WHERE round_id = ?').all(rid))
        if ((r.received_ms === null || close === null || Number(r.received_ms) <= Number(close)) && !wasDrawn(ridHex, r.role, r.node)) seen.add(r.node); }
    for (const r of db.prepare('SELECT node, round_id, role FROM presence_proofs WHERE close_ms > ? AND close_ms <= ? AND (received_ms IS NULL OR received_ms <= close_ms)').all(Number(w.fromMs), Number(w.toMs)))
      if (!wasDrawn(toHex(r.round_id instanceof Uint8Array ? r.round_id : new Uint8Array(r.round_id)), r.role, r.node)) seen.add(r.node);   // kanban #5169: no copy per row
    // a HEARTBEAT this seat held as a member, in time for its slot (heartbeat-agent.js takes none after the close)
    for (const r of db.prepare('SELECT node FROM hb_beats WHERE close_ms > ? AND close_ms <= ?').all(Number(w.fromMs), Number(w.toMs))) seen.add(r.node);
    return seen;
  }
  /** THE NODES SEEN IN THE WINDOW BY WHAT THIS SEAT HOLDS: a PRESENT, or present in a window certificate. */
  function seenIn(w) {
    return seenFrom(presentsIn(w), seatingsIn(w));
  }
  /** seenIn on a pass already read (kanban #5163): `presents` is copied, never changed. */
  function seenFrom(presents, seatings) {
    const seen = new Set(presents);
    for (const s of seatings) { for (const k of s.present) seen.add(k); for (const k of s.seated) seen.add(k); }
    return seen;
  }

  /**
   * GET /presence: the PRESENTs this seat holds of these nodes for seatings in the window (up to PROOFS_PER_NODE each), and the window
   * certificates it holds that name any of them present or missed (up to CERTS_PER_ANSWER, those that list one present first), hex.
   */
  function* proofSteps(nodes, w, rids) {
    const out = [];
    const want = new Set(nodes.map((n) => String(n).toLowerCase()));
    const per = new Map();
    const add = (node, bytes) => { if ((per.get(node) || 0) >= PROOFS_PER_NODE) return; per.set(node, (per.get(node) || 0) + 1); out.push(toHex(new Uint8Array(bytes))); };
    // the rows of the nodes asked about, a node at a time and no more than are answered (kanban #6104: each was the whole 24 h of rows at once)
    const rows = function* (table) { for (const n of want) { if ((per.get(n) || 0) < PROOFS_PER_NODE) for (const r of db.prepare(`SELECT node, bytes FROM ${table} WHERE close_ms > ? AND close_ms <= ? AND node = ? LIMIT ${PROOFS_PER_NODE}`).all(Number(w.fromMs), Number(w.toMs), n)) add(r.node, r.bytes); yield STEP.row; } };
    yield* rows('presence_proofs');
    for (const rid of rids) {
      for (const r of db.prepare('SELECT node, bytes FROM seat_presents WHERE round_id = ?').all(rid)) if (want.has(r.node)) add(r.node, r.bytes);
      yield STEP.row;
    }
    yield* rows('hb_beats');
    return out;
  }
  function* certSteps(nodes, seatings) {
    // THE CERTIFICATES THAT LIST A NODE PRESENT COME FIRST (kanban #8449): one for every node asked about that any lists, then the others that
    // list one, then those that missed one. In storage order the bound could cut off the one certificate this seat refuses a claim with
    const want = new Set(nodes.map((n) => String(n).toLowerCase())), open = new Set(want);
    const first = [], present = [], missed = [];
    for (const s of seatings) {
      yield STEP.row;
      const here = [...s.present, ...s.seated].filter((n) => want.has(n));
      if (here.some((n) => open.has(n))) { first.push(s); for (const n of here) open.delete(n); }
      else if (here.length) { if (present.length < CERTS_PER_ANSWER) present.push(s); }
      else if (missed.length < CERTS_PER_ANSWER && [...want].some((n) => missedAt(n, s))) missed.push(s);
    }
    const out = [];
    for (const s of [...first, ...present, ...missed].slice(0, Math.max(CERTS_PER_ANSWER, first.length))) {
      yield STEP.row;
      const cert = heldCert(fromHex(s.roundId), s.role);
      if (cert) out.push(toHex(cert));
    }
    return out;
  }

  const inOneGo = (steps) => { let x; do x = steps.next(); while (!x.done); return x.value; };
  const proofsOf = (nodes, w) => inOneGo(proofSteps(nodes, w, roundsIn(w)));
  const certsOf = (nodes, w) => inOneGo(certSteps(nodes, seatingsIn(w)));
  /** GET /presence, in slices over the shared read of the window (kanban #6104): { presents, certs }. */
  async function answerFor(nodes, w) {
    const r = await readWindow(w);
    return { presents: await sliced('presence answer', proofSteps(nodes, w, [...r.rids])), certs: await sliced('presence answer', certSteps(nodes, [...r.seatings.values()])) };
  }

  /**
   * THE DOOR'S ANSWER (GET /presence, kanban #6104): { presents, certs } within the asker's patience, or null - the window is still being read, or
   * `most` windows are already asked for. The read goes on: the next ask finds it.
   */
  async function answerWithin(nodes, w, { waitMs = 8000, most = 8 } = {}) {
    if (!reading.has(String(w.toMs)) && reading.size >= most) return null;
    let t;
    const late = new Promise((ok) => { t = setTimeout(() => ok(null), waitMs); });
    try { return await Promise.race([answerFor(nodes, w), late]); } catch { return null; } finally { clearTimeout(t); }
  }

  /** A PRESENT handed over as a proof: signed by the node it names, for a round this seat holds whose seating closes in `w`. */
  function takeProof(bytes, w) {
    // THE CHEAP CHECKS FIRST (kanban #4686, gap in #2699): POST /presence is open to anyone, and a body of 4,096 PRESENTs under any curve
    // key with random signatures for invented rounds cost 4,096 BIP-340 verifies (~4 s of the seat's thread) before closeOf refused each
    // for free. Decoded, then the round and the window are checked, and only a PRESENT this seat would keep is verified.
    let p; try { p = decodePresent(bytes); } catch (e) { return { ok: false, why: e.message }; }
    const closeMs = closeOf(p.roundId);
    if (closeMs === null) return { ok: false, why: 'this seat holds no seating of that round' };
    if (w && !inWindow(w, closeMs)) return { ok: false, why: 'that PRESENT is for a seating outside the 24 h' };
    const v = verifyPresent(bytes, { verify });
    if (!v.ok) return { ...v, refusedVerify: true };
    const { roundId, role, nodePubkey } = v.present;
    db.prepare('INSERT OR IGNORE INTO presence_proofs (node, round_id, role, close_ms, bytes, received_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run(toHex(nodePubkey), roundId, role, Number(closeMs), bytes, nowMs());
    return { ok: true, node: toHex(nodePubkey) };
  }
  /** A 22 SEATING CERTIFICATE handed over (GET /presence answers, an absent claim): kept when it stands against this seat's own draw. */
  function takeCert(bytes) {
    if (bytes[0] === TYPE_HEARTBEAT_HEARD) return takeHeartbeatCert(bytes);
    let c; try { c = decodeSeatingCertificate(bytes); } catch (e) { return { ok: false, why: e.message }; }
    if (heldCert(c.roundId, c.role)) return { ok: true, held: true };
    const d = drawOf(toHex(c.roundId), c.role);
    if (!d) return { ok: false, why: 'this seat cannot draw that seating' };
    const got = provenProof(bytes, { roundId: c.roundId, role: c.role, d, verify });
    if (!got.ok) return got;
    db.prepare('INSERT OR IGNORE INTO presence_certs (round_id, role, close_ms, cert) VALUES (?, ?, ?, ?)').run(c.roundId, c.role, Number(d.closeMs), bytes);
    return { ok: true };
  }
  /** A HEARTBEAT CERTIFICATE handed over: kept when it stands against this seat's own draw of the slot, and lists more than the one held. */
  function takeHeartbeatCert(bytes) {
    let c; try { c = decodeHeartbeatCertificate(bytes); } catch (e) { return { ok: false, why: e.message }; }
    const role = HEARTBEAT_ROLES[c.slot];
    const held = heldCert(c.roundId, role);
    if (held && toHex(held) === toHex(bytes)) return { ok: true, held: true };
    const d = drawOf(toHex(c.roundId), role);
    if (!d) return { ok: false, why: 'this seat cannot draw that heartbeat slot' };
    const got = provenProof(bytes, { roundId: c.roundId, role, d, verify });
    if (!got.ok) return got;
    // TWO CERTIFICATES OF ONE SLOT: the one more members signed is kept - both stand, and presence is any listing, so the bigger one is
    // the one that lists more (a node a smaller one missed is in no danger from it: the checker of a claim reads the claim's own)
    if (held) {
      // ...and one a claim can carry is never given up for one no claim can (kanban #6592)
      const was = provenProof(held, { roundId: c.roundId, role, d, verify });
      const fits = certFitsClaim(held);
      if (was.ok && (fits !== certFitsClaim(bytes) ? fits : was.seating.seated.length >= got.seating.seated.length)) return { ok: true, held: true };
    }
    db.prepare('INSERT OR REPLACE INTO hb_certs (round_id, slot, close_ms, cert) VALUES (?, ?, ?, ?)').run(c.roundId, c.slot, Number(d.closeMs), bytes);
    return { ok: true };
  }

  /**
   * THE NODES OF `want` A CERTIFICATE LISTS PRESENT (kanban #8449), when it stands against this seat's own draw and its seating closes in `w`.
   * Its names are read before any signature is checked.
   */
  function listedBy(bytes, w, want) {
    const beats = bytes[0] === TYPE_HEARTBEAT_HEARD;
    const c = beats ? decodeHeartbeatCertificate(bytes) : decodeSeatingCertificate(bytes);
    const role = beats ? HEARTBEAT_ROLES[c.slot] : c.role;
    const names = beats ? c.groups.flatMap((g) => [...g.heard, ...g.signatures.map((x) => x.nodePubkey)]) : [...c.seated, ...(c.seen || []).flatMap((x) => x.present)];
    if (!names.some((k) => want.has(toHex(k)))) return [];
    const d = drawOf(toHex(c.roundId), role);
    if (!d || !inWindow(w, d.closeMs)) return [];
    const got = provenProof(bytes, { roundId: c.roundId, role, d, verify });
    return got.ok ? [...got.seating.present, ...got.seating.seated].filter((n) => want.has(n)) : [];
  }

  /**
   * THE ABSENT, FOR A CENSUS THIS NODE POSTS: `census` the chain census's node keys, `w` its window, `ask(nodes, w)` an async that
   * answers { presents, certs } (hex) from other seats - each taken - before the claim is made. Answers { claims, certs }: the claims
   * (presence.js absentFrom) and, by `${roundId}:${role}`, the certificate of every seating they name, hex.
   */
  async function absentForPosting({ census, w, ask = null, entries = null }) {
    // THE CAP (kanban #1291): with the chain census's entries, the claim leaves out at most 20 % of its bonded weight, oldest-missed first
    const weights = entries ? weightsOf(entries) : null;
    // only the duty postings' rounds are named as proofs (dutyOf); every certificate still keeps the nodes it lists in
    // ONE READ OF THE WINDOW FOR BOTH (kanban #5163), in slices (kanban #6104); read again below only after the other seats' proofs were taken
    // A PROOF WHOSE CERTIFICATE IS LONGER THAN A CLAIM CARRIES IS NO PROOF FOR A POSTING (kanban #6592): it is left aside and the claim made
    // again from the rest, so that the claim this node makes is one keepClaim takes
    const tooLong = new Set();
    const listed = new Set();   // present by a certificate another seat handed over that is not the one kept here for its seating (kanban #8449)
    const claimOf = (r) => timed('absent claim', () => absentFrom({ seatings: [...r.seatings.values()].filter((s) => !tooLong.has(`${s.roundId}:${s.role}`)), census, window: w, seen: [...r.presents, ...listed], dutyOf: (h) => r.duty.get(h) || null, weights }));
    const first = await readWindow(w);
    let claims = claimOf(first);
    // THE CANDIDATES: every node of the census this seat saw nowhere - the certificates it holds are only of seatings it was drawn for
    const seen = seenFrom(first.presents, first.seatings.values());
    const unseen = [...new Set([...census].map((k) => String(k).toLowerCase()))].filter((n) => !seen.has(n));
    if (unseen.length && ask) {
      for (const n of seen) listed.add(n);   // seen by this seat: a certificate taken below may replace the one that says so
      let got = null;
      try { got = await ask(unseen, w); } catch { got = null; }
      const take = function* () {
        for (const b of (got && got.presents) || []) { try { takeProof(b instanceof Uint8Array ? b : fromHex(b), w); } catch { /* not one */ } yield STEP.taken; }
        const asked = new Set(unseen);
        for (const b of (got && got.certs) || []) {
          try {
            const bytes = b instanceof Uint8Array ? b : fromHex(b);
            // ONE CERTIFICATE A SEATING IS KEPT, AND THE SEAT THAT SENT THIS ONE REFUSES BY WHAT IT LISTS (kanban #8449)
            // - and the one kept may give way to a bigger one of the same answer that lists less
            if (takeCert(bytes).ok) for (const n of listedBy(bytes, w, asked)) listed.add(n);
          } catch { /* not one */ }
          yield STEP.taken;
        }
      };
      await sliced('presence proofs taken', take());
      claims = claimOf(await readWindow(w));
    }
    let certs;
    for (let again = true; again;) {
      certs = {}; again = false;
      for (const c of claims) for (const p of c.proofs) {
        const key = `${p.roundId}:${p.role}`;
        if (certs[key] || tooLong.has(key)) continue;
        const cert = heldCert(fromHex(p.roundId), p.role);
        if (certFitsClaim(cert)) certs[key] = toHex(cert); else { tooLong.add(key); again = true; }
      }
      if (again) { log(`[presence] ${tooLong.size} certificate(s) longer than a claim carries: not named as proof`); claims = claimOf(await readWindow(w)); }
    }
    if (claims.length) log(`[presence] ${claims.length} node(s) proven drawn and not present at ${ABSENCE_PROOF_SEATINGS} seatings of the 24 h and present at none: left out of the census, ${Object.keys(certs).length} certificate(s) attached`);
    return { claims, certs };
  }

  /** THE CLAIMS HELD, newest kept first (kanban #1350: the stalled an earlier census listed are carried forward from them): [{ root, claim }]. */
  const claimsHeld = (most = 200) => db.prepare('SELECT root, claim FROM absent_claims ORDER BY kept_ms DESC LIMIT ?').all(most)
    .map((r) => { try { return { root: r.root, claim: JSON.parse(r.claim) }; } catch { return null; } }).filter(Boolean);
  const parsed = (r) => { try { return JSON.parse(r.claim); } catch { return null; } };
  // WHETHER ANY CLAIM HELD NAMES THE WATCHED KEY: standClaim and keepClaim write every row claimFor reads, so the two tables are searched once
  // and each write says so itself. It only turns true: after a dropped offer the walk runs and finds nothing. The whole `node` field is
  // searched for - a certificate inside a claim holds the keys of seats no claim names.
  let watched = null, watchedNamed = false;
  const nodeField = (key) => `"node":"${key}"`;
  const noteNamed = (text) => { if (watched !== null && !watchedNamed && text.includes(nodeField(watched))) watchedNamed = true; };
  /** The claim for a census root (hex): the one that stood here, else the newest offered - { claims, certs } - or null. */
  const claimFor = (rootHex) => {
    const root = String(rootHex).toLowerCase();
    const r = db.prepare('SELECT claim FROM absent_claims WHERE root = ?').get(root)
      || db.prepare('SELECT claim FROM absent_offers WHERE root = ? ORDER BY kept_ms DESC, digest LIMIT 1').get(root);
    return r ? parsed(r) : null;
  };
  /**
   * WHAT GET /absent SERVES: ONLY A CLAIM THAT STOOD HERE, NEVER AN OFFER (kanban #4554). POST /absent keeps anyone's well-formed offer,
   * unsigned and unbonded, and the page checks the first seat's answer (arena-client committee.js absenceFor): a stranger's offer naming a
   * node the census holds refused every join of every round on a root that leaves nobody out - no claim ever stands for such a root, so
   * claimFor fell back to the offer. Offers stay for this seat's census to try (claimsFor); the posting node's own claim stands at once.
   */
  const stoodClaimFor = (rootHex) => {
    const r = db.prepare('SELECT claim FROM absent_claims WHERE root = ?').get(String(rootHex).toLowerCase());
    return r ? parsed(r) : null;
  };
  /**
   * EVERY CLAIM HELD FOR A ROOT (kanban #1367, audit 2 INSTALLER-DOORS-4 / FED-B3): the one that stood here first, then the offers newest first.
   * A posted claim never replaces another, so a junk claim cannot push the duty node's real one out; the census tries each (roster.js absentCensus).
   */
  const claimsFor = (rootHex) => {
    const root = String(rootHex).toLowerCase();
    const stood = db.prepare('SELECT claim FROM absent_claims WHERE root = ?').get(root);
    const offers = db.prepare('SELECT claim FROM absent_offers WHERE root = ? ORDER BY kept_ms DESC, digest').all(root);
    const seen = new Set(), out = [];
    for (const r of [...(stood ? [stood] : []), ...offers]) { if (seen.has(r.claim)) continue; seen.add(r.claim); const c = parsed(r); if (c) out.push(c); }
    return out;
  };
  /** Whether a claim stood here for the root (the census derived with it). */
  const stoodFor = (rootHex) => !!db.prepare('SELECT 1 FROM absent_claims WHERE root = ?').get(String(rootHex).toLowerCase());
  /** THE CLAIM THAT STOOD: the census less it hashed to the root and every proof held (roster.js), or this seat's own posting's. Kept for good. */
  const standClaim = (rootHex, claim) => {
    const root = String(rootHex).toLowerCase();
    if (!HEX64.test(root) || !claim || !Array.isArray(claim.claims)) return false;
    const text = JSON.stringify(claim);
    db.prepare('INSERT OR REPLACE INTO absent_claims (root, claim, kept_ms) VALUES (?, ?, ?)').run(root, text, Date.now());
    noteNamed(text);
    return true;
  };
  /**
   * DROP AN OFFER THE CENSUS REFUTED (kanban #4791): one whose list, taken from the chain census, does not give the root it was offered for -
   * never the census's, whoever posted it. Its place is free for another offer. Returns whether one was held.
   */
  const dropOffer = (rootHex, claim) => {
    const root = String(rootHex).toLowerCase();
    let text; try { text = JSON.stringify(claim); } catch { return false; }
    const digest = createHash('sha256').update(text).digest('hex');
    return db.prepare('DELETE FROM absent_offers WHERE root = ? AND digest = ?').run(root, digest).changes > 0;
  };
  const OFFERS_PER_ROOT = 16;
  // kanban #4576: one offer at most CLAIM_BYTES_MOST of JSON; all offers together at most OFFERS_MOST rows and OFFERS_BYTES_MOST bytes,
  // the newest kept. An offer pushed out is asked of the seats again (server.js askClaims, once a minute while no claim stood for its root)
  const CLAIM_BYTES_MOST = 4 * 1024 * 1024, OFFERS_MOST = 1024, OFFERS_BYTES_MOST = 64 * 1024 * 1024;
  // THE ROOTS OF THE ROUNDS THIS SEAT HOLDS (kanban #5388): read off the stored rounds (as roundsIn does), at most every HELD_ROOTS_MS
  // (sooner when an offer names a root not among them, at most every HELD_ROOTS_MISS_MS), so a flood of invented roots costs no extra walk
  const HELD_ROOTS_MS = 30000, HELD_ROOTS_MISS_MS = 5000;
  let heldRootsSet = new Set(), heldRootsAt = -Infinity;
  const heldRoots = (want = null) => {
    const now = nowMs();
    const age = now - heldRootsAt;
    if (age >= HELD_ROOTS_MS || (want && !heldRootsSet.has(want) && age >= HELD_ROOTS_MISS_MS)) {
      const next = new Set();
      for (const r of db.prepare('SELECT round_id FROM rounds WHERE opened_ms > ?').all(now - STORED_LEAD_MS)) {
        const root = rootOf(new Uint8Array(r.round_id));
        if (root) next.add(String(root).toLowerCase());
      }
      heldRootsSet = next; heldRootsAt = now;
    }
    return heldRootsSet;
  };
  /** Keep a claim for a root: well formed (the root decides whether it is the census's; the check decides whether it stands). */
  function keepClaim(rootHex, claim) {
    const root = String(rootHex || '').toLowerCase();
    if (!HEX64.test(root)) return { ok: false, why: 'a claim names its census root, 32 bytes hex' };
    const list = claim && claim.claims;
    if (!Array.isArray(list) || list.length > 4096) return { ok: false, why: 'a claim is a list of absent nodes with their proofs' };
    const clean = [];
    for (const c of list) {
      const node = String((c && c.node) || '').toLowerCase();
      if (!HEX64.test(node)) return { ok: false, why: 'an absent node is its key, 32 bytes hex' };
      const proofs = (Array.isArray(c.proofs) ? c.proofs : []).slice(0, 16).map((s) => ({ roundId: String(s.roundId || '').toLowerCase(), role: String(s.role || '') }));
      if (!proofs.every((s) => HEX64.test(s.roundId) && PROOF_ROLES.includes(s.role))) return { ok: false, why: 'a proof names a seating or a heartbeat slot: a round id, 32 bytes hex, and a role' };
      clean.push({ node, proofs });
    }
    const certs = {};
    for (const [k, v] of Object.entries((claim && claim.certs) || {}).slice(0, 4096)) {
      const [rid, role] = String(k).toLowerCase().split(':');
      if (!HEX64.test(rid || '') || !PROOF_ROLES.includes(role) || !/^([0-9a-f]{2})+$/.test(String(v)) || String(v).length > CLAIM_CERT_HEX_MAX) return { ok: false, why: 'certificates are by round id and role, hex' };
      certs[`${rid}:${role}`] = String(v).toLowerCase();
    }
    // THE STALLED BESIDE THE ABSENT (§5A.3 "Stalled in its rounds", protocol 26, kanban #1052): the same path, its own proofs. Below 26 no claim carries the field
    const stalled = [];
    const named = claim && claim.stalled;
    if (named !== undefined && (!Array.isArray(named) || named.length > 4096)) return { ok: false, why: 'a stalled list is a list of nodes with their proofs' };
    for (const c of named || []) {
      const node = String((c && c.node) || '').toLowerCase();
      if (!HEX64.test(node)) return { ok: false, why: 'a stalled node is its key, 32 bytes hex' };
      // CARRIED FORWARD (kanban #1350): an earlier census's root, a duty round naming it and H3, in place of proofs
      if (c && c.carried) {
        const k = c.carried, root = String(k.root || '').toLowerCase(), roundId = String(k.roundId || '').toLowerCase(), h3 = Number(k.h3);
        if (!HEX64.test(root) || !HEX64.test(roundId) || !Number.isInteger(h3) || h3 < 0) return { ok: false, why: 'a carried stall names an earlier census root, a round naming it and H3' };
        stalled.push({ node, carried: { root, roundId, h3 } });
        continue;
      }
      const proofs = (Array.isArray(c.proofs) ? c.proofs : []).slice(0, 16).map((p) => ({ roundId: String((p && p.roundId) || '').toLowerCase(), seatRound: String((p && p.seatRound) || '').toLowerCase(),
        notes: (Array.isArray(p && p.notes) ? p.notes : []).slice(0, 16).map((n) => String(n).toLowerCase()) }));
      if (!proofs.every((p) => HEX64.test(p.roundId) && HEX64.test(p.seatRound) && p.notes.every((n) => /^([0-9a-f]{2})+$/.test(n) && n.length <= 4096)))
        return { ok: false, why: 'a stalled proof names a round, its seating and the notes, hex' };
      stalled.push({ node, proofs });
    }
    // AN OFFER, NEVER A REPLACEMENT (kanban #1367): kept by its bytes' digest beside every other offer for the root; past OFFERS_PER_ROOT a
    // new one is refused (kanban #4791). Which one is the census's the census decides (roster.js absentCensus), and the first that stands is kept for good.
    // THE MANIFESTS OF THE PROOF ROUNDS' GAMES (kanban #3970): kept by their own id, beside the claim - not part of it
    const m = claim && claim.manifests;
    if (m && typeof m === 'object') for (const [gid, hex] of Object.entries(m).slice(0, 64)) takeManifest(gid, hex);
    const kept = stalled.length ? { claims: clean, certs, stalled } : { claims: clean, certs };
    const text = JSON.stringify(kept);
    if (text.length > CLAIM_BYTES_MOST) return { ok: false, why: `a claim is at most ${CLAIM_BYTES_MOST} bytes` };
    const digest = createHash('sha256').update(text).digest('hex');
    // THE FIRST OFFERS FOR A ROOT ARE KEPT, A LATER ONE NEVER PUSHES ONE OUT (kanban #4791, audit wf20 c2-outsider-census 1): the oldest went
    // past OFFERS_PER_ROOT, so a stranger reading a round's census root posted 16 junk offers (no bond, a few hundred bytes each) and the
    // posting node's real claim was gone before a seat's check let it stand - the census refused the round. Past OFFERS_PER_ROOT a new offer
    // is refused; an offer the census refutes (its list does not hash to the root) is dropped (dropOffer, roster.js absentCensus), freeing its place
    const held = db.prepare('SELECT 1 FROM absent_offers WHERE root = ? AND digest = ?').get(root, digest);
    if (!held && db.prepare('SELECT COUNT(*) AS n FROM absent_offers WHERE root = ?').get(root).n >= OFFERS_PER_ROOT)
      return { ok: false, full: true, root, kept, why: `${OFFERS_PER_ROOT} offers are held for that root; a later one does not replace them` };
    db.prepare('INSERT OR IGNORE INTO absent_offers (root, digest, claim, kept_ms, size) VALUES (?, ?, ?, ?, ?)').run(root, digest, text, Date.now(), text.length);
    noteNamed(text);
    // kanban #4576: the bound across roots - past OFFERS_MOST rows or OFFERS_BYTES_MOST bytes the oldest go
    // ONLY OFFERS FOR ROOTS NO HELD ROUND NAMES ARE PUSHED OUT (kanban #5388, audit wf1489 r41 census 1): the bound counted every root, so a
    // stranger posting 1024+ junk offers under invented roots pushed out the posting node's real claim for a live round's census root (the
    // #4791 per-root cap does not help across roots) and absentCensus kept answering "not yet". Offers for a held round's root are bounded
    // by the rounds held (OFFERS_PER_ROOT each) and stay; the bound applies to the rest
    const heldList = JSON.stringify([...heldRoots(root)]);
    db.prepare(`DELETE FROM absent_offers WHERE rowid IN (SELECT rowid FROM (SELECT rowid, ROW_NUMBER() OVER w AS n, SUM(COALESCE(size, 0)) OVER w AS total
      FROM absent_offers WHERE root NOT IN (SELECT value FROM json_each(?)) WINDOW w AS (ORDER BY kept_ms DESC, rowid DESC)) WHERE n > ${OFFERS_MOST} OR total > ${OFFERS_BYTES_MOST})`).run(heldList);
    return { ok: true, root, digest, kept, nodes: clean.length, certs: Object.keys(certs).length, ...(stalled.length ? { stalled: stalled.length } : {}) };
  }

  /**
   * A SEAT'S CHECK of a claim ({ claims, certs }): every proof (presence.js checkAbsenceProof), and no certificate it holds that lists the node.
   *
   * NEVER A PRESENT OR A HEARTBEAT THIS SEAT HOLDS (kanban #8449, the rest of #1351): who is handed one is its sender's choice, so a node not drawn
   * for a seating gave its PRESENT to chosen seats, and they alone refused the census root that leaves it out. An honest node is heard through the
   * certificate: handed to the round's drawn before the close (roundsToReturn), its PRESENT is listed there by the seated, and every seat can
   * fetch and check that. The posting node goes on counting the PRESENTs and HEARTBEATs it holds itself (absentForPosting).
   */
  const check = (claim, { census, w, read = null }) => checkAbsenceProof(claim.claims, { census, window: w, verify, drawOf, dutyOf, seen: seenFrom([], read ? read.seatings.values() : seatingsIn(w)),
    certOf: (ridHex, role) => { const h = claim.certs && claim.certs[`${ridHex}:${role}`]; return h ? fromHex(h) : heldCert(fromHex(ridHex), role); } });

  /**
   * A NODE LEFT OUT COMES BACK BY BEING SEEN: the rounds this seat holds whose seating closes in (now, now + ahead] and whose census
   * left `me` out as absent. The node signs a PRESENT for each - drawn or not - and hands it to the round's drawn before the close
   * (POST /presents), so a seated node lists it and the next census keeps it.
   */
  function roundsToReturn(me, nowMs, ahead = 60000n) {
    const now = BigInt(nowMs), meHex = String(me).toLowerCase();
    const out = [];
    // NO ROUND CAN NAME A KEY NO CLAIM NAMES: nothing to walk. The first call for a key walks whatever the tables hold, so the rounds stored
    // before a start are read here as before; a round stored later is read by the first caller that needs it.
    if (watched !== meHex) {
      watchedNamed = !!db.prepare('SELECT 1 FROM absent_claims WHERE instr(claim, ?1) UNION ALL SELECT 1 FROM absent_offers WHERE instr(claim, ?1) LIMIT 1').get(nodeField(meHex));
      watched = db.isTransaction ? null : meHex;   // what a rollback may take back is not remembered: the next call searches again
    } else if (!watchedNamed) return out;
    const w = { fromMs: now, toMs: now + ahead };
    for (const rid of roundsIn(w)) {
      const root = rootOf(rid);
      const c = root ? claimFor(root) : null;
      if (c && c.claims.some((x) => x.node === meHex)) out.push(rid);
    }
    return out;
  }

  return { readWindow, windowNow, answerFor, answerWithin, longSteps, seatingsIn, seenIn, presentsIn, proofsOf, certsOf, takeProof, takeCert, absentForPosting, claimFor, stoodClaimFor, claimsFor, stoodFor, standClaim, keepClaim, dropOffer, check, drawOf, dutyOf, dutyOfId, heldCert,
    publicationProofOf, primaryProofOf, creatorSignatureOf, roundsToReturn, claimsHeld, manifestHexOf, takeManifest };
}
