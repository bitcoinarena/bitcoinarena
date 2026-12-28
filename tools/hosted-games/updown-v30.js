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
  /** The book without the buys past their own expiry (v35, #5946): a seat lists one until its next batch, and the quote promised its shares. */
  function liveBook(b, nowMs) {
    var lv = b && b.levels;
    if (!lv || !Array.isArray(lv.buys)) return b;
    var on = lv.buys.filter(function (x) { var e = Number(x && x.expiryMs) || 0; return !(e > 0 && e <= nowMs); });
    return on.length === lv.buys.length ? b : Object.assign({}, b, { levels: Object.assign({}, lv, { buys: on }) });
  }
  /**
   * THE ORDER 1.9's SHEET ASKS, AS 2.0 TAKES IT: v26 hands (side, limit price on the scale, expiry ms or 0, its amount in msat); the order request
   * names shares - the most whose whole cost at the limit, the market's fee on it, stays within the amount (`most({ size, price })`, arena-client
   * confirmOrderMost, as updown.js marketOrderOf). null when the amount buys no share. `shares` (a limit order, v35, kanban #3792): the shares the
   * player typed, never more - 10 shares at 60c cost 7 whole sats, and those 7 sats bought 11.
   */
  function orderOf(o) {
    var price = Math.round(Number(o.limitPrice)), stake = Math.floor(Number(o.stakeMsat) / 1000);
    if (!(price >= 1 && price < SCALE) || !(stake >= 1)) return null;
    var size = Math.floor(stake * SCALE / price), typed = Math.floor(Number(o.shares) || 0);
    if (typed > 0 && typed < size) size = typed;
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
   * A SEAT THAT DIED IS NOT WAITED FOR (v35, kanban #6074's case in this game: the hosting seat dies while the window runs). A seat that failed - no
   * answer, a proxy's 502, an answer cut off in the middle - goes to the end of the line for FAILED_MS, so it is asked only when all are.
   */
  var FAILED_MS = 60000, HEDGE_MS = 1500;
  function seatLine(seats, clock) {
    var failed = {};
    return { line: function (turn) {
      var n = seats.length, all = seats.map(function (_, i) { return seats[(i + (turn || 0)) % n]; }), down = function (s) { return failed[s] !== undefined && clock() - failed[s] < FAILED_MS; };
      return all.filter(function (s) { return !down(s); }).concat(all.filter(down));
    }, said: function (s, ok) { if (ok) delete failed[s]; else failed[s] = clock(); } };
  }
  /**
   * THE WINDOW'S PRICES, READ ONCE (v35, kanban #6020: every 5 s all seven seats were asked for the whole window, up to 313 KB an answer; one paid round
   * took 280 to 390 MB for two players). What a seat handed is kept, and it is asked for what came after (`since`, the seat's own door), READ_AGAIN_TICKS
   * back for a sample that stood late. Three seats are asked - two that hand the same cents are what a price needs (pricesOf) - and all of them when those
   * brought no newer agreed price for STALE_MS, or the price to beat has not stood yet at the window's first tick. Once two seats answered, the others
   * get HEDGE_MS more; what comes later is kept for the next read. `ask(seat, since)` -> { samples } or null.
   */
  var PRICE_SEATS = 3, READ_AGAIN_TICKS = 600, STALE_MS = 12000;
  function priceReader(seats, ask, now, wait) {
    var held = {}, at = { tick: null, ms: null, beatTick: null }, tried = false, clock = now || function () { return Date.now(); };
    var later = wait || function (f, ms) { setTimeout(f, ms); }, who = seatLine(seats, clock);
    var newest = function (s) { return held[s] ? Object.keys(held[s]).reduce(function (m, t) { return Math.max(m, Number(t)); }, -1) : -1; };
    return function () {
      var stale = at.ms === null ? tried : clock() - at.ms > STALE_MS, first = tried && at.beatTick !== 0 && (at.tick === null || at.tick <= 2 * BEAT_FALLBACK_TICKS);
      var asked = stale || first ? seats : who.line(0).slice(0, PRICE_SEATS), good = 0, left = asked.length;
      tried = true;
      return new Promise(function (resolve) {
        asked.forEach(function (s) {
          var top = newest(s), since = first || top < 0 ? 0 : Math.max(0, top - READ_AGAIN_TICKS);
          var end = function () { left--; if (left === 0) resolve(); else if (good === 2) later(resolve, HEDGE_MS); };
          Promise.resolve(ask(s, since)).then(function (a) {
            var ok = !!(a && Array.isArray(a.samples));
            who.said(s, ok); if (ok) good++;
            (ok ? a.samples : []).forEach(function (x) { if (x && Number.isSafeInteger(Number(x.tick)) && Number(x.tick) >= 0) (held[s] = held[s] || {})[Number(x.tick)] = x.priceCents; });
          }).catch(function () { who.said(s, false); /* that seat says nothing this time */ }).then(end);
        });
      }).then(function () {
        var p = pricesOf(seats.map(function (s) { return held[s] ? { samples: Object.keys(held[s]).map(function (t) { return { tick: Number(t), priceCents: held[s][t] }; }) } : null; }), seats.length);
        if (p.tick !== null && (at.tick === null || p.tick > at.tick)) { at.tick = p.tick; at.ms = clock(); }
        at.beatTick = p.beatTick;
        return p;
      });
    };
  }
  /**
   * THE BOOK, READ WHEN IT CHANGED (v35, kanban #6020: every 3 s the market screen asked all seven seats for the whole book, and on a wide screen the
   * chart asked them all once more). THE RULE IS NOT WEAKER THAN majorityBook OVER ALL SEATS: a new book stands when more than half of the round's seats
   * hand it byte for byte - no answer of the others can make a larger group - and where the first ones asked differ, fail or take longer than HEDGE_MS,
   * the rest are asked too and majorityBook decides over all of them, as before. Between that, for BOOK_SURE_MS at most, ONE seat is asked, another one
   * each time: while it hands the very bytes of the book that stands, that book stands; anything else, and the seats are asked again. So one seat never
   * changes the book, and can hold a new one back for one read only. Two askers within BOOK_GAP_MS share one read.
   * `ask(seat)` -> the seat's book or null. read(): the book or null (not enough seats agree). read.again(): the next read asks the seats (own order in).
   */
  var BOOK_SURE_MS = 12000, BOOK_GAP_MS = 2000;
  function bookReader(seats, ask, now, wait) {
    var n = seats.length, most = Math.floor(n / 2) + 1, turn = 0, held = null, going = null, readAt = null;
    var clock = now || function () { return Date.now(); }, later = wait || function (f, ms) { setTimeout(f, ms); }, who = seatLine(seats, clock);
    var one = function (s) {
      return Promise.resolve(ask(s)).then(function (b) { var ok = !!b && typeof b === 'object'; who.said(s, ok); return ok ? b : null; }).catch(function () { who.said(s, false); return null; });
    };
    var full = function (line, firstAnswer) {
      return new Promise(function (resolve) {
        var got = [], by = {}, asked = 0, answered = 0, ended = false, open = {};
        var end = function () { if (ended) return; ended = true; var b = majorityBook(got, n); if (b) held = { book: b, key: JSON.stringify(b), at: clock() }; resolve(b); };
        var take = function (b) {
          answered++;
          if (b) { var k = JSON.stringify(b); got.push(b); by[k] = (by[k] || 0) + 1; if (by[k] >= most) { end(); return; } }
          if (!b || Object.keys(by).length > 1) askUpTo(n);
          if (answered === n) end();
        };
        var askUpTo = function (m) { while (!ended && asked < m) askOne(line[asked++]); };
        var askOne = function (s) { open[s] = true; one(s).then(function (b) { delete open[s]; take(b); }); };
        if (firstAnswer !== undefined) { asked = 1; take(firstAnswer); }
        askUpTo(most);
        later(function () { if (!ended) { Object.keys(open).forEach(function (s) { who.said(s, false); }); askUpTo(n); } }, HEDGE_MS);
      });
    };
    var step = function () {
      var line = who.line(turn++ % n);
      if (!held || clock() - held.at >= BOOK_SURE_MS) return full(line);
      return new Promise(function (resolve) {
        var on = false, go = function (f) { if (!on) { on = true; resolve(f()); } };
        one(line[0]).then(function (b) { go(function () { return b && JSON.stringify(b) === held.key ? held.book : full(line, b); }); });
        later(function () { go(function () { who.said(line[0], false); return full(line.slice(1).concat(line[0])); }); }, HEDGE_MS);
      });
    };
    var read = function () {
      if (going) return going;
      if (held && readAt !== null && clock() - readAt < BOOK_GAP_MS) return Promise.resolve(held.book);
      readAt = clock();
      going = step().then(function (b) { going = null; return b; }, function () { going = null; return null; });
      return going;
    };
    read.again = function () { if (held) held.at = -Infinity; readAt = null; };
    return read;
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
  W.ARENA_UPDOWN_V30 = { agreedOutcome: agreedOutcome, majorityBook: majorityBook, orderOf: orderOf, lineOf: lineOf, pricesOf: pricesOf, priceReader: priceReader, bookReader: bookReader, liveBook: liveBook, keptKey: keptKey, SHARE: SHARE,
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
    // A SEAT'S ANSWER OR null: no answer, a proxy's error page (502, or 200 with a page that is no JSON), an answer cut off in the middle (v35)
    var askSeat = function (s, path) {
      return fetch(s + path, { signal: AbortSignal.timeout(6000), cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    };
    var bookNow = bookReader(H.seats, function (s) { return askSeat(s, '/book?round=' + h.round); });
    // A TAB NOBODY LOOKS AT reads every 30 s (v35, kanban #6020)
    var seen = {}, unseen = function (what) { var t = Date.now(), wait = document.hidden === true && t - (seen[what] || 0) < 30000; if (!wait) seen[what] = t; return wait; };
    var readBook = function () {
      if (lastBook && unseen('book')) return Promise.resolve(liveBook(lastBook, Date.now()));
      return bookNow().then(function (got) { if (got) lastBook = got; return liveBook(got, Date.now()); });
    };
    var positionOf = function (entry) { return ((lastBook && lastBook.positions) || []).find(function (p) { return p && p.entry === entry; }) || null; };
    var market = {
      // 1.9's order (v26 on.go): asked on the tap itself - framed, the lobby's overlay; on its own, the login page's window
      order: function (id, pick, limitPrice, orderExpiryMs, stakeMsat, shares) {
        if (id !== h.round || Date.now() >= close) { join = { round: id, state: 'refused', why: 'this window takes no order any more' }; return true; }
        var asked;
        if (book) {
          var o = orderOf({ side: pick, limitPrice: limitPrice, expiryMs: orderExpiryMs, stakeMsat: stakeMsat, shares: shares, most: function (x) { return C.confirmOrderMost(x); } });
          if (!o) { join = { round: id, state: 'refused', why: 'that amount buys no share at that price' }; return true; }
          H.step('order', o);
          asked = H.askOrder({ side: o.side, price: o.price, size: o.size, expiry: o.expiry });
          stakeMsat = o.costSats * 1000;
        } else asked = H.askStake({ stake: H.stakeSatsOf(round), pick: pick });
        join = { round: id, state: 'joining', stage: where };
        var askedMs = Date.now();
        asked.then(function (a) {
          if (!a.ok || !a.result || !/^[0-9a-f]{64}$/.test(String(a.result.entry))) { join = { round: id, state: 'refused', why: a.why || 'your login page made no entry' }; return; }
          join = { round: id, state: 'joined' }; bookNow.again();
          orders.push({ entry: a.result.entry, round: id, pick: pick, limitPrice: limitPrice, orderExpiryMs: Number(a.result.expiry) > 0 ? Number(a.result.expiry) : expiryAfterAnswer(orderExpiryMs, askedMs, Date.now()), placedMs: Date.now(), stakeMsat: Number(stakeMsat),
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
        if (a.ok) { o.cancelled = true; keep(); bookNow.again(); }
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
        keep(); bookNow.again();
        return { ok: true, seats: [], id: id };
      }, function (e) { return { ok: false, why: e && e.message ? e.message : String(e), seats: [] }; });
    };
    if (H.onLobbyKinds) H.onLobbyKinds(function (kinds) {
      if (kinds.indexOf('cancel') >= 0) market.cancel = cancel; else delete market.cancel;
      if (kinds.indexOf('sell') >= 0) market.sell = sell; else delete market.sell;
    });
    // AN ORDER THE LOBBY HANDS IN (v35, kanban #6086): it traded after the page had said that it was not placed - listed as this tab's own, so its shares can be sold.
    // Only from the lobby that frames this client, for this round
    W.addEventListener('message', function (event) {
      var d = event && event.data, lobby = framed ? H.framedBy(W) : null;
      if (!lobby || event.source !== lobby || event.origin !== H.backOrigin(h) || !d || d.type !== 'arena-order-in' || d.v !== 1 || d.round !== h.round) return;
      if (!/^[0-9a-f]{64}$/.test(String(d.entry)) || (d.pick !== 0 && d.pick !== 1) || orderOfEntry(d.entry) || !(Number(d.stakeMsat) > 0)) return;
      orders.push({ entry: d.entry, round: h.round, pick: d.pick, limitPrice: Number(d.limitPrice), orderExpiryMs: Number(d.expiry) || 0, placedMs: Date.now(), stakeMsat: Number(d.stakeMsat), entryCloseMs: close, cancelled: d.cancelled === true, timing: {}, canSell: false, sells: [] });
      keep(); bookNow.again(); if (join && join.state === 'refused') join = { round: h.round, state: 'joined' };
    });
    // THE WINDOW'S PRICES (kanban #5126): read from the round's seats at most every 5 s (the screen asks every 5 s)
    var priced = { at: 0, got: null };
    var readPrices = priceReader(H.seats, function (s, since) { return askSeat(s, '/price-samples?round=' + h.round + (since ? '&since=' + since : '')); });
    var prices = function () {
      if (priced.got && (Date.now() - priced.at < 4000 || unseen('prices'))) return Promise.resolve(priced.got);
      priced.at = Date.now();
      return readPrices().then(function (p) {
        var out = {};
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
    if (W.arenaBar) W.arenaBar();   // ready: the loading bar goes with the words (kanban #6259)
    H.step('choose', { window: close, book: book, framed: framed });
    W.ARENA_UPDOWN_MARKET(A);
    // THE LOBBY'S WATCH OVER THIS FRAME IS DONE (v35, kanban #6074): the round is read and the market drawn; from here every read goes to all its seats
    if (framed && H.backOrigin(h)) { try { H.framedBy(W).postMessage({ type: 'arena-hosted-up', v: 1, round: h.round, state: 'up' }, H.backOrigin(h)); } catch (e) { /* the lobby is gone */ } }
    W.ARENA_UPDOWN_V30.live = { A: A, orders: orders, join: function () { return join; }, outcome: function () { return outcome; } };
    // THE WINDOW'S END: BACK TO THE LOBBY AT ONCE (v32, kanban #5126, live 2026-12-16 10:45: with an order the frame waited for the outcome and
    // said "No window is open on these nodes right now" while the 10:45 window was open - a handoff names one round, and only the lobby makes
    // the next one's). The lobby gets the way back (arena-hosted-back, why 'window over') and frames the next window; the order's outcome is
    // the lobby's to show (its result card, My orders)
    var poll = function () {
      if (Date.now() < close) { setTimeout(poll, Math.min(5000, close - Date.now() + 50)); return; }
      H.step('window over', { orders: orders.length });
      // THE NEXT WINDOW (v35, kanban #5126): the lobby frames it by itself only when the way back says `next: 'window-end'` (handoff.js FRAME_NEXT) - v32
      // to v34 said only `why`, so it never did. Said by a player with no order here and none going in; one with an order goes back to its result
      var lobby = framed ? H.framedBy(W) : null, origin = H.backOrigin(h);
      if (lobby && origin && !orders.length && !(join && join.state === 'joining')) {
        try { lobby.postMessage(Object.assign(H.backMessage(h, C.handoffReturnUrl(h, { via: H.via }), 'window over'), { next: 'window-end' }), origin);
          try { store.removeItem(H.keptKey(h.round)); } catch (e) { /* none */ }
          return; } catch (e) { /* as below */ }
      }
      H.back('window over');
    };
    poll();
  }).catch(function (e) { var why = e && e.message ? e.message : String(e); H.step('stopped', { why: why }); say('Not played: ' + why, true); });
})();
