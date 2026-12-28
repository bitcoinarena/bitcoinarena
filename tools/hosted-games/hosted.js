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
// The pure parts are on window.ARENA_HOSTED (tests read them in a sandbox, packages/arena-node/test/hosted-games-3981.test.js).
(function () {
  'use strict';
  var W = typeof window !== 'undefined' ? window : globalThis;
  var HEX64 = /^[0-9a-f]{64}$/;

  /**
   * The http(s) address of a committee endpoint (ws(s)/http(s) URL), PATH KEPT, or null (kanban #6119, #6084, as #6074 for Next Block: a seat at
   * https://<shared host>/<path> asked at the bare host is taken for dead for the whole round, and several of them become one address).
   */
  function httpOf(endpoint) {
    var u; try { u = new URL(String(endpoint)); } catch (e) { return null; }
    var way = { 'ws:': 'http:', 'wss:': 'https:', 'http:': 'http:', 'https:': 'https:' }[u.protocol];
    return way ? way + '//' + u.host + u.pathname.replace(/\/+$/, '') : null;
  }
  /** The seats of a handoff, rank order, as http(s) addresses, path kept (each once). */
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
  /**
   * READS WHOSE ADDRESS THE PAGE ALREADY KNOWS ARE ASKED AT ONCE (kanban #5990: a game opens within 2 s of the tap): the round at its first seat and every seat's bond,
   * beside the game list, each handed to the library when it asks for exactly that address - which it reads, judges and times out as before. Only the waiting moved
   */
  function askedAhead(seats, round, fetcher) {
    var ahead = new Map();
    [seats[0] + '/round?id=' + round, seats[0]].concat(seats.map(function (s) { return s + '/bond'; })).forEach(function (u) { var p = Promise.resolve().then(function () { return fetcher(u); }); p.catch(function () {}); ahead.set(u, p); });
    return function (url, init) {
      var p = ahead.get(String(url));
      if (!p || (init && init.method && init.method !== 'GET')) return fetcher(url, init);
      ahead.delete(String(url));
      var signal = init && init.signal;
      if (!signal) return p;
      return new Promise(function (ok, no) {
        var stop = function () { no(signal.reason || new Error('aborted')); };
        if (signal.aborted) stop(); else { signal.addEventListener('abort', stop, { once: true }); p.then(ok, no); }
      });
    };
  }
  /**
   * THE SEATS' TIME, NOT THE DEVICE'S (kanban #6083, #6901; middleClock and seatsClock as Next Block v16 has them, 7a58cba4a5): the round starts and its marks are due by the seats' clocks; a device 26 s slow began the run so late that no mark was taken,
   * and one 10 minutes off could not read its run. `answers`: [{ node, at, trip }], each a committee member's own signed clock less the page's count of ms, and how long the ask took
   * (the seat's time lies anywhere in it). One answer a member, its quickest; those over 3 s only when the others are too few. The middle one of at least two thirds of the `of`
   * members, or, when no more come (`last`), of more than half; and three must agree on it: a wrong clock among them, or a lying seat, does not move it past the right ones.
   * -> { at, slack: how far off it may be, n }, or null
   */
  function middleClock(answers, of, last) {
    var by = {}, need = last ? Math.floor(of / 2) + 1 : Math.ceil(of * 2 / 3);
    (answers || []).forEach(function (a) { if (isFinite(a.at) && (!by[a.node] || a.trip < by[a.node].trip)) by[a.node] = a; });
    var all = Object.keys(by).map(function (k) { return by[k]; }), quick = all.filter(function (a) { return a.trip <= 3000; }), use = quick.length >= need ? quick : all;
    if (!of || use.length < need) return null;
    use.sort(function (a, b) { return a.at - b.at; }); var mid = use[Math.floor((use.length - 1) / 2)];
    if (use.filter(function (a) { return Math.abs(a.at - mid.at) <= 2000 + (a.trip + mid.trip) / 2; }).length < Math.min(3, need)) return null;
    return { at: mid.at, slack: Math.max.apply(null, use.map(function (a) { return a.trip / 2; })), n: use.length };
  }
  /**
   * Date.now() from here on: the time at `count` 0 plus `count`, a clock nothing sets (performance.now), so a device clock that jumps in mid-run moves nothing. The seats' time is
   * taken when the device is more than 2 s off it, their answers being whole seconds, and more than the asks' own slack. `D` the Date to correct, `count` -> ms, `of` how many members,
   * `ask(give)` asks them all, hands each answer to `give` (null: one that did not hold), stops waiting when that says true -> Promise, `later(f, ms)` a timer.
   * `begun()`: the run has begun; then the clock is not set back any more, or the game would count down to its start once more in mid-run.
   * THE DEVICE SLEPT, or its clock was set, when that and the count parted: `count` may have stood meanwhile, so no answer to an ask from before counts any more, and all are asked
   * again. Too few answers (no network yet): asked again after 1, 2, 4 and then every 5 s, for as long as it takes (every 30 s after two minutes).
   * -> { ready: resolves when the first ask is through, look: to be called every few seconds, known(): a time has been taken, when(ms): resolves once one is, at most after ms }
   */
  function seatsClock(D, count, ask, of, log, later, begun) {
    var device = D.now.bind(D), zero = device() - count(), parted = zero, stretch = 0, asking = -1, held = [], thrown = 0, taken = false, tries = 0, waiting = [], done, ready = new Promise(function (ok) { done = ok; });
    D.now = function () { return Math.floor(zero + count()); };
    var moved = function () { var now = device() - count(); if (Math.abs(now - parted) <= 2000) return false; parted = now; stretch++; held = []; thrown = 0; taken = false; tries = 0; return true; };
    var take = function (last) {
      var mid = middleClock(held, of, last); if (!mid) return false;
      var off = mid.at - zero, far = Math.abs(off) > 2000 + mid.slack, stay = far && off < 0 && begun();
      if (!taken || far && !stay) log(mid.n + ' of ' + of + ' seats\' times taken, ' + thrown + ' did not hold: this clock is ' + (Math.abs(off) / 1000).toFixed(1) + ' s ' + (off > 0 ? 'behind' : 'ahead of') + ' theirs' + (stay ? ', and is not set back in mid-run' : far ? ', theirs is taken' : ''));
      if (far && !stay) zero = mid.at; taken = true; waiting.splice(0).forEach(function (w) { w(); }); return true;
    };
    var go = function () {
      if (taken || asking === stretch) return;
      var mine = asking = stretch;
      ask(function (a) {
        if (moved()) go();
        if (mine !== stretch) return true;
        if (a) held.push(a); else thrown++;
        return a ? take(asking !== mine) : false;
      }).then(function () {
        if (moved()) go();
        if (mine !== stretch) return;
        asking = -1; if (!taken && !take(true)) {
          if (!tries) log('only ' + held.length + ' of ' + of + ' seats\' times, ' + thrown + ' did not hold: the device\'s clock stays until more answer');
          later(function () { if (mine === stretch) go(); }, [1000, 2000, 4000][tries] || (tries < 25 ? 5000 : 30000)); tries++;
        }
        done();
      });
    };
    go();
    return { ready: ready, look: function () { if (moved()) go(); }, known: function () { return taken; },
      when: function (ms) { return new Promise(function (ok) { if (taken) return ok(); waiting.push(ok); later(ok, ms); }); } };
  }
  /**
   * Every member of the handoff's committee asked at once for its clock, signed with its key over this page's nonce (GET /identity). Waited for until more than half answered
   * and the rest a second more; not at all once those left cannot make a half; 8 s at most. A library that cannot check the answer leaves the device's clock
   */
  function clockOfSeats(D, h, C, env) {
    if (typeof C.verifyIdentityAt !== 'function') return { ready: Promise.resolve() };
    var members = Object.keys((h.committee || []).reduce(function (m, c) { m[String(c.node).toLowerCase()] = 1; return m; }, {})).length, half = Math.floor(members / 2) + 1;
    return seatsClock(D, env.count, function (give) {
      return new Promise(function (done) {
        var told = {}, left = 0, soon = null, end = function () { clearTimeout(late); clearTimeout(soon); done(); }, late = setTimeout(end, 8000);
        (h.committee || []).forEach(function (c) {
          var at = httpOf(c && c.endpoint), node = String(c.node).toLowerCase(), nonce = env.random(new Uint8Array(32)), t0 = env.count(); if (!at) return;
          left++;
          Promise.resolve().then(function () { return env.fetch(at + '/identity?nonce=' + C.toHex(nonce) + '&url=' + encodeURIComponent(at + '/identity'), { cache: 'no-store', signal: AbortSignal.timeout(20000) }); })
            .then(function (r) { return r.ok ? r.json() : null; }).then(function (a) {
              var t1 = env.count(), holds = !!a && C.verifyIdentityAt(a, { nonce: nonce, url: at + '/identity', nowS: a.time, verify: env.verify }) === node;
              if (holds) told[node] = 1;
              if (give(holds ? { node: node, at: a.time * 1000 + 500 - (t0 + t1) / 2, trip: t1 - t0 } : null)) end();
            }).catch(function () { /* that seat says no time */ }).then(function () {
              left--; var n = Object.keys(told).length;
              if (left === 0 || n + left < half) end(); else if (n >= half && !soon) soon = setTimeout(end, 1000);
            });
        });
        if (!left) end();
      });
    }, members, env.log, env.later, env.begun);
  }
  /**
   * BEFORE A GAME SAYS "TOO LATE" (ruled on kanban #6901) it has the seats' time or a proven failure to get it: with none taken yet, and too late by the device's own clock
   * (`late()`), the time asks are waited for, at most 10 s; with a time taken, or not too late, not at all. The caller asks `late()` again after it
   */
  var SEAT_TIME_WAIT_MS = 10000;
  function beforeLate(clock, late, ms) { return !late() || !clock.when || clock.known() ? Promise.resolve() : clock.when(Math.min(ms || SEAT_TIME_WAIT_MS, SEAT_TIME_WAIT_MS)); }
  /**
   * HAS THE RUN BEGUN, so that the clock is not set back any more (kanban #6901, as 332bc77cf9)? Only once a seat took a mark of it: every state the page reaches by its
   * own clock (the start is over, the run is running) says nothing while that clock may be the wrong one, and a refused correction would keep it wrong. A move of Rock
   * Paper Scissors waits for no clock, so nothing there ever refuses one
   */
  function beganBy(step, extra) { return step === 'sent' && !!extra && Number(extra.receipts) > 0; }
  /** A length of time is the difference of two of these, a clock nothing sets: the page's Date is moved to the seats' time in mid-wait (critic R2, kanban #6083) */
  function mono() { return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now(); }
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

  W.ARENA_HOSTED = { mono: mono, now: function () { return Date.now(); }, middleClock: middleClock, seatsClock: seatsClock, clockOfSeats: clockOfSeats, beganBy: beganBy, beforeLate: beforeLate, httpOf: httpOf, seatsOf: seatsOf, joinSearchOf: joinSearchOf, roundOfPath: roundOfPath, keptKey: keptKey, handoffOf: handoffOf,
    backOrigin: backOrigin, framedBy: framedBy, cancelRequest: cancelRequest, sellRequest: sellRequest, lobbyKindsOf: lobbyKindsOf, HOSTED_BACK: HOSTED_BACK, backMessage: backMessage, stakeRequest: stakeRequest, orderRequest: orderRequest, answerOf: answerOf, readyOf: readyOf, stakeSatsOf: stakeSatsOf, clock: clock };
  if (typeof document === 'undefined' || !W.ARENACLIENT) return;   // a test's sandbox: the pure parts only

  // ------------------------------------------------------------ the page
  var C = W.ARENACLIENT;
  var A = W.ARENA_HOSTED;
  var verify = function (sig, msg, key) { try { return !!W.ARENA_CURVE.verify(sig, msg, key); } catch (e) { return false; } };
  A.verify = verify;
  A.state = { step: 'start', at: Date.now() };
  A.log = [];
  A.step = function (s, extra) { if (beganBy(s, extra)) A.begunYet = true; A.state = Object.assign({ step: s, at: Date.now() }, extra || {}); A.log.push(A.state); if (A.log.length > 200) A.log.shift(); console.log('[hosted] ' + s + (extra ? ' ' + JSON.stringify(extra).slice(0, 300) : '')); };
  var store = null; try { store = W.sessionStorage; } catch (e) { store = null; }

  // THE HANDOFF, OUT OF THE ADDRESS FIRST
  var got = handoffOf(location, store, C, 0);   // over or not is asked below, by the seats' clock
  if (location.hash) history.replaceState(null, '', location.pathname);
  // THE SEATS' TIME FIRST (clockOfSeats): the page's Date.now() is theirs from here on, for this script, the library and the game's
  // once a seat took a mark of the run the clock is not set back (A.begunYet, set by A.step)
  var seatTime = got.ok ? clockOfSeats(Date, got.handoff, C, { fetch: function (u, o) { return W.fetch(u, o); }, random: function (a) { return crypto.getRandomValues(a); }, count: function () { return performance.now(); }, verify: verify, log: function (x) { console.log('[hosted] ' + x); },
    later: function (f, ms) { setTimeout(f, ms); }, begun: function () { return !!A.begunYet; } }) : { ready: Promise.resolve() };
  if (seatTime.look) setInterval(seatTime.look, 2000);
  A.seatTimeBy = function (late, ms) { return beforeLate(seatTime, late, ms); };
  A.ready = (function () {
    if (!got.ok) return Promise.reject(new Error(got.why));
    var h = got.handoff;
    try { store.setItem(keptKey(h.round), JSON.stringify(h)); } catch (e) { /* a tab without storage: a reload is not resumed */ }
    A.handoff = h; A.seats = seatsOf(h); A.via = [h.hoster];
    A.step('reading', { round: h.round.slice(0, 16), hoster: h.hoster.slice(0, 8), rank: h.rank, from: got.from });
    // the session key (the page made it and the entry names its public half)
    var pub = crypto.subtle.importKey('pkcs8', C.fromHex(h.session), { name: 'Ed25519' }, true, ['sign']).then(function (k) {
      A.sessionKey = k;
      return crypto.subtle.exportKey('jwk', k);
    }).then(function (j) {
      var b = atob(String(j.x).replace(/-/g, '+').replace(/_/g, '/'));
      return Uint8Array.from(b, function (ch) { return ch.charCodeAt(0); });
    });
    // the game as its seats serve it, its developer's signature checked (games.js fetchGames)
    // the round's reads start beside the game list (kanban #5990); what they say is judged after it, as before
    var search = joinSearchOf(h);
    var read = search && W.fetch ? C.joinFromQuery(search, { fetcher: askedAhead(A.seats, h.round, function (u, o) { return W.fetch(u, o); }), kept: true }) : Promise.resolve(C.joinFromQuery(search));
    var roundRead = Promise.resolve(read); roundRead.catch(function () {});
    var games = C.fetchGames({ nodes: A.seats, wanted: h.game }).then(function (g) {   // on as soon as more than half of the seats hold it (kanban #5990)
      var mine = (g && g.games || []).find(function (x) { return x.id === h.game; });
      if (!mine) throw new Error('no seat of the round serves the game the handoff names, signed by its developer');
      if (W.arenaBar) W.arenaBar(4);   // the page's loading bar (client.mjs, kanban #6259)
      return mine;
    });
    return Promise.all([pub, games, games.then(function () { return roundRead; }), seatTime.ready]).then(function (x) {
      var named = x[2];
      // too late by this device's clock alone is not said (beforeLate): the handoff's end. What a round's own times end, the game asks for itself
      return A.seatTimeBy(function () { return Date.now() > h.expires; }).then(function () {
      if (Date.now() > h.expires) throw new Error('the handoff has expired: the round is over');
      if (!named || C.toHex(C.roundId(named.round)) !== h.round) throw new Error('the committee did not hand over the round the handoff names');
      A.sessionPub = x[0]; A.sessionPubHex = C.toHex(x[0]); A.game = x[1]; A.round = named.round; A.nodes = named.nodes && named.nodes.length ? named.nodes : A.seats;
      A.step('ready', { stakeSats: stakeSatsOf(named.round), entryClose: Number(named.round.entryCloseMs), game: (A.game.title || A.game.name || '').slice(0, 40) });
      if (W.arenaBar) W.arenaBar(5);
      return A;
      });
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
      var t0 = mono();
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
        if (mono() - t0 > 600000) done({ ok: false, why: 'your login page did not answer in ten minutes' });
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
