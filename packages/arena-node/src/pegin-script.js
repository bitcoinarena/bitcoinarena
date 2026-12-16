// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * Kanban #4580: a carrier's CarrierPegIn script becomes an output of the census-key escrow spend, so one that bitcoind does not relay (IsStandard) would
 * make every honest seat build and sign a spend that is never taken. Only a template bitcoind relays is kept: P2TR, P2WSH, P2WPKH, P2SH, P2PKH.
 */
export function isStandardPegInScript(s) {
  if (!(s instanceof Uint8Array)) return false;
  if (s.length === 34 && (s[0] === 0x51 || s[0] === 0x00) && s[1] === 0x20) return true;                   // P2TR 5120<32>, P2WSH 0020<32>
  if (s.length === 22 && s[0] === 0x00 && s[1] === 0x14) return true;                                         // P2WPKH 0014<20>
  if (s.length === 23 && s[0] === 0xa9 && s[1] === 0x14 && s[22] === 0x87) return true;                     // P2SH a914<20>87
  return s.length === 25 && s[0] === 0x76 && s[1] === 0xa9 && s[2] === 0x14 && s[23] === 0x88 && s[24] === 0xac;   // P2PKH 76a914<20>88ac
}
