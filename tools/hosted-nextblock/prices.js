// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NEXT BLOCK HOSTED: THE COMMITTEE'S PRICE (kanban #4009, ruling 12099 on #3980 (1), spec §11, §25B.3).
//
// The hosted client is the whole game (ruling 12099 (2)), so it carries what the login page used to run beside Unity for a Next Block run:
// the round's attested price samples, read from the round's own seats (GET /price-samples) and applied to the core at their ticks, beside
// their readings in the transcript. This is the login page's script (src/arena-ui/index.html, "THE COMMITTEE'S PRICE, APPLIED AT ITS
// TICK") taken once, as the client's own file: a change of the page does not move this client. The shell (shell.js) names the round and its
// seats (ARENA_PRICES.watch) and wraps the round's core (ARENA_PRICES.wrap); the same samples are what the game's chart shows (shell.js
// "THE OUTSIDE WORLD FROM THE ROUND'S SEATS"), so the chart shows the prices the run is decided by.
// THE COMMITTEE'S PRICE, APPLIED AT ITS TICK (§11): "a client includes each sample in its next InputBatch at
// the tick it applied it ... The player never chooses the price." Once the round's seats serve attested samples
// (GET /price-samples), this page hands its core ONLY those - each just before the tick it names, beside its
// signatures into the transcript (client.submitAttestedSample) - and Unity's own price stays on its chart: its
// submitSample / submitTape reach no core and no batch. ENFORCED (slice 3): a seat that runs the feed refuses a batch
// carrying a price it did not attest, so from the join Unity's price is held until the seats answer - `feed: true` and
// it never reaches the core (the run plays the seeded tape, front_mode = SIM, until the attested samples come);
// `feed: false` (or no door, or no answer within 3 polls) and the held price is applied as before. Every core this page
// carries is wrapped once, so the round's core is too (ARENA_USE_CORE).
(function () {
  var P = window.ARENA_PRICES = { round: null, nodes: [], samples: new Map(), open: new Set(), tape: null, tapeDone: false, active: false, applied: [], timer: null,
    heard: true, feed: false, held: {}, misses: 0 };
  function hex2u8(h) { return Uint8Array.from((String(h).match(/../g) || []).map(function (x) { return parseInt(x, 16); })); }
  function sigsOf(list) { return (list || []).map(function (s) { return [hex2u8(s.key), hex2u8(s.signature)]; }); }
  // PROTOCOL 5: a sample is the median of the seats' own signed readings - each [key, its cents (or its 64
  // prices), signature] goes into the transcript beside the median, and every seat recomputes it
  function readingsOf(list) { return list ? list.map(function (s) { return [hex2u8(s.key), s.prices ? s.prices.slice() : s.priceCents, hex2u8(s.signature)]; }) : undefined; }
  function netClient() {
    try { var m = window.unityInstance && window.unityInstance.Module; var n = m && (m.arenaNet || m.blwpNet); return n && n.inWorld && n.client ? n.client : null; } catch (e) { return null; }
  }
  function due(core, st, sample, tape) {
    var c = netClient(); if (!c || typeof ARENACLIENT === 'undefined') return;
    var t = c.offered | 0;
    if (!P.tapeDone && P.tape && t === 0) {
      tape.call(core, st, P.tape.prices.map(ARENACLIENT.centsToTapeUnits));
      c.submitAttestedTape({ tick: 0, prices: P.tape.prices, sigs: sigsOf(P.tape.sigs), readings: readingsOf(P.tape.readings), certSigs: P.tape.certSigs ? sigsOf(P.tape.certSigs) : undefined });
      P.tapeDone = true; P.applied.push(['tape', 0]);
    }
    var s = P.samples.get(t);
    if (s && !s.applied) {
      sample.call(core, st, ARENACLIENT.centsToTapeUnits(s.priceCents));
      c.submitAttestedSample({ tick: t, priceCents: s.priceCents, sigs: sigsOf(s.sigs), readings: readingsOf(s.readings), certSigs: s.certSigs ? sigsOf(s.certSigs) : undefined });
      s.applied = true; P.applied.push([t, s.priceCents]);
    }
  }
  function wrap(core) {
    if (!core || core.__arenaPrices || typeof core.step !== 'function') return;
    core.__arenaPrices = true;
    var step = core.step, sample = core.submitSample, tape = core.submitTape;
    // while the seats are not heard yet, the latest of each is held (and applied once they say they run no feed)
    if (sample) core.submitSample = function () { if (P.active) return false; if (!P.heard) { P.held.sample = [sample, this, arguments]; return true; } return sample.apply(this, arguments); };
    if (tape) core.submitTape = function () { if (P.active) return false; if (!P.heard) { P.held.tape = [tape, this, arguments]; return true; } return tape.apply(this, arguments); };
    core.step = function (st) { if (P.active && sample) due(this, st, sample, tape); return step.apply(this, arguments); };
  }
  P.wrap = wrap;
  Object.keys(window.ARENA_CORES || {}).forEach(function (k) { wrap(window.ARENA_CORES[k]); });
  if (window.BLWP) wrap(window.BLWP);
  function heard(feed) {
    if (P.heard) return;
    P.heard = true; P.feed = !!feed;
    var held = P.held; P.held = {};
    if (P.feed) { P.active = true; console.log('[arena] the seats run the committee\'s price: this run plays attested samples only (the seeded tape until they come)'); return; }
    ['tape', 'sample'].forEach(function (k) { var h = held[k]; if (h) { try { h[0].apply(h[1], h[2]); } catch (e) { /* that core is gone */ } } });
  }
  P.heard_ = heard;
  // NOT ONE SEAT'S WORD (kanban #2721, audit #1489 r5-client-1, high): the seats were asked in list order and the first that answered
  // decided alone whether a feed runs (404 / feed:false) and which price every tick plays - a made-up sample went to the core and, with
  // its signatures, into the player's signed batch, which the feed seats then refused. Now every seat is asked each poll: the feed is on
  // or off when at least two seats (every seat of a one-seat list) say so and more say that than the other; a sample or the tape is
  // taken only when at least two seats serve the same one and more than serve any other at that tick.
  async function poll() {
    if (!P.round) return;
    var since = 0; P.samples.forEach(function (v, k) { if (k >= since) since = k + 1; });
    // NO TICK SKIPPED WHILE IT CAN STILL PLAY (kanban #3197, #3206, #3211): a tick the seats voted on but the page could not build
    // yet is asked again from it, as long as the player's core has not passed it (a sample plays only at its own tick)
    var cl = netClient(), at = cl ? (cl.offered | 0) : 0;
    (P.open || new Set()).forEach(function (k) { if (k >= at && k < since && !P.samples.has(k)) since = k; });
    // AND A PRICE HELD BUT NOT PLAYED YET IS ASKED FOR AGAIN (kanban #6655): a seat that holds a larger set of readings of it by then refuses the smaller one (spec ruling #5228 point 3),
    // and a batch that was refused is refused again. Only once the run is on: before (a reload that is still taking its run back) every price since the start is unplayed
    if (cl) P.samples.forEach(function (v, k) { if (!v.applied && k >= at && k < since) since = k; });
    var need = Math.min(2, P.nodes.length);
    var said = await Promise.all(P.nodes.map(async function (n) {
      try {
        var r = await fetch(String(n).replace(/\/+$/, '') + '/price-samples?round=' + P.round + '&since=' + since, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
        if (r.status === 404) return { feed: false };      // a seat without the door runs no feed
        if (!r.ok) return null;
        var j = await r.json();
        return j && typeof j === 'object' ? j : null;
      } catch (e) { return null; }
    }));
    var answered = said.filter(function (j) { return !!j; });
    if (!answered.length) { if (!P.heard && ++P.misses >= 3) heard(false); return; }
    var on = answered.filter(function (j) { return j.feed === true; }).length, off = answered.length - on;
    if (on >= need && on > off) heard(true); else if (off >= need && off > on) heard(false);
    var votes = new Map();      // tick -> Map(price -> { n, as: [the agreeing seats' samples] })
    // THE SIGNATURES TOO, NOT THE FIRST VOTER'S (kanban #3033, audit client r3-1, measured 2026-11-19): the price was a majority
    // vote (#2721) but the sample kept the first-listed seat's object, so one seat serving the agreed price with junk signatures
    // put its zero-signature reading into the player's signed batch and the feed seats refused it.
    // READING BY READING, AND BUILT, NOT COPIED (kanban #3153, #3159, #3165, refute of #3033, measured 2026-11-21): voting on the
    // whole attestation's bytes and copying the first object of the winning group broke both ways - a first-listed seat serving
    // the honest readings with priceCents as a STRING "8297193" shared the price key and the attestation key, so its string went
    // into the batch (i32 encode throws, checkBatchPrices refuses it); and honest seats on one price that hold different valid
    // subsets of the committee's readings (one reading late past SERVE_AFTER_MS, or a committee seat that sends its reading to
    // half of them) split the attestation vote into a tie and the page kept no sample for that tick, lost for good once `since`
    // passed it. Now a sample (or a tape) votes only with an integer price (64 integers); of the seats on the voted price, each
    // committee key's reading is the variant (cents/prices + signature) most of them serve - at least `need` of them and more
    // than any other variant of that key, so one seat's junk copy drops only its own readings, never the others'; the kept
    // readings (one a key, at most MAX_ATTEST_SIGS = 9, the most-served first) are the union across the agreeing seats, and the
    // sample is built fresh from the voted integer price and them - kept only when their median IS that price (each position of
    // the tape's). The seats still verify every signature (checkBatchPrices); the page has no committee keys to check them with.
    var MAX_SIGS = 9;
    function isCents(c) { return typeof c === 'number' && Number.isInteger(c) && c >= -2147483648 && c <= 2147483647; }
    function isPrices(ps) { return Array.isArray(ps) && ps.length === 64 && ps.every(isCents); }
    function isHex(h, n) { return typeof h === 'string' && h.length === n && /^[0-9a-fA-F]+$/.test(h); }
    function median(vs) { var s = vs.slice().sort(function (a, b) { return a - b; }); return s[Math.floor((s.length - 1) / 2)]; }
    // the legacy sigs the agreeing seats serve, merged key by key (no median to hold them to; the readings are kept whole, setOf); null when no sig of a key wins its vote
    function mergeOf(list, field, tape, least) {
      var byKey = new Map(), order = [];
      list.forEach(function (x) {
        var mine = new Set();
        (Array.isArray(x[field]) ? x[field] : []).forEach(function (r) {
          if (!r || !isHex(r.key, 64) || !isHex(r.signature, 128)) return;
          if (field === 'readings' && !(tape ? isPrices(r.prices) : isCents(r.priceCents))) return;
          var k = r.key.toLowerCase(); if (mine.has(k)) return; mine.add(k);
          var c = { key: k, signature: r.signature.toLowerCase() };
          if (field === 'readings') { if (tape) c.prices = r.prices.slice(); else c.priceCents = r.priceCents; }
          var vk = JSON.stringify(c), m = byKey.get(k); if (!m) { m = new Map(); byKey.set(k, m); order.push(k); }
          var v = m.get(vk) || { n: 0, r: c }; v.n++; m.set(vk, v);
        });
      });
      var kept = [];
      order.forEach(function (k) {
        var r = Array.from(byKey.get(k).values()).sort(function (a, b) { return b.n - a.n; });
        if (r[0].n >= (least || need) && (r.length === 1 || r[0].n > r[1].n)) kept.push(r[0]);
      });
      kept.sort(function (a, b) { return b.n - a.n || (a.r.key < b.r.key ? -1 : 1); });
      kept = kept.slice(0, MAX_SIGS).map(function (v) { return v.r; }).sort(function (a, b) { return a.key < b.key ? -1 : 1; });
      return kept.length ? kept : null;
    }
    // WHOLE SETS, NOT A UNION OF PER-KEY WINNERS (kanban #3197, #3206, #3211, refute of #3153/#3159/#3165, measured 2026-11-21):
    // merging the readings key by key broke two ways - one committee seat that signs its own reading twice (same cents, two valid
    // signatures) and posts one copy to each half of the honest seats tied its key, the key was dropped, the readings left had
    // another median and the tick (or the opening tape) was lost for good; and honest seats with DIFFERENT late readings (k6 late
    // at some, k5 at others) each served a set that stands while the union of them had another median. Now the kept readings are
    // ONE agreeing seat's whole set (valid entries, one a key, at most MAX_ATTEST_SIGS) whose median IS the voted price (each of the
    // tape's 64 positions): the set most agreeing seats serve byte for byte, then the one whose readings the agreeing seats serve
    // most often (so one seat's junk copies lose to the readings the others hold), then the lowest bytes - never none while one stands.
    function setOf(list, price, tape) {
      var cands = new Map(), seen = new Map();
      list.forEach(function (x) {
        var mine = new Map();
        (Array.isArray(x.readings) ? x.readings : []).forEach(function (r) {
          if (!r || !isHex(r.key, 64) || !isHex(r.signature, 128) || !(tape ? isPrices(r.prices) : isCents(r.priceCents))) return;
          var k = r.key.toLowerCase(); if (mine.has(k)) return;
          var c = { key: k, signature: r.signature.toLowerCase() }; if (tape) c.prices = r.prices.slice(); else c.priceCents = r.priceCents;
          mine.set(k, c);
        });
        var rs = Array.from(mine.values()).sort(function (a, b) { return a.key < b.key ? -1 : 1; });
        rs.forEach(function (c) { var vk = JSON.stringify(c); seen.set(vk, (seen.get(vk) || 0) + 1); });
        if (!rs.length || rs.length > MAX_SIGS) return;
        if (!(tape ? price.every(function (p, i) { return median(rs.map(function (r) { return r.prices[i]; })) === p; })
          : median(rs.map(function (r) { return r.priceCents; })) === price)) return;
        var sk = JSON.stringify(rs), v = cands.get(sk) || { n: 0, rs: rs, sk: sk }; v.n++; cands.set(sk, v);
      });
      var best = null;
      cands.forEach(function (v) {
        v.w = v.rs.reduce(function (a, c) { return a + (seen.get(JSON.stringify(c)) || 0); }, 0);
        if (!best || v.n > best.n || (v.n === best.n && (v.w > best.w || (v.w === best.w && v.sk < best.sk)))) best = v;
      });
      if (best) best.rs.served = best.n;   // by how many seats, byte for byte
      return best ? best.rs : null;
    }
    // A CERTIFICATE THAT STANDS (kanban #6655): two seats that certify the same readings at once put out two certificates, each whole, with other signers
    // and other signatures of the same signer (a signature is new each time). Merged key by key, as many seats on the one as on the other dropped every key of both, 2 to 4
    // signatures were left, every seat refused the batch and the run was over. All of them sign the same set, so a merge that leaves enough (`ENOUGH`, each signature served
    // by three seats, which two lying ones are not, and by more than any other of that signer) stands. Else every signature served is checked, as the seats check it, and one good one of each member of the round is
    // taken: a lying seat that led the price can hand each seat another of its own and serve made-up ones itself. Where the page cannot check: one seat's whole certificate, the one most of the agreeing seats serve byte for byte, then the one whose
    // signatures they serve most often, then the one with more signatures, then the lowest bytes
    var ENOUGH = 5; try { ENOUGH = ARENACLIENT.sharesNeededFor(window.ARENA_ROUND) || 5; } catch (e) { /* the round is not there yet: five of seven */ }
    function checkedOf(list, readings, tick, tape) {
      try {
        var L = ARENACLIENT, curve = window.ARENA_CURVE, members = new Set((window.ARENA_ROUND.nodes || []).map(L.toHex)), got = new Map(), tried = new Set();
        var raw = readingsOf(readings).map(function (r) { return tape ? { key: r[0], prices: r[1], signature: r[2] } : { key: r[0], priceCents: r[1], signature: r[2] }; });
        var id = tape ? L.certifiedPriceTapeId({ roundId: hex2u8(P.round), tick: tick, tapes: raw }) : L.certifiedPriceSampleId({ roundId: hex2u8(P.round), tick: tick, readings: raw });
        list.forEach(function (x) { var mine = new Set(); x.certSigs.slice(0, 2 * MAX_SIGS).forEach(function (r) {
          if (!r || !isHex(r.key, 64) || !isHex(r.signature, 128)) return;
          var k = r.key.toLowerCase(), s = r.signature.toLowerCase(); if (mine.has(k)) return; mine.add(k);   // one a signer in a list, as an honest one has them
          if (got.has(k) || !members.has(k) || tried.has(k + s)) return;
          tried.add(k + s); if (curve.verify(hex2u8(s), id, hex2u8(k))) got.set(k, { key: k, signature: s });
        }); });
        return Array.from(got.values()).sort(function (a, b) { return a.key < b.key ? -1 : 1; }).slice(0, MAX_SIGS);
      } catch (e) { return []; }
    }
    function certOf(list, readings, tick, tape) {
      var merged = mergeOf(list, 'certSigs', tape, 3); if (merged && merged.length >= ENOUGH) return merged;
      var good = checkedOf(list, readings, tick, tape); if (good.length >= ENOUGH) return good;
      var cands = new Map(), seen = new Map();
      list.forEach(function (x) {
        var mine = new Map();
        x.certSigs.forEach(function (r) {
          if (!r || !isHex(r.key, 64) || !isHex(r.signature, 128)) return;
          var k = r.key.toLowerCase(); if (!mine.has(k)) mine.set(k, { key: k, signature: r.signature.toLowerCase() });
        });
        var ss = Array.from(mine.values()).sort(function (a, b) { return a.key < b.key ? -1 : 1; }).slice(0, MAX_SIGS);
        if (!ss.length) return;
        ss.forEach(function (c) { var ck = c.key + c.signature; seen.set(ck, (seen.get(ck) || 0) + 1); });
        var sk = JSON.stringify(ss), v = cands.get(sk) || { n: 0, ss: ss, sk: sk }; v.n++; cands.set(sk, v);
      });
      var best = null;
      cands.forEach(function (v) {
        v.w = v.ss.reduce(function (a, c) { return a + seen.get(c.key + c.signature); }, 0);
        if (!best || v.n > best.n || (v.n === best.n && (v.w > best.w || (v.w === best.w && (v.ss.length > best.ss.length || (v.ss.length === best.ss.length && v.sk < best.sk)))))) best = v;
      });
      return best ? best.ss : null;
    }
    // the sample (tape) built from the voted price and the merged readings, or null when it cannot stand
    // protocol 5 plays the readings (the client takes them over the sigs); a seat serving the legacy sigs has them merged the same way
    // THE CERTIFIED SAMPLE (kanban #6027; the page's #3864 / #5109 path, which this copy of #4009 never got): a round of protocol 42
    // (and 1.9's 39) refuses a player-assembled reading set - seats serving a certified set (readings + certSigs) are taken first:
    // the readings set they agree on and the committee's certification signatures over exactly that set
    function built(list, price, tape, tick) {
      var out = tape ? { prices: price.slice() } : { priceCents: price };
      var withC = list.filter(function (x) { return Array.isArray(x.readings) && Array.isArray(x.certSigs); });
      if (withC.length) {
        var crs = setOf(withC, price, tape);
        if (crs) {
          var ckey = JSON.stringify(crs);
          var matching = withC.filter(function (x) {
            var mine = new Map();
            x.readings.forEach(function (r) {
              if (!r || !isHex(r.key, 64) || !isHex(r.signature, 128) || !(tape ? isPrices(r.prices) : isCents(r.priceCents))) return;
              var k = r.key.toLowerCase(); if (mine.has(k)) return;
              var c = { key: k, signature: r.signature.toLowerCase() }; if (tape) c.prices = r.prices.slice(); else c.priceCents = r.priceCents;
              mine.set(k, c);
            });
            return JSON.stringify(Array.from(mine.values()).sort(function (a, b) { return a.key < b.key ? -1 : 1; })) === ckey;
          });
          var cs = certOf(matching, crs, tick, tape);
          if (cs) { out.readings = crs; out.certSigs = cs; out.served = crs.served; return out; }
        }
        return null;
      }
      var withR = list.filter(function (x) { return Array.isArray(x.readings); }), withS = list.filter(function (x) { return Array.isArray(x.sigs); });
      if (withR.length) { var rs = setOf(withR, price, tape); if (rs) out.readings = rs; }
      if (withS.length) { var ss = mergeOf(withS, 'sigs', tape); if (ss) out.sigs = ss; }
      return out.readings || (out.sigs && !withR.length) ? out : null;
    }
    answered.forEach(function (j) {
      var mine = new Set();
      (Array.isArray(j.samples) ? j.samples : []).forEach(function (x) {
        if (!x || !Number.isInteger(x.tick) || x.tick < 0 || mine.has(x.tick)) return;
        mine.add(x.tick);
        if (!isCents(x.priceCents)) return;       // a price that is no integer votes for nothing (kanban #3153)
        var k = String(x.priceCents), m = votes.get(x.tick) || new Map(); votes.set(x.tick, m);
        var v = m.get(k) || { n: 0, price: x.priceCents, as: [] }; v.n++; v.as.push(x); m.set(k, v);
      });
    });
    votes.forEach(function (m, tick) {
      var had = P.samples.get(tick); if (had && (had.applied || !had.certSigs)) return;
      var ranked = Array.from(m.values()).sort(function (a, b) { return b.n - a.n; });
      if (ranked[0].n >= need && (ranked.length === 1 || ranked[0].n > ranked[1].n)) { var x = built(ranked[0].as, ranked[0].price, false, tick); if (x && (!had || (x.certSigs && x.served >= need && x.readings.length > had.readings.length))) P.samples.set(tick, x); }
      if (P.samples.has(tick)) P.open.delete(tick); else P.open.add(tick);
    });
    if (!P.tape) {
      var tapes = new Map();
      answered.forEach(function (j) { if (j.tape && typeof j.tape === 'object' && isPrices(j.tape.prices)) { var k = JSON.stringify(j.tape.prices);
        var v = tapes.get(k) || { n: 0, prices: j.tape.prices.slice(), as: [] }; v.n++; v.as.push(j.tape); tapes.set(k, v); } });
      var tr = Array.from(tapes.values()).sort(function (a, b) { return b.n - a.n; });
      if (tr.length && tr[0].n >= need && (tr.length === 1 || tr[0].n > tr[1].n)) { var tt = built(tr[0].as, tr[0].prices, true, 0); if (tt) P.tape = tt; }
    }
    if (!P.active && (P.samples.size || P.tape)) { P.active = true; console.log('[arena] the committee\'s price is on: this run plays the attested samples only'); }
  }
  // the join names the round and its seats; the samples are read every 2 s from then on
  P.watch = function (roundHex, nodes) {
    if (P.round === roundHex) return;
    P.round = roundHex; P.nodes = (nodes || []).slice(); P.samples = new Map(); P.open = new Set(); P.tape = null; P.tapeDone = false; P.active = false; P.applied = [];
    P.heard = false; P.feed = false; P.held = {}; P.misses = 0;
    if (P.timer) clearInterval(P.timer);
    poll(); P.timer = setInterval(poll, 2000);
  };
})();
