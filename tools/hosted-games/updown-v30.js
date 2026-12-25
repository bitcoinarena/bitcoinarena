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
//   - Cancel and Sell (kanban #5126): the order's key is the login page's, so each goes to it as the order does (askCancel, askSell) - offered
//     only once the framing lobby names those kinds in its arena-confirm-ready (hosted.js onLobbyKinds); a lobby that does not, none;
//   - the BTC price (kanban #5126, the owner: "warum kein BTC-Preis"): the round's own seats' attested price samples (GET /price-samples, as
//     hosted Next Block reads them, tools/hosted-nextblock/prices.js), each sample as most of the round's seats hand it: "price to beat" the
//     window's first (tick 0), "BTC now" its newest. No exchange is asked (ruling 12099 (1)); seats that serve none: both not known.
// The pure parts are on window.ARENA_UPDOWN_V30.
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
  /**
   * THE WINDOW'S PRICES FROM THE ROUND'S SEATS (kanban #5126): `answers` their GET /price-samples ({ samples: [{ tick, priceCents }] }); a sample
   * counts when as many seats hand the same cents at its tick as a book needs (majorityBook's rule: two, one of a one-seat committee).
   * -> { beat: cents at tick 0 or null, now: the newest agreed cents or null, tick, beatTick }.
   * WHEN SAMPLE 0 DID NOT STAND (v32, kanban #5126, live 2026-12-16 10:30 window: 3 of the 5 readings it needs - three seats had no reading of
   * their own at that moment - and the price to beat said "…" for the whole window): the earliest agreed sample of the window's first 30 s
   * (tick <= BEAT_FALLBACK_TICKS) stands in, and `beatTick` says which, so the screen marks it as read later than the window's start.
   */
  // a sample's tick is k x 300 (5 s of round time, price-sample.js sampleTick); the first 30 s of a window are ticks 0..1800
  var BEAT_FALLBACK_TICKS = 1800, TICKS_PER_SECOND = 60;
  function pricesOf(answers, seats) {
    var by = {}, need = Number(seats) === 1 ? 1 : 2;
    (answers || []).forEach(function (a) {
      var seen = {};
      ((a && Array.isArray(a.samples)) ? a.samples : []).forEach(function (x) {
        var t = Number(x && x.tick), c = Number(x && x.priceCents);
        if (!Number.isSafeInteger(t) || t < 0 || !Number.isSafeInteger(c) || c <= 0 || seen[t]) return;
        seen[t] = true;
        var k = t + ':' + c; by[k] = (by[k] || 0) + 1;
      });
    });
    var agreed = {};
    Object.keys(by).forEach(function (k) { if (by[k] >= need) { var p = k.split(':'), t = Number(p[0]); if (!(t in agreed) || by[k] > agreed[t].n) agreed[t] = { c: Number(p[1]), n: by[k] }; } });
    var ticks = Object.keys(agreed).map(Number).sort(function (x, y) { return x - y; });
    var first = ticks.length && ticks[0] <= BEAT_FALLBACK_TICKS ? ticks[0] : null;
    return { beat: first !== null ? agreed[first].c : null, beatTick: first, now: ticks.length ? agreed[ticks[ticks.length - 1]].c : null, tick: ticks.length ? ticks[ticks.length - 1] : null };
  }
  /**
   * AN ORDER'S EXPIRY AS THE LOGIN PAGE MADE IT (v32, kanban #5126, live 2026-12-16: the lock took 128 s, the entry was made at 10:44:45 with
   * the 60 s life counted from then (the page's #4901), and this client kept the expiry it had asked, 10:43 - so Cancel never showed): the life
   * asked (`expiryMs` - `askedMs`) counted from the answer (`answeredMs`). An order asked with no expiry keeps none.
   */
  function expiryAfterAnswer(expiryMs, askedMs, answeredMs) {
    var e = Number(expiryMs) || 0, life = e - Number(askedMs);
    return e > 0 && life > 0 ? Number(answeredMs) + life : e;
  }
  var keptKey = function (round) { return 'arena.hosted.updown30.' + round; };
  W.ARENA_UPDOWN_V30 = { agreedOutcome: agreedOutcome, majorityBook: majorityBook, orderOf: orderOf, lineOf: lineOf, pricesOf: pricesOf, keptKey: keptKey, SHARE: SHARE,
    expiryAfterAnswer: expiryAfterAnswer, TICKS_PER_SECOND: TICKS_PER_SECOND };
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
        var askedMs = Date.now();
        asked.then(function (a) {
          if (!a.ok || !a.result || !/^[0-9a-f]{64}$/.test(String(a.result.entry))) { join = { round: id, state: 'refused', why: a.why || 'your login page made no entry' }; return; }
          join = { round: id, state: 'joined' };
          orders.push({ entry: a.result.entry, round: id, pick: pick, limitPrice: limitPrice, orderExpiryMs: expiryAfterAnswer(orderExpiryMs, askedMs, Date.now()), placedMs: Date.now(), stakeMsat: Number(stakeMsat),
            entryCloseMs: close, cancelled: false, timing: {}, canSell: false, sells: [] });
          keep();
          H.step('entered', { entry: a.result.entry.slice(0, 16), side: pick });
        }, function (e) { join = { round: id, state: 'refused', why: e && e.message ? e.message : String(e) }; });
        return true;
      },
      book: function (id) { return id === h.round ? readBook() : Promise.resolve(null); },
      orders: function () { var sell = !!market.sell; return orders.map(function (o) { return Object.assign({}, o, { canSell: sell && !o.cancelled }); }); },
      exchange: function (el, opts) {
        if (!C.mountExchange) return null;
        return C.mountExchange({ el: el, outcomes: m.outcomes.slice(), fetchBook: function () { return readBook(); }, onPrice: opts && opts.onPrice || null,
          label: opts && opts.label || null, everyMs: 3000, closeMs: function () { return close; } });
      },
    };
    // CANCEL AND SELL THROUGH THE LOGIN PAGE (kanban #5126), offered once the lobby names them; 1.9's answers: { ok, why, seats }
    var orderOfEntry = function (e) { return orders.find(function (o) { return o.entry === e; }) || null; };
    var cancel = function (entry) {
      var o = orderOfEntry(entry);
      if (!o) return Promise.resolve({ ok: false, why: 'this tab placed no such order' });
      return H.askCancel({ entry: entry }).then(function (a) {
        if (a.ok) { o.cancelled = true; keep(); }
        return { ok: !!a.ok, why: a.why || null, seats: [] };
      }, function (e) { return { ok: false, why: e && e.message ? e.message : String(e), seats: [] }; });
    };
    var sell = function (entry, outcome, price, sharesMsat) {
      var o = orderOfEntry(entry);
      if (!o) return Promise.resolve({ ok: false, why: 'this tab placed no such order' });
      var size = Math.floor(Number(sharesMsat) / SHARE);
      return H.askSell({ entry: entry, side: Number(outcome), price: Math.round(Number(price)), size: size }).then(function (a) {
        if (!a.ok) return { ok: false, why: a.why || 'not sold', seats: [] };
        var id = a.result && typeof a.result.id === 'string' ? a.result.id : 's' + Date.now().toString(36);
        o.sells = (o.sells || []).concat([{ id: id, outcome: Number(outcome), price: String(price), sharesMsat: String(size * SHARE), atMs: Date.now() }]);
        keep();
        return { ok: true, seats: [], id: id };
      }, function (e) { return { ok: false, why: e && e.message ? e.message : String(e), seats: [] }; });
    };
    if (H.onLobbyKinds) H.onLobbyKinds(function (kinds) {
      if (kinds.indexOf('cancel') >= 0) market.cancel = cancel; else delete market.cancel;
      if (kinds.indexOf('sell') >= 0) market.sell = sell; else delete market.sell;
    });
    // THE WINDOW'S PRICES (kanban #5126): read from the round's seats at most every 5 s (the screen asks every 5 s)
    var priced = { at: 0, got: null };
    var prices = function () {
      if (Date.now() - priced.at < 4000 && priced.got) return Promise.resolve(priced.got);
      priced.at = Date.now();
      return Promise.all(H.seats.map(function (s) {
        return fetch(s + '/price-samples?round=' + h.round, { signal: AbortSignal.timeout(6000), cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }, function () { return null; });
      })).then(function (a) {
        var p = pricesOf(a, H.seats.length), out = {};
        if (p.beat !== null) { out.beat = p.beat; out.beatAtMs = close - (Number(m.roundPeriodMs) || 900000) + Math.round(p.beatTick / TICKS_PER_SECOND) * 1000; }
        if (p.now !== null) out.now = p.now;
        priced.got = out;
        return out;
      });
    };
    var A = {
      prices: function () { return prices(); },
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
    // THE WINDOW'S END: BACK TO THE LOBBY AT ONCE (v32, kanban #5126, live 2026-12-16 10:45: with an order the frame waited for the outcome and
    // said "No window is open on these nodes right now" while the 10:45 window was open - a handoff names one round, and only the lobby makes
    // the next one's). The lobby gets the way back (arena-hosted-back, why 'window over') and frames the next window; the order's outcome is
    // the lobby's to show (its result card, My orders)
    var poll = function () {
      if (Date.now() < close) { setTimeout(poll, Math.min(5000, close - Date.now() + 50)); return; }
      H.step('window over', { orders: orders.length });
      H.back('window over');
    };
    poll();
  }).catch(function (e) { var why = e && e.message ? e.message : String(e); H.step('stopped', { why: why }); say('Not played: ' + why, true); });
})();
