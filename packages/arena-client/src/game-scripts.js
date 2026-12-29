// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5990 (owner 2026-12-23: every game but Next Block is open within 2 s of the tap): THE SCRIPTS OF A GAME'S PAGE, LOADED BY THE LOBBY. Of 3.8 to
// 5.0 s from the tap to the game 2.3 to 3 s were the download of the page's scripts, begun only when the page itself was there. They are named by their
// sha256 (/asset/<hash>), the play page checks them (integrity), and the browser keeps them by address and top page: what the lobby reads from the round's
// node is what that node's page then finds. A page runs scripts of its own address only (§25B.3), so they are read from the very node that will host.
import { scriptsOf, sameSite, askList } from './game-prefetch.js';

/** Next Block loads nothing before its tap, and after it by its own loader with its own screen (game-prefetch.js). */
export const ownLoader = (name) => name === 'nextblock';
const SCRIPTS_GAME = /^[0-9a-f]{64}$/;
const SCRIPTS_ORIGIN = /^https?:\/\/[^/]+$/;

/**
 * The browsers that give the frame what the page above it read (measured 2026-12-23 on one site): Chrome sends each file once, also while it still comes. WebKit, so every
 * iPhone browser, fetched all of it a second time beside the first and was slower for it. Firefox is not measured. Only Chromium names itself in userAgentData.
 */
export const sharesWithFrames = (nav) => { try { return nav.userAgentData.brands.some((b) => b.brand === 'Chromium'); } catch { return false; } };

/**
 * How long after the last read the tiles' rounds are read again (kanban #5990: they were read five times and never again, so after five minutes in the lobby nothing was drawn or loaded
 * before a tap). `quietMs`: since the player did something, or came back to the tab. A read is some 0.2 to 0.4 MB of lists, so it gets rarer: in a lobby left alone 5 reads in the first five
 * minutes, 5 in the next ten, then 12 an hour.
 */
export const tileReadGap = (quietMs) => (quietMs < 300e3 ? 60e3 : quietMs < 900e3 ? 120e3 : 300e3);

/** What loading ahead may take: bytes an hour as sent, copies an hour of a game this player never tapped, the slowest line, how long a look is paused by one. */
export const AHEAD_BYTES = 8e6;
export const AHEAD_COPIES = 2;
export const AHEAD_LINE = 250e3;
const AHEAD_HOUR = 3600e3;
const AHEAD_LOOK_MS = 3000;
const AHEAD_CALL_MS = 5000;
const AHEAD_KEPT_MS = 7 * 24 * AHEAD_HOUR;
export const AHEAD_STORE = 'arena.scripts.v1';

/** Whether the browser names a line to leave alone: data saver, a mobile network, or slower than 2 Mbit/s by its own estimate. Unknown (Safari, Firefox): the load measures. */
export const lineSpared = (c) => !!c && (c.saveData === true || c.type === 'cellular' || /^(slow-2g|2g|3g)$/.test(String(c.effectiveType)) || (Number.isFinite(c.downlink) && c.downlink < 2));

/**
 * One per lobby. `here` the lobby's own seat, which names a game's scripts (GET /hosting/client; another seat's answer cannot be read from here).
 * tap({ name, gameId, origin }): the scripts of the node that hosts the tapped round, all at once, and nothing else on the line. Never throws, nothing waits
 * for it: a load that fails is made by the game's page as before.
 * ahead({ ready, wants: [{ name, gameId, origin, soon }] }): the lobby says every second whether it is idle (wallet read, page looked at, no game starting) and
 * which node hosts each game's next round; the files that are not here yet are loaded one after the other, the game played last first. What is here is kept by
 * node and file (`store`), so nothing is loaded twice: a new hosting node is one more copy, and none is left once every node was seen.
 */
export function gameScripts({ here, fetcher = (...a) => globalThis.fetch(...a), shares = () => false, say = () => {}, store = () => null, line = () => null, now = () => Date.now(), stallMs = 30000, doors = undefined } = {}) {
  const lists = new Map(), loads = new Map();   // game -> its scripts' paths; address -> { promise, stop, ahead }
  let tapped = null;   // the node whose scripts the last tap asked for
  const asides = new Set();   // the stops of the small reads beside (aside)
  let last = { at: -Infinity, ready: false, wants: [] }, running = null, slowUntil = 0, badUntil = new Map(), memory = null;
  // { kept: { address: when }, spent: [[when, bytes]], copies: [[when, game@node]], played: { name: when } }; shared by this browser's tabs, read again each time
  const book = () => {
    let b = null; try { b = JSON.parse(store().getItem(AHEAD_STORE)); } catch { b = memory; }
    const t = now(), young = (ms) => ([at]) => Number.isFinite(at) && at <= t && t - at < ms, o = b && typeof b === 'object' ? b : {}, obj = (x) => (x && typeof x === 'object' ? x : {}), arr = (x) => (Array.isArray(x) ? x.filter(Array.isArray) : []);
    return { kept: Object.fromEntries(Object.entries(obj(o.kept)).filter(([, at]) => young(AHEAD_KEPT_MS)([at]))), spent: arr(o.spent).filter(young(AHEAD_HOUR)), copies: arr(o.copies).filter(young(AHEAD_HOUR)), played: obj(o.played) };
  };
  const write = (change) => { const b = book(); change(b); memory = b; try { store().setItem(AHEAD_STORE, JSON.stringify(b)); } catch { /* this page only */ } };
  const listOf = (gameId) => {
    if (!lists.has(gameId)) {
      // one request for it at a time, and none for a while after a 429 (kanban #7562): a list that was refused is asked again by the next beat, which then finds the door shut
      const url = `${here}/hosting/client?game=${gameId}`;
      const p = askList(url, async (anew) => {
        const stop = new AbortController(), timer = setTimeout(() => stop.abort(), stallMs);
        try {
          const r = await fetcher(url, { credentials: 'omit', cache: anew ? 'reload' : 'force-cache', signal: stop.signal });
          if (!r.ok) throw Object.assign(new Error(`the seat names no client: ${r.status}`), { refused: true, status: r.status, retryAfter: r.headers && r.headers.get('retry-after') });
          return await r.text();
        } finally { clearTimeout(timer); }
      }, { now, ...(doors ? { doors } : {}) }).then((html) => [...new Set(scriptsOf(html))]);
      lists.set(gameId, p); p.catch(() => lists.delete(gameId));
    }
    return lists.get(gameId);
  };
  // one file, read whole (a body left unread is not kept by the browser); the same address is never asked twice at once. An `ahead` load pays from the hour's
  // bytes, also when it is cut, and ends by itself when it does not fit or the line turns out slow; one a tap took over (`ahead` false) goes on whatever it costs
  const load = (url, ahead) => {
    const had = loads.get(url); if (had) { if (!ahead) had.ahead = false; return had.promise; }
    const stop = new AbortController(), l = { stop, ahead, promise: null }; loads.set(url, l);
    l.promise = (async () => {
      let bytes = 0, sent = 0, whole = false, timer = null; const t0 = now();
      const arm = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), stallMs); };   // a node that went silent holds nothing up
      try {
        arm();
        const r = await fetcher(url, { mode: 'cors', credentials: 'omit', cache: 'force-cache', priority: ahead ? 'low' : 'high', signal: stop.signal });
        if (!r.ok) throw new Error(`${r.status}`);
        sent = Number(r.headers.get('content-length')) || 0;
        const t1 = now(), body = r.body.getReader(), left = () => AHEAD_BYTES - book().spent.reduce((a, [, n]) => a + Number(n), 0);
        if (l.ahead && sent > left()) { stop.abort(); throw new Error('more than this hour has left'); }
        for (;;) {
          const { done, value } = await body.read(); if (done) break; arm();
          bytes += value.byteLength;
          // without a length the unpacked bytes count, which are never fewer than the sent ones
          if (l.ahead && !sent && bytes > left()) { stop.abort(); throw new Error('more than this hour has left'); }
          if (l.ahead && now() - t1 >= AHEAD_LOOK_MS && bytes / (now() - t1) * 1000 < AHEAD_LINE) { slowUntil = now() + AHEAD_HOUR; stop.abort(); throw new Error('the line is slow: nothing more is loaded ahead for an hour'); }
        }
        whole = true;
        const ms = now() - t0; if (l.ahead && bytes >= 2e5 && (sent || bytes) / Math.max(1, ms) * 1000 < AHEAD_LINE) { slowUntil = now() + AHEAD_HOUR; say('the line is slow: nothing more is loaded ahead for an hour'); }
        return true;
      } finally {
        clearTimeout(timer); loads.delete(url);
        if (l.ahead || whole) write((b) => { if (l.ahead && bytes) b.spent.push([now(), whole && sent ? sent : sent ? Math.min(sent, bytes) : bytes]); if (whole) b.kept[url] = now(); });
      }
    })();
    return l.promise;
  };
  const stopAhead = (origin = null) => { for (const [url, l] of loads) if (l.ahead && !(origin && url.startsWith(`${origin}/`))) l.stop.abort(); };
  const lineFree = () => last.ready && now() - last.at < AHEAD_CALL_MS && now() >= slowUntil && !lineSpared(line());
  const mayLoad = () => shares() && lineFree();
  const stopAsides = () => { for (const s of asides) s.abort(); };
  /**
   * Another small read of the idle lobby under the same rules (kanban #5990: a day's board): the JSON of `url`, or null when nothing may be loaded ahead now, when it does not fit the
   * hour's bytes or when it did not come. Its bytes are paid like a file's; it ends with the idle lobby.
   */
  const aside = async (url) => {
    const left = () => AHEAD_BYTES - book().spent.reduce((a, [, n]) => a + Number(n), 0);
    if (!lineFree() || left() <= 0) return null;
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), stallMs), parts = []; asides.add(stop); let bytes = 0;
    try {
      const t0 = now(), r = await fetcher(url, { mode: 'cors', credentials: 'omit', cache: 'no-store', priority: 'low', signal: stop.signal }); if (!r.ok) return null;
      const body = r.body.getReader();
      for (;;) { const { done, value } = await body.read(); if (done) break; bytes += value.byteLength; parts.push(value); if (bytes > left()) { stop.abort(); return null; } }
      if (bytes >= 5e4 && bytes / Math.max(1, now() - t0) * 1000 < AHEAD_LINE) { slowUntil = now() + AHEAD_HOUR; say('the line is slow: nothing more is loaded ahead for an hour'); }
      return JSON.parse(await new Blob(parts).text());
    } catch { return null; } finally { clearTimeout(timer); asides.delete(stop); if (bytes) write((b) => { b.spent.push([now(), bytes]); }); }
  };
  /** The next file to load ahead: { url, copy } or null. */
  const nextFile = async () => {
    const b = book(), newest = Object.entries(b.played).sort((x, y) => y[1] - x[1])[0];
    const rank = (w) => (newest && w.name === newest[0] ? 0 : 2) + (w.soon ? 0 : 1);
    for (const w of last.wants.map((x, i) => [rank(x), i, x]).sort((x, y) => x[0] - y[0] || x[1] - y[1]).map((x) => x[2])) {
      if (ownLoader(w.name) || !SCRIPTS_GAME.test(String(w.gameId)) || !SCRIPTS_ORIGIN.test(String(w.origin)) || !sameSite(here, w.origin) || badUntil.get(w.origin) > now()) continue;
      const copy = `${w.name}@${w.origin}`, mine = b.copies.filter(([, c]) => String(c).startsWith(`${w.name}@`)).map(([, c]) => c);
      if (!b.played[w.name] && !mine.includes(copy) && new Set(mine).size >= AHEAD_COPIES) continue;
      let list; try { list = await listOf(w.gameId); } catch { continue; }
      const path = list.find((p) => !b.kept[w.origin + p]);
      if (path) return { url: w.origin + path, origin: w.origin, copy };
    }
    return null;
  };
  const run = async () => {
    for (;;) {
      if (!mayLoad()) return;
      if (book().spent.reduce((a, [, n]) => a + Number(n), 0) >= AHEAD_BYTES) return;
      const f = await nextFile();
      if (!f || !mayLoad()) return;
      if (!book().copies.some(([, c]) => c === f.copy)) write((b) => { b.copies.push([now(), f.copy]); });
      try { await load(f.url, true); } catch (e) {
        if (!mayLoad()) return;
        // a node that is down, or a file this hour has no room for: not asked again every second
        badUntil.set(f.origin, now() + AHEAD_HOUR / 6); say(`ahead from ${f.origin}: ${e && e.message ? e.message : e}`);
      }
    }
  };
  const ahead = ({ ready, wants = [] }) => {
    last = { at: now(), ready: !!ready, wants };
    if (!lineFree()) stopAsides();
    if (!mayLoad()) { stopAhead(); return; }
    if (!running) running = run().catch(() => {}).then(() => { running = null; });
  };
  /** The search for the round's node ended: at `origin`, or nowhere (null). What the tap asked of another node ends, also what it had not asked yet. */
  const picked = (origin) => { if (tapped && tapped.origin === origin) return; tapped = null; for (const [url, l] of loads) if (!l.ahead && !(origin && url.startsWith(`${origin}/`))) l.stop.abort(); };
  const tap = async ({ name, gameId, origin }) => {
    const mine = tapped = { origin };
    try {
      last = { at: -Infinity, ready: false, wants: [] }; stopAsides();
      write((b) => { if (name) b.played[name] = now(); });
      const ok = shares() && !ownLoader(name) && SCRIPTS_GAME.test(String(gameId)) && SCRIPTS_ORIGIN.test(String(origin)) && sameSite(here, origin);
      // the line is the tapped game's: every other load ends, a tap's before too
      for (const [url, l] of loads) if (!ok || !url.startsWith(`${origin}/`)) l.stop.abort();
      if (!ok) return false;
      const t0 = now(), list = await listOf(gameId); if (tapped !== mine) return false;
      const got = await Promise.allSettled(list.map((p) => load(origin + p, false)));
      say(`scripts of ${origin} beside the tap: ${got.filter((x) => x.status === 'fulfilled').length} of ${list.length} in ${now() - t0} ms`);
      return got.every((x) => x.status === 'fulfilled');
    } catch (e) { say('no scripts beside the tap: ' + (e && e.message ? e.message : e)); return false; }
  };
  /** Whether nothing is left to load ahead of these rounds' games: every script of each is kept, or this browser or line takes none (kanban #7690). */
  const stands = async (wants) => {
    if (!shares() || now() < slowUntil || lineSpared(line())) return true;
    for (const w of wants) { if (ownLoader(w.name) || badUntil.get(w.origin) > now()) continue; let list; try { list = await listOf(w.gameId); } catch { continue; } const b = book(); if (list.some((p) => !b.kept[w.origin + p])) return false; }
    return true;
  };
  return { tap, picked, ahead, aside, free: lineFree, stands };
}
