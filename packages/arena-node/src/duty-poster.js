// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE NODE POSTS THE ROUNDS ITSELF (kanban #702, 2026-10-26: "The round runners must be an integrated part of the node. Who decides what
 * round is posted today? There is something in the spec"). The spec's duty (multiplayer_p2p.md §5A.5, arena-protocol/src/duty.js) names one
 * node a day to post the next day's rounds of every app in every federation, and the next node an hour later if it did not. Until now six
 * runner processes did it, started by hand from operator wallets. Here every node runs it, every minute, on what it already has:
 *
 *   ITS CHAIN     the last DUTY_VIEW_BLOCKS blocks of its own bitcoind (the day's anchor, the markers, publications, beacons)
 *   ITS CENSUS    the census at the day's anchor as every node derives it (main.js ballot.censusEntriesAt): the duty order is the same on
 *                 every node, and anyone can check it
 *   ITS SEATS     the census's other nodes (their advertised addresses): the catalog of apps (GET /games), their chains (GET /headers),
 *                 their rounds (GET /rounds); its own seat for its federations' records (GET /federations)
 *   ITS WALLET    Bitcoin Core's wallet on the same bitcoind (arena.conf duty_wallet, else the only wallet loaded) - confirmed coins first,
 *                 at duty_fee_rate (2 sat/vB), raised to at most duty_max_fee_rate (8 sat/vB) near the committee time
 *   ITS KEY       every grid it posts names this node's key as its creator and signs each series id with it (2026.0.3 creator), so
 *                 who posted a day is read from the series' own lines - and the publication fee is paid back to it from the series
 *
 * A node that cannot pay - no wallet, a wallet with no confirmed coins, a chain read through Electrum - says so in its log and on GET /duty
 * and posts nothing: the day falls to the next node an hour later (duty.js dayPostDue). arena.conf duty_post: auto (the default: on while the
 * wallet holds confirmed coins), on, off.
 */
import { START_DEADLINE_TICKS, OBJECTION_WINDOW_MS, OBJECTION_WINDOW_H2H_MS, OBJECTION_WINDOW_H2H_REGTEST_MS, SUPPORTED_PROTOCOL_VERSIONS, SCORE_SCALE, TWO_ZERO_VERSION, TWO_ZERO_CAPITAL_BPS, HOSTING_VERSION, networkOf, HELD_FIXES_VERSION, objectionWindowAllowed } from '../../arena-protocol/src/constants.js';   // #1399, #1486; 42: #5109
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';   // #1399
import { join } from 'node:path';
import { appendFileSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { schnorr } from './schnorr.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeManifest, gameIdOf, roundFitsManifest, isHeadToHead } from '../../arena-protocol/src/manifest.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
// kanban #3090/#3093
import { peerEndpointRefusal } from './address-book.js';
import { daySlotOf, targetDay, dayStartMs, DUTY_FALLBACK_MS, DUTY_BACKUP_AFTER_MS, DUTY_BACKUP_RANK_CAP, DUTY_PROOF_RANKS, familyItemBase, legacyAppOf, DUTY_PROOF_APP_DEVS } from '../../arena-protocol/src/duty.js';
import { DUTY_KIND } from '../../arena-protocol/src/manifest-info.js';
import { seriesId, seriesRound, isGridSeries } from '../../arena-protocol/src/series.js';
import { protocolMostOf, mostOfGame } from './game-protocol-most.js';   // kanban #5937: one top for the duty and the floor; #4911: a day round its game version cannot speak is not playable
import { takesNewRounds } from '../../arena-protocol/src/known-federations.js';
import { unknownGuardiansRefusal } from './known-guardians.js';   // kanban #8030
// kanban #3218
import { configForNewRound } from '../../arena-protocol/src/ballot-chain.js';
import { inForceCensusContract, versionOfCensus } from './in-force-read.js';
import { createGridBase, createDayDuty, DUTY_APPS, dutyFeeRates } from './duty-day.js';
import { buildGrid, publishGridTx, announceGrid, postSeriesLine } from './grid-build.js';
import * as guard from './duty-guard.js';
import { dropsAbsent } from '../../arena-protocol/src/presence.js';
import { jsonUpTo, textUpTo, PEER_LISTING_BYTES, PEER_PACKAGE_BYTES } from './peer-read.js';   // kanban #1723
import { parseSeriesLine } from './series-line.js';   // kanban #4035
import { seriesCreatorStands } from '../../arena-protocol/src/creator.js';   // kanban #4035

export const DUTY_EVERY_MS = 60000;
export const DUTY_VIEW_BLOCKS = 400;
const sats = (btc) => Math.round(Number(btc) * 1e8);

/**
 * THE FEDERATIONS A DAY NAMES NOW (kanban #502/#549): `feds` (hex) as the seats' signed records list them - a DRAINING (or CRITICAL while
 * draining) one that names an OPEN successor is posted as that successor. -> { feds, moved: [{ from, to, why }] }
 */
export function successorsOf(feds, list) {
  const rec = new Map((list || []).map((x) => [String(x.federation).toLowerCase(), x]));
  const out = [], moved = [];
  for (const f of feds) {
    const x = rec.get(f), succ = x && x.successor ? String(x.successor).toLowerCase() : null;
    const to = x && ['DRAINING', 'CRITICAL'].includes(x.status) && succ && rec.get(succ) && rec.get(succ).status === 'OPEN' ? succ : f;
    if (to !== f) moved.push({ from: f.slice(0, 16), to: to.slice(0, 16), why: `${f.slice(0, 8)} is ${x.status}` });
    if (!out.includes(to)) out.push(to);
  }
  return { feds: out, moved };
}

/**
 * THE FEDERATIONS A NODE POSTS IN, from its seat's signed records (`list`): `named` (arena.conf duty_federations) when given; else the ones
 * the network's last days were posted in (`played`, the federations of the grid series this node holds of the duty's apps) - #702, measured
 * on seat 4 2026-10-26: its records list four OPEN federations, two of them throwaway test federations (T2 9919a571, e2f42eea) no day was
 * ever posted in - and only while no such series is held, every OPEN one. A draining (or critical) one is posted as its OPEN successor.
 */
export function planFederations(list, { named = [], played = [] } = {}) {
  const rec = new Map((list || []).filter((x) => x && /^[0-9a-f]{64}$/i.test(String(x.federation))).map((x) => [String(x.federation).toLowerCase(), x]));
  const base = named.length ? named : played.length ? played : [...rec.values()].filter((x) => x.status === 'OPEN').map((x) => String(x.federation).toLowerCase());
  return successorsOf(base.map((f) => String(f).toLowerCase()).filter((f) => rec.has(f)), list).feds.filter((f) => rec.get(f) && rec.get(f).status === 'OPEN');
}

/** arena.conf duty_post (ARENA_DUTY_POST): auto | on | off - anything else is auto, said. */
export function dutySetting(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (['on', '1', 'yes', 'true'].includes(v)) return 'on';
  if (['off', '0', 'no', 'false'].includes(v)) return 'off';
  return 'auto';
}

/**
 * CAN THIS NODE PAY, FROM WHAT ITS WALLET SAID: `listed` the wallets loaded (listwallets) or the error, `named` arena.conf duty_wallet,
 * `unspent` the wallet's listunspent or the error. -> { canPay, wallet, confirmedSats, why }
 */
export function walletVerdict({ listed, named = '', unspent = null }) {
  if (listed instanceof Error) {
    const m = listed.message;
    if (/Electrum mode/i.test(m)) return { canPay: false, wallet: null, confirmedSats: null, why: 'this node reads its chain through Electrum: it has no Bitcoin Core wallet to pay a posting from' };
    if (/Method not found|-32601/i.test(m)) return { canPay: false, wallet: null, confirmedSats: null, why: 'this node\'s Bitcoin Core runs without a wallet (disablewallet)' };
    return { canPay: false, wallet: null, confirmedSats: null, why: `the wallet could not be read: ${m.slice(0, 160)}` };
  }
  const wallets = (listed || []).map(String);
  const wallet = named || (wallets.length === 1 ? wallets[0] : null);
  if (!wallet) return { canPay: false, wallet: null, confirmedSats: null, why: wallets.length ? `${wallets.length} wallets are loaded and none is named: set duty_wallet in arena.conf` : 'Bitcoin Core has no wallet loaded: create one and send it some coins' };
  if (named && wallets.length && !wallets.includes(named)) return { canPay: false, wallet, confirmedSats: null, why: `the wallet "${named}" (duty_wallet) is not loaded in Bitcoin Core` };
  if (unspent instanceof Error) return { canPay: false, wallet, confirmedSats: null, why: `the wallet "${wallet}" could not be read: ${unspent.message.slice(0, 160)}` };
  const confirmedSats = (unspent || []).filter((c) => c.spendable !== false && Number(c.confirmations) > 0).reduce((s, c) => s + sats(c.amount), 0);
  if (!(confirmedSats > 0)) return { canPay: false, wallet, confirmedSats, why: `the wallet "${wallet}" holds no confirmed coins` };
  return { canPay: true, wallet, confirmedSats, why: null };
}

// THE FIELDS A DAY'S TEMPLATE CARRIES OVER FROM THE LAST ONE THIS NODE HOLDS OF THE SAME APP - the network's shape of a round (its stake,
// committee size, bond floor, windows, relays) - and nothing that names a particular series (its census, times, creator, rules, root)
const CARRIED = ['protocolVersion', 'networkId', 'configHash', 'simCoreHash', 'objectionWindowMs', 'custody', 'stakeExpiryBlocks', 'slashMinimumServed',
  'slashRemainder', 'censusConfirmations', 'randomnessRule', 'publicationRelays', 'gameVerifySlots', 'settlementSlots', 'stakeMsat', 'bondMinSats',
  'blockTicks', 'exposureReference', 'corridorHalfWidth', 'spawnFreeRadius', 'timeFloor', 'timeCeil', 'minScore', 'rankNumerator', 'rankDenominator',
  'nodes', 'startDeadlineTicks', 'gameId'];
// AND THE SHAPE A NODE THAT HOLDS NONE STARTS FROM: testnet4's as the duty posted it on 2026-10-26 (seat 31221's held templates)
export const DUTY_TEMPLATE = Object.freeze({ protocolVersion: 3, configHash: new Uint8Array(32), simCoreHash: new Uint8Array(32), objectionWindowMs: 600000n,
  custody: 'FEDERATION', stakeExpiryBlocks: 144, slashMinimumServed: 20, slashRemainder: 'SPLIT', censusConfirmations: 6, randomnessRule: 'bitcoin-block-hash',
  publicationRelays: [], gameVerifySlots: 7, settlementSlots: 7, stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000,
  corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [] });
// AN RPS ROUND'S TIMING (kanban #2864, the owner 2026-11-15: "8s runden und dann 5-10s aufdecken"): a head-to-head round has no run, and its end - the
// reveal deadline and the earliest settlement - is its entry close + 2 x startDeadlineTicks + blockTicks (first-mark.js roundEndMs): 600 + 2 x 300 ticks
// was 20 s after the close; 301 + 2 x 150 is 10.015 s, just over the protocol's least head-to-head reveal window (manifest.js H2H_REVEAL_MIN_MS, which
// round.js holds a round to: 300 + 2 x 150 would be 9,998 ms and refused). No core is asked
// 901 + 2 x 150 IS 20.012 s (kanban #6105): the seats take a move from 5 s after the close, so 10 s left 5 s for it, and a page that was away 6 s
// (a reload on a slow line) was signed as a no-show. Both moves in: decided at once, as before; the final time (window.js, counted from the round's end) and the
// decision over a move that never comes are 10 s later.
// (round.js: a head-to-head round's run length is not checked against a core). ARENA_RPS_BLOCK_TICKS / ARENA_RPS_START_TICKS change it.
// A NEXT BLOCK DAY'S MINIMUM SCORE WITH NO HELD DAY TO CARRY (kanban #3380): the spec's reference of 1 point (SCORE_SCALE, 1e-5 points - the 11-18
// day's 100000); the built-in 0 is below every Next Block manifest's minimum, and every seat refused the 11-23 grid for it
export const NEXTBLOCK_SHAPE = Object.freeze({ minScore: SCORE_SCALE });
export const RPS_TICKS = Object.freeze({ blockTicks: Number(process.env.ARENA_RPS_BLOCK_TICKS) || 901, startDeadlineTicks: Number(process.env.ARENA_RPS_START_TICKS) || 150 });

/**
 * THE PROTOCOL AN APP'S DAYS ARE RAISED TO (kanban #1486): ARENA_DUTY_PROTOCOL_<APP> (RPS, NEXTBLOCK, UPDOWN) names the lowest version this
 * node posts that app's days at - how a new version (27: the developers' and reserves' parts in the fee lock) starts for newly posted days
 * without a new app version. The template carries it on from the first such day, on every poster. A version this build cannot read is no floor.
 * -> { version: number | null, why: string | null }
 */
export function dutyProtocolFloor(env, game) {
  const raw = String((env || {})[`ARENA_DUTY_PROTOCOL_${String(game).toUpperCase()}`] || '').trim();
  if (!raw) return { version: null, why: null };
  const v = Number(raw);
  if (!Number.isInteger(v) || !SUPPORTED_PROTOCOL_VERSIONS.includes(v)) return { version: null, why: `ARENA_DUTY_PROTOCOL_${String(game).toUpperCase()}=${raw} is not a protocol version this build reads` };
  return { version: v, why: null };
}

/**
 * THE DUTY'S DRY RUN OF A BUILT GRID (kanban #5111): each series' first round put to `check(contract)` (the seat's client-reads.js check of its
 * game's pinned client; null: no answer, nothing held back). -> null when every series is readable, else { text, client, protocol, most, refused? } of
 * the first that is not: "client <hash8> cannot read protocol N (it reads up to M)", or for a refused client (kanban #6147) the check's own why -
 * the grid is not posted.
 */
export function gridClientRefusal(templates, check) {
  for (const tpl of templates || []) {
    let r0; try { r0 = seriesRound(tpl, 0); } catch { continue; }
    let r = null; try { r = check(r0); } catch { r = null; }
    if (r && r.ok === false) {
      const v = Number(r0.protocolVersion);
      return { text: r.refused ? r.why : `client ${String(r.client || '?').slice(0, 8)} cannot read protocol ${v}${Number.isInteger(r.most) ? ` (it reads up to ${r.most})` : ''}`, client: r.client || null, protocol: v, most: r.most ?? null, ...(r.refused ? { refused: true } : {}) };
    }
  }
  return null;
}

/** GET /duty's notPosted entry of a grid the dry run held back: everything gridClientRefusal says of the client goes with it. */
export const notPostedEntry = (atMs, game, { text, ...client }) => ({ atMs, game, why: text, ...client });

/**
 * THE RAISE TO THE VERSION IN FORCE, NEVER PAST THE GAME (kanban #4912; #4502 ruling 13892: a round is written at min(network, the version its game's
 * client speaks)): measured 2026-12-14, Orange Pill Run v2's day d1d716af and v3's late day 04a7a92e were raised to 41 with their pinned clients
 * speaking up to 40 (apps.lock protocolMost), and neither could be played. `written` the grid's version, `inForce` the seat's version in force at
 * its first round, `most` the game version's (game-protocol-most.js; null: none), `required` its manifest's floor.
 * -> { version, held }: held when the version in force was above the game's most and the grid stays at max(written, most)
 */
/** THE GAME'S MOST FOR THE CAP (kanban #5111, live 19:31Z: OPR v3's manifest names none, its client reads to 40): the lower of the manifest's /
 * apps.lock's (protocolMostOf) and the pinned client's (client-reads.js); either alone when the other is null. kanban #5937: the function is
 * game-protocol-most.js's, the one the seat's floor reads too (client-reads.js gameMostOf). */
export { mostOfGame };

/**
 * THE DAY'S PLAYABLE DAY ROUND AMONG THE SERIES HELD (kanban #4911/#4912, dayPlayableOf): `held` the seat's series templates, `ids` the family's game
 * ids (hex), `versionOf(t)` -> { version, most } of its game version, `seatingOf(t)` -> its first round's { drawn, seated: { game, settlement } } here
 * or null. A series of the family starting in the UTC day is playable unless its protocol is above its game's most (then listed `unplayable`), or
 * (kanban #5856, 12-19: OPR 35e2cb51 died unseated at 00:00Z and its protocol 40 kept the late day refused) its round passed its start drawn here
 * with no seating certificate for the game or the settlement role - not listed `unplayable` (that list lets a late posting count for no late day).
 * Unknown (no seating read, not drawn here, not begun) counts as playable, as before. -> { playable, why, unplayable }
 */
export function dayPlayableAmong({ held, ids, dayStartMs, nowMs, versionOf, seatingOf = () => null }) {
  const from = BigInt(dayStartMs), to = from + 86400000n;
  const unplayable = [], deadUnseated = [];
  let playable = null;
  for (const t of held || []) {
    if (!t || !t.gameId || !ids.has(toHex(t.gameId))) continue;
    const start = BigInt(t.startTimeMs);
    if (start < from || start >= to) continue;
    const { version = null, most = null } = versionOf(t) || {};
    let sid = null; try { sid = toHex(seriesId(t)); } catch { /* none */ }
    if (Number.isInteger(most) && Number(t.protocolVersion) > most) { if (sid) unplayable.push(sid); continue; }
    if (Number(nowMs) >= Number(t.startTimeMs)) {
      let k = null; try { k = seatingOf(t); } catch { k = null; }
      if (k && k.drawn && k.seated && !(k.seated.game && k.seated.settlement)) {
        const miss = ['game', 'settlement'].filter((r) => !k.seated[r]);
        deadUnseated.push(`series ${String(sid).slice(0, 16)}: its round started ${new Date(Number(t.startTimeMs)).toISOString()} unseated (no seating certificate for ${miss.join(' and ')})`);
        continue;
      }
    }
    playable = playable || { playable: true, why: `series ${String(sid).slice(0, 16)}: protocol ${t.protocolVersion}, ${version !== null ? `version ${version} speaks up to ${most ?? '?'}` : 'its version not in the catalog'}` };
  }
  return { ...(playable || { playable: false, ...(deadUnseated.length ? { why: deadUnseated.join('; ') } : {}) }), unplayable };
}

export function raiseToInForce({ written, inForce, most = null, required = 0 }) {
  const v = Number(written);
  if (!Number.isInteger(inForce) || inForce <= v) return { version: v, held: false };
  if (Number.isInteger(most) && most >= Number(required || 0) && inForce > most) return { version: Math.max(v, most), held: true };
  return { version: inForce, held: false };
}

/**
 * THE VERSION A GRID IS WRITTEN IN (kanban #1486): the day's template's, or the newest app version's requirement when higher, raised to the
 * floor only when the census at the floor can draw the app's committee (`drawableAt(version)` -> { ok, why }) - the census seats a round only
 * on nodes whose advertisement speaks its version, so a floor named before the adverts are deep posts the day at the old version, said loudly,
 * instead of a day nobody can be drawn for. -> { version, raised: boolean, why: string | null }
 */
// `most` (kanban #4502, ruling 13892): the highest version the game version speaks (game-protocol-most.js) - a ceiling over the version in force,
// the floor and 41; null: none
/**
 * A GRID NO SEAT CAN TAKE (kanban #6066, devnet 2026-12-22: two duties fell back to protocol 27 while 42 was in force, every seat refused the lines): written
 * below the version in force at its census height. A game whose client speaks less (`most`) is measured by that. `inForce` null: not known, not judged here.
 */
export const belowInForce = ({ version, inForce, most = null }) => Number.isInteger(inForce) && version < (Number.isInteger(most) ? Math.min(inForce, most) : inForce);
/**
 * THE VERSION IN FORCE IS NOT KNOWN HERE (kanban #6066, devnet 2026-12-22: 4 and 7 blocks after the last advert update two duties wrote a day at 40 while 42
 * was in force - they had no answer to compare with): the posting waits, at most FORCE_UNKNOWN_MS from the first such pass; then it goes out as before, so a
 * seat that never learns it does not leave a day without rounds. `since` the first pass without an answer, kept by the caller.
 */
export const FORCE_UNKNOWN_MS = 20 * 60000;
/** How long one pass waits for the census it reads the version in force from (kanban #6964); at its end nothing is posted and the next pass asks. */
export const FORCE_READ_MS = 90000;
export const forceStillUnknown = ({ asked, forceKnown, sinceMs, nowMs }) => !!asked && !Number.isInteger(forceKnown) && !(Number.isFinite(sinceMs) && nowMs - sinceMs >= FORCE_UNKNOWN_MS);
export async function gridProtocolOf({ templateVersion, required, floor, drawableAt, capitalAt = null, speaks: speaksAll = SUPPORTED_PROTOCOL_VERSIONS, inForce: inForceAll = null, most = null }) {
  const capped = Number.isInteger(most) && most >= Number(required || 0);
  const speaks = capped ? speaksAll.filter((v) => v <= most) : speaksAll;
  const inForce = capped && Number.isInteger(inForceAll) ? Math.min(inForceAll, most) : inForceAll;
  if (capped && Number.isInteger(floor) && floor > most) floor = most;
  // AT LEAST THE VERSION IN FORCE AT THE DAY'S CENSUS HEIGHT (kanban #4189, ruling #4393 2 and 4: "a duty poster republishes at the version in
  // force"): 2026-12-05 the 12-05 days were posted at 11 (Next Block) and 3 (Up/Down) with 33 in force, and every seat on the floor refused them
  // the template may be a newer version's (kanban #7678: an emergency grid is built at the day's own, older version): no higher than this one speaks
  const base = Math.max(capped ? Math.min(Number(templateVersion || 3), most) : Number(templateVersion || 3), Number(required || 0), Number.isInteger(inForce) ? inForce : 0);
  const want = Number.isInteger(floor) && floor > base ? floor : base;
  // 40 ONLY ON 80 % OF THE CAPITAL (kanban #3921, RULED 2026-11-28): a version of TWO_ZERO_VERSION or above is written only when the nodes
  // listing it meet every role's census minimum (drawableAt) AND hold TWO_ZERO_CAPITAL_BPS of the census's bonded capital (capitalAt(v) ->
  // { ok, bps, why }); otherwise the day keeps its own version (33/36 today), and a carried 40 template falls back to the highest below 40
  // that does both - nothing switches on a date. A version below 40 is raised to as before (drawable only).
  if (want >= TWO_ZERO_VERSION) {
    const tried = [];
    const fits = async (v) => {
      // kanban #6964: a census that cannot be judged says nothing about `v` - nothing below it is tried, the grid waits
      let d; try { d = await drawableAt(v); } catch (e) { if (e && e.unjudged) throw e; d = { ok: false, why: e.message }; }
      if (!(d && d.ok)) { tried.push(`protocol ${v}: its census draws no committee: ${(d && d.why) || 'not read'}`); return false; }
      let c; try { c = capitalAt ? await capitalAt(v) : { ok: false, why: 'the bonded capital listing it was not read' }; } catch (e) { if (e && e.unjudged) throw e; c = { ok: false, why: e.message }; }
      if (!(c && c.ok)) { tried.push(`protocol ${v}: ${(c && c.why) || 'its nodes hold under 80 % of the bonded capital'}`); return false; }
      return true;
    };
    // 41 THE SAME WAY (kanban #3982, §25B.6 "activated by census support"): a day of 40 is written at HOSTING_VERSION once the nodes listing 41
    // meet the census minimum and TWO_ZERO_CAPITAL_BPS of the capital - otherwise at 40 as before, and nothing of 41 is said. AND 42 (kanban
    // #5109, ruling 14897): a day of 40 or 41 is written at HELD_FIXES_VERSION the same way, tried first - the highest that fits (never past
    // the game's most: `speaks` is capped above)
    for (const up of [HELD_FIXES_VERSION, HOSTING_VERSION]) {
      if (!(want >= TWO_ZERO_VERSION && want < up && speaks.includes(up))) continue;
      const kept = tried.length;
      if (await fits(up)) return { version: up, raised: true, why: null };
      tried.length = kept;
    }
    if (await fits(want)) return { version: want, raised: want > base, why: null };
    const floorBelow = Number(required || 0);
    if (floorBelow >= TWO_ZERO_VERSION) return { version: want, raised: false, why: tried.join('; ') };
    // a day below 40 keeps its own version, as an undrawable floor always did; a carried 40 template takes the highest below 40 that fits
    if (base < TWO_ZERO_VERSION) return { version: base, raised: false, why: `protocol ${want} not written: ${tried.join('; ')}` };
    const below = [...new Set(speaks)].filter((v) => v < TWO_ZERO_VERSION && v >= Math.max(27, floorBelow)).sort((a, b) => b - a);
    for (const v of below) if (await fits(v)) return { version: v, raised: false, why: `protocol ${want} not written: ${tried.join('; ')}` };
    return { version: below.length ? below[below.length - 1] : base, raised: false, why: `protocol ${want} not written: ${tried.join('; ')}` };
  }
  if (!(Number.isInteger(floor) && floor > base)) return { version: base, raised: false, why: null };
  let d; try { d = await drawableAt(floor); } catch (e) { if (e && e.unjudged) throw e; d = { ok: false, why: e.message }; }
  if (d && d.ok) return { version: floor, raised: true, why: null };
  return { version: base, raised: false, why: `protocol ${floor} named, but its census draws no committee: ${(d && d.why) || 'not read'}` };
}

/**
 * WHICH OF THE DAYS NOT POSTED FOR WANT OF A JUDGED CENSUS OR VERSION IN FORCE GET /duty NAMES (kanban #6964): a record stands until the day has a grid
 * (the duty drops it) or is over - however long since this node's turn last came - and is said once it is UNJUDGED_SAID_MS old (a census after a
 * restart takes minutes and is no alert) or its day has begun. `records` the day duties' state().unjudged with their `game`.
 * -> entries of `notPosted`, which the health watcher alerts (#5114)
 */
export const UNJUDGED_SAID_MS = 30 * 60000;
export function unjudgedSaid(records, nowMs) {
  return (records || []).filter((r) => r && nowMs < r.endMs && (nowMs - r.sinceMs >= UNJUDGED_SAID_MS || nowMs >= r.targetMs))
    .map((r) => ({ atMs: r.atMs, game: r.game, why: `no grid of ${new Date(r.targetMs).toISOString().slice(0, 10)} since ${new Date(r.sinceMs).toISOString().slice(11, 16)}Z, ${r.why}` }));
}

/**
 * THE SHARE OF A CENSUS'S BONDED CAPITAL WHOSE NODES LIST VERSION `v` (kanban #3921): census `entries` (bondSats, advert.protocolVersions) of
 * one census height, read at a version every serving node speaks. -> { ok: bps >= TWO_ZERO_CAPITAL_BPS, bps, why }
 */
export function capitalListing(entries, v) {
  let all = 0n, listing = 0n;
  for (const e of entries || []) {
    const b = BigInt((e && e.bondSats) || 0); all += b;
    if (((e && e.advert && e.advert.protocolVersions) || []).includes(v)) listing += b;
  }
  const bps = all > 0n ? (listing * 10000n) / all : 0n;
  return { ok: all > 0n && bps >= TWO_ZERO_CAPITAL_BPS, bps: Number(bps),
    why: bps >= TWO_ZERO_CAPITAL_BPS ? null : `the nodes listing ${v} hold ${Number(bps) / 100} % of the census's bonded capital, under ${Number(TWO_ZERO_CAPITAL_BPS) / 100} %` };
}

/** How far ahead of now a held grid may start and still be read as what the network's days look like: a day is posted one day ahead. */
export const TEMPLATE_AHEAD_MS = 3 * 86400000;
/**
 * MAY A HELD GRID SPEAK FOR THE NETWORK (kanban #6183)? A series held here is not by that alone the network's: the duty reads a day's shape and
 * its federations only from a grid that starts within TEMPLATE_AHEAD_MS, names an objection window a round may have, and - with `creators` given - names one of them
 * as its creator (the creator's signature over the series was checked when its line was taken).
 */
export function templateStands(t, { creators = null, nowMs = Date.now() } = {}) {
  if (!t || !(Number(t.startTimeMs) <= Number(nowMs) + TEMPLATE_AHEAD_MS)) return false;
  if (t.objectionWindowMs !== undefined && !objectionWindowAllowed(t.objectionWindowMs)) return false;
  return !creators || (t.creatorPubkey instanceof Uint8Array && creators.has(toHex(t.creatorPubkey)));
}

/** A game's built-in shape: DUTY_TEMPLATE with what its family changes - every line of Next Block (`nextblock`, `nextblock-s1`) has its least score. */
export function builtInShape(game) {
  const family = String(game || '').replace(/-s\d+$/, '');
  return { ...DUTY_TEMPLATE, ...(family === 'rps' ? RPS_TICKS : {}), ...(family === 'nextblock' ? NEXTBLOCK_SHAPE : {}) };
}
// THE CARRIED FIELDS THAT ARE NO SHAPE BUT FOLLOW THE GAME (kanban #6183, #8455), each settled again after the template by openGrid: gameId and
// simCoreHash are the posted version's own; protocolVersion is only a start (gridProtocolOf: at least the version in force, at most the game's, 40 and
// above only with the census's capital); configHash of a foreign grid gives way to the core's first (openGrid), then to the ballot's.
const FOLLOWS_GAME = new Set(['protocolVersion', 'networkId', 'configHash', 'simCoreHash', 'gameId']);
const plain = (v) => (v instanceof Uint8Array ? toHex(v) : Array.isArray(v) ? JSON.stringify(v.map(plain)) : String(v));
/**
 * WHERE ANOTHER NODE'S GRID LEAVES THE SHAPE (kanban #6183 ruled 2026-12-25, #8455): the carried fields of `t` that equal neither the built-in
 * shape nor what the game's own manifest (`manifest`, signed by its developer) writes into this line of the day. [] = it may be a template.
 * publicationRelays are not judged: they are never carried from such a grid.
 */
export function shapeDiffers(t, game, manifest = null) {
  const shape = builtInShape(game), m = manifest || {}, more = {};
  const line = Array.isArray(m.duty) ? m.duty[Number((/-s(\d+)$/.exec(String(game)) || [0, 0])[1])] || {} : {};
  const h2h = !!manifest && isHeadToHead(manifest);
  more.startDeadlineTicks = [START_DEADLINE_TICKS, ...(h2h ? [RPS_TICKS.startDeadlineTicks] : [])];
  more.minScore = m.minScore === undefined ? [] : h2h || line.kind === DUTY_KIND.DAY ? [m.minScore] : [Math.max(Number(shape.minScore), Number(m.minScore))];
  more.blockTicks = [...(h2h ? [RPS_TICKS.blockTicks] : []), ...(Number(line.runTicks) > 0 ? [line.runTicks] : []), ...(Number(m.runTicksMax) > 0 ? [Math.min(shape.blockTicks, Number(m.runTicksMax))] : [])];
  more.stakeMsat = [...(line.stakesSat || []).map((k) => BigInt(k) * 1000n), ...(line.kind === DUTY_KIND.DAY ? [0n] : [])];
  more.objectionWindowMs = h2h ? [OBJECTION_WINDOW_H2H_MS, OBJECTION_WINDOW_H2H_REGTEST_MS] : [];
  for (const k of ['rankNumerator', 'rankDenominator']) more[k] = m[k] === undefined ? [] : [m[k]];
  return CARRIED.filter((k) => !FOLLOWS_GAME.has(k) && k !== 'publicationRelays' && t[k] !== undefined
    && ![...(shape[k] === undefined ? [] : [shape[k]]), ...(more[k] || [])].some((x) => plain(x) === plain(t[k])));
}

/**
 * THE DAY'S TEMPLATE FOR AN APP: the newest grid template this node holds whose game is a version of it (`family`, a Set of game ids hex),
 * its network's - else DUTY_TEMPLATE on `networkId`, its relays this node's own address. -> { contract, from: 'held' | 'built-in' }
 * WHOSE GRID THE SHAPE COMES FROM (kanban #6183): only a grid templateStands takes - `creators` (hex keys, null: any) who may have written it.
 * AND WHAT A FOREIGN ONE MAY SAY (kanban #8455): `trusted` (hex keys: this node, ARENA_DUTY_CREATORS) are carried whole; any other creator's grid only
 * while shapeDiffers finds nothing (`manifestOf(gameIdHex)`), never its relays - else the next held one, then the built-in shape. Without
 * `creators` every grid is trusted; with them and no `trusted`, none is. `foreign`: the template is another node's; `refused`: those passed over.
 */
export function dayTemplate({ held, family, networkId, game, ownRelay = null, relays = String(process.env.ARENA_PUBLICATION_RELAYS || '').split(',').filter(Boolean), fits = null, creators = null, trusted = creators ? new Set() : null, manifestOf = () => null, nowMs = Date.now() }) {
  const nid = toHex(networkId);
  // ONLY A DAY THE SEATS TAKE IS CARRIED ON (kanban #3380, `fits(t)`: its manifest takes it): a refused day copied by every later one refused them all
  // nor a free table of a game without a free line (kanban #5955): the legacy day takes its stake from the template it carries on
  const offered = (t) => t.stakeMsat === undefined || guard.offeredStakes(guard.DUTY_APP_NAMES[game], [t.stakeMsat]).length > 0;
  const mine = (held || []).filter((t) => t && isGridSeries(t) && t.networkId && toHex(t.networkId) === nid && t.gameId && family.has(toHex(t.gameId)) && templateStands(t, { creators, nowMs }) && (typeof fits !== 'function' || fits(t)) && offered(t))
    .sort((a, b) => Number(BigInt(b.startTimeMs) - BigInt(a.startTimeMs)));
  const refused = [], builtInRelays = relays.length ? relays : ownRelay ? [ownRelay] : [];
  for (const t of mine) {
    const foreign = !!trusted && !(t.creatorPubkey instanceof Uint8Array && trusted.has(toHex(t.creatorPubkey)));
    const differs = foreign ? shapeDiffers(t, game, manifestOf(toHex(t.gameId))) : [];
    if (differs.length) { refused.push({ creator: t.creatorPubkey instanceof Uint8Array ? toHex(t.creatorPubkey) : null, startTimeMs: Number(t.startTimeMs), differs }); continue; }
    const c = {};
    for (const k of CARRIED) if (t[k] !== undefined) c[k] = t[k];
    if (foreign) c.publicationRelays = builtInRelays;
    // ARENA_PUBLICATION_RELAYS (kanban #808): a held template carries the relays of the day it was posted for, and a machine's address outlives the machine
    if (relays.length) c.publicationRelays = relays;
    return { contract: c, from: 'held', foreign, refused };
  }
  return { contract: { ...builtInShape(game), networkId, publicationRelays: builtInRelays }, from: 'built-in', foreign: false, refused };
}

/**
 * THE CONFIG A DAY NAMES (kanban #3218, state audit #1489 sm1 census-1): the template carries the config of the last day it holds, and after
 * a config activation that is the one the ballot replaced - a day created at or after the activation naming it is refused by every seat
 * (ballot-chain.js configServesRound behind offerRefusal), and every later day copied it again, for good. A day names the config live at
 * its census height, by the rule round-2of2 uses (configForNewRound: a config the ballot never named stays as it was). `ballot` is the
 * seat's own ballot ({ history: its spans, siblings: the core's configs, pending }), null when the seat counts none. While a proposal that
 * would activate by the census height is undecided (pending), no config is known, and no day is posted rather than one the seats refuse.
 * -> { ok: true, configHash } | { ok: false, why }
 */
/**
 * THE CONFIG A DAY STARTS FROM (kanban #3380): the app's own field (RPS: its manifest's), else the template's - unless the day's core lists
 * its configs and the template's is none of them (the built-in template's zero, taken once no day of the app is held, and copied by every
 * later day: from 2026-11-21 every seat refused every Next Block day, "not the config 0000000000000000 that round names"); then the core's
 * first. `coreConfigs`: hex strings, or null when not known (kept as before).
 */
export function dayConfigOf({ fieldsConfig = null, templateConfig = null, coreConfigs = null }) {
  if (fieldsConfig) return fieldsConfig;
  if (!Array.isArray(coreConfigs) || !coreConfigs.length) return templateConfig;
  const have = templateConfig instanceof Uint8Array && templateConfig.length === 32 ? toHex(templateConfig) : null;
  if (have && coreConfigs.map((x) => String(x).toLowerCase()).includes(have)) return templateConfig;
  return fromHex(String(coreConfigs[0]));
}

export function dutyDayConfig({ configHash, height, ballot }) {
  if (!ballot) return { ok: true, configHash };
  if (ballot.pending) return { ok: false, why: `the ballot has not decided every proposal that activates by census height ${height}: the config live there is not known yet` };
  if (!(configHash instanceof Uint8Array) || configHash.length !== 32) return { ok: true, configHash };
  return { ok: true, configHash: configForNewRound({ wanted: configHash, height, history: ballot.history, siblings: ballot.siblings || null }) };
}

/**
 * WHO POSTED A DAY (kanban #702 addition, 2026-10-26: "In health also say who posted that round" - "Since its pre deterministic"): the
 * creator key of the series its marked transaction publishes (`templateOf(idHex)` the line this node holds), its rank in the day's duty
 * order (1-based), and whether a fallback node posted it. Null poster when this node holds none of its series.
 */
export function posterOf({ series, templateOf, order }) {
  let poster = null;
  for (const id of series || []) { const t = templateOf(id); if (t && t.creatorPubkey instanceof Uint8Array) { poster = toHex(t.creatorPubkey); break; } }
  const rank = poster ? order.findIndex((k) => toHex(k) === poster) : -1;
  return { poster, posterRank: rank >= 0 ? rank + 1 : null, fallback: rank > 0 };
}

/**
 * THE FAMILIES POSTED FROM THEIR MANIFESTS' DUTY TEMPLATES (§25A.4, kanban #3970): "The duty poster's game list is the listed games ... not
 * DUTY_APPS." From the catalog this node hosts (`catalog`, catalogOf's), every family - a game name under one developer key - one of whose
 * versions carries a duty template, one entry per shape: the legacy apps' (`legacy`: { app: { name, dev } }) shape 0 stays their own day
 * (`<app>`, item `<app>-day`: one posting a day, the absence proofs' items, at 40 or below as #3921 decides), their further shapes `<app>-s<i>`;
 * every other family `t-<name>-<dev 16 hex>` (and `-s<i>`). Whether a version is listed is read at the day's census (pickTemplateVersion).
 * -> Map key -> { name, dev, shapeIndex, item }
 */
export function templateFamilies(catalog, legacy = {}) {
  const out = new Map();
  const shapes = new Map();   // `${dev}|${name}` -> the most shapes any version names
  const kinds = new Map();    // `${dev}|${name}|${i}` -> the kind of shape i in the newest version naming it (kanban #3990: a DAY shape has its own clock)
  for (const g of [...(catalog || new Map()).values()].sort((a, b) => a.version - b.version)) {
    const n = g.manifest && Array.isArray(g.manifest.duty) ? g.manifest.duty.length : 0;
    if (!n) continue;
    const k = `${g.dev}|${g.name}`;
    shapes.set(k, Math.max(shapes.get(k) || 0, n));
    g.manifest.duty.forEach((d, i) => kinds.set(`${k}|${i}`, d && d.kind));
  }
  for (const [k, n] of shapes) {
    const [dev, name] = [k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)];
    const app = Object.keys(legacy).find((a) => legacy[a] && legacy[a].name === name && legacy[a].dev === dev);
    const base = app || familyItemBase(name, dev);   // duty.js: the absence proofs read the same names (kanban #3970, ruling 12041)
    for (let i = app ? 1 : 0; i < n; i++) {
      const key = i ? `${base}-s${i}` : base;
      out.set(key, { name, dev, shapeIndex: i, item: app ? `${app}-day-s${i}` : i ? `${base}-day-s${i}` : `${base}-day`, kind: kinds.get(`${k}|${i}`) });
    }
  }
  return out;
}

/**
 * ON-DEMAND TABLES ARE A DUTY TOO (§25A.4, kanban #3970): "POST /h2h-want is taken by every node; the node on duty for that slot (rank 1, then
 * the next rank after 30 s) publishes the table. No keeper answers it from one machine." Whether this node publishes one now for a table
 * family: `rank` its 0-based rank in today's duty order, `wantAtMs` the newest want of any version of the family any census seat said,
 * `covering` the on-demand series of the family known (announced or held: { announcedAtMs, lastCloseMs }), `lastOwnMs` when this node last
 * published one. -> { due, why }
 */
export const WANT_FRESH_MS = 3 * 60000;
export const WANT_RANK_STEP_MS = 30000;
export function wantDue({ nowMs, rank, wantAtMs, covering = [], lastOwnMs = 0, aheadMs, maxRank = DUTY_PROOF_RANKS }) {
  if (!(rank >= 0)) return { due: false, why: 'this node is not in today\'s duty order' };
  if (rank >= maxRank) return { due: false, why: `rank ${rank + 1}: only the first ${maxRank} of today's duty order answer a want` };
  if (!(wantAtMs > 0) || nowMs - wantAtMs > WANT_FRESH_MS) return { due: false, why: 'no want in the last 3 min' };
  if (nowMs - wantAtMs < rank * WANT_RANK_STEP_MS) return { due: false, why: `rank ${rank + 1} waits ${Math.ceil((rank * WANT_RANK_STEP_MS - (nowMs - wantAtMs)) / 1000)} s` };
  if (nowMs - lastOwnMs < WANT_FRESH_MS) return { due: false, why: 'this node published one for it within 3 min' };
  const after = covering.find((c) => Number(c.announcedAtMs) >= wantAtMs && Number(c.lastCloseMs) > nowMs);
  if (after) return { due: false, why: 'a table was published for this want already' };
  const ahead = covering.find((c) => Number(c.lastCloseMs) > nowMs + aheadMs);
  if (ahead) return { due: false, why: `an on-demand table already runs to ${new Date(Number(ahead.lastCloseMs)).toISOString()}` };
  return { due: true, why: null };
}

/**
 * A SERIES LINE READ FROM THE SEATS (kanban #4035, measured on the #4031 devnet 2026-11-29: rank 1 of the day stopped, rank 2 posted the day
 * at 20:02:37Z and announced it to every seat that was up; rank 1, restarted at 20:02:58Z, held neither the line (its seat takes a series
 * only once the view passes the publication's beacon) nor the announcement (it was down when it went out). Rank 2's marker read UNREAD, and
 * rank 1 posted the day a second time at 20:03:29Z: two day rounds for one day at all 7 seats). Whether a day is posted is read from the
 * chain and the seats, not from what this process remembers: a series id a marker publishes and this node holds no line of is asked of the
 * seats (GET /series-template?id=, which serves the lines announced there too). A line is believed only when it hashes to the id asked for
 * and carries its creator's signature over that id - what POST /expected checks - so a seat cannot make up a poster. A line found is kept;
 * one no seat has is asked again after `retryMs`. -> async (idHex) => { creator, gameId, firstCloseMs, lastCloseMs, slots, committeeTimeMs } | null
 */
export const PEER_LINE_RETRY_MS = 60000, PEER_LINE_SEATS = 8, PEER_LINE_BYTES = 256 * 1024;
export function peerSeriesInfoReader({ seatUrls, fetchFn = fetch, now = Date.now, retryMs = PEER_LINE_RETRY_MS, seats = PEER_LINE_SEATS, timeoutMs = 5000 }) {
  const kept = new Map();   // id -> { atMs, info }
  const infoOfLine = (line, id) => {
    let t; try { t = parseSeriesLine(String(line).trim()); } catch { return null; }
    try { if (toHex(seriesId(t)) !== id) return null; } catch { return null; }
    if (!(t.creatorPubkey instanceof Uint8Array)) return null;
    const cr = seriesCreatorStands(t, t.creatorSignature || null, { verify: (sg, m, k) => schnorr.verify(sg, m, k), seriesIdOf: seriesId });
    if (!cr.ok) return null;
    const count = Number(t.seriesCount || 1), period = t.seriesPeriodMs !== undefined && t.seriesPeriodMs !== null ? BigInt(t.seriesPeriodMs) : 0n;
    return { creator: toHex(t.creatorPubkey), gameId: t.gameId ? toHex(t.gameId) : null, firstCloseMs: Number(t.entryCloseMs),
      lastCloseMs: Number(BigInt(t.entryCloseMs) + BigInt(Math.max(0, count - 1)) * period), slots: count, committeeTimeMs: Number(t.committeeTimeMs) };
  };
  return async (idHex) => {
    const id = String(idHex || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(id)) return null;
    const k = kept.get(id);
    if (k && (k.info || now() - k.atMs < retryMs)) return k.info;
    let info = null;
    let urls = []; try { urls = (await seatUrls()) || []; } catch { urls = []; }
    for (const u of urls.slice(0, seats)) {
      try {
        const r = await fetchFn(`${u}/series-template?id=${id}`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!r || !r.ok) { r?.body?.cancel?.().catch(() => {}); continue; }
        const line = r.body === undefined && typeof r.text === 'function' ? await r.text() : await textUpTo(r, PEER_LINE_BYTES);
        if (line.length > PEER_LINE_BYTES) continue;
        info = infoOfLine(line, id);
        if (info) break;
      } catch { /* that seat says nothing */ }
    }
    kept.set(id, { atMs: now(), info });
    if (kept.size > 5000) kept.delete(kept.keys().next().value);
    return info;
  };
}

/**
 * THE ON-DEMAND TABLES THE OTHER SEATS WERE TOLD OF (kanban #4035): `listings` their GET /expected lists, `local` the series this seat holds as
 * announced, `order` today's duty order (keys). A series counts only once its line, read from the seats (`peerInfo`, peerSeriesInfoReader:
 * hash and creator signature checked), names a creator in that order and its last round is still ahead. Its announcement time is no seat's
 * word: its committee time less `leadMs`, the lead every want's table is published at. -> [{ series, gameId, slots, lastCloseMs, announcedAtMs }]
 */
export async function peerTablesOf({ listings = [], local = [], order = [], nowMs, peerInfo, leadMs, maxSlots, most = 64 }) {
  const inOrder = new Set((order || []).map((k) => (k instanceof Uint8Array ? toHex(k) : String(k).toLowerCase())));
  if (!inOrder.size) return [];
  const known = new Set((local || []).map((x) => String(x).toLowerCase()));
  const ids = new Set();
  for (const list of listings) for (const e of Array.isArray(list) ? list : []) {
    const id = String((e && e.series) || '').toLowerCase();
    if (/^[0-9a-f]{64}$/.test(id) && !known.has(id) && Number(e.lastCloseMs) > nowMs && Number(e.slots) <= maxSlots) ids.add(id);
  }
  const out = [];
  for (const id of [...ids].slice(0, most)) {
    let info = null; try { info = await peerInfo(id); } catch { info = null; }
    if (!info || !inOrder.has(String(info.creator).toLowerCase()) || !(info.lastCloseMs > nowMs) || !(info.slots <= maxSlots)) continue;
    out.push({ series: id, gameId: info.gameId, slots: info.slots, lastCloseMs: info.lastCloseMs, announcedAtMs: info.committeeTimeMs - leadMs, creator: info.creator });
  }
  return out;
}

/**
 * THE NODE'S ROUND POSTER. Handed in by main.js:
 *   call                      the node's bitcoind RPC;  walletCall(name) the same bitcoind's wallet RPC
 *   networkIdHex()            the chain's network id (hex), null while unknown
 *   censusEntriesAt(nid, h)   the census at a height as every node derives it (ballot)
 *   dutyCensus(contract)      the census a round contract is drawn from (root and entries), as the seats derive it
 *   chainBlocks(from, to)     the blocks over [from, to] (header, transactions), cached
 *   dir                       where its postings are kept (<store>.duty)
 *   env                       ARENA_DUTY_POST, ARENA_DUTY_WALLET, ARENA_DUTY_FEE_RATE, ARENA_DUTY_MAX_FEE_RATE, ARENA_DUTY_APPS,
 *                             ARENA_DUTY_ITEM_<APP>, ARENA_DUTY_PROTOCOL_<APP> (#1486), ARENA_FUNDED_ROUNDS_FILE, ARENA_DUTY_EMERGENCY,
 *                             ARENA_DUTY_LATE_DAY (#4911: <game>:<YYYY-MM-DD>[:<HH>], a testnet4 late day posted once),
 *                             ARENA_DUTY_LATE_DAY_DEAD (#5856: [<game>:]<YYYY-MM-DD>[,...], the operator names a late day's day round dead, testnet4),
 *                             ARENA_DUTY_UPGRADE_DAY (#5131: <game>:<YYYY-MM-DD>[,...], a testnet4 day posted once more at the newest version)
 *   nodeSecret                this node's identity secret: it signs the series it creates
 * and, once its seat listens, attach({ port, host, endpoint, heldTemplates, nameFunded, donationSetAt, nodeKey, lessAbsent, endpointOf, ballotFor, clientReads, seatingOf }) from server.js
 * (seatingOf(contract): the round's draw and seating certificates here, { drawn, seated: { game, settlement } }, kanban #5856)
 * (clientReads(contract): the seat's client-reads.js check of a round against its game's pinned client, kanban #5111)
 * (endpointOf: the seat's address book resolver, entry -> URL | null, kanban #3090/#3093; ballotFor(contract): the seat's ballot for a day's
 * config, dutyDayConfig, kanban #3218).
 */
export function createDutyPoster({ call, walletCall, networkIdHex, censusEntriesAt, dutyCensus, chainBlocks, dir, env = {}, nodeSecret,
  fetchFn = fetch, log = (l) => console.log(l), now = Date.now, everyMs = DUTY_EVERY_MS, forceReadMs = FORCE_READ_MS }) {
  const setting = dutySetting(env.ARENA_DUTY_POST);
  const { feeRate, maxFeeRate } = dutyFeeRates(env);   // 2 / 8 sat/vB unless set (kanban #4084)
  const apps = String(env.ARENA_DUTY_APPS || DUTY_APPS.join(',')).split(',').map((x) => x.trim()).filter((x) => DUTY_APPS.includes(x));
  // THE FAMILIES POSTED FROM THEIR TEMPLATES (kanban #3970), read with the catalog each pass; ARENA_DUTY_TEMPLATES=0 posts none of them
  const templatesOn = env.ARENA_DUTY_TEMPLATES !== '0';
  let fams = new Map();
  const nameOf = (game) => guard.DUTY_APP_NAMES[game] || (fams.get(game) || {}).name;
  const games = () => [...apps, ...fams.keys()];
  const say = (o) => log(`[duty] ${JSON.stringify({ at: new Date(now()).toISOString(), ...o })}`);
  let seat = null, timer = null, busy = false;
  let wallet = { canPay: false, wallet: null, confirmedSats: null, why: 'not read yet' };
  let lastError = null;
  const engines = new Map();
  let lastSeats = [];
  // kanban #5111: the seat's client check (attach clientReads(contract) -> { ok, why, client, most, game }), the grids it held back, and the held
  // postings it found unreadable (said once each)
  const notPosted = new Map();
  const unreadableSaid = new Set();
  const clientCheckOf = (contract) => {
    if (!seat || typeof seat.clientReads !== 'function') return null;
    try { return seat.clientReads(contract); } catch { return null; }
  };
  const clientDryRun = (tpls) => gridClientRefusal(tpls, clientCheckOf);
  // the most the game's pinned client reads (kanban #5111), asked with a hosted version so the seat reads the client's range; null: unknown
  const clientMostOf = (fields) => { const r = clientCheckOf({ ...fields, protocolVersion: HOSTING_VERSION }); return r && Number.isInteger(r.most) ? r.most : null; };
  /**
   * THE POSTINGS ALREADY MADE, READ AGAIN (kanban #5111): every series this seat holds that starts in [fromMs, toMs), its first round put to the
   * client check - so a day posted at committee time that its client cannot read is seen ~24 h before it starts, not at 00:00.
   * -> [{ series, game, version, startMs, protocol, ok, why, client, most }]
   */
  const clientCheckHeld = (fromMs, toMs) => {
    const out = [];
    if (!seat || typeof seat.heldTemplates !== 'function') return out;
    for (const t of seat.heldTemplates()) {
      if (!t || t.startTimeMs === undefined) continue;
      const start = Number(t.startTimeMs);
      if (!(start >= fromMs && start < toMs)) continue;
      let sid = null, r0 = null; try { sid = toHex(seriesId(t)); r0 = seriesRound(t, 0); } catch { continue; }
      const r = clientCheckOf(r0);
      if (!r) continue;
      out.push({ series: sid, game: r.game || null, version: r.version ?? null, startMs: String(start), protocol: Number(r0.protocolVersion), ok: r.ok !== false,
        ...(r.unknown ? { unknown: true } : {}), ...(r.refused ? { refused: true } : {}), why: r.why || null, client: r.client || null, most: r.most ?? null });
    }
    return out.sort((a, b) => Number(a.startMs) - Number(b.startMs));
  };
  const self = () => (seat ? `http://${seat.host === '0.0.0.0' ? '127.0.0.1' : seat.host}:${seat.port}` : null);
  const reach = (u) => String(u || '').replace(/^ws(s?):/, 'http$1:').replace(/(?<!\/)\/+$/, '');
  // A CENSUS NODE IS DIALED ONLY WHERE THE ADDRESS BOOK TAKES ITS ENDPOINT (kanban #3090/#3093, a gap in #2856/#3082): a bond committing a
  // loopback or private endpoint, or one with a path or a query that swallows the door, got this node's GET /games, POST /expected and
  // POST /series. The seat's addressBook.endpointOf (attach) decides; with no seat attached yet, only an advert endpoint
  // peerEndpointRefusal takes (local hosts on a regtest network or ARENA_LOCAL_SEATS=1). Null: not dialed, not named.
  const localNow = () => env.ARENA_LOCAL_SEATS === '1' || process.env.ARENA_LOCAL_SEATS === '1' || networkIdHex() === toHex(NETWORK_ID_REGTEST);
  const peerAt = (e) => {
    if (!e || !e.advert || !e.advert.endpoint) return null;
    if (seat && typeof seat.endpointOf === 'function') { let at; try { at = seat.endpointOf(e); } catch { at = null; } return at ? reach(at) : null; }
    return peerEndpointRefusal(e.advert.endpoint, { localOk: localNow() }) ? null : reach(e.advert.endpoint);
  };
  // read up to a bound (kanban #1723): /games at PEER_LISTING_BYTES, anything else at PEER_PACKAGE_BYTES
  const seatJson = async (url, ms = 15000, maxBytes = /\/games(\?|$)/.test(url) ? PEER_LISTING_BYTES : PEER_PACKAGE_BYTES) => {
    const r = await fetchFn(url, { signal: AbortSignal.timeout(ms) }); if (!r.ok) { r.body?.cancel().catch(() => {}); throw new Error(`${url}: ${r.status}`); }
    return jsonUpTo(r, maxBytes); };

  // THE WALLET'S WORD, read every look: listwallets, then the named (or only) wallet's confirmed coins
  const readWallet = async () => {
    let listed; try { listed = await call('listwallets', []); } catch (e) { listed = e; }
    const named = String(env.ARENA_DUTY_WALLET || '').trim();
    let pre = walletVerdict({ listed, named, unspent: [] });
    if (!pre.wallet || listed instanceof Error) return pre;
    let unspent; try { unspent = await walletCall(pre.wallet)('listunspent', [1, 9999999, [], false]); } catch (e) { unspent = e; }
    return walletVerdict({ listed, named, unspent });
  };
  const on = () => setting === 'on' || (setting === 'auto' && wallet.canPay);
  const canPay = async () => (wallet.canPay ? { ok: true } : { ok: false, why: setting === 'off' ? 'round posting is off (duty_post=off)' : wallet.why });

  // ITS CHAIN, the last DUTY_VIEW_BLOCKS blocks - read again only when the best block changes (a reorg reads the window afresh)
  let view = null, viewBest = null, viewBlocks = DUTY_VIEW_BLOCKS;
  // WIDER WHEN A DAY'S ANCHOR LIES BELOW THE WINDOW (duty-day.js orderOf), up to the census lookback
  const widen = () => { if (viewBlocks < 2016) { viewBlocks = Math.min(2016, viewBlocks * 2); viewBest = null; } };
  const chainView = async () => {
    const best = String(await call('getbestblockhash', []));
    if (view && best === viewBest) return view;
    const tip = Number(await call('getblockcount', []));
    const from = Math.max(0, tip - viewBlocks + 1);
    const got = await chainBlocks(from, tip);
    view = { blocks: got.blocks, firstHeight: from }; viewBest = best;
    return view;
  };
  // THE SEATS TO ASK: this node's own first, then every other node of the census with an address - the census at a height that moves every
  // 36 blocks (read once there and kept, not a new 2,016-block census at every block)
  let censusKeys = [];   // the keys of the census last read for the seats to ask (kanban #6183)
  const seatUrls = async () => {
    const own = self();
    try {
      const nid = networkIdHex(); const tip = Number(await call('getblockcount', [])) - 6;
      const entries = nid ? (await censusEntriesAt(nid, tip - (tip % 36))) || [] : [];
      const mine = seat && seat.nodeKey ? toHex(seat.nodeKey) : '';
      if (entries.length) censusKeys = entries.map((e) => toHex(e.pubkey));
      lastSeats = [...new Set(entries.filter((e) => toHex(e.pubkey) !== mine).map(peerAt).filter(Boolean))];   // kanban #3090/#3093
    } catch { /* the last list */ }
    return [...(own ? [own] : []), ...lastSeats];
  };
  // WHOSE GRID THE DUTY READS AS THE NETWORK'S (kanban #6183): this node, the creators the operator names, every node of the census
  const namedCreators = () => String(env.ARENA_DUTY_CREATORS || '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => /^[0-9a-f]{64}$/.test(x));
  const shapeCreators = async () => {
    await seatUrls();
    return new Set([...(seat && seat.nodeKey ? [toHex(seat.nodeKey)] : []), ...namedCreators(), ...censusKeys]);
  };
  // WHOSE GRIDS ARE CARRIED WHOLE (kanban #8455): this node's and the named creators'; a foreign grid passed over is said once
  const trustedCreators = () => new Set([...(seat && seat.nodeKey ? [toHex(seat.nodeKey)] : []), ...namedCreators()]);
  const shapeSaid = new Set();
  const sayRefused = (game, refused) => {
    for (const x of refused || []) {
      const k = `${game}|${x.creator}|${x.startTimeMs}`;
      if (shapeSaid.has(k) || shapeSaid.size >= 1000) continue;
      shapeSaid.add(k); say({ dutyDay: 'HELD GRID IS NO TEMPLATE', game, creator: String(x.creator).slice(0, 16), starts: new Date(x.startTimeMs).toISOString(), differs: x.differs });
    }
  };
  // WHO IS WHERE: a census node's address, for GET /duty's names
  const endpointOf = new Map();
  const remember = (entries) => { for (const e of entries || []) { const at = peerAt(e); if (at) endpointOf.set(toHex(e.pubkey), at); } };   // kanban #3090/#3093

  // THE APPS THIS NODE HOSTS, BY NAME: their developer keys (a version of an app is one under the same key) - from its own GET /games
  let devOf = {};
  const readDevs = async () => {
    const own = self(); if (!own) return;
    try {
      const cat = guard.catalogOf([await seatJson(`${own}/games`)], { decode: decodeManifest, idOf: gameIdOf });
      const out = {};
      // the app under its own developer key first (kanban #4582: a same-name clone listed first is not the app; duty.js DUTY_PROOF_APP_DEVS)
      for (const [game, name] of Object.entries(guard.DUTY_APP_NAMES)) {
        const same = [...cat.values()].filter((x) => x.name === name);
        const g = same.find((x) => (DUTY_PROOF_APP_DEVS[game] || []).includes(String(x.dev).toLowerCase())) || same[0];
        if (g) out[game] = g.dev;
      }
      // a legacy app this node posts (ARENA_DUTY_APPS) keeps its template's shape 0 as its own day; one it does not post is a family like any other,
      // and so is the name under any key but the app's own (kanban #4582: the absence proofs read `<app>-day-s<i>` for that key only)
      const legacy = Object.fromEntries(Object.entries(out).filter(([a, d]) => apps.includes(a) && legacyAppOf(guard.DUTY_APP_NAMES[a], d) === a)
        .map(([a, d]) => [a, { name: guard.DUTY_APP_NAMES[a], dev: d }]));
      fams = templatesOn ? templateFamilies(cat, legacy) : new Map();
      // a DAY shape's day (kanban #3990): the UTC day, or a regtest devnet's ARENA_DUTY_DAY_MS (dayClockOf refuses it anywhere else)
      for (const f of fams.values()) if (f.kind === DUTY_KIND.DAY) f.dayMs = Number(env.ARENA_DUTY_DAY_MS || guard.DUTY_DAY_MS);
      for (const [k, f] of fams) out[k] = f.dev;
      devOf = out;
    } catch { /* the last */ }
  };
  // THE DAY'S TEMPLATE AND THE CONTRACT A CENSUS IS READ WITH, per app (the game's own held shape)
  const familyOf = async (game, gb) => {
    const cat = (await gb.seatCatalog().catch(() => null)) || new Map();
    return new Set([...cat.values()].filter((g) => g.name === nameOf(game) && (!devOf[game] || g.dev === devOf[game])).map((g) => g.id));
  };
  // A TEMPLATE THE SEATS' MANIFESTS TAKE (kanban #3380): checked against the last catalog read (catalogKept), not judged without one
  let catalogKept = null;
  const fitsHeld = (t) => guard.templateFitsManifest(t, catalogKept, roundFitsManifest).ok;
  const templates = new Map();     // game -> { contract, from }
  const contractAt = (game, height) => ({ ...(templates.get(game) || dayTemplate({ held: [], family: new Set(), networkId: fromHex(networkIdHex()), game })).contract, censusHeight: height });
  // NO CENSUS IS NO VERDICT (kanban #6964): a read that failed, or a census this node has not judged yet (a hosting root, a ration, a reorg), is marked
  // `unjudged` - the grid waits for it. A census that was read and draws no committee is a verdict, said by hostsOf, not by this
  const censusFor = async (contract) => {
    const unread = (why) => Object.assign(new Error(`no census at ${contract.censusHeight}: ${why}`), { unjudged: true });
    let c; try { c = await dutyCensus(contract); } catch (e) { throw unread((e && e.message) || 'the read failed'); }
    if (!c || !c.ok) throw unread(c ? c.why : 'not read');
    return c;
  };
  // THE VERSION IN FORCE READ OFF THE CHAIN'S CENSUS AT A HEIGHT (kanban #6964), as the seats' floor reads it (in-force-read.js) but
  // through no round's view - that view is not read yet on the first ask for a new height or committee time. Waited for, at most `forceReadMs`; a read
  // that runs on is kept by the seat for the next pass. -> { ok: true, version (null: none in force) } | { ok: false, why }
  const NEWEST_SPOKEN = Math.max(...SUPPORTED_PROTOCOL_VERSIONS);
  const inForceAtHeight = async (contract) => {
    let timer = null;
    const late = new Promise((done) => { timer = setTimeout(() => done({ ok: false, why: `its census was not read within ${Math.round(forceReadMs / 1000)} s` }), forceReadMs); });
    const asked = inForceCensusContract({ networkId: contract.networkId, height: Number(contract.censusHeight), of: contract });   // kanban #5939: the one census it is read from
    const read = (asked ? censusFor(asked) : Promise.reject(new Error('no census is known for this network')))
      .then((c) => ({ ok: true, version: versionOfCensus(c.entries, contract.networkId) }))
      .catch((e) => ({ ok: false, why: e.message }));
    try { return await Promise.race([read, late]); } finally { clearTimeout(timer); }
  };
  // ONE GRID BUILT, FUNDED FROM THIS NODE'S WALLET, SENT AND ANNOUNCED - the node's openGrid (waitBeacon false: the engine posts the series)
  const forceUnknownSince = new Map();   // game -> the first pass that had no answer about the version in force (forceStillUnknown)
  const openGrid = (game) => async (kind, opts) => {
    const base = kind.base || {};
    const t = templates.get(game);
    // THE CONFIG LIVE AT THE DAY'S CENSUS HEIGHT (kanban #3218): the app's own (RPS: its manifest's) or the template's, moved on by the ballot
    const named = dutyDayConfig({ configHash: dayConfigOf({ fieldsConfig: kind.fields && kind.fields.configHash, templateConfig: t.foreign && kind.base && (kind.base.configs || []).length ? null : t.contract.configHash, coreConfigs: kind.base && kind.base.configs }), height: Number(kind.fields.censusHeight),
      ballot: seat && typeof seat.ballotFor === 'function' ? seat.ballotFor({ ...t.contract, ...kind.fields }) : null });
    if (!named.ok) { say({ dutyDay: 'CONFIG NOT KNOWN', game, why: named.why }); return { ok: false, why: named.why }; }
    kind = { ...kind, fields: { ...kind.fields, configHash: named.configHash } };
    // A REPLAYED GAME FROM ITS TEMPLATE (kanban #3970): the day's min_score raised to the least its manifest takes, its run held under the longest
    if (Number.isFinite(base.minScoreAtLeast) && !(Number(kind.fields.minScore ?? t.contract.minScore ?? 0) >= base.minScoreAtLeast)) kind = { ...kind, fields: { ...kind.fields, minScore: base.minScoreAtLeast } };
    if (base.runTicksMax > 0 && Number(kind.fields.blockTicks ?? t.contract.blockTicks ?? 0) > base.runTicksMax) kind = { ...kind, fields: { ...kind.fields, blockTicks: base.runTicksMax } };
    // AND ONLY A CONFIG THE CORE RUNS IS POSTED (kanban #3380): a day the seats refuse is no day, and it would take an emergency's place
    { const cat = await gridBaseOf().seatCatalog().catch(() => null);
      const day = { ...t.contract, ...kind.fields, protocolVersion: Math.max(Number(t.contract.protocolVersion || 0), Number((kind.base && kind.base.requiredProtocol) || 0)) };
      let runs = guard.configRunByCore(day, cat);
      if (runs.ok) runs = guard.templateFitsManifest(day, cat, roundFitsManifest);
      if (!runs.ok) { say({ dutyDay: 'CONFIG NOT RUN BY ITS CORE', game, why: runs.why }); return { ok: false, why: `nothing posted: ${runs.why}` }; } }
    // THE PROTOCOL A GRID IS WRITTEN IN: the day's shape's, or the newest version's requirement when that is higher - raised to the
    // operator's floor for the app (ARENA_DUTY_PROTOCOL_<APP>, kanban #1486) once the census at that version can draw the committee
    const floor = dutyProtocolFloor(env, game);
    if (floor.why) say({ dutyDay: 'PROTOCOL FLOOR REFUSED', game, why: floor.why });
    // THE VERSION IN FORCE AT THE DAY'S CENSUS HEIGHT (kanban #4189): not known yet -> nothing posted this pass (a day below it is refused)
    let inForce = null;
    const forceNotHere = () => ({ ok: false, unjudged: true, why: `the version in force at census height ${kind.fields.censusHeight} is not known here yet` });
    if (seat && typeof seat.versionInForceAt === 'function') {
      try { inForce = await seat.versionInForceAt({ ...t.contract, ...kind.fields }, Number(kind.fields.censusHeight)); } catch { inForce = null; }
      if (inForce && inForce.pending) return forceNotHere();
    }
    const picked = await gridProtocolOf({ templateVersion: t.contract.protocolVersion, required: base.requiredProtocol, floor: floor.version, inForce: Number.isInteger(inForce) ? inForce : null,
      most: mostOfGame(base.protocolMost, clientMostOf({ ...t.contract, ...kind.fields })),   // kanban #4502, #5111: and the pinned client's
      drawableAt: async (v) => {
        const c = { ...t.contract, ...kind.fields, protocolVersion: v, censusHeight: kind.fields.censusHeight };
        return guard.hostsOf((await censusFor(c)).entries, c, kind.fields.gameId);
      },
      // kanban #3921: the capital is read off the census at 27 (every build of both lines since 1.9's release speaks it), or at the day's
      // own version when that is older - so a node is counted whether it lists 40 or not
      capitalAt: async (v) => {
        const own = Math.max(Number(t.contract.protocolVersion || 3), Number(base.requiredProtocol || 0));
        const at = own >= 27 ? 27 : own;
        const all = await censusFor({ ...t.contract, ...kind.fields, protocolVersion: at, censusHeight: kind.fields.censusHeight });
        return capitalListing(all.entries, v);
      } });
    if (picked.why) say({ dutyDay: 'PROTOCOL FLOOR NOT DRAWABLE', game, posts: picked.version, why: picked.why });
    // A TEMPLATE DAY IS 2.0's (kanban #3921, #3970): never written at 40 where the census does not take 40 - nothing posted, said
    if (base.template && picked.why) return { ok: false, why: `nothing posted: ${picked.why}` };
    let protocolVersion = picked.version, forceKnown = Number.isInteger(inForce) ? inForce : null;
    let contract = { ...t.contract, protocolVersion, censusHeight: kind.fields.censusHeight };
    let census = await censusFor({ ...contract, ...kind.fields });
    // FROM PROTOCOL 22 LESS THE ABSENT (§5A.3, kanban #727): nodes that seating certificates prove drawn and not present at 3 seatings of
    // the census's 24 h, and present at none, leave it; the claim is the seat's (server.js postingLessAbsent), carries those certificates
    // (the owner 2026-10-27: absence only with proof) and goes to every seat before the grid does, so each checks the root and the proofs
    let absent = null;
    const lessAbsent = async () => {
      absent = null;
      if (dropsAbsent(contract) && seat && typeof seat.lessAbsent === 'function') {
        try {
          const less = await seat.lessAbsent({ ...contract, ...kind.fields }, census, await chainView());
          if (less) { census = less; absent = { root: toHex(less.root), claims: less.claims, certs: less.certs || {}, ...(less.stalled ? { stalled: less.stalled } : {}) }; say({ dutyDay: 'absent', game, nodes: less.claims.length, ...(less.stalled ? { stalled: less.stalled.length } : {}), root: absent.root.slice(0, 16) }); }
        } catch (e) { say({ dutyDay: 'absent not read', game, why: e.message }); }
      }
    };
    await lessAbsent();
    let built = buildGrid({ contract, kind, ...opts, censusRootFor: () => census.root, censusEntries: () => census.entries,
      blockTicksAt: null });
    // AND ASKED AGAIN ON THE GRID'S OWN FIRST TEMPLATE (kanban #4189, live 2026-12-06): the day's fields alone name no federation, times or
    // series, so the seat's inForceAt could not take their round id and answered null - the 12-07 Next Block day went out at 11 with 33 in
    // force and every seat refused it. Its first round (seriesRound 0) is the very contract the seats' floor reads (POST /series); below its version in force -> built again at it
    // ONLY A GRID BELOW THE NEWEST PROTOCOL THIS BUILD AND ITS GAME CAN USE CAN BE TOO OLD (kanban #6964, ruled 2026-12-23): for such a grid the version in
    // force has to be known - a seat that does not know it posts nothing, however long that lasts (`unjudged`: the duty asks again and says it)
    const canBeTooOld = () => protocolVersion < Math.min(NEWEST_SPOKEN, mostOfGame(base.protocolMost, clientMostOf({ ...t.contract, ...kind.fields })) ?? NEWEST_SPOKEN);
    if (built.templates && built.templates[0] && canBeTooOld()) {
      let w = null;
      if (seat && typeof seat.versionInForceAt === 'function') {
        try { w = await seat.versionInForceAt(seriesRound(built.templates[0], 0), Number(kind.fields.censusHeight)); } catch { w = null; }
      }
      // no number from the seat: the census says
      if (!Number.isInteger(w)) {
        const got = await inForceAtHeight({ ...t.contract, ...kind.fields, censusHeight: Number(kind.fields.censusHeight) });
        if (!got.ok) { say({ dutyDay: 'WAITS FOR THE VERSION IN FORCE', game, why: got.why }); return forceNotHere(); }
        w = got.version;
      }
      if (Number.isInteger(w)) forceKnown = w;
      // NEVER PAST THE GAME'S CLIENT (kanban #4912, #4502 ruling 13892): raised to the version in force only up to the most the game version speaks
      const most = mostOfGame(base.protocolMost, clientMostOf({ ...t.contract, ...kind.fields }));   // kanban #5111: and the pinned client's
      const r = raiseToInForce({ written: protocolVersion, inForce: w, most, required: base.requiredProtocol });
      if (r.held) say({ dutyDay: 'NOT RAISED PAST THE GAME', game, written: protocolVersion, inForce: w, most, censusHeight: Number(kind.fields.censusHeight) });
      if (r.version > protocolVersion) {
        say({ dutyDay: 'RAISED TO THE VERSION IN FORCE', game, from: protocolVersion, to: r.version, censusHeight: Number(kind.fields.censusHeight) });
        protocolVersion = r.version;
        contract = { ...t.contract, protocolVersion, censusHeight: kind.fields.censusHeight };
        census = await censusFor({ ...contract, ...kind.fields });
        await lessAbsent();
        built = buildGrid({ contract, kind, ...opts, censusRootFor: () => census.root, censusEntries: () => census.entries, blockTicksAt: null });
      }
    }
    // THE GAME'S PINNED CLIENT READS EVERY SERIES OF THE GRID, OR NOTHING IS POSTED (kanban #5111, after 2026-12-14: OPR v2/v3 days at 41, their
    // client reads to 40): the seat's own check (client-reads.js clientReadsRound, the one its doors refuse by) on each series' first round
    { let no = clientDryRun(built.templates || []);
      // WRITTEN DOWN TO WHAT THE CLIENT READS (kanban #5111, 2026-12-15 00:06Z: the OPR v3 late day was picked at 41 - the cap above saw no
      // client range on this path - and refused here with most 40): once, rebuilt at the client's most (not below 2.0) and checked again
      if (no && Number.isInteger(no.most) && no.most >= TWO_ZERO_VERSION && no.most < protocolVersion) {
        say({ dutyDay: 'WRITTEN DOWN TO THE CLIENT', game, from: protocolVersion, to: no.most, client: no.client });
        protocolVersion = no.most;
        contract = { ...t.contract, protocolVersion, censusHeight: kind.fields.censusHeight };
        census = await censusFor({ ...contract, ...kind.fields });
        await lessAbsent();
        built = buildGrid({ contract, kind, ...opts, censusRootFor: () => census.root, censusEntries: () => census.entries, blockTicksAt: null });
        no = clientDryRun(built.templates || []);
      }
      if (no) {
        say({ dutyDay: 'NOT POSTED', game, why: no.text, client: no.client, protocol: no.protocol, most: no.most });
        notPosted.set(game, notPostedEntry(now(), game, no));
        return { ok: false, why: `NOT POSTED: ${no.text}` };
      }
      notPosted.delete(game); }
    { const asked = !!(seat && typeof seat.versionInForceAt === 'function') && protocolVersion >= TWO_ZERO_VERSION && canBeTooOld();
      if (Number.isInteger(forceKnown) || !asked) forceUnknownSince.delete(game);
      else {
        if (!forceUnknownSince.has(game)) forceUnknownSince.set(game, now());
        if (forceStillUnknown({ asked, forceKnown, sinceMs: forceUnknownSince.get(game), nowMs: now() })) {
          const why = `the version in force at census height ${kind.fields.censusHeight} is not known here yet, the grid would be written at ${protocolVersion}`;
          say({ dutyDay: 'WAITS FOR THE VERSION IN FORCE', game, why });
          return { ok: false, why };
        }
      } }
    // NEVER BELOW THE VERSION IN FORCE (kanban #6066), asked of the finished grid: the raise above and the write-down to the client come first
    if (belowInForce({ version: protocolVersion, inForce: forceKnown, most: mostOfGame(base.protocolMost, clientMostOf({ ...t.contract, ...kind.fields })) })) {
      const why = `protocol ${protocolVersion} is below ${forceKnown}, the version in force at census height ${kind.fields.censusHeight}: no seat takes it${picked.why ? ` (${picked.why})` : ''}`;
      say({ dutyDay: 'NOT POSTED', game, why });
      return { ok: false, why: `NOT POSTED: ${why}` };
    }
    // LISTED BY THE CENSUS ITS ROUNDS COMMIT TO, OR NOTHING IS POSTED (kanban #6051): a page takes no stake on an unlisted version
    { const l = guard.gridListed({ entries: census.entries, templates: built.templates });
      // A DAY'S OWN GRID AND AN EMERGENCY GRID are answered `unlisted`, and the day duty asks again with the next older version (kanban #6066); only when
      // there is none (kind.postUnlisted) the newest goes out and is said - no day without rounds. An upgrade grid is never posted unlisted
      if (!l.ok && !kind.upgrade && !kind.postUnlisted) return { ok: false, unlisted: l.gameId.toLowerCase(), why: `NOT LISTED: ${l.why}` };
      if (!l.ok && !kind.upgrade) say({ dutyDay: 'POSTED THOUGH NOT LISTED', game, why: l.why, protocol: protocolVersion, censusHeight: Number(kind.fields.censusHeight) });
      else if (!l.ok) {
        say({ dutyDay: 'NOT POSTED', game, why: l.why, protocol: protocolVersion, censusHeight: Number(kind.fields.censusHeight) });
        notPosted.set(game, { atMs: now(), game, why: l.why, protocol: protocolVersion });
        return { ok: false, why: `NOT POSTED: ${l.why}` };
      } }
    const sent = await publishGridTx({ outs: built.outs, rpc: walletCall(wallet.wallet), feeRate: opts.feeRate, dry: env.ARENA_GRID_DRY === '1' });
    if (sent.dry) return { ok: false, dry: true, accepted: sent.accepted, reject: sent.reject, bytes: sent.vsize, feeSat: String(sent.fee), series: built.ids.map(toHex), rounds: built.rounds };
    // NAMED FUNDED HERE, AND IN THE FUNDED FILE THIS MACHINE'S SEATS SHARE (as the runner named them), before any seat is asked
    for (const id of built.ids) {
      try { seat.nameFunded(toHex(id)); } catch { /* none */ }
      if (env.ARENA_FUNDED_ROUNDS_FILE) { try { appendFileSync(env.ARENA_FUNDED_ROUNDS_FILE, `${toHex(id)}\n`); } catch (e) { say({ dutyDay: 'funded file not written', why: e.message }); } }
    }
    const targets = await seatUrls();
    if (absent) await Promise.all(targets.map((u) => fetchFn(`${u}/absent`, { method: 'POST', body: JSON.stringify(absent), signal: AbortSignal.timeout(8000) }).catch(() => null)));
    announceGrid({ lines: built.lines, tx: sent.hex, targets, fetchFn, creatorSecret: kind.creatorSecret || null })
      .then((s) => say({ dutyDay: 'announced', txid: sent.txid.slice(0, 16), seats: `${s.took}/${s.of}` })).catch(() => {});
    // the seats it went to are kept with the posting: a fee raise is announced to the same ones (kanban #1126)
    return { ok: true, published: true, protocolVersion, txid: sent.txid, series: built.ids.map(toHex), lines: built.lines, rounds: built.rounds, lastCloseMs: built.lastCloseMs, firstStartMs: built.start,
      announcedTo: targets };
  };
  // A FEE RAISE ANNOUNCED AGAIN (kanban #1126): to the seats the first announcement went to and every seat known now
  // a fee raise is a new txid: its creator signs it again (kanban #4284) - every grid this poster posts is created with this node's key
  const announce = async ({ lines, tx, targets = [] }) => announceGrid({ lines, tx, targets: [...new Set([...targets, ...(await seatUrls())])], fetchFn, creatorSecret: nodeSecret || null });
  // THE PUBLIC CHAIN (kanban #1126): a publication our chain has not confirmed is sent there too - on testnet4 only, unless
  // ARENA_DUTY_ESPLORA names the bases ('0' none)
  let chainName = null;
  const publicSender = esploraSender({ bases: String(env.ARENA_DUTY_ESPLORA || DUTY_ESPLORA_TESTNET4).split(/[\s,]+/).filter((x) => x && x !== '0'),
    ms: Number(env.ARENA_DUTY_ESPLORA_MS || 8000), fetchFn, now });
  const publicSend = async (hex) => {
    if (!env.ARENA_DUTY_ESPLORA) {
      if (chainName === null) { try { chainName = String((await call('getblockchaininfo', [])).chain); } catch { return { ok: false, status: 0, text: 'the chain\'s name could not be read' }; } }
      if (chainName !== 'testnet4') return { ok: false, status: 0, text: `not sent: the chain is ${chainName}, not testnet4 (ARENA_DUTY_ESPLORA names bases)` };
    }
    return publicSender(hex);
  };
  const postSeries = async (line) => postSeriesLine(line, (await seatUrls()).map((u) => [u.replace(/^https?:\/\//, ''), u]), { fetchFn });
  // kanban #8030: a federation without a list of its guardians' nodes is not posted in (regtest excepted), said once per federation
  const unknownSaid = new Set();
  const picks = (f) => {
    if (!takesNewRounds(f)) return false;
    const nid = networkIdHex();
    const why = unknownGuardiansRefusal({ stakeMsat: 1n, federationId: fromHex(f) }, { network: nid ? networkOf(fromHex(nid)) : null });
    if (why && !unknownSaid.has(f)) { unknownSaid.add(f); say({ federationSkipped: f.slice(0, 16), why }); }
    return !why;
  };
  const fedsNow = async () => {
    const own = self();
    const named = String(env.ARENA_DUTY_FEDERATIONS || '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => /^[0-9a-f]{64}$/.test(x) && picks(x));
    // THE FEDERATIONS THE LAST THREE DAYS' GRIDS OF THE DUTY'S APPS NAMED, as this node holds them
    const ids = new Set(); for (const g of games()) for (const id of (await familyOf(g, gridBaseOf()))) ids.add(id);
    const since = BigInt(now() - 3 * 86400000);
    const creators = await shapeCreators(), nowMs = Number(now());
    const played = [...new Set(seat.heldTemplates().filter((t) => t && isGridSeries(t) && t.gameId && ids.has(toHex(t.gameId)) && BigInt(t.startTimeMs) >= since
      && templateStands(t, { creators, nowMs })   // from a grid that stands (kanban #6183)
      && t.federationId instanceof Uint8Array && picks(toHex(t.federationId))).map((t) => toHex(t.federationId)))];
    return planFederations((await seatJson(`${own}/federations`)).federations || [], { named, played }).filter(picks);   // B's successor list and the OPEN fallback too (kanban #807)
  };

  // A DAY OF RPS NAMES THE HEAD-TO-HEAD WINDOW (§13A, RULED 2026-11-10, kanban #1398): every seat takes it from audit36 on, and the day's duty
  // node posts it - the template otherwise carries the 600 s of the last day forward for good. Audit 5 (#1399): a regtest's is 5 s (60 s there is
  // refused by every regtest seat), and ARENA_H2H_WINDOW=0 names 600 s outright (an empty override let a held 60 s template carry on)
  // OFF UNTIL OTHER NODES AUDIT THE RESULT (the owner 2026-11-10 ~07:20Z: "When the objection window is just 60 seconds, some other node need to
  // check audit the result not just the 5 of 7"): only with ARENA_H2H_WINDOW=1; otherwise an RPS day names 600 s outright, whatever its template held
  // AND EVERY TABLE GAME POSTED FROM ITS TEMPLATE (kanban #3970): the same window, whatever its name
  const extraOf = (g, b) => (g !== 'rps' && !(b && b.template && b.template.kind === DUTY_KIND.TABLE_GRID) ? {} : env.ARENA_H2H_WINDOW !== '1' ? { objectionWindowMs: OBJECTION_WINDOW_MS }
    : { objectionWindowMs: networkIdHex() === toHex(NETWORK_ID_REGTEST) ? OBJECTION_WINDOW_H2H_REGTEST_MS : OBJECTION_WINDOW_H2H_MS });
  // TWO ENGINES PER APP: the day's primary grid (rank 1) and its backup (rank 2, duty.js) - the backup never from the node that posted the primary
  const engineFor = (game, gb, role = 'primary') => {
    const key = role === 'backup' ? `${game}:backup` : game;
    if (engines.has(key)) return engines.get(key);
    const nid = networkIdHex();
    // THE ITEM'S NAME IS THE PROTOCOL'S (`<app>-day`, duty.js DUTY_PROOF_ITEMS, kanban #727): only a posting marked with a duty item is an
    // absence proof's round at the seats and the client. An item named otherwise (ARENA_DUTY_ITEM_<APP>) posts rounds that are played but
    // prove nothing.
    const fam = fams.get(game);
    // A DAY ROUND'S FAMILY (kanban #3990 ruling 12090): its own clock - the UTC day, or on regtest ARENA_DUTY_DAY_MS (a devnet's short day, Q5);
    // no emergency grid (a day round starts at its day's start or not at all)
    const dayFam = !!fam && fam.kind === DUTY_KIND.DAY;
    let clock = null;
    if (dayFam) {
      const c = guard.dayClockOf(fromHex(nid), Number(env.ARENA_DUTY_DAY_MS || guard.DUTY_DAY_MS));
      if (!c.ok) throw new Error(`${nameOf(game)}: ${c.why}`);
      clock = c.clock;
    }
    // A TESTNET4 LATE DAY (kanban #4911, owner decision 2026-12-14): ARENA_DUTY_LATE_DAY=<game>:<YYYY-MM-DD>[:<HH>] - this day family's primary duty
    // posts one day round for what is left of that UTC day, once (duty-day.js lateStep); refused by name on any other network
    let lateDay = null;
    if (dayFam && role === 'primary' && env.ARENA_DUTY_LATE_DAY) {
      // kanban #4912: a comma-separated list names several days (today's replacement and tomorrow's)
      const named = [];
      for (const raw of String(env.ARENA_DUTY_LATE_DAY).split(',').map((x) => x.trim()).filter(Boolean)) {
        const ls = guard.lateDaySetting(raw, fromHex(nid));
        if (ls && !ls.ok) say({ dutyDay: 'LATE DAY REFUSED', game, why: ls.why });
        else if (ls && guard.lateDayNames(ls, game, fam)) { named.push(ls); say({ dutyDay: 'late day named', game, day: new Date(ls.dayStartMs).toISOString().slice(0, 10), hour: ls.hour }); }
      }
      if (named.length) lateDay = named;
    }
    // THE OPERATOR NAMES A LATE DAY'S DAY ROUND DEAD (kanban #5856, live 12-19 01:19Z): ARENA_DUTY_LATE_DAY_DEAD=[<game>:]<YYYY-MM-DD>[,...] - the late day
    // of that day is posted though dayPlayable still finds a playable day round (one seated by no certificate it can read); testnet4 only
    let lateDayDead = null;
    if (lateDay && env.ARENA_DUTY_LATE_DAY_DEAD) {
      const named = [];
      for (const raw of String(env.ARENA_DUTY_LATE_DAY_DEAD).split(',').map((x) => x.trim()).filter(Boolean)) {
        const ds = guard.lateDayDeadSetting(raw, fromHex(nid));
        if (ds && !ds.ok) say({ dutyDay: 'LATE DAY DEAD REFUSED', game, why: ds.why });
        else if (ds && (!ds.name || guard.lateDayNames(ds, game, fam))) { named.push(ds.dayStartMs); say({ dutyDay: 'late day named dead', game, day: new Date(ds.dayStartMs).toISOString().slice(0, 10) }); }
      }
      if (named.length) lateDayDead = named;
    }
    // A TESTNET4 UPGRADE DAY (kanban #5131, owner 2026-12-15): ARENA_DUTY_UPGRADE_DAY=<game>:<YYYY-MM-DD>[,...] - this app's primary duty posts one
    // emergency grid of that day at the newest version when every posting held for it is older (duty-day.js); refused by name on any other network
    let upgradeDay = null;
    if (!dayFam && role === 'primary' && env.ARENA_DUTY_UPGRADE_DAY) {
      const named = [];
      for (const raw of String(env.ARENA_DUTY_UPGRADE_DAY).split(',').map((x) => x.trim()).filter(Boolean)) {
        const us = guard.upgradeDaySetting(raw, fromHex(nid));
        if (us && !us.ok) say({ dutyDay: 'UPGRADE DAY REFUSED', game, why: us.why });
        else if (us && guard.upgradeDayNames(us, game, nameOf(game))) { named.push(us); say({ dutyDay: 'upgrade day named', game, day: new Date(us.dayStartMs).toISOString().slice(0, 10) }); }
      }
      if (named.length) upgradeDay = named;
    }
    const e = createDayDuty({ game, name: nameOf(game), role, template: !!fam, ...(clock ? { clock, emergencyOn: false } : {}),
      ...(lateDay ? { lateDay, dayPlayable: (dayStartMs) => dayPlayableOf(game, dayStartMs), ...(lateDayDead ? { lateDayDead } : {}) } : {}), ...(upgradeDay ? { upgradeDay, ...(Number(env.ARENA_DUTY_UPGRADE_LEAD_MS) > 0 ? { upgradeCommitteeLeadMs: Number(env.ARENA_DUTY_UPGRADE_LEAD_MS) } : {}),
        ...(Number.isInteger(Number(env.ARENA_DUTY_UPGRADE_TRIES)) && Number(env.ARENA_DUTY_UPGRADE_TRIES) > 0 ? { upgradeTries: Number(env.ARENA_DUTY_UPGRADE_TRIES) } : {}) } : {}), item: String((!fam && env[`ARENA_DUTY_ITEM_${game.toUpperCase()}`]) || (fam ? fam.item : `${game}-day`)), networkId: fromHex(nid),
      extraFields: extraOf,
      postedPrimary: async (slot) => { const p = engines.get(game); return !!p && (p.state().mine || []).some((x) => x.slot === slot && !x.emergency); },
      local: new Set([toHex(seat.nodeKey)]), dir: join(dir, role === 'backup' ? `${game}-backup` : game),
      chain: { view: chainView, widen, censusEntriesAt: async (h) => { const es = await censusEntriesAt(nid, h); remember(es); return es || null; }, seatUrls },
      chainCall: call, walletRpc: (m, p) => walletCall(wallet.wallet || '')(m, p), gridBase: gb.gridBase, openGrid: openGrid(game), postSeries, fedsNow,
      seatCatalog: gb.seatCatalog, devOf: new Proxy({}, { get: (_, k) => devOf[k] }), creator: { creatorSecret: nodeSecret }, stakeMsat: undefined, feeRate, maxFeeRate,
      ...(clock ? {} : { emergencyOn: env.ARENA_DUTY_EMERGENCY !== '0' }), seatsAgreeOn: async (hash) => gb.agreementOf(hash, await gb.seatChains()), canPay, fetchFn, say, now,
      announce, publicSend: env.ARENA_DUTY_ESPLORA === '0' ? null : publicSend,
      // WHO A DAY MARKER IS FROM (kanban #1168): the creator of a series this seat holds or was announced; ARENA_DUTY_CREATORS the creator
      // keys (hex, comma-separated) the operator counts as duty posters beside the day's duty order - a runner whose key is not a census node
      creatorOf, seriesInfoOf, seriesRefused, creators: String(env.ARENA_DUTY_CREATORS || '').split(',').map((x) => x.trim()).filter(Boolean),
      // THE HOSTING ROOT IN THE DAY'S PRIMARY (§25B.6, kanban #3982): the seat's bundle of the last whole test day
      hostingMarkerFor: async () => (seat && typeof seat.hostingMarkerFor === 'function' ? seat.hostingMarkerFor() : null) });
    engines.set(key, e);
    return e;
  };
  /**
   * DOES THE DAY HAVE A PLAYABLE DAY ROUND OF THIS FAMILY (kanban #4911, spec comment 14849 point 2: a late day only "when the day has no playable day
   * round")? A series this seat holds of the family's game versions starting in the UTC day is playable unless its protocol is above the most its
   * game version speaks (#4502 protocolMostOf - d1d716af: protocol 41, Orange Pill Run v2 speaks up to 40). -> { playable, why } ; a version the
   * catalog does not hold, or one that names no most, counts as playable (nothing posted on a guess). Kanban #5856: nor is a series whose round
   * passed its start unseated (unseatedOf) - it is not listed among `unplayable` (that list lets a late posting count for no late day).
   */
  const dayPlayableOf = async (game, dayStartMs) => {
    const cat = await gridBaseOf().seatCatalog().catch(() => null);
    if (!cat || !cat.size) return { why: 'no seat answered GET /games' };
    const ids = await familyOf(game, gridBaseOf());
    return dayPlayableAmong({ held: seat.heldTemplates(), ids, dayStartMs, nowMs: Number(now()),
      versionOf: (t) => { const g = cat.get(toHex(t.gameId)); return { version: g ? g.version : null, most: mostOfGame(g && g.manifest ? protocolMostOf(g.manifest) : null, clientMostOf(t)) }; },   // kanban #5111: and the pinned client's
      seatingOf: (t) => (seat && typeof seat.seatingOf === 'function' ? seat.seatingOf(seriesRound(t, 0)) : null) });
  };
  // THE CREATOR OF A SERIES THIS SEAT HOLDS (its line's signature checked when it was taken), else of one announced to it (POST /expected)
  let creators = new Map(), creatorsAt = -1;
  const creatorOf = (idHex) => {
    const held = seat.heldTemplates();
    if (held.length !== creatorsAt) {
      creators = new Map();
      for (const t of held) { if (!(t && t.creatorPubkey instanceof Uint8Array)) continue; try { creators.set(toHex(seriesId(t)), toHex(t.creatorPubkey)); } catch { /* not a series */ } }
      creatorsAt = held.length;
    }
    return creators.get(String(idHex)) || (typeof seat.announcedCreatorOf === 'function' ? seat.announcedCreatorOf(String(idHex)) : null);
  };
  // WHAT A MARKER'S SERIES IS (kanban #1204 FED-C1): its creator, its game and when its first round closes - a day marker counts only
  // for a series of its own app that plays the day it posts, so a copied id of yesterday's (or another app's) series does not
  let infos = new Map(), infosAt = -1;
  const seriesInfoOf = (idHex) => {
    const held = seat.heldTemplates();
    if (held.length !== infosAt) {
      infos = new Map();
      for (const t of held) { if (!(t && t.creatorPubkey instanceof Uint8Array)) continue;
        try { infos.set(toHex(seriesId(t)), { creator: toHex(t.creatorPubkey), gameId: t.gameId ? toHex(t.gameId) : null, firstCloseMs: Number(t.entryCloseMs), committeeTimeMs: Number(t.committeeTimeMs) }); } catch { /* not a series */ } }
      infosAt = held.length;
    }
    const h = infos.get(String(idHex)); if (h) return h;
    const a = typeof seat.announcedOf === 'function' ? seat.announcedOf(String(idHex)) : null;
    if (a && a.creator) return { creator: String(a.creator), gameId: a.gameId || null, firstCloseMs: Number(a.firstCloseMs), committeeTimeMs: Number(a.committeeTimeMs) };
    // NEITHER HELD NOR ANNOUNCED HERE (kanban #4035: a restart lost the announcement, the seat takes the line only past its beacon): the seats' line
    return peerInfo(idHex);
  };
  const peerInfo = peerSeriesInfoReader({ seatUrls, fetchFn, now });
  // A POSTING EVERY SEAT REFUSES (kanban #3380): each series of it this seat holds names a config its core does not run (configRunByCore) -
  // the why, else null. Such a posting is no posting of the day: it holds no emergency grid back and takes no place under the cap
  const seriesRefused = async (ids) => {
    const list = (ids || []).map(String);
    if (!list.length) return null;
    const cat = await gridBaseOf().seatCatalog().catch(() => null);
    if (!cat || !cat.size) return null;
    const byId = new Map();
    for (const t of seat.heldTemplates()) { try { byId.set(toHex(seriesId(t)), t); } catch { /* not a series */ } }
    let why = null;
    for (const id of list) {
      const t = byId.get(id);
      if (!t) return null;                       // a series not held here is not judged
      let r = guard.configRunByCore(t, cat);
      if (r.ok) r = guard.templateFitsManifest(t, cat, roundFitsManifest);
      if (r.ok) return null;
      why = why || r.why;
    }
    return why;
  };
  let gridBases = null;
  const gridBaseOf = () => gridBases || (gridBases = createGridBase({ chainCall: call,
    censusEntriesAt: async (h, game) => (await censusFor(contractAt(game, h))).entries,
    contractAt: (game, h) => contractAt(game, h), catalogSeats: seatUrls, chainSeats: seatUrls, localCount: 1, devOf: new Proxy({}, { get: (_, k) => devOf[k] }),
    cores: new Proxy({}, { get: (_, k) => { const t = templates.get(k); return t && t.from === 'held' && t.contract.simCoreHash && toHex(t.contract.simCoreHash) !== '0'.repeat(64) ? toHex(t.contract.simCoreHash) : undefined; } }),
    rpsBase: RPS_TICKS, donationSetAt: (h) => seat.donationSetAt(fromHex(networkIdHex()), h),
    // kanban #3970: the families of the templates, and whether 40 may be written at a census (#3921: 80 % of the capital, read at 27)
    templateOf: (k) => (DUTY_APPS.includes(k) ? null : fams.get(k) || null),
    capitalAt: async (game, h) => capitalListing((await censusFor({ ...contractAt(game, h), protocolVersion: 27 })).entries, TWO_ZERO_VERSION),
    decode: decodeManifest, idOf: gameIdOf, blockHashOf, fetchFn, say, now }));

  // ON-DEMAND TABLES (§25A.4, kanban #3970): POST /h2h-want is said at any node; the first DUTY_PROOF_RANKS nodes of today's duty order read the
  // wants of the census seats and the one whose turn it is (wantDue: rank 1 at once, each next 30 s later) publishes one short table per stake
  // of the family's template, in the first federation the day names - the keeper (run-testnet4-paid.mjs PAID_RPS_GRID) retired. Its series
  // lines go to the seats once the publication is in a block. Kept in <dir>/h2h-want.json.
  const wantFile = join(dir, 'h2h-want.json');
  let onDemand = []; try { onDemand = JSON.parse(readFileSync(wantFile, 'utf8')).published || []; } catch { onDemand = []; }
  const keepWants = () => { try { mkdirSync(dir, { recursive: true }); writeFileSync(wantFile, JSON.stringify({ published: onDemand.slice(-200) }, null, 1) + '\n'); } catch (e) { say({ h2hWant: 'not kept', why: e.message }); } };
  const wantSaid = {};
  const WANT_SLOTS = Number(env.ARENA_H2H_WANT_SLOTS) > 0 ? Number(env.ARENA_H2H_WANT_SLOTS) : 30;
  const WANT_AHEAD_MS = Number(env.ARENA_H2H_WANT_AHEAD_MS) > 0 ? Number(env.ARENA_H2H_WANT_AHEAD_MS) : 100 * 60000;
  const WANT_LEAD_MS = Number(env.ARENA_H2H_WANT_COMMITTEE_LEAD_MS) > 0 ? Number(env.ARENA_H2H_WANT_COMMITTEE_LEAD_MS) : 45 * 60000;
  const WANT_SEED_WAIT_MS = Number(env.ARENA_H2H_WANT_SEED_WAIT_MS) >= 0 && env.ARENA_H2H_WANT_SEED_WAIT_MS !== undefined ? Number(env.ARENA_H2H_WANT_SEED_WAIT_MS) : 140 * 60000;
  // a family's shape is a table grid when a version of it the catalog holds names one at the family's shape index
  const isTableFamily = (game) => {
    const f = fams.get(game), name = nameOf(game), dev = devOf[game], i = f ? f.shapeIndex : 0;
    return [...((catalogKept || new Map()).values())].some((g) => g.name === name && g.dev === dev && g.manifest && Array.isArray(g.manifest.duty)
      && g.manifest.duty[i] && g.manifest.duty[i].kind === DUTY_KIND.TABLE_GRID);
  };
  const readWants = async () => {
    const got = new Map();
    const urls = (await seatUrls()).slice(0, 16);
    await Promise.all(urls.map(async (u) => {
      try { const w = (await seatJson(`${u}/h2h-want`, 5000, PEER_LISTING_BYTES)).wants || {};
        for (const [g, at] of Object.entries(w)) { const id = String(g).toLowerCase(); const ms = Number(at); if (/^[0-9a-f]{64}$/.test(id) && Number.isFinite(ms) && ms <= now() + 60000) got.set(id, Math.max(got.get(id) || 0, ms)); } } catch { /* that seat says nothing */ }
    }));
    return got;
  };
  const postConfirmed = async () => {
    let changed = false;
    for (const x of onDemand) {
      if (x.posted || Number(x.lastCloseMs) < now()) continue;
      let conf = 0; try { conf = Number((await walletCall(wallet.wallet || '')('gettransaction', [x.txid])).confirmations) || 0; } catch { conf = 0; }
      if (conf < 1) continue;
      let all = true;
      for (const line of x.lines || []) { const r = await postSeries(line).catch(() => null); if (!r || !(r.took > 0)) all = false; }
      if (all) { x.posted = true; changed = true; say({ h2hWant: 'posted', game: x.game, txid: x.txid.slice(0, 16) }); }
    }
    if (changed) keepWants();
  };
  // THE TABLES THE OTHER SEATS WERE TOLD OF (kanban #4035): a table another node of the order published for a want while this one was down was
  // announced to the seats that were up, not to this one - so a restart published a second table for the same want. Each seat's GET /expected
  // names the series; each one counts only once its line, read from the seats (peerInfo: hash and creator signature checked), names a creator
  // in today's duty order. Its announcement time is not the seat's word: its committee time less the lead every want's table is published at.
  const peerTables = async (order, nowMs) => {
    if (!(order || []).length) return [];
    const local = (typeof seat.announcedList === 'function' ? seat.announcedList() : []).map((a) => String(a && a.series));
    const listings = [];
    const urls = (await seatUrls()).filter((u) => u !== self()).slice(0, PEER_LINE_SEATS);
    await Promise.all(urls.map(async (u) => { try { listings.push((await seatJson(`${u}/expected`, 5000, PEER_LISTING_BYTES)).expected || []); } catch { /* that seat says nothing */ } }));
    return peerTablesOf({ listings, local, order, nowMs, peerInfo, leadMs: WANT_LEAD_MS, maxSlots: WANT_SLOTS });
  };
  const wantPass = async () => {
    await postConfirmed();
    const tables = games().filter((g) => devOf[g] && isTableFamily(g));
    if (!tables.length) return;
    const slot = daySlotOf(now()) - 1;
    const anyEngine = [...engines.values()].find((e) => e.state().orders && e.state().orders[slot] && e.state().orders[slot].order.length);
    const order = anyEngine ? anyEngine.state().orders[slot].order : [];
    const rank = seat && seat.nodeKey ? order.findIndex((k) => toHex(k) === toHex(seat.nodeKey)) : -1;
    if (!(rank >= 0 && rank < DUTY_PROOF_RANKS)) { for (const g of tables) wantSaid[g] = { atMs: String(now()), due: false, why: rank < 0 ? 'not in today\'s duty order' : `rank ${rank + 1}` }; return; }
    const wants = await readWants();
    const announced = [...(typeof seat.announcedList === 'function' ? seat.announcedList() : []), ...(await peerTables(order, now()))];
    for (const game of tables) {
      const ids = await familyOf(game, gridBaseOf());
      const wantAtMs = Math.max(0, ...[...ids].map((id) => wants.get(id) || 0));
      const covering = [...announced.filter((a) => a && ids.has(String(a.gameId)) && Number(a.slots) <= WANT_SLOTS),
        ...onDemand.filter((x) => x.game === game).map((x) => ({ announcedAtMs: x.atMs, lastCloseMs: x.lastCloseMs }))];
      const lastOwnMs = Math.max(0, ...onDemand.filter((x) => x.game === game).map((x) => Number(x.atMs) || 0));
      const d = wantDue({ nowMs: now(), rank, wantAtMs, covering, lastOwnMs, aheadMs: WANT_AHEAD_MS });
      wantSaid[game] = { atMs: String(now()), rank: rank + 1, wantAtMs: wantAtMs ? String(wantAtMs) : null, due: d.due, why: d.why };
      if (!d.due) continue;
      const pay = await canPay();
      if (!pay.ok) { wantSaid[game].why = `due, but this node cannot pay: ${pay.why}`; continue; }
      const base = await gridBaseOf().gridBase(game, daySlotOf(now()));
      if (!base.ok || !base.template || base.template.kind !== DUTY_KIND.TABLE_GRID) { wantSaid[game].why = `due, nothing to post: ${base.ok ? 'no table template at this census' : base.why}`; continue; }
      const feds = await fedsNow();
      if (!feds.length) { wantSaid[game].why = 'due, no federation to post in'; continue; }
      const tpl = base.template;
      let mtp = now(); try { mtp = Number((await call('getblockchaininfo', [])).mediantime) * 1000; } catch { /* the clock */ }
      const committee = Math.max(now(), mtp) + WANT_LEAD_MS;
      const lastClose = Math.max(0, ...covering.map((c) => Number(c.lastCloseMs) || 0));
      const firstClose = Math.max(committee + Math.max(45 * 60000, WANT_SEED_WAIT_MS) + tpl.entryAfterStartMs + 1000, lastClose > now() ? lastClose + tpl.periodMs : 0);
      const tableFields = tpl.stakesSat.map((k) => ({ donationSetId: base.donationSetId, federationId: fromHex(feds[0]), stakeMsat: BigInt(k) * 1000n }));
      const kind = { creatorSecret: nodeSecret, fields: { ...base.fields, ...extraOf(game, base), censusHeight: base.censusHeight }, tableFields, mustDraw: true, base, postUnlisted: true };   // as before #6066: this path asks for no older version
      say({ h2hWant: 'publishing', game, rank: rank + 1, wantAt: new Date(wantAtMs).toISOString(), stakesSat: tpl.stakesSat.map(String), slots: WANT_SLOTS, firstClose: new Date(firstClose).toISOString() });
      let got; try {
        got = await openGrid(game)(kind, { feeRate, maxFeeRate, committeeTimeMs: BigInt(committee), extraOutputs: [], waitBeacon: false, slots: WANT_SLOTS,
          windowMs: BigInt(tpl.periodMs), entryAfterStartMs: BigInt(tpl.entryAfterStartMs), firstCloseMs: BigInt(firstClose) });
      } catch (e) { got = { ok: false, why: e.message }; }
      if (!got || !got.ok) { wantSaid[game].why = `due, not published: ${(got && (got.why || got.reject)) || 'no answer'}`; say({ h2hWant: 'NOT PUBLISHED', game, why: wantSaid[game].why }); continue; }
      onDemand.push({ game, txid: got.txid, series: got.series, lines: got.lines, firstCloseMs: firstClose, lastCloseMs: Number(got.lastCloseMs), atMs: now(), posted: false });
      keepWants();
      wantSaid[game].published = got.txid;
      say({ h2hWant: 'published', game, txid: got.txid.slice(0, 16), series: got.series.map((x) => x.slice(0, 16)), rounds: got.rounds });
    }
  };

  /** One pass over every app: the wallet, the day's templates, then each app's duty (never throws). */
  const pass = async () => {
    if (busy || !seat) return;
    busy = true;
    try {
      wallet = await readWallet();
      if (setting === 'off') return;
      if (!networkIdHex()) { lastError = { atMs: now(), app: null, why: 'this node knows no network yet (donation_network)' }; return; }
      await readDevs();
      const gb = gridBaseOf();
      for (const game of games()) {
        if (!devOf[game]) { engines.delete(game); engines.delete(`${game}:backup`); continue; }   // an app this node does not host: the next node in order posts it
        try {
          catalogKept = (await gb.seatCatalog().catch(() => null)) || catalogKept; templates.set(game, dayTemplate({ held: seat.heldTemplates(), creators: await shapeCreators(), trusted: trustedCreators(), manifestOf: (id) => ((catalogKept && catalogKept.get(id)) || {}).manifest || null, nowMs: Number(now()), fits: fitsHeld, family: await familyOf(game, gb), networkId: fromHex(networkIdHex()), game, ownRelay: seat.endpoint ? reach(seat.endpoint) : self() }));
          sayRefused(game, templates.get(game).refused);
          // A DAY ROUND HAS NO BACKUP GRID (kanban #3990): rank 2 posts the day when rank 1 has not, by the day's fallback
          for (const role of (fams.get(game) || {}).kind === DUTY_KIND.DAY ? ['primary'] : ['primary', 'backup']) {
            const st = await engineFor(game, gb, role).look();
            if (st.error && (!lastError || st.error.atMs > lastError.atMs)) lastError = { ...st.error, app: game, role };
          }
        } catch (err) { lastError = { atMs: now(), app: game, why: err.message }; say({ dutyDay: 'pass failed', game, why: err.message }); }
      }
      // THE POSTINGS ALREADY MADE, TODAY'S AND TOMORROW'S, READ AGAIN BY THE CLIENT CHECK (kanban #5111): each unreadable one said once
      { const slot = daySlotOf(now());
        for (const x of clientCheckHeld(dayStartMs(slot - 1), dayStartMs(slot + 1))) if (!x.ok && !unreadableSaid.has(x.series)) {
          unreadableSaid.add(x.series); if (unreadableSaid.size > 512) unreadableSaid.delete(unreadableSaid.values().next().value);
          say({ dutyDay: 'POSTED BUT UNREADABLE', game: x.game, series: x.series.slice(0, 16), startMs: x.startMs, protocol: x.protocol, why: x.why });
        } }
      // A FAMILY NO LONGER IN THE CATALOG IS NOT LOOKED AT AGAIN
      for (const k of [...engines.keys()]) { const g = k.replace(/:backup$/, ''); if (!games().includes(g)) engines.delete(k); }
      if (templatesOn) await wantPass().catch((err) => { say({ h2hWant: 'pass failed', why: err.message }); });
    } catch (err) { lastError = { atMs: now(), app: null, why: err.message }; } finally { busy = false; }
  };

  /** GET /duty: what the last pass saw - cheap, no chain read. */
  const status = () => {
    const nowMs = now(), slot = daySlotOf(nowMs);
    const node = seat && seat.nodeKey ? toHex(seat.nodeKey) : null;
    const days = [];
    const first = [...engines.values()][0];
    for (const [s, period] of [[slot - 1, 'today'], [slot, 'next']]) {
      const o = first && first.state().orders ? first.state().orders[s] : null;
      const order = o ? o.order : [];
      const templateOf = (id) => (seat ? seat.heldTemplates().find((t) => { try { return toHex(seriesId(t)) === id; } catch { return false; } }) : null);
      days.push({ slot: s, covers: new Date(targetDay(s).startMs).toISOString().slice(0, 10), period, anchor: o ? o.anchor : null,
        // kanban #5111: every series held for the day, put to the game's pinned client (ok false: unplayable - the watcher alerts, #5114)
        clientCheck: clientCheckHeld(dayStartMs(s), dayStartMs(s + 1)),
        order: order.slice(0, 3).map((k, i) => ({ rank: i + 1, key: toHex(k), endpoint: endpointOf.get(toHex(k)) || null, self: toHex(k) === node,
          dueFrom: new Date(guard.dayDueFromMs(s, i)).toISOString(),
          // AND THE BACKUP (duty.js): rank 2 from DUTY_BACKUP_AFTER_MS into the day, each next rank an hour later
          ...(i >= 1 ? { backupDueFrom: new Date(dayStartMs(s) + DUTY_BACKUP_AFTER_MS + (Math.min(i, DUTY_BACKUP_RANK_CAP) - 1) * DUTY_FALLBACK_MS).toISOString() } : {}) })),
        apps: [...engines.values()].map((e) => {
          const st = e.state();
          const ms = (st.markers || []).filter((m) => m.slot === s);
          const postings = ms.map((m) => { const p = posterOf({ series: m.series, templateOf, order });
            const mine = (st.mine || []).some((x) => x.txid === m.txid);
            const poster = p.poster || (mine ? node : null);
            const rank = poster ? order.findIndex((k) => toHex(k) === poster) : -1;
            return { txid: m.txid, height: m.height, emergency: !!m.emergency, role: e.role, poster, posterEndpoint: poster ? endpointOf.get(poster) || null : null,
              posterRank: rank >= 0 ? rank + 1 : null, fallback: rank > 0 }; });
          const state = ms.some((m) => m.height !== null) ? 'posted' : ms.length ? 'in mempool' : nowMs >= dayStartMs(s + 1) ? 'missed' : nowMs >= dayStartMs(s) ? 'due' : 'not due yet';
          return { app: e.game, name: nameOf(e.game), role: e.role, state, postings };
        }) });
    }
    return { ok: true, node, nowMs: String(nowMs), setting, on: on(), wallet: { canPay: wallet.canPay, why: wallet.why, confirmedSats: wallet.confirmedSats, wallet: wallet.wallet },
      feeRate, maxFeeRate, rankCap: guard.DUTY_DAY_RANK_CAP, days,
      mine: { posted: [...engines.values()].flatMap((e) => e.state().mine || []).map((x) => ({ ...x, atMs: String(x.atMs) })),
        wouldPost: [...engines.values()].flatMap((e) => e.state().wouldPost || []) },
      // the on-demand tables (kanban #3970): what this node published for POST /h2h-want, and what it last decided per family
      h2hWant: { published: onDemand.map((x) => ({ game: x.game, txid: x.txid, series: x.series, firstCloseMs: String(x.firstCloseMs), lastCloseMs: String(x.lastCloseMs), posted: !!x.posted })), last: wantSaid },
      lastError: lastError ? { atMs: String(lastError.atMs), app: lastError.app || null, role: lastError.role || null, why: lastError.why } : null,
      // kanban #5111: the grids this node built and did not post because the game's pinned client cannot read them
      // kanban #6964: and the days not posted while the census cannot be judged
      notPosted: [...notPosted.values(), ...unjudgedSaid([...engines.values()].flatMap((e) => (e.state().unjudged || []).map((r) => ({ ...r, game: e.game }))), nowMs)]
        .map((x) => ({ ...x, atMs: String(x.atMs) })) };
  };

  return {
    setting,
    fedsNow,
    attach(ctx) {
      seat = ctx;
      say({ dutyDay: 'poster', setting, apps, feeRate, maxFeeRate, key: toHex(ctx.nodeKey).slice(0, 16) });
      if (setting === 'off') { say({ dutyDay: 'off', why: 'duty_post=off in arena.conf: this node posts no rounds; the next node in the duty order does' }); return; }
      const t0 = setTimeout(() => { pass(); }, 30000); if (t0.unref) t0.unref();
      timer = setInterval(() => { pass(); }, everyMs); if (timer.unref) timer.unref();
      this._t0 = t0;
    },
    stop() { if (timer) clearInterval(timer); if (this._t0) clearTimeout(this._t0); timer = null; },
    pass, status,
    // for the tests: one pass at once
    get engines() { return engines; },
    // for the tests: the real openGrid of `game` on a named day template (kanban #6964)
    openGridOn: (game, template) => { templates.set(game, { contract: template, from: 'held' }); return openGrid(game); },
  };
}

/** The public testnet4 Esplora bases, in order (as the health watcher reads them, kanban #1124). */
export const DUTY_ESPLORA_TESTNET4 = 'https://mempool.space/testnet4/api,https://blockstream.info/testnet4/api';

/**
 * A TRANSACTION SENT TO THE PUBLIC CHAIN BY ESPLORA (kanban #1126): POST /tx to the bases, `ms` each. -> { ok, status (0: no answer), text,
 * base }. Never throws.
 * TO EVERY BASE AT ONCE (kanban #3971, spec §25A.6 "broadcast goes to all"): each base is sent the transaction, whatever the others answer -
 * a base that took it does not stand in for one that did not (one provider's mempool is no other provider's). The answer is the first base
 * in order that took it, else the last refusal.
 */
export function esploraSender({ bases, ms = 8000, fetchFn = fetch }) {
  return async (hex) => {
    if (!bases.length) return { ok: false, status: 0, text: 'no Esplora base', base: null };
    const got = await Promise.all(bases.map(async (base) => {
      try {
        const r = await fetchFn(`${base}/tx`, { method: 'POST', body: String(hex), headers: { 'content-type': 'text/plain' }, signal: AbortSignal.timeout(ms) });
        return { ok: r.ok, status: r.status, text: await r.text(), base };
      } catch (e) { return { ok: false, status: 0, text: e.name === 'TimeoutError' ? `no answer in ${ms / 1000} s` : e.message, base }; }
    }));
    return got.find((x) => x.ok) || got[got.length - 1];
  };
}

/** THE NODE'S IDENTITY KEY AS A CREATOR KEY: the x-only key schnorr derives from its secret. */
export const creatorKeyOf = (secret) => schnorr.getPublicKey(secret);
