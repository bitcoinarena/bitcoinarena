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
 * Fetch a game's start files from one fixed seat into the browser cache, one at a time, low priority; at most once per page for a game.
 * Never throws: a prefetch that fails costs nothing but the try (the play page fetches and checks every file itself).
 * @param {{ seat: string, gameId: string, fetcher?: typeof fetch, astc?: boolean, done?: Set<string> }} o
 * @returns {Promise<{ files: number, bytes: number } | null>}
 */
export async function prefetchGame({ seat, gameId, fetcher = globalThis.fetch, astc = false, done = PREFETCHED }) {
  const origin = String(seat || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(origin) || !/^[0-9a-f]{64}$/.test(String(gameId)) || done.has(gameId)) return null;
  done.add(gameId);
  try {
    const r = await fetcher(`${origin}/hosting/client?game=${gameId}`, { mode: 'cors', cache: 'force-cache', priority: 'low' });
    if (!r.ok) return null;
    const list = prefetchListOf(await r.text(), { astc });
    let files = 0, bytes = 0;
    for (const p of list) {
      try {
        const a = await fetcher(origin + p, { mode: 'cors', cache: 'force-cache', priority: 'low' });
        if (a.ok) { bytes += (await a.arrayBuffer()).byteLength; files++; }
      } catch { /* the play page asks again */ }
    }
    return { files, bytes };
  } catch { return null; }
}
const PREFETCHED = new Set();
