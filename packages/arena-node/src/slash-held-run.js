// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HELD PART OF A SLASH'S ESCROW, AND ITS CLOSING (kanban #6134; the design and its model: spec/tla/slash-close). A version 2 table keeps in its escrow what nobody could settle by
// a proof at the cap. For 30 days seats and players hand in proofs that an entry stood in the round (slash-entry-proof.js); then the escrow closes once, over everything proven.
//
//   THE CLOSE is the first block whose median time is at or past the median time of the start's block + 30 days. From the close of the round's first bond with an escrow on, no door
//   takes a proof of that round. In the 6 blocks after it the signers hand each other what they held at the close; what a signer then holds that way was held in time.
//   THE CLOSING is built from the close + 6. Its lock time is one second before the close, so no block before the close can take it.
//   THE ROUND'S FIRST CLOSING fixes what every later one reads. A closing pays each player its loss over those entries less what the round's tables and closings on the chain name.
//
// What the round has paid is read from the chain, 6 blocks deep, never from signatures seen. What this seat cannot read is a wait, never a closing that pays nobody: that is only for
// a complete set of entries whose loss the rule itself cannot say.
import { FORFEIT_OF_LOST_ENTRY, OFF_TABLE_CLAIM, SLASH_TABLE_HELD_VERSION, decodeSlashEscrowOutputs, fraudProofHash, slashDistribution, slashEscrowOutputsId } from '../../arena-protocol/src/slash.js';
import { ENTRY_PROOF_MAX_FINALS, PROVEN_BY_FINALS, PROVEN_BY_LOCK_SET, decodeSlashEntryProof, encodeSlashEntryProof, entryProofStands } from '../../arena-protocol/src/slash-entry-proof.js';
import { decodeFinalSig, splitSignedFinalSig } from '../../arena-protocol/src/final-sig.js';
import { decodePlayerResult, encodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { decodeRerunResult, runOf, splitSignedRerun } from '../../arena-protocol/src/rerun.js';
import { entryFederation } from '../../arena-protocol/src/contracts.js';
import { compareBytes } from '../../arena-protocol/src/bytes.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { readAuditRun } from './arbiter.js';
import { schnorr } from './schnorr.js';

const verifySig = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const DAY_SEC = 86400;
export const SLASH_CLOSE_SEC = 30 * DAY_SEC;
/** A hold spent by nothing this seat can read stops blocking the round's closings this long after the seat first saw it gone. */
const GONE_SEC = 31 * DAY_SEC;
/** Starts, spends and the close are read this many blocks deep. */
export const DEEP_BLOCKS = 6;
export const NAMED_OFFENCES = [OFF_TABLE_CLAIM, FORFEIT_OF_LOST_ENTRY];
/** The closings one member's door can make this seat build in one pass: each reads the round's losses for a set of proofs. */
export const CLOSINGS_PER_MEMBER = 2;
/** The proof ids a request names, as a closing's bytes hold them: hex, ascending, each once. Null for anything else. */
export const proofIdsIn = (list) => (Array.isArray(list) && list.every((x, i) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x) && (!i || list[i - 1] < x)) ? list : null);
export const holdsRest = (table) => table.version === SLASH_TABLE_HELD_VERSION;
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
 * Answers { ok, entries } or { ok: false, why } where a contract or a run's result is shown by neither: this seat lacks it, which is no reading of the round.
 */
export function entriesAsRead({ entries, rows, shown, contract, rid }) {
  const byId = new Map(rows.map((r) => [r.id, r])), out = [];
  for (const { entryId, runId, finalProven } of entries) {
    const proofs = shown.filter((p) => toHex(p.entryId) === entryId), row = byId.get(entryId);
    const [read] = readAuditRun({ entries: [{ id: entryId, entry: proofs.length ? toHex(proofs[0].entry) : row && row.entry }] }, rid)?.entries ?? [];
    if (!read) return { ok: false, why: `the entry ${entryId.slice(0, 16)} is not shown here` };
    const runs = new Map([...(row ? runsIn(row) : []), ...proofs.filter((p) => p.runId).map((p) => [toHex(p.runId), p.result])]);
    const body = runId && runs.has(runId) ? decodePlayerResult(runs.get(runId)) : null;
    if (runId && !(body && toHex(body.playerPubkey) === toHex(read.contract.playerPubkey))) return { ok: false, why: `the result of the run ${runId.slice(0, 16)} is not shown here` };
    const fed = entryFederation(contract, read.contract);
    out.push({ ...read.owed, entryId, federation: fed.ok ? toHex(fed.federationId) : null, runId, finalProven, unsure: null, ...(body ? { outcome: body.outcome, score: body.score } : {}) });
  }
  return { ok: true, entries: out };
}

/**
 * Made by slash-escrow-run.js with its own reads: `contextOf(start)` a confirmed escrow, `walk(ctx)` its spends on the chain, `signersOf(ctx)`, `cannotClose(ctx, w)` whether what is
 * left cannot pay a closing's fee. From the seat: `chainTimeAt(height)` a block's median time in ms; `roundRules(contract, rid)` -> { committee, headToHead }; `ownProofs(contract, rid)`
 * the entry proofs this seat's own round store makes; `lossesOn({ contract, rid, held, entries: [{ entryId, runId (hex or null), finalProven }], shown (decoded proofs), settled })` ->
 * { ok, losses, entryIds } as lossesFor, { ok: false, unreadable: true } where the rule cannot say the loss of that whole set, { ok: false } where this seat lacks a record.
 */
export function createSlashHeld({ me, clocks, db, tipHeight, chainTimeAt, entriesAtTip, txOut, fetchProof, judge, confirmedOf, contextOf, walk, signersOf, cannotClose, urlOf, fetchFn, getJson,
  lossesOn, roundRules, ownProofs, log }) {
  db.exec(`CREATE TABLE IF NOT EXISTS slash_entry_proofs (round TEXT NOT NULL, id TEXT NOT NULL, bytes BLOB NOT NULL, seen_height INTEGER NOT NULL, handed INTEGER NOT NULL, PRIMARY KEY (round, id));
    CREATE TABLE IF NOT EXISTS slash_holds_gone (start TEXT PRIMARY KEY, seen_sec INTEGER NOT NULL)`);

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
  const bondsOf = (rid) => db.prepare('SELECT * FROM slash_holds WHERE round_id = ? ORDER BY height, proof_id').all(rid);
  /** The round's door: its first bond whose escrow holds a part, that bond's close, and who may prove an entry. Null where this seat reads none, or no committee of the round. */
  async function doorOf(rid) {
    for (const h of bondsOf(rid)) {
      const ctx = await contextOf(h.start);
      if (!ctx || !holdsRest(ctx.table)) continue;
      const rules = roundRules(ctx.contract, ctx.roundId);
      return rules.committee.length ? { rid, ctx, rules, close: await closeOf(h.height) } : null;
    }
    return null;
  }
  const built = ({ close }) => close.height !== null && close.tip >= close.height + DEEP_BLOCKS;
  const rowsOf = (rid) => db.prepare('SELECT * FROM slash_entry_proofs WHERE round = ? ORDER BY id').all(rid);
  const inTime = (row, close) => !!row.handed || close.height === null || row.seen_height < close.height;
  const hasProof = (rid, id) => !!db.prepare('SELECT 1 FROM slash_entry_proofs WHERE round = ? AND id = ?').get(rid, id);
  /** A proof's bytes from outside, read once and checked; kept where it stands. `handed`: a signer says it held it at the close. Answers { ok, id, kept } or { ok: false, why }. */
  function keepProof(door, bytes, { handed = false } = {}) {
    let p; try { p = decodeSlashEntryProof(bytes); } catch (e) { return { ok: false, why: `that is no entry proof: ${e.message}` }; }
    const id = toHex(p.id), known = hasProof(door.rid, id);
    if (!known) {
      const stands = entryProofStands(p, { roundId: door.ctx.roundId, contract: door.ctx.contract, ...door.rules, verify: verifySig });
      if (!stands.ok) return stands;
      db.prepare('INSERT OR IGNORE INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, ?, ?)').run(door.rid, id, bytes, door.close.tip, handed ? 1 : 0);
    } else if (handed) db.prepare('UPDATE slash_entry_proofs SET handed = 1 WHERE round = ? AND id = ?').run(door.rid, id);
    return { ok: true, id, kept: !known };
  }

  /** POST /slash-entry-proofs?round=: anyone's proof, until the close. A new one goes to the escrow's signers at once. */
  async function takeEntryProof(rid, bytes) {
    const door = await doorOf(rid).catch(() => null);
    if (!door) return { ok: false, status: 503, why: 'this seat reads no escrow of that round that waits for proofs' };
    if (door.close.height !== null) return { ok: false, status: 409, why: `the proofs of that round closed at block ${door.close.height}` };
    const got = keepProof(door, bytes);
    if (!got.ok) return { ...got, status: 409 };
    if (got.kept) handOn(door).catch(() => {});
    return { ok: true, kept: got.kept };
  }
  /** GET /slash-entry-proofs?round=: what this seat holds, and which of it since before the close. Until the close + 6 only that. */
  async function proofsOf(rid) {
    const door = await doorOf(rid).catch(() => null);
    if (!door) return { round: rid, closed: false, proofs: [] };
    const proofs = rowsOf(rid).map((r) => ({ id: r.id, bytes: toHex(new Uint8Array(r.bytes)), inTime: inTime(r, door.close) }));
    return { round: rid, closed: door.close.height !== null, proofs: door.close.height === null || built(door) ? proofs : proofs.filter((p) => p.inTime) };
  }

  const delivered = new Map();                    // signer -> the proofs its door answered for
  async function handOn({ rid, ctx }) {
    await Promise.all(signersOf(ctx).filter((k) => k !== me && urlOf(k)).map(async (k) => {
      if (!delivered.has(k)) delivered.set(k, new Set());
      for (const r of rowsOf(rid)) {
        const name = `${rid}:${r.id}`;
        if (delivered.get(k).has(name)) continue;
        let status; try { status = (await fetchFn(`${urlOf(k)}/slash-entry-proofs?round=${rid}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ proof: toHex(new Uint8Array(r.bytes)) }), signal: AbortSignal.timeout(20000) })).status; } catch { return; }
        if (status >= 500) return;                // it has not read the escrow yet: again at the next check
        delivered.get(k).add(name);
      }
    }));
  }
  /** Every proof this seat's own round store makes, unasked, and what a signer has not answered for yet. */
  async function handIn(door) {
    for (const bytes of await ownProofs(door.ctx.contract, door.ctx.roundId)) keepProof(door, bytes);
    await handOn(door);
  }
  const pulled = new Set();                       // `${round}:${signer}` whose answer was given after its own close: it holds no more in time
  async function pullProofs(door) {
    await Promise.all(signersOf(door.ctx).filter((k) => k !== me && urlOf(k) && !pulled.has(`${door.rid}:${k}`)).map(async (k) => {
      let got; try { got = await getJson(`${urlOf(k)}/slash-entry-proofs?round=${door.rid}`); } catch { return; }
      for (const p of (got && got.proofs) || []) if (p.inTime === true && !takeListed(door, p, { handed: true })) return;
      if (got && got.closed === true) pulled.add(`${door.rid}:${k}`);
    }));
  }
  /** One proof of a peer's list; false when it does not stand: nothing more of that list is read. */
  function takeListed(door, p, how) { try { return keepProof(door, fromHex(String(p.bytes)), how).ok; } catch { return false; } }
  const doorsOf = (ctx) => signersOf(ctx).filter((k) => k !== me).map(urlOf).filter(Boolean);
  const listedAt = new Map();                     // signer's door -> the tip its list was last read at for a request anyone can make
  /** The proofs `ids` a proposal or a table names and this seat lacks, asked of `from`; null: of every signer, each once a block. Seen this way after the close they are valid, but not held in time. */
  async function learn(door, ids, from) {
    for (const url of from ?? doorsOf(door.ctx)) {
      const want = ids.filter((id) => !hasProof(door.rid, id));
      if (!want.length) return;
      if (!from) { if (listedAt.get(url) === door.close.tip) continue; listedAt.set(url, door.close.tip); }
      let got; try { got = await getJson(`${url}/slash-entry-proofs?round=${door.rid}`); } catch { continue; }
      for (const p of (got && got.proofs) || []) if (want.includes(p.id) && !takeListed(door, p)) break;
    }
  }

  /** Every pass over an escrow that holds a part: hand in until the close, take what the others held in the 6 blocks after it, and note the round's holds that are gone. */
  async function tend(ctx, fresh) {
    const door = await doorOf(toHex(ctx.roundId));
    if (!door) return;
    if (door.close.height === null) { if (fresh) await handIn(door); } else if (!built(door)) await pullProofs(door);
    if (fresh) for (const h of [...bondsOf(door.rid), ...await unreadHolds(ctx, door.close.tip)]) if (!await unspent(h) && !await confirmedOf(h.start)) await longGone(h, door.close.tip);
  }

  // ---- ONE PAYER AT A TIME ----
  const unspent = async (h) => { const o = await txOut(h.start, 0); return !!o && o.confirmations > 0; };
  async function longGone(h, tip) {
    const sec = await secAt(tip, tip);
    db.prepare('INSERT OR IGNORE INTO slash_holds_gone (start, seen_sec) VALUES (?, ?)').run(h.start, sec);
    return sec - db.prepare('SELECT seen_sec FROM slash_holds_gone WHERE start = ?').get(h.start).seen_sec > GONE_SEC;
  }
  const pastReturn = (h, tip) => tip >= h.height + clocks.returnBlocks + DEEP_BLOCKS;
  /** The holds up to `until` whose round this seat does not know: it could be this one. One whose fraud proof reads is given its round here, or has none. */
  async function unreadHolds(ctx, until) {
    const out = [];
    for (const h of db.prepare('SELECT * FROM slash_holds WHERE round_id IS NULL AND height BETWEEN ? AND ?').all(Number(ctx.contract.censusHeight), until)) {
      const bytes = h.proof_id ? await fetchProof(fromHex(h.proof_id)) : null;
      const read = bytes && toHex(fraudProofHash(bytes)) === h.proof_id ? judge.read(bytes) : null;
      if (!read || !read.ok) out.push(h);
      else if (read.roundId) db.prepare('UPDATE slash_holds SET round_id = ? WHERE start = ?').run(toHex(read.roundId), h.start);
    }
    return out;
  }
  const verdicts = new Map();                     // start -> what its proof held, once this seat judged it true
  async function heldOf(ctx) {
    if (!verdicts.has(ctx.start)) {
      const bytes = await fetchProof(ctx.proofId);
      const v = bytes ? await judge(bytes, { startHeight: ctx.h.height }) : null;
      if (v && v.verdict === true) verdicts.set(ctx.start, v.held);
    }
    return verdicts.get(ctx.start) || null;
  }

  /**
   * IS IT THIS ESCROW'S TURN TO CLOSE, AND WHAT DOES THE ROUND'S CHAIN SAY? Answers { ok, door, close, held, first (the round's first closing and its outputs id, or null), base (the
   * entries and proofs every reading starts from, and `settled`), paid (Map player hex -> msat) } or { ok: false, why }: every wait of the design's "One payer at a time".
   */
  async function mayClose(ctx) {
    const wait = (why) => ({ ok: false, wait: true, why });
    const close = await closeOf(ctx.h.height), { tip } = close;
    if (!built({ close })) return wait(close.height === null ? 'that escrow has not come to its close' : `the closing of that escrow is built from block ${close.height + DEEP_BLOCKS}`);
    const deep = (height) => Number.isInteger(height) && tip - height + 1 >= DEEP_BLOCKS;
    const held = await heldOf(ctx);
    if (!held) return wait('this seat cannot judge the slash of that escrow yet');
    const stands = (h) => h.height <= close.height && !pastReturn(h, tip);
    const unlisted = ((await entriesAtTip()) || []).find((e) => e.hold && e.hold.height >= Number(ctx.contract.censusHeight) && stands({ height: e.hold.height })
      && !db.prepare('SELECT 1 FROM slash_holds WHERE start = ?').get(toHex([...e.hold.txid].reverse())));
    if (unlisted) return wait('a started bond this seat has not read may be of that round');
    for (const h of await unreadHolds(ctx, close.height)) {
      if (await unspent(h) ? stands(h) : !await longGone(h, tip)) return wait(`the hold ${h.start.slice(0, 16)} may be of that round: this seat cannot read its proof`);
    }
    const byTurn = NAMED_OFFENCES.includes(held.offence) ? 'node' : 'proof_id';
    const bonds = bondsOf(toHex(ctx.roundId)).sort((a, b) => a.height - b.height || (a[byTurn] < b[byTurn] ? -1 : a[byTurn] > b[byTurn] ? 1 : 0));
    const mine = bonds.findIndex((h) => h.start === ctx.start), tables = [], closings = [];
    for (const [i, h] of bonds.entries()) {
      if (await unspent(h)) { if (stands(h)) return wait(`the hold ${h.start.slice(0, 16)} of that round may still be paid out`); continue; }
      const conf = await confirmedOf(h.start);
      if (!conf) { if (h.height <= close.height && !await longGone(h, tip)) return wait(`what spent the hold ${h.start.slice(0, 16)} of that round is not known here`); continue; }
      if (!deep(conf.height)) return wait(`the table of the hold ${h.start.slice(0, 16)} is not ${DEEP_BLOCKS} blocks deep`);
      tables.push(conf);
      if (!holdsRest(conf.table) || !conf.table.outputs.some((o) => o.pays === 'escrow')) continue;
      const other = await contextOf(h.start);
      if (!other) return wait(`the escrow of the hold ${h.start.slice(0, 16)} cannot be read here`);
      const w = await walk(other);
      const at = w.rows.find((r) => closingIn(new Uint8Array(r.outputs)));
      if (at) {
        if (!deep(at.height)) return wait(`the closing of the hold ${h.start.slice(0, 16)} is not ${DEEP_BLOCKS} blocks deep`);
        const said = decodeSlashEscrowOutputs(new Uint8Array(at.outputs));
        closings.push({ height: at.height, id: slashEscrowOutputsId(said), ...said.closing, table: conf.table });
      } else if (i !== mine && w.wait) return wait(w.wait);
      else if (i < mine && !w.done && !cannotClose(other, w)) return wait(`the escrow of the earlier hold ${h.start.slice(0, 16)} is open`);
    }
    const earliest = (list) => list.reduce((a, x) => (!a || x.height < a.height ? x : a), null);
    const first = earliest(closings), paid = new Map();
    for (const e of [...tables.flatMap((t) => t.table.entries), ...closings.flatMap((c) => c.entries)]) { const k = toHex(e.playerPubkey); paid.set(k, (paid.get(k) || 0n) + e.lossMsat); }
    // AFTER A HOLD-ALL THE ROUND'S FIRST TABLE SAYS WHAT COUNTED, as the signers of the round's first closing read it: 6 deep before that closing
    const table = first ? first.table : ctx.table;
    const counting = table.holdAll ? (earliest(tables.filter((t) => holdsRest(t.table) && !t.table.holdAll && (!first || t.height <= first.height - DEEP_BLOCKS))) || {}).table : table;
    const door = await doorOf(toHex(ctx.roundId));
    if (!door) return wait('this seat cannot read the committee of that round');
    return { ok: true, door, close, held, first, paid, base: { counted: counting ? counting.counted : [], proofs: (counting ? counting.proofs : []).map(toHex), settled: table.settled } };
  }

  // ---- THE CLOSING ----
  /** The proofs of every closing of this escrow this seat has signed: a later one that lacks one of them gets no signature. */
  const signedProofs = (ctx) => db.prepare('SELECT outputs FROM slash_escrow_props WHERE table_id = ? AND (signature IS NOT NULL OR given = 1)').all(ctx.tableId)
    .flatMap((r) => (closingIn(new Uint8Array(r.outputs)) || { proofs: [] }).proofs.map(toHex));
  /** The entries a closing reads: the counted ones, and those the proofs name. A run beats no run, and of two proven runs the lower hash stands. */
  function entriesOf(counted, proofs) {
    const out = new Map(counted.map((e) => [toHex(e.entryId), { runId: e.runId.some((b) => b) ? toHex(e.runId) : null, finalProven: false }]));
    for (const p of proofs) {
      const k = toHex(p.entryId), run = p.runId && toHex(p.runId), had = out.get(k);
      if (run ? !had || !had.finalProven || run < had.runId : !had) out.set(k, { runId: run, finalProven: !!run });
    }
    return [...out].map(([entryId, x]) => ({ entryId, ...x })).sort((a, b) => (a.entryId < b.entryId ? -1 : 1));
  }
  const readLosses = new Map();                   // one reading of the losses per set of entries: a proposal at another load height asks for the same
  async function lossOver(ctx, held, entries, shown, settled) {
    const key = `${ctx.start}:${settled}:${entries.map((e) => `${e.entryId}${e.runId}${e.finalProven}`).join()}`;
    if (readLosses.has(key)) return readLosses.get(key);
    const got = await lossesOn({ contract: ctx.contract, rid: ctx.roundId, held, entries, shown, settled });
    if (got.ok || got.unreadable) { if (readLosses.size >= 16) readLosses.clear(); readLosses.set(key, got); }
    return got;
  }
  /**
   * THE CLOSING OF THIS ESCROW over `proofIds` (hex, ascending, as a proposal names them, beside those its table names; null: every valid one this seat holds), asked of `from` where this
   * seat lacks one (learn). `turn` mayClose's answer. Answers { ok, closing (slashEscrowSpend's), lockTime } or { ok: false, why }.
   */
  async function closingOf(ctx, turn, proofIds = null, from = []) {
    const { door, base, first } = turn, no = (why) => ({ ok: false, why });
    let names = [];
    if (!first) {
      if (proofIds) await learn(door, proofIds, from);
      const beside = (ids) => [...new Set(ids)].filter((id) => !base.proofs.includes(id));
      names = proofIds ?? beside(rowsOf(door.rid).map((r) => r.id)).sort();
      if (names.some((id) => base.proofs.includes(id))) return no('that closing names a proof its table names');
      const must = beside([...rowsOf(door.rid).filter((r) => inTime(r, door.close)).map((r) => r.id), ...signedProofs(ctx)]);
      const lacks = must.find((id) => !names.includes(id));
      if (lacks) return no(`that closing lacks the proof ${lacks.slice(0, 16)}, which this seat held in time or has signed for`);
      const unread = names.find((id) => !hasProof(door.rid, id));
      if (unread) return no(`the proof ${unread.slice(0, 16)} cannot be read here`);
    }
    const reads = [...base.proofs, ...(first ? first.proofs.map(toHex) : names)];
    await learn(door, reads, doorsOf(ctx));
    const rows = new Map(rowsOf(door.rid).map((r) => [r.id, r]));
    const missing = reads.find((id) => !rows.has(id));
    if (missing) return { ...no(`the proof ${missing.slice(0, 16)} cannot be read here`), wait: true };
    const shown = reads.map((id) => decodeSlashEntryProof(new Uint8Array(rows.get(id).bytes)));
    const loss = await lossOver(ctx, turn.held, entriesOf(base.counted, shown), shown, base.settled);
    if (!loss.ok && !loss.unreadable) return { ...no(`the losses cannot be read yet: ${loss.why}`), wait: true };
    if (!loss.ok) log(`[slash-escrow] the closing of ${ctx.start.slice(0, 16)} pays no player: ${loss.why}`);
    const entriesFor = (escrowSats) => [...slashDistribution({ escrowSats, roundId: ctx.roundId, contract: ctx.contract, losses: loss.ok ? loss.losses : new Map(), paid: turn.paid }).players]
      .filter(([, msat]) => msat > 0n).map(([k, msat]) => ({ entryId: loss.entryIds.get(k), playerPubkey: fromHex(k), lossMsat: msat })).sort((a, b) => compareBytes(a.entryId, b.entryId));
    return { ok: true, closing: { first: first ? first.id : null, proofs: names.map((id) => fromHex(id)), entriesFor }, lockTime: turn.close.sec - 1 };
  }

  return { closeOf, takeEntryProof, proofsOf, handIn, pullProofs, tend, mayClose, closingOf };
}
