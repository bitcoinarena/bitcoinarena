// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FEDERATIONS WHOSE E-CASH THIS SEAT TAKES AT PAR (kanban #6747). A federation's signed record says who runs it, not what its e-cash is
// worth. So the exchange (ecash-exchange.js) and its keeper (exchange-liquidity.js) deal only in the reviewed list (arena-protocol
// known-federations.js, the page's own list) for this seat's network, and in what the operator names: ARENA_EXCHANGE_FEDERATIONS, ids comma-separated
// (a devnet, a federation newer than this release). A seat that knows no network has the named ones only.
import { knownFederation } from '../../arena-protocol/src/known-federations.js';

const HEX64 = /^[0-9a-f]{64}$/;

/** -> (federation id hex) => does this seat exchange its e-cash. */
export function exchangeFederations({ network = null, named = '' } = {}) {
  const own = new Set(String(named || '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => HEX64.test(x)));
  return (federation) => {
    const id = String(federation || '').toLowerCase();
    if (!HEX64.test(id)) return false;
    if (own.has(id)) return true;
    const known = knownFederation(id);
    return !!(known && network && known.network === network);
  };
}
