// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SETTLEMENT SEAT'S SIGNED WORD THAT IT HELD AN OUTCOME BEFORE THE MARKET'S DEADLINE (ruling 19718, kanban #7117). A seat that was down
// over the deadline takes a market's outcome late only on the attestation itself AND such words of as many of the round's settlement seats as can
// be faulty, plus one. The word names the round, the attestation's body id (what the attestors signed), the time this seat took it on its own
// clock and the deadline it was held before; it is a BIP-340 signature by the seat's node key. It is no part of an attestation, a settlement or
// a refund: no other signed bytes change by it.
import { taggedHash } from './hash.js';
import { Writer } from './encode.js';

const OUTCOME_HELD_TAG = 'ARENA/v1/OutcomeHeld';
const OUTCOME_NOT_HELD_TAG = 'ARENA/v1/OutcomeNotHeld';

/** What the seat signs. `roundId`, `bodyId` 32 bytes each; `takenMs`, `deadlineMs` BigInt milliseconds. Throws on anything else. */
export function outcomeHeldId({ roundId, bodyId, takenMs, deadlineMs }) {
  const w = new Writer();
  w.bytes32(roundId); w.bytes32(bodyId); w.u64(takenMs); w.u64(deadlineMs);
  return taggedHash(OUTCOME_HELD_TAG, w.finish());
}

/**
 * What a seat signs to say that it held NO outcome of the round before the deadline and so can never give the word above: the round, the deadline and the time
 * it says so, its own tag. Said at or after the deadline it stays true. BigInt milliseconds.
 */
export function outcomeNotHeldId({ roundId, deadlineMs, saidMs }) {
  const w = new Writer();
  w.bytes32(roundId); w.u64(deadlineMs); w.u64(saidMs);
  return taggedHash(OUTCOME_NOT_HELD_TAG, w.finish());
}
