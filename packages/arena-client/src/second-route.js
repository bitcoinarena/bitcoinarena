// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SECOND ROUTE TO THE GUARDIANS (kanban #8110). WHAT: a WebSocket that goes to a guardian's second host, and back after a failure before the open.
// WHY: a first host lets only so many sockets through per address, so a second player at home, or the wallet frame's many sockets, gets none.
// kanban #8110: the wallet frame is a page of its own and never loaded the lobby's wrap of WebSocket.
// This is the lobby's rule (index.html); the lobby keeps its own copy until its big file is split, card #7925.
// The routes are read from `testnet.alt` in daily.json beside the page: "host/first path part" or "host" -> second host.

// NOTHING ON THE PLAYER'S OWN NETWORK, EVER (kanban #926): private addresses, loopback and tailnet names
export const privateHost = (h) => /(^|\.)(ts\.net|local|localhost|internal|lan)$/i.test(h) || /^(\[|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h);
const MAX_ROUTES = 256, MAX_KEY = 256, STORE_KEY = 'arena.frame.routes';
// a second host as the browser will read it (a port, a trailing dot, an address written as one number): never a private one
const publicAlt = (v) => {
  if (typeof v !== 'string' || !/^[a-z0-9.-]+(:\d+)?$/i.test(v)) return false;
  try { const h = new URL(`wss://${v}`).hostname.replace(/\.+$/, ''); return h.includes('.') && !/^0\./.test(h) && !privateHost(h); } catch { return false; }   // a name of the public net
};

export function secondRoute({ pagePrivate = false } = {}) {
  const routes = new Map(), viaAlt = new Map();
  const refused = (url) => { try { return !pagePrivate && privateHost(new URL(url).hostname); } catch { return false; } };
  return {
    add(map) {
      if (!map || typeof map !== 'object' || Array.isArray(map)) return;
      for (const [k, v] of Object.entries(map)) if (k.length < MAX_KEY && publicAlt(v) && (routes.has(k) || routes.size < MAX_ROUTES)) routes.set(k, v);
    },
    // what the file names now replaces what was kept: a second host that is gone is not tried for ever
    set(map) { routes.clear(); this.add(map); },
    all: () => Object.fromEntries(routes),
    routed(url) {
      try {
        const u = new URL(String(url));
        const key = u.host + '/' + u.pathname.split('/')[1];
        // a route per path first, then the host's own
        const alt = routes.get(key) || routes.get(u.host);
        if (!alt) return { url, key: null };
        if (!viaAlt.has(key)) viaAlt.set(key, true);
        const over = !!(viaAlt.get(key) || refused(u.href));
        if (over) u.host = alt;
        return { url: u.toString(), key, over };
      } catch { return { url, key: null }; }
    },
    // `over`: the way the failed socket took. Only a failure of the way in use turns it: a client opens several sockets of one key at
    // once, and their failures together are one turn, not there and back
    turned(key, over) { if (over === undefined || !!viaAlt.get(key) === !!over) viaAlt.set(key, !viaAlt.get(key)); },
  };
}

// `silentMs`: a second host may take the connection and never finish the handshake, or take the socket and never answer, which is neither an
// error nor a close. The wallet client asks again with a new set of sockets after a minute; by then the way has turned. A close of our own
// says nothing of the host: a question to all guardians ends at the majority, and the slowest healthy one is closed unanswered.
export function routedSocket(Real, route, { setTimeout: st = setTimeout, clearTimeout: ct = clearTimeout, silentMs = 20000 } = {}) {
  const closedHere = new WeakSet(), known = new WeakMap();
  const turn = (s) => { if (!s.turned) { s.turned = true; route.turned(s.key, s.over); } };
  const watch = (s, still) => { ct(s.timer); s.timer = st(() => { if (still()) turn(s); }, silentMs); if (s.timer && typeof s.timer.unref === 'function') s.timer.unref(); };
  return class extends Real {
    constructor(url, protocols) {
      const r = route.routed(url);
      if (protocols === undefined) super(r.url); else super(r.url, protocols);
      if (!r.key) return;
      const s = { key: r.key, over: r.over, opened: false, spoke: false, asked: false, turned: false, timer: undefined };
      known.set(this, s);
      watch(s, () => !s.opened);
      this.addEventListener('open', () => { s.opened = true; ct(s.timer); });
      this.addEventListener('message', () => { s.spoke = true; ct(s.timer); });
      this.addEventListener('error', () => { ct(s.timer); if (!s.opened) turn(s); });
      // a host that takes the handshake and then closes without a word is no working way either
      this.addEventListener('close', () => { ct(s.timer); if (s.opened && !s.spoke && !closedHere.has(this)) turn(s); });
    }
    send(...a) {
      const s = known.get(this);
      if (s && !s.asked) { s.asked = true; if (!s.spoke) watch(s, () => !s.spoke && !closedHere.has(this)); }
      return super.send(...a);
    }
    close(...a) { closedHere.add(this); return super.close(...a); }
  };
}

// THE SAME FOR A PLAIN REQUEST TO A SEAT (kanban #8110): the frame asks the round's seats itself (the pocket ticket, the committee's reads),
// at the hosts the sockets go to. Over the second host first, and once over the other way when the request fails before any answer or the
// host in front answers for the seat (502, 504, 52x, or a 503 that is not JSON as a seat's own is); that turns the way of the path, for its
// sockets too, as in the lobby. The caller's own abort is no word on a host, unless it waited `slowMs` without any answer: then the next
// request goes the other way. A Request object, and every address without a route, is passed on untouched.
const hostsOwn = (res) => {
  const c = res ? Number(res.status) : 0;
  if (c === 502 || c === 504 || (c >= 520 && c <= 530)) return true;
  if (c !== 503) return false;
  try { return !/json/i.test(String(res.headers.get('content-type') || '')); } catch { return true; }
};
export function routedFetch(real, route, { now = Date.now, slowMs = 4000 } = {}) {
  return async function (input, init) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : null;
    const r = url === null ? { key: null } : route.routed(url);
    if (!r.key) return real(input, init);
    const from = now();
    let got;
    try { got = await real(r.url, init); } catch (e) {
      if (init && init.signal && init.signal.aborted) { if (now() - from >= slowMs) route.turned(r.key, r.over); throw e; }
      route.turned(r.key, r.over);
      const next = route.routed(url);
      if (next.url === r.url) throw e;   // a private own host has only the second way
      return real(next.url, init);
    }
    if (!hostsOwn(got)) return got;
    route.turned(r.key, r.over);
    const next = route.routed(url);
    if (next.url === r.url) return got;
    try { return await real(next.url, init); } catch { return got; }   // the other way failed too: the first answer stands
  };
}

// The frame's sockets and plain requests take the routes at once: first those kept from the last visit, then those daily.json names now.
// `ready()`: the read has ended, well or badly, or `waitMs` have passed; it never rejects.
export function frameRoutes({ scope, href, storage, fetch, waitMs = 1500, setTimeout, clearTimeout: ct = clearTimeout }) {
  let pagePrivate = false;
  try { pagePrivate = privateHost(new URL(href).hostname); } catch { /* read as public */ }
  const route = secondRoute({ pagePrivate });
  try { route.add(JSON.parse(storage.getItem(STORE_KEY) || 'null')); } catch { /* none kept */ }
  if (typeof scope.WebSocket === 'function') scope.WebSocket = routedSocket(scope.WebSocket, route, { setTimeout, clearTimeout: ct });
  if (typeof scope.fetch === 'function') { const real = scope.fetch; scope.fetch = routedFetch((...a) => real.apply(scope, a), route); }
  const read = (async () => {
    const res = await fetch(new URL('daily.json', href).href, { cache: 'no-store' });
    if (!res.ok) return;
    const alt = (await res.json())?.testnet?.alt;
    route.set(alt && typeof alt === 'object' ? alt : {});
    try { storage.setItem(STORE_KEY, JSON.stringify(route.all())); } catch { /* not kept */ }
  })().catch(() => { /* the kept routes, or none */ });
  const ready = new Promise((resolve) => { setTimeout(resolve, waitMs); read.then(resolve); });
  return { ready: () => ready };
}
