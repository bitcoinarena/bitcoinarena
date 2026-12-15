// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// UP OR DOWN v30 AS A HOSTED CLIENT WITH THE 1.9 SCREEN (kanban #5126, the owner 2026-12-15: "Es muss auch die alte UI her aus 1.9, die war
// perfekt, nicht das was wir jetzt haben"): version 26's market screen (its React view, lib/updown-view-v26.js, and its script,
// updown-v30-market.js) over version 28/29's hosting, order and settlement - nothing of 2.0 underneath changes:
//
//   - the round, its game and its committee as hosted.js reads them (the handoff, the developer-signed manifest, the round from its seats);
//   - the book of the round as most of its seats hand it (GET /book, grouped byte for byte - the rule of updown.js priceNow, kanban #4769);
//   - an order (market or limit, the amount the player sets) goes to the login page as v28/v29's does: ARENA_HOSTED.askOrder({ side, price,
//     size, expiry }) - the lobby that frames this client confirms it in its own overlay, in the same tab (hosted.js, kanban #5126); the page
//     makes the entry, its locks and its hand-over to the seats. This client never sees money;
//   - the outcome as more than half of the round's seats name it (GET /outcome, updown.js agreedOutcome, kanban #4780); each order's result
//     from the round's book positions; the login page reads the result and the payout from the committee itself.
//
// What 1.9's screen did through the lobby and a hosted client cannot: Cancel and Sell (an order's key is the login page's) are not offered;
// the live BTC price and the price to beat are not shown (no exchange is asked, ruling 12099 (1)). The pure parts are on window.ARENA_UPDOWN_V30.
(function () {
  'use strict';
  var W = typeof window !== 'undefined' ? window : globalThis;
  var SCALE = 100000, SHARE = 1000;
  /** The outcome more than half of the round's seats name (updown.js agreedOutcome, kanban #4780): { outcome, label, seats, final, finalAtMs } or null. */
  function agreedOutcome(answers, seats) {
    var all = answers || [], committee = Math.max(all.length, Math.floor(Number(seats)) || 0);
    var named = all.filter(function (a) { return a && Number.isInteger(a.outcome); });
    if (!named.length) return null;
    var by = {};
    named.forEach(function (a) { by[a.outcome] = (by[a.outcome] || 0) + 1; });
    var best = Object.keys(by).sort(function (x, y) { return by[y] - by[x]; })[0];
    if (by[best] * 2 <= committee) return null;
    var same = named.filter(function (a) { return String(a.outcome) === best; });
    var finalAt = same.map(function (a) { return Number(a.finalAtMs); }).filter(function (n) { return n > 0; }).sort(function (x, y) { return x - y; });
    return { outcome: Number(best), label: same[0].label || null, seats: by[best], final: same.filter(function (a) { return a.final === true; }).length * 2 > committee,
      finalAtMs: finalAt.length ? finalAt[Math.floor(finalAt.length / 2)] : 0 };
  }
  /** THE BOOK MOST SEATS HAND (kanban #4769): grouped byte for byte, the largest group (a tie: the fuller), at least two seats - one of a one-seat committee. */
  function majorityBook(books, seats) {
    var groups = {}, best = null;
    var size = function (b) { return (b.batches || []).length + (b.positions || []).length + ((b.levels && b.levels.buys) || []).length + ((b.levels && b.levels.sells) || []).length; };
    (books || []).forEach(function (b) {
      if (!b || typeof b !== 'object') return;
      var k; try { k = JSON.stringify(b); } catch (e) { return; }
      var g = groups[k] || (groups[k] = { b: b, n: 0 });
      g.n++;
    });
    Object.keys(groups).forEach(function (k) { var g = groups[k]; if (!best || g.n > best.n || (g.n === best.n && size(g.b) > size(best.b))) best = g; });
    return best && best.n >= (Number(seats) === 1 ? 1 : 2) ? best.b : null;
  }
  /**
   * THE ORDER 1.9's SHEET ASKS, AS 2.0 TAKES IT: v26 hands (side, limit price on the scale, expiry ms or 0, its amount in msat); the order request
   * names shares - the most whose whole cost at the limit, the market's fee on it, stays within the amount (`most({ size, price })`, arena-client
   * confirmOrderMost, as updown.js marketOrderOf). null when the amount buys no share.
   */
  function orderOf(o) {
    var price = Math.round(Number(o.limitPrice)), stake = Math.floor(Number(o.stakeMsat) / 1000);
    if (!(price >= 1 && price < SCALE) || !(stake >= 1)) return null;
    var size = Math.floor(stake * SCALE / price);
    while (size > 0 && o.most({ size: size, price: price }) > stake) size--;
    if (size < 1) return null;
    var expiry = Math.floor(Number(o.expiryMs) || 0);
    return { side: Number(o.side), price: price, size: size, expiry: expiry > 0 ? expiry : 0, costSats: o.most({ size: size, price: price }) };
  }
  /**
   * AN ORDER'S LINE FOR 1.9's MY ORDERS (the page's line v26 read, HISTORY.resultOf): open until the outcome stands; then settled (paid what its
   * shares of the outcome pay, against what it cost) when the book holds its position, refunded when nothing of it filled.
   */
  function lineOf(order, outcome, position) {
    var base = { entry: order.entry, round: order.round, pick: order.pick, text: 'order', state: 'open' };
    if (!outcome) return base;
    var fin = { final: !!outcome.final, finalAtMs: Number(outcome.finalAtMs) || 0 };
    var sh = position && Array.isArray(position.shares) ? position.shares.map(Number) : null;
    var cost = position ? Number(position.cost || 0) : 0;
    if (!sh || !(cost > 0)) return Object.assign(base, fin, { state: 'refunded' });
    return Object.assign(base, fin, { state: 'settled', payoutMsat: Math.max(0, sh[outcome.outcome] || 0), netMsat: cost });
  }
  var keptKey = function (round) { return 'arena.hosted.updown30.' + round; };
  W.ARENA_UPDOWN_V30 = { agreedOutcome: agreedOutcome, majorityBook: majorityBook, orderOf: orderOf, lineOf: lineOf, keptKey: keptKey, SHARE: SHARE };
  if (typeof document === 'undefined' || !W.ARENACLIENT || !W.ARENA_HOSTED || !W.ARENA_HOSTED.ready) return;

  // ------------------------------------------------------------ the page
  var C = W.ARENACLIENT, H = W.ARENA_HOSTED;
  var say = function (t, bad) { var el = document.getElementById('say'); if (el) { el.textContent = t; el.className = 'v30-say' + (bad ? ' bad' : ''); } };
  var store = null; try { store = W.sessionStorage; } catch (e) { store = null; }
  var back = document.getElementById('back');
  if (back) back.onclick = function () { H.back('the player'); };

  H.ready.then(function () {
    var h = H.handoff, round = H.round, m = H.game && H.game.manifest;
    if (!m || !Array.isArray(m.outcomes) || m.outcomes.length !== 2) throw new Error('this round\'s game names no two outcomes in its signed terms');
    if (typeof W.ARENA_UPDOWN_MARKET !== 'function') throw new Error('the market screen did not load');
    var close = Number(round.entryCloseMs), book = round.marketKind === 'book';
    var t = m.marketTerms || {};
    var fees = { node: Number.isInteger(t.nodeFeeBps) ? t.nodeFeeBps : 50, donation: Number.isInteger(t.donationBps) ? t.donationBps : 50, reserve: 0 };
    var framed = !!(H.framedBy && H.framedBy(W));
    var where = framed ? 'confirm it in your lobby' : 'confirm it in your login page\'s window';
    // this tab's orders of the round (no key in them: the entry, the side, the limit, the amount) - a reload goes on
    var kept = function () { try { return JSON.parse(store.getItem(keptKey(h.round)) || '[]') || []; } catch (e) { return []; } };
    var orders = kept();
    var keep = function () { try { store.setItem(keptKey(h.round), JSON.stringify(orders)); } catch (e) { /* this load only */ } };
    var join = null, lastBook = null, outcome = null;
    var row = function () { return { id: h.round, entryCloseMs: close, joinable: Date.now() < close, free: !book && H.stakeSatsOf(round) === 0 }; };
    var readBook = function () {
      return Promise.all(H.seats.map(function (s) {
        return fetch(s + '/book?round=' + h.round, { signal: AbortSignal.timeout(6000), cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }, function () { return null; });
      })).then(function (b) { var got = majorityBook(b, H.seats.length); if (got) lastBook = got; return got; });
    };
    var positionOf = function (entry) { return ((lastBook && lastBook.positions) || []).find(function (p) { return p && p.entry === entry; }) || null; };
    var market = {
      // 1.9's order (v26 on.go): asked on the tap itself - framed, the lobby's overlay; on its own, the login page's window
      order: function (id, pick, limitPrice, orderExpiryMs, stakeMsat) {
        if (id !== h.round || Date.now() >= close) { join = { round: id, state: 'refused', why: 'this window takes no order any more' }; return true; }
        var asked;
        if (book) {
          var o = orderOf({ side: pick, limitPrice: limitPrice, expiryMs: orderExpiryMs, stakeMsat: stakeMsat, most: function (x) { return C.confirmOrderMost(x); } });
          if (!o) { join = { round: id, state: 'refused', why: 'that amount buys no share at that price' }; return true; }
          H.step('order', o);
          asked = H.askOrder({ side: o.side, price: o.price, size: o.size, expiry: o.expiry });
          stakeMsat = o.costSats * 1000;
        } else asked = H.askStake({ stake: H.stakeSatsOf(round), pick: pick });
        join = { round: id, state: 'joining', stage: where };
        asked.then(function (a) {
          if (!a.ok || !a.result || !/^[0-9a-f]{64}$/.test(String(a.result.entry))) { join = { round: id, state: 'refused', why: a.why || 'your login page made no entry' }; return; }
          join = { round: id, state: 'joined' };
          orders.push({ entry: a.result.entry, round: id, pick: pick, limitPrice: limitPrice, orderExpiryMs: Number(orderExpiryMs) || 0, placedMs: Date.now(), stakeMsat: Number(stakeMsat),
            entryCloseMs: close, cancelled: false, timing: {}, canSell: false, sells: [] });
          keep();
          H.step('entered', { entry: a.result.entry.slice(0, 16), side: pick });
        }, function (e) { join = { round: id, state: 'refused', why: e && e.message ? e.message : String(e) }; });
        return true;
      },
      book: function (id) { return id === h.round ? readBook() : Promise.resolve(null); },
      orders: function () { return orders.slice(); },
      exchange: function (el, opts) {
        if (!C.mountExchange) return null;
        return C.mountExchange({ el: el, outcomes: m.outcomes.slice(), fetchBook: function () { return readBook(); }, onPrice: opts && opts.onPrice || null,
          label: opts && opts.label || null, everyMs: 3000, closeMs: function () { return close; } });
      },
    };
    var A = {
      clientHash: (H.handoff && H.handoff.client) || '', game: { id: h.game, outcomes: m.outcomes.slice(), fees: fees },
      back: function () { H.back('the player'); },
      rows: function () { return [row()]; }, allRows: function () { return [row()]; },
      state: function () { return { join: join, picks: orders.map(function (o) { return lineOf(o, outcome, positionOf(o.entry)); }) }; },
      market: market,
    };
    say('');
    H.step('choose', { window: close, book: book, framed: framed });
    W.ARENA_UPDOWN_MARKET(A);
    W.ARENA_UPDOWN_V30.live = { A: A, orders: orders, join: function () { return join; }, outcome: function () { return outcome; } };
    // THE WINDOW'S END: the outcome as most of the round's seats hold it; then back to the lobby, which goes on to the next window
    var t0 = Date.now();
    var poll = function () {
      if (Date.now() < close) { setTimeout(poll, Math.min(5000, close - Date.now() + 50)); return; }
      if (!orders.length) { H.step('window over', { orders: 0 }); setTimeout(function () { H.back('window over'); }, 3000); return; }
      Promise.all(H.seats.map(function (s) {
        return fetch(s + '/outcome?round=' + h.round, { signal: AbortSignal.timeout(6000), cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }, function () { return null; });
      })).then(function (answers) {
        var o = agreedOutcome(answers, H.seats.length);
        if (o) {
          outcome = o;
          H.step('decided', o);
          return readBook().then(function () { setTimeout(function () { H.back('window over'); }, 12000); });
        }
        if (Date.now() - Math.max(t0, close) > 900000) { H.step('decided', { none: true }); setTimeout(function () { H.back('window over'); }, 5000); return null; }
        setTimeout(poll, 5000);
        return null;
      }).catch(function () { setTimeout(poll, 5000); });
    };
    poll();
  }).catch(function (e) { var why = e && e.message ? e.message : String(e); H.step('stopped', { why: why }); say('Not played: ' + why, true); });
})();
