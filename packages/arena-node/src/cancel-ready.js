// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PROVISIONAL MARKET CANCELS, DECIDED IN TWO STEPS (RULED #4422 comment 13015, #4425 comment 13038, kanban #4181; rounds of version 40).
// The rule is in arena-protocol/src/cancel-ready.js. This seat's part:
//   - cancelListAnswer: GET /cancels of a version-40 round - its held and provisional cancels, the list signed by its node key, and every
//     READY mark it holds (its own and each peer's it verified);
//   - carryCancelReady: one pass over the round's other seats' GET /cancels - counts each cancel's signed lists and READY marks by the seat
//     that signed them, keeps every verified mark, and marks READY when 2f + 1 lists or f + 1 marks name it;
//   - decideCancels: once, at or after the decision instant (cancelDecisionMs), one last pass that signs nothing (kanban #4587: marks are signed
//     only before cancelReadyCutMs), then every cancel with 2f + 1 seats' READY marks stands here (market_cancels); the others stay out. Decided once: a mark that comes later changes nothing at this seat.
// Below version 40 nothing here runs, and GET /cancels answers as before.
import { schnorr } from './schnorr.js';
import { verifyEd25519Compat } from './ed25519.js';
import { decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { cancelId } from '../../arena-protocol/src/order-book.js';
import { cancelReadyId, cancelListId, cancelReadyRule } from '../../arena-protocol/src/cancel-ready.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { marketCutOf, roundTermsOf, marketTimes, MARKET_CUT_GRACE_MS } from '../../arena-protocol/src/attested.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { askPeers, PEER_READ_MS } from './peer-ask.js';
import { jsonUpTo, BODY_MOST } from './body-read.js';

/** Whether a round's cancels run the two-step rule. */
export const runsCancelReady = (contract) => Number(contract && contract.protocolVersion) >= TWO_ZERO_VERSION;

/**
 * THE DECISION INSTANT (ruling #4425 point 4): the market's common cut (its resolve time + objection window, #4404) plus MARKET_CUT_GRACE_MS;
 * a market with no terms has no cut - its entry close + objection window then. Milliseconds.
 */
export function cancelDecisionMs(contract, manifest) {
  let cut = null;
  try { cut = manifest ? marketCutOf(contract, roundTermsOf(manifest, contract)) : null; } catch { cut = null; }
  const base = cut !== null ? cut : BigInt(contract.entryCloseMs) + BigInt(contract.objectionWindowMs || 0n);
  return Number(base) + MARKET_CUT_GRACE_MS;
}

/**
 * kanban #4587: THE READY CUT. A seat signs READY marks only before it; from it to the decision instant its passes only gather marks, and the
 * decisive pass in decideCancels signs none. A seat that served its signed list (or its mark) only from the decision instant on used to tip the
 * later deciders' last pass over 2f + 1 lists - they marked and counted at once while the earlier ones had already dropped the cancel: two
 * tables for good. Now every honest mark exists before the cut, and the quiet time after it (longer than one 5-minute pass interval, or half
 * the time from the entry close when that is shorter) lets each of them spread to every honest seat before any seat builds its table.
 */
export const CANCEL_READY_QUIET_MS = 360000;
/**
 * kanban #4622: THE LISTS ARE BOUND TO THE CLOSE. The decision instant lies past the market's resolve time, so a cut taken from it alone let
 * colluding seats serve their signed lists after the outcome was public - naming a losing pick's provisional cancel (its stake refunded out of
 * the winners' pool) and never a winning one's: a free option, and every honest seat agreed. Now no mark is signed - so no list counts towards
 * one - from CANCEL_LIST_BOUND_MS after the entry close (past the passes of 1 s .. 3 min), nor from the market's resolve time when that is
 * earlier: a provisional cancel's fate is fixed by what the seats listed before any outcome can be public. A market resolving at its close
 * signs none: its provisional cancels are dropped (fail closed).
 */
export const CANCEL_LIST_BOUND_MS = 240000;
export function cancelReadyCutMs(contract, manifest) {
  const at = cancelDecisionMs(contract, manifest), close = Number(contract.entryCloseMs);
  let resolveAt = Infinity;
  try {
    const terms = manifest ? roundTermsOf(manifest, contract) : null;
    if (terms) resolveAt = Number(marketTimes({ entryCloseMs: contract.entryCloseMs, terms }).resolveAtMs);
  } catch { resolveAt = close; }   // kanban #4622: terms that cannot be read sign nothing after the close
  return Math.min(Math.max(close + Math.floor((at - close) / 2), at - CANCEL_READY_QUIET_MS), close + CANCEL_LIST_BOUND_MS, resolveAt);
}
/** kanban #4622: whether a READY pass started at `nowMs` may sign marks - it ends (its peer reads bounded) before the READY cut. */
export const cancelReadySigns = (contract, manifest, nowMs) => Number(nowMs) < cancelReadyCutMs(contract, manifest) - PEER_READ_MS;

const HEX64 = /^[0-9a-f]{64}$/, HEX128 = /^[0-9a-f]{128}$/;
/** kanban #4619: failed READY marks one peer answer may cost this seat in one pass before the rest of its marks are skipped. */
const BAD_MARKS_MOST = 64;
/** kanban #6489: and failed cancel signatures of one peer's list - an honest seat lists only cancels it verified, so it has none. */
export const BAD_CANCELS_MOST = 64;
/** A long list is read in pieces of this size, the thread handed back between them (kanban #6489). */
const CANCELS_YIELD = 256;
const yieldTurn = () => new Promise((r) => setImmediate(r));
/** A listed cancel's two fields, each text of its own length (kanban #6227: a value wrapped in a list read as its text, and threw later). */
const listedCancel = (x) => !!x && typeof x.entry === 'string' && HEX64.test(x.entry) && typeof x.signature === 'string' && HEX128.test(x.signature);

/**
 * ONE SEAT'S LISTED CANCELS THIS SEAT MAY TAKE, before the entry close (settlement.js #carryCancels): each of an entry of this round held
 * here, signed by that entry's session key - [{ entryId, signature }]. An item that does not read is left out (kanban #6227); after
 * BAD_CANCELS_MOST failed signatures the rest of the list is not read, and a long one hands the thread back between pieces (kanban #6489).
 */
export async function goodListedCancels(round, roundIdBytes, list) {
  const out = [];
  let wrong = 0, read = 0;
  for (const c of Array.isArray(list) ? list : []) {
    if (wrong >= BAD_CANCELS_MOST) break;
    if (++read % CANCELS_YIELD === 0) await yieldTurn();
    if (!listedCancel(c)) continue;
    const entryId = fromHex(c.entry);
    if (round.cancelled(entryId)) continue;
    const raw = round.entry(entryId);
    if (!raw) continue;
    // a stored entry that no longer decodes (kanban #1889) is not in its round: skip it, do not stop the other cancels
    let entry; try { entry = decodeEntryContract(raw); } catch { continue; }
    if (toHex(entry.roundId) !== toHex(roundIdBytes)) continue;
    const signature = fromHex(c.signature);
    let good = false;
    try { good = verifyEd25519Compat(signature, cancelId({ roundId: roundIdBytes, entryId }), entry.sessionPubkey); } catch { good = false; }
    if (good) out.push({ entryId, signature }); else wrong++;
  }
  return out;
}

/** GET /cancels of a version-40 round: { round, cancels: [{ entry, signature, provisional? }], seat, listSig, ready: [{ entry, signature, seat, readySig }] }. */
export function cancelListAnswer(round, roundIdBytes) {
  const items = [
    ...round.cancelsOf(roundIdBytes).map((c) => ({ entryId: c.entryId, signature: c.signature, provisional: false })),
    ...round.provisionalCancelsOf(roundIdBytes).map((c) => ({ entryId: c.entryId, signature: c.signature, provisional: true })),
  ];
  const listSig = schnorr.sign(cancelListId(roundIdBytes, items), round.identity.secret);
  return {
    round: toHex(roundIdBytes),
    cancels: items.map((i) => ({ entry: toHex(i.entryId), signature: toHex(i.signature), ...(i.provisional ? { provisional: true } : {}) })),
    seat: toHex(round.pubkey), listSig: toHex(listSig),
    ready: round.cancelReadyMarks(roundIdBytes).map((m) => ({ entry: toHex(m.entryId), signature: toHex(m.signature), seat: toHex(m.seat), readySig: toHex(m.readySig) })),
  };
}

/**
 * ONE PASS (ruling #4425 points 1-2): reads every peer's GET /cancels, returns { n, units: Map entry hex -> { entryId, signature, lists: Set seat,
 * ready: Map seat -> sig } }. A list counts for the seat whose node key signed it - only a seat of the round, only over exactly what it served;
 * a cancel counts only if its player's session key signed it for an entry of this round this seat holds. This seat's own lists count too.
 */
export async function carryCancelReady({ round, roundIdBytes, peers, fetcher = (u, o) => fetch(u, o), boundMs = PEER_READ_MS, sign = true }) {
  const committee = round.signerNodes(roundIdBytes).map((k) => toHex(k));
  const seats = new Set(committee);
  const me = toHex(round.pubkey);
  const n = committee.length || peers.length + 1;
  const units = new Map();
  // kanban #4619: each distinct (entry, signature) is checked once per pass - a seat's signed list or marks that repeat one real cancel
  // thousands of times cost one entry read and one Ed25519 verify, not one each
  const checked = new Map();
  const goodCancel = (entryId, signature) => {
    const k = toHex(entryId) + toHex(signature);
    if (!checked.has(k)) checked.set(k, checkCancel(entryId, signature));
    return checked.get(k);
  };
  // true: it stands; false: signed by another than its entry's session key; null: of no entry of this round held here (no signature tried)
  const checkCancel = (entryId, signature) => {
    const raw = round.entry(entryId);
    if (!raw) return null;
    let e; try { e = decodeEntryContract(raw); } catch { return null; }
    if (toHex(e.roundId) !== toHex(roundIdBytes)) return null;
    return verifyEd25519Compat(signature, cancelId({ roundId: roundIdBytes, entryId }), e.sessionPubkey);
  };
  const unitOf = (entryId, signature) => {
    const k = toHex(entryId);
    if (!units.has(k)) units.set(k, { entryId, signature, lists: new Set(), ready: new Map() });
    return units.get(k);
  };
  for (const c of [...round.cancelsOf(roundIdBytes), ...round.provisionalCancelsOf(roundIdBytes)]) unitOf(c.entryId, c.signature).lists.add(me);
  for (const m of round.cancelReadyMarks(roundIdBytes)) unitOf(m.entryId, m.signature).ready.set(toHex(m.seat), m.readySig);
  const asked = await askPeers([...new Set(peers)], async (peer, signal) => {
    const answer = await fetcher(`${String(peer).replace(/(?<!\/)\/+$/, '')}/cancels?round=${toHex(roundIdBytes)}`, { signal });
    return answer.ok ? jsonUpTo(answer, BODY_MOST) : null;
  }, { boundMs });
  // one peer's answer: what of it does not read is that seat's word left out, never the pass of the others (kanban #6227)
  const readAnswer = async (body) => {
    // THE SIGNED LIST: every item well formed, the signature over exactly the items served, by a seat of the round other than this one
    const seat = typeof body.seat === 'string' ? body.seat.toLowerCase() : '';
    const listSig = typeof body.listSig === 'string' ? body.listSig.toLowerCase() : '';
    const raw = Array.isArray(body.cancels) ? body.cancels : null;
    if (raw && seats.has(seat) && seat !== me && HEX128.test(listSig) && raw.every(listedCancel)) {
      const items = raw.map((x) => ({ entryId: fromHex(x.entry), signature: fromHex(x.signature), provisional: x.provisional === true }));
      let signed = false;
      try { signed = schnorr.verify(fromHex(listSig), cancelListId(roundIdBytes, items), fromHex(seat)); } catch { signed = false; }
      // kanban #6489: after BAD_CANCELS_MOST signatures of one list fail, the rest of it is not read
      let wrong = 0, read = 0;
      if (signed) for (const i of items) {
        if (wrong >= BAD_CANCELS_MOST) break;
        if (++read % CANCELS_YIELD === 0) await yieldTurn();
        const u = units.get(toHex(i.entryId));
        if (u && u.lists.has(seat)) continue;   // kanban #4619: an entry this list already counted for is not checked again
        const good = goodCancel(i.entryId, i.signature);
        if (good) unitOf(i.entryId, i.signature).lists.add(seat);
        else if (good === false) wrong++;
      }
    }
    // READY MARKS: each counts for the seat that signed it, whoever serves it. kanban #4619: an honest seat serves only marks it verified, so
    // after BAD_MARKS_MOST marks of one answer fail (a bad READY signature, or a cancel not good here) the rest of that answer is not read
    let bad = 0;
    for (const x of (Array.isArray(body.ready) ? body.ready : []).slice(0, 4096)) {
      if (bad >= BAD_MARKS_MOST) break;
      try {
        const s = x && typeof x.seat === 'string' ? x.seat.toLowerCase() : '';
        if (!seats.has(s) || !listedCancel(x) || typeof x.readySig !== 'string' || !HEX128.test(x.readySig)) continue;
        const entryId = fromHex(x.entry), signature = fromHex(x.signature), readySig = fromHex(x.readySig);
        const u = units.get(x.entry);
        if (u && u.ready.has(s)) continue;
        if (!schnorr.verify(readySig, cancelReadyId(roundIdBytes, entryId), fromHex(s)) || !goodCancel(entryId, signature)) { bad++; continue; }
        unitOf(entryId, signature).ready.set(s, readySig);
        round.putCancelReady({ roundId: roundIdBytes, entryId, seat: fromHex(s), signature, readySig });
      } catch { bad++; /* not counted */ }
    }
  };
  for (const { value: body } of asked) {
    if (!body || typeof body !== 'object') continue;
    try { await readAnswer(body); } catch (e) { console.warn(`[cancels] ${toHex(roundIdBytes).slice(0, 16)}: a seat's answer was not read: ${e && e.message}`); }
  }
  // READY (point 2): 2f + 1 seats' lists name it, or f + 1 seats' marks over it verify; once READY, it stays.
  // kanban #4587: only before the READY cut (sign false from it on: the pass only gathers marks)
  if (sign && seats.has(me)) {
    for (const u of units.values()) {
      if (u.ready.has(me) || !cancelReadyRule({ n, lists: u.lists.size, readySeats: u.ready.size }).ready) continue;
      const readySig = schnorr.sign(cancelReadyId(roundIdBytes, u.entryId), round.identity.secret);
      u.ready.set(me, readySig);
      round.putCancelReady({ roundId: roundIdBytes, entryId: u.entryId, seat: round.pubkey, signature: u.signature, readySig });
    }
  }
  return { n, units };
}

/**
 * THE DECISION (ruling #4425 point 3), once per round at this seat: refused before the decision instant; then one last pass, and every cancel
 * with 2f + 1 seats' READY marks stands (market_cancels). A provisional cancel without them is dropped - it stays out of the round's cancels.
 * Answers { ok: true, stood } or { ok: false, why } (not yet).
 */
export async function decideCancels({ round, roundIdBytes, contract, manifest, peers, fetcher, nowMs }) {
  if (round.cancelsDecided(roundIdBytes)) return { ok: true, stood: 0, decided: true };
  const at = cancelDecisionMs(contract, manifest);
  if (Number(nowMs) < at) return { ok: false, why: `the market's cancels are decided at ${new Date(at).toISOString()} (its objection window's end plus its grace): no table before then` };
  // kanban #4587: the decisive pass gathers marks and signs none - a mark signed here would count at once at this seat only
  const { n, units } = await carryCancelReady({ round, roundIdBytes, peers, fetcher, sign: false });
  let stood = 0;
  for (const u of units.values()) {
    if (round.cancelled(u.entryId) || !cancelReadyRule({ n, lists: 0, readySeats: u.ready.size }).stands) continue;
    if (round.putCancel({ roundId: roundIdBytes, entryId: u.entryId, signature: u.signature, receivedMs: Number(nowMs) })) stood++;
  }
  round.markCancelsDecided(roundIdBytes, Number(nowMs));
  return { ok: true, stood };
}
