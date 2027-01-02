// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// RESERVE SEATS AT A SEAT (multiplayer_p2p.md §5A.7). For each round this node is drawn for, per role:
//
//   before seating_close (start - 120 s)  it signs PRESENT once it can serve the round, keeps it, and hands it to every
//                                         other drawn node (POST /present); it also asks them for theirs (GET /present)
//   at seating_close                      it computes the seated from the PRESENTs it holds (seating.js seatedFrom) and,
//                                         if it is seated, signs that SEATING - once per round and role, kept before it is
//                                         served - and gathers the other seated nodes' signatures over the same seating
//                                         (GET /seating-sig); with every one, the certificate (GET /seating). No seating below
//                                         the threshold is ever signed; a node holding fewer PRESENTs than the threshold signs
//                                         nothing then, takes them late and signs once it can, before the start: the leading
//                                         list, else the seating of what it holds (kanban #5854, RULED 2026-12-19)
//   after seating_close, before start     a seated node whose seating can never stand - a member of it signed a seating that does
//                                         not come before it (kanban #738) - takes the PRESENTs it lacked from the others and signs
//                                         once more: the seating of what it holds now, and only one another node has signed -
//                                         in a 22 round with its justification, the member's signed seating (RULED 2026-10-28),
//                                         bound in the signature (kanban #746)
//   any time                              a second valid certificate for one round and role is equivocation: both are
//                                         kept as the proof (GET /seating-equivocation), and the round takes no entries - except a
//                                         seating less a withholding member, reserves in, and the one it replaced: the replacement
//                                         stands (kanban #1681, #1741) while no round the held one seats took entries, and is refused
//                                         after (#2083); a seating that seats a withholder this node left is refused (#2083)
//
// FROM PROTOCOL 22 THE SEATED ALSO SIGN WHO WAS PRESENT (§5A.3, kanban #727, the owner 2026-10-27): with its SEATING signature a seated
// node signs a SEEN - every node it held a PRESENT of at the close, and the nodes the round's census left out as absent - and the
// certificate is made only with every seated node's SEEN in it. Those certificates are the only proof that leaves a node out of a
// census. A node the round's census left out may hand in a PRESENT though it is not drawn: that is how it comes back.
//
// The roster asks `seatedFor` and seats the certificate's nodes; before one stands, the draw's first slots (Roster).
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract, encodeRoundContract, seriesRoundIdOf } from '../../arena-protocol/src/contracts.js';
import { slotsForRole } from '../../arena-protocol/src/sortition.js';
import { signPresent, verifyPresent, decodePresent, seatedFrom, signSeating, seatingId, encodeSeatingCertificate, verifySeating,
  seatingEquivocation, seatingCloseMs, decodeSeatingCertificate, SEATING_ROLES, signSeen, seenId, seatingListsPresent, seatingBefore as comesBefore, seatingLater, seatingBrings, seatingCopies, seatingMoved, seatingProofs, seatingStanding, seatingBytes, listsOfRound, justificationLists, certificateLists,
  encodeJustification, decodeJustification, verifyJustification, justificationChain, justificationSteps, JUSTIFICATION_DEPTH, SILENT_AFTER_MS,
  SEATING_LEAD_MS, signSeatingBound, seatingSignedId, justificationHash, checkSeatingPresigs, seatingIdBelow, leadsSeating, seatedThreshold } from '../../arena-protocol/src/seating.js';
import { pocketTicketRateLimit } from './pocket-door.js';
import { transact } from './store.js';
import { roundsFollower, ROUNDS_PAGE } from './rows-catch-up.js';
import { TIMES_COLUMN, timesOf, contractAtRow } from './rounds-paged.js';
import { signSlashPresig, slashPresigVerifies } from '../../arena-protocol/src/slash-presig.js';
import { endpointsOf } from './roster.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { tableAnchorOf } from '../../arena-protocol/src/known-game.js';
import { jsonUpTo, textUpTo, PEER_ANSWER_BYTES } from './peer-read.js';   // kanban #2651
import { seatView } from './entry-relay.js';
import { createInterner } from './intern.js';

// ONE STRING PER SEATED KEY (kanban #3236, a heap snapshot of a seat: the kept certificates held 922k seated hex strings, 125k distinct, and the
// tables' reseat lists 533k, 15 distinct - 173 MB). Equal keys kept are one string; a string is a value, so nothing reads them differently.
const SEATED_HEX = createInterner({ most: 1 << 18 });
export const seatedHexOf = (k) => SEATED_HEX.shareText(toHex(k));

/** How far ahead of its start a round is looked at: PRESENT is signed in the last minute before seating_close. */
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
/** The most PRESENTs one POST /presents batch is read for (kanban #1271): as POST /presence's 4096 lines. */
/**
 * ARE THESE SEATED NODES THE DRAW'S, IN ITS SCORE ORDER (kanban #2564)? `seated` and `drawn` as hex keys (or bytes); each seated node drawn, ranks rising -
 * the order verifySeating checks a certificate in. A check-in seating signed on another draw fails it.
 */
export function seatedInDrawOrder(seated, drawn) {
  const hx = (k) => (typeof k === 'string' ? k.toLowerCase() : Buffer.from(k).toString('hex'));
  const rank = new Map((drawn || []).map((k, i) => [hx(k), i]));
  let last = -1;
  for (const k of seated || []) { const r = rank.get(hx(k)); if (r === undefined || r <= last) return false; last = r; }
  return true;
}

export const MAX_PRESENTS_PER_BATCH = 4096;

export const PRESENT_WINDOW_MS = 60000n;
/** A PRESENT's length: type, version, round id, role, node key, signature (seating.js presentBody + 64). */
export const PRESENT_BYTES = 1 + 2 + 32 + 1 + 32 + 64;
// the largest seating certificate POST /seating takes (kanban #1711). In 1.9 a certificate is its body and signatures (9 seated: 1,192 bytes);
// in 2.0 it also carries the SEEN groups (present and left-out lists), the justifications of second signatures and the bonds' presigs, so the
// bound is 1 MiB - far above any committee's, and an eighth of the 8 MiB body a padded certificate came in under
export const SEATING_CERT_MOST = 1024 * 1024;
// What a page reads (kanban #6617): GET /seating's answer is this hex in an envelope, under the 256 KiB of committee.js SEATING_ANSWER_MAX. A certificate
// past it is kept only when every list it carries names nodes of the round: an honest one is never refused for its size
export const SEATING_CERT_READ_MOST = 128 * 1024 - 64;
/** POST /seating's status where this seat cannot judge the certificate yet: it has no draw or no holds of the round. Who hands it tries again (handOn). */
const NOT_YET = 425;
/** At most this many rounds in one GET /seating-batch. */
export const BATCH_ROUNDS = 64;
/** How long a node that runs no seating (its seating door: 404 "no such door") is left out of the exchange (kanban #791). */
export const NO_SEATING_REST_MS = Number(process.env.ARENA_NO_SEATING_REST_MS || 600000);
/** A node that did not answer at all rests this long, doubled on each failure after, up to NO_SEATING_REST_MS (kanban #791). */
export const UNREACHABLE_REST_MS = Number(process.env.ARENA_UNREACHABLE_REST_MS || 30000);
/** Failed requests in a row after which a drawn node counts as not answering (kanban #979): one lost request says nothing, two with a 30 s rest between them do. */
export const UNANSWERED_TRIES = 2;
/** How long a seated member may hold back its seating signature (kanban #1509): one that signed no seating at all this long after this node signed its own is
 * left out like a silent node (#979), and the next present reserve takes its place. Well inside the 120 s from seating_close to the start. Below protocol 22
 * only: from 22 the justified silent step (§5A.7, kanban #1314/#1332) leaves such a member out. */
export const WITHHELD_SIG_MS = Number(process.env.ARENA_WITHHELD_SIG_MS || 30000);
/**
 * HOW LONG A SEATING SIGNED PAST THE FIRST WAITS FOR ITS MEMBERS (kanban #6984, #6985), protocol 22 on, never before the silent grace ends: six ticks, for
 * every seat to sign it, the reserve to read them all and its signature to come back. It counts from the moment the seating before it could be left, however
 * early this node signed it. Two bad members cost two waits at most, so the certificate stands before the start (close + 120 s).
 */
export const SILENT_STEP_MS = 12000;
/** Over how many seatings it signed, beside its current one, a seat hands on the other members' signatures (kanban #6985): the first ones. */
const RELAYED_SEATINGS = 3;
/** The most rounds of a table one replacement is checked for entries (kanban #2083): a table of 15 s rounds plays 5,760 a day. */
const TABLE_ENTRY_SCAN = 20000;
/** How long after its start a table's first round without a certificate is still read, and joined late (kanban #803): its table plays all day. */
/** Rounds read per statement by the seating agent's index (kanban #3904): never the whole table at once. */
export const INDEX_PAGE = ROUNDS_PAGE;
export const TABLE_LATE_MS = BigInt(process.env.ARENA_TABLE_LATE_MS || 24 * 3600000);
/** A table's check-in (kanban #1020): the first round of the table in each of these periods of UTC time exchanges PRESENTs. */
export const TABLE_CHECK_IN_MS = 900000n;
/** A round of one (a day round, kanban #4900 Q1) or a table's last round (kanban #5182): while no seating stands and no entry is taken, its seats run the
 * first seating again every this long after its start, attempt 1, 2, ... - fresh PRESENTs, the grace, #4891's convergence; nothing of an earlier attempt counts. */
export const REATTEMPT_MS = 900000n;
/** One attempt's length (kanban #5182 c15295): one first seating - the 75 s silent grace (SILENT_AFTER_MS) and 45 s for the signatures and #4891's
 * convergence. REATTEMPT_MS is the interval between attempts, not an attempt's length. */
export const SEATING_ATTEMPT_MS = 120000n;
/** A round started this long ago is LONG STARTED: nothing is left to seat in it, it is only read for a certificate it lacks (a table's first round aside). */
export const LONG_STARTED_MS = 600000n;
/**
 * WHERE A SEATING WORK ITEM IS (kanban #4966): one phase, computed once when the tick lists it, where four booleans (closed, late, joins, confirm) were
 * combined at every guard - five of their sixteen combinations reachable. OPEN: PRESENTs are exchanged, before the close. CLOSED: after the close and
 * before the start (or inside an attempt, #4900): signatures, certificates, #738's moves. STARTED: a round already started, read for the certificate
 * this node lacks only (kanban #576). JOINING: a table's first round started without its certificate, joined late (kanban #803). CONFIRMING: a held
 * certificate read against the drawn seats (kanban #2245, #2360).
 */
export const PHASE = Object.freeze({ OPEN: 'open', CLOSED: 'closed', STARTED: 'started', JOINING: 'joining-late', CONFIRMING: 'confirming' });
const phaseOf = ({ closed, late, joins }) => (joins ? PHASE.JOINING : late ? PHASE.STARTED : closed ? PHASE.CLOSED : PHASE.OPEN);
/** Past the PRESENT exchange: every phase but OPEN. */
const pastClose = (w) => w.phase !== PHASE.OPEN;
/** What a seat holds of one seating of a round and role (kanban #4900, #5099): set aside together when an attempt begins. A new per-seating table goes here. */
export const PER_SEATING_TABLES = Object.freeze(['seat_presents', 'seat_signed', 'seat_sigs', 'seat_seatings', 'seat_seen', 'seat_signed_at', 'seat_switched', 'seat_moved',
  'seat_withheld', 'seat_lower_stands', 'seat_copies']);
/** How often a seat asks the seats of its tables for a newer seating it missed (kanban #1020). */
const TABLE_RESEAT_ASK_MS = 300000;
/** How often a seat reads the drawn seats' certificates of a round it holds one of, until most of them name the same seating (kanban #2245). */
const CONFIRM_ASK_MS = Number(process.env.ARENA_SEATING_CONFIRM_ASK_MS || 10000);
/** The confirm pass for rounds out of the tick's index (kanban #2360, #2363): at most this many certificates read in one pass, and one not yet confirmed
 * is read again after CONFIRM_ASK_MS, doubled on each read that saw no majority, up to CONFIRM_REST_MAX_MS - until it is confirmed or the round is pruned. */
const CONFIRM_PASS_ROUNDS = 256;
const CONFIRM_REST_MAX_MS = 600000;
// ASKING FOR A ROUND'S ENTRY AFTER ITS CLOSE (kanban #5216): at most ENTRY_ASKS_AT_ONCE rounds at a time, each again after ENTRY_ASK_MS doubled per ask up to
// ENTRY_ASK_REST_MOST_MS, until ENTRY_ASK_UNTIL_MS after its last entry close - 53 asks for a round nobody entered. An ask reads each seat of the certificate
// once for the seating it holds and, only if enough hold it, once for each of at most ENTRY_ASK_ROUNDS rounds; it fetches at most ENTRY_ASK_ENTRIES of the ids listed
const ENTRY_ASKS_AT_ONCE = 4, ENTRY_ASK_MS = 60000, ENTRY_ASK_REST_MOST_MS = 1800000, ENTRY_ASK_UNTIL_MS = 24n * 3600000n, ENTRY_ASK_ROUNDS = 8, ENTRY_ASK_ENTRIES = 4, ENTRY_ASKS_MOST = 512;
/** Does seating `q` leave members of seating `p` out and take in only nodes ranked below every member of `p` - the pair an honest #1509 move signs (kanban #1707, #2501)? */
function leavesFor(rank, p, q) {
  const inQ = new Set(q), inP = new Set(p);
  const gone = p.filter((k) => !inQ.has(k)), added = q.filter((k) => !inP.has(k));
  const low = Math.max(...p.map((k) => (rank.has(k) ? rank.get(k) : Infinity)));
  return gone.length > 0 && added.every((k) => rank.has(k) && rank.get(k) > low);
}
const joinBytes = (list) => { const out = new Uint8Array(list.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of list) { out.set(x, at); at += x.length; } return out; };

// THE SEATING AGENT'S WRITES, COUNTED PER ROUND (kanban #5233, measured 2026-12-17 on the test host seats: GET /seating-batch was 242 of ~2,000 requests a
// minute at one seat but 61 of its 95 MB a minute of answers - the same 12-round query ~170 times a minute, 254-400 KB each, built from ~10 SELECTs per
// round and JSON.stringify'd again for every peer; the 500 ms door cache took 14-43 of them). Every write the agent makes goes through this db: a write
// naming its round first (INSERT (round_id, ...) / DELETE ... WHERE round_id = ?) stamps that round, any other write stamps every round. A round's answer
// is kept as its JSON text until its stamp moves (batchJsonOf).
const WRITE_SQL = /^\s*(INSERT|UPDATE|DELETE|REPLACE|ALTER|CREATE|DROP)\b/i;
const ROUND_FIRST_SQL = /^\s*(INSERT(\s+OR\s+\w+)?\s+INTO\s+\w+\s*\(\s*round_id\b|DELETE\s+FROM\s+\w+\s+WHERE\s+round_id\s*=\s*\?)/i;
export function writeStamped(db, { stamp, stampAll }) {
  const kinds = new Map();   // sql -> 0 read, 1 write of one round (first parameter), 2 any other write
  const wrapped = new WeakMap();
  const kindOf = (sql) => { let k = kinds.get(sql); if (k === undefined) { k = !WRITE_SQL.test(sql) ? 0 : ROUND_FIRST_SQL.test(sql) ? 1 : 2; kinds.set(sql, k); } return k; };
  const after = (k, args) => { const a = args[0]; if (k === 1 && a instanceof Uint8Array && a.length === 32) stamp(a); else stampAll(); };
  return {
    prepare(sql) {
      const st = db.prepare(sql), k = kindOf(sql);
      if (k === 0) return st;
      let w = wrapped.get(st);
      if (!w) {
        w = {
          run: (...args) => { try { return st.run(...args); } finally { after(k, args); } },
          get: (...args) => { try { return st.get(...args); } finally { after(k, args); } },
          all: (...args) => { try { return st.all(...args); } finally { after(k, args); } },
        };
        wrapped.set(st, w);
      }
      return w;
    },
    exec(sql) { try { return db.exec(sql); } finally { stampAll(); } },
    // transact() (store.js) asks the handle whether a transaction is open: a nested call runs inside it, and a throw rolls back only when it is
    // (port of wave-3 #314 onto #5233: without it a failed transact(db, ...) over this wrapper left its BEGIN open and every later write in it)
    get isTransaction() { return db.isTransaction; },
  };
}

export function seatingAgent({ round, roster, sign, verify, fetcher = fetch, nowMs = () => Date.now(), log = () => {}, windowOf = () => null,
  onSeated = () => {}, leftNode = () => false, contractOf = () => null, leftOutOf = () => [], testHoldPresents = null, endpointOf = null, holdsOf = null, servesRound = () => true, proveReach = null, silentAfterMs = SILENT_AFTER_MS,
  tableEndOf = () => null, takeEntry = async () => ({ ok: false }) }) {
  // `tableEndOf(contract)` (kanban #5211): { index, closeMs } of the last round of the contract's table, or null when this seat holds no series of it
  // `takeEntry(rid, entryHex, bases)` (kanban #5216): an entry these seats list, fetched from them, checked and kept -> { ok }
  // `proveReach(endpoint, nodeHex)` (kanban #3932, spec ruling 2026-11-28 point 2): does the node at its advertised (or announced) endpoint
  // sign a fresh nonce (GET /identity?nonce=, server.js provesNodeKey)? Given, a node is named in this seat's SEEN only if it was reached so
  // within the seating window - a PRESENT from a node the seat cannot dial is not seen. Not given: SEEN as before (the unit harnesses).
  // `servesRound(contract)` (kanban #2780, ruling #2781 (c)): whether this node can serve the round - a node that hosts a price game but runs
  // no price feed signs no PRESENT for its rounds, so the seating passes it over and a reserve takes the place, as for any absent node
  // `holdsOf(rid, contract)`: what the round asks of its seated nodes' template-3 bonds, { ok, plan } as slash-presig.js roundPresigPlan answers (kanban #972). None given asks nothing
  // `leftOutOf(rid)`: the node keys (hex) the round's census left out as absent (protocol 22, kanban #727) - they may say PRESENT
  // undrawn, and every seated node names them in its SEEN
  // `leftNode(nodeHex)`: the node's owner took it out of every seating with the emergency key (§23A.5a, protocol 17) - its PRESENT is
  // not counted, and this node signs none once it holds its own request
  // kanban #5233: the agent's writes stamp the rounds they touch (writeStamped), so GET /seating-batch can keep a round's answer until it changes
  let stampAllAt = 0, stampAt = 0;
  const roundStamps = new Map();   // round hex -> stamp of its last write
  const ROUND_STAMPS_MOST = 20000;
  const db = writeStamped(round.db, {
    stamp: (rid) => { const h = toHex(rid); roundStamps.delete(h); roundStamps.set(h, ++stampAt);
      if (roundStamps.size > ROUND_STAMPS_MOST) { roundStamps.delete(roundStamps.keys().next().value); stampAllAt = ++stampAt; } },
    stampAll: () => { stampAllAt = ++stampAt; },
  });
  db.exec(`
    CREATE TABLE IF NOT EXISTS seat_presents (round_id BLOB NOT NULL, role TEXT NOT NULL, node TEXT NOT NULL, bytes BLOB NOT NULL,
      PRIMARY KEY (round_id, role, node));
    CREATE TABLE IF NOT EXISTS seat_signed (round_id BLOB NOT NULL, role TEXT NOT NULL, seated TEXT NOT NULL, signature BLOB NOT NULL,
      PRIMARY KEY (round_id, role));
    CREATE TABLE IF NOT EXISTS seat_sigs (round_id BLOB NOT NULL, role TEXT NOT NULL, seating TEXT NOT NULL, node TEXT NOT NULL, signature BLOB NOT NULL,
      PRIMARY KEY (round_id, role, seating, node));
    CREATE TABLE IF NOT EXISTS seat_certs (round_id BLOB NOT NULL, role TEXT NOT NULL, cert BLOB NOT NULL, PRIMARY KEY (round_id, role));
    CREATE TABLE IF NOT EXISTS seat_reseats (round_id BLOB NOT NULL, role TEXT NOT NULL, anchor TEXT NOT NULL, idx INTEGER NOT NULL, PRIMARY KEY (round_id, role));
    CREATE TABLE IF NOT EXISTS seat_equivocations (round_id BLOB NOT NULL, role TEXT NOT NULL, a BLOB NOT NULL, b BLOB NOT NULL,
      PRIMARY KEY (round_id, role));
    CREATE TABLE IF NOT EXISTS seat_seen (round_id BLOB NOT NULL, role TEXT NOT NULL, seating TEXT NOT NULL, node TEXT NOT NULL, present TEXT NOT NULL,
      left_out TEXT NOT NULL, signature BLOB NOT NULL, PRIMARY KEY (round_id, role, seating, node));
    CREATE TABLE IF NOT EXISTS seat_presigs (round_id BLOB NOT NULL, node TEXT NOT NULL, txid TEXT NOT NULL, vout INTEGER NOT NULL, signature BLOB NOT NULL, kept_ms INTEGER NOT NULL,
      PRIMARY KEY (round_id, node, txid, vout));
    CREATE INDEX IF NOT EXISTS seat_presigs_bond ON seat_presigs (txid, vout, kept_ms);
    CREATE TABLE IF NOT EXISTS own_hold_panels (txid TEXT NOT NULL, vout INTEGER NOT NULL, script TEXT NOT NULL, panel_a TEXT NOT NULL, panel_b TEXT NOT NULL, PRIMARY KEY (txid, vout, script));
    CREATE TABLE IF NOT EXISTS seat_withheld (round_id BLOB NOT NULL, role TEXT NOT NULL, node TEXT NOT NULL, PRIMARY KEY (round_id, role, node));
    CREATE TABLE IF NOT EXISTS seat_seatings (round_id BLOB NOT NULL, role TEXT NOT NULL, seating TEXT NOT NULL, seated TEXT NOT NULL,
      PRIMARY KEY (round_id, role, seating));
    CREATE TABLE IF NOT EXISTS seat_signed_at (round_id BLOB NOT NULL, role TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (round_id, role));
    CREATE TABLE IF NOT EXISTS seat_switched (round_id BLOB NOT NULL, role TEXT NOT NULL, seating TEXT NOT NULL, PRIMARY KEY (round_id, role));
    CREATE TABLE IF NOT EXISTS seat_lower_stands (round_id BLOB NOT NULL, role TEXT NOT NULL, PRIMARY KEY (round_id, role));
    CREATE TABLE IF NOT EXISTS seat_copies (round_id BLOB NOT NULL, role TEXT NOT NULL, cert BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS seat_copies_round ON seat_copies (round_id, role);
    CREATE TABLE IF NOT EXISTS seat_entry_asks (cert_of BLOB NOT NULL, role TEXT NOT NULL, seating TEXT NOT NULL, round_index INTEGER, until_ms INTEGER NOT NULL, contract BLOB NOT NULL, cert BLOB NOT NULL, asks INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (cert_of, role, seating));
    CREATE TABLE IF NOT EXISTS seat_moved (round_id BLOB NOT NULL, role TEXT NOT NULL, PRIMARY KEY (round_id, role));
    CREATE TABLE IF NOT EXISTS seat_attempts (round_id BLOB NOT NULL PRIMARY KEY, attempt INTEGER NOT NULL);
  `);
  // when each PRESENT arrived (kanban #1248)
  if (!db.prepare('PRAGMA table_info(seat_presents)').all().some((c) => c.name === 'received_ms')) db.exec('ALTER TABLE seat_presents ADD COLUMN received_ms INTEGER');
  // A SECOND SIGNATURE'S JUSTIFICATION (protocol 22, kanban #738): kept with it, here and at the peers that hold it
  for (const t of ['seat_signed', 'seat_sigs']) {
    if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'justification')) db.exec(`ALTER TABLE ${t} ADD COLUMN justification BLOB`);
  }
  // AND THE SEATED LIST OF EACH SIGNATURE HELD (kanban #746): a signature this node holds is presented to the judge with its seating
  if (!db.prepare('PRAGMA table_info(seat_sigs)').all().some((c) => c.name === 'seated')) db.exec('ALTER TABLE seat_sigs ADD COLUMN seated TEXT');
  // WHEN EACH SIGNATURE WAS MADE HERE, OR ANOTHER NODE'S KEPT (kanban #6985): seat_signed_at holds this node's present one's alone
  if (!db.prepare('PRAGMA table_info(seat_sigs)').all().some((c) => c.name === 'signed_ms')) db.exec('ALTER TABLE seat_sigs ADD COLUMN signed_ms INTEGER');
  // WHETHER A HELD CERTIFICATE WAS CONFIRMED BY MOST OF THE DRAWN SEATS (kanban #2360, #2363): 0 from its first keep until a confirm read sees more than half
  // of the drawn hold its seating, then 1. A column of seat_certs, so it goes with the certificate when the round is pruned (transcript-prune.js) and is no
  // round-marking table of its own. Certificates kept before this column existed read NULL and count as confirmed: they were read while their round was indexed.
  try { db.exec('ALTER TABLE seat_certs ADD COLUMN confirmed INTEGER'); } catch { /* there already */ }
  // THE CERTIFICATES WHOSE EFFECT IS NOT KNOWN TO STAND (kanban #5530): each certificate kept or replaced is owed its write-in (kanban #1940) and its reseat
  // row (kanban #4784) until both are read back from the store, so a start looks again at the few still owed (settleOwed), not at every certificate it
  // ever kept. Triggers write the row, inside the certificate's own statement: no crash comes between them, and an older version run on this store
  // for a while owes what it keeps too. A store that lacks the table or a trigger owes every certificate once. The column is not named `round_id`: the prune
  // would take the row for a mark of use. Written through round.db: no batch answer reads it, and a write here would make every kept one stale
  transact(round.db, () => {
    if (round.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('seat_owed', 'seat_owed_kept', 'seat_owed_replaced')").get().n === 3) return;
    round.db.exec(`
      CREATE TABLE IF NOT EXISTS seat_owed (cert_of BLOB NOT NULL, role TEXT NOT NULL, PRIMARY KEY (cert_of, role)) WITHOUT ROWID;
      CREATE TRIGGER IF NOT EXISTS seat_owed_kept AFTER INSERT ON seat_certs BEGIN INSERT OR IGNORE INTO seat_owed (cert_of, role) VALUES (NEW.round_id, NEW.role); END;
      CREATE TRIGGER IF NOT EXISTS seat_owed_replaced AFTER UPDATE OF cert ON seat_certs BEGIN INSERT OR IGNORE INTO seat_owed (cert_of, role) VALUES (NEW.round_id, NEW.role); END;
      INSERT OR IGNORE INTO seat_owed (cert_of, role) SELECT round_id, role FROM seat_certs ORDER BY round_id, role;
    `);
  });
  const owedNoMore = (rid, role) => round.db.prepare('DELETE FROM seat_owed WHERE cert_of = ? AND role = ?').run(rid, role);
  const me = toHex(round.pubkey);
  // THE SEATED LISTS OF THE SEATINGS SIGNED (kanban #738): `${rid}:${role}:${seating id}` -> node keys hex, for every seating a
  // signature over it was kept of - a seating this node did not sign is known by its id only in seat_sigs.
  // KEPT IN THE STORE BESIDE seat_sigs (kanban #2140, #2208, #2298, wf1489 a44 refute-3): the map alone was lost at a restart, so a kept signature over a
  // seating before ours - the #1609 withholder's - counted as signing again ("not remembered here") and the restarted seat never moved while the others
  // did. The map is a cache of seat_seatings; seatingOf reads the store on a miss.
  const seatings = new Map();
  const rememberSeating = (rid, role, id, list) => {
    const key = `${toHex(rid)}:${role}:${id}`;
    if (seatings.has(key)) return;
    seatings.set(key, list);
    if (seatings.size > 20000) seatings.delete(seatings.keys().next().value);
    db.prepare('INSERT OR IGNORE INTO seat_seatings (round_id, role, seating, seated) VALUES (?, ?, ?, ?)').run(rid, role, id, JSON.stringify(list));
  };
  const seatingOf = (w, id) => {
    const key = `${w.ridHex}:${w.role}:${id}`;
    if (seatings.has(key)) return seatings.get(key);
    const r = db.prepare('SELECT seated FROM seat_seatings WHERE round_id = ? AND role = ? AND seating = ?').get(w.t.rid, w.role, id);
    let list = null; try { list = r ? JSON.parse(r.seated) : null; } catch { list = null; }
    if (Array.isArray(list)) { seatings.set(key, list); if (seatings.size > 20000) seatings.delete(seatings.keys().next().value); }
    return Array.isArray(list) ? list : null;
  };
  /** The members this node left a seating for, as withholders (kanban #1509, kept in seat_withheld): a seating that seats one is never gone back to (#2208). */
  const leftFor = (w) => new Set(db.prepare('SELECT node FROM seat_withheld WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node));
  /** Does this seat hold a certificate of the round's role (of every role)? (kanban #5106: the probe was written out 15 times) */
  const hasCert = (rid, role) => !!db.prepare('SELECT 1 FROM seat_certs WHERE round_id = ? AND role = ?').get(rid, role);
  const allCerts = (rid) => SEATING_ROLES.every((role) => hasCert(rid, role));
  // THE CERTIFICATES HELD, READ WHEN ASKED FOR (kanban #4971): the agent read and decoded every seat_certs row when it was made - one per round and role ever
  // seated here - and held them all for good. `${rid}:${role}` -> seated hex list, null: equivocated (kanban #4891 rule 4: not where the lower list hash
  // stands - seat_certs then holds it); a miss reads the store, and its answer (a certificate or none) is kept, the newest CERTS_KEPT. This agent writes
  // every certificate, equivocation and lower-stands row, and sets each key here after its write; the prune's deletes come through forget.
  const certs = (() => {
    const ABSENT = Symbol('no certificate'), kept = new Map(), CERTS_KEPT = 20000;
    const keep = (key, v) => { kept.delete(key); kept.set(key, v); if (kept.size > CERTS_KEPT) kept.delete(kept.keys().next().value); };
    const split = (key) => { const at = key.lastIndexOf(':'); return [fromHex(key.slice(0, at)), key.slice(at + 1)]; };
    const voided = (rid, role) => !!db.prepare('SELECT 1 FROM seat_equivocations e WHERE e.round_id = ? AND e.role = ? AND NOT EXISTS (SELECT 1 FROM seat_lower_stands l WHERE l.round_id = e.round_id AND l.role = e.role)').get(rid, role);
    const read = (key) => {
      const [rid, role] = split(key);
      if (voided(rid, role)) return null;
      const r = db.prepare('SELECT cert FROM seat_certs WHERE round_id = ? AND role = ?').get(rid, role);
      try { return r ? decodeSeated(new Uint8Array(r.cert)) : ABSENT; } catch { return ABSENT; }
    };
    const look = (key) => { if (kept.has(key)) return kept.get(key); const v = read(key); keep(key, v); return v; };
    const api = { get: (key) => { const v = look(key); return v === ABSENT ? undefined : v; }, has: (key) => look(key) !== ABSENT,
      set: (key, v) => { keep(key, v); return api; }, delete: (key) => kept.delete(key),
      /** Equivocated (null), asked without reading the certificate. */
      equivocated: (key) => (kept.has(key) ? kept.get(key) === null : voided(...split(key))) };
    return api;
  })();
  // a kept certificate was checked before it was kept (keepCert): read back, it names its seated
  function decodeSeated(cert) { return decodeSeatingCertificate(cert).seated.map(seatedHexOf); }
  function seatingIdOfCert(cert) { try { const d = decodeSeatingCertificate(cert); return seatingId({ roundId: d.roundId, role: d.role, seated: d.seated }); } catch { return new Uint8Array(0); } }

  // A TABLE'S LATER SEATINGS (kanban #1020, the owner 2026-11-02: "Die tote node muss doch 120s vor Runden Beginn einchecken, das kann sie doch nicht"; measured 10:45Z: a node
  // gone since 04:00Z sat in two RPS tables, because a table was seated once, by its first round). `${anchor hex}:${role}` -> [{ index, rid, seated }], lowest index first: a
  // certificate on a later round of the table seats that round and the ones after it. Empty for every table that lost nobody.
  const reseats = new Map();
  // CHECK-IN SEATINGS THAT DO NOT STAND ON THIS SEAT'S DRAW (kanban #2564, feedback #019, measured 2026-11-12 on an RPS table of federation 337ae01a: check-ins
  // 264 and 297 were signed at 00:35Z / 00:39Z on a draw that is not the round's - verifySeating against every seat's draw of today: "not in score order" -
  // and the seats kept seating every later round by them; a client checks them, refuses them and refuses the round). `${rid hex}:${role}`; a stale one is
  // skipped where a round's seating is looked up, so the table falls back to the newest seating that stands; a round with entries keeps its seats (#1020)
  const staleReseats = new Set();
  let reseatsCheckedMs = 0;
  const tableStarts = new Map();   // anchor hex -> round 0's start
  /** Where a round's certificate sits in its table's reseat list: { anchorHex, index }, null for a round that is no later round of a table. */
  // `strict` (settleOwed, kanban #4784): a failed read or a held contract that does not decode throws - only a round held nowhere here is none
  const reseatAt = (rid, posted = null, strict = false) => {
    let c;
    if (strict) {
      const row = round.get(rid);
      if (!row && db.prepare('SELECT 1 FROM rounds WHERE round_id = ?').get(rid)) throw new Error(`round ${toHex(rid).slice(0, 16)}: its contract does not decode`);
      c = row ? decodeRoundContract(new Uint8Array(row.contract)) : null;
    } else try { const row = round.get(rid); c = row ? decodeRoundContract(new Uint8Array(row.contract)) : posted; } catch { c = posted; }
    const a = c ? tableAnchorOf(c) : null;
    return a && !a.first ? { anchorHex: toHex(a.anchorId), index: c.roundIndex } : null;
  };
  // kept beside the certificate: a seat may hold no row of the check-in, and must still know it after a restart
  const writeReseat = (rid, role, at) => db.prepare('INSERT OR IGNORE INTO seat_reseats (round_id, role, anchor, idx) VALUES (?, ?, ?, ?)').run(rid, role, at.anchorHex, at.index);
  const noteReseat = (rid, role, seated, posted = null) => {
    const at = reseatAt(rid, posted);
    if (!at) return;
    writeReseat(rid, role, at);
    listReseat(at.anchorHex, role, at.index, rid, seated);
  };
  /** Every reseat entry of round `rid` seats `seated` from now on (null: nothing). */
  const setReseat = (rid, seated) => { const h = toHex(rid); for (const list of reseats.values()) for (const x of list) if (toHex(x.rid) === h) x.seated = seated; };
  const listReseat = (anchorHex, role, index, rid, seated) => {
    if (certs.equivocated(`${toHex(rid)}:${role}`)) seated = null;   // kanban #2091: an equivocated check-in seats nothing, read again or not
    const key = `${anchorHex}:${role}`;
    const list = reseats.get(key) || reseats.set(key, []).get(key);
    // a seating this seat took instead of the one it held (kanban #2245, keepCert `supersede`) replaces it at its index
    const at = list.find((x) => x.index === index);
    if (at) { at.rid = rid; at.seated = seated; return; }
    list.push({ index, rid, seated });
    list.sort((x, y) => x.index - y.index);
  };
  // THE TABLES' RESEAT LISTS, FROM seat_reseats (kanban #1020); a certificate kept without its reseat row (before #1020, or while its round's contract was
  // not readable here) is given one by settleOwed, a page a turn at the first tick - not by decoding every certificate when the agent is made (#4971)
  // AND WHEN IT HAS RUN (kanban #4784): true once that is done, false when it or the tick before it failed - the start's walk waits on it
  // before it lapses a later table round that no certificate or reseat row seats
  let reseatsDone = null;
  const reseatsReady = new Promise((r) => { reseatsDone = r; });
  // THE SERVER'S SHUTDOWN, PASSED IN BY ITS TIMER (kanban #4784): a tick running at close() stops after each page's yield,
  // after each peer phase and each certify it awaits, and writes nothing more; clearing the timer stopped only the ticks after it
  let stopped = () => false;
  for (const r of db.prepare('SELECT s.round_id, s.role, s.anchor, s.idx, c.cert FROM seat_reseats s JOIN seat_certs c ON c.round_id = s.round_id AND c.role = s.role').all()) {
    try { listReseat(r.anchor, r.role, Number(r.idx), new Uint8Array(r.round_id), decodeSeated(new Uint8Array(r.cert))); } catch { /* unread */ }
  }
  // AN EQUIVOCATED CHECK-IN SEATS NOTHING (kanban #2091, #1489 sm7 census-1): keepCert records the pair and nulls the round's certificate, but
  // the check-in's first certificate stayed in the table's reseat list - every later round of the table was still seated by whichever of the
  // two reached this seat first, so two seats holding the same pair seated different nodes. The check-in's entry seats nothing (null), here
  // and after a restart, until a later check-in seats the table again.
  const nullReseat = (rid) => setReseat(rid, null);
  for (const r of db.prepare('SELECT e.round_id FROM seat_equivocations e WHERE NOT EXISTS (SELECT 1 FROM seat_lower_stands l WHERE l.round_id = e.round_id AND l.role = e.role)').all()) nullReseat(new Uint8Array(r.round_id));
  /** The seating that seats round `index` of the table: the newest certificate at or before it, and the table's first otherwise. Null while none stands. */
  const tableSeatingAt = (anchorHex, role, index, { keepStale = false } = {}) => {
    const later = reseats.get(`${anchorHex}:${role}`);
    if (later) for (let i = later.length - 1; i >= 0; i--) if (later[i].index <= index && (keepStale || !staleReseats.has(`${toHex(later[i].rid)}:${role}`))) return later[i].seated;
    return certs.get(`${anchorHex}:${role}`) || null;
  };
  /** Is this round of a table one of its check-ins? The table's rounds are evenly spaced, so round 0's start gives the spacing. */
  const checkInOf = (c, anchor) => {
    if (!anchor || anchor.first || c.roundIndex < 1) return false;
    const a = toHex(anchor.anchorId);
    let t0 = tableStarts.get(a);
    if (t0 === undefined) {
      const row = round.get(anchor.anchorId);
      let c0 = null; try { c0 = row ? decodeRoundContract(new Uint8Array(row.contract)) : contractOf(anchor.anchorId); } catch { c0 = null; }
      if (!c0) return false;
      t0 = c0.startTimeMs; tableStarts.set(a, t0);
    }
    const period = (c.startTimeMs - t0) / BigInt(c.roundIndex);
    return period > 0n && c.startTimeMs / TABLE_CHECK_IN_MS !== (c.startTimeMs - period) / TABLE_CHECK_IN_MS;
  };

  /** Do seatings `xs` and `ys` (keys hex) differ only by members one left out and reserves ranked below all of its members (kanban #1707)? */
  const leftOutPair = (drawn, xs, ys) => {
    const rank = new Map(drawn.map((k, i) => [toHex(k), i]));
    const leftOut = (p, q) => { const inQ = new Set(q), inP = new Set(p);
      const gone = p.filter((k) => !inQ.has(k)), added = q.filter((k) => !inP.has(k));
      const low = Math.max(...p.map((k) => (rank.has(k) ? rank.get(k) : Infinity)));
      return gone.length > 0 && added.every((k) => rank.has(k) && rank.get(k) > low); };
    return leftOut(xs, ys) || leftOut(ys, xs);
  };
  // A CERTIFICATE HELD HERE THAT MOST DRAWN SEATS HAVE NOT SHOWN YET (kanban #2245): `${rid}:${role}` -> last read (ms); confirmed ones are read no more
  const confirmAsked = new Map();
  const confirmed = new Set();
  // `${ridHex}:${role}` -> Map<`${seatingId}:${node}`, drawnHex>: the ordered draw each held seat_sigs justification last passed against (kanban #5943)
  const checkedJustificationDraw = new Map();
  const drawnHexOf = (w) => w.drawnHex || (w.drawnHex = w.drawnKeys.map(toHex).join(','));
  const rememberJustificationDraw = (rk, sk, draw) => {
    let m = checkedJustificationDraw.get(rk);
    if (!m) { m = new Map(); checkedJustificationDraw.set(rk, m); if (checkedJustificationDraw.size > 20000) checkedJustificationDraw.delete(checkedJustificationDraw.keys().next().value); }
    m.set(sk, draw);
  };
  // EVERY HELD CERTIFICATE NOT CONFIRMED YET, WHATEVER ITS ROUND'S AGE (kanban #2360, #2363, wf1489 a45 refute 5 s3): the tick's confirm read (#2245, #2321)
  // runs only while the round is in its index - 10 min after the start - so a seat that took its first certificate after that (down for longer, newly joined,
  // a drawn seat back late; a long round is played and settled long after) kept whatever POST /seating handed it first (a stranger can relay M's superseded
  // S), refused the honest T by #1707 and seated S for good; and askUnwritten's table round 0 and #1020 check-in keeps took the first valid answer of any
  // drawn seat and were never confirmed at all. Each first keep is listed here (and kept 0 in seat_certs.confirmed, so a restart lists it again), and the
  // confirm pass beside the tick (confirmHeld) reads the drawn seats for it until more than half hold its seating or another one replaces it (`supersede`).
  // `${rid}:${role}` -> { rid, ridHex, role, index, askedMs, tries }
  const pending = new Map();
  const confirm = (key) => {
    confirmed.add(key); confirmAsked.delete(key); if (confirmed.size > 20000) confirmed.delete(confirmed.values().next().value);
    const p = pending.get(key);
    if (p) { pending.delete(key); try { db.prepare('UPDATE seat_certs SET confirmed = 1 WHERE round_id = ? AND role = ?').run(p.rid, p.role); } catch { /* read again after a restart */ } }
  };
  const listPending = (rid, role, index = null) => {
    const key = `${toHex(rid)}:${role}`;
    if (confirmed.has(key) || pending.has(key)) return;
    pending.set(key, { rid: new Uint8Array(rid), ridHex: toHex(rid), role, index, askedMs: -Infinity, tries: 0 });
  };
  /** A certificate confirmed or not is read against the drawn seats' once more. */
  const readAgain = (rid, role, index = null) => { confirmed.delete(`${toHex(rid)}:${role}`); listPending(rid, role, index); };
  for (const r of db.prepare('SELECT c.round_id, c.role, s.idx FROM seat_certs c LEFT JOIN seat_reseats s ON s.round_id = c.round_id AND s.role = c.role WHERE c.confirmed = 0').all()) {
    listPending(new Uint8Array(r.round_id), r.role, r.idx === null || r.idx === undefined ? null : Number(r.idx));
  }

  // THE CHECK OF A CERTIFICATE, against this node's own draw for the round
  const contractAt = (rid, index = null) => { const row = round.get(rid); return row ? decodeRoundContract(new Uint8Array(row.contract)) : contractOf(rid, index); };
  const checkFor = (rid, role, index = null) => {
    // A TABLE'S FIRST ROUND THIS SEAT NEVER WROTE (kanban #604: the 10-24 series reached the test host seats at 00:12Z, after their
    // tables' round 0 had started, so no certificate could be checked and they answered the unseated draw): `contractOf` builds it
    // from a series this seat holds, and it is drawn as a posted contract
    const row = round.get(rid);
    const posted = row ? null : contractOf(rid, index);
    if (!row && !posted) return null;
    const c = roster.committeeFor(rid, role, posted ? { posted } : {});
    if (!c.ok) return { refused: c.why };
    const contract = row ? decodeRoundContract(new Uint8Array(row.contract)) : posted;
    return { roundId: rid, role, drawn: c.drawn.map((e) => e.pubkey), slots: slotsForRole(contract, role), verify, listsPresent: seatingListsPresent(contract), contract, posted };
  };
  /**
   * DOES SEATING `a` REPLACE SEATING `b` (kanban #1681, #1741)? Node keys hex, `drawn` the round's draw in score order: `a` leaves out at least one member of `b`,
   * and each node it seats that `b` did not ranks after every member of `b` - `b` less the members that withheld, the next reserves in (resign, #1509). Never
   * both ways round: a node of `a` not in `b` ranks after one of `b` not in `a`, so the reverse cannot hold too.
   */
  const replaces = (a, b, drawn) => {
    const rank = new Map(drawn.map((k, i) => [k, i]));
    const inA = new Set(a), inB = new Set(b);
    if (!b.some((k) => !inA.has(k)) || !a.every((k) => rank.has(k)) || !b.every((k) => rank.has(k))) return false;
    const last = Math.max(...b.map((k) => rank.get(k)));
    return a.filter((k) => !inB.has(k)).every((k) => rank.get(k) > last);
  };
  /**
   * DID ANY ROUND THE CERTIFICATE HELD ON `rid` SEATS TAKE ENTRIES (kanban #2083, wf1489 v1 refute-17-s3-2 of #1509)? The round itself, and on a table every
   * round from it up to the table's next seating held (a table is seated by its first round and its check-ins, #1020): those rounds took their entries under
   * the held seating, and a replacement must not move the money already on the table to another committee. Rows are walked by their series ids, past the
   * leading ones a prune took, until the table's rows end.
   */
  const seatsEntries = (rid, role, contract) => {
    const has = (r) => { try { return !!(round.entriesOf && round.entriesOf(r).length); } catch { return false; } };
    if (has(rid)) return true;
    let a = null; try { a = tableAnchorOf(contract); } catch { a = null; }
    if (!a) return false;
    const from = contract.roundIndex;
    const next = (reseats.get(`${toHex(a.anchorId)}:${role}`) || []).find((x) => x.index > from);
    const upto = Math.min(next ? next.index : Infinity, from + TABLE_ENTRY_SCAN);
    let seen = false, misses = 0;
    for (let j = from + 1; j < upto; j++) {
      const r = seriesRoundIdOf(contract.seriesId, j);
      if (!round.get(r)) { if (seen && ++misses >= 64) return false; continue; }
      seen = true; misses = 0;
      if (has(r)) return true;
    }
    return false;
  };
  // AFTER ENTRY CLOSE A SEAT SIGNS NO SEATING, AND TAKES ONE ONLY FOR A ROUND THAT WAS ENTERED UNDER IT (kanban #5211, #5216, RULED c15419, c15455, c15961,
  // c21020). A round the certificate covers must hold an entry that `receiptsNeeded` of the seats it seats list, each of them naming that very seating as its
  // own: an entry proves that a certificate stood before the close, not which one, so neither an entry held here nor a seat on another seating counts.
  // While a later round of its table is still open a table's certificate is taken (never signed) without one. Model: spec/tla/seating-closed
  const closed = (contract) => BigInt(Math.floor(nowMs())) >= BigInt(contract.entryCloseMs);
  const anchorOf = (contract) => { try { return tableAnchorOf(contract); } catch { return null; } };
  /** The last round a certificate on `contract` may seat: { index, closeMs }. A table no series is held of ends at its latest round held. */
  const lastRoundOf = (contract) => {
    const a = anchorOf(contract), own = { index: contract.roundIndex, closeMs: BigInt(contract.entryCloseMs) };
    if (!a) return own;
    const end = tableEndOf(contract);
    if (end) return end.index > own.index ? end : own;
    const t = tables.get(toHex(a.anchorId)), row = t && round.get(t.rid);
    if (!row) return own;
    const c = decodeRoundContract(new Uint8Array(row.contract));
    return c.roundIndex > own.index ? { index: c.roundIndex, closeMs: BigInt(c.entryCloseMs) } : own;
  };
  const enteredUnder = new Set();   // `${rid}:${role}:${seating id}` a round of which was found entered
  const enteredKey = (rid, role, seated) => `${toHex(rid)}:${role}:${toHex(seatingId({ roundId: rid, role, seated }))}`;
  const wasEntered = (rid, role, seated) => enteredUnder.has(enteredKey(rid, role, seated));
  /** After the close of the last round it seats the certificate held stays, whatever the order says, unless a round was entered under the other one alone. */
  const heldPastClose = (contract) => !!contract && BigInt(Math.floor(nowMs())) >= lastRoundOf(contract).closeMs;
  const mayTake = (rid, role, seated, contract) => !heldPastClose(contract) || wasEntered(rid, role, seated);
  // each is kept in the store too, for a restart: with its contract and its end, as the series are read later; its column is not named `round_id`, for the prune, like seat_owed's
  const entryAsks = new Map();      // enteredKey -> { rid, role, bytes, index, contract, seated, untilMs, asks, askedMs, at, last }
  const keepAsk = (key, ask) => entryAsks.set(key, { asks: 0, askedMs: -Infinity, at: 0, last: Infinity, ...ask });
  // An ask stays until it is answered or a day old, so posting its certificate again starts nothing anew. One more counts toward its caller's REFUSED_A_MINUTE, and
  // callers fill half the list at most: the certificates this seat reads itself have the rest
  const askForEntry = (rid, role, bytes, seated, index, contract, from) => {
    const key = enteredKey(rid, role, seated), untilMs = Number(lastRoundOf(contract).closeMs + ENTRY_ASK_UNTIL_MS);
    if (entryAsks.has(key) || enteredUnder.has(key) || nowMs() >= untilMs) return;
    if (entryAsks.size >= (from === undefined ? ENTRY_ASKS_MOST : ENTRY_ASKS_MOST / 2) || (from !== undefined && refusedBy.full(from))) return;
    judged = true;
    keepAsk(key, { rid, role, bytes, index, contract, seated: seated.map(toHex), untilMs });
    log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: a certificate of ${seated.length} came after entry close: not taken before an entry under it is found, asked of its seats (kanban #5211)`);
    round.db.prepare('INSERT OR IGNORE INTO seat_entry_asks (cert_of, role, seating, round_index, until_ms, contract, cert) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(rid, role, toHex(seatingId({ roundId: rid, role, seated })), index, untilMs, encodeRoundContract(contract), bytes);
  };
  const askRow = (a) => [a.rid, a.role, toHex(seatingId({ roundId: a.rid, role: a.role, seated: a.seated.map(fromHex) }))];
  const askNoMore = (key) => {
    const a = entryAsks.get(key);
    if (!entryAsks.delete(key)) return;
    round.db.prepare('DELETE FROM seat_entry_asks WHERE cert_of = ? AND role = ? AND seating = ?').run(...askRow(a));
  };
  for (const x of round.db.prepare('SELECT * FROM seat_entry_asks ORDER BY rowid').all()) {
    const rid = new Uint8Array(x.cert_of), bytes = new Uint8Array(x.cert), { seated } = decodeSeatingCertificate(bytes);
    keepAsk(enteredKey(rid, x.role, seated), { rid, role: x.role, bytes, index: x.round_index, contract: decodeRoundContract(new Uint8Array(x.contract)), seated: seated.map(toHex), untilMs: x.until_ms,
      asks: x.asks, ...(x.asks && { askedMs: nowMs() }) });   // the pause it was in starts again: a full list does not ask everybody at once
  }
  const NOT_ENTERED = 'entry close has passed and no entry of a round it seats is known to stand under it (kanban #5211)';
  // REPLACEMENTS REFUSED FOR GOOD (kanban #2083): entries never leave a round, so a replacement refused for them is refused again without its signatures checked
  const refusedLate = new Set();
  let lastCanonicalKey = null;
  // ASKED TOO OFTEN (kanban #7026): every copy with another junk tail is judged anew. A caller of POST /seating (`from`) whose certificates were
  // checked and refused REFUSED_A_MINUTE times in a minute gets no further check. What the seat reads or builds itself names no caller
  const REFUSED_A_MINUTE = 60, TOO_MANY = Object.freeze({ ok: false, status: 429, why: 'too many refused seating certificates from this address: ask again in a minute' });
  const refusedBy = pocketTicketRateLimit(REFUSED_A_MINUTE, { now: () => Number(nowMs()) });
  let judged = false;
  const refusedCerts = new Map(), REFUSED_CERTS_MOST = 20000;   // kanban #3254: what a certificate was judged on -> its refusal
  // kanban #3254: a refusal is answered again from refusedCerts while the held certificate stays the one it was refused against (the key names it);
  // "cannot draw that round yet" and "holds yet" are not kept - they may change
  // ONE CERTIFICATE KEPT OR REPLACED IN ONE TRANSACTION (kanban #4963, #5101, #4932): the replace branches below wrote seat_certs, the reseat row and
  // (#4891 rule 4) the equivocation and its "the lower list hash stands" flag one autocommit at a time, so a throw or a crash between them left a flag
  // without its certificate - after a restart this seat seated another list than the seats that hold both. The rows land together or none do; the
  // maps follow the commit, and the caller writes its seated into the round after it (writeIn; settleOwed covers a crash before it).
  // `rows()` the branch's own rows; `write` false: the certificate held stays (only the rows are written)
  const replaceCert = (rid, role, bytes, seated, contract, { rows = () => {}, write = true, unconfirm = false } = {}) => {
    const at = write ? reseatAt(rid, contract) : null;
    transact(db, () => {
      rows();
      // an equivocated certificate that stands again was not written in while it seated nothing: the next start looks (kanban #5530)
      if (!write) { round.db.prepare('INSERT OR IGNORE INTO seat_owed (cert_of, role) VALUES (?, ?)').run(rid, role); return; }
      db.prepare(`UPDATE seat_certs SET cert = ?${unconfirm ? ', confirmed = 0' : ''} WHERE round_id = ? AND role = ?`).run(bytes, rid, role);
      if (at) writeReseat(rid, role, at);
    });
    certs.set(`${toHex(rid)}:${role}`, seated);
    if (!write) return;
    setReseat(rid, seated);
    if (at) listReseat(at.anchorHex, role, at.index, rid, seated);
  };
  /** Are the round's signer nodes the seated of its settlement certificate? */
  const writtenIn = (rid) => {
    const seated = certs.get(`${toHex(rid)}:settlement`);   // none: equivocated or unread
    return !!seated && (typeof round.signerNodes === 'function' ? round.signerNodes(rid) : []).map(toHex).sort().join() === [...seated].sort().join();
  };
  /** A certificate's seated written into its round; owed no more once the store shows it (kanban #5530). Its reseat row came with it. */
  const writeIn = (rid, role, seated, contract, opts) => {
    try {
      onSeated(rid, role, seated, contract, opts);
      if (role !== 'settlement' || writtenIn(rid)) owedNoMore(rid, role);
    } catch (e) { log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: ${e.message}`); }
  };
  // THE OTHER COMPLETE SEATINGS OF A 22 ROUND AND WHAT THEIR SIGNATURES SAY (kanban #6477): seat_copies holds the certificates beside the one that stands
  // (seat_certs) - each seating's, and one more of a seating a member signed twice, or whose steps do not fit into one (seatingCopies). A step whose other seating nobody holds yet is kept too:
  // it counts when that one comes, so what is known here does not depend on what came first. A certificate needs every member's signature and a copy a
  // valid step not held, so no stranger adds a row, and a member that signs one seating over and over at most SEATING_SIGNATURES_MOST - 1 of each
  // seating; they go with the round (transcript-prune.js) or its attempt
  const copiesOf = (rid, role) => db.prepare('SELECT cert FROM seat_copies WHERE round_id = ? AND role = ? ORDER BY rowid').all(rid, role).map((r) => decodeSeatingCertificate(new Uint8Array(r.cert)));
  const listOf = (c) => c.seated.map(toHex).join(',');
  /**
   * A CHECKED CERTIFICATE BESIDE THE ONE HELD (kanban #6477, RULED 2026-12-23): another seating, or a copy that carries a step not seen before. Everything
   * held is weighed again - the certificates, with the signatures this seat gathered itself that fit into one - and the seating that stands is a function of
   * the certificates kept (seatingStanding), whatever came first: what counts here is what is handed on. Money already on the table keeps its committee
   * (#2083); `supersede` (most drawn seats hold it) as #2245.
   * A certificate made here obeys the size rule of a posted one (#6617).
   */
  const weigh = (rid, role, { bytes, cert, old, heldCert, check, rank, index, supersede, from }) => {
    const key = `${toHex(rid)}:${role}`, another = listOf(cert) !== listOf(heldCert), presented = presentedOf(rid, role);
    const e = another ? seatingEquivocation(old, bytes, check, presented) : null;
    if (e && !e.ok) return { ok: false, why: e.why };
    lastCanonicalKey = null; judged = false;   // it checks: what is answered from here changes with what is held, and is no refusal of its caller's
    // what was kept under the draw of a block taken back since may not stand under this one: the draw is in no signature, so its lists are judged again alone
    const drawnNow = { ...check, verify: () => true };
    const held = [heldCert, ...copiesOf(rid, role).filter((c) => verifySeating(encodeSeatingCertificate(c), drawnNow).ok), cert], groups = new Map();
    for (const c of held) groups.set(listOf(c), [...(groups.get(listOf(c)) || []), c]);
    for (const { nodePubkey, seated, signature, justification } of presented)
      if (justification && verifyJustification(justification, { ...drawnNow, signer: nodePubkey, onto: seated }).ok) groups.get(listOf({ seated }))?.push({ seated, signatures: [{ nodePubkey, signature }], justifications: [{ nodePubkey, justification }] });
    const nodesDrawn = new Set(check.drawn.map(toHex)), out = outOf(rid, check.posted);
    const fits = (c) => seatingBytes(c) <= SEATING_CERT_READ_MOST || listsOfRound(certificateLists(c), nodesDrawn, out);
    const kept = [...groups.values()].flatMap((copies) => seatingCopies(copies, held, fits)), first = (c) => kept.find((x) => listOf(x) === listOf(c));
    // neither the steps nor the draw's order connects the two: the pair is kept as the proof it is, and seats the round all the same (#4891 rule 4)
    const apart = another && !seatingMoved(heldCert, cert, kept) && !comesBefore(rank, heldCert.seated.map(toHex), cert.seated.map(toHex)) && !comesBefore(rank, cert.seated.map(toHex), heldCert.seated.map(toHex));
    const rival = groups.size > 1;   // with one seating held there is nothing to decide, read again or hand on
    let stands = first(seatingStanding(rank, kept));
    const late = another && heldPastClose(check.contract), entered = late && !wasEntered(rid, role, heldCert.seated) && kept.find((x) => wasEntered(rid, role, x.seated));
    const stays = late ? !entered : listOf(stands) !== listOf(heldCert) && !(supersede && !apart) && seatsEntries(rid, role, check.contract);
    if (stays) stands = first(heldCert);
    else if (entered) stands = entered;
    if (late && !entered) askForEntry(rid, role, bytes, cert.seated, index, check.contract, from);
    const now = encodeSeatingCertificate(stands), seated = stands.seated.map(seatedHexOf), moves = listOf(stands) !== listOf(heldCert);
    replaceCert(rid, role, now, seated, check.contract, { write: Buffer.compare(Buffer.from(now), Buffer.from(old)) !== 0, rows: () => {
      if (rival) db.prepare('UPDATE seat_certs SET confirmed = 0 WHERE round_id = ? AND role = ?').run(rid, role);
      db.prepare('DELETE FROM seat_copies WHERE round_id = ? AND role = ?').run(rid, role);
      for (const c of kept) if (c !== stands) db.prepare('INSERT INTO seat_copies (round_id, role, cert) VALUES (?, ?, ?)').run(rid, role, encodeSeatingCertificate(c));
      if (!apart) return;
      db.prepare('INSERT OR IGNORE INTO seat_equivocations (round_id, role, a, b) VALUES (?, ?, ?, ?)').run(rid, role, old, bytes);
      db.prepare('INSERT OR IGNORE INTO seat_lower_stands (round_id, role) VALUES (?, ?)').run(rid, role);
    } });
    if (rival) readAgain(rid, role, index);   // what is new here is handed on by the next read (confirmRead)
    const said = `[seating] ${toHex(rid).slice(0, 16)} ${role}:`;
    if (moves) {
      log(`${said} the seating of ${seated.length} takes the place of the one held - it stands by the signatures held here (kanban #6477)`);
      writeIn(rid, role, stands.seated, check.contract, { replaced: true });
    }
    if (apart) {
      const id = toHex(seatingId(stands));
      log(`${said} two certificates - ${e.unnamed ? 'a fault that names nobody' : `equivocation by ${e.signers.map((k) => toHex(k).slice(0, 8)).join(', ')}`}; ${id.slice(0, 16)} stands, the other is ignored (kanban #4891)`);
      return { ok: true, equivocation: true, signers: e.signers.map(toHex), unnamed: e.unnamed, stands: id };
    }
    if (moves) return { ok: true, kept: true, replaced: true };
    if (!another) return { ok: true, kept: false };
    if (late) return { ok: false, superseded: true, why: NOT_ENTERED };
    if (stays) log(`${said} a later seating's certificate came after entries - the one held stands (kanban #2083)`);
    return { ok: false, superseded: true, why: stays ? 'the seating held seats rounds that took entries: a replacement does not move them' : SUPERSEDED };
  };
  const SUPERSEDED = 'superseded: that seating comes before the one certified here';
  const keepCert = (rid, role, bytes, opts = {}) => {
    lastCanonicalKey = null;
    judged = false;
    const r = keepCertOnce(rid, role, bytes, opts);
    if (judged && opts.from !== undefined && r.ok === false) refusedBy.allow(opts.from);
    if (r && r.ok === false && r.status !== 429 && lastCanonicalKey && !/cannot draw that round yet|holds yet|takes its place once|of no node of the round/.test(String(r.why))) {
      refusedCerts.set(lastCanonicalKey, r);
      if (refusedCerts.size > REFUSED_CERTS_MOST) refusedCerts.delete(refusedCerts.keys().next().value);
    }
    if (r.status === NOT_YET) readOnceJudged(rid, role);
    return r;
  };
  /** Is a certificate held here that waits for no read? One confirmed before a restart is in neither set. */
  const readNoMore = (rid, role) => { const key = `${toHex(rid)}:${role}`; return !!certs.get(key) && !pending.has(key); };
  /** Did each node certificate `c` seats sign it for this round and role? The draw is not asked, so a stranger's own keys pass. */
  const signedByAll = (rid, role, c) => {
    const seating = { roundId: rid, role, seated: c.seated }, by = new Map(c.signatures.map((x) => [toHex(x.nodePubkey), x.signature]));
    const why = new Map((c.justifications || []).map((x) => [toHex(x.nodePubkey), x.justification]));
    return c.seated.every((k) => {
      const h = toHex(k), j = why.get(h);
      try { return by.has(h) && verify(by.get(h), c.seen ? seatingSignedId(seating, justificationHash(j ? encodeJustification(j) : null)) : seatingId(seating), k); } catch { return false; }
    });
  };
  // A CERTIFICATE THIS SEAT COULD NOT JUDGE YET (kanban #6477): the one it holds is read against the drawn seats' again, over a restart too. The read waits for
  // the draw and asks nobody before it, so a seat that was blind takes what it missed at its next tick
  const readOnceJudged = (rid, role) => {
    if (!readNoMore(rid, role)) return;
    const at = db.prepare('SELECT idx FROM seat_reseats WHERE round_id = ? AND role = ?').get(rid, role);
    db.prepare('UPDATE seat_certs SET confirmed = 0 WHERE round_id = ? AND role = ?').run(rid, role);
    readAgain(rid, role, at ? Number(at.idx) : null);
  };
  const keepCertOnce = (rid, role, bytes, { index = null, supersede = false, mostHoldBytes = false, from } = {}) => {
    // ONE HELD ALREADY, byte for byte, is not checked again (2026-10-12 "figure out why CPU usage so high and
    // optimise it": every batch answer repeats a round's certificate, and each was verified - all its signatures - before the
    // seat looked whether it held exactly these bytes)
    const held = db.prepare('SELECT cert FROM seat_certs WHERE round_id = ? AND role = ?').get(rid, role);
    if (held && Buffer.compare(Buffer.from(held.cert), Buffer.from(bytes)) === 0) {
      // held from before a restart, on a round this seat has no row of: read back here (kanban #1020)
      if (index !== null) { const posted = contractOf(rid, index); if (posted) noteReseat(rid, role, decodeSeated(bytes), posted); }
      return { ok: true, kept: false };
    }
    // THE SAME SEATING AS THE ONE HELD, WHATEVER ITS SIGNATURES (kanban #4169, audit #4138 q90-outsider-census-1, bypass of #3254): a re-post of
    // the held seating with fresh junk in a seated member's slot missed both shortcuts (a new hash each time) and cost a draw and 7 Schnorr
    // checks per stranger's POST. The held certificate already certifies this round, role and seated list: nothing a post of it can change
    // BUT A STEP NOT SEEN BEFORE (kanban #6477): a copy is read when it says a member stepped and nothing held here says so, though the seating at the other
    // end is not held yet. The same answer, unchecked, for a copy of a seating that does not stand
    // WHAT A POST COSTS BEFORE A SIGNATURE IS CHECKED (kanban #6477): it is decoded once, here, and up to the budget below each of its keys is read a fixed
    // number of times at most
    let c; try { c = decodeSeatingCertificate(bytes); } catch (e) { return { ok: false, status: 400, why: e.message }; }
    const mine = held ? decodeSeatingCertificate(new Uint8Array(held.cert)) : null;
    const brings = mine && toHex(c.roundId) === toHex(rid) && c.role === role ? seatingBrings(c, [mine, ...copiesOf(rid, role)]) : 2;
    // kanban #5211: found entered since it was refused, it is judged once more
    const lifts = wasEntered(rid, role, c.seated) && !(mine && (listOf(c) === listOf(mine) || wasEntered(rid, role, mine.seated) || !heldPastClose(contractAt(rid, index))));
    if (!brings && !lifts) {
      if (listOf(c) !== listOf(mine)) {
        // read by this seat itself after a post of it that found the callers' half of the asks full
        const contract = contractAt(rid, index), copy = from === undefined && heldPastClose(contract) && copiesOf(rid, role).find((x) => listOf(x) === listOf(c));
        if (copy) askForEntry(rid, role, encodeSeatingCertificate(copy), copy.seated, index, contract);
        return { ok: false, superseded: true, why: SUPERSEDED };
      }
      if (index !== null) { const posted = contractOf(rid, index); if (posted) noteReseat(rid, role, mine.seated.map(seatedHexOf), posted); }
      return { ok: true, kept: false };
    }
    // the certificate an entry is being asked for, handed again by every peer at every tick
    const ask = mine ? null : entryAsks.get(enteredKey(rid, role, c.seated));
    if (ask && !lifts && Buffer.compare(Buffer.from(ask.bytes), Buffer.from(bytes)) === 0 && !mayTake(rid, role, c.seated, ask.contract)) return { ok: false, late: true, why: NOT_ENTERED };
    const lateKey = `${toHex(rid)}:${role}:${toHex(seatingId(c))}`;
    if (!lifts && refusedLate.has(lateKey)) return { ok: false, superseded: true, why: 'the seating held seats rounds that took entries: a replacement does not move them' };
    // CANONICAL BEFORE ANY SIGNATURE IS CHECKED, AND A REFUSAL ANSWERED ONCE (kanban #3254, audit r20 census-1): a held certificate re-posted with one
    // junk (key, signature) pair missed the byte-for-byte shortcut and was drawn and verified again (7 Schnorr checks), and a refused one was refused
    // from scratch on every repost (7 + 14). The seated members' signatures in seated order are compared with the held bytes first, and a
    // certificate refused is answered from REFUSED_CERTS_MOST kept refusals while the held certificate stays the same
    // THE KEY COVERS WHAT CAN MAKE A REFUSAL (kanban #7026): keyed by the seated's signatures alone, a stranger's copy with a broken SEEN, justification
    // or presig, posted first, refused the honest certificate after it - the seat's own too. So what follows the signatures is in the key, as sent
    // AND THE DRAW (kanban #6337): a certificate refused on the draw of a block that is taken back is judged again on the next one
    const check = checkFor(rid, role, index);
    // ONE THAT WOULD HAVE THE HELD ONE READ AGAIN HAS ITS SIGNATURES CHECKED WITHOUT THE DRAW (kanban #7421): any junk made this seat ask every drawn seat
    // once more. A seating held is more than half of the round's seats, so none has more members than twice that
    if ((!check || check.refused) && mine && readNoMore(rid, role)) {
      if (from !== undefined && refusedBy.full(from)) return TOO_MANY;
      if (c.seated.length > 2 * mine.seated.length || !signedByAll(rid, role, c)) { judged = true; return { ok: false, why: 'a node that seating seats did not sign it' }; }
    }
    if (!check || check.refused) return { ok: false, status: NOT_YET, why: `this node cannot draw that round yet${check ? `: ${check.refused}` : ''}` };
    { const by = new Map(c.signatures.map((x) => [toHex(x.nodePubkey), x.signature]));
      const canon = encodeSeatingCertificate({ roundId: c.roundId, role: c.role, seated: c.seated, signatures: c.seated.map((k) => ({ nodePubkey: k, signature: by.get(toHex(k)) || new Uint8Array(64) })) });
      if (held && Buffer.compare(Buffer.from(held.cert), Buffer.from(canon)) === 0) return { ok: true, kept: false };
      const rest = bytes.subarray(canon.length + (c.signatures.length - c.seated.length) * 96);   // SEEN, justifications, presigs: 96 bytes per signature before them
      const canonicalKey = `${toHex(rid)}:${role}:${supersede ? 's' : '-'}:${mine ? toHex(seatingId(mine)) : '-'}:${toHex(sha256(Buffer.concat([canon, rest, ...check.drawn])))}`;   // kanban #3296: the hash, not the ~65 KB canonical bytes (a stranger's padded junk filled the heap)
      const was = refusedCerts.get(canonicalKey);
      lastCanonicalKey = canonicalKey;
      if (was && !lifts && !(was.late && mayTake(rid, role, c.seated, check.contract))) {
        if (was.late) askForEntry(rid, role, bytes, c.seated, index, check.contract, from);
        return was;
      } }
    if (from !== undefined && refusedBy.full(from)) return TOO_MANY;
    // TOO LARGE FOR A PAGE WITH KEYS OF NO NODE IN IT (kanban #6617): a member that posts its own certificate with such lists is refused before a signature
    // is checked, and the honest one is kept after it. A small one, as a seat of an older build may have made, is taken. So are bytes more than half the drawn
    // seats answer exactly (`mostHoldBytes`): one member cannot make that, and a seat that left their seating would name another committee than they do. Only
    // the confirm read says so, at a seat that holds a certificate: a seat holding none never takes such a one
    const ofRound = (lists) => listsOfRound(lists, new Set(check.drawn.map(toHex)), outOf(rid, check.posted));
    if (!mostHoldBytes && bytes.length > SEATING_CERT_READ_MOST) {
      if (!ofRound(certificateLists(c)))
        return { ok: false, why: `that certificate of ${bytes.length} bytes is larger than a page reads and lists keys of no node of the round (kanban #6617)` };
    }
    // NOR IS A STEP FROM A SEATING NOBODY HOLDS that lists such keys, whatever its size (kanban #6477): it would only fill the certificate this seat answers
    else if (brings === 1 && !ofRound((c.justifications || []).flatMap((x) => justificationLists(x.justification))))
      return { ok: false, why: 'a step of that certificate leaves a seating not held here and lists keys of no node of the round (kanban #6617)' };
    judged = true;
    const v = verifySeating(bytes, check);
    if (!v.ok) return v;
    // KEPT ONLY IN ITS CANONICAL FORM (kanban #1711): verifySeating checks the seated members' signatures and nothing else, so a
    // stranger who read them off GET /seating-batch could pad a standing certificate with 65,000 junk (nodePubkey, signature)
    // pairs (6.2 MB), post it first, and every seat kept and served those bytes - the honest certificate after it then differed
    // and was refused as "one seating twice". The seat keeps exactly the seated members' signatures, the bytes certify() makes;
    // in 2.0 with the SEEN groups and justifications verifySeating held to the seated, and only the seated members' presigs.
    { const by = new Map(v.seating.signatures.map((x) => [toHex(x.nodePubkey), x.signature]));
      const seatedHex = new Set(v.seating.seated.map(toHex));
      const presigs = v.seating.presigs ? v.seating.presigs.filter((x) => seatedHex.has(toHex(x.nodePubkey))) : null;
      const canonical = encodeSeatingCertificate({ roundId: v.seating.roundId, role: v.seating.role, seated: v.seating.seated,
        signatures: v.seating.seated.map((k) => ({ nodePubkey: k, signature: by.get(toHex(k)) })),
        seen: v.seating.seen, justifications: v.seating.justifications, presigs });
      if (Buffer.compare(Buffer.from(canonical), Buffer.from(bytes)) !== 0) {
        bytes = canonical;
        if (held && Buffer.compare(Buffer.from(held.cert), Buffer.from(bytes)) === 0) return { ok: true, kept: false };
        v.seating.signatures = v.seating.seated.map((k) => ({ nodePubkey: k, signature: by.get(toHex(k)) }));
        if (presigs) v.seating.presigs = presigs;
      } }
    // A SEAT REFUSES A SEATING WHOSE MEMBER'S slash_presig DOES NOT VERIFY (5A.3B, kanban #972), and from here it holds them for a slash
    if (holdsOf) {
      let asked; try { asked = holdsOf(rid, check.contract); } catch (e) { asked = { ok: false, why: e.message }; }
      if (!asked || !asked.ok) return { ok: false, status: NOT_YET, why: `this node cannot read that round's holds yet${asked ? `: ${asked.why}` : ''}` };
      const p = checkSeatingPresigs(v.seating, asked.plan, (sig, digest, key) => slashPresigVerifies(sig, digest, key, verify));
      if (!p.ok) return p;
      for (const x of v.seating.presigs || []) keepPresig(rid, toHex(x.nodePubkey), toHex(x.txid), x.vout, x.signature);
    }
    // on a table only the first round and its check-ins hold a seating (kanban #1020)
    try { const a = tableAnchorOf(check.contract);
      if (a && !a.first && !checkInOf(check.contract, a)) return { ok: false, why: 'that round of its table is no check-in' }; } catch { /* the draw above read it */ }
    const key = `${toHex(rid)}:${role}`;
    const had = db.prepare('SELECT cert FROM seat_certs WHERE round_id = ? AND role = ?').get(rid, role);
    if (had) {
      const old = new Uint8Array(had.cert);
      if (toHex(old) === toHex(bytes)) return { ok: true, kept: false };
      const heldCert = decodeSeatingCertificate(old), rank = new Map(check.drawn.map((k, i) => [toHex(k), i]));
      // THE SEATING MOST OF THE DRAWN SEATS HOLD REPLACES AN ORDERED ONE HELD HERE (kanban #2245, wf1489 a45 refute 5 of #1812 and #1707): the two
      // seatings of an honest move - forward in #738's order (#1812) or a withholder left out for the next reserve (#1509, #1707) - carry the same
      // members' signatures, so their certificates alone never say which one the honest seats moved to: a seat that held none (not drawn, or drawn and
      // down at the close) kept whichever came first, and one member that posted the seating left behind split the network's committee for good. The
      // drawn seats' own certificates say it (tick's confirm read): `supersede` is set only when more than half of them hold this seating, and it then
      // replaces the held one - no equivocation, since an ordered pair proves none. A pair that is not ordered still is (below).
      // ONLY TOWARD THE SEATING THE TWO CERTIFICATES THEMSELVES NAME (kanban #5860, RULED 2026-12-19 c16990 point 3): what the drawn seats hold is a view,
      // and a view may not decide - two seats holding the same two certificates always name the same one. So `supersede` moves a seat only forward in
      // the order (seatingLater: the later stands, c16990 point 1) or to #1509's replacement (replaces); never back to the earlier seating of an ordered pair
      // (from protocol 22 on `weigh` decides, below)
      const late = heldPastClose(check.contract) && listOf(v.seating) !== listOf(heldCert);
      if (late && !(v.seating.seen && heldCert.seen)) {
        if (!lifts) askForEntry(rid, role, bytes, v.seating.seated, index, check.contract, from);
        else {
          replaceCert(rid, role, bytes, v.seating.seated.map(seatedHexOf), check.contract);
          log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: the round was entered under another seating than the one held: that one takes its place (kanban #5211)`);
          writeIn(rid, role, v.seating.seated, check.contract, { replaced: true });
          return { ok: true, kept: true, replaced: true };
        }
      }
      if (supersede && !late && certs.get(key) !== null && !v.seating.seen) {
        const xs = decodeSeated(old), ys = v.seating.seated.map(seatedHexOf);
        if (seatingLater(rank, v.seating, heldCert) || (leftOutPair(check.drawn, xs, ys) && replaces(ys, xs, check.drawn.map(toHex)))) {
          replaceCert(rid, role, bytes, ys, check.contract);
          log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: the seating most drawn seats hold replaces the one held here (kanban #2245)`);
          writeIn(rid, role, v.seating.seated, check.contract, { replaced: true });
          return { ok: true, kept: true, replaced: true };
        }
      }
      // A SEATING THIS NODE LEFT FOR A WITHHOLDER (kanban #1707, wf1489 r5 census-2): the honest members' signatures over the first seating were handed
      // out before they re-signed without the withholder (#1509), so the withholder can sign that seating late and complete it with them. With a
      // certificate held, a second one that seats a member this node named a withholder is refused and not counted as equivocation.
      // ONLY THEN (kanban #2168, #2234, #2305, a44-refute-50): with no certificate held, any valid one is kept, the withholder's late first seating too -
      // that is only the withholder signing at last, and the round stands. Refusing it by name left the members that re-signed (and, timed by the
      // withholder, the reserve that kept it instead of joining) with no certificate at all, the #1509 effect again, and cut an honest seat out of a
      // round a merely slow member completed.
      // A HELD SEATING THE CHAIN'S DRAW NO LONGER DRAWS (kanban #4237, audit #4138): a reorg past the beacon's depth (testnet4 reorganises 11-14 deep,
      // #727/#4147) draws the round again on another block. The certificate kept on the old draw seated nodes the new draw did not pick, and every
      // certificate of the new draw was refused against it ("the first seating does not stand") for good, a restart too. A held seating with a member
      // outside the current draw is no seating of this round any more: the current draw's certificate takes its place (the old row is overwritten
      // in seat_certs, as a #2245 replacement), while no round it seats took entries - money on the table keeps its committee (#2083).
      if (!late && certs.get(key) !== null) {
        const drawnHex = new Set(check.drawn.map(toHex)), heldSeated = decodeSeated(old);
        if (heldSeated.some((k) => !drawnHex.has(k)) && !seatsEntries(rid, role, check.contract)) {
          const ys = v.seating.seated.map(seatedHexOf);
          replaceCert(rid, role, bytes, ys, check.contract, { unconfirm: true, rows: () => db.prepare('DELETE FROM seat_copies WHERE round_id = ? AND role = ?').run(rid, role) });
          readAgain(rid, role, index);   // as a first keep
          log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: the seating held seats ${heldSeated.filter((k) => !drawnHex.has(k)).map((k) => k.slice(0, 8)).join(', ')}, which the current draw did not draw (a reorg past its beacon): the current draw's certificate replaces it (kanban #4237)`);
          writeIn(rid, role, v.seating.seated, check.contract, { replaced: true });
          return { ok: true, kept: true, replaced: true };
        }
      }
      if (v.seating.seen && heldCert.seen) return weigh(rid, role, { bytes, cert: v.seating, old, heldCert, check, rank, index, supersede, from });
      // BELOW PROTOCOL 22, where no signature binds a step, from here on
      const named = v.seating.seated.map(toHex).find((k) => db.prepare('SELECT 1 FROM seat_withheld WHERE round_id = ? AND role = ? AND node = ?').get(rid, role, k));
      if (named) return { ok: false, superseded: true, why: `that seating seats ${named.slice(0, 8)}, which withheld its seating signature here (kanban #1509): this node left it, and the certificate held stands` };
      const e = seatingEquivocation(old, bytes, check, presentedOf(rid, role));
      if (!e.ok) return { ok: false, why: e.why };
      // A SEATING THAT LEFT OUT A WITHHOLDING MEMBER IS NO EQUIVOCATION WITH THE ONE IT REPLACED (kanban #1681, #1741, wf1489 v1 refute-17): the honest seats
      // signed S, a member of it never signed (#1509), and they moved to S' - S less that member, the next reserves in. The withholder can still sign S at any
      // time and build its certificate from the honest signatures over S it read; that made every honest member of both an equivocator and voided the round.
      // Of two such certificates the replacement stands at every seat: kept when it comes second, and taking the place of the other when that came first,
      // while the round has no entries. One certificate per round and role still seats it; a pair of any other shape is equivocation as before.
      if (certs.get(key) !== null) {
        const heldSeated = decodeSeated(old), newSeated = v.seating.seated.map(seatedHexOf), drawnHex = check.drawn.map(toHex);
        if (replaces(heldSeated, newSeated, drawnHex)) return { ok: false, superseded: true, why: 'a certificate that replaced this seating (a member of it withheld its signature) seats that round here' };
        if (replaces(newSeated, heldSeated, drawnHex)) {
          // A REPLACEMENT AFTER ENTRIES CAME (kanban #2083, wf1489 v1 refute-17-s3): the held seating stands, the newcomer is refused as superseded - and no
          // equivocation is kept. The pair is replace-shaped because the honest members signed both (the #1509 move): no proof of anything against them, and
          // a withholder plus a reserve that hid its signature over S' (handing out S first, S' after the entries) voided every round they were drawn into.
          // Entries on any round the held seating seats count, a later round of its table too (#1020: the money on the table keeps its committee).
          if (late) return { ok: false, superseded: true, why: NOT_ENTERED };
          if (seatsEntries(rid, role, check.contract)) {
            refusedLate.add(lateKey);
            if (refusedLate.size > 20000) refusedLate.delete(refusedLate.values().next().value);
            log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: a certificate that would replace the one held came after entries - the one held stands`);
            return { ok: false, superseded: true, why: 'the seating held seats rounds that took entries: a replacement does not move them' };
          }
          replaceCert(rid, role, bytes, newSeated, check.contract);
          writeIn(rid, role, v.seating.seated, check.contract, { replaced: true });
          log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: the certificate of ${newSeated.length} replaced the one held - it leaves out ${heldSeated.filter((k) => !newSeated.includes(k)).map((k) => k.slice(0, 8)).join(', ')}`);
          return { ok: true, kept: true, replaced: true };
        }
      }
      // A SEATING ITS SIGNERS LEFT IS NO EQUIVOCATION - asked after the #1509 replacement above, which comes before the held seating in #738's
      // order and still takes its place (kanban #1681) (kanban #1812, wf1489 r6 census-1): honest seats re-sign only forward in #738's order
      // (seatingBefore), so a certificate for a seating that comes before the one held is made of signatures they gave up - one member that
      // read them (GET /seating-batch), drove the others on and then signed the old seating as well would otherwise void the round and name
      // the honest seats as equivocators. It is refused as superseded; only seatings that are not ordered prove equivocation.
      if (seatingLater(rank, heldCert, v.seating)) {
        log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: a certificate for a seating before the one held refused (superseded)`);
        return { ok: false, superseded: true, why: 'superseded: that seating comes before the one certified here' };
      }
      // AND ONE AFTER IT IS NO EQUIVOCATION EITHER (kanban #2091): the pair is ordered whichever came first - the seat that held the earlier
      // seating recorded equivocation (the round took no entries there) while the seat that held the later one refused the earlier as superseded.
      // The held seating stands; the later one replaces it once most drawn seats are seen holding it (the confirm read, keepCert `supersede`, #2245)
      // THE LATER OF AN ORDERED PAIR STANDS, FROM THE TWO CERTIFICATES ALONE (kanban #5860, RULED 2026-12-19 c16990 points 1 and 3): the members moved from
      // the earlier seating on to the later one, and that is where the committee went. It took the held one's place only once a confirm read saw most of
      // the drawn seats hold it - a view: a seat that read too few of them kept the earlier one, and two seats holding the same pair named different ones
      // (the 12-19 replay with a muted seat). Now it replaces the held one at once, at every seat in either arrival order; money already on the table keeps
      // its committee as before (#2083)
      if (seatingLater(rank, v.seating, heldCert)) {
        if (late) return { ok: false, superseded: true, why: NOT_ENTERED };
        if (seatsEntries(rid, role, check.contract)) {
          refusedLate.add(lateKey);
          if (refusedLate.size > 20000) refusedLate.delete(refusedLate.values().next().value);
          log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: a later seating's certificate came after entries - the one held stands (kanban #2083)`);
          return { ok: false, superseded: true, why: 'the seating held seats rounds that took entries: a replacement does not move them' };
        }
        const ys = v.seating.seated.map(seatedHexOf);
        replaceCert(rid, role, bytes, ys, check.contract);
        log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: the certificate of a later seating replaces the one held - the later stands (kanban #5860)`);
        writeIn(rid, role, v.seating.seated, check.contract, { replaced: true });
        return { ok: true, kept: true, replaced: true };
      }
      // 2.0 (kanban #1489 port of #1681): a pair the block above did not settle - the replacement came second while the round already
      // holds entries - keeps #1707's rule: the certificate held stands, the other is refused, no equivocation.
      // TWO SEATINGS AN HONEST #1509 MOVE MAKES (kanban #1707): one leaves members of the other out and takes in only nodes that rank below every member of
      // it (the next reserves). The honest seats sign exactly that pair when they leave a withholder, which can still sign the first seating late and complete
      // it with the signatures it read - so the pair is no proof against anyone. The certificate held stands and the other is refused; the round goes on.
      if (leftOutPair(check.drawn, decodeSeated(old), v.seating.seated.map(toHex))) return { ok: false, why: 'that seating differs from the one held only by members left out for withholding and the reserves after them (kanban #1509): the seating held stands' };
      // ONE CERTIFICATE STANDS (kanban #4891 rule 4, RULED 2026-12-14): two seatings of one round and role that each gathered every signature - the
      // certificate with the lower list hash is THE seating at every seat (and on the page), the other is ignored, no round is served under it. The pair
      // is still kept as the proof it is (GET /seating-equivocation, the signers named as before) - it no longer voids the round.
      { const oldId = toHex(seatingIdOfCert(old)), newId = toHex(seatingIdOfCert(bytes));
        const winNew = seatingIdBelow(newId, oldId) && !late && !seatsEntries(rid, role, check.contract), ys = winNew ? v.seating.seated.map(seatedHexOf) : decodeSeated(old);
        replaceCert(rid, role, bytes, ys, check.contract, { write: winNew, rows: () => {
          db.prepare('INSERT OR IGNORE INTO seat_equivocations (round_id, role, a, b) VALUES (?, ?, ?, ?)').run(rid, role, old, bytes);
          db.prepare('INSERT OR IGNORE INTO seat_lower_stands (round_id, role) VALUES (?, ?)').run(rid, role);
        } });
        if (winNew) writeIn(rid, role, v.seating.seated, check.contract, { replaced: true });
        log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: two certificates - ${e.unnamed ? 'a fault that names nobody' : `equivocation by ${e.signers.map((k) => toHex(k).slice(0, 8)).join(', ')}`}; the lower list hash ${(winNew ? newId : oldId).slice(0, 16)} stands, the other is ignored (kanban #4891)`);
        return { ok: true, equivocation: true, signers: e.signers.map(toHex), unnamed: e.unnamed, stands: winNew ? newId : oldId };
      }
    }
    // the certificate and its reseat row in one transaction (kanban #4963)
    // and entry close read right before it (kanban #5201): the seven signature checks above take milliseconds, and a call begun before close ends after it
    const at = reseatAt(rid, check.contract);
    const lapsed = transact(db, () => {
      if (!mayTake(rid, role, v.seating.seated, check.contract)) return true;
      db.prepare('INSERT OR IGNORE INTO seat_certs (round_id, role, cert, confirmed) VALUES (?, ?, ?, 0)').run(rid, role, bytes);
      if (at) writeReseat(rid, role, at);
      return false;
    });
    if (lapsed) {
      askForEntry(rid, role, bytes, v.seating.seated, index, check.contract, from);
      return { ok: false, late: true, why: NOT_ENTERED };
    }
    if (!certs.has(key) || certs.get(key) !== null) certs.set(key, v.seating.seated.map(seatedHexOf));
    checkedJustificationDraw.delete(key);
    keepPeers(rid, role, v.seating.seated);
    // read against the drawn seats until most of them are seen holding it, whenever and however it came (kanban #2360, #2363)
    if (certs.get(key) !== null) listPending(rid, role, index);
    if (at) listReseat(at.anchorHex, role, at.index, rid, v.seating.seated.map(seatedHexOf));
    // the seats a v2 round counts are these (2026.0.2): the server writes them into the stored contract
    writeIn(rid, role, v.seating.seated, check.contract);
    return { ok: true, kept: true };
  };

  // THE SEATED NODES' ADDRESSES, KEPT WITH THE ROUND (kanban #735, measured 2026-10-27: seat 1, restarted inside round 2927d830's
  // objection window, read no chain view for the round for ~15 min and so gathered no FINAL from its peers - it held the certificate
  // naming them, but a key is not an address). The certificate stood against this node's draw, so the census it was drawn from is
  // readable now: each seated node's endpoint off its advert there is written to the store (round.keepRoundPeers), and every
  // "where are the round's signer nodes" lookup reads it when the roster cannot answer. A node advertising no endpoint is not written.
  const keepPeers = (rid, role, seated) => {
    try {
      const row = round.get(rid);
      const posted = row ? null : contractOf(rid);
      const c = roster.committeeFor(rid, role, posted ? { posted } : {});
      if (!c.ok) return;
      const entries = new Map();
      for (const e of [...(c.drawn || []), ...(c.committee || [])]) if (e && e.pubkey) entries.set(toHex(e.pubkey), e);
      // a node the census left out as absent and seated by being present (kanban #727) is in the census's entries, not the draw
      if (row) { try { const census = roster.censusFor(rid); if (census.ok) for (const e of census.entries || []) if (e && e.pubkey && !entries.has(toHex(e.pubkey))) entries.set(toHex(e.pubkey), e); } catch { /* the draw's entries */ } }
      const peers = [];
      for (const k of seated) {
        const e = entries.get(toHex(k));
        if (e && e.advert && e.advert.endpoint) peers.push({ node: toHex(k), endpoint: String(e.advert.endpoint) });
      }
      const n = round.keepRoundPeers(rid, role, peers);
      if (n < seated.length) log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: ${n} of ${seated.length} seated nodes' addresses kept with the round (the rest advertise none)`);
    } catch (e) { log(`[seating] ${toHex(rid).slice(0, 16)} ${role}: the seated nodes' addresses were not kept: ${e.message}`); }
  };

  // ROUNDS BY START TIME, read once each (the seats hold thousands)
  const starts = new Map();      // rid hex -> { rid, start: bigint, close: bigint }
  const unwritten = new Map();   // anchor hex -> { rid, askedMs }: tables whose round 0 this seat does not hold (or holds uncertified)
  const heldChecked = new Set(); // anchor hex: a held round 0 already looked at for its certificates
  const tables = new Map();      // anchor hex -> { rid, start, askedMs }: the table's latest round held (kanban #1020)
  /**
   * A ROUND OF ONE SEATED AGAIN (kanban #4900 Q1, RULED 2026-12-14; measured 12-14 on the Orange Pill Run day round d1d716af: its first seating split
   * 7/6/5 at 00:00Z, before #4891 was live, no certificate stood, and the day round - a table of one round, entries all day - had no later round and no
   * check-in to seat it, so the lobby listed it unjoinable all day). While a round that is no table's (tableAnchorOf null), or a table's last round
   * (#5182 c15295 rule 1: "exactly as to a day round"), has started with no seating standing for a role, no entry is taken in it and the attempt fits
   * before its entry close (attemptsLeft, #5182 c15295 rule 2), its seats run the normal first seating again every REATTEMPT_MS from its start: attempt n
   * from start + n x REATTEMPT_MS, its PRESENTs in the first PRESENT_WINDOW_MS, then the signatures, the 75 s grace and #4891's convergence until attempt
   * n + 1 or entry close. -> the attempt now (0: none - the round's own first seating, or a seating stands)
   */
  const entriesTaken = (rid) => { try { const p = typeof round.playersOf === 'function' ? round.playersOf(rid) : null; return !!(p && Number(p.joined) > 0); } catch { return false; } };
  /** Does no seating stand for the round in some role, the round being one that is seated again? A round of no table: no certificate of its own. A table's
   * last round held, if it is one the table is seated by (its round 0, a check-in): no seating of its table seats it (kanban #5182). Any other: false. */
  const unseatedLast = (t) => {
    let a = null; try { a = tableAnchorOf(t.contract); } catch { a = null; }
    if (!a) return !allCerts(t.rid);
    const anchorHex = toHex(a.anchorId), later = tables.get(anchorHex);
    if (!(t.checkIn || t.tableFirst) || (later && later.start > t.start)) return false;
    return SEATING_ROLES.some((role) => !tableSeatingAt(anchorHex, role, t.checkIn ? t.checkIn.index : 0));
  };
  /** Is an attempt of a round (its start, its contract `c`) running at `now`, or still to come (kanban #5182 c15295)? Attempt n starts at start + n x
   * REATTEMPT_MS only if it ends, and leaves the start lead for an entry, before entry close: start + n x REATTEMPT_MS + SEATING_ATTEMPT_MS + SEATING_LEAD_MS
   * <= entry close. It runs until the next one and never past entry close: a certificate that would stand only after entry close is not sought. */
  const attemptsLeft = (start, c, now) => {
    const close = BigInt(c.entryCloseMs), n = now > start + REATTEMPT_MS ? (now - start) / REATTEMPT_MS : 1n;
    return now < close && start + n * REATTEMPT_MS + SEATING_ATTEMPT_MS + SEATING_LEAD_MS <= close;
  };
  const attemptOf = (t, now = BigInt(Math.floor(nowMs()))) => {
    if (!t || !t.contract || now <= t.start) return 0;
    const n = Number((now - t.start) / REATTEMPT_MS);
    if (n < 1 || !attemptsLeft(t.start, t.contract, now)) return 0;
    if (!unseatedLast(t)) return 0;
    if (entriesTaken(t.rid)) return 0;
    return n;
  };
  /** Attempt `n` begins (kanban #4900 Q1): what this seat holds of the round's earlier seating of each role without a certificate is set aside - its own
   * PRESENT and signature, the PRESENTs and signatures it took, its moves - so none of it counts; the attempt closes PRESENT_WINDOW_MS from its start. */
  // KEPT IN THE STORE (kanban #5099): the attempt lived only on the in-memory starts entry, so a seat restarted inside attempt n began it again at its
  // first tick and set aside what it held of the attempt in progress - its own PRESENT and signature, the PRESENTs and signatures it took. The set-aside
  // and the attempt's row are one transaction (kanban #4932): a crash between the deletes left signatures without their seatings.
  const setAttempt = (t, n) => { const from = t.start + BigInt(n) * REATTEMPT_MS; t.attempt = n; t.close = from + PRESENT_WINDOW_MS; t.attemptEnd = from + REATTEMPT_MS; };
  const attemptHeld = (rid) => { const r = db.prepare('SELECT attempt FROM seat_attempts WHERE round_id = ?').get(rid); return r ? Number(r.attempt) : 0; };
  const beginAttempt = (t, ridHex, n) => {
    const roles = SEATING_ROLES.filter((role) => !hasCert(t.rid, role));
    transact(db, () => {
      for (const role of roles) for (const tb of PER_SEATING_TABLES) db.prepare(`DELETE FROM ${tb} WHERE round_id = ? AND role = ?`).run(t.rid, role);
      db.prepare('INSERT OR REPLACE INTO seat_attempts (round_id, attempt) VALUES (?, ?)').run(t.rid, n);
    });
    for (const role of roles) { certs.delete(`${ridHex}:${role}`); pending.delete(`${ridHex}:${role}`); signedAt.delete(`${ridHex}:${role}`); checkedJustificationDraw.delete(`${ridHex}:${role}`); }
    setAttempt(t, n);
    log(`[seating] ${ridHex.slice(0, 16)}: no certificate and no entry since its start - seating attempt ${n} (${roles.join(', ')}), its PRESENTs until ${new Date(Number(t.close)).toISOString()} (kanban #4900)`);
  };
  /** The close a seating's rules read: an attempt's own (kanban #4900), else the contract's. */
  const closeOf = (w) => (w.t.attempt ? Number(w.t.close) : Number(seatingCloseMs(w.t.contract)));
  /** Until when a seating may still move (#4891 before the start): an attempt's end (kanban #4900). */
  const movesUntil = (w) => (w.t.attempt ? w.t.attemptEnd : w.t.start);
  // PAGE BY PAGE (kanban #3904, a copy of seat 2 (the seat host)'s store on the test machine): the first tick read every row of the rounds table in one
  // .all() - 869,467 contracts, 858 MB of BLOBs, each its own malloc'd buffer, all alive together - so glibc's heap reached ~1.3 GB in the
  // first minutes of every start and kept it for good (a seat at ~2.4 GB resident within 20 min), larger with every round stored.
  // INDEX_PAGE rows a statement now; the rows and their order are the same.
  // AND THE LOOP LET GO BETWEEN PAGES (kanban #4784, measured 2026-12-14 on seat 1 (the seat host)'s restart: the first tick read ~900,000 rows in one
  // turn, 20 s of a cold store's disk on the seat's thread while /identity and every peer's ask waited): one page a turn, the tick awaits them all
  // kanban #5527: a round whose start is more than the longest late window past (TABLE_LATE_MS, LONG_STARTED_MS) and whose entry close has
  // passed (no attempt is left, attemptsLeft) is skipped below in every branch - it is now skipped by its start and close bytes alone, without
  // its contract read or decoded (each start decoded every stored contract here)
  const LATE_MOST = TABLE_LATE_MS > LONG_STARTED_MS ? TABLE_LATE_MS : LONG_STARTED_MS;
  const indexPage = roundsFollower(db, { name: 'seating-index', columns: `round_id, ${TIMES_COLUMN}`, onRows: (rows) => {
    for (const r of rows) {
      const t = timesOf(r.times_5527), nowAt = BigInt(nowMs());
      if (t && t.startTimeMs + LATE_MOST < nowAt && t.entryCloseMs <= nowAt) continue;
      let c; try { c = decodeRoundContract(contractAtRow(db, r.n)); } catch { continue; }
      if (typeof c.startTimeMs !== 'bigint') continue;
      // A TABLE IS SEATED ONCE, BY ITS FIRST ROUND (pick (c), known-game.js tableAnchorOf): its later rounds exchange no
      // PRESENT and sign no seating - the roster seats them with the first round's certificate
      const anchor = tableAnchorOf(c);
      // long started: nothing left to seat, never held (at a start that was every round in the store, 53,658
      // contracts on seat 1, of which 5,950 had not started 10 min ago) - but a table's first round is read all day while no certificate
      // of it stands (kanban #803, below)
      if (c.startTimeMs + (anchor && anchor.first ? TABLE_LATE_MS : LONG_STARTED_MS) < BigInt(nowMs()) && !((!anchor || !anchor.first) && attemptsLeft(c.startTimeMs, c, BigInt(nowMs())))) continue;
      if (anchor && !anchor.first) {
        const known = tables.get(toHex(anchor.anchorId));
        // first asked a minute from now; `from`: the table's earliest round held, so a table of a later day is not asked
        if (!known || known.start < c.startTimeMs) tables.set(toHex(anchor.anchorId), { rid: new Uint8Array(r.round_id), start: c.startTimeMs, from: known ? known.from : c.startTimeMs, askedMs: known ? known.askedMs : nowMs() - TABLE_RESEAT_ASK_MS + 60000 });
        else if (c.startTimeMs < known.from) known.from = c.startTimeMs;
        if (checkInOf(c, anchor)) starts.set(toHex(new Uint8Array(r.round_id)), { rid: new Uint8Array(r.round_id), start: c.startTimeMs, close: seatingCloseMs(c, windowOf(c)), contract: c,
          tableFirst: false, checkIn: { anchorHex: toHex(anchor.anchorId), index: c.roundIndex }, askedMs: -Infinity });
      }
      if (anchor && anchor.first && c.startTimeMs + LONG_STARTED_MS < BigInt(nowMs()) && allCerts(new Uint8Array(r.round_id))) continue;
      if (anchor && !anchor.first) {
        // A TABLE WHOSE FIRST ROUND THIS SEAT NEVER WROTE (kanban #604): its certificate is asked of the table's seats
        const a = toHex(anchor.anchorId);
        if (!unwritten.has(a)) {
          const held = round.get(anchor.anchorId);
          if (!held) unwritten.set(a, { rid: anchor.anchorId, askedMs: -Infinity, sinceMs: nowMs() });
          // A TABLE WHOSE FIRST ROUND THIS SEAT HOLDS BUT WAS DOWN AT ITS SEATING (measured 2026-10-29 10:5xZ: test host seat 5 held round 0
          // of RPS table 9ea77b85 and no certificate of it; round 0 had started hours before the restart, so it was never asked, and all day
          // the seat named the drawn 7 against the seated 5 - a client checking the seats refused the table): asked as above once its
          // seating has closed, and for 3 h from then
          else if (!heldChecked.has(a)) {
            heldChecked.add(a);
            if (SEATING_ROLES.some((role) => !hasCert(anchor.anchorId, role))) {
              let closeMs = 0; try { const c0 = decodeRoundContract(new Uint8Array(held.contract)); closeMs = Number(seatingCloseMs(c0, windowOf(c0))); } catch { /* asked now */ }
              unwritten.set(a, { rid: anchor.anchorId, askedMs: -Infinity, sinceMs: Math.max(nowMs(), closeMs), held: true, closeMs });
            }
          }
        }
        continue;
      }
      starts.set(toHex(new Uint8Array(r.round_id)), { rid: new Uint8Array(r.round_id), start: c.startTimeMs, close: seatingCloseMs(c, windowOf(c)), contract: c,
        tableFirst: !!(anchor && anchor.first), askedMs: -Infinity });
    }
  } });
  const index = async () => { while (indexPage()) await new Promise((r) => setImmediate(r)); };

  // A NODE THAT RUNS NO SEATING IS NOT ASKED EVERY TICK (kanban #791, measured 2026-10-30 01:1xZ on second-host seat 3: 1,150 GET /seating and
  // /seating-sig a minute to each of two installed nodes drawn into its rounds, every answer 404 "no such door" - they run without
  // ARENA_SEATING, have no batch door, and so were asked the old way for every round and role on every 2 s tick): a node whose
  // seating door says it has none rests NO_SEATING_REST_MS - no PRESENT handed to it, no batch, no single read - then is asked again
  //
  // AND A NODE THAT DOES NOT ANSWER AT ALL (kanban #791, measured 2026-10-30 01:2xZ on the test host seats: seating ticks of 85-141 s, "5 of
  // 18 node(s) answered no batch" - five drawn nodes whose quick tunnels are gone, each request waiting out its 5 s timeout, and every
  // PRESENT posted to them one after another): a timeout, a refusal or a name that no longer resolves rests the node
  // UNREACHABLE_REST_MS, doubled on each failure after, up to NO_SEATING_REST_MS; its first answer ends it
  const resting = new Map();             // base -> until (ms)
  const failing = new Map();             // base -> requests that failed in a row
  const rests = (base) => { const u = resting.get(base); if (u === undefined) return false; if (nowMs() < u) return true; resting.delete(base); return false; };
  const failingSince = new Map();        // base -> when its failures in a row began (kanban #984: said at GET /node-facts)
  const unreachable = (base) => { const n = (failing.get(base) || 0) + 1; failing.set(base, n); if (n === 1) failingSince.set(base, nowMs());
    resting.set(base, nowMs() + Math.min(UNREACHABLE_REST_MS * 2 ** Math.min(n - 1, 10), NO_SEATING_REST_MS)); };
  const reached = (base) => { if (failing.delete(base)) { resting.delete(base); failingSince.delete(base); } };
  // a tunnel whose node behind it is gone answers for it: 502-504, or Cloudflare's 530
  const gone = (r) => (r.status >= 502 && r.status <= 504) || r.status === 530;
  const noDoor = async (base, path, r) => {
    if (r.status !== 404 || !/^\/(present|seating)/.test(path)) return;
    // kanban #2651: a 404's body is a few words; read at most 4 KiB of it (a stand-in with no body at all offers its text())
    try { if ((await (r.body === undefined ? r.text() : textUpTo(r, 4096))).trim() === 'no such door' && !path.startsWith('/seating-batch') && !path.startsWith('/presents')) resting.set(base, nowMs() + NO_SEATING_REST_MS); } catch { /* not read: asked again */ }
  };
  // the answer's status (0: none, the node rests); post() says only whether it was ok
  const postStatus = async (base, path, body) => {
    let r;
    try { r = await fetcher(`${base}${path}`, { method: 'POST', body, signal: AbortSignal.timeout(5000) }); } catch { unreachable(base); return 0; }
    if (gone(r)) { unreachable(base); return 0; }
    reached(base);
    try { if (!r.ok) await noDoor(base, path, r); } catch { /* the answer's body is not needed */ }
    return r.status;
  };
  const post = async (base, path, body) => { const s = await postStatus(base, path, body); return s >= 200 && s < 300; };
  const getJson = async (base, path) => {
    let r;
    try { r = await fetcher(`${base}${path}`, { signal: AbortSignal.timeout(5000) }); } catch { unreachable(base); return null; }
    if (gone(r)) { unreachable(base); return null; }
    reached(base);
    // kanban #2651 (a bypass of #2637): server.js builds this agent without a `fetcher`, so the default is the process fetch (main.js:
    // routed, no size cap). A drawn seat's /seating-batch, /present, /seating, /seating-sig answer is read to at most PEER_ANSWER_BYTES
    // (8 MiB, as every other peer read) and then dropped - one seat streaming tens of MB no longer gets buffered and parsed whole
    try { if (r.ok) return await jsonUpTo(r, PEER_ANSWER_BYTES); await noDoor(base, path, r); } catch { /* an answer that is not JSON says nothing */ }
    return null;
  };

  // ---- the doors ----
  // PRESENT BYTES WHOSE SIGNATURE FAILED are remembered and never checked again (kanban #1565, #1489 r3 census-2): a refused PRESENT was
  // not kept, so the same junk naming a drawn node was verified again at every tick. Bounded: the oldest is forgotten first
  const badPresents = new Set();
  const BAD_PRESENTS_KEPT = 8192;
  // AT MOST THIS MANY PRESENTs THAT DO NOT VERIFY in one POST /presents body (kanban #2699) or in one drawn seat's answers of one tick (kanban #4018):
  // past it, the rest is not read. An honest seat sends only PRESENTs signed by their nodes, so its answers never come near it
  const BAD_VERIFIES_PER_BATCH = 8;
  function takePresent(bytes, { afterClose = false, once = null, under = null } = {}) {
    // A PRESENT IS PRESENT_BYTES, AND A REFUSED ONE IS REMEMBERED BY ITS DIGEST (kanban #3050, audit census r4-1-1): measured, 48 junk 1 MiB
    // POST /present bodies left 97 MiB held - each refused body's whole hex went into badPresents (8192 kept). Any other length is refused
    // here, before anything is read or kept, whatever brought it (POST /present, a peer's /seating-batch answer).
    if (!(bytes instanceof Uint8Array) || bytes.length !== PRESENT_BYTES) return { ok: false, why: `a PRESENT is ${PRESENT_BYTES} bytes` };
    // ONE HELD ALREADY, byte for byte, is not checked again (every batch answer repeats a round's PRESENTs,
    // and verifying each at each tick was thousands of signature checks per tick at grid density)
    try {
      const d = decodePresent(bytes);
      // A PRESENT TAKEN FROM A PEER'S ANSWER NAMES THE ROUND AND ROLE IT WAS LISTED UNDER (kanban #3951, audit census a9-2-1): the tick reads an answer
      // once per round and role it asked about, each with its own `once` set, and took every PRESENT of that round's entry whatever round and role its
      // bytes named. One drawn seat that listed, under every round, junk PRESENTs for every open (round, role) of a drawn node not held yet - fresh bytes
      // each - had each of them verified once per work item: 4 x R^2 BIP-340 checks per tick (576 at 12 rounds) instead of one each. An honest seat lists
      // under a round only that round's PRESENTs (batchOf, presentsOf), so any other is refused here, before the signature is checked
      if (under && (toHex(d.roundId) !== under.ridHex || d.role !== under.role)) return { ok: false, why: 'that PRESENT names another round or role than the one it was listed under' };
      const had = db.prepare('SELECT bytes FROM seat_presents WHERE round_id = ? AND role = ? AND node = ?').get(d.roundId, d.role, toHex(d.nodePubkey));
      if (had && Buffer.compare(Buffer.from(had.bytes), Buffer.from(bytes)) === 0) return { ok: true, held: true };
      // AND A NODE WHOSE PRESENT IS HELD ALREADY in other bytes is not checked either (kanban #1565): the first valid one stands
      // (INSERT OR IGNORE below), so a second could change nothing - only cost a signature check
      if (had) return { ok: true, held: true };
      // ONE PRESENT PER (round, role, node) IN ONE ANSWER OR ONE POST /presents BODY (kanban #1565): a seat's answer or a stranger's body
      // carried thousands of PRESENTs naming one drawn key with junk signatures, each a BIP-340 check; now one each at most
      if (once) { const k = `${toHex(d.roundId)}|${d.role}|${toHex(d.nodePubkey)}`; if (once.has(k)) return { ok: false, why: 'one PRESENT per node and role in one batch' }; once.add(k); }
      if (badPresents.has(toHex(sha256(bytes)))) return { ok: false, why: 'that PRESENT\'s signature was refused already' };
      // A ROUND WHOSE SEATING HAS CLOSED takes no PRESENT, and is refused before the signature is checked (kanban #587, measured
      // 2026-10-23 13:2xZ: seat 7 spent 41 % of a core on verifyPresent while idle - PRESENTs of closed rounds, refused after the
      // check and so never kept, checked again on every tick from every peer that sent them)
      const t = starts.get(toHex(d.roundId));
      if (t && !afterClose && BigInt(nowMs()) >= t.close) return { ok: false, why: 'that round\'s seating has closed' };
      // AND A ROUND OR A NODE THIS SEAT HAS NOTHING FOR is refused before the signature is checked (kanban #1271, audit 4 #1257 outsider-3): an unknown
      // round's PRESENT was verified first, so one POST /presents of random PRESENTs ran a signature check per 132 bytes on the event loop. The same
      // checks run after the verify below; here they only save it
      if (leftNode(toHex(d.nodePubkey))) return { ok: false, why: 'that node\'s owner took it out of the seating (emergency departure, §23A.5a)' };
      const c0 = roster.committeeFor(d.roundId, d.role);
      if (!c0.ok) return { ok: false, why: c0.why };
      if (!c0.drawn.some((e) => toHex(e.pubkey) === toHex(d.nodePubkey)) && !leftOutHex(d.roundId).includes(toHex(d.nodePubkey))) return { ok: false, why: 'that node is not drawn for that round and role' };
    } catch { /* not decodable: verifyPresent says why */ }
    const v = verifyPresent(bytes, { verify });
    if (!v.ok) {
      badPresents.add(toHex(sha256(bytes)));
      if (badPresents.size > BAD_PRESENTS_KEPT) badPresents.delete(badPresents.values().next().value);
      return { ...v, refusedVerify: true };
    }
    const { roundId, role, nodePubkey } = v.present;
    if (leftNode(toHex(nodePubkey))) return { ok: false, why: 'that node\'s owner took it out of the seating (emergency departure, §23A.5a)' };
    const c = roster.committeeFor(roundId, role);
    if (!c.ok) return { ok: false, why: c.why };
    // A NODE THE ROUND'S CENSUS LEFT OUT AS ABSENT may say PRESENT undrawn (kanban #727): listed in the SEEN, it is back next census
    if (!c.drawn.some((e) => toHex(e.pubkey) === toHex(nodePubkey)) && !leftOutHex(roundId).includes(toHex(nodePubkey)))
      return { ok: false, why: 'that node is not drawn for that round and role' };
    const t = starts.get(toHex(roundId));
    if (t && !afterClose && BigInt(nowMs()) >= t.close) return { ok: false, why: 'that round\'s seating has closed' };
    // THE OVERLOADED SEAT, FORCED (kanban #738, a test switch, regtest rounds only - ARENA_TEST_SEATING_HOLD=n): before its seating closes
    // this seat holds at most n PRESENTs per round and role, its own among them, and drops the rest - as the seat of 2026-10-27 that held 5
    // of 9 at the close. After the close it takes them as any seat does (the late path, afterClose), so what it does then is measured.
    if (Number.isInteger(testHoldPresents) && testHoldPresents > 0 && !afterClose && t && t.contract && toHex(t.contract.networkId || new Uint8Array(0)) === toHex(NETWORK_ID_REGTEST)
      && db.prepare('SELECT COUNT(*) AS n FROM seat_presents WHERE round_id = ? AND role = ?').get(roundId, role).n >= testHoldPresents
      && !db.prepare('SELECT 1 FROM seat_presents WHERE round_id = ? AND role = ? AND node = ?').get(roundId, role, toHex(nodePubkey)))
      return { ok: false, why: `test switch: this seat holds ${testHoldPresents} PRESENTs before the close (ARENA_TEST_SEATING_HOLD)` };
    // with when it arrived (kanban #1248): a late one is kept for the record, and presence-book counts it as seen only before the close
    db.prepare('INSERT OR IGNORE INTO seat_presents (round_id, role, node, bytes, received_ms) VALUES (?, ?, ?, ?, ?)').run(roundId, role, toHex(nodePubkey), bytes, Number(nowMs()));
    reachLater(roundId, toHex(nodePubkey), c.drawn.find((e) => toHex(e.pubkey) === toHex(nodePubkey)) || null, t);   // kanban #3932
    return { ok: true };
  }
  // SEEN ONLY WHAT THIS SEAT REACHED (kanban #3932, spec ruling 2026-11-28 point 2): each node whose PRESENT is taken is dialled once at
  // its endpoint (its census entry, the address book's newest announcement first - endpointOf) and asked to sign a nonce; the time it
  // last proved its key is kept. A failed dial is tried again REACH_RETRY_MS later at the earliest; a success in a seating's window
  // serves every seating whose window it falls in. Each seat's own statement, as SEEN always was: no byte or format changes.
  const REACH_RETRY_MS = 30000;
  const reachedAt = new Map(), reachTried = new Map(), reachBusy = new Set();
  // the seating window: from the round's committee time (its draw) to its seating close; a contract without one, the 10 min before the close
  const windowOpenOf = (t) => {
    if (!t || t.close === undefined || t.close === null) return null;
    const ct = t.contract && t.contract.committeeTimeMs !== undefined ? Number(t.contract.committeeTimeMs) : NaN;
    return Number.isFinite(ct) && ct < Number(t.close) ? ct : Number(t.close) - 600000;
  };
  function reachLater(rid, node, entry, t) {
    if (!proveReach || node === me) return;
    const open = windowOpenOf(t), now = Number(nowMs());
    if (open !== null && (reachedAt.get(node) || -Infinity) >= open) return;
    if (reachBusy.has(node) || now - (reachTried.get(node) || -Infinity) < REACH_RETRY_MS) return;
    let e = entry;
    if (!e) { try { const cn = roster.censusFor(rid); e = cn && cn.ok ? [...(cn.entries || []), ...(cn.excluded || [])].find((x) => x && x.pubkey && toHex(x.pubkey) === node && x.advert) || null : null; } catch { e = null; } }
    const at = e ? endpointsOf([e], null, endpointOf)[0] : null;
    if (!at) return;
    reachBusy.add(node); reachTried.set(node, now);
    Promise.resolve().then(() => proveReach(at, node)).then((ok) => { if (ok) reachedAt.set(node, Number(nowMs())); }, () => {})
      .finally(() => { reachBusy.delete(node); if (reachedAt.size > 20000) reachedAt.delete(reachedAt.keys().next().value); if (reachTried.size > 20000) reachTried.delete(reachTried.keys().next().value); });
  }
  /** The nodes of `held` this seat may name in its SEEN of the seating `t` closes: itself, and each it reached within the window. */
  const seenOfHeld = (held, t) => {
    if (!proveReach) return held;
    const open = windowOpenOf(t);
    return held.filter((k) => k === me || (open === null ? reachedAt.has(k) : (reachedAt.get(k) || -Infinity) >= open));
  };
  const presentsOf = (rid) => db.prepare('SELECT role, node, bytes FROM seat_presents WHERE round_id = ?').all(rid)
    .map((r) => ({ role: r.role, node: r.node, present: toHex(new Uint8Array(r.bytes)) }));
  const leftOutHex = (rid) => { try { return (leftOutOf(rid) || []).map((k) => String(k).toLowerCase()); } catch { return []; } };
  /**
   * WHO THE ROUND'S CENSUS LEFT OUT, the most a SEEN may name beside the drawn (kanban #6617): absent or stalled - another seat may call a stalled node
   * absent, both are out of the one root the contract commits to, whatever height a seat read it at or who joined since. Read when a key is asked for
   */
  const outOf = (rid, posted = null) => {
    let out = null;
    const read = () => {
      const set = new Set(leftOutHex(rid));
      try {
        const c = roster.censusFor(rid, null, posted ? { posted } : {});
        if (c && c.ok) for (const x of [...(c.absent || []), ...(c.stalled || [])]) set.add(String(x.node).toLowerCase());
      } catch { /* what leftOutOf named stands */ }
      return set;
    };
    return { has: (k) => (out ??= read()).has(k) };
  };
  const mySignature = (rid, role) => {
    const r = db.prepare('SELECT seated, signature, justification FROM seat_signed WHERE round_id = ? AND role = ?').get(rid, role);
    if (!r) return null;
    const seated = JSON.parse(r.seated);
    // AND, FOR A 22 ROUND, WHO IT HELD A PRESENT OF (kanban #727)
    const id = toHex(seatingId({ roundId: rid, role, seated: seated.map(fromHex) }));
    const seen = db.prepare('SELECT present, left_out, signature FROM seat_seen WHERE round_id = ? AND role = ? AND seating = ? AND node = ?').get(rid, role, id, me);
    return { node: me, seated, signature: toHex(new Uint8Array(r.signature)),
      ...(seen ? { seen: { present: JSON.parse(seen.present), leftOut: JSON.parse(seen.left_out), signature: toHex(new Uint8Array(seen.signature)) } } : {}),
      // A SECOND SIGNATURE (a 22 round, kanban #738) carries why: an older seat reads past it
      ...(r.justification ? { justification: toHex(new Uint8Array(r.justification)) } : {}),
      // AND THE SLASH_PRESIGS OF ITS TEMPLATE-3 BONDS (5A.3B, kanban #972): one each, for this round whichever role asks
      ...presigsField(rid) };
  };
  // ---- THE SLASH_PRESIGS (5A.3B, kanban #972) ----
  const presigRows = (rid, node) => db.prepare('SELECT txid, vout, signature FROM seat_presigs WHERE round_id = ? AND node = ?').all(rid, node);
  const presigsField = (rid) => { const rows = presigRows(rid, me); return rows.length ? { presigs: rows.map((r) => ({ txid: r.txid, vout: Number(r.vout), signature: toHex(new Uint8Array(r.signature)) })) } : {}; };
  const keepPresig = (rid, node, txid, vout, signature) => db.prepare('INSERT OR IGNORE INTO seat_presigs (round_id, node, txid, vout, signature, kept_ms) VALUES (?, ?, ?, ?, ?, ?)').run(rid, node, txid, vout, signature, nowMs());
  /** What the round asks of `node`, [] for nothing; null when this seat cannot say yet. */
  const askedOf = (rid, contract, node) => {
    if (!holdsOf) return [];
    let got; try { got = holdsOf(rid, contract); } catch (e) { log(`[seating] ${toHex(rid).slice(0, 16)}: the round's holds cannot be read: ${e.message}`); return null; }
    return got && got.ok ? (got.plan.get(node) || []).map((b) => ({ ...b, panels: got.panels })) : null;
  };
  /** This node's own, signed once and kept before any door can hand them out. False when this seat cannot say what the round asks: then it signs no seating either. */
  function presignMine(rid, contract) {
    const asked = askedOf(rid, contract, me);
    if (!asked) return false;
    for (const b of asked) {
      if (presigRows(rid, me).some((r) => r.txid === b.txid && Number(r.vout) === b.vout)) continue;
      keepPresig(rid, me, b.txid, b.vout, signSlashPresig(b.digest, sign));
      // THE PANELS THIS NODE SIGNED A HOLD TO (5A.3B): only they rebuild it, and a start does not show them. Kept past the round's prune: this is how a node finds its way out of that hold
      if (b.panels && b.panels.n) db.prepare('INSERT OR IGNORE INTO own_hold_panels (txid, vout, script, panel_a, panel_b) VALUES (?, ?, ?, ?, ?)').run(b.txid, b.vout, toHex(b.hold.script),
        JSON.stringify(b.panels.panelA.map((e) => toHex(e.pubkey))), JSON.stringify(b.panels.panelB.map((e) => toHex(e.pubkey))));
    }
    return true;
  }
  /** The slash_presigs `given` with a signature of `node`, one for each bond this seat's view of the round asks for: { asked, bytes }, null when that is not known here or one is missing. */
  function presigsGiven(rid, contract, node, given) {
    const asked = askedOf(rid, contract, node);
    if (!asked) return null;
    const list = Array.isArray(given) ? given : [];
    const bytes = asked.map((b) => {
      const p = list.find((x) => x && x.txid === b.txid && (typeof x.vout === 'number' || typeof x.vout === 'string') && Number(x.vout) === b.vout);   // (kanban #6484)
      return p && typeof p.signature === 'string' && /^[0-9a-f]{130}$/i.test(p.signature) ? fromHex(p.signature) : null;   // 65 bytes: refused ones are remembered
    });
    if (bytes.includes(null)) { log(`[seating] ${toHex(rid).slice(0, 16)}: ${node.slice(0, 8)}'s signature came without a slash_presig for each of its ${asked.length} template-3 bond(s): not counted`); return null; }
    return { asked, bytes };
  }
  /** A peer's, off the signature it came with: all of them verify or nothing of it is kept, and the signature with it is not counted. */
  function takePresigs(rid, node, { asked, bytes }) {
    if (!asked.every((b, i) => slashPresigVerifies(bytes[i], b.digest, fromHex(node), verify))) {
      log(`[seating] ${toHex(rid).slice(0, 16)}: ${node.slice(0, 8)}'s signature came without a good slash_presig for each of its ${asked.length} template-3 bond(s): not counted`);
      return false;
    }
    asked.forEach((b, i) => keepPresig(rid, node, b.txid, b.vout, bytes[i]));
    return true;
  }
  // SLASH_PRESIGS REFUSED HERE, by round, signer and the peer that handed them (kanban #7440) -> { plan, said }: what this seat asked for and the bytes it was
  // given. That they do not stand proves nothing against the peer: this seat may read the round's bonds or its beacon otherwise. But a seat keeps one
  // slash_presig a bond, so an honest one hands the same bytes each time: those are not checked again, and only others under the same plan count against it
  const refusedPresigs = new Map(), REFUSED_PRESIGS_MOST = 20000;
  const certOf = (rid, role) => {
    const r = db.prepare('SELECT cert FROM seat_certs WHERE round_id = ? AND role = ?').get(rid, role);
    return r ? toHex(new Uint8Array(r.cert)) : null;
  };
  // WHAT A NODE CAN PRESENT TO THIS JUDGE (kanban #744): besides what the certificates carry, every signature kept here with the
  // justification it binds (kanban #746) - each one this node counted, and its own - so a chain that reached this node excuses its
  // signer, and a node's second signature over one seating, binding another hash, names it
  function presentedOf(rid, role) {
    const out = [];
    for (const r of db.prepare('SELECT node, seated, signature, justification FROM seat_sigs WHERE round_id = ? AND role = ? AND seated IS NOT NULL').all(rid, role)) {
      try {
        out.push({ nodePubkey: fromHex(r.node), seated: JSON.parse(r.seated).map(fromHex), signature: new Uint8Array(r.signature),
          justification: r.justification ? decodeJustification(new Uint8Array(r.justification)) : null });
      } catch { /* unread */ }
    }
    // and the steps the certificates held beside the pair carry (kanban #6477)
    const cert = certOf(rid, role), copies = copiesOf(rid, role);
    for (const c of copies.length && cert ? [decodeSeatingCertificate(fromHex(cert)), ...copies] : []) for (const x of c.justifications || [])
      out.push({ nodePubkey: x.nodePubkey, seated: c.seated, signature: c.signatures.find((y) => toHex(y.nodePubkey) === toHex(x.nodePubkey)).signature, justification: x.justification });
    return out;
  }
  // WHO THE PROOF STANDS AGAINST (kanban #738, #744): judged again on the draw - a node that presents a chain of justified departures
  // between the two is excused, and the member each step names is proved against by its signature over that seating and the
  // certificate, unless it presents its own; a proof that names nobody is `unnamed`, a fault record only
  const equivocationOf = (rid) => db.prepare('SELECT role, a, b FROM seat_equivocations WHERE round_id = ?').all(rid).map((r) => {
    const out = { role: r.role, a: toHex(new Uint8Array(r.a)), b: toHex(new Uint8Array(r.b)) };
    try {
      const check = checkFor(rid, r.role);
      const e = check && !check.refused ? seatingEquivocation(new Uint8Array(r.a), new Uint8Array(r.b), check, presentedOf(rid, r.role)) : null;
      if (e && e.ok) Object.assign(out, { signers: e.signers.map(toHex), excused: e.excused.map(toHex), unnamed: e.unnamed,
        signedTwice: e.signedTwice.map((x) => ({ node: toHex(x.node), certificate: x.certificate, seated: x.seated.map(toHex), signature: toHex(x.signature),
          justificationHash: toHex(x.justificationHash) })),
        // ONE SEATING SIGNED TWICE, binding two hashes (kanban #746): named with no excuse
        doubleSigned: e.doubleSigned.map((d) => ({ node: toHex(d.node), seated: d.seated.map(toHex),
          signatures: d.signatures.map((x) => ({ signature: toHex(x.signature), justificationHash: toHex(x.justificationHash) })) })) });
    } catch { /* the pair alone */ }
    return out;
  });

  // ---- the work, every tick ----
  // ONE EXCHANGE PER NODE PER TICK (measured on testnet4 2026-10-11: an RPS grid of 2 tables per 8 s slot kept
  // ~15 rounds in the PRESENT window at once, and each round asked each of the 8 other drawn nodes on its own - for 2 roles,
  // every 2 s - so a tick ran past its rounds' closes: seat 3 signed 349 game seatings and built 35 certificates). Now one
  // POST /presents carries every PRESENT a tick hands a node, and one GET /seating-batch reads, for every round of the tick
  // that node is drawn for, its PRESENTs, its seating signature and the certificates it holds. The PRESENTs, seatings and
  // certificates are the same signed messages as before; a node without the batch doors is asked the old way.
  let busy = false;
  // THE TABLES' CERTIFICATES ARE ASKED BESIDE THE TICK, NOT IN IT (kanban #803, measured 2026-10-30 07:5xZ on test host seat 7: a tick of
  // 35,197 ms of which askUnwritten 35,014 and the reads 85 - each table lacking a certificate asked of its drawn seats one after another,
  // up to 5 s each, every minute, before the tick signed a PRESENT. Each table no one certified made the next tick long, a long tick
  // missed the next rounds' close, and that left more tables uncertified). One pass at a time, its own; the tick does not wait for it.
  let asking = null;
  // EVERY CHECK-IN SEATING HELD, AGAINST THIS SEAT'S DRAW OF ITS TABLE (kanban #2564): a table's rounds all draw on the table's first round's seed, census and
  // beacon (known-game tableAnchorOf; measured 2026-11-12: one table's round 0, check-in 264 and check-in 297 drew the same at every seat), so one draw per
  // table and role - computed once, at most RESEAT_DRAWS new ones a pass - checks all its seatings, each verdict kept. Once a minute. (A first version drew
  // every seating each minute: fed2-1 holds 46,728 of them and its loop was held past 20 s.)
  const RESEAT_CHECK_MS = 60000, RESEAT_DRAWS = 8;
  const tableDraws = new Map();       // `${anchor hex}:${role}` -> drawn keys hex, score order
  const reseatVerdicts = new Map();   // `${rid hex}:${role}` -> true (stands) / false (stale)
  const checkReseats = () => {
    if (nowMs() - reseatsCheckedMs < RESEAT_CHECK_MS) return;
    reseatsCheckedMs = nowMs();
    let draws = RESEAT_DRAWS;
    const pass = { tables: 0, drawn: 0, noDraw: 0, checked: 0, stale: 0 };
    for (const [key, list] of reseats) {
      pass.tables++;
      if (!list.length) continue;
      const role = key.slice(key.lastIndexOf(':') + 1);
      let drawn = tableDraws.get(key);
      if (!drawn) {
        if (draws-- <= 0) continue;
        let c = null; try { c = roster.committeeFor(list[list.length - 1].rid, role); } catch { c = null; }
        if (!c || !c.ok || !Array.isArray(c.drawn)) { pass.noDraw++; if (pass.noDraw === 1) pass.why = c ? c.why : 'no answer'; continue; }
        drawn = c.drawn.map((e) => toHex(e.pubkey));
        pass.drawn++;
        tableDraws.set(key, drawn);
        if (tableDraws.size > 2000) tableDraws.delete(tableDraws.keys().next().value);
      }
      let named = 0;
      for (const x of list) {
        const k = `${toHex(x.rid)}:${role}`;
        if (reseatVerdicts.has(k)) continue;
        // AND AT A ROUND THAT IS A CHECK-IN BY TODAY'S RULE (measured 2026-11-12 16:4xZ: the fed2 seats held a correctly drawn seating at round 283 of table
        // a46fcbb3, signed under an older check-in rule; the guardian seats refused it - "that round of its table is no check-in" - and stayed on round 0)
        let isCheckIn = true;
        try { const row = round.get(x.rid); const c = row ? decodeRoundContract(new Uint8Array(row.contract)) : contractOf(x.rid, x.index);
          if (c) isCheckIn = checkInOf(c, tableAnchorOf(c)); } catch { isCheckIn = true; }
        const stands = isCheckIn && seatedInDrawOrder(x.seated, drawn);
        reseatVerdicts.set(k, stands);
        if (reseatVerdicts.size > 200000) reseatVerdicts.delete(reseatVerdicts.keys().next().value);
        pass.checked++;
        if (stands) staleReseats.delete(k); else { staleReseats.add(k); named++; pass.stale++; }
      }
      if (named) log(`[seating] table ${key.slice(0, 16)} ${role}: ${named} check-in seating(s) held are not this seat's draw in score order - not used (kanban #2564)`);
    }
    if (pass.drawn || pass.noDraw || pass.checked) log(`[seating] check-in pass (kanban #2564): ${pass.tables} table role(s), ${pass.drawn} drawn, ${pass.noDraw} not drawable${pass.why ? ` (${pass.why})` : ''}, ${pass.checked} seating(s) checked, ${pass.stale} stale, ${staleReseats.size} stale held`);
  };
  let confirming = null;     // the confirm pass for rounds out of the index (kanban #2360, #2363), beside the tick as askUnwritten
  // A PEER'S ANSWER IS UNTRUSTED (kanban #2512: one drawn node answering its GET /seating-batch with `cert: { game: 'abc' }` - odd-length
  // hex - or `presents: [null]` threw out of the tick before certify(), at every honest seat, every tick: no round it was drawn for was
  // ever seated). Hex is taken only as even-length hex, PRESENTs only from an array of objects, and each peer's answer spoils only itself.
  const hexOf = (s) => (typeof s === 'string' && s.length % 2 === 0 && /^[0-9a-fA-F]*$/.test(s) ? fromHex(s) : null);
  // AND A SIGNATURE IN ITS FORM ONLY (kanban #6484): a node key, a signature and a seating of at most `slots` keys as hex strings, a justification
  // as a string - so nothing a peer's answer holds can throw where it is read later
  const isHex = (x, n) => typeof x === 'string' && x.length === n && /^[0-9a-fA-F]*$/.test(x);
  const wellSigned = (x, slots) => !!x && typeof x === 'object' && isHex(x.node, 64) && isHex(x.signature, 128) && Array.isArray(x.seated) && x.seated.length <= slots
    && x.seated.every((k) => isHex(k, 64)) && (!x.justification || typeof x.justification === 'string');
  const presentsIn = (a, role) => (a && Array.isArray(a.presents) ? a.presents : []).filter((x) => x && typeof x === 'object' && x.role === role).map((x) => hexOf(x.present)).filter(Boolean);
  // A CERTIFICATE KEPT WHOSE WRITE-IN NEVER RAN (kanban #1940): keepCert keeps the certificate, then onSeated writes its seated into the
  // round - two writes, and a seat killed between them (or whose onSeated threw) held a certificate the round's signer nodes did not
  // follow, for good: every copy handed again is "held byte for byte" and never applied. Once per life, at the first tick (the server's
  // onSeated reads what is set up after the agent), every settlement certificate still owed (seat_owed, kanban #5530) of a held round whose signer
  // nodes are not its seated is applied again; onSeated is idempotent (seatDrawFree writes nothing when nothing changes). And a certificate owed
  // its reseat row gets it, first. What cannot be settled now stays owed: a round not held here yet, a write-in that threw or changed nothing.
  // A PAGE A TURN, AND A CERTIFICATE DECODED ONLY FOR A ROUND STILL HELD (kanban #4971)
  let owedSettled = null;
  // true once every page is read, false when the shutdown stopped it; a reseat row that cannot be read or written fails it (kanban #4784:
  // reseatsReady false, the start's walk keeps the round), after the other rows had their turn
  const settleOwed = async () => {
    let failed = null, at = { cert_of: new Uint8Array(0), role: '' };
    for (;;) {
      const rows = round.db.prepare('SELECT cert_of, role FROM seat_owed WHERE (cert_of, role) > (?, ?) ORDER BY cert_of, role LIMIT ?').all(at.cert_of, at.role, INDEX_PAGE), done = [];
      for (const r of rows) {
        at = r;
        const rid = new Uint8Array(r.cert_of);
        if (!hasCert(rid, r.role)) { done.push(r); continue; }   // pruned
        let settled = false;
        try { settled = reseatSettled(rid, r.role); } catch (e) { failed ||= e; }
        if (r.role === 'settlement') try { settled = replayOne(rid) && settled; } catch (e) { settled = false; log(`[seating] write-in again: ${e.message}`); }
        if (settled) done.push(r);
      }
      // in the turn that read them: a certificate replaced after a yield is owed again and keeps its row
      try { transact(round.db, () => { for (const r of done) owedNoMore(r.cert_of, r.role); }); } catch (e) { failed ||= e; }   // they stay owed
      if (rows.length < INDEX_PAGE) break;
      await new Promise((res) => setImmediate(res));
      if (stopped()) return false;
    }
    if (failed) throw failed;
    return true;
  };
  /** The certificate's reseat row is there, written now, or not needed; false: its round is not held here, so nobody can tell. */
  const reseatSettled = (rid, role) => {
    if (db.prepare('SELECT 1 FROM seat_reseats WHERE round_id = ? AND role = ?').get(rid, role)) return true;
    const at = reseatAt(rid, null, true);
    if (!at) return !!round.get(rid);
    const c = db.prepare('SELECT cert FROM seat_certs WHERE round_id = ? AND role = ?').get(rid, role);
    writeReseat(rid, role, at);
    try { listReseat(at.anchorHex, role, at.index, rid, decodeSeated(new Uint8Array(c.cert))); } catch { /* unread */ }
    return true;
  };
  /** Writes the round's certified seated in where they are not yet; answers whether they are in now. */
  const replayOne = (rid) => {
    const row = round.get(rid);
    if (!row) return false;
    if (writtenIn(rid)) return true;
    const seated = certs.get(`${toHex(rid)}:settlement`);
    if (!seated) return false;                                // equivocated or unread
    onSeated(rid, 'settlement', seated.map(fromHex), decodeRoundContract(new Uint8Array(row.contract)));
    return writtenIn(rid);
  };
  async function tick(isStopped = stopped) {
    stopped = isStopped;
    if (busy) return;
    busy = true;
    const t0 = Date.now(); let fellBack = 0, peers = 0, rounds = 0;
    // WHERE A LONG TICK WENT (kanban #803: test host seat 7 ran ticks of 60-99 s with every node answering): each phase's time, logged with it
    const took = { unwritten: 0, presents: 0, reads: 0, single: 0, 'take+certify': 0 };
    let mark = Date.now(); const lap = (k) => { const n = Date.now(); took[k] += n - mark; mark = n; };
    try {
      await (owedSettled ||= settleOwed().then((done) => reseatsDone(done), (e) => { reseatsDone(false); log(`[seating] reseat rows: ${e.message}`); }));   // kanban #1940, #4971: once a life
      if (stopped()) { reseatsDone(false); return; }   // kanban #4784
      await index();
      if (stopped()) return;
      // OFF UNTIL THE CHECK-INS ARE DRAWN RIGHT (kanban #2564, measured 2026-11-12 on fed2-1: 46,626 of 46,728 held check-in seatings fail verifySeating
      // against the table's draw - check-ins are signed out of draw order on every table; skipping them all moved every table back to its first seating,
      // replaced nodes and all). ARENA_CHECKIN_DRAW_CHECK=1 turns it on for a measurement
      if (process.env.ARENA_CHECKIN_DRAW_CHECK === '1') { try { checkReseats(); } catch (e) { log(`[seating] check-in check: ${e.message}`); } }   // kanban #2564
      if (!asking) asking = askUnwritten().catch((e) => log(`[seating] ${e.message}`)).finally(() => { asking = null; });
      if (!confirming && pending.size) confirming = confirmHeld().catch((e) => log(`[seating] ${e.message}`)).finally(() => { confirming = null; });
      lap('unwritten');
      const now = BigInt(nowMs());
      const work = [];
      for (const [ridHex, t] of starts) {
        // A ROUND OF ONE WITHOUT A CERTIFICATE (kanban #4900 Q1): its seating again, attempt by attempt
        const attempt = attemptOf(t, now);
        if (attempt && t.attempt !== attempt) { if (attemptHeld(t.rid) === attempt) setAttempt(t, attempt); else beginAttempt(t, ridHex, attempt); }   // kanban #5099
        else if (!attempt && t.attempt && !(attemptsLeft(t.start, t.contract, now) && !entriesTaken(t.rid))) t.attempt = 0;
        const long = t.start + LONG_STARTED_MS < now && !t.attempt;
        // long started: nothing left to seat - but a table's first round is kept while it lacks a certificate (kanban #803)
        if (long && !(t.start + LONG_STARTED_MS < now && attemptsLeft(t.start, t.contract, now) && unseatedLast(t) && !entriesTaken(t.rid))
          && (!t.tableFirst || t.start + TABLE_LATE_MS < now || allCerts(t.rid))) { starts.delete(ridHex); continue; }
        if (now < t.close - PRESENT_WINDOW_MS) continue;
        // and read once a minute from then on, not every tick
        if (long) { if (nowMs() - t.askedMs < 60000) continue; t.askedMs = nowMs(); }
        // A ROUND ALREADY STARTED IS ONLY READ, for the certificate this node lacks (kanban #576, measured 2026-10-23 12:0xZ: seats
        // restarted after the 12:00 window started never asked for its certificates - a started round was skipped - so each
        // counted itself unseated and refused the claim key, "this node is not assigned to that round", and no order of that
        // window went in). It sends no PRESENT and signs no seating late: it keeps what the seated already certified (keepCert
        // checks it), until the round leaves the index 10 min after its start.
        const late = now > t.start && !t.attempt;
        // A TABLE'S FIRST ROUND THAT STARTED WITHOUT ITS CERTIFICATE (kanban #803, measured 2026-10-30 07:5xZ on RPS table 24d4c900 of
        // 00:00Z, federation B): 5 present of the drawn, and four of the five seated - second-host seats 2, 3, 5, 7 - signed the seating of
        // those 5; the fifth, test host seat 7 (fefa1945), held all five PRESENTs but was inside one seating tick of 364 s ("5 of 18
        // node(s) answered no batch") from before the close until after the start. A started round is only read for its certificate,
        // so it never signed, the four kept waiting for it, and the table - every round of the day - stayed unseated. Such a table is
        // joined late: this node signs, once, a seating another seated member signed (joinLate below), and the certificate is built
        const joins = late && t.tableFirst;
        for (const role of SEATING_ROLES) {
          // a certificate stands here: a second one reaches this node by POST /seating, and is then the proof of equivocation - but until most of the
          // drawn seats are seen holding the same seating, it is read again every CONFIRM_ASK_MS (kanban #2245, keepCert `supersede`)
          // AFTER THE START TOO (kanban #2321, wf1489 a45 refute 5 s2): a seat that held no certificate at the start - restarted, newly joined, drawn and down
          // across the close, or S posted in the last tick gap before the start - took the first one POST /seating handed it after the start (a stranger can
          // relay M's superseded S), and with `late` in this skip it was never read again: it seated S for good while every honest seat seated T. A held
          // certificate stays unconfirmed until a confirm read sees more than half of the drawn hold it, whenever it was taken (the `confirmed` set is lost
          // at a restart, which is fine: the read runs again). It ends with the round's index, 10 min after the start (a long round once a minute, above).
          const key = `${ridHex}:${role}`;
          const certified = certs.has(key) && hasCert(t.rid, role);
          // A CONFIRMED CERTIFICATE IS READ AGAIN UNTIL THE ROUND STARTS (kanban #2552, the owner 2026-11-13): a seat that took the withholder's late S1
          // while the members briefly held it saw a majority on S1 and confirmed it - "read no more" - and stayed on S1 when the members moved to S2.
          // Before the start it is read at the same CONFIRM_ASK_MS pace as an unconfirmed one; from the start on a confirmed one is read no more (#2245)
          if (certified && (certs.get(key) === null || (confirmed.has(key) && late) || nowMs() - (confirmAsked.has(key) ? confirmAsked.get(key) : -Infinity) < CONFIRM_ASK_MS)) continue;
          const c = roster.committeeFor(t.rid, role);
          if (!c.ok) continue;
          if (certified) {
            confirmAsked.set(key, nowMs());
            if (confirmAsked.size > 20000) confirmAsked.delete(confirmAsked.keys().next().value);
            work.push({ t, ridHex, role, c, drawnKeys: c.drawn.map((e) => e.pubkey), amDrawn: c.drawn.some((e) => toHex(e.pubkey) === me),
              others: endpointsOf(c.drawn, round.pubkey, endpointOf), slots: slotsForRole(t.contract, role), phase: PHASE.CONFIRMING });
            continue;
          }
          const drawnKeys = c.drawn.map((e) => e.pubkey);
          const w = { t, ridHex, role, c, drawnKeys, amDrawn: drawnKeys.some((k) => toHex(k) === me), others: endpointsOf(c.drawn, round.pubkey, endpointOf),
            slots: slotsForRole(t.contract, role), phase: phaseOf({ closed: now >= t.close, late, joins }) };
          // A CHECK-IN NOBODY MISSED ends at its close: no seating is signed, so none is waited for (kanban #1020)
          if (t.checkIn && (late || (pastClose(w) && !mySignature(t.rid, role) && !reseatingOf(w)))) continue;
          work.push(w);
        }
      }
      if (!work.length) return;
      // 1. THIS NODE'S PRESENTs, once each, kept, and handed to every other drawn node: one POST per node
      const outbox = new Map();
      for (const w of work) {
        if (pastClose(w) || !w.amDrawn || leftNode(me)) continue;
        { let serves = true; try { serves = servesRound(w.t.contract) !== false; } catch { serves = true; } if (!serves) continue; }   // kanban #2780
        if (db.prepare('SELECT 1 FROM seat_presents WHERE round_id = ? AND role = ? AND node = ?').get(w.t.rid, w.role, me)) continue;
        const p = signPresent({ roundId: w.t.rid, role: w.role, nodePubkey: round.pubkey }, sign);
        takePresent(p);
        for (const b of w.others) if (!rests(b)) (outbox.get(b) || outbox.set(b, []).get(b)).push(p);
        log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: PRESENT signed, handed to ${w.others.length}`);
      }
      // ONE SLOW FAILING PEER DOES NOT HOLD THE TICK (kanban #3941, audit census a9-1-1): a drawn node answering POST /presents 500 at once
      // and each POST /present 500 just inside the 5 s timeout was never rested, and its PRESENTs were posted one after another before
      // signMine - 40 of them held the tick 196 s and the seat signed none of its 20 seatings. Only a node with no batch door (404) is
      // posted one by one, and its first PRESENT not taken ends that for this tick (the rest are read from this node at its /seating-batch)
      await Promise.all([...outbox].map(async ([b, list]) => {
        const s = await postStatus(b, '/presents', joinBytes(list));
        if (s !== 404) return;
        for (const p of list) if (rests(b) || !(await post(b, '/present', p))) break;   // a node without the batch door
      }));
      lap('presents');
      if (stopped()) return;   // kanban #4784: a closed server writes nothing after a peer phase
      // 2. THIS NODE'S SEATING SIGNATURE for each closed round it is seated in, before the reads
      for (const w of work) if (w.phase === PHASE.CLOSED) signMine(w);
      // 3. ONE READ PER NODE, for every round of this tick it is drawn for
      // ONLY WHAT THIS NODE STILL LACKS (measured 2026-10-12 21:3x local on seat 3: GET /seating-batch 88 times in 30 s,
      // 14.3 MB of JSON out - every round of the window asked of every node each tick, its PRESENTs sent back though held - the
      // seat's largest cost with the garbage it made): a round before its close whose PRESENTs from every drawn node are held
      // has nothing more to learn until then; after the close it is asked until its certificate stands (the work above)
      const holds = (w) => w.phase === PHASE.OPEN && db.prepare('SELECT COUNT(*) AS n FROM seat_presents WHERE round_id = ? AND role = ?').get(w.t.rid, w.role).n >= w.drawnKeys.length;
      // BUT A DRAWN NODE WHOSE LAST REQUEST FAILED IS ASKED AGAIN BEFORE THE CLOSE once its rest is over (kanban #1119): a node whose address died this window
      // pushed its PRESENT out, and with every PRESENT held nothing else was asked of it - its one failure, the PRESENT post, is not the two that leave it out
      // of the seating (#979, silentOf). The second try, 30 s later, comes before the close (the window opens 60 s before it): it is left out, the next reserve in
      const asks = new Map();
      for (const w of work) { const all = holds(w); for (const b of w.others) if (!rests(b) && (!all || failing.has(b))) (asks.get(b) || asks.set(b, new Set()).get(b)).add(w.ridHex); }
      const answers = new Map();
      await Promise.all([...asks].map(async ([b, set]) => {
        const ids = [...set]; const got = {};
        for (let i = 0; i < ids.length; i += BATCH_ROUNDS) {
          const j = await getJson(b, `/seating-batch?rounds=${ids.slice(i, i + BATCH_ROUNDS).join(',')}`);
          if (!j || !j.rounds || typeof j.rounds !== 'object' || Array.isArray(j.rounds)) { answers.set(b, null); return; }   // kanban #8457
          for (const id of ids.slice(i, i + BATCH_ROUNDS)) if (Object.hasOwn(j.rounds, id)) got[id] = j.rounds[id];   // only what was asked
        }
        answers.set(b, got);
      }));
      lap('reads');
      if (stopped()) return;
      peers = answers.size; fellBack = [...answers.values()].filter((a) => a === null).length; rounds = new Set(work.map((w) => w.ridHex)).size;
      // 4. WHAT EACH SAID: their PRESENTs, certificates and seating signatures; then this node's certificate where it can
      // a node that answered no batch is asked the old way - every round of it at once, not one after another
      const single = new Map();
      await Promise.all(work.flatMap((w) => (holds(w) || w.phase === PHASE.CONFIRMING ? [] : w.others.filter((b) => answers.get(b) === null && !rests(b)))
        .map(async (b) => { single.set(`${b}|${w.ridHex}|${w.role}`, await askOne(b, w)); })));
      lap('single');
      if (stopped()) return;
      // A DRAWN SEAT'S ANSWERS STOP BEING READ AFTER BAD_VERIFIES_PER_BATCH PRESENTs THAT DO NOT VERIFY (kanban #4018, the second idea of #3951), as one
      // POST /presents body does (#2699): with #3951 and #1565 each (round, role, node) costs one check per peer per tick, but one drawn seat listing a junk
      // PRESENT - fresh bytes each tick - for every open (round, role) of a drawn node not held yet still cost 2 x R BIP-340 checks per tick. Counted per
      // seat over all its answers of this tick (its batch, or its single answers); past the bound its other PRESENTs wait for the next tick.
      // CLEAN SEATS FIRST, AND UNFAILED SIGNERS FIRST FOR A DEFERRED SEAT (kanban #4029, port of 1.9's 5b0fb07afc): reading a bad seat before honest seats
      // spent its bound on junk naming online nodes whose real PRESENTs honest seats already held, skipping any honest PRESENT only that seat relayed; and
      // listing 8 junk PRESENTs of one offline node first hid another node's honest relay behind the bound. A seat's first failed verify defers the rest
      // of its PRESENTs until every clean seat's PRESENTs are held, then resumes in order of fewest failed verifies per signer so far, under the same cap.
      const badOf = new Map();
      const badSignerOf = new Map();   // seat -> signer hex ('' undecodable) -> failed verifies this tick
      const noteBad = (b, p) => {
        const n = (badOf.get(b) || 0) + 1;
        badOf.set(b, n);
        let node = ''; try { node = toHex(decodePresent(p).nodePubkey); } catch { node = ''; }
        const sb = badSignerOf.get(b) || badSignerOf.set(b, new Map()).get(b);
        sb.set(node, (sb.get(node) || 0) + 1);
        if (n === BAD_VERIFIES_PER_BATCH) log(`[seating] ${BAD_VERIFIES_PER_BATCH} PRESENTs from ${b} do not verify: the rest of its answers is not read this tick`);
        return n;
      };
      const answerOf = (b, w) => {
        const batch = answers.get(b);
        const a = batch ? batch[w.ridHex] : single.get(`${b}|${w.ridHex}|${w.role}`);
        return a && typeof a === 'object' ? a : null;
      };
      // ANOTHER ATTEMPT'S ANSWER (kanban #4900 Q1): its PRESENTs and signatures do not count in this one; a certificate is one whatever brought it
      const otherAttempt = (w, a) => !!w.t.attempt && (typeof a.attempt === 'number' ? a.attempt : 0) !== w.t.attempt;   // a number or none: any other form is no attempt (kanban #6484)
      /** `entries` [{ b, a, w }]: pass 1 reads each seat until its first failed verify, pass 2 the deferred rest, fewest failures per signer first. */
      const takePresentsAll = (entries, opts = {}) => {
        const deferred = new Map();   // b -> [{ w, list, once }]
        const defer = (b, item) => { if (item.list.length) (deferred.get(b) || deferred.set(b, []).get(b)).push(item); };
        for (const { b, a, w } of entries) {
          if ((badOf.get(b) || 0) >= BAD_VERIFIES_PER_BATCH) continue;
          try {
            const list = presentsIn(a, w.role);
            if (!list.length) continue;
            if ((badOf.get(b) || 0) > 0) { defer(b, { w, list, once: new Set() }); continue; }
            const once = new Set();
            for (let i = 0; i < list.length; i++) {
              if (!takePresent(list[i], { ...opts, once, under: w }).refusedVerify) continue;
              if (noteBad(b, list[i]) < BAD_VERIFIES_PER_BATCH) defer(b, { w, list: list.slice(i + 1), once });
              break;
            }
          } catch (e) { log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: an answer of ${b} refused: ${e.message}`); }
        }
        for (const [b, items] of deferred) {
          if ((badOf.get(b) || 0) >= BAD_VERIFIES_PER_BATCH) continue;
          const sb = badSignerOf.get(b) || badSignerOf.set(b, new Map()).get(b);
          const bySigner = new Map();   // signer hex ('' undecodable) -> [{ p, w, once }]
          const drawnOf = new Map(), seenOf = new Map();
          for (const { w, list, once } of items) {
            const drawnSet = drawnOf.get(w) || drawnOf.set(w, new Set(w.drawnKeys.map(toHex))).get(w);
            const seen = seenOf.get(w) || seenOf.set(w, new Set()).get(w);
            for (const p of list) {
              if (!(p instanceof Uint8Array) || p.length !== PRESENT_BYTES) continue;
              try {
                const d = decodePresent(p);
                if (toHex(d.roundId) !== w.ridHex || d.role !== w.role) continue;
                const node = toHex(d.nodePubkey);
                if (!drawnSet.has(node)) continue;
                const k = `${w.ridHex}|${w.role}|${node}`;
                if (once.has(k) || seen.has(k)) continue;
                seen.add(k);
                (bySigner.get(node) || bySigner.set(node, []).get(node)).push({ p, w, once });
              } catch {
                const q = bySigner.get('') || bySigner.set('', []).get('');
                if (q.length < BAD_VERIFIES_PER_BATCH) q.push({ p, w, once });
              }
            }
          }
          const buckets = [...bySigner.entries()].map(([node, queue]) => ({ node, queue, at: 0 }));
          while ((badOf.get(b) || 0) < BAD_VERIFIES_PER_BATCH) {
            let pick = null, bestScore = Infinity;
            for (const x of buckets) {
              if (x.at >= x.queue.length) continue;
              const score = x.node === '' ? BAD_VERIFIES_PER_BATCH + 1 : (sb.get(x.node) || 0);
              if (score < bestScore) { bestScore = score; pick = x; if (score === 0) break; }
            }
            if (!pick) break;
            const { p, w, once } = pick.queue[pick.at++];
            try { if (takePresent(p, { ...opts, once, under: w }).refusedVerify) noteBad(b, p); }
            catch (e) { log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: an answer of ${b} refused: ${e.message}`); }
          }
        }
      };
      // a round already started is read for its certificate only: its PRESENTs are not taken (b5e8b412's late read)
      const openEntries = [];
      for (const w of work) {
        if (w.phase !== PHASE.OPEN && w.phase !== PHASE.CLOSED) continue;
        for (const b of w.others) { const a = answerOf(b, w); if (a && !otherAttempt(w, a)) openEntries.push({ b, a, w }); }
      }
      takePresentsAll(openEntries);
      const spent = new Set();   // kanban #6477: confirmRead
      const ownBad = new Set();   // the seats of which a signature of their own failed this tick
      const noteBadSignature = (b) => {
        const n = (badOf.get(b) || 0) + 1; badOf.set(b, n);
        if (n === BAD_VERIFIES_PER_BATCH) log(`[seating] ${BAD_VERIFIES_PER_BATCH} signatures from ${b} do not verify: the rest of its answers is not read this tick`);
      };
      // (one round's fault ends that round's step of this tick, never the others' - kanban #6484)
      for (const w of work) try {
        if (w.phase === PHASE.CONFIRMING) { confirmRead(w, answers, spent); continue; }
        const said = []; const sigs = []; const relayedSeen = new Set();
        for (const b of w.others) {
          const a = answerOf(b, w);
          if (!a) continue;
          if (otherAttempt(w, a)) {
            const cert = hexOf(a.cert && a.cert[w.role]);
            if (cert) { try { keepCert(w.t.rid, w.role, cert); } catch { /* refused */ } }
            continue;
          }
          said.push([b, a]);
          // one peer's answer, contained (kanban #2512): whatever it holds, the next peer and certify() below still run
          try {
            const cert = hexOf(a.cert && a.cert[w.role]);
            if (cert) keepCert(w.t.rid, w.role, cert);
            const sig = a.sig && wellSigned(a.sig[w.role], w.slots) ? a.sig[w.role] : null;
            // the members' signatures it hands on (kanban #5204), at most `slots` of them, each checked as from its signer
            // (kanban #5860: and the peer's own signatures over the other seatings it signed, at most JUSTIFICATION_DEPTH + 1 more; kanban #6985: and the
            // others' over RELAYED_SEATINGS of those)
            const relayed = a.relay && Array.isArray(a.relay[w.role]) ? a.relay[w.role].slice(0, w.slots * (1 + RELAYED_SEATINGS) + JUSTIFICATION_DEPTH + 1) : [];
            // A RELAYED SIGNATURE IS HELD TO #4018's BUDGET (kanban #5383, audit r40-gossip-1): only one over a seating this node signed, by a member of
            // it, is read, and each that fails its check (justification included) counts into the peer's
            // BAD_VERIFIES_PER_BATCH of this tick; past it the peer's relay is not read until the next tick. One seat listing `slots` junk relays under
            // every open round cost R x 2 x 7 failed BIP-340 checks per tick (84 at 6 rounds) against a bound of 8.
            if (w.phase === PHASE.CLOSED) {
              const unsigned = !mySignature(w.t.rid, w.role);
              for (const x of relayed) {
                if ((badOf.get(b) || 0) >= BAD_VERIFIES_PER_BATCH) break;
                if (!wellSigned(x, w.slots)) continue;
                // AN UNSIGNED NODE (the reserve, a late first signer) COUNTS EVERY VALID SIGNATURE OVER A SEATING IT IS HANDED (kanban #5860, RULED 2026-12-19
                // c16974 (b)): the member's first one as much as its latest - node 5's signature over B, held and relayed by the movers, counts for the
                // reserve's "every other member signed" (joinLate). Checked here, under the same budget, and read with the tick's own signatures
                if (unsigned) {
                  const k = relayedForUnsigned(w, x, relayedSeen);
                  if (!k) continue;
                  if (k === 'bad') { noteBadSignature(b); continue; }
                  sigs.push(x);
                  continue;
                }
                if (!relayedOverMine(w, x)) continue;
                if (keepSig(w, x, b) === 'bad') noteBadSignature(b);
              }
            }
            if (sig) {
              // ITS OWN COUNTS TOO (kanban #7440), but what it relays never costs a seat its own signature: that is read until one of its own failed
              if (w.phase === PHASE.CLOSED && !(ownBad.has(b) && badOf.get(b) >= BAD_VERIFIES_PER_BATCH) && keepSig(w, sig, b) === 'bad') { ownBad.add(b); noteBadSignature(b); }
              if (w.phase === PHASE.JOINING || (w.phase === PHASE.CLOSED && !mySignature(w.t.rid, w.role))) sigs.push(sig);
            }
          } catch (e) { log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: an answer of ${b} refused: ${e.message}`); }
        }
        // read again after the reads: entry close may have come while they ran (kanban #5182, #5211)
        const lapsed = closed(w.t.contract);
        if (w.phase === PHASE.JOINING && !lapsed) { joinLate(w, sigs); for (const s of sigs) keepSig(w, s); await certify(w); if (stopped()) return; }
        // A RESERVE TAKEN IN FOR A WITHHOLDING (OR SILENT) MEMBER (kanban #1509): not seated by its own seating, it signs the one every other member of it signed already
        if (w.phase === PHASE.CLOSED && !lapsed && !mySignature(w.t.rid, w.role)) { joinLate(w, sigs, { everyOther: true }); for (const s of sigs) keepSig(w, s); }
        if (w.phase === PHASE.CLOSED && !lapsed) {
          // A SEATING THAT CAN NEVER STAND (kanban #738): the PRESENTs the others held at the close are taken late, here only
          // (kanban #3919: asked as #738 asks it, before #2140's PRESENTs-held filter - below 22 that filter needs the very PRESENTs this takes, so a
          // seat that signed the seating of 5 never read the other two and never re-signed; a seating no PRESENT can be read for still moves nothing)
          // AND A MEMBER THAT HELD TOO FEW PRESENTs TO SIGN AT ALL (kanban #5854): unsigned, below the threshold, it reads them late the same way
          // AND PAST THE GRACE A RESERVE NOT SIGNED YET (kanban #6985): a seating may seat a node whose PRESENT reached only some seats before the close
          if (canNeverStand(w, { late: true }) || shortAtClose(w) || (graceOver(w) && !mySignature(w.t.rid, w.role))) takePresentsAll(said.map(([b, a]) => ({ b, a, w })), { afterClose: true });
          // ONCE (kanban #4891 rule 3): a member #738 moved follows no leading list after it (its own #738 chain goes on, #744) - resign writes
          // seat_moved when it signs (kanban #5100: not a diff of this seat's signature before and after it), and followLeading reads it
          // a late first signature (kanban #5854) reads the signatures of this tick, held here only once this node signed
          const unsigned = !mySignature(w.t.rid, w.role);
          signMine(w, sigs);
          if (unsigned && mySignature(w.t.rid, w.role)) for (const s of sigs) keepSig(w, s);
          resign(w); followLeading(w);
          await certify(w);
          if (stopped()) return;
        }
        // THE SAME READ CONFIRMS WHAT IT LEFT HELD (kanban #2321, wf1489 a45 refute 5 s2): the drawn seats' certificates are in these answers already, so
        // the one more than half of them hold is kept now - confirmed, or put in place of the one taken first (keepCert `supersede`) - and the round is not
        // read again for it; short of a majority, the confirm read above asks again in CONFIRM_ASK_MS
        const key = `${w.ridHex}:${w.role}`;
        const beforeStart = BigInt(Math.floor(nowMs())) <= w.t.start;   // kanban #2552: a confirmed one is read again until the start
        if (certs.get(key) && (!confirmed.has(key) || beforeStart) && hasCert(w.t.rid, w.role)) {
          confirmRead(w, answers, spent);
          if (!confirmed.has(key) || beforeStart) confirmAsked.set(key, nowMs());
        }
      } catch (e) { log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: ${e.message}`); }
      lap('take+certify');
    } catch (e) { reseatsDone(false); log(`[seating] ${e.message}`); }
    finally {
      busy = false;
      if (!stopped()) startEntryAsks();
      const all = Date.now() - t0;
      if (all > 5000) log(`[seating] a tick of ${rounds} round(s) took ${all} ms; ${fellBack} of ${peers} node(s) answered no batch; ${Object.entries(took).map(([k, v]) => `${k} ${v}`).join(', ')} ms`);
    }
  }

  /** A held certificate against the drawn seats' (kanban #2245): confirmed when more than half of the drawn hold its seating (this seat counted when drawn);
   * another seating more than half of them hold replaces it when the two are ordered (keepCert `supersede`). Of a 22 round every certificate they show is
   * read for what it says that this seat does not hold, and with two complete seatings held each of them is handed what this seat holds (kanban #6477).
   * `spent`: the seats whose certificate was refused in this pass - no other of theirs is checked. */
  function confirmRead(w, answers, spent = new Set()) {
    const key = `${w.ridHex}:${w.role}`, standing = () => (certs.get(key) || []).join(','), mine = standing();
    // kanban #3877 (wf1489 r20 census-41): every DISTINCT certificate per seated list is kept, not only the first answer's bytes. The list is decoded,
    // never verified, so one drawn seat answering the majority's seated list with junk signatures (listed first in draw order) had its bytes handed
    // to keepCert on every pass: refused, and the honest holders' bytes of the same list were never tried - a late seat kept the superseded S for good.
    const by = new Map();   // seated list -> { n, certs: distinct cert hex, in draw order }
    const shown = new Map();   // seat -> { cert, list, seen }
    for (const b of w.others) {
      const a = answers.get(b); const cert = a && a[w.ridHex] && a[w.ridHex].cert && a[w.ridHex].cert[w.role];
      if (!cert) continue;
      let s; try { const c = decodeSeatingCertificate(fromHex(cert)); s = c.seated.map(seatedHexOf).join(','); shown.set(b, { cert, list: s, seen: !!c.seen }); } catch { continue; }
      const e = by.get(s) || by.set(s, { n: 0, certs: [], holding: new Map() }).get(s); e.n++;
      e.holding.set(cert, (e.holding.get(cert) || 0) + 1);
      if (!e.certs.includes(cert)) e.certs.push(cert);
    }
    const half = w.drawnKeys.length / 2, most = () => (by.get(standing()) || { n: 0 }).n + (w.amDrawn ? 1 : 0) > half;
    if (!most()) for (const [s, e] of by) {
      if (s === mine || e.n <= half) continue;
      let k = null;
      for (const cert of e.certs) {   // kanban #3877: the next distinct bytes of that list when one is refused (junk signatures), until one is kept
        k = keepCert(w.t.rid, w.role, fromHex(cert), { supersede: true, mostHoldBytes: e.holding.get(cert) > half, index: w.index ?? null });
        if (k.ok) break;
      }
      if (!k.ok) log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: the seating most drawn seats hold refused here: ${k.why}`);
      break;
    }
    let notYet = false;
    for (const [b, x] of shown) {
      if (!x.seen || spent.has(b)) continue;
      const k = keepCert(w.t.rid, w.role, fromHex(x.cert), { index: w.index ?? null });
      if (judged && !k.ok) spent.add(b);
      if (k.status === NOT_YET) notYet = true;
    }
    // read on while a drawn seat gave no answer or did not take what it was handed: it may hold the other seating, confirmed, and ask nobody itself
    if (handOn(w, key, shown, answers) && most() && !notYet) confirm(key);
  }
  // THE ASK FOR AN ENTRY (kanban #5216) of a certificate refused after entry close, beside the tick; its own signatures were checked before it was put here
  const askingEntry = new Map();    // round hex -> the ask running
  function startEntryAsks() {
    for (const [key, a] of entryAsks) {
      if (askingEntry.size >= ENTRY_ASKS_AT_ONCE) return;
      const ridHex = toHex(a.rid);
      if (askingEntry.has(ridHex) || nowMs() - a.askedMs < Math.min(ENTRY_ASK_MS * 2 ** Math.min(a.asks - 1, 16), ENTRY_ASK_REST_MOST_MS)) continue;
      const mine = certs.get(`${ridHex}:${a.role}`);
      if (nowMs() >= a.untilMs || (mine && (mine.join() === a.seated.join() || !heldPastClose(a.contract) || wasEntered(a.rid, a.role, mine.map(fromHex))))) { askNoMore(key); continue; }
      a.askedMs = nowMs(); a.asks++;
      round.db.prepare('UPDATE seat_entry_asks SET asks = ? WHERE cert_of = ? AND role = ? AND seating = ?').run(a.asks, ...askRow(a));
      askingEntry.set(ridHex, askEntry(key, a).catch((e) => log(`[seating] ${ridHex.slice(0, 16)} ${a.role}: ${e.message}`)).finally(() => askingEntry.delete(ridHex)));
    }
  }
  async function askEntry(key, a) {
    if (!mayTake(a.rid, a.role, a.seated.map(fromHex), a.contract)) {
      if (!(await entryStands(a)) || stopped()) return;
      enteredUnder.add(key);
      if (enteredUnder.size > 20000) enteredUnder.delete(enteredUnder.values().next().value);
    }
    if (keepCert(a.rid, a.role, a.bytes, { index: a.index }).ok) askNoMore(key);
  }
  /** Do enough of the seats `a` seats name it as their own and list one entry of a round it covers, which this seat then holds too? */
  async function entryStands(a) {
    const row = round.get(a.rid), c = roster.committeeFor(a.rid, a.role, row ? {} : { posted: a.contract });
    if (!c.ok) return false;
    // an address counts once, whoever names it: a member that names another's takes nothing from it
    const bases = endpointsOf(c.drawn.filter((e) => a.seated.includes(toHex(e.pubkey))), round.pubkey, endpointOf).filter((b) => !rests(b));
    const needed = receiptsNeeded(slotsForRole(a.contract, a.role)), anchor = anchorOf(a.contract), first = a.contract.roundIndex;
    if (bases.length < needed) return false;
    const later = anchor && (reseats.get(`${toHex(anchor.anchorId)}:${a.role}`) || []).find((x) => x.index > first);
    const last = Math.min(a.last, later ? later.index - 1 : lastRoundOf(a.contract).index);
    // a table's rounds from both ends in turn, the newest first: the next ask reads on from where this one ended
    const span = last - first + 1, nth = (i) => (i % 2 ? first + (i - 1) / 2 : last - i / 2);
    const read = Array.from({ length: Math.min(ENTRY_ASK_ROUNDS, span) }, (_, i) => nth((a.at + i) % span)), roundAt = (i) => seriesRoundIdOf(a.contract.seriesId, i);
    const rounds = anchor ? read.map(roundAt) : [a.rid];
    a.at += rounds.length;
    const at = anchor ? `&at=${toHex(roundAt(Math.max(...read)))}` : '', witnesses = new Set(), others = new Map();
    await Promise.all(bases.map(async (b) => {
      const j = await getJson(b, `/seating?round=${toHex(a.rid)}&role=${a.role}${at}`);
      try { const x = decodeSeatingCertificate(fromHex(j.cert)); if (toHex(x.roundId) === toHex(a.rid) && listOf(x) === a.seated.join()) witnesses.add(b);
        else if (Number.isInteger(j.index)) others.set(j.index, (others.get(j.index) || 0) + 1); } catch { /* it names no seating */ }
    }));
    // a check-in this seat missed seats the rounds from there on: the next ask reads the ones before it
    for (const [index, n] of others) if (anchor && n >= needed && index > first) { a.last = index - 1; a.at = 0; }
    let tries = ENTRY_ASK_ENTRIES;
    for (const rid of rounds) {
      if (witnesses.size < needed || stopped()) return false;
      const listed = new Map();     // entry -> the witnesses that list it
      await Promise.all([...witnesses].map(async (b) => { try { for (const e of await viewOf(b, toHex(rid))) listed.set(e, [...(listed.get(e) || []), b]); } catch { witnesses.delete(b); /* no answer: not waited for again in this ask */ } }));
      const held = new Set((round.entriesOf ? round.entriesOf(rid) : []).map((x) => toHex(x.entryId)));
      const named = [...listed].filter(([, by]) => by.length >= needed).sort(([d, x], [e, y]) => y.length - x.length || (d < e ? -1 : 1));
      if (named.some(([e]) => held.has(e))) return true;
      const turn = (a.asks - 1) * ENTRY_ASK_ENTRIES % (named.length || 1);   // each ask tries the next ones
      for (const [e, by] of [...named.slice(turn), ...named.slice(0, turn)]) {
        if (stopped() || !tries) return false;
        if (/^[0-9a-f]{64}$/.test(e) && round.get(rid) && tries-- && (await takeEntry(rid, e, by)).ok) return true;
      }
    }
    return false;
  }
  const viewOf = seatView((...x) => fetcher(...x));
  // WHAT A SEAT WAS HANDED (kanban #6477): `${rid}:${role}|${seat}` -> { state, tries, taken, atMs }, state the hash of all the certificates handed. They change only with a
  // seating or a step not held before, and the same ones go to a seat once - again only while it does not take them in, HAND_TRIES times: so it ends. Each
  // try waits twice as long as the one before (CONFIRM_ASK_MS first, 21 minutes in all): eight in a few seconds were over before a seat had its draw back
  const handed = new Map(), HAND_TRIES = 8;
  /** With two complete seatings of a round held: the certificates that say which stands (seatingProofs), by POST /seating, to each seat that answered (`shown`), less the one it showed.
   * Has every drawn seat answered and taken them in, or had all its tries? */
  function handOn(w, key, shown, answers) {
    const others = copiesOf(w.t.rid, w.role);
    if (!others.length) return true;
    const held = [decodeSeatingCertificate(fromHex(certOf(w.t.rid, w.role))), ...others];
    if (held.every((c) => listOf(c) === listOf(held[0]))) return true;
    const all = seatingProofs(held).map((c) => encodeSeatingCertificate(c)), state = toHex(sha256(Buffer.concat(all)));
    for (const [b, { cert, list }] of shown) {
      const to = `${key}|${b}`, had = handed.get(to), was = had && had.state === state ? had : { state, tries: 0, taken: false, atMs: -Infinity };
      if (was.taken || was.tries >= HAND_TRIES || rests(b) || nowMs() - was.atMs < CONFIRM_ASK_MS * 2 ** (was.tries - 1)) continue;
      const now = { state, tries: was.tries + 1, taken: true, atMs: nowMs() };
      handed.delete(to); handed.set(to, now);
      if (handed.size > 20000) handed.delete(handed.keys().next().value);
      // the seating it did not show first: a step from a seating it does not hold yet is taken by a bound (SEATING_SIGNATURES_MOST), one between two it holds always
      const showed = (c) => decodeSeated(c).join(',') === list, posts = all.filter((c) => toHex(c) !== cert).sort((x, y) => showed(x) - showed(y));
      (async () => {
        for (const c of posts) {
          const said = await postStatus(b, '/seating', c);
          if (said && said !== 429 && said !== NOT_YET && said < 500) continue;   // refused or known there is taken in; no answer, over its budget (#7026) or not judged yet is not
          now.taken = false;
          if (now.tries < HAND_TRIES && certs.get(key)) readAgain(w.t.rid, w.role, w.index ?? null);
          return;
        }
      })().catch((e) => log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: ${e.message}`));
    }
    return w.others.every((b) => {
      const h = handed.get(`${key}|${b}`);
      return h && h.state === state ? h.taken || h.tries >= HAND_TRIES : !!answers.get(b);
    });
  }

  /**
   * THE CONFIRM PASS FOR EVERY HELD CERTIFICATE THE TICK NO LONGER READS (kanban #2360, #2363, wf1489 a45 refute 5 s3): a round out of the index (10 min
   * after its start), a table's round 0 or check-in taken by askUnwritten. One GET /seating-batch per drawn seat for at most CONFIRM_PASS_ROUNDS of them,
   * each read again after CONFIRM_ASK_MS doubled per read short of a majority (up to CONFIRM_REST_MAX_MS), until confirmed or replaced (confirmRead), or
   * until the round is pruned (its seat_certs row gone, `forget`). A seat without the batch door is not asked here, as in the tick's confirm read.
   */
  async function confirmHeld() {
    const t = nowMs();
    const due = [];
    for (const [key, p] of pending) {
      if (starts.has(p.ridHex)) continue;          // the tick reads it (#2245, #2321)
      if (certs.get(key) === null || confirmed.has(key)) { pending.delete(key); continue; }
      if (!hasCert(p.rid, p.role)) { pending.delete(key); continue; }
      if (t - p.askedMs < Math.min(CONFIRM_ASK_MS * 2 ** Math.min(p.tries, 16), CONFIRM_REST_MAX_MS)) continue;
      due.push(p);
      if (due.length >= CONFIRM_PASS_ROUNDS) break;
    }
    const ws = [];
    for (const p of due) {
      p.askedMs = t; p.tries++;
      let c;
      try {
        const row = round.get(p.rid);
        const posted = row ? null : contractOf(p.rid, p.index);
        if (!row && !posted) continue;
        c = roster.committeeFor(p.rid, p.role, posted ? { posted } : {});
      } catch { continue; }
      if (!c || !c.ok) continue;
      const drawnKeys = c.drawn.map((e) => e.pubkey);
      ws.push({ t: { rid: p.rid }, ridHex: p.ridHex, role: p.role, index: p.index, drawnKeys, amDrawn: drawnKeys.some((k) => toHex(k) === me),
        others: endpointsOf(c.drawn, round.pubkey, endpointOf) });
    }
    if (!ws.length) return;
    const asks = new Map();
    for (const w of ws) for (const b of w.others) if (!rests(b)) (asks.get(b) || asks.set(b, new Set()).get(b)).add(w.ridHex);
    const answers = new Map();
    await Promise.all([...asks].map(async ([b, set]) => {
      const ids = [...set]; const got = {};
      for (let i = 0; i < ids.length; i += BATCH_ROUNDS) {
        const j = await getJson(b, `/seating-batch?rounds=${ids.slice(i, i + BATCH_ROUNDS).join(',')}`);
        if (!j || !j.rounds || typeof j.rounds !== 'object' || Array.isArray(j.rounds)) { answers.set(b, null); return; }   // kanban #8457
        for (const id of ids.slice(i, i + BATCH_ROUNDS)) if (Object.hasOwn(j.rounds, id)) got[id] = j.rounds[id];   // only what was asked
      }
      answers.set(b, got);
    }));
    if (stopped()) return;   // kanban #4784
    const spent = new Set();
    for (const w of ws) { try { confirmRead(w, answers, spent); } catch (e) { log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: ${e.message}`); } }
  }

  /** The old doors, one round at a time: for a node that has no GET /seating-batch. */
  // A TABLE'S CERTIFICATES THIS SEAT CANNOT EXCHANGE FOR (kanban #604: the 10-24 series reached the test host seats at 00:12Z, after their
  // tables' round 0 had started; they held no row of it, never asked for its certificate and answered the unseated draw): read from the
  // table's drawn seats once a minute until both stand, each checked by keepCert on round 0 built from the series (`contractOf`)
  async function askUnwritten() {
    const t = nowMs();
    // A SEATING OF A TABLE THIS SEAT MISSED (kanban #1020): it was down at the check-in, or the hand-out left it out. The newest is asked of the table's drawn seats.
    for (const [a, table] of tables) {
      // AN ENDED TABLE IS LET GO OF (kanban #4292, audit #4138 q93-longrun-census-1): the map kept every table since the start and each was asked
      // every pass for good (40 tables ended 30 days ago: 240 GET /seating a pass). A table whose latest round held started more than
      // TABLE_LATE_MS ago is dropped; index() takes it back if a newer round of it comes
      if (table.start + TABLE_LATE_MS < BigInt(t)) { tables.delete(a); continue; }
      // a table whose first certificate is still lacking is asked below; one this seat holds it for may still have no row of round 0, and is asked here
      if (table.from > BigInt(t) || SEATING_ROLES.some((role) => !certs.get(`${a}:${role}`)) || t - table.askedMs < TABLE_RESEAT_ASK_MS) continue;
      table.askedMs = t;
      await Promise.all(SEATING_ROLES.map(async (role) => {
        const c = roster.committeeFor(table.rid, role);
        if (!c.ok) return;
        // three of the drawn seats, others on the next pass
        const seats = endpointsOf(c.drawn, round.pubkey, endpointOf).filter((b) => !rests(b));
        const turn = Math.floor(t / TABLE_RESEAT_ASK_MS);
        await Promise.all(seats.filter((_, i) => (i + turn) % Math.max(1, Math.ceil(seats.length / 3)) === 0).map(async (b) => {
          const j = await getJson(b, `/seating?round=${a}&role=${role}&at=${toHex(table.rid)}`);
          if (!j || !j.cert || stopped()) return;   // kanban #4784
          // a check-in this seat never wrote is built from the series it holds, by the index the door names
          try { const d = decodeSeatingCertificate(fromHex(j.cert)); if (toHex(d.roundId) !== a && d.role === role) { const k = keepCert(d.roundId, role, fromHex(j.cert), { index: j.index }); if (!k.ok) log(`[seating] table ${a.slice(0, 16)} ${role}: its seating at round ${j.index} refused here: ${k.why}`); } } catch { /* says nothing */ }
        }));
      }));
      if (stopped()) return;   // kanban #4784: a closed seat reads, draws and writes no next table
    }
    for (const [a, u] of unwritten) {
      const lacking = SEATING_ROLES.filter((role) => !hasCert(u.rid, role));
      // asked for at most 3 h: a table nobody certified is not asked for all day
      if (!lacking.length || (!u.held && round.get(u.rid)) || t - u.sinceMs > 3 * 3600000) { unwritten.delete(a); continue; }
      if (u.held && t < u.closeMs) continue;     // its seating still open: the exchange above seats it
      if (t - u.askedMs < 60000) continue;
      u.askedMs = t;
      const posted = u.held ? null : contractOf(u.rid);
      if (!u.held && !posted) continue;
      // every lacking role and every drawn seat at once, a resting one left out (#791): the first certificate that checks is kept
      await Promise.all(lacking.map(async (role) => {
        const c = roster.committeeFor(u.rid, role, posted ? { posted } : {});
        if (!c.ok) return;
        await Promise.all(endpointsOf(c.drawn, round.pubkey, endpointOf).filter((b) => !rests(b)).map(async (b) => {
          const j = await getJson(b, `/seating?round=${a}&role=${role}`);
          const cert = hexOf(j && j.cert);   // kanban #2512: even-length hex only
          if (cert && !stopped() && !hasCert(u.rid, role)) { try { keepCert(u.rid, role, cert); } catch { /* says nothing */ } }
        }));
      }));
      if (stopped()) return;   // kanban #4784
    }
  }

  async function askOne(b, w) {
    const rid = w.ridHex;
    if (w.phase === PHASE.OPEN) { const got = await getJson(b, `/present?round=${rid}`); return got ? { presents: Array.isArray(got.presents) ? got.presents : [] } : null; }   // kanban #2512
    const c = await getJson(b, `/seating?round=${rid}&role=${w.role}`);
    const s = await getJson(b, `/seating-sig?round=${rid}&role=${w.role}`);
    return { cert: { [w.role]: c && c.cert ? c.cert : null }, sig: { [w.role]: s && s.signature ? s : null } };
  }

  /**
   * WHO ANSWERS, AMONG THE PRESENTS HELD (kanban #979, the owner 2026-11-02: "Wenn er nicht reagiert sollte er nicht als anwesend gezogen"; measured: an outside node sat in
   * 24 of 60 seated rounds with an advertised address nobody reaches, its PRESENT pushed out from behind it, so no reserve took its seat). A drawn node this seat failed to
   * reach UNANSWERED_TRIES times in a row, with no answer since, is not seated by this seat's first signature, and the next drawn node is. Never below the threshold: with
   * fewer than that left, the PRESENTs held stand as before. The PRESENT stays held, so if a member signs the seating with that node in it, the ordered rule above (#738)
   * brings this seat to it: one seat's bad line can cost a reserve, not a round.
   */
  const silentOf = (w) => new Set(w.c.drawn.filter((e) => toHex(e.pubkey) !== me && (failing.get(endpointsOf([e], null, endpointOf)[0]) || 0) >= UNANSWERED_TRIES).map((e) => toHex(e.pubkey)));
  function answeringOf(w, held) {
    const silent = silentOf(w);
    const left = held.filter((k) => !silent.has(k));
    return left.length >= receiptsNeeded(w.slots) ? left : held;
  }
  /**
   * THE SEATING A CHECK-IN ASKS FOR (kanban #1020), or null when the table stays as it is. A seated node leaves only if this seat holds no PRESENT of it AND failed to reach it
   * (#979), so a node that lives keeps its seat even on a build that sends no PRESENT for a later round. The rest keep theirs, the next drawn node that checked in and answers
   * takes the place, and the seats never shrink: with no reserve for a place, nothing changes, so the claim key is made again only for a real replacement.
   */
  function reseatingOf(w) {
    const prior = tableSeatingAt(w.t.checkIn.anchorHex, w.role, w.t.checkIn.index - 1);
    // A TABLE NO SEATING STANDS FOR (kanban #4593, measured 2026-12-14 05:00Z: the 12-14 RPS tables, their first round's seats split, held 18 PRESENTs at every
    // check-in and signed nothing): the check-in seats it as its first round would - the draw's first `slots` of the PRESENTs held that answer (§5A.7, "the
    // next check-in tries again")
    // AS RULED: #4892 c14779 (the next round whose start lead has not begun, the normal first seating, nothing of round 0 counted, retried at the next
    // check-in). A table's last round has no next check-in: it is seated again every 15 min while an attempt fits before its entry close (attemptOf,
    // #4900 c14820 Q1 as #5182 c15295 rules it). A seat-side liveness rule, no protocol version (#5108 c15289).
    if (!prior) {
      const heldList = db.prepare('SELECT node FROM seat_presents WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node);
      if (heldList.length < receiptsNeeded(w.slots)) return null;
      return seatedFrom({ drawn: w.drawnKeys, present: answeringOf(w, heldList), slots: w.slots });
    }
    const held = new Set(db.prepare('SELECT node FROM seat_presents WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node));
    const silent = silentOf(w);
    const gone = prior.filter((k) => !held.has(k) && silent.has(k));
    if (!gone.length) return null;
    const stay = prior.filter((k) => !gone.includes(k));
    const reserves = w.drawnKeys.map(toHex).filter((k) => !prior.includes(k) && held.has(k) && !silent.has(k)).slice(0, gone.length);
    if (reserves.length < gone.length) return null;
    const list = new Set([...stay, ...reserves]);
    return w.drawnKeys.filter((k) => list.has(toHex(k)));
  }
  /**
   * SHORT AT THE CLOSE (kanban #5854, RULED 2026-12-19): unsigned, no certificate, and fewer PRESENTs held by seating_close than the threshold - the seat
   * blind across the close. It has seen too little to sign: it reads the PRESENTs late (#738's late take, the tick below) and signs once it can.
   */
  function shortAtClose(w) {
    if (hasCert(w.t.rid, w.role) || mySignature(w.t.rid, w.role)) return false;
    let close = null; try { close = closeOf(w); } catch { return false; }
    const n = db.prepare('SELECT COUNT(*) AS n FROM seat_presents WHERE round_id = ? AND role = ? AND (received_ms IS NULL OR received_ms <= ?)').get(w.t.rid, w.role, close).n;
    return n < seatedThreshold(w.slots);
  }
  /**
   * ITS LATE FIRST SIGNATURE (kanban #5854, RULED 2026-12-19, §5A.7): as soon as it can sign a seating of at least the threshold, before the round's start
   * (an attempt's end, #4900) and never after entry close (#5206) - (i) the leading list (#4891 rule 2: signed by threshold - 1 other drawn members and
   * signable by its PRESENTs), so a late member joins the others instead of adding one more variant; else (ii) the seating of the PRESENTs it holds now, by
   * the normal rule. A late first signature is not #4891's one switch: after (ii) it may still switch once to the leading list (followLeading).
   */
  function signLateFirst(w, got = []) {
    const now = BigInt(Math.floor(nowMs()));
    if (now >= movesUntil(w) || now >= BigInt(w.t.contract.entryCloseMs)) return;
    const held = db.prepare('SELECT node FROM seat_presents WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node);
    const lead = leadingFrom(w, signedListsOf(w, got));
    if (lead) {
      if (!signSeatingOf(w, lead.list.map(fromHex), held, null)) return;
      db.prepare('INSERT OR IGNORE INTO seat_switched (round_id, role, seating) VALUES (?, ?, ?)').run(w.t.rid, w.role, lead.id);
      log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: late first signature - the leading seating of ${lead.list.length}, signed by ${lead.n} other drawn member(s) (kanban #5854)`);
      return;
    }
    const seated = w.t.checkIn ? reseatingOf(w) : seatedFrom({ drawn: w.drawnKeys, present: answeringOf(w, held), slots: w.slots });
    if (!seated || seated.length < seatedThreshold(w.slots) || !seated.some((k) => toHex(k) === me)) return;
    if (!signSeatingOf(w, seated, held)) return;
    log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: late first signature - the seating of ${seated.length} (${held.length} present of ${w.drawnKeys.length} drawn, kanban #5854)`);
  }
  /** At seating_close: the seated from the PRESENTs held, and this node's signature over that seating - once, if seated. */
  function signMine(w, got = []) {
    if (hasCert(w.t.rid, w.role)) return;
    if (mySignature(w.t.rid, w.role)) return;
    if (shortAtClose(w)) { signLateFirst(w, got); return; }
    const held = db.prepare('SELECT node FROM seat_presents WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node);
    const seated = w.t.checkIn ? reseatingOf(w) : seatedFrom({ drawn: w.drawnKeys, present: answeringOf(w, held), slots: w.slots });
    if (!seated) return;
    // NO SEATING BELOW THE THRESHOLD (kanban #5854, RULED 2026-12-19, measured 2026-12-19 00:00Z): a seat blind across the close signed, in its first tick
    // after it, the seating of the one PRESENT it held - its own - for 9 rounds. Such a seating opens no entries (seating.js verifySeating), and with no
    // other member in it no signature ever counts as #738's reason to move, so it never re-signed and every round it was drawn for stayed unseated
    if (seated.length < seatedThreshold(w.slots)) return;
    if (!seated.some((k) => toHex(k) === me)) return;
    if (!signSeatingOf(w, seated, held)) return;
    log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: signed the seating of ${seated.length} (${held.length} present of ${w.drawnKeys.length} drawn)`);
  }
  /** This node's signature over `seated` (and, for a 22 round, its SEEN of `held`): the one seat_signed names, kept with the others'. */
  // A 22 SIGNATURE BINDS ITS JUSTIFICATION (kanban #746, RULED 2026-10-28): over the seating and the hash of `justification` (of the
  // empty string for a first signature). It is written here before any door can hand it out, and a seat restarted mid-draw hands
  // out the one written - signMine and resign never sign a seating this node signed already, so no seating gets a second one.
  function signSeatingOf(w, seated, held, justification = null) {
    // NEVER BELOW THE THRESHOLD, by any path (kanban #5854, RULED 2026-12-19 point 1): a first signature, #738's re-sign, the silent or withheld step,
    // the leading list or a late join - a seating of fewer seats than the threshold can never stand (verifySeating) and would only spend the signature
    if (seated.length < seatedThreshold(w.slots)) return false;
    const id = toHex(seatingId({ roundId: w.t.rid, role: w.role, seated }));
    // A SIGNATURE OVER A SEATING DOES NOT EXPIRE (kanban #5860, RULED 2026-12-19 c16974 (a)): a step to a seating this node signed already makes no new
    // signature - that one is its current one again (#738's "never back to S" forbids MAKING a new signature for an earlier S; none is made). Measured in
    // the 12-19 replay: a member that moved B -> A by #738 had its silent step point back at B and logged 'that seating is signed already' every tick while
    // its current signature stayed A, so the reserve never read every other member on B and no certificate formed. The step is a success, not an error
    const had = db.prepare('SELECT signature, justification FROM seat_sigs WHERE round_id = ? AND role = ? AND seating = ? AND node = ?').get(w.t.rid, w.role, id, me);
    if (had) {
      const list = seated.map(toHex);
      const cur = db.prepare('SELECT seated FROM seat_signed WHERE round_id = ? AND role = ?').get(w.t.rid, w.role);
      if (cur && cur.seated === JSON.stringify(list)) return false;   // its current one already: no step at all
      db.prepare('INSERT INTO seat_signed (round_id, role, seated, signature, justification) VALUES (?, ?, ?, ?, ?) ON CONFLICT (round_id, role) DO UPDATE SET seated = excluded.seated, signature = excluded.signature, justification = excluded.justification')
        .run(w.t.rid, w.role, JSON.stringify(list), had.signature, had.justification ?? null);
      rememberSeating(w.t.rid, w.role, id, list);
      signedAt.set(`${w.ridHex}:${w.role}`, nowMs());
      db.prepare('INSERT INTO seat_signed_at (round_id, role, at) VALUES (?, ?, ?) ON CONFLICT (round_id, role) DO UPDATE SET at = excluded.at').run(w.t.rid, w.role, nowMs());
      log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: back on the seating of ${list.length} it signed already - its signature over it stands, none new (kanban #5860)`);
      return 'again';
    }
    // WITH ITS SEATING SIGNATURE, ITS slash_presig (5A.3B, kanban #972), or neither
    if (!presignMine(w.t.rid, w.t.contract)) { log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: not signed: the round's holds cannot be read yet`); return false; }
    if (closed(w.t.contract)) return false;   // after entry close nothing is signed, by any path (kanban #5211): read here, as the checks before it take their time
    const sig = seatingListsPresent(w.t.contract) ? signSeatingBound({ roundId: w.t.rid, role: w.role, seated }, sign, justification) : signSeating({ roundId: w.t.rid, role: w.role, seated }, sign);
    const list = seated.map(toHex);
    db.prepare('INSERT INTO seat_signed (round_id, role, seated, signature, justification) VALUES (?, ?, ?, ?, ?) ON CONFLICT (round_id, role) DO UPDATE SET seated = excluded.seated, signature = excluded.signature, justification = excluded.justification')
      .run(w.t.rid, w.role, JSON.stringify(list), sig, justification);
    rememberSeating(w.t.rid, w.role, id, list);
    signedAt.set(`${w.ridHex}:${w.role}`, nowMs());   // a withholder of this seating is counted from now (kanban #1509)
    db.prepare('INSERT OR IGNORE INTO seat_sigs (round_id, role, seating, node, signature, justification, seated, signed_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(w.t.rid, w.role, id, me, sig, justification, JSON.stringify(list), nowMs());
    // A 22 ROUND: WHO WAS PRESENT, signed with it (kanban #727) - every PRESENT held at the close (the table takes none after it, but
    // at a seat whose first seating can never stand, kanban #738), and the round's census's absent
    if (seatingListsPresent(w.t.contract)) {
      const present = [...new Set(seenOfHeld(held, starts.get(w.ridHex) || w.t))].sort(), leftOut = [...new Set(leftOutHex(w.t.rid))].sort();   // kanban #3932: only the reached
      const seenSig = signSeen({ roundId: w.t.rid, role: w.role, seating: fromHex(id), present, leftOut }, sign);
      db.prepare('INSERT OR IGNORE INTO seat_seen (round_id, role, seating, node, present, left_out, signature) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(w.t.rid, w.role, id, me, JSON.stringify(present), JSON.stringify(leftOut), seenSig);
    }
    // kept in the store (kanban #2501): a restart no longer starts WITHHELD_SIG_MS again, so a restarted seat does not move 30 s after the others
    db.prepare('INSERT INTO seat_signed_at (round_id, role, at) VALUES (?, ?, ?) ON CONFLICT (round_id, role) DO UPDATE SET at = excluded.at').run(w.t.rid, w.role, nowMs());
    return true;
  }

  // ONE OVERLOADED SEAT SIGNED A SMALLER SEATING AND NO CERTIFICATE FORMED (kanban #738, measured 2026-10-27 23:30Z, Up/Down round
  // d77b3d03, 9 drawn for 7 seats): six seats signed the seating of 7 (8 present of 9 drawn), the overloaded one the seating of 5 (5
  // present) - it held only 5 PRESENTs at its close and signed once, for good. The seating of 7 needs its signature and never got it;
  // no certificate, GET /seating 404 everywhere, the round unseated and without entries.
  //
  // A SEAT SIGNS A SECOND SEATING ONLY WHEN ITS FIRST CAN NEVER STAND. Seatings are ordered: S comes before T (seatingBefore) when T
  // seats at least as many and its i-th seated ranks no lower in the draw than S's i-th, for every i of S - the seating of a superset
  // of the PRESENTs comes after the seating of the subset. A seat signs again only (1) when a member of its seating S other than
  // itself signed a seating T that does not come before S, (2) the seating S' of the PRESENTs it holds now, which comes after S, (3)
  // when it is in S', (4) when another node signed S' already, and (5) while no certificate stands here. Every honest seat's
  // signatures then come one after another in that order; the first seat to leave S saw a member that had never signed S and from
  // T can only go on to seatings after T - never to S. So S never completes, at most one certificate stands, and no two can prove
  // equivocation against an honest seat.
  //
  // BUT A BYZANTINE MEMBER CAN COMPLETE S (kanban #738, RULED 2026-10-28: no rule may ever slash an honest seat): it signs T, the
  // honest seats leave S, then it signs S as well, and S and S' both complete with the honest seats in both. So in a 22 round the
  // second signature carries its justification - the member's signed T and the hash that signature binds - bound in the signature
  // itself (kanban #746), kept with every copy of it and carried in the certificate; a peer counts no second signature without one;
  // and a proof by two certificates does not stand against a node whose signatures bind a chain between them (seating.js
  // seatingEquivocation). The member is proved against by its two signatures, over T and over S.
  const rankOf = (w) => w.rank || (w.rank = new Map(w.drawnKeys.map((k, i) => [toHex(k), i])));
  /** Does seating `a` come before seating `b` (node keys hex, both in score order) in this round's draw? */
  const seatingBefore = (w, a, b) => comesBefore(rankOf(w), a, b);
  // A MEMBER THAT ANSWERS BUT NEVER SIGNS (kanban #1509, wf1489 r1 census-1): a drawn seat that hands out its PRESENT and answers every read, with its seating
  // signature always null, is never silent (#979) and signs no other seating (#738), so every honest seat waited for it until the start - no certificate, no
  // entries, one free seat voiding every round it was drawn into. Below protocol 22, a member of this node's seating of whom no signature over any seating is
  // held WITHHELD_SIG_MS after this node signed it withholds: the seating can never stand without it, and the seats move on to the seating of the PRESENTs held
  // less the withholders (resign), never below the threshold; the reserve it takes in signs once every other member did (joinLate everyOther). From protocol 22
  // a second signature must carry its justification, and the silent step (#1332) is that rule: nothing here.
  const signedAt = new Map();     // `${ridHex}:${role}` -> when this node signed its present seating (ms; first seen after a restart)
  function withholdersOf(w) {
    if (seatingListsPresent(w.t.contract)) return [];
    const signed = mySignature(w.t.rid, w.role);
    if (!signed) return [];
    const key = `${w.ridHex}:${w.role}`;
    if (!signedAt.has(key)) {
      const r = db.prepare('SELECT at FROM seat_signed_at WHERE round_id = ? AND role = ?').get(w.t.rid, w.role);
      const at = r ? Number(r.at) : nowMs();
      signedAt.set(key, at);
      if (!r) db.prepare('INSERT OR IGNORE INTO seat_signed_at (round_id, role, at) VALUES (?, ?, ?)').run(w.t.rid, w.role, at);
    }
    if (nowMs() < signedAt.get(key) + WITHHELD_SIG_MS) return [];
    // ONLY A SEATING BEFORE THIS ONE IS NO SIGNATURE (kanban #1609, wf1489 r4 gossip-1): a member that hands out a valid signature over a smaller seating
    // that comes before this node's in #738's order - the first 5 drawn, itself among them - was not a withholder here and set off no re-sign either (a
    // seating before ours is the one #738 expects it to leave), so it never moved and the round stood uncertified to its start, the #1509 effect again. A
    // member counts as signing only by a signature over this node's seating or over one not before it; one known to come before it, WITHHELD_SIG_MS on,
    // withholds. A seating not known here, in memory or in seat_seatings, does not count (kanban #2140).
    const id = toHex(seatingId({ roundId: w.t.rid, role: w.role, seated: signed.seated.map(fromHex) }));
    const held = new Set(db.prepare('SELECT node FROM seat_presents WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node));
    const left = withheldOf(w);
    const signs = (k) => db.prepare('SELECT seating FROM seat_sigs WHERE round_id = ? AND role = ? AND node = ?').all(w.t.rid, w.role, k).some((r) => {
      if (r.seating === id) return true;
      // from the store after a restart too; an unknown seating does not count (kanban #2140, #2298, wf1489 a44 refute-3). AND ONLY OVER A SEATING
      // THE SEATS CAN MEET ON (kanban #2140, #2208): one that seats a drawn node no honest seat holds a PRESENT of (one dead above the reserve)
      // set off #738 but left resign nothing to move to; one that seats a member this node left for withholding is one it never goes back to
      const other = seatingOf(w, r.seating);
      return !!other && !seatingBefore(w, other, signed.seated) && other.every((x) => held.has(x) && !left.has(x));
    });
    // A MEMBER THE OTHERS LEFT FOR WITHHOLDING, THOUGH IT SIGNED THIS SEATING LATE (kanban #2501, wf1489 a44 refute-3 s2, after #1609/#1707): the #1609 withholder
    // signs the seating before ours until a few honest members have left it (#1509) and re-signed without it, then signs ours. A seat whose timer ran a tick
    // later held every member's signature over ours - the movers' first ones are kept - and certified it; the movers refuse that certificate (#1707) and theirs
    // never completed: 3 of 8 honest seats held the standing seating's certificate, below receiptsNeeded(7). Such a member is a withholder here too: it signed a
    // seating before ours (the #1609 signal), and at least two other members of ours signed the seating that leaves it out and takes in only reserves ranked
    // below every member (the pair an honest #1509 move makes, #1707) - so this seat moves with them instead of completing the seating they left. Two, not one:
    // a single member cannot drop another this way; and a member that signed nothing before ours is never dropped by others' signatures.
    const mine = signed.seated;
    const before = (k) => db.prepare('SELECT seating FROM seat_sigs WHERE round_id = ? AND role = ? AND node = ?').all(w.t.rid, w.role, k)
      .some((r) => { const o = r.seating === id ? null : seatingOf(w, r.seating); return !!o && seatingBefore(w, o, mine); });
    const droppedBy = new Map();     // member -> the other members that signed a seating leaving it out
    // ONLY A MEMBER THAT SIGNED OURS TOO DROPS ANOTHER (kanban #4179, audit #1489 q90 collusion-census-2): the #2501 movers signed ours first and then the seating
    // without the withholder. Two colluding members that never signed ours but signed ours less an honest member counted as its droppers; that member's own
    // honest #1509 move (a seating before ours) made it 'dropped', the later seats saw too few left and stayed, and no certificate formed - the round void.
    for (const r of db.prepare('SELECT node, seating FROM seat_sigs WHERE round_id = ? AND role = ? AND seating != ? AND node != ?').all(w.t.rid, w.role, id, me)) {
      if (!mine.includes(r.node) || !signs(r.node)) continue;
      const other = seatingOf(w, r.seating);
      if (!other || !other.includes(me) || !other.includes(r.node) || !other.every((x) => held.has(x) && !left.has(x)) || !leavesFor(rankOf(w), mine, other)) continue;
      for (const g of mine) if (!other.includes(g)) (droppedBy.get(g) || droppedBy.set(g, new Set()).get(g)).add(r.node);
    }
    const dropped = (k) => (droppedBy.get(k) || new Set()).size >= 2 && before(k);
    return mine.filter((k) => k !== me && (!signs(k) || dropped(k)));
  }
  // THE WITHHOLDERS THIS NODE LEFT A SEATING FOR, kept for the round and role (kanban #1887, #1921, #1965, wf1489 v1 refute-17-s2 of #1509). Only the members of the
  // present seating counted as withholders before: after the move to S' (S less the withholder, the reserve in) the honest members' own older signatures over S - S
  // does not come before S' - made S' 'never stand' in #738's check, and resign() took them back to S, which seats the withholder again. A second withholder (a
  // colluding first reserve), a reserve that crashed after the close, or an honest reserve on a slow tick swung the seats S <-> S' every 30 s and voided the round.
  // Now every withholder this node moved away from (seat_withheld, #1707) is left out for good: no candidate of resign() seats one, and a signature over a
  // seating that seats one is no reason in #738's check to move - such a seating can never stand.
  const withheldOf = (w) => new Set(db.prepare('SELECT node FROM seat_withheld WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node));
  const seatsWithheld = (list, withheld) => list.some((k) => withheld.has(k));
  /** The member of this node's seating that signed a seating not before it, and that seating's id (kanban #738), or null while it may still stand. */
  function canNeverStand(w, { late = false } = {}) {
    if (hasCert(w.t.rid, w.role)) return null;
    const signed = mySignature(w.t.rid, w.role);
    if (!signed) return null;
    const known = withheldOf(w);   // kanban #1887
    const id = toHex(seatingId({ roundId: w.t.rid, role: w.role, seated: signed.seated.map(fromHex) }));
    // A SEATING THIS NODE LEFT FOR A WITHHOLDER is no reason to move (kanban #2208, wf1489 a44 refute-3): one honest seat ticking 10-20 s behind the others
    // (#803's long ticks) still signed the seating with the withholder in it after the others had left it; that seating does not come before theirs, so
    // #738 sent them back to it, and the two halves swapped seatings until the start. A seat never goes back to a seating that seats a member it left.
    // AND BELOW PROTOCOL 22 A SEATING THE SEATS CANNOT MEET ON IS NONE EITHER (kanban #2140, wf1489 a44 refute-3): a signature over a later seating that
    // seats a drawn node whose PRESENT this node does not hold (one dead above the reserve) named a #738 move that resign could never make - no candidate
    // seats it - and the round stood uncertified. Such a signer is judged by withholdersOf instead, which counts no signature over that seating
    // (kanban #3919: not for the late take below the close - `late` - since the PRESENTs of such a seating are what this node reads late, kanban #738)
    const presentsHeld = seatingListsPresent(w.t.contract) || late ? null
      : new Set(db.prepare('SELECT node FROM seat_presents WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node));
    for (const r of db.prepare('SELECT node, seating FROM seat_sigs WHERE round_id = ? AND role = ? AND seating != ? AND node != ?').all(w.t.rid, w.role, id, me)) {
      if (!signed.seated.includes(r.node)) continue;
      const other = seatingOf(w, r.seating);   // from the store after a restart too (kanban #2140)
      if (other && presentsHeld && !other.every((k) => presentsHeld.has(k))) continue;
      // a seating that seats a withholder this node left (kanban #1887, #1921, #1965): never a reason to move, it can never stand
      if (other && !seatsWithheld(other, known) && !seatingBefore(w, other, signed.seated)) return { node: r.node, seating: r.seating, seated: other };
    }
    // A SILENT MEMBER (§5A.7 RULED 2026-11-07, kanban #1314/#1332): a member of this node's seating that signed nothing for it by seating_close + Δ
    // (20 s) does not hold the round - in a 22 round, where this node's own signed SEEN of that seating attests the member was present
    let close = null; try { close = closeOf(w); } catch { close = null; }
    if (seatingListsPresent(w.t.contract) && signed.seen && Number.isFinite(close) && nowMs() >= close + silentAfterMs) {
      // OR HANDED ITS SIGNATURE WITHOUT A SEEN A CERTIFICATE CAN CARRY (kanban #6174): certify() waits for both, so a member that withheld its SEEN alone
      // was never silent, never complete, and the round stood without its seats
      const holds = (table, k) => !!db.prepare(`SELECT 1 FROM ${table} WHERE round_id = ? AND role = ? AND seating = ? AND node = ?`).get(w.t.rid, w.role, id, k);
      const silent = signed.seated.filter((k) => k !== me && !(holds('seat_sigs', k) && holds('seat_seen', k)) && (signed.seen.present || []).includes(k));
      if (silent.length) return { node: silent[0], silent, seating: id, seated: signed.seated };
    }
    // A MEMBER THAT WITHHOLDS ITS SIGNATURE (kanban #1509), below protocol 22
    const withheld = withholdersOf(w);
    return withheld.length ? { node: withheld[0], withheld, seating: id, seated: signed.seated } : null;
  }
  /**
   * THE LEADING LIST (kanban #4891, RULED 2026-12-14 - measured 12-14 01:10Z: a table's seats signed 6 + 1 + 1 + 1, and the six's list never gathered
   * the seventh signature). Before the round starts, a member holding a list L that at least threshold - 1 OTHER drawn members signed, L not its own,
   * signs L - whether or not L comes after its own seating - when (2) it could sign L itself: every member L seats is drawn and its PRESENT is held
   * here now (late is fine), and L leaves out no drawn member whose PRESENT was held here by seating close + grace and that ranks above a member L
   * seats (L's seated are the top of the draw among the PRESENTs in time, as any seating is); (3) once per seating: of two lists, the one more
   * nodes signed, on a tie the lower list hash. No justification rides along (the signature bytes are unchanged; a seat on older code just does not
   * switch). -> whether it signed
   */
  function followLeading(w) {
    if (hasCert(w.t.rid, w.role)) return false;
    if (db.prepare('SELECT 1 FROM seat_switched WHERE round_id = ? AND role = ?').get(w.t.rid, w.role)) return false;
    if (db.prepare('SELECT 1 FROM seat_moved WHERE round_id = ? AND role = ?').get(w.t.rid, w.role)) return false;
    if (BigInt(Math.floor(nowMs())) >= movesUntil(w)) return false;   // an attempt's end (kanban #4900)
    const signed = mySignature(w.t.rid, w.role);
    if (!signed) return false;
    const myId = toHex(seatingId({ roundId: w.t.rid, role: w.role, seated: signed.seated.map(fromHex) }));
    const best = leadingOf(w, myId);
    if (!best) return false;
    const held = db.prepare('SELECT node FROM seat_presents WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node);
    const did = signSeatingOf(w, best.list.map(fromHex), held, null);
    if (!did) return false;
    db.prepare('INSERT OR IGNORE INTO seat_switched (round_id, role, seating) VALUES (?, ?, ?)').run(w.t.rid, w.role, best.id);
    if (did !== 'again') log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: followed the leading seating of ${best.list.length}, signed by ${best.n} other drawn member(s) (kanban #4891)`);
    return true;
  }
  /** The leading list (#4891 rule 2) other than `myId`, from the signatures held, this node could sign now: { id, list, n } or null. */
  function leadingOf(w, myId) {
    const rank = rankOf(w), cands = new Map();
    for (const r of db.prepare('SELECT DISTINCT seating FROM seat_sigs WHERE round_id = ? AND role = ? AND node != ?').all(w.t.rid, w.role, me)) {
      if (r.seating === myId) continue;
      const list = seatingOf(w, r.seating);
      if (!list) continue;
      const n = db.prepare('SELECT node FROM seat_sigs WHERE round_id = ? AND role = ? AND seating = ? AND node != ?').all(w.t.rid, w.role, r.seating, me)
        .filter((x) => rank.has(x.node)).length;
      cands.set(r.seating, { list, n });
    }
    return leadingFrom(w, cands);
  }
  /** Of candidate lists (id -> { list, n other drawn signers }), the leading one this node could sign now (#4891 rule 2) - never one below the threshold (kanban #5854). */
  function leadingFrom(w, cands) {
    const rank = rankOf(w), threshold = receiptsNeeded(w.slots);
    const rows = db.prepare('SELECT node, received_ms FROM seat_presents WHERE round_id = ? AND role = ?').all(w.t.rid, w.role);
    const heldNow = new Set(rows.map((r) => r.node));
    let close = null; try { close = closeOf(w); } catch { close = null; }
    const inTime = new Set(rows.filter((r) => r.received_ms == null || !Number.isFinite(close) || Number(r.received_ms) <= close + silentAfterMs).map((r) => r.node));
    let best = null;
    for (const [id, { list, n }] of cands) {
      if (!list.includes(me) || list.length > w.slots || list.length < seatedThreshold(w.slots)) continue;
      if (!list.every((k) => rank.has(k) && heldNow.has(k))) continue;
      const lowest = Math.max(...list.map((k) => rank.get(k)));
      if ([...inTime].some((k) => rank.has(k) && !list.includes(k) && rank.get(k) < lowest)) continue;
      if (n < threshold - 1) continue;
      if (leadsSeating({ id, n }, best)) best = { id, list, n };
    }
    return best;
  }
  /** The other drawn members' signatures this unsigned node read this tick (`got`), checked as joinLate checks them: id -> { list, n }. */
  function signedListsOf(w, got) {
    const r = rankOf(w), by = new Map();
    for (const g of got) {
      if (!g || !g.signature || !Array.isArray(g.seated) || !g.node) continue;
      const node = String(g.node).toLowerCase();
      let list; try { list = g.seated.map((k) => String(k).toLowerCase()); } catch { continue; }
      if (node === me || !r.has(node) || !list.includes(node) || !list.every((k, i) => r.has(k) && (i === 0 || r.get(list[i - 1]) < r.get(k)))) continue;
      const id = toHex(seatingId({ roundId: w.t.rid, role: w.role, seated: list.map(fromHex) }));
      let good = false;
      try {
        const signedId = seatingListsPresent(w.t.contract) ? seatingSignedId({ roundId: w.t.rid, role: w.role, seated: list.map(fromHex) }, justificationHash(asCarried(w, g.justification))) : fromHex(id);
        good = verify(fromHex(g.signature), signedId, fromHex(node));
      } catch { good = false; }
      if (!good) continue;
      const e = by.get(id) || by.set(id, { list, n: 0, by: new Set() }).get(id); if (!e.by.has(node)) { e.by.add(node); e.n++; }
    }
    return by;
  }

  /** This node's second seating, when its first can never stand (kanban #738): the rule above. */
  /** This node re-signed under #738 (resign, past a silent or a withholding member): from now on it follows no leading list (kanban #4891 rule 3, #5100). */
  const markMoved = (w) => db.prepare('INSERT OR IGNORE INTO seat_moved (round_id, role) VALUES (?, ?)').run(w.t.rid, w.role);
  function resign(w) {
    // ONCE (kanban #4891 rule 3): a member that followed the leading list moves no further
    if (db.prepare('SELECT 1 FROM seat_switched WHERE round_id = ? AND role = ?').get(w.t.rid, w.role)) return;
    // A CHECK-IN SIGNS A SECOND SEATING LIKE ANY ROUND (kanban #4593, §5A.7: the check-in's seats sign "under every rule below", #738's among them). It returned
    // here before (kanban #1020: "a check-in that does not meet leaves the table as it is, and the next one tries again"), so two lists signed at a check-in
    // met at none: measured 2026-12-14 00:15Z-01:10Z, the 12-14 RPS tables stayed unseated through four check-ins. A check-in that still does not meet
    // leaves the table as it is, and the next one tries again.
    const past = pastGrace(w);
    if (past && stepPast(w, past)) return;
    const never = canNeverStand(w);
    if (!never || never.silent) return;
    const member = never.node;
    const signed = mySignature(w.t.rid, w.role);
    const held = db.prepare('SELECT node FROM seat_presents WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node);
    if (never.withheld) return resignPastWithheld(w, signed, held, never);
    // THE SEATING TO GO TO (kanban #1119, measured on the live seats' stores for Up/Down b3f22953, 2026-11-04 10:28Z): six seats signed the seating of the
    // PRESENTs held less the dead node b36828 (#979); seat 438af56f had also failed to reach c6d5d34b and signed without both. Its re-sign took the seating of
    // all the PRESENTs it held - the dead node in again - which nobody signed, so it never moved and no certificate formed. Now the seating of the PRESENTs
    // held is one candidate, and every seating another node signed whose seated this node holds PRESENTs of is another; each must meet the rule as before
    // (it comes after this node's seating, seats this node, another node signed it), and of those the one most nodes signed is taken, by id on a tie.
    const heldSet = new Set(held);
    const candidates = new Map();      // seating id -> seated (hex, score order)
    // never back to a withholder this node left (kanban #1887, #1921, #1965): the PRESENTs held less them, while they still fill the threshold
    const known = withheldOf(w);
    const heldLess = held.filter((k) => !known.has(k));
    const own = seatedFrom({ drawn: w.drawnKeys, present: known.size && heldLess.length >= receiptsNeeded(w.slots) ? heldLess : held, slots: w.slots }).map(toHex);
    candidates.set(toHex(seatingId({ roundId: w.t.rid, role: w.role, seated: own.map(fromHex) })), own);
    for (const r of db.prepare('SELECT DISTINCT seating FROM seat_sigs WHERE round_id = ? AND role = ? AND node != ?').all(w.t.rid, w.role, me)) {
      const other = seatingOf(w, r.seating);
      if (other && other.every((k) => heldSet.has(k))) candidates.set(r.seating, other);
    }
    let best = null;
    for (const [id, list] of candidates) {
      if (!list.includes(me) || seatsWithheld(list, known) || !seatingBefore(w, signed.seated, list)) continue;   // kanban #1887
      if (past && (past.mine.has(id) || list.some((k) => past.gone.has(k)))) continue;   // kanban #6984
      const n = db.prepare('SELECT COUNT(*) AS n FROM seat_sigs WHERE round_id = ? AND role = ? AND seating = ? AND node != ?').get(w.t.rid, w.role, id, me).n;
      if (!n) continue;
      if (leadsSeating({ id, n }, best)) best = { id, list, n };
    }
    if (!best) return;
    const list = best.list;
    const seated = list.map(fromHex);
    // A 22 ROUND: THE SECOND SIGNATURE CARRIES WHY (kanban #738, RULED 2026-10-28) - the member's signed seating that does not come
    // before the first, and the hash the member's signature binds (kanban #746: the member's own reasons are its own to present);
    // no justification, no second signature. AND THE STEPS BEFORE (kanban #744): when its signature over the seating it leaves was
    // itself a second one, that signature and the justification it binds ride along, so this node's whole chain of departures is
    // in its last signature, and the signature binds it. More than JUSTIFICATION_DEPTH steps in all: it signs nothing.
    let justification = null;
    if (seatingListsPresent(w.t.contract)) {
      const row = db.prepare('SELECT signature, justification FROM seat_sigs WHERE round_id = ? AND role = ? AND seating = ? AND node = ?').get(w.t.rid, w.role, never.seating, member);
      if (!row) return;
      const of = signed.seated.map(fromHex);
      let before = null;
      try { before = signed.justification ? decodeJustification(fromHex(signed.justification)) : null; } catch { return; }
      const j = { of, seated: never.seated.map(fromHex), member: fromHex(member), signature: new Uint8Array(row.signature),
        bound: justificationHash(row.justification ? new Uint8Array(row.justification) : null),
        ...(before ? { prior: { signature: fromHex(signed.signature), justification: before } } : {}) };
      if (justificationSteps(j) > JUSTIFICATION_DEPTH) {
        log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: no second signature - its justification would carry ${justificationSteps(j)} steps, more than ${JUSTIFICATION_DEPTH}`);
        return;
      }
      justification = encodeJustification(j);
    }
    const did = signSeatingOf(w, seated, held, justification);
    if (!did) return;
    markMoved(w);
    if (did !== 'again') log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: re-signed the seating of ${list.length} (member ${member.slice(0, 8)} signed another; the seating of ${signed.seated.length} can never stand)`);
  }

  /** Protocol 22 on: is it seating_close + Δ or later, when a silent member may be left? */
  function graceOver(w) {
    if (!seatingListsPresent(w.t.contract)) return false;
    try { return nowMs() >= closeOf(w) + silentAfterMs; } catch { return false; }
  }
  /**
   * PAST THE MEMBERS THAT DO NOT SIGN (§5A.7, kanban #1332), protocol 22 on, from seating_close + Δ. Until #6984 a seat asked for a silent member only while
   * no member had signed a seating not before its own (#738): one bad signature over a seating nobody can go to, or the others' first signatures after a step
   * past a silent member, kept it from leaving a member the rule lets it leave.
   *
   * WHICH SEATING, FROM THE SIGNATURES HELD ALONE, worked out anew each time: from the highest seating this node signed, less every member whose signature
   * with its SEEN it lacks, on to the seating of the PRESENTs left, for as long as that is one its members had SILENT_STEP_MS to sign: from this node's signature
   * over it, and past the first also from the moment the one before could be left, since the others had no reason to sign it sooner (#5860's replay: a seat that
   * had signed the second one at the close left two honest members in the tick they signed it). The first, signed late but before the grace ended, is left for a
   * member that signed nothing at all: a dead one another member's signature brought in. A signature that comes late takes its member back in, and seats that
   * hold the same signatures reach the same seating (relayOf hands them on).
   * WHO IS NOT LEFT: a reserve that waits for a missing member ranked above it (joinLate), or whose last such member signed less than SILENT_STEP_MS ago; and
   * past the first step nobody once more would be left in all than a seating can lack - so many silent at once is a cut line, and the first seating, signed by
   * all of them, is whole when it heals.
   * -> null before the grace ends; else { to: the seating or null when too few are left, gone: the members left on the way,
   *    omitted: those its first seating left out already, mine, lacking }
   */
  function pastGrace(w) {
    if (!graceOver(w) || hasCert(w.t.rid, w.role)) return null;
    const end = closeOf(w) + silentAfterMs;
    const rows = (table) => db.prepare(`SELECT * FROM ${table} WHERE round_id = ? AND role = ?`).all(w.t.rid, w.role);
    const signatures = rows('seat_sigs'), seens = rows('seat_seen'), rank = rankOf(w);
    const signed = new Set(signatures.map((r) => `${r.seating}:${r.node}`)), seen = new Map(seens.map((r) => [`${r.seating}:${r.node}`, r]));
    const signers = new Set(signatures.map((r) => r.node)), keptAt = new Map(signatures.map((r) => [`${r.seating}:${r.node}`, Number(r.signed_ms || 0)]));
    const lacking = ({ id, list }) => list.filter((k) => k !== me && !(signed.has(`${id}:${k}`) && seen.has(`${id}:${k}`)));
    const mine = new Map(signatures.filter((r) => r.node === me).map((r) => [r.seating, { id: r.seating, list: seatingOf(w, r.seating), signature: new Uint8Array(r.signature),
      justification: r.justification ? decodeJustification(new Uint8Array(r.justification)) : null, seen: seen.get(`${r.seating}:${me}`), at: Number(r.signed_ms || 0) }])
      .filter(([, x]) => x.list));
    if (!mine.size) return null;
    // every PRESENT held, whenever it came: one that reached some seats alone before the close is read late by the others (tick), so all count the same
    const held = rows('seat_presents').map((r) => r.node).filter((k) => rank.has(k));
    const higher = (a, b) => b.list.length - a.list.length || a.list.map((k, i) => rank.get(k) - rank.get(b.list[i])).find((d) => d) || 0;
    const seating = (list) => ({ id: toHex(seatingId({ roundId: w.t.rid, role: w.role, seated: list.map(fromHex) })), list });
    const first = [...mine.values()].sort(higher)[0], members = new Set(seatedFrom({ drawn: w.drawnKeys, present: held, slots: w.slots }).map(toHex));
    let to = first, since = end - SILENT_STEP_MS;
    const last = rank.get(to.list.at(-1));
    const omitted = new Set(held.filter((k) => rank.get(k) < last && !to.list.includes(k)));
    let gone = omitted;
    for (;;) {
      const own = mine.get(to.id), until = own ? Math.max(own.at, since) + SILENT_STEP_MS : Infinity, waited = nowMs() >= until;
      const early = to === first && own.at < end, missing = waited || early ? lacking(to) : [];
      const above = (k) => to.list.filter((m) => m !== me && rank.get(m) < rank.get(k));
      const waits = (k) => above(k).some((m) => missing.includes(m) || nowMs() < (keptAt.get(`${to.id}:${m}`) || 0) + SILENT_STEP_MS);
      const lacks = missing.filter((k) => (waited || !signers.has(k)) && (members.has(k) || !waits(k)));
      const less = new Set([...gone, ...lacks]);
      if (!lacks.length || (to !== first && less.size - omitted.size > w.slots - seatedThreshold(w.slots))) return { to, gone, omitted, mine, lacking };
      const list = seatedFrom({ drawn: w.drawnKeys, present: held.filter((k) => !less.has(k)), slots: w.slots }).map(toHex);
      if (!list.includes(me) || list.length < seatedThreshold(w.slots)) return { to: null, gone, omitted, mine, lacking };
      since = early && !lacks.some((k) => signers.has(k)) ? end : until; gone = less; to = seating(list);
    }
  }
  /**
   * THE STEP pastGrace NAMES. A seating that threshold - 1 others signed goes before one still incomplete, so a seat whose view differs joins the others at once;
   * where too few are left, the one most signed. None seats a member left on the way; but one this node's first seating left out, which says no more than that
   * its own line to that member failed (#979), is no reason against a seating threshold - 1 others signed: a reserve that had signed so stood alone, and the
   * others left it. -> whether this node's seating is settled for this tick
   */
  function stepPast(w, { to, gone, omitted, mine, lacking }) {
    if (to && mine.has(to.id) && !lacking(to).length) { takeUp(w, to, { mine, lacking }); return true; }
    const held = new Set(db.prepare('SELECT node FROM seat_presents WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node));
    let led = null, most = null;
    for (const { seating: id, n } of db.prepare('SELECT seating, COUNT(*) AS n FROM seat_sigs WHERE round_id = ? AND role = ? GROUP BY seating').all(w.t.rid, w.role)) {
      const list = seatingOf(w, id);
      const x = { id, list, n: Number(n) }, leads = x.n - Number(mine.has(id)) >= receiptsNeeded(w.slots) - 1;
      if (!list || !list.includes(me) || list.length < seatedThreshold(w.slots) || !list.every((k) => held.has(k) && (!gone.has(k) || (leads && omitted.has(k))))) continue;
      if (!mine.has(id) && !silentStep(w, list, { mine, lacking })) continue;
      if (!mine.has(id) && leads && leadsSeating(x, led)) led = x;
      if (leadsSeating(x, most)) most = x;
    }
    const next = led || to || most;
    return !!next && takeUp(w, next, { mine, lacking });
  }
  /** Makes `next` this node's seating: signed with its silent step, or its signature taken up again (kanban #5860). -> whether it did */
  function takeUp(w, next, { mine, lacking }) {
    const was = mySignature(w.t.rid, w.role).seated;
    const why = mine.has(next.id) ? null : silentStep(w, next.list, { mine, lacking });
    if (!mine.has(next.id) && !why) return false;
    const held = db.prepare('SELECT node FROM seat_presents WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node);
    const did = signSeatingOf(w, next.list.map(fromHex), held, why);
    if (!did) return false;
    markMoved(w);
    const left = was.filter((k) => !next.list.includes(k));
    if (did !== 'again') log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: re-signed the seating of ${next.list.length} past ${left.length} member(s) ${left.map((k) => k.slice(0, 8)).join(', ')} (no signature with its SEEN by close + ${silentAfterMs / 1000} s)`);
    return true;
  }
  /**
   * WHY THIS NODE MAY SIGN `list` (kanban #1332): a seating it signed - its present one first, then the one fewest steps led to - has a member that `list` leaves
   * out, that this node's own SEEN of it holds present and whose signature or SEEN is not held. -> the silent step's bytes, or null
   */
  function silentStep(w, list, { mine, lacking }) {
    const now = mySignature(w.t.rid, w.role).seated.join(','), current = (x) => Number(x.list.join(',') === now);
    for (const from of [...mine.values()].sort((a, b) => current(b) - current(a) || justificationSteps(a.justification) - justificationSteps(b.justification))) {
      if (!from.seen || justificationSteps(from.justification) >= JUSTIFICATION_DEPTH) continue;
      const present = JSON.parse(from.seen.present), member = lacking(from).find((k) => !list.includes(k) && present.includes(k));
      if (!member) continue;
      return encodeJustification({ silent: true, of: from.list.map(fromHex), present: present.map(fromHex), leftOut: JSON.parse(from.seen.left_out).map(fromHex), member: fromHex(member),
        signature: new Uint8Array(from.seen.signature), ...(from.justification ? { prior: { signature: from.signature, justification: from.justification } } : {}) });
    }
    return null;
  }

  /**
   * PAST A WITHHOLDING MEMBER (kanban #1509, below protocol 22): members that withhold their signature are left out of every candidate - the seating of the
   * PRESENTs held less them, or one another node signed that leaves them out - never below the threshold. Leaving a member out does not come after this
   * node's seating in #738's order and nobody may have signed it yet, so #738's two checks are not asked of it: the withholder signed nothing, so no seating
   * of it can stand that an honest member left.
   */
  function resignPastWithheld(w, signed, held, never) {
    // EVERY WITHHOLDER SEEN SO FAR, not only those of the present seating (kanban #1887, #1921, #1965): the seating less the new ones would seat the old ones again
    const withheld = new Set([...withheldOf(w), ...never.withheld]);
    const heldSet = new Set(held);
    const less = held.filter((k) => !withheld.has(k));
    if (less.length < receiptsNeeded(w.slots)) return;
    let best = null;
    // and only the nodes that answer (kanban #979; #1921: the withheld branch took a reserve that died after the close, and 30 s later went back for it)
    const own = seatedFrom({ drawn: w.drawnKeys, present: answeringOf(w, less), slots: w.slots }).map(toHex);
    const pick = new Map([[toHex(seatingId({ roundId: w.t.rid, role: w.role, seated: own.map(fromHex) })), own]]);
    for (const r of db.prepare('SELECT DISTINCT seating FROM seat_sigs WHERE round_id = ? AND role = ? AND node != ?').all(w.t.rid, w.role, me)) {
      const other = seatingOf(w, r.seating);
      if (other && other.every((k) => heldSet.has(k))) pick.set(r.seating, other);
    }
    for (const [id, list] of pick) {
      if (!list.includes(me) || list.some((k) => withheld.has(k)) || list.length < receiptsNeeded(w.slots) || list.join(',') === signed.seated.join(',')) continue;
      const n = db.prepare('SELECT COUNT(*) AS n FROM seat_sigs WHERE round_id = ? AND role = ? AND seating = ? AND node != ?').get(w.t.rid, w.role, id, me).n;
      if (leadsSeating({ id, n }, best)) best = { id, list, n };
    }
    if (!best) return;
    // the members left out are kept by name: a certificate seating any of them is refused here from now on (kanban #1707)
    for (const k of withheld) db.prepare('INSERT OR IGNORE INTO seat_withheld (round_id, role, node) VALUES (?, ?, ?)').run(w.t.rid, w.role, k);
    const did = signSeatingOf(w, best.list.map(fromHex), held);
    if (!did) return;
    markMoved(w);
    if (did !== 'again') log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: re-signed the seating of ${best.list.length} (member(s) ${[...withheld].map((k) => k.slice(0, 8)).join(', ')} signed nothing in ${WITHHELD_SIG_MS / 1000} s; ${withheld.size} left out in all)`);
  }

  /**
   * A TABLE'S FIRST ROUND JOINED LATE (kanban #803): this node, not yet signed and with no certificate here, signs the seating another
   * seated member signed - one that seats this node, all of whose members' PRESENTs this node holds - and no other. It adds no seating
   * of its own, and it is this node's one signature, so the rule of the ordered seatings (#738) holds as before.
   */
  // everyOther (kanban #1509): a reserve taken in for a withholding or silent member, on a round not yet started, joins only a seating every other member of it
  // signed, or five did and only lower reserves are missing (kanban #6985) - so no single node can spend its signature on a seating the others did not move to
  function joinLate(w, got, { everyOther = false } = {}) {
    if (leftNode(me) || certOf(w.t.rid, w.role) || mySignature(w.t.rid, w.role)) return;
    const held = new Set(db.prepare('SELECT node FROM seat_presents WHERE round_id = ? AND role = ?').all(w.t.rid, w.role).map((r) => r.node));
    const r = rankOf(w);
    const by = new Map();     // seating id -> { list, n }
    for (const g of got) {
      if (!g || !g.signature || !Array.isArray(g.seated) || !g.node) continue;
      const node = String(g.node).toLowerCase();
      let list; try { list = g.seated.map((k) => String(k).toLowerCase()); } catch { continue; }
      if (node === me || !list.includes(node) || !list.includes(me) || list.length > w.slots) continue;
      // A SEATING THAT CAN STAND (kanban #4283, audit q92-collusion-census-1): one seated member's signature over a seating of itself and this
      // reserve alone met everyOther (1 >= 2 - 1) - the reserve spent its one signature on a seating that never certifies and precedes the
      // honest ones (#738), so two colluding members left the round with no certificate. Fewer seats than a certificate needs: not joined
      if (list.length < receiptsNeeded(w.slots)) continue;
      if (!list.every((k, i) => held.has(k) && r.has(k) && (i === 0 || r.get(list[i - 1]) < r.get(k)))) continue;
      const id = toHex(seatingId({ roundId: w.t.rid, role: w.role, seated: list.map(fromHex) }));
      // A 22 SIGNATURE BINDS ITS JUSTIFICATION (kanban #746): read over the seating and the hash of the one it carries (keepSig checks the justification itself)
      let good = false;
      try {
        const signedId = seatingListsPresent(w.t.contract) ? seatingSignedId({ roundId: w.t.rid, role: w.role, seated: list.map(fromHex) }, justificationHash(asCarried(w, g.justification))) : fromHex(id);
        good = verify(fromHex(g.signature), signedId, fromHex(node));
      } catch { good = false; }
      if (!good) continue;
      const e = by.get(id) || by.set(id, { list, n: 0, by: new Set() }).get(id); if (!e.by.has(node)) { e.by.add(node); e.n++; }   // each signer once (kanban #1509)
    }
    // OR ONE FIVE OTHERS SIGNED THAT LACKS RESERVES RANKED BELOW THIS ONE ALONE (kanban #6985, RULED 2026-12-24 c19948): two reserves taken in together waited
    // for each other. Whoever ranks below a reserve is one; a member that signs late (#5854) is none and waits for every other
    const reserve = !seatedFrom({ drawn: w.drawnKeys, present: held, slots: w.slots }).some((k) => toHex(k) === me);
    const lacks = (e) => e.list.filter((k) => k !== me && !e.by.has(k));
    const joins = (e) => !lacks(e).length || (reserve && e.n >= receiptsNeeded(w.slots) && lacks(e).every((k) => r.get(k) > r.get(me)));
    const best = [...by.values()].filter((e) => !everyOther || joins(e)).sort((a, b) => (everyOther ? lacks(a).length - lacks(b).length : 0) || b.n - a.n)[0];
    if (!best) return;
    signSeatingOf(w, best.list.map(fromHex), [...held]);
    log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: joined late - signed the seating of ${best.list.length} that ${best.n} seated member(s) signed (table's first round, started without its certificate)`);
  }

  /**
   * A HANDED JUSTIFICATION AS A CERTIFICATE CARRIES IT (kanban #6174): its bytes written again from what they say, null for none; throws when no certificate can
   * carry it. A signature is checked over these, never over the bytes handed: a silent step's unused `bound` field is not read, so a member that set a byte
   * there and signed that handed a good signature no certificate could carry - neither silent nor complete, and the round stood without its seats. One past
   * SEATING_CERT_MOST is not read: relayed, it took every honest seat's answer past PEER_ANSWER_BYTES, and no seat read another. Nor one whose silent steps
   * list keys of no node of the round (kanban #6617)
   */
  function asCarried(w, hex) {
    if (!hex) return null;
    if (String(hex).length > 2 * SEATING_CERT_MOST) throw new Error('a justification larger than a certificate may be');
    const j = decodeJustification(fromHex(String(hex))), lists = justificationLists(j);
    if (lists.length && !listsOfRound(lists, rankOf(w), outOf(w.t.rid))) throw new Error('a justification that lists keys of no node of the round');
    return encodeJustification(j);
  }

  /** A relayed signature an unsigned node counts (kanban #5860): by a drawn member of a seating that seats it and this node, in draw order, of a size that
   *  can stand; each (signer, seating) checked once a tick (`seen`). -> true: it verifies; 'bad': it does not; false: not one to read */
  function relayedForUnsigned(w, got, seen) {
    if (!got.signature || !Array.isArray(got.seated) || !got.node) return false;
    const node = String(got.node).toLowerCase();
    let list; try { list = got.seated.map((k) => String(k).toLowerCase()); } catch { return false; }
    const r = rankOf(w);
    if (node === me || !r.has(node) || !list.includes(node) || !list.includes(me) || list.length > w.slots || list.length < receiptsNeeded(w.slots)) return false;
    if (!list.every((k, i) => r.has(k) && (i === 0 || r.get(list[i - 1]) < r.get(k)))) return false;
    const key = `${node}:${list.join(',')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    let good = false;
    try {
      const signedId = seatingListsPresent(w.t.contract) ? seatingSignedId({ roundId: w.t.rid, role: w.role, seated: list.map(fromHex) }, justificationHash(asCarried(w, got.justification)))
        : seatingId({ roundId: w.t.rid, role: w.role, seated: list.map(fromHex) });
      good = verify(fromHex(String(got.signature)), signedId, fromHex(node));
    } catch { good = false; }
    return good ? true : 'bad';
  }
  /** A relayed signature worth a check (kanban #5383): over a seating this node signed, its present one or not (kanban #6985), by another member of it. */
  function relayedOverMine(w, got) {
    if (!Array.isArray(got.seated) || got.seated.length > w.slots || !got.node) return false;
    const node = String(got.node).toLowerCase();
    let list; try { list = got.seated.map((k) => String(k).toLowerCase()); } catch { return false; }
    if (node === me || !list.includes(node) || !list.every((k) => rankOf(w).has(k))) return false;
    const id = toHex(seatingId({ roundId: w.t.rid, role: w.role, seated: list.map(fromHex) }));
    return signedHere(w, id);
  }
  /** Did this node sign the seating `id`, as its present one or an earlier one? */
  const signedHere = (w, id) => !!db.prepare('SELECT 1 FROM seat_sigs WHERE round_id = ? AND role = ? AND seating = ? AND node = ?').get(w.t.rid, w.role, id, me);
  /** Another seated node's signature, kept when it verifies: over the seating this node signed, or (kanban #738) over another one.
   *  Returns 'bad' when a signature check (or its justification's) failed (kanban #5383: the relay's budget), or `from`, the peer that handed it, gave other
   *  slash_presigs than those refused before (kanban #7440). */
  function keepSig(w, got, from = '') {
    const signed = mySignature(w.t.rid, w.role);
    if (!signed || !got.signature || !Array.isArray(got.seated) || !got.node) return;
    const node = String(got.node).toLowerCase();
    if (node === me || !/^[0-9a-f]{64}$/.test(node)) return;
    let list; try { list = got.seated.map((k) => String(k).toLowerCase()); } catch { return; }
    if (!list.includes(node)) return;   // over this node's own seating too: any key would be a row (kanban #7440)
    const mine = list.join(',') === signed.seated.join(',');
    // ANOTHER SEATING is kept only as a seating looks: drawn nodes in score order, no more than the seats, its signer among them
    if (!mine) {
      const r = rankOf(w);
      if (list.length > w.slots || !list.every((k, i) => r.has(k) && (i === 0 || r.get(list[i - 1]) < r.get(k)))) return;
    }
    const id = toHex(seatingId({ roundId: w.t.rid, role: w.role, seated: list.map(fromHex) }));
    // A 22 ROUND: A SECOND SIGNATURE'S JUSTIFICATION (kanban #738, RULED 2026-10-28) is checked before anything of it is kept - a
    // forged one (not signed by a member of the seating left, or a seating that comes before it) refuses the signature with it, and
    // the signature must bind it (kanban #746: one attached after the signing is refused with it). Below 22 a signature carries
    // none, and one carried is not read.
    const listsPresent = seatingListsPresent(w.t.contract);
    const rk = `${w.ridHex}:${w.role}`, sk = `${id}:${node}`;
    const draw = listsPresent && got.justification ? drawnHexOf(w) : null;
    const held = db.prepare('SELECT justification FROM seat_sigs WHERE round_id = ? AND role = ? AND seating = ? AND node = ?').get(w.t.rid, w.role, id, node);
    // ONE NOT HELD HERE IS READ FOR ITS SLASH_PRESIGS FIRST: without them, or with those refused before, nothing of it is checked, its justification neither (kanban #7440)
    const presigs = held ? null : presigsGiven(w.t.rid, w.t.contract, node, got.presigs);
    if (!held && !presigs) return;
    const pk = `${w.ridHex}:${node}:${from}`, plan = presigs?.asked.map((b) => toHex(b.digest)).join(), said = presigs?.bytes.map(toHex).join();
    const refused = held ? null : refusedPresigs.get(pk), again = !!refused && refused.plan === plan;
    if (again && refused.said === said) return;
    let justification = null, leftIds = [];
    if (listsPresent && got.justification) {
      // a held row's justification was verified against the draw remembered for it; skip only identical bytes under the same ordered draw (kanban #5943).
      // Only one held as a certificate carries it is remembered: a row an older version stored as handed is checked each time (kanban #6174)
      const heldAs = (bytes) => !!held && !!held.justification && toHex(new Uint8Array(held.justification)) === bytes;
      const drawKnown = checkedJustificationDraw.get(rk)?.get(sk) === draw;
      if (!drawKnown || !heldAs(got.justification)) {
        let j; try { justification = asCarried(w, got.justification); j = decodeJustification(justification); } catch { return; }
        // ONE SIGNATURE A SEATING IS KEPT, so another justification than the held one's changes nothing here and is not checked (kanban #7440)
        if (held && (drawKnown || !heldAs(toHex(justification)))) return keepSeen(w, id, { ...got, node });
        if (!verifyJustification(j, { roundId: w.t.rid, role: w.role, drawn: w.drawnKeys, slots: w.slots, verify, signer: fromHex(node), onto: list.map(fromHex) }).ok) return 'bad';
        if (heldAs(toHex(justification))) rememberJustificationDraw(rk, sk, draw);
        leftIds = leftOf(w, j);
      }
    }
    rememberSeating(w.t.rid, w.role, id, list);
    // ITS SEEN IS KEPT WITH IT, over another seating than this node's too (kanban #6174): a seat that moves there later would hold the signature alone and,
    // not reaching its signer then, take an honest member for one that withholds its SEEN (canNeverStand)
    if (held) return keepSeen(w, id, { ...got, node });
    const own = signedHere(w, id);
    // a node's signatures over other seatings, a few at most: an honest one signs one, or two (kanban #738)
    // (kanban #744: one for each step of its chain, at most JUSTIFICATION_DEPTH + 1)
    if (!own && db.prepare('SELECT COUNT(*) AS n FROM seat_sigs WHERE round_id = ? AND role = ? AND node = ?').get(w.t.rid, w.role, node).n > JUSTIFICATION_DEPTH) return;
    // A 22 ROUND: A SIGNATURE OVER ANOTHER SEATING THAN ONE OF THE NODE'S HELD HERE counts only justified - it left one held for
    // this, or one held left this for it (signatures arrive in any order); an unjustified second signature is not counted
    // BUT OVER A SEATING THIS NODE SIGNED IT IS KEPT (kanban #6985): a member that showed each seat another first signature had its real one refused for good at
    // some of them, whoever handed it on, and the seats left different members past the grace. At most one for each seating this node signed
    if (listsPresent && !own) {
      const others = db.prepare('SELECT seating, justification FROM seat_sigs WHERE round_id = ? AND role = ? AND node = ? AND seating != ?').all(w.t.rid, w.role, node, id);
      // (kanban #744: anywhere on its chain - a node that signed S, S2 and T may reach this one with T before S2)
      const left = (o) => { try { return o.justification ? leftOf(w, decodeJustification(new Uint8Array(o.justification))) : []; } catch { return []; } };
      if (others.length && !others.some((o) => leftIds.includes(o.seating) || left(o).includes(id))) return;
    }
    const signedId = listsPresent ? seatingSignedId({ roundId: w.t.rid, role: w.role, seated: list.map(fromHex) }, justificationHash(justification)) : fromHex(id);
    let good = false; try { good = verify(fromHex(got.signature), signedId, fromHex(node)); } catch { good = false; }
    if (!good) return 'bad';
    if (!takePresigs(w.t.rid, node, presigs)) {
      refusedPresigs.delete(pk); refusedPresigs.set(pk, { plan, said });
      if (refusedPresigs.size > REFUSED_PRESIGS_MOST) refusedPresigs.delete(refusedPresigs.keys().next().value);
      return again ? 'bad' : undefined;
    }
    db.prepare('INSERT OR IGNORE INTO seat_sigs (round_id, role, seating, node, signature, justification, seated, signed_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(w.t.rid, w.role, id, node, fromHex(got.signature), justification, JSON.stringify(list), nowMs());
    if (justification) rememberJustificationDraw(rk, sk, draw);
    return keepSeen(w, id, { ...got, node });
  }
  /** The ids of the seatings a justification's chain leaves (kanban #744): its own, then the signer's steps before. */
  function leftOf(w, j) { return justificationChain(j).map((s) => toHex(seatingId({ roundId: w.t.rid, role: w.role, seated: s.of }))); }
  /** A seated node's SEEN over the seating of a signature held here (a 22 round), kept when it verifies and a certificate can carry it.
   *  Returns 'bad' when its check failed: junk ones beside a held signature cost a check each, outside the relay's budget (kanban #6985). */
  function keepSeen(w, id, got) {
    if (!seatingListsPresent(w.t.contract) || !got.seen || !Array.isArray(got.seen.present) || !Array.isArray(got.seen.leftOut) || !got.seen.signature) return;
    if (db.prepare('SELECT 1 FROM seat_seen WHERE round_id = ? AND role = ? AND seating = ? AND node = ?').get(w.t.rid, w.role, id, got.node)) return;
    let present, leftOut;
    try { present = [...new Set(got.seen.present.map((k) => String(k).toLowerCase()))].sort(); leftOut = [...new Set(got.seen.leftOut.map((k) => String(k).toLowerCase()))].sort(); } catch { return; }
    // ONLY NODES OF THE ROUND (kanban #6617, #6174): a certificate carries these lists, and keys of no node, or a drawn one called left out, make no SEEN
    if (!listsOfRound([{ present, leftOut }], rankOf(w), outOf(w.t.rid))) return;
    let good = false;
    try { good = verify(fromHex(got.seen.signature), seenId({ roundId: w.t.rid, role: w.role, seating: fromHex(id), present, leftOut }), fromHex(got.node)); } catch { good = false; }
    if (!good) return 'bad';
    db.prepare('INSERT OR IGNORE INTO seat_seen (round_id, role, seating, node, present, left_out, signature) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(w.t.rid, w.role, id, got.node, JSON.stringify(present), JSON.stringify(leftOut), fromHex(got.seen.signature));
  }

  /** With every seated node's signature: the certificate, kept and handed to every other drawn node. */
  async function certify(w) {
    if (hasCert(w.t.rid, w.role)) return;
    const signed = mySignature(w.t.rid, w.role);
    if (!signed) return;
    const list = signed.seated.map(fromHex);
    const id = toHex(seatingId({ roundId: w.t.rid, role: w.role, seated: list }));
    const sigs = db.prepare('SELECT node, signature, justification FROM seat_sigs WHERE round_id = ? AND role = ? AND seating = ?').all(w.t.rid, w.role, id);
    if (!signed.seated.every((k) => sigs.some((x) => x.node === k))) return;
    // A 22 ROUND'S CERTIFICATE CARRIES EVERY SEATED NODE'S SEEN (kanban #727): not made before each is held
    let seen = null;
    if (seatingListsPresent(w.t.contract)) {
      const rows = db.prepare('SELECT node, present, left_out, signature FROM seat_seen WHERE round_id = ? AND role = ? AND seating = ?').all(w.t.rid, w.role, id)
        .filter((x) => signed.seated.includes(x.node));
      if (!signed.seated.every((k) => rows.some((x) => x.node === k))) return;
      const groups = new Map();
      for (const x of rows) {
        const key = `${x.present}|${x.left_out}`;
        if (!groups.has(key)) groups.set(key, { present: JSON.parse(x.present).map(fromHex), leftOut: JSON.parse(x.left_out).map(fromHex), signatures: [] });
        groups.get(key).signatures.push({ nodePubkey: fromHex(x.node), signature: new Uint8Array(x.signature) });
      }
      seen = [...groups.values()];
    }
    // AND, A 22 ROUND, THE JUSTIFICATION OF EVERY SECOND SIGNATURE IN IT (kanban #738): what clears its signer of a proof by two seatings
    const justifications = seen ? sigs.filter((x) => x.justification && signed.seated.includes(x.node))
      .map((x) => ({ nodePubkey: fromHex(x.node), justification: decodeJustification(new Uint8Array(x.justification)) })) : null;
    // AND THE slash_presig OF EVERY TEMPLATE-3 BOND IT SEATS (kanban #972): the signatures above were counted only with theirs
    const presigs = [];
    for (const k of signed.seated) {
      const asked = askedOf(w.t.rid, w.t.contract, k);
      if (!asked) return;
      const rows = asked.length ? presigRows(w.t.rid, k) : [];
      for (const b of asked) {
        const r = rows.find((x) => x.txid === b.txid && Number(x.vout) === b.vout);
        if (!r) return;
        presigs.push({ nodePubkey: fromHex(k), txid: fromHex(r.txid), vout: Number(r.vout), signature: new Uint8Array(r.signature) });
      }
    }
    const cert = encodeSeatingCertificate({ roundId: w.t.rid, role: w.role, seated: list, seen, justifications, presigs,
      signatures: sigs.filter((x) => signed.seated.includes(x.node)).map((x) => ({ nodePubkey: fromHex(x.node), signature: new Uint8Array(x.signature) })) });
    if (closed(w.t.contract)) return;   // a certificate stands before entry close, never after it (kanban #5182 c15295, #5211)
    const k = keepCert(w.t.rid, w.role, cert);
    if (k.ok && k.kept) {
      // HANDED TO EVERY OTHER DRAWN NODE, so each holds it - the reserves too - before an entry comes; a resting node (#791) is left
      // out, and the tick does not wait for the hand-out (kanban #803, measured 08:0xZ 10-30 on test host seat 2: take+certify 10,581 ms of
      // a 12,189 ms tick, two certificates each waiting out a drawn node that never answers; a node left out reads it by its batch)
      const to = w.others.filter((b) => !rests(b));
      Promise.all(to.map((b) => post(b, '/seating', cert))).catch(() => {});
      log(`[seating] ${w.ridHex.slice(0, 16)} ${w.role}: certificate of ${list.length} seated, every one signed - handed to ${to.length}`);
    }
  }

  /** THE BATCH DOORS' SIDE. POST /presents: the PRESENTs of one body, each taken as POST /present takes it. */
  function takePresents(bytes) {
    if (!bytes.length || bytes.length % PRESENT_BYTES !== 0) return { ok: false, why: `a batch of PRESENTs is a whole number of ${PRESENT_BYTES}-byte PRESENTs` };
    // AT MOST AS MANY AS POST /presence takes (kanban #1271): a batch is a round's seating, never more than a few hundred
    if (bytes.length / PRESENT_BYTES > MAX_PRESENTS_PER_BATCH) return { ok: false, status: 413, why: `a batch holds at most ${MAX_PRESENTS_PER_BATCH} PRESENTs` };
    let taken = 0, failed = 0; const refused = []; const once = new Set();   // one PRESENT per (round, role, node) in one body (kanban #1565)
    for (let i = 0; i < bytes.length; i += PRESENT_BYTES) {
      const r = takePresent(bytes.subarray(i, i + PRESENT_BYTES), { once });
      if (r.ok) taken++; else refused.push(r.why);
      // A BODY OF JUNK SIGNATURES STOPS EARLY (kanban #2699, #1489 r4-census-2): before a round's seating window nothing is held, so 4,096
      // distinct PRESENTs with random signatures passed every pre-check and cost 4,096 BIP-340 verifies (2.7 s of the event loop) per stranger's
      // POST. An honest batch is a seat's own signed PRESENTs: after BAD_VERIFIES_PER_BATCH that do not verify, the rest is not read.
      if (r.refusedVerify && ++failed >= BAD_VERIFIES_PER_BATCH)
        return { ok: false, status: 422, taken, why: `${failed} PRESENTs of that batch do not verify: the rest of it is not read`, refused: refused.slice(0, 8) };
    }
    return { ok: true, taken, refused: refused.slice(0, 8) };
  }
  // THE OTHER MEMBERS' SIGNATURES OVER THIS NODE'S SEATING, HANDED ON (kanban #5204, measured 2026-12-16): a seating signature was read only from its signer,
  // so a seat that timed out on a member (load; a 5 s timeout, then a rest of 30 s doubling) never held that member's signature - it could not make the
  // certificate, and at close + grace it called the member silent and re-signed without it, each seat past a different set. Handed on by every peer that
  // holds them, each with its SEEN, justification and slash_presigs, a signature reaches every seat that reaches anyone; it is checked as if it came from
  // its signer (keepSig). Only while the round has no certificate here, only over the seating this node signs now: at most slots - 1 per role.
  // An older seat reads past the field.
  // AND THIS NODE'S OWN SIGNATURES OVER EVERY OTHER SEATING IT SIGNED FOR THE ROUND (kanban #5860, RULED 2026-12-19 c16974 "serving"): a signature does not
  // expire, so peers and the reserve can find and count each one - listed after the others' (an older seat reads the first `slots`), whether or not a
  // certificate is held here (a member that certified one seating still serves its signature over another a late seat may complete, #4891 rule 4)
  function relayOf(rid, role) {
    const r = db.prepare('SELECT seated FROM seat_signed WHERE round_id = ? AND role = ?').get(rid, role);
    if (!r) return [];
    const seated = JSON.parse(r.seated);
    const id = toHex(seatingId({ roundId: rid, role, seated: seated.map(fromHex) }));
    const entry = (x, sid, list) => {
      const seen = db.prepare('SELECT present, left_out, signature FROM seat_seen WHERE round_id = ? AND role = ? AND seating = ? AND node = ?').get(rid, role, sid, x.node);
      const presigs = presigRows(rid, x.node);
      return { node: x.node, seated: list, signature: toHex(new Uint8Array(x.signature)),
        ...(seen ? { seen: { present: JSON.parse(seen.present), leftOut: JSON.parse(seen.left_out), signature: toHex(new Uint8Array(seen.signature)) } } : {}),
        ...(x.justification ? { justification: toHex(new Uint8Array(x.justification)) } : {}),
        ...(presigs.length ? { presigs: presigs.map((p) => ({ txid: p.txid, vout: Number(p.vout), signature: toHex(new Uint8Array(p.signature)) })) } : {}) };
    };
    const certified = !!db.prepare('SELECT 1 FROM seat_certs WHERE round_id = ? AND role = ?').get(rid, role);
    const othersOver = (sid, list) => (certified ? [] : db.prepare('SELECT node, signature, justification FROM seat_sigs WHERE round_id = ? AND role = ? AND seating = ? AND node != ?').all(rid, role, sid, me)
      .filter((x) => list.includes(x.node)).map((x) => entry(x, sid, list)));
    const own = db.prepare('SELECT seating, node, signature, justification, seated FROM seat_sigs WHERE round_id = ? AND role = ? AND node = ? AND seating != ? ORDER BY signed_ms, seating').all(rid, role, me, id)
      .slice(0, JUSTIFICATION_DEPTH + 1).flatMap((x) => {
        let list = null; try { list = JSON.parse(x.seated); } catch { list = null; }
        if (!Array.isArray(list)) { const m = db.prepare('SELECT seated FROM seat_seatings WHERE round_id = ? AND role = ? AND seating = ?').get(rid, role, x.seating); try { list = m ? JSON.parse(m.seated) : null; } catch { list = null; } }
        return Array.isArray(list) ? [{ id: x.seating, list, entry: entry(x, x.seating, list) }] : [];
      });
    // THE OTHERS' OVER THE SEATINGS IT LEFT TOO (kanban #6985), last, where an older seat reads no more: a member that handed its signature to one seat just
    // before the grace ended was silent to the rest for good once that seat had moved, and the seats went past different members
    return [...othersOver(id, seated), ...own.map((x) => x.entry), ...own.slice(0, RELAYED_SEATINGS).flatMap((x) => othersOver(x.id, x.list))];
  }
  /** GET /seating-batch: for each named round, the PRESENTs held, this node's seating signatures and the certificates. */
  function batchOf(ridHexes) {
    const rounds = {};
    for (const h of ridHexes) {
      const rid = fromHex(h);
      const t = starts.get(h);
      const relay = Object.fromEntries(SEATING_ROLES.map((r) => [r, relayOf(rid, r)]).filter(([, l]) => l.length));
      rounds[h] = { presents: presentsOf(rid), sig: Object.fromEntries(SEATING_ROLES.map((r) => [r, mySignature(rid, r)])), ...(Object.keys(relay).length ? { relay } : {}),
        cert: Object.fromEntries(SEATING_ROLES.map((r) => [r, certOf(rid, r)])), ...(t && t.attempt ? { attempt: t.attempt } : {}) };   // kanban #4900
    }
    return { rounds };
  }
  // GET /seating-batch AS TEXT (kanban #5233): exactly JSON.stringify(batchOf(ids)), each round's part kept as text until a write of the agent stamps
  // that round (or every round) or BATCH_KEPT_MS pass (a round transcript-prune.js deletes is let go by forget(), and at the latest then). The
  // round's attempt (kanban #4900) lives in memory, not in a row: it is put in at each answer, never kept
  const batchKept = new Map();   // round hex -> { stamp, at, text } (text without the attempt)
  const BATCH_KEPT_MOST = 2048, BATCH_KEPT_MS = 15000;
  const roundTextOf = (h) => {
    const stamp = Math.max(stampAllAt, roundStamps.get(h) || 0), now = Date.now();
    const had = batchKept.get(h);
    if (had && had.stamp === stamp && now - had.at < BATCH_KEPT_MS) return had.text;
    const rid = fromHex(h);
    const relay = Object.fromEntries(SEATING_ROLES.map((r) => [r, relayOf(rid, r)]).filter(([, l]) => l.length));
    const text = JSON.stringify({ presents: presentsOf(rid), sig: Object.fromEntries(SEATING_ROLES.map((r) => [r, mySignature(rid, r)])), ...(Object.keys(relay).length ? { relay } : {}),
      cert: Object.fromEntries(SEATING_ROLES.map((r) => [r, certOf(rid, r)])) });
    batchKept.delete(h); batchKept.set(h, { stamp, at: now, text });
    if (batchKept.size > BATCH_KEPT_MOST) batchKept.delete(batchKept.keys().next().value);
    return text;
  };
  function batchJsonOf(ridHexes) {
    const seen = new Set(), parts = [];
    for (const h of ridHexes) {
      if (seen.has(h)) continue;   // one key per round, as JSON.stringify of the object batchOf builds
      seen.add(h);
      const t = starts.get(h);
      let text = roundTextOf(h);
      if (t && t.attempt) text = `${text.slice(0, -1)},"attempt":${JSON.stringify(t.attempt)}}`;
      parts.push(`${JSON.stringify(h)}:${text}`);
    }
    return `{"rounds":{${parts.join(',')}}}`;
  }

  // A TABLE'S ROUND IS SEATED BY ITS TABLE'S FIRST ROUND (pick (c)): every lookup by round maps it there
  const anchors = new Map();
  const seatOf = (rid) => {
    const h = toHex(rid);
    if (anchors.has(h)) return anchors.get(h);
    let to = rid;
    // A ROUND THIS SEAT HOLDS NO ROW OF YET IS NOT REMEMBERED AS ITS OWN TABLE (kanban #1046, measured 2026-11-02 in running seats: asked before its row was written, a round stayed "no
    // table" here, seatedFor answered with the table's first seating, and that list, absent node and all, went into the round's row when it was assigned)
    let row = null;
    try { row = round.get(rid); const a = row ? tableAnchorOf(decodeRoundContract(new Uint8Array(row.contract))) : null; if (a) to = a.anchorId; } catch { /* itself */ }
    if (!row) return to;
    anchors.set(h, to);
    if (anchors.size > 20000) anchors.delete(anchors.keys().next().value);
    return to;
  };
  /** The round of a table's seating that seats `rid`, for the doors: its table's first, or the check-in that seated it last (kanban #1020). */
  const seatRoundOf = (rid, role) => {
    const anchor = seatOf(rid);
    const later = reseats.get(`${toHex(anchor)}:${role}`);
    if (!later) return anchor;
    let c = null; try { c = decodeRoundContract(new Uint8Array(round.get(rid).contract)); } catch { c = null; }
    if (!c) return anchor;
    const index = c.roundIndex;
    // A ROUND WITH ENTRIES IS SERVED THE SEATING IT KEPT (kanban #4318, audit #4138 q93-seat-census-1): seatedAt keeps the seats a round with
    // entries had (#1020, #2564), but the door served the newest check-in's certificate for it - the seat's signed certificate and its
    // /committee named different seats, and clients refused the round. The door now picks by seatedAt's rule: the newest seating at or below
    // the round's index whose seated list is the round's own nodes, else the table's first
    if (round.entriesOf && round.entriesOf(rid).length && c.nodes && c.nodes.length) {
      const names = c.nodes.map(toHex).sort().join();
      const fits = (s) => s && [...s].sort().join() === names;
      if (!fits(tableSeatingAt(toHex(anchor), 'settlement', index, { keepStale: true }))) {
        const kept = [...(reseats.get(`${toHex(anchor)}:settlement`) || [])].reverse().find((x) => x.index <= index && fits(x.seated));
        if (!kept) return anchor;
        const mine = [...later].reverse().find((x) => x.index <= kept.index);
        return mine ? mine.rid : anchor;
      }
      for (let i = later.length - 1; i >= 0; i--) if (later[i].index <= index) return later[i].rid;
      return anchor;
    }
    for (let i = later.length - 1; i >= 0; i--) if (later[i].index <= index && !staleReseats.has(`${toHex(later[i].rid)}:${role}`)) return later[i].rid;
    return anchor;
  };
  /** Who seats round `rid`. A round with entries keeps the seats it had when they came (kanban #1020): a later seating does not move money already on the table. */
  const seatedAt = (rid, role) => {
    const anchor = seatOf(rid), a = toHex(anchor);
    if (!reseats.size || !(reseats.has(`${a}:${role}`) || reseats.has(`${a}:settlement`))) return certs.get(`${a}:${role}`) || null;
    let c; try { c = decodeRoundContract(new Uint8Array(round.get(rid).contract)); } catch { return certs.get(`${a}:${role}`) || null; }
    let index = c.roundIndex;
    // A ROUND WITH ENTRIES KEEPS ITS SEATS, a stale check-in seating too (kanban #2564 beside #1020 / #2083): the money on it is not moved to another committee
    const withEntries = !!(round.entriesOf && round.entriesOf(rid).length);
    if (round.entriesOf && round.entriesOf(rid).length && c.nodes && c.nodes.length) {
      const names = c.nodes.map(toHex).sort().join();
      const fits = (s) => s && [...s].sort().join() === names;
      const later = reseats.get(`${a}:settlement`) || [];
      if (!fits(tableSeatingAt(a, 'settlement', index, { keepStale: true }))) {
        const kept = [...later].reverse().find((x) => x.index <= index && fits(x.seated));
        index = kept ? kept.index : (later[0] ? later[0].index - 1 : index);
      }
    }
    return tableSeatingAt(a, role, index, { keepStale: withEntries });
  };
  return {
    tick,
    /** WHO THIS SEAT COUNTS AS NOT ANSWERING (kanban #984): each address, its failed requests in a row and since when, so another node can compare and ask it itself. */
    unanswered: () => [...failing].filter(([, n]) => n >= UNANSWERED_TRIES).map(([base, tries]) => ({ base, tries, sinceMs: failingSince.get(base) ?? null })),
    /** The certificate pass running beside the tick, if one is (kanban #803): for a caller that needs it finished. */
    settled: () => Promise.all([asking, confirming, ...askingEntry.values()]).then(() => {}),
    /** Whether the first tick restored every missing seat_reseats row (kanban #4784): true when done, false when it failed. */
    reseatsReady: () => reseatsReady,
    /** For the roster: who the certificate seats (node keys hex), or null while none stands or after equivocation. */
    seatedFor: (rid, role, at = rid) => (toHex(seatOf(at)) === toHex(seatOf(rid)) ? seatedAt(at, role) : seatedAt(rid, role)),
    /** A round's seating, for the doors, the lobby and the entry gate. */
    stateOf: (rid) => {
      const out = {};
      for (const role of SEATING_ROLES) {
        const key = `${toHex(seatOf(rid))}:${role}`;
        const seated = certs.has(key) && certs.get(key) === null ? null : seatedAt(rid, role);
        out[role] = certs.has(key) && certs.get(key) === null ? { equivocated: true } : seated ? { seated } : null;
      }
      return out;
    },
    // WHETHER THIS NODE'S OWN PRESENT IS HELD FOR A ROUND'S SEATING: a reserve that was present has not missed it
    presentHere: (rid, role = 'settlement') => !!db.prepare('SELECT 1 FROM seat_presents WHERE round_id = ? AND role = ? AND node = ?').get(seatOf(rid), role, me),
    /** A bond's slash_presig (5A.3B, kanban #972): the round's, or with no round its newest held here, for "an offence with no round". */
    presigOf: ({ rid = null, txid, vout }) => {
      const r = rid ? db.prepare('SELECT round_id, node, signature, kept_ms FROM seat_presigs WHERE round_id = ? AND txid = ? AND vout = ?').get(seatOf(rid), txid, vout)
        ?? db.prepare('SELECT round_id, node, signature, kept_ms FROM seat_presigs WHERE round_id = ? AND txid = ? AND vout = ?').get(rid, txid, vout)
        : db.prepare('SELECT round_id, node, signature, kept_ms FROM seat_presigs WHERE txid = ? AND vout = ? ORDER BY kept_ms DESC LIMIT 1').get(txid, vout);
      return r ? { round: toHex(new Uint8Array(r.round_id)), node: r.node, txid, vout, signature: toHex(new Uint8Array(r.signature)) } : null;
    },
    /** The panels of every hold this node signed for one bond: [{ a, b }] of key bytes. `txid` as the census' bytes, hex. */
    ownHoldPanels: ({ txid, vout }) => db.prepare('SELECT panel_a, panel_b FROM own_hold_panels WHERE txid = ? AND vout = ?').all(txid, vout)
      .map((r) => ({ a: JSON.parse(r.panel_a).map(fromHex), b: JSON.parse(r.panel_b).map(fromHex) })),
    /** The other members' seating signatures this seat holds of a round's role: { node, seated } each (kanban #5107: read here, not off the table by SQL). */
    sigsOf: (rid, role) => db.prepare('SELECT node, seated FROM seat_sigs WHERE round_id = ? AND role = ?').all(rid, role).map((r) => {
      let seated = null; try { seated = JSON.parse(r.seated); } catch { seated = null; } return { node: r.node, seated }; }),
    takePresent, presentsOf, mySignature, certOf: (rid, role, at = rid) => certOf(seatRoundOf(at, role), role), keepCert, equivocationOf, takePresents, batchOf, batchJsonOf,
    /**
     * EVERY SEATING WITH A CERTIFICATE HERE THAT CAN HAVE SEATED THE ROUND (kanban #7761), as lists of node keys: of the round itself, or of its table's first round and each check-in up to it.
     * One that another took the place of is told too (kept from protocol 22 on): what a seat signed it signed, whichever stands.
     */
    seatingsOf: (contract, rid, role = 'settlement') => {
      const a = anchorOf(contract), first = a ? a.anchorId : rid, key = `${toHex(first)}:${role}`, later = a ? (reseats.get(key) || []).filter((x) => x.index <= contract.roundIndex) : [];
      const lists = [{ rid: first, seated: certs.get(key) }, ...later].flatMap((x) => [...(x.seated ? [x.seated.join()] : []), ...copiesOf(x.rid, role).map(listOf)]);
      return [...new Set(lists)].map((list) => list.split(',').map(fromHex));
    },
    /** The round whose certificate seats `rid`: itself, its table's first, or a later check-in (kanban #1020). */
    seatRoundOf: (rid, role = 'settlement') => seatRoundOf(rid, role),
    /** The table round a door's certificate is on, and its index (kanban #1020): 0 for the table's first. */
    certRoundOf: (at, role) => { const r = toHex(seatRoundOf(at, role)); const e = (reseats.get(`${toHex(seatOf(at))}:${role}`) || []).find((x) => toHex(x.rid) === r); return e ? e.index : 0; },
    /** A round deleted from the store (transcript-prune.js, unused and past its windows): its certificates leave memory too. */
    forget: (ridHex) => { batchKept.delete(ridHex); for (const [key, a] of entryAsks) if (toHex(a.rid) === ridHex) askNoMore(key); for (const role of SEATING_ROLES) { certs.delete(`${ridHex}:${role}`); pending.delete(`${ridHex}:${role}`); signedAt.delete(`${ridHex}:${role}`); checkedJustificationDraw.delete(`${ridHex}:${role}`); } },   // kanban #4192: signedAt too
  };
}
