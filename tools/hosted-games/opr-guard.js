// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN'S FIRST SCRIPT, INLINE IN THE CLIENT'S HTML: THE HOSTING SEAT DIES WHILE THE GAME LOADS (kanban #6084, as #6074 for Next Block; spec §25B.5).
//
// The client is one HTML file and scripts by hash, all from the node that hosts the round (the play policy takes scripts from nowhere else). Up to version 3 a
// node that died in those seconds left "Loading …" on the screen for good, and the run's clock went on: the first mark is due ~35 s after the entry, so the
// attempt was lost. This script stands in the page itself (client.mjs; the play policy allows it by its hash), so it is there whenever the page is:
//   - a script that did not load, or a node that twice in a row does not answer beside the load, moves the tab to the next node of the round, with the same
//     handoff (§25B.5: from one node's address straight to the next). A slow line is no dead node: as long as the node answers, the load goes on;
//   - the round's contract, asked of one seat after the other by the library (30 s for a silent one, and the hoster is first), is asked of the next seats
//     too when one says nothing for HEDGE_MS. Which seat answered decides nothing: the library checks the bytes against the round's id;
//   - startOver(why) for the game script, when the round could not be read: this page again if its node answers, else the next node.
//
// THE NEXT NODE'S WORD: with the library and the curve loaded it is asked as the login page asks (C.handoffFailover: its identity and a signed ready). Before that
// no signature can be checked here; the node is then one the login page itself put in the handoff's committee, asked for this round and this client.
// The pure parts are on window.ARENA_OPR_GUARD (packages/arena-node/test/opr-dead-seat-6084.test.js).
(function () {
  'use strict';
  var W = typeof window !== 'undefined' ? window : globalThis;
  var HEX64 = /^[0-9a-f]{64}$/;
  var HEDGE_MS = 1200, PROBE_MS = 2500, LOOK_MS = 4000, FIRST_LOOK_MS = 2500, LOOK_EVERY_MS = 1500, AGAIN_MS = 1500, GIVE_UP_MS = 60000;

  /** The http(s) address of a committee endpoint, path kept, or null (as hosted.js httpOf). */
  function originOf(endpoint) {
    var u; try { u = new URL(String(endpoint)); } catch (e) { return null; }
    var p = { 'ws:': 'http:', 'http:': 'http:', 'wss:': 'https:', 'https:': 'https:' }[u.protocol];
    return p ? p + '//' + u.host + u.pathname.replace(/\/+$/, '') : null;
  }
  /** The handoff of this load, read only to know the round's nodes: the address's fragment, else the one this tab kept for the address's round. hosted.js checks it. */
  function handoffOf(loc, store) {
    var m = /^\/play\/([0-9a-f]{64})$/.exec(String(loc.pathname || '')); if (!m) return null;
    var f = /(?:^#?|&)arena-handoff=([A-Za-z0-9_-]+)(?:&|$)/.exec(String(loc.hash || '')), h = null;
    try {
      if (f) { var b = atob(f[1].replace(/-/g, '+').replace(/_/g, '/')); h = JSON.parse(new TextDecoder().decode(Uint8Array.from(b, function (c) { return c.charCodeAt(0); }))); }
      else h = JSON.parse((store && store.getItem('arena.hosted.handoff.' + m[1])) || 'null');
    } catch (e) { h = null; }
    return h && h.round === m[1] && HEX64.test(String(h.hoster)) && Array.isArray(h.committee) ? h : null;
  }
  /** The nodes after the handoff's hoster that can host (an address of their own, no path behind a shared host), in rank order: [{ node, origin, rank }]. */
  function ranksAfter(h) {
    var all = h.committee.map(function (c, i) { return { node: String(c && c.node).toLowerCase(), origin: originOf(c && c.endpoint), rank: i + 1 }; });
    var at = all.map(function (x) { return x.node; }).indexOf(String(h.hoster).toLowerCase());
    return all.slice(at + 1).filter(function (x) { return x.origin && HEX64.test(x.node) && new URL(x.origin).origin === x.origin; });
  }
  /** The address of the same round at another node, the handoff in the fragment only (handoff.js handoffPlayUrl). */
  function playUrl(h, next) {
    var o = {}; for (var k in h) o[k] = h[k]; o.hoster = next.node; o.rank = next.rank;
    var s = ''; new TextEncoder().encode(JSON.stringify(o)).forEach(function (x) { s += String.fromCharCode(x); });
    return next.origin + '/play/' + h.round + '#arena-handoff=' + btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  /** Whether a node says it is ready to host this round with this client; `node` null: whether it is there at all. Never from the browser's cache, never longer than `ms`. */
  function readyAt(origin, h, node, fetcher, ms) {
    var n = ''; crypto.getRandomValues(new Uint8Array(32)).forEach(function (x) { n += ('0' + x.toString(16)).slice(-2); });
    var ac = new AbortController(), t, late = new Promise(function (ok) { t = setTimeout(function () { ac.abort(); ok(false); }, ms); });
    var asked = Promise.resolve().then(function () { return fetcher(origin + '/hosting/ready?round=' + h.round + '&nonce=' + n, { signal: ac.signal, cache: 'no-store' }); }).then(function (r) {
      if (!node) return r.status < 500;
      return r.ok ? r.json().then(function (a) { return !!a && a.round === h.round && a.nonce === n && a.node === node && a.client === h.client; }) : false;
    }).catch(function () { return false; });
    return Promise.race([asked, late]).then(function (x) { clearTimeout(t); return x; });
  }
  /**
   * ONE ANSWER FROM SEVERAL SEATS: the first of `origins` is asked; the next one when that failed, answered no 2xx, or said nothing for `ms`. -> the first 2xx
   * Response, else the first answer there was, else it throws.
   */
  function hedge(origins, path, init, fetcher, ms) {
    return new Promise(function (ok, no) {
      var at = 0, open = 0, over = false, other = null, err = null, timer = null;
      var ask = function () {
        clearTimeout(timer);
        if (over || at >= origins.length) return;
        var o = origins[at++]; open++;
        if (at < origins.length) timer = setTimeout(ask, ms);
        Promise.resolve().then(function () { return fetcher(o + path, init); }).then(function (r) { if (r && r.ok) { if (!over) { over = true; clearTimeout(timer); ok(r); } } else other = other || r; }, function (e) { err = err || e; })
          .then(function () { open--; if (over) return; if (at < origins.length) ask(); else if (!open) { over = true; if (other) ok(other); else no(err || new Error('no seat answered')); } });
      };
      ask();
    });
  }
  W.ARENA_OPR_GUARD = { originOf: originOf, handoffOf: handoffOf, ranksAfter: ranksAfter, playUrl: playUrl, readyAt: readyAt, hedge: hedge };
  if (typeof document === 'undefined' || typeof location === 'undefined') return;   // a test's sandbox: the pure parts only

  // ------------------------------------------------------------ the page
  var G = W.ARENA_OPR_GUARD, store = null; try { store = W.sessionStorage; } catch (e) { store = null; }
  var h = handoffOf(location, store), real = W.fetch.bind(W), up = false, going = null, own = location.origin;
  // a length of time is counted on a clock nothing sets: hosted.js moves Date.now() to the seats' time later on this page (kanban #6083)
  var mono = function () { return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now(); };
  var say = function (t, bad) { var el = document.getElementById('say'); if (el) { el.textContent = t; el.className = 'why' + (bad ? ' bad' : ''); } console.log('[hosted] ' + t); };
  var seats = []; ((h && h.committee) || []).forEach(function (c) { var o = originOf(c && c.endpoint); if (o && seats.indexOf(o) < 0) seats.push(o); });

  // the reads the library makes of one seat after the other, each answer checked by it against the round's own id
  W.fetch = function (input, init) {
    var u = null; try { u = typeof input === 'string' ? new URL(input, location.href) : null; } catch (e) { u = null; }
    var at = u && /^(.*)(\/(?:round|series-template))$/.exec(u.origin + u.pathname), seat = at && at[1];   // the seat's address, with its path where it has one
    if (!at || seats.indexOf(seat) < 0 || (init && init.method && init.method !== 'GET')) return real(input, init);
    return hedge([seat].concat(seats.filter(function (s) { return s !== seat; })), at[2] + u.search, init, real, HEDGE_MS);
  };

  /** The next node that stands, or null. */
  var nextNode = function () {
    var C = W.ARENACLIENT, V = W.ARENA_CURVE;
    if (C && C.handoffFailover && V && V.verify) {
      return C.handoffFailover({ handoff: h, verify: function (s, m, k) { try { return !!V.verify(s, m, k); } catch (e) { return false; } }, fetcher: real })
        .then(function (f) { return f.ok ? f.url : null; }, function () { return null; });
    }
    var left = ranksAfter(h);
    var ask = function () { var x = left.shift(); if (!x) return Promise.resolve(null); return readyAt(x.origin, h, x.node, real, PROBE_MS).then(function (yes) { return yes ? playUrl(h, x) : ask(); }); };
    return ask();
  };
  /** Away from a node that is gone: to the next one, asked again until one stands. `mayStay`: this page's own node is asked first and loaded again when it answers. */
  // SILENCE IS NO PROOF OF A DEAD NODE on a line that is busy with the client's own scripts: it is left for silence only when another node answers while it still does not
  var leave = function (why, mayStay, silent) {
    if (going) return going;
    if (!h) return Promise.resolve({ ok: false, why: 'this address names no other node' });
    console.log('[hosted] the hosting node is gone (' + why + ')'); say('The node that hosts your game went away: going on with the next one …');
    var t0 = mono();
    // a load that came through after all (a line that was only slow) is not left
    var stayed = function () { if (!up || mayStay) return false; going = null; say('Loading …'); return true; };
    var go = function () {
      if (stayed()) return Promise.resolve({ ok: true, to: own });
      return (mayStay ? readyAt(own, h, null, real, PROBE_MS) : Promise.resolve(false)).then(function (stays) {
        if (stays) { location.reload(); return { ok: true, to: own }; }
        return Promise.all([nextNode(), silent ? readyAt(own, h, null, real, LOOK_MS) : false]).then(function (x) {
          var url = x[0];
          if (x[1]) { going = null; missed = 0; say('Loading …'); setTimeout(look, LOOK_EVERY_MS); return { ok: true, to: own }; }
          if (stayed()) return { ok: true, to: own };
          if (url) { location.assign(url); return { ok: true, to: url.replace(/#.*/, '') }; }
          if (mono() - t0 >= GIVE_UP_MS) return { ok: false, why: 'no other node of the round answers' };
          return new Promise(function (ok) { setTimeout(ok, AGAIN_MS); }).then(go);
        });
      });
    };
    going = go().then(function (r) { if (!r.ok) { going = null; if (!up) say('Not played: the node that hosts your game went away and ' + r.why + '. Go back to your login page: it asks again.', true); } return r; });
    return going;
  };
  G.up = function () { up = true; };
  G.leaving = function () { return !!going; };
  G.startOver = function (why) { return leave(why, true); };

  W.addEventListener('error', function (ev) { var t = ev && ev.target; if (!up && t && t.tagName === 'SCRIPT') leave('a script did not load', false); }, true);
  var missed = 0, look = function () {
    if (up || going || !h) return;
    readyAt(own, h, null, real, LOOK_MS).then(function (yes) {
      if (up || going) return;
      missed = yes ? 0 : missed + 1;
      if (missed >= 2) leave('no answer', false, true); else setTimeout(look, LOOK_EVERY_MS);
    });
  };
  setTimeout(look, FIRST_LOOK_MS);
})();
