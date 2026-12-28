// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// UP OR DOWN v30's MARKET SCREEN (kanban #5126, the owner 2026-12-15: "Es muss auch die alte UI her aus 1.9, die war perfekt"): the script of
// version 26's client (arena-app-up-or-down client/index-v26.html, its second script, as signed in 1.9) with five changes and nothing else:
//   1. it is a function of the market it trades (window.ARENA_UPDOWN_MARKET(A)), not the parent window's ARENA_GAME - the hosted client runs at a
//      node's origin, framed by the lobby or on its own, and its parent's globals are not its own (updown-v30.js makes A from the round's committee);
//   2. the live price and the price to beat come from A.prices() when the market hands them, never from an exchange (ruling 12099 (1); the play
//      policy connects to the round's nodes only) - none: they show as not known;
//   3. Cancel is offered only when the market can cancel (A.market.cancel): an order's key is the login page's, not this client's;
//   4. the window's Polymarket link is dropped (no page leaves the round's market from here);
//   5. shares this client cannot sell (A.market.sell absent) are not said to be "in another tab": selling is said not to be offered yet.
//   6. (v32, kanban #5126) a price to beat read after the window's first moment (A.prices' beatAtMs: its sample 0 did not stand) is shown with
//      "≈" and the time it was read.
//   7. (kanban #3666, feedback #451) Past orders: a refund or void whose stake is back is final, a kept row out of the live list an hour after its
//      window is final, and the summary's "closed" counts only final rows (the <past-3666> block) - version 26's fix b94713c, never signed in 1.9.
//   8. (v35) the fixes made for 1.9's version 26 and never signed: an order past its own expiry (#3710), the totals (#3721); the shares typed are the
//      shares bought and a fraction is refused, not dropped (#3792); a second tap while an order goes in does nothing (#3614).

window.ARENA_UPDOWN_MARKET = function (A) {
const $ = (id) => document.getElementById(id);
const SCALE = 100000, TICK = 1000, PERIOD_MS = 15 * 60000;
const MIN_SHARES = 5, FEE_BPS = 100, MIN_SAT = 1, MAX_SAT = 100000;   // the book's minimum shares; 1 % fee; order-book.js limits
const SHARE = 1000;                                                     // msat of payout one share pays if its side wins
const usd = (c) => (c === null || c === undefined ? '…' : '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const sats = (n) => Math.floor(n).toLocaleString('en-US') + ' sats';
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
const hhmmss = (ms) => new Date(ms).toISOString().slice(11, 19);
const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
// <history> WHAT AN ORDER CAME TO, AND THE PAST ORDERS KEPT (version 10: one block with no page, no storage and no clock
// of its own - packages/arena-node/test/updown-client-history.test.js runs it as it stands here): an order `o` (round, entry, pick,
// stake, limit, close, cancelled) and the page's line `l` for it (state won / lost / refunded / void / disputed / settled /
// unverified / unknown / open, gain or loss, final, finalAtMs)
const HISTORY = (() => {
  const PERIOD = 15 * 60000, MAX = 200, TICK_ = 1000;
  const CLOSED = ['won', 'lost', 'refunded', 'void', 'disputed', 'right', 'wrong', 'settled'];
  const satOf = (msat) => Math.floor(Number(msat) / 1000).toLocaleString('en-US') + ' sats';
  const clock = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const hm = (ms) => new Date(ms).toISOString().slice(11, 16);
  const signed = (msat, sign) => (sign < 0 ? '−' : '+') + satOf(msat);
  /** The round by its day and window, as a person reads it: "17 Oct · 18:45–19:00 UTC" (version 15, the owner 2026-10-20: "In the history
   *  and pending always display the date of the bet"). */
  const dayOf = (ms) => { const d = new Date(ms); return d.getUTCDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]; };
  const roundOf = (closeMs) => dayOf(closeMs - PERIOD) + ' · ' + hm(closeMs - PERIOD) + '–' + hm(closeMs) + ' UTC';
  /** Closed: cancelled, or the line has a result. A line with no result (open, unknown - a pick not in the seats' table yet,
   *  unverified) keeps the order open, "waiting for the result". */
  const isClosed = (o, l) => !!o.cancelled || !!(l && CLOSED.includes(l.state));
  /** [chip class, chip text, amount, its class, msat gained (+) or lost (−)] */
  function resultOf(o, l, now) {
    if (o.cancelled) return ['', 'cancelled', '', '', 0];
    const st = l && l.state;
    if (st === 'won') return ['won', 'won', signed(l.gainMsat, 1), 'won', Number(l.gainMsat)];
    if (st === 'lost') return ['lost', 'lost', signed(l.lostMsat, -1), 'lost', -Number(l.lostMsat)];
    if (st === 'settled') { const d = Number(l.payoutMsat) - Number(l.netMsat); return [d >= 0 ? 'won' : 'lost', 'paid ' + satOf(l.payoutMsat), signed(Math.abs(d), d), d >= 0 ? 'won' : 'lost', d]; }
    if (st === 'refunded' || st === 'void') return ['', 'refunded', '±0', '', 0];
    if (st === 'disputed') return ['', 'refunded at expiry', '±0', '', 0];
    if (st === 'right' || st === 'wrong') return [st === 'right' ? 'won' : 'lost', st === 'right' ? 'right' : 'wrong', 'free', '', 0];
    if (st === 'unverified') return ['wait', 'result unverified', '', '', 0];
    if (o.entryCloseMs > now) return ['open', 'closes in ' + clock(o.entryCloseMs - now), '', '', 0];
    return ['wait', 'waiting for the result', '', '', 0];
  }
  /** The past orders: the kept ones (this browser's), each closed live one over its kept summary, newest round first, at most 200. */
  function merge(kept, closed, now) {
    const byEntry = new Map((Array.isArray(kept) ? kept : []).filter((x) => x && x.entry).map((x) => [x.entry, x]));
    for (const { o, l } of closed) {
      byEntry.set(o.entry, { entry: o.entry, closeMs: Number(o.entryCloseMs), side: Number(o.pick), stakeMsat: Number(o.stakeMsat), limit: Math.round(o.limitPrice / TICK_),
        state: o.cancelled ? 'cancelled' : (l && l.state) || '', pnlMsat: resultOf(o, l, now)[4], final: l ? l.final : undefined, finalAtMs: l ? l.finalAtMs : undefined });
    }
    return [...byEntry.values()].sort((x, y) => y.closeMs - x.closeMs || (x.entry < y.entry ? -1 : 1)).slice(0, MAX);
  }
  const resultLine = (p, outcomes) => p.state === 'won' ? `${outcomes[p.side]} won` : p.state === 'lost' ? `${outcomes[1 - p.side]} won`
    : p.state === 'refunded' || p.state === 'void' ? 'refunded' : p.state === 'disputed' ? 'disputed · refunded' : p.state === 'cancelled' ? 'cancelled' : p.state || '–';
  const plLine = (p) => (p.pnlMsat > 0 ? '+' + satOf(p.pnlMsat) : p.pnlMsat < 0 ? '−' + satOf(-p.pnlMsat) : '±0');
  const plCls = (p) => (p.pnlMsat > 0 ? 'won' : p.pnlMsat < 0 ? 'lost' : '');
  /** Final: the seats said so, or its objection window has passed (a kept order read after a reload); a cancel is final at once. */
  const isFinal = (p, now) => p.final === true || (!!p.finalAtMs && now >= p.finalAtMs) || p.state === 'cancelled';
  const statusLine = (p, now) => (isFinal(p, now) ? 'final' : p.finalAtMs ? 'pending · final in ' + clock(p.finalAtMs - now) : 'pending');
  return { MAX, CLOSED, roundOf, isClosed, resultOf, merge, resultLine, plLine, plCls, isFinal, statusLine };
})();
// </history>
// <past-3666> WHEN A PAST ORDER IS FINAL (kanban #3666, feedback #451; the rule of arena-app-up-or-down b94713c, ruled for this client 2026-12-16):
// a kept order was final only by `final` or a `finalAtMs` passed, and its summary is refreshed only while the order is in the live list - a refund
// kept with final false and no finalAtMs stayed "pending" for good, and the summary counted every past row as closed, the pending one too. Now
// - a refund or void whose stake is back (not "in transit", no objection window running) is final: nothing more can change it;
// - a kept row no longer in the live list an hour after its window closed (the objection window is 10 minutes) is final;
// - the summary's "closed" counts the final rows, the pending ones apart.
const PAST = (() => {
  const SETTLED_MS = 60 * 60000;
  /** each past row marked with whether it is in the live list now (`live`) and whether its refund is still on its way (`inTransit`) */
  const mark = (past, closed) => {
    const live = new Map(closed.map(({ o, l }) => [o.entry, !!(l && l.inTransit)]));
    return past.map((p) => ({ ...p, live: live.has(p.entry), inTransit: live.has(p.entry) ? live.get(p.entry) : !!p.inTransit }));
  };
  const counting = (p, now) => !!p.finalAtMs && now < p.finalAtMs;
  const isFinal = (p, now) => HISTORY.isFinal(p, now)
    || ((p.state === 'refunded' || p.state === 'void') && !p.inTransit && !counting(p, now))
    || (!p.live && now >= Number(p.closeMs) + SETTLED_MS && !counting(p, now));
  const statusLine = (p, now) => (isFinal(p, now) ? 'final' : counting(p, now) ? HISTORY.statusLine(p, now) : 'pending');
  const counts = (past, now) => { const pend = past.filter((p) => !isFinal(p, now)).length; return { closed: past.length - pend, pend }; };
  return { mark, isFinal, statusLine, counts };
})();
// </past-3666>
// <expiry-3710> AN ORDER PAST ITS OWN EXPIRY IS NOT SHOWN AS OPEN (kanban #3710, feedback #471, #472): a limit order with expiry "in 1 min" was still
// in My orders as open two minutes on, and a market order's Cancel went after a minute with no word. A row past its expiry says it expired (unfilled:
// its stake comes back when the window settles, about 10 minutes after its close), a row with an expiry to come counts it down. `filled`: the book
// holds shares of the entry (true), none (false), or no book was read (null).
const EXPIRY = (() => {
  const SETTLE_MS = 10 * 60000;
  const expiryOf = (o) => Number(o.orderExpiryMs) || 0;
  const expired = (o, l, now) => !o.cancelled && expiryOf(o) > 0 && expiryOf(o) <= now && !(l && l.state && l.state !== 'open' && l.state !== 'unknown');
  const chip = (o, l, now, filled) => {
    const r = HISTORY.resultOf(o, l, now);
    if (expired(o, l, now)) {
      if (filled === false) return ['wait', `expired unfilled · stake back when the window settles (~${hhmm(Number(o.entryCloseMs) + SETTLE_MS)} UTC)`, '', '', 0];
      return [r[0], `${r[1]} · ${filled ? 'the unfilled rest left the book' : 'expired: what did not fill left the book'}`, ...r.slice(2)];
    }
    if (r[0] === 'open' && expiryOf(o) > now) return ['open', `${r[1]} · expires in ${mmss(expiryOf(o) - now)}`, ...r.slice(2)];
    return r;
  };
  return { expired, chip };
})();
// </expiry-3710>
// <totals-3721> WON, LOST AND NET, each rounded once from the exact msat (kanban #3721, feedback #497): each was floored on its own and the sign came
// from the exact net, so 49,500 won and 50,000 lost read "+49 · −50 · net −0". netMsat is the net shown.
const TOTALS = (won, lost) => {
  const r = (msat) => Math.round(Number(msat) / 1000) || 0, w = r(won), l = r(lost), n = r(won - lost), s = (x) => Math.abs(x).toLocaleString('en-US');
  return { won: sats(w), lost: sats(l), net: sats(Math.abs(n)), netMsat: n * 1000 || 0, wonNum: s(w), lostNum: s(l), netNum: s(n) };
};
// </totals-3721>
// a number typed with a part after the point (kanban #3792: 10.5 was taken and read as 10)
const broken = (v) => { const n = Number(v); return Number.isFinite(n) && !Number.isInteger(n); };

// EVERYTHING ON THE SCREEN IS REACT'S (version 16): the view (view/UpDownView.jsx, inlined above) is handed one view model at every draw
// and every press and keystroke comes back through `on`; this script keeps the market - its rows, the book, the prices, the orders and
// what the sheet asks - as version 15 did
const VIEW = window.UpDownView.mount($('view'), $('kind-host'));
VIEW.kind('…');
if (!A || !A.market) {
  VIEW.draw({ outside: true });
} else {
  window.UPDOWN_CLIENT = { hash: A.clientHash, game: A.game.id, state: {} };
  // this client says its orders' progress itself: the page's strip over it stays away
  try { window.parent.ARENA_CLIENT_SAYS_JOIN = true; } catch {}
  $('back').onclick = () => A.back();
  const outcomes = A.game.outcomes.length ? A.game.outcomes : ['Up', 'Down'];
  // THE FEE AS THE MARKET'S TERMS NAME IT (version 13): the page hands the chosen version's terms (ARENA_GAME.game.fees)
  const fee = (() => {
    const F = A.game.fees, pc = (b) => `${(b / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })} %`;
    if (F && Number.isInteger(F.node) && Number.isInteger(F.donation)) return `Fee ${pc(F.node + F.donation)}: ${pc(F.node)} nodes + ${pc(F.donation - (F.reserve || 0))} donation`
      + `${F.reserve ? ` + ${pc(F.reserve)} protocol reserve` : ''}, due when the market resolves; all back if it is void.`;
    return 'Fee 1 %: 0.5 % nodes + 0.5 % donation, due when the market resolves; all back if it is void.';
  })();
  let pick = 0, mode = 'market', dir = 'buy', current = null, book = null, live = { now: null, beat: null, beatFor: null, beatAtMs: null };
  // THE SHEET'S FIELDS, kept here: the view shows them and hands every keystroke back
  const form = { amt: '100', lp: '50', sh: '100', exp: '0', slp: '50', ssh: '0' };
  // A SELL IN FLIGHT and what the sheet last said of one: { line, cls, at }
  let selling = false, sellSaid = null, cancellingAll = false;
  let menuOpen = false, said = '', adv = false, xv = null, xvEl = null;
  const cancelling = new Set();
  // the window's card as last read: kept when no window is open
  let card = { kind: '…', q: '…', left: '', poly: null, beat: '…', now: '…', delta: { text: '…', color: '' } };
  // THE WINDOW AN ORDER CAN JOIN (version 5): the soonest joinable one, else the soonest open one
  const windowNow = () => {
    const open = (A.allRows ? A.allRows() : A.rows()).filter((r) => r.entryCloseMs && r.entryCloseMs > Date.now()).sort((x, y) => x.entryCloseMs - y.entryCloseMs);
    return open.find((r) => r.joinable) || open[0] || null;
  };
  // THE ORDER IN FLIGHT: the page's join and the pick it carries, said in the sheet and in My orders until the order is the page's
  let placing = null;
  // VERSION 26 (bitcoin-arena, feedback #429): an order attempt always ends visibly - a refusal stays said (in the sheet
  // and as a 'not placed' row in My orders) until the next order, and a join the page dropped or replaced by another round's before the
  // order went in ends it with 'not placed' and why; before, the row went after 20 s or at once, without a word
  function joinStatus() {
    if (!placing) return null;
    // its order went in after all (the lobby handed it in, kanban #6086)
    if (placing.end && A.market.orders().some((o) => o.round === placing.round && o.placedMs >= placing.at)) { placing = null; return null; }
    if (placing.end) return placing.end;
    const j = A.state().join;
    if (!j || j.round !== placing.round) {
      if (placing.ok) { placing = null; return null; }
      placing.end = { state: 'refused', line: 'Order not placed: ' + (j ? 'the page went on to another round before this order went in' : 'the page dropped the order before it went in'), cls: 'bad' };
      return placing.end;
    }
    let line, cls = '';
    const st = String(j.stage || ''), starts = /round starts in ([0-9:]+)/.exec(st);
    if (j.state === 'refused') { line = 'Order not placed: ' + (j.why || 'refused'); cls = 'bad'; }
    // VERSION 26 (bitcoin-arena, feedback #358): a market's "round start" is its entry close - the window runs while the order is locked
    else if (j.state === 'joining' && starts) { line = '✓ Order locked · the window closes in ' + starts[1]; cls = 'ok'; }
    else if (j.state === 'joining') { line = 'Placing your order … ' + (/^stake lock/.test(st) ? 'locking your stake in the federation' : (st || 'asking the round\'s seats')); }
    else { line = '✓ Order placed'; cls = 'ok'; }
    if (cls === 'bad') { placing.end = { state: j.state, line, cls }; return placing.end; }
    if (cls) placing.ok = true;
    if (cls && !placing.doneAt) placing.doneAt = Date.now();
    if (!cls) placing.doneAt = 0;
    if (placing.doneAt && Date.now() - placing.doneAt > 10000 && !starts) { placing = null; return null; }
    return { state: j.state, line, cls };
  }
  // THE PRICE OF UP: the last certified batch's, else 50¢; Down is 1 less it
  const upCents = () => { const b = book && book.batches ? book.batches.filter((x) => x.price) : []; return b.length ? Math.round(Number(b[b.length - 1].price) / TICK) : 50; };
  const priceOf = (i) => (i === 0 ? upCents() : 100 - upCents());
  // THE BOOK'S BEST BID AND ASK OF A SIDE, in cents (version 18): a buy of the side is a bid at its limit, a sell of the other side a bid
  // at 100 less its price; a sell of the side is an ask at its price, a buy of the other side an ask at 100 less its limit. null: none
  const bestOf = (side) => {
    const lv = (book && book.levels) || {};
    let bid = null, ask = null;
    const up = (c) => { bid = bid === null ? c : Math.max(bid, c); }, down = (c) => { ask = ask === null ? c : Math.min(ask, c); };
    for (const x of lv.buys || []) { const c = Math.round(Number(x.price) / TICK); if (Number(x.outcome) === side) up(c); else down(100 - c); }
    for (const x of lv.sells || []) { const c = Math.round(Number(x.price) / TICK); if (Number(x.outcome) === side) down(c); else up(100 - c); }
    return { bid, ask };
  };
  // THE ASKS OF A SIDE WITH THEIR SIZES, cheapest first (bitcoin-arena, feedback #236): a sell of the side offers its unsold
  // shares at its price; a buy of the other side at q¢ is an ask at 100 less q for the shares its rest of budget buys there (a set)
  const asksOf = (side) => {
    const lv = (book && book.levels) || {}, out = [];
    for (const x of lv.sells || []) { const c = Math.round(Number(x.price) / TICK); if (Number(x.outcome) === side) out.push({ c, shares: Math.floor(Number(x.sharesMsat || 0) / SHARE) }); }
    for (const x of lv.buys || []) { const q = Math.round(Number(x.price) / TICK); if (Number(x.outcome) !== side && q > 0) out.push({ c: 100 - q, shares: Math.floor(Number(x.netMsat || 0) * 100 / q / SHARE) }); }
    return out.filter((l) => l.shares > 0).sort((x, y) => x.c - y.c);
  };
  // MY SHARES IN THE WINDOW (version 18), per side, from the book's positions of this tab's orders: an entry holds of a side what it
  // bought of it less what it sold of it (a sell is paid by buying the other side: one Up and one Down are a set); what it still offers
  // is its sells that rest in the book, and the ones just sent that no batch has carried yet. `entries`: what each entry can sell now
  function holdings() {
    const mine = current ? A.market.orders().filter((o) => o.round === current.id) : [];
    const pos = new Map(((book && book.positions) || []).map((p) => [p.entry, p]));
    const resting = new Set((book && book.resting && book.resting.sells) || []);
    const refused = new Set(((book && book.refused) || []).map((r) => r.id));
    const sides = [0, 1].map((side) => ({ side, held: 0, offered: 0, cost: 0, bought: 0, entries: [], elsewhere: 0, paid: 0 }));
    for (const o of mine) {
      const p = pos.get(o.entry);
      if (!p) continue;
      const sh = (p.shares || [0, 0]).map(Number);
      for (const side of [0, 1]) {
        const offered = (o.sells || []).filter((x) => Number(x.outcome) === side && !refused.has(x.id) && (resting.has(x.id) || Date.now() - x.atMs < 8000))
          .reduce((t, x) => t + Number(x.sharesMsat), 0);
        const held = Math.max(0, sh[side] - sh[1 - side]), free = Math.max(0, held - offered), S = sides[side];
        S.held += held; S.offered += Math.min(offered, held);
        if (free >= SHARE) { if (o.canSell) S.entries.push({ entry: o.entry, free: Math.floor(free / SHARE) }); else if (o.cancelled) S.paid += Math.floor(free / SHARE); else S.elsewhere += Math.floor(free / SHARE); }
      }
      const b = Number(p.outcome);
      if (b === 0 || b === 1) { sides[b].cost += Number(p.cost || 0); sides[b].bought += sh[b]; }
    }
    for (const S of sides) S.free = S.entries.reduce((t, e) => t + e.free, 0);
    return sides;
  }
  const net = (s) => s * (1 - FEE_BPS / 10000);
  async function prices() {
    // v30 (kanban #5126): the market's own readings when it hands them (A.prices), never an exchange's
    let p = null; try { p = A.prices && current ? await A.prices(current) : null; } catch { p = null; }
    if (p) { if (p.now !== undefined) live.now = p.now; if (p.beat !== undefined) { live.beat = p.beat; live.beatFor = current.id; live.beatAtMs = p.beatAtMs === undefined ? null : p.beatAtMs; } }
    draw();
  }
  // A BOOK THAT COULD NOT BE READ IS NOT AN EMPTY BOOK (bitcoin-arena, feedback #250): a failed read set book = null, and every
  // resting sell older than 8 s then read "sold" and My shares 0. The last book read of the window is kept, and bookOk says whether it is fresh
  let bookFor = null, bookOk = false;
  async function readBook() {
    if (current) {
      const id = current.id;
      let b = null;
      try { b = await A.market.book(id); } catch { b = null; }
      if (b) { book = b; bookFor = id; bookOk = true; } else { bookOk = false; if (bookFor !== id) book = null; }
    }
    draw();
  }
  // WHAT THE SHEET ASKS: { stakeSat, limitCents, expiryMs, shares, win } or why not
  function asked() {
    if (dir === 'sell') {
      // A SELL (version 18): Market sells at the best bid, at least 10¢ under it; Limit at its price or better. Either rests in the
      // book until it fills or the window closes, and what it sold is paid out when the market resolves, less its fee
      const H = holdings()[pick], sh = Math.floor(Number(form.ssh));
      if (broken(form.ssh) || (mode !== 'market' && broken(form.slp))) return { sell: true, why: 'whole shares and whole cents only' };
      if (!H.free) return { sell: true, why: H.paid ? `the order of your ${outcomes[pick]} shares is cancelled: they are not sold any more, but paid when the window closes` : H.elsewhere ? (A.market.sell ? `these ${outcomes[pick]} shares were bought in another tab: sell them there` : `selling is not offered in this market yet: your ${outcomes[pick]} shares are paid when it resolves`) : H.offered ? `all your ${outcomes[pick]} shares are offered already` : `you hold no ${outcomes[pick]} shares in this window` };
      if (!(sh >= 1)) return { sell: true, why: 'at least 1 share' };
      if (sh > H.free) return { sell: true, why: `you can sell at most ${H.free.toLocaleString('en-US')} ${outcomes[pick]} shares` };
      // NO BUYER, NO PROCEEDS (bitcoin-arena, feedback #238): with no bid a market sell was priced at the last match (or the 50¢
      // placeholder) and the button stayed on. And the quote is what the sell's own limit, 10¢ under the bid, is sure to pay, not the full bid
      const bid = bestOf(pick).bid;
      if (mode === 'market' && bid === null) return { sell: true, why: 'no buyer in the book now: no price to sell at' };
      const at = mode === 'market' ? bid : Math.floor(Number(form.slp));
      const limitCents = mode === 'market' ? Math.max(1, at - 10) : at;
      if (!(limitCents >= 1 && limitCents <= 99)) return { sell: true, why: 'a limit price of 1 to 99¢' };
      return { sell: true, shares: sh, limitCents, at, get: Math.floor(sh * limitCents / 100 * (1 - FEE_BPS / 10000)), free: H.free };
    }
    if (mode === 'market') {
      if (broken(form.amt)) return { why: 'whole sats only' };
      const amt = Math.floor(Number(form.amt));
      // a market order: at most 10¢ over the price now or the book's best ask, whichever is higher, filled at the batch's
      const ask = bestOf(pick).ask, p = Math.min(99, Math.max(priceOf(pick), ask !== null ? ask : 0) + 10);
      if (!(amt >= MIN_SAT && amt <= MAX_SAT)) return { why: `an amount of ${MIN_SAT} to ${MAX_SAT.toLocaleString('en-US')} sats` };
      // THE QUOTE IS THE BOOK'S BEST ASK, NOT THE LAST MATCH (version 25, feedback #084, bitcoin-arena): with no ask in the book
      // the panel quoted the last match (2¢) and promised 4,950 sats for 100 - a payout nothing in the book could fill. No ask: no seller
      // yet, and no payout is promised; the order still waits its 60 s for one
      if (Math.floor(net(amt) / (p / 100)) < MIN_SHARES) return { why: `at this price an order is at least ${Math.ceil(MIN_SHARES * p / 100 / (1 - FEE_BPS / 10000))} sats` };
      if (ask === null) return { stakeSat: amt, limitCents: p, expiryMs: Date.now() + 60000, shares: null, win: null, noSeller: true };
      // THE ASKS WALKED WITH THEIR SIZES (bitcoin-arena, feedback #236): the whole stake was priced at the best ask ("To win 990
      // sats at 10¢" with 5 shares resting there). Now each ask level up to the order's limit fills what it holds; what the book cannot fill
      // now is not promised
      let budget = net(amt), shares = 0, top = ask;
      for (const l of asksOf(pick)) {
        if (l.c > p || budget < l.c / 100) break;
        const take = Math.min(l.shares, Math.floor(budget / (l.c / 100)));
        if (take > 0) { shares += take; budget -= take * l.c / 100; top = l.c; }
      }
      const short = budget >= p / 100;
      // A MARKET ORDER DOES NOT REST: what its first batches do not fill expires 60 s on and comes back at settlement
      return { stakeSat: amt, limitCents: p, expiryMs: Date.now() + 60000, shares, win: shares, top, short };
    }
    if (broken(form.lp) || broken(form.sh)) return { why: 'whole shares and whole cents only' };
    const lp = Math.floor(Number(form.lp)), sh = Math.floor(Number(form.sh));
    if (!(lp >= 1 && lp <= 99)) return { why: 'a limit price of 1 to 99¢' };
    if (!(sh >= MIN_SHARES)) return { why: `at least ${MIN_SHARES} shares` };
    const stakeSat = Math.ceil(sh * lp / 100 / (1 - FEE_BPS / 10000));
    if (stakeSat > MAX_SAT) return { why: `at most ${MAX_SAT.toLocaleString('en-US')} sats an order` };
    const e = Number(form.exp);
    return { stakeSat, limitCents: lp, expiryMs: e ? Date.now() + e : 0, shares: sh, win: sh, total: sh * lp / 100, exact: true };
  }
  const PAST_KEY = 'arena.updown.past.v1';
  function draw() {
    current = windowNow();
    const now = Date.now();
    if (current) {
      const start = current.entryCloseMs - PERIOD_MS;
      const d = live.now !== null && live.beat !== null && now >= start ? live.now - live.beat : null;
      const late = live.beat !== null && live.beatAtMs !== null && live.beatAtMs > start;
      card = { kind: current.free ? 'FREE' : 'PAID', q: `BTC up or down, ${hhmm(start)}–${hhmm(current.entryCloseMs)} UTC?`,
        // v32 (kanban #5126): a price to beat read after the window's first moment (its sample 0 did not stand) is marked so, with when
        left: (now < start ? 'opens in ' + mmss(start - now) + ', ' : '') + 'closes in ' + mmss(current.entryCloseMs - now)
          + (late ? ' · price to beat read at ' + hhmmss(live.beatAtMs) + ', not at the start' : ''),
        poly: null, beat: now < start ? 'at ' + hhmm(start) : (late ? '≈ ' : '') + usd(live.beat), now: usd(live.now),
        delta: { text: d === null ? '–' : (d >= 0 ? '▲ ' : '▼ ') + usd(Math.abs(d)), color: d === null ? '' : d >= 0 ? 'var(--up)' : 'var(--down)' } };
    } else card = { ...card, q: 'No window is open on these nodes right now.' };
    const a = asked();
    const js = joinStatus();
    // MY ORDERS: one card per order, its result in it - the order (side, amount, limit, window) and the page's line for its entry
    const mine = A.market.orders();
    const lines = (A.state().picks || []).filter((l) => l && l.text);
    const lineOf = (o) => lines.find((l) => l.entry && l.entry === o.entry) || lines.find((l) => l.round === o.round && Number(l.pick) === Number(o.pick));
    const win = HISTORY.roundOf;
    const satsOf = (msat) => sats(Number(msat) / 1000);
    const flight = placing && js && !mine.some((o) => o.round === placing.round && o.placedMs >= placing.at - 1000)
      ? { key: 'flight', side: placing.pick, amount: sats(placing.stakeSat), limit: placing.limitCents, window: win(placing.entryCloseMs), cancel: null, cls: ' flight',
        chip: js.cls === 'bad' ? ['lost', 'not placed'] : js.cls ? ['open', js.line.includes('locked') ? 'locked' : 'placed'] : ['wait', 'placing…'] } : null;
    const rows = mine.map((o) => ({ o, l: lineOf(o) })).reverse();
    const isClosed = ({ o, l }) => HISTORY.isClosed(o, l);
    const open = rows.filter((r) => !isClosed(r)), closed = rows.filter(isClosed);
    // #3710: whether the book read holds shares of an order (null: no book of its window was read)
    const filledOf = (o) => { if (!book || bookFor !== o.round) return null; const p = (book.positions || []).find((x) => x.entry === o.entry);
      return !!(p && (p.shares || []).some((x) => Number(x) > 0)); };
    const openCards = open.map(({ o, l }) => {
      // VERSION 26 (bitcoin-arena, feedback #359): no cancel for an order past its own expiry - it left the book then
      const canCancel = !!A.market.cancel && !o.cancelled && o.entryCloseMs > Date.now() && !(Number(o.orderExpiryMs) > 0 && Number(o.orderExpiryMs) <= Date.now())
        && !(l && l.state && l.state !== 'open');
      return { key: o.entry, side: Number(o.pick), amount: satsOf(o.stakeMsat), limit: Math.round(o.limitPrice / TICK), window: win(o.entryCloseMs),
        chip: EXPIRY.chip(o, l, now, filledOf(o)), cancel: canCancel ? { entry: o.entry, busy: cancelling.has(o.entry) } : null, timing: o.timing || null, tx: o.entry };
    });
    // PAST ORDERS, KEPT IN THIS BROWSER (version 9): each closed order's summary - no key, no secret - merged with the tab's live ones
    let kept = []; try { kept = JSON.parse(window.localStorage.getItem(PAST_KEY) || '[]'); } catch { kept = []; }
    // each order's times from the press (version 21), kept in its summary once the page has handed them
    const timingOf = new Map(mine.filter((o) => o.timing && Object.keys(o.timing).length).map((o) => [o.entry, o.timing]));
    // and the times kept with a past order stay with it when the live order comes back without them (version 23: after a reload)
    const keptTiming = new Map((Array.isArray(kept) ? kept : []).filter((p) => p && p.timing && Object.keys(p.timing).length).map((p) => [p.entry, p.timing]));
    // #3666: each row marked with whether it is in the live list and whether its refund is still on its way
    const past = PAST.mark(HISTORY.merge(kept, closed, now), closed).map((p) => (timingOf.has(p.entry) ? { ...p, timing: timingOf.get(p.entry) } : keptTiming.has(p.entry) ? { ...p, timing: keptTiming.get(p.entry) } : p));
    try { window.localStorage.setItem(PAST_KEY, JSON.stringify(past)); } catch { /* private window: this tab's only */ }
    const resultLine = (p) => HISTORY.resultLine(p, outcomes), isFinal = (p) => PAST.isFinal(p, now), statusLine = (p) => PAST.statusLine(p, now);
    const pastRows = past.map((p) => ({ entry: p.entry, side: p.side, window: win(p.closeMs), final: isFinal(p), status: statusLine(p), stake: satsOf(p.stakeMsat),
      limit: p.limit, result: resultLine(p), pl: HISTORY.plLine(p), plCls: HISTORY.plCls(p), timing: p.timing || null }));
    // MY SHARES AND MY SELLS (version 18): the window's shares per side, and each sell of an open window as a card
    const H = holdings();
    const shareRows = H.filter((S) => S.held >= SHARE).map((S) => {
      const now = bestOf(S.side).bid !== null ? bestOf(S.side).bid : priceOf(S.side);
      return { side: S.side, shares: Math.floor(S.held / SHARE).toLocaleString('en-US'), offered: S.offered >= SHARE ? Math.floor(S.offered / SHARE).toLocaleString('en-US') : '',
        avg: S.bought ? Math.round(S.cost / S.bought * 100) + '¢' : '–', now: now + '¢', value: sats(S.held / SHARE * now / 100), canSell: S.free > 0,
        why: S.paid ? 'paid at the close' : S.elsewhere ? (A.market.sell ? 'other tab' : '') : S.offered ? 'offered' : '' };
    });
    const restingSells = new Set((book && book.resting && book.resting.sells) || []), refusedSells = new Map(((book && book.refused) || []).map((r) => [r.id, r.why]));
    const sellCards = [];
    for (const o of mine) {
      if (!(o.entryCloseMs > now)) continue;
      for (const x of o.sells || []) {
        // a sell no longer resting after its order's cancel was cancelled with it (version 19), not sold
        const chip = refusedSells.has(x.id) ? ['lost', 'refused'] : restingSells.has(x.id) ? ['open', 'offered'] : o.cancelled ? ['lost', 'cancelled']
          : now - x.atMs < 8000 ? ['wait', 'placing…'] : !bookOk ? ['wait', 'book not read'] : ['won', 'sold'];
        // A RESTING SELL IS CANCELLED WITH ITS ORDER (version 19): the order's cancel takes its resting buy and sells out of the book
        const cancel = chip[1] === 'offered' ? { entry: o.entry, busy: cancelling.has(o.entry) } : null;
        sellCards.push({ key: x.id, side: Number(x.outcome), shares: Math.floor(Number(x.sharesMsat) / SHARE).toLocaleString('en-US'), limit: Math.round(Number(x.price) / TICK), window: win(o.entryCloseMs), chip, at: x.atMs, cancel });
      }
    }
    sellCards.sort((x, y) => y.at - x.at);
    const cancellable = openCards.filter((c) => c.cancel);
    if (sellSaid && now - sellSaid.at > 15000) sellSaid = null;
    const won = past.reduce((t, p) => t + (p.pnlMsat > 0 ? p.pnlMsat : 0), 0);
    const lost = past.reduce((t, p) => t + (p.pnlMsat < 0 ? -p.pnlMsat : 0), 0);
    // #3666: "closed" counts the final rows only; the pending ones are said apart
    const counted = PAST.counts(past, now);
    const totals = { count: counted.closed, ...TOTALS(won, lost), pend: counted.pend };   // #3721
    VIEW.kind(card.kind);
    const sideCents = (i) => { const b = bestOf(i); return dir === 'sell' ? (b.bid !== null ? b.bid : priceOf(i)) : priceOf(i); };
    // BEFORE THE BOOK IS READ THE PRICE IS NOT KNOWN (version 25): 50% / 50¢ is a placeholder, shown as loading, never as a price
    const known = !!(book && book.batches);
    const sellGo = dir === 'sell';
    VIEW.draw({ outcomes, view: adv ? 'advanced' : 'compact', ...card, chance: known ? upCents() + '%' : '…', prices: known ? [sideCents(0) + '¢', sideCents(1) + '¢'] : ['…', '…'], pick, sideName: outcomes[pick],
      dir, mode, modeLabel: mode === 'market' ? 'Market' : 'Limit', menuOpen, form: { ...form },
      held: Math.floor(H[pick].held / SHARE).toLocaleString('en-US') + ' ' + outcomes[pick] + (H[pick].offered >= SHARE ? ` (${Math.floor(H[pick].offered / SHARE).toLocaleString('en-US')} offered)` : ''),
      sget: a.sell && !a.why ? 'at least ' + sats(a.get) + ' at ' + a.limitCents + '¢ or better' : '–',
      snote: mode === 'market' ? 'Sells at the best bid, at least ' + (a.sell && !a.why ? a.limitCents + '¢' : '10¢ under it') + '. A sell stays in the book until it fills or the window closes; you are paid when the market resolves.'
        : 'A sell stays in the book until it fills or the window closes; you are paid when the market resolves.',
      shares: shareRows, sells: sellCards, cancelAll: cancellable.length > 1 ? { busy: cancellingAll } : null,
      mwin: a.why || a.noSeller ? '–' : sats(a.win), mprice: a.why ? '' : a.noSeller ? 'no seller yet: your order waits up to 60 s for one'
        : 'at ' + (a.top > bestOf(pick).ask ? bestOf(pick).ask + '–' + a.top : bestOf(pick).ask) + '¢' + (a.short ? `; only ${a.win.toLocaleString('en-US')} shares rest up to ${a.limitCents}¢ now: the rest may fill dearer or not at all` : '') + '; what does not fill in 60 s leaves the book', ltotal: a.why ? '–' : sats(a.stakeSat), lwin: a.why ? '–' : sats(a.win),
      err: current && current.free ? 'Orders need a paid round' : (a.why || said),
      go: sellGo ? { disabled: !current || !!a.why || current.free || selling, text: 'Sell ' + outcomes[pick] }
        // VERSION 26 (bitcoin-arena, feedback #351): a window the seats have not got ready is not tradeable yet
        : current && current.joinable === false ? { disabled: true, text: 'Opening…' }
        : { disabled: !current || !!a.why || current.free || !!(js && js.state === 'joining' && !js.cls), text: 'Buy ' + outcomes[pick] },
      status: sellGo && (selling || sellSaid) ? (selling ? { line: 'Placing your sell …', cls: '' } : { line: sellSaid.line, cls: sellSaid.cls }) : js ? { line: js.line, cls: js.cls } : null, fee,
      flight, open: openCards, mineEmpty: open.length || flight || sellCards.length ? null : closed.length ? 'No open orders.' : 'No orders yet. Pick Up or Down and buy: your orders and their results show here.',
      past: pastRows, totals }, on);
    window.UPDOWN_CLIENT.history = past.map((p) => ({ entry: p.entry, round: win(p.closeMs), side: outcomes[p.side], stake: satsOf(p.stakeMsat), result: resultLine(p), pl: HISTORY.plLine(p), status: statusLine(p), final: isFinal(p), finalAtMs: p.finalAtMs }));
    window.UPDOWN_CLIENT.status = js;
    if (current) window.UPDOWN_CLIENT.state = { round: current.id, free: current.free, window: [current.entryCloseMs - PERIOD_MS, current.entryCloseMs], beat: live.beat, now: live.now, pick, mode, dir, asked: a, orders: mine.length, upCents: upCents(),
      shares: H.map((S) => ({ held: S.held, offered: S.offered, free: S.free })), sells: sellCards.map((c) => ({ id: c.key, chip: c.chip[1] })) };
  }
  // THE AMOUNT KEPT (version 12): the last one set, in this browser, read back on the next visit; 100 sats else
  const AMOUNT_KEY = 'arena.updown.amount';
  const keepAmount = () => { try { const v = Math.floor(Number(form.amt)); if (v >= MIN_SAT && v <= MAX_SAT) window.localStorage.setItem(AMOUNT_KEY, String(v)); } catch { /* this visit only */ } };
  try { const k = Math.floor(Number(window.localStorage.getItem(AMOUNT_KEY))); if (k >= MIN_SAT && k <= MAX_SAT) form.amt = String(k); } catch { /* 100 */ }
  // − AND +: a step that grows with the amount - 10 below 100, 100 below 1,000, 1,000 below 10,000, 10,000 above; − takes the step of
  // the amount just below, so 100 goes to 90 and 1,000 to 900
  const stepAt = (v) => (v < 100 ? 10 : v < 1000 ? 100 : v < 10000 ? 1000 : 10000);
  // THE EXCHANGE, ON A WIDE SCREEN OR IN ADVANCED: mounted into its host once, a tapped level fills a limit order on that side at that price
  const wide = window.matchMedia('(min-width:1000px)');
  const VIEW_KEY = 'arena.updown.view';
  try { adv = localStorage.getItem(VIEW_KEY) === 'advanced'; } catch { adv = false; }
  const mountXv = () => {
    if (xv || !xvEl || !(wide.matches || adv) || typeof A.market.exchange !== 'function') return;
    xv = A.market.exchange(xvEl, { round: () => current && current.id, label: (side) => 'Chance of ' + outcomes[side],
      onPrice: (cents, side) => { pick = side; mode = 'limit'; form.lp = String(Math.min(99, Math.max(1, cents))); draw(); } });
    window.UPDOWN_CLIENT.exchange = xv;
  };
  const setView = (v) => {
    adv = v === 'advanced';
    document.body.classList.toggle('adv', adv);
    try { localStorage.setItem(VIEW_KEY, adv ? 'advanced' : 'compact'); } catch { /* this view only */ }
    window.UPDOWN_CLIENT.view = adv ? 'advanced' : 'compact';
    mountXv(); draw();
  };
  // EVERY PRESS AND KEYSTROKE, from the view
  const on = {
    pick: (i) => { pick = i; if (dir === 'sell') { form.ssh = String(holdings()[i].free); if (mode === 'limit') form.slp = String(bestOf(i).bid !== null ? bestOf(i).bid : priceOf(i)); } draw(); },
    // BUY OR SELL (version 18): Sell starts at all the shares this tab can sell of the side, a limit at the best bid
    dir: (d) => { dir = d === 'sell' ? 'sell' : 'buy'; said = ''; if (dir === 'sell') { form.ssh = String(holdings()[pick].free); form.slp = String(bestOf(pick).bid !== null ? bestOf(pick).bid : priceOf(pick)); } draw(); },
    sellSide: (side) => { pick = side; dir = 'sell'; form.ssh = String(holdings()[side].free); form.slp = String(bestOf(side).bid !== null ? bestOf(side).bid : priceOf(side)); draw(); },
    max: () => { form.ssh = String(holdings()[pick].free); draw(); },
    ssh: (n) => { form.ssh = String(Math.max(0, (Math.floor(Number(form.ssh)) || 0) + n)); draw(); },
    slp: (n) => { form.slp = String(Math.min(99, Math.max(1, (Math.floor(Number(form.slp)) || 50) + n))); draw(); },
    cancelAll: async () => {
      cancellingAll = true; draw();
      const ids = A.market.orders().filter((o) => !o.cancelled && o.entryCloseMs > Date.now()).map((o) => o.entry);
      const bad = [];
      for (const id of ids) { cancelling.add(id); draw(); const r = await A.market.cancel(id); cancelling.delete(id); if (!r.ok) bad.push(r.why || (r.seats || []).map((x) => x.why).join('; ')); }
      cancellingAll = false; said = bad.length ? `${bad.length} of ${ids.length} not cancelled: ${bad[0]}` : ''; draw();
    },
    menu: () => { menuOpen = !menuOpen; draw(); },
    mode: (m) => { mode = m; menuOpen = false; if (m === 'limit') { form.lp = String(priceOf(pick)); form.slp = String(bestOf(pick).bid !== null ? bestOf(pick).bid : priceOf(pick)); } draw(); },
    input: (k, v) => { form[k] = v; if (k === 'amt') keepAmount(); draw(); },
    step: (dir) => {
      const v = Math.floor(Number(form.amt)) || 0;
      // − DOWN TO THE STEP GRID (bitcoin-arena, feedback #162): it took the step of v - 1 whole, so 101 went to 1, 150 to 50,
      // 1,001 and 10,001 to 1. Now an amount off the grid goes down to it (101 -> 100, 150 -> 100, 1,001 -> 1,000) and one on it by one step
      // (100 -> 90, 1,000 -> 900, as the comment above says)
      const down = stepAt(Math.max(1, v - 1));
      const next = dir > 0 ? v + stepAt(v) : (v % down ? v - (v % down) : v - down);
      form.amt = String(Math.min(MAX_SAT, Math.max(MIN_SAT, next))); keepAmount(); draw();
    },
    add: (n) => { form.amt = String(Math.min(MAX_SAT, (Math.floor(Number(form.amt)) || 0) + n)); keepAmount(); draw(); },
    sh: (n) => { form.sh = String(Math.max(0, (Math.floor(Number(form.sh)) || 0) + n)); draw(); },
    lp: (n) => { form.lp = String(Math.min(99, Math.max(1, (Math.floor(Number(form.lp)) || 50) + n))); draw(); },
    cancel: async (id) => {
      cancelling.add(id); draw();
      const r = await A.market.cancel(id);
      cancelling.delete(id); said = r.ok ? '' : 'Cancel refused: ' + (r.why || (r.seats || []).map((s) => s.why).join('; ')); draw();
    },
    go: async () => {
      const a = asked(); if (a.why) return;
      // A SECOND TAP BEFORE THE BUTTON IS DRAWN DISABLED (v35, kanban #3614): the first order goes in; the second was refused by the lobby's window and
      // its refusal stood over the first one's progress
      if (a.sell ? selling : (() => { const j = joinStatus(); return !!(j && j.state === 'joining' && !j.cls); })()) return;
      said = '';
      if (a.sell) {
        // THE SELL, SPLIT OVER THE ENTRIES THAT HOLD THE SHARES: each signed with its own entry's key
        selling = true; sellSaid = null; draw();
        let left = a.shares, why = '';
        for (const e of holdings()[pick].entries) {
          if (left <= 0) break;
          const n = Math.min(left, e.free);
          const r = await A.market.sell(e.entry, pick, a.limitCents * TICK, n * SHARE);
          if (!r.ok) { why = r.why || (r.seats || []).map((x) => x.why).filter(Boolean)[0] || 'no seat took it'; break; }
          left -= n;
        }
        selling = false;
        const sold = a.shares - left;
        sellSaid = sold === a.shares ? { line: `✓ Sell of ${a.shares.toLocaleString('en-US')} ${outcomes[pick]} placed at ${a.limitCents}¢ or better`, cls: 'ok', at: Date.now() }
          : { line: `Sell ${sold ? `placed for ${sold} of ${a.shares} shares; the rest` : ''} not placed: ${why}`, cls: 'bad', at: Date.now() };
        await readBook();
        form.ssh = String(holdings()[pick].free); draw();
        return;
      }
      placing = { round: current.id, pick, limitCents: a.limitCents, stakeSat: a.stakeSat, entryCloseMs: current.entryCloseMs, at: Date.now(), doneAt: 0 };
      const ok = A.market.order(current.id, pick, a.limitCents * TICK, a.expiryMs, a.stakeSat * 1000, a.exact ? a.shares : 0);
      if (ok === false) { placing = null; said = 'The page did not take the order: ' + ((A.state().join || {}).why || 'no answer'); }
      draw();
      setTimeout(draw, 500);
    },
    view: (v) => setView(v),
    // the exchange's host, once React has made it: mounted after this draw
    xvHost: (el) => { xvEl = el; if (el) setTimeout(mountXv, 0); },
  };
  setView(adv ? 'advanced' : 'compact');
  prices(); readBook();
  setInterval(draw, 1000); setInterval(prices, 5000); setInterval(readBook, 3000);
  if (wide.addEventListener) wide.addEventListener('change', mountXv);
}
};
