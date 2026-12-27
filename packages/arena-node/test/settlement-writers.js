// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The writes a LockSettlement asks its round for at its start (settlement.js SETTLEMENT_WRITERS, kanban #4947), for a test whose made-up round is only read.
export const unwritten = Object.fromEntries(['putLockFate', 'putSettlementAcks', 'putNamedBatch', 'standNamedBatch', 'putFedLockSplit', 'putLockSettlement', 'putSettlementTxid', 'putLockSettlementMoves',
  'putLockSettlementShares', 'putSettlementPayoutKeys', 'putFedLockSettlement', 'putLateLockSettlement', 'putScopedSettlementTxid', 'putSettleRetry'].map((name) => [name, () => { throw new Error(`${name}: this round is not written`); }]));
