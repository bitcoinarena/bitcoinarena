// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CARRIED LIQUIDATION OUTPUTS, AS liquidation-regtest.mjs CHECKS THEM (kanban #5203). Since #4957 a carrier that had nothing to pay for an output
// (no claim, nothing over its fee for the reserves) records it as paidTxid null, paidNothing true (liquidation-escrow-run.js carry, served().liquidation.carried).
// The tool's check read only the slash carries (served().carried), never the liquidation's, and counted `!!paidTxid` as carried, so an output with nothing to pay
// would have read as unpaid. Pure: a served row in, a verdict and its line out.

/** The outputs a liquidation spend hands its carriers (`d` decodeLiquidationEscrowOutputs): their indexes. */
export const carriedIndexes = (d) => (d && Array.isArray(d.outputs) ? d.outputs.map((o, i) => [o, i]).filter(([o]) => o.pays === 'claims_carrier' || o.pays === 'reserves').map(([, i]) => i) : []);

/** The rows of several seats' served().liquidation.carried, each (escrow, index) once. */
export const liquidationCarried = (served) => served.flatMap((s) => ((s && s.liquidation) || {}).carried || [])
  .filter((c, i, all) => all.findIndex((x) => x.escrow === c.escrow && x.index === c.index) === i);

/** One carried row: { ok, line }. Carried when paid in a transaction, or done with nothing to pay; never less claimed than its claims owe. */
export function carriedVerdict(c, label = 'A') {
  const owed = (c.claims || []).reduce((a, x) => a + BigInt(x.msat), 0n);
  const done = !!c.paidTxid || c.paidNothing === true;
  const ok = done && BigInt(c.claimedMsat || 0) >= owed && !(c.paidNothing === true && owed > 0n);
  const how = c.paidNothing === true ? 'nothing to pay (no claim, nothing over the fee for the reserves)'
    : c.paidTxid ? `${(c.claims || []).length} claim(s) paid in S transaction ${String(c.paidTxid).slice(0, 16)}` : 'not paid';
  return { ok, line: `${label}: carrier output ${c.index} of ${String(c.escrow).slice(0, 16)}: the peg-in credited ${c.claimedMsat} msat, ${how}${c.reserves ? `, ${c.reserves.msat} msat to the reserve key` : ''}` };
}
