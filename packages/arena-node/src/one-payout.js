// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE INVOICE, ONE PAYOUT (kanban #7012). Which payout each invoice this seat planned or was told of belongs to, by its payment hash: a wallet may hand out one
// invoice twice, and each payout has its own. The same payout may name its invoice again (a re-send, #4359, #4471). The table names no round (no round_id
// column), so the prune neither counts it as a use of a round nor deletes from it: a row stays when its send or its round is gone. A tree from before it never reads it.
import { toHex } from '../../arena-protocol/src/hash.js';
import { bech32Decode } from '../../arena-protocol/src/bech32.js';

export const PAYOUT_INVOICES_SQL = 'CREATE TABLE IF NOT EXISTS payout_invoices (payment_hash TEXT PRIMARY KEY, payout TEXT NOT NULL)';

const lower = (h) => String(h || '').toLowerCase();
/** A winning's or a donation share's payout: its entry (or send id), and the late entry whose settlement it belongs to. */
export const sendPayout = (entryId, lateEntryId = null) => `send:${toHex(entryId)}${lateEntryId ? `:late:${toHex(lateEntryId)}` : ''}`;
/** A reserve payout's or move's: its proposal. */
export const reservePayout = (proposal) => `reserve:${lower(proposal)}`;

/** Does that invoice belong to another payout than `payout` here? */
export function invoiceOfAnother(db, paymentHash, payout) {
  const r = lower(paymentHash) ? db.prepare('SELECT payout FROM payout_invoices WHERE payment_hash = ?').get(lower(paymentHash)) : null;
  return !!r && r.payout !== payout;
}
/** Kept for good; the first payout that named it stands. */
export const keepInvoice = (db, paymentHash, payout) => { if (lower(paymentHash)) db.prepare('INSERT OR IGNORE INTO payout_invoices (payment_hash, payout) VALUES (?, ?)').run(lower(paymentHash), payout); };

/** The sends a store holds already, the earliest first: at every open, as a tree from before this table may have written some meanwhile. */
export function keepInvoicesOfSends(db) {
  db.exec(PAYOUT_INVOICES_SQL);
  db.exec(`INSERT OR IGNORE INTO payout_invoices (payment_hash, payout) SELECT h, p FROM (
      SELECT payment_hash AS h, 'send:' || LOWER(HEX(entry_id)) AS p, planned_ms AS t FROM winnings_sends
      UNION ALL SELECT payment_hash, 'send:' || LOWER(HEX(entry_id)), planned_ms FROM donation_sends
      UNION ALL SELECT payment_hash, 'send:' || LOWER(HEX(entry_id)) || ':late:' || LOWER(HEX(late_entry_id)), planned_ms FROM late_winnings_sends)
    WHERE h != '' ORDER BY t`);
}
/** And its reserve payouts (reserve-payout.js, whose table is made there). A plan only told to this seat and not gone on is left out, as in `transition`. */
export function keepInvoicesOfReserve(db) {
  db.exec(PAYOUT_INVOICES_SQL);
  db.exec(`INSERT OR IGNORE INTO payout_invoices (payment_hash, payout) SELECT LOWER(json_extract(plan, '$.paymentHash')), 'reserve:' || LOWER(proposal) FROM reserve_payouts
    WHERE plan IS NOT NULL AND state != 'PLANNED' AND json_extract(plan, '$.paymentHash') IS NOT NULL ORDER BY updated_ms`);
}

/** An invoice counts as expired only this long after its own end: the clocks of a wallet and a seat differ. */
export const INVOICE_CLOCK_MARGIN_MS = 60 * 60 * 1000;
/** When a BOLT11 invoice ends, in ms: its timestamp (35 bits) and its expiry field (`x`, type 6; 3600 s where it names none). */
export function invoiceEndMs(invoice) {
  const { words } = bech32Decode(String(invoice).trim(), { limit: Infinity }), num = (w) => w.reduce((n, x) => n * 32 + x, 0);
  const data = [...words].slice(0, -104);   // the signature
  let expiryS = 3600;
  for (let at = 7; at + 3 <= data.length;) { const len = data[at + 1] * 32 + data[at + 2]; if (data[at] === 6) { expiryS = num(data.slice(at + 3, at + 3 + len)); break; } at += 3 + len; }
  return (num(data.slice(0, 7)) + expiryS) * 1000;
}
export const INVOICE_EXPIRED = 'its invoice expired at';
/** Why a plan judged first is not made on that invoice, or null. A plan that stood once is not asked again: a slow round outlives its invoices. */
export function invoiceExpired(invoice, nowMs) {
  const end = invoiceEndMs(invoice);
  return nowMs > end + INVOICE_CLOCK_MARGIN_MS ? `${INVOICE_EXPIRED} ${new Date(end).toISOString()}` : null;
}
