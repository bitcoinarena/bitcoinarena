// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHERE THE CHAIN COMES FROM, AND WHY MORE THAN ONE OF THEM.
//
// Section 25.1: "block headers from several independent sources, most work
// wins... A list provider can then OMIT but not FORGE, and omission is
// answered by asking a second one. This is the difference between using a
// provider and trusting one."
//
// FORGING IS ALREADY IMPOSSIBLE - a header that does not follow the one before
// it is not part of a chain, and the work is arithmetic over bytes nobody can
// choose. OMISSION IS NOT. A provider that simply leaves out the block a bond
// is in looks exactly like a provider that has never heard of it, and a client
// with one source cannot tell those apart. That is the whole reason this file
// takes a list.
//
// SO ONE SOURCE IS REFUSED, always, however good it looks. Not because it is
// probably lying but because nothing it says can be weighed. Running our own
// instances does not change that: for a stranger an API operated by whoever
// wrote the client is worth what that party's word is worth, and redundancy is
// not an argument about trust.
//
// AND A DISAGREEMENT IS REFUSED RATHER THAN RESOLVED. Bitcoin's own rule is
// most work wins, and that is right for a node with the whole chain; here the
// question is different. Two providers whose chains fork are two providers of
// whom at least one is lying or broken, and picking the heavier one would be
// guessing which - so the answer is that there is no answer yet, by name. A
// SHORTER chain is not a disagreement: it is omission, it is the case this
// design expects, and the longer one simply carries it.
import { chainWork, blockHashOf, targetOf, workOf, previousHashOf, TESTNET4_ANCHOR, BITCOIN_MAINNET_GENESIS, REGTEST_GENESIS } from '../../arena-protocol/src/chain.js';
import { HEADER_BYTES } from '../../arena-protocol/src/chain.js';
import { sha256, toHex } from '../../arena-protocol/src/hash.js';
import { bytesUpTo, readWithOneRetry } from './reread.js';
import { CHAIN_BASES } from './chain-base-compiled.js';
import { BOOTSTRAP_HINTS } from './bootstrap-hints-compiled.js';

/**
 * One provider's answer, over HTTP, as 80-byte records back to back.
 *
 * THE CALLER GIVES THE WHOLE URL. No host and no path is written here: this
 * protocol has no chain API of its own, and inventing one - even as a default
 * - would put an address in the client that a player never chose. What a real
 * provider's URLs look like is a separate question from what a client does
 * with the bytes, and only the second one is decided here.
 *
 * THE BODY IS BOUNDED AND THE READ IS ABORTABLE. A provider is not trusted, and
 * an untrusted party that can make a client allocate as much memory as it likes
 * is a provider that can stop the game without ever telling a lie. The cap is
 * counted while reading rather than only on `content-length`, because that
 * header is the provider's word too.
 */
export async function headersOverHttp(url, { fetcher = fetch, signal, maxHeaders = 100000, from, onProgress, sofar } = {}) {
  const cap = maxHeaders * HEADER_BYTES;
  // kanban #5373: `onProgress` is told when the answer starts and at every part of its body, so the caller's wait runs from the last byte, not the ask
  const moved = typeof onProgress === 'function' ? () => { try { onProgress(); } catch { /* the read goes on */ } } : () => {};
  // ONLY THE NEW HEADERS (kanban #5378): `from` asks a seat for the headers from that height on (GET /headers?from=<height>). A seat
  // that knows the parameter names the height in X-Arena-Headers-From and the answer carries it as `fromHeight` (it may be empty: the
  // seat holds nothing past it); an older seat ignores the parameter and answers its whole chain, which is returned as such.
  const delta = Number.isSafeInteger(from) && from > 0;
  if (delta) url = `${url}${String(url).includes('?') ? '&' : '?'}from=${from}`;
  const r = await readWithOneRetry(fetcher, url, { signal });
  if (!r.ok) { const e = new Error(`the provider answered ${r.status}`); e.status = r.status; throw e; }
  moved();
  const said = delta && r.headers && typeof r.headers.get === 'function' ? r.headers.get('x-arena-headers-from') : null;
  if (said !== null && said !== undefined && said !== String(from))
    throw new Error(`the provider answered from height ${said}, not the ${from} asked`);
  const fromHeight = said !== null && said !== undefined ? from : undefined;

  const offered = Number(r.headers.get('content-length') || 0);
  if (offered > cap)
    throw new Error(`the provider offered ${offered} bytes, more than the ${cap} this client reads`);

  let body;
  if (r.body && r.body.getReader) {
    const reader = r.body.getReader();
    const parts = [];
    let total = 0;
    // kanban #7601: what has come of an answer that is still on its way, as whole headers: the next seat goes on from there
    if (sofar) { sofar.from = fromHeight; sofar.bytes = () => total; sofar.headers = () => wholeHeaders(parts, total); }
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      moved();
      if (total > cap) {
        await reader.cancel();
        throw new Error(`the provider sent more than the ${cap} bytes this client reads`);
      }
      parts.push(value);
    }
    body = new Uint8Array(total);
    let at = 0;
    for (const part of parts) { body.set(part, at); at += part.length; }
  } else {
    body = new Uint8Array(await r.arrayBuffer());
    if (body.length > cap)
      throw new Error(`the provider sent more than the ${cap} bytes this client reads`);
  }

  if ((body.length === 0 && fromHeight === undefined) || body.length % HEADER_BYTES !== 0)
    throw new Error(`${body.length} bytes is not a whole number of headers`);
  const out = [];
  for (let at = 0; at < body.length; at += HEADER_BYTES)
    out.push(body.subarray(at, at + HEADER_BYTES));
  if (fromHeight !== undefined) out.fromHeight = fromHeight;
  return out;
}

/** The whole headers in the parts of an answer that has not ended, copied out of them. */
function wholeHeaders(parts, total) {
  const all = new Uint8Array(total); let at = 0;
  for (const p of parts) { if (at + p.length > total) break; all.set(p, at); at += p.length; }
  const out = [];
  for (let i = 0; i + HEADER_BYTES <= at; i += HEADER_BYTES) out.push(all.subarray(i, i + HEADER_BYTES));
  return out;
}

/**
 * A provider bound to one address, and TAGGED with it.
 *
 * The tag is the whole reason this exists. `agreedChain` needs several
 * INDEPENDENT sources, and two calls to the same server are one source however
 * many times it is listed - a mistake that reads as success, which is the worst
 * kind. Independence cannot be established from inside a client in general:
 * two different hostnames can be one machine, and nothing here can tell. What
 * can be caught is the obvious case, and it is caught by name.
 *
 * `where` may be a function of the question, for a provider whose URL carries
 * the range being asked about; then the tag has to be given, because there is
 * no address to read one off yet.
 */
export function httpProvider(where, { tag, ...rest } = {}) {
  const at = (ask) => (typeof where === 'function' ? where(ask) : where);
  const get = (ask, opts) => headersOverHttp(at(ask), { ...rest, ...opts });
  get.tag = tag || (typeof where === 'string' ? new URL(where).origin : undefined);
  get.delta = true;   // kanban #5378: it can ask a seat for the headers from a height on
  return get;
}

const tips = (headers) => headers.map((h) => toHex(blockHashOf(h)));
// A CHAIN IS WALKED ONCE, NOT ONCE PER SEAT AND PER READ (kanban #5985: four equal answers, and every delta read, had all ~13,200
// headers looked up, added up and written out in hex again). A walk keeps the 80 bytes it walked (its own copy), the header objects chain.js has
// hashed, their hashes and the work. An answer is taken from it only as far as its bytes are the same, byte for byte; from the first
// other one on chainWork walks it. Link, mined and work all look only back, so the walked part stands whatever follows it.
const walkedKept = new Map();   // network key -> the walk of the chain last agreed; replaced whole, never changed
const sameAt = (h, bytes, at) => {
  if (!(h instanceof Uint8Array) || h.length !== HEADER_BYTES) return false;
  for (let i = 0; i < HEADER_BYTES; i++) if (h[i] !== bytes[at + i]) return false;
  return true;
};
// the work of a walk's first `m` headers, summed from whichever end is nearer
function workBelow(walk, m) {
  const n = walk.objects.length, low = m <= n / 2;
  let sum = 0n;
  for (let i = low ? 0 : m; i < (low ? m : n); i++) sum += workOf(walk.bytes.subarray(i * HEADER_BYTES, (i + 1) * HEADER_BYTES));
  return low ? sum : walk.work - sum;
}
const cutWalk = (walk, m) => (m === walk.objects.length ? walk : {
  ok: true, bytes: walk.bytes.slice(0, m * HEADER_BYTES), objects: walk.objects.slice(0, m), hashes: walk.hashes.slice(0, m), work: workBelow(walk, m),
});
/** What chainWork says of `headers`, with their hashes. `walks` are what to start from, and gains this one when it had to walk. */
function walkHeaders(headers, walks) {
  if (!headers.length) return chainWork(headers);
  let from = null, known = 0;
  for (const w of walks) {
    const end = Math.min(headers.length, w.objects.length);
    let i = 0;
    // a walk's objects are handed out in answers: each is compared too, so one changed by its holder is walked again
    while (i < end && sameAt(headers[i], w.bytes, i * HEADER_BYTES)
      && (headers[i] === w.objects[i] || sameAt(w.objects[i], w.bytes, i * HEADER_BYTES))) i++;
    if (i > known) { from = w; known = i; }
    if (known === headers.length) return cutWalk(from, known);
  }
  // the walked objects stand in for equal ones: whoever walks the answer again finds them hashed (chain.js keeps that by object)
  // A HEADER ADDED TO A KNOWN WALK IS KEPT AS ITS OWN 80 BYTES: it is a view of the answer it came in, and one new block would hold that whole answer
  const objects = known
    ? from.objects.slice(0, known).concat(Array.from(headers).slice(known).map((h) => (h instanceof Uint8Array ? h.slice() : h)))
    : Array.from(headers);
  const seen = chainWork(known ? objects.slice(known - 1) : objects);
  if (!seen.ok) return seen;
  const bytes = new Uint8Array(objects.length * HEADER_BYTES);
  if (known) bytes.set(from.bytes.subarray(0, known * HEADER_BYTES));
  const hashes = known ? from.hashes.slice(0, known) : [];
  for (let i = known; i < objects.length; i++) {
    bytes.set(objects[i], i * HEADER_BYTES);
    hashes.push(toHex(blockHashOf(objects[i])));
  }
  const walk = { ok: true, bytes, objects, hashes, work: (known ? workBelow(from, known - 1) : 0n) + seen.work };
  walks.push(walk);
  return walk;
}
/**
 * A CHAIN THAT IS STILL ARRIVING IS AN ANSWER (kanban #5373, daily play test 2026-12-17 18:28Z: "only 0 of 4 providers gave a chain
 * ... no answer in 10000 ms" in a busy tab while curl read the same 1,033,120 bytes of /headers in 0.6-2.0 s): the wait was for the
 * whole body, so four 1 MB reads in a tab that is paying, opening a wallet and reading the census were cut while bytes still came. A
 * provider that tells its progress (httpProvider does) now has `timeoutMs` without a byte, not for the whole chain, and never more
 * than HEADER_READ_CAP_MS in all; one that tells nothing has `timeoutMs` as before. A provider that never answers still stops at
 * `timeoutMs`.
 */
export const HEADER_READ_CAP_MS = 30000;
/**
 * THE WHOLE CHAIN COMES FROM ONE SEAT (kanban #7601, live round 3ede7cc7, 2026-12-25: a paid player read 1.14 MB from four seats at once, twice over, every read was cut after 30 s with its bytes still
 * coming and begun again from zero; three times, and the start was closed). One seat is read whole; each of the others is asked only for the headers from DELTA_BACK_BLOCKS below its tip on, and its
 * answer counts only when it links onto that chain. THE CHECK IS NOT WEAKER THAN FOUR WHOLE READS: a header commits by its hash to every block before it, so an answer that links IS that seat's whole
 * chain, the reasoning of #5378 - which never needed the base to be proven, only to be what the link names. A seat whose answer does not link (another branch, a shorter chain, a lie of either) is read
 * whole itself, and the rest are measured against that chain then. All chains are weighed by the rule below, unchanged. What the seat that is read first can do is cost time: one more whole read.
 * NO READ IS LOST: when the seat sends nothing for WHOLE_QUIET_MS, or under WHOLE_LEAST_BPS over WHOLE_LOOK_MS, the next seat goes on from the header that was reached (it links, or it is read from the
 * start); the slow one is ended once the next one speaks, and may still finish until then. Nothing is cut because it takes long.
 */
/**
 * ONE SEAT DOES NOT HOLD THE OTHERS UP (kanban #7601, a critic: a seat on another branch that trickled its whole chain was waited for 90 s, beside three that agreed). Once `least` seats and more than half
 * of those asked stand on one chain, the rest have REST_MS in all, their newest headers and a whole read together; who has not answered then counts as a silent seat does. Nobody's chain is judged by
 * another rule for it: one seat alone never outvoted those, whatever its work, and what it says inside that time is weighed as ever.
 * `least` agree, but not more than half of those asked (one silent, one trickling on another branch): the rest have FEW_REST_MS in all. Then as many may stand against them as with them, and who is fast is
 * no reason to believe him: when the newest headers of those left out show as many of them on one other chain (or are still on their way), there is no answer, as there is none when all four are heard.
 */
export const REST_MS = 3000, FEW_REST_MS = 10000;
export const WHOLE_QUIET_MS = 3000, WHOLE_LOOK_MS = 5000, WHOLE_LEAST_BPS = 30000, WHOLE_CAP_MS = 90000, WHOLE_HANGS_MS = 40000;
/** Until when a chain is still of use to the caller's page (a round's start): so long silent seats are asked again. Not said (0), a seat that says nothing for `timeoutMs` has failed. */
let wantedUntil = 0;
export function headersWantedUntil(ms) { wantedUntil = Number(ms) > 0 ? Number(ms) : 0; }

/** One whole chain from one of `at` (indices into `providers`), as said above -> { at, headers } or null, with `why[i]` of those that failed. `needed`: too few have answered so far. */
function wholeFromOne(providers, at, { ask, timeoutMs, why, needed, cutAt }) {
  const quietMs = Math.min(WHOLE_QUIET_MS, timeoutMs * 0.8), began = Date.now(), open = new Set(), failed = new Set();
  let reached = [], newest = null, turn = 0;
  // an answer from a height on: with the header below it, it is that seat's chain
  const onto = (hs, base) => (hs.length > 0 && sameHash(previousHashOf(hs[0]), blockHashOf(base[base.length - 1])) ? base.concat(hs) : null);
  return new Promise((resolve) => {
    let ticker = null, over = false;
    const end = (x) => { if (over) return; over = true; clearInterval(ticker); for (const r of open) r.stop.abort(); resolve(x); };
    const drop = (r, said) => { open.delete(r); r.stop.abort(); if (said) { keep(r); why[r.i] = said; if (![...open].some((o) => o.i === r.i)) failed.add(r.i); } };
    // what a read has brought so far
    const keep = (r) => {
      const hs = r.sofar.headers ? r.sofar.headers() : [], chain = r.base && r.sofar.from !== undefined ? onto(hs, r.base) : hs;
      if (chain && chain.length > reached.length) reached = chain;
    };
    // nothing for quietMs, or too little for as long as it has had
    const lags = (r) => { const now = Date.now(); return now - r.moved >= quietMs || (now - r.since >= WHOLE_LOOK_MS && (r.sofar.bytes ? r.sofar.bytes() : 0) * 1000 / (now - r.since) < WHOLE_LEAST_BPS); };
    const start = (i, whole = false) => {
      // DELTA_BACK_BLOCKS below what was reached: a tip that moved meanwhile is no other chain
      const base = !whole && reached.length > DELTA_BACK_BLOCKS + 1 ? reached.slice(0, reached.length - DELTA_BACK_BLOCKS) : null;
      const r = { i, base, stop: new AbortController(), sofar: {}, moved: Date.now(), since: Date.now() };
      open.add(r); newest = r;
      Promise.resolve().then(() => providers[i](ask, { signal: r.stop.signal, from: base ? base.length : undefined, sofar: r.sofar, onProgress: () => {
        r.moved = Date.now();
        // it speaks: the ones before it that are still silent or slow are not waited for any more
        for (const o of [...open]) if (o !== r && o.since <= r.since && lags(o)) drop(o);
      } })).then((hs) => {
        if (over || !open.has(r)) return;
        const chain = base && hs.fromHeight !== undefined ? onto(hs, base) : hs;
        if (chain) { end({ at: i, headers: chain }); return; }
        open.delete(r); reached = []; start(i, true);   // it stands on another chain, or is far behind: read from its start
      }).catch((e) => {
        if (over || !open.has(r)) return;
        if (base && e && e.status === 400) { open.delete(r); start(i, true); return; }
        drop(r, causeOf(e)); look();
      });
    };
    const look = () => {
      if (over) return;
      const now = Date.now(), wanted = needed && now < wantedUntil;
      if (cutAt() !== null && now >= cutAt()) { for (const i of at) why[i] = NOT_WAITED; end(null); return; }
      for (const r of [...open]) if (now - r.moved >= (wanted ? Math.max(timeoutMs, WHOLE_HANGS_MS) : timeoutMs)) drop(r, `no answer in ${timeoutMs} ms`);
      if (now - began >= WHOLE_CAP_MS && !wanted) { for (const r of open) why[r.i] = `no whole chain in ${now - began} ms`; end(null); return; }
      const r = newest && open.has(newest) ? newest : null;
      if (r && !lags(r)) return;
      let next = at.find((i) => ![...open].some((o) => o.i === i) && !failed.has(i));
      // every seat is asked or has failed: while the page still wants the chain they are asked again, one a second, a silent one beside its first ask
      if (next === undefined && wanted && now - turn >= 1000) {
        next = [...failed][0]; if (next === undefined) next = at.find((i) => { const of = [...open].filter((o) => o.i === i); return of.length === 1 && now - of[0].moved >= timeoutMs; });
        failed.delete(next);
      }
      if (next === undefined) { if (!open.size && !wanted) end(null); return; }
      for (const o of open) keep(o);
      turn = now; start(next);
    };
    ticker = setInterval(look, Math.max(5, Math.min(250, quietMs / 4))); if (ticker.unref) ticker.unref();
    look();
  });
}
const NOT_WAITED = 'not waited for any longer: enough others agree';
const sameHash = (x, y) => x.length === y.length && x.every((v, k) => v === y[k]);
// THE CAUSE, NOT ONLY "fetch failed" (M3.3-27): Node's fetch puts the socket's own words - a reset, a closed keep-alive - in `cause`
const causeOf = (e) => `${e.message}${e.cause ? `: ${[e.cause.code, e.cause.message].filter(Boolean).join(' ')}` : ''}`;

/**
 * THE CHAIN THIS CLIENT LAST AGREED, PER NETWORK (kanban #5373; ported for #5378 as far as the delta read needs it): kept by the
 * client itself (never a page's value), so the next agreed-chain read asks each seat only for the headers past it.
 */
export const AGREED_KEPT_MS = 600000;
/** the key a kept chain is filed under: the round's network id, or mainnet */
export const agreedChainKey = (networkId) => (networkId instanceof Uint8Array ? toHex(networkId)
  : typeof networkId === 'string' && networkId ? networkId.toLowerCase() : 'mainnet');
const agreedKept = new Map();   // network key -> { at, chain }
export function keepAgreedChain(key, chain, nowMs = Date.now()) {
  if (!key || !chain || !chain.ok || !Array.isArray(chain.headers) || !chain.headers.length) return;
  const had = agreedKept.get(key);
  // a shorter chain does not replace a longer one read less than a minute before it (two reads that ended out of order)
  if (had && nowMs - had.at < 60000 && had.chain.headers.length > chain.headers.length) return;
  agreedKept.set(key, { at: nowMs, chain });
  storeAgreedChain(key, chain.headers, nowMs);   // kanban #5985
}
/**
 * THE AGREED CHAIN KEPT BETWEEN PAGE LOADS (kanban #5985, the owner 2026-12-20 "Es dauert einfach EWIG"; measured on the live page: every
 * page load read the whole chain again, 1.03 MB of /headers from each of 2-4 seats on the login page and again on the node's /site/, and on
 * a slow link those reads were cut at 10-30 s and asked of the next seats - 62 reads, 3 whole, in three minutes after Play). The chain this
 * client agreed is also written to this origin's storage; a later page load that holds no chain in memory takes the stored one as the base
 * of its delta read (the seats asked only for the headers from DELTA_BACK_BLOCKS below its tip on).
 *
 * IT IS NEVER TRUSTED MORE THAN A FRESH READ. Storage is written by any script of this origin, so a stored chain is only a guess at the
 * base: it is taken only when it is at most STORED_KEPT_MS old, whole headers, at most STORED_HEADERS_MAX of them, links and is mined
 * (chainWork, the check every read gets) and holds the client's own anchor. Then it is used exactly as the in-memory chain: a seat's
 * delta counts only if it links onto the stored block just below the asked height, and the spliced chain - stored part included - is
 * weighed by chainWork, the anchor and the agreement of `least` sources like a whole read. A stored chain off the real one (tampered, or
 * left behind by a reorganisation deeper than DELTA_BACK_BLOCKS) does not link onto the seats' new headers: they are read whole.
 */
export const STORED_KEPT_MS = 6 * 3600 * 1000;   // as DELTA_KEPT_MS: a delta base no older than the in-memory one may be
export const STORED_HEADERS_MAX = 100000;
// (kanban #7064: a new name - a chain stored before a known node had to confirm it is not read)
const STORE_KEY = (key) => `arena.agreed-chain.2.${key}`;
// the store: { get(key) -> Promise<{ at, bytes } | null>, set(key, { at, bytes }) -> Promise }; IndexedDB in a browser, none elsewhere
let chainStore;
export function setChainStore(store) { chainStore = store || null; stored.clear(); }
const stored = new Map();   // network key -> the tip hash written last (one write per new tip)
function idbChainStore() {
  const idb = globalThis.indexedDB;
  if (!idb || typeof idb.open !== 'function') return null;
  let dbP = null;
  const db = () => dbP || (dbP = new Promise((ok, no) => { const r = idb.open('arena-chain', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }));
  const tx = async (mode, f) => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction('kv', mode); const r = f(t.objectStore('kv')); t.oncomplete = () => ok(r && r.result); t.onerror = () => no(t.error); t.onabort = () => no(t.error); }); };
  return { get: (k) => tx('readonly', (st) => st.get(k)), set: (k, v) => tx('readwrite', (st) => st.put(v, k)) };
}
const store = () => { if (chainStore === undefined) { try { chainStore = idbChainStore(); } catch { chainStore = null; } } return chainStore; };
/** the page's own store (IndexedDB in a browser, setChainStore's in a test), or null - the census is kept in it too (committee.js) */
export const pageStore = () => store();
function storeAgreedChain(key, headers, nowMs) {
  const st = store(); if (!st) return;
  const tip = toHex(blockHashOf(headers[headers.length - 1]));
  if (stored.get(key) === tip) return;
  stored.set(key, tip);
  const bytes = new Uint8Array(headers.length * HEADER_BYTES);
  headers.forEach((h, i) => bytes.set(h, i * HEADER_BYTES));
  Promise.resolve().then(() => st.set(STORE_KEY(key), { at: nowMs, bytes })).catch(() => { stored.delete(key); });
}
/** the stored chain of `key` when it stands on its own (see above), as headers - or null */
export async function storedAgreedChain(key, { anchors, nowMs = Date.now() } = {}) {
  const st = store(); if (!st || !key) return null;
  let rec; try { rec = await st.get(STORE_KEY(key)); } catch { return null; }
  if (!rec || !Number.isFinite(rec.at) || !(rec.bytes instanceof Uint8Array)) return null;
  if (!(nowMs - rec.at < STORED_KEPT_MS) || rec.at > nowMs + 60000) return null;
  if (!rec.bytes.length || rec.bytes.length % HEADER_BYTES || rec.bytes.length > STORED_HEADERS_MAX * HEADER_BYTES) return null;
  const headers = [];
  for (let at = 0; at < rec.bytes.length; at += HEADER_BYTES) headers.push(rec.bytes.slice(at, at + HEADER_BYTES));
  const seen = chainWork(headers);
  if (!seen.ok) return null;
  const hashes = new Set(tips(headers));
  if (!(anchors || []).some((a) => a instanceof Uint8Array && hashes.has(toHex(a)))) return null;
  return headers;
}
export function keptAgreedChain(key, { nowMs = Date.now(), maxAgeMs = AGREED_KEPT_MS } = {}) {
  const had = key ? agreedKept.get(key) : null;
  return had && nowMs - had.at < maxAgeMs ? { at: had.at, chain: had.chain } : null;
}
/** for tests: forget every kept chain */
export function forgetAgreedChains() { agreedKept.clear(); stored.clear(); walkedKept.clear(); }
/**
 * HOW FAR BELOW THE PROVEN TIP A DELTA READ STARTS (kanban #5378): a reorganisation up to this deep is still read as a delta (the
 * seat's new blocks link onto a block both hold); a deeper one does not link and is read whole. The same depth as a tip split.
 */
export const DELTA_BACK_BLOCKS = 12;
/** how old a kept chain may be and still be the base of a delta read: it only saves bytes, a stale one fails the link and reads whole */
export const DELTA_KEPT_MS = 6 * 3600 * 1000;
/** How deep a split at the tip may run and still be a split, not a fork: twice the six blocks a beacon is taken under. */
export const TIP_SPLIT_BLOCKS = 12;
/**
 * How far the chain answered may run past the blocks `need` sources hold (kanban #1908, refute of #1529/#1713): one block, for a
 * source that is simply one block behind - fewer than the six a census or beacon is taken under, so no block a client decides on
 * rests on one source alone - and only at a difficulty no easier than the easiest the sources agree on, so it cannot be free.
 */
export const TIP_LAG_BLOCKS = 1;

/**
 * Ask several providers and answer only if they can be weighed against each
 * other.
 *
 * A provider is a function returning headers in order. It is injected rather
 * than built here for the same reason signing is: transport belongs to whoever
 * runs the client, and a module that decides things should not also decide who
 * it talks to.
 *
 * `least` is 2 and is not a tuning knob - it is the whole property. One source
 * is a directory, which is the thing 25.1 exists to remove.
 *
 * THE HEADERS ANSWERED ARE READ ONLY: a later answer hands out the same objects (walkedKept). One written into is found by its bytes and
 * walked again, but an answer still held shows the change.
 */
export async function agreedChain(providers, opts = {}) {
  // ONE WHOLE READ OF A CHAIN AT A TIME (kanban #6023, daily play test 2026-12-20 21:45Z/22:35Z, a fresh player held to 300 KB/s: the
  // round's committee and the door's proof each read /headers from four seats at the same moment - eight reads of 1,075,280 bytes, measured
  // in one capped Chrome at 27.5-28.8 s for eight against 14.0-14.4 s for four, while the seats answer each in 0.1 s). A read under the same
  // `keep` key that starts while one is under way waits for it; when that one agreed, its chain is kept (done below) and this read asks
  // each of its own seats only for the headers past it (#5378), weighed by the same rule; when it did not, this read is a whole one, as before.
  const key = opts && !opts.proven ? opts.keep : undefined;
  if (!key) return agreedChainOnce(providers, opts);
  const going = agreedReads.get(key);
  const mine = (async () => {
    if (going) await going.catch(() => null);
    // A BASE HELD ALREADY COMES FIRST: the chain in memory, else the stored one (#5985), else the one the page ships (shippedChain); every
    // seat is then asked only past it, and nothing is read whole
    if (keptAgreedChain(key, { maxAgeMs: DELTA_KEPT_MS })) return agreedChainOnce(providers, opts);
    const anchors = Array.isArray(opts.anchor) ? opts.anchor : [opts.anchor];
    // a browser store that never answers costs STORED_WAIT_MS, not the whole read (critic 12-22: no seat was asked at all)
    let late; const stored = await Promise.race([storedAgreedChain(key, { anchors }), new Promise((ok) => { late = setTimeout(() => ok(null), STORED_WAIT_MS); })]).finally(() => clearTimeout(late));
    if (stored) return agreedChainOnce(providers, { ...opts, held: stored, heldFrom: 'storedBase' });
    const shipped = await shippedChain(key, opts);
    if (shipped) return agreedChainOnce(providers, { ...opts, held: shipped, heldFrom: 'shippedBase' });
    // ONE WHOLE READ, THE OTHER SEATS ONLY PAST IT (kanban #6017, daily play test 2026-12-21 rps-paid: every /headers read of a fresh player was a whole chain, ~22 MB for two players).
    // With no base held agreedChainOnce does that itself (kanban #7601, WHOLE_QUIET_MS above): the next seat goes on where a silent or slow one stopped, and no read is cut for its length
    return agreedChainOnce(providers, opts);
  })();
  agreedReads.set(key, mine);
  try { return await mine; } finally { if (agreedReads.get(key) === mine) agreedReads.delete(key); }
}
export const STORED_WAIT_MS = 1500;
/** What a source that has not answered gets once more than half of the sources asked agree on the chain. */
export const HEADERS_GRACE_MS = 400;
const agreedReads = new Map();   // keep key -> the agreed read under way (kanban #6023)
/**
 * ONE FILE'S WHOLE CHAIN, AS A BASE FOR THE SEATS' DELTA READS (kanban #6017): mined and holding the client's anchor, or null. It is
 * not taken as agreed by itself - agreedChain weighs only the seats' answers that link onto it.
 */
async function oneWholeRead(p, { timeoutMs = 10000, ask, anchor, silentMs = timeoutMs / 3 } = {}) {
  const anchors = Array.isArray(anchor) ? anchor : [anchor];
  if (!anchors.length || anchors.some((a) => !(a instanceof Uint8Array) || a.length !== 32)) return null;
  const stop = new AbortController();
  const started = Date.now();
  let timer;
  const arm = (ms) => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), ms); if (timer.unref) timer.unref(); };
  arm(silentMs);   // not a byte in a third of the limit: every seat is asked instead (critic 12-22: one silent seat, asked alone first, cost its limit twice)
  const onProgress = () => arm(Math.max(0, Math.min(timeoutMs, started + Math.max(timeoutMs, HEADER_READ_CAP_MS) - Date.now())));
  try {
    const headers = await Promise.race([p(ask, { signal: stop.signal, onProgress }),
      new Promise((_, no) => stop.signal.addEventListener('abort', () => no(new Error('aborted')), { once: true }))]);
    if (!Array.isArray(headers) || !headers.length || !chainWork(headers).ok) return null;
    const hashes = tips(headers);
    return anchors.some((a) => hashes.includes(toHex(a))) ? headers : null;
  } catch { return null; } finally { clearTimeout(timer); }
}
/**
 * THE CHAIN THE PAGE SHIPS (kanban #6017): one static file, chain-<sha256>.bin, the chain up to BASE_DEEP blocks below the tip on the day it was
 * made (tools/chain-base.mjs), so a browser that holds no chain asks the seats only for the blocks after it.
 *
 * HOW IT IS FOUND. Its hash is compiled into this library (chain-base-compiled.js), so the login page, the lobby and a hosted client each ask for
 * the file their own code names, whatever origin they run at: beside arena-client.js, or beside the document for a page that carries this library
 * inline; and at /asset/<sha256> for a hosted client, whose package carries the file as one of its own assets. No address is handed over.
 *
 * WHAT IT IS TRUSTED FOR: nothing a seat's answer is not. Its bytes are held to the hash, and then it is a base like the kept chain - a seat's new
 * headers count only if they link onto it, and the spliced chain is weighed by work, anchor and the agreement of two sources. It never says what
 * the tip is and is no checkpoint: seats that agree on a chain leaving it are read whole, and win.
 *
 * A file that is missing, changed or slow is no base: the read is what it is without one. An old one only makes the answers longer (80 bytes a block).
 */
let chainBases = CHAIN_BASES, chainBaseFetch = null;
const SCRIPT_AT = typeof document !== 'undefined' && document.currentScript ? document.currentScript.src : '';
export const chainBaseUrl = (sha, scriptAt = SCRIPT_AT, documentAt = typeof document !== 'undefined' ? document.baseURI : '') => {
  const at = scriptAt || documentAt;
  try { return new URL(/\/asset\/[0-9a-f]{64}$/.test(at) ? `/asset/${sha}` : `chain-${sha}.bin`, at).href; } catch { return null; }
};
/** for tests: other pins, and what is asked for the file (null: the compiled ones, over fetch) */
export function setChainBases(bases, fetcher) { chainBases = bases || CHAIN_BASES; chainBaseFetch = fetcher || null; shippedReads.clear(); shippedAhead.clear(); }
const shippedReads = new Map();   // network key -> the one read of the file in this page
const shippedAhead = new Map();   // network key -> its bytes asked for before anything needed them (chainFileAhead): { answer, on }
const askShipped = (pin, signal) => { const url = chainBaseUrl(pin.sha256); if (!url && !chainBaseFetch) return null;
  // its name is its hash, so a copy the browser holds is never out of date
  return (chainBaseFetch || fetch)(url || `chain-${pin.sha256}.bin`, { ...(signal ? { signal } : {}), cache: 'force-cache', credentials: 'omit' }); };
/**
 * THE SHIPPED FILE ASKED FOR WITH THE PAGE (kanban #7690, measured on a new wallet at 500 KB/s: 675 KB, 2.8 of the 7.6 s from the tap to the game, begun only by the tapped round's
 * committee). Bytes alone: who needs the chain reads them through shippedChain, which checks them as before. Nothing where this browser stored a chain that is young enough, or the page
 * ships files for more than one network (it cannot tell here which one). Answers whether it asked; never throws.
 */
export async function chainFileAhead({ nowMs = Date.now() } = {}) {
  const keys = Object.keys(chainBases); if (keys.length !== 1) return false; const key = keys[0];
  try { const st = store(), rec = st ? await Promise.race([st.get(STORE_KEY(key)), new Promise((ok) => setTimeout(() => ok(null), STORED_WAIT_MS))]) : null;
    if (rec && nowMs - rec.at < STORED_KEPT_MS && rec.at <= nowMs + 60000) return false; } catch { /* no store: asked */ }
  if (shippedReads.has(key) || shippedAhead.has(key)) return false;
  const answer = Promise.resolve().then(() => askShipped(chainBases[key])); answer.catch(() => {});
  shippedAhead.set(key, answer); return true;
}
/**
 * The file's form: the first header's previous hash, then each header without its own (48 of its 80 bytes) - that hash is the header before it,
 * hashed, and hashes do not compress. unpackChain(packChain(h)) is h.
 */
export function packChain(headers) {
  const out = new Uint8Array(32 + headers.length * 48);
  out.set(headers[0].subarray(4, 36), 0);
  headers.forEach((h, i) => { out.set(h.subarray(0, 4), 32 + i * 48); out.set(h.subarray(36, 80), 36 + i * 48); });
  return out;
}
export function unpackChain(bytes) {
  const out = [];
  let prev = bytes.subarray(0, 32);
  for (let at = 32; at + 48 <= bytes.length; at += 48) {
    const h = new Uint8Array(HEADER_BYTES);
    h.set(bytes.subarray(at, at + 4), 0); h.set(prev, 4); h.set(bytes.subarray(at + 4, at + 48), 36);
    prev = blockHashOf(h); out.push(h);
  }
  return out;
}
function shippedChain(key, opts) {
  const pin = Object.prototype.hasOwnProperty.call(chainBases, key) ? chainBases[key] : null;
  if (!pin) return null;
  if (!shippedReads.has(key)) shippedReads.set(key, oneWholeRead(async (ask, { signal, onProgress }) => {
    const size = 32 + pin.headers * 48;
    const early = shippedAhead.get(key); shippedAhead.delete(key);
    let r = early ? await early.catch(() => null) : null; if (!r || !r.ok) r = await askShipped(pin, signal);   // the one asked for with the page, else asked here
    if (!r || !r.ok) return null;
    onProgress();
    const bytes = await bytesUpTo(r, size + 4096, onProgress);   // the bound allows for a content-length counted over a compressed answer
    return bytes.length === size && toHex(sha256(bytes)) === pin.sha256 ? unpackChain(bytes) : null;
    // THE PAGE'S OWN FILE MAY BE SILENT FOR THE WHOLE LIMIT (kanban #7690): the guard hands a file on only once all of it is there and checked, so its first
    // byte comes with its last. At 500 KB/s, beside the wallet's code, that was 3.4 s: over the third, thrown away, and one seat's whole chain read instead
  }, { ...opts, silentMs: (opts && opts.timeoutMs) || 10000 }));
  return shippedReads.get(key);
}
/**
 * TWO ANSWERS THAT CONTRADICT EACH OTHER (kanban #7064), as weigh() below tells a fork from a split at the tip: neither is a part of the other, and one leaves
 * the other deeper than TIP_SPLIT_BLOCKS. A node some blocks behind, or on the other side of a reorganisation of a few blocks, contradicts nobody.
 */
function contradict(a, b) {
  const has = (x, h) => (x.set || (x.set = new Set(x.hashes))).has(h), last = (x, back) => x.hashes[Math.max(0, x.hashes.length - 1 - back)];
  return !has(a, last(b, 0)) && !has(b, last(a, 0)) && !(has(a, last(b, TIP_SPLIT_BLOCKS)) && has(b, last(a, TIP_SPLIT_BLOCKS)));
}
/** A chain a source answered before, as a provider of it: asked again it says the same, at once (committee.js, the later turns; kanban #7064). */
export function answeredProvider(headers, { tag }) {
  return Object.assign(async (ask, { from } = {}) => (from === undefined ? headers : Object.assign(headers.slice(from), { fromHeight: from })), { tag, delta: true });
}
async function agreedChainOnce(providers, { least = 2, timeoutMs = 10000, ask, anchor, proven, keep, held: heldBase, heldFrom, back = DELTA_BACK_BLOCKS, builtInSaid: saidBefore, builtInLeft } = {}) {
  // AN ANCHOR IS NOT OPTIONAL, and it may not come from the page.
  //
  // Agreement and mining together still only prove that a set of headers is a
  // chain of SOMETHING. Mining a short chain at trivial difficulty costs
  // almost nothing, so a client whose whole provider list belongs to one
  // operator - two hostnames, one machine, which an origin tag catches only
  // when it is obvious - would take that operator's fork by default, because
  // there is nothing heavier to compare it against. The anchor is what makes
  // the winner have to be BITCOIN's chain: a block the client already knows,
  // which the chain must contain.
  //
  // It is a caller's argument rather than a page's value on purpose. An anchor
  // an attacker supplies is no anchor - he would name a block of his own fork -
  // so this has to come from the client, and `BITCOIN_MAINNET_GENESIS` is one
  // that can never go stale or be argued with.
  // (kanban #3980: a list of anchors - a regtest round's two, directory.js chainAnchorsFor - is a chain holding any one of them)
  const anchors = Array.isArray(anchor) ? anchor : [anchor];
  if (!anchors.length || anchors.some((a) => !(a instanceof Uint8Array) || a.length !== 32))
    return { ok: false, why: 'no anchor: a chain of headers that link and are mined is still only a chain of something' };

  if (!providers || providers.length < least)
    return { ok: false, why: `${(providers || []).length} providers is fewer than the ${least} it takes to weigh one against another` };

  // Two listings of one server are one source. Checked before anyone is asked,
  // for the same reason the count is: the request would be wasted and it would
  // tell that server what is being looked for.
  const tags = new Map();
  for (let i = 0; i < providers.length; i++) {
    const tag = providers[i] && providers[i].tag;
    if (!tag) continue;
    if (tags.has(tag))
      return { ok: false, why: `providers ${tags.get(tag)} and ${i} are the same source, ${tag}` };
    tags.set(tag, i);
  }
  // A CLIENT THAT HOLDS A PROVEN CHAIN ASKS ONLY FOR WHAT IS NEW (kanban #5378: ~1.03 MB of /headers per seat, four seats per round
  // start, cut at 10 s in a busy tab). `proven` is a chain this client agreed itself (or the one kept under `keep`); each provider that
  // can (httpProvider) is asked for the headers from DELTA_BACK_BLOCKS below its tip on, and its answer counts only if it links onto
  // the proven block just below - then it IS that provider's whole chain (the hash link commits to every block below), weighed by the
  // same rule as a whole read. A seat that does not know the parameter (400), answers nothing past the height, or whose answer does not
  // link (a deeper reorganisation, another chain) is read whole, as before; an older seat that ignores the parameter answers whole anyway.
  let base = Array.isArray(proven) ? proven : proven && Array.isArray(proven.headers) ? proven.headers : null;
  if (!base && keep) { const kept = keptAgreedChain(keep, { maxAgeMs: DELTA_KEPT_MS }); base = kept ? kept.chain.headers : null; }
  // kanban #5985, #6017: none in memory (a new page load) - the stored or the shipped one agreedChain found
  if (!base && heldBase) base = heldBase;
  // kanban #7601: where every provider can be asked for its newest headers alone, the whole chain is read from one of them (WHOLE_QUIET_MS above); else each is read as before
  const staged = providers.every((p) => p && p.delta), PROVEN = base;
  let from = 0, below = null;
  const against = (chain) => { base = chain; from = base && base.length > back + 1 ? base.length - back : 0; below = from ? blockHashOf(base[from - 1]) : null; };
  against(base);
  const UNLINKED = {};   // a seat to be read whole
  // kanban #5373: `onProgress` goes to every read, so the wait runs from the last byte of whichever read is under way
  // kanban #7064: on testnet4 and mainnet a chain counts only when a node this page already knows holds it. For a page's read alone (`builtInSaid`: committee.js,
  // directory.js); any other list (a hosted game's seats, a tool's) is weighed by itself
  const builtAt = providers.map((p) => !!(p && isBuiltIn(p.tag))), builtInSaid = saidBefore || new Map();
  // the built-in nodes nobody asked yet in this read: while there are any, no kept node decides
  const unasked = builtInLeft ?? [...builtInKeys].filter((k) => !providers.some((p) => p && knownKey(p.tag) === k)).length;
  const guard = !localPage && !!saidBefore && anchors.some((a) => sameHash(a, TESTNET4_ANCHOR) || sameHash(a, BITCOIN_MAINNET_GENESIS)) && !anchors.some((a) => sameHash(a, REGTEST_GENESIS));
  const knownAt = providers.map((p) => !!(p && known.has(knownKey(p.tag))));
  const read = async (p, signal, onProgress, at) => {
    if (!from || !p.delta) return { headers: await p(ask, { signal, onProgress }), delta: false };
    let got;
    try { got = await p(ask, { signal, from, onProgress }); } catch (e) {
      // 400, or a door before the seat that knows only the plain address: he is there, and read whole
      if (e && e.status >= 400 && e.status < 500 && !signal.aborted) {
        heard.add(at); return staged ? UNLINKED : { headers: await p(ask, { signal, onProgress }), delta: false, whole: 'the seat does not read from=' };
      }
      throw e;
    }
    if (got.fromHeight !== from) return { headers: got, delta: false };   // an older seat: its whole chain
    if (got.length && sameHash(previousHashOf(got[0]), below)) return { headers: base.slice(0, from).concat(got), delta: base === PROVEN };
    if (staged) { newest[at] = tips(got); return UNLINKED; }
    return { headers: await p(ask, { signal, onProgress }), delta: false, whole: got.length ? 'its new headers do not link onto the proven chain' : 'it holds nothing past the proven chain' };
  };
  /** One seat's chain, looked at by itself: its links and work, and that it holds the anchor. */
  const walks = keep && walkedKept.has(keep) ? [walkedKept.get(keep)] : [];
  const judged = (at, headers, delta) => {
    const seen = walkHeaders(headers, walks);
    if (!seen.ok) return { at, ok: false, why: seen.why };
    const { hashes } = seen;
    // Checked per source, not only on the winner: a chain that does not hold
    // the anchor is not an inferior answer to the question, it is an answer
    // to a different one, and it must not be weighed at all.
    const held = anchors.find((a) => hashes.includes(toHex(a)));
    if (!held)
      return { at, ok: false, why: `this chain does not contain ${anchors.map(toHex).join(' or ')}, the block this client is anchored to`
        + ` (it answered ${headers.length} headers, tip ${hashes[hashes.length - 1]})` };
    return { at, ok: true, headers: seen.objects, work: seen.work, hashes, anchor: held, delta, walk: seen };
  };

  const answers = new Array(providers.length), all = providers.map((_, i) => i);
  // since when enough seats agree, and so until when the rest are waited for; null: not yet
  let cutAt = null, many = false, agree = 0; const waiting = new Set(), newest = {}, heard = new Set();   // `newest`: what a seat showed that stands on no chain read so far; `heard`: those that sent anything
  const cut = (at) => { if (cutAt === null || at < cutAt) { cutAt = at; for (const f of [...waiting]) f(); } };
  // NOT HELD FOR A DEAD SEAT (kanban #6928, measured 2026-12-23: one seat in a restart held a draw exactly these 10 s): once more than half of the sources ASKED hold
  // one chain in common, no other answer can take a block of it away - a block needs that very majority (needAsked, kanban #4628) - so the rest get HEADERS_GRACE_MS and
  // then count as silent. In common up to the newest block heard of: a source some blocks behind makes no majority for the blocks it lacks, and a late one could still make it (critic of
  // #6928: a chain cut at the slowest seat's tip). Short of that the rest have REST_MS or FEW_REST_MS where the seats are asked for their newest headers alone; elsewhere every source is waited for
  const common = () => {
    const ok = answers.filter((a) => a && a.ok), most = Math.max(0, ...ok.map((a) => a.hashes.length));
    return ok.some((a) => { if (a.hashes.length < most - TIP_LAG_BLOCKS) return false; const tip = a.hashes[a.hashes.length - 1]; return ok.filter((b) => b.hashes[a.hashes.length - 1] === tip || b.hashes.includes(tip)).length * 2 > providers.length; });
  };
  let sure = false, heardKnown = false;
  const why = {};
  const knownOk = () => answers.some((a) => a && a.ok && knownAt[a.at]);
  // (kanban #7064) WHOSE ANSWER LETS THE WAIT FOR THE OTHER KNOWN ONES END: a built-in node's that holds the chain being taken (more of the answers
  // stand with it than with any chain it contradicts); a kept node's only once EVERY built-in node was asked and has failed or run into its limit, and none
  // has shown a header in this whole read (`builtInSaid`: the turns before) - what this page kept is no reason to stop waiting for what it was built with
  const builtInFailed = () => builtAt.every((b, i) => !b || (!newest[i] && (!!why[i] || (answers[i] && answers[i] !== UNLINKED && !answers[i].ok))));
  // every built-in node of this turn failed and others are left: nothing can be taken here, the next turn asks those (committee.js)
  const lost = () => guard && !!saidBefore && unasked > 0 && !builtInSaid.size && builtAt.some(Boolean) && builtInFailed();
  const confirmed = () => {
    const sound = answers.filter((a) => a && a.ok), own = sound.filter((a) => builtAt[a.at]);
    if (!own.length) return knownOk() && !unasked && !builtInSaid.size && builtInFailed();
    const withIt = (a) => sound.filter((b) => !contradict(a, b)).length;
    return own.some((a) => { const n = withIt(a); return sound.every((b) => !contradict(a, b) || withIt(b) < n); });
  };
  // until when a source is waited for; null: its whole time limit
  const waitUntil = (isKnown) => (lost() ? 0 : guard && isKnown && !confirmed() ? null : cutAt);
  const agreedEnough = () => {
    // (kanban #7064) once confirmed, the waits below may end the others; an answer that makes another chain the one being taken takes that back
    if (lost()) { for (const f of [...waiting]) f(); return; }
    if (guard && confirmed() !== heardKnown) { heardKnown = !heardKnown; for (const f of [...waiting]) f(); }
    if (!sure && common()) { sure = many = true; cut(Date.now() + HEADERS_GRACE_MS); }
    if (!staged || many) return;
    const sound = answers.filter((a) => a && a.ok).map((a) => ({ of: new Set(a.hashes), at: a.hashes[a.hashes.length - 1 - (a.hashes.length > TIP_SPLIT_BLOCKS + 1 ? TIP_SPLIT_BLOCKS : 0)] }));
    agree = Math.max(0, ...sound.map((a) => sound.filter((b) => a.of.has(b.at)).length));
    if (agree < least) return;
    const half = agree > providers.length / 2, at = Date.now() + Math.min(half ? REST_MS : FEW_REST_MS, half ? timeoutMs / 3 : timeoutMs);
    if (half) many = true;
    cut(at);
  };
  const askOne = async (p, at) => {
    let timer, rest, resting;
    try {
      // A provider that never answers must not stop the ones that did. The
      // timer is cleared and unreferenced either way, or a client that got its
      // chain would sit waiting for a source it no longer needs.
      // The read is aborted, not merely abandoned: a provider that never
      // answers would otherwise hold a socket open for the rest of the run.
      const stop = new AbortController();
      // kanban #5373: the wait is re-armed at every sign of progress, up to HEADER_READ_CAP_MS from the ask
      const started = Date.now();
      let arm = () => {}, moving = false;
      const late = new Promise((_, no) => {
        arm = (ms) => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            stop.abort();
            no(new Error(moving ? `no whole chain in ${Date.now() - started} ms (it stopped arriving or took too long)` : `no answer in ${timeoutMs} ms`));
          }, ms);
          if (timer.unref) timer.unref();
        };
        arm(timeoutMs);
        // enough others agree meanwhile (REST_MS)
        // a known node is not cut off while the chain is not confirmed (waitUntil, kanban #7064): it has the whole time limit
        rest = () => { const until = waitUntil(knownAt[at]); clearTimeout(resting); if (until !== null) { const t = setTimeout(() => { stop.abort(); no(new Error(NOT_WAITED)); }, Math.max(0, until - Date.now())); if (t.unref) t.unref(); resting = t; } };
        waiting.add(rest); rest();
      });
      const onProgress = () => { moving = true; heard.add(at); arm(Math.max(0, Math.min(timeoutMs, started + Math.max(timeoutMs, HEADER_READ_CAP_MS) - Date.now()))); };
      const got = await Promise.race([
        Promise.resolve().then(() => read(p, stop.signal, onProgress, at)),
        late,
      ]);
      return got === UNLINKED ? UNLINKED : judged(at, got.headers, got.delta);
    } catch (e) {
      return { at, ok: false, why: causeOf(e) };
    } finally { clearTimeout(timer); clearTimeout(resting); waiting.delete(rest); }
  };
  if (!staged) await Promise.all(providers.map(async (p, i) => { answers[i] = await askOne(p, i); agreedEnough(); }));
  else {
    const good = () => answers.filter((a) => a && a !== UNLINKED && a.ok).length;
    for (let left = all; left.length;) {
      if (from) {
        // the others by their newest headers; while too few have answered and the page still wants the chain, the silent ones again
        const get = (list) => Promise.all(list.map(async (i) => { answers[i] = await askOne(providers[i], i); agreedEnough(); }));
        await get(left);
        for (let no; (no = left.filter((i) => answers[i] !== UNLINKED && !answers[i].ok)).length && good() < least && Date.now() < wantedUntil && !(saidBefore && unasked);) {
          await new Promise((r) => setTimeout(r, 1000)); await get(no);
        }
        left = left.filter((i) => answers[i] === UNLINKED);
        if (!left.length) break;
      }
      const one = await wholeFromOne(providers, left, { ask, timeoutMs, why, needed: good() < least, cutAt: () => waitUntil(left.some((i) => knownAt[i])) });
      if (!one) { for (const i of left) answers[i] = { at: i, ok: false, why: why[i] || `no answer in ${timeoutMs} ms` }; break; }
      answers[one.at] = judged(one.at, one.headers, false); agreedEnough(); left = left.filter((i) => i !== one.at);
      against(answers[one.at].ok ? one.headers : null);
    }
  }

  // what the built-in nodes answered, for the later turns of this read (kanban #7064): their chain, or null: headers of theirs were seen, the chain was not
  for (const [i, a] of answers.entries()) if (builtAt[i] && (a.ok || (newest[i] && !builtInSaid.has(providers[i].tag)))) builtInSaid.set(providers[i].tag, a.ok ? a.headers : null);

  // cut short with no more than half of them agreeing (FEW_REST_MS): as many left out on one other chain are no silence
  if (staged && !many && agree >= least) {
    const left = answers.filter((a) => !a.ok && a.why === NOT_WAITED), told = (a) => newest[a.at] && newest[a.at].length, out = left.filter(told).map((a) => newest[a.at]);
    // who was still sending his newest headers, or holds none that high (their chain is the shorter one), may stand anywhere: he counts against too
    const against = Math.max(0, ...out.map((x) => out.filter((y) => y.some((h) => x.includes(h))).length)) + left.filter((a) => !told(a) && (newest[a.at] || heard.has(a.at))).length;
    if (against >= agree) return { ok: false, why: `${agree} of ${providers.length} providers agree on a chain and ${against} may stand on another one: neither is taken`, refused: answers.filter((a) => !a.ok).map((a) => `provider ${a.at}: ${a.why}`).join('; ') };
  }

  const good = answers.filter((a) => a.ok);
  const bad = answers.filter((a) => !a.ok);
  if (good.length < least) {
    const said = bad.map((b) => `provider ${b.at}: ${b.why}`).join('; ');
    return {
      ok: false,
      why: (guard && !knownOk() ? `${UNCONFIRMED}: ` : '') + `only ${good.length} of ${providers.length} providers gave a chain, `
        + `which is fewer than the ${least} it takes to weigh one against another`,
      refused: said,
    };
  }

  // Most work wins - Bitcoin's rule, not a vote - and then every other answer
  // has to be a part of that one. A source whose headers are all in the best
  // chain has merely left some out, which is the case this design expects; a
  // source holding a block the best chain does not have is a fork, and there
  // is no honest way to choose between them here.
  // THE MOST-WORK SOURCE ALONE DOES NOT DECIDE WHO FORKS (kanban #2042, refute of #1529/#1713/#1908): one seat forking one
  // block below the honest tip with 13+ headers of its own (on testnet4 that needs only one minimum-difficulty block's work, on
  // regtest nothing) outweighed the honest chain, and #1713's depth rule then set all three honest answers aside as forks of
  // it: agreed 1 < 2, "no chain" for every join that picked that seat - #1529's effect from the other side. The chain is now the
  // heaviest one that `need` sources agree on: the answers are tried as the most-work chain in order of work, and one that too
  // few others agree with is set aside by name. With no answer that enough sources agree on, the read is refused with the
  // heaviest one's reason, as before - two sources that fork are still two of whom one is lying.
  const order = good.map((a, k) => [a, k]).sort((x, y) => (y[0].work > x[0].work ? 1 : y[0].work < x[0].work ? -1 : x[1] - y[1]))
    .map(([a]) => a);
  // A HEAVIER TIP SPLIT IS NOT THE FRAME WHEN ENOUGH SOURCES HOLD MORE (kanban #4551, audit #4535 wf20-d0-reorg-client-1): one seat
  // re-mining the honest chain's last k <= TIP_SPLIT_BLOCKS blocks with a little more work was weighed first, every honest answer read
  // as a tip split of it, and the agreed chain stopped at the fork point - 40 headers three honest seats hold became 30. A frame that
  // has to be cut back to a split no longer wins outright: the lighter answers are weighed too, and the longest chain that `need`
  // sources hold is taken (on a tie the heavier frame stays). Every block either keeps is held by more than half of the sources, so
  // the two can only differ in how far that agreement reaches.
  let firstWhy = null;
  let cutBest = null;
  const tried = [];
  for (const best of order) {
    if (tried.some((o) => o.hashes.length === best.hashes.length && o.hashes.every((h, k) => h === best.hashes[k]))) continue;
    tried.push(best);
    const seen = weigh(best);
    // a heavier answer that forks off this chain is already in `refused` by name, with the block it does not share
    if (seen.ok) {
      if (!seen.result.split) return done(cutBest && cutBest.headers.length >= seen.result.headers.length ? cutBest : seen.result);
      if (!cutBest || seen.result.headers.length > cutBest.headers.length) cutBest = seen.result;
      continue;
    }
    if (!firstWhy) firstWhy = seen.why;
  }
  if (cutBest) return done(cutBest);
  return { ok: false, why: firstWhy };

  // kanban #5378: how many answers were delta reads, and the agreed chain kept for the next read
  function done(result) {
    const out = { ...result, deltaReads: good.filter((a) => a.delta).length, ...(heldFrom ? { [heldFrom]: true } : {}) };
    if (keep) {
      const from = good.find((a) => a.at === out.from);
      if (from) walkedKept.set(keep, cutWalk(from.walk, out.headers.length));
      keepAgreedChain(keep, out);
    }
    return out;
  }
  function weigh(best) {
    const inBest = new Set(best.hashes);

    // A SPLIT AT THE TIP IS NOT A FORK TO REFUSE (the owner's testnet4, measured 2026-10-14 ~10:00Z: the test host's bitcoind and the
    // the test host's stood at one height and one chainwork on two branches six blocks long - testnet4's minimum-difficulty blocks tie
    // often - and every committee this client built from all 14 seats' headers was refused, "providers 0 and 1 do not agree").
    // A provider whose chain leaves the most-work one only in its last TIP_SPLIT_BLOCKS blocks still agrees on everything below,
    // and the chain answered stops at the last block every provider shares: a round's census and beacon are taken at least six
    // blocks deep, so nothing a client decides sits in the split. A provider that leaves it deeper is a fork, refused as before.
    const bestAt = new Map(best.hashes.map((h, i) => [h, i]));
    let cut = best.hashes.length;
    // ONE FORKING SOURCE IS DROPPED, NOT OBEYED (kanban #1529): a seat answering the real chain cut 13 blocks below the tip plus
    // headers of its own - mined at the easiest target it claims, so free - refused every join that picked it, although the other
    // three sources agreed on the chain with the most work. A source that forks off the most-work chain deeper than a tip split is
    // now set aside by name, and the chain stands only while at least `least` sources (and never fewer than two, the most-work one
    // among them) still agree on it; with fewer the fork is refused as before: two sources that fork are two of whom one is lying.
    const forked = [];
    const splits = [];
    const lags = [];
    const denied = [];   // kanban #4628: how many of the most-work chain's blocks each forking source still holds
    let firstFork = null;
    for (const a of good) {
      // ANSWERS ABOUT DIFFERENT PARTS OF THE CHAIN used to be told apart from a
      // fork here, and that branch is gone rather than left unreachable: every
      // chain that gets this far contains the anchor, so any two of them share
      // at least that block, and no test or mutant could ever reach it again. A
      // provider whose range does not reach the anchor is refused earlier, by
      // name, which is the same fact said in the right place.
      const i = a.hashes.findIndex((h) => !inBest.has(h));
      // A SHORTER ANSWER IS AGREEMENT ONLY AS FAR AS IT GOES (kanban #1908, refute of #1529/#1713): headers claim their own target,
      // so one seat could answer the honest chain plus any number of free headers on top of the honest tip, outweigh it, and have
      // the three honest answers counted as omission - the agreed chain was then 76 headers of which 36 only that seat held, the
      // round's beacon and any bond depth its to choose. A source holding a part of the most-work chain counts as holding it up to
      // its own last block, like a tip split there, so the cut below stops where `need` sources still hold every block.
      if (i < 0) {
        const last = bestAt.get(a.hashes[a.hashes.length - 1]) + 1;
        if (last < best.hashes.length) lags.push(last);
        continue;
      }
      const stray = a.hashes[i];
      const shared = i > 0 ? bestAt.get(a.hashes[i - 1]) : undefined;
      // A TIP SPLIT SITS AT THE TIP OF BOTH CHAINS (kanban #1713, #1777, refute of #1529): it was taken from the forking source's
      // side alone, so one seat answering the honest chain up to block 10 plus 12 headers of its own was a "tip split" wherever it
      // sat, and cut the chain three honest seats agree on to 11 headers - below the census and the bonds. The split must also leave
      // at most TIP_SPLIT_BLOCKS blocks of the most-work chain out; deeper, the source is set aside as a fork.
      if (a.hashes.length - i > TIP_SPLIT_BLOCKS || shared === undefined
        || best.hashes.length - (shared + 1) > TIP_SPLIT_BLOCKS) {
        const why = `providers ${best.at} and ${a.at} do not agree on the chain: `
          + `${stray} is not in the one with the most work`;
        if (!firstFork) firstFork = why;
        forked.push({ at: a.at, why });
        denied.push(shared === undefined ? 0 : shared + 1);
        continue;
      }
      splits.push(shared + 1);
    }
    // A MAJORITY OF THE ANSWERING SOURCES, NOT TWO (kanban #4312, audit #4138 q93-collusion-client-1): with a fixed two, two colluding seats of
    // the four asked answered the real chain plus the same free-mined headers; the honest answers counted as lag, 4 - 2 >= 2 kept every block,
    // and the page's beacon was a header no honest source held. Every block of the agreed chain is now held by more than half of the sources
    // that answered (at least `least`, never fewer than two)
    const need = Math.max(least, 2, Math.floor(good.length / 2) + 1);
    const agree = good.length - forked.length;
    if (forked.length && agree < need) return { ok: false, why: firstFork };
    // ONE SOURCE NEVER SHORTENS THE CHAIN THE OTHERS SHARE (kanban #1713, #1777): the chain is cut only as far as it takes for
    // `need` sources to agree on every block it holds - the longest length at which at most agree - need of the tip splits leave
    // it. Two sources split at the tip still stop at the last block both hold; one splitting source among three that agree on
    // the whole chain cuts nothing.
    // (a split source holds the most-work chain's first `s` blocks; at a length L it disagrees when s < L)
    // A BLOCK AN ANSWERING SOURCE DOES NOT HOLD NEEDS A MAJORITY OF THE SOURCES ASKED (kanban #4628, audit #4535 wf20-d0-collusion-client-1):
    // #4312's majority counted only the sources that answered, so with one honest seat of the four silent (a restart the attacker times, an
    // update, load) two colluders were 2 of 3: they held every block, the one honest answer counted as lag, and their free-mined headers were
    // the agreed tip again. A block every answering source holds still needs only `need` (two must agree, two may be slow); a block some
    // answering source stops below, splits off or forks from now needs more than half of all sources asked - silence is never a vote for it.
    const needAsked = Math.max(need, Math.floor(providers.length / 2) + 1);
    const held = [...splits, ...lags];
    const short = [...held, ...denied];
    for (const at of [best.hashes.length, ...[...held, ...denied].sort((x, y) => y - x)]) {
      cut = at;
      const holders = good.length - short.filter((s) => s < at).length;
      if (agree - held.filter((s) => s < at).length >= need && (holders === good.length || holders >= needAsked)) break;
    }
    if (cut === 0) return { ok: false, why: firstFork || 'no block of the chain with the most work is held by enough of the sources asked' };
    // ONE BLOCK OF LAG STILL PASSES (kanban #1908): a source one block behind is every day, and with two sources the chain would
    // otherwise always stop a block short. Only past blocks no agreeing source contradicts (no tip split at or below the cut), at
    // most TIP_LAG_BLOCKS, and each no easier to mine than the easiest block the sources agree on - free headers do not pass.
    if (cut > 0 && cut < best.hashes.length && !splits.some((s) => s <= cut)) {
      let easiest = 0n;
      for (const h of best.headers.slice(0, cut)) { const t = targetOf(h); if (t > easiest) easiest = t; }
      const stop = Math.min(best.hashes.length, cut + TIP_LAG_BLOCKS);
      while (cut < stop && targetOf(best.headers[cut]) <= easiest) cut++;
    }

    // A NODE THE PAGE KNOWS HOLDS IT (kanban #7064): who only a link names is no witness, however many. Behind or split at the tip a known node
    // cuts the chain as far as it holds it (one block of lag passes, as above). Where known nodes fork deeper than a tip split, MORE known nodes
    // must hold the taken chain than contradict it - one faulty known node stops nobody, one for and one against is refused.
    // ONCE A BUILT-IN NODE HAS ANSWERED IN THIS READ, IN WHATEVER TURN, OR WHILE ONE IS LEFT UNASKED, ONLY THE BUILT-IN ONES COUNT HERE: a kept one can be the node of the stranger
    // who wrote the link, and enough of them would outvote the built-in ones
    if (guard) {
      const counts = builtInSaid.size || unasked ? builtAt : knownAt;
      const holds = good.filter((a) => counts[a.at] && !forked.some((f) => f.at === a.at)).map((a) => {
        const i = a.hashes.findIndex((h) => !inBest.has(h));
        return i < 0 ? bestAt.get(a.hashes[a.hashes.length - 1]) + 1 + TIP_LAG_BLOCKS : i > 0 ? bestAt.get(a.hashes[i - 1]) + 1 : 0;
      }).sort((x, y) => y - x);
      const against = forked.filter((f) => counts[f.at]);
      // the chain goes only as far as one more known node holds it than contradict it
      const held = holds[against.length] || 0;
      if (!held) return { ok: false, why: against.length ? against[0].why : UNCONFIRMED };
      cut = Math.min(cut, held);
    }
    // the few built-in nodes asked hold less than others showed: the ones left are asked too (committee.js), this turn takes no more than these hold.
    // NOT the longer chain at their word: a header claims its own target, so a stranger adds blocks at the honest tip for nothing
    const cutShort = guard && unasked > 0 && best.hashes.length - cut > TIP_LAG_BLOCKS;

    return { ok: true, result: {
      ok: true,
      ...(cut < best.hashes.length ? { split: best.hashes.length - cut } : {}),
      ...(cutShort ? { short: true } : {}),
      headers: best.headers.slice(0, cut),
      anchor: best.anchor,
      work: best.work,
      from: best.at,
      agreed: good.length - forked.length,
      refused: [...bad, ...forked].map((b) => `provider ${b.at}: ${b.why}`),
    } };
  }
}

/**
 * THE CHAIN FROM A FEW SOURCES, NOT FROM EVERY SEAT (2026-10-16 ~10:58Z: "Lower the amount of concurrent
 * connections and network load"; measured 11:29Z on preview UI 153, Unity's PLAY tapped: "no chain: only 0 of 14 providers gave a
 * chain ... provider 0: no answer in 10000 ms" two seconds before the round's start). Every PLAY read /headers from all 14 seats at
 * once - 218800 bytes each, about 3 MB; curl from the test host took 1.6-5.3 s for the fourteen together, and a busy tab took more
 * than 10 s for every one; and building a round's committee read them again from every seat (committee.js: "0 of 14 providers
 * gave a chain", measured on preview UI 159). HEADER_SOURCES_ASKED distinct sources, picked at random so no seat carries every page: two must agree
 * (PROVIDERS_NEEDED), and two may be slow.
 */
export const HEADER_SOURCES_ASKED = 4;
// one source per seat: the origin and the first path segment (join.js sourceKey) - the seats behind one public host differ by path
// (kanban #7064) however an address spells it: wss as https, the host with or without its closing dot
export const headerSourceKey = (u) => { try { const x = new URL(String(u).replace(/^ws(s?):/i, 'http$1:')); const head = x.pathname.split('/').filter(Boolean)[0] || '', at = x.origin.replace(/\.(?=(:\d+)?$)/, ''); return head ? `${at}/${head}` : at; } catch { return null; } };
/** kanban #4708: tunnel services whose names change at every restart - never a stable header source. */
export const QUICK_TUNNEL = /(^|\.)(trycloudflare\.com|ngrok-free\.(app|dev)|ngrok\.(io|app|dev)|pinggy\.(net|link|online)|lhr\.life|loca\.lt|serveo\.net|localhost\.run)$/;
const originKey = (u) => { try { return new URL(String(u).replace(/^wss?:/i, 'https:')).origin.toLowerCase(); } catch { return ''; } };
let preferredSources = new Set();
/** kanban #4708: the addresses a page verified a node key at - asked first for headers. Replaces the earlier list. */
export function preferHeaderSources(list) { preferredSources = new Set((list || []).map((x) => originKey(typeof x === 'string' ? x : x && x.endpoint)).filter(Boolean)); return preferredSources.size; }
/**
 * THE NODES THIS PAGE KNOWS (kanban #7064): the hints it was built with, known from the start (no call needed: a hosted game, the item shop,
 * the wallet page), and the nodes a page kept after a census a known node confirmed, added by setKnownSources - never a link's. Known is the
 * source (origin and first path segment) of an https/wss address, however a link spells it. `local`: a local page (a devnet of its own),
 * where the rule is off.
 */
export const UNCONFIRMED = 'no node this page knows confirmed the chain';
export const KNOWN_SOURCES_ASKED = 2;
const knownKey = (u) => { try { const x = new URL(String(u).replace(/^wss:/i, 'https:')); return x.protocol === 'https:' ? headerSourceKey(x.href) : null; } catch { return null; } };
/** source key -> an address of it: the hints, and beside them the list a page hands in (it never replaces them). */
function knownOf(list) {
  const known = new Map();
  for (const x of [...BOOTSTRAP_HINTS, ...(list || [])]) {
    const url = String((typeof x === 'string' ? x : x && x.endpoint) || '').replace(/^wss:/i, 'https:'), k = knownKey(url);
    if (k && !known.has(k)) known.set(k, url);
  }
  return known;
}
let known = knownOf([]), localPage = false;
export function setKnownSources(list, { local = false } = {}) {
  known = knownOf(list);
  localPage = !!local;
  return known.size;
}
export const isKnownSource = (u) => known.has(knownKey(u));
// built in: the hints this page was built with, however an address spells them - never a kept or a link's node (kanban #7064)
const builtInKeys = new Set(BOOTSTRAP_HINTS.map((h) => knownKey(h.endpoint)).filter(Boolean));
export const isBuiltIn = (u) => builtInKeys.has(knownKey(u));
/** The built-in nodes not in `asked` (source keys), as addresses; none where headerSources adds none (a local page, a list of plain http addresses). */
export function builtInUnasked(urls, asked) {
  if (localPage || ((urls || []).length && urls.every((u) => knownKey(u) === null))) return [];
  return [...known].filter(([k]) => builtInKeys.has(k) && !asked.has(k)).map(([, u]) => u);
}
export function headerSources(urls, { n = HEADER_SOURCES_ASKED, random = Math.random, prefer = preferredSources, withKnown = true } = {}) {
  const bySource = new Map();
  for (const u of urls || []) { const k = headerSourceKey(u); if (k && !bySource.has(k)) bySource.set(k, withKnown && isBuiltIn(u) ? known.get(k) || u : u); }
  const all = [...bySource.values()];
  for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
  // A NODE AT A STABLE ADDRESS FIRST (kanban #4708, live 2026-12-12: the four drawn from 59 were all quick tunnels that no longer resolve -
  // "only 0 of 4 providers gave a chain"): a quick tunnel (*.trycloudflare.com, a new name at every restart) is drawn only to make up the count
  // ... and (live again 06:0xZ: "not asked: a private address" for three of four) a private or local address (10/8, 172.16/12, 192.168/16,
  // 127/8, ::1, localhost, a tailnet *.ts.net name) only after the public ones: a public page cannot ask them, a local page still can
  const host = (u) => { try { return new URL(String(u).replace(/^wss?:/i, 'https:')).hostname.toLowerCase(); } catch { return ''; } };
  const quick = (u) => QUICK_TUNNEL.test(host(u));
  const privateish = (u) => { const h = host(u).replace(/^\[|\]$/g, ''); return !h || h === 'localhost' || h === '::1' || /(^|\.)ts\.net$/.test(h)
    || /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h); };
  // kanban #4708 (owner's playtest 2026-12-12 ~09:53 local, measured after: "only 0 of 4 providers gave a chain; the other 41 seat(s): only 1 of
  // 41") - the four drawn were dead tunnels at public names (ngrok, pinggy, lhr.life), and the seats came only in the rest, all at once, each
  // aborted at 10 s. Quick tunnels of every kind and private/tailnet names are left out whenever two other sources are there (a devnet of
  // local nodes keeps them), and the addresses this page verified a node key at (preferHeaderSources: the login page's list, the node the page
  // runs on) come first.
  const rank = (u) => (prefer.has(originKey(u)) ? 0 : privateish(u) ? 3 : quick(u) ? 2 : 1);
  const usable = all.filter((u) => rank(u) < 2);
  const ordered = usable.length >= 2 ? [0, 1].flatMap((r) => usable.filter((u) => rank(u) === r)) : [0, 1, 2, 3].flatMap((r) => all.filter((u) => rank(u) === r));
  const picked = ordered.slice(0, Math.max(2, n));
  // AT LEAST TWO BUILT-IN ONES ARE ALWAYS ASKED, WHATEVER THE LIST SAYS (kanban #7064); not for a devnet's list of plain http addresses. A kept node
  // does not count: what this page kept came from a census, and a link naming two kept ones must not leave the built-in ones unasked
  if (!withKnown || localPage || (all.length && all.every((u) => knownKey(u) === null))) return picked;
  const has = new Set(picked.map(headerSourceKey));
  const more = [...known].filter(([k]) => builtInKeys.has(k) && !has.has(k)).map(([, u]) => [random(), u]).sort((x, y) => x[0] - y[0]).map(([, u]) => u);
  // a full draw gives up places from its end: a stranger's first, then a kept node's
  const lastOf = (is) => { for (let i = picked.length - 1; i >= 0; i--) if (is(picked[i])) return i; return -1; };
  for (let have = picked.filter(isBuiltIn).length; have < KNOWN_SOURCES_ASKED && more.length; have++) {
    if (picked.length < n) { picked.push(more.shift()); continue; }
    let i = lastOf((u) => !isKnownSource(u));
    if (i < 0) i = lastOf((u) => !isBuiltIn(u));
    if (i < 0) break;
    picked[i] = more.shift();
  }
  return picked;
}
