// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A MARKET'S OUTCOME TAKEN LATE, ON PROOF (ruling 19718, kanban #7117). A seat that was down over a market's deadline saw no outcome and holds
// the market VOID; with three such seats of seven neither the settlement nor the refund reached its five signatures and the winner got nothing.
// Such a seat now asks the round's other settlement seats (GET /outcome-held) and takes the outcome when it is shown
//   - the attestation itself, checked here as any attestation is, and
//   - signed words (outcome-held.js) of faulty + 1 different settlement seats - 3 of 7 - that each held it before the deadline,
// while it signed no refund of the market, the market is not settled here, and every lock of it is more than LATE_EXPIRY_MARGIN_BLOCKS from its
// expiry. This file asks and counts; game-market.js takeLateOutcome changes the state, in one transaction.
import { schnorr } from './schnorr.js';
import { outcomeHeldId, outcomeNotHeldId } from '../../arena-protocol/src/outcome-held.js';
import { decodeAttestation, attestationBodyId } from '../../arena-protocol/src/attested.js';
import { decodeValueAttestation, valueAttestationBodyId, isValueAttestationBytes } from '../../arena-protocol/src/scalar.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { jsonUpTo } from './body-read.js';
import { DEADLINE_VOID_GRACE_MS, claimOf } from './game-market.js';

/** Nothing is taken late once a lock of the market is this close to its expiry (ruling 19718, point 4). */
export const LATE_EXPIRY_MARGIN_BLOCKS = 6;
const ANSWER_BYTES = 256 * 1024;
const ASK_MS = 2000;   // as the hand-on across the deadline asks (server.js outcomeTakenByPeer)
const AGAINST_MOST = 4;   // the contradicting attestations a seat hands on, and reads of one answer

const read = (bytes) => {
  const valued = isValueAttestationBytes(bytes);
  const a = valued ? decodeValueAttestation(bytes) : decodeAttestation(bytes);
  return { a, valued, raw: bytes, body: valued ? valueAttestationBodyId(a) : attestationBodyId(a), claim: claimOf(a) };
};

/**
 * WHEN THIS SEAT TOOK A HELD ATTESTATION ON ITS OWN CLOCK, or null when its row cannot say. `taken_ms` is that time; a row of an older tree has
 * none, and its received_ms is the seat's own unless it was handed on across the deadline - such a one was filed inside the grace before it.
 */
export function ownIntakeMs(row, deadlineMs) {
  if (row.taken_ms !== null && row.taken_ms !== undefined) return Number(row.taken_ms);
  const at = Number(row.received_ms);
  return at < Number(deadlineMs) - DEADLINE_VOID_GRACE_MS ? at : null;
}

/**
 * GET /outcome-held's answer: this seat's word on the outcome the market stands on here, if this seat itself took it before the deadline, and
 * every attestation of another outcome it holds. With no word to give it says so, signed too (`none`), once the deadline has passed. `state` marketStateOf's
 * answer, `rows` round.outcomeAttestations.
 */
export function outcomeHeldAnswer({ roundId, state, rows, deadlineMs, nowMs, key, sign }) {
  let held = null;
  const against = [];
  const stands = state.state === 'ATTESTED' || state.state === 'FINAL' ? claimOf(state) : null;
  for (const row of rows) {
    const x = read(new Uint8Array(row.bytes));
    if (x.claim !== stands) { if (against.length < AGAINST_MOST) against.push(toHex(x.raw)); continue; }
    const takenMs = ownIntakeMs(row, deadlineMs);
    if (takenMs === null || takenMs >= Number(deadlineMs) || (held && held.takenMs <= takenMs)) continue;
    held = { attestation: toHex(x.raw), takenMs, body: x.body };
  }
  if (held) {
    const { body, ...rest } = held;
    held = { ...rest, key: toHex(key), sig: toHex(sign(outcomeHeldId({ roundId, bodyId: body, takenMs: BigInt(rest.takenMs), deadlineMs: BigInt(deadlineMs) }))) };
  }
  const saidMs = Math.floor(Number(nowMs));
  const none = held || saidMs < Number(deadlineMs) ? null
    : { saidMs, key: toHex(key), sig: toHex(sign(outcomeNotHeldId({ roundId, deadlineMs: BigInt(deadlineMs), saidMs: BigInt(saidMs) }))) };
  return { round: toHex(roundId), deadlineMs: String(deadlineMs), held, none, against };
}

/**
 * THE PROOF OUT OF THE PEERS' ANSWERS: { ok, raw, a, valued, takenAtMs } or { ok: false, why }. `seats` the round's settlement seats' keys, `own` this
 * seat's (its own word never counts), `need` the different keys asked for, `stands(raw)` whether an attestation stands for the round. The time
 * is the need-th earliest of the words, so no faulty seats alone pull it earlier.
 */
export function lateProof({ roundId, deadlineMs, answers, seats, own, need, stands }) {
  const D = BigInt(deadlineMs), ownHex = toHex(own);
  const seatKeys = new Set(seats.map(toHex).filter((k) => k !== ownHex));
  const seen = new Map();   // attestation hex -> read, or null where it does not stand
  const standing = (hex) => {
    if (typeof hex !== 'string' || !/^([0-9a-f]{2})+$/.test(hex)) return null;
    if (!seen.has(hex)) { let x = null; try { x = read(fromHex(hex)); if (!stands(x)) x = null; } catch { x = null; } seen.set(hex, x); }
    return seen.get(hex);
  };
  const claims = new Set(), byBody = new Map();
  for (const o of answers) {
    if (!o || typeof o !== 'object') continue;
    for (const hex of (Array.isArray(o.against) ? o.against : []).slice(0, AGAINST_MOST)) { const x = standing(hex); if (x) claims.add(x.claim); }
    const h = o.held, x = h ? standing(h.attestation) : null;
    if (!x) continue;
    claims.add(x.claim);
    const key = String(h.key);
    if (!seatKeys.has(key) || !Number.isSafeInteger(h.takenMs) || h.takenMs < 0 || BigInt(h.takenMs) >= D) continue;
    let good = false;
    try { good = schnorr.verify(fromHex(String(h.sig)), outcomeHeldId({ roundId, bodyId: x.body, takenMs: BigInt(h.takenMs), deadlineMs: D }), fromHex(key)); } catch { good = false; }
    if (!good) continue;
    const b = toHex(x.body);
    if (!byBody.has(b)) byBody.set(b, { x, words: new Map() });
    const { words } = byBody.get(b);
    words.set(key, Math.max(h.takenMs, words.get(key) ?? 0));   // one key counts once, at the later time it named
  }
  if (claims.size > 1) return { ok: false, why: 'the seats hold standing attestations of different outcomes' };
  const got = [...byBody.values()].sort((p, q) => q.words.size - p.words.size)[0];
  if (!got || got.words.size < need) return { ok: false, why: `${got ? got.words.size : 0} of the ${need} settlement seats' signed words needed that it was held before the deadline` };
  return { ok: true, raw: got.x.raw, a: got.x.a, valued: got.x.valued, takenAtMs: [...got.words.values()].sort((p, q) => p - q)[need - 1] };
}

/** Every seat's GET /outcome-held for a round, at once; null for one that does not answer. */
export async function askOutcomeHeld(peers, roundId, fetcher = (u, o) => fetch(u, o)) {
  const bases = [...new Set(peers.map((p) => String(p).replace(/(?<!\/)\/+$/, '')))];
  return Promise.all(bases.map(async (base) => {
    try {
      const r = await fetcher(`${base}/outcome-held?round=${toHex(roundId)}`, { signal: AbortSignal.timeout(ASK_MS) });
      return r.ok ? await jsonUpTo(r, ANSWER_BYTES) : null;
    } catch { return null; }
  }));
}

/**
 * HOW MANY SEATS SAID THAT THEY CAN GIVE NO WORD: different keys of the round's settlement seats (never this seat's own), each by its signature over this
 * round and deadline, said at or after that deadline. Counted by key, so one seat at two addresses is one and an outside node none. A seat that is
 * silent, late, or answers anything else (a tree before this one has no such door: 404) has said nothing - it may hold the outcome; nor has one that
 * also gave a word it held.
 */
export function saidNotHeld(answers, { roundId, deadlineMs, seats, own }) {
  const D = BigInt(deadlineMs), ownHex = toHex(own), seatKeys = new Set(seats.map(toHex).filter((k) => k !== ownHex));
  const said = new Set(), gave = new Set();
  for (const o of answers) {
    if (!o || typeof o !== 'object') continue;
    if (o.held && typeof o.held === 'object') gave.add(String(o.held.key));
    const n = o.none, key = n && typeof n === 'object' ? String(n.key) : null;
    if (key === null || !seatKeys.has(key) || said.has(key) || !Number.isSafeInteger(n.saidMs) || BigInt(n.saidMs) < D) continue;
    try { if (schnorr.verify(fromHex(String(n.sig)), outcomeNotHeldId({ roundId, deadlineMs: D, saidMs: BigInt(n.saidMs) }), fromHex(key))) said.add(key); } catch { /* no answer */ }
  }
  return [...said].filter((k) => !gave.has(k)).length;
}

/** At most this many markets are asked for at once at this seat, by its sweep and its refund door together: one that no seat answers for takes ASK_MS. */
export const ASKS_AT_ONCE = 8;
/** A refund that waits for the seats' answers has them asked again at most this often. */
export const REFUND_ASK_PAUSE_MS = 1000;

/**
 * THE ASKING: which markets are due, one ask of a market at a time, a doubling wait between two. `candidates()` the round ids with stakes whose
 * market has no state here or a deadline VOID; `deadlineOf(rid)` its deadline (ms), Infinity for a round that never has one, null where this seat
 * cannot say yet (its game not hosted now); `ask(rid)` one whole ask: { taken } | { never: why, quiet? } (it can never be taken here) | { why, none? }
 * - `none`: so many seats said that they did not hold it that too few are left to prove it.
 */
export function createLateOutcomes({ candidates, deadlineOf, ask, now, waits, log = () => {} }) {
  const deadlines = new Map(), never = new Set(), none = new Set(), askedAt = new Map(), running = new Map(), said = new Map();
  const deadline = (k, rid) => {
    if (deadlines.has(k)) return deadlines.get(k);
    let d = null; try { d = deadlineOf(rid); } catch { d = null; }
    if (d === null || d === undefined) return null;   // asked again: the game may be hosted later
    deadlines.set(k, Number(d));
    return Number(d);
  };
  const due = (k, rid) => { const D = deadline(k, rid); return D !== null && !never.has(k) && now() >= D + DEADLINE_VOID_GRACE_MS; };
  // the places, handed on in the order they were asked for
  let busy = 0; const queue = [];
  const place = async () => { if (busy < ASKS_AT_ONCE) busy++; else await new Promise((ok) => queue.push(ok)); };
  const free = () => { const next = queue.shift(); if (next) next(); else busy--; };
  const askOnce = (k, rid) => {
    if (running.has(k)) return running.get(k);
    const p = place().then(() => ask(rid)).catch((e) => ({ why: e.message })).then((got) => {
      free();
      askedAt.set(k, now());
      if (got.none) none.add(k);
      if (got.taken || got.never) { never.add(k); waits.clear(k); } else waits.refused(k);
      const why = got.taken || got.quiet ? null : got.never || got.why;
      if (why && said.get(k) !== why) { said.set(k, why); log(`[outcome] ${k.slice(0, 16)}: not taken late - ${why}`); }
      return got;
    }).finally(() => running.delete(k));
    running.set(k, p);
    return p;
  };
  let passing = false;
  return {
    /** One pass over the markets due. */
    async pass() {
      if (passing) return;
      passing = true;
      try {
        const live = candidates().map((rid) => [toHex(rid), rid]);
        const keys = new Set(live.map(([k]) => k));
        for (const m of [deadlines, never, none, askedAt, said]) for (const k of m.keys()) if (!keys.has(k)) m.delete(k);
        waits.keep(keys);
        const ready = [];
        let looked = 0;
        for (const [k, rid] of live) {
          if (++looked % 200 === 0) await new Promise((ok) => setImmediate(ok));   // the first pass reads the contract of every round with a stake here
          if (due(k, rid) && waits.due(k)) ready.push([k, rid]);
        }
        const next = async () => { for (let x = ready.shift(); x; x = ready.shift()) await askOnce(...x); };
        await Promise.all(Array.from({ length: ASKS_AT_ONCE }, next));
      } finally { passing = false; }
    },
    /** BEFORE THIS SEAT READS WHETHER IT REFUNDS A MARKET (forfeit.js): the seats are asked, unless that is settled or they were asked just now. */
    async beforeRefund(rid) {
      const k = toHex(rid);
      if (none.has(k) || !due(k, rid) || (askedAt.has(k) && now() - askedAt.get(k) < REFUND_ASK_PAUSE_MS)) return;
      await askOnce(k, rid);
    },
    /**
     * WHY THIS SEAT SIGNS NO REFUND OF A DEADLINE VOID YET, or null: enough seats to prove the outcome have not answered that they did not hold it. A share
     * signed before would keep this seat from the outcome for good (ruling 19718 point 3). Nothing is held where the outcome can no longer be taken.
     */
    refundHeld(rid) {
      const k = toHex(rid);
      return none.has(k) || !due(k, rid) ? null
        : 'not yet: this market has no outcome here, and the other settlement seats have not all answered whether they held one before the deadline - ask again';
    },
  };
}
