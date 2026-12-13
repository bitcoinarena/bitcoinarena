// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A NODE THAT IS FALLING BEHIND SAYS SO (§5A.10B). "Everything needed to answer that is public. A node can compute its own
// standing from the chain, with no service to ask":
//   own_weight      its bond, against total bonded capital in its role
//   brackets_served rounds it was eligible for, of the rounds that ran
//   headroom        own bond / bond_min of the largest bracket now common
// and warns "while headroom is still above 1 - at a configured margin, reference 1.5x - and state plainly what would restore it: how
// much more capital". Two warnings apart: FALLING SHARE (the network grows; not a fault, not urgent) and LOSING BRACKETS (bond_min of
// the brackets commonly played has passed, or is near, this node's bond; the warning names the sat to add as a second bond output,
// counted with the first - kanban #544).
import { nodeBondOf } from '../../arena-protocol/src/census.js';

/** The bracket "now common": the bond_min most of the recent rounds name; on a tie the larger. */
export function commonBracket(rounds) {
  const n = new Map();
  for (const r of rounds) n.set(String(r.bondMinSats), (n.get(String(r.bondMinSats)) || 0) + 1);
  let best = null;
  for (const [k, c] of n) if (!best || c > best.c || (c === best.c && BigInt(k) > BigInt(best.k))) best = { k, c };
  return best ? BigInt(best.k) : null;
}

/**
 * THIS NODE'S STANDING over recent rounds (newest first): `rounds` [{ atMs, bondMinSats, entries, excluded }] - each round's census
 * (entries with { pubkey hex, bondSats }, and the excluded with theirs where known). `me` this node's key hex; `margin` the headroom
 * a warning starts below. Answers { ownBondSats, ownWeight, bracketsServed, headroom, commonBondMinSats, warnings: [...] }.
 */
export function nodeStanding({ me, rounds, margin = 1.5 }) {
  const mine = (list) => (list || []).find((e) => String(e.pubkey).toLowerCase() === me);
  // THIS NODE'S BOND IS THE SUM OF ITS OUTPUTS (kanban #544): an added second output counts with the first
  let own = null;
  for (const r of rounds) {
    const n = nodeBondOf(r.entries, me) || nodeBondOf(r.excluded, me);
    if (n && n.outputs.some((o) => o.bondSats > 0n)) { own = n.bondSats; break; }
  }
  const weightIn = (r) => {
    const total = (r.entries || []).reduce((t, e) => t + BigInt(e.bondSats || 0n), 0n);
    if (own === null) return null;
    const all = mine(r.entries) ? total : total + own;
    return all > 0n ? Number(own * 1000000n / all) / 1e6 : null;
  };
  const served = rounds.filter((r) => mine(r.entries)).length;
  const common = commonBracket(rounds);
  const headroom = own !== null && common ? Number(own * 1000n / common) / 1000 : null;
  const ownWeight = rounds.length ? weightIn(rounds[0]) : null;
  const oldest = rounds.length ? weightIn(rounds[rounds.length - 1]) : null;
  const warnings = [];
  if (headroom !== null && headroom < margin) {
    const need = BigInt(Math.ceil(Number(common) * margin)) - own;
    warnings.push({ kind: headroom < 1 ? 'losing brackets' : 'near the floor', headroom, urgent: true,
      says: headroom < 1
        ? `this node's bond (${own} sat) is under the bond_min of the rounds now commonly played (${common} sat): it is no longer eligible for them, and its fee income will not lift on its own. `
          + `Increase your bond by ${need} sat (Add to bond: a second output beside the first, counted with it) to restore ${margin}x headroom.`
        : `headroom ${headroom.toFixed(2)}x, under the ${margin}x margin: the bond_min now common is ${common} sat and this node's bond ${own} sat. `
          + `Increase your bond by ${need} sat (Add to bond) to restore ${margin}x, before the floor passes it.`, addSats: String(need) });
  }
  if (ownWeight !== null && oldest !== null && oldest > 0 && ownWeight < oldest * 0.75)
    warnings.push({ kind: 'falling share', urgent: false, from: oldest, to: ownWeight,
      says: `this node's share of the bonded capital fell from ${(oldest * 100).toFixed(1)} % to ${(ownWeight * 100).toFixed(1)} %: the network grew. Not a fault - it is still eligible for everything it was.` });
  return { ownBondSats: own === null ? null : String(own), ownWeight, bracketsServed: { eligible: served, of: rounds.length },
    headroom, commonBondMinSats: common === null ? null : String(common), warnings };
}

// THE ADDRESS IT ADVERTISES IS THE ADDRESS IT ANSWERS AT (kanban #562, measured 2026-10-21: the census named the three installer
// nodes at quick tunnels they no longer had - a tunnel's name changes when it restarts - so nobody could reach them at the census's
// word). The spec makes a stable address the operator's commitment (§25, "a committed endpoint cannot change cheaply"); this only
// says when it broke. `advertised` the endpoint in this node's newest census entry, `serving` the address it names itself now.
const urlKey = (u) => String(u || '').trim().replace(/^ws(s?):/i, 'http$1:').replace(/(?<!\/)\/+$/, '').toLowerCase();
export function endpointWarning({ advertised, serving }) {
  if (!advertised || !serving || urlKey(advertised) === urlKey(serving)) return null;
  return { kind: 'address changed', urgent: true, advertised: String(advertised), serving: String(serving),
    says: `this node answers at ${serving}, but its advertisement names ${advertised}: players and other nodes look for it there and cannot reach it. Keep a stable address, or post an advertisement update naming the new one` };
}

/**
 * THE TWO COUNTS IN PLAIN WORDS (kanban #3932, the owner 2026-11-28: an outside node "in census, serving, never drawn" - its operator saw
 * "qualified for 60 of 60" and no draw, and nothing said why). `bracketsServed` { eligible, of }, `draws` { drawn, of } over the same rounds,
 * `reach` reach-self.js's view or null. Answers { brackets, draws } - one or two sentences each.
 */
export function standingExplained({ bracketsServed, draws = null, reach = null }) {
  const e = bracketsServed ? bracketsServed.eligible : 0, of = bracketsServed ? bracketsServed.of : 0;
  const brackets = !of ? 'No round read yet: the count starts with the next rounds this node holds.'
    : `Of the ${of} newest rounds this node holds, ${e} had it in their census: its bond was matured and at least the round's minimum bond (bond_min), and its advertisement said serving. `
      + (e < of ? 'A round it did not qualify for asked a higher minimum bond than this node\'s, or ran before the bond counted.' : 'It qualified for every one.');
  let drawsText = 'Draws are counted once rounds are read.';
  if (draws && draws.of) {
    const d = draws.drawn;
    drawsText = `Of those rounds, the draw picked this node for ${d}. The draw is random, weighted by bond, among the nodes the seats see up: a small bond is drawn rarely, but never in many rounds is not chance. `
      + (reach && reach.state === 'unreachable' ? 'This node is not reachable from outside right now (see the warning): seats that cannot reach it do not see it up, so it is not drawn.'
        : d === 0 && e >= 20 ? 'Never drawn while qualified: check that the network reaches it (Check my node; "never drawn" in the operator FAQ) - a node the seats cannot reach is not seen up and not drawn.'
          : 'Not drawn for a while: check that the network reaches it (Check my node).');
  }
  return { brackets, draws: drawsText };
}
