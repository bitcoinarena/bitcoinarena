// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ROUND A PAGE WAS SENT TO, NAMED IN ITS OWN URL.
//
// The page has always refused to invent a round: `ARENA_ROUND` is undefined in
// the shipped template, on the written ground that "a round contract is agreed
// before anyone moves, and inventing one in the page would be inventing a
// lobby". That refusal stays exactly as it is. What was missing is the other
// half - there was NO WAY AT ALL to hand a shipped page a round that already
// exists, so two people could not join one, and the whole multiplayer path was
// unreachable from the daily however correct it was underneath.
//
// So: the same family as `?practice=0`. A URL may NAME things that exist - a
// round id, the daemons holding it, where headers and the bond can be asked
// for - and this resolves those names into the three globals the jslib reads.
// Nothing here mints a round, a contract, a committee or an id.
//
// AND THE NODE IS NOT TAKEN AT ITS WORD. A daemon asked for round X answers
// with bytes; those bytes are hashed here and must BE X, or they are refused.
// Without that the query would be an instruction to play whatever contract the
// first server felt like returning - a different stake, a different committee,
// a different core hash - which is precisely the substitution the round id
// exists to prevent. Same rule as the entry a resuming client re-hashes.
import { decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { takesAnyFederation, FRONTEND_FEE_VERSION, ITEMS_VERSION, TWO_ZERO_VERSION, POCKET_VERSION, runsPocketRule, bindsHandout } from '../../arena-protocol/src/constants.js';
import { OBJECTION_WINDOW_MS } from '../../arena-protocol/src/window.js';
import { objectionWindowAllowed } from '../../arena-protocol/src/constants.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { isCompressedPoint } from '../../arena-protocol/src/point.js';
import { advertInTransaction } from '../../arena-protocol/src/census.js';
import { httpProvider, headerSources, HEADER_SOURCES_ASKED, headerSourceKey, builtInUnasked } from './headers.js';
import { agreedChainFor, seatedCensusFor } from './committee.js';   // kanban #4174: the beacon from the agreed headers (a call-time import: committee.js imports this file)
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
export { headerSources, HEADER_SOURCES_ASKED };
import { seedHexFromInput } from './bip39.js';
import { NO_SHARES, dealHandout, encodeHandout, decodeHandout } from '../../arena-protocol/src/handout.js';
import { seatsOf, hostOf, provenKeyAt, seatVoice, proofsAhead } from './seat-identity.js';
import { NOT_PLAYED_WORDS, saysNotPlayed } from './played-now.js';   // kanban #8411 (played-now.js reaches this file through seat-identity.js: used inside functions only)
import { bindsIdentity } from '../../arena-protocol/src/identity-proof.js';   // kanban #4174: a 34+ round's proofs are bound to the host
// kanban #3833: one seat's /bond and /api/round-result answers are read up to a bound (readJsonUpTo, as #2802 / #2816 on other doors), not
// whole - a gzip body that inflates to ~100 MB held the paid join and froze the tab. Over the bound = that seat said nothing.
import { readJsonUpTo } from './item-buy.js';
export const PAID_JOIN_ANSWER_BYTES_MAX = 8 * 1024 * 1024;   // kanban #3753 (seat-identity.js reads sourceKey from here, inside its functions only)
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { worldSeedWord, worldIsShared, worldSlot, slotOfEntryId, WORLD_SLOTS } from '../../arena-protocol/src/seed.js';
import { playerSecretFor, refundFingerprint, identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { matchProofId } from '../../arena-protocol/src/match.js';   // kanban #4281: the identity an entry of 40 names
import { gameIsKnownGood, sharedWorldOf } from '../../arena-protocol/src/known-game.js';
import { listingOf } from '../../arena-protocol/src/game-registry.js';
import { copiedRunApplies, copiedRunRuleHashFor } from '../../arena-protocol/src/copied-run.js';   // §13D, kanban #3612
import { entryFeeMsat, feeMatchesEntry, NODE_FEE_BPS } from '../../arena-protocol/src/fee.js';
import { namedClaims } from '../../arena-protocol/src/arena-lock.js';
import { feeOfKnownGame } from '../../arena-protocol/src/known-game.js';
import { paysReserves, RESERVES_NODE_FEE_BPS, giftsInFeeLock, giftsFeeBps } from '../../arena-protocol/src/reserves.js';
import { roundSplitBps } from '../../arena-protocol/src/fee-proposal.js';

/** Whether the round's version is listed by the round's OWN verified census (kanban #6029: two versions side by side stand on two censuses); null: by the page's newest one. */
const ownListing = (round) => { const entries = seatedCensusFor(round); return Array.isArray(entries) ? listingOf(round.gameId instanceof Uint8Array ? toHex(round.gameId) : round.gameId, { entries }) : null; };

/**
 * THE ENTRY FEE A ROUND CHARGES, as this page knows it: the rate the page set on the round (an unpinned market the
 * player confirmed - its manifest's), else the pinned game's, else the network's 5 %. A MARKET'S IS ITS NODE FEE AND ITS
 * DONATION TOGETHER (1 % by default): both sit in its fee lock and are due only when it resolves (2026-10-09).
 */
const knownEntryBps = (gameId) => { const k = feeOfKnownGame(gameId); return k ? k.nodeBps + (k.donationBps ?? 0) : NODE_FEE_BPS; };
// A VERSION-11 GAME ROUND'S NODES TAKE 4 % (§27A.9.1); a market keeps its own (its fee lock holds its donation too)
const knownIsMarket = (gameId) => { const k = feeOfKnownGame(gameId); return !!(k && k.donationBps !== undefined && k.donationBps !== null); };
export const roundPaysReserves = (round) => !!round && paysReserves(round) && !knownIsMarket(round.gameId);
// FROM PROTOCOL 27 (kanban #1486) A GAME ROUND'S FEE LOCK HOLDS THE DEVELOPERS' AND THE RESERVES' PARTS beside the nodes': the whole 10 %,
// no donation and no reserve output at the lock - a refused or void entry gets them back with its stake, an accepted one pays them at settlement
export const roundGiftsInFee = (round) => roundPaysReserves(round) && giftsInFeeLock(round);
/** A protocol-27 round's split in force at its census height, as the page read it (GET /fees?height=); undefined (today's) without one. */
export const splitForRound = (round) => (round && round.feeSet ? roundSplitBps(round.feeSet) : undefined);
// `round.feeSet`: the fees in force at the round's census height, as the page read them from the nodes (GET /fees?height=)
export const feeBpsForRound = (round) => (round && Number.isInteger(round.feeBps) ? round.feeBps
  : roundGiftsInFee(round) ? giftsFeeBps(round.feeSet ? roundSplitBps(round.feeSet) : undefined)
  : roundPaysReserves(round) ? (round.feeSet ? roundSplitBps(round.feeSet).nodes : RESERVES_NODE_FEE_BPS) : knownEntryBps(round && round.gameId));
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { readWithOneRetry, READ_MS, bytesUpTo, reasonUpTo, lineUpTo } from './reread.js';   // reasonUpTo: kanban #3946; lineUpTo: #4017
// ONE SEAT'S SHORT BINARY ANSWERS ARE READ UP TO A BOUND (kanban #4027, follow-up of #4017): GET /randomness (a 32-byte hash), GET
// /claim-key (a 100-byte attestation and its 64-byte signature) and GET /identity (a 32-byte key) were read whole with r.arrayBuffer(),
// so one seat's gzip answer inflating to ~100 MB was held by the tab. 1 KiB is over 6 times the largest; over it = that seat did not answer.
const SEAT_KEY_ANSWER_BYTES_MAX = 1024;
// GET /committee?role=settlement: 32 bytes per signer seat (a committee is 7): 64 KiB holds 2,048 of them
const SETTLEMENT_SIGNERS_BYTES_MAX = 64 * 1024;
// NO IMPORT ALIAS (kanban #3268): the bundle drops imports, and series.js declares its own private seriesIdOf(template, periodMs, count)
import { seriesId, seriesRoundCheck } from '../../arena-protocol/src/series.js';
import { parseSeriesLine } from '../../arena-protocol/src/series-line.js';
import { decodeClaimKeyAttestation, claimKeyIsAttested } from '../../arena-protocol/src/claim-key.js';

/**
 * HOW MANY SHARES OPEN THIS ROUND'S STAKES - the round's number, not the
 * player's: 2 of 2, 5 of 7 (`receiptsNeeded` over the settlement slots). The
 * page deals at it, the node's door refuses any other, and the settle opens at
 * it (M3.3-26). The page used to deal `needed: settlementSlots` - 7 of 7 on
 * seven signer nodes, which the door now refuses - and to post at 5 on a 2-of-2.
 */
export const sharesNeededFor = (round) => receiptsNeeded(round.settlementSlots);

/** How the query names each thing. One key, one meaning, all optional but `round`. */
export const JOIN_KEYS = ['round', 'node', 'headers', 'bond', 'advert'];

const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);
const origin = (u) => { try { return new URL(u).origin; } catch { return null; } };
// Two daemons behind one HTTPS reverse proxy differ by first path segment
// (/blwp-a vs /blwp-b). Origin alone would count them as one source and an
// https page could not fetch http:// nodes on a private network (Safari mixed content).
export const sourceKey = (u) => {
  try {
    const x = new URL(u);
    const head = x.pathname.split('/').filter(Boolean)[0] || '';
    return head ? `${x.origin}/${head}` : x.origin;
  } catch { return null; }
};

/**
 * What the URL names, or null when it names no round.
 *
 * Parsing is separated from fetching so the refusals can be measured without a
 * server: a page that mis-spells a key should be told which key, not left
 * waiting on a request nobody will answer.
 */
/**
 * THE CORE A ROUND NAMES, as hex (path A, 2026-10-04: the page carries two cores and plays each round on its own). Read
 * here, not in the page, so the page still names no contract field: it asks which core, and joins.
 */
export const roundCoreHex = (round) => (round && round.simCoreHash instanceof Uint8Array && round.simCoreHash.length === 32
  ? toHex(round.simCoreHash) : '');

export function joinQuery(search) {
  const q = new URLSearchParams(
    typeof search === 'string' ? (search.startsWith('?') ? search.slice(1) : search) : search);

  const round = (q.get('round') || '').trim().toLowerCase();
  if (!round) return null;                     // no round named: the daily, unchanged
  if (!/^[0-9a-f]{64}$/.test(round))
    throw new Error('the URL names a round that is not a 32-byte id: ' + round);

  const nodes = list(q.get('node'));
  if (!nodes.length)
    throw new Error('the URL names a round and no node holding it - add node=<url>');
  for (const n of nodes)
    if (!origin(n)) throw new Error('this is not a node address: ' + n);

  // THE HEADERS DEFAULT TO THE NODES AND THAT IS STILL TWO SOURCES, because
  // two daemons are two parties. `agreedChain` refuses one source by name, so
  // a page told about a single node has to be told where the second chain view
  // is - it is not quietly downgraded to trusting one.
  const headers = list(q.get('headers'));
  const chainFrom = headers.length ? headers : nodes;
  if (new Set(chainFrom.map(sourceKey)).size < 2)
    throw new Error('a chain is read from two independent sources and this URL names '
      + new Set(chainFrom.map(sourceKey)).size + ' - add a second node= or headers=');

  const bond = (q.get('bond') || '').trim();
  if (!bond) throw new Error('the URL names nowhere to ask for the bond - add bond=<url>');
  if (!origin(bond)) throw new Error('this is not a bond address: ' + bond);

  // THE ADVERTISEMENT IS OPTIONAL (kanban #3968, §25A.3: a lobby from bootstrap hints names none): a bond's own transaction carries its
  // signed body in its witness, and acceptAdvert takes a body only if an output commits to it - a named one was only one more offered
  const advert = (q.get('advert') || '').trim();
  if (advert && !/^[0-9a-f]{128}$/i.test(advert) && !origin(advert))
    throw new Error('an advertisement is 64 signed bytes or a place to fetch them from');

  // THE FEDERATION A LOCK ROUND'S STAKE GOES INTO, as its invite code. The
  // round names only the federation's id; the invite says where its guardians
  // answer, and the lock client refuses one whose federation is not the round's.
  // Optional here: only a round whose stake is a lock needs it, and that is
  // refused later, by name, when it is missing.
  const federation = (q.get('federation') || '').trim().toLowerCase();
  // bech32m: the prefix `fed1`, the separator `1`, then the data (no `1` in it).
  if (federation && !/^fed11[02-9ac-hj-np-z]+$/.test(federation))
    throw new Error('that is not a federation invite code (fed1...): ' + federation.slice(0, 24));

  return { round, nodes, chainFrom, bond, advert: advert || null, federation: federation || null };
}

/**
 * The contract the id names, from the first node that answers with it.
 *
 * Every node is asked before the join fails, because a daemon being down is
 * ordinary and is not the same fact as a round not existing - and the reason
 * each one gave is carried into the error, so "nobody had it" and "everybody
 * answered with something else" do not look alike.
 */
/**
 * A ROUND'S CONTRACT IS READ ONCE (2026-10-16: "Lower the amount of concurrent connections and network load";
 * measured on live UI 158, one run, 60 s window: GET /round 208). The id is the contract's own hash, so a contract that matched its
 * id and passed the checks below is the round for good; kept per id, at most ROUNDS_KEPT_MAX, the oldest dropped first.
 *
 * BOUNDED PER ROUND AND PER SEAT (kanban #3797): concurrent callers for the same id share one in-flight read, any seat that
 * answered 404 for that id backs off (ROUND_404_FIRST_MS doubling up to ROUND_404_MAX_MS, kept up to ROUND_404_KEPT_MAX),
 * and every loop stops the moment the contract is held.
 */
// ONE SEAT, ONE VOTE (kanban #2046, #1523): the seat's whole URL (origin and path, slashes collapsed, no trailing slash), not
// sourceKey's origin + first path segment - six seats behind one host under a shared prefix (https://h/arena/seat-0..5) are
// six voters, not one; one URL named twice is still one.
const seatKey = (u) => {
  try {
    const x = new URL(u);
    return (x.origin + x.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '')).toLowerCase();
  } catch { return String(u).replace(/\/+$/, ''); }
};
export const ROUNDS_KEPT_MAX = 2000;
export const ROUND_404_FIRST_MS = 3000;
export const ROUND_404_MAX_MS = 60000;
export const ROUND_404_KEPT_MAX = 4096;
const ROUNDS_KEPT = new Map();
const ROUNDS_ASKING = new Map();
const ROUND_404 = new Map();
const round404Key = (id, node) => `${id} ${seatKey(node)}`;
export function round404Until(id, node, nowMs = Date.now()) {
  const rec = ROUND_404.get(round404Key(id, node));
  return rec && nowMs < rec.until ? rec.until : 0;
}
export function noteRound404(id, node, nowMs = Date.now()) {
  const k = round404Key(id, node);
  const prev = ROUND_404.get(k);
  const misses = (prev ? prev.misses : 0) + 1;
  const until = nowMs + Math.min(ROUND_404_MAX_MS, ROUND_404_FIRST_MS * 2 ** (misses - 1));
  ROUND_404.delete(k);
  ROUND_404.set(k, { until, misses });
  if (ROUND_404.size > ROUND_404_KEPT_MAX) ROUND_404.delete(ROUND_404.keys().next().value);
  return until;
}
export function clearRound404(id, node) { ROUND_404.delete(round404Key(id, node)); }
export function forgetRound404s() { ROUND_404.clear(); }
export function keptRoundContract(id) {
  const kept = ROUNDS_KEPT.get(id);
  return kept ? kept.contract : null;
}
/** `contract` as fetchRound or the owed scan checked it: its id fits, and a series round's fields are the ones its series derives, or several seats hand the same. */
export function keepRoundContract(id, contract, from) {
  ROUNDS_KEPT.set(id, { contract, from });
  if (ROUNDS_KEPT.size > ROUNDS_KEPT_MAX) ROUNDS_KEPT.delete(ROUNDS_KEPT.keys().next().value);
}
export const forgetRounds = () => { ROUNDS_KEPT.clear(); SERIES_KEPT.clear(); SERIES_ASKING.clear(); SERIES_MISSED.clear(); seriesSeat = null; seriesSilent.clear(); ROUND_404.clear(); ROUNDS_ASKING.clear(); };
// A SERIES ROUND IS BELIEVED ONLY AS ITS SERIES DERIVES IT (kanban #3041, audit attest r3-1, bypass of #1852): a series round's id hashes only its
// series id and index, so one seat answering GET /round first with the window moved by a period was taken (and kept): the page recorded the wrong
// 15 minutes and the attestors' honest outcome read as "another window". The series' template is read from the seats - believed only once it
// hashes to the series id - and the contract must be byte for byte the round the template derives (series.js seriesRoundCheck); else the next seat
const SERIES_KEPT = new Map();
// ONE SEAT'S SERIES LINE IS READ UP TO A BOUND (kanban #4017, follow-up of #3945 / #3946): it was read with r.text() whole, so one seat
// streaming ~100 MB as its line was held by every page that read a series round. A line is its template contract in hex - a contract
// is at most ROUND_ANSWER_MAX (64 KiB, below) as a round, so 128 KiB as hex - and a few words (grid, period=, count=, cut=, creator=):
// 256 KiB is twice the largest, and the seats' own bound on the same read (series-pull.js PULL_LINE_BYTES). Over it = that seat said nothing.
export const SERIES_LINE_BYTES_MAX = 256 * 1024;
/**
 * A SILENT SEAT IS NOT WAITED FOR (kanban #6083): the seats were asked one after another and one that takes the connection and never answers held the read for
 * READ_MS, 30 s; a Rock Paper Scissors reveal has 10 s. A seat that answers is still the only one asked; one that has said nothing for SEAT_AHEAD_MS and
 * all the others are asked at once - with `calm` (the lobby's list, many rounds together, kanban #6024) one more after each SEAT_AHEAD_CALM_MS, for
 * on a slow line every seat is silent for a second. A SLOW read keeps racing, up to its own limit; the reads that LOST the race are ended through `stop`.
 * A LOST read (`ask` answers LOST: the fetch failed by itself, with no HTTP answer and before that limit) says nothing about its seat: when no seat answered
 * at all it is the player's link (kanban #7766), and the lost ones are asked again after 1, 2, 4 and 8 s - never for a calm caller. One answer, a 404 too,
 * shows the link is up: dead seats beside it delay nobody.
 * `ask(node, stop)` -> what it holds, null, or LOST (never throws). -> the first that holds it, else null
 */
export const SEAT_AHEAD_MS = 1000, SEAT_AHEAD_CALM_MS = 3000;
const SEAT_AGAIN_MS = 1000, SEAT_AGAIN_MAX_MS = 8000, LOST = Symbol('lost');
const lostRead = (e) => (e && (e.name === 'TimeoutError' || e.name === 'AbortError' || e.silent) ? null : LOST);
const endedBy = (stop, ms) => (AbortSignal.any ? AbortSignal.any([stop, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
function firstOfSeats(nodes, ask, calm = false) {
  return new Promise((done) => {
    const stop = new AbortController();
    let queue = [...nodes], lost = [], running = 0, all = false, over = false, timer = null, again = null, pause = SEAT_AGAIN_MS, heard = false;
    const end = (x) => { over = true; clearTimeout(timer); clearTimeout(again); stop.abort(); done(x); };
    const next = () => {
      if (over) return;
      clearTimeout(timer);
      if (!queue.length) { emptied(); return; }
      running += 1;
      if (!all) timer = setTimeout(calm ? next : () => { all = true; while (queue.length) next(); }, calm ? SEAT_AHEAD_CALM_MS : SEAT_AHEAD_MS);
      const node = queue.shift();
      ask(node, stop.signal).then((x) => {
        running -= 1;
        if (over) return;
        if (x === LOST) lost.push(node); else heard = true;
        if (x && x !== LOST) end(x); else if (!all || !queue.length) next();
      });
    };
    const emptied = () => {
      if (again) return;
      if (!calm && !heard && lost.length && pause <= SEAT_AGAIN_MAX_MS) {
        again = setTimeout(() => { again = null; queue = lost; lost = []; all = false; next(); }, pause);
        pause *= 2;
      } else if (!running) end(null);
    };
    next();
  });
}
// ONE SERIES, ONE READ (kanban #6024, measured on a preview page 2026-12-23: 1,105 requests in 2 s from one lobby start, 106 template reads at each of nine seats,
// and in another run the browser refused everything the page asked in that second). Each of a series' listed rounds asked for its template by itself, and a line
// slow for one second sent them all to every seat. A template is named by its hash, so one checked answer is every round's: the callers of one series share its
// read, SERIES_AT_ONCE reads are open at most, the seat that answered last goes first, the next one is asked when a seat fails or stays silent -
// one more, not all - and what was read is kept in the browser's cache (not in localStorage, whose room is the wallet's) and checked by its hash again when taken
const SERIES_ASKING = new Map(), SERIES_MISSED = new Map();
export const SERIES_AT_ONCE = 8;
const SERIES_READ_MS = 8000, SERIES_MISS_MS = 3000, SERIES_STORED_MS = 1000, SERIES_STORED_MAX = 128, SERIES_CACHE = 'arena-series';
let seriesSeat = null, seriesOpen = 0;
const seriesWaiting = [];
const seriesKeep = (id, t) => { SERIES_KEPT.set(id, t); if (SERIES_KEPT.size > 256) SERIES_KEPT.delete(SERIES_KEPT.keys().next().value); return t; };
const seriesParsed = (id, line) => { const t = parseSeriesLine(line); return toHex(seriesId(t)) === id ? t : null; };
const seriesCache = async () => (typeof globalThis.caches === 'object' && globalThis.caches ? globalThis.caches.open(SERIES_CACHE) : null);
// ONLY WHAT THE SERIES' ID COVERS IS KEPT PAST THE PAGE (kanban #6024): `cut=` and `creator=` are the word of the seat that handed the line, no part of the hash - one seat's
// false cut would have refused the series' rounds after every reload. A line with a cut is not kept at all, a kept one that names one is not taken
const seriesHashed = (line) => { const words = String(line).trim().split(/\s+/); return words.some((w) => /^cut=/.test(w)) ? null : words.filter((w) => !/^creator=/i.test(w)).join(' '); };
const seriesUrl = (id) => `https://series.invalid/${id}`;
async function seriesStored(id) {
  try { const c = await seriesCache(), r = c && await c.match(seriesUrl(id)), line = r ? seriesHashed(await lineUpTo(r, SERIES_LINE_BYTES_MAX)) : null; return line ? seriesParsed(id, line) : null; } catch { return null; }
}
async function seriesStore(id, line) {
  try {
    const kept = seriesHashed(line), c = kept && await seriesCache(); if (!c) return;
    await c.put(seriesUrl(id), new Response(kept));
    const all = await c.keys(); for (const k of all.slice(0, Math.max(0, all.length - SERIES_STORED_MAX))) await c.delete(k);
  } catch { /* not kept: read again after a reload */ }
}
// A SILENT SEAT GIVES ITS PLACE BACK (critic of #6024: it held one for 8 s, and 16 series took 16 s with one silent seat, 32 s with two): a read without an answer after
// SEAT_AHEAD_MS goes on beside the line, SERIES_AT_ONCE of them at most, so no more than twice that are open; its seat is asked last until it answers again
const SERIES_NEXT_MS = 2000, SERIES_SILENT_MS = 30000, seriesBeside = new Set(), seriesLate = new Set(), seriesSilent = new Map();
const seriesTurn = () => new Promise((go) => { if (seriesOpen < SERIES_AT_ONCE) { seriesOpen += 1; go(); } else seriesWaiting.push(go); });
const seriesDone = () => { const go = seriesWaiting.shift(); if (go) go(); else seriesOpen -= 1; };
const seriesAside = (one) => { if (seriesBeside.size >= SERIES_AT_ONCE) { seriesLate.add(one); return; } seriesLate.delete(one); seriesBeside.add(one); seriesDone(); };
const seriesOver = (one) => { if (!seriesBeside.delete(one)) { seriesLate.delete(one); seriesDone(); } else if (seriesLate.size) seriesAside(seriesLate.values().next().value); };
const seriesIsSilent = (node) => Date.now() - (seriesSilent.get(node) ?? -Infinity) < SERIES_SILENT_MS;
// `calm` the lobby's many reads; without it somebody waits (a reveal has 10 s, a join): that read takes no place in the line, and after SEAT_AHEAD_MS all the seats are asked
async function seriesFromSeats(id, nodes, fetcher, calm, onlySilent = () => {}) {
  const order = [...nodes].sort((a, b) => (seriesIsSilent(a) - seriesIsSilent(b)) || ((b === seriesSeat) - (a === seriesSeat)));
  const read = async (node, signal, lost = () => null) => {
    let r;
    try { r = await readWithOneRetry(fetcher, node.replace(/\/+$/, '') + '/series-template?id=' + id, { signal }); } catch (e) { return lost(e); }
    try {
      if (!r.ok) return null;
      const line = await lineUpTo(r, SERIES_LINE_BYTES_MAX);   // kanban #4017: read to a bound
      const t = seriesParsed(id, line);
      if (!t) return null;
      seriesSilent.delete(node); seriesSeat = node; seriesStore(id, line);
      return t;
    } catch { return null; /* the next seat */ }
  };
  if (!calm) return firstOfSeats(order, (node, stop) => read(node, endedBy(stop, SERIES_READ_MS), lostRead));
  return new Promise((done) => {
    const left = [...order], mine = new Set(); let running = 0, lateSeats = 0, over = false;
    const end = (t) => { over = true; for (const x of mine) x.stop.abort(); done(t); };
    const saidNo = () => { if (!over && !left.length && [...mine].every((x) => x.silent)) onlySilent(); };
    const next = async () => {
      if (over || !left.length) return;
      running += 1;
      await seriesTurn();                       // the time of silence counts from the ask, not from its place in the line
      if (over || !left.length || SERIES_KEPT.has(id)) { seriesDone(); running -= 1; if (!over && SERIES_KEPT.has(id)) end(SERIES_KEPT.get(id)); else if (!over && !running) end(null); return; }
      const node = left.splice(Math.max(0, left.findIndex((n) => !seriesIsSilent(n))), 1)[0], one = { stop: new AbortController(), passed: false };
      mine.add(one);
      const silent = setTimeout(() => { seriesSilent.set(node, Date.now()); one.silent = true; lateSeats += 1; seriesAside(one); saidNo(); }, SEAT_AHEAD_MS), late = setTimeout(() => one.stop.abort(), SERIES_READ_MS);
      // the next seat, after a longer wait for each seat that was late: on a slow line every seat is. One that said no at once adds nothing (kanban #7859). With no room beside the line the series gives up its own oldest read for it
      const ahead = setTimeout(() => {
        if (over || !left.length) return;
        if (seriesBeside.size >= SERIES_AT_ONCE) { const old = [...mine].find((x) => seriesBeside.has(x) || seriesLate.has(x)); if (old) { old.passed = true; old.stop.abort(); } }
        next();
      }, SERIES_NEXT_MS * 2 ** Math.min(2, lateSeats));
      const t = await read(node, one.stop.signal);
      clearTimeout(silent); clearTimeout(late); clearTimeout(ahead);
      running -= 1; mine.delete(one); seriesOver(one);
      if (over) return;
      if (t) end(t); else if (left.length) { if (!one.passed) next(); } else if (!running) end(null); else saidNo();
    };
    if (left.length) next(); else done(null);
  });
}
const SERIES_ONLY_SILENT = new Map();
/** Resolves once every seat but silent ones said it does not hold the series; the calm read under way goes on. Never, when no calm read is under way. */
export const seriesOnlySilent = (id) => { const x = SERIES_ONLY_SILENT.get(id); return x ? x.said : new Promise(() => {}); };
export async function seriesTemplateOf(id, nodes, fetcher = fetch, calm = false) {
  // AN URGENT CALLER NEVER WAITS FOR A CALM READ (critic of #6024: a reveal after a reload joined the lobby's slow read of the same series, 9 s with four silent seats where
  // it had its round after 1 s): it reads for itself. A calm one takes whichever read is under way
  const mineKey = calm ? `calm ${id}` : id, missKey = `${mineKey} ${nodes.join(',')}`;
  for (;;) {
    if (SERIES_KEPT.has(id)) return SERIES_KEPT.get(id);
    if (Date.now() - (SERIES_MISSED.get(missKey) ?? -Infinity) < SERIES_MISS_MS) return null;
    const going = SERIES_ASKING.get(id) || SERIES_ASKING.get(mineKey);
    if (!going) break;
    await going;
  }
  const alone = {}; alone.said = new Promise((go) => { alone.go = go; });
  if (calm) SERIES_ONLY_SILENT.set(id, alone);
  const mine = (async () => {
    // a browser cache that does not answer holds nobody (critic of #6024)
    const t = await Promise.race([seriesStored(id), new Promise((go) => setTimeout(go, calm ? SERIES_STORED_MS : SERIES_STORED_MS / 4))]) || await seriesFromSeats(id, nodes, fetcher, calm, alone.go);
    if (t) return seriesKeep(id, t);
    SERIES_MISSED.set(missKey, Date.now()); if (SERIES_MISSED.size > 256) SERIES_MISSED.delete(SERIES_MISSED.keys().next().value);
    return null;
  })().catch(() => null).finally(() => { if (SERIES_ASKING.get(mineKey) === mine) SERIES_ASKING.delete(mineKey); if (SERIES_ONLY_SILENT.get(id) === alone) SERIES_ONLY_SILENT.delete(id); });
  SERIES_ASKING.set(mineKey, mine);
  return mine;
}
/** THE SAME BY ITS HASH ALONE (kanban #6892), for a reader of rounds that are over: `cut=`, the index a series ends early at, is the word of the seat that handed the line and no part of the
 *  hash. It is taken off, and such a template is not left for others: they read it themselves. */
export async function seriesTemplateHashed(id, nodes, fetcher = fetch) {
  const t = await seriesTemplateOf(id, nodes, fetcher, true); if (!t || t.seriesCutFrom === undefined) return t;
  if (SERIES_KEPT.get(id) === t) SERIES_KEPT.delete(id);
  const { seriesCutFrom, ...hashed } = t; return hashed;
}
const ROUND_ANSWER_MAX = 64 * 1024;   // kanban #3848: as the seats' own GET /round read (game-market.js, #1829)
/** `keep` false: asked of the seats and neither taken from the kept contracts nor put there - for the lobby, which keeps one only once its nodes have signed for it (lobby.js, kanban #6991) */
export async function fetchRound(id, nodes, { fetcher = fetch, nowMs = null, calm = false, keep = true } = {}) {
  const kept = keep ? ROUNDS_KEPT.get(id) : null;
  if (kept) return { contract: kept.contract, from: kept.from, refused: [], kept: true };
  const clock = () => (nowMs === null ? Date.now() : nowMs);
  const seenInFlight = new Set();
  let lastInFlightError = null;
  // the same for a round (critic of #6024): only a calm caller waits for the lobby's calm read
  const mineKey = !keep ? `unkept ${id} ${nodes.length === 1 ? nodes[0] : ''}` : calm ? `calm ${id}` : id, under = () => (keep && ROUNDS_ASKING.get(id)) || ROUNDS_ASKING.get(mineKey);
  while (under()) {
    const inflight = under();
    if (!keep) return inflight.promise;   // two reads of the lobby at once share the ask
    try { await inflight.promise; } catch (e) { lastInFlightError = e; }
    for (const sk of inflight.tried) seenInFlight.add(sk);
    const keptAfter = ROUNDS_KEPT.get(id);
    if (keptAfter) return { contract: keptAfter.contract, from: keptAfter.from, refused: [], kept: true };
    if (!nodes.some((n) => !seenInFlight.has(seatKey(n)))) {
      if (lastInFlightError) throw lastInFlightError;
      throw new Error('no node holds the round this URL names: all named nodes were already asked');
    }
  }
  const entry = { promise: null, tried: new Set() };
  let done = false;
  const run = (async () => {
    try {
      const refused = [], asked = new Set();
      const got1 = await firstOfSeats(nodes, async (node, stop) => {
        const keptNow = keep ? ROUNDS_KEPT.get(id) : null;
        if (keptNow) return { contract: keptNow.contract, from: keptNow.from, refused: [], kept: true };
        const sk = seatKey(node);
        if (asked.has(sk) || seenInFlight.has(sk)) return null;
        asked.add(sk);
        entry.tried.add(sk);
        if (round404Until(id, node, clock())) {
          refused.push(`${node}: answered 404 (backing off)`);
          return null;
        }
        const at = node.replace(/\/+$/, '') + '/round?id=' + id;
        let r;
        try { r = await readWithOneRetry(fetcher, at, { signal: endedBy(stop, READ_MS) }); } catch (e) {
          asked.delete(sk);
          refused.push(`${node}: ${e.message}`);
          return lostRead(e);
        }
        try {
          if (!r.ok) {
            if (r.status === 404) noteRound404(id, node, clock());
            refused.push(`${node}: answered ${r.status}`);
            return null;
          }
          // kanban #3848: read up to ROUND_ANSWER_MAX (a round contract is under 1 kB), not whole - one seat streaming 64 MiB made every
          // page reading this round buffer all of it before an honest seat was asked; over the cap that seat is refused, the next asked
          const bytes = await bytesUpTo(r, ROUND_ANSWER_MAX);
          const contract = decodeRoundContract(bytes);
          const got = toHex(roundId(contract));
          if (got !== id) {
            refused.push(`${node}: answered with round ${got}`);
            return null;
          }
          // §13A, WINDOW-10-SPEC (RULED 2026-10-01): a round whose objection window is not exactly 600 000 ms is
          // invalid - the page lists it nowhere and joins it never, whatever a node answers.
          // ...OR A HEAD-TO-HEAD ROUND'S 60 s (5 s on a regtest; §13A RULED 2026-11-10, kanban #1398). Audit 5 (#1399): this read still refused anything
          // but 600 s, so a day of 60 s RPS rounds would have left the page with no round to list or join
          if (!objectionWindowAllowed(contract.objectionWindowMs))
            throw new Error(`round ${id} names an objection window of ${contract.objectionWindowMs} ms, not one a round may name (${OBJECTION_WINDOW_MS} ms, or a head-to-head round's): that contract is invalid and the page does not join it`);
          if (contract.seriesId !== undefined && contract.seriesId !== null) {
            const t = await seriesTemplateOf(toHex(contract.seriesId), nodes, fetcher, calm);
            if (!t) { refused.push(`${node}: no seat handed the template of its series, so its window cannot be checked`); return null; }
            const chk = seriesRoundCheck(contract, [t]);
            if (!chk.ok) { refused.push(`${node}: ${chk.why}`); return null; }
          }
          clearRound404(id, node);
          // one the lobby proved while this answer was on its way stands: this one is a single seat's word on the nodes (kanban #6991)
          const proven = keep ? ROUNDS_KEPT.get(id) : null;
          if (proven) return { contract: proven.contract, from: proven.from, refused: [], kept: true };
          if (keep) keepRoundContract(id, contract, node);
          return { contract, from: node, refused };
        } catch (e) {
          refused.push(`${node}: ${e.message}`);
          return null;
        }
      }, calm);
      if (got1) return got1;
      throw new Error('no node holds the round this URL names: ' + [...new Set(refused)].join('; '));
    } finally {
      done = true;
      if (ROUNDS_ASKING.get(mineKey) === entry) ROUNDS_ASKING.delete(mineKey);
    }
  })();
  entry.promise = run;
  if (!done) ROUNDS_ASKING.set(mineKey, entry);
  return run;
}

/**
 * THE ROUND'S RANDOMNESS, AGREED BY EVERY NODE THE URL NAMED.
 *
 * The player's own world is seeded H(randomness || pubkey || world secret ||
 * join tick), so a page that does not know the randomness cannot put its core
 * in the world the committee will replay it in. It did not know it: the page
 * seeded its core with a CONSTANT, and on a real 2-of-2 round the truck the
 * player drove stood at z 10.20 m while the committee's copy of the same truck
 * stood at 57.80 m - a different bay, in a different world, before either of
 * them moved. Every other player saw that second truck.
 *
 * ASKED OF ALL OF THEM, NOT THE FIRST. A beacon is a published block hash and
 * a node that named a different one would put this player alone in a world
 * nobody replays - which is the fault this function exists to end, arriving by
 * another road. So this is the chain rule again, in the small: every node the
 * URL named is asked, and a disagreement is a refusal by name rather than a
 * first answer - unless more than half of the named nodes agree (kanban #1523).
 *
 * WHAT THIS IS NOT is proof that the hash is the block 5A.5 names. Deriving
 * the height from the chain is letter 32's work and the page does not do it;
 * what the page can do is refuse to be told two different things, and say so.
 */
// A ROUND'S RANDOMNESS, ONCE AGREED, IS KEPT FOR THE PAGE (2026-10-02, the join's 2-3 s): the beacon of a round never
// changes, and the session asked all its nodes again after the page had - kept per round and node list, the promise
// itself, so a second asker shares the first's reads; a refusal is not kept.
const RANDOMNESS = new Map();
// `keys` + `verify` (kanban #4174, ruling #4395 2): the round's committee keys (contract.nodes) and BIP-340 verify - the vote then counts
// COMMITTEE MEMBERS BY PROVEN KEY (GET /identity at each URL, seat-identity.js provenKeyAt), each key once, more than half of the committee;
// a URL that proves no committee key is no voter (there is no host bar any more, #4395 3). `bound`: a round whose proofs are bound to the host (34+).
export async function fetchRandomness(id, nodes, { fetcher = fetch, committee = 0, keys = null, verify = null, bound = false, ms = 8000 } = {}) {
  if (!Array.isArray(nodes) || !nodes.length)
    throw new Error('no node to ask for this round\'s randomness');
  const seats = Number.isInteger(committee) && committee > 0 ? committee : 0;
  const key = id + '|' + nodes.join(',');
  // THE READS ARE KEPT, THE COUNT IS MADE BY EACH ASKER (kanban #2046): the warm read at the Join click knows no committee and
  // worldSeedFor does (contract.nodes), so the seats' answers are shared and each caller counts them against its own bar.
  const cached = fetcher === fetch && RANDOMNESS.has(key);
  const reads = cached ? RANDOMNESS.get(key) : readRandomness(id, nodes, fetcher);
  if (fetcher === fetch && !cached) RANDOMNESS.set(key, reads);
  const drop = () => { if (fetcher === fetch && RANDOMNESS.get(key) === reads) RANDOMNESS.delete(key); };
  // ONLY A WHOLE ANSWER IS KEPT (kanban #1869, #1898): the warm read at the Join click is the one worldSeedFor is answered from
  // after the stake is locked, so a read some seats refused (a seat that had not read the beacon block yet) is not kept either -
  // the next read asks every node again. A refusal is dropped as before.
  const want = Array.isArray(keys) && keys.length && typeof verify === 'function'
    ? new Set(keys.map((k) => (k instanceof Uint8Array ? toHex(k) : String(k)).toLowerCase())) : null;
  let got;
  try {
    if (want) {
      const urls = [...new Set(nodes)];
      const proven = await Promise.all(urls.map((u) => provenKeyAt(u, { fetcher, verify, ms, bound }).catch(() => null)));
      got = countRandomnessByKey(await reads, new Map(urls.map((u, i) => [u, proven[i]])), want);
    } else got = countRandomness(nodes, await reads, seats);
  } catch (e) { drop(); throw e; }
  if (got.refused.length) drop();
  return got;
}

// `seatKey` is defined above `ROUND_404` so both `/round?id=` backoff and randomness voting normalize seat URLs identically.

async function readRandomness(id, nodes, fetcher) {
  // EVERY NODE AT ONCE (measured 2026-10-03 00:03Z: asked one after another, 'session opening' to 'world seed from 7
  // nodes' took 1.5 s of a paid join); the answers are still read in the nodes' order, and all must agree as before.
  const reads = await Promise.all(nodes.map(async (node) => {
    const at = node.replace(/\/+$/, '') + '/randomness?round=' + id;
    try {
      const r = await readWithOneRetry(fetcher, at);
      // A SEAT THAT HOLDS NO SUCH ROUND (404) IS NOT ONE OF ITS VOTERS (kanban #2046): the page names the network's seats
      // (daily.json: 14), a round is held by its committee (7) only.
      if (r.status === 404) return { node, absent: `${node}: answered 404 ${(await reasonUpTo(r)).trim()}` };   // kanban #3946: read to a bound
      if (!r.ok) return { node, refused: `${node}: answered ${r.status} ${(await reasonUpTo(r)).trim()}` };
      const bytes = await bytesUpTo(r, SEAT_KEY_ANSWER_BYTES_MAX);   // kanban #4027: read to a bound
      if (bytes.length !== 32) return { node, refused: `${node}: answered ${bytes.length} bytes` };
      return { node, hash: bytes, height: Number(r.headers.get('x-height') || 0) };
    } catch (e) {
      return { node, refused: `${node}: ${e.message}` };
    }
  }));
  return reads;
}

/**
 * THE VOTE BY PROVEN COMMITTEE KEY (kanban #4174, ruling #4395 2): a voter is a committee member whose key a URL proved; its URLs' answers are
 * one voice (seatVoice: URLs that disagree give none). A value needs more than half of the committee's members, whatever host each sits
 * behind - six seats behind one host and one lying seat on its own: 6 of 7. Answers from URLs that prove no committee key are not counted
 * (#3351's paths of one box). Same answer shape as countRandomness.
 */
function countRandomnessByKey(reads, keyOfUrl, want) {
  const refused = reads.filter((x) => x.refused).map((x) => x.refused);
  const byKey = new Map();
  for (const r of reads) {
    const k = keyOfUrl.get(r.node);
    if (!k || !want.has(k)) { if (r.hash) refused.push(`${r.node}: proves no key of the round's committee, so its answer is not counted`); continue; }
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(r);
  }
  const count = new Map();
  for (const [k, rs] of byKey) {
    const v = seatVoice(rs, (a) => (a.hash ? toHex(a.hash) : null));
    if (!v) continue;
    const h = toHex(v.hash);
    if (!count.has(h)) count.set(h, { keys: new Set(), reads: [] });
    count.get(h).keys.add(k); count.get(h).reads.push(v);
  }
  const best = [...count].sort((a, b) => b[1].keys.size - a[1].keys.size)[0];
  const n = best ? best[1].keys.size : 0;
  if (2 * n <= want.size)
    throw new Error(`only ${n} of ${want.size} committee members (by proven key) name this round's randomness (more than half must): `
      + [...[...count].filter(([h]) => !best || h !== best[0]).map(([h, c]) => `${c.keys.size} name ${h}`), ...refused].join('; '));
  const won = best[0];
  for (const r of reads) if (r.hash && toHex(r.hash) !== won && keyOfUrl.get(r.node) && want.has(keyOfUrl.get(r.node))) refused.push(`${r.node}: named randomness ${toHex(r.hash)}, not the ${n} of ${want.size} committee members' ${won}`);
  const kept = best[1].reads;
  return { randomness: kept[0].hash, height: kept[0].height, agreed: n, refused };
}

function countRandomness(nodes, reads, committee = 0) {
  const said = reads.filter((x) => x.hash);
  const refused = reads.filter((x) => x.refused).map((x) => x.refused);
  const absent = reads.filter((x) => x.absent);
  if (!said.length)
    throw new Error('no node named this round\'s randomness: ' + [...refused, ...absent.map((x) => x.absent)].join('; '));
  const first = toHex(said[0].hash);
  const other = said.find((s) => toHex(s.hash) !== first);
  // ONE SEAT OF SEVEN DOES NOT CLOSE EVERY WORLD IT SITS ON (kanban #1523): a disagreement threw at once, so one seat answering 32
  // other bytes made no player's world seed for any round it was named on - after the stake was locked - while six seats read the
  // same block hash. A value held by MORE THAN HALF OF THE NODES THE ROUND NAMED (not of those that answered: a seat that stays
  // silent does not lower the bar) is the round's, and the seats that said otherwise are named as refused; with no such majority
  // (a 2-of-2's one liar, a split) it is still the refusal by name it was.
  // THE SAME BAR WHEN EVERY ANSWER AGREES (kanban #1869, #1898): the majority was asked only on a disagreement, so with six honest
  // seats answering 409 (no beacon read yet) and one seat answering its own 32 bytes, that one seat's bytes were the round's -
  // 1 of 7. Every outcome now needs more than half of the named nodes, each source counted once (sourceKey: the seats behind one
  // host differ by path; one URL named twice is one node), or it is a refusal by name and the caller asks again later.
  // THE BAR IS THE ROUND'S COMMITTEE, NOT THE PAGE'S LIST (kanban #2046, #1523): the page names the network (daily.json: 14
  // seats) and a round is held by its committee (7); counted over all 14, six honest seats of seven were 6 of 14 and one liar
  // stopped the world seed again - and seven honest ones made no world at all. A seat that answered 404 "holds no such round"
  // is not a voter; every other named seat is (a silent or 409 seat still does not lower the bar). When the caller knows the
  // committee's size (worldSeedFor: contract.nodes), the bar is never below more than half of it (as many of it as are named),
  // so seats answering 404 cannot shrink a committee round to the one seat that answered.
  const src = seatKey;
  const all = new Set(nodes.map(src));
  const gone = new Set(absent.map((x) => src(x.node)));
  const voters = [...all].filter((k) => !gone.has(k)).length;
  const named = Math.max(voters, Math.min(committee || 0, all.size));
  const count = new Map();
  for (const s of said) { const h = toHex(s.hash); if (!count.has(h)) count.set(h, new Set()); count.get(h).add(src(s.node)); }
  const [won, by] = [...count].sort((a, b) => b[1].size - a[1].size)[0];
  const n = by.size;
  if (2 * n <= named) {
    if (other)
      throw new Error(`${said[0].node} says this round's randomness is ${first} and `
        + `${other.node} says ${toHex(other.hash)}: a round whose nodes name two worlds is not one round`);
    throw new Error(`only ${n} of ${named} named nodes name this round's randomness (more than half must): `
      + [...refused, ...absent.map((x) => x.absent)].join('; '));
  }
  // NO HOST BAR (kanban #4174, ruling #4395 3): #3351's "more than half of the hosts" was a stand-in for not knowing the seats' keys, and one
  // committee seat on its own host beside six behind one host tied it 1 to 1 and stopped every world seed of its rounds. The page now computes
  // the seed from the agreed headers (#4395 1) and, where it cannot, counts committee members by proven key (countRandomnessByKey, #4395 2) -
  // a box under many paths proves no key and is no voter there. A caller with neither keys nor a verify has the seat bar above only.
  const kept = said.filter((s) => toHex(s.hash) === won);
  for (const s of said) if (toHex(s.hash) !== won) refused.push(`${s.node}: named randomness ${toHex(s.hash)}, not the ${n} of ${named} nodes' ${won}`);
  return { randomness: kept[0].hash, height: kept[0].height, agreed: kept.length, refused };
}

/**
 * PUBLISH THE HANDOUT, AND COUNT WHAT IT IS WORTH.
 *
 * A HANDOUT FEWER THAN `needed` SIGNER NODES HOLD IS A STAKE NOBODY CAN OPEN.
 * Reconstruction takes five of seven; a page that dealt to seven, reached
 * three and joined anyway would put a player at a paying round whose stake can
 * never be settled - and every signer node that did not store it REFUSES the entry,
 * so most of the committee has no record of that player at all.
 *
 * Measured before this existed, with three of seven reachable:
 *
 *   settlement signer nodes holding the handout   3 of 7
 *   the threshold to open it               5
 *   reconstructable                        false
 *   the node the page joined               201, joined
 *   every other node                       400, "that entry names shares this
 *                                          node has not accepted"
 *
 * and the page counted the three and acted on none of it. So the count is a
 * DECISION now, and it is made here rather than in the page for the reason
 * `roundPays` is: `index.html` is the one file `node --test` cannot load.
 *
 * Posted to every node the round named, because the page holds URLs and the
 * committee is keys - there is no map between them. A node with no share in
 * the handout refuses, which is the right answer and is counted as one.
 */
// `out`: given, `out.posted` (each seat's own post) is set before the first answer - a market order hands its entries after them without
// waiting for this answer
// ONE SEAT, ONE ACCEPTANCE (kanban #3753, audit client-a8-3-1, the gap in #3694): every URL of the link that answered 201 counted as one of the
// `needed` seats, so one box named under two paths that takes any handout met the threshold alone - the #3694 pre-lock recheck passed on a
// table every honest seat called full, the page locked, every seat refused the entry and the lock's fee parts were spent. The URLs are grouped
// into seats as every other door groups them (seat-identity.js seatsOf: one host is one seat unless each URL proves a distinct key of the
// handout's own signer nodes - the committee this page checked; `verify` the page's BIP-340 check, window.ARENA_CURVE). A seat took the
// handout when every one of its URLs that answered took it; its close is its earliest. Posted to every URL as before, beside the grouping.
// Where no curve is loaded (no proof can be checked: a test harness, never a page that dealt the handout) each URL counts, as before.
const handoutVerify = () => { const c = globalThis.ARENA_CURVE; return c && typeof c.verify === 'function' ? (sg, m, k) => { try { return !!c.verify(sg, m, k); } catch { return false; } } : null; };
const handoutKeys = (stake) => { try { return decodeHandout(stake.body).shares.map((x) => x.signerNodePubkey).filter((k) => k instanceof Uint8Array); } catch { return []; } };
// `bound` (kanban #3800): the round is of protocol 34+ (bindsIdentity) - a URL proves a signer node's key only with a proof bound to its host.
/** THE SEATS' PROOFS AN ORDER WILL NEED (postHandout, `strict`), asked while its round is shown or drawn (kanban #6891): a paid round of 34+; else nothing. */
export function warmHandoutProofs(round, nodes, { fetcher = fetch, verify = handoutVerify(), now = Date.now() } = {}) {
  if (round && Array.isArray(nodes) && roundPays(round) && bindsIdentity(round.protocolVersion)) proofsAhead(nodes, { fetcher, verify, now });
}
const HANDOUT_FULL = /that table is full|round is full|already seats .*players?/i, HANDOUT_CLOSED = /entries close at|entry closed at|round is closed/i;   // the seats' own words (arena-node takeHandout, round.js)
/** What a player reads when postHandout was refused: a full table, a closed round and a round not played in its window by name, anything else as too few nodes. `why` in the seats' words is for the console. */
export function handoutRefusalWords(put, { entryCloseMs = null, now = Date.now() } = {}) {
  const safe = 'Nothing was locked, your sats stay in your wallet.';
  if (put && put.reason === 'full') return `other players took the last seat of this round. ${safe} Please take the next round.`;
  if ((put && put.reason === 'closed') || (entryCloseMs !== null && Number(entryCloseMs) <= now)) return `this round takes no more entries. ${safe} Please take the next round.`;
  if (put && put.reason === 'notplayed') return NOT_PLAYED_WORDS;   // kanban #8411: as it stands - the tile marks the round and joins the one that is played by these very words
  return `too few of this round's nodes took your stake just now. ${safe} Please try again.`;
}
export async function postHandout(stake, nodes, { fetcher = fetch, needed: asked, graceMs = 300, waitMs = 20000, out = null, keys = null, verify = undefined, bound = false } = {}) {
  if (!stake || !stake.body) throw new Error('there is no dealt stake to publish');
  // THE SIGNER NODES THAT MUST HOLD IT are the threshold it was dealt at - which
  // `stakeFor` makes the round's. The default was a flat 5 (M3.3-26).
  const needed = asked ?? stake.handout?.needed;
  if (!Number.isInteger(needed) || needed < 1)
    throw new Error('this stake does not say how many seats open it');
  if (!Array.isArray(nodes) || !nodes.length)
    throw new Error('no node to publish this handout to');
  // EVERY NODE AT ONCE (2026-10-02, the join's 2-3 s): posted one after another, the handout was ~0.8 s of a funded
  // paid join before its lock (0.0.2476). Read in the nodes' order.
  // NOT THE SLOWEST SEAT'S TIME (playtest 2026-10-23 ~21:05Z, "First order is always slow second is <1s"; measured on UI 343: 11.3 s and
  // 22.9 s between the deposit and the lock, all 14 seats waited for while a busy one answered late): answered once `needed` seats took it
  // and every seat answered or `graceMs` passed after that; the others' answers come in the background (`rest`). A seat that never answers
  // is a seat that refused, after `waitMs`.
  const answers = nodes.map((node) => ({ node, why: `${node}: not answered yet` }));
  const posts = nodes.map(async (node, i) => {
    const at = node.replace(/\/+$/, '') + '/handout';
    try {
      const sentAt = Date.now();   // kanban #1892: the seat read its clock after this, so its close is no earlier than sentAt + what it said was left
      const r = await fetcher(at, { method: 'POST', body: stake.body, signal: AbortSignal.timeout(waitMs) });
      const said = r.ok && r.headers && typeof r.headers.get === 'function' ? r.headers.get('x-entry-close-in-ms') : null;
      const left = said === null || said === '' ? NaN : Number(said);
      answers[i] = r.ok ? { node, ok: true, ...(Number.isFinite(left) ? { closeAtMs: sentAt + left } : {}) } : { node, said: true, status: r.status, why: `${node}: ${(await reasonUpTo(r)).trim()}` };   // kanban #3946: read to a bound
    } catch (e) {
      answers[i] = { node, why: `${node}: ${e.message}` };
    }
  });
  const rest = Promise.all(posts).then(() => answers.slice());
  const posted = new Map(nodes.map((node, i) => [node, posts[i]]));   // each seat's own post: its entry goes after it
  if (out) out.posted = posted;
  // (kanban #3753) the seat of each URL, found beside the posts
  // with no curve to check a proof by (a page has one before it can deal a handout at all: dealHandout), each URL counts, as before
  const proofCheck = verify !== undefined ? verify : handoutVerify();
  const seatIds = nodes.map((u, i) => (typeof proofCheck === 'function' ? `host:${hostOf(u)}` : `url:${i}`));
  // IN A ROUND WHOSE PROOFS NAME THE HOST ASKED (`bound`, 34+: no box can pass another seat's on) ONLY A PROVEN KEY OF THE HANDOUT IS A SEAT (kanban #6891): each counts from
  // its own proof on, so one silent seat no longer holds every handout 8 s; four seats and a box that proves nothing are four; and what listed addresses outside the
  // round do says nothing - three silent ones refused an order all seven of its seats had taken. Without `bound`, a curve or the handout's keys: as before
  // A proof has as long as the handout itself: at 8 s an order was refused that all seven seats had taken, three of them slow with their proof
  const handoutOf = keys || handoutKeys(stake), strict = !!bound && typeof proofCheck === 'function' && Array.isArray(handoutOf) && handoutOf.length > 0;
  const proven = new Set();
  const onProven = (u, k) => { const at = sourceKey(String(u)) || String(u);
    nodes.forEach((x, i) => { if (x === u || (sourceKey(String(x)) || String(x)) === at) seatIds[i] = `key:${k}`; }); proven.add(`key:${k}`); check(); };
  let check = () => {};
  const grouping = (typeof proofCheck !== 'function' ? Promise.resolve([]) : seatsOf(nodes, { keys: handoutOf, verify: proofCheck, fetcher, ms: strict ? waitMs : Math.min(8000, waitMs), bound, ...(strict ? { onProven, ask: true } : {}) }))
    .then((groups) => {
      const idOf = new Map();
      for (const g of groups) for (const u of g.urls) idOf.set(u, g.id);
      const bySource = new Map();
      for (const u of nodes) if (idOf.has(u)) bySource.set(sourceKey(String(u)) || String(u).replace(/\/+$/, ''), idOf.get(u));
      nodes.forEach((u, i) => { seatIds[i] = idOf.get(u) || bySource.get(sourceKey(String(u)) || String(u).replace(/\/+$/, '')) || seatIds[i]; });
    }, () => { /* each host one seat */ });
  let grouped = false;
  const seatsTaking = () => {
    const by = new Map();
    answers.forEach((a, i) => { const id = seatIds[i]; if (!by.has(id)) by.set(id, []); by.get(id).push(a); });
    const took = [];
    for (const [id, said] of by) {
      const spoke = said.filter((a) => a.ok || a.said);
      if (strict && !proven.has(id)) continue;
      if (said.some((a) => a.ok) && spoke.every((a) => a.ok)) took.push({ id, closes: said.filter((a) => a.ok && Number.isFinite(a.closeAtMs)).map((a) => a.closeAtMs) });
    }
    return took;
  };
  await new Promise((res) => {
    let left = posts.length, grace = null;
    const done = () => { clearTimeout(grace); res(); };
    check = () => { if (!grace && (grouped || strict) && seatsTaking().length >= needed) grace = setTimeout(done, graceMs); };
    grouping.then(() => { grouped = true; if (left === 0) return done(); check(); });
    for (const p of posts) p.then(() => {
      if (--left === 0 && grouped) { done(); return; }
      check();
    });
  });
  const took = seatsTaking();
  const accepted = took;
  const refused = answers.filter((a) => !a.ok).map((a) => a.why);
  // THE CLOSE ON THE SEATS' CLOCK (kanban #1892): the earliest any seat that took the handout puts it, in this page's Date.now() terms; null from seats
  // that do not say (older builds)
  // THE THRESHOLD'S CLOSE, NOT ONE SEAT'S (kanban #2668, #1489 r2-client-1): the earliest of all was taken, so one seat that took the handout and said
  // x-entry-close-in-ms: -86400000 refused every paid head-to-head lock and set the seats' clock a day ahead for every later tap in the tab. A lock
  // needs `needed` seats to take it: the close that counts is the one by which `needed` of the seats that said one still take it (the needed-th
  // latest); with fewer such answers than needed, the earliest, as before
  // (kanban #3753) one close per seat that took it: its earliest
  const closes = took.filter((t) => t.closes.length).map((t) => Math.min(...t.closes)).sort((x, y) => x - y);
  // NOT ONE SEAT'S EITHER WHEN ONLY `needed` ANSWERED IN THE GRACE (kanban #4250, audit #4138; bypass of #2668): with exactly `needed` closes the
  // needed-th latest is the earliest - one seat among the first to answer set it alone (-86400000 refused every paid head-to-head lock, and the
  // seats' clock a day ahead for the tab). Up to f = seats - needed of them may lie: the close that counts is the (f+1)-th earliest, which an
  // honest seat's close bounds (with every seat's close it is the needed-th latest, as #2668 took); with no more than f closes, the earliest
  // OVER THE COMMITTEE, NOT THE LISTED URLS (kanban #4558, audit wf20 c0-page-entry-1; bypass of #4250): the page posts to every seat daily.json
  // lists (14) while the handout's committee is 7, so f = 14 - 5 = 9 and the committee's at most 7 closes were never more than f - the earliest,
  // one lying seat's, was kept. The seats that may hold a close are the handout's n signer nodes (nKeys, below) and never a seat that said it is
  // no signer node of this handout: f = min(those, n) - needed
  const nKeys = (() => { const k = handoutOf; return Array.isArray(k) ? new Set(k.map((x) => (x instanceof Uint8Array ? toHex(x) : String(x)))).size : 0; })();
  // A SEAT THAT HOLDS NO SUCH ROUND TAKES NOTHING EITHER (kanban #5857, #5112 diagnosis 2026-12-19): a listed seat outside the round's seating
  // answers 404 "this node holds no such round" (it never had the round), not the 409 non-signer answer. Counted as a possible seat, 5 such seats
  // beside a 5-seat committee raised the need from 5 to 10 and the page refused its own join (round bcf4dd73, all 5 committee seats took it). It is
  // the same explicit "I take nothing" answer as the 409: a box naming itself so gains nothing, so one box under two names still is not two seats.
  const notSigner = (a) => a && !a.ok && a.said && (/not one of the signer nodes that handout was dealt to/.test(a.why || '')
    || (a.status === 404 && /holds no such round/.test(a.why || '')));
  const mayHold = new Set(seatIds.filter((id, i) => !notSigner(answers[i]))).size;
  const seatCount = nKeys > 0 ? Math.min(mayHold, nKeys) : mayHold, f = Math.max(0, seatCount - needed);
  const seatCloseAtMs = !closes.length ? null : closes.length > f ? closes[f] : closes[0];
  // AND BY ADDRESS, THE NAMES BEYOND THE COMMITTEE ADDED (kanban #4351, audit #4138 n91-fixbypass-h2h-2, bypass of #3753; #3593's addressesForShare):
  // one box under two DNS names is two hosts with one URL each, so seatsOf counted it as two seats and a table every committee seat refused passed
  // the recheck. With the handout's n signer nodes known, at most n of the listed addresses are seats: `needed` seats took it only if at least
  // (listed - n) + needed addresses did
  // ONLY THE ADDRESSES THAT MAY BE SEATS OF THE HANDOUT'S COMMITTEE (kanban #4351 regression, preview UI 776 2026-12-05 19:23Z): a listed seat outside
  // the handout's committee refuses it by design ("this node is not one of the signer nodes that handout was dealt to"), so with 14 listed seats and
  // a 7-seat committee at most 7 took it and (14 - 7) + 5 = 12 was never met - no paid entry passed. An address that said it is no signer node of
  // this handout is not one of the names to add: it takes nothing, and naming a box so gains it nothing. A non-signer still unanswered when the rule
  // would refuse is waited for (`rest`, each post bounded by waitMs) before refusing.
  const byAddress = () => {
    const tookA = answers.filter((a) => a && a.ok).length;
    const listed = nodes.length - answers.filter(notSigner).length;
    return { tookA, listed, beyond: Math.max(0, listed - nKeys) };
  };
  // WHY IT WAS REFUSED, WHERE ENOUGH SEATS SAY THE SAME (kanban #6891): as many as leave fewer than `needed` - one seat's word names no reason
  const reasonOf = () => { const by = (re) => new Set(answers.flatMap((a, i) => (a && !a.ok && a.said && re.test(a.why || '') && (!strict || proven.has(seatIds[i])) ? [seatIds[i]] : []))).size;
    const block = Math.max(1, (nKeys || new Set(seatIds).size) - needed + 1);
    return by(HANDOUT_FULL) >= block ? 'full' : by(HANDOUT_CLOSED) >= block ? 'closed' : by({ test: saysNotPlayed }) >= block ? 'notplayed' : null; };   // kanban #8411
  let addr = byAddress();
  const names = nKeys > 0 && !strict;   // a proven key needs no count of names
  if (names && accepted.length >= needed && addr.tookA < addr.beyond + needed && answers.some((a) => !a.ok && !a.said)) { await rest; addr = byAddress(); }
  if (names && accepted.length >= needed && addr.tookA < addr.beyond + needed)
    return { ok: false, reason: reasonOf(), accepted: accepted.length, needed, refused, rest, posted, seatCloseAtMs,
      why: `${addr.tookA} of the ${addr.listed} listed addresses that may be its seats took the handout - fewer than the ${needed} seats needed beside the ${addr.beyond} name(s) beyond its ${nKeys} seats, so it could never be settled` };
  if (accepted.length < needed)
    return {
      ok: false, reason: reasonOf(), accepted: accepted.length, needed, refused, rest, posted, seatCloseAtMs,
      why: `${accepted.length} of the ${needed} seats needed to open this stake took the `
        + 'handout, so it could never be settled',
    };
  return { ok: true, accepted: accepted.length, needed, refused, rest, posted, seatCloseAtMs };
}

/**
 * HOW LONG THE SEATS STILL TAKE THIS ROUND'S ENTRIES, ON THEIR CLOCK (kanban #1892, #1489 refute 2 of #1485/#1742, feedback #010). `put` is
 * postHandout's answer: each seat that took the handout said in its 201 how many ms it had left (x-entry-close-in-ms). Null when no seat said.
 */
export function seatCloseLeftMs(put, now = Date.now()) {
  return put && Number.isFinite(put.seatCloseAtMs) ? put.seatCloseAtMs - now : null;
}

/**
 * HOW FAR THE SEATS' CLOCK RUNS AHEAD OF THIS PAGE'S (kanban #1892), in ms, from a handout's answer and the round's entryCloseMs (seat time);
 * never under 0 (a page guard only ever gets stricter with it). The page keeps it for its next tap's and handout's guards, which run before any seat answered.
 */
export function seatClockAheadMs(put, entryCloseMs) {
  return put && Number.isFinite(put.seatCloseAtMs) ? Math.max(0, Number(entryCloseMs) - put.seatCloseAtMs) : 0;
}

/**
 * MAY A HEAD-TO-HEAD ORDER LOCK NOW? (kanban #1892) The page runs the handout beside the funding and locks only after both, so the funding's time
 * (the wallet, an exchange, a deposit invoice) falls between the seats' check of the handout and the lock, and nothing bounds it. This is asked right
 * before the lock: the time left is the smaller of the player's clock's and the seats' (seatCloseLeftMs), so a player whose clock runs slow cannot
 * make a lock the seats will not enter. Answers null (lock) or why not (nothing is locked).
 */
export function h2hLockRefusal({ put = null, entryCloseMs, leadMs, now = Date.now() } = {}) {
  const own = Number(entryCloseMs) - now, seats = seatCloseLeftMs(put, now);
  const left = seats === null ? own : Math.min(own, seats);
  if (!(left >= Number(leadMs))) return `the entry closes in ${(left / 1000).toFixed(1)} s on the ${seats !== null && seats < own ? "seats'" : "player's"} clock, and a head-to-head lock and entry need ${(Number(leadMs) / 1000).toFixed(1)} s - nothing was locked`;
  return null;
}

/**
 * MAY A HEAD-TO-HEAD ORDER LOCK NOW, THE SEATS ASKED AGAIN? (kanban #3694, bypass audit of #2634 / #1485) The seats check the table (#2634: full)
 * and the close (#1485) at POST /handout only, and the funding runs after it with no bound: a table whose last seat was taken in that gap was
 * locked on anyway, and every seat refused the entry ("already seats ... 2 players") with the lock's fee parts spent. Right before the lock the
 * handout is posted once more (the same bytes: a seat that holds it takes it again, and every door check runs on it), and nothing is locked
 * unless `needed` seats still take it; then h2hLockRefusal on that fresh answer. Answers null (lock) or why not (nothing is locked).
 * The gap left is the lock's own time (2-3 s), the one the #1485 lead covers.
 */
export async function h2hLockRecheck({ stake, nodes, needed, put = null, entryCloseMs, leadMs, fetcher = fetch, waitMs = 6000, graceMs = 300, now = () => Date.now(), bound = false } = {}) {
  const fresh = await postHandout(stake, nodes, { fetcher, needed, waitMs, graceMs, bound });
  if (!fresh.ok) return `the seats no longer take this handout - ${fresh.reason === 'full' ? 'that table is full' : fresh.refused.length ? fresh.refused[0].slice(0, 200) : fresh.why} - nothing was locked`;
  return h2hLockRefusal({ put: fresh.seatCloseAtMs !== null && fresh.seatCloseAtMs !== undefined ? fresh : put, entryCloseMs, leadMs, now: now() });
}

/**
 * DOES THIS ROUND ASK FOR MONEY?
 *
 * One line, and it lives HERE rather than in the page for the reason the hold
 * and the drain moved: `index.html` is the one file `node --test` cannot load,
 * and a rule written there is a rule with no test. It is also the reason the
 * page is forbidden to name a contract field at all - a page that carried its
 * own `stakeMsat` could carry its own committee next - so the page asks this
 * and reads nothing off the round itself.
 */
export const roundPays = (round) => !!round && BigInt(round.stakeMsat || 0n) > 0n;
/**
 * WHAT THIS ENTRY STAKES: an order in a paid market round brings its own amount - the page sets it on its
 * round object as `orderStakeMsat`, beside the contract's fields, so the round's id and bytes are untouched - and every
 * other entry stakes the round's stake_msat.
 */
export const stakeOf = (round) => (round && round.orderStakeMsat !== undefined && round.orderStakeMsat !== null
  ? BigInt(round.orderStakeMsat) : BigInt((round && round.stakeMsat) || 0n));

/**
 * DOES THIS ROUND'S STAKE GO INTO A FEDERATION LOCK? A paying round that names a
 * non-zero federation_id (§6, §23.6).
 */
export const roundLocks = (round) => roundPays(round)
  && round.federationId instanceof Uint8Array && (round.federationId.some((b) => b !== 0) || takesAnyFederation(round));

/**
 * A ROUND THAT TAKES ANY FEDERATION, RESOLVED TO THE ONE THIS PLAYER LOCKS IN (2026.0.3 step 7): the same round - its
 * id kept, since the id is its contract's and the contract names no federation - with `federationId` the chosen one, so the
 * wallet, the lock and the entry below need nothing else; `anyFederation` tells entryFor to name it on the entry. Any other
 * round is answered as it is.
 */
export function inFederation(round, federationId) {
  if (!round || !takesAnyFederation(round)) return round;
  const fid = typeof federationId === 'string' ? fromHex(federationId) : federationId;
  if (!(fid instanceof Uint8Array) || fid.length !== 32 || fid.every((b) => b === 0)) throw new Error('a round that takes any federation is locked in a named one');
  return { ...round, id: round.id instanceof Uint8Array && round.id.length === 32 ? round.id : roundId(round), federationId: fid, anyFederation: true };
}

/** 1 type + 2 version + 32 round + 33 claim key + 32 signer node, then a 64-byte signature. */
const ATTESTATION_BYTES = 100;
/** The key epoch a seat names beside its attestation (kanban #4450): x-claim-key-epoch, a small whole number; none (an older seat) is 0. */
export function keyEpochOfAnswer(r) {
  let v = null;
  try { v = r && r.headers && typeof r.headers.get === 'function' ? r.headers.get('x-claim-key-epoch') : null; } catch { v = null; }
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(String(v).trim());
  return Number.isInteger(n) && n >= 0 && n <= 0xffff ? n : 0;
}

/**
 * THE CLAIM KEY A LOCK MAY NAME (v4.6.2 §23.1 step 0, F3): "The key is valid
 * only with signatures from >=5 signer nodes; a client MUST refuse to lock to a key
 * without them. Otherwise one signer node could serve its own key and, after the
 * shares are released, claim a loser's stake for itself."
 *
 * Every node the page holds is asked for its signer node's signed (round_id,
 * claim_pk); the answers are grouped by key and counted by protocol
 * `claimKeyIsAttested` over the round's SETTLEMENT signer nodes - the same list the
 * stake is dealt to - at the round's own threshold. A key short of it is
 * refused by name; the one that stands comes back with the attested set's id,
 * which the entry names as claim_key_attestation_ref.
 */
export async function attestedClaimKey({ round, signerNodes, nodes, curve, fetcher = fetch, timeoutMs = 30000 } = {}) {
  if (!round || !(round.id instanceof Uint8Array)) throw new Error('there is no round id to ask a claim key for');
  if (!curve || typeof curve.verify !== 'function') throw new Error('checking a claim key needs the page\'s curve');
  const id = toHex(round.id);
  const byKey = new Map();
  const refused = [];
  // EVERY NODE AT ONCE (measured 2026-10-14 03:26Z on testnet4): asked one after another, the 14 seats a v2 round
  // draws from took 27 s here - a round whose key all 7 signer nodes had attested since 03:24Z - and a market order's 60 s
  // expiry and an 8 s RPS table both ran out before the pick. Read together, kept in the nodes' order as before.
  // AND DONE ONCE ENOUGH HAVE ATTESTED (kanban #606, measured 2026-10-24 06:36Z: a market bot's first order of a window waited 44 s
  // here - every seat was waited for, one of them slow, though the signer nodes' attestations had stood seconds in): each answer is
  // taken as it comes, and the key is answered the moment its attestation stands; the slower seats are not waited for.
  // `timeoutMs`: a seat that has not answered by then is counted as refusing.
  // THE KEY EPOCH (kanban #4450, ruling #4450 comment 13470 (3)): a committee's claim key may be made again under a later key epoch when a
  // holder is gone for good; a seat names the epoch of the key it attests (x-claim-key-epoch; a seat on older code names none - epoch 0).
  // Attestations are counted per (key, epoch), and the page locks only to the highest-epoch key the round's threshold attests - a seat
  // that holds a newer key attests only it, so an older key can never gather the threshold beside it.
  const take = ({ refused: why, bytes, node, keyEpoch = 0 }) => {
    if (why) { refused.push(why); return null; }
    try {
      if (bytes.length !== ATTESTATION_BYTES + 64) { refused.push(`${node}: answered ${bytes.length} bytes, not one signed claim key`); return null; }
      const a = decodeClaimKeyAttestation(bytes.subarray(0, ATTESTATION_BYTES));
      if (toHex(a.roundId) !== id) { refused.push(`${node}: attested a claim key for another round`); return null; }
      const k = `${toHex(a.claimPk)}@${keyEpoch}`;
      if (!byKey.has(k)) byKey.set(k, { claimPk: a.claimPk, keyEpoch, signatures: [] });
      byKey.get(k).signatures.push({ signerNodePubkey: a.signerNodePubkey, signature: bytes.subarray(ATTESTATION_BYTES) });
      return k;
    } catch (e) { refused.push(`${node}: ${e.message}`); return null; }
  };
  // AN EPOCH HOLDS BACK THE EARLY LOCK ONLY ONCE IT IS BACKED (kanban #4830): x-claim-key-epoch is an unsigned header, so one seat - or any
  // node in the page's list, replaying an honest seat's public attestation under epoch 65535 - could name a made-up epoch and make every
  // join wait for the slowest seat (timeoutMs). topEpoch is raised only by a (key, epoch) whose verified, distinct signer-node signatures
  // reach f + 1 (signer nodes - threshold + 1), so at least one honest seat stands behind it; the final count below is unchanged.
  let topEpoch = 0;
  let backedAt = 1;
  try { backedAt = Math.max(1, (signerNodes || []).length - receiptsNeeded(round.settlementSlots) + 1); } catch { backedAt = 1; }
  const judge = (k) => {
    const { claimPk, signatures, keyEpoch } = byKey.get(k);
    return { claimPk, keyEpoch, said: claimKeyIsAttested({ roundId: round.id, claimPk, signatures, signerNodes,
      settlementSlots: round.settlementSlots, verify: (s, m, kk) => curve.verify(s, m, kk) }) };
  };
  const early = await new Promise((resolve) => {
    let left = (nodes || []).length;
    if (!left) { resolve(null); return; }
    for (const node of nodes) {
      (async () => {
        try {
          const r = await readWithOneRetry(fetcher, node.replace(/\/+$/, '') + '/claim-key?round=' + id, timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : undefined);
          if (!r.ok) return { refused: `${node}: answered ${r.status} ${(await reasonUpTo(r)).trim()}` };   // kanban #3946: read to a bound
          return { bytes: await bytesUpTo(r, SEAT_KEY_ANSWER_BYTES_MAX), node, keyEpoch: keyEpochOfAnswer(r) };   // kanban #4027: read to a bound
        } catch (e) { return { refused: `${node}: ${e.message}` }; }
      })().then((answer) => {
        const k = take(answer);
        // early only for a key of the highest epoch any seat has named so far; otherwise every answer is waited for (kanban #4450)
        if (k) { const j = judge(k); if (j.keyEpoch > topEpoch && (j.said.attested || 0) >= backedAt) topEpoch = j.keyEpoch; if (j.said.ok && j.keyEpoch >= topEpoch) resolve({ ok: true, claimPk: j.claimPk, keyEpoch: j.keyEpoch, ref: j.said.ref, attested: j.said.attested, needed: j.said.needed, refused }); }
        if (--left === 0) resolve(null);
      });
    }
  });
  if (early) return early;
  let best = null;
  const standing = [];
  for (const k of byKey.keys()) {
    const j = judge(k);
    if (j.said.ok) { standing.push(j); continue; }
    if (!best || (j.said.attested || 0) > (best.attested || 0)) best = j.said;
  }
  // THE HIGHEST ATTESTED EPOCH, AND ONLY ONE KEY OF IT (kanban #4450): two keys of one epoch both attested is refused, never chosen between
  if (standing.length) {
    const top = Math.max(...standing.map((j) => j.keyEpoch));
    const atTop = standing.filter((j) => j.keyEpoch === top);
    if (atTop.length === 1) { const j = atTop[0]; return { ok: true, claimPk: j.claimPk, keyEpoch: j.keyEpoch, ref: j.said.ref, attested: j.said.attested, needed: j.said.needed, refused }; }
    return { ok: false, refused, attested: 0, why: `two claim keys of key epoch ${top} are attested for this round: a client locks to neither` };
  }
  return {
    ok: false, refused, attested: best ? best.attested || 0 : 0,
    why: best ? `no claim key has this round's attestation: ${best.why}` : `no seat served a claim key for this round${refused.length ? ': ' + refused.join('; ') : ''}`,
  };
}

/**
 * HOW MANY SETTLEMENT NODES MUST HAVE SEEN A STAKE HELD (23.1 step 5): the
 * round's threshold, the one rule the door, the settle and the dealing read
 * (2 of 2, 5 of 7). It was its own copy - "2 on two slots, 5 otherwise" - and
 * counted a stake committed on committees the node has no threshold for.
 */
/**
 * THE ATTESTED CLAIM KEY, WAITED FOR - A LITTLE. The signer nodes make the round's
 * claim key themselves when they are assigned to it, and one of them can need a second
 * run: measured on a Daily 2-of-2 paying round, one signer node held the key 266 ms
 * after the round was up and the other at 1582 ms, and a page opened on the
 * link at once counted "1 of 2" and refused the signer node. So the page asks again,
 * every `everyMs`, for up to `waitMs`, and says each short count through
 * `onWait`. The rule is unchanged: nothing short of the round's threshold is
 * ever accepted, and at the end the last answer - a refusal - is returned.
 */
export async function awaitAttestedClaimKey(args, { waitMs = 30000, everyMs = 1000, onWait = () => {},
  ask = attestedClaimKey, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  const until = now() + waitMs;
  for (;;) {
    const got = await ask(args);
    if (got.ok || now() + everyMs > until) return got;
    onWait(got);
    await sleep(everyMs);
  }
}

export function stakeSeenNeeded(contract) {
  return receiptsNeeded(contract?.settlementSlots ?? contract?.nodes?.length);
}

/**
 * HOW MANY OF THE ROUND'S SETTLEMENT SIGNER NODES HAVE SEEN THIS STAKE HELD.
 *
 * 23.1 step 5: "STAKE_COMMITTED is recorded once >=5 settlement nodes have seen
 * the held HTLC." Each node answers for itself (`GET /stake`, its own
 * Lightning). The signer nodes are KEYS (`fetchSettlementSignerNodes`) and the page holds
 * URLS, so each URL is asked who it is (`GET /identity`) and only a settlement
 * signer node's answer is counted, once per key. A signer node no URL answers for - down, or
 * never listed - is counted as NOT seen and named in `unanswered`.
 *
 *   { seen, of, needed, unanswered, committed, per }
 *
 * `committed` is a label for the page: it gates nothing. Each node still
 * refuses its own receipt until it has seen the stake.
 */
/**
 * WHO ANSWERS AT A URL, ASKED ONCE A FEW MINUTES (2026-10-16: "Lower the amount of concurrent connections and network
 * load"; measured on live UI 154: GET /identity 434 times in a 60 s window of one run - every settlement and stake look asked
 * every node who it is, each time). A node's key does not change behind its URL; a kept answer is used for IDENTITY_KEEP_MS,
 * and only an answer is kept - a node that failed is asked again the next time.
 */
export const IDENTITY_KEEP_MS = 300000;
const IDENTITIES = new Map();
export const forgetIdentities = () => IDENTITIES.clear();
export async function identityAt(fetcher, base, { now = Date.now() } = {}) {
  const kept = IDENTITIES.get(base);
  if (kept && now - kept.at < IDENTITY_KEEP_MS) return kept.key;
  const r = await readWithOneRetry(fetcher, base + '/identity');
  if (!r.ok) throw new Error(`identity answered ${r.status}`);
  const key = toHex(await bytesUpTo(r, SEAT_KEY_ANSWER_BYTES_MAX));   // kanban #4027: read to a bound
  IDENTITIES.set(base, { key, at: now });
  return key;
}

export async function stakeSeenBy({ entryId, signerNodes, nodes, contract, fetcher = fetch } = {}) {
  const want = new Set((signerNodes || []).map((k) => toHex(k)));
  const eid = typeof entryId === 'string' ? entryId : toHex(entryId);
  const answered = new Set();
  const per = [];
  let seen = 0;
  for (const node of nodes || []) {
    const base = String(node).replace(/\/+$/, '');
    let key;
    try { key = await identityAt(fetcher, base); } catch (e) { per.push({ node, why: e.message }); continue; }
    if (!want.has(key) || answered.has(key)) continue;
    try {
      const r = await readWithOneRetry(fetcher, `${base}/stake?entry=${eid}`);
      answered.add(key);
      if (r.ok) { seen++; per.push({ node, key, seen: true }); }
      else per.push({ node, key, seen: false, why: (await reasonUpTo(r)).trim() });   // kanban #3946: read to a bound
    } catch (e) { per.push({ node, key, why: e.message }); }
  }
  const of = want.size;
  const needed = stakeSeenNeeded(contract);
  return { seen, of, needed, unanswered: of - answered.size, committed: seen >= needed, per };
}

/** The hold states a stake does not leave. */

/**
 * IS THIS RUN DECIDED AT THE SIGNER NODES THAT ANSWERED? (rule (a), 2026-10-05): every answer FINAL or a
 * decided outcome (VOID, FORFEIT), or every answer says the stake is FREE. What ends the settlement watch now that no node
 * answers a hold (§23.6) - measured before, the watch ended on `hold` only and so never ended, polling every 5 s until the tab
 * closed.
 */
const DECIDED = ['FINAL', 'VOID', 'FORFEIT', 'ENTRY_VOID'];
export function settlementDecided(s) {
  const said = s && Array.isArray(s.per) ? s.per.filter((p) => p && p.key && ('finality' in p || 'stake' in p)) : [];
  if (!s || !s.answered || !said.length) return false;
  return said.every((p) => p.stake === 'FREE') || said.every((p) => DECIDED.includes(p.finality));
}

/**
 * WHERE THIS STAKE STANDS, asked of every settlement signer node (MF item 14).
 *
 * Each signer node answers `GET /settlement` for itself - whether it has seen the stake, where the
 * run's result stands, and when its objection window closes - and the signer nodes are found at the
 * page's addresses the way `stakeSeenBy` finds them, one answer per signer node key:
 *
 *   finality      SUSPENDED if any signer node says so, FINAL when all do,
 *                 PROVISIONALLY_FINAL when any has a result, else null
 *   windowClosesAtMs  the LATEST signer node's window end - nothing moves before it
 *
 *   { of, answered, finality, windowClosesAtMs, per }
 *
 * The hold's state, its amount, the pool, the owed row and the refund height used to be read here too.
 * All five were the withdrawn Lightning custody's hold invoice and its settle (§23.6, RULED 2026-09-22 22:59), and no
 * signer node reports them any more.
 */
export async function settlementBy({ entryId, signerNodes, nodes, fetcher = fetch } = {}) {
  const want = new Set((signerNodes || []).map((k) => toHex(k)));
  const eid = typeof entryId === 'string' ? entryId : toHex(entryId);
  const answered = new Map();
  const per = [];
  for (const node of nodes || []) {
    const base = String(node).replace(/\/+$/, '');
    let key;
    try { key = await identityAt(fetcher, base); } catch (e) { per.push({ node, why: e.message }); continue; }
    if (!want.has(key) || answered.has(key)) continue;
    try {
      const r = await readWithOneRetry(fetcher, `${base}/settlement?entry=${eid}`);
      // kanban #3946: the refusal read to a bound, the answer up to PAID_JOIN_ANSWER_BYTES_MAX (over it = that seat said nothing)
      if (!r.ok) { per.push({ node, key, why: (await reasonUpTo(r)).trim() }); continue; }
      const said = await readJsonUpTo(r, PAID_JOIN_ANSWER_BYTES_MAX);
      answered.set(key, said);
      per.push({ node, key, ...said });
    } catch (e) { per.push({ node, key, why: e.message }); }
  }
  const all = [...answered.values()];
  const states = all.map((a) => a.finality);
  const ends = all.map((a) => a.windowClosesAtMs).filter((v) => v !== null && v !== undefined).map(Number);
  return {
    of: want.size,
    answered: answered.size,
    finality: states.includes('SUSPENDED') ? 'SUSPENDED'
      // AN ENTRY BELOW THE ROUND'S THRESHOLD WAS NOT TAKEN (§17, kanban #1071): the seats that hold it say so, its stake goes back
      : states.includes('ENTRY_VOID') ? 'ENTRY_VOID'
      : (all.length && states.every((f) => f === 'FINAL')) ? 'FINAL'
        : states.some((f) => f === 'PROVISIONALLY_FINAL' || f === 'FINAL') ? 'PROVISIONALLY_FINAL' : null,
    windowClosesAtMs: ends.length ? Math.max(...ends) : null,
    per,
  };
}

/**
 * WHO THE SETTLEMENT COMMITTEE IS, ASKED OF EVERY NODE THE ROUND NAMED.
 *
 * A STAKE IS DEALT TO THE SETTLEMENT SIGNER NODES AND TO NOBODY ELSE, and the list
 * the page already holds is the wrong one. Measured on nine bonded nodes with
 * seven game/verify slots and seven settlement slots:
 *
 *   /committee?role=game          7 signer nodes
 *   /committee?role=settlement    7 signer nodes
 *   contract.nodes (the union)    9      <- what `joinFromQuery` hands over
 *   in both committees            5
 *   settlement-only               2
 *
 * `Roster.signerNodesFor` says so in its own words - "a contract carries one flat
 * `nodes` list, so the assigned set is the union of the role committees" - so
 * dealing to it would seal nine shares for a seven-of-which-five scheme, two
 * of them to signer nodes that can never open one. A stake nobody can open at payout
 * is a stake that is lost, which is worse than one never dealt.
 *
 * ASKED OF EVERY NODE AND REFUSED ON DISAGREEMENT, exactly as the randomness
 * is: one node's answer about who may open a player's stake is one node
 * choosing who may open it.
 */
export async function fetchSettlementSignerNodes(id, nodes, { fetcher = fetch } = {}) {
  if (!Array.isArray(nodes) || !nodes.length)
    throw new Error('no node to ask which seats settle this round');
  const said = [];
  const refused = [];
  for (const node of nodes) {
    const at = node.replace(/\/+$/, '') + '/committee?role=settlement&round=' + id;
    try {
      const r = await readWithOneRetry(fetcher, at);
      if (!r.ok) { refused.push(`${node}: answered ${r.status} ${(await reasonUpTo(r)).trim()}`); continue; }   // kanban #3946: read to a bound
      const bytes = await bytesUpTo(r, SETTLEMENT_SIGNERS_BYTES_MAX);   // kanban #4027: read to a bound
      if (!bytes.length || bytes.length % 32 !== 0) {
        refused.push(`${node}: answered ${bytes.length} bytes, which is not whole keys`);
        continue;
      }
      const signerNodes = [];
      for (let at2 = 0; at2 < bytes.length; at2 += 32) signerNodes.push(bytes.subarray(at2, at2 + 32));
      said.push({ node, signerNodes });
    } catch (e) {
      refused.push(`${node}: ${e.message}`);
    }
  }
  if (!said.length)
    throw new Error('no node named this round\'s settlement committee: ' + refused.join('; '));

  // SORTED BEFORE THEY ARE COMPARED, because two nodes may list one committee
  // in two orders and that is the same committee. What must not differ is the
  // SET.
  const key = (list) => list.map(toHex).sort().join(',');
  const first = key(said[0].signerNodes);
  for (const s of said.slice(1)) {
    if (key(s.signerNodes) !== first)
      throw new Error(`${said[0].node} and ${s.node} name two different settlement `
        + 'committees, so a stake dealt here could be opened by neither');
  }
  return { signerNodes: said[0].signerNodes, agreed: said.length, refused };
}

/**
 * THE ONE NUMBER A PAGE NEEDS BEFORE IT MAY STEP ITS CORE.
 *
 * `init(seedWord)` decides which of the 24 loading bays this player parks at
 * and the whole of the world after it, and the committee derives that word
 * from the entry and the round's randomness. A page that stepped its core with
 * any other word drove a different world from the one its own transcript is
 * replayed in - and published the inputs of one truck as the inputs of
 * another.
 *
 * So this is fetched and derived in one place, and the page has no second way
 * to get a seed.
 */
export async function worldSeedFor({ entry, round, nodes, contract, fetcher = fetch, verify = null, anchorAt = null, fromHeaders = true } = {}) {
  if (!entry) throw new Error('there is no entry to seed a world for');
  const id = typeof round === 'string' ? round : toHex(round);
  // THE PAGE COMPUTES IT (kanban #4174, ruling #4395 1): the round's randomness is the hash of its beacon block (§5A.5: the first block whose
  // median time past is after committee_time, beacon.js beaconFromChain), read from the headers the page takes from at least two seats as
  // independent sources (§25A.3, the committee read's agreed chain, kept). A seat's GET /randomness is then never the source: a lying seat,
  // a box under many paths, one seat on its own host change nothing. Only a page that cannot read agreed headers (or a chain that does not
  // name the beacon yet) falls back to the vote by proven key below (#4395 2).
  let own = null;
  if (fromHeaders && contract && typeof contract.committeeTimeMs === 'bigint' && Array.isArray(nodes) && nodes.length) {
    try {
      const c = await agreedChainFor(contract, nodes, { fetcher, anchorAt });
      if (c && c.ok) { const b = beaconFromChain(contract, { headers: c.chain.headers, firstHeight: c.firstHeight }); if (b.ok) own = b; }
    } catch { own = null; }
  }
  // THE COMMITTEE'S SIZE SETS THE BAR (kanban #2046): contract.nodes, the seats that hold this round
  const committee = contract && Array.isArray(contract.nodes) ? contract.nodes.length : 0;
  // BY PROVEN KEY WHERE THE PAGE CAN VERIFY (kanban #4174, ruling #4395 2): the committee's keys and the page's curve; else the seat bar alone (#4395 3)
  const v = verify || (globalThis.ARENA_CURVE && typeof globalThis.ARENA_CURVE.verify === 'function'
    ? (sg, m, k) => { try { return !!globalThis.ARENA_CURVE.verify(sg, m, k); } catch { return false; } } : null);
  const beacon = own ? { randomness: own.hash, height: own.height, agreed: 'headers' } : await fetchRandomness(id, nodes, { fetcher, committee,
    ...(committee && v ? { keys: contract.nodes, verify: v, bound: bindsIdentity(contract.protocolVersion) } : {}) });
  return {
    // THE ONE FUNCTION (seed.js worldSeedWord): the round's contract chooses the rule - one world per round, or per player
    seedWord: worldSeedWord({ entry, roundRandomness: beacon.randomness, contract, roundId: fromHex(id), sharedWorld: sharedWorldOf(contract.gameId) }),
    // AND WHERE IN IT THIS PLAYER STARTS (kanban #828): a shared world's place, the one the signer nodes' replay takes
    slot: worldSlot({ entry, contract, sharedWorld: sharedWorldOf(contract.gameId) }),
    randomness: beacon.randomness,
    height: beacon.height,
    agreed: beacon.agreed,
  };
}

/**
 * How many of a round's `n` own seats must have answered so that no taken place is missed (kanban #5990). An entry that stands is held by h = floor(2n/3) + 1 of them (5 of 7), so n - h may
 * honestly not know it (2), and as many may lie (2): one more than both together, 5 of 7. A bare majority, 4, could be just those four.
 */
export const placesNeeded = (n) => 2 * (n - (Math.floor((2 * n) / 3) + 1)) + 1;

/**
 * THE PLACES OF A SHARED WORLD ALREADY TAKEN (kanban #828), off the entries the round's seats hold (GET /api/round-result, public,
 * and open before a round ends). Asked of every node at once and never for longer than `waitMs`: a seat that says nothing, or
 * says it late, only costs a place that may be shared. Join in seconds (ruling 2026-10-02): this is not a thing to wait for.
 * NOT FOR ONE LATE SEAT EITHER (kanban #5990, live 2026-12-23: seven answered in 0.15 s, one in 1.6 s, and the join stood 0.7 s): `seats` the round's own drawn seats ({ of: [{ node, bases }] },
 * client.js roundSeatsOf, or a promise of it). It ends once placesNeeded of them answered, counted by key: no node outside the round and no second address of a seat counts.
 */
export async function slotsTaken({ round, nodes, fetcher = fetch, waitMs = 700, seats = null } = {}) {
  const id = typeof round === 'string' ? round : toHex(round);
  const taken = new Set(), heard = new Set(), bare = (u) => String(u).replace(/^ws/, 'http').replace(/\/+$/, ''); let own = null, enough; const met = new Promise((ok) => { enough = ok; });
  const look = () => { if (own && own.of.filter((x) => x.bases.some((b) => heard.has(bare(b)))).length >= placesNeeded(own.of.length)) enough(); };
  Promise.resolve(seats).then((s) => { if (s && Array.isArray(s.of) && s.of.length) { own = s; look(); } }, () => { /* not known: all are waited for */ });
  const reads = (nodes || []).map(async (node) => {
    try {
      const r = await fetcher(node.replace(/\/+$/, '') + '/api/round-result?round=' + id);
      if (!r.ok) return;
      for (const p of (await readJsonUpTo(r, PAID_JOIN_ANSWER_BYTES_MAX)).players || []) taken.add(slotOfEntryId(fromHex(p.entry)));   // kanban #3833: read to a bound
      heard.add(bare(node)); look();
    } catch { /* that seat says nothing */ }
  });
  let timer;
  await Promise.race([Promise.all(reads), met, new Promise((go) => { timer = setTimeout(go, waitMs); })]);
  clearTimeout(timer);
  return taken;
}

/** The read keyOnFreeSlot waits for (0.7 s at the most), begun ahead; null where no world is shared. Never rejects. */
export function slotsAhead({ contract, nodes, fetcher = fetch, seats = null } = {}) {
  try { const shared = contract && Array.isArray(nodes) && nodes.length ? sharedWorldOf(contract.gameId) : null; return shared && worldIsShared(contract, shared) ? slotsTaken({ round: roundId(contract), nodes, fetcher, seats }) : null; } catch { return null; }
}

/**
 * A SESSION KEY WHOSE ENTRY STARTS AT A PLACE NOBODY HOLDS (kanban #828). A hash gives two players the same place 1 time in
 * WORLD_SLOTS, and the session key is the one part of an entry nothing else depends on: it signs the run's marks and no lock
 * names it. So a shared-world entry draws its key again while the id it makes lands on a place listed as taken. `makeKey`
 * answers { raw, ... }; on a per-player round, with all places taken or with nothing listed: the first key, as before.
 * Two players joining in the same instant cannot see each other, and can still share a place then.
 */
export async function keyOnFreeSlot({ makeKey, entry, contract, nodes, fetcher = fetch, waitMs, tries = 64, asked = null } = {}) {
  let sharedWorld = null;
  try { sharedWorld = contract && entry && Array.isArray(nodes) && nodes.length ? sharedWorldOf(contract.gameId) : null; } catch { sharedWorld = null; }
  if (!sharedWorld || !worldIsShared(contract, sharedWorld)) return makeKey();
  const rid = roundId(contract);
  // `asked`: the same read, begun by the caller beside what it waits for anyway (kanban #5986)
  const taken = await (asked || slotsTaken({ round: rid, nodes, fetcher, ...(waitMs === undefined ? {} : { waitMs }) }));
  const slotOf = (k) => worldSlot({ entry: { ...entry, roundId: rid, sessionPubkey: k.raw }, contract, sharedWorld });
  let key = await makeKey();
  for (let i = 1; i < tries && taken.size < WORLD_SLOTS && taken.has(slotOf(key)); i++) key = await makeKey();
  return key;
}

/**
 * A bond provider over the little JSON an operator publishes beside a round.
 *
 * The shape is the one the browser harness already used - hex transaction, hex
 * merkle branch, position - and it lives here now rather than in a string
 * inside a tool, so it is a thing `node --test` drives. It is an ADAPTER: the
 * protocol speaks Bitcoin's own bytes, and translating whatever an operator
 * serves into them is deliberately outside everything that decides.
 */
/**
 * THE BOND OF A SEAT ON THIS ROUND'S COMMITTEE (measured 2026-10-16 07:51Z on the hotfix page: "no proven endpoint: the
 * advertisement is for 2fca1090..., which is not on this round's committee"). daily.json names ONE bond - seat 1's - and a round's
 * committee is 7 of 14 seats, so about half the rounds could not be joined at all. The bond named first if its node is on the
 * committee, else the first of the round's seats whose own /bond names a committee member; the named one when none answers.
 */
export async function committeeBond(o = {}) {
  const found = await committeeBonds(o);
  return found.length ? found[0].where : o.bond;
}
/**
 * EVERY COMMITTEE SEAT'S BOND, WITH THE ANSWER ALREADY READ (measured 2026-10-16 11:20:47Z on preview UI 151 after
 * Unity's PLAY: the entry made, then "no proven endpoint: no bond: no provider proved that bond into the chain (provider 0: no
 * answer in 10000 ms)" two seconds before the round's start - one provider, and it read again the /bond this search had just
 * read). In the candidates' order, each { where, body }: the bond prover takes the body as it is, and the next seat when one
 * does not prove.
 */
export async function committeeBonds({ bond, nodes = [], committee = [], fetcher = fetch, timeoutMs = 8000, enough = Infinity } = {}) {
  const keys = new Set((committee || []).map((k) => toHex(k)));
  const candidates = [...new Set([bond, ...(nodes || []).map((n) => `${String(n).replace(/\/+$/, '')}/bond`)].filter(Boolean))];
  let unread = 0;   // seats that did not say whether they hold one
  const whose = async (u) => {
    try {
      const r = await fetcher(u, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) { if (!bondSaidNo(r.status)) unread++; return null; }
      const o = await readJsonUpTo(r, PAID_JOIN_ANSWER_BYTES_MAX);   // kanban #3833: read to a bound
      const a = o && typeof o.hex === 'string' ? advertInTransaction(fromHex(o.hex)) : null;
      return a && a.nodePubkey instanceof Uint8Array && keys.has(toHex(a.nodePubkey)) ? { where: u, body: o } : null;
    } catch { unread++; return null; }
  };
  // ANSWERED ONCE `enough` WERE FOUND (kanban #601: one seat that does not answer held every fresh read of a round 8 s), else when all answered
  const found = [];
  await new Promise((res) => {
    let left = candidates.length;
    if (!left) return res();
    for (const u of candidates) whose(u).then((x) => { if (x) found.push(x); if (--left === 0 || found.length >= enough) res(); });
  });
  if (candidates.length && !found.length && !unread) found.none = true;   // kanban #6656: every seat asked answered, and none holds a bond of this committee
  return found.sort((a, b) => candidates.indexOf(a.where) - candidates.indexOf(b.where));
}
/** kanban #6656: a seat's clear no to GET /bond (it holds no proof, or another node's); any other failure says nothing about its bond. */
const bondSaidNo = (status) => status === 404 || status === 409;
/** How many committee seats' bonds a join hands the bond prover, at most. */
export const COMMITTEE_BONDS_ASKED = 3;

export function bondProvider(where, { fetcher = fetch, body = null, none = false } = {}) {
  const get = async (ask, opts) => {
    // AN ANSWER ALREADY READ (committeeBonds) is taken as it is: the proof is checked against the chain all the same
    let o = body;
    if (!o) {
      const r = await readWithOneRetry(fetcher, where, opts);
      // kanban #6656: its no is the round's only when every other seat said no too (`none`)
      if (!r.ok) throw Object.assign(new Error(`the bond provider answered ${r.status}`), { clear: none && bondSaidNo(r.status) });
      o = await readJsonUpTo(r, PAID_JOIN_ANSWER_BYTES_MAX);   // kanban #3833: read to a bound
    }
    const proof = (x) => ({ transaction: fromHex(x.hex), branch: (x.merkle || []).map(fromHex), position: x.pos | 0 });
    // A CARRIED BOND: the ancestor bond, and beside it its re-affirmation and its advertisement update
    return {
      ...proof(o),
      ...(o.update && o.update.hex ? { update: proof(o.update) } : {}),
      ...(o.reaffirm && o.reaffirm.hex ? { reaffirm: proof(o.reaffirm) } : {}),
    };
  };
  // ITS SOURCE AS THE HEADER PROVIDERS NAME ONE (sourceKey): the seats behind one public host differ by path, and tagged by origin
  // alone two of them were "one server listed twice" (measured on preview UI 152: every join refused so)
  get.tag = sourceKey(where);
  return get;
}

/**
 * The three globals the jslib reads, resolved from a URL - or null.
 *
 * Null is the shipping default and it is not an error: a page nobody sent
 * anywhere is the single-player daily, which is what almost every visitor
 * opens. Only a URL that NAMES a round changes that.
 */
// READ ONCE PER ROUND, NOT PER ORDER (kanban #601, 2026-10-23: "601 target is below 300ms on web"; measured on UI 344: the press to the
// join's first step was 99-132 ms, the round, its advert and its committee's bonds read from the seats again for every order; on UI 345,
// 8 s whenever the kept answer had run out - committeeBonds waits 8 s for a seat that does not answer): a round's contract is its id's,
// so the answer is kept up to JOIN_KEPT_MS per query and read again behind it once it is JOIN_FRESH_MS old - a press never waits for that
// read; the lobby warms it while it shows the round. A failed read is not kept. Each caller gets its own copy, the round too (the
// page sets `federation` on it, and an order's own amount and the fees on its round: kanban #7803). `keptRound` is the kept answer's own
// round: a seats' list proved by one join is written there too (takeSeatedList), so that the next press asks no seat for it.
const JOIN_KEPT = new Map();
const JOIN_KEPT_MS = 900000;
const JOIN_FRESH_MS = 60000;
export async function joinFromQuery(search, { fetcher = fetch, kept = fetcher === fetch } = {}) {
  const named = joinQuery(search);
  if (!named) return null;
  if (!kept) return readJoin(named, fetcher);
  const key = JSON.stringify(named);
  const now = Date.now();
  for (const [k, v] of JOIN_KEPT) if (v.at + JOIN_KEPT_MS < now) JOIN_KEPT.delete(k);
  const read = () => {
    const k = { at: Date.now(), p: readJoin(named, fetcher) };
    k.p.then(() => { const was = JOIN_KEPT.get(key); if (!was || was.at <= k.at || !was.done) JOIN_KEPT.set(key, Object.assign(k, { done: true })); },
      () => { if (JOIN_KEPT.get(key) === k) JOIN_KEPT.delete(key); });
    return k;
  };
  let k = JOIN_KEPT.get(key);
  if (!k) { k = read(); JOIN_KEPT.set(key, k); }
  else if (k.done && now - k.at > JOIN_FRESH_MS && !k.refreshing) { k.refreshing = true; read(); }   // the kept answer serves; a new one behind it
  const got = await k.p;
  return { ...got, round: { ...got.round }, keptRound: got.round };
}
// THE SIGNED ADVERTISEMENT A JOIN LINK NAMES BY URL IS READ UP TO A BOUND (kanban #4017): it was read with r.text() whole. Its one honest
// answer is 128 hex characters and maybe a line end; 1 KiB is eight times that. Over it, the join fails as for any answer not a signature.
export const ADVERT_ANSWER_BYTES_MAX = 1024;
async function readJoin(named, fetcher) {

  const { contract, from, refused } = await fetchRound(named.round, named.nodes, { fetcher });
  const advert = !named.advert ? undefined   // kanban #3968: none named - the bond's witness carries it
    : /^[0-9a-f]{128}$/i.test(named.advert)
    ? named.advert.toLowerCase()
    : await (async () => {
        const r = await readWithOneRetry(fetcher, named.advert);
        if (!r.ok) throw new Error(`the advertisement answered ${r.status}`);
        const hex = (await lineUpTo(r, ADVERT_ANSWER_BYTES_MAX)).trim().toLowerCase();   // kanban #4017: read to a bound
        if (!/^[0-9a-f]{128}$/.test(hex))
          throw new Error('that is not a 64-byte signature over an advertisement');
        return hex;
      })();

  const headerProvider = (u) => httpProvider(u.replace(/\/+$/, '') + '/headers', { tag: sourceKey(u) });
  return {
    round: contract,
    roundIdHex: named.round,
    from,
    refused,
    // THE NODES THE URL NAMED, handed on rather than re-parsed. The page has to
    // ask all of them for the round's randomness - one answer is one party
    // naming the world this player drives - and a second parse of the query is
    // a second place for the list to be wrong.
    nodes: named.nodes,
    federation: named.federation,
    chain: {
      headers: headerSources(named.chainFrom).map(headerProvider),
      pageRead: true,   // kanban #7064: headerSources puts nodes this page was built with into the list; one of them has to confirm the chain (directory.js)
      moreHeaders: (asked) => builtInUnasked(named.chainFrom, new Set(asked.map(headerSourceKey))).map(headerProvider),   // kanban #8019: the built-in ones not drawn, when the drawn ones settle nothing
      // what picks the bonds below: a list naming other seats than the committee has them read again before a lock (seated-list.js, kanban #6990)
      seatsRead: contract.nodes, bond: named.bond,
      // EVERY COMMITTEE SEAT FOUND, UP TO COMMITTEE_BONDS_ASKED, each with the /bond it answered; the named bond when none did
      bonds: await (async () => {
        const found = await committeeBonds({ bond: named.bond, nodes: named.nodes, committee: contract.nodes, fetcher, enough: COMMITTEE_BONDS_ASKED });
        return found.length ? found.slice(0, COMMITTEE_BONDS_ASKED).map((b) => bondProvider(b.where, { fetcher, body: b.body }))
          : Object.assign([bondProvider(named.bond, { fetcher, none: !!found.none })], { none: !!found.none });
      })(),
    },
    advert: { signedAdvert: advert },
  };
}

/**
 * WHO THIS TAB IS, kept in the tab and never sent anywhere.
 *
 * Two people looking at one round is two identities, and on one machine that
 * is two tabs - so the key cannot live in `localStorage`, which every tab of a
 * browser shares and which would make two tabs one player whose own ghost is
 * dropped. `sessionStorage` is per tab, which is exactly the lifetime a signer node
 * at a round has.
 *
 * IT IS A REAL KEY NOW, AND IT WAS NOT. This function used to store 32 random
 * bytes and hand the SAME bytes back as `player_pubkey` - an identifier that
 * looked like a key and was on no curve at all. Nothing signed under it, so
 * nothing caught it; what caught it was asking where a winner gets paid. A
 * payout is an output, an output pays to a key, and random bytes are not one.
 *
 * SO WHAT IS STORED IS THE SECRET and what is returned is its x-only point.
 * The player keeps the secret in their own tab and it is never sent anywhere -
 * which is the whole reason the field can be a payout destination.
 *
 * THE CURVE IS INJECTED, like `sign` and like the dealer's. This bundle
 * carries no crypto on purpose, and a page that cannot bring a curve gets a
 * REFUSAL rather than random bytes: joining a player at a money round under a
 * key nobody can spend from is worse than not joining them.
 */
//
// WHAT IS KEPT NOW IS THE SEED, NOT A KEY (§24, v4.6.2, F2). The tab used to
// keep one secret and hand its point out as `player_pubkey` for every round -
// a key the player never backed up and could not check, the same in every
// round, so every lock it made was linkable. A payout and a refund go to that
// key. The spec's rule: the key comes from a PLAYER SEED the player holds and
// backs up, fresh per round, with a fingerprint the player compares outside
// the page. So the tab keeps 32 bytes of seed, and `playerFor` makes each
// round's key from it by `arena-protocol/src/player-key.js`.
//
// AND A SEED THE PLAYER ALREADY HOLDS COMES BACK IN. A seed this page minted is
// a seed this page knows: a lying page could mint one, show it as the backup,
// and enters the player under it, and the fingerprint would agree with itself.
// The check means something only for a seed that existed BEFORE this page -
// the player's backup, pasted in (`importSeed`). So: the tab's seed - imported
// or minted - if it has one; else a fresh one for this tab alone. Nothing goes
// in storage every tab shares, so two tabs that never imported stay two
// players; a returning session pastes the backup again.
const SEED_FROM = 'arena.player.seed.from';
const HEX_SEED = /^[0-9a-f]{64}$/i;
/** Where the tab keeps its seed - read, never minted, by the donation notes a failed round link shows. */
export const TAB_SEED_KEY = 'arena.player.seed';

export function tabSeed({ storage, random, key = TAB_SEED_KEY } = {}) {
  const held = storage && storage.getItem(key);
  if (held && HEX_SEED.test(held)) return fromHex(held.toLowerCase());
  const seed = random(32);
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('a player seed is 32 random bytes');
  if (storage) { storage.setItem(key, toHex(seed)); storage.setItem(SEED_FROM, 'minted'); }
  return seed;
}

/**
 * THE PLAYER'S OWN SEED, PASTED IN: from now on it is this tab's seed. 64 hex
 * digits, the form the page's backup and `refund-key.mjs` use.
 */
export function importSeed(text, { storage, key = 'arena.player.seed' } = {}) {
  const hex = String(text == null ? '' : text).trim().toLowerCase();
  if (!HEX_SEED.test(hex))
    throw new Error('a player seed is 64 hex digits - the backup this page showed you, or your own');
  if (storage) { storage.setItem(key, hex); storage.setItem(SEED_FROM, 'imported'); }
  return fromHex(hex);
}

/**
 * RESTORE THE SEED IN SETTINGS, OVERWRITING THE CURRENT ONE (2026-10-04 23:48; plan accepted
 * 2026-10-05). `text` is what the player typed - the 24 words or the 64 hex (seedHexFromInput). On success it REPLACES the
 * tab's one current seed (`session` 'arena.player.seed', origin 'imported') - never a second active seed - and keeps the
 * restored phrase in the browser's kept list (`kept` 'arena.seeds'); the OLD phrase stays in that list, inactive, since its
 * wallet and round records are keyed by it. The caller reloads. Refused before anything is written: a live run in this
 * tab; a wrong word (by name); a seed another open tab holds (its heartbeat 'arena.seed.held.<id>' under 12 s old - the
 * keeper's lock would otherwise drop it after the reload). Returns { ok, hex, from, previous } or { ok: false, why }.
 */
// `heldElsewhere(hex)` (kanban #1164): whether another tab holds that phrase's lock now, read from the browser's locks - a heartbeat's age
// is a clock, and a hidden tab beats late; either refuses
export function restoreSeed({ text, session, kept, now = Date.now(), liveRun = false, heldElsewhere = null } = {}) {
  if (liveRun) return { ok: false, why: 'leave the round first: the seed cannot change during a run' };
  const got = seedHexFromInput(text);
  if (!got.ok) return { ok: false, why: got.why };
  const hex = got.hex;
  const previous = session ? session.getItem(TAB_SEED_KEY) : null;
  if (typeof heldElsewhere === 'function' && hex !== previous) {
    let held = false; try { held = !!heldElsewhere(hex); } catch { held = false; }
    if (held) return { ok: false, why: 'that seed is open in another tab: close it there first' };
  }
  if (kept) {
    let held = null;
    try { held = JSON.parse(kept.getItem('arena.seed.held.' + hex.slice(0, 16)) || 'null'); } catch { held = null; }
    const mine = session ? session.getItem('arena.tab.id') : null;
    if (held && held.tab !== mine && Number(now) - Number(held.at) <= 12000)
      return { ok: false, why: 'that seed is open in another tab: close it there first' };
  }
  if (session) { session.setItem(TAB_SEED_KEY, hex); session.setItem(SEED_FROM, 'imported'); }
  if (kept) {
    let text = null, list = null; try { text = kept.getItem('arena.seeds'); list = JSON.parse(text || '[]'); } catch { /* unreadable: below */ }
    // kanban #8262: a list that cannot be read is copied aside unchanged first; without that copy it is not written over
    if (!Array.isArray(list)) { list = null; try { const aside = 'arena.seeds.broken.' + Number(now); if (text !== null) { kept.setItem(aside, text); if (kept.getItem(aside) === text) list = []; } } catch { /* no copy */ } }
    if (list && !list.some((x) => x && x.hex === hex)) { list.push({ hex, from: 'imported', at: Number(now) }); kept.setItem('arena.seeds', JSON.stringify(list)); }
  }
  return { ok: true, hex, from: got.from, previous };
}

/** Whether this tab's seed is one the player brought ('imported') or the page made ('minted'). */
export const seedOrigin = ({ storage } = {}) =>
  (storage && storage.getItem(SEED_FROM) === 'imported' ? 'imported' : 'minted');

/** The 32-byte id of a round: its own when it carries one, else its contract's hash. */
const roundIdOf = (round) => (round.id instanceof Uint8Array && round.id.length === 32 ? round.id : roundId(round));

/**
 * THIS ROUND'S PLAYER, from the seed: the secret, the x-only key a payout and a
 * refund go to, and the fingerprint the page shows for the player to compare
 * outside it (`arena-node/tools/refund-key.mjs <seed> <round id>`).
 */
// `order`: an order this tab places in a market round - its own key, so its own lock, payout and return;
// 0 (a game's entry, a single pick) is the round's key as it always was
export function playerFor(round, { seed, curve, order = 0 } = {}) {
  if (!round) throw new Error('there is no round to join');
  if (!curve || typeof curve.pointX !== 'function')
    throw new Error('a player identity is a key on a curve, and none was injected');
  if (!(seed instanceof Uint8Array) || seed.length !== 32)
    throw new Error('a player key comes from the player\'s 32-byte seed, and none was given');
  const rid = roundIdOf(round);
  const secret = playerSecretFor(seed, rid, order);
  const pubkey = curve.pointX(secret);
  return { seed, roundId: rid, secret, pubkey, fingerprint: refundFingerprint(pubkey), order };
}

/**
 * The signer node this page takes at a round it did not write.
 *
 * The amounts are the ROUND'S, not the page's: a stake it disagrees with is a
 * stake the node would refuse, and copying the number out of the contract is
 * the only way a page can be sure it is asking for the signer node that exists.
 *
 * THE STAKE IS DEALT BY `stakeFor` NOW, and handed in. Without one this still
 * commits to nothing - `random(32)` and `NO_SHARES` - which is the M2 signer node and
 * is still the honest thing for a round with no money behind it. What it must
 * never do is look computed when it is not, which is why it is named here.
 *
 * The world secret IS load-bearing already: it is the player's own, it seeds
 * their world, and a node that had it could predict the round they are about
 * to drive.
 */
/**
 * THE FEE LOCK A STAKE LOCK CARRIES, CHECKED (Pick b): its image H(F) of the F it
 * hands over and its amount the entry's own fee - or none. A fee lock that is not
 * that is refused here, so the page never names one a signer node would refuse.
 */
function feeLockOf(stakeLock, want) {
  const f = stakeLock && stakeLock.feeLock;
  if (!f) return null;
  if (!(f.preimage instanceof Uint8Array) || f.preimage.length !== 32 || f.preimage.every((b) => b === 0))
    throw new Error('that fee lock hands over no F, so it could never be claimed');
  if (!f.fields || !f.fields.paymentImage || f.fields.paymentImage.kind !== 'hash'
    || toHex(f.fields.paymentImage.bytes) !== toHex(sha256(f.preimage)))
    throw new Error('that fee lock is not locked to H(F) of the F it hands over');
  if (f.fields.amountMsat !== want) throw new Error(`that fee lock holds ${f.fields.amountMsat} msat and the entry's fee is ${want}`);
  return f;
}

/**
 * THE IDENTITY AN ENTRY OF A VERSION-40 ROUND NAMES (kanban #4281, RULED #4434): { identityPubkey, identitySig } - the seed's identity key (as
 * identity.js tabIdentity) and its signature over matchProofId(round id, the entry's round key, identity key); {} below 40 or with no signer.
 */
export function entryIdentityFor(round, { seed, curve, player }) {
  if (!(Number(round && round.protocolVersion) >= TWO_ZERO_VERSION) || !curve || typeof curve.signSchnorr !== 'function' || typeof curve.pointX !== 'function') return {};
  const secret = identitySecretFor(seed);
  const identityPubkey = curve.pointX(secret);
  const identitySig = curve.signSchnorr(matchProofId({ roundId: player.roundId, entryId: player.pubkey, identityKey: identityPubkey }), secret);
  return { identityPubkey, identitySig };
}

// `pick`: the outcome an entry into a market round backs (§0A.7a) - written only when given.
// `confirmedGames`: game ids (hex) of markets the player confirmed a second time on this page (§0A.6).
// `limitPrice` / `orderExpiryMs`: an ORDER on a market's book - the pick it backs at most this price of
// the scale (protocol order-book.js), until that time (0n: until the market closes); written only with a pick.
export function entryFor(round, how = {}) { return fillEntry(buildEntry(round, how), how); }

/**
 * THE ENTRY WITHOUT ITS LOCK (kanban #7803): everything that needs no lock is checked and written here, the lock's own fields are zeros until
 * `fillEntry` names them. Every refusal here can come before any sats move. -> { round, entry, stakePoint }
 */
export function buildEntry(round, { seed, curve, playerPubkey, random, stake, claimKey,
  donationMsat = 0n, pick = undefined, confirmedGames = null, limitPrice = undefined, playerOrder = 0, operatorId = null, frontendPk = null,
  bot = false, framed = null } = {}) {
  if (!round) throw new Error('there is no round to join');
  // THE PLAYER'S OWN DONATION (M3.2 6e, §22A), chosen on the page
  // (`chooseDonation`) and written here - never rewritten by anybody else. It
  // must leave the fee inside the stake, by the signer node's own rule, so the page
  // never builds an entry a signer node refuses. Before: this wrote 0n on every entry.
  if (typeof donationMsat !== 'bigint' || donationMsat < 0n)
    throw new Error('a donation is a BigInt millisatoshi amount, 0 or more');
  {
    const stakeMsat = stakeOf(round);
    const feeBps = feeBpsForRound(round);
    const fee = feeMatchesEntry({ stakeMsat, feeMsat: entryFeeMsat(stakeMsat, feeBps), donationMsat }, { feeBps });
    if (!fee.ok) throw new Error(fee.why);
  }
  // A PAYING ROUND OF AN UNKNOWN GAME, OR ON A CORE ITS GAME DOES NOT LIST, IS REFUSED (§5, §0A.6): no override,
  // no flag. A free round risks nothing and is joined as before.
  if (roundPays(round)) { const core = gameIsKnownGood(round.gameId, round.simCoreHash, round.configHash, { networkId: round.networkId, confirmed: confirmedGames, protocolVersion: round.protocolVersion, listing: ownListing(round) }); if (!core.ok) throw new Error(core.why); }
  // A PICK IS AN OUTCOME INDEX (§0A.7a): the seats check it against the game's outcomes; here only its shape
  if (pick !== undefined && pick !== null && (!Number.isInteger(pick) || pick < 0 || pick > 255)) throw new Error('a pick is an outcome index, 0 to 255');
  const order = limitPrice !== undefined && limitPrice !== null;
  if (order && (pick === undefined || pick === null)) throw new Error('an order backs an outcome: it needs a pick');
  if (order && (!Number.isInteger(limitPrice) || limitPrice < 1 || limitPrice > 0xffffffff)) throw new Error('a limit price is a whole number of the price scale, 1 or more');
  // THE SIGNER NODE'S KEY IS THE SEED'S KEY FOR THIS ROUND, and nothing else (§24,
  // v4.6.2, F2). A payout and a refund go to it, so a page that joined a player
  // under any other key - a bug, or a host that lies - would send the money
  // where the player's own check (`refund-key.mjs`) cannot find it. So the key
  // is derived here, and a key or a dealt stake naming another is refused.
  // `playerOrder`: an order's own key - the seed's key for this round and that order number, checked the same way
  // FRAME-SIGNED ENTRIES (kanban #4895, protocol 42): in pocket mode the round key is the wallet frame's at the login page's origin
  // (pocket-lobby.js framedPlayer) - made there from the seed as playerFor makes it here, and never held by this page; a framed key is
  // taken only on a round of 42+ (below it no seat signs the pocket ticket that funds it)
  const isFramed = !!(framed && framed.framed === true && framed.pubkey instanceof Uint8Array && framed.pubkey.length === 32);
  if (isFramed && !runsPocketRule(round.protocolVersion)) throw new Error(`a round key held by the wallet frame is for a round of protocol ${POCKET_VERSION} or later`);
  const player = isFramed ? { pubkey: framed.pubkey, roundId: roundIdOf(round), order: playerOrder, framed: true } : playerFor(round, { seed, curve, order: playerOrder });
  if (playerPubkey !== undefined && toHex(playerPubkey) !== toHex(player.pubkey))
    throw new Error('that player key is not the one this seed makes for this round: a payout or '
      + 'refund to it reaches a key the player cannot check');
  if (stake && stake.handout && toHex(stake.handout.playerPubkey) !== toHex(player.pubkey))
    throw new Error('that stake was dealt under another player key than this seed\'s for this round');
  if (stake && (!stake.stakeCommitment || !stake.vssSharesRef))
    throw new Error('that is not a dealt stake: it names no commitment or no shares');
  if (stake && stake.vssSharesRef.some((b) => b !== 0) && !stake.stakePoint)
    throw new Error('that stake publishes shares and names no stake point, so no seat could check them');
  // A PAYING ROUND LOCKS ITS STAKE, OR IT IS NO ROUND (§23.6, RULED 2026-09-24): one that takes a stake and names
  // no federation was the withdrawn hold invoice's, and no entry is built for it.
  if (roundPays(round) && !roundLocks(round))
    throw new Error('this round takes a stake and names no federation, so it is not a round of this network (§23.6)');
  // A LOCKING ROUND'S ENTRY NAMES THE ATTESTED CLAIM KEY (§23.1 step 0): with
  // no attestation the page refuses the signer node - "a client MUST refuse to lock
  // to a key without them" - rather than name a key nobody vouched for.
  // A round whose locks name its seats' own keys has no claim key, so its entry names 32 zero bytes there (§7, ruling 21939, kanban #7803).
  const attested = roundLocks(round) && !namedClaims(round);
  if (claimKey && roundLocks(round) && !attested)
    throw new Error('this round\'s locks name its seats\' own keys, so it has no claim key, and one was handed in');
  if (attested && !(claimKey && claimKey.ref instanceof Uint8Array && claimKey.ref.some((b) => b !== 0)))
    throw new Error('this round\'s stake goes into a federation lock, and no claim key has its seats\' '
      + 'attestation: a client must refuse to lock to a key without it (23.1 step 0)');
  const entry = {
    playerPubkey: player.pubkey,
    stakeCommitment: stake ? stake.stakeCommitment : random(32),
    // NONE ON A SHARED-WORLD ROUND: 32 zero bytes, kept so the entry's encoding and id stay the same shape
    worldSecret: worldIsShared(round, sharedWorldOf(round.gameId)) ? new Uint8Array(32) : random(32),
    // 23.1's `vss_shares_ref`. With a dealt stake it names the handout the
    // committee accepted; without one it is 32 zero bytes, and the field is in
    // the signed bytes either way - so an entry that has shares and one that
    // has none can never be the same entry id.
    vssSharesRef: stake ? stake.vssSharesRef : NO_SHARES,
    // §7's stake-lock fields (v4.6.2). A dealt stake names its point - the
    // handout's A0, which every signer node checks the shares against (F1). A lock
    // round's entry names its lock's outpoint (W1b); the fee lock is not made
    // yet (parked), so it and a non-locking round's outpoint are zeros, said
    // here rather than defaulted.
    stakePoint: stake && stake.stakePoint ? stake.stakePoint : new Uint8Array(33),
    feePreimage: new Uint8Array(32),
    stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    claimKeyAttestationRef: attested ? claimKey.ref : new Uint8Array(32),
    // THE FEDERATION ITS LOCKS ARE IN, on a round that takes any (inFederation; contracts.js FEDERATION_MARKER)
    ...(round.anyFederation ? { federationId: round.federationId } : {}),
    // THE OPERATOR THIS PLAYER IS (§7 operator_id_declaration): only when the player declared one (a player who runs nodes)
    ...(operatorId instanceof Uint8Array && operatorId.length === 32 && operatorId.some((b) => b !== 0) ? { operatorId } : {}),
    // THE WEBSITE THAT BROUGHT THIS ENTRY (2026.0.9): the page's own payout key, paid 20% of the nodes' fee on this
    // stake out of the nodes' 5% - never more for the player. Only on a round of version 9 or later (a seat refuses it below), and
    // only a 33-byte compressed key that is a curve point (kanban #1489, #1675: a ?ref= key that is no point is dropped, as the protocol
    // refuses it at encode - an honest player's join must not fail for a stranger's link)
    ...(isCompressedPoint(frontendPk)
      && Number(round.protocolVersion) >= FRONTEND_FEE_VERSION ? { frontendPk } : {}),
    // THE PICK, ON A MARKET ROUND (§0A.7a): after every other field, so an entry without one keeps its bytes
    ...(pick !== undefined && pick !== null ? { pick } : {}),
    // AND THE ORDER, after the pick (protocol contracts.js ORDER_MARKER): its limit price, and its expiry (`fillEntry`)
    ...(order ? { limitPrice, orderExpiryMs: 0n } : {}),
    // THE COPIED-RUN RULE (§13D, kanban #3612): on a shared-world round of protocol 39 or later the player accepts it before staking, by its hash
    ...(copiedRunApplies(round, sharedWorldOf(round.gameId)) ? { copiedRunRule: copiedRunRuleHashFor(round) } : {}),
    // THE IDENTITY IT PLAYS FOR (version 40, kanban #4281, RULED #4434 comment 13145): this tab's identity key and its consent over (round, round key),
    // in the entry's own bytes - the season books a round of 40 to it and reads no name record (POST /name only shows the name there)
    ...(bot !== true ? (isFramed ? (framed.identityPubkey instanceof Uint8Array && framed.identitySig instanceof Uint8Array && Number(round.protocolVersion) >= TWO_ZERO_VERSION
      ? { identityPubkey: framed.identityPubkey, identitySig: framed.identitySig } : {}) : entryIdentityFor(round, { seed, curve, player })) : {}),
    // A BOT'S ENTRY (kanban #581: a market maker script, never a player): marked, so the leaderboard and its payouts leave it out
    ...(bot === true ? { bot: true } : {}),
    stakeMsat: stakeOf(round),
    // THE NODE FEE, AND IT IS 2% OF THIS ENTRY'S OWN STAKE - taken OUT of it,
    // never on top (22A). The stake is the one number the wallet commits; the
    // hold is for what is left once the fee and the donation are out.
    //
    // This was `0n` on every entry the page ever built, and `feeMatchesEntry`
    // - the rule that says an entry's fee must be exactly `entryFeeMsat` of
    // its stake - had ZERO CALLERS outside its own tests, so nothing refused
    // one. Measured on the fixture stake: 2% of 100000 msat is 2000, and the
    // page wrote 0, so every paying entry it made DID NOT STAND. Too little
    // and the round collected less than the fee table will owe its nodes.
    //
    // A free round is 2% of nothing, which is nothing, so the same line is
    // right for both and there is no branch to get wrong.
    feeMsat: entryFeeMsat(stakeOf(round), feeBpsForRound(round)),
    donationMsat,
    joinTick: 0,
  };
  return { round, entry, stakePoint: (stake && stake.stakePoint) || null };
}

/**
 * THE LOCK FILLED INTO A BUILT ENTRY: its outpoints and fee preimage, and what is known only once it is made - the join tick, the items
 * signed for this run, an order's expiry. `built` stays as it was, so another lock can be filled into the same build.
 */
export function fillEntry({ round, entry, stakePoint }, { stakeLock = null, joinTick = 0, items = null, orderExpiryMs = 0n } = {}) {
  if (entry.limitPrice !== undefined && typeof orderExpiryMs !== 'bigint') throw new Error('an order\'s expiry is BigInt ms (0n: until the market closes)');
  // AND IT NAMES THE LOCK ITSELF (§7 stake_lock_outpoint, W1b). The page used to
  // write zeros here for every round, so a lock round's signer node named no lock and
  // the signer node could only refuse it. A lock round's entry is not built without a
  // real outpoint, and a round that locks nothing is not handed one.
  if (roundLocks(round) && !(stakeLock && stakeLock.outpoint && stakeLock.outpoint.txid instanceof Uint8Array
    && stakeLock.outpoint.txid.length === 32 && stakeLock.outpoint.txid.some((b) => b !== 0)))
    throw new Error('this round\'s stake goes into a federation lock, and no lock was made: an entry naming '
      + 'no stake lock outpoint is one no seat can commit (23.1 step 5)');
  if (!roundLocks(round) && stakeLock)
    throw new Error('this round names no federation, so there is no lock for its entry to name');
  if (stakeLock && stakePoint && !(stakeLock.fields && stakeLock.fields.paymentImage
    && toHex(stakeLock.fields.paymentImage.bytes) === toHex(stakePoint)))
    throw new Error('that lock is not to this stake\'s point, so it is not this entry\'s lock');
  const feeLock = feeLockOf(stakeLock, entry.feeMsat), at = (o) => ({ txid: o.txid, outIdx: BigInt(o.outIdx) });
  const donations = (stakeLock && Array.isArray(stakeLock.donations) && stakeLock.donations) || [], reserve = donations.find((d) => d.reserve), given = donations.filter((d) => !d.reserve);
  return {
    ...entry,
    // AND ITS FEE LOCK, ONLY WHEN THE PAGE MADE ONE (Pick b: a fee lock is minted only when claiming it
    // can pay a signer node): F handed over openly (F5) and the lock's outpoint. Otherwise zeros, said
    // here - no fee lock, nothing to claim.
    //
    // THERE IS NO SECOND BRANCH. A paying round with no fee lock used to mint a random F anyway, because
    // "on Lightning custody that lock is its own hold invoice" and a hold on a zero preimage was refused.
    // That hold was the withdrawn Lightning custody's, which does not exist (§23.6, RULED 2026-09-22 22:59): the only fee lock
    // is the federation's, and a round that mints none has no fee secret to name.
    ...(feeLock ? { feePreimage: feeLock.preimage, feeLockOutpoint: at(feeLock.outpoint) } : {}),
    ...(stakeLock ? { stakeLockOutpoint: at(stakeLock.outpoint) } : {}),
    // THE DONATION OUTPUTS THE LOCK TRANSACTION MADE (2026-10-03): named only when there are any
    ...(given.length ? { donationOutpoints: given.map(at) } : {}),
    // THE RESERVE LOCK (protocol 11, §27A.9.2): the output the lock transaction paid the federation's reserve key
    ...(reserve ? { reserveOutpoint: at(reserve) } : {}),
    // THE ITEMS IT PLAYS WITH (protocol 10): each with its owner's proof for this entry (item-buy.js entryItemsFor) -
    // only on a round of version 10 or later, and only when there are any, so every other entry keeps its bytes
    ...(Array.isArray(items) && items.length && Number(round.protocolVersion) >= ITEMS_VERSION ? { items } : {}),
    ...(entry.limitPrice !== undefined ? { orderExpiryMs } : {}),
    joinTick,
  };
}

/**
 * THE PAGE AS DEALER. 23.1 step 1 and 2, and the half letter 29 left named.
 *
 * The player chooses P, publishes `sha256(P)` as the stake commitment their
 * hold invoice is issued against, splits P 5-of-7 over the settlement
 * committee and seals one share to each signer node. Nobody else ever sees P: the
 * page is where it is generated and the page is where it is forgotten.
 *
 * WHY THIS IS AN INPUT DEVICE AND NOT A SIMULATOR. Nothing here computes an
 * outcome, reads a truck, or decides what a run came to. It generates key
 * material and encodes it. The core stays where it is.
 *
 * THE CURVE IS INJECTED, exactly like `sign` and `verify`: this bundle carries
 * no crypto on purpose, because a vendored curve sitting in the page is an
 * implementation of the thing that pins money that nobody audits. The caller
 * hands in `pointFromScalar`, `combinePoints` and `ecdhShared`.
 *
 * P IS NOT REDUCED. About one preimage in 2^128 is not below the group order,
 * and the answer is another preimage rather than this one taken modulo n -
 * reducing would change the number the payment hash already commits to, and
 * the shares would then open something the Entry Contract does not name.
 */
export async function stakeFor(round, { signerNodes, curve, random, playerPubkey, needed: asked, confirmedGames = null } = {}) {
  if (!round || !round.id) throw new Error('a stake is dealt for a round, and that is not one');
  // NO STAKE ON A CORE THIS CLIENT DOES NOT KNOW (§5). Refused before anything
  // is dealt, so a backdoored round gets no handout, no hold and no signer node.
  { const core = gameIsKnownGood(round.gameId, round.simCoreHash, round.configHash, { networkId: round.networkId, confirmed: confirmedGames, protocolVersion: round.protocolVersion, listing: ownListing(round) }); if (!core.ok) throw new Error(core.why); }
  // AT THE ROUND'S THRESHOLD, the one the node's door takes and its settle
  // opens at (M3.3-26). The default was a flat 5 whatever the round, and any
  // other number is a stake the door refuses - so it is refused here first.
  if (round.settlementSlots === undefined)
    throw new Error('this round names no settlement slots, so no threshold to deal its stake at');
  const needed = sharesNeededFor(round);
  if (asked !== undefined && asked !== needed)
    throw new Error(`a stake dealt ${asked} of ${signerNodes ? signerNodes.length : 0} is refused: `
      + `this round's stakes open at ${needed} of ${round.settlementSlots}`);
  if (!Array.isArray(signerNodes) || signerNodes.length < needed)
    throw new Error(`a threshold of ${needed} cannot be dealt to ${signerNodes ? signerNodes.length : 0} seats`);
  if (!curve || typeof curve.ecdhShared !== 'function' || typeof curve.pointX !== 'function')
    throw new Error('dealing a stake needs a curve, and none was injected');
  if (!playerPubkey || playerPubkey.length !== 32)
    throw new Error('a stake is dealt by a player, and that is 32 bytes of key');

  let preimage = random(32);
  for (let tries = 0; scalarFrom32(preimage) >= FIELD; tries++) {
    if (tries > 8) throw new Error('this randomness never produced a scalar of the group');
    preimage = random(32);
  }

  const ephemeralSecret = random(32);
  const dealt = await dealHandout({
    preimage, signerNodes, roundId: round.id, playerPubkey,
    ephemeralSecret, ephemeralPubkey: curve.pointX(ephemeralSecret),
    coefficients: Array.from({ length: needed - 1 }, () => scalarFrom32(random(32)) % FIELD),
    needed, curve, bound: bindsHandout(round.protocolVersion),   // kanban #7315
  });
  if (!dealt.ok) throw new Error(dealt.why);

  return {
    // WHAT THE PLAYER KEEPS. It never leaves this object, and the caller is
    // the page: a node that had it could settle alone, which is the whole
    // reason the shares exist.
    preimage,
    stakeCommitment: sha256(preimage),
    vssSharesRef: dealt.id,
    // §23.1 step 1 (v4.6.2): P.G, which IS the handout's constant commitment
    // A0 - so every signer node can check the shares open to this stake (F1).
    stakePoint: dealt.handout.commitments[0],
    handout: dealt.handout,
    // Ready to POST to every signer node, because a handout no signer node accepted is a
    // reference the entry cannot name.
    body: encodeHandout(dealt.handout),
  };
}
