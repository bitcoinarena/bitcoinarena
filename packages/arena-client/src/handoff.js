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
// key) - and stands READY (kanban #3979, §25B.5): its signed GET /hosting/ready for this round, under the drawn key, for a client of the round's
// manifest, within 2 s - hosts. A rank that fails either sends the page to the next, on through the committee.
//
// THE FAILOVER (kanban #3979, §25B.5): before navigating, the page keeps the handoff in the TAB's storage (sessionStorage: the tab's own, gone with
// the tab, never shared with another tab or origin). Back on the login page without ?returned (the back button, or the page opened again in that
// tab) while the round runs, it sends the player to the next rank at once and says "Hoster <id> did not answer; now hosted by <id>". A hosted
// client that needs its hoster again (an asset, a reload) and gets no answer in 3 s goes from that node's address straight to the next rank's
// /play/<round> with the same handoff (handoffHosterFetch / handoffFailover) - the handoff's committee is in rank order, so the client needs
// no draw. NO STORM (#3912-#3915): every ask of /hosting/ready is one per origin at a time, at most HANDOFF_ASKS_PER_MIN a minute, and an
// origin that failed is not asked again for HANDOFF_FAIL_KEEP_MS; nothing retries by itself - a pick is made on the player's go, on his way
// back, or once by a hosted client that lost its hoster.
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
import { listingOf } from '../../arena-protocol/src/game-registry.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { RESULT_TYPE } from '../../arena-protocol/src/manifest.js';
import { hostingOriginOf } from '../../arena-protocol/src/hosting-origin.js';
import { checkHostingReady } from '../../arena-protocol/src/hosting.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { provenKeyAt } from './seat-identity.js';
import { dayGameOf, dayEntriesOpenMs } from './day-entry.js';
import { STAKE_ELSEWHERE, refusalParts } from './stakes.js';
import { isLateJoinRound, lateJoinLastEntryMs } from './late-join.js';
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

/**
 * WHETHER A GAME'S ENTRY IS CHOSEN IN THE GAME (kanban #3981; #3978 ruling 12083 (3), ruling 12093): a head-to-head game's entry carries the
 * commit of a move made in the game (§17A), a market's the side picked in it (§0A.7a) - so the page hands the player over "looking" (no entry
 * yet) and makes the entry on the hosted client's stake request. Read from the game's signed manifest - its result type - never from its
 * category, which is a label and never a rule. Any other game is entered here before the handoff (§25B.4).
 */
export function handoffEntersInGame(manifest) {
  const t = manifest && Number(manifest.resultType);
  return t === RESULT_TYPE.HEAD_TO_HEAD || t === RESULT_TYPE.ATTESTED;
}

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

/** §25B.5: an answer of a hoster later than 2 s sends the page to the next rank. */
export const HANDOFF_PROBE_MS = 2000;
/** §25B.5: a hosted client that needs its hoster again and has no answer within 3 s goes to the next rank. */
export const HANDOFF_HOSTER_GONE_MS = 3000;
/** NO STORM (kanban #3979, #3912-#3915): asks of one origin's /hosting/ready from this page in a minute, at most; one at a time. */
export const HANDOFF_ASKS_PER_MIN = 6;
/** An origin that failed its ask is not asked again for this long; its failure stands meanwhile. */
export const HANDOFF_FAIL_KEEP_MS = 30000;
const HANDOFF_ASKED = new Map(), HANDOFF_ASKED_MAX = 256;
/** Forget what was asked (tests; a page never needs it). */
export const handoffForgetAsks = () => HANDOFF_ASKED.clear();
const handoffNonce = () => { const n = new Uint8Array(32); globalThis.crypto.getRandomValues(n); return toHex(n); };
const handoffWithin = (p, ms, why) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(why)), ms); })]).finally(() => clearTimeout(t)); };

/**
 * IS THIS HOSTER READY (§25B.5): GET <origin>/hosting/ready?round=&nonce= within `ms` (2 s), the answer signed (arena-protocol checkHostingReady)
 * by the drawn key `node`, for this round and nonce, for one of `clients` (the manifest's client hashes; the first if none given). { ok, client }
 * or { ok: false, why }. Rate-limited per origin and round (HANDOFF_ASKS_PER_MIN); per node key asked for, one at a time and a failure kept
 * HANDOFF_FAIL_KEEP_MS (kanban #4602).
 */
export async function handoffReadyAt(origin, { round, node, clients = [], verify, fetcher = fetch, ms = HANDOFF_PROBE_MS, nowMs = Date.now(), again = false } = {}) {
  const o = hostingOriginOf(origin);
  if (!o.origin) return { ok: false, why: `that address cannot host: ${o.why}` };
  const rid = handoffHex(round, 32), key = handoffHex(node, 32);
  if (!rid || !key) return { ok: false, why: 'a ready ask names the round and the drawn node key' };
  // kanban #4602: the ask rate stays per origin and round (no storm), but the ask in flight and a kept failure are per origin, round AND the
  // node key asked for - a hostile seat that names an honest seat's address gets a failure there (signed by another key) that must not stand
  // against the honest seat's own ask ("a key whose claimed origin proves another key takes nothing from that key", #3977)
  const k = `${o.origin} ${rid}`;
  let r = HANDOFF_ASKED.get(k);
  if (!r) { if (HANDOFF_ASKED.size >= HANDOFF_ASKED_MAX) HANDOFF_ASKED.delete(HANDOFF_ASKED.keys().next().value); r = { times: [], perNode: new Map() }; HANDOFF_ASKED.set(k, r); }
  let s = r.perNode.get(key);
  if (!s) { if (r.perNode.size >= HANDOFF_ASKED_MAX) r.perNode.delete(r.perNode.keys().next().value); s = { failed: null, busy: null }; r.perNode.set(key, s); }
  if (s.busy) return s.busy;
  if (!again && s.failed && nowMs - s.failed.atMs < HANDOFF_FAIL_KEEP_MS) return { ok: false, why: `${s.failed.why} (asked ${Math.round((nowMs - s.failed.atMs) / 1000)} s ago, not asked again yet)` };
  r.times = r.times.filter((t) => nowMs - t < 60000);
  if (!again && r.times.length >= HANDOFF_ASKS_PER_MIN) return { ok: false, why: `asked ${r.times.length} times this minute: not asked again yet` };
  if (!again) r.times.push(nowMs);
  const want = (clients || []).map((c) => handoffHex(c, 32)).filter(Boolean);
  s.busy = (async () => {
    const nonce = handoffNonce();
    let a;
    try {
      a = await handoffWithin((async () => {
        const r = await fetcher(`${o.origin}/hosting/ready?round=${rid}&nonce=${nonce}`, { signal: AbortSignal.timeout(ms), cache: 'no-store' });
        if (!r || !r.ok) { let why = ''; try { const j = JSON.parse(await r.text()); why = j && j.why ? `: ${j.why}` : ''; } catch { /* no body */ } throw new Error(`answered ${r ? r.status : 'nothing'}${why}`); }
        return JSON.parse(await r.text());
      })(), ms, `no answer within ${ms / 1000} s`);
    } catch (e) { return { ok: false, why: `not ready: ${e && e.message ? e.message : e}` }; }
    const c = checkHostingReady(a, { round: rid, nonce, node: key, client: null, verify, nowSec: Math.floor(Date.now() / 1000) });
    if (!c.ok) return { ok: false, why: `not ready: ${c.why}` };
    if (want.length && !want.includes(a.client)) return { ok: false, why: `ready to serve client ${a.client.slice(0, 8)}, which this round's manifest does not name` };
    return { ok: true, client: a.client };
  })();
  try {
    const out = await s.busy;
    s.failed = out.ok || again ? null : { atMs: Date.now(), why: out.why };
    return out;
  } finally { s.busy = null; }
}

/** The last moment the first mark of an entry with `joinTick` counts at the seats (ms): the round's start + join tick + start deadline (kanban #6734). */
export const handoffStartByMs = (contract, joinTick = 0) => Number(contract.startTimeMs) + Number(msForTicks(Number(joinTick || 0) + startDeadlineOf(contract)).ms);
/** Between two passes over the ranks while an entry waits for a hoster: at most 30 asks a minute of one seat, half of what its door takes.
 * What these asks heard is not kept: after the wait a seat that is back is asked like one never asked. */
export const HANDOFF_AGAIN_MS = 2000;
/**
 * A HOSTER FOR AN ENTRY THAT IS OUT (kanban #6734): the ranks asked pass after pass (`pick()` as handoffPickHoster answers) until one stands or `untilMs`
 * is past, where a pass still under way is cut, or `gone()` says that nobody waits for it any more. Its asks are `again`: the kept failure of a seat that is back does not count. The last pick, or none.
 */
export async function handoffUntilHosted({ pick, untilMs, gone = () => false, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let got = { ok: false, why: 'no game node answered in time', passed: [] };
  while (now() < untilMs && !gone()) {
    const t0 = now(), late = sleep(untilMs - t0).then(() => null), x = await Promise.race([pick(), late]);
    if (!x) break;
    got = x; if (got.ok) return got;
    await sleep(Math.max(0, Math.min(HANDOFF_AGAIN_MS - (now() - t0), untilMs - now())));
  }
  return got;
}

/** How long a lower rank that stands waits for a higher one still being asked (kanban #5988): the scripts loaded at the tap come from rank 1. */
export const HANDOFF_RANK_GRACE_MS = 200;
/**
 * A HOSTER, THE RANKS ASKED SIDE BY SIDE (kanban #6734, #5988): one after another, seven late ones cost 2 s each. Rank 1 is asked alone for `aloneMs`, then the
 * others beside it. The best rank that stands wins: a lower one is taken at once when all above it have failed, else after HANDOFF_RANK_GRACE_MS. `pick(skip)` is
 * handoffPickHoster over all `hosters` with those node keys passed over. Answers as it does.
 */
export async function handoffPickAny({ hosters, pick, aloneMs = 0, graceMs = HANDOFF_RANK_GRACE_MS }) {
  const all = hosters || [], said = new Array(all.length).fill(null);
  if (!all.length) return { ok: false, why: 'no game node of this round is known', passed: [] };
  const best = await new Promise((done) => {
    let grace = null, rest = null, asked = false;
    const look = () => {
      const k = said.findIndex((x) => x && x.ok);
      if (k >= 0 && said.slice(0, k).every(Boolean)) { clearTimeout(grace); clearTimeout(rest); done(said[k]); } else if (k >= 0) grace = grace || setTimeout(() => { clearTimeout(rest); done(said.find((x) => x && x.ok)); }, graceMs);
      else if (said.every(Boolean)) done(null);
    };
    const ask = (i) => Promise.resolve().then(() => pick(all.filter((x) => x !== all[i]).map((x) => x.node))).catch((e) => ({ ok: false, why: String((e && e.message) || e), passed: [] })).then((x) => { said[i] = x; if (i === 0 && !x.ok) others(); look(); });
    const others = () => { if (asked) return; asked = true; clearTimeout(rest); for (let i = 1; i < all.length; i++) ask(i); };
    ask(0); if (aloneMs > 0) rest = setTimeout(others, aloneMs); else others();
  });
  return best || { ok: false, why: said[0].why, passed: said.map((x, i) => (x.passed || []).find((p) => p.node === all[i].node)).filter(Boolean) };
}
/** kanban #6734: rank 1 is asked alone this long, then the others beside it; and how long every hoster has the second time, when none gave a word the first. */
export const HANDOFF_ALONE_MS = 400, HANDOFF_LAST_MS = 5000;
/**
 * CAN NO HOSTER TAKE THIS ROUND (kanban #6734)? Asked before the stake: a seat's /hosting/ready is about the round, its draw and its client, never about an
 * entry. false as soon as one hoster is alive - ready, busy, or any other answer. 'no': each has no address of its own or answers 404 or 409 in the seat's
 * own words ({ ok: false, why }). 'dead': no word of any kind from any - the same line would have to reach one after the stake. A hoster not reached or late
 * is never a no on one try: all are asked once more, side by side, with HANDOFF_LAST_MS. An ordinary round costs one request.
 * Nothing goes into handoffReadyAt's kept answers: a failure kept there would pass over a hoster after the stake.
 */
export async function handoffNoneReady({ hosters, round, fetcher = fetch, ms = HANDOFF_PROBE_MS, lastMs = HANDOFF_LAST_MS, aloneMs = HANDOFF_ALONE_MS }) {
  if (!hosters || !hosters.length) return false;
  const at = hosters.filter((h) => h.origin);
  const ask = (h, wait) => handoffWithin((async () => {
    const r = await fetcher(`${h.origin}/hosting/ready?round=${round}&nonce=${handoffNonce()}`, { signal: AbortSignal.timeout(wait), cache: 'no-store' });
    if (r.status !== 404 && r.status !== 409) return 'alive';
    const said = await r.text(); let j = null; try { j = JSON.parse(said); } catch { /* not the seat's own no */ }
    return j && j.ok === false && typeof j.why === 'string' ? 'no' : 'alive';
  })(), wait, 'late').catch(() => 'dead');
  const pause = (t) => new Promise((go) => setTimeout(go, t));
  let over = false, alive; const living = new Promise((done) => { alive = () => { over = true; done(false); }; });
  const one = (h, wait) => ask(h, wait).then((x) => { if (x === 'alive') alive(); return x; });
  const none = (async () => {
    if (!at.length) return 'no';
    // the first asks are not cut when the second go out: on a full line their late answer is the living word
    const a = one(at[0], ms + lastMs);
    await Promise.race([a, pause(aloneMs)]);
    if (over) return false;
    const firsts = [a, ...at.slice(1).map((h) => one(h, ms + lastMs))], said = await Promise.race([living, Promise.all(firsts), pause(ms)]);
    if (over) return false;
    if (Array.isArray(said) && !said.includes('dead')) return 'no';
    const all = await Promise.all([...firsts, ...at.map((h) => one(h, lastMs))]);
    return over ? false : all.includes('no') ? 'no' : 'dead';
  })();
  return Promise.race([living, none]);
}

/**
 * THE HOSTER (§25B.2, §25B.5): the first of `hosters` (rank order) with an origin of its own at which `prove(origin)` answers its node key
 * (64 hex; the page passes provenKeyAt bound to that host) and - with `ready(hoster)` given (kanban #3979: handoffReadyAt) - that stands ready
 * ({ ok, client }). `skip` node keys passed over (a hoster the player was sent to and that did not answer). { ok, hoster: { node, origin, rank,
 * client }, passed: [{ node, rank, why }] } or { ok: false, why, passed }. `limit` how many it asks at most.
 */
export async function handoffPickHoster({ hosters, prove, ready = null, skip = [], limit = 7 }) {
  const passed = [];
  const skipped = new Set((skip || []).map((x) => handoffHex(x, 32)).filter(Boolean));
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
    if (skipped.has(h.node)) { passed.push({ node: h.node, rank: h.rank, why: 'the player was sent there and it did not answer' }); continue; }
    if (!h.origin) { passed.push({ node: h.node, rank: h.rank, why: h.why || 'no hosting address' }); continue; }
    // the ready ask runs beside the identity proof: one rank costs at most the 2 s of the slower
    const readyAsk = ready ? Promise.resolve().then(() => ready(h)).catch((e) => ({ ok: false, why: `not ready: ${e && e.message ? e.message : e}` })) : null;
    for (const r of all) if (r.origin === h.origin) await ask(r);
    const keys = proofs.get(h.origin) || new Set();
    const rd = readyAsk ? await readyAsk : { ok: true, client: null };
    if (keys.has(h.node) && keys.size === 1) {
      if (rd && rd.ok) return { ok: true, hoster: { node: h.node, origin: h.origin, rank: h.rank, ...(ready ? { client: rd.client || null } : {}) }, passed };
      passed.push({ node: h.node, rank: h.rank, why: (rd && rd.why) || 'not ready' });
      continue;
    }
    const other = [...keys].find((k) => k !== h.node);
    passed.push({ node: h.node, rank: h.rank, why: keys.size > 1 && keys.has(h.node) ? `${h.origin} proves ${keys.size} node keys: one node, one origin`
      : other ? `${h.origin} proves another node key (${other.slice(0, 8)})` : `${h.origin} did not prove its node key at /identity` });
  }
  return { ok: false, why: 'no node of this round\'s committee proves its key at an address of its own and stands ready: the round is not played through anyone else (§25B.5)', passed };
}

/**
 * BACK ON THE LOGIN PAGE WITHOUT ?returned (kanban #3979 ruling 12096 (1)): "without a question" meant: do not make the player choose a node,
 * not: leave a node that works. The hoster he came from (`from`, a node key) is asked first - identity bound to its host and /hosting/ready,
 * as every rank is; standing, he goes back to it ({ ok, hoster, back: true }). If not, the next rank as handoffPickHoster gives it, with `from`
 * and `skip` passed over ({ ok, hoster, back: false, passed }) - or { ok: false, why, passed }.
 */
export async function handoffWayBack({ hosters, from, prove, ready = null, skip = [], limit = 7 }) {
  const f = handoffHex(from, 32);
  const own = (hosters || []).find((h) => h && h.node === f);
  const first = own ? await handoffPickHoster({ hosters: [own], prove, ready, limit: 1 }) : { ok: false, passed: [] };
  if (first.ok) return { ok: true, hoster: first.hoster, back: true, passed: [] };
  const next = await handoffPickHoster({ hosters, prove, ready, skip: [...new Set([...(skip || []), ...(f ? [f] : [])])], limit });
  return next.ok ? { ...next, back: false } : next;
}

// ------------------------------------------------------------ the hosted session key (kanban #3979 ruling 12096 (2))

/** The tag the hosted session key is made under (BIP-340 tagged hash). */
export const HANDOFF_SESSION_TAG = 'ARENA/v1/HostedSession';
const handoffU32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(n) >>> 0, false); return b; };
/**
 * THE SECRET OF A HOSTED ROUND'S SESSION KEY, FROM THE WALLET (ruling 12096 (2)): taggedHash("ARENA/v1/HostedSession", seed || round id ||
 * index), index (4 bytes big-endian) the entry's index in the round - a day round's attempt index, 0 otherwise. Every tab and device holding
 * the wallet makes the same key, so a crashed tab, a second tab or another device rebuilds the handoff and goes on with the same entry; the
 * key in the entry is the same kind as before (an Ed25519 key), nothing changes for a seat. `draw` > 0 only for a shared world whose first
 * key lands on a place another entry holds (keyOnFreeSlot, #828): its 4 bytes follow the index, so draw 0 is exactly the ruled bytes.
 * Answers the 32 secret bytes (the Ed25519 seed of the key).
 */
export function handoffSessionSecret(seed, roundId, index = 0, draw = 0) {
  const sd = seed instanceof Uint8Array ? seed : fromHex(String(seed || ''));
  const rid = roundId instanceof Uint8Array ? toHex(roundId) : handoffHex(roundId, 32);
  if (!sd.length) throw new Error('a hosted session key is made from the wallet seed');
  if (!rid) throw new Error('a hosted session key names its round');
  if (!(Number.isSafeInteger(index) && index >= 0 && index <= 0xffffffff)) throw new Error('an entry index is a whole number');
  if (!(Number.isSafeInteger(draw) && draw >= 0 && draw <= 0xffffffff)) throw new Error('a draw is a whole number');
  return taggedHash(HANDOFF_SESSION_TAG, new Uint8Array([...sd, ...fromHex(rid), ...handoffU32(index), ...(draw ? handoffU32(draw) : [])]));
}
/** The PKCS#8 bytes (hex) of an Ed25519 private key with that secret - what a handoff carries and WebCrypto imports. */
export const handoffSessionPkcs8 = (secret) => `302e020100300506032b657004220420${toHex(secret)}`;

/** The page's own check of a hoster's address: GET /identity?nonce= at `origin`, bound to that host (kanban #3800); the key (64 hex) or null. */
export const handoffProveAt = (origin, { verify, fetcher = fetch, ms = HANDOFF_PROBE_MS } = {}) => provenKeyAt(origin, { verify, fetcher, ms, bound: true });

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

/**
 * THE WAY BACK (§25B.4): the login page the handoff named, with the round id - <back>?returned=<round>&via=<node>[,<node>...] (kanban #3979
 * ruling 12096 (3)): the hosters the game used, in the order used; `via` defaults to the handoff's own hoster (the one it comes back from).
 */
export function handoffReturnUrl(h, { via } = {}) {
  const c = handoffCheck(h);
  if (!c.ok) throw new Error(c.why);
  const keys = (via === undefined ? [h.hoster] : via || []).map((k) => handoffHex(k, 32)).filter(Boolean).slice(0, 16);
  return `${h.back}?returned=${h.round}${keys.length ? `&via=${keys.join(',')}` : ''}`;
}

/**
 * THE HOSTERS THE GAME SAYS IT USED (ruling 12096 (3)): ?via= of a returning address, each key taken only if it is of the round's committee
 * (`committee` node keys), in the order given, once each. It is the hosted client's word: shown marked as such, never as verified, deciding nothing.
 */
export function handoffReturnedVia(search, committee = []) {
  let q; try { q = new URLSearchParams(String(search || '').replace(/^\?/, '')); } catch { return []; }
  const members = new Set((committee || []).map((k) => handoffHex(k, 32)).filter(Boolean));
  const out = [];
  for (const k of String(q.get('via') || '').split(',').slice(0, 16)) { const x = handoffHex(k, 32); if (x && members.has(x) && !out.includes(x)) out.push(x); }
  return out;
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
  // IN PLAIN WORDS (kanban #4531, owner 2026-12-11): where the player plays, then who runs the round; every fact of §25B.1 kept
  return `You play this round at ${handoffHostOf(hoster.origin)} (game node ${handoffShort(hoster.node)}).\n`
    + `${ids.length} game nodes run it together and ${Number(threshold) > 0 ? threshold : 'each'} of them must sign every result: ${ids.join(', ')}.`;
}

/**
 * THE LINE ON THE RESULT PAGE (§25B.1): the nodes whose signatures the result carries, every hoster the player was sent to, and (ruling 12096
 * (3)) `reported` the hosters the game says it used (handoffReturnedVia), marked as the game's word.
 */
export function handoffResultLine({ signers, hosters, reported = [] }) {
  const s = (signers || []).map(handoffShort);
  const h = (hosters || []).map((x) => `node ${handoffShort(x.node)} at ${handoffHostOf(x.origin)}`);
  const r = (reported || []).map(handoffShort);
  return `${s.length ? `Signed by game nodes ${s.join(', ')}` : 'No game node has signed this result yet'}${h.length ? `. You played at ${h.join(', then at ')}` : ''}`
    + `${r.length ? `. The game says it also used node ${r.join(', then ')} (its own word, not checked)` : ''}.`;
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
  const byId = new Map(), counted = new Set();
  await Promise.all((committee || []).map(async (c) => {
    // EACH SEAT SPEAKS FOR ITSELF (kanban #4515, #4518): a seat's answer counts only with the record its own node signed, and one record per
    // node - another node's record copied into one seat's answer (another player's result, public, validly signed) never counts, so one seat
    // cannot make the page show another player's or the opponent's result as this entry's
    const own = handoffHex(c && c.node, 32);
    if (!own) return;
    // AT MOST A FEW SIGNATURE CHECKS PER SEAT (kanban #4526): one seat answered 20 000 records under its own key with junk signatures and the page
    // ran a BIP-340 verify for each on its main thread
    let checks = 0;
    try {
      const r = await fetcher(`${String(c.endpoint).replace(/\/+$/, '').replace(/^ws/, 'http')}/results?round=${rid}&entry=${eid}`, { signal: AbortSignal.timeout(ms) });
      if (!r || !r.ok) return;
      for (const rec of cutSignedResults(new Uint8Array(await r.arrayBuffer()))) {
        let body, signature, res;
        try { ({ body, signature } = splitSignedResult(rec)); res = decodePlayerResult(body); } catch { continue; }
        const node = toHex(res.nodePubkey);
        if (!members.has(node) || node !== own || counted.has(node) || toHex(res.roundId) !== rid) continue;
        if (++checks > 4) break;
        const id = resultId(res);
        let ok = false; try { ok = verify(signature, id, res.nodePubkey) === true; } catch { ok = false; }
        if (!ok) continue;
        // ONE RESULT, SIGNED BY MANY (kanban #3981, measured on dn3981: a hosted RPS win read "signed by 1 of the 5 nodes" while all seven had
        // signed it): each node's record names its own key, so its result id is its own - the records are grouped by what they say, the
        // result with no node key, and each signature is checked over its own record's id
        counted.add(node);
        const k = toHex(resultId({ ...res, nodePubkey: new Uint8Array(32) }));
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
export const handoffLeaving = (frontend) => `You are leaving ${frontend} for the game node of this round. A node never asks for your recovery words, name or PIN.`;

// ------------------------------------------------------------ the page's record of a handoff

// WHAT A BROWSER REFUSES TO KEEP IS KEPT BY THIS PAGE (kanban #6083: storage full or blocked): the round and its session key used to be gone at once, nobody watched the hidden
// move and a stake that may count was called not entered. Per storage object, only after a refused write, until one is taken again
const HANDOFF_UNKEPT = new WeakMap(), HANDOFF_NO_STORE = {};
const handoffListOf = (store, key) => { const m = HANDOFF_UNKEPT.get(store || HANDOFF_NO_STORE); if (m && m.has(key)) return m.get(key); try { const v = JSON.parse(store.getItem(key) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const handoffListKeep = (store, key, all) => {
  const at = store || HANDOFF_NO_STORE, m = HANDOFF_UNKEPT.get(at) || new Map();
  try { if (all.length) store.setItem(key, JSON.stringify(all)); else store.removeItem(key); m.delete(key); } catch { m.set(key, all); }
  HANDOFF_UNKEPT.set(at, m);
};
const handoffReadAll = (store) => handoffListOf(store, HANDOFF_STORE_KEY);

/**
 * Keep the record of a handoff: { round, game, entry (null while looking), session (the entry's session PUBLIC key, 64 hex - a stake request
 * must name it), drawn, threshold, hosters [{ node, origin, rank }], sent [{ node, origin, rank, atMs }], expires }. No secret is kept.
 */
export function handoffRemember(store, rec) {
  const round = handoffHex(rec && rec.round, 32);
  if (!round) throw new Error('a handoff record names its round');
  if (rec.session !== undefined && rec.session !== null && !handoffHex(rec.session, 32)) throw new Error('a handoff record keeps the session\'s public key (32 bytes) and nothing else of it');
  // index: the entry's index in the round (its session key's, ruling 12096 (2)); clients: the manifest's client hashes; returned: when the
  // player came back with ?returned (a new tab then has nothing to move on)
  // stake (kanban #5122): the round's own stake in sat as the lobby listed it when the player tapped - the entry he started (confirmStakeStarted)
  const allowed = ['round', 'game', 'entry', 'session', 'drawn', 'threshold', 'hosters', 'sent', 'expires', 'name', 'index', 'clients', 'returned', 'stake'];
  const extra = Object.keys(rec).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Error(`a handoff record keeps no ${extra.join(', ')}`);
  const all = handoffReadAll(store).filter((r) => r && r.round !== round);
  all.push({ ...rec, round });
  handoffListKeep(store, HANDOFF_STORE_KEY, all.slice(-HANDOFF_KEEP));
  return rec;
}

/**
 * A ROUND TO GO ON WITH IN A TAB THAT KEPT NOTHING (ruling 12096 (2): a crashed tab, a second tab, another device of the same browser's
 * records): the newest record this page sent the player somewhere for, whose round is not over and which he did not come back from. Or null.
 */
export function handoffRecordToResume(store, opts = {}) { return handoffRecordsToResume(store, opts)[0] || null; }
/** All of them, the newest first (kanban #6550: two rounds under way at once). */
export function handoffRecordsToResume(store, { nowMs = Date.now() } = {}) {
  const live = handoffReadAll(store).filter((r) => r && handoffHex(r.round, 32) && !r.returned && Array.isArray(r.sent) && r.sent.length
    && Array.isArray(r.hosters) && r.hosters.length && Number(nowMs) <= Number(r.expires));
  return live.sort((a, b) => Math.max(...b.sent.map((x) => Number(x.atMs) || 0)) - Math.max(...a.sent.map((x) => Number(x.atMs) || 0)));
}

/** The record of a round's handoff, or null. */
export const handoffRecordOf = (store, round) => handoffReadAll(store).find((r) => r && r.round === handoffHex(round, 32)) || null;

// ------------------------------------------------------------ the failover (kanban #3979, §25B.5)

/** Where the tab keeps the handoff it navigated with (sessionStorage: this tab's only; gone with the tab). */
export const HANDOFF_PENDING_KEY = 'arena.handoff.pending.v1';
const handoffPendingRead = (tab) => handoffListOf(tab, HANDOFF_PENDING_KEY);
const handoffPendingWrite = (tab, all) => handoffListKeep(tab, HANDOFF_PENDING_KEY, all);

/**
 * KEPT BEFORE THE NAVIGATION (§25B.5: "the frontend kept, before navigating, that the player is in this round and at which rank"): the handoff
 * the tab navigates with (it holds the entry's session key, so it is kept in the TAB's storage only) and the manifest's client hashes.
 */
export function handoffPendingKeep(tab, h, { clients = [], threshold = 0, failed = [], atMs = Date.now(), startByMs = 0 } = {}) {
  const c = handoffCheck(h);
  if (!c.ok) throw new Error(c.why);
  const all = handoffPendingRead(tab).filter((x) => x && x.handoff && x.handoff.round !== h.round);
  // `failed`: the hosters of this round the player was sent to since he last came back, that did not answer - passed over on the next way back
  // `startByMs` (kanban #7119): the start deadline of a paid entry that is out, so that a dead node found on the way back can still be replaced; none: not kept
  all.push({ handoff: h, clients: (clients || []).map((x) => handoffHex(x, 32)).filter(Boolean), threshold: Number(threshold) || 0,
    failed: (failed || []).map((x) => handoffHex(x, 32)).filter(Boolean), atMs, ...(Number(startByMs) > 0 ? { startByMs: Number(startByMs) } : {}) });
  handoffPendingWrite(tab, all.slice(-4));
}

/** The navigation the tab made and has not come back from with ?returned, for a round not yet over: the newest ({ handoff, clients, threshold, failed, atMs }), or null. */
export function handoffPendingOf(tab, { nowMs = Date.now() } = {}) {
  const live = handoffPendingRead(tab).filter((x) => x && handoffCheck(x.handoff).ok && Number(nowMs) <= x.handoff.expires);
  return live.sort((a, b) => b.atMs - a.atMs)[0] || null;
}

/** All of them, newest first (kanban #6083: a move may be hidden in each). */
export const handoffPendingAll = (tab, { nowMs = Date.now() } = {}) => handoffPendingRead(tab).filter((x) => x && handoffCheck(x.handoff).ok && Number(nowMs) <= x.handoff.expires).sort((a, b) => b.atMs - a.atMs);
/** The player came back from that round (?returned), or it is over: nothing is pending for it. */
export function handoffPendingDone(tab, round) {
  const r = handoffHex(round, 32);
  handoffPendingWrite(tab, handoffPendingRead(tab).filter((x) => x && x.handoff && x.handoff.round !== r));
}

/** What the page says when it sends the player on (§25B.5). */
export const handoffMovedLine = (from, to) => `The game node of your round (${handoffShort(from)}) did not answer - you continue at game node ${handoffShort(to)}.`;

/** The handoff's committee as the hosters in rank order (the page hands it so): [{ node, endpoint, origin, why, rank }]. */
export function handoffRanksOf(h) {
  return (h.committee || []).map((c, i) => {
    const o = c.endpoint ? hostingOriginOf(c.endpoint) : { origin: null, why: 'no address' };
    return { node: String(c.node).toLowerCase(), endpoint: c.endpoint || null, origin: o.origin, why: o.why, rank: i + 1 };
  });
}

/**
 * FROM ONE NODE'S ADDRESS STRAIGHT TO THE NEXT (§25B.2, §25B.5), for a hosted client whose hoster is gone: the ranks after the handoff's hoster
 * (its committee, in rank order), each asked for its identity bound to its own host and for /hosting/ready as the page asks; the first that
 * stands gets the same handoff with itself as hoster. { ok, handoff, url, passed } or { ok: false, why, passed } - nothing to anyone else.
 */
export async function handoffFailover({ handoff, verify, fetcher = fetch, ms = HANDOFF_PROBE_MS, skip = [] }) {
  const c = handoffCheck(handoff);
  if (!c.ok) return { ok: false, why: c.why, passed: [] };
  const ranks = handoffRanksOf(handoff);
  const at = ranks.findIndex((r) => r.node === String(handoff.hoster).toLowerCase());
  const after = ranks.slice(at + 1);
  const pick = await handoffPickHoster({ hosters: after, skip, limit: after.length,
    prove: (origin) => handoffProveAt(origin, { verify, fetcher, ms }),
    ready: (h) => handoffReadyAt(h.origin, { round: handoff.round, node: h.node, clients: [handoff.client], verify, fetcher, ms }) });
  if (!pick.ok) return { ok: false, why: pick.why, passed: pick.passed };
  const next = { ...handoff, hoster: pick.hoster.node, rank: pick.hoster.rank };
  return { ok: true, handoff: next, url: handoffPlayUrl(pick.hoster.origin, next), passed: pick.passed };
}

/**
 * A HOSTED CLIENT ASKS ITS HOSTER (§25B.5: "if it needs the hoster again (an asset, a reload) and it does not answer within 3 s"): fetch `path`
 * at this page's own origin within HANDOFF_HOSTER_GONE_MS; on no answer the failover above, and `assign(url)` (location.assign) to the next
 * rank. Answers the Response, or throws after moving on (or when no node stands: then nothing is navigated - the round is not played through
 * anyone else). `origin` the hoster's (this page's) origin.
 */
export async function handoffHosterFetch(path, { handoff, origin, verify, fetcher = fetch, assign, ms = HANDOFF_HOSTER_GONE_MS, onMove = () => {} }) {
  try {
    const ac = new AbortController();
    let late = false;
    const t = setTimeout(() => { late = true; ac.abort(); }, ms);
    let r;
    try { r = await fetcher(`${origin}${path}`, { signal: ac.signal }); } catch (e) { throw late ? new Error(`no answer within ${ms / 1000} s`) : e; } finally { clearTimeout(t); }
    if (r && (r.ok || r.status < 500)) return r;
    throw new Error(`answered ${r ? r.status : 'nothing'}`);
  } catch (e) {
    const why = e && e.message ? e.message : String(e);
    const f = await handoffFailover({ handoff, verify, fetcher });
    onMove({ why, failover: f });
    if (!f.ok) throw new Error(`the hoster did not answer (${why}) and no other node of the round stands: ${f.why}`);
    assign(f.url);
    throw new Error(`the hoster did not answer (${why}): moved to rank ${f.handoff.rank}, node ${handoffShort(f.handoff.hoster)}`);
  }
}

// ------------------------------------------------------------ the confirmation page (§25B.4)

/** The money acts a game may ask the page for during a round: a market order, a second stake, a top-up. */
export const CONFIRM_KINDS = Object.freeze(['order', 'stake', 'topup', 'cancel', 'sell']);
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
// THE KINDS AND THEIR FIELDS (§25B.4, as #3978 rulings 12083 (3) and 12093 write them). `round` is every request's own field: the round it is for.
//   stake - the entry of a round the player went to "looking" (handoff entry null): game, stake (sat), session (the entry's session public
//           key, the one this page made and handed over), and the game's choice ONLY in a form the Entry Contract already has (ruling 12093,
//           no new entry field): nothing (a plain entry; the choice is made by playing), commit (exactly 32 bytes, 64 hex, opaque to the page:
//           the commitment of a hidden move, §17A) or pick (the outcome index of a plain pick in a market, §0A.7a - not hidden, so the page
//           shows its label from the game's signed terms). At most one of the two. A game needing more than 32 bytes at its entry commits
//           to them; the bytes travel after the entry, signed by its session key, in its reveal (§17A) or its transcript's first inputs (§11).
//           On Confirm the page builds the entry and its locks, posts them to the seats, answers { ok, entry }.
//   order - a market order: side (the outcome bought: 0 YES, 1 NO), price (on CONFIRM_PRICE_SCALE), size (shares, one share pays 1 sat), expiry
//           (ms, 0: until filled or cancelled). The page shows side, price, size and the most that can be lost, and signs on Confirm.
//   topup - an amount the game asks the player to add; the page's own Deposit.
//   cancel - (kanban #5126) the cancel of an order this page made in the round: entry (its entry id, 64 hex). Signed with the order's key, which
//           only this page holds (made from the wallet's seed), on Confirm; the page refuses an entry that is not one of its own orders.
//   sell  - (kanban #5126) a sell of shares an order of this page holds: entry, side (the outcome sold), price (at least, on CONFIRM_PRICE_SCALE),
//           size (shares, one pays 1 sat). Signed with the order's key on Confirm; it rests in the book until it fills or the window closes.
// A field marked optional (`OPTIONAL`) may be left out; when given it must pass its check.
const OPTIONAL = Symbol('optional');
const optional = (check) => Object.assign((x) => check(x), { [OPTIONAL]: true });
const CONFIRM_FIELDS = Object.freeze({
  // a free round's stake is 0 (kanban #3981): its entry is still the page's to make - the player's key, the identity, the seats
  stake: { game: (x) => !!handoffHex(x, 32), stake: (x) => Number.isSafeInteger(x) && x >= 0, session: (x) => !!handoffHex(x, 32),
    commit: optional((x) => typeof x === 'string' && /^[0-9a-fA-F]{64}$/.test(x)),
    pick: optional((x) => Number.isSafeInteger(x) && x >= 0 && x < 256) },
  order: { side: (x) => x === 0 || x === 1, price: (x) => Number.isInteger(x) && x >= 1 && x < CONFIRM_PRICE_SCALE, size: confirmPositive,
    expiry: (x) => Number.isSafeInteger(x) && x >= 0 },
  topup: { sats: confirmPositive },
  cancel: { entry: (x) => !!handoffHex(x, 32) },
  sell: { entry: (x) => !!handoffHex(x, 32), side: (x) => x === 0 || x === 1, price: (x) => Number.isInteger(x) && x >= 1 && x < CONFIRM_PRICE_SCALE, size: confirmPositive },
});

/**
 * THE MOST AN ORDER CAN LOSE, in sat: what its shares cost at its limit price, with the market's fee on it (`feeBps`, 1 % by default) -
 * the order's whole commitment, which is what it stakes (order-book.js: "its whole commitment, fees included"). Rounded up.
 */
export function confirmOrderMost({ size, price, feeBps = 100 }) {
  // kanban #4767: the book takes its fee OFF the stake (order-book.js orderNetMsat: stake - floor(stake * fee)), so the stake is the cost
  // grossed up, ceil(cost / (1 - fee)) - cost + cost * fee left the net short (1 share of 1,000 at 1 %, ~10 shares of 1,000 at 10 %)
  if (!(Number.isInteger(feeBps) && feeBps >= 0 && feeBps < 10000)) throw new Error('a market fee is a whole number of basis points below 100 %');
  const costMsat = (BigInt(size) * 1000n * BigInt(price) + BigInt(CONFIRM_PRICE_SCALE) - 1n) / BigInt(CONFIRM_PRICE_SCALE);
  const stakeMsat = (costMsat * 10000n + BigInt(9999 - feeBps)) / BigInt(10000 - feeBps);
  return Number((stakeMsat + 999n) / 1000n);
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
  const fields = typeof d.kind === 'string' && Object.hasOwn(CONFIRM_FIELDS, d.kind) ? CONFIRM_FIELDS[d.kind] : null;   // kanban #8451: ['order'] read as 'order' here and as nothing in the window
  if (!fields) return { ok: false, why: `this page confirms only ${CONFIRM_KINDS.join(', ')}` };
  const extra = Object.keys(d).filter((k) => !['type', 'v', 'id', 'round', 'kind', ...Object.keys(fields)].includes(k));
  if (extra.length) return { ok: false, why: `a ${d.kind} request carries no ${extra.join(', ')}` };
  for (const [k, ok] of Object.entries(fields)) {
    if (ok[OPTIONAL] && !(k in d)) continue;
    if (!ok(d[k])) return { ok: false, why: `the request's ${k} is missing or malformed` };
  }
  const request = { id: d.id, kind: d.kind, round: record.round };
  for (const k of Object.keys(fields)) if (k in d) request[k] = typeof d[k] === 'string' ? d[k].toLowerCase() : d[k];
  if (d.kind === 'stake' && 'commit' in d && 'pick' in d) return { ok: false, why: 'a stake request carries a commit or a pick, not both' };
  if (d.kind === 'stake') {
    if (record.entry) return { ok: false, why: 'this round\'s entry is already made: a stake is asked for only by a round the player went to looking' };
    if (request.game !== record.game) return { ok: false, why: 'that is not the game of this round' };
    if (!record.session || request.session !== record.session) return { ok: false, why: 'that is not the session key this page handed over for this round' };
  }
  return { ok: true, request };
}

const outcomeWords = (n, outcomes) => outcomes[n] || (n === 0 ? 'YES' : 'NO');
const priceWords = (price) => (Number(price) / CONFIRM_PRICE_SCALE).toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
/** The choice a kept press was made for (kept-press.js), in the confirm window's words; '' for one this page cannot name: a hidden one, or a run. */
export function choiceWords(press, outcomes = []) {
  const own = (press && press.own) || {}, pick = own.pick;
  if (pick === undefined || pick === null) return '';
  if (!own.limitPrice) return outcomes[pick] !== undefined ? String(outcomes[pick]) : `outcome ${pick}`;
  return `buy ${outcomeWords(Number(pick), outcomes)} at a price of at most ${priceWords(own.limitPrice)}${own.stakeMsat ? `, for ${(BigInt(own.stakeMsat) / 1000n).toLocaleString('en-US')} sat` : ''}`;
}

/**
 * What the page shows for a request, in its own words (never the game's): `title` the game's title from its signed info, `outcomes` a
 * market's outcome names, `feeBps` the market's fee rate.
 */
export function confirmWords(request, { title = 'this game', outcomes = [], feeBps = 100 } = {}) {
  const sat = (n) => `${Number(n).toLocaleString('en-US')} sat`;
  if (request.kind === 'order') {
    const side = outcomeWords(request.side, outcomes);
    const price = priceWords(request.price);
    const until = request.expiry ? `until ${new Date(request.expiry).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'until it fills or you cancel it';
    return `${title} asks to place an order in round ${request.round.slice(0, 8)}: buy ${side}, ${request.size.toLocaleString('en-US')} shares at a price of at most ${price}, ${until}.\nThe most you can lose: ${sat(confirmOrderMost({ size: request.size, price: request.price, feeBps }))}.`;
  }
  if (request.kind === 'stake') {
    const head = request.stake > 0 ? `${title} asks to enter round ${request.round.slice(0, 8)} with a stake of ${sat(request.stake)} from your wallet.`
      : `${title} asks to enter round ${request.round.slice(0, 8)}, a free round: nothing is staked.`;
    // A PICK IS NOT HIDDEN (ruling 12093): the page names it in its own words, the outcome's label from the game's signed terms
    if (request.pick !== undefined) return `${head}\nYour pick: ${outcomes[request.pick] !== undefined ? outcomes[request.pick] : `outcome ${request.pick}`}.`;
    if (request.commit !== undefined) return `${head}\nYour choice was made in the game and is not shown here.`;
    return head;
  }
  if (request.kind === 'topup') return `${title} asks you to add ${sat(request.sats)} to your wallet. Nothing is paid without your confirmation.`;
  // kanban #5126: a cancel and a sell of the player's own order, in the page's words
  if (request.kind === 'cancel') return `${title} asks to cancel your order ${request.entry.slice(0, 8)} in round ${request.round.slice(0, 8)}. What it has not bought comes back when the market settles.`;
  if (request.kind === 'sell') {
    const side = outcomeWords(request.side, outcomes);
    const price = priceWords(request.price);
    return `${title} asks to sell ${request.size.toLocaleString('en-US')} ${side} shares of your order ${request.entry.slice(0, 8)} at a price of at least ${price}. It stays in the book until it fills or the window closes; what it sells is paid when the market settles.`;
  }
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
  // a stake is signed without a question only when the page checked it is the round's own stake (kanban #4511/#4516): the hoster's number alone
  // is never what an allowance counts
  if (request.kind === 'stake' && request.roundStakeSats !== request.stake) return false;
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

/** How much of a reason a game is told. */
export const CONFIRM_WHY_MAX = 800;
/** The answer the page posts back to the hoster's origin: { type, v, id, ok, why?, result? }. `why` has room for the longest words about a stake (stakes.js), whose last sentence matters most, with a seat's reason in them. */
export function confirmAnswer({ id, ok, why = null, result = null }) {
  return { type: CONFIRM_ANSWER, v: HANDOFF_VERSION, id: String(id), ok: !!ok, ...(why ? { why: String(why).slice(0, CONFIRM_WHY_MAX) } : {}), ...(result ? { result } : {}) };
}

/**
 * WAS A STAKE THE HOSTED CLIENT ASKED FOR ENTERED? (kanban #5374, RPS paid rerun 12-17 19:49Z: every seat refused B's entry - "that round already
 * seats game rock-paper-scissors's 2 players" - and still the page answered the game "entered", the game showed "You: Paper" until the table
 * closed, the stake stayed pending and no result ever came.) The page answered on the seats' first word to the entry: one 2xx anywhere was
 * "entered" - a 200 that was no seat's taking, or a 201 "held aside for its lock" whose lock the seat then refused, counted as a seat.
 * Now: an entry with a stake lock is entered once a seat holds its entry AND its stake lock (submitPick's `ok`; `held` = how many do,
 * `needed` = the round's sharesNeededFor) - entered for sure at `needed`; between 1 and `needed` it is still answered entered (`partial`), so a
 * move a seat holds is revealed and never FORFEITed, and the reveal's certificate decides. A free entry: by the seats' 201s the same way.
 * Not entered: { ok: false, full, why } - `full` when a seat said the round already seats its players (the page offers the next round).
 * `entries`: [{ status, why }] as submitPick answers them; `lockSaid`: [{ status, why }] the seats' answers to the stake lock, if any.
 */
export function askedEntryVerdict({ entries = [], stakeLocked = false, held = 0, needed = 1, lockSaid = [] } = {}) {
  const need = Math.max(1, Number(needed) || 1);
  const took = (entries || []).filter((x) => x && x.status === 201).length;
  const count = stakeLocked ? Math.max(0, Number(held) || 0) : took;
  if (count >= 1) return { ok: true, held: count, needed: need, partial: count < need };
  const words = [...(entries || []), ...(lockSaid || [])].filter((x) => x && x.status !== 201).map((x) => String(x.why || '').trim()).filter(Boolean);
  const full = words.some((w) => /already seats/i.test(w));
  const detail = [...new Set(words)].slice(0, 2).join(' | ') || 'no seat took it';
  return { ok: false, full, held: 0, needed: need,
    why: full ? 'this round is already full (its seats hold its players) - nothing was entered; take the next round: ' + detail
      : 'the seats refused the entry: ' + detail };
}

// ------------------------------------------------------------ the hosted lobby in plain words (kanban #5121, #5122)

const hostedSats = (r) => (r.free ? 0 : r.stakeMsat !== undefined ? Number(BigInt(r.stakeMsat) / 1000n) : Number(r.stakeSats) || 0);
const HOSTED_OPEN_MS = 3000;

/**
 * A DAY ROUND WHOSE ENTRIES ARE NOT OPEN YET WAITS BEHIND ONE WHOSE ENTRIES ARE (kanban #6965, by reading): it is listed as joinable from its committee's
 * time, its entries open later (its start + the template's entry open), so a tap could take it and be refused while another round of the day stood open.
 * `rows` without such rounds as long as a day round with open entries is among them; else all of them, and the page says when the first one opens.
 * `games`: the listed games with their manifests.
 */
export function hostedEntriesOpen(rows, games, nowMs = Date.now()) {
  const all = (rows || []).filter(Boolean);
  const opensMs = (r) => {
    const c = r.contract; if (!c) return 0;
    const id = c.gameId instanceof Uint8Array ? toHex(c.gameId) : String(c.gameId).toLowerCase();
    const g = (games || []).find((x) => x && String(x.id).toLowerCase() === id);
    return dayEntriesOpenMs(c, g && g.manifest);
  };
  const open = (r) => { const at = opensMs(r); return at > 0 && at <= Number(nowMs) && Number(r.entryCloseMs) > Number(nowMs) + HOSTED_OPEN_MS; };
  return all.some(open) ? all.filter((r) => !(opensMs(r) > Number(nowMs))) : all;
}

/**
 * THE KINDS A HOSTED GAME OFFERS (kanban #5122, the owner 2026-12-15: "wie in 1.9 die Runde automatisch auswaehlen"): free first, then each stake,
 * of the rows still open for more than 3 s. [{ stakeSats }]. The player picks a kind; the page picks the round (hostedPick).
 */
export function hostedKinds(rows, { nowMs = Date.now() } = {}) {
  const s = new Set((rows || []).filter((r) => r && Number(r.entryCloseMs) > Number(nowMs) + HOSTED_OPEN_MS).map(hostedSats));
  return [...s].sort((a, b) => a - b).map((stakeSats) => ({ stakeSats }));
}

/** The button of a kind. */
export const hostedPlayLabel = (stakeSats) => (Number(stakeSats) > 0 ? `Play for ${Number(stakeSats).toLocaleString('en-US')} sat` : 'Play free');

/**
 * THE ROUND THE PAGE PICKS FOR A KIND (kanban #5122; measured 14:21-14:22 local: a round tapped with a minute left closed while the move was made at its
 * node, and its stake was then refused "its lobby does not list it"): the soonest open round of that stake with at least `minLeftMs` left - the time
 * to reach the node, choose and enter - else the one that closes last. null when none of that stake is open.
 */
// THE SAME ROUND FOR EVERY PAGE (kanban #5380, WebKit daily on the live page 2026-12-18 00:09:00Z, RPS paid: two players tapped Play in the same
// second, one page picked c1d121a9 and the other ab5f3b06, each sat alone and both rounds voided): rounds closing together were left in the order
// the seats' listings came in, which differs per page - ties now go by round id. `waiting`: round ids where a player already waits (a Set, or
// null); such a round of the kind, with the lead, is picked before an emptier one, so the next player meets him.
// FREE ROUNDS KEEP THEIR ORDER (kanban #5381, n6 preview 2026-12-18 05:52Z, Orange Pill Run free: two day rounds of 12-18 close together, the id
// tie-break above picked 67066f0d, whose seats hold no level, where the live page took the other): the tie-break by id and the waiting round are
// for paid kinds only; a free kind's ties keep the listing order and its fallback stays the last listed round of the latest close, as before.
// `alone` / `full` (kanban #6905): tables where by the seats' signed count exactly one player sits, and those that are full. The soonest of the first goes before any other while it has
// `aloneLeftMs(row)` left; the second are never picked.
// `skip`: round ids this page saw fail for their day (a Set, or null) - never picked while another round of the kind is open.
export function hostedPick(rows, { stakeSats, nowMs = Date.now(), minLeftMs = 0, waiting = null, skip = null, alone = null, full = null, aloneLeftMs = null } = {}) {
  const paid = Number(stakeSats) > 0;
  const skipped = (r) => !!(skip && typeof skip.has === 'function' && skip.has(String(r.id))) || !!(full && full.has(String(r.id)));
  const open = (rows || []).filter((r) => r && !skipped(r) && hostedSats(r) === Number(stakeSats) && Number(r.entryCloseMs) > Number(nowMs) + HOSTED_OPEN_MS)
    .sort((a, b) => Number(a.entryCloseMs) - Number(b.entryCloseMs) || (paid ? (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0) : 0));
  if (!open.length) return null;
  const fits = (r) => Number(r.entryCloseMs) - Number(nowMs) >= Number(minLeftMs);
  if (!paid) return open.find(fits) || open[open.length - 1];
  const sat = alone && open.find((r) => alone.has(String(r.id)) && Number(r.entryCloseMs) - Number(nowMs) >= Number(aloneLeftMs ? aloneLeftMs(r) : minLeftMs));
  if (sat) return sat;
  const met = waiting && typeof waiting.has === 'function' ? open.find((r) => fits(r) && waiting.has(String(r.id))) : null;
  if (met) return met;
  const late = Number(open[open.length - 1].entryCloseMs);
  return open.find(fits) || open.find((r) => Number(r.entryCloseMs) === late);
}

/**
 * HOW MUCH OF A PAID ROUND'S ENTRY TIME MUST BE LEFT BEFORE ITS STAKE IS MADE (kanban #6029, live 2026-12-22 00:13:17Z: Play 50 s before the close while
 * the welcome sats were still merging; the lock took 54 s and every seat refused the entry, 5 s late). hostedPick falls back to the round that closes
 * last when none has its lead, and the join then took it. Such a tap waits for the next round instead: these rounds come every 90 s and are listed
 * about 122 s ahead, so the wait is under a minute. 80 s while sats are arriving, 45 s otherwise. 0 for a free round, for a head-to-head round (its
 * own meeting rule) and for a game whose stake is made inside it.
 * `loadsAfter`: a version that loads its game after the stake (Next Block before v15) needs that time too: live 2026-12-22 02:05Z a v12 round was joined 22 s
 * before its start, the game was up 23 s after it, the seats' start door closes at 20 s, and a run played to its end was signed FORFEIT. 75 s, or 95 s while
 * sats are arriving: a round is that long open for a third of the time at the least, so the wait stays about a minute.
 * `againMs` (kanban #7557): how long the game's page may read the files once more after the stake (loadRound). The page's close is 17 s after the
 * last first mark that counts; 10 s for the lock and the way to the node, 8 s for the game to come up and half as long again as the load took stand before that. Never less than above.
 * `fullRun` (kanban #7606): at least HOSTED_FULL_RUN_LEAD_MS, so the join enters at the round's start and no second of the run is gone.
 */
export function hostedEntryLead({ stakeSats, coming = false, headToHead = false, entersInGame = false, loadsAfter = false, againMs = 0, fullRun = false } = {}) {
  if (!(Number(stakeSats) > 0) || headToHead || entersInGame) return 0;
  return Math.max((coming ? 80000 : 45000) + (loadsAfter ? (coming ? 15000 : 30000) : 0), againMs > 0 ? (coming ? 70000 : 35000) + 1.5 * againMs : 0, fullRun ? HOSTED_FULL_RUN_LEAD_MS : 0);
}
/** The page's close of a late-join round (32 s after its start, late-join.js entryOpenUntilMs) + the 30 s the join tick lies ahead of the join + 5 s for the lock (measured 1.8 to 2.8 s). */
export const HOSTED_FULL_RUN_LEAD_MS = 67000;
/**
 * THE MOST TIME ANY ROUND CAN GIVE A STAKE (kanban #7557): its seats take entries from 120 s before its start and the page until 32 s after it, 152 s; 12 s of that go until its certificates
 * stand and the lobby saw them. A lead over this fits no round, so nobody waits for one: it is said.
 */
export const HOSTED_MOST_LEAD_MS = 140000;
export const HOSTED_SLOW_WORDS = 'Your line is too slow to play this game with a stake: the game would not be loaded in time for any round. Nothing was paid.';
export const HOSTED_ARRIVING_WORDS = 'Your sats are still arriving - you join as soon as they are in.';
/**
 * WHEN THE LOBBY GOES TO THE GAME OF AN ENTRY THAT IS IN (kanban #7557, the owner 2026-12-24: one wait, on one screen), on the seats' clock: 30 s before the start, and never with less than
 * 50 s to the last moment the first mark counts (handoffStartByMs, 15 s after the start for Next Block; the seats sign FORFEIT 5 s later). The 50 s: 25 s for the game's page on a slow
 * tablet, the longest load seen; 10 s for two passes over the round's nodes when the first ones are gone (HANDOFF_LAST_MS each); 15 s to spare. Too late costs the stake, too early shows
 * the game's own waiting panel for some seconds.
 * `againMs` (loadRound): the game's page reads the files once more, and nobody can tell whether from the browser's store or over the line. So half as long again as the newest read took, and
 * 25 s for the rest, stand between him and the start as well. Not known how long: at once.
 */
export const HOSTED_LEAVE_MS = 30000, HOSTED_LEAVE_NEEDS_MS = 50000;
export const HOSTED_LEAVE_REST_MS = 25000;
/**
 * WHETHER A STAKED ENTRY WOULD REACH ITS GAME TOO LATE (kanban #7630): from the entry to the first mark go 25 s for the game's page and 10 s for its node (as above). With less than that to
 * the last moment the first mark counts, the seats sign the run as lost; so the entry is not sent.
 */
export const HOSTED_ENTRY_NEEDS_MS = 35000;
export const hostedEntryTooLate = ({ startByMs, nowMs = Date.now() }) => Number(startByMs) - nowMs < HOSTED_ENTRY_NEEDS_MS;
/**
 * The same asked BEFORE THE STAKE IS LOCKED (kanban #8009): a paid round whose game is loaded and driven from its start, and that takes no late entry, is not locked for a run that could no
 * longer start. Never for a late-join round, a day round (a run may begin at any time), or a game entered in the game itself (a head-to-head move, a market's side: nothing is driven from the
 * start). `manifest` not known (the page does not know the game): false too, the look after the lock still holds such an entry.
 */
export const tooLateBeforeLock = ({ contract, manifest, nowMs = Date.now() }) => !!manifest && !dayGameOf(manifest) && !handoffEntersInGame(manifest) && !!contract && BigInt(contract.stakeMsat || 0) > 0n && !isLateJoinRound(contract)
  && !contract.market && !(contract.simCoreHash instanceof Uint8Array && contract.simCoreHash.length > 0 && contract.simCoreHash.every((b) => b === 0))
  && hostedEntryTooLate({ startByMs: handoffStartByMs(contract, 0), nowMs });
/**
 * WHETHER A LATE ENTRY WOULD REACH THE NODES AFTER THEIR LAST INSTANT (kanban #8021): a late-join round takes a new entry until start + 37 s, and the round may have taken up to 18 s to open.
 * From 1 s before that instant on it is not sent. Never for a round without late entry.
 */
export const lateJoinEntryTooLate = ({ contract, nowMs = Date.now() }) => isLateJoinRound(contract) && nowMs >= lateJoinLastEntryMs(contract) - 1000;
export const hostedLeaveAtMs = ({ startMs, startByMs, againMs = null }) => (againMs === null || !(Number(againMs) >= 0) ? -Infinity
  : Math.min(Number(startMs) - HOSTED_LEAVE_MS, Number(startByMs) - HOSTED_LEAVE_NEEDS_MS, againMs > 0 ? Number(startMs) - 1.5 * againMs - HOSTED_LEAVE_REST_MS : Infinity));
export const HOSTED_STAY_WORDS = 'The game opens by itself shortly before the start.';
/**
 * STAYS UNTIL `leaveInMs` HAS PASSED, or leaves sooner: answers why. `here()` false: the screen he waits on is gone. `hidden()`: a tab nobody looks at has its timers slowed or stopped, so it
 * goes at once (`onChange(f)` calls f when that changes, and answers how to stop it). Two clocks are read and the one further on counts: the device's may be set while he waits, the other
 * one stands still while some phones sleep.
 */
export function hostedStay({ leaveInMs, here = () => true, hidden = () => false, onChange = () => () => {}, now = Date.now, steady = () => performance.now(), every = (f, ms) => setInterval(f, ms), stop = (t) => clearInterval(t) }) {
  return new Promise((done) => {
    const d0 = now(), p0 = steady(); let timer = null, off = () => {}, over = false;
    const look = () => {
      if (over) return;
      const why = !(Math.max(Math.abs(now() - d0), steady() - p0) < leaveInMs) ? 'time' : hidden() ? 'hidden' : !here() ? 'gone' : null;
      if (why) { over = true; stop(timer); off(); done(why); }
    };
    timer = every(look, 250); off = onChange(look) || off; look(); if (over) { stop(timer); off(); }
  });
}
/**
 * A market's tile while the tap waits for the next window (kanban #5990: 36 s before a window's end the tile said nothing of how long): the windows follow each other, so the next one opens
 * when the first of `closes` (ms, the listed windows' ends) comes. In steps of 5 s, as a screen reader says each change. null when no window is listed.
 */
export function nextWindowWords(closes, nowMs = Date.now()) {
  const ends = (closes || []).map(Number).filter((t) => t > nowMs); if (!ends.length) return null;
  const s = Math.ceil((Math.min(...ends) - nowMs) / 5000) * 5; if (s > 60) return 'The next window is opening. It starts by itself.';   // the listed one has time: its seats are not all heard yet
  return `This window closes in ${s} s, too soon for an order. The next one starts by itself after that.`;
}
/**
 * HOW MUCH OF A HEAD-TO-HEAD TABLE'S TIME MUST BE LEFT TO SIT DOWN AT ONE ALREADY CHOSEN, OR WHERE SOMEBODY WAITS (kanban #6905): MEET_LEFT_MS with the stake ready in a federation the table
 * takes, else the 120 s of any tap. Measured in the play tests to 2026-12-23, from the tap to the open game: 28 to 44 s at 500 KB/s, up to 68 s at 300 KB/s; from the move to the lock 2 s
 * (5 at most). With some 10 s to choose and the lock's own lead that is 85 s.
 */
export const MEET_LEFT_MS = 90000, TABLE_LEFT_MS = 120000;
export const HOSTED_MOVED_WORDS = 'The table you tapped closes too soon now, so you join the next one.', HOSTED_GONE_WORDS = 'The table you tapped is not open any more, so you join another one.';
export function stakeReadyAt(contract, bal) {
  try {
    const fed = Array.from(contract.federationId, (b) => b.toString(16).padStart(2, '0')).join(''), stake = BigInt(contract.stakeMsat);
    const free = ((bal && bal.parts) || []).filter((p) => p && String(p.federation).toLowerCase() === fed)
      .reduce((s, p) => s + BigInt(Math.max(0, Math.floor(Number(p.sats || 0) - Number(p.merging || 0) - Number(p.arriving || 0) - Number(p.moving || 0)))) * 1000n, 0n);
    return free >= stake + stake / 20n;
  } catch { return false; }
}
export const meetLeftMs = (row, bal) => (stakeReadyAt((row && (row.contract || (row.raw && row.raw.contract))) || null, bal) ? MEET_LEFT_MS : TABLE_LEFT_MS);
export const HOSTED_LATE_WORDS = 'The round that is open now closes too soon for your stake - you join the next one by yourself.';

/**
 * WHETHER A VERSION'S ROUNDS ARE OFFERED FOR A STAKE (kanban #6051, live 2026-12-21: Next Block v14's grid was drawn from a census where 6 nodes named
 * v14, one short of listed (game-listing.js). The tile offered v14 over the listed v12, moved the stake's e-cash and only then refused the entry "not
 * listed by the census" - for every player). A version the newest checked census does not list is not offered, so the family's newest listed one is.
 * No census checked yet: offered as before, the entry's own check (gameIsKnownGood) still stands.
 */
export function versionTakesStake(gameId, listing = listingOf(gameId)) { return !!(listing && (listing.listed === true || listing.noCensus === true)); }
/**
 * THE SAME FOR ONE ROUND, BY ITS OWN CENSUS (kanban #6029, live 2026-12-22 07:36Z: Next Block v12 and v15 ran side by side; v15's rounds stand on a census where 13 nodes
 * name it, the v12 rounds beside them on an older one where nobody does. The page had verified an older one, so v15 was offered to nobody who had - and as it
 * verifies the census of a round it plays, it never would have been). `entries` the round's own verified census the seats seated it on (committee.js seatedCensusFor), which decides; none: the newest one this page checked, as above.
 */
export function roundTakesStake(contract, entries = null) {
  const id = contract && contract.gameId instanceof Uint8Array ? toHex(contract.gameId) : String((contract && contract.gameId) || '');
  return Array.isArray(entries) ? listingOf(id, { entries }).listed === true : versionTakesStake(id);
}
/**
 * AN OLDER VERSION THAN THE TILE'S IS PLAYED FOR A STAKE only when a checked census lists it (kanban #6050, devnet 2026-12-22 11:25Z: 13 s after the page opened, no census
 * checked yet, the Next Block v16 tile staked 100 sat in a v12 round that no node named any more, and the seats refused the session). No census checked: not yet.
 */
export function olderTakesStake(contract, entries = null, listing = null) {
  if (Array.isArray(entries)) return roundTakesStake(contract, entries);
  const l = listing || listingOf(contract && contract.gameId instanceof Uint8Array ? toHex(contract.gameId) : String((contract && contract.gameId) || ''));
  return !!l && l.listed === true;
}
/**
 * THE ROUND WHOSE OWN CENSUS IS TO BE VERIFIED NOW, or null: the soonest paid row of the tile's own version, when this page's newest census does not list that version and
 * the round's own is not verified yet. `asked` a Map census root -> ms of the last try (once a minute); `entriesOf` seatedCensusFor.
 */
export function censusToVerify(rows, tileId, { entriesOf, asked, nowMs = Date.now(), everyMs = 60000, takes = versionTakesStake } = {}) {
  if (takes(tileId)) return null;
  const mine = (rows || []).filter((r) => r && !r.free && r.contract && r.contract.censusRoot instanceof Uint8Array && toHex(r.contract.gameId) === tileId && Number(r.entryCloseMs) > nowMs && !entriesOf(r.contract))
    .sort((a, b) => Number(a.entryCloseMs) - Number(b.entryCloseMs));
  for (const r of mine) { const root = toHex(r.contract.censusRoot); if (nowMs - (asked.get(root) ?? -Infinity) >= everyMs) { asked.set(root, nowMs); return r; } }
  return null;
}

/**
 * A DAY ROUND WHOSE SEATS HOLD NO DAY (kanban #5381, Orange Pill Run 12-18: round 67066f0d answered GET /day-board 409 "this seat holds no level of
 * that day yet" on all 14 seats - its core failed in levelSeed): the join's refusal for it. Such a free round is skipped for the next open one.
 */
export const hostedNoDay = (why) => /too few of the round's nodes said its day|do not hold the day's level/.test(String(why || ''));

/**
 * WHAT A TAPPED TILE SHOWS WHILE ITS ROUND IS JOINED (kanban #5989, owner 2026-12-20: progress bars): the steps that are really done, never a guess -
 * `tapped` a round was picked from the read list, `committee` the round whose committee this page has drawn, `join` the page's join
 * (ARENA_JOIN). -> { done, of, words }: `done` of `of` steps finished, `words` the step under way.
 */
export const TILE_STEPS = Object.freeze(['Finding the open round', 'Checking the round\u2019s nodes', 'Entering the round', 'Opening the game']);
export function tileSteps({ tapped = null, committee = null, join = null } = {}) {
  const here = !!(tapped && join && join.round === tapped);
  const done = !tapped ? 0 : here && join.state === 'hosted' && /^hosted by node/.test(String(join.stage || '')) ? 3 : committee === tapped ? 2 : 1;
  return { done, of: TILE_STEPS.length, words: TILE_STEPS[done] };
}
/** Whether a tap on the game's tile spends nothing by itself: a stake chosen in the game, or a free one. Next Block's stake is paid at the tap. */
export const tileTapFree = (manifest) => !!(manifest && (Number(manifest.resultType) === 2 || handoffEntersInGame(manifest) || dayGameOf(manifest)));
/**
 * A STAKE LOCKED AND THEN NOT ENTERED, IN A PLAYER'S WORDS (kanban #6902, 2026-12-23: the tile read out seven addresses, and a refused move said "Nothing was paid"
 * with its stake locked): why, and that it comes back. No time of day is named: the seats of today give a lock made to them by name back only at its expiry (kanban #7814). `locked`: whether this page made a lock for it - that alone decides, however the refusal is worded;
 * the wording says why, and it answers when the page does not know. null: nothing was locked, and `why` is no seat's refusal. A lock that some of the seats have already
 * taken for the entry may still be in.
 * `entry` is what is known of the entry under that lock, the one rule for all words about it (ARENA_LOCK_ENTRY): 'no' no seat has it, and only then "not taken" is said; 'maybe' not known yet, and that is said; 'in' it stands, and then the refusal is about something else (its game is open in another tab, no node answers): null. (The developers' and the reserves' parts come back too: in the fee lock since
 * protocol 27, reserves.js giftsInFeeLock.)
 */
export function notTakenWords(why, { free = false, locked = null, entry = null } = {}) {
  const s = String(why || ''), some = /did not take this entry's stake lock/.test(s);
  const refused = some || /^(the seats refused the (pick|entry)|the node refused the entry): |^this round is already full \(its seats hold its players\)/.test(s);
  if (free) locked = false;
  const { reason, stake } = refusalParts(s);
  if ((!refused && locked !== true) || s.includes(STAKE_ELSEWHERE) || (stake && !reason)) return null;   // the reason says already what becomes of the stake; one with no other reason is a press beside a kept stake, which locked nothing itself
  if (locked === true && entry === 'in' && !some) return null;
  if (locked === true && entry !== 'no' && !some) return 'The round’s nodes have not confirmed your entry yet. If they do not take it, your stake comes back to your wallet by itself. Keep Arena open';
  const said = some ? 'Too few of the round’s nodes have your stake, so your game did not open'
    : /already full|already seats/i.test(s) ? 'This round is already full: other players were first' : /opens at .*before its window/i.test(s) ? 'This market was not open yet'
    : /not confirmed before the table closed/i.test(s) ? 'The nodes did not confirm your stake before the table closed'
    : /expiry has passed/i.test(s) ? 'Your order ran out before the round’s nodes had it' : /entr(y|ies) closed|round is closed|after (it|its entry close)/i.test(s) ? 'The round closed before its nodes had your entry'
    : 'The round’s nodes did not take your entry';
  if (locked === false) return said + '. Nothing was staked';
  if (some) return said + '. If they do not take it, your stake comes back to your wallet by itself. Keep Arena open';
  return said + '. Your stake comes back to your wallet by itself while Arena is open in this browser, at the latest once its lock has expired, in about a day';
}
/**
 * WHAT THE TILE SAYS (kanban #5988): the game starts from its tile and nothing else is drawn, so every state has its words here. -> { words, done, of, busy, bad };
 * `busy` the tile waits for nothing but the page, not busy: a tap tries again.
 */
export function tileWords({ tapped = null, committee = null, join = null, wait = '', note = '', asked = false, open = true, sinceMs = 0, moved = '' } = {}) {
  const here = !!(tapped && join && join.round === tapped), step = tileSteps({ tapped, committee, join });
  if (wait) return { words: wait, done: null, of: 0, busy: true, bad: false };
  if (here && join.state === 'refused') {
    if (/played all \d+ attempts/.test(String(join.why || ''))) return { words: 'You played all of today\u2019s attempts. Come back tomorrow for a new round.', done: null, of: 0, busy: false, bad: false };
    const back = notTakenWords(join.why, { free: join.free === true, locked: typeof join.locked === 'boolean' ? join.locked : null, entry: join.entry || null }); if (back) return { words: `${back}. Tap to play the next round.`, done: null, of: 0, busy: false, bad: true };
    if (/^(No node this page knows confirms this round|This round does not count all nodes of the network)\./.test(join.why || '')) return { words: join.why, done: null, of: 0, busy: false, bad: true };   // kanban #8013: said as it is
    return { words: `Could not start: ${String(join.why || 'the round did not take you').replace(/\.+$/, '')}. Tap to try again.`, done: null, of: 0, busy: false, bad: true };
  }
  if (here && join.lockWait) return { words: String(join.lockWait), done: step.done, of: step.of, busy: true, bad: false };
  if (asked && !tapped && note) return { words: /reload this page\.$/.test(note) ? note : `${note}${/[.!?]$/.test(note) ? '' : '.'} Tap to try again.`, done: null, of: 0, busy: false, bad: true };
  if (!tapped && !open && sinceMs > 5000) return { words: 'No round is open right now. It starts by itself when the next one opens.', done: null, of: 0, busy: true, bad: false };
  return { words: here && moved ? moved : `${step.words} \u2026`, done: step.done, of: step.of, busy: true, bad: false };
}
/**
 * STRAIGHT INTO THE GAME (kanban #5121, the owner: "Beim zweiten sollte er direkt ins Spiel gehen"): a game opened afresh (its tile, not a way back,
 * not a confirmation) whose only kind is free is joined by itself. A stake is joined only by the player's own tap.
 */
export const hostedAutoJoin = (kinds, { fresh = false } = {}) => !!fresh && Array.isArray(kinds) && kinds.length === 1 && Number(kinds[0].stakeSats) === 0;

/**
 * THE ENTRY THE PLAYER STARTED IS HIS CONSENT (kanban #5122, the owner: "Solche Meldungen sind ueberfluessig"): the stake request of the round he
 * tapped (no entry made yet - confirmCheck held the round, origin and session key), naming exactly the stake the lobby listed when he tapped it,
 * and the lobby's stake now too where it still lists the round. Anything else - another amount, an order, a top-up - is still asked.
 */
export function confirmStakeStarted(record, request) {
  if (!record || !request || request.kind !== 'stake' || record.entry) return false;
  if (!Number.isSafeInteger(record.stake) || request.stake !== record.stake) return false;
  if (request.roundStakeSats !== undefined && request.roundStakeSats !== request.stake) return false;
  return true;
}

/**
 * THIS PLAYER'S RUN OF A DAY ROUND (kanban #5121) from the seats' GET /day-board answers: the run of `entryId` as most boards list it, with the day's
 * attempts - { score, attempt, attempts, outcome } - or null. Unsigned: the day's signed ranking comes at its end; this is what the player is told now.
 */
export function dayRunOf(boards, entryId) {
  const id = String(entryId || '').toLowerCase();
  const votes = new Map();
  let attempts = null;
  for (const b of boards || []) {
    if (!b || !b.day || !Array.isArray(b.runs)) continue;
    if (attempts === null && Number.isInteger(Number(b.day.attempts))) attempts = Number(b.day.attempts);
    const r = b.runs.find((x) => x && String(x.entryId || '').toLowerCase() === id);
    if (!r) continue;
    const k = JSON.stringify([Number(r.score), Number(r.attempt), String(r.outcome || '')]);
    const v = votes.get(k) || { n: 0, run: r }; v.n++; votes.set(k, v);
  }
  const best = [...votes.values()].sort((a, b) => b.n - a.n)[0];
  if (!best) return null;
  return { score: Number(best.run.score), attempt: Number(best.run.attempt), attempts, outcome: best.run.outcome || null };
}

/**
 * THE CARD AFTER A ROUND, IN PLAIN WORDS (kanban #5121, the owner: "Der erste Screenshot macht keinen Sinn, der User versteht das nicht"):
 * { title, lines, again }. A day round: the run saved, its score and attempt, the day final at midnight UTC (`again` while attempts are left).
 * Another round: its result (`got` from handoffSignedResult), or that it is not in yet. Which nodes signed stays on the page's Details line.
 */
export function hostedResult({ day = false, run = null, attempt = 0, got = null, headToHead = false } = {}) {
  if (day) {
    const n = run && Number.isInteger(run.attempt) ? run.attempt : Number(attempt) || 0;
    const of = run && Number.isInteger(run.attempts) && run.attempts > 0 ? run.attempts : null;
    const which = of ? `attempt ${n + 1} of ${of}` : `attempt ${n + 1}`;
    return { title: 'Run saved',
      lines: [run && Number.isFinite(run.score) ? `Your score: ${run.score} (${which}).` : `Your run is saved (${which}). Its score shows here once it is counted.`,
        'The day\'s ranking is final at 00:00 UTC.'],
      again: of === null || n + 1 < of };
  }
  if (!got || !got.ok) return { title: 'Your result is not in yet', lines: ['It shows here as soon as the round is counted. You can close this and play on.'], again: true };
  const o = String(got.outcome || '').toUpperCase(), sc = Number(got.score);
  const later = got.final ? [] : ['It may still change while the round is counted.'];
  if (o === 'VOID') return { title: 'Round called off', lines: ['Nobody won this round. A stake goes back to your wallet.', ...later], again: true };
  if (o === 'FORFEIT' || o === 'FORFEITED') return { title: 'Round forfeited', lines: ['No move was made in time.', ...later], again: true };
  if (headToHead) return { title: sc === 2 ? 'You won' : sc === 0 ? 'You lost' : 'Draw', lines: later, again: true };
  return { title: 'Your result', lines: [`Score: ${Number.isFinite(sc) ? sc : '-'}.`, ...later], again: true };
}

// THE GAME IN THE LOBBY'S TAB (kanban #5121, owner ruling #5128 2026-12-15: "Spiel wird in die Lobby eingebettet"; "Keine neuen Tabs fuer
// Einsaetze"; the client side kanban #5126, PR #285): the lobby opens the hoster's /play/<round> in a full-size frame of its own tab - only for
// a client that speaks to its parent (FRAME_FROM: Rock Paper Scissors from v18, Up or Down from v30, Orange Pill Run from v4, which is entered in
// the lobby and only goes back by a message); an older one keeps the navigation. The framed
// client sends its stake or order request (§25B.4, the confirmation window's messages, unchanged) to window.parent at once on the tap - the lobby
// listens before it frames - and takes the answer only from its parent; it goes back with FRAME_BACK { type, v: 1, round, url }, the url the
// lobby's own ?returned= address.
export const FRAME_BACK = 'arena-hosted-back';
export const FRAME_NEXT = 'window-end';   // kanban #5126: FRAME_BACK's `next` when a framed market's window ended
export const FRAME_FROM = Object.freeze({ 'rock-paper-scissors': 18, 'btc-updown-15m': 30, 'orange-pill-run': 4 });
/**
 * Whether this page opens a round of `game` ({ name, version }: the signed manifest's) in its own frame: a client from FRAME_FROM's version on;
 * not when switched off, nor inside the login page's frame (the login page opens the round).
 */
export function frameSpeaks({ off = false, loginFrame = false, game = null } = {}) {
  if (off || loginFrame || !game) return false;
  const from = Object.prototype.hasOwnProperty.call(FRAME_FROM, game.name) ? FRAME_FROM[game.name] : null;
  return from !== null && Number(game.version) >= from;
}
/**
 * The way back from the play frame: only from `win` (the frame's window), from `origin` (its hoster), for `round`, its url this page's own
 * (`here`: { origin, pathname }) naming ?returned=<round>. -> { search } (the url's query, for this page's address) | null
 */
export function frameBackOf(event, { win, origin, round, here }) {
  if (!event || event.source !== win || event.origin !== origin) return null;
  const d = event.data;
  if (!d || typeof d !== 'object' || d.type !== FRAME_BACK || d.v !== 1 || d.round !== round || typeof d.url !== 'string') return null;
  let u; try { u = new URL(d.url); } catch { return null; }
  if (!here || u.origin !== here.origin || u.pathname !== here.pathname || u.searchParams.get('returned') !== round) return null;
  // kanban #5126: a framed market whose window ended says so (next: FRAME_NEXT) - the lobby then frames the next window of the same version
  return d.next === FRAME_NEXT ? { search: u.search, next: true } : { search: u.search };
}
// kanban #5126: a framed market may say how tall its content is - FRAME_SIZE { type, v: 1, round, h } (css px) - and the lobby sizes its frame
// to that (at least the screen) instead of the fixed height it keeps for a client that does not say it (Up or Down v31)
export const FRAME_SIZE = 'arena-hosted-size';
export const FRAME_SIZE_MAX = 20000;
/** A size message from the play frame: only from `win`, from `origin`, for `round`; h a whole number of px in 1..FRAME_SIZE_MAX. -> h | null */
export function frameSizeOf(event, { win, origin, round }) {
  if (!event || event.source !== win || event.origin !== origin) return null;
  const d = event.data;
  if (!d || typeof d !== 'object' || d.type !== FRAME_SIZE || d.v !== 1 || d.round !== round) return null;
  const h = d.h;
  return typeof h === 'number' && Number.isInteger(h) && h >= 1 && h <= FRAME_SIZE_MAX ? h : null;
}
// kanban #6074: THE HOSTING SEAT DIES WHILE THE GAME LOADS IN THE LOBBY'S FRAME. Everything of the page comes from that one seat: the frame stayed empty, or
// showed its proxy's error, for good. A framed client says how far it is - FRAME_UP { type, v: 1, round, state }: `here` its scripts are all in, `broken` one of
// them is missing, `up` it has read the round - Up or Down from v35 (FRAME_UP_FROM). An older client says nothing; then only the frame's own load is known.
export const FRAME_UP = 'arena-hosted-up';
export const FRAME_UP_FROM = Object.freeze({ 'btc-updown-15m': 35 });
/** Whether a client of `game` ({ name, version }) says how far it is. */
export const frameSaysUp = (game) => !!game && Object.prototype.hasOwnProperty.call(FRAME_UP_FROM, game.name) && Number(game.version) >= FRAME_UP_FROM[game.name];
/** What the play frame says of itself: only from `win`, from `origin`, for `round`. -> 'here' | 'broken' | 'up' | null */
export function frameUpOf(event, { win, origin, round }) {
  if (!event || event.source !== win || event.origin !== origin) return null;
  const d = event.data;
  return d && typeof d === 'object' && d.type === FRAME_UP && d.v === 1 && d.round === round && ['here', 'broken', 'up'].includes(d.state) ? d.state : null;
}
/** How long a loading frame's seat may be silent: the game's own files fill a slow line, and a slow seat left is everything loaded again (kanban #6055). */
export const FRAME_SILENT_MS = 10000;
/** Whether a seat's own address answers: any answer below 500 within `ms`. A proxy's 502 and a refused connection are said at once, silence after `ms`. */
export async function seatAnswers(origin, { fetcher = fetch, ms = FRAME_SILENT_MS } = {}) {
  try { const r = await handoffWithin(Promise.resolve(fetcher(`${origin}/identity?nonce=${handoffNonce()}`, { signal: AbortSignal.timeout(ms), cache: 'no-store' })), ms, 'no answer'); return !!r && r.status < 500; } catch { return false; }
}
/**
 * THE LOBBY'S WATCH OVER A FRAME THAT LOADS (kanban #6074). `alive()` asks its seat every `everyMs`; `again(why)` is called once, and the watch is over: when the
 * seat missed two asks in a row before the game was up, when the frame's scripts did not all come (`broken`), or when the frame has loaded and its client,
 * one that says how far it is (`says`), has said nothing for `graceMs` (its page was the proxy's error). `said(state)`, `loaded()` the frame's words; `end()`
 * when the player did something in it or left: a game that is up is never moved. A client that says nothing is watched until its frame has loaded
 * and its seat answered once after that; when the seat had missed an ask while the frame loaded, `again('reload')`: what loaded may be its proxy's error page. `isLoaded`: a watch begun again over a frame that has loaded.
 */
export function frameWatch({ alive, again, says = false, isLoaded = false, everyMs = 2500, graceMs = 2500, later = (f, ms) => setTimeout(f, ms) }) {
  let over = false, missed = 0, word = null, away = false;
  const isLoadedBefore = isLoaded, end = () => { over = true; };
  const go = (why) => { if (over) return; over = true; again(why); };
  const look = async () => {
    if (over) return;
    const after = isLoaded;
    let yes = false; try { yes = (await alive()) === true; } catch { yes = false; }
    if (over) return;
    missed = yes ? 0 : missed + 1;
    if (missed >= 2) { go('its game node does not answer'); return; }
    if (!yes) away = true;
    if (yes && after && !says) { if (away && !isLoadedBefore) go('reload'); else end(); return; }
    later(look, everyMs);
  };
  later(look, everyMs);
  return { end,
    said(state) { if (over) return; word = state; if (state === 'up') end(); else if (state === 'broken') go('a part of the game did not come'); },
    loaded() { if (over || isLoaded) return; isLoaded = true; if (says) later(() => { if (!word) go('its game node sent no game'); }, graceMs); } };
}
/**
 * kanban #5126 (Up or Down v31 framed, live 2026-12-16 10:42Z: "Working …" alone for 59-128 s while the stake moved between federations): what the
 * confirmation overlay says while a confirmed stake or order is being made - the join's raw step (`raw`) in a player's words, the seconds since
 * Confirm (`startedMs`), and while money moves, that it may take a while and nothing is spent before the lock; `moved` once a step of the join
 * moved sats (b9k live 11:08Z: the join then waits for them under "waiting for the deposit").
 * -> { title, line, note? }
 */
export function confirmWorkingWords({ raw = '', startedMs = 0, nowMs = Date.now(), kind = 'order', moved = false } = {}) {
  const r = String(raw || '');
  const moving = /exchang|moving|swap|reissu|split|succession/i.test(r) && !/merg/i.test(r);
  // after a move (`moved`: a step of this join moved sats), the join waits for them as for a deposit - said as the move arriving
  const arriving = moved && /deposit|invoice|lightning/i.test(r);
  const words = arriving ? 'Waiting for your moved sats to arrive in the round\u2019s federation'
    : /deposit|invoice|lightning/i.test(r) ? 'Waiting for your deposit'
    : /being issued|issuing/i.test(r) ? 'Your sats are still being issued by the federation'
    : /merg/i.test(r) ? 'Merging your balance from your other wallets'
    : moving ? 'Moving your stake into the round\u2019s federation'
    : /lock|commit|submit|accept|refund/i.test(r) ? 'Locking your stake'
    : /wallet|federation|guardian|notes/i.test(r) ? 'Opening your wallet'
    : /entry|handout|session|post|order|seat/i.test(r) ? 'Sending your entry to the round\u2019s nodes'
    : kind === 'stake' ? 'Preparing your entry' : 'Preparing your order';
  const s = startedMs > 0 ? Math.max(0, Math.floor((nowMs - startedMs) / 1000)) : 0;
  const out = { title: kind === 'stake' ? 'Entering your round \u2026' : 'Placing your order \u2026', line: words + ' \u2026' + (s >= 1 ? ' ' + s + ' s' : '') };
  if (moving || arriving) out.note = 'Your sats are in another federation than this round\u2019s; moving them can take a minute or two. Nothing is spent until your stake is locked.';
  return out;
}
