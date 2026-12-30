// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Committee selection: bond-weighted, linear, and decided in integers.

import { Writer } from './encode.js';
import { taggedHash, bytesToBigInt, toHex } from './hash.js';
import { TAG, roleByte, namesNoDraw } from './constants.js';
import { compareEntries, meetsCensusMinimum, drawFloorSats, drawEligible } from './census.js';
import { poolOfRole, GAME_VERIFY, SETTLEMENT } from './fee.js';
import { panelSeats, panelThreshold } from './bond-script.js';

/**
 * HOW MANY SIGNER NODES THIS ROUND GIVES THE POOL A ROLE SERVES IN.
 *
 * 5A.7 sizes the two pools, not the four roles - "GAME/VERIFY: 7 slots,
 * threshold 5; SETTLEMENT: 7 slots, threshold 5" - so the mapping is the one
 * 22A already uses for the fee shares, imported rather than written twice: a
 * second copy of a protocol mapping is a second place for it to drift.
 *
 * A role with no pool has no committee, and that is answered rather than
 * silently given zero signer nodes.
 */
export function slotsForRole(contract, role) {
  const pool = poolOfRole(role);
  if (pool === GAME_VERIFY) return contract.gameVerifySlots;
  if (pool === SETTLEMENT) return contract.settlementSlots;
  return undefined;
}

/**
 * A node's ticket for a role. Deterministic, and unchooseable in advance
 * because the committee seed is not known when the bond is funded.
 */
export function ticketFor(committeeSeed, entry, role) {
  const w = new Writer();
  w.bytes32(committeeSeed);
  w.bytes32(entry.txid);
  w.u32(entry.vout);
  w.u8(roleByte(role));
  return bytesToBigInt(taggedHash(TAG.ticket, w.finish()));
}

/**
 * Selection weight: LINEAR in the bond, floored, never below one.
 *
 * A comment rather than a line of code, because square root looks like the
 * obvious anti-whale choice and somebody will try to reintroduce it. Under
 * sqrt, four nodes at 1x have total weight 4 against one node at 4x with
 * weight 2 - so splitting a bond DOUBLES a node's chances, which is the exact
 * opposite of what the anti-whale intent wanted.
 */
export function weightOf(bondSats, bondMin) {
  if (bondMin <= 0n) throw new Error('bondMin must be positive');
  const w = bondSats / bondMin;
  return w < 1n ? 1n : w;
}

/**
 * Selects `slots` entries for a role.
 *
 * The score is ticket/weight, and it is NEVER computed. Cross-multiplied
 * BigInts instead: a float comparison here is a consensus bug whose only
 * symptom is two nodes disagreeing when their scores are close, which is the
 * worst failure profile there is - rare, unreproducible, and load-dependent.
 */
/**
 * HOW MANY A ROLE DRAWS (§5A.7 reserve seats, RULED 2026-09-28): more nodes than it seats, so a drawn node that
 * is offline when its round comes is replaced - two reserves over the seats, capped where two seatings could stop sharing a
 * signer (`2 x threshold > drawn`): 9 for 7 seats (threshold 5), 3 for 2 (threshold 2). The census may hold fewer.
 */
/**
 * THE ROLE A DRAW IS TICKETED ON: its own, and for a v2 round (2026.0.2) the settlement pool's for both - one
 * ordered list, so the seats of both roles are one set and the round's signer nodes are those 7.
 */
export const drawRoleOf = (contract, role) => (namesNoDraw(contract) ? 'settlement' : role);

export function drawnForRole(contract, role) {
  const slots = slotsForRole(contract, role);
  if (!Number.isInteger(slots)) return undefined;
  const t = slots === 7 ? 5 : slots === 2 ? 2 : Math.floor(slots / 2) + 1;
  return Math.min(slots + 2, 2 * t - 1);
}

/** Whether a round's draw counts only node-signed census entries (kanban #3743): protocol 2026.0.34 or later. */
export const SIGNED_DRAW_VERSION = 34;
export const drawsSignedOnly = (contract) => { const v = Number(contract && contract.protocolVersion); return Number.isInteger(v) && v >= SIGNED_DRAW_VERSION; };

export function selectCommittee({ entries, contract, role, exclude, committeeSeed, count }) {
  // EVERY NUMBER THAT DECIDES THE COMMITTEE COMES OFF THE CONTRACT.
  //
  // All three used to be arguments. Section 6 on the slot counts: "echoed for
  // readability; MUST equal genesis_parameters... A contract disagreeing with
  // the network it names is invalid, NOT A SMALLER COMMITTEE." Nobody had to
  // forge a census to shrink one - a smaller `slots` did it. And the seed
  // decides who wins the tickets, while `bondMin` normalises the weights, so a
  // caller free to choose either chose the committee as surely as the seed.
  const slots = slotsForRole(contract, role);
  if (!Number.isInteger(slots))
    throw new Error(`that round names no committee size for ${role}`);
  // THE SEED IS THE BEACON'S, AND IT IS AN ARGUMENT.
  //
  // It used to be read off `contract.committeeSeed` - thirty-two bytes the
  // round's AUTHOR wrote - so the lottery was a function of a value the
  // creator chose. Measured on a fixed census of eight bonded nodes with two
  // slots: 34 offline candidate seeds were enough to assign a chosen pair, and
  // since the assigned set became the only trusted list that is the whole
  // committee. That is v4.4's grinding attack, which 5A.5 exists to close:
  //
  //   committee_seed = H(census_root_gv || census_root_settle
  //                      || round_id || round_randomness)
  //
  // and the spec's Round Contract (v4.6.2) carries `randomness_rule`,
  // `committee_time` and `entry_open_time` - and NO
  // committee seed, because a contract cannot name one: `round_id` hashes the
  // contract, so a contract carrying the seed derived from its own id has no
  // fixed point. Measured, six iterations, never equal.
  //
  // So the caller brings the seed its beacon produced. No fallback to the
  // field: a caller with no beacon gets a refusal, because "I have no
  // randomness" and "the committee is whatever the contract says" must never
  // be the same answer.
  if (!(committeeSeed instanceof Uint8Array) || committeeSeed.length !== 32)
    throw new Error('a committee is drawn on the seed its beacon produced, not on one a contract names');
  // A POSITIVE FLOOR, because the weight is bond/floor and a floor of zero is
  // not a small floor - it is a division by zero, and `weightOf` threw from
  // underneath here rather than this answering. It is also the thing 5A.3
  // warns about: a floor of nothing makes identity free, "the flaw that made
  // v4.4 unsafe".
  if (typeof contract.bondMinSats !== 'bigint' || contract.bondMinSats <= 0n)
    throw new Error('that round names no positive bond floor to weigh against');
  // A ROLE'S OWN FLOOR, WHERE THE CONTRACT NAMES ITS RULES (§6 bond_min per rolerules.js): the role's floor weighs and
  // admits; one draw for both roles (a v2 round) takes the higher. A contract naming no rules: its bond_min, as before.
  // census.js drawFloorSats: the floor meetsCensusMinimum counts at below is this one (kanban #3571).
  const bondMin = drawFloorSats(contract, role);

  // AND THE CENSUS HAS TO BE BIG ENOUGH TO HOLD A ROUND AT ALL.
  //
  // Without this the function ended in `slice(0, slots)`, so a census with one
  // eligible node and a contract naming two slots gave back a COMMITTEE OF
  // ONE - silently, with no refusal anywhere - which is the thing section 13
  // exists to prevent arriving through the front door. `census_min_nodes` is
  // the network's own answer to "too small", and on all three networks it is
  // at least the slot count, so meeting it also means there are enough nodes
  // to fill the signer nodes.
  //
  // BEFORE EXCLUSIONS, on purpose: `exclude` is for a re-draw, and excluding a
  // node does not unbond it. What is measured here is the census, not the
  // attempt.
  const enough = meetsCensusMinimum(entries, contract, role);
  if (!enough.ok) throw new Error(enough.why);

  // NO OUTPOINT KEY BUILT WHEN NOTHING IS EXCLUDED (kanban #5169, GC 21 % of a seat, #5163 profile A: toHex under selectCommittee 14 % self): every
  // draw hexed every entry's txid only to test it against an empty set. A re-draw with exclusions reads as before.
  const excluded = exclude && exclude.length ? new Set(exclude.map((e) => outpointKey(e))) : null;

  // ONE NODE KEY, ONE SEAT (RULED 2026-09-30, after testnet4 round 5eaa0966: a census still holding extra bond
  // rows under two node keys seated node 7 and node 4 twice in the game pool and node 2 twice in settlement, and the
  // stake's handout could not be dealt - "two signer nodes of that handout are one key"). A node key is drawn at most
  // once: all its bonds for the role count as ONE entry - their sats summed into its weight, its ticket drawn on its
  // lowest outpoint - so extra bond rows under one key never fill two seats. An outpoint excluded for a re-draw
  // excludes its key.
  const keyOf = (e) => toHex(e.pubkey);
  const out = excluded ? new Set(entries.filter((e) => excluded.has(outpointKey(e))).map(keyOf)) : null;
  const signedOnly = drawsSignedOnly(contract);
  const byKey = new Map();
  for (const e of entries) {
    // the role, and for game/verify the round's game hosted (census.js eligibleFor)
    // ONE DRAW FOR BOTH ROLES (2026.0.2): a v2 round's node serves both, so it is eligible for both
    if (!drawEligible(e, contract, role)) continue;
    // ONE HEX KEY PER ENTRY (kanban #5169): it was built up to four times (out, get, set) - the same string each time
    const key = keyOf(e);
    if (out && out.has(key)) continue;
    // ONLY THE NODE'S OWN BONDS DRAW IT (kanban #3743, RULED 2026-11-26 on the PR #95 question, protocol 34): a stranger's bond to a node's
    // key (census nodeSigned false) set the key's ticket from the stranger's outpoint and added its sats to the key's weight, so a stranger
    // could grind whether a node is drawn. From 34 an entry its node did not sign is no part of the draw; below 34 the draw is as before
    if (signedOnly && e.nodeSigned === false) continue;
    const had = byKey.get(key);
    const signed = e.nodeSigned !== false ? e : null;
    if (!had) { byKey.set(key, { entry: e, bondSats: e.bondSats, signed }); continue; }
    had.bondSats += e.bondSats;
    if (compareEntries(e, had.entry) < 0) had.entry = e;
    if (signed && (!had.signed || compareEntries(signed, had.signed) < 0)) had.signed = signed;
  }
  // THE DRAWN ENTRY SPEAKS FOR ITS NODE ONLY IF ITS NODE SIGNED IT (kanban #3743, audit census-a8-2-1, a gap in #3348/#3364): a stranger's own
  // bond to a node's key under another operator id stands in the census with the stranger's unsigned body (census.js `nodeSigned` false), and
  // ground to sort first it was the key's drawn entry - every seat dialed the stranger's endpoint for the drawn node. The ticket and the order
  // are still the key's lowest outpoint's, so who is drawn does not change; what is handed back for the key is its lowest entry whose body the
  // node signed (an entry without the mark counts as signed, as before), and the unsigned one only when the key has no other.
  // FEWER NODE KEYS THAN SEATS: each key once, as each entry was once before - never a key twice to fill a seat. The
  // census minimum above is what refuses a census too small to hold a round (roster.test pins the smaller honest answer).

  const scored = [...byKey.values()].filter(({ bondSats }) => bondSats >= bondMin).map(({ entry, bondSats, signed }) => ({
    entry,
    signed,
    ticket: ticketFor(committeeSeed, entry, drawRoleOf(contract, role)),
    weight: weightOf(bondSats, bondMin),
  }));

  scored.sort((a, b) => {
    const left = a.ticket * b.weight;
    const right = b.ticket * a.weight;
    if (left < right) return -1;
    if (left > right) return 1;
    // A tie is astronomically unlikely and must still be decided the same way
    // everywhere, so it falls back to the census order.
    return compareEntries(a.entry, b.entry);
  });

  // `count` is the reserve draw (drawCommittee, §5A.7): the same order, more of it
  return scored.slice(0, Number.isInteger(count) ? count : slots).map((s) => s.signed || s.entry);
}

/** THE DRAW (§5A.7): the role's `drawnForRole` lowest scores, in score order - of whom at most `slots` are seated. */
export const drawCommittee = (args) => selectCommittee({ ...args, count: drawnForRole(args.contract, args.role) });

export const outpointKey = (e) => `${toHex(e.txid.subarray(0, 32))}:${e.vout}`;

/**
 * A ROUND'S ATTESTORS (kanban #630, protocol 21): ATTESTORS_DRAWN node keys of its census, drawn as its committees are (one key one
 * seat, weighed by bond) but on their own seed - H("ARENA/v1/AttestorDraw" || committee seed) - so every node draws the same seven from
 * the round's beacon, before the round, and not the settlement committee. An outcome stands with ATTEST_DRAW_THRESHOLD of them.
 */
export const ATTESTORS_DRAWN = 7;
export const ATTEST_DRAW_THRESHOLD = 5;
export function drawAttestors({ entries, contract, committeeSeed }) {
  if (!(committeeSeed instanceof Uint8Array) || committeeSeed.length !== 32)
    throw new Error('a round\'s attestors are drawn on the seed its beacon produced');
  return selectCommittee({ entries, contract, role: 'settlement', committeeSeed: taggedHash(TAG.attestorDraw, committeeSeed), count: ATTESTORS_DRAWN });
}

/** panel_seed(r) = tagged_hash("ARENA/v1/SlashPanel", committee_seed(r)) (5A.3B). */
export function panelSeed(committeeSeed) {
  if (!(committeeSeed instanceof Uint8Array) || committeeSeed.length !== 32)
    throw new Error('a round\'s panels are drawn on the seed its beacon produced');
  return taggedHash(TAG.slashPanel, committeeSeed);
}

/** The roles a round draws for: all of each role's draw is out of the panels, reserves too. */
const PANEL_LEAVES_OUT = ['game', 'settlement'];

/**
 * A ROUND'S TWO SLASH PANELS (5A.3B "Who is responsible for a round"): the 5A.6 selection over the round's census on panel_seed(r), less every node drawn for any role of the round
 * (all 9 per role, 5A.7). What is left is E; n = min(7, floor(|E| / 2)), t = floor(2n / 3) + 1, panel A the first n of the order, panel B the next n. Pure, and nothing is taken in:
 * a panel is a function of the chain and the round (RULED 2026-11-02, kanban #1053), so neither a manifest a seat may not hold nor a player who enters later moves it. A player's own
 * node or an attestor can sit on a panel: a panel only checks a proof, and the census key has already started it.
 *
 * Drawn as `drawAttestors` is, on the settlement ticket: 5A.6 draws per role and the spec names none for a panel.
 *
 * A SMALL CENSUS IS NOT A REFUSAL (RULED 2026-11-02, kanban #1021): n shrinks with E, and under 3 the answer is no panels, n = 0: the hold
 * output then has no release leaf and a slash pays at the fallback. Only a round that cannot be drawn at all answers ok: false.
 * Answers { ok: true, n, t, panelA, panelB, order, eligible } of census entries, or { ok: false, why }.
 */
export function drawPanels({ entries, contract, committeeSeed }) {
  try {
    const out = new Set();
    for (const role of PANEL_LEAVES_OUT)
      for (const e of drawCommittee({ entries, contract, role, committeeSeed })) out.add(toHex(e.pubkey));
    return panelsOf({ entries, contract, seed: panelSeed(committeeSeed), out });
  } catch (e) { return { ok: false, why: `the panels cannot be drawn: ${e.message}` }; }
}

function panelsOf({ entries, contract, seed, out }) {
  const rest = selectCommittee({ entries, contract, role: 'settlement', committeeSeed: seed, count: entries.length,
    exclude: entries.filter((e) => out.has(toHex(e.pubkey))) });
  const n = panelSeats(rest.length);
  return { ok: true, n, t: n ? panelThreshold(n) : 0, eligible: rest.length, panelA: rest.slice(0, n), panelB: rest.slice(n, 2 * n), order: rest.slice(0, 2 * n) };
}
