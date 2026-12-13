// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE INSTALLER'S MINIMUM BOND (spec §23A.3a, kanban #543, 2026-10-19: "new installs should increase their minimum so the new
// node remains useful from the start"): max(bond_min_guardian, B*_net) rounded up to 10,000 sat, as the seats compute it from the
// census and the federation records (GET /capacity: network.installMinimumBondSats). Asked of two seats; it applies only when both say a
// band other than CALM, and then the smaller of the two (kanban #4239: one seat's unsigned answer alone set it); when no seat answers, the floor - said by name, never silently.
import { BOND_MIN_SATS } from './bond.js';
import { reachSeats } from './reach.js';

// A CEILING ON WHAT THE SEATS MAY ASK (kanban #4699, audit #4535): GET /capacity is unsigned and only two seats are asked, so two colluding
// seats on the reach list (far below the 5-of-7 threshold) answering band PRESSURE with any safe integer (9e15 sat measured) set every new
// node's minimum bond - onboarding stopped, or a node wallet locked whole into its first bond. The pressed target counts up to this multiple
// of the floor (5,000,000 sat at the 50,000 sat floor) and no further; past it the cap applies, said by name
export const INSTALL_MINIMUM_CAP_FLOORS = 100;

/** { sats (number), from: [seat], said: [{ seat, sats }], why } - `want` seats asked until that many answered. */
export async function installMinimum({ seats, fetcher = fetch, want = 2, floor = Number(BOND_MIN_SATS) } = {}) {
  const said = [];
  for (const seat of seats || await reachSeats({ fetcher })) {
    if (said.length >= want) break;
    try {
      const r = await fetcher(`${String(seat).replace(/(?<!\/)\/+$/, '')}/capacity`, { signal: AbortSignal.timeout(10000) });
      if (r.status !== 200) continue;
      const j = await r.json();
      const n = Number(j && j.network && j.network.installMinimumBondSats);
      if (Number.isSafeInteger(n) && n > 0) said.push({ seat, sats: n, band: j.network.band || null });
    } catch { /* that seat said nothing */ }
  }
  if (!said.length) return { sats: floor, from: [], said, why: `no seat answered GET /capacity: the floor, ${floor} sat` };
  // ONLY UNDER PRESSURE (measured in the installer walk of fd47329c, 2026-10-25: the testnet4 seats said 36,570,000 sat at band CALM - their
  // reserves grew with the market bots' deposits - and a new node was asked for that, which no faucet gives): the owner's "new installs should
  // increase their minimum" is the answer to capacity stalling (§23A.3a's bands); while every open federation is CALM the floor stands
  // EVERY SEAT ASKED SAYS IT, AND THE SMALLEST COUNTS (kanban #4239, audit #4138): GET /capacity is unsigned, and the largest of the pressed answers
  // let ONE seat - answering band PRESSURE with any safe integer while the other said CALM - set every new node's minimum bond (2e15 sat measured).
  // The target applies only when at least two seats answered and none of them says CALM; then the smallest of their targets: one seat alone never moves
  // the minimum
  const pressed = said.length >= 2 && said.every((x) => x.band && x.band !== 'CALM') ? said : [];
  if (!pressed.length) return { sats: floor, from: said.map((x) => x.seat), said, why: `the floor, ${floor} sat: the network is CALM (its bond target, ${Math.max(...said.map((x) => x.sats))} sat, applies under capacity pressure)` };
  const target = Math.min(...pressed.map((x) => x.sats)), cap = INSTALL_MINIMUM_CAP_FLOORS * floor;
  const sats = Math.max(floor, Math.min(cap, target));   // kanban #4699: never past the cap
  const capped = target > cap ? ` (the seats said ${target} sat, capped at ${INSTALL_MINIMUM_CAP_FLOORS} x the floor)` : '';
  return { sats, from: said.map((x) => x.seat), said, why: sats > floor ? `the network's bond target (band ${[...new Set(pressed.map((x) => x.band))].join('/')}): ${sats} sat${capped}` : `the floor, ${floor} sat` };
}
