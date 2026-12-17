// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A GAME SAYS WHAT IT IS AND WHICH ROUNDS IT WANTS, IN ITS SIGNED MANIFEST (§25A.2, §25A.4, §25A.9 (1); kanban #3924 step 1, #3966).
//
// INFO (marker 0x0C): "No game is named in the page's code. Title, icon, category, screen orientation, whether older versions stay
// selectable, and how live counts are summed are fields of the manifest's signed `info`. A game the page has never heard of renders from
// its `info` alone." So:
//     title         1..64 characters, what the tile says (game_name stays the game's machine name)
//     icon          the 32-byte hash of one of the manifest's clients (the file its hoster serves), or 32 zero bytes: none
//     category      0..32 of a-z, 0-9 and "-" (empty: none); a label, never a rule. The page groups by a fixed short list, CATEGORIES:
//                   "arcade", "table", "market", "other" - a word outside it (or none) reads as "other" (categoryOf; spec ruling, card
//                   comment 12016)
//     orientation   ANY 0, LANDSCAPE 1, PORTRAIT 2
//     olderSelectable  whether a player may still pick an older version of the game (false: the newest only, as the page does now)
//     liveCount     how a tile's live numbers are summed: VERSION 0 (this version's rounds only), GAME 1 (every version of the game -
//                   the same game_name under the same developer key)
// The description, website and tip address stay beside the manifest (game-info.js): they are signed for a game id and change without one.
//
// THE DUTY TEMPLATE (marker 0x0D): "A game's round shapes are in its manifest ... a manifest without it gets no duty rounds", each shape
//     kind          SERIES 1 (a replayed game's rounds back to back), TABLE_GRID 2 (a head-to-head game's tables), MARKET_PERIOD 3 (an
//                   attested game's rounds, one each period), DAY 4 (a replayed game's day round, #3986: one round per UTC day, each entry
//                   one attempt with its own run clock) - the kind is the game's result type's, never another's
//     roundMs       a round's length (a series or market: its period; a grid: one table's slot; a day: 86,400 s), 1 s .. 1 day
//     entryMs       how long after the round's start its entry is still taken (the duty days' entryAfterStartMs: Next Block 45 s, RPS
//                   80 s, Up or Down 0), 0 .. roundMs; a grid's tables overlap, so a table's entry may run to 1 day; a day round's is the day
//     lateJoinMs    0 or 45 s (§25A.4: "late join 0 or 45 s")
//     players       a table's players (TABLE_GRID: 2 .. H2H_PLAYERS_MAX, and the manifest's own `players`); 0 for the other kinds
//     stakesSat     the stakes offered, 1..4, ascending, each once, each a bracket of §5A.10's table: 0 (free), 10, 100, 1,000 sat
//     perDay        how many a day, 1 .. 1440 (a series or market: no more than a day holds back to back)
//     and a DAY shape only (#3986 point 12), after the shape's other fields:
//     runTicks      one run's length in protocol ticks from the entry's own join tick, 1 .. the manifest's runTicksMax (Orange Pill Run 10,800)
//     attempts      how many entries (attempts) a player may hold in one day round, 1 .. DAY_ATTEMPTS_MAX (Orange Pill Run 5)
//     entryOpenAfterS  entries are taken from start + this, 0 .. 3,599 s (#3986: 600; no attested level by start + 3,600 s is VOID)
//     levelValueId  the 32-byte id of the attested value the level is built from (§0A.7e), never zero
//     A day round is one a day: stakes [0] (free), or [100] from protocol 43 (a paid day round, kanban #5125), perDay 1, late join 0, players 0, its entry the whole day (entry close is derived,
//     #3986 point 6).
//     and a MARKET_PERIOD shape only (kanban #4410 ruling 12921, for #1425), after perDay:
//     marketKind    the market's kind, BOOK 1 (the order book of §0A.7b: signed limit orders cleared per batch - Up or Down 15m) or POOL 2
//                   (pari-mutuel picks, §0A.7a/§0A.7d). The poster writes it into every Round Contract of the shape, and a seat refuses a
//                   round naming another kind (manifest.js roundFitsManifest).
// The poster writes exactly these (step #3970); network-wide values (slots, threshold, bond minimum, protocol version) are never here.
//
// THE ROUND FACTS (marker 0x0E; spec ruling on kanban #3967, card comment 12031): what decides how a round is drawn and played, so every
// seat reads it from signed bytes the same way - not info (what a page shows):
//     sharedWorld   which of the manifest's configs are played as one world per round (§12, seed.js): a subset of its cores' configs, by
//                   hash, ascending, each once (empty: every config is a per-player world)
//     seatsPerTable the seats of one table of a table game (§17A: the number the committee anchor and the lock set count by) - a
//                   head-to-head game's own `players`; 0 for every other game (no table)
// A manifest requiring protocol 40 or later is never looked up in the frozen legacy table (legacy-game-facts.js): a fact it does not state
// has its default (per-player world, no table), and a head-to-head game without its seats per table does not stand (manifest.js).
//
// ALL THREE ARE 2.0's (kanban #3921): a manifest naming either requires protocol version 40 (TWO_ZERO_VERSION) or later, so its rounds are 2.0
// rounds only. A 1.9 node cannot read the manifest at all (trailing bytes after its last marker) and hosts none of it; every manifest
// without them keeps its bytes and its game id.
import { TWO_ZERO_VERSION, PAID_DAY_VERSION } from './constants.js';
/** The one stake a paid day round takes, per player per day (kanban #5125, ruling 14997 rule 1). */
export const DAY_PAID_STAKE_SAT = 100n;
import { protocolVersionName } from './protocol-version.js';
import { toHex, bytesEqual, isBytes32 } from './bytes.js';

export const INFO_MARKER = 0x0c;
export const DUTY_MARKER = 0x0d;
export const FACTS_MARKER = 0x0e;
export const FACTS_SHARED_MAX = 16;
export const INFO_TITLE_MAX = 64;
export const INFO_CATEGORY_MAX = 32;
export const ORIENTATION = Object.freeze({ ANY: 0, LANDSCAPE: 1, PORTRAIT: 2 });
export const LIVE_COUNT = Object.freeze({ VERSION: 0, GAME: 1 });
export const DUTY_KIND = Object.freeze({ SERIES: 1, TABLE_GRID: 2, MARKET_PERIOD: 3, DAY: 4 });
/** The result type each kind belongs to (manifest.js RESULT_TYPE: REPLAY 1, ATTESTED 2, HEAD_TO_HEAD 3). */
const DUTY_KIND_RESULT = Object.freeze({ [DUTY_KIND.SERIES]: 1, [DUTY_KIND.TABLE_GRID]: 3, [DUTY_KIND.MARKET_PERIOD]: 2, [DUTY_KIND.DAY]: 1 });
/** The page's categories (card comment 12016): lower case, in the signed info; any other word reads as "other". */
export const CATEGORIES = Object.freeze(['arcade', 'table', 'market', 'other']);
export const categoryOf = (info) => (info && CATEGORIES.includes(info.category) ? info.category : 'other');
export const DAY_ATTEMPTS_MAX = 32;
export const DAY_ENTRY_OPEN_MAX_S = 3599;
const DAY_FIELDS = ['runTicks', 'attempts', 'entryOpenAfterS', 'levelValueId'];
/** A market shape's kind (kanban #4410): its byte in the template, and back. */
export const DUTY_MARKET_KIND = Object.freeze({ book: 1, pool: 2 });
const DUTY_MARKET_KIND_OF = Object.freeze({ 1: 'book', 2: 'pool' });
export const DUTY_SHAPES_MAX = 8;
export const DUTY_STAKES_MAX = 4;
/** §5A.10's brackets, in sat: play money, then the table's three fixed rows. */
export const DUTY_STAKE_BRACKETS_SAT = Object.freeze([0n, 10n, 100n, 1000n]);
export const DUTY_LATE_JOIN_MS = Object.freeze([0, 45000]);
export const DUTY_PER_DAY_MAX = 1440;
const INFO_DAY_MS = 86400000n;
const INFO_CATEGORY = /^([a-z0-9][a-z0-9-]{0,31})?$/;
const infoIs32 = isBytes32;
const infoSame = bytesEqual;
const infoNameOf = (v, r) => Object.keys(r).find((k) => r[k] === v);
const infoTwoZero = (m, what) => (Number.isInteger(m && m.requiredProtocolVersion) && m.requiredProtocolVersion >= TWO_ZERO_VERSION ? null
  : `a manifest with ${what} requires protocol version ${protocolVersionName(TWO_ZERO_VERSION)} or later (kanban #3921): no 1.9 node hosts it`);

/** Does the info fit its manifest? { ok } or { ok: false, why }. */
export function infoFits(info, m) {
  if (!info || typeof info !== 'object') return { ok: false, why: 'a game\'s info is an object' };
  if (typeof info.title !== 'string' || info.title.trim().length < 1 || info.title.length > INFO_TITLE_MAX || info.title !== info.title.trim())
    return { ok: false, why: `a game's title is 1 to ${INFO_TITLE_MAX} characters, with no space at either end` };
  if (!infoIs32(info.icon)) return { ok: false, why: 'a game\'s icon is named by a 32-byte client hash (32 zero bytes: none)' };
  if (!info.icon.every((x) => x === 0) && !(Array.isArray(m && m.clients) && m.clients.some((c) => infoIs32(c) && infoSame(c, info.icon))))
    return { ok: false, why: 'a game\'s icon is one of its manifest\'s clients: a file nobody signed is never shown as its picture' };
  if (typeof info.category !== 'string' || !INFO_CATEGORY.test(info.category))
    return { ok: false, why: `a game's category is empty or 1 to ${INFO_CATEGORY_MAX} of a-z, 0-9 and "-", starting with a letter or digit` };
  if (!infoNameOf(info.orientation, ORIENTATION)) return { ok: false, why: `orientation ${info.orientation} is not one of ANY 0, LANDSCAPE 1, PORTRAIT 2` };
  if (typeof info.olderSelectable !== 'boolean') return { ok: false, why: 'whether older versions stay selectable is true or false' };
  if (!infoNameOf(info.liveCount, LIVE_COUNT)) return { ok: false, why: `live count ${info.liveCount} is not one of VERSION 0, GAME 1` };
  const v = infoTwoZero(m, 'signed info');
  return v ? { ok: false, why: v } : { ok: true };
}

/** Does the duty template fit its manifest? { ok } or { ok: false, why }. */
export function dutyFits(duty, m) {
  if (!Array.isArray(duty) || duty.length < 1 || duty.length > DUTY_SHAPES_MAX) return { ok: false, why: `a duty template names 1 to ${DUTY_SHAPES_MAX} shapes` };
  for (let i = 0; i < duty.length; i++) {
    const s = duty[i], at = `duty shape ${i}`;
    if (!s || typeof s !== 'object') return { ok: false, why: `${at} is an object` };
    if (!infoNameOf(s.kind, DUTY_KIND)) return { ok: false, why: `${at}: kind ${s.kind} is not one of SERIES 1, TABLE_GRID 2, MARKET_PERIOD 3` };
    if (!m || DUTY_KIND_RESULT[s.kind] !== m.resultType) return { ok: false, why: `${at}: a ${infoNameOf(s.kind, DUTY_KIND)} is not a shape of this game's result type ${m && m.resultType}` };
    if (typeof s.roundMs !== 'bigint' || s.roundMs < 1000n || s.roundMs > INFO_DAY_MS) return { ok: false, why: `${at}: a round is 1 s to 1 day long (a BigInt of ms)` };
    const entryMax = s.kind === DUTY_KIND.TABLE_GRID ? INFO_DAY_MS : s.roundMs;
    if (typeof s.entryMs !== 'bigint' || s.entryMs < 0n || s.entryMs > entryMax)
      return { ok: false, why: `${at}: the entry is taken 0 ms to ${s.kind === DUTY_KIND.TABLE_GRID ? 'a day' : 'the round\'s length'} after its start (a BigInt of ms)` };
    if (s.kind === DUTY_KIND.DAY) { const d = dayFits(s, m, at); if (!d.ok) return d; }
    else if (DAY_FIELDS.some((k) => s[k] !== undefined)) return { ok: false, why: `${at}: only a day round names ${DAY_FIELDS.join(', ')}` };
    if (!DUTY_LATE_JOIN_MS.includes(s.lateJoinMs)) return { ok: false, why: `${at}: late join is 0 or 45000 ms` };
    if (s.kind === DUTY_KIND.TABLE_GRID) {
      if (!Number.isInteger(s.players) || s.players !== m.players) return { ok: false, why: `${at}: a table seats the game's ${m.players} players` };
    } else if (s.players !== 0) return { ok: false, why: `${at}: only a table grid names its players (0 here)` };
    if (s.kind === DUTY_KIND.MARKET_PERIOD && typeof m.roundPeriodMs === 'bigint' && m.roundPeriodMs > 0n && s.roundMs !== m.roundPeriodMs)
      return { ok: false, why: `${at}: a market's round is its manifest's period, ${m.roundPeriodMs} ms` };
    // kanban #4410 (ruling 12921): a market's kind is its definition's - every market shape names book or pool, no other shape names one
    if (s.kind === DUTY_KIND.MARKET_PERIOD && !DUTY_MARKET_KIND[s.marketKind]) return { ok: false, why: `${at}: a market shape names its kind, "book" or "pool"` };
    if (s.kind !== DUTY_KIND.MARKET_PERIOD && s.marketKind !== undefined) return { ok: false, why: `${at}: only a market shape names a market kind` };
    if (!Array.isArray(s.stakesSat) || s.stakesSat.length < 1 || s.stakesSat.length > DUTY_STAKES_MAX) return { ok: false, why: `${at}: 1 to ${DUTY_STAKES_MAX} stakes are offered` };
    for (let j = 0; j < s.stakesSat.length; j++) {
      const k = s.stakesSat[j];
      if (typeof k !== 'bigint' || !DUTY_STAKE_BRACKETS_SAT.includes(k)) return { ok: false, why: `${at}: a stake is a bracket of §5A.10 (0, 10, 100 or 1000 sat, a BigInt)` };
      if (j > 0 && !(s.stakesSat[j - 1] < k)) return { ok: false, why: `${at}: the stakes ascend, each once` };
    }
    if (!Number.isInteger(s.perDay) || s.perDay < 1 || s.perDay > DUTY_PER_DAY_MAX) return { ok: false, why: `${at}: 1 to ${DUTY_PER_DAY_MAX} a day` };
    if (s.kind !== DUTY_KIND.TABLE_GRID && BigInt(s.perDay) * s.roundMs > INFO_DAY_MS) return { ok: false, why: `${at}: ${s.perDay} rounds of ${s.roundMs} ms do not fit one day back to back` };
  }
  const v = infoTwoZero(m, 'a duty template');
  return v ? { ok: false, why: v } : { ok: true };
}

/** A day round's own rules (#3986): the day, free, once a day, its run within the game's, its attempts and its level named. */
function dayFits(s, m, at) {
  if (s.roundMs !== INFO_DAY_MS || s.entryMs !== INFO_DAY_MS) return { ok: false, why: `${at}: a day round is the UTC day, 86,400,000 ms, its entry the whole day` };
  if (s.lateJoinMs !== 0) return { ok: false, why: `${at}: a day round has no late join (each entry's run has its own clock)` };
  // kanban #5125 (ruling 14997): from PAID_DAY_VERSION a day round may stake 100 sat a player a day; below it, free
  const paidOk = Number.isInteger(m && m.requiredProtocolVersion) && m.requiredProtocolVersion >= PAID_DAY_VERSION;
  const oneStake = Array.isArray(s.stakesSat) && s.stakesSat.length === 1;
  if (!(oneStake && (s.stakesSat[0] === 0n || (paidOk && s.stakesSat[0] === DAY_PAID_STAKE_SAT))))
    return { ok: false, why: paidOk ? `${at}: a day round stakes [0] or [${DAY_PAID_STAKE_SAT}] sat` : `${at}: a day round is free: stakes [0] (a paid day round needs protocol ${PAID_DAY_VERSION})` };
  if (s.perDay !== 1) return { ok: false, why: `${at}: one day round a day` };
  if (!Number.isInteger(s.runTicks) || s.runTicks < 1 || !(m && Number.isInteger(m.runTicksMax) && s.runTicks <= m.runTicksMax))
    return { ok: false, why: `${at}: a run is 1 to the game's ${m && m.runTicksMax} ticks` };
  if (!Number.isInteger(s.attempts) || s.attempts < 1 || s.attempts > DAY_ATTEMPTS_MAX) return { ok: false, why: `${at}: 1 to ${DAY_ATTEMPTS_MAX} attempts a day` };
  if (!Number.isInteger(s.entryOpenAfterS) || s.entryOpenAfterS < 0 || s.entryOpenAfterS > DAY_ENTRY_OPEN_MAX_S)
    return { ok: false, why: `${at}: entries open 0 to ${DAY_ENTRY_OPEN_MAX_S} s after the day starts (a day without its level by 3,600 s is void)` };
  if (!infoIs32(s.levelValueId) || s.levelValueId.every((x) => x === 0)) return { ok: false, why: `${at}: a day round names its level's attested value by a 32-byte id` };
  return { ok: true };
}

/** Do the round facts fit their manifest? { ok } or { ok: false, why }. */
export function factsFits(f, m) {
  if (!f || typeof f !== 'object') return { ok: false, why: 'a game\'s round facts are an object' };
  if (!Array.isArray(f.sharedWorld) || f.sharedWorld.length > FACTS_SHARED_MAX) return { ok: false, why: `shared-world configs are a list of at most ${FACTS_SHARED_MAX}` };
  const configs = new Set(((m && m.cores) || []).flatMap((c) => (c.configs || []).map((x) => (infoIs32(x) ? toHex(x) : ''))));
  let prev = '';
  for (const c of f.sharedWorld) {
    if (!infoIs32(c)) return { ok: false, why: 'a shared-world config is named by its 32-byte hash' };
    const h = toHex(c);
    if (!configs.has(h)) return { ok: false, why: `shared-world config ${h.slice(0, 16)} is none of this manifest's configs` };
    if (!(h > prev)) return { ok: false, why: 'the shared-world configs ascend by hash, each once' };
    prev = h;
  }
  if (m && m.resultType === 3) {
    if (f.seatsPerTable !== m.players) return { ok: false, why: `a table of this game seats its ${m && m.players} players` };
  } else if (f.seatsPerTable !== 0) return { ok: false, why: 'only a table game (head-to-head) names its seats per table (0 here)' };
  const v = infoTwoZero(m, 'round facts');
  return v ? { ok: false, why: v } : { ok: true };
}

export function writeInfo(w, info) {
  w.u8(INFO_MARKER); w.str(info.title); w.bytes32(info.icon); w.str(info.category);
  w.u8(info.orientation); w.u8(info.olderSelectable ? 1 : 0); w.u8(info.liveCount);
}
/** Reads the info after its marker (the caller took the marker). A flag byte other than 0 or 1 is refused: one encoding per info. */
export function readInfo(r) {
  const info = { title: r.str(), icon: r.bytes32(), category: r.str(), orientation: r.u8() };
  const older = r.u8();
  if (older > 1) throw new Error('whether older versions stay selectable is the byte 0 or 1');
  info.olderSelectable = older === 1;
  info.liveCount = r.u8();
  return info;
}

export function writeDuty(w, duty) {
  w.u8(DUTY_MARKER);
  w.vec(duty, (s, ww) => { ww.u8(s.kind); ww.u64(s.roundMs); ww.u64(s.entryMs); ww.u32(s.lateJoinMs); ww.u8(s.players);
    ww.vec(s.stakesSat, (k, w3) => w3.u64(k)); ww.u16(s.perDay);
    if (s.kind === DUTY_KIND.DAY) { ww.u32(s.runTicks); ww.u8(s.attempts); ww.u32(s.entryOpenAfterS); ww.bytes32(s.levelValueId); }
    if (s.kind === DUTY_KIND.MARKET_PERIOD) ww.u8(DUTY_MARKET_KIND[s.marketKind] || 0); });   // kanban #4410
}
export function readDuty(r) {
  return r.vec((rr) => {
    const s = { kind: rr.u8(), roundMs: rr.u64(), entryMs: rr.u64(), lateJoinMs: rr.u32(), players: rr.u8(), stakesSat: rr.vec((r3) => r3.u64()), perDay: rr.u16() };
    if (s.kind === DUTY_KIND.DAY) Object.assign(s, { runTicks: rr.u32(), attempts: rr.u8(), entryOpenAfterS: rr.u32(), levelValueId: rr.bytes32() });
    if (s.kind === DUTY_KIND.MARKET_PERIOD) { const k = rr.u8(); s.marketKind = DUTY_MARKET_KIND_OF[k] || `unknown ${k}`; }   // kanban #4410
    return s;
  });
}

export function writeFacts(w, f) { w.u8(FACTS_MARKER); w.vec(f.sharedWorld, (c, ww) => ww.bytes32(c)); w.u8(f.seatsPerTable); }
export const readFacts = (r) => ({ sharedWorld: r.vec((rr) => rr.bytes32()), seatsPerTable: r.u8() });
export const factsJson = (f) => (f ? { sharedWorld: f.sharedWorld.map(toHex), seatsPerTable: f.seatsPerTable } : null);

/** The info and duty template as JSON carries them (hex, decimal strings), or null for a manifest without them. */
export const infoJson = (info) => (info ? { title: info.title, icon: toHex(info.icon), category: info.category,
  orientation: infoNameOf(info.orientation, ORIENTATION), olderSelectable: info.olderSelectable, liveCount: infoNameOf(info.liveCount, LIVE_COUNT) } : null);
export const dutyJson = (duty) => (duty ? duty.map((s) => ({ kind: infoNameOf(s.kind, DUTY_KIND), roundMs: String(s.roundMs), entryMs: String(s.entryMs),
  lateJoinMs: s.lateJoinMs, players: s.players, stakesSat: s.stakesSat.map(String), perDay: s.perDay,
  ...(s.kind === DUTY_KIND.DAY ? { runTicks: s.runTicks, attempts: s.attempts, entryOpenAfterS: s.entryOpenAfterS,
    levelValueId: toHex(s.levelValueId) } : {}),
  ...(s.kind === DUTY_KIND.MARKET_PERIOD ? { marketKind: s.marketKind } : {}) })) : null);   // kanban #4410
