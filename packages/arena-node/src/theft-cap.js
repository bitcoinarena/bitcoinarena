// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE INSURED TOTAL OF A ROBBED FEDERATION (kanban #4482 part 2, RULED 2026-12-07): its outstanding e-cash - issued minus redeemed - by the end of the
// first signed session whose consensus height is at or after the mark height, read from the federation's own signed sessions. Every arbiter reads
// the same sessions with the same verifier, so every arbiter reads the same cap. Blinded notes carry no issue session, so the cap is the only way a
// door limits what a federation issued after it was known robbed.
//
// `sessions` the signed sessions from 0 (hex, consensus bytes, as session-export writes them), `config` the client config (hex), `verify(input)` the
// stake-lock tool's theft-verify (theft-slash.js SESSION VERIFIER): { coversHeight, cumulativeIssuedMsat, cumulativeRedeemedMsat, verified, sessions }.
// The consensus height only grows with the sessions, so the first one at or after the mark is found by bisection.
export async function theftCapMsat({ federationId, config, sessions, markHeight, verify }) {
  if (!Array.isArray(sessions) || !sessions.length) return { ok: false, why: 'no signed sessions to read the cap from' };
  if (!Number.isInteger(markHeight) || markHeight < 0) return { ok: false, why: 'a cap is read at a mark height' };
  const read = async (k) => {
    const v = await verify({ federationId: String(federationId).toLowerCase(), config, firstSession: 0, sessions: sessions.slice(0, k + 1) });
    if (!v || v.federationMatches === false || v.verified !== k + 1 || !Number.isInteger(v.coversHeight)) throw new Error(`sessions 0-${k} do not verify`);
    return v;
  };
  let last; try { last = await read(sessions.length - 1); } catch (e) { return { ok: false, why: e.message }; }
  if (last.coversHeight < markHeight) return { ok: false, why: `the signed sessions reach consensus height ${last.coversHeight}, the mark is at ${markHeight}: the cap waits` };
  let lo = 0, hi = sessions.length - 1, found = last;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    let v; try { v = await read(mid); } catch (e) { return { ok: false, why: e.message }; }
    if (v.coversHeight >= markHeight) { hi = mid; found = v; } else lo = mid + 1;
  }
  const capMsat = BigInt(found.cumulativeIssuedMsat) - BigInt(found.cumulativeRedeemedMsat);
  return { ok: true, session: hi, coversHeight: found.coversHeight, capMsat: capMsat > 0n ? capMsat : 0n,
    issuedMsat: String(found.cumulativeIssuedMsat), redeemedMsat: String(found.cumulativeRedeemedMsat) };
}

/**
 * THE PAYOUT AT THE WINDOW'S END (the same ruling): `claims` [{ amountMsat (BigInt|string), ... }] in the ledger's order, `payableMsat` = min(cap, the guardian-bond
 * escrows available). At or below it every claim in full; above it every claim pro rata, claim x payable / sum, rounded down to the msat. Answers the claims
 * with their paid amountMsat (strings) and the total.
 */
export function proRataClaims(claims, payableMsat) {
  const payable = BigInt(payableMsat);
  const sum = claims.reduce((a, c) => a + BigInt(c.amountMsat), 0n);
  const scale = sum > payable && sum > 0n;
  const out = claims.map((c) => ({ ...c, faceMsat: String(c.amountMsat), amountMsat: String(scale ? (BigInt(c.amountMsat) * payable) / sum : BigInt(c.amountMsat)) }));
  return { claims: out, sumMsat: sum, paidMsat: out.reduce((a, c) => a + BigInt(c.amountMsat), 0n), proRata: scale };
}
