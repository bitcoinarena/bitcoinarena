// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAY ROUND (§25A.8; ruling 12010 on kanban #3986, ruling 12050 on #3987; kanban #3990, step 5 of #3926): a round shape of its own,
// named by a game's duty template (manifest-info.js DUTY_KIND.DAY), first used by Orange Pill Run. Everything not said here is as for any
// replayed round. What is a day round and what it allows, from the round's contract and its game's signed manifest alone, so every seat
// and every page decides the same:
//
//   WHICH ROUND (item 1, 6, 13). A round of a game whose manifest names a DAY shape, written at protocol 40 or later, free (stake 0), its
//     run blockTicks = the shape's runTicks, starting at 00:00:00 UTC of its day, its entry close round_end - (run_ticks x tick_ms +
//     2 x start_deadline), so that roundEndMs (first-mark.js) - every seat's close - is start + 86,400 s exactly. A round of such a game that
//     does not fit the shape is refused by name: one shape, one reading. (A regtest network may run a shorter day that divides 86,400 s -
//     a devnet's "day" - and nothing else differs. A testnet4 round may be a LATE DAY, kanban #4911: from a whole hour to the next UTC
//     midnight, lateDayFits.)
//   THE LEVEL (item 2). Entries open at start + entry_open_after_s; the day-level gate (arena-node day-level.js) adds "and only once the seat
//     holds the attested level"; VOID with none by start + 3,600 s.
//   A PAID DAY ROUND (kanban #5125, ruling 14997; protocol PAID_DAY_VERSION = 42): a template naming stakes [100] makes a round that stakes
//     100 sat a player a day - attempt 0 carries the stake, later attempts none; its pot, split and refunds are day-pot.js's.
//   THE ENTRY IS ONE ATTEMPT (item 3). An entry names its attempt index 0..attempts-1 (contracts.js `attempt`); a seat refuses an index out
//     of range or one the player (identity key) already holds in the round.
//   THE RUN CLOCK IS THE ENTRY'S OWN (item 4). join_tick is the round's ticks gone at the join; the run is run_ticks from it: ticks join_tick
//     .. join_tick + run_ticks - 1 (dayLastTick), each due at start + t x tick_ms - so a run is played in real time, and the late-start and
//     mark-lag rules hold as they stand.
//   ONE RUN AT A TIME (item 5). A player's next entry is taken only with a join tick at or after the end tick of his previous entry.
//   LAST ENTRY (item 6). A new entry at or after entry_close is refused.
//   THE BOARD (items 7, 8; ruling 12050 Q1). During the day each seat replays every run that has ended and shows its outcome and score as
//     PROVISIONAL; from round_end the round's signed results. The ranking is derived, never signed: each player's best entry by score, ties
//     by the earlier end tick, then the lower entry id - taken separately over the players' board and the automated board (an entry that
//     declared itself a bot, or whose core's bot score is above the core's hold line).
//   HOSTING (item 11). The hoster rank is per entry: ascending H("ARENA/v1/Hoster" || round_id || entry_id || node_pubkey).
import { DUTY_KIND } from './manifest-info.js';
import { roundEndMs, startDeadlineOf } from './first-mark.js';
import { msForTicks, ticksForMs } from './tick.js';
import { TWO_ZERO_VERSION, PAID_DAY_VERSION, runsPaidDay, networkOf } from './constants.js';
import { sha256, toHex } from './hash.js';
import { levelDayOf } from './day-level.js';

/** The day: 86,400 s (item 12: "the day length is fixed"). */
export const DAY_ROUND_MS = 86400000n;
/** No attested level by start + 3,600 s: VOID (item 2). */
export const DAY_VOID_AFTER_MS = 3600000n;
/** The hoster tag of §25B (per entry for a day round, item 11). */
export const HOSTER_TAG = 'ARENA/v1/Hoster';

const refuse = (why) => ({ ok: false, why });

/** The game's DAY duty shape, or null when its manifest names none. */
export function dayShapeOf(manifest) {
  const duty = manifest && Array.isArray(manifest.duty) ? manifest.duty : [];
  return duty.find((s) => s && s.kind === DUTY_KIND.DAY) || null;
}

/** May a network run a day of `dayMs`? 86,400 s everywhere; a regtest network also any whole number of minutes, at least 1,800 s, that divides it (kanban #3990 ruling 12090 Q5). */
export function dayLengthFits(networkId, dayMs) {
  const ms = BigInt(dayMs);
  if (ms === DAY_ROUND_MS) return true;
  let net = null; try { net = networkOf(networkId); } catch { net = null; }
  return net === 'regtest' && ms >= 1800000n && ms < DAY_ROUND_MS && ms % 60000n === 0n && DAY_ROUND_MS % ms === 0n;
}

/**
 * A TESTNET4 LATE DAY (kanban #4911, owner decision 2026-12-14 ~10:55Z: "Mach es dass es heute läuft"): on testnet4 only, a day round may start later
 * than 00:00 UTC - on a whole hour - and run to the next UTC midnight, 1 h to 24 h long, so a day whose round could not be played still gets one
 * for what is left of it. Everything else is the day round's: its entry close round_end - (run_ticks x tick_ms + 2 x start_deadline), its level
 * the UTC day before the day it runs in (levelDayOfRound), VOID with no level by start + 3,600 s. Mainnet and regtest: unchanged.
 */
export const LATE_DAY_STEP_MS = 3600000n;
export function lateDayFits(networkId, startMs, endMs) {
  let net = null; try { net = networkOf(networkId); } catch { net = null; }
  if (net !== 'testnet4') return false;
  const s = BigInt(startMs), e = BigInt(endMs), len = e - s;
  return e % DAY_ROUND_MS === 0n && s % LATE_DAY_STEP_MS === 0n && len >= LATE_DAY_STEP_MS && len < DAY_ROUND_MS;
}

/** The entry close of a day round starting at `startMs` and `dayMs` long, its run `runTicks` and its start deadline `deadlineTicks`. */
export function dayEntryCloseMs(startMs, { dayMs = DAY_ROUND_MS, runTicks, deadlineTicks }) {
  const span = msForTicks(BigInt(runTicks) + 2n * BigInt(deadlineTicks));
  return BigInt(startMs) + BigInt(dayMs) - span.ms - (span.exact ? 0n : 1n);
}

/**
 * IS THIS ROUND A DAY ROUND, AND WHAT ARE ITS TIMES? `manifest` the game's signed manifest (the one the round's game id names).
 *   null                    the game names no day shape: not a day round, nothing of this file applies
 *   { ok: true, day }       day: { startMs, endMs, dayMs, entryOpenMs, entryCloseMs, voidAfterMs, runTicks, attempts, levelValueId }
 *   { ok: false, why }      a round of a day-shaped game that is not its day round
 */
export function dayRoundOf(contract, manifest) {
  const shape = dayShapeOf(manifest);
  if (!shape) return null;
  if (!contract) return refuse('no round');
  if (!(Number(contract.protocolVersion) >= TWO_ZERO_VERSION)) return refuse(`a day round is a 2.0 round: protocol ${TWO_ZERO_VERSION} or later, not ${contract.protocolVersion}`);
  // kanban #5125 (ruling 14997): from PAID_DAY_VERSION a day round stakes its template's one stake (100 sat a player a day); below it, or
  // for a free template, it is free (stake 0) as before
  const shapeStakeMsat = Array.isArray(shape.stakesSat) && shape.stakesSat.length === 1 ? BigInt(shape.stakesSat[0]) * 1000n : 0n;
  const paid = shapeStakeMsat > 0n;
  if (paid && !runsPaidDay(contract.protocolVersion)) return refuse(`a paid day round is a round of protocol ${PAID_DAY_VERSION} or later, not ${contract.protocolVersion}`);
  if (!paid && contract.stakeMsat !== 0n) return refuse(`a day round is free (stake 0), not ${contract.stakeMsat} msat`);
  if (paid && contract.stakeMsat !== shapeStakeMsat) return refuse(`a paid day round stakes its template's ${shapeStakeMsat} msat, not ${contract.stakeMsat}`);
  if (contract.blockTicks !== shape.runTicks) return refuse(`a day round's run is its template's ${shape.runTicks} ticks, not ${contract.blockTicks}`);
  let endMs; try { endMs = roundEndMs(contract); } catch (e) { return refuse(e.message); }
  const startMs = BigInt(contract.startTimeMs), dayMs = endMs - startMs;
  // kanban #4911: a testnet4 late day - on a whole hour, to the next UTC midnight - is a day round too
  const late = lateDayFits(contract.networkId, startMs, endMs);
  if (!late && !dayLengthFits(contract.networkId, dayMs)) return refuse(`a day round is the UTC day: it ends 86,400 s after its start, this one ${dayMs} ms`);
  if (!late && startMs % dayMs !== 0n) return refuse(`a day round starts at 00:00:00 UTC of its day, not ${new Date(Number(startMs)).toISOString()}`);
  const deadlineTicks = startDeadlineOf(contract);
  if (BigInt(contract.entryCloseMs) !== dayEntryCloseMs(startMs, { dayMs, runTicks: shape.runTicks, deadlineTicks }))
    return refuse('a day round\'s entry closes at round_end - (run_ticks x tick_ms + 2 x start_deadline): every run it takes ends inside the day');
  const entryOpenMs = startMs + BigInt(shape.entryOpenAfterS) * 1000n;
  if (!(entryOpenMs < BigInt(contract.entryCloseMs))) return refuse('a day round\'s entries open before its entry close');
  return { ok: true, day: Object.freeze({ startMs, endMs, dayMs, late, entryOpenMs, entryCloseMs: BigInt(contract.entryCloseMs), voidAfterMs: startMs + DAY_VOID_AFTER_MS,
    runTicks: shape.runTicks, attempts: shape.attempts, deadlineTicks, levelValueId: shape.levelValueId, paid, stakeMsat: paid ? shapeStakeMsat : 0n }) };
}

/** The last tick an entry of a day round carries: its own run, from its join tick (item 4). */
export function dayLastTick(joinTick, runTicks) {
  if (!Number.isInteger(runTicks) || runTicks < 1) throw new Error('a day round\'s run is a whole number of ticks');
  if (!Number.isInteger(joinTick) || joinTick < 0) throw new Error('a join tick is a whole tick, not negative');
  return joinTick + runTicks - 1;
}

/** The round's ticks gone at `nowMs` (each tick t due at start + t x tick_ms); 0 before the start. */
export function ticksGone(startMs, nowMs) {
  const d = BigInt(nowMs) - BigInt(startMs);
  return d > 0n ? Number(ticksForMs(d).ticks) : 0;
}

/**
 * MAY THIS SEAT TAKE A NEW ENTRY OF A DAY ROUND NOW (items 3, 5, 6)? `day` from dayRoundOf; `entry` the entry contract (attempt, joinTick,
 * playerPubkey); `held` the player's entries this seat holds in the round ([{ attempt, joinTick }]); `nowMs` this seat's clock;
 * `slackMs` how far a join tick may lag the round's clock for the device and the post (the late-join slack). -> { ok } | { ok: false, why }
 * The level gate (item 2: "only once it holds the attested value") is the seat's (day-level.js entryOpen), asked beside this.
 */
export function dayEntryFits({ day, entry, held = [], nowMs, slackMs = 0n, accepted = false }) {
  const now = BigInt(nowMs);
  if (now < day.entryOpenMs) return refuse(`a day round takes entries from ${new Date(Number(day.entryOpenMs)).toISOString()} (start + its template's entry open); it is ${new Date(Number(now)).toISOString()}`);
  if (now >= day.entryCloseMs) return refuse(`that day round's last entry was before ${new Date(Number(day.entryCloseMs)).toISOString()}: a run taken now could not end inside the day`);
  const a = entry && entry.attempt;
  if (!Number.isInteger(a)) return refuse('an entry into a day round names its attempt index');
  if (a < 0 || a >= day.attempts) return refuse(`attempt ${a} is out of range: a player has ${day.attempts} attempts a day (0 to ${day.attempts - 1})`);
  if (held.some((h) => h.attempt === a)) return refuse(`that player already holds attempt ${a} of this day round`);
  if (held.length >= day.attempts) return refuse(`that player holds all ${day.attempts} attempts of this day round`);
  // A PAID DAY ROUND (kanban #5125 rule 1): one paid entry a player a day - attempt 0 stakes the round's stake, every later attempt nothing,
  // and only once the player holds his paid attempt 0 here
  if (day.paid) {
    const stake = entry.stakeMsat;
    if (a === 0 && stake !== day.stakeMsat) return refuse(`attempt 0 of a paid day round is the day's entry: it stakes ${day.stakeMsat} msat, not ${stake}`);
    if (a > 0 && !(stake === 0n && entry.feeMsat === 0n && entry.donationMsat === 0n))
      return refuse(`attempt ${a} of a paid day round stakes nothing: the day's ${day.stakeMsat} msat entry (attempt 0) covers all ${day.attempts} attempts`);
    // (a relayed entry the round accepted may come before its attempt 0: it is taken - the pot counts only a key's paid entry, day-pot.js)
    if (a > 0 && !accepted && !held.some((h) => h.attempt === 0)) return refuse('a later attempt of a paid day round is taken only once the player holds his paid attempt 0 (the day\'s entry)');
  }
  const join = entry.joinTick;
  if (!Number.isInteger(join) || join < 0) return refuse('that entry names no join tick');
  const gone = ticksGone(day.startMs, now - BigInt(slackMs) > day.startMs ? now - BigInt(slackMs) : day.startMs);
  if (join < gone) return refuse(`that entry joins at tick ${join}, and the round's clock is at ${gone}: a run starts where the round is`);
  // the run must end inside the day: its last tick before the entry close's tick (the bytes already say the latest entry; this holds the tick to it)
  const closeTick = ticksGone(day.startMs, day.entryCloseMs);
  if (join > closeTick) return refuse(`that entry joins at tick ${join}, after the round's last entry at tick ${closeTick}`);
  for (const h of held) {
    const ends = h.joinTick + day.runTicks;
    if (join < ends) return refuse(`one run at a time: that player's attempt ${h.attempt} runs to tick ${ends}, and this entry joins at ${join}`);
  }
  return { ok: true };
}

/**
 * THE DAY'S RANKING (item 8; ruling 12050 Q1), derived from the runs' replayed results, never signed. `runs`
 * [{ entryId (hex), player (hex), score, endTick, outcome, bot: { score } | null, declaredBot }]; `holdAbove` the core's bot hold line.
 * -> { players: [...], automated: [...] }: each player's best entry by score, ties by the earlier end tick, then the lower entry id, ranked
 * 1.. over each board apart. A run still going (no outcome) is not on a board.
 */
export function dayRanking(runs, { holdAbove = null } = {}) {
  const automatedOf = (r) => r.declaredBot === true || (Number.isFinite(holdAbove) && r.bot && Number(r.bot.score) > holdAbove);
  const better = (a, b) => (a.score !== b.score ? b.score - a.score : a.endTick !== b.endTick ? a.endTick - b.endTick : a.entryId < b.entryId ? -1 : a.entryId > b.entryId ? 1 : 0);
  const boards = { players: new Map(), automated: new Map() };
  for (const r of runs || []) {
    if (!r || !r.outcome || !Number.isFinite(r.score)) continue;
    const b = automatedOf(r) ? boards.automated : boards.players;
    const best = b.get(r.player);
    if (!best || better(r, best) < 0) b.set(r.player, r);
  }
  const ranked = (m) => [...m.values()].sort(better).map((r, i) => ({ rank: i + 1, player: r.player, entryId: r.entryId, score: r.score, endTick: r.endTick, outcome: r.outcome,
    botScore: r.bot ? r.bot.score : null, declaredBot: !!r.declaredBot }));
  return { players: ranked(boards.players), automated: ranked(boards.automated) };
}

/** The hoster order of one ENTRY of a day round (item 11): the nodes ascending by H(Hoster, round_id || entry_id || node_pubkey). */
export function dayHosterOrder(roundId, entryId, nodes) {
  const keyed = (nodes || []).map((n) => {
    const t = new TextEncoder().encode(HOSTER_TAG), b = new Uint8Array(t.length + 96);
    b.set(t, 0); b.set(roundId, t.length); b.set(entryId, t.length + 32); b.set(n, t.length + 64);
    return { node: n, rank: toHex(sha256(b)) };
  });
  return keyed.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0)).map((x) => x.node);
}

/**
 * THE DAY WHOSE CANDLES ARE THE LEVEL (item 2): the UTC day before the round's start (day-level.js levelDayOf), in unix seconds. A regtest
 * devnet's shorter day plays the UTC day before the one it falls in - the only day of 48 half-hour candles there is to read; so does a
 * testnet4 late day (kanban #4911): the UTC day before the one it runs in, the level of that day's 00:00 round.
 */
export function levelDayOfRound(day) {
  if (day.dayMs === DAY_ROUND_MS) return levelDayOf(day.startMs);
  return Number(day.startMs / DAY_ROUND_MS) * 86400 - 86400;
}
