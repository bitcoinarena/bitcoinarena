// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE DAY'S DUTY, ONE ENGINE FOR THE NODE AND THE RUNNER (kanban #702, 2026-10-26: "The round runners must be an integrated part of the
 * node. Who decides what round is posted today? There is something in the spec"). What tools/run-testnet4-paid.mjs PAID_DUTY_DAILY did,
 * lifted out with everything it read handed in: the node's own duty poster (duty-poster.js) runs it on its own chain, census, wallet and
 * seats; the runner keeps working by calling the same code until the six runner processes are retired.
 *
 *   WHO       day d's duty (duty.js): the census at the day's anchor in duty order, H(duty tag || network_id || d || node key); the first
 *             is due from the day's start, each next one an hour later while the day's marker is not seen - capped at rank
 *             DUTY_DAY_RANK_CAP (duty-guard.js), so nodes that post nothing cannot push the post towards the evening
 *   WHAT      ONE transaction per app: the next UTC day's rounds in every federation, the newest version the census can draw, the day's
 *             marker OP_RETURN "ARN" 'D' day item beside the series publications, announced to the seats at once (POST /expected), the
 *             series posted to them once the publication is in a block (POST /series)
 *   AFTER     (kanban #689) every posting judged each look - publication below its beacon, its census on the chain the seats follow,
 *             the beacon 6 deep, the committee drawn on the seats - and a day that is dead, or not drawable 4 h before it starts, gets an
 *             emergency grid of what is left of it, carrying its own marker
 *   REORGS    (2026-10-26, the owner: "The hardened round poster must also check for reorgs and forks and repost automatically as needed.
 *             We may never be without a valid round on a day"): a posting whose census block the chain left, or whose census the seats'
 *             chains do not hold, is dead; one dropped back to the mempool by a reorg is watched again, its fee raised near its committee
 *             time, dead once its beacon passes it unconfirmed; one whose coins a mined transaction spends (conflicted) is dead at once -
 *             and a dead day is posted again, at once, as an emergency grid covering from as soon as it can start
 *
 * Nothing here exits the process: a seat that does not answer, a chain read that fails, a grid that is refused - each is said and the next
 * look (a minute later) tries again.
 */
import { join } from 'node:path';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { daySlotOf, targetDay, anchorHeight, dutyDrawOrder, dutyMarkerOutput, dayMarkersOf, postedSeriesOf, itemTag, DUTY_DAY_MS, DUTY_COMMITTEE_LEAD_MS,
  DUTY_DAY_MS as DUTY_DAY_MS_UTC, DUTY_COMMITTEE_LEAD_MS as DUTY_COMMITTEE_LEAD_MS_UTC,
  backupMarkerOutput, backupPostDue, DUTY_BACKUP_COMMITTEE_LEAD_MS, DUTY_BACKUP_CENSUS_DEPTH, DUTY_BACKUP_RANK_CAP,
  dayStartMs, DUTY_BACKUP_AFTER_MS, DUTY_FALLBACK_MS, DUTY_POST_BY_MS } from '../../arena-protocol/src/duty.js';
import { medianTimePast } from '../../arena-protocol/src/beacon.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { marketExpiryBlocks } from '../../arena-protocol/src/lock-expiry.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { DUTY_KIND } from '../../arena-protocol/src/manifest.js';
import { beaconBlockIn } from './publication-wait.js';
import { readHeld, heldText, writeHeld, keepOrder } from './duty-held.js';
import * as guard from './duty-guard.js';
import { jsonUpTo, binaryUpTo, listedGames, PEER_LISTING_BYTES, PEER_ROUNDS_BYTES, PEER_ROUNDS_ROWS, PEER_HEADERS_SLACK, PEER_HEADERS_BYTES } from './peer-read.js';   // kanban #1723, #2018, #2052

// THE DAY'S POSTING FEE (kanban #4084, measured 2026-12-04): at 0.1 sat/vB (the node's relay floor since Core 29.1) the postings paid 18-23 sat
// and public testnet4 miners left them out for hours - their blocks take nothing under 1 sat/vB. 2 sat/vB, raised to at most 8 near the
// committee time (the transaction stays replaceable). duty_fee_rate / duty_max_fee_rate still set either.

export const DUTY_FEE_RATE_DEFAULT = 2, DUTY_MAX_FEE_RATE_DEFAULT = 8;
/** A relay refusal that names the transaction's form (a second OP_RETURN under an older relay policy), not its money or its inputs. */
export const NON_STANDARD = /multi-op-return|scriptpubkey|datacarrier|non-?standard|tx-size|dust/i;
/** The posting's fee rates from env (ARENA_DUTY_FEE_RATE, ARENA_DUTY_MAX_FEE_RATE) -> { feeRate, maxFeeRate }; the raise never under the first rate. */
export function dutyFeeRates(env = {}) {
  const feeRate = Number(env.ARENA_DUTY_FEE_RATE || DUTY_FEE_RATE_DEFAULT);
  const maxFeeRate = Math.max(Number(env.ARENA_DUTY_MAX_FEE_RATE || DUTY_MAX_FEE_RATE_DEFAULT), feeRate);
  return { feeRate, maxFeeRate };
}

export const DUTY_APPS = Object.freeze(['updown', 'rps', 'nextblock']);
/** How many seats must have answered their rounds before an emergency grid is posted on what they say (fewer known: all of them). */
export const DUTY_MIN_SEATS = 3;
/** The seats' rounds are read again this often. */
const SEAT_ROUNDS_KEPT_MS = 10 * 60000;
/** kanban #6654: an answer older than this is asked for again before an emergency grid is posted on it. */
const READ_AGAIN_AFTER_MS = 60000;
/** kanban #6654: a posting is judged not drawn only by an answer asked this long after its beacon was first seen deep enough: the seats draw it then. */
const DRAW_SEEN_MS = 10 * 60000;
/** kanban #6654: after a posting that failed, each rank tries in its own turn of this length, so many turns in a row - not every node in the minute it works again. */
const TURN_MS = 3 * 60000, TURNS_MOST = 12;
/** A publication sent again (our bitcoind, the public chain) or re-announced at most this often per tx (kanban #1126). */
export const DUTY_RESEND_EVERY_MS = 10 * 60000;
/** A fee raise re-announced to the seats at most this many times while a seat does not take it; parents walked this deep. */
export const DUTY_REANNOUNCE_TRIES = 6;
export const DUTY_RESEND_DEPTH = 4;
// KEPT `ms`, BUT NOT AN ANSWER NOBODY GAVE (#702, measured on seat 4 2026-10-26 11:43Z: a first read that found no seat was kept 10 min and
// judged the days "drawn on 0 of 0 seats"): `empty(v)` true is read again at the next ask
const keptFor = (ms, read, now = Date.now, empty = () => false) => { let at = 0, v = null; return async (fresh = false) => { if (fresh || !v || empty(v) || now() - at > ms) { v = await read(); at = now(); } return v; }; };

/**
 * WHO A DAY MARKER IS FROM (kanban #1168, the state machine audit of 2026-11-06: a day marker is a bare 12-byte OP_RETURN, and any such
 * marker in a block or the mempool read "posted" at every duty node - ~5 near-free transactions an app suppressed its day, and foreign
 * emergency markers held the emergency grid back). A marker COUNTS - for "posted", for another node's posting of the day, for the emergency
 * grids on their way - only when it is
 *   OWN       one of this duty's own postings (its kept file names the txid, or one it replaced by a fee raise), or
 *   DUTY      its transaction publishes a series ("ARN" 'S' output) whose signed line this node holds - the line's creator signature over
 *             the series id checked when the line was taken (POST /series, POST /expected) - and that creator is in the day's duty order
 *             (the census at the day's anchor), or
 *   TRUSTED   that creator is one the operator names (`creators`: ARENA_DUTY_CREATORS on a node, the runner's own creator key and
 *             DUTY_CREATORS on a runner) - the publisher of a runner whose creator key is not a node of the census.
 * Every other marker is UNREAD (no line of its series held here, or no order for its day yet) or FOREIGN (a creator outside both): said in
 * the status, counted for nothing.
 */
/** How much earlier than its creator's hour a marker may be first seen and still count: clocks, and testnet4's block times (kanban #1219). */
export const MARKER_EARLY_SLACK_MS = 30 * 60000;
export const MARKER = Object.freeze({ OWN: 'OWN', DUTY: 'DUTY', TRUSTED: 'TRUSTED', UNREAD: 'UNREAD', FOREIGN: 'FOREIGN' });
export const markerCounts = (standing) => standing === MARKER.OWN || standing === MARKER.DUTY || standing === MARKER.TRUSTED;
/** One marker's standing (MARKER): `own` its txid is one of this duty's postings, `creator` hex of its series' line or null, `order` the day's duty order (keys) or null. */
export function markerStanding({ own = false, creator = null, order = null, trusted = new Set() }) {
  if (own) return MARKER.OWN;
  if (!creator) return MARKER.UNREAD;
  const c = String(creator).toLowerCase();
  if (trusted.has(c)) return MARKER.TRUSTED;
  if (!order || !order.length) return MARKER.UNREAD;
  return order.some((k) => toHex(k) === c) ? MARKER.DUTY : MARKER.FOREIGN;
}

/**
 * A POSTING'S FEE RAISE, ONE STEP AT A TIME (kanban #1168: bumpfee set k.txid, but the file was written only after the re-announce and the
 * rebroadcast - network calls - so a crash between them lost the new txid, and the old one, replaced, read as conflicted: dead, a day posted
 * again). NONE -> ASKED is written before bumpfee is called; ASKED -> DONE with the new txid right after it answers; a duty that starts
 * on ASKED asks the wallet what replaced the old txid (replaced_by_txid) and takes that - or, nothing replaced it, the raise was never made:
 * back to NONE, asked again.
 */
export const BUMP = Object.freeze({ NONE: 'NONE', ASKED: 'ASKED', DONE: 'DONE' });
const BUMP_MOVES = Object.freeze({ [BUMP.NONE]: [BUMP.ASKED, BUMP.DONE], [BUMP.ASKED]: [BUMP.DONE, BUMP.NONE], [BUMP.DONE]: [] });
/**
 * WHETHER BITCOIND ANSWERED NO (kanban #1371, audit 2 #1204 FED-C2): a JSON-RPC error in its body (chain-rpc.js "bitcoind refused ...", or the HTTP 500 a
 * JSON-RPC 1.0 error comes with) - not a transport error ("did not answer": a reset, a restart), not a wallet still loading (-28), not a non-JSON answer.
 * Only a definite no ends a fee raise without its new txid; anything else leaves it ASKED for the wallet to settle.
 */
export const bitcoindRefused = (e) => {
  const m = String((e && e.message) || e || '');
  if (/"code":\s*-28\b|loading|warming up|rescanning/i.test(m)) return false;
  return /^bitcoind refused /.test(m) || /^bitcoind answered 5\d\d: .*"error":\s*\{/.test(m);
};
export const bumpOf = (k) => (k.bump && k.bump.state) || (k.bumped ? BUMP.DONE : BUMP.NONE);
/** The posting `k` moved to bump state `to` (BUMP_MOVES), `fields` merged in: answers false (k unchanged) for a move that is not one. */
export function bumpStep(k, to, { atMs = Date.now(), ...fields } = {}) {
  const from = bumpOf(k);
  if (!BUMP_MOVES[from].includes(to)) return false;
  const was = k.txid;
  Object.assign(k, fields);
  k.bump = { state: to, atMs, ...(to === BUMP.ASKED ? { from: was } : {}) };
  k.bumped = to === BUMP.DONE;
  return true;
}

/**
 * WHAT A GRID OF `game` IS BUILT ON NOW (kanban #689): the census `censusDepth` below the tip, its block hash, the newest version's
 * fields, the donation set in force there - refused (ok false, why) when the seats do not follow that block's chain or no version is
 * drawable. Handed in:
 *   chainCall(method, params)  the chain's RPC (getblockcount, getblockhash)
 *   prepare(height)            makes the census at `height` readable (the runner's view window); may be absent
 *   censusEntriesAt(height, game)  the census there, entries with roles and hostedGames (sync or async)
 *   contractAt(game, height)   the round contract the hosting check reads (networkId, slots, bond floor, protocol)
 *   catalogSeats()             seat URLs whose GET /games is the catalog;  chainSeats() seat URLs asked GET /headers;  localCount
 *   devOf                      { game: developer key hex };  protocolFor(game) the protocol a version may require at most (undefined: any)
 *   pinnedFor(game, slot), builtinFor(game)   the runner's pins and built-in versions (the node has neither)
 *   cores { nextblock, rps }, rpsBase   the core asked for, the RPS ticks a version's fields start from
 *   donationSetAt(height)      the donation set in force there (bytes)
 */
export function createGridBase({ chainCall, prepare = null, censusEntriesAt, contractAt, catalogSeats, chainSeats, localCount = 0, devOf = {},
  protocolFor = () => undefined, pinnedFor = () => null, builtinFor = () => null, cores = {}, rpsBase = {},
  donationSetAt, censusDepth = 6, checkSeats = 16, decode, idOf, manifestSigned = undefined, blockHashOf, fetchFn = fetch, say = () => {}, now = Date.now,
  // THE DUTY FROM THE MANIFESTS (§25A.4, kanban #3970): `templateOf(game)` names a family no legacy app is ({ name, dev, shapeIndex }), null for
  // the legacy apps (DUTY_APPS, shape 0); `capitalAt(game, height)` -> { ok, why } whether protocol 40 may be written on that census (#3921) -
  // absent: not judged here (openGrid's gridProtocolOf judges it again)
  templateOf = () => null, capitalAt = null }) {
  // a census seat's answer, read up to a bound (kanban #1723, the poster's copy of #1540): any bonded seat could answer GET /games
  // with 120 MB, and r.json() held all of it in the poster - the seat's own process - on every pass
  const seatJson = async (url, ms = 20000, maxBytes = PEER_LISTING_BYTES) => { const r = await fetchFn(url, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) { r.body?.cancel().catch(() => {}); throw new Error(`${url}: ${r.status}`); } return jsonUpTo(r, maxBytes); };
  // THE APPS THE SEATS HOLD (GET /games, every manifest checked against its id), read again every 5 min; at most
  // PEER_LISTING_GAMES entries of each seat's listing are walked (kanban #1723)
  const seatCatalog = keptFor(5 * 60000, async () => guard.catalogOf((await Promise.all((await catalogSeats()).map((u) => seatJson(`${u}/games`)
    .then((got) => ({ games: listedGames(got) })).catch(() => null)))).filter(Boolean),
    { decode, idOf, ...(manifestSigned ? { signed: manifestSigned } : {}) }), now, (c) => !c || !c.size);
  // THE SEATS' CHAINS (GET /headers), read again every 15 min. BOUNDED (kanban #2018, #2052): each answer is read up to the reader's own
  // chain plus PEER_HEADERS_SLACK blocks of 80 bytes - r.arrayBuffer() held whatever a census seat sent (256 MB measured, 3,355,443
  // headers hashed) - and the seats are read HEADER_READS at a time, not all checkSeats at once
  const HEADER_READS = 4;
  const seatChains = keptFor(15 * 60000, async () => {
    let maxBytes = PEER_HEADERS_BYTES;
    try { const tip = Number(await chainCall('getblockcount', [])); if (Number.isSafeInteger(tip) && tip >= 0) maxBytes = Math.min(PEER_HEADERS_BYTES, (tip + 1 + PEER_HEADERS_SLACK) * 80); } catch { /* tip not known: the fixed bound */ }
    const urls = (await chainSeats()).slice(0, checkSeats);
    const sets = new Array(urls.length).fill(null);
    for (let i = 0; i < urls.length; i += HEADER_READS) {
      await Promise.all(urls.slice(i, i + HEADER_READS).map(async (u, j) => {
        try {
          const r = await fetchFn(`${u}/headers`, { signal: AbortSignal.timeout(30000) });
          if (!r.ok) { r.body?.cancel().catch(() => {}); return; }
          sets[i + j] = guard.headerHashes(new Uint8Array(await binaryUpTo(r, maxBytes)), blockHashOf);
        } catch { /* no answer, or past its bound: says nothing */ }
      }));
    }
    return { local: localCount, sets };
  }, now, (c) => !c.sets.some(Boolean));
  // A MAJORITY OF ALL THE SEATS ASKED - and of the OTHER machines' seats when three or more of them answer: seats that read the same
  // bitcoind agree with it on a branch of its own whatever the rest of the network follows (10-26, 157625)
  const agreementOf = (hash, c) => {
    const all = guard.chainAgreement({ hash, answers: c.sets });
    const others = guard.chainAgreement({ hash, answers: c.sets.slice(c.local) });
    return all.ok && !others.ok && others.of >= 3 ? { ...others, why: `${others.why} (the other machines' seats)` } : all;
  };
  const censusAgreed = async (hash) => {
    let got = agreementOf(hash, await seatChains());
    if (!got.ok) got = agreementOf(hash, await seatChains(true));   // asked again once: the seats move
    return got;
  };
  // `without` (kanban #6066): game ids the grid's own census does not list - the next older version is taken instead
  // A CENSUS THIS NODE CANNOT JUDGE IS NO GRID (kanban #6964, measured 2026-12-23 04:01Z: the hosting root that governed census 167816 was not judged yet,
  // the built-in version stood in and the day went out at protocol 27 with 42 in force - no seat takes it): nothing is posted, the next pass asks again.
  // `unjudged` marks it from the census reader (duty-poster.js censusFor) up to the duty, which says it (state().unjudged)
  const notJudged = (why) => ({ ok: false, unjudged: true, why: `the census is not judged here yet, nothing posted, asked again: ${why}` });
  // `gameId` (kanban #7678): the version of the day's own grid, which its emergency grid is built at. Only when that version cannot be posted on this
  // census (no longer listed), or it failed the day already (`gameFailed`: why), is it the newest, `versionWhy` saying so - a census or a catalog not
  // read raises nothing. That newest one (owner 2026-12-26) is a version the seats list - no pin, no built-in stands in - and none above the version the operator names for the day (pinnedFor)
  async function newestFields(game, { censusHeight, slot, gameId = null, gameFailed = null, without = [] }) {
    let cat = null, entries = null, why = '';
    try { cat = await seatCatalog(); } catch { cat = null; }
    if (cat && without.length) cat = new Map([...cat].filter(([id]) => !without.includes(String(id).toLowerCase())));
    try { entries = await censusEntriesAt(censusHeight, game); } catch (e) { if (e && e.unjudged) return notJudged(e.message); why = e.message; }
    if (!entries && !why) why = `no census at ${censusHeight}`;
    const contract = await contractAt(game, censusHeight);
    let cap = null;
    const capital = async () => { if (!cap) { cap = { ok: true }; if (typeof capitalAt === 'function') { try { cap = await capitalAt(game, censusHeight); } catch (e) { cap = e && e.unjudged ? notJudged(e.message) : { ok: false, why: e.message }; } } } return cap; };
    const read = { slot, entries, why, contract, capital };
    if (!gameId) return fieldsFrom(game, { ...read, cat });
    if (!cat || !cat.size || !entries) return { ok: false, why: !cat || !cat.size ? 'no seat answered GET /games' : why };
    const g = cat.get(gameId);
    const own = gameFailed ? { ok: false, why: gameFailed } : g ? await fieldsFrom(game, { ...read, cat: new Map([[gameId, g]]), listedOnly: true }) : { ok: false, why: 'no seat lists it' };
    if (own.ok || own.unjudged) return own;
    const ownWhy = `the day's own ${g ? g.version : '(no number known)'} (${gameId.slice(0, 16)}) cannot be posted (${own.why})`;
    const pin = pinnedFor(game, slot), pinId = pin && pin.gameId ? toHex(pin.gameId) : null, bar = pinId ? cat.get(pinId) : null;
    if (pinId && !bar) return { ok: false, why: `${ownWhy}, and no seat lists the version the operator names (${pinId.slice(0, 16)}): which versions are above it is not known` };
    const newest = await fieldsFrom(game, { ...read, cat: bar ? new Map([...cat].filter(([, x]) => x.version <= bar.version)) : cat, listedOnly: true });
    const upTo = bar ? ` up to ${bar.version}, which the operator names` : '';
    if (newest.unjudged) return newest;
    return newest.ok ? { ...newest, versionWhy: `version ${newest.version}, the newest${upTo}: ${ownWhy}` } : { ok: false, why: `${ownWhy}, nor any listed version${upTo}: ${newest.why}` };
  }
  // the fields of the newest version of `cat` that can be posted on this census; `listedOnly`: no pin and no built-in stands in for them
  async function fieldsFrom(game, { slot, cat, entries, why, contract, capital, listedOnly = false }) {
    // A FAMILY'S NEWEST LISTED VERSION WITH A DUTY TEMPLATE IS POSTED FROM IT (§25A.4, kanban #3970) - at protocol 40, so only where 80 % of the
    // census's capital lists 40 (#3921); otherwise a legacy app's day is the newest version below 40, exactly as before, and a family that is
    // no legacy app posts nothing
    const fam = templateOf(game);
    const name = fam ? fam.name : guard.DUTY_APP_NAMES[game], dev = fam ? fam.dev : devOf[game];
    let notTemplate = !cat || !cat.size ? 'no seat answered GET /games' : why || 'not read';
    if (cat && cat.size && entries) {
      const tp = guard.pickTemplateVersion({ name, dev, catalog: cat, entries, contract, shapeIndex: fam ? fam.shapeIndex : 0 });
      const cap = tp.ok ? await capital() : null;
      if (cap && cap.unjudged) return cap;
      if (tp.ok && cap && cap.ok) {
        const f = guard.templateFieldsOf(tp.pick, tp.shape, { preferCore: cores[game] || '', h2h: rpsBase, fromHex });
        const st = guard.templateStakes(tp.shape, { entries, networkId: contract && contract.networkId });
        if (st.skipped.length) say({ dutyVersion: 'STAKES SKIPPED', game, version: tp.pick.version, skipped: st.skipped });
        if (!f.ok) return { ok: false, why: f.why };
        const stakesSat = guard.offeredStakes(name, st.stakesSat);   // kanban #5955
        if (!stakesSat.length && st.stakesSat.length) return { ok: false, why: `${name} ${tp.pick.version}: its duty shape leaves no stake but the free one, which is not posted${st.skipped.length ? ` (${st.skipped.map((x) => x.why).join('; ')})` : ''}` };
        if (!stakesSat.length) return { ok: false, why: `${name} ${tp.pick.version}: every stake of its duty shape is over this census's bracket (${st.skipped.map((x) => x.why).join('; ')})` };
        return { ok: true, fields: f.fields, configs: f.configs || null, periodMs: f.periodMs, marketTerms: f.marketTerms, version: tp.pick.version, id: tp.pick.id,
          hosts: `${tp.have}/${tp.need}`, requiredProtocol: f.requiredProtocol, protocolMost: f.protocolMost ?? null, minScoreAtLeast: f.minScoreAtLeast, runTicksMax: f.runTicksMax,
          template: { ...guard.templateShapeOf(tp.shape, fam && fam.dayMs ? { dayMs: fam.dayMs } : {}), stakesSat, skipped: st.skipped } };
      }
      notTemplate = tp.ok ? `protocol 40 not written: ${cap ? cap.why : 'not read'}` : tp.why;
      if (tp.ok || !tp.none) say({ dutyVersion: 'TEMPLATE NOT POSTED', game, why: notTemplate });
    }
    if (fam) return { ok: false, why: `nothing from ${name}'s duty template: ${notTemplate}` };
    // A LEGACY DAY IS A VERSION BELOW 40 (kanban #3921, #3970): a 2.0 version is posted from its template above, never as a legacy day
    const below = Math.min(Number.isFinite(Number(protocolFor(game))) ? Number(protocolFor(game)) : Infinity, TWO_ZERO_VERSION - 1);
    const picked = cat && cat.size && entries
      ? guard.pickNewestVersion({ name, dev, catalog: cat, protocol: below, hosts: (id) => guard.hostsOf(entries, contract, fromHex(id)) })
      : { ok: false, tried: [], why: !cat || !cat.size ? 'no seat answered GET /games' : why };
    if (listedOnly && !picked.ok) return { ok: false, why: picked.why };
    const pin = pinnedFor(game, slot);
    const v = guard.pinVerdict({ pinId: !listedOnly && pin && pin.gameId ? toHex(pin.gameId) : null, picked, catalog: cat });
    const use = v.use === 'pin' ? pin : v.use === 'pick' ? null : builtinFor(game);
    if (v.loud) say({ dutyVersion: v.use === 'pick' ? 'PIN REFUSED' : v.use === 'pin' ? 'PIN USED, NEWEST UNKNOWN' : use ? 'BUILT-IN USED, NEWEST UNKNOWN' : 'NOTHING POSTED, NEWEST UNKNOWN', game, why: v.why, tried: picked.tried });
    if (v.use === 'pick') {
      const f = guard.dutyFieldsOf(game, picked.pick, { core: game === 'nextblock' ? cores.nextblock : cores.rps,
        preferCore: pin && pin.fields.simCoreHash ? toHex(pin.fields.simCoreHash) : '', base: rpsBase, fromHex });
      if (!f.ok) return { ok: false, why: f.why };
      return { ok: true, fields: f.fields, configs: f.configs || null, periodMs: f.periodMs, marketTerms: f.marketTerms, version: picked.pick.version, id: picked.pick.id, hosts: `${picked.have}/${picked.need}`,
        requiredProtocol: picked.pick.requiredProtocolVersion };
    }
    // A NODE HAS NO PIN AND NO BUILT-IN VERSION: with no newest one known it posts nothing (the runner posts its own, as before). An empty one stood in
    // until 2026-12-27 (kanban #7703): a grid that named no game version, hosted by no node at any protocol and so written at 27 with 42 in force
    if (!use) return { ok: false, why: `${v.why || 'no version to post'}; from its template: ${notTemplate}` };
    const id = use.gameId ? toHex(use.gameId) : null;
    return { ok: true, fields: use.fields, periodMs: use.periodMs, marketTerms: use.marketTerms, version: id && cat && cat.get(id) ? cat.get(id).version : null, id, fallback: true };
  }
  async function gridBase(game, slot = daySlotOf(now()), { depth = censusDepth, gameId = null, gameFailed = null, without = [] } = {}) {
    const tip = Number(await chainCall('getblockcount', []));
    const censusHeight = tip - depth;
    if (prepare) await prepare(censusHeight);
    const censusHash = String(await chainCall('getblockhash', [censusHeight]));
    const agreed = await censusAgreed(censusHash);
    if (!agreed.ok) return { ok: false, why: `census ${censusHeight} (${censusHash.slice(0, 16)}): ${agreed.why}` };
    const v = await newestFields(game, { censusHeight, slot, gameId, gameFailed, without });
    if (!v.ok) return v;
    say({ dutyVersion: v.fallback ? 'fallback' : v.template ? 'template' : 'newest', game, version: v.version, ...(gameId ? { dayGame: gameId.slice(0, 16) } : {}), ...(v.versionWhy ? { versionWhy: v.versionWhy } : {}), ...(v.template ? { stakesSat: v.template.stakesSat.map(String), perDay: v.template.perDay } : {}), gameId: v.id ? v.id.slice(0, 16) : null, hosts: v.hosts, censusHeight, seatsOnChain: `${agreed.agree}/${agreed.of}` });
    return { ...v, censusHeight, censusHash, seatsOnChain: `${agreed.agree}/${agreed.of}`, donationSetId: await donationSetAt(censusHeight) };
  }
  return { gridBase, newestFields, seatCatalog, seatChains, agreementOf, censusAgreed };
}

/**
 * ONE APP'S DAY DUTY. Handed in:
 *   game, item                  the app (updown | rps | nextblock) and its plan item's name (the marker's tag: sha256(item)[0..4])
 *   networkId                   bytes;  local  a Set of this machine's node keys (hex)
 *   dir                         where the postings are kept (<item>-<slot>.json, <item>-<slot>-e<n>.json, status-<item>.json)
 *   chain { view, censusEntriesAt, seatUrls }   the blocks to the tip (headers, transactions), the census's entries at a height, the seats
 *   chainCall, walletRpc        the chain's RPC and the paying wallet's
 *   gridBase                    createGridBase's;  base.ok false is said, nothing published
 *   openGrid(kind, opts)        builds, funds and sends one grid (waitBeacon false): { ok, txid, series, lines } | { dry, ... } | { ok: false, why }
 *   postSeries(line)            -> { took, of, refused }
 *   fedsNow()                   the federations a day names now (a draining one's successor)
 *   seatCatalog, devOf          the seats' apps, each app's developer key
 *   creator, stakeMsat          what every grid names (creatorSecret), its stake
 *   feeRate, maxFeeRate, dry, gridDry, fromDay, committeeLeadMs, rankCap, drawableByMs, emergencyOn, emergencyCommitteeLeadMs,
 *   seedWaitMs, drawSeats, dryRank0, seatsAgreeOn(hash), canPay()
 *   role                        'primary' (the day's grid, from rank 1) or 'backup' (the day's second grid, from rank 2 - duty.js): a backup
 *                               carries the backup marker, a census DUTY_BACKUP_CENSUS_DEPTH deep, its own committee lead, no emergency grids,
 *                               and is never posted by the node that posted the primary (postedPrimary(slot))
 *   announce({ lines, tx, targets })   (kanban #1126) POST /expected of a posting's lines with its publication (hex) to the seats -> { took, of };
 *                               a fee raise changes the txid, and the seats must name the new one
 *   publicSend(hex)             (kanban #1126) the publication sent to the public chain (Esplora POST /tx) -> { ok, status, text, base }; absent: not sent
 *   say(o), now()
 * -> { look(), state() }: look() runs one pass (never throws); state() what the last pass saw, for GET /duty.
 */
// ONE CHAIN INDEX PER CHAIN VIEW, FOR EVERY DAY DUTY (kanban #791, allocation sampled 2026-10-30 02:3xZ on test host seat 6: 250 of 815 MB
// allocated in 30 s were parseTransaction, its txid hashing and the index around them - every day duty (Up/Down, RPS, Next Block, each
// primary and backup) parsed every transaction of the last 300 blocks on each 60 s pass, while the duty poster's chain view only changes
// with the best block). The view is the key: a new tip is a new view, and the index of the old one goes with it. The index is only
// read (its markers spread, filtered, its `at` asked), and its markers carry no per-duty field (markersOf's 'B:' names every backup alike).
const indexOfView = new WeakMap();

export function createDayDuty(o) {
  const { game, item, networkId, local, dir, chain, chainCall, walletRpc, gridBase, openGrid, postSeries, fedsNow, seatCatalog, devOf = {},
    creator = {}, stakeMsat, feeRate = DUTY_FEE_RATE_DEFAULT, maxFeeRate = DUTY_MAX_FEE_RATE_DEFAULT, dry = false, gridDry = false, fromDay = 0,
    committeeLeadMs = guard.DUTY_DAY_COMMITTEE_LEAD_MS, rankCap = guard.DUTY_DAY_RANK_CAP, drawableByMs = guard.DUTY_DRAWABLE_BY_MS,
    emergencyOn = true, emergencyCommitteeLeadMs = guard.DUTY_EMERGENCY_COMMITTEE_LEAD_MS, seedWaitMs = guard.DUTY_SEED_WAIT_MS,
    // kanban #5131: an upgrade grid's own committee lead and tries (testnet4: only pool blocks take a posting of several OP_RETURNs; 2 h was too short)
    upgradeCommitteeLeadMs = null, upgradeTries = guard.UPGRADE_DAY_TRIES,
    drawSeats = 12, dryRank0 = false, seatsAgreeOn = null, role = 'primary', postedPrimary = async () => false, fetchFn = fetch, say = () => {}, now = Date.now, canPay = async () => ({ ok: true }),
    announce = null, publicSend = null, creatorOf = null, seriesInfoOf = null, creators = [], seriesRefused = null, hostingMarkerFor = null,
    // FIELDS THE CALLER SETS ON THE DAY'S ROUNDS (kanban #1398: a head-to-head game's 60 s objection window, once every seat takes it); none by default
    extraFields = () => ({}) } = o;
  // A DAY ROUND'S CLOCK (kanban #3990 ruling 12090, duty-guard.js dayClockOf): its day D and the timeline scaled to it on a regtest devnet; the
  // UTC day's as it stands everywhere else. The names below shadow duty.js's UTC ones for this engine alone.
  const clock = o.clock || null;
  const DUTY_DAY_MS = clock ? clock.dayMs : DUTY_DAY_MS_UTC;
  const daySlotOf = (ms) => Math.floor(Number(ms) / DUTY_DAY_MS);
  const dayStartMs = (slot) => slot * DUTY_DAY_MS;
  const targetDay = (slot) => ({ startMs: (slot + 1) * DUTY_DAY_MS, endMs: (slot + 2) * DUTY_DAY_MS });
  const DUTY_COMMITTEE_LEAD_MS = clock ? clock.committeeLeadMs : DUTY_COMMITTEE_LEAD_MS_UTC;
  // WHO A MARKER IS FROM (kanban #1168, MARKER above): `creatorOf(seriesIdHex)` the creator key (hex) of a series whose signed line this
  // process holds - null for none; `creators` the creator keys the operator names as duty posters beside the day's duty order
  const trusted = new Set((creators || []).map((k) => String(k).trim().toLowerCase()).filter((k) => /^[0-9a-f]{64}$/.test(k)));
  const speakerOfTx = new Map();   // txid -> the creator and the game its series' line names (found ones only: a line not held yet is asked again)
  // a legacy app, or a family posted from its manifest's duty template (kanban #3970: o.template)
  if (!DUTY_APPS.includes(game) && o.template !== true) throw new Error(`no day duty for ${game}`);
  let lastShape = null;   // the shape the last grid was built on (an emergency plan's, before its base is read again)
  // THE FAMILY'S GAME NAME (kanban #3970): a template family's own (o.name), else the legacy app's
  const appName = o.name || guard.DUTY_APP_NAMES[game];
  const backup = role === 'backup';
  // A BACKUP'S MARKERS ARE NAMED APART ('B:' before the tag): its marker kind is 'B', the day's own 'D'
  const tag = backup ? `B:${toHex(itemTag(item))}` : toHex(itemTag(item));
  const primaryTag = toHex(itemTag(item)), backupTag = `B:${toHex(itemTag(item))}`;
  const markersOf = (raw) => dayMarkersOf(raw).map((m) => ({ ...m, tag: m.kind === 'B' ? `B:${m.tag}` : m.tag }));
  // AN EMERGENCY GRID CARRIES ITS OWN MARKER (kanban #689): every machine sees one is on its way, and none is mistaken for the day's posting
  const emergencyItem = `${item}-emergency`, emergencyTag = backup ? 'none' : toHex(itemTag(emergencyItem));
  const emergencyGrids = emergencyOn && !backup;
  // A LATE DAY IS MARKED LATE (kanban #4911, spec comment 14849 point 2): its own item, `<item>-late`, never the day's primary's nor an emergency grid's
  const lateItem = `${item}-late`, lateTag = backup ? 'none' : toHex(itemTag(lateItem));
  const leadMs = backup ? DUTY_BACKUP_COMMITTEE_LEAD_MS : clock ? clock.committeeLeadMs : committeeLeadMs;
  mkdirSync(dir, { recursive: true });
  const fileOf = (slot) => join(dir, `${item}-${slot}.json`);
  const censusAt = new Map();
  let busy = false, lastSaid = '';
  const seen = { slot: null, anchor: null, order: [], rank: -1, posted: false, due: false, markers: [], days: {}, error: null, mine: [], wouldPost: [], unjudged: [], lookedAtMs: null };
  const fail = (why) => { seen.error = { atMs: now(), why: String(why).slice(0, 400) }; };
  // THE POSTINGS KEPT FOR A DAY SLOT, from one read of the folder (kanban #5105): `kept` the day's own (<item>-<slot>.json) and its emergency grids
  // (<item>-<slot>-e<n>.json); `dead` a day round's dead primaries, set aside when it is posted again (kanban #4900 Q2): <item>-<slot>-dead<n>.json -
  // still this node's own postings, not the day's
  const keptFiles = (slot) => {
    const kept = [], dead = [], isEmergency = new RegExp(`^${item}-${slot}-e\\d+\\.json$`), isDead = new RegExp(`^${item}-${slot}-dead\\d+\\.json$`);
    for (const f of readdirSync(dir).sort()) {
      const to = f === `${item}-${slot}.json` || isEmergency.test(f) ? kept : isDead.test(f) ? dead : null;
      if (!to) continue;
      try { to.push({ file: join(dir, f), ...JSON.parse(readFileSync(join(dir, f), 'utf8')) }); } catch { /* unread */ }
    }
    return { kept, dead };
  };
  const keptOf = (slot) => keptFiles(slot).kept;
  const keep = (k) => { const { file, ...rest } = k; writeFileSync(file, JSON.stringify(rest) + '\n'); };
  const deadTxids = (slot) => new Set(keptFiles(slot).dead.flatMap((k) => [k.txid, ...(k.replaced || [])]).filter(Boolean));
  // A DAY'S NEW PRIMARY IS ON THE DISK BEFORE THE DEAD ONE IS MOVED (kanban #5105): the dead primary was renamed after the new posting was published and
  // before its file was written, so a crash between them left no file of the live posting, and the restarted node posted the day once more. The new
  // record is written to <item>-<slot>.json.next first; then the dead primary goes to -dead<n> and .next takes its place. A .next left by a crash is
  // finished the same way when the duty starts.
  const NEXT = '.next';
  const settleNext = (slot) => {
    const next = fileOf(slot) + NEXT;
    if (!existsSync(next)) return;
    if (existsSync(fileOf(slot))) renameSync(fileOf(slot), join(dir, `${item}-${slot}-dead${keptFiles(slot).dead.length + 1}.json`));
    renameSync(next, fileOf(slot));
  };
  for (const f of readdirSync(dir)) { const m = new RegExp(`^${item}-(\\d+)\\.json\\${NEXT}$`).exec(f); if (m) settleNext(Number(m[1])); }
  // THIS DUTY'S OWN POSTINGS OF A DAY: their txids, and the ones a fee raise replaced
  const ownTxids = (slot) => new Set([...keptOf(slot).flatMap((k) => [k.txid, ...(k.replaced || [])]), ...deadTxids(slot), ...seen.mine.filter((x) => x.slot === slot).map((x) => x.txid)].filter(Boolean));
  /**
   * A DEAD DAY PRIMARY IS POSTED AGAIN (kanban #4900 Q2, RULED 2026-12-14; #4898: the 12-15 Orange Pill Run primary d8c04f4b was dead - its census block
   * 166357 left the chain in a reorg - yet its confirmed marker counted as the day posted, and a day round has no emergency grid (ruling 12090), so 12-15
   * would have had no round). On a day round's clock, this node's primary of the day whose publication or census block the best chain no longer holds
   * (verdict dead, stage publication or census) does not count as posted while the day's committee time is still REPOST_MARGIN_MS ahead: the duty
   * order posts the day's primary again - its shape, the round at the day start, a new census. Not an emergency grid. -> the dead primaries' txids
   */
  const BLOCK_MS = 10 * 60000;   // a block's nominal spacing
  const REPOST_MARGIN_MS = guard.DUTY_BEACON_DEPTH * BLOCK_MS;
  const deadPrimaries = (slot, nowMs) => {
    if (!clock || backup) return new Set();
    if (nowMs > targetDay(slot).startMs - leadMs - REPOST_MARGIN_MS) return new Set();
    return new Set(keptOf(slot).filter((k) => !k.emergency && k.verdict && k.verdict.state === 'dead' && (k.verdict.stage === 'census' || k.verdict.stage === 'publication'))
      .flatMap((k) => [k.txid, ...(k.replaced || [])]).filter(Boolean));
  };
  // A MARKER'S POSTER IS THE CREATOR OF A SERIES IT PUBLISHES FOR ITS DAY (kanban #1204 FED-C1): with `seriesInfoOf`, only a series of
  // this app (any version) whose first round closes inside the marker's target day speaks for it - a copied id of a series already held
  // (yesterday's, another app's) made one cheap tx count as the day's posting at every seat (the #1168 fix took any held id)
  const allFamilyIds = async () => {
    const all = [...((await seatCatalog().catch(() => null)) || new Map()).values()].filter((g) => g.name === appName && (!devOf[game] || g.dev === devOf[game]));
    return new Set(all.sort((a, b) => (a.version || 0) - (b.version || 0)).map((g) => String(g.id)));
  };
  // -> { creator, gameId, beaconMs } of the series that speaks for it (gameId null: not known; beaconMs: its committee time, null: not known); creator null: none does, `unread` true when no line of one of its
  // series could be read (kanban #7678: that is not "a series of another day or app")
  const speakerOfMarker = async (m) => {
    const key = `${m.txid}:${m.slot}:${m.tag}`;
    if (speakerOfTx.has(key)) return speakerOfTx.get(key);
    if (typeof creatorOf !== 'function' && typeof seriesInfoOf !== 'function') return { creator: null, gameId: null, beaconMs: null, unread: (m.series || []).length > 0 };
    const day = targetDay(m.slot);
    let family = null, unread = false;
    for (const id of m.series || []) {
      let c = null, gameId = null, beaconMs = null;
      if (typeof seriesInfoOf === 'function') {
        let info = null; try { info = await seriesInfoOf(id); } catch { info = null; }
        if (!info || !info.creator) { unread = true; continue; }
        if (!(Number(info.firstCloseMs) >= day.startMs && Number(info.firstCloseMs) < day.endMs)) continue;
        if (info.gameId) { if (!family) family = await allFamilyIds(); if (family.size && !family.has(String(info.gameId))) continue; }
        c = info.creator; gameId = info.gameId ? String(info.gameId).toLowerCase() : null;
        beaconMs = Number(info.committeeTimeMs) || null;
      } else { try { c = await creatorOf(id); } catch { c = null; } if (!c) unread = true; }
      if (c) { const s = { creator: String(c).toLowerCase(), gameId, beaconMs, unread: false }; speakerOfTx.set(key, s); return s; }
    }
    return { creator: null, gameId: null, beaconMs: null, unread };
  };
  // WHEN THIS NODE FIRST SAW EACH MARKER'S TRANSACTION (kanban #1219): the mempool read's time, else its block's time
  const seenAt = new Map();
  const noteSeen = (txid, ms) => { if (!txid || seenAt.has(txid)) return; seenAt.set(txid, ms); };
  // A RAISED FEE KEEPS ITS PLACE (kanban #7976): a posting that spends an input of one that left or was given up is as old as that one when places are
  // given - only its writer can make it. Never read as `seen`: when it was seen itself decides whether it counts
  const kinAge = new Map();
  const ageOf = (txid) => kinAge.get(txid) ?? seenAt.get(txid);
  const spentBy = (raw) => parseTransaction(raw).inputs.map((i) => `${toHex(Uint8Array.from(i.previousTxid))}:${i.vout}`);
  const emergencyTagOf = () => emergencyTag;
  // the markers that counted at some read (kanban #6108): what may be held when it leaves the mempool
  const counted = new Set();
  const countedKey = (m) => `${m.txid}:${m.slot}:${m.tag}`;
  /** The markers with their standing (MARKER) and whether they count, by the duty order of each one's day (`orders`: { slot: { order } }). */
  const standingOf = async (markers, orders) => {
    const own = new Map();
    const out = [];
    for (const m of markers) {
      if (!own.has(m.slot)) own.set(m.slot, ownTxids(m.slot));
      const isOwn = own.get(m.slot).has(m.txid);
      const { creator, gameId, beaconMs, unread } = isOwn ? { creator: null, gameId: null, beaconMs: null, unread: false } : await speakerOfMarker(m);
      const order = orders && orders[m.slot] ? orders[m.slot].order : null;
      let standing = markerStanding({ own: isOwn, creator, order, trusted });
      // A DUTY POSTER COUNTS ONLY FROM ITS OWN HOUR (kanban #1219, audit 3 #1210 FIXES-12): any census node is in the duty order, so a node of
      // rank 9 posting its own grid of the day at 00:00Z, before the nodes whose hour it is, read as the day posted at every node. A primary
      // marker counts from the hour its creator's rank is due (dayDueFromMs), a backup's from the backup's due time for that rank, both as
      // this node first saw it (the mempool, else its block's time) with MARKER_EARLY_SLACK_MS for clocks; an emergency marker is not bound here
      if (standing === MARKER.DUTY && order && m.tag !== emergencyTagOf(m)) {
        const rank = order.findIndex((k) => toHex(k) === String(creator).toLowerCase());
        const backupMarker = String(m.tag).startsWith('B:');
        const dueMs = backupMarker ? (rank >= 1 ? dayStartMs(m.slot) + DUTY_BACKUP_AFTER_MS + (Math.min(rank, DUTY_BACKUP_RANK_CAP) - 1) * DUTY_FALLBACK_MS : Infinity)
          : guard.dayDueFromMs(m.slot, rank, rankCap, clock);
        const seen = seenAt.get(m.txid);
        if (seen !== undefined && seen < dueMs - MARKER_EARLY_SLACK_MS) standing = MARKER.FOREIGN;
      }
      if (markerCounts(standing)) { counted.add(countedKey(m)); }
      out.push({ ...m, creator, gameId, beaconMs, unread, standing, counts: markerCounts(standing) });
    }
    return out;
  };
  /** ONE GRID FOR THE DAY SLOT `slot` POSTS: the whole next day at the day's timeline - or, `emergency` given, a grid of the rest of it. */
  // `late` (kanban #4911): a testnet4 late day's plan (duty-guard.js lateDayPlan) - one day round from its start to the day's end, under the
  // day's LATE marker (<item>-late: it is not the day's primary - the day's own posting and its dead-primary repost are left as they are)
  // `unlisted` (kanban #6066): the versions this day's own census was found not to list, newest first
  // THE DAYS THIS DUTY COULD NOT POST FOR WANT OF A JUDGED CENSUS OR VERSION IN FORCE (kanban #6964): per target slot, since when and why. It stands until
  // the day has a grid, whoever posted it (duty-poster.js unjudgedSaid says which of them GET /duty names, the watcher's alert). Only for a day without
  // one: not a backup's posting, not an upgrade grid beside rounds that run
  const unjudged = new Map();
  const noteUnjudged = (slot, why) => {
    const nowMs = now(), was = unjudged.get(slot), day = targetDay(slot);
    unjudged.set(slot, { slot, targetMs: day.startMs, endMs: day.endMs, sinceMs: was ? was.sinceMs : nowMs, atMs: nowMs, why: String(why).slice(0, 300) });
    seen.unjudged = [...unjudged.values()];
  };
  const judged = (slot) => { if (unjudged.delete(slot)) seen.unjudged = [...unjudged.values()]; };
  // `dayGame` (kanban #7703): the version of the day's grids that are out already, for its primary or backup; null: none is, the newest
  const publish = async (slot, emergency = null, late = null, unlisted = [], dayGame = null) => {
    try { const k = await publishOnce(slot, emergency, late, unlisted, dayGame); judged(slot); return k; }
    catch (e) { if (e && e.unjudged && !backup && !(emergency && emergency.upgradeIds)) noteUnjudged(slot, e.message); throw e; }
  };
  const publishOnce = async (slot, emergency, late, unlisted, dayGame) => {
    const postFeds = await fedsNow();
    if (!postFeds.length) throw new Error('no federation to post the day in');
    const { startMs, endMs } = targetDay(slot);
    const ask = { ...(backup ? { depth: DUTY_BACKUP_CENSUS_DEPTH } : {}), ...(emergency && emergency.gameId ? { gameId: emergency.gameId, gameFailed: (emergency.failed.get(emergency.gameId) || {}).why || null } : dayGame ? { gameId: dayGame } : {}) };
    let base = await gridBase(game, slot, unlisted.length ? { ...ask, without: unlisted } : ask);
    // NO OLDER VERSION TO POST INSTEAD: the newest goes out although no page takes a stake on it - a day keeps its rounds (owner 2026-12-16)
    const older = unlisted.length > 0 && base.ok && !!base.id && !unlisted.includes(String(base.id).toLowerCase());
    if (unlisted.length && !older) base = await gridBase(game, slot, ask);
    if (!base.ok) throw Object.assign(new Error(`nothing published: ${base.why}`), base.unjudged ? { unjudged: true } : {});
    // A SPENT VERSION IS NOT PAID FOR AGAIN (kanban #7678, `failed` in watch); an upgrade day's grids are counted by upgradeTries
    const spent = emergency && emergency.failed ? emergency.failed.get(String(base.id || '').toLowerCase()) : null;
    if (spent && (spent.refused || spent.times >= guard.DUTY_VERSION_TRIES)) throw new Error(`no further emergency grid of the day: version ${base.version ?? '?'} (${String(base.id).slice(0, 16)}), the newest that can be posted, failed it already (${spent.refused ? 'refused' : `${spent.times} times`}): ${spent.why}`);
    // AN UPGRADE DAY'S GRID (kanban #5131) is of the newest version or it is not posted: the census drawing only an older one posts no second day of it
    const upgrade = !!(emergency && emergency.upgradeIds);
    if (upgrade && !emergency.upgradeIds.has(String(base.id || '').toLowerCase()))
      throw new Error(`no upgrade grid: the newest version this census draws is ${base.version ?? '?'} (${String(base.id || '-').slice(0, 16)}), not the newest listed`);
    // NO SECOND GRID OF A VERSION THAT RUNS (kanban #6654): the day's own version dead, and the one that would stand in for it is drawn already - the grid
    // would be one more of it, up to three a day. A named upgrade is of the newest version and is not asked this
    if (emergency && !upgrade && base.id) {
      const l = await seatRounds(), d = await drawOf([base.id], leftOf({ startMs, endMs }, l), l);
      if (runsBy(d)) throw Object.assign(new Error(`the version the census draws (${base.version ?? '?'}) runs: rounds of it drawn on ${d.drawn} of ${d.of} seats`), { runs: true });
    }
    // A TEMPLATE'S SHAPE (kanban #3970): its round, its entry, how many a day; else the legacy app's
    const tpl = base.template || null;
    if (late && !(tpl && tpl.kind === DUTY_KIND.DAY)) throw new Error(`no late day: ${appName}'s newest listed version names no day shape`);
    // A LATE DAY'S ROUND (kanban #4911): its period the rest of the day, its entry close round_end - (run_ticks x tick_ms + 2 x start_deadline)
    const shape = late ? guard.templateShapeOf({ kind: DUTY_KIND.DAY, runTicks: tpl.runTicks }, { dayMs: late.dayMs })
      : tpl ? { periodMs: tpl.periodMs, entryAfterStartMs: tpl.entryAfterStartMs } : guard.dayShape(game, base.periodMs);
    if (!late) lastShape = shape;
    // AN EMERGENCY GRID'S TIMES from the tip's median now (emergencyPlan), the day's own from its timeline
    const plan = emergency ? guard.emergencyPlan({ nowMs: now(), mtpMs: emergency.mtpMs, day: { startMs, endMs }, shape, committeeLeadMs: emergency.committeeLeadMs, seedWaitMs: emergency.seedWaitMs }) : null;
    if (plan && !plan.ok) throw new Error(`no emergency grid: ${plan.why}`);
    const times = plan || (late ? { committeeMs: late.committeeMs, firstStartMs: late.firstStartMs, slots: 1 } : null)
      || { committeeMs: startMs - leadMs, firstStartMs: startMs, slots: Math.floor((endMs - startMs) / shape.periodMs) };
    // "how many a day" (§25A.4): never more than the template names
    if (tpl && times.slots > tpl.perDay) times.slots = tpl.perDay;
    const marker = backup ? backupMarkerOutput(slot, item) : dutyMarkerOutput(slot, late ? lateItem : plan ? emergencyItem : item);
    // THE HOSTING ROOT (§25B.6, protocol 41, kanban #3982): a day's primary - never its backup or an emergency grid - carries the root of the nodes
    // without hosting standing on the last whole test day ("ARN" 'H'); the first confirmed of a day governs every census of 41 after it
    let hostingOut = null;
    if (!backup && !plan && !late && typeof hostingMarkerFor === 'function') {
      try {
        const hm = await hostingMarkerFor();
        if (hm && hm.ok) { hostingOut = hm.output; say({ dutyDay: 'hosting root', item, slot, day: hm.day, root: String(hm.root).slice(0, 16), without: hm.without }); }
        else if (hm) say({ dutyDay: 'no hosting root', item, slot, why: hm.why });
      } catch (e) { say({ dutyDay: 'no hosting root', item, slot, why: e.message }); }
    }
    const per = (extra) => postFeds.map((f) => ({ donationSetId: base.donationSetId, federationId: fromHex(f), ...extra }));
    // A TEMPLATE'S TABLES: each stake of the shape its own series in every federation (ruling 12016: "Each stake of a shape is its own series
    // or grid"); stake 0 is a free round of the network
    // A DAY ROUND IS ONE ROUND A DAY PER STAKE (kanban #3990 ruling 12090): free, it holds no federation's money - one table, the first federation's
    const dayRound = !!tpl && tpl.kind === DUTY_KIND.DAY;
    const tableFields = dayRound ? tpl.stakesSat.map((k) => ({ donationSetId: base.donationSetId, federationId: fromHex(postFeds[0]), stakeMsat: BigInt(k) * 1000n }))
      : tpl ? tpl.stakesSat.flatMap((k) => per({ stakeMsat: BigInt(k) * 1000n })) : game === 'rps' ? [...per({}), ...per({})] : per({});
    const kind = { ...creator, ...(upgrade ? { upgrade: true } : {}), ...(unlisted.length && !older ? { postUnlisted: true } : {}), fields: { ...base.fields, ...extraFields(game, base), censusHeight: base.censusHeight }, tableFields, stakeMsat: tpl ? undefined : stakeMsat, mustDraw: true,
      base, ...(game === 'updown' || (tpl && base.marketTerms) ? { stakeExpiryFor: (t) => { const n = marketExpiryBlocks(t, base.marketTerms); if (!n.ok) throw new Error(n.why); return n.blocks; } } : {}) };
    const gridAsk = (withHosting) => openGrid(kind, { feeRate, maxFeeRate, committeeTimeMs: BigInt(times.committeeMs), extraOutputs: [marker, ...(withHosting && hostingOut ? [hostingOut] : [])], waitBeacon: false,
      slots: times.slots, windowMs: BigInt(shape.periodMs), entryAfterStartMs: BigInt(shape.entryAfterStartMs), firstCloseMs: BigInt(times.firstStartMs + shape.entryAfterStartMs) });
    let got = await gridAsk(true);
    // THE ROOT NEVER MAKES THE DUTY TRANSACTION NON-STANDARD (ruling 12701 on kanban #4392 (2)): a posting the node's relay policy refuses for its
    // second OP_RETURN is posted again without the hosting root - the day's rounds are posted, and that day no root is in force (no filter)
    if (hostingOut && got && !got.ok && !got.dry && NON_STANDARD.test(String(got.why || got.reject || ''))) {
      say({ dutyDay: 'hosting root left out', item, slot, why: `the posting with the root was refused as non-standard (${String(got.why || got.reject).slice(0, 160)}): posted without it` });
      got = await gridAsk(false);
    }
    if (got.dry) { say({ dutyDay: 'grid dry', item, slot, emergency: !!plan, version: base.version, accepted: got.accepted, reject: got.reject, rounds: got.rounds, bytes: got.bytes, feeSat: got.feeSat,
      series: (got.series || []).length, firstStart: got.firstStart, lastClose: got.lastClose, committeeTime: got.committeeTime }); return null; }
    // ITS OWN CENSUS DOES NOT LIST THAT VERSION (kanban #6066, the state of 2026-12-21: 6 of 7 nodes at 42 named v14, no page took a stake, and v12 was
    // listed): nothing was sent; the day is built again with the next older version. Each version is asked once, so this ends
    if (!got.ok && got.unlisted && !upgrade && !unlisted.includes(got.unlisted)) {
      say({ dutyDay: 'NOT LISTED, OLDER VERSION ASKED', item, slot, version: base.version, why: got.why });
      return publish(slot, emergency, late, [...unlisted, got.unlisted], dayGame);
    }
    if (!got.ok) throw Object.assign(new Error(got.why || 'the grid was not published'), got.unjudged ? { unjudged: true } : {});
    const n = plan || late ? keptOf(slot).filter((k) => k.emergency).length + 1 : 0;
    // the dead primary this one posts again (kanban #4900 Q2): moved aside, kept as this node's own - after the new record is written (kanban #5105)
    const replacing = !plan && !late && existsSync(fileOf(slot));
    const k = { file: plan || late ? join(dir, `${item}-${slot}-e${n}.json`) : fileOf(slot), item, slot, target: new Date(startMs).toISOString(), txid: got.txid, series: got.series, lines: got.lines,
      posted: null, emergency: !!(plan || late), ...(late ? { late: true, endMs: late.endMs } : {}), ...(upgrade ? { upgrade: true } : {}), committeeMs: times.committeeMs, firstStartMs: times.firstStartMs, censusHeight: base.censusHeight, censusHash: base.censusHash,
      gameId: base.id, version: base.version, ...(base.versionWhy ? { versionWhy: base.versionWhy } : {}), publishedAtMs: now(), announcedTxid: got.txid, ...(got.announcedTo ? { announcedTo: got.announcedTo } : {}) };
    if (replacing) { keep({ ...k, file: fileOf(slot) + NEXT }); settleNext(slot); } else keep(k);
    seen.mine.push({ app: game, slot, txid: got.txid, emergency: !!(plan || late), atMs: now() });
    say({ dutyDay: plan ? (upgrade ? 'UPGRADE DAY PUBLISHED' : 'EMERGENCY PUBLISHED') : late ? 'LATE DAY PUBLISHED' : 'published', item, slot, target: k.target, txid: got.txid, series: got.series.map((x) => x.slice(0, 16)), rounds: got.rounds,
      version: base.version, gameId: String(base.id || '').slice(0, 16), censusHeight: base.censusHeight, committeeTime: new Date(times.committeeMs).toISOString(), firstStart: new Date(times.firstStartMs).toISOString() });
    return k;
  };
  // THE BLOCKS OF THE LAST 300: which transactions are in which block, and the day markers in them (with the series they publish) -
  // made once per chain view (indexOfView), not once per pass of each day duty
  const chainIndex = (view) => {
    const kept = indexOfView.get(view), n = view.blocks.length, last = view.blocks[n - 1];
    // the same view object grown or changed in place (a caller that appends to it) is indexed anew
    if (kept && kept.n === n && kept.last === last && kept.firstHeight === view.firstHeight) return kept.idx;
    const idx = chainIndexOf(view);
    indexOfView.set(view, { n, last, firstHeight: view.firstHeight, idx });
    return idx;
  };
  const chainIndexOf = (view) => {
    const tip = view.firstHeight + view.blocks.length - 1;
    const at = new Map(), markers = [];
    const from = Math.max(0, view.blocks.length - 300);
    for (let i = from; i < view.blocks.length; i++) for (const raw of view.blocks[i].transactions || []) {
      let txid = null;
      try { txid = toHex(Uint8Array.from(parseTransaction(raw).txid).reverse()); at.set(txid, view.firstHeight + i); } catch { /* not one */ }   // display order, as sendrawtransaction names it
      const ms = markersOf(raw);
      if (ms.length) { const series = postedSeriesOf(raw); for (const m of ms) markers.push({ ...m, height: view.firstHeight + i, txid, series });
        // the block's time, for a marker this node never saw in the mempool (kanban #1219)
        try { const h = view.blocks[i].header; noteSeen(txid, new DataView(h.buffer, h.byteOffset, h.byteLength).getUint32(68, true) * 1000); } catch { /* no header */ } }
    }
    return { tip, tipHeader: view.blocks.length ? view.blocks[view.blocks.length - 1].header : null, at, markers };
  };
  // AND THE MEMPOOL'S MARKERS - one transaction gone between the list and the read no longer hides the others (10-26 01:37Z). Each
  // transaction is read once while it stays in the mempool.
  const poolSeen = new Map();
  // A MARKER'S TRANSACTION THAT LEFT THIS MEMPOOL IS STILL A POSTING FOR A WHILE (kanban #6108): out of this mempool is not out of the network, and it
  // was forgotten at once, so the next rank posted the day again and both confirmed. It is held (txid -> its markers, its bytes, since when), offered
  // to the node again, and its markers are read as the mempool's. It is kept on the disk (heldFile below, kanban #7976). ONLY MARKERS THAT COUNT ARE HELD (standingOf, now or
  // at an earlier read): a stranger's takes no place. An own posting judged dead is neither held nor sent.
  const poolRaw = new Map();                     // the bytes of each marker transaction in poolSeen
  const poolGone = new Map();
  const GONE_HELD_MS = 2 * 3600000;              // out of the mempool in all, over its returns: a posting still on its way is in a block well inside this
  const GONE_BEFORE_POST_END_MS = 2 * 3600000;   // a primary's or backup's marker: no hold past 10:00Z of its own day (last regular posting 12:00Z)
  const GONE_NO_ANSWER_MS = 3600000;             // past the end of its hold while the node does not say whether it confirmed
  // TIME OUT OF THE MEMPOOL, PER TRANSACTION (kanban #6108): { ms (of earlier absences), leftAt (null: not absent), at (last seen or held) }
  const poolOut = new Map();
  const GONE_MAX = 200;                          // markers are anybody's to write: what is held stays bounded, the newest goes
  // ITS UNCONFIRMED PARENTS LEFT WITH IT (kanban #6108): a posting built on unconfirmed change is then refused for a missing input although nothing
  // was spent. Read while it is in the mempool, fewest ancestors first (so each comes after its own): { list: [{ txid, raw }], all }
  const poolAnc = new Map();
  const GONE_ANCESTORS_MAX = 25;
  const ancRaw = new Map();                      // one copy of each ancestor's bytes, however many postings build on it
  const GONE_OFFERED_MAX = 20;                   // postings offered to the node in one pass; the others are held on, their turn is the next pass
  let offerPass = 0, offered = 0;               // the pass, and what it has offered so far (a pass reads the mempool more than once)
  const ancestorsOf = async (txid) => {
    const got = Object.entries(await chainCall('getmempoolancestors', [txid, true])).sort((a, b) => a[1].ancestorcount - b[1].ancestorcount);
    const list = [];
    for (const [id] of got.slice(0, GONE_ANCESTORS_MAX)) {
      if (!ancRaw.has(id)) ancRaw.set(id, fromHex(await chainCall('getrawtransaction', [id])));
      list.push({ txid: id, raw: ancRaw.get(id) });
    }
    return { list, all: got.length <= GONE_ANCESTORS_MAX };
  };
  // what says a transaction can no longer confirm as it is: an input of it spent, or in conflict with another. A fee too low or no answer says nothing
  const GONE_SPENT = /missingorspent|missing inputs|conflict|rejecting replacement|too many potential replacements|replacement-adds-unconfirmed/i;
  // when its day ends a marker's hold (emergency and late: never, the time out alone does)
  const dayEndsHold = (m) => (m.tag === primaryTag || m.tag === backupTag ? dayStartMs(m.slot) + (clock ? clock.postByMs : DUTY_POST_BY_MS) - GONE_BEFORE_POST_END_MS : Infinity);
  const deadOwn = (txid, m) => deadTxids(m.slot).has(txid) || deadPrimaries(m.slot, now()).has(txid);
  // offered to the node again: 'taken' | 'spent' (refused with one of GONE_SPENT) | 'held' (any other refusal, or no answer)
  const offer = async (raw, parent) => {
    try { await chainCall('sendrawtransaction', [toHex(raw)]); return 'taken'; }
    catch (e) {
      if (!bitcoindRefused(e)) return 'held';
      if (parent && /already.(in|known)/i.test(e.message)) return 'taken';
      return GONE_SPENT.test(e.message) ? 'spent' : 'held';
    }
  };
  // PARENTS FIRST, THEN THE POSTING. A missing input says "spent" only where the transactions it spends from are there: -> shown spent
  const offerGone = async (g, idx) => {
    const failed = new Set();
    for (const a of g.anc ? g.anc.list : []) {
      if (idx.at.has(a.txid)) continue;
      const got = await offer(a.raw, true);
      if (got === 'taken') continue;
      if (got === 'spent' && !parseTransaction(a.raw).inputs.some((i) => failed.has(toHex(Uint8Array.from(i.previousTxid).reverse())))) return true;
      failed.add(a.txid);
    }
    return (await offer(g.raw, false)) === 'spent' && !!g.anc && g.anc.all && !failed.size;
  };
  // a block that came since this pass read the chain may hold what reads as spent: nothing is decided then (also with no answer)
  const tipMoved = async (idx) => {
    try { return String(await chainCall('getbestblockhash', [])) !== toHex(Uint8Array.from(sha256(sha256(idx.tipHeader))).reverse()); } catch { return true; }
  };
  // THE POSTINGS GIVEN UP (kanban #6108), taken up by the pass once it knows the day's order (letGo)
  const givenUp = [];
  // `over`: the markers of it whose hold ends; the others are held on
  const giveUp = (txid, g, over = g.markers) => {
    givenUp.push({ txid, raw: g.raw, markers: over, atMs: now() });
    g.markers = g.markers.filter((m) => !over.includes(m));
    if (!g.markers.length) poolGone.delete(txid);
  };
  // by how much the hold of a marker is past its end: 2 h out in all, or its day's end, whichever came first
  const pastEndOf = (out) => { const outMs = out.ms + now() - out.leftAt; return (m) => Math.max(outMs - GONE_HELD_MS, now() - dayEndsHold(m)); };
  // WHAT IS KNOWN OF A TRANSACTION STAYS WHILE IT IS NEEDED (kanban #7976): these lists are bounded, the oldest goes first - never one in the mempool,
  // held, given up and not judged yet, or (`idx`) with a marker in the chain view, whatever their size
  const trimKnown = (idx) => {
    const needed = new Set([...poolSeen.keys(), ...poolGone.keys(), ...givenUp.map((u) => u.txid), ...idx.markers.map((m) => m.txid)]);
    const trim = (list, most, txidOfKey) => { for (const k of list.keys()) { if (list.size <= most) break; if (!needed.has(txidOfKey(k))) list.delete(k); } };
    trim(seenAt, 20000, (k) => k);
    trim(kinAge, 5000, (k) => k);
    trim(counted, 5000, (k) => k.slice(0, 64));
    trim(speakerOfTx, 5000, (k) => k.slice(0, 64));
  };
  const settleGone = async (idx) => {
    // first what the node need not be asked about: in a block, or a dead posting of this node
    for (const [txid, g] of poolGone) {
      const out = poolOut.get(txid);
      if (idx.at.has(txid)) { poolGone.delete(txid); out.leftAt = null; continue; }   // the chain speaks: in a block is not out
      g.markers = g.markers.filter((m) => !deadOwn(txid, m));
      if (!g.markers.length) { poolGone.delete(txid); continue; }
      if (out.leftAt > now()) out.leftAt = now();   // the clock was set back: an absence is never counted below nothing
    }
    // FULL, THE SAME ROWS STAY AS IN THE KEPT FILE (kanban #7976, keepOrder) - cut only now, and never with the mempool unread: what is in a block or
    // dead takes no place. Rows in their hold and rows past its end are counted apart, of each the first GONE_MAX stay. The rest in their hold are
    // dropped. The rest past their end are given up like a row found spent, but not asked about and without their bytes: asked 200 a pass, thousands
    // of them held the next rank up for hours
    if (poolRead) {
      const inHold = (t) => poolGone.get(t).markers.some((m) => pastEndOf(poolOut.get(t))(m) < 0);
      const of = (t) => ({ marks: poolGone.get(t).markers, series: poolGone.get(t).markers[0].series, age: ageOf(t) });
      const beyond = (rows) => (rows.length > GONE_MAX ? keepOrder(rows, of).slice(GONE_MAX) : []);
      const keys = [...poolGone.keys()];
      const [held, past] = [keys.filter(inHold), keys.filter((t) => !inHold(t))];
      for (const t of beyond(held)) poolGone.delete(t);
      for (const t of beyond(past)) { givenUp.push({ txid: t, markers: poolGone.get(t).markers, atMs: now() }); poolGone.delete(t); }
    }
    let ended = 0;
    // the one offered longest ago first; those never offered in the order they left
    for (const [txid, g] of [...poolGone].sort((a, b) => poolOut.get(a[0]).asked - poolOut.get(b[0]).asked)) {
      const out = poolOut.get(txid);
      const pastEnd = pastEndOf(out);
      const over = g.markers.filter((m) => pastEnd(m) >= 0);
      if (over.length === g.markers.length && ++ended > GONE_MAX) continue;   // the others past their end are asked about in the next passes
      // THE NODE IS ASKED BEFORE THE TIME IS: an unspent output of it, though it is not in the mempool, is in a block that came after this pass's chain
      // view - it stands, whatever its hold says
      let answered = true;
      try {
        const vout = parseTransaction(g.raw).outputs.findIndex((o) => o.script[0] !== 0x6a);
        if (vout >= 0 && (await chainCall('gettxout', [txid, vout, false]) || await chainCall('gettxout', [txid, vout]))) { out.muteAt = null; continue; }   // first without the mempool, where its change may be spent already; then with it: it may be back since the mempool was read
      } catch { answered = false; }
      if (answered && over.length && await tipMoved(idx)) answered = false;   // its outputs may be spent in that block
      // with no answer it is held on, but an hour past the end of its hold at most - and never given up in the first pass without one: the block that
      // took it may have come since this pass read the chain, and the next pass reads it
      if (answered) out.muteAt = null; else out.muteAt ??= offerPass;
      const give = answered ? over : over.filter((m) => offerPass > out.muteAt && pastEnd(m) >= GONE_NO_ANSWER_MS);
      if (give.length) giveUp(txid, g, give);
      if (!answered || !poolGone.has(txid) || !poolRead || offered >= GONE_OFFERED_MAX) continue;
      offered++; out.asked = offerPass;
      try {
        if (await offerGone(g, idx) && !(await tipMoved(idx))) giveUp(txid, g);
      } catch { /* no answer: held on */ }
    }
  };
  let poolRead = false;                          // the mempool was read this pass (a pass that could not read it posts nothing)
  let poolIds = null;                            // the mempool's txids as last read (null: not read) - kanban #1126
  const isDutyMarker = (m) => [tag, primaryTag, backupTag, emergencyTag, lateTag].includes(m.tag);
  // THE HELD POSTING OF A DAY THAT WAS GIVEN UP LAST (kanban #6108): slot -> { atMs, txid }. The same one given up again (it was back meanwhile) keeps
  // its first moment, or each return would start the ranks' wait anew; the time it is back moves that moment on (`at`, the last pass), or after a long
  // return every rank's wait would be over at once
  const letGo = new Map();
  // ALL OF IT OUTLIVES A RESTART (kanban #7976, duty-held.js): read once here, before the first pass; written after a pass that changed it. A
  // posting held goes on with the time it has used. One that was in the mempool counts as out of it since the file was written (`unseen` until a
  // read of the mempool says whether it still is: still there, it was never out)
  const heldFile = join(dir, `held-${item}.json`);
  let poolReadAt = null;   // the mempool was last read
  const heldNow = () => {
    const marksOf = (txid, markers) => markers.map((m) => ({ slot: m.slot, tag: m.tag, speaker: speakerOfTx.get(countedKey({ ...m, txid })) || null }));
    const row = (txid, markers, raw, anc, out, where) => ({ txid, raw, anc, seen: seenAt.get(txid) ?? null, ...(kinAge.has(txid) ? { kin: kinAge.get(txid) } : {}), ms: out ? out.ms : 0, asked: out ? out.asked : 0, ...where,
      marks: marksOf(txid, markers), series: markers[0].series });
    const postings = [...poolGone].map(([txid, g]) => { const out = poolOut.get(txid); return row(txid, g.markers, g.raw, g.anc, out, out.unseen ? { live: out.leftAt } : { leftAt: out.leftAt }); });
    for (const [txid, ms] of poolSeen) {
      const markers = ms.filter((m) => isDutyMarker(m) && counted.has(countedKey(m)));
      if (markers.length) postings.push(row(txid, markers, poolRaw.get(txid), poolAnc.get(txid), poolOut.get(txid), { live: poolReadAt }));
    }
    const slot = daySlotOf(now());
    // given up and not judged yet: the day's order was not read, or it was given up in the pass's second read of the mempool
    const waiting = givenUp.filter((u) => u.raw).map((u) => ({ txid: u.txid, raw: u.raw, seen: seenAt.get(u.txid) ?? null, ...(kinAge.has(u.txid) ? { kin: kinAge.get(u.txid) } : {}), atMs: u.atMs, marks: marksOf(u.txid, u.markers), series: u.markers[0].series }));
    // the time out of the mempool a posting given up has used, as long as poolOut keeps it: back after a restart it is not held 2 h anew
    const used = [...poolOut].filter(([txid, o]) => o.leftAt !== null && !poolGone.has(txid) && !poolSeen.has(txid) && now() - o.at <= DUTY_DAY_MS)
      .map(([txid, o]) => [txid, { ms: o.ms, leftAt: o.leftAt, at: o.at }]);
    return heldText(item, postings, [...letGo].filter(([s]) => s >= slot - 1), GONE_MAX, waiting, used);
  };
  let heldWritten = null, heldSaid = false;
  const saveHeld = () => {
    try {
      const text = heldNow();
      if (text === heldWritten) return;
      writeHeld(heldFile, text); heldWritten = text; heldSaid = false;
    } catch (e) { if (!heldSaid) say({ dutyDay: 'held postings not written', item, why: e.message }); heldSaid = true; }
  };
  const loadHeld = () => {
    const kept = readHeld(heldFile, item, markersOf, now());
    if (kept.bad.length) say({ dutyDay: 'held postings not read', item, left: kept.bad.length, why: kept.bad.slice(0, 3).join('; ').slice(0, 300) });
    // the markers of a row of the file, as the mempool read them: from its bytes, with who spoke and that they counted
    const takeUp = (p) => {
      if (p.seen !== null) noteSeen(p.txid, p.seen);
      if (p.kin !== undefined) kinAge.set(p.txid, p.kin);
      const series = postedSeriesOf(p.raw);
      return p.marks.map(({ marker, speaker }) => {
        const m = { ...marker, height: null, txid: p.txid, series };
        if (speaker) speakerOfTx.set(countedKey(m), speaker);
        counted.add(countedKey(m));
        return m;
      });
    };
    for (const p of kept.givenUp) givenUp.push({ txid: p.txid, raw: p.raw, markers: takeUp(p), atMs: p.atMs });
    for (const p of kept.postings) {
      const markers = takeUp(p);
      for (const a of p.anc ? p.anc.list : []) ancRaw.set(a.txid, a.raw);
      poolGone.set(p.txid, { markers, raw: p.raw, anc: p.anc });
      poolOut.set(p.txid, { ms: p.ms, asked: p.asked, leftAt: p.leftAt, at: now(), ...(p.live ? { unseen: true } : {}) });
      offerPass = Math.max(offerPass, p.asked);
    }
    for (const [slot, g] of kept.letGo) letGo.set(slot, g);
    for (const [txid, o] of kept.used) if (!poolOut.has(txid) && now() - o.at <= DUTY_DAY_MS) poolOut.set(txid, { ...o, asked: 0 });
    heldWritten = heldNow();
  };
  try { loadHeld(); } catch (e) { say({ dutyDay: 'held postings not read', item, why: e.message }); }
  const mempoolMarkers = async (idx) => {
    const withGone = async () => {
      await settleGone(idx);
      trimKnown(idx);
      for (const [txid, out] of poolOut) { if (poolSeen.has(txid) || poolGone.has(txid)) out.at = now(); else if (now() - out.at > DUTY_DAY_MS) poolOut.delete(txid); }
      return [...poolSeen.values(), ...[...poolGone].filter(([txid]) => !poolSeen.has(txid)).map(([, g]) => g.markers)].flat();
    };
    let txids = [];
    try { txids = await chainCall('getrawmempool', []); } catch { poolRead = false; poolIds = null; return withGone(); }
    poolRead = true; poolReadAt = now();
    const live = new Set(txids);
    poolIds = live;
    for (const t of [...poolSeen.keys()]) {
      if (live.has(t)) continue;
      const ms = poolSeen.get(t).filter(isDutyMarker);
      await standingOf(ms, seen.orders);
      const markers = ms.filter((m) => counted.has(countedKey(m)));
      if (markers.length) {
        poolGone.delete(t); poolGone.set(t, { markers, raw: poolRaw.get(t), anc: poolAnc.get(t) });
        poolOut.set(t, { ms: poolOut.has(t) ? poolOut.get(t).ms : 0, asked: poolOut.has(t) ? poolOut.get(t).asked : 0, leftAt: now(), at: now() });
      }
      poolSeen.delete(t); poolRaw.delete(t); poolAnc.delete(t);
    }
    // AN AGE IS HANDED ON ONLY WITHIN ONE DAY'S POSTING (kanban #7976): the same input AND the same slot, tag and series set, or a copy of
    // yesterday's posting would make copies of today's older than the one they copy
    const kinKey = (input, m, series) => `${input}|${m.slot}|${m.tag}|${[...series].sort().join(',')}`;
    let outInputs = null;   // kinKey of a posting out of the mempool -> the longest known such posting's age, made when first needed
    const outSpent = () => {
      if (outInputs) return outInputs;
      outInputs = new Map();
      for (const [t, raw, mks] of [...[...poolGone].map(([t, g]) => [t, g.raw, g.markers]), ...givenUp.map((u) => [u.txid, u.raw, u.markers])]) {
        const age = ageOf(t); if (age === undefined) continue;
        try {
          for (const i of spentBy(raw)) for (const m of mks) { const k = kinKey(i, m, m.series); outInputs.set(k, Math.min(age, outInputs.get(k) ?? age)); }
        } catch { /* not read */ }
      }
      return outInputs;
    };
    for (const txid of txids) {
      if (poolSeen.has(txid)) continue;
      try { const raw = fromHex(await chainCall('getrawtransaction', [txid])); const ms = markersOf(raw); const series = ms.length ? postedSeriesOf(raw) : [];
        if (ms.some(isDutyMarker)) {
          noteSeen(txid, now());
          const kin = Math.min(...spentBy(raw).flatMap((i) => ms.map((m) => outSpent().get(kinKey(i, m, series)) ?? Infinity)));
          if (kin < (ageOf(txid) ?? Infinity)) kinAge.set(txid, kin);
        }
        if (ms.length) poolRaw.set(txid, raw);
        poolSeen.set(txid, ms.map((m) => ({ ...m, height: null, txid, series }))); poolGone.delete(txid);
        const out = poolOut.get(txid);
        if (out && out.leftAt !== null) { if (!out.unseen) out.ms += Math.max(0, now() - out.leftAt); out.leftAt = null; }   // back: that absence is added up
      } catch { /* gone meanwhile */ }
    }
    for (const [txid, out] of poolOut) if (!live.has(txid) || poolSeen.has(txid)) delete out.unseen;   // out of it, or read again
    // once per transaction; one that could not be read is asked again next pass, and without them it is never let go as spent
    // only of markers that count: a stranger's costs the node nothing more
    const unread = [...poolSeen].filter(([txid, ms]) => !poolAnc.has(txid) && ms.some(isDutyMarker));
    await standingOf(unread.flatMap(([, ms]) => ms.filter(isDutyMarker)), seen.orders);
    for (const [txid, ms] of unread) {
      if (!ms.some((m) => isDutyMarker(m) && counted.has(countedKey(m)))) continue;
      try { poolAnc.set(txid, await ancestorsOf(txid)); } catch { /* next pass */ }
    }
    const used = new Set([...poolAnc.values(), ...[...poolGone.values()].map((g) => g.anc)].flatMap((a) => (a ? a.list.map((x) => x.txid) : [])));
    for (const id of ancRaw.keys()) if (!used.has(id)) ancRaw.delete(id);
    return withGone();
  };
  // THE SERIES TO THE SEATS once the publication is in a block - not a dead one, not past its day's end, not more often than every
  // DUTY_REPOST_EVERY_MS (10-26: three dead days were re-posted to 52 seats every ~3.5 min)
  // WHY EVERY SEAT REFUSES A POSTING'S SERIES (kanban #3380, seriesRefused), else null
  const refusedOf = async (series) => { if (typeof seriesRefused !== 'function') return null; try { return await seriesRefused(series); } catch { return null; } };
  const postKept = async (idx) => {
    const nowMs = now();
    // A GRID NOT YET POSTED FIRST (kanban #3380): a re-post asks every seat that does not answer up to 30 times, and a confirmed new grid waited behind it
    const files = readdirSync(dir).filter((x) => x.startsWith(`${item}-`) && x.endsWith('.json'))
      .map((f) => { try { return { file: join(dir, f), ...JSON.parse(readFileSync(join(dir, f), 'utf8')) }; } catch { return null; } }).filter(Boolean)
      .sort((a, b) => (a.posted ? 1 : 0) - (b.posted ? 1 : 0));
    for (const kf of files) {
      let k = kf;
      if (!k.lines || !k.txid) continue;
      if (k.posted && k.posted.every((p) => p.took === p.of)) continue;
      if (!idx.at.has(k.txid)) continue;
      if (k.verdict && k.verdict.state === 'dead') continue;
      if (Date.parse(k.target) + DUTY_DAY_MS <= nowMs) continue;
      if (await refusedOf(k.series)) continue;   // kanban #3380: a line every seat refuses is not posted again
      if (k.postedAtMs && nowMs - k.postedAtMs < guard.DUTY_REPOST_EVERY_MS) continue;
      const posted = [];
      for (const line of k.lines) { try { posted.push(await postSeries(line)); } catch (e) { posted.push({ took: 0, of: 1, refused: [{ who: '-', why: e.message }] }); } }
      k.posted = posted.map((p) => ({ took: p.took, of: p.of }));
      k.firstPostedAtMs = k.firstPostedAtMs ?? k.postedAtMs ?? nowMs;   // the grace to draw runs from here: a line one seat does not take is posted again all day
      k.postedAtMs = nowMs;
      keep(k);
      say({ dutyDay: 'posted', item, slot: k.slot, emergency: !!k.emergency, seats: posted.map((p) => `${p.took}/${p.of}`), refused: posted.flatMap((p) => p.refused || []).slice(0, 3) });
    }
  };
  // THE SEATS' ROUNDS (GET /rounds?next=1&ahead=50h), read again every 10 min. `askedMs` / `readMs`: when it was asked and when the last seat had
  // answered (kanban #6654: what a kept answer says is true of the time it was asked)
  const readRounds = async () => Promise.all((await chain.seatUrls()).slice(0, drawSeats)
    .map(async (u) => {
      // BOUNDED (kanban #2018, #2052, the #1540/#1723 read of /games left open here): r.json() held a census seat's whole answer - 110 MB
      // measured, 3,000,001 rounds parsed, the poster's heap +228 MB on every look() - so it is read up to PEER_ROUNDS_BYTES and at most
      // PEER_ROUNDS_ROWS of its rows are walked
      try {
        const r = await fetchFn(`${u}/rounds?next=1&ahead=50h`, { signal: AbortSignal.timeout(60000) });
        if (!r.ok) { r.body?.cancel().catch(() => {}); return null; }
        const got = await jsonUpTo(r, PEER_ROUNDS_BYTES);
        return got && Array.isArray(got.rounds) && got.rounds.length > PEER_ROUNDS_ROWS ? { ...got, rounds: got.rounds.slice(0, PEER_ROUNDS_ROWS) } : got;
      } catch { return null; }
    }));
  // A SECOND LOOK (`fresh`) THAT FEW SEATS ANSWER - under DUTY_MIN_SEATS, or under half of those that answered before - is given back marked `thin` and does not
  // take the place of the answer kept
  const answeredIn = (l) => l.filter(Boolean).length, leastOf = (l) => Math.min(DUTY_MIN_SEATS, Math.max(1, l.length));
  let roundsKept = null;
  const seatRounds = async (fresh = false) => {
    const had = roundsKept && answeredIn(roundsKept) && now() - roundsKept.readMs <= SEAT_ROUNDS_KEPT_MS ? roundsKept : null;
    if (had && !fresh) return had;
    const askedMs = now(), l = await readRounds();
    Object.assign(l, { askedMs, readMs: now(), thin: !!had && (answeredIn(l) < leastOf(l) || answeredIn(l) * 2 < answeredIn(had)) });
    if (!l.thin) roundsKept = l;
    return l;
  };
  // HOW MANY SEATS ANSWERED THEIR ROUNDS: an emergency grid is posted only on the word of DUTY_MIN_SEATS of them (#702, seat 4's first pass)
  const seatsAnswered = async () => { const l = await seatRounds(); return { answered: answeredIn(l), asked: l.length }; };
  // A DAY'S OWN GRID NAMES ITS VERSION (2026-12-26, kanban #7678; before: ONLY THE NEWEST VERSION COUNTS, 2026-10-26): a day whose grid the seats draw is
  // covered, whatever newer version is listed, and an emergency grid of it is built at that grid's version (guard.dayGrid). On 12-25 a version listed
  // during the day made every seat's duty read the running grid as "drawn on 0 of 0 seats" and post a second grid of the newer one beside it. The
  // newest version is posted for a day nothing was posted for, by the next day's grid, and on an upgrade day the operator names (#5131)
  const versionsListed = async () => [...((await seatCatalog().catch(() => null)) || new Map()).values()].filter((g) => g.name === appName && (!devOf[game] || g.dev === devOf[game]));
  const familyIds = async () => {
    const all = await versionsListed();
    const top = Math.max(0, ...all.map((g) => g.version || 0));
    return new Set(all.filter((g) => (g.version || 0) === top).map((g) => g.id));
  };
  // WHAT IS LEFT OF THE DAY, AS OF WHEN THE SEATS WERE ASKED (kanban #6654). A seat lists the next round or two of a series, and its answer is kept 10 min:
  // measured against the clock of the pass, a grid of a round a minute read "drawn on 0 of 0 seats" a minute after every read (testnet4 2026-12-22: 161 changes in
  // 14 h), and seats posted emergency grids beside days that ran. A round counts if it was still to start, or open for entry, when the answer was asked
  const leftOf = (day, l) => ({ fromMs: day.startMs, toMs: day.endMs, openAtMs: l.askedMs });
  // the draw of the most drawn game of `ids` in the seats' answer `l`
  const drawOf = async (ids, window, l) => {
    let best = { drawn: 0, undrawn: 0, of: 0, why: '' };
    for (const id of ids) { const d = guard.drawCount(l, { gameId: id, ...window, nowMs: now() }); if (d.drawn > best.drawn || (!best.of && d.of)) best = d; }
    return best;
  };
  const runsBy = (d) => d.of > 0 && d.drawn * 2 > d.of;
  /**
   * A FEE RAISE ASKED AND NOT WRITTEN BACK (a crash between bumpfee and the file, kanban #1168): what the wallet says replaced the old txid is
   * the posting's now - ASKED -> DONE; nothing replaced it: the raise never went out - ASKED -> NONE. Run before anything reads the posting.
   */
  const settleBump = async (k) => {
    if (bumpOf(k) !== BUMP.ASKED) return;
    const from = (k.bump && k.bump.from) || k.txid;
    // a wallet that did not answer says nothing (kanban #1371): the raise stays ASKED and the posting is not judged on this pass; a definite no
    // ("not a wallet transaction") says nothing replaced it
    let by = null;
    try { const t = await walletRpc('gettransaction', [from]); by = t && t.replaced_by_txid ? String(t.replaced_by_txid) : null; }
    catch (e) { if (!bitcoindRefused(e)) throw new Error(`the wallet did not say what replaced ${from.slice(0, 16)}: its fee raise stays asked (${e.message})`); by = null; }
    if (by) { bumpStep(k, BUMP.DONE, { replaced: [...(k.replaced || []), from], txid: by, atMs: now() }); say({ dutyDay: 'fee raise found', item, slot: k.slot, from: from.slice(0, 16), to: by.slice(0, 16) }); }
    else bumpStep(k, BUMP.NONE, { atMs: now() });
    keep(k);
  };
  /**
   * A FEE RAISE MADE OUTSIDE THIS DUTY (kanban #4419, 12-04 04:36Z: bitcoin-cli bumpfee on the duty wallet replaced seat 5's publications of the
   * 12-05 day; the posting kept the old txid, which is never in a block - its lines were never posted, its verdict read "conflicted: dead", and no
   * seat took the day). A publication in no block that the wallet says was replaced (replaced_by_txid, followed to the last one) is that
   * replacement's now - only when the replacement carries every series of the posting. Its verdict is judged again.
   */
  const followReplacement = async (k, idx) => {
    if (!k.txid || idx.at.has(k.txid) || bumpOf(k) === BUMP.ASKED || !Array.isArray(k.series) || !k.series.length) return;
    const was = [];
    let to = k.txid;
    for (let i = 0; i < 8; i++) {
      let t; try { t = await walletRpc('gettransaction', [to]); } catch { return; }
      const by = t && t.replaced_by_txid ? String(t.replaced_by_txid).toLowerCase() : null;
      if (!by || !/^[0-9a-f]{64}$/.test(by) || by === k.txid || was.includes(by)) break;
      was.push(to); to = by;
    }
    if (!was.length) return;
    const raw = await hexOf(to);
    let carried = [];
    try { carried = raw ? postedSeriesOf(fromHex(raw.hex)) : []; } catch { carried = []; }
    if (!k.series.every((s) => carried.includes(String(s).toLowerCase()))) {
      say({ dutyDay: 'replacement not taken', item, slot: k.slot, txid: k.txid.slice(0, 16), to: to.slice(0, 16), why: raw ? 'it does not carry every series of the posting' : 'its bytes are neither in the wallet nor in the mempool' });
      return;
    }
    k.replaced = [...(k.replaced || []), ...was];
    k.txid = to;
    k.bumped = true; k.bump = { state: BUMP.DONE, atMs: now() };
    delete k.verdict;
    keep(k);
    say({ dutyDay: 'replacement taken', item, slot: k.slot, from: was[0].slice(0, 16), to: to.slice(0, 16), why: 'the wallet replaced the publication (a fee raise made outside the duty)' });
  };
  /** One kept posting judged (postingVerdict), its fee raised once if it is still unconfirmed close to its committee time. */
  const judge = async (k, view, idx, mtpMs) => {
    const day = targetDay(k.slot), nowMs = now();
    await settleBump(k);
    const committeeMs = Number(k.committeeMs ?? (day.startMs - DUTY_COMMITTEE_LEAD_MS));
    // A REORG THAT LEFT THE CENSUS BLOCK (10-26, our nodes on their own branch from 157625): dead, and the day is posted again
    let censusOnChain = true;
    if (k.censusHash && Number.isInteger(k.censusHeight)) { try { censusOnChain = String(await chainCall('getblockhash', [k.censusHeight])) === k.censusHash; } catch { censusOnChain = true; } }
    let seatsAgree = null;
    if (k.censusHash && seatsAgreeOn) { try { seatsAgree = await seatsAgreeOn(k.censusHash); } catch { seatsAgree = null; } }
    // A REORG THAT DROPPED THE PUBLICATION BACK TO THE MEMPOOL (10-26, 157661): not in a block any more - watched as unconfirmed again
    // kanban #5131: OR THE ORIGINAL A FEE RAISE REPLACED, mined in its place (12-16 166720: a4a7bf83 / 6949e1c1 / 3f12e311 mined, their raises not) -
    // the posting is judged by that block, not as never mined
    const minedTxid = [k.txid, ...(k.replaced || [])].find((t) => idx.at.has(t)) || null;
    const pubHeight = minedTxid ? idx.at.get(minedTxid) : null;
    const cut = { firstHeight: Math.max(view.firstHeight, idx.tip - 299), blocks: view.blocks.slice(-300) };
    const beaconAt = beaconBlockIn({ committeeTimeMs: BigInt(committeeMs) }, cut);
    const deep = beaconAt !== null && pubHeight !== null && pubHeight < beaconAt && idx.tip - beaconAt + 1 >= guard.DUTY_BEACON_DEPTH;
    // kept with the posting: a duty started again does not wait for the seats' next answer anew (kanban #7678)
    if (!deep) delete k.deepSinceMs; else if (!Number.isFinite(k.deepSinceMs)) { k.deepSinceMs = nowMs; keep(k); }
    const seatsSay = !deep ? null : await seatRounds();
    const draw = !deep ? null : k.gameId ? guard.drawCount(seatsSay, { gameId: k.gameId, fromMs: Number(k.firstStartMs ?? day.startMs), toMs: day.endMs, nowMs: now() })
      : await drawOf(await allFamilyIds(), { fromMs: day.startMs, toMs: day.endMs }, seatsSay);
    // CONFLICTED (a fee raise elsewhere replaced the coin under it, 10-26 d2a9c0c7 / 094e6875): the wallet's confirmations < 0
    let conflicted = false;
    if (pubHeight === null) { try { conflicted = Number((await walletRpc('gettransaction', [k.txid])).confirmations) < 0; } catch { conflicted = false; } }
    let v = guard.postingVerdict({ conflicted, censusOnChain, seatsAgree, pubHeight, beaconAt, tip: idx.tip, draw, postedAtMs: k.firstPostedAtMs ?? k.postedAtMs ?? null, nowMs });
    // NOT DEAD ON AN ANSWER FROM BEFORE ITS DRAW (kanban #6654): the seats list a grid's rounds before its beacon is deep, undrawn, and that answer is kept 10 min
    if (v.state === 'dead' && v.stage === 'draw' && seatsSay.askedMs < k.deepSinceMs + DRAW_SEEN_MS)
      v = { state: 'pending', stage: 'seats', why: `its beacon is deep since ${new Date(k.deepSinceMs).toISOString()}: the seats are asked again (${v.why})` };
    // STILL UNCONFIRMED DUTY_BUMP_WITHIN_MS (3 h) BEFORE ITS COMMITTEE TIME: its fee raised to maxFeeRate, once (it is replaceable)
    let changed = !k.verdict || k.verdict.state !== v.state || k.verdict.stage !== v.stage;
    if (v.stage === 'unconfirmed' && bumpOf(k) === BUMP.NONE && mtpMs >= committeeMs - guard.DUTY_BUMP_WITHIN_MS && !dry) {
      // WRITTEN BEFORE THE RAISE, AND THE NEW TXID AT ONCE AFTER IT (kanban #1168): nothing between bumpfee and the file but the move
      bumpStep(k, BUMP.ASKED, { atMs: nowMs }); keep(k);
      try { const b = await walletRpc('bumpfee', [k.txid, { fee_rate: maxFeeRate }]); say({ dutyDay: 'fee raised', item, slot: k.slot, from: k.txid.slice(0, 16), to: String(b.txid).slice(0, 16), feeRate: maxFeeRate });
        bumpStep(k, BUMP.DONE, { replaced: [...(k.replaced || []), k.txid], txid: String(b.txid), atMs: nowMs }); }
      catch (e) {
        // ONLY A DEFINITE NO ENDS THE RAISE (kanban #1371): a lost answer may hide a raise bitcoind made - it stays ASKED, and settleBump reads the
        // wallet's replaced_by_txid on the next pass
        if (bitcoindRefused(e)) { say({ dutyDay: 'fee not raised', item, slot: k.slot, txid: k.txid.slice(0, 16), why: e.message }); bumpStep(k, BUMP.DONE, { atMs: nowMs }); }
        else say({ dutyDay: 'fee raise unanswered', item, slot: k.slot, txid: k.txid.slice(0, 16), why: e.message, kept: 'asked: the wallet is read on the next pass' });
      }
      keep(k); changed = true;
    }
    // THE SEATS NAME THE NEW TXID (kanban #1126, 11-04: three fee raises left every seat's /expected and /pending on a dead tx)
    if (await reannounce(k, v, nowMs)) changed = true;
    // AND A PUBLICATION NOT IN A BLOCK IS KEPT ALIVE (kanban #1126): in our mempool again, and on the public chain
    if (pubHeight === null) await keepAlive(k, v, nowMs);
    k.verdict = v;
    if (changed) keep(k);
    return v;
  };
  const dayOver = (k, nowMs) => Date.parse(k.target) + DUTY_DAY_MS <= nowMs;
  // A WALLET TRANSACTION'S BYTES (gettransaction hex), else the node's (getrawtransaction - only while it is in the mempool)
  const hexOf = async (txid) => {
    try { const t = await walletRpc('gettransaction', [txid]); if (t && t.hex) return { hex: String(t.hex), confirmations: Number(t.confirmations) }; } catch { /* not the wallet's */ }
    try { return { hex: String(await chainCall('getrawtransaction', [txid])), confirmations: 0 }; } catch { return null; }
  };
  /**
   * RE-ANNOUNCED AFTER A FEE RAISE (kanban #1126): the posting's lines with its new publication to the seats the first announcement went to
   * (and the seats known now); each seat keeps one publication per series and takes the new one in place of the old. Asked again every
   * DUTY_RESEND_EVERY_MS while a seat did not take it, at most DUTY_REANNOUNCE_TRIES times, never past the day's end. -> changed
   */
  const reannounce = async (k, v, nowMs) => {
    if (!announce || dry || !k.bumped || !k.lines || !k.lines.length || k.announcedTxid === k.txid) return false;
    if (v.state === 'dead' || dayOver(k, nowMs)) return false;
    const a = k.announce && k.announce.txid === k.txid ? k.announce : { txid: k.txid, tries: 0, atMs: 0 };
    if (a.tries >= DUTY_REANNOUNCE_TRIES || nowMs - a.atMs < DUTY_RESEND_EVERY_MS) return false;
    const raw = await hexOf(k.txid);
    if (!raw) { say({ dutyDay: 'not re-announced', item, slot: k.slot, txid: k.txid.slice(0, 16), why: 'its bytes are neither in the wallet nor in the mempool' }); k.announce = { ...a, tries: a.tries + 1, atMs: nowMs, why: 'no bytes' }; return true; }
    let r; try { r = await announce({ lines: k.lines, tx: raw.hex, targets: k.announcedTo || [] }); } catch (e) { r = { took: 0, of: 0, why: e.message }; }
    k.announce = { txid: k.txid, tries: a.tries + 1, atMs: nowMs, took: r.took, of: r.of };
    if (r.of > 0 && r.took === r.of) k.announcedTxid = k.txid;
    say({ dutyDay: 're-announced', item, slot: k.slot, txid: k.txid.slice(0, 16), replaced: (k.replaced || []).map((x) => x.slice(0, 16)), seats: `${r.took}/${r.of}`, try: k.announce.tries, ...(r.why ? { why: r.why } : {}) });
    return true;
  };
  /**
   * KEPT ALIVE (kanban #1126): a publication in no block of our chain is sent again, parents first - to our bitcoind when it is in no
   * mempool there (sendrawtransaction), and to the public chain (publicSend, Esplora) - at most once every DUTY_RESEND_EVERY_MS per tx.
   * The public send runs behind the pass (short timeouts, never awaited by it). Each attempt and its answer is said.
   */
  const lastSent = new Map();
  const inFlight = new Set();
  const keepAlive = async (k, v, nowMs) => {
    if (dry || !k.txid || v.state === 'dead' || dayOver(k, nowMs)) return;
    if (nowMs - (lastSent.get(k.txid) || 0) < DUTY_RESEND_EVERY_MS) return;
    const dropped = poolIds !== null && !poolIds.has(k.txid);
    if (!dropped && !publicSend) return;
    lastSent.set(k.txid, nowMs);
    for (const [t] of lastSent) if (nowMs - lastSent.get(t) > DUTY_DAY_MS) lastSent.delete(t);
    // the publication and its unconfirmed parents the wallet holds, parents first (at most DUTY_RESEND_DEPTH generations)
    const order = [], seenIds = new Set();
    const walk = async (txid, depth) => {
      if (seenIds.has(txid)) return; seenIds.add(txid);
      const raw = await hexOf(txid);
      if (!raw || (txid !== k.txid && raw.confirmations !== 0)) return;
      if (depth < DUTY_RESEND_DEPTH) {
        let tx = null; try { tx = parseTransaction(fromHex(raw.hex)); } catch { tx = null; }
        for (const i of (tx && tx.inputs) || []) await walk(toHex(Uint8Array.from(i.previousTxid).reverse()), depth + 1);
      }
      order.push({ txid, hex: raw.hex });
    };
    await walk(k.txid, 0);
    if (!order.length || order[order.length - 1].txid !== k.txid) { say({ dutyDay: 'not rebroadcast', item, slot: k.slot, txid: k.txid.slice(0, 16), why: 'its bytes are neither in the wallet nor in the mempool' }); return; }
    if (dropped) {
      const answers = [];
      for (const t of order) { try { answers.push({ txid: t.txid.slice(0, 16), ok: true, answer: String(await chainCall('sendrawtransaction', [t.hex])).slice(0, 16) }); } catch (e) { answers.push({ txid: t.txid.slice(0, 16), ok: false, answer: String(e.message).slice(0, 120) }); } }
      say({ dutyDay: 'rebroadcast', item, slot: k.slot, txid: k.txid.slice(0, 16), why: 'in no block and not in the mempool', to: 'our bitcoind', answers });
    }
    if (publicSend && !inFlight.has(k.txid)) {
      inFlight.add(k.txid);
      const p = (async () => {
        const answers = [];
        for (const t of order) {
          let r; try { r = await publicSend(t.hex); } catch (e) { r = { ok: false, status: 0, text: e.message }; }
          answers.push({ txid: t.txid.slice(0, 16), ok: !!r.ok, status: r.status ?? null, base: r.base || null, answer: String(r.text ?? '').trim().slice(0, 120) });
        }
        say({ dutyDay: 'sent to the public chain', item, slot: k.slot, txid: k.txid.slice(0, 16), dropped, answers });
      })().catch(() => {}).finally(() => { inFlight.delete(k.txid); sending.delete(p); });
      sending.add(p);
    }
  };
  const sending = new Set();
  /**
   * A TESTNET4 LATE DAY, POSTED ONCE (kanban #4911, owner decision 2026-12-14 ~10:55Z: "Mach es dass es heute läuft"): `o.lateDay` (duty-poster.js,
   * from ARENA_DUTY_LATE_DAY, testnet4 only; duty-guard.js lateDaySetting) names a UTC day; on that day this duty posts one day round for what
   * is left of it - start on a whole hour (lateDayPlan), end at the day's midnight - under the day's LATE marker (<item>-late), kept as
   * <item>-<slot>-e<n>.json (late: true, not the day's primary) so the posting is judged, posted to the seats, kept alive and fee-raised as every
   * other. Spec comment 14849: at most one a game a day (a kept late posting of the day, or another node's late marker of it, and nothing is
   * posted; every seat refuses a second, round.js lateDayHeld) and only when the day has no playable day round (`o.dayPlayable(dayStartMs)`:
   * { playable: false } - unknown waits).
   */
  // one day or a list of days (kanban #4912: today's replacement and tomorrow's)
  const lateDays = backup ? [] : [].concat(o.lateDay || []).filter((d) => d && d.ok);
  const lateDay = lateDays.length ? lateDays : null;
  let lateSaid = '';
  const sayLate = (line) => { const k = JSON.stringify(line); if (k !== lateSaid) { say(line); lateSaid = k; } };
  const lateStep = async (view, idx, marks, ready) => {
    if (!lateDay) return;
    const nowMs = now();
    const named = lateDays.find((d) => daySlotOf(nowMs) === daySlotOf(d.dayStartMs));
    if (!named) return;
    const slot = daySlotOf(named.dayStartMs) - 1;   // the day's markers name the duty day before it
    const day = new Date(named.dayStartMs).toISOString().slice(0, 10);
    // WHETHER THE DAY HAS A PLAYABLE ROUND, AND WHICH OF ITS SERIES ARE NOT (kanban #4912): a late posting all of whose series are held above
    // the game's client (04a7a92e: 41, Orange Pill Run v3 speaks up to 40) is no late day of the game - a replacement may be posted
    let p = null;
    if (typeof o.dayPlayable === 'function') { try { p = await o.dayPlayable(named.dayStartMs); } catch (e) { p = { why: e.message }; } }
    // THE OPERATOR NAMES THE DAY'S ROUND DEAD (kanban #5856, ARENA_DUTY_LATE_DAY_DEAD, duty-guard.js lateDayDeadSetting): not playable, whatever was read
    if ([].concat(o.lateDayDead || []).includes(named.dayStartMs)) p = { playable: false, why: 'the operator names its day round dead (unseated at its start)', unplayable: p && Array.isArray(p.unplayable) ? p.unplayable : [] };
    const dead = new Set(p && Array.isArray(p.unplayable) ? p.unplayable.map((x) => String(x).toLowerCase()) : []);
    const counts = (series) => !(Array.isArray(series) && series.length && series.every((x) => dead.has(String(x).toLowerCase())));
    if (keptOf(slot).some((k) => k.late && counts(k.series))) return;
    const own = ownTxids(slot);
    const other = marks.find((m) => m.counts && m.slot === slot && m.tag === lateTag && !own.has(m.txid) && counts(m.series));
    if (other) { sayLate({ dutyDay: 'late day not posted', item, day, why: `another node's late day of it is posted (${String(other.txid).slice(0, 16)}): one a game a day` }); return; }
    if (typeof o.dayPlayable === 'function' && (!p || p.playable !== false)) {
      sayLate({ dutyDay: 'late day not posted', item, day, why: p && p.playable ? `the day has a playable day round (${p.why || 'held'})` : `whether the day has a playable round is not known yet${p && p.why ? `: ${p.why}` : ''}` }); return;
    }
    if (!ready.ok) { sayLate({ dutyDay: 'late day waits', item, day, why: ready.why }); return; }
    const headers = view.blocks.map((b) => b.header);
    const mtpMs = (medianTimePast(headers, view.firstHeight, idx.tip) || 0) * 1000;
    const plan = guard.lateDayPlan({ nowMs, mtpMs, dayStartMs: named.dayStartMs, hour: named.hour });
    if (!plan.ok) { fail(`late day ${day}: ${plan.why}`); sayLate({ dutyDay: 'LATE DAY NOT POSTED', item, day, why: plan.why }); return; }
    const pay = await canPay();
    if (!pay.ok) { seen.wouldPost.push({ app: game, slot, why: `late day; ${pay.why}` }); sayLate({ dutyDay: 'LATE DAY, CANNOT PAY', item, day, why: pay.why }); return; }
    say({ dutyDay: 'LATE DAY DUE', item, day, committee: new Date(plan.committeeMs).toISOString(), start: new Date(plan.firstStartMs).toISOString(), end: new Date(plan.endMs).toISOString() });
    try { await publish(slot, null, plan); }
    catch (e) { fail(`late day ${day}: ${e.message}`); say({ dutyDay: 'LATE DAY NOT POSTED', item, day, why: e.message }); }
  };
  /**
   * A TESTNET4 UPGRADE DAY (kanban #5131, owner 2026-12-15 ~21:10Z: "Es soll ab morgen spielbar sein, fixe das jetzt"): `o.upgradeDay` (duty-poster.js,
   * from ARENA_DUTY_UPGRADE_DAY, testnet4 only; duty-guard.js upgradeDaySetting) names UTC days; for such a day whose live postings are all of an
   * older version than the newest the seats list (guard.upgradeDayDue), this primary duty posts ONE emergency grid at the newest version the census
   * draws - the emergency grid's own times (emergencyPlan) and marker, so every seat keeps the day's primary beside it (dup-ask.js
   * dayPostingsKept) - kept as <item>-<slot>-e<n>.json with upgrade: true. Not again while that one lives; once more only if it died.
   */
  const upgradeDays = backup || !emergencyGrids ? [] : [].concat(o.upgradeDay || []).filter((d) => d && d.ok);
  const upgradeNamed = (startMs) => upgradeDays.some((d) => d.dayStartMs === startMs);
  const upgradeSaid = new Map();
  const sayUpgrade = (slot, line) => { const k = JSON.stringify(line); if (upgradeSaid.get(slot) !== k) { say(line); upgradeSaid.set(slot, k); } };
  // THE DAY'S STATE AND ITS EMERGENCY GRID (kanban #689 c, e): today's day and tomorrow's, every look - a status line when it changes (and
  // every 30 min), the status file tools/duty-status.mjs reads, and an emergency grid of what is left of a day that is dead or not drawable
  // in time. Machines stagger: this one waits its capped duty rank x 20 min after the grid fell due.
  const saidStatus = new Map(), dueSince = new Map(), readAgain = new Map(), runsTill = new Map(), failedOnce = new Set(), readingSince = new Map(), notPosted = new Map();
  const turnOf = (rank, t) => { const n = Math.min(TURNS_MOST, Math.max(1, ((seen.orders[seen.slot] || {}).order || []).length)); return Math.floor(t / TURN_MS) % n === rank % n && t % TURN_MS < TURN_MS - 60000; };
  // `markersNow`: the markers of the chain and the mempool, read again
  const watch = async (view, idx, markers, rank, ready, markersNow) => {
    const nowMs = now();
    const headers = view.blocks.map((b) => b.header);
    const mtpMs = (medianTimePast(headers, view.firstHeight, idx.tip) || 0) * 1000;
    // AN EMERGENCY GRID LEFT IN THE MEMPOOL IS NO GRID OF THE DAY (kanban #7703: its poster gone, it held every other node back all day): once the chain's
    // median is past its committee time, its beacon came without it. And none is waited for longer than DUTY_CONFIRMED_BY_MS after it was first seen
    const stuck = (m) => m.height === null && ((m.beaconMs !== null && mtpMs > m.beaconMs) || nowMs >= (seenAt.get(m.txid) ?? nowMs) + guard.DUTY_CONFIRMED_BY_MS);
    const status = {};
    for (const slot of [daySlotOf(nowMs) - 1, daySlotOf(nowMs)]) {
      const day = targetDay(slot);
      const ks = keptOf(slot);
      const verdicts = [], unjudged = new Set(ks.filter((k) => !k.verdict));
      for (const k of ks) { try { verdicts.push(k.verdict = await judge(k, view, idx, mtpMs)); } catch (e) { verdicts.push(k.verdict = { state: 'pending', stage: 'unread', why: e.message }); } }
      // the late listing check's mark (kanban #4421): a posting drawable by the chain carries its first start
      for (const k of ks) if (k.verdict && k.verdict.chainDrawable) k.verdict.firstStartMs = Number(k.firstStartMs ?? day.startMs);
      // A POSTING EVERY SEAT REFUSES IS DEAD (kanban #3380: on 2026-11-23 three Next Block emergency grids naming config 00..00 filled the cap of
      // three, and the grid that would have been taken was never posted): its series name a config their core does not run
      for (let i = 0; i < ks.length; i++) {
        const why = ks[i].verdict && ks[i].verdict.state !== 'dead' ? await refusedOf(ks[i].series) : null;
        // WRITTEN DEAD (kanban #3380): postKept reads the file, and a refused posting's line posted again every pass held the engine for minutes
        if (why) { verdicts[i] = ks[i].verdict = { state: 'dead', stage: 'refused', why }; keep(ks[i]); }
      }
      // THE VERSIONS THAT FAILED THE DAY (kanban #7678): game id -> { refused, times, why }, of this node's own grids. After a version failed once the next
      // grid is of the newest one; a version is spent - not paid for again that day - when the seats refuse its grid, or did not draw or list two emergency
      // grids of it (the first may have failed for a passing reason). Before, a dead grid was simply replaced, by the same version at every pass (30 paid
      // grids in 30 min). Kept with the posting, so a restart knows it. Another node's refused grid says something of its series, not of the version
      const failed = new Map(), noteFailed = (gameId, { refused, why }) => { const id = String(gameId).toLowerCase(), was = failed.get(id);
        failed.set(id, { refused: refused || !!(was && was.refused), times: (was ? was.times : 0) + 1, why }); };
      const rounds = await seatRounds(), minSeats = Math.min(DUTY_MIN_SEATS, Math.max(1, rounds.length));
      for (let i = 0; i < ks.length; i++) {
        const k = ks[i], v = k.verdict, fromMs = Number(k.firstStartMs ?? day.startMs);
        let why = v.state === 'dead' && (v.stage === 'refused' || (k.emergency && v.stage === 'draw')) ? v.why : null;
        // an emergency grid no seat lists once it has started: it was "on its way" for the rest of the day (the day's own is asked in emergencyDue)
        if (!why && k.emergency && k.gameId && v.chainDrawable && nowMs >= Math.max(fromMs, Number(k.firstPostedAtMs ?? k.postedAtMs ?? 0) + guard.DUTY_DRAW_GRACE_MS)) {
          const l = guard.seatsListing(rounds, { gameIds: [k.gameId], fromMs, toMs: day.endMs, minSeats });
          if (l.state === guard.LISTING.UNLISTED) { why = `past its first start ${new Date(fromMs).toISOString()}: ${l.why}`; verdicts[i] = { state: 'dead', stage: 'draw', why }; }
        }
        const refused = v.stage === 'refused';
        if (why && (!k.failed || (refused && !k.failed.refused))) { k.failed = { refused, why }; keep(k); }   // before the verdict is set: its line is still posted again to seats that do not hold it
        k.verdict = verdicts[i];
        // when it died: now, or - first judged after its committee time, by a duty that was not running - then
        if (k.emergency && k.verdict.state === 'dead' && !k.diedAtMs) { k.diedAtMs = unjudged.has(k) ? Math.min(nowMs, Number(k.committeeMs) || nowMs) : nowMs; keep(k); }
        if (k.failed && k.gameId) noteFailed(k.gameId, k.failed);
      }
      const stop = guard.paidStop(ks.filter((k) => k.emergency && !k.late), nowMs);
      // AND ANOTHER MACHINE'S POSTING OF IT (its marker, no kept file here): pending until the seats draw it
      // only a marker that counts (kanban #1168: a bare marker anyone wrote held the day and its emergency grid back)
      const foreign = [], gone = deadTxids(slot);
      for (const m of markers) {
        if (!(m.counts && m.slot === slot && (m.tag === tag || (m.tag === emergencyTag && !stuck(m))) && !ks.some((k) => k.txid === m.txid) && !gone.has(m.txid)
          // kanban #5131: the original a fee raise replaced is ours too (12-16: originals mined in 166720 after their beacons counted as another node's live v19/v31)
          && !ks.some((k) => (k.replaced || []).includes(m.txid)))) continue;
        // ANOTHER NODE'S POSTING EVERY SEAT REFUSES (kanban #3380) is not the day's: not pending, not under the cap
        const refused = await refusedOf(m.series);
        if (refused) {
          // one by this node's own key is its own (its folder was lost)
          if (m.gameId && [...local].some((x) => String(x).toLowerCase() === m.creator)) noteFailed(m.gameId, { refused: true, why: refused });
          continue;
        }
        foreign.push(m);
      }
      // THE DAY'S GRIDS AND THE VERSION THEY NAME (kanban #7678): this node's postings, the other nodes' that count and the day's backups, as far as their
      // game is known. A MARKER WHOSE SERIES CANNOT BE READ (`unread`) CHANGES ONLY THE TIME, NEVER THE RESULT: it feeds the wait below and nothing else
      const kindOf = (m) => (m.tag === tag ? guard.GRID.PRIMARY : m.tag === backupTag ? guard.GRID.BACKUP : guard.GRID.EMERGENCY);
      const unread = markers.filter((m) => m.slot === slot && (m.tag === tag || m.tag === emergencyTag) && m.standing === MARKER.UNREAD && (m.unread || m.creator));
      const grids = [...ks.map((k) => ({ gameId: k.gameId ? String(k.gameId).toLowerCase() : null, kind: k.emergency ? guard.GRID.EMERGENCY : guard.GRID.PRIMARY,
        height: [k.txid, ...(k.replaced || [])].map((t) => idx.at.get(t)).find(Number.isInteger) ?? null })),
      ...[...foreign, ...markers.filter((m) => m.counts && m.slot === slot && m.tag === backupTag)].map((m) => ({ gameId: m.gameId, kind: kindOf(m), height: m.height }))].filter((g) => g.gameId);
      const own = guard.dayGrid(grids), primary = !!own && own.kind === guard.GRID.PRIMARY;
      // every version of the app while the day's own primary is not seen (its marker older than the 300 blocks read, or its series not readable): an
      // emergency grid of a newer version does not stand for it. With the primary seen, a leftover of an older version does not hide its death
      const ids = new Set([...grids.map((g) => g.gameId), ...(primary ? [] : await allFamilyIds())]);
      // WHAT THE SEATS DRAW OF THEM IN WHAT IS LEFT OF THE DAY, whoever posted it: drawn on a majority, the day is drawable - and so it is when they
      // draw the newest version's rounds of it
      const left = leftOf(day, rounds), newestIds = new Set([...(await familyIds())].map((x) => String(x).toLowerCase()));
      const drawnNow = await drawOf(ids, left, rounds), newestNow = await drawOf(newestIds, left, rounds);
      const covering = [drawnNow, newestNow].find(runsBy);
      if (covering) verdicts.push({ state: 'drawable', stage: 'drawn', why: `rounds of it drawn on ${covering.drawn} of ${covering.of} seats` });
      // no seat lists them: why not (null: one does)
      const listing = drawnNow.of ? null : guard.seatsListing(rounds, { gameIds: ids, ...left, minSeats });
      // reading since: until a seat lists them, not until a pass finds enough seats that read (their number may go up and down around the mark)
      if (!listing) readingSince.delete(slot);
      else if (listing.state === guard.LISTING.READING) { if (!readingSince.has(slot)) readingSince.set(slot, nowMs); listing.sinceMs = readingSince.get(slot); }
      const listingSaid = listing ? ` (${listing.why})` : '';
      for (const k of ks) if (k.verdict && k.verdict.chainDrawable) k.verdict.why += listingSaid;
      // the version an emergency grid of it is built at: its own primary's; that not seen, the one most seats list; else
      // its backup's or emergency grid's; else the newest. An upgrade day the operator names (#5131) gets the newest, whatever its own grid is
      const dayGame = upgradeNamed(day.startMs) ? null : (primary ? null : guard.listedGame(rounds, { gameIds: ids, ...left })) || (own ? own.gameId : null);
      if (foreign.some((m) => m.tag === tag)) {
        // ANOTHER NODE'S PRIMARY, DRAWABLE BY THE CHAIN (kanban #4421): its marker in a block below the beacon of the day's committee time, that
        // beacon DUTY_BEACON_DEPTH deep - the same read at every node, whatever the seats list yet
        const cut = { firstHeight: Math.max(view.firstHeight, idx.tip - 299), blocks: view.blocks.slice(-300) };
        const beaconAt = beaconBlockIn({ committeeTimeMs: BigInt(day.startMs - committeeLeadMs) }, cut);
        const pub = foreign.filter((m) => m.tag === tag && Number.isInteger(m.height)).map((m) => m.height);
        const chainDrawable = !drawnNow.of && beaconAt !== null && pub.some((h) => h < beaconAt) && idx.tip - beaconAt + 1 >= guard.DUTY_BEACON_DEPTH;
        verdicts.push({ state: 'pending', stage: 'foreign', why: `posted by another node; drawn on ${drawnNow.drawn} of ${drawnNow.of} seats${listingSaid}`,
          ...(chainDrawable ? { chainDrawable: true, firstStartMs: day.startMs } : {}) });
      }
      const verdict = guard.dayVerdict(verdicts);
      // A DEAD EMERGENCY GRID IS NOT ONE OF THE DAY'S (2026.1.9.11 release check, Up/Down 2026-10-27: two emergency grids died - one
      // published past its beacon, one whose census block the chain left - and with a third node's marker the day reached the cap,
      // so no grid that could be drawn was ever posted): only this node's postings that are not dead count against the cap
      const emergencies = ks.filter((k) => k.emergency && !(k.verdict && k.verdict.state === 'dead')).length + foreign.filter((m) => m.tag === emergencyTag).length;
      // another node's emergency grid on its way: 15 blocks (seen in no block: until its beacon came without it, `stuck`)
      const onItsWay = (m, tip) => m.tag === emergencyTag && (m.height === null ? !stuck(m) : tip - m.height < 15);
      const going = foreign.filter((m) => onItsWay(m, idx.tip));
      const inFlight = ks.some((k) => k.emergency && k.verdict && k.verdict.state === 'pending') || going.length > 0;
      // AND WHAT WENT OUT SINCE THIS PASS BEGAN: the chain and the mempool read again just before a posting (kanban #6654). `newest`: a grid of an older version is no reason
      const other = async (newest = false) => {
        const got = await markersNow();
        for (const m of got.markers) {
          if (!(m.counts && m.slot === slot && onItsWay(m, got.tip))) continue;
          if (gone.has(m.txid) || ks.some((k) => k.txid === m.txid || (k.replaced || []).includes(m.txid))) continue;   // this node's own: judged above
          if (newest && m.gameId && !newestIds.has(m.gameId)) continue;
          if (!(await refusedOf(m.series))) return m;
        }
        return null;
      };
      const postedAny = ks.length > 0 || foreign.length > 0;
      // CONFIRMED ROUNDS OF THE DAY (kanban #775): one of this node's postings in a block and not dead, or rounds of it the seats list
      // and another node's posting of it in a block (2026-10-29 ~21:10Z: accepted at its block, nothing new posted)
      const confirmedAny = verdict.state === 'drawable' || ks.some((k) => guard.confirmedPosting(k.verdict)) || drawnNow.of > 0
        || guard.foreignConfirmed({ markers: foreign, slot, tag, tipHeight: idx.tip });
      if (confirmedAny || inFlight) judged(slot);   // kanban #6964: the day has a grid, or one is on its way
      const pending = ks.filter((k) => k.verdict && k.verdict.state === 'pending').map((k) => Number(k.committeeMs ?? (day.startMs - DUTY_COMMITTEE_LEAD_MS)));
      let due = backup ? { due: false } : guard.emergencyDue({ nowMs, day, verdict, listing, emergencies, inFlight, postedAny, dutyOverMs: guard.dayTimeline(slot, { committeeLeadMs, cap: rankCap }).postByMs + 3600000, drawableByMs, confirmedAny,
        pendingCommitteeMs: pending.length ? Math.max(...pending) : foreign.some((m) => m.tag === tag) ? day.startMs - DUTY_COMMITTEE_LEAD_MS : null });
      let emergency = null;
      // A GRID WHOSE SERIES NO SEAT GIVES THE LINE OF (kanban #7678) IS NOT "NO GRID" YET: a line announced before a restart is told again once the seats
      // take it, past its beacon. It has until 8 h before the day, as a day without confirmed rounds (#775) - an emergency grid posted then still
      // covers the whole day, whatever the poster's rank. With the day's own primary read there is nothing to wait for
      const readByMs = day.startMs - guard.DUTY_CONFIRMED_BY_MS;
      if (due.due && !primary && unread.length && nowMs < readByMs) {
        emergency = { why: due.why, waits: `a grid of the day whose version is not known (no line of its series read): until ${new Date(readByMs).toISOString()}` };
        due = { due: false };
      }
      if (due.due) {
        if (!dueSince.has(slot)) dueSince.set(slot, nowMs);
        const waitMs = guard.emergencyWaitMs(rank, rankCap);   // each rank its own step (#3338)
        const how = { mtpMs, committeeLeadMs: emergencyCommitteeLeadMs, seedWaitMs, failed, ...(dayGame ? { gameId: dayGame } : {}) };
        const plan = guard.emergencyPlan({ nowMs, day, shape: lastShape || (DUTY_APPS.includes(game) ? guard.dayShape(game, 900000) : { periodMs: 900000, entryAfterStartMs: 0 }), ...how });
        emergency = { why: due.why, plan: plan.ok ? { committee: new Date(plan.committeeMs).toISOString(), firstStart: new Date(plan.firstStartMs).toISOString(), slots: plan.slots, lostMin: Math.round(plan.lostMs / 60000) } : plan.why };
        if (!emergencyGrids) emergency.off = backup ? 'a backup posts no emergency grid: the primary\'s duty does' : 'emergency grids are off: not posted';
        else if (rank < 0) emergency.off = 'this node is not in the day\'s census: not posted';
        else if (stop) {
          emergency[stop.limit ? 'off' : 'waits'] = stop.why;
          if (stop.limit && notPosted.get(slot) !== stop.why) { say({ dutyDay: 'EMERGENCY NOT POSTED', item, slot, why: stop.why }); notPosted.set(slot, stop.why); }
        } else if (!ready.ok) emergency.waits = ready.why;
        else if (nowMs - dueSince.get(slot) < waitMs) emergency.waits = `${Math.round((waitMs - (nowMs - dueSince.get(slot))) / 60000)} min (rank ${rank + 1})`;
        else if (failedOnce.has(slot) && !turnOf(rank, nowMs)) emergency.waits = `its turn after a posting that failed (rank ${rank + 1})`;
        else if (plan.ok) {
          // THE SEATS ARE ASKED ONCE MORE BEFORE IT IS POSTED (kanban #6654): a kept answer is up to 10 min old. Not when it was read a moment ago, and once
          // per SEAT_ROUNDS_KEPT_MS - a peer that hangs holds this read for a minute; a thin answer is asked for again on the next pass, three in all.
          // An answer read since the count above is counted. No round listed by the seats that answer: posted, as before
          const kept = await seatRounds(), asked = now(), was = readAgain.get(slot), lately = !!was && asked - was.atMs < SEAT_ROUNDS_KEPT_MS;
          let answer = kept, thin = kept === rounds && lately && was.thin;   // no better answer than a thin one since: not posted on the older answer
          if (kept === rounds && asked - kept.readMs > READ_AGAIN_AFTER_MS && (!lately || (was.thin && was.reads < 3))) {
            answer = await seatRounds(true);
            thin = answer.thin;
            readAgain.set(slot, { atMs: lately ? was.atMs : asked, reads: lately ? was.reads + 1 : 1, thin });
          }
          const leftThen = leftOf(day, answer), last = [await drawOf(ids, leftThen, answer), await drawOf(newestIds, leftThen, answer)].find(runsBy);
          const answered = answeredIn(answer), least = leastOf(answer);
          const pay = await canPay();
          let ahead = null;
          if (answered < least || thin) emergency.waits = answer.thin || answered < least ? `${answered} of ${answer.length} seats answered their rounds when asked again` : 'too few seats answered when asked again';
          else if (last) { emergency.off = `rounds of it drawn on ${last.drawn} of ${last.of} seats, asked again`; dueSince.delete(slot); }
          else if (now() < (runsTill.get(slot) ?? 0)) emergency.off = 'the version the census draws runs';
          else if (pay.ok && (ahead = await other())) emergency.off = `another emergency grid of it is on its way (${String(ahead.txid).slice(0, 16)})`;
          else if (pay.ok && !poolRead) emergency.waits = 'the mempool could not be read';
          else if (!pay.ok) { emergency.off = `this node cannot pay: ${pay.why}`; seen.wouldPost.push({ app: game, slot, why: `emergency grid due; ${pay.why}` }); }
          else {
            if (!notPosted.has(slot)) say({ dutyDay: 'EMERGENCY DUE', item, slot, target: new Date(day.startMs).toISOString(), why: due.why, ...emergency });
            try { const k = await publish(slot, how); if (k) { emergency.posted = k.txid; if (k.versionWhy) emergency.versionWhy = k.versionWhy; } dueSince.delete(slot); failedOnce.delete(slot); notPosted.delete(slot); }
            catch (e) {
              // (asked again in SEAT_ROUNDS_KEPT_MS: its version may stop, or the census draw the newer one)
              if (e.runs) { runsTill.set(slot, now() + SEAT_ROUNDS_KEPT_MS); dueSince.delete(slot); emergency.off = e.message; say({ dutyDay: 'EMERGENCY NOT NEEDED', item, slot, why: e.message }); }
              // kanban #6964: not judged is no failed posting - no turn to wait for, asked again on the next pass
              else if (e.unjudged) { emergency.waits = e.message; say({ dutyDay: 'EMERGENCY WAITS FOR THE CENSUS', item, slot, why: e.message }); }
              else { failedOnce.add(slot); emergency.failed = e.message; fail(`emergency grid of ${new Date(day.startMs).toISOString().slice(0, 10)}: ${e.message}`);
                if (notPosted.get(slot) !== e.message) say({ dutyDay: 'EMERGENCY NOT POSTED', item, slot, why: e.message }); notPosted.set(slot, e.message); }   // once per reason, not once a pass
            }
          }
        }
      } else { dueSince.delete(slot); failedOnce.delete(slot); }
      // kanban #5131: a testnet4 upgrade day the operator named - one emergency grid at the newest version, no rank wait (one node is named)
      if (!due.due && upgradeNamed(day.startMs)) {
        const dayName = new Date(day.startMs).toISOString().slice(0, 10);
        const postings = [...ks.map((k) => ({ gameId: k.gameId || null, dead: !!(k.verdict && k.verdict.state === 'dead') })),
          ...foreign.map((m) => ({ gameId: m.gameId, dead: false })),
          // a grid that more than half of the seats that answered draw is live, also when its marker is out of the 300 blocks read (25 h at a block
          // every 5 min) or not readable (#7678)
          ...(drawnNow.drawn * 2 > rounds.filter((l) => l && Array.isArray(l.rounds)).length ? [{ gameId: null, dead: false }] : [])];
        const ups = ks.filter((k) => k.upgrade);
        const u = guard.upgradeDayDue({ nowMs, day, newestIds, newestDrawn: runsBy(newestNow), postings,
          // an emergency grid of an older version on its way does not hold the newest back (kanban #6654)
          inFlight: ks.some((k) => k.emergency && k.verdict && k.verdict.state === 'pending' && (!k.gameId || newestIds.has(String(k.gameId).toLowerCase())))
            || going.some((m) => !m.gameId || newestIds.has(m.gameId)),
          upgrades: ups.length, tries: upgradeTries, liveUpgrade: ups.some((k) => !(k.verdict && k.verdict.state === 'dead')
            // kanban #5132: an upgrade grid of an older version than the newest is superseded (12-16: v18/v30 posted, v19/v31 replaced them)
            && (!k.gameId || newestIds.has(String(k.gameId).toLowerCase()))) });
        if (!u.due) sayUpgrade(slot, { dutyDay: 'upgrade day not posted', item, day: dayName, why: u.why });
        else if (rank < 0) sayUpgrade(slot, { dutyDay: 'upgrade day not posted', item, day: dayName, why: 'this node is not in the day\'s census' });
        else if (stop) sayUpgrade(slot, { dutyDay: stop.limit ? 'upgrade day not posted' : 'upgrade day waits', item, day: dayName, why: stop.why });
        else if (!ready.ok) sayUpgrade(slot, { dutyDay: 'upgrade day waits', item, day: dayName, why: ready.why });
        else {
          const pay = await canPay(), ahead = pay.ok ? await other(true) : null;
          if (ahead) sayUpgrade(slot, { dutyDay: 'upgrade day not posted', item, day: dayName, why: `another grid of the newest version is on its way (${String(ahead.txid).slice(0, 16)})` });
          else if (pay.ok && !poolRead) sayUpgrade(slot, { dutyDay: 'upgrade day waits', item, day: dayName, why: 'the mempool could not be read' });
          else if (!pay.ok) { seen.wouldPost.push({ app: game, slot, why: `upgrade day; ${pay.why}` }); sayUpgrade(slot, { dutyDay: 'UPGRADE DAY, CANNOT PAY', item, day: dayName, why: pay.why }); }
          else {
            const how = { mtpMs, committeeLeadMs: upgradeCommitteeLeadMs > 0 ? upgradeCommitteeLeadMs : emergencyCommitteeLeadMs, seedWaitMs, upgradeIds: newestIds };
            say({ dutyDay: 'UPGRADE DAY DUE', item, slot, day: dayName, why: u.why, newest: [...newestIds].map((x) => x.slice(0, 16)) });
            try { const k = await publish(slot, how); if (k) emergency = { ...(emergency || {}), why: u.why, upgrade: true, posted: k.txid }; }
            catch (e) { fail(`upgrade day ${dayName}: ${e.message}`); sayUpgrade(slot, { dutyDay: 'UPGRADE DAY NOT POSTED', item, day: dayName, why: e.message }); }
          }
        }
      }
      const line = guard.statusLine({ item, day, verdict, postings: ks.map((k) => ({ ...k, verdict: k.verdict })), emergency });
      status[line.day] = { ...line, checkedAt: new Date(nowMs).toISOString() };
      const key = JSON.stringify(line), last = saidStatus.get(slot);
      if (!last || last.key !== key || nowMs - last.at > 30 * 60000) { say(line); saidStatus.set(slot, { key, at: nowMs }); }
    }
    seen.days = status;
    try { writeFileSync(join(dir, `status-${item}.json`), JSON.stringify({ item, game, at: new Date(nowMs).toISOString(), days: status }, null, 1) + '\n'); } catch { /* the journal has it */ }
  };
  /**
   * THE VERSION OF THE DAY'S GRIDS THAT ARE OUT (kanban #7703: a day has one version; a backup took the newest at its own hour, two hours after the primary):
   * of this node's postings and the other nodes' that count (guard.dayGrid), none that every seat refuses. -> { gameId } (null: none is out, or the day is a
   * named upgrade day), or { unknown } when a primary is out whose version cannot be read
   */
  const dayVersion = async (slot, marks, idx) => {
    if ([].concat(o.upgradeDay || []).some((d) => d && d.ok && d.dayStartMs === targetDay(slot).startMs)) return { gameId: null };
    const kindOf = new Map([[primaryTag, guard.GRID.PRIMARY], [backupTag, guard.GRID.BACKUP], [emergencyTag, guard.GRID.EMERGENCY]]);
    const grids = keptOf(slot).filter((k) => k.gameId && !k.late && !(k.verdict && k.verdict.stage === 'refused')).map((k) => ({ gameId: String(k.gameId).toLowerCase(),
      kind: k.emergency ? guard.GRID.EMERGENCY : backup ? guard.GRID.BACKUP : guard.GRID.PRIMARY, height: idx.at.get(k.txid) ?? null }));
    let unknown = false;
    for (const m of marks) {
      if (m.slot !== slot || !kindOf.has(m.tag)) continue;
      if (m.tag === primaryTag && m.unread && typeof seriesInfoOf === 'function') unknown = true;
      if (m.counts && m.gameId && !(await refusedOf(m.series))) grids.push({ gameId: m.gameId, kind: kindOf.get(m.tag), height: m.height });
    }
    const first = guard.dayGrid(grids);
    return first && (first.kind === guard.GRID.PRIMARY || !unknown) ? { gameId: first.gameId } : { gameId: null, unknown };
  };
  /** The duty order of day `slot` and this machine's rank in it, from the view (null while the day's anchor is not there). */
  const orderOf = async (slot, view, tip) => {
    const headers = view.blocks.map((b) => b.header);
    const mtpAt = async (h) => { const m = medianTimePast(headers, view.firstHeight, h); return m === null ? -1 : m; };
    const anchor = await anchorHeight(slot, { mtpAt, tip, low: view.firstHeight + 11, slotMs: DUTY_DAY_MS, ...(clock ? { backMs: clock.anchorBackMs } : {}) });
    if (anchor === null) return null;
    // AN ANCHOR AT THE VIEW'S LOWEST BLOCK MAY BE OLDER THAN THE VIEW (testnet4 makes hundreds of blocks a day in bursts): not taken - the
    // view is widened (chain.widen) and the next pass finds the real one
    if (anchor <= view.firstHeight + 11 && view.firstHeight > 0) {
      if (typeof chain.widen === 'function') chain.widen();
      return { anchor: null, order: null, rank: -1, why: `the day's anchor is older than the ${view.blocks.length} blocks this node reads: reading more` };
    }
    if (!censusAt.has(anchor)) {
      // THE CENSUS'S ENTRIES, NOT ITS KEYS (kanban #1325): the duty order is drawn by bond outpoint, bond-weighted (duty.js dutyDrawOrder)
      let entries = null, why = '';
      try { entries = await chain.censusEntriesAt(anchor); } catch (e) { why = e.message; }
      if (!entries || !entries.length) return { anchor, order: null, rank: -1, why: `no census at the day's anchor ${anchor} yet${why ? `: ${why}` : ''}` };
      censusAt.set(anchor, entries);
    }
    const order = dutyDrawOrder({ networkId, slot, entries: censusAt.get(anchor) });
    return { anchor, order, rank: order.findIndex((k) => local.has(toHex(k))) };
  };
  const look = async () => {
    if (busy) return seen;
    busy = true;
    seen.wouldPost = [];
    try {
      const view = await chain.view();
      const idx = chainIndex(view);
      // every fee raise a crash left half done is settled first: "posted" and the verdicts read the posting's real txid (kanban #1168)
      for (const s of [daySlotOf(now()) - 1, daySlotOf(now())]) for (const k of keptOf(s)) { try { await settleBump(k); await followReplacement(k, idx); } catch (e) { fail(`fee raise of ${k.txid}: ${e.message}`); } }
      await postKept(idx);
      offerPass++; offered = 0;
      const mempool = await mempoolMarkers(idx);
      const nowMs = now(), slot = daySlotOf(nowMs);
      // EVERY DAY THE STATUS NAMES: yesterday's duty (today's rounds) and today's (the next 24 h), each with its order
      seen.orders = {};
      for (const s of [slot - 1, slot]) {
        try { const o2 = await orderOf(s, view, idx.tip); if (o2 && o2.order) seen.orders[s] = o2; else if (o2) { seen.orders[s] = { anchor: o2.anchor, order: [], rank: -1, why: o2.why }; fail(o2.why); } }
        catch (e) { fail(e.message); }
      }
      // THE DAY'S MARKERS AND WHO THEY ARE FROM (kanban #1168): only those that count are postings; the rest are said as ignored
      const mine = (m) => m.tag === tag || m.tag === emergencyTag || m.tag === lateTag;
      const dayMarks = await standingOf([...idx.markers, ...mempool].filter((m) => mine(m) || m.tag === primaryTag || m.tag === backupTag), seen.orders);
      const marks = dayMarks.filter(mine);
      // a stranger's posting that was given up moves no hour: only one that counted as this day's posting
      for (const u of givenUp.splice(0)) {
        // of a day whose order was not read this pass it is not known whether it counted: asked again at the next
        const unread = u.markers.filter((m) => m.slot >= slot - 1 && !(seen.orders[m.slot] && seen.orders[m.slot].order.length));
        if (unread.length) givenUp.push({ ...u, markers: unread });
        for (const m of await standingOf(u.markers.filter((x) => !unread.includes(x)), seen.orders)) if (m.counts && m.tag === tag && letGo.get(m.slot)?.txid !== m.txid) letGo.set(m.slot, { atMs: u.atMs, at: u.atMs, txid: m.txid });
      }
      seen.markers = marks.filter((m) => m.counts)
        .map((m) => ({ slot: m.slot, emergency: m.tag === emergencyTag, role: backup ? 'backup' : 'primary', txid: m.txid, height: m.height, series: m.series || [], standing: m.standing, creator: m.creator }));
      seen.ignored = marks.filter((m) => !m.counts).slice(0, 20)
        .map((m) => ({ slot: m.slot, emergency: m.tag === emergencyTag, txid: m.txid, height: m.height, standing: m.standing, creator: m.creator }));
      let rank = -1;
      const got = seen.orders[slot] && seen.orders[slot].order.length ? seen.orders[slot] : null;
      seen.slot = slot;
      // READY TO ACT (#702, seat 4 2026-10-26 11:43Z: its first pass after a restart read no census and no seat, and planned emergency grids
      // for days that were posted and drawn): the day's order read from its census, the mempool read this pass, and - for an emergency grid
      // - DUTY_MIN_SEATS seats' rounds; until then a pass judges and says, and posts nothing
      const seatsRead = await seatsAnswered();
      const minSeats = Math.min(DUTY_MIN_SEATS, Math.max(1, seatsRead.asked));
      const ready = !got ? { ok: false, why: seen.orders[slot] && seen.orders[slot].why ? seen.orders[slot].why : 'the day\'s anchor is not in the chain view yet' }
        : !poolRead ? { ok: false, why: 'the mempool could not be read this pass' }
        : seatsRead.answered < minSeats ? { ok: false, why: `${seatsRead.answered} of ${seatsRead.asked} seats answered their rounds (${minSeats} needed)` } : { ok: true };
      seen.ready = ready;
      if (slot + 1 < fromDay || !got) { const w = `wait ${slot} ${ready.why}`; if (lastSaid !== w) say({ dutyDay: 'not ready', item, slot, why: ready.why }); lastSaid = w; seen.anchor = seen.orders[slot] ? seen.orders[slot].anchor : null; seen.order = []; seen.rank = -1; seen.due = false; }
      else {
        const { anchor, order } = got;
        // DUTY_DRY_RANK0 with a dry grid: build today's post as if this machine were first in order - nothing published
        rank = dryRank0 && gridDry ? 0 : got.rank;
        // POSTED: the day's marker in the chain or the mempool, or this machine's own kept posting while the wallet still holds its transaction
        const dead = deadPrimaries(slot, nowMs), gone = deadTxids(slot);   // kanban #4900 Q2: a dead day primary is not the day posted
        let posted = marks.some((m) => m.counts && m.tag === tag && m.slot === slot && !dead.has(m.txid) && !gone.has(m.txid));
        if (!posted) for (const k of keptOf(slot).filter((x) => !x.emergency && !dead.has(x.txid))) {
          // A WALLET THAT DID NOT ANSWER (kanban #1371: still loading after a restart, a reset) says nothing: the day is not posted again on this
          // pass - only a definite no ("not a wallet transaction") reads as not this wallet's
          try { const t = await walletRpc('gettransaction', [k.txid]); if (Number(t.confirmations) >= 0) posted = true; }
          catch (e) { if (!bitcoindRefused(e)) { posted = true; fail(`the wallet did not say whether ${k.txid.slice(0, 16)} is held: the day is not posted again on this pass (${e.message})`); } }
        }
        const back = letGo.get(slot);
        if (back) { if (posted) back.atMs += Math.max(0, nowMs - back.at); back.atMs = Math.min(back.atMs, nowMs); back.at = nowMs; }
        // after a hold every rank is past its hour: each waits its own step from the moment the posting was given up
        const due = (backup ? backupPostDue({ nowMs, slot, rank, posted, postedPrimary: await postedPrimary(slot), cap: DUTY_BACKUP_RANK_CAP })
          : guard.dayDueCapped({ nowMs, slot, rank, posted, cap: rankCap, clock })) && guard.letGoStepOver({ nowMs, letGoMs: letGo.get(slot)?.atMs, rank, clock, slot, cap: Math.max(1, order.length - 1) });
        Object.assign(seen, { anchor, order, rank, posted, due });
        if (posted && !backup) judged(slot);   // kanban #6964: another node's grid of the day
        const said = `${slot} ${rank} ${posted} ${due}`;
        // ONCE PER CHANGE, NOT ONCE A MINUTE (kanban #3070, measured 2026-11-20 on an installer node: "DUE, CANNOT PAY" every minute): a pass
        // that could not pay wrote `${said} nopay` as the last word, so the next pass found `said` new and said both lines again
        const sameAsLast = said === lastSaid || `${said} nopay` === lastSaid;
        if (!sameAsLast) say({ dutyDay: due ? 'due' : posted ? 'posted' : 'not due', item, slot, target: new Date(targetDay(slot).startMs).toISOString(), anchor,
          dutyNode: toHex(order[0] || new Uint8Array(32)).slice(0, 16), rank, rankCap, census: order.length });
        if (!sameAsLast) lastSaid = said;
        if (due && dead.size) say({ dutyDay: 'posted again', item, slot, dead: [...dead].map((x) => x.slice(0, 16)), why: 'every primary of the day is dead (its publication or census block left the chain): the day round is posted again, starting at the day start (kanban #4900)' });
        if (due && slot + 1 >= fromDay && !poolRead) seen.wouldPost.push({ app: game, slot, why: 'due, but the mempool could not be read: not posted this pass' });
        else if (due && slot + 1 >= fromDay) {
          const pay = await canPay();
          // A NODE THAT CANNOT PAY SAYS SO AND SKIPS: the day falls to the next node in order an hour later (duty.js dayPostDue)
          if (!pay.ok) { seen.wouldPost.push({ app: game, slot, why: pay.why }); if (lastSaid !== `${said} nopay`) say({ dutyDay: 'DUE, CANNOT PAY', item, slot, why: pay.why }); lastSaid = `${said} nopay`; }
          else { try {
            const version = await dayVersion(slot, dayMarks, idx);
            // a primary goes out at the newest then: a day keeps its rounds. A backup only stands beside a grid, so it waits
            if (backup && version.unknown) throw new Error('a primary of the day is out whose version is not known here (no line of its series read): no backup beside it');
            await publish(slot, null, null, [], version.gameId);
          } catch (e) { fail(`${game} ${new Date(targetDay(slot).startMs).toISOString().slice(0, 10)}: ${e.message}`); say({ dutyDay: 'NOT PUBLISHED', item, slot, why: e.message, at: String(e.stack || '').split('\n').slice(1, 4).map((l) => l.trim()).join(' < ') }); } }
        }
      }
      // kanban #4911: a testnet4 late day the operator named, once
      if (lateDay) await lateStep(view, idx, marks, ready);
      const markersNow = async () => { const at = chainIndex(await chain.view()); return { tip: at.tip, markers: await standingOf([...at.markers, ...(await mempoolMarkers(at))].filter((m) => mine(m) || m.tag === backupTag), seen.orders) }; };
      await watch(view, idx, await standingOf([...idx.markers, ...(await mempoolMarkers(idx))].filter((m) => mine(m) || m.tag === backupTag), seen.orders), rank, ready, markersNow);
      seen.lookedAtMs = now();
    } catch (e) { fail(e.message); say({ dutyDay: 'look failed', item, why: e.message }); } finally { saveHeld(); busy = false; }
    return seen;
  };
  // for the tests: the public sends still running
  const settled = () => Promise.all([...sending]);
  return { look, state: () => seen, item, tag, emergencyTag, lateTag, game, role, settled };
}
