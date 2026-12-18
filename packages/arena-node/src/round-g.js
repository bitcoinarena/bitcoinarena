// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND'S DEADLINE G = final_after + 30 min (ruling #4408), for the doors and the order book (kanban #5190, ruling #5245). settlement.js
// keeps its own GATHER_DEADLINE_MS (a test holds the two equal): it imports forfeit.js, so forfeit.js and order-batch.js read G from here.
import { windowsOf } from '../../arena-protocol/src/window.js';

export const G_AFTER_FINAL_MS = 30n * 60n * 1000n;

/** Whether `nowMs` is at or past the round's G. A contract whose windows do not read is not past G. */
export function pastG(contract, nowMs) {
  try { return BigInt(Math.floor(Number(nowMs))) >= windowsOf(contract).finalAfterMs + G_AFTER_FINAL_MS; } catch { return false; }
}
