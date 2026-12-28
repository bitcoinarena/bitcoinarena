// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HELD PART OF A SLASH'S ESCROW, AND ITS CLOSING (kanban #6134; the design and its model: spec/tla/slash-close). A version 2 table keeps in its escrow what nobody could settle by
// a proof at the cap. For 30 days seats and players hand in proofs that an entry stood in the round (slash-entry-proof.js); then the escrow closes once, over everything proven.
//
//   THE CLOSE is the first block whose median time is at or past the median time of the start's block + 30 days. From the close of the round's first bond with an escrow on, no door
//   takes a proof of that round. In the 6 blocks after it the signers hand each other what they held at the close themselves; what a signer then holds that way was held in time.
//   THE CLOSING is built from the close + 6. Its lock time is one second before the close, so no block before the close can take it. All name one height for the reserves' load,
//   whenever they build it (closingHeight), so a closing that waits for signers is one row at each, not one more an hour.
//   THE ROUND'S FIRST CLOSING fixes for good which entries stood in the round, each with its run. Every closing names what each player is OWED for its offence: the loss less what the
//   chain shows was paid the player before, for whichever offence, so over all of them a player gets the largest loss and no more (rulings, #6134 comments 19740 and 19744).
//   A LATER CLOSING FOR AN OFFENCE THAT HAS ONE goes on from the amounts that one named, less all paid since: no proof, no entry, however late its bond started.
//   ONE FOR ANOTHER OFFENCE reads its own losses over the fixed entries. It needs each one's contract and result, which their two hashes check, whoever hands them in. What nobody
//   shows in the escrow's 30 days it names as missing, and pays no player.
//
// The proofs go between the seats beside the pass, each signer in a lane of its own: a slow or lying one holds up nothing but what it was asked for.
// What the round has paid is read from the chain, 6 blocks deep, never from signatures seen. What this seat cannot read is a wait, never a closing that pays nobody: that is only for
// a complete set of entries whose loss the rule itself cannot say.
import { FORFEIT_OF_LOST_ENTRY, OFF_TABLE_CLAIM, SLASH_TABLE_HELD_VERSION, decodeSlashEscrowOutputs, fraudProofHash, slashEscrowOutputsId, slashOffenceId } from '../../arena-protocol/src/slash.js';
import { closingPaid } from '../../arena-protocol/src/slash-release.js';
import { roundlessRoundId } from '../../arena-protocol/src/liquidation-escrow.js';
import { ENTRY_PROOF_MAX_FINALS, PROVEN_BY_FINALS, PROVEN_BY_LOCK_SET, decodeSlashEntryProof, encodeSlashEntryProof, entryProofStands } from '../../arena-protocol/src/slash-entry-proof.js';
import { certifiesLockSet } from '../../arena-protocol/src/lock-set.js';
import { arbitrationCommitmentIn } from '../../arena-protocol/src/arbitration-tx.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { decodeFinalSig, splitSignedFinalSig } from '../../arena-protocol/src/final-sig.js';
import { decodePlayerResult, encodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { decodeRerunResult, runOf, splitSignedRerun } from '../../arena-protocol/src/rerun.js';
import { decodeEntryContract, entryFederation, entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { bytesEqual, compareBytes } from '../../arena-protocol/src/bytes.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { canOwe, readAuditRun } from './arbiter.js';
import { entryForSlash } from './slash-owing.js';
import { roundBonds, slashEntryBytes } from './slash-keep.js';
import { schnorr } from './schnorr.js';
import { keptVerifierOf } from './verified.js';

/** Every entry of a round proven by its lock set brings the same certificate, so an answer is kept: room for the largest round's 256 x 9 FINALs. A cache of its own, as in slash-escrow-run.js. */
const verifySig = keptVerifierOf((s, m, k) => schnorr.verify(s, m, k), 4096);
const DAY_SEC = 86400;
export const SLASH_CLOSE_SEC = 30 * DAY_SEC;
/** Blocks read at each new block, per hold, in search of what spent it. */
const SPENDER_BLOCKS = 36;
/** Starts, spends and the close are read this many blocks deep. */
export const DEEP_BLOCKS = 6;
export const NAMED_OFFENCES = [OFF_TABLE_CLAIM, FORFEIT_OF_LOST_ENTRY];
/** The offence a judged proof holds, as a closing names it: a named claim is about its transaction, every other about the run it contradicts, where it has one. */
export const offenceOf = (held) => slashOffenceId({ offence: String(held.offence ?? ''), playerPubkey: held.playerPubkey ?? null,
  about: NAMED_OFFENCES.includes(held.offence) ? held.proof.signedResultId : held.contradictedRunId ? fromHex(held.contradictedRunId) : null });
/** The closings one member's door can make this seat build in one pass: each reads the round's losses for a set of proofs. */
export const CLOSINGS_PER_MEMBER = 2;
/** A closing that still waits is built at a newer height once in so many blocks: at one height for good, a record of that height nobody reads would hold it for ever. */
export const CLOSING_STEP_BLOCKS = 1008;
/** The height a closing names, the same at every signer: 6 blocks after the close, or where its escrow confirmed if that came later, and on from there in whole steps. */
export function closingHeight({ height, tip }, confHeight) {
  const first = Math.max(height + DEEP_BLOCKS, confHeight);
  return first + Math.floor((tip - first) / CLOSING_STEP_BLOCKS) * CLOSING_STEP_BLOCKS;
}
/** Blocks in a row at which what spent a hold could not be read, before the seat says so: one failed question is no reason to call a person. */
const UNREAD_BLOCKS_SAID = 3;
/** The most proof ids a door lists, a reader takes of a list and a closing names: each entry of the largest round (256) by both kinds of proof, twice over. */
export const PROOF_IDS_READ = 1024;
/** Proofs whose entry is remembered, some 200 bytes each: those of eight of the largest rounds. */
const ENTRIES_REMEMBERED = 8 * PROOF_IDS_READ;
/** What one signer's answers may take in all while a closing waits for the proofs it names. */
const LEARN_MS = 20000;
/** Proofs asked of one door at once. */
const PROOFS_AT_ONCE = 8;
/** The proof ids a request names, as a closing's bytes hold them: hex, ascending, each once. Null for anything else. */
export const proofIdsIn = (list) => (Array.isArray(list) && list.length <= PROOF_IDS_READ && list.every((x, i) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x) && (!i || list[i - 1] < x)) ? list : null);
export const ofHeldVersion = (table) => table.version === SLASH_TABLE_HELD_VERSION;
/** A table that keeps a part back: only its escrow has a closing. */
export const holdsRest = (table) => ofHeldVersion(table) && table.heldSats > 0n;
export const closingIn = (bytes) => { try { return decodeSlashEscrowOutputs(bytes).closing ?? null; } catch { return null; } };

const readOr = (read, hex) => { try { return read(fromHex(hex)); } catch { return null; } };
/** The runs a round's row of an entry shows (GET /audit-run's fields): run hex -> its result's body. A run is the hash of its result, so whose signature is on it does not matter here. */
const runsIn = (row) => new Map([...row.results.map((r) => readOr((b) => splitSignedResult(b).body, r)), ...row.reruns.map((r) => readOr((b) => encodePlayerResult(decodeRerunResult(splitSignedRerun(b).body).result), r))]
  .filter(Boolean).map((body) => [readOr((b) => toHex(runOf(decodePlayerResult(b))), toHex(body)), body]).filter(([run]) => run));

/** The entry proofs a seat's own rows make: per entry the round's certificate where it names it, and each run with FINALs, one a signer. What does not stand is dropped at keepProof. */
export function entryProofsOf(rows, certificate = null) {
  const out = [];
  for (const row of rows) {
    const entry = fromHex(row.entry), runs = runsIn(row), finals = new Map();
    if (certificate && certificate.entries.includes(row.id)) out.push(encodeSlashEntryProof({ kind: PROVEN_BY_LOCK_SET, entry, certificate: certificate.bytes }));
    for (const f of row.finals) {
      const x = readOr((b) => decodeFinalSig(splitSignedFinalSig(b).body), f), run = x && toHex(x.runId);
      if (!runs.has(run)) continue;
      if (!finals.has(run)) finals.set(run, new Map());
      if (finals.get(run).size < ENTRY_PROOF_MAX_FINALS) finals.get(run).set(toHex(x.signerPubkey), fromHex(f));
    }
    for (const [run, by] of finals) out.push(encodeSlashEntryProof({ kind: PROVEN_BY_FINALS, entry, result: runs.get(run), finals: [...by.values()] }));
  }
  return out;
}

/**
 * THE ENTRIES A CLOSING READS, as arbiter.js settledEntries answers them: `entries` [{ entryId, runId, finalProven }], each shown by the round's `rows` or by a proof in `shown`.
 * Answers { ok, entries, contracts } or { ok: false, missing (entry ids), why } where a contract or a run's result is shown by neither: this seat lacks it, which is no reading of the
 * round. `bytes` either way: the contract and the result of each entry it could read, as slash-keep.js slashEntryBytes keeps them.
 */
export function entriesAsRead({ entries, rows, shown, contract, rid }) {
  const asked = new Set(entries.map((e) => e.entryId)), byId = new Map(rows.filter((r) => asked.has(r.id)).map((r) => [r.id, r])), out = [], contracts = [], bytes = [], missing = [], why = [];
  const lacks = (id, what) => { missing.push(id); why.push(what); };
  for (const { entryId, runId, finalProven } of entries) {
    const proofs = shown.filter((p) => toHex(p.entryId) === entryId), row = byId.get(entryId);
    const [read] = readAuditRun({ entries: [{ id: entryId, entry: proofs.length ? toHex(proofs[0].entry) : row && row.entry }] }, rid)?.entries ?? [];
    if (!read) { lacks(entryId, `the entry ${entryId.slice(0, 16)}`); continue; }
    const entry = decodeEntryContract(fromHex(read.entry));
    const runs = new Map([...(row ? runsIn(row) : []), ...proofs.filter((p) => p.runId).map((p) => [toHex(p.runId), p.result])]);
    const result = (runId && runs.get(runId)) || null, body = result && decodePlayerResult(result);
    if (runId && !(body && bytesEqual(body.playerPubkey, entry.playerPubkey))) { lacks(entryId, `the result of the run ${runId.slice(0, 16)}`); continue; }
    bytes.push({ entryId: fromHex(entryId), runId: runId ? fromHex(runId) : null, entry: fromHex(read.entry), result });
    contracts.push(entry);
    const fed = entryFederation(contract, entry);
    out.push({ ...entryForSlash(entry), entryId, federation: fed.ok ? toHex(fed.federationId) : null, runId, finalProven, unsure: null, ...(body ? { outcome: body.outcome, score: body.score } : {}) });
  }
  return missing.length ? { ok: false, missing, bytes, why: `not shown here: ${why.slice(0, 3).join(', ')}${why.length > 3 ? ` and ${why.length - 3} more` : ''}` } : { ok: true, entries: out, contracts, bytes };
}

/**
 * Made by slash-escrow-run.js with its own reads: `contextOf(start)` a confirmed escrow, `walk(ctx)` its spends on the chain, `spendsOf(rows)` them read, `signersOf(ctx)`, `cannotClose(ctx, w)` whether what is
 * left cannot pay a closing's fee. From the seat: `chainTimeAt(height)` a block's median time in ms; `roundRules(contract, rid)` -> { committee, headToHead } (null: not known here yet, `ask()` fetches it); `ownProofs(contract, rid)`
 * the entry proofs this seat's own round store makes; `startedAtTip()` the started bonds at the tip, whatever the census makes of their nodes; `lacksStart(from, to)` why a start of those blocks may be missing here, or null (slash-starts.js); `rawTx(txid, near height)`; `spenderOf(txid, vout, from, to)` -> { txid, height } of what spent it in those blocks, or null;
 * `lossesOn({ contract, rid, held, entries: [{ entryId, runId (hex or null), finalProven }], shown (decoded proofs, or kept bytes), settled })` ->
 * { ok, losses, entryIds } as lossesFor, { ok: false, unreadable: true } where the rule cannot say the loss of that whole set, { ok: false } where this seat lacks a record, with `missing`
 * where it is an entry's; `bytes` as entriesAsRead's.
 */
export function createSlashHeld({ me, clocks, db, tipHeight, chainTimeAt, entriesAtTip, txOut, rawTx, spenderOf, fetchProof, judge, confirmedOf, contextOf, walk, spendsOf, signersOf, cannotClose, urlOf, fetchFn, getJson,
  startedAtTip = async () => ((await entriesAtTip()) || []).filter((e) => e.hold), lacksStart = () => null, lossesOn, roundRules, ownProofs, log }) {
  db.exec(`CREATE TABLE IF NOT EXISTS slash_entry_proofs (round TEXT NOT NULL, id TEXT NOT NULL, bytes BLOB NOT NULL, seen_height INTEGER NOT NULL, handed INTEGER NOT NULL, PRIMARY KEY (round, id))`);
  const entryBytes = slashEntryBytes(db);
  // WHAT SPENT A HOLD: its transaction, its height and whether it names a table; `unspent_height` the last block up to which nothing did
  for (const col of ['spent_txid TEXT', 'spent_height INTEGER', 'spent_table INTEGER', 'unspent_height INTEGER']) { try { db.exec(`ALTER TABLE slash_holds ADD COLUMN ${col}`); } catch { /* there already */ } }

  // ---- THE CLOSE ----
  const deepTimes = new Map();                    // height -> median time in seconds, of blocks 6 deep
  async function secAt(height, tip) {
    if (deepTimes.has(height)) return deepTimes.get(height);
    const ms = typeof chainTimeAt === 'function' ? Number(await chainTimeAt(height)) : NaN;
    if (!(ms > 0)) throw new Error(`the median time of block ${height} cannot be read here`);
    const sec = Math.floor(ms / 1000);
    if (height <= tip - DEEP_BLOCKS) deepTimes.set(height, sec);
    return sec;
  }
  /** The close of a bond started at `startHeight`: { sec, height (null while it is ahead), tip }. A median time never falls, so the first block at or past it is found by halving. */
  async function closeOf(startHeight) {
    const tip = await tipHeight();
    const sec = await secAt(startHeight, tip) + SLASH_CLOSE_SEC;
    if (await secAt(tip, tip) < sec) return { sec, height: null, tip };
    let before = startHeight, height = tip;
    while (height - before > 1) { const mid = (before + height) >> 1; if (await secAt(mid, tip) < sec) before = mid; else height = mid; }
    return { sec, height, tip };
  }

  // ---- THE ROUND'S PROOFS ----
  const bondsOf = (rid) => roundBonds(db, rid);
  /** An escrow's spends on the chain, as this seat has read them. */
  const chainRows = (tableId) => db.prepare('SELECT * FROM slash_escrow_chain WHERE table_id = ? ORDER BY seq').all(tableId);
  /** The round's door: its first bond whose escrow holds a part, that bond's close, and who may prove an entry. Null where this seat reads none, or no committee of the round. */
  async function doorOf(rid) {
    let first = null;                             // the start of an escrow that is over: its close is still the round's
    for (const h of bondsOf(rid)) {
      if (h.ended) { if (first === null && holdsRest((await confirmedOf(h.start)).table)) first = h.height; continue; }
      const ctx = await contextOf(h.start);
      if (!ctx || !holdsRest(ctx.table)) continue;
      // the round's seats are drawn by the game's manifest (kanban #7759, proof-judge.js ready); the escrow pass says it
      if (judge.ready && !(await judge.ready(ctx.contract))) return null;
      const rules = roundRules(ctx.contract, ctx.roundId);
      return rules.committee.length ? { rid, ctx, rules, close: await closeOf(first ?? h.height) } : null;
    }
    return null;
  }
  const built = ({ close }) => close.height !== null && close.tip >= close.height + DEEP_BLOCKS;
  const rowsOf = (rid) => db.prepare('SELECT id, seen_height, handed FROM slash_entry_proofs WHERE round = ? ORDER BY id').all(rid);
  const bytesOf = (rid, id) => { const r = db.prepare('SELECT bytes FROM slash_entry_proofs WHERE round = ? AND id = ?').get(rid, id); return r ? new Uint8Array(r.bytes) : null; };
  const heldAtClose = (row, close) => close.height === null || row.seen_height < close.height;
  const inTime = (row, close) => !!row.handed || heldAtClose(row, close);
  const hasProof = (rid, id) => !!db.prepare('SELECT 1 FROM slash_entry_proofs WHERE round = ? AND id = ?').get(rid, id);
  /** Whether a lock certificate is a proof here turns on the game's kind: a seat that does not hold it asks before it reads one (kanban #7760). A proof by FINALs asks nothing. */
  async function askKind(door, bytes) {
    if (door.rules.headToHead !== null) return;
    let p; try { p = decodeSlashEntryProof(bytes); } catch { return; }
    if (p.kind === PROVEN_BY_LOCK_SET && certifiesLockSet(door.ctx.contract, true)) door.rules.headToHead = await door.rules.ask();
  }
  /** A proof's bytes from outside, read once and checked; kept where it stands. `handed`: a signer says it held it at the close. Answers { ok, id, kept } or { ok: false, why }. */
  function keepProof(door, bytes, { handed = false } = {}) {
    let p; try { p = decodeSlashEntryProof(bytes); } catch (e) { return { ok: false, why: `that is no entry proof: ${e.message}` }; }
    const id = toHex(p.id), known = hasProof(door.rid, id);
    if (!known) {
      // not known yet is no refusal: `unknown` answers as a door that cannot say, and its sender hands it again (handOn)
      if (p.kind === PROVEN_BY_LOCK_SET && door.rules.headToHead === null && certifiesLockSet(door.ctx.contract, true)) return { ok: false, unknown: true, why: 'this seat cannot say yet: it holds no manifest of that round\'s game' };
      const stands = entryProofStands(p, { roundId: door.ctx.roundId, contract: door.ctx.contract, ...door.rules, verify: verifySig });
      if (!stands.ok) return stands;
      db.prepare('INSERT OR IGNORE INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, ?, ?)').run(door.rid, id, bytes, door.close.tip, handed ? 1 : 0);
    } else if (handed) db.prepare('UPDATE slash_entry_proofs SET handed = 1 WHERE round = ? AND id = ?').run(door.rid, id);
    return { ok: true, id, kept: !known };
  }

  /** POST /slash-entry-proofs?round=: anyone's proof, until the close. A new one goes to the escrow's signers at once; `toAll`: its sender says it hands it to each of them, so only the next check looks who lacks it. */
  async function takeEntryProof(rid, bytes, { toAll = false } = {}) {
    const door = await doorOf(rid).catch(() => null);
    if (!door) return { ok: false, status: 503, why: 'this seat reads no escrow of that round that waits for proofs' };
    if (door.close.height !== null) return { ok: false, status: 409, why: `the proofs of that round closed at block ${door.close.height}` };
    await askKind(door, bytes);
    const got = keepProof(door, bytes);
    if (!got.ok) return { ok: false, why: got.why, status: got.unknown ? 503 : 409 };
    if (got.kept && !toAll) handOn(door);
    return { ok: true, kept: got.kept };
  }
  /**
   * GET /slash-entry-proofs?round=: the ids this seat holds, and which of them since before the close, itself and not by another's word. Until the close + 6 only those. With `id` that
   * proof's bytes, null where it shows none.
   */
  async function proofsOf(rid, id = null) {
    const door = await doorOf(rid).catch(() => null);
    const shown = (rows) => !door ? [] : rows.map((r) => ({ id: r.id, inTime: heldAtClose(r, door.close) })).filter((p) => p.inTime || built(door));
    if (id === null) return { round: rid, closed: !!door && door.close.height !== null, proofs: shown(rowsOf(rid)).slice(0, PROOF_IDS_READ) };
    // ONE ID READS ITS ONE ROW (kanban #7729): a signer asks for a round's proofs one by one
    const [one] = shown(db.prepare('SELECT id, seen_height, handed FROM slash_entry_proofs WHERE round = ? AND id = ?').all(rid, id));
    return one ? { round: rid, ...one, bytes: toHex(bytesOf(rid, id)) } : null;
  }

  // ---- WHAT A SIGNER'S DOOR SAYS OF A ROUND'S PROOFS: ids first, then the bytes of those wanted, one by one ----
  const doorAt = (url, rid) => `${url}/slash-entry-proofs?round=${rid}`;
  /** { closed, ids: Map id -> held at its close }; null where it says nothing that reads. */
  async function listAt(url, rid, signal) {
    try {
      const { closed, proofs } = await getJson(doorAt(url, rid), signal);
      return { closed: closed === true, ids: new Map(proofs.slice(0, PROOF_IDS_READ).map((p) => [p.id, p.inTime === true])) };
    } catch { return null; }
  }
  /** Those of `ids` that door shows, kept. It is left at the first it does not show or that does not stand: false. */
  async function fetchFrom(url, door, ids, { signal, handed = false } = {}) {
    for (let i = 0; i < ids.length; i += PROOFS_AT_ONCE) {
      const took = await Promise.all(ids.slice(i, i + PROOFS_AT_ONCE).map(async (id) => {
        try {
          const got = await getJson(`${doorAt(url, door.rid)}&id=${id}`, signal);
          await askKind(door, fromHex(String(got.bytes)));
          if (handed && await tipHeight() >= door.close.height + DEEP_BLOCKS) return false;   // taken after the close + 6 it is no proof held in time
          const kept = keepProof(door, fromHex(String(got.bytes)), { handed });
          return kept.ok && kept.id === id;
        } catch { return false; }
      }));
      if (took.includes(false)) return false;
    }
    return true;
  }
  const lanes = new Set();                        // `${round}:${signer}` a job runs for now
  const inLane = (rid, k, job) => { const lane = `${rid}:${k}`; if (lanes.has(lane)) return; lanes.add(lane); job().catch(() => {}).finally(() => lanes.delete(lane)); };
  const othersOf = (ctx) => signersOf(ctx).filter((k) => k !== me && urlOf(k));

  const delivered = new Set();                    // `${round}:${signer}:${id}` that signer listed or answered for
  /** To each signer what it does not list; a proof that comes meanwhile goes in the same lane. */
  function handOn({ rid, ctx }) {
    for (const k of othersOf(ctx)) inLane(rid, k, async () => {
      const name = (id) => `${rid}:${k}:${id}`, next = () => rowsOf(rid).find((r) => !delivered.has(name(r.id)));
      if (!next()) return;
      const theirs = await listAt(urlOf(k), rid);
      if (!theirs) return;
      for (const id of theirs.ids.keys()) if (hasProof(rid, id)) delivered.add(name(id));
      for (let r = next(); r; r = next()) {
        const { status } = await fetchFn(doorAt(urlOf(k), rid), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ proof: toHex(bytesOf(rid, r.id)), toAll: true }), signal: AbortSignal.timeout(20000) });
        if (status >= 500) return;                // it has not read the escrow yet: again at the next check
        delivered.add(name(r.id));
      }
    });
  }
  /** Every proof this seat's own round store makes, unasked, and what a signer has not answered for yet. */
  const handIn = (door) => inLane(door.rid, me, async () => {
    for (const bytes of await ownProofs(door.ctx.contract, door.ctx.roundId)) { await askKind(door, bytes); keepProof(door, bytes); await new Promise((next) => { setImmediate(next); }); }   // up to nine signatures a proof: the seat's other work goes between
    handOn(door);
  });
  const pulled = new Set();                       // `${round}:${signer}` whose list was given after its own close and is read to the end: it held no more
  function pullProofs(door) {
    for (const k of othersOf(door.ctx)) if (!pulled.has(`${door.rid}:${k}`)) inLane(door.rid, k, async () => {
      const theirs = await listAt(urlOf(k), door.rid);
      if (!theirs) return;
      const had = new Set(rowsOf(door.rid).filter((r) => inTime(r, door.close)).map((r) => r.id));
      const all = await fetchFrom(urlOf(k), door, [...theirs.ids].filter(([id, held]) => held && !had.has(id)).map(([id]) => id), { handed: true });
      if (all && theirs.closed) pulled.add(`${door.rid}:${k}`);
    });
  }
  const listed = new Map();                       // signer's door -> { tip, ids }: its list as last read for a request anyone can make
  /** The proofs `ids` a proposal or a table names and this seat lacks, asked of `from`; null: of every signer, its list read once a block. Seen this way after the close they are valid, but not held in time. */
  async function learn(door, ids, from) {
    for (const url of from ?? othersOf(door.ctx).map(urlOf)) {
      const lacks = ids.filter((id) => !hasProof(door.rid, id)), signal = AbortSignal.timeout(LEARN_MS);
      if (!lacks.length) return;
      const had = from ? null : listed.get(url);
      const theirs = had && had.tip === door.close.tip ? had.ids : ((await listAt(url, door.rid, signal)) || { ids: new Map() }).ids;
      const all = await fetchFrom(url, door, lacks.filter((id) => theirs.has(id)), { signal });
      if (!from) listed.set(url, { tip: door.close.tip, ids: all ? theirs : new Map() });
    }
  }

  const unreadable = new Map();                   // a hold's start -> { blocks, tip: the last one counted, why } while this seat's node does not hand out the blocks that would show what spent it
  function sayUnread(h, tip, e) {
    const u = unreadable.get(h.start) || { blocks: 0, tip: null, why: null };
    unreadable.set(h.start, u);
    if (u.tip === tip) return;                    // the round's other escrow counted this block
    u.tip = tip;
    if (++u.blocks !== UNREAD_BLOCKS_SAID) return;
    u.why = `This seat cannot see what spent the slashed bond's output ${h.start}:0, so it signs no closing of that round. Its Bitcoin node does not hand out the blocks from ${(h.unspent_height ?? h.height) + 1} on (${e.message}). `
      + 'Connect this seat to a Bitcoin Core that still has them: a full node with prune=0, not a pruned one and not the installer\'s Electrum connection. It then goes on by itself.';
    log(`[slash-escrow] ${u.why}`);
  }
  const readAt = new Map();                       // an open escrow's start -> the tip its round's holds were last read at
  const startless = new Map();                    // an escrow's start -> why a start of its round's time may be missing here, as its turn was last asked (slash-starts.js)
  /** What a person has to do before a closing of that start's round can go on, and a start of its time this seat may lack, while the round has an escrow open here: for GET /slash-release. */
  function waitsOf(start) {
    const { round_id: rid } = holdRow(start) || {};
    if (!rid || ![...readAt.keys()].some((s) => holdRow(s)?.round_id === rid)) return [];
    return [...[...unreadable].filter(([s, u]) => { const h = u.why && holdRow(s); return h && (!h.round_id || h.round_id === rid); }).map(([, u]) => u.why),
      ...[...startless].filter(([s, why]) => why && holdRow(s)?.round_id === rid).map(([, why]) => `This seat signs no closing of that round: ${why}.`)];
  }
  /** That start's escrow is spent to its end: nothing of it waits any more. */
  const ended = (start) => { readAt.delete(start); startless.delete(start); };
  /** Every pass over an escrow that holds a part: hand in until the close, take what the others held in the 6 blocks after it, and read how the round's holds were left. */
  async function tend(ctx, fresh) {
    const tip = await tipHeight();
    if (readAt.get(ctx.start) !== tip) for (const h of [...bondsOf(toHex(ctx.roundId)).filter((x) => !x.ended), ...roundless(ctx.contract, tip)]) await readSpender(h, tip).then(() => unreadable.delete(h.start), (e) => sayUnread(h, tip, e));
    readAt.set(ctx.start, tip);
    const door = await doorOf(toHex(ctx.roundId));
    if (!door) return;
    if (fresh && signersOf(ctx).includes(me)) await gatherBytes(ctx);
    if (door.close.height === null) { if (fresh) handIn(door); } else if (!built(door) && signersOf(ctx).includes(me)) pullProofs(door);
  }

  // ---- ONE PAYER AT A TIME ----
  const unspent = async (h) => { const o = await txOut(h.start, 0); return !!o && o.confirmations > 0; };
  const holdRow = (start) => db.prepare('SELECT * FROM slash_holds WHERE start = ?').get(start);
  /** WHAT SPENT A HOLD THAT NO TABLE HERE SPENT, 6 deep: looked for a few blocks at a time, kept, and read again until it is 100 deep. A reorg that took it back drops it. */
  const spentReadAt = new Map();                  // start -> the tip it was last read at without a fault
  async function readSpender({ start }, tip) {
    if (spentReadAt.get(start) === tip) return;
    await lookForSpender(start, tip);
    spentReadAt.set(start, tip);
  }
  async function lookForSpender(start, tip) {
    const h = holdRow(start), keep = (txid, height, table, clear) => db.prepare('UPDATE slash_holds SET spent_txid = ?, spent_height = ?, spent_table = ?, unspent_height = ? WHERE start = ?').run(txid, height, table, clear, start);
    if (await unspent(h)) { if (h.spent_txid || !(h.unspent_height >= tip - 2 * DEEP_BLOCKS)) keep(null, null, null, Math.max(h.height, tip - DEEP_BLOCKS)); return; }
    if (h.spent_txid && tip - h.spent_height >= 100) return;
    if (!h.spent_txid && await confirmedOf(start)) return;
    if (typeof spenderOf !== 'function') throw new Error('it is not asked for whole blocks');
    if (h.spent_txid) {
      const still = await spenderOf(start, 0, h.spent_height, h.spent_height);
      if (still && still.txid === h.spent_txid) return;
      keep(null, null, null, Math.max(h.height, h.spent_height - 2 * DEEP_BLOCKS));
      return;
    }
    const from = (h.unspent_height ?? h.height) + 1, to = Math.min(from + SPENDER_BLOCKS - 1, tip - DEEP_BLOCKS + 1);
    if (from > to) return;
    const by = await spenderOf(start, 0, from, to);
    if (!by) { keep(null, null, null, to); return; }
    const raw = await rawTx(by.txid, by.height);
    if (!raw) throw new Error(`the transaction ${by.txid} is not handed out`);
    keep(by.txid, by.height, namesTable(parseTransaction(raw), start) ? 1 : 0, h.unspent_height);
  }
  /** A spend by the owner's leaf waits for the return height, which no other leaf does; any other spend of a hold names its table. */
  function namesTable(tx, start) {
    const { sequence } = tx.inputs.find((i) => toHex(Uint8Array.from(i.previousTxid).reverse()) === start && i.previousVout === 0);
    if (!(sequence & 0x80400000) && (sequence & 0xffff) >= clocks.returnBlocks) return false;
    const said = arbitrationCommitmentIn(tx.outputs);
    return !!said && said.hint.length === 32;
  }
  /** How a hold was left: { unspent } | { table: confirmedOf's, height } | { unread: a table this seat lacks, height } | { back: with its owner, or nobody named as paid, height } | null: not read yet. */
  async function holdLeft({ start }) {
    if (await unspent({ start })) return { unspent: true };
    const { spent_height: height, spent_table: names } = holdRow(start);
    if (names === 0) return { back: true, height };
    const table = await confirmedOf(start);
    return table ? { table, height: table.height } : names ? { unread: true, height } : null;
  }
  const pastReturn = (h, tip) => tip >= h.height + clocks.returnBlocks + DEEP_BLOCKS;
  const roundless = (contract, until) => db.prepare('SELECT * FROM slash_holds WHERE round_id IS NULL AND over IS NULL AND height BETWEEN ? AND ?').all(Number(contract.censusHeight), until);
  const proofAsked = new Map();                   // start -> the tip at which nobody had its fraud proof
  /** The round a hold's fraud proof names, hex; null for one of no round; undefined while no seat asked has the proof. The doors of `first` are asked before every other seat's. */
  async function provenRound(h, tip, first) {
    if (!h.proof_id || proofAsked.get(h.start) === tip) return undefined;
    const bytes = await fetchProof(fromHex(h.proof_id), first), read = bytes && toHex(fraudProofHash(bytes)) === h.proof_id ? judge.read(bytes) : null;
    if (read && read.ok) return read.roundId ? toHex(read.roundId) : null;
    proofAsked.set(h.start, tip);
    return undefined;
  }
  /**
   * The holds up to `until` whose round this seat does not know, each with how it was `left` (holdLeft): it could be a round of `contract`'s time. The table that spent one names its round,
   * and every seat keeps that for good, where the fraud proof of an older slash is gone; else the proof does. One whose round is read is given it here, or has none; one that is back paid nobody.
   */
  async function unreadHolds(contract, until, first = null) {
    const out = [], tip = await tipHeight(), none = toHex(roundlessRoundId());
    for (const h of roundless(contract, until)) {
      const left = await holdLeft(h);
      if (left && left.back) continue;
      const rid = left && left.table ? toHex(left.table.table.roundId) : await provenRound(h, tip, first);
      if (rid === undefined) out.push({ ...h, left });
      else if (rid && rid !== none) db.prepare('UPDATE slash_holds SET round_id = ? WHERE start = ?').run(rid, h.start);
    }
    return out;
  }
  const verdicts = new Map();                     // start and its height -> what its proof held, once this seat judged it true there
  async function heldOf(ctx) {
    const name = `${ctx.start}:${ctx.h.height}`;
    if (!verdicts.has(name)) {
      const bytes = await fetchProof(ctx.proofId);
      const v = bytes ? await judge(bytes, { startHeight: ctx.h.height }) : null;
      if (v && v.verdict === true) verdicts.set(name, v.held);
    }
    return verdicts.get(name) || null;
  }

  const deepAt = (height, tip) => Number.isInteger(height) && tip - height + 1 >= DEEP_BLOCKS;
  /** The closing among an escrow's spends on the chain, `rows` of `conf`'s table: its fields, its outputs id, and what it `paid`. Null while there is none. */
  function closingRead(conf, rows) {
    const at = rows.find((r) => closingIn(new Uint8Array(r.outputs)));
    if (!at) return null;
    const said = decodeSlashEscrowOutputs(new Uint8Array(at.outputs));
    return { ...said.closing, height: at.height, id: slashEscrowOutputsId(said), table: conf.table, paid: closingPaid({ table: conf.table, spends: spendsOf(rows) }) };
  }
  /**
   * WHAT THE ROUND'S CLOSINGS READ, from its `tables` and `closings` on the chain, `own` the table of the escrow that closes: `first` the round's first closing or null, and `base` { counted,
   * proofs, settled } that every reading starts from. AFTER A HOLD-ALL THE ROUND'S FIRST TABLE SAYS WHAT COUNTED, as the signers of the first closing read it: 6 deep before that closing.
   */
  function readingOf({ tables, closings, own }) {
    const earliest = (list) => list.reduce((a, x) => (!a || x.height < a.height ? x : a), null);
    const first = earliest(closings), table = first ? first.table : own;
    const counting = table.holdAll ? (earliest(tables.filter((t) => ofHeldVersion(t.table) && !t.table.holdAll && (!first || t.height <= first.height - DEEP_BLOCKS))) || {}).table : table;
    return { first, base: { counted: counting ? counting.counted : [], proofs: (counting ? counting.proofs : []).map(toHex), settled: table.settled } };
  }
  /** The entries the round's first closing fixed, each with its run: those its base counted, and in place of them those it read by a proof. */
  const fixedEntries = ({ first, base }) => entriesOf([...new Map([...base.counted, ...first.proven].map((e) => [toHex(e.entryId), e])).values()], []);
  /** The same from what this seat has kept of the round's tables and closings, 6 deep, with those closings: for the bytes of its entries, before a later escrow's turn. Null before a first closing. */
  async function fixedOf(rid) {
    const tip = await tipHeight(), tables = [], closings = [];
    for (const h of bondsOf(rid)) {
      const conf = await confirmedOf(h.start);
      if (!conf || !deepAt(conf.height, tip)) continue;
      tables.push(conf);
      const said = holdsRest(conf.table) ? closingRead(conf, chainRows(conf.tableId)) : null;
      if (said && deepAt(said.height, tip)) closings.push(said);
    }
    return closings.length ? { closings, reads: fixedEntries(readingOf({ tables, closings, own: null })) } : null;
  }

  /**
   * IS IT THIS ESCROW'S TURN TO CLOSE, AND WHAT DOES THE ROUND'S CHAIN SAY? Answers { ok, door, close, held, first and base (readingOf), closings (chain order, closingRead's), pays (every
   * table and closing of the round: [{ height, entries: what it paid }]) } or { ok: false, why }: every wait of the design's "One payer at a time".
   *
   * THE ROUND'S BONDS HAVE ONE ORDER, whatever each was slashed for: by the height of their starts, then node key, then proof id. Two bonds of one height by two rules would each wait for the
   * other, or for neither.
   */
  async function mayClose(ctx) {
    const wait = (why) => ({ ok: false, wait: true, why });
    const close = await closeOf(ctx.h.height), { tip } = close;
    if (!built({ close })) return wait(close.height === null ? 'that escrow has not come to its close' : `the closing of that escrow is built from block ${close.height + DEEP_BLOCKS}`);
    const held = await heldOf(ctx);
    if (!held) return wait('this seat cannot judge the slash of that escrow yet');
    const stands = (h) => h.height <= close.height && !pastReturn(h, tip);
    const unlisted = (await startedAtTip()).find((e) => e.hold.height >= Number(ctx.contract.censusHeight) && stands({ height: e.hold.height })
      && !db.prepare('SELECT 1 FROM slash_holds WHERE start = ?').get(toHex(fromHex(e.hold.txid).reverse())));
    if (unlisted) return wait('a started bond this seat has not read may be of that round');
    const lacks = await lacksStart(Number(ctx.contract.censusHeight), close.height);
    startless.set(ctx.start, lacks);
    if (lacks) return wait(lacks);
    // SPENT, AND NEITHER ITS TABLE NOR ITS PROOF READ: waited for without end, as for a hold known to be of this round. What it paid is not known
    for (const h of await unreadHolds(ctx.contract, close.height, async () => othersOf(ctx).map(urlOf))) {
      if (!h.left || !h.left.unspent || stands(h)) return wait(`the hold ${h.start.slice(0, 16)} may be of that round: this seat cannot read its proof${h.left && h.left.unread ? ', nor the table that spent it' : ''}`);
    }
    const turnName = (h) => [h.node, h.proof_id, h.start].join(':');
    const bonds = bondsOf(toHex(ctx.roundId)).sort((a, b) => a.height - b.height || (turnName(a) < turnName(b) ? -1 : 1));
    const mine = bonds.findIndex((h) => h.start === ctx.start), tables = [], closings = [];
    for (const [i, h] of bonds.entries()) {
      const left = h.ended ? { table: await confirmedOf(h.start) } : await holdLeft(h), conf = left && left.table;
      if (left && left.unspent) { if (stands(h)) return wait(`the hold ${h.start.slice(0, 16)} of that round may still be paid out`); continue; }
      if (!conf) { if (h.height <= close.height && !(left && left.back)) return wait(left ? `the table that spent the hold ${h.start.slice(0, 16)} of that round is not read here` : `what spent the hold ${h.start.slice(0, 16)} of that round is not known here`); continue; }
      if (!deepAt(conf.height, tip)) return wait(`the table of the hold ${h.start.slice(0, 16)} is not ${DEEP_BLOCKS} blocks deep`);
      tables.push(conf);
      if (!holdsRest(conf.table) || !conf.table.outputs.some((o) => o.pays === 'escrow')) continue;
      const other = h.ended ? null : await contextOf(h.start);
      if (!other && !h.ended) return wait(`the escrow of the hold ${h.start.slice(0, 16)} cannot be read here`);
      const w = other ? await walk(other) : { done: true, rows: chainRows(conf.tableId) };
      const said = closingRead(conf, w.rows);
      if (said) {
        if (!deepAt(said.height, tip)) return wait(`the closing of the hold ${h.start.slice(0, 16)} is not ${DEEP_BLOCKS} blocks deep`);
        closings.push(said);
      } else if (i !== mine && w.wait) return wait(w.wait);
      else if (i < mine && !w.done && !cannotClose(other, w)) return wait(`the escrow of the earlier hold ${h.start.slice(0, 16)} is open`);
    }
    const door = await doorOf(toHex(ctx.roundId));
    if (!door) return wait('this seat cannot read the committee of that round');
    const pays = [...tables.map((t) => ({ height: t.height, entries: t.table.entries })), ...closings.map((c) => ({ height: c.height, entries: c.paid }))];
    return { ok: true, door, close, held, ...readingOf({ tables, closings, own: ctx.table }), closings: closings.sort((a, b) => a.height - b.height), pays };
  }

  // ---- THE CLOSING ----
  /** The proofs of every closing of this escrow this seat has signed: a later one that lacks one of them gets no signature. */
  const signedProofs = (ctx) => db.prepare('SELECT outputs FROM slash_escrow_props WHERE table_id = ? AND (signature IS NOT NULL OR given = 1)').all(ctx.tableId)
    .flatMap((r) => (closingIn(new Uint8Array(r.outputs)) || { proofs: [] }).proofs.map(toHex));
  /** The entries a closing reads: the counted ones, and those the proofs name. A run by FINALs, in the table's reading or in a proof, beats any other; of two such runs the lower hash stands. */
  function entriesOf(counted, proofs) {
    const out = new Map(counted.map((e) => [toHex(e.entryId), { runId: e.read === 'none' ? null : toHex(e.runId), finalProven: e.read === 'finals', read: e.read }]));
    for (const p of proofs) {
      const k = toHex(p.entryId), run = p.runId && toHex(p.runId), had = out.get(k);
      if (run ? !had || !had.finalProven || run < had.runId : !had) out.set(k, { runId: run, finalProven: !!run, read: run ? 'finals' : 'none' });
    }
    return [...out].map(([entryId, x]) => ({ entryId, ...x })).sort((a, b) => (a.entryId < b.entryId ? -1 : 1));
  }
  const readLosses = new Map();                   // one reading of the losses per set of entries: a proposal at another load height asks for the same
  /** `held`'s losses over `entries`, shown by the round's seats or in `shown`. What was read of each entry is kept: a later bond's closing for another offence reads it again. */
  async function lossOver(ctx, held, entries, shown, settled, atDoor = false) {
    if (!canOwe(held)) return { ok: true, losses: new Map(), entryIds: new Map() };     // that offence costs no player anything, whatever the entries are
    const key = `${ctx.start}:${settled}:${entries.map((e) => `${e.entryId}${e.runId}${e.finalProven}`).join()}`;
    if (readLosses.has(key)) return readLosses.get(key);
    const got = await lossesOn({ contract: ctx.contract, rid: ctx.roundId, held, entries, shown, settled, atDoor });
    for (const b of got.bytes ?? []) entryBytes.keep(toHex(ctx.roundId), b);
    if (got.ok || got.unreadable) { if (readLosses.size >= 16) readLosses.clear(); readLosses.set(key, got); }
    return got;
  }
  /** What the players are owed at a closing, as it names them: `owed` (Map player hex -> { entryId, msat }) less what `pays` paid each. */
  function entriesOwed(owed, pays) {
    const paid = new Map();
    for (const e of pays.flatMap((p) => p.entries)) { const k = toHex(e.playerPubkey); paid.set(k, (paid.get(k) || 0n) + e.lossMsat); }
    return [...owed].map(([k, { entryId, msat }]) => ({ entryId, playerPubkey: fromHex(k), lossMsat: msat - (paid.get(k) || 0n) })).filter((e) => e.lossMsat > 0n).sort((a, b) => compareBytes(a.entryId, b.entryId));
  }
  const owedBy = (loss) => new Map([...loss.losses].map(([k, msat]) => [k, { entryId: loss.entryIds.get(k), msat }]));

  // ---- THE BYTES OF THE ENTRIES THE FIRST CLOSING FIXED (ruling B, #6134 comment 19744) ----
  const bytesHeld = (rid, { entryId, runId }) => entryBytes.of(rid, entryId).some((b) => (runId === null || (b.runId && toHex(b.runId) === runId)));
  /** An entry's contract and result from outside, `want` the entry as the first closing fixed it: kept where they are the bytes its two hashes name. Null, or why not. */
  function keepEntryBytes(rid, want, { entry, result }) {
    const [read] = readAuditRun({ entries: [{ id: want.entryId, entry: toHex(entry) }] }, fromHex(rid))?.entries ?? [];
    if (!read) return `those bytes are not the entry ${want.entryId.slice(0, 16)} of that round`;
    if (want.runId) {
      let body = null; try { body = decodePlayerResult(result); } catch { /* no result */ }
      if (!body || !bytesEqual(encodePlayerResult(body), result) || toHex(runOf(body)) !== want.runId || !bytesEqual(body.playerPubkey, decodeEntryContract(fromHex(read.entry)).playerPubkey))
        return `that result is not the run ${want.runId.slice(0, 16)}, which the round's first closing names for the entry ${want.entryId.slice(0, 16)}`;
    }
    entryBytes.keep(rid, { entryId: fromHex(want.entryId), runId: want.runId && fromHex(want.runId), entry, result: want.runId ? result : null });
    return null;
  }
  /** POST /slash-entry-proofs?round= with { entry, result }: anybody's, once the round's first closing is 6 deep. Before it a proof does more. */
  async function takeEntryBytes(rid, { entry, result }) {
    let id; try { id = toHex(entryIdOf(decodeEntryContract(entry))); } catch (e) { return { ok: false, status: 400, why: `that is no entry contract: ${e.message}` }; }
    const fixed = await fixedOf(rid).catch(() => null);
    if (!fixed) return { ok: false, status: 503, why: 'this seat reads no first closing of that round: until its close, hand in a proof of the entry' };
    const want = fixed.reads.find((e) => e.entryId === id), known = want && bytesHeld(rid, want);
    const why = want ? known ? null : keepEntryBytes(rid, want, { entry, result }) : `the round's first closing names no entry ${id.slice(0, 16)}`;
    return why ? { ok: false, status: 409, why } : { ok: true, kept: !known };
  }
  const entryOfProof = new Map();                 // a proof's id -> its entry's: the id is the hash of the bytes, so this never changes
  /** The proofs kept of a round's entry `id`. Anybody may ask, and a round has up to a thousand of up to nine signatures: each is decoded once to learn its entry, then only those asked for. */
  const proofsOfEntry = (rid, id) => rowsOf(rid).flatMap((r) => {
    if (entryOfProof.has(r.id) && entryOfProof.get(r.id) !== id) return [];
    const p = decodeSlashEntryProof(bytesOf(rid, r.id)), of = toHex(p.entryId);
    if (entryOfProof.size >= ENTRIES_REMEMBERED) entryOfProof.clear();
    entryOfProof.set(r.id, of);
    return of === id ? [p] : [];
  });
  /** GET /slash-entry-proofs?round=&entry=: that entry's contract and results, as this seat keeps them. */
  const entryBytesOf = (rid, id) => ({ round: rid, entry: id, bytes: [...entryBytes.of(rid, id), ...proofsOfEntry(rid, id)]
    .map((b) => ({ run: b.runId ? toHex(b.runId) : null, contract: toHex(b.entry), result: b.runId ? toHex(b.result) : null })) });
  const bytesAsked = new Map();                   // `${escrow's start}:${signer}` -> the tip it was last asked at
  /** `wants` asked of every other signer's door, each once a block, a few doors at a time. Whether anything was learnt. */
  async function learnBytes(ctx, wants) {
    const rid = toHex(ctx.roundId), tip = await tipHeight(), doors = othersOf(ctx).filter((k) => bytesAsked.get(`${ctx.start}:${k}`) !== tip);
    let learnt = false;
    const next = async () => {
      for (let k = doors.shift(); k; k = doors.shift()) {
        bytesAsked.set(`${ctx.start}:${k}`, tip);
        const signal = AbortSignal.timeout(LEARN_MS);
        for (const want of wants.filter((w) => !bytesHeld(rid, w))) {
          try {
            const { bytes } = await getJson(`${doorAt(urlOf(k), rid)}&entry=${want.entryId}`, signal);
            const b = bytes.find((x) => want.runId === null || x.run === want.runId);
            if (b && keepEntryBytes(rid, want, { entry: fromHex(String(b.contract)), result: want.runId && fromHex(String(b.result)) }) === null) learnt = true;
          } catch { break; }                      // it says nothing that reads: the next door
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PROOFS_AT_ONCE, doors.length) }, next));
    return learnt;
  }
  const lacked = new Map();                       // a later escrow's start -> { tip, kept: how many entries' bytes were kept here, got }: what was missing is asked for once a block, or when some came in
  /** The losses of `held` over the fixed entries, from the round's seats, from what this seat keeps, and what it lacks from the other signers. */
  async function lossOverFixed(ctx, held, entries, settled, atDoor = false) {
    const rid = toHex(ctx.roundId), tip = await tipHeight(), had = lacked.get(ctx.start);
    if (had && had.tip === tip && had.kept === entryBytes.of(rid).length) return had.got;
    const read = () => lossOver(ctx, held, entries, [...entryBytes.of(rid), ...rowsOf(rid).map((r) => decodeSlashEntryProof(bytesOf(rid, r.id)))], settled, atDoor);
    let got = await read();
    if (got.missing && await learnBytes(ctx, entries.filter((e) => got.missing.includes(e.entryId)))) got = await read();
    if (got.missing) lacked.set(ctx.start, { tip, kept: entryBytes.of(rid).length, got }); else lacked.delete(ctx.start);
    return got;
  }
  /** During a later escrow's own 30 days its signers look for the bytes its closing will read: at the close a seat that had them may be gone. Beside the pass, so asked as at the door. */
  async function gatherBytes(ctx) {
    const fixed = await fixedOf(toHex(ctx.roundId)), held = fixed && await heldOf(ctx);
    if (held && canOwe(held) && !closedFor(fixed.closings, offenceOf(held))) inLane(toHex(ctx.roundId), `${ctx.start}:bytes`, () => lossOverFixed(ctx, held, fixed.reads, true, true));
  }
  /** Whether this seat holds bytes a closing names as missing: then it signs that closing no more, and builds it with them. */
  async function holdsMissing(ctx, closing) {
    if (!closing.missing.length) return false;
    const rid = toHex(ctx.roundId), fixed = await fixedOf(rid), missing = closing.missing.map(toHex);
    return !!fixed && fixed.reads.some((e) => missing.includes(e.entryId) && bytesHeld(rid, e));
  }

  /** The round's earliest closing for that offence that read its losses: one that named an entry as missing read none. */
  const closedFor = (closings, offence) => closings.find((c) => bytesEqual(c.offence, offence) && !c.missing.length) || null;
  const lacking = new Map();                      // a later escrow's start -> the tip from which this seat has lacked an entry's bytes without a break
  const saidMissing = new Map();                  // its start -> the entries it was last said to lack
  /** A CLOSING AFTER THE ROUND'S FIRST. It names no proof: the first one fixed the entries. */
  async function laterClosing(ctx, turn, atDoor = false) {
    const { first, closings, pays, base, held, close: { tip } } = turn, offence = offenceOf(held), said = closedFor(closings, offence);
    const closing = { first: first.id, offence, proofs: [], proven: [], missing: [], entries: [] };
    // THE SAME OFFENCE: what its earlier closing named was owed at that height, with all taken off that was then 6 deep; what the chain shows since goes off now, that closing's own part too
    if (said) return { ok: true, closing: { ...closing, entries: entriesOwed(new Map(said.entries.map((e) => [toHex(e.playerPubkey), { entryId: e.entryId, msat: e.lossMsat }])), pays.filter((p) => p.height > said.height - DEEP_BLOCKS)) } };
    const loss = await lossOverFixed(ctx, held, fixedEntries({ first, base }), base.settled, atDoor);
    if (!loss.missing) lacking.delete(ctx.start);
    else {
      if (!lacking.has(ctx.start)) lacking.set(ctx.start, tip);
      // ONE UNANSWERED QUESTION IS NOT "MISSING": it signs that only after it has asked in vain at 6 blocks
      if (tip - lacking.get(ctx.start) < DEEP_BLOCKS) return { ok: false, wait: true, why: `the losses cannot be read yet: ${loss.why}` };
      if (saidMissing.get(ctx.start) !== loss.missing.join()) log(`[slash-escrow] the closing of ${ctx.start.slice(0, 16)} pays no player: ${loss.why}. Until it is on the chain, whoever has an entry's contract and result can hand them in (POST /slash-entry-proofs)`);
      saidMissing.set(ctx.start, loss.missing.join());
      return { ok: true, closing: { ...closing, missing: loss.missing.map(fromHex) } };
    }
    if (!loss.ok && !loss.unreadable) return { ok: false, wait: true, why: `the losses cannot be read yet: ${loss.why}` };
    if (!loss.ok) log(`[slash-escrow] the closing of ${ctx.start.slice(0, 16)} pays no player: ${loss.why}`);
    return { ok: true, closing: { ...closing, entries: loss.ok ? entriesOwed(owedBy(loss), pays) : [] } };
  }
  /**
   * THE CLOSING OF THIS ESCROW over `proofIds` (hex, ascending, as a proposal names them, beside those its table names; null: every valid one this seat holds), asked of `from` where this
   * seat lacks one (learn). `turn` mayClose's answer; `atDoor`: asked by another seat, so a long reading of the losses is told to ask again where this seat's own pass waits in line. Answers { ok, closing (slashEscrowSpend's), lockTime } or { ok: false, why }.
   */
  async function closingOf(ctx, turn, proofIds = null, from = [], atDoor = false) {
    const { door, base } = turn, no = (why) => ({ ok: false, why }), lockTime = turn.close.sec - 1;
    if (turn.first) return { lockTime, ...await laterClosing(ctx, turn, atDoor) };
    if (proofIds && !proofIdsIn(proofIds)) return no(`a closing names at most ${PROOF_IDS_READ} proofs, in order`);
    if (proofIds) await learn(door, proofIds, from);
    const beside = (ids) => [...new Set(ids)].filter((id) => !base.proofs.includes(id));
    const names = proofIds ?? beside(rowsOf(door.rid).map((r) => r.id)).sort();
    if (names.some((id) => base.proofs.includes(id))) return no('that closing names a proof its table names');
    const must = beside([...rowsOf(door.rid).filter((r) => inTime(r, door.close)).map((r) => r.id), ...signedProofs(ctx)]);
    const lacks = must.find((id) => !names.includes(id));
    if (lacks) return no(`that closing lacks the proof ${lacks.slice(0, 16)}, which this seat held in time or has signed for`);
    const unread = names.find((id) => !hasProof(door.rid, id));
    if (unread) return no(`the proof ${unread.slice(0, 16)} cannot be read here`);
    const reads = [...base.proofs, ...names];
    await learn(door, reads, othersOf(ctx).map(urlOf));
    const missing = reads.find((id) => !hasProof(door.rid, id));
    if (missing) return { ...no(`the proof ${missing.slice(0, 16)} cannot be read here`), wait: true };
    const shown = reads.map((id) => decodeSlashEntryProof(bytesOf(door.rid, id))), entries = entriesOf(base.counted, shown);
    const loss = await lossOver(ctx, turn.held, entries, shown, base.settled, atDoor);
    if (!loss.ok && !loss.unreadable) return { ...no(`the losses cannot be read yet: ${loss.why}`), wait: true };
    if (!loss.ok) log(`[slash-escrow] the closing of ${ctx.start.slice(0, 16)} pays no player: ${loss.why}`);
    const byProof = new Set(shown.map((p) => toHex(p.entryId)));
    const proven = entries.filter((e) => byProof.has(e.entryId)).map((e) => ({ entryId: fromHex(e.entryId), runId: e.runId ? fromHex(e.runId) : new Uint8Array(32), read: e.read }));
    return { ok: true, lockTime, closing: { first: null, offence: offenceOf(turn.held), proofs: names.map((id) => fromHex(id)), proven, missing: [], entries: loss.ok ? entriesOwed(owedBy(loss), turn.pays) : [] } };
  }

  return { closeOf, secAt, readSpender, holdLeft, takeEntryProof, proofsOf, takeEntryBytes, entryBytesOf, holdsMissing, tend, ended, waitsOf, unreadHolds, mayClose, closingOf };
}
