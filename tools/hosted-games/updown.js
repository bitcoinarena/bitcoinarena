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
//      once more than half of the round's seats agree on it (kanban #4780) - the login page reads the result and the payout from the
//      committee itself.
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
  // MORE THAN HALF OF THE ROUND'S SEATS, NOT OF THOSE THAT NAMED ONE (kanban #4780): until the drawn attestors have signed, the honest
  // seats answer { state: 'OPEN' } with no outcome, so counting only the answers that named one let one hostile seat's early "outcome"
  // be "agreed" (1 of 1) - the player was shown a verdict and sent back before the real one. The count is against the whole committee
  // (`seats`, the round's seats asked; at least every answer slot, silent and OPEN seats included); short of that, the poll goes on.
  /** The outcome the round's seats agree on: { outcome, label, seats } once more than half of its seats name one, else null. */
  function agreedOutcome(answers, seats) {
    var all = answers || [], committee = Math.max(all.length, Math.floor(Number(seats)) || 0);
    var named = all.filter(function (a) { return a && Number.isInteger(a.outcome); });
    if (!named.length) return null;
    var by = {};
    named.forEach(function (a) { by[a.outcome] = (by[a.outcome] || 0) + 1; });
    var best = Object.keys(by).sort(function (x, y) { return by[y] - by[x]; })[0];
    if (by[best] * 2 <= committee) return null;
    var one = named.find(function (a) { return String(a.outcome) === best; });
    return { outcome: Number(best), label: one.label || null, seats: by[best] };
  }
  // A BOOK ROUND'S BUTTONS ARE MARKET ORDERS (kanban #4414, #4410 ruling 12921 point 3; §0A.7b.4a): "an order at most 10c over the price now
  // with a 60 s expiry", the chosen stake as its amount. The price now is the round's own: the clearing price of its newest certified batch
  // as its seats hand the book (GET /book), the side's (outcome 1 is the scale less outcome 0's); no batch yet, half the scale.
  var SCALE = 100000, OVER = 10000, EXPIRY_MS = 60000;
  // THE BOOK MOST SEATS HAND, NOT THE FULLEST (kanban #4769, gap in #3023): the books are unsigned, and one seat that padded its book with
  // one made-up batch was always the fullest and set the limit of every market order a tap places (a fake 89,999: the player pays up to
  // 99.99c; a fake 1: no order ever fills). The seats' batches are grouped byte for byte; the largest group wins (a tie: the fuller book),
  // and it counts only when at least two seats hand it - or the one seat of a one-seat committee (`seats`, the round's seats asked);
  // otherwise half the scale, as with no batch yet.
  /** The price now of `side` from the books the seats handed ([{ batches: [{ price }] }]): the book most seats hand, its newest batch. */
  function priceNow(books, side, seats) {
    var groups = {}, best = null;
    (books || []).forEach(function (b) {
      if (!b || !Array.isArray(b.batches)) return;
      var k; try { k = JSON.stringify(b.batches); } catch (e) { return; }
      var g = groups[k] || (groups[k] = { batches: b.batches, n: 0 });
      g.n++;
    });
    Object.keys(groups).forEach(function (k) {
      var g = groups[k];
      if (!best || g.n > best.n || (g.n === best.n && g.batches.length > best.batches.length)) best = g;
    });
    if (best && best.n < (Number(seats) === 1 ? 1 : 2)) best = null;
    var last = best && best.batches.length ? Number(best.batches[best.batches.length - 1].price) : NaN;
    if (!(last >= 1 && last < SCALE)) return SCALE / 2;
    return side === 1 ? SCALE - last : last;
  }
  /**
   * The market order a tap places: { side, price, size, expiry } - its limit 10c over the price now (inside the scale), the most shares whose
   * whole cost at that limit, the market's 1 % fee on it, stays within the stake (`most({ size, price })`, arena-client confirmOrderMost), expiring
   * 60 s from now. null when the stake buys no share.
   */
  function marketOrderOf(o) {
    var price = Math.min(SCALE - 1, Math.max(1, Math.round(o.priceNow) + OVER)), stake = Math.floor(Number(o.stakeSats) || 0);
    var size = Math.floor(stake * SCALE / price);
    while (size > 0 && o.most({ size: size, price: price }) > stake) size--;
    if (size < 1) return null;
    return { side: o.side, price: price, size: size, expiry: Math.floor(Number(o.nowMs)) + EXPIRY_MS };
  }
  var keptKey = function (round) { return 'arena.hosted.updown.' + round; };
  W.ARENA_UPDOWN = { windowOf: windowOf, agreedOutcome: agreedOutcome, keptKey: keptKey, priceNow: priceNow, marketOrderOf: marketOrderOf };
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
          var o = Date.now() >= w.endMs ? agreedOutcome(answers, A.seats.length) : null;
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
    var book = round.marketKind === 'book';
    if (book) say('Pick a side: it goes in as a market order at the price now (at most 10c over it, for 60 s), your stake as its amount. Your login page shows it and asks you to confirm.');
    // the book as the round's seats hold it, read before the tap: the window a tap opens must open on the tap itself (no wait before it)
    var books = [];
    var readBook = function () {
      return Promise.all(A.seats.map(function (s) {
        return fetch(s + '/book?round=' + h.round, { signal: AbortSignal.timeout(6000), cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }, function () { return null; });
      })).then(function (b) { books = b.filter(Boolean); });
    };
    if (book) { readBook(); var reading = setInterval(function () { if (Date.now() >= Number(round.entryCloseMs)) clearInterval(reading); else readBook(); }, 10000); }
    buttons.forEach(function (b, side) {
      b.onclick = function () {
        var asked;
        if (book) {
          var o = marketOrderOf({ side: side, priceNow: priceNow(books, side, A.seats.length), stakeSats: stake, nowMs: Date.now(), most: function (x) { return C.confirmOrderMost(x); } });
          if (!o) { say('Your stake buys no share at the price now.', true); return; }
          A.step('order', o);
          asked = A.askOrder(o);
        } else asked = A.askStake({ stake: stake, pick: side });
        enable(false);
        say('Confirm your ' + (book ? 'order' : 'pick') + ' in your login page\'s window …');
        asked.then(function (a) {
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
