// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SEAT'S STALL BOOK (§5A.3 "Stalled in its rounds", protocol 26, RULED 2026-11-02, kanban #1044 option 2, #1052): the StallNotes of the 72 h before a census, and three jobs.
//
//   signing   after a failed round this seat lists the seats that gave it nothing, once per round and stage, and hands the note to the round's seats and the network's:
//             RESULT      once the round's windows are over (final_after, its re-run window, the re-run's own window), for the entries §13C decided VOID: the seats whose
//                         signed result this seat did not hold at the end of the re-run window. A seat that was not running at that moment signs nothing
//             FINAL       once entries are due (the re-run's own final_after + 60 s, the last moment any entry of the round can be), for the entries with a result at the threshold
//                         and short of their FINAL signatures: the seats that did not sign FINAL for that run. A seat that did not sign it itself lists nobody. Read once
//             SETTLEMENT  2 h after final_after with the settlement not landed: the seats silent at this seat's last settlement pass: no signed word where it stopped (plan, ack, commit
//                         or share), or a refusal after signing FINAL (settlement.js #stoppedAt). By then every seat has had its turn to ask (a turn every 2 blocks, 7 seats). Off below
//                         STALL_SETTLEMENT_HEIGHT (RULED 2026-11-03, #1069): no such note is signed, taken or counted there
//             A seat that was silent itself signs nothing: its own list would have no standing. A seat that never asked has nothing to list. Nothing is noted in a round that worked.
//   posting   the duty node reads the notes it holds and gathers, and carries each stalled node in the census claim with its 3 rounds' notes (stall.js stalledFrom)
//   checking  a seat checks a claim's stalled list on its own draw (stall.js checkStallProof). A signed result held here clears nobody: a claim stands on what it carries (#1052)
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { censusDoneTo, fillRoundCensusAll, roundsOfRoot } from './round-census.js';
import { provenSeating } from '../../arena-protocol/src/presence.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { NO_QUORUM_FINAL_GRACE_MS, stallSettlementPoint } from '../../arena-protocol/src/constants.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { PROVISIONALLY_FINAL } from '../../arena-protocol/src/objection.js';
import { resultFinality } from './finality.js';
import { STALL_STAGE, STALL_WINDOW_MS, STALL_SETTLEMENT_WAIT_MS, signStallNote, verifyStallNote, decodeStallNote, stallsOut, settlementNotesCount, stallNoteCounts, stallCloseMs, stallWindow, stalledFrom, stallH3Of, STALL_SEASON_BLOCKS, checkStallProof } from '../../arena-protocol/src/stall.js';

/** Notes are kept this long past their round's close: a census reads 72 h, and a posting is made a day ahead. */
const STALL_KEEP_MS = 7n * 86400000n;
/** At most this many notes or certificates one GET /stall-notes answers. */
export const STALL_NOTES_PER_ANSWER = 4096;
const ACCEPTED_STATE = 'ACCEPTED';
/** Two passes further apart than this mean this seat was not running between them. */
const STALL_TICK_GAP_MS = 300000n;
/** The FINAL stage looks at rounds with a FINAL signature this recent: a round's signatures come inside the 21 minutes up to its moment, and rounds that worked are not walked for 7 days. */
const STALL_FINAL_LOOK_MS = 3600000n;

const weightsOfStall = (entries) => {
  const out = new Map();
  for (const e of entries || []) { const k = toHex(e.pubkey); out.set(k, (out.get(k) || 0n) + BigInt(e.bondSats || 0)); }
  return out;
};
const sumOfStall = (entries) => (entries || []).reduce((s, e) => s + BigInt(e.bondSats || 0), 0n);

export function stallBook({ round, presence, verify, sign, log = () => {}, seatRoundOf = (rid) => rid, hand = async () => {}, stateOf = (rid, entry) => resultFinality(round, rid, entry).state, settlementPointOf = stallSettlementPoint }) {
  const db = round.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS stall_notes (round_id BLOB NOT NULL, stage INTEGER NOT NULL, signer TEXT NOT NULL, close_ms INTEGER NOT NULL, bytes BLOB NOT NULL,
      PRIMARY KEY (round_id, stage, signer));
    CREATE TABLE IF NOT EXISTS stall_noted (round_id BLOB NOT NULL, stage INTEGER NOT NULL, PRIMARY KEY (round_id, stage));
    CREATE TABLE IF NOT EXISTS hosting_probes (round_id BLOB NOT NULL, node TEXT NOT NULL, tries INTEGER NOT NULL, misses INTEGER NOT NULL, last_ms INTEGER NOT NULL,
      PRIMARY KEY (round_id, node));
  `);
  // THE TICK'S READS BY INDEX (kanban #5166): its sources read by time; each index holds the round id too, so the pass reads the index alone
  // (no_quorum's and settle_passes' are in store.js beside the other per-round lookups; hosting_probes is this book's own table)
  db.exec('CREATE INDEX IF NOT EXISTS hosting_probes_by_last ON hosting_probes (last_ms, round_id)');
  // WHAT CAN WAKE A QUIET ROUND (kanban #5166): a round whose only open stage is SETTLEMENT, with nothing to list, is asked again only once its
  // settlement passes or its settlement rows change. A trigger on each writer marks the round here, whatever the clock said; the tick reads and
  // empties the list each pass.
  db.exec('CREATE TABLE IF NOT EXISTS stall_touched (round_id BLOB PRIMARY KEY)');
  for (const t of ['settle_passes', 'lock_settlements', 'fed_lock_settlements']) {
    for (const [ev, row] of [['INSERT', 'NEW'], ['UPDATE', 'NEW'], ['DELETE', 'OLD']]) {
      try { db.exec(`CREATE TRIGGER IF NOT EXISTS stall_touched_${t}_${ev.toLowerCase()} AFTER ${ev} ON ${t} BEGIN INSERT OR IGNORE INTO stall_touched (round_id) VALUES (${row}.round_id); END`); } catch { /* not in this store */ }
    }
  }
  // hosting_probes IS NOT READ WHOLE EVERY PASS: it holds every round this seat probed in 7 days. The tick keeps each round's newest last_ms and
  // reads again only the rounds written or deleted since, which these triggers list. A rowid or a time would not find them: a probe updates its
  // row in place, and a row can arrive with an old time. TEMP: they see this connection's writes and leave nothing in the file
  db.exec('CREATE TEMP TABLE IF NOT EXISTS stall_probed (round_id BLOB)');
  for (const [ev, row] of [['INSERT', 'NEW'], ['UPDATE', 'NEW'], ['DELETE', 'OLD']]) {
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS stall_probed_${ev.toLowerCase()} AFTER ${ev} ON main.hosting_probes BEGIN INSERT INTO stall_probed (round_id) VALUES (${row}.round_id); END`);
  }
  // CENSUS INDEX INVALIDATION (kanban #5831): a replace in round_census (update or reused rowid <= done_to) bumps a TEMP counter so byRoot
  // drops stale entries without writing to the main store. Pruned rows stay out of answers via roundsOfRoot and namesRoot. Each book keeps its
  // own seenGen so multiple books on one db stay in step.
  try {
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS arena_round_census_gen (k INTEGER PRIMARY KEY CHECK (k = 0), g INTEGER NOT NULL);
      INSERT OR IGNORE INTO arena_round_census_gen (k, g) VALUES (0, 0);
      CREATE TEMP TRIGGER IF NOT EXISTS arena_round_census_d AFTER DELETE ON main.round_census BEGIN
        UPDATE arena_round_census_gen SET g = g + 1 WHERE k = 0;
      END;
      CREATE TEMP TRIGGER IF NOT EXISTS arena_round_census_i AFTER INSERT ON main.round_census
        WHEN NEW.n <= (SELECT done_to FROM round_census_fill WHERE k = 0) BEGIN
        UPDATE arena_round_census_gen SET g = g + 1 WHERE k = 0;
      END;
    `);
  } catch { /* not in this store */ }
  // THE HOSTING PROBES (§25B.6 last bullet, kanban #4407): what this seat saw when it probed its round's hoster ranks 1-3 in the entry window
  // (server.js lookAtHosters). A rank that missed at least HOSTING_MISS_OF of at least HOSTING_MISS_OF probes is listed in this seat's HOSTING note
  const HOSTING_MISS_OF = 2;
  const probed = (rid, node, answered, atMs) => db.prepare(`INSERT INTO hosting_probes (round_id, node, tries, misses, last_ms) VALUES (?, ?, 1, ?, ?)
    ON CONFLICT (round_id, node) DO UPDATE SET tries = tries + 1, misses = misses + excluded.misses, last_ms = excluded.last_ms`).run(rid, String(node).toLowerCase(), answered ? 0 : 1, Number(atMs));
  const probesOf = (rid, node) => db.prepare('SELECT tries, misses, last_ms FROM hosting_probes WHERE round_id = ? AND node = ?').get(rid, String(node).toLowerCase()) || null;
  function hostingSilent(rid) {
    const out = db.prepare('SELECT node FROM hosting_probes WHERE round_id = ? AND tries >= ? AND misses >= ?').all(rid, HOSTING_MISS_OF, HOSTING_MISS_OF).map((r) => r.node).filter((k) => k !== me());
    return out.length ? out.sort() : null;
  }
  const me = () => toHex(round.pubkey);
  let lastTick = null;
  // THROUGH THE ROUND'S OWN contractOf (kanban #5163, a seat's profile 2026-12-16: the tick's contractOfStall 7 % of the seat - round.get read the
  // whole row and decoded the contract to check it parses, then it was decoded again): one read of the contract, one decode, an open
  // round's kept; the same null for no round or a contract that does not parse. A round without contractOf (a test's) reads as before.
  const contractOfStall = (rid) => {
    if (typeof round.contractOf === 'function') return round.contractOf(rid instanceof Uint8Array ? rid : new Uint8Array(rid));
    const row = round.get(rid); if (!row) return null; try { return decodeRoundContract(new Uint8Array(row.contract)); } catch { return null; }
  };

  const keep = (rid, stage, signer, c, bytes) => db.prepare('INSERT OR IGNORE INTO stall_notes (round_id, stage, signer, close_ms, bytes) VALUES (?, ?, ?, ?, ?)').run(rid, stage, signer, Number(stallCloseMs(c)), bytes);
  /** A note handed over: kept when it stands, this seat holds its round, and its round's draw holds its signer. The door is open, and the signer's key is all a stranger needs to bring. */
  // THE CHEAP REFUSALS FIRST (kanban #4706): the note is decoded and its round, stall rule, stage and signer's draw checked BEFORE its BIP-340 signature, so a stranger's
  // notes for rounds this seat does not hold cost no signature check. A refusal for a bad signature says so (refusedVerify), so the door can stop after a few.
  function take(bytes) {
    let n; try { n = decodeStallNote(bytes); } catch (e) { return { ok: false, why: e.message }; }
    const signer = toHex(n.nodePubkey), rid = n.roundId, c = contractOfStall(rid);
    if (!c) return { ok: false, why: 'this seat holds no such round' };
    if (!stallsOut(c)) return { ok: false, why: 'that round is not under the stall rule' };
    if (!stallNoteCounts({ roundId: toHex(rid), stage: n.stage, silent: n.silent.map(toHex), signer }, c, settlementPointOf)) return { ok: false, why: 'a settlement note does not count at that round: STALL_SETTLEMENT_HEIGHT' };
    const d = presence.drawOf(toHex(seatRoundOf(rid)), 'settlement');
    if (!d) return { ok: false, why: 'this seat cannot draw that round' };
    if (!d.drawn.includes(signer)) return { ok: false, why: `${signer.slice(0, 16)} was not drawn for that round` };
    const v = verifyStallNote(bytes, { verify });
    if (!v.ok) return { ...v, refusedVerify: /not signed by/.test(v.why) };
    keep(rid, v.note.stage, v.note.signer, c, bytes);
    return { ok: true };
  }

  /**
   * The seats this seat lists for a round's RESULT stage, or null where it signs nothing: its own result missing, or nobody silent. What counts is what it held at the end of the
   * re-run window, the ruling's moment, so a slow seat's result that came after the entry was decided still clears it.
   */
  function resultSilent(rid, seats, untilMs) {
    const voided = db.prepare("SELECT entry_id FROM no_quorum WHERE round_id = ? AND outcome = 'VOID'").all(rid);
    const out = new Set();
    for (const v of voided) {
      const heard = new Set(db.prepare('SELECT node_pubkey FROM results WHERE round_id = ? AND entry_id = ? AND seen_ms <= ?').all(rid, v.entry_id, Number(untilMs)).map((r) => toHex(new Uint8Array(r.node_pubkey))));
      if (!heard.has(me())) continue;                                       // silent itself on this entry: no standing
      for (const k of seats) if (!heard.has(k)) out.add(k);
    }
    return out.size ? [...out] : null;
  }
  /**
   * The seats this seat lists for a round's FINAL stage, or null. An entry counts when it stands at a result's threshold with no decision against it (PROVISIONALLY_FINAL: a VOID is the
   * RESULT stage's, a held objection is no failure) and this seat signed FINAL for the run most seats signed. A round that is FINAL everywhere costs one read of the table.
   */
  function finalSilent(rid, c, seats) {
    const needed = receiptsNeeded(c.settlementSlots), byEntry = new Map();
    for (const r of db.prepare('SELECT entry_id, run_id, signer_pubkey FROM final_sigs WHERE round_id = ?').all(rid)) {
      const e = toHex(new Uint8Array(r.entry_id)), run = toHex(new Uint8Array(r.run_id));
      if (!byEntry.has(e)) byEntry.set(e, new Map());
      const runs = byEntry.get(e);
      if (!runs.has(run)) runs.set(run, new Set());
      runs.get(run).add(toHex(new Uint8Array(r.signer_pubkey)));
    }
    const out = new Set();
    for (const [e, runs] of byEntry) {
      const best = [...runs.values()].sort((a, b) => b.size - a.size)[0];
      if (best.size >= needed || !best.has(me())) continue;
      if (stateOf(rid, fromHex(e)) !== PROVISIONALLY_FINAL) continue;
      for (const k of seats) if (!best.has(k)) out.add(k);
    }
    return out.size ? [...out] : null;
  }
  /** The seats this seat lists for a round's SETTLEMENT stage, or null: landed, or this seat never asked, or nobody silent. */
  function settlementSilent(rid) {
    const landed = (p) => { const kept = p.scope ? round.fedLockSettlement(rid, p.scope) : round.lockSettlement(rid); return !!kept && kept.state === ACCEPTED_STATE; };
    const open = round.settlePassesOf(rid).filter((p) => !landed(p));
    const out = new Set(open.flatMap((p) => p.silent));
    return out.size ? [...out] : null;
  }

  /**
   * One round at this moment: signs what is due, once. Answers the notes signed. `upSinceMs`: since when this seat has been running. MEASURED on seven real seats (kanban #1052): seats
   * stopped through a round came back holding no result of the others, and each listed all of them. So a seat that was not up when the RESULT moment passed signs nothing for it. Its
   * SETTLEMENT list needs no such care: it reads answers to a pass this seat itself ran. The FINAL stage is read once: an entry short at its moment does not fail a second time.
   */
  function noteRound(rid, c, nowMs, { upSinceMs = null } = {}) {
    const seats = round.signerNodes(rid).map((k) => toHex(k));
    if (!seats.includes(me())) return [];
    const win = windowsOf(c), out = [];
    const upAt = (ms) => upSinceMs === null || ms >= BigInt(upSinceMs);
    const entriesDueMs = win.ownFinalAfterMs + NO_QUORUM_FINAL_GRACE_MS;
    const due = [[STALL_STAGE.RESULT, BigInt(nowMs) >= win.ownFinalAfterMs && upAt(win.ownFinalAfterMs), () => resultSilent(rid, seats, win.rerunDeadlineMs)],
      [STALL_STAGE.FINAL, BigInt(nowMs) >= entriesDueMs && upAt(entriesDueMs), () => finalSilent(rid, c, seats), true],
      [STALL_STAGE.SETTLEMENT, settlementNotesCount(c, settlementPointOf) && BigInt(nowMs) >= win.finalAfterMs + STALL_SETTLEMENT_WAIT_MS, () => settlementSilent(rid)],
      // HOSTING (kanban #4407): once the entry window has closed, the ranks 1-3 this seat probed that did not answer; rounds of 41 only; once
      [STALL_STAGE.HOSTING, Number(c.protocolVersion) >= 41 && BigInt(nowMs) >= BigInt(c.entryCloseMs) + 60000n, () => hostingSilent(rid), true]];
    for (const [stage, now, listOf, once = false] of due) {
      if (!now || db.prepare('SELECT 1 FROM stall_noted WHERE round_id = ? AND stage = ?').get(rid, stage)) continue;
      const silent = listOf();
      if (!silent && !once) continue;                                        // asked again next pass: a seat's turn to ask may still come
      db.prepare('INSERT OR IGNORE INTO stall_noted (round_id, stage) VALUES (?, ?)').run(rid, stage);
      if (!silent) continue;
      const bytes = signStallNote({ roundId: rid, stage, silent }, round.pubkey, sign);
      keep(rid, stage, me(), c, bytes);
      out.push(bytes);
      log(`[stall] ${toHex(rid).slice(0, 16)} ${Object.keys(STALL_STAGE).find((k) => STALL_STAGE[k] === stage)}: noted ${silent.length} silent seat(s)`);
    }
    return out;
  }

  /**
   * QUIET ROUNDS (kanban #5166, the #5163 profile: the tick 9 % of a seat, every 60 s over every round of 7 days, each contract decoded again): a
   * round no later pass can sign anything for is kept here and not read again while it stays in the tick's sources. A later pass can act on a
   * round only through a stage that is not noted yet and
   *  - RESULT / FINAL: whose moment is still ahead - a pass signs these only in the pass that crosses the moment (upSinceMs is the pass before);
   *  - HOSTING: of a round of 41 - noted once, at the first pass after its moment;
   *  - SETTLEMENT: of a round where it counts - asked every pass until something is listed.
   * 'closed': no such stage, nothing can wake it (the contract, the stall rule and a noted stage do not change; a round not under the rule is here
   * on its first pass). 'settlement': only SETTLEMENT is open, this seat sits in the round, its moment passed and this pass listed nobody - its
   * settlement passes or settlement rows changing (stall_touched) wake it. A round this seat does not sit in is quiet only as 'closed'.
   */
  const quiet = new Map();
  let probedMs = null;   // round hex -> newest last_ms of its probes, the rounds of hosting_probes inside the 7 days; null: read the table
  let probedVersion = null;   // the data_version they were read at
  const QUIET_CLOSED = 'closed', QUIET_SETTLEMENT = 'settlement';
  let quietReads = 0;   // contracts read by the tick, for the tests (kanban #5166)
  function quietOf(rid, c, now) {
    if (!c) return null;                                                   // no such round (yet): one read a pass, as before
    if (!stallsOut(c)) return QUIET_CLOSED;
    const noted = new Set(db.prepare('SELECT stage FROM stall_noted WHERE round_id = ?').all(rid).map((r) => Number(r.stage)));
    const win = windowsOf(c);
    if (!noted.has(STALL_STAGE.RESULT) && !(win.ownFinalAfterMs < now)) return null;
    if (!noted.has(STALL_STAGE.FINAL) && !(win.ownFinalAfterMs + NO_QUORUM_FINAL_GRACE_MS < now)) return null;
    if (!noted.has(STALL_STAGE.HOSTING) && Number(c.protocolVersion) >= 41) return null;
    if (noted.has(STALL_STAGE.SETTLEMENT) || !settlementNotesCount(c, settlementPointOf)) return QUIET_CLOSED;
    if (now < win.finalAfterMs + STALL_SETTLEMENT_WAIT_MS) return null;
    if (!round.signerNodes(rid).some((k) => toHex(k) === me())) return null;
    return QUIET_SETTLEMENT;
  }

  /** Every round due, a pass. A round's seats get its notes, then every seat, so the duty node holds them whoever it is. */
  async function tick(nowMs = round.now()) {
    const now = BigInt(nowMs);
    // A CLOCK THAT WENT BACK (a test's, or a stepped one): what was quiet was judged at a later moment - judge again
    if (lastTick !== null && now < lastTick) { quiet.clear(); probedMs = null; }   // the 7 days reach back further too
    // UP SINCE THE LAST PASS, if that was recent: a pass after a restart, or after this process stood still for 5 minutes, starts the clock again
    const upSinceMs = lastTick !== null && now - lastTick <= STALL_TICK_GAP_MS ? lastTick : now;
    lastTick = now;
    const touched = db.prepare('SELECT round_id FROM stall_touched').all();
    if (touched.length) {
      for (const r of touched) { const k = toHex(new Uint8Array(r.round_id)); if (quiet.get(k) === QUIET_SETTLEMENT) quiet.delete(k); }
      db.prepare('DELETE FROM stall_touched').run();
    }
    const since = Number(now - STALL_KEEP_MS);
    const made = [];
    // EACH SOURCE ALONE, BY ITS TIME INDEX (kanban #5166): as one UNION, SQLite merged the four arms in round-id order and so walked three of the
    // tables whole by their primary keys every pass; read apart, each is a range of its time index (the round id inside it). A round once.
    const rows = [];
    const seen = new Set();
    for (const [sql, from] of [["SELECT round_id FROM no_quorum WHERE outcome = 'VOID' AND decided_ms > ?", since],
      ['SELECT round_id FROM settle_passes WHERE made_ms > ?', since],
      ['SELECT round_id FROM final_sigs WHERE seen_ms > ?', Number(now - STALL_FINAL_LOOK_MS)]]) {
      for (const r of db.prepare(sql).all(from)) {
        const rid = new Uint8Array(r.round_id), k = toHex(rid);
        if (!seen.has(k)) { seen.add(k); rows.push([rid, k]); }
      }
    }
    // the fourth source, the probed rounds, from what is kept of it: not where another connection wrote (its writes leave no mark), nor inside a
    // transaction or after it (it may be rolled back)
    const version = db.isTransaction ? null : db.prepare('PRAGMA data_version').get().data_version;
    if (version === null || version !== probedVersion) probedMs = null;
    probedVersion = version;
    if (probedMs === null) {
      const all = db.prepare('SELECT round_id, last_ms FROM hosting_probes WHERE last_ms > ? ORDER BY last_ms').all(since);
      probedMs = new Map(all.map((r) => [toHex(new Uint8Array(r.round_id)), r.last_ms]));   // by time, so a round's newest is set last
    }
    const written = db.prepare('SELECT DISTINCT round_id FROM stall_probed').all();
    if (written.length) {
      const newest = db.prepare('SELECT MAX(last_ms) AS ms FROM hosting_probes WHERE round_id = ?');
      for (const r of written) {
        const k = toHex(new Uint8Array(r.round_id)), { ms } = newest.get(r.round_id);
        if (ms === null) probedMs.delete(k); else probedMs.set(k, ms);
      }
      db.prepare('DELETE FROM stall_probed').run();
    }
    for (const [k, ms] of probedMs) {
      if (ms <= since) probedMs.delete(k);
      else if (!quiet.has(k) && !seen.has(k)) rows.push([fromHex(k), k]);
    }
    for (const [rid, k] of rows) {
      if (quiet.has(k)) continue;
      const c = contractOfStall(rid); quietReads++;
      if (c && stallsOut(c)) made.push(...noteRound(rid, c, nowMs, { upSinceMs }));
      const q = quietOf(rid, c, now);
      if (q) quiet.set(k, q);
    }
    for (const k of quiet.keys()) if (!seen.has(k) && !probedMs.has(k)) quiet.delete(k);   // out of the sources: no longer walked, nothing kept of it
    db.prepare('DELETE FROM stall_notes WHERE close_ms < ?').run(since);
    if (made.length) await hand(made.map((b) => toHex(b)));
    return made;
  }

  const notesIn = (w) => db.prepare('SELECT bytes FROM stall_notes WHERE close_ms > ? AND close_ms <= ? LIMIT ?').all(Number(w.fromMs), Number(w.toMs), STALL_NOTES_PER_ANSWER).map((r) => new Uint8Array(r.bytes));
  /** GET /stall-notes: the notes of the window, and the certificates of the seatings that seat their rounds, as this seat holds them. */
  function answer(w) {
    const notes = notesIn(w);
    const certs = new Set();
    for (const r of db.prepare('SELECT DISTINCT round_id FROM stall_notes WHERE close_ms > ? AND close_ms <= ? LIMIT ?').all(Number(w.fromMs), Number(w.toMs), STALL_NOTES_PER_ANSWER)) {
      const cert = presence.heldCert(seatRoundOf(new Uint8Array(r.round_id)), 'settlement');
      if (cert) certs.add(toHex(cert));
    }
    return { notes: notes.map((b) => toHex(b)), certs: [...certs] };
  }

  /** The failed rounds of the window as this seat reads them: stall.js stalledFrom's `rounds`. A round whose seating cannot be proven here proves nothing here. */
  function roundsIn(w) {
    const byRound = new Map();
    for (const r of db.prepare('SELECT round_id, close_ms, bytes FROM stall_notes WHERE close_ms > ? AND close_ms <= ?').all(Number(w.fromMs), Number(w.toMs))) {
      const h = toHex(new Uint8Array(r.round_id));
      if (!byRound.has(h)) byRound.set(h, { rid: new Uint8Array(r.round_id), closeMs: BigInt(r.close_ms), notes: [], contract: contractOfStall(new Uint8Array(r.round_id)) });
      const x = byRound.get(h), bytes = new Uint8Array(r.bytes), v = verifyStallNote(bytes, { verify });
      if (v.ok && stallNoteCounts(v.note, x.contract, settlementPointOf)) x.notes.push({ ...v.note, bytes: toHex(bytes) });
    }
    const seated = new Map(), out = [];
    for (const [roundId, x] of byRound) {
      const seat = seatRoundOf(x.rid), seatRound = toHex(seat);
      if (!seated.has(seatRound)) {
        let list = null;
        const cert = presence.heldCert(seat, 'settlement'), d = cert ? presence.drawOf(seatRound, 'settlement') : null;
        if (d) { const got = provenSeating(cert, { roundId: seatRound, role: 'settlement', drawn: d.drawn, slots: d.slots, closeMs: d.closeMs, verify }); if (got.ok) list = got.seating.seated; }
        seated.set(seatRound, list);
      }
      if (seated.get(seatRound)) out.push({ roundId, closeMs: x.closeMs, seatRound, seated: seated.get(seatRound), notes: x.notes });
    }
    return out;
  }

  /**
   * THE STALLED, FOR A CENSUS THIS NODE POSTS. `entries` the census past its absent, `t` the census block's median time in ms, `ask(w)` an async answering { notes, certs } (hex)
   * from other seats, each taken first. Answers { stalled, certs }: the claims (stall.js stalledFrom) and, by `${seatRound}:settlement`, the certificates they rest on.
   */
  // THE ROUNDS NAMING A CENSUS ROOT this seat holds (kanban #1350, #5537, #5836, #5831), read once each: root hex -> { n, ids, heights, upTo },
  // the rounds' ids (32 bytes each) and census heights in rowid order. A root reserves room for 1 round at first and doubles it when full.
  // Each round's root is kept in round_census (round-census.js) and kept in step with updates and reused rowids by triggers (store.js);
  // pruned rows may stay in round_census and byRoot (skipped by roundsOfRoot and namesRoot). Any replace bumps the TEMP generation counter so
  // byRoot drops stale entries before reading again.
  const ROOT_START = 1;
  const byRoot = new Map();
  const censusGen = () => {
    try { const r = db.prepare('SELECT g FROM temp.arena_round_census_gen WHERE k = 0').get(); return r ? Number(r.g) : 0; }
    catch { return 0; }
  };
  let seenGen = censusGen();
  const pushRound = (x, rid, height) => {
    if (x.n === x.heights.length) {
      const ids = Buffer.alloc(64 * x.n), heights = new Uint32Array(2 * x.n);
      ids.set(x.ids); heights.set(x.heights);
      x.ids = ids; x.heights = heights;
    }
    x.ids.set(rid, 32 * x.n); x.heights[x.n] = height; x.n++;
  };
  function roundsNamingRoot(rootHex) {
    const k = String(rootHex).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(k)) return null;
    fillRoundCensusAll(db);
    const gen = censusGen();
    if (gen !== seenGen) { byRoot.clear(); seenGen = gen; }
    const doneTo = censusDoneTo(db);
    let x = byRoot.get(k);
    if (!x) byRoot.set(k, x = { n: 0, ids: Buffer.alloc(32 * ROOT_START), heights: new Uint32Array(ROOT_START), upTo: 0 });
    const late = [];
    for (const r of roundsOfRoot(db, k, x.upTo)) {
      if (Number(r.n) <= doneTo) pushRound(x, r.round_id, Number(r.height)); else late.push(r);
    }
    if (doneTo > x.upTo) x.upTo = doneTo;
    if (!late.length) return x.n ? x : null;
    const y = { n: 0, ids: Buffer.alloc(32 * (x.n + late.length)), heights: new Uint32Array(x.n + late.length) };
    y.ids.set(x.ids.subarray(0, 32 * x.n)); y.heights.set(x.heights.subarray(0, x.n)); y.n = x.n;
    for (const r of late) pushRound(y, r.round_id, Number(r.height));
    return y;
  }
  /** The first round naming the census root below `height` that is a duty posting's, in rowid order: { rid hex, height }, or null. */
  function dutyRoundOf(rootHex, height) {
    const x = roundsNamingRoot(rootHex);
    for (let i = 0; x && i < x.n; i++) {
      if (!(x.heights[i] < height)) continue;
      // kanban #5836: by the id's bytes, a hex string only for the round it answers
      const d = presence.dutyOfId ? presence.dutyOfId(x.ids, 32 * i) : presence.dutyOf(x.ids.toString('hex', 32 * i, 32 * i + 32));
      if (d && d.ok && namesRoot(x, i, rootHex)) return { rid: x.ids.toString('hex', 32 * i, 32 * i + 32), height: x.heights[i] };
    }
    return null;
  }
  // kanban #5836, #5831: round_census reads a contract's root and height at their places without decoding it; the round the walk names is decoded
  // here, and passed over unless it exists, parses, and names that root at that height.
  function namesRoot(x, i, rootHex) {
    const row = db.prepare('SELECT contract FROM rounds WHERE round_id = ?').get(x.ids.subarray(32 * i, 32 * i + 32));
    if (!row) return false;
    try {
      const c = decodeRoundContract(new Uint8Array(row.contract));
      return c.censusRoot instanceof Uint8Array && toHex(c.censusRoot) === String(rootHex).toLowerCase() && Number(c.censusHeight) === x.heights[i];
    } catch { return false; }
  }
  /**
   * THE STALLED TO CARRY FORWARD into a census at `censusHeight` (kanban #1350): from the claims this seat holds, newest first, each node an earlier
   * census below this one listed (with proofs or carried) whose season has not ended - named by that census's root, a duty round of it and H3.
   */
  function carriedFor(censusHeight) {
    const out = new Map();
    const heightOf = (rid) => { try { const c = contractOfStall(fromHex(rid)); return c ? Number(c.censusHeight) : null; } catch { return null; } };
    for (const { root, claim } of presence.claimsHeld ? presence.claimsHeld() : []) {
      if (!Array.isArray(claim.stalled) || !claim.stalled.length) continue;
      const named = dutyRoundOf(root, Number(censusHeight));
      if (!named) continue;
      for (const e of claim.stalled) {
        const node = String(e.node).toLowerCase();
        if (out.has(node)) continue;
        const h3 = stallH3Of(e, heightOf);
        if (!Number.isInteger(h3) || !(Number(censusHeight) < h3 + STALL_SEASON_BLOCKS) || named.height < h3) continue;
        out.set(node, { node, carried: { root, roundId: named.rid, h3 } });
      }
    }
    return [...out.values()];
  }

  async function forPosting({ entries, t, ask = null, censusHeight = null }) {
    const w = stallWindow(t);
    if (ask) {
      let got = null;
      try { got = await ask(w); } catch { got = null; }
      for (const b of (got && got.notes) || []) { try { take(fromHex(b)); } catch { /* not one */ } }
      for (const b of (got && got.certs) || []) { try { presence.takeCert(fromHex(b)); } catch { /* not one */ } }
    }
    const weights = weightsOfStall(entries);
    const carried = censusHeight === null ? [] : carriedFor(censusHeight);
    const stalled = stalledFrom({ rounds: roundsIn(w), census: [...weights.keys()], window: w, weightOf: (n) => weights.get(n) || 0n, baseWeight: sumOfStall(entries), dutyOf: presence.dutyOf, carried });
    const certs = {};
    for (const c of stalled) for (const p of c.proofs || []) {
      const key = `${p.seatRound}:settlement`;
      if (!certs[key]) certs[key] = toHex(presence.heldCert(fromHex(p.seatRound), 'settlement'));
    }
    if (stalled.length) log(`[stall] ${stalled.length} node(s) named by 4 seats of 3 failed duty rounds of the 72 h: left out of the census`);
    return { stalled, certs };
  }

  /** A SEAT'S CHECK of a claim's stalled list, past presence.js's check of its absent: every note, on this seat's own draw. Nothing it holds clears a node. */
  function check(claim, { census, w, entries, keptEntries, censusHeight = null }) {
    if (!Array.isArray(claim.stalled) || !claim.stalled.length) return { ok: true };
    const weights = weightsOfStall(entries);
    return checkStallProof(claim.stalled, { census, window: stallWindow(w.toMs), verify, settlementPointOf, censusHeight,
      earlierClaimOf: (root) => (presence.claimFor ? presence.claimFor(root) : null), drawOf: presence.drawOf, dutyOf: presence.dutyOf, weightOf: (n) => weights.get(n) || 0n, keptWeight: sumOfStall(keptEntries),
      roundOf: (ridHex) => { try { return contractOfStall(fromHex(ridHex)); } catch { return null; } },
      certOf: (ridHex, role) => { const h = claim.certs && claim.certs[`${ridHex}:${role}`]; return h ? fromHex(h) : presence.heldCert(fromHex(ridHex), role); } });
  }

  /** The round a miss names as this seat reads it (hosting-standing.js hostingMissStands roundOf): its seats and the test day its entry window closed in. */
  function missRoundOf(ridHex, dayMs = 86400000) {
    let rid; try { rid = fromHex(String(ridHex)); } catch { return null; }
    const c = contractOfStall(rid);
    if (!c) return null;
    return { seats: round.signerNodes(rid).map((k) => toHex(k)), day: Math.floor(Number(c.entryCloseMs) / dayMs) };
  }
  /** THE MISSES OF A TEST DAY (kanban #4407): each node named by HOSTING_MISS_QUORUM HOSTING notes of one round whose entry window closed that day. */
  function missesOfDay(day, dayMs = 86400000) {
    const byRound = new Map();
    for (const r of db.prepare('SELECT round_id, bytes FROM stall_notes WHERE stage = ?').all(STALL_STAGE.HOSTING)) {
      const h = toHex(new Uint8Array(r.round_id)); (byRound.get(h) || byRound.set(h, []).get(h)).push(new Uint8Array(r.bytes));
    }
    const out = [], named = new Set();
    for (const [rh, list] of byRound) {
      const ro = missRoundOf(rh, dayMs);
      if (!ro || ro.day !== day) continue;
      const seats = new Set(ro.seats), byNode = new Map();
      for (const bytes of list) {
        const v = verifyStallNote(bytes, { verify });
        if (!v.ok || !seats.has(v.note.signer)) continue;
        for (const k of v.note.silent) if (k !== v.note.signer) (byNode.get(k) || byNode.set(k, new Map()).get(k)).set(v.note.signer, toHex(bytes));
      }
      for (const [node, by] of byNode) if (by.size >= 5 && !named.has(node)) { named.add(node); out.push({ node, round: rh, notes: [...by.values()].slice(0, 5) }); }
    }
    return out;
  }
  return { take, tick, quietCount: () => quiet.size, quietReads: () => quietReads, noteRound, answer, roundsIn, forPosting, check, resultSilent, settlementSilent, notesIn, probed, probesOf, hostingSilent, missRoundOf, missesOfDay };
}
