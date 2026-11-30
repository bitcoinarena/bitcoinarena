// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// UP OR DOWN AS A HOSTED CLIENT (kanban #3981, #3925 step 7, spec §25B, §0A.7a): one market window at a node's own address.
//
//   1. the market as its round's committee holds it: the outcomes' labels from the game's signed terms (its manifest, fetchGames), the
//      window from the round's contract (its entry close on the market's grid: the window ends there);
//   2. the player picks a side here and the stake request goes to the login page's own window as a PICK (ruling 12093: the outcome
//      index; a pick is not hidden, so the page shows the side by its label from the game's signed terms and the player confirms that);
//      the page makes the entry, its locks and its hand-over to the seats. This client never sees money;
//   3. at the window's end the round's drawn attestors sign its outcome; it is read here from the round's seats (GET /outcome) and shown
//      once the seats that answered agree on it - the login page reads the result and the payout from the committee itself.
//
// Nothing outside the round is asked: the price the market is decided by is the attestors' (the committee's own readings), never an
// exchange's from this page (ruling 12099 (1)). The pure parts are on window.ARENA_UPDOWN.
(function () {
  'use strict';
  var W = typeof window !== 'undefined' ? window : globalThis;
  /** The market's window from its round's entry close and its period: { startMs, endMs } (attested.js marketWindowOf), or null off the grid. */
  function windowOf(entryCloseMs, periodMs) {
    var close = Number(entryCloseMs), p = Number(periodMs);
    if (!(p > 0) || !(close > 0) || close % p !== 0) return null;
    return { startMs: close - p, endMs: close };
  }
  /** The outcome the answering seats agree on: { outcome, label, seats } once more than half of those that answered name one, else null. */
  function agreedOutcome(answers) {
    var named = (answers || []).filter(function (a) { return a && Number.isInteger(a.outcome); });
    if (!named.length) return null;
    var by = {};
    named.forEach(function (a) { by[a.outcome] = (by[a.outcome] || 0) + 1; });
    var best = Object.keys(by).sort(function (x, y) { return by[y] - by[x]; })[0];
    if (by[best] * 2 <= named.length) return null;
    var one = named.find(function (a) { return String(a.outcome) === best; });
    return { outcome: Number(best), label: one.label || null, seats: by[best] };
  }
  var keptKey = function (round) { return 'arena.hosted.updown.' + round; };
  W.ARENA_UPDOWN = { windowOf: windowOf, agreedOutcome: agreedOutcome, keptKey: keptKey };
  if (typeof document === 'undefined' || !W.ARENACLIENT || !W.ARENA_HOSTED || !W.ARENA_HOSTED.ready) return;

  // ------------------------------------------------------------ the page
  var C = W.ARENACLIENT, A = W.ARENA_HOSTED;
  var $ = function (id) { return document.getElementById(id); };
  var say = function (t, bad) { var el = $('say'); if (el) { el.textContent = t; el.className = bad ? 'bad' : ''; } };
  var store = null; try { store = W.sessionStorage; } catch (e) { store = null; }
  var kept = function (round) { try { return JSON.parse(store.getItem(keptKey(round)) || 'null'); } catch (e) { return null; } };
  var keep = function (round, v) { try { store.setItem(keptKey(round), JSON.stringify(v)); } catch (e) { /* no storage */ } };
  $('back').onclick = function () { A.back('the player'); };
  var buttons = [0, 1].map(function (i) { return $('side-' + i); });
  var enable = function (on) { buttons.forEach(function (b) { b.disabled = !on; }); };
  enable(false);

  A.ready.then(function () {
    var h = A.handoff, round = A.round, m = A.game && A.game.manifest;
    if (!m || !Array.isArray(m.outcomes) || m.outcomes.length !== 2) throw new Error('this round\'s game names no two outcomes in its signed terms');
    var labels = m.outcomes.slice();
    buttons.forEach(function (b, i) { b.textContent = (i === 0 ? '▲ ' : '▼ ') + labels[i]; });
    var w = windowOf(round.entryCloseMs, m.roundPeriodMs);
    if (!w) throw new Error('this round\'s entry close is not on its market\'s grid');
    var stake = A.stakeSatsOf(round);
    $('stake').textContent = stake ? stake.toLocaleString('en-US') + ' sat' : 'free';
    $('stake').className = 'chip ' + (stake ? 'paid' : 'free');
    $('who').textContent = 'Market ' + h.round.slice(0, 8) + ' · hosted by node ' + h.hoster.slice(0, 8) + ' at ' + location.host + ' (rank ' + h.rank + ') · operated by '
      + h.committee.length + ' nodes';
    $('price').textContent = (m.marketTerms && m.marketTerms.question) || 'Up or Down?';
    $('strike').textContent = 'Window ' + new Date(w.startMs).toISOString().slice(11, 16) + '–' + new Date(w.endMs).toISOString().slice(11, 16) + ' UTC';
    var countdown = setInterval(function () {
      var left = w.endMs - Date.now();
      $('clock').textContent = left > 0 ? 'Window ends in ' + A.clock(left) : 'Window ended';
      if (left <= 0) clearInterval(countdown);
    }, 250);

    var watch = function (entryHex, side) {
      enable(false);
      buttons[side].classList.add('mine');
      $('mine').textContent = labels[side];
      A.step('entered', { entry: entryHex.slice(0, 16), side: side });
      say('Your pick is in. The round\'s attestors sign the outcome at the window\'s end.');
      var t0 = Date.now();
      return (function poll() {
        return Promise.all(A.seats.map(function (s) {
          return fetch(s + '/outcome?round=' + h.round, { signal: AbortSignal.timeout(6000), cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }, function () { return null; });
        })).then(function (answers) {
          var o = Date.now() >= w.endMs ? agreedOutcome(answers) : null;
          if (o) return o;
          if (Date.now() - Math.max(t0, w.endMs) > 900000) return null;
          return new Promise(function (r) { setTimeout(r, 5000); }).then(poll);
        });
      })().then(function (o) {
        A.outcome = o;
        A.step('decided', o || { none: true });
        if (o) {
          $('outcome').textContent = o.label || labels[o.outcome];
          var won = o.outcome === side;
          $('verdict').textContent = won ? 'You win' : 'You lose';
          $('verdict').className = 'verdict ' + (won ? 'win' : 'loss');
          say('Attested: ' + (o.label || labels[o.outcome]) + ' (as ' + o.seats + ' of the round\'s nodes hold it). Your login page checks it and pays from it. Back to it …');
        } else say('No outcome attested yet: your login page reads it from the round\'s nodes. Back to it …');
        setTimeout(function () { A.back('window over'); }, 5000);
      });
    };
    var k = kept(h.round);
    if (k && /^[0-9a-f]{64}$/.test(String(k.entry)) && Number.isInteger(k.side)) { watch(k.entry, k.side).catch(fail); return; }
    if (Date.now() >= Number(round.entryCloseMs)) { say('This window takes no pick any more.', true); A.step('closed'); return; }
    enable(true);
    A.step('choose');
    say('Pick a side. Your login page then shows your pick and the stake, and asks you to confirm.');
    buttons.forEach(function (b, side) {
      b.onclick = function () {
        enable(false);
        say('Confirm your pick in your login page\'s window …');
        A.askStake({ stake: stake, pick: side }).then(function (a) {
          if (!a.ok || !a.result || !/^[0-9a-f]{64}$/.test(String(a.result.entry))) {
            say('Not entered: ' + (a.why || 'your login page made no entry') + '. Pick again to try once more.', true);
            enable(Date.now() < Number(round.entryCloseMs));
            return null;
          }
          keep(h.round, { entry: a.result.entry, side: side });
          return watch(a.result.entry, side);
        }).catch(fail);
      };
    });
  }).catch(fail);
  function fail(e) { var why = e && e.message ? e.message : String(e); A.step('stopped', { why: why }); say('Not played: ' + why, true); enable(false); }
})();
