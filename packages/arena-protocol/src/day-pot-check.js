// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PAID DAY ROUND'S SETTLEMENT TABLE, CHECKED (kanban #5125; spec ruling on #5202 point 6, 2026-12-16): besides its claims and its cap (as a
// market's), the slash / objection check reads that the PAYOUT LIST follows the rule - the ranking from the FINAL scores, the tier split of ruling
// 14997 (3) for the number of players, ties shared, the fee rows. All of it is deterministic from signed data, so a wrong winner or a wrong split
// is an offence like a wrong claim.
//
// WHAT THE TABLE SAYS OF ITSELF: a day table names EVERY entry of the day in its rows - entry id, player, outcome, best-run score, and on a
// player's paid entry (attempt 0) what the day owes that player (dayAckRows; 0 on every other row). So, as for a played round's table:
//   - its own rows must make its own payouts: the pot table (day-pot.js dayPotTable) of the rows' outcomes and scores, over the stakes of the
//     entry contracts shown, owes each paid row exactly its amount; the stake locks claimed are exactly the rows the table does not let keep
//     their lock; and the transaction's stake payouts are the ones that table settles to (lock-settlement.js attestedLockSettlement) at the
//     federation's fee rule;
//   - a row must not contradict a FINAL: a run proved FINAL (a threshold of FINAL signatures, slash.js tableAgainstFinals) with another outcome
//     or score than its row, or with no row at all, makes the table false.
// Nothing here is read on what is not shown: an entry contract not handed in leaves the stakes unknown and the self-check is skipped (no
// slash on missing evidence); the FINALs are the filer's to show.
import { dayPotTable, dayBatchOfNonce, dayBatchSplit, dayPotBatches } from './day-pot.js';
import { attestedLockSettlement } from './lock-settlement.js';
import { refundKeyOf } from './stake-lock.js';
import { entryId as entryIdOf } from './contracts.js';
import { toHex } from './hash.js';

const hex = (b) => (typeof b === 'string' ? b.toLowerCase() : toHex(b));
const ZERO32 = '0'.repeat(64);
const outKey = (o) => `${hex(o.txid)}:${BigInt(o.outIdx)}`;

/**
 * THE ROWS A SEAT ACKS FOR A PAID DAY ROUND (settlement.js #dayPlan): every entry of the day, in entry-id order, with its outcome and score;
 * a paid row's amount is what the day owes its player (day-pot.js row payoutMsat), every other row 0. `entries` day-pot-seat.js's list.
 */
export function dayAckRows(table, entries) {
  const owed = new Map(table.rows.map((r) => [r.entryId, r.payoutMsat]));
  return [...entries].sort((a, b) => (hex(a.entryId) < hex(b.entryId) ? -1 : 1)).map((e) => ({
    entryId: e.entryIdBytes || e.entryId, pubkey: e.pubkey, amountMsat: owed.has(hex(e.entryId)) ? owed.get(hex(e.entryId)) : 0n,
    ...(tableOutcome(e.outcome) ? { outcome: tableOutcome(e.outcome) } : {}), score: Number.isInteger(e.score) && e.score >= 0 ? e.score : 0,
  }));
}
/** A table row's outcome (result.js OUTCOMES): an entry voided on its own is VOID there; no outcome, none. */
const tableOutcome = (o) => (o === 'ENTRY_VOID' ? 'VOID' : o === 'DELIVERED' || o === 'FAILED' || o === 'FORFEIT' || o === 'VOID' ? o : null);

/**
 * THE TABLE AGAINST ITSELF (ruling on #5202 point 6). `table` decoded (settlement-ack.js), `entries` Map(entry id hex -> Entry Contract) shown,
 * `fees` the guardians' { ppm, baseMsat } of its federation or null (then the stake payouts' msat are not read), `contract` the round's.
 * -> [what is false, by name]; empty says only that nothing shown is false.
 */
// `idOf` an entry contract's id (contracts.js entryId; a test hands in its own)
export function dayTableDiffers({ table, entries, fees = null, contract = null, idOf = entryIdOf }) {
  const out = [];
  if (!table || !Array.isArray(table.rows)) return ['the day table cannot be read'];
  if (table.rows.some((r) => hex(r.entryId) === ZERO32)) return ['a paid day round\'s table names an entry in every row'];
  const shown = [];
  for (const r of table.rows) {
    const e = entries && entries.get(hex(r.entryId));
    if (!e) return out;   // a stake not shown: the table's own payouts are not read
    let id; try { id = hex(idOf(e)); } catch { return out; }
    if (id !== hex(r.entryId)) { out.push(`the entry shown for row ${hex(r.entryId).slice(0, 16)} is another`); return out; }
    if (hex(e.playerPubkey) !== hex(r.pubkey)) out.push(`row ${hex(r.entryId).slice(0, 16)} names another player than its entry`);
    shown.push({ entryId: hex(r.entryId), entryIdBytes: r.entryId, pubkey: e.playerPubkey, attempt: e.attempt, stakeMsat: e.stakeMsat, feeMsat: e.feeMsat,
      donationMsat: e.donationMsat, outcome: r.outcome || null, score: r.outcome ? r.score : null, bot: e.bot === true });
  }
  let t; try { t = dayPotTable({ entries: shown }); } catch (e) { out.push(`the day's pot cannot be computed from its rows: ${e.message}`); return out; }
  // EACH ROW'S AMOUNT IS WHAT THE DAY OWES IT
  const owed = new Map(t.rows.map((r) => [r.entryId, r.payoutMsat]));
  for (const r of table.rows) {
    const id = hex(r.entryId), want = owed.has(id) ? owed.get(id) : 0n;
    if (r.amountMsat !== want) out.push(`entry ${id.slice(0, 16)} is owed ${r.amountMsat} msat in the table and the day's ranking owes it ${want}`);
  }
  // A BATCH TRANSACTION'S TABLE (ruling on #5221 point 5): its nonce names its batch, and it claims exactly the due locks of THAT batch and pays
  // exactly that batch's fraction of the day's one plan
  const batch = table.roundId ? dayBatchOfNonce(table.roundId, table.nonce) : null;
  if (batch !== null) { out.push(...batchDiffers({ table, t, shown, entries, fees, contract, batch })); return out; }
  // THE STAKE LOCKS CLAIMED ARE EXACTLY THOSE THE DAY DOES NOT LET KEEP THEIR LOCK (a void day claims none: it settles nothing)
  const claimed = new Set(table.claims.filter((c) => c.kind !== 'fee').map((c) => hex(c.entryId)));
  const due = new Set(t.refunded ? [] : t.rows.filter((r) => !r.won && r.netMsat > 0n).map((r) => r.entryId));
  for (const id of claimed) if (!due.has(id)) out.push(`entry ${id.slice(0, 16)}'s stake lock is claimed and the day's ranking lets it keep it`);
  for (const id of due) if (!claimed.has(id)) out.push(`entry ${id.slice(0, 16)}'s stake lock is left out and the day's ranking claims it`);
  if (out.length || t.refunded || !fees) return out;
  // THE STAKE PAYOUTS: the ones the day's table settles to at the federation's fee rule, each in the transaction
  const byId = new Map(shown.map((e) => [e.entryId, e]));
  const locks = new Map();
  for (const c of table.claims) {
    if (c.kind === 'fee') continue;
    const e = byId.get(hex(c.entryId));
    if (e) locks.set(hex(e.pubkey), { outpoint: c.outpoint, amountMsat: c.amountMsat, refundPk: refundKeyOf(e.pubkey) });
  }
  let plan;
  try { plan = attestedLockSettlement({ roundId: table.roundId, table: t, entries: shown, locks, fees, feeLocks: new Map(), contract }); } catch (e) { return out; }
  if (!plan || !plan.ok || plan.nothing) return out;
  const lines = new Map();
  for (const p of table.payouts) { const k = `${hex(p.payoutPk)}:${p.msat}`; lines.set(k, (lines.get(k) || 0) + 1); }
  for (const p of plan.payouts || []) {
    if (p.kind !== 'qualifier') continue;
    const k = `${hex(p.payoutPk)}:${p.msat}`;
    if (lines.get(k)) lines.set(k, lines.get(k) - 1);
    else out.push(`the day's ranking pays ${hex(p.payoutPk).slice(0, 16)} ${p.msat} msat and the transaction does not`);
  }
  return out;
}

const NO_FEES = { ppm: 0n, baseMsat: 0n };
/**
 * ONE BATCH'S TABLE (ruling on #5221 point 5). The day's claimed locks - every due stake lock and every paid entry's fee lock, by the outpoints
 * their Entry Contracts name - ordered and cut into batches as every seat cuts them (dayPotBatches): the table's stake claims are exactly the due
 * stake locks of its batch, its fee claims only fee locks of its batch; and with `fees`, its stake payouts exactly that batch's fraction of the
 * day's one plan (dayBatchSplit). An entry whose lock outpoints are not shown leaves the claims unread (no slash on missing evidence).
 */
function batchDiffers({ table, t, shown, entries, fees, contract, batch }) {
  const out = [];
  if (t.refunded) return ['a void day claims nothing, and this table is a batch of its settlement'];
  const due = new Set(t.rows.filter((r) => !r.won && r.netMsat > 0n).map((r) => r.entryId));
  const all = [];
  for (const e of shown) {
    const c = entries.get(e.entryId);
    if (due.has(e.entryId)) {
      if (!c || !c.stakeLockOutpoint) return out;
      all.push({ entryId: e.entryId, kind: 'stake', outpoint: c.stakeLockOutpoint });
    }
    if (e.attempt === 0 && typeof e.stakeMsat === 'bigint' && e.stakeMsat > 0n && e.feeMsat > 0n) {
      if (!c || !c.feeLockOutpoint) return out;
      all.push({ entryId: e.entryId, kind: 'fee', outpoint: c.feeLockOutpoint });
    }
  }
  const batches = dayPotBatches(all);
  if (batch >= batches.length) return [`the table names batch ${batch} and the day's locks make ${batches.length}`];
  const mine = batches[batch];
  const want = new Set(mine.filter((c) => c.kind === 'stake').map((c) => outKey(c.outpoint)));
  const feeIn = new Set(mine.filter((c) => c.kind === 'fee').map((c) => outKey(c.outpoint)));
  const has = new Set(table.claims.filter((c) => c.kind !== 'fee').map((c) => outKey(c.outpoint)));
  for (const k of has) if (!want.has(k)) out.push(`the stake lock at ${k.slice(0, 16)} is claimed in batch ${batch} and the day's ranking and lock order do not claim it there`);
  for (const k of want) if (!has.has(k)) out.push(`the stake lock at ${k.slice(0, 16)} is left out of batch ${batch} and the day's ranking claims it there`);
  for (const c of table.claims) if (c.kind === 'fee' && !feeIn.has(outKey(c.outpoint))) out.push(`the fee lock at ${outKey(c.outpoint).slice(0, 16)} is not of batch ${batch}`);
  if (out.length || !fees) return out;
  // THE BATCH'S STAKE PAYOUTS: the day's one plan (no fee), split over the batches at the federation's fee rule; the fee part is the nodes' and not read
  const byId = new Map(shown.map((e) => [e.entryId, e]));
  const locks = new Map();
  for (const c of all) {
    if (c.kind !== 'stake') continue;
    const e = byId.get(c.entryId);
    const r = t.rows.find((x) => x.entryId === c.entryId);
    locks.set(hex(e.pubkey), { outpoint: c.outpoint, amountMsat: r.netMsat, refundPk: refundKeyOf(e.pubkey) });
  }
  let plan;
  try { plan = attestedLockSettlement({ roundId: table.roundId, table: t, entries: shown, locks, fees: NO_FEES, feeLocks: new Map(), contract }); } catch { return out; }
  if (!plan || !plan.ok || plan.nothing) return out;
  const feeClaims = all.filter((c) => c.kind === 'fee').map((c) => ({ ...c, amountMsat: byId.get(c.entryId).feeMsat }));
  let split;
  try { split = dayBatchSplit({ ...plan, claims: [...plan.claims, ...feeClaims] }, { roundId: table.roundId, fees }); } catch { return out; }
  if (!split.ok) return out;
  const s = split.settlements.find((x) => x.batch === batch);
  const lines = new Map();
  for (const p of table.payouts) { const k = `${hex(p.payoutPk)}:${p.msat}`; lines.set(k, (lines.get(k) || 0) + 1); }
  for (const p of (s ? s.payouts : [])) {
    if (p.kind !== 'qualifier') continue;
    const k = `${hex(p.payoutPk)}:${p.msat}`;
    if (lines.get(k)) lines.set(k, lines.get(k) - 1);
    else out.push(`batch ${batch} of the day's plan pays ${hex(p.payoutPk).slice(0, 16)} ${p.msat} msat and the transaction does not`);
  }
  return out;
}

/**
 * THE ROWS AGAINST THE FINALS (ruling on #5202 point 6, and point 3: the FINAL is the evidence): `proved` Map(entry id hex -> { outcome, score })
 * of runs with a threshold of FINAL signatures. -> [what is false].
 */
export function dayRowsAgainstFinals({ table, proved }) {
  const out = [];
  const rowOf = new Map((table.rows || []).map((r) => [hex(r.entryId), r]));
  for (const [id, p] of proved) {
    const row = rowOf.get(id);
    if (!row) { out.push(`entry ${id.slice(0, 16)}'s run is FINAL and the day table, which names every entry of the day, has no row for it`); continue; }
    if (row.outcome !== p.outcome || Number(row.score) !== Number(p.score))
      out.push(`entry ${id.slice(0, 16)}'s row says ${row.outcome || 'no outcome'} ${row.score} and its FINAL says ${p.outcome} ${p.score}`);
  }
  return out;
}

export { outKey as dayOutKey };
