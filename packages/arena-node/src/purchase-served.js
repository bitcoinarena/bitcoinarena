// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SERVED LIST A PURCHASE PAID, AS A SEAT REBUILDS IT (POST /item-purchase, server.js): merged from this seat's own FINALs and every seat's,
// by the censuses this seat checked, the one that gives the record's root. A record of layout 38 (kanban #7598, protocol purchase.js) is
// merged only with each series' template at hand; a record of an older layout as before.
import { servedNodes, mergeServedRounds, undrawnRootTaken, SERVED_HELD_MAX, SERVED_COMMITTEE_MAX } from '../../arena-protocol/src/served-nodes.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { splitSignedFinalSig, decodeFinalSig } from '../../arena-protocol/src/final-sig.js';
import { PURCHASE_DRAWN_LAYOUT_ENDS, purchaseCheckDigest } from '../../arena-protocol/src/purchase.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

// The series one record's window can make this seat ask for: a day has one grid per game and line, about twenty with tails and the days the
// window touches, and templateReader keeps 64. Ids past that are what a seat made up, and are not asked for.
export const PURCHASE_SERIES_MAX = 64;
// half of templateReader's asks at a time, so that a second purchase is not turned away unasked
export const PURCHASE_SERIES_AT_ONCE = 4;
export const PURCHASE_SERIES_MS = 10000;
// POST /item-purchase/check: the window a buyer asks about ends now - at most this long ago, at most this far ahead of this seat's clock
export const PURCHASE_CHECK_AGE_MS = 10 * 60 * 1000;
export const PURCHASE_CHECK_AHEAD_MS = 60 * 1000;

// POST /item-purchase/check, which anyone may ask without a signature: one ask at a time, the others wait at most this long
export const PURCHASE_CHECK_WAIT_MS = 5000;
export const PURCHASE_CHECK_KEPT_MS = 10 * 60 * 1000;
export const PURCHASE_CHECK_KEPT = 64;
// the body of a check: the hand-in carries the same evidence with the record and the nodes on top, under the body limit of 8 MiB
export const PURCHASE_CHECK_BODY_MOST = 6 * 1024 * 1024;
// signature checks between two pauses of the main thread
export const PURCHASE_CHECK_SLICE = 50;
// the hand-on of a purchase with what was brought: this long after it was kept, and what a seat answers to GET /items is read up to this
export const PURCHASE_HAND_ON_AFTER_MS = 30000;
export const PURCHASE_ITEMS_BYTES_MOST = 4 * 1024 * 1024;

/** One `fn` at a time; a caller that waited `waitMs` for its turn gets null and runs nothing. */
export function oneAtATime({ waitMs = PURCHASE_CHECK_WAIT_MS } = {}) {
  let running = null;
  return async (fn) => {
    const until = Date.now() + waitMs;
    while (running) {
      const left = until - Date.now();
      if (left <= 0) return null;
      let timer;
      await Promise.race([running, new Promise((res) => { timer = setTimeout(res, left); })]);
      clearTimeout(timer);
    }
    let done; running = new Promise((res) => { done = res; });
    try { return await fn(); } finally { running = null; done(); }
  };
}

/** The answers of the last `most` asks by the hash of their body, each for `forMs`. */
export function checkMemory({ most = PURCHASE_CHECK_KEPT, forMs = PURCHASE_CHECK_KEPT_MS, now = () => Date.now() } = {}) {
  const kept = new Map();
  return {
    get(key) { const x = kept.get(key); if (!x) return null; if (now() - x.at >= forMs) { kept.delete(key); return null; } return x.answer; },
    set(key, answer) { kept.delete(key); kept.set(key, { at: now(), answer }); while (kept.size > most) kept.delete(kept.keys().next().value); },
  };
}

/**
 * `judge(verify) -> { ok, ... }` without its signature checks holding the main thread. First it runs as if every signature verified: a
 * no then (a wrong root, a round not brought) is answered with no signature checked. Else what was asked is checked, at most `slice`
 * before each `pause`, and judged again, until a run asks nothing unchecked - that run's answer is exact.
 */
export async function signaturesSliced(judge, verify, { slice = PURCHASE_CHECK_SLICE, pause = () => new Promise((res) => setImmediate(res)) } = {}) {
  const seen = new Map();
  for (let first = true; ; first = false) {
    const ask = new Map();
    const got = await judge((sg, m, k) => {
      const key = `${toHex(sg)}:${toHex(m)}:${toHex(k)}`;
      if (seen.has(key)) return seen.get(key);
      ask.set(key, [sg, m, k]);
      return true;
    });
    if (!ask.size || (first && !got.ok)) return got;
    let n = 0;
    for (const [key, [sg, m, k]] of ask) {
      if (n++ % slice === 0) await pause();
      let good = false; try { good = verify(sg, m, k) === true; } catch { good = false; }
      seen.set(key, good);
    }
  }
}

/**
 * (series id hex) -> template or null, for every series the copies of `held` name: this seat's own `template` first, else `fetchTemplate`
 * once per series, all inside `totalMs`, at most `max` of them - the ones most answers name first, so one seat's made-up ids do not push
 * out the series the others name.
 */
export async function purchaseTemplates(held, { template = () => null, fetchTemplate = async () => null, max = PURCHASE_SERIES_MAX, atOnce = PURCHASE_SERIES_AT_ONCE, totalMs = PURCHASE_SERIES_MS } = {}) {
  const named = new Map();   // series id -> the answers naming it
  (held || []).forEach((seat, at) => {
    for (const r of Array.isArray(seat) ? seat : []) {
      if (!r || !(r.contract instanceof Uint8Array)) continue;
      let c; try { c = decodeRoundContract(r.contract); } catch { continue; }
      if (c.seriesId === undefined || c.seriesId === null) continue;
      const id = toHex(c.seriesId);
      if (!named.has(id)) named.set(id, new Set());
      named.get(id).add(at);
    }
  });
  const have = new Map(), ask = [];
  for (const [id] of [...named].sort((a, b) => b[1].size - a[1].size)) {
    let t = null; try { t = template(id); } catch { t = null; }
    if (t) have.set(id, t); else if (ask.length < max) ask.push(id);
  }
  let over = false, timer;
  const limit = new Promise((res) => { timer = setTimeout(() => { over = true; res(); }, totalMs); });
  let next = 0;
  const worker = async () => {
    while (!over && next < ask.length) {
      const id = ask[next++];
      try { const t = await fetchTemplate(id); if (t && !over) have.set(id, t); } catch { /* not read: not credited */ }
    }
  };
  await Promise.race([Promise.all(Array.from({ length: atOnce }, worker)), limit]);
  clearTimeout(timer);
  return (idHex) => have.get(idHex) || null;
}

/** Has a record of an older layout than 38 passed the end set for it at this height? Never while none is set. */
export const purchaseLayoutEnded = (p, height, ends = PURCHASE_DRAWN_LAYOUT_ENDS) => !p.series && ends !== null && Number(height) >= ends;

// the yes rows of a hand-in that are read
export const PURCHASE_YES_ROWS_MOST = 64;

/**
 * ENOUGH OTHER NODES SAID YES (kanban #7968): a node without a yes of its own takes a purchase when `checked` holds valid yeses
 * (POST /item-purchase/check) over the record's own values from N - floor((N - 1) / 3) distinct keys of ONE census of N keys this node
 * checked itself - `bonded()`, else each set of `recentKeySets()` alone, never a union. A row of a key outside the set costs no signature
 * check; only the first row of a key is read, and it is checked once across the sets: at most PURCHASE_YES_ROWS_MOST checks.
 */
export function othersYes(p, checked, { bonded, recentKeySets, verify }) {
  if (!Array.isArray(checked)) return false;
  const rows = new Map();   // node key -> the signature of its first row
  for (const x of checked.slice(0, PURCHASE_YES_ROWS_MOST)) if (x && typeof x.node === 'string' && !rows.has(x.node)) rows.set(x.node, x.signature);
  const digest = purchaseCheckDigest(p), said = new Map();
  const yes = (node) => {
    if (!said.has(node)) {
      let good = false; try { good = verify(fromHex(rows.get(node)), digest, fromHex(node)) === true; } catch { good = false; }
      said.set(node, good);
    }
    return said.get(node);
  };
  const enough = (keys) => {
    if (!keys || !keys.size) return false;
    const need = keys.size - Math.floor((keys.size - 1) / 3), among = [...rows.keys()].filter((node) => keys.has(node));
    return among.length >= need && among.filter(yes).length >= need;
  };
  return enough(bonded()) || recentKeySets().some(enough);
}

/**
 * WHAT GOES ON TO THE OTHER SEATS with a purchase kept here for the first time: only what was used, written anew, never the body as it came
 * (each seat that keeps it hands it on again). The yes rows that read, at most 64, and with them `nodes` (those of the root it was kept
 * under) as { key, rounds }; `rows` the rounds brought, null when this seat's yes passed the list.
 */
export function purchaseHandOn({ purchase, signature, checked, nodes, rows }) {
  const hexOf = (x, n) => typeof x === 'string' && x.length === n && /^[0-9a-f]+$/.test(x);
  const yes = (Array.isArray(checked) ? checked : []).filter((x) => x && hexOf(x.node, 64) && hexOf(x.signature, 128))
    .slice(0, PURCHASE_CHECK_KEPT).map(({ node, signature }) => ({ node, signature }));
  return JSON.stringify({ purchase, signature,
    ...(yes.length ? { checked: yes, nodes: nodes.map(({ key, rounds }) => ({ key, rounds })) } : {}),
    ...(rows ? { served: rows.filter((r) => r.committee.length <= SERVED_COMMITTEE_MAX).map((r) => ({ roundId: toHex(r.roundId), committee: r.committee.map(toHex),
      finals: r.finals.map(toHex), contract: r.contract ? toHex(r.contract) : null })) } : {}) });
}

/**
 * THE HAND-ON WITH WHAT WAS BROUGHT (kanban #7968): the page hands its evidence to every seat itself, and every seat passing it to all others
 * at once would be the square of it. After `wait()` each seat is asked whether it holds the purchase (GET /items), and only one that does not
 * say so (not listed, no answer, unreadable, not 200) gets POST /item-purchase. `body` is the text, or makes it: called once, and only when a
 * seat lacks the purchase. `read(response, bytes)` reads an answer up to a bound. Never throws; one seat's error stops no other.
 */
export async function handOnWhereMissing({ seats, id, player, body, fetch, wait, read }) {
  try { await wait(); } catch { return; }
  let made;
  const text = () => (made ||= Promise.resolve(typeof body === 'function' ? body() : body));
  await Promise.all(seats.map(async (s) => {
    try {
      let holds = false;
      try {
        const r = await fetch(`${s}/items?player=${player}`, { signal: AbortSignal.timeout(10000) });
        holds = r.status === 200 && (await read(r, PURCHASE_ITEMS_BYTES_MOST)).items.some((x) => x && x.id === id);
      } catch { holds = false; }
      if (!holds) await fetch(`${s}/item-purchase`, { method: 'POST', body: await text(), signal: AbortSignal.timeout(60000) });
    } catch { /* that seat does not get it from here */ }
  }));
}

/**
 * THE MERGE OF ONE RECORD. `held` the answers' rounds, held[0] this seat's own (`ownHeld`: it is there, and `ownPublished` filters it for a
 * drawn merge; `ownContract` rid -> the encoded contract this seat holds of it, or null); `servedDraw` Roster#servedDraw; `bonded()` and `recentKeySets()` the censuses; `network` and `height` for the undrawn
 * fallback of the oldest records. Returns servedNodes' answer - the one giving the record's root, else the first.
 */
export async function purchaseServed({ p, held, ownHeld, ownPublished, ownContract = () => null, servedDraw, template, fetchTemplate, bonded, recentKeySets, network, height, fromMs, toMs, verify }) {
  const heldIn = held.filter(Boolean), want = toHex(p.servedRoot);
  let heldDrawn = heldIn.length && ownHeld ? [ownPublished(heldIn[0]), ...heldIn.slice(1)] : heldIn;
  // a record of layout 38: this seat's own rounds carry their contract too, for their series' template and their threshold
  if (p.series && heldIn.length && ownHeld) heldDrawn = [heldDrawn[0].map((r) => ({ ...r, contract: ownContract(r.roundId) })), ...heldIn.slice(1)];
  const series = p.series ? await purchaseTemplates(heldDrawn, { template, fetchTemplate }) : null;
  const drawnBy = series ? (rid, c) => servedDraw(rid, c, { template: series }) : servedDraw;
  // `nodesOf`: the census keys it was merged under (kanban #7968)
  const mergedBy = (keys, drawn = drawnBy) => ({ ...servedNodes({ rounds: mergeServedRounds(drawn ? heldDrawn : heldIn, { bonded: keys, drawn, strict: !!series }).rounds, fromMs, toMs, verify }), nodesOf: keys });
  let merged = mergedBy(bonded());   // kanban #2739, #3147: only drawn committees
  if (merged.root !== want) for (const keys of recentKeySets()) { const m = mergedBy(keys); if (m.root === want) { merged = m; break; } }
  // kanban #3147 / #3867 (RULED 2026-11-28): a purchase marked drawn (layout 37, and 38) is kept only under this seat's drawn merge - no fallback.
  // One of an earlier layout (a page from before the draw) is still taken under the undrawn merge, only below the network's named cutoff height
  // (UNDRAWN_PURCHASE_CUTOFF, set after the drawing page is live) - nothing already paid is refused before it
  if (merged.root !== want && undrawnRootTaken({ drawn: !!p.drawn, network, height }))
    for (const keys of [bonded(), ...recentKeySets()]) { const m = mergedBy(keys, null); if (m.root === want) { merged = m; break; } }
  return merged;
}

/**
 * WHAT A BUYER BRINGS (kanban #7968): the rounds behind the root he paid, as GET /served hands them. -> rows `heldOf` reads; throws when it
 * does not read - more rows than one answer holds, more FINALs in a row than a committee has seats, or a round named twice (a repeat
 * would count as a second answer's vote for its committee once the rows are split into several answers).
 */
export function readEvidence(served, heldOf) {
  if (!Array.isArray(served) || served.length > SERVED_HELD_MAX) throw new Error(`served is a list of at most ${SERVED_HELD_MAX} rounds`);
  const seen = new Set();
  return served.map((x) => {
    if (!x || !Array.isArray(x.finals) || x.finals.length > SERVED_COMMITTEE_MAX) throw new Error(`a round of served holds at most ${SERVED_COMMITTEE_MAX} FINALs`);
    const r = heldOf(x), id = toHex(r.roundId);
    if (seen.has(id)) throw new Error(`served names the round ${id.slice(0, 16)} twice`);
    seen.add(id);
    return r;
  });
}

// Is the buyer asked to bring this seat's own round: a FINAL of it that reads, is about it, is signed by a key of its committee and at a time in
// [fromMs, toMs). No signature check: the seat checked its own when it stored them. An unreadable one counts for nothing.
function hasFinalOfWindow({ roundId, committee, finals }, fromMs, toMs) {
  const rid = toHex(roundId), keys = new Set((committee || []).map(toHex));
  return finals.some((bytes) => {
    try {
      const x = decodeFinalSig(splitSignedFinalSig(bytes).body);
      return toHex(x.roundId) === rid && keys.has(toHex(x.signerPubkey)) && x.signedAtMs >= BigInt(fromMs) && x.signedAtMs < BigInt(toMs);
    } catch { return false; }
  });
}

/**
 * THE MERGE OVER THE BUYER'S EVIDENCE, for the hand-in and for POST /item-purchase/check alike: this seat's own rounds and what was brought,
 * no seat asked, the draw's merge only (never the undrawn fallback). `rows` is cut into as many answers as the network has seats (`answers`),
 * so an honest list has the checks a list asked of the seats has (servedNodes, SERVED_CHECKS_MAX an answer). (kanban #7968) Every one of this
 * seat's own rounds with a FINAL of the window must be among the rows, otherwise the evidence is refused. Not one with a committee key outside the census the merge was made under (a node that
 * left since): it counts for nobody, here as in the buyer's own list, and asking for it left nobody able to buy for a day. -> { ok, why, root, merged, again? } - a no of the list is asked anew (`again`):
 * a spent draw budget or a census still being read passes.
 */
export async function purchaseOnEvidence({ p, own, rows, answers = 1, ownPublished, ownContract, servedDraw, template, bonded, recentKeySets, fromMs, toMs, verify }) {
  if (!p.drawn) return { ok: false, why: 'only a purchase marked drawn is judged by what is brought', root: null, merged: null };
  const parts = Array.from({ length: Math.max(1, answers) }, () => []);
  rows.forEach((r, i) => parts[i % parts.length].push(r));
  const mine = ownPublished(own);
  const merged = await purchaseServed({ p, held: [own, ...parts], ownHeld: true, ownPublished, ownContract, servedDraw, template, bonded, recentKeySets, fromMs, toMs, verify });
  const brought = new Set(rows.map((r) => toHex(r.roundId)));
  const inCensus = (r) => !merged.nodesOf || (r.committee || []).every((k) => merged.nodesOf.has(toHex(k)));
  const missing = mine.find((r) => !brought.has(toHex(r.roundId)) && inCensus(r) && hasFinalOfWindow(r, fromMs, toMs));
  if (missing) return { ok: false, why: `this seat holds a round of the window that was not brought: ${toHex(missing.roundId)}`, root: merged.root, merged, again: true };
  if (merged.root !== toHex(p.servedRoot)) return { ok: false, why: `what was brought reads as the served list ${merged.root.slice(0, 8)} here, the purchase names ${toHex(p.servedRoot).slice(0, 8)}`, root: merged.root, merged, again: true };
  return { ok: true, why: null, root: merged.root, merged };
}
