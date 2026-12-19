// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HOSTED CLIENT'S OWN PARTS, SHARED BY ROCK PAPER SCISSORS AND UP OR DOWN (kanban #3981, #3925 step 7, spec §25B.3, §25B.4, §25B.5, §25B.8).
//
// A round of protocol 40 or later is played at a node of its committee, at that node's own address: the node serves one pinned HTML file at
// GET /play/<round_id> (client.mjs builds it) and this script, the game's own script and the libraries beside it at GET /asset/<sha256>. The
// page runs top-level at the node's origin, so the browser gives it none of the login page's storage - no seed, no wallet, no identity key.
//
// THESE TWO GAMES ENTER FROM THE GAME ("looking", #3978 ruling 12083 (3), ruling 12093): the choice the entry carries is made here - Rock
// Paper Scissors' hidden move (a 32-byte commit, §17A), Up or Down's side (a pick, §0A.7a). So the login page hands the player over BEFORE
// it made the entry (the handoff's entry is null) and makes the entry on this client's stake request, in its own confirmation window
// (?confirm=<round>, the login page's origin): this client never holds a sat, only the session key - which can play or spoil this one entry.
//
// WHAT THIS FILE DOES:
//   - takes the handoff out of the address at once (history.replaceState) and keeps it in this tab's storage of this origin, so a reload goes
//     on; a handoff that has expired, or names another round than the address, is refused by name;
//   - reads the round's game (its developer-signed manifest, fetchGames) and the round and its chain from the round's committee
//     (joinFromQuery, nodes = the handoff's committee) - never from the hoster's word;
//   - the session key: the handoff's PKCS#8, imported (WebCrypto Ed25519), its public half the one the page made the entry under;
//   - the confirmation window: opened from the player's own tap (a browser opens a window only on one), the request posted once the window
//     said it is ready, to the login page's origin only; its answer taken only from that window and origin, by the request's id;
//   - the way back: <login page>?returned=<round>&via=<hosters used> - at the round's end by itself, and from "Back to the lobby" at any time.
//
// IN THE PLAYER'S OWN TAB (kanban #5126, the owner 2026-12-15: "Der Einsatz findet aktuell in einem neuen Tab statt, warum?" and "Keine neuen Tabs
// für Einsätze"): a lobby that frames this client (/play/<round> in an iframe of the login page, same tab) is asked in place of a new window.
// The messages are the confirmation window's, unchanged (§25B.4): the request (arena-confirm-request) goes to window.parent at the login
// page's origin (the handoff's back) at once on the tap - the lobby listens before it frames the client, so no ready is waited for - and the
// answer (arena-confirm-answer) is taken only from window.parent at that origin, by the request's id. The lobby checks the request as the
// confirmation page does (confirmCheck with the frame's contentWindow as the opener) and confirms it in its own overlay. The way back is
// { type: 'arena-hosted-back', v: 1, round, url } to the same parent and origin: the lobby takes the url (its own ?returned=) in its own tab.
// Not framed (a hoster's address opened on its own): the confirmation window as before.
//
// THE HOSTER GONE (§25B.5): after the load this client asks only the round's seats (every move, every read goes to the committee, §11); a
// reload at an address that does not answer is the browser's, and the login page sends the player on to the next rank on his way back.
//
// THE ROUND READ ONCE, AND NO PRIVATE ADDRESS (kanban #5196, measured 2026-12-16 on #5187: 2-6 s after the load in GET /games of every seat, then
// /round, /series-template and /bond in turn; a tailnet seat held behind Chrome's local-network prompt): framed by a lobby, this client asks
// it for the round (arena-hosted-want) and waits up to HANDED_WAIT_MS for arena-hosted-round from window.parent at the handoff's back origin
// (handoffRoundOf); the contract, series line, committee bonds and manifest in it are checked as a seat's answers are (joinFromHanded,
// handedGame) and whatever is missing or fails is read from the seats - the games and the round in parallel now, not one after the other.
// Served from a public host, it never asks a private address (handoffPrivateHost, the page's #5121 rule): a seat there is asked at the public
// route the lobby handed (routes), else left out, and fetch/WebSocket to a private host are moved the same way or refused. With a client
// library older than #5196 (no joinFromHanded) all of this is skipped and the client reads as before.
//
// The pure parts are on window.ARENA_HOSTED (tests read them in a sandbox, packages/arena-node/test/hosted-games-3981.test.js).
(function () {
  'use strict';
  var W = typeof window !== 'undefined' ? window : globalThis;
  var HEX64 = /^[0-9a-f]{64}$/;

  /** The http(s) origin of a committee endpoint (ws(s)/http(s) URL), or null. */
  function httpOf(endpoint) {
    var u; try { u = new URL(String(endpoint)); } catch (e) { return null; }
    if (u.protocol === 'ws:') return 'http://' + u.host;
    if (u.protocol === 'wss:') return 'https://' + u.host;
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.protocol + '//' + u.host;
    return null;
  }
  /** The seats of a handoff, rank order, as http(s) origins (each once). */
  function seatsOf(h) {
    var out = [];
    (h && h.committee || []).forEach(function (c) { var o = httpOf(c && c.endpoint); if (o && out.indexOf(o) < 0) out.push(o); });
    return out;
  }
  /** The query the page's own joinFromQuery reads the round from: the round, its committee as the nodes, the first seat's bond as the named one. */
  function joinSearchOf(h) {
    var seats = seatsOf(h);
    if (!h || !HEX64.test(String(h.round)) || seats.length < 2) return null;
    return '?round=' + h.round + '&node=' + seats.map(encodeURIComponent).join(',') + '&bond=' + encodeURIComponent(seats[0]);
  }
  /** The round a play address names (/play/<64 hex>), or null. */
  function roundOfPath(pathname) {
    var m = /^\/play\/([0-9a-f]{64})$/.exec(String(pathname || ''));
    return m ? m[1] : null;
  }
  /** Where this tab keeps the handoff of a round (this origin's tab storage; it carries the session key, so never localStorage). */
  var keptKey = function (round) { return 'arena.hosted.handoff.' + round; };
  /**
   * THE HANDOFF OF THIS LOAD: the address's fragment first (then kept), else the one this tab kept for the address's round (a reload). `C` the
   * client library (handoffDecode), `store` the tab's sessionStorage. { ok, handoff, from: 'fragment' | 'kept' } or { ok: false, why }.
   */
  function handoffOf(loc, store, C, nowMs) {
    var round = roundOfPath(loc.pathname);
    if (!round) return { ok: false, why: 'this is not a round\'s play address' };
    var d = C.handoffDecode(loc.hash, { nowMs: nowMs });
    var from = 'fragment';
    if (!d.ok) {
      var kept = null; try { kept = store && store.getItem(keptKey(round)); } catch (e) { kept = null; }
      if (!kept) return d;
      var k = C.handoffCheck((function () { try { return JSON.parse(kept); } catch (e) { return null; } })());
      if (!k.ok) return k;
      if (Number(nowMs) > k.handoff.expires) return { ok: false, why: 'the handoff has expired: the round is over' };
      d = k; from = 'kept';
    }
    if (d.handoff.round !== round) return { ok: false, why: 'the handoff names another round than this address' };
    return { ok: true, handoff: d.handoff, from: from };
  }
  /** The login page's origin, as the handoff's way back names it. */
  function backOrigin(h) { try { var u = new URL(h.back); return u.origin === 'null' ? null : u.origin; } catch (e) { return null; } }
  /**
   * A STAKE REQUEST (ruling 12093): { type, v, id, round, kind: 'stake', game, stake (sat), session (the entry's session public key, hex) } with
   * the game's choice in one of the two forms the Entry Contract has - `commit` (64 hex) or `pick` (an outcome index) - never both.
   */
  function stakeRequest(C, h, o) {
    var r = { type: C.CONFIRM_REQUEST, v: 1, id: String(o.id), round: h.round, kind: 'stake', game: h.game, stake: Number(o.stake), session: String(o.session).toLowerCase() };
    if (o.commit !== undefined && o.pick !== undefined) throw new Error('a stake carries a commit or a pick, not both');
    if (o.commit !== undefined) r.commit = String(o.commit).toLowerCase();
    if (o.pick !== undefined) r.pick = Number(o.pick);
    return r;
  }
  /**
   * A MARKET ORDER FOR THE CONFIRMATION PAGE (§25B.4 kind order, kanban #4414): side (the outcome bought), price (on the confirm scale), size
   * (shares, one pays 1 sat), expiry (ms). The page shows them with the most it can lose and makes the order's entry on Confirm.
   */
  function orderRequest(C, h, o) {
    var r = { type: C.CONFIRM_REQUEST, v: 1, id: String(o.id), round: h.round, kind: 'order', side: Number(o.side), price: Number(o.price), size: Number(o.size), expiry: Number(o.expiry) };
    if (r.side !== 0 && r.side !== 1) throw new Error('an order buys outcome 0 or 1');
    if (!Number.isInteger(r.price) || r.price < 1 || r.price >= C.CONFIRM_PRICE_SCALE) throw new Error('an order\'s price lies inside the scale');
    if (!Number.isSafeInteger(r.size) || r.size < 1) throw new Error('an order buys at least one share');
    if (!Number.isSafeInteger(r.expiry) || r.expiry < 0) throw new Error('an order\'s expiry is ms');
    return r;
  }
  /**
   * A CANCEL OR A SELL OF AN ORDER THE LOGIN PAGE MADE (kanban #5126): the order's key is the page's (made from the wallet's seed), so the page
   * signs them, on the player's confirmation, as it signs the order. cancel: { entry } - the order's entry; sell: { entry, side (the outcome
   * sold), price (at least, on the confirm scale), size (shares, one pays 1 sat) }.
   */
  function cancelRequest(C, h, o) {
    var r = { type: C.CONFIRM_REQUEST, v: 1, id: String(o.id), round: h.round, kind: 'cancel', entry: String(o.entry).toLowerCase() };
    if (!HEX64.test(r.entry)) throw new Error('a cancel names its order\'s entry');
    return r;
  }
  function sellRequest(C, h, o) {
    var r = { type: C.CONFIRM_REQUEST, v: 1, id: String(o.id), round: h.round, kind: 'sell', entry: String(o.entry).toLowerCase(), side: Number(o.side), price: Number(o.price), size: Number(o.size) };
    if (!HEX64.test(r.entry)) throw new Error('a sell names its order\'s entry');
    if (r.side !== 0 && r.side !== 1) throw new Error('a sell sells outcome 0 or 1');
    if (!Number.isInteger(r.price) || r.price < 1 || r.price >= C.CONFIRM_PRICE_SCALE) throw new Error('a sell\'s price lies inside the scale');
    if (!Number.isSafeInteger(r.size) || r.size < 1) throw new Error('a sell sells at least one share');
    return r;
  }
  /**
   * WHAT THE FRAMING LOBBY CONFIRMS (kanban #5126): its arena-confirm-ready for this round, from window.parent at the login page's origin, may
   * name `kinds` - the request kinds it does. A lobby that names none does order and stake only. -> [kinds] or null (not that message).
   */
  function lobbyKindsOf(event, C, parent, origin, round) {
    var d = event && event.data;
    if (!event || !parent || event.source !== parent || event.origin !== origin || !d || d.type !== C.CONFIRM_READY || d.round !== round) return null;
    return Array.isArray(d.kinds) ? d.kinds.filter(function (k) { return typeof k === 'string'; }).slice(0, 16) : ['order', 'stake'];
  }
  /** Whether a message is the answer to request `id` from the confirmation window `win` at origin `origin`: the answer, or null. */
  function answerOf(event, C, win, origin, id) {
    if (!event || event.source !== win || event.origin !== origin) return null;
    var d = event.data;
    if (!d || typeof d !== 'object' || d.type !== C.CONFIRM_ANSWER || d.v !== 1 || d.id !== id) return null;
    return d;
  }
  /** Whether a message is the confirmation window's "ready" for round `round`. */
  function readyOf(event, C, win, origin, round) {
    var d = event && event.data;
    return !!(event && event.source === win && event.origin === origin && d && d.type === C.CONFIRM_READY && d.round === round);
  }
  /** THE LOBBY THAT FRAMES THIS CLIENT (kanban #5126): window.parent when this page runs in a frame, else null (top-level: a new window is asked). */
  function framedBy(win) { try { return win && win.parent && win.parent !== win ? win.parent : null; } catch (e) { return null; } }
  /** The message a framed client sends its lobby to go back (kanban #5126). */
  var HOSTED_BACK = 'arena-hosted-back';
  // `why` (kanban #5126 v32): 'window over' when a market's window ended - the lobby can frame the next window at once; 'the player' on a tap
  function backMessage(h, url, why) { var m = { type: HOSTED_BACK, v: 1, round: h.round, url: String(url) }; if (why) m.why = String(why); return m; }
  /** The stake of a round in whole sat (its contract's stakeMsat; a free round 0). */
  function stakeSatsOf(round) { return Math.ceil(Number(round && round.stakeMsat || 0) / 1000); }
  /** m:ss to a time, never below 0. */
  function clock(ms) { var s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

  /** How long a framed client waits for its lobby's hand-over before it reads the seats (kanban #5196). */
  var HANDED_WAIT_MS = 600;
  /** The message a framed client asks its lobby with (kanban #5196). */
  function wantMessage(C, h) { return { type: C.HANDOFF_ROUND_WANT || 'arena-hosted-want', v: 1, round: h.round }; }
  /** The seats this client asks (kanban #5196): with a #5196 library, none at a private host from a public client; else as seatsOf. */
  function seatsFor(h, C, pageHost, routes) {
    if (!C || typeof C.handoffPublicSeats !== 'function') return { seats: seatsOf(h), moved: 0, skipped: [] };
    return C.handoffPublicSeats(h && h.committee, { pageHost: pageHost, routes: routes || {} });
  }
  /** The query joinFromQuery reads, for given seats (kanban #5196: the public ones). */
  function joinSearchAt(h, seats) {
    if (!h || !HEX64.test(String(h.round)) || !seats || seats.length < 2) return null;
    return '?round=' + h.round + '&node=' + seats.map(encodeURIComponent).join(',') + '&bond=' + encodeURIComponent(seats[0]);
  }
  /**
   * NO PRIVATE DESTINATION FROM A PUBLIC CLIENT (kanban #5196, as the page's #5121 guard): `win.fetch` and `win.WebSocket` wrapped so a URL at
   * a private host goes to the route `routes()` hands for it, else is refused by name. Not installed on a client served from a private host, nor
   * with a library older than #5196. -> whether it was installed.
   */
  function guardPrivate(win, C, routes) {
    if (!win || !C || typeof C.handoffPrivateHost !== 'function' || typeof C.handoffRoutedUrl !== 'function') return false;
    var here = ''; try { here = win.location.hostname; } catch (e) { here = ''; }
    if (C.handoffPrivateHost(here)) return false;
    var hostOf = function (u) { try { return new URL(String(u).replace(/^ws(s?):/i, 'http$1:'), win.location.href).hostname; } catch (e) { return ''; } };
    var moveOf = function (u) {
      if (!C.handoffPrivateHost(hostOf(u))) return { to: u };
      var alt = C.handoffRoutedUrl(String(u), routes());
      if (alt) { win.ARENA_PRIVATE_MOVED = (win.ARENA_PRIVATE_MOVED || 0) + 1; return { to: alt }; }
      win.ARENA_PRIVATE_SKIPPED = (win.ARENA_PRIVATE_SKIPPED || 0) + 1;
      return { why: 'a private address is not asked from a public client: ' + hostOf(u) };
    };
    var of = win.fetch;
    if (of) win.fetch = function (input, init) {
      var u = typeof input === 'string' ? input : (input && input.url) || String(input);
      var m = moveOf(u);
      if (m.why) return Promise.reject(new TypeError(m.why));
      if (m.to === u) return of.apply(this, arguments);
      return of.call(this, m.to, typeof input === 'string' ? init : Object.assign({ method: input.method, headers: input.headers }, init || {}));
    };
    var OW = win.WebSocket;
    if (OW) {
      var G = function (url, protocols) {
        var m = moveOf(url);
        if (m.why) throw new Error(m.why);
        return protocols === undefined ? new OW(m.to) : new OW(m.to, protocols);
      };
      G.prototype = OW.prototype; G.CONNECTING = OW.CONNECTING; G.OPEN = OW.OPEN; G.CLOSING = OW.CLOSING; G.CLOSED = OW.CLOSED;
      win.WebSocket = G;
    }
    return true;
  }

  W.ARENA_HOSTED = { HANDED_WAIT_MS: HANDED_WAIT_MS, wantMessage: wantMessage, seatsFor: seatsFor, joinSearchAt: joinSearchAt, guardPrivate: guardPrivate, httpOf: httpOf, seatsOf: seatsOf, joinSearchOf: joinSearchOf, roundOfPath: roundOfPath, keptKey: keptKey, handoffOf: handoffOf,
    backOrigin: backOrigin, framedBy: framedBy, cancelRequest: cancelRequest, sellRequest: sellRequest, lobbyKindsOf: lobbyKindsOf, HOSTED_BACK: HOSTED_BACK, backMessage: backMessage, stakeRequest: stakeRequest, orderRequest: orderRequest, answerOf: answerOf, readyOf: readyOf, stakeSatsOf: stakeSatsOf, clock: clock };
  if (typeof document === 'undefined' || !W.ARENACLIENT) return;   // a test's sandbox: the pure parts only

  // ------------------------------------------------------------ the page
  var C = W.ARENACLIENT;
  var A = W.ARENA_HOSTED;
  var verify = function (sig, msg, key) { try { return !!W.ARENA_CURVE.verify(sig, msg, key); } catch (e) { return false; } };
  A.verify = verify;
  A.state = { step: 'start', at: Date.now() };
  A.log = [];
  A.step = function (s, extra) { A.state = Object.assign({ step: s, at: Date.now() }, extra || {}); A.log.push(A.state); if (A.log.length > 200) A.log.shift(); console.log('[hosted] ' + s + (extra ? ' ' + JSON.stringify(extra).slice(0, 300) : '')); };
  var store = null; try { store = W.sessionStorage; } catch (e) { store = null; }

  // THE HANDOFF, OUT OF THE ADDRESS FIRST
  var got = handoffOf(location, store, C, Date.now());
  if (location.hash) history.replaceState(null, '', location.pathname);
  A.ready = (function () {
    if (!got.ok) return Promise.reject(new Error(got.why));
    var h = got.handoff;
    try { store.setItem(keptKey(h.round), JSON.stringify(h)); } catch (e) { /* a tab without storage: a reload is not resumed */ }
    A.handoff = h; A.via = [h.hoster];
    // kanban #5196: the routes the lobby handed (none yet), the private guard, the seats a public client may ask
    A.routes = {};
    A.guarded = guardPrivate(W, C, function () { return A.routes; });
    var pageHost = ''; try { pageHost = location.hostname; } catch (e) { pageHost = ''; }
    var picked = seatsFor(h, C, pageHost, A.routes);
    A.seats = picked.seats;
    A.step('reading', { round: h.round.slice(0, 16), hoster: h.hoster.slice(0, 8), rank: h.rank, from: got.from, seats: A.seats.length, skipped: picked.skipped.length });
    // THE LOBBY'S HAND-OVER (kanban #5196): asked once, waited for up to HANDED_WAIT_MS; only from window.parent at the back origin, for this round
    var lobby = framedBy(W), backAt = backOrigin(h);
    var handed = (!lobby || !backAt || typeof C.joinFromHanded !== 'function' || typeof C.handoffRoundOf !== 'function') ? Promise.resolve(null) : new Promise(function (resolve) {
      var done = false;
      var finish = function (m) { if (done) return; done = true; W.removeEventListener('message', on); resolve(m); };
      var on = function (event) { var m = C.handoffRoundOf(event, { parent: lobby, origin: backAt, round: h.round }); if (m) finish(m); };
      W.addEventListener('message', on);
      try { lobby.postMessage(wantMessage(C, h), backAt); } catch (e) { /* the lobby is gone */ }
      setTimeout(function () { finish(null); }, HANDED_WAIT_MS);
    });
    var tRead = Date.now();
    handed = handed.then(function (m) {
      if (m) {
        A.routes = m.routes || {};
        picked = seatsFor(h, C, pageHost, A.routes);
        A.seats = picked.seats;
      }
      A.handed = m ? { atMs: Date.now() - tRead, bonds: m.bonds.length, manifest: !!m.manifest } : null;
      A.step(m ? 'handed' : 'not handed', { ms: Date.now() - tRead, seats: A.seats.length, moved: picked.moved, skipped: picked.skipped.length });
      return m;
    });
    // the session key (the page made it and the entry names its public half)
    var pub = crypto.subtle.importKey('pkcs8', C.fromHex(h.session), { name: 'Ed25519' }, true, ['sign']).then(function (k) {
      A.sessionKey = k;
      return crypto.subtle.exportKey('jwk', k);
    }).then(function (j) {
      var b = atob(String(j.x).replace(/-/g, '+').replace(/_/g, '/'));
      return Uint8Array.from(b, function (ch) { return ch.charCodeAt(0); });
    });
    // the game as its seats serve it, its developer's signature checked (games.js fetchGames)
    // (kanban #5196: the handed manifest first, checked as fetchGames checks a seat's - handedGame; else GET /games as before)
    var games = handed.then(function (m) {
      var own = m && m.manifest && typeof C.handedGame === 'function' ? C.handedGame({ manifestHex: m.manifest, gameIdHex: h.game }).catch(function () { return null; }) : Promise.resolve(null);
      return own.then(function (g) {
        if (g) return g;
        return C.fetchGames({ nodes: A.seats }).then(function (all) {
          var mine = (all && all.games || []).find(function (x) { return x.id === h.game; });
          if (!mine) throw new Error('no seat of the round serves the game the handoff names, signed by its developer');
          return mine;
        });
      });
    });
    // the round and its chain (kanban #5196: beside the games, not after them; the handed parts checked by joinFromHanded)
    var joined = handed.then(function (m) {
      var search = joinSearchAt(h, A.seats);
      return m ? C.joinFromHanded(search, m) : C.joinFromQuery(search);
    });
    return Promise.all([pub, games, joined]).then(function (x) {
      var named = x[2];
      if (!named || C.toHex(C.roundId(named.round)) !== h.round) throw new Error('the committee did not hand over the round the handoff names');
      A.sessionPub = x[0]; A.sessionPubHex = C.toHex(x[0]); A.game = x[1]; A.round = named.round; A.nodes = named.nodes && named.nodes.length ? named.nodes : A.seats;
      A.step('ready', { stakeSats: stakeSatsOf(named.round), entryClose: Number(named.round.entryCloseMs), game: (A.game.title || A.game.name || '').slice(0, 40) });
      return A;
    });
  })();

  // THE CONFIRMATION WINDOW (§25B.4): a stake the login page makes, asked from a tap
  var asking = null;
  A.askStake = function (o) { return ask(o, 'stake'); };
  /** A market order, asked from a tap (kanban #4414): { side, price, size, expiry }; answered as a stake is, { ok, result: { entry } }. */
  A.askOrder = function (o) { return ask(o, 'order'); };
  /** A cancel and a sell of an order the login page made (kanban #5126): { entry } and { entry, side, price, size }; answered { ok, why, result }. */
  A.askCancel = function (o) { return ask(o, 'cancel'); };
  A.askSell = function (o) { return ask(o, 'sell'); };
  // THE KINDS THE FRAMING LOBBY CONFIRMS (kanban #5126): order and stake until it names more in its ready; `A.onLobbyKinds(f)` is told each time
  A.lobbyKinds = ['order', 'stake'];
  var kindsSeen = [];
  A.onLobbyKinds = function (f) { kindsSeen.push(f); try { f(A.lobbyKinds); } catch (e) { /* the game's */ } };
  W.addEventListener('message', function (event) {
    var h = A.handoff, lobby = framedBy(W);
    if (!h || !lobby) return;
    var k = lobbyKindsOf(event, C, lobby, backOrigin(h), h.round);
    if (!k) return;
    A.lobbyKinds = k;
    kindsSeen.forEach(function (f) { try { f(k); } catch (e) { /* the game's */ } });
  });
  var ask = function (o, kind) {
    var h = A.handoff;
    if (!h) return Promise.reject(new Error('no handoff'));
    if (asking) return Promise.reject(new Error('a request is already open in your login page\'s window'));
    var origin = backOrigin(h);
    if (!origin) return Promise.reject(new Error('the login page this round came from has no origin a window can answer from'));
    var id = 'r' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
    var req;
    try {
      req = kind === 'order' ? orderRequest(C, h, Object.assign({ id: id }, o)) : kind === 'cancel' ? cancelRequest(C, h, Object.assign({ id: id }, o))
        : kind === 'sell' ? sellRequest(C, h, Object.assign({ id: id }, o)) : stakeRequest(C, h, Object.assign({ id: id, session: A.sessionPubHex }, o));
    } catch (e) { return Promise.reject(e); }
    // IN THE LOBBY'S OWN TAB (kanban #5126): the lobby that frames this client is asked, no window is opened
    var lobby = framedBy(W);
    // else opened on the tap itself (no await before it): a browser opens a window only from a player's gesture
    var win = lobby || W.open(C.confirmUrl(h), 'arena-confirm-' + h.round.slice(0, 16));
    if (!win) return Promise.reject(new Error('this browser did not open your login page\'s window: allow pop-ups for this address and tap again'));
    A.step('asking', kind === 'order' ? { kind: 'order', id: id, side: req.side, price: req.price, size: req.size, expiry: req.expiry }
      : kind === 'cancel' || kind === 'sell' ? { kind: kind, id: id, entry: req.entry.slice(0, 16), side: req.side, price: req.price, size: req.size }
      : { kind: 'stake', id: id, stake: req.stake, commit: !!req.commit, pick: req.pick === undefined ? null : req.pick });
    asking = new Promise(function (resolve) {
      var sent = false;
      var t0 = Date.now();
      var send = function () { if (!sent) { sent = true; try { win.postMessage(req, origin); } catch (e) { /* gone */ } } };
      var onMsg = function (event) {
        if (readyOf(event, C, win, origin, h.round)) { send(); return; }
        var a = answerOf(event, C, win, origin, id);
        if (!a) return;
        done({ ok: !!a.ok, why: a.why || null, result: a.result || null });
      };
      var tick = setInterval(function () {
        if (win.closed) { done({ ok: false, why: 'your login page\'s window was closed before it answered' }); return; }
        // an answer takes as long as the player and the seats take (a deposit, the locks): ten minutes at most
        if (Date.now() - t0 > 600000) done({ ok: false, why: 'your login page did not answer in ten minutes' });
      }, 500);
      var done = function (a) { clearInterval(tick); W.removeEventListener('message', onMsg); asking = null; A.step(a.ok ? 'asked' : 'not asked', { id: id, why: a.why, result: a.result }); resolve(a); };
      W.addEventListener('message', onMsg);
      if (lobby) send();   // kanban #5126: the framing lobby listens already - the request goes at once, on the tap
    });
    return asking;
  };
  /** The way back to the login page (?returned=<round>&via=<hosters used>), at once. */
  A.back = function (why) {
    var h = A.handoff;
    if (!h) { history.back(); return; }
    A.step('back', { why: why || 'the player' });
    try { store.removeItem(keptKey(h.round)); } catch (e) { /* none */ }
    var url = C.handoffReturnUrl(h, { via: A.via });
    // kanban #5126: framed, the lobby goes back in its own tab (it takes the url); this frame does not load the login page inside itself
    var lobby = framedBy(W), origin = backOrigin(h);
    if (lobby && origin) { try { lobby.postMessage(backMessage(h, url, why || 'the player'), origin); return; } catch (e) { /* the lobby is gone: as top-level */ } }
    location.assign(url);
  };
})();
