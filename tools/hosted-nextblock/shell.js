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
  /** The http(s) origin of a committee endpoint (ws(s)/http(s) URL), or null. */
  function httpOf(endpoint) {
    var u; try { u = new URL(String(endpoint)); } catch (e) { return null; }
    if (u.protocol === 'ws:') return 'http://' + u.host;
    if (u.protocol === 'wss:') return 'https://' + u.host;
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.protocol + '//' + u.host;
    return null;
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
      var at = httpOf(committee[r].endpoint); if (!at || used.indexOf(at) >= 0) continue;
      used.push(at); out.push({ rank: r, at: at, entry: e });
    }
    return out;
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
   */
  function anySeatFile(origins, path, hash, fetcher, sha256hex, quietMs, giveUpMs, longMs) {
    return new Promise(function (done) {
      var at = 0, open = [], over = false, moved = Date.now(), asked = 0;
      var end = function (x) { if (over) return; over = true; clearInterval(tick); open.forEach(function (o) { if (o.at !== (x && x.at)) o.stop(); }); done(x); };
      var came = function () { moved = Date.now(); };
      var ask = function () {
        if (over || at >= origins.length) return;
        var o = origins[at++], ac = typeof AbortController === 'function' ? new AbortController() : null, me = { at: o, stop: function () { if (ac) ac.abort(); } };
        asked = moved = Date.now(); open.push(me);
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
            came(); parts.push(x.value); n += x.value.length; return next(); }); };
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
        var now = Date.now(), quiet = now - moved;
        if (at < origins.length) { if (quiet >= quietMs || now - asked >= longMs) ask(); } else if (quiet >= giveUpMs) end(null);
      }, Math.max(5, Math.min(250, quietMs / 4)));
      ask();
    });
  }
  function clock(ms) { var s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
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

  /**
   * THE DOOR THE SESSION PROVED IS INSIDE THE ROUND (kanban #4902, live 2026-12-14 Next Block v12: "the seats refused the session: a hosted client
   * asks nobody outside the round (seat-host.tail0000aa.ts.net)"): Client.at reaches a committee member at the endpoint its bond's advertisement
   * names - proven into the agreed chain, signed by the node key, that key one of the round contract's committee (the contract bound to the round
   * id) - and a seat's advert may name another address than the one the handoff lists for it (seat5 is reached at seat5.testnet.bitcoinarena.io and
   * advertises a tailnet Funnel path). That endpoint is a seat of the committee, as the play policy already lets the page reach it (#4888,
   * playPeersOf): it joins `inside` as its http(s) base, path kept - nothing else does. Answers the base admitted, or null.
   */
  function admitProven(inside, base) {
    var u; try { u = new URL(String(base).replace(/^ws(s?):/, 'http$1:')); } catch (e) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    var b = (u.origin + u.pathname).replace(/\/+$/, '');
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
    var n = client.nextTick - join;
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
  function forgetHandoff(tab, round) { try { tab.removeItem(handoffSlot(round)); } catch (e) { /* the tab's storage is gone */ } }
  /** The handoff this tab kept for the round its address names, with the session key the bridge's slot holds - or null. */
  function keptHandoff(tab, pathname) {
    var m = /\/play\/([0-9a-f]{64})$/.exec(String(pathname || '')); if (!m) return null;
    try {
      var o = JSON.parse(tab.getItem(handoffSlot(m[1])) || 'null'), k = JSON.parse(tab.getItem('arena.session.key.' + m[1]) || 'null');
      return o && o.round === m[1] && k && typeof k.pkcs8 === 'string' ? Object.assign({}, o, { session: k.pkcs8 }) : null;
    } catch (e) { return null; }
  }

  W.NB_HOSTED = { runBegunOf: runBegunOf, inOrderOf: inOrderOf, keepHandoff: keepHandoff, forgetHandoff: forgetHandoff, keptHandoff: keptHandoff, lobbyOriginOf: lobbyOriginOf, lobbyFirst: lobbyFirst, anySeatFile: anySeatFile, runTicksOf: runTicksOf, httpOf: httpOf, admitProven: admitProven, bondEntriesOf: bondEntriesOf, bondBodyOf: bondBodyOf, servedLocally: servedLocally, seatsOf: seatsOf, joinSearchOf: joinSearchOf, routeOf: routeOf, integrityOf: integrityOf, entryRefusal: entryRefusal,
    joinAt: joinAt, lobbyOf: lobbyOf, outsideOf: outsideOf, klinesOf: klinesOf, tickerOf: tickerOf, headerOf: headerOf, heightsOf: heightsOf };
  if (typeof document === 'undefined' || !W.ARENACLIENT) return;   // a test's sandbox: the pure parts only

  // ------------------------------------------------------------ the page
  var C = W.ARENACLIENT;
  var FILES = JSON.parse(document.getElementById('nb-files').textContent);
  var sayEl = document.getElementById('nb-say');
  var say = function (t, bad) { if (sayEl) { sayEl.textContent = t; sayEl.className = bad ? 'bad' : ''; } console.log('[hosted] ' + t); };
  W.NB_HOSTED.state = { step: 'start', at: Date.now() };
  var step = function (s, extra) { W.NB_HOSTED.state = Object.assign({ step: s, at: Date.now() }, extra || {}); };
  var stop = function (why) { step('stopped', { why: why }); say('Not played: ' + why, true); };

  // 1. THE HANDOFF, OUT OF THE ADDRESS FIRST
  var d = C.handoffDecode(location.hash);
  // ?files= stays (kanban #6029): the round's seat the lobby loaded the big files from - no secret, read below, and there again after a reload
  history.replaceState(null, '', location.pathname + (location.search || ''));
  // A RELOAD OF THIS TAB (kanban #6050): the address carries no handoff any more, the tab does. Only where the browser can hold one tab to a run
  // (navigator.locks, below): a duplicated tab is given a copy of this storage, and two tabs on one entry sign two runs
  var locks = typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function' ? navigator.locks : null, reloaded = false;
  if (!d.ok && !location.hash && locks) {
    var back0 = keptHandoff(sessionStorage, location.pathname), c0 = back0 && C.handoffDecode('#' + C.handoffEncode(back0));
    if (c0 && c0.ok) { d = c0; reloaded = true; } else if (back0) forgetHandoff(sessionStorage, back0.round);
  }
  if (!d.ok) { stop(d.why); return; }
  var h = d.handoff;
  W.NB_HOSTED.round = h.round; W.NB_HOSTED.entry = h.entry; W.NB_HOSTED.hoster = h.hoster; W.NB_HOSTED.rank = h.rank;
  if (h.entry === null) { stop('a Next Block entry is made on the login page before the round is handed over, and this handoff carries none'); return; }
  var seats = seatsOf(h);
  var verify = function (sig, msg, key) { try { return !!W.ARENA_CURVE.verify(sig, msg, key); } catch (e) { return false; } };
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
      return at(Object.assign({}, discovery, { nodes: (discovery && discovery.nodes) || W.ARENA_NODES }), Object.assign({ localOk: servedLocally(location.hostname) }, opts, { verify: verify }))
        .then(function (client) {
          // kanban #4902: the member's door Client.at proved (its bond's advertised endpoint) is inside the round from here on
          var b = client && client.base ? admitProven(INSIDE, client.base) : null;
          if (b) console.log('[hosted] the session proved a seat of the committee at ' + b + ': inside the round');
          return client;
        });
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
  // THE CHAIN FROM THE SEATS' HEADERS (GET /headers, agreed by two of them, held to an anchor), read at most once a minute
  var chainAt = null;
  var dsha = function (b) { return crypto.subtle.digest('SHA-256', b).then(function (x) { return crypto.subtle.digest('SHA-256', x); }); };
  var chainView = function () {
    if (chainAt && Date.now() - chainAt.at < 60000) return chainAt.p;
    var providers = seats.slice(0, 4).map(function (s) { return C.httpProvider(s + '/headers', { fetcher: realFetch }); });
    var p = C.agreedChain(providers, { least: Math.min(2, providers.length), anchor: Object.keys(ANCHORS).map(function (x) { return C.fromHex(x).reverse(); }) })
      .then(function (r) {
        if (!r.ok) throw new Error(r.why);
        return Promise.all(r.headers.map(function (h) { return dsha(h).then(function (d) { return C.toHex(new Uint8Array(d).reverse()); }); }))
          .then(function (hashes) { var first = heightsOf(hashes); if (first === null) throw new Error('the agreed chain holds no anchor'); return { headers: r.headers, hashes: hashes, first: first }; });
      });
    chainAt = { at: Date.now(), p: p }; p.catch(function () { chainAt = null; });
    return p;
  };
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
  var fromHoster = function (path, hash) {
    if (!W.unityInstance) return realFetch(path, { cache: 'force-cache' });
    // THE GAME IS UP: this seat, the seat the lobby loaded from, then the round's other seats; only when none of them has the file, the rule of §25B.5
    var from = [location.origin].concat(LOBBY || [], seats.map(function (x) { try { return new URL(x).origin; } catch (e) { return null; } }))
      .filter(function (o, i, all) { return o && all.indexOf(o) === i; });
    return anySeatFile(from, path, hash, realFetch, sha256hex, 3000, 30000, 60000).then(function (got) {
      if (!got) return moveOn(path);
      if (got.at !== location.origin) console.log('[hosted] a game file came from ' + got.at.replace(/^https?:\/\//, '') + ': this seat was slow with it');
      return new Response(got.b, { status: 200, headers: { 'content-type': got.type || 'application/octet-stream' } });
    });
  };
  var moveOn = function (path) {
    return C.handoffHosterFetch(path, { handoff: h, origin: location.origin, verify: verify, fetcher: realFetch,
      assign: function (u) { step('moved', { to: u.replace(/#.*/, '') }); location.assign(u.indexOf('?') < 0 ? u.replace('#', (location.search || '') + '#') : u); },   // the next hoster's page asks the same seat for the files
      onMove: function (m) { console.log('[hosted] the hoster did not answer (' + m.why + '): ' + (m.failover.ok ? 'to rank ' + m.failover.handoff.rank : m.failover.why)); } });
  };
  W.fetch = function (input, init) {
    var url = String((input && input.url) || input);
    var o = outsideOf(url, location.href, INSIDE);
    if (o) return answerOutside(o);
    var r = routeOf(url, location.href, FILES.paths);
    if (r === null) return realFetch(input, init);
    if (r.refused) { console.error('[hosted] refused: ' + r.refused); return Promise.reject(new Error(r.refused)); }
    return lobbyFirst(W.unityInstance ? null : LOBBY, r.asset, r.hash, realFetch, sha256hex).then(function (got) {
      if (got) { W.NB_HOSTED.fetched[r.hash] = got.b.byteLength; W.NB_HOSTED.fromLobby = (W.NB_HOSTED.fromLobby || 0) + 1;
        return new Response(got.b, { status: 200, headers: { 'content-type': got.type || 'application/octet-stream' } }); }
      return fromHoster(r.asset, r.hash).then(function (res) {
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
    if (js && b.size === FILES.build.frameworkBytes) return location.origin + FILES.build.framework;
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
  var unity = createUnityInstance(canvas, {
    errorHandler: function (message, filename, lineno) { console.error('[hosted] uncaught error (logged, not alerted): ' + message + (filename ? ' at ' + filename + ':' + lineno : '')); return true; },
    dataUrl: astc ? FILES.build.dataAstc : FILES.build.data, frameworkUrl: FILES.build.framework, codeUrl: FILES.build.code,
    streamingAssetsUrl: astc ? 'StreamingAssets-astc' : 'StreamingAssets',
    devicePixelRatio: Math.min(W.devicePixelRatio || 1, 2),
    companyName: FILES.product.company, productName: FILES.product.name, productVersion: FILES.product.version,
  }, function (p) { if (!W.unityInstance) say('Hosted by node ' + h.hoster.slice(0, 8) + ' at ' + location.host + ' · loading ' + Math.round(p * 100) + ' %'); })
    .then(function (inst) { W.unityInstance = inst; W.ARENA_UNITY_UP_AT = Date.now(); canvas.focus(); console.log('[hosted] Unity is up (' + (astc ? 'astc' : 'dxt') + ')'); return inst; });
  unity.catch(function (e) { stop('the game did not load: ' + (e && e.message ? e.message : e)); });

  // 4. THE ROUND, THE CHAIN PROOF AND THE ENTRY, FROM THE COMMITTEE
  var pkcs8 = C.fromHex(h.session);
  var sessionKey = crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, true, ['sign']);
  var pub = sessionKey
    .then(function (k) { return crypto.subtle.exportKey('jwk', k); })
    .then(function (j) { var b = atob(j.x.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (j.x.length % 4)) % 4)); return Uint8Array.from(b, function (c) { return c.charCodeAt(0); }); })
    // both slots as soon as the key is read, so a reload while the round is still being read finds them (the storage refused: said below)
    .then(function (raw) { try { sessionStorage.setItem('arena.session.key.' + h.round, JSON.stringify({ pkcs8: h.session, raw: C.toHex(raw) })); keepHandoff(sessionStorage, h); } catch (e) { /* below */ } return raw; });
  // EVERY SEAT AT ONCE (kanban #6050): asked one after another, a hoster that is gone cost 6 s here and 8 s at the census - of the 25 s a run may
  // fall behind the round's clock. The first answer that is the handoff's entry (its id) stands, else the first of the list, which is refused by name
  var entryOf = function () {
    return new Promise(function (done) {
      var got = seats.map(function () { return null; }), left = seats.length;
      if (!left) { done(null); return; }
      seats.forEach(function (at, i) {
        realFetch(at + '/entry?id=' + h.entry, { signal: AbortSignal.timeout(6000) })
          .then(function (r) { return r.ok ? r.arrayBuffer().then(function (b) { return C.decodeEntryContract(new Uint8Array(b)); }) : null; })
          .then(function (e) { if (e && C.toHex(C.entryId(e)) === h.entry) done(e); got[i] = e; })
          .catch(function () { /* that seat says nothing */ })
          .then(function () { if (--left === 0) done(got.filter(Boolean)[0] || null); });
      });
    });
  };
  // HOW FAR THE RUN IS AT EVERY SEAT (runBegunOf): asked at once, now and until enough of them answered. A seat that is gone is not waited for once the
  // needed ones were heard and 700 ms passed
  // THE READ IS THE PLAYER'S OWN, SIGNED (kanban #6050, first devnet round of v15 2026-12-21: 217 answers, all 403): while a shared-world round runs, a seat
  // says how far an entry is only to that entry's session key (server.js inputsReadRefusal, #4093). Asked unsigned, "0 of 5 answered" for ever: no
  // session, and the stake forfeit at the start door. The words are inputs-read.js's; one signature serves a whole ask, a new one is made each time
  var askSigned = function () {
    return Promise.all([sessionKey, pub]).then(function (k) {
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
  var runState = function (receipts, untilMs) {
    return askRun(receipts).then(function (run) {
      if (run.known) return run;
      if (Date.now() >= untilMs) throw new Error('too few of the round\'s nodes answered to say whether your run had begun (' + run.heard + ' of ' + run.need + '), and the round is over');
      say('Asking the round\'s nodes how far your run is: ' + run.heard + ' of ' + run.need + ' answered … it goes on as soon as they do');
      return new Promise(function (r) { setTimeout(r, 1000); }).then(function () { return runState(receipts, untilMs); });
    });
  };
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
    var ask = function (i) {
      if (i >= from.length) return Promise.resolve(null);
      return realFetch(from[i] + '/census?round=' + h.round, { signal: AbortSignal.timeout(8000) })
        .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
        .then(function (j) { return j && Array.isArray(j.entries) ? j : ask(i + 1); });
    };
    return ask(0).then(function (j) {
      // each named by its member's own address: the bridge counts one provider per source - one per seat and per address (kanban #4708)
      var keyOf = function (e) { var a = C.advertInTransaction(C.fromHex(String(e.transaction))); return a && a.nodePubkey ? C.toHex(a.nodePubkey) : null; };
      return bondEntriesOf((j && j.entries) || [], ranked, keyOf, 3).map(function (x) {
        return C.bondProvider(x.at + '/bond', { body: bondBodyOf(x.entry) });
      });
    });
  };
  step('reading');
  // THE ROUND'S GAME AS ITS SEATS SERVE IT, held as the login page holds a manifest (games.js fetchGames: its developer's signature checked):
  // a 2.0 game's round facts - one world for all (Next Block) - are its manifest's, and the bridge's world seed reads them from there
  var games = C.fetchGames({ nodes: seats }).then(function (g) {
    if (!(g && g.games || []).some(function (x) { return x.id === h.game; })) throw new Error('no seat of the round serves the game the handoff names, signed by its developer');
  });
  Promise.all([pub, games.then(function () { return C.joinFromQuery(joinSearchOf(h)); }), entryOf(), alone]).then(function (got) {
    var raw = got[0], named = got[1], entry = got[2], pubHex = C.toHex(raw);
    if (!named || C.toHex(C.roundId(named.round)) !== h.round) throw new Error('the committee did not hand over the round the handoff names');
    var bad = entryRefusal(entry, h, pubHex, C);
    if (bad) throw new Error(bad);
    var round = named.round, core = C.roundCoreHex ? C.roundCoreHex(round) : C.toHex(round.simCoreHash);
    if (core !== FILES.core) throw new Error('that round runs core ' + core.slice(0, 16) + ', and this client carries ' + FILES.core.slice(0, 16));
    // THE SESSION KEY WHERE THE BRIDGE KEEPS A ROUND'S KEY (arena.jslib sessionKeyFor: "kept from before the reload")
    try { sessionStorage.setItem('arena.session.key.' + h.round, JSON.stringify({ pkcs8: h.session, raw: pubHex })); } catch (e) { throw new Error('this tab keeps no session storage, so the bridge cannot take the session key'); }
    var endMs = C.roundEndMs ? Number(C.roundEndMs(round)) : h.expires;
    if (reloaded && Date.now() >= endMs) { forgetHandoff(sessionStorage, h.round); throw new Error('the round is over'); }
    // 5. WHAT THE LOGIN PAGE USED TO HAND UNITY IN-PAGE
    W.BLWP = W.NEXTBLOCK_CORE; W.ARENA_ROUND_CORE = core;
    // THE COMMITTEE'S PRICE (prices.js): read from the round's seats from now on, applied to the round's core at its ticks (kanban #4009)
    if (W.ARENA_PRICES) { W.ARENA_PRICES.wrap(W.BLWP); W.ARENA_PRICES.watch(h.round, named.nodes && named.nodes.length ? named.nodes : seats); }
    W.ARENA_ROUND = round; W.ARENA_GIVEN_ROUND = h.round; W.ARENA_NODES = named.nodes; W.ARENA_ITEM_UNLOCKS = [];
    W.ARENA_ENTRY = entry; W.ARENA_ENTRY_ROUND = h.round;
    var join = W.ARENA_JOIN = Object.assign(joinAt(Date.now(), round, entry.stakeMsat), { round: h.round });
    var tick = setInterval(function () {
      var j = joinAt(Date.now(), round, entry.stakeMsat);
      join.state = join.state === 'refused' ? 'refused' : j.state; join.held = j.held; join.stage = j.stage;
      if (!j.held) clearInterval(tick);
    }, 250);
    W.ARENA_LOBBY_VIEW = function () { return lobbyOf({ state: join.state, why: String(join.why || ''), stage: String(join.stage || ''), round: h.round, kindKnown: true,
      free: join.free, stakeSats: join.stakeSats, next: true }, h, seats); };
    W.ARENA_LOBBY_ACT = { join: function () { return true; }, keyBackup: function () {}, editName: function () { return 'your name is set on the login page'; } };
    W.ARENA_ENTRY_REFUSED = function (why) { join.state = 'refused'; join.why = String(why); stop('the seats refused the session: ' + why); };
    // THE RUN'S END (said more than once - the core's word, then the session's close): no second session on this entry - the chain is let go,
    // as the page let it go (a new session would sign a second world from tick 0: equivocation) - the run made safe with the round's nodes
    // (§13A "Client duty": its transcript held to its last tick by as many as settle the round), then back to the login page the handoff
    // named, which reads the result from the committee (§25B.4 "the way back")
    var over = null;
    W.ARENA_RUN_OVER = function (word, ended) {
      W.ARENA_CHAIN = undefined; W.ARENA_ADVERT = undefined;
      if (over) return;
      forgetHandoff(sessionStorage, h.round);
      var M = W.unityInstance && W.unityInstance.Module, n = M && (M.arenaRunNet || M.arenaNet);
      var finalTick = runTicksOf(n && n.client);   // the run's ticks as the seats count them (kanban #6013), not the round's tick
      over = { word: String(word || ''), finalTick: finalTick };
      step('over', { word: over.word, entry: ended && ended.entryHex, finalTick: finalTick });
      var back = function (why) { step('back', { why: why }); location.assign(C.handoffReturnUrl(h)); };
      if (!finalTick || !C.secureTranscript) { say('Run over (' + over.word + '). Back to your login page in a moment.'); setTimeout(function () { back('no final tick to secure'); }, 8000); return; }
      var tries = 0;
      (function secure() {
        C.secureTranscript({ roundId: C.fromHex(h.round), entryId: C.fromHex(h.entry), nodes: seats, finalTick: finalTick,
          // signed too (#4093): unsigned, every seat said 403 until the round's end and a safe run read "0 of 5 nodes hold all of it" for up to 75 s
          fetcher: function (u, init) { return askSigned().then(function (signed) { return realFetch(u, Object.assign({}, init, { headers: signed })); }); } }).then(function (got) {
          W.NB_HOSTED.secured = got;
          if (got && got.safe) { say('Run over (' + over.word + '). Your run is safe: ' + got.holders.length + ' of the round\'s nodes hold all of it. Back to your login page …'); setTimeout(function () { back('safe'); }, 3000); return; }
          say('Run over (' + over.word + '). Securing your run: ' + (got ? got.holders.length + ' of ' + got.need : '0') + ' nodes hold all of it … keep this tab open');
          if (++tries < 40) setTimeout(secure, 3000); else back('not secured: ' + (got && got.why));
        }, function (e) { if (++tries < 40) setTimeout(secure, 3000); else back('not secured: ' + e.message); });
      })();
    };
    // A RUN ALREADY BEGUN (a reload, or the next rank after the hoster went): resumed from the seats' transcript, as the page did
    // - said by the round's seats together, never by one (runBegunOf); too few of them heard, they are asked again: nothing begins meanwhile
    return runState(C.sharesNeededFor ? C.sharesNeededFor(round) : 5, endMs).then(function (run) {
        var ticks = run.ticks;
        if (run.begun) { W.ARENA_RESUME = { roundIdHex: h.round, entryIdHex: h.entry, closeMs: Number(round.entryCloseMs) || 0, caughtUp: false }; console.log('[hosted] the run began before this load: resumed from the seats (' + ticks + ' ticks held, ' + run.heard + ' nodes heard)'); }
        // the furthest first: the library goes on from the first longer chain it reads, home seat, then this list
        W.ARENA_NODES = inOrderOf(named.nodes, run.at);
        return bondsOfCommittee(run).then(function (bonds) {
        // THE CHAIN LAST: it is what tells the bridge there is a session to open (arena.jslib arenaDiscovery)
        W.ARENA_ADVERT = named.advert; W.ARENA_CHAIN = { headers: named.chain.headers, bonds: bonds.length ? bonds : named.chain.bonds };
        console.log('[hosted] the committee\'s bonds from the round\'s census: ' + bonds.length + (bonds.length ? '' : ' (the seats\' own /bond, as the page reads them)'));
        step('handed', { ticks: ticks, start: Number(round.startTimeMs) });
        say('Hosted by node ' + h.hoster.slice(0, 8) + ' at ' + location.host + ' · ' + (join.held ? join.stage : 'playing'));
        });
      });
  }).catch(function (e) { stop(e && e.message ? e.message : String(e)); });
})();
