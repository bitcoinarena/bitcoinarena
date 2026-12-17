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
  var keptKey = function (round) { return 'arena.hosted.rps.' + round; };
  W.ARENA_RPS = { MOVES: MOVES, SALT_TAG: SALT_TAG, verdict: verdict, secretOfPkcs8: secretOfPkcs8, saltInput: saltInput, theirMove: theirMove, keptKey: keptKey,
    REVEAL_PROOF_TAG: REVEAL_PROOF_TAG, revealProofDigestOf: revealProofDigestOf, signedRevealFetcher: signedRevealFetcher, committeeKeysOf: committeeKeysOf };
  if (typeof document === 'undefined' || !W.ARENACLIENT || !W.ARENA_HOSTED || !W.ARENA_HOSTED.ready) return;

  // ------------------------------------------------------------ the page
  var C = W.ARENACLIENT, A = W.ARENA_HOSTED, R = W.ARENA_RPS;
  var $ = function (id) { return document.getElementById(id); };
  var say = function (t, bad) { var el = $('say'); if (el) { el.textContent = t; el.className = bad ? 'bad' : ''; } };
  var store = null; try { store = W.sessionStorage; } catch (e) { store = null; }
  var kept = function (round) { try { return JSON.parse(store.getItem(keptKey(round)) || 'null'); } catch (e) { return null; } };
  var keep = function (round, v) { try { store.setItem(keptKey(round), JSON.stringify(v)); } catch (e) { /* no storage: a reload is not resumed */ } };
  $('back').onclick = function () { A.back('the player'); };
  var buttons = [0, 1, 2].map(function (m) { return $('move-' + m); });
  var enable = function (on) { buttons.forEach(function (b) { b.disabled = !on; }); };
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
  var bigVerdict = function (v) {
    var d = document.createElement('div'); d.className = 'verdict-big ' + v;
    var b = document.createElement('b'); b.textContent = v === 'win' ? 'WIN' : v === 'loss' ? 'LOSS' : 'DRAW'; d.appendChild(b);
    document.body.appendChild(d); setTimeout(function () { d.remove(); }, 2800);
    if (v === 'win' && stage) stage.celebrate();
  };
  // the words wait for the strike as the table draws it (its own clock: a slow device draws it later), never more than 8 s
  var shownAt = 0;
  var whenStruck = function (cb) {
    if (!stage) { shownAt = Date.now(); return cb(); }
    var t0 = Date.now();
    (function tick() { if (stage.strikeIn() <= 0.05 || Date.now() - t0 > 8000) { shownAt = Date.now(); cb(); } else setTimeout(tick, 100); })();
  };
  // the way back waits until the verdict was on screen for 3 s (and the table's show is over, at most 15 s more)
  var backAfter = function (ms) {
    var t0 = Date.now();
    (function tick() {
      var seen = !stage || (shownAt && Date.now() - shownAt >= 3000 && !stage.busy);
      if ((Date.now() - t0 >= ms && (seen || !A.verdict)) || Date.now() - t0 > ms + 15000) A.back('round over'); else setTimeout(tick, 250);
    })();
  };

  A.ready.then(function () {
    var h = A.handoff, round = A.round, closeMs = Number(round.entryCloseMs);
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
      var left = closeMs - Date.now();
      $('clock').textContent = left > 0 ? 'Table closes in ' + A.clock(left) : 'Table closed';
      if (left <= 0) clearInterval(countdown);
    }, 250);

    // 3./4. after the entry: the reveal, both moves, the signed result, the way back
    var play = function (entryHex, move) {
      enable(false);
      buttons[move].classList.add('mine'); buttons[move].classList.add('chosen');
      if (stage) { stage.iconChosen(move); stage.preview(move); }
      paint({ phase: 'wait', move: move, here: [1] });
      $('mine').textContent = GLYPH[move] + ' ' + MOVES[move];
      A.step('entered', { entry: entryHex.slice(0, 16), move: move });
      say('Your move is hidden at the round\'s nodes. It is revealed after the table closes.');
      var wait = Math.max(0, closeMs - Date.now());
      return new Promise(function (r) { setTimeout(r, wait); }).then(function () { return salt; }).then(function (s) {
        A.step('revealing');
        say('Revealing your move once the round\'s nodes have certified who is at the table …');
        // kanban #4381: signed by the session key (a seat takes no unsigned reveal of a version-40 round). kanban #4736: the frozen library
        // (client.mjs LIBS) has no revealSignerOfPkcs8 and its revealMove ignores `sign`, so its reveals go out through signedRevealFetcher above,
        // which adds the session key's proof to each POST /reveal (without it every seat answered 403 and the entry FORFEITed)
        return C.revealWhenCertified({ roundIdHex: h.round, entryIdHex: entryHex, move: move, salt: s, nodes: A.seats,
          sign: C.revealSignerOfPkcs8 ? C.revealSignerOfPkcs8(h.session) : null,
          fetcher: R.signedRevealFetcher({ subtle: crypto.subtle, pkcs8Hex: h.session, roundHex: h.round, fetcher: W.fetch.bind(W) }),
          // kanban #4755: the handoff's verified committee, not the served contract's unsigned `nodes`
          committee: committeeKeysOf(h), verify: A.verify, entryCloseMs: round.entryCloseMs,
          onWait: function () { say('Waiting for the round\'s nodes to certify the table …'); } });
      }).then(function (rv) {
        A.revealed = { void: !!rv.void, notCertified: !!rv.notCertified, why: rv.why || null, seats: (rv.seats || []).map(function (x) { return x.status; }) };
        A.step('revealed', A.revealed);
        if (rv.void || rv.notCertified) { say((rv.why || 'the table was not certified') + '.', true); return null; }
        say('Revealed to ' + (rv.seats || []).filter(function (x) { return x.status === 200 || x.status === 201; }).length + ' nodes. Waiting for your opponent\'s move …');
        var t0 = Date.now();
        return (function poll() {
          return C.revealsOfRound({ roundIdHex: h.round, nodes: A.seats, committee: committeeKeysOf(h) /* kanban #4842: paths beyond the committee are no seats */ }).then(function (rs) {
            var t = theirMove(rs, entryHex);
            if (t) return t;
            if (Date.now() - t0 > 120000) return null;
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
            $('verdict').textContent = v === 'win' ? 'You win' : v === 'loss' ? 'You lose' : 'Draw';
            $('verdict').className = 'verdict ' + v;
            if (stage) bigVerdict(v);
          });
          say('Both moves are open. The round\'s nodes now sign the result …');
        } else if (A.revealed && !A.revealed.void) { say('No opponent\'s move came: the round\'s nodes decide the table by its rules.'); }
        // THE RESULT AS THE COMMITTEE SIGNS IT (the login page reads it again itself)
        var t0 = Date.now();
        return (function poll() {
          return C.handoffSignedResult({ roundId: h.round, entryId: entryHex, committee: h.committee, verify: A.verify }).then(function (sr) {
            if (sr.ok && sr.final) return sr;
            if (Date.now() - t0 > 300000) return sr;
            if (sr.ok) say('Signed by ' + sr.signers.length + ' of the ' + sr.needed + ' nodes the result needs …');
            return new Promise(function (r) { setTimeout(r, 3000); }).then(poll);
          });
        })();
      }).then(function (sr) {
        A.signed = sr ? { ok: !!sr.ok, final: !!sr.final, outcome: sr.outcome || null, score: sr.score, signers: (sr.signers || []).length, why: sr.why || null } : null;
        A.step('signed', A.signed);
        say(sr && sr.ok ? 'Result signed by ' + sr.signers.length + ' nodes: ' + String(sr.outcome).toLowerCase() + '. Back to your login page …'
          : 'No signed result yet: your login page reads it from the round\'s nodes. Back to it …');
        backAfter(4000);
      });
    };

    // A RELOAD AFTER THE ENTRY: the same entry, the same move (kept), the same salt (made again)
    var k = kept(h.round);
    if (k && /^[0-9a-f]{64}$/.test(String(k.entry)) && Number.isInteger(k.move)) { play(k.entry, k.move).catch(fail); return; }
    if (Date.now() >= closeMs) { say('This table has closed: no move can be made any more.', true); A.step('closed'); return; }
    // 1./2. THE MOVE AND THE STAKE REQUEST, from the player's tap (the salt made first: the window opens on the tap itself)
    return salt.then(function (s) {
    enable(true);
    A.step('choose');
    say(stake ? 'Pick your move. Your stake of ' + stake.toLocaleString('en-US') + ' sat is entered with it.' : 'Pick your move.');
    buttons.forEach(function (b, move) {
      b.onclick = function () {
        enable(false);
        var commit = C.toHex(commitOf(move, s));
        A.commit = commit;
        if (stage) { stage.iconChosen(move); stage.preview(move); }
        say('Entering the round …');
        A.askStake({ stake: stake, commit: commit }).then(function (a) {
          if (!a.ok || !a.result || !/^[0-9a-f]{64}$/.test(String(a.result.entry))) {
            say('Not entered: ' + (a.why || 'your login page made no entry') + '. Pick again to try once more.', true);
            if (stage) { stage.iconChosen(null); stage.preview(null); }
            enable(Date.now() < closeMs);
            return null;
          }
          keep(h.round, { entry: a.result.entry, move: move });
          return play(a.result.entry, move);
        }).catch(fail);
      };
    });
    });
  }).catch(fail);
  function fail(e) { var why = e && e.message ? e.message : String(e); A.step('stopped', { why: why }); say('Not played: ' + why, true); enable(false); }
})();
