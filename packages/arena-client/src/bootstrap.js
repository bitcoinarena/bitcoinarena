// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// BOOTSTRAP HINTS INSTEAD OF daily.json (kanban #3968, #3924 step 3; spec §25A.3). A hint is an address that may be a node; it is trusted
// for nothing - the census the page checks against headers from two chain sources decides what a node is, as before. The page takes
// hints in this order until it has reached nodes of at least three different operators:
//   1. the nodes it kept from its last visit (local storage, arena.nodes.*);
//   2. GET /bootstrap of any node it reached - that node's census endpoints, at most 64 (a 1.9 seat has no /bootstrap: its GET /roles,
//      the same census rows, is read instead);
//   3. the hints compiled into the bundle at build time (bootstrap-hints-compiled.js, tools/bootstrap-hints.mjs);
//   4. a bond-marker scan through the chain sources (`scan`, given by the page; none until the source lists of §25A.6, kanban #3971).
// Nothing else rides the bootstrap: federations, gateways and seats come from their own signed records (§25A.3).
import { nodeEndpointRefusal, endpointRoot, censusEndpoints } from './node-discovery.js';
import { lobbyQuery } from './lobby.js';
import { readJsonUpTo } from './item-buy.js';
import { checkAddressAnnouncement, newerAnnouncement, endpointOf } from '../../arena-protocol/src/address-announcement.js';
import { toHex } from '../../arena-protocol/src/hash.js';

/** Nodes of this many different operators reached, and the page stops asking for hints (§25A.3). */
export const BOOTSTRAP_OPERATORS_NEEDED = 3;
/** At most this many hints are taken from one node's answer (§25A.3: "at most 64"). */
export const BOOTSTRAP_ANSWER_MAX = 64;
/** How long one node is given to answer GET /bootstrap (or /roles). */
export const BOOTSTRAP_ASK_MS = 8000;
/** One answer is read up to this many bytes (64 rows of a census are far less). */
export const BOOTSTRAP_ANSWER_BYTES_MAX = 256 * 1024;
/** How many nodes are asked at once. */
export const BOOTSTRAP_ASK_AT_ONCE = 8;
/** At most this many nodes are asked in all, over every stage (a hint list cannot make the page ask without end). */
export const BOOTSTRAP_ASKED_MAX = 48;

const hex64 = (s) => (typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s) ? s.toLowerCase() : null);
const opText = (s) => (typeof s === 'string' && s.length > 0 && s.length <= 128 ? s : null);
const rootOf = (u) => String(u).replace(/\/+$/, '');

/** One hint - a string or { endpoint | announced, node, operator } - as { endpoint (the https root), node, operator }, or null. */
export function hintOf(x, { localOk = false } = {}) {
  const raw = typeof x === 'string' ? x : x && typeof x === 'object' ? x.endpoint : null;
  if (typeof raw !== 'string' || nodeEndpointRefusal(raw, { localOk })) return null;
  const endpoint = endpointRoot(raw);
  if (!endpoint) return null;
  return { endpoint, node: x && typeof x === 'object' ? hex64(x.node) : null, operator: x && typeof x === 'object' ? opText(x.operator) : null };
}

/**
 * THE HINTS IN ONE NODE'S ANSWER: GET /bootstrap's { node, operator, nodes: [{ node, endpoint, operator }] } or a 1.9 seat's GET /roles
 * { node, nodes: [{ node, endpoint, announced }] } - a row's `announced` (where the seat says the node answers now) first, then its
 * advertised endpoint. At most BOOTSTRAP_ANSWER_MAX rows are read; a row the page must not ask (kanban #3107) is left out.
 */
export function hintsOfAnswer(body, opts = {}) {
  const rows = body && typeof body === 'object' && Array.isArray(body.nodes) ? body.nodes.slice(0, BOOTSTRAP_ANSWER_MAX) : [];
  const out = [];
  for (const r of rows) {
    const node = r && typeof r === 'object' ? r.node : null, operator = r && typeof r === 'object' ? r.operator : null;
    for (const at of [r && r.announced, typeof r === 'string' ? r : r && r.endpoint]) {
      const h = hintOf({ endpoint: at, node, operator }, opts);
      if (h && !out.some((o) => o.endpoint === h.endpoint)) out.push(h);
    }
  }
  return out;
}

/** Who a reached node counts as for the three-operator rule: its operator when one is named, else its node key, else its host. */
export function operatorKeyOf(h) {
  if (h && h.operator) return 'operator:' + h.operator;
  if (h && h.node) return 'node:' + h.node;
  try { return 'host:' + new URL(h.endpoint).host; } catch { return 'host:?'; }
}

async function askOne(h, { fetcher, askMs }) {
  for (const path of ['/bootstrap', '/roles']) {
    let r;
    try {
      r = await fetcher(h.endpoint + path, { cache: 'no-store', ...(typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(askMs) } : {}) });
    } catch { return null; }                                    // not reached: the next path would not be either
    if (!r || !r.ok) { if (r && r.status === 404) continue; return null; }   // a 1.9 seat: no /bootstrap, its /roles instead
    try { return await readJsonUpTo(r, BOOTSTRAP_ANSWER_BYTES_MAX); } catch { return null; }
  }
  return null;
}

/**
 * THE NODES TO START FROM (§25A.3). `kept`: what this browser kept (strings or hints), `compiled`: the bundle's hints, `scan()`: the
 * bond-marker scan, answering hints. Answers { nodes, reached: [{ endpoint, node, operator, from }], operators, enough, asked }:
 * `nodes` the roots to name as the lobby's - those that answered first, in the order they were asked, then the rest learned.
 * `compiledAlways` (kanban #4735, the login page): the compiled hints are asked even when the kept ones already named enough operators - a
 * ?node= link's hosts can each name a self-declared operator of their own, and that count must not keep the bundle's own hints unasked.
 */
export async function gatherHints({ kept = [], compiled = [], scan = null, fetcher = fetch, localOk = false, need = BOOTSTRAP_OPERATORS_NEEDED,
  askMs = BOOTSTRAP_ASK_MS, budgetMs = 0, compiledAlways = false } = {}) {
  const known = new Map();                                     // endpoint -> hint, in the order learned
  const reached = new Map();                                   // endpoint -> { ...hint, from }
  const asked = new Set();
  const learn = (list, from) => {
    const fresh = [];
    for (const x of list || []) {
      const h = hintOf(x, { localOk });
      if (!h) continue;
      const had = known.get(h.endpoint);
      if (had) { had.node = had.node || h.node; had.operator = had.operator || h.operator; continue; }
      known.set(h.endpoint, { ...h, from }); fresh.push(h.endpoint);
    }
    return fresh;
  };
  const operators = () => new Set([...reached.values()].map(operatorKeyOf)).size;
  const enough = () => operators() >= need;
  let learned = [];
  const askAll = async (endpoints, { always = false } = {}) => {
    const todo = endpoints.filter((e) => !asked.has(e));
    let i = 0;
    const worker = async () => {
      while (i < todo.length && (always || !enough()) && asked.size < BOOTSTRAP_ASKED_MAX) {
        const e = todo[i++];
        if (asked.has(e)) continue;
        asked.add(e);
        const h = known.get(e);
        const body = await askOne(h, { fetcher, askMs });
        if (!body || typeof body !== 'object') continue;
        // WHO ANSWERED, AS IT SAYS: its own key and operator (trusted for nothing - the count only decides when to stop asking)
        reached.set(e, { endpoint: e, node: hex64(body.node) || h.node, operator: opText(body.operator) || h.operator, from: h.from });
        learned.push(...learn(hintsOfAnswer(body, { localOk }), 'bootstrap'));
      }
    };
    await Promise.all(Array.from({ length: Math.min(BOOTSTRAP_ASK_AT_ONCE, todo.length) }, worker));
  };
  const hop = async () => { const l = learned; learned = []; await askAll(l); };
  // with a budget, the kept nodes get until a second after the first answer (a dead one is not waited for its whole askMs)
  const keptDone = askAll(learn(kept, 'kept'));
  if (budgetMs > 0) {
    await Promise.race([keptDone, (async () => { while (!reached.size) await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 1000)); })(),
      new Promise((r) => setTimeout(r, askMs))]);
  } else await keptDone;
  // `budgetMs` (kanban #4531, the login page): once a kept node answered, the further hops (compiled hints, the scan - often dead addresses,
  // each waited for askMs) get that long in all; what answered by then is used. 0: no limit, as before
  const rest = (async () => {
    if (compiledAlways) await askAll(learn(compiled, 'compiled'), { always: true });   // kanban #4735: before any hop the kept ones named
    if (!enough()) await hop();
    if (!enough()) { await askAll(learn(compiled, 'compiled')); if (!enough()) await hop(); }
    if (!enough() && typeof scan === 'function') {
      let found = [];
      try { found = await scan(); } catch { found = []; }
      await askAll(learn(found, 'scan'));
      if (!enough()) await hop();
    }
  })();
  if (budgetMs > 0 && reached.size) await Promise.race([rest, new Promise((r) => setTimeout(r, budgetMs))]); else await rest;
  const first = [...reached.keys()];
  const nodes = [...first, ...[...known.keys()].filter((e) => !reached.has(e))];
  return { nodes, reached: [...reached.values()], operators: operators(), enough: enough(), asked: asked.size };
}

/**
 * THE LOBBY LINK THE HINTS NAME, as a link would name it: its nodes, the bond asked of the first that answered (a join asks every
 * committee seat's own /bond first, committeeBonds), no advertisement (the bond's witness carries it). Held to lobbyQuery's rules: two
 * chain sources at least, or null - the root is then the offline daily it was.
 */
export function hintLobbySearch(nodes) {
  const list = [...new Set((nodes || []).map((n) => rootOf(n)).filter(Boolean))];
  if (list.length < 2) return null;
  const q = new URLSearchParams({ node: list.join(','), bond: list[0] + '/bond' });
  const search = '?' + q.toString();
  try { return lobbyQuery(search) ? search : null; } catch { return null; }
}

/** How long the seats are asked for more addresses before a stake is refused for too few of them (kanban #7591). */
export const SEATS_ASK_MS = 10000;
/** At most this many addresses of the seats' lists are taken for one seat of the round's committee. */
export const SEATS_LISTED_PER_KEY = 2;

/**
 * TOO FEW ADDRESSES FOR A STAKE (kanban #7591, 2026-12-25: a returning device's lobby named 4 addresses and the stake needs 5 of the round's 7 seats - refused
 * twice, no seat had refused). Only where `nodes` are fewer than `needed`, so that no stake could pass, or once a stake was `refused` for too few seats (the
 * addresses may be enough in number and name too few of the round's seats): the census the page checked names the addresses of
 * the round's `committee` (keys, bytes or hex), and each of `nodes` is asked for its list (GET /bootstrap, /roles), of which the committee's rows alone are
 * taken. Answers { nodes, added, asked }: the given nodes with the committee's other addresses after them, within `waitMs`. It stakes and refuses nothing.
 */
export async function moreSeatsForStake({ nodes, needed, committee = [], census = null, announced = null, via = (u) => u, fetcher = fetch, localOk = false,
  waitMs = SEATS_ASK_MS, refused = false, onAsking = null, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (t) => clearTimeout(t) }) {
  const given = [...new Set((nodes || []).map(rootOf))];
  if (!refused && given.length >= needed) return { nodes, added: [], asked: false };
  if (onAsking) onAsking();
  const keys = new Set((committee || []).map((k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k))));
  const have = new Set(given), added = [], listed = new Map();
  const add = (u) => { const r = rootOf(via(u)); if (have.has(r)) return false; have.add(r); added.push(r); return true; };
  const seats = (census || []).filter((e) => e && e.pubkey && keys.has(toHex(e.pubkey)));
  for (const u of censusEndpoints(seats, { localOk, announced })) add(u);
  const asks = given.map(async (endpoint) => {
    const body = await askOne({ endpoint }, { fetcher, askMs: waitMs });
    for (const h of hintsOfAnswer(body, { localOk })) {
      const k = h.node, had = listed.get(k) || 0;
      if (k && keys.has(k) && had < SEATS_LISTED_PER_KEY && add(h.endpoint)) listed.set(k, had + 1);
    }
  });
  let timer = null;
  await Promise.race([Promise.allSettled(asks), new Promise((ok) => { timer = setTimer(ok, waitMs); })]);
  clearTimer(timer);
  return { nodes: [...nodes, ...added.slice()], added: added.slice(), asked: true };
}

/**
 * THE ADDRESS ANNOUNCEMENTS THE PAGE READS (§25A.3: "they were node-side only"): every announcement in `lists` (each a node's
 * GET /address-announcements answer, or its `announcements` array) checked - its shape, its date, its node's signature - and the newest of
 * each node kept. Answers a Map node hex -> announcement, for censusEndpoints / endpointOf.
 */
export function checkedAnnouncements(lists, { verify, nowMs = Date.now() } = {}) {
  const out = new Map();
  if (typeof verify !== 'function') return out;
  for (const l of lists || []) {
    const items = Array.isArray(l) ? l : l && Array.isArray(l.announcements) ? l.announcements : [];
    for (const a of items.slice(0, 4096)) {
      if (!checkAddressAnnouncement(a, { verify, nowMs }).ok) continue;
      out.set(a.node, newerAnnouncement(out.get(a.node), a));
    }
  }
  return out;
}

/** The announcements up to `ask` of `nodes` hold, checked (checkedAnnouncements). A node that does not answer is passed over. */
export async function fetchAnnouncements({ nodes = [], verify, fetcher = fetch, ask = 3, askMs = BOOTSTRAP_ASK_MS, nowMs } = {}) {
  const got = await Promise.all((nodes || []).slice(0, ask).map(async (n) => {
    try {
      const r = await fetcher(rootOf(n) + '/address-announcements', { cache: 'no-store', ...(typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(askMs) } : {}) });
      return r && r.ok ? await readJsonUpTo(r, 4 * 1024 * 1024) : null;
    } catch { return null; }
  }));
  return checkedAnnouncements(got.filter(Boolean), { verify, ...(nowMs !== undefined ? { nowMs } : {}) });
}

/** Where each of `keys` (a committee's node keys) answers, by a checked census and the announcements: roots, in the keys' order. */
export function seatEndpointsOf(entries, keys, { announced = null, localOk = false } = {}) {
  const out = [];
  for (const k of keys || []) {
    const kh = typeof k === 'string' ? k.toLowerCase() : toHex(k);
    const e = (entries || []).find((x) => x && x.pubkey && toHex(x.pubkey) === kh && x.nodeSigned !== false) || (entries || []).find((x) => x && x.pubkey && toHex(x.pubkey) === kh);
    const at = e ? endpointOf(e, announced) : null;
    if (!at || nodeEndpointRefusal(at, { localOk })) continue;
    const root = endpointRoot(at);
    if (root && !out.includes(root)) out.push(root);
  }
  return out;
}
