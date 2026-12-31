// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE DAILY DUTY, HARDENED (kanban #689, 2026-10-26: "Make sure that we always post rounds properly for the next day. Harden it. Always
 * the newest app version. We had too many failures."). What the duty runner (tools/run-testnet4-paid.mjs, PAID_DUTY_DAILY and the grid
 * keepers) decides before and after a day's posting, as plain functions over what it read - so each rule is tested on its own:
 *
 *   - THE VERSION: the newest version of the app whose census game nodes are enough to draw a committee (pickNewestVersion), never a
 *     hand-set plugin file that went stale with the next release (10-26: an Up/Down grid posted v13 where v24 was out); a pinned
 *     version older than that is refused, loudly (pinVerdict)
 *   - BEFORE PUBLISHING: the census height's block is the one the seats' chain holds there (chainAgreement - 10-26: one copy named a
 *     census root of a branch the chain left at 157510), and enough of that census hosts the version (hostsOf - the other copy named a
 *     census with 0 game nodes hosting it)
 *   - AFTER PUBLISHING: the publication confirms below its beacon (10-25 #633: it confirmed after, the day died), the beacon goes 6 deep,
 *     and the seats draw the first round's committee (postingVerdict); a day that is dead, or not drawable DUTY_DRAWABLE_BY_MS before it
 *     starts, gets an emergency grid for what is left of it (emergencyDue / emergencyPlan - the owner's standing rule of 10-25), and a
 *     dead posting is never posted to the seats again (10-26: slots 20750-20752 re-posted every ~3.5 min for hours)
 *   - THE TIMELINE: the committee time of a day's posting DUTY_DAY_COMMITTEE_LEAD_MS (12 h) before the day - its beacon is deep by the
 *     afternoon before, so a failure is seen with time left for an emergency grid that covers the whole day; and the post comes from at
 *     most rank DUTY_DAY_RANK_CAP of the duty order, so census nodes that run no duty runner cannot push it towards the evening
 */
import { meetsCensusMinimum } from '../../arena-protocol/src/census.js';
import { dayPostDue, dayStartMs, targetDay, DUTY_DAY_MS, DUTY_POST_BY_MS, DUTY_PROOF_APP_NAMES } from '../../arena-protocol/src/duty.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { isAttested, isHeadToHead, DUTY_KIND, developerSigned as manifestDeveloperSigned, continuesFamily, familiesOf } from '../../arena-protocol/src/manifest.js';
import { gameListing } from '../../arena-protocol/src/game-listing.js';
import { stakeWithinCeiling, isTestNetwork } from '../../arena-protocol/src/census-health.js';
import { TWO_ZERO_VERSION, networkOf } from '../../arena-protocol/src/constants.js';
import { protocolMostOf } from './game-protocol-most.js';   // kanban #4502
import { verifyEd25519 } from './ed25519.js';
import { dayEntryCloseMs, dayLengthFits } from '../../arena-protocol/src/day-round.js';
import { START_DEADLINE_TICKS } from '../../arena-protocol/src/constants.js';
import { GRID_SERIES_LEAD_MIN_MS } from '../../arena-protocol/src/series.js';

const HOUR = 3600000;
// THE DUTY'S APPS BY THE NAME THEIR MANIFESTS CARRY (GET /games `name`): a version is the same app only under the same developer key
export const DUTY_APP_NAMES = DUTY_PROOF_APP_NAMES;   // one table: the absence proofs read the apps' families by it (duty.js, kanban #3970)
// THE DAY'S TIMELINE, EXPLICIT (kanban #689 d): the committee 12 h before the day (was 6 h: its beacon came ~19:00Z, 6 deep ~21:00Z, and a
// failure seen then left an emergency grid ~4.5 h short of the day's start); a day drawable on the seats 4 h before it starts, else an
// emergency grid; an emergency grid's committee 2 h past the tip's median and its first round 140 min (7 blocks) after that, once its beacon
// is 6 deep; a publication still unconfirmed 3 h before its committee time has its fee raised
export const DUTY_DAY_COMMITTEE_LEAD_MS = 12 * HOUR;
export const DUTY_DAY_RANK_CAP = 2;
export const DUTY_DRAWABLE_BY_MS = 4 * HOUR;
// THE LATE LISTING CHECK (kanban #4421): a day drawable by the chain whose first rounds no seat lists 1 h before its first start gets its emergency grid
export const DUTY_LISTED_BY_MS = 1 * HOUR;
// AND HOW LONG THAT CHECK WAITS FOR SEATS STILL READING THEIR CHAIN (kanban #7678), from when they were first seen reading: seats that
// read since 30 min before the check delay nothing
export const DUTY_READING_MS = 30 * 60000;
// NO CONFIRMED ROUNDS OF A DAY 8 H BEFORE IT STARTS (16:00 UTC the day before) AND ITS EMERGENCY GRID IS POSTED (kanban #775, a tester
// 2026-10-28 ~14:55Z: "By 12:00 of the previous day the rounds must be posted. If there are no confirmed rounds by 16:00 the emergency round
// post takes place"; the 10-29 Up/Down and RPS days were posted on a branch the chain left, and the seats waited for them until 22:00Z)
export const DUTY_CONFIRMED_BY_MS = 8 * HOUR;
/** A posting whose publication is in a block and that is not dead: the day has confirmed rounds (kanban #775). */
export const confirmedPosting = (v) => !!v && v.state !== 'dead' && ['published', 'beacon', 'seats', 'drawn'].includes(v.stage);
/**
 * ANOTHER NODE'S POSTING OF THE DAY IN A BLOCK COUNTS AS CONFIRMED (kanban #775, 2026-10-29 ~21:10Z: "Dann müssten die nodes um
 * 3:01Z akzeptieren und nichts neues mehr posten"). Measured that evening: the 10-30 days were posted at 03:01Z (157984), but at 16:00Z no
 * seat listed their rounds - the seats write them 3 h before the day - so every node that had not posted the day itself took it for
 * unconfirmed and posted an emergency grid (158082, 18:42Z). Its rounds are still watched: a posting the chain leaves is dead, and a day
 * not drawable DUTY_DRAWABLE_BY_MS before it gets its emergency grid as before. `markers`: { slot, tag, kind, height } off this node's chain
 * (height null: in the mempool).
 */
export function foreignConfirmed({ markers, slot, tag, tipHeight, depth = 1 }) {
  return (markers || []).some((m) => m.slot === slot && m.tag === tag && m.kind !== 'B' && Number.isInteger(m.height) && tipHeight - m.height + 1 >= depth);
}
export const DUTY_EMERGENCY_COMMITTEE_LEAD_MS = 2 * HOUR;
export const DUTY_SEED_WAIT_MS = 140 * 60000;
export const DUTY_BEACON_DEPTH = 6;
export const DUTY_EMERGENCY_MAX = 3;
// WHAT A NODE PAYS FOR AT MOST FOR ONE DAY (kanban #7678): DUTY_EMERGENCY_MAX counts live grids, so that dead ones do not keep a good one away - but with
// each one dying the next went out at the next pass, all day. So its own emergency and upgrade grids of a day are counted too, dead and refused ones
// included, and after one that died the next waits. 2026-10-27, the worst day so far, needed a fourth
export const DUTY_DAY_PAID_MAX = 6;
export const DUTY_AFTER_DEATH_MS = 30 * 60000;
/** Emergency grids of one version a node pays for on one day when the seats do not draw or list them; refused ones: one. */
export const DUTY_VERSION_TRIES = 2;
export const DUTY_REPOST_EVERY_MS = 10 * 60000;
export const DUTY_BUMP_WITHIN_MS = 3 * HOUR;
// HOW LONG THE SEATS MAY TAKE TO DRAW once the beacon is deep and the series posted, before an undrawn posting counts as dead
export const DUTY_DRAW_GRACE_MS = 45 * 60000;
// AND HOW LONG AFTER ITS COMMITTEE TIME A POSTING ON ITS WAY IS GIVEN TO BE DRAWN: the beacon ~1 h past it (the median lags the clock), 6 deep
// ~2 h later, posted and drawn within the next hour
export const DUTY_DRAW_ALLOW_MS = 4 * HOUR;

/** Each game's round shape for a day: its period and how long after a round's start its entries close. */
// RPS EVERY 60 s, NOT EVERY 8 s (kanban #3915, owner 2026-11-28 "fewer rounds"): each table of a posted day was 10,800 rounds (8 s), written ~3 h
// ahead (~1,350 open per table at every seat) and each seated, drawn and closed by every seat - while 7 rounds in 24 h had an entry. A day is now
// 1,440 rounds per table. The entry window (80 s after a round's start) stays longer than the period, so a table always has an open round. This is
// the duty poster's own choice of the grid it posts (the period is named in each series template and its id): no game config, nothing governed.
export const RPS_DAY_PERIOD_MS = 60000;
export function dayShape(game, periodMs) {
  if (game === 'nextblock') return { periodMs: 90000, entryAfterStartMs: 45000 };
  if (game === 'rps') return { periodMs: RPS_DAY_PERIOD_MS, entryAfterStartMs: 80000 };
  if (game === 'updown') { const p = Number(periodMs); if (!(p > 0)) throw new Error('an Up/Down day needs its manifest\'s round period'); return { periodMs: p, entryAfterStartMs: 0 }; }
  throw new Error(`no day shape for ${game}`);
}

// THE DUTY FROM THE MANIFESTS (§25A.4, kanban #3970, #3924 step 5): "The duty poster's game list is the listed games ... A game's round shapes
// are in its manifest ... The poster writes exactly these; the hardcoded shapes, field builders and DUTY_TEMPLATE values that are per game end."
// A game's family is its name under one developer key (catalogOf's `name`, `dev`); the version a duty day posts is the family's NEWEST LISTED
// one (§25A.2, census at the day's census height) - only when that version carries a duty template with the shape asked, and its committee can
// be drawn. Nothing here names a game: what a round is (market, head-to-head, replayed) is its manifest's result type.
/** A template shape as the day's grid takes it: its period, how long into a round its entry is taken, how many a day, its kind. */
// A DAY SHAPE (kanban #3990 ruling 12090): one round a day, its period the day (`dayMs`: 86,400 s, a regtest devnet's shorter day), its entry
// taken to round_end - (run_ticks x tick_ms + 2 x start_deadline) (day-round.js dayEntryCloseMs), so every seat's close is the day's end
export function templateShapeOf(shape, { dayMs = DUTY_DAY_MS } = {}) {
  if (shape.kind === DUTY_KIND.DAY) {
    const entry = dayEntryCloseMs(0n, { dayMs: BigInt(dayMs), runTicks: shape.runTicks, deadlineTicks: START_DEADLINE_TICKS });
    return { periodMs: Number(dayMs), entryAfterStartMs: Number(entry), perDay: 1, kind: shape.kind, runTicks: shape.runTicks };
  }
  return { periodMs: Number(shape.roundMs), entryAfterStartMs: Number(shape.entryMs), perDay: Number(shape.perDay), kind: shape.kind };
}

/**
 * THE DUTY'S CLOCK FOR A DAY ROUND (kanban #3990 ruling 12090 Q5): on every network but regtest the UTC day and the duty's own timeline as it
 * stands (dayMs 86,400 s, rank r due r h into the posting day, nothing regular after 12:00, the committee 12 h before the day). A regtest
 * network may name a day D that divides 86,400 s: the posting day is D long, rank r due r x D/24 into it, the committee
 * max(D/2, a grid's 45 min + 1 min) before the day, regular posting only until 4 min before that committee time, the anchor D/8 back. A grid
 * needs its 45 min of lead inside the day before, so the duty posts a D of at least 3,600 s (refused by name below that).
 * -> { ok, clock: { dayMs, fallbackMs, postByMs, committeeLeadMs, anchorBackMs, pastCapStepMs } } | { ok: false, why }
 */
export function dayClockOf(networkId, dayMs = DUTY_DAY_MS) {
  const D = Number(dayMs);
  if (D === DUTY_DAY_MS) return { ok: true, clock: { dayMs: DUTY_DAY_MS, fallbackMs: HOUR, postByMs: DUTY_POST_BY_MS, committeeLeadMs: DUTY_DAY_COMMITTEE_LEAD_MS, anchorBackMs: 3 * HOUR, pastCapStepMs: DUTY_PAST_CAP_STEP_MS } };
  if (!dayLengthFits(networkId, BigInt(D))) return { ok: false, why: `a day of ${D} ms is the UTC day's only, or a regtest day that divides 86,400 s and is at least 1,800 s` };
  const lead = Math.max(D / 2, Number(GRID_SERIES_LEAD_MIN_MS) + 60000);
  const postByMs = Math.min(D / 2, D - lead - 4 * 60000);
  const fallbackMs = D / 24;
  if (!(postByMs > (DUTY_DAY_RANK_CAP + 1) * fallbackMs)) return { ok: false, why: `a regtest day of ${D / 1000} s leaves no room to post before its grid's 45 min of lead: the duty posts a day of at least 3,600 s` };
  return { ok: true, clock: { dayMs: D, fallbackMs, postByMs, committeeLeadMs: lead, anchorBackMs: D / 8, pastCapStepMs: Math.max(1000, Math.floor(fallbackMs / 20)) } };
}
const UTC_CLOCK = Object.freeze({ dayMs: 86400000, fallbackMs: HOUR, postByMs: 12 * HOUR, pastCapStepMs: 3 * 60000 });

/**
 * THE NEWEST LISTED VERSION OF A FAMILY AND ITS SHAPE `shapeIndex` (kanban #3970). `entries` the census at the day's census height (listing,
 * hostsOf), `contract` the round contract a hosting check reads. -> { ok, pick, shape, have, need } | { ok: false, why, superseding: false }
 * `none: true` when the newest listed version has no duty template (or not that shape): the family has no template duty, and a legacy day
 * (DUTY_APPS, protocol below 40) posts as before.
 */
export function pickTemplateVersion({ name, dev, catalog, entries, contract, shapeIndex = 0 }) {
  const of = [...(catalog || new Map()).values()].filter((g) => g.name === name && (!dev || g.dev === dev)).sort((a, b) => b.version - a.version);
  if (!of.length) return { ok: false, none: true, why: `the seats list no version of ${name}` };
  const listed = of.find((g) => gameListing(entries || [], g.id).listed === true);
  if (!listed) return { ok: false, none: true, why: `no version of ${name} is listed by the census (newest ${of[0].version}: ${gameListing(entries || [], of[0].id).why})` };
  const duty = listed.manifest && Array.isArray(listed.manifest.duty) ? listed.manifest.duty : null;
  if (!duty || !duty[shapeIndex]) return { ok: false, none: true, why: `${name} ${listed.version}, its newest listed version, names ${duty ? `no duty shape ${shapeIndex}` : 'no duty template'}` };
  const shape = duty[shapeIndex];
  // A DAY ROUND (#3986, Orange Pill Run) is posted as any template shape (kanban #3990 ruling 12090): one round a day, templateShapeOf's times
  const h = hostsOf(entries || [], contract || {}, fromHexLocal(listed.id));
  if (!h.ok) return { ok: false, why: `${name} ${listed.version} is listed, but no committee can be drawn for it: ${h.why}` };
  return { ok: true, pick: listed, shape, have: h.have, need: h.need };
}

/**
 * WHETHER A BUILT GRID'S PAID ROUNDS ARE LISTED BY THEIR OWN CENSUS (kanban #6051, live 2026-12-21). `entries` the census the rounds commit to (at the
 * grid's protocol, less the absent), `templates` the grid's first contracts. pickTemplateVersion reads the whole census of that height; the Next Block
 * v14 grid was then raised to protocol 42, whose census held 7 of the 14 nodes, 6 of them naming v14: seats took it, every page refused every stake.
 * -> { ok: true } | { ok: false, gameId, nodes, bps, why }
 */
export function gridListed({ entries, templates }) {
  for (const t of templates || []) {
    if (!t || !(BigInt(t.stakeMsat || 0) > 0n)) continue;
    const l = gameListing(entries || [], t.gameId);
    if (l.listed !== true) return { ok: false, gameId: toHex(t.gameId), nodes: l.nodes, bps: l.bps, why: `its own census does not list game ${toHex(t.gameId).slice(0, 16)}: ${l.why}` };
  }
  return { ok: true };
}

/**
 * THE STAKES A DAY'S TABLES ARE POSTED AT (kanban #5955, owner 2026-12-19: no free Rock Paper Scissors games): the manifest's, without the free one for a
 * game named in NO_FREE_LINE. A signed manifest keeps naming it; only the day's grid and the on-demand tables leave it out - so the absence of a free
 * table of such a game is no missing grid.
 */
export const NO_FREE_LINE = Object.freeze(['rock-paper-scissors']);
export const offeredStakes = (name, stakesSat) => (NO_FREE_LINE.includes(name) ? stakesSat.filter((k) => BigInt(k) !== 0n) : stakesSat);

/**
 * THE STAKES A SHAPE POSTS THAT DAY (ruling 12016: "a stake above the bracket the census allows at the duty day's census height (§5A.10) is
 * skipped by the poster that day, not an error; 0 is always allowed"). A test network refuses nothing (census-health.js), so it skips none.
 * -> { stakesSat: [BigInt sat], skipped: [{ stakeSat, why }] }
 */
export function templateStakes(shape, { entries, networkId }) {
  const stakesSat = [], skipped = [];
  const test = networkId ? isTestNetwork(networkId) : false;
  for (const k of shape.stakesSat || []) {
    if (k === 0n || test) { stakesSat.push(k); continue; }
    const c = stakeWithinCeiling({ entries: entries || [], stakeSats: k });
    if (c.ok) stakesSat.push(k); else skipped.push({ stakeSat: String(k), why: c.why });
  }
  return { stakesSat, skipped };
}

/**
 * A TEMPLATE VERSION'S ROUND FIELDS, FROM ITS MANIFEST ALONE (kanban #3970), by result type - no game named: an attested game its game and zero
 * core/config, its period and market terms; a head-to-head game its core and that core's first config, its min_score and rank curve, and the
 * head-to-head timing `h2h` (blockTicks, startDeadlineTicks - the protocol's reveal window, the same for every table game); a replayed game its
 * core, the core's configs (the day picks one, dayConfigOf), its rank curve, and the least min_score and the longest run its manifest takes
 * (the day's template is raised to the one and held under the other). Every version posted from a template requires protocol 40.
 */
export function templateFieldsOf(entry, shape, { preferCore = '', h2h = {}, fromHex }) {
  const m = entry.manifest, gameId = fromHex(entry.id), ZERO = new Uint8Array(32);
  const required = Math.max(Number(m.requiredProtocolVersion || 0), TWO_ZERO_VERSION);
  const protocolMost = protocolMostOf(m);   // kanban #4502: the highest version this game version speaks, or null
  if (isAttested(m)) {
    if (!m.marketTerms) return { ok: false, why: `${entry.name} ${entry.version} is attested and names no market terms` };
    // ITS KIND IS ITS DEFINITION'S (kanban #4410, ruling 12921): the market shape's book or pool, written into every round posted from it
    if (!shape || !shape.marketKind || !['book', 'pool'].includes(shape.marketKind)) return { ok: false, why: `${entry.name} ${entry.version}: its market shape names no kind (book or pool)` };
    return { ok: true, fields: { gameId, simCoreHash: ZERO, configHash: ZERO, minScore: 0, marketKind: shape.marketKind }, periodMs: Number(shape.roundMs), marketTerms: m.marketTerms, requiredProtocol: required, protocolMost };
  }
  const c = pickCore(m.cores, '', preferCore);
  if (!c.ok) return { ok: false, why: `${entry.name} ${entry.version}: ${c.why}` };
  const configs = (m.cores[c.index].configs || []).map((x) => (typeof x === 'string' ? x : toHex(x)).toLowerCase());
  if (!configs.length) return { ok: false, why: `${entry.name} ${entry.version}: its core ${c.hash.slice(0, 8)} names no config` };
  const curve = { rankNumerator: m.rankNumerator, rankDenominator: m.rankDenominator };
  if (isHeadToHead(m)) return { ok: true, fields: { ...h2h, gameId, simCoreHash: fromHex(c.hash), configHash: fromHex(configs[0]), minScore: Number(m.minScore), ...curve }, requiredProtocol: required, protocolMost };
  // A DAY ROUND (kanban #3990): free, its run the shape's runTicks (day-round.js dayRoundOf holds both)
  const day = shape && shape.kind === DUTY_KIND.DAY ? { blockTicks: shape.runTicks, minScore: Number(m.minScore || 0), stakeMsat: 0n } : {};
  return { ok: true, fields: { gameId, simCoreHash: fromHex(c.hash), ...curve, ...day }, configs, minScoreAtLeast: Number(m.minScore || 0), runTicksMax: Number(m.runTicksMax || 0), requiredProtocol: required, protocolMost };
}

/**
 * THE APPS THE SEATS HOLD, one entry per game id: GET /games of each seat asked (`listings`, each `{ games: [...] }`), every manifest
 * decoded (`decode(hex)`) and its id worked out again (`idOf(manifest)`) - an entry whose manifest is not its id is left out.
 */
// ONLY A MANIFEST ITS DEVELOPER SIGNED (kanban #2774, feedback #074): one seat listing a real app's name and developer key at version 9999 with
// a zero signature was "the newest version" here (duty-day.js familyIds), every drawn round of the day counted as not drawn, and duty nodes
// paid for emergency grids. The developer's signature over the manifest body (manifest.js manifestStands' first rule) is checked; `signed`
// may be handed in (a test's own manifests), else Ed25519 over manifestBodyId - one key's signature, or a key set's threshold (kanban #3989).
// THE FAMILY (kanban #3989, ruling 12109): `dev` is the developer of the lineage's first version, followed through verified handovers - a
// version signed by the release key set whose parent (in the catalog) is v7 by its old key, and which carries that key's handover, is of v7's
// family, so the newest-listed-version rule takes it; without the handover it is a family of its own. `signer` is the version's own developer.
const developerSigned = (m) => manifestDeveloperSigned(m, verifyEd25519).ok;
export function catalogOf(listings, { decode, idOf, signed = developerSigned, continues = (c, p) => continuesFamily(c, p, verifyEd25519).ok }) {
  const out = new Map();
  for (const l of listings || []) for (const g of (l && Array.isArray(l.games) ? l.games : [])) {
    // THE TYPE OF EACH FIELD IS CHECKED, AND A ROW OF THE WRONG TYPE IS LEFT OUT ON ITS OWN (kanban #6255)
    if (!g || typeof g.id !== 'string' || typeof g.manifest !== 'string') continue;
    const id = g.id.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(id) || out.has(id) || !g.manifest) continue;
    try {
      const m = decode(Uint8Array.from(Buffer.from(g.manifest, 'hex')));
      if (toHex(idOf(m)) !== id || !signed(m)) continue;
      out.set(id, { id, name: m.gameName, version: Number(m.version), dev: toHex(m.gameDevPubkey), signer: toHex(m.gameDevPubkey), requiredProtocolVersion: Number(m.requiredProtocolVersion || 1), manifest: m });
    } catch { continue; }
  }
  let fams;
  try { fams = familiesOf(new Map([...out].map(([id, e]) => [id, e.manifest])), { continues }); } catch { fams = new Map(); }
  for (const [id, e] of out) if (fams.has(id)) e.dev = fams.get(id);
  return out;
}

/**
 * MAY A COMMITTEE OF THIS GAME BE DRAWN FROM THIS CENSUS (§0A.4, census.js): enough entries declaring the game role that host the game,
 * and enough settlement entries. `entries` the census (with roles and hostedGames), `contract` the round's (networkId), `gameId` bytes.
 */
export function hostsOf(entries, contract, gameId) {
  const c = { ...contract, gameId };
  const game = meetsCensusMinimum(entries, c, 'game');
  if (!game.ok) return { ok: false, have: game.have, need: game.need, why: game.why };
  const settlement = meetsCensusMinimum(entries, c, 'settlement');
  if (!settlement.ok) return { ok: false, have: game.have, need: game.need, why: settlement.why };
  return { ok: true, have: game.have, need: game.need };
}

/**
 * THE NEWEST VERSION (2026-10-26, the owner: "Always the newest app version"): of the catalog's entries named `name` and signed by `dev`,
 * the highest version this runner's protocol speaks whose census game nodes can draw a committee (`hosts(idHex)` -> { ok, have, need,
 * why }). `tried` says, version by version from the newest, why a newer one was passed over.
 */
export function pickNewestVersion({ name, dev, catalog, hosts, protocol }) {
  const of = [...(catalog || new Map()).values()].filter((g) => g.name === name && (!dev || g.dev === dev)).sort((a, b) => b.version - a.version);
  if (!of.length) return { ok: false, tried: [], why: `the seats list no version of ${name}${dev ? ` by ${dev.slice(0, 8)}` : ''}` };
  const tried = [];
  for (const g of of) {
    if (Number.isFinite(Number(protocol)) && g.requiredProtocolVersion > Number(protocol)) {
      tried.push({ version: g.version, id: g.id.slice(0, 16), why: `needs protocol ${g.requiredProtocolVersion}, this runner posts ${protocol}` });
      continue;
    }
    const h = hosts(g.id);
    if (h.ok) return { ok: true, pick: g, have: h.have, need: h.need, tried };
    tried.push({ version: g.version, id: g.id.slice(0, 16), have: h.have, need: h.need, why: h.why });
  }
  return { ok: false, tried, why: `no version of ${name} has a drawable committee in this census (newest ${of[0].version}: ${tried[0] && tried[0].why})` };
}

/**
 * A PINNED VERSION (DUTY_*_PLUGIN / _NEXT_PLUGIN, an override now): kept only when it IS the newest drawable one. Older - or newer than
 * any the census can draw - it is refused and the newest posted instead, `loud` so the journal says so. With no newest known (the seats
 * or the census unread) the pin stands, also loudly.
 */
export function pinVerdict({ pinId, picked, catalog }) {
  const pin = pinId ? String(pinId).toLowerCase() : null;
  if (!picked || !picked.ok) return pin ? { use: 'pin', loud: true, why: `no newest version known (${picked ? picked.why : 'unread'}): the pinned ${pin.slice(0, 16)} is posted` }
    : { use: 'none', loud: true, why: `no newest version known (${picked ? picked.why : 'unread'}) and no pin` };
  if (!pin || pin === picked.pick.id) return { use: 'pick', loud: false };
  const p = catalog && catalog.get(pin);
  const v = p ? `version ${p.version}` : 'a version the seats do not list';
  return { use: 'pick', loud: true, why: `the pinned ${pin.slice(0, 16)} (${v}) is not the newest drawable version ${picked.pick.version} (${picked.pick.id.slice(0, 16)}): refused, the newest is posted` };
}

/** One core of a manifest's: the one `want` names (hash or prefix), else the one `prefer` names, else the only one. */
export function pickCore(cores, want = '', prefer = '') {
  const hashes = (cores || []).map((c) => (typeof c.hash === 'string' ? c.hash : toHex(c.hash)).toLowerCase());
  for (const w of [want, prefer].map((x) => String(x || '').toLowerCase()).filter(Boolean)) {
    const got = hashes.filter((h) => h.startsWith(w));
    if (got.length === 1) return { ok: true, hash: got[0], index: hashes.indexOf(got[0]) };
  }
  if (hashes.length === 1) return { ok: true, hash: hashes[0], index: 0 };
  return { ok: false, why: `the manifest names ${hashes.length} cores (${hashes.map((h) => h.slice(0, 8)).join(', ')}) and none chosen${want ? ` - ${String(want).slice(0, 8)} is not one` : ''}` };
}

/**
 * A VERSION'S ROUND FIELDS FROM ITS MANIFEST AS THE SEATS HOLD IT, so no plugin file has to be placed for a new version: Up/Down (a
 * market) its game and zero core/config, its period and market terms; Rock Paper Scissors its core and that core's first config, its
 * minimum score, and `base`'s ticks; Tick Tock its game and core. `fromHex` turns a hash into bytes.
 */
export function dutyFieldsOf(game, entry, { core = '', preferCore = '', base = {}, fromHex }) {
  const m = entry.manifest, gameId = fromHex(entry.id), ZERO = new Uint8Array(32);
  if (game === 'updown') {
    if (!(Number(m.roundPeriodMs) > 0) || !m.marketTerms) return { ok: false, why: `${entry.name} ${entry.version} is no market (no period or terms)` };
    return { ok: true, fields: { gameId, simCoreHash: ZERO, configHash: ZERO, minScore: 0 }, periodMs: Number(m.roundPeriodMs), marketTerms: m.marketTerms, manifest: m };
  }
  const c = pickCore(m.cores, core, preferCore);
  if (!c.ok) return { ok: false, why: `${entry.name} ${entry.version}: ${c.why}` };
  if (game === 'rps') {
    const configs = (m.cores[c.index].configs || []).map((x) => (typeof x === 'string' ? x : toHex(x)));
    if (!configs.length) return { ok: false, why: `${entry.name} ${entry.version}: its core ${c.hash.slice(0, 8)} names no config` };
    return { ok: true, fields: { ...base, gameId, simCoreHash: fromHex(c.hash), configHash: fromHex(configs[0]), minScore: Number(m.minScore) }, manifest: m };
  }
  // AND ITS CORE'S CONFIGS (kanban #3380): a Next Block day names its template's config, and one its core does not run - the built-in zero -
  // is replaced by the core's first (duty-poster.js dayConfigOf)
  if (game === 'nextblock') return { ok: true, fields: { gameId, simCoreHash: fromHex(c.hash) }, configs: (m.cores[c.index].configs || []).map((x) => (typeof x === 'string' ? x : toHex(x)).toLowerCase()), manifest: m };
  return { ok: false, why: `no duty fields for ${game}` };
}

/**
 * DOES THE CORE A SERIES NAMES RUN THE CONFIG IT NAMES (kanban #3380): the hosting seat writes a round only when its core lists that config
 * (27A.7.5 "not selectable for it"); a template (a series' contract fields: gameId, simCoreHash, configHash) is checked against the manifests
 * of `catalog` (catalogOf). A market (zero core) or a game or core the catalog does not hold is not judged here: { ok: true, known: false }.
 * -> { ok: true, known } | { ok: false, known: true, why }
 */
export function configRunByCore(t, catalog) {
  const hex = (x) => (x instanceof Uint8Array ? toHex(x) : String(x || '')).toLowerCase();
  if (!t || !catalog) return { ok: true, known: false };
  const core = hex(t.simCoreHash), cfg = hex(t.configHash);
  if (!/^[0-9a-f]{64}$/.test(core) || /^0+$/.test(core)) return { ok: true, known: false };
  const entry = catalog.get(hex(t.gameId));
  const c = entry && entry.manifest && (entry.manifest.cores || []).find((x) => hex(x.hash) === core);
  if (!c) return { ok: true, known: false };
  const configs = (c.configs || []).map(hex);
  if (configs.includes(cfg)) return { ok: true, known: true };
  return { ok: false, known: true, why: `its core ${core.slice(0, 8)} (${entry.name} ${entry.version}) runs config ${configs.map((x) => x.slice(0, 8)).join(', ') || '(none)'}, not ${cfg.slice(0, 16)}: every seat refuses it` };
}

/**
 * DOES A SERIES' TEMPLATE FIT ITS GAME'S MANIFEST AS THE SEATS CHECK IT (kanban #3380, manifest.js roundFitsManifest - the check a seat's writer
 * runs before it opens a round: core, config, protocol, min_score, rank curve, run length). 11-23: a Next Block grid at config 2170f250 was
 * still refused by every seat, "min_score 0 is below game nextblock's 1" - the built-in template's. A game the catalog does not hold is not
 * judged. -> { ok: true, known } | { ok: false, known: true, why }
 */
export function templateFitsManifest(t, catalog, fits) {
  const hex = (x) => (x instanceof Uint8Array ? toHex(x) : String(x || '')).toLowerCase();
  if (!t || !catalog || typeof fits !== 'function') return { ok: true, known: false };
  const entry = catalog.get(hex(t.gameId));
  if (!entry || !entry.manifest) return { ok: true, known: false };
  let r; try { r = fits(t, entry.manifest, fromHexLocal(hex(t.gameId))); } catch (e) { r = { ok: false, why: e.message }; }
  return r && r.ok ? { ok: true, known: true } : { ok: false, known: true, why: `${entry.name} ${entry.version}: ${(r && r.why) || 'does not fit'} - every seat refuses it` };
}
const fromHexLocal = (h) => Uint8Array.from(Buffer.from(h, 'hex'));

/** The block hashes (display order, as getblockhash prints them) of a seat's GET /headers - 80-byte headers end to end. */
export function headerHashes(bytes, blockHashOf) {
  const out = new Set();
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  for (let i = 0; i + 80 <= b.length; i += 80) out.add(toHex(Uint8Array.from(blockHashOf(b.subarray(i, i + 80))).reverse()));
  return out;
}

/**
 * DO THE SEATS' CHAINS HOLD THIS BLOCK (kanban #689 b, 10-26: our nodes sat on their own branch; a census there is no census anywhere
 * else): `answers` one per seat asked - a Set of its block hashes, or null when it did not answer. A majority of those that answered, and
 * at least `minAnswers` answering.
 */
export function chainAgreement({ hash, answers, minAnswers = 3 }) {
  const read = (answers || []).filter((a) => a instanceof Set && a.size);
  const agree = read.filter((a) => a.has(String(hash).toLowerCase())).length;
  const of = read.length, unread = (answers || []).length - of;
  if (of < minAnswers) return { ok: false, agree, of, unread, why: `only ${of} seat(s) answered with their chain (${minAnswers} needed)` };
  if (agree * 2 <= of) return { ok: false, agree, of, unread, why: `block ${String(hash).slice(0, 16)} is on the chain of ${agree} of ${of} seats: a branch the seats do not follow` };
  return { ok: true, agree, of, unread };
}

/**
 * ONE POSTING'S STATE (kanban #689 c), from what was read:
 *   censusOnChain  this node's block at the census height is still the one the posting named (false: the chain left that branch)
 *   seatsAgree     chainAgreement's answer for that block, or null (not asked)
 *   pubHeight      the publication's block, or null;  beaconAt  the beacon block (first median past committee time), or null;  tip
 *   draw           { drawn, undrawn, of, why } - the seats' GET /rounds rows of the posting's game in its day, or null (not asked)
 *   postedAtMs     when its series were first posted to the seats (the grace before an undrawn posting is dead; null: posted before
 *                  this was kept, no grace)
 *   conflicted     the wallet's word that a transaction in a block spends what the publication spends (confirmations < 0): it is never mined
 * -> { state: 'dead' | 'drawable' | 'pending', stage, why }
 */
export function postingVerdict({ conflicted = false, censusOnChain = true, seatsAgree = null, pubHeight = null, beaconAt = null, tip, draw = null, postedAtMs = null, nowMs, depth = DUTY_BEACON_DEPTH, graceMs = DUTY_DRAW_GRACE_MS }) {
  // CONFLICTED (kanban #689, measured 2026-10-26: three emergency grids on the change of a replaced publication waited for hours as
  // "unconfirmed"): dead at once, so the day's emergency grid is not held back by a posting that can never be mined
  if (conflicted && pubHeight === null) return { state: 'dead', stage: 'publication', why: 'a transaction in a block spends what the publication spends: it is never mined' };
  if (censusOnChain === false) return { state: 'dead', stage: 'census', why: 'the chain left the branch its census was taken on' };
  if (seatsAgree && !seatsAgree.ok && seatsAgree.of >= 3) return { state: 'dead', stage: 'census', why: seatsAgree.why };
  if (beaconAt !== null && (pubHeight === null || pubHeight >= beaconAt))
    return { state: 'dead', stage: 'publication', why: pubHeight === null ? `its beacon block ${beaconAt} came while the publication was unconfirmed` : `published at ${pubHeight}, at or above its beacon block ${beaconAt}` };
  if (pubHeight === null) return { state: 'pending', stage: 'unconfirmed', why: 'the publication is not in a block yet' };
  if (beaconAt === null) return { state: 'pending', stage: 'published', why: `published at ${pubHeight}; no beacon yet` };
  const deep = tip - beaconAt + 1;
  if (deep < depth) return { state: 'pending', stage: 'beacon', why: `beacon ${beaconAt} is ${deep} of ${depth} deep` };
  // DRAWABLE BY THE CHAIN (kanban #4421, ruled 2026-12-05): published below its beacon, census held, beacon deep - its committees can be
  // computed. The seats list a grid only GRID_HORIZON_MS (3 h) ahead, so their lists say nothing at the 4 h mark; listing is checked later
  if (!draw || !draw.of) return { state: 'pending', stage: 'seats', chainDrawable: true, why: `drawable by the chain (published at ${pubHeight}, beacon ${beaconAt} ${deep} deep); no seat lists its rounds yet` };
  if (draw.drawn * 2 > draw.of) return { state: 'drawable', stage: 'drawn', why: `drawn on ${draw.drawn} of ${draw.of} seats` };
  if (draw.undrawn * 2 > draw.of && (postedAtMs === null || nowMs - postedAtMs > graceMs))
    return { state: 'dead', stage: 'draw', why: `not drawn on ${draw.undrawn} of ${draw.of} seats: ${draw.why || 'no committee'}` };
  return { state: 'pending', stage: 'seats', why: `drawn on ${draw.drawn} of ${draw.of} seats so far` };
}

/**
 * THE GRID THAT NAMES THE DAY'S VERSION (kanban #7678), of `grids` [{ gameId, kind: GRID, height | null }]: a primary before a backup before an emergency
 * grid (an emergency grid of a newer version beside the day's own does not make it the day's), then the earliest block. null: no grid of the day.
 */
export const GRID = Object.freeze({ PRIMARY: 0, BACKUP: 1, EMERGENCY: 2 });
export function dayGrid(grids) {
  const at = (g) => (Number.isInteger(g.height) ? g.height : Infinity);
  return [...(grids || [])].sort((a, b) => a.kind - b.kind || (at(a) === at(b) ? 0 : at(a) - at(b)))[0] || null;
}

/** May this node pay for one more emergency or upgrade grid of a day: `kept` its own of that day, [{ diedAtMs | null }] -> null, or { limit, why }. */
export function paidStop(kept, nowMs) {
  if (kept.length >= DUTY_DAY_PAID_MAX) return { limit: true, why: `this node paid for ${kept.length} emergency and upgrade grids of the day already, the most it does` };
  const untilMs = Math.max(0, ...kept.map((k) => Number(k.diedAtMs) || 0)) + DUTY_AFTER_DEATH_MS;
  return nowMs < untilMs ? { limit: false, why: `until ${new Date(untilMs).toISOString()}: its last grid of the day died` } : null;
}

/** A day's state from its postings' verdicts: drawable when one is, dead when every one is (or there is none), else pending. */
export function dayVerdict(verdicts) {
  const v = verdicts || [];
  if (v.some((x) => x.state === 'drawable')) return { state: 'drawable' };
  if (!v.length) return { state: 'none', why: 'nothing posted for it' };
  if (v.every((x) => x.state === 'dead')) return { state: 'dead', why: v.map((x) => x.why).join('; ') };
  // DRAWABLE BY THE CHAIN, NOT YET LISTED (kanban #4421): the earliest first start of those postings is the late listing check's mark
  const chain = v.filter((x) => x.state === 'pending' && x.chainDrawable);
  if (chain.length) {
    const starts = chain.map((x) => Number(x.firstStartMs)).filter(Number.isFinite);
    return { state: 'pending', chainDrawable: true, ...(starts.length ? { firstStartMs: Math.min(...starts) } : {}), why: chain[0].why };
  }
  return { state: 'pending', why: (v.find((x) => x.state === 'pending') || {}).why };
}

/**
 * IS AN EMERGENCY GRID DUE FOR THIS DAY (2026-10-25, the owner's standing rule: a day without playable rounds gets one per game as soon
 * as possible; kanban #689 c): the day has not ended, no emergency grid of it is in flight, fewer than `max` were posted, and either every
 * posting of it is dead, or nothing was posted while the duty's own hours for it are over, or it is not drawable `drawableByMs` before it
 * starts (or while it runs) - or, when a posting is still on its way (`pendingCommitteeMs`, its committee time), DUTY_DRAW_ALLOW_MS after
 * that committee time, if that is later. `listing` (seatsListing, kanban #7678): seats
 * still reading their chain since `sinceMs` are asked again for DUTY_READING_MS before a day drawable by the chain counts as listed by none.
 */
export function emergencyDue({ nowMs, day, verdict, emergencies = 0, inFlight = false, postedAny = true, dutyOverMs = null, listing = null,
  drawableByMs = DUTY_DRAWABLE_BY_MS, pendingCommitteeMs = null, max = DUTY_EMERGENCY_MAX, confirmedAny = true, confirmedByMs = DUTY_CONFIRMED_BY_MS }) {
  // A POSTING STILL ON ITS WAY GETS ITS BEACON 6 DEEP AND ITS DRAW FIRST (DUTY_DRAW_ALLOW_MS after its committee time): a day posted at the
  // old 6 h lead is drawn ~21:00Z, after the 20:00Z mark - an emergency grid then would run beside it, not instead of it
  const byMs = Math.max(day.startMs - drawableByMs, pendingCommitteeMs === null ? -Infinity : pendingCommitteeMs + DUTY_DRAW_ALLOW_MS);
  if (nowMs >= day.endMs) return { due: false, why: 'the day is over' };
  if (inFlight) return { due: false, why: 'an emergency grid of it is on its way' };
  if (emergencies >= max) return { due: false, why: `${emergencies} emergency grids were posted for it already` };
  if (verdict.state === 'drawable') return { due: false };
  // SEATS THAT READ THEIR CHAIN AGAIN SAY NOTHING (kanban #7703): after a replaced block all of them do, and a running day whose posting is older than the
  // blocks the duty reads was "nothing posted" or "dead" - a second grid was paid for beside it. They list its rounds, so there is a grid
  const reading = !!listing && listing.state === LISTING.READING && nowMs < listing.sinceMs + DUTY_READING_MS;
  if (reading && !verdict.chainDrawable) return { due: false, why: listing.why };
  if (verdict.state === 'dead') return { due: true, why: `every posting is dead: ${verdict.why}` };
  if (!postedAny && dutyOverMs !== null && nowMs >= dutyOverMs) return { due: true, why: 'nothing was posted for it in the duty\'s hours' };
  // DRAWABLE BY THE CHAIN (kanban #4421, ruled 2026-12-05): no emergency at the 4 h mark, whatever the seats list yet - but a day whose first
  // rounds no seat lists DUTY_LISTED_BY_MS (1 h) before its first start (inside the 3 h listing horizon) is dead then: a series no seat took
  if (verdict.chainDrawable) {
    const firstStartMs = Number.isFinite(Number(verdict.firstStartMs)) ? Number(verdict.firstStartMs) : day.startMs;
    if (nowMs >= firstStartMs - DUTY_LISTED_BY_MS) {
      if (reading) return { due: false, why: listing.why };
      return { due: true, why: `drawable by the chain, but no seat lists its first rounds by ${new Date(firstStartMs - DUTY_LISTED_BY_MS).toISOString()}${listing ? ` (${listing.why})` : ''}` };
    }
    return { due: false, why: verdict.why };
  }
  // AND NO CONFIRMED ROUNDS 8 H BEFORE IT (16:00 UTC the day before, kanban #775): a posting still unconfirmed, or another node's marker whose
  // rounds no seat lists, does not hold the emergency grid back any longer
  if (!confirmedAny && nowMs >= day.startMs - confirmedByMs) return { due: true, why: `no confirmed rounds of it by ${new Date(day.startMs - confirmedByMs).toISOString()}` };
  if (nowMs >= byMs) return { due: true, why: `not drawable by ${new Date(byMs).toISOString()}: ${verdict.why || verdict.state}` };
  return { due: false };
}

/**
 * THE EMERGENCY GRID'S TIMES: committee `committeeLeadMs` past the tip's median (ms); first start at least `seedWaitMs` after it (its beacon
 * 6 deep, the seats seat it), at least a minute from now and not before the day, on the day's period grid; its rounds to the day's end.
 */
export function emergencyPlan({ nowMs, mtpMs, day, shape, committeeLeadMs = DUTY_EMERGENCY_COMMITTEE_LEAD_MS, seedWaitMs = DUTY_SEED_WAIT_MS }) {
  const p = shape.periodMs;
  const committeeMs = Math.floor(mtpMs + committeeLeadMs) + 500;
  const earliest = Math.max(committeeMs + Math.max(45 * 60000, seedWaitMs) + 1000, nowMs + 60000, day.startMs);
  const firstStartMs = day.startMs + Math.ceil((earliest - day.startMs) / p) * p;
  const slots = Math.floor((day.endMs - firstStartMs) / p);
  if (slots < 1) return { ok: false, why: `no round fits between ${new Date(firstStartMs).toISOString()} and the day's end` };
  return { ok: true, committeeMs, firstStartMs, firstCloseMs: firstStartMs + shape.entryAfterStartMs, slots, lostMs: firstStartMs - day.startMs };
}

/**
 * A TESTNET4 LATE DAY'S TIMES (kanban #4911, owner decision 2026-12-14 ~10:55Z; day-round.js lateDayFits): one day round for what is left of the UTC
 * day starting at `dayStartMs`, posted once by the operator's word (ARENA_DUTY_LATE_DAY, lateDaySetting). The committee time is the tip's median
 * plus `committeeAfterMtpMs` (the publication confirmed in a block below its beacon); the start a whole hour, at least `minLeadMs` from now and
 * at least max(the grid's 45 min, `seedWaitMs`) after the committee time - the beacon is some `committeeAfterMtpMs` of blocks away and 6 deep an
 * hour after it, so the committee is drawn and holds the level before start + 3,600 s (VOID). `hour` (0..23 UTC) names the start instead: taken
 * when it keeps the grid's 45 min after the committee time and is not past. The round ends at the day's end, so it lasts 1 h to 23 h.
 * -> { ok, committeeMs, firstStartMs, endMs, dayMs, slots: 1 } | { ok: false, why }
 */
export const LATE_DAY_COMMITTEE_AFTER_MTP_MS = 45 * 60000;
export const LATE_DAY_SEED_WAIT_MS = 90 * 60000;
export const LATE_DAY_MIN_LEAD_MS = 60 * 60000;
export function lateDayPlan({ nowMs, mtpMs, dayStartMs, hour = null, committeeAfterMtpMs = LATE_DAY_COMMITTEE_AFTER_MTP_MS, seedWaitMs = LATE_DAY_SEED_WAIT_MS,
  minLeadMs = LATE_DAY_MIN_LEAD_MS }) {
  const D = 86400000, iso = (ms) => new Date(ms).toISOString();
  if (!Number.isSafeInteger(dayStartMs) || dayStartMs % D !== 0) return { ok: false, why: 'a late day names a UTC day (its 00:00)' };
  const endMs = dayStartMs + D;
  if (!(Number(nowMs) >= dayStartMs)) return { ok: false, why: `${iso(dayStartMs).slice(0, 10)} has not begun: a late day is posted on its own day` };
  if (!(Number(mtpMs) > 0)) return { ok: false, why: 'the tip\'s median time is not known' };
  const committeeMs = Math.floor(Number(mtpMs) + committeeAfterMtpMs) + 500;
  const gridMin = committeeMs + Number(GRID_SERIES_LEAD_MIN_MS) + 1000;
  let firstStartMs = Math.ceil(Math.max(Number(nowMs) + minLeadMs, committeeMs + Math.max(Number(GRID_SERIES_LEAD_MIN_MS) + 1000, seedWaitMs)) / HOUR) * HOUR;
  if (hour !== null && hour !== undefined) {
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return { ok: false, why: `a late day's start hour is 0 to 23 (UTC), not ${hour}` };
    const named = dayStartMs + hour * HOUR;
    if (named < gridMin || named <= Number(nowMs)) return { ok: false, why: `a late day starting ${iso(named)} leaves its grid less than 45 min after its committee time ${iso(committeeMs)}: the earliest is ${iso(Math.ceil(gridMin / HOUR) * HOUR)}` };
    firstStartMs = named;
    // A NAMED START TAKES THE LATEST COMMITTEE TIME IT ALLOWS (2026-12-15 03:4xZ: MTP ran 2 h ahead and a committee at MTP + 45 min left the
    // posting under an hour of blocks to confirm in - it died twice): the grid's lead and the seed wait before the named start, never earlier
    // than MTP + committeeAfterMtpMs
    const latest = named - Math.max(Number(GRID_SERIES_LEAD_MIN_MS) + 1000, seedWaitMs);
    if (latest > committeeMs) return { ok: true, committeeMs: latest, firstStartMs, endMs, dayMs: endMs - firstStartMs, slots: 1 };
  }
  if (endMs - firstStartMs < HOUR) return { ok: false, why: `no whole hour is left of ${iso(dayStartMs).slice(0, 10)} after ${iso(firstStartMs)}` };
  return { ok: true, committeeMs, firstStartMs, endMs, dayMs: endMs - firstStartMs, slots: 1 };
}
/**
 * ARENA_DUTY_LATE_DAY (kanban #4911): "<family>:<YYYY-MM-DD>[:<HH>]" - the day family (its game name, e.g. orange-pill-run, or the duty's key)
 * whose late day the day's duty posts once on that UTC day, testnet4 only. -> null (unset) | { ok, name, dayStartMs, hour } | { ok: false, why }
 */
export function lateDaySetting(raw, networkId) {
  const v = String(raw || '').trim();
  if (!v) return null;
  const m = /^([a-z0-9][a-z0-9-]*):(\d{4}-\d{2}-\d{2})(?::(\d{1,2}))?$/i.exec(v);
  if (!m) return { ok: false, why: `ARENA_DUTY_LATE_DAY=${v} is not <game>:<YYYY-MM-DD>[:<HH>]` };
  let net = null; try { net = networkOf(networkId); } catch { net = null; }
  if (net !== 'testnet4') return { ok: false, why: `ARENA_DUTY_LATE_DAY: a late day is testnet4's only, this network is ${net || 'unknown'}` };
  const dayStartMs = Date.parse(`${m[2]}T00:00:00Z`);
  if (!Number.isFinite(dayStartMs)) return { ok: false, why: `ARENA_DUTY_LATE_DAY: ${m[2]} is no day` };
  return { ok: true, name: m[1].toLowerCase(), dayStartMs, hour: m[3] === undefined ? null : Number(m[3]) };
}
/**
 * ARENA_DUTY_LATE_DAY_DEAD (kanban #5856, the live switch of 12-19): "[<game>:]<YYYY-MM-DD>" - the operator names the day round of that UTC day dead
 * (unseated at its start), so the day's late day (ARENA_DUTY_LATE_DAY) is posted though a day round of it still counts as playable. Testnet4 only,
 * as the late day. -> null (unset) | { ok, name (null: every family), dayStartMs } | { ok: false, why }
 */
export function lateDayDeadSetting(raw, networkId) {
  const v = String(raw || '').trim();
  if (!v) return null;
  const m = /^(?:([a-z0-9][a-z0-9-]*):)?(\d{4}-\d{2}-\d{2})$/i.exec(v);
  if (!m) return { ok: false, why: `ARENA_DUTY_LATE_DAY_DEAD=${v} is not [<game>:]<YYYY-MM-DD>` };
  let net = null; try { net = networkOf(networkId); } catch { net = null; }
  if (net !== 'testnet4') return { ok: false, why: `ARENA_DUTY_LATE_DAY_DEAD: a late day is testnet4's only, this network is ${net || 'unknown'}` };
  const dayStartMs = Date.parse(`${m[2]}T00:00:00Z`);
  if (!Number.isFinite(dayStartMs)) return { ok: false, why: `ARENA_DUTY_LATE_DAY_DEAD: ${m[2]} is no day` };
  return { ok: true, name: m[1] ? m[1].toLowerCase() : null, dayStartMs };
}
/** Does family `f` (templateFamilies' { name }, keyed `key`) answer to a late-day setting's name: its key, or its game name with spaces as dashes. */
export const lateDayNames = (setting, key, f) => !!setting && !!f && (String(key).toLowerCase() === setting.name
  || String(f.name || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-') === setting.name);

/**
 * A TESTNET4 UPGRADE DAY (kanban #5131, owner 2026-12-15 ~21:10Z: "Es soll ab morgen spielbar sein, fixe das jetzt" - the 12-16 RPS and Up/Down
 * days were posted at 00:06Z at v17 / v29, v18 / v30 reached the seats at 21:04Z, and an old version's healthy day is neither dead nor undrawable,
 * so no emergency grid came). ARENA_DUTY_UPGRADE_DAY: "<game>:<YYYY-MM-DD>" - the app (its duty key, e.g. rps, or its name, e.g.
 * rock-paper-scissors) whose primary duty posts ONE emergency grid of that UTC day at the newest version the census draws, testnet4 only.
 * -> null (unset) | { ok, name, dayStartMs } | { ok: false, why }
 */
export function upgradeDaySetting(raw, networkId) {
  const v = String(raw || '').trim();
  if (!v) return null;
  const m = /^([a-z0-9][a-z0-9-]*):(\d{4}-\d{2}-\d{2})$/i.exec(v);
  if (!m) return { ok: false, why: `ARENA_DUTY_UPGRADE_DAY=${v} is not <game>:<YYYY-MM-DD>` };
  let net = null; try { net = networkOf(networkId); } catch { net = null; }
  if (net !== 'testnet4') return { ok: false, why: `ARENA_DUTY_UPGRADE_DAY: an upgrade day is testnet4's only, this network is ${net || 'unknown'}` };
  const dayStartMs = Date.parse(`${m[2]}T00:00:00Z`);
  if (!Number.isFinite(dayStartMs)) return { ok: false, why: `ARENA_DUTY_UPGRADE_DAY: ${m[2]} is no day` };
  return { ok: true, name: m[1].toLowerCase(), dayStartMs };
}
/** Does the duty `key` (rps, updown, a family's key) of the app named `name` answer to an upgrade-day setting: its key, or its name with spaces as dashes. */
export const upgradeDayNames = (setting, key, name) => !!setting && !!setting.ok && (String(key).toLowerCase() === setting.name
  || String(name || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-') === setting.name);
/** At most this many upgrade grids of one day from one duty: the first, and one more only when the first died. */
export const UPGRADE_DAY_TRIES = 2;
/**
 * IS THE NAMED DAY'S UPGRADE GRID DUE (kanban #5131): the day has not ended; the newest version is known (`newestIds`) and not drawn on the
 * seats (`newestDrawn`); at least one live (not dead) posting of the day is held and NONE of them is of the newest version (`postings`:
 * [{ gameId, dead }] - this duty's kept ones and the other nodes' counted markers; a posting whose game is not known counts as an older one);
 * no live upgrade of this duty's (`upgrades` the ones it kept, dead or not - posted once, again only when that one died, at most
 * UPGRADE_DAY_TRIES); no emergency grid on its way. The day's emergency grids that are alive do not count (kanban #7581, 2026-12-24: three of them kept the
 * day named by the operator from its newest version): its own tries bound it, and what the node pays for a day (DUTY_DAY_PAID_MAX). -> { due, why }
 */
export function upgradeDayDue({ nowMs, day, newestIds, newestDrawn = false, postings = [], inFlight = false, upgrades = 0, liveUpgrade = false, tries = UPGRADE_DAY_TRIES }) {
  if (nowMs >= day.endMs) return { due: false, why: 'the day is over' };
  if (!newestIds || !newestIds.size) return { due: false, why: 'the newest version is not known' };
  if (liveUpgrade) return { due: false, why: 'its upgrade grid is posted' };
  if (upgrades >= (Number.isInteger(tries) && tries > 0 ? tries : UPGRADE_DAY_TRIES)) return { due: false, why: `${upgrades} upgrade grids were posted for it already` };
  if (newestDrawn) return { due: false, why: 'the newest version\'s rounds of it are drawn on the seats' };
  const live = (postings || []).filter((p) => p && !p.dead);
  if (!live.length) return { due: false, why: 'no live posting of it: the day\'s own duty and its emergency grid post it' };
  if (live.some((p) => p.gameId && newestIds.has(String(p.gameId).toLowerCase()))) return { due: false, why: 'a posting of it at the newest version is held' };
  if (inFlight) return { due: false, why: 'an emergency grid of it is on its way' };
  return { due: true, why: `every live posting of it (${live.length}) is of an older version than the newest` };
}

/** The day's post due from this machine: the duty order's rank, capped at `cap` - no more than `cap` hours into the day. */
// `clock` (kanban #3990): a day round's duty clock (dayClockOf); absent, the UTC day's as it stands
export function dayDueCapped({ nowMs, slot, rank, posted, cap = DUTY_DAY_RANK_CAP, clock = null }) {
  if (!Number.isInteger(rank) || rank < 0 || posted) return false;
  const c = clock || UTC_CLOCK;
  return Number(nowMs) >= dayDueFromMs(slot, rank, cap, clock) && Number(nowMs) < slot * c.dayMs + c.postByMs;   // not after 12:00Z (#742)
}
// PAST THE CAP, ONE STEP PER RANK INSIDE THE CAP'S HOUR (kanban #788, measured 2026-10-29 02:00-02:01Z: every node ranked 2 or more was due at
// 02:00Z at once, and four seats published the 10-30 Up/Down day in the same minute - four fees, four grids every seat holds): rank cap + k is
// due DUTY_PAST_CAP_STEP_MS x k into that hour, never later than one step before its end - still posted by cap + 1 hours whatever the rank.
// A pass runs every minute and reads the mempool first, so the first node in that hour that posts is seen by the next before its step.
export const DUTY_PAST_CAP_STEP_MS = 3 * 60000;
export function dayDueFromMs(slot, rank, cap = DUTY_DAY_RANK_CAP, clock = null) {
  const c = clock || UTC_CLOCK, at = slot * c.dayMs;
  if (rank <= cap) return at + rank * c.fallbackMs;
  return at + cap * c.fallbackMs + Math.min((rank - cap) * c.pastCapStepMs, c.fallbackMs - c.pastCapStepMs);
}

// AFTER A HELD POSTING WAS GIVEN UP at `letGoMs` (kanban #6108; absent: none was): a node's own posting of that day waits rank steps from that
// moment - rank 0 none, never more than one hour less one step - beside the day's rule, which still holds. THE STEP IS FITTED INTO WHAT IS LEFT
// before the day's last posting (12:00Z of `slot`): the time left less 2 min over `cap`, the order's last rank, never longer than the day's step, not under 60 s
export function letGoStepOver({ nowMs, letGoMs, rank, clock = null, slot, cap = DUTY_DAY_RANK_CAP }) {
  if (letGoMs === undefined) return true;
  const c = clock || UTC_CLOCK;
  const left = slot * c.dayMs + c.postByMs - letGoMs - 2 * 60000;
  const step = Math.min(c.pastCapStepMs, Math.max(60000, left / cap));
  return Number(nowMs) >= letGoMs + Math.min(rank * step, c.fallbackMs - c.pastCapStepMs);
}

// THE EMERGENCY GRID'S WAIT FROM WHEN IT IS DUE, PER RANK (kanban #3338, feedback #388): the duty node at once, the next ranks 20 min apart
// up to the cap, then one DUTY_PAST_CAP_STEP_MS step per rank. It was min(rank, cap) x 20 min, so every rank past the cap was due in the
// same minute: on 2026-11-22 the nodes ranked 7, 20 and 30 posted three nextblock emergency grids in one block (162694). A pass reads the
// mempool first, so the first that posts is seen (in flight) by the next before its step.
export function emergencyWaitMs(rank, cap = DUTY_DAY_RANK_CAP) {
  const r = Math.max(Number.isInteger(rank) ? rank : 0, 0);
  return r <= cap ? r * 20 * 60000 : cap * 20 * 60000 + (r - cap) * DUTY_PAST_CAP_STEP_MS;
}

/** The day `slot` posts and its explicit timeline (kanban #689 d). */
export function dayTimeline(slot, { committeeLeadMs = DUTY_DAY_COMMITTEE_LEAD_MS, cap = DUTY_DAY_RANK_CAP, drawableByMs = DUTY_DRAWABLE_BY_MS } = {}) {
  const { startMs, endMs } = targetDay(slot);
  return { slot, postFromMs: dayStartMs(slot), postByMs: dayStartMs(slot) + (cap + 1) * HOUR, committeeMs: startMs - committeeLeadMs,
    drawableByMs: startMs - drawableByMs, startMs, endMs };
}

/** The seats' GET /rounds rows of one game inside [fromMs, toMs): how many seats list one drawn, how many list them all undrawn. */
/** The seats a round needs drawn per role before it can be seated (§5A.7: 5 of 7). */
export const DUTY_SEAT_THRESHOLD = 5;

// A ROUND DRAWN SHORT IS NOT DRAWN (measured 2026-10-27: the 10-27 Up/Down v24 grid drew 3 nodes per role - the only ones whose
// advertisement named v24 - so no round could ever be seated, and the duty called the day "drawable" and posted no emergency grid): a round
// counts as drawn only when each role drew at least `need` nodes (the seating threshold, 5 of 7), read from its drawnCount; a seat that does
// not say drawnCount is taken at its word as before
const drawnEnough = (r, need) => {
  const c = r && r.committee;
  if (!c || !c.drawn) return false;
  const n = c.drawnCount;
  if (!n || typeof n !== 'object') return true;
  return Math.min(Number(n.game ?? 0), Number(n.settlement ?? 0)) >= need;
};

// DRAWN IS NOT SEATED (kanban #727, 2026-10-27: every Up/Down v23 round of the day drew 9 nodes, 7-9 of them stopped test nodes still
// bonded - no round was ever seated, and the day counted as drawable, so no emergency grid came): a round whose seating has closed
// (within UNSEATED_AT_MS of its start, or past it, at the time the seat listed it: GET /rounds nowMs) and that no role seated is a round of a day that is not drawable on this seat
export const UNSEATED_AT_MS = 60000;
const seatedNone = (r) => r && r.committee && r.committee.seated && r.committee.seated.game === false && r.committee.seated.settlement === false;
// A SEAT STILL READING ITS VIEW (after a reorg, a restart) says nothing either way: "no chain view", "view ... pending"
const viewPending = (rows) => !rows.some((r) => r.committee && r.committee.drawn) && rows.every((r) => /no chain view|view .*pending/i.test(String((r.committee || {}).why || '')));
// A SEAT'S ROWS BY GAME, once per answer read (kanban #7678: a pass walked all rows, up to 8,000 a seat, for each version and day): the answer's own
// array is the key, so its index goes with it. An answer is not changed after it was read
const rowsOfAnswer = new WeakMap();
const rowsByGame = (rounds) => {
  let by = rowsOfAnswer.get(rounds);
  if (by) return by;
  by = new Map();
  for (const r of rounds) {
    if (!r || !r.game) continue;
    const id = String(r.game.id).toLowerCase(), atMs = Date.parse(r.startTime);
    const row = { r, atMs, openMs: Math.max(atMs, Number(r.entryCloseMs) || 0) };
    if (by.has(id)) by.get(id).push(row); else by.set(id, [row]);
  }
  rowsOfAnswer.set(rounds, by);
  return by;
};
const gameRows = (l, id) => rowsByGame(l.rounds).get(id) || [];
// `openAtMs` (kanban #6654): only the rounds still to start, or open for entry, at that time - Rock Paper Scissors takes entries 80 s past its start, and a
// seat asked for the next round of a series names the one running
const inWindow = (fromMs, toMs, openAtMs = null) => ({ atMs, openMs }) => atMs >= fromMs && atMs < toMs && (openAtMs === null || openMs >= openAtMs);
const listsAny = (l, id, fromMs, toMs, openAtMs) => gameRows(l, id).some(inWindow(fromMs, toMs, openAtMs));

/**
 * WHY NO SEAT LISTS THE ROUNDS OF `gameIds` IN [fromMs, toMs) (kanban #7678: "drawn on 0 of 0 seats" was read as "no seat lists them", whatever the
 * reason), asked when drawCount's `of` is 0 for each game - so a seat that has rows of them still reads its chain. UNLISTED: at least `minSeats`
 * answered, read their chain and list none; READING: too few did, one still reads; SILENT: too few answered. -> { state, asked, answered, reading, why }
 */
export const LISTING = Object.freeze({ UNLISTED: 'unlisted', READING: 'reading', SILENT: 'silent' });
export function seatsListing(listings, { gameIds, fromMs, toMs, minSeats, openAtMs = null }) {
  const ids = [...gameIds].map((x) => String(x).toLowerCase());
  const asked = (listings || []).length;
  let answered = 0, reading = 0;
  for (const l of listings || []) {
    if (!l || !Array.isArray(l.rounds)) continue;
    answered++;
    if (ids.some((id) => listsAny(l, id, fromMs, toMs, openAtMs))) reading++;
  }
  const none = answered - reading, of = { asked, answered, reading };
  if (none >= minSeats) return { state: LISTING.UNLISTED, ...of, why: `${answered} of ${asked} seats answered, none lists its rounds${reading ? `, ${reading} still reading their chain` : ''}` };
  if (reading) return { state: LISTING.READING, ...of, why: `${answered} of ${asked} seats answered, ${reading} still reading their chain` };
  return { state: LISTING.SILENT, ...of, why: answered ? `only ${answered} of ${asked} seats answered (${minSeats} needed)` : `no seat answered (0 of ${asked})` };
}

/** The game of `gameIds` (oldest version first) that more than half of the seats that answered list a round of in [fromMs, toMs), drawn or not; or null. */
export function listedGame(listings, { gameIds, fromMs, toMs, openAtMs = null }) {
  const seats = new Map([...gameIds].map((x) => [String(x).toLowerCase(), 0]));
  let answered = 0;
  for (const l of listings || []) {
    if (!l || !Array.isArray(l.rounds)) continue;
    answered++;
    for (const [id, n] of seats) if (listsAny(l, id, fromMs, toMs, openAtMs)) seats.set(id, n + 1);
  }
  let best = { id: null, seats: 0 };
  for (const [id, n] of seats) if (n > best.seats) best = { id, seats: n };
  return best.seats * 2 > answered ? best.id : null;
}

export function drawCount(listings, { gameId, fromMs, toMs, need = DUTY_SEAT_THRESHOLD, nowMs = null, openAtMs = null }) {
  let drawn = 0, undrawn = 0, of = 0, why = '';
  const id = String(gameId).toLowerCase();
  for (const l of listings || []) {
    if (!l || !Array.isArray(l.rounds)) continue;
    const rows = gameRows(l, id).filter(inWindow(fromMs, toMs, openAtMs)).map((x) => x.r);
    if (!rows.length || viewPending(rows)) continue;
    of++;
    const at = Number(l.nowMs) || nowMs;
    const closedUnseated = !at ? [] : rows.filter((r) => seatedNone(r) && drawnEnough(r, need) && Date.parse(r.startTime) - at <= UNSEATED_AT_MS);
    if (closedUnseated.length && !rows.some((r) => r.committee && r.committee.seated && (r.committee.seated.game || r.committee.seated.settlement))) {
      undrawn++;
      why = why || `drawn but not seated: round ${String(closedUnseated[0].id || '').slice(0, 8)} drew ${need}+ nodes and none of its roles was seated by its start`;
    } else if (rows.some((r) => drawnEnough(r, need))) drawn++;
    else {
      undrawn++;
      const short = rows.find((r) => r.committee && r.committee.drawn && r.committee.drawnCount);
      why = why || (short ? `drawn short: ${Math.min(Number(short.committee.drawnCount.game ?? 0), Number(short.committee.drawnCount.settlement ?? 0))} nodes a role, ${need} needed to seat`
        : String((rows[0].committee || {}).why || '').slice(0, 160));
    }
  }
  return { drawn, undrawn, of, why };
}

/** The status line a day of a game gets in the journal (kanban #689 e), one JSON object. */
export function statusLine({ item, day, verdict, postings = [], emergency = null }) {
  return { dutyStatus: item, day: new Date(day.startMs).toISOString().slice(0, 10), state: verdict.state, why: verdict.why || undefined,
    postings: postings.map((p) => ({ txid: String(p.txid || '').slice(0, 16), version: p.version ?? null, game: String(p.gameId || '').slice(0, 16), emergency: !!p.emergency,
      ...(p.versionWhy ? { versionWhy: p.versionWhy } : {}), firstStart: p.firstStartMs ? new Date(Number(p.firstStartMs)).toISOString() : null, state: p.verdict.state, stage: p.verdict.stage, why: p.verdict.why })),
    ...(emergency ? { emergency } : {}) };
}

export { DUTY_DAY_MS };
