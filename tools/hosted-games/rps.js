// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ROCK PAPER SCISSORS AS A HOSTED CLIENT (kanban #3981, #3925 step 7, spec §25B, §17A): the table at a node's own address.
//
//   1. the player picks a move here; the move is hidden as the game's rule hides it - H(round || session key || move || salt), the commit the
//      Entry Contract carries (§17A; head-to-head.js moveCommitment) - with a salt made from the session key and the round (so a reload, or
//      the next hoster, finds the same salt again: it is never sent anywhere before the reveal);
//   2. the stake request goes to the login page's own window with that commit (ruling 12093: "commit", exactly 32 bytes, opaque to the page);
//      the page makes the entry, its locks and its hand-over to the seats, and answers the entry's id. This client never sees money;
//   3. after the table's close, once the round's committee has certified the lock set (the certificate checked here against the round's
//      seats, BIP-340), the move and salt are revealed to every seat (head-to-head.js revealWhenCertified - the page's own reveal);
//   4. both moves as the seats agree on them (revealsOfRound), the verdict by the game's rule, then the result as the committee signs it
//      (handoffSignedResult) - and back to the login page, which reads the result from the committee itself.
//
// What the move is, which entry it is and nothing else is kept in this tab's storage of this origin; nothing of it ever leaves for a server
// before the reveal. The pure parts are on window.ARENA_RPS.
(function () {
  'use strict';
  var W = typeof window !== 'undefined' ? window : globalThis;
  var MOVES = ['Rock', 'Paper', 'Scissors'];   // the game's own numbering (plugin/decide.js): 0 rock, 1 paper, 2 scissors
  var PICK_IDS = ['rock', 'paper', 'scissors'];   // the ids of the client's own data block (kanban #6934, rps-prechoice.json), in that order
  var GLYPH = ['✊', '✋', '✌️'];
  /** The salt's tag: the salt is SHA-256(tag || the session key's secret || round id) - known only to who holds the session key. */
  var SALT_TAG = 'ARENA/v1/HostedRpsSalt';
  /** The verdict of `mine` against `theirs` by the game's rule: 'win', 'loss' or 'draw'. */
  function verdict(mine, theirs) { var w = (Number(mine) - Number(theirs) + 3) % 3; return w === 0 ? 'draw' : w === 1 ? 'win' : 'loss'; }
  /** The secret bytes of an Ed25519 PKCS#8 key as a handoff carries it (hex): its last 32 bytes. */
  function secretOfPkcs8(hex) { var s = String(hex || ''); if (!/^[0-9a-f]{96}$/.test(s)) throw new Error('that is not a session key'); return s.slice(32); }
  /** The bytes the salt hashes: tag || secret || round (all as bytes). */
  function saltInput(fromHex, sessionPkcs8Hex, roundHex) {
    var tag = new TextEncoder().encode(SALT_TAG), sec = fromHex(secretOfPkcs8(sessionPkcs8Hex)), rid = fromHex(roundHex);
    var out = new Uint8Array(tag.length + sec.length + rid.length);
    out.set(tag, 0); out.set(sec, tag.length); out.set(rid, tag.length + sec.length);
    return out;
  }
  /** The opponent's move among the agreed reveals ({ entry: move }): the one that is not `mine`, or null. */
  function theirMove(reveals, mineHex) {
    var others = Object.keys(reveals || {}).filter(function (k) { return k !== mineHex; });
    return others.length === 1 && Number.isInteger(reveals[others[0]]) ? { entry: others[0], move: reveals[others[0]] } : null;
  }
  // THE REVEAL SIGNED BY THE SESSION KEY (kanban #4736): a seat takes no unsigned reveal of a round of version 40 or later (#4381: POST /reveal
  // answers 403), and that is every round this client is served for. The frozen client library (client.mjs LIBS, 74049eb0) predates #4381:
  // it has no revealSignerOfPkcs8 and its revealMove sends a bare { move, salt } - so every hosted reveal was refused and the honest player's
  // entry FORFEITed. The library stays frozen (and hosted.js, which Up or Down and Orange Pill Run load too, unchanged); the reveal goes out
  // through this fetcher, which adds `proof` to each POST /reveal?entry=<id> body: the session key's Ed25519 signature over
  // tagged_hash("ARENA/v1/RevealProof", round || entry || move || salt) (arena-protocol entry-proof.js revealProofDigest). Any other request,
  // or a body that already carries a proof, goes on unchanged.
  var REVEAL_PROOF_TAG = 'ARENA/v1/RevealProof';
  var HEX64 = /^[0-9a-f]{64}$/;
  function hexOf(b) { return Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join(''); }
  function bytesOfHex(s) { var o = new Uint8Array(s.length / 2); for (var i = 0; i < o.length; i++) o[i] = parseInt(s.substr(i * 2, 2), 16); return o; }
  /** tagged_hash(REVEAL_PROOF_TAG, round || entry || move || salt) by `subtle` (hex inputs, checked by the caller). Answers the 32 bytes. */
  function revealProofDigestOf(subtle, roundHex, entryHex, move, saltHex) {
    return subtle.digest('SHA-256', new TextEncoder().encode(REVEAL_PROOF_TAG)).then(function (t) {
      var tag = new Uint8Array(t), m = new Uint8Array(64 + 97);
      m.set(tag, 0); m.set(tag, 32); m.set(bytesOfHex(roundHex), 64); m.set(bytesOfHex(entryHex), 96); m[128] = move; m.set(bytesOfHex(saltHex), 129);
      return subtle.digest('SHA-256', m);
    }).then(function (d) { return new Uint8Array(d); });
  }
  /** A fetcher that signs each reveal of round `roundHex` with the session key (PKCS#8 hex) before handing it to `fetcher`. */
  function signedRevealFetcher(o) {
    var subtle = o.subtle, fetcher = o.fetcher, roundHex = String(o.roundHex || '').toLowerCase(), pkcs8 = String(o.pkcs8Hex || ''), key = null;
    if (!subtle || !HEX64.test(roundHex) || !/^[0-9a-f]+$/i.test(pkcs8) || pkcs8.length % 2) return fetcher;
    return function (url, init) {
      var m = /\/reveal\?entry=([0-9a-fA-F]{64})$/.exec(String(url)), b = null;
      if (!m || !init || String(init.method).toUpperCase() !== 'POST') return fetcher(url, init);
      try { b = JSON.parse(init.body); } catch (e) { b = null; }
      if (!b || typeof b !== 'object' || b.proof != null || !Number.isInteger(b.move) || b.move < 0 || b.move > 255 || !HEX64.test(String(b.salt))) return fetcher(url, init);
      return revealProofDigestOf(subtle, roundHex, m[1].toLowerCase(), b.move, b.salt).then(function (digest) {
        return (key || (key = subtle.importKey('pkcs8', bytesOfHex(pkcs8), { name: 'Ed25519' }, false, ['sign']))).then(function (k) {
          return subtle.sign({ name: 'Ed25519' }, k, digest);
        });
      }).then(function (sg) {
        sg = new Uint8Array(sg);
        if (sg.length === 64) b.proof = hexOf(sg);
        return b;
      }, function () { return b; }).then(function (signed) {   // no signature: sent as before (the seat says why)
        return fetcher(url, Object.assign({}, init, { body: JSON.stringify(signed) }));
      });
    };
  }
  // THE COMMITTEE A LOCK-SET CERTIFICATE MUST STAND AGAINST (kanban #4755): the handoff's committee - the keys the login page drew and
  // verified for this round, in rank order - never the `nodes` of the contract one seat served. From protocol 2 on the round id hashes the
  // contract with `nodes` emptied, so the first seat whose GET /round hashes to the id (join.js fetchRound; rank 1, which need not host) could
  // name a committee of its own key, serve a lock set signed by that key alone without the player's entry, and the honest certificate "did not
  // stand": no reveal was posted and the player's paid entry FORFEITed. Each key once, lowercase hex; a malformed entry is left out.
  function committeeKeysOf(h) {
    var out = [];
    (h && Array.isArray(h.committee) ? h.committee : []).forEach(function (c) {
      var k = String(c && c.node || '').toLowerCase();
      if (HEX64.test(k) && out.indexOf(k) < 0) out.push(k);
    });
    return out;
  }
  var LOOK_MS = 15000, LOOK_MAX_MS = 600000;   // how long an entry is looked for before the seats are asked whether the table is over; and at the longest
  var keptKey = function (round) { return 'arena.hosted.rps.' + round; };
  W.ARENA_RPS = { MOVES: MOVES, PICK_IDS: PICK_IDS, SALT_TAG: SALT_TAG, verdict: verdict, secretOfPkcs8: secretOfPkcs8, saltInput: saltInput, theirMove: theirMove, keptKey: keptKey,
    REVEAL_PROOF_TAG: REVEAL_PROOF_TAG, revealProofDigestOf: revealProofDigestOf, signedRevealFetcher: signedRevealFetcher, committeeKeysOf: committeeKeysOf };
  if (typeof document === 'undefined' || !W.ARENACLIENT || !W.ARENA_HOSTED || !W.ARENA_HOSTED.ready) return;

  // ------------------------------------------------------------ the page
  var C = W.ARENACLIENT, A = W.ARENA_HOSTED, R = W.ARENA_RPS;
  var $ = function (id) { return document.getElementById(id); };
  var mono = function () { return A.mono ? A.mono() : Date.now(); };   // for lengths of time (critic R2, kanban #6083)
  var say = function (t, bad) { var el = $('say'); if (el) { el.textContent = t; el.className = bad ? 'bad' : ''; } };
  var store = null; try { store = W.sessionStorage; } catch (e) { store = null; }
  var kept = function (round) { try { return JSON.parse(store.getItem(keptKey(round)) || 'null'); } catch (e) { return null; } };
  var keep = function (round, v) { try { store.setItem(keptKey(round), JSON.stringify(v)); } catch (e) { /* no storage: a reload is not resumed */ } };
  // LEAVING WHILE THE MOVE IS HIDDEN LOSES THE ROUND (kanban #6083): from the stake request until the round's nodes hold the opened move the browser asks before this
  // page or the lobby around it goes away, and "Back to the lobby" says so and goes on its second tap
  var hidden = false, toldAt = 0;
  W.addEventListener('beforeunload', function (ev) { if (!hidden) return undefined; ev.preventDefault(); ev.returnValue = ''; return ''; });
  $('back').onclick = function () {
    if (hidden && !toldAt) { toldAt = Date.now(); say('Your move is not open yet: if you leave now you can lose this round. Stay a moment, or tap "Back to the lobby" once more.', true); return; }
    hidden = false; A.back('the player');
  };
  var buttons = [0, 1, 2].map(function (m) { return $('move-' + m); });
  var enable = function (on) { buttons.forEach(function (b) { b.disabled = !on; }); };
  // A PICK THE LOGIN PAGE KEPT BEFORE THE GAME WAS THERE (kanban #6928, ruled there): { type: 'arena-prechoice', v: 1, round, choice } - `choice` the id of the move in
  // the client's data block, 'rock', 'paper' or 'scissors' (#6934). Taken from the lobby that frames this page alone, at its own origin, for this round, while no move is made. It is SHOWN, never played:
  // nothing is asked and nothing staked but by the player's own tap on a button
  var pre = null, showPre = function () {};
  W.addEventListener('message', function (ev) {
    var h = A.handoff, d = ev && ev.data, lobby = h && A.framedBy(W);
    if (!lobby || ev.source !== lobby || ev.origin !== A.backOrigin(h) || !d || d.type !== 'arena-prechoice' || d.v !== 1 || d.round !== h.round) return;
    var move = PICK_IDS.indexOf(d.choice);
    if (move < 0) return;
    pre = move; showPre();
  });
  var unpick = function () { buttons.forEach(function (b) { b.classList.remove('picked'); b.removeAttribute('aria-label'); }); };
  // THE LOBBY IS TOLD THE GAME IS THERE as soon as the player can choose (handoff.js FRAME_UP): it stops watching the load, and may hand over the pick
  var saidUp = false;
  var sayUp = function () {
    var h = A.handoff, lobby = h && A.framedBy(W), origin = h && A.backOrigin(h);
    if (saidUp || !lobby || !origin) return;
    saidUp = true;
    try { lobby.postMessage({ type: 'arena-hosted-up', v: 1, round: h.round, state: 'up' }, origin); } catch (e) { /* a lobby that is gone */ }
  };
  enable(false);
  // THE 3D TABLE (kanban #5122, owner playtest 2026-12-15: "no 3D hands any more"): v14's stage (rps-stage.js) over three.js, the client's own
  // assets. It only draws: the move, the entry, the reveal and the result are decided below as before. No WebGL: the plain buttons, as v17.
  var stage = null;
  try {
    if (W.ARENA_RPS_STAGE) {
      stage = W.ARENA_RPS_STAGE.create();
      $('stagehost').appendChild(stage.box);
      stage.attachIcons($('moves'), buttons.map(function (b) { return b.querySelector('.ic'); }));
      document.body.classList.add('stage-on');
      buttons.forEach(function (b, i) {
        b.addEventListener('pointerenter', function () { if (!b.disabled) { stage.iconHover(i); stage.preview(i); } });
        b.addEventListener('pointerleave', function () { stage.iconHover(null); if (!b.disabled) stage.preview(null); });
      });
    }
  } catch (e) { stage = null; console.warn('[rps] no 3D table: ' + (e && e.message)); }
  W.RPS_STAGE = stage;
  // what the stage shows (v14's table state): pick, wait (my move hidden, the opponent's seat taken or not), result (both moves: the strike)
  var view = { phase: 'pick', id: null, move: null, theirs: null, here: [], joined: false, them: 0 };
  var paint = function (v) { view = Object.assign({}, view, v); if (stage) try { stage.show(view); } catch (e) { console.warn('[rps] stage: ' + e.message); } };
  var big = null;
  var bigVerdict = function (v) {
    var d = document.createElement('div'); d.className = 'verdict-big ' + v; big = d;
    var b = document.createElement('b'); b.textContent = v === 'win' ? 'WIN' : v === 'loss' ? 'LOSS' : 'DRAW'; d.appendChild(b);
    document.body.appendChild(d); setTimeout(function () { d.remove(); }, 2800);
    if (v === 'win' && stage) stage.celebrate();
  };
  // the words wait for the strike as the table draws it (its own clock: a slow device draws it later), never more than 8 s
  var shownAt = 0;
  var whenStruck = function (cb) {
    if (!stage) { shownAt = mono(); return cb(); }
    var t0 = mono();
    (function tick() { if (stage.strikeIn() <= 0.05 || mono() - t0 > 8000) { shownAt = mono(); cb(); } else setTimeout(tick, 100); })();
  };
  // the way back waits until the verdict was on screen for 3 s (and the table's show is over, at most 15 s more)
  var backAfter = function (ms) {
    var t0 = mono();
    (function tick() {
      var seen = !stage || (shownAt && mono() - shownAt >= 3000 && !stage.busy);
      if ((mono() - t0 >= ms && (seen || !A.verdict)) || mono() - t0 > ms + 15000) A.back('round over'); else setTimeout(tick, 250);
    })();
  };

  var table = function (round) {
    if (!C.keptMoveFind || !C.keptMoveReveal || !C.keptMoveOver || !C.keptMoveSeatsPast) throw new Error('this client was built with a library that cannot open a kept move');   // never a stake with it (kanban #6083)
    var h = A.handoff, closeMs = Number(round.entryCloseMs);
    if (W.arenaBar) W.arenaBar();   // ready: the loading bar goes with the words (kanban #6259)
    paint({ id: h.round });
    var stake = A.stakeSatsOf(round);
    $('stake').textContent = stake ? stake.toLocaleString('en-US') + ' sat' : 'free';
    $('stake').className = 'chip ' + (stake ? 'paid' : 'free');
    $('who').textContent = 'Round ' + h.round.slice(0, 8) + ' · hosted by node ' + h.hoster.slice(0, 8) + ' at ' + location.host + ' (rank ' + h.rank + ') · operated by '
      + h.committee.length + ' nodes';
    var salt = crypto.subtle.digest('SHA-256', saltInput(C.fromHex, h.session, h.round)).then(function (b) { return new Uint8Array(b); });
    var rid = C.fromHex(h.round);
    var commitOf = function (move, s) { return C.moveCommitment({ roundId: rid, sessionPubkey: A.sessionPub, move: move, salt: s }); };
    var countdown = setInterval(function () {
      var left = closeMs - A.now();
      $('clock').textContent = left > 0 ? 'Table closes in ' + A.clock(left) : 'Table closed';
      if (left <= 0) clearInterval(countdown);
    }, 250);

    // THE CHOICE: the three buttons, the first time and when it is offered again
    var offer = function (s, words) {
      enable(true);
      say(words);
      // the pick handed over, marked on its button; one tap plays it for the price it names (kanban #6928)
      showPre = function () {
        if (pre === null || playing || buttons[pre].disabled || kept(h.round)) return;
        unpick();
        buttons[pre].classList.add('picked');
        var price = stake ? ' for ' + stake.toLocaleString('en-US') + ' sat' : '';
        buttons[pre].setAttribute('aria-label', 'Play ' + MOVES[pre] + price + ', your pick');
        if (stage) stage.preview(pre);
        say(MOVES[pre] + ' is picked. Tap it to play it' + price + ', or tap another move.');
      };
      showPre();
      sayUp();
      buttons.forEach(function (b, move) {
        b.onclick = function () {
          enable(false);
          unpick();
          var commit = C.toHex(commitOf(move, s)), before = kept(h.round);   // (a request this page never heard the end of stays looked for)
          A.commit = commit;
          if (stage) { stage.iconChosen(move); stage.preview(move); }
          say('Entering the round …');
          hidden = true; keep(h.round, { asked: Date.now(), move: move, closeMs: closeMs, stakeMsat: String(round.stakeMsat || 0) });   // kanban #6083: a reload from here on looks for the entry
          A.askStake({ stake: stake, commit: commit }).then(function (a) {
            if (playing) return null;
            if (!a.ok || !a.result || !/^[0-9a-f]{64}$/.test(String(a.result.entry))) {
              var theirs = before && /already made|being confirmed/.test(String(a.why));   // the login page still holds the first choice
              say(theirs ? 'Your login page still holds your first choice. Looking for your entry at the round\'s nodes …' : 'Not entered: ' + (a.why || 'your login page made no entry') + '. Pick again to try once more.', !theirs);
              if (stage) { stage.iconChosen(null); stage.preview(null); }
              hidden = !!before; keep(h.round, before);
              enable(!theirs && A.now() < closeMs);
              return null;
            }
            keep(h.round, { entry: a.result.entry, move: move, closeMs: closeMs, stakeMsat: String(round.stakeMsat || 0) });
            return play(a.result.entry, move);
          }).catch(fail);
        };
      });
    };

    // THE SIGNED RESULT HAS THE LAST WORD (kanban #1406): the words on the table come from the two open moves, and the round's nodes may call the round off, forfeit
    // the entry or count it otherwise. Head to head: score 2 the win, 1 the draw, 0 the loss (arena-protocol head-to-head.js)
    var signedWords = function (sr) {
      var o = String(sr.outcome || '').toUpperCase();
      if (o === 'VOID') return { v: 'void', text: 'Round called off' };
      if (o === 'FORFEIT' || o === 'FORFEITED') return { v: 'forfeit', text: 'Round forfeited' };
      var sc = Number(sr.score);
      return sc === 2 ? { v: 'win', text: 'You win' } : sc === 0 ? { v: 'loss', text: 'You lose' } : { v: 'draw', text: 'Draw' };
    };
    // 3./4. after the entry: the reveal, both moves, the signed result, the way back
    var playing = false, correction = null;
    var play = function (entryHex, move) {
      playing = true;
      enable(false); hidden = true;
      unpick(); sayUp();
      buttons[move].classList.add('mine'); buttons[move].classList.add('chosen');
      if (stage) { stage.iconChosen(move); stage.preview(move); }
      paint({ phase: 'wait', move: move, here: [1] });
      $('mine').textContent = GLYPH[move] + ' ' + MOVES[move];
      A.step('entered', { entry: entryHex.slice(0, 16), move: move });
      say('Your move is hidden at the round\'s nodes. It is revealed after the table closes.');
      // A PAID MOVE WAITS FOR NO CLOCK (kanban #6083): the reveal asks the seats until their certificate of the closed table is there and posts nothing before - a device
      // clock 12 s behind started it after the door had shut. A free table has no certificate: it waits, on the hosting seat's time
      var wait = stake ? 0 : Math.max(0, closeMs - A.now());
      return new Promise(function (r) { setTimeout(r, wait); }).then(function () { return salt; }).then(function (s) {
        A.step('revealing');
        say('Revealing your move once the round\'s nodes have certified who is at the table …');
        // kanban #4381: signed by the session key (a seat takes no unsigned reveal of a version-40 round). kanban #4736: the frozen library
        // (client.mjs LIBS) has no revealSignerOfPkcs8 and its revealMove ignores `sign`, so its reveals go out through signedRevealFetcher above,
        // which adds the session key's proof to each POST /reveal (without it every seat answered 403 and the entry FORFEITed)
        // kanban #6083: a paid move by the library's keptMoveReveal - each node posted about once a second until it has it, and on as soon as more than half do
        var reveal = stake ? C.keptMoveReveal : C.revealWhenCertified;
        return reveal({ roundIdHex: h.round, entryIdHex: entryHex, move: move, salt: s, nodes: A.seats,
          sign: C.revealSignerOfPkcs8 ? C.revealSignerOfPkcs8(h.session) : null,
          fetcher: R.signedRevealFetcher({ subtle: crypto.subtle, pkcs8Hex: h.session, roundHex: h.round, fetcher: W.fetch.bind(W) }),
          // kanban #4755: the handoff's verified committee, not the served contract's unsigned `nodes`
          committee: committeeKeysOf(h), verify: A.verify, entryCloseMs: round.entryCloseMs,
          onWait: function (kind) { say(kind === 'late' ? 'The round\'s nodes have not certified this table. If they do not, your stake comes back to your wallet; this page keeps looking.' : 'Waiting for the round\'s nodes to certify the table …'); } });
      }).then(function (rv) {
        hidden = false;
        // THE ENTRY THE CERTIFIED TABLE NAMES (critic R3, kanban #6083): the one this page held may be a copy a seat served; the move went to the real one
        if (rv.entry && rv.entry !== entryHex) { entryHex = rv.entry; keep(h.round, { entry: entryHex, move: move, closeMs: closeMs, stakeMsat: String(round.stakeMsat || 0) }); A.step('entry seated', { entry: entryHex.slice(0, 16) }); }
        A.revealed = { void: !!rv.void, notCertified: !!rv.notCertified, why: rv.why || null, seats: (rv.seats || []).map(function (x) { return x.status; }) };
        A.step('revealed', A.revealed);
        if (rv.void || rv.notCertified) { say((rv.why || 'the table was not certified') + '.', true); return null; }
        var took = (rv.seats || []).filter(function (x) { return x.status === 200 || x.status === 201; }).length;
        say(took ? 'Revealed to ' + took + ' nodes. Waiting for your opponent\'s move …' : 'No node took your move now. Reading what the round\'s nodes hold …', !took);
        var t0 = mono();
        return (function poll() {
          return C.revealsOfRound({ roundIdHex: h.round, nodes: A.seats, committee: committeeKeysOf(h) /* kanban #4842: paths beyond the committee are no seats */ }).then(function (rs) {
            var t = theirMove(rs, entryHex);
            if (t) return t;
            if (mono() - t0 > 120000) return null;
            return new Promise(function (r) { setTimeout(r, 1500); }).then(poll);
          });
        })();
      }).then(function (t) {
        if (t) {
          var v = verdict(move, t.move);
          A.verdict = { mine: move, theirs: t.move, verdict: v };
          A.step('decided', A.verdict);
          // the strike on the 3D table first (kanban #5122), then the words - as v14 showed it
          paint({ phase: 'result', move: move, theirs: t.move, them: 1 });
          whenStruck(function () {
            $('theirs').textContent = GLYPH[t.move] + ' ' + MOVES[t.move];
            if (correction) return;   // the signed result came first and says something else
            $('verdict').textContent = v === 'win' ? 'You win' : v === 'loss' ? 'You lose' : 'Draw';
            $('verdict').className = 'verdict ' + v;
            if (stage) bigVerdict(v);
          });
          say('Both moves are open. The round\'s nodes now sign the result …');
        } else if (A.revealed && !A.revealed.void) { say('No opponent\'s move came: the round\'s nodes decide the table by its rules.'); }
        // THE RESULT AS THE COMMITTEE SIGNS IT (the login page reads it again itself)
        var t0 = mono();
        return (function poll() {
          return C.handoffSignedResult({ roundId: h.round, entryId: entryHex, committee: h.committee, verify: A.verify }).then(function (sr) {
            if (sr.ok && sr.final) return sr;
            if (mono() - t0 > 300000) return sr;
            if (sr.ok) say('Signed by ' + sr.signers.length + ' of the ' + sr.needed + ' nodes the result needs …');
            return new Promise(function (r) { setTimeout(r, 3000); }).then(poll);
          });
        })();
      }).then(function (sr) {
        A.signed = sr ? { ok: !!sr.ok, final: !!sr.final, outcome: sr.outcome || null, score: sr.score, signers: (sr.signers || []).length, why: sr.why || null } : null;
        A.step('signed', A.signed);
        var w = sr && sr.ok && sr.final ? signedWords(sr) : null;
        if (w && !(A.verdict && A.verdict.verdict === w.v)) {
          correction = w;
          A.step('corrected', { shown: A.verdict ? A.verdict.verdict : null, signed: w.v });
          whenStruck(function () {
            if (big) big.remove();
            $('verdict').textContent = w.text; $('verdict').className = 'verdict ' + w.v;
            if (stage && (w.v === 'win' || w.v === 'loss' || w.v === 'draw')) bigVerdict(w.v);
          });
        }
        say(sr && sr.ok ? 'Result signed by ' + sr.signers.length + ' nodes: ' + String(sr.outcome).toLowerCase() + (correction && correction.v === 'void' && stake ? '. Your stake goes back to your wallet' : '') + '. Back to your login page …'
          : 'No signed result yet: your login page reads it from the round\'s nodes. Back to it …');
        backAfter(4000);
      });
    };

    // MY ENTRY, ASKED OF THE SEATS (the library's kept-move.js), until it is found and played or the reveal door is shut
    var look = function () {
      enable(false); A.step('looking for the entry'); sayUp();
      var told, asking = null, offered = false;   // the seats' time, asked beside the search
      var since = mono(), over = false;   // how long it has looked: a difference of two readings, right on any clock
      // where the seats' time stays not known: given up an hour after the close, counted from here - the lead taken as three hours at most, so a date that is behind does
      // not stretch it; no looking outlasts that and the hour (the library's KEPT_MOVE_LEAD_MS)
      var lastMs = Math.min(Math.max(0, closeMs - A.now()), 3 * 3600000) + 3600000;
      return (function again() {
        return C.keptMoveFind({ handoff: h, nodes: A.seats, fetcher: W.fetch.bind(W) }).then(function (got) {
          if (playing) return null;
          if (got.found) { keep(h.round, { entry: got.found.entry, move: got.found.move, closeMs: closeMs, stakeMsat: String(round.stakeMsat || 0) }); A.step('entry found', { entry: got.found.entry.slice(0, 16) }); return play(got.found.entry, got.found.move); }
          var shut = function () { hidden = false; say('This table has closed: no move can be made any more.', true); A.step('closed'); return null; };
          var more = function () { return new Promise(function (r) { setTimeout(r, 500); }).then(again); };
          if ((got.none || got.closed) && HEX64.test(String(h.entry))) return shut();
          // THE REQUEST THIS PAGE NEVER HEARD THE END OF (critic R5): a reload lost the login page's answer, so a refused or declined stake left no choice while the table was
          // open. After 15 s in which no seat names an entry he picks again; the login page takes no second stake for a table it has an entry of (handoff.js confirmCheck)
          if (!offered && !HEX64.test(String(h.entry)) && mono() - since > LOOK_MS && closeMs - A.now() > 20000) {
            offered = true; A.step('choose again');
            salt.then(function (s) { if (!playing) offer(s, 'We have no answer about your entry yet. You can pick again.'); });
          }
          if (offered && A.now() >= closeMs) enable(false);
          // ten minutes of looking end it only once the close has passed by the seats' time (kanban #6083): a table may be listed an hour ahead
          // (asked beside the search; where the seats' time stays not known, an hour past the close ends it, never sooner: the library's rule, three of seven decide)
          if (stake ? mono() - since > LOOK_MAX_MS : mono() - since > LOOK_MS && A.now() > closeMs + 30000) {
            if (!asking) asking = C.keptMoveSeatsPast({ closeMs: closeMs, nodes: A.seats, committee: committeeKeysOf(h), verify: A.verify, fetcher: W.fetch.bind(W) }).then(function (past) { told = past; asking = null; });
            if (told === true || (told === null && mono() - since > lastMs) || mono() - since > 4 * 3600000) return shut();
          }
          // closed for good only by the seats' own word (kanban #6083): more than half of them hold the table's certificate, or call it VOID - and then by a search that
          // BEGAN after they said so and finds nothing, more than half of them answering it (kanban #6896: the seats name an entry only from the close on)
          if (over && got.heard * 2 > A.seats.length) return shut();
          if (!over && mono() - since > LOOK_MS && A.now() > closeMs) return C.keptMoveOver({ round: h.round, nodes: A.seats, fetcher: W.fetch.bind(W) }).then(function (said) { over = said; return said ? again() : more(); });
          return more();
        });
      })().catch(fail);
    };
    // A RELOAD AFTER THE ENTRY: the same entry, the same move (kept), the same salt (made again)
    var k = kept(h.round);
    if (k && HEX64.test(String(k.entry)) && Number.isInteger(k.move)) { play(k.entry, k.move).catch(fail); return; }
    // NOTHING KEPT, BUT AN ENTRY MAY STAND (kanban #6083): the page was reloaded before the login page's answer came, or the node that hosted it died and this is the
    // next one's address, which has another storage. The entry is asked of the seats and its move opened with the session key (the library's kept-move.js).
    // It is never a reason to choose twice: a request that went out is looked for first
    var asked = !!(k && k.asked) || HEX64.test(String(h.entry));
    // NOT "CLOSED" BY THIS DEVICE'S CLOCK ALONE (kanban #6901): with no seat's time in yet it is waited for - 3 s, not more: an entry this page knows nothing of would
    // have to be found and opened before the reveal door shuts, 10 s after the close
    var unsure = !asked && A.now() >= closeMs && A.seatTimeBy ? A.seatTimeBy(function () { return A.now() >= closeMs; }, 3000) : null;
    if (unsure) { unsure.then(entry).catch(fail); return; }
    return entry();
    function entry() {
    if (asked || A.now() >= closeMs) {
      hidden = asked; say(asked ? 'Looking for your entry at the round\'s nodes …' : 'This table has closed. Looking whether you are at it …');
      look();
      return;
    }
    if (A.now() >= closeMs) { say('This table has closed: no move can be made any more.', true); A.step('closed'); return; }
    // 1./2. THE MOVE AND THE STAKE REQUEST, from the player's tap (the salt made first: the window opens on the tap itself)
    return salt.then(function (s) {
    A.step('choose');
    // the table closes and this page knows of no entry: "not entered" is also the answer when no seat had confirmed the lock yet, and another page may have staked
    // or the login page is still waiting to know. Found or answered, whichever is first, is played once
    setTimeout(function () { if (!playing) look(); }, Math.max(0, closeMs - A.now()) + 250);
    offer(s, stake ? 'Pick your move. Your stake of ' + stake.toLocaleString('en-US') + ' sat is entered with it.' : 'Pick your move.');
    }).catch(fail);
    }
  };
  // A MOVE STILL TO BE OPENED WAITS FOR NO READ (kanban #6083): what its reveal needs is kept, so after a reload it starts at once; the reveal door shuts 10 s after
  // the close, and reading the game and the round first took longer than that with a silent node among the first
  var at = A.handoff && kept(A.handoff.round);
  if (at && HEX64.test(String(at.entry)) && Number.isInteger(at.move) && Number(at.closeMs) > 0) {
    A.ready.catch(function (e) { console.warn('[rps] the round was not read again: ' + (e && e.message)); });
    table({ entryCloseMs: at.closeMs, stakeMsat: at.stakeMsat || 0 });
  } else A.ready.then(function () { table(A.round); }).catch(fail);
  function fail(e) { hidden = false; var why = e && e.message ? e.message : String(e); A.step('stopped', { why: why }); say('Not played: ' + why, true); enable(false); }
})();
