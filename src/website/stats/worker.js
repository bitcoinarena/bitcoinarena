// kanban #911: passes every request to the tunnel in front of Umami. ORIGIN is a secret, set by ops/umami-tunnel.sh whenever the tunnel's name changes.
// THE OLD DOMAIN (kanban #937): every (sub)domain of it sends to the same place on the new one, path and query kept
const OLD_DOMAIN = /(^|\.)bitcoin-arena\.io$/;
const moved = (url) => { if (!OLD_DOMAIN.test(url.hostname)) return null; const to = new URL(url); to.hostname = url.hostname.replace(/bitcoin-arena\.io$/, 'bitcoinarena.io'); return Response.redirect(to.toString(), 308); };
// THE PLAYED COUNTS ARE THE EXPLORER'S ALONE (kanban #2754, #1489 r7-faucet-5): 'played-round' and 'played-entry' events are sent only by the
// explorer Worker's sendPlayed (kanban #1110: Umami's played rounds are the explorer's, admin and bot rounds left out). This door passed every
// request on, so anyone posted the same events with any game and any timestamp - 25 of 25 made-up ones counted. Now an /api/send event whose
// name starts with 'played-' goes on only with the header PLAYED_HEADER carrying the secret PLAYED_TOKEN both Workers hold; any other is
// answered 204 and dropped. The header never reaches Umami. Every other event and request passes as before.
export const PLAYED_HEADER = 'x-arena-played';
const PLAYED_EVENT = /^played-/;
const sameText = (a, b) => { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !a.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
  { const went = moved(url); if (went) return went; }
    const headers = new Headers(request.headers);
    headers.delete('host');
    // NO COOKIES UPSTREAM (kanban #4867, prepub K-10): Umami signs in with a bearer token, not a cookie; the visitor's cookies for the
    // project's domain never leave this Worker
    headers.delete('cookie');
    headers.set('x-forwarded-host', url.host);
    headers.set('x-forwarded-proto', 'https');
    const token = headers.get(PLAYED_HEADER);
    headers.delete(PLAYED_HEADER);
    let body = request.body;
    // EVERY WRITE, NOT ONLY /api/send (kanban #2800, #1489 r21-faucet-1): Umami 3.4 also takes POST /api/batch, an array of events each handed to
    // the send handler, and that path went on unchecked - 25 of 25 made-up played-round events in one request. Every POST body is now read: an
    // event named played-* anywhere in it (a `name` at any depth) goes on only with the token
    if (request.method === 'POST' && /^\/api\//.test(url.pathname)) {
      const text = await request.text();
      const played = (x, depth = 0) => { if (!x || typeof x !== 'object' || depth > 8) return false;
        for (const [k, v] of Object.entries(x)) { if (k === 'name' && typeof v === 'string' && PLAYED_EVENT.test(v)) return true; if (played(v, depth + 1)) return true; }
        return false; };
      let named = false; try { named = played(JSON.parse(text)); } catch { named = false; }
      if (named && !sameText(token, env.PLAYED_TOKEN)) return new Response(null, { status: 204 });
      body = text;
    }
    // ONLY ORIGIN'S HOST (kanban #4867, prepub K-10): new URL(path, ORIGIN) read a path starting with '//' (stats...//attacker.example/x) as
    // a host of its own and fetched any site onto the stats subdomain. The path and query are now set on a copy of ORIGIN, whose host stays
    const to = new URL(env.ORIGIN);
    to.pathname = url.pathname;
    to.search = url.search;
    if (to.origin !== new URL(env.ORIGIN).origin) return new Response(null, { status: 400 });
    return fetch(to, { method: request.method, headers, body, redirect: 'manual' });
  },
};
