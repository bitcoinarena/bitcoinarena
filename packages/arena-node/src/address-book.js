// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ADDRESSES THIS SEAT KNOWS, OFF CHAIN (arena-protocol address-announcement.js, kanban #562): every node's newest valid address
// announcement, kept in the node's store so a restart keeps them. POST /address-announcement hands one in, GET
// /address-announcements lists them; the seat's P2P tunnel and the founding's code exchange find a node at endpointOf(entry, map()).
// This seat's own: signed whenever the address it names itself (ARENA_WSS_<port>) is not the one it last announced, and pushed to
// every census node's seat once in a while (announceOwn), so a node whose census endpoint went stale is found again at once.
import { checkAddressAnnouncement, newerAnnouncement, signAddressAnnouncement, endpointOf } from '../../arena-protocol/src/address-announcement.js';
import { internalAddress } from './public-fetch.js';
import { isIP } from 'node:net';
// kanban #3124: the page's and public-fetch's rule, one copy
import { localHostName } from '../../arena-client/src/node-discovery.js';
// kanban #3133: a peer's name is checked again where it resolves, when the connection is made
import './dial-guard.js';

/**
 * WHERE A SEAT MAY DIAL A PEER (kanban #2856, #1489 r26-gossip-1): a census node signed an announcement for its own key naming the honest seat's
 * own loopback service ('http://127.0.0.1:18777/lnurlp/tips/cb?amount=1000&x=') and every seat sent `${endpoint}/<door>` there - a host, port and
 * path the attacker picked, the door swallowed by the query. A peer endpoint is an origin with at most one path segment, no query, fragment or
 * user info; a loopback, private, link-local, CGNAT or ULA IP literal or a localhost name is refused unless this node runs local seats (`localOk`:
 * a regtest chain, ARENA_LOCAL_SEATS=1 - a devnet's seats sit on 127.0.0.1). Live seats announce public names (tunnels, *.ts.net) and are routed
 * to their private addresses by ARENA_ROUTE_MAP after the check. Answers why not, or null.
 */
export function peerEndpointRefusal(endpoint, { localOk = false } = {}) {
  let u; try { u = new URL(String(endpoint)); } catch { return 'not a URL'; }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol)) return 'not an http(s) or ws(s) endpoint';
  if (u.username || u.password) return 'an endpoint carries no user info';
  if (u.search || u.hash || String(endpoint).includes('?') || String(endpoint).includes('#')) return 'an endpoint carries no query or fragment';
  if (u.pathname.replace(/(?<!\/)\/+$/, '').split('/').filter(Boolean).length > 1) return 'an endpoint is an origin with at most one path segment';
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  // kanban #3124, #3125: also every name the page and public-fetch call local (a single label, *.local/.lan/.internal ..., *.nip.io,
  // localtest.me ..., a name carrying an internal IPv4 address) - 'http://127.0.0.1.nip.io:18777/lnurlp' reached the seat's own loopback
  const local = (isIP(host) ? internalAddress(host) : /^\d+$|^0x/i.test(host)) || host === 'localhost' || host.endsWith('.localhost') || localHostName(host);
  if (local && !localOk) return 'an endpoint on a loopback or private address';
  return null;
}

/**
 * WHERE A SEAT MAY OPEN A GUARDIAN'S API (kanban #3134, wf1489 refute of #3082): a bond commits a second endpoint, `guardianEndpoint` (advert.js
 * asks only ws(s)://\S+), and the reserve read (federation-reserve.js) and the halt watch (halts.js) opened it raw - a guardian committing
 * 'ws://127.0.0.1:18777/lnurlp/tips/cb?amount=1000&x=' made every seat that signed or gathered its federation's record send that GET (the
 * WebSocket upgrade) to its own loopback service. A guardian endpoint is a ws(s) URL with no query, fragment or user info, on a host the
 * peer rule takes (no loopback / private literal or local-only name unless `localOk`); unlike a seat endpoint it may carry a path (guardians
 * sit behind one host at /guardian-N, /fed2-N/guardian-next). Answers why not, or null.
 */
export function guardianEndpointRefusal(endpoint, { localOk = false } = {}) {
  let u; try { u = new URL(String(endpoint)); } catch { return 'not a URL'; }
  if (!['ws:', 'wss:'].includes(u.protocol)) return 'not a ws(s) endpoint';
  if (u.username || u.password) return 'an endpoint carries no user info';
  if (u.search || u.hash || String(endpoint).includes('?') || String(endpoint).includes('#')) return 'an endpoint carries no query or fragment';
  return peerEndpointRefusal(`${u.protocol}//${u.host}`, { localOk });
}

// BOUNDED, AND ONLY CENSUS NODES (kanban #1533, wf1489 round 2: one peer's GET /address-announcements listing 2000 self-signed keys
// with 4 KB endpoints added 2000 rows, 8.5 MB, to every seat that pulled it, and each served them all again). An endpoint longer than
// ADDRESS_ENDPOINT_MAX is refused; the book holds at most ADDRESS_BOOK_MAX nodes (a node already held still updates); `isCensusNode`
// (hex key -> true / false / null for "no census read yet") refuses a key the seat's census does not name, with status 409.
export const ADDRESS_ENDPOINT_MAX = 256;
export const ADDRESS_BOOK_MAX = 4096;
// NOT IN THE CENSUS YET, FOUND BY KEY ONLY (kanban #2066, wf1489 refute of #1533): a node just installed on a remote server has no bond,
// so no census names it, and since #1533 every seat refused its announcement - the owner page on the Arena site (pages/owner.html
// siteBase, the installer's OWNER_SITE#node=<key> link) finds a node only through the seats, so it never found it, and the first bond
// (#728) could not be set up from that link. Such an announcement (checked, bounded endpoint) is still answered 409, but held in a small
// bucket: at most ADDRESS_PENDING_MAX nodes, the least recently announced one goes first, in memory only. It is never served in the
// plain GET /address-announcements, so never pulled by other seats, never used by endpointOf, never counted - only answered for a lookup
// by that key (list({ node }), GET /address-announcements?node=<key>). Once the census names the node it moves into the book.
export const ADDRESS_PENDING_MAX = 256;
// A FLOOD DOES NOT PUSH A NEW NODE OUT (kanban #3059, audit census r4-2): the bucket dropped the least recently announced node for any
// new key, so a stranger posting ADDRESS_PENDING_MAX announcements under fresh keys (one signature each, no bond, no auth) pushed a new
// node out of every seat and the owner page could not find it. Now a held node re-announced within ADDRESS_PENDING_KEEP_MS (two of
// the node's 10 min re-announce intervals and some) is never pushed out: a new key takes the place of the least recently announced
// one only when that one is older, else it is refused 503 (try again) and nothing held goes.
export const ADDRESS_PENDING_KEEP_MS = 25 * 60 * 1000;
// A FLOOD FROM ONE PLACE TAKES ONLY ITS SHARE (kanban #4828, audit wf20 f0-outsider-installer 1): #3059's rule alone let a stranger keep
// the bucket full for good - ADDRESS_PENDING_MAX self-made keys re-announced every 20 min were all "held", and every seat refused a new
// node 503 for ever. Now take() is told the caller's place (`source`: server.js passes requestBudgetKey(req), the caller behind our proxy,
// IPv6 by /64; an IPv4 caller is counted by its /24 here). A key's place is the one it was first taken from. With the bucket full, a new
// key from a place holding k keys takes the place of the least recently announced key of the place holding the most, when that one holds
// more than k + 1: one place (or a few) can no longer hold the bucket against a key from elsewhere - a stranger would need
// ADDRESS_PENDING_MAX places. Only when every place holds a fair share does #3059's rule (503 while all are held) decide. Without a
// `source` (in-process callers) nothing changes.
export function pendingSourceOf(source) {
  if (source == null || source === '') return null;
  const s = String(source).slice(0, 64);
  const v4 = /^(?:::ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(s);
  return v4 ? `${v4[1]}.0/24` : s;
}

export function createAddressBook({ db, verify, nowMs = () => Date.now(), isCensusNode = () => null, censusKeys = null, ownKey = null, localOk = false }) {
  const localNow = () => (typeof localOk === 'function' ? !!localOk() : !!localOk);   // kanban #2856
  db.exec('CREATE TABLE IF NOT EXISTS address_announcements (node TEXT PRIMARY KEY, body TEXT NOT NULL)');
  // THE BOUNDS HOLD FOR WHAT IS HELD, NOT ONLY AT THE DOOR (kanban #1712, #1778, wf1489 refute of #1533): an announcement taken while
  // no census was read yet (isCensusNode -> null, the first minute after a start) stayed in the book and was served, counted and used
  // as a seat URL for good once the census named other keys; and rows stored before #1533 (4 KB endpoints, any key, more than
  // ADDRESS_BOOK_MAX) were read back at a start with the signature check only. Now: a held node the census does not name is dropped
  // from the book (never served at GET /address-announcements, never an endpoint, not counted) as soon as the census is read; this
  // node's own is kept. The load applies take()'s bounds. Stored rows are never deleted (a pruned one is marked, kanban #1906) - an
  // honest node's newer announcement overwrites its row.
  let me = ownKey ? String(ownKey).toLowerCase() : null;
  const kept = (a) => a.node === me || isCensusNode(a.node) !== false;
  // A PRUNED ROW TAKES NO PLACE AT THE NEXT START (kanban #1906, #1949, wf1489 refute of #1533): rows pruned from the book stayed
  // in the store unmarked, so the load - before any census is read - filled ADDRESS_BOOK_MAX with a stranger's rows from the first
  // minute and an honest census node's newer row stored after them was never read back. A pruned row is now marked (`pruned`, never
  // deleted) and skipped at load; and when the load stops at the cap, the rows it did not read are read again once the census is
  // known (refill), census nodes first in line. take() clears the mark of the row it writes.
  try { db.exec('ALTER TABLE address_announcements ADD COLUMN pruned INTEGER NOT NULL DEFAULT 0'); } catch { /* there already */ }
  const censusKnown = () => isCensusNode('') !== null;
  const readRow = (body) => {
    try {
      const a = JSON.parse(body);
      if (!checkAddressAnnouncement(a, { verify, nowMs: nowMs() }).ok) return null;
      if (String(a.endpoint).length > ADDRESS_ENDPOINT_MAX) return null;
      if (peerEndpointRefusal(a.endpoint, { localOk: localNow() })) return null;   // kanban #2856: a row stored before the check is not dialed
      return { node: a.node, endpoint: a.endpoint, atMs: a.atMs, sig: a.sig };
    } catch { return null; }
  };
  const markPruned = (nodes) => {
    if (!nodes.length) return;
    for (const n of nodes) prunedKeys.add(n);
    try { db.prepare('UPDATE address_announcements SET pruned = 1 WHERE node IN (SELECT value FROM json_each(?))').run(JSON.stringify(nodes)); } catch { /* the next prune */ }
  };
  let map = new Map();
  let needRefill = false;
  const pending = new Map();   // kanban #2066: node -> announcement, oldest first; kanban #3059: pendingSeen node -> when last taken
  const pendingSeen = new Map();
  const pendingFrom = new Map();   // kanban #4828: node -> the place (pendingSourceOf) it was first taken from
  const forgetPending = (k) => { pending.delete(k); pendingSeen.delete(k); pendingFrom.delete(k); };
  // PRUNING IS NOT FOR GOOD (kanban #2085, wf1489 refute of #1533): one census read without an honest node (a bond renewal gap, or
  // censusForAddresses' fallback to fedRecords.censusNewestAt) pruned its row, and nothing read it back when the census named it again,
  // nor at the next start: the seat dialed its dead census endpoint until it announced again. The keys of pruned rows are kept here
  // (keys only); whenever the census is known, a pruned row of a node it names is read back (checked as at load) and its mark cleared.
  // `censusKeys` (optional, -> iterable of hex keys or null) lets that pass walk the census instead of every pruned key.
  const prunedKeys = new Set();
  try { for (const r of db.prepare('SELECT node FROM address_announcements WHERE pruned = 1').all()) prunedKeys.add(r.node); } catch { /* none */ }
  for (const r of db.prepare('SELECT body FROM address_announcements WHERE pruned = 0').all()) {
    if (map.size >= ADDRESS_BOOK_MAX) { needRefill = true; break; }
    const a = readRow(r.body);
    if (a && kept(a)) map.set(a.node, a);
  }
  /** With the census known: the rows of census nodes the book does not hold are read in (up to the cap), the rest marked pruned. */
  function refill() {
    const mark = [];
    for (const r of db.prepare('SELECT node, pruned FROM address_announcements').all()) {
      if (map.has(r.node)) continue;
      const named = r.node === me || isCensusNode(r.node) === true;
      if (!named) { if (!r.pruned) mark.push(r.node); continue; }
      if (map.size >= ADDRESS_BOOK_MAX) continue;
      const row = db.prepare('SELECT body FROM address_announcements WHERE node = ?').get(r.node);
      const a = row ? readRow(row.body) : null;
      if (a && a.node === r.node) map.set(a.node, a);
    }
    markPruned(mark);
  }
  /** Held and written: take()'s write (the row's pruned mark cleared). */
  function store(clean) {
    map.set(clean.node, clean);
    forgetPending(clean.node); prunedKeys.delete(clean.node);
    db.prepare('INSERT INTO address_announcements (node, body, pruned) VALUES (?, ?, 0) ON CONFLICT(node) DO UPDATE SET body = excluded.body, pruned = 0').run(clean.node, JSON.stringify(clean));
  }
  /** kanban #2085, #2066: census nodes back in the book - their pruned rows read again, and their pending announcements taken. */
  function restore() {
    if (prunedKeys.size) {
      let keys = null;
      try { const c = censusKeys && censusKeys(); if (c) keys = [...c].map((k) => String(k).toLowerCase()).filter((k) => prunedKeys.has(k)); } catch { keys = null; }
      if (!keys) keys = [...prunedKeys].filter((k) => isCensusNode(k) === true);
      const back = [];
      for (const k of keys) {
        if (map.has(k)) { prunedKeys.delete(k); continue; }
        if (map.size >= ADDRESS_BOOK_MAX) break;
        const row = db.prepare('SELECT body FROM address_announcements WHERE node = ?').get(k);
        const a = row ? readRow(row.body) : null;
        prunedKeys.delete(k);   // a row that does not check stays marked in the store, and is not read again
        if (a && a.node === k) { map.set(k, a); back.push(k); }
      }
      if (back.length) db.prepare('UPDATE address_announcements SET pruned = 0 WHERE node IN (SELECT value FROM json_each(?))').run(JSON.stringify(back));
    }
    for (const [k, a] of [...pending]) {
      if (isCensusNode(k) !== true) continue;
      forgetPending(k);
      if (!map.has(k) && map.size >= ADDRESS_BOOK_MAX) continue;
      const have = map.get(k);
      if (newerAnnouncement(have, a) !== have) store(a);
    }
  }
  /** Drops every held node the census (now read) does not name, this node's own apart. Answers how many went. */
  function prune() {
    const gone = [];
    for (const a of map.values()) if (!kept(a)) gone.push(a.node);
    if (gone.length) {
      if (map.size >= ADDRESS_BOOK_MAX) needRefill = true;   // a row the full book could not take may be a census node's (kanban #1949)
      map = new Map([...map].filter(([, a]) => kept(a)));
      markPruned(gone);   // kanban #1906: it takes no place at the next start
    }
    if (needRefill && censusKnown()) { needRefill = false; try { refill(); } catch { needRefill = true; } }
    if (censusKnown()) { try { restore(); } catch { /* the next prune */ } }
    return gone.length;
  }
  /** Take one in: checked, kept when it is the node's newest. Answers { ok, kept, why }. */
  function take(a, { self = false, source = null } = {}) {
    const c = checkAddressAnnouncement(a, { verify, nowMs: nowMs() });
    if (!c.ok) return { ok: false, why: c.why };
    if (String(a.endpoint).length > ADDRESS_ENDPOINT_MAX) return { ok: false, status: 400, why: `an endpoint of at most ${ADDRESS_ENDPOINT_MAX} characters` };
    { const no = peerEndpointRefusal(a.endpoint, { localOk: localNow() }); if (no) return { ok: false, status: 400, why: no }; }   // kanban #2856
    if (!self && a.node !== me && isCensusNode(a.node) === false) {
      // kanban #2066: held for a lookup by its key only (bounded, the least recently announced goes first)
      const clean = { node: a.node, endpoint: a.endpoint, atMs: a.atMs, sig: a.sig };
      const have = pending.get(clean.node);
      const from = have ? (pendingFrom.get(clean.node) ?? null) : pendingSourceOf(source);   // kanban #4828: the first place is kept
      if (!have && pending.size >= ADDRESS_PENDING_MAX) {
        // kanban #4828: the place holding the most gives up its least recently announced key when it holds more than this place + 1
        let victim = null;
        if (from !== null) {
          const counts = new Map();
          for (const s of pendingFrom.values()) counts.set(s, (counts.get(s) || 0) + 1);
          const mine = counts.get(from) || 0;
          let most = null, n = 0;
          for (const [s, c] of counts) if (c > n) { most = s; n = c; }
          if (most !== null && most !== from && n > mine + 1) for (const k of pending.keys()) if (pendingFrom.get(k) === most) { victim = k; break; }
        }
        if (victim === null) {
          const oldest = pending.keys().next().value;
          if (nowMs() - (pendingSeen.get(oldest) ?? -Infinity) < ADDRESS_PENDING_KEEP_MS) return { ok: false, status: 503, why: 'too many new nodes announced: try again in a few minutes' };
          victim = oldest;
        }
        forgetPending(victim);
      }
      forgetPending(clean.node);
      pending.set(clean.node, newerAnnouncement(have, clean) || clean);
      pendingSeen.set(clean.node, nowMs());
      if (from !== null) pendingFrom.set(clean.node, from);
      return { ok: false, status: 409, why: 'not a node of this seat\'s census' };
    }
    prune();   // junk held from before the census was read does not take a place (kanban #1712)
    if (!map.has(a.node) && map.size >= ADDRESS_BOOK_MAX) return { ok: false, status: 409, why: 'the address book is full' };
    const clean = { node: a.node, endpoint: a.endpoint, atMs: a.atMs, sig: a.sig };
    const have = map.get(clean.node);
    if (newerAnnouncement(have, clean) === have) return { ok: true, kept: false };
    store(clean);
    return { ok: true, kept: true };
  }
  /**
   * This node's own, for the address it names itself: the one kept when it names it, else a new one, signed now.
   * OLDER THAN THIS NODE'S ADVERTISEMENT, SIGNED AGAIN (kanban #5970): endpointOf takes an announcement only when it is at least as new as
   * the advertisement in force, so an advertisement update (a new protocol, a guardian endpoint on a private tunnel name) dated after the
   * kept announcement put every reader back on the census endpoint, and the kept one, its endpoint unchanged, was never signed again.
   * `advertMs` (ownAdvertMs of the census read for addresses; null when none is known - kept as before): a kept announcement dated before it
   * is signed anew at now, once - not when the advertisement is dated ahead of this clock (a new one would lose as well).
   */
  function own({ node, endpoint, sign, advertMs = null }) {
    me = String(node).toLowerCase();
    const have = map.get(me);
    const stale = have && Number.isFinite(advertMs) && have.atMs < advertMs && nowMs() >= advertMs;
    if (have && have.endpoint === endpoint && !stale) return have;
    const a = signAddressAnnouncement({ node, endpoint, atMs: nowMs() }, sign);
    take(a, { self: true });   // this node's own, kept before its bond is in the census (kanban #1533)
    return a;
  }
  const held = { get: (k) => { const a = map.get(k); return a && kept(a) ? a : undefined; } };
  /** Every node the book holds; with `node`, also that one key's announcement held outside the census (kanban #2066), if any. */
  function list({ node } = {}) {
    prune();
    const out = [...map.values()];
    const k = node == null ? null : String(node).toLowerCase();
    if (k && !map.has(k) && pending.has(k)) out.push(pending.get(k));
    return out;
  }
  // kanban #2856: the census advert's endpoint is held to the same rule - a node's bond may commit a loopback endpoint as well
  const okOrNull = (u) => (u && !peerEndpointRefusal(u, { localOk: localNow() }) ? u : null);
  return { take, own, prune, map: () => { prune(); return map; }, list, endpointOf: (entry) => okOrNull(endpointOf(entry, held)) };
}

/**
 * THE DATE OF THIS NODE'S ADVERTISEMENT IN FORCE (kanban #5970): of census `entries`, the newest advert timestamp (ms) among those under
 * `ownKey` whose body the node signed (census.js `nodeSigned`; an entry without the mark counts as signed - a stranger's own bond to the
 * key is read by endpointOf as shadowing nothing, so it is not chased). null when the census names no such entry.
 */
export function ownAdvertMs(entries, ownKey) {
  const own = String(ownKey || '').toLowerCase();
  let most = null;
  for (const e of entries || []) {
    if (!e || !e.pubkey || !e.advert || e.advert.timestamp === undefined || e.nodeSigned === false) continue;
    if ((typeof e.pubkey === 'string' ? e.pubkey : Buffer.from(e.pubkey).toString('hex')).toLowerCase() !== own) continue;
    const t = Number(e.advert.timestamp);
    if (Number.isFinite(t) && (most === null || t > most)) most = t;
  }
  return most;
}

/** Push this node's announcement to every census node's seat at the address it is found at; answers how many took it. */
export async function announceOwn({ announcement, entries, book, ownKey, post }) {
  const own = String(ownKey).toLowerCase();
  const roots = new Set();
  for (const e of entries || []) {
    const key = Buffer.from(e.pubkey).toString('hex');
    if (key === own) continue;
    const at = book.endpointOf(e);
    if (at) roots.add(String(at).replace(/^ws(s?):/i, 'http$1:').replace(/(?<!\/)\/+$/, ''));
  }
  let took = 0;
  await Promise.all([...roots].map(async (root) => { try { if (await post(`${root}/address-announcement`, announcement)) took++; } catch { /* the next round */ } }));
  return { roots: roots.size, took };
}

/**
 * AT START, UNTIL A SEAT HAS IT (kanban #3976, spec §25B.9 "a restarted quick tunnel is back in the rank within a minute", §25B.2 "the node
 * sends one at every change"): a node's address changes only with a restart - a quick tunnel's new name, a switched address, each is written
 * to arena.conf and the node restarted (arena-installer node-services.js, reach-follow.js) - so the start is where a new address is signed
 * (book.own signs anew whenever the address differs from the one held) and sent. The one push 5 s after start often reached nobody: the census
 * not read yet (no seats to push to), or seats that refused it (409 while their census does not name the key), and the next try came with
 * the 10-minute clock. Now the start tries at each of ANNOUNCE_START_AT_MS until one seat took it, then stops; the 10-minute clock runs
 * beside it as before. At most five pushes per start (no storm, #3912-#3915). `announce()` answers { took } or null.
 */
export const ANNOUNCE_START_AT_MS = Object.freeze([5000, 15000, 30000, 50000, 80000]);
export function announceAtStart({ announce, atMs = ANNOUNCE_START_AT_MS, setTimer = (f, ms) => { const t = setTimeout(f, ms); if (t.unref) t.unref(); return t; }, clearTimer = clearTimeout }) {
  let timer = null, stopped = false, i = 0, prev = 0;
  const step = async () => {
    timer = null;
    let r = null; try { r = await announce(); } catch { r = null; }
    if (stopped || (r && r.took > 0) || ++i >= atMs.length) return;
    timer = setTimer(step, Math.max(0, atMs[i] - prev)); prev = atMs[i];
  };
  timer = setTimer(step, atMs[0]); prev = atMs[0];
  return { stop: () => { stopped = true; if (timer) clearTimer(timer); timer = null; } };
}

/**
 * AND PULLED, NOT ONLY PUSHED (kanban #577, measured 2026-10-26: after the 1.9.8 update inst577-2 and -3 took new quick tunnels and
 * announced them to the seats they reached - 30 of 51 - and inst577-1, not among them, kept relaying its guardian's API to their old
 * addresses: "connection closed" for those peers, the federation's consensus stalled). Up to `count` census seats asked for their
 * GET /address-announcements; each entry taken as a pushed one is (checked, the node's newest kept). Answers { asked, answered, kept }.
 */
export async function pullAnnouncements({ entries, book, ownKey, get, count = 8, random = Math.random }) {
  const own = String(ownKey).toLowerCase();
  const roots = [];
  for (const e of entries || []) {
    const key = Buffer.from(e.pubkey).toString('hex');
    if (key === own) continue;
    const at = book.endpointOf(e);
    if (at) roots.push(String(at).replace(/^ws(s?):/i, 'http$1:').replace(/(?<!\/)\/+$/, ''));
  }
  // kanban #1533: only announcements of nodes this census names are taken, at most as many per answer as the census has nodes
  const census = new Set((entries || []).map((e) => Buffer.from(e.pubkey).toString('hex')));
  const picked = [...new Set(roots)].map((r) => [random(), r]).sort((a, b) => a[0] - b[0]).slice(0, count).map(([, r]) => r);
  let answered = 0, kept = 0;
  await Promise.all(picked.map(async (root) => {
    try {
      const body = await get(`${root}/address-announcements`);
      const list = body && Array.isArray(body.announcements) ? body.announcements : [];
      answered++;
      for (const a of list.filter((x) => x && census.has(String(x.node))).slice(0, census.size)) { try { if (book.take(a).kept) kept++; } catch { /* the next one */ } }
    } catch { /* the next round */ }
  }));
  return { asked: picked.length, answered, kept };
}
