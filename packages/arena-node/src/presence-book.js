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
//             seat refuses a census leaving out a node it holds a window PRESENT or certificate of
//
// ABSENCE ONLY WITH PROOF (the owner 2026-10-27): a node is left out only on threshold-signed certificates (seating.js SEEN), never on
// what the posting node says it collected.
//
// AND THE HEARTBEAT (kanban #727, the owner 2026-10-27): besides seatings, a round's heartbeat slot is a proof too (heartbeat.js) - a
// slot's certificate (hb_certs, made by heartbeat-agent.js or gathered) names every census node it did not hear missed, and a HEARTBEAT
// this seat held as a member (hb_beats) is evidence it refuses a census with, as a PRESENT is. A proof's role is a seating's (game,
// settlement) or a slot's (heartbeat-0).
import { createHash } from 'node:crypto';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { seatingCloseMs, verifyPresent, decodePresent, decodeSeatingCertificate, SEATING_ROLES } from '../../arena-protocol/src/seating.js';
import { slotsForRole } from '../../arena-protocol/src/sortition.js';
import { tableAnchorOf } from '../../arena-protocol/src/known-game.js';
import { absentFrom, weightsOf, checkAbsenceProof, provenProof, presentAt, missedAt, inWindow, ABSENCE_PROOF_SEATINGS } from '../../arena-protocol/src/presence.js';
import { heartbeatSlotOf, decodeHeartbeatCertificate, HEARTBEAT_ROLES, HEARTBEAT_SLOTS_PER_ROUND, HEARTBEAT_SPACING_MS } from '../../arena-protocol/src/heartbeat.js';
import { TYPE_HEARTBEAT_HEARD, networkOf } from '../../arena-protocol/src/constants.js';
import { dutyMarkerOf, dutyMarkerAmong, dayMarkersOf, dutyRoundStands, dutyPostingKey, isPrimaryOf, familyDutyItemsOf, legacyAppOf, DUTY_PROOF_ITEMS, DUTY_EMERGENCY_CAP } from '../../arena-protocol/src/duty.js';
import { decodeManifest, encodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { TAG_SWITCH } from '../../arena-protocol/src/tag-switch.js';
import { parseTransaction, commitmentsOf } from '../../arena-protocol/src/tx.js';
import { seriesPublicationPayload } from '../../arena-protocol/src/series.js';
import { publicationPayload } from '../../arena-protocol/src/publication.js';
import { positionIn, branchIn } from '../../arena-protocol/src/partial-view.js';
import { roundsAfter } from './rounds-paged.js';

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
/** POST /presence: after this many PRESENTs of one body that do not verify, the rest is not read (kanban #4686, as #2699). */
export const BAD_PROOFS_PER_BODY = 8;

/**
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

export function presenceBook({ round, roster, verify, log = () => {}, closeOfRound = null, rootOfRound = null, slotsOfRound = null, creatorOf = null, manifestOf = null }) {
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
  const roundsIn = (w) => {
    const rids = db.prepare('SELECT round_id FROM rounds WHERE opened_ms > ?').all(Number(w.fromMs) - STORED_LEAD_MS).map((r) => new Uint8Array(r.round_id));
    pinned = new Set(rids.map((rid) => toHex(rid)));
    return rids.filter((rid) => { const c = closeOf(rid); return c !== null && c > w.fromMs && c <= w.toMs + SLOTS_LEAD_MS; });
  };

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
  const roundOfSeries = seriesFirstRounds(db);
  const publicationPayloadOf = (rid, c) => toHex(c.seriesId instanceof Uint8Array ? seriesPublicationPayload(c.seriesId) : publicationPayload(rid));
  /**
   * IS THIS ROUND A DUTY POSTING'S (§5A.3, kanban #727; presence.js `dutyOf`): its publication - its series' for a series round - is a
   * duty-marked transaction of this seat's chain view, the day's first confirmed of that item and kind (duty.js dutyPostingsOf), and the
   * round stands by duty.js dutyRoundStands over its census as its root commits. { ok, rank } / { ok: false, why }; null while this seat
   * cannot read it yet (no such round, no chain view, no census). A round the seat can draw (drawOf) has its publication in the view.
   */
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
  const standsAsPosting = (view, m, key, want) => {
    for (const hex of m.payloads) {
      if (hex.length !== 72 || !hex.startsWith('41524e')) continue;
      const kind = hex.slice(6, 8), id = hex.slice(8);
      const rid = kind === '52' ? fromHex(id) : kind === '53' ? roundOfSeries(id) : null;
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
      const census = roster.censusFor(rid, null, { asCommitted: true });
      if (!census || !census.ok) return null;
      const st = dutyRoundStands({ contract: c, marker, orderEntries: census.entries, sw: TAG_SWITCH[networkOf(c.networkId)] || null,
        primaryConfirmed: marker.emergency ? !!primaryIn(view, marker) : null });
      if (st && st.ok) return true;
    }
    return false;
  };
  // how many marked transactions of `pub`'s day, item and kind confirmed before it stand (null: one cannot be judged yet)
  const earlierStanding = (view, pub, marker) => {
    const key = dutyPostingKey(marker);
    let n = 0;
    for (const block of view.blocks) for (const m of blockIndexOf(block).marked) {
      if (m.txid === pub.txid) return n;
      if (!m.marks.some((k) => dutyPostingKey(k) === key)) continue;
      const st = standsAsPosting(view, m, key, marker);
      if (st === null) return null;
      if (st) n++;
    }
    return n;
  };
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
  const judgeDuty = (rid) => {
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
    const earlier = marker ? earlierStanding(view, pub, marker) : 0;
    if (earlier === null) return null;
    if (!marker) answer = { ok: false, why: 'its publication carries no duty marker: not a duty posting, so no proof' };
    else if (earlier >= (marker.emergency ? DUTY_EMERGENCY_CAP : 1)) {
      answer = { ok: false, why: `its publication is not the day's first confirmed ${marker.item} ${marker.kind === 'B' ? 'backup' : 'posting'}`
        + `${marker.emergency ? ` (the first ${DUTY_EMERGENCY_CAP} count)` : ''}: a later duplicate proves nothing` };
    } else {
      const census = roster.censusFor(rid, null, { asCommitted: true });
      if (!census || !census.ok) return null;
      answer = dutyRoundStands({ contract: c, marker, orderEntries: census.entries, sw: TAG_SWITCH[networkOf(c.networkId)] || null,
        primaryConfirmed: marker.emergency ? !!primaryIn(view, marker) : null });
    }
    return answer;
  };
  /** A round's publication (its series' for a series round) with its merkle branch, for a client to prove: { transaction, branch, position } or null. */
  const publicationProofOf = (ridHex) => {
    let rid; try { rid = fromHex(ridHex); } catch { return null; }
    const c = contractOf(rid);
    if (!c) return null;
    const view = viewOf(rid, c);
    if (!view) return null;
    const want = publicationPayloadOf(rid, c);
    for (const block of view.blocks) {
      const ix = blockIndexOf(block);
      if (!ix.txids) continue;
      let i = (ix.marked.find((x) => x.payloads.has(want)) || { i: -1 }).i;
      if (i < 0) i = (block.transactions || []).findIndex((raw) => { try { return commitmentsOf(parseTransaction(raw)).some((p) => toHex(p) === want); } catch { return false; } });
      if (i < 0) continue;
      // a partial block (the seat's index, kanban #925) answers its kept position and branch
      return { transaction: toHex(block.transactions[i]), position: positionIn(block, i), branch: branchIn(block, i, ix.txids).map(toHex) };
    }
    return null;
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
  // A CERTIFICATE IS CHECKED ONCE per its bytes: its signatures do not change
  const proven = new Map();
  const provenOf = (rid, role) => {
    const bytes = heldCert(rid, role);
    if (!bytes) return null;
    const key = `${toHex(rid)}:${role}:${bytes.length}:${toHex(bytes.subarray(bytes.length - 32))}`;
    if (proven.has(key)) return proven.get(key);
    const d = drawOf(toHex(rid), role);
    if (!d) return null;          // not drawable yet: asked again next time
    const got = provenProof(bytes, { roundId: rid, role, d, verify });
    const s = got.ok ? got.seating : null;
    proven.set(key, s);
    if (proven.size > 20000) proven.delete(proven.keys().next().value);
    return s;
  };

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
   * certificates it holds that name any of them present or missed (up to CERTS_PER_ANSWER), hex.
   */
  function proofsOf(nodes, w) {
    const out = [];
    const want = new Set(nodes.map((n) => String(n).toLowerCase()));
    const per = new Map();
    const add = (node, bytes) => { if ((per.get(node) || 0) >= PROOFS_PER_NODE) return; per.set(node, (per.get(node) || 0) + 1); out.push(toHex(new Uint8Array(bytes))); };
    for (const r of db.prepare('SELECT node, bytes FROM presence_proofs WHERE close_ms > ? AND close_ms <= ?').all(Number(w.fromMs), Number(w.toMs)))
      if (want.has(r.node)) add(r.node, r.bytes);
    for (const rid of roundsIn(w))
      for (const r of db.prepare('SELECT node, bytes FROM seat_presents WHERE round_id = ?').all(rid)) if (want.has(r.node)) add(r.node, r.bytes);
    for (const r of db.prepare('SELECT node, bytes FROM hb_beats WHERE close_ms > ? AND close_ms <= ?').all(Number(w.fromMs), Number(w.toMs))) if (want.has(r.node)) add(r.node, r.bytes);
    return out;
  }
  function certsOf(nodes, w) {
    const want = [...new Set(nodes.map((n) => String(n).toLowerCase()))];
    const out = [];
    for (const s of seatingsIn(w)) {
      if (out.length >= CERTS_PER_ANSWER) break;
      if (want.some((n) => presentAt(n, s) || missedAt(n, s))) out.push(toHex(heldCert(fromHex(s.roundId), s.role)));
    }
    return out;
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
      const was = provenProof(held, { roundId: c.roundId, role, d, verify });
      if (was.ok && was.seating.seated.length >= got.seating.seated.length) return { ok: true, held: true };
    }
    db.prepare('INSERT OR REPLACE INTO hb_certs (round_id, slot, close_ms, cert) VALUES (?, ?, ?, ?)').run(c.roundId, c.slot, Number(d.closeMs), bytes);
    return { ok: true };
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
    // ONE READ OF THE WINDOW FOR BOTH (kanban #5163): the claim and the candidates were each read off a fresh presentsIn and seatingsIn -
    // the same answers, nothing runs between them; read again below only after the other seats' proofs were taken
    const seatings0 = seatingsIn(w), presents0 = presentsIn(w);
    let claims = absentFrom({ seatings: seatings0, census, window: w, seen: presents0, dutyOf, weights });
    // THE CANDIDATES: every node of the census this seat saw nowhere - the certificates it holds are only of seatings it was drawn for
    const seen = seenFrom(presents0, seatings0);
    const unseen = [...new Set([...census].map((k) => String(k).toLowerCase()))].filter((n) => !seen.has(n));
    if (unseen.length && ask) {
      let got = null;
      try { got = await ask(unseen, w); } catch { got = null; }
      for (const b of (got && got.presents) || []) { try { takeProof(b instanceof Uint8Array ? b : fromHex(b), w); } catch { /* not one */ } }
      for (const b of (got && got.certs) || []) { try { takeCert(b instanceof Uint8Array ? b : fromHex(b)); } catch { /* not one */ } }
      claims = absentFrom({ seatings: seatingsIn(w), census, window: w, seen: presentsIn(w), dutyOf, weights });
    }
    const certs = {};
    for (const c of claims) for (const p of c.proofs) {
      const key = `${p.roundId}:${p.role}`;
      if (!certs[key]) certs[key] = toHex(heldCert(fromHex(p.roundId), p.role));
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
      if (!HEX64.test(rid || '') || !PROOF_ROLES.includes(role) || !/^([0-9a-f]{2})+$/.test(String(v)) || String(v).length > 200000) return { ok: false, why: 'certificates are by round id and role, hex' };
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

  /** A SEAT'S CHECK of a claim ({ claims, certs }): every proof (presence.js checkAbsenceProof), and nothing it holds against it. */
  const check = (claim, { census, w }) => checkAbsenceProof(claim.claims, { census, window: w, verify, drawOf, dutyOf, seen: seenIn(w),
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

  return { seatingsIn, seenIn, presentsIn, proofsOf, certsOf, takeProof, takeCert, absentForPosting, claimFor, stoodClaimFor, claimsFor, stoodFor, standClaim, keepClaim, dropOffer, check, drawOf, dutyOf, dutyOfId, heldCert,
    publicationProofOf, primaryProofOf, creatorSignatureOf, roundsToReturn, claimsHeld, manifestHexOf, takeManifest };
}
