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
import { chainWork, blockHashOf, targetOf, workOf, previousHashOf } from '../../arena-protocol/src/chain.js';
import { HEADER_BYTES } from '../../arena-protocol/src/chain.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { readWithOneRetry } from './reread.js';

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
export async function headersOverHttp(url, { fetcher = fetch, signal, maxHeaders = 100000, from, onProgress } = {}) {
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
}
export function keptAgreedChain(key, { nowMs = Date.now(), maxAgeMs = AGREED_KEPT_MS } = {}) {
  const had = key ? agreedKept.get(key) : null;
  return had && nowMs - had.at < maxAgeMs ? { at: had.at, chain: had.chain } : null;
}
/** for tests: forget every kept chain */
export function forgetAgreedChains() { agreedKept.clear(); walkedKept.clear(); }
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
export async function agreedChain(providers, { least = 2, timeoutMs = 10000, ask, anchor, proven, keep, back = DELTA_BACK_BLOCKS } = {}) {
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
  const from = base && base.length > back + 1 ? base.length - back : 0;
  const below = from ? blockHashOf(base[from - 1]) : null;
  const sameBytes = (x, y) => x.length === y.length && x.every((v, k) => v === y[k]);
  // kanban #5373: `onProgress` goes to every read, so the wait runs from the last byte of whichever read is under way
  const read = async (p, signal, onProgress) => {
    if (!from || !p.delta) return { headers: await p(ask, { signal, onProgress }), delta: false };
    let got;
    try { got = await p(ask, { signal, from, onProgress }); } catch (e) {
      if (e && e.status === 400 && !signal.aborted) return { headers: await p(ask, { signal, onProgress }), delta: false, whole: 'the seat does not read from=' };
      throw e;
    }
    if (got.fromHeight !== from) return { headers: got, delta: false };   // an older seat: its whole chain
    if (got.length && sameBytes(previousHashOf(got[0]), below)) return { headers: base.slice(0, from).concat(got), delta: true };
    return { headers: await p(ask, { signal, onProgress }), delta: false, whole: got.length ? 'its new headers do not link onto the proven chain' : 'it holds nothing past the proven chain' };
  };

  const walks = keep && walkedKept.has(keep) ? [walkedKept.get(keep)] : [];
  const answers = await Promise.all(providers.map(async (p, at) => {
    let timer;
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
      });
      const onProgress = () => { moving = true; arm(Math.max(0, Math.min(timeoutMs, started + Math.max(timeoutMs, HEADER_READ_CAP_MS) - Date.now()))); };
      const { headers, delta } = await Promise.race([
        Promise.resolve().then(() => read(p, stop.signal, onProgress)),
        late,
      ]);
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
    } catch (e) {
      // THE CAUSE, NOT ONLY "fetch failed" (M3.3-27): Node's fetch puts the
      // socket's own words - a reset, a closed keep-alive - in `cause`.
      const cause = e.cause ? `: ${[e.cause.code, e.cause.message].filter(Boolean).join(' ')}` : '';
      return { at, ok: false, why: `${e.message}${cause}` };
    } finally { clearTimeout(timer); }
  }));

  const good = answers.filter((a) => a.ok);
  const bad = answers.filter((a) => !a.ok);
  if (good.length < least) {
    const said = bad.map((b) => `provider ${b.at}: ${b.why}`).join('; ');
    return {
      ok: false,
      why: `only ${good.length} of ${providers.length} providers gave a chain, `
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
    const out = { ...result, deltaReads: good.filter((a) => a.delta).length };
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

    return { ok: true, result: {
      ok: true,
      ...(cut < best.hashes.length ? { split: best.hashes.length - cut } : {}),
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
const headerSourceKey = (u) => { try { const x = new URL(u); const head = x.pathname.split('/').filter(Boolean)[0] || ''; return head ? `${x.origin}/${head}` : x.origin; } catch { return null; } };
/** kanban #4708: tunnel services whose names change at every restart - never a stable header source. */
export const QUICK_TUNNEL = /(^|\.)(trycloudflare\.com|ngrok-free\.(app|dev)|ngrok\.(io|app|dev)|pinggy\.(net|link|online)|lhr\.life|loca\.lt|serveo\.net|localhost\.run)$/;
const originKey = (u) => { try { return new URL(String(u).replace(/^wss?:/i, 'https:')).origin.toLowerCase(); } catch { return ''; } };
let preferredSources = new Set();
/** kanban #4708: the addresses a page verified a node key at - asked first for headers. Replaces the earlier list. */
export function preferHeaderSources(list) { preferredSources = new Set((list || []).map((x) => originKey(typeof x === 'string' ? x : x && x.endpoint)).filter(Boolean)); return preferredSources.size; }
export function headerSources(urls, { n = HEADER_SOURCES_ASKED, random = Math.random, prefer = preferredSources } = {}) {
  const bySource = new Map();
  for (const u of urls || []) { const k = headerSourceKey(u); if (k && !bySource.has(k)) bySource.set(k, u); }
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
  return ordered.slice(0, Math.max(2, n));
}
