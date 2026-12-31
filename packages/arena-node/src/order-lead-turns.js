// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.

/** At most this many batch leads run at once in a seat (kanban #5843). */
export const MAX_LEADS_AT_ONCE = 16;
/** Of these, so many only for rounds with waiting orders: leads of rounds without any never take the last places. */
export const LEADS_FOR_ORDERS = 4;
/** A lead that begins this long after its batch's cutoff is late. */
export const LATE_LEAD_MS = 500;
const SAY_MS = 60000;
/** A closed round's undecided batch holds its place among the rounds with orders this long after the close: it has lapsed by then. */
export const PENDING_AFTER_CLOSE_MS = 15000;
export const batchWaits = (open, closeMs, atMs) => open && !(closeMs && atMs > closeMs + PENDING_AFTER_CLOSE_MS);
const FORGET_TURNS = 7200;   // a round not led here for so many turns (an hour at 500 ms) is forgotten

/**
 * THE BATCH LEADS OF ONE TICK, SIDE BY SIDE (kanban #5843): the tick starts each and waits for none. One after the other, a seat that hangs
 * held each lead 1 s, and with many open rounds this seat missed its turns. `start(turns, k)`: the rounds this seat leads at turn k, as
 * { rid, hex, pending } (`pending`: a batch of it waits for its certificate). A lead's own end stays lead()'s (order-batch.js).
 * At MAX_LEADS_AT_ONCE a round is passed over this turn: rounds with waiting orders are started first, those whose last lead was empty
 * last, and within each the one passed over longest goes first: with more than twice the places a mere mark let two groups take turns and the
 * rest never start. A cancel counts as waiting only for an order held here: one for an order without locks costs nothing.
 */
export function orderLeadTurns({ orderBook, db, now, log = console.log }) {
  let running = 0, without = 0;   // the leads under way, and those of rounds without waiting orders
  const empty = new Map();   // round hex: its last lead was empty -> the turn it was last led at
  const passed = new Map();  // round hex: passed over at the bound, not started since -> the turn that began at
  const said = new Map();    // what was logged -> when
  const waitsQ = db.prepare('SELECT 1 FROM market_orders WHERE round_id = ? AND batch IS NULL AND received_ms < ? '
    + 'UNION ALL SELECT 1 FROM market_book_events e WHERE e.round_id = ? AND e.batch IS NULL AND e.received_ms < ? '
    + "AND (e.kind <> 'cancel' OR EXISTS (SELECT 1 FROM market_orders o WHERE o.order_id = e.entry_id AND o.round_id = e.round_id)) LIMIT 1");
  const say = (key, line) => {
    const t = now();
    if (t - (said.get(key) ?? -Infinity) < SAY_MS) return;
    for (const [other, at] of said) if (t - at >= SAY_MS) said.delete(other);
    said.set(key, t);
    log(line);
  };
  const run = ({ rid, hex, holds }, k) => {
    const name = `[orders] ${hex.slice(0, 16)} batch ${k}`;
    const late = now() - orderBook.cutoffOf(k);
    if (holds && late > LATE_LEAD_MS) say(hex, `${name}: its lead began ${late} ms after the cutoff`);
    running++; if (!holds) without++;
    orderBook.lead(rid, k).catch((e) => ({ ok: false, why: e.message })).then((got) => {
      if (got.ok && got.empty) empty.set(hex, k); else if (got.ok) empty.delete(hex);
      if (got.ok && !got.empty) log(`${name}: ${got.orderIds.length} order(s), ${got.cancels} cancel(s), ${got.sells} sell(s), signed by ${got.heldBy} of ${got.of}, certified ${got.certified} in ${got.timings.certifiedMs} ms`);
      else if (!got.ok && holds) say(hex, `${name}: ${got.state === 'SKIPPED' ? 'skipped' : 'refused'}: ${got.why}`);
    }).catch((e) => say(`error ${hex}`, `${name}: ${e.message}`)).finally(() => { running--; if (!holds) without--; });
  };
  return {
    start(turns, k) {
      const cutoff = orderBook.cutoffOf(k);
      for (const [hex, at] of passed) if (at > k) passed.set(hex, k);   // the clock was set back: a turn still to come sorted its round last
      const list = turns.map(({ rid, hex, pending }) => ({ rid, hex, holds: !!pending || !!waitsQ.get(Buffer.from(rid), cutoff, Buffer.from(rid), cutoff) }));
      const rank = (t) => (t.holds ? 0 : empty.has(t.hex) ? 2 : 1);
      const since = (t) => passed.get(t.hex) ?? k;
      list.sort((a, b) => rank(a) - rank(b) || since(a) - since(b));
      let over = 0;
      for (const t of list) {
        if (running >= MAX_LEADS_AT_ONCE || (!t.holds && without >= MAX_LEADS_AT_ONCE - LEADS_FOR_ORDERS)) { if (!passed.has(t.hex)) passed.set(t.hex, k); over++; continue; }
        passed.delete(t.hex);
        run(t, k);
      }
      for (const m of [empty, passed]) for (const [hex, at] of m) if (k - at > FORGET_TURNS) m.delete(hex);
      if (over) say('bound', `[orders] batch ${k}: ${running} leads run at once, the most allowed: ${over} round(s) passed over this turn`);
    },
  };
}
