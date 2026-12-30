// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Only for partial round fixtures. Keep the claim/return exclusion even when the test uses no database.
export function moneyWriters() {
  const fates = new Map();
  return {
    stakeLock: () => null,
    lockClaim: () => null,
    lockFate: (outpoint) => fates.get(outpoint) ?? null,
    putLockFate(row) {
      if (!fates.has(row.outpoint)) fates.set(row.outpoint, row);
      return fates.get(row.outpoint).state === row.state;
    },
    putForfeit() {},
    putSettlementAcks() {},
    putNamedBatch() {},
    standNamedBatch: () => false,
    putLockSettlement() {},
    putFedLockSettlement() {},
    putLateLockSettlement() {},
    putLockSettlementMoves() {},
    putSettlementPayoutKeys() {},
    putSettlementTxid() {},
    putScopedSettlementTxid() {},
    putSettleRetry: () => true,
    putLockSettlementShares() {},
    putFedLockSplit() {},
  };
}
