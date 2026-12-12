// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PROJECT PROPOSALS ON BITCOIN-ARENA.IO (§27A.9.32026-10-17: "Add a Project Proposals section to the website
// where people can comment and review"; "Anyone can do a proposal to pay out"). The homepage reads the proposals the network's nodes
// hold (GET /funding) and shows one only when at least `needed` of them hold it; it builds a proposal or a comment as the seats read
// them (arena-protocol funding.js), signs it with the visitor's own key - an nsec, or a key kept in that browser - and hands it to
// every node (POST /funding), which keep it and pass it on. The curve is the page's (arena-curve.js, globalThis.ARENA_CURVE: pointX,
// signSchnorr), passed in as `curve` - this bundle carries no crypto of its own.
import { encodeFundingProposal, decodeFundingProposal, fundingProposalId, encodeFundingComment, decodeFundingComment, fundingCommentId, FUNDING_SIG_BYTES } from '../../arena-protocol/src/funding.js';
import { bech32Encode, bech32Decode, convertBits } from '../../arena-protocol/src/bech32.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodePlayerName, decodePlayerName, playerNameId } from '../../arena-protocol/src/player-name.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { displayNameFromKey } from '../../arena-protocol/src/display-name.js';
import { answerJsonUpTo } from './reread.js';

const fundingBaseOf = (n) => String(n).replace(/^ws(s?):/, 'http$1:').replace(/\/+$/, '');
const fundingMost = (xs) => { const c = new Map(); for (const x of xs) c.set(x, (c.get(x) || 0) + 1); return [...c.entries()].sort((a, b) => b[1] - a[1])[0] || [null, 0]; };

// ONE SEAT'S /funding ANSWER IS BOUNDED (kanban #4560, audit wf20-c0-page-custody-1; the #1684 / #1864 pattern): one seat answered with
// 20,000 copies of a name record, or 20,000 comments under a proposal honest seats hold, each with a made-up signature - 20,000 BIP-340
// verifies a read on the page's main thread (about a minute frozen, the proposals page with it). An answer is read up to
// FUNDING_ANSWER_MAX_BYTES, and each seat may cost the page at most FUNDING_VERIFIES_PER_SEAT signature checks a read (names and
// comments together) of records not already checked in that read - an honest record every seat hands is checked once, by whichever
// seat hands it first with budget left; what a seat hands beyond its budget is not shown from that seat.
export const FUNDING_ANSWER_MAX_BYTES = 8 * 1024 * 1024;
export const FUNDING_VERIFIES_PER_SEAT = 1000;

const curveOf = (curve) => { const c = curve || globalThis.ARENA_CURVE; if (!c || typeof c.pointX !== 'function') throw new Error('no curve loaded (arena-curve.js)'); return c; };
/** A visitor's key: 32 random bytes the curve takes, or the one an nsec names. */
export function newProposalKey(curve) {
  const c = curveOf(curve);
  for (;;) { const k = crypto.getRandomValues(new Uint8Array(32)); try { c.pointX(k); return k; } catch { /* outside the group: again */ } }
}
export function keyOfNsec(nsec) {
  const d = bech32Decode(String(nsec).trim().toLowerCase());
  if (!d || d.hrp !== 'nsec') throw new Error('that is not an nsec');
  const k = Uint8Array.from(convertBits(d.words, 5, 8, false));
  if (k.length !== 32) throw new Error('an nsec names 32 bytes');
  return k;
}
export const npubOf = (sk, curve) => bech32Encode('npub', convertBits(curveOf(curve).pointX(sk), 8, 5, true));
export const npubOfKey = (pkHex) => bech32Encode('npub', convertBits(fromHex(pkHex), 8, 5, true));

/**
 * What the nodes hold: every proposal at least `needed` of them hold (counted by seats), its stage as more than half of those
 * seats say (else `undecided`), and every comment whose signed hex checks here (kanban #2138, #2203, #2294). Answers { ok, tip, network, proposals, agreeing, asked }.
 */
export async function fetchProposals({ nodes, needed = 5, fetcher = (u, o) => fetch(u, o), timeoutMs = 10000, verify = null } = {}) {
  const asked = [...new Set((nodes || []).map(fundingBaseOf))];
  const answers = (await Promise.all(asked.map(async (b) => {
    try { const r = await fetcher(`${b}/funding`, { signal: AbortSignal.timeout(timeoutMs) }); return r.ok ? await answerJsonUpTo(r, FUNDING_ANSWER_MAX_BYTES) : null; } catch { return null; }
  }))).filter((a) => a && Array.isArray(a.proposals));
  const budgets = new Map(answers.map((a) => [a, { left: FUNDING_VERIFIES_PER_SEAT }]));   // kanban #4560: verifies each seat may cost
  const spend = (b) => { if (!b || b.left <= 0) return false; b.left--; return true; };
  if (answers.length < needed) return { ok: false, why: `only ${answers.length} of ${asked.length} nodes answered, and ${needed} must`, asked: asked.length };
  // ONE VIEW PER SEAT (kanban #2138, #2203, #2294): a seat that lists the same hex five times is one seat - `holding`, the stage
  // and the comments are counted by seats, never by entries
  const by = new Map();
  for (const a of answers) {
    const mine = new Set();
    for (const p of a.proposals) {
      if (!p || typeof p.hex !== 'string' || mine.has(p.hex)) continue;
      mine.add(p.hex);
      const had = by.get(p.hex) || { views: [], budgets: [] };
      had.views.push(p); had.budgets.push(budgets.get(a));
      by.set(p.hex, had);
    }
  }
  // EVERY PLAYER'S NAME (PIP, player-name.js): the newest record any node holds whose signature this page checks itself - a node can
  // leave a name out, never write one; without `verify` (a test) the nodes' word is taken
  const names = new Map();
  const nameChecked = new Map();   // kanban #4560: a name record's hex checked once per read (its decoded record, or null)
  for (const a of answers) for (const n of Array.isArray(a.names) ? a.names : []) {
    if (!n || typeof n !== 'object') continue;
    const player = String(n.player || '').toLowerCase(); if (!/^[0-9a-f]{64}$/.test(player)) continue;
    if (verify) { const hex = String(n.hex || '').toLowerCase();
      if (!nameChecked.has(hex)) {
        if (!spend(budgets.get(a))) continue;   // this seat's checks are spent: its further rows are not taken
        let rec = null; try { const bytes = fromHex(hex);
          if (bytes.length > 64) { const d = decodePlayerName(bytes.slice(0, -64)); if (verify(bytes.slice(-64), playerNameId(d), d.player) === true) rec = d; } } catch { rec = null; }
        nameChecked.set(hex, rec);
      }
      const rec = nameChecked.get(hex);
      if (!(rec && toHex(rec.player) === player && rec.name === String(n.name) && String(rec.atMs) === String(n.atMs))) continue; }
    const had = names.get(player);
    if (!had || BigInt(n.atMs) > BigInt(had.atMs)) names.set(player, { name: String(n.name), atMs: String(n.atMs) });
  }
  const proposals = [];
  const checked = new Map();   // a comment hex checked once per read
  for (const { views, budgets: seatBudgets } of by.values()) {
    if (views.length < needed) continue;
    // WHAT IS SHOWN IS WHAT WAS SIGNED (kanban #1617): the id, purpose, amount, Lightning address, author, network and height come
    // from the signed hex the `needed` seats agree on, decoded here - never from the JSON beside it, which is only the first seat's
    // word (views[0]) and could dress a real signature in another proposal's text. A hex that does not decode, or (with `verify`)
    // whose signature does not verify, is not shown.
    let p;
    try {
      const bytes = fromHex(String(views[0].hex || ''));
      if (bytes.length <= FUNDING_SIG_BYTES) continue;
      const o = decodeFundingProposal(bytes.slice(0, -FUNDING_SIG_BYTES)), id = fundingProposalId(o);
      if (verify && verify(bytes.slice(-FUNDING_SIG_BYTES), id, o.author) !== true) continue;
      p = { id: toHex(id), purpose: o.purpose, amountSats: String(o.amountSats), lnurl: o.lnurl, author: toHex(o.author), network: toHex(o.networkId),
        publishedHeight: o.publishedHeight };
    } catch { continue; }
    // THE STAGE MOST SEATS GIVE (kanban #2138, #2203, #2294): one view per seat; a stage is shown only when more than half of the
    // seats holding the proposal give it - else it is shown as undecided. The signal count is the median seat's.
    const stageOf = (x) => JSON.stringify([x.signal && x.signal.state, x.vote && x.vote.state, x.cancelled || null]);
    const [stageKey, stageSeats] = fundingMost(views.map(stageOf));
    // AND WHAT IS SHOWN WITH IT, BY MOST OF THOSE SEATS (kanban #2494, #1489 a44-refute-17-s2-1): the vote's count and last block, the
    // signal's end, supporters and active nodes were the first-listed seat's JSON among those giving the stage - one seat listed first
    // set "YES 99%" beside six honest seats' 12 %. The version most of the seats giving the stage hand is shown
    let v = null;
    if (stageSeats * 2 > views.length) {
      const agree = views.filter((x) => stageOf(x) === stageKey);
      const shownOf = (x) => JSON.stringify([x.signal || null, x.vote || null, x.cancelled || null]);
      const [shownKey] = fundingMost(agree.map(shownOf));
      v = agree.find((x) => shownOf(x) === shownKey);
    }
    const counts = views.map((x) => (Array.isArray(x.signals) ? x.signals.length : 0)).sort((a, b) => a - b);
    proposals.push({ id: p.id, purpose: p.purpose, amountSats: String(p.amountSats), lnurl: p.lnurl, author: p.author, network: p.network,
      publishedHeight: p.publishedHeight, signal: v ? v.signal : null, vote: v ? v.vote || null : null, cancelled: v ? v.cancelled || null : null, undecided: !v,
      signals: counts[Math.floor((counts.length - 1) / 2)],
      comments: fundingComments(views, p.id, { needed, verify, checked, budgets: seatBudgets, spend }), holding: views.length });
  }
  // PIP NUMBERS (2026-10-17: "Project improvement proposals, PIP - each item set to vote is prefixed with PIP"): the earliest
  // published is PIP-1 - by its published block, then its id - so a number never changes once the proposals before it are held
  [...proposals].sort((a, b) => a.publishedHeight - b.publishedHeight || (a.id < b.id ? -1 : 1)).forEach((p, i) => { p.pip = i + 1; });
  proposals.sort((a, b) => b.publishedHeight - a.publishedHeight);
  const tips = answers.map((a) => Number(a.tip)).filter(Number.isInteger).sort((a, b) => a - b);
  return { ok: true, tip: tips.length ? tips[Math.floor(tips.length / 2)] : null, proposals, names: Object.fromEntries(names), agreeing: answers.length, asked: asked.length };
}

/**
 * A proposal's comments from its seats' views (kanban #2138, #2203, #2294): a comment is shown as its signed hex says - decoded here,
 * its id recomputed, its proposal this one and (with `verify`) its writer's signature checked - so no seat can rewrite one or write
 * one under another key. A comment a seat hands without its hex (a seat on an older build) is shown only when `needed` seats hand the
 * same one field for field; without `verify` (a test) the version most seats hand is taken.
 */
function fundingComments(views, proposalId, { needed, verify, checked, budgets = [], spend = () => true }) {
  const signed = new Map(), bare = new Map();
  const field = (c) => JSON.stringify([String(c.id), String(c.parent), String(c.author), Number(c.atHeight), String(c.text)]);
  for (const [vi, view] of views.entries()) {
    const seen = new Set();
    for (const c of Array.isArray(view.comments) ? view.comments : []) {
      if (!c || typeof c !== 'object') continue;
      if (typeof c.hex === 'string' && c.hex) {
        const hex = c.hex.toLowerCase();
        if (!checked.has(hex)) {
          if (verify && !spend(budgets[vi])) continue;   // kanban #4560: this seat's checks are spent
          let got = null;
          try {
            const bytes = fromHex(hex);
            if (bytes.length > FUNDING_SIG_BYTES) {
              const o = decodeFundingComment(bytes.slice(0, -FUNDING_SIG_BYTES)), id = fundingCommentId(o);
              if (!verify || verify(bytes.slice(-FUNDING_SIG_BYTES), id, o.author) === true)
                got = { id: toHex(id), proposal: toHex(o.proposalId), parent: toHex(o.parentId), author: toHex(o.author), atHeight: o.atHeight, text: o.text };
            }
          } catch { got = null; }
          checked.set(hex, got);
        }
        const got = checked.get(hex);
        if (got && got.proposal === proposalId) signed.set(got.id, { id: got.id, parent: got.parent, author: got.author, atHeight: got.atHeight, text: got.text });
        continue;
      }
      const k = field(c); if (seen.has(k)) continue; seen.add(k);
      const id = String(c.id), had = bare.get(id) || new Map();
      const e = had.get(k) || { c: { id, parent: String(c.parent), author: String(c.author), atHeight: Number(c.atHeight), text: String(c.text) }, seats: 0 };
      e.seats++; had.set(k, e); bare.set(id, had);
    }
  }
  for (const [id, versions] of bare) {
    if (signed.has(id)) continue;
    const best = [...versions.values()].sort((a, b) => b.seats - a.seats)[0];
    if (!verify || best.seats >= needed) signed.set(id, best.c);
  }
  return [...signed.values()].sort((a, b) => a.atHeight - b.atHeight || (a.id < b.id ? -1 : 1));
}

/** The network the nodes run, as most of them name it (GET /network). */
export async function fetchNetworkId({ nodes, needed = 5, fetcher = (u, o) => fetch(u, o), timeoutMs = 10000 } = {}) {
  const ids = (await Promise.all([...new Set((nodes || []).map(fundingBaseOf))].map(async (b) => {
    try { const r = await fetcher(`${b}/network`, { signal: AbortSignal.timeout(timeoutMs) }); if (!r.ok) return null; const j = await r.json(); return j && j.manifest ? String(j.manifest.networkId).toLowerCase() : null; } catch { return null; }
  }))).filter((x) => /^[0-9a-f]{64}$/.test(x || ''));
  const [id, n] = fundingMost(ids);
  return n >= needed ? id : null;
}

/** A proposal or a comment, signed: the hex the nodes take (body || BIP340 signature over its id). */
export function signedProposal({ secretKey, networkId, publishedHeight, amountSats, lnurl, purpose, curve }) {
  const c = curveOf(curve);
  const p = { networkId: fromHex(networkId), author: c.pointX(secretKey), publishedHeight, amountSats: BigInt(amountSats), lnurl: String(lnurl).trim(), purpose: String(purpose) };
  const id = fundingProposalId(p);
  return { id: toHex(id), hex: toHex(Uint8Array.from([...encodeFundingProposal(p), ...c.signSchnorr(id, secretKey)])) };
}
export function signedComment({ secretKey, proposalId, parentId = null, atHeight, text, curve }) {
  const k = curveOf(curve);
  const c = { proposalId: fromHex(proposalId), parentId: parentId ? fromHex(parentId) : null, author: k.pointX(secretKey), atHeight, text: String(text) };
  const id = fundingCommentId(c);
  return { id: toHex(id), hex: toHex(Uint8Array.from([...encodeFundingComment(c), ...k.signSchnorr(id, secretKey)])) };
}

/**
 * THE PLAYER'S IN-GAME KEY (PIP, 2026-10-17: "Users can sign in with their ingame key"): the identity key a wallet seed makes -
 * the key the lobby, the board and the generated name use (identity.js) - and that generated name.
 */
export function forumIdentity(seedHex, curve) {
  const secret = identitySecretFor(fromHex(String(seedHex).toLowerCase()));
  const pubkey = curveOf(curve).pointX(secret);
  return { secret, pubkey: toHex(pubkey), generated: displayNameFromKey(pubkey) };
}
/** The name a player is shown by: its own from the nodes (`names` as fetchProposals answers), else the one made from its key. */
export const forumNameOf = (pkHex, names = {}) => { const n = names[String(pkHex).toLowerCase()]; return n && n.name ? n.name : displayNameFromKey(fromHex(String(pkHex))); };
/** A player's name, signed by its identity key ('' = back to its generated name): the hex a node takes as kind 'name'. */
export function signedName({ secretKey, networkId, name = '', atMs = Date.now(), curve }) {
  const c = curveOf(curve);
  const rec = { networkId: fromHex(networkId), player: c.pointX(secretKey), atMs: BigInt(atMs), name: String(name) };
  const id = playerNameId(rec);
  return { id: toHex(id), hex: toHex(Uint8Array.from([...encodePlayerName(rec), ...c.signSchnorr(id, secretKey)])) };
}

/** Hand a signed object to every node; kept when any took it (they pass it on to each other). */
export async function postFunding({ nodes, kind, hex, fetcher = (u, o) => fetch(u, o), timeoutMs = 15000 } = {}) {
  const asked = [...new Set((nodes || []).map(fundingBaseOf))];
  const res = await Promise.all(asked.map(async (b) => {
    try {
      const r = await fetcher(`${b}/funding`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, hex }), signal: AbortSignal.timeout(timeoutMs) });
      const j = await r.json().catch(() => ({}));
      return r.ok && j.ok !== false ? { ok: true } : { ok: false, why: j.why || `HTTP ${r.status}` };
    } catch (e) { return { ok: false, why: e.message }; }
  }));
  const took = res.filter((r) => r.ok).length;
  return took ? { ok: true, took, asked: asked.length } : { ok: false, why: (res.find((r) => r.why) || {}).why || 'no node answered', asked: asked.length };
}
