// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CLAIM KEY'S NUMBERED ATTEMPTS (kanban #4056, spec ruling #4055 comment 12407).
//
// Found live (#4054, 2026-12-01): under #4051 a seat signed one qualified set per epoch, and a seat that held all 7 dealings signed the
// whole committee's set at once. When a member then dropped, the proposer named a smaller Q that those seats could never sign - Q stayed
// at 4 of 5 for good and the seats looped asking each other. The ruling:
//
//  1. Nobody signs anything about a set or a key before the DKG deadline D (seating close + 30 s).
//  2. Attempt k (0, 1, 2, ...) belongs to the seated member of rank k mod |S|. It proposes (round, k, Q_k, claim_pk_k), signed; Q_k is
//     every seated member whose dealing it holds and verified. A seat signs ONLY as the answer to that proposal, and only if it holds and
//     verified every dealing of Q_k and its own share of each. A seat that lacks a dealing takes it from the proposer (a dealing is
//     named by its id in the signed proposal). Each attempt has a window of 20 s.
//  3. A seat that did not sign attempt k by the end of its window signs ABANDON(round, k). Attempt k+1's proposal is valid only with
//     |S| - t + 1 ABANDONs (three of 7 at t = 5) of every earlier attempt; a seat that signed k may then sign k+1 - not an equivocation,
//     k is dead by proof. Signing attempt k after ABANDON(k) IS the equivocation; so is signing two proposals of one attempt.
//  4. The attestation a player sees is unchanged: at least 5 seats' signatures on (round_id, claim_pk). These messages are between
//     seats only - no protocol version; a seat on older code takes no part and is left out.
//  5. Attempts go on until 30 s before the round's entry close; no key with five signatures by then: the round is VOID, no stake taken.
//  6. Two claim keys signed for one round are NOT a slashing proof (attempts may do that legitimately).
//
// Here: the three messages, their digests and checks, and the equivocation proof. The seat's side (when to propose, sign, abandon,
// and when a share is kept) is dkg.js finishAttempts.
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';

export const DKG_ATTEMPT_WINDOW_MS = 20000;         // ruling 2: each attempt has a window of 20 s
export const DKG_DEADLINE_AFTER_SEATING_MS = 30000; // ruling 1 / reference numbers: D = seating close + 30 s
export const DKG_VOID_BEFORE_ENTRY_CLOSE_MS = 30000;// ruling 5: the last attempt starts no later than entry close - 30 s

/**
 * A MARKET'S CLAIM-KEY CLOCK MOVES ON ONE DAY, AT EVERY SEAT AT ONCE (kanban #4427, from #4411). The attempt clock D is kept on disk per
 * committee epoch at each seat's first run (dkg.js seatingCloseOf) and is never compared between seats: every member must name the same D.
 * #4411 moved a market round's seating close from its start - 120 s to its WINDOW's start - 120 s (900 s earlier for btc-updown-15m). Rolled
 * seat by seat (live 2026-12-05 00:32-03:00Z), seats on the new code wrote D 900 s before the seats on the old code for the same committee:
 * measured on all 14 testnet4 seats, 20 epochs from 00:33Z held two clocks exactly 900 s apart and 19 of them never formed a key (the early
 * side abandoned attempts 0..44 before the late side began; the late side's attempt 0 drew 4 of the 5 signatures). So the window counts
 * only for a market window opening at or after this instant - after the whole roll - and before it every seat, old code or new, names
 * start - 120 s. ARENA_MARKET_KEY_WINDOW_FROM_MS moves it (ms since 1970); it must be the same at every seat.
 */
export const MARKET_KEY_WINDOW_FROM_MS = Date.UTC(2026, 11, 7, 12, 0, 0);   // 2026-12-07 12:00Z
export function marketKeyWindowFromMs(env = process.env) {
  const v = Number(env && env.ARENA_MARKET_KEY_WINDOW_FROM_MS);
  return env && env.ARENA_MARKET_KEY_WINDOW_FROM_MS !== undefined && env.ARENA_MARKET_KEY_WINDOW_FROM_MS !== '' && Number.isFinite(v) ? v : MARKET_KEY_WINDOW_FROM_MS;
}

/**
 * A ROUND'S ATTEMPT CLOCK (kanban #4082, ruling #4055 (1) and (5)): D counts from its seating close, and attempts go on only until 30 s
 * before ITS entry close - for every round, free ones too (the ruling names no stake). #4056 cut off paying rounds only, and dropped the
 * cut-off for a run begun past it: a committee's key asked for again by a later round, or a free round's, went on attempting for hours
 * (live 2026-12-04: 1,649 attempts in 9 h, 6,450 in 34 h, the seat host's load 17-19). A run begun past its round's cut-off (a table's later
 * ask, a key asked for again after the entries closed - that round is VOID whatever forms, #4056; the committee's key serves its next
 * rounds) gets LATE_RUN_MS from its start and no more: five windows, enough for a committee whose members are all there, and the run ends.
 */
export const LATE_RUN_MS = 5 * DKG_ATTEMPT_WINDOW_MS;
export function attemptTimingOf({ seatingCloseMs = null, entryCloseMs = null, begunAtMs = null, protocolVersion = null, clockFromMs = claimKeyAttemptClockFromMs() } = {}) {
  const out = {};
  // ruling #4433 (comment 13120, kanban #4427): a round of version 40 or later counts only SIGNED deals in an attempt's Q (#4358 A as ruled)
  // - every node that lists 40 signs its deals; the below-t unsigned fallback stays for rounds below 40
  if (Number.isFinite(Number(protocolVersion)) && protocolVersion !== null && Number(protocolVersion) >= TWO_ZERO_VERSION) out.signedDealsOnly = true;
  const num = (x) => (x === null || x === undefined || !Number.isFinite(Number(x)) ? null : Number(x));
  if (num(seatingCloseMs) !== null) out.seatingCloseMs = num(seatingCloseMs);
  if (num(entryCloseMs) !== null) {
    const voidAtMs = num(entryCloseMs) - DKG_VOID_BEFORE_ENTRY_CLOSE_MS;
    const lateRun = num(begunAtMs) !== null && num(begunAtMs) >= voidAtMs;
    out.voidAtMs = lateRun ? num(begunAtMs) + LATE_RUN_MS : voidAtMs;
    // kanban #4095: from the activation on, only attempts whose whole window ends by the cut-off are begun (not for a late run: its round is
    // VOID whatever forms, and its five windows serve the committee's next rounds)
    if (!lateRun && attemptClockRules(num(entryCloseMs), clockFromMs, protocolVersion)) out.windowsEndByMs = voidAtMs;
  }
  return out;
}

/**
 * A CLAIM KEY IS LIVE OR VOID BY ITS ATTEMPT, NOT BY THE SEAT'S CLOCK (kanban #4095, spec ruling #4440 comment 13211). Before, each seat held a
 * paying round's key VOID when ITS OWN 'formed' row was written from 30 s before the entry close: a member that signed attempt k but missed
 * the proposer's second push kept its share on its next run, past the cut-off, and held the same key VOID that six seats held live - POST
 * /lock refused at one seat, taken at the others. The rule: (1) the clock is D (seating close + 30 s) and the attempt windows of #4083;
 * (2) attempt k is proposed and signed only if D + attemptStartMs(k + 1) <= the cut-off (entry close - 30 s); (3) a key formed in such an
 * attempt is the round's key at every seat whenever it comes to hold its share; a key from no allowed attempt is VOID.
 * The attempt gate changes when seats sign, so a committee of old and new seats could split on a late attempt's key: both halves count only
 * for a round whose entry close is at or after one instant every seat names, after the whole roll (coordinator, lesson #4427); before it
 * the old rule. ARENA_CLAIM_KEY_ATTEMPT_CLOCK_FROM_MS moves it (ms since 1970); it must be the same at every seat.
 */
export const CLAIM_KEY_ATTEMPT_CLOCK_FROM_MS = Date.UTC(2026, 11, 14, 12, 0, 0);   // 2026-12-14 12:00Z
export function claimKeyAttemptClockFromMs(env = process.env) {
  const raw = env && env.ARENA_CLAIM_KEY_ATTEMPT_CLOCK_FROM_MS;
  const v = Number(raw);
  return raw !== undefined && raw !== '' && Number.isFinite(v) ? v : CLAIM_KEY_ATTEMPT_CLOCK_FROM_MS;
}
/**
 * Whether a round is judged by its claim key's attempt (kanban #4095) - else by the old local-time rule. RULED #4454 (comment 13606): a round
 * of protocol 40 or later always is, no date read (the version is the switch, §27A.10 point 4); below 40 the 1.9 line's date decides, byte for
 * byte as a 1.9 seat compiles it (1.9-round history, the #4066 kind).
 */
export const attemptClockRules = (entryCloseMs, clockFromMs = claimKeyAttemptClockFromMs(), protocolVersion = null) =>
  runsTwoZeroClock(protocolVersion) || (Number.isFinite(Number(entryCloseMs)) && Number(entryCloseMs) >= clockFromMs);
/** RULED #4454: a round of protocol 40+ runs the #4095/#4440 attempt clock and the #4427 market key window with no date read. */
export const runsTwoZeroClock = (protocolVersion) => protocolVersion !== null && protocolVersion !== undefined && Number.isFinite(Number(protocolVersion))
  && Number(protocolVersion) >= TWO_ZERO_VERSION;
/** Attempt k may still be begun for a round whose cut-off is `cutOffMs`: its whole window ends by it (kanban #4095, ruling #4440 2). */
export const attemptAllowed = (k, D, cutOffMs, base = DKG_ATTEMPT_WINDOW_MS) => D + attemptStartMs(k + 1, base) <= cutOffMs;
/**
 * Whether a paying round's claim key, as this seat holds it, formed too late to be the round's key (server.js claimKeyVoid, ruling #4055 5):
 * from the activation by the formed attempt's window end (`formedWindowEndMs`, dkg.js), before it by the local time this seat kept its
 * share (`formedAtMs`). null inputs: a key not made by attempts - never VOID by this rule.
 */
export function claimKeyFormedLate({ entryCloseMs, formedAtMs = null, formedWindowEndMs = null, clockFromMs = claimKeyAttemptClockFromMs(), protocolVersion = null }) {
  const cutOff = Number(entryCloseMs) - DKG_VOID_BEFORE_ENTRY_CLOSE_MS;
  if (attemptClockRules(entryCloseMs, clockFromMs, protocolVersion)) return formedWindowEndMs !== null && formedWindowEndMs > cutOff;
  return formedAtMs !== null && formedAtMs >= cutOff;
}

const TAG_PROPOSAL = 'ARENA/v1/DkgAttemptProposal';
const TAG_SIGN = 'ARENA/v1/DkgAttemptSign';
const TAG_ABANDON = 'ARENA/v1/DkgAttemptAbandon';

const u32 = (k) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, k >>> 0); return b; };
const u16 = (k) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, k); return b; };
const cat = (parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const is = (b, n) => b instanceof Uint8Array && b.length === n;
const okK = (k) => Number.isInteger(k) && k >= 0 && k < 0x7fffffff;

/** The members a proposal's abandons must come from to prove an attempt dead: |S| - t + 1 (ruling: three of 7 at t = 5; |S| - 4). */
export const abandonsNeeded = (n, t) => n - t + 1;

// kanban #4083 (ruling #4083 comment 12582): how many attempts back a seat abandons on its own and its GET /dkg-attempts serves - the
// next proposal's proof is ABANDON(k - 1); two more cover a peer whose clock is a window or two behind. An older ABANDON is signed when a
// peer asks for it (?abandon=j): the proof a seat that signed j needs before it signs again (rule 2).
export const ATTEMPTS_KEPT_BACK = 3;

/**
 * THE ATTEMPT WINDOWS (ruling #4083): 20 s for the first 16 attempts, then doubled with every further 16 (40 s, 80 s, ...) up to 10 minutes,
 * and there they stay - a stuck key does not churn for hours, and there is no cap by count. `base` the first window (20 s; a test's own).
 */
export const ATTEMPTS_PER_STEP = 16;
export const ATTEMPT_WINDOW_MOST_MS = 600000;
export const attemptWindowMs = (k, base = DKG_ATTEMPT_WINDOW_MS) =>
  Math.min(base * 2 ** Math.min(30, Math.floor(k / ATTEMPTS_PER_STEP)), Math.max(base, ATTEMPT_WINDOW_MOST_MS));
/** When attempt k starts, ms after D. */
export function attemptStartMs(k, base = DKG_ATTEMPT_WINDOW_MS) {
  let at = 0;
  for (let b = 0; b * ATTEMPTS_PER_STEP < k; b++) {
    const w = attemptWindowMs(b * ATTEMPTS_PER_STEP, base);
    const n = Math.min(ATTEMPTS_PER_STEP, k - b * ATTEMPTS_PER_STEP);
    if (w >= Math.max(base, ATTEMPT_WINDOW_MOST_MS)) return at + (k - b * ATTEMPTS_PER_STEP) * w;
    at += n * w;
  }
  return at;
}
/** The attempt whose window holds `elapsed` ms after D (elapsed >= 0). */
export function attemptAt(elapsed, base = DKG_ATTEMPT_WINDOW_MS) {
  let at = 0;
  for (let b = 0; ; b++) {
    const w = attemptWindowMs(b * ATTEMPTS_PER_STEP, base);
    if (w >= Math.max(base, ATTEMPT_WINDOW_MOST_MS)) return b * ATTEMPTS_PER_STEP + Math.floor((elapsed - at) / w);
    if (elapsed < at + ATTEMPTS_PER_STEP * w) return b * ATTEMPTS_PER_STEP + Math.floor((elapsed - at) / w);
    at += ATTEMPTS_PER_STEP * w;
  }
}

/** The proposer of attempt k: the seated member of rank k mod |S| (S in its sorted, committee order). */
export const proposerOf = (S, k) => S[k % S.length];

export const abandonDigest = ({ epochId, k, signer }) => taggedHash(TAG_ABANDON, cat([epochId, u32(k), signer]));
export const signDigest = ({ epochId, k, signer, proposal }) => taggedHash(TAG_SIGN, cat([epochId, u32(k), signer, proposal]));
/** A proposal's digest - what its proposer signs and every SIGN names. Q sorted by dealer; abandons by attempt, then signer. */
export function proposalDigest({ epochId, k, proposer, q, claimPk, abandons }) {
  const parts = [epochId, u32(k), proposer, u16(q.length)];
  for (const h of q) parts.push(h.dealer, h.id);
  parts.push(claimPk, u16(abandons.length));
  for (const a of abandons) parts.push(u32(a.k), a.signer, a.sig);
  return taggedHash(TAG_PROPOSAL, cat(parts));
}

const cmp = (a, b) => (toHex(a) < toHex(b) ? -1 : toHex(a) > toHex(b) ? 1 : 0);
/** Canonical order: Q by dealer, abandons by (k, signer). */
export const sortQ = (q) => [...q].sort((x, y) => cmp(x.dealer, y.dealer));
export const sortAbandons = (as) => [...as].sort((x, y) => x.k - y.k || cmp(x.signer, y.signer));

/** Make one signed message; `sign(digest)` answers 64 bytes. */
export function makeAbandon({ epochId, k, signer }, sign) {
  return { kind: 'abandon', epochId, k, signer, sig: sign(abandonDigest({ epochId, k, signer })) };
}
export function makeSign({ epochId, k, signer, proposal }, sign) {
  return { kind: 'sign', epochId, k, signer, proposal, sig: sign(signDigest({ epochId, k, signer, proposal })) };
}
export function makeProposal({ epochId, k, proposer, q, claimPk, abandons }, sign) {
  const p = { kind: 'proposal', epochId, k, proposer, q: sortQ(q), claimPk, abandons: sortAbandons(abandons) };
  p.digest = proposalDigest(p);
  p.sig = sign(p.digest);
  return p;
}

// ---- the wire: JSON with hex, between seats only (ruling 4: no signed byte a player sees) ----
const hexOut = (m) => {
  if (m.kind === 'abandon') return { kind: m.kind, epoch: toHex(m.epochId), k: m.k, signer: toHex(m.signer), sig: toHex(m.sig) };
  if (m.kind === 'sign') return { kind: m.kind, epoch: toHex(m.epochId), k: m.k, signer: toHex(m.signer), proposal: toHex(m.proposal), sig: toHex(m.sig) };
  return { kind: m.kind, epoch: toHex(m.epochId), k: m.k, proposer: toHex(m.proposer), claimPk: toHex(m.claimPk), sig: toHex(m.sig),
    q: m.q.map((h) => ({ dealer: toHex(h.dealer), id: toHex(h.id) })),
    abandons: m.abandons.map((a) => ({ k: a.k, signer: toHex(a.signer), sig: toHex(a.sig) })) };
};
export const encodeAttemptMessage = (m) => JSON.stringify(hexOut(m));

/** One message from its wire form; throws on any malformed field. */
export function decodeAttemptMessage(x) {
  const o = typeof x === 'string' ? JSON.parse(x) : x;
  const h = (s, n) => { if (typeof s !== 'string' || s.length !== 2 * n || /[^0-9a-f]/.test(s)) throw new Error('a malformed field'); return fromHex(s); };
  if (!o || !okK(o.k)) throw new Error('no attempt number');
  const epochId = h(o.epoch, 32);
  if (o.kind === 'abandon') return { kind: 'abandon', epochId, k: o.k, signer: h(o.signer, 32), sig: h(o.sig, 64) };
  if (o.kind === 'sign') return { kind: 'sign', epochId, k: o.k, signer: h(o.signer, 32), proposal: h(o.proposal, 32), sig: h(o.sig, 64) };
  if (o.kind !== 'proposal') throw new Error('not an attempt message');
  if (!Array.isArray(o.q) || o.q.length > 64 || !Array.isArray(o.abandons) || o.abandons.length > 4096) throw new Error('a malformed proposal');
  const p = { kind: 'proposal', epochId, k: o.k, proposer: h(o.proposer, 32), claimPk: h(o.claimPk, 33), sig: h(o.sig, 64),
    q: o.q.map((x) => ({ dealer: h(x.dealer, 32), id: h(x.id, 32) })),
    abandons: o.abandons.map((a) => { if (!okK(a.k)) throw new Error('no attempt number'); return { k: a.k, signer: h(a.signer, 32), sig: h(a.sig, 64) }; }) };
  p.digest = proposalDigest(p);
  return p;
}

/**
 * A seat's bundle for an epoch (GET /dkg-attempts): who answers (its node key - that it takes part, ruling 4: a seat on older code has no
 * such door and is left out of Q), its own messages, and the dealings its newest proposal names (each checked by the id it is named by).
 */
// kanban #4090 (ruling #4353 1): `dealSigs[i]` - the dealer's signature (hex) of `dealings[i]`, or null; a seat on older code ignores the field
// `complaints` - complaints against signed, proven deals ({ deal, sig, proof, complaint }, ruling 22072 on #6273), each proven by its reader; older
// code ignores the field, and a record of older code holds no proof and counts nowhere
export const BUNDLE_COMPLAINTS_MOST = 64;
const hex128 = (x) => (typeof x === 'string' && /^[0-9a-f]{128}$/.test(x) ? x : null);
export const encodeBundle = ({ from, messages, dealings = [], dealSigs = null, dealProofs = null, complaints = null }) =>
  JSON.stringify({ from: from ? toHex(from) : null, messages: messages.map(hexOut), dealings: dealings.map((d) => Buffer.from(d).toString('base64')),
    ...(dealSigs ? { dealSigs: dealings.map((_, i) => (typeof dealSigs[i] === 'string' && /^[0-9a-f]{128}$/.test(dealSigs[i]) ? dealSigs[i] : null)) } : {}),
    // #6273, ruling 22072: `dealProofs[i]` - the dealer's proof (hex) that it knows dealing i's ephemeral secret, or null; older code ignores the field
    ...(dealProofs && dealProofs.some(Boolean) ? { dealProofs: dealings.map((_, i) => hex128(dealProofs[i])) } : {}),
    ...(complaints && complaints.length ? { complaints: complaints.slice(0, BUNDLE_COMPLAINTS_MOST) } : {}) });
export function decodeBundle(text) {
  const o = JSON.parse(text);
  if (!o || !Array.isArray(o.messages) || o.messages.length > 4096 || (o.dealings && (!Array.isArray(o.dealings) || o.dealings.length > 64)))
    throw new Error('not an attempt bundle');
  const messages = [];
  for (const m of o.messages) { try { messages.push(decodeAttemptMessage(m)); } catch { /* one bad message is dropped */ } }
  const from = typeof o.from === 'string' && /^[0-9a-f]{64}$/.test(o.from) ? o.from : null;
  const dealings = (o.dealings || []).map((d) => new Uint8Array(Buffer.from(String(d), 'base64')));
  const dealSigs = dealings.map((_, i) => (Array.isArray(o.dealSigs) && typeof o.dealSigs[i] === 'string' && /^[0-9a-f]{128}$/.test(o.dealSigs[i]) ? o.dealSigs[i] : null));
  const dealProofs = dealings.map((_, i) => (Array.isArray(o.dealProofs) ? hex128(o.dealProofs[i]) : null));
  const complaints = Array.isArray(o.complaints) ? o.complaints.slice(0, BUNDLE_COMPLAINTS_MOST).filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : [];
  return { from, messages, dealings, dealSigs, dealProofs, complaints };
}

/** Whether one message's signature holds under its signer's key (`verify(sig, digest, key)`). */
export function messageVerifies(m, verify) {
  try {
    if (m.kind === 'abandon') return !!verify(m.sig, abandonDigest(m), m.signer);
    if (m.kind === 'sign') return !!verify(m.sig, signDigest(m), m.signer);
    if (m.kind === 'proposal') return !!verify(m.sig, proposalDigest(m), m.proposer);
  } catch { /* a throw is a no */ }
  return false;
}

/**
 * WHETHER A PROPOSAL IS ONE A SEAT MAY ANSWER (ruling #4055 2 + 3 as ruled again on #4083, comment 12582): by the proposer of its attempt,
 * signed by it, Q of at least t distinct seated members, and - for attempt k > 0 - exactly |S| - t + 1 ABANDON(k - 1) of distinct seated
 * members, each signed: "a proposal for attempt k carries three ABANDON(k-1) of distinct seats - nothing older". (#4056 asked for those of
 * every earlier attempt: 3k signatures, unreadable past attempt ~1,365 - live, attempts ran to 1,721.) What keeps two attempts from both
 * reaching t is the signer's own check (rule 2, dkg.js): it signs attempt k only holding three ABANDONs of the last attempt it signed.
 * `S` the committee in its sorted order (Uint8Array keys), `t` the threshold. Answers { ok, why }.
 */
export function proposalValid(p, { epochId, S, t, verify }) {
  if (!p || p.kind !== 'proposal') return { ok: false, why: 'not a proposal' };
  if (toHex(p.epochId) !== toHex(epochId)) return { ok: false, why: 'a proposal of another epoch' };
  const members = new Set(S.map(toHex));
  if (toHex(p.proposer) !== toHex(proposerOf(S, p.k))) return { ok: false, why: `attempt ${p.k} is not this proposer's (rank ${p.k} mod ${S.length})` };
  const need = abandonsNeeded(S.length, t);
  // the proof is exactly what it needs, checked before any signature: a proposal padded with ABANDONs would only cost every seat a check each
  const proof = p.k === 0 ? 0 : need;
  if (p.abandons.length > proof) return { ok: false, why: `attempt ${p.k} carries ${p.abandons.length} ABANDONs and its proof is ${proof}` };
  if (p.abandons.some((a) => a.k !== p.k - 1)) return { ok: false, why: `attempt ${p.k}'s proof is ABANDON(${p.k - 1}) only` };
  if (!messageVerifies(p, verify)) return { ok: false, why: 'the proposal does not verify under its proposer\'s key' };
  const dealers = p.q.map((h) => toHex(h.dealer));
  if (new Set(dealers).size !== dealers.length || dealers.some((d) => !members.has(d))) return { ok: false, why: 'Q names a dealer twice or one outside the committee' };
  if (dealers.length < t) return { ok: false, why: `Q has ${dealers.length} members and the key needs ${t}` };
  if (!is(p.claimPk, 33)) return { ok: false, why: 'no claim key' };
  // kanban #7305: ONE CHOICE OF MEMBERS HAS ONE WRITING. The digest hashes the lists as they stand, so the same proposal written in another order
  // was a second valid one; every proposer has always sorted both lists (makeProposal) and stood in its own Q (dkg.js finishAttempts 2)
  const rising = (list, before) => list.every((x, i) => i === 0 || before(list[i - 1], x));
  if (!rising(p.q, (a, b) => cmp(a.dealer, b.dealer) < 0) || !rising(p.abandons, (a, b) => cmp(a.signer, b.signer) < 0))
    return { ok: false, why: 'Q or the ABANDONs are not in their order' };
  if (!dealers.includes(toHex(p.proposer))) return { ok: false, why: 'the proposer is not in its own Q' };
  if (p.k > 0) {
    const by = abandonedBy(p.abandons, { epochId, k: p.k - 1, members, verify });
    if (by.size < need) return { ok: false, why: `attempt ${p.k} carries ${by.size} ABANDON(${p.k - 1}) and needs ${need}: attempt ${p.k - 1} is not dead by proof` };
  }
  return { ok: true };
}

/** The distinct members (hex) whose ABANDON(k) among `abandons` ({ signer, sig } or messages) verifies. */
export function abandonedBy(abandons, { epochId, k, members, verify }) {
  const by = new Set();
  for (const a of abandons) {
    const who = toHex(a.signer);
    if ((a.k !== undefined && a.k !== k) || !members.has(who) || by.has(who)) continue;
    if (messageVerifies({ kind: 'abandon', epochId, k, signer: a.signer, sig: a.sig }, verify)) by.add(who);
  }
  return by;
}

/**
 * AN EQUIVOCATION OF THE ATTEMPTS (ruling 3), from two signed messages of one seat for one epoch:
 *  - ABANDON(k) and SIGN(k): it said it would not sign attempt k, and did;
 *  - SIGN(k) twice over two proposals of the same attempt;
 *  - SIGN(k) and SIGN(k') with k < k' are NO proof (kanban #4083): a seat moves on holding three ABANDON(k) of its own last attempt
 *    (ruling #4083 2), which no proposal carries - so two attempts signed prove nothing, as two keys prove nothing (ruling #4055 6).
 * Answers { ok: true, signer, k, how } or { ok: false, why }.
 */
export function attemptEquivocation(x, y, { S, t, verify, proposal = null } = {}) {
  if (typeof verify !== 'function') return { ok: false, why: 'checking an equivocation needs a verifier' };
  if (!x || !y || x.kind === 'proposal' || y.kind === 'proposal') return { ok: false, why: 'two SIGN or ABANDON messages are needed' };
  if (toHex(x.epochId) !== toHex(y.epochId)) return { ok: false, why: 'the two messages are for two epochs' };
  if (toHex(x.signer) !== toHex(y.signer)) return { ok: false, why: 'the two messages are by two seats' };
  if (!messageVerifies(x, verify) || !messageVerifies(y, verify)) return { ok: false, why: 'a message does not verify under its seat\'s key' };
  const signer = x.signer;
  if (x.kind !== y.kind && x.k === y.k) return { ok: true, signer, k: x.k, how: `signed attempt ${x.k} after ABANDON(${x.k})` };
  if (x.kind === 'abandon' || y.kind === 'abandon') return { ok: false, why: 'an ABANDON and a SIGN of two attempts are no equivocation' };
  if (x.k === y.k) {
    if (toHex(x.proposal) === toHex(y.proposal)) return { ok: false, why: 'the same signature twice' };
    return { ok: true, signer, k: x.k, how: `signed two proposals of attempt ${x.k}` };
  }
  const [lo, hi] = x.k < y.k ? [x, y] : [y, x];
  return { ok: false, why: `two attempts signed (${lo.k}, ${hi.k}): no equivocation proof - moving on needs three ABANDON(${lo.k}), held by the signer (kanban #4083)` };
}
