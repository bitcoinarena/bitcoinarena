// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LEADERBOARD (named the season board until) AS THE PAGE SHOWS IT (docs/PLATFORM-RESEARCH.md item 1, presentation): one game's board
// over the last 7, 30 or 90 days, from a seat's GET /season?game=<name>&days=<n>&scope=network.
//
// The seat built the board (protocol season.js, merged across seats by mergeSeasonAccounts: a round counts only when 3
// seats hand in byte-identical accounts of it), and the board is PRESENTATION, NOT AUTHORITY (0.11): nothing here ranks,
// adds up or pays. This module only turns the answer into lines - the rank and name as the seat gave them, the net in whole
// sats, the best score in the game's own unit, a header, and the viewer's own row marked - and refuses an answer that is
// not a board by name, so the page asks the next seat instead of drawing a broken one.
//
// NO FLOAT EVER TOUCHES AN AMOUNT. A seat sends msat as a decimal string; it is read as a BigInt, and a string that is not
// a whole number (a "1.5", an "1e3", an empty one) refuses the whole answer. The sats shown are the msat divided by 1000
// with the fraction dropped - the MAGNITUDE rounded down, so neither a win nor a loss is ever shown larger than it was
// (-1,999 msat is "-1 sat", not "-2 sat"); the exact msat stays on the row beside it.
//
// DETERMINISTIC AND WITHOUT A DOM: the same answer, title and viewer give the same rows, so a test and the page agree.
// The one function that talks to the network, fetchSeason, fetchSeasonSnapshot, is handed its fetch.
import { seatsOf, hostOf } from './seat-identity.js';
import { readJsonUpTo } from './item-buy.js';   // kanban #4761

// A SEASON ANSWER IS READ UP TO A BOUND (kanban #4761): a seat's (or the site's kept) GET /season answer was read with a bare r.json(), so a
// padded or gzip-bombed answer was pulled and parsed whole. Past the faucet's own bound for it (NETWORK_SEASON_MAX_BYTES, kanban #2517, 16 MiB)
// it is dropped and the next seat is asked.
export const SEASON_ANSWER_BYTES_MAX = 16 * 1024 * 1024;

/** The windows the page offers (protocol season.js takes 1 to 90 whole days; the seat keeps each one 30 s). */
export const SEASON_DAYS_CHOICES = [7, 30, 90];
/** How often an open season view asks again: the seat keeps a season 30 s (SEASON_KEEP_MS), so sooner reads the same. */
export const SEASON_POLL_MS = 30000;
/** How long one seat is waited for: a cold network season asks every other seat with an 8 s limit of its own. */
export const SEASON_ANSWER_MS = 12000;
/** Rows drawn at most; the viewer's own row is added below them when it ranks further down. */
export const SEASON_ROWS_SHOWN = 100;

// A GAME'S SCORE IN ITS OWN UNIT: Tick Tock, Next Block's core signs points in units of 1e-5 (nextblock rules/score.js
// SCORE_SCALE), and the result card prints them with five decimals (ResultSummary.cs Score: 8304450 is 83.04450). A game
// not named here shows the integer its core signed.
const SEASON_SCORE_DECIMALS = { nextblock: 5 };
const SEASON_HEX64 = /^[0-9a-f]{64}$/;
const SEASON_WHOLE = /^-?\d+$/;

/** The path a seat answers a season on: one game by name (every version the seat hosts under it), across the network. */
export function seasonPath(game, days) {
  return `/season?game=${encodeURIComponent(String(game || ''))}&days=${Number(days)}&scope=network`;
}

/** msat (a whole-number string, a BigInt or a safe integer) as the signed sats line: "+12 sat", "-3 sat", "0 sat". */
export function seasonSats(msat) {
  const m = seasonMsat(msat);
  if (m === null) return null;
  const whole = (m < 0n ? -m : m) / 1000n;
  const sign = whole === 0n ? '' : m < 0n ? '-' : '+';
  return `${sign}${seasonThousands(whole)} sat`;
}

/** A best score as the game's result card prints it, or an en dash when the player has none (a market's pick has no score). */
export function seasonScore(score, game) {
  if (score === null || score === undefined) return '\u2013';
  if (!Number.isSafeInteger(score)) return '\u2013';
  const places = SEASON_SCORE_DECIMALS[String(game || '')] || 0;
  if (!places) return String(score);
  const unit = 10 ** places;
  const a = Math.abs(score);
  return `${score < 0 ? '-' : ''}${Math.floor(a / unit)}.${String(a % unit).padStart(places, '0')}`;
}

function seasonMsat(v) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return Number.isSafeInteger(v) ? BigInt(v) : null;
  if (typeof v === 'string' && SEASON_WHOLE.test(v.trim())) return BigInt(v.trim());
  return null;
}

function seasonThousands(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function seasonCount(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * THE BOARD THE PAGE DRAWS, from one /season answer. `title` is the game as its tile names it ("Tick Tock, Next Block");
 * `viewer` the viewer's identity key(s) in hex - the key a round's lobby record names, which is who the season counts a
 * round under. Answers `{ ok: true, title, game, days, header, foot, players, nodes, rows, mine, more, empty }` - each row
 * `{ rank, player, name, rounds, wins, netMsat, net, sign, bestScore, best, mine }` - or `{ ok: false, why }` for an
 * answer that is not a board.
 */
export function seasonView(answer, { title = null, viewer = [], limit = SEASON_ROWS_SHOWN } = {}) {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return { ok: false, why: 'that answer is not a season' };
  if (!Array.isArray(answer.rows)) return { ok: false, why: 'that season lists no rows' };
  const days = Number(answer.days);
  if (!Number.isInteger(days) || days < 1 || days > 90) return { ok: false, why: 'that season names no window of 1 to 90 days' };
  const game = answer.game && typeof answer.game === 'object' && typeof answer.game.name === 'string' ? answer.game.name : null;
  const mineKeys = new Set((Array.isArray(viewer) ? viewer : [viewer]).map((k) => String(k || '').toLowerCase()).filter((k) => SEASON_HEX64.test(k)));
  const rows = [];
  for (const r of answer.rows) {
    if (!r || typeof r !== 'object') return { ok: false, why: 'a season row is not a row' };
    const player = String(r.player || '').toLowerCase();
    if (!SEASON_HEX64.test(player)) return { ok: false, why: 'a season row names no 32-byte player key' };
    if (!Number.isSafeInteger(r.rank) || r.rank < 1) return { ok: false, why: `the row of ${player.slice(0, 8)} has no rank` };
    if (!Number.isSafeInteger(r.rounds) || r.rounds < 0 || !Number.isSafeInteger(r.wins) || r.wins < 0)
      return { ok: false, why: `the row of ${player.slice(0, 8)} counts no rounds or wins` };
    const net = seasonMsat(r.netMsat);
    if (net === null) return { ok: false, why: `the row of ${player.slice(0, 8)} names no whole msat as its net` };
    const best = r.bestScore === null || r.bestScore === undefined ? null : r.bestScore;
    if (best !== null && !Number.isSafeInteger(best)) return { ok: false, why: `the row of ${player.slice(0, 8)} names a best score that is not a whole number` };
    // THE NAME AS THE ROUND RESULT SHOWS IT: the seat sends the player's own name, else the one made from its key; a row
    // without one is shown by its key's first 8 digits, as the result card does (ResultSummary.cs Who)
    const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : player.slice(0, 8);
    rows.push({ rank: r.rank, player, name, rounds: r.rounds, wins: r.wins, netMsat: net.toString(), net: seasonSats(net),
      sign: net > 0n ? 1 : net < 0n ? -1 : 0, bestScore: best, best: seasonScore(best, game), mine: mineKeys.has(player) });
  }
  // THE SEAT'S ORDER, NOT OURS: season.js ranked the rows (net, wins, best score, then the key), and the page keeps that
  // order by rank - sorting again by anything else would be a second ranking beside the seat's
  rows.sort((a, b) => a.rank - b.rank);
  // ONLY THE PLAYERS AHEAD (2026-10-15: "only show positive entries"): a row whose net over the window is
  // 0 or below is not drawn - the viewer's own included. The seat ranks by net first, so the rows left keep ranks 1, 2, 3 ...
  const ahead = rows.filter((r) => r.sign > 0);
  const behind = rows.length - ahead.length;
  rows.length = 0; rows.push(...ahead);
  const cap = Number.isSafeInteger(limit) && limit > 0 ? limit : SEASON_ROWS_SHOWN;
  const shown = rows.slice(0, cap);
  const own = rows.find((r) => r.mine) || null;
  // THE VIEWER'S OWN ROW BELOW THE TOP when it ranks further down: a player looks for himself first
  if (own && !shown.includes(own)) shown.push(own);
  const name = String(title || '').trim() || game || 'this game';
  const seats = answer.seats && typeof answer.seats === 'object' ? answer.seats : null;
  // FROM HOW MANY NODES: the seat that answered and every other seat whose account it merged (seats.answered), of itself
  // and every seat it asked (seats.asked) - a board from fewer nodes is a board fewer could confirm
  const nodes = answer.scope === 'network' && seats && Number.isSafeInteger(seats.asked) && Number.isSafeInteger(seats.answered)
    && seats.asked >= 0 && seats.answered >= 0
    ? { answered: Math.min(seats.answered, seats.asked) + 1, asked: seats.asked + 1 } : null;
  const last = days === 1 ? 'last day' : `last ${days} days`;
  // OF THE NODES ASKED (kanban #2970, feedback #312): the total is the seats this seat asked on this read (its peers and census), not a fixed
  // count of the network - it can differ between reads, so it says what it counts
  const from = nodes ? `from ${nodes.answered} of the ${nodes.asked} nodes asked` : 'from one node only';
  const header = [name, last, `${seasonCount(rows.length, 'player')} ahead`, from].join(' \u00b7 ');
  const counted = Number.isSafeInteger(answer.rounds) && answer.rounds >= 0 ? answer.rounds : null;
  const leftOut = Number.isSafeInteger(answer.leftOut) && answer.leftOut > 0 ? answer.leftOut : 0;
  const agree = Number.isSafeInteger(answer.agree) && answer.agree > 1 ? answer.agree : null;
  const foot = [counted === null ? null : `${seasonCount(counted, 'round')} counted`,
    leftOut ? `${leftOut} left out (not final yet${agree ? `, or fewer than ${agree} nodes agreed` : ''})` : null,
    agree ? `a round counts once ${agree} nodes hold the same account of it` : null].filter(Boolean).join(' \u00b7 ');
  // MORE: the players ranked below the rows drawn, the viewer's own row (drawn below them) not among them
  const more = rows.length - Math.min(rows.length, cap) - (own && rows.indexOf(own) >= cap ? 1 : 0);
  return { ok: true, title: name, game, days, header, foot, players: rows.length, behind, nodes, rows: shown, mine: own, more,
    empty: rows.length ? null : behind ? `Nobody is ahead at ${name} in the ${last}.` : `Nobody has a counted round of ${name} in the ${last}.` };
}

/** A WINDOW BEING ASKED (kanban #2970, feedback #312): its own header while it loads, never the previous window's rows under it. */
export function seasonAskingHeader({ title = null, game = null, days = 7 } = {}) {
  const name = String(title || '').trim() || game || 'this game';
  return [name, Number(days) === 1 ? 'last day' : `last ${Number(days)} days`, 'asking the nodes \u2026'].join(' \u00b7 ');
}

/** THE LAST BOARD THE SITE KEPT (kanban #941): shown at once, never instead of the nodes' own answer. { ok: false } when there is none yet. */
export async function fetchSeasonSnapshot({ url, game, days, title = null, viewer = [], fetch, timeout, answerMs = 3000 } = {}) {
  try {
    const r = await fetch(`${url}?game=${encodeURIComponent(String(game || ''))}&days=${Number(days)}`, { signal: timeout ? timeout(answerMs) : undefined });
    if (!r || !r.ok) return { ok: false, why: `answered ${r ? r.status : 'nothing'}` };
    const j = await readJsonUpTo(r, SEASON_ANSWER_BYTES_MAX);   // kanban #4761
    return { ...seasonView(j.season, { title, viewer }), keptAt: Number(j.at) || null };
  } catch (e) { return { ok: false, why: e && e.message ? e.message : String(e) }; }
}
/**
 * ONE SEASON FROM THE FIRST SEAT THAT ANSWERS IT, in the order given: a seat that does not answer within `answerMs`, answers
 * anything but 200, sends no JSON or sends one seasonView refuses falls through to the next. Answers the view with the
 * seat it came from, or `{ ok: false, why, tried }` when none answered. `via` maps a seat's URL to the route the page
 * reaches it by (ARENA_ROUTED_URL).
 */
/** How long the season race waits past its first answer for the seats it asked, to confirm each row's key (kanban #3308). */
export const SEASON_CONFIRM_MS = 1500;
// THREE SEATS, AS THE SEASON ITSELF (kanban #4639, audit wf20 c0-collusion-nostr-1): a row's key was confirmed once TWO seats named it, while
// the season counts a round only when 3 seats agree - two colluding fast seats answered at once with their own key under the leader's name,
// the honest seats (22-50 s for a cold network season) were past the 1.5 s window, and every zap to the leader paid the colluders. A key now
// needs the season's agreement of three seats; a row with fewer is keyUnconfirmed (no zap)
export const SEASON_CONFIRM_SEATS = 3;
/** The first view, each row's key the one most answering seats give under its name (kanban #3308); unconfirmed rows marked. */
// ONE SEAT, ONE CONFIRMATION (kanban #3589, audit client-a7-2-2): the views were counted per answering URL, so two paths of one box
// (https://liar.example/a and /b) were the "second seat" #3308 waits for, and confirmed the box's own key under the leader's name. `seatOf(view)`
// names the seat a view came from (fetchSeason: seat-identity.js seatsOf); a seat's views count once, and not at all when they disagree
export function confirmRows(views, seatOf = (v) => v.seat) {
  const first = views[0];
  if (!first || !Array.isArray(first.rows)) return first;
  const rows = first.rows.map((r) => {
    const bySeat = new Map();
    for (const v of views) {
      // A NAME IS NOT A KEY (kanban #4132, audit #4138): names are not unique, so a second key that takes a player's name and ranks above it
      // was every honest seat's first row of that name, and its key moved onto the player's row. Under a name the view shows more than once
      // the row with this row's own key answers; with none of them carrying it, the view names nobody for this row. A row with no name: by its key.
      const same = (v.rows || []).filter((x) => x && (r.name ? x.name === r.name : x.player === r.player));
      // THE ROW, NOT ONLY ITS KEY (kanban #4703, audit wf20 c1-page-nostr-1): that lookup confirmed the key exists under the name, not that it
      // is this row's key - one seat answering first drew the leader's numbers under the copycat's key (leaving the copycat's own small row
      // out), and the honest seats found that key on the copycat's row and confirmed it. Under a shared name the row answering is the one
      // with this row's numbers (rounds, wins, net); with several such rows the one with this row's key; with none, the view names nobody
      const sameNumbers = (x) => x.rounds === r.rounds && x.wins === r.wins && String(x.netMsat) === String(r.netMsat);
      const alike = same.length > 1 ? same.filter(sameNumbers) : same;
      const o = alike.length === 1 ? alike[0] : alike.find((x) => x.player === r.player) || null;
      // (kanban #4785) a view whose seat is null (its URL proved no census key while keys are checked) confirms nothing
      const k = o && typeof o.player === 'string' ? seatOf(v) : null;
      if (k !== null && k !== undefined) { if (!bySeat.has(k)) bySeat.set(k, new Set()); bySeat.get(k).add(o.player); }
    }
    const count = new Map();
    for (const said of bySeat.values()) if (said.size === 1) { const p = [...said][0]; count.set(p, (count.get(p) || 0) + 1); }
    const ranked = [...count].sort((a, b) => b[1] - a[1]);
    const top = ranked[0];
    if (top && top[1] >= SEASON_CONFIRM_SEATS && (ranked.length === 1 || top[1] > ranked[1][1])) return top[0] === r.player ? r : { ...r, player: top[0] };
    return { ...r, keyUnconfirmed: true };
  });
  return { ...first, rows };
}
// `keys`: the network's seat keys (hex; or a function answering them, the page's ARENA_CENSUS_KEYS) and `verify` (BIP-340): a host's URLs are
// separate seats for the confirmation only when each proves one of them (kanban #3589); without them each host is one seat
export async function fetchSeason({ nodes, game, days, title = null, viewer = [], fetch, via = (u) => u, answerMs = SEASON_ANSWER_MS, timeout, race = 1,
  keys = null, verify = null } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > 90)
    return { ok: false, why: 'a season is 1 to 90 whole days', tried: [] };
  if (!game) return { ok: false, why: 'a season is asked for by a game', tried: [] };
  const tried = [];
  const seats = (nodes || []).map((n) => String(n || '').replace(/\/+$/, '')).filter((x) => /^https?:\/\//.test(x));
  const ask = async (seat) => {
    const signal = timeout ? timeout(answerMs) : undefined;
    const r = await fetch(via(seat + seasonPath(game, days)), { cache: 'no-store', signal });
    if (!r || !r.ok) throw new Error(`answered ${r ? r.status : 'nothing'}`);
    const view = seasonView(await readJsonUpTo(r, SEASON_ANSWER_BYTES_MAX), { title, viewer });   // kanban #4761
    if (!view.ok) throw new Error(view.why);
    return { ...view, seat };
  };
  // A ROW'S KEY IS NOT ONE SEAT'S WORD (kanban #3308, audit client-a5-2-1): the first seat to answer decided which key a zap to a named leader paid -
  // a fast seat put its own key under "Satoshi" and every zap's e-cash went to it. The race now waits up to SEASON_CONFIRM_MS past the first
  // answer for the others it asked; a row's key is the one most of the answering seats give under its name (three at least, #4639), and a row whose key
  // no second seat confirms is marked keyUnconfirmed (the page takes no zap to it)
  // (kanban #3589) which seat each URL is, found beside the race: the URLs of one host are one seat unless each proves a seat key
  // ONLY A PROVEN SEAT CONFIRMS (kanban #4785, audit wf20 c2-page-nostr-1): the proofs were asked only where a host had several URLs, and a URL
  // that proved no census key was still a seat by its hostname - so ONE box listed under two DNS names (its kept old address beside a newer one,
  // or two tunnel names), refusing GET /identity at both, was two seats and confirmed its own key under the leader's name, and the zap paid it.
  // With the census keys and `verify` given, every URL is asked for its proof, and a view counts only by the census key its URL proved (each key
  // once); an unproven URL - or a failed census check - confirms nothing. Without keys or verify, each host is one seat as before
  const proving = typeof verify === 'function' && keys !== null && keys !== undefined;
  let grouping = null;
  const seatOfUrl = async () => {
    if (!grouping) grouping = (async () => {
      const ks = !proving ? [] : typeof keys === 'function' ? await keys() : keys;
      const groups = await seatsOf(seats, { keys: Array.isArray(ks) ? ks : [], verify, fetcher: (u, o) => fetch(via(u), o), ask: proving });
      const m = new Map(); for (const g of groups) if (!proving || g.key) for (const u of g.urls) m.set(u, g.id);
      return m;
    })().catch(() => new Map());
    const m = await grouping;
    return (v) => m.get(v.seat) || (proving ? null : `host:${hostOf(v.seat)}`);
  };
  const confirmed = async (views) => confirmRows(views, await seatOfUrl());
  seatOfUrl().catch(() => {});   // started with the race, so it is ready when the first answers are
  // (kanban #4639) LISTENING ON UNTIL CONFIRMED: SEASON_CONFIRM_MS past the first answer the race ends only when every row's key is confirmed;
  // with a row still unconfirmed it keeps counting each later answer of the seats it asked, and ends when all rows are confirmed, when every
  // seat asked has answered or failed, or `answerMs` past the race's start (bounded) - then with the unconfirmed rows marked (no zap)
  const raced = (batch) => new Promise((resolve, reject) => {
    const views = []; let left = batch.length, timer = null, over = false, waiting = false, checking = Promise.resolve();
    const deadline = setTimeout(() => finish(), answerMs + SEASON_CONFIRM_MS);
    const finish = () => { if (over) return; over = true; clearTimeout(deadline); if (timer) clearTimeout(timer); if (!views.length) reject(new Error('none')); else confirmed(views.slice()).then(resolve, reject); };
    const check = () => { checking = checking.then(async () => {
      if (over) return;
      const out = await confirmed(views.slice());
      if (over) return;
      if (!out || !Array.isArray(out.rows) || out.rows.every((r) => !r.keyUnconfirmed)) { over = true; clearTimeout(deadline); resolve(out); return; }
      waiting = true;
    }).catch(() => { waiting = true; }); return checking; };
    for (const seat of batch) ask(seat).then((v) => { if (over) return; views.push(v); if (!timer) timer = setTimeout(check, SEASON_CONFIRM_MS); else if (waiting) check(); },
      (e) => { tried.push({ seat, why: e && e.message ? e.message : String(e) }); })
      .finally(() => { if (--left === 0) checking.then(finish); });
  });
  // A FEW AT ONCE (kanban #941): the first that answers, so one slow seat costs nothing; the rest one by one as before
  const front = seats.slice(0, race > 1 ? race : 0);
  if (front.length) {
    try { return await raced(front); } catch { /* the rest */ }
  }
  // AND THE REST RACED TOO, `race` AT A TIME (kanban #3289, measured on the stage 2026-11-22: a seat builds its network season in 22-50 s,
  // past the page's limit, and the seats after the first four were then asked one by one - two minutes before the board asked again)
  const step = race > 1 ? race : 1;
  for (let i = front.length; i < seats.length; i += step) {
    const batch = seats.slice(i, i + step);
    // A LONE VIEW CONFIRMS NOTHING (kanban #3589): a batch of one seat was returned whole, without confirmRows - every row's key that seat's word
    if (batch.length === 1) { try { return await confirmed([await ask(batch[0])]); } catch (e) { tried.push({ seat: batch[0], why: e && e.message ? e.message : String(e) }); } continue; }
    try { return await raced(batch); } catch { /* the next ones */ }
  }
  return { ok: false, why: tried.length ? 'no node answered the season just now' : 'no node to ask', tried };
}
