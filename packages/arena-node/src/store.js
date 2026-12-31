// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The round, on disk, in `node:sqlite`.
//
// IDEMPOTENCE IS IN THE SCHEMA, not in the code that writes to it. A batch is
// keyed by (round, entry, tick) with a PRIMARY KEY, so a repeat is a no-op the
// database performs and not a check a caller can forget. `M2.1` step 2 asks
// for exactly that property; putting it in later would be a migration, and
// putting it in the caller would mean every future caller has to remember it.
//
// A gap needs nothing at all: ticks are absolute, so `MAX(tick)` against
// `COUNT(*)` says whether any are missing, and which ones is a query rather
// than a reconstruction.
//
// Nothing here steps the core. The node stores and serves; it does not judge.
// Verification arrives with the checkpoints and is measured on its own.
import { DatabaseSync } from 'node:sqlite';
import { chmodSync } from 'node:fs';
import { schnorr } from './schnorr.js';
import { keepInvoicesOfSends } from './one-payout.js';

export const OPEN = 0, CLOSED = 1;
// WHAT ONE ROW OF `relayed` COSTS BEYOND ITS BYTES (kanban #2055, #2073, refute 3 of #1532): its hash, entry_id, round_id, seen_ms,
// named/accused and its index entries - measured about 265 bytes for a 65-byte reveal record, so 320 bounds it with room. Every
// relay cap counts relayRowCost(bytes) per row, so RELAY_MOST bounds what the table takes on disk, not only its payload.
export const RELAY_ROW_COST = 320;
export const relayRowCost = (length) => Number(length) + RELAY_ROW_COST;
// A FEDERATION SLASH PROOF THIS SEAT KEEPS IS KEPT WHILE ITS SLASH CAN BE AUDITED (kanban #4832): an AbandonedProof, TheftProof,
// BoundProof or HaltAbandonedProof (0x42, 0x46, 0x4c, 0x4f) names no round, so the relay prune (kanban #1917) took it 7 days after it was
// built - while the mainnet drain (4032 blocks, ~28 days) and liquidation claim window (12960 blocks, ~90 days) that pay from its escrow ran
// on. Such a row carries `kept_until` (ms) and stays till then: 180 days covers drain + claim window with room. Only proofs the federation
// records checked (keepProof) are marked; no relay door sets it.
export const FEDERATION_PROOF_KEEP_MS = 180 * 86400000;

/**
 * A STORE MADE WHILE A SIGNING MACHINE WAS CALLED A SEAT keeps its rows under the new names
 * (2026-09-15 20:32: seat migrates in code too). The table and the six columns are renamed
 * in place before anything is created, so the tables below find their rows under the names they
 * use - and a store that already has the new names, or none at all, is left as it is. The old names
 * appear here and nowhere else in the node: they are what an old store on disk still says.
 */
const RENAMED_COLUMNS = [
  ['held_shares', 'seat', 'signer_node'],
  ['pool_nonces', 'seat_id', 'signer_node_id'],
  ['dkg_epochs', 'seats', 'signer_nodes'],
  ['dkg_epochs', 'seat_no', 'signer_node_no'],
  ['postings', 'seat_pubkey', 'signer_node_pubkey'],
  ['reruns', 'seat_pubkey', 'signer_node_pubkey'],
];

export function renameToSignerNodes(db) {
  const table = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const columns = (t) => (table(t) ? db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name) : []);
  const done = [];
  if (table('seats') && !table('signer_nodes')) { db.exec('ALTER TABLE seats RENAME TO signer_nodes'); done.push('seats'); }
  for (const [t, from, to] of RENAMED_COLUMNS) {
    const have = columns(t);
    if (have.includes(from) && !have.includes(to)) { db.exec(`ALTER TABLE ${t} RENAME COLUMN ${from} TO ${to}`); done.push(`${t}.${from}`); }
  }
  return done;
}

/**
 * THE VERSION-40 POCKET TABLE IS SET ASIDE (state machine audit #5152 F1): the first pocket build keyed pocket_tickets by (hoster, round_id,
 * player) without claim_key; protocol 42 keys it by (hoster, id) with claim_key and indexes claim_key. CREATE TABLE IF NOT EXISTS leaves an old
 * table as it is, so the index on claim_key threw and a seat rolled to 42 did not start. The old table is renamed to pocket_tickets_v40 (its
 * rows kept, never deleted; 42 never counts them - they are tickets of rounds below 42) and the schema then makes the new one. Its old index
 * moves with it, so the new table's hoster index has a name of its own (pocket_tickets_open).
 */
export function setAsideOldPocketTickets(db) {
  const table = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (!table('pocket_tickets')) return false;
  const cols = db.prepare('PRAGMA table_info(pocket_tickets)').all().map((c) => c.name);
  if (cols.includes('claim_key')) return false;
  const aside = table('pocket_tickets_v40') ? `pocket_tickets_v40_${Date.now()}` : 'pocket_tickets_v40';
  db.exec(`ALTER TABLE pocket_tickets RENAME TO ${aside}`);
  return aside;
}

/**
 * A WRITE-AHEAD RECORD, ON THE DISK BEFORE ITS EFFECT (kanban #1243, audit 3 #1210 CRASH-2): the store runs synchronous = NORMAL, so a commit is
 * durable only at the next WAL sync - and a power loss could take the very record a write-ahead fix stands on (an exchange's RECEIVING row while
 * the federation already holds the notes, a deal, an epoch contribution, a settlement SUBMITTING, a send FUNDING). `fn` runs with synchronous =
 * FULL, so its commit fsyncs the WAL (measured on the test host: 6.2 ms a write, 0.015 ms at NORMAL); every other write stays NORMAL. Inside an
 * open transaction nothing is switched (the transaction's own commit decides).
 */
export function durably(db, fn) {
  if (!db || typeof db.exec !== 'function' || db.isTransaction === true) return fn();
  const level = () => { try { const r = db.prepare('PRAGMA synchronous').get(); return r ? Number(Object.values(r)[0]) : null; } catch { return null; } };
  const was = level();
  if (was !== null && was >= 2) return fn();
  // FAIL CLOSED (review of kanban #4948, #5137): a write-ahead record that cannot be made FULL is not written at NORMAL in its place,
  // and a level that cannot be read counts as not FULL
  db.exec('PRAGMA synchronous = FULL');
  const now = level();
  if (now === null || now < 2) throw new Error('durably: synchronous = FULL did not take effect, so the write-ahead record is not written');
  try { return fn(); } finally { if (was !== null) { try { db.exec(`PRAGMA synchronous = ${was}`); } catch { /* left at FULL: safe, and the next open sets it again */ } } }
}

/**
 * SEVERAL ROWS, ONE COMMIT (kanban #4932, #4940, #4948): `fn`'s writes land together or none of them do. Inside a caller's open transaction
 * `fn` joins it, and the caller's commit or rollback decides. A ROLLBACK that throws never replaces the error that caused it: that error is
 * rethrown with the rollback's attached as `rollbackError`; a transaction SQLite already rolled back is not rolled back again.
 * `durable` is the caller saying its rows are a write-ahead record (on the disk before an effect that leaves this seat): the outer
 * transaction commits at synchronous = FULL (durably). SQLite cannot switch it inside an open transaction, so there the outer one decides.
 */
const SYNC_ONLY = 'transact takes a synchronous fn: an await would commit before its writes';
export function transact(db, fn, { durable = false } = {}) {
  // an async fn is refused before it runs (review of kanban #4932): its writes after an await would land outside any transaction
  if (typeof fn !== 'function' || fn.constructor?.name === 'AsyncFunction') throw new TypeError(SYNC_ONLY);
  if (!db || typeof db.exec !== 'function' || db.isTransaction) {
    const out = fn();
    if (out && typeof out.then === 'function') throw new TypeError(SYNC_ONLY);   // the caller's transaction then rolls back
    return out;
  }
  const run = () => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      if (out && typeof out.then === 'function') throw new TypeError(SYNC_ONLY);
      db.exec('COMMIT');
      return out;
    } catch (e) {
      if (db.isTransaction) {
        try { db.exec('ROLLBACK'); } catch (r) { if (e && typeof e === 'object') e.rollbackError = r; }
      }
      throw e;
    }
  };
  return durable ? durably(db, run) : run();
}

export function openStore(path = ':memory:') {
  const db = new DatabaseSync(path);
  // WHERE THIS STORE IS, kept on the handle (2026-09-17 19:15, the ghost lag): a replay worker opens the same
  // file read-only and reads a run's rows itself, instead of the thread that answers /play reading them and handing
  // them across. ':memory:' names no file, and those rows are handed across as before.
  db.arenaPath = path === ':memory:' ? null : path;
  // THE NODE'S SECRETS LIVE IN THIS FILE (feedback #021, kanban #2570: node.db was 0644 beside a 0600 seed.hex): owner-only, as
  // the seed and state are. SQLite gives its -wal and -shm files the database's mode. A path it cannot change (not a file) is left.
  if (db.arenaPath) { try { chmodSync(path, 0o600); } catch { /* not a plain file of ours */ } }
  // EVERY STATEMENT COMPILED ONCE (NODE-OPT-1648, 2026-10-02: "Optimize the node software for CPU, memory, and
  // performance"): node:sqlite keeps no statement cache, and the store is asked through db.prepare(sql) inline - a tick
  // batch alone compiled seven statements per call; profiled on a testnet4 seat during a live round, prepare and exec were
  // ~11 % of its loop. A statement is kept per SQL text and reused (nothing here iterates a statement while running it).
  const compile = db.prepare.bind(db);
  const compiled = new Map();
  db.prepare = (sql) => { let st = compiled.get(sql); if (!st) { st = compile(sql); compiled.set(sql, st); } return st; };
  renameToSignerNodes(db);
  setAsideOldPocketTickets(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    -- A COMMIT WITHOUT A DISK SYNC (NODE-OPT-1648): in WAL mode NORMAL keeps every commit across a crash of this process
    -- and the store consistent across a power loss, which can lose only the last commits; FULL synced on every commit -
    -- one per tick batch from every player.
    PRAGMA synchronous = NORMAL;
    -- FEWER CHECKPOINTS (2026-10-13: "Fixe die 15% platte"; measured 10:3xZ on the test host: the system disk 78 % busy at
    -- 1,136 writes/s, each seat inserting ~1,840 seating rows a minute for grid rounds keyed by random round ids): the WAL is
    -- written back every 10 000 pages (40 MB) instead of 1 000, so a page changed many times between two checkpoints is
    -- written to the database once, with one pair of syncs; the WAL file is cut back to 64 MB after each.
    PRAGMA wal_autocheckpoint = 10000;
    PRAGMA journal_size_limit = 67108864;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS rounds (
      round_id   BLOB PRIMARY KEY,
      contract   BLOB NOT NULL,
      state      INTEGER NOT NULL DEFAULT 0,
      opened_ms  INTEGER NOT NULL,
      closed_ms  INTEGER
    );

    CREATE TABLE IF NOT EXISTS entries (
      entry_id   BLOB PRIMARY KEY,
      round_id   BLOB NOT NULL REFERENCES rounds(round_id),
      contract   BLOB NOT NULL,
      joined_ms  INTEGER NOT NULL
    );

    -- THE ENTRY PROOF KEPT WITH AN ENTRY (kanban #3824): the session key's signature over the entry id, handed on with it by the relay
    CREATE TABLE IF NOT EXISTS entry_proofs (
      entry_id   BLOB PRIMARY KEY,
      proof      BLOB NOT NULL
    );

    -- One row per TICK, not per message. That is what makes a repeated batch
    -- harmless: the second write of a tick is refused by the key, not by a
    -- caller remembering to look.
    CREATE TABLE IF NOT EXISTS ticks (
      round_id  BLOB NOT NULL,
      entry_id  BLOB NOT NULL REFERENCES entries(entry_id),
      tick      INTEGER NOT NULL,
      words     BLOB NOT NULL,
      PRIMARY KEY (round_id, entry_id, tick)
    );

    -- The batches themselves, kept whole and in chain order. The ticks table
    -- above answers "what did the player press at tick N"; this one answers
    -- "hand me the transcript", and they are different questions: the second
    -- needs the bytes exactly as they were signed and chained, not a
    -- reassembly of them.
    CREATE TABLE IF NOT EXISTS batches (
      round_id  BLOB NOT NULL,
      entry_id  BLOB NOT NULL REFERENCES entries(entry_id),
      seq       INTEGER NOT NULL,
      batch_id  BLOB NOT NULL,
      bytes     BLOB NOT NULL,
      -- the player's 64-byte session-key signature over batch_id, beside the batch and never in it (kanban #1567):
      -- NULL for a batch taken bare (a /first-mark hand-on that carried none, or a store from before)
      signature BLOB,
      PRIMARY KEY (round_id, entry_id, seq)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS batches_by_id
      ON batches (round_id, entry_id, batch_id);

    -- THE CHECKPOINTS, and the key is the rule. Section 13B forfeits a player
    -- who publishes two different checkpoints for the same tick; keyed
    -- (round, entry, tick) that is not a policy anyone has to enforce, it is
    -- the shape of the table. The checkpoint id sits beside it so the two
    -- cases can be told apart: the SAME bytes again is a repeat and a no-op,
    -- different bytes at the same key is the equivocation.
    --
    -- The bytes are kept whole. The node cannot recompute a state hash -
    -- nothing in this package imports the core - so what it serves has to be
    -- what it was given, byte for byte.
    -- kanban #4275: the marks this seat refused for lag (behind the round clock) while the round was open - never taken after the close
    -- kanban #4606: and whose entry and at which tick, so the note is bounded per entry (Round.LAG_REFUSED_KEEP); see the migration below
    CREATE TABLE IF NOT EXISTS lag_refused_marks (checkpoint_id BLOB PRIMARY KEY, round_id BLOB NOT NULL, refused_ms INTEGER NOT NULL, entry_id BLOB, tick INTEGER);
    -- kanban #4570: when this seat first held a run's inputs through a tick (the first arrival of the batch that brought it) - the round-clock
    -- lag rule judges a held final mark taken after the close by it, whatever door the mark itself came through
    CREATE TABLE IF NOT EXISTS input_arrivals (round_id BLOB NOT NULL, entry_id BLOB NOT NULL, last_tick INTEGER NOT NULL, received_ms INTEGER NOT NULL, PRIMARY KEY (round_id, entry_id, last_tick));
    CREATE TABLE IF NOT EXISTS checkpoints (
      round_id      BLOB NOT NULL,
      entry_id      BLOB NOT NULL REFERENCES entries(entry_id),
      tick          INTEGER NOT NULL,
      checkpoint_id BLOB NOT NULL,
      bytes         BLOB NOT NULL,
      received_ms   INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, tick)
    );

    -- THE RECEIPTS THIS NODE HAS ISSUED, keyed by the mark they answer.
    --
    -- A receipt says "I held this mark at this time", and a mark re-sent by a
    -- client that never learned the first one landed must get the SAME answer
    -- back - the same time, the same signature, the same bytes. A fresh
    -- timestamp on a repeat would hand the player two different times for one
    -- commitment, and section 10's whole claim is that the player committed to
    -- that state at approximately that real time. So the receipt is stored
    -- once and re-served, and the key is the checkpoint it answers rather than
    -- (round, entry, tick), because the mark's own id is what it commits to.
    --
    -- AND THE SIGNER IS PART OF THE KEY, because gossip puts other nodes'
    -- receipts in here too. Section 13C counts a chain as canonical when it
    -- carries receipts from at least five committee nodes, so the same mark
    -- must be able to hold seven of them - one per member - while a second,
    -- different receipt from the SAME member for that mark is a node
    -- contradicting itself and is refused by name.
    -- A PLAYER WHO SIGNED TWO DIFFERENT WORLDS AT ONE TICK.
    --
    -- Section 13B: "A player who publishes two different checkpoints for the
    -- same (round_id, player_pubkey, tick)... forfeits the entry", and "the two
    -- conflicting signed checkpoints are a complete, portable proof; no replay
    -- is needed". Nodes MUST publish such a proof when they hold one.
    --
    -- The second mark is still REFUSED - it does not become a checkpoint, and
    -- the chain the committee carries is unchanged. It is kept here as
    -- evidence, beside the first, because a node that refused it and threw it
    -- away destroyed the only thing that proves what the player did. That is
    -- what this node used to do.
    CREATE TABLE IF NOT EXISTS equivocations (
      round_id      BLOB NOT NULL,
      entry_id      BLOB NOT NULL REFERENCES entries(entry_id),
      tick          INTEGER NOT NULL,
      stored_bytes  BLOB NOT NULL,
      offered_bytes BLOB NOT NULL,
      seen_ms       INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, tick)
    );

    -- TWO FIRST MARKS OF ONE ENTRY, NEITHER HELD HERE AS A CHECKPOINT (M3.3-34,
    -- ruled 2026-09-12): the on-time first mark another signer node voided and a
    -- different one the player sent here. Both chain to nothing - one parent,
    -- two chains (13B) - so the pair is the proof, served at /equivocation so
    -- the other signer nodes can pull it. Never a checkpoint; never a refund.
    CREATE TABLE IF NOT EXISTS first_mark_pairs (
      round_id BLOB NOT NULL,
      entry_id BLOB NOT NULL REFERENCES entries(entry_id),
      first_a  BLOB NOT NULL,
      first_b  BLOB NOT NULL,
      seen_ms  INTEGER NOT NULL,
      PRIMARY KEY (entry_id, first_a, first_b)
    );

    -- AND TWO MARKS AT ANY LATER TICK, PULLED FROM A PEER (§13BRULED 2026-10-04): a pair
    -- provesEquivocation accepts - one entry, both signed by its session key, different ids, the same tick or the same
    -- parent - that this node did not hold as a checkpoint and a refused mark of its own. Kept so it serves it too.
    CREATE TABLE IF NOT EXISTS fork_pairs (
      round_id BLOB NOT NULL,
      entry_id BLOB NOT NULL REFERENCES entries(entry_id),
      mark_a   BLOB NOT NULL,
      mark_b   BLOB NOT NULL,
      seen_ms  INTEGER NOT NULL,
      PRIMARY KEY (entry_id, mark_a, mark_b)
    );

    -- ANOTHER SIGNER NODE'S SHARE OF A STAKE'S PREIMAGE, AS IT SEALED IT TO THIS SIGNER NODE
    -- (M3.3-34): the envelope, never the opened share - so a signer node that released
    -- its share and then went down cannot hand the stake back by staying down.
    CREATE TABLE IF NOT EXISTS held_shares (
      entry_id BLOB NOT NULL REFERENCES entries(entry_id),
      signer_node     INTEGER NOT NULL,
      answer   BLOB NOT NULL,
      seen_ms  INTEGER NOT NULL,
      PRIMARY KEY (entry_id, signer_node)
    );

    -- A RECEIPT FOR A MARK THIS NODE HAS NEVER SEEN.
    --
    -- Dropped at the door until now, and that is the signal 13B built receipt
    -- gossip FOR: "a divergence sent to disjoint node subsets surfaces within
    -- a window rather than at settlement". A player who sends chain A to three
    -- nodes and chain B to four leaves every node locally consistent, and the
    -- only thing that shows it is a committee member receipting a mark the
    -- others never got.
    --
    -- It is kept UNATTRIBUTED on purpose. A receipt carries a checkpoint id, a
    -- signer and a time - not a round - so a node holding one for an unknown
    -- mark cannot say which entry it belongs to, and cannot check the signer
    -- against a committee it cannot look up. What it can check is that the
    -- signature verifies under the key the receipt itself names, and that is
    -- what is stored: somebody receipted something this node has not got.
    -- A SIGNED MARK THIS NODE REFUSED, KEPT BESIDE THE CHAIN IT ACCEPTED.
    -- Usually an honest client with a stale head; sometimes the second chain
    -- of 13B. It never joins the chain, and whether it proves anything is
    -- provesEquivocation's answer rather than this table's.
    CREATE TABLE IF NOT EXISTS offered_marks (
      round_id      BLOB NOT NULL,
      entry_id      BLOB NOT NULL REFERENCES entries(entry_id),
      tick          INTEGER NOT NULL,
      checkpoint_id BLOB NOT NULL,
      bytes         BLOB NOT NULL,
      seen_ms       INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, checkpoint_id)
    );

    -- kanban #3013: the ids of marks this seat refused (stale head, tick back), past the offered_marks cap too - 32 bytes a mark,
    -- at most Round.REFUSED_IDS_KEEP per entry - so the #2550 guard does not end where the evidence table's cap ends
    CREATE TABLE IF NOT EXISTS refused_mark_ids (
      checkpoint_id BLOB PRIMARY KEY,
      round_id      BLOB NOT NULL,
      entry_id      BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS refused_mark_ids_entry ON refused_mark_ids (round_id, entry_id);

    CREATE TABLE IF NOT EXISTS foreign_receipts (
      checkpoint_id BLOB NOT NULL,
      node_pubkey   BLOB NOT NULL,
      bytes         BLOB NOT NULL,
      seen_ms       INTEGER NOT NULL,
      PRIMARY KEY (checkpoint_id, node_pubkey)
    );

    CREATE TABLE IF NOT EXISTS receipts (
      checkpoint_id BLOB NOT NULL,
      node_pubkey   BLOB NOT NULL,
      bytes         BLOB NOT NULL,
      PRIMARY KEY (checkpoint_id, node_pubkey)
    );

    -- A mark is looked up by its own id when a receipt arrives for it - from
    -- this node or from a peer - and the table above is keyed by
    -- (round, entry, tick), which cannot answer that question.
    CREATE INDEX IF NOT EXISTS checkpoints_by_id ON checkpoints (checkpoint_id);

    -- THE OPEN ROUNDS IN THE ORDER THEY OPENED, AND THE CLOSED ONES LATEST FIRST, READ FROM AN INDEX (2026-10-02,
    -- the the test host's load): openRounds and finishedRounds sorted every round's contract in a temporary B-tree, and with
    -- ~2,950 rounds held (a series 72 h ahead) the sort spilled to temporary files on every door sweep, close sweep and
    -- lobby listing - 2,276 page writes in 5 s, ~1.6 MB/s from every idle testnet4 seat, while no row changed.
    CREATE INDEX IF NOT EXISTS rounds_by_state_opened ON rounds (state, opened_ms);
    CREATE INDEX IF NOT EXISTS rounds_by_state_closed ON rounds (state, closed_ms);

    -- A ROUND'S ENTRIES, READ FROM AN INDEX (kanban #576, profiled 2026-10-23 01:2xZ on test host seat 1): entriesOf and the book's
    -- proposal read entries by round at every batch of every open market round, and without this each read scanned every entry
    -- the seat holds, contract blobs and all - SQLite's own time was the largest left in the seat.
    CREATE INDEX IF NOT EXISTS entries_by_round ON entries (round_id);

    -- THE IDENTITY A VERSION-40 ENTRY NAMES IN ITS OWN CONTRACT (kanban #4489, state audit sm1-h2h-1208-1): a head-to-head match finds the round before
    -- by it - the same rows at every seat that holds the entries, where h2h_identities / lobby_names hold rows only at a seat that took the POST /name
    CREATE TABLE IF NOT EXISTS entry_identities (
      entry_id   BLOB PRIMARY KEY,
      round_id   BLOB NOT NULL,
      identity   BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS entry_identities_by_identity ON entry_identities (identity);

    -- WHICH ENTRIES NAME A LOCK OUTPOINT, IN EVERY ROUND (kanban #1692, #1758): a lock goes to the first entry naming it in ANY round this seat
    -- holds - every round on the same seats has the same claim key, so a copy into another round passed lockMatchesEntry. Written when an
    -- entry is first kept; entries kept before this table are still read by their own round (Round.firstNamingOfLock).
    CREATE TABLE IF NOT EXISTS entry_lock_names (
      kind       TEXT NOT NULL,
      outpoint   TEXT NOT NULL,
      entry_id   BLOB NOT NULL,
      player_pk  BLOB NOT NULL,
      joined_ms  INTEGER NOT NULL,
      PRIMARY KEY (kind, outpoint, entry_id)
    );

    -- THE PLAYER'S CLAIM ON AN ENTRY'S LOCKS (kanban #1897, #1938; protocol lock-claim.js): a BIP-340 signature by the entry's stake point over
    -- its id, checked before it is kept. A lock outpoint that a claimed entry names goes only to a claimed entry (stake-lock-signer-node.js).
    CREATE TABLE IF NOT EXISTS lock_claims (
      entry_id   BLOB PRIMARY KEY,
      sig        BLOB NOT NULL
    );

    -- THIS NODE'S OWN KEY. One row, and the CHECK is what makes it one: a
    -- daemon with two identities would sign some receipts with each and a
    -- client checking them against the committee would be right to refuse
    -- half of them.
    --
    -- It is the whole of the identity this cut needs. Where a key comes to be
    -- KNOWN to strangers is the bond advertisement, M2.1 step 5b, and that is
    -- discovery: it is not what lets a node sign. A client already holds the
    -- key it should expect, in the Round Contract's nodes list.
    -- WHO THIS ROUND WAS ASSIGNED, from the census at its own census_height.
    --
    -- A round's committee is not a list its author typed: 5A.4 assigns it from
    -- the chain census, and this is where that answer is kept so every trust
    -- check reads the same one. A round with no rows here was never assigned by
    -- this node, and it issues no receipts against it.
    CREATE TABLE IF NOT EXISTS signer_nodes (
      round_id BLOB NOT NULL,
      pubkey   BLOB NOT NULL,
      PRIMARY KEY (round_id, pubkey)
    );

    -- THE SHARES A PLAYER PUBLISHED FOR THEIR STAKE PREIMAGE, once this node
    -- has checked them. 23.1's vss_shares_ref on an Entry Contract names a
    -- row here, and an entry that names one this node never accepted is
    -- refused: a signer node that cannot check a handout has no business letting the
    -- round it gates begin.
    --
    -- Only accepted handouts are stored, so the presence of a row IS the
    -- answer. A refused one leaves nothing behind - there is no state a
    -- second attempt could inherit.
    CREATE TABLE IF NOT EXISTS handouts (
      handout_id  BLOB PRIMARY KEY,
      round_id    BLOB NOT NULL,
      bytes       BLOB NOT NULL,
      accepted_ms INTEGER NOT NULL
    );

    -- A HANDOUT SHOWN WITH ITS STAKE LOCK (kanban #2415, #2481): the door checked the lock with the federation (image A0, the player's
    -- refund key, the round's claim key), so no other handout pushes this one out of a full round (round.js looseHandouts). A table of its
    -- own so a store written before it existed gains it.
    CREATE TABLE IF NOT EXISTS handout_locks (
      handout_id  BLOB PRIMARY KEY,
      round_id    BLOB NOT NULL,
      pinned_ms   INTEGER NOT NULL
    );

    -- ONE PIN PER LOCK (kanban #2644, a bypass of #1605/#2136/#2415 found by the #1489 audit): nothing ties a lock to one handout - the same
    -- A0 with fresh coefficients is a new handout id every time - so one real lock (even another player's, copied from public data) pinned any
    -- number of forged handouts, never loose, and the round's store grew without bound. A lock's outpoint pins the FIRST handout shown with
    -- it in its round, and only that one (round.js pinHandout); a later one shown with it stays loose, under the cap.
    CREATE TABLE IF NOT EXISTS handout_lock_outpoints (
      round_id    BLOB NOT NULL,
      outpoint    TEXT NOT NULL,
      handout_id  BLOB NOT NULL,
      PRIMARY KEY (round_id, outpoint)
    );

    -- (NO HOLDS TABLE IN A NEW STORE: it was the hold invoice's record of a stake in flight - the withdrawn Lightning
    -- custody's, §23.6; cut 2b RULED 2026-09-25. A store from before keeps its own, untouched and unread: a store is
    -- not rewritten.)

    -- 23.1 STEP 5, THIS NODE'S HALF: the stake was seen - play is gated on
    -- this row, written once when the stake was first verified. A
    -- table of its own so a store written before it existed gains it.
    CREATE TABLE IF NOT EXISTS stake_seen (
      entry_id   BLOB PRIMARY KEY REFERENCES entries(entry_id),
      paid_msat  INTEGER NOT NULL,
      seen_ms    INTEGER NOT NULL
    );

    -- AND THE TICK THE PLAYER HAD REACHED WHEN IT WAS HELD (§15's start window, 2026-09-21).
    --
    -- The start deadline is 900 ticks of the player's OWN run, and the run starts at tick 0 when the session
    -- opens - so a paid entry spent about 87 s of its own clock waiting for an invoice to be paid, and its
    -- first mark landed at tick 5220 against a deadline of 900. MEASURED: 602 batches covering 0..10799 with
    -- the first mark inside them, so marks and batches are one clock and this tick is in it too.
    --
    -- It is the highest tick this node had ALREADY RECEIVED from that player when Lightning showed the hold:
    -- node-observed, never asserted by the client, and pinned by the same replay as every other tick. A
    -- table of its own so a store written before it existed gains it.
    -- WHAT THE TABLE OWES A QUALIFIER, AND WHETHER IT HAS BEEN PAID (§24A.2).
    --
    -- The losing branch settles stakes into the pool and a delivered player's own stake is cancelled back,
    -- but until this table existed nothing recorded the WINNINGS - measured on the Daily's first settled
    -- round: the rule computed 98000 msat owed to the winner, the 98 sat sat in the committee's own
    -- channel, and the payouts table held no row because that path spends an on-chain pool this custody
    -- has none of. One row per qualifier, written when the money is worked out, moved through once.
    -- (NO FEE_HOLDS TABLE IN A NEW STORE - the node fee's hold invoice, RULED 2026-09-25: an old store keeps its fee_holds table, unread.)

    CREATE TABLE IF NOT EXISTS winnings (
      entry_id  BLOB PRIMARY KEY REFERENCES entries(entry_id),
      round_id  BLOB NOT NULL,
      owed_msat INTEGER NOT NULL,
      state     TEXT NOT NULL,
      request   TEXT,
      why       TEXT NOT NULL,
      owed_ms   INTEGER NOT NULL,
      paid_ms   INTEGER
    );

    -- A WINNING SENT ON A FEDERATION ROUND (protocol/winnings-send.js): one row per entry and attempt - the send
    -- plan every signer node checked before it rebuilt the settlement, the contract it became, and the preimage the
    -- gateway revealed when it paid. A second attempt is the same winning re-sent after the first expired.
    CREATE TABLE IF NOT EXISTS winnings_sends (
      entry_id      BLOB NOT NULL REFERENCES entries(entry_id),
      attempt       INTEGER NOT NULL,
      round_id      BLOB NOT NULL,
      address       TEXT NOT NULL,
      invoice       TEXT NOT NULL,
      payment_hash  TEXT NOT NULL,
      invoice_msat  INTEGER NOT NULL,
      payout_msat   INTEGER NOT NULL,
      owed_msat     INTEGER NOT NULL,
      gateway_url   TEXT NOT NULL,
      gateway_pk    TEXT NOT NULL,
      expiration    INTEGER NOT NULL,
      txid          TEXT,
      out_idx       INTEGER,
      preimage      TEXT,
      state         TEXT NOT NULL,
      why           TEXT NOT NULL,
      planned_ms    INTEGER NOT NULL,
      updated_ms    INTEGER NOT NULL,
      PRIMARY KEY (entry_id, attempt)
    );

    -- A WALK-AWAY'S DONATION SENDS (RULED 2026-09-30, destination 1): the 25% of a walk-away's claimed lock sent to
    -- the round's donation set, one send per recipient, by the same Lightning-address send a winner is paid by. The
    -- winnings_sends columns, kept apart only because a recipient is no entry: entry_id here is the send's id,
    -- donationSendId(round, recipient index) (protocol/lock-settlement.js).
    CREATE TABLE IF NOT EXISTS donation_sends (
      entry_id      BLOB NOT NULL,
      attempt       INTEGER NOT NULL,
      round_id      BLOB NOT NULL,
      address       TEXT NOT NULL,
      invoice       TEXT NOT NULL,
      payment_hash  TEXT NOT NULL,
      invoice_msat  INTEGER NOT NULL,
      payout_msat   INTEGER NOT NULL,
      owed_msat     INTEGER NOT NULL,
      gateway_url   TEXT NOT NULL,
      gateway_pk    TEXT NOT NULL,
      expiration    INTEGER NOT NULL,
      txid          TEXT,
      out_idx       INTEGER,
      preimage      TEXT,
      state         TEXT NOT NULL,
      why           TEXT NOT NULL,
      planned_ms    INTEGER NOT NULL,
      updated_ms    INTEGER NOT NULL,
      PRIMARY KEY (entry_id, attempt)
    );

    -- THE UNREACHABLE WORDS A KEPT HELD DONATION ROW STOOD ON (kanban #4469, #4311): kept beside the row, so a restarted proposer hands the same
    -- plan out with them (in memory only, a restart served it with none and no seat that had not kept it took it again)
    CREATE TABLE IF NOT EXISTS held_send_words (
      round_id  BLOB NOT NULL,
      entry_id  BLOB NOT NULL,
      words     TEXT NOT NULL,
      PRIMARY KEY (round_id, entry_id)
    );

    CREATE TABLE IF NOT EXISTS held_final_ask (
      entry_id  BLOB PRIMARY KEY,
      round_id  BLOB NOT NULL,
      mark      BLOB NOT NULL,
      tick      INTEGER NOT NULL,
      held_ms   INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payout_address (
      entry_id  BLOB PRIMARY KEY REFERENCES entries(entry_id),
      round_id  BLOB NOT NULL,
      address   TEXT NOT NULL,
      named_ms  INTEGER NOT NULL,
      signature BLOB                       -- the entry's session key over the address (kanban #1071): a seat short of the entry checks it
    );

    CREATE TABLE IF NOT EXISTS stake_seen_tick (
      entry_id  BLOB PRIMARY KEY REFERENCES entries(entry_id),
      tick      INTEGER NOT NULL,
      seen_ms   INTEGER NOT NULL
    );

    -- THE HTLC'S EXPIRY HEIGHT, the one fact Lightning supplies when a hold is
    -- first seen paid (M3.3-30). A hold still HELD once this node's own chain
    -- is past it has gone back to its player, and the row says EXPIRED - the
    -- node's own arithmetic, never Lightning's later label. A table of its own
    -- so a store written before it gains it.
    CREATE TABLE IF NOT EXISTS hold_expiry (
      entry_id      BLOB PRIMARY KEY REFERENCES entries(entry_id),
      expiry_height INTEGER NOT NULL,
      seen_ms       INTEGER NOT NULL
    );

    -- WHEN AN INVOICE NOBODY PAYS RUNS OUT (M3.3-30): the moment this node
    -- issued it plus the expiry it asked Lightning for. Its own number, never
    -- read back; an unpaid row still HELD past it is EXPIRED - nothing was ever
    -- sent. A table of its own so a store written before it gains it.
    CREATE TABLE IF NOT EXISTS invoice_expiry (
      entry_id    BLOB PRIMARY KEY REFERENCES entries(entry_id),
      expires_ms  INTEGER NOT NULL
    );

    -- WHAT A ROUND OWES AND WHETHER IT HAS BEEN PAID (9.4's qualifying tail).
    --
    -- One row per round, not per entry: the payout is ONE transaction spending
    -- ONE pool output, so PAYOUT_QUEUED and PAID are facts about the round.
    -- The state is written BEFORE the spend goes out, for the same reason
    -- SETTLE_REQUESTED is written before a settle - a node that died in between must find
    -- out what happened rather than assume nothing did.
    CREATE TABLE IF NOT EXISTS payouts (
      round_id   BLOB PRIMARY KEY,
      table_id   BLOB NOT NULL,
      state      TEXT NOT NULL,
      why        TEXT NOT NULL,
      txid       BLOB,
      raw        BLOB,
      updated_ms INTEGER NOT NULL,
      -- WHAT THE ROUND STILL OWES BECAUSE IT IS TOO SMALL TO SEND.
      --
      -- A payout row under the relay floor is not an output and is not a loss:
      -- the sats stay in the pool and the debt is written here, so a round is
      -- never quietly finished while somebody is short. Round-scoped on
      -- purpose - a balance that accumulates ACROSS rounds is a policy this
      -- schema does not invent.
      owed_sats  INTEGER NOT NULL DEFAULT 0,
      owed_count INTEGER NOT NULL DEFAULT 0
    );

    -- THIS SIGNER NODE'S NONCE PAIR FOR A ROUND'S SPEND, AND IT OUTLIVES THE PROCESS.
    --
    -- It lived in a Map on PoolSigning and died with the daemon, and letter
    -- 19 measured what that costs: a second asker after a restart got FRESH
    -- nonces from all five signer nodes, a new signature, and a different txid over
    -- the same input - a conflicting spend of the pool. Before the restart the
    -- same asker got the same commitments back and rebuilt the IDENTICAL
    -- transaction, which is harmless. The difference was only the memory.
    --
    -- So it is on disk, one row per round, keyed by the round: this node holds
    -- one signer node, and a signer node is one signature. signer_node_id is stored beside it so
    -- a store that somehow met a different share refuses rather than signing
    -- with a pair that is not its own.
    --
    -- hiding and binding are the SECRET scalars and are cleared the moment
    -- the pair is used - spent_share is what a retry gets after that, which
    -- is enough to answer twice and not enough to sign twice.
    CREATE TABLE IF NOT EXISTS pool_nonces (
      round_id       BLOB PRIMARY KEY,
      signer_node_id        TEXT NOT NULL,
      sighash        BLOB NOT NULL,
      hiding         BLOB,
      binding        BLOB,
      commit_hiding  BLOB NOT NULL,
      commit_binding BLOB NOT NULL,
      spent_list     BLOB,
      spent_share    BLOB,
      attempt        INTEGER NOT NULL DEFAULT 0,
      updated_ms     INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS identity (
      one    INTEGER PRIMARY KEY CHECK (one = 0),
      secret BLOB NOT NULL,
      pubkey BLOB NOT NULL
    );

    -- THE COMMITTEE'S OWN KEY, MADE WITHOUT A DEALER (M3.3 item 14).
    --
    -- One row per EPOCH, and an epoch is the set of signer nodes: the owner's rule is
    -- that a DKG runs once per committee and not once per round, because the
    -- pool is one P2TR output across rounds and a per-round key would mint a
    -- new address every round. The same signer nodes keep the same key until the
    -- committee changes, and a changed committee is a different epoch_id.
    --
    -- WHAT IS KEPT AND WHY. mine is this signer node's own contribution, bytes and
    -- all: a restart must serve the SAME deal to a peer that has already seen
    -- it, because re-dealing would publish a second polynomial under a second
    -- id and the signer nodes that combined the first would be holding shares of a
    -- key nobody else has. share is this signer node's share of the group secret -
    -- the sum of what it was dealt, normalised - and it is the one secret in
    -- this table; it is written only when every signer node has contributed.
    -- group_pubkey is public and is stored beside it so a signer node can answer
    -- what the committee's key is without redoing the sum.
    CREATE TABLE IF NOT EXISTS dkg_epochs (
      epoch_id     BLOB PRIMARY KEY,
      signer_nodes        BLOB NOT NULL,      -- the committee, 32 bytes each, sorted
      mine         BLOB,               -- this signer_node's own encoded contribution
      share        BLOB,               -- 32 bytes, this signer_node's share of the secret
      signer_node_no      INTEGER,            -- its x on the polynomial, 1..n
      group_pubkey BLOB,               -- 33 bytes, compressed and even-y
      negated      INTEGER NOT NULL DEFAULT 0,
      updated_ms   INTEGER NOT NULL
    );

    -- The contributions this node has ACCEPTED, one per dealer per epoch.
    --
    -- Keyed by (epoch, dealer) so a signer node that deals twice is one row and not
    -- two: dealing again after seeing everybody else's commitments is how a
    -- signer node would steer the group key, and the primary key is the whole of the
    -- mechanism that stops it.
    CREATE TABLE IF NOT EXISTS dkg_contributions (
      epoch_id   BLOB NOT NULL,
      dealer     BLOB NOT NULL,
      bytes      BLOB NOT NULL,
      accepted_ms INTEGER NOT NULL,
      PRIMARY KEY (epoch_id, dealer)
    );

    -- THE ONE SET THIS NODE SIGNED FOR AN EPOCH'S KEY (kanban #4051, ruling #4050 comment 12366): the
    -- signed agreement over the qualified set Q it combines, written once and never replaced, so a
    -- restart can never sign a second set for the same round's key.
    CREATE TABLE IF NOT EXISTS dkg_signed_sets (
      epoch_id   BLOB PRIMARY KEY,
      bytes      BLOB NOT NULL,
      at_ms      INTEGER NOT NULL
    );

    -- THIS NODE'S OWN MESSAGES OF THE CLAIM KEY'S NUMBERED ATTEMPTS (kanban #4056, ruling #4055 comment 12407): its proposal,
    -- its SIGN and its ABANDON of each attempt (kind, k), and 'formed' for the attempt its share was kept from. Written once
    -- each - INSERT OR IGNORE - so a restart can never sign attempt k after ABANDON(k), nor two proposals of one attempt.
    CREATE TABLE IF NOT EXISTS dkg_attempts (
      epoch_id   BLOB NOT NULL,
      kind       TEXT NOT NULL,
      k          INTEGER NOT NULL,
      bytes      BLOB NOT NULL,
      at_ms      INTEGER NOT NULL,
      PRIMARY KEY (epoch_id, kind, k)
    );

    -- A COMMITTEE'S CLAIM-KEY EPOCHS (kanban #4450, ruling #4450 comment 13470): epoch 0 is the committee's first key under its plain
    -- epoch id and has no row; each later epoch this node opened or joined has one - its DKG epoch id, the committee's base id, its
    -- number and the seating close its attempt clock counts from (D = it + 30 s; lowered only before D, to the earliest a member names).
    CREATE TABLE IF NOT EXISTS claim_key_epochs (
      epoch_id   BLOB PRIMARY KEY,
      base_id    BLOB NOT NULL,
      key_epoch  INTEGER NOT NULL,
      seating_close_ms INTEGER NOT NULL,
      opened_ms  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS claim_key_epochs_base ON claim_key_epochs (base_id, key_epoch);

    -- Sparse, because a liquidation is rare, and keyed the same way so a
    -- repeat cannot double a strike.
    CREATE TABLE IF NOT EXISTS liquidations (
      round_id  BLOB NOT NULL,
      entry_id  BLOB NOT NULL REFERENCES entries(entry_id),
      tick      INTEGER NOT NULL,
      size      INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, tick)
    );

    -- WHAT WENT ON THE BED, and it is an input like the strikes above.
    --
    -- How hard the war hunts a truck is decided by its load, and until letter
    -- 40 that number was written straight into the page's own core and stored
    -- NOWHERE - so this node replayed every run at heat zero and drew every
    -- ghost from it. Sparse for the same reason and keyed the same way: a
    -- load is declared at roll-out and rarely again, and a repeat must not
    -- become a second declaration.
    CREATE TABLE IF NOT EXISTS loads (
      round_id  BLOB NOT NULL,
      entry_id  BLOB NOT NULL REFERENCES entries(entry_id),
      tick      INTEGER NOT NULL,
      fee_sats  INTEGER NOT NULL,
      btc_hund  INTEGER NOT NULL,
      room      INTEGER,
      PRIMARY KEY (round_id, entry_id, tick)
    );

    -- THE LIVE TAPE a run's page handed its core before any sample (batch.js): 64 prices, oldest first, little-endian i32.
    CREATE TABLE IF NOT EXISTS tapes (
      round_id  BLOB NOT NULL,
      entry_id  BLOB NOT NULL REFERENCES entries(entry_id),
      tick      INTEGER NOT NULL,
      prices    BLOB NOT NULL,
      PRIMARY KEY (round_id, entry_id, tick)
    );

    -- THE LIVE PRICE SAMPLES a run's page handed its core (batch.js), one at a tick: the tape the war was fought on.
    CREATE TABLE IF NOT EXISTS samples (
      round_id  BLOB NOT NULL,
      entry_id  BLOB NOT NULL REFERENCES entries(entry_id),
      tick      INTEGER NOT NULL,
      price     INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, tick)
    );

    -- WHAT THIS NODE REPLAYED AND SIGNED, section 13's PlayerResult.
    --
    -- A node that signs a result and keeps it nowhere has told nobody: five
    -- of seven can only agree on results that can be handed over. Stored as
    -- the signed record - body then signature, the protocol's own 232-byte
    -- shape - so what is served is exactly what was signed rather than a
    -- re-encoding that might differ by a byte.
    --
    -- Keyed by the SIGNER as well as the run, because a node keeps the
    -- results of others beside its own and one signer node may hold only one.
    CREATE TABLE IF NOT EXISTS results (
      round_id    BLOB NOT NULL,
      entry_id    BLOB NOT NULL REFERENCES entries(entry_id),
      node_pubkey BLOB NOT NULL,
      result_id   BLOB NOT NULL,
      bytes       BLOB NOT NULL,
      seen_ms     INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, node_pubkey)
    );

    -- A SETTLEMENT SIGNER NODE'S WORD THAT IT POSTED A RUN'S TRANSCRIPT (P2, 13A),
    -- its own and the other signer nodes', one per signer node. A result is FINAL only once
    -- the round's threshold of these agree, and W opens when that was so here.
    CREATE TABLE IF NOT EXISTS postings (
      round_id    BLOB NOT NULL,
      entry_id    BLOB NOT NULL,
      signer_node_pubkey BLOB NOT NULL,
      bytes       BLOB NOT NULL,
      seen_ms     INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, signer_node_pubkey)
    );

    -- A COMMITTEE SIGNER NODE'S RE-RUN OF A SUSPENDED RESULT (13A), its own and the
    -- other signer nodes', one per signer node: counted to 5 of 7, it replaces SUSPENDED.
    CREATE TABLE IF NOT EXISTS reruns (
      round_id    BLOB NOT NULL,
      entry_id    BLOB NOT NULL,
      signer_node_pubkey BLOB NOT NULL,
      bytes       BLOB NOT NULL,
      seen_ms     INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, signer_node_pubkey)
    );

    -- A SLASH PROOF THIS NODE FILED (5A.3B step 1): REPLAY_CONTRADICTS against
    -- a signer node that signed a result the committee's re-run contradicted, with the
    -- signed result beside it. One per accused signer node per run.
    CREATE TABLE IF NOT EXISTS slash_proofs (
      round_id    BLOB NOT NULL,
      entry_id    BLOB NOT NULL,
      node_pubkey BLOB NOT NULL,
      proof_id    BLOB NOT NULL,
      bytes       BLOB NOT NULL,
      seen_ms     INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, node_pubkey)
    );
    -- AND THE PROOFS AGAINST AN AGREED RE-RUN'S SIGNERS (§13A, RULED 2026-09-24, slice C2c): their own table, one row
    -- per (round, entry, signer), so a node that signed both the first result and the re-run is filed against once
    -- in each and never collides with its first-result row. The bytes are the proof and the signed re-run beside it.
    CREATE TABLE IF NOT EXISTS rerun_slash_proofs (
      round_id    BLOB NOT NULL,
      entry_id    BLOB NOT NULL,
      node_pubkey BLOB NOT NULL,
      proof_id    BLOB NOT NULL,
      bytes       BLOB NOT NULL,
      seen_ms     INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, node_pubkey)
    );

    -- SLASH PROOFS AGAINST CONTRADICTED AUDITS (§13A.1, kanban #724, #725): one per (round, auditor), since one AUDIT vouched for
    -- every entry of the round and one bond pays for it; entry_id is the entry whose contradicted run the proof names. The bytes are
    -- the proof, the AUDIT and its signature, and the rows its results_hash is over.
    -- THE JUSTIFICATIONS OF A FORFEIT HANDED IN HERE (kanban #6262, forfeit-reason.js): one per entry, each checked before it is kept - the entry's two marks
    -- for one tick, or the run it copies - for whoever judges a proof against a signer of that FORFEIT.
    CREATE TABLE IF NOT EXISTS forfeit_reasons (
      round_id BLOB NOT NULL,
      entry_id BLOB NOT NULL,
      bytes    BLOB NOT NULL,
      seen_ms  INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id)
    );
    CREATE TABLE IF NOT EXISTS audit_slash_proofs (
      round_id    BLOB NOT NULL,
      node_pubkey BLOB NOT NULL,
      entry_id    BLOB NOT NULL,
      proof_id    BLOB NOT NULL,
      bytes       BLOB NOT NULL,
      seen_ms     INTEGER NOT NULL,
      PRIMARY KEY (round_id, node_pubkey)
    );

    -- TWO DIFFERENT RESULTS ONE SIGNER NODE SIGNED ABOUT ONE RUN (5A.3 row 1, kanban #986): the results table keeps one per signer, so the second
    -- is kept here the moment it arrives, or it is gone. One row per (round, entry, node), as a proof is stored; proof_id and bytes are set
    -- when the proof is filed, which waits for the advertisement that names the bond. The bytes are the proof and both signed results.
    CREATE TABLE IF NOT EXISTS double_results (
      round_id    BLOB NOT NULL,
      entry_id    BLOB NOT NULL,
      node_pubkey BLOB NOT NULL,
      first       BLOB NOT NULL,
      second      BLOB NOT NULL,
      proof_id    BLOB,
      bytes       BLOB,
      seen_ms     INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, node_pubkey)
    );

    -- A CENSUS THIS NODE DERIVED AND CHECKED AGAINST ITS ROUND'S OWN ROOT (OPEN-LIST-2140 item 4): a pure function of the
    -- chain below its height, so it is kept across a restart - a cold derivation held a starting seat's loop 2.7 s each.
    CREATE TABLE IF NOT EXISTS census_kept (
      key      TEXT PRIMARY KEY,
      body     TEXT NOT NULL,
      kept_ms  INTEGER NOT NULL
    );

    -- THE CENSUS KEY'S RUNS (5A.3B, kanban #972, census-key-store.js), beside the claim keys' tables and sharing nothing with them. A deal is the signed
    -- wire bytes, one per dealer per run, the first standing. census_key_held is this node's shares of a key that stands, the one secret here,
    -- and it is kept for as long as anything names the key. census_key_anchors and census_key_scan are what the forward scan of "ARN" 'K'
    -- found and how far it read (kanban #1041 answer 2): kept across restarts, and it has no lookback window.
    CREATE TABLE IF NOT EXISTS census_key_runs (
      run_id      BLOB PRIMARY KEY,
      epoch       INTEGER NOT NULL,
      state       TEXT NOT NULL,
      updated_ms  INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS census_key_deals (
      run_id      BLOB NOT NULL,
      dealer      BLOB NOT NULL,
      wire        BLOB NOT NULL,
      accepted_ms INTEGER NOT NULL,
      PRIMARY KEY (run_id, dealer)
    );
    CREATE TABLE IF NOT EXISTS census_key_complaints (
      run_id  BLOB NOT NULL,
      dealer  BLOB NOT NULL,
      node    BLOB NOT NULL,
      bytes   BLOB NOT NULL,
      PRIMARY KEY (run_id, dealer, node)
    );
    -- TWO SIGNED DEALS OF ONE DEALER IN ONE RUN (kanban #4656): the proof that it equivocated, both wires, kept so the dealer is dropped and the proof passed on
    CREATE TABLE IF NOT EXISTS census_key_twins (
      run_id  BLOB NOT NULL,
      dealer  BLOB NOT NULL,
      wire_a  BLOB NOT NULL,
      wire_b  BLOB NOT NULL,
      PRIMARY KEY (run_id, dealer)
    );
    CREATE TABLE IF NOT EXISTS census_key_statements (
      run_id     BLOB NOT NULL,
      node       BLOB NOT NULL,
      record_id  BLOB NOT NULL,
      signature  BLOB NOT NULL,
      PRIMARY KEY (run_id, node, record_id)
    );
    CREATE TABLE IF NOT EXISTS census_key_held (
      public_key   BLOB NOT NULL,
      epoch        INTEGER NOT NULL,
      run_id       BLOB NOT NULL,
      record       BLOB NOT NULL,
      negated      INTEGER NOT NULL,
      shares       TEXT NOT NULL,
      commitments  BLOB NOT NULL,
      updated_ms   INTEGER NOT NULL,
      PRIMARY KEY (public_key, epoch)
    );
    CREATE TABLE IF NOT EXISTS census_key_anchors (
      height      INTEGER NOT NULL,
      idx         INTEGER NOT NULL,
      block_hash  TEXT NOT NULL,
      txid        TEXT NOT NULL,
      record_id   BLOB NOT NULL,
      kind        TEXT NOT NULL,
      body        BLOB,
      stands      INTEGER NOT NULL,
      why         TEXT,
      PRIMARY KEY (height, idx)
    );
    CREATE TABLE IF NOT EXISTS census_key_scan (
      height  INTEGER PRIMARY KEY,
      hash    TEXT NOT NULL
    );
    -- The epoch this seat's ARENA_REQUIRE_CENSUS_DEAL_PROOF named when it last ran, and the epoch it sits out for a change of it (census-key-form.js, kanban #7945). One row.
    CREATE TABLE IF NOT EXISTS census_key_form (
      id          INTEGER PRIMARY KEY CHECK (id = 1),
      from_epoch  INTEGER,
      sits_out    INTEGER
    );

    -- A DONATION OUTPUT THIS SIGNER NODE VERIFIED (2026-10-03, FEDERATION.md "Donations in the federation"): a
    -- payout contract in the player's lock transaction paying one recipient key its share. One output is one entry's.
    -- Indexed by key: what a dev's client asks for (GET /donations?key=).
    CREATE TABLE IF NOT EXISTS donation_outputs (
      outpoint      TEXT PRIMARY KEY,
      entry_id      BLOB NOT NULL,
      round_id      BLOB NOT NULL,
      federation_id BLOB NOT NULL,
      recipient_pk  TEXT NOT NULL,
      amount_msat   TEXT NOT NULL,
      contract_id   TEXT NOT NULL,
      verified_ms   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS donation_outputs_by_key ON donation_outputs (recipient_pk, verified_ms);

    -- THE BACKFILL (2026-10-07): a settlement recovered from the federation, passed over once for its donation-key outputs
    CREATE TABLE IF NOT EXISTS donation_backfill (
      round_id  BLOB PRIMARY KEY,
      indexed   INTEGER NOT NULL,
      why       TEXT,
      made_ms   INTEGER NOT NULL
    );
    -- AND HOW OFTEN IT COULD NOT REBUILD ONE: marked checked after BACKFILL_TRIES such passes
    CREATE TABLE IF NOT EXISTS donation_backfill_tries (
      round_id  BLOB PRIMARY KEY,
      tries     INTEGER NOT NULL,
      last_ms   INTEGER NOT NULL
    );

    -- AN ATTESTED ROUND'S OUTCOME (§0A.7a): every attestation that stood for the round when it came, by the
    -- id of what its attestors signed. One outcome is the round's result; two of different outcomes are the proof the
    -- attestors contradicted themselves (the round settles on neither). Never deleted.
    CREATE TABLE IF NOT EXISTS outcome_attestations (
      body_id      BLOB PRIMARY KEY,
      round_id     BLOB NOT NULL,
      outcome      INTEGER NOT NULL,
      observed_ms  INTEGER NOT NULL,
      bytes        BLOB NOT NULL,
      received_ms  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS outcome_attestations_round ON outcome_attestations (round_id);

    -- A MARKET ON A GAME'S OUTCOME (feature 6, §0A.7d): what stands where an attestation would - the source round's
    -- RoundResult (its encoded bytes) with the source committee's BIP-340 signatures that made it stand (JSON [{ key,
    -- signature }] in hex) and the source round's contract as this seat verified it against its id, so any seat re-verifies
    -- the settlement from these bytes and the census. The outcome is the market outcome the result maps to, or 255 (0xff,
    -- GAME_MARKET_REFUND) for a VOID: a result the market refunds (Tick Tock FLAT), or - result_id 32 zero bytes, no result -
    -- a source round that can never fit the market (why says which). observed_ms: when the result was knowable, the source
    -- round's end. Kept once per (market round, result); two standing results of different outcomes are the committee
    -- contradicting itself, and the round settles on neither (attested.js outcomeStanding). Never deleted.
    CREATE TABLE IF NOT EXISTS game_outcomes (
      round_id        BLOB NOT NULL,
      result_id       BLOB NOT NULL,
      source_round_id BLOB NOT NULL,
      outcome         INTEGER NOT NULL,
      why             TEXT,
      result          BLOB NOT NULL,
      sigs            TEXT NOT NULL,
      source          BLOB NOT NULL,
      observed_ms     INTEGER NOT NULL,
      received_ms     INTEGER NOT NULL,
      PRIMARY KEY (round_id, result_id)
    );

    -- A MARKET ROUND'S STATE (kanban #1151; attested.js MARKET_STATE, marketTransition): no row is OPEN; ATTESTED (one standing
    -- outcome inside its objection window, first_ms and final_at_ms fixed), then FINAL or VOID - TERMINAL, never changed
    -- after: the triggers below refuse any update or delete of a terminal row, and the node moves a row only by compare-and-set
    -- (round.js casMarketState). outcome is the outcome index, value a scalar market's signed value (decimal), reason a VOID's
    -- ('deadline', 'dispute', 'game'), at_ms when the state was reached on this seat's clock. A store made before this table
    -- has no rows: each round's state is derived once from its held evidence and persisted on its first read.
    CREATE TABLE IF NOT EXISTS market_states (
      round_id     BLOB PRIMARY KEY,
      state        TEXT NOT NULL CHECK (state IN ('ATTESTED', 'FINAL', 'VOID')),
      outcome      INTEGER,
      value        TEXT,
      observed_ms  INTEGER,
      first_ms     INTEGER,
      final_at_ms  INTEGER,
      reason       TEXT,
      why          TEXT,
      at_ms        INTEGER NOT NULL
    );
    -- ONE WAY OUT (ruling 19718, kanban #7117): a VOID this seat reached only because it saw nothing by the deadline yields to an outcome proven held in
    -- time (game-market.js takeLateOutcome) - to ATTESTED or FINAL, with an attestation of the round on file from before that deadline (at_ms). A VOID by
    -- dispute or by a game's result, and FINAL, never change. Made anew on every open, so a store made before takes it.
    DROP TRIGGER IF EXISTS market_states_terminal_update;
    CREATE TRIGGER market_states_terminal_update BEFORE UPDATE ON market_states
      WHEN OLD.state IN ('FINAL', 'VOID') AND NOT (OLD.state = 'VOID' AND OLD.reason IS 'deadline' AND NEW.state IN ('ATTESTED', 'FINAL') AND NEW.round_id = OLD.round_id
        AND EXISTS (SELECT 1 FROM outcome_attestations a WHERE a.round_id = OLD.round_id AND a.received_ms < OLD.at_ms)) BEGIN SELECT RAISE(ABORT, 'a terminal market state is never changed'); END;
    -- ONE EXCEPTION (kanban #4671): a deadline VOID whose round is gone - the unused-round prune (transcript-prune.js) deletes the rounds row
    -- first and then that VOID, which only a read of the unused round past its deadline had persisted. Made anew on every open, so a store
    -- made before takes it; any other terminal row, and a deadline VOID of a round still held, is still never deleted.
    DROP TRIGGER IF EXISTS market_states_terminal_delete;
    CREATE TRIGGER market_states_terminal_delete BEFORE DELETE ON market_states
      WHEN OLD.state IN ('FINAL', 'VOID') AND NOT (OLD.state = 'VOID' AND OLD.reason IS 'deadline' AND NOT EXISTS (SELECT 1 FROM rounds WHERE round_id = OLD.round_id))
      BEGIN SELECT RAISE(ABORT, 'a terminal market state is never deleted'); END;

    -- A HEAD-TO-HEAD ENTRY'S REVEALED MOVE: the (move, salt) that hashed to the commitment its entry named,
    -- taken by this seat's door inside the reveal window or pulled from a peer at the round's close. One per entry; never
    -- deleted - it is what the round's results were decided from.
    -- THE MARKET ORDER BOOK (comment 1127). An ORDER is an entry with a limit price whose stake lock and fee lock
    -- this seat verified; received_ms is when it became tradable here (both locks verified), batch the batch it is in
    -- (NULL while it waits). Kept once by its entry id.
    CREATE TABLE IF NOT EXISTS market_orders (
      order_id    TEXT PRIMARY KEY,
      round_id    BLOB NOT NULL,
      body        TEXT NOT NULL,
      received_ms INTEGER NOT NULL,
      batch       INTEGER
    );
    CREATE INDEX IF NOT EXISTS market_orders_round ON market_orders (round_id, batch);
    -- A CANCEL OR A SELL of a market entry, signed by its session key: it takes effect only in a certified batch.
    CREATE TABLE IF NOT EXISTS market_book_events (
      event_id    TEXT PRIMARY KEY,
      round_id    BLOB NOT NULL,
      kind        TEXT NOT NULL,
      entry_id    TEXT NOT NULL,
      body        TEXT NOT NULL,
      received_ms INTEGER NOT NULL,
      batch       INTEGER
    );
    CREATE INDEX IF NOT EXISTS market_book_events_round ON market_book_events (round_id, batch);
    -- ONE BATCH THIS SEAT SIGNED OR WAS SHOWN CERTIFIED: its record (orders, cancels, sells, leader and its signature), its id,
    -- this seat's own signature (none if it only imported the certificate), and - once at least the threshold of the round's
    -- seats signed it - the certificate. Only a certified batch is in the book. One per (round, batch).
    CREATE TABLE IF NOT EXISTS market_batches (
      round_id    BLOB NOT NULL,
      k           INTEGER NOT NULL,
      batch_id    TEXT NOT NULL,
      record      TEXT NOT NULL,
      own_sig     TEXT,
      certificate TEXT,
      stored_ms   INTEGER NOT NULL,
      reports     TEXT,
      PRIMARY KEY (round_id, k)
    );
    -- the batches still waiting for their certificate, read on every order tick (kanban #576: a full scan of every batch, every 500 ms)
    CREATE INDEX IF NOT EXISTS market_batches_open ON market_batches (round_id) WHERE certificate IS NULL;
    -- A BATCH THIS SEAT DECLINED: it did not sign it and never will, so a leader can show the batch can no longer be certified.
    CREATE TABLE IF NOT EXISTS market_batch_declines (
      round_id    BLOB NOT NULL,
      k           INTEGER NOT NULL,
      PRIMARY KEY (round_id, k)
    );
    -- A BATCH THIS SEAT, ITS LEADER, SKIPPED (kanban #5213, spec ruling 15989 A): k-1 was pending when it led k, so it made no set. The skip is
    -- final: this seat never leads k again and never signs a set of it, across a restart. why: the reason its lead gave.
    CREATE TABLE IF NOT EXISTS market_batch_skips (
      round_id    BLOB NOT NULL,
      k           INTEGER NOT NULL,
      why         TEXT NOT NULL,
      skipped_ms  INTEGER NOT NULL,
      PRIMARY KEY (round_id, k)
    );
    -- A SEAT'S DECLINE OF A BATCH IT SIGNED A SET OF (kanban #3384): equivocation, slashable - its signed set (batch_id, set_sig) and its
    -- signed decline of k (decline_sig, over batchDeclineId), kept as they came. The decline never counts toward a void.
    -- k'S LEADER SIGNED TWO SETS OF k (RULED #4426, kanban #4184; version 40): the pair of leader-signed records, the proof that voids k at this
    -- seat; no certificate of k is taken after it. The leader is listed here as an equivocator on k.
    CREATE TABLE IF NOT EXISTS market_batch_leader_equivocations (
      round_id BLOB NOT NULL, k INTEGER NOT NULL, leader TEXT NOT NULL, record_a TEXT NOT NULL, record_b TEXT NOT NULL, seen_ms INTEGER NOT NULL,
      PRIMARY KEY (round_id, k)
    );
    CREATE TABLE IF NOT EXISTS market_batch_equivocations (
      round_id    BLOB NOT NULL,
      k           INTEGER NOT NULL,
      seat        TEXT NOT NULL,
      decline_sig TEXT NOT NULL,
      batch_id    TEXT NOT NULL,
      set_sig     TEXT NOT NULL,
      seen_ms     INTEGER NOT NULL,
      PRIMARY KEY (round_id, k, seat)
    );
    -- A BATCH SHOWN VOID (kanban #1150, order-batch.js BATCH.VOID): enough seats declined it that it can never be certified - for good.
    CREATE TABLE IF NOT EXISTS market_batch_voids (
      round_id    BLOB NOT NULL,
      k           INTEGER NOT NULL,
      PRIMARY KEY (round_id, k)
    );

    -- A MARKET ENTRY ITS PLAYER CANCELLED: signed with the entry's session key before the round's entry close,
    -- taken at this seat's door or pulled from a peer before settlement. One per entry; the entry is out of the round's table
    -- from then on, and its stake and fee locks come back at once by the return door.
    CREATE TABLE IF NOT EXISTS market_cancels (
      entry_id    BLOB PRIMARY KEY,
      round_id    BLOB NOT NULL,
      signature   BLOB NOT NULL,
      received_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS market_cancels_round ON market_cancels (round_id);
    -- A CANCEL THIS SEAT'S PLAYER DOOR TOOK, STILL TO BE HANDED ON (kanban #1875, #1909, #1950): retried until every other seat of the round
    -- holds it or the round's entry close (close_ms) shuts their doors, across a restart; done = 1 once that is so. Never removed.
    CREATE TABLE IF NOT EXISTS market_cancel_handons (
      entry_id    BLOB PRIMARY KEY,
      round_id    BLOB NOT NULL,
      close_ms    INTEGER NOT NULL,
      done        INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS market_cancel_handons_open ON market_cancel_handons (done);

    -- A HEAD-TO-HEAD ENTRY'S IDENTITY: the player's identity key, signed by it over (round, entry, key) -
    -- what a score across rounds links its rounds by. Kept once per entry. And each round's match record as this seat
    -- counted and signed it: the two identities, their score, the round it continued.
    CREATE TABLE IF NOT EXISTS h2h_identities (
      entry_id    BLOB PRIMARY KEY,
      round_id    BLOB NOT NULL,
      identity    BLOB NOT NULL,
      sig         BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS h2h_identities_identity ON h2h_identities (identity);
    CREATE TABLE IF NOT EXISTS match_records (
      round_id    BLOB PRIMARY KEY,
      record      TEXT NOT NULL,
      sig         TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS head_to_head_reveals (
      round_id    BLOB NOT NULL,
      entry_id    BLOB NOT NULL,
      move        INTEGER NOT NULL,
      salt        BLOB NOT NULL,
      received_ms INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id)
    );
    -- A HEAD-TO-HEAD ROUND'S ONE DECISION AT THIS SEAT (kanban #2625): the verdicts and the reveal set they were decided over, kept
    -- before the first verdict is signed; every later close or retry of the round signs from it and never decides again.
    CREATE TABLE IF NOT EXISTS head_to_head_decisions (
      round_id    BLOB PRIMARY KEY,
      decision    TEXT NOT NULL
    );

    -- A STAKE LOCK THIS SIGNER NODE VERIFIED (23.1 step 5): the contract the player
    -- handed over, the federation's id for it, and where it sits.
    -- A STAKE LOCKED FOR A ROUND THIS SIGNER NODE REFUSES, AND NEVER ENTERED (§23.2 row REFUSEDAlice
    -- 2026-10-06): kept under the id of this node's own accepted handout for the round that the lock's image is A0 of, so
    -- the forfeit (asked by round and that id) returns it to the player at once.
    CREATE TABLE IF NOT EXISTS refused_locks (
      handout_id   BLOB PRIMARY KEY,
      round_id     BLOB NOT NULL,
      outpoint     TEXT NOT NULL,
      fields       TEXT NOT NULL,
      contract_id  TEXT NOT NULL,
      kept_ms      INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stake_locks (
      entry_id     BLOB PRIMARY KEY,
      round_id     BLOB NOT NULL,
      outpoint     TEXT NOT NULL,
      fields       TEXT NOT NULL,
      contract_id  TEXT NOT NULL,
      verified_ms  INTEGER NOT NULL
    );

    -- A QUALIFIER'S STAKE LOCK, RELEASED (§23.2 row 1, W5b): the committee's
    -- forfeit signature over the lock's contract id, which only the lock's
    -- refund key can spend. The signer node's record that it released the stake.
    -- THE ROUND'S ONE SETTLEMENT OF ITS LOSERS' STAKE LOCKS (W4): the txid the
    -- signer nodes rebuilt, their combined claim_pk signature over it, and where it
    -- stands - SUBMITTING is written before the federation is asked, so a signer node
    -- that died there knows it signed.
    -- A FEE LOCK THIS SIGNER NODE VERIFIED (Pick A, §23.1 step 5, F5): the entry's 2%
    -- node fee locked to H(F), claimed for the sitting signer nodes in the round's one
    -- settlement with the F the entry hands over openly.
    CREATE TABLE IF NOT EXISTS fee_locks (
      entry_id     BLOB PRIMARY KEY,
      round_id     BLOB NOT NULL,
      outpoint     TEXT NOT NULL,
      fields       TEXT NOT NULL,
      contract_id  TEXT NOT NULL,
      verified_ms  INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS lock_settlements (
      round_id     BLOB PRIMARY KEY,
      txid         TEXT NOT NULL,
      message      BLOB NOT NULL,
      signature    BLOB NOT NULL,
      state        TEXT NOT NULL,
      why          TEXT NOT NULL,
      made_ms      INTEGER NOT NULL
    );
    -- kanban #4835: the Nostr books' walk (nostr-results.js acceptedNotInWalk) reads ACCEPTED rows from a made_ms on, not the whole table
    CREATE INDEX IF NOT EXISTS lock_settlements_state_made ON lock_settlements (state, made_ms);

    -- A SERIES' PUBLICATION FEE, PROVEN (§5A.5publisher-payout.js): the first confirmed publication's txid and the
    -- fee its parents prove - paid back to the series' creator in the first of its rounds with entries.
    CREATE TABLE IF NOT EXISTS series_publications (
      series_id BLOB PRIMARY KEY,
      txid      TEXT NOT NULL,
      fee_sats  TEXT NOT NULL
    );

    -- ...AND THE PROOF ITSELF (kanban #2638): the publication's raw bytes and the parents that prove its fee, hex, kept beside the row so
    -- every other seat of the series' paying round can pull it (GET /series-publication) and check it against its own chain
    CREATE TABLE IF NOT EXISTS series_publication_proofs (
      series_id BLOB PRIMARY KEY,
      tx        TEXT NOT NULL,
      parents   TEXT NOT NULL
    );

    -- A VERSION-40 SERIES' PUBLICATION PROOFS ITS CREATOR SIGNED (kanban #4284, ruling #4447): the creator's BIP-340 signature over
    -- (series id, txid), txid hex in the order the row above keeps; only a transaction named here can be the series' publication
    CREATE TABLE IF NOT EXISTS series_publication_sigs (
      series_id BLOB NOT NULL,
      txid      TEXT NOT NULL,
      sig       BLOB NOT NULL,
      PRIMARY KEY (series_id, txid)
    );

    -- A ROUND'S CREATOR SIGNATURE (§6): the BIP-340 signature by the key the contract names over its id, kept
    -- beside the round as the id is (a signature is never inside the bytes it signs), and served at GET /round-creator.
    CREATE TABLE IF NOT EXISTS round_creators (
      round_id  BLOB PRIMARY KEY,
      signature BLOB NOT NULL
    );

    -- THE ACKS A SEAT JOINED A SETTLEMENT'S SIGNING ON (§5A.3, kanban #1040), and the table they name, served by GET /settlement-acks.
    -- scope: empty for the round's own settlement, else a late entry's id or a federation's id in hex. Kept for every transaction acked,
    -- landed or not.
    CREATE TABLE IF NOT EXISTS settlement_acks (
      round_id BLOB NOT NULL,
      scope    TEXT NOT NULL,
      txid     TEXT NOT NULL,
      table_id BLOB NOT NULL,
      tbl      BLOB NOT NULL,
      acks     BLOB NOT NULL,
      made_ms  INTEGER NOT NULL,
      PRIMARY KEY (round_id, scope, txid)
    );

    -- A FALSE TABLE, FILED (§5A.3 table row, kanban #1040): one proof per seat that acked it. The bytes are the proof and all it stands on.
    CREATE TABLE IF NOT EXISTS table_slash_proofs (
      proof_id    BLOB PRIMARY KEY,
      round_id    BLOB NOT NULL,
      node_pubkey BLOB NOT NULL,
      bytes       BLOB NOT NULL,
      seen_ms     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS table_slash_proofs_round ON table_slash_proofs (round_id);
    -- A FALSE CLIENT'S PROOF (§25B.7, protocol 41, kanban #3983): a node's signed /play or /asset answer whose body its manifest does not name; kept once by its id
    CREATE TABLE IF NOT EXISTS client_slash_proofs (
      proof_id    BLOB PRIMARY KEY,
      round_id    BLOB NOT NULL,
      node_pubkey BLOB NOT NULL,
      bytes       BLOB NOT NULL,
      seen_ms     INTEGER NOT NULL
    );

    -- POCKET TICKETS THIS SEAT SIGNED (kanban #4895, ruling 14792 point 2, protocol 42): one row per ticket id (the same ticket asked again is the
    -- same row); the sum of the unexpired ones per hoster is held to the hoster's bond. A ticket once signed is never replaced by another: it can
    -- be funded, so it counts until it expires (a retry with another amount is a second ticket and counts too).
    CREATE TABLE IF NOT EXISTS pocket_tickets (
      hoster      BLOB NOT NULL,
      round_id    BLOB NOT NULL,
      player      BLOB NOT NULL,
      claim_key   BLOB NOT NULL,
      id          BLOB NOT NULL,
      amount_msat TEXT NOT NULL,
      expiry_ms   INTEGER NOT NULL,
      signed_ms   INTEGER NOT NULL,
      issued_ms   INTEGER NOT NULL DEFAULT 0,   -- the ticket's signed issue time (spec ruling #5226 comment 15743, kanban #5247)
      player_sig  BLOB,                         -- the player's signature over the ticket id, told on with it (kanban #6149)
      PRIMARY KEY (hoster, id)
    );
    CREATE INDEX IF NOT EXISTS pocket_tickets_open ON pocket_tickets (hoster, expiry_ms);   -- named apart from the v40 table's index (#5152 F1)
    CREATE INDEX IF NOT EXISTS pocket_tickets_by_claim ON pocket_tickets (claim_key);

    -- POCKET TICKETS OTHER CENSUS SEATS SIGNED (spec ruling #5239 B, protocol 42): what this seat heard by gossip, one row per (hoster, ticket id),
    -- seats: the JSON list of the census seats (hex) whose signature over the id it checked; counted against the hoster's bond once enough did
    CREATE TABLE IF NOT EXISTS pocket_tickets_heard (
      hoster      BLOB NOT NULL,
      id          BLOB NOT NULL,
      round_id    BLOB NOT NULL,
      player      BLOB NOT NULL,
      amount_msat TEXT NOT NULL,
      expiry_ms   INTEGER NOT NULL,
      seats       TEXT NOT NULL,
      heard_ms    INTEGER NOT NULL,
      first_seat  TEXT,                         -- the seat whose gossip opened the row (its running rows are capped, kanban #5247)
      player_sig  BLOB,                         -- the player's own signature over the ticket id, where a seat told it (kanban #6149)
      PRIMARY KEY (hoster, id)
    );
    CREATE INDEX IF NOT EXISTS pocket_tickets_heard_open ON pocket_tickets_heard (hoster, expiry_ms);

    -- THE ROUNDS OF HEARD TICKETS, kept until a claim of one can no longer be filed (kanban #6149): its round_id column marks a round used
    -- (transcript-prune.js usedMarkerTables); seat: the census seat whose gossip made the mark (its marks are capped)
    CREATE TABLE IF NOT EXISTS pocket_rounds (
      round_id BLOB PRIMARY KEY,
      until_ms INTEGER NOT NULL,
      seat     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS pocket_rounds_until ON pocket_rounds (until_ms);
    CREATE INDEX IF NOT EXISTS pocket_rounds_by_seat ON pocket_rounds (seat);

    -- A LOCK THIS SEAT VERIFIED ONLY WHEN ANOTHER SEAT OF THE ROUND SHOWED IT (kanban #6149, pocket-locked.js): what its statement of the player's
    -- locks names from then on. The round's settlement never reads it.
    CREATE TABLE IF NOT EXISTS pocket_locks_shown (
      round_id    BLOB NOT NULL,
      player      BLOB NOT NULL,
      amount_msat TEXT NOT NULL,
      PRIMARY KEY (round_id, player)
    );

    -- THE LAST PAGE FILE THIS NODE SIGNED (kanban #4894, ruling 14786 point 4): a bond withdrawal waits out 30 days after it; one row, written at most once a minute
    CREATE TABLE IF NOT EXISTS served_file_last (
      k     INTEGER PRIMARY KEY CHECK (k = 1),
      at_ms INTEGER NOT NULL
    );
    -- SERVED_FOREIGN_FILE (§5A.3, kanban #4894, ruling 14786): a node's signed page-file tuple its claimed release does not list; kept once by its id,
    -- with the submitter's payout script (half the bond) and whether it was slashed (version 40+) or recorded only
    CREATE TABLE IF NOT EXISTS served_file_proofs (
      proof_id    BLOB PRIMARY KEY,
      node_pubkey BLOB NOT NULL,
      bytes       BLOB NOT NULL,
      signed_ms   INTEGER NOT NULL,
      slashable   INTEGER NOT NULL,
      seen_ms     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS served_file_proofs_node ON served_file_proofs (node_pubkey);
    -- A PLAYER'S CLAIM ON A SERVED_FOREIGN_FILE SLASH (kanban #4894, spec 14810): one per pocket ticket, the claim as taken (JSON)
    CREATE TABLE IF NOT EXISTS served_file_claims (
      ticket_id TEXT PRIMARY KEY,
      proof_id  TEXT NOT NULL,
      body      TEXT NOT NULL,
      at_ms     INTEGER NOT NULL
    );
    -- THE SAME TICKET CLAIMED UNDER A FURTHER SLASH OF ITS HOSTER (kanban #7706): the table above holds a ticket once. A tree from before reads that one alone
    -- and finds there what it wrote itself, so a seat can go back
    CREATE TABLE IF NOT EXISTS served_file_claims_more (
      proof_id  TEXT NOT NULL,
      ticket_id TEXT NOT NULL,
      body      TEXT NOT NULL,
      at_ms     INTEGER NOT NULL,
      PRIMARY KEY (proof_id, ticket_id)
    );
    -- ONE PROOF PER SIGNED TUPLE (kanban #4894): the one kept (paid is always 0 and read by nothing: a report earns nothing, kanban #5080)
    CREATE TABLE IF NOT EXISTS served_file_tuples (
      tuple_sig TEXT PRIMARY KEY,
      proof_id  BLOB NOT NULL,
      paid      INTEGER NOT NULL
    );

    -- A NAMED CLAIM'S OFFENCE, FILED (§5A.3 rows (a), (b), protocol 27, kanban #1044 B1): one proof per named signer, row 1 (a), 2 (b) or 3 (a) at level 2.
    CREATE TABLE IF NOT EXISTS named_claim_proofs (
      proof_id    BLOB PRIMARY KEY,
      round_id    BLOB NOT NULL,
      node_pubkey BLOB NOT NULL,
      row         INTEGER NOT NULL,
      bytes       BLOB NOT NULL,
      seen_ms     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS named_claim_proofs_round ON named_claim_proofs (round_id);
    -- WHERE A PROTOCOL-27 ROUND'S LOCKS CAN FIRST BE FUNDED, per federation (kanban #1044 B1): the federation's finished-session count read before
    -- the first lock of the round this seat verified - a named claim's proof carries the sessions from there. The first reading stays.
    CREATE TABLE IF NOT EXISTS funding_session_floors (
      round_id      BLOB NOT NULL,
      federation_id TEXT NOT NULL,
      floor         INTEGER NOT NULL,
      PRIMARY KEY (round_id, federation_id)
    );

    -- ROUNDS A SEAT WAS ASKED TO ACK OR COMMIT TO ANOTHER PAIR THAN IT REBUILT: read for a false table for 6 h, and only these, so no honest round costs a read.
    CREATE TABLE IF NOT EXISTS settlement_suspects (
      round_id BLOB PRIMARY KEY,
      seen_ms  INTEGER NOT NULL
    );

    -- A ROUND THAT TAKES ANY FEDERATION (2026.0.3) SETTLES ONE TRANSACTION PER FEDERATION (federation-settlement.js):
    -- one row per (round, federation), with the same intent and state as a round's own settlement row.
    CREATE TABLE IF NOT EXISTS fed_lock_settlements (
      round_id      BLOB NOT NULL,
      federation_id TEXT NOT NULL,
      txid          TEXT NOT NULL,
      message       BLOB NOT NULL,
      signature     BLOB NOT NULL,
      state         TEXT NOT NULL,
      why           TEXT NOT NULL,
      made_ms       INTEGER NOT NULL,
      PRIMARY KEY (round_id, federation_id)
    );
    CREATE INDEX IF NOT EXISTS fed_lock_settlements_state_made ON fed_lock_settlements (state, made_ms);   -- kanban #4835

    -- THE FEDERATIONS A ROUND'S SPLIT NAMES, KEPT BEFORE ANYTHING IS SIGNED (kanban #1576): a federation gets its fed_lock_settlements row only at its
    -- first SUBMITTING, so one whose part failed before that (its port down, fewer than the threshold committed, a share withheld) had no row,
    -- and the round read settled on the other federations' ACCEPTED rows alone. A round is settled only when every federation named here is ACCEPTED.
    CREATE TABLE IF NOT EXISTS fed_lock_split (
      round_id      BLOB NOT NULL,
      federation_id TEXT NOT NULL,
      PRIMARY KEY (round_id, federation_id)
    );

    -- WHAT THE SIGNED SETTLEMENT MOVES (W6): its claimed outpoints and how many
    -- payout contracts it makes, kept with its intent - so a signer node restarted inside
    -- it asks the federation without rebuilding the bytes it signed.
    CREATE TABLE IF NOT EXISTS lock_settlement_moves (
      round_id     BLOB PRIMARY KEY,
      txid         TEXT NOT NULL,
      claims       TEXT NOT NULL,
      payouts      INTEGER NOT NULL
    );
    -- A LOSER'S LOCK LEFT OUT OF ITS ROUND'S SETTLEMENT (kanban #4323, ruling #4360 C): its shares were gathered and do not open its stake,
    -- the same at every seat. Kept so the round's plan rebuilt from the store (summaries, restarts) leaves the same lock out.
    CREATE TABLE IF NOT EXISTS lock_unopened (
      round_id     BLOB NOT NULL,
      pubkey       BLOB NOT NULL,
      why          TEXT NOT NULL,
      PRIMARY KEY (round_id, pubkey)
    );
    -- A LOSER'S STAKE LOCK READ GONE AT THE FEDERATION (kanban #1183, ruling #1146 A): F' leaves its entry out as refunded. Kept, so a seat restarted
    -- after the read builds F' again instead of F (it built F after every restart, its peers on F', neither reaching 5); one row per lock, never removed:
    -- a spent lock does not come back
    -- EVERY SETTLEMENT TXID THIS SEAT SIGNED OR WAS HANDED FOR A ROUND (kanban #1171): F and F' are two transactions; only one lands. Each with what it
    -- moves, so the federation is asked about every one of them before the round's row says REFUSED, and a landed one is found after a restart
    CREATE TABLE IF NOT EXISTS lock_settlement_txids (
      round_id     BLOB NOT NULL,
      txid         TEXT NOT NULL,
      message      BLOB NOT NULL,
      signature    BLOB NOT NULL,
      claims       TEXT NOT NULL,
      payouts      INTEGER NOT NULL,
      made_ms      INTEGER NOT NULL,
      PRIMARY KEY (round_id, txid)
    );
    CREATE TABLE IF NOT EXISTS gone_stakes (
      round_id     BLOB NOT NULL,
      outpoint     TEXT NOT NULL,
      why          TEXT NOT NULL,
      made_ms      INTEGER NOT NULL,
      PRIMARY KEY (round_id, outpoint)
    );
    -- WHERE EACH SEND'S FIRST CONTRACT SITS IN A SETTLEMENT TXID (kanban #1988): per payout output, in order, its kind, payment hash and donation send
    -- id - kept with the txid, so a round ACCEPTED on it drives its sends against what landed, not against a rebuild a restart may make otherwise
    CREATE TABLE IF NOT EXISTS lock_settlement_payout_keys (
      round_id     BLOB NOT NULL,
      txid         TEXT NOT NULL,
      payouts      TEXT NOT NULL,
      PRIMARY KEY (round_id, txid)
    );
    -- WHAT A SETTLEMENT TXID THIS SEAT SIGNED OR TOOK MOVES (kanban #4040): its summary (GET /lock-settlement "moved") as signed, kept with the txid. A
    -- fallback claim's plan is not rebuilt once its locks are spent and its FINALs came in, so "moved" is read from here when the rebuild misses
    CREATE TABLE IF NOT EXISTS lock_settlement_summaries (
      round_id     BLOB NOT NULL,
      txid         TEXT NOT NULL,
      summary      TEXT NOT NULL,
      PRIMARY KEY (round_id, txid)
    );
    -- A LATE LOSER'S SECOND SETTLEMENT (§13A, RULED 2026-09-24, slice C3b-1): one per (round, entry), never a second
    -- row under the round's key - an entry the round's settlement left out while it was in its re-run window, which
    -- then ended FAILED or FORFEIT. The same intent and state as the round's own settlement row.
    -- A PROTOCOL-27 SETTLEMENT'S BATCH (kanban #1044 B1, rulings #1134 2, #1135): per (round, scope) - '' the round's own, a late entry's hex, a
    -- federation's hex - the body the seats acked, the real txid, the signer set S and every signature the batch made (the claim, each send's auth,
    -- each qualifier's presigned refund (c)), with what each signed. Every seat keeps it; a qualifier's client gets its refund (c) from any seat.
    CREATE TABLE IF NOT EXISTS named_batches (
      round_id   BLOB NOT NULL,
      scope      TEXT NOT NULL,
      body_id    TEXT NOT NULL,
      txid       TEXT NOT NULL,
      signers    TEXT NOT NULL,
      signatures TEXT NOT NULL,
      slots      TEXT NOT NULL,
      made_ms    INTEGER NOT NULL,
      PRIMARY KEY (round_id, scope)
    );
    -- EVERY BATCH OF A SCOPE, BY ITS TXID (kanban #1170): two signer sets over one body are two txids, both valid. Kept once each, never replaced;
    -- named_batches holds the one the scope's row stands on, and a batch of another txid never takes its place while the row is SUBMITTING or
    -- ACCEPTED on it.
    CREATE TABLE IF NOT EXISTS named_batch_txids (
      round_id   BLOB NOT NULL,
      scope      TEXT NOT NULL,
      txid       TEXT NOT NULL,
      body_id    TEXT NOT NULL,
      signers    TEXT NOT NULL,
      signatures TEXT NOT NULL,
      slots      TEXT NOT NULL,
      made_ms    INTEGER NOT NULL,
      PRIMARY KEY (round_id, scope, txid)
    );
    -- EVERY TXID OF A FEDERATION'S OR A LATE ENTRY'S SETTLEMENT (kanban #1172), as lock_settlement_txids is the round's own: scope 'fed:<hex>' or
    -- 'late:<hex>', what each moves, so the federation is asked about every one before a row is REFUSED.
    CREATE TABLE IF NOT EXISTS scoped_settlement_txids (
      round_id     BLOB NOT NULL,
      scope        TEXT NOT NULL,
      txid         TEXT NOT NULL,
      message      BLOB NOT NULL,
      signature    BLOB NOT NULL,
      claims       TEXT NOT NULL,
      payouts      INTEGER NOT NULL,
      made_ms      INTEGER NOT NULL,
      PRIMARY KEY (round_id, scope, txid)
    );
    -- AN OBJECTION BEING CHECKED (kanban #1173): written at its arrival, before its replay runs, and gone once the check answered. While one that
    -- arrived before final_after stands, this seat holds the entry SUSPENDED: no FINAL signature, no P, no ack.
    CREATE TABLE IF NOT EXISTS pending_objections (
      round_id   BLOB NOT NULL,
      entry_id   BLOB NOT NULL,
      arrived_ms INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, arrived_ms)
    );
    -- AN ENTRY FINAL AT THIS SEAT (kanban #1173): kept once reached, never undone - the run it is FINAL on, the final_after it was FINAL past, and
    -- whether that run is an agreed re-run. An objection that reaches this seat afterwards is evidence, never a suspension.
    CREATE TABLE IF NOT EXISTS entry_finals (
      round_id       BLOB NOT NULL,
      entry_id       BLOB NOT NULL,
      run_id         TEXT NOT NULL,
      final_after_ms INTEGER NOT NULL,
      on_rerun       INTEGER NOT NULL,
      at_ms          INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id)
    );
    CREATE TABLE IF NOT EXISTS late_lock_settlements (
      round_id  BLOB NOT NULL,
      entry_id  BLOB NOT NULL,
      txid      TEXT NOT NULL,
      message   BLOB NOT NULL,
      signature BLOB NOT NULL,
      state     TEXT NOT NULL,
      why       TEXT,
      made_ms   INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id)
    );
    -- A LATE SETTLEMENT'S SENDS (§13A, RULED 2026-09-24, slice C3b-2a): the winnings_sends rows of one late
    -- (round, entry), in a table of their own, so a winner's late send and its first-round send never share a key -
    -- a first-round PAID row is never overwritten or re-sent by a late one.
    CREATE TABLE IF NOT EXISTS late_winnings_sends (
      round_id      BLOB NOT NULL,
      late_entry_id BLOB NOT NULL,
      entry_id      BLOB NOT NULL,
      attempt       INTEGER NOT NULL,
      address       TEXT NOT NULL,
      invoice       TEXT NOT NULL,
      payment_hash  TEXT NOT NULL,
      invoice_msat  INTEGER NOT NULL,
      payout_msat   INTEGER NOT NULL,
      owed_msat     INTEGER NOT NULL,
      gateway_url   TEXT NOT NULL,
      gateway_pk    TEXT NOT NULL,
      expiration    INTEGER NOT NULL,
      txid          TEXT,
      out_idx       INTEGER,
      preimage      TEXT,
      state         TEXT NOT NULL,
      why           TEXT NOT NULL,
      planned_ms    INTEGER NOT NULL,
      updated_ms    INTEGER NOT NULL,
      PRIMARY KEY (round_id, late_entry_id, entry_id, attempt)
    );
    -- AND THE SHARES IT IS SPLIT BY: what the round's settlement paid each winner, in the table's order (JSON), kept
    -- when that settlement is signed, so a late loser's stake is split the same way at every signer node, restart or not.
    CREATE TABLE IF NOT EXISTS lock_settlement_shares (
      round_id BLOB PRIMARY KEY,
      shares   TEXT NOT NULL
    );
    -- AND WHEN A START LAST PLANNED AN EMPTY ONE AGAIN WITHOUT FILLING IT (kanban #4784): the backfill plans such a round again a day later,
    -- not at every start (440 rounds planned at each start of a testnet4 seat, none ever filled)
    CREATE TABLE IF NOT EXISTS lock_settlement_shares_tried (
      round_id BLOB PRIMARY KEY,
      tried_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS forfeits (
      entry_id     BLOB PRIMARY KEY,
      round_id     BLOB NOT NULL,
      message      BLOB NOT NULL,
      signature    BLOB NOT NULL,
      claim_pk     BLOB NOT NULL,
      made_ms      INTEGER NOT NULL
    );

    -- WHEN A CLOSED LOCK ROUND NOBODY SETTLED IS ASKED AGAIN (kanban #1186), per (round, scope) - scope '' the round's own settlement: its tries and the
    -- chain height before which it is not asked again, kept across restarts, and a terminal state: SETTLED (ACCEPTED here) or EXPIRED (every stake
    -- lock of the round past its expiration: nothing can be claimed any more, each lock returns to its player). Moved only by settle-retry.js.
    CREATE TABLE IF NOT EXISTS settle_retries (
      round_id        BLOB NOT NULL,
      scope           TEXT NOT NULL,
      state           TEXT NOT NULL,
      tries           INTEGER NOT NULL,
      next_at_height  INTEGER,
      why             TEXT NOT NULL,
      updated_ms      INTEGER NOT NULL,
      PRIMARY KEY (round_id, scope)
    );

    -- WHAT THIS SEAT COMMITTED A LOCK TO (kanban #1184): CLAIMING once it acked, shared, was handed or kept a settlement that claims the
    -- outpoint; RETURNING once it gave a share of, took or kept a forfeit of it. Written once (compare-and-set: INSERT OR IGNORE, then read
    -- back), before the ack, share or forfeit leaves this seat; a lock is never both - two valid spends of one lock, the faster wins.
    CREATE TABLE IF NOT EXISTS lock_fates (
      outpoint  TEXT PRIMARY KEY,
      round_id  BLOB NOT NULL,
      state     TEXT NOT NULL,
      txid      TEXT,
      why       TEXT NOT NULL,
      made_ms   INTEGER NOT NULL
    );

    -- AN ENTRY THIS SIGNER NODE HOLDS FORFEIT FOR A LATE START (§15, §13C): its first
    -- mark, signed by the player, names a tick after join_tick + the round's
    -- start deadline - the player's own act, not an outage and not a refund.
    -- The mark is the evidence and is kept whole; it was refused, not
    -- receipted. Not a PlayerResult: nothing was played. No mark, no row. The
    -- lock is claimed only by W4's settlement; until then it refunds at expiry.
    CREATE TABLE IF NOT EXISTS start_forfeits (
      entry_id    BLOB PRIMARY KEY,
      round_id    BLOB NOT NULL,
      mark_tick   INTEGER NOT NULL,
      last_tick   INTEGER NOT NULL,
      mark        BLOB NOT NULL,
      why         TEXT NOT NULL,
      decided_ms  INTEGER NOT NULL
    );

    -- WHAT EACH OTHER SIGNER NODE ANSWERED when this signer node offered it the player's
    -- on-time first mark (§16's evidence): receipted, unanswered, late, refused.
    -- A receipted answer is never written over.
    CREATE TABLE IF NOT EXISTS first_mark_offers (
      entry_id  BLOB NOT NULL,
      peer      TEXT NOT NULL,
      answer    TEXT NOT NULL,
      at_ms     INTEGER NOT NULL,
      PRIMARY KEY (entry_id, peer)
    );

    -- AN ENTRY THIS SIGNER NODE HOLDS ENTRY_VOID (§16, the outage refund): an on-time
    -- first mark that, when the start deadline passed, had fewer than the
    -- threshold's receipts, the signer nodes it was short of offered it and silent.
    -- The first mark and the evidence the deadline passed - the player's own
    -- signed mark past the line, or this round closed - are kept whole. Its
    -- lock is forfeited at once to the player's refund key (§23.2).
    CREATE TABLE IF NOT EXISTS entry_voids (
      entry_id       BLOB PRIMARY KEY,
      round_id       BLOB NOT NULL,
      first_mark     BLOB NOT NULL,
      evidence_kind  TEXT NOT NULL,
      evidence       BLOB,
      why            TEXT NOT NULL,
      decided_ms     INTEGER NOT NULL,
      learned        TEXT NOT NULL DEFAULT 'own'
    );

    -- A FIRST MARK THIS SIGNER NODE, UP, REFUSED (M3.3-34, one-signer node refusal): the
    -- player's own signed, on-time first mark of an entry joined here, refused
    -- when another signer node handed it on (the stake not seen here, or the mark not
    -- taken), while this signer node holds no first mark of that entry. What lets this
    -- signer node reach §13C's VOID from its own store, as the signer node that took it does.
    CREATE TABLE IF NOT EXISTS refused_first_marks (
      entry_id    BLOB PRIMARY KEY,
      round_id    BLOB NOT NULL,
      mark        BLOB NOT NULL,
      why         TEXT NOT NULL,
      at_ms       INTEGER NOT NULL
    );

    -- HOW THIS SEAT'S LAST SETTLEMENT PASS OF A ROUND STOPPED (§5A.3 "Stalled in its rounds", protocol 26, kanban #1052): the step it stopped at and the seats that gave it no
    -- signed word at that step. Only a seat that asked knows, and each seat asks in its turn. One row per round and federation; a pass that goes on replaces it.
    CREATE TABLE IF NOT EXISTS settle_passes (
      round_id    BLOB NOT NULL,
      scope       TEXT NOT NULL,
      step        TEXT NOT NULL,
      silent      TEXT NOT NULL,
      made_ms     INTEGER NOT NULL,
      PRIMARY KEY (round_id, scope)
    );

    -- §13C'S NO-QUORUM OUTCOME, decided here once the result window passed with
    -- no result at the threshold: VOID (the operator side's fault - nothing is
    -- signed or moved, the lock returns at its expiry) or FORFEIT (proven
    -- player equivocation). Reachable only from PROVISIONAL (§14).
    CREATE TABLE IF NOT EXISTS no_quorum (
      entry_id    BLOB PRIMARY KEY,
      round_id    BLOB NOT NULL,
      outcome     TEXT NOT NULL,
      why         TEXT NOT NULL,
      decided_ms  INTEGER NOT NULL
    );

    -- WHAT A JOINED PLAYER CHOSE TO BE CALLED IN A ROUND (M3.3-34): the record
    -- as the player signed it with the round key it is joined under
    -- (lobby-name.js), kept to be shown to the other players. Nothing replays
    -- it and nothing is paid on it. A player's newest record wins.
    CREATE TABLE IF NOT EXISTS lobby_names (
      round_id       BLOB NOT NULL,
      player_pubkey  BLOB NOT NULL,
      record         BLOB NOT NULL,
      signature      BLOB NOT NULL,
      at_ms          INTEGER NOT NULL,
      PRIMARY KEY (round_id, player_pubkey)
    );

    -- WHERE THIS SIGNER NODE'S CLOSE OF A RUN STANDS, when it could not sign it at its
    -- close (M3.3-34): HOLDING while a peer that matters is unreachable and the
    -- close is tried again, SIGNED once it was. Kept here, beside everything
    -- else this signer node must not forget across a restart.
    CREATE TABLE IF NOT EXISTS close_holds (
      round_id   BLOB NOT NULL,
      entry_id   BLOB NOT NULL,
      state      TEXT NOT NULL,
      attempts   INTEGER NOT NULL,
      since_ms   INTEGER NOT NULL,
      last_why   TEXT,
      signed_ms  INTEGER,
      PRIMARY KEY (round_id, entry_id)
    );

    -- THE BEACON THIS SIGNER NODE'S CHAIN NAMED FOR A ROUND (M3.3-34): the block, its
    -- height and time. A held close is retried after a restart, and a retry
    -- replays from this beacon; a chain reader that keeps its answers in memory
    -- has none for a round it has not read again.
    CREATE TABLE IF NOT EXISTS round_beacons (
      round_id   BLOB PRIMARY KEY,
      hash       BLOB NOT NULL,
      height     INTEGER NOT NULL,
      time_ms    INTEGER NOT NULL
    );
    -- THE BEACONS IT NAMED BEFORE (kanban #6143): a reorg past the round's depth names another block, and a run played
    -- before it was played, marked and receipted in the world of the one that went. A row only when a beacon was replaced.
    CREATE TABLE IF NOT EXISTS round_beacons_left (
      round_id   BLOB NOT NULL,
      hash       BLOB NOT NULL,
      height     INTEGER NOT NULL,
      time_ms    INTEGER NOT NULL,
      PRIMARY KEY (round_id, hash)
    );

    -- WHAT THIS NODE KEEPS AS A RELAY: transcripts by their own hash, so any
    -- node can be one of a contract's publication_relays[] and serve nothing
    -- under a name its bytes do not have.
    -- capped (kanban #2388): 1 for a transcript the committee does not agree on (a session-signed fork, one seat's word), which shares
    -- the smaller RELAY_CAPPED_MOST pool; 0 for everything else (the agreed run, this seat's own, the empty one, reveal records, slash proofs).
    CREATE TABLE IF NOT EXISTS relayed (
      hash     BLOB PRIMARY KEY,
      bytes    BLOB NOT NULL,
      seen_ms  INTEGER NOT NULL,
      capped   INTEGER NOT NULL DEFAULT 0
    );

    -- ONE RELAYED SLASH PROOF PER SLOT (kanban #2248, a45 refute of #1816; #2344, #2381): the key is round id || accused node || entry id || door
    -- (3 result, 4 re-run) for a proof about a held entry, else round id || accused node || player || door (1 result, 2 re-run); 97 bytes
    -- (a 128-byte key from #2248 is never read again). The proof is the one PUT /slash keeps for it.
    -- A proof's other fields (its bond outpoint, its transcript hash) are free to whoever re-wraps a public signed
    -- result, so without this one signed result minted 2^32+ distinct proofs into the relay store.
    CREATE TABLE IF NOT EXISTS relayed_slash (
      accused  BLOB PRIMARY KEY,
      proof_id BLOB NOT NULL
    );

    -- AN OBJECTION AGAINST A RUN, 13A. Only what the pool needs to know that
    -- one exists: the run it is against and when it arrived. The objection
    -- PROTOCOL - who may file, what it costs, how it is settled - is not here
    -- and is not invented here; this is the intake, so the queue that already
    -- puts objections first can have something in it on a running daemon.
    CREATE TABLE IF NOT EXISTS objections (
      round_id BLOB NOT NULL,
      entry_id BLOB NOT NULL REFERENCES entries(entry_id),
      seen_ms  INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id)
    );

    -- §13C'S EVIDENCE NAMES ITS BLOCK (RULED 2026-09-24): for each player mark this node holds as evidence - a
    -- checkpoint, a refused or offered mark, a pair's mark, a late start, the Void's first mark, a refused first mark -
    -- the block of each record of it: this node's tip when it recorded it, or the block a peer named for its own record.
    -- The mark is placed at the earliest of them; it counts when that is strictly before the window's end block.
    CREATE TABLE IF NOT EXISTS evidence_blocks (
      entry_id   BLOB NOT NULL,
      mark_id    BLOB NOT NULL,
      block_hash BLOB NOT NULL,
      PRIMARY KEY (entry_id, mark_id, block_hash)
    );

    -- AND THE ONE OBJECTION AGAINST AN AGREED RE-RUN (§13A, RULED 2026-09-24, slice C2b): the same shape as the
    -- first, one per entry - a second valid objection voids the entry, and there is no third run to object to.
    CREATE TABLE IF NOT EXISTS rerun_objections (
      round_id BLOB NOT NULL,
      entry_id BLOB NOT NULL REFERENCES entries(entry_id),
      seen_ms  INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id)
    );

    -- THE SEATS' FINAL SIGNATURES (§13A, WINDOW-10-SPEC, 2026-10-01): one per seat per run, the latest that counted
    -- on arrival (signed within 5 s of this seat's clock when it came), with when it came. The run is FINAL at the
    -- round's threshold of them.
    CREATE TABLE IF NOT EXISTS final_sigs (
      round_id      BLOB NOT NULL,
      entry_id      BLOB NOT NULL,
      run_id        BLOB NOT NULL,
      signer_pubkey BLOB NOT NULL,
      bytes         BLOB NOT NULL,
      seen_ms       INTEGER NOT NULL,
      PRIMARY KEY (round_id, entry_id, run_id, signer_pubkey)
    );
    -- THE ROUND'S SEATED SIGNER NODES' ADDRESSES, KEPT AT SEATING TIME (kanban #735, measured 2026-10-27: seat 1 was restarted
    -- inside round 2927d830's objection window and for ~15 min read no chain view for the round - its roster could not say who was
    -- bonded - so it gathered no FINAL signature from its peers). The certificate names the seated set; each seated node's
    -- endpoint, off the census advert the seat held then, is written here per role, so the round's peers are found without a
    -- chain view. A seating record (transcript-prune.js COMMITTEE_TABLES): it marks no round used.
    CREATE TABLE IF NOT EXISTS round_peers (
      round_id BLOB NOT NULL,
      role     TEXT NOT NULL,
      node     TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      PRIMARY KEY (round_id, role, node)
    );
    -- AND THE ONES THAT DID NOT COUNT BECAUSE OF THEIR TIME (§13A rule 3): "A back-dated or forward-dated signature does
    -- not count and is itself evidence against its signer." Kept as they came, with why.
    CREATE TABLE IF NOT EXISTS final_sig_evidence (
      round_id      BLOB NOT NULL,
      entry_id      BLOB NOT NULL,
      signer_pubkey BLOB NOT NULL,
      bytes         BLOB NOT NULL,
      seen_ms       INTEGER NOT NULL,
      why           TEXT NOT NULL,
      PRIMARY KEY (round_id, entry_id, signer_pubkey, bytes)
    );
  `);
  // THE LAG NOTE NAMES ITS ENTRY AND TICK (kanban #4606, audit #4535 c0-longrun-play-1): a store from before has lag_refused_marks keyed by
  // checkpoint id alone; the per-entry bound needs the entry. Old rows keep NULLs (they still answer lagRefused by id).
  if (!db.prepare('PRAGMA table_info(lag_refused_marks)').all().some((c) => c.name === 'entry_id')) {
    db.exec('ALTER TABLE lag_refused_marks ADD COLUMN entry_id BLOB');
    db.exec('ALTER TABLE lag_refused_marks ADD COLUMN tick INTEGER');
  }
  db.exec('CREATE INDEX IF NOT EXISTS lag_refused_marks_entry ON lag_refused_marks (round_id, entry_id)');
  // THE POCKET TICKET SIGNS ITS ISSUE TIME, AND A HEARD ROW NAMES THE SEAT THAT OPENED IT (kanban #5247; spec ruling #5226 comment 15743, review of
  // #5227 finding 4): a store from before 42 went live (a devnet of the candidate) gets the two columns; old rows keep 0 / NULL
  if (!db.prepare('PRAGMA table_info(pocket_tickets)').all().some((c) => c.name === 'issued_ms')) db.exec('ALTER TABLE pocket_tickets ADD COLUMN issued_ms INTEGER NOT NULL DEFAULT 0');
  if (!db.prepare('PRAGMA table_info(pocket_tickets_heard)').all().some((c) => c.name === 'first_seat')) db.exec('ALTER TABLE pocket_tickets_heard ADD COLUMN first_seat TEXT');
  // kanban #6149: the entry door asks both for a ticket of the entry's player in its round (round.js pocketTicketNames)
  for (const t of ['pocket_tickets', 'pocket_tickets_heard']) {
    if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'player_sig')) db.exec(`ALTER TABLE ${t} ADD COLUMN player_sig BLOB`);
    db.exec(`CREATE INDEX IF NOT EXISTS ${t}_of_player ON ${t} (round_id, player)`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS pocket_tickets_heard_by_seat ON pocket_tickets_heard (first_seat, expiry_ms)');
  // A CENSUS DEAL'S PROOF AND THE HEIGHT IT CAME AT (kanban #6287), in its own row, so none of the three is ever there without the others; a row from before has neither
  for (const [c, type] of [['proof', 'BLOB'], ['height', 'INTEGER']]) {
    if (!db.prepare('PRAGMA table_info(census_key_deals)').all().some((x) => x.name === c)) db.exec(`ALTER TABLE census_key_deals ADD COLUMN ${c} ${type}`);
  }
  // A RELAYED COPY NAMES ITS ROUND AND ENTRY (kanban #1725, #1795, refute of #1532): the relay door bounds what one entry and one round
  // may park there, and keeps a reserve for transcripts a held result names and for slash proofs, so it needs them without reading
  // every blob. `named` is 1 when a held result or posting of that entry names the transcript's hash. A row from before gets them
  // read from its bytes once, here (a transcript: type 0x09, version, round id, entry id; a reveal record: entry id first).
  if (!db.prepare('PRAGMA table_info(relayed)').all().some((c) => c.name === 'entry_id')) {
    db.exec('ALTER TABLE relayed ADD COLUMN entry_id BLOB');
    db.exec('ALTER TABLE relayed ADD COLUMN round_id BLOB');
    db.exec('ALTER TABLE relayed ADD COLUMN named INTEGER NOT NULL DEFAULT 0');
    db.exec(`UPDATE relayed SET round_id = SUBSTR(bytes, 4, 32), entry_id = SUBSTR(bytes, 36, 32)
      WHERE LENGTH(bytes) >= 67 AND SUBSTR(bytes, 1, 1) = x'09'`);
    db.exec(`UPDATE relayed SET entry_id = SUBSTR(bytes, 1, 32), round_id = (SELECT round_id FROM entries WHERE entry_id = SUBSTR(relayed.bytes, 1, 32))
      WHERE entry_id IS NULL AND LENGTH(bytes) IN (33, 65) AND EXISTS (SELECT 1 FROM entries WHERE entry_id = SUBSTR(relayed.bytes, 1, 32))`);
  }
  // A RELAYED SLASH PROOF NAMES ITS ROUND AND ITS ACCUSED (kanban #1917, refute 2 of #1532): the slash door keeps proofs in their own
  // share of the pool (RELAY_SLASH_RESERVE), per accused node per round, and the prune lets them go with their round's claim window;
  // `accused` is set on slash rows only. A row from before gets both read from its bytes once, here (a slash proof: type 0x0c,
  // version, round id at 3, player key at 35, accused node key at 67).
  if (!db.prepare('PRAGMA table_info(relayed)').all().some((c) => c.name === 'accused')) {
    db.exec('ALTER TABLE relayed ADD COLUMN accused BLOB');
    db.exec(`UPDATE relayed SET round_id = SUBSTR(bytes, 4, 32), accused = SUBSTR(bytes, 68, 32)
      WHERE entry_id IS NULL AND LENGTH(bytes) > 199 AND SUBSTR(bytes, 1, 1) = x'0c'`);
    // 2.0 (kanban #1489 port of #1917): the slash door keeps a complete fraud proof (type 0x43, version, the evidence's u32 length,
    // then the evidence - a slash proof: round id at 11, accused node key at 75 of the whole)
    db.exec(`UPDATE relayed SET round_id = SUBSTR(bytes, 11, 32), accused = SUBSTR(bytes, 75, 32)
      WHERE entry_id IS NULL AND LENGTH(bytes) > 206 AND SUBSTR(bytes, 1, 1) = x'43' AND SUBSTR(bytes, 8, 1) = x'0c'`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS relayed_entry ON relayed (entry_id)');
  db.exec('CREATE INDEX IF NOT EXISTS relayed_round ON relayed (round_id)');
  // WHAT A RELAYED ROW COSTS, AND THE POOL'S TOTALS KEPT AS IT GOES (kanban #2055, #2073, refute 3 of #1532). The relay caps counted
  // LENGTH(bytes) only, but a row also stores its 32-byte hash, entry_id, round_id, seen_ms and the index entries (primary key,
  // relayed_entry, relayed_round): a 65-byte reveal record took about 330 bytes on disk, so RELAY_MOST counted was about 5x that on
  // disk. Every cap now counts LENGTH(bytes) + RELAY_ROW_COST per row (relayRowCost). And the whole-pool sums the doors asked on every
  // PUT were SUM scans over every row on the seat's one thread: they are kept in relayed_tally by triggers on `relayed` (every writer,
  // the prune's deletes included) and recounted once here at open. Per entry, round and accused node the sums stay queries over an
  // index, each bounded by its own cap; relayed_accused (slash rows only) serves the per-accused-node cap over all rounds.
  db.exec('CREATE INDEX IF NOT EXISTS relayed_accused ON relayed (accused) WHERE accused IS NOT NULL');
  // THE LOOKUPS A SEAT MAKES EVERY ROUND, BY INDEX (kanban #2901, measured 2026-11-16 on seat 1: handoutCount alone ~20 % of the seat's CPU, a
  // full scan of handouts per call; stake_locks, fee_locks, batches, rounds by time and the rest scanned 4,000-275,000 rows each; with these the
  // seat went from ~1.5 % to ~65 % idle). Each one alone, so a table another module creates later is indexed on the next open.
  for (const sql of [
    'CREATE INDEX IF NOT EXISTS handouts_by_round ON handouts (round_id)',
    'CREATE INDEX IF NOT EXISTS stake_locks_by_round ON stake_locks (round_id)',
    'CREATE INDEX IF NOT EXISTS stake_locks_by_outpoint ON stake_locks (outpoint)',
    'CREATE INDEX IF NOT EXISTS fee_locks_by_outpoint ON fee_locks (outpoint)',
    'CREATE INDEX IF NOT EXISTS batches_by_entry_seq ON batches (entry_id, seq)',
    'CREATE INDEX IF NOT EXISTS rounds_by_opened ON rounds (opened_ms)',
    'CREATE INDEX IF NOT EXISTS entries_by_joined ON entries (joined_ms)',
    // kanban #5500: an entry's player key (bytes 36..67 of its stored contract, round.js entriesOfKey) and the handout it names (its vss_shares_ref,
    // bytes 192..223, round.js looseHandouts) by index - each POST /entry, /lock and /handout read every entry of its round without them
    'CREATE INDEX IF NOT EXISTS entries_by_round_player ON entries (round_id, substr(contract, 36, 32))',
    'CREATE INDEX IF NOT EXISTS entries_by_round_shares ON entries (round_id, substr(contract, 192, 32))',
    'CREATE INDEX IF NOT EXISTS final_sigs_by_seen ON final_sigs (seen_ms)',
    // the stall tick's sources by time, the round id in the index (kanban #5166): the pass reads the index alone, not the whole table
    "CREATE INDEX IF NOT EXISTS no_quorum_void_by_decided ON no_quorum (decided_ms, round_id) WHERE outcome = 'VOID'",
    'CREATE INDEX IF NOT EXISTS settle_passes_by_made ON settle_passes (made_ms, round_id)',
    'CREATE INDEX IF NOT EXISTS market_orders_by_received ON market_orders (received_ms)',
    'CREATE INDEX IF NOT EXISTS tx_steps_by_at ON tx_steps (at_ms)',
    'CREATE INDEX IF NOT EXISTS tx_round_events_by_at ON tx_round_events (at_ms)',
  ]) { try { db.exec(sql); } catch { /* that table is not in this store (yet) */ } }
  db.exec('CREATE TABLE IF NOT EXISTS relayed_tally (k TEXT PRIMARY KEY, n INTEGER NOT NULL)');
  // WHAT A START KEPT OF ITS OWN PASSES (kanban #4784): a few named marks - how far a start's walk over the store got, so the next start
  // reads on from there instead of from the first row again (server.js, the closes short of final)
  db.exec('CREATE TABLE IF NOT EXISTS start_marks (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const rowCost = (t) => `(LENGTH(${t}.bytes) + ${RELAY_ROW_COST})`;
  const tallyOf = (t) => ({
    all: rowCost(t),
    transcript: `CASE WHEN ${t}.accused IS NULL THEN ${rowCost(t)} ELSE 0 END`,
    unnamed: `CASE WHEN ${t}.entry_id IS NOT NULL AND ${t}.named = 0 THEN ${rowCost(t)} ELSE 0 END`,
    slash: `CASE WHEN ${t}.accused IS NOT NULL THEN ${rowCost(t)} ELSE 0 END`,
  });
  const tallyKeys = Object.keys(tallyOf('x'));
  for (const k of tallyKeys) db.exec(`INSERT OR REPLACE INTO relayed_tally (k, n) SELECT '${k}', COALESCE(SUM(${tallyOf('relayed')[k]}), 0) FROM relayed`);
  const tallyBy = (sign, t) => tallyKeys.map((k) => `UPDATE relayed_tally SET n = n ${sign} (${tallyOf(t)[k]}) WHERE k = '${k}';`).join('\n      ');
  db.exec(`CREATE TRIGGER IF NOT EXISTS relayed_tally_in AFTER INSERT ON relayed BEGIN
      ${tallyBy('+', 'NEW')}
    END;
    CREATE TRIGGER IF NOT EXISTS relayed_tally_out AFTER DELETE ON relayed BEGIN
      ${tallyBy('-', 'OLD')}
    END;
    CREATE TRIGGER IF NOT EXISTS relayed_tally_change AFTER UPDATE ON relayed BEGIN
      ${tallyBy('-', 'OLD')}
      ${tallyBy('+', 'NEW')}
    END;`);
  // A STORE MADE BEFORE A NONCE ROW CARRIED ITS SIGNING ATTEMPT gets the column:
  // every row it already holds was attempt 0.
  // EVERY LOCK FOR ONE HANDOUT, EACH UNDER ITS OWN ID (kanban #1669, #1735, #1881): a refused round's lock row names the handout it
  // belongs to; a row from before names none, and belongs to the handout whose id it is kept under
  if (!db.prepare('PRAGMA table_info(refused_locks)').all().some((c) => c.name === 'of_handout'))
    db.exec('ALTER TABLE refused_locks ADD COLUMN of_handout BLOB');
  // WHEN THIS SEAT ITSELF TOOK AN ATTESTATION, BY ITS OWN CLOCK (kanban #7117): received_ms may be another seat's proven time. NULL on a row an older tree wrote
  // (late-outcome.js ownIntakeMs reads those); an older tree names its columns, so it runs on this store as before
  if (!db.prepare('PRAGMA table_info(outcome_attestations)').all().some((c) => c.name === 'taken_ms'))
    db.exec('ALTER TABLE outcome_attestations ADD COLUMN taken_ms INTEGER');
  // THE OTHER SETTLEMENT SEATS' SIGNED WORDS THAT THEY HELD IT IN TIME (kanban #6118, late-outcome.js), JSON; NULL where none were asked
  if (!db.prepare('PRAGMA table_info(outcome_attestations)').all().some((c) => c.name === 'words'))
    db.exec('ALTER TABLE outcome_attestations ADD COLUMN words TEXT');
  // A DONATION SEND'S LUD-21 VERIFY URL (kanban #3828): the proof the address issued the plan's invoice, handed with the plan; '' on every older row
  for (const t of ['winnings_sends', 'donation_sends'])
    if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'verify')) db.exec(`ALTER TABLE ${t} ADD COLUMN verify TEXT NOT NULL DEFAULT ''`);
  // THE SIGNED PROPOSALS CARRIED WITH A BATCH RECORD (RULED #5533 (a)): a store from before gets the column; its rows carry none
  if (!db.prepare('PRAGMA table_info(market_batches)').all().some((c) => c.name === 'reports')) db.exec('ALTER TABLE market_batches ADD COLUMN reports TEXT');
  if (!db.prepare('PRAGMA table_info(pool_nonces)').all().some((c) => c.name === 'attempt'))
    db.exec('ALTER TABLE pool_nonces ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0');
  // AN OBJECTION NAMES ITS BLOCK (§13A, RULED 2026-09-24): the window places it by that block, not by when it came.
  // A store made before the ruling gets the column; a row there names none, and counts nowhere.
  // THE ROOM A LOAD FILLS (2026-10-04 08:54: the cargo factor C is the bed fill, crossing with the load): a store
  // made before it gets the column; a row there carries none, and replays at the 0.7 every run had.
  // EACH BATCH'S SIGNATURE BESIDE IT (kanban #1567, feedback #013 by Hexbox Tools): the player's own session-key signature
  // over the batch's id, kept so GET /batch-signatures can hand a reloaded page proof of which batches it signed. A store
  // from before gets the column; its rows carry none.
  if (!db.prepare('PRAGMA table_info(batches)').all().some((c) => c.name === 'signature'))
    db.exec('ALTER TABLE batches ADD COLUMN signature BLOB');
  if (!db.prepare('PRAGMA table_info(loads)').all().some((c) => c.name === 'room'))
    db.exec('ALTER TABLE loads ADD COLUMN room INTEGER');
  // THE IDENTITY'S CONSENT BESIDE A NAME RECORD (kanban #1278, RULED #1276): the identity key over (round id, round key), checked at the door; a row from
  // before carries none, and books its round to nobody
  // THE RELAY'S CAPPED POOL (kanban #2388): a store from before gets the column; what it already keeps counts as uncapped.
  if (!db.prepare('PRAGMA table_info(relayed)').all().some((c) => c.name === 'capped'))
    db.exec('ALTER TABLE relayed ADD COLUMN capped INTEGER NOT NULL DEFAULT 0');
  // kanban #4832: a kept federation slash proof's horizon; one kept before this column (no round, no entry, no accused, its type byte) gets it from seen_ms
  if (!db.prepare('PRAGMA table_info(relayed)').all().some((c) => c.name === 'kept_until')) {
    db.exec('ALTER TABLE relayed ADD COLUMN kept_until INTEGER');
    db.exec(`UPDATE relayed SET kept_until = seen_ms + ${FEDERATION_PROOF_KEEP_MS} WHERE round_id IS NULL AND entry_id IS NULL AND accused IS NULL
      AND SUBSTR(bytes, 1, 1) IN (x'42', x'46', x'4c', x'4f')`);
  }
  if (!db.prepare('PRAGMA table_info(lobby_names)').all().some((c) => c.name === 'identity_sig'))
    db.exec('ALTER TABLE lobby_names ADD COLUMN identity_sig BLOB');
  // HOW MANY SEATS HOLD A NAME RECORD (kanban #3054): `held` 1 = the record's bytes are held by f + 1 of the round's seats, 2 = with the identity's
  // consent too, NULL = not shown so yet. The season account books a record's name (1) and identity (2) only so: a record posted to some seats only
  // made those seats sign one account and the rest another, and the round left the season. The records held before this column are taken as held.
  if (!db.prepare('PRAGMA table_info(lobby_names)').all().some((c) => c.name === 'held')) {
    db.exec('ALTER TABLE lobby_names ADD COLUMN held INTEGER');
    db.exec('UPDATE lobby_names SET held = CASE WHEN identity_sig IS NULL THEN 1 ELSE 2 END');
  }
  // THE ROUNDS A CONSENTED NAME RECORD PUTS AN IDENTITY IN (kanban #2167, refutes #1748): the record's identity key (bytes 64..96, lobby-name.js),
  // read by match.js before any reveal of that round has reached this seat
  db.exec('CREATE INDEX IF NOT EXISTS lobby_names_consented_identity ON lobby_names (substr(record, 65, 32)) WHERE identity_sig IS NOT NULL');
  // READY MARKS OVER NAME RECORDS (RULED #4420, kanban #4176; rounds of version 40): one row per (round, record, consented, seat) - this seat's own
  // mark and every peer seat's mark it verified (lobby-name.js lobbyNameReadyId). A record is booked to its identity only with 2f + 1 seats' marks;
  // the record's bytes, its round key's signature and the identity's consent travel with the mark, so a seat that never took it at its door books it too.
  // PROVISIONAL MARKET CANCELS AND THEIR READY MARKS (RULED #4422/#4425, kanban #4181; rounds of version 40): a cancel taken in the last margin
  // before the entry close on fewer than f + 1 held listings is kept here, out of market_cancels, so it is out of nothing; it moves into
  // market_cancels only with 2f + 1 seats' READY marks at the decision instant (cancel-ready.js). A READY mark is this seat's own or a peer
  // seat's it verified, one row per (entry, seat), with the player's cancel signature it is over.
  db.exec(`CREATE TABLE IF NOT EXISTS market_cancel_provisional (
    entry_id BLOB PRIMARY KEY, round_id BLOB NOT NULL, signature BLOB NOT NULL, received_ms INTEGER NOT NULL)`);
  db.exec('CREATE INDEX IF NOT EXISTS market_cancel_provisional_round ON market_cancel_provisional (round_id)');
  db.exec(`CREATE TABLE IF NOT EXISTS market_cancel_ready (
    round_id BLOB NOT NULL, entry_id BLOB NOT NULL, seat BLOB NOT NULL, signature BLOB NOT NULL, ready_sig BLOB NOT NULL, seen_ms INTEGER NOT NULL,
    PRIMARY KEY (round_id, entry_id, seat))`);
  // the instant this seat decided a version-40 market's provisional cancels - once; a mark that comes later changes nothing here
  db.exec('CREATE TABLE IF NOT EXISTS market_cancel_decided (round_id BLOB PRIMARY KEY, decided_ms INTEGER NOT NULL)');
  db.exec(`CREATE TABLE IF NOT EXISTS lobby_name_ready (
    round_id BLOB NOT NULL, record BLOB NOT NULL, consented INTEGER NOT NULL, seat BLOB NOT NULL, ready_sig BLOB NOT NULL,
    signature BLOB NOT NULL, identity_sig BLOB, seen_ms INTEGER NOT NULL,
    PRIMARY KEY (round_id, record, consented, seat))`);
  for (const t of ['objections', 'rerun_objections'])
    if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'block_hash'))
      db.exec(`ALTER TABLE ${t} ADD COLUMN block_hash BLOB`);
  // AN OBJECTION CARRIES ITS TRANSCRIPT AND RECEIPTS (§13ARULED 2026-10-04): the bundle a seat checked
  // at its door is kept with the row. A row from before carries none, and holds only on this seat's own replay, as it did.
  for (const t of ['objections', 'rerun_objections'])
    if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'bundle'))
      db.exec(`ALTER TABLE ${t} ADD COLUMN bundle BLOB`);
  // A FORK PAIR SAYS WHETHER BOTH ITS MARKS WERE RECEIPTED BY A SEAT (§13BRULED 2026-10-05 (b)): a
  // same-parent pair forfeits only then. A row from before counts as not receipted.
  // A SETTLEMENT TXID OF THE HISTORY KEEPS THE WINNERS' SHARES IT PAYS (kanban #2277): a row made ACCEPTED on it splits a late stake by them. A row
  // from before carries none (NULL), and the round's shares are then derived from this seat's own plan instead of kept from another txid
  if (!db.prepare('PRAGMA table_info(lock_settlement_txids)').all().some((c) => c.name === 'shares'))
    db.exec('ALTER TABLE lock_settlement_txids ADD COLUMN shares TEXT');
  if (!db.prepare('PRAGMA table_info(fork_pairs)').all().some((c) => c.name === 'receipted'))
    db.exec('ALTER TABLE fork_pairs ADD COLUMN receipted INTEGER NOT NULL DEFAULT 0');
  // A DONATION OUTPUT SAYS WHETHER THE SENDER'S KEY IS ON ITS CONTRACT (2026-10-05): 1 when its payment
  // image is the entry's player key. A row from before carries the zero image.
  if (!db.prepare('PRAGMA table_info(donation_outputs)').all().some((c) => c.name === 'sender_on_contract'))
    db.exec('ALTER TABLE donation_outputs ADD COLUMN sender_on_contract INTEGER NOT NULL DEFAULT 0');
  // AND THAT KEY ITSELF FOR A ROW TAKEN FROM ANOTHER SEAT: a reserve row learned from a peer has no entry
  // stored here to read the player key from, so the image the federation's contract carries is kept beside it
  if (!db.prepare('PRAGMA table_info(donation_outputs)').all().some((c) => c.name === 'image'))
    db.exec('ALTER TABLE donation_outputs ADD COLUMN image TEXT');
  // AND WHAT IT PAID FOR WHEN IT IS NO ROUND'S ENTRY: an item purchase's reserve output, "game · item id"
  if (!db.prepare('PRAGMA table_info(donation_outputs)').all().some((c) => c.name === 'item'))
    db.exec('ALTER TABLE donation_outputs ADD COLUMN item TEXT');
  // AND A MARKET DONATION'S PARTS (kanban #580): each filled order's entry, player key and fee, as JSON - a market pays its donation once per
  // round out of every order's fee, so the row itself names no one player
  if (!db.prepare('PRAGMA table_info(donation_outputs)').all().some((c) => c.name === 'parts'))
    db.exec('ALTER TABLE donation_outputs ADD COLUMN parts TEXT');
  // AND WHETHER ONLY A PEER VOUCHED FOR ITS ROUND (kanban #3844): 1 for a row kept from another seat's GET /reserves (reserve-book.js
  // verifyPeerReserveRow); this seat's own verification or payout record of the same outpoint clears it
  if (!db.prepare('PRAGMA table_info(donation_outputs)').all().some((c) => c.name === 'peer'))
    db.exec('ALTER TABLE donation_outputs ADD COLUMN peer INTEGER NOT NULL DEFAULT 0');
  // A PEER'S ANSWER TO AN OFFERED FIRST MARK NAMES ITS BLOCK (§13C, RULED 2026-09-24): this node's tip when it recorded
  // the answer. A store made before the ruling gets the column; a row there names none, and its refusal counts nowhere.
  if (!db.prepare('PRAGMA table_info(first_mark_offers)').all().some((c) => c.name === 'block_hash'))
    db.exec('ALTER TABLE first_mark_offers ADD COLUMN block_hash BLOB');
  // §13C'S EVIDENCE COUNTS BY WHEN THIS SEAT HELD IT (§13A, WINDOW-10-SPEC, RULED 2026-10-01): a record of a mark
  // keeps the moment it was made here, and counts in a decision only if it was held before the decision's instant. A row
  // from before the column counts as held from the start.
  if (!db.prepare('PRAGMA table_info(evidence_blocks)').all().some((c) => c.name === 'seen_ms'))
    db.exec('ALTER TABLE evidence_blocks ADD COLUMN seen_ms INTEGER');
  // AND WHICH PEER A PULLED RECORD CAME FROM (kanban #1883, #1914, #1489): NULL for this seat's own record (every row from
  // before the column is one), the peer's address for a record #pullEvidenceBlocks kept - so what one peer can add is
  // bounded per peer, and this seat serves on only the records of marks it holds itself.
  if (!db.prepare('PRAGMA table_info(evidence_blocks)').all().some((c) => c.name === 'pulled_from'))
    db.exec('ALTER TABLE evidence_blocks ADD COLUMN pulled_from TEXT');
  // AND WHICH PEER A PULLED PAIR CAME FROM (kanban #2060, #1548, #1738, #1883, #1914, #1489): NULL for a pair this seat
  // kept on its own record (every row from before the column), the peer's address for one #equivocationProven pulled from
  // a peer's /equivocation, /late-first-mark or /entry-void answer - so what one peer can add is bounded per peer.
  for (const t of ['fork_pairs', 'first_mark_pairs'])
    if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'pulled_from'))
      db.exec(`ALTER TABLE ${t} ADD COLUMN pulled_from TEXT`);
  // AND BEFORE AN ENTRY_VOID SAID HOW THIS SIGNER NODE LEARNED IT (M3.3-34): every row
  // it already holds was decided on its own record.
  if (!db.prepare('PRAGMA table_info(entry_voids)').all().some((c) => c.name === 'learned'))
    db.exec("ALTER TABLE entry_voids ADD COLUMN learned TEXT NOT NULL DEFAULT 'own'");
  // AND THE SIGNATURE OVER A NAMED ADDRESS (kanban #1071): a store from before keeps its rows, which cannot be handed on
  if (!db.prepare('PRAGMA table_info(payout_address)').all().some((c) => c.name === 'signature'))
    db.exec('ALTER TABLE payout_address ADD COLUMN signature BLOB');
  // AND THE SIGNERS A PROTOCOL-27 FORFEIT NAMES (kanban #1044 B1, ruling #1131 3): a row from before is a FROST forfeit and names none
  if (!db.prepare('PRAGMA table_info(forfeits)').all().some((c) => c.name === 'signers'))
    db.exec('ALTER TABLE forfeits ADD COLUMN signers TEXT');
  // AND A REVEAL'S SESSION-KEY SIGNATURE (kanban #4381, ruling #4439 (a), version 40): a row from before (or of an earlier round) holds none
  if (!db.prepare('PRAGMA table_info(head_to_head_reveals)').all().some((c) => c.name === 'proof'))
    db.exec('ALTER TABLE head_to_head_reveals ADD COLUMN proof BLOB');
  // A ROUND'S CENSUS ROOT, READ ONCE (kanban #5836, #5831): the stall book's first census posting decoded every stored contract on the event
  // loop to find the rounds naming one root (7.3-8.7 s at a seat's 926k rounds). Each round's root, census height (u32 BE) and version
  // (u16 BE), as its contract's bytes hold them, are kept here by the rounds table's rowid `n`: written when the round is (round.js), and for
  // the rounds from before by round-census.js in steps after start. Separate tables, not a column on rounds: CREATE INDEX on a new rounds
  // column reads the whole rounds table at start (#5530: start must stay fast); these start empty. Pruned rows may stay in round_census (no
  // AFTER DELETE trigger, so prune stays fast); readers join rounds by rowid and round_id (round-census.js), and triggers keep round_census in
  // step when a round is updated or inserted at a rowid <= done_to (reused after a prune). round_census_fill.done_to: every rounds rowid up to
  // it has its row.
  db.exec(`
    CREATE TABLE IF NOT EXISTS round_census (root BLOB NOT NULL, n INTEGER NOT NULL, round_id BLOB NOT NULL, height BLOB, version BLOB,
      PRIMARY KEY (root, n)) WITHOUT ROWID;
    CREATE UNIQUE INDEX IF NOT EXISTS round_census_by_n ON round_census (n);
    CREATE TABLE IF NOT EXISTS round_census_fill (k INTEGER PRIMARY KEY CHECK (k = 0), done_to INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS round_census_update AFTER UPDATE OF contract ON rounds
      WHEN substr(OLD.contract, 238, 32) IS NOT substr(NEW.contract, 238, 32) OR substr(OLD.contract, 230, 4) IS NOT substr(NEW.contract, 230, 4)
        OR substr(OLD.contract, 2, 2) IS NOT substr(NEW.contract, 2, 2) BEGIN
      DELETE FROM round_census WHERE n = OLD.rowid;
      INSERT INTO round_census (root, n, round_id, height, version)
        VALUES (substr(NEW.contract, 238, 32), NEW.rowid, NEW.round_id, substr(NEW.contract, 230, 4), substr(NEW.contract, 2, 2));
    END;
    CREATE TRIGGER IF NOT EXISTS round_census_insert AFTER INSERT ON rounds
      WHEN NEW.rowid <= (SELECT done_to FROM round_census_fill WHERE k = 0) BEGIN
      DELETE FROM round_census WHERE n = NEW.rowid;
      INSERT INTO round_census (root, n, round_id, height, version)
        VALUES (substr(NEW.contract, 238, 32), NEW.rowid, NEW.round_id, substr(NEW.contract, 230, 4), substr(NEW.contract, 2, 2));
    END;
  `);
  // THE KEYS THAT SAT ON A COMMITTEE THIS SEAT RECORDED (kanban #7631, committee-keys.js): one row a key, read by its key. The trigger writes them from here on;
  // rows from before lie below `left_below` and are read in steps after a start. Nothing here reads signer_nodes but its newest rowid. No round_id
  // column: the prune passes it by. An older tree on this store ignores both tables, and the trigger goes on keeping them
  db.exec(`
    CREATE TABLE IF NOT EXISTS committee_keys (pubkey BLOB PRIMARY KEY) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS committee_keys_fill (k INTEGER PRIMARY KEY CHECK (k = 0), left_below INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS committee_keys_add AFTER INSERT ON signer_nodes BEGIN INSERT OR IGNORE INTO committee_keys (pubkey) VALUES (NEW.pubkey); END;
    INSERT OR IGNORE INTO committee_keys_fill (k, left_below) SELECT 0, COALESCE(MAX(rowid), 0) + 1 FROM signer_nodes;
  `);
  // THE PROVIDERS' SIGNED CLAIMS A GUARDIAN HOLDS FOR A LIQUIDITY LIST NOT SIGNED YET (kanban #6981, liquidity-claims-kept.js): two epochs of them, one a
  // provider. It names no round (no round_id column), so the prune's search for tables that mark a round used passes it by; and it is no kind of
  // gateway_seatings, where a tree from before it would take a row it does not know for a gateway seating
  db.exec('CREATE TABLE IF NOT EXISTS liquidity_claims_held (epoch INTEGER NOT NULL, node TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (epoch, node))');
  keepInvoicesOfSends(db);   // kanban #7012
  return db;
}

/**
 * The node's own keypair, made once and kept.
 *
 * Generated on first ask and read from the file every time after, so a daemon
 * that restarts is the same node to every client that has one of its receipts.
 * A node that made a fresh key on each start would invalidate every receipt it
 * had ever issued the moment it was restarted.
 */
/**
 * ONE KEY, AND IT IS THE BOND KEY.
 *
 * This was an ed25519 key, and that made the node's identity a different
 * ANIMAL from its census entry: 5A.3B derives a bond output from `node_pubkey`
 * on secp256k1, so an ed25519 identity could never be the key a bond is posted
 * under. Measured before this changed: of 500 fresh ed25519 identities, 235
 * happened to be valid secp x-only points and the node held the secp secret
 * for NONE of them. So "the committee is the assigned census" was not a rule
 * anybody could satisfy - the trusted list and the assigned list could not
 * contain the same bytes.
 *
 * It is one key now: x-only secp256k1, the key a bond is built from, the key
 * an advertisement is signed with, and the key a receipt is signed with -
 * BIP-340 throughout.
 *
 * A NODE THAT ALREADY HAS A SECRET KEEPS IT. The pubkey column is recomputed
 * from it, so an existing daemon changes IDENTITY - its old ed25519 key names
 * nobody now - rather than losing its file. That is a rotation and it is
 * written down in TASKBOOK: receipts issued under the old key verify under
 * nothing, which is the honest consequence of the two key spaces having been
 * wrong to begin with.
 */
/**
 * THE NODE IDENTITY FROM THE OWNER'S SEED (kanban #650/#653, 2026-10-25: "the node identity (without nostr) needs to be tied to the
 * seed"): the installer hands the key its seed gives (arena-installer/src/seed.js nodeKeyOf) before the node's first start, so the same
 * 24 words - or the same nsec - restore the same node, its bond included. A node that has an identity keeps it: answers whether `secret`
 * is now this node's key.
 */
export function adoptIdentity(db, secret) {
  const pubkey = schnorr.getPublicKey(secret);
  const row = db.prepare('SELECT pubkey FROM identity WHERE one = 0').get();
  if (row) return Buffer.from(new Uint8Array(row.pubkey)).equals(Buffer.from(pubkey));
  db.prepare('INSERT INTO identity (one, secret, pubkey) VALUES (0, ?, ?)').run(secret, pubkey);
  return true;
}

export function nodeIdentity(db) {
  const row = db.prepare('SELECT secret, pubkey FROM identity WHERE one = 0').get();
  if (row) {
    const secret = new Uint8Array(row.secret);
    const held = new Uint8Array(row.pubkey);
    let pubkey;
    try { pubkey = schnorr.getPublicKey(secret); }
    catch { pubkey = null; }
    // A secret this curve cannot use is not a secret this node can sign with.
    // Astronomically unlikely from 32 random bytes and refused rather than
    // worked around, because the alternative is a node that cannot receipt.
    if (!pubkey) throw new Error('this node\'s stored secret is not a key it can sign with');
    if (!held.every((b, i) => b === pubkey[i]))
      db.prepare('UPDATE identity SET pubkey = ? WHERE one = 0').run(pubkey);
    return { secret, pubkey };
  }

  const secret = schnorr.utils.randomSecretKey();
  const pubkey = schnorr.getPublicKey(secret);
  db.prepare('INSERT INTO identity (one, secret, pubkey) VALUES (0, ?, ?)').run(secret, pubkey);
  return { secret, pubkey };
}
