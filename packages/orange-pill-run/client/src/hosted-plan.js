// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN AS A HOSTED CLIENT, ITS PURE PARTS (kanban #3991 part 2, #3926 step 6, spec §25A.8, §25B): what the hosted client at a node's
// own address decides without a screen - the run's clock, how the run is cut into signed batches and marks, which level the seats agree on,
// whether the entry the seats hold is the one handed over, and the day's board as rows. The screen (hosted-run.js) and the tests use these.
//
// THE RUN'S CLOCK (the day round of #3990, ruling 12010 item 3): an entry's run is its own - tick 0 of the run is the round's tick `joinTick`,
// tick t falls due at start + msForTicks(joinTick + t). A seat takes no batch before its last tick fell due, so the client steps tick t only
// once it is due (plus LAG_MS, the seats' clocks a little behind the player's) and never ahead: the run is played in the round's real time.
//
// THE WIRE, AS THE DEVNET'S PLAYER SENDS IT (packages/arena-node/tools/devnet.mjs play-day, measured 7 of 7 on #3990): a first batch of
// ticks 0..59 with a mark at 60, then batches of 600, and a last batch with the run's last mark at the tick the run ended. Each batch chains
// to the one before (its previousHash the batch id before it, GENESIS first), each mark names the batch chain's head and the mark before it.
import { msForTicks } from "../../../arena-protocol/src/tick.js";
import { signBatch, batchId } from "../../../arena-protocol/src/batch.js";
import { peerAnswer } from "../../../arena-protocol/src/peer-answer.js";
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from "../../../arena-protocol/src/checkpoint.js";

/** The first mark comes at run tick 60 (play-day's), the batches after it carry 600 ticks each. */
export const FIRST_MARK = 60;
export const BATCH_TICKS = 600;
/** How far behind the round's own clock the client steps a tick: a seat whose clock runs a little late still finds every batch due. */
export const LAG_MS = 400;
/** The batches before a run's end: [from, to) of run ticks, in order. A run of `steps` ticks ends with a batch ending at `steps`. */
export function cutsOf(steps) {
  const out = [];
  for (let from = 0; from < steps;) { const to = from === 0 ? Math.min(FIRST_MARK, steps) : Math.min(steps, from + BATCH_TICKS); out.push([from, to]); from = to; }
  return out;
}
/** The end of the batch that run tick `from` opens (the run not over): the first batch ends at FIRST_MARK, the others BATCH_TICKS on. */
export const batchEnd = (from) => (from === 0 ? FIRST_MARK : from + BATCH_TICKS);
/** Whether a batch [from, to) of a run that is `over` (or not) carries a mark: at FIRST_MARK, and at the run's last tick. */
export const marksAt = (to, steps, over) => to === FIRST_MARK || (over && to === steps);
/** The ms (Number, since the epoch) at which run tick `t` of an entry joining at `joinTick` of a round started at `startMs` falls due. */
export function dueMs(startMs, joinTick, t) { return Number(BigInt(startMs) + msForTicks(BigInt(joinTick + t)).ms); }
/** The run ticks due by `nowMs` (each stepped once it is due plus LAG_MS): 0 before the join, at most `runTicks`. */
export function ticksDue(startMs, joinTick, nowMs, runTicks, lagMs = LAG_MS) {
  const since = Number(nowMs) - lagMs - dueMs(startMs, joinTick, 0);
  if (since < 0) return 0;
  // the step count is the first t not yet due; msForTicks is the exact clock, the division only a first guess
  let t = Math.floor(since / (34125 / 2048));
  while (t > 0 && dueMs(startMs, joinTick, t) + lagMs > Number(nowMs)) t--;
  while (t < runTicks && dueMs(startMs, joinTick, t + 1) + lagMs <= Number(nowMs)) t++;
  return Math.min(runTicks, t + 1);
}

/**
 * ONE BATCH AND ITS MARK, SIGNED: `ticks` the jump of each tick of [from, to) (1 held, 0 not), the run's own previous batch id (`prev`,
 * GENESIS first) and mark id (`prevMark`, NO_PREVIOUS first), `stateHash` (hex) the core's state after `to` ticks when this batch carries a
 * mark, `sign(bytes)` the session key's Ed25519 signature (async). -> { msgs: [signed batch, signed mark?], prev, prevMark }
 */
export async function batchMessages({ roundId, entryId, joinTick, from, to, ticks, prev, prevMark, stateHash = null, sessionPubkey, sign }) {
  if (ticks.length !== to - from) throw new Error("a batch carries one input per tick");
  const b = { roundId, entryId, previousHash: prev, firstTick: joinTick + from, ticks: ticks.map((j) => [j ? 1 : 0, 0, 0, 0, 0]), liquidations: [], loads: [] };
  const msgs = [await signBatch(b, sign)];
  const head = batchId(b);
  let mark = prevMark;
  if (stateHash) {
    const m = { roundId, entryId, tick: joinTick + to, stateHash: hexBytes(stateHash), inputChainHash: head, previousHash: prevMark, sessionPubkey };
    msgs.push(joinSigned(encodeCheckpoint(m), await sign(checkpointId(m))));
    mark = checkpointId(m);
  }
  return { msgs, prev: head, prevMark: mark };
}
/** NO_PREVIOUS, for the first mark of a run. */
export const FIRST_PREVIOUS_MARK = NO_PREVIOUS;

const hexBytes = (h) => { const s = String(h); const out = new Uint8Array(s.length / 2); for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16); return out; };
const hexOf = (b) => Array.from(b || [], (x) => x.toString(16).padStart(2, "0")).join("");

/**
 * THE LEVEL THE SEATS AGREE ON: `boards` the seats' GET /day-board answers (null for one that did not answer). The level most seats name
 * (seed, level hash and candles), once at least `needed` seats name it - else null with the reason. -> { ok, level, seats } | { ok: false, why }
 */
export function agreedLevel(boards, needed) {
  const groups = new Map();
  for (const b of boards || []) {
    const l = b && b.level;
    if (!l || !Array.isArray(l.candles) || !Number.isSafeInteger(l.seed)) continue;
    const k = JSON.stringify([l.seed, String(l.levelHash || ""), l.candles]);
    const g = groups.get(k) || { level: l, seats: 0 }; g.seats++; groups.set(k, g);
  }
  const best = [...groups.values()].sort((a, b) => b.seats - a.seats)[0];
  if (!best) return { ok: false, why: "no node of the round holds the day's level yet" };
  if (best.seats < needed) return { ok: false, why: `only ${best.seats} of the round's nodes name the same level, ${needed} are needed` };
  return { ok: true, level: best.level, seats: best.seats };
}
/**
 * THE LEVEL READ OVER PASSES, ANSWERS KEPT (kanban #5528, owner playtest 2026-12-18 ~14:45Z: "only 4 of the round's nodes name the same level, 5 are
 * needed - asking again" while 3 of 7 committee seats stalled 4-16 s under load): each pass asked every seat with a 6 s limit and counted only
 * that pass's answers, so a slow seat that answered in one pass and missed the next never added up with the others. Now each seat's last answer
 * with a level is kept across passes (a node - its board's `node` - counted once, whatever address it answered at), and a pass asks only the
 * seats that do not yet name the leading level. `ask(seats)` -> their answers in order (null: no answer); `wait(ms)`; `onShort(why)` per short
 * pass. -> agreedLevel's answer, with `boards` (one per seat, as kept)
 */
export async function readAgreedLevel({ seats, ask, needed, passes = 24, pauseMs = 5000, wait = (ms) => new Promise((r) => setTimeout(r, ms)), onShort = () => {} }) {
  const kept = new Map();
  const levelKey = (b) => (b && b.level && Array.isArray(b.level.candles) && Number.isSafeInteger(b.level.seed) ? JSON.stringify([b.level.seed, String(b.level.levelHash || ""), b.level.candles]) : null);
  const union = () => {
    const nodes = new Set(), out = [];
    for (const s of seats) {
      const b = kept.get(s) || null, n = b && typeof b.node === "string" ? b.node.toLowerCase() : null;
      if (b && n) { if (nodes.has(n)) { out.push(null); continue; } nodes.add(n); }
      out.push(b);
    }
    return out;
  };
  let lv = { ok: false, why: "not read" }, bs = seats.map(() => null);
  for (let n = 0; n < passes; n++) {
    const leader = (() => { const c = new Map(); for (const b of union()) { const k = levelKey(b); if (k) c.set(k, (c.get(k) || 0) + 1); } return [...c].sort((a, b) => b[1] - a[1])[0]; })();
    const left = seats.filter((s) => !leader || levelKey(kept.get(s)) !== leader[0]);
    const got = left.length ? await ask(left) : [];
    left.forEach((s, i) => { const b = peerAnswer(got[i]); if (b && (levelKey(b) || !kept.has(s))) kept.set(s, b); });
    bs = union();
    lv = agreedLevel(bs, needed);
    if (lv.ok) break;
    if (n + 1 < passes) { onShort(lv.why); await wait(pauseMs); }
  }
  return { ...lv, boards: bs };
}
/**
 * THE DAY'S BOARD THE SEATS AGREE ON (kanban #4597): the client painted the board, its `final` flag and the player's rank from the FIRST seat
 * whose unsigned GET /day-board carried `boards` (at the day's end the first that said `final`) - one seat of 7 answering the agreed level and
 * run with 98 invented rows ahead of the player and final: true showed every player a forged final board and rank 99. Now a board is shown
 * only when at least `needed` seats name it identically (its final flag and every row of both lists), as agreedLevel does for the level;
 * else nothing is shown and the reason is given. -> { ok, board, seats } | { ok: false, why }
 */
export function agreedBoard(boards, needed) {
  const rowKey = (r) => (r && typeof r === "object" ? [r.rank, String(r.player || ""), Number(r.score) || 0, r.outcome || null, String(r.entryId || "")] : null);
  const groups = new Map();
  for (const b of boards || []) {
    const bb = b && b.boards;
    if (!bb || typeof bb !== "object" || !Array.isArray(bb.players || [])) continue;
    const auto = Array.isArray(bb.automated) ? bb.automated : [];
    const k = JSON.stringify([b.final === true, (bb.players || []).map(rowKey), auto.map(rowKey)]);
    const g = groups.get(k) || { board: b, seats: 0 }; g.seats++; groups.set(k, g);
  }
  const best = [...groups.values()].sort((a, b) => b.seats - a.seats)[0];
  if (!best) return { ok: false, why: "no node of the round holds today's board yet" };
  if (best.seats < needed) return { ok: false, why: `only ${best.seats} of the round's nodes name the same board, ${needed} are needed` };
  return { ok: true, board: best.board, seats: best.seats };
}
/** The core's candles (dollars) from the board's (cents), as arena-protocol day-level.js coreCandles. */
export const coreCandles = (cents) => cents.map(([t, ...p]) => [t, ...p.map((c) => c / 100)]);

/** Whether the entry the seats hold is the one handed over: null, or why not. `C` the client library (entryId, toHex). */
export function entryRefusal(entry, h, sessionPubHex, C) {
  if (!entry) return "no node of the round holds the entry your login page made";
  if (C.toHex(C.entryId(entry)) !== h.entry) return "the entry the nodes hold is not the one handed over";
  if (C.toHex(entry.roundId) !== h.round) return "that entry is for another round";
  if (C.toHex(entry.sessionPubkey) !== sessionPubHex) return "that entry names another session key than the one handed over";
  if (!Number.isInteger(entry.joinTick) || entry.joinTick < 0) return "that entry names no join tick";
  return null;
}

/**
 * THE DAY'S BOARD AS ROWS: the players' board (or the automated one) of a seat's GET /day-board, the top `top` rows and this player's own
 * best row below them when it is not among them. `me` this player's key (hex). -> { rows: [{ rank, player, score, outcome, me }], own }
 */
export function boardRows(board, me, { top = 10, automated = false } = {}) {
  // kanban #4700: a seat's unsigned answer may name its lists as anything; a non-array list, or a row that is no object, counts as none
  const raw = board && board.boards && (automated ? board.boards.automated : board.boards.players);
  const list = Array.isArray(raw) ? raw.filter((r) => r && typeof r === "object") : [];
  const mine = String(me || "").toLowerCase();
  const row = (r) => ({ rank: r.rank, player: String(r.player || ""), score: Number(r.score) || 0, outcome: r.outcome || null, me: String(r.player || "").toLowerCase() === mine });
  const rows = list.slice(0, top).map(row);
  const ownAt = list.findIndex((r) => String(r.player || "").toLowerCase() === mine);
  return { rows, own: ownAt >= top ? row(list[ownAt]) : null };
}
/** This entry's run as a seat's board lists it (`runs`), or null. */
// kanban #4700: one seat answering `runs` as a non-array (or with null rows) threw here and stopped finish() for every player; such a
// seat now counts as one that does not list the run
export const runOf = (board, entryHex) => (board && Array.isArray(board.runs) ? board.runs : []).find((r) => r && typeof r === "object" && r.entryId === entryHex) || null;

/** m:ss of a duration in ms, never below 0. */
export function clock(ms) { const s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }

/**
 * THE RUN AS THIS TAB KEEPS IT (a reload goes on): the presses of the ticks already SIGNED ([down, up) run ticks), the chain's heads after
 * them, and the signed messages of the cuts not yet reported as delivered (`pending`: [{ from, to, mark, msgs }], the exact bytes).
 * WRITTEN AHEAD (kanban #4773): the run was kept only once a cut was reported delivered, so a tab that died between signing a cut and that
 * report (a reload, the OS killing the tab; minutes when seats are silent) came back without it, played those ticks again as no input and
 * signed a SECOND batch on the same previousHash and a second mark at the same tick - a §13B equivocation proof, the entry FORFEIT. Now the
 * cut is kept with its signed bytes before its first message leaves; after a reload those bytes are sent again, never signed again.
 * Ticks played but not yet signed are not kept - after a reload they are played again as no input, and nothing of them was ever sent.
 * A record without `pending` (kept before #4773) reads as one with none.
 */
const PENDING_MAX = 256, PENDING_MSG_HEX_MAX = 2 * 256 * 1024;
export function keptRun(presses, sentTo, prev, prevMark, receipts, pending = []) {
  return { v: 1, presses: presses.map(([a, b]) => [a, b]), sentTo, prev: hexOf(prev), prevMark: hexOf(prevMark), receipts: receipts | 0,
    pending: pending.map((p) => ({ from: p.from, to: p.to, mark: !!p.mark, msgs: p.msgs.map(hexOf) })) };
}
/** The jump of run tick `t` from kept presses. */
export const heldAt = (presses, t) => presses.some(([a, b]) => a <= t && t < b);
/** A kept run read back, or null when it is not one. */
export function readKept(k) {
  if (!k || k.v !== 1 || !Array.isArray(k.presses) || !Number.isInteger(k.sentTo) || !/^[0-9a-f]{64}$/.test(k.prev) || !/^[0-9a-f]{64}$/.test(k.prevMark)) return null;
  if (!k.presses.every((p) => Array.isArray(p) && p.length === 2 && Number.isInteger(p[0]) && Number.isInteger(p[1]) && p[0] < p[1] && p[1] <= k.sentTo)) return null;
  const pending = k.pending === undefined ? [] : k.pending;
  if (!Array.isArray(pending) || pending.length > PENDING_MAX || !pending.every((p) => p && Number.isInteger(p.from) && Number.isInteger(p.to) && p.from >= 0 && p.from < p.to
    && p.to <= k.sentTo && Array.isArray(p.msgs) && p.msgs.length >= 1 && p.msgs.length <= 2
    && p.msgs.every((m) => typeof m === "string" && m.length <= PENDING_MSG_HEX_MAX && m.length % 2 === 0 && /^[0-9a-f]+$/.test(m)))) return null;
  return { presses: k.presses, sentTo: k.sentTo, prev: hexBytes(k.prev), prevMark: hexBytes(k.prevMark), receipts: Number(k.receipts) || 0,
    pending: pending.map((p) => ({ from: p.from, to: p.to, mark: !!p.mark, msgs: p.msgs.map(hexBytes) })) };
}
