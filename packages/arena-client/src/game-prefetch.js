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
 * Load a game's start files from one seat into the browser cache, one at a time. `listFrom` (the lobby's own seat) answers the client whose list of
 * files is read: another seat's GET /hosting/client is not readable from here. One load per game, seat and kind; a moving file is never cut, a stall
 * or a failure is asked again - `giveUp` tries in a row without a byte end it `dead` (that seat is down: the caller takes another).
 * Answers { gameId, seat, bytes, total, files, count, ready, dead, tries, promise }.
 * @param {{ seat: string, gameId: string, listFrom?: string, scriptsOnly?: boolean, astc?: boolean, fetcher?: typeof fetch, loads?: Map, stallMs?: number, retryMs?: number, giveUp?: number }} o
 */
export function loadGame({ seat, gameId, listFrom = seat, fetcher = globalThis.fetch, astc = false, scriptsOnly = false, loads = LOADS, stallMs = LOAD_STALL_MS, retryMs = RETRY_MS, giveUp = Infinity }) {
  const clean = (x) => String(x || '').replace(/\/+$/, ''), origin = clean(seat), list0 = clean(listFrom), id = String(gameId || '').toLowerCase();
  if (!/^https?:\/\//.test(origin) || !/^https?:\/\//.test(list0) || !/^[0-9a-f]{64}$/.test(id)) return null;
  const held = `${id}@${origin}${scriptsOnly ? '#scripts' : ''}`;
  if (loads.has(held)) return loads.get(held);
  const load = { gameId: id, seat: origin, bytes: 0, total: 0, files: 0, count: 0, ready: false, dead: false, tries: 0, promise: null };
  loads.set(held, load);
  // one read, whole: the bytes counted as they come, cut only when none comes for stallMs
  // `anew`: a seat that REFUSED is asked itself again (kanban #6050, devnet 2026-12-22: one 429 was kept by the browser, `force-cache` gave it back
  // every 3 s and no second request ever left - `Loading the game (starting)` for good). A file cut on its way keeps what the browser holds of it
  const read = async (url, onBytes, anew) => {
    const stop = new AbortController(); let timer = null, seen = 0;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), stallMs); };
    try {
      arm();
      const r = await fetcher(url, { mode: 'cors', cache: anew ? 'reload' : 'force-cache', credentials: 'omit', signal: stop.signal });
      if (!r.ok) throw Object.assign(new Error(`${r.status}`), { refused: true });
      const size = Number(r.headers.get('content-length')) || 0, parts = [], body = r.body.getReader();
      for (;;) { arm(); const { done, value } = await body.read(); if (done) break; parts.push(value); seen += value.byteLength; onBytes(seen, size); }
      return parts;
    } finally { clearTimeout(timer); }
  };
  const untilRead = async (url, onBytes, most = Infinity) => {
    for (let dry = 0, anew = false; ;) {
      let moved = false;
      try { return await read(url, (seen, size) => { moved = true; onBytes(seen, size); }, anew); } catch (e) {
        anew = !!(e && e.refused);
        load.tries += 1; onBytes(0, 0); dry = moved ? 0 : dry + 1;
        if (dry >= most) return null;
        await new Promise((ok) => setTimeout(ok, retryMs));
      }
    }
  };
  load.promise = (async () => {
    const html = new TextDecoder().decode(await new Blob(await untilRead(`${list0}/hosting/client?game=${id}`, () => {})).arrayBuffer());
    // the framework is in both: Unity fetches it (from the files' seat) and runs it (from the hoster's)
    const own = scriptsOf(html), list = scriptsOnly ? nearOf(html) : prefetchListOf(html, { astc }).filter((x) => !own.includes(x)); load.count = list.length;
    let before = 0;
    for (const p of list) {
      let last = 0;
      const got = await untilRead(origin + p, (seen, size) => { load.bytes = before + seen; load.total = Math.max(load.total, before + Math.max(size, seen)); last = seen; }, giveUp);
      if (!got) { load.dead = true; loads.delete(held); return load; }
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

/** Tries without a byte after which a seat counts as down for the load, and the time a second read of kept files may take. */
export const SEAT_TRIES = 3;
export const KEPT_MS = 5000;
/** A browser that keeps nothing (private window, full storage) is let in only when loading it all again takes no longer than this. */
export const AGAIN_MS = 20000;
const ROUNDS = new Map();

/**
 * ALL OF A ROUND'S FILES BEFORE ITS STAKE (kanban #6029). The play page may ask the round's own seats only (§25B.3, its connect-src), so the big files
 * come from one of them: a seat they were loaded from before, else the lobby's own seat, else the hosters by rank; the scripts come from the first
 * hoster that answers, the page runs scripts of its own address only. A seat that is down is left for the next. `hosters()` answers the ranked hosters
 * ({ origin }) and may fail while the committee is not drawn: the next call asks again. One state per round:
 * { ready, load (the running one), filesFrom, why }.
 */
export function loadRound({ roundId, gameId, here, hosters, astc = false, rounds = ROUNDS, loads = LOADS, now = () => Date.now(), giveUp = SEAT_TRIES, ...rest }) {
  const held = rounds.get(roundId);
  if (held) return held;
  const st = { ready: false, load: null, filesFrom: null, why: '' };
  rounds.set(roundId, st);
  st.promise = (async () => {
    try {
      const at = [...new Set(((await hosters()) || []).map((h) => h && h.origin).filter(Boolean))];
      const id = String(gameId).toLowerCase(), have = (o) => { const l = loads.get(`${id}@${o}`); return !!(l && l.ready); };
      const order = [...at.filter(have), ...(at.includes(here) ? [here] : []), ...at].filter((o, i, a) => a.indexOf(o) === i);
      const from = async (list, scriptsOnly) => {
        for (const seat of list) {
          const t0 = now(); st.load = loadGame({ seat, gameId, listFrom: here, scriptsOnly, astc, loads, giveUp, ...rest });
          if (!st.load) continue;
          const fresh = !st.load.ready; await st.load.promise;
          if (st.load.dead) continue;
          return { seat, ms: fresh ? now() - t0 : 0, bytes: st.load.bytes };
        }
        throw new Error('no seat of the round gave the files');
      };
      const big = await from(order, false);
      const js = await from(at, true);
      // KEPT, NOT ONLY LOADED: read again; a browser that keeps nothing downloads it all after the stake, so it must be fast enough for that
      if (big.ms > KEPT_MS) {
        const t0 = now(), again = new Map();
        const l = loadGame({ seat: big.seat, gameId, listFrom: here, astc, loads: again, giveUp, ...rest }); await Promise.race([l.promise, new Promise((ok) => setTimeout(ok, KEPT_MS))]);
        if (!l.ready && big.ms + js.ms > AGAIN_MS) { st.why = 'This browser does not keep the game\'s files (a private window, or its storage is full), and your connection is too slow to load them again in time. Open the game in a normal window.'; return st; }
        st.keptMs = now() - t0;
      }
      st.filesFrom = big.seat; st.load = null; st.ready = true;
    } catch { if (rounds.get(roundId) === st) rounds.delete(roundId); }
    return st;
  })();
  return st;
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
