// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HANDOFF TO THE ROUND'S HOSTER (kanban #3978, #3925 step 4, spec §25B.1, §25B.2, §25B.4, §25B.5).
//
// A round of protocol 40 or later (TWO_ZERO_VERSION) is not played in the login page: its game is never framed by the page and never runs
// in the page's origin. The page enters and stakes as before, then navigates - a real navigation - to one node of the round's committee,
// https://<that node's own address>/play/<round_id>#<handoff>. The hoster's address is another origin, so the browser gives the game none
// of the page's storage: the seed, the wallet databases and the identity key stay where they are (§25B.4: "a fact of the browser, not a
// convention").
//
// THE HANDOFF is in the fragment, which a browser never sends to a server. It holds exactly the fields of §25B.4 - round, entry, game, the
// client hash expected, the entry's session key (it signs this entry's play frames and nothing else), the committee's verified keys and
// endpoints, the player's display name, the hoster's rank and node, an expiry and the login page's return address - and nothing else: a
// field that is not one of them is refused by name, not dropped, so a seed, a wallet key, an identity key or a note can never be handed
// over by a mistake in a caller.
//
// THE HOSTER: the committee in ascending order of taggedHash("ARENA/v1/Hoster", round_id || node_pubkey) (§25B.5; anyone computes it from
// the draw). The first whose own address is an origin of its own (hosting-origin.js, §25B.2) and proves the node key at GET /identity -
// bound to the host asked (seat-identity.js provenKeyAt, kanban #3800; the #3977 ruling: a claimed address counts only where it proves the
// key) - hosts. Probing /hosting/ready, the 2 s rule and the failover after a failed navigation are the next step (#3979, §25B.5).
//
// WHAT THE PAGE KEEPS: a record per round (round, game, the drawn keys, the hosters in rank order, the hoster it sent the player to, the
// expiry) in the page's own storage - for the result page's line (§25B.1: every hoster the player was sent to) and for the confirmation
// page's origin check (§25B.4). No session key, no secret: it is what the notice showed.
//
// MONEY DURING A ROUND (§25B.4): a game asks the page by opening the page's confirmation page (?confirm=<round>, a window of the page's
// origin) and posting it a request; the page takes a request only from that window's opener, only from the origin of a hoster it sent the
// player to in that round, only before the round's expiry, and only of a kind it knows, and signs nothing before the player confirms what
// it shows in its own words. Its answer goes back to that one origin.
//
// One scope with the rest of the page bundle (tools/bundle.js): every top-level name here starts with handoff/HANDOFF or confirm/CONFIRM.
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { hostingOriginOf } from '../../arena-protocol/src/hosting-origin.js';
import { provenKeyAt } from './seat-identity.js';
import { cutSignedResults, splitSignedResult, decodePlayerResult, resultId, RESULTS_FOR_FINAL } from '../../arena-protocol/src/result.js';

export const HANDOFF_VERSION = 1;
/** How long the notice stands before the page navigates (§25B.1: at least 2 seconds, skippable after that). */
export const HANDOFF_NOTICE_MS = 2000;
/** When the notice goes by itself (#3978 ruling 12083 (5)): at 5 s; at 2 s when the round already runs (a late join's clock is counting). */
export const HANDOFF_AUTO_MS = 5000;
export const HANDOFF_AUTO_RUNNING_MS = 2000;
/** The notice's times: { goNowMs, autoMs } - "Go now" from 2 s, by itself at 5 s, or at 2 s for a round already running. */
export const handoffNoticeTimes = ({ running = false } = {}) => ({ goNowMs: HANDOFF_NOTICE_MS, autoMs: running ? HANDOFF_AUTO_RUNNING_MS : HANDOFF_AUTO_MS });
/** The fragment's name: #arena-handoff=<base64url of the JSON>. */
export const HANDOFF_FRAGMENT = 'arena-handoff';
/** Where the page keeps its handoff records (its own origin's storage; no secret in them). */
export const HANDOFF_STORE_KEY = 'arena.handoff.v1';
const HANDOFF_KEEP = 16;

/** Whether a round (its contract, or its protocol version) is hosted by its nodes: protocol 40 or later (kanban #3921, §25B). */
export function handoffHostedRound(contractOrVersion) {
  const v = contractOrVersion && typeof contractOrVersion === 'object' ? contractOrVersion.protocolVersion : contractOrVersion;
  const n = Number(v);
  return Number.isInteger(n) && n >= TWO_ZERO_VERSION;
}

const handoffHex = (x, bytes) => {
  const h = x instanceof Uint8Array ? toHex(x) : String(x ?? '').toLowerCase();
  return new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(h) ? h : null;
};

/**
 * The hoster rank of a node for a round: taggedHash("ARENA/v1/Hoster", round_id || node_pubkey), 64 hex (§25B.5, confirmed by #3978 ruling
 * 12083 (4)); for a day round (#3986) round_id || entry_id || node_pubkey - each entry of a day round has its own hoster order.
 */
export function handoffRankKey(roundId, node, entryId = null) {
  const r = handoffHex(roundId, 32), k = handoffHex(node, 32), e = entryId === null || entryId === undefined ? null : handoffHex(entryId, 32);
  if (!r || !k) throw new Error('a hoster rank is over a 32-byte round id and a 32-byte node key');
  if (entryId !== null && entryId !== undefined && !e) throw new Error('a day round\'s hoster rank names a 32-byte entry id');
  const parts = [r, ...(e ? [e] : []), k];
  const msg = new Uint8Array(32 * parts.length);
  parts.forEach((x, i) => msg.set(fromHex(x), 32 * i));
  return toHex(taggedHash('ARENA/v1/Hoster', msg));
}

/**
 * THE ROUND'S HOSTERS IN RANK ORDER (§25B.5): `committee` [{ node, endpoint }] - the drawn keys and the address each answers at now (its
 * advert, or its newer checked announcement). Answers [{ node, endpoint, origin, why, rank }], rank 1 first; a node whose address is not an
 * origin of its own keeps its rank with origin null and the reason (it is passed over, never skipped silently). One key named twice is one.
 */
export function handoffHosters({ roundId, committee, dayEntryId = null }) {
  const seen = new Set(), rows = [];
  for (const c of committee || []) {
    const node = handoffHex(c && c.node, 32);
    if (!node || seen.has(node)) continue;
    seen.add(node);
    const endpoint = c && c.endpoint != null ? String(c.endpoint) : null;
    const o = endpoint ? hostingOriginOf(endpoint) : { origin: null, why: 'no address' };
    rows.push({ node, endpoint, origin: o.origin, why: o.why, key: handoffRankKey(roundId, node, dayEntryId) });
  }
  // A CLAIM ALONE SHARES NOTHING (kanban #3977 ruling, comment 12074): two keys naming one origin are not refused here - only the origin's own
  // proofs decide, asked by handoffPickHoster
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return rows.map(({ key, ...r }, i) => ({ ...r, rank: i + 1 }));
}

/**
 * THE HOSTER (§25B.2, §25B.5): the first of `hosters` (rank order) with an origin of its own at which `prove(origin)` answers its node key
 * (64 hex; the page passes provenKeyAt bound to that host). { ok, hoster: { node, origin, rank }, passed: [{ node, rank, why }] } or
 * { ok: false, why, passed }. `limit` how many it asks at most.
 */
export async function handoffPickHoster({ hosters, prove, limit = 7 }) {
  const passed = [];
  // WHAT EACH ORIGIN PROVED (kanban #3977 ruling, comment 12074, as arena-protocol provenHostingOrigins): asked once for every row that names
  // it; a key whose claimed origin proves another key takes nothing from that key, and an origin that proves two keys hosts neither
  const proofs = new Map(), asked = new Set();
  const ask = async (r) => {
    if (asked.has(r.node)) return; asked.add(r.node);
    let key = null; try { key = await prove(r.origin); } catch { key = null; }
    if (typeof key === 'string' && /^[0-9a-f]{64}$/i.test(key)) { if (!proofs.has(r.origin)) proofs.set(r.origin, new Set()); proofs.get(r.origin).add(key.toLowerCase()); }
  };
  const all = hosters || [];
  for (const h of all.slice(0, limit)) {
    if (!h.origin) { passed.push({ node: h.node, rank: h.rank, why: h.why || 'no hosting address' }); continue; }
    for (const r of all) if (r.origin === h.origin) await ask(r);
    const keys = proofs.get(h.origin) || new Set();
    if (keys.has(h.node) && keys.size === 1) return { ok: true, hoster: { node: h.node, origin: h.origin, rank: h.rank }, passed };
    const other = [...keys].find((k) => k !== h.node);
    passed.push({ node: h.node, rank: h.rank, why: keys.size > 1 && keys.has(h.node) ? `${h.origin} proves ${keys.size} node keys: one node, one origin`
      : other ? `${h.origin} proves another node key (${other.slice(0, 8)})` : `${h.origin} did not prove its node key at /identity` });
  }
  return { ok: false, why: 'no node of this round\'s committee proves its key at an address of its own: the round is not played through anyone else (§25B.5)', passed };
}

/** The page's own check of a hoster's address: GET /identity?nonce= at `origin`, bound to that host (kanban #3800); the key (64 hex) or null. */
export const handoffProveAt = (origin, { verify, fetcher = fetch, ms = 2000 } = {}) => provenKeyAt(origin, { verify, fetcher, ms, bound: true });

// THE FIELDS OF A HANDOFF (§25B.4), each with its check; nothing else is ever in one
const HANDOFF_FIELDS = Object.freeze({
  v: (x) => x === HANDOFF_VERSION,
  round: (x) => !!handoffHex(x, 32),
  // null: the player goes to the hoster BEFORE he has an entry ("looking", #3978 ruling 12083 (3)) - a game whose entry needs a choice made
  // in the game; the entry is then made by this page on the hosted client's stake request
  entry: (x) => x === null || !!handoffHex(x, 32),
  game: (x) => !!handoffHex(x, 32),
  client: (x) => !!handoffHex(x, 32),
  // the entry's session key: Ed25519 PKCS#8 as WebCrypto exports it (48 bytes), hex
  session: (x) => /^[0-9a-f]{96}$/.test(String(x)),
  committee: (x) => Array.isArray(x) && x.length >= 1 && x.length <= 16 && x.every((c) => c && typeof c === 'object'
    && Object.keys(c).every((k) => k === 'node' || k === 'endpoint') && !!handoffHex(c.node, 32) && typeof c.endpoint === 'string' && c.endpoint.length <= 512),
  name: (x) => typeof x === 'string' && x.length <= 64,
  rank: (x) => Number.isInteger(x) && x >= 1 && x <= 16,
  hoster: (x) => !!handoffHex(x, 32),
  expires: (x) => Number.isSafeInteger(x) && x > 0,
  back: (x) => { try { const u = new URL(String(x)); return (u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'file:') && !u.hash && !u.username && !u.password; } catch { return false; } },
});
const HANDOFF_REQUIRED = Object.keys(HANDOFF_FIELDS);

/** A handoff checked field by field: { ok: true, handoff } or { ok: false, why } - a field that is not one of §25B.4's is refused by name. */
export function handoffCheck(h) {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return { ok: false, why: 'a handoff is an object' };
  const extra = Object.keys(h).filter((k) => !Object.prototype.hasOwnProperty.call(HANDOFF_FIELDS, k));
  if (extra.length) return { ok: false, why: `a handoff carries only the fields of §25B.4, not ${extra.join(', ')}` };
  for (const k of HANDOFF_REQUIRED) if (!HANDOFF_FIELDS[k](h[k])) return { ok: false, why: `the handoff's ${k} is missing or malformed` };
  if (!h.committee.some((c) => String(c.node).toLowerCase() === String(h.hoster).toLowerCase())) return { ok: false, why: 'the handoff\'s hoster is not of its committee' };
  return { ok: true, handoff: h };
}

/**
 * A HANDOFF FROM THE PAGE'S FACTS: `roundId`, `entryId`, `gameId`, `clientHash` (bytes or hex), `sessionKeyPkcs8` (hex), `committee`
 * [{ node, endpoint }], `name`, `hoster` { node, rank }, `expiresMs`, `back` (the login page's address). Throws on anything malformed.
 */
export function handoffMake({ roundId, entryId, gameId, clientHash, sessionKeyPkcs8, committee, name = '', hoster, expiresMs, back }) {
  const looking = entryId === null || entryId === undefined;
  if (!looking && !handoffHex(entryId, 32)) throw new Error('the handoff\'s entry is malformed (null: looking, no entry yet)');
  const h = {
    v: HANDOFF_VERSION, round: handoffHex(roundId, 32), entry: looking ? null : handoffHex(entryId, 32), game: handoffHex(gameId, 32), client: handoffHex(clientHash, 32),
    session: String(sessionKeyPkcs8 || '').toLowerCase(),
    committee: (committee || []).map((c) => ({ node: handoffHex(c.node, 32), endpoint: String(c.endpoint || '') })),
    name: String(name || '').slice(0, 64), rank: hoster ? Number(hoster.rank) : 0, hoster: hoster ? handoffHex(hoster.node, 32) : null,
    expires: Number(expiresMs), back: String(back || ''),
  };
  const c = handoffCheck(h);
  if (!c.ok) throw new Error(c.why);
  return h;
}

const handoffB64u = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const handoffUnB64u = (s) => { const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };

/** The fragment of a handoff (without '#'): arena-handoff=<base64url of its JSON>. */
export function handoffEncode(h) {
  const c = handoffCheck(h);
  if (!c.ok) throw new Error(c.why);
  return `${HANDOFF_FRAGMENT}=${handoffB64u(new TextEncoder().encode(JSON.stringify(h)))}`;
}

/** The handoff a location's fragment carries (with or without '#'): { ok, handoff } or { ok: false, why }. `nowMs`: an expired one is refused. */
export function handoffDecode(fragment, { nowMs = Date.now() } = {}) {
  const m = new RegExp(`(?:^#?|&)${HANDOFF_FRAGMENT}=([A-Za-z0-9_-]+)(?:&|$)`).exec(String(fragment || ''));
  if (!m) return { ok: false, why: 'this address carries no handoff' };
  let h; try { h = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(handoffUnB64u(m[1]))); } catch { return { ok: false, why: 'the handoff cannot be read' }; }
  const c = handoffCheck(h);
  if (!c.ok) return c;
  if (Number(nowMs) > h.expires) return { ok: false, why: 'the handoff has expired: the round is over' };
  return c;
}

/** Where the page navigates: <the hoster's origin>/play/<round>#<handoff>. The origin must be one of its own (§25B.2). */
export function handoffPlayUrl(origin, h) {
  const o = hostingOriginOf(origin);
  if (!o.origin) throw new Error(`that address cannot host: ${o.why}`);
  return `${o.origin}/play/${h.round}#${handoffEncode(h)}`;
}

/** The login page's own address, as a handoff names it for the way back: its origin and path, no query, no fragment. */
export function handoffBackOf(loc) {
  const u = new URL(String(loc && loc.href ? loc.href : loc));
  return `${u.origin === 'null' ? `${u.protocol}//` : u.origin}${u.pathname}`;
}

/** THE WAY BACK (§25B.4): the login page the handoff named, with the round id - <back>?returned=<round>. */
export function handoffReturnUrl(h) {
  const c = handoffCheck(h);
  if (!c.ok) throw new Error(c.why);
  return `${h.back}?returned=${h.round}`;
}

/** The round a returning address names (?returned=<64 hex>), or null. */
export function handoffReturned(search) {
  let q; try { q = new URLSearchParams(String(search || '').replace(/^\?/, '')); } catch { return null; }
  return handoffHex(q.get('returned'), 32);
}

const handoffShort = (k) => String(k).slice(0, 8);
const handoffHostOf = (origin) => { try { return new URL(origin).host; } catch { return String(origin); } };

/**
 * THE NOTICE (§25B.1), before the navigation: all drawn nodes (the page's own verified draw, never the hoster's word), the threshold, and
 * the hoster with its address. Answers the text (three lines, as the spec writes it).
 */
export function handoffNotice({ drawn, threshold, hoster }) {
  const ids = (drawn || []).map(handoffShort);
  const of = Number(threshold) > 0 ? `${threshold} of ${ids.length}` : `of ${ids.length}`;
  return `This round is operated by nodes ${ids.join(', ')} (${of} sign every result)\nand hosted by node ${handoffShort(hoster.node)} at ${handoffHostOf(hoster.origin)}.`;
}

/** THE LINE ON THE RESULT PAGE (§25B.1): the nodes whose signatures the result carries, and every hoster the player was sent to. */
export function handoffResultLine({ signers, hosters }) {
  const s = (signers || []).map(handoffShort);
  const h = (hosters || []).map((x) => `node ${handoffShort(x.node)} at ${handoffHostOf(x.origin)}`);
  return `This result is signed by nodes ${s.length ? s.join(', ') : '(none yet)'}${h.length ? `; the round was hosted by ${h.join(', then ')}` : ''}.`;
}

/**
 * THE RESULT AS THE COMMITTEE SIGNED IT (§25B.4: "The frontend reads the result from the committee's signed records - never from anything
 * the hoster or the game says"): GET /results?round=&entry= at every committee endpoint; each record's signature checked against the node key
 * it names, and that key one of the committee's; records grouped by result id. { ok, final, outcome, score, signers [node hex], needed } for
 * the result most committee nodes signed, or { ok: false, why }. `verify(sig, msg, key)` BIP-340.
 */
export async function handoffSignedResult({ roundId, entryId, committee, verify, fetcher = fetch, ms = 6000, needed = RESULTS_FOR_FINAL }) {
  const rid = handoffHex(roundId, 32), eid = handoffHex(entryId, 32);
  if (!rid || !eid) return { ok: false, why: 'a result is read by its round and entry' };
  const members = new Set((committee || []).map((c) => handoffHex(c && c.node, 32)).filter(Boolean));
  const byId = new Map();
  await Promise.all((committee || []).map(async (c) => {
    try {
      const r = await fetcher(`${String(c.endpoint).replace(/\/+$/, '').replace(/^ws/, 'http')}/results?round=${rid}&entry=${eid}`, { signal: AbortSignal.timeout(ms) });
      if (!r || !r.ok) return;
      for (const rec of cutSignedResults(new Uint8Array(await r.arrayBuffer()))) {
        let body, signature, res;
        try { ({ body, signature } = splitSignedResult(rec)); res = decodePlayerResult(body); } catch { continue; }
        const node = toHex(res.nodePubkey);
        if (!members.has(node) || toHex(res.roundId) !== rid) continue;
        const id = resultId(res);
        let ok = false; try { ok = verify(signature, id, res.nodePubkey) === true; } catch { ok = false; }
        if (!ok) continue;
        const k = toHex(id);
        const g = byId.get(k) || { outcome: res.outcome, score: res.score, signers: new Set() };
        g.signers.add(node); byId.set(k, g);
      }
    } catch { /* that seat did not answer */ }
  }));
  const best = [...byId.values()].sort((a, b) => b.signers.size - a.signers.size)[0];
  if (!best) return { ok: false, why: 'no node of the committee has signed a result for this entry yet' };
  return { ok: true, final: best.signers.size >= needed, outcome: best.outcome, score: best.score, signers: [...best.signers], needed };
}

/** What the page says before the player leaves it (§25B.4). */
export const handoffLeaving = (frontend) => `You are leaving ${frontend} for a node of this round. A node never asks for your recovery words.`;

// ------------------------------------------------------------ the page's record of a handoff

const handoffReadAll = (store) => { try { const v = JSON.parse(store.getItem(HANDOFF_STORE_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

/**
 * Keep the record of a handoff: { round, game, entry (null while looking), session (the entry's session PUBLIC key, 64 hex - a stake request
 * must name it), drawn, threshold, hosters [{ node, origin, rank }], sent [{ node, origin, rank, atMs }], expires }. No secret is kept.
 */
export function handoffRemember(store, rec) {
  const round = handoffHex(rec && rec.round, 32);
  if (!round) throw new Error('a handoff record names its round');
  if (rec.session !== undefined && rec.session !== null && !handoffHex(rec.session, 32)) throw new Error('a handoff record keeps the session\'s public key (32 bytes) and nothing else of it');
  const allowed = ['round', 'game', 'entry', 'session', 'drawn', 'threshold', 'hosters', 'sent', 'expires', 'name'];
  const extra = Object.keys(rec).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Error(`a handoff record keeps no ${extra.join(', ')}`);
  const all = handoffReadAll(store).filter((r) => r && r.round !== round);
  all.push({ ...rec, round });
  try { store.setItem(HANDOFF_STORE_KEY, JSON.stringify(all.slice(-HANDOFF_KEEP))); } catch { /* the page's storage is full or gone */ }
  return rec;
}

/** The record of a round's handoff, or null. */
export const handoffRecordOf = (store, round) => handoffReadAll(store).find((r) => r && r.round === handoffHex(round, 32)) || null;

// ------------------------------------------------------------ the confirmation page (§25B.4)

/** The money acts a game may ask the page for during a round: a market order, a second stake, a top-up. */
export const CONFIRM_KINDS = Object.freeze(['order', 'stake', 'topup']);
export const CONFIRM_REQUEST = 'arena-confirm-request';
export const CONFIRM_ANSWER = 'arena-confirm-answer';
export const CONFIRM_READY = 'arena-confirm-ready';

/** The confirmation page's address for a round: <back>?confirm=<round>. */
export function confirmUrl(h) {
  const c = handoffCheck(h);
  if (!c.ok) throw new Error(c.why);
  return `${h.back}?confirm=${h.round}`;
}

/** The round a confirmation address names (?confirm=<64 hex>), or null. */
export function confirmRoundOf(search) {
  let q; try { q = new URLSearchParams(String(search || '').replace(/^\?/, '')); } catch { return null; }
  return handoffHex(q.get('confirm'), 32);
}

const confirmPositive = (x) => Number.isSafeInteger(x) && x > 0;
/** A market price's scale (arena-protocol order-book.js PRICE_SCALE): 0.74 of 1 sat per share is 74000. */
export const CONFIRM_PRICE_SCALE = 100000;
/** The most bytes of the game's own entry fields a stake request carries (#3978 ruling 12083 (3)): opaque to the page. */
export const CONFIRM_FIELDS_MOST = 256;
// THE KINDS AND THEIR FIELDS (§25B.4, as #3978 ruling 12083 (3) writes them). `round` is every request's own field: the round it is for.
//   stake - the entry of a round the player went to "looking" (handoff entry null): game, stake (sat), session (the entry's session public
//           key, the one this page made and handed over), fields (the game's own entry bytes for the choice - a commitment, a pick - hex, at
//           most 256 bytes, opaque to the page). On Confirm the page builds the entry and its locks, posts them to the seats, answers { ok, entry }.
//   order - a market order: side (the outcome bought: 0 YES, 1 NO), price (on CONFIRM_PRICE_SCALE), size (shares, one share pays 1 sat), expiry
//           (ms, 0: until filled or cancelled). The page shows side, price, size and the most that can be lost, and signs on Confirm.
//   topup - an amount the game asks the player to add; the page's own Deposit.
const CONFIRM_FIELDS = Object.freeze({
  stake: { game: (x) => !!handoffHex(x, 32), stake: confirmPositive, session: (x) => !!handoffHex(x, 32),
    fields: (x) => typeof x === 'string' && /^([0-9a-fA-F]{2})*$/.test(x) && x.length <= 2 * CONFIRM_FIELDS_MOST },
  order: { side: (x) => x === 0 || x === 1, price: (x) => Number.isInteger(x) && x >= 1 && x < CONFIRM_PRICE_SCALE, size: confirmPositive,
    expiry: (x) => Number.isSafeInteger(x) && x >= 0 },
  topup: { sats: confirmPositive },
});

/**
 * THE MOST AN ORDER CAN LOSE, in sat: what its shares cost at its limit price, with the market's fee on it (`feeBps`, 1 % by default) -
 * the order's whole commitment, which is what it stakes (order-book.js: "its whole commitment, fees included"). Rounded up.
 */
export function confirmOrderMost({ size, price, feeBps = 100 }) {
  const costMsat = (BigInt(size) * 1000n * BigInt(price) + BigInt(CONFIRM_PRICE_SCALE) - 1n) / BigInt(CONFIRM_PRICE_SCALE);
  const feeMsat = (costMsat * BigInt(feeBps) + 9999n) / 10000n;
  return Number((costMsat + feeMsat + 999n) / 1000n);
}

/** What a request may cost the wallet, in sat: a stake's stake, an order's most; a top-up costs nothing here (it adds). */
export function confirmCostSats(request, { feeBps = 100 } = {}) {
  if (request.kind === 'stake') return request.stake;
  if (request.kind === 'order') return confirmOrderMost({ size: request.size, price: request.price, feeBps });
  return 0;
}

/**
 * A REQUEST TO THE CONFIRMATION PAGE, CHECKED (§25B.4): `event` the message event ({ data, origin, source }), `opener` this window's
 * opener, `record` the page's handoff record of the round the page was opened for, `round` that round. Taken only from the opener, only
 * from the origin of a hoster the page sent the player to in that round, only before the round's expiry, only a known kind with its own
 * fields. A stake only for a round the player went to looking (no entry yet), for its game and with the session key this page handed over.
 * { ok, request: { id, kind, round, ...fields } } or { ok: false, why }.
 */
export function confirmCheck({ event, opener, record, round, nowMs = Date.now() }) {
  if (!event || !record) return { ok: false, why: 'the page sent the player to no hoster for this round' };
  if (!opener || event.source !== opener) return { ok: false, why: 'a request is taken only from the window that opened this page' };
  const sentTo = new Set((record.sent || []).map((s) => s && s.origin).filter(Boolean));
  if (!sentTo.has(event.origin)) return { ok: false, why: `${event.origin} is not a hoster this page sent the player to in this round` };
  if (record.round !== handoffHex(round, 32)) return { ok: false, why: 'that record is of another round' };
  if (Number(nowMs) > Number(record.expires)) return { ok: false, why: 'the round is over' };
  const d = event.data;
  if (!d || typeof d !== 'object' || d.type !== CONFIRM_REQUEST || d.v !== HANDOFF_VERSION) return { ok: false, why: 'not a confirmation request' };
  if (typeof d.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(d.id)) return { ok: false, why: 'a request names its id' };
  if (handoffHex(d.round, 32) !== record.round) return { ok: false, why: 'a request names this page\'s round' };
  const fields = CONFIRM_FIELDS[d.kind];
  if (!fields) return { ok: false, why: `this page confirms only ${CONFIRM_KINDS.join(', ')}` };
  const extra = Object.keys(d).filter((k) => !['type', 'v', 'id', 'round', 'kind', ...Object.keys(fields)].includes(k));
  if (extra.length) return { ok: false, why: `a ${d.kind} request carries no ${extra.join(', ')}` };
  for (const [k, ok] of Object.entries(fields)) if (!ok(d[k])) return { ok: false, why: `the request's ${k} is missing or malformed` };
  const request = { id: d.id, kind: d.kind, round: record.round };
  for (const k of Object.keys(fields)) request[k] = typeof d[k] === 'string' ? d[k].toLowerCase() : d[k];
  if (d.kind === 'stake') {
    if (record.entry) return { ok: false, why: 'this round\'s entry is already made: a stake is asked for only by a round the player went to looking' };
    if (request.game !== record.game) return { ok: false, why: 'that is not the game of this round' };
    if (!record.session || request.session !== record.session) return { ok: false, why: 'that is not the session key this page handed over for this round' };
  }
  return { ok: true, request };
}

/**
 * What the page shows for a request, in its own words (never the game's): `title` the game's title from its signed info, `outcomes` a
 * market's outcome names, `feeBps` the market's fee rate.
 */
export function confirmWords(request, { title = 'this game', outcomes = [], feeBps = 100 } = {}) {
  const sat = (n) => `${Number(n).toLocaleString('en-US')} sat`;
  if (request.kind === 'order') {
    const side = outcomes[request.side] || (request.side === 0 ? 'YES' : 'NO');
    const price = (request.price / CONFIRM_PRICE_SCALE).toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
    const until = request.expiry ? `until ${new Date(request.expiry).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'until it fills or you cancel it';
    return `${title} asks to place an order in round ${request.round.slice(0, 8)}: buy ${side}, ${request.size.toLocaleString('en-US')} shares at a price of at most ${price}, ${until}.\nThe most you can lose: ${sat(confirmOrderMost({ size: request.size, price: request.price, feeBps }))}.`;
  }
  if (request.kind === 'stake') return `${title} asks to enter round ${request.round.slice(0, 8)} with a stake of ${sat(request.stake)} from your wallet.\nYour choice was made in the game and is not shown here.`;
  if (request.kind === 'topup') return `${title} asks you to add ${sat(request.sats)} to your wallet. Nothing is paid without your confirmation.`;
  return `${title} asks for something this page does not do.`;
}

// ------------------------------------------------------------ the allowance (#3978 ruling 12083 (3), §24A)

/** Where the page keeps the allowances (its own origin's storage; amounts and acts, no secret). */
export const CONFIRM_ALLOWANCE_KEY = 'arena.allowance.v1';
const CONFIRM_ALLOWANCE_KEEP = 16, CONFIRM_ALLOWANCE_ACTS = 64;
const confirmAllowanceRead = (store) => { try { const v = JSON.parse(store.getItem(CONFIRM_ALLOWANCE_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const confirmAllowanceWrite = (store, all) => { try { store.setItem(CONFIRM_ALLOWANCE_KEY, JSON.stringify(all.slice(-CONFIRM_ALLOWANCE_KEEP))); } catch { /* the page's storage is full or gone */ } };

/**
 * THE PLAYER'S ALLOWANCE FOR A ROUND: up to `sats` in that round the page signs stake and order requests without a question (a market is
 * playable so), each act shown as it happens in the page's window. Set only by the player on the page - no request kind asks for one; default
 * none. `sats` 0 takes it back. Answers the allowance { round, sats, spent, acts, expires } or null.
 */
export function confirmAllowanceSet(store, { round, sats, expires }) {
  const r = handoffHex(round, 32);
  if (!r) throw new Error('an allowance names its round');
  if (!(Number.isSafeInteger(sats) && sats >= 0)) throw new Error('an allowance is a whole number of sat');
  const all = confirmAllowanceRead(store), was = all.find((a) => a && a.round === r);
  const rest = all.filter((a) => a && a.round !== r);
  if (!sats) { confirmAllowanceWrite(store, rest); return null; }
  const a = { round: r, sats, spent: was ? was.spent : 0, acts: was ? was.acts : [], expires: Number(expires) || 0 };
  confirmAllowanceWrite(store, [...rest, a]);
  return a;
}

/** The allowance of a round, or null (none, or its round is over). */
export function confirmAllowanceOf(store, round, { nowMs = Date.now() } = {}) {
  const r = handoffHex(round, 32);
  const a = confirmAllowanceRead(store).find((x) => x && x.round === r) || null;
  return a && (!a.expires || Number(nowMs) <= a.expires) ? a : null;
}

/** Whether the allowance covers a request without a question: a stake or an order whose cost fits in what is left; never a top-up. */
export function confirmAllowanceCovers(allowance, request, { feeBps = 100 } = {}) {
  if (!allowance || (request.kind !== 'stake' && request.kind !== 'order')) return false;
  const cost = confirmCostSats(request, { feeBps });
  return cost > 0 && allowance.spent + cost <= allowance.sats;
}

/** An act made under the allowance (or confirmed while one stands), counted: { kind, sats, ok, atMs, id }. Answers the allowance. */
export function confirmAllowanceSpend(store, round, act) {
  const r = handoffHex(round, 32);
  const all = confirmAllowanceRead(store), a = all.find((x) => x && x.round === r);
  if (!a) return null;
  if (act.ok) a.spent += Number(act.sats) || 0;
  a.acts = [...(a.acts || []), { kind: String(act.kind), sats: Number(act.sats) || 0, ok: !!act.ok, atMs: Number(act.atMs) || Date.now(), id: String(act.id || '').slice(0, 64) }].slice(-CONFIRM_ALLOWANCE_ACTS);
  confirmAllowanceWrite(store, all);
  return a;
}

/** The answer the page posts back to the hoster's origin: { type, v, id, ok, why?, result? }. */
export function confirmAnswer({ id, ok, why = null, result = null }) {
  return { type: CONFIRM_ANSWER, v: HANDOFF_VERSION, id: String(id), ok: !!ok, ...(why ? { why: String(why).slice(0, 200) } : {}), ...(result ? { result } : {}) };
}
