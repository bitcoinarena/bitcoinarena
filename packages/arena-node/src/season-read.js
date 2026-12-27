// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEASON'S ROUNDS AS THIS NODE HOLDS THEM (feature 1): what GET /season hands protocol season.js - one game's
// rounds started inside a window, each entry with the FINAL result and the amount its round's settlement paid it.
//
// EVERY FIGURE IS READ FROM THIS NODE'S OWN STORE, as the dashboard's are (dashboard.js), and nothing is worked out again:
//   - A RESULT counts once it is FINAL here: the round's census committee's threshold of signed results agreeing on one
//     run (verdict.js `verifiedFinal` - every signature verified, a stranger's or a forger's dropped) AND that many
//     committee seats' FINAL signatures on that run held (final_sigs keeps only those that counted when they came:
//     a committee seat, a signature that verifies, signed inside the tolerance - finality.js `takeFinalSig`). A run
//     still in its objection window, suspended or re-run is not on the season yet. A no-quorum decision (§13C) or an
//     entry void (§13C's ENTRY_VOID) this node wrote stands for the result, as it does for the settlement.
//   - AN AMOUNT counts once the round's settlement is ACCEPTED here (settlement-state.js `stateOf`, every federation's
//     for a round that takes any): an entry whose stake lock the settlement claimed was paid 0; one whose lock it did
//     not claim got the lock's amount back (the net stake, its own verified lock's field), plus the share the settlement
//     paid its key (lock_settlement_shares - the signed plan's `stakeShares`). A late loser's own settlement (§13A,
//     C3b-1) counts the same way once it is ACCEPTED, and holds the entry back while it is not. That is how a market's
//     right pick, a qualifier and a loser all come out of the same three rows, with no rank curve and no pari-mutuel
//     table run here: the settlement already ran them, and its signers signed what it paid.
//   - A FREE ROUND pays 0 to everyone and has no settlement: its entries count on their FINAL result alone. A FREE
//     MARKET has neither a result per entry nor a settlement, so nothing of it is on a season.
//
// WHO AN ENTRY COUNTS UNDER: a head-to-head entry's identity (h2h_identities - the identity key's own signature over the
// round, the entry and the key), else the identity the round key's signed lobby record names (POST /name
// verifies that record under the round key), else the round key itself. The round key alone would make every round a new
// player - each tab joins under a fresh one - and the season would be a list of strangers.
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { decodeLobbyName, nameReadyRule } from '../../arena-protocol/src/lobby-name.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';   // kanban #4176
import { toHex } from '../../arena-protocol/src/hash.js';
import { finalRerunResult } from './finality.js';
import { verifiedFinal, runId } from './verdict.js';
import { stateOf } from './settlement-state.js';
import { seasonRoundsToJson, signSeasonAccount } from '../../arena-protocol/src/season.js';
import { performance } from 'node:perf_hooks';
import { timed } from './slow.js';

const ACCEPTED = 'ACCEPTED';
const hex = (b) => toHex(new Uint8Array(b));

/**
 * THE ROUNDS AS GET /season-rounds HANDS THEM ON, SIGNED (kanban #1153): each round's wire JSON with its contract (hex, as this seat
 * stores it) and this seat's signature over its account once every entry of it is settled here (protocol signSeasonAccount: round keys
 * in, names out) - `sigs` empty while it is not. What a leaderboard payout and the weekly board badge count a round on: the threshold
 * of the round's own draw signing the same account. `sign(digest)` -> 64 bytes under this seat's node key.
 */
export function signedSeasonRoundsJson(round, rounds, sign) {
  return drained(signedSeasonRoundsSteps(round, rounds, sign));
}
function* signedSeasonRoundsSteps(round, rounds, sign) {
  const json = seasonRoundsToJson(rounds);
  const out = [];
  for (let i = 0; i < json.length; i++) {
    const j = json[i];
    let row = null; try { row = round.get(Buffer.from(j.roundId, 'hex')); } catch { row = null; }
    const contract = row && row.contract ? hex(row.contract) : null;
    // A VERSION-40 ROUND (kanban #4281, RULED #4434 comment 13145): #4420's READY marks and its signing from final_after are withdrawn - the entry
    // names its identity, no name record is booked, so the account is signed as below 40 and carries no READY evidence
    const sig = contract ? signSeasonAccount({ ...rounds[i], contract }, round.pubkey, sign) : null;
    out.push({ ...j, contract, sigs: sig ? [sig] : [] });
    yield;
  }
  return out;
}

/**
 * IN SLICES, THE LOOP FREE BETWEEN THEM (kanban #3702, measured 2026-12-02 after the roll: the season read behind GET /season-rounds and
 * the boards held a seat's loop 5-7 s at a time - "[lag] nobody timed", GET /games probes waiting up to 7.5 s on the seat host's seats; on a
 * copy of seat 7's store the RPS read was 3.3 s, one round's results verified at most ~7 ms). The same reads, step by step: at most
 * SEASON_SLICE_MS of work, then the loop takes its other doors (setImmediate) before the next slice. What comes out is the read's, byte for
 * byte; the store may take new rows between two slices, as it may between two reads.
 */
export const SEASON_SLICE_MS = 20;
const drained = (steps) => { for (;;) { const s = steps.next(); if (s.done) return s.value; } };
async function sliced(steps, sliceMs = SEASON_SLICE_MS, label = null) {
  // one slice: the steps' end, or null when its time is over
  const slice = () => { const until = performance.now() + sliceMs; for (;;) { const s = steps.next(); if (s.done) return s; if (performance.now() >= until) return null; } };
  for (;;) {
    // EACH SLICE UNDER THE NAME (kanban #6104): `timed` round the whole job sees its first stretch only, and a later slice that holds the loop would be "nobody timed"
    const done = label ? timed(label, slice) : slice();
    if (done) return done.value;
    await new Promise((ok) => setImmediate(ok));
  }
}
/** Any steps (a generator that yields between pieces of its work) run in slices, as above: its return value. `label`: each slice is written down under it (slow.js). */
export function runSliced(steps, { sliceMs, label } = {}) { return sliced(steps, sliceMs, label); }
/** seasonRounds, in slices (above). */
export function seasonRoundsSliced(round, opts, { sliceMs } = {}) { return sliced(seasonRoundsSteps(round, opts), sliceMs); }
/** signedSeasonRoundsJson, in slices (above). */
export function signedSeasonRoundsJsonSliced(round, rounds, sign, { sliceMs } = {}) { return sliced(signedSeasonRoundsSteps(round, rounds, sign), sliceMs); }

/**
 * THE ROUNDS WITH ENTRIES, FOUND BY THE ENTRIES' INDEX (kanban #3562, the outage of 2026-11-24 00:00-00:40Z): asked as a scan of every
 * round with an EXISTS per row, a pass read the whole rounds table - seat 1's copy: 673,190 rounds, 2,358 with entries, 920 MB read, 3.3 s
 * cold on the seat host's disk - and GET /season and /season-rounds run it every 5 minutes per game set; with the seats' load the passes held
 * the loop 28-46 s at a time. Driven from entries_by_round: 23 MB, 0.26 s. The rows and their order (the table's rowid order) are the scan's.
 * Since kanban #3702 the read goes page by page (seasonRoundRows below); this statement stays the reference for its rows and order.
 */
export const SEASON_ROUNDS_SQL = 'SELECT r.round_id, r.contract FROM rounds r WHERE r.round_id IN (SELECT DISTINCT round_id FROM entries) ORDER BY r.rowid';

/**
 * The rounds of `games` (a Set of game id hex) this node holds with entries, started in [fromMs, toMs), read into the
 * shape protocol season.js takes. `isMarket(contract)`: whether the round's game is attested (a market) - its entries
 * carry no result, only a pick, and their amounts come from the settlement alone.
 */
export function seasonRounds(round, opts = {}) {
  return drained(seasonRoundsSteps(round, opts));
}
/**
 * THE SAME ROUNDS, PAGE BY PAGE (kanban #3702): SEASON_ROUNDS_SQL in one statement was one hold of the loop (8 ms warm, 262 ms cold on a copy
 * of seat 7's store); the ids of the rounds with entries are read SEASON_IDS_PAGE at a time from the entries' index, each round by its key,
 * and put in the table's rowid order - SEASON_ROUNDS_SQL's rows in its order.
 */
export const SEASON_ROUND_IDS_SQL = 'SELECT DISTINCT round_id FROM entries WHERE round_id > ? ORDER BY round_id LIMIT ?';
const SEASON_ROUND_OF_SQL = 'SELECT rowid AS k, round_id, contract FROM rounds WHERE round_id = ?';
const SEASON_IDS_PAGE = 256;
function* seasonRoundRows(db) {
  const page = db.prepare(SEASON_ROUND_IDS_SQL), one = db.prepare(SEASON_ROUND_OF_SQL);
  const rows = [];
  let after = Buffer.alloc(0);
  for (;;) {
    const ids = page.all(after, SEASON_IDS_PAGE);
    for (const { round_id: rid } of ids) { const r = one.get(rid); if (r) rows.push(r); }
    yield;
    if (ids.length < SEASON_IDS_PAGE) break;
    after = ids[ids.length - 1].round_id;
  }
  rows.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  return rows;
}
function* seasonRoundsSteps(round, { games, fromMs, toMs, isMarket = () => false } = {}) {
  const db = round.db;
  // ONLY ROUNDS WITH ENTRIES - a season is of players, and a seat holds thousands of series rounds nobody joined
  const rows = yield* seasonRoundRows(db);
  const out = [];
  for (const row of rows) {
    let c;
    try { c = decodeRoundContract(new Uint8Array(row.contract)); } catch { continue; }
    if (!(c.gameId instanceof Uint8Array) || !games.has(hex(c.gameId))) continue;
    const startMs = BigInt(c.startTimeMs);
    if (startMs < BigInt(fromMs) || startMs >= BigInt(toMs)) continue;
    const r = seasonRoundOf(round, new Uint8Array(row.round_id), c, { isMarket });
    if (r) out.push(r);
    yield;
  }
  return out;
}

/**
 * ONE ROUND as seasonRounds reads it, by its id and decoded contract - or null for a free market, which has no result per
 * entry and no settlement. What the badges (nostr-badges.js) read each round with, once its settlement is ACCEPTED, so a
 * badge counts a round exactly as the season board does.
 */
export function seasonRoundOf(round, rid, c, { isMarket = () => false } = {}) {
  const paid = c.stakeMsat > 0n;
  const market = !!isMarket(c);
  if (market && !paid) return null;
  return { roundId: hex(rid), gameId: hex(c.gameId), startMs: BigInt(c.startTimeMs), entries: entriesOf(round, rid, c, { paid, market }) };
}

function entriesOf(round, rid, contract, { paid, market }) {
  const committee = round.signerNodes(rid);
  const member = new Set(committee.map(hex));
  // THE SETTLEMENT, read once for the round: whether it went in, which locks it claimed, what it paid each key
  const settled = paid ? stateOf(round, rid) === ACCEPTED : true;
  const moves = paid && settled && typeof round.lockSettlementMoves === 'function' ? round.lockSettlementMoves(rid) : null;
  const claimed = new Set(moves && Array.isArray(moves.claims) ? moves.claims : []);
  const shares = new Map();
  for (const s of (paid && settled && typeof round.lockSettlementShares === 'function' ? round.lockSettlementShares(rid) : null) || [])
    shares.set(hex(s.pubkey), (shares.get(hex(s.pubkey)) || 0n) + BigInt(s.msat));
  // THE ROUND KEYS' SIGNED NAME RECORDS: the identity each names, and the name the player chose
  const named = new Map();
  // VERSION 40 (kanban #4281, RULED #4434 comment 13145; supersedes #4420's READY rule there): no name record is read - the entry names the identity
  // it plays for in its own bytes, its consent checked at the door (round.js enter), so nothing is carried and nothing chosen after the result
  const v40 = Number(contract.protocolVersion) >= TWO_ZERO_VERSION;
  if (!v40) for (const n of round.lobbyNames(rid)) {
    // its identity counts only with that identity's own consent, checked at the door (kanban #1278, RULED #1276); the name is shown either way
    // ...AND ONLY A RECORD F + 1 OF THE ROUND'S SEATS HOLD (kanban #3054): a record posted to some seats only made those seats book the entry to the
    // identity and the rest to the bare round key - two signed accounts of one round, neither at the threshold, and the round left the season for
    // every player in it. verify.js carryNames counts the seats that serve it: `held` 1 its bytes (the name), 2 with the identity's consent
    if (!(n.held >= 1)) continue;
    try { const r = decodeLobbyName(n.record); named.set(hex(r.playerPubkey), { identity: hex(r.identityPubkey), consented: !!n.identitySig && n.held >= 2, name: r.name || null }); } catch { /* not a record */ }
  }

  // A ROUND KEY TWO ENTRIES NAME BOOKS NEITHER BY ITS RECORD (kanban #2690, #1489 r3-h2h-2): an entry carries no signature of its player key, so a
  // stranger posted his own entry under an honest player's public round key and her consented record booked HIS forfeit to her identity. The record
  // books an entry only when it is the round's one entry of that key; a reveal's own proof (the identity over round AND entry) still books its entry.
  // A PAID ROUND'S ENTRIES ARE ITS LOCKED ONES (kanban #2835, #1489 r24-settle-1): a stranger's lockless entry under made-up keys (kept under the
  // lockless cap and relayed to every seat) had no stake lock, read as payoutMsat null, and every seat refused to sign the round's season account -
  // the round never counted for the leaderboard payout or the board badge. An entry with no stake lock held here takes no seat and pays nothing:
  // it is left out of a paid round's account (and of perKey, so an unsigned copy under a victim's key no longer strips her identity)
  // ...AND ONLY A STAKE THIS SEAT COUNTED (kanban #3961, audit 2026-11-28 settle a9-3-1): in a round whose gate mints, a stake lock handed without
  // its fee lock is kept, verified and never seen (pick a, stake-lock-signer-node.js) - no play, no place in the settlement (entriesOnRecord skips
  // it). It had a lock row, read as payoutMsat null, and every seat refused to sign the settled round's account for good. The account now takes a
  // paid round's entries by the settlement's own rule: a stake lock held AND the stake seen here.
  const counted = (entryId) => {
    const l = typeof round.stakeLock === 'function' ? round.stakeLock(entryId) : null;
    return !!(l && l.fields) && (typeof round.stakeSeen !== 'function' || !!round.stakeSeen(entryId));
  };
  const all = paid ? round.entriesOf(rid).filter(({ entryId }) => counted(entryId)) : round.entriesOf(rid);
  const perKey = new Map(); for (const { entry } of all) { const k = hex(entry.playerPubkey); perKey.set(k, (perKey.get(k) || 0) + 1); }
  // A KEY'S SHARE ONCE PER ROUND (feedback #109): the settlement pays its shares per key, and a key may hold several entries of one paid round (a
  // fresh session key each) - the whole share was added to every entry of the key, and the season summed them: two winning entries booked
  // 372,000 msat for a round that paid 282,000. The share now goes with the key's first entry only (the entries' own locks stay per entry)
  const shareBooked = new Set();
  return all.map(({ entryId, entry }) => {
    const key = hex(entry.playerPubkey);
    // VERSION 40: the identity the entry's contract names, else the bare round key - no reveal's proof either (a head-to-head reveal comes after
    // the other side's, so it could pick the identity once the result is known)
    const proven = v40 ? null : typeof round.identityOf === 'function' ? round.identityOf(entryId) : null;
    const record = named.get(key) || null;
    // A ROUND BOOKS TO AN IDENTITY ONLY WITH ITS CONSENT (kanban #1278, RULED #1276): the record's identity with its proof, or a head-to-head reveal's
    // proof (the identity key over round and entry); two different identities proven over one round key book it to neither; else the bare round key
    const consented = record && record.consented && perKey.get(key) === 1 ? record.identity : null;
    const player = v40 ? (entry.identityPubkey instanceof Uint8Array ? hex(entry.identityPubkey) : key)
      : proven && consented && hex(proven.identity) !== consented ? key : proven ? hex(proven.identity) : consented || key;
    // `roundKey` beside the player: the key the entry joined under, so a reader can tell an identity from a bare round key
    // (the badges award only an identity, protocol badges.js). season() reads no such field; /season-rounds sends it, for the
    // weekly board badge, which merges the seats' accounts on it (mergeSeasonAccounts `keys`).
    const base = { player, roundKey: key, name: record ? record.name : null, stakeMsat: entry.stakeMsat, outcome: null, score: null, payoutMsat: null,
      ...(entry.frontendPk instanceof Uint8Array ? { frontendPk: hex(entry.frontendPk) } : {}),   // the site that brought it (kanban #1346)
      ...(entry.bot === true ? { bot: true } : {}) };   // the bot mark its entry carries (kanban #581): no player of the leaderboard

    // THE RESULT (not for a market pick, whose round has an attested outcome and no run)
    if (!market) {
      const r = resultOf(round, rid, entryId, contract, committee, member);
      if (!r) return base;                                  // not FINAL here: no amount is read for it either
      base.outcome = r.outcome;
      base.score = r.score;
    }

    // THE AMOUNT
    if (!paid) return { ...base, payoutMsat: 0n };
    if (!settled) return base;
    const lock = typeof round.stakeLock === 'function' ? round.stakeLock(entryId) : null;
    if (!lock || !lock.fields || lock.fields.amountMsat === undefined) return base;
    const late = typeof round.lateLockSettlement === 'function' ? round.lateLockSettlement(rid, entryId) : null;
    if (late && late.state !== ACCEPTED) return base;
    const taken = claimed.has(lock.outpoint) || !!late;
    const share = shareBooked.has(key) ? 0n : (shares.get(key) || 0n);
    shareBooked.add(key);
    return { ...base, payoutMsat: (taken ? 0n : BigInt(String(lock.fields.amountMsat))) + share };
  });
}

/**
 * THE NAME RECORDS A VERSION-40 ROUND BOOKS HERE (RULED #4420, kanban #4176): of the READY marks this seat holds (each verified when it came,
 * verify.js carryNamesReady), those of the round's own seats are counted per record and consent; a record with 2f + 1 of them is booked. One
 * player key, one record: the newest atMs, the lowest bytes on a tie (as #3345), its consented mark over its bare one.
 * Map player hex -> { identity, consented, name, record, signature, identitySig, marks: [{ seat, readySig }] }.
 */
export function bookedNames(round, rid) {
  if (typeof round.nameReadyMarks !== 'function') return new Map();
  const committee = new Set(round.signerNodes(rid).map(hex));
  const units = new Map();
  for (const m of round.nameReadyMarks(rid)) {
    if (!committee.has(hex(m.seat))) continue;
    const k = `${hex(m.record)}:${m.consented ? 1 : 0}`;
    const u = units.get(k) || { ...m, marks: [] };
    u.marks.push({ seat: hex(m.seat), readySig: hex(m.readySig) });
    units.set(k, u);
  }
  const out = new Map();
  for (const u of units.values()) {
    if (!nameReadyRule({ n: committee.size, holders: 0, readySeats: u.marks.length }).booked) continue;
    let r; try { r = decodeLobbyName(u.record); } catch { continue; }
    const p = hex(r.playerPubkey), cur = out.get(p), k = hex(u.record);
    const better = !cur || Number(r.atMs) > Number(cur.atMs) || (Number(r.atMs) === Number(cur.atMs) && (k < hex(cur.record) || (k === hex(cur.record) && u.consented && !cur.consented)));
    if (better) out.set(p, { identity: hex(r.identityPubkey), consented: u.consented, name: r.name || null, atMs: r.atMs, record: u.record, signature: u.signature,
      identitySig: u.identitySig, marks: u.marks });
  }
  return out;
}

/**
 * THE ENTRY'S FINAL RESULT HERE, or null: §13C's decision when this node wrote one, else the committee's agreed run when
 * its threshold of results and of FINAL signatures is held.
 */
/** The same read for one entry, for a caller outside the season (kanban #4279: the round's Nostr result). `committee`: the round's signer keys. */
export function finalResultOf(round, rid, entryId, contract, committee) { return resultOf(round, rid, entryId, contract, committee, new Set(committee.map(hex))); }

function resultOf(round, rid, entryId, contract, committee, member) {
  const eid = Buffer.from(entryId);
  const voided = typeof round.entryVoid === 'function' ? round.entryVoid(eid) : null;
  if (voided) return { outcome: 'ENTRY_VOID', score: 0 };
  const decided = typeof round.noQuorum === 'function' ? round.noQuorum(eid) : null;
  if (decided) return { outcome: decided.outcome, score: 0 };
  // FINAL ON AN AGREED RE-RUN (kanban #1049): its result is the run that stands
  const onRerun = finalRerunResult(round, rid, entryId);
  if (onRerun) return { outcome: onRerun.outcome, score: onRerun.score };
  const held = round.results(rid, entryId);
  const seen = verifiedFinal(held.map((r) => r.bytes), { contract, signerNodes: committee });
  if (!seen.ok || !seen.final) return null;
  let agreed = null;
  for (const r of held) {
    try {
      const x = decodePlayerResult(splitSignedResult(r.bytes).body);
      if (member.has(hex(x.nodePubkey)) && hex(runId(x)) === seen.runId) { agreed = x; break; }
    } catch { /* not a result */ }
  }
  if (!agreed) return null;
  const signers = new Set(round.finalSigs(rid, entryId, Buffer.from(seen.runId, 'hex'))
    .map((s) => hex(s.signerPubkey)).filter((k) => member.has(k)));
  if (signers.size < seen.needed) return null;
  return { outcome: agreed.outcome, score: agreed.score };
}
