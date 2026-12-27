// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ACCEPTED CLAIM READ AGAINST THE FINALS OF THE ENTRIES IT SETTLES (§5A.3 row (a), kanban #6225).
//
// A proof of row (a) shows a table, and nobody signed that the round settled by it: a table with another fee line, or without one of the round's entries, is
// shown correct by the same FINALs and builds another body. So "its body is not the shown table's" says that the two differ, never which one is false. What
// is signed, or on the federation's record, is this: the locks the transaction claims, each named by its Entry Contract; the threshold of FINALs of those
// entries; and the transaction's outputs. Over those the planner the seats sign with (lock-settlement.js) is run again, and the transaction is false when
//   it claims the stake lock of an entry that qualified, or of a lost one where nobody it settles qualified (a walk-away's apart);
//   a qualifier is not paid exactly what the planner pays it out of the locks claimed;
//   what is left of its outputs is not the round's other payees', each within its cap (named-claim-payees.js: no player is owed any of it).
// A late loser's own transaction (§13A) is read against the shares of the round's settlement in the same sessions.
//
// WHAT CANNOT BE SAID, and is never held against a signer: an entry whose FINAL is not shown; a round that takes any federation (its F runs over entries of
// other federations); a qualifier the transaction leaves out, which is what the seats do with an entry still in its re-run window; payees unread here.
import { toHex } from './hash.js';
import { isQualifier, netStakeMsat, FORFEIT } from './payout.js';
import { lockSettlement, lateLockSettlement } from './lock-settlement.js';
import { refundKeyOf } from './stake-lock.js';
import { takesAnyFederation } from './constants.js';
import { claimPayees, entryPayeeKeys } from './named-claim-payees.js';

const low = (x) => String(x || '').toLowerCase();
const outpointOf = (o) => (o && o.txid instanceof Uint8Array ? `${toHex(o.txid)}:${String(o.outIdx)}` : null);
const no = (why) => ({ false: false, why });
const yes = (why) => ({ false: true, why });
const cannot = (why) => ({ false: null, why });

/**
 * The planner over the entries one transaction settles: { rows, stakes (their claimed stake locks), plan (null where none of them qualified) }, or { cannot }
 * or { why } (false). NO FEE LOCK CLAIMED (their part paid nobody, lock-settlement.js): the entries settled are then not all named by a claim, and `also` says
 * which proved qualifiers count too: 'all', 'paid' (those it pays), or 'none'. With fee locks claimed each entry settled is named by its own.
 */
function settledBy({ claims, lockOf, proved, roundId, contract, payoutShares, fees, also }) {
  const rows = new Map(), stakes = new Set();
  let anyFee = false, unknown = null;
  for (const s of claims) {
    const at = lockOf.get(low(s.outpoint));
    if (!at) { unknown = `it claims lock ${low(s.outpoint).slice(0, 20)}, whose entry is not shown FINAL`; continue; }
    const id = toHex(at.row.entryId);
    if (at.fee) anyFee = true;
    else if (isQualifier(at.row, contract.minScore)) return { why: `entry ${id.slice(0, 16)} qualified and its stake lock is claimed` };
    else stakes.add(id);
    rows.set(id, at.row);
  }
  if (unknown) return { cannot: unknown };
  const paidKeys = new Set((claims[0].outputs || []).map((o) => low(o.refund_pk)));
  if (!anyFee && also !== 'none') for (const [id, e] of proved) if (isQualifier(e, contract.minScore) && (also === 'all' || paidKeys.has(toHex(refundKeyOf(e.pubkey))))) rows.set(id, e);
  const entries = [...rows.values()];
  if (new Set(entries.map((e) => toHex(e.pubkey))).size !== entries.length) return { cannot: 'one player has two entries in it' };
  if (!entries.some((e) => isQualifier(e, contract.minScore))) return { rows: entries, stakes, plan: null };
  const locks = new Map(entries.map((e) => [toHex(e.pubkey), { outpoint: e.entry.stakeLockOutpoint, amountMsat: netStakeMsat(e), refundPk: refundKeyOf(e.pubkey) }]));
  // A LOSER'S LOCK LEFT OUT (rulings #4360 C, #4408) goes back to its player at its expiry, and the winners are paid from the others'
  const unopened = new Map(entries.filter((e) => !stakes.has(toHex(e.entryId))).map((e) => [toHex(e.pubkey), 'not claimed']));
  let plan;
  try { plan = lockSettlement({ roundId, entries, minScore: contract.minScore, payoutShares, locks, fees, contract, unopened }); } catch (e) { plan = { ok: false, why: e.message }; }
  if (!plan.ok) return { cannot: `the planner makes nothing of those entries: ${plan.why}` };
  return { rows: entries, stakes, plan };
}

/** The out_idx of the outputs that pay exactly `expected` (a planner's payouts), or { missing } the first payout that is not among them. */
function payoutsIn(outputs, expected) {
  const paid = new Set();
  for (const p of expected) {
    const key = toHex(p.payoutPk);
    const o = outputs.find((x) => !paid.has(x.out_idx) && x.kind === 'outgoing' && low(x.refund_pk) === key && low(x.claim_pk) === key && BigInt(x.amount_msat) === p.msat);
    if (!o) return { missing: p };
    paid.add(o.out_idx);
  }
  return { paid };
}

/**
 * `spends` every spend the claim reader lists of the round in the proof's sessions, `txid` the accused transaction's; `proved` entry id hex -> { entryId,
 * pubkey, outcome, score, stakeMsat, feeMsat, donationMsat, entry } of each entry shown with a threshold of FINALs (slash.js tableAgainstFinals); `fees` the
 * federation's rule; `payees` as claimPayees takes them, or null; `entries` Entry Contracts of the round whose websites count as payees.
 * Answers { false: true | false | null, why }, null where it cannot be said.
 */
export function claimAgainstFinals({ spends, txid, proved, roundId, contract, payoutShares = null, fees, payees = null, entries = [] }) {
  const byTx = new Map();
  for (const s of spends || []) if (s.kind === 'claim') byTx.set(low(s.txid), [...(byTx.get(low(s.txid)) || []), s]);
  const claims = byTx.get(low(txid)) || [];
  if (!claims.length) return cannot('it claims no lock of the round');
  const lockOf = new Map();
  for (const row of proved.values()) for (const [o, fee] of [[row.entry.stakeLockOutpoint, false], [row.entry.feeLockOutpoint, true]]) { const k = outpointOf(o); if (k) lockOf.set(k, { row, fee }); }
  const read = (list, also) => settledBy({ claims: list, lockOf, proved, roundId, contract, payoutShares, fees, also });
  const own = read(claims, 'all');
  if (own.why) return yes(own.why);
  if (takesAnyFederation(contract)) return cannot('the round takes any federation, and one transaction does not name every entry it settles');
  if (!Array.isArray(claims[0].outputs)) return cannot('its outputs were not read');
  if (!fees) return cannot('the guardians\' fee rule is not known here');
  const entryKeys = entryPayeeKeys([...entries, ...[...proved.values()].map((x) => x.entry)]);
  const outputs = claims[0].outputs;

  /** The outputs against what the planner pays the qualifiers, exactly, and the rest against the round's other payees. */
  const paysAsPlanned = (expected, remainder) => {
    const { paid, missing } = payoutsIn(outputs, expected);
    if (missing) return yes(`the FINALs of the entries it settles pay ${toHex(missing.payoutPk).slice(0, 18)} ${missing.msat} msat, and it does not`);
    if (!payees) return cannot('who else the round may pay cannot be read here');
    const rest = claimPayees({ spends: claims, entryKeys, payees, paid, remainder });
    if (rest.false) return yes(rest.why);
    return rest.unread.length ? cannot(rest.unread[0]) : no('it pays each entry it settles what the FINALs give, and the rest to the round\'s other payees');
  };

  /** Read as the round's own settlement. */
  const asRounds = (by) => {
    if (by.cannot) return cannot(by.cannot);
    if (by.plan) {
      const may = new Set((by.plan.claims || []).map((c) => outpointOf(c.outpoint)));
      for (const s of claims) if (!lockOf.get(low(s.outpoint)).fee && !may.has(low(s.outpoint))) return yes(`the stake lock at ${low(s.outpoint).slice(0, 20)} is claimed and its entries' FINALs do not claim it`);
    } else {
      // NOBODY IT SETTLES QUALIFIED: a lost entry's stake is nobody else's. A walk-away's is (its FORFEIT; whether it was at the door only the seats know)
      const lost = by.rows.find((e) => by.stakes.has(toHex(e.entryId)) && e.outcome !== FORFEIT);
      if (lost) return yes(`nobody it settles qualified, and it claims the stake lock of entry ${toHex(lost.entryId).slice(0, 16)}, ${lost.outcome}`);
    }
    const said = paysAsPlanned(by.plan ? by.plan.payouts : [], !by.plan);
    if (said.false !== false) return said;
    const out = [...proved.entries()].find(([id, e]) => isQualifier(e, contract.minScore) && !by.rows.some((r) => toHex(r.entryId) === id));
    return out ? cannot(`entry ${out[0].slice(0, 16)} qualified and is not settled in it: a seat leaves out an entry still in its re-run window`) : said;
  };

  /** Read as a late loser's own transaction (lateLockSettlement): one lost entry, for the winners the round's settlement paid, by the shares it gave them. */
  const asLate = () => {
    const alone = read(claims, 'none');
    if (alone.cannot || alone.rows.length !== 1 || alone.stakes.size !== 1) return null;
    const wins = new Set([...proved.values()].filter((e) => isQualifier(e, contract.minScore)).map((e) => toHex(refundKeyOf(e.pubkey))));
    if (!outputs.some((o) => wins.has(low(o.refund_pk)))) return null;   // it pays none of the round's winners
    let shares = null;
    for (const [id, list] of byTx) {
      if (id === low(txid)) continue;
      const main = ['all', 'paid'].map((also) => read(list, also)).find((m) => m.plan && (m.plan.stakeShares || []).length && payoutsIn(list[0].outputs || [], m.plan.payouts).paid);
      if (main) shares = main.plan.stakeShares;
    }
    if (!shares) return cannot('it settles one lost entry, and the round\'s own settlement is not in the sessions shown');
    const [e] = alone.rows;
    const plan = lateLockSettlement({ roundId, entryId: e.entryId, entry: e, lock: { outpoint: e.entry.stakeLockOutpoint, amountMsat: netStakeMsat(e) }, shares, fees, contract,
      winnerLocks: new Map([...proved.values()].map((x) => [toHex(x.pubkey), { refundPk: refundKeyOf(x.pubkey) }])) });
    return plan.ok ? paysAsPlanned(plan.payouts, false) : cannot(`the planner makes no late settlement of it: ${plan.why}`);
  };

  // FALSE ONLY WHEN NO READING EXPLAINS IT
  let said = asRounds(own);
  if (said.false === true) { const less = asRounds(read(claims, 'paid')); if (less.false !== true) said = less; }
  if (said.false === true) { const late = asLate(); if (late && late.false !== true) said = late; }
  return said;
}
