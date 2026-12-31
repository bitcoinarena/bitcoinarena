// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT THE DUE ROWS JUDGE A COLLECT BY (frame-dues.js drops a round's row and every note of it on these words).
import { toHex } from '../../arena-protocol/src/hash.js';

/**
 * `lock`: a lock of the round was named or kept. `asked`: its seats really answered where a lock is. `nothing`: no lock held and no payout known, and
 * the seats say the round has no settlement - never while the federation could not be read about a part of it (kanban #8061, `unread`).
 * `nodes`: [{ node, endpoint }] the look asked; only the round's own seats count.
 */
export function collectFacts({ look, contract, nodes }) {
  // nothing known of it, on the word of more than two thirds of the round's own seats, listed here (kanban #5414: one listed seat was enough) and drawn - never because they could not be reached
  const own = (nodes || []).filter((n) => contract.nodes.some((k) => toHex(k) === String(n.node).toLowerCase())), none = own.filter((n) => String(look.settledWhy).includes(`${n.endpoint}: NONE`)).length;
  // did those seats answer where a lock of this key is (lookOwed's word a seat: its address and how many it named; an error or a status is no answer)
  const said = (look.lockAnswers && look.lockAnswers.said) || [], heard = own.filter((n) => { const at = `${n.endpoint.replace(/^https?:\/\//, '').slice(0, 40)} `; return said.some((x) => x.startsWith(at) && /^\d{1,2}$/.test(x.slice(at.length))); }).length;
  const most = (count) => count * 3 > own.length * 2 && count * 3 > Number(contract.settlementSlots) * 2;
  const unread = look.unread || 0;
  return { lock: !!look.stake.msat, asked: most(heard), unread,
    nothing: unread === 0 && !look.settled && look.owedMsat === 0n && !(look.stake.state === 'waiting' && look.stake.msat) && most(none) };
}
