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

export const DKG_ATTEMPT_WINDOW_MS = 20000;         // ruling 2: each attempt has a window of 20 s
export const DKG_DEADLINE_AFTER_SEATING_MS = 30000; // ruling 1 / reference numbers: D = seating close + 30 s
export const DKG_VOID_BEFORE_ENTRY_CLOSE_MS = 30000;// ruling 5: the last attempt starts no later than entry close - 30 s

/**
 * A ROUND'S ATTEMPT CLOCK (kanban #4082, ruling #4055 (1) and (5)): D counts from its seating close, and attempts go on only until 30 s
 * before ITS entry close - for every round, free ones too (the ruling names no stake). #4056 cut off paying rounds only, and dropped the
 * cut-off for a run begun past it: a committee's key asked for again by a later round, or a free round's, went on attempting for hours
 * (live 2026-12-04: 1,649 attempts in 9 h, 6,450 in 34 h, the Beelink's load 17-19). A run begun past its round's cut-off (a table's later
 * ask, a key asked for again after the entries closed - that round is VOID whatever forms, #4056; the committee's key serves its next
 * rounds) gets LATE_RUN_MS from its start and no more: five windows, enough for a committee whose members are all there, and the run ends.
 */
export const LATE_RUN_MS = 5 * DKG_ATTEMPT_WINDOW_MS;
export function attemptTimingOf({ seatingCloseMs = null, entryCloseMs = null, begunAtMs = null } = {}) {
  const out = {};
  const num = (x) => (x === null || x === undefined || !Number.isFinite(Number(x)) ? null : Number(x));
  if (num(seatingCloseMs) !== null) out.seatingCloseMs = num(seatingCloseMs);
  if (num(entryCloseMs) !== null) {
    const voidAtMs = num(entryCloseMs) - DKG_VOID_BEFORE_ENTRY_CLOSE_MS;
    out.voidAtMs = num(begunAtMs) !== null && num(begunAtMs) >= voidAtMs ? num(begunAtMs) + LATE_RUN_MS : voidAtMs;
  }
  return out;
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

/**
 * THE LAST ATTEMPT A PROPOSAL CAN STILL BE CARRIED FOR (kanban #4082): attempt k's proposal carries |S| - t + 1 ABANDONs of every earlier
 * attempt, and a peer reads at most 4,096 of them in one proposal (decodeAttemptMessage) and 1 MB in one push (answerProposal). Past
 * 3,072 of them - attempt 1,024 at three a window - no proposal could ever be read, so a seat makes no attempt there: live, epochs ran
 * to attempt 1,721, every one of them signing an ABANDON each window and serving them all, with no key possible.
 */
export const attemptsMost = (n, t) => Math.floor(3072 / Math.max(1, abandonsNeeded(n, t)));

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
export const encodeBundle = ({ from, messages, dealings = [] }) =>
  JSON.stringify({ from: from ? toHex(from) : null, messages: messages.map(hexOut), dealings: dealings.map((d) => Buffer.from(d).toString('base64')) });
export function decodeBundle(text) {
  const o = JSON.parse(text);
  if (!o || !Array.isArray(o.messages) || o.messages.length > 4096 || (o.dealings && (!Array.isArray(o.dealings) || o.dealings.length > 64)))
    throw new Error('not an attempt bundle');
  const messages = [];
  for (const m of o.messages) { try { messages.push(decodeAttemptMessage(m)); } catch { /* one bad message is dropped */ } }
  const from = typeof o.from === 'string' && /^[0-9a-f]{64}$/.test(o.from) ? o.from : null;
  return { from, messages, dealings: (o.dealings || []).map((d) => new Uint8Array(Buffer.from(String(d), 'base64'))) };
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
 * WHETHER A PROPOSAL IS ONE A SEAT MAY ANSWER (ruling 2 + 3): by the proposer of its attempt, signed by it, Q of at least t distinct
 * seated members, and - for attempt k > 0 - for EVERY earlier attempt j, |S| - t + 1 ABANDON(j) of distinct seated members, each signed.
 * Every earlier attempt, not only k - 1: a proposal that skipped a live attempt would let two attempts reach t.
 * `S` the committee in its sorted order (Uint8Array keys), `t` the threshold. Answers { ok, why }.
 */
export function proposalValid(p, { epochId, S, t, verify }) {
  if (!p || p.kind !== 'proposal') return { ok: false, why: 'not a proposal' };
  if (toHex(p.epochId) !== toHex(epochId)) return { ok: false, why: 'a proposal of another epoch' };
  const members = new Set(S.map(toHex));
  if (toHex(p.proposer) !== toHex(proposerOf(S, p.k))) return { ok: false, why: `attempt ${p.k} is not this proposer's (rank ${p.k} mod ${S.length})` };
  if (!messageVerifies(p, verify)) return { ok: false, why: 'the proposal does not verify under its proposer\'s key' };
  const dealers = p.q.map((h) => toHex(h.dealer));
  if (new Set(dealers).size !== dealers.length || dealers.some((d) => !members.has(d))) return { ok: false, why: 'Q names a dealer twice or one outside the committee' };
  if (dealers.length < t) return { ok: false, why: `Q has ${dealers.length} members and the key needs ${t}` };
  if (!is(p.claimPk, 33)) return { ok: false, why: 'no claim key' };
  const need = abandonsNeeded(S.length, t);
  // the proof is exactly what it needs: a proposal padded with ABANDONs would only cost every seat a signature check each
  if (p.abandons.length > need * p.k) return { ok: false, why: `attempt ${p.k} carries ${p.abandons.length} ABANDONs and its proof is ${need * p.k}` };
  for (let j = 0; j < p.k; j++) {
    const by = new Set();
    for (const a of p.abandons) {
      if (a.k !== j || !members.has(toHex(a.signer))) continue;
      if (messageVerifies({ kind: 'abandon', epochId, k: j, signer: a.signer, sig: a.sig }, verify)) by.add(toHex(a.signer));
    }
    if (by.size < need) return { ok: false, why: `attempt ${p.k} carries ${by.size} ABANDON(${j}) and needs ${need}: attempt ${j} is not dead by proof` };
  }
  return { ok: true };
}

/**
 * AN EQUIVOCATION OF THE ATTEMPTS (ruling 3), from two signed messages of one seat for one epoch:
 *  - ABANDON(k) and SIGN(k): it said it would not sign attempt k, and did;
 *  - SIGN(k) twice over two proposals of the same attempt;
 *  - SIGN(k) and SIGN(k') with k < k' where the proposal it signed for k' (`proposal`, the one whose digest its SIGN names) does not
 *    carry the ABANDONs that prove every attempt before k' dead - it moved on without proof. Without that proposal nothing is proven
 *    (a seat that signed k and k' with the proofs did nothing wrong, and two keys alone prove nothing - ruling 6).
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
  if (!proposal) return { ok: false, why: `two attempts signed (${lo.k}, ${hi.k}): proven only with the proposal of attempt ${hi.k} it signed` };
  if (toHex(proposalDigest(proposal)) !== toHex(hi.proposal) || proposal.k !== hi.k)
    return { ok: false, why: 'that is not the proposal its SIGN names' };
  const valid = proposalValid(proposal, { epochId: x.epochId, S, t, verify });
  if (valid.ok) return { ok: false, why: `attempt ${hi.k}'s proposal proves attempt ${lo.k} dead: no equivocation` };
  return { ok: true, signer, k: hi.k, how: `signed attempt ${hi.k} after attempt ${lo.k} without the proof (${valid.why})` };
}
