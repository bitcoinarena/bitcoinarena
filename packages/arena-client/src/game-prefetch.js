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
const LOADS = new Map();

/**
 * Load a game's start files from one fixed seat into the browser cache, one at a time. One load per game and page; it ends only when every file is
 * there: no overall limit, a stall or a failure is asked again. Answers the load: { gameId, bytes, total, files, count, ready, tries, promise }.
 * @param {{ seat: string, gameId: string, fetcher?: typeof fetch, astc?: boolean, loads?: Map, stallMs?: number, retryMs?: number }} o
 */
export function loadGame({ seat, gameId, fetcher = globalThis.fetch, astc = false, scriptsOnly = false, loads = LOADS, stallMs = LOAD_STALL_MS, retryMs = RETRY_MS }) {
  const origin = String(seat || '').replace(/\/+$/, ''), id = String(gameId || '').toLowerCase();
  if (!/^https?:\/\//.test(origin) || !/^[0-9a-f]{64}$/.test(id)) return null;
  const held = scriptsOnly ? `${id}@${origin}` : id;
  if (loads.has(held)) return loads.get(held);
  const load = { gameId: id, bytes: 0, total: 0, files: 0, count: 0, ready: false, tries: 0, promise: null };
  loads.set(held, load);
  // one read, whole: the bytes counted as they come, cut only when none comes for stallMs
  const read = async (url, onBytes) => {
    const stop = new AbortController(); let timer = null, seen = 0;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), stallMs); };
    try {
      arm();
      const r = await fetcher(url, { mode: 'cors', cache: 'force-cache', signal: stop.signal });
      if (!r.ok) throw new Error(`${r.status}`);
      const size = Number(r.headers.get('content-length')) || 0, parts = [], body = r.body.getReader();
      for (;;) { arm(); const { done, value } = await body.read(); if (done) break; parts.push(value); seen += value.byteLength; onBytes(seen, size); }
      return parts;
    } finally { clearTimeout(timer); }
  };
  const untilRead = async (url, onBytes) => {
    for (;;) { try { return await read(url, onBytes); } catch { load.tries += 1; onBytes(0, 0); await new Promise((ok) => setTimeout(ok, retryMs)); } }
  };
  load.promise = (async () => {
    const html = new TextDecoder().decode(await new Blob(await untilRead(`${origin}/hosting/client?game=${id}`, () => {})).arrayBuffer());
    // the framework is in both: Unity fetches it (from the lobby's seat) and runs it (from the hoster's)
    const own = scriptsOf(html), list = scriptsOnly ? nearOf(html) : prefetchListOf(html, { astc }).filter((x) => !own.includes(x)); load.count = list.length;
    let before = 0;
    for (const p of list) {
      let last = 0;
      await untilRead(origin + p, (seen, size) => { load.bytes = before + seen; load.total = Math.max(load.total, before + Math.max(size, seen)); last = seen; });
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

const NEAR = new Map();
/**
 * The scripts of a round's first hoster, loaded under that seat's own address before the stake. `hosters()` answers the ranked hosters
 * ({ origin }) and may fail while the committee is not drawn: asked again by the next call. One state per round: { ready, load }.
 */
export function loadHosterScripts({ roundId, gameId, here, hosters, rounds = NEAR, ...rest }) {
  let st = rounds.get(roundId);
  if (st) return st;
  st = { ready: false, load: null, count: 0, files: 0, bytes: 0 };
  rounds.set(roundId, st);
  st.promise = (async () => {
    try {
      const first = ((await hosters()) || []).find((h) => h && h.origin);
      if (!first) throw new Error('no hoster with an address');
      if (first.origin !== here) { st.load = loadGame({ seat: first.origin, gameId, scriptsOnly: true, ...rest }); if (!st.load) throw new Error('no such seat'); await st.load.promise; }
      st.ready = true;
    } catch { if (rounds.get(roundId) === st) rounds.delete(roundId); }
    return st;
  })();
  return st;
}

/** What the card says while a stake waits for the game's files. */
export function loadWords(load) {
  if (!load || load.ready) return '';
  const mb = (n) => (n / 1e6).toFixed(1);
  const part = load.count ? `file ${Math.min(load.files + 1, load.count)} of ${load.count}, ${mb(load.bytes)} MB` : 'starting';
  return `Loading the game (${part}). You join and pay when it is ready.`;
}
