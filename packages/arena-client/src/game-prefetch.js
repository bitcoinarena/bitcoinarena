// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6029: A GAME'S FILES FETCHED BEFORE THE ROUND IS SEATED, ONCE FOR EVERY SEAT. A hosted game's files are named by their sha256
// (/asset/<hash>) and every reader checks the bytes, so one fixed seat may serve them to the page of any seat. The browser keys its cache by the
// top-level site and the URL: the lobby and every hoster's play page are one site, so a file fetched here from the fixed seat is the play page's
// cache hit when its shell asks that same URL. Next Block's client is ~29 MB; at 300 KB/s it never loaded inside the ~65 s from seated to start.

const ASSET = /^\/asset\/[0-9a-f]{64}$/;

/**
 * The files a hosted client loads at its start, in the order worth fetching (scripts first, then the Unity build: framework, code, data),
 * read from its client.html bytes (GET /hosting/client?game=<id>). Pure. Only /asset/<64 hex> paths; anything else is left out.
 * @param {string} html
 * @param {{ astc?: boolean }} [o] astc: the build's dataAstc in place of data (the shell picks it on a device with ASTC textures)
 * @returns {string[]}
 */
export function prefetchListOf(html, { astc = false } = {}) {
  const out = [];
  const add = (p) => { if (typeof p === 'string' && ASSET.test(p) && !out.includes(p)) out.push(p); };
  const s = String(html || '');
  for (const m of s.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)) add(m[1]);
  const b = /"build":(\{[^{}]*\})/.exec(s);
  if (b) {
    let build = null; try { build = JSON.parse(b[1]); } catch { build = null; }
    if (build) { add(build.loader); add(build.framework); add(build.code); add(astc && build.dataAstc ? build.dataAstc : build.data); }
  }
  return out;
}

/**
 * THE GAMES WHOSE STAKE WAITS FOR THEIR FILES, from this version on (kanban #6029, owner 2026-12-21: "Es darf nicht an der Bandbreite scheitern und an
 * timeouts"): the client of such a version asks the lobby's seat for its files first, so what is loaded here is loaded for the play page. An older
 * version fetches them again from its hoster: waiting here would only load twice.
 */
export const LOAD_FIRST_FROM = Object.freeze({ nextblock: 15 });
export const loadsFirst = ({ name, version } = {}) => Object.prototype.hasOwnProperty.call(LOAD_FIRST_FROM, name) && Number(version) >= LOAD_FIRST_FROM[name];

/** A file is asked again when no byte came for this long; a slow file that still moves is never cut. */
export const LOAD_STALL_MS = 30000;
const RETRY_MS = 3000;
/** A seat that brings no byte for this long is not waited for alone: the next one of the round is asked beside it (kanban #7655). */
export const BESIDE_MS = 3000;
/** The most a line that was slow to its first byte adds to that: a seat that hangs may cost no more. */
const FIRST_MOST_MS = 10000;
/** A seat that had nothing, or not the right bytes, is asked after the others for this long. */
const BAD_MS = 60000;
/** Whether the bytes of `/asset/<hash>` are that file: its name is their sha256. True where the browser has no digest (a page that is not https): the game's page checks them again. */
export async function rightBytes(parts, path) { const h = await sha256Of(parts); return h === null || h === String(path).slice(-64); }
async function sha256Of(parts) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle; if (!subtle) return null;
  return [...new Uint8Array(await subtle.digest('SHA-256', await new Blob(parts).arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/**
 * THE LIST FROM ANOTHER SEAT (kanban #7655: the lobby's own seat had left the version out and answered 404 every 3 s, for ever). A page may not read another seat's
 * /hosting/client, but its /plugin, which holds the client whole (Next Block 18: 665 kB for 10 kB), so only when the own seat fails. `clients`: the hashes the game's
 * signed manifest names - nothing else is taken. One seat after the other, the next one beside a seat that is silent for `besideMs`. The html, or null. `ended`: nobody waits for it any more.
 */
function listElsewhere({ seats, gameId, clients, fetcher, besideMs = BESIDE_MS, stallMs = LOAD_STALL_MS, mostBytes = 24e6, ended }) {
  return new Promise((done) => {
    const queue = [...seats], open = new Set(); let tick = null;
    const end = (html) => { clearInterval(tick); for (const x of open) x.stop.abort(); open.clear(); queue.length = 0; done(html); };
    ended.addEventListener('abort', () => end(null), { once: true });
    const next = () => { if (queue.length) ask(queue.shift()); else if (!open.size) end(null); };
    const ask = async (seat) => {
      const x = { stop: new AbortController(), heard: Date.now(), bytes: 0 }; open.add(x);
      try {
        const r = await fetcher(`${seat}/plugin?game=${gameId}&v=2`, { mode: 'cors', credentials: 'omit', signal: x.stop.signal }); if (!r.ok) throw new Error(`${r.status}`);
        const body = r.body.getReader(), parts = [];
        for (;;) {
          const { done: whole, value } = await body.read(); if (whole) break;
          if (!x.bytes) for (const o of open) if (o !== x && !o.bytes) { o.stop.abort(); open.delete(o); }
          x.heard = Date.now(); x.bytes += value.byteLength; parts.push(value); if (x.bytes > mostBytes) throw new Error('too much');
        }
        for (const c of JSON.parse(await new Blob(parts).text()).clients || []) {
          const b = Uint8Array.from(atob(String(c.body)), (ch) => ch.charCodeAt(0)), h = await sha256Of([b]);
          if (h && clients.includes(h)) { if (open.has(x)) end(new TextDecoder().decode(b)); return; }
        }
        throw new Error('not the client the game names');
      } catch { x.stop.abort(); if (open.delete(x)) next(); }
    };
    tick = setInterval(() => {
      const quiet = (x) => Date.now() - x.heard; for (const x of [...open]) if (quiet(x) >= stallMs) { x.stop.abort(); open.delete(x); }
      if (![...open].some((x) => quiet(x) < besideMs)) next();
    }, Math.min(250, besideMs / 4));
    next();
  });
}
const LOADS = new Map();
/** After a 429 to the list of a game's files the seat is not asked for it again for this long, or as long as its Retry-After says, at most the second (kanban #7562). */
export const LIST_WAIT_MS = 30000;
export const LIST_WAIT_MOST_MS = 60000;
const LIST_DOORS = new Map();   // the list's address -> { asking, until, anew }
/**
 * THE LIST OF A GAME'S FILES, ONE REQUEST AT A TIME, AND NONE FOR A WHILE AFTER A 429 (kanban #7562, 2026-12-24: the lobby asked a refusing seat about three
 * times a second, so its 60 a minute for an address never emptied and two players behind one address waited 3 minutes for Next Block's files). `url` is a seat's
 * GET /hosting/client?game=; `ask(anew)` makes the one request, answers its text or throws with `status` and `retryAfter`; `anew`: the last one was refused, so
 * not the answer the browser may have kept of it. Whoever asks while it is out gets its answer; within the wait nothing goes out and the call throws with `waitMs`.
 */
export function askList(url, ask, { now = () => Date.now(), doors = LIST_DOORS } = {}) {
  let door = doors.get(url); if (!door) doors.set(url, (door = { asking: null, until: 0, anew: false }));
  if (door.asking) return door.asking;
  const left = door.until - now();
  if (left > 0) return Promise.reject(Object.assign(new Error('429'), { status: 429, refused: true, waitMs: left }));
  door.asking = Promise.resolve().then(() => ask(door.anew)).then((text) => { door.asking = null; door.anew = false; return text; }, (e) => {
    door.asking = null;
    if (e && e.refused) door.anew = true;
    if (e && e.status === 429) {
      const after = Number(e.retryAfter);
      e.waitMs = after > 0 ? Math.min(after * 1000, LIST_WAIT_MOST_MS) : LIST_WAIT_MS;
      door.until = now() + e.waitMs;
    }
    throw e;
  });
  return door.asking;
}

/**
 * THE SIZE OF EVERY FILE ONCE LOADED (kanban #7566), by its path, which is the hash of its bytes, so it never changes. WebKit drops the stored copy of an address when a HEAD goes to it: a file
 * that was loaded came over the line again on the game's page, after the stake. So a HEAD goes out only for a file no load of this browser has named a size of, never for one that is
 * being read, and one still under way ends before that file is read (HEADS).
 */
const SIZES = new Map(), SIZES_KEY = 'arena.load.sizes.v1', SIZES_KEPT = 64;
const HEADS = new Map();   // address -> the AbortController of its HEAD
const sizesStore = () => { try { return globalThis.localStorage || null; } catch { return null; } };
const sizesRead = (known) => {
  if (known !== SIZES || SIZES.size) return;
  try { for (const [p, n] of Object.entries(JSON.parse(sizesStore().getItem(SIZES_KEY) || '{}'))) if (Number(n) > 0) SIZES.set(p, Number(n)); } catch { /* none kept */ }
};
const sizeKeep = (known, path, n) => {
  if (!(n > 0) || known.get(path) === n) return;
  known.delete(path); known.set(path, n); while (known.size > SIZES_KEPT) known.delete(known.keys().next().value);
  if (known === SIZES) try { sizesStore().setItem(SIZES_KEY, JSON.stringify(Object.fromEntries(SIZES))); } catch { /* this page only */ }
};
/** How long a file's size is asked for (HEAD), and the time the shown speed is the mean of. */
export const LOAD_SIZE_MS = 4000;
export const LOAD_SPEED_MS = 5000;
const LOAD_GAP_MS = 2000;

/**
 * Load a game's start files from one seat into the browser cache, one at a time. `listFrom` (the lobby's own seat) answers the client whose list of
 * files is read: another seat's GET /hosting/client is not readable from here. One load per game, seat and kind; a moving file is never cut, a stall
 * or a failure is asked again - `giveUp` tries in a row without a byte end it `dead` (that seat is down: the caller takes another). With `giveUp` a seat that has not
 * got a file (404), or gives other bytes under its name, is `dead` at once and `gone` says why (kanban #7655). end() stops it. quiet() is how long no byte came, null before a file was asked for.
 * Answers { gameId, seat, bytes, total, files, count, ready, dead, tries, promise } and, for the loading screen (kanban #6128): rows (each file's
 * { path, size, got, done }), after (the { path, size } of the seat's scripts that follow this load), came (bytes read so far) and asking.
 * @param {{ seat: string, gameId: string, listFrom?: string, scriptsOnly?: boolean, astc?: boolean, fetcher?: typeof fetch, loads?: Map, stallMs?: number, retryMs?: number, giveUp?: number, sizes?: boolean, sizeMs?: number }} o
 */
export function loadGame({ seat, gameId, listFrom = seat, fetcher = globalThis.fetch, astc = false, scriptsOnly = false, loads = LOADS, stallMs = LOAD_STALL_MS, retryMs = RETRY_MS, giveUp = Infinity, sizes = true, sizeMs = LOAD_SIZE_MS, ended = null, page = null, node = '', known = SIZES, now = () => Date.now(), right = rightBytes, clients = [], others = [], besideMs = BESIDE_MS,
  pause = (ms) => new Promise((ok) => setTimeout(ok, ms)), doors = loads === LOADS ? LIST_DOORS : (loads.doors || (loads.doors = new Map())) }) {
  const clean = (x) => String(x || '').replace(/\/+$/, ''), origin = clean(seat), list0 = clean(listFrom), id = String(gameId || '').toLowerCase();
  if (!/^https?:\/\//.test(origin) || !/^https?:\/\//.test(list0) || !/^[0-9a-f]{64}$/.test(id)) return null;
  const held = `${id}@${origin}${scriptsOnly ? '#scripts' : ''}`;
  if (loads.has(held)) return loads.get(held);
  const load = { gameId: id, seat: origin, node, scriptsOnly, bytes: 0, total: 0, files: 0, count: 0, ready: false, dead: false, tries: 0, promise: null, rows: [], after: [], came: 0, asking: false, movedMs: 0, dry: 0, firstMs: 0, gone: '' };
  const cut = new AbortController(); let heard = 0, asked = 0;   // when a byte came last, when this file was asked for
  if (ended) { if (ended.aborted) cut.abort(); else ended.addEventListener('abort', () => cut.abort(), { once: true }); }
  load.end = () => { if (load.ready) return; load.dead = true; if (loads.get(held) === load) loads.delete(held); cut.abort(); };
  load.quiet = () => (heard ? Date.now() - heard : null);
  loads.set(held, load); sizesRead(known);
  // one read, whole: the bytes counted as they come, cut only when none comes for stallMs
  // `anew`: a seat that REFUSED is asked itself again (kanban #6050, devnet 2026-12-22: one 429 was kept by the browser, `force-cache` gave it back
  // every 3 s and no second request ever left - `Loading the game (starting)` for good). A file cut on its way keeps what the browser holds of it
  const read = async (url, onBytes, anew) => {
    const stop = new AbortController(); let timer = null, seen = 0; if (cut.signal.aborted) stop.abort(); else cut.signal.addEventListener('abort', () => stop.abort(), { once: true });
    // THE TIME THE LINE NEEDS (kanban #7557): a tab that slept or a line that stood still in the load says nothing of the next one, so a gap counts for LOAD_GAP_MS at most
    let last = now(); const beat = () => { const t = now(); load.movedMs += Math.min(Math.max(0, t - last), LOAD_GAP_MS); last = t; };
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), stallMs); };
    try {
      arm(); { const h = HEADS.get(url); if (h) h.abort(); }
      const r = await fetcher(url, { mode: 'cors', cache: anew ? 'reload' : 'force-cache', credentials: 'omit', signal: stop.signal }); beat();
      if (!r.ok) throw Object.assign(new Error(`${r.status}`), { refused: true, wrong: r.status === 404 || r.status === 410, status: r.status, retryAfter: r.headers && r.headers.get('retry-after') });
      const size = Number(r.headers.get('content-length')) || 0, parts = [], body = r.body.getReader(); onBytes(0, size);
      for (;;) { arm(); const { done, value } = await body.read(); beat(); if (done) break; parts.push(value); seen += value.byteLength; onBytes(seen, size); }
      return parts;
    } finally { clearTimeout(timer); }
  };
  const untilRead = async (url, onBytes, most = Infinity, once = read, over = () => false) => {
    for (let dry = 0, anew = false; ;) {
      if (cut.signal.aborted || over()) return null;   // ended in the pause before this try: nothing more goes over the line
      let moved = false;
      try { return await once(url, (seen, size) => { if (seen > 0) moved = true; onBytes(seen, size); }, anew); } catch (e) {
        if (cut.signal.aborted) return null;
        anew = !!(e && e.refused); if (anew) load.refused = true;
        load.tries += 1; onBytes(0, 0); dry = moved ? 0 : dry + 1; load.dry = dry;
        if (e && e.wrong && most < Infinity) { load.gone = String(e.message); return null; }
        if (dry >= most) return null;
        await pause((e && e.waitMs) || retryMs);
      }
    }
  };
  // the list is read through its one door (kanban #7562): shared with the lobby's other asks of it, and left alone for a while after a 429
  const listRead = (url, onBytes, anew) => askList(url, async (again) => {
    const parts = await read(url, onBytes, anew || again), h = clients.length ? await sha256Of(parts) : null;
    if (h && !clients.includes(h)) throw Object.assign(new Error('not the client the game names'), { refused: true });
    return new TextDecoder().decode(await new Blob(parts).arrayBuffer());
  }, { now, doors });
  // the own seat's, and once it has failed or is silent for `besideMs` another seat's beside it. One the manifest names is kept for the page's next loads
  const pages = loads.pages || (loads.pages = new Map()), asks = loads.pageAsks || (loads.pageAsks = new Map());
  const listed = async () => {
    if (pages.has(id)) return pages.get(id);
    let got = null, mine = null; const t0 = Date.now(), own = untilRead(`${list0}/hosting/client?game=${id}`, () => {}, Infinity, listRead, () => got !== null);
    const elsewhere = async () => {
      while (got === null && !cut.signal.aborted && !load.tries && Date.now() - t0 < besideMs) await new Promise((ok) => setTimeout(ok, Math.min(100, besideMs / 4)));
      while (got === null && !cut.signal.aborted) {
        if (!asks.has(id)) {
          const a = { waits: 0, stop: new AbortController() }; asks.set(id, a);
          a.said = listElsewhere({ seats: others, gameId: id, clients, fetcher, besideMs, stallMs, ended: a.stop.signal }).finally(() => { if (asks.get(id) === a) asks.delete(id); });
        }
        mine = asks.get(id); mine.waits += 1; const html = await mine.said; if (html !== null) return html; mine = null;
        await pause(LIST_WAIT_MS);
      }
      return new Promise(() => {});   // the own seat's has come
    };
    // the list has come, or this load is over: the other seats' answer is ended with the last load that waited for it (critic: 665 kB beside the game's files on a slow line)
    const leave = () => { const a = mine; mine = null; if (a && !(a.waits -= 1)) { if (asks.get(id) === a) asks.delete(id); a.stop.abort(); } };
    cut.signal.addEventListener('abort', leave, { once: true });
    got = await (clients.length && others.length ? Promise.race([own, elsewhere()]) : own); leave();
    if (got !== null && clients.length) pages.set(id, got);
    return got;
  };
  // THE SIZES, ASKED BESIDE THE DOWNLOAD (kanban #6128): the bar needs the whole before the last file starts. Never waited for; a size that does
  // not come stays unknown until that file's own answer names it
  const askSizes = (reading) => {
    const wanted = new Map();
    for (const row of [...load.rows, ...load.after]) if (!row.size && row.path !== reading) wanted.set(row.path, [...(wanted.get(row.path) || []), row]);
    load.asking = true;
    Promise.all([...wanted].map(async ([path, rows]) => {
      const stop = new AbortController(), timer = setTimeout(() => stop.abort(), sizeMs); HEADS.set(origin + path, stop);
      try {
        const r = await fetcher(origin + path, { method: 'HEAD', mode: 'cors', cache: 'force-cache', credentials: 'omit', signal: stop.signal });
        const n = r.ok ? Number(r.headers.get('content-length')) || 0 : 0;
        for (const row of rows) if (n && !row.size) row.size = n;
      } catch { /* left unknown */ } finally { clearTimeout(timer); if (HEADS.get(origin + path) === stop) HEADS.delete(origin + path); }
    })).then(() => { load.asking = false; });
  };
  load.promise = (async () => {
    const html = load.page = page || await listed();
    if (html === null) throw new Error('the load was ended before its list came');
    // the framework is in both: Unity fetches it (from the files' seat) and runs it (from the hoster's)
    const own = scriptsOf(html), list = scriptsOnly ? nearOf(html) : prefetchListOf(html, { astc }).filter((x) => !own.includes(x)); load.count = list.length;
    load.rows = list.map((path) => ({ path, size: sizes ? known.get(path) || 0 : 0, got: 0, done: false }));
    load.after = scriptsOnly ? [] : nearOf(html).map((path) => ({ path, size: sizes ? known.get(path) || 0 : 0 }));
    let before = 0;
    // what came is the file it is asked by the name of, or the seat has not got it
    const whole = async (url, onBytes, anew) => { asked = Date.now(); if (!heard) heard = asked; const parts = await read(url, onBytes, anew); if (right && !(await right(parts, url))) throw Object.assign(new Error('other bytes than its name says'), { refused: true, wrong: true }); return parts; };
    for (const [i, p] of list.entries()) {
      const row = load.rows[i];
      let last = 0;
      const getting = untilRead(origin + p, (seen, size) => {
        load.came += Math.max(0, seen - last);
        if (seen > last) { heard = Date.now(); load.dry = 0; if (!last) load.firstMs = loads.firstMs = Math.max(load.firstMs, heard - asked); }
        last = seen;
        if (size) { row.size = size; sizeKeep(known, p, size); }
        // never more of a file than its size (a packed answer reads longer), never less than before (a file asked again starts at 0)
        row.got = Math.max(row.got, row.size ? Math.min(seen, row.size) : seen);
        load.bytes = before + seen; load.total = Math.max(load.total, before + Math.max(size, seen));
      }, giveUp, whole);
      if (i === 0 && sizes) askSizes(p);   // after the first file is asked for, so nothing stands before it; its own answer names its size
      const got = await getting;
      if (!got) { load.dead = true; if (loads.get(held) === load) loads.delete(held); return load; }
      row.size = row.size || last; row.got = row.size; row.done = true;
      before += last; load.bytes = before; load.files += 1;
    }
    load.total = before; load.ready = true;
    return load;
  })();
  return load;
}

/** The client's own script files (`<script src="/asset/...">`): its page runs scripts of its own seat only. */
export const scriptsOf = (html) => [...String(html || '').matchAll(/<script\b[^>]*\bsrc="(\/asset\/[0-9a-f]{64})"/gi)].map((m) => m[1]);
/** What the play page can take from its own seat only: its scripts and the Unity framework, which runs from a script tag. */
export function nearOf(html) {
  const f = /"framework":"(\/asset\/[0-9a-f]{64})"/.exec(String(html || ''));
  return [...new Set([...scriptsOf(html), ...(f ? [f[1]] : [])])];
}

/** Tries without a byte after which a seat counts as down for the load. */
export const SEAT_TRIES = 3;
/** A round refused for that is looked at again by a tap after this long, not refused for good: the browser's store is asked, nothing is loaded (stillUnkept). */
export const KEPT_AGAIN_MS = 10000;
/** A browser that keeps nothing (private window, full storage) is let in only when loading it all again takes no longer than this. */
export const AGAIN_MS = 20000;
/** The check's own timer rang this much late: the tab slept, and the check says nothing about the store. */
export const SLEPT_MS = 1000;
/**
 * Whether what a page at `here` fetches from `origin` is found by that node's page in a frame of it (kanban #6885): a browser keeps files per top page's AND
 * frame's site, so only when both are one site. The page has no list of public suffixes: the same host, or three common labels at least (a.net.x.org and
 * b.net.x.org). Too strict loads nothing; two operators under one public suffix (a.github.io, b.co.uk) are never taken for one site.
 */
export function sameSite(here, origin) {
  let a, b; try { a = new URL(here); b = new URL(origin); } catch { return false; }
  if (a.protocol !== b.protocol) return false;
  if (a.hostname === b.hostname) return true;
  if ([a, b].some((u) => /^[\d.]+$|:/.test(u.hostname))) return false;
  const x = a.hostname.split('.').reverse(), y = b.hostname.split('.').reverse(); let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return n >= 3;
}
/** Bytes a ms (12.5 MB/s) from which on a load is not taken for one over the line: it may have come out of the browser's store. */
const LINE_FASTEST = 12500;
const ROUNDS = new Map();
/** How many of the next rounds a seat is chosen for, and a round without the files' seat is left out for: these cover the 4 minutes a slow line needs. */
const NEXT_ROUNDS = 3;
/** The files are here, and the round open now has not got their seat. Begins as the tile's words for a tap that does not run out while it waits. */
const LOADED_WORDS = 'Your game is ready. You join the next round by yourself.';
/** The seat this browser got a game's files from last, else those of the last game: another version has most of them. `old`: it loaded some before seats were remembered: from the lobby's own, wherever that was in the round. */
const SEATS_KEY = 'arena.load.seats.v1';
const seatsRead = () => { try { return JSON.parse(sizesStore().getItem(SEATS_KEY) || 'null'); } catch { return null; } };
const SEATS = { get: (id) => { const m = seatsRead() || {}; return m[id] || Object.values(m).at(-1) || ''; }, old: () => { sizesRead(SIZES); return !seatsRead() && SIZES.size > 0; },
  set: (id, seat) => { try { const { [id]: _, ...rest } = seatsRead() || {}; sizesStore().setItem(SEATS_KEY, JSON.stringify(Object.fromEntries([...Object.entries(rest).slice(-7), [id, seat]]))); } catch { /* this page only */ } } };
const UNKEPT = new Map();   // game -> { why, seat, path }: this browser was shown not to keep its files (kanban #6910)
/**
 * Whether what was shown still holds, without a byte over the line (kanban #6910: in a private window each tap loaded the whole game again, 140 MB in five minutes, to be refused again).
 * The store alone is asked for the biggest file; only a page of the same address may ask so, so files that came from another seat stay refused until the page is loaded anew.
 */
async function stillUnkept(no, here, fetcher, ms = 3000) {
  if (no.seat !== here || !no.path) return true;
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), ms);
  try { const r = await fetcher(here + no.path, { cache: 'only-if-cached', mode: 'same-origin', credentials: 'omit', signal: stop.signal }); return !r.ok; } catch { return true; } finally { clearTimeout(timer); stop.abort(); }
}

/**
 * A file the browser does not have, looked for when the check's time is over (20 looks, 4 s): the seat answered for it, a refusal, or its bytes came and it is
 * still not done when the looks are over. Kept files, all of them, are read in well under a second, also after a store that hung or a tab that slept goes on;
 * a read that stands still shows nothing. Null: nothing was shown. `late`: bytes came and all was done within the looks - a store that went on again, or a line
 * that needs a little more than the check's time: the second time in a row it is the line (critic: 23 MB over it every 22 s, neither let in nor refused).
 */
async function lacks(checks, lookMs) {
  const now = () => [...checks.values()].find((x) => !x.ready && !x.dead), came = () => [...checks.values()].reduce((n, x) => n + x.came, 0), first = came();
  let grown = false;
  for (let i = 0; i < 20 && now() && !now().refused; i++) { await new Promise((ok) => setTimeout(ok, lookMs)); if (i < 14 && came() > first) grown = true; }
  const l = now(), row = l && (grown || l.refused) && l.rows.find((x) => !x.done), big = [...checks.values()][0];
  if (!l && big && came() > first) return { seat: big.seat, path: [...big.rows].sort((x, y) => y.size - x.size)[0]?.path, late: true };
  return row ? { seat: l.seat, path: row.path } : null;
}

/**
 * ALL OF A ROUND'S FILES BEFORE ITS STAKE (kanban #6029). The play page may ask the round's own seats only (§25B.3, its connect-src), so the big files
 * come from one of them: a seat they were loaded from before, else one they are coming from, else the lobby's own seat, else the hosters by rank; the scripts come from the first
 * hoster that delivers them (`host`), the page runs scripts of its own address only. A seat that is down is left for the next, and one that brings no byte for `besideMs` is
 * not waited for alone (kanban #7655: 44 s at a first hoster that hung, and the round was missed): the next is asked beside it, and the first that brings bytes goes on alone, so
 * the files never come from two at once. The wait grows with what a change would load again: twice the time the last seat needed to a first byte, or what the seat's bytes took so far. `hosters()` answers the ranked hosters
 * ({ origin }) and may fail while the committee is not drawn: the next call asks again. One state per round:
 * { ready, load (the running one), big (the big files' load, once it is done), filesFrom, host, why, againMs (what the game's page may still have to load) }.
 * `top`: the address of the tab, by whose site the browser keeps the files; '' in a frame of another page.
 * One round is asked for at a time: asking for another of the same game leaves the earlier one that is not ready. On a slow line several rounds pass while the
 * big files come; each went on to its own hoster's scripts and its own check, all at once (300 KB/s, 2026-12-23: 6.7 MB from five seats) before the one
 * still open. A left round stops after what all share; asked for again, it starts anew and finds that there.
 * THE FILES ARE LOADED ONCE (kanban #7667, live 2026-12-26, two players on one line of 500 KB/s, 5.7 minutes to the game): the next round is drawn from other seats and its game's page can ask those
 * only, so without the seat the files were coming from it began them anew at another, and the load of the round before went on beside it. `later()`: the node keys of the next rounds' seats, soonest
 * first, as the lobby's list names them. The files come from the seat that is in most of them; a round without that seat is left out (`out`: nothing is loaded for it) while one of the
 * next has it. Else, or when they have taken no longer than `againMs`, they come from a seat of the new round, and the load no round asks for any more ends: never two at once. The seat a
 * browser got them from is remembered and asked first the next time (`seats`), so he who comes back finds them there.
 */
export function loadRound({ roundId, gameId, here, hosters, astc = false, rounds = ROUNDS, loads = LOADS, unkept = UNKEPT, now = () => Date.now(), giveUp = SEAT_TRIES, againMs = AGAIN_MS, top = here, besideMs = BESIDE_MS, later = () => [], seats = SEATS, ...rest }) {
  const held = rounds.get(roundId), game = String(gameId).toLowerCase();
  for (const x of rounds.values()) if (x.game === game) x.left = x !== held;
  if (held && !(held.why && now() - held.whyAt > KEPT_AGAIN_MS) && !(held.out && held.load.dead)) return held;
  const st = { game, left: false, out: false, get words() { return this.out && this.load.ready ? LOADED_WORDS : ''; }, ready: false, load: null, big: null, filesFrom: null, host: null, why: '' }, stay = () => { if (st.left) throw new Error('another round is asked for'); };
  rounds.set(roundId, st);
  st.promise = (async () => {
    try {
      const no = unkept.get(String(gameId).toLowerCase());
      if (no && await stillUnkept(no, String(here || '').replace(/\/+$/, ''), rest.fetcher || globalThis.fetch)) { st.whyAt = now(); st.why = no.why; return st; }
      const drawn = ((await hosters()) || []).filter((h) => h && h.origin), at = [...new Set(drawn.map((h) => h.origin))], nodeOf = new Map(drawn.map((h) => [h.origin, h.node || '']));
      stay();   // its seats were drawn after another round was asked for: it would end that one's load
      const id = String(gameId).toLowerCase(), have = (o) => { const l = loads.get(`${id}@${o}`); return !!(l && l.ready); }, hasJs = (o) => have(`${o}#scripts`);
      // a new round opens every 90 s, a slow line needs longer: the seat the files are coming from now goes on before one that would start them anew (critic 12-22)
      const came = (o) => { const l = loads.get(`${id}@${o}`); return l && !l.ready && !l.dead ? l.came || 0 : 0; };
      let next = []; try { next = (later() || []).slice(0, NEXT_ROUNDS); } catch { /* a wish, no need */ }
      const isIn = (node) => (node ? next.filter((keys) => keys.includes(node)).length : 0), once = (list) => list.filter((o, i, a) => a.indexOf(o) === i);
      const going = at.filter((o) => have(o) || came(o) > 0), away = at.length ? [...loads.values()].filter((l) => l.gameId === id && !l.scriptsOnly && !l.dead && !at.includes(l.seat)) : [];
      const kept = going.length ? null : away.filter((l) => l.came > 0 && l.movedMs > againMs && isIn(l.node)).sort((x, y) => y.ready - x.ready || y.came - x.came)[0];
      if (kept) { st.load = kept; st.out = true; return st; }
      for (const l of away) if (!l.ready) { l.over = true; l.end(); }
      const was = seats.get(id) || (seats.old() ? here : ''), others = once([...(at.includes(here) ? [here] : []), ...at]).sort((x, y) => isIn(nodeOf.get(y)) - isIn(nodeOf.get(x)));
      const order = once([...at.filter(have), ...going.sort((x, y) => came(y) - came(x)), ...at.filter((o) => o === was), ...others]);
      const bad = loads.bad || (loads.bad = new Map()), isBad = (o) => bad.get(`${id}@${o}`) > Date.now(), setBad = (o) => bad.set(`${id}@${o}`, Date.now() + BAD_MS);
      const from = async (list, scriptsOnly, page = null) => {
        let queue = [...list.filter((o) => !isBad(o)), ...list.filter(isBad)], open = [], wake = () => {}; st.load = null;
        const patience = (l) => Math.min(Math.max(besideMs, Math.min(FIRST_MOST_MS, 2 * Math.max(l.firstMs, loads.firstMs || 0)), l.movedMs), Math.max(besideMs, rest.stallMs || LOAD_STALL_MS)), silent = (l) => l.quiet() !== null && l.quiet() >= patience(l);
        const drop = (l) => { if (!l.came) setBad(l.seat); l.users -= 1; if (!l.users) l.end(); };
        const ask = () => {
          const at0 = Math.max(0, queue.findIndex((o) => { const l = loads.get(`${id}@${o}${scriptsOnly ? '#scripts' : ''}`); return l && l.came > 0; })), [seat] = queue.splice(open.length ? at0 : 0, 1);
          const t0 = now(), l = loadGame({ seat, node: nodeOf.get(seat), gameId, listFrom: here, scriptsOnly, astc, loads, giveUp, now, besideMs, others: at.filter((o) => o !== here), ...rest, ...(page ? { page } : {}) });
          if (!l) return;
          if (!l.ready && l.began === undefined) l.began = t0;
          l.users = (l.users || 0) + 1; open.push(l); if (!st.load) st.load = l;
          l.promise.then(() => wake(), (e) => { l.dead = true; l.failed = e; wake(); });
        };
        for (;;) {
          if (open.some((l) => l.over)) { for (const x of open) { x.users -= 1; if (!x.users) x.end(); } throw new Error('the round asked for now loads from its own seats'); }
          for (const l of open) { if (l.dead) { if (l.failed) throw l.failed; setBad(l.seat); } else if (l.page) page = l.page; }
          open = open.filter((l) => !l.dead);
          const l = open.find((x) => x.ready) || (open.length > 1 ? open.find((x) => x.came > 0 && !silent(x)) : null);
          if (l && open.length > 1) { for (const x of open) if (x !== l) { drop(x); queue.push(x.seat); } open = [l]; }
          if (open.length && !open.includes(st.load)) st.load = l || open[0];
          if (l && l.ready) {
            // how long the load itself took, not how long this round waited for it: a round asked for near its end would else be let in without the check. It stands until a check passed (0)
            if (l.unkept === undefined) { l.unkept = l.began === undefined ? 0 : now() - l.began; l.tookMs = l.movedMs * Math.min(1, l.bytes / (l.came || 1)); l.lineMs = l.bytes > LINE_FASTEST * l.tookMs ? null : l.tookMs; }   // a file cut and read anew: once
            bad.delete(`${id}@${l.seat}`); return { seat: l.seat, ms: l.unkept, bytes: l.bytes };
          }
          if (!open.length && !queue.length) { await new Promise((ok) => setTimeout(ok, rest.retryMs || RETRY_MS)); throw new Error('no seat of the round gave the files'); }
          if (queue.length && open.every((x) => silent(x) || x.dry > 0) && !(open.length && scriptsOnly && st.left)) { ask(); continue; }
          let timer; await new Promise((ok) => { wake = ok; timer = setTimeout(ok, Math.min(100, besideMs / 4)); }); clearTimeout(timer);
        }
      };
      const big = await from(order, false);
      st.big = st.load; seats.set(id, big.seat); stay();
      // one whose scripts are here already (kanban #7667: 1.4 MB came again after a missed round), else the first hoster by rank; where that one is silent, one that has just given the big files is known to answer
      const js = await from(once([...at.filter(hasJs), ...at.slice(0, 1), ...at.filter(have), ...at]), true, st.big.page), jsLoad = st.load; stay();
      // another round's check of the same files is under way or done: its answer is this one's too, they are not read once more
      if (st.big.check) { await st.big.check; stay(); const said = unkept.get(id); if (said) { st.whyAt = now(); st.why = said.why; return st; } }
      if (st.big.unkept === 0) big.ms = 0;
      // KEPT, NOT ONLY LOADED: all of it is read again, and that read is the proof (kanban #6771): what it takes now is what the play page takes after the
      // stake. Never told from a part of it - a browser may keep the small files and drop the big one (critic 2026-12-23)
      if (big.ms + js.ms > againMs) {
        let checked; st.big.check = new Promise((ok) => { checked = ok; }); const its = st.big;
        try {
          const t0 = now(), end = new AbortController(), one = { gameId, listFrom: here, astc, giveUp, now, ...rest, loads: new Map(), sizes: false, ended: end.signal, page: st.big.page };   // the list it has: the check asks no seat for it
          const took2 = [], twice = (async () => { for (const o of [{ seat: big.seat }, { seat: js.seat, scriptsOnly: true }]) { const l = await loadGame({ ...one, ...o }).promise; if (l.dead) return o.seat; took2.push(l.movedMs); } return true; })();
          const all = await Promise.race([twice, new Promise((ok) => setTimeout(() => ok(false), againMs))]);
          if (all !== true) { st.big.unkept = big.ms; jsLoad.unkept = js.ms; }   // also in the next round nothing of it counts as kept
          // the seat stopped answering in the check: no word about the browser, and no pass either (a dead check used to count as one). Its files are taken from another seat
          if (typeof all === 'string') { for (const kind of ['', '#scripts']) loads.delete(`${id}@${all}${kind}`); throw new Error('the seat went away while its files were checked'); }
          const took = now() - t0;
          if (!all || took > againMs) {
            // COULD NOT BE CHECKED IS NO REFUSAL (critic 2026-12-23): a normal window that had every file was refused until its page was loaded anew. No pass either: checked again
            const no = !all && took <= againMs + SLEPT_MS ? await lacks(one.loads, againMs / 100) : null;
            end.abort(); st.big.unkept = big.ms; jsLoad.unkept = js.ms;
            its.late = no && no.late ? (its.late || 0) + 1 : 0;
            if (!no || its.late === 1) throw new Error('the files could not be checked');
            // WebKit keeps no file over 8 MB, in any window (kanban #7777, measured): the words named only the two other reasons
            st.whyAt = now(); st.why = 'This browser does not keep the game\'s files, and your connection is too slow to load them again in time. Safari and every iPhone browser keep no file this big: there only a faster connection helps, or Chrome on a computer. In any other browser open the game in a normal window, or free some storage and reload this page.';
            unkept.set(id, { why: st.why, seat: no.seat, path: no.path }); return st;
          }
          st.big.unkept = 0; jsLoad.unkept = 0; [st.big.tookMs, jsLoad.tookMs] = took2; its.late = 0; unkept.delete(id);
          st.keptMs = now() - t0;
        } finally { its.check = null; checked(); }
      }
      // WHAT THE GAME'S PAGE MAY HAVE TO LOAD AGAIN (kanban #7557: Safari's engine keeps no file over 8 MB, and Next Block has two): what the newest whole read took here. The read above
      // says how long the next one takes, never that it comes from the browser's store: 15 s over a quick line pass the check too. So never 0; null: not known
      // A node of another site finds none of them: a browser keeps files by the tab's site. Any node of the round may host him, so with one such among them the whole load over the line counts
      const shared = at.every((o) => sameSite(top, o)), again = [st.big, jsLoad].map((l) => (shared ? l.tookMs : l.lineMs)); st.againMs = again.every(Number.isFinite) ? Math.max(1, again[0] + again[1]) : null;
      st.filesFrom = big.seat; st.host = js.seat; st.load = null; st.ready = true;
    } catch { if (rounds.get(roundId) === st) rounds.delete(roundId); }
    return st;
  })();
  return st;
}

/** The bytes a round's loads have read so far. */
export const loadCame = (state) => {
  const running = (state && state.load) || null, big = (state && state.big) || null;
  return ((big && big.came) || 0) + ((running && running !== big && running.came) || 0);
};

/**
 * THE LOADING SCREEN'S NUMBERS (kanban #6128). Pure. `state` is a round's load ({ big, load }), `samples` [ms, bytes read] pairs with the newest
 * last, `least` the percent shown before. One bar over both loads: the hosting seat's scripts are its last part. The speed is the mean of the last
 * 5 s, 0 when no byte came in that time. totalMB is null until every file's size is known.
 * @returns {{ percent: number, doneMB: number, totalMB: number|null, mbPerS: number, secondsLeft: number|null }}
 */
export function loadNumbers(state, samples = [], least = 0) {
  const running = (state && state.load) || null, big = (state && state.big) || running;
  let rows = [];
  if (big) {
    const later = big.after || [], size = new Map(later.map((r) => [r.path, r.size]));
    rows = [...(big.rows || []), ...(running && running !== big ? (running.rows || []).map((r) => (r.size ? r : { ...r, size: size.get(r.path) || 0 })) : later)];
  }
  if (state && state.ready) rows = rows.map((r) => ({ ...r, done: true }));   // the round has all its files
  const known = rows.filter((r) => r.size), all = known.length > 0 && known.length === rows.length;
  const mean = known.length ? known.reduce((a, r) => a + r.size, 0) / known.length : 1;   // the bar's weight of a file whose size did not come
  let whole = 0, part = 0, done = 0;
  for (const r of rows) {
    const weight = r.size || mean, got = r.done ? r.size || r.got || 0 : r.size ? Math.min(r.got || 0, r.size) : r.got || 0;
    whole += weight; done += got; part += r.done ? weight : r.size ? got : 0;
  }
  // while the sizes are still asked for, a share would be of a whole nobody knows yet
  const percent = Math.max(least, !whole || (!all && big && big.asking) ? 0 : Math.min(100, (100 * part) / whole));
  let mbPerS = 0;
  if (samples.length > 1) {
    const end = samples[samples.length - 1][0];
    let first = samples.length - 1; while (first > 0 && samples[first][0] > end - LOAD_SPEED_MS) first -= 1;
    let came = 0; for (let i = first + 1; i < samples.length; i++) came += Math.max(0, samples[i][1] - samples[i - 1][1]);
    if (came && end > samples[first][0]) mbPerS = came / 1e6 / ((end - samples[first][0]) / 1000);
  }
  return { percent, doneMB: done / 1e6, totalMB: all ? whole / 1e6 : null, mbPerS, secondsLeft: all && mbPerS > 0 && whole > done ? Math.ceil((whole - done) / (mbPerS * 1e6)) : null };
}

const LOAD_SCREEN_STEP_MS = 200;

/**
 * WHEN HIS ROUND STARTS (kanban #7557, the owner 2026-12-24): the loading screen's line. `leftMs` to the start on the seats' clock; `late`: the round
 * that is open now closes too soon for the stake and this is the one after it; `entered`: his stake is in. null: no round known, and no time is said.
 */
export function loadStartWords(start) {
  if (!start || !Number.isFinite(start.leftMs)) return '';
  if (start.leftMs <= 0) return start.entered ? 'You are in. Your round is running.' : 'Your round is running - you join now.';
  const s = Math.ceil(start.leftMs / 1000), t = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  if (start.entered) return `You are in. Your round starts in ${t}.`;
  return start.late ? `This round is closing. Yours starts in ${t} - you join it by yourself.` : `Your round starts in ${t}.`;
}

/**
 * THE LOADING SCREEN (kanban #6128, owner 2026-12-22; #7557, the owner 2026-12-24: "all of it has to happen in one full-screen loading screen"): a layer over the lobby from the tap on
 * a game whose files come before its stake until the page is left: finding the round, the files, paying and entering, opening the game. tell(state, { key, stakeSats, out }) hands it
 * what the tile says (tileWords; null: nothing, the screen goes); `key` the tap, `out` the join is on its way. `waiting()` answers the files waited for now - { files (a loadRound
 * state), stakeSats } - or null, `there()` is called when they came or cannot be loaded, `back()` when the player presses "Back to the games" while nothing is paid. The bar has the
 * files between 4 and 80 % and never goes back. going() is called right before the stake goes out: from then on there is no way back to press that would say nothing was paid. A
 * refusal stays on the screen and its button only closes it (`shut`): the tile goes on saying it, sats that come back and all. When a join has said the same for LOAD_STILL_MS a
 * button "Show the games" comes: it closes the screen and stops nothing, and the screen says that the entry goes on. `starts()` answers when the round he
 * joins starts (loadStartWords) or null; `instead` in it is the tile's sentence a late round's line stands in for
 */
export const LOAD_STILL_MS = 45000;
export function loadScreen({ name, icon = () => null, waiting, there, back, starts = () => null, doc = globalThis.document, now = () => Date.now(), every = (f, ms) => setInterval(f, ms), stop = (t) => clearInterval(t) }) {
  let timer = null, ui = null, samples = [], percent = 0, told = null, sent = false, shut = null, far = 0, watched = false, still = { words: '', at: 0 };
  const el = (tag, cls, words = '') => { const e = doc.createElement(tag); e.className = cls; if (words) e.textContent = words; return e; };
  const say = (e, words) => { if (e.textContent !== words) e.textContent = words; };   // unchanged words are not written: a status line is read out when they are
  const close = () => {
    if (ui) ui.box.remove();
    if (timer !== null) stop(timer);
    timer = null; ui = null; samples = []; percent = 0; told = null; sent = false; far = 0; watched = false; still = { words: '', at: 0 };
  };
  const open = () => {
    const box = el('div', 'arena-load'), card = el('div', 'arena-load-card'), head = el('div', 'arena-load-head'), logo = el('div', 'arena-load-logo');
    box.id = 'arena-load'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', String(name));
    const src = icon();
    if (src) { const img = el('img', ''); img.src = src; img.alt = ''; logo.append(img); } else logo.textContent = String(name).slice(0, 1);
    head.append(logo, el('h2', '', String(name)));
    const bar = el('div', 'arena-load-bar'); bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'Loading the game');
    bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.append(el('i', ''));
    const nums = el('p', 'arena-load-nums'), mb = el('span', 'arena-load-mb'), speed = el('span', 'arena-load-speed'), left = el('span', 'arena-load-left');
    nums.append(mb, speed, left);
    const when = el('p', 'arena-load-when'), stake = el('p', 'arena-load-stake'), said = el('p', 'arena-load-said'); said.setAttribute('role', 'status');
    const leave = el('button', 'arena-load-back', 'Back to the games'); leave.type = 'button';
    leave.onclick = () => { const stops = !!told && told.busy && !told.out && !sent; if (!stops) shut = told && told.key; close(); if (stops) back(); };
    card.append(head, when, bar, nums, stake, said, leave); box.append(card); doc.body.append(box);
    if (leave.focus) leave.focus();
    ui = { box, when, bar, nums, mb, speed, left, stake, said, leave };
  };
  const numbers = (w, t) => {
    const loading = !!(w.files.load || w.files.big);
    // a round picked anew has no load until its committee is drawn: the count stands, so what it had read is not counted as new
    samples.push([t, loading ? loadCame(w.files) : samples.length ? samples[samples.length - 1][1] : 0]);
    while (samples.length > 2 && samples[1][0] <= t - LOAD_SPEED_MS) samples.shift();
    const n = loadNumbers(w.files, samples, percent); percent = n.percent;
    return () => {
      if (loading || !ui.mb.textContent) say(ui.mb, n.totalMB === null ? `${n.doneMB.toFixed(1)} MB` : `${n.doneMB.toFixed(1)} of ${n.totalMB.toFixed(1)} MB`);
      say(ui.speed, `${n.mbPerS.toFixed(n.mbPerS > 0 && n.mbPerS < 0.1 ? 2 : 1)} MB/s`);
      say(ui.left, n.secondsLeft === null ? '' : `about ${n.secondsLeft} s left`);
      say(ui.stake, w.stakeSats > 0 ? `You join and pay ${Number(w.stakeSats).toLocaleString('en-US')} sat when it is loaded.` : 'You join when it is loaded.');
      say(ui.said, w.files.words ? w.files.words : percent >= 100 ? 'Checking the game\u2019s files \u2026' : n.mbPerS === 0 && t - samples[0][0] >= LOAD_SPEED_MS ? 'No data is coming at the moment, still trying.' : '');
    };
  };
  const barAt = (at) => { ui.bar.setAttribute('aria-valuenow', String(Math.floor(at))); ui.bar.firstChild.style.width = at.toFixed(1) + '%'; };
  /** The whole way: the files as they come, else what the tile says. */
  const step = () => {
    if (!told) return close();
    const t = now(), w = waiting(), files = !sent && told.busy && w && !w.files.ready && !w.files.why ? w : null;
    if (watched && w && (w.files.ready || w.files.why)) { watched = false; if (w.files.ready) percent = 100; there(); return; }   // the lobby goes on with them now, not at its next beat
    if (!ui) open();
    if (timer === null) timer = every(step, LOAD_SCREEN_STEP_MS);
    ui.nums.hidden = !files; ui.bar.hidden = !told.busy;
    const start = told.busy ? starts() : null, startLine = loadStartWords(start);
    say(ui.when, startLine); ui.when.hidden = !startLine;
    if (files) { watched = true; const draw = numbers(files, t); far = Math.max(far, 4 + percent * 0.76); draw(); ui.leave.hidden = false; say(ui.leave, 'Back to the games'); barAt(far); return; }
    const out = sent || told.out, words = told.busy ? told.words : told.words.replace(/ Tap to (try again|play the next round)\.$/, '');
    if (still.words !== words) still = { words, at: t };
    if (told.busy) far = Math.max(far, out || percent >= 100 ? 80 + 5 * (told.done || 0) : Math.min(4, 2 * (told.done || 0)));
    say(ui.said, startLine && start.late && words === start.instead ? '' : words); const late = out && told.busy && t - still.at >= LOAD_STILL_MS && !(start && start.entered && start.leftMs > 0);   // the wait for his start is no join that hangs (kanban #7557)
    say(ui.stake, late ? 'Your entry goes on, also while you look at the games. The game\u2019s tile tells you how it stands.' : !(told.stakeSats > 0) || !told.busy ? '' : `${out ? 'Your stake:' : 'You join and pay'} ${Number(told.stakeSats).toLocaleString('en-US')} sat${out ? '' : ' when it is loaded'}.`);
    ui.leave.hidden = out && told.busy && !late; say(ui.leave, late ? 'Show the games' : 'Back to the games');   // other words than the button that gives the tap up
    barAt(far);
  };
  const tell = (state, { key = 0, stakeSats = 0, out = false } = {}) => {
    if (!state || !state.words || shut === key || (!ui && !state.busy)) { close(); return; }
    if (told && told.key !== key) close();
    if (!state.busy || out) sent = false;   // the join itself says it now
    told = { ...state, key, stakeSats, out }; step();
  };
  /** The stake goes out now: no way back that says nothing was paid. */
  const going = () => { sent = true; if (ui) ui.leave.hidden = true; };
  /** The page came back out of the browser's memory (the way back from the game): what stood here is over. */
  const away = () => { if (told) shut = told.key; close(); };
  return { step, close, tell, going, away };
}

/** What the card says while a stake waits for the game's files. */
export function loadWords(load) {
  if (load && load.ready) return '';
  if (!load) return 'Loading the game (starting). You join and pay when it is ready.';
  const mb = (n) => (n / 1e6).toFixed(1);
  const part = load.count ? `file ${Math.min(load.files + 1, load.count)} of ${load.count}, ${mb(load.bytes)} MB` : 'starting';
  return `Loading the game (${part}). You join and pay when it is ready.`;
}

/** Whether the play page will take the ASTC textures: the game shell's own rule (tools/hosted-nextblock/shell.js), so the right data file is loaded. */
export function takesAstc(doc = globalThis.document) {
  try {
    const g = doc.createElement('canvas').getContext('webgl2'); if (!g) return false;
    const ex = g.getSupportedExtensions() || [], lose = g.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
    return ex.includes('WEBGL_compressed_texture_astc') && !ex.some((e) => /s3tc/i.test(e));
  } catch { return false; }
}
