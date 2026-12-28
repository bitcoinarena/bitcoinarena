// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NEXT BLOCK AS A HOSTED CLIENT, ITS SHELL (kanban #3980, #3925 step 6, spec §25B.3, §25B.4, §25B.5, §25B.8).
//
// The page a node serves at GET /play/<round_id> for a Next Block round of protocol 40 or later is one pinned HTML file (client.mjs builds it);
// it loads this script and everything else from /asset/<sha256> of the node that serves it. It runs top-level at that node's origin: the
// browser gives it none of the login page's storage, so no seed, no wallet and no identity key are ever here (§25B.4). What it has is the
// handoff in the address's fragment - round, entry, the entry's session key, the committee - and that is all it plays with.
//
// WHAT IT DOES, IN ORDER:
//   1. reads the handoff and takes it out of the address at once (history.replaceState: the session key leaves the address bar and the
//      tab's history), keeps the session key where Unity's bridge keeps a round's key across a reload (the tab's sessionStorage, this origin);
//   2. asks nobody outside the round (kanban #4009, ruling 12099 (1)): every address that is not this node's or a seat of the committee's is
//      answered in the page - the price from the committee's attested samples, the chain from the seats' headers, the rest as unreachable;
//   3. starts Unity's download, every file by hash: script tags carry integrity (sha256 = the hash the asset is named by), every fetch of a
//      client file is hashed before Unity gets it, a path the client does not pin is refused by name;
//   4. reads the round's game (its developer-signed manifest, held: a 2.0 game's round facts are its own), the round and the chain proof from the round's committee (the page's own joinFromQuery, nodes = the handoff's committee), and the
//      entry the login page made (GET /entry at the seats): its id must be the handoff's entry and its session key the handoff's - else
//      nothing is played;
//   5. hands Unity's bridge (arena.jslib) what the login page used to hand it in-page: ARENA_ROUND, ARENA_ENTRY, ARENA_NODES, ARENA_CHAIN,
//      the round's core as BLWP, and the join's state - "joining" until the round's start, then "joined" - so the build as pinned plays the run.
//      Unity signs every play frame with the session key and sends it to the seats itself (§11): the hoster carries no frame; the round's
//      attested price samples go to the core at their ticks (prices.js, the login page's script as the client's own file);
//   6. at the run's end lets the chain go (no second session on the entry), waits until its transcript is held by as many nodes as settle the
//      round (secureTranscript), and goes back to the login page the handoff named (?returned=<round>), which reads the result from the committee.
//
// MONEY: none. A Next Block entry is made and staked on the login page before the navigation (§25B.4 "Entry happens before the
// navigation"); the lobby's money parts (deposit, withdraw, add-ons) are not in a hosted client.
//
// THE HOSTER GONE (§25B.5): every file Unity asks for after the start is asked of the hoster with the 3 s rule (ARENACLIENT.handoffHosterFetch):
// no answer, and the tab goes from this node's address to the next rank's /play/<round> with the same handoff - never through the frontend.
// A tab that arrives where the run had already begun (that, or a reload) resumes it from the seats' transcript (ARENA_RESUME, as the page did).
// Whether it had begun is what enough of the round's seats say (runBegunOf, kanban #6050); a reload finds its handoff in the tab (keptHandoff).
//
// The pure parts are on window.NB_HOSTED (tests read them in a sandbox, packages/arena-node/test/hosted-nextblock-3980.test.js).
(function () {
  'use strict';
  var W = typeof window !== 'undefined' ? window : globalThis;

  // ------------------------------------------------------------ the pure parts
  var HEX64 = /^[0-9a-f]{64}$/;
  /**
   * The http(s) address of a committee endpoint (ws(s)/http(s) URL), PATH KEPT, or null. (kanban #6074, live and devnet 2026-12-22: a member the handoff names at
   * https://<shared host>/<path> was asked at the bare host for its prices, the entry, the transcript and the marks - 345 sockets in one live run - so that seat
   * was lost for the whole round, and several such members became one dead address.)
   */
  function httpOf(endpoint) {
    var u; try { u = new URL(String(endpoint)); } catch (e) { return null; }
    var way = { 'ws:': 'http:', 'wss:': 'https:', 'http:': 'http:', 'https:': 'https:' }[u.protocol];
    return way ? way + '//' + u.host + u.pathname.replace(/\/+$/, '') : null;
  }
  /**
   * THE CENSUS ENTRIES MADE BOND PROVIDERS (kanban #4708, live 2026-12-12: "bond providers 1 and 2 are the same source, https://seat7.../bond" -
   * the round's census held 2-4 bonds per seat, and every entry was a provider): in the committee's rank order, one per seat (its first bond in
   * the census) and one per address (two seats behind one host are one source), three at most. `keyOf(entry)` the node key its advert names.
   * -> [{ rank, at (the member's http(s) origin), entry }]
   */
  // A CENSUS ENTRY AS THE BOND ANSWER bondProvider reads (kanban #6025): its bond with its merkle branch AND the newest advertisement update
  // the census holds beside it. Without the update the door was the bond's first endpoint, never the one the seat moved to by update (#5538
  // fixed the library; the shell dropped the census's update, devnet 2026-12-21: bonds at ws://, updates at the wss fronts, every session
  // "Failed to fetch" against the play page's CSP). The update is proved against the chain by the library, never taken on a seat's word.
  function bondBodyOf(e) {
    var body = { hex: String(e.transaction), merkle: e.branch, pos: Number(e.position) | 0 };
    var u = e && e.update;
    if (u && u.transaction && Array.isArray(u.branch)) body.update = { hex: String(u.transaction), merkle: u.branch, pos: Number(u.position) | 0 };
    return body;
  }
  // A CLIENT SERVED FROM A LOCAL HOST (kanban #6025): the page passes Client.at `localOk` only when it is itself served from a local host (#3125,
  // directory.js isSocketAddress), and so does this shell now - else a devnet's seats, advertised at wss://127.0.0.1 fronts, were refused
  // "is not a secure socket address" and no hosted round could be proved on a devnet. A client on a public host never is one.
  function servedLocally(hostname) {
    var hn = String(hostname || '').toLowerCase();
    return hn === 'localhost' || hn === '[::1]' || hn === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hn);
  }
  function bondEntriesOf(entries, committee, keyOf, most) {
    var keys = (committee || []).map(function (c) { return String(c && c.node || '').toLowerCase(); });
    var first = {};
    (entries || []).forEach(function (e) {
      var k = null; try { k = keyOf(e); } catch (x) { k = null; }
      k = k ? String(k).toLowerCase() : null;
      if (k && keys.indexOf(k) >= 0 && e && Array.isArray(e.branch) && !Object.prototype.hasOwnProperty.call(first, k)) first[k] = e;
    });
    var out = [], used = [];
    for (var r = 0; r < keys.length && out.length < (most || 3); r++) {
      var e = first[keys[r]]; if (!e) continue;
      var at = httpOf(committee[r].endpoint), host = at && new URL(at).origin; if (!at || used.indexOf(host) >= 0) continue;
      used.push(host); out.push({ rank: r, at: at, entry: e });
    }
    return out;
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
   * Where a client file is fetched from: `url` as Unity asks for it, `play` the document's URL, `files` the pinned paths ({ path: '/asset/<hash>' }).
   * { asset: '/asset/<hash>', hash } for a pinned file (a path under the play page, or an /asset/ URL of this origin), { refused: why } for any
   * other path under the play page or under /asset/, null for anything else - a seat's door (the hoster is a seat of the round too, at the same
   * origin), which is no client file.
   */
  function routeOf(url, play, files) {
    var u, p; try { u = new URL(String(url), play); p = new URL(String(play)); } catch (e) { return { refused: 'that is not an address' }; }
    if (u.origin !== p.origin) return null;
    var m = /^\/asset\/([0-9a-f]{64})$/.exec(u.pathname);
    if (m) return { asset: u.pathname, hash: m[1] };
    if (u.pathname.indexOf('/asset/') === 0) return { refused: u.pathname + ' names no asset by its hash' };
    var dir = p.pathname.replace(/[^/]*$/, '');
    if (u.pathname.indexOf(dir) !== 0) return null;
    var rel = decodeURIComponent(u.pathname.slice(dir.length));
    var a = Object.prototype.hasOwnProperty.call(files, rel) ? files[rel] : null;
    var h = a && /^\/asset\/([0-9a-f]{64})$/.exec(a);
    if (h) return { asset: a, hash: h[1] };
    return { refused: rel + ' is not a file of the pinned client' };
  }
  /** A hex hash as a subresource-integrity value (sha256-<base64>). */
  function integrityOf(hex) {
    var s = ''; for (var i = 0; i < 64; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
    return 'sha256-' + btoa(s);
  }
  /** Whether the entry the seats hold is the handoff's: its id, its round and its session key. null, or the reason it is not. */
  function entryRefusal(entry, h, sessionPubHex, C) {
    if (!entry) return 'no seat of the round holds the entry the login page made';
    if (C.toHex(C.entryId(entry)) !== h.entry) return 'the entry the seats hold is not the handoff\'s';
    if (C.toHex(entry.roundId) !== h.round) return 'that entry is for another round';
    if (C.toHex(entry.sessionPubkey) !== sessionPubHex) return 'that entry names another session key than the one handed over';
    return null;
  }
  /** The join's state as the bridge and the lobby read it: "joining" (held) until the round's start, then "joined". */
  function joinAt(nowMs, round, stakeMsat) {
    var start = Number(round && round.startTimeMs);
    var on = !isFinite(start) || nowMs >= start;
    var sats = Math.ceil(Number(stakeMsat || 0) / 1000);
    return { state: on ? 'joined' : 'joining', held: !on, round: '', why: '', stage: on ? 'playing' : 'round starts in ' + clock(start - nowMs),
      kindKnown: true, free: sats === 0, stakeSats: sats, next: true, cancelled: false };
  }
  /**
   * kanban #6029: THE SEAT THE LOBBY FETCHED THIS GAME'S FILES FROM, so the first load asks that one URL (a cache hit: the lobby and every
   * hoster's play page are one site) before the hoster. Framed in the lobby tab: the frame's parent (ancestorOrigins); opened as its own page:
   * the referrer's origin. Only another https origin than this one; null for anything else (then the hoster, as before). Pure.
   */
  function lobbyOriginOf(o) {
    var here = String((o && o.here) || '');
    var cands = [];
    // the lobby's own word first (?files=<origin>): a seat of this round, the only ones this page's policy lets it ask
    try { var f = new URL(here).searchParams.get('files'); if (f) cands.push(f); } catch (e) { /* the page's address says none */ }
    var anc = o && o.ancestors; if (anc && anc.length) cands.push(String(anc[0]));
    if (o && o.referrer) cands.push(String(o.referrer));
    for (var i = 0; i < cands.length; i++) {
      var u; try { u = new URL(cands[i]); } catch (e) { continue; }
      if (u.protocol !== 'https:' || u.username || u.password) continue;
      var origin = u.origin; var h; try { h = new URL(here).origin; } catch (e) { h = ''; }
      if (origin && origin !== 'null' && origin !== h) return origin;
    }
    return null;
  }
  /**
   * kanban #6029: ONE START FILE FROM THE LOBBY'S SEAT, if it holds the pinned bytes: { b, type } or null (no lobby, a miss, a refusal, a
   * network failure, or bytes that hash to something else - the caller then asks the hoster). `fetcher` is fetch, `sha256hex(b)` a
   * promise of the bytes' hex digest.
   */
  function lobbyFirst(lobby, path, hash, fetcher, sha256hex) {
    if (!lobby) return Promise.resolve(null);
    return Promise.resolve().then(function () { return fetcher(lobby + path, { mode: 'cors', cache: 'force-cache', credentials: 'omit' }); })
      .then(function (r) {
        if (!r || !r.ok) return null;
        return r.arrayBuffer().then(function (b) { return sha256hex(b).then(function (h) { return h === hash ? { b: b, type: r.headers.get('content-type') } : null; }); });
      }).then(null, function () { return null; });
  }
  /**
   * ONE PINNED FILE FROM ANY SEAT OF THE ROUND, FOR A GAME THAT IS UP: { b, type, at } or null. `origins` in order. What counts is whether bytes still
   * come, not how long the file takes: the next seat is asked when nothing at all came for `quietMs` (or one failed, or one file takes over `longMs`:
   * a seat that only dribbles), so a big file on a slow link stays one download. The first right bytes win and the others are ended. null when every
   * seat was asked and nothing came for `giveUpMs`. The hash says what is right, so it does not matter who sends it.
   * Live 2026-12-21 22:32Z: one file the hoster did not answer within 3 s moved a running tab to the next seat; everything loaded again and the stake
   * was forfeit (round 654b2b30). A slow seat is no reason to leave a running game, and a slow link is no reason to load seven times (kanban #6055).
   * `stopped()`, looked at all the time: once it is true every download is ended, and the answer is null.
   */
  // what came from each origin, all files together: seven files at once on a slow line are one healthy seat, not seven slow ones
  var CAME = {};
  function anySeatFile(origins, path, hash, fetcher, sha256hex, quietMs, giveUpMs, longMs, slowMs, slowBps, stopped) {
    slowMs = slowMs || 10000; slowBps = slowBps || 100000;
    return new Promise(function (done) {
      var at = 0, open = [], over = false, moved = Date.now(), asked = 0;
      var end = function (x) { if (over) return; over = true; clearInterval(tick); open.forEach(function (o) { if (o.at !== (x && x.at)) o.stop(); }); done(x); };
      var came = function () { moved = Date.now(); };
      var ask = function () {
        if (over || at >= origins.length) return;
        var o = origins[at++], ac = typeof AbortController === 'function' ? new AbortController() : null, me = { at: o, stop: function () { if (ac) ac.abort(); } };
        asked = moved = Date.now(); open.push(me); me.from = asked; me.had = CAME[o] || 0;
        Promise.resolve().then(function () {
          var init = { mode: 'cors', cache: 'force-cache', credentials: 'omit' }; if (ac) init.signal = ac.signal;
          return fetcher(o + path, init);
        }).then(function (r) {
          if (!r || !r.ok) return null;
          came();
          var type = r.headers.get('content-type'), rd = r.body && r.body.getReader ? r.body.getReader() : null;
          if (!rd) return r.arrayBuffer().then(function (b) { return { b: b, type: type }; });
          var parts = [], n = 0;
          var next = function () { return rd.read().then(function (x) {
            if (x.done) { var all = new Uint8Array(n), k = 0; parts.forEach(function (q) { all.set(q, k); k += q.length; }); return { b: all.buffer, type: type }; }
            came(); parts.push(x.value); n += x.value.length; CAME[o] = (CAME[o] || 0) + x.value.length; return next(); }); };
          return next();
        }).then(function (got) { return got && sha256hex(got.b).then(function (h) { return h === hash ? got : null; }); })
          .then(null, function () { return null; })
          .then(function (got) {
            if (over) return;
            open = open.filter(function (x) { return x !== me; });
            if (got) { end({ b: got.b, type: got.type, at: o }); return; }
            if (at < origins.length) { if (!open.length) ask(); } else if (!open.length) end(null);
          });
      };
      var tick = setInterval(function () {
        if (stopped && stopped()) { end(null); return; }
        var now = Date.now(), quiet = now - moved;
        // A SEAT THAT TRICKLES (kanban #6126): its bytes held off the 3 s, and the hoster beside it was not asked for up to 60 s a file. Under 100 KB/s over 10 s one more is asked, and no third for
        // that reason: then it may be the player's own line
        var last = open.length === 1 ? open[0] : null, slow = false;
        if (last && now - last.from >= slowMs) { slow = ((CAME[last.at] || 0) - last.had) * 1000 / (now - last.from) < slowBps; last.from = now; last.had = CAME[last.at] || 0; }
        if (at < origins.length) { if (quiet >= quietMs || slow || now - asked >= longMs) ask(); } else if (quiet >= giveUpMs) end(null);
      }, Math.max(5, Math.min(250, quietMs / 4)));
      ask();
    });
  }
  /**
   * THE BIG FILES OUT OF THEIR PARTS (kanban #7566, measured 2026-12-24: WebKit keeps no file over about 8 MB, so a tablet loaded code and data, 22 MB, anew for every round). `wholes`:
   * [{ hash, bytes, from: [[part, start, end], ...] }], a whole the parts' bytes one behind the other. One part after the other is read, each once, also when two files have bytes in it;
   * `read(part)` -> its bytes, already held to its hash. A part's bytes are put in their place and let go, so beside the files themselves there is one part at a time; the whole is hashed again.
   * -> { <hash>: Promise of its bytes }; a part nobody gives, or a whole that is not the pinned file, refuses every file it was needed for.
   */
  function gather(wholes, read, sha256hex) {
    var out = {}, order = [], jobs = wholes.map(function (w) {
      var j = { w: w, buf: null, left: w.from.length }, at = 0;
      j.pieces = w.from.map(function (f) { if (order.indexOf(f[0]) < 0) order.push(f[0]); var x = { part: f[0], start: f[1], end: f[2], to: at }; at += f[2] - f[1]; return x; });
      out[w.hash] = new Promise(function (ok, no) { j.ok = ok; j.no = no; }); out[w.hash].catch(function () { /* said where it is used */ });
      return j;
    });
    var of = function (part) { return jobs.filter(function (j) { return j.pieces.some(function (x) { return x.part === part; }); }); };
    var next = function () {
      if (!order.length) return undefined;
      var part = order.shift(); if (!of(part).length) return next();
      return Promise.resolve().then(function () { return read(part); }).then(function (b) {
        return Promise.all(of(part).map(function (j) {
          if (!j.buf) j.buf = new Uint8Array(j.w.bytes);
          j.pieces.forEach(function (x) { if (x.part === part) { j.buf.set(new Uint8Array(b, x.start, x.end - x.start), x.to); j.left--; } });
          if (j.left) return undefined;
          jobs.splice(jobs.indexOf(j), 1); var buf = j.buf; j.buf = null;
          return sha256hex(buf).then(function (h) { if (h === j.w.hash) j.ok(buf); else j.no(new Error('its parts do not make the pinned file')); }).catch(j.no);
        }));
      }).catch(function (e) { of(part).forEach(function (j) { jobs.splice(jobs.indexOf(j), 1); j.buf = null; j.no(e); }); }).then(next);
    };
    next(); return out;
  }
  /** Bytes as an answer that is read piece by piece and then let go: Unity's loader makes its own copy, and with the length said it makes one, not two. */
  function pouredOut(buf, type) {
    var n = buf.byteLength, at = 0;
    return new Response(new ReadableStream({ pull: function (c) {
      if (at >= n) { buf = null; c.close(); return; }
      var to = Math.min(n, at + 1048576); c.enqueue(buf.subarray(at, to)); at = to;
    } }), { status: 200, headers: { 'content-type': type, 'content-length': String(n) } });
  }
  /**
   * ONE FILE OF KNOWN SIZE AND HASH AT THE LOAD, FROM THE SEATS IN TURN (kanban #7566, #7561). `o.from()` the addresses, best first; one is read at a time. A seat is left for the next when it says no,
   * sends other bytes, breaks off, sends nothing for `o.quietMs` though another one answers (`o.others(at)`, null: any), or trickles: under `o.slowBps` over `o.slowMs`, if `o.mayLeave()` lets it, which
   * it does once, for then it may be the player's own line; or crawls: under `o.crawlBps` over `o.crawlMs`, one byte every ten seconds too, while another seat answers. `o.left(at, why)` is told, so the next file does not begin with it. NO SEAT ANSWERS: it is the line. Then nobody is left, the open answer is
   * waited for `o.lineMs`, and asked for anew until somebody answers. What has come is kept: the next ask names the byte it goes on from (Range); a seat that sends the whole file all the same, as
   * ours do today, begins at its start again. The hash of the whole decides, whoever sent which bytes. `o.came(n)`: so many bytes are here. -> Promise of the bytes; refused when every seat
   * was asked and none gave them, while one of them answers
   */
  function seatFile(o) {
    var buf = new Uint8Array(o.size), n = 0, tried = [], noRange = {}, slow = false, cut = false;   // `cut`: at the last look nobody answered
    var read = function (at) {
      return new Promise(function (done) {
        var ac = new AbortController(), moved = o.now(), over = false, asking = false, from = o.now(), had = 0, since = from, all = 0, part = n > 0 && !noRange[at], answered = false, timer;
        var end = function (x) { if (over) return; over = true; o.clear(timer); done(x); ac.abort(); };
        timer = o.every(function () {
          var now = o.now(), quiet = now - moved;
          if (quiet >= 5000) { from = now; had = 0; }   // it stands still: that is the other rule's, and no slowness afterwards
          else if (now - from >= o.slowMs && quiet < 2000) { if (answered && had * 1000 / (now - from) < o.slowBps && o.mayLeave(at, 'slow')) { slow = true; end('left'); return; } from = now; had = 0; }
          if (now - since >= o.crawlMs && !asking) {
            var crawls = all * 1000 / (now - since) < o.crawlBps; since = now; all = 0;
            if (crawls && o.mayLeave(at, 'crawl')) { asking = true; o.others(at).then(function (yes) { asking = false; if (yes) { slow = true; end('left'); } else cut = true; }); return; }
          }
          if (quiet >= o.lineMs) { end('line'); return; }
          if (quiet < o.quietMs || asking) return;
          asking = true; var was = moved; o.others(at).then(function (yes) {
            asking = false; if (!yes) { cut = true; return; }
            if (moved !== was) return;
            if (cut) { cut = false; moved = o.now() - o.quietMs + 3000; } else end('left');   // the line has just come back: this answer may go on too, 3 s for it
          });
        }, 250);
        var init = { mode: 'cors', cache: 'force-cache', credentials: 'omit', signal: ac.signal }; if (part) init.headers = { range: 'bytes=' + n + '-' };
        Promise.resolve().then(function () { return o.fetcher(at + o.path, init); }).then(function (r) {
          if (over) return undefined;
          answered = true; moved = o.now();
          if (part && r.status === 416) { noRange[at] = true; end('again'); return undefined; }
          if (!r.ok) { end('left'); return undefined; }
          if (r.status !== 206) { n = 0; o.came(0); }
          var rd = r.body && r.body.getReader ? r.body.getReader() : null, take = function (v) {
            if (n + v.length > o.size) { n = 0; end('left'); return false; }
            buf.set(v, n); n += v.length; had += v.length; all += v.length; moved = o.now(); o.came(n); return true;
          };
          var next = function () { return rd.read().then(function (x) { if (over) return undefined; if (x.done) { end(n === o.size ? 'whole' : 'left'); return undefined; } return take(x.value) ? next() : undefined; }); };
          return rd ? next() : r.arrayBuffer().then(function (b) { if (!over && take(new Uint8Array(b))) end(n === o.size ? 'whole' : 'left'); });
        }).catch(function () {
          if (over) return;
          o.others(at).then(function (yes) {
            var back = yes && cut; cut = !yes;
            if (!yes || back) { end('line'); return; }
            if (part && !answered) { noRange[at] = true; end('again'); return; }   // an ask that names a byte may be refused before it leaves the browser
            end('left');
          });
        });
      });
    };
    var pause = function () { return new Promise(function (ok) { o.later(ok, 1000); }).then(go); };
    var leave = function (at) { tried.push(at); o.left(at, slow ? 'slow' : 'none'); slow = false; return go(); };
    var go = function () {
      var at = o.from().filter(function (x) { return tried.indexOf(x) < 0; })[0];
      if (!at) return o.others(null).then(function (yes) { if (yes) throw new Error('no seat of the round gives a part of it'); tried = []; return pause(); });
      return read(at).then(function (x) {
        if (x === 'line') return pause();
        if (x === 'again') return go();
        if (x === 'left') return leave(at);
        return o.sha256hex(buf).then(function (h) { if (h === o.hash) return buf.buffer; n = 0; o.came(0); return leave(at); });
      });
    };
    return go();
  }
  /**
   * IS THE LINE FREE FOR SOMETHING BESIDE THE RUN (kanban #7561)? By the quorum, as the run counts: one or two silent seats are ordinary, and the client waits for them on purpose (3 s for a mark's inputs, 5 s
   * for an answer), so how long a batch or a mark is out says nothing. `o.lag()` -> how many ticks of the run fewer than five seats have confirmed (quorumLag), 60 a second; `o.head()` the newest mark five seats
   * have receipted. `look()` every quarter second. `free()`: five seats are within a second of the player, and a mark was carried in the last ten; after `ended()` only once that has been so for 5 s.
   * `stuck()`: they are two seconds behind, or no mark was carried for ten.
   */
  function runLine(o) {
    var head, seen = false, at = null, good = null, rest = 0, stuck = false;
    return {
      look: function () {
        var now = o.now(), h = o.head(), lag = o.lag();
        if (!seen) { seen = true; head = h; } else if (h !== head) { head = h; at = now; }
        var old = at !== null && now - at >= 10000; stuck = lag >= 120 || old;
        if (lag > 60 || at === null || old) good = null; else if (good === null) good = now;
      },
      free: function () { return good !== null && o.now() - good >= rest; }, stuck: function () { return stuck; }, ended: function () { rest = 5000; good = null; },
    };
  }
  /** The ticks of the run the fifth-best seat has not confirmed yet (all of them in a round of fewer): its own seat by what it took, the others by their feeds. */
  function quorumLag(client) {
    if (!client || typeof client.peerFeed !== 'function' || !client.peers) return Infinity;
    var has = [client.nextTick].concat(client.peers.map(function (b) { return client.peerFeed(b).ticks; })).map(function (t) { return Number(t) || 0; }).sort(function (x, y) { return y - x; });
    return (Number(client.offered) || 0) - has[Math.min(5, has.length) - 1];
  }
  /**
   * The line's speed in bytes a second: whole seconds within one download, `busy()` while one is under way, `total()` all bytes so far. The better of the last two seconds in which anything came, so one that a
   * standstill cut short says nothing; null until there were two. `look()` every quarter second.
   */
  function speedOf(total, busy) {
    var last = total(), n = 0, sum = 0, two = [];
    return { look: function () {
      var d = Math.max(0, total() - last); last = total();
      if (!busy()) { n = 0; sum = 0; return; }
      sum += d; if (!sum) return;
      if (++n === 4) { two = two.concat(sum).slice(-2); n = 0; sum = 0; }
    }, speed: function () { return two.length < 2 ? null : Math.max(two[0], two[1]); } };
  }
  function clock(ms) { var s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  // THE SEATS' DOOR (server.js door sweep): a staked entry without a first mark is signed as given up 15 s (START_DEADLINE_TICKS, or the round's own) after its place in the round, and 5 s of grace.
  // A run that has begun is taken until it is 1,500 ticks (MARK_LAG_TICKS and that deadline) behind the round's clock
  var DOOR_GRACE_MS = 5000, LAG_TICKS = 600;
  var ticksMs = function (n) { return n * 1000 * 1092 / 65536; };
  /** Until when, on the seats' clock, a run can still begin (`ticks` null) or be taken back with so many ticks held. */
  function startDoorOf(round, joinTick, ticks) {
    var start = Number(round.startTimeMs), late = Number.isInteger(round.startDeadlineTicks) ? round.startDeadlineTicks : 900;
    return ticks === null ? start + ticksMs((joinTick || 0) + late) + DOOR_GRACE_MS : start + ticksMs((joinTick || 0) + ticks + LAG_TICKS + late);
  }
  /**
   * NEVER IN SILENCE (kanban #7581: a player's truck stood on the ramp for a whole round, his stake was lost, and no word was said). `tick()` is called every `o.everyMs`; everything it goes by is
   * asked anew each time. Once the hand-over is done:
   *   - the game's files or program did not come, or it is up and has no core or no session after GUARD_MS: loaded again (`o.again()`), twice at most (`o.tries()`), and only while a
   *     load still ends before the door (GUARD_LOAD_MS); after that what is true: how long the player can still try, and what becomes of the stake
   *   - it is up and there, but the run does not begin after the start; the start is past the door; the run stands still: said
   *   - in the run (live round d3922547: four seats of seven were silent, the player read DELIVERED and was signed FAILED): `o.carried()`, the newest mark five seats have signed for, has not
   *     changed for FEW_TICKS of the run, ten marks: said, until one is carried again. Words only: what is signed and sent stays as it is
   *   - in the run (kanban #7611, live round 0d4e8102): so many seats have refused the run's first mark for good that it is not carried now
   *     (`o.firstLate()`: 'firstLate', or 'voided'). A warning, no verdict (kanban #7645): a seat's refusal at its door is not what the seats sign after the round. It goes once a mark is carried
   * Only time in which the page draws counts (`o.frames()`): the game stands in a hidden tab and that is no fault. What was said goes when the game goes on after all.
   */
  var GUARD_MS = 6000, GUARD_LOAD_MS = 8000, FEW_TICKS = 600;
  function startGuard(o) {
    var dead = 0, still = 0, seen = -1, frame = -1, asked = false, wasBegun = false, late = false, state = '', mark = null, markAt = 0;
    var be = function (s, x) { if (state === s && s !== 'open') return; state = s; o.say(s, x); };
    return function () {
      if (asked || o.over() || !o.handed()) return;
      var f = o.frames(), alive = f !== frame, left = o.door() - o.now(); frame = f;
      if (o.begun()) {
        if (!wasBegun) { wasBegun = true; o.began(); o.up(); late = !o.resume() && left < 0; be(late ? 'late' : 'runs'); if (state === 'runs') o.forget(); }
        var n = o.seen(), m = o.carried(); if (n !== seen) { if (seen < 0) markAt = n; seen = n; still = 0; } else if (alive) still += o.everyMs;
        if (m !== mark) { mark = m; markAt = n; }
        be(still >= GUARD_MS ? 'still' : (o.firstLate && o.firstLate()) || (late && !(m && /[^0]/.test(m)) ? 'late' : n - markAt >= FEW_TICKS ? 'few' : 'runs'));   // begun past the door: said until a mark is carried (kanban #7645, a critic)
        return;
      }
      var why = o.failed() || (!o.isUp() ? '' : !o.core() ? 'the game has no core' : !o.session() ? 'the game opened no session' : null);
      if (why === null) { dead = 0; o.up(); if (o.resume()) be('runs'); else if (left < 0) be('lost'); else be(o.now() > o.start() + 4000 ? 'waits' : 'runs'); return; }
      if (why === '') { if (left < 0 && !o.resume()) { o.stopped(); be('lost'); } return; }
      if (alive) dead += o.everyMs;
      if (!o.failed() && dead < GUARD_MS) return;
      if (o.tries() < 2 && left > GUARD_LOAD_MS) { asked = true; be('again', why); o.again(why, function () { asked = false; dead = 0; }); return; }
      if (o.failed() && left > 0) o.broken(); else o.stopped(); if (left > 0) be('open', left); else be('lost');
    };
  }
  /**
   * WHAT STANDS OVER THE GAME (kanban #7561, the owner 2026-12-24: he had joined and paid, and the game's own start panel said "No round is open for entry right now"). From the first moment:
   * loading; then that he is in and when his round starts, on the seats' clock; gone at the start, or with the run's first tick when the start is past or not known. Never over a running truck.
   * `o`: { word: { title, text } a thing that has to be said, over, begun, up, handed, resume, startMs, now, counted: this screen has counted down to the start with the game loaded }
   * -> { title, text, bar } or null: the game is seen
   */
  function waitView(o) {
    var left = o.startMs - o.now, known = isFinite(o.startMs);
    if (o.begun || o.over) return null;
    if (o.word) return { title: o.word.title, text: o.word.text, bar: false, bad: !o.word.calm, back: !!o.word.back };
    var soon = known && left > 0 ? 'You are in. Your round starts in ' + clock(left) + '.' : '';
    if (!o.up || !o.handed) return { title: 'Loading Next Block …', text: !o.handed ? '' : soon || (o.resume ? 'Your run goes on as soon as the game is loaded.' : 'Your round has started. Your run begins as soon as the game is loaded.'), bar: true };
    if (soon) return { title: soon, text: '', bar: false, alone: true };
    if (o.counted) return null;
    return { title: o.resume ? 'Your run goes on in a moment …' : 'Your run begins …', text: '', bar: false };
  }
  /** The page that frames this one (the lobby), or null; and the one origin it is spoken to at: the hand-over's way back. Null when that is no web address. */
  function framedBy(win) { try { return win && win.parent && win.parent !== win ? win.parent : null; } catch (e) { return null; } }
  function backOriginOf(back) { try { var u = new URL(String(back)); return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null; } catch (e) { return null; } }
  /** The lobby Unity draws while the run is held (DailyLobby.LobbyState): no rows - the lobby is the login page's - only this join. */
  function lobbyOf(join, h, seats) {
    return { mode: 'lobby', from: '', you: { name: (h && h.name) || 'player', custom: !!(h && h.name), generated: '', fingerprint: '' },
      rows: [], refused: [], nodes: seats.length, join: join, withdraw: { available: false, msat: '', elsewhere: false },
      unanswered: [], answerS: 10, asked: seats.length, failed: 0, continuing: false, exited: false, nextBoxTop: 0, collect: [] };
  }
  // ------------------------------------------------------------ the outside world, from the round's seats (kanban #4009, ruling 12099 (1))
  // A HOSTED CLIENT TALKS TO THE NODE THAT SERVES IT AND TO THE ROUND'S COMMITTEE, AND TO NOBODY ELSE (§25B.3). The pinned build was made for the
  // login page and asks the world for what it shows: Binance's and two other venues' sockets, Binance's klines, three Esplora explorers and
  // Unity's own analytics - each a third party every player's browser would call with a session key in memory. Here none of them is asked:
  // what the game SHOWS of the outside world is answered from the round's own seats - the price from the committee's attested samples (the
  // prices the run is decided by, prices.js), the chain from the seats' headers - and what no seat holds (the mempool, fees, hashrate,
  // liquidations, the engine maker's analytics) is answered as an address that cannot be reached, the case the game already plays without.
  var EXPLORERS = ['mempool.space', 'mempool.emzy.de', 'blockstream.info'];
  /**
   * What the client answers for `url` (as the game asks for it, against `base`): null for an address inside - this node's origin or a seat's
   * (`inside`: http(s) origins; a ws(s) address counts as its http(s) origin), a data: or blob: address - else { kind, host } with kind
   * 'tip' (an explorer's tip height), 'blocks' (its newest blocks), 'klines' (Binance's 1 s klines), 'spot' (Binance's spot stream) or 'none'.
   */
  function outsideOf(url, base, inside) {
    var u; try { u = new URL(String(url), base); } catch (e) { return { kind: 'none', host: String(url).slice(0, 80) }; }
    if (u.protocol === 'data:' || u.protocol === 'blob:') return null;
    var o = u.protocol === 'ws:' ? 'http://' + u.host : u.protocol === 'wss:' ? 'https://' + u.host : u.origin;
    if ((inside || []).indexOf(o) >= 0) return null;
    // A BASE WITH A PATH (kanban #4902: a committee member's proven door, https://host/guardian-5) is inside for its own path only: the other
    // nodes behind the same host (one tailnet Funnel serves many) stay outside
    var at = o + u.pathname;
    if ((inside || []).some(function (b) { return /^https?:\/\/[^/]+\/./.test(b) && (at === b || at.indexOf(b + '/') === 0); })) return null;
    var host = u.host, p = u.pathname;
    if (EXPLORERS.indexOf(u.hostname) >= 0) {
      if (/\/api\/blocks\/tip\/height$/.test(p)) return { kind: 'tip', host: host };
      if (/\/api\/v1\/blocks$/.test(p)) return { kind: 'blocks', host: host };
      return { kind: 'none', host: host };
    }
    if (u.hostname === 'api.binance.com' && p === '/api/v3/klines') return { kind: 'klines', host: host };
    if (u.hostname === 'stream.binance.com' && /^wss?:$/.test(u.protocol)) return { kind: 'spot', host: host };
    return { kind: 'none', host: host };
  }
  var usd = function (cents) { return (Number(cents) / 100).toFixed(2); };
  /** Binance's klines answer (the shape LiveTape.FromKlines reads) of 5 s prices in cents, oldest first, the newest opening at `nowMs`. */
  function klinesOf(cents, nowMs) {
    var end = Math.floor(Number(nowMs) / 1000) * 1000, n = cents.length;
    return '[' + cents.map(function (c, i) {
      var at = end - (n - 1 - i) * 5000, p = JSON.stringify(usd(c));
      return '[' + at + ',' + p + ',' + p + ',' + p + ',' + p + ',"0",' + (at + 999) + ',"0",0,"0","0","0"]';
    }).join(',') + ']';
  }
  /** One message of Binance's combined spot stream carrying the committee's price (MarketFeed.HandleSpot reads "e" and "c"). */
  function tickerOf(cents) { return JSON.stringify({ stream: 'btcusdt@ticker', data: { e: '24hrTicker', s: 'BTCUSDT', c: usd(cents) } }); }
  /** The fields of an 80-byte block header (its hash is the caller's: sha256d, display order). */
  function headerOf(h) {
    var dv = new DataView(h.buffer, h.byteOffset, 80);
    var rev = function (a, b) { var s = ''; for (var i = b - 1; i >= a; i--) s += ('0' + h[i].toString(16)).slice(-2); return s; };
    return { version: dv.getInt32(0, true), previousblockhash: rev(4, 36), merkle_root: rev(36, 68), timestamp: dv.getUint32(68, true),
      bits: dv.getUint32(72, true), nonce: dv.getUint32(76, true) };
  }
  // the chain's anchors in display order and their heights: mainnet's genesis, regtest's genesis, testnet4's compiled-in block (arena-protocol chain.js)
  var ANCHORS = { '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f': 0, '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206': 0,
    '000000000071bdcfebf7356cac050858e1044bbbbeb10705bba51052da193495': 154000 };
  /** The height of each header of an agreed chain from its hashes (display order): the first anchor it holds sets them; null if it holds none. */
  function heightsOf(hashes) {
    for (var i = 0; i < hashes.length; i++) if (Object.prototype.hasOwnProperty.call(ANCHORS, hashes[i])) return ANCHORS[hashes[i]] - i;
    return null;
  }
  /** How far below its newest header a kept chain is read again, and how seldom the whole of it. */
  var CHAIN_BACK = 12, CHAIN_WHOLE_MS = 600000;
  /**
   * THE CHAIN THE GAME IS SHOWN, KEPT (kanban #7581, live 2026-12-24: 199 MB of headers in one round, the whole chain from four seats once a minute). What is there stays; once a minute
   * the headers from CHAIN_BACK below its newest on are asked for (`o.tail(from, anchor)`, the anchor the hash both must hold). A tail that does not agree with it (the chain went another
   * way further down) has the whole read again, every ten minutes at most; meanwhile, and while no seat answers, what is there is shown. The first one is the chain the session's own library
   * agreed for the same page (`o.kept()`, asked for up to a minute: beside that read there is never a second one), else a whole read (`o.whole()`). `o.hash(headers)` -> their hashes, display order. -> () => Promise of { headers, hashes, first }
   */
  function chainKeeper(o) {
    var have = null, at = 0, going = null, wholeAt = null;
    var whole = function () {
      wholeAt = o.now();
      return o.whole().then(function (r) { if (!r.ok) throw new Error(r.why); return taken(r.headers); });
    };
    var taken = function (headers) {
      return o.hash(headers).then(function (hashes) { var first = heightsOf(hashes); if (first === null) throw new Error('the agreed chain holds no anchor'); return { headers: headers, hashes: hashes, first: first }; });
    };
    var first = function (left) {
      var kept = o.kept(); if (kept && kept.length) return taken(kept);
      return left > 0 ? new Promise(function (ok) { o.later(ok, 500); }).then(function () { return first(left - 1); }) : whole();
    };
    var more = function () {
      var was = have, from = Math.max(1, was.headers.length - CHAIN_BACK);
      return Promise.resolve().then(function () { return o.tail(from, was.hashes[from]); }).then(function (r) {
        if (!r.ok) throw new Error(r.why);
        return o.hash(r.headers).then(function (hashes) { return { headers: was.headers.slice(0, from).concat(r.headers), hashes: was.hashes.slice(0, from).concat(hashes), first: was.first }; });
      }).catch(function (e) { if (wholeAt !== null && o.now() - wholeAt < CHAIN_WHOLE_MS) throw e; return whole(); });
    };
    return function () {
      if (going) return going;
      if (have && o.now() - at < 60000) return Promise.resolve(have);
      var mine = have ? more() : first(120);
      going = mine.then(function (v) { have = v; at = o.now(); going = null; return v; }, function (e) { going = null; if (!have) throw e; at = o.now(); return have; });
      return going;
    };
  }

  /**
   * THE DOOR THE SESSION PROVED IS INSIDE THE ROUND (kanban #4902, live 2026-12-14 Next Block v12: "the seats refused the session: a hosted client
   * asks nobody outside the round (seat-host.tail0000aa.ts.net)"): Client.at reaches a committee member at the endpoint its bond's advertisement
   * names - proven into the agreed chain, signed by the node key, that key one of the round contract's committee (the contract bound to the round
   * id) - and a seat's advert may name another address than the one the handoff lists for it (seat5 is reached at seat5.testnet.bitcoinarena.io and
   * advertises a tailnet Funnel path). That endpoint is a seat of the committee, as the play policy already lets the page reach it (#4888,
   * playPeersOf): it joins `inside` as its http(s) base, path kept - nothing else does. Answers the base admitted, or null.
   */
  /**
   * A SEAT'S OWN DOOR, PATH KEPT (kanban #6074, measured on the live round 312adc5a 2026-12-22: 14 of 14 seats advertise https://<host>/<path>, several behind one host;
   * the host alone answers 404 without the CORS header, so a page that asks there takes every living seat for dead). Null when it is no http(s) or ws(s) address.
   */
  function doorOf(base) {
    var u; try { u = new URL(String(base).replace(/^ws(s?):/, 'http$1:')); } catch (e) { return null; }
    return u.protocol === 'http:' || u.protocol === 'https:' ? (u.origin + u.pathname).replace(/\/+$/, '') : null;
  }
  /** Where a running game asks for a file, in turn: its own seat, the lobby's, then the round's others at their own doors (kanban #6074: at the bare host none of them has it). */
  function filesFrom(own, lobby, seats) {
    return [own].concat(lobby || [], (seats || []).map(doorOf)).filter(function (o, i, all) { return o && all.indexOf(o) === i; });
  }
  function admitProven(inside, base) {
    var u; try { u = new URL(String(base).replace(/^ws(s?):/, 'http$1:')); } catch (e) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    var b = doorOf(base);
    if (inside.indexOf(u.origin) >= 0 || inside.indexOf(b) >= 0) return null;
    inside.push(b);
    return b;
  }

  /**
   * HOW MANY TICKS OF THE RUN THE SEATS MUST HOLD (kanban #6013, live 2026-12-20 v12, round 35fb6bd6: joined at tick 1061, ended at 4920, all seven
   * seats held its 3859 ticks, and the shell said "0 of 5 nodes hold all of it" for its 40 tries): a seat's GET /transcript counts the ticks it
   * holds (x-ticks, from the entry's join tick), the bridge's client counts the round's ticks (nextTick). The run's length is the one less the
   * other. `client` the bridge's arena client; null when the run sent no tick.
   */
  function runTicksOf(client) {
    if (!client || !Number.isInteger(client.nextTick)) return null;
    var join = client.joinedEntry && Number.isInteger(client.joinedEntry.joinTick) ? client.joinedEntry.joinTick : 0;
    // EVERY TICK THE PLAYER DROVE, SENT OR NOT (kanban #6074): the ticks still held when the core ends the run go out after it - counted by nextTick alone the shell said
    // "your run is safe" over the part that had left, and went away before the rest did
    var n = Math.max(client.nextTick, Number.isInteger(client.offered) ? client.offered : 0) - join;
    return n > 0 ? n : null;
  }

  /**
   * WHETHER THIS ENTRY'S RUN HAS BEGUN, FROM WHAT EVERY SEAT OF THE ROUND SAYS (kanban #6050, TLC trace C2 of spec/tla/nextblock-round): the shell
   * asked one seat, the first of the list - with the hoster of rank 1 gone that was the seat that was gone, its silence was read as "no run yet",
   * and the next rank began the run again on the same entry: two marks at one tick, signed FORFEIT. `answers`: [{ node, at, first, ticks }], `ticks`
   * a whole number or null (no answer), `first` the node's own address (a second door of a node only adds what it holds). A mark is stored only once
   * `receipts` seats hold its inputs, so with `need` nodes heard no mark can sit at the silent ones alone; short of that nothing is decided.
   * THE FURTHEST RUN ANY SEAT HOLDS IS THE RUN: going back to a shorter one held by more seats would sign its ticks a second time. The library takes
   * a chain only batch by batch under the entry's session key, so a seat's unsigned count decides the order of asking and nothing else.
   * -> { need, heard, known, begun, ticks, order: [node], at: [address] } - order and at: those that answered first, the furthest first.
   */
  function runBegunOf(answers, receipts) {
    var nodes = [], heard = {}, most = {}, ticks = 0;
    (answers || []).forEach(function (a) {
      if (nodes.indexOf(a.node) < 0) { nodes.push(a.node); most[a.node] = -1; }
      if (!Number.isInteger(a.ticks) || a.ticks < 0) return;
      if (a.first) heard[a.node] = true;
      most[a.node] = Math.max(most[a.node], a.ticks); ticks = Math.max(ticks, a.ticks);
    });
    var r = Math.max(1, Math.min(Number(receipts) || 1, nodes.length)), need = Math.max(r, nodes.length - r + 1), n = Object.keys(heard).length;
    var of = function (a) { return Number.isInteger(a.ticks) && a.ticks >= 0 ? a.ticks : -1; };
    return { need: need, heard: n, known: nodes.length > 0 && n >= need, begun: ticks > 0, ticks: ticks,
      order: nodes.map(function (k, i) { return [k, i]; }).sort(function (a, b) { return most[b[0]] - most[a[0]] || a[1] - b[1]; }).map(function (x) { return x[0]; }),
      at: (answers || []).map(function (a, i) { return [a, i]; }).sort(function (a, b) { return of(b[0]) - of(a[0]) || a[1] - b[1]; }).map(function (x) { return x[0].at; }) };
  }
  /** The addresses a list names, those of `at` first and in its order; the rest behind them as they came. */
  function inOrderOf(list, at) {
    var place = function (u) { var i = at.indexOf(httpOf(u)); return i < 0 ? at.length : i; };
    return (list || []).map(function (u, i) { return [u, i]; }).sort(function (a, b) { return place(a[0]) - place(b[0]) || a[1] - b[1]; }).map(function (x) { return x[0]; });
  }
  /**
   * THE HANDOFF ACROSS A RELOAD OF THE SAME TAB (kanban #6050, TLC trace C5): the first load takes it out of the address, so a reload had none and the
   * run was lost. Kept in this tab's sessionStorage at this origin, by round, WITHOUT the session key: a handoff's one secret is the entry's session
   * key, which signs this entry's inputs and marks and nothing else (no wallet, no identity). That key already lies in this storage, where the bridge
   * reads it (arena.session.key.<round>), and the origin is the hoster's, which serves this script and could read the key anyway - so no secret
   * goes anywhere it was not, and none is written twice.
   */
  function handoffSlot(round) { return 'arena.handoff.tab.' + round; }
  function keepHandoff(tab, h) {
    var o = {}; Object.keys(h).forEach(function (k) { if (k !== 'session') o[k] = h[k]; });
    try { tab.setItem(handoffSlot(h.round), JSON.stringify(o)); return true; } catch (e) { return false; }
  }
  /**
   * WHAT THIS TAB SIGNED AND FEWER THAN FIVE SEATS HOLD GOES ALONG TO THE NEXT HOSTER (kanban #6126): the library keeps it in the tab's storage (`arena.mark.<entry>`,
   * `arena.batch.<entry>.<tick>`) to send it again after a reload, never another in its place - and the next hoster's page has another address, so an empty storage.
   * In the fragment beside the handoff, which no server sees. -> '&sent=<name>~<hex>!...' or ''
   */
  function sentOf(tab, entry) {
    var out = [];
    try { for (var i = 0; i < tab.length; i++) { var k = tab.key(i), m = /^arena\.(mark|batch)\.([0-9a-f]{64})((?:\.\d+)?)$/.exec(k); if (m && m[2] === entry) out.push(m[1] + m[3] + '~' + tab.getItem(k)); } } catch (e) { return ''; }
    return out.length ? '&sent=' + out.join('!') : '';
  }
  /** WHETHER THE RUN IS TAKEN BACK, NOT BEGUN: a seat heard holds ticks of it, or this tab kept something it signed - its first batch may be at a silent seat alone (kanban #6126). */
  function begunHere(run, sent) { return !!(run && run.begun) || !!sent; }
  /** ...and is put there before the library looks: over what a visit of that address before may have left, which is older. */
  function takeSent(tab, entry, hash) {
    var m = /&sent=([0-9a-z.~!]+)(?:&|$)/.exec(String(hash || '')); if (!m) return 0;
    var n = 0; m[1].split('!').forEach(function (x) { var y = /^(mark|batch\.\d+)~([0-9a-f]+)$/.exec(x); if (!y) return; var at = y[1].split('.'), k = 'arena.' + at[0] + '.' + entry + (at[1] ? '.' + at[1] : '');
      try { tab.setItem(k, y[2]); n++; } catch (e) { /* the storage is gone: said where the session key is kept */ } });
    return n;
  }
  /**
   * THE RUN HAS BEGUN, kept in the tab (kanban #7561, a critic): with that a page loaded again knows whether there is a run to take back. That it was loaded again does not say so: a player may do that
   * himself before the start. It goes along to the next hoster's address, whose storage is empty, as what was signed does (sentOf).
   */
  function begunSlot(round) { return 'arena.handoff.begun.' + round; }
  function keepBegun(tab, round) { try { if (!tab.getItem(begunSlot(round))) tab.setItem(begunSlot(round), '1'); } catch (e) { /* the tab's storage is gone */ } }
  function keptBegun(tab, round) { try { return !!tab.getItem(begunSlot(round)); } catch (e) { return false; } }
  /** When this address was first opened for the round, by the device's clock: written at a first load, `fresh`, kept over reloads. -> that time */
  function openedAt(tab, round, fresh, now) {
    var k = 'arena.handoff.opened.' + round;
    try { if (fresh || !tab.getItem(k)) tab.setItem(k, String(now)); var t = Number(tab.getItem(k)); return t > 0 && t <= now ? t : now; } catch (e) { return now; }
  }
  function forgetHandoff(tab, round) { try { tab.removeItem(handoffSlot(round)); } catch (e) { /* the tab's storage is gone */ } }
  /**
   * A RUN THAT ENDED HERE AND IS NOT SAFE YET (kanban #6063): the handoff used to be dropped the moment the run was over, before enough nodes held it, so a reload
   * in those seconds said "this address carries no handoff" and nobody went on. The tab keeps { word, finalTick } beside it until the run is safe: a reload
   * then goes on making it safe and opens NO second session on the entry.
   */
  function overSlot(round) { return 'arena.handoff.over.' + round; }
  function keepOver(tab, round, o) { try { tab.setItem(overSlot(round), JSON.stringify({ word: String(o.word || ''), finalTick: Number(o.finalTick) })); return true; } catch (e) { return false; } }
  /**
   * SAFE IS THE FINAL MARK AT FIVE SEATS, NOT ONLY THE TICKS (kanban #6074, measured: all ticks at every seat, the final mark at one, "your run is safe", signed
   * FAILED up to an earlier mark). The run's own client counts the receipts it checked; a reloaded tab has none and reads them off the seats, for the
   * mark at the tick the core's word names (a tick of the round, as the mark's is). -> what secureTranscript takes as `finalMark`
   */
  function finalMarkOf(client, word, finalTick, committee, verify) {
    if (client && typeof client.finalMarkSeats === 'function') return { seats: function () { return client.finalMarkSeats(); } };
    var at = /at tick (\d+)/.exec(String(word || ''));
    return { tick: at ? Number(at[1]) : finalTick, keys: (committee || []).map(function (c) { return String(c && c.node || '').toLowerCase(); }), verify: verify };
  }
  function keptOver(tab, round) {
    try { var o = JSON.parse(tab.getItem(overSlot(round)) || 'null'); return o && Number.isSafeInteger(o.finalTick) && o.finalTick > 0 ? { word: String(o.word || ''), finalTick: o.finalTick } : null; } catch (e) { return null; }
  }
  function forgetOver(tab, round) { try { tab.removeItem(overSlot(round)); } catch (e) { /* the tab's storage is gone */ } }
  /**
   * A SEAT THAT IS GONE IS NO REFUSAL (kanban #6074, devnet 2026-12-22, round 0ae0e8a7: the hosting seat was killed 5 s after the stake, the proxy in front of
   * it answered 502, this shell said "the seats refused the session" and the stake was FORFEIT). The library names such an answer `did not take`.
   */
  function seatGone(why) { return /did not take the (round|entry): (its address answered 5\d\d|no answer)|no seat of the committee answered/.test(String(why || '')); }
  /**
   * THE SESSION'S SEAT, ONE THAT TAKES THE ROUND: `at(bonds)` proves a seat and gives its client, `take(client)` posts the round to it (kept by the library, so the
   * bridge's own ask right after is answered from there). A seat that is gone, silent for `ms`, or that refuses the round (kanban #6090: one just restarted has no view
   * of the chain or the federation yet and answers 409) is left out and the next proven one is asked. `same(bond, client)`: is it this bond's node.
   * -> the client; when none took it the first that refused in its own words, whose words the bridge's ask then says, or the last one
   */
  function seatThatTakes(at, bonds, take, same, ms) {
    var left = (bonds || []).slice(), gone = [], refuser = null;
    var go = function () {
      return at(left).then(function (client) {
        var timer, late = new Promise(function (ok, no) { timer = setTimeout(function () { no(new Error('did not take the round: no answer')); }, ms); });
        return Promise.race([Promise.resolve().then(function () { return take(client); }), late]).then(function () { clearTimeout(timer); return client; }, function (e) {
          clearTimeout(timer);
          var rest = left.filter(function (b) { return !same(b, client); });
          if (rest.length === left.length) rest = left.slice(1);   // which bond proved it is not known: the first of the list, as it was asked first
          if (!seatGone(e && e.message) && !refuser) refuser = client;
          if (!rest.length) return refuser || client;
          gone.push(client.base); console.log('[hosted] ' + client.base + ' does not take the round (' + (e && e.message) + '): the session goes to the next seat');
          left = rest; return go().catch(function () { return refuser || client; });
        });
      });
    };
    return go();
  }
  /**
   * A RUN IS DRIVEN ON WITHOUT ITS SEAT (kanban #6074, found by a critic and by the model's author in the BUILT game): the library sends batches and marks past a dead
   * home seat to the others (#4262, #4690), but the built bridge asks `client.state` first and does neither unless it reads 'ready'. With the hosting seat's socket
   * closed for good nothing left the tab until the run's end; closed before the first mark, that mark came with the run's end, which the seats refuse as a late
   * start: a whole run driven for nothing. So while the socket is down, other seats are there and no resume is reading, `state` reads 'ready' to the bridge.
   * The library itself never reads it. The real word stays in `linkState`.
   */
  function drivesOn(client) {
    var real = client.state;
    Object.defineProperty(client, 'state', { configurable: true, enumerable: true, set: function (v) { real = v; },
      get: function () { return real === 'dropped' && client.peers && client.peers.length && !client.resuming ? 'ready' : real; } });
    Object.defineProperty(client, 'linkState', { configurable: true, get: function () { return real; } });
    return client;
  }
  /**
   * IS THAT SEAT THERE? (kanban #6074, a red TLC trace: every seat alive, the PLAYER's line jammed, the living home seat taken for vanished twice before the first mark
   * went out: seven seats signing FORFEIT.) `ask(base)` -> the HTTP status, or null for no answer in time. A status below 500 is a yes, a 5xx is the word of the proxy
   * before a dead seat. Silence is a no only when one of the `others`, asked at the same moment, did answer: else it is the line, and nobody is given up. -> true/false
   */
  function seatThere(ask, home, others) {
    var said = function (b) { return Promise.resolve().then(function () { return ask(b); }).then(function (n) { return Number.isInteger(n) ? n : null; }, function () { return null; }); };
    var there = said(home), rest = Promise.all((others || []).map(said));
    return there.then(function (n) {
      if (n !== null) return n < 500;
      return rest.then(function (all) { return !all.some(function (x) { return x !== null; }); });
    });
  }
  /**
   * A SEAT THAT VANISHED BEHIND AN OPEN SOCKET (kanban #6090): a batch it has not answered for `o.lateMs` makes the page ask whether the seat is there (`o.alive()`, as above);
   * two misses in a row and the library treats the socket as closed. A seat that answers is waited for, however slow the line. -> stop()
   */
  function watchHome(client, o) {
    var batch = null, asking = false, stopped = false, t = setInterval(function () {
      if (client.ended) { clearInterval(t); return; }
      if (asking) return;
      var now = client.linkState === 'ready' && !client.resuming ? client.publishing : null;
      if (!now) { batch = null; return; }
      if (!batch || batch.p !== now) { batch = { p: now, at: Date.now() }; return; }
      if (Date.now() - batch.at < o.lateMs) return;
      // once in doubt the seat is asked to the end, whatever becomes of that one batch meanwhile
      asking = true; var missed = 0;
      var ask = function () {
        return Promise.resolve().then(o.alive).then(function (yes) { return !!yes; }, function () { return false; }).then(function (yes) {
          if (yes || stopped || client.ended || client.linkState !== 'ready') return;
          if (++missed < 2) return ask();
          if (client.homeVanished()) console.log('[hosted] the hosting seat vanished: the run goes on with the other seats');
        });
      };
      ask().then(function () { asking = false; batch = null; }, function () { asking = false; batch = null; });
    }, o.everyMs);
    return function () { stopped = true; clearInterval(t); };
  }
  /**
   * THE SEAT DIES AFTER IT TOOK THE ROUND, BEFORE THE SOCKET IS OPEN (kanban #6074, read by the model's author): the library tries that one seat for 30 s and more and
   * then says "socket did not open", which nobody could tell from a refusal. `connect()` is that wait; from `o.firstMs` on the seat is asked beside it every
   * `o.everyMs` whether it is there (`o.alive()` -> true/false), and two times in a row "no" ends the wait in the library's word for a seat that is gone.
   * A seat that answers is waited for as before: a slow line is not a dead seat. But the run does not wait for it past its start (kanban #6090): from `o.withoutAt`
   * (ms since the epoch) on, `o.without()` -> true lets the run begin with the other seats, the home seat's socket being tried on behind it.
   */
  function connectWhileAlive(connect, o) {
    return new Promise(function (ok, no) {
      var done = false, missed = 0, end = function (f) { return function (x) { if (!done) { done = true; f(x); } }; };
      Promise.resolve().then(connect).then(end(ok), end(no));
      var look = function () {
        if (done) return;
        Promise.resolve().then(o.alive).then(function (yes) { return !!yes; }, function () { return false; }).then(function (yes) {
          missed = yes ? 0 : missed + 1;
          if (missed >= 2) { end(no)(new Error('the node did not take the entry: no answer (its socket did not open and it is not there)')); return; }
          setTimeout(look, o.everyMs);
        });
      };
      setTimeout(look, o.firstMs);
      if (o.without) { var late = setInterval(function () {
        if (done) { clearInterval(late); return; }
        if (Date.now() < o.withoutAt || !o.without()) return;
        clearInterval(late); console.log('[hosted] the hosting seat opened no socket: the run starts with the other seats'); end(ok)();
      }, 250); }
    });
  }
  /**
   * STARTING OVER AFTER THE SESSION'S SEAT DIED (kanban #6074, read by the model's author before it ran: the dying seat is as a rule this page's own hoster).
   * `ask()` this page's hoster, never from the browser's cache: answered -> `reload()`. Gone -> the library has moved the tab to the next rank and throws
   * (`moved()` true): NOTHING more is navigated, a reload would bring the dead address back. No other node stands yet: asked again after `everyMs`, as long as
   * `open()` says the round can still be entered; then `end(why)`.
   */
  function startOver(o) {
    return o.ask().then(function (res) { if (res) o.reload(); }, function (e) {
      if (o.moved()) return undefined;
      if (!o.open()) { o.end(e && e.message ? e.message : String(e)); return undefined; }
      return new Promise(function (ok) { setTimeout(ok, o.everyMs); }).then(function () { return startOver(o); });
    });
  }
  /** The handoff this tab kept for the round its address names, with the session key the bridge's slot holds - or null. */
  function keptHandoff(tab, pathname) {
    var m = /\/play\/([0-9a-f]{64})$/.exec(String(pathname || '')); if (!m) return null;
    try {
      var o = JSON.parse(tab.getItem(handoffSlot(m[1])) || 'null'), k = JSON.parse(tab.getItem('arena.session.key.' + m[1]) || 'null');
      return o && o.round === m[1] && k && typeof k.pkcs8 === 'string' ? Object.assign({}, o, { session: k.pkcs8 }) : null;
    } catch (e) { return null; }
  }

  /**
   * A SILENT SEAT IS NOT WAITED FOR (kanban #6083, #6890), as the library's round read does it (join.js firstOfSeats): the first seat is asked alone, the next at once when it
   * failed; after `ms` of silence all the others are asked beside it. A late first answer still counts. `ask(at, heard, signal)` -> what that seat holds, or null; it calls `heard` for
   * every part that comes in, so that a long answer on a slow line is not silence and is not loaded seven times. Once one holds it, the others are ended by their signal. -> it, else null
   */
  function askBeside(ats, ask, ms) {
    return new Promise(function (done) {
      var at = 0, running = 0, all = false, over = false, timer = null, open = [];
      var end = function (x) { over = true; clearTimeout(timer); done(x); open.forEach(function (o) { o.abort(); }); };
      var beside = function () { all = true; while (at < ats.length) next(); };
      var heard = function () { if (all || over) return; clearTimeout(timer); timer = setTimeout(beside, ms); };
      var next = function () {
        if (over) return;
        clearTimeout(timer);
        if (at >= ats.length) { if (!running) end(null); return; }
        running++; var seat = ats[at++], stop = new AbortController(); open.push(stop); heard();
        Promise.resolve().then(function () { return ask(seat, heard, stop.signal); }).catch(function () { return null; })
          .then(function (x) { open.splice(open.indexOf(stop), 1); running--; if (over) return; if (x) end(x); else if (!all || !running) next(); });
      };
      next();
    });
  }
  /**
   * ASKED AGAIN UNTIL IT IS TOO LATE (kanban #7561, a round of 2026-12-24, 0a0eb95e: the seats answered 6 s late, the game gave them 6 s in all and stopped with "Not played", the stake was out).
   * `ask(n)` the n-th try -> a promise of what is wanted; null or a refusal is a no. After a no the next try comes a second later; a try that is still out after `o.everyMs` has the next one
   * beside it, three at most, and a late answer of any of them counts. `o.until()`, asked anew each time: from then on nothing is asked, and the last no is the answer.
   */
  function askUntil(ask, o) {
    return new Promise(function (ok, no) {
      var over = false, out = 0, n = 0, newest = null, last = null;
      var end = function (f, x) { if (over) return; over = true; f(x); };
      var go = function () {
        if (over) return;
        var mine = newest = {}; out++;
        Promise.resolve().then(function () { return ask(n++); }).then(function (x) { if (!x) throw new Error('no answer'); end(ok, x); })
          .catch(function (e) { out--; last = e; if (!out) o.later(function () { if (!out) go(); }, 1000); });
        o.later(function () { if (newest === mine && out < 3) go(); }, o.everyMs);
      };
      var look = function () { if (over) return; if (o.now() >= o.until()) end(no, last || new Error('no answer')); else o.later(look, 250); };
      go(); o.later(look, 250);
    });
  }
  /**
   * HOW MANY NODES THE ADDRESSES ARE THAT HOLD THE RUN (kanban #7590, seen in round f8a4cf6e: 7 nodes said, one of the seven dead, its shared address answered by another). `holders` the addresses,
   * `identity(at)` -> { node: the key the answering node says, proven: whether it signed for it } or null. An address counts for the key the hand-over names it by; when another node answers there,
   * for that one if it proves a key of the round, else for none. Each key once. -> Promise of the keys
   */
  function nodesHolding(holders, committee, identity) {
    var keyAt = {}, keys = []; (committee || []).forEach(function (c) { var at = httpOf(c && c.endpoint), k = String(c && c.node || '').toLowerCase(); keys.push(k); if (at && !keyAt[at]) keyAt[at] = k; });
    return Promise.all((holders || []).map(function (u) {
      var at = httpOf(u), ours = keyAt[at] || null;
      return Promise.resolve().then(function () { return identity(at); }).catch(function () { return null; }).then(function (a) {
        var said = a && a.node ? String(a.node).toLowerCase() : null;
        return !said || said === ours ? ours : a.proven && keys.indexOf(said) >= 0 ? said : null;
      });
    })).then(function (all) { return all.filter(function (k, i) { return k && all.indexOf(k) === i; }); });
  }
  /** A JSON answer read part by part, `heard` called for each. */
  function jsonHeard(r, heard) {
    heard(); if (!r.body || !r.body.getReader) return r.json();
    var from = r.body.getReader(), text = new TextDecoder(), out = '';
    var more = function () { return from.read().then(function (x) { if (x.done) return JSON.parse(out + text.decode()); heard(); out += text.decode(x.value, { stream: true }); return more(); }); };
    return more();
  }
  /**
   * WHO SITS IN THE ROUND IS THE HANDOFF'S WORD, NOT THE ANSWERING SEAT'S (kanban #6890): a round's id does not cover its list of seats (contracts.js idBodyOf), each seat writes it in
   * after the draw. The handoff's committee is the login page's own draw from the checked census, and its addresses are the only ones asked. -> { round, why: null | what differed }
   */
  function seatedAs(round, h, C) {
    var ours = []; h.committee.forEach(function (c) { var k = String(c.node).toLowerCase(); if (ours.indexOf(k) < 0) ours.push(k); }); ours.sort();
    var said = (round.nodes || []).map(function (k) { return C.toHex(k); }), strange = said.filter(function (k) { return ours.indexOf(k) < 0; }).length, missing = ours.filter(function (k) { return said.indexOf(k) < 0; }).length;
    if (!strange && !missing) return { round: round, why: null };
    var mine = Object.assign({}, round, { nodes: ours.map(function (k) { return C.fromHex(k); }) });
    if (C.toHex(C.roundId(mine)) !== h.round) return { round: round, why: null };   // a round of version 1 names its seats in its id: they are its own
    return { round: mine, why: 'it lists ' + strange + ' seats the draw does not have and leaves out ' + missing };
  }
  /**
   * THE SEATS' TIME, NOT THE DEVICE'S (kanban #6083): the round starts and its marks are due by the seats' clocks; a device 26 s slow began the run so late that no mark was taken,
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
   * -> { ready: resolves with the time taken, or when the third ask had none, or after 8 s: until then nothing is judged by the device's clock (not the start, not "the round is over"),
   * look: to be called every few seconds }
   */
  function seatsClock(D, count, ask, of, log, later, begun) {
    var device = D.now.bind(D), zero = device() - count(), parted = zero, stretch = 0, asking = -1, held = [], thrown = 0, taken = false, tries = 0, done, ready = new Promise(function (ok) { done = ok; });
    D.now = function () { return Math.floor(zero + count()); };
    var moved = function () { var now = device() - count(); if (Math.abs(now - parted) <= 2000) return false; parted = now; stretch++; held = []; thrown = 0; taken = false; tries = 0; return true; };
    var take = function (last) {
      var mid = middleClock(held, of, last); if (!mid) return false;
      var off = mid.at - zero, far = Math.abs(off) > 2000 + mid.slack, stay = far && off < 0 && begun();
      if (!taken || far && !stay) log(mid.n + ' of ' + of + ' seats\' times taken, ' + thrown + ' did not hold: this clock is ' + (Math.abs(off) / 1000).toFixed(1) + ' s ' + (off > 0 ? 'behind' : 'ahead of') + ' theirs' + (stay ? ', and is not set back in mid-run' : far ? ', theirs is taken' : ''));
      if (far && !stay) zero = mid.at; taken = true; return true;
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
        if (taken || tries > 2) done();
      });
    };
    later(done, 8000); go();
    return { ready: ready, look: function () { if (moved()) go(); } };
  }
  /**
   * THE GAME'S PROGRAM WAITS FOR THE ROUND, ITS FILES DO NOT (kanban #6074, live 2026-12-22 23:46Z, round efb1699d: a paid entry signed FORFEIT). With the files in the browser's
   * store Unity was up 1.6 s before the seats' answers were read. The game takes the core and the round's cargo from the page once, at its start: it found none ("core bundle not
   * loaded"), and the run was never driven. So the module is held by a run dependency of its own, as Unity's loader holds it for its data file, until `ready`: every file loads and
   * the program is compiled meanwhile. A `ready` that never comes never starts it. -> the module's preRun
   */
  function heldUntil(ready) {
    return function (M) { M.addRunDependency('the round'); ready.then(function () { M.removeRunDependency('the round'); }); };
  }
  W.NB_HOSTED = { openedAt: openedAt, runLine: runLine, quorumLag: quorumLag, speedOf: speedOf, keepBegun: keepBegun, keptBegun: keptBegun, askUntil: askUntil, nodesHolding: nodesHolding, startGuard: startGuard, startDoorOf: startDoorOf, waitView: waitView, framedBy: framedBy, backOriginOf: backOriginOf, gather: gather, pouredOut: pouredOut, seatFile: seatFile, chainKeeper: chainKeeper, askBeside: askBeside, jsonHeard: jsonHeard, middleClock: middleClock, seatsClock: seatsClock, seatedAs: seatedAs, heldUntil: heldUntil, runBegunOf: runBegunOf, inOrderOf: inOrderOf, keepHandoff: keepHandoff, forgetHandoff: forgetHandoff, keptHandoff: keptHandoff, sentOf: sentOf, begunHere: begunHere, takeSent: takeSent, keepOver: keepOver, finalMarkOf: finalMarkOf, keptOver: keptOver, forgetOver: forgetOver, seatGone: seatGone, seatThatTakes: seatThatTakes, startOver: startOver, doorOf: doorOf, filesFrom: filesFrom, drivesOn: drivesOn, seatThere: seatThere, watchHome: watchHome, connectWhileAlive: connectWhileAlive, lobbyOriginOf: lobbyOriginOf, lobbyFirst: lobbyFirst, anySeatFile: anySeatFile, runTicksOf: runTicksOf, httpOf: httpOf, admitProven: admitProven, bondEntriesOf: bondEntriesOf, bondBodyOf: bondBodyOf, servedLocally: servedLocally, seatsOf: seatsOf, joinSearchOf: joinSearchOf, routeOf: routeOf, integrityOf: integrityOf, entryRefusal: entryRefusal,
    joinAt: joinAt, lobbyOf: lobbyOf, outsideOf: outsideOf, klinesOf: klinesOf, tickerOf: tickerOf, headerOf: headerOf, heightsOf: heightsOf };
  if (typeof document === 'undefined' || !W.ARENACLIENT) return;   // a test's sandbox: the pure parts only

  // ------------------------------------------------------------ the page
  var C = W.ARENACLIENT;
  var FILES = JSON.parse(document.getElementById('nb-files').textContent);
  var sayEl = document.getElementById('nb-say');
  // in the lobby's frame its own screen stands until the game is up: no line of text here before that (kanban #7561), but for what is wrong
  var quiet = function () { return !!framedBy(W) && !W.unityInstance && !ended0; };
  var say = function (t, bad) { if (sayEl) { sayEl.textContent = t; sayEl.className = bad ? 'bad' : quiet() ? 'off' : ''; } console.log('[hosted] ' + t); };
  // THE SCREEN OVER THE GAME (waitView). It takes the taps meant for the panel behind it; keys go to the game as ever, so one held at the start counts from the first tick
  var part = function (id) { var e = document.getElementById(id); return e && e.style ? e : null; };
  var waitEl = part('nb-wait'), titleEl = part('nb-title'), textEl = part('nb-text'), barEl = part('nb-bar'), fillEl = part('nb-fill'), mbEl = part('nb-mb'), backEl = part('nb-back'), word = null, shownAs = '', filled = 0;
  var draw = function (v, share, mb) {
    if (!waitEl) return;
    filled = Math.max(filled, share || 0);   // the bar only goes forward
    var as = v ? [v.title, v.text, v.bar, v.bad, v.bar ? Math.round(filled * 100) + mb : ''].join('|') : '';
    if (as === shownAs) return;
    var was = shownAs; shownAs = as; W.NB_HOSTED.screen = v;
    waitEl.style.display = v ? 'flex' : 'none'; waitEl.className = !v ? '' : v.bad ? 'bad' : v.alone ? 'alone' : '';
    if (!v) { if (was) canvas.focus(); return; }
    titleEl.textContent = v.title; textEl.textContent = v.text; backEl.style.display = v.back ? 'block' : 'none';
    barEl.style.display = v.bar ? 'block' : 'none'; mbEl.textContent = v.bar ? mb : ''; fillEl.style.width = Math.round(filled * 100) + '%';
  };
  if (backEl) backEl.onclick = function () { leave(); };
  if (waitEl && waitEl.addEventListener) waitEl.addEventListener('mousedown', function (ev) { ev.preventDefault(); });   // a click on it does not take the keys from the game
  W.NB_HOSTED.state = { step: 'start', at: Date.now() };
  var step = function (s, extra) { W.NB_HOSTED.state = Object.assign({ step: s, at: Date.now() }, extra || {}); };
  var stop = function (why) { asking = false; step('stopped', { why: why }); say('Not played: ' + why, true); word = { title: 'Not played', text: why, back: !!h }; if (paint) paint(); else draw(waitView({ word: word })); if (tellStopped) tellStopped(); };
  // CLOSING THE TAB LOSES WHAT ONLY THE TAB HOLDS (kanban #6063): the browser asks first, from the start of the session until enough nodes hold the run.
  // `go` is this page's own way to another address, never asked about
  var asking = false;
  W.addEventListener('beforeunload', function (ev) { if (!asking) return undefined; ev.preventDefault(); ev.returnValue = ''; return ''; });
  // a reload finds its handoff in the tab, but only in a browser with locks (below): in another one it goes back into the address for it
  var go = function (u) { asking = false; if (u !== null) { location.assign(u); return; } if (!locks) history.replaceState(null, '', location.pathname + (location.search || '') + '#' + C.handoffEncode(h)); location.reload(); };

  // 1. THE HANDOFF, OUT OF THE ADDRESS FIRST
  var hash0 = location.hash, d = C.handoffDecode(hash0, { nowMs: 0 });   // over or not is asked below, by the seats' clock
  // ?files= stays (kanban #6029): the round's seat the lobby loaded the big files from - no secret, read below, and there again after a reload
  history.replaceState(null, '', location.pathname + (location.search || ''));
  // A RELOAD OF THIS TAB (kanban #6050): the address carries no handoff any more, the tab does. Only where the browser can hold one tab to a run
  // (navigator.locks, below): a duplicated tab is given a copy of this storage, and two tabs on one entry sign two runs
  var locks = typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function' ? navigator.locks : null, reloaded = false;
  if (!d.ok && !location.hash && locks) {
    var back0 = keptHandoff(sessionStorage, location.pathname), c0 = back0 && C.handoffDecode('#' + C.handoffEncode(back0), { nowMs: 0 });
    if (c0 && c0.ok) { d = c0; reloaded = true; } else if (back0) forgetHandoff(sessionStorage, back0.round);
  }
  if (!d.ok) { stop(d.why); return; }
  var h = d.handoff;
  // THE LOBBY THAT FRAMES THE GAME (kanban #7561), spoken to as Up or Down v35 speaks (handoff.js FRAME_UP, FRAME_BACK) and at the origin of the hand-over's way back alone. `up` once, when the
  // game runs: core and session are there. When it ends before that: `broken` only where another node can help, that is when this one did not give the game's files while a run can still begin;
  // and never once the run may have begun: the lobby opens the next node without what only this tab has signed, and that one would sign the same place anew.
  // Else `up` with `stopped: true` - the lobby takes its loading screen away on that word alone and moves the round to no other node, and the player has to read what is said here. The lobby takes the way back from the node it opened
  // alone, and by its own path: when this page is still there 3 s after the word, it goes there itself. That the scripts are in is said by the page's last line (client.mjs), which also speaks when this one is missing
  var lobby = framedBy(W), backAt = W.NB_HOSTED.back = backOriginOf(h.back), isUp = false, isTold = false;
  var tell = function (m) { if (!lobby || !backAt) return false; try { lobby.postMessage(Object.assign({ v: 1, round: h.round }, m), backAt); return true; } catch (e) { return false; } };
  var tellUp = function () { if (isUp) return; isUp = true; tell({ type: 'arena-hosted-up', state: 'up' }); };
  var tellBroken = function () { if (isUp || isTold) return; if (mayHaveBegun()) { tellStopped(); return; } isTold = true; tell({ type: 'arena-hosted-up', state: 'broken' }); };
  var tellStopped = function () { if (isUp || isTold) return; isTold = true; tell({ type: 'arena-hosted-up', state: 'up', stopped: true }); };
  var leave = function () { var u = C.handoffReturnUrl(h); asking = false; if (!tell({ type: 'arena-hosted-back', url: u })) go(u); else setTimeout(function () { go(u); }, 3000); };
  W.NB_HOSTED.round = h.round; W.NB_HOSTED.entry = h.entry; W.NB_HOSTED.hoster = h.hoster; W.NB_HOSTED.rank = h.rank;
  if (h.entry) takeSent(sessionStorage, h.entry, hash0); if (/&begun=1(?:&|$)/.test(hash0)) keepBegun(sessionStorage, h.round);
  if (h.entry === null) { stop('a Next Block entry is made on the login page before the round is handed over, and this handoff carries none'); return; }
  var seats = seatsOf(h);
  var verify = function (sig, msg, key) { try { return !!W.ARENA_CURVE.verify(sig, msg, key); } catch (e) { return false; } };
  // THE SEATS' TIME (seatsClock): every member asked at once for its clock, signed with its key over this page's nonce (GET /identity). Waited for until enough answered: more than half,
  // and the rest a second more; not at all once so many seats are left that cannot make a half; 8 s at most. Answers that come later still count
  var members = Object.keys(h.committee.reduce(function (m, c) { m[String(c.node).toLowerCase()] = 1; return m; }, {})).length, half = Math.floor(members / 2) + 1;
  // THE RUN HAS BEGUN with its first tick, not when this page's clock says so, which is the one that may be wrong; `seen` counts ticks before the run's world is open too
  var begun = function () { var M = W.unityInstance && W.unityInstance.Module, n = M && (M.arenaRunNet || M.arenaNet); return !!(n && n.inWorld && n.seen > 0); };
  var seatTime = typeof C.verifyIdentityAt !== 'function' ? { ready: Promise.resolve() } : seatsClock(Date, function () { return performance.now(); }, function (give) {
    return new Promise(function (done) {
      var told = {}, left = 0, soon = null, end = function () { clearTimeout(late); clearTimeout(soon); done(); }, late = setTimeout(end, 8000);
      h.committee.forEach(function (c) {
        var at = httpOf(c && c.endpoint), node = String(c.node).toLowerCase(), nonce = crypto.getRandomValues(new Uint8Array(32)), t0 = performance.now(); if (!at) return;
        left++;
        Promise.resolve().then(function () { return realFetch(at + '/identity?nonce=' + C.toHex(nonce) + '&url=' + encodeURIComponent(at + '/identity'), { cache: 'no-store', signal: AbortSignal.timeout(20000) }); })
          .then(function (r) { return r.ok ? r.json() : null; }).then(function (a) {
            var t1 = performance.now(), holds = !!a && C.verifyIdentityAt(a, { nonce: nonce, url: at + '/identity', nowS: a.time, verify: verify }) === node;
            if (holds) told[node] = 1;
            if (give(holds ? { node: node, at: a.time * 1000 + 500 - (t0 + t1) / 2, trip: t1 - t0 } : null)) end();
          }).catch(function () { /* that seat says no time */ }).then(function () {
            left--; var n = Object.keys(told).length;
            if (left === 0 || n + left < half) end(); else if (n >= half && !soon) soon = setTimeout(end, 1000);
          });
      });
      if (!left) end();
    });
  }, members, function (x) { console.log('[hosted] ' + x); }, function (f, ms) { setTimeout(f, ms); }, begun);
  if (seatTime.look) setInterval(seatTime.look, 2000);
  say('Hosted by node ' + h.hoster.slice(0, 8) + ' at ' + location.host + ' (rank ' + h.rank + ') · loading Next Block …');
  if (reloaded) console.log('[hosted] this tab was reloaded: its handoff taken back from the tab');
  // ONE TAB AT A TIME PLAYS AN ENTRY: held until this page is gone (a reload lets it go before the next load asks, given 5 s for it)
  var alone = !locks ? Promise.resolve() : new Promise(function (ok, no) {
    var wait = new AbortController(), t = setTimeout(function () { wait.abort(); }, 5000);
    locks.request('arena.run.' + h.entry, { signal: wait.signal }, function () { clearTimeout(t); ok(); return new Promise(function () {}); })
      .catch(function () { no(new Error('this round is open in another tab of this browser: play it there')); });
  });
  // THE SESSION'S CLIENT, AS THE PAGE'S WRAPPER OF Client.at MADE IT: the bridge proves one seat; every other seat of the committee is where
  // else each batch and checkpoint is delivered (§11: play frames to all seats - none through the hoster), and signatures are the curve's
  // (the bridge hands Ed25519). Without the committee as delivery addresses only the proven seat held the run.
  (function () {
    var at = C.Client.at.bind(C.Client);
    C.Client.at = function (discovery, opts) {
      // ONE READ OF THE CHAIN (kanban #7601): the one the library agreed for the round's seed is the session's too, as the login page hands it on; the bond is proved into it all the same, with a
      // fresh read when it does not reach
      var from = Object.assign({ proved: keptChainNow() || undefined }, discovery, { nodes: (discovery && discovery.nodes) || W.ARENA_NODES }), how = Object.assign({ localOk: servedLocally(location.hostname) }, opts, { verify: verify });
      // kanban #6074: the seat the bridge is handed has taken the round; one that died since the stake is left out here
      return seatThatTakes(function (bonds) {
        return at(Object.assign({}, from, { bonds: bonds }), how).then(function (client) {
          // kanban #4902: the member's door Client.at proved (its bond's advertised endpoint) is inside the round from here on - before it is asked anything
          var b = client && client.base ? admitProven(INSIDE, client.base) : null;
          if (b) console.log('[hosted] the session proved a seat of the committee at ' + b + ': inside the round');
          if (client && 'state' in client) drivesOn(client);
          if (client) client.onWait = function (why, late) {
            say(late ? 'The missing part of your run came back too late: the run counts up to its last checkpoint five nodes hold.' : 'A node that is away holds the last part of your run: it goes on as soon as that node answers …'); };
          if (client && typeof client.connectFirst === 'function') {
            var first = client.connectFirst.bind(client);
            // asked at a seat's own door, never from the cache; three others beside it say whether the player's own line is the trouble
            var askAt = function (ms) { return function (base) {
              var ac = new AbortController(), t = setTimeout(function () { ac.abort(); }, ms);
              return realFetch(doorOf(base) + '/hosting/ready?round=' + h.round + '&nonce=' + C.toHex(crypto.getRandomValues(new Uint8Array(32))), { cache: 'no-store', signal: ac.signal })
                .then(function (r) { clearTimeout(t); return r.status; }, function () { clearTimeout(t); return null; });
            }; };
            var alive = function (ms) {
              var mine = doorOf(client.base), more = (client.peers && client.peers.length ? client.peers : seats).filter(function (b) { return doorOf(b) && doorOf(b) !== mine; });
              return seatThere(askAt(ms), client.base, more.slice(0, 3));
            };
            client.connectFirst = function (opt) { return connectWhileAlive(function () { return first(opt); }, { firstMs: 3000, everyMs: 1000, alive: function () { return alive(4000); },
              withoutAt: Math.max(Date.now() + 8000, Number(W.ARENA_ROUND && W.ARENA_ROUND.startTimeMs) || 0), without: function () { return typeof client.startWithoutHome === 'function' && client.startWithoutHome(); } }); };
            if (typeof client.homeVanished === 'function') watchHome(client, { lateMs: 2000, everyMs: 250, alive: function () { return alive(2000); } });
          }
          return client;
        });
      }, from.bonds, function (client) { return typeof client.openRound === 'function' && how.contract ? client.openRound(how.contract) : null; }, function (b, client) { return !!(b && b.nbNode && client && b.nbNode === client.homeNode); }, 6000);
    };
  })();

  // 2. NOBODY OUTSIDE THE ROUND IS ASKED (kanban #4009, ruling 12099 (1)): each address outside this node and the committee is answered here,
  // from the seats or as unreachable, and counted by host (NB_HOSTED.outside) - none reaches the network
  var realFetch = W.fetch.bind(W);
  var INSIDE = [location.origin].concat(seats);
  W.NB_HOSTED.outside = {};
  var noted = function (o, how) {
    var k = o.host, n = W.NB_HOSTED.outside[k] || (W.NB_HOSTED.outside[k] = { kind: o.kind, asked: 0, answered: 0 });
    n.asked++; if (how) n.answered++;
    if (n.asked === 1) console.log('[hosted] ' + k + ' is outside the round: not asked' + (how ? ', answered from the seats (' + how + ')' : ''));
  };
  var unreachable = function (o) { noted(o); return Promise.reject(new TypeError('a hosted client asks nobody outside the round (' + o.host + ')')); };
  // THE PRICE THE CHART SHOWS: the committee's, as prices.js holds it - the 64 of the tape and each attested sample after it, oldest first
  var committeePrices = function () {
    var P = W.ARENA_PRICES; if (!P) return [];
    var out = P.tape && P.tape.prices ? P.tape.prices.slice() : [];
    Array.from(P.samples ? P.samples.keys() : []).sort(function (a, b) { return a - b; }).forEach(function (k) { out.push(P.samples.get(k).priceCents); });
    return out;
  };
  var headersKey = function () { return C.agreedChainKey(W.ARENA_ROUND.networkId); };
  var keptChainNow = function () { try { var k = C.keptAgreedChain(headersKey()); return k && k.chain; } catch (e) { return null; } };
  // THE CHAIN FROM THE SEATS' HEADERS (GET /headers, agreed by two of them, held to an anchor): the whole once, then only what is new (chainKeeper). Four seats at addresses of their own:
  // two behind one host are one source to the library, and it takes none of them then
  var dsha = function (b) { return crypto.subtle.digest('SHA-256', b).then(function (x) { return crypto.subtle.digest('SHA-256', x); }); };
  var headerSeats = seats.filter(function (s, i) { return seats.findIndex(function (x) { return new URL(x).origin === new URL(s).origin; }) === i; }).slice(0, 4);
  var agreedOf = function (from, anchor) {
    var providers = headerSeats.map(function (s) {
      var p = C.httpProvider(s + '/headers', { fetcher: realFetch }); if (from === null) return p;
      var tail = function (ask, opts) { return p(ask, Object.assign({}, opts, { from: from })).then(function (hs) { if (hs.fromHeight !== from) throw new Error('that seat answers its whole chain only'); return hs; }); };
      tail.tag = p.tag; return tail;
    });
    return C.agreedChain(providers, { least: Math.min(2, providers.length), anchor: anchor.map(function (x) { return C.fromHex(x).reverse(); }), keep: from === null && C.agreedChainKey ? headersKey() : undefined });   // under the library's own key it waits for a read under way
  };
  var chainView = chainKeeper({ now: function () { return performance.now(); }, later: function (f, ms) { setTimeout(f, ms); },
    kept: function () { try { var k = C.keptAgreedChain(C.agreedChainKey(W.ARENA_ROUND.networkId), { maxAgeMs: 6 * 3600 * 1000 }); return k && k.chain.headers; } catch (e) { return null; } },
    whole: function () { return agreedOf(null, C.chainAnchorsFor(W.ARENA_ROUND.networkId).map(function (x) { return C.toHex(Uint8Array.from(x).reverse()); })); }, tail: function (from, hash) { return agreedOf(from, [hash]); },
    hash: function (headers) { return Promise.all(headers.map(function (h) { return dsha(h).then(function (d) { return C.toHex(new Uint8Array(d).reverse()); }); })); } });
  var answerOutside = function (o) {
    if (o.kind === 'tip') return chainView().then(function (v) { noted(o, 'tip'); return new Response(String(v.first + v.headers.length - 1), { status: 200, headers: { 'content-type': 'text/plain' } }); }, function () { return unreachable(o); });
    if (o.kind === 'blocks') return chainView().then(function (v) {
      noted(o, 'blocks');
      var out = []; for (var i = v.headers.length - 1; i >= 0 && out.length < 15; i--) out.push(Object.assign({ id: v.hashes[i], height: v.first + i }, headerOf(v.headers[i])));
      return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
    }, function () { return unreachable(o); });
    if (o.kind === 'klines') { var cs = committeePrices(); if (cs.length < 64) return unreachable(o); noted(o, 'klines');
      return Promise.resolve(new Response(klinesOf(cs.slice(-64), Date.now()), { status: 200, headers: { 'content-type': 'application/json' } })); }
    return unreachable(o);
  };
  // A SOCKET OUTSIDE: Binance's spot stream is the committee's price, said every 2 s while one stands; every other one closes as unreachable
  var RealWS = W.WebSocket;
  var SeatSocket = function (url, o) {
    var me = this, timer = null;
    me.url = String(url); me.readyState = 0; me.protocol = ''; me.extensions = ''; me.bufferedAmount = 0; me.binaryType = 'blob';
    me.onopen = me.onmessage = me.onerror = me.onclose = null;
    var fire = function (type, ev) { ev.type = type; ev.target = me; if (typeof me['on' + type] === 'function') me['on' + type](ev); };
    me.send = function () {};
    me.close = function () { if (me.readyState === 3) return; me.readyState = 3; clearInterval(timer); fire('close', { code: 1000, reason: '', wasClean: true }); };
    me.addEventListener = function (type, f) { var was = me['on' + type]; me['on' + type] = function (ev) { if (was) was(ev); f(ev); }; };
    me.removeEventListener = function () {};
    setTimeout(function () {
      if (o.kind !== 'spot') { noted(o); me.readyState = 3; fire('error', {}); fire('close', { code: 1006, reason: 'outside the round', wasClean: false }); return; }
      noted(o, 'price'); me.readyState = 1; fire('open', {});
      var say = function () { var cs = committeePrices(); if (me.readyState === 1 && cs.length) fire('message', { data: tickerOf(cs[cs.length - 1]) }); };
      say(); timer = setInterval(say, 2000);
    }, 0);
  };
  W.WebSocket = function (url, protocols) {
    var o = outsideOf(url, location.href, INSIDE);
    if (!o) return protocols === undefined ? new RealWS(url) : new RealWS(url, protocols);
    return new SeatSocket(url, o);
  };
  ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k, i) { W.WebSocket[k] = i; SeatSocket.prototype[k] = i; });
  W.WebSocket.prototype = RealWS.prototype;
  (function () {
    var open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) { this.__nbOutside = outsideOf(url, location.href, INSIDE); return open.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
      var o = this.__nbOutside, x = this;
      if (!o) return send.apply(this, arguments);
      noted(o); setTimeout(function () { x.dispatchEvent(new ProgressEvent('error')); x.dispatchEvent(new ProgressEvent('loadend')); }, 0);
    };
    if (navigator.sendBeacon) { var beacon = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = function (url, data) { var o = outsideOf(url, location.href, INSIDE); if (o) { noted(o); return false; } return beacon(url, data); }; }
  })();

  // 3. EVERY CLIENT FILE BY HASH
  var hexOf = function (buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); };
  W.NB_HOSTED.fetched = {};
  // ONCE THE GAME IS UP, the hoster is asked with the 3 s rule (§25B.5 "if it needs the hoster again"); gone, the tab moves to the next rank with
  // the same handoff. The first load is not timed so: the browser queues a page's parallel downloads to one host, and a queued ask is no silence
  // kanban #6029: THE FIRST LOAD ASKS THE LOBBY'S SEAT FIRST - the lobby fetched these files there on the tile tap, so the browser has them
  // under that URL; every byte is still hashed against the pin below, and a miss, a refusal or a wrong hash falls back to the hoster
  var LOBBY = null; try { LOBBY = lobbyOriginOf({ here: location.href, ancestors: location.ancestorOrigins, referrer: document.referrer }); } catch (e) { LOBBY = null; }
  var sha256hex = function (b) { return crypto.subtle.digest('SHA-256', b).then(hexOf); };
  // THE LINE BELONGS TO THE RUN (kanban #7561, live round 61e5660f, v16: the page loaded 19 to 21 MB of models around the start, and the end mark reached five seats 3 to 14 s too late; that the models did it is
  // not proven, that they share the line is). The detailed models (ServerData/, 30 MB a device) are only drawn, nothing the core is told depends on them, and Unity asks for one after the other and waits:
  //   - up to MODELS_STOP_MS before the start they are loaded; from then until the run's first answers none
  //   - in the run one at a time while the line is free (runLine); five seats more than 2 s behind end the download, and 5 s after they are with him again it begins anew. Not at all on a line under
  //     MODELS_LEAST: a download it has begun leaves seconds of bytes on their way, which no ending calls back
  //   - from the run's end none, so that its last mark has the line
  // Another seat is asked for a model only after 10 s without a byte. What waits is asked for again by itself, for as long as the page stands
  var MODELS_STOP_MS = 10000, MODELS_LEAST = 600000, modelOut = false;
  var netClientNow = function () { var M = W.unityInstance && W.unityInstance.Module, n = M && (M.arenaRunNet || M.arenaNet); return n && n.client || {}; };
  var line = runLine({ now: function () { return performance.now(); }, lag: function () { return quorumLag(netClientNow()); }, head: function () { var c = netClientNow(); return c.head ? C.toHex(c.head) : ''; } });
  var lineSpeed = speedOf(function () { return bigGot + Object.keys(CAME).reduce(function (n, k) { return n + CAME[k]; }, 0); }, function () { return modelOut || bigGot > 0 && bigGot < bigTotal(); });
  setInterval(function () { lineSpeed.look(); if (begun()) line.look(); }, 250);
  var runIsNear = function () { return !!W.ARENA_ROUND && Date.now() >= Number(W.ARENA_ROUND.startTimeMs) - MODELS_STOP_MS; };
  var modelMay = function () { return !modelOut && (!runIsNear() || begun() && !runIsOver && line.free() && !(lineSpeed.speed() < MODELS_LEAST && lineSpeed.speed() !== null)); };
  var modelMust = function () { return runIsNear() && (!begun() || runIsOver || line.stuck()); };   // end what is under way
  var modelOf = function (path, hash) {
    var wait = function () { return new Promise(function (ok) { setTimeout(ok, 500); }).then(function () { return modelOf(path, hash); }); }, ended = false;
    if (!modelMay()) return wait();
    modelOut = true;
    return anySeatFile(LOBBY ? filesFrom(LOBBY, location.origin, seats) : filesFrom(location.origin, null, seats), path, hash, realFetch, sha256hex, 10000, 30000, Infinity, Infinity, 0,
      function () { if (modelMust()) ended = true; return ended; }).then(function (got) {
      modelOut = false;
      if (!got && ended) { line.ended(); return wait(); }
      return got ? new Response(got.b, { status: 200, headers: { 'content-type': got.type || 'application/octet-stream' } }) : new Response('', { status: 503 });   // none of them has it (kanban #6901): the plain shape to the end
    });
  };
  var fromHoster = function (path, hash, url) {
    if (!W.unityInstance) return realFetch(path, { cache: 'force-cache' });
    if (/(^|\/)ServerData\//.test(url)) return modelOf(path, hash);
    // THE GAME IS UP: the seat the lobby loaded from first - the same one whoever hosts, so the browser keeps the world's files under one address and has them the next time
    // (kanban #6126) -, 3 s later or on its no this seat, then the round's other seats; only when none of them has the file, the rule of §25B.5
    var from = LOBBY ? filesFrom(LOBBY, location.origin, seats) : filesFrom(location.origin, null, seats);
    return anySeatFile(from, path, hash, realFetch, sha256hex, 3000, 30000, 60000).then(function (got) {
      if (!got) return moveOn(path);
      if (got.at !== from[0]) console.log('[hosted] a game file came from ' + got.at.replace(/^https?:\/\//, '') + ': the seat asked first was slow with it');
      return new Response(got.b, { status: 200, headers: { 'content-type': got.type || 'application/octet-stream' } });
    });
  };
  var moveOn = function (path, fetcher, still) {
    return C.handoffHosterFetch(path, { handoff: h, origin: location.origin, verify: verify, fetcher: fetcher || realFetch,
      assign: function (u) { if (still && !still()) return;
        // in the lobby's frame the lobby opens the next node: it hears a game only at the address it opened. When it has not done so within 5 s this page goes there itself
        if (lobby && backAt && !isUp && !isTold && !mayHaveBegun()) { var was = W.NB_HOSTED.state; tellBroken(); step('moved', {}); holdRun(); setTimeout(function () { if (still && !still()) { if (isLeaving()) W.NB_HOSTED.state = was; return; } away(u); }, 5000); return; }
        away(u); },
      onMove: function (m) { console.log('[hosted] the hoster did not answer (' + m.why + '): ' + (m.failover.ok ? 'to rank ' + m.failover.handoff.rank : m.failover.why)); } });
  };
  // THIS PAGE IS BEING LEFT (kanban #7561, a critic: the reads ended after location.assign, the old page handed over and drove 241 ticks, and the next one knew of none): until the next one is there
  // nothing is handed over, no session is offered and no run begins here. Held only for the 5 s the lobby is given, it goes on when the page stays after all
  var isLeaving = function () { return W.NB_HOSTED.state.step === 'moved'; };
  var staying = function () { return new Promise(function (ok) { (function look() { if (isLeaving()) setTimeout(look, 100); else ok(); })(); }); };
  // IN THE SAME STEP AS "moved" (kanban #7633, a model): the watch below looks every 250 ms, and a session that opened in between began its run and signed a first mark on the page that is left
  var holdRun = function () { var j = W.ARENA_JOIN; if (j) { j.state = 'joining'; j.held = true; } };
  var away = function (u) { W.ARENA_CHAIN = undefined; W.ARENA_ADVERT = undefined; step('moved', { to: u.replace(/#.*/, '') }); holdRun();
    // the run stops here first: what it signed after the copy would be missing at the next address (kanban #6126)
    var M = W.unityInstance && W.unityInstance.Module, n = M && (M.arenaRunNet || M.arenaNet); if (n && n.client && typeof n.client.leave === 'function') n.client.leave();
    go((u.indexOf('?') < 0 ? u.replace('#', (location.search || '') + '#') : u) + sentOf(sessionStorage, h.entry) + (keptBegun(sessionStorage, h.round) ? '&begun=1' : ''));   // the next hoster's page asks the same seat for the files
  };
  // CODE AND DATA COME IN PARTS (kanban #7566): the package has no whole ones. Unity asks for each by its own hash, and that ask is answered here. Every part is asked of the lobby's seat, where
  // the browser has it, then of the hoster, then of the round's other seats; one that was left for one part comes last for the next (seatFile). The data only in the format this device takes
  var BIG = FILES.whole || {}, bigWanted = [], bigAt = {}, bigGot = 0;
  var bigUrl = function (k) { if (!BIG[k]) return undefined; if (bigWanted.indexOf(BIG[k]) < 0) bigWanted.push(BIG[k]); return '/asset/' + BIG[k].hash; };
  var bigTotal = function () { var n = 0; Object.keys(FILES.partBytes || {}).forEach(function (hash) { if (bigWanted.some(function (w) { return w.from.some(function (f) { return f[0] === hash; }); })) n += FILES.partBytes[hash]; }); return n; };
  var lastSeats = [], slowLeft = false, hosterBad = false;
  // does another seat of the round answer now? `at` null: does any. Three are asked at most
  var othersAnswer = function (at) {
    return new Promise(function (done) {
      var ask = filesFrom(location.origin, null, seats).filter(function (x) { return x !== at; }).slice(0, 3), left = ask.length, ac = new AbortController(), t = setTimeout(function () { end(false); }, 4000);
      var end = function (yes) { clearTimeout(t); done(yes); ac.abort(); };
      if (!left) end(false);
      ask.forEach(function (x) {
        realFetch(x + '/hosting/ready?round=' + h.round + '&nonce=' + C.toHex(crypto.getRandomValues(new Uint8Array(32))), { cache: 'no-store', signal: ac.signal }).then(function (r) { return r.status < 500; }, function () { return false; })
          .then(function (yes) { left--; if (yes) end(true); else if (!left) end(false); });
      });
    });
  };
  var fromSeats = function (path, hash, size, from, came, alone) {
    return seatFile({ path: path, hash: hash, size: size, from: from, fetcher: realFetch, sha256hex: sha256hex, came: came, others: othersAnswer, quietMs: 15000, lineMs: 30000, slowMs: 10000, slowBps: 100000, crawlMs: 20000, crawlBps: 10000,
      // the framework (`alone`) shares the line with the parts: under 100 KB/s it is no slow seat yet
      mayLeave: function (at, why) { return alone ? why === 'crawl' : !slowLeft && from().slice(-1)[0] !== at; },
      left: function (at, why) { if (why === 'slow') slowLeft = true; if (lastSeats.indexOf(at) < 0) lastSeats.push(at); console.log('[hosted] ' + at.replace(/^https?:\/\//, '') + ' is left for the next seat: it does not give a file of the game, or too slowly'); },
      now: function () { return performance.now(); }, later: function (f, ms) { setTimeout(f, ms); }, every: function (f, ms) { return setInterval(f, ms); }, clear: function (t) { clearInterval(t); } });
  };
  var partOf = function (hash) {
    var here = 0, came = function (n) { bigGot += n - here; here = n; };
    return fromSeats('/asset/' + hash, hash, FILES.partBytes[hash], function () {
      var all = filesFrom(LOBBY || location.origin, location.origin, seats); return all.filter(function (x) { return lastSeats.indexOf(x) < 0; }).concat(all.filter(function (x) { return lastSeats.indexOf(x) >= 0; }));
    }, came).then(function (b) { W.NB_HOSTED.fetched[hash] = b.byteLength; return b; });
  };
  var bigFile = function (hash) {
    if (!bigAt[hash]) Object.assign(bigAt, gather(bigWanted.filter(function (w) { return !bigAt[w.hash]; }), partOf, sha256hex));
    var mine = bigAt[hash]; return mine.then(function (buf) { delete bigAt[hash]; return pouredOut(buf, 'application/octet-stream'); }, function (e) { delete bigAt[hash]; if (fails) fails(e && e.message ? e.message : String(e)); throw e; });
  };
  W.fetch = function (input, init) {
    var url = String((input && input.url) || input);
    var o = outsideOf(url, location.href, INSIDE);
    if (o) return answerOutside(o);
    var r = routeOf(url, location.href, FILES.paths);
    if (r === null) return realFetch(input, init);
    if (r.refused) { console.error('[hosted] refused: ' + r.refused); return Promise.reject(new Error(r.refused)); }
    if (bigWanted.some(function (w) { return w.hash === r.hash; })) return bigFile(r.hash);
    // THE FRAMEWORK RUNS FROM THIS ADDRESS ALONE, so no other seat can give it (kanban #7561, a critic: a silent hoster held it for good, and the loading screen with it): when this seat does not, after
    // 15 s of silence too, the page is opened at the next node, not loaded again here
    if (!W.unityInstance && r.asset === FILES.framework) return fromSeats(r.asset, r.hash, FILES.frameworkBytes, function () { return [location.origin]; }, function () {}, true).then(function (b) {
      W.NB_HOSTED.fetched[r.hash] = b.byteLength; return new Response(b, { status: 200, headers: { 'content-type': 'text/javascript' } });
    }).catch(function (e) { hosterBad = true; fails('its framework'); throw e; });
    return lobbyFirst(W.unityInstance ? null : LOBBY, r.asset, r.hash, realFetch, sha256hex).then(function (got) {
      if (got) { W.NB_HOSTED.fetched[r.hash] = got.b.byteLength; W.NB_HOSTED.fromLobby = (W.NB_HOSTED.fromLobby || 0) + 1;
        return new Response(got.b, { status: 200, headers: { 'content-type': got.type || 'application/octet-stream' } }); }
      return fromHoster(r.asset, r.hash, url).then(function (res) {
      if (!res.ok) throw new Error(r.asset + ': the hoster answered ' + res.status);
      return res.arrayBuffer().then(function (b) {
        return crypto.subtle.digest('SHA-256', b).then(function (dg) {
          if (hexOf(dg) !== r.hash) { W.NB_HOSTED.fetched[r.hash] = false; throw new Error(r.asset + ' is not the pinned file: its bytes hash to something else'); }
          W.NB_HOSTED.fetched[r.hash] = b.byteLength;
          return new Response(b, { status: 200, headers: { 'content-type': res.headers.get('content-type') || 'application/octet-stream' } });
        });
      });
    });
    });
  };
  // A SCRIPT OF THIS ORIGIN'S /asset/ CARRIES ITS INTEGRITY: the hash in its name is the sha256 the browser checks before it runs a byte
  (function () {
    var desc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
    Object.defineProperty(HTMLScriptElement.prototype, 'src', { configurable: true, enumerable: desc.enumerable, get: desc.get, set: function (v) {
      var r = routeOf(v, location.href, FILES.paths);
      if (r && r.hash) { this.integrity = integrityOf(r.hash); desc.set.call(this, r.asset); return; }
      desc.set.call(this, v);
    } });
  })();
  // UNITY'S LOADER RUNS ITS FRAMEWORK FROM A blob: URL, which the play policy does not allow (no blob: script): the framework's blob is
  // handed back as the framework's own /asset/ address - the script then loads that file by hash (integrity above), the bytes Unity fetched
  var realBlobUrl = URL.createObjectURL.bind(URL);
  W.NB_HOSTED.blobs = [];
  URL.createObjectURL = function (b) {
    var js = b && typeof b.size === 'number' && /javascript/.test(String(b.type));
    if (js) W.NB_HOSTED.blobs.push({ type: String(b.type), size: b.size });
    if (js && b.size === FILES.frameworkBytes) return location.origin + FILES.framework;
    return realBlobUrl(b);
  };
  var astc = (function () {
    try {
      var g = document.createElement('canvas').getContext('webgl2'); if (!g) return false;
      var ex = g.getSupportedExtensions() || []; var lose = g.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
      return ex.indexOf('WEBGL_compressed_texture_astc') >= 0 && !ex.some(function (e) { return /s3tc/i.test(e); });
    } catch (e) { return false; }
  })();
  var canvas = document.getElementById('canvas');
  var resize = function () { var r = Math.min(W.devicePixelRatio || 1, 2); canvas.width = Math.floor(W.innerWidth * r); canvas.height = Math.floor(W.innerHeight * r); };
  resize(); W.addEventListener('resize', resize);
  // a reload after the run's end plays nothing: no game is loaded for it (kanban #6063)
  var ended0 = reloaded ? keptOver(sessionStorage, h.round) : null;
  // THE CORE BEFORE THE PROGRAM (kanban #7581, live 2026-12-24, round f692e542, v15: Unity was up 5 s before the round was read, asked for its core, which it does once, got none, and stood
  // still for the whole round without a word). It is this client's own file, so it waits for no seat; whether the round runs it is still asked below, before anything is handed over
  W.BLWP = W.NEXTBLOCK_CORE; if (W.ARENA_PRICES && W.BLWP) W.ARENA_PRICES.wrap(W.BLWP);
  // `handed`: everything the game reads from this page is in place, the chain last (below) - the order of every run that went well
  var handedOver, isHanded = false, handedLine = null, handedSaid = '', waits = 0, handed = new Promise(function (ok) { handedOver = function () { isHanded = true; ok(); }; });
  var unity = ended0 ? new Promise(function () {}) : createUnityInstance(canvas, {
    preRun: [heldUntil(handed)],
    monitorRunDependencies: function (left) { var last = left === 1 && waits > 1; waits = left; if (last && !isHanded && W.NB_HOSTED.state.step === 'reading') say('Next Block is loaded · waiting for the round\'s nodes …'); },
    errorHandler: function (message, filename, lineno) { console.error('[hosted] uncaught error (logged, not alerted): ' + message + (filename ? ' at ' + filename + ':' + lineno : '')); return true; },
    codeUrl: bigUrl('code'), dataUrl: bigUrl(astc ? 'dataAstc' : 'data'), frameworkUrl: FILES.framework,
    streamingAssetsUrl: astc ? 'StreamingAssets-astc' : 'StreamingAssets',
    devicePixelRatio: Math.min(W.devicePixelRatio || 1, 2), showBanner: function (m, kind) { console[kind === 'error' ? 'error' : 'log']('[hosted] Unity: ' + m); if (kind === 'error' && fails) fails(String(m).split('!')[0]); },
    companyName: FILES.product.company, productName: FILES.product.name, productVersion: FILES.product.version,
  }, function (p) { if (!W.unityInstance && W.NB_HOSTED.state.step !== 'stopped') say('Hosted by node ' + h.hoster.slice(0, 8) + ' at ' + location.host + ' · loading ' + Math.round(p * 100) + ' %'); })
    .then(function (inst) { W.unityInstance = inst; W.ARENA_UNITY_UP_AT = Date.now(); canvas.focus(); console.log('[hosted] Unity is up (' + (astc ? 'astc' : 'dxt') + ')'); if (handedLine && W.NB_HOSTED.state.step === 'handed') say(handedSaid = handedLine()); return inst; });
  // the program's own no (no WebGL, no WebAssembly) is the end; a file that did not come is loaded again by the guard below. Unity's loader itself only writes that to the console and waits for good
  var failed = '', fails = function (why) { if (failed || W.unityInstance) return; failed = why; say('A part of the game did not come (' + why + ')', true); };
  unity.catch(function (e) { stop('the game did not load: ' + (e && e.message ? e.message : e)); });

  // THE SCREEN, looked at ten times a second: loading by the bytes that came, the last tenth while the program starts
  var counted = false, runIsOver = false; if (ended0) word = { title: 'Your run is over.', text: 'It is being made safe with the round\'s nodes. Keep this page open.', calm: true };
  var paint = function () {
    var up = !!W.unityInstance, total = bigTotal(), done = total ? Math.min(1, bigGot / total) : 0, start = W.ARENA_ROUND ? Number(W.ARENA_ROUND.startTimeMs) : NaN;
    var v = waitView({ word: word, over: runIsOver, begun: begun(), up: up, handed: isHanded, resume: !!W.ARENA_RESUME, startMs: start, now: Date.now(), counted: counted });
    if (v && up && isHanded && start > Date.now()) counted = true;
    draw(v, up ? 1 : 0.03 + 0.87 * done, !total ? '' : done < 1 ? (bigGot / 1e6).toFixed(1) + ' of ' + (total / 1e6).toFixed(1) + ' MB' : isHanded ? 'Starting the game …' : readsSaid ? 'The nodes answer slowly. They are asked again …' : 'The game is here. Asking the nodes for your round …');
  };
  paint(); setInterval(paint, 100);

  // 4. THE ROUND, THE CHAIN PROOF AND THE ENTRY, FROM THE COMMITTEE
  var pkcs8 = C.fromHex(h.session);
  var sessionKey = crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, true, ['sign']);
  var pub = sessionKey
    .then(function (k) { return crypto.subtle.exportKey('jwk', k); })
    .then(function (j) { var b = atob(j.x.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (j.x.length % 4)) % 4)); return Uint8Array.from(b, function (c) { return c.charCodeAt(0); }); })
    // both slots as soon as the key is read, so a reload while the round is still being read finds them (the storage refused: said below)
    .then(function (raw) { try { sessionStorage.setItem('arena.session.key.' + h.round, JSON.stringify({ pkcs8: h.session, raw: C.toHex(raw) })); keepHandoff(sessionStorage, h); } catch (e) { /* below */ } return raw; });
  // EVERY SEAT AT ONCE (kanban #6050): asked one after another, a hoster that is gone cost 6 s here and 8 s at the census - of the 25 s a run may
  // fall behind the round's clock. The first answer that is the handoff's entry (its id) stands; another one is kept, to be refused by name if none comes
  var otherEntry = null, heard = {}, hearing = function (what, ask) { return ask.then(function (r) { heard[what] = true; return r; }); };
  var entryOf = function (ms) {
    return new Promise(function (done) {
      var left = seats.length;
      if (!left) { done(null); return; }
      seats.forEach(function (at) {
        hearing('entry', realFetch(at + '/entry?id=' + h.entry, { signal: AbortSignal.timeout(ms) }))
          .then(function (r) { return r.ok ? r.arrayBuffer().then(function (b) { return C.decodeEntryContract(new Uint8Array(b)); }) : null; })
          .then(function (e) { if (e && C.toHex(C.entryId(e)) === h.entry) done(e); else if (e) otherEntry = e; })
          .catch(function () { /* that seat says nothing */ })
          .then(function () { if (--left === 0) done(null); });
      });
    });
  };
  // HOW FAR THE RUN IS AT EVERY SEAT (runBegunOf): asked at once, now and until enough of them answered. A seat that is gone is not waited for once the
  // needed ones were heard and 700 ms passed
  // THE READ IS THE PLAYER'S OWN, SIGNED (kanban #6050, first devnet round of v15 2026-12-21: 217 answers, all 403): while a shared-world round runs, a seat
  // says how far an entry is only to that entry's session key (server.js inputsReadRefusal, #4093). Asked unsigned, "0 of 5 answered" for ever: no
  // session, and the stake forfeit at the start door. The words are inputs-read.js's; one signature serves a whole ask, a new one is made each time
  var askSigned = function () {
    return Promise.all([sessionKey, pub, seatTime.ready]).then(function (k) {
      var at = Date.now(), words = new TextEncoder().encode('ARENA/v1/InputsRead:' + h.round + ':' + h.entry + ':' + at);
      return crypto.subtle.digest('SHA-256', words).then(function (d) { return crypto.subtle.sign({ name: 'Ed25519' }, k[0], d); })
        .then(function (sig) { return { 'x-arena-inputs-read': C.toHex(k[1]) + ':' + at + ':' + C.toHex(new Uint8Array(sig)) }; });
    }).catch(function () { return {}; });
  };
  var firstDoor = {}, doors = [];
  h.committee.forEach(function (c) { var o = httpOf(c && c.endpoint); if (!o || doors.some(function (x) { return x.at === o; })) return; doors.push({ node: c.node, at: o, first: !firstDoor[c.node] }); firstDoor[c.node] = true; });
  var askRun = function (receipts) {
    return askSigned().then(function (signed) { return new Promise(function (done) {
      var said = doors.map(function (x) { return Object.assign({ ticks: null }, x); }), left = said.length, soon = null;
      var end = function () { clearTimeout(soon); done(runBegunOf(said, receipts)); };
      if (!left) { end(); return; }
      said.forEach(function (x) {
        realFetch(x.at + '/transcript?round=' + h.round + '&entry=' + h.entry, { headers: signed, signal: AbortSignal.timeout(6000), cache: 'no-store' }).then(function (r) {
          var n = r.ok ? r.headers.get('x-ticks') : null; if (r.body && r.body.cancel) r.body.cancel().catch(function () {});
          if (n !== null && /^\d+$/.test(n)) x.ticks = Number(n);
        }).catch(function () { /* no answer */ }).then(function () {
          if (--left === 0) end(); else if (!soon && runBegunOf(said, receipts).known) soon = setTimeout(end, 700);
        });
      });
    }); });
  };
  var runState = function (receipts) {
    return askRun(receipts).then(function (run) {
      if (run.known) return run;
      runHeard = run.heard + ' of ' + run.need;
      if (Date.now() >= askedUntil()) throw new Error('too few of the round\'s nodes answered to say whether your run had begun (' + runHeard + ')' + (mayHaveBegun() ? ', and the round is over' : ''));
      say('Asking the round\'s nodes how far your run is: ' + runHeard + ' answered … it goes on as soon as they do');
      return new Promise(function (r) { setTimeout(r, 1000); }).then(function () { return runState(receipts); });
    });
  };
  // so long the library goes on asking for the chain (headers.js, kanban #7601); a run that is on wants none beside it
  setInterval(function () { if (readRound && typeof C.headersWantedUntil === 'function') C.headersWantedUntil(begun() ? 0 : askedUntil()); }, 500);
  // AFTER THE START IS CLOSED THE TRUTH IS SAID BEFORE THE HAND-OVER TOO (kanban #7561, a critic: three silent seats of seven, and the loading screen stood to the round's end). No run to take back:
  // askedUntil ends it. With one: he is told what counts, and it goes on when they answer
  var runHeard = '', awayWord = null;
  setInterval(function () {
    var away = W.NB_HOSTED.state.step === 'reading' && !ended0 && timeKnown && mayHaveBegun() && Date.now() >= startShut();
    if (away) { word = awayWord = { title: 'Your run is not back yet.', text: 'Too few of the round\'s nodes answer' + (runHeard ? ' (' + runHeard + ')' : '') + '. It goes on as soon as they do; until then it counts only as far as five of them hold it.', back: true }; tellStopped(); }
    else if (awayWord && word === awayWord) word = awayWord = null;
  }, 250);
  // THE CORE CAUGHT UP AS THE SEATS REPLAY IT (kanban #6050). The bridge's catch-up steps the round's core through the transcript - but this page's
  // prices.js holds every sample and tape the game hands the core, and so held the transcript's own: the core stood in another state than the one its
  // marks came from. They go through here. And a late joiner's run is the round's less the ticks before it (the bridge says so for a new run only), so
  // that its core ends when the seats' does; a run nobody holds a tick of stands at its join tick, not at 0
  if (typeof C.catchUpCore === 'function') {
    var catchUp = C.catchUpCore;
    C.catchUpCore = function (core, st, transcript) {
      var P = W.ARENA_PRICES, was = P ? [P.active, P.heard] : null, join = W.ARENA_ENTRY && Number.isInteger(W.ARENA_ENTRY.joinTick) ? W.ARENA_ENTRY.joinTick : 0;
      if (st && join > 0 && W.ARENA_ROUND && Number.isInteger(W.ARENA_ROUND.blockTicks)) st.runTicks = C.runTicksForEntry(join, W.ARENA_ROUND.blockTicks);
      if (P) { P.active = false; P.heard = true; }
      try { var at = catchUp(core, st, transcript); return transcript.batches.length ? at : join; } finally { if (P) { P.active = was[0]; P.heard = was[1]; } }
    };
  }
  // THE COMMITTEE'S BONDS AS THE ROUND'S CENSUS CARRIES THEM (§5A.6: every bond with its merkle branch), each a bond provider the bridge's
  // discovery proves into the agreed chain - the handoff's committee in rank order, three at most. A seat's own /bond is only its own bond
  // and some seats serve none; the census holds every member's. Nothing is taken on a seat's word: the proof is checked against the chain.
  // THE SEATS THAT ANSWERED FIRST (kanban #6050): the first proven bond is the session's home seat, and a bond is proven without its seat - rank 1's,
  // gone, was the home seat of every session after it
  var bondsOfCommittee = function (run) {
    var from = inOrderOf(seats, run.at), ranked = h.committee.map(function (c, i) { return [c, i]; })
      .sort(function (a, b) { return run.order.indexOf(a[0].node) - run.order.indexOf(b[0].node) || a[1] - b[1]; }).map(function (x) { return x[0]; });
    return askBeside(from, function (at, heard, signal) {
      var stop = new AbortController(), late = setTimeout(function () { stop.abort(); }, 8000); signal.addEventListener('abort', function () { stop.abort(); });
      return realFetch(at + '/census?round=' + h.round, { signal: stop.signal })
        .then(function (r) { return r.ok ? jsonHeard(r, heard) : null; }).then(function (j) { return j && Array.isArray(j.entries) ? j : null; }).finally(function () { clearTimeout(late); });
    }, 1000).then(function (j) {
      // each named by its member's own address: the bridge counts one provider per source - one per seat and per address (kanban #4708)
      var keyOf = function (e) { var a = C.advertInTransaction(C.fromHex(String(e.transaction))); return a && a.nodePubkey ? C.toHex(a.nodePubkey) : null; };
      return bondEntriesOf((j && j.entries) || [], ranked, keyOf, 5).map(function (x) {
        var b = C.bondProvider(x.at + '/bond', { body: bondBodyOf(x.entry) }); b.nbNode = String(ranked[x.rank] && ranked[x.rank].node || '').toLowerCase();
        return b;
      });
    });
  };
  // which node answers at an address: what it says, and whether it signs for it over a nonce of this page (GET /identity, as for the clock)
  var whoAnswers = function (at) {
    var nonce = crypto.getRandomValues(new Uint8Array(32)), url = at + '/identity';
    return realFetch(url + '?nonce=' + C.toHex(nonce) + '&url=' + encodeURIComponent(url), { cache: 'no-store', signal: AbortSignal.timeout(6000) }).then(function (r) { return r.ok ? r.json() : null; }).then(function (a) {
      if (!a || !a.node) return null;
      var signed = null; try { signed = C.verifyIdentityAt(a, { nonce: nonce, url: url, nowS: a.time, verify: verify }); } catch (e) { signed = null; }
      return { node: String(a.node), proven: !!signed && signed === String(a.node).toLowerCase() };
    });
  };
  // THE RUN MADE SAFE WITH THE ROUND'S NODES (§13A "Client duty"), then back to the login page the handoff named; a reload in between goes on with it (kanban #6063)
  var FIRST_LATE = 'Your first mark reached too few nodes in time: your run may not count.';
  var ranHere = null;   // the client that played the run in this tab; none after a reload
  var secureRun = function (word, finalTick) {
    var back = function (why) { step('back', { why: why }); leave(); };
    var safe = function () { asking = false; forgetHandoff(sessionStorage, h.round); forgetOver(sessionStorage, h.round); };
    if (!finalTick || !C.secureTranscript) { safe(); say('Run over (' + word + '). Back to your login page in a moment.'); setTimeout(function () { back('no final tick to secure'); }, 8000); return; }
    var tries = 0, again = function (why) {
      if (++tries < 40) { setTimeout(secure, 3000); return; }
      // SAID, NOT SWALLOWED (kanban #6063): the player used to be taken back to the lobby without a word that too few nodes hold his run
      // AS THE WARNING IN THE RUN SAID IT (kanban #7645, live round 4a7da5e1): not one mark was ever carried by five seats, so nothing counts "as far as they do" yet. The lobby shows the verdict once it is there
      var none = !!(ranHere && ranHere.head && ranHere.head.length && Array.from(ranHere.head).every(function (x) { return x === 0; }));
      say('Run over (' + word + '). ' + (none ? FIRST_LATE + ' The nodes decide after the round.' : 'Too few of the round\'s nodes hold your whole run, so it may be counted only as far as they do.') + ' Back to your login page …', true);
      setTimeout(function () { back('not secured: ' + why); }, 10000);
    };
    var secure = function () {
      C.secureTranscript({ roundId: C.fromHex(h.round), entryId: C.fromHex(h.entry), nodes: seats, finalTick: finalTick, finalMark: finalMarkOf(ranHere, word, finalTick, h.committee, verify),
        // signed too (#4093): unsigned, every seat said 403 until the round's end and a safe run read "0 of 5 nodes hold all of it" for up to 75 s
        fetcher: function (u, init) { return askSigned().then(function (signed) { return realFetch(u, Object.assign({}, init, { headers: signed })); }); } }).then(function (got) {
        // NODES, NOT ADDRESSES (kanban #7590)
        return nodesHolding(got && got.holders, h.committee, whoAnswers).then(function (nodes) { return got && Object.assign({}, got, { nodes: nodes, safe: got.safe && nodes.length >= got.need, marked: got.safe && nodes.length < got.need ? null : got.marked }); });
      }).then(function (got) {
        W.NB_HOSTED.secured = got;
        if (got && got.safe) { safe(); say('Run over (' + word + '). Your run is safe: ' + got.nodes.length + ' of the round\'s nodes hold all of it. Back to your login page …'); setTimeout(function () { back('safe'); }, 3000); return; }
        // every tick is there and the final mark is not yet: said as that, not as "5 of 5 nodes hold all of it"
        say('Run over (' + word + '). Securing your run: ' + (got ? (Number.isInteger(got.marked) ? got.marked : got.nodes.length) + ' of ' + got.need : '0') + (got && Number.isInteger(got.marked) ? ' nodes have signed for its end' : ' nodes hold all of it') + ' … keep this tab open');
        again(got && got.why);
      }, function (e) { again(e.message); });
    };
    secure();
  };
  if (ended0) { asking = true; step('over', { word: ended0.word, finalTick: ended0.finalTick, reloaded: true }); console.log('[hosted] this tab was reloaded after its run ended: the run is made safe, nothing is played'); tellStopped(); secureRun(ended0.word, ended0.finalTick); return; }
  // THE PAGE LOADED AGAIN, at this hoster or, when it is gone, at the next one (startOver); the hand-over is kept for it as long as the round runs. `end(why)`: nobody stands until `untilMs`.
  // `still()`: whether it is still needed, asked before the hoster is, and again in the moment of the reload and of the change of node (kanban #7561, a critic: the hoster took 2.8 s to answer,
  // the session had opened meanwhile, and a truck that drove was loaded again); once it is not, `spared()` is called, and nothing is done
  var loadAgain = function (untilMs, end, still, spared) {
    var over = false, needed = function () { if (over) return false; if (!still || still()) return true; over = true; if (spared) spared(); return false; };
    startOver({ everyMs: 1500, open: function () { return Date.now() < untilMs; }, moved: function () { return over || W.NB_HOSTED.state.step === 'moved'; }, reload: function () { if (needed()) go(null); },
      ask: function () { if (!needed()) return Promise.resolve(null); return moveOn('/hosting/ready?round=' + h.round + '&nonce=' + C.toHex(crypto.getRandomValues(new Uint8Array(32))),
        // a hoster that answers but does not give the framework counts as gone, once: when no other node stands it is loaded again here
        function (u, init) { if (hosterBad && u.indexOf(location.origin + '/hosting/ready') === 0) { hosterBad = false; return Promise.reject(new Error('it does not give the game\'s framework')); } return realFetch(u, Object.assign({}, init, { cache: 'no-store' })); }, needed); }, end: end });
  };
  // THE GUARD OF THE START AND OF THE RUN (startGuard), from the hand-over on
  var guardSlot = 'arena.handoff.guard.' + h.round, frames = 0, guarded = null;
  (function next() { frames++; if (W.requestAnimationFrame) W.requestAnimationFrame(next); })();
  var watchStart = function (round, entry, ticks) {
    var net = function () { var M = W.unityInstance && W.unityInstance.Module; return M && (M.arenaRunNet || M.arenaNet); }, resume = function () { return !!W.ARENA_RESUME; };
    var door = startDoorOf(round, entry.joinTick, resume() ? ticks : null), sats = Math.ceil(Number(entry.stakeMsat || 0) / 1000), own = false;
    var stake = sats ? 'your stake of ' + sats.toLocaleString('en-US') + ' sat does not come back.' : 'it was free, so you lose nothing.';
    var rule = resume() ? 'Your run then counts only as far as five of the round\'s nodes hold it.' : 'The round\'s nodes then count your entry as given up: ' + stake;
    var WORDS = {
      runs: null, waits: null,
      again: { title: 'The game did not start. It is loaded again …', text: 'You are still in the round. You do not have to do anything.' },
      open: { title: 'The game could not start.' },
      lost: resume() ? { title: 'Your run could not go on here.', back: true, text: 'It counts only as far as five of the round\'s nodes hold it.' }
        : { title: 'Your run did not start in time.', back: true, text: 'The round\'s nodes count an entry without a start as given up: ' + stake },
    };
    var LINES = { few: 'Too few nodes are answering, your run may not count', waits: 'Your round has started. Your run waits for an answer of the round\'s nodes …', late: 'This run began late: your run may not count. Drive on, the nodes decide after the round.',
      firstLate: FIRST_LATE + ' Drive on, the nodes decide after the round.',
      voided: 'The round\'s nodes have voided this entry, ' + (sats ? 'your stake of ' + sats.toLocaleString('en-US') + ' sat comes back.' : 'it was free, so you lose nothing.'),
      still: 'The game stands still. Load this page again: your run goes on from where the round\'s nodes hold it.' };
    guarded = startGuard({ everyMs: 250, now: function () { return Date.now(); }, start: function () { return Number(round.startTimeMs); }, door: function () { return door; }, frames: function () { return frames; },
      handed: function () { return W.NB_HOSTED.state.step === 'handed'; }, over: function () { var n = net(); return runIsOver || !!(n && n.client && typeof n.client.runOver === 'function' && n.client.runOver()); },
      begun: begun, resume: resume, seen: function () { var n = net(); return n ? n.seen : -1; }, isUp: function () { return !!W.unityInstance; }, failed: function () { return failed; },
      core: function () { return !!W.unityInstance.Module.arenaCore; }, session: function () { return !!net(); },
      tries: guardTries, forget: function () { try { sessionStorage.removeItem(guardSlot); } catch (e) { /* none */ } },
      began: function () { keepBegun(sessionStorage, h.round); }, up: tellUp, broken: tellBroken, stopped: tellStopped, carried: function () { var n = net(), c = n && n.client; return c && c.head ? C.toHex(c.head) : null; },
      // voided: as many seats say so as settle a round; one seat's word brings no stake back
      firstLate: function () { var n = net(), c = n && n.client; if (!c || typeof c.firstMarkTooLate !== 'function' || !c.firstMarkTooLate()) return null;
        var said = [c.base].concat(c.peers || []).filter(function (b) { var f = typeof c.markFeed === 'function' && c.markFeed(b); return f && f.out && /ENTRY_VOID/.test(String(f.out.why)); }).length;
        return said >= (C.sharesNeededFor ? C.sharesNeededFor(round) : 5) ? 'voided' : 'firstLate'; },
      say: function (s, left) {
        var counts = s === 'open' && word && word.title === WORDS.open.title;
        word = s === 'open' ? { title: WORDS.open.title, text: 'Load this page again yourself: it can still start in the next ' + clock(left) + '. ' + rule } : WORDS[s] || null; paint();
        if (counts) return;   // only its time went on
        if (LINES[s]) { say(LINES[s], s !== 'waits'); own = true; } else if (own || word) { own = !!word; say(word ? word.title : handedSaid = handedLine(), !!word); }
      },
      again: function (why, not) {
        var n = 3; try { n = (Number(sessionStorage.getItem(guardSlot)) || 0) + 1; sessionStorage.setItem(guardSlot, String(n)); } catch (e) { /* not kept: not loaded again without end */ }
        console.error('[hosted] ' + why + ': loaded again (' + n + ' of 2)');
        loadAgain(door - GUARD_LOAD_MS, function (e) { console.error('[hosted] not loaded again: ' + e); not(); },
          function () { return !(W.unityInstance && W.unityInstance.Module.arenaCore && net()); }, function () { console.log('[hosted] the game is there after all: not loaded again'); not(); });
      } });
  };
  setInterval(function () { if (guarded) guarded(); }, 250);
  step('reading');
  // THE GAME, THE ROUND AND THE ENTRY ARE ASKED FOR UNTIL THE SEATS CLOSE THE START (kanban #7561, askUntil): each try has 6, then 12, then 20 s. The end is not known before the round is read:
  // until then five minutes, longer than from any entry to its start. Where there may be a run to take back: asked as long as the round runs
  // Judged by the seats' time, not the device's (kanban #6083): nothing is too late before that is there; how long ago the page was loaded goes by the count nothing sets
  var read0 = performance.now(), sinceRead = function () { return performance.now() - read0; }, timeKnown = false; seatTime.ready.then(function () { timeKnown = true; });
  var readRound = null, readEntry = null, guardTries = function () { try { return Number(sessionStorage.getItem(guardSlot)) || 0; } catch (e) { return 2; } };
  // a run there may be to take back: this tab says so (keepBegun, sentOf); or the address was first opened after the round's start, as the lobby does when a node dies in mid-run, a reload before the first
  // tick here changing nothing about that (kanban #7561, a critic: it was then taken for no run, and the reads ended after 250 ms); or the page was loaded when the start was closed already
  var loadedFor = Date.now() - openedAt(sessionStorage, h.round, !reloaded, Date.now());
  var mayHaveBegun = function () {
    if (keptBegun(sessionStorage, h.round) || sentOf(sessionStorage, h.entry)) return true;
    // the bridge is past its wait for the start (kanban #7633): the first tick is a moment away, and the guard sees it up to 250 ms later
    var M = W.unityInstance && W.unityInstance.Module, n = M && (M.arenaRunNet || M.arenaNet); if (n && (n.inWorld || n.resuming)) return true;
    var loaded = Date.now() - sinceRead(); return timeKnown && !!readRound && (loaded - loadedFor >= Number(readRound.startTimeMs) || loaded >= startShut());
  };
  var startShut = function () { return readRound ? startDoorOf(readRound, readEntry && readEntry.joinTick, null) : NaN; };
  var askedUntil = function () { var end = readRound && C.roundEndMs ? Number(C.roundEndMs(readRound)) : Date.now() + 300000 - sinceRead(), shut = startShut(); return !timeKnown ? Infinity : !(shut > 0) || mayHaveBegun() ? end : shut; };
  var reading = function (ask) { return askUntil(function (n) { return ask([6000, 12000][n] || 20000); }, { everyMs: 6000, now: function () { return Date.now(); }, later: function (f, ms) { setTimeout(f, ms); }, until: askedUntil }); };
  // THE ROUND'S GAME AS ITS SEATS SERVE IT, held as the login page holds a manifest (games.js fetchGames: its developer's signature checked):
  // a 2.0 game's round facts - one world for all (Next Block) - are its manifest's, and the bridge's world seed reads them from there
  var gamesRead = reading(function (ms) { return C.fetchGames({ nodes: seats, answerMs: ms, fetcher: function (u, init) { return hearing('games', realFetch(u, init)); } }).then(function (g) {
    if (!(g && g.games || []).some(function (x) { return x.id === h.game; })) throw new Error('no seat of the round serves the game the handoff names, signed by its developer');
    return true;
  }); });
  // read beside it, not behind it: its bytes are held to the round's id, and it says how long there is
  var roundRead = reading(function () { return C.joinFromQuery(joinSearchOf(h)).then(function (x) { heard.round = true; if (x && x.round && C.toHex(C.roundId(x.round)) === h.round) readRound = x.round; return x; }); });
  var entryRead = reading(entryOf).then(function (e) { return (readEntry = e); }, function (e) { if (otherEntry) return otherEntry; throw e; });
  var isRead = false, readsSaid = false; Promise.all([gamesRead, roundRead, entryRead]).then(function () { isRead = true; }, function () { /* said below */ });
  // THE PAGE LOADED AGAIN IS THE LAST TRY, once, and only where one of the three has had no answer at all: a slow answer that is on its way would be lost with the page. 8 s before the start is
  // closed; with not even the round read, after 30 s
  var readsWatch = setInterval(function () {
    if (isRead || W.NB_HOSTED.state.step !== 'reading') { clearInterval(readsWatch); return; }
    var now = Date.now(), shut = startShut(), left = shut - now;
    if (sinceRead() > 6000 && !readsSaid) { readsSaid = true; console.log('[hosted] the nodes answer slowly: asked again'); }
    if (!timeKnown || mayHaveBegun() || guardTries() || (heard.games && heard.round && heard.entry)) return;
    if (shut > 0 ? left > GUARD_LOAD_MS || left < GUARD_LOAD_MS - 2000 : sinceRead() < 30000) return;
    clearInterval(readsWatch); var kept = false; try { sessionStorage.setItem(guardSlot, '1'); kept = guardTries() === 1; } catch (e) { /* not kept: not loaded again */ }
    if (kept) { console.error('[hosted] no answer at all to one of the reads: the page is loaded again, once'); loadAgain(shut > 0 ? shut - GUARD_LOAD_MS + 2000 : now + 10000, function () { /* asked on here */ }, function () { return !isRead; }); }
  }, 250);
  Promise.all([pub, Promise.all([gamesRead, roundRead]).then(function (x) { return x[1]; }), entryRead, alone, seatTime.ready]).then(function (got) {
    var raw = got[0], named = got[1], entry = got[2], pubHex = C.toHex(raw);
    if (!named || C.toHex(C.roundId(named.round)) !== h.round) throw new Error('the committee did not hand over the round the handoff names');
    var bad = entryRefusal(entry, h, pubHex, C);
    if (bad) throw new Error(bad);
    var seated = seatedAs(named.round, h, C); if (seated.why) console.warn('[hosted] the round as ' + named.from + ' gave it: ' + seated.why + ' - the handoff\'s committee is taken');
    var round = seated.round, core = C.roundCoreHex ? C.roundCoreHex(round) : C.toHex(round.simCoreHash);
    if (core !== FILES.core) throw new Error('that round runs core ' + core.slice(0, 16) + ', and this client carries ' + FILES.core.slice(0, 16));
    // THE SESSION KEY WHERE THE BRIDGE KEEPS A ROUND'S KEY (arena.jslib sessionKeyFor: "kept from before the reload")
    try { sessionStorage.setItem('arena.session.key.' + h.round, JSON.stringify({ pkcs8: h.session, raw: pubHex })); } catch (e) { throw new Error('this tab keeps no session storage, so the bridge cannot take the session key'); }
    var endMs = C.roundEndMs ? Number(C.roundEndMs(round)) : h.expires;
    if (Date.now() >= (reloaded ? endMs : Math.max(endMs, h.expires))) { forgetHandoff(sessionStorage, h.round); throw new Error('the round is over'); }
    // 5. WHAT THE LOGIN PAGE USED TO HAND UNITY IN-PAGE
    W.ARENA_ROUND_CORE = core;   // the core itself is in place since before the program was loaded (kanban #7581)
    // THE COMMITTEE'S PRICE (prices.js): read from the round's seats from now on, applied to the round's core at its ticks (kanban #4009)
    if (W.ARENA_PRICES) { W.ARENA_PRICES.watch(h.round, named.nodes && named.nodes.length ? named.nodes : seats); }
    W.ARENA_ROUND = round; W.ARENA_GIVEN_ROUND = h.round; W.ARENA_NODES = named.nodes; W.ARENA_ITEM_UNLOCKS = [];
    W.ARENA_ENTRY = entry; W.ARENA_ENTRY_ROUND = h.round;
    var join = W.ARENA_JOIN = Object.assign(joinAt(Date.now(), round, entry.stakeMsat), { round: h.round });
    var tick = setInterval(function () {
      if (isLeaving()) { holdRun(); return; }
      var j = joinAt(Date.now(), round, entry.stakeMsat);
      if (j.held || join.held) { join.state = join.state === 'refused' ? 'refused' : j.state; join.held = j.held; join.stage = j.stage; }
      if (handedSaid && sayEl && sayEl.textContent === handedSaid) sayEl.textContent = handedSaid = handedLine();   // its countdown goes on; another word said meanwhile stays
      if (!j.held && begun()) clearInterval(tick);   // looked at until then: the seats' time may still come and put the start ahead again (kanban #6901)
    }, 250);
    W.ARENA_LOBBY_VIEW = function () { return lobbyOf({ state: join.state, why: String(join.why || ''), stage: String(join.stage || ''), round: h.round, kindKnown: true,
      free: join.free, stakeSats: join.stakeSats, next: true }, h, seats); };
    W.ARENA_LOBBY_ACT = { join: function () { return true; }, keyBackup: function () {}, editName: function () { return 'your name is set on the login page'; } };
    W.ARENA_ENTRY_REFUSED = function (why) {
      // THE SEAT DIED UNDER THE SESSION'S OPENING (kanban #6074): nothing of the run went out yet, and what the seats hold is asked again after the load - so this page,
      // or the next hoster's when this one is gone too, starts over with the same handoff. Three times at most
      var slot = 'arena.handoff.again.' + h.round, n = 0; try { n = Number(sessionStorage.getItem(slot)) || 0; } catch (e) { n = 3; }
      if (seatGone(why) && !over && n < 3 && Date.now() < endMs) {
        try { sessionStorage.setItem(slot, String(n + 1)); } catch (e) { /* counted in this load only */ }
        join.stage = 'a node of the round went away, asking the next one'; say('A node of the round went away: going on with the next one …'); step('again', { why: String(why) });
        loadAgain(endMs, function (e) { join.state = 'refused'; join.why = String(why); stop('the round\'s nodes went away: ' + e); });
        return;
      }
      join.state = 'refused'; join.why = String(why); stop('the seats refused the session: ' + why);
    };
    // THE RUN'S END (said more than once - the core's word, then the session's close): no second session on this entry - the chain is let go,
    // as the page let it go (a new session would sign a second world from tick 0: equivocation) - the run made safe with the round's nodes
    // (§13A "Client duty": its transcript held to its last tick by as many as settle the round), then back to the login page the handoff
    // named, which reads the result from the committee (§25B.4 "the way back")
    var over = null;
    W.ARENA_RUN_OVER = function (word, ended) {
      W.ARENA_CHAIN = undefined; W.ARENA_ADVERT = undefined;
      if (over) return;
      var M = W.unityInstance && W.unityInstance.Module, n = M && (M.arenaRunNet || M.arenaNet);
      var finalTick = runTicksOf(n && n.client);   // the run's ticks as the seats count them (kanban #6013), not the round's tick
      runIsOver = true;
      over = { word: String(word || ''), finalTick: finalTick }; ranHere = n && n.client || null;
      step('over', { word: over.word, entry: ended && ended.entryHex, finalTick: finalTick });
      if (finalTick) keepOver(sessionStorage, h.round, over);
      secureRun(over.word, finalTick);
    };
    // A RUN ALREADY BEGUN (a reload, or the next rank after the hoster went): resumed from the seats' transcript, as the page did
    // - said by the round's seats together, never by one (runBegunOf); too few of them heard, they are asked again: nothing begins meanwhile
    return runState(C.sharesNeededFor ? C.sharesNeededFor(round) : 5).then(function (run) {
        var ticks = run.ticks;
        if (begunHere(run, sentOf(sessionStorage, h.entry))) { W.ARENA_RESUME = { roundIdHex: h.round, entryIdHex: h.entry, closeMs: Number(round.entryCloseMs) || 0, caughtUp: false }; console.log('[hosted] the run began before this load: resumed from the seats (' + ticks + ' ticks held, ' + run.heard + ' nodes heard)'); }
        // the furthest first: the library goes on from the first longer chain it reads, home seat, then this list
        W.ARENA_NODES = inOrderOf(named.nodes, run.at);
        return bondsOfCommittee(run).then(function (bonds) { return staying().then(function () { return bonds; }); }).then(function (bonds) {
        // THE CHAIN LAST: it is what tells the bridge there is a session to open (arena.jslib arenaDiscovery)
        W.ARENA_ADVERT = named.advert; W.ARENA_CHAIN = { headers: named.chain.headers, bonds: bonds.length ? bonds : named.chain.bonds };
        console.log('[hosted] the committee\'s bonds from the round\'s census: ' + bonds.length + (bonds.length ? '' : ' (the seats\' own /bond, as the page reads them)'));
        asking = true;
        step('handed', { ticks: ticks, start: Number(round.startTimeMs) });
        handedLine = function () { return 'Hosted by node ' + h.hoster.slice(0, 8) + ' at ' + location.host + ' · ' + (join.held ? join.stage : 'playing'); };
        say(handedSaid = handedLine()); watchStart(round, entry, ticks); handedOver();
        });
      });
  }).catch(function (e) {
    var why = e && e.message ? e.message : String(e), shut = startShut(), sats = readEntry ? Math.ceil(Number(readEntry.stakeMsat || 0) / 1000) : -1;
    stop(why + (!mayHaveBegun() && Date.now() >= shut ? '. The nodes were asked until they closed the start, and count an entry without a start as given up' + (sats ? ': your stake' + (sats > 0 ? ' of ' + sats.toLocaleString('en-US') + ' sat' : '') + ' does not come back' : '') : ''));
  });
})();
