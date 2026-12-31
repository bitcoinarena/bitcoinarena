// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOBBY, AS THE PAGE READS IT (M3.3-34, §25).
//
// "Find a round: link, QR, copied round_id, a lobby - carries nothing." So the
// page is handed the same names a join link carries - the nodes, where the bond
// and the headers are asked for, the signed advertisement - and NO round. It
// asks each named node which rounds it holds (GET /rounds), and every id it is
// told of is fetched and hashed exactly as a join link's is (`fetchRound`): a
// node that lists a round and answers with a different contract gets no row.
//
// WHAT A ROW SAYS COMES FROM THE CONTRACT, NOT FROM THE LISTING. Whether a round
// is free (no stake, no wallet, no Lightning) and whether its entry is open are
// read off the verified contract and this page's clock. The signer node counts are
// shown as what each node says.
//
// AND JOIN IS OFFERED AT THE ROUND'S THRESHOLD OF ITS OWN SIGNER NODES (2 of 2 here,
// 5 of 7 on mainnet). Every mark needs that many receipts, so a round only one
// signer node of a 2-of-2 holds is a round nobody can play. Each signer node signs its
// listing under its node key (lobby-listing.js); a row is joinable only when
// that many DISTINCT keys the verified contract names have signed "open,
// joined here", recently. One server cannot sign for two signer nodes.
//
// Joining is the join link: the same query with `round=` added. Nothing here
// signer nodes anybody, and nothing here mints a round.
//
// AND WHO IS JOINED, BY THE NAMES THEY CHOSE: each signer node serves the name records
// its joined players signed (lobby-name.js); a row carries the ones that check
// (identity.js `checkedNames`) - never a key in place of a name.
import { protocolVersionName } from '../../arena-protocol/src/protocol-version.js';
import { joinQuery, fetchRound, keptRoundContract, keepRoundContract, roundPays, ROUND_404_FIRST_MS, ROUND_404_MAX_MS } from './join.js';
import { checkedNames, NAMES_PER_SEAT, NAME_CHECKS_MAX } from './identity.js';
import { lobbyListingId } from '../../arena-protocol/src/lobby-listing.js';
import { entryOpenUntilMs } from './late-join.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { seatingCloseMs } from '../../arena-protocol/src/seating.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { marketOf, tableAnchorOf } from '../../arena-protocol/src/known-game.js';
import { heldGame } from '../../arena-protocol/src/game-registry.js';
import { entryWarnings } from './entry-warnings.js';
import { seatLists } from './lobby-reads.js';
import { stakeWithinCeiling, isTestNetwork } from '../../arena-protocol/src/census-health.js';

/** How far a signer node's signed time may be from this page's clock and still count. */
export const LOBBY_SKEW_MS = 60000;

/**
 * HOW LONG A SIGNER NODE HAS TO ANSWER ONE LOBBY READ (2026-09-17: "never hang forever"). Measured before on the Daily with
 * one tunnel silent: the first /rounds failed after 125.1 s and the next node's took 60 s, while the page sat on
 * "Connecting …" for 185 s and then showed a closed round with PLAY enabled for 237 s. 10 s is the session's own limit for a
 * provider ("no answer in 10000 ms"), so the lobby and the run give up on a node at the same point.
 */
export const SIGNER_ANSWER_MS = 10000;
/** How long the lobby waits for the other seats once half of them answered. */
export const LOBBY_LAST_MS = 2500;
/**
 * AND ONCE THREE QUARTERS ANSWERED, THIS MUCH MORE (kanban #3289, measured on the live page 2026-11-22: twelve of 14 seats answered /rounds
 * in 0.3 s and the first lobby waited 2.5 s for two silent ones). A late seat is in the next read; what counts is unchanged.
 */
export const LOBBY_MOST_MS = 500;

/**
 * `fetcher` with a limit: a read that has not answered in `ms` is refused with the words the lobby shows, and a real
 * fetch is aborted rather than left open. An injected fetcher that ignores the signal still loses the race.
 */
// ONE SEAT'S /rounds ANSWER IS READ UP TO A BOUND (kanban #3835): a time limit is no byte limit - the browser inflates a gzip body
// before the page sees it (~1000:1 for spaces), so ~100 KB on the wire held ~100 MB in every visitor's tab on every lobby read.
// Honest listings are under 1 MB (LOBBY_PER_SERIES rounds per series, compact); a longer answer is that seat's refusal alone.
export const LOBBY_ROUNDS_BYTES_MAX = 8 * 1024 * 1024;

async function bodyUpTo(r, maxBytes) {
  const len = Number(r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-length') : NaN);
  const over = () => Object.assign(new Error(`its answer is over ${maxBytes} bytes`), { silent: true });
  if (Number.isFinite(len) && len > maxBytes) { try { await r.body?.cancel(); } catch { /* gone already */ } throw over(); }
  if (!r.body || typeof r.body.getReader !== 'function') {
    const b = await r.arrayBuffer();
    if (b.byteLength > maxBytes) throw over();
    return b;
  }
  const reader = r.body.getReader(), parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { try { await reader.cancel(); } catch { /* gone already */ } throw over(); }
    parts.push(value);
  }
  const all = new Uint8Array(total); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return all;
}

export function answerWithin(fetcher, ms = SIGNER_ANSWER_MS, maxBytes = LOBBY_ROUNDS_BYTES_MAX) {
  return (url, opts = {}) => {
    const abort = typeof AbortController === 'function' ? new AbortController() : null;
    // a caller that ends its read ends this one too: a read nobody waits for holds one of the browser's few connections to the seats' host
    const ends = opts.signal, stop = () => abort.abort(ends.reason);
    if (abort && ends) { if (ends.aborted) stop(); else ends.addEventListener('abort', stop, { once: true }); }
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (abort) abort.abort();
        reject(Object.assign(new Error(`did not answer in ${ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`}`), { silent: true }));
      }, ms);
    });
    // THE WHOLE ANSWER WITHIN THE LIMIT, NOT ONLY ITS HEADERS (measured on testnet4 2026-10-16 ~18:45Z: federation
    // B's seats sent /rounds headers at once and the body over 19-45 s; the limit stopped at the headers, the lobby's first read
    // waited for every body, and Unity's lobby listed no round for over a minute). The body is read inside the race, and the
    // caller gets it already in hand.
    const asked = Promise.resolve().then(() => fetcher(url, abort ? { ...opts, signal: abort.signal } : opts)).then(async (r) => {
      if (!r || typeof r.arrayBuffer !== 'function' || typeof Response !== 'function') return r;
      const body = [101, 204, 205, 304].includes(r.status) ? null : await bodyUpTo(r, maxBytes);   // kanban #3835: counted as it arrives, dropped past maxBytes
      return new Response(body, { status: r.status, statusText: r.statusText, headers: r.headers });
    });
    return Promise.race([asked, late]).finally(() => { clearTimeout(timer); if (ends) ends.removeEventListener('abort', stop); });
  };
}

/**
 * WHAT A LOBBY LINK NAMES, or null when this is not one: a link that names a
 * round is a join, and a link that names no node is the offline daily. Held to
 * the same rules as a join link (two chain sources, a bond, an advertisement).
 */
export function lobbyQuery(search) {
  const q = new URLSearchParams(
    typeof search === 'string' ? (search.startsWith('?') ? search.slice(1) : search) : search);
  if ((q.get('round') || '').trim()) return null;
  if (!(q.get('node') || '').trim()) return null;
  q.set('round', '0'.repeat(64));
  const named = joinQuery(q.toString());
  return { nodes: named.nodes, chainFrom: named.chainFrom, bond: named.bond, advert: named.advert,
    federation: named.federation };
}

/** The join link for one lobby row: this lobby's query with the round added. */
export function lobbyJoinSearch(search, id) {
  if (!/^[0-9a-f]{64}$/.test(String(id))) throw new Error('a lobby joins a round by its 32-byte id');
  const q = new URLSearchParams(
    typeof search === 'string' ? (search.startsWith('?') ? search.slice(1) : search) : search);
  q.set('round', id);
  return '?' + q.toString();
}

/**
 * THE DAILY'S LOBBY AT THE BARE ROOT: `daily.json`, deployed beside the page,
 * names what a lobby link names - the signer nodes, where the bond is asked for, the
 * signed advertisement - and nothing else. It becomes that link's query, held
 * to the same rules (`lobbyQuery`), so it trusts nothing a link would not; a
 * file that names a round, or fails a rule, is no lobby, and the root stays
 * the offline daily.
 * @returns {string|null} '?node=...&bond=...&advert=...' or null
 */
export function dailyLobbySearch(daily) {
  if (!daily || typeof daily !== 'object' || Array.isArray(daily)) return null;
  if ('round' in daily) return null;
  const nodes = Array.isArray(daily.node) ? daily.node.map(String) : [];
  // TWO NODES TO START FROM, NOT THE NETWORK (2026-10-13: "The client may not have a hard coded node list it must
  // be found on the fly"): daily.json names where a page starts - two, because a chain is read from two independent sources
  // (joinQuery) - and the page finds the rest in the census it checks
  if (nodes.length < 2 || typeof daily.bond !== 'string' || !/^[0-9a-f]{128}$/.test(String(daily.advert))) return null;
  const q = new URLSearchParams({ node: nodes.join(','), bond: daily.bond, advert: daily.advert });
  if (typeof daily.federation === 'string' && daily.federation) q.set('federation', daily.federation);
  // THE FUNDED GATEWAYS (2026-09-30 14:30): the gateways holding e-cash in the federation, the only ones a deposit
  // may go through (page-lock.js depositGateway). A string or a list; carried as one comma-separated `gateway`.
  const gws = (Array.isArray(daily.gateway) ? daily.gateway : typeof daily.gateway === 'string' ? daily.gateway.split(',') : [])
    .map((g) => String(g).trim()).filter((g) => /^https?:\/\//.test(g));
  if (gws.length) q.set('gateway', gws.join(','));
  const search = '?' + q.toString();
  try { return lobbyQuery(search) ? search : null; } catch { return null; }
}

/** Is this node's listing of this round its signer node's own signed word? */
function lobbySigned(verify, args) {
  const a = lobbySignedArgs(args);
  try { return !!a && !!verify(a.sig, a.msg, a.key); } catch { return false; }
}
/** The same for a reader of its own (table-waits.js). */
export const lobbyListingSigned = (verify, args) => lobbySigned(verify, args);
/** What a listing's signature is checked with - { sig, msg, key } - or null for one that does not parse. */
function lobbySignedArgs({ id, nodeKey, nowMs, x }) {
  try {
    return { sig: fromHex(String(x.sig)), msg: lobbyListingId({ roundId: fromHex(id), nodePubkey: fromHex(nodeKey), nowMs: BigInt(nowMs),
      phase: x.phase, assignedHere: !!x.assignedHere, joined: Number(x.joined), playing: Number(x.playing) }), key: fromHex(nodeKey) };
  } catch { return null; }
}

/**
 * EVERY ROUND THE NAMED NODES HOLD, CHECKED, AND WHICH OF THEM ITS SIGNER NODES AGREE ON.
 *
 * `verify(sig, msg, key)` is BIP-340, injected like every curve in this bundle.
 * @returns {{ rows: object[], refused: string[] }} rows open before pending,
 *   soonest entry close first; a round past its entry close is not a row.
 */
const CONTRACTS = new Map();                     // round id hex -> its contract (the id is its hash)
// A ROUND'S CONTRACT IS KEPT ONLY ONCE ITS NODES HAVE SIGNED FOR IT (kanban #6991): a round's id does not cover its `nodes`. Until as many of them as the round needs have said, signed, that they hold it
// open - the lobby's own count - the contract serves this lobby's rows alone, none of which is joinable then, and is not kept for a join. It is asked for again, of another seat, when it names no node
// or a seat that says it holds the round is not among its nodes (the usual case: a seat says so of every drawn round it has, its node or not): once after 3 s, then every 60 s
const UNPROVEN = new Map();                      // round id hex -> { contract, from, seen: the seats that gave one, quick, turn, again }
const QUICK_ASKS = 3;
const nodesWord = (contract) => (contract.nodes || []).map((k) => toHex(k)).join();
function unprovenDue(u, counts, nowMs) {
  if (nowMs < u.again || nowMs >= Number(u.contract.entryCloseMs)) return false;   // after its entry close nothing of it can be counted any more
  const nodes = new Set((u.contract.nodes || []).map((k) => toHex(k))), claims = counts.filter((c) => c.fresh && c.assignedHere);
  if (!nodes.size) return claims.some((c) => !c.committee || !!c.committee.drawn);   // before its draw it can name none, and no seat says it holds it: nothing can have changed
  return claims.some((c) => !nodes.has(c.key));
}
// A RE-ASK ASKS ONE SEAT, the next in the list each time, and nothing waits for it: what it brings is counted at the next read (kanban #6991). Only a player's own tap walks
// the seats until one answers (join.js). Measured: walking them all for every round not yet proven made an idle lobby read four times as much. A seat that hands nothing is
// followed by the next after 3 s, three times at most; one that hands the same nodes again teaches nothing, and the next is asked a minute later (none named, twice: it only has not drawn yet)
function askOneMore(id, u, seats, { fetcher, nowMs }) {
  const others = seats.filter((n) => !u.seen.has(String(n))), list = others.length ? others : seats, seat = list[u.turn % list.length], was = nodesWord(u.contract);
  u.again = nowMs + (u.quick < QUICK_ASKS ? ROUND_404_FIRST_MS : ROUND_404_MAX_MS); u.quick += 1; u.turn += 1;
  fetchRound(id, [seat], { fetcher, nowMs, calm: true, keep: false }).then(({ contract }) => {
    if (was && nodesWord(contract) === was) u.again = nowMs + ROUND_404_MAX_MS;   // no node before and none now: that seat has not drawn yet, and the next is asked after 3 s
    u.contract = contract; u.from = seat; u.seen.add(String(seat)); u.turn = 0;
  }, () => {});
}
// A ROUND WHOSE CONTRACT COULD NOT BE FETCHED OR READ IS NOT ASKED FOR AGAIN FOR UNREADABLE_MS (measured
// 2026-10-08: once the seats listed the Arena series' rounds - a layout this client does not read - the page asked every seat
// for each listed round's contract on every poll, 714 /round requests in 25 s, none of them ever kept). Round id -> when it failed.
const UNREADABLE = new Map();
export const UNREADABLE_MS = 30000;
// BOTH MAPS ARE BOUNDED (kanban #4168, audit #4138 q90-longrun-client-1): one seat listing 32 fresh made-up ids on every 5 s read grew them
// without end (+34 MB for 2,209 rounds, an open tab to OOM in hours). A mark past UNREADABLE_MS has no use and is dropped on each read; the
// contracts keep at most LOBBY_CONTRACTS_KEPT (join.js keeps ROUNDS_KEPT_MAX), rounds no seat lists now going first, then the oldest
export const LOBBY_CONTRACTS_KEPT = 2000;
const UNREADABLE_KEPT = 4096;

/** How long after its entry closes a round the seats still list is named among the lobby's `closed`. */
export const CLOSED_KEPT_MS = 2n * 3600n * 1000n;

// 32 A READ (kanban #1391, measured on stage UI 601: with the open rounds asked first the first read made its rows, but its 64 contracts took 7-8 s in four
// batches of 16; the next reads bring the rest, a second apart)
export const LOBBY_CONTRACTS_PER_READ = 32;
export const LOBBY_OTHER_CONTRACTS_PER_READ = 16;
// THE NAME CHECKS ONE LOBBY READ MAY RUN, ALL ROUNDS TOGETHER (kanban #2259, #2276; refute of #1864): NAME_CHECKS_MAX bounded one round,
// but a seat makes up any number of rounds (a contract hashes to its id and the seat serves it) - 32 of them with 128 forged names each
// were 4,096 BIP-340 checks on the main thread in one read, more on every later read. Rows that could be joined spend it first.
export const LOBBY_NAME_CHECKS_PER_READ = 2 * NAME_CHECKS_MAX;

// ONE ROUND'S NAMES TO CHECK, FAIR ACROSS SEATS (kanban #2259, #2276): only a signer node of the round, by its own fresh signed listing (the
// key is then its own, not a claim), adds names; ONE seat adds at most NAMES_PER_SEAT for the round however often it lists the round (a seat
// listing the same round five times spent all NAME_CHECKS_MAX on its forgeries before an honest seat's real record was reached); and the
// seats' names are taken in turn, one from each, so no seat's forgeries starve another seat's names out of the round's checks
function namesToCheck(counts, signerNodes) {
  const bySeat = new Map();
  for (const c of counts) {
    if (!c || !Array.isArray(c.names) || !c.names.length || !c.fresh || !signerNodes.has(c.key)) continue;
    const have = bySeat.get(c.key) || [];
    if (have.length >= NAMES_PER_SEAT || !c.signed) continue;
    bySeat.set(c.key, have);
    // each name carries the seat that supplied it: the read's checks are charged to that seat (kanban #2342, checkedNames `budget.perSeat`)
    for (const n of c.names) { if (have.length >= NAMES_PER_SEAT) break; have.push({ record: n && n.record, sig: n && n.sig, by: c.key }); }
  }
  const lists = [...bySeat.values()], out = [];
  for (let i = 0; i < NAMES_PER_SEAT; i++) { let any = false; for (const l of lists) if (i < l.length) { out.push(l[i]); any = true; } if (!any) break; }
  return out;
}

// A NODE WHOSE READ FAILED IS NOT ASKED AGAIN FOR FAILED_NODE_SKIP_MS (kanban #1133: every lobby read on the owner's phone asked the 7 stopped
// T3 seats and the dead quick tunnels its kept list holds, 11 nodes, and paid for them each second). Failed means the read failed outright -
// it could not load, or answered a status that is not OK; a node that is only slow (silent) is asked as before. Kept in the browser's storage
// (key arena.nodes.down: node -> until, ms), so a reload skips them too; a node that answers is out of the list at once; when every node of a
// read would be skipped, all of them are asked. Only for a caller that asks for it (`skipFailed`, the page's lobby).
export const FAILED_NODE_SKIP_MS = 300000;
// A SEAT THAT FAILED ONCE IS ASKED AGAIN SOON (kanban #1391, measured 2026-11-10 00:53-00:58Z on the live page: while the page collected 36 rounds' payouts,
// some seats' reads failed once and were skipped for the full 5 min; the rounds then lacked their seats' agreement and no round was joinable for 5 min):
// the first skip is FAILED_NODE_FIRST_SKIP_MS and each failure in a row doubles it, up to FAILED_NODE_SKIP_MS - a dead node still reaches 5 min after six
export const FAILED_NODE_FIRST_SKIP_MS = 15000;
const FAILS = new Map();
const DOWN_KEY = 'arena.nodes.down';
let DOWN = null;
const downStore = () => { try { return typeof globalThis.localStorage === 'object' && globalThis.localStorage ? globalThis.localStorage : null; } catch { return null; } };
const downMap = () => {
  if (DOWN) return DOWN;
  DOWN = new Map();
  try { const st = downStore(); const kept = st ? JSON.parse(st.getItem(DOWN_KEY) || '{}') : {}; for (const [k, v] of Object.entries(kept || {})) if (Number.isFinite(Number(v))) DOWN.set(k, Number(v)); } catch { /* none kept */ }
  return DOWN;
};
const downSave = (nowMs) => { try { const st = downStore(); if (!st) return; const o = {}; for (const [k, v] of downMap()) if (v > nowMs) o[k] = v; st.setItem(DOWN_KEY, JSON.stringify(o)); } catch { /* not kept */ } };
/** The nodes skipped now, each with the ms it is skipped until (for a page's diagnostics and tests). */
export const skippedNodes = (nowMs = Date.now()) => [...downMap()].filter(([, v]) => v > nowMs).map(([node, untilMs]) => ({ node, untilMs }));
/** Forget every skip (tests). */
export const forgetSkippedNodes = () => { DOWN = new Map(); FAILS.clear(); try { const st = downStore(); if (st) st.removeItem(DOWN_KEY); } catch { /* nothing kept */ } };
// THE SEATS' WARNING CODES FOR ONE ROUND (kanban #2557): from the listings that count only; a census objection needs the threshold.
function seatWarnings(counting, needed) {
  const by = new Map();
  for (const c of counting) for (const k of new Set(c.warnings || [])) by.set(k, (by.get(k) || 0) + 1);
  return [...by].filter(([k, n]) => k !== 'census_objected' || n >= needed).map(([k]) => k);
}

export async function fetchLobby({ nodes, fetcher = fetch, nowMs = Date.now(), verify, verifyMany = null, skewMs = LOBBY_SKEW_MS, answerMs = SIGNER_ANSWER_MS, skipFailed = false, preferGames = null, rereadMs = 0, steady = false } = {}) {
  if (!Array.isArray(nodes) || !nodes.length) throw new Error('a lobby asks the nodes it was named, and it was named none');
  if (typeof verify !== 'function') throw new Error('a lobby checks each seat\'s signed listing, and no verify was injected');
  const refused = [];
  const unanswered = [];                                    // signer nodes that did not answer within answerMs
  const failed = [];                                        // signer nodes whose read failed outright: none answered = none reached
  const said = new Map();                                   // id -> [{ node, key, ... }]
  const heard = new Set();                                  // node keys whose list of now is in this read, whatever it lists
  const soonest = new Map();                                // id -> its entry close, as a seat lists it
  const gameOf = new Map();                                 // id -> its game's id, as a seat lists it (preferGames)
  const asked = answerWithin(fetcher, answerMs);
  // A SEAT'S LISTING READ AT MOST EVERY LOBBY_REREAD_MS (kanban #1451, measured on live page983 2026-11-11: the lobby paints every second and asked all
  // 14 seats each time - 150-350 GET /rounds in 45 s from one idle page - while a seat keeps its listing 5 s and answers the same bytes until then):
  // an answer is kept per URL and per fetcher for `rereadMs` (the page's lobby paint: LOBBY_REREAD_MS; 0, the default, keeps nothing - every read asks)
  // and read again after it; a failed read is never kept, so a seat is asked again at once
  const keptFor = LOBBY_KEPT.get(fetcher) || new Map(); LOBBY_KEPT.set(fetcher, keptFor);
  const answer = (status, text) => ({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(text), text: async () => text });
  const ask = async (url, opts) => {
    const k = keptFor.get(url);
    // only a seat's listing is kept: every other ask (a round's contract, binary) goes through as before
    if (!(rereadMs > 0) || !/\/rounds\?/.test(String(url))) return asked(url, opts);
    if (k && Date.now() - k.at < rereadMs) return answer(k.status, k.text);
    const r = await asked(url, opts);
    if (!r || !r.ok) return r;
    const text = await r.text();
    keptFor.set(url, { at: Date.now(), status: r.status, text });
    if (keptFor.size > 64) keptFor.delete(keptFor.keys().next().value);
    return answer(r.status, text);
  };
  // EVERY NODE AT ONCE, each within its limit: asked one after another, one silent node held the next one's answer back
  // and a lobby of two cost two limits. Answers are read in the order the nodes were named.
  const named = [...new Set(nodes)];
  // the nodes whose read failed within FAILED_NODE_SKIP_MS are not asked (kanban #1133); if that leaves none, all are
  const down = downMap();
  const skipped = skipFailed ? named.filter((n) => (down.get(String(n)) || 0) > nowMs) : [];
  const unique = skipped.length < named.length ? named.filter((n) => !skipped.includes(n)) : named;
  // ONCE HALF HAVE ANSWERED, THE REST GET LOBBY_LAST_MS MORE (measured on testnet4 2026-10-16: seven seats answered in
  // 0.3-1.7 s and federation B's seven in 19-45 s, and the first lobby waited the full limit for them): the lobby is drawn from
  // the seats that answered; a late one is in the next read, a second later
  let settle = null; let answeredCount = 0;
  const settled = new Promise((resolve) => { settle = resolve; });
  // ONLY THE OPENED GAME'S ROUNDS (kanban #1391, measured on live UI 605: a game screen read every seat's whole listing, 600-800 KB of every game, every few
  // seconds): with `preferGames` the seats are asked for those games alone (GET /rounds?games=); a seat before it answers every game, as before
  const gamesQuery = Array.isArray(preferGames) && preferGames.length && preferGames.length <= 16 ? `&games=${preferGames.map((g) => String(g).toLowerCase()).join(',')}` : '';
  const askedAt = Date.now();
  // THE PAGE'S LOBBY, READ BY THE SEATS' OWN WINDOWS (kanban #6024, lobby-reads.js): `steady` takes each seat's list from there, already parsed
  const lists = steady ? new Map(seatLists({ nodes: unique, games: preferGames, perSeries: LOBBY_PER_SERIES, fetcher, asked, nowMs, skewMs,
    seriesOf: (id) => { const c = CONTRACTS.get(id) || UNPROVEN.get(id)?.contract; return c && c.seriesId instanceof Uint8Array ? toHex(c.seriesId) : null; } }).map((p, i) => [unique[i], p])) : null;
  const answers = await Promise.all(unique.map((node) => {
    // AT MOST 8 UPCOMING ROUNDS OF EACH SERIES (`next`): a node holding two series lists ~1150 rounds otherwise - 63 s,
    // past what the lobby waits for a node. A lobby shows one round per kind; eight leaves the lead's choice its room.
    const one = lists ? lists.get(node).then((x) => (x.e ? { e: x.e } : x.bodies ? { list: x } : { r: { ok: false, status: x.status } })) : ask(`${String(node).replace(/\/+$/, '')}/rounds?next=${LOBBY_PER_SERIES}&compact=1${gamesQuery}`).then((r) => ({ r }), (e) => ({ e }));
    // HOW LONG MORE, BY HOW QUICK THE FIRST HALF WAS (kanban #3289): twice the time the first half took, at least LOBBY_MOST_MS and at most
    // LOBBY_LAST_MS - seats that answered in 0.15 s are not waited 2.5 s past for the silent ones, seats that took 4 s still are
    one.then(() => { answeredCount += 1; if (unique.length > 2 && answeredCount * 2 >= unique.length) setTimeout(settle, answeredCount * 4 >= unique.length * 3 && unique.length >= 4 ? LOBBY_MOST_MS
      : Math.min(LOBBY_LAST_MS, Math.max(LOBBY_MOST_MS, 2 * (Date.now() - askedAt)))); });
    return Promise.race([one, settled.then(() => ({ e: Object.assign(new Error(`did not answer within ${LOBBY_LAST_MS} ms of half the seats`), { silent: true }) }))]);
  }));
  const given = new Map(), lines = new Map();   // round -> [{ node, text }], `node and series` -> its line: what the seats handed along with their lists (kanban #7090)
  for (const [k, node] of unique.entries()) {
    try {
      const { r, e, list } = answers[k];
      if (e) throw e;
      if (!list && !r.ok) { refused.push(`${node}: answered ${r.status}`); failed.push(String(node)); continue; }
      const bodies = list ? list.bodies : [await r.json()].map((b) => ({ node: String(b && b.node).toLowerCase(), at: Number(b && b.nowMs), rounds: b && Array.isArray(b.rounds) ? b.rounds : [], signedOk: new Set() }));
      // ONE ENTRY PER ROUND FROM ONE SEAT (kanban #2349; refute of #1864 / #2259): each repeat of a round in one seat's answer was its own
      // listing with its own signature check - one seat repeating its round 5,000 times cost 5,000 BIP-340 checks (and 5,000 items in the
      // page's verifyMany batch) on every read. The first entry for a round is kept; a later one from the same answer is dropped unread.
      for (const b of bodies) if (b.given) {   // used once: what does not stand is asked for as ever
        for (const x of b.rounds) { const id = String(x && x.id).toLowerCase(), text = b.given.contracts[id]; if (typeof text === 'string' && text.length < 100000) given.set(id, [...(given.get(id) || []), { node, text }]); }
        for (const [sid, line] of Object.entries(b.given.series || {}).slice(0, 64)) if (typeof line === 'string') lines.set(`${node} ${sid}`, line);
        b.given = null;
      }
      const listedHere = new Set();
      for (const b of bodies) if (Number.isFinite(b.at) && Math.abs(b.at - nowMs) <= skewMs) heard.add(b.node);
      for (const { node: nodeKey, at, rounds, signedOk } of bodies) for (const x of rounds) {
        const id = String(x && x.id).toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(id)) { refused.push(`${node}: listed something that is not a round id`); continue; }
        if (listedHere.has(id) || (list && list.gone.has(id))) continue;
        listedHere.add(id);
        if (!said.has(id)) said.set(id, []);
        if (Number(x.entryCloseMs) > 0) soonest.set(id, Number(x.entryCloseMs));
        if (x && x.game && x.game.id) gameOf.set(id, String(x.game.id).toLowerCase());
        // THE SIGNATURE CHECKED WHEN IT IS FIRST ASKED, ONCE (kanban #573, playtest 2026-10-21: "the Rps game is lagging a bit on an iPhone
        // 16" - measured with its client open: 12,761 BIP-340 checks in 10 s, 3.7 s of the main thread on an M1 Max, one for every seat's
        // listing of every round on each paint, while only a round's own signer nodes count): `signed` is read only for a listing that
        // could count - fresh, from a signer node of that round, open and assigned there (c.counts below) - and kept
        let checked = signedOk.has(id) ? true : null;   // checked on an earlier read of these same bytes (kanban #6024); only a yes is kept
        const parses = /^[0-9a-f]{64}$/.test(nodeKey) && Number.isFinite(at);
        const keep = (ok) => { if (ok) signedOk.add(id); return !!ok; };
        const signedNow = () => (checked === null ? (checked = keep(parses && lobbySigned(verify, { id, nodeKey, nowMs: at, x }))) : checked);
        said.get(id).push({ node, key: nodeKey, joined: Number(x.joined) || 0, playing: Number(x.playing) || 0,
          watching: Number(x.watching) || 0, free: !!x.free, phase: x.phase, assignedHere: !!x.assignedHere, ...(typeof x.played === 'boolean' ? { played: x.played } : {}), ...(x.backup === true ? { backup: true } : {}),
          get signed() { return signedNow(); }, fresh: Number.isFinite(at) && Math.abs(at - nowMs) <= skewMs,
          // for verifyMany (below): what it is checked with, and its answer kept
          checkArgs: () => (parses ? lobbySignedArgs({ id, nodeKey, nowMs: at, x }) : null), setChecked: (ok) => { checked = keep(ok); }, isChecked: () => checked === true,
          // ONE SEAT'S NAMES FOR ONE ROUND, BOUNDED before the costly signature check (kanban #1864, identity.js NAMES_PER_SEAT)
          names: Array.isArray(x.names) ? x.names.slice(0, NAMES_PER_SEAT) : [],
          // THE GAME'S WARNINGS BEFORE ENTRY (§18A.7): the seat's word, only known codes kept (entry-warnings.js)
          warnings: Array.isArray(x.warnings) ? x.warnings.filter((k) => typeof k === 'string') : [],
          // RESERVE SEATS (§5A.7): the seat's word on who is seated - the join checks the certificate itself
          committee: x.committee && typeof x.committee === 'object' ? x.committee : null });
      }
    } catch (e) { refused.push(`${node}: ${e.message}`); failed.push(String(node)); if (e && e.silent) unanswered.push(String(node)); }
  }
  const rows = [], closed = [];
  const namesFrom = new Map();                              // id -> the names its row checks (namesToCheck)
  // WHY NO ROW (kanban #1133): listings read, rounds named, contracts known, listings stale or with a false signature, rounds short of agreement
  const why = { listings: 0, rounds: said.size, contracts: 0, stale: 0, sigFalse: 0, notEnough: 0 };
  for (const counts of said.values()) why.listings += counts.length;
  // A ROUND'S CONTRACT FROM A NODE THAT ANSWERED FIRST, so a silent one costs its limit once per paint, not once per row.
  // AND A NODE WHOSE READ FAILED OUTRIGHT GOES LAST TOO (kanban #1133, the owner's phone 2026-11-05 09:10 local: "raw 0 ... ref 11" - the page's
  // kept list began with dead quick tunnels and the stopped T3 seats; fetchRound asked each of them twice, in order, before a live seat, so
  // every contract came late or not at all, and a round that failed is held unreadable for UNREADABLE_MS: the lobby showed no window).
  // Order: answered, then silent, then failed.
  const failedSet = new Set(failed.map(String)), silentSet = new Set(unanswered.map(String));
  const answeredFirst = [...unique.filter((n) => !failedSet.has(String(n))), ...unique.filter((n) => silentSet.has(String(n))),
    ...unique.filter((n) => failedSet.has(String(n)) && !silentSet.has(String(n)))];
  // KEPT BY ID, FETCHED 16 AT A TIME (2026-09-30, testnet4 series 3cfbe516: ~450 rounds listed, each contract
  // fetched one after another on every paint). A round's id is its contract's hash, so a kept contract cannot go stale.
  // THE SOONEST FIRST, A FEW AT A READ (kanban #946, measured 2026-11-01: 304 contracts before the first paint, 3.6 of 7.7 s): a lobby shows the next round of each kind; the far ones come with the next reads
  // THE OPENED GAME'S CONTRACTS FIRST (kanban #1133, the owner's phone on UI 549: client 3.1 s, the lobby's first answer 13.2 s - its first read
  // listed 157 rounds of every game and fetched 64 contracts, soonest first, mostly another game's, before it answered): with `preferGames`
  // (the page's chosen game's version ids), that game's rounds are fetched first and every one of them, the rest of the read at most
  // LOBBY_OTHER_CONTRACTS_PER_READ; the others follow on the next reads, a second apart
  for (const [id, at] of UNREADABLE) if (!(nowMs - at < UNREADABLE_MS)) UNREADABLE.delete(id);   // kanban #4168
  // Reuse any contract another caller (joinFromQuery, findOwedRounds, etc.) already verified and kept (kanban #3797).
  for (const id of said.keys()) {
    if (CONTRACTS.has(id)) continue;
    const held = keptRoundContract(id), was = UNPROVEN.get(id);
    // proven below like any other, in this read where its nodes are heard. What another part read meanwhile, for the round a player tapped first of all, is taken at once, and once
    if (held && !was) UNPROVEN.set(id, { contract: held, held, from: null, seen: new Set(), quick: 0, turn: 0, again: nowMs + ROUND_404_FIRST_MS });
    else if (held && was.held !== held) { was.contract = held; was.held = held; }
  }
  const again = [...said.keys()].filter((id) => !CONTRACTS.has(id) && UNPROVEN.has(id) && unprovenDue(UNPROVEN.get(id), said.get(id), nowMs));
  const open = [...said.keys()].filter((id) => !CONTRACTS.has(id) && !UNPROVEN.has(id) && !(nowMs - (UNREADABLE.get(id) ?? -Infinity) < UNREADABLE_MS))
    // A ROUND STILL TAKING ENTRIES FIRST (kanban #1391, the owner 2026-11-09 "Make sure it is everything fast"; measured on live UI 600: the seats list the
    // rounds closed in the last 2 h too, RPS 8 s apart, and the first read fetched its 64 contracts soonest first - every one already closed - so it made
    // no row and the game said "The next round opens in a moment" until the second read, 13-14 s after the game opened): the open ones, soonest first,
    // then the closed ones, soonest first
    .sort((a, b) => (((soonest.get(a) ?? Infinity) <= nowMs) - ((soonest.get(b) ?? Infinity) <= nowMs)) || ((soonest.get(a) ?? Infinity) - (soonest.get(b) ?? Infinity)));
  const prefer = Array.isArray(preferGames) && preferGames.length ? new Set(preferGames.map((g) => String(g).toLowerCase())) : null;
  const tiers = prefer
    ? [open.filter((id) => prefer.has(gameOf.get(id))), open.filter((id) => !prefer.has(gameOf.get(id))).slice(0, LOBBY_OTHER_CONTRACTS_PER_READ)]
    : [open];
  // EACH SEAT ITS TURN AT THE READ'S CONTRACT BUDGET (kanban #2556, audit #1489 r13): the order above is any seat's word (its close, its game), so
  // one seat listing hundreds of made-up ids closing soonest took all LOBBY_CONTRACTS_PER_READ every read - each 404s, is held unreadable, the next
  // made-up ones take their place - and the honest seats' new round was never fetched and got no row. Now the seats take turns, each its own
  // listed ids in the order above (the opened game's first, as before): one seat's listing costs at most its share while others list rounds too,
  // and a read whose ids all fit takes every one of them, as before
  const wanted = [];
  const picked = new Set();
  for (const tier of tiers) {
    const bySeat = new Map();
    for (const id of tier) for (const c of said.get(id) || []) {
      const k = String(c.node);
      if (!bySeat.has(k)) bySeat.set(k, []);
      const l = bySeat.get(k);
      if (l[l.length - 1] !== id) l.push(id);
    }
    const queues = [...bySeat.values()].map((ids) => ({ ids, at: 0 }));
    while (wanted.length < LOBBY_CONTRACTS_PER_READ && queues.some((q) => q.at < q.ids.length))
      for (const q of queues) {
        while (q.at < q.ids.length && picked.has(q.ids[q.at])) q.at++;
        if (q.at < q.ids.length && wanted.length < LOBBY_CONTRACTS_PER_READ) { picked.add(q.ids[q.at]); wanted.push(q.ids[q.at]); q.at++; }
      }
  }
  // ASK THE SEATS THAT LISTED EACH ROUND FIRST (kanban #3797): passing answeredFirst for every round asked all earlier
  // seats in the list first - when a round was held only by a seat near the end, every other seat answered 404.
  const seatsFor = (id) => {
    const listedBy = new Set((said.get(id) || []).map((c) => String(c.node)));
    const first = answeredFirst.filter((n) => listedBy.has(String(n)));
    const rest = answeredFirst.filter((n) => !listedBy.has(String(n)));
    return first.length ? [...first, ...rest] : answeredFirst;
  };
  for (const id of again.slice(0, LOBBY_CONTRACTS_PER_READ)) askOneMore(id, UNPROVEN.get(id), seatsFor(id), { fetcher: ask, nowMs });
  // NOT ONE SEAT'S WORD FOR EVERY ROUND (the critic, 12-23; kanban #6991): a round's id does not cover its nodes, and a seat before the draw, or a false one, hands others. Taken is the one whose
  // nodes have said in this very read that they hold the round, as many as it needs; else the one two seats handed alike; before anybody holds it any. None of these: asked for as ever
  const taken = new Map();
  for (const id of given.size ? wanted : []) {
    const cs = (given.get(id) || []).map(({ node, text }) => { try { const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0)), c = decodeRoundContract(bytes); return toHex(roundId(c)) === id ? { node, bytes, nodes: new Set((c.nodes || []).map((k) => toHex(k))), needed: receiptsNeeded(c.gameVerifySlots) } : null; } catch { return null; } }).filter(Boolean);
    const held = new Set((said.get(id) || []).filter((c) => c.fresh && c.assignedHere).map((c) => c.key)), word = (x) => [...x.nodes].join();
    // Of several the one most of whose nodes were heard; what no second seat hands alike only beside the word of the seat that would be asked first, or one false seat spoke for a silent one
    for (const x of cs) x.heard = [...x.nodes].filter((k) => held.has(k)).length;
    const best = [...cs].sort((x, y) => y.heard - x.heard)[0], first = String(seatsFor(id)[0]);
    const stands = best && best.heard >= best.needed && cs.some((x) => String(x.node) === first || (x !== best && word(x) === word(best)));
    const one = (stands && best) || cs.find((x) => x.nodes.size && cs.some((y) => y !== x && word(y) === word(x))) || (held.size ? null : cs[0]);
    if (one) taken.set(id, one);
  }
  // a contract handed along is read as that seat's own answer to GET /round, a line as its answer to GET /series-template: hashed, checked and refused there like any other
  const handed = (node) => async (url, init) => {
    const base = `${String(node).replace(/\/+$/, '')}/`, [door, id] = String(url).startsWith(base) ? String(url).slice(base.length).split('?id=') : [];
    if (door === 'round' && taken.has(id) && taken.get(id).node === node) { const { bytes } = taken.get(id); taken.delete(id); return new Response(bytes); }
    if (door === 'series-template' && lines.has(`${node} ${id}`)) return new Response(lines.get(`${node} ${id}`));
    return ask(url, init);
  };
  const seatsOf = (id) => { const order = seatsFor(id), g = taken.get(id); return g ? [g.node, ...order.filter((n) => n !== g.node)] : order; };
  for (let i = 0; i < wanted.length; i += 16)
    await Promise.all(wanted.slice(i, i + 16).map((id) => fetchRound(id, seatsOf(id), { fetcher: taken.has(id) ? handed(taken.get(id).node) : ask, nowMs, calm: true, keep: false })
      .then(({ contract, from }) => { UNPROVEN.set(id, { contract, from, seen: new Set([String(from)]), quick: 0, turn: 0, again: nowMs + ROUND_404_FIRST_MS }); UNREADABLE.delete(id); },
        (e) => { UNREADABLE.set(id, nowMs); refused.push(`${id.slice(0, 16)}: ${e.message}`); })));
  // kanban #4168: the bounds, after this read's fetches
  if (CONTRACTS.size > LOBBY_CONTRACTS_KEPT) for (const id of [...CONTRACTS.keys()]) { if (CONTRACTS.size <= LOBBY_CONTRACTS_KEPT) break; if (!said.has(id)) CONTRACTS.delete(id); }
  if (CONTRACTS.size > LOBBY_CONTRACTS_KEPT) for (const id of [...CONTRACTS.keys()]) { if (CONTRACTS.size <= LOBBY_CONTRACTS_KEPT) break; CONTRACTS.delete(id); }
  if (UNPROVEN.size > LOBBY_CONTRACTS_KEPT) for (const id of [...UNPROVEN.keys()]) { if (UNPROVEN.size <= LOBBY_CONTRACTS_KEPT) break; if (!said.has(id)) UNPROVEN.delete(id); }
  if (UNPROVEN.size > LOBBY_CONTRACTS_KEPT) for (const id of [...UNPROVEN.keys()]) { if (UNPROVEN.size <= LOBBY_CONTRACTS_KEPT) break; UNPROVEN.delete(id); }
  if (UNREADABLE.size > UNREADABLE_KEPT) for (const id of [...UNREADABLE.keys()]) { if (UNREADABLE.size <= UNREADABLE_KEPT) break; UNREADABLE.delete(id); }
  // EVERY SIGNATURE THAT COULD COUNT, CHECKED IN ONE BATCH OFF THE PAGE'S THREAD (kanban #573): `verifyMany([{ sig, msg, key }])` answers
  // a promise of booleans (the page runs it in a worker); without it each listing is checked by `verify` when it is first asked, as before
  if (typeof verifyMany === 'function') {
    const todo = [];
    for (const [id, counts] of said) {
      const contract = CONTRACTS.get(id) || UNPROVEN.get(id)?.contract;
      if (!contract || BigInt(Math.floor(nowMs)) >= contract.entryCloseMs) continue;
      const signerNodes = new Set(contract.nodes.map((k) => toHex(k)));
      for (const c of counts) if (c.fresh && signerNodes.has(c.key) && c.phase === 'open' && c.assignedHere && !c.isChecked()) { const a = c.checkArgs(); if (a) todo.push([c, a]); else c.setChecked(false); }
    }
    if (todo.length) {
      let ok = null;
      try { ok = await verifyMany(todo.map(([, a]) => a)); } catch { ok = null; }
      // a batch that did not answer leaves each listing to `verify`, as before
      if (Array.isArray(ok) && ok.length === todo.length) todo.forEach(([c], i) => c.setChecked(ok[i] === true));
    }
  }
  for (const [id, counts] of said) {
    const contract = CONTRACTS.get(id) || UNPROVEN.get(id)?.contract;
    if (!contract) continue;
    const now = BigInt(Math.floor(nowMs));
    // A ROUND WHOSE ENTRY HAS CLOSED takes no row - but one the seats still list, closed within the last 2 h, is named apart
    //: a player's orders in it are read back from its seats after a reload, and its result follows
    if (now >= contract.entryCloseMs) { if (now - contract.entryCloseMs < CLOSED_KEPT_MS) closed.push({ id, contract, entryCloseMs: Number(contract.entryCloseMs) }); continue; }
    const pays = roundPays(contract);
    // NO 2-OF-2 PAYING FEDERATION IS OFFERED (PRIORITIES item 5; 2026-09-27 10:04). One node is one guardian, so
    // a paying round's committee is its federation's guardians - seven, 5 of 7 - and two signer nodes cannot be that.
    // Such a round gets no row, however its nodes list it; it is named with the refusals. The free 2-of-2 stays.
    if (pays && contract.nodes.length === 2) {
      refused.push(`${id.slice(0, 16)}: a paying round on a 2-of-2 committee is not offered - a paying round's seats are its federation's guardians, one node one guardian`);
      continue;
    }
    const phase = now < contract.committeeTimeMs ? 'pending' : 'open';
    // WHO COUNTS: a signer node of THIS round (its key in the verified contract), its
    // own signature, recent, saying open and assigned. Each key once.
    const signerNodes = new Set(contract.nodes.map((k) => toHex(k)));
    let needed;
    try { needed = receiptsNeeded(contract.gameVerifySlots); } catch { needed = contract.nodes.length; }
    const agreeing = new Set();
    for (const c of counts) {
      c.counts = !!(c.fresh && signerNodes.has(c.key) && c.phase === 'open' && c.assignedHere && c.signed);   // the signature last: it is the costly part
      if (c.counts) agreeing.add(c.key);
      // why a listing did not count (kanban #1133, for a page's diagnostics)
      if (!c.fresh) why.stale++; else if (signerNodes.has(c.key) && c.phase === 'open' && c.assignedHere && !c.signed) why.sigFalse++;
    }
    // ENOUGH OF THE NODES IT NAMES HAVE SIGNED FOR IT: from here on the contract is kept, for a join too (kanban #6991)
    const unproven = UNPROVEN.get(id);
    if (unproven && signerNodes.size && agreeing.size >= needed) { CONTRACTS.set(id, contract); keepRoundContract(id, contract, unproven.from || 'the lobby'); UNPROVEN.delete(id); }
    // THE SEATED (§5A.7): where the seats seat, the row lists who a certificate seats - and is not joined before one stands
    // ONLY THE LISTINGS THAT COUNT, ONE PER SIGNER NODE (kanban #4213, audit #4138): every listing's unsigned committee.seated was read, so one
    // seat outside the committee, listed first, named itself seated (a joinable row the seats refuse) or an empty seating (a drawn round held back)
    const seatedKeys = new Set();
    const seatingSaid = counts.filter((c) => c.counts && !seatedKeys.has(c.key) && seatedKeys.add(c.key)).map((c) => c.committee).filter((x) => x && x.seated);
    const seatedBy = seatingSaid.find((x) => x.seated.game && x.seated.settlement) || null;
    const seating = !seatingSaid.length ? null : seatedBy
      ? { state: 'named', game: seatedBy.game, settlement: seatedBy.settlement, drawn: seatedBy.drawnCount || null }
      : { state: seatingSaid.some((x) => x.equivocated) ? 'equivocated' : 'pending' };
    namesFrom.set(id, namesToCheck(counts, signerNodes));
    rows.push({
      id, phase,
      seating,
      free: !pays,
      wallet: pays ? 'federation-lock' : 'none',
      stakeMsat: contract.stakeMsat,
      committeeTimeMs: Number(contract.committeeTimeMs), startTimeMs: Number(contract.startTimeMs),
      // A LATE-JOIN ROUND IS OFFERED ONLY WHILE A JOIN STILL REACHES A SEAT BEFORE 45 s OF ITS RUN REMAIN: its
      // close here is start + 37 s less the join's time, not the bytes' start + 45 s - the row, its "closes in" and the pick.
      entryCloseMs: entryOpenUntilMs(contract),
      said: counts,
      signerNodesAgree: agreeing.size, needed, signerNodes: signerNodes.size,
      joinable: phase === 'open' && agreeing.size >= needed && (!seating || seating.state === 'named'),
      // SHORT ONLY BECAUSE SEATS ARE NOT HEARD (kanban #6905, measured 2026-12-23: with four to six seats silent in a first read a table all seven list stood at 4 of 5, and this page took
      // another table than the player beside it): more seats than may lie say yes, and with every seat not heard it could reach `needed`. A seat heard that does not say yes counts as a no.
      // It says which table to look at, never that a stake may go there: that takes `joinable`, and the handout the seats themselves
      short: phase === 'open' && agreeing.size < needed && agreeing.size > signerNodes.size - needed && !!seating && seating.state === 'named'
        && agreeing.size + [...signerNodes].filter((k) => !agreeing.has(k) && !heard.has(k)).length >= needed,
      // A NODE THAT CALLED A PAYING ROUND FREE, OR THE REVERSE, IS NAMED: the row
      // says what the contract says, and the disagreement is shown beside it.
      disagrees: counts.filter((c) => c.free !== !pays).map((c) => c.node),
      names: [],                                            // checked below, within the read's budget (kanban #2259, #2276)
      // WHAT THE PLAYER IS WARNED OF BEFORE ENTRY (§18A.7 / §22A): a paying round's only
      // ONLY FROM THE LISTINGS THAT COUNT (kanban #2557): a seat outside the round's committee, or one whose listing is stale or
      // falsely signed, named 'census_objected' on every paid round and the 'Before you stake' dialog showed it. A game warning is
      // taken from a fresh, signed listing of a signer node; 'census_objected' (its seats take no entry) only when at least the
      // round's threshold of those name it. The listing signature does not cover the codes, so one signer node can still name them.
      warnings: pays ? entryWarnings(contract, seatWarnings(counts.filter((c) => c.counts), needed)) : [],
      contract,
      // THE ROUND'S GAME, FROM ITS CONTRACT (checked against the round id above, so no node's word): one row per game and
      // kind; a market (§0A.7a) - pinned, or a round naming no core, which only a market does - is joined by its pick sheet
      game: contract.gameId instanceof Uint8Array ? toHex(contract.gameId) : '',
      // AND ITS NAME AND VERSION RANK (2026-10-16: "games show up as duplicates it's always the same round twice" -
      // nextblock v1's duty day and v3's grid start a round at the same instants, and the lobby kept one row per game ID)
      // its game's name and version rank from the signed manifest this page holds (kanban #3967: no compiled table)
      gameName: heldGame(contract.gameId) ? heldGame(contract.gameId).name : '',
      gameRank: heldGame(contract.gameId) ? Number(heldGame(contract.gameId).requiredProtocolVersion || 1) : 0,
      market: contract.gameId instanceof Uint8Array ? marketOf(contract.gameId) : null,
      // A ROUND OF A MARKET TEMPLATE ASKS ITS OWN QUESTION (feature 5): from the contract checked above, never a node's word
      event: contract.event || null,
      marketLike: contract.simCoreHash instanceof Uint8Array && contract.simCoreHash.every((b) => b === 0),
    });
  }
  rows.sort((x, y) => (x.phase === y.phase ? x.entryCloseMs - y.entryCloseMs : (x.phase === 'open' ? -1 : 1)));
  // THE NAMES, CHECKED WITHIN ONE BUDGET FOR THE WHOLE READ (kanban #2259, #2276): a joinable row first (its signer nodes agree), then the
  // opened game's, then in the rows' order; a row the budget does not reach shows no names this read
  // AND FAIR ACROSS THE SEATS THAT SUPPLY THEM (kanban #2342; refute of #2259): the read's budget was one pool, so two colluding seats' made-up
  // joinable rounds that close sooner (8 x 128 forged names) spent all of it before an honest round was reached - its real names [] on every
  // read. Each check is now charged to the seat that supplied the name, and each seat gets an equal share of the read's budget: a seat
  // is one of the nodes the page asks (one key per answer), so no seat's forgeries can take another seat's share
  const supplying = new Set();
  for (const from of namesFrom.values()) for (const n of from) supplying.add(n.by);
  const nameBudget = { left: LOBBY_NAME_CHECKS_PER_READ, perSeat: new Map(), share: Math.floor(LOBBY_NAME_CHECKS_PER_READ / Math.max(1, supplying.size)) };
  const preferRow = Array.isArray(preferGames) && preferGames.length ? new Set(preferGames.map((g) => String(g).toLowerCase())) : null;
  const rank = (r) => (r.joinable ? 0 : 2) + (preferRow && preferRow.has(r.game) ? 0 : 1);
  for (const r of rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) => rank(a) - rank(b) || i - j).map(([r]) => r)) {
    const from = namesFrom.get(r.id) || [];
    r.names = from.length ? checkedNames(from, r.id, verify, nameBudget) : [];
  }
  // FAILED NOW: skipped from here on for FAILED_NODE_SKIP_MS; ANSWERED NOW: out of the list (kanban #1133)
  if (skipFailed) { const silentNow = new Set(unanswered.map(String)), failedNow = new Set(failed.map(String));
    for (const n of unique) { const k = String(n); if (failedNow.has(k) && !silentNow.has(k)) { const times = (FAILS.get(k) || 0) + 1; FAILS.set(k, times); down.set(k, nowMs + Math.min(FAILED_NODE_SKIP_MS, FAILED_NODE_FIRST_SKIP_MS * 2 ** (times - 1))); } else if (!failedNow.has(k)) { down.delete(k); FAILS.delete(k); } }
    downSave(nowMs); }
  // kanban #6259: rounds still taking entries (of the games asked for) that the seats named and whose contract is not here - a list with some is not "read, holds none"
  const openMissing = [...said.keys()].filter((id) => !CONTRACTS.has(id) && !UNPROVEN.has(id) && (soonest.get(id) ?? Infinity) > nowMs && (!prefer || !gameOf.has(id) || prefer.has(gameOf.get(id)))).length;
  return { rows, closed, refused, unanswered, failed, asked: unique.length, skipped: unique === named ? [] : skipped, why: { ...why, openMissing, contracts: [...said.keys()].filter((id) => CONTRACTS.has(id) || UNPROVEN.has(id)).length, unreadable: [...said.keys()].filter((id) => UNREADABLE.has(id)).length,
    contractError: (refused.find((r) => /^[0-9a-f]{16}: /.test(r)) || '').slice(0, 160) } };
}

/**
 * ONE FREE ROUND AND ONE PAYING ROUND, NEVER TWO OF EITHER (2026-09-15 16:08: "ALWAYS
 * exactly ONE no-money FREE round and ONE paying 2-of-2"). The signer nodes hold more than one of a kind
 * for a while - a rollover opens the next round a minute before the last one's entry closes, and
 * a launcher restart opens a fresh pair beside the pair it left. Measured before: the Daily listed
 * 2 FREE and 2 PAID. Per kind this keeps one row: a joinable one over one that is not, an open one
 * over a pending one, then the one with the most entry left. Order is kept.
 */
// A SERIES ROUND CLOSES ITS ENTRY AT ITS START, and a paying join - the deposit, then the stake lock - takes minutes: the
// row shown is the soonest series round that still leaves this much.
// 3 MIN, NOT 20 (INSTANT-1527, 2026-09-30 15:23: "A payable round is always in the lobby. The player can join one
// now. Do not hide paying rows until their start is 20 minutes away"). The 20 min covered a join whose deposit invoice
// took 5-7 min - measured, the lock client's depositFor alone was 256.8 s. The invoice is asked at once now and the wallet
// is open from the lobby; measured on game 2, payment to a committed entry was ~50 s. A series starts a round every 90 s,
// so the row shown starts within 3 to 4.5 min.
// 90 S, THE JOIN ITSELF (2026-09-30: the next possible paid round is always visible - no 3 minute lead): the row is the next paying round a join can still enter before its entry closes at its start. Measured live on
// the testnet4 page 13:54Z: PLAY to the deposit invoice 23.5 s; game 2, payment to a committed entry ~50 s.
export const SERIES_JOIN_LEAD_MS = 90000;
// 15 S WHEN NOTHING HAS TO BE DEPOSITED FIRST (2026-10-03: "I always have to wait for the next round that starts in
// XX minutes"): a free row, or a paid row whose stake the player wallet already holds, is the soonest round with 15 s of
// entry left - measured on 0.0.2483, a funded paid PLAY 12.96 s before the start showed the round loaded in 1.20 s and its
// entry was taken at 7 of 7 before the start (V4, 3a16ec30). A wallet that must take a deposit first keeps the 90 s.
export const FUNDED_JOIN_LEAD_MS = 15000;
// NO LEAD (2026-10-04: "es darf niemals mehr als 90 Sekunden bei 'closes in' stehen. Ich darf immer
// 45 sekunden in einer Runde bereits joinen"): the paid row is the soonest series round whose entry is still open, funded
// or not. A series opens a round every 90 s and its entry closes 45 s after its start, so the row's "closes in" is never
// over 90 s. Measured on 0.0.2527: an empty wallet's 90 s lead showed "closes in 1:41" for a round starting in 0:56.
// A join whose deposit misses the entry close moves on to the next round (the page, ARENA_LOBBY_ACT.join).
export const JOIN_LEAD_MS = 0;
export const LOBBY_PER_SERIES = 8;
/** How long a seat's listing answer is reused before the seat is asked again (kanban #1451): the seat keeps its own listing 5 s. */
export const LOBBY_REREAD_MS = 5000;
const LOBBY_KEPT = new WeakMap();   // fetcher -> url -> { at, status, text }
/**
 * A LOBBY READ THAT GOT NO ANSWER KEEPS ITS LAST ROWS (2026-10-01 15:25, HARD: "A player opening the page sees a
 * free row and a paid testnet4 row together. Do not drop free to show testnet4. Do not drop testnet4 to show free.").
 * Measured on the live page under load: each paint read the free nodes and the testnet4 nodes, and a side whose nodes did
 * not answer in time came back with no rows - the page showed the paid row alone, then both, then the free row alone. A
 * read with rows is taken as it is; one with no rows because its nodes went unanswered (or refused) keeps the rows it last
 * had, while their entry is still open (a read still in flight, `pending`, the same). A side that answered and lists
 * nothing lists nothing.
 */
export function lobbyKeepWhenUnanswered(previousRows, got, nowMs = Date.now()) {
  const rows = (got && got.rows) || [];
  if (rows.length) return rows;
  const silent = !!(got && (got.pending || (got.unanswered && got.unanswered.length) || (got.refused && got.refused.length)));
  if (!silent) return rows;
  return (previousRows || []).filter((r) => Number(r.entryCloseMs) > Number(nowMs));
}

/**
 * THE ROUND PLAY CHOSE STAYS THE ROW OF ITS KIND (2026-10-02: "once a round has been selected with play the
 * highlighting may no longer change when the other round is newer, currently while it's waiting it is switching the
 * highlight to the other round"): lobbyOnePerKind picks the soonest round that still leaves the join lead, so while a join
 * waits for its round the pick moved on to the next one. With `joinedId` named and still listed, its row replaces the
 * pick of its own kind (free or paying); the other kind is untouched. Unlisted (over), nothing is pinned.
 */
export function lobbyKeepJoined(picked, rows, joinedId) {
  if (!joinedId) return picked;
  const joined = (rows || []).find((r) => r.id === joinedId);
  if (!joined) return picked;
  const kind = (r) => (r.free ? 'free' : 'paying');
  const replaced = picked.map((r) => (kind(r) === kind(joined) ? joined : r));
  return picked.some((r) => kind(r) === kind(joined)) ? replaced : [...replaced, joined];
}

export function lobbyOnePerKind(rows, nowMs = Date.now(), { paidSeriesOnly = false, leadMsFor = () => JOIN_LEAD_MS } = {}) {
  // ONLY 90-SECOND PAID ROUNDS (2026-10-01: "We want always 90 second rounds in Testnet ... no paid row till
  // then"): with `paidSeriesOnly` a paying round that is not a series round - the runner's one-off with its 6 h entry
  // window - is never listed; until a series' rounds can be joined there is no paid row. Free rows are untouched.
  // Measured 05:26Z: series 8172fffd's round 0, a day out, showed as "PAID · 100 sats · closes 1113:28 · 0 of 5 signer nodes
  // - waiting" - a paid row before any can be joined. So a paid row is listed only once it can be joined.
  if (paidSeriesOnly) rows = rows.filter((r) => r.free || (!!(r.contract && r.contract.seriesId instanceof Uint8Array) && !!r.joinable));
  // THE SERIES FIRST (2026-09-30 08:50: "Only the 72-hour series ... count"; a one-off round such as 5eaa0966 does
  // not): a round of a series beats one naming none; among series rounds, the soonest with the join lead left; otherwise
  // as before - joinable, then open, then the latest entry close.
  const series = (r) => !!(r.contract && r.contract.seriesId instanceof Uint8Array);
  const leads = (r) => r.entryCloseMs - nowMs > leadMsFor(r);
  // A SERIES' START, its round's start less i x 90 s: of two series the later-starting one is the one posted after
  // (2026-09-30: "That series takes priority over the old posted rounds").
  const seriesStart = (r) => BigInt(r.contract.startTimeMs) - BigInt(r.contract.roundIndex || 0) * 90000n;
  // THE NEWEST SERIES DECIDES THE STAKE, THE SOONEST ROUND OF THAT STAKE WINS (2026-09-30: "the newest series
  // decides only the stake. Among joinable rows with that stake, the soonest round wins"; 16:31: until the new series is
  // active the old rounds stand). Per kind, the stake of the newest series with a JOINABLE row - open and assigned - is the
  // stake shown: 100 sat over 3cfbe516's 10000 once 8172fffd can be joined, and before that the old series' own. Between
  // two series of that one stake - 8172fffd and the next day's - nothing but the soonest round decides: measured by the rule
  // before this, k=2's first round, joinable 2 h before its start, would have hidden 8172fffd's last two hours of rounds.
  const winningStake = new Map();
  // ONE ROW PER GAME AND KIND: a market's paying row never takes nextblock's - BY THE GAME'S NAME, so its
  // versions share the row (v1's and v3's rounds of one instant were two rows, "always the same round twice")
  const kindOf = (r) => `${r.gameName || r.game || ''}:${r.free ? 'free' : 'paying'}`;
  for (const r of rows) {
    if (!series(r) || !r.joinable) continue;
    const kind = kindOf(r);
    const had = winningStake.get(kind);
    if (!had || seriesStart(r) > had.start) winningStake.set(kind, { start: seriesStart(r), stake: BigInt(r.stakeMsat) });
  }
  const ofWinningStake = (r) => { const w = winningStake.get(kindOf(r)); return !w || BigInt(r.stakeMsat) === w.stake; };
  const better = (x, y) => (ofWinningStake(x) !== ofWinningStake(y) ? ofWinningStake(x)
    : x.joinable !== y.joinable ? x.joinable
    : series(x) !== series(y) ? series(x)
      : series(x) && leads(x) !== leads(y) ? leads(x)
        : series(x) ? (x.entryCloseMs !== y.entryCloseMs ? x.entryCloseMs < y.entryCloseMs : Number(x.gameRank || 0) > Number(y.gameRank || 0))
          : x.phase !== y.phase ? x.phase === 'open' : x.entryCloseMs > y.entryCloseMs);
  const kept = new Map();
  for (const r of rows) {
    const kind = kindOf(r);
    if (!kept.has(kind) || better(r, kept.get(kind))) kept.set(kind, r);
  }
  const keep = new Set(kept.values());
  return rows.filter((r) => keep.has(r));
}

/**
 * THE ROWS AS THEY ARE READ (2026-10-05: "That row is the round it can still enter. It is not the round
 * after next."): one per kind, paid rows of a series only, no lead whatever the wallet holds, picked at `nowMs` - the clock of
 * the read, not of the last paint. Measured on 0.0.2740 with a funded seat: the last paint's pick left the closed round as
 * the row for ~1 s after each entry close. A join on a listed round keeps that round while the join is still going (`going`:
 * PLAY just before the close is still joining after it, and the seats take its entry until start + 45 s), and otherwise
 * only WHILE ITS ENTRY IS OPEN: measured on 0.0.2741, a join left "joined" on a closed round (a run's end, then "exit game")
 * kept it as the row ("closes in 0:00", not joinable) for as long as the nodes listed it.
 */
export function lobbyRowsAt(rows, nowMs = Date.now(), joinedId = null, { going = false } = {}) {
  const held = (rows || []).find((r) => r.id === joinedId);
  const keep = held && (going || Number(held.entryCloseMs) > Number(nowMs)) ? joinedId : null;
  return lobbyKeepJoined(lobbyOnePerKind(rows || [], nowMs, { paidSeriesOnly: true }), rows, keep);
}

/** A row's stake in whole sats, as the lobby says it: 0 for a free round. */
export const lobbyStakeSats = (row) => (row.free ? 0 : Number(BigInt(row.stakeMsat) / 1000n));

const lobbyClock = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** One row as the page shows it; the page draws this string and adds nothing. */
// AND ITS FEDERATION'S LOAD (§23A.3,: "the seats show load beside every round"; "The lobby shows every round with
// its federation and load"): `loads` is the page's verified statuses by federation id hex (federationStatuses), the load of
// a paying row's federation said beside its stake when known
const fedWords = (row, loads) => {
  const fid = row.contract && row.contract.federationId instanceof Uint8Array ? toHex(row.contract.federationId) : null;
  if (!fid) return '';
  const f = loads && typeof loads.get === 'function' ? loads.get(fid) : null;
  // AND WHY, WHEN IT IS NOT THE ONE A SEAT WOULD NAME (§23A.3: "A seat opening a round names the OPEN federation with the
  // lowest load ...; a creator who names another has the client show why"): another OPEN federation the page holds is lower
  let why = '';
  if (f && typeof f.load === 'number' && typeof loads.values === 'function') {
    const lower = [...loads.values()].filter((x) => x && x.status === 'OPEN' && typeof x.load === 'number' && x.federation !== fid && x.load < f.load)
      .sort((a, b) => a.load - b.load)[0];
    if (lower) why = ` - not the lowest-load federation: ${String(lower.federation).slice(0, 8)} is at ${lower.load.toFixed(2)}`;
  }
  return ` in federation ${fid.slice(0, 8)}` + (f && typeof f.load === 'number' ? ` (load ${f.load.toFixed(2)}${why})` : '');
};
/**
 * WHAT THE PLAYER SEES BEFORE APPROVAL (spec §22A "Transparency": "the selected node identities (or "pending" per §5A.5), any
 * committee overlap, whether any selected operator is playing"; §5A.13 "The client MUST show, before commitment, whether any
 * selected node's operator is playing"). From a paying row's seating (who the certificate seats), the census
 * this page checked (each node's advert names its operator_id) and the round's players (their checked name records):
 *   { pending, settlement: [{ node, operator }], operators, both, operatorsPlaying }
 */
export function approvalFacts(row, census = null) {
  if (!row || !row.seating || row.seating.state !== 'named') return { pending: true };
  const opOf = new Map();
  for (const e of census || []) {
    const k = e && e.pubkey ? (e.pubkey instanceof Uint8Array ? toHex(e.pubkey) : String(e.pubkey)).toLowerCase() : null;
    if (k) opOf.set(k, String((e.advert && e.advert.operatorId) || '').toLowerCase());
  }
  const game = (row.seating.game || []).map((k) => String(k).toLowerCase());
  const settlement = (row.seating.settlement || []).map((k) => String(k).toLowerCase());
  const both = settlement.filter((k) => game.includes(k)).length;
  const operators = [...new Set([...game, ...settlement].map((k) => opOf.get(k)).filter(Boolean))];
  const players = new Set((row.names || []).map((n) => String(n.player || '').toLowerCase()).filter(Boolean));
  return { pending: false, settlement: settlement.map((node) => ({ node, operator: opOf.get(node) || null })), operators, both,
    of: settlement.length, operatorsPlaying: operators.filter((o) => players.has(o)), censusKnown: opOf.size > 0 };
}

/** The lobby line's words for a stake ceiling (census-health.js stakeWithinCeiling's answer). */
export function ceilingWords(c, contract) {
  const test = contract && contract.networkId && isTestNetwork(contract.networkId);
  const limit = c.ceilingSats === 0n ? 'play money only' : `up to ${String(c.ceilingSats)} sat a stake`;
  return c.ok ? ` · stake ceiling: ${limit} - this stake is within it`
    : ` · stake ceiling: ${limit} - this stake is over it${test ? ' (a test network: shown, not enforced)' : ': refused'}`;
}

/** The lobby line's words for approvalFacts. */
export function approvalWords(f, tooOld = []) {
  // NODES LEFT OUT FOR THEIR PROTOCOL VERSION (scope 3): "node X: protocol too old"
  const old = Array.isArray(tooOld) && tooOld.length
    ? ` · left out, protocol too old: ${tooOld.map((x) => `${String(x && x.node).slice(0, 8)} (speaks ${(Array.isArray(x && x.speaks) ? x.speaks : []).map(protocolVersionName).join(', ') || 'none'})`).join(', ')}` : '';
  if (!f || f.pending) return ' · selected nodes: pending (§5A.5)' + old;
  const ops = !f.censusKnown ? 'operators not read yet' : `${f.operators.length} operator${f.operators.length === 1 ? '' : 's'}${f.operators.length ? ` (${f.operators.map((o) => o.slice(0, 8)).join(', ')})` : ''}`;
  return ` · ${ops} · in both committees: ${f.both} of ${f.of}` + (f.operatorsPlaying.length
    ? ` · a selected operator is playing: ${f.operatorsPlaying.map((o) => o.slice(0, 8)).join(', ')}` : ' · no selected operator is playing') + old;
}

/**
 * THE SETTLEMENT FACTS IN WORDS A PLAYER READS (kanban #821, 2026-10-30, of "Settled by 5 of 9 drawn (d5faf2, ...) · 1 operator (2of2) · both
 * committees 5/5 · no operator playing · left out,...": "Die Meldung ist eher verwirrend"). `facts`: the lobby line from "signer nodes" on. The
 * whole line stays one tap away; one operator behind every node is said, never hidden.
 */
export function settledWords(facts) {
  const t = String(facts || '');
  if (!t) return '';
  if (/: pending\b/.test(t)) return 'The nodes that settle this round are not chosen yet';
  const m = /(\d+) of \d+ drawn/.exec(t) || /nodes: (\d+)/.exec(t);
  const who = m ? `${m[1]} nodes settle this round` : 'Nodes settle this round';
  const one = /(^|· )1 operator\b/.test(t) ? ', all run by one operator' : '';
  const playing = /a selected operator is playing/.test(t) ? ' - one of their operators plays in it' : '';
  return who + one + playing;
}

export function lobbyLine(row, nowMs = Date.now(), { loads = null, census = null, tooOld = null } = {}) {
  // A MARKET'S ROW (§0A.7a): its name, its outcomes, its entry close - the pick sheet says the rest
  if (row.market || row.marketLike) {
    const m = row.market;
    // a round of a template (feature 5) is shown by its own question and labels
    const ev = row.event;
    const what = ev ? `${ev.question}${m ? ` (${m.name})` : ''} · ${ev.outcomes.length} outcomes: ${ev.outcomes.join(' / ')}${m ? '' : ' · a market this page does not know (second confirmation)'}`
      : m ? `${m.name} · ${m.outcomes.length} outcomes: ${m.outcomes.join(' / ')}` : 'a market this page does not know (second confirmation)';
    const money = row.free ? 'free' : `stake ${String(row.stakeMsat / 1000n)} sat`;
    const when = row.phase === 'pending' ? `entry opens in ${lobbyClock(row.committeeTimeMs - nowMs)}` : `pick closes in ${lobbyClock(row.entryCloseMs - nowMs)}`;
    return `${what} · ${money} · ${when}`;
  }
  const money = row.free ? 'free - no wallet, no Lightning'
    : `stake ${String(row.stakeMsat / 1000n)} sat - a federation stake lock${fedWords(row, loads)}`;
  const when = row.phase === 'pending'
    ? `committee: pending, entry opens in ${lobbyClock(row.committeeTimeMs - nowMs)}`
    : `entry open, closes in ${lobbyClock(row.entryCloseMs - nowMs)}`;
  // "N seats agree (M needed)", never "7 of 5" (2026-10-04 11:25Z; seats, not signer nodes - kanban #3538)
  const agree = `${row.signerNodesAgree} ${row.signerNodesAgree === 1 ? 'seat agrees' : 'seats agree'} (${row.needed} needed)`
    + (row.phase === 'open' && !row.joinable ? ` - waiting for ${row.needed - row.signerNodesAgree} more` : '');
  const counts = row.said.map((c) => `${c.joined} joined, ${c.playing} playing (says ${c.node})`).join('; ');
  const who = row.names && row.names.length ? ` · players: ${row.names.map((n) => n.name).join(', ')}` : '';
  // RESERVE SEATS (§5A.7): who is seated, of how many drawn
  const seat = !row.seating ? '' : row.seating.state === 'named'
    ? ` · seats: ${row.seating.settlement.length}${row.seating.drawn ? ` of ${row.seating.drawn.settlement} drawn` : ''} (${row.seating.settlement.map((k) => k.slice(0, 8)).join(', ')})`
    : row.seating.state === 'equivocated' ? ' · two certificates: the round is void' : ' · seats not named yet';
  // AND, FOR A PAYING ROW, WHO SETTLES IT (§22A / §5A.13): operators, overlap, an operator playing
  const approval = row.free ? '' : approvalWords(approvalFacts(row, typeof census === 'function' ? census(row.contract) : census),
    typeof tooOld === 'function' ? (row.contract && row.contract.censusRoot ? tooOld(row.contract) : []) : tooOld || []);
  // THE STAKE CEILING THE CENSUS SUPPORTS (§5A.10): computed here from the census this page checked; a test network
  // shows it and refuses nothing (ruling A of the load rule), mainnet refuses a stake over it
  const entries = row.free ? null : (typeof census === 'function' ? census(row.contract) : census);
  const ceiling = !entries || !entries.length || !row.contract ? '' : ceilingWords(stakeWithinCeiling({ entries, stakeSats: row.stakeMsat / 1000n }), row.contract);
  return `${money} · ${when} · ${agree} · ${counts || 'no seat counts'}${who}${seat}${approval}${ceiling}`
    + (row.disagrees.length ? ` · ${row.disagrees.join(', ')} listed it as ${row.free ? 'paying' : 'free'}` : '');
}

/**
 * A ROUND AN APP MAY OFFER (2026-10-26 ~10:2xZ, the owner on Rock Paper Scissors showing a running round while its tile said 0: "I think
 * that is fake right? ... Fix it in the SDK"): a free round, or a paid one whose committee at least one seat has drawn. Every app reads
 * its rounds through the page's ARENA_GAME.rows() / allRows(), so none offers a round no committee can be drawn for - after a chain
 * switch, a census of a branch the chain left, a census no node of the version is in. A row whose seats say nothing of its committee
 * (seats older than the committee listing) is offered, as before. Before, such a round was offered for 2 h after its committee time.
 */
export function lobbyRowOffered(r) {
  return !!r && lobbyRowNotOffered(r) === null;
}

/**
 * WHY A ROUND IS NOT OFFERED, or null when it is (kanban #761, 2026-10-28 ~10:50Z, the owner on Up/Down: "BTC up or down, 10:45-11:00 UTC?"
 * with Buy Up 50c active, and every order "Order not placed: this round is no longer listed in the lobby" - no round was seated that
 * morning, #757). A paid round is offered only when its committee is drawn AND, where the seats seat (§5A.7 reserve seats), seated in both
 * roles - the lobby's own `joinable` rule (seating 'named'); one drawn but not seated can take no order, so no app offers it.
 *   'not played'  most seats that say so do not play it in its window (the backup rule)
 *   'not drawn'   no seat has drawn its committee
 *   'not seated'  drawn, but no seat names both roles seated (or two certificates void it)
 */
export function lobbyRowNotOffered(r) {
  if (!r) return 'not listed';
  if (r.free) return null;
  // ONE GRID PLAYED PER WINDOW (§5A.5 the backup rule, kanban #702, 2026-10-26: "Yes make it part of the design, in the spec"): a seat names
  // a round it does not play in its window - a backup under a drawn primary, a primary whose backup took entries there - played: false;
  // a round most of the seats that say so do not play is not offered
  // ONLY THE ROUND'S OWN SIGNER NODES VOTE, EACH ONCE (kanban #2555, audit #1489 r13): a row fetchLobby built marks each listing `counts`
  // (fresh, from a signer node of the round, open and assigned there, signed); only those are read, one per node key - before, every
  // listing was, so one seat outside the committee naming the id six times with `played: false` hid a round its signer nodes play
  const fromLobby = (r.said || []).some((c) => c && typeof c.counts === 'boolean');
  const keys = new Set();
  const plays = (r.said || []).filter((c) => c && typeof c.played === 'boolean'
    && (!fromLobby || (c.counts === true && !keys.has(c.key) && keys.add(c.key))));
  if (plays.length && plays.filter((c) => !c.played).length * 2 > plays.length) return 'not played';
  const said = (r.said || []).map((c) => c && c.committee).filter(Boolean);
  // a seat names a drawn committee by its members ({ drawn: { game: [...], settlement: [...] } }), an undrawn one drawn: false and why
  if (said.length && !said.some((c) => !!c.drawn)) return 'not drawn';
  // SEATED (§5A.7): where any seat speaks of seating, one names both roles seated (fetchLobby's `seating`, else the seats' own words)
  const seating = r.seating !== undefined ? r.seating : (() => {
    const s = said.filter((x) => x && x.seated);
    return !s.length ? null : s.some((x) => x.seated.game && x.seated.settlement) ? { state: 'named' } : { state: 'pending' };
  })();
  if (seating && seating.state !== 'named') return 'not seated';
  return null;
}

/**
 * A ROUND SEATED SINCE ITS LIST WAS SIGNED (kanban #7557). A seat takes no entry before the round's two seating certificates stand (server.js POST /entry, "not seated
 * yet"), and those are made from 120 s before the start on (seating.js SEATING_LEAD_MS). Its list says who is seated only from its next window on, up to 45 s later
 * (lobby-reads.js), so a tap waited for a round the seats took already. `rowMayBeSeated`: held back for its seating alone, and its seating is closed. `roundSeatedNow`:
 * asks the seats that count for it (GET /seating, both roles); true once as many as the round needs hold both certificates: one alone would let an entry in that the
 * others refuse. The join checks the certificates themselves, as ever, before anything is locked. `rowAsSeated`: the row as the next list will have it.
 */
export function rowMayBeSeated(row, nowMs = Date.now()) {
  return !!row && !row.free && !!row.contract && row.phase === 'open' && row.signerNodesAgree >= row.needed && !!row.seating && row.seating.state === 'pending'
    && Number(row.entryCloseMs) > Number(nowMs) && Number(seatingCloseMs(row.contract)) <= Number(nowMs);
}
export const SEATED_ASK_MS = 3000;
export async function roundSeatedNow(row, { fetcher = fetch, ms = SEATED_ASK_MS } = {}) {
  const anchor = tableAnchorOf(row.contract), seat = anchor ? toHex(anchor.anchorId) : row.id;
  const at = new Map((row.said || []).filter((c) => c && c.counts).map((c) => [c.key, String(c.node).replace(/\/+$/, '')]));
  const holds = async (base, role) => {
    try {
      const r = await fetcher(`${base}/seating?round=${seat}&role=${role}${anchor ? `&at=${row.id}` : ''}`, { cache: 'no-store', signal: AbortSignal.timeout(ms) });
      return !!r && r.ok && !!(await r.json()).cert;
    } catch { return false; }
  };
  let yes = 0, left = at.size;
  if (!(row.needed > 0) || left < row.needed) return false;
  return new Promise((done) => {   // the needed ones are enough: a slow seat holds nobody up
    for (const base of at.values()) Promise.all([holds(base, 'game'), holds(base, 'settlement')]).then((x) => {
      left -= 1; if (x.every(Boolean)) yes += 1;
      if (yes >= row.needed) done(true); else if (yes + left < row.needed) done(false);
    });
  });
}
export const rowAsSeated = (row) => ({ ...row, seating: { ...row.seating, state: 'named' }, joinable: row.phase === 'open' && row.signerNodesAgree >= row.needed });

/**
 * WHAT A MARKET OR GAME SAYS WHEN ITS SOONEST WINDOW HAS NO PLAYABLE ROUND (kanban #761): `unoffered` the listed rounds of the game that are
 * not offered (each { id, entryCloseMs, startTimeMs, why }), `offered` the ones that are. Null when the soonest open window is playable, or
 * when no unplayable one is listed (the page's "next round" line says that). The text says why, and names the next playable window if any.
 */
export function unplayableWindowLine({ unoffered = [], offered = [], nowMs = Date.now(), periodMs = 0 } = {}) {
  const open = (xs) => xs.filter((r) => r && Number(r.entryCloseMs) > nowMs).sort((a, b) => Number(a.entryCloseMs) - Number(b.entryCloseMs));
  const bad = open(unoffered), good = open(offered);
  if (!bad.length) return null;
  const first = bad[0];
  if (good.length && Number(good[0].entryCloseMs) <= Number(first.entryCloseMs)) return null;
  const hm = (ms) => new Date(Number(ms)).toISOString().slice(11, 16);
  const span = (r) => { const end = Number(r.entryCloseMs), start = periodMs ? end - periodMs : Number(r.startTimeMs) || 0;
    return start && start < end ? `${hm(start)}-${hm(end)} UTC` : `closing ${hm(end)} UTC`; };
  const why = first.why === 'not seated' ? 'its committee is not seated' : first.why === 'not drawn' ? 'its committee is not drawn'
    : first.why === 'not played' ? 'its window is played on another grid' : first.why === 'no reserve key' ? 'its federation has no reserve key yet' : first.why === 'federation not active' ? 'its federation is not active right now' : 'it is not listed';
  const next = good[0];
  return { text: `No playable round for the ${span(first)} window - ${why}. ` + (next ? `Next playable window: ${span(next)}.` : 'No later window is playable yet.'),
    why: first.why, round: first.id || null, next: next ? next.id || null : null, nextCloseMs: next ? Number(next.entryCloseMs) : null };
}
