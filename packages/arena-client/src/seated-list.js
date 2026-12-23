// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ARENA-LOCK ROUND'S `nodes` IS ONE SEAT'S WORD (kanban #6990). The id of a draw-free round leaves the list out, so the copy fetchRound kept
// may swap, add, drop or double a seat, and no lock could stand on it: the claim keys are the list, in the encoder's ascending order.
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { namedClaims, namedClaimKeys } from '../../arena-protocol/src/arena-lock.js';
import { compareBytes } from '../../arena-protocol/src/bytes.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { bytesUpTo } from './reread.js';

const SEATED_COPY_MAX = 64 * 1024;   // a round's bytes, as fetchRound takes them
const SEATED_COPY_ASK_MS = 6000;

/**
 * Writes the seats this client derived (`seated`) into `contract.nodes`, in place: the deposit, the lock and the game client all hold this
 * object. A kept list naming other seats is replaced only when a threshold of the round's nodes serve a copy that names the derived ones: on
 * fewer no entry would stand, and lockStake refuses the list left as it was.
 */
export async function takeSeatedList(roundIdHex, contract, nodes, seated, { fetcher = fetch } = {}) {
  if (!namedClaims(contract)) return;
  const names = (keys) => keys.map(toHex).sort().join();
  const want = names(seated);
  if (names(contract.nodes) !== want) {
    const asked = [...new Set(nodes.map((u) => String(u).replace(/\/+$/, '')))].map(async (u) => {
      try {
        const r = await fetcher(`${u}/round?id=${roundIdHex}`, { signal: AbortSignal.timeout(SEATED_COPY_ASK_MS) });
        return r.ok && names(decodeRoundContract(await bytesUpTo(r, SEATED_COPY_MAX)).nodes) === want;
      } catch { return false; }
    });
    if ((await Promise.all(asked)).filter(Boolean).length < namedClaimKeys({ ...contract, nodes: seated }).threshold) return;
  }
  contract.nodes = [...seated].sort(compareBytes);
}
