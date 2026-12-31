// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PLAYER'S ORDERS READ BACK FROM THE ROUND'S SEATS (kanban #7822): a game opened again kept its list with the closed tab, and the lock of an order that is in
// names its entry but not its side or price.
import { decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { myOrdersFromEntries, orderPlacedSeats } from './market.js';

/**
 * One order by its entry id (hex), from the round's `seats` (addresses). -> { entry, pick, limitPrice, expiry, stakeMsat, cancelled } or null where the seats did not say enough.
 * What the entry holds is taken from any seat, as it must hash to its id. Whether it is cancelled is the seats' word alone: f + 1 of them have to say the same.
 * That is read last, so a cancel made meanwhile is seen.
 */
export async function orderAtSeats({ entry, seats, fetcher = fetch, timeoutMs = 5000 }) {
  const ask = async (seat, path) => {
    const r = await fetcher(String(seat).replace(/\/+$/, '') + path + entry, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(`the seat answered ${r.status}`);
    return r;
  };
  const order = await Promise.any(seats.map(async (seat) => {
    const bytes = new Uint8Array(await (await ask(seat, '/entry?id=')).arrayBuffer());
    const [own] = myOrdersFromEntries({ entries: [{ idHex: entry, bytes }], keys: new Map([[toHex(decodeEntryContract(bytes).playerPubkey), 0]]) });
    if (!own) throw new Error('not the order that was asked for');
    return own;
  })).catch(() => null);
  if (!order) return null;
  // a cancel counts from the moment a seat holds it (`held`), before a batch carries it
  const said = await Promise.all(seats.map((seat) => ask(seat, '/cancel?entry=').then((r) => r.json()).then((c) => (c && c.entry === entry ? !!(c.held || c.cancelled) : null)).catch(() => null)));
  const need = orderPlacedSeats(seats.length), cancelled = said.filter((c) => c === true).length >= need;
  if (!cancelled && said.filter((c) => c === false).length < need) return null;
  return { entry, pick: order.pick, limitPrice: order.limitPrice, expiry: Number(order.orderExpiryMs), stakeMsat: Number(order.stakeMsat), cancelled };
}
