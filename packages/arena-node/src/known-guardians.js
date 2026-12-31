// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The duty posts no paid round in a federation whose guardians' nodes this node does not hold (kanban #8030); regtest excepted.
import { toHex } from '../../arena-protocol/src/hash.js';
import { guardianNodesOf } from '../../arena-protocol/src/known-federations.js';

/** null, or the line for the log and the page. `network` is the chain's name ('bitcoin-testnet4', 'testnet4', ...), null while unknown. */
export function unknownGuardiansRefusal(contract, { network, nodesOf = guardianNodesOf } = {}) {
  if (!contract || !(contract.stakeMsat > 0n) || !(contract.federationId instanceof Uint8Array)) return null;
  if (!network || /(^|-)regtest$/.test(network)) return null;
  if (nodesOf(contract.federationId)) return null;
  return `federation ${toHex(contract.federationId).slice(0, 16)} is not one whose guardians this node knows: no paid round or deposit names it`;
}
