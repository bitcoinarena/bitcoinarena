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
//   2. starts Unity's download, every file by hash: script tags carry integrity (sha256 = the hash the asset is named by), every fetch of a
//      client file is hashed before Unity gets it, a path the client does not pin is refused by name;
//   3. reads the round's game (its developer-signed manifest, held: a 2.0 game's round facts are its own), the round and the chain proof from the round's committee (the page's own joinFromQuery, nodes = the handoff's committee), and the
//      entry the login page made (GET /entry at the seats): its id must be the handoff's entry and its session key the handoff's - else
//      nothing is played;
//   4. hands Unity's bridge (arena.jslib) what the login page used to hand it in-page: ARENA_ROUND, ARENA_ENTRY, ARENA_NODES, ARENA_CHAIN,
//      the round's core as BLWP, and the join's state - "joining" until the round's start, then "joined" - so the build as pinned plays the run.
//      Unity signs every play frame with the session key and sends it to the seats itself (§11): the hoster carries no frame;
//   5. at the run's end lets the chain go (no second session on the entry), waits until its transcript is held by as many nodes as settle the
//      round (secureTranscript), and goes back to the login page the handoff named (?returned=<round>), which reads the result from the committee.
//
// MONEY: none. A Next Block entry is made and staked on the login page before the navigation (§25B.4 "Entry happens before the
// navigation"); the lobby's money parts (deposit, withdraw, add-ons) are not in a hosted client.
//
// THE HOSTER GONE (§25B.5): every file Unity asks for after the start is asked of the hoster with the 3 s rule (ARENACLIENT.handoffHosterFetch):
// no answer, and the tab goes from this node's address to the next rank's /play/<round> with the same handoff - never through the frontend.
// A tab that arrives where the run had already begun (that, or a reload) resumes it from the seats' transcript (ARENA_RESUME, as the page did).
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
  function clock(ms) { var s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  /** The lobby Unity draws while the run is held (DailyLobby.LobbyState): no rows - the lobby is the login page's - only this join. */
  function lobbyOf(join, h, seats) {
    return { mode: 'lobby', from: '', you: { name: (h && h.name) || 'player', custom: !!(h && h.name), generated: '', fingerprint: '' },
      rows: [], refused: [], nodes: seats.length, join: join, withdraw: { available: false, msat: '', elsewhere: false },
      unanswered: [], answerS: 10, asked: seats.length, failed: 0, continuing: false, exited: false, nextBoxTop: 0, collect: [] };
  }
  W.NB_HOSTED = { httpOf: httpOf, seatsOf: seatsOf, joinSearchOf: joinSearchOf, routeOf: routeOf, integrityOf: integrityOf, entryRefusal: entryRefusal,
    joinAt: joinAt, lobbyOf: lobbyOf };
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
  history.replaceState(null, '', location.pathname);
  if (!d.ok) { stop(d.why); return; }
  var h = d.handoff;
  W.NB_HOSTED.round = h.round; W.NB_HOSTED.entry = h.entry; W.NB_HOSTED.hoster = h.hoster; W.NB_HOSTED.rank = h.rank;
  if (h.entry === null) { stop('a Next Block entry is made on the login page before the round is handed over, and this handoff carries none'); return; }
  var seats = seatsOf(h);
  var verify = function (sig, msg, key) { try { return !!W.ARENA_CURVE.verify(sig, msg, key); } catch (e) { return false; } };
  say('Hosted by node ' + h.hoster.slice(0, 8) + ' at ' + location.host + ' (rank ' + h.rank + ') · loading Next Block …');
  // THE SESSION'S CLIENT, AS THE PAGE'S WRAPPER OF Client.at MADE IT: the bridge proves one seat; every other seat of the committee is where
  // else each batch and checkpoint is delivered (§11: play frames to all seats - none through the hoster), and signatures are the curve's
  // (the bridge hands Ed25519). Without the committee as delivery addresses only the proven seat held the run.
  (function () {
    var at = C.Client.at.bind(C.Client);
    C.Client.at = function (discovery, opts) {
      return at(Object.assign({}, discovery, { nodes: (discovery && discovery.nodes) || W.ARENA_NODES }), Object.assign({}, opts, { verify: verify }));
    };
  })();

  // 2. EVERY CLIENT FILE BY HASH
  var realFetch = W.fetch.bind(W);
  var hexOf = function (buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); };
  W.NB_HOSTED.fetched = {};
  // ONCE THE GAME IS UP, the hoster is asked with the 3 s rule (§25B.5 "if it needs the hoster again"); gone, the tab moves to the next rank with
  // the same handoff. The first load is not timed so: the browser queues a page's parallel downloads to one host, and a queued ask is no silence
  var fromHoster = function (path) {
    if (!W.unityInstance) return realFetch(path, { cache: 'force-cache' });
    return C.handoffHosterFetch(path, { handoff: h, origin: location.origin, verify: verify, fetcher: realFetch,
      assign: function (u) { step('moved', { to: u.replace(/#.*/, '') }); location.assign(u); },
      onMove: function (m) { console.log('[hosted] the hoster did not answer (' + m.why + '): ' + (m.failover.ok ? 'to rank ' + m.failover.handoff.rank : m.failover.why)); } });
  };
  W.fetch = function (input, init) {
    var url = String((input && input.url) || input);
    var r = routeOf(url, location.href, FILES.paths);
    if (r === null) return realFetch(input, init);
    if (r.refused) { console.error('[hosted] refused: ' + r.refused); return Promise.reject(new Error(r.refused)); }
    return fromHoster(r.asset).then(function (res) {
      if (!res.ok) throw new Error(r.asset + ': the hoster answered ' + res.status);
      return res.arrayBuffer().then(function (b) {
        return crypto.subtle.digest('SHA-256', b).then(function (dg) {
          if (hexOf(dg) !== r.hash) { W.NB_HOSTED.fetched[r.hash] = false; throw new Error(r.asset + ' is not the pinned file: its bytes hash to something else'); }
          W.NB_HOSTED.fetched[r.hash] = b.byteLength;
          return new Response(b, { status: 200, headers: { 'content-type': res.headers.get('content-type') || 'application/octet-stream' } });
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

  // 3. THE ROUND, THE CHAIN PROOF AND THE ENTRY, FROM THE COMMITTEE
  var pkcs8 = C.fromHex(h.session);
  var pub = crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, true, ['sign'])
    .then(function (k) { return crypto.subtle.exportKey('jwk', k); })
    .then(function (j) { var b = atob(j.x.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (j.x.length % 4)) % 4)); return Uint8Array.from(b, function (c) { return c.charCodeAt(0); }); });
  var entryAt = function (i) {
    if (i >= seats.length) return Promise.resolve(null);
    return realFetch(seats[i] + '/entry?id=' + h.entry, { signal: AbortSignal.timeout(6000) })
      .then(function (r) { return r.ok ? r.arrayBuffer().then(function (b) { return C.decodeEntryContract(new Uint8Array(b)); }) : null; })
      .catch(function () { return null; })
      .then(function (e) { return e || entryAt(i + 1); });
  };
  // THE COMMITTEE'S BONDS AS THE ROUND'S CENSUS CARRIES THEM (§5A.6: every bond with its merkle branch), each a bond provider the bridge's
  // discovery proves into the agreed chain - the handoff's committee in rank order, three at most. A seat's own /bond is only its own bond
  // and some seats serve none; the census holds every member's. Nothing is taken on a seat's word: the proof is checked against the chain.
  var bondsOfCommittee = function () {
    var keys = h.committee.map(function (c) { return c.node; });
    var ask = function (i) {
      if (i >= seats.length) return Promise.resolve(null);
      return realFetch(seats[i] + '/census?round=' + h.round, { signal: AbortSignal.timeout(8000) })
        .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
        .then(function (j) { return j && Array.isArray(j.entries) ? j : ask(i + 1); });
    };
    return ask(0).then(function (j) {
      var out = [];
      ((j && j.entries) || []).forEach(function (e) {
        var a = null; try { a = C.advertInTransaction(C.fromHex(String(e.transaction))); } catch (x) { a = null; }
        var k = a && a.nodePubkey ? C.toHex(a.nodePubkey) : null;
        if (k && keys.indexOf(k) >= 0 && Array.isArray(e.branch))
          // each named by its member's own address: the bridge counts one provider per source (its own seat's bond, as /bond would hand it)
          out.push({ rank: keys.indexOf(k), p: C.bondProvider((httpOf(h.committee[keys.indexOf(k)].endpoint) || seats[0]) + '/bond', { body: { hex: String(e.transaction), merkle: e.branch, pos: Number(e.position) | 0 } }) });
      });
      return out.sort(function (x, y) { return x.rank - y.rank; }).slice(0, 3).map(function (x) { return x.p; });
    });
  };
  step('reading');
  // THE ROUND'S GAME AS ITS SEATS SERVE IT, held as the login page holds a manifest (games.js fetchGames: its developer's signature checked):
  // a 2.0 game's round facts - one world for all (Next Block) - are its manifest's, and the bridge's world seed reads them from there
  var games = C.fetchGames({ nodes: seats }).then(function (g) {
    if (!(g && g.games || []).some(function (x) { return x.id === h.game; })) throw new Error('no seat of the round serves the game the handoff names, signed by its developer');
  });
  Promise.all([pub, games.then(function () { return C.joinFromQuery(joinSearchOf(h)); }), entryAt(0)]).then(function (got) {
    var raw = got[0], named = got[1], entry = got[2], pubHex = C.toHex(raw);
    if (!named || C.toHex(C.roundId(named.round)) !== h.round) throw new Error('the committee did not hand over the round the handoff names');
    var bad = entryRefusal(entry, h, pubHex, C);
    if (bad) throw new Error(bad);
    var round = named.round, core = C.roundCoreHex ? C.roundCoreHex(round) : C.toHex(round.simCoreHash);
    if (core !== FILES.core) throw new Error('that round runs core ' + core.slice(0, 16) + ', and this client carries ' + FILES.core.slice(0, 16));
    // THE SESSION KEY WHERE THE BRIDGE KEEPS A ROUND'S KEY (arena.jslib sessionKeyFor: "kept from before the reload")
    try { sessionStorage.setItem('arena.session.key.' + h.round, JSON.stringify({ pkcs8: h.session, raw: pubHex })); } catch (e) { throw new Error('this tab keeps no session storage, so the bridge cannot take the session key'); }
    // 4. WHAT THE LOGIN PAGE USED TO HAND UNITY IN-PAGE
    W.BLWP = W.NEXTBLOCK_CORE; W.ARENA_ROUND_CORE = core;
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
      var M = W.unityInstance && W.unityInstance.Module, n = M && (M.arenaRunNet || M.arenaNet);
      var finalTick = n && n.client && Number.isInteger(n.client.nextTick) ? n.client.nextTick : null;
      over = { word: String(word || ''), finalTick: finalTick };
      step('over', { word: over.word, entry: ended && ended.entryHex, finalTick: finalTick });
      var back = function (why) { step('back', { why: why }); location.assign(C.handoffReturnUrl(h)); };
      if (!finalTick || !C.secureTranscript) { say('Run over (' + over.word + '). Back to your login page in a moment.'); setTimeout(function () { back('no final tick to secure'); }, 8000); return; }
      var tries = 0;
      (function secure() {
        C.secureTranscript({ roundId: C.fromHex(h.round), entryId: C.fromHex(h.entry), nodes: seats, finalTick: finalTick }).then(function (got) {
          W.NB_HOSTED.secured = got;
          if (got && got.safe) { say('Run over (' + over.word + '). Your run is safe: ' + got.holders.length + ' of the round\'s nodes hold all of it. Back to your login page …'); setTimeout(function () { back('safe'); }, 3000); return; }
          say('Run over (' + over.word + '). Securing your run: ' + (got ? got.holders.length + ' of ' + got.need : '0') + ' nodes hold all of it … keep this tab open');
          if (++tries < 40) setTimeout(secure, 3000); else back('not secured: ' + (got && got.why));
        }, function (e) { if (++tries < 40) setTimeout(secure, 3000); else back('not secured: ' + e.message); });
      })();
    };
    // A RUN ALREADY BEGUN (a reload, or the next rank after the hoster went): resumed from the seats' transcript, as the page did
    return realFetch(seats[0] + '/transcript?round=' + h.round + '&entry=' + h.entry, { signal: AbortSignal.timeout(6000) })
      .then(function (r) { return r.ok ? Number(r.headers.get('x-ticks') || 0) : 0; }, function () { return 0; })
      .then(function (ticks) {
        if (ticks > 0) { W.ARENA_RESUME = { roundIdHex: h.round, entryIdHex: h.entry, closeMs: Number(round.entryCloseMs) || 0, caughtUp: false }; console.log('[hosted] the run began before this load: resumed from the seats (' + ticks + ' ticks held)'); }
        return bondsOfCommittee().then(function (bonds) {
        // THE CHAIN LAST: it is what tells the bridge there is a session to open (arena.jslib arenaDiscovery)
        W.ARENA_ADVERT = named.advert; W.ARENA_CHAIN = { headers: named.chain.headers, bonds: bonds.length ? bonds : named.chain.bonds };
        console.log('[hosted] the committee\'s bonds from the round\'s census: ' + bonds.length + (bonds.length ? '' : ' (the seats\' own /bond, as the page reads them)'));
        step('handed', { ticks: ticks, start: Number(round.startTimeMs) });
        say('Hosted by node ' + h.hoster.slice(0, 8) + ' at ' + location.host + ' · ' + (join.held ? join.stage : 'playing'));
        });
      });
  }).catch(function (e) { stop(e && e.message ? e.message : String(e)); });
})();
