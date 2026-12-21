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
export function loadGame({ seat, gameId, fetcher = globalThis.fetch, astc = false, loads = LOADS, stallMs = LOAD_STALL_MS, retryMs = RETRY_MS }) {
  const origin = String(seat || '').replace(/\/+$/, ''), id = String(gameId || '').toLowerCase();
  if (!/^https?:\/\//.test(origin) || !/^[0-9a-f]{64}$/.test(id)) return null;
  if (loads.has(id)) return loads.get(id);
  const load = { gameId: id, bytes: 0, total: 0, files: 0, count: 0, ready: false, tries: 0, promise: null };
  loads.set(id, load);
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
    const list = prefetchListOf(html, { astc }); load.count = list.length;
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

/** What the card says while a stake waits for the game's files. */
export function loadWords(load) {
  if (!load || load.ready) return '';
  const mb = (n) => (n / 1e6).toFixed(1);
  const part = load.count ? `file ${Math.min(load.files + 1, load.count)} of ${load.count}, ${mb(load.bytes)} MB` : 'starting';
  return `Loading the game (${part}). You join and pay when it is ready.`;
}
