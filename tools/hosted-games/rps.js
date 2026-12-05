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
  var keptKey = function (round) { return 'arena.hosted.rps.' + round; };
  W.ARENA_RPS = { MOVES: MOVES, SALT_TAG: SALT_TAG, verdict: verdict, secretOfPkcs8: secretOfPkcs8, saltInput: saltInput, theirMove: theirMove, keptKey: keptKey };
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

  A.ready.then(function () {
    var h = A.handoff, round = A.round, closeMs = Number(round.entryCloseMs);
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
      buttons[move].classList.add('mine');
      $('mine').textContent = GLYPH[move] + ' ' + MOVES[move];
      A.step('entered', { entry: entryHex.slice(0, 16), move: move });
      say('Your move is hidden at the round\'s nodes. It is revealed after the table closes.');
      var wait = Math.max(0, closeMs - Date.now());
      return new Promise(function (r) { setTimeout(r, wait); }).then(function () { return salt; }).then(function (s) {
        A.step('revealing');
        say('Revealing your move once the round\'s nodes have certified who is at the table …');
        // kanban #4381: signed by the session key (a seat takes no unsigned reveal of a version-40 round)
        return C.revealWhenCertified({ roundIdHex: h.round, entryIdHex: entryHex, move: move, salt: s, nodes: A.seats,
          sign: C.revealSignerOfPkcs8 ? C.revealSignerOfPkcs8(h.session) : null,
          committee: (round.nodes || []).map(function (k) { return C.toHex(k); }), verify: A.verify, entryCloseMs: round.entryCloseMs,
          onWait: function () { say('Waiting for the round\'s nodes to certify the table …'); } });
      }).then(function (rv) {
        A.revealed = { void: !!rv.void, notCertified: !!rv.notCertified, why: rv.why || null, seats: (rv.seats || []).map(function (x) { return x.status; }) };
        A.step('revealed', A.revealed);
        if (rv.void || rv.notCertified) { say((rv.why || 'the table was not certified') + '.', true); return null; }
        say('Revealed to ' + (rv.seats || []).filter(function (x) { return x.status === 200 || x.status === 201; }).length + ' nodes. Waiting for your opponent\'s move …');
        var t0 = Date.now();
        return (function poll() {
          return C.revealsOfRound({ roundIdHex: h.round, nodes: A.seats }).then(function (rs) {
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
          $('theirs').textContent = GLYPH[t.move] + ' ' + MOVES[t.move];
          $('verdict').textContent = v === 'win' ? 'You win' : v === 'loss' ? 'You lose' : 'Draw';
          $('verdict').className = 'verdict ' + v;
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
        setTimeout(function () { A.back('round over'); }, 4000);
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
    say('Pick your move. Your login page then asks you to confirm the stake.');
    buttons.forEach(function (b, move) {
      b.onclick = function () {
        enable(false);
        var commit = C.toHex(commitOf(move, s));
        A.commit = commit;
        say('Confirm the stake in your login page\'s window …');
        A.askStake({ stake: stake, commit: commit }).then(function (a) {
          if (!a.ok || !a.result || !/^[0-9a-f]{64}$/.test(String(a.result.entry))) {
            say('Not entered: ' + (a.why || 'your login page made no entry') + '. Pick again to try once more.', true);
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
