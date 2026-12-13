// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PLAYER'S BADGES ON THE SEASON BOARD (docs/PLATFORM-RESEARCH.md items 13 and 1, presentation): the small
// icons after a name on the board, from the seats that award NIP-58 badges (arena-node nostr-badges.js, served at
// GET /badges?player=<identity> and GET /badge-definitions; protocol badges.js says who earned what).
//
// THE SAME LAW AS THE BOARD: PRESENTATION, NOT AUTHORITY. A badge moves no sat and ranks nobody; this module only reads what
// the seats answered, keeps what belongs to the game on screen and says it in words. It checks no signature - a badge is a
// line of status, and the page is not where status is proven (a Nostr client checks the events' ids and signatures itself).
//
// WHICH SEATS: a seat awards badges only with ARENA_NOSTR_BADGES (today seats 1 and 7); every other seat answers `on: false`.
// The board's own seats are asked once each for GET /badge-definitions, and the ones that answer `on: true` are the badge
// seats of this board. Each seat awards from the rounds IT holds (the round badges come from the rounds its committees
// settled), so two badge seats can each hold a "first win" for the same player and game, or one holds it and the other does
// not: a player's awards are asked of every badge seat and MERGED BY (d, scope) - one award shown once, whichever seat
// issued it. Where two seats define the same badge, the first seat in the board's order wins (its name, its words, its image).
//
// BOUNDED: one GET /badge-definitions per seat and one GET /badges per player and badge seat, for the board's life (the
// book below), a few at a time; nothing asked once the board is closed, and a closed board's late answers dropped.
//
// DETERMINISTIC AND WITHOUT A DOM: the same answers give the same icons and words, so a test and the page agree. The network
// is reached only through the fetch handed in.
import { seatsOf } from './seat-identity.js';   // kanban #4634
import { sourceKey } from './join.js';
import { readJsonUpTo } from './item-buy.js';   // kanban #4722

/** How long one seat is waited for, for its definitions or a player's awards: the board is drawn already, so not long. */
export const BADGES_ANSWER_MS = 8000;
/** How many badge requests run at once: a board of 100 rows fills in a few at a time, never in one burst of 100. */
export const BADGES_AT_ONCE = 4;
/** Icons drawn after one name at most: the catalogue has four, and a phone row has room for few more. */
export const BADGES_SHOWN = 5;
// A BADGE ANSWER IS READ UP TO A BOUND (kanban #4722, audit a20 c1-page-nostr-3): GET /badge-definitions and GET /badges?player= were read with a
// bare r.json(), so one seat streaming a padded (or gzip-bombed) answer had the tab pull and parse all of it, once per seat and once per player
// row. The catalogue's four definitions and one player's awards are a few KB; an answer past 1 MiB is dropped once past it and is that seat's
// failure (no badge seat, or no awards from it).
export const BADGES_ANSWER_BYTES_MAX = 1024 * 1024;

// A BADGE'S d, as the protocol catalogue writes it (badges.js D): lowercase letters, digits and dashes, so it is a safe
// part of a path (/badge-image/<d>.svg) and of a class name. A d that is not one is no badge here.
const BADGE_D = /^[a-z0-9][a-z0-9-]{0,63}$/;
const BADGE_HEX64 = /^[0-9a-f]{64}$/;

// WHAT ONE SEAT MAY SHOW ON ITS OWN WORD (kanban #3849, #1489 r41-settle-1): a ROUND badge of the catalogue whose scope is the
// game itself - each seat awards those from the rounds its own committees settled, so one seat holding it and the other not
// is honest, and one d counts once per game however many a seat sends. EVERY OTHER award (a week's "Season top 3", ranked
// from the network's agreed season, and any badge not in the catalogue, whose scopes a seat could name without end) is shown
// only when BADGES_AGREE of the badge seats that answered for this player hand in the same (d, scope) - fewer when fewer
// answered: more than half of them (kanban #4167; one badge seat alone is the only word there is). Before this, the first seat to name a (d, scope) put it on the
// row: one seat of seven showed "Season top 3 ×40" and "Your badges: 40" for a player no other seat awarded anything.
// The page's own reading of the seats' answers, not a rule the seats share; 3 is season.js SEASON_NETWORK_AGREE.
export const BADGES_AGREE = 3;
const BADGE_ROUND_DS = new Set(['arena-first-win', 'arena-five-rounds', 'arena-perfect-run']);

/**
 * THE BUILT-IN GLYPH of each catalogue badge, for a definition that names no image (a seat with no public base leaves the
 * image tag out, which NIP-58 allows) or an image that does not load: the seat's own medal colours (nostr-badges.js LOOK)
 * and one mark that reads at 16 px. A badge not in the catalogue gets a grey dot.
 */
export const BADGE_GLYPHS = Object.freeze({
  'arena-first-win': Object.freeze({ colour: '#f7931a', mark: '1' }),
  'arena-five-rounds': Object.freeze({ colour: '#3aa0ff', mark: '5' }),
  'arena-perfect-run': Object.freeze({ colour: '#ffd166', mark: '★' }),
  'arena-season-top-3': Object.freeze({ colour: '#b06cff', mark: '3' }),
});
const BADGE_GLYPH_OTHER = Object.freeze({ colour: '#8a96a8', mark: '•' });
/**
 * THE CATALOGUE'S OWN WORDS for each of its badges (arena-protocol badges.js BADGES, kept equal by test/audit-4764.test.js). A catalogue
 * badge is always shown under these, never under a seat's: see mergeBadgeAwards (kanban #4764).
 */
export const BADGE_WORDS = Object.freeze({
  'arena-first-win': Object.freeze({ name: 'First win', description: 'Won a staked round of a game for the first time.' }),
  'arena-five-rounds': Object.freeze({ name: 'Five rounds', description: 'Played five staked rounds of a game.' }),
  'arena-perfect-run': Object.freeze({ name: 'Perfect run', description: 'Delivered a staked Tick Tock, Next Block run scoring 1000 points or more.' }),
  'arena-season-top-3': Object.freeze({ name: 'Leaderboard top 3', description: 'Finished first, second or third on a game\'s weekly leaderboard (Monday to Monday, UTC).' }),
});
// THE ORDER ICONS STAND IN: the catalogue's, then any other badge by its d - the same order on every row and every draw
const BADGE_ORDER = Object.keys(BADGE_GLYPHS);

/** The path a seat answers one player's awards on. */
export function badgesPath(player) {
  return `/badges?player=${encodeURIComponent(String(player || '').toLowerCase())}`;
}

/** The path a seat serves a badge's image on (server.js GET /badge-image/<d>.svg), or null for a d that is not one. */
export function badgeImagePath(d) {
  return BADGE_D.test(String(d)) ? `/badge-image/${d}.svg` : null;
}

/** A badge's glyph: its colour and mark. */
export function badgeGlyph(d) {
  return BADGE_GLYPHS[d] || BADGE_GLYPH_OTHER;
}

const badgeTag = (event, name) => {
  const t = event && Array.isArray(event.tags) ? event.tags.find((x) => Array.isArray(x) && x[0] === name) : null;
  return t && typeof t[1] === 'string' ? t[1] : null;
};
const badgeCut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * ONE NIP-58 BADGE DEFINITION (kind 30009) as the page needs it: `{ d, name, description, image }` - `image` whether the
 * definition names one at all (the page then shows the issuing seat's own /badge-image/<d>.svg, never the URL in the tag:
 * the seat is the one place the page already reaches, through its route). A seat serves `{ event, publishedMs }`; a bare
 * event is read the same. Null for one with no well-formed d. The words are cut short: a seat's text never runs a row wide.
 */
export function readBadgeDefinition(def) {
  const event = def && typeof def === 'object' && def.event && typeof def.event === 'object' ? def.event : def;
  if (!event || typeof event !== 'object' || event.kind !== 30009) return null;
  const d = badgeTag(event, 'd');
  if (!d || !BADGE_D.test(d)) return null;
  const name = (badgeTag(event, 'name') || '').trim();
  const description = (badgeTag(event, 'description') || '').trim();
  return { d, name: badgeCut(name || d, 60), description: badgeCut(description, 200), image: !!badgeTag(event, 'image') };
}

/**
 * ONE PLAYER'S BADGES IN ONE GAME, merged from the badge seats' answers. `answers`: `[{ seat, answer }]` in the board's seat
 * order, each `answer` a GET /badges body (`{ player, on, awards, definitions }`). Kept: an answer that is `on: true` and
 * names this player; an award of the shown game (`award.game === game` - its round badges, and its weekly board's
 * top 3, whose scope is the game and the week) with a well-formed d and scope, whose event (when sent) names this player in
 * its `p` tag. Each (d, scope) once, the first seat's - a catalogue round badge scoped to the game on one seat's word, any
 * other award only when BADGES_AGREE of the answering badge seats (or more than half, when fewer answered) name it (kanban #3849, #4167). Answers `{ player, count, badges }`: `count` the awards kept, and
 * `badges` one entry per d - `{ d, name, description, count, image, glyph, title }`, `image` the defining seat's
 * /badge-image URL (unrouted) or null - in the catalogue's order, at most BADGES_SHOWN. `voiceOf(url)`: the seat a URL proved itself to be
 * (badgeBook's census proofs, kanban #4634), or null - an unproven URL is its host's voice.
 */
export function mergeBadgeAwards(answers, { player, game, voiceOf = null } = {}) {
  const who = String(player || '').toLowerCase();
  const kept = new Map();                        // `${d}\n${scope}` -> d
  const named = new Map();                       // `${d}\n${scope}` -> { d, seats: Set } (kanban #3849: awards that need agreement)
  const defsOf = [];                             // [{ seat, r }] every on-seat's definitions, in board order (kanban #4105)
  const keptBy = new Map();                      // `${d}\n${scope}` -> every seat that sent a kept round badge (kanban #4764: not only the first)
  const answered = new Set();                    // the badge seats that answered for this player
  for (const { seat, answer } of Array.isArray(answers) ? answers : []) {
    if (!answer || typeof answer !== 'object' || answer.on !== true) continue;
    // STRINGS ONLY (kanban #4306, audit #4138 q93-seat-nostr-1): one seat's player {"toString":1,"valueOf":1} threw in String() and the whole
    // player's merge failed - no seat's badges drawn on any row. A field that is no string is no match
    if (typeof answer.player !== 'string' || answer.player.toLowerCase() !== who) continue;
    const from = String(seat || '').replace(/\/+$/, '');
    answered.add(from);
    for (const def of Array.isArray(answer.definitions) ? answer.definitions : []) {
      const r = readBadgeDefinition(def);
      if (r) defsOf.push({ seat: from, r });
    }
    for (const a of Array.isArray(answer.awards) ? answer.awards : []) {
      if (!a || typeof a !== 'object' || typeof a.d !== 'string' || !BADGE_D.test(a.d)) continue;   // kanban #4306
      if (typeof a.game !== 'string' || a.game !== game) continue;
      if (typeof a.scope !== 'string' || !a.scope) continue;
      // AN AWARD TO SOMEBODY ELSE is not this player's, whatever row it was asked for: a sent event names its player
      if (a.event && Array.isArray(a.event.tags) && !a.event.tags.some((t) => Array.isArray(t) && t[0] === 'p' && t[1] === who)) continue;
      const k = `${a.d}\n${a.scope}`;
      if (BADGE_ROUND_DS.has(a.d) && a.scope === game) { if (!kept.has(k)) { kept.set(k, a.d); keptBy.set(k, new Set()); } keptBy.get(k).add(from); continue; }
      if (!named.has(k)) named.set(k, { d: a.d, seats: new Set() });
      named.get(k).seats.add(from);
    }
  }
  // kanban #3849: an award one seat's word cannot carry is kept when enough of the answering badge seats name it
  // MORE THAN HALF OF THEM, AT MOST BADGES_AGREE (kanban #4167, audit #4138 q90-seat-nostr-2): the need was every answering seat up to 3, so
  // with two badge seats one more seat answering on:true with no awards raised it to 3 and its silence hid the week the two agree on
  // ONE HOST, ONE VOICE (kanban #4319, audit #4138 q93-collusion-nostr-1, the gap in #3849): the count was by address, so one colluding seat
  // listed under two paths of its host was two voices and two colluders carried 40 'Season top 3' awards past the agreement. The addresses
  // of one host settle among themselves (a host names an award when more than half of its answering addresses do - the live seats share one
  // tunnel host and differ by path), and each host is one voice
  // A PROVEN SEAT IS ITS OWN VOICE (kanban #4634, audit wf20 c0-pat-nostr-2, the gap #4319 reopened in #4167): the live badge seats 1 and 7
  // share one tunnel host, so both honest seats were ONE voice, and one outside seat answering on:true with no awards at one address of its own
  // made need 2 - the honest week hidden on every row. A URL that proves a key of the checked census (badgeBook's `keys` and `verify`, the
  // season board's #3589 proofs) is that key's voice, whatever host it sits behind; an unproven URL is still its host's one voice (#4319)
  // ONE BOX, ONE VOICE WHATEVER ITS PORTS OR NAMES (kanban #4661, audit wf20 c0-pat-nostr-1, bypass of #4319): the host was URL.host, port and
  // all, so one box at https://evil.example and https://evil.example:8443 was two voices next to the honest seats' one tunnel host and alone
  // carried 40 made-up 'Season top 3' awards. An unproven URL is now its host NAME's voice (no port); and a box under several names (its
  // Funnel name and its tunnel) no URL can unmask, so once any answering URL proves a census key, unproven URLs carry no voice at all here
  const provenOf = (u) => {
    let v = null;
    try { v = typeof voiceOf === 'function' ? voiceOf(u) : null; } catch { v = null; }
    return typeof v === 'string' && v ? v : null;
  };
  const hostOf = (u) => {
    const v = provenOf(u);
    if (v) return `seat ${v}`;
    try { const x = new URL(u); return `host ${x.hostname.toLowerCase().replace(/\.+$/, '')}`; } catch { return `host ${u}`; }
  };
  const anyProven = [...answered].some((u) => provenOf(u) !== null);
  const counts = (u) => !anyProven || provenOf(u) !== null;           // kanban #4661
  const answeredBy = new Map();                  // host -> its answering addresses
  for (const u of answered) { if (!counts(u)) continue; const h = hostOf(u); answeredBy.set(h, (answeredBy.get(h) || 0) + 1); }
  const hostsNaming = (seats) => {
    const by = new Map(); for (const u of seats) { if (!counts(u)) continue; const h = hostOf(u); by.set(h, (by.get(h) || 0) + 1); }
    return [...by].filter(([h, n]) => n > (answeredBy.get(h) || 0) / 2).map(([h]) => h);
  };
  const need = Math.max(1, Math.min(BADGES_AGREE, Math.floor(answeredBy.size / 2) + 1));
  const awarders = new Map();                    // d -> the seats whose award of it was kept
  const awardedBy = (d, seat) => { if (!awarders.has(d)) awarders.set(d, new Set()); awarders.get(d).add(seat); };
  for (const [k, seats] of keptBy) for (const seat of seats) awardedBy(kept.get(k), seat);
  for (const [k, { d, seats }] of named) if (hostsNaming(seats).length >= need && !kept.has(k)) { kept.set(k, d); for (const seat of seats) awardedBy(d, seat); }
  // A BADGE'S WORDS AND IMAGE FROM A SEAT THAT AWARDED IT (kanban #4105, audit #1489 r60-nostr-2): the first on-seat in board order that
  // defined a d named it, awards or none - a seat with none renamed the honest seat's 'First win' on every row (a phishing name, its icon).
  // Now only a seat whose award of that d was kept defines it here; with none, the d itself
  // A CATALOGUE BADGE IS SHOWN IN THE CATALOGUE'S WORDS (kanban #4764, audit wf20 c1-page-nostr-2, bypass of #4105): a round badge is kept
  // on one seat's word and keptBy is the first seat in board order that sent it, so a seat #4105 shut out added one award of the same d and
  // was the awarder again: the honest seat's real 'First win' was shown on every row under its pay-me name and tooltip, icon from its host.
  // A catalogue d now always has the catalogue's own name and description (BADGE_WORDS; no definition: those too, the glyph), and its
  // icon comes only from an awarding seat whose definition names it as the catalogue does - and, once any answering seat proves a census
  // key, only from a proven one (#4634, #4661). Seat-supplied words remain only for badges outside the catalogue, which need BADGES_AGREE
  const defs = new Map();
  for (const { seat, r } of defsOf) {
    if (defs.has(r.d) || !awarders.has(r.d) || !awarders.get(r.d).has(seat)) continue;
    const cat = BADGE_WORDS[r.d];
    if (cat && (r.name !== cat.name || !counts(seat))) continue;
    defs.set(r.d, cat ? { ...r, name: cat.name, description: cat.description, seat } : { ...r, seat });
  }
  const byD = new Map();
  for (const d of kept.values()) byD.set(d, (byD.get(d) || 0) + 1);
  const rank = (d) => { const i = BADGE_ORDER.indexOf(d); return i < 0 ? BADGE_ORDER.length : i; };
  const ds = [...byD.keys()].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
  const badges = ds.slice(0, BADGES_SHOWN).map((d) => {
    const cat = BADGE_WORDS[d];                  // kanban #4764
    const def = defs.get(d) || { d, name: cat ? cat.name : d, description: cat ? cat.description : '', image: false, seat: '' };
    const count = byD.get(d);
    const image = def.image && /^https?:\/\//.test(def.seat) ? def.seat + badgeImagePath(d) : null;
    return { d, name: def.name, description: def.description, count, image, glyph: badgeGlyph(d), title: badgeTitle({ name: def.name, description: def.description, count }) };
  });
  return { player: who, count: kept.size, badges };
}

/** A badge's tooltip: its name, how often when more than once (a board's top 3 in two weeks), and what earned it. */
export function badgeTitle({ name, description = '', count = 1 }) {
  const head = `${name}${count > 1 ? ` ×${count}` : ''}`;
  return description ? `${head}: ${description}` : head;
}

/** The line under the board's header for the viewer's own badges in this game, or null with none. */
export function yourBadgesLine(merged) {
  const n = merged && Number.isSafeInteger(merged.count) ? merged.count : 0;
  return n > 0 ? `Your badges: ${n}` : null;
}

/**
 * THE BADGES OF ONE OPEN BOARD: what was asked, what came back, for the board's life - made when a board opens on a game
 * and closed when it closes (or opens on another game), so nothing is asked twice and nothing at all while it is closed.
 *
 * `nodes` the board's seats in order; `game` the game's name; `fetch` / `via` / `timeout` as fetchSeason takes them;
 * `onBadges(player, merged)` is called once per player when its badges are in (an empty merge too, so the page knows).
 * Answers `{ want(player), get(player), close(), seats(), asked }`: want() queues a player once (a second want is nothing),
 * get() is its merge or null while it is not in, seats() the badge seats once known, `asked` the requests made so far.
 */
// `keys`: the network's seat keys (hex; or a function answering them, the page's ARENA_CENSUS_KEYS) and `verify` (BIP-340): seats behind one
// host count as separate voices in the agreement only when each proves one of them (kanban #4634); without them each host is one voice
export function badgeBook({ nodes = [], game, fetch, via = (u) => u, timeout, answerMs = BADGES_ANSWER_MS, atOnce = BADGES_AT_ONCE, onBadges = () => {},
  keys = null, verify = null } = {}) {
  const list = [...new Set((Array.isArray(nodes) ? nodes : []).map((n) => String(n || '').replace(/\/+$/, '')).filter((n) => /^https?:\/\//.test(n)))];
  const got = new Map();                         // player -> merge, or null while asked
  const queue = [];
  const asked = { definitions: 0, badges: 0 };
  let running = 0, closed = false, onSeats = null, known = null;

  const ask = async (url) => {
    const signal = timeout ? timeout(answerMs) : undefined;
    const r = await fetch(via(url), { cache: 'no-store', signal });
    if (!r || !r.ok) throw new Error(`answered ${r ? r.status : 'nothing'}`);
    return readJsonUpTo(r, BADGES_ANSWER_BYTES_MAX);   // kanban #4722
  };
  // THE BADGE SEATS, found once: every seat of the board asked for its definitions at the same time, the ones `on: true`
  // kept in the board's order. A seat that fails is no badge seat for this board's life - it is asked again on the next.
  const badgeSeats = () => {
    if (!onSeats) onSeats = Promise.all(list.map(async (seat) => {
      if (closed) return null;
      asked.definitions++;
      try { const a = await ask(`${seat}/badge-definitions`); return a && a.on === true ? seat : null; } catch { return null; }
    })).then((xs) => (known = xs.filter(Boolean)));
    return onSeats;
  };
  // WHICH SEAT EACH URL IS (kanban #4634), found once beside the badge seats: a URL that proves a census key is that key's voice; every
  // other URL (no proof, a key outside the census, no keys or verify given, a failed check) null - its host's voice, as before
  const proving = typeof verify === 'function' && keys !== null && keys !== undefined;
  let voices = null;
  const voicesOf = () => {
    if (!voices) voices = (async () => {
      if (!proving || closed) return null;
      const ks = typeof keys === 'function' ? await keys() : keys;
      const groups = await seatsOf(list, { keys: Array.isArray(ks) ? ks : [], verify, fetcher: (u, o) => fetch(via(u), o), ms: answerMs });
      const bySource = new Map();
      for (const g of groups) for (const u of g.urls) if (g.key) bySource.set(sourceKey(u) || u, `key:${g.key}`);
      return (u) => bySource.get(sourceKey(String(u)) || String(u)) || null;
    })().catch(() => null);
    return voices;
  };
  const run = async (player) => {
    const [seats, voiceOf] = await Promise.all([badgeSeats(), voicesOf()]);
    const answers = await Promise.all(seats.map(async (seat) => {
      if (closed) return { seat, answer: null };
      asked.badges++;
      try { return { seat, answer: await ask(seat + badgesPath(player)) }; } catch { return { seat, answer: null }; }
    }));
    const merged = mergeBadgeAwards(answers, { player, game, voiceOf });
    got.set(player, merged);
    if (!closed) onBadges(player, merged);
  };
  const pump = () => {
    while (!closed && running < atOnce && queue.length) {
      const player = queue.shift();
      running++;
      run(player).catch(() => {}).finally(() => { running--; pump(); });
    }
  };
  return {
    want(player) {
      const p = String(player || '').toLowerCase();
      if (closed || !game || !BADGE_HEX64.test(p) || got.has(p)) return;
      got.set(p, null);
      queue.push(p);
      pump();
    },
    get: (player) => got.get(String(player || '').toLowerCase()) || null,
    seats: () => known,
    close() { closed = true; queue.length = 0; },
    get asked() { return { ...asked }; },
  };
}
