// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN EARLY RESEAT OF A TABLE WHOSE CLAIM KEY CANNOT FORM (kanban #4455, spec ruling #4455 comment 13599; closes #4450 rule 5's missing trigger).
//
// Live 2026-12-05: the paid RPS table's key epoch 1 could not form - four members ran the new code, the outside members ran 2026.1.9.31
// (no key epochs) or answered 500 - and ruling #4450 (5) left the table VOID "until its seating changes", with nothing to change it. The
// ruling: an early reseat, decided from signed words and a block, never from a seat's own clock or view.
//  1. an epoch's claim-key DKG makes at most 64 attempts; after the 64th, or 30 min without a formed key, it is FAILED at that seat;
//  2. THE WORD: a seated member at whose view the epoch FAILED signs STALLED(table scope, epoch e, the members that did not take part in its
//     attempts, its tip height) - "did not take part" = no signed deal and no SIGN from that member in any attempt of e this seat held;
//  3. THE TRIGGER, the same at every seat: STALLED words for (scope, e) from f+1 distinct seated members (f = floor((n-1)/3)); H = the
//     highest tip of the canonical f+1 words (the lowest signer keys), rounded UP to the next multiple of 6;
//  4. EXCLUSION: a node named as not taking part by at least f+1 of the trigger's words is left out of the draw;
//  5. THE DRAW: the table's normal draw on the census at H and the seed of the block at H, less the excluded; fewer than threshold seated:
//     no reseat. The new seating's key is epoch 0 of its own scope (table + H);
//  6. excluded for that seating only; 7. locks to the old key settle if it can sign, else go back by expiry; the page locks to the new
//     scope's key once threshold seats attest it; 8. 1.9 without a release: outside nodes never sign STALLED and keep the old view.
// Shared by the seats (server.js) and the page (arena-client committee.js): the word, its check, the trigger, the seed, the draw.
import { taggedHash, toHex, fromHex } from './hash.js';
import { Writer } from './encode.js';
import { TAG } from './constants.js';
import { selectCommittee, slotsForRole } from './sortition.js';
import { receiptsNeeded } from './threshold.js';
import { verifySeating } from './seating.js';
import { seriesRoundIdOf } from './contracts.js';

export const STALLED_TAG = 'ARENA/v1/ClaimKeyStalled';
export const RESEAT_TAG = 'ARENA/v1/EarlyReseat';
export const RESEAT_SEED_TAG = 'ARENA/v1/EarlyReseatSeed';
export const RESEAT_SCOPE_TAG = 'ARENA/v1/EarlyReseatScope';
/** H is rounded up to a multiple of this (ruling 3). */
export const RESEAT_GRID = 6;
/** The most members a STALLED word names (a seating is 7; 2-of-2 tables 2): bounded so a word is small. */
export const STALLED_NODES_MOST = 64;
/** The most early reseats one table answers at GET /reseat (each one a seating's failure; a table does not reseat more often than 30 min). */
export const RESEATS_KEPT = 16;

const reseatU32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0); return b; };
const reseatCat = (parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const isReseatHex32 = (h) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h);
const reseatSortHex = (list) => [...list].map((k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k))).sort();
const reseatKeysBytes = (list) => reseatCat([new Uint8Array([list.length]), ...list.map(fromHex)]);

/**
 * A committee's plain DKG epoch id - dkg.js epochId byte for byte (tagged TAG.dkgEpoch over u16 n || the sorted 32-byte keys), written out
 * here so the page bundle does not take in dkg.js (early-reseat-4455.test.js holds the two equal).
 */
export function reseatPlainEpochId(nodes) {
  const keys = nodes.map((k) => (typeof k === 'string' ? fromHex(k) : k));
  if (!keys.length || keys.some((k) => !(k instanceof Uint8Array) || k.length !== 32)) throw new Error('a committee is 32-byte keys');
  const sorted = keys.map((k) => toHex(k)).sort();
  for (let i = 1; i < sorted.length; i++) if (sorted[i] === sorted[i - 1]) throw new Error('two signer nodes of that committee are one key');
  const w = new Writer();
  w.u16(sorted.length);
  for (const k of sorted) w.bytes32(fromHex(k));
  return taggedHash(TAG.dkgEpoch, w.finish());
}

/** f of a seating of n members (ruling 3): floor((n - 1) / 3). */
export const reseatFaultsOf = (n) => Math.floor((n - 1) / 3);

/**
 * THE DKG BASE ID OF A SEATING'S KEY SCOPE (ruling 5): the table's own seating (scope 0) is its plain committee epoch id - every key so far,
 * byte for byte; an early reseat's seating at height H is tagged_hash(RESEAT_SCOPE_TAG, epochId(nodes) || anchor || u32 H), so its epoch 0
 * cannot be confused with any key of another seating of the same members.
 */
export function reseatScopeBase(nodes, anchor, scope) {
  const plain = reseatPlainEpochId(nodes);
  if (!scope) return plain;
  return taggedHash(RESEAT_SCOPE_TAG, reseatCat([plain, typeof anchor === 'string' ? fromHex(anchor) : anchor, reseatU32(scope)]));
}

/** What a STALLED word's signer signs: anchor || u32 scope || base || u32 keyEpoch || u32 tip || nodes || absent || signer. */
export function stalledDigest(w) {
  return taggedHash(STALLED_TAG, reseatCat([fromHex(w.anchor), reseatU32(w.scope), fromHex(w.base), reseatU32(w.keyEpoch), reseatU32(w.tip),
    reseatKeysBytes(reseatSortHex(w.nodes)), reseatKeysBytes(reseatSortHex(w.absent)), fromHex(w.signer)]));
}

/** A seat's STALLED word, signed (ruling 2): { anchor, scope, base, keyEpoch, tip, nodes, absent, signer, sig } (hex, keys sorted). */
export function makeStalled({ anchor, scope = 0, keyEpoch, tip, nodes, absent, signer }, sign) {
  const nodesHex = reseatSortHex(nodes);
  const w = { anchor: typeof anchor === 'string' ? anchor : toHex(anchor), scope, base: toHex(reseatScopeBase(nodesHex, anchor, scope)), keyEpoch, tip,
    nodes: nodesHex, absent: reseatSortHex(absent), signer: typeof signer === 'string' ? signer : toHex(signer) };
  return { ...w, sig: toHex(sign(stalledDigest(w))) };
}

/** A STALLED word that is whole and signed by a member it names (its base the nodes' own): { ok } or { ok: false, why }. */
export function stalledValid(w, verify) {
  try {
    if (!w || typeof w !== 'object') return { ok: false, why: 'no word' };
    if (![w.anchor, w.base, w.signer].every(isReseatHex32)) return { ok: false, why: 'a STALLED word names 32-byte anchor, base and signer' };
    for (const n of [w.scope, w.keyEpoch, w.tip]) if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) return { ok: false, why: 'a STALLED word\'s numbers are whole' };
    if (!Array.isArray(w.nodes) || !Array.isArray(w.absent) || !w.nodes.length || w.nodes.length > STALLED_NODES_MOST || w.absent.length > w.nodes.length)
      return { ok: false, why: 'a STALLED word names its seating\'s members' };
    if (!w.nodes.every(isReseatHex32) || !w.absent.every(isReseatHex32)) return { ok: false, why: 'a STALLED word names 32-byte keys' };
    if (reseatSortHex(w.nodes).join() !== w.nodes.join() || reseatSortHex(w.absent).join() !== w.absent.join() || new Set(w.nodes).size !== w.nodes.length || new Set(w.absent).size !== w.absent.length)
      return { ok: false, why: 'a STALLED word\'s keys are sorted and each once' };
    if (!w.nodes.includes(w.signer)) return { ok: false, why: 'its signer is no member of the seating it names' };
    if (!w.absent.every((k) => w.nodes.includes(k)) || w.absent.includes(w.signer)) return { ok: false, why: 'it names as absent a node outside the seating, or itself' };
    if (toHex(reseatScopeBase(w.nodes, w.anchor, w.scope)) !== w.base) return { ok: false, why: 'its base is not its seating\'s scope' };
    if (typeof w.sig !== 'string' || !/^[0-9a-f]{128}$/.test(w.sig)) return { ok: false, why: 'a STALLED word carries a 64-byte signature' };
    if (!verify(fromHex(w.sig), stalledDigest(w), fromHex(w.signer))) return { ok: false, why: 'its signature does not verify' };
    return { ok: true };
  } catch (e) { return { ok: false, why: e.message }; }
}

/**
 * THE TRIGGER (ruling 3 + 4), the same at every seat holding the words: of the valid words for one seating (anchor, scope, base, nodes), the
 * lowest key epoch that f+1 distinct members signed STALLED for. Its canonical set: the f+1 words with the lowest signer keys; H: their
 * highest tip, rounded up to the next multiple of RESEAT_GRID; excluded: the nodes at least f+1 of them name absent. A word not for this
 * seating, or not valid, is not counted. { ok, keyEpoch, canonical, H, excluded } or { ok: false, have, need }.
 */
export function reseatTrigger(words, { anchor, scope = 0, nodes, verify }) {
  const nodesHex = reseatSortHex(nodes);
  const base = toHex(reseatScopeBase(nodesHex, anchor, scope));
  const a = typeof anchor === 'string' ? anchor : toHex(anchor);
  const need = reseatFaultsOf(nodesHex.length) + 1;
  const byEpoch = new Map();
  for (const w of words || []) {
    if (!w || w.anchor !== a || w.scope !== scope || w.base !== base || (w.nodes || []).join() !== nodesHex.join()) continue;
    if (!stalledValid(w, verify).ok) continue;
    if (!byEpoch.has(w.keyEpoch)) byEpoch.set(w.keyEpoch, new Map());
    const m = byEpoch.get(w.keyEpoch);
    if (!m.has(w.signer)) m.set(w.signer, w);
  }
  let have = 0;
  for (const e of [...byEpoch.keys()].sort((x, y) => x - y)) {
    const m = byEpoch.get(e);
    have = Math.max(have, m.size);
    if (m.size < need) continue;
    const canonical = [...m.keys()].sort().slice(0, need).map((k) => m.get(k));
    const top = Math.max(...canonical.map((w) => w.tip));
    // A RESEAT OF A RESEATED SEATING LIES PAST THE ONE IT REPLACES (kanban #4462): words signed at the tip of the scope's own block gave H = scope,
    // the H of the seating they replace - the seat's record (table, H) was taken, so the second reseat was never kept and the table stayed on a
    // seating whose key cannot form. Only that case moves (H = scope + RESEAT_GRID, drawn once its block is there); every other H is as before.
    const H = Math.max(Math.ceil(top / RESEAT_GRID) * RESEAT_GRID, scope > 0 ? scope + RESEAT_GRID : 0);
    const named = new Map();
    for (const w of canonical) for (const k of w.absent) named.set(k, (named.get(k) || 0) + 1);
    const excluded = [...named.entries()].filter(([, c]) => c >= need).map(([k]) => k).sort();
    return { ok: true, keyEpoch: e, canonical, H, excluded, need, base };
  }
  return { ok: false, have, need, why: `${have} of the ${need} STALLED words an early reseat needs` };
}

/** The seed of an early reseat's draw (ruling 5): tagged_hash(RESEAT_SEED_TAG, anchor || u32 H || hash of the block at H). */
export function reseatSeed(anchor, H, blockHash) {
  return taggedHash(RESEAT_SEED_TAG, reseatCat([typeof anchor === 'string' ? fromHex(anchor) : anchor, reseatU32(H), typeof blockHash === 'string' ? fromHex(blockHash) : blockHash]));
}

/**
 * THE DRAW (ruling 5): per role, the table's draw (its contract's slots, floors and eligibility) over the census at H on the reseat seed, the
 * excluded nodes' bonds left out, the first `slots` seated. { ok, seated: { game, settlement } (hex, draw order) } or { ok: false, why } -
 * also when the settlement seating has fewer members than its threshold (no reseat, ruling 5).
 */
export function drawReseat({ entries, contract, excluded = [], seed }) {
  const out = new Set(excluded.map((k) => String(k).toLowerCase()));
  const exclude = (entries || []).filter((e) => out.has(toHex(e.pubkey)));
  const seated = {};
  try {
    for (const role of ['game', 'settlement']) {
      const slots = slotsForRole(contract, role);
      const picked = selectCommittee({ entries, contract, role, exclude, committeeSeed: seed, count: slots });
      seated[role] = picked.map((e) => toHex(e.pubkey));
    }
  } catch (e) { return { ok: false, why: e.message }; }
  const need = receiptsNeeded(slotsForRole(contract, 'settlement'));
  if (seated.settlement.length < need) return { ok: false, why: `the draw at H seats ${seated.settlement.length}, fewer than the threshold ${need}: no reseat (the table is VOID until its regular seating)` };
  return { ok: true, seated };
}

/** What each member of an early reseat's new seating signs (the page counts threshold of them, ruling 7). */
export function reseatDigest(r) {
  return taggedHash(RESEAT_TAG, reseatCat([fromHex(r.anchor), reseatU32(r.scope), fromHex(r.base), reseatU32(r.keyEpoch), reseatU32(r.H), fromHex(r.blockHash),
    reseatKeysBytes(r.seated.game), reseatKeysBytes(r.seated.settlement), reseatKeysBytes(reseatSortHex(r.excluded))]));
}

/**
 * AN EARLY RESEAT AS A SEAT SERVES IT AND A PAGE CHECKS IT (ruling 7): its words are f+1 valid STALLED words of the seating it replaces
 * (`nodes`, scope `scope`, the table's settlement `slots`), its H and exclusions are theirs (reseatTrigger), and threshold members of its new settlement seating signed it
 * (`sigs` [{ node, sig }], gathered by the caller from the seats' answers). The draw itself (census at H) is the seats': a page holds no census
 * at H; every member that signs drew it from its own chain. { ok, seated, H } or { ok: false, why }.
 */
export function reseatChecks(r, { anchor, scope, nodes, sigs, verify, slots }) {
  try {
    if (!r || r.anchor !== (typeof anchor === 'string' ? anchor : toHex(anchor)) || r.scope !== scope) return { ok: false, why: 'an early reseat of another seating' };
    if (!r.seated || !Array.isArray(r.seated.game) || !Array.isArray(r.seated.settlement) || !r.seated.settlement.every(isReseatHex32) || !r.seated.game.every(isReseatHex32))
      return { ok: false, why: 'an early reseat names its seated members' };
    if (!isReseatHex32(r.blockHash)) return { ok: false, why: 'an early reseat names the block at H' };
    const t = reseatTrigger(r.words, { anchor, scope, nodes, verify });
    if (!t.ok) return { ok: false, why: t.why };
    if (t.keyEpoch !== r.keyEpoch || t.H !== r.H || t.excluded.join() !== reseatSortHex(r.excluded || []).join() || t.base !== r.base)
      return { ok: false, why: 'its H, key epoch or exclusions are not its words\'' };
    const out = new Set(t.excluded);
    if ([...r.seated.game, ...r.seated.settlement].some((k) => out.has(k))) return { ok: false, why: 'it seats a node its words leave out' };
    const need = receiptsNeeded(slots);
    if (r.seated.settlement.length < need) return { ok: false, why: `it seats ${r.seated.settlement.length}, fewer than the threshold ${need}` };
    const digest = reseatDigest(r);
    const by = new Set();
    for (const s of sigs || []) {
      if (!s || !r.seated.settlement.includes(s.node) || by.has(s.node)) continue;
      try { if (verify(fromHex(s.sig), digest, fromHex(s.node))) by.add(s.node); } catch { /* not counted */ }
    }
    if (by.size < need) return { ok: false, why: `${by.size} of its new seating signed it, ${need} needed` };
    return { ok: true, seated: r.seated, H: r.H, signed: by.size };
  } catch (e) { return { ok: false, why: e.message }; }
}

/**
 * WHICH SEATING A WORD'S MEMBERS ARE, PROVED (ruling 3: "f+1 distinct SEATED members"): a STALLED word may carry, unsigned beside it, the
 * settlement seating certificate its signer holds for the table (`cert` hex, `certIndex` the check-in it is of, 0 the table's first round).
 * A verifier that does not seat the same members itself (a seat the table did not draw, or the page) takes the words' node set as the
 * seating when such a certificate verifies against ITS OWN draw of the table (every seated member signed it, in score order) at an index not
 * past the round's, and seats exactly those members. `drawn` the verifier's draw (keys), `slots` the settlement slots. true / false.
 */
export function wordsSeatingProved(words, { anchor, seriesId, roundIndex, nodesHex, drawn, slots, verify }) {
  const want = reseatSortHex(nodesHex).join();
  for (const w of words || []) {
    if (!w || typeof w.cert !== 'string' || !/^[0-9a-f]+$/.test(w.cert) || w.cert.length > 8192) continue;
    const idx = Number.isInteger(w.certIndex) && w.certIndex >= 0 ? w.certIndex : 0;
    if (Number.isInteger(roundIndex) && idx > roundIndex) continue;
    let roundId;
    try { roundId = idx > 0 && seriesId ? seriesRoundIdOf(seriesId, idx) : (typeof anchor === 'string' ? fromHex(anchor) : anchor); } catch { continue; }
    const v = verifySeating(fromHex(w.cert), { roundId, role: 'settlement', drawn, slots, verify });
    if (v.ok && reseatSortHex(v.seating.seated).join() === want) return true;
  }
  return false;
}
